import {
  resolveTargetBitrateBps,
  QUALITY_PRESETS,
  type P2PSignalingBootstrap,
  type QualityLimitationDurations,
  type StreamFps,
  type StreamQuality,
  type SupportedVideoCodec,
} from '../shared/types';
import type { HardwareCapabilitiesReport } from './hardwareAcceleration';
import { applyTransceiverCodecPreferences } from './blackEngine/streamDelivery';
import { buildTargetedNvencStreamPolicy } from './blackEngine/rtx3050Optimizer';
import { resolveBroadcastDegradationPreference } from './streamOptimization';
import {
  connectP2PSignalingTransport,
  type P2PSignalEnvelope,
  type P2PSignalingTransport,
} from './p2pSignaling';
import {
  applyDesktopAudioBitrateToP2PSender,
  isDesktopWindowsAudioEnhancedRuntime,
  loadDesktopAudioBitrateKbps,
  sanitizeDesktopAudioBitrateKbps,
  tuneOpusSdpForDesktopAudio,
  type DesktopAudioBitrateKbps,
} from './audioOptimization';
import {
  buildDesktopLowLatencySenderEncoding,
  tuneVideoSdpForDesktopLowLatency,
} from './desktopVideoPipeline';

export type P2PIceCandidateType = 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown';

export interface P2PCandidateCounters {
  host: number;
  srflx: number;
  prflx: number;
  relay: number;
}

export type P2PFailureStage =
  | 'signaling'
  | 'sdp-offer'
  | 'sdp-answer'
  | 'ice-gathering'
  | 'ice-connectivity'
  | 'turn-relay';

export interface P2PFailureDiagnosis {
  stage: P2PFailureStage;
  message: string;
}

export interface P2PRouteTransitionEvent {
  remotePeerId: string;
  fromTransport: 'p2p' | 'turn' | 'none';
  toTransport: 'p2p' | 'turn';
  fromCandidateType: P2PIceCandidateType | null;
  toCandidateType: P2PIceCandidateType | null;
  iceState: RTCIceConnectionState;
  usingRelayFallback: boolean;
  reason: string;
}

export interface P2PPeerTelemetry {
  remotePeerId: string;
  connectionState: RTCPeerConnectionState;
  iceConnectionState: RTCIceConnectionState;
  signalingState?: RTCSignalingState;
  iceTransportPolicy?: RTCIceTransportPolicy;
  candidateType: P2PIceCandidateType;
  localCandidates?: P2PCandidateCounters;
  remoteCandidates?: P2PCandidateCounters;
  rttMs: number | null;
  outboundVideoBitrateBps: number | null;
  outboundVideoFps: number | null;
  mediaSourceWidth?: number | null;
  mediaSourceHeight?: number | null;
  mediaSourceFps?: number | null;
  encodeFps?: number | null;
  sentFps?: number | null;
  framesEncoded?: number | null;
  framesSent?: number | null;
  framesDropped?: number | null;
  framesDroppedDelta?: number | null;
  inboundVideoBitrateBps: number | null;
  inboundVideoFps: number | null;
  inboundFramesReceivedFps?: number | null;
  inboundFramesDecodedFps?: number | null;
  inboundFramesDropped?: number | null;
  inboundWidth: number | null;
  inboundHeight: number | null;
  packetLossRate: number | null;
  jitterMs: number | null;
  codec: string | null;
  outboundWidth?: number | null;
  outboundHeight?: number | null;
  encoderImplementation?: string | null;
  powerEfficientEncoder?: boolean | null;
  encodeTimeMs?: number | null;
  qualityLimitationReason?: string | null;
  qualityLimitationDurations?: QualityLimitationDurations | null;
  qualityLimitationDurationsDelta?: QualityLimitationDurations | null;
  availableOutgoingBitrateBps?: number | null;
  qpDelta?: number | null;
  framesEncodedDelta?: number | null;
  packetSendDelayMs?: number | null;
  keyFramesEncoded?: number | null;
  decodeTimeMs?: number | null;
  jitterBufferMs?: number | null;
  decoderImplementation?: string | null;
  powerEfficientDecoder?: boolean | null;
}

export interface P2PSessionTelemetry {
  transport: 'p2p';
  signalingProvider: P2PSignalingTransport['provider'];
  hasTurn: boolean;
  hasTurnTls443?: boolean;
  turnSource?: 'none' | 'static' | 'hmac' | 'rest';
  usingRelayFallback?: boolean;
  iceState?: RTCIceConnectionState | 'none';
  signalingState?: RTCSignalingState | 'none';
  localCandidates?: P2PCandidateCounters;
  remoteCandidates?: P2PCandidateCounters;
  connectedPeers: number;
  totalPeers: number;
  dominantCandidateType: P2PIceCandidateType;
  aggregateOutboundBitrateBps: number | null;
  avgOutboundFps: number | null;
  mediaSourceWidth?: number | null;
  mediaSourceHeight?: number | null;
  mediaSourceFps?: number | null;
  encodeFps?: number | null;
  sentFps?: number | null;
  framesEncoded?: number | null;
  framesSent?: number | null;
  framesDropped?: number | null;
  framesDroppedDelta?: number | null;
  outboundWidth?: number | null;
  outboundHeight?: number | null;
  encoderImplementation?: string | null;
  powerEfficientEncoder?: boolean | null;
  encodeTimeMs?: number | null;
  qualityLimitationReason?: string | null;
  qualityLimitationDurations?: QualityLimitationDurations | null;
  qualityLimitationDurationsDelta?: QualityLimitationDurations | null;
  availableOutgoingBitrateBps?: number | null;
  qpDelta?: number | null;
  framesEncodedDelta?: number | null;
  packetSendDelayMs?: number | null;
  keyFramesEncoded?: number | null;
  decodeTimeMs?: number | null;
  jitterBufferMs?: number | null;
  inboundBitrateBps: number | null;
  inboundFps: number | null;
  inboundFramesReceivedFps?: number | null;
  inboundFramesDecodedFps?: number | null;
  inboundFramesDropped?: number | null;
  inboundWidth: number | null;
  inboundHeight: number | null;
  rttMs: number | null;
  packetLossRate: number | null;
  jitterMs: number | null;
  codec: string | null;
  peers: P2PPeerTelemetry[];
}

export interface P2PRemoteStreamInfo {
  remotePeerId: string;
  videoTrack: MediaStreamTrack | null;
  audioTrack: MediaStreamTrack | null;
}

export interface P2PEncodingConfig {
  quality: StreamQuality;
  fps: StreamFps;
  manualBitrateMbps?: number | null;
  nativeWidth?: number | null;
  nativeHeight?: number | null;
  preferredCodec?: SupportedVideoCodec | null;
  hardwareCaps?: HardwareCapabilitiesReport | null;
  adaptiveBitrateScale?: number;
}

export interface P2PRoomSessionCallbacks {
  onPeerCountChange?: (connectedCount: number, totalKnownCount: number) => void;
  onRemoteTrack?: (info: {
    remotePeerId: string;
    kind: 'video' | 'audio';
    track: MediaStreamTrack;
    pc: RTCPeerConnection;
  }) => void;
  onRemotePeerLeft?: (remotePeerId: string) => void;
  onConnectionStateChange?: (state: 'connecting' | 'connected' | 'reconnecting' | 'failed' | 'disconnected') => void;
  onRouteTransition?: (event: P2PRouteTransitionEvent) => void;
  onRoomEnded?: () => void;
  onAccessRevoked?: (reason: string) => void;
  onError?: (message: string) => void;
}

export interface P2PRoomSessionOptions {
  roomName: string;
  bootstrap: P2PSignalingBootstrap;
  callbacks?: P2PRoomSessionCallbacks;
  /** Optional custom signaling transport (used by multi-peer automated tests) */
  transport?: P2PSignalingTransport;
  /** Optional custom RTCPeerConnection factory (used by automated tests) */
  peerConnectionFactory?: (config: RTCConfiguration) => RTCPeerConnection;
  /** Initial encoding config for publishing tracks */
  encoding?: P2PEncodingConfig;
  wsEndpointUrl?: string;
  /** Optional timeout overrides (useful for deterministic automated tests) */
  connectTimeoutMs?: number;
  signalingTimeoutMs?: number;
  relayFallbackDelayMs?: number;
}

interface PeerStatsPrev {
  timestamp: number;
  bytesSent: number;
  bytesReceived: number;
  packetsLost: number;
  packetsTotal: number;
  framesEncoded: number | null;
  framesSent: number | null;
  framesDropped: number | null;
  totalEncodeTime: number | null;
  totalPacketSendDelay: number | null;
  packetsSent: number;
  qpSum: number | null;
  qualityLimitationDurations: QualityLimitationDurations | null;
  inboundFramesReceived: number | null;
  inboundFramesDecoded: number | null;
  inboundTotalDecodeTime: number | null;
  inboundJitterBufferDelay: number | null;
  inboundJitterBufferEmittedCount: number | null;
}

interface PeerLink {
  remotePeerId: string;
  remoteRole: 'host' | 'viewer';
  pc: RTCPeerConnection;
  videoSender: RTCRtpSender | null;
  audioSender: RTCRtpSender | null;
  remoteVideoTrack: MediaStreamTrack | null;
  remoteAudioTrack: MediaStreamTrack | null;
  makingOffer: boolean;
  suppressNegotiationNeeded: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  lastOfferSentAt: number;
  offerSent: boolean;
  offerReceived: boolean;
  answerSent: boolean;
  answerReceived: boolean;
  localCandidates: P2PCandidateCounters;
  remoteCandidates: P2PCandidateCounters;
  iceTransportPolicy: RTCIceTransportPolicy;
  relayFallbackAttempted: boolean;
  relayFallbackTimer: ReturnType<typeof setTimeout> | null;
  pendingIceCandidates: RTCIceCandidateInit[];
  iceRestartAttempts: number;
  iceRestartTimer: ReturnType<typeof setTimeout> | null;
  disconnectedHysteresisTimer: ReturnType<typeof setTimeout> | null;
  connectTimeoutTimer: ReturnType<typeof setTimeout> | null;
  hasConnectedOnce: boolean;
  hadRelayCandidate: boolean;
  lastCandidateType: P2PIceCandidateType;
  statsPrev: PeerStatsPrev | null;
}

const MAX_ICE_RESTART_ATTEMPTS = 3;
const ICE_DISCONNECTED_GRACE_MS = 3500;
const ICE_DISCONNECTED_UI_HYSTERESIS_MS = 1200;
const INITIAL_CONNECT_TIMEOUT_MS = 20_000;
const INITIAL_SIGNALING_TIMEOUT_MS = 12_000;
const DEFAULT_RELAY_FALLBACK_DELAY_MS = 7_500;
const HELLO_RENEGOTIATE_COOLDOWN_MS = 6_500;

function createEmptyCandidateCounters(): P2PCandidateCounters {
  return { host: 0, srflx: 0, prflx: 0, relay: 0 };
}

export function parseIceCandidateType(
  candidateLine?: string | null,
): keyof P2PCandidateCounters | null {
  if (!candidateLine || typeof candidateLine !== 'string') return null;
  const match = /\btyp\s+(host|srflx|prflx|relay)\b/i.exec(candidateLine);
  if (!match) return null;
  const kind = match[1].toLowerCase();
  if (kind === 'host' || kind === 'srflx' || kind === 'prflx' || kind === 'relay') {
    return kind;
  }
  return null;
}

function parseQualityLimitationDurations(
  raw: unknown,
): QualityLimitationDurations | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const none = typeof obj.none === 'number' && Number.isFinite(obj.none) ? obj.none : null;
  const cpu = typeof obj.cpu === 'number' && Number.isFinite(obj.cpu) ? obj.cpu : null;
  const bandwidth =
    typeof obj.bandwidth === 'number' && Number.isFinite(obj.bandwidth)
      ? obj.bandwidth
      : null;
  const other =
    typeof obj.other === 'number' && Number.isFinite(obj.other) ? obj.other : null;
  if (none === null && cpu === null && bandwidth === null && other === null) {
    return null;
  }
  return {
    none: Number((none ?? 0).toFixed(3)),
    cpu: Number((cpu ?? 0).toFixed(3)),
    bandwidth: Number((bandwidth ?? 0).toFixed(3)),
    other: Number((other ?? 0).toFixed(3)),
  };
}

function diffQualityLimitationDurations(
  curr: QualityLimitationDurations | null,
  prev: QualityLimitationDurations | null,
): QualityLimitationDurations | null {
  if (!curr || !prev) return null;
  return {
    none: Number(Math.max(0, curr.none - prev.none).toFixed(3)),
    cpu: Number(Math.max(0, curr.cpu - prev.cpu).toFixed(3)),
    bandwidth: Number(Math.max(0, curr.bandwidth - prev.bandwidth).toFixed(3)),
    other: Number(Math.max(0, curr.other - prev.other).toFixed(3)),
  };
}

