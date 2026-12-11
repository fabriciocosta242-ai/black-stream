/**
 * BLACK STREAM — Main-Process Windows Smart Audio Service (Etapa 6)
 *
 * Manages the isolated Electron `utilityProcess` worker (`windowsAudioWorker.cjs`)
 * so native WASAPI Process Loopback capture and multi-app mixing never block
 * the main thread, and handles safe teardown and crash recovery.
 */

const path = require('node:path');

const WORKER_REQUEST_TIMEOUT_MS = 4000;

function createWindowsAudioService(options = {}) {
  const utilityProcessApi = options.utilityProcess || null;
  const workerScriptPath =
    options.workerScriptPath || path.join(__dirname, 'windowsAudioWorker.cjs');
  const onPcmFrame = typeof options.onPcmFrame === 'function' ? options.onPcmFrame : () => {};
  const onStateChange =
    typeof options.onStateChange === 'function' ? options.onStateChange : () => {};
  const onLog = typeof options.onLog === 'function' ? options.onLog : () => {};

  let worker = null;
  let nextRequestId = 1;
  let lastKnownState = null;
  const pendingRequests = new Map();

  function rejectAllPending(reason) {
    for (const [id, entry] of pendingRequests.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      pendingRequests.delete(id);
    }
  }

  function buildUnavailableCapabilities(reason) {
    return {
      supported: false,
      platform: process.platform,
      nativeModuleLoaded: false,
      processLoopbackSupported: false,
      microphoneCaptureAllowed: false,
      systemLoopbackFallbackAllowed: false,
      windowsBuild: null,
      reason:
        reason ||
        (process.platform !== 'win32'
          ? 'Captura de áudio exclusiva por aplicativo (WASAPI) disponível apenas no Desktop Windows.'
          : 'Serviço auxiliar de áudio Windows indisponível nesta sessão.'),
    };
  }

  function ensureWorker() {
    if (worker) return worker;
    if (!utilityProcessApi || typeof utilityProcessApi.fork !== 'function') {
      return null;
    }

    try {
      const child = utilityProcessApi.fork(workerScriptPath, [], {
        serviceName: 'BLACK STREAM Smart Audio Worker',
        env: {
          ...process.env,
          BLACK_STREAM_MAIN_PID: String(process.pid),
        },
      });

      child.on('message', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'response') {
          const pending = pendingRequests.get(msg.id);
          if (pending) {
            clearTimeout(pending.timer);
            pendingRequests.delete(msg.id);
            if (msg.ok) {
              pending.resolve(msg.result);
            } else {
              pending.reject(new Error(msg.error || 'windows-audio-worker-error'));
            }
          }
          return;
        }
        if (msg.type === 'pcm' && msg.payload) {
          onPcmFrame(msg.payload);
          return;
        }
        if (msg.type === 'state' && msg.payload) {
          lastKnownState = msg.payload;
          onStateChange(msg.payload);
        }
      });

      child.on('exit', (code) => {
        if (worker === child) {
          worker = null;
        }
        rejectAllPending(`windows-audio-worker-exited:${code}`);
        onLog('windows-audio-worker-exit', { code });
      });

      worker = child;
      return worker;
    } catch (err) {
      onLog('windows-audio-worker-fork-failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  function invokeWorker(action, payload) {
    const child = ensureWorker();
    if (!child) {
      return Promise.reject(new Error('utility-process-unavailable'));
    }

    return new Promise((resolve, reject) => {
      const id = nextRequestId++;
      const timer = setTimeout(() => {
        pendingRequests.delete(id);
        reject(new Error(`windows-audio-timeout:${action}`));
      }, WORKER_REQUEST_TIMEOUT_MS);

      pendingRequests.set(id, { resolve, reject, timer });
      try {
        child.postMessage({ id, action, payload });
      } catch (err) {
        clearTimeout(timer);
        pendingRequests.delete(id);
        reject(err);
      }
    });
  }

  async function getCapabilities() {
    if (process.platform !== 'win32') {
      return buildUnavailableCapabilities();
    }
    try {
      return await invokeWorker('getCapabilities');
    } catch (err) {
      return buildUnavailableCapabilities(
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  async function listAudioApps() {
    if (process.platform !== 'win32') {
      return {
        ok: false,
        capabilities: buildUnavailableCapabilities(),
        apps: [],
      };
    }
    try {
      return await invokeWorker('listAudioApps');
    } catch (err) {
      return {
        ok: false,
        capabilities: buildUnavailableCapabilities(
          err instanceof Error ? err.message : String(err),
        ),
        apps: [],
      };
    }
  }

  async function resolveWindowProcess(payload) {
    if (process.platform !== 'win32') {
      return { ok: false, error: 'non-windows-platform' };
    }
    try {
      return await invokeWorker('resolveWindowProcess', payload || {});
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async function startSession(config) {
    if (process.platform !== 'win32') {
      return {
        ok: false,
        error: 'non-windows-platform',
        state: {
          mode: 'muted',
          status: 'unsupported',
          capabilities: buildUnavailableCapabilities(),
          notice:
            'Captura de áudio por aplicativo disponível apenas no Desktop Windows. Nenhum fallback de áudio global foi ativado.',
          errorCode: 'non-windows-platform',
          sharedProcessWarning: null,
          targetApp: null,
          selectedApps: [],
          availableApps: [],
          activeCapturePids: [],
          sampleRate: 48000,
          channels: 2,
          allowSystemLoopbackFallback: false,
          capturesMicrophone: false,
        },
      };
    }
    try {
      const res = await invokeWorker('startSession', config || {});
      if (res && res.state) {
        lastKnownState = res.state;
      }
      return res;
    } catch (err) {
      const caps = buildUnavailableCapabilities(
        err instanceof Error ? err.message : String(err),
      );
      return {
        ok: false,
        error: 'worker-start-failed',
        state: {
          mode: 'muted',
          status: 'error',
          capabilities: caps,
          notice:
            'Não foi possível iniciar o serviço de áudio inteligente do Windows. A transmissão seguirá sem áudio para evitar vazamento do sistema.',
          errorCode: 'worker-start-failed',
          sharedProcessWarning: null,
          targetApp: null,
          selectedApps: [],
          availableApps: [],
          activeCapturePids: [],
          sampleRate: 48000,
          channels: 2,
          allowSystemLoopbackFallback: false,
          capturesMicrophone: false,
        },
      };
    }
  }

  async function updateMixer(update) {
    if (!worker) {
      return { ok: false, error: 'session-not-active', state: lastKnownState };
    }
    try {
      const res = await invokeWorker('updateMixer', update || {});
      if (res && res.state) {
        lastKnownState = res.state;
      }
      return res;
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        state: lastKnownState,
      };
    }
  }

  async function stopSession() {
    if (!worker) {
      return { ok: true, state: lastKnownState };
    }
    try {
      const res = await invokeWorker('stopSession');
      if (res && res.state) {
        lastKnownState = res.state;
      }
      return res;
    } catch {
      return { ok: true, state: lastKnownState };
    }
  }

  function shutdown() {
    if (!worker) return;
    const child = worker;
    worker = null;
    try {
      child.postMessage({ action: 'shutdown' });
    } catch {
      // ignore
    }
    try {
      child.kill();
    } catch {
      // ignore
    }
    rejectAllPending('windows-audio-service-shutdown');
  }

  return {
    getCapabilities,
    listAudioApps,
    resolveWindowProcess,
    startSession,
    updateMixer,
    stopSession,
    shutdown,
  };
}

module.exports = {
  createWindowsAudioService,
};
