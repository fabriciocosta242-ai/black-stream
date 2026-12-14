'use strict';

/**
 * BLACK STREAM — BLACK ENGINE NATIVE (Etapa 5 de 7 — Hardened)
 * Isolated, experimental Desktop Windows Native -> WebRTC Session Bridge.
 *
 * Strict safety, security, stability & preservation rules:
 *  - NEVER loaded automatically at Electron startup.
 *  - DISABLED by default (`experimentalNativeEngineEnabled = false`).
 *  - ZERO resource consumption when idle (no resident worker processes).
 *  - NEVER forces hardware acceleration when disabled by the user.
 *  - NEVER replaces production Chromium/WebRTC engine; reversible instant fallback.
 *  - NEVER marks a session active if a real DTLS-SRTP/ICE backend is unavailable.
 *  - NEVER counts frames as sent when no real transport accepted them.
 *  - NEVER silently substitutes `wgc-window` with full monitor capture.
 *  - NEVER exposes TURN credentials, bearer tokens, or JWTs in diagnostics.
 *  - Frame-count AND byte-budget bounded queues + per-viewer isolation + H.264 P-slice
 *    dependency tracking with automatic throttled IDR recovery.
 *  - Explicitly tags transport as `experimental-video-only` until Opus audio is wired.
 */

const { EventEmitter } = require('node:events');

const DEFAULT_MAX_QUEUED_FRAMES = 4;
const DEFAULT_MAX_QUEUED_BYTES = 2 * 1024 * 1024; // 2 MiB hard byte cap per queue
const DEFAULT_PLI_COOLDOWN_MS = 250;

const SENSITIVE_KEY_RE =
  /(token|credential|password|secret|authorization|apikey|api_key|cookie|auth)/i;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._-]+/gi;
const JWT_RE = /[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}/g;

/**
 * Deep-sanitizes diagnostic objects so TURN passwords, signaling tokens, JWTs,
 * and authorization secrets are NEVER exposed in logs, IPC, or diagnostics panels.
 */
function sanitizeDiagnosticsValue(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.replace(BEARER_RE, 'Bearer [REDACTED]').replace(JWT_RE, '[REDACTED_JWT]');
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDiagnosticsValue(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = v ? '[REDACTED]' : null;
    } else {
      out[k] = sanitizeDiagnosticsValue(v, depth + 1);
    }
  }
  return out;
}

/**
 * Computes byte length of an encoded H.264 Annex-B Access Unit safely.
 */
function getFrameByteLength(frame) {
  if (!frame || !frame.annexB) return 0;
  if (typeof frame.annexB.byteLength === 'number') return frame.annexB.byteLength;
  if (typeof frame.annexB.length === 'number') return frame.annexB.length;
  return 0;
}

/**
 * Resolves whether the experimental native engine can be activated for a session,
 * enforcing user opt-in, Windows platform, hardware acceleration preference, and
 * pluggable native DTLS/SRTP transport backend readiness.
 */
function resolveNativeEngineActivation(params) {
  const opts = params || {};
  const platform = opts.platform || process.platform;

  if (opts.experimentalNativeEngineEnabled !== true) {
    return {
      useNativeEngine: false,
      engine: 'chromium-webrtc',
      reason: 'Motor nativo experimental desativado por padrão (preservando motor Chromium/WebRTC).',
      reversibleFallback: true,
    };
  }
  if (platform !== 'win32') {
    return {
      useNativeEngine: false,
      engine: 'chromium-webrtc',
      reason: 'Motor nativo DXGI/WGC/MediaFoundation é exclusivo do Windows (win32).',
      reversibleFallback: true,
    };
  }
  if (opts.hardwareAccelerationMode === 'disabled' && opts.encoderPreference !== 'cpu') {
    return {
      useNativeEngine: false,
      engine: 'chromium-webrtc',
      reason: 'Aceleração por hardware está desativada pelo usuário; mantendo fallback compatível sem forçar GPU.',
      reversibleFallback: true,
    };
  }
  if (!opts.transportBackendAvailable) {
    return {
      useNativeEngine: false,
      engine: 'chromium-webrtc',
      reason:
        'Backend WebRTC nativo (ex.: libdatachannel C++ / node-datachannel com DTLS-SRTP/ICE) ainda aguarda aprovação de dependência; mantendo motor Chromium/WebRTC.',
      reversibleFallback: true,
    };
  }

  return {
    useNativeEngine: true,
    engine: 'black-engine-native-experimental',
    reason: 'Motor nativo experimental habilitado com fallback imediato para Chromium/WebRTC.',
    reversibleFallback: true,
  };
}

