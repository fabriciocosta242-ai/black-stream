import type { P2PSignalingBootstrap } from '../shared/types';
import {
  connectP2PSignalingTransport,
  type P2PSignalEnvelope,
  type P2PSignalingTransport,
} from './p2pSignaling';

export interface DesktopNativeSourceDescriptor {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  processHint?: string | null;
}

export interface NativeCaptureTargetResolution {
  ok: boolean;
  captureApi: 'dxgi' | 'wgc-window';
  monitorIndex: number;
  windowHwnd?: number;
  windowQuery?: string;
  error?: string;
}

/**
 * Resolves the exact native capture target from an Electron Desktop source.
 * Strictly respects user choice: a selected window ALWAYS maps to `wgc-window`
 * with its parsed HWND / title query and NEVER silently falls back to DXGI monitor.
 */
export function resolveNativeCaptureTargetFromDesktopSource(
  source: DesktopNativeSourceDescriptor,
  preferredCaptureApi: 'dxgi' | 'wgc-window' = 'dxgi',
  allScreenSourceIds: string[] = [],
): NativeCaptureTargetResolution {
  if (!source || !source.id) {
    return {
      ok: false,
      captureApi: preferredCaptureApi,
      monitorIndex: 0,
      error: 'Nenhuma fonte Desktop selecionada para o motor nativo.',
    };
  }

  if (source.kind === 'window' || source.id.startsWith('window:')) {
    const parts = source.id.split(':');
    const parsedHwnd = parts.length >= 2 ? Number.parseInt(parts[1], 10) : NaN;
    const validHwnd =
      Number.isFinite(parsedHwnd) && parsedHwnd > 0 ? parsedHwnd : undefined;
    const query = (source.name || source.processHint || '').trim();
    if (!validHwnd && !query) {
      return {
        ok: false,
        captureApi: 'wgc-window',
        monitorIndex: 0,
        error:
          'Não foi possível identificar o HWND ou título da janela para captura WGC. Fallback silencioso para monitor bloqueado.',
      };
    }
    return {
      ok: true,
      captureApi: 'wgc-window',
      monitorIndex: 0,
      windowHwnd: validHwnd,
      windowQuery: query || undefined,
    };
  }

  // Monitor / Screen source -> DXGI Desktop Duplication
  let monitorIndex = 0;
  if (allScreenSourceIds.length > 0) {
    const foundIdx = allScreenSourceIds.indexOf(source.id);
    if (foundIdx >= 0) {
      monitorIndex = foundIdx;
    }
  } else {
    const parts = source.id.split(':');
    const parsedIndex = parts.length >= 2 ? Number.parseInt(parts[1], 10) : NaN;
    if (Number.isFinite(parsedIndex) && parsedIndex >= 0 && parsedIndex <= 7) {
      monitorIndex = parsedIndex;
    }
  }

  return {
    ok: true,
    captureApi: 'dxgi',
    monitorIndex,
  };
}

export interface NativeDesktopEngineBridge {
  startExperimentalNativeEngineSession?: (config: Record<string, unknown>) => Promise<{
    ok: boolean;
    fallbackToChromium?: boolean;
    error?: string;
    runtimeInfo?: Record<string, unknown> | null;
    tlsBackend?: string;
    tlsLibraryVersion?: string | null;
    audioActive?: boolean;
    audioMode?: string;
    audioBitrateKbps?: number;
  }>;
  sendExperimentalNativeEngineSignal?: (envelope: Record<string, unknown>) => Promise<{
    ok: boolean;
    error?: string;
  }>;
  setExperimentalNativeEngineAudioControl?: (patch: {
    volume?: number;
    muted?: boolean;
  }) => Promise<{
    ok: boolean;
    volume?: number;
    muted?: boolean;
    error?: string;
  }>;
  setExperimentalNativeEngineBitrate?: (bitrateMbps: number) => Promise<{
    ok: boolean;
    bitrateMbps?: number;
    error?: string;
  }>;
  getExperimentalNativeEngineStats?: () => Promise<{
    ok: boolean;
    running: boolean;
    stats: Record<string, unknown> | null;
    diagnostics: Record<string, unknown> | null;
  }>;
  stopExperimentalNativeEngineSession?: () => Promise<{
    ok: boolean;
    running: boolean;
    fallbackEngine: string;
  }>;
  onExperimentalNativeEngineEvent?: (
    cb: (payload: Record<string, unknown>) => void,
  ) => () => void;
}

