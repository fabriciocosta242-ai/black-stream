'use strict';

/**
 * BLACK STREAM 1.0.6 — Electron Adapter for Standalone libdatachannel C++ Helper
 *
 * Bridges BLACK STREAM's existing authenticated P2PSignalEnvelope signaling
 * (rooms, private invites, friends, STUN/TURN) AND synchronized WASAPI 48 kHz
 * stereo Float32 PCM audio to the process-isolated Windows x64 native binary
 * `native/black-engine-webrtc/bin/black_engine_webrtc.exe`.
 *
 * Hardened guarantees:
 *  - ZERO resident process when idle (spawns ONLY inside start(), terminates inside stop()).
 *  - Always spawns processes directly with shell disabled (zero DEP0190, zero command injection surface).
 *  - ZERO raw video pixels over stdio IPC (only compact JSON-lines control/SDP/ICE/telemetry).
 *  - Authenticated localhost-only (127.0.0.1) binary TCP pipe for WASAPI Float32 PCM -> native Opus track.
 *  - Bounded socket backpressure (drops oldest/excess PCM frames if write buffer > 64 KB so audio latency never grows).
 *  - Bidirectional ICE candidate queueing + "a=" normalization + strict credential redaction.
 *  - Preserves existing WASAPI modules 100% untouched.
 */

const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const {
  probeNativeWebRtcHelper,
  formatIceServersForHelper,
  redactSensitiveText,
  parseJsonLine,
  BLACK_ENGINE_WEBRTC_META,
} = require('../native/black-engine-webrtc/index.cjs');

const DEFAULT_START_TIMEOUT_MS = 10000;
const DEFAULT_STOP_TIMEOUT_MS = 2500;
const MAX_QUEUED_CANDIDATES_PER_PEER = 128;
const MAX_SIGNALING_TRACE_EVENTS = 120;
const AUDIO_PIPE_MAX_BACKPRESSURE_BYTES = 64 * 1024;
const AUDIO_PIPE_MAGIC = Buffer.from('BSAP', 'ascii');

function normalizeIceCandidateString(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (s.startsWith('a=')) {
    s = s.slice(2).trim();
  }
  return s;
}

function isMdnsLocalCandidate(cand) {
  if (typeof cand !== 'string') return false;
  return /\.local(?:\s|$)/i.test(cand);
}

function buildAudioPipeHandshake(token) {
  const tokenBuf = Buffer.from(String(token || ''), 'utf8');
  const header = Buffer.allocUnsafe(8 + tokenBuf.length);
  AUDIO_PIPE_MAGIC.copy(header, 0);
  header.writeUInt32LE(tokenBuf.length, 4);
  if (tokenBuf.length > 0) {
    tokenBuf.copy(header, 8);
  }
  return header;
}

/**
 * Encodes a WASAPI mixer PCM packet (`{ sampleRate, channels, frames, pcmBuffer }`)
 * into the compact binary frame expected by NativeOpusAudioBridge:
 *   [uint32LE sampleRate][uint32LE channels][uint32LE frames][Float32LE interleaved...]
 * Applies host outgoing volume/mute cleanly without altering protected WASAPI modules.
 */
function encodeAudioPcmPacket(packet, control = { volume: 1, muted: false }) {
  if (!packet || typeof packet !== 'object') return null;
  const sampleRate = Math.max(8000, Math.min(192000, Math.trunc(Number(packet.sampleRate) || 48000)));
  const channels = Math.max(1, Math.min(8, Math.trunc(Number(packet.channels) || 2)));
  const raw = packet.pcmBuffer || packet.pcm || null;
  if (!raw) return null;

  let srcView = null;
  if (raw instanceof Float32Array) {
    srcView = raw;
  } else if (raw instanceof ArrayBuffer) {
    srcView = new Float32Array(raw);
  } else if (ArrayBuffer.isView(raw)) {
    srcView = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
  } else {
    return null;
  }

  const inferredFrames = Math.floor(srcView.length / channels);
  const frameCount = Math.min(
    inferredFrames,
    Number.isFinite(packet.frames) && packet.frames > 0 ? Math.trunc(packet.frames) : inferredFrames,
  );
  if (frameCount <= 0 || frameCount > 16384) return null;

  const totalSamples = frameCount * channels;
  const muted = Boolean(control && control.muted);
  const volume = muted
    ? 0
    : Math.max(0, Math.min(2, Number.isFinite(control?.volume) ? Number(control.volume) : 1));

  const outBuf = Buffer.allocUnsafe(12 + totalSamples * 4);
  outBuf.writeUInt32LE(sampleRate, 0);
  outBuf.writeUInt32LE(channels, 4);
  outBuf.writeUInt32LE(frameCount, 8);

  const dstFloats = new Float32Array(outBuf.buffer, outBuf.byteOffset + 12, totalSamples);
  if (muted || volume === 0) {
    dstFloats.fill(0);
  } else if (Math.abs(volume - 1) < 1e-4) {
    dstFloats.set(srcView.subarray(0, totalSamples));
  } else {
    for (let i = 0; i < totalSamples; i += 1) {
      const scaled = srcView[i] * volume;
      dstFloats[i] = scaled > 1 ? 1 : scaled < -1 ? -1 : scaled;
    }
  }
  return outBuf;
}

function normalizeOutboundRole(rawRole) {
  if (rawRole === 'viewer') return 'viewer';
  return 'host';
}