/**
 * Pre-flight validator executed before starting any experimental native broadcast (Section 13).
 * Checks GPU/encoder availability, capture source integrity (never substituting window -> monitor),
 * real WebRTC backend readiness, permissions, and requested configuration bounds.
 */
function validateNativeSessionPreflight(params) {
  const p = params || {};
  const errors = [];
  const warnings = [];
  const platform = p.platform || process.platform;

  if (p.experimentalNativeEngineEnabled !== true) {
    errors.push('Motor nativo experimental está desativado nas configurações.');
  }
  if (platform !== 'win32') {
    errors.push('Captura e codificação nativa Windows exigem plataforma win32.');
  }
  if (!p.capturePermissionGranted) {
    errors.push('Permissão de captura da fonte selecionada não foi confirmada.');
  }
  if (p.captureApi === 'wgc-window' && !p.hwnd && !p.windowQuery) {
    errors.push(
      'Captura exclusiva wgc-window exige HWND ou janela alvo; nunca substituir silenciosamente por monitor inteiro.',
    );
  }
  if (p.hardwareAccelerationMode === 'disabled' && p.encoderMode !== 'sw') {
    errors.push(
      'Aceleração por hardware está desativada pelo usuário; não forçar GPU/encoder hardware.',
    );
  }
  if (!p.encoderAvailable) {
    errors.push('Nenhum encoder H.264 compatível foi inicializado/confirmado para o adaptador selecionado.');
  }
  if (!p.peerBackendReady) {
    errors.push(
      'Backend WebRTC nativo real (DTLS-SRTP/ICE) não está disponível; sessão nativa não pode ser marcada como ativa.',
    );
  }
  const width = Number(p.width || 0);
  const height = Number(p.height || 0);
  const fps = Number(p.fps || 0);
  const bitrateMbps = Number(p.requestedBitrateMbps || 0);
  if (width < 640 || height < 360 || width > 3840 || height > 2160) {
    errors.push(`Resolução solicitada inválida (${width}x${height}).`);
  }
  if (fps < 15 || fps > 60) {
    if (fps > 60) {
      warnings.push('Etapa 5 prioriza até 60 FPS reais (modos 90/120 FPS ficam para etapas futuras).');
    } else {
      errors.push(`FPS solicitado inválido (${fps}).`);
    }
  }
  if (bitrateMbps < 1 || bitrateMbps > 35) {
    errors.push(`Bitrate solicitado fora dos limites seguros (${bitrateMbps} Mbps).`);
  }
  if (!p.opusAudioBackendReady) {
    warnings.push(
      'Transporte de áudio Opus nativo ainda não integrado; sessão será identificada explicitamente como experimental somente vídeo.',
    );
  }

  return {
    ok: errors.length === 0,
    canFallbackToChromium: true,
    errors,
    warnings,
    audioMode: p.opusAudioBackendReady ? 'opus-webrtc-synced' : 'experimental-video-only',
  };
}

/**
 * Frame-count AND byte-budget bounded H.264 Access Unit queue with keyframe preservation
 * and inter-frame P-slice dependency tracking (Section 15).
 *
 * - Never exceeds `maxSize` frames OR `maxBytes` memory budget.
 * - Never blindly drops an IDR when a stale non-IDR can be evicted first.
 * - Whenever a non-IDR P-slice is dropped due to backpressure, marks
 *   `dependencyRecoveryRequired = true` so the caller immediately requests a fresh IDR
 *   keyframe (throttled via PLI/FIR cooldown) instead of letting viewers decode broken frames.
 * - When `strictPFrameDependency` is enabled (used on per-viewer isolated queues),
 *   all dependent non-IDR frames arriving after a drop are skipped until a fresh IDR
 *   resynchronizes that viewer's H.264 DPB.
 */