export interface NativeP2PBroadcastSessionConfig {
  roomName: string;
  bootstrap: P2PSignalingBootstrap;
  captureTarget: NativeCaptureTargetResolution;
  width: number;
  height: number;
  fps: number;
  bitrateMbps: number;
  gpuPreference?: 'auto' | 'dedicated' | 'integrated' | 'cpu';
  enableAudio: boolean;
  audioBitrateKbps?: number;
  audioVolume?: number;
  audioMuted?: boolean;
  desktopBridge?: NativeDesktopEngineBridge;
  signalingFactory?: (params: {
    roomName: string;
    bootstrap: P2PSignalingBootstrap;
  }) => Promise<P2PSignalingTransport>;
  callbacks?: {
    onPeerCountChange?: (connectedCount: number) => void;
    onConnectionStateChange?: (
      state: 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'failed',
    ) => void;
    onHelperError?: (message: string, fatal: boolean) => void;
    onHelperStopped?: (reason: string) => void;
    onStats?: (stats: Record<string, unknown>) => void;
  };
}

export interface NativeP2PSessionConnectResult {
  ok: boolean;
  fallbackToChromium: boolean;
  error?: string;
  tlsBackend?: string;
  tlsLibraryVersion?: string | null;
  audioActive: boolean;
  audioMode: string;
}

/**
 * Coordinates the native Windows WebRTC helper (`black_engine_webrtc.exe`) with
 * the existing BLACK STREAM P2P signaling bus (`Supabase Realtime` + `/api/ws`),
 * so standard Web / Mobile / Desktop viewers using `P2PRoomSession` can connect
 * directly to the native H.264 + Opus single-PC stream with zero viewer changes.
 */
export class NativeP2PBroadcastSession {
  private readonly config: NativeP2PBroadcastSessionConfig;
  private readonly bridge: NativeDesktopEngineBridge | null;
  private readonly signalingFactory: (params: {
    roomName: string;
    bootstrap: P2PSignalingBootstrap;
  }) => Promise<P2PSignalingTransport>;

  private transport: P2PSignalingTransport | null = null;
  private unsubSignalingMsg: (() => void) | null = null;
  private unsubSignalingStatus: (() => void) | null = null;
  private unsubNativeEvents: (() => void) | null = null;

  private connectedPeers = new Set<string>();
  private knownPeers = new Set<string>();
  private disconnected = false;
  private started = false;
  private msgSeq = 0;

  private tlsBackend = 'unknown';
  private tlsLibraryVersion: string | null = null;
  private audioActive = false;
  private audioMode = 'video-only';
  private pendingPreStartSignals: P2PSignalEnvelope[] = [];
  private signalingConnected = false;

  constructor(config: NativeP2PBroadcastSessionConfig) {
    this.config = config;
    this.bridge =
      config.desktopBridge ??
      (typeof window !== 'undefined'
        ? ((window as unknown as { blackStreamDesktop?: NativeDesktopEngineBridge })
            .blackStreamDesktop ?? null)
        : null);
    this.signalingFactory = config.signalingFactory ?? ((params) => connectP2PSignalingTransport({
      ...params,
      onIncoming: (env) => { void this.handleIncomingSignal(env); },
      onIngress: (kind, decision) => console.debug('[BLACK ENGINE Native] WS', kind, decision),
    }));
  }

  getConnectedPeerCount(): number {
    return this.connectedPeers.size;
  }

