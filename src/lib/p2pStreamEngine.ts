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
  computeDesktopVideoSdpBitrateBounds,
  tuneVideoSdpForDesktopLowLatency,
} from './desktopVideoPipeline';
import { normalizeNativeIceCandidateForBrowser } from './nativeEngineWebCompat';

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

export type P2PDtlsState =
  | 'new'
  | 'connecting'
  | 'connected'
  | 'closed'
  | 'failed'
  | 'unknown';

export type P2PClientPlatform =
  | 'desktop-windows'
  | 'web-desktop'
  | 'web-mobile'
  | 'unknown';

export interface P2PSelectedCandidatePairSummary {
  id: string | null;
  state: string | null;
  localCandidateType: P2PIceCandidateType;
  remoteCandidateType: P2PIceCandidateType;
  protocol: string | null;
}

export interface P2PReconnectHistoryEntry {
  ts: number;
  attempt: number;
  reason: string;
  outcome: 'scheduled' | 'restarting' | 'escalated-turn' | 'recovered' | 'failed';
}

export interface P2PStructuredDiagnosticSnapshot {
  sessionId: string;
  roomName: string;
  broadcasterPeerId: string | null;
  viewerPeerId: string | null;
  localPlatform: P2PClientPlatform;
  remotePlatform: P2PClientPlatform;
  signalingConnected: boolean;
  signalingState: RTCSignalingState | 'none';
  iceConnectionState: RTCIceConnectionState | 'none';
  dtlsState: P2PDtlsState;
  selectedCandidatePair: P2PSelectedCandidatePairSummary | null;
  routeType: P2PIceCandidateType;
  tracksReceivedCount: number;
  videoTracksReceived: number;
  audioTracksReceived: number;
  framesReceived: number | null;
  framesDecoded: number | null;
  framesPresented: number | null;
  lastDisconnectReason: string | null;
  reconnectHistory: P2PReconnectHistoryEntry[];
}

export interface P2PPeerTelemetry {
  remotePeerId: string;
  remotePlatform?: P2PClientPlatform;
  connectionState: RTCPeerConnectionState;
  iceConnectionState: RTCIceConnectionState;
  dtlsState?: P2PDtlsState;
  signalingState?: RTCSignalingState;
  iceTransportPolicy?: RTCIceTransportPolicy;
  candidateType: P2PIceCandidateType;
  selectedCandidatePair?: P2PSelectedCandidatePairSummary | null;
  localCandidates?: P2PCandidateCounters;
  remoteCandidates?: P2PCandidateCounters;
  videoTracksReceived?: number;
  audioTracksReceived?: number;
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
  inboundFramesReceivedTotal?: number | null;
  inboundFramesDecodedTotal?: number | null;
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
  totalEncodeTimeSec?: number | null;
  hugeFramesSent?: number | null;
  nackCount?: number | null;
  pliCount?: number | null;
  appliedDegradationPreference?: RTCDegradationPreference | null;
  decodeTimeMs?: number | null;
  jitterBufferMs?: number | null;
  decoderImplementation?: string | null;
  powerEfficientDecoder?: boolean | null;
}

export interface P2PSessionTelemetry {
  transport: 'p2p';
  sessionId?: string;
  localPlatform?: P2PClientPlatform;
  remotePlatform?: P2PClientPlatform;
  signalingProvider: P2PSignalingTransport['provider'];
  hasTurn: boolean;
  hasTurnTls443?: boolean;
  turnSource?: 'none' | 'static' | 'hmac' | 'rest';
  usingRelayFallback?: boolean;
  iceState?: RTCIceConnectionState | 'none';
  dtlsState?: P2PDtlsState;
  signalingState?: RTCSignalingState | 'none';
  selectedCandidatePair?: P2PSelectedCandidatePairSummary | null;
  tracksReceivedCount?: number;
  videoTracksReceived?: number;
  audioTracksReceived?: number;
  localCandidates?: P2PCandidateCounters;
  remoteCandidates?: P2PCandidateCounters;
  connectedPeers: number;
  totalPeers: number;
  dominantCandidateType: P2PIceCandidateType;
  aggregateOutboundBitrateBps: number | null;
  perPeerOutboundBitrateBps?: number | null;
  appliedSenderMaxBitrateBps?: number | null;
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
  totalEncodeTimeSec?: number | null;
  hugeFramesSent?: number | null;
  nackCount?: number | null;
  pliCount?: number | null;
  appliedDegradationPreference?: RTCDegradationPreference | null;
  decodeTimeMs?: number | null;
  jitterBufferMs?: number | null;
  inboundBitrateBps: number | null;
  inboundFps: number | null;
  inboundFramesReceivedFps?: number | null;
  inboundFramesDecodedFps?: number | null;
  inboundFramesReceivedTotal?: number | null;
  inboundFramesDecodedTotal?: number | null;
  inboundFramesDropped?: number | null;
  inboundWidth: number | null;
  inboundHeight: number | null;
  rttMs: number | null;
  packetLossRate: number | null;
  jitterMs: number | null;
  codec: string | null;
  signalingConnected?: boolean;
  signalingReconnectCount?: number;
  connectionPathLabel?: 'P2P Direto' | 'TURN Relay' | 'Desconhecido';
  cumulativePacketsLost?: number | null;
  cumulativePacketsReceived?: number | null;
  cumulativePacketLossRate?: number | null;
  freezeCount?: number | null;
  totalFreezesDurationSec?: number | null;
  recoveryAttempts?: number;
  lastRecoveryDurationMs?: number | null;
  lastDisconnectReason?: string | null;
  reconnectHistory?: P2PReconnectHistoryEntry[];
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
  maxManualBitrateMbps?: number;
  manualResolutionLock?: boolean;
  nativeWidth?: number | null;
  nativeHeight?: number | null;
  preferredCodec?: SupportedVideoCodec | null;
  hardwareCaps?: HardwareCapabilitiesReport | null;
  adaptiveBitrateScale?: number;
  adaptivePerformanceScaleStep?: 0 | 1 | 2;
  adaptiveMaxFpsCap?: number | null;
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
  remotePlatform: P2PClientPlatform;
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
  offerAwaitRetryTimer: ReturnType<typeof setTimeout> | null;
  offerAwaitRetryCount: number;
  pendingIceCandidates: RTCIceCandidateInit[];
  iceRestartAttempts: number;
  iceRestartTimer: ReturnType<typeof setTimeout> | null;
  disconnectedHysteresisTimer: ReturnType<typeof setTimeout> | null;
  connectTimeoutTimer: ReturnType<typeof setTimeout> | null;
  recoveryWatchdogTimer: ReturnType<typeof setTimeout> | null;
  hasConnectedOnce: boolean;
  hadRelayCandidate: boolean;
  lastCandidateType: P2PIceCandidateType;
  lastDtlsState: P2PDtlsState;
  lastSelectedCandidatePair: P2PSelectedCandidatePairSummary | null;
  lastAppliedDegradationPreference?: RTCDegradationPreference | null;
  negotiatedSdpMaxBitrateKbps: number | null;
  statsPrev: PeerStatsPrev | null;
}

const MAX_ICE_RESTART_ATTEMPTS = 3;
const MAX_RECONNECT_HISTORY_ENTRIES = 12;
const OFFER_AWAIT_RETRY_DELAY_MS = 2800;
const MAX_OFFER_AWAIT_RETRIES = 2;
const ICE_DISCONNECTED_GRACE_MS = 3500;
const ICE_DISCONNECTED_UI_HYSTERESIS_MS = 1200;
const POST_CONNECT_RECOVERY_WATCHDOG_MS = 8_500;
const INITIAL_CONNECT_TIMEOUT_MS = 20_000;
const INITIAL_SIGNALING_TIMEOUT_MS = 12_000;
const DEFAULT_RELAY_FALLBACK_DELAY_MS = 7_500;
const HELLO_RENEGOTIATE_COOLDOWN_MS = 6_500;