class BoundedH264FrameQueue {
  constructor(maxSize = DEFAULT_MAX_QUEUED_FRAMES, options = {}) {
    const opts = typeof options === 'number' ? { maxBytes: options } : options || {};
    this.maxSize = Math.max(2, Math.min(16, maxSize));
    this.maxBytes = Math.max(
      64 * 1024,
      Math.min(16 * 1024 * 1024, Number(opts.maxBytes) || DEFAULT_MAX_QUEUED_BYTES),
    );
    this.strictPFrameDependency = Boolean(opts.strictPFrameDependency);
    this.items = [];
    this.currentBytes = 0;
    this.peakBytes = 0;
    this.enqueuedCount = 0;
    this.droppedBackpressureCount = 0;
    this.droppedByteBudgetCount = 0;
    this.droppedDependencyBrokenCount = 0;
    this.peakDepth = 0;
    this.awaitingIdrSync = false;
    this.dependencyRecoveryRequired = false;
  }

  _evictOne(dueToByteBudget) {
    if (this.items.length === 0) return false;
    // Prefer dropping oldest non-IDR frame so IDR keyframe is preserved whenever possible
    const nonIdrIdx = this.items.findIndex((item) => !item.isIdr);
    const removeIdx = nonIdrIdx >= 0 ? nonIdrIdx : 0;
    const [removed] = this.items.splice(removeIdx, 1);
    const removedBytes = getFrameByteLength(removed);
    this.currentBytes = Math.max(0, this.currentBytes - removedBytes);
    this.droppedBackpressureCount += 1;
    if (dueToByteBudget) {
      this.droppedByteBudgetCount += 1;
    }
    // Dropping any H.264 frame breaks subsequent P-frame reference chain until next IDR
    this.dependencyRecoveryRequired = true;
    if (this.strictPFrameDependency) {
      this.awaitingIdrSync = true;
    }
    return true;
  }

  push(frame) {
    if (!frame || !frame.annexB) return false;
    const frameBytes = getFrameByteLength(frame);

    // Reject single corrupt/oversized frame that alone exceeds the hard byte cap
    if (frameBytes > this.maxBytes) {
      this.droppedBackpressureCount += 1;
      this.droppedByteBudgetCount += 1;
      this.dependencyRecoveryRequired = true;
      if (this.strictPFrameDependency) {
        this.awaitingIdrSync = true;
      }
      return false;
    }

    if (this.strictPFrameDependency && this.awaitingIdrSync) {
      if (!frame.isIdr) {
        // Never send dependent P-frames after a break in the reference chain; wait for IDR
        this.droppedDependencyBrokenCount += 1;
        this.dependencyRecoveryRequired = true;
        return false;
      }
      // Fresh IDR arrived -> clear stale queue & resynchronize decoder cleanly
      this.clear();
      this.awaitingIdrSync = false;
      this.dependencyRecoveryRequired = false;
    } else if (frame.isIdr) {
      this.dependencyRecoveryRequired = false;
    }

    while (this.items.length >= this.maxSize) {
      this._evictOne(false);
    }
    while (this.items.length > 0 && this.currentBytes + frameBytes > this.maxBytes) {
      this._evictOne(true);
    }

    // In strict P-frame mode, if evicting broke the chain for this non-IDR frame, discard it
    // and await the next IDR keyframe instead of queuing an orphan P-slice.
    if (this.strictPFrameDependency && this.awaitingIdrSync && !frame.isIdr) {
      this.droppedDependencyBrokenCount += 1;
      return false;
    }

    this.items.push(frame);
    this.currentBytes += frameBytes;
    this.enqueuedCount += 1;
    if (this.items.length > this.peakDepth) {
      this.peakDepth = this.items.length;
    }
    if (this.currentBytes > this.peakBytes) {
      this.peakBytes = this.currentBytes;
    }
    return true;
  }

  consumeDependencyRecoveryFlag() {
    const needed = this.dependencyRecoveryRequired;
    this.dependencyRecoveryRequired = false;
    return needed;
  }

  shift() {
    if (this.items.length === 0) return null;
    const item = this.items.shift();
    this.currentBytes = Math.max(0, this.currentBytes - getFrameByteLength(item));
    return item;
  }

  peek() {
    return this.items.length > 0 ? this.items[0] : null;
  }

  clear() {
    this.items.length = 0;
    this.currentBytes = 0;
  }

  get size() {
    return this.items.length;
  }
}