  getRuntimeSummary(): {
    tlsBackend: string;
    tlsLibraryVersion: string | null;
    audioActive: boolean;
    audioMode: string;
    captureApi: 'dxgi' | 'wgc-window';
  } {
    return {
      tlsBackend: this.tlsBackend,
      tlsLibraryVersion: this.tlsLibraryVersion,
      audioActive: this.audioActive,
      audioMode: this.audioMode,
      captureApi: this.config.captureTarget.captureApi,
    };
  }

  private emitPeerCount(): void {
    this.config.callbacks?.onPeerCountChange?.(this.connectedPeers.size);
  }

  private nextMsgId(): string {
    this.msgSeq += 1;
    return `native-host-${this.config.bootstrap.peerId}-${Date.now()}-${this.msgSeq}`;
  }

  private async announceHostHello(targetPeerId?: string): Promise<void> {
    if (this.disconnected || !this.transport) return;
    const envelope: P2PSignalEnvelope = {
      kind: 'peer-hello',
      roomName: this.config.roomName,
      channelId: this.config.bootstrap.channelId,
      fromPeerId: this.config.bootstrap.peerId,
      fromRole: 'host',
      fromPublishing: true,
      fromPlatform: 'desktop-windows',
      toPeerId: targetPeerId,
      msgId: this.nextMsgId(),
      sentAt: Date.now(),
    };
    try {
      await this.transport.send(envelope);
    } catch {
      // Transport queues outgoing messages during transient disconnects
    }
  }

  refreshIceServers(
    nextIceServers: RTCIceServer[],
    nextSignalingToken?: string,
  ): void {
    if (this.disconnected) return;
    if (typeof nextSignalingToken === 'string' && nextSignalingToken.trim()) {
      this.config.bootstrap.signalingToken = nextSignalingToken.trim();
      this.transport?.updateSignalingToken?.(nextSignalingToken.trim());
    }
    if (Array.isArray(nextIceServers) && nextIceServers.length > 0) {
      this.config.bootstrap.iceServers =
        nextIceServers as P2PSignalingBootstrap['iceServers'];
    }
  }

  getSignalingDiagnostics(): {
    connected: boolean;
    reconnectCount: number;
    lastDisconnectReason: string | null;
  } {
    const diag = this.transport?.getDiagnostics?.();
    return {
      connected: diag ? diag.connected : this.signalingConnected,
      reconnectCount: diag?.reconnectCount ?? 0,
      lastDisconnectReason: diag?.lastDisconnectReason ?? null,
    };
  }

