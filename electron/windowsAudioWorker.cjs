
/**
 * BLACK STREAM — Electron UtilityProcess Worker for Windows Smart Audio (Etapa 6)
 *
 * Executes native WASAPI Process Loopback capture, Windows audio session
 * enumeration, and real-time 48 kHz stereo PCM mixing off the Electron main thread.
 */

const { loadNativeAddon } = require('../native/windows-wasapi-loopback/index.cjs');
const { createWindowsAudioMixerEngine } = require('./windowsAudioMixer.cjs');

const parentPort = process.parentPort;

function buildNativeAdapter() {
  const loaded = loadNativeAddon();

  if (!loaded.addon) {
    return {
      getCapabilities: () => ({
        supported: false,
        platform: process.platform,
        nativeModuleLoaded: false,
        processLoopbackSupported: false,
        windowsBuild: null,
        reason: loaded.error,
      }),

      listAudioSessions: () => [],

      resolveWindowProcess: () => ({
        ok: false,
        error: 'native-module-missing',
      }),

      startProcessCapture: () => ({
        ok: false,
        error: loaded.error || 'native-module-missing',
      }),

      stopProcessCapture: () => false,
      stopAllCaptures: () => true,
    };
  }

  const addon = loaded.addon;

  return {
    getCapabilities: () => {
      const caps = addon.getCapabilities() || {};
      const processLoopbackSupported = Boolean(caps.supported);

      return {
        ...caps,
        supported: processLoopbackSupported,
        nativeModuleLoaded: Boolean(caps.nativeLoaded ?? true),
        processLoopbackSupported,
        windowsBuild:
          typeof caps.osBuild === 'number' ? caps.osBuild : null,
        binaryPath: loaded.binaryPath,
      };
    },

    listAudioSessions: () => addon.listAudioSessions(),

    resolveWindowProcess: (input) => {
      const hwnd =
        input && typeof input === 'object'
          ? input.hwnd
          : input;

      if (hwnd === undefined || hwnd === null) {
        return {
          ok: false,
          error: 'invalid-window-handle',
        };
      }

      try {
        const resolved = addon.resolveWindowProcess(Number(hwnd));

        // O módulo C++ retorna os dados do processo sem a propriedade "ok".
        // O Mixer precisa de "ok: true" para aceitar a identificação.
        if (
          !resolved ||
          !Number.isInteger(Number(resolved.pid)) ||
          Number(resolved.pid) <= 0
        ) {
          return {
            ok: false,
            error: 'window-process-not-found',
          };
        }

        return {
          ...resolved,
          ok: true,
          pid: Number(resolved.pid),
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    startProcessCapture: (opts = {}) => {
      const pid = Number(opts.pid);

      if (!Number.isInteger(pid) || pid <= 0) {
        return {
          ok: false,
          error: 'invalid-process-id',
        };
      }

      if (
        typeof opts.onPcm !== 'function' &&
        typeof opts.onEvent !== 'function'
      ) {
        return {
          ok: false,
          error: 'invalid-capture-callback',
        };
      }

      const includeProcessTree =
        opts.includeProcessTree !== false;

      // The native addon emits one packet object per callback.
      // PCM packets and capture events are routed separately to the mixer.
      const onPacket = (packet) => {
        if (!packet || typeof packet !== 'object') {
          return;
        }

        if (packet.type === 'pcm') {
          if (typeof opts.onPcm === 'function' && packet.pcm) {
            opts.onPcm(
              packet.pcm,
              Number(packet.sampleRate) || 48000,
              Number(packet.channels) || 2,
            );
          }

          return;
        }

        if (typeof opts.onEvent === 'function') {
          opts.onEvent(packet);
        }
      };

      try {
        // Native signature:
        // startProcessCapture(pid, onPacket, { includeProcessTree })
        const captureId = addon.startProcessCapture(
          pid,
          onPacket,
          { includeProcessTree },
        );

        if (!Number.isInteger(captureId) || captureId <= 0) {
          return {
            ok: false,
            error: 'native-capture-start-failed',
          };
        }

        return {
          ok: true,
          captureId,
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    stopProcessCapture: (id) => {
      const captureId = Number(id);

      if (!Number.isInteger(captureId) || captureId <= 0) {
        return false;
      }

      return addon.stopProcessCapture(captureId);
    },

    stopAllCaptures: () => addon.stopAllCaptures(),
  };
}

function sendToMain(message) {
  if (parentPort && typeof parentPort.postMessage === 'function') {
    parentPort.postMessage(message);
  }
}

const nativeAdapter = buildNativeAdapter();

const parentPid =
  Number(process.env.BLACK_STREAM_MAIN_PID || 0) || process.pid;

let pollTimer = null;

const engine = createWindowsAudioMixerEngine({
  selfPid: parentPid,
  nativeAdapter,

  onMixedPcm: (packet) => {
    const buffer = packet.pcm.buffer.slice(
      packet.pcm.byteOffset,
      packet.pcm.byteOffset + packet.pcm.byteLength,
    );

    sendToMain({
      type: 'pcm',
      payload: {
        sequence: packet.sequence,
        sampleRate: packet.sampleRate,
        channels: packet.channels,
        frames: packet.frames,
        peakLeft: packet.peakLeft,
        peakRight: packet.peakRight,
        activeSourceCount: packet.activeSourceCount,
        pcmBuffer: buffer,
      },
    });
  },

  onStateChange: (state) => {
    sendToMain({
      type: 'state',
      payload: state,
    });
  },
});

function ensureSessionPollTimer() {
  if (pollTimer) return;

  pollTimer = setInterval(() => {
    const state = engine.getState();

    if (state.mode === 'muted') {
      stopSessionPollTimer();
      return;
    }

    engine.refreshSessionsAndReconcile();
  }, 1500);

  if (typeof pollTimer.unref === 'function') {
    pollTimer.unref();
  }
}

function stopSessionPollTimer() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function handleRequest(msg) {
  const { id, action, payload } = msg || {};
  let result;

  try {
    switch (action) {
      case 'getCapabilities':
        result = engine.getCapabilities();
        break;

      case 'listAudioApps':
        result = {
          ok: true,
          capabilities: engine.getCapabilities(),
          apps: engine.listAudioApps(),
        };
        break;

      case 'resolveWindowProcess':
        result = engine.resolveWindowProcess(payload || {});
        break;

      case 'startSession':
        result = engine.startSession(payload || {});

        if (result && result.state && result.state.mode !== 'muted') {
          ensureSessionPollTimer();
        } else {
          stopSessionPollTimer();
        }
        break;

      case 'updateMixer':
        result = engine.updateMixer(payload || {});
        break;

      case 'stopSession':
        stopSessionPollTimer();
        result = engine.stopSession();
        break;

      case 'getState':
        result = engine.getState();
        break;

      case 'shutdown':
        stopSessionPollTimer();
        engine.stopSession();
        result = { ok: true };
        break;

      default:
        result = {
          ok: false,
          error: `unknown-action:${action}`,
        };
        break;
    }

    if (id !== undefined) {
      sendToMain({
        type: 'response',
        id,
        ok: true,
        result,
      });
    }
  } catch (err) {
    if (id !== undefined) {
      sendToMain({
        type: 'response',
        id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

if (parentPort && typeof parentPort.on === 'function') {
  parentPort.on('message', (event) => {
    const msg =
      event && typeof event === 'object' && 'data' in event
        ? event.data
        : event;

    handleRequest(msg);
  });

  sendToMain({
    type: 'ready',
    payload: {
      capabilities: engine.getCapabilities(),
    },
  });
}

process.on('exit', () => {
  stopSessionPollTimer();

  try {
    engine.stopSession();
  } catch {
    // Ignore teardown errors.
  }
});