/**
 * Isolated Desktop Native WebRTC Publisher Session Controller (Etapa 5 Hardened).
 * Coordinates:
 *  - Capture source (DXGI monitor or WGC window — NEVER silently substituting window -> monitor)
 *  - Frame + byte bounded H.264 AU queues (zero double encoding)
 *  - Per-viewer isolated queues so a slow viewer NEVER stalls other healthy viewers
 *  - H.264 P-slice dependency awareness + automatic throttled IDR recovery on drop
 *  - Real transport readiness enforcement (NEVER marks session active or counts frames sent without real backend)
 *  - Existing P2P signaling envelope exchange (`offer` / `answer` / `ice-candidate` / `forceRestart`)
 *  - Cancelable async start + idempotent stop + zero-idle teardown + instant Chromium fallback
 *  - Credential/token redaction in all diagnostics snapshots
 */
class NativeWebRtcSessionBridge extends EventEmitter {
  constructor(options) {
    super();
    const opts = options || {};
    this.maxQueuedFrames = opts.maxQueuedFrames || DEFAULT_MAX_QUEUED_FRAMES;
    this.maxQueuedBytes = opts.maxQueuedBytes || DEFAULT_MAX_QUEUED_BYTES;
    this.pliCooldownMs = opts.pliCooldownMs || DEFAULT_PLI_COOLDOWN_MS;
    this.peerBackend = opts.peerBackend || null; // Pluggable DTLS-SRTP/ICE backend
    this.signalingSend = typeof opts.signalingSend === 'function' ? opts.signalingSend : null;
    this.encoderControl = opts.encoderControl || null; // { requestKeyFrame(), updateBitrateMbps(mbps), stop() }
    this.opusAudioBackendReady = Boolean(opts.opusAudioBackendReady);

    this.state = 'idle'; // idle | starting | active | stopping | fallback
    this.startGeneration = 0;
    this.stopPromise = null;
    this.sessionConfig = null;
    this.queue = new BoundedH264FrameQueue(this.maxQueuedFrames, {
      maxBytes: this.maxQueuedBytes,
      strictPFrameDependency: false,
    });
    this.peers = new Map();
    this.lastPliMs = -Infinity;
    this.stats = {
      framesReceivedFromNative: 0,
      framesForwardedToTransport: 0,
      framesDroppedBackpressure: 0,
      framesDroppedByteBudget: 0,
      framesDroppedDependencyBroken: 0,
      transportBackpressureEvents: 0,
      idrRecoveryRequestsFromDrops: 0,
      pliRequestsHandled: 0,
      pliRequestsSuppressed: 0,
      iceRestartsTriggered: 0,
      backendErrors: 0,
      fallbackReason: null,
    };
  }

  hasRealTransportBackend() {
    return Boolean(
      this.peerBackend && typeof this.peerBackend.sendH264AccessUnit === 'function',
    );
  }

  isIdle() {
    return (
      this.state === 'idle' &&
      this.peers.size === 0 &&
      this.queue.size === 0 &&
      this.queue.currentBytes === 0
    );
  }

  async start(config) {
    if (this.state === 'active' || this.state === 'starting') {
      throw new Error('Sessão nativa WebRTC já está ativa.');
    }
    if (this.state === 'stopping' && this.stopPromise) {
      await this.stopPromise;
    }

    const cfg = config || {};
    if (cfg.captureApi === 'wgc-window' && !cfg.hwnd && !cfg.windowQuery) {
      throw new Error(
        'Captura exclusiva wgc-window exige HWND ou janela alvo; nunca substituir silenciosamente por monitor inteiro.',
      );
    }
    if (!this.hasRealTransportBackend()) {
      throw new Error(
        'Backend WebRTC nativo real (DTLS-SRTP/ICE com sendH264AccessUnit) não está disponível; sessão nativa não pode ser marcada como ativa.',
      );
    }

    const myGeneration = ++this.startGeneration;
    this.state = 'starting';
    this.emit('state-change', this.state);

    const nextConfig = {
      roomName: cfg.roomName || 'local-experimental',
      channelId: cfg.channelId || 'local',
      captureApi: cfg.captureApi || 'dxgi',
      width: cfg.width || 1920,
      height: cfg.height || 1080,
      fps: cfg.fps || 60,
      requestedBitrateMbps: cfg.requestedBitrateMbps || 12,
      currentBitrateMbps: cfg.requestedBitrateMbps || 12,
      hardwareAccelerationMode: cfg.hardwareAccelerationMode || 'auto',
      audioMode: this.opusAudioBackendReady ? 'opus-webrtc-synced' : 'experimental-video-only',
      iceServers: Array.isArray(cfg.iceServers) ? cfg.iceServers : [],
    };
    this.sessionConfig = nextConfig;
    this.queue.clear();
    this.peers.clear();

    try {
      if (typeof this.peerBackend.start === 'function') {
        await this.peerBackend.start(nextConfig);
      }
    } catch (err) {
      this.stats.backendErrors += 1;
      if (this.startGeneration === myGeneration) {
        this.sessionConfig = null;
        this.queue.clear();
        this.peers.clear();
        this.state = 'idle';
        this.emit('state-change', 'idle');
      }
      throw err;
    }

    // Cancel incomplete startup cleanly if stop() or fallback interrupted us while awaiting backend.start()
    if (this.startGeneration !== myGeneration || this.state !== 'starting') {
      try {
        if (typeof this.peerBackend.stop === 'function') {
          await this.peerBackend.stop();
        }
      } catch {
        // ignore cleanup failure on cancelled startup
      }
      throw new Error('Inicialização da sessão nativa WebRTC foi cancelada antes de concluir.');
    }

    this.state = 'active';
    this.emit('state-change', this.state);
    return this.getDiagnostics();
  }