  private handleNativeBridgeEvent(payload: Record<string, unknown>): void {
    if (this.disconnected || !payload || typeof payload !== 'object') return;
    const eventType = typeof payload.type === 'string' ? payload.type : '';

    if (eventType === 'signal' || eventType === 'outbound-signal') {
      const raw = payload.envelope as Record<string, unknown> | undefined;
      if (!raw || typeof raw !== 'object' || !this.transport) return;
      const kind = raw.kind as P2PSignalEnvelope['kind'] | undefined;
      if (kind !== 'offer' && kind !== 'answer' && kind !== 'ice-candidate') return;

      const normalized: P2PSignalEnvelope = {
        kind,
        roomName: this.config.roomName,
        channelId: this.config.bootstrap.channelId,
        fromPeerId: this.config.bootstrap.peerId,
        fromRole: 'host',
        fromPublishing: true,
        fromPlatform: 'desktop-windows',
        toPeerId: typeof raw.toPeerId === 'string' ? raw.toPeerId : undefined,
        msgId: typeof raw.msgId === 'string' ? raw.msgId : this.nextMsgId(),
        sdp: raw.sdp as RTCSessionDescriptionInit | undefined,
        candidate: raw.candidate as RTCIceCandidateInit | undefined,
        sentAt: Date.now(),
      };
      void this.transport.send(normalized).catch(() => undefined);
      return;
    }

    if (eventType === 'peer_state' || eventType === 'peer-state') {
      const evt =
        payload.event && typeof payload.event === 'object'
          ? (payload.event as Record<string, unknown>)
          : payload;
      const peerId = typeof evt.peerId === 'string' ? evt.peerId : '';
      const state = typeof evt.state === 'string' ? evt.state : '';
      if (!peerId) return;
      const prevSize = this.connectedPeers.size;
      if (state === 'connected') {
        this.knownPeers.add(peerId);
        this.connectedPeers.add(peerId);
      } else if (state === 'closed' || state === 'failed' || state === 'disconnected') {
        this.connectedPeers.delete(peerId);
        if (state === 'closed') {
          this.knownPeers.delete(peerId);
        }
      }
      if (this.connectedPeers.size !== prevSize) {
        this.emitPeerCount();
      }
      return;
    }

    if (eventType === 'stats' && payload.stats && typeof payload.stats === 'object') {
      this.config.callbacks?.onStats?.(payload.stats as Record<string, unknown>);
      return;
    }

    if (eventType === 'error' || eventType === 'session-error') {
      const evt =
        payload.event && typeof payload.event === 'object'
          ? (payload.event as Record<string, unknown>)
          : payload;
      const rawMsg =
        (typeof evt.message === 'string' && evt.message.trim()) ||
        (typeof evt.error === 'string' && evt.error.trim()) ||
        (typeof evt.code === 'string' && evt.code.trim()) ||
        'Erro no motor nativo WebRTC.';
      const fatal = evt.fatal === true || payload.fatal === true;
      this.config.callbacks?.onHelperError?.(rawMsg, fatal);
      if (fatal) {
        this.config.callbacks?.onConnectionStateChange?.('failed');
      }
      return;
    }

    if (eventType === 'exit' || eventType === 'session-stopped') {
      this.started = false;
      const evt =
        payload.event && typeof payload.event === 'object'
          ? (payload.event as Record<string, unknown>)
          : payload;
      const reason =
        (typeof evt.reason === 'string' && evt.reason.trim()) ||
        (typeof evt.code === 'number' ? `exit-code-${evt.code}` : '') ||
        'helper-stopped';
      if (this.connectedPeers.size > 0) {
        this.connectedPeers.clear();
        this.emitPeerCount();
      }
      this.config.callbacks?.onHelperStopped?.(reason);
    }
  }

  private async handleIncomingSignal(envelope: P2PSignalEnvelope): Promise<void> {
    if (this.disconnected || !this.bridge?.sendExperimentalNativeEngineSignal) return;
    if (!envelope || !envelope.fromPeerId) return;
    if (envelope.fromPeerId === this.config.bootstrap.peerId) return;

    if (envelope.kind === 'room-revoked') {
      this.config.callbacks?.onHelperError?.(
        envelope.reason || 'Acesso à transmissão revogado.',
        true,
      );
      await this.disconnect(false);
      return;
    }

    if (envelope.kind === 'peer-bye') {
      const peerId = envelope.fromPeerId;
      this.knownPeers.delete(peerId);
      const removed = this.connectedPeers.delete(peerId);
      if (removed) {
        this.emitPeerCount();
      }
      await this.bridge
        .sendExperimentalNativeEngineSignal({
          kind: 'peer-bye',
          fromPeerId: peerId,
        })
        .catch(() => undefined);
      return;
    }

    if (
      envelope.kind === 'peer-hello' ||
      envelope.kind === 'answer' ||
      envelope.kind === 'offer' ||
      envelope.kind === 'ice-candidate'
    ) {
      if (envelope.kind === 'peer-hello') {
        // Ignore peer-hello from another host unless it explicitly requests renegotiation
        if (envelope.fromRole === 'host' && !envelope.forceRestart) {
          return;
        }
        this.knownPeers.add(envelope.fromPeerId);
      }

      if (!this.started) {
        this.pendingPreStartSignals.push(envelope);
        if (this.pendingPreStartSignals.length > 32) {
          this.pendingPreStartSignals.shift();
        }
        return;
      }

      try {
        const result = await this.bridge.sendExperimentalNativeEngineSignal(
          envelope as unknown as Record<string, unknown>,
        );
        console.debug('[BLACK ENGINE Native] IPC', envelope.kind, result?.ok ? 'accepted' : 'rejected');
        if (!result?.ok) {
          this.config.callbacks?.onHelperError?.('Falha ao encaminhar sinal ao motor nativo.', false);
        }
      } catch {
        this.config.callbacks?.onHelperError?.('Falha de comunicação IPC com o motor nativo.', false);
      }
    }
  }

