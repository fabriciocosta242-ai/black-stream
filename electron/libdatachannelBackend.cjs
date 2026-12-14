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

function buildOutboundSignalEnvelope(baseContext, helperEvent) {
  if (!helperEvent || !helperEvent.peerId) return null;
  const ctx = baseContext || {};
  const msgId = `native-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  if (helperEvent.event === 'local_sdp' && helperEvent.sdp && helperEvent.type) {
    const kind = helperEvent.type === 'answer' ? 'answer' : 'offer';
    return {
      kind,
      roomName: ctx.roomName || 'local-experimental',
      channelId: ctx.channelId || 'local',
      fromPeerId: ctx.broadcasterPeerId || 'native-broadcaster',
      fromRole: ctx.fromRole || 'broadcaster',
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
      fromRole: ctx.fromRole || 'broadcaster',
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

    // Localhost WASAPI PCM -> Native Opus audio bridge state
    this.audioSocket = null;
    this.audioPipeConnected = false;
    this.audioPipePort = 0;
    this.audioControl = { volume: 1, muted: false };
    this.audioFramesPushed = 0;
    this.audioFramesDroppedBackpressure = 0;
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
    return Boolean(this.running && this.proc && !this.proc.killed);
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
        if (this.audioSocket !== sock) return;
        try {
          sock.write(buildAudioPipeHandshake(token));
          this.audioPipeConnected = true;
        } catch {
          this.audioPipeConnected = false;
        }
      });

      sock.on('error', () => {
        if (this.audioSocket === sock) {
          this.audioPipeConnected = false;
        }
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
    if (!this.isRunning() || !this.audioPipeConnected || !this.audioSocket || this.audioSocket.destroyed) {
      return false;
    }
    if (this.audioSocket.writableLength > AUDIO_PIPE_MAX_BACKPRESSURE_BYTES) {
      this.audioFramesDroppedBackpressure += 1;
      return false;
    }
    const framed = encodeAudioPcmPacket(packet, this.audioControl);
    if (!framed) return false;
    try {
      this.audioSocket.write(framed);
      this.audioFramesPushed += 1;
      return true;
    } catch {
      return false;
    }
  }

  _sendCommand(payload) {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      return false;
    }
    try {
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
      return true;
    } catch (err) {
      this.lastError = redactSensitiveText(err instanceof Error ? err.message : String(err));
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
    this.signalingTrace = [];
    this.helperErrors = [];
    this.rtcLogs = [];
    this.sdpDiagnostics = [];
    this.lastError = null;
    this.runtimeInfo = null;
    this.stdoutBuffer = '';
    this.audioFramesPushed = 0;
    this.audioFramesDroppedBackpressure = 0;
    this._closeAudioPipe();

    const helperArgs = ['--mode', 'server'];
    if (config.verboseRtc) helperArgs.push('--verbose-rtc');
    const child = this.spawnImpl(probe.binaryPath, helperArgs, {
      cwd: path.dirname(probe.binaryPath),
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });
    this.proc = child;

    const startedEvent = await new Promise((resolve, reject) => {
      let settled = false;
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
        const formattedIce = formatIceServersForHelper(config.iceServers || []);
        this._sendCommand({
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
              sendStartCmd();
            } else if (parsed.event === 'started' && parsed.ok) {
              finishOk(parsed);
            } else if (!settled && parsed.event === 'error') {
              finishErr(new Error(redactSensitiveText(parsed.message || parsed.code || 'PIPELINE_INIT_FAILED')));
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
        finishErr(err);
      });

      child.on('exit', (code, signal) => {
        const wasRunning = this.running;
        this.running = false;
        this.proc = null;
        this._closeAudioPipe();
        if (!settled) {
          finishErr(new Error(`black_engine_webrtc.exe encerrou antes de iniciar (code=${code}, signal=${signal}).`));
        } else if (wasRunning) {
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

  async handleSignal(envelope) {
    if (!this.isRunning() || !envelope || typeof envelope !== 'object') return null;
    const peerId = envelope.fromPeerId;
    if (!peerId) return null;

    if (envelope.kind === 'peer-bye') {
      await this.removePeer(peerId);
      return null;
    }

    if (envelope.kind === 'peer-hello' || envelope.forceRestart) {
      if (envelope.forceRestart && this.knownPeers.has(peerId)) {
        this._sendCommand({ cmd: 'remove_peer', peerId });
        this.knownPeers.delete(peerId);
        this.peerSignaling.delete(peerId);
      }
      if (!this.knownPeers.has(peerId)) {
        this.knownPeers.add(peerId);
        this._getOrCreatePeerState(peerId);
        this._recordTrace({ dir: 'viewer->helper', kind: 'peer-hello', peerId });
        this._sendCommand({
          cmd: 'add_peer',
          peerId,
          createOffer: true,
        });
      }
      return null;
    }

    if (envelope.kind === 'offer' && envelope.sdp && envelope.sdp.sdp) {
      if (!this.knownPeers.has(peerId)) {
        this.knownPeers.add(peerId);
        this._sendCommand({
          cmd: 'add_peer',
          peerId,
          createOffer: false,
        });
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
        st.remoteSdpApplied = true;
        this._flushPendingRemoteCandidates(peerId);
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
    this._closeAudioPipe();
    const child = this.proc;
    this.running = false;
    this.runtimeInfo = null;
    this.knownPeers.clear();
    this.peerSignaling.clear();
    if (!child) return;

    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.proc = null;
        resolve();
      };
      const killTimer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        finish();
      }, this.stopTimeoutMs);

      child.once('exit', () => {
        clearTimeout(killTimer);
        finish();
      });

      this._sendCommand({ cmd: 'stop' });
      try {
        if (child.stdin && !child.stdin.destroyed) {
          child.stdin.end();
        }
      } catch {
        // ignore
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