  _syncAggregateDropCounters() {
    let totalBackpressure = this.queue.droppedBackpressureCount;
    let totalByteBudget = this.queue.droppedByteBudgetCount;
    let totalDepBroken = this.queue.droppedDependencyBrokenCount;
    for (const peer of this.peers.values()) {
      totalBackpressure += peer.queue.droppedBackpressureCount;
      totalByteBudget += peer.queue.droppedByteBudgetCount;
      totalDepBroken += peer.queue.droppedDependencyBrokenCount;
    }
    this.stats.framesDroppedBackpressure = totalBackpressure;
    this.stats.framesDroppedByteBudget = totalByteBudget;
    this.stats.framesDroppedDependencyBroken = totalDepBroken;
  }

  /**
   * Accepts a pre-encoded H.264 Annex-B Access Unit directly from the Windows native engine
   * (zero decode/re-encode) and distributes it through isolated per-viewer bounded queues
   * with H.264 P-slice dependency awareness and real transport backpressure.
   */
  ingestEncodedAccessUnit(frame) {
    if (this.state !== 'active' || !this.hasRealTransportBackend()) return false;
    if (!frame || !frame.annexB) return false;

    this.stats.framesReceivedFromNative += 1;
    let shouldRequestIdr = false;

    if (this.peers.size > 0) {
      // Isolated per-viewer fan-out: a slow viewer NEVER stalls or blocks healthy viewers
      for (const peer of this.peers.values()) {
        peer.queue.push(frame);
        if (peer.queue.consumeDependencyRecoveryFlag()) {
          shouldRequestIdr = true;
        }
        this._flushPeerQueue(peer);
      }
    } else {
      this.queue.push(frame);
      if (this.queue.consumeDependencyRecoveryFlag()) {
        shouldRequestIdr = true;
      }
      this.flushQueueToBackend();
    }

    this._syncAggregateDropCounters();
    if (shouldRequestIdr) {
      this.stats.idrRecoveryRequestsFromDrops += 1;
      this.handleKeyframeRequest();
    }
    return true;
  }