  async connect(): Promise<NativeP2PSessionConnectResult> {
    if (this.disconnected) {
      return {
        ok: false,
        fallbackToChromium: true,
        error: 'Sessão nativa já foi encerrada.',
        audioActive: false,
        audioMode: 'video-only',
      };
    }

    if (
      !this.bridge?.startExperimentalNativeEngineSession ||
      !this.bridge?.sendExperimentalNativeEngineSignal ||
      !this.bridge?.onExperimentalNativeEngineEvent
    ) {
      return {
        ok: false,
        fallbackToChromium: true,
        error: 'Bridge IPC do BLACK ENGINE NATIVE indisponível neste ambiente.',
        audioActive: false,
        audioMode: 'video-only',
      };
    }

    if (!this.config.captureTarget.ok) {
      return {
        ok: false,
        fallbackToChromium: true,
        error:
          this.config.captureTarget.error ||
          'Alvo de captura inválido para o BLACK ENGINE NATIVE.',
        audioActive: false,
        audioMode: 'video-only',
      };
    }

    this.config.callbacks?.onConnectionStateChange?.('connecting');

    // Subscribe to native helper events BEFORE starting so zero early offers/ICE are lost
    this.unsubNativeEvents = this.bridge.onExperimentalNativeEngineEvent((payload) => {
      this.handleNativeBridgeEvent(payload);
    });

    try {
      this.transport = await this.signalingFactory({
        roomName: this.config.roomName,
        bootstrap: this.config.bootstrap,
      });

      if (this.disconnected) {
        await this.transport.disconnect();
        throw new Error('Sessão nativa encerrada durante a sinalização.');
      }

      // The real factory registers before connect. Injected/custom transports
      // retain their original subscription contract.
      if (this.config.signalingFactory) {
        this.unsubSignalingMsg = this.transport.onMessage((env) => {
          void this.handleIncomingSignal(env);
        });
      }

      this.signalingConnected = true;
      if (this.transport.onStatusChange) {
        this.unsubSignalingStatus = this.transport.onStatusChange((connected) => {
          if (this.disconnected) return;
          this.signalingConnected = connected;
          if (connected) {
            this.config.callbacks?.onConnectionStateChange?.('connected');
            if (this.started) {
              void this.announceHostHello();
            }
          } else {
            this.config.callbacks?.onConnectionStateChange?.('reconnecting');
          }
        });
      }

      const startRes = await this.bridge.startExperimentalNativeEngineSession({
        roomName: this.config.roomName,
        channelId: this.config.bootstrap.channelId,
        broadcasterPeerId: this.config.bootstrap.peerId,
        fromRole: 'host',
        captureApi: this.config.captureTarget.captureApi,
        monitorIndex: this.config.captureTarget.monitorIndex,
        hwnd: this.config.captureTarget.windowHwnd ?? 0,
        windowHwnd: this.config.captureTarget.windowHwnd,
        windowQuery: this.config.captureTarget.windowQuery,
        width: this.config.width,
        height: this.config.height,
        fps: this.config.fps,
        requestedBitrateMbps: this.config.bitrateMbps,
        bitrateMbps: this.config.bitrateMbps,
        gpuPreference: this.config.gpuPreference ?? 'auto',
        iceServers: this.config.bootstrap.iceServers ?? [],
        enableAudio: this.config.enableAudio,
        audioBitrateKbps: this.config.audioBitrateKbps ?? 128,
        audioVolume: this.config.audioVolume ?? 1,
        audioMuted: this.config.audioMuted ?? false,
      });

      if (!startRes?.ok) {
        await this.disconnect(false);
        return {
          ok: false,
          fallbackToChromium: startRes?.fallbackToChromium !== false,
          error:
            startRes?.error ||
            'O helper nativo não conseguiu iniciar a sessão WebRTC.',
          audioActive: false,
          audioMode: 'video-only',
        };
      }

      this.started = true;
      this.tlsBackend = startRes.tlsBackend || 'unknown';
      this.tlsLibraryVersion = startRes.tlsLibraryVersion || null;
      this.audioActive = Boolean(startRes.audioActive);
      this.audioMode =
        startRes.audioMode ||
        (this.audioActive ? 'native-opus-wasapi' : 'video-only');

      const queuedPreStart = this.pendingPreStartSignals.splice(0);
      for (const queuedEnv of queuedPreStart) {
        await this.handleIncomingSignal(queuedEnv);
      }

      if (!this.started || this.disconnected) throw new Error('Motor nativo encerrou durante a negociação.');
      this.config.callbacks?.onConnectionStateChange?.('connected');
      await this.announceHostHello();

      return {
        ok: true,
        fallbackToChromium: false,
        tlsBackend: this.tlsBackend,
        tlsLibraryVersion: this.tlsLibraryVersion,
        audioActive: this.audioActive,
        audioMode: this.audioMode,
      };
    } catch (err) {
      await this.disconnect(false);
      return {
        ok: false,
        fallbackToChromium: true,
        error: err instanceof Error ? err.message : String(err),
        audioActive: false,
        audioMode: 'video-only',
      };
    }
  }