function formatCandidateSummary(
  local?: P2PCandidateCounters,
  remote?: P2PCandidateCounters,
): string {
  if (!local && !remote) return '';
  const fmt = (c: P2PCandidateCounters) =>
    `host:${c.host}, srflx:${c.srflx}, prflx:${c.prflx}, relay:${c.relay}`;
  const parts: string[] = [];
  if (local) parts.push(`locais [${fmt(local)}]`);
  if (remote) parts.push(`remotos [${fmt(remote)}]`);
  return parts.length > 0 ? ` Candidatos ICE ${parts.join(' · ')}.` : '';
}

export interface ClassifyP2PFailureParams {
  iceState: RTCIceConnectionState;
  hasTurn: boolean;
  hadRelayCandidate: boolean;
  stage?: P2PFailureStage;
  signalingState?: RTCSignalingState | 'none';
  offerSent?: boolean;
  offerReceived?: boolean;
  answerSent?: boolean;
  answerReceived?: boolean;
  localCandidates?: P2PCandidateCounters;
  remoteCandidates?: P2PCandidateCounters;
  hasTurnTls443?: boolean;
  signalingProvider?: P2PSignalingTransport['provider'];
  usingRelayFallback?: boolean;
}

/**
 * Produces a structured, accurate Portuguese diagnosis pinpointing the exact
 * failure stage across signaling, SDP offer/answer, ICE candidate gathering,
 * direct ICE connectivity, and TURN relay allocation.
 */
export function diagnoseP2PConnectionFailure(
  params: ClassifyP2PFailureParams,
): P2PFailureDiagnosis {
  const candSummary = formatCandidateSummary(
    params.localCandidates,
    params.remoteCandidates,
  );

  if (params.stage === 'signaling') {
    const bus =
      params.signalingProvider === 'hybrid-dual'
        ? 'Supabase Realtime + WebSocket'
        : params.signalingProvider === 'supabase-realtime'
          ? 'Supabase Realtime'
          : 'WebSocket seguro';
    return {
      stage: 'signaling',
      message: `Falha na sinalização WebRTC P2P (${bus}): o transmissor não respondeu na sala. Verifique se a transmissão ainda está ativa e se a rede permite conexões WebSocket/HTTPS.`,
    };
  }

  if (
    params.stage === 'sdp-offer' ||
    (params.offerSent === false &&
      params.offerReceived === false &&
      params.iceState === 'new')
  ) {
    return {
      stage: 'sdp-offer',
      message:
        'Falha na negociação SDP (oferta): a conexão com a sala foi aberta, mas a oferta de mídia do transmissor não foi recebida. Tente reconectar ou aguarde o transmissor retomar o vídeo.',
    };
  }

  if (
    params.stage === 'sdp-answer' ||
    (params.offerSent === true && params.answerReceived === false) ||
    (params.offerReceived === true && params.answerSent === false)
  ) {
    return {
      stage: 'sdp-answer',
      message: `Falha na negociação SDP (resposta, estado: ${params.signalingState ?? 'desconhecido'}): não foi possível concluir a troca de oferta/resposta WebRTC entre os participantes.`,
    };
  }

  const localTotal = params.localCandidates
    ? params.localCandidates.host +
      params.localCandidates.srflx +
      params.localCandidates.prflx +
      params.localCandidates.relay
    : null;
  const localHasPublic = params.localCandidates
    ? params.localCandidates.srflx +
        params.localCandidates.prflx +
        params.localCandidates.relay >
      0
    : null;

  if (
    params.stage === 'ice-gathering' ||
    (localTotal !== null && localTotal === 0) ||
    (localHasPublic === false && !params.hasTurn && localTotal !== null)
  ) {
    return {
      stage: 'ice-gathering',
      message: `Falha na coleta de candidatos ICE (estado: ${params.iceState}): nenhum candidato público STUN (srflx) foi obtido — possível bloqueio de UDP/STUN, VPN ou firewall restrito.${candSummary} Para redes restritas, configure um servidor TURN sobre TLS (porta 443).`,
    };
  }

  if (!params.hasTurn) {
    return {
      stage: 'ice-connectivity',
      message: `Falha na conectividade ICE direta WebRTC P2P (estado: ${params.iceState}): não foi possível atravessar o NAT entre os participantes (possível NAT simétrico, CGNAT em rede móvel/operadora ou firewall restrito).${candSummary} Para garantir conexão em todas as redes, configure um servidor TURN como contingência no ambiente do servidor.`,
    };
  }

  if (params.stage === 'turn-relay' || !params.hadRelayCandidate) {
    const tlsHint = params.hasTurnTls443 ? ' (TURN TLS 443 configurado)' : '';
    return {
      stage: 'turn-relay',
      message: `Falha no relay TURN${tlsHint} (estado ICE: ${params.iceState}): a conexão direta P2P falhou e não foi possível alocar candidato relay no servidor TURN.${candSummary} Verifique as credenciais e a acessibilidade do servidor TURN configurado.`,
    };
  }

  return {
    stage: 'ice-connectivity',
    message: `Falha na conectividade ICE WebRTC P2P (${params.iceState}${params.usingRelayFallback ? ', modo relay TURN' : ''}).${candSummary} Tente novamente ou verifique se a rede bloqueia tráfego WebRTC.`,
  };
}

/**
 * Produces an honest, user-friendly Portuguese diagnosis when WebRTC P2P cannot
 * complete signaling, SDP, or ICE negotiation across restrictive networks.
 */
export function classifyP2PConnectionFailure(
  params: ClassifyP2PFailureParams,
): string {
  return diagnoseP2PConnectionFailure(params).message;
}

/**
 * Scales per-viewer outbound bitrate conservatively as P2P fanout grows so the
 * broadcaster's upload link is not overwhelmed by N simultaneous peer streams.
 */
export function computePerPeerBitrateBps(
  encoding: P2PEncodingConfig,
  activeViewerCount: number,
): number {
  const baseBps = resolveTargetBitrateBps(
    encoding.quality,
    encoding.fps,
    encoding.manualBitrateMbps ?? null,
  );
  const viewers = Math.max(1, activeViewerCount);
  if (viewers === 1) return baseBps;
  // Cap aggregate upload cleanly as viewer count rises, preserving readable floor
  const factor = viewers === 2 ? 0.78 : viewers === 3 ? 0.62 : Math.max(0.35, 1.8 / viewers);
  return Math.max(850_000, Math.round(baseBps * factor));
}

function computeScaleResolutionDownBy(encoding: P2PEncodingConfig): number {
  const targetH = QUALITY_PRESETS[encoding.quality].height;
  const nativeH = encoding.nativeHeight;
  if (typeof nativeH === 'number' && nativeH > targetH && targetH > 0) {
    return Math.max(1, Number((nativeH / targetH).toFixed(3)));
  }
  return 1;
}

/**
 * Lightweight LiveKit-compatible track adapter wrapping a raw WebRTC
 * MediaStreamTrack so WatchView, StableVideoStage, Mini Black, volume,
 * fullscreen, theater mode, and diagnostics work identically for P2P and LiveKit.
 */
export interface P2PCompatibleRemoteTrack {
  readonly sid: string;
  readonly kind: 'video' | 'audio';
  readonly mediaStreamTrack: MediaStreamTrack;
  isMuted: boolean;
  streamState: 'active' | 'paused';
  attach(element: HTMLMediaElement): HTMLMediaElement;
  detach(element?: HTMLMediaElement): HTMLMediaElement[];
  getRTCStatsReport(): Promise<RTCStatsReport | undefined>;
  setPlayoutDelay?(delayInSeconds: number): void;
}

function applyReceiverLowLatencyBuffer(
  receiver: RTCRtpReceiver | null | undefined,
  delayInSeconds: number,
): void {
  if (!receiver || !Number.isFinite(delayInSeconds) || delayInSeconds < 0) return;
  const clampedSec = Math.max(0, Math.min(2.0, delayInSeconds));
  const clampedMs = Math.round(clampedSec * 1000);
  const extReceiver = receiver as RTCRtpReceiver & {
    playoutDelayHint?: number | null;
    jitterBufferTarget?: number | null;
  };
  try {
    if ('jitterBufferTarget' in extReceiver) {
      extReceiver.jitterBufferTarget = clampedMs;
    }
  } catch {
    // Ignore unsupported jitterBufferTarget
  }
  try {
    if ('playoutDelayHint' in extReceiver) {
      extReceiver.playoutDelayHint = clampedSec;
    }
  } catch {
    // Ignore unsupported playoutDelayHint
  }
}

export function createP2PRemoteTrackAdapter(params: {
  mediaStreamTrack: MediaStreamTrack;
  sid: string;
  kind: 'video' | 'audio';
  getPeerConnection: () => RTCPeerConnection | null;
}): P2PCompatibleRemoteTrack {
  const { mediaStreamTrack, sid, kind, getPeerConnection } = params;
  const attachedElements = new Set<HTMLMediaElement>();

  const adapter: P2PCompatibleRemoteTrack = {
    sid,
    kind,
    mediaStreamTrack,
    isMuted: mediaStreamTrack.muted,
    streamState: mediaStreamTrack.muted ? 'paused' : 'active',
    attach(element: HTMLMediaElement): HTMLMediaElement {
      const stream = new MediaStream([mediaStreamTrack]);
      element.srcObject = stream;
      attachedElements.add(element);
      return element;
    },
    detach(element?: HTMLMediaElement): HTMLMediaElement[] {
      if (element) {
        attachedElements.delete(element);
        if (element.srcObject) {
          element.srcObject = null;
        }
        return [element];
      }
      const list = Array.from(attachedElements);
      for (const el of list) {
        if (el.srcObject) {
          el.srcObject = null;
        }
      }
      attachedElements.clear();
      return list;
    },
    async getRTCStatsReport(): Promise<RTCStatsReport | undefined> {
      const pc = getPeerConnection();
      if (!pc) return undefined;
      try {
        const receivers = pc.getReceivers();
        const match = receivers.find((r) => r.track === mediaStreamTrack);
        if (match && typeof match.getStats === 'function') {
          return await match.getStats();
        }
        return await pc.getStats();
      } catch {
        return undefined;
      }
    },
    setPlayoutDelay(delayInSeconds: number): void {
      const pc = getPeerConnection();
      if (!pc || typeof pc.getReceivers !== 'function') return;
      try {
        const match = pc.getReceivers().find((r) => r.track === mediaStreamTrack);
        applyReceiverLowLatencyBuffer(match, delayInSeconds);
      } catch {
        // Ignore transient receiver lookup errors
      }
    },
  };

  mediaStreamTrack.addEventListener('mute', () => {
    adapter.isMuted = true;
    adapter.streamState = 'paused';
  });
  mediaStreamTrack.addEventListener('unmute', () => {
    adapter.isMuted = false;
    adapter.streamState = 'active';
  });

  return adapter;
}

/**
 * Universal multi-participant WebRTC P2P room engine.
 *
 * Key guarantees:
 * - Isolated RTCPeerConnection per remote peer (`Map<remotePeerId, PeerLink>`).
 * - Any participant can publish local screen+audio tracks AND/OR watch any other
 *   publisher(s) in the same room (no fixed single-host restriction).
 * - Perfect Negotiation (polite/impolite rollback) eliminates SDP offer glare,
 *   and `suppressNegotiationNeeded` + `peer-hello` cooldown eliminate double-offer
 *   and ICE-checking renegotiation storms.
 * - STUN direct P2P first (`iceTransportPolicy: 'all'`), with automatic contingency
 *   escalation to TURN (`iceTransportPolicy: 'relay'`) when TURN is configured.
 * - Per-peer ICE candidate queue prevents lost early candidates.
 * - Automatic ICE restart & track replacement without duplicating video streams.
 */
export class P2PRoomSession {
  readonly roomName: string;
  readonly bootstrap: P2PSignalingBootstrap;
  private readonly callbacks: P2PRoomSessionCallbacks;
  private readonly customTransport?: P2PSignalingTransport;
  private readonly pcFactory: (config: RTCConfiguration) => RTCPeerConnection;
  private readonly wsEndpointUrl?: string;
  private readonly connectTimeoutMs: number;
  private readonly signalingTimeoutMs: number;
  private readonly relayFallbackDelayMs: number;

  private transport: P2PSignalingTransport | null = null;
  private unsubTransport: (() => void) | null = null;
  private unsubStatus: (() => void) | null = null;
  private wasSignalingDisconnected = false;
  private peers = new Map<string, PeerLink>();
  private blockedPeerIds = new Set<string>();
  private localVideoTrack: MediaStreamTrack | null = null;
  private localAudioTrack: MediaStreamTrack | null = null;
  private localMediaStream: MediaStream | null = null;
  private encoding: P2PEncodingConfig;
  private destroyed = false;
  private connectedState: 'connecting' | 'connected' | 'reconnecting' | 'failed' | 'disconnected' =
    'disconnected';
  private helloRetryTimer: ReturnType<typeof setInterval> | null = null;
  private signalingTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTelemetry: P2PSessionTelemetry | null = null;

