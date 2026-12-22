'use strict';

/**
 * BLACK STREAM 1.0.7 — Official Desktop BLACK ENGINE Native Controller
 *
 * Consolidates BLACK ENGINE NATIVE (libdatachannel 0.24.7 + OpenSSL 3.5.10 + H.264 HW + Opus 1.5.2)
 * as the official Windows Desktop broadcast engine (enabled by default), with zero resident process
 * when idle, synchronized WASAPI Opus audio bridge, and automatic transparent fallback to
 * Chromium/WebRTC whenever the native binary is unavailable, GPU hardware encoding is disabled,
 * or initialization/runtime fails.
 *
 * Preserves GPU selection, Mini Black (F10), Mini Tela (F9), shortcuts, login, WASAPI audio modules,
 * updater, themes, and Windows startup behavior untouched.
 */

const fs = require('node:fs');
const path = require('node:path');
const { LibDataChannelHelperBackend } = require('./libdatachannelBackend.cjs');
const { probeNativeWebRtcHelper, BLACK_ENGINE_WEBRTC_META } = require('../native/black-engine-webrtc/index.cjs');

const CONFIG_FILENAME = 'desktop-native-engine-experimental.json';
const OFFICIAL_ENGINE_SCHEMA_VERSION = 2;

function resolveConfigPath(userDataDir) {
  return path.join(String(userDataDir || '.'), CONFIG_FILENAME);
}

function loadExperimentalConfig(configPath) {
  try {
    if (configPath && fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      const preferredCaptureApi =
        parsed && parsed.preferredCaptureApi === 'wgc-window' ? 'wgc-window' : 'dxgi';
      // 1.0.7 migration: legacy 1.0.6 configs lacked schemaVersion >= 2 and defaulted enabled=false.
      // Promote them to the consolidated official BLACK ENGINE Native (enabled=true) unless the
      // user explicitly opted out under schemaVersion >= 2.
      const hasExplicitV2Choice =
        parsed &&
        Number(parsed.schemaVersion) >= OFFICIAL_ENGINE_SCHEMA_VERSION &&
        typeof parsed.enabled === 'boolean';
      return {
        enabled: hasExplicitV2Choice ? Boolean(parsed.enabled) : true,
        preferredCaptureApi,
        schemaVersion: OFFICIAL_ENGINE_SCHEMA_VERSION,
      };
    }
  } catch {
    // Fall back safely to official default (enabled: true with automatic Chromium fallback)
  }
  return {
    enabled: true,
    preferredCaptureApi: 'dxgi',
    schemaVersion: OFFICIAL_ENGINE_SCHEMA_VERSION,
  };
}

function saveExperimentalConfig(configPath, next) {
  const sanitized = {
    enabled: next && typeof next.enabled === 'boolean' ? next.enabled : true,
    preferredCaptureApi: next && next.preferredCaptureApi === 'wgc-window' ? 'wgc-window' : 'dxgi',
    schemaVersion: OFFICIAL_ENGINE_SCHEMA_VERSION,
  };
  if (configPath) {
    try {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(configPath, `${JSON.stringify(sanitized, null, 2)}\n`, 'utf8');
    } catch {
      // Ignore read-only userData failures
    }
  }
  return sanitized;
}

class NativeEngineDesktopController {
  constructor(options = {}) {
    this.rootDir = options.rootDir || path.resolve(__dirname, '..');
    this.configPath = options.userDataDir ? resolveConfigPath(options.userDataDir) : null;
    this.onRendererEvent = typeof options.onRendererEvent === 'function' ? options.onRendererEvent : null;
    this.backendFactory = typeof options.backendFactory === 'function'
      ? options.backendFactory
      : (opts) => new LibDataChannelHelperBackend(opts);
    this.startGeneration = 0;
    this.config = loadExperimentalConfig(this.configPath);
    this.backend = null;
    this.activeSessionInfo = null;
    this.lastFailureDiagnostics = null;
  }

  _emitToRenderer(payload) {
    if (this.onRendererEvent) {
      try {
        this.onRendererEvent(payload);
      } catch {
        // Ignore disposed webContents
      }
    }
  }

  isSessionRunning() {
    return Boolean(this.backend && this.backend.isRunning());
  }