  _dispatchFrameToBackend(nextFrame, peerId) {
    if (!this.hasRealTransportBackend()) return false;
    try {
      const result = this.peerBackend.sendH264AccessUnit(nextFrame, peerId);
      // Explicit `false` signals real transport backpressure (socket/SRTP send buffer full)
      if (result === false) {
        this.stats.transportBackpressureEvents += 1;
        return false;
      }
      return true;
    } catch (err) {
      this.stats.backendErrors += 1;
      this.emit('transport-error', {
        peerId: peerId || null,
        message: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  _flushPeerQueue(peer) {
    if (this.state !== 'active' || !peer) return;
    while (peer.queue.size > 0) {
      const candidate = peer.queue.peek();
      if (!candidate) break;
      const accepted = this._dispatchFrameToBackend(candidate, peer.peerId);
      if (!accepted) {
        // Real transport backpressure on THIS peer only: leave frame queued for retry/eviction
        // without blocking any other viewer!
        peer.backpressureEvents += 1;
        break;
      }
      peer.queue.shift();
      peer.framesSent += 1;
      this.stats.framesForwardedToTransport += 1;
    }
  }

  flushQueueToBackend() {
    if (this.state !== 'active' || !this.hasRealTransportBackend()) return;
    if (this.peers.size > 0) {
      for (const peer of this.peers.values()) {
        this._flushPeerQueue(peer);
      }
      return;
    }
    while (this.queue.size > 0) {
      const candidate = this.queue.peek();
      if (!candidate) break;
      const accepted = this._dispatchFrameToBackend(candidate, null);
      if (!accepted) {
        break;
      }
      this.queue.shift();
      this.stats.framesForwardedToTransport += 1;
    }
  }

  /**
   * Handles existing BLACK STREAM P2PSignalEnvelope messages (offer/answer/ice-candidate/peer-hello/peer-bye)
   * so browsers and Electron viewers connect without any custom signaling protocol.
   */
  async handleSignalingEnvelope(envelope) {
    if (this.state !== 'active' || !envelope || typeof envelope !== 'object') return false;
    const peerId = envelope.fromPeerId;
    if (!peerId) return false;

    if (envelope.kind === 'peer-bye') {
      const existing = this.peers.get(peerId);
      if (existing) {
        existing.queue.clear();
        this.peers.delete(peerId);
      }
      if (this.peerBackend && typeof this.peerBackend.removePeer === 'function') {
        try {
          await this.peerBackend.removePeer(peerId);
        } catch {
          this.stats.backendErrors += 1;
        }
      }
      return true;
    }

    if (!this.peers.has(peerId)) {
      this.peers.set(peerId, {
        peerId,
        role: envelope.fromRole || 'viewer',
        connectedAt: Date.now(),
        iceRestartCount: 0,
        framesSent: 0,
        backpressureEvents: 0,
        queue: new BoundedH264FrameQueue(this.maxQueuedFrames, {
          maxBytes: this.maxQueuedBytes,
          strictPFrameDependency: true,
        }),
      });
    }

    if (envelope.forceRestart) {
      const peer = this.peers.get(peerId);
      if (peer) peer.iceRestartCount += 1;
      this.stats.iceRestartsTriggered += 1;
    }

    if (this.peerBackend && typeof this.peerBackend.handleSignal === 'function') {
      try {
        const reply = await this.peerBackend.handleSignal(envelope);
        if (reply && this.signalingSend) {
          await this.signalingSend(reply);
        }
      } catch (err) {
        this.stats.backendErrors += 1;
        this.emit('signaling-error', {
          peerId,
          message: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    }
    return true;
  }

  /**
   * Handles receiver RTCP PLI / FIR keyframe request with cooldown throttling.
   */
  handleKeyframeRequest(nowMs = Date.now()) {
    if (this.state !== 'active') return false;
    if (nowMs - this.lastPliMs < this.pliCooldownMs) {
      this.stats.pliRequestsSuppressed += 1;
      return false;
    }
    this.lastPliMs = nowMs;
    this.stats.pliRequestsHandled += 1;
    if (this.encoderControl && typeof this.encoderControl.requestKeyFrame === 'function') {
      try {
        this.encoderControl.requestKeyFrame();
      } catch {
        this.stats.backendErrors += 1;
      }
    }
    this.emit('keyframe-requested', { at: nowMs });
    return true;
  }

  /**
   * Applies congestion bitrate update without altering resolution (never drops 1080p -> 720p silently).
   */
  applyCongestionBitrateMbps(nextBitrateMbps, notice = null) {
    if (this.state !== 'active' || !this.sessionConfig) return false;
    const clamped = Math.max(
      1.5,
      Math.min(25, Number(nextBitrateMbps) || this.sessionConfig.requestedBitrateMbps),
    );
    this.sessionConfig.currentBitrateMbps = clamped;
    if (this.encoderControl && typeof this.encoderControl.updateBitrateMbps === 'function') {
      try {
        this.encoderControl.updateBitrateMbps(clamped);
      } catch {
        this.stats.backendErrors += 1;
      }
    }
    if (notice) {
      this.emit('adaptation-notice', notice);
    }
    return true;
  }

  /**
   * Safely aborts native session (including in-flight startups) and triggers clean fallback to Chromium/WebRTC.
   */
  async triggerFallbackToChromium(reason) {
    this.stats.fallbackReason = String(reason || 'Falha no motor nativo experimental');
    await this.stop();
    this.state = 'fallback';
    this.emit('fallback', {
      engine: 'chromium-webrtc',
      reason: this.stats.fallbackReason,
    });
    return {
      engine: 'chromium-webrtc',
      reason: this.stats.fallbackReason,
    };
  }

  /**
   * Strictly idempotent teardown: safe to invoke concurrently, during startup, or when already idle.
   */
  async stop() {
    // Invalidate any in-flight start() immediately so it can never transition to active
    this.startGeneration += 1;
    if (this.stopPromise) {
      return this.stopPromise;
    }
    if (this.state === 'idle' && this.peers.size === 0 && this.queue.size === 0) {
      return;
    }

    this.state = 'stopping';
    this.queue.clear();
    for (const peer of this.peers.values()) {
      peer.queue.clear();
    }
    this.peers.clear();

    this.stopPromise = (async () => {
      try {
        if (this.encoderControl && typeof this.encoderControl.stop === 'function') {
          try {
            await this.encoderControl.stop();
          } catch {
            this.stats.backendErrors += 1;
          }
        }
      } finally {
        try {
          if (this.peerBackend && typeof this.peerBackend.stop === 'function') {
            try {
              await this.peerBackend.stop();
            } catch {
              this.stats.backendErrors += 1;
            }
          }
        } finally {
          this.sessionConfig = null;
          this.state = 'idle';
          this.stopPromise = null;
          this.emit('state-change', 'idle');
        }
      }
    })();

    return this.stopPromise;
  }

  getDiagnostics() {
    let totalQueuedFrames = this.queue.size;
    let totalQueuedBytes = this.queue.currentBytes;
    const perPeerStats = [];
    for (const peer of this.peers.values()) {
      totalQueuedFrames += peer.queue.size;
      totalQueuedBytes += peer.queue.currentBytes;
      perPeerStats.push({
        peerId: peer.peerId,
        role: peer.role,
        framesSent: peer.framesSent,
        queuedFrames: peer.queue.size,
        queuedBytes: peer.queue.currentBytes,
        awaitingIdrSync: peer.queue.awaitingIdrSync,
        backpressureEvents: peer.backpressureEvents,
        droppedDependencyBroken: peer.queue.droppedDependencyBrokenCount,
        iceRestartCount: peer.iceRestartCount,
      });
    }

    return sanitizeDiagnosticsValue({
      state: this.state,
      idleZeroResourceGuaranteed: this.isIdle(),
      realTransportBackendReady: this.hasRealTransportBackend(),
      audioMode: this.opusAudioBackendReady ? 'opus-webrtc-synced' : 'experimental-video-only',
      connectedPeers: this.peers.size,
      queuedFrames: totalQueuedFrames,
      queuedBytes: totalQueuedBytes,
      maxQueuedFrames: this.maxQueuedFrames,
      maxQueuedBytes: this.maxQueuedBytes,
      queuePeakDepth: this.queue.peakDepth,
      queuePeakBytes: this.queue.peakBytes,
      peers: perPeerStats,
      sessionConfig: this.sessionConfig ? { ...this.sessionConfig } : null,
      stats: { ...this.stats },
    });
  }
}

/**
 * Creates a lazily wired experimental NativeWebRtcSessionBridge backed by the
 * standalone Windows x64 `libdatachannel` C++ helper (`black_engine_webrtc.exe`).
 * Never spawns any process until `start()` is explicitly called by an opt-in user.
 */
function createExperimentalLibDataChannelBridge(options = {}) {
  const { LibDataChannelHelperBackend } = require('./libdatachannelBackend.cjs');
  const signalingSend = typeof options.signalingSend === 'function' ? options.signalingSend : null;
  const backend = new LibDataChannelHelperBackend({
    rootDir: options.rootDir,
    binaryPath: options.binaryPath,
    broadcasterPeerId: options.broadcasterPeerId,
    onOutboundSignal: signalingSend,
  });

  const bridge = new NativeWebRtcSessionBridge({
    ...options,
    peerBackend: backend,
    encoderControl: {
      requestKeyFrame: () => backend.requestKeyFrame(),
      updateBitrateMbps: (mbps) => backend.updateBitrateMbps(mbps),
      stop: () => backend.stop(),
    },
    signalingSend,
    opusAudioBackendReady: false,
  });

  return { bridge, backend };
}

module.exports = {
  DEFAULT_MAX_QUEUED_FRAMES,
  DEFAULT_MAX_QUEUED_BYTES,
  DEFAULT_PLI_COOLDOWN_MS,
  sanitizeDiagnosticsValue,
  resolveNativeEngineActivation,
  validateNativeSessionPreflight,
  BoundedH264FrameQueue,
  NativeWebRtcSessionBridge,
  createExperimentalLibDataChannelBridge,
};