  constructor(options: P2PRoomSessionOptions) {
    this.roomName = options.roomName;
    this.bootstrap = options.bootstrap;
    this.callbacks = options.callbacks ?? {};
    this.customTransport = options.transport;
    this.wsEndpointUrl = options.wsEndpointUrl;
    this.connectTimeoutMs = options.connectTimeoutMs ?? INITIAL_CONNECT_TIMEOUT_MS;
    this.signalingTimeoutMs = options.signalingTimeoutMs ?? INITIAL_SIGNALING_TIMEOUT_MS;
    this.relayFallbackDelayMs =
      options.relayFallbackDelayMs ?? DEFAULT_RELAY_FALLBACK_DELAY_MS;
    this.pcFactory =
      options.peerConnectionFactory ??
      ((config: RTCConfiguration) => new RTCPeerConnection(config));
    this.encoding = options.encoding ?? {
      quality: '720p',
      fps: 60,
      manualBitrateMbps: null,
    };
  }

  get localPeerId(): string {
    return this.bootstrap.peerId;
  }

  get localRole(): 'host' | 'viewer' {
    return this.bootstrap.peerRole;
  }

  get isPublishing(): boolean {
    return Boolean(this.localVideoTrack || this.localAudioTrack);
  }

  get signalingProvider(): P2PSignalingTransport['provider'] {
    return this.transport?.provider ?? this.bootstrap.signalingProvider;
  }

  getConnectedPeerCount(): number {
    let count = 0;
    for (const link of this.peers.values()) {
      if (
        link.pc.connectionState === 'connected' ||
        link.pc.iceConnectionState === 'connected' ||
        link.pc.iceConnectionState === 'completed'
      ) {
        count += 1;
      }
    }
    return count;
  }

  getPeerIds(): string[] {
    return Array.from(this.peers.keys());
  }

  getPeerConnection(remotePeerId: string): RTCPeerConnection | null {
    return this.peers.get(remotePeerId)?.pc ?? null;
  }

  getPrimaryPeerConnection(): RTCPeerConnection | null {
    for (const link of this.peers.values()) {
      if (
        link.pc.connectionState === 'connected' ||
        link.pc.iceConnectionState === 'connected' ||
        link.pc.iceConnectionState === 'completed'
      ) {
        return link.pc;
      }
    }
    return this.peers.values().next().value?.pc ?? null;
  }

  private setSessionState(
    next: 'connecting' | 'connected' | 'reconnecting' | 'failed' | 'disconnected',
  ): void {
    if (this.connectedState === next) return;
    this.connectedState = next;
    this.callbacks.onConnectionStateChange?.(next);
  }

  private notifyPeerCount(): void {
    this.callbacks.onPeerCountChange?.(this.getConnectedPeerCount(), this.peers.size);
  }

  private clearViewerDiscoveryTimers(): void {
    if (this.helloRetryTimer !== null) {
      clearInterval(this.helloRetryTimer);
      this.helloRetryTimer = null;
    }
    if (this.signalingTimeoutTimer !== null) {
      clearTimeout(this.signalingTimeoutTimer);
      this.signalingTimeoutTimer = null;
    }
  }

  async connect(): Promise<void> {
    if (this.destroyed) {
      throw new Error('Sessão P2P já encerrada.');
    }
    this.setSessionState('connecting');

    if (this.customTransport) {
      this.transport = this.customTransport;
      await this.transport.connect();
    } else {
      this.transport = await connectP2PSignalingTransport({
        roomName: this.roomName,
        bootstrap: this.bootstrap,
        wsEndpointUrl: this.wsEndpointUrl,
      });
    }

    this.unsubTransport = this.transport.onMessage((env) => {
      void this.handleSignal(env);
    });

    if (this.transport.onStatusChange) {
      this.unsubStatus = this.transport.onStatusChange((connected) => {
        if (this.destroyed) return;
        if (!connected) {
          this.wasSignalingDisconnected = true;
          if (this.localRole === 'viewer' && this.getConnectedPeerCount() === 0) {
            this.setSessionState('reconnecting');
          }
          return;
        }
        if (this.wasSignalingDisconnected) {
          this.wasSignalingDisconnected = false;
          // Signaling channel recovered — re-announce cleanly and trigger ICE restart
          // only on links that are currently degraded.
          let reannouncedTargeted = false;
          for (const link of this.peers.values()) {
            const st = link.pc.iceConnectionState;
            if (st === 'disconnected' || st === 'failed') {
              reannouncedTargeted = true;
              if (this.isPublishing && !this.isPolitePeer(link.remotePeerId, link.remoteRole)) {
                void this.tryIceRestart(link);
              } else {
                void this.announceHello(link.remotePeerId, true);
              }
            }
          }
          if (!reannouncedTargeted && (this.isPublishing || this.peers.size === 0)) {
            void this.announceHello();
          }
        }
      });
    }

    // If this peer is the broadcaster, signaling readiness already means the room is live & waiting for viewers
    if (this.localRole === 'host' || this.isPublishing) {
      this.setSessionState('connected');
    }

    await this.announceHello();

    // Viewer discovery: gently re-announce hello ONLY while no publisher has responded yet
    // (stops immediately once peers.size > 0 so we never spam peer-hello during ICE checking!)
    if (this.localRole === 'viewer' && !this.isPublishing) {
      let attempts = 0;
      this.helloRetryTimer = setInterval(() => {
        if (
          this.destroyed ||
          this.peers.size > 0 ||
          this.getConnectedPeerCount() > 0 ||
          attempts >= 5
        ) {
          if (this.helloRetryTimer !== null) {
            clearInterval(this.helloRetryTimer);
            this.helloRetryTimer = null;
          }
          return;
        }
        attempts += 1;
        void this.announceHello();
      }, 2200);

      // Guard against silent signaling deadlock where no host ever answers peer-hello
      this.signalingTimeoutTimer = setTimeout(() => {
        this.signalingTimeoutTimer = null;
        if (this.destroyed || this.peers.size > 0 || this.getConnectedPeerCount() > 0) {
          return;
        }
        this.clearViewerDiscoveryTimers();
        this.setSessionState('failed');
        this.callbacks.onError?.(
          classifyP2PConnectionFailure({
            stage: 'signaling',
            iceState: 'new',
            hasTurn: this.bootstrap.hasTurn,
            hadRelayCandidate: false,
            signalingProvider: this.signalingProvider,
          }),
        );
      }, this.signalingTimeoutMs);
    }
  }

  private async announceHello(toPeerId?: string, forceRestart = false): Promise<void> {
    if (!this.transport || this.destroyed) return;
    await this.transport.send({
      kind: 'peer-hello',
      roomName: this.roomName,
      channelId: this.bootstrap.channelId,
      fromPeerId: this.localPeerId,
      fromRole: this.localRole,
      fromPublishing: this.isPublishing,
      ...(toPeerId ? { toPeerId } : {}),
      ...(forceRestart ? { forceRestart: true } : {}),
      signalingToken: this.bootstrap.signalingToken,
      sentAt: Date.now(),
    });
  }

  /**
   * Attaches or replaces local video/audio tracks across all connected peers
   * without duplicating streams or breaking active RTCPeerConnections.
   */
  async setLocalTracks(
    videoTrack: MediaStreamTrack | null,
    audioTrack: MediaStreamTrack | null,
    encoding?: P2PEncodingConfig,
  ): Promise<void> {
    if (encoding) {
      this.encoding = {
        ...this.encoding,
        ...encoding,
        preferredCodec: encoding.preferredCodec ?? this.encoding.preferredCodec,
        hardwareCaps: encoding.hardwareCaps ?? this.encoding.hardwareCaps,
        adaptiveBitrateScale:
          encoding.adaptiveBitrateScale ?? this.encoding.adaptiveBitrateScale,
      };
    }
    this.localVideoTrack = videoTrack;
    this.localAudioTrack = audioTrack;

    const tracks = [videoTrack, audioTrack].filter(
      (t): t is MediaStreamTrack => Boolean(t),
    );
    this.localMediaStream =
      typeof MediaStream !== 'undefined' && tracks.length > 0
        ? new MediaStream(tracks)
        : null;

    for (const link of this.peers.values()) {
      link.suppressNegotiationNeeded = true;
      try {
        const needsNegotiation = await this.syncLocalTracksToPeer(link);
        await this.applyEncodingParametersToPeer(link);
        if (needsNegotiation) {
          await this.negotiatePeer(link, false);
        }
      } finally {
        link.suppressNegotiationNeeded = false;
      }
    }

    if (this.transport && !this.destroyed && tracks.length > 0) {
      await this.announceHello();
    }
  }

  getEncodingConfig(): P2PEncodingConfig {
    return { ...this.encoding };
  }

  async replaceTracks(
    videoTrack: MediaStreamTrack | null,
    audioTrack: MediaStreamTrack | null,
    encoding?: P2PEncodingConfig,
  ): Promise<void> {
    await this.setLocalTracks(videoTrack, audioTrack, encoding);
  }

  async updateEncodingConfig(encoding: P2PEncodingConfig): Promise<void> {
    this.encoding = {
      ...this.encoding,
      ...encoding,
      preferredCodec: encoding.preferredCodec ?? this.encoding.preferredCodec,
      hardwareCaps: encoding.hardwareCaps ?? this.encoding.hardwareCaps,
    };
    await this.applyEncodingParametersToAllPeers();
  }

  /**
   * Re-applies transceiver codec preferences and triggers clean SDP renegotiation
   * (without touching audio senders) when Desktop detects Software CPU fallback
   * on a hardware-capable GPU.
   */
  async renegotiatePreferredCodec(
    nextCodec: SupportedVideoCodec,
    hardwareCaps?: HardwareCapabilitiesReport | null,
  ): Promise<boolean> {
    this.encoding = {
      ...this.encoding,
      preferredCodec: nextCodec,
      ...(hardwareCaps !== undefined ? { hardwareCaps } : {}),
    };
    if (this.destroyed || this.peers.size === 0) return false;
    let appliedAny = false;
    const nvencPolicy = buildTargetedNvencStreamPolicy({
      gpu: this.encoding.hardwareCaps?.gpu ?? null,
      quality: this.encoding.quality,
      fps: this.encoding.fps,
      transport: 'p2p',
    });
    for (const link of this.peers.values()) {
      if (!link.videoSender) continue;
      const applied = applyTransceiverCodecPreferences({
        pc: link.pc,
        targetCodec: nextCodec,
        caps: this.encoding.hardwareCaps ?? null,
        direction: 'send',
        sender: link.videoSender,
        preferBaselineH264ForNvenc: nvencPolicy.preferBaselineH264ForNvenc,
      });
      if (applied) {
        appliedAny = true;
        await this.applyEncodingParametersToPeer(link);
        await this.negotiatePeer(link, false);
      }
    }
    return appliedAny;
  }

  /**
   * Smoothly scales P2P outbound video bitrate across connected viewers
   * (used by Black Network Engine under congestion and gradual recovery)
   * without renegotiating SDP or interrupting audio.
   */
  async applyAdaptiveBitrateScale(scale: number): Promise<void> {
    const clamped = Math.max(0.65, Math.min(1.25, Number(scale.toFixed(2))));
    if (this.encoding.adaptiveBitrateScale === clamped) return;
    this.encoding = { ...this.encoding, adaptiveBitrateScale: clamped };
    await this.applyEncodingParametersToAllPeers();
  }

  private isPolitePeer(remotePeerId: string, remoteRole: 'host' | 'viewer'): boolean {
    // Strictly antisymmetric politeness: polite(A, B) === !polite(B, A) for all peer pairs,
    // including multi-broadcaster rooms where a viewer also publishes local tracks.
    if (this.localRole !== remoteRole) {
      return this.localRole === 'viewer';
    }
    return this.localPeerId < remotePeerId;
  }

  private shouldConnectToRemote(env: P2PSignalEnvelope): boolean {
    // Avoid useless viewer-to-viewer peer connections when neither is publishing
    const remotePublishes = env.fromRole === 'host' || Boolean(env.fromPublishing);
    const localPublishes = this.localRole === 'host' || this.isPublishing;
    return localPublishes || remotePublishes;
  }

  private getOrCreatePeerLink(
    remotePeerId: string,
    remoteRole: 'host' | 'viewer',
  ): PeerLink {
    const existing = this.peers.get(remotePeerId);
    if (existing) return existing;
    return this.createPeerLink(remotePeerId, remoteRole, 'all', false);
  }