  getStatus() {
    const probe = probeNativeWebRtcHelper({ rootDir: this.rootDir });
    const running = this.isSessionRunning();
    const effectiveMeta = probe.meta || BLACK_ENGINE_WEBRTC_META;
    const confirmedReady = Boolean(this.config.enabled && probe.available);
    return {
      ok: true,
      officialEngine: 'black-engine-native',
      enabled: this.config.enabled,
      defaultEnabled: true,
      running,
      confirmedReady,
      confirmedActive: running,
      fallbackEngine: 'chromium-webrtc',
      tlsBackend: this.activeSessionInfo?.tlsBackend || effectiveMeta.tlsBackend || 'openssl',
      tlsStack: effectiveMeta.tlsStack,
      opusEnabled: Boolean(effectiveMeta.opusEnabled),
      audioMode: this.activeSessionInfo?.audioMode || effectiveMeta.audioMode,
      libdatachannelVersion: effectiveMeta.libdatachannelVersion,
      preferredCaptureApi: this.config.preferredCaptureApi,
      probe,
      activeSession: running ? this.activeSessionInfo : null,
      diagnostics: this.backend ? this.backend.getDiagnostics() : this.lastFailureDiagnostics,
    };
  }

  async setEnabled(enabled, preferredCaptureApi = null) {
    const nextEnabled = Boolean(enabled === true);
    const nextApi = preferredCaptureApi === 'wgc-window' || preferredCaptureApi === 'dxgi'
      ? preferredCaptureApi
      : this.config.preferredCaptureApi;

    this.config = saveExperimentalConfig(this.configPath, {
      enabled: nextEnabled,
      preferredCaptureApi: nextApi,
    });

    if (!nextEnabled && this.backend) {
      await this.stopSession();
    }

    const status = this.getStatus();
    this._emitToRenderer({ type: 'status', status });
    return status;
  }