  async setAudioControl(patch: {
    volume?: number;
    muted?: boolean;
  }): Promise<boolean> {
    if (this.disconnected || !this.started) return false;
    if (!this.bridge?.setExperimentalNativeEngineAudioControl) return false;
    try {
      const res = await this.bridge.setExperimentalNativeEngineAudioControl(patch);
      return Boolean(res?.ok);
    } catch {
      return false;
    }
  }

  async setBitrateMbps(bitrateMbps: number): Promise<boolean> {
    if (this.disconnected || !this.started) return false;
    if (!this.bridge?.setExperimentalNativeEngineBitrate) return false;
    try {
      const res = await this.bridge.setExperimentalNativeEngineBitrate(bitrateMbps);
      return Boolean(res?.ok);
    } catch {
      return false;
    }
  }

  async getStats(): Promise<Record<string, unknown> | null> {
    if (this.disconnected || !this.started) return null;
    if (!this.bridge?.getExperimentalNativeEngineStats) return null;
    try {
      const res = await this.bridge.getExperimentalNativeEngineStats();
      return res?.ok && res.running ? res.stats ?? null : null;
    } catch {
      return null;
    }
  }

  async disconnect(notifyRoomEnded = true): Promise<void> {
    if (this.disconnected) return;
    this.disconnected = true;
    this.started = false;

    const activeTransport = this.transport;
    this.transport = null;

    if (activeTransport && notifyRoomEnded) {
      try {
        await activeTransport.send({
          kind: 'room-ended',
          roomName: this.config.roomName,
          channelId: this.config.bootstrap.channelId,
          fromPeerId: this.config.bootstrap.peerId,
          fromRole: 'host',
          msgId: this.nextMsgId(),
          sentAt: Date.now(),
        });
      } catch {
        // Ignore signaling send failure during shutdown
      }
    }

    try {
      this.unsubSignalingMsg?.();
    } catch {
      // ignore
    }
    this.unsubSignalingMsg = null;

    try {
      this.unsubSignalingStatus?.();
    } catch {
      // ignore
    }
    this.unsubSignalingStatus = null;

    try {
      this.unsubNativeEvents?.();
    } catch {
      // ignore
    }
    this.unsubNativeEvents = null;

    this.connectedPeers.clear();
    this.knownPeers.clear();

    if (activeTransport) {
      try {
        await activeTransport.disconnect();
      } catch {
        // ignore
      }
    }

    if (this.bridge?.stopExperimentalNativeEngineSession) {
      try {
        await this.bridge.stopExperimentalNativeEngineSession();
      } catch {
        // ignore
      }
    }
  }
}