  private createPeerLink(
    remotePeerId: string,
    remoteRole: 'host' | 'viewer',
    iceTransportPolicy: RTCIceTransportPolicy,
    relayFallbackAttempted: boolean,
  ): PeerLink {
    // A remote peer appeared -> stop viewer discovery / signaling deadlock timers
    this.clearViewerDiscoveryTimers();

    const rtcConfig: RTCConfiguration = {
      iceServers: this.bootstrap.iceServers as RTCIceServer[],
      iceTransportPolicy,
      iceCandidatePoolSize: 4,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    };

    const pc = this.pcFactory(rtcConfig);
    const link: PeerLink = {
      remotePeerId,
      remoteRole,
      pc,
      videoSender: null,
      audioSender: null,
      remoteVideoTrack: null,
      remoteAudioTrack: null,
      makingOffer: false,
      suppressNegotiationNeeded: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      lastOfferSentAt: 0,
      offerSent: false,
      offerReceived: false,
      answerSent: false,
      answerReceived: false,
      localCandidates: createEmptyCandidateCounters(),
      remoteCandidates: createEmptyCandidateCounters(),
      iceTransportPolicy,
      relayFallbackAttempted,
      relayFallbackTimer: null,
      pendingIceCandidates: [],
      iceRestartAttempts: 0,
      iceRestartTimer: null,
      disconnectedHysteresisTimer: null,
      connectTimeoutTimer: null,
      hasConnectedOnce: false,
      hadRelayCandidate: false,
      lastCandidateType: 'unknown',
      statsPrev: null,
    };

    pc.onicecandidate = (event) => {
      if (this.destroyed || !event.candidate || !this.transport) return;
      const candStr = event.candidate.candidate || '';
      const candKind = parseIceCandidateType(candStr);
      if (candKind) {
        link.localCandidates[candKind] += 1;
        if (candKind === 'relay') {
          link.hadRelayCandidate = true;
        }
      }
      const serialized: RTCIceCandidateInit =
        typeof event.candidate.toJSON === 'function'
          ? event.candidate.toJSON()
          : {
              candidate: event.candidate.candidate,
              sdpMid: event.candidate.sdpMid,
              sdpMLineIndex: event.candidate.sdpMLineIndex,
            };
      void this.transport.send({
        kind: 'ice-candidate',
        roomName: this.roomName,
        channelId: this.bootstrap.channelId,
        fromPeerId: this.localPeerId,
        fromRole: this.localRole,
        toPeerId: remotePeerId,
        candidate: serialized,
        signalingToken: this.bootstrap.signalingToken,
        sentAt: Date.now(),
      });
    };

    pc.onnegotiationneeded = () => {
      if (this.destroyed || link.suppressNegotiationNeeded || link.makingOffer) {
        return;
      }
      void this.negotiatePeer(link, false);
    };

    pc.ontrack = (event) => {
      if (this.destroyed) return;
      const track = event.track;
      if (!track) return;
      // Desktop Windows low-latency initial playout target (~24 ms) for both video & audio
      // so P2P viewers start in Parsec-like tight buffering instead of Chromium's 150-300 ms default.
      if (isDesktopWindowsAudioEnhancedRuntime() && event.receiver) {
        applyReceiverLowLatencyBuffer(event.receiver, 0.024);
      }
      if (track.kind === 'video') {
        link.remoteVideoTrack = track;
        this.callbacks.onRemoteTrack?.({
          remotePeerId,
          kind: 'video',
          track,
          pc,
        });
      } else if (track.kind === 'audio') {
        link.remoteAudioTrack = track;
        this.callbacks.onRemoteTrack?.({
          remotePeerId,
          kind: 'audio',
          track,
          pc,
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (this.destroyed) return;
      this.handleIceOrConnectionChange(link);
    };

    pc.onconnectionstatechange = () => {
      if (this.destroyed) return;
      this.handleIceOrConnectionChange(link);
    };

    // STUN-first -> automatic TURN relay contingency when real TURN is configured
    if (
      this.localRole === 'viewer' &&
      !this.isPublishing &&
      this.bootstrap.hasTurn &&
      !relayFallbackAttempted &&
      iceTransportPolicy === 'all'
    ) {
      link.relayFallbackTimer = setTimeout(() => {
        link.relayFallbackTimer = null;
        if (this.destroyed || this.peers.get(remotePeerId) !== link) return;
        // Never tear down a peer that already established media once via a stale initial timer
        if (link.hasConnectedOnce) return;
        const st = link.pc.iceConnectionState;
        if (st !== 'connected' && st !== 'completed') {
          void this.escalatePeerToRelay(link);
        }
      }, this.relayFallbackDelayMs);
    }

    // Guard initial connection establishment timeout for viewers
    if (this.localRole === 'viewer' && !this.isPublishing) {
      link.connectTimeoutTimer = setTimeout(() => {
        link.connectTimeoutTimer = null;
        if (this.destroyed || this.peers.get(remotePeerId) !== link) return;
        if (link.hasConnectedOnce) return;
        const state = link.pc.iceConnectionState;
        if (state !== 'connected' && state !== 'completed') {
          this.setSessionState('failed');
          this.callbacks.onError?.(this.buildPeerFailureMessage(link));
        }
      }, this.connectTimeoutMs);
    }

    this.peers.set(remotePeerId, link);
    this.notifyPeerCount();
    return link;
  }

  private clearLinkTimers(link: PeerLink): void {
    if (link.iceRestartTimer !== null) {
      clearTimeout(link.iceRestartTimer);
      link.iceRestartTimer = null;
    }
    if (link.disconnectedHysteresisTimer !== null) {
      clearTimeout(link.disconnectedHysteresisTimer);
      link.disconnectedHysteresisTimer = null;
    }
    if (link.connectTimeoutTimer !== null) {
      clearTimeout(link.connectTimeoutTimer);
      link.connectTimeoutTimer = null;
    }
    if (link.relayFallbackTimer !== null) {
      clearTimeout(link.relayFallbackTimer);
      link.relayFallbackTimer = null;
    }
  }

  private disposePeerConnection(link: PeerLink): void {
    this.clearLinkTimers(link);
    try {
      link.pc.onicecandidate = null;
      link.pc.onnegotiationneeded = null;
      link.pc.ontrack = null;
      link.pc.oniceconnectionstatechange = null;
      link.pc.onconnectionstatechange = null;
      link.pc.close();
    } catch {
      // ignore
    }
  }

  /**
   * Escalates a peer link cleanly from STUN-first (`iceTransportPolicy: 'all'`)
   * to forced TURN relay (`iceTransportPolicy: 'relay'`) without triggering
   * a false "host left" UI state. Only used when real TURN credentials exist.
   */
  private async escalatePeerToRelay(link: PeerLink): Promise<void> {
    if (
      this.destroyed ||
      !this.bootstrap.hasTurn ||
      link.relayFallbackAttempted ||
      this.peers.get(link.remotePeerId) !== link
    ) {
      return;
    }

    const { remotePeerId, remoteRole } = link;
    const prevCandidateType = link.lastCandidateType;
    const prevIceState = link.pc.iceConnectionState;
    this.callbacks.onRouteTransition?.({
      remotePeerId,
      fromTransport: prevCandidateType === 'relay' ? 'turn' : 'p2p',
      toTransport: 'turn',
      fromCandidateType: prevCandidateType === 'unknown' ? null : prevCandidateType,
      toCandidateType: 'relay',
      iceState: prevIceState,
      usingRelayFallback: true,
      reason: 'escalate-to-turn-relay',
    });
    this.disposePeerConnection(link);
    this.peers.delete(remotePeerId);

    if (this.localRole === 'viewer' && this.getConnectedPeerCount() === 0) {
      this.setSessionState('reconnecting');
    }

    const nextLink = this.createPeerLink(remotePeerId, remoteRole, 'relay', true);

    if (this.isPublishing) {
      nextLink.suppressNegotiationNeeded = true;
      try {
        await this.syncLocalTracksToPeer(nextLink);
        await this.applyEncodingParametersToPeer(nextLink);
        await this.negotiatePeer(nextLink, true);
      } finally {
        nextLink.suppressNegotiationNeeded = false;
      }
    } else {
      await this.announceHello(remotePeerId, true);
    }
  }

  private buildPeerFailureMessage(link: PeerLink): string {
    return classifyP2PConnectionFailure({
      iceState: link.pc.iceConnectionState,
      signalingState: link.pc.signalingState,
      hasTurn: this.bootstrap.hasTurn,
      hasTurnTls443: this.bootstrap.hasTurnTls443,
      hadRelayCandidate: link.hadRelayCandidate,
      offerSent: link.offerSent,
      offerReceived: link.offerReceived,
      answerSent: link.answerSent,
      answerReceived: link.answerReceived,
      localCandidates: { ...link.localCandidates },
      remoteCandidates: { ...link.remoteCandidates },
      signalingProvider: this.signalingProvider,
      usingRelayFallback: link.iceTransportPolicy === 'relay',
    });
  }

  private handleIceOrConnectionChange(link: PeerLink): void {
    if (this.peers.get(link.remotePeerId) !== link) return;
    const iceState = link.pc.iceConnectionState;
    const connState = link.pc.connectionState;

    if (
      iceState === 'connected' ||
      iceState === 'completed' ||
      connState === 'connected'
    ) {
      link.hasConnectedOnce = true;
      link.iceRestartAttempts = 0;
      this.clearLinkTimers(link);
      this.setSessionState('connected');
      this.notifyPeerCount();
      void this.applyEncodingParametersToAllPeers();
      return;
    }

    if (iceState === 'disconnected' || connState === 'disconnected') {
      // Hysteresis: avoid flashing 'reconnecting' on sub-second ICE flickers for active peers
      if (this.localRole === 'viewer' && this.getConnectedPeerCount() === 0) {
        if (!link.hasConnectedOnce) {
          this.setSessionState('reconnecting');
        } else if (link.disconnectedHysteresisTimer === null) {
          link.disconnectedHysteresisTimer = setTimeout(() => {
            link.disconnectedHysteresisTimer = null;
            if (
              !this.destroyed &&
              this.peers.get(link.remotePeerId) === link &&
              this.getConnectedPeerCount() === 0 &&
              (link.pc.iceConnectionState === 'disconnected' ||
                link.pc.connectionState === 'disconnected')
            ) {
              this.setSessionState('reconnecting');
            }
          }, ICE_DISCONNECTED_UI_HYSTERESIS_MS);
        }
      }
      if (link.iceRestartTimer === null) {
        const isPolite = this.isPolitePeer(link.remotePeerId, link.remoteRole);
        const delayMs = isPolite
          ? ICE_DISCONNECTED_GRACE_MS + 1_200
          : ICE_DISCONNECTED_GRACE_MS;
        link.iceRestartTimer = setTimeout(() => {
          link.iceRestartTimer = null;
          if (
            !this.destroyed &&
            this.peers.get(link.remotePeerId) === link &&
            (link.pc.iceConnectionState === 'disconnected' ||
              link.pc.iceConnectionState === 'failed')
          ) {
            if (!isPolite) {
              void this.tryIceRestart(link);
            } else if (link.iceRestartAttempts < MAX_ICE_RESTART_ATTEMPTS) {
              link.iceRestartAttempts += 1;
              void this.announceHello(link.remotePeerId, true);
            }
          }
        }, delayMs);
      }
      this.notifyPeerCount();
      return;
    }

    if (iceState === 'failed' || connState === 'failed') {
      // Initial connection never succeeded -> escalate STUN-first directly to TURN relay
      if (
        !link.hasConnectedOnce &&
        this.bootstrap.hasTurn &&
        !link.relayFallbackAttempted &&
        link.iceTransportPolicy !== 'relay'
      ) {
        void this.escalatePeerToRelay(link);
        return;
      }

      // Already-connected peer: prefer NON-DESTRUCTIVE in-place ICE restart FIRST
      // before tearing down the RTCPeerConnection to escalate to TURN relay.
      if (!this.isPolitePeer(link.remotePeerId, link.remoteRole)) {
        void this.tryIceRestart(link);
      } else if (link.iceRestartAttempts >= MAX_ICE_RESTART_ATTEMPTS) {
        if (
          this.bootstrap.hasTurn &&
          !link.relayFallbackAttempted &&
          link.iceTransportPolicy !== 'relay'
        ) {
          void this.escalatePeerToRelay(link);
        } else {
          this.reportPeerFailure(link);
        }
      } else {
        link.iceRestartAttempts += 1;
        if (this.localRole === 'viewer' && this.getConnectedPeerCount() === 0) {
          this.setSessionState('reconnecting');
        }
        // Ask publisher for an explicit in-place ICE restart offer on the existing PeerConnection
        void this.announceHello(link.remotePeerId, true);
      }
      this.notifyPeerCount();
      return;
    }

    if (iceState === 'closed' || connState === 'closed') {
      this.closePeerLink(link.remotePeerId);
    }
  }

  private async tryIceRestart(link: PeerLink): Promise<void> {
    if (this.destroyed || this.peers.get(link.remotePeerId) !== link) return;
    if (link.iceRestartAttempts >= MAX_ICE_RESTART_ATTEMPTS) {
      if (
        this.bootstrap.hasTurn &&
        !link.relayFallbackAttempted &&
        link.iceTransportPolicy !== 'relay'
      ) {
        await this.escalatePeerToRelay(link);
        return;
      }
      this.reportPeerFailure(link);
      return;
    }
    link.iceRestartAttempts += 1;
    const activeTransport: 'p2p' | 'turn' =
      link.iceTransportPolicy === 'relay' || link.lastCandidateType === 'relay'
        ? 'turn'
        : 'p2p';
    this.callbacks.onRouteTransition?.({
      remotePeerId: link.remotePeerId,
      fromTransport: activeTransport,
      toTransport: activeTransport,
      fromCandidateType:
        link.lastCandidateType === 'unknown' ? null : link.lastCandidateType,
      toCandidateType: null,
      iceState: link.pc.iceConnectionState,
      usingRelayFallback: link.iceTransportPolicy === 'relay',
      reason: `ice-restart-attempt-${link.iceRestartAttempts}`,
    });
    await this.negotiatePeer(link, true);
  }

  private reportPeerFailure(link: PeerLink): void {
    const msg = this.buildPeerFailureMessage(link);
    if (this.localRole === 'viewer' && this.getConnectedPeerCount() === 0) {
      this.setSessionState('failed');
      this.callbacks.onError?.(msg);
    } else if (this.localRole === 'host') {
      // Remove only the failed viewer link so other viewers keep watching uninterrupted
      this.closePeerLink(link.remotePeerId);
    }
  }

  private async syncLocalTracksToPeer(link: PeerLink): Promise<boolean> {
    let needsNegotiation = false;
    const stream = this.localMediaStream;

    // Video sender (never add duplicate video track)
    if (this.localVideoTrack) {
      if (link.videoSender) {
        if (link.videoSender.track !== this.localVideoTrack) {
          await link.videoSender.replaceTrack(this.localVideoTrack);
        }
      } else {
        link.videoSender = stream
          ? link.pc.addTrack(this.localVideoTrack, stream)
          : link.pc.addTrack(this.localVideoTrack);
        const effectiveTargetCodec: SupportedVideoCodec | null =
          this.encoding.preferredCodec ??
          (this.encoding.hardwareCaps?.encodeHardwareSupported ? 'h264' : null);
        if (effectiveTargetCodec) {
          const nvencPolicy = buildTargetedNvencStreamPolicy({
            gpu: this.encoding.hardwareCaps?.gpu ?? null,
            quality: this.encoding.quality,
            fps: this.encoding.fps,
            transport: 'p2p',
          });
          applyTransceiverCodecPreferences({
            pc: link.pc,
            targetCodec: effectiveTargetCodec,
            caps: this.encoding.hardwareCaps ?? null,
            direction: 'send',
            sender: link.videoSender,
            preferBaselineH264ForNvenc: nvencPolicy.preferBaselineH264ForNvenc,
          });
        }
        needsNegotiation = true;
      }
    } else if (link.videoSender) {
      try {
        link.pc.removeTrack(link.videoSender);
      } catch {
        // ignore
      }
      link.videoSender = null;
      needsNegotiation = true;
    }

    // Audio sender (never add duplicate audio track)
    if (this.localAudioTrack) {
      if (link.audioSender) {
        if (link.audioSender.track !== this.localAudioTrack) {
          await link.audioSender.replaceTrack(this.localAudioTrack);
        }
      } else {
        link.audioSender = stream
          ? link.pc.addTrack(this.localAudioTrack, stream)
          : link.pc.addTrack(this.localAudioTrack);
        needsNegotiation = true;
      }
    } else if (link.audioSender) {
      try {
        link.pc.removeTrack(link.audioSender);
      } catch {
        // ignore
      }
      link.audioSender = null;
      needsNegotiation = true;
    }

    return needsNegotiation;
  }

  private desktopAudioBitrateKbps: DesktopAudioBitrateKbps =
    loadDesktopAudioBitrateKbps();

  async applyDesktopAudioBitrate(
    kbps: DesktopAudioBitrateKbps,
  ): Promise<void> {
    this.desktopAudioBitrateKbps = sanitizeDesktopAudioBitrateKbps(kbps);
    if (!isDesktopWindowsAudioEnhancedRuntime()) return;
    for (const link of this.peers.values()) {
      if (link.audioSender) {
        await applyDesktopAudioBitrateToP2PSender(
          link.audioSender,
          this.desktopAudioBitrateKbps,
        );
      }
    }
  }

  private async applyEncodingParametersToPeer(link: PeerLink): Promise<void> {
    if (isDesktopWindowsAudioEnhancedRuntime() && link.audioSender) {
      await applyDesktopAudioBitrateToP2PSender(
        link.audioSender,
        this.desktopAudioBitrateKbps,
      );
    }
    if (!this.localVideoTrack) return;
    const sender = link.videoSender;
    if (!sender || typeof sender.getParameters !== 'function') return;
    const viewerCount = Math.max(1, this.peers.size);
    const basePeerBitrate = computePerPeerBitrateBps(this.encoding, viewerCount);
    const adaptiveScale =
      this.encoding.manualBitrateMbps != null
        ? 1
        : typeof this.encoding.adaptiveBitrateScale === 'number' &&
            Number.isFinite(this.encoding.adaptiveBitrateScale)
          ? Math.max(0.65, Math.min(1.25, this.encoding.adaptiveBitrateScale))
          : 1;
    const maxBitrate = Math.max(600_000, Math.round(basePeerBitrate * adaptiveScale));
    const scaleDownBy = computeScaleResolutionDownBy(this.encoding);
    const maxFramerate = this.encoding.fps;

    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = maxBitrate;
      params.encodings[0].maxFramerate = maxFramerate;
      params.encodings[0].scaleResolutionDownBy = scaleDownBy;
      const lastPeerDiag = this.lastTelemetry;
      const p2pGpu = this.encoding.hardwareCaps?.gpu ?? null;
      const p2pImplLower = (lastPeerDiag?.encoderImplementation ?? '').toLowerCase();
      const p2pHwConfirmed = Boolean(
        lastPeerDiag?.powerEfficientEncoder === true ||
          p2pImplLower.includes('nvenc') ||
          p2pImplLower.includes('mediafoundation') ||
          p2pImplLower.includes('amf') ||
          p2pImplLower.includes('qsv') ||
          p2pImplLower.includes('videotoolbox') ||
          p2pImplLower.includes('externalencoder'),
      );
      const p2pNvencConfirmed = Boolean(
        p2pGpu?.vendor === 'NVIDIA' && !p2pGpu.isSoftwareRenderer && p2pHwConfirmed,
      );
      const p2pNetworkConstrained =
        lastPeerDiag?.qualityLimitationReason === 'bandwidth';
      const nvencPolicy = buildTargetedNvencStreamPolicy({
        gpu: p2pGpu,
        quality: this.encoding.quality,
        fps: this.encoding.fps,
        transport: 'p2p',
        liveTelemetry: lastPeerDiag
          ? {
              encoderImplementation: lastPeerDiag.encoderImplementation,
              encoderMode: p2pHwConfirmed ? 'hardware' : 'unknown',
              encodeFps: lastPeerDiag.encodeFps,
              captureFps: lastPeerDiag.mediaSourceFps,
              encodeTimeMs: lastPeerDiag.encodeTimeMs,
              qualityLimitationReason: lastPeerDiag.qualityLimitationReason,
              framesDropped: lastPeerDiag.framesDropped,
              nvencConfirmed: p2pNvencConfirmed,
              networkBandwidthConstrained: p2pNetworkConstrained,
            }
          : null,
      });
      const resolvedDegradation = resolveBroadcastDegradationPreference(
        this.encoding.quality,
        this.encoding.fps,
        {
          preserveResolutionAt60Fps: nvencPolicy.preserveResolutionAt60Fps,
          networkConstrained: p2pNetworkConstrained,
          singleLayerConfirmedHardware: p2pHwConfirmed && !p2pNetworkConstrained,
        },
      );
      params.degradationPreference = resolvedDegradation;
      if (isDesktopWindowsAudioEnhancedRuntime()) {
        const desktopHints = buildDesktopLowLatencySenderEncoding({
          maxBitrate,
          maxFramerate,
          scaleResolutionDownBy: scaleDownBy,
          degradationPreference: resolvedDegradation,
          enableSingleLayerScalability: true,
        });
        const enc0 = params.encodings[0] as RTCRtpEncodingParameters & {
          networkPriority?: 'very-low' | 'low' | 'medium' | 'high';
          scalabilityMode?: string;
        };
        enc0.priority = desktopHints.priority;
        enc0.networkPriority = desktopHints.networkPriority;
        if (desktopHints.scalabilityMode) {
          enc0.scalabilityMode = desktopHints.scalabilityMode;
        }
        try {
          await sender.setParameters(params);
          return;
        } catch {
          // Safe fallback if browser/codec rejects scalabilityMode or priority hints
          delete enc0.scalabilityMode;
          delete enc0.networkPriority;
          await sender.setParameters(params);
          return;
        }
      }
      await sender.setParameters(params);
    } catch {
      // Ignore browser-specific setParameters rejections
    }
  }

  private async applyEncodingParametersToAllPeers(): Promise<void> {
    if (!this.localVideoTrack) return;
    for (const link of this.peers.values()) {
      await this.applyEncodingParametersToPeer(link);
    }
  }

  private async negotiatePeer(link: PeerLink, iceRestart: boolean): Promise<void> {
    if (this.destroyed || !this.transport) return;
    if (this.peers.get(link.remotePeerId) !== link) return;
    if (link.makingOffer) return;
    if (!this.isPublishing && !iceRestart) return;

    try {
      link.makingOffer = true;
      const offer = await link.pc.createOffer(
        iceRestart ? { iceRestart: true } : undefined,
      );
      if (this.destroyed || this.peers.get(link.remotePeerId) !== link) return;
      if (link.pc.signalingState !== 'stable' && !iceRestart) {
        return;
      }
      let tunedOffer: RTCSessionDescriptionInit = offer;
      if (isDesktopWindowsAudioEnhancedRuntime() && offer.sdp) {
        const audioTunedSdp = tuneOpusSdpForDesktopAudio(offer.sdp, {
          targetBitrateKbps: this.desktopAudioBitrateKbps,
          stereo: true,
        });
        const targetVideoBps = computePerPeerBitrateBps(
          this.encoding,
          Math.max(1, this.peers.size),
        );
        const videoAndAudioSdp = tuneVideoSdpForDesktopLowLatency(audioTunedSdp, {
          targetBitrateBps: targetVideoBps,
          fps: this.encoding.fps,
          quality: this.encoding.quality,
          manualBitrateMbps: this.encoding.manualBitrateMbps,
          enabled: true,
        });
        tunedOffer = {
          type: offer.type,
          sdp: videoAndAudioSdp,
        };
      }
      await link.pc.setLocalDescription(tunedOffer);
      if (!link.pc.localDescription) return;

      link.offerSent = true;
      link.lastOfferSentAt = Date.now();

      await this.transport.send({
        kind: 'offer',
        roomName: this.roomName,
        channelId: this.bootstrap.channelId,
        fromPeerId: this.localPeerId,
        fromRole: this.localRole,
        fromPublishing: this.isPublishing,
        toPeerId: link.remotePeerId,
        sdp: {
          type: link.pc.localDescription.type,
          sdp: link.pc.localDescription.sdp,
        },
        signalingToken: this.bootstrap.signalingToken,
        sentAt: Date.now(),
      });
    } catch {
      // Glare or closed peer connection handled cleanly by Perfect Negotiation
    } finally {
      link.makingOffer = false;
    }
  }

  private async flushPendingIceCandidates(link: PeerLink): Promise<void> {
    const queued = link.pendingIceCandidates.splice(0);
    for (const cand of queued) {
      try {
        await link.pc.addIceCandidate(cand);
      } catch {
        // Ignore stale candidate
      }
    }
  }

  private async handleSignal(env: P2PSignalEnvelope): Promise<void> {
    if (this.destroyed) return;
    if (env.roomName !== this.roomName || env.channelId !== this.bootstrap.channelId) {
      return;
    }
    if (env.fromPeerId === this.localPeerId) return;

    if (env.kind === 'room-revoked') {
      const reason =
        env.reason ||
        'Seu acesso a esta transmissão foi encerrado porque a amizade foi removida.';
      this.callbacks.onAccessRevoked?.(reason);
      void this.disconnect(false);
      return;
    }

    if (env.kind === 'room-ended') {
      this.callbacks.onRoomEnded?.();
      return;
    }

    if (env.kind === 'peer-bye') {
      if (env.revoked) {
        this.blockedPeerIds.add(env.fromPeerId);
      }
      this.closePeerLink(env.fromPeerId);
      return;
    }

    if (this.blockedPeerIds.has(env.fromPeerId)) {
      return;
    }

    if (env.kind === 'peer-hello') {
      if (!this.shouldConnectToRemote(env)) {
        return;
      }
      const existed = this.peers.has(env.fromPeerId);
      const link = this.getOrCreatePeerLink(env.fromPeerId, env.fromRole);

      if (this.isPublishing) {
        const iceState = link.pc.iceConnectionState;
        const connState = link.pc.connectionState;
        const isHealthy =
          iceState === 'connected' ||
          iceState === 'completed' ||
          connState === 'connected';
        const hasCompletedSdp = Boolean(
          link.pc.localDescription && link.pc.remoteDescription,
        );
        const withinOfferCooldown =
          link.lastOfferSentAt > 0 &&
          Date.now() - link.lastOfferSentAt < HELLO_RENEGOTIATE_COOLDOWN_MS;
        const isNegotiatingOrChecking =
          link.makingOffer ||
          ((iceState === 'checking' || iceState === 'new') &&
            (hasCompletedSdp || link.pc.signalingState === 'have-local-offer') &&
            withinOfferCooldown);

        // Suppress redundant peer-hello renegotiation storms while connected or ICE checking
        if (existed && !env.forceRestart && (isHealthy || isNegotiatingOrChecking)) {
          return;
        }

        link.suppressNegotiationNeeded = true;
        try {
          await this.syncLocalTracksToPeer(link);
          await this.applyEncodingParametersToPeer(link);
          // Publisher proactively offers when a viewer or new peer says hello
          const shouldInitiate =
            Boolean(env.forceRestart) ||
            !this.isPolitePeer(env.fromPeerId, env.fromRole) ||
            !env.fromPublishing;
          if (shouldInitiate) {
            const shouldRestartIce =
              Boolean(env.forceRestart) ||
              (existed &&
                (iceState === 'failed' || iceState === 'disconnected'));
            await this.negotiatePeer(link, shouldRestartIce);
          }
        } finally {
          link.suppressNegotiationNeeded = false;
        }
      } else if (!existed) {
        // Viewer responds once to publisher's hello so publisher sends an offer
        await this.announceHello(env.fromPeerId);
      }
      return;
    }

    if (env.kind === 'offer' && env.sdp) {
      const link = this.getOrCreatePeerLink(env.fromPeerId, env.fromRole);
      const polite = this.isPolitePeer(env.fromPeerId, env.fromRole);

      const readyForOffer =
        !link.makingOffer &&
        (link.pc.signalingState === 'stable' || link.isSettingRemoteAnswerPending);
      const offerCollision = !readyForOffer;
      link.ignoreOffer = !polite && offerCollision;
      if (link.ignoreOffer) {
        return;
      }

      link.offerReceived = true;
      link.suppressNegotiationNeeded = true;
      try {
        if (offerCollision && link.pc.signalingState === 'have-local-offer') {
          await link.pc.setLocalDescription({ type: 'rollback' });
        }
        await link.pc.setRemoteDescription(env.sdp);
        await this.flushPendingIceCandidates(link);

        // If this peer is ALSO publishing (multi-broadcaster room), attach local tracks before answering
        if (this.isPublishing) {
          await this.syncLocalTracksToPeer(link);
          await this.applyEncodingParametersToPeer(link);
        }

        // On Desktop Windows viewer answers, safely prefer hardware-decodable codecs without
        // forcing incompatible codecs (applyTransceiverCodecPreferences keeps all remaining codecs).
        if (isDesktopWindowsAudioEnhancedRuntime() && !this.isPublishing) {
          applyTransceiverCodecPreferences({
            pc: link.pc,
            targetCodec: this.encoding.preferredCodec ?? 'h264',
            caps: this.encoding.hardwareCaps ?? null,
            direction: 'receive',
          });
        }

        const answer = await link.pc.createAnswer();
        let tunedAnswer: RTCSessionDescriptionInit = answer;
        if (isDesktopWindowsAudioEnhancedRuntime() && answer.sdp) {
          const audioTunedSdp = tuneOpusSdpForDesktopAudio(answer.sdp, {
            targetBitrateKbps: this.desktopAudioBitrateKbps,
            stereo: true,
          });
          const targetVideoBps = computePerPeerBitrateBps(
            this.encoding,
            Math.max(1, this.peers.size),
          );
          const videoAndAudioSdp = tuneVideoSdpForDesktopLowLatency(audioTunedSdp, {
            targetBitrateBps: targetVideoBps,
            fps: this.encoding.fps,
            quality: this.encoding.quality,
            manualBitrateMbps: this.encoding.manualBitrateMbps,
            enabled: true,
          });
          tunedAnswer = {
            type: answer.type,
            sdp: videoAndAudioSdp,
          };
        }
        await link.pc.setLocalDescription(tunedAnswer);
        if (link.pc.localDescription && this.transport) {
          link.answerSent = true;
          await this.transport.send({
            kind: 'answer',
            roomName: this.roomName,
            channelId: this.bootstrap.channelId,
            fromPeerId: this.localPeerId,
            fromRole: this.localRole,
            fromPublishing: this.isPublishing,
            toPeerId: env.fromPeerId,
            sdp: {
              type: link.pc.localDescription.type,
              sdp: link.pc.localDescription.sdp,
            },
            signalingToken: this.bootstrap.signalingToken,
            sentAt: Date.now(),
          });
        }
      } catch {
        // Ignore transient rollback race; next hello/restart will converge
      } finally {
        link.suppressNegotiationNeeded = false;
      }
      return;
    }

    if (env.kind === 'answer' && env.sdp) {
      const link = this.peers.get(env.fromPeerId);
      if (!link) return;
      if (link.pc.signalingState !== 'have-local-offer') return;
      try {
        link.isSettingRemoteAnswerPending = true;
        await link.pc.setRemoteDescription(env.sdp);
        link.answerReceived = true;
        await this.flushPendingIceCandidates(link);
      } catch {
        // Ignore duplicate/stale answer
      } finally {
        link.isSettingRemoteAnswerPending = false;
      }
      return;
    }

    if (env.kind === 'ice-candidate' && env.candidate) {
      const link = this.getOrCreatePeerLink(env.fromPeerId, env.fromRole);
      if (link.ignoreOffer) return;
      const candKind = parseIceCandidateType(env.candidate.candidate);
      if (candKind) {
        link.remoteCandidates[candKind] += 1;
        if (candKind === 'relay') {
          link.hadRelayCandidate = true;
        }
      }
      if (link.pc.remoteDescription && link.pc.remoteDescription.type) {
        try {
          await link.pc.addIceCandidate(env.candidate);
        } catch {
          // Ignore invalid candidate
        }
      } else {
        // Buffer early ICE candidates until setRemoteDescription completes
        link.pendingIceCandidates.push(env.candidate);
        if (link.pendingIceCandidates.length > 120) {
          link.pendingIceCandidates.shift();
        }
      }
    }
  }

  private closePeerLink(remotePeerId: string): void {
    const link = this.peers.get(remotePeerId);
    if (!link) return;
    this.peers.delete(remotePeerId);
    this.disposePeerConnection(link);
    this.callbacks.onRemotePeerLeft?.(remotePeerId);
    this.notifyPeerCount();
  }

  /**
   * Collects live WebRTC bitrate, FPS, packet loss, jitter, RTT, codec, ICE
   * candidate type, and candidate counter telemetry across all active P2P connections.
   */
  async collectTelemetry(): Promise<P2PSessionTelemetry> {
    const peerSnapshots: P2PPeerTelemetry[] = [];
    let totalOutboundBps = 0;
    let outboundCount = 0;
    let totalOutboundFps = 0;
    let outboundFpsCount = 0;
    let firstMediaSourceW: number | null = null;
    let firstMediaSourceH: number | null = null;
    let firstMediaSourceFps: number | null = null;
    let firstEncodeFps: number | null = null;
    let firstSentFps: number | null = null;
    let firstFramesEncoded: number | null = null;
    let firstFramesSent: number | null = null;
    let firstFramesDropped: number | null = null;
    let firstFramesDroppedDelta: number | null = null;
    let firstQualityLimitationDurations: QualityLimitationDurations | null = null;
    let firstQualityLimitationDurationsDelta: QualityLimitationDurations | null = null;
    let firstInboundBps: number | null = null;
    let firstInboundFps: number | null = null;
    let firstInboundReceivedFps: number | null = null;
    let firstInboundDecodedFps: number | null = null;
    let firstInboundDropped: number | null = null;
    let firstInboundW: number | null = null;
    let firstInboundH: number | null = null;
    let firstOutboundW: number | null = null;
    let firstOutboundH: number | null = null;
    let firstEncoderImpl: string | null = null;
    let firstPowerEfficientEncoder: boolean | null = null;
    let worstEncodeTimeMs: number | null = null;
    let firstQualityLimitation: string | null = null;
    let minAvailableOutgoingBps: number | null = null;
    let firstQpDelta: number | null = null;
    let firstFramesEncodedDelta: number | null = null;
    let worstPacketSendDelayMs: number | null = null;
    let firstKeyFramesEncoded: number | null = null;
    let worstDecodeTimeMs: number | null = null;
    let worstJitterBufferMs: number | null = null;
    let worstRttMs: number | null = null;
    let worstLoss: number | null = null;
    let worstJitterMs: number | null = null;
    let firstCodec: string | null = null;
    let dominantCandidateType: P2PIceCandidateType = 'unknown';
    let usingRelayFallback = false;
    let primaryIceState: RTCIceConnectionState | 'none' = 'none';
    let primarySignalingState: RTCSignalingState | 'none' = 'none';
    const aggregateLocalCandidates = createEmptyCandidateCounters();
    const aggregateRemoteCandidates = createEmptyCandidateCounters();

    for (const link of this.peers.values()) {
      let candidateType: P2PIceCandidateType = 'unknown';
      let rttMs: number | null = null;
      let outboundVideoBitrateBps: number | null = null;
      let outboundVideoFps: number | null = null;
      let reportedOutboundFps: number | null = null;
      let mediaSourceWidth: number | null = null;
      let mediaSourceHeight: number | null = null;
      let mediaSourceFps: number | null = null;
      let encodeFps: number | null = null;
      let sentFps: number | null = null;
      let framesEncoded: number | null = null;
      let framesSent: number | null = null;
      let framesDropped: number | null = null;
      let framesDroppedDelta: number | null = null;
      let outboundWidth: number | null = null;
      let outboundHeight: number | null = null;
      let encoderImplementation: string | null = null;
      let powerEfficientEncoder: boolean | null = null;
      let encodeTimeMs: number | null = null;
      let qualityLimitationReason: string | null = null;
      let qualityLimitationDurations: QualityLimitationDurations | null = null;
      let qualityLimitationDurationsDelta: QualityLimitationDurations | null = null;
      let availableOutgoingBitrateBps: number | null = null;
      let qpDelta: number | null = null;
      let framesEncodedDelta: number | null = null;
      let packetSendDelayMs: number | null = null;
      let keyFramesEncoded: number | null = null;
      let decodeTimeMs: number | null = null;
      let jitterBufferMs: number | null = null;
      let inboundVideoBitrateBps: number | null = null;
      let inboundVideoFps: number | null = null;
      let inboundFramesReceivedFps: number | null = null;
      let inboundFramesDecodedFps: number | null = null;
      let inboundFramesDropped: number | null = null;
      let inboundWidth: number | null = null;
      let inboundHeight: number | null = null;
      let decoderImplementation: string | null = null;
      let powerEfficientDecoder: boolean | null = null;
      let packetLossRate: number | null = null;
      let jitterMs: number | null = null;
      let codec: string | null = null;

      if (link.iceTransportPolicy === 'relay') {
        usingRelayFallback = true;
      }
      if (primaryIceState === 'none') {
        primaryIceState = link.pc.iceConnectionState;
        primarySignalingState = link.pc.signalingState;
      }
      aggregateLocalCandidates.host += link.localCandidates.host;
      aggregateLocalCandidates.srflx += link.localCandidates.srflx;
      aggregateLocalCandidates.prflx += link.localCandidates.prflx;
      aggregateLocalCandidates.relay += link.localCandidates.relay;
      aggregateRemoteCandidates.host += link.remoteCandidates.host;
      aggregateRemoteCandidates.srflx += link.remoteCandidates.srflx;
      aggregateRemoteCandidates.prflx += link.remoteCandidates.prflx;
      aggregateRemoteCandidates.relay += link.remoteCandidates.relay;

      try {
        const stats = await link.pc.getStats();
        const codecs = new Map<string, string>();
        const localCandidates = new Map<string, string>();
        const mediaSources = new Map<
          string,
          { width: number | null; height: number | null; fps: number | null }
        >();
        let preferredMediaSourceId: string | null = null;
        let bytesSent = 0;
        let bytesReceived = 0;
        let packetsLost = 0;
        let packetsTotal = 0;
        let packetsSent = 0;
        let totalEncodeTime: number | null = null;
        let totalPacketSendDelay: number | null = null;
        let qpSum: number | null = null;
        let inboundFramesReceived: number | null = null;
        let inboundFramesDecoded: number | null = null;
        let inboundTotalDecodeTime: number | null = null;
        let inboundJitterBufferDelay: number | null = null;
        let inboundJitterBufferEmittedCount: number | null = null;
        let nowTs = Date.now();

        stats.forEach((report) => {
          const r = report as Record<string, unknown>;
          if (r.type === 'codec' && typeof r.id === 'string' && typeof r.mimeType === 'string') {
            codecs.set(r.id, r.mimeType.replace(/^(video|audio)\//i, ''));
          } else if (
            r.type === 'local-candidate' &&
            typeof r.id === 'string' &&
            typeof r.candidateType === 'string'
          ) {
            localCandidates.set(r.id, r.candidateType);
          } else if (r.type === 'media-source' && r.kind === 'video') {
            const w =
              typeof r.width === 'number' && Number.isFinite(r.width) && r.width > 0
                ? Math.round(r.width)
                : null;
            const h =
              typeof r.height === 'number' && Number.isFinite(r.height) && r.height > 0
                ? Math.round(r.height)
                : null;
            const fps =
              typeof r.framesPerSecond === 'number' &&
              Number.isFinite(r.framesPerSecond) &&
              r.framesPerSecond >= 0
                ? Math.round(r.framesPerSecond)
                : null;
            if (typeof r.id === 'string') {
              mediaSources.set(r.id, { width: w, height: h, fps });
            }
            if (mediaSourceWidth === null && w !== null) mediaSourceWidth = w;
            if (mediaSourceHeight === null && h !== null) mediaSourceHeight = h;
            if (mediaSourceFps === null && fps !== null) mediaSourceFps = fps;
          }
        });

        stats.forEach((report) => {
          const r = report as Record<string, unknown>;
          if (r.type === 'candidate-pair' && (r.nominated === true || r.state === 'succeeded')) {
            if (typeof r.currentRoundTripTime === 'number' && Number.isFinite(r.currentRoundTripTime)) {
              rttMs = Math.round(r.currentRoundTripTime * 1000);
            }
            if (
              typeof r.availableOutgoingBitrate === 'number' &&
              Number.isFinite(r.availableOutgoingBitrate) &&
              r.availableOutgoingBitrate >= 0
            ) {
              availableOutgoingBitrateBps = Math.round(r.availableOutgoingBitrate);
            }
            if (typeof r.localCandidateId === 'string') {
              const ct = localCandidates.get(r.localCandidateId);
              if (ct === 'host' || ct === 'srflx' || ct === 'prflx' || ct === 'relay') {
                candidateType = ct;
              }
            }
          } else if (r.type === 'outbound-rtp' && r.kind === 'video') {
            if (typeof r.bytesSent === 'number') bytesSent += r.bytesSent;
            if (typeof r.timestamp === 'number') nowTs = r.timestamp;
            if (typeof r.mediaSourceId === 'string') {
              preferredMediaSourceId = r.mediaSourceId;
            }
            if (typeof r.framesPerSecond === 'number' && Number.isFinite(r.framesPerSecond)) {
              reportedOutboundFps = Math.round(r.framesPerSecond);
              outboundVideoFps = reportedOutboundFps;
            }
            if (typeof r.frameWidth === 'number' && r.frameWidth > 0) {
              outboundWidth = Math.round(r.frameWidth);
            }
            if (typeof r.frameHeight === 'number' && r.frameHeight > 0) {
              outboundHeight = Math.round(r.frameHeight);
            }
            if (typeof r.framesEncoded === 'number' && Number.isFinite(r.framesEncoded)) {
              framesEncoded = r.framesEncoded;
            }
            if (typeof r.framesSent === 'number' && Number.isFinite(r.framesSent)) {
              framesSent = r.framesSent;
            }
            if (typeof r.framesDropped === 'number' && Number.isFinite(r.framesDropped)) {
              framesDropped = r.framesDropped;
            }
            if (typeof r.totalEncodeTime === 'number' && r.totalEncodeTime >= 0) {
              totalEncodeTime = r.totalEncodeTime;
            }
            if (typeof r.totalPacketSendDelay === 'number' && r.totalPacketSendDelay >= 0) {
              totalPacketSendDelay = r.totalPacketSendDelay;
            }
            if (typeof r.packetsSent === 'number' && r.packetsSent >= 0) {
              packetsSent += r.packetsSent;
            }
            if (typeof r.keyFramesEncoded === 'number' && Number.isFinite(r.keyFramesEncoded)) {
              keyFramesEncoded = r.keyFramesEncoded;
            }
            if (typeof r.qpSum === 'number' && r.qpSum >= 0) {
              qpSum = r.qpSum;
            }
            if (typeof r.encoderImplementation === 'string' && r.encoderImplementation.trim()) {
              encoderImplementation = r.encoderImplementation.trim();
            }
            if (typeof r.powerEfficientEncoder === 'boolean') {
              powerEfficientEncoder = r.powerEfficientEncoder;
            }
            if (
              typeof r.qualityLimitationReason === 'string' &&
              r.qualityLimitationReason.trim().length > 0
            ) {
              qualityLimitationReason = r.qualityLimitationReason;
            }
            const parsedDurations = parseQualityLimitationDurations(
              r.qualityLimitationDurations,
            );
            if (parsedDurations) {
              qualityLimitationDurations = parsedDurations;
            }
            if (typeof r.codecId === 'string' && codecs.has(r.codecId)) {
              codec = codecs.get(r.codecId) ?? null;
            }
          } else if (r.type === 'inbound-rtp' && r.kind === 'video') {
            if (typeof r.bytesReceived === 'number') bytesReceived += r.bytesReceived;
            if (typeof r.timestamp === 'number') nowTs = r.timestamp;
            if (typeof r.framesPerSecond === 'number' && Number.isFinite(r.framesPerSecond)) {
              inboundVideoFps = Math.round(r.framesPerSecond);
            }
            if (typeof r.framesReceived === 'number' && Number.isFinite(r.framesReceived)) {
              inboundFramesReceived = r.framesReceived;
            }
            if (typeof r.framesDecoded === 'number' && Number.isFinite(r.framesDecoded)) {
              inboundFramesDecoded = r.framesDecoded;
            }
            if (typeof r.framesDropped === 'number' && Number.isFinite(r.framesDropped)) {
              inboundFramesDropped = r.framesDropped;
            }
            if (typeof r.totalDecodeTime === 'number' && r.totalDecodeTime >= 0) {
              inboundTotalDecodeTime = r.totalDecodeTime;
            }
            if (typeof r.jitterBufferDelay === 'number' && r.jitterBufferDelay >= 0) {
              inboundJitterBufferDelay = r.jitterBufferDelay;
            }
            if (
              typeof r.jitterBufferEmittedCount === 'number' &&
              r.jitterBufferEmittedCount >= 0
            ) {
              inboundJitterBufferEmittedCount = r.jitterBufferEmittedCount;
            }
            if (typeof r.frameWidth === 'number' && r.frameWidth > 0) {
              inboundWidth = Math.round(r.frameWidth);
            }
            if (typeof r.frameHeight === 'number' && r.frameHeight > 0) {
              inboundHeight = Math.round(r.frameHeight);
            }
            if (typeof r.decoderImplementation === 'string' && r.decoderImplementation.trim()) {
              decoderImplementation = r.decoderImplementation.trim();
            }
            if (typeof r.powerEfficientDecoder === 'boolean') {
              powerEfficientDecoder = r.powerEfficientDecoder;
            }
            if (typeof r.packetsLost === 'number') packetsLost += Math.max(0, r.packetsLost);
            if (typeof r.packetsReceived === 'number') packetsTotal += r.packetsReceived;
            if (typeof r.jitter === 'number' && Number.isFinite(r.jitter)) {
              jitterMs = Number((r.jitter * 1000).toFixed(1));
            }
            if (typeof r.codecId === 'string' && codecs.has(r.codecId)) {
              codec = codecs.get(r.codecId) ?? null;
            }
          } else if (r.type === 'remote-inbound-rtp' && r.kind === 'video') {
            if (typeof r.roundTripTime === 'number' && rttMs === null) {
              rttMs = Math.round(r.roundTripTime * 1000);
            }
            if (typeof r.fractionLost === 'number' && Number.isFinite(r.fractionLost)) {
              packetLossRate = Number(r.fractionLost.toFixed(4));
            }
            if (typeof r.jitter === 'number' && jitterMs === null) {
              jitterMs = Number((r.jitter * 1000).toFixed(1));
            }
          }
        });

        if (preferredMediaSourceId && mediaSources.has(preferredMediaSourceId)) {
          const ms = mediaSources.get(preferredMediaSourceId)!;
          if (ms.width !== null) mediaSourceWidth = ms.width;
          if (ms.height !== null) mediaSourceHeight = ms.height;
          if (ms.fps !== null) mediaSourceFps = ms.fps;
        }

        if (link.statsPrev && nowTs > link.statsPrev.timestamp) {
          const dtSec = (nowTs - link.statsPrev.timestamp) / 1000;
          if (dtSec > 0.05) {
            if (bytesSent >= link.statsPrev.bytesSent && bytesSent > 0) {
              outboundVideoBitrateBps = Math.round(
                ((bytesSent - link.statsPrev.bytesSent) * 8) / dtSec,
              );
            }
            if (bytesReceived >= link.statsPrev.bytesReceived && bytesReceived > 0) {
              inboundVideoBitrateBps = Math.round(
                ((bytesReceived - link.statsPrev.bytesReceived) * 8) / dtSec,
              );
            }
            if (
              framesEncoded !== null &&
              link.statsPrev.framesEncoded !== null &&
              framesEncoded >= link.statsPrev.framesEncoded
            ) {
              const dEnc = framesEncoded - link.statsPrev.framesEncoded;
              framesEncodedDelta = dEnc;
              encodeFps = Math.round(dEnc / dtSec);
              if (outboundVideoFps === null && dEnc > 0) {
                outboundVideoFps = encodeFps;
              }
              if (
                dEnc > 0 &&
                totalEncodeTime !== null &&
                link.statsPrev.totalEncodeTime !== null &&
                totalEncodeTime >= link.statsPrev.totalEncodeTime
              ) {
                encodeTimeMs = Number(
                  (((totalEncodeTime - link.statsPrev.totalEncodeTime) / dEnc) * 1000).toFixed(1),
                );
              }
              if (
                dEnc > 0 &&
                qpSum !== null &&
                link.statsPrev.qpSum !== null &&
                qpSum >= link.statsPrev.qpSum
              ) {
                qpDelta = qpSum - link.statsPrev.qpSum;
              }
            }
            if (
              framesSent !== null &&
              link.statsPrev.framesSent !== null &&
              framesSent >= link.statsPrev.framesSent
            ) {
              const dSent = framesSent - link.statsPrev.framesSent;
              sentFps = Math.round(dSent / dtSec);
            }
            if (
              framesDropped !== null &&
              link.statsPrev.framesDropped !== null &&
              framesDropped >= link.statsPrev.framesDropped
            ) {
              framesDroppedDelta = framesDropped - link.statsPrev.framesDropped;
            }
            qualityLimitationDurationsDelta = diffQualityLimitationDurations(
              qualityLimitationDurations,
              link.statsPrev.qualityLimitationDurations,
            );
            if (
              inboundFramesReceived !== null &&
              link.statsPrev.inboundFramesReceived !== null &&
              inboundFramesReceived >= link.statsPrev.inboundFramesReceived
            ) {
              inboundFramesReceivedFps = Math.round(
                (inboundFramesReceived - link.statsPrev.inboundFramesReceived) / dtSec,
              );
            }
            if (
              totalPacketSendDelay !== null &&
              link.statsPrev.totalPacketSendDelay !== null &&
              totalPacketSendDelay >= link.statsPrev.totalPacketSendDelay
            ) {
              const dPktsSent = Math.max(0, packetsSent - link.statsPrev.packetsSent);
              if (dPktsSent > 0) {
                packetSendDelayMs = Number(
                  (((totalPacketSendDelay - link.statsPrev.totalPacketSendDelay) / dPktsSent) * 1000).toFixed(1),
                );
              }
            }
            if (
              inboundFramesDecoded !== null &&
              link.statsPrev.inboundFramesDecoded !== null &&
              inboundFramesDecoded >= link.statsPrev.inboundFramesDecoded
            ) {
              const dDecoded = inboundFramesDecoded - link.statsPrev.inboundFramesDecoded;
              inboundFramesDecodedFps = Math.round(dDecoded / dtSec);
              if (
                dDecoded > 0 &&
                inboundTotalDecodeTime !== null &&
                link.statsPrev.inboundTotalDecodeTime !== null &&
                inboundTotalDecodeTime >= link.statsPrev.inboundTotalDecodeTime
              ) {
                decodeTimeMs = Number(
                  (((inboundTotalDecodeTime - link.statsPrev.inboundTotalDecodeTime) / dDecoded) * 1000).toFixed(1),
                );
              }
            }
            if (
              inboundJitterBufferDelay !== null &&
              link.statsPrev.inboundJitterBufferDelay !== null &&
              inboundJitterBufferEmittedCount !== null &&
              link.statsPrev.inboundJitterBufferEmittedCount !== null
            ) {
              const dJbDelay = Math.max(0, inboundJitterBufferDelay - link.statsPrev.inboundJitterBufferDelay);
              const dJbEmit = Math.max(
                0,
                inboundJitterBufferEmittedCount - link.statsPrev.inboundJitterBufferEmittedCount,
              );
              if (dJbEmit > 0) {
                jitterBufferMs = Number(((dJbDelay / dJbEmit) * 1000).toFixed(1));
              }
            }
            const dLost = Math.max(0, packetsLost - link.statsPrev.packetsLost);
            const dRecv = Math.max(0, packetsTotal - link.statsPrev.packetsTotal);
            if (packetLossRate === null && dLost + dRecv > 0) {
              packetLossRate = Number((dLost / (dLost + dRecv)).toFixed(4));
            }
          }
        }
        link.statsPrev = {
          timestamp: nowTs,
          bytesSent,
          bytesReceived,
          packetsLost,
          packetsTotal,
          packetsSent,
          framesEncoded,
          framesSent,
          framesDropped,
          totalEncodeTime,
          totalPacketSendDelay,
          qpSum,
          qualityLimitationDurations,
          inboundFramesReceived,
          inboundFramesDecoded,
          inboundTotalDecodeTime,
          inboundJitterBufferDelay,
          inboundJitterBufferEmittedCount,
        };
      } catch {
        // Ignore transient getStats errors
      }

      // If WebRTC did not supply a framesSent counter delta, fall back ONLY to
      // explicitly reported outbound-rtp.framesPerSecond (RTP send rate) —
      // NEVER duplicate encodeFps into sentFps or vice versa.
      if (sentFps === null && reportedOutboundFps !== null && framesSent === null) {
        sentFps = reportedOutboundFps;
      }

      if (outboundVideoBitrateBps !== null) {
        totalOutboundBps += outboundVideoBitrateBps;
        outboundCount += 1;
      }
      if (outboundVideoFps !== null) {
        totalOutboundFps += outboundVideoFps;
        outboundFpsCount += 1;
      }
      if (firstMediaSourceW === null && mediaSourceWidth !== null) {
        firstMediaSourceW = mediaSourceWidth;
      }
      if (firstMediaSourceH === null && mediaSourceHeight !== null) {
        firstMediaSourceH = mediaSourceHeight;
      }
      if (firstMediaSourceFps === null && mediaSourceFps !== null) {
        firstMediaSourceFps = mediaSourceFps;
      }
      if (firstEncodeFps === null && encodeFps !== null) {
        firstEncodeFps = encodeFps;
      }
      if (firstSentFps === null && sentFps !== null) {
        firstSentFps = sentFps;
      }
      if (firstFramesEncoded === null && framesEncoded !== null) {
        firstFramesEncoded = framesEncoded;
      }
      if (firstFramesSent === null && framesSent !== null) {
        firstFramesSent = framesSent;
      }
      if (firstFramesDropped === null && framesDropped !== null) {
        firstFramesDropped = framesDropped;
      }
      if (firstFramesDroppedDelta === null && framesDroppedDelta !== null) {
        firstFramesDroppedDelta = framesDroppedDelta;
      }
      if (
        firstQualityLimitationDurations === null &&
        qualityLimitationDurations !== null
      ) {
        firstQualityLimitationDurations = qualityLimitationDurations;
      }
      if (
        firstQualityLimitationDurationsDelta === null &&
        qualityLimitationDurationsDelta !== null
      ) {
        firstQualityLimitationDurationsDelta = qualityLimitationDurationsDelta;
      }
      if (firstOutboundW === null && outboundWidth !== null) {
        firstOutboundW = outboundWidth;
      }
      if (firstOutboundH === null && outboundHeight !== null) {
        firstOutboundH = outboundHeight;
      }
      if (firstEncoderImpl === null && encoderImplementation !== null) {
        firstEncoderImpl = encoderImplementation;
      }
      if (firstPowerEfficientEncoder === null && powerEfficientEncoder !== null) {
        firstPowerEfficientEncoder = powerEfficientEncoder;
      }
      if (encodeTimeMs !== null) {
        worstEncodeTimeMs =
          worstEncodeTimeMs === null ? encodeTimeMs : Math.max(worstEncodeTimeMs, encodeTimeMs);
      }
      if (firstQualityLimitation === null && qualityLimitationReason !== null) {
        firstQualityLimitation = qualityLimitationReason;
      }
      if (availableOutgoingBitrateBps !== null) {
        minAvailableOutgoingBps =
          minAvailableOutgoingBps === null
            ? availableOutgoingBitrateBps
            : Math.min(minAvailableOutgoingBps, availableOutgoingBitrateBps);
      }
      if (firstQpDelta === null && qpDelta !== null) {
        firstQpDelta = qpDelta;
      }
      if (firstFramesEncodedDelta === null && framesEncodedDelta !== null) {
        firstFramesEncodedDelta = framesEncodedDelta;
      }
      if (packetSendDelayMs !== null) {
        worstPacketSendDelayMs =
          worstPacketSendDelayMs === null
            ? packetSendDelayMs
            : Math.max(worstPacketSendDelayMs, packetSendDelayMs);
      }
      if (firstKeyFramesEncoded === null && keyFramesEncoded !== null) {
        firstKeyFramesEncoded = keyFramesEncoded;
      }
      if (decodeTimeMs !== null) {
        worstDecodeTimeMs =
          worstDecodeTimeMs === null ? decodeTimeMs : Math.max(worstDecodeTimeMs, decodeTimeMs);
      }
      if (jitterBufferMs !== null) {
        worstJitterBufferMs =
          worstJitterBufferMs === null
            ? jitterBufferMs
            : Math.max(worstJitterBufferMs, jitterBufferMs);
      }
      if (firstInboundBps === null && inboundVideoBitrateBps !== null) {
        firstInboundBps = inboundVideoBitrateBps;
      }
      if (firstInboundFps === null && inboundVideoFps !== null) {
        firstInboundFps = inboundVideoFps;
      }
      if (firstInboundReceivedFps === null && inboundFramesReceivedFps !== null) {
        firstInboundReceivedFps = inboundFramesReceivedFps;
      }
      if (firstInboundDecodedFps === null && inboundFramesDecodedFps !== null) {
        firstInboundDecodedFps = inboundFramesDecodedFps;
      }
      if (firstInboundDropped === null && inboundFramesDropped !== null) {
        firstInboundDropped = inboundFramesDropped;
      }
      if (firstInboundW === null && inboundWidth !== null) {
        firstInboundW = inboundWidth;
      }
      if (firstInboundH === null && inboundHeight !== null) {
        firstInboundH = inboundHeight;
      }
      if (rttMs !== null) {
        worstRttMs = worstRttMs === null ? rttMs : Math.max(worstRttMs, rttMs);
      }
      if (packetLossRate !== null) {
        worstLoss = worstLoss === null ? packetLossRate : Math.max(worstLoss, packetLossRate);
      }
      if (jitterMs !== null) {
        worstJitterMs =
          worstJitterMs === null ? jitterMs : Math.max(worstJitterMs, jitterMs);
      }
      if (!firstCodec && codec) {
        firstCodec = codec;
      }
      const resolvedCandidateType = candidateType as P2PIceCandidateType;
      if (
        resolvedCandidateType !== 'unknown' &&
        resolvedCandidateType !== link.lastCandidateType
      ) {
        const prevCand = link.lastCandidateType;
        const fromTransport: 'p2p' | 'turn' | 'none' =
          prevCand === 'unknown' ? 'none' : prevCand === 'relay' ? 'turn' : 'p2p';
        const toTransport: 'p2p' | 'turn' =
          resolvedCandidateType === 'relay' ? 'turn' : 'p2p';
        link.lastCandidateType = resolvedCandidateType;
        this.callbacks.onRouteTransition?.({
          remotePeerId: link.remotePeerId,
          fromTransport,
          toTransport,
          fromCandidateType: prevCand === 'unknown' ? null : prevCand,
          toCandidateType: resolvedCandidateType,
          iceState: link.pc.iceConnectionState,
          usingRelayFallback: link.iceTransportPolicy === 'relay',
          reason: 'ice-candidate-pair-selected',
        });
      }
      if (dominantCandidateType === 'unknown' && resolvedCandidateType !== 'unknown') {
        dominantCandidateType = resolvedCandidateType;
      } else if (resolvedCandidateType === 'relay') {
        dominantCandidateType = 'relay';
      }

      peerSnapshots.push({
        remotePeerId: link.remotePeerId,
        connectionState: link.pc.connectionState,
        iceConnectionState: link.pc.iceConnectionState,
        signalingState: link.pc.signalingState,
        iceTransportPolicy: link.iceTransportPolicy,
        candidateType: resolvedCandidateType,
        localCandidates: { ...link.localCandidates },
        remoteCandidates: { ...link.remoteCandidates },
        rttMs,
        outboundVideoBitrateBps,
        outboundVideoFps,
        mediaSourceWidth,
        mediaSourceHeight,
        mediaSourceFps,
        encodeFps,
        sentFps,
        framesEncoded,
        framesSent,
        framesDropped,
        framesDroppedDelta,
        outboundWidth,
        outboundHeight,
        encoderImplementation,
        powerEfficientEncoder,
        encodeTimeMs,
        qualityLimitationReason,
        qualityLimitationDurations,
        qualityLimitationDurationsDelta,
        availableOutgoingBitrateBps,
        qpDelta,
        framesEncodedDelta,
        packetSendDelayMs,
        keyFramesEncoded,
        decodeTimeMs,
        jitterBufferMs,
        inboundVideoBitrateBps,
        inboundVideoFps,
        inboundFramesReceivedFps,
        inboundFramesDecodedFps,
        inboundFramesDropped,
        inboundWidth,
        inboundHeight,
        decoderImplementation,
        powerEfficientDecoder,
        packetLossRate,
        jitterMs,
        codec,
      });
    }

    const snapshot: P2PSessionTelemetry = {
      transport: 'p2p',
      signalingProvider: this.signalingProvider,
      hasTurn: this.bootstrap.hasTurn,
      hasTurnTls443: this.bootstrap.hasTurnTls443,
      turnSource: this.bootstrap.turnSource,
      usingRelayFallback,
      iceState: primaryIceState,
      signalingState: primarySignalingState,
      localCandidates: aggregateLocalCandidates,
      remoteCandidates: aggregateRemoteCandidates,
      connectedPeers: this.getConnectedPeerCount(),
      totalPeers: this.peers.size,
      dominantCandidateType,
      aggregateOutboundBitrateBps: outboundCount > 0 ? totalOutboundBps : null,
      avgOutboundFps:
        outboundFpsCount > 0 ? Math.round(totalOutboundFps / outboundFpsCount) : null,
      mediaSourceWidth: firstMediaSourceW,
      mediaSourceHeight: firstMediaSourceH,
      mediaSourceFps: firstMediaSourceFps,
      encodeFps: firstEncodeFps,
      sentFps: firstSentFps,
      framesEncoded: firstFramesEncoded,
      framesSent: firstFramesSent,
      framesDropped: firstFramesDropped,
      framesDroppedDelta: firstFramesDroppedDelta,
      outboundWidth: firstOutboundW,
      outboundHeight: firstOutboundH,
      encoderImplementation: firstEncoderImpl,
      powerEfficientEncoder: firstPowerEfficientEncoder,
      encodeTimeMs: worstEncodeTimeMs,
      qualityLimitationReason: firstQualityLimitation,
      qualityLimitationDurations: firstQualityLimitationDurations,
      qualityLimitationDurationsDelta: firstQualityLimitationDurationsDelta,
      availableOutgoingBitrateBps: minAvailableOutgoingBps,
      qpDelta: firstQpDelta,
      framesEncodedDelta: firstFramesEncodedDelta,
      packetSendDelayMs: worstPacketSendDelayMs,
      keyFramesEncoded: firstKeyFramesEncoded,
      decodeTimeMs: worstDecodeTimeMs,
      jitterBufferMs: worstJitterBufferMs,
      inboundBitrateBps: firstInboundBps,
      inboundFps: firstInboundFps,
      inboundFramesReceivedFps: firstInboundReceivedFps,
      inboundFramesDecodedFps: firstInboundDecodedFps,
      inboundFramesDropped: firstInboundDropped,
      inboundWidth: firstInboundW,
      inboundHeight: firstInboundH,
      rttMs: worstRttMs,
      packetLossRate: worstLoss,
      jitterMs: worstJitterMs,
      codec: firstCodec,
      peers: peerSnapshots,
    };
    this.lastTelemetry = snapshot;
    return snapshot;
  }

  async disconnect(notifyRoomEnded = false): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;

    this.clearViewerDiscoveryTimers();

    if (this.transport) {
      try {
        await this.transport.send({
          kind: notifyRoomEnded ? 'room-ended' : 'peer-bye',
          roomName: this.roomName,
          channelId: this.bootstrap.channelId,
          fromPeerId: this.localPeerId,
          fromRole: this.localRole,
          signalingToken: this.bootstrap.signalingToken,
          sentAt: Date.now(),
        });
      } catch {
        // Ignore teardown send errors
      }
    }

    for (const peerId of Array.from(this.peers.keys())) {
      this.closePeerLink(peerId);
    }

    if (this.unsubStatus) {
      this.unsubStatus();
      this.unsubStatus = null;
    }

    if (this.unsubTransport) {
      this.unsubTransport();
      this.unsubTransport = null;
    }

    if (this.transport) {
      await this.transport.disconnect().catch(() => undefined);
      this.transport = null;
    }

    this.localVideoTrack = null;
    this.localAudioTrack = null;
    this.localMediaStream = null;
    this.setSessionState('disconnected');
  }
}