function buildOutboundSignalEnvelope(baseContext, helperEvent) {
  if (!helperEvent || !helperEvent.peerId) return null;
  const ctx = baseContext || {};
  const msgId = `native-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const fromRole = normalizeOutboundRole(ctx.fromRole);

  if (helperEvent.event === 'local_sdp' && helperEvent.sdp && helperEvent.type) {
    const kind = helperEvent.type === 'answer' ? 'answer' : 'offer';
    return {
      kind,
      roomName: ctx.roomName || 'local-experimental',
      channelId: ctx.channelId || 'local',
      fromPeerId: ctx.broadcasterPeerId || 'native-broadcaster',
      fromRole,
      fromPublishing: true,
      fromPlatform: 'desktop-windows',
      toPeerId: helperEvent.peerId,
      msgId,
      sdp: {
        type: helperEvent.type,
        sdp: helperEvent.sdp,
      },
      sentAt: Date.now(),
    };
  }

  if (helperEvent.event === 'local_candidate' && helperEvent.candidate) {
    const normalized = normalizeIceCandidateString(helperEvent.candidate);
    if (!normalized) return null;
    return {
      kind: 'ice-candidate',
      roomName: ctx.roomName || 'local-experimental',
      channelId: ctx.channelId || 'local',
      fromPeerId: ctx.broadcasterPeerId || 'native-broadcaster',
      fromRole,
      fromPublishing: true,
      fromPlatform: 'desktop-windows',
      toPeerId: helperEvent.peerId,
      msgId,
      candidate: {
        candidate: normalized,
        sdpMid: helperEvent.mid || '0',
        sdpMLineIndex: helperEvent.mid === '1' ? 1 : 0,
      },
      sentAt: Date.now(),
    };
  }

  return null;
}

class LibDataChannelHelperBackend extends EventEmitter {
  constructor(options = {}) {
    super();
    this.rootDir = options.rootDir || path.resolve(__dirname, '..');
    this.binaryPath = options.binaryPath || null;
    this.broadcasterPeerId = options.broadcasterPeerId || 'native-broadcaster';
    this.onOutboundSignal = typeof options.onOutboundSignal === 'function' ? options.onOutboundSignal : null;
    this.spawnImpl = typeof options.spawnImpl === 'function' ? options.spawnImpl : spawn;
    this.startTimeoutMs = Math.max(1000, Number(options.startTimeoutMs) || DEFAULT_START_TIMEOUT_MS);
    this.stopTimeoutMs = Math.max(500, Number(options.stopTimeoutMs) || DEFAULT_STOP_TIMEOUT_MS);

    this.proc = null;
    this.stdoutBuffer = '';
    this.running = false;
    this.sessionContext = null;
    this.runtimeInfo = null;
    this.knownPeers = new Set();
    this.peerSignaling = new Map();
    this.signalingTrace = [];
    this.helperErrors = [];
    this.rtcLogs = [];
    this.sdpDiagnostics = [];
    this.lastHelperStats = null;
    this.lastError = null;
    this.pendingStatsResolvers = [];
    this.pipeErrorCount = 0;
    this.stopping = false;
    this.lastExit = null;

    // Localhost WASAPI PCM -> Native Opus audio bridge state
    this.audioSocket = null;
    this.audioPipeConnected = false;
    this.audioPipePort = 0;
    this.audioControl = { volume: 1, muted: false };
    this.audioFramesPushed = 0;
    this.audioFramesDroppedBackpressure = 0;
  }

  _flushPendingStatsResolvers(fallbackStats = this.lastHelperStats) {
    while (this.pendingStatsResolvers.length > 0) {
      const resolve = this.pendingStatsResolvers.shift();
      if (resolve) {
        try {
          resolve(fallbackStats);
        } catch {
          // ignore resolver errors
        }
      }
    }
  }

  _handlePipeError(sourceLabel, err) {
    this.pipeErrorCount += 1;
    const code = err && typeof err === 'object' ? err.code : '';
    const rawMessage = err instanceof Error ? err.message : String(err || 'pipe-error');
    const safeMessage = redactSensitiveText(`${sourceLabel}: ${rawMessage}`);
    this.lastError = safeMessage;
    if (
      code === 'EPIPE' ||
      code === 'ERR_STREAM_DESTROYED' ||
      code === 'ERR_STREAM_WRITE_AFTER_END' ||
      code === 'EOF' ||
      code === 'ECONNRESET'
    ) {
      if (sourceLabel === 'stdin') {
        this.running = false;
      } else if (sourceLabel === 'audio-pipe') {
        this.audioPipeConnected = false;
      }
    }
    this._recordTrace({
      dir: 'pipe-error',
      source: sourceLabel,
      code: code || 'PIPE_ERROR',
      message: safeMessage,
    });
  }

  _recordTrace(entry) {
    this.signalingTrace.push({
      ts: Date.now(),
      ...entry,
    });
    if (this.signalingTrace.length > MAX_SIGNALING_TRACE_EVENTS) {
      this.signalingTrace.shift();
    }
  }

  _getOrCreatePeerState(peerId) {
    let st = this.peerSignaling.get(peerId);
    if (!st) {
      st = {
        createdAt: Date.now(),
        lastOfferAt: 0,
        remoteSdpApplied: false,
        pendingRemoteCandidates: [],
        localCandidatesEmitted: 0,
        remoteCandidatesReceived: 0,
        remoteCandidatesQueued: 0,
        remoteCandidatesForwarded: 0,
        remoteMdnsCandidates: 0,
        peerState: 'new',
        iceState: 'new',
        gatheringState: 'new',
      };
      this.peerSignaling.set(peerId, st);
    }
    return st;
  }

  getProbe() {
    return probeNativeWebRtcHelper({
      rootDir: this.rootDir,
      binaryPath: this.binaryPath || undefined,
    });
  }

  isRunning() {
    return Boolean(
      this.running &&
      this.proc &&
      !this.proc.killed &&
      this.proc.exitCode == null &&
      this.proc.signalCode == null,
    );
  }

  setAudioControl(patch = {}) {
    if (typeof patch.muted === 'boolean') {
      this.audioControl.muted = patch.muted;
    }
    if (Number.isFinite(patch.volume)) {
      this.audioControl.volume = Math.max(0, Math.min(2, Number(patch.volume)));
    }
    return { ...this.audioControl };
  }

  _connectAudioPipe(port, token) {
    this._closeAudioPipe();
    if (!Number.isFinite(port) || port <= 0) return;
    this.audioPipePort = Math.trunc(port);
    try {
      const sock = net.createConnection({ host: '127.0.0.1', port: this.audioPipePort });
      sock.setNoDelay(true);
      this.audioSocket = sock;

      sock.on('connect', () => {
        if (this.audioSocket !== sock || sock.destroyed || sock.writableEnded) return;
        try {
          sock.write(buildAudioPipeHandshake(token), (writeErr) => {
            if (writeErr) {
              this._handlePipeError('audio-pipe', writeErr);
            }
          });
          this.audioPipeConnected = true;
        } catch (err) {
          this._handlePipeError('audio-pipe', err);
          this.audioPipeConnected = false;
        }
      });

      sock.on('error', (err) => {
        if (this.audioSocket === sock) {
          this.audioPipeConnected = false;
        }
        this._handlePipeError('audio-pipe', err);
      });

      sock.on('close', () => {
        if (this.audioSocket === sock) {
          this.audioPipeConnected = false;
          this.audioSocket = null;
        }
      });
    } catch {
      this.audioPipeConnected = false;
      this.audioSocket = null;
    }
  }

  _closeAudioPipe() {
    this.audioPipeConnected = false;
    this.audioPipePort = 0;
    const sock = this.audioSocket;
    this.audioSocket = null;
    if (sock) {
      try {
        sock.destroy();
      } catch {
        // Ignore teardown socket errors
      }
    }
  }

  pushAudioPcmFrame(packet) {
    if (
      !this.isRunning() ||
      !this.audioPipeConnected ||
      !this.audioSocket ||
      this.audioSocket.destroyed ||
      this.audioSocket.writableEnded ||
      !this.audioSocket.writable
    ) {
      return false;
    }
    if (this.audioSocket.writableLength > AUDIO_PIPE_MAX_BACKPRESSURE_BYTES) {
      this.audioFramesDroppedBackpressure += 1;
      return false;
    }
    const framed = encodeAudioPcmPacket(packet, this.audioControl);
    if (!framed) return false;
    try {
      this.audioSocket.write(framed, (writeErr) => {
        if (writeErr) {
          this._handlePipeError('audio-pipe', writeErr);
        }
      });
      this.audioFramesPushed += 1;
      return true;
    } catch (err) {
      this._handlePipeError('audio-pipe', err);
      return false;
    }
  }

  _canWriteToChildStdin(child = this.proc) {
    return Boolean(
      child &&
      !child.killed &&
      child.exitCode == null &&
      child.signalCode == null &&
      child.stdin &&
      !child.stdin.destroyed &&
      !child.stdin.writableEnded &&
      child.stdin.writable,
    );
  }

  _sendCommand(payload) {
    if (!this._canWriteToChildStdin(this.proc)) {
      return false;
    }
    const serialized = `${JSON.stringify(payload)}\n`;
    try {
      const child = this.proc;
      child.stdin.write(serialized, 'utf8', (writeErr) => {
        if (writeErr && this.proc === child) {
          this._handlePipeError('stdin', writeErr);
        }
      });
      return true;
    } catch (err) {
      this._handlePipeError('stdin', err);
      return false;
    }
  }

  _handleHelperEvent(evt) {
    if (!evt || typeof evt !== 'object') return;
    if (evt.event === 'local_sdp' || evt.event === 'local_candidate') {
      const envelope = buildOutboundSignalEnvelope(this.sessionContext, evt);
      if (envelope) {
        const st = this._getOrCreatePeerState(evt.peerId);
        if (evt.event === 'local_candidate') {
          st.localCandidatesEmitted += 1;
        } else {
          if (envelope.kind === 'offer') {
            st.lastOfferAt = Date.now();
          }
          this._recordTrace({
            dir: 'helper->viewer',
            kind: envelope.kind,
            peerId: evt.peerId,
            sdpLength: envelope.sdp?.sdp?.length || 0,
          });
        }
        this.emit('signal', envelope);
        if (this.onOutboundSignal) {
          Promise.resolve(this.onOutboundSignal(envelope)).catch((err) => {
            this.lastError = redactSensitiveText(err instanceof Error ? err.message : String(err));
          });
        }
      }
      return;
    }

    if (evt.event === 'stats') {
      this.lastHelperStats = evt;
      this._checkNativeDelivery(evt);
      while (this.pendingStatsResolvers.length > 0) {
        const resolve = this.pendingStatsResolvers.shift();
        if (resolve) resolve(evt);
      }
      this.emit('stats', evt);
      return;
    }

    if (evt.event === 'peer_state' || evt.event === 'ice_state' || evt.event === 'gathering_state') {
      if (evt.peerId) {
        const st = this._getOrCreatePeerState(evt.peerId);
        if (evt.event === 'peer_state') st.peerState = evt.state || 'unknown';
        if (evt.event === 'ice_state') st.iceState = evt.state || 'unknown';
        if (evt.event === 'gathering_state') st.gatheringState = evt.state || 'unknown';
      }
      this._recordTrace({
        dir: 'helper-state',
        event: evt.event,
        peerId: evt.peerId || null,
        state: evt.state || 'unknown',
      });
      this.emit(evt.event, evt);
      return;
    }

    if (evt.event === 'pli' || evt.event === 'signaling_diag' || evt.event === 'audio_diag') {
      this._recordTrace({
        dir: 'helper-diag',
        event: evt.event,
        peerId: evt.peerId || null,
        kind: evt.kind || evt.event,
        message: evt.message ? redactSensitiveText(String(evt.message)) : undefined,
      });
      this.emit(evt.event, evt);
      return;
    }

    if (evt.event === 'rtc_log') {
      const logRecord = {
        ts: evt.ts || Date.now(),
        level: String(evt.level || 'info'),
        message: redactSensitiveText(String(evt.message || '')),
      };
      this.rtcLogs.push(logRecord);
      if (this.rtcLogs.length > 250) this.rtcLogs.shift();
      this.emit('rtc_log', logRecord);
      return;
    }

    if (evt.event === 'sdp_diag') {
      const sdpRecord = {
        ts: evt.ts || Date.now(),
        peerId: evt.peerId || null,
        direction: String(evt.direction || 'unknown'),
        type: String(evt.type || 'unknown'),
        summary: redactSensitiveText(String(evt.summary || '')),
      };
      this.sdpDiagnostics.push(sdpRecord);
      if (this.sdpDiagnostics.length > 30) this.sdpDiagnostics.shift();
      this.emit('sdp_diag', sdpRecord);
      return;
    }

    if (evt.event === 'error') {
      const safeMessage = redactSensitiveText(evt.message || evt.code || 'helper-error');
      this.lastError = safeMessage;
      const errRecord = {
        ts: Date.now(),
        code: evt.code || 'HELPER_ERROR',
        peerId: evt.peerId || null,
        message: safeMessage,
      };
      this.helperErrors.push(errRecord);
      if (this.helperErrors.length > 40) this.helperErrors.shift();
      this._recordTrace({ dir: 'helper-error', ...errRecord });
      this.emit('helper-error', errRecord);
    }
  }

  async start(config = {}) {
    if (this.isRunning()) {
      return { ok: true, alreadyRunning: true, ...(this.runtimeInfo || {}) };
    }

    const probe = this.getProbe();
    if (!probe.available) {
      throw new Error(
        `Backend libdatachannel indisponível (${probe.reason}). Compile black_engine_webrtc.exe via "node scripts/buildBlackEngineWebRtc.mjs".`,
      );
    }

    const source = config.captureApi === 'wgc-window'
      ? 'wgc-window'
      : (config.captureApi === 'synthetic' ? 'synthetic' : 'dxgi');

    if (source === 'wgc-window' && !config.hwnd && !config.windowQuery) {
      throw new Error(
        'Captura exclusiva wgc-window exige hwnd ou windowQuery; substituição silenciosa por monitor é proibida.',
      );
    }

    const formattedIce = formatIceServersForHelper(config.iceServers || []);
    if (config.iceServers?.length && !formattedIce.length)
      throw new Error('Nenhum servidor ICE válido para a transmissão nativa.');
    const enableAudio = Boolean(config.enableAudio);
    const audioPipeToken = enableAudio ? crypto.randomBytes(16).toString('hex') : '';
    if (config.gpuPreference === 'cpu') {
      throw new Error(
        'BLACK ENGINE NATIVE exige codificador H.264 em GPU; modo CPU (SW) deve usar o motor convencional Chromium/WebRTC.',
      );
    }
    const gpuPreference =
      config.gpuPreference === 'dedicated' || config.gpuPreference === 'integrated'
        ? config.gpuPreference
        : 'auto';

    this.sessionContext = {
      roomName: config.roomName || 'local-experimental',
      channelId: config.channelId || 'local',
      broadcasterPeerId: config.broadcasterPeerId || this.broadcasterPeerId,
      fromRole: config.fromRole || 'broadcaster',
    };
    this.knownPeers.clear();
    this.peerSignaling.clear();
    this.encoderProgress = null;
    this.lastViewerRefreshAt = 0;
    this.signalingTrace = [];
    this.helperErrors = [];
    this.rtcLogs = [];
    this.sdpDiagnostics = [];
    this.lastError = null;
    this.runtimeInfo = null;
    this.lastHelperStats = null;
    this.stdoutBuffer = '';
    this.audioFramesPushed = 0;
    this.audioFramesDroppedBackpressure = 0;
    this._closeAudioPipe();

    const helperArgs = ['--mode', 'server'];
    if (config.verboseRtc) helperArgs.push('--verbose-rtc');
    this.stopping = false;
    this.lastExit = null;
    this.pipeErrorCount = 0;
    const child = this.spawnImpl(probe.binaryPath, helperArgs, {
      cwd: path.dirname(probe.binaryPath),
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });
    this.proc = child;

    // Critical Electron main-process protection: attach error listeners on every stdio stream
    // immediately after spawn so async EPIPE / ERR_STREAM_DESTROYED events on unexpected helper exit
    // are ALWAYS handled cleanly instead of crashing Electron with an uncaught exception dialog.
    if (child.stdin && typeof child.stdin.on === 'function') {
      child.stdin.on('error', (err) => {
        if (this.proc === child) this._handlePipeError('stdin', err);
      });
    }
    if (child.stdout && typeof child.stdout.on === 'function') {
      child.stdout.on('error', (err) => {
        if (this.proc === child) this._handlePipeError('stdout', err);
      });
    }
    if (child.stderr && typeof child.stderr.on === 'function') {
      child.stderr.on('error', (err) => {
        if (this.proc === child) this._handlePipeError('stderr', err);
      });
    }

    const startedEvent = await new Promise((resolve, reject) => {
      let settled = false;
      let startedSuccessfully = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Timeout aguardando inicialização do black_engine_webrtc.exe.'));
        }
      }, this.startTimeoutMs);

      const finishOk = (info) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.running = true;
        startedSuccessfully = true;
        resolve(info);
      };

      const finishErr = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      let sentStart = false;
      const sendStartCmd = () => {
        if (sentStart) return;
        sentStart = true;

        const sent = this._sendCommand({
          cmd: 'start',
          source,
          monitorIndex: Number.isFinite(config.monitorIndex) ? config.monitorIndex : 0,
          windowQuery: config.windowQuery || '',
          hwnd: Number.isFinite(config.hwnd) ? config.hwnd : 0,
          width: Number(config.width || 1920),
          height: Number(config.height || 1080),
          fps: Number(config.fps || 60),
          bitrateMbps: Math.max(1.5, Math.min(80, Number(config.requestedBitrateMbps || 12))),
          gpuPreference,
          enableAudio,
          audioBitrateKbps: Number(config.audioBitrateKbps || 128),
          audioPipeToken,
          iceServers: formattedIce,
        });
        if (!sent) {
          finishErr(new Error('Falha ao enviar comando start para black_engine_webrtc.exe (pipe indisponível).'));
        }
      };

      child.stdout.on('data', (chunk) => {
        this.stdoutBuffer += chunk.toString('utf8');
        let nl = this.stdoutBuffer.indexOf('\n');
        while (nl !== -1) {
          const line = this.stdoutBuffer.slice(0, nl);
          this.stdoutBuffer = this.stdoutBuffer.slice(nl + 1);
          const parsed = parseJsonLine(line);
          if (parsed) {
            if (parsed.event === 'ready') {
              if (parsed.version !== BLACK_ENGINE_WEBRTC_META.version) {
                finishErr(new Error('Motor de vídeo desatualizado. Recompile o módulo nativo.'));
                return;
              }
              sendStartCmd();
            } else if (parsed.event === 'started' && parsed.ok) {
              finishOk(parsed);
            } else if (!settled && parsed.event === 'error') {
              const failure = new Error(redactSensitiveText(parsed.message || parsed.code || 'PIPELINE_INIT_FAILED'));
              if (parsed.code === 'NO_VIDEO_OUTPUT' && ['dedicated', 'integrated'].includes(parsed.retryGpu))
                failure.retryGpu = parsed.retryGpu;
              finishErr(failure);
            } else {
              this._handleHelperEvent(parsed);
            }
          }
          nl = this.stdoutBuffer.indexOf('\n');
        }
      });

      child.stderr.on('data', (chunk) => {
        const safeMsg = redactSensitiveText(chunk.toString('utf8').trim());
        if (safeMsg) {
          this.emit('stderr', safeMsg);
        }
      });

      child.on('error', (err) => {
        this.running = false;
        this._flushPendingStatsResolvers(this.lastHelperStats);
        finishErr(err);
      });

      child.on('exit', (code, signal) => {
        if (this.proc !== child) return;
        const unexpected = !this.stopping;
        this.running = false;
        this.proc = null;
        this.lastExit = { code, signal, unexpected };
        this._recordTrace({ dir: 'helper-exit', code, signal, unexpected });
        this._closeAudioPipe();
        this._flushPendingStatsResolvers(this.lastHelperStats);
        if (!settled) {
          finishErr(new Error(`black_engine_webrtc.exe encerrou antes de iniciar (code=${code}, signal=${signal}).`));
        } else if (startedSuccessfully && unexpected) {
          this.emit('exit', { code, signal });
        }
      });
    });

    if (enableAudio && Number(startedEvent?.audioPipePort) > 0) {
      this._connectAudioPipe(Number(startedEvent.audioPipePort), audioPipeToken);
    }

    this.runtimeInfo = {
      backend: BLACK_ENGINE_WEBRTC_META.backendId,
      tlsBackend: startedEvent?.tlsBackend || probe?.meta?.tlsBackend || 'unknown',
      tlsLibraryVersion: startedEvent?.tlsLibraryVersion || null,
      opusCompiled: Boolean(startedEvent?.opusCompiled),
      audioActive: Boolean(startedEvent?.audioActive),
      audioMode: startedEvent?.audioMode || 'experimental-video-only',
      audioPipePort: Number(startedEvent?.audioPipePort || 0),
      gpu: startedEvent?.gpu || null,
      encoder: startedEvent?.encoder || null,
      adapterEncoderMatched:
        typeof startedEvent?.adapterEncoderMatched === 'boolean'
          ? startedEvent.adapterEncoderMatched
          : null,
      attemptedEncoders: Array.isArray(startedEvent?.attemptedEncoders)
        ? startedEvent.attemptedEncoders
        : [],
    };

    return {
      ok: true,
      ...this.runtimeInfo,
    };
  }

  sendH264AccessUnit() {
    return this.isRunning();
  }

  _flushPendingRemoteCandidates(peerId) {
    const st = this.peerSignaling.get(peerId);
    if (!st || !st.remoteSdpApplied || st.pendingRemoteCandidates.length === 0) return 0;
    const queued = st.pendingRemoteCandidates.splice(0);
    let flushed = 0;
    for (const item of queued) {
      if (this._sendCommand({
        cmd: 'remote_candidate',
        peerId,
        candidate: item.candidate,
        mid: item.mid,
      })) {
        st.remoteCandidatesForwarded += 1;
        flushed += 1;
      }
    }
    return flushed;
  }

  // Use the existing diagnostics poll. No timers survive peer/session teardown.
  _checkNativeDelivery(stats, now = Date.now()) {
    if (!this.isRunning() || !Array.isArray(stats.peers)) return;
    let requested = false;
    // One encoder is shared by all viewers. Only nudge it when fresh input
    // continues after a successful start. Never tear down WASAPI or ICE.
    const fresh = stats.freshFramesSubmitted;
    const encoded = stats.encodedFrames;
    const progress = this.encoderProgress;
    if (!Number.isSafeInteger(fresh) || !Number.isSafeInteger(encoded) || encoded <= 0 ||
        !stats.peers.some(p => p?.remoteDescriptionApplied && p.state === 'connected' &&
          this.knownPeers.has(p.peerId) && this.peerSignaling.has(p.peerId))) {
      this.encoderProgress = null;
    } else if (!progress || encoded !== progress.encoded || fresh < progress.fresh) {
      this.encoderProgress = {fresh, encoded, since:now, attempts:0};
    } else {
      if (fresh === progress.fresh) progress.since = now;
      else if (now - progress.since >= 3000 && progress.attempts < 2) {
        progress.attempts++;
        progress.since = now;
        requested = this.requestKeyFrame();
        this._recordTrace({dir:'recovery', kind:'encoder-keyframe', requested});
      }
      progress.fresh = fresh;
    }
    for (const p of stats.peers) {
      const id = p?.peerId;
      const st = this.peerSignaling.get(id);
      if (!st || !this.knownPeers.has(id) || !p.remoteDescriptionApplied) continue;
      const state = String(p.state).toLowerCase();
      const ice = String(p.iceState).toLowerCase();
      if (state === 'connected' || ice === 'connected' || ice === 'completed' ||
          st.peerState === 'connected' || ['connected','completed'].includes(st.iceState) ||
          p.framesSent > 0) st.established = true;
      if (!st.established && !st.recoveryUsed && st.answerAt != null &&
          now - st.answerAt >= 10000 && ['new','connecting','failed'].includes(state) &&
          ['new','checking','failed','disconnected'].includes(ice)) {
        st.recoveryUsed = true;
        this._recordTrace({dir:'recovery', kind:'ice-reoffer', peerId:id});
        void this.handleSignal({kind:'peer-hello', fromPeerId:id, forceRestart:true})
          .catch(() => this._recordTrace({dir:'recovery', kind:'reoffer-failed', peerId:id}));
        continue;
      }
      if (state !== 'connected' || !Number.isFinite(p.framesSent) ||
          !Number.isFinite(stats.encodedFrames)) {
        st.delivery = null;
        continue;
      }
      const last = st.delivery;
      if (!last || last.sent !== p.framesSent || stats.encodedFrames <= last.encoded) {
        st.delivery = {sent:p.framesSent, encoded:stats.encodedFrames, since:now,
          attempts:last?.sent === p.framesSent ? last.attempts : 0};
        continue;
      }
      last.encoded = stats.encodedFrames;
      if (now - last.since >= 2500 && last.attempts < 2) {
        if (!requested) requested = this.requestKeyFrame();
        if (requested) {
          last.attempts++;
          last.since = now;
          this._recordTrace({dir:'recovery', kind:'video-keyframe', peerId:id});
        }
      }
    }
  }

  async handleSignal(envelope) {
    if (!this.isRunning() || !envelope || typeof envelope !== 'object') throw new Error('Sessão nativa indisponível.');
    const peerId = envelope.fromPeerId;
    if (!peerId) throw new Error('Sinal nativo sem origem.');

    if (envelope.kind === 'peer-bye') {
      await this.removePeer(peerId);
      return null;
    }

    if (envelope.kind === 'peer-hello' && envelope.reason === 'video-refresh') {
      const state = this.peerSignaling.get(peerId);
      if (this.knownPeers.has(peerId) && state &&
          (state.peerState === 'connected' || ['connected', 'completed'].includes(state.iceState))) {
        const now = Date.now();
        if (now - (this.lastViewerRefreshAt ?? 0) >= 2500 && this.requestKeyFrame())
          this.lastViewerRefreshAt = now;
      }
      return null;
    }

    if (envelope.kind === 'peer-hello' || envelope.forceRestart) {
      const existingState = this.peerSignaling.get(peerId);
      const existingPeerState = String(existingState?.peerState || '').toLowerCase();
      const existingIceState = String(existingState?.iceState || '').toLowerCase();
      const isHealthyPeer =
        existingPeerState === 'connected' ||
        existingIceState === 'connected' ||
        existingIceState === 'completed';
      const isStuckOrBrokenPeer =
        existingPeerState === 'failed' ||
        existingPeerState === 'disconnected' ||
        existingPeerState === 'closed' ||
        existingIceState === 'failed' ||
        existingIceState === 'disconnected' ||
        existingIceState === 'closed';
      const offerAnchorTs =
        existingState && (existingState.lastOfferAt || existingState.createdAt)
          ? existingState.lastOfferAt || existingState.createdAt
          : 0;
      const isUnansweredStalePeer =
        Boolean(existingState) &&
        !existingState.remoteSdpApplied &&
        offerAnchorTs > 0 &&
        Date.now() - offerAnchorTs >= 2200;

      const shouldReplaceExisting =
        this.knownPeers.has(peerId) &&
        (Boolean(envelope.forceRestart) ||
          isStuckOrBrokenPeer ||
          (!isHealthyPeer && isUnansweredStalePeer));

      if (shouldReplaceExisting) {
        this._sendCommand({ cmd: 'remove_peer', peerId });
        this.knownPeers.delete(peerId);
        this.peerSignaling.delete(peerId);
      }
      if (!this.knownPeers.has(peerId)) {
        this.knownPeers.add(peerId);
        const nextState = this._getOrCreatePeerState(peerId);
        nextState.createdAt = Date.now();
        nextState.recoveryUsed = Boolean(existingState?.recoveryUsed);
        this._recordTrace({
          dir: 'viewer->helper',
          kind: 'peer-hello',
          peerId,
          replacedStale: shouldReplaceExisting,
          forceRestart: Boolean(envelope.forceRestart),
        });
        if (!this._sendCommand({ cmd: 'add_peer', peerId, createOffer: true })) {
          this.knownPeers.delete(peerId);
          this.peerSignaling.delete(peerId);
          throw new Error('Pipe nativo indisponível para adicionar espectador.');
        }
      }
      return null;
    }

    if (envelope.kind === 'offer' && envelope.sdp && envelope.sdp.sdp) {
      if (!this.knownPeers.has(peerId)) {
        this.knownPeers.add(peerId);
        if (!this._sendCommand({ cmd: 'add_peer', peerId, createOffer: false })) {
          this.knownPeers.delete(peerId);
          throw new Error('Pipe nativo indisponível para adicionar espectador.');
        }
      }
      const st = this._getOrCreatePeerState(peerId);
      this._recordTrace({ dir: 'viewer->helper', kind: 'offer', peerId, sdpLength: envelope.sdp.sdp.length });
      const sent = this._sendCommand({
        cmd: 'remote_sdp',
        peerId,
        type: 'offer',
        sdp: envelope.sdp.sdp,
      });
      if (sent) {
        st.remoteSdpApplied = true;
        this._flushPendingRemoteCandidates(peerId);
      } else {
        throw new Error('Pipe nativo indisponível para SDP remoto.');
      }
      return null;
    }

    if (envelope.kind === 'answer' && envelope.sdp && envelope.sdp.sdp) {
      const st = this._getOrCreatePeerState(peerId);
      this._recordTrace({ dir: 'viewer->helper', kind: 'answer', peerId, sdpLength: envelope.sdp.sdp.length });
      const sent = this._sendCommand({
        cmd: 'remote_sdp',
        peerId,
        type: 'answer',
        sdp: envelope.sdp.sdp,
      });
      if (sent) {
        st.answerAt ??= Date.now();
        st.remoteSdpApplied = true;
        this._flushPendingRemoteCandidates(peerId);
      } else {
        throw new Error('Pipe nativo indisponível para SDP remoto.');
      }
      return null;
    }

    if (envelope.kind === 'ice-candidate' && envelope.candidate && envelope.candidate.candidate) {
      const normCand = normalizeIceCandidateString(envelope.candidate.candidate);
      if (!normCand) return null;
      const mid = envelope.candidate.sdpMid || '0';
      const st = this._getOrCreatePeerState(peerId);
      st.remoteCandidatesReceived += 1;
      if (isMdnsLocalCandidate(normCand)) {
        st.remoteMdnsCandidates += 1;
      }

      if (!st.remoteSdpApplied) {
        if (st.pendingRemoteCandidates.length >= MAX_QUEUED_CANDIDATES_PER_PEER) {
          st.pendingRemoteCandidates.shift();
        }
        st.pendingRemoteCandidates.push({ candidate: normCand, mid });
        st.remoteCandidatesQueued += 1;
        return null;
      }

      if (this._sendCommand({
        cmd: 'remote_candidate',
        peerId,
        candidate: normCand,
        mid,
      })) {
        st.remoteCandidatesForwarded += 1;
      } else {
        throw new Error('Pipe nativo indisponível para candidato ICE.');
      }
      return null;
    }

    return null;
  }

  async removePeer(peerId) {
    if (!peerId) return;
    this.knownPeers.delete(peerId);
    this.peerSignaling.delete(peerId);
    if (this.isRunning()) {
      this._sendCommand({ cmd: 'remove_peer', peerId });
    }
  }

  requestKeyFrame() {
    if (!this.isRunning()) return false;
    return this._sendCommand({ cmd: 'request_keyframe' });
  }

  updateBitrateMbps(bitrateMbps) {
    if (!this.isRunning()) return false;
    const clamped = Math.max(1.5, Math.min(80, Number(bitrateMbps) || 12));
    return this._sendCommand({ cmd: 'set_bitrate', bitrateMbps: clamped });
  }

  async requestStats(timeoutMs = 2000) {
    if (!this.isRunning()) return this.lastHelperStats;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = this.pendingStatsResolvers.indexOf(onStats);
        if (idx >= 0) this.pendingStatsResolvers.splice(idx, 1);
        resolve(this.lastHelperStats);
      }, timeoutMs);
      const onStats = (stats) => {
        clearTimeout(timer);
        resolve(stats);
      };
      this.pendingStatsResolvers.push(onStats);
      this._sendCommand({ cmd: 'get_stats' });
    });
  }

  async stop() {
    this.stopping = true;
    this._closeAudioPipe();
    const child = this.proc;
    this.running = false;
    this.runtimeInfo = null;
    this.knownPeers.clear();
    this.peerSignaling.clear();
    this.encoderProgress = null;
    this.lastViewerRefreshAt = 0;
    this._flushPendingStatsResolvers(this.lastHelperStats);
    if (!child) return;

    if (child.killed || child.exitCode !== null || child.signalCode !== null) {
      if (this.proc === child) {
        this.proc = null;
      }
      return;
    }

    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (this.proc === child) {
          this.proc = null;
        }
        resolve();
      };
      const killTimer = setTimeout(() => {
        try {
          if (!child.killed && child.exitCode === null && child.signalCode === null) {
            child.kill();
          }
        } catch {
          // ignore
        }
        finish();
      }, this.stopTimeoutMs);

      child.once('exit', () => {
        clearTimeout(killTimer);
        finish();
      });

      if (this._canWriteToChildStdin(child)) {
        this._sendCommand({ cmd: 'stop' });
        try {
          if (child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded && child.stdin.writable) {
            child.stdin.end();
          }
        } catch (err) {
          this._handlePipeError('stdin', err);
        }
      } else {
        try {
          if (!child.killed && child.exitCode === null && child.signalCode === null) {
            child.kill();
          }
        } catch {
          // ignore
        }
      }
    });
  }

  getDiagnostics() {
    const peerSignalingSummary = {};
    for (const [peerId, st] of this.peerSignaling.entries()) {
      peerSignalingSummary[peerId] = {
        remoteSdpApplied: st.remoteSdpApplied,
        pendingRemoteCandidates: st.pendingRemoteCandidates.length,
        localCandidatesEmitted: st.localCandidatesEmitted,
        remoteCandidatesReceived: st.remoteCandidatesReceived,
        remoteCandidatesQueued: st.remoteCandidatesQueued,
        remoteCandidatesForwarded: st.remoteCandidatesForwarded,
        remoteMdnsCandidates: st.remoteMdnsCandidates,
        peerState: st.peerState,
        iceState: st.iceState,
        gatheringState: st.gatheringState,
      };
    }
    return {
      backendId: BLACK_ENGINE_WEBRTC_META.backendId,
      libdatachannelVersion: BLACK_ENGINE_WEBRTC_META.libdatachannelVersion,
      tlsBackend: this.runtimeInfo?.tlsBackend || this.lastHelperStats?.tlsBackend || BLACK_ENGINE_WEBRTC_META.tlsBackend,
      tlsLibraryVersion: this.runtimeInfo?.tlsLibraryVersion || this.lastHelperStats?.tlsLibraryVersion || null,
      opusCompiled: this.runtimeInfo?.opusCompiled ?? this.lastHelperStats?.opusCompiled ?? null,
      audioActive: this.runtimeInfo?.audioActive ?? false,
      audioMode: this.runtimeInfo?.audioMode || this.lastHelperStats?.audioMode || BLACK_ENGINE_WEBRTC_META.audioMode,
      audioPipeConnected: this.audioPipeConnected,
      audioFramesPushed: this.audioFramesPushed,
      audioFramesDroppedBackpressure: this.audioFramesDroppedBackpressure,
      audioControl: { ...this.audioControl },
      pipeErrorCount: this.pipeErrorCount,
      lastExit: this.lastExit,
      rtcpCapabilities: BLACK_ENGINE_WEBRTC_META.rtcpCapabilities,
      running: this.isRunning(),
      activePeerCount: this.knownPeers.size,
      lastError: this.lastError,
      helperErrors: this.helperErrors.slice(),
      rtcLogs: this.rtcLogs.slice(),
      sdpDiagnostics: this.sdpDiagnostics.slice(),
      peerSignaling: peerSignalingSummary,
      signalingTrace: this.signalingTrace.slice(-40),
      lastHelperStats: this.lastHelperStats,
    };
  }
}

module.exports = {
  normalizeIceCandidateString,
  isMdnsLocalCandidate,
  buildAudioPipeHandshake,
  encodeAudioPcmPacket,
  buildOutboundSignalEnvelope,
  LibDataChannelHelperBackend,
};