export function detectLocalP2PPlatform(): P2PClientPlatform {
  if (typeof window === 'undefined') return 'unknown';
  const win = window as unknown as { blackStreamDesktop?: unknown };
  if (win.blackStreamDesktop) {
    return 'desktop-windows';
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (/android|iphone|ipad|ipod|mobile/i.test(ua)) {
    return 'web-mobile';
  }
  return 'web-desktop';
}

export function sanitizeP2PDiagnosticText(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/(p2pToken|token|credential|password|secret|apikey|api_key)=([^&\s]+)/gi, '$1=[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_JWT]')
    .replace(/turns?:(?:\/\/)?[^@\s]+@/gi, 'turn:[REDACTED]@')
    .slice(0, 220);
}

function normalizeDtlsState(raw: unknown): P2PDtlsState {
  if (
    raw === 'new' ||
    raw === 'connecting' ||
    raw === 'connected' ||
    raw === 'closed' ||
    raw === 'failed'
  ) {
    return raw;
  }
  return 'unknown';
}

function createEmptyCandidateCounters(): P2PCandidateCounters {
  return { host: 0, srflx: 0, prflx: 0, relay: 0 };
}

export function extractSdpOriginSessionId(sdp?: string | null): string | null {
  if (!sdp || typeof sdp !== 'string') return null;
  const match = /^o=\S+\s+(\S+)\s+\S+/m.exec(sdp);
  return match ? match[1] : null;
}

export function extractSdpPrimaryFingerprint(sdp?: string | null): string | null {
  if (!sdp || typeof sdp !== 'string') return null;
  const match = /^a=fingerprint:(\S+\s+[0-9a-f:]+)/im.exec(sdp);
  return match ? match[1].trim().toLowerCase() : null;
}

/**
 * Returns true when an incoming remote SDP offer comes from a freshly created
 * PeerConnection (e.g. Desktop 1.0.6 libdatachannel recreating rtc::PeerConnection
 * on forceRestart/reconnection with a new o= session-id or DTLS fingerprint),
 * which violates JSEP in-place renegotiation if applied to an existing RTCPeerConnection.
 */
export function doesRemoteOfferRequirePeerReset(
  previousRemoteSdp?: string | null,
  nextOfferSdp?: string | null,
): boolean {
  if (!previousRemoteSdp || !nextOfferSdp) return false;
  const prevOrigin = extractSdpOriginSessionId(previousRemoteSdp);
  const nextOrigin = extractSdpOriginSessionId(nextOfferSdp);
  if (prevOrigin && nextOrigin && prevOrigin !== nextOrigin) {
    return true;
  }
  const prevFp = extractSdpPrimaryFingerprint(previousRemoteSdp);
  const nextFp = extractSdpPrimaryFingerprint(nextOfferSdp);
  if (prevFp && nextFp && prevFp !== nextFp) {
    return true;
  }
  return false;
}

/**
 * Ensures Web/Mobile browser SDP answers preserve stereo 48 kHz Opus reception
 * whenever the remote offer (e.g. Desktop 1.0.6 libdatachannel Opus 1.5.2) advertises
 * stereo=1 or sprop-stereo=1, preventing Chromium/WebKit from defaulting to mono decode.
 */
export function ensureStereoOpusInAnswerSdp(
  answerSdp: string,
  remoteOfferSdp?: string | null,
): string {
  if (!answerSdp || typeof answerSdp !== 'string') return answerSdp;

  // Only enforce stereo on Web answers when the remote offer signals stereo Opus
  if (remoteOfferSdp && typeof remoteOfferSdp === 'string') {
    const offerHasStereoOpus =
      /a=rtpmap:\d+\s+opus\/48000\/2/i.test(remoteOfferSdp) &&
      /\b(?:sprop-)?stereo=1\b/i.test(remoteOfferSdp);
    if (!offerHasStereoOpus) {
      return answerSdp;
    }
  }

  const eol = answerSdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = answerSdp.split(/\r?\n/);

  const opusPayloadTypes: string[] = [];
  for (const line of lines) {
    const match = /^a=rtpmap:(\d+)\s+opus\/48000\/2\b/i.exec(line.trim());
    if (match && !opusPayloadTypes.includes(match[1])) {
      opusPayloadTypes.push(match[1]);
    }
  }
  if (opusPayloadTypes.length === 0) return answerSdp;

  const ensureFmtpParams = (existingParams: string): string => {
    const parts = existingParams
      .split(';')
      .map((p) => p.trim())
      .filter(Boolean);
    const kv = new Map<string, string>();
    const order: string[] = [];
    for (const part of parts) {
      const eq = part.indexOf('=');
      if (eq > 0) {
        const key = part.slice(0, eq).trim().toLowerCase();
        const val = part.slice(eq + 1).trim();
        if (!kv.has(key)) order.push(key);
        kv.set(key, val);
      } else {
        const key = part.toLowerCase();
        if (!kv.has(key)) order.push(key);
        kv.set(key, '');
      }
    }
    const desired: Array<[string, string]> = [
      ['stereo', '1'],
      ['sprop-stereo', '1'],
      ['useinbandfec', '1'],
      ['maxplaybackrate', '48000'],
    ];
    for (const [k, v] of desired) {
      if (!kv.has(k)) {
        order.push(k);
        kv.set(k, v);
      } else if (k === 'stereo' || k === 'sprop-stereo' || k === 'useinbandfec') {
        kv.set(k, v);
      }
    }
    return order
      .map((k) => {
        const val = kv.get(k);
        return val ? `${k}=${val}` : k;
      })
      .join(';');
  };

  for (const pt of opusPayloadTypes) {
    const fmtpPrefix = `a=fmtp:${pt} `;
    const fmtpIdx = lines.findIndex((l) => l.startsWith(fmtpPrefix));
    if (fmtpIdx >= 0) {
      const rest = lines[fmtpIdx].slice(fmtpPrefix.length).trim();
      lines[fmtpIdx] = `${fmtpPrefix}${ensureFmtpParams(rest)}`;
    } else {
      const rtpmapIdx = lines.findIndex((l) =>
        new RegExp(`^a=rtpmap:${pt}\\s+opus\\/48000\\/2\\b`, 'i').test(l.trim()),
      );
      if (rtpmapIdx >= 0) {
        lines.splice(rtpmapIdx + 1, 0, `${fmtpPrefix}${ensureFmtpParams('')}`);
      }
    }
  }

  return lines.join(eol);
}