  async startSession(sessionConfig = {}) {
    if (!this.config.enabled) {
      return {
        ok: false,
        fallbackToChromium: true,
        error: 'BLACK ENGINE NATIVE em modo fallback manual. Usando Chromium/WebRTC.',
      };
    }

    const probe = probeNativeWebRtcHelper({ rootDir: this.rootDir });
    if (!probe.available && !sessionConfig.allowCustomBackendForTest) {
      return {
        ok: false,
        fallbackToChromium: true,
        error: `Binário nativo black_engine_webrtc.exe indisponível (${probe.reason}). Fallback automático para Chromium/WebRTC.`,
      };
    }

    const generation = this.startGeneration + 1;
    await this.stopSession();
    if (generation !== this.startGeneration) return { ok: false, fallbackToChromium: false, error: 'Sessão cancelada.' };
    this.lastFailureDiagnostics = null;

    const backend = this.backendFactory({
      rootDir: this.rootDir,
      broadcasterPeerId: sessionConfig.broadcasterPeerId || 'desktop-native-host',
      onOutboundSignal: (envelope) => {
        this._emitToRenderer({ type: 'signal', envelope });
      },
    });

    if (typeof backend.on === 'function') {
      backend.on('peer_state', (evt) => this._emitToRenderer({ type: 'peer_state', event: evt }));
      backend.on('ice_state', (evt) => this._emitToRenderer({ type: 'ice_state', event: evt }));
      backend.on('gathering_state', (evt) => this._emitToRenderer({ type: 'gathering_state', event: evt }));
      backend.on('signaling_diag', (evt) => this._emitToRenderer({ type: 'signaling_diag', event: evt }));
      backend.on('audio_diag', (evt) => this._emitToRenderer({ type: 'audio_diag', event: evt }));
      backend.on('helper-error', (evt) => this._emitToRenderer({ type: 'error', event: evt }));
      backend.on('exit', (evt) => {
        this.lastFailureDiagnostics = backend.getDiagnostics();
        this.activeSessionInfo = null;
        this._emitToRenderer({ type: 'exit', event: evt });
      });
    }

    try {
      const resolvedHwnd = Number.isFinite(sessionConfig.hwnd)
        ? Number(sessionConfig.hwnd)
        : Number.isFinite(sessionConfig.windowHwnd)
          ? Number(sessionConfig.windowHwnd)
          : 0;
      const resolvedBitrateMbps = Number(
        sessionConfig.requestedBitrateMbps || sessionConfig.bitrateMbps || 12,
      );
      const started = await backend.start({
        captureApi: sessionConfig.captureApi || this.config.preferredCaptureApi || 'dxgi',
        monitorIndex: Number.isFinite(sessionConfig.monitorIndex) ? sessionConfig.monitorIndex : 0,
        windowQuery: sessionConfig.windowQuery || '',
        hwnd: resolvedHwnd,
        width: Number(sessionConfig.width || 1920),
        height: Number(sessionConfig.height || 1080),
        fps: Number(sessionConfig.fps || 60),
        requestedBitrateMbps: resolvedBitrateMbps,
        gpuPreference: sessionConfig.gpuPreference || 'auto',
        enableAudio: Boolean(sessionConfig.enableAudio),
        audioBitrateKbps: Number(sessionConfig.audioBitrateKbps || 128),
        roomName: sessionConfig.roomName || 'desktop-experimental',
        channelId: sessionConfig.channelId || 'desktop',
        broadcasterPeerId: sessionConfig.broadcasterPeerId || 'desktop-native-host',
        fromRole: sessionConfig.fromRole || 'host',
        iceServers: Array.isArray(sessionConfig.iceServers) ? sessionConfig.iceServers : [],
      });
      if (generation !== this.startGeneration) {
        await backend.stop().catch(() => {});
        return { ok: false, fallbackToChromium: false, error: 'Sessão cancelada.' };
      }
      if (typeof backend.setAudioControl === 'function') {
        backend.setAudioControl({
          volume: Number.isFinite(sessionConfig.audioVolume) ? Number(sessionConfig.audioVolume) : 1,
          muted: Boolean(sessionConfig.audioMuted),
        });
      }
      this.backend = backend;
      this.activeSessionInfo = {
        startedAt: Date.now(),
        captureApi: sessionConfig.captureApi || this.config.preferredCaptureApi || 'dxgi',
        width: Number(sessionConfig.width || 1920),
        height: Number(sessionConfig.height || 1080),
        fps: Number(sessionConfig.fps || 60),
        requestedBitrateMbps: Number(sessionConfig.requestedBitrateMbps || 12),
        tlsBackend: started?.tlsBackend || probe.meta.tlsBackend || 'openssl',
        tlsLibraryVersion: started?.tlsLibraryVersion || null,
        audioActive: Boolean(started?.audioActive),
        audioMode: started?.audioMode || 'experimental-video-only',
        gpu: started?.gpu || null,
        encoder: started?.encoder || null,
      };
      return {
        ok: true,
        ...started,
        session: this.activeSessionInfo,
      };
    } catch (err) {
      await backend.stop().catch(() => {});
      if (generation === this.startGeneration && sessionConfig.captureApi === 'wgc-window' &&
          (sessionConfig.gpuPreference || 'auto') === 'auto' &&
          ['dedicated', 'integrated'].includes(err?.retryGpu)) {
        return this.startSession({ ...sessionConfig, gpuPreference: err.retryGpu });
      }
      return {
        ok: false,
        fallbackToChromium: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  pushAudioPcmFrame(packet) {
    if (!this.backend || !this.backend.isRunning() || typeof this.backend.pushAudioPcmFrame !== 'function') {
      return false;
    }
    return this.backend.pushAudioPcmFrame(packet);
  }

  setAudioControl(patch = {}) {
    if (!this.backend || typeof this.backend.setAudioControl !== 'function') {
      return { ok: false, running: false };
    }
    const control = this.backend.setAudioControl(patch);
    return { ok: true, running: this.isSessionRunning(), control };
  }

  updateBitrateMbps(bitrateMbps) {
    if (!this.backend || !this.backend.isRunning() || typeof this.backend.updateBitrateMbps !== 'function') {
      return { ok: false, running: false };
    }
    const clamped = Math.max(1.5, Math.min(80, Number(bitrateMbps) || 12));
    const applied = this.backend.updateBitrateMbps(clamped);
    if (applied && this.activeSessionInfo) {
      this.activeSessionInfo.requestedBitrateMbps = clamped;
    }
    return { ok: Boolean(applied), running: true, appliedBitrateMbps: clamped };
  }

  async handleSignal(envelope) {
    if (!this.backend || !this.backend.isRunning()) {
      return { ok: false, error: 'Sessão nativa não está ativa.' };
    }
    try {
      await this.backend.handleSignal(envelope);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async requestStats() {
    if (!this.backend || !this.backend.isRunning()) {
      return { ok: true, running: false, stats: null, diagnostics: this.backend?.getDiagnostics() ?? this.lastFailureDiagnostics };
    }
    try {
      const stats = await this.backend.requestStats(1500);
      return {
        ok: true,
        running: this.isSessionRunning(),
        stats,
        diagnostics: this.backend ? this.backend.getDiagnostics() : null,
      };
    } catch (err) {
      return {
        ok: false,
        running: this.isSessionRunning(),
        stats: null,
        diagnostics: this.backend ? this.backend.getDiagnostics() : null,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async stopSession() {
    this.startGeneration++;
    const active = this.backend;
    this.backend = null;
    this.activeSessionInfo = null;
    if (active) {
      await active.stop().catch(() => {});
    }
    return { ok: true, running: false, fallbackEngine: 'chromium-webrtc' };
  }

  async dispose() {
    await this.stopSession();
  }
}

module.exports = {
  CONFIG_FILENAME,
  OFFICIAL_ENGINE_SCHEMA_VERSION,
  resolveConfigPath,
  loadExperimentalConfig,
  saveExperimentalConfig,
  NativeEngineDesktopController,
};