export function resolveInitialReceiverPlayoutSeconds(): number {
  if (isDesktopWindowsAudioEnhancedRuntime()) {
    return 0.024;
  }
  const isMobile =
    typeof navigator !== 'undefined' &&
    /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || '');
  return isMobile ? 0.06 : 0.045;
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
    encoding.maxManualBitrateMbps,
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
  private onlineHandler: (() => void) | null = null;
  private signalingConnected = false;
  private recoveryAttempts = 0;
  private activeRecoveryStartedAt: number | null = null;
  private lastRecoveryDurationMs: number | null = null;
  private lastDisconnectReason: string | null = null;
  private readonly sessionId: string;
  private readonly localPlatform: P2PClientPlatform;
  private reconnectHistory: P2PReconnectHistoryEntry[] = [];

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
    this.sessionId = `p2p-${options.roomName.slice(0, 24)}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    this.localPlatform = detectLocalP2PPlatform();
  }

  private recordReconnectEvent(
    reason: string,
    outcome: P2PReconnectHistoryEntry['outcome'],
    attempt = this.recoveryAttempts,
  ): void {
    this.reconnectHistory.push({
      ts: Date.now(),
      attempt: Math.max(0, Math.round(attempt)),
      reason: sanitizeP2PDiagnosticText(reason) || 'unknown',
      outcome,
    });
    if (this.reconnectHistory.length > MAX_RECONNECT_HISTORY_ENTRIES) {
      this.reconnectHistory.shift();
    }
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
        this.signalingConnected = connected;
        if (!connected) {
          this.wasSignalingDisconnected = true;
          const diag = this.transport?.getDiagnostics?.();
          if (diag?.lastDisconnectReason) {
            this.lastDisconnectReason = diag.lastDisconnectReason;
          } else if (!this.lastDisconnectReason) {
            this.lastDisconnectReason = 'signaling-disconnected';
          }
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
    this.signalingConnected = true;

    if (!this.onlineHandler && typeof window !== 'undefined') {
      this.onlineHandler = () => {
        if (this.destroyed) return;
        for (const link of this.peers.values()) {
          const iceSt = link.pc.iceConnectionState;
          const connSt = link.pc.connectionState;
          if (
            iceSt === 'disconnected' ||
            iceSt === 'failed' ||
            connSt === 'disconnected' ||
            connSt === 'failed'
          ) {
            if (!this.isPolitePeer(link.remotePeerId, link.remoteRole)) {
              void this.tryIceRestart(link);
            } else {
              void this.announceHello(link.remotePeerId, true);
            }
          }
        }
      };
      window.addEventListener('online', this.onlineHandler);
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

  // A muted incoming track can mean that no video packet has arrived.
  // Keep a working audio connection and target only the current publisher.
  async requestDesktopVideoRefresh(track: MediaStreamTrack, reason: 'muted' | 'decode-stall' = 'muted'): Promise<void> {
    if (this.localPlatform !== 'desktop-windows' || this.localRole !== 'viewer' ||
        this.isPublishing || this.destroyed || (reason === 'muted' ? !track.muted : track.muted || !track.enabled) || track.readyState !== 'live') return;
    for (const link of this.peers.values()) {
      if (link.remoteVideoTrack === track && link.pc.connectionState === 'connected') {
        await this.announceHello(link.remotePeerId, false, 'video-refresh');
        return;
      }
    }
  }

  private async announceHello(toPeerId?: string, forceRestart = false, reason?: string): Promise<void> {
    if (!this.transport || this.destroyed) return;
    await this.transport.send({
      kind: 'peer-hello',
      roomName: this.roomName,
      channelId: this.bootstrap.channelId,
      fromPeerId: this.localPeerId,
      fromRole: this.localRole,
      fromPublishing: this.isPublishing,
      fromPlatform: this.localPlatform,
      ...(toPeerId ? { toPeerId } : {}),
      ...(forceRestart ? { forceRestart: true } : {}),
      ...(reason ? { reason } : {}),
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
    const manualChanged =
      (encoding.manualBitrateMbps ?? null) !== (this.encoding.manualBitrateMbps ?? null);
    const tierChanged =
      encoding.quality !== this.encoding.quality || encoding.fps !== this.encoding.fps;
    this.encoding = {
      ...this.encoding,
      ...encoding,
      preferredCodec: encoding.preferredCodec ?? this.encoding.preferredCodec,
      hardwareCaps: encoding.hardwareCaps ?? this.encoding.hardwareCaps,
      adaptiveBitrateScale:
        encoding.manualBitrateMbps != null || manualChanged || tierChanged
          ? 1
          : (encoding.adaptiveBitrateScale ?? this.encoding.adaptiveBitrateScale),
    };
    await this.applyEncodingParametersToAllPeers();

    if (this.isPublishing && !this.destroyed && this.peers.size > 0) {
      const targetVideoBps = computePerPeerBitrateBps(
        this.encoding,
        Math.max(1, this.peers.size),
      );
      const desiredBounds = computeDesktopVideoSdpBitrateBounds({
        targetBitrateBps: targetVideoBps,
        fps: this.encoding.fps,
        quality: this.encoding.quality,
        manualBitrateMbps: this.encoding.manualBitrateMbps,
        maxManualBitrateMbps: this.encoding.maxManualBitrateMbps,
        enabled: true,
      });
      for (const link of this.peers.values()) {
        if (
          link.negotiatedSdpMaxBitrateKbps !== null &&
          desiredBounds.maxKbps > link.negotiatedSdpMaxBitrateKbps + 250 &&
          link.pc.signalingState === 'stable' &&
          !link.makingOffer
        ) {
          await this.negotiatePeer(link, false);
        }
      }
    }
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
    if (this.encoding.manualBitrateMbps != null) {
      if (this.encoding.adaptiveBitrateScale !== 1) {
        this.encoding = { ...this.encoding, adaptiveBitrateScale: 1 };
        await this.applyEncodingParametersToAllPeers();
      }
      return;
    }
    const clamped = Math.max(0.35, Math.min(2.6, Number(scale.toFixed(3))));
    if (this.encoding.adaptiveBitrateScale === clamped) return;
    this.encoding = { ...this.encoding, adaptiveBitrateScale: clamped };
    await this.applyEncodingParametersToAllPeers();
  }

  /**
   * Applies lightweight, reversible CPU/GPU overload protection across P2P viewers
   * (especially important on Site/Web browsers where multi-peer or software encoding
   * can freeze the host PC). Respects explicit Desktop manual resolution lock.
   */
  async applyAdaptivePerformanceGuard(guard: {
    scaleStep: 0 | 1 | 2;
    maxFpsCap: number | null;
  }): Promise<void> {
    const effectiveScaleStep: 0 | 1 | 2 = this.encoding.manualResolutionLock
      ? 0
      : guard.scaleStep;
    const effectiveMaxFpsCap =
      typeof guard.maxFpsCap === 'number' && Number.isFinite(guard.maxFpsCap)
        ? Math.max(15, Math.min(this.encoding.fps, Math.round(guard.maxFpsCap)))
        : null;
    if (
      (this.encoding.adaptivePerformanceScaleStep ?? 0) === effectiveScaleStep &&
      (this.encoding.adaptiveMaxFpsCap ?? null) === effectiveMaxFpsCap
    ) {
      return;
    }
    this.encoding = {
      ...this.encoding,
      adaptivePerformanceScaleStep: effectiveScaleStep,
      adaptiveMaxFpsCap: effectiveMaxFpsCap,
    };
    await this.applyEncodingParametersToAllPeers();
  }

  /**
   * Refreshes STUN/TURN ICE credentials and signaling ticket in-place during long
   * 2h-4h broadcasts without tearing down active RTCPeerConnections or video tracks.
   * For peers actively routed via a TURN relay allocation, performs a gentle in-place
   * ICE restart so new relay credentials take effect before the previous allocation expires,
   * while leaving direct P2P peers completely untouched.
   */
  refreshIceServers(
    nextIceServers: RTCIceServer[],
    nextSignalingToken?: string,
  ): void {
    if (this.destroyed) return;
    if (typeof nextSignalingToken === 'string' && nextSignalingToken.trim()) {
      this.bootstrap.signalingToken = nextSignalingToken.trim();
      this.transport?.updateSignalingToken?.(nextSignalingToken.trim());
    }
    if (Array.isArray(nextIceServers) && nextIceServers.length > 0) {
      this.bootstrap.iceServers = nextIceServers as P2PSignalingBootstrap['iceServers'];
      for (const link of this.peers.values()) {
        try {
          if (typeof link.pc.setConfiguration === 'function') {
            link.pc.setConfiguration({
              iceServers: nextIceServers,
              iceTransportPolicy: link.iceTransportPolicy,
              iceCandidatePoolSize: 4,
              bundlePolicy: 'max-bundle',
              rtcpMuxPolicy: 'require',
            });
          }
        } catch {
          // Ignore browsers that reject mid-session setConfiguration
        }
        // Only migrate peers actively using a TURN relay allocation; direct P2P peers
        // (host/srflx/prflx) need zero disruption.
        if (link.lastCandidateType === 'relay' && !link.makingOffer) {
          const polite = this.isPolitePeer(link.remotePeerId, link.remoteRole);
          if (!polite) {
            void this.tryIceRestart(link);
          } else {
            void this.announceHello(link.remotePeerId, true);
          }
        }
      }
    }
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
      remotePlatform: 'unknown',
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
      offerAwaitRetryTimer: null,
      offerAwaitRetryCount: 0,
      pendingIceCandidates: [],
      iceRestartAttempts: 0,
      iceRestartTimer: null,
      disconnectedHysteresisTimer: null,
      connectTimeoutTimer: null,
      recoveryWatchdogTimer: null,
      hasConnectedOnce: false,
      hadRelayCandidate: false,
      lastCandidateType: 'unknown',
      lastDtlsState: 'new',
      lastSelectedCandidatePair: null,
      negotiatedSdpMaxBitrateKbps: null,
      statsPrev: null,
    };

    pc.onicecandidate = (event) => {
      if (this.destroyed || !event.candidate || !this.transport) return;
      const candStr = (event.candidate.candidate || '').trim();
      // Skip empty end-of-candidates notifications (libdatachannel rejects empty rtc::Candidate)
      if (!candStr) return;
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
              candidate: candStr,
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
      // Balanced initial playout target (~24 ms Desktop Windows, ~45 ms Web Desktop, ~60 ms Mobile)
      // for both video & audio; WatchView then adapts dynamically under jitter/loss.
      if (event.receiver) {
        applyReceiverLowLatencyBuffer(
          event.receiver,
          resolveInitialReceiverPlayoutSeconds(),
        );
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

    // Guard initial connection establishment timeout for viewers AND retry peer-hello
    // if a PeerLink was created from host hello but the SDP offer was dropped in transit.
    if (this.localRole === 'viewer' && !this.isPublishing) {
      const armOfferAwaitRetry = () => {
        if (link.offerAwaitRetryTimer !== null) {
          clearTimeout(link.offerAwaitRetryTimer);
          link.offerAwaitRetryTimer = null;
        }
        if (link.offerAwaitRetryCount >= MAX_OFFER_AWAIT_RETRIES) return;
        link.offerAwaitRetryTimer = setTimeout(() => {
          link.offerAwaitRetryTimer = null;
          if (this.destroyed || this.peers.get(remotePeerId) !== link) return;
          if (link.offerReceived || link.hasConnectedOnce) return;
          if (link.pc.iceConnectionState === 'connected' || link.pc.iceConnectionState === 'completed') {
            return;
          }
          link.offerAwaitRetryCount += 1;
          this.recordReconnectEvent(
            `viewer-offer-await-retry-${link.offerAwaitRetryCount}`,
            'restarting',
            link.offerAwaitRetryCount,
          );
          void this.announceHello(remotePeerId, true);
          armOfferAwaitRetry();
        }, OFFER_AWAIT_RETRY_DELAY_MS);
      };
      armOfferAwaitRetry();

      link.connectTimeoutTimer = setTimeout(() => {
        link.connectTimeoutTimer = null;
        if (this.destroyed || this.peers.get(remotePeerId) !== link) return;
        if (link.hasConnectedOnce) return;
        const state = link.pc.iceConnectionState;
        if (state !== 'connected' && state !== 'completed') {
          this.lastDisconnectReason = link.offerReceived
            ? `ice-connect-timeout:${state}`
            : 'sdp-offer-timeout';
          this.recordReconnectEvent(this.lastDisconnectReason, 'failed');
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
    if (link.offerAwaitRetryTimer !== null) {
      clearTimeout(link.offerAwaitRetryTimer);
      link.offerAwaitRetryTimer = null;
    }
    if (link.recoveryWatchdogTimer !== null) {
      clearTimeout(link.recoveryWatchdogTimer);
      link.recoveryWatchdogTimer = null;
    }
  }

  private armPostConnectRecoveryWatchdog(link: PeerLink): void {
    if (
      this.destroyed ||
      this.localRole !== 'viewer' ||
      this.isPublishing ||
      !link.hasConnectedOnce ||
      link.recoveryWatchdogTimer !== null
    ) {
      return;
    }
    link.recoveryWatchdogTimer = setTimeout(() => {
      link.recoveryWatchdogTimer = null;
      if (this.destroyed || this.peers.get(link.remotePeerId) !== link) return;
      const iceState = link.pc.iceConnectionState;
      const connState = link.pc.connectionState;
      if (
        iceState === 'connected' ||
        iceState === 'completed' ||
        connState === 'connected'
      ) {
        return;
      }
      if (
        this.bootstrap.hasTurn &&
        !link.relayFallbackAttempted &&
        link.iceTransportPolicy !== 'relay'
      ) {
        void this.escalatePeerToRelay(link);
      } else {
        this.reportPeerFailure(link);
      }
    }, POST_CONNECT_RECOVERY_WATCHDOG_MS);
  }

  private disposePeerConnection(link: PeerLink): void {
    this.clearLinkTimers(link);
    link.pendingIceCandidates = [];
    link.remoteVideoTrack = null;
    link.remoteAudioTrack = null;
    link.videoSender = null;
    link.audioSender = null;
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
   * Silently replaces a viewer's RTCPeerConnection when the remote publisher
   * (such as Desktop 1.0.6 libdatachannel on forceRestart / host reconnect)
   * sends a brand-new SDP offer with a new o= session-id or DTLS fingerprint.
   * Avoids firing a false onRemotePeerLeft while cleanly allowing JSEP negotiation.
   */
  private recreateViewerPeerLinkForFreshOffer(link: PeerLink): PeerLink {
    const {
      remotePeerId,
      remoteRole,
      iceTransportPolicy,
      relayFallbackAttempted,
      hasConnectedOnce,
      iceRestartAttempts,
      pendingIceCandidates,
    } = link;
    this.disposePeerConnection(link);
    this.peers.delete(remotePeerId);
    const fresh = this.createPeerLink(
      remotePeerId,
      remoteRole,
      iceTransportPolicy,
      relayFallbackAttempted,
    );
    fresh.hasConnectedOnce = hasConnectedOnce;
    fresh.iceRestartAttempts = iceRestartAttempts;
    if (pendingIceCandidates.length > 0) {
      fresh.pendingIceCandidates.push(...pendingIceCandidates);
    }
    return fresh;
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
    this.recordReconnectEvent('escalate-to-turn-relay', 'escalated-turn', this.recoveryAttempts + 1);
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
      const wasRecovering = this.activeRecoveryStartedAt !== null;
      link.hasConnectedOnce = true;
      link.iceRestartAttempts = 0;
      if (connState === 'connected') {
        link.lastDtlsState = 'connected';
      }
      if (this.activeRecoveryStartedAt !== null) {
        this.lastRecoveryDurationMs = Math.max(0, Date.now() - this.activeRecoveryStartedAt);
        this.activeRecoveryStartedAt = null;
      }
      if (wasRecovering) {
        this.recordReconnectEvent(`ice-${iceState}`, 'recovered');
      }
      this.clearLinkTimers(link);
      this.setSessionState('connected');
      this.notifyPeerCount();
      void this.applyEncodingParametersToAllPeers();
      return;
    }

    if (iceState === 'disconnected' || connState === 'disconnected') {
      if (this.activeRecoveryStartedAt === null && link.hasConnectedOnce) {
        this.activeRecoveryStartedAt = Date.now();
      }
      this.lastDisconnectReason = `ice-${iceState}`;
      this.recordReconnectEvent(`ice-${iceState}`, 'scheduled', link.iceRestartAttempts);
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
      this.armPostConnectRecoveryWatchdog(link);
      this.notifyPeerCount();
      return;
    }

    if (iceState === 'failed' || connState === 'failed') {
      if (this.activeRecoveryStartedAt === null && link.hasConnectedOnce) {
        this.activeRecoveryStartedAt = Date.now();
      }
      this.lastDisconnectReason = `ice-${iceState}`;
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
        // and arm the post-connect watchdog so an unanswered hello never leaves a permanent black screen.
        void this.announceHello(link.remotePeerId, true);
        this.armPostConnectRecoveryWatchdog(link);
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
    this.recoveryAttempts += 1;
    this.recordReconnectEvent(
      `ice-restart-attempt-${link.iceRestartAttempts}`,
      'restarting',
      link.iceRestartAttempts,
    );
    if (this.activeRecoveryStartedAt === null) {
      this.activeRecoveryStartedAt = Date.now();
    }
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
    this.recordReconnectEvent(`peer-failed:${link.pc.iceConnectionState}`, 'failed', link.iceRestartAttempts);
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
          ? Math.max(0.35, Math.min(2.6, this.encoding.adaptiveBitrateScale))
          : 1;
    const maxCeilingBps =
      Math.max(15, this.encoding.maxManualBitrateMbps ?? 35) * 1_000_000;
    const maxBitrate = Math.max(
      600_000,
      Math.min(maxCeilingBps, Math.round(basePeerBitrate * adaptiveScale)),
    );
    const baseScaleDownBy = computeScaleResolutionDownBy(this.encoding);
    const guardStep = this.encoding.manualResolutionLock
      ? 0
      : (this.encoding.adaptivePerformanceScaleStep ?? 0);
    const guardMultiplier = guardStep === 2 ? 1.5 : guardStep === 1 ? 1.25 : 1;
    const scaleDownBy = Number(
      Math.max(1, Math.min(3, baseScaleDownBy * guardMultiplier)).toFixed(2),
    );
    const maxFramerate =
      typeof this.encoding.adaptiveMaxFpsCap === 'number' &&
      Number.isFinite(this.encoding.adaptiveMaxFpsCap)
        ? Math.max(15, Math.min(this.encoding.fps, Math.round(this.encoding.adaptiveMaxFpsCap)))
        : this.encoding.fps;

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
      const p2pCpuConstrained =
        lastPeerDiag?.qualityLimitationReason === 'cpu' || guardStep > 0;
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
      const resolvedDegradation = p2pCpuConstrained && !this.encoding.manualResolutionLock
        ? 'balanced'
        : resolveBroadcastDegradationPreference(
            this.encoding.quality,
            this.encoding.fps,
            {
              preserveResolutionAt60Fps: nvencPolicy.preserveResolutionAt60Fps,
              manualResolutionLock: Boolean(this.encoding.manualResolutionLock),
              networkConstrained: p2pNetworkConstrained,
              singleLayerConfirmedHardware: p2pHwConfirmed && !p2pNetworkConstrained,
            },
          );
      params.degradationPreference = resolvedDegradation;
      link.lastAppliedDegradationPreference = resolvedDegradation;
      const lowLatencyHints = buildDesktopLowLatencySenderEncoding({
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
      enc0.priority = lowLatencyHints.priority;
      enc0.networkPriority = lowLatencyHints.networkPriority;
      if (lowLatencyHints.scalabilityMode) {
        enc0.scalabilityMode = lowLatencyHints.scalabilityMode;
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
      if (offer.sdp) {
        const baseSdp = isDesktopWindowsAudioEnhancedRuntime()
          ? tuneOpusSdpForDesktopAudio(offer.sdp, {
              targetBitrateKbps: this.desktopAudioBitrateKbps,
              stereo: true,
            })
          : offer.sdp;
        const targetVideoBps = computePerPeerBitrateBps(
          this.encoding,
          Math.max(1, this.peers.size),
        );
        const sdpTuningOpts = {
          targetBitrateBps: targetVideoBps,
          fps: this.encoding.fps,
          quality: this.encoding.quality,
          manualBitrateMbps: this.encoding.manualBitrateMbps,
          maxManualBitrateMbps: this.encoding.maxManualBitrateMbps,
          enabled: true,
        };
        const videoTunedSdp = tuneVideoSdpForDesktopLowLatency(baseSdp, sdpTuningOpts);
        link.negotiatedSdpMaxBitrateKbps =
          computeDesktopVideoSdpBitrateBounds(sdpTuningOpts).maxKbps;
        tunedOffer = {
          type: offer.type,
          sdp: videoTunedSdp,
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
        fromPlatform: this.localPlatform,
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

  private normalizeRemoteIceCandidate(cand: RTCIceCandidateInit): RTCIceCandidateInit | null {
    if (!cand || typeof cand !== 'object') return null;
    if (typeof cand.candidate !== 'string') return cand;
    return normalizeNativeIceCandidateForBrowser(cand);
  }

  private async flushPendingIceCandidates(link: PeerLink): Promise<void> {
    const queued = link.pendingIceCandidates.splice(0);
    for (const cand of queued) {
      const normalized = this.normalizeRemoteIceCandidate(cand);
      if (!normalized) continue;
      try {
        await link.pc.addIceCandidate(normalized);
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
      if (env.fromPlatform) {
        link.remotePlatform = env.fromPlatform;
      }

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
        const msSinceLastOffer =
          link.lastOfferSentAt > 0 ? Date.now() - link.lastOfferSentAt : Number.POSITIVE_INFINITY;
        const withinOfferCooldown = msSinceLastOffer < HELLO_RENEGOTIATE_COOLDOWN_MS;
        // If an initial offer was sent >2.8s ago and NO answer ever arrived, the offer was likely lost
        // in transit or arrived before the viewer was ready — allow a clean re-offer without duplicating PCs.
        const isStaleUnansweredOffer =
          existed &&
          !isHealthy &&
          !link.answerReceived &&
          link.offerSent &&
          msSinceLastOffer >= OFFER_AWAIT_RETRY_DELAY_MS;
        const isNegotiatingOrChecking =
          link.makingOffer ||
          (!isStaleUnansweredOffer &&
            (iceState === 'checking' || iceState === 'new') &&
            (hasCompletedSdp || link.pc.signalingState === 'have-local-offer') &&
            withinOfferCooldown);

        // Suppress redundant peer-hello renegotiation storms while connected or actively ICE checking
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
            isStaleUnansweredOffer ||
            !this.isPolitePeer(env.fromPeerId, env.fromRole) ||
            !env.fromPublishing;
          if (shouldInitiate) {
            const shouldRestartIce =
              Boolean(env.forceRestart) ||
              isStaleUnansweredOffer ||
              (existed &&
                (iceState === 'failed' || iceState === 'disconnected'));
            await this.negotiatePeer(link, shouldRestartIce);
          }
        } finally {
          link.suppressNegotiationNeeded = false;
        }
      } else {
        const iceState = link.pc.iceConnectionState;
        const connState = link.pc.connectionState;
        const needsReoffer =
          !existed ||
          Boolean(env.forceRestart) ||
          iceState === 'failed' ||
          iceState === 'disconnected' ||
          iceState === 'closed' ||
          connState === 'failed' ||
          connState === 'disconnected' ||
          connState === 'closed';
        if (needsReoffer) {
          // Viewer responds to publisher's hello (initial or after host reconnect/failure)
          await this.announceHello(env.fromPeerId, Boolean(env.forceRestart));
        }
      }
      return;
    }

    if (env.kind === 'offer' && env.sdp) {
      let link = this.getOrCreatePeerLink(env.fromPeerId, env.fromRole);
      if (env.fromPlatform) {
        link.remotePlatform = env.fromPlatform;
      }
      const polite = this.isPolitePeer(env.fromPeerId, env.fromRole);

      const readyForOffer =
        !link.makingOffer &&
        (link.pc.signalingState === 'stable' || link.isSettingRemoteAnswerPending);
      const offerCollision = !readyForOffer;
      link.ignoreOffer = !polite && offerCollision;
      if (link.ignoreOffer) {
        return;
      }

      // If a native host (e.g. Desktop 1.0.6 libdatachannel) recreated its PeerConnection
      // during forceRestart / ICE recovery, its new offer has a different o= session-id
      // or DTLS fingerprint. Recreate the viewer's RTCPeerConnection cleanly before applying it.
      if (
        !this.isPublishing &&
        link.pc.remoteDescription?.sdp &&
        doesRemoteOfferRequirePeerReset(link.pc.remoteDescription.sdp, env.sdp.sdp)
      ) {
        link = this.recreateViewerPeerLinkForFreshOffer(link);
        if (env.fromPlatform) {
          link.remotePlatform = env.fromPlatform;
        }
      }

      link.offerReceived = true;
      if (link.offerAwaitRetryTimer !== null) {
        clearTimeout(link.offerAwaitRetryTimer);
        link.offerAwaitRetryTimer = null;
      }
      link.suppressNegotiationNeeded = true;
      try {
        if (offerCollision && link.pc.signalingState === 'have-local-offer') {
          await link.pc.setLocalDescription({ type: 'rollback' });
        }
        try {
          await link.pc.setRemoteDescription(env.sdp);
        } catch (remoteErr) {
          if (!this.isPublishing && link.pc.remoteDescription?.type) {
            // Fallback for browsers rejecting a fresh host offer on an existing viewer PC
            link.suppressNegotiationNeeded = false;
            link = this.recreateViewerPeerLinkForFreshOffer(link);
            link.offerReceived = true;
            link.suppressNegotiationNeeded = true;
            await link.pc.setRemoteDescription(env.sdp);
          } else {
            throw remoteErr;
          }
        }
        await this.flushPendingIceCandidates(link);

        // If this peer is ALSO publishing (multi-broadcaster room), attach local tracks before answering
        if (this.isPublishing) {
          await this.syncLocalTracksToPeer(link);
          await this.applyEncodingParametersToPeer(link);
        }

        // On viewer answers (Web + Desktop), safely prefer hardware-decodable codecs without
        // forcing incompatible codecs (applyTransceiverCodecPreferences keeps all remaining codecs).
        if (!this.isPublishing) {
          applyTransceiverCodecPreferences({
            pc: link.pc,
            targetCodec: this.encoding.preferredCodec ?? 'h264',
            caps: this.encoding.hardwareCaps ?? null,
            direction: 'receive',
          });
        }

        const answer = await link.pc.createAnswer();
        let tunedAnswer: RTCSessionDescriptionInit = answer;
        if (answer.sdp) {
          const audioTunedSdp = isDesktopWindowsAudioEnhancedRuntime()
            ? tuneOpusSdpForDesktopAudio(answer.sdp, {
                targetBitrateKbps: this.desktopAudioBitrateKbps,
                stereo: true,
              })
            : ensureStereoOpusInAnswerSdp(answer.sdp, env.sdp.sdp);

          // Only apply outbound x-google-*-bitrate tuning when this peer actually publishes video;
          // never inject a default 720p bitrate cap into a recvonly viewer's H.264 answer SDP.
          let finalAnswerSdp = audioTunedSdp;
          if (this.isPublishing) {
            const targetVideoBps = computePerPeerBitrateBps(
              this.encoding,
              Math.max(1, this.peers.size),
            );
            const sdpTuningOpts = {
              targetBitrateBps: targetVideoBps,
              fps: this.encoding.fps,
              quality: this.encoding.quality,
              manualBitrateMbps: this.encoding.manualBitrateMbps,
              maxManualBitrateMbps: this.encoding.maxManualBitrateMbps,
              enabled: true,
            };
            finalAnswerSdp = tuneVideoSdpForDesktopLowLatency(audioTunedSdp, sdpTuningOpts);
            link.negotiatedSdpMaxBitrateKbps =
              computeDesktopVideoSdpBitrateBounds(sdpTuningOpts).maxKbps;
          }
          if (finalAnswerSdp !== answer.sdp) {
            tunedAnswer = {
              type: answer.type,
              sdp: finalAnswerSdp,
            };
          }
        }
        try {
          await link.pc.setLocalDescription(tunedAnswer);
        } catch (localErr) {
          if (tunedAnswer !== answer) {
            // Strict browsers (e.g. Safari/WebKit) fall back cleanly to raw native answer SDP
            await link.pc.setLocalDescription(answer);
          } else {
            throw localErr;
          }
        }
        if (link.pc.localDescription && this.transport) {
          link.answerSent = true;
          await this.transport.send({
            kind: 'answer',
            roomName: this.roomName,
            channelId: this.bootstrap.channelId,
            fromPeerId: this.localPeerId,
            fromRole: this.localRole,
            fromPublishing: this.isPublishing,
            fromPlatform: this.localPlatform,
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
      const normalizedCand = this.normalizeRemoteIceCandidate(env.candidate);
      if (!normalizedCand) return;
      const candKind = parseIceCandidateType(normalizedCand.candidate);
      if (candKind) {
        link.remoteCandidates[candKind] += 1;
        if (candKind === 'relay') {
          link.hadRelayCandidate = true;
        }
      }
      if (link.pc.remoteDescription && link.pc.remoteDescription.type) {
        try {
          await link.pc.addIceCandidate(normalizedCand);
        } catch {
          // Ignore invalid candidate
        }
      } else {
        // Buffer early ICE candidates until setRemoteDescription completes
        link.pendingIceCandidates.push(normalizedCand);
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
    let firstTotalEncodeTimeSec: number | null = null;
    let firstHugeFramesSent: number | null = null;
    let firstNackCount: number | null = null;
    let firstPliCount: number | null = null;
    let firstAppliedDegradationPreference: RTCDegradationPreference | null = null;
    let worstDecodeTimeMs: number | null = null;
    let worstJitterBufferMs: number | null = null;
    let worstRttMs: number | null = null;
    let worstLoss: number | null = null;
    let worstJitterMs: number | null = null;
    let totalCumulativePacketsLost = 0;
    let totalCumulativePacketsReceived = 0;
    let hasCumulativePacketStats = false;
    let totalFreezeCount: number | null = null;
    let totalFreezesDurationSec: number | null = null;
    let firstCodec: string | null = null;
    let dominantCandidateType: P2PIceCandidateType = 'unknown';
    let usingRelayFallback = false;
    let primaryIceState: RTCIceConnectionState | 'none' = 'none';
    let primaryDtlsState: P2PDtlsState = 'unknown';
    let primarySignalingState: RTCSignalingState | 'none' = 'none';
    let primarySelectedCandidatePair: P2PSelectedCandidatePairSummary | null = null;
    let primaryRemotePlatform: P2PClientPlatform = 'unknown';
    let totalVideoTracksReceived = 0;
    let totalAudioTracksReceived = 0;
    let firstInboundFramesReceivedTotal: number | null = null;
    let firstInboundFramesDecodedTotal: number | null = null;
    let firstAppliedSenderMaxBitrateBps: number | null = null;
    const aggregateLocalCandidates = createEmptyCandidateCounters();
    const aggregateRemoteCandidates = createEmptyCandidateCounters();

    for (const link of this.peers.values()) {
      if (firstAppliedSenderMaxBitrateBps === null && link.videoSender) {
        try {
          const enc0 = link.videoSender.getParameters?.()?.encodings?.[0];
          if (
            enc0 &&
            typeof enc0.maxBitrate === 'number' &&
            Number.isFinite(enc0.maxBitrate) &&
            enc0.maxBitrate > 0
          ) {
            firstAppliedSenderMaxBitrateBps = Math.round(enc0.maxBitrate);
          }
        } catch {
          // Ignore getParameters errors
        }
      }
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
      let totalEncodeTimeSec: number | null = null;
      let hugeFramesSent: number | null = null;
      let nackCount: number | null = null;
      let pliCount: number | null = null;
      const appliedDegradationPreference: RTCDegradationPreference | null =
        link.lastAppliedDegradationPreference ?? null;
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

      let dtlsState: P2PDtlsState =
        link.pc.connectionState === 'connected'
          ? 'connected'
          : link.pc.connectionState === 'failed'
            ? 'failed'
            : link.pc.connectionState === 'closed'
              ? 'closed'
              : link.lastDtlsState;
      let selectedCandidatePair: P2PSelectedCandidatePairSummary | null = null;
      let preferredSelectedPairId: string | null = null;
      let inboundFramesReceivedTotal: number | null = null;
      let inboundFramesDecodedTotal: number | null = null;
      const peerVideoTracksReceived = link.remoteVideoTrack ? 1 : 0;
      const peerAudioTracksReceived = link.remoteAudioTrack ? 1 : 0;
      totalVideoTracksReceived += peerVideoTracksReceived;
      totalAudioTracksReceived += peerAudioTracksReceived;
      if (primaryRemotePlatform === 'unknown' && link.remotePlatform !== 'unknown') {
        primaryRemotePlatform = link.remotePlatform;
      }

      try {
        const stats = await link.pc.getStats();
        const codecs = new Map<string, string>();
        const localCandidates = new Map<string, { candidateType: string; protocol: string | null }>();
        const remoteCandidates = new Map<string, { candidateType: string; protocol: string | null }>();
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
          } else if (r.type === 'transport') {
            const parsedDtls = normalizeDtlsState(r.dtlsState);
            if (parsedDtls !== 'unknown') {
              dtlsState = parsedDtls;
            }
            if (typeof r.selectedCandidatePairId === 'string' && r.selectedCandidatePairId) {
              preferredSelectedPairId = r.selectedCandidatePairId;
            }
          } else if (
            r.type === 'local-candidate' &&
            typeof r.id === 'string' &&
            typeof r.candidateType === 'string'
          ) {
            localCandidates.set(r.id, {
              candidateType: r.candidateType,
              protocol: typeof r.protocol === 'string' ? r.protocol : null,
            });
          } else if (
            r.type === 'remote-candidate' &&
            typeof r.id === 'string' &&
            typeof r.candidateType === 'string'
          ) {
            remoteCandidates.set(r.id, {
              candidateType: r.candidateType,
              protocol: typeof r.protocol === 'string' ? r.protocol : null,
            });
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
          const isSelectedPair =
            r.type === 'candidate-pair' &&
            ((preferredSelectedPairId && r.id === preferredSelectedPairId) ||
              r.nominated === true ||
              r.state === 'succeeded');
          if (isSelectedPair) {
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
            let localCt: P2PIceCandidateType = 'unknown';
            let remoteCt: P2PIceCandidateType = 'unknown';
            let proto: string | null = null;
            if (typeof r.localCandidateId === 'string') {
              const localInfo = localCandidates.get(r.localCandidateId);
              const ct = localInfo?.candidateType;
              if (ct === 'host' || ct === 'srflx' || ct === 'prflx' || ct === 'relay') {
                localCt = ct;
                candidateType = ct;
              }
              proto = localInfo?.protocol ?? proto;
            }
            if (typeof r.remoteCandidateId === 'string') {
              const remoteInfo = remoteCandidates.get(r.remoteCandidateId);
              const rct = remoteInfo?.candidateType;
              if (rct === 'host' || rct === 'srflx' || rct === 'prflx' || rct === 'relay') {
                remoteCt = rct;
              }
              proto = proto ?? remoteInfo?.protocol ?? null;
            }
            if (
              !selectedCandidatePair ||
              (preferredSelectedPairId && r.id === preferredSelectedPairId)
            ) {
              selectedCandidatePair = {
                id: typeof r.id === 'string' ? r.id : null,
                state: typeof r.state === 'string' ? r.state : null,
                localCandidateType: localCt,
                remoteCandidateType: remoteCt,
                protocol: proto,
              };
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
              totalEncodeTimeSec = r.totalEncodeTime;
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
            if (typeof r.hugeFramesSent === 'number' && Number.isFinite(r.hugeFramesSent)) {
              hugeFramesSent = r.hugeFramesSent;
            }
            if (typeof r.nackCount === 'number' && Number.isFinite(r.nackCount)) {
              nackCount = r.nackCount;
            }
            if (typeof r.pliCount === 'number' && Number.isFinite(r.pliCount)) {
              pliCount = r.pliCount;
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
            if (typeof r.packetsLost === 'number') {
              const lost = Math.max(0, r.packetsLost);
              packetsLost += lost;
              totalCumulativePacketsLost += lost;
              hasCumulativePacketStats = true;
            }
            if (typeof r.packetsReceived === 'number') {
              const recv = Math.max(0, r.packetsReceived);
              packetsTotal += recv;
              totalCumulativePacketsReceived += recv;
              hasCumulativePacketStats = true;
            }
            if (typeof r.freezeCount === 'number' && Number.isFinite(r.freezeCount)) {
              totalFreezeCount = (totalFreezeCount ?? 0) + Math.max(0, Math.round(r.freezeCount));
            }
            if (
              typeof r.totalFreezesDuration === 'number' &&
              Number.isFinite(r.totalFreezesDuration)
            ) {
              totalFreezesDurationSec = Number(
                ((totalFreezesDurationSec ?? 0) + Math.max(0, r.totalFreezesDuration)).toFixed(2),
              );
            }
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
        inboundFramesReceivedTotal = inboundFramesReceived;
        inboundFramesDecodedTotal = inboundFramesDecoded;
        link.lastDtlsState = dtlsState;
        link.lastSelectedCandidatePair = selectedCandidatePair;
      } catch {
        // Ignore transient getStats errors
      }

      if (primaryDtlsState === 'unknown' && dtlsState !== 'unknown') {
        primaryDtlsState = dtlsState;
      }
      if (!primarySelectedCandidatePair && selectedCandidatePair) {
        primarySelectedCandidatePair = selectedCandidatePair;
      }
      if (firstInboundFramesReceivedTotal === null && inboundFramesReceivedTotal !== null) {
        firstInboundFramesReceivedTotal = inboundFramesReceivedTotal;
      }
      if (firstInboundFramesDecodedTotal === null && inboundFramesDecodedTotal !== null) {
        firstInboundFramesDecodedTotal = inboundFramesDecodedTotal;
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
      if (firstTotalEncodeTimeSec === null && totalEncodeTimeSec !== null) {
        firstTotalEncodeTimeSec = totalEncodeTimeSec;
      }
      if (firstHugeFramesSent === null && hugeFramesSent !== null) {
        firstHugeFramesSent = hugeFramesSent;
      }
      if (firstNackCount === null && nackCount !== null) {
        firstNackCount = nackCount;
      }
      if (firstPliCount === null && pliCount !== null) {
        firstPliCount = pliCount;
      }
      if (
        firstAppliedDegradationPreference === null &&
        appliedDegradationPreference !== null
      ) {
        firstAppliedDegradationPreference = appliedDegradationPreference;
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
        remotePlatform: link.remotePlatform,
        connectionState: link.pc.connectionState,
        iceConnectionState: link.pc.iceConnectionState,
        dtlsState,
        signalingState: link.pc.signalingState,
        iceTransportPolicy: link.iceTransportPolicy,
        candidateType: resolvedCandidateType,
        selectedCandidatePair,
        localCandidates: { ...link.localCandidates },
        remoteCandidates: { ...link.remoteCandidates },
        videoTracksReceived: peerVideoTracksReceived,
        audioTracksReceived: peerAudioTracksReceived,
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
        totalEncodeTimeSec,
        hugeFramesSent,
        nackCount,
        pliCount,
        appliedDegradationPreference,
        decodeTimeMs,
        jitterBufferMs,
        inboundVideoBitrateBps,
        inboundVideoFps,
        inboundFramesReceivedFps,
        inboundFramesDecodedFps,
        inboundFramesReceivedTotal,
        inboundFramesDecodedTotal,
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

    const sigDiag = this.transport?.getDiagnostics?.();
    const connectionPathLabel: 'P2P Direto' | 'TURN Relay' | 'Desconhecido' =
      dominantCandidateType === 'relay' || usingRelayFallback
        ? 'TURN Relay'
        : dominantCandidateType === 'host' ||
            dominantCandidateType === 'srflx' ||
            dominantCandidateType === 'prflx'
          ? 'P2P Direto'
          : 'Desconhecido';
    const cumulativeTotalPkts = totalCumulativePacketsLost + totalCumulativePacketsReceived;
    const cumulativePacketLossRate =
      hasCumulativePacketStats && cumulativeTotalPkts > 0
        ? Number((totalCumulativePacketsLost / cumulativeTotalPkts).toFixed(4))
        : null;

    const snapshot: P2PSessionTelemetry = {
      transport: 'p2p',
      sessionId: this.sessionId,
      localPlatform: this.localPlatform,
      remotePlatform: primaryRemotePlatform,
      signalingProvider: this.signalingProvider,
      hasTurn: this.bootstrap.hasTurn,
      hasTurnTls443: this.bootstrap.hasTurnTls443,
      turnSource: this.bootstrap.turnSource,
      usingRelayFallback,
      iceState: primaryIceState,
      dtlsState: primaryDtlsState,
      signalingState: primarySignalingState,
      selectedCandidatePair: primarySelectedCandidatePair,
      tracksReceivedCount: totalVideoTracksReceived + totalAudioTracksReceived,
      videoTracksReceived: totalVideoTracksReceived,
      audioTracksReceived: totalAudioTracksReceived,
      localCandidates: aggregateLocalCandidates,
      remoteCandidates: aggregateRemoteCandidates,
      connectedPeers: this.getConnectedPeerCount(),
      totalPeers: this.peers.size,
      dominantCandidateType,
      aggregateOutboundBitrateBps: outboundCount > 0 ? totalOutboundBps : null,
      perPeerOutboundBitrateBps:
        outboundCount > 0 ? Math.round(totalOutboundBps / outboundCount) : null,
      appliedSenderMaxBitrateBps: firstAppliedSenderMaxBitrateBps,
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
      totalEncodeTimeSec: firstTotalEncodeTimeSec,
      hugeFramesSent: firstHugeFramesSent,
      nackCount: firstNackCount,
      pliCount: firstPliCount,
      appliedDegradationPreference: firstAppliedDegradationPreference,
      decodeTimeMs: worstDecodeTimeMs,
      jitterBufferMs: worstJitterBufferMs,
      inboundBitrateBps: firstInboundBps,
      inboundFps: firstInboundFps,
      inboundFramesReceivedFps: firstInboundReceivedFps,
      inboundFramesDecodedFps: firstInboundDecodedFps,
      inboundFramesReceivedTotal: firstInboundFramesReceivedTotal,
      inboundFramesDecodedTotal: firstInboundFramesDecodedTotal,
      inboundFramesDropped: firstInboundDropped,
      inboundWidth: firstInboundW,
      inboundHeight: firstInboundH,
      rttMs: worstRttMs,
      packetLossRate: worstLoss,
      jitterMs: worstJitterMs,
      codec: firstCodec,
      signalingConnected: sigDiag ? sigDiag.connected : this.signalingConnected,
      signalingReconnectCount: sigDiag?.reconnectCount ?? 0,
      connectionPathLabel,
      cumulativePacketsLost: hasCumulativePacketStats ? totalCumulativePacketsLost : null,
      cumulativePacketsReceived: hasCumulativePacketStats ? totalCumulativePacketsReceived : null,
      cumulativePacketLossRate,
      freezeCount: totalFreezeCount,
      totalFreezesDurationSec,
      recoveryAttempts: this.recoveryAttempts,
      lastRecoveryDurationMs: this.lastRecoveryDurationMs,
      lastDisconnectReason: sanitizeP2PDiagnosticText(
        this.lastDisconnectReason ?? sigDiag?.lastDisconnectReason ?? null,
      ) || null,
      reconnectHistory: this.reconnectHistory.slice(),
      peers: peerSnapshots,
    };
    this.lastTelemetry = snapshot;
    return snapshot;
  }

  /**
   * Returns a strictly sanitized structured diagnostic snapshot (zero tokens,
   * passwords, or TURN credentials) for UI diagnostics and audit tooling.
   */
  getStructuredDiagnostics(
    presentedFramesCount: number | null = null,
  ): P2PStructuredDiagnosticSnapshot {
    const primaryLink = Array.from(this.peers.values())[0] ?? null;
    const tel = this.lastTelemetry;
    const isHost = this.localRole === 'host' || this.isPublishing;
    const videoTracks = primaryLink?.remoteVideoTrack
      ? 1
      : (tel?.videoTracksReceived ?? 0);
    const audioTracks = primaryLink?.remoteAudioTrack
      ? 1
      : (tel?.audioTracksReceived ?? 0);
    const sigDiag = this.transport?.getDiagnostics?.();
    return {
      sessionId: this.sessionId,
      roomName: this.roomName,
      broadcasterPeerId: isHost
        ? this.localPeerId
        : (primaryLink?.remotePeerId ?? null),
      viewerPeerId: isHost
        ? (primaryLink?.remotePeerId ?? null)
        : this.localPeerId,
      localPlatform: this.localPlatform,
      remotePlatform: primaryLink?.remotePlatform ?? tel?.remotePlatform ?? 'unknown',
      signalingConnected: sigDiag ? sigDiag.connected : this.signalingConnected,
      signalingState: primaryLink?.pc.signalingState ?? tel?.signalingState ?? 'none',
      iceConnectionState:
        primaryLink?.pc.iceConnectionState ?? tel?.iceState ?? 'none',
      dtlsState: primaryLink?.lastDtlsState ?? tel?.dtlsState ?? 'unknown',
      selectedCandidatePair:
        primaryLink?.lastSelectedCandidatePair ?? tel?.selectedCandidatePair ?? null,
      routeType: tel?.dominantCandidateType ?? primaryLink?.lastCandidateType ?? 'unknown',
      tracksReceivedCount: videoTracks + audioTracks,
      videoTracksReceived: videoTracks,
      audioTracksReceived: audioTracks,
      framesReceived: tel?.inboundFramesReceivedTotal ?? null,
      framesDecoded: tel?.inboundFramesDecodedTotal ?? null,
      framesPresented: presentedFramesCount,
      lastDisconnectReason:
        sanitizeP2PDiagnosticText(
          this.lastDisconnectReason ?? sigDiag?.lastDisconnectReason ?? null,
        ) || null,
      reconnectHistory: this.reconnectHistory.slice(),
    };
  }

  async disconnect(notifyRoomEnded = false): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.onlineHandler && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineHandler);
      this.onlineHandler = null;
    }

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
