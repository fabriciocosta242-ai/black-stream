import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response } from 'express';
import {
  AccessToken,
  RoomServiceClient,
  TrackSource,
  WebhookReceiver,
} from 'livekit-server-sdk';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  AdaptiveEncoderCandidateScore,
  AdaptiveEncoderObservability,
  AdaptiveEncoderQueueItem,
  AdaptiveEncoderSwitchEvent,
  AdminStreamDiagnosticItem,
  AdminStreamDiagnosticsResponse,
  ConfigStatus,
  ConnectedStreamViewer,
  OriginBottleneck,
  OriginEncoderTelemetry,
  P2PConnectionPath,
  P2PSignalingBootstrap,
  PixProviderId,
  PreferredStreamTransport,
  PublicStream,
  QualityLimitationDurations,
  RealtimeServerEvent,
  StartStreamRequest,
  StreamFps,
  StreamMode,
  StreamQuality,
  StreamServerEvent,
  StreamTransport,
  StreamTransportReason,
} from './src/shared/types.ts';
import {
  classifyLiveKitHttpFailure,
  getConfiguredTurnStatus,
  probeLiveKitRtcValidate,
  resolveP2PIceServers,
  signP2PSignalingToken,
  verifyP2PSignalingToken,
  type LiveKitProbeResult,
  type P2PSignalingTicketPayload,
} from './src/server/livekitHealth.ts';
import {
  payloadUsesAnimeCategoryTheme,
} from './src/lib/visualEffects.ts';
import {
  AccountAuthError,
  AccountConflictError,
  AccountPermissionError,
  AccountStore,
  AccountValidationError,
} from './src/server/accountStore.ts';
import {
  FeedbackStore,
  FeedbackStoreError,
} from './src/server/feedbackStore.ts';
import {
  PixConfigurationError,
  PixService,
  PixValidationError,
  PixWebhookAuthError,
} from './src/server/pixService.ts';
import {
  getServerSupabaseConfig,
  isServerSupabaseConfigured,
  readJwtExpSeconds,
  verifySupabaseAccessToken,
  type VerifiedSupabaseIdentity,
} from './src/server/supabaseVerifier.ts';
import {
  buildAllowedCorsOrigins,
  DESKTOP_APP_ORIGIN,
  isOriginAllowedForHost,
} from './src/server/corsPolicy.ts';
import {
  deleteAnnouncementFromSupabase,
  fetchAllAnnouncementsFromSupabase,
  syncAnnouncementToSupabase,
  verifyOwnerAccess,
  verifyOwnerSupabaseConsistency,
  type PixSupabasePersistenceAdapter,
  type RequestAuthContext,
} from './src/server/supabaseAdmin.ts';
import {
  areUsersAcceptedFriendsServerSide,
  areUsersAcceptedFriendsServerSideWithStatus,
  canUserAccessHostStream,
  getAcceptedFriendIdsForUser,
  getAcceptedFriendIdsForUserWithStatus,
  invalidateFriendshipCacheForPair,
} from './src/server/streamAuth.ts';
import {
  GUEST_STREAM_COOKIE_NAME,
  GUEST_STREAM_HEADER_NAME,
  GuestStreamSessionManager,
  InviteBruteForceLimiter,
  formatInviteCode,
  generateHighEntropyInviteCode,
  normalizeInviteCode,
  normalizeInviteExpiresInMinutes,
  type GuestInviteGrant,
  type GuestStreamSession,
} from './src/server/guestStreamAuth.ts';

interface ActiveStreamViewer {
  viewerIdentity: string;
  userId: string;
  displayName: string;
  principalType: 'user' | 'guest';
  principalKey: string;
  authSource: 'local' | 'supabase' | 'guest';
  supabaseToken?: string;
  inviteVersion?: number;
  joinedAt: number;
  lastFriendshipVerifiedAt?: number;
  authFailureSince?: number | null;
}

interface StreamSseClient {
  res: Response;
  auth: RequestAuthContext | null;
  guestSessionId: string | null;
  principalKey: string;
  visibleRooms: Set<string>;
}

interface InternalStreamRecord extends PublicStream {
  streamMode: StreamMode;
  hostUserId: string;
  hostGuestSessionId: string | null;
  hostAuthSource: 'local' | 'supabase' | 'guest';
  hostSupabaseToken?: string;
  hostSecret: string;
  hostIdentity: string;
  isPrivate: boolean;
  accessCode: string | null;
  inviteCode: string | null;
  inviteVersion: number;
  inviteRevoked: boolean;
  inviteExpiresAt: number | null;
  authorizedGuestGrants: Map<string, GuestInviteGrant>;
  hostDisconnectedAt: number | null;
  isLiveConfirmed: boolean;
  lastHeartbeatAt: number;
  activeViewerIdentities: Set<string>;
  activeViewersByIdentity: Map<string, ActiveStreamViewer>;
  revokedUserIds: Set<string>;
  revokedPrincipalKeys: Set<string>;
  transport: StreamTransport;
  transportReason: StreamTransportReason;
  p2pChannelId: string | null;
  p2pConnectionPath: P2PConnectionPath;
}

const DEFAULT_PORT = 3000;
const DEFAULT_TITLE = 'Transmissão ao vivo';
const HEARTBEAT_TTL_MS = 90_000;
const HOST_RECONNECT_GRACE_MS = 90_000;
const RECONCILE_INTERVAL_MS = 12_000;
const MAX_TRANSIENT_AUTH_GRACE_MS = 5 * 60 * 1000;
const RECENTLY_ENDED_ROOM_TTL_MS = 15 * 60 * 1000;
const LIVEKIT_PROBE_CACHE_TTL_MS = 45_000;
const ACCESS_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function getLiveKitConfig(): {
  configured: boolean;
  missing: string[];
  wsUrl: string;
  httpUrl: string;
  apiKey: string;
  apiSecret: string;
} {
  const rawUrl = (process.env.LIVEKIT_URL || '').trim();
  const apiKey = (process.env.LIVEKIT_API_KEY || '').trim();
  const apiSecret = (process.env.LIVEKIT_API_SECRET || '').trim();

  const missing: string[] = [];
  if (!rawUrl) missing.push('LIVEKIT_URL');
  if (!apiKey) missing.push('LIVEKIT_API_KEY');
  if (!apiSecret) missing.push('LIVEKIT_API_SECRET');

  let wsUrl = rawUrl;
  let httpUrl = rawUrl;

  if (rawUrl) {
    if (rawUrl.startsWith('https://')) {
      wsUrl = `wss://${rawUrl.slice('https://'.length)}`;
    } else if (rawUrl.startsWith('http://')) {
      wsUrl = `ws://${rawUrl.slice('http://'.length)}`;
    } else if (!rawUrl.startsWith('wss://') && !rawUrl.startsWith('ws://')) {
      wsUrl = `wss://${rawUrl}`;
    }

    if (wsUrl.startsWith('wss://')) {
      httpUrl = `https://${wsUrl.slice('wss://'.length)}`;
    } else if (wsUrl.startsWith('ws://')) {
      httpUrl = `http://${wsUrl.slice('ws://'.length)}`;
    }
  }

  return {
    configured: missing.length === 0,
    missing,
    wsUrl,
    httpUrl,
    apiKey,
    apiSecret,
  };
}

function createRoomServiceClient(): RoomServiceClient | null {
  const cfg = getLiveKitConfig();
  if (!cfg.configured) return null;
  return new RoomServiceClient(cfg.httpUrl, cfg.apiKey, cfg.apiSecret);
}

function getStreamHostPrincipalKey(record: InternalStreamRecord): string {
  if (record.hostAuthSource === 'guest') {
    return `g:${record.hostGuestSessionId ?? ''}`;
  }
  return `u:${record.hostUserId}`;
}

function toConnectedStreamViewers(
  record: InternalStreamRecord,
): ConnectedStreamViewer[] {
  const hostKey = getStreamHostPrincipalKey(record);
  const list: ConnectedStreamViewer[] = [];
  for (const viewer of record.activeViewersByIdentity.values()) {
    if (viewer.principalKey === hostKey) continue;
    list.push({
      viewerIdentity: viewer.viewerIdentity,
      displayName: viewer.displayName,
      principalType: viewer.principalType,
      joinedAt: viewer.joinedAt,
    });
  }
  list.sort((a, b) => a.joinedAt - b.joinedAt);
  return list;
}

function toPublicStream(
  record: InternalStreamRecord,
  viewerPrincipalKey?: string | null,
): PublicStream {
  const hostPrincipalKey = getStreamHostPrincipalKey(record);
  return {
    roomName: record.roomName,
    title: record.title,
    hostName: record.hostName,
    hostUserId:
      record.streamMode === 'friends' && record.hostUserId
        ? record.hostUserId
        : null,
    quality: record.quality,
    fps: record.fps,
    actualWidth: record.actualWidth,
    actualHeight: record.actualHeight,
    actualFps: record.actualFps,
    hasTabAudio: record.hasTabAudio,
    displaySurface: record.displaySurface,
    viewerCount: record.viewerCount,
    startedAt: record.startedAt,
    streamMode: record.streamMode,
    isOwnStream: Boolean(viewerPrincipalKey && viewerPrincipalKey === hostPrincipalKey),
    isPrivate: record.isPrivate,
    inviteExpiresAt:
      record.streamMode === 'guest-private' ? record.inviteExpiresAt : null,
    inviteRevoked:
      record.streamMode === 'guest-private' ? record.inviteRevoked : false,
    originDiagnostics: record.originDiagnostics ?? null,
    transport: record.transport,
    transportReason: record.transportReason,
  };
}

export function normalizeAccessCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 16);
}

export function generatePrivateAccessCode(
  existingStreams: ReadonlyMap<string, InternalStreamRecord> = new Map(),
): string {
  const usedCodes = new Set<string>();
  for (const s of existingStreams.values()) {
    if (s.accessCode) usedCodes.add(s.accessCode);
  }

  for (let attempt = 0; attempt < 20; attempt += 1) {
    const bytes = crypto.randomBytes(8);
    let code = '';
    for (let i = 0; i < 8; i += 1) {
      code += ACCESS_CODE_ALPHABET[bytes[i] % ACCESS_CODE_ALPHABET.length];
    }
    if (!usedCodes.has(code)) {
      return code;
    }
  }

  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

function sanitizeText(value: unknown, fallback: string, maxLen: number): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

function normalizeQuality(value: unknown): StreamQuality {
  if (
    value === '480p' ||
    value === '720p' ||
    value === '1080p' ||
    value === '1440p' ||
    value === '2160p'
  ) {
    return value;
  }
  return '720p';
}

function normalizeFps(value: unknown): StreamFps {
  if (value === 60 || value === 90 || value === 120) return value;
  return 30;
}

function normalizeDisplaySurface(
  value: unknown,
): 'browser' | 'window' | 'monitor' | 'unknown' {
  if (value === 'browser' || value === 'window' || value === 'monitor') {
    return value;
  }
  return 'unknown';
}

function sanitizeNullablePositiveInt(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val > 0
    ? Math.round(val)
    : null;
}

function sanitizeNullableNonNegInt(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0
    ? Math.round(val)
    : null;
}

function sanitizeNullableBool(val: unknown): boolean | null {
  return typeof val === 'boolean' ? val : null;
}

function sanitizeNullableFloat(val: unknown, min = 0, max = 1): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max
    ? Number(val.toFixed(4))
    : null;
}

function sanitizeOriginAudioTelemetry(
  raw: unknown,
): OriginEncoderTelemetry['audio'] {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const codec =
    typeof r.codec === 'string' && r.codec.trim().length > 0
      ? r.codec.trim().slice(0, 32)
      : null;
  const trackState =
    r.trackState === 'live' || r.trackState === 'ended'
      ? r.trackState
      : 'unknown';

  return {
    codec,
    bitrateBps: sanitizeNullableNonNegInt(r.bitrateBps),
    sampleRate: sanitizeNullablePositiveInt(r.sampleRate),
    channelCount: sanitizeNullablePositiveInt(r.channelCount),
    trackState,
    echoCancellation: sanitizeNullableBool(r.echoCancellation),
    noiseSuppression: sanitizeNullableBool(r.noiseSuppression),
    autoGainControl: sanitizeNullableBool(r.autoGainControl),
    voiceIsolation: sanitizeNullableBool(r.voiceIsolation),
    audioLevel: sanitizeNullableFloat(r.audioLevel, 0, 2),
    clippingDetected: sanitizeNullableBool(r.clippingDetected),
    packetLossRate: sanitizeNullableFloat(r.packetLossRate, 0, 1),
    jitterMs: sanitizeNullableNonNegInt(r.jitterMs),
    displaySurface: normalizeDisplaySurface(r.displaySurface),
  };
}

function sanitizeQualityLimitationDurations(
  raw: unknown,
): QualityLimitationDurations | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const safeNum = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0
      ? Number(v.toFixed(3))
      : 0;
  return {
    none: safeNum(r.none),
    cpu: safeNum(r.cpu),
    bandwidth: safeNum(r.bandwidth),
    other: safeNum(r.other),
  };
}

function sanitizeOriginBottleneck(val: unknown): OriginBottleneck {
  if (
    val === 'none' ||
    val === 'capture' ||
    val === 'cpu-encode' ||
    val === 'gpu-encode' ||
    val === 'network' ||
    val === 'unknown'
  ) {
    return val;
  }
  return 'unknown';
}

function sanitizeShortCodec(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim().toLowerCase();
  if (!trimmed) return null;
  return trimmed.slice(0, 16);
}

function sanitizeFiniteNumber(
  val: unknown,
  min: number,
  max: number,
  decimals = 1,
): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 0;
  const clamped = Math.min(max, Math.max(min, val));
  return Number(clamped.toFixed(decimals));
}

function sanitizeAdaptiveEncoderObservability(
  raw: unknown,
): AdaptiveEncoderObservability | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;

  const availableCandidateCodecs = Array.isArray(r.availableCandidateCodecs)
    ? r.availableCandidateCodecs
        .map(sanitizeShortCodec)
        .filter((c): c is string => c !== null)
        .slice(0, 8)
    : [];

  const codecQueue: AdaptiveEncoderQueueItem[] = Array.isArray(r.codecQueue)
    ? r.codecQueue
        .slice(0, 8)
        .map((item): AdaptiveEncoderQueueItem | null => {
          if (!item || typeof item !== 'object') return null;
          const q = item as Record<string, unknown>;
          const codec = sanitizeShortCodec(q.codec);
          if (!codec) return null;
          const reason =
            q.reason === 'confirmed-hw' ||
            q.reason === 'probe-hw' ||
            q.reason === 'software-safe'
              ? q.reason
              : 'software-safe';
          const scalabilityMode =
            typeof q.scalabilityMode === 'string' && q.scalabilityMode.trim()
              ? q.scalabilityMode.trim().slice(0, 16)
              : undefined;
          return {
            codec,
            ...(scalabilityMode ? { scalabilityMode } : {}),
            expectedHardware: Boolean(q.expectedHardware),
            reason,
          };
        })
        .filter((item): item is AdaptiveEncoderQueueItem => item !== null)
    : [];

  const candidateScores: AdaptiveEncoderCandidateScore[] = Array.isArray(
    r.candidateScores,
  )
    ? r.candidateScores
        .slice(0, 8)
        .map((item): AdaptiveEncoderCandidateScore | null => {
          if (!item || typeof item !== 'object') return null;
          const s = item as Record<string, unknown>;
          const codec = sanitizeShortCodec(s.codec);
          if (!codec) return null;
          const scalabilityMode =
            typeof s.scalabilityMode === 'string' && s.scalabilityMode.trim()
              ? s.scalabilityMode.trim().slice(0, 16)
              : undefined;
          return {
            codec,
            ...(scalabilityMode ? { scalabilityMode } : {}),
            samples: Math.round(sanitizeFiniteNumber(s.samples, 0, 100_000, 0)),
            avgEncodeFps: sanitizeFiniteNumber(s.avgEncodeFps, 0, 1000, 1),
            avgEncodeTimeMs: sanitizeFiniteNumber(s.avgEncodeTimeMs, 0, 5000, 1),
            avgMediaSourceFps: sanitizeFiniteNumber(
              s.avgMediaSourceFps,
              0,
              1000,
              1,
            ),
            hwSamples: Math.round(
              sanitizeFiniteNumber(s.hwSamples, 0, 100_000, 0),
            ),
            swSamples: Math.round(
              sanitizeFiniteNumber(s.swSamples, 0, 100_000, 0),
            ),
            unknownSamples: Math.round(
              sanitizeFiniteNumber(s.unknownSamples, 0, 100_000, 0),
            ),
            cpuLimitationSamples: Math.round(
              sanitizeFiniteNumber(s.cpuLimitationSamples, 0, 100_000, 0),
            ),
            stallSamples: Math.round(
              sanitizeFiniteNumber(s.stallSamples, 0, 100_000, 0),
            ),
            score: sanitizeFiniteNumber(s.score, -500, 500, 1),
          };
        })
        .filter(
          (item): item is AdaptiveEncoderCandidateScore => item !== null,
        )
    : [];

  const switchHistory: AdaptiveEncoderSwitchEvent[] = Array.isArray(
    r.switchHistory,
  )
    ? r.switchHistory
        .slice(-25)
        .map((item): AdaptiveEncoderSwitchEvent | null => {
          if (!item || typeof item !== 'object') return null;
          const ev = item as Record<string, unknown>;
          const toCodec = sanitizeShortCodec(ev.toCodec);
          if (!toCodec) return null;
          const action =
            ev.action === 'initial-publish' ||
            ev.action === 'switch' ||
            ev.action === 'rollback' ||
            ev.action === 'recovery'
              ? ev.action
              : 'switch';
          const outcome =
            ev.outcome === 'published' ||
            ev.outcome === 'recovered' ||
            ev.outcome === 'failed'
              ? ev.outcome
              : 'published';
          const reason =
            typeof ev.reason === 'string' && ev.reason.trim()
              ? ev.reason.trim().slice(0, 64)
              : 'unknown';
          const error =
            typeof ev.error === 'string' && ev.error.trim()
              ? ev.error.trim().slice(0, 120)
              : null;
          return {
            timestamp: Math.round(
              sanitizeFiniteNumber(ev.timestamp, 0, Number.MAX_SAFE_INTEGER, 0),
            ),
            action,
            fromCodec: sanitizeShortCodec(ev.fromCodec),
            toCodec,
            reason,
            outcome,
            error,
          };
        })
        .filter((item): item is AdaptiveEncoderSwitchEvent => item !== null)
    : [];

  const lastDecisionAction =
    r.lastDecisionAction === 'keep' ||
    r.lastDecisionAction === 'switch' ||
    r.lastDecisionAction === 'rollback'
      ? r.lastDecisionAction
      : null;

  const lastDecisionReason =
    typeof r.lastDecisionReason === 'string' && r.lastDecisionReason.trim()
      ? r.lastDecisionReason.trim().slice(0, 64)
      : null;

  return {
    availableCandidateCodecs,
    codecQueue,
    initialCodec: sanitizeShortCodec(r.initialCodec),
    currentCodec: sanitizeShortCodec(r.currentCodec),
    bestMeasuredCodec: sanitizeShortCodec(r.bestMeasuredCodec),
    bestMeasuredScore:
      typeof r.bestMeasuredScore === 'number' &&
      Number.isFinite(r.bestMeasuredScore)
        ? sanitizeFiniteNumber(r.bestMeasuredScore, -500, 500, 1)
        : null,
    attemptsUsed: Math.round(sanitizeFiniteNumber(r.attemptsUsed, 0, 100, 0)),
    maxSwitchAttempts: Math.round(
      sanitizeFiniteNumber(r.maxSwitchAttempts, 1, 20, 0),
    ),
    cooldownMs: Math.round(sanitizeFiniteNumber(r.cooldownMs, 0, 300_000, 0)),
    cooldownRemainingMs: Math.round(
      sanitizeFiniteNumber(r.cooldownRemainingMs, 0, 300_000, 0),
    ),
    lockedToBest: Boolean(r.lockedToBest),
    lastDecisionAction,
    lastDecisionReason,
    candidateScores,
    switchHistory,
  };
}

export function sanitizeOriginDiagnostics(
  raw: unknown,
): OriginEncoderTelemetry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const mode =
    r.encoderMode === 'hardware' ||
    r.encoderMode === 'software' ||
    r.encoderMode === 'unknown'
      ? r.encoderMode
      : 'unknown';
  const codec =
    typeof r.codec === 'string' && r.codec.trim().length > 0
      ? r.codec.trim().slice(0, 32)
      : null;
  const limitation =
    typeof r.qualityLimitationReason === 'string' &&
    r.qualityLimitationReason.trim().length > 0
      ? r.qualityLimitationReason.trim().slice(0, 48)
      : null;
  const encoderImplementation =
    typeof r.encoderImplementation === 'string' &&
    r.encoderImplementation.trim().length > 0
      ? r.encoderImplementation.trim().slice(0, 120)
      : null;

  return {
    sourceWidth: sanitizeNullablePositiveInt(r.sourceWidth),
    sourceHeight: sanitizeNullablePositiveInt(r.sourceHeight),
    captureFps: sanitizeNullableNonNegInt(r.captureFps),
    trackSettingsFps: sanitizeNullableNonNegInt(r.trackSettingsFps),
    trackCapabilitiesMaxFps: sanitizeNullableNonNegInt(r.trackCapabilitiesMaxFps),
    trackConstraintsMaxFps: sanitizeNullableNonNegInt(r.trackConstraintsMaxFps),
    mediaSourceFps: sanitizeNullableNonNegInt(r.mediaSourceFps),
    encodedWidth: sanitizeNullablePositiveInt(r.encodedWidth),
    encodedHeight: sanitizeNullablePositiveInt(r.encodedHeight),
    encodeFps: sanitizeNullableNonNegInt(r.encodeFps),
    sentFps: sanitizeNullableNonNegInt(r.sentFps),
    bitrateBps: sanitizeNullableNonNegInt(r.bitrateBps),
    framesDropped: sanitizeNullableNonNegInt(r.framesDropped),
    encodeTimeMs: sanitizeNullableFloat(r.encodeTimeMs, 0, 1000),
    codec,
    encoderMode: mode,
    encoderImplementation,
    qualityLimitationReason: limitation,
    qualityLimitationDurations: sanitizeQualityLimitationDurations(
      r.qualityLimitationDurations,
    ),
    bottleneck: sanitizeOriginBottleneck(r.bottleneck),
    audio: sanitizeOriginAudioTelemetry(r.audio),
    adaptiveEncoder: sanitizeAdaptiveEncoderObservability(r.adaptiveEncoder),
  };
}

function extractHostSecret(req: Request): string {
  const headerSecret = req.headers['x-host-secret'];
  if (typeof headerSecret === 'string' && headerSecret.trim()) {
    return headerSecret.trim();
  }
  if (req.body && typeof req.body === 'object' && 'hostSecret' in req.body) {
    const val = (req.body as { hostSecret?: unknown }).hostSecret;
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return '';
}

function timingSafeMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface AppServerOptions {
  port?: number;
  skipVite?: boolean;
  disableReconcileTimer?: boolean;
  dataDir?: string;
  pixSupabaseAdapter?: PixSupabasePersistenceAdapter;
  onCreateRoom?: (params: {
    roomName: string;
    title: string;
    hostName: string;
    quality: StreamQuality;
    fps: StreamFps;
  }) => Promise<void>;
  onRemoveParticipant?: (params: {
    roomName: string;
    identity: string;
  }) => Promise<void>;
  onProbeLiveKit?: (params: {
    httpUrl: string;
    token: string;
  }) => Promise<LiveKitProbeResult>;
}

const SESSION_COOKIE_NAME = 'bs_session';

function parseCookieValue(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

function extractBearerTokenValue(rawHeader: unknown): string | null {
  if (typeof rawHeader !== 'string') return null;
  const trimmed = rawHeader.trim();
  if (!trimmed) return null;
  const match = /^Bearer\s+(.+)$/i.exec(trimmed);
  if (match && match[1]) {
    const token = match[1].trim();
    return token || null;
  }
  return null;
}

function extractCustomAuthHeaderToken(req: Request): string | null {
  const raw = req.headers['x-blackstream-auth'];
  const headerVal = Array.isArray(raw) ? raw[0] : raw;
  if (typeof headerVal !== 'string') return null;
  const trimmed = headerVal.trim();
  if (!trimmed) return null;
  const bearer = extractBearerTokenValue(trimmed);
  return bearer ?? trimmed;
}

function getRequestAuthCandidates(req: Request): Array<{
  token: string;
  fromBearer: boolean;
}> {
  const candidates: Array<{ token: string; fromBearer: boolean }> = [];
  const seen = new Set<string>();

  const pushCandidate = (token: string | null, fromBearer: boolean) => {
    if (!token || seen.has(token)) return;
    seen.add(token);
    candidates.push({ token, fromBearer });
  };

  // Dedicated app auth header is immune to upstream proxy Authorization rewriting/stripping
  pushCandidate(extractCustomAuthHeaderToken(req), true);
  pushCandidate(extractBearerTokenValue(req.headers.authorization), true);
  pushCandidate(parseCookieValue(req, SESSION_COOKIE_NAME), false);

  return candidates;
}

function getRequestSessionToken(req: Request): {
  token: string | null;
  fromBearer: boolean;
} {
  const candidates = getRequestAuthCandidates(req);
  if (candidates.length > 0) {
    return candidates[0];
  }
  return { token: null, fromBearer: false };
}

function setSessionCookie(
  res: Response,
  token: string,
  options?: { persistent?: boolean; maxAgeSeconds?: number },
): void {
  const persistent = Boolean(options?.persistent);
  const maxAgePart = persistent
    ? `; Max-Age=${options?.maxAgeSeconds ?? 2592000}`
    : '';
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(
      token,
    )}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned${maxAgePart}`,
  );
}

function clearSessionCookie(res: Response): void {
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`,
  );
}

const AUTH_BRIDGE_COOKIE_NAME = 'bs_auth_bridge';
const AUTH_BRIDGE_FALLBACK_SECRET = crypto.randomBytes(32);

function getAuthBridgeSigningKey(): Buffer {
  const envSecret = String(
    process.env.BLACK_STREAM_SESSION_SECRET ||
      process.env.BLACK_STREAM_BOOTSTRAP_SECRET ||
      '',
  ).trim();
  if (envSecret.length >= 16) {
    return crypto
      .createHash('sha256')
      .update(`bs-auth-bridge-v1:${envSecret}`)
      .digest();
  }
  return AUTH_BRIDGE_FALLBACK_SECRET;
}

interface SignedAuthBridgePayload {
  v: 1;
  jti: string;
  uid: string;
  email: string;
  name: string;
  username?: string;
  ec: boolean;
  exp: number;
}

function signAuthBridgeCookieValue(payload: SignedAuthBridgePayload): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getAuthBridgeSigningKey())
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

function verifyAuthBridgeCookieValue(
  raw: string | null,
): SignedAuthBridgePayload | null {
  if (!raw || raw.length > 4096) return null;
  const dotIdx = raw.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= raw.length - 1) return null;
  const body = raw.slice(0, dotIdx);
  const sig = raw.slice(dotIdx + 1);
  const expectedSig = crypto
    .createHmac('sha256', getAuthBridgeSigningKey())
    .update(body)
    .digest('base64url');
  if (!timingSafeMatch(sig, expectedSig)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8'),
    ) as Partial<SignedAuthBridgePayload>;
    if (
      parsed.v !== 1 ||
      typeof parsed.jti !== 'string' ||
      !parsed.jti ||
      typeof parsed.uid !== 'string' ||
      !parsed.uid ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp)
    ) {
      return null;
    }
    if (parsed.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return {
      v: 1,
      jti: parsed.jti,
      uid: parsed.uid,
      email: typeof parsed.email === 'string' ? parsed.email : '',
      name: typeof parsed.name === 'string' && parsed.name ? parsed.name : 'Usuário',
      username: typeof parsed.username === 'string' ? parsed.username : undefined,
      ec: Boolean(parsed.ec),
      exp: Math.floor(parsed.exp),
    };
  } catch {
    return null;
  }
}

function setAuthBridgeCookie(
  res: Response,
  signedValue: string,
  maxAgeSeconds: number,
): void {
  const safeMaxAge = Math.max(60, Math.min(3600, Math.floor(maxAgeSeconds)));
  res.append(
    'Set-Cookie',
    `${AUTH_BRIDGE_COOKIE_NAME}=${encodeURIComponent(
      signedValue,
    )}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${safeMaxAge}`,
  );
}

function clearAuthBridgeCookie(res: Response): void {
  res.append(
    'Set-Cookie',
    `${AUTH_BRIDGE_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=0`,
  );
}

function isTrustedMutationRequest(req: Request, fromBearer: boolean): boolean {
  if (fromBearer) return true;
  if (req.headers['x-requested-with'] === 'BlackStream') return true;
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim().toLowerCase() === DESKTOP_APP_ORIGIN) {
    return true;
  }
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '')
    .toString()
    .split(',')[0]
    .trim();
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      return originHost === host;
    } catch {
      return false;
    }
  }
  return false;
}

export async function createAppServer(options: AppServerOptions = {}): Promise<{
  app: express.Express;
  httpServer: http.Server;
  activeStreams: Map<string, InternalStreamRecord>;
  close: () => Promise<void>;
}> {
  const resolvedDataDir =
    options.dataDir || path.resolve(process.cwd(), '.blackstream-data');
  const accountStore = new AccountStore({ dataDir: options.dataDir });
  const feedbackStore = new FeedbackStore(resolvedDataDir);
  const pixService = new PixService({
    dataDir: options.dataDir,
    supabaseAdapter: options.pixSupabaseAdapter,
  });
  const VISITOR_COOKIE_NAME = 'bs_visitor_id';
  const visitorCookieSecret = crypto
    .createHash('sha256')
    .update(
      `${process.env.BLACK_STREAM_VISITOR_SECRET || process.env.BLACK_STREAM_BOOTSTRAP_SECRET || 'bs-visitor-hmac'}:${resolvedDataDir}`,
    )
    .digest();

  function signVisitorId(rawId: string): string {
    const sig = crypto
      .createHmac('sha256', visitorCookieSecret)
      .update(rawId)
      .digest('hex')
      .slice(0, 24);
    return `${rawId}.${sig}`;
  }

  function verifySignedVisitorId(cookieVal: string | null): string | null {
    if (!cookieVal) return null;
    const dot = cookieVal.indexOf('.');
    if (dot <= 0) return null;
    const rawId = cookieVal.slice(0, dot);
    const sig = cookieVal.slice(dot + 1);
    if (!/^[a-f0-9]{16,40}$/i.test(rawId) || !/^[a-f0-9]{24}$/i.test(sig)) {
      return null;
    }
    const expected = signVisitorId(rawId).slice(dot + 1);
    try {
      return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
        ? rawId
        : null;
    } catch {
      return null;
    }
  }

  function computeVisitorAntiAbuseHash(req: Request): string {
    const forwarded = String(req.headers['x-forwarded-for'] || '')
      .split(',')[0]
      .trim();
    const ip = forwarded || req.ip || req.socket.remoteAddress || 'unknown';
    const ua = String(req.headers['user-agent'] || '').slice(0, 160);
    return crypto
      .createHmac('sha256', visitorCookieSecret)
      .update(`${ip}|${ua}`)
      .digest('hex')
      .slice(0, 32);
  }

  function getOrIssueVisitorId(req: Request, res: Response, issueIfMissing: boolean): string | null {
    const existing = verifySignedVisitorId(
      parseCookieValue(req, VISITOR_COOKIE_NAME),
    );
    if (existing) return existing;
    if (!issueIfMissing) return null;
    const freshId = crypto.randomBytes(12).toString('hex');
    const signed = signVisitorId(freshId);
    res.append(
      'Set-Cookie',
      `${VISITOR_COOKIE_NAME}=${encodeURIComponent(
        signed,
      )}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=31536000`,
    );
    return freshId;
  }

  const activeStreams = new Map<string, InternalStreamRecord>();
  // Tombstones for intentionally ended streams so stray heartbeats/rejoins can never resurrect them
  const recentlyEndedRooms = new Map<string, number>();
  const sseClients = new Set<StreamSseClient>();
  // Authenticated P2P signaling relay rooms keyed by high-entropy channelId -> (peerId -> WebSocket)
  const p2pRelayRooms = new Map<string, Map<string, WebSocket>>();

  const guestSessionManager = new GuestStreamSessionManager();
  const inviteRateLimiter = new InviteBruteForceLimiter({
    maxFailures: 8,
    windowMs: 5 * 60 * 1000,
  });

  function resolveGuestStreamSession(req: Request): GuestStreamSession | null {
    const rawHeader = req.headers[GUEST_STREAM_HEADER_NAME];
    const headerToken =
      typeof rawHeader === 'string'
        ? rawHeader.trim()
        : Array.isArray(rawHeader) && typeof rawHeader[0] === 'string'
          ? rawHeader[0].trim()
          : null;
    if (headerToken) {
      const fromHeader = guestSessionManager.verifySignedToken(headerToken);
      if (fromHeader) return fromHeader;
    }
    const rawCookie = parseCookieValue(req, GUEST_STREAM_COOKIE_NAME);
    return guestSessionManager.verifySignedToken(rawCookie);
  }

  function getOrIssueGuestStreamSessionWithToken(
    req: Request,
    res: Response,
  ): { session: GuestStreamSession; signedToken: string } {
    const existing = resolveGuestStreamSession(req);
    if (existing) {
      const existingToken =
        guestSessionManager.signExistingSession(existing.guestSessionId) || '';
      if (existingToken) {
        return { session: existing, signedToken: existingToken };
      }
    }
    const { session, signedToken } = guestSessionManager.issueSession();
    res.append('Set-Cookie', guestSessionManager.buildSetCookieHeader(signedToken));
    return { session, signedToken };
  }

  function getOrIssueGuestStreamSession(
    req: Request,
    res: Response,
  ): GuestStreamSession {
    return getOrIssueGuestStreamSessionWithToken(req, res).session;
  }

  function isGuestInviteExpired(stream: InternalStreamRecord, now = Date.now()): boolean {
    return (
      stream.streamMode === 'guest-private' &&
      stream.inviteExpiresAt !== null &&
      now > stream.inviteExpiresAt
    );
  }

  function isPrincipalAuthorizedForGuestStream(
    stream: InternalStreamRecord,
    principalKey: string,
    now = Date.now(),
  ): boolean {
    if (stream.streamMode !== 'guest-private') return false;
    const hostKey = getStreamHostPrincipalKey(stream);
    if (principalKey === hostKey) return true;
    if (stream.inviteRevoked || isGuestInviteExpired(stream, now)) return false;
    if (stream.revokedPrincipalKeys.has(principalKey)) return false;
    const grant = stream.authorizedGuestGrants.get(principalKey);
    if (!grant) return false;
    return grant.inviteVersion === stream.inviteVersion;
  }

  function collectActiveInviteCodes(): Set<string> {
    const used = new Set<string>();
    for (const s of activeStreams.values()) {
      if (s.inviteCode) used.add(s.inviteCode);
    }
    return used;
  }

  const feedbackLikeAttempts = new Map<string, { count: number; resetAt: number }>();
  const wsClientsByUser = new Map<string, Set<WebSocket>>();
  const pixWatchersByChargeId = new Map<string, Set<WebSocket>>();
  const legacyMigrateAttempts = new Map<string, { count: number; resetAt: number }>();

  function sendSseToClient(client: StreamSseClient, event: StreamServerEvent): void {
    try {
      client.res.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  }

  async function getAuthorizedStreamListForUser(
    auth: RequestAuthContext,
  ): Promise<PublicStream[]> {
    const { ok: friendListLookupOk, friendIds } =
      await getAcceptedFriendIdsForUserWithStatus(auth, accountStore);
    const principalKey = `u:${auth.userId}`;
    const now = Date.now();
    const list: PublicStream[] = [];
    for (const stream of activeStreams.values()) {
      if (!stream.isLiveConfirmed) continue;
      if (stream.streamMode === 'guest-private') {
        if (isPrincipalAuthorizedForGuestStream(stream, principalKey, now)) {
          list.push(toPublicStream(stream, principalKey));
        }
        continue;
      }
      if (stream.isPrivate) continue;
      if (stream.revokedUserIds.has(auth.userId)) continue;
      if (stream.hostUserId === auth.userId || friendIds.has(stream.hostUserId)) {
        list.push(toPublicStream(stream, principalKey));
        continue;
      }
      // If the viewer's bulk friend-list lookup could not run authoritatively (e.g., viewer
      // authenticated via bs_auth_bridge without a cached token or transient PostgREST error),
      // verify the exact friendship pair using the active host's verified Supabase token
      // (RLS policy `friendships_select_participant` allows either participant to read the row).
      if (!friendListLookupOk && stream.hostSupabaseToken) {
        const isAcceptedFriend = await canUserAccessHostStream(
          auth,
          stream.hostUserId,
          accountStore,
          {
            bypassCache: false,
            fallbackSupabaseToken: stream.hostSupabaseToken,
          },
        );
        if (isAcceptedFriend) {
          list.push(toPublicStream(stream, principalKey));
        }
      }
    }
    list.sort((a, b) => b.startedAt - a.startedAt);
    return list;
  }

  function getAuthorizedStreamListForGuest(
    guestSession: GuestStreamSession,
  ): PublicStream[] {
    const principalKey = `g:${guestSession.guestSessionId}`;
    const now = Date.now();
    const list: PublicStream[] = [];
    for (const stream of activeStreams.values()) {
      if (!stream.isLiveConfirmed) continue;
      if (stream.streamMode !== 'guest-private') continue;
      if (isPrincipalAuthorizedForGuestStream(stream, principalKey, now)) {
        list.push(toPublicStream(stream, principalKey));
      }
    }
    list.sort((a, b) => b.startedAt - a.startedAt);
    return list;
  }

  function pushStreamEventToPrincipal(
    principalKey: string,
    stream: InternalStreamRecord,
    eventType: 'stream:started' | 'stream:updated',
  ): void {
    if (!stream.isLiveConfirmed) return;
    const publicStream = toPublicStream(stream, principalKey);
    for (const client of Array.from(sseClients)) {
      if (client.principalKey === principalKey) {
        client.visibleRooms.add(stream.roomName);
        sendSseToClient(client, { type: eventType, stream: publicStream });
      }
    }
  }

  async function broadcastStreamEventForRecord(
    stream: InternalStreamRecord,
    eventType: 'stream:started' | 'stream:updated',
  ): Promise<void> {
    if (sseClients.size === 0) return;
    if (!stream.isLiveConfirmed) return;

    const now = Date.now();
    const clients = Array.from(sseClients);

    if (stream.streamMode === 'guest-private') {
      for (const client of clients) {
        if (!sseClients.has(client)) continue;
        const allowed = isPrincipalAuthorizedForGuestStream(
          stream,
          client.principalKey,
          now,
        );
        if (allowed) {
          client.visibleRooms.add(stream.roomName);
          sendSseToClient(client, {
            type: eventType,
            stream: toPublicStream(stream, client.principalKey),
          });
        } else if (client.visibleRooms.has(stream.roomName)) {
          client.visibleRooms.delete(stream.roomName);
          sendSseToClient(client, {
            type: 'stream:ended',
            roomName: stream.roomName,
          });
        }
      }
      return;
    }

    if (stream.isPrivate) return;
    await Promise.all(
      clients.map(async (client) => {
        if (!sseClients.has(client)) return;
        if (!client.auth) {
          if (client.visibleRooms.has(stream.roomName)) {
            client.visibleRooms.delete(stream.roomName);
            sendSseToClient(client, {
              type: 'stream:ended',
              roomName: stream.roomName,
            });
          }
          return;
        }
        const allowed =
          !stream.revokedUserIds.has(client.auth.userId) &&
          (await canUserAccessHostStream(
            client.auth,
            stream.hostUserId,
            accountStore,
            {
              bypassCache: false,
              fallbackSupabaseToken: stream.hostSupabaseToken,
            },
          ));
        if (allowed) {
          client.visibleRooms.add(stream.roomName);
          sendSseToClient(client, {
            type: eventType,
            stream: toPublicStream(stream, client.principalKey),
          });
        } else if (client.visibleRooms.has(stream.roomName)) {
          client.visibleRooms.delete(stream.roomName);
          sendSseToClient(client, {
            type: 'stream:ended',
            roomName: stream.roomName,
          });
        }
      }),
    );
  }

  function broadcastStreamEnded(roomName: string): void {
    for (const client of Array.from(sseClients)) {
      if (client.visibleRooms.has(roomName)) {
        client.visibleRooms.delete(roomName);
        sendSseToClient(client, { type: 'stream:ended', roomName });
      }
    }
  }

  async function syncSseVisibilityForNewFriendship(
    userIdA: string,
    userIdB: string,
  ): Promise<void> {
    invalidateFriendshipCacheForPair(userIdA, userIdB);
    for (const stream of activeStreams.values()) {
      if (
        !stream.isLiveConfirmed ||
        stream.streamMode !== 'friends' ||
        stream.isPrivate
      ) {
        continue;
      }
      if (stream.hostUserId === userIdA) {
        stream.revokedUserIds.delete(userIdB);
        stream.revokedPrincipalKeys.delete(`u:${userIdB}`);
        pushStreamEventToPrincipal(`u:${userIdB}`, stream, 'stream:started');
      } else if (stream.hostUserId === userIdB) {
        stream.revokedUserIds.delete(userIdA);
        stream.revokedPrincipalKeys.delete(`u:${userIdA}`);
        pushStreamEventToPrincipal(`u:${userIdA}`, stream, 'stream:started');
      }
    }
  }

  async function revokeViewerFromStream(
    stream: InternalStreamRecord,
    viewerIdentity: string,
    viewerUserId: string,
    reason = 'Seu acesso a esta transmissão foi encerrado porque vocês não são mais amigos.',
    principalType: 'user' | 'guest' = 'user',
  ): Promise<void> {
    const principalKey =
      principalType === 'guest' ? `g:${viewerUserId}` : `u:${viewerUserId}`;
    if (principalType === 'user') {
      stream.revokedUserIds.add(viewerUserId);
    }
    stream.revokedPrincipalKeys.add(principalKey);
    stream.authorizedGuestGrants.delete(principalKey);
    stream.activeViewerIdentities.delete(viewerIdentity);
    stream.activeViewersByIdentity.delete(viewerIdentity);
    stream.viewerCount = stream.activeViewerIdentities.size;

    // 1. P2P revocation: drop viewer signaling socket & instruct host to close RTCPeerConnection
    if (stream.transport === 'p2p' && stream.p2pChannelId) {
      const roomPeers = p2pRelayRooms.get(stream.p2pChannelId);
      if (roomPeers) {
        const viewerWs = roomPeers.get(viewerIdentity);
        if (viewerWs) {
          roomPeers.delete(viewerIdentity);
          if (viewerWs.readyState === WebSocket.OPEN) {
            try {
              viewerWs.send(
                JSON.stringify({
                  type: 'p2p:revoked',
                  roomName: stream.roomName,
                  error: reason,
                }),
              );
              viewerWs.close(4003, 'Access revoked');
            } catch {
              // ignore socket error
            }
          }
        }
        const hostByePayload = JSON.stringify({
          type: 'p2p:signal',
          envelope: {
            kind: 'peer-bye',
            revoked: true,
            reason,
            roomName: stream.roomName,
            channelId: stream.p2pChannelId,
            fromPeerId: viewerIdentity,
            fromRole: 'viewer',
            sentAt: Date.now(),
          },
        });
        for (const [otherPeerId, otherWs] of roomPeers.entries()) {
          if (otherPeerId !== viewerIdentity && otherWs.readyState === WebSocket.OPEN) {
            try {
              otherWs.send(hostByePayload);
            } catch {
              // ignore socket error
            }
          }
        }
      }
    }

    // 2. LiveKit revocation: actively evict the participant from the LiveKit room
    if (stream.transport === 'livekit') {
      if (options.onRemoveParticipant) {
        try {
          await options.onRemoveParticipant({
            roomName: stream.roomName,
            identity: viewerIdentity,
          });
        } catch {
          // ignore test hook error
        }
      } else {
        const roomService = createRoomServiceClient();
        if (roomService) {
          try {
            await roomService.removeParticipant(stream.roomName, viewerIdentity);
          } catch {
            // Participant may already have disconnected
          }
        }
      }
    }

    // 3. SSE revocation: notify viewer client immediately & hide stream from their list
    for (const client of Array.from(sseClients)) {
      if (client.principalKey === principalKey) {
        sendSseToClient(client, {
          type: 'stream:revoked',
          roomName: stream.roomName,
          reason,
        });
        if (client.visibleRooms.has(stream.roomName)) {
          client.visibleRooms.delete(stream.roomName);
          sendSseToClient(client, {
            type: 'stream:ended',
            roomName: stream.roomName,
          });
        }
      }
    }

    if (stream.isLiveConfirmed && (stream.streamMode === 'guest-private' || !stream.isPrivate)) {
      void broadcastStreamEventForRecord(stream, 'stream:updated');
    }
  }

  async function revokeAllGuestViewersForStream(
    stream: InternalStreamRecord,
    reason: string,
  ): Promise<number> {
    const hostKey = getStreamHostPrincipalKey(stream);
    const viewersToRevoke = Array.from(stream.activeViewersByIdentity.values()).filter(
      (v) => v.principalKey !== hostKey,
    );
    const grantKeysToNotify = Array.from(stream.authorizedGuestGrants.keys()).filter(
      (k) => k !== hostKey,
    );

    stream.authorizedGuestGrants.clear();
    for (const key of grantKeysToNotify) {
      stream.revokedPrincipalKeys.add(key);
    }

    for (const viewer of viewersToRevoke) {
      await revokeViewerFromStream(
        stream,
        viewer.viewerIdentity,
        viewer.userId,
        reason,
        viewer.principalType,
      );
    }

    // Notify any SSE viewers who had a grant even if not currently mounted in WatchView
    for (const client of Array.from(sseClients)) {
      if (
        client.principalKey !== hostKey &&
        (grantKeysToNotify.includes(client.principalKey) ||
          client.visibleRooms.has(stream.roomName))
      ) {
        sendSseToClient(client, {
          type: 'stream:revoked',
          roomName: stream.roomName,
          reason,
        });
        if (client.visibleRooms.has(stream.roomName)) {
          client.visibleRooms.delete(stream.roomName);
          sendSseToClient(client, {
            type: 'stream:ended',
            roomName: stream.roomName,
          });
        }
      }
    }

    return viewersToRevoke.length;
  }

  async function revokeStreamAccessBetweenUsers(
    userIdA: string,
    userIdB: string,
  ): Promise<void> {
    if (!userIdA || !userIdB || userIdA === userIdB) return;
    invalidateFriendshipCacheForPair(userIdA, userIdB);
    const reason =
      'Seu acesso a esta transmissão foi encerrado porque a amizade foi removida.';

    for (const stream of Array.from(activeStreams.values())) {
      if (stream.streamMode !== 'friends') continue;
      const targetViewerUserId =
        stream.hostUserId === userIdA
          ? userIdB
          : stream.hostUserId === userIdB
            ? userIdA
            : null;
      if (!targetViewerUserId) continue;

      stream.revokedUserIds.add(targetViewerUserId);
      stream.revokedPrincipalKeys.add(`u:${targetViewerUserId}`);

      // Revoke all active viewer sessions of the removed friend in this stream
      const matchingViewers = Array.from(
        stream.activeViewersByIdentity.values(),
      ).filter((v) => v.principalType === 'user' && v.userId === targetViewerUserId);

      if (matchingViewers.length > 0) {
        for (const viewer of matchingViewers) {
          await revokeViewerFromStream(
            stream,
            viewer.viewerIdentity,
            targetViewerUserId,
            reason,
            'user',
          );
        }
      } else {
        // Even if not currently watching, immediately hide the stream from their SSE list
        for (const client of Array.from(sseClients)) {
          if (client.auth?.userId === targetViewerUserId) {
            if (client.visibleRooms.has(stream.roomName)) {
              client.visibleRooms.delete(stream.roomName);
              sendSseToClient(client, {
                type: 'stream:ended',
                roomName: stream.roomName,
              });
            }
          }
        }
      }
    }
  }

  async function verifyP2pTicketAccess(
    ticket: P2PSignalingTicketPayload,
    stream: InternalStreamRecord,
    bypassCache: boolean,
  ): Promise<{ allowed: boolean; reason?: string }> {
    if (
      stream.transport !== 'p2p' ||
      stream.p2pChannelId !== ticket.channelId ||
      !ticket.userId
    ) {
      return {
        allowed: false,
        reason: 'Acesso à sinalização P2P não autorizado.',
      };
    }

    if (stream.streamMode === 'guest-private') {
      if (ticket.role === 'host') {
        const hostMatches =
          stream.hostAuthSource === 'guest'
            ? ticket.principalType === 'guest' &&
              Boolean(stream.hostGuestSessionId) &&
              ticket.userId === stream.hostGuestSessionId &&
              ticket.peerId === stream.hostIdentity &&
              guestSessionManager.hasSession(stream.hostGuestSessionId!)
            : ticket.principalType === 'user' &&
              Boolean(stream.hostUserId) &&
              ticket.userId === stream.hostUserId &&
              ticket.peerId === stream.hostIdentity;
        if (!hostMatches) {
          return {
            allowed: false,
            reason: 'Apenas o criador desta Live privada pode operar como transmissor.',
          };
        }
        return { allowed: true };
      }

      if (stream.inviteRevoked || isGuestInviteExpired(stream)) {
        return {
          allowed: false,
          reason: stream.inviteRevoked
            ? 'O convite desta Live privada foi revogado pelo transmissor.'
            : 'O convite desta Live privada expirou.',
        };
      }

      const principalType = ticket.principalType === 'guest' ? 'guest' : 'user';
      const principalKey =
        principalType === 'guest' ? `g:${ticket.userId}` : `u:${ticket.userId}`;
      const hostKey = getStreamHostPrincipalKey(stream);

      if (principalKey === hostKey) {
        return { allowed: true };
      }

      if (stream.revokedPrincipalKeys.has(principalKey)) {
        return {
          allowed: false,
          reason: 'Seu acesso a esta Live privada foi revogado.',
        };
      }

      const grant = stream.authorizedGuestGrants.get(principalKey);
      if (
        !grant ||
        grant.inviteVersion !== stream.inviteVersion ||
        ticket.inviteVersion !== stream.inviteVersion
      ) {
        return {
          allowed: false,
          reason: 'Convite inválido ou revogado para esta Live privada.',
        };
      }

      const viewerRecord = stream.activeViewersByIdentity.get(ticket.peerId);
      if (viewerRecord && viewerRecord.principalKey !== principalKey) {
        return {
          allowed: false,
          reason: 'Identidade de espectador incompatível.',
        };
      }

      return { allowed: true };
    }

    // Friends-only stream: NEVER allow guest principals
    if (ticket.principalType === 'guest') {
      return {
        allowed: false,
        reason: 'Visitantes não têm acesso a transmissões exclusivas de amigos.',
      };
    }

    if (ticket.role === 'host') {
      if (
        ticket.userId !== stream.hostUserId ||
        ticket.peerId !== stream.hostIdentity
      ) {
        return {
          allowed: false,
          reason: 'Apenas o transmissor pode operar como host desta sala.',
        };
      }
      return { allowed: true };
    }

    if (stream.revokedUserIds.has(ticket.userId)) {
      return {
        allowed: false,
        reason:
          'Seu acesso a esta transmissão foi revogado porque a amizade foi removida.',
      };
    }

    const viewerRecord = stream.activeViewersByIdentity.get(ticket.peerId);
    if (viewerRecord && viewerRecord.userId !== ticket.userId) {
      return {
        allowed: false,
        reason: 'Identidade de espectador incompatível.',
      };
    }

    const authSource =
      viewerRecord?.authSource === 'local' || viewerRecord?.authSource === 'supabase'
        ? viewerRecord.authSource
        : stream.hostAuthSource === 'supabase'
          ? 'supabase'
          : 'local';
    const friendshipCheck = await areUsersAcceptedFriendsServerSideWithStatus(
      ticket.userId,
      stream.hostUserId,
      authSource,
      accountStore,
      {
        bypassCache,
        supabaseToken: viewerRecord?.supabaseToken ?? stream.hostSupabaseToken,
        fallbackSupabaseToken: stream.hostSupabaseToken,
      },
    );
    // Fail-closed for initial joins / unadmitted peers; for already-admitted active viewers
    // sending signaling messages, tolerate only brief transient auth lookup errors up to
    // MAX_TRANSIENT_AUTH_GRACE_MS (5 min) — never treat persistent auth failure as permanent access.
    const now = Date.now();
    let isAllowed = false;
    if (friendshipCheck.ok) {
      isAllowed = friendshipCheck.allowed;
      if (viewerRecord && friendshipCheck.allowed) {
        viewerRecord.authFailureSince = null;
        viewerRecord.lastFriendshipVerifiedAt = now;
      }
    } else if (viewerRecord && !bypassCache) {
      const failureSince = viewerRecord.authFailureSince ?? now;
      viewerRecord.authFailureSince = failureSince;
      isAllowed = now - failureSince <= MAX_TRANSIENT_AUTH_GRACE_MS;
    }

    if (!isAllowed) {
      if (friendshipCheck.ok && !friendshipCheck.allowed) {
        stream.revokedUserIds.add(ticket.userId);
        stream.revokedPrincipalKeys.add(`u:${ticket.userId}`);
      }
      return {
        allowed: false,
        reason: friendshipCheck.ok
          ? 'Esta transmissão é exclusiva para amigos aceitos do transmissor.'
          : 'Não foi possível revalidar sua permissão de acesso à transmissão.',
      };
    }

    return { allowed: true };
  }

  async function endAndCleanupStream(
    roomName: string,
    endOptions?: { intentional?: boolean },
  ): Promise<void> {
    if (endOptions?.intentional) {
      recentlyEndedRooms.set(roomName, Date.now());
    }
    const existing = activeStreams.get(roomName);
    if (!existing) return;

    activeStreams.delete(roomName);
    broadcastStreamEnded(roomName);

    if (existing.transport === 'p2p' && existing.p2pChannelId) {
      const relayPeers = p2pRelayRooms.get(existing.p2pChannelId);
      if (relayPeers) {
        const endedPayload = JSON.stringify({
          type: 'p2p:signal',
          envelope: {
            kind: 'room-ended',
            roomName: existing.roomName,
            channelId: existing.p2pChannelId,
            fromPeerId: existing.hostIdentity,
            fromRole: 'host',
            sentAt: Date.now(),
          },
        });
        for (const [peerId, peerWs] of relayPeers.entries()) {
          if (peerWs.readyState === WebSocket.OPEN) {
            try {
              peerWs.send(endedPayload);
              if (peerId !== existing.hostIdentity) {
                peerWs.close(4004, 'Stream ended');
              }
            } catch {
              // ignore transient socket error
            }
          }
        }
        p2pRelayRooms.delete(existing.p2pChannelId);
      }
      return;
    }

    if (options.onRemoveParticipant) {
      for (const viewerIdentity of existing.activeViewerIdentities) {
        try {
          await options.onRemoveParticipant({
            roomName,
            identity: viewerIdentity,
          });
        } catch {
          // ignore test hook error
        }
      }
      return;
    }

    const roomService = createRoomServiceClient();
    if (roomService) {
      try {
        await roomService.deleteRoom(roomName);
      } catch {
        // Room may already be closed or empty on LiveKit Cloud
      }
    }
  }

  async function reconcileActiveStreams(): Promise<void> {
    const now = Date.now();
    // Prune expired intentional-end tombstones
    for (const [endedRoom, endedAt] of recentlyEndedRooms.entries()) {
      if (now - endedAt > RECENTLY_ENDED_ROOM_TTL_MS) {
        recentlyEndedRooms.delete(endedRoom);
      }
    }
    if (activeStreams.size === 0) return;

    const roomService = createRoomServiceClient();

    for (const [roomName, stream] of Array.from(activeStreams.entries())) {
      // Clean up unconfirmed streams that never finished publishing within 25s
      if (!stream.isLiveConfirmed && now - stream.startedAt > 25_000) {
        await endAndCleanupStream(roomName);
        continue;
      }

      if (stream.streamMode === 'guest-private') {
        // Enforce guest invite expiration & revocation for active viewers
        if (
          stream.activeViewersByIdentity.size > 0 &&
          (stream.inviteRevoked || isGuestInviteExpired(stream, now))
        ) {
          await revokeAllGuestViewersForStream(
            stream,
            stream.inviteRevoked
              ? 'O convite desta Live privada foi revogado pelo transmissor.'
              : 'O convite desta Live privada expirou.',
          );
        }
      } else if (stream.activeViewersByIdentity.size > 0) {
        // Server-authoritative periodic re-verification of active viewers' friendships
        // (ensures unfriend revocations made directly in Supabase Postgres also disconnect active viewers)
        for (const viewer of Array.from(stream.activeViewersByIdentity.values())) {
          if (viewer.principalType !== 'user' || viewer.authSource === 'guest') {
            await revokeViewerFromStream(
              stream,
              viewer.viewerIdentity,
              viewer.userId,
              'Visitantes não têm acesso a transmissões exclusivas de amigos.',
              viewer.principalType,
            );
            continue;
          }
          const friendshipCheck = await areUsersAcceptedFriendsServerSideWithStatus(
            viewer.userId,
            stream.hostUserId,
            viewer.authSource,
            accountStore,
            {
              bypassCache: true,
              supabaseToken: viewer.supabaseToken ?? stream.hostSupabaseToken,
              fallbackSupabaseToken: stream.hostSupabaseToken,
            },
          );
          // Authoritative result: update verification timestamp or immediately evict on unfriend.
          // Transient lookup errors (!ok): tolerate ONLY up to MAX_TRANSIENT_AUTH_GRACE_MS (5 min),
          // then fail closed so auth errors are never treated as permanent authorization.
          if (friendshipCheck.ok) {
            if (friendshipCheck.allowed) {
              viewer.authFailureSince = null;
              viewer.lastFriendshipVerifiedAt = now;
            } else {
              await revokeViewerFromStream(
                stream,
                viewer.viewerIdentity,
                viewer.userId,
                'Seu acesso a esta transmissão foi encerrado porque a amizade foi removida.',
                'user',
              );
            }
          } else {
            const failureSince = viewer.authFailureSince ?? now;
            viewer.authFailureSince = failureSince;
            if (now - failureSince > MAX_TRANSIENT_AUTH_GRACE_MS) {
              await revokeViewerFromStream(
                stream,
                viewer.viewerIdentity,
                viewer.userId,
                'Não foi possível revalidar sua permissão de acesso à transmissão.',
                'user',
              );
            }
          }
        }
      }

      const inReconnectGrace =
        stream.hostDisconnectedAt !== null &&
        now - stream.hostDisconnectedAt <= HOST_RECONNECT_GRACE_MS;

      const isStale =
        now - stream.lastHeartbeatAt > HEARTBEAT_TTL_MS && !inReconnectGrace;

      // P2P streams do not have a LiveKit room; manage liveness via heartbeat TTL
      if (stream.transport === 'p2p') {
        if (isStale) {
          await endAndCleanupStream(roomName);
        }
        continue;
      }

      if (roomService) {
        try {
          const participants = await roomService.listParticipants(roomName);
          const hostPresent = participants.some(
            (p) => p.identity === stream.hostIdentity,
          );

          if (hostPresent) {
            stream.hostDisconnectedAt = null;
          }

          if (
            !hostPresent &&
            !inReconnectGrace &&
            (isStale || now - stream.startedAt > 25_000)
          ) {
            await endAndCleanupStream(roomName);
            continue;
          }

          const realViewerCount = participants.filter(
            (p) => p.identity !== stream.hostIdentity,
          ).length;

          if (
            stream.isLiveConfirmed &&
            !stream.isPrivate &&
            stream.viewerCount !== realViewerCount
          ) {
            stream.viewerCount = realViewerCount;
            void broadcastStreamEventForRecord(stream, 'stream:updated');
          } else if (stream.isLiveConfirmed) {
            stream.viewerCount = realViewerCount;
          }
        } catch {
          // Room not found on LiveKit or transient RPC error
          if (isStale) {
            await endAndCleanupStream(roomName);
          }
        }
      } else if (isStale) {
        await endAndCleanupStream(roomName);
      }
    }
  }

  const bridgeTokensByJti = new Map<
    string,
    { supabaseToken: string; expSec: number }
  >();
  const revokedBridgeJtis = new Map<string, number>();

  function pruneAuthBridgeMaps(): void {
    const nowSec = Math.floor(Date.now() / 1000);
    if (bridgeTokensByJti.size > 500) {
      for (const [k, v] of bridgeTokensByJti.entries()) {
        if (v.expSec <= nowSec) bridgeTokensByJti.delete(k);
      }
    }
    if (revokedBridgeJtis.size > 500) {
      for (const [k, expSec] of revokedBridgeJtis.entries()) {
        if (expSec <= nowSec) revokedBridgeJtis.delete(k);
      }
    }
  }

  function issueAuthBridgeForVerifiedIdentity(
    res: Response,
    identity: VerifiedSupabaseIdentity,
    supabaseToken: string,
  ): void {
    pruneAuthBridgeMaps();
    const nowSec = Math.floor(Date.now() / 1000);
    const tokenExp =
      identity.expiresAtSeconds ?? readJwtExpSeconds(supabaseToken) ?? nowSec + 3600;
    const boundedExp = Math.min(tokenExp, nowSec + 3600);
    const remainingSec = Math.max(60, boundedExp - nowSec);
    const jti = crypto.randomBytes(12).toString('hex');

    bridgeTokensByJti.set(jti, {
      supabaseToken,
      expSec: boundedExp,
    });

    const signed = signAuthBridgeCookieValue({
      v: 1,
      jti,
      uid: identity.id,
      email: identity.email || '',
      name: identity.name || 'Usuário',
      username: identity.username,
      ec: identity.emailConfirmed,
      exp: boundedExp,
    });
    setAuthBridgeCookie(res, signed, remainingSec);
  }

  function revokeAuthBridgeFromRequest(
    req: Request,
    res: Response,
    emitClearCookie = true,
  ): void {
    const rawCookie = parseCookieValue(req, AUTH_BRIDGE_COOKIE_NAME);
    const parsed = verifyAuthBridgeCookieValue(rawCookie);
    if (parsed) {
      bridgeTokensByJti.delete(parsed.jti);
      revokedBridgeJtis.set(parsed.jti, parsed.exp);
    }
    if (emitClearCookie) {
      clearAuthBridgeCookie(res);
    }
  }

  function resolveAuthBridgeContext(req: Request): RequestAuthContext | null {
    const rawCookie = parseCookieValue(req, AUTH_BRIDGE_COOKIE_NAME);
    const parsed = verifyAuthBridgeCookieValue(rawCookie);
    if (!parsed) return null;
    if (revokedBridgeJtis.has(parsed.jti)) return null;

    accountStore.upsertSupabaseShadowUser({
      id: parsed.uid,
      email: parsed.email,
      name: parsed.name,
      username: parsed.username,
    });

    const cachedTok = bridgeTokensByJti.get(parsed.jti);
    const nowSec = Math.floor(Date.now() / 1000);
    const supabaseToken =
      cachedTok && cachedTok.expSec > nowSec ? cachedTok.supabaseToken : undefined;

    return {
      userId: parsed.uid,
      email: parsed.email || null,
      source: 'supabase',
      supabaseToken,
      emailConfirmed: parsed.ec,
    };
  }

  async function resolveRequestAuthContext(
    req: Request,
  ): Promise<RequestAuthContext | null> {
    const candidates = getRequestAuthCandidates(req);

    const explicitCustomToken = extractCustomAuthHeaderToken(req);
    for (const { token, fromBearer } of candidates) {
      const localUserId = accountStore.verifySessionToken(token);
      if (localUserId) {
        const localUser = accountStore.getUserById(localUserId);
        return {
          userId: localUserId,
          email: localUser?.email ?? null,
          source: 'local',
        };
      }
      if (fromBearer) {
        const supaUser = await verifySupabaseAccessToken(token);
        if (supaUser) {
          accountStore.upsertSupabaseShadowUser(supaUser);
          return {
            userId: supaUser.id,
            email: supaUser.email || null,
            source: 'supabase',
            supabaseToken: token,
            emailConfirmed: supaUser.emailConfirmed,
          };
        }
      }
    }

    // If the caller explicitly sent X-BlackStream-Auth with an invalid/revoked token,
    // never fall back to a stale HttpOnly cookie from a previous account (e.g. ADM).
    if (explicitCustomToken) {
      return null;
    }

    // Verified HttpOnly Supabase auth bridge fallback when upstream proxies
    // strip or rewrite Authorization headers in production.
    return resolveAuthBridgeContext(req);
  }

  async function resolveRequestUserId(req: Request): Promise<string | null> {
    const ctx = await resolveRequestAuthContext(req);
    return ctx?.userId ?? null;
  }

  function sendWsEvent(ws: WebSocket, event: RealtimeServerEvent): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(event));
    } catch {
      // ignore transient socket error
    }
  }

  function pushToUser(userId: string, event: RealtimeServerEvent): void {
    const sockets = wsClientsByUser.get(userId);
    if (!sockets || sockets.size === 0) return;
    for (const ws of sockets) {
      sendWsEvent(ws, event);
    }
  }

  function broadcastPresenceChange(userId: string): void {
    const friendIds = accountStore.getFriendIds(userId);
    const selfPresence = accountStore.getVisiblePresenceForViewer(userId, userId);
    const now = Date.now();
    pushToUser(userId, {
      type: 'presence:update',
      userId,
      presenceStatus: selfPresence,
      isOnline: selfPresence !== 'offline',
      lastSeenAt: selfPresence !== 'offline' ? now : null,
    });
    for (const fid of friendIds) {
      const visible = accountStore.getVisiblePresenceForViewer(userId, fid);
      pushToUser(fid, {
        type: 'presence:update',
        userId,
        presenceStatus: visible,
        isOnline: visible !== 'offline',
        lastSeenAt: visible !== 'offline' ? now : null,
      });
    }
  }

  function pushPixChargeUpdate(
    charge: import('./src/shared/types.ts').PixChargePublic,
    ownerUserId?: string | null,
  ): void {
    const evt: RealtimeServerEvent = { type: 'pix:charge-updated', charge };
    const watchers = pixWatchersByChargeId.get(charge.id);
    if (watchers) {
      for (const ws of watchers) {
        sendWsEvent(ws, evt);
      }
    }
    if (ownerUserId) {
      pushToUser(ownerUserId, evt);
    }
  }

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  const allowedCorsOrigins = buildAllowedCorsOrigins();

  app.use((req, res, next) => {
    res.setHeader('Permissions-Policy', 'display-capture=(self)');

    if (req.path.startsWith('/api/')) {
      res.append('Vary', 'Origin');
      const originHeader = req.headers.origin;
      if (originHeader) {
        const reqHost = String(
          req.headers['x-forwarded-host'] || req.headers.host || '',
        );
        const check = isOriginAllowedForHost(
          originHeader,
          reqHost,
          allowedCorsOrigins,
        );
        if (check.allowed && check.normalizedOrigin) {
          res.setHeader('Access-Control-Allow-Origin', check.normalizedOrigin);
          res.setHeader('Access-Control-Allow-Credentials', 'true');
          res.setHeader(
            'Access-Control-Allow-Methods',
            'GET, POST, PUT, PATCH, DELETE, OPTIONS',
          );
          res.setHeader(
            'Access-Control-Allow-Headers',
            'Content-Type, Authorization, X-BlackStream-Auth, X-Guest-Stream-Session, X-Requested-With, X-Host-Secret, Accept, Cache-Control',
          );
          res.setHeader('Access-Control-Max-Age', '600');
          if (req.method === 'OPTIONS') {
            res.status(204).end();
            return;
          }
        } else if (req.method === 'OPTIONS') {
          res.status(403).json({ error: 'Origem não autorizada.' });
          return;
        }
      }
    }

    next();
  });

  // Webhook route uses raw body so LiveKit signature verification can validate payload
  app.post(
    '/api/livekit/webhook',
    express.raw({ type: 'application/webhook+json' }),
    async (req: Request, res: Response) => {
      const cfg = getLiveKitConfig();
      if (!cfg.configured) {
        res.status(503).json({ error: 'LiveKit não configurado.' });
        return;
      }

      try {
        const receiver = new WebhookReceiver(cfg.apiKey, cfg.apiSecret);
        const bodyText = Buffer.isBuffer(req.body)
          ? req.body.toString('utf-8')
          : String(req.body || '');
        const event = await receiver.receive(
          bodyText,
          req.headers.authorization,
        );

        const roomName = event.room?.name;
        if (roomName && activeStreams.has(roomName)) {
          const stream = activeStreams.get(roomName)!;
          if (event.event === 'room_finished') {
            if (
              stream.hostDisconnectedAt !== null &&
              Date.now() - stream.hostDisconnectedAt <= HOST_RECONNECT_GRACE_MS
            ) {
              // Keep room record during temporary reconnect grace window
            } else {
              await endAndCleanupStream(roomName);
            }
          } else if (
            event.event === 'participant_left' &&
            event.participant?.identity === stream.hostIdentity
          ) {
            // Preserve room and viewers during transient broadcaster disconnect;
            // reconcileActiveStreams cleans up if host does not return within grace window.
            stream.hostDisconnectedAt = Date.now();
          } else if (
            event.event === 'participant_joined' &&
            event.participant?.identity === stream.hostIdentity
          ) {
            stream.hostDisconnectedAt = null;
          } else if (
            event.event === 'participant_joined' &&
            event.participant?.identity &&
            event.participant.identity !== stream.hostIdentity
          ) {
            stream.activeViewerIdentities.add(event.participant.identity);
            stream.viewerCount = stream.activeViewerIdentities.size;
            if (stream.isLiveConfirmed && !stream.isPrivate) {
              void broadcastStreamEventForRecord(stream, 'stream:updated');
            }
          } else if (
            event.event === 'participant_left' &&
            event.participant?.identity &&
            event.participant.identity !== stream.hostIdentity
          ) {
            stream.activeViewerIdentities.delete(event.participant.identity);
            stream.activeViewersByIdentity.delete(event.participant.identity);
            stream.viewerCount = stream.activeViewerIdentities.size;
            if (stream.isLiveConfirmed && !stream.isPrivate) {
              void broadcastStreamEventForRecord(stream, 'stream:updated');
            }
          }
        }

        res.status(200).json({ ok: true });
      } catch {
        res.status(401).json({ error: 'Assinatura de webhook inválida.' });
      }
    },
  );

  // Binary 4K media upload endpoint (avoids base64 bloat, up to 22 MB)
  app.post(
    '/api/media/upload',
    express.raw({
      type: ['image/png', 'image/jpeg', 'image/webp', 'image/avif'],
      limit: '22mb',
    }),
    async (req: Request, res: Response) => {
      const { fromBearer } = getRequestSessionToken(req);
      if (!isTrustedMutationRequest(req, fromBearer)) {
        res.status(403).json({ error: 'Solicitação inválida.' });
        return;
      }
      const userId = await resolveRequestUserId(req);
      if (!userId) {
        res.status(401).json({ error: 'Faça login para enviar imagens.' });
        return;
      }
      const kind = String(req.query.kind || '');
      if (
        kind !== 'avatar' &&
        kind !== 'banner' &&
        kind !== 'background'
      ) {
        res.status(400).json({ error: 'Tipo de mídia inválido.' });
        return;
      }
      const rawRole = String(req.query.role || 'full');
      if (
        rawRole !== 'full' &&
        rawRole !== 'medium' &&
        rawRole !== 'thumb' &&
        rawRole !== 'original'
      ) {
        res.status(400).json({ error: 'Variante de mídia inválida.' });
        return;
      }
      const baseFilename =
        typeof req.query.baseFilename === 'string'
          ? req.query.baseFilename
          : undefined;
      try {
        const declaredMime = String(req.headers['content-type'] || '');
        const result = accountStore.saveProfileMediaBuffer(
          userId,
          kind,
          Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
          declaredMime,
          { role: rawRole, baseFilename },
        );
        res.json(result);
      } catch (err) {
        if (err instanceof AccountValidationError) {
          res.status(400).json({ error: err.message });
          return;
        }
        if (err instanceof AccountAuthError) {
          res.status(401).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Erro ao salvar imagem.' });
      }
    },
  );

  // Allow larger JSON on preferences/register/profile endpoints for custom background and cropped images
  app.use(
    [
      '/api/preferences',
      '/api/auth/register',
      '/api/auth/login',
      '/api/profile/media',
      '/api/auth/profile',
    ],
    express.json({ limit: '24mb' }),
  );

  // Support both JSON and text/plain (used by navigator.sendBeacon on tab close)
  app.use(express.json({ limit: '64kb' }));
  app.use(express.text({ type: 'text/plain', limit: '64kb' }));
  app.use((req, _res, next) => {
    if (typeof req.body === 'string' && req.body.trim().startsWith('{')) {
      try {
        req.body = JSON.parse(req.body);
      } catch {
        // leave as string
      }
    }
    next();
  });

  app.get('/api/auth/me', async (req: Request, res: Response) => {
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.json({ user: null });
      return;
    }
    const user = accountStore.getUserById(userId);
    res.json({ user });
  });

  app.post('/api/auth/legacy-migrate', (req: Request, res: Response) => {
    if (!isTrustedMutationRequest(req, false)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const bucket = legacyMigrateAttempts.get(clientIp);
    if (bucket && bucket.resetAt > now && bucket.count >= 15) {
      res.status(429).json({ error: 'Muitas tentativas. Aguarde um minuto.' });
      return;
    }
    if (!bucket || bucket.resetAt <= now) {
      legacyMigrateAttempts.set(clientIp, { count: 1, resetAt: now + 60_000 });
    } else {
      bucket.count += 1;
    }

    try {
      const body = (req.body || {}) as { email?: unknown; password?: unknown };
      const exported = accountStore.exportLegacyAccountForMigration(
        body.email,
        body.password,
      );
      res.json(exported);
    } catch (err) {
      if (err instanceof AccountAuthError) {
        res.status(401).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao exportar conta legada.' });
    }
  });

  // Verified-JWT legacy linking endpoint (for future Google OAuth logins with confirmed email)
  app.post('/api/auth/legacy-migrate-verified', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const authCtx = await resolveRequestAuthContext(req);
    if (!authCtx || authCtx.source !== 'supabase' || !authCtx.email) {
      res.status(401).json({ error: 'Sessão Supabase autenticada obrigatória.' });
      return;
    }
    if (!authCtx.emailConfirmed) {
      res.status(403).json({
        error: 'O e-mail precisa estar confirmado para vincular dados legados.',
      });
      return;
    }
    const exported = accountStore.exportLegacyAccountByVerifiedEmail(authCtx.email);
    if (!exported) {
      res.status(404).json({ error: 'Nenhuma conta legada encontrada para este e-mail.' });
      return;
    }
    res.json(exported);
  });

  app.post('/api/auth/register', (req: Request, res: Response) => {
    if (!isTrustedMutationRequest(req, false)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    try {
      const body = (req.body || {}) as {
        name?: unknown;
        email?: unknown;
        password?: unknown;
        importPreferences?: unknown;
        keepSignedIn?: unknown;
      };
      const user = accountStore.registerUser({
        name: body.name,
        email: body.email,
        password: body.password,
        importPreferences: body.importPreferences,
      });
      const keepSignedIn = body.keepSignedIn !== false;
      const { token } = accountStore.createSession(user.id, {
        keepSignedIn,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      });
      setSessionCookie(res, token, { persistent: keepSignedIn });
      res.status(201).json({ user });
    } catch (err) {
      if (err instanceof AccountConflictError) {
        res.status(409).json({ error: err.message });
        return;
      }
      if (err instanceof AccountValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro interno ao criar conta.' });
    }
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    if (!isTrustedMutationRequest(req, false)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    try {
      const body = (req.body || {}) as {
        email?: unknown;
        password?: unknown;
        keepSignedIn?: unknown;
        importPreferences?: unknown;
      };
      let user = accountStore.authenticateUser({
        email: body.email,
        password: body.password,
      });
      if (body.importPreferences && typeof body.importPreferences === 'object') {
        accountStore.updatePreferences(user.id, body.importPreferences);
        user = accountStore.getUserById(user.id) ?? user;
      }
      const keepSignedIn = body.keepSignedIn === true;
      const { token } = accountStore.createSession(user.id, {
        keepSignedIn,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      });
      setSessionCookie(res, token, { persistent: keepSignedIn });
      res.json({ user });
    } catch (err) {
      if (err instanceof AccountAuthError) {
        res.status(401).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro interno ao fazer login.' });
    }
  });

  // Authoritative Supabase -> HttpOnly server auth bridge sync.
  // Verifies the caller's Supabase JWT cryptographically on the server and issues
  // a short-lived HMAC-signed HttpOnly cookie capped to the JWT's expiration so
  // all authenticated users (ADM and regular accounts) remain recognized even
  // behind reverse proxies that rewrite or strip Authorization/custom headers.
  app.post('/api/auth/session-sync', async (req: Request, res: Response) => {
    const hasHeaderCandidate =
      Boolean(extractCustomAuthHeaderToken(req)) ||
      Boolean(extractBearerTokenValue(req.headers.authorization));
    if (!isTrustedMutationRequest(req, hasHeaderCandidate)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }

    const bodyTokenRaw = (req.body as { accessToken?: unknown } | undefined)
      ?.accessToken;
    const bodyToken =
      typeof bodyTokenRaw === 'string' && bodyTokenRaw.trim().length >= 20
        ? bodyTokenRaw.trim()
        : null;

    const candidates: string[] = [];
    const seen = new Set<string>();
    const pushToken = (tok: string | null) => {
      if (!tok || seen.has(tok)) return;
      seen.add(tok);
      candidates.push(tok);
    };
    pushToken(extractCustomAuthHeaderToken(req));
    pushToken(extractBearerTokenValue(req.headers.authorization));
    pushToken(bodyToken);

    for (const candidateToken of candidates) {
      const supaUser = await verifySupabaseAccessToken(candidateToken);
      if (supaUser) {
        // Revoke any previous account's auth bridge JTI in memory before issuing the new cookie
        revokeAuthBridgeFromRequest(req, res, false);
        accountStore.upsertSupabaseShadowUser(supaUser);
        issueAuthBridgeForVerifiedIdentity(res, supaUser, candidateToken);
        res.json({
          ok: true,
          authenticated: true,
          userId: supaUser.id,
        });
        return;
      }
    }

    revokeAuthBridgeFromRequest(req, res);
    res.status(401).json({
      error: 'Sessão Supabase inválida ou expirada.',
      requiresAuth: true,
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    const { token, fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const revoked = accountStore.revokeSessionByToken(token);
    const userId = revoked?.userId ?? accountStore.verifySessionToken(token);
    if (userId && (!revoked || revoked.remainingSessions === 0)) {
      accountStore.markUserOfflineExplicitly(userId);
      broadcastPresenceChange(userId);
    }
    revokeAuthBridgeFromRequest(req, res);
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  app.get('/api/auth/sessions', (req: Request, res: Response) => {
    const { token } = getRequestSessionToken(req);
    const session = accountStore.verifySession(token);
    if (!session) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    res.json({
      sessions: accountStore.listUserSessions(session.userId, session.sessionId),
      currentSessionId: session.sessionId,
    });
  });

  app.post('/api/auth/sessions/revoke-current', (req: Request, res: Response) => {
    const { token, fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const session = accountStore.verifySession(token);
    if (!session) {
      clearSessionCookie(res);
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    const revoked = accountStore.revokeSessionByToken(token);
    if (revoked && revoked.remainingSessions === 0) {
      accountStore.markUserOfflineExplicitly(session.userId);
      broadcastPresenceChange(session.userId);
    }
    clearSessionCookie(res);
    res.json({ ok: true, revokedSessionId: session.sessionId });
  });

  app.post('/api/auth/sessions/revoke-others', (req: Request, res: Response) => {
    const { token, fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const session = accountStore.verifySession(token);
    if (!session) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    const revokedCount = accountStore.revokeOtherSessions(
      session.userId,
      session.sessionId,
    );
    res.json({
      ok: true,
      revokedCount,
      sessions: accountStore.listUserSessions(session.userId, session.sessionId),
    });
  });

  app.delete('/api/auth/sessions/:id', (req: Request, res: Response) => {
    const { token, fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const session = accountStore.verifySession(token);
    if (!session) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    const targetSessionId = String(req.params.id || '');
    const result = accountStore.revokeSessionById(session.userId, targetSessionId);
    if (!result.revoked) {
      res.status(404).json({ error: 'Sessão não encontrada.' });
      return;
    }
    const revokedCurrent = targetSessionId === session.sessionId;
    if (revokedCurrent) {
      clearSessionCookie(res);
      if (result.remainingSessions === 0) {
        accountStore.markUserOfflineExplicitly(session.userId);
        broadcastPresenceChange(session.userId);
      }
    }
    res.json({
      ok: true,
      revokedCurrent,
      sessions: accountStore.listUserSessions(
        session.userId,
        revokedCurrent ? null : session.sessionId,
      ),
    });
  });

  app.put('/api/auth/profile', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Faça login para atualizar o perfil.' });
      return;
    }
    try {
      const body = (req.body || {}) as {
        name?: unknown;
        username?: unknown;
        bio?: unknown;
        bannerUrl?: unknown;
        presenceStatus?: unknown;
        profileCustomization?: unknown;
        privacy?: unknown;
      };
      const user = accountStore.updateProfile(userId, body);
      if (body.presenceStatus !== undefined || body.privacy !== undefined) {
        broadcastPresenceChange(userId);
      }
      res.json({ user });
    } catch (err) {
      if (err instanceof AccountConflictError) {
        res.status(409).json({ error: err.message });
        return;
      }
      if (err instanceof AccountValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao atualizar perfil.' });
    }
  });

  app.post('/api/profile/media', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Faça login para enviar imagens.' });
      return;
    }
    try {
      const body = (req.body || {}) as {
        kind?: unknown;
        imageDataUrl?: unknown;
        bannerPresetUrl?: unknown;
      };
      if (body.kind === 'banner' && typeof body.bannerPresetUrl === 'string') {
        const user = accountStore.updateProfile(userId, {
          bannerUrl: body.bannerPresetUrl,
        });
        res.json({ url: user.bannerUrl, user });
        return;
      }
      if (body.kind !== 'avatar' && body.kind !== 'banner') {
        res.status(400).json({ error: 'Tipo de mídia inválido.' });
        return;
      }
      const result = accountStore.saveProfileMedia(
        userId,
        body.kind,
        body.imageDataUrl,
      );
      res.json(result);
    } catch (err) {
      if (err instanceof AccountValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      if (err instanceof AccountAuthError) {
        res.status(401).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao salvar imagem.' });
    }
  });

  app.delete('/api/profile/media/:kind', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Faça login para remover imagens.' });
      return;
    }
    const kind = req.params.kind;
    if (kind !== 'avatar' && kind !== 'banner') {
      res.status(400).json({ error: 'Tipo de mídia inválido.' });
      return;
    }
    try {
      const user = accountStore.deleteProfileMedia(userId, kind);
      res.json({ user });
    } catch (err) {
      if (err instanceof AccountAuthError) {
        res.status(401).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao remover imagem.' });
    }
  });

  app.get('/api/media/:filename', (req: Request, res: Response) => {
    const filename = String(req.params.filename || '');
    const variant = typeof req.query.w === 'string' ? req.query.w : null;
    const filePath = accountStore.resolveMediaVariantPath(filename, variant);
    if (!filePath || !fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Imagem não encontrada.' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : ext === '.avif'
            ? 'image/avif'
            : 'image/jpeg';
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(filePath);
  });

  app.get('/api/friends', async (req: Request, res: Response) => {
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    accountStore.touchUserActivity(userId);
    res.json(accountStore.getFriendsSnapshot(userId));
  });

  app.get('/api/friends/search', async (req: Request, res: Response) => {
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    accountStore.touchUserActivity(userId);
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    res.json({ users: accountStore.searchUsers(userId, q) });
  });

  app.post('/api/friends/request', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    try {
      const body = (req.body || {}) as { targetUserId?: unknown };
      const targetUserId =
        typeof body.targetUserId === 'string' ? body.targetUserId : '';
      const snapshot = accountStore.sendFriendRequest(userId, targetUserId);
      if (targetUserId) {
        pushToUser(targetUserId, { type: 'friends:update' });
        const latest = accountStore.getLatestNotificationForUser(targetUserId);
        if (latest) {
          pushToUser(targetUserId, { type: 'notification:new', notification: latest });
        }
      }
      res.json(snapshot);
    } catch (err) {
      if (err instanceof AccountPermissionError) {
        res.status(403).json({ error: err.message });
        return;
      }
      if (err instanceof AccountConflictError) {
        res.status(409).json({ error: err.message });
        return;
      }
      if (err instanceof AccountValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao enviar solicitação.' });
    }
  });

  app.post('/api/friends/respond', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    try {
      const body = (req.body || {}) as {
        requestId?: unknown;
        action?: unknown;
      };
      const action =
        body.action === 'accept' ||
        body.action === 'decline' ||
        body.action === 'cancel'
          ? body.action
          : null;
      if (!action || typeof body.requestId !== 'string') {
        res.status(400).json({ error: 'Parâmetros inválidos.' });
        return;
      }
      const prevFriends = new Set(accountStore.getFriendIds(userId));
      const counterpartId = accountStore.getFriendRequestCounterpart(
        userId,
        body.requestId,
      );
      const snapshot = accountStore.respondFriendRequest(
        userId,
        body.requestId,
        action,
      );
      if (action === 'accept') {
        for (const f of snapshot.friends) {
          if (!prevFriends.has(f.id)) {
            pushToUser(f.id, { type: 'friends:update' });
            const latest = accountStore.getLatestNotificationForUser(f.id);
            if (latest && latest.type === 'friend_accepted') {
              pushToUser(f.id, { type: 'notification:new', notification: latest });
            }
            void syncSseVisibilityForNewFriendship(userId, f.id);
          }
        }
        broadcastPresenceChange(userId);
      } else if (counterpartId) {
        pushToUser(counterpartId, { type: 'friends:update' });
      }
      res.json(snapshot);
    } catch (err) {
      if (err instanceof AccountPermissionError) {
        res.status(403).json({ error: err.message });
        return;
      }
      if (err instanceof AccountValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao responder solicitação.' });
    }
  });

  app.delete('/api/friends/:friendId', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    try {
      const friendId = String(req.params.friendId || '');
      const snapshot = accountStore.removeFriend(userId, friendId);
      if (friendId) {
        pushToUser(friendId, { type: 'friends:update' });
        await revokeStreamAccessBetweenUsers(userId, friendId);
      }
      res.json(snapshot);
    } catch {
      res.status(500).json({ error: 'Erro ao remover amigo.' });
    }
  });

  app.get('/api/users/:username/profile', async (req: Request, res: Response) => {
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Faça login para visualizar perfis.' });
      return;
    }
    try {
      const profile = accountStore.getPublicProfileByUsername(
        userId,
        String(req.params.username || ''),
      );
      res.json({ profile });
    } catch (err) {
      if (err instanceof AccountValidationError) {
        res.status(404).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao carregar perfil.' });
    }
  });

  app.all(['/api/chat', '/api/chat/*'], (_req: Request, res: Response) => {
    res.status(410).json({
      error: 'Mensagens privadas entre amigos foram desativadas.',
    });
  });

  // --- Presence Status & Real-Time Disconnect Routes ---

  app.put('/api/presence/status', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    try {
      const body = (req.body || {}) as { status?: unknown };
      const user = accountStore.updateProfile(userId, {
        presenceStatus: body.status,
      });
      broadcastPresenceChange(userId);
      res.json({ user });
    } catch (err) {
      if (err instanceof AccountValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao atualizar presença.' });
    }
  });

  app.post('/api/presence/heartbeat', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    accountStore.touchUserActivity(userId);
    broadcastPresenceChange(userId);
    const effectivePresence = accountStore.getVisiblePresenceForViewer(
      userId,
      userId,
    );
    res.json({
      ok: true,
      effectivePresence,
      lastSeenAt: Date.now(),
    });
  });

  app.post('/api/presence/offline', async (req: Request, res: Response) => {
    const userId = await resolveRequestUserId(req);
    if (userId) {
      accountStore.markUserOfflineExplicitly(userId);
      broadcastPresenceChange(userId);
    }
    res.json({ ok: true });
  });

  // --- Notifications & Silencing Routes ---

  app.get('/api/notifications', async (req: Request, res: Response) => {
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    res.json(accountStore.getNotificationsSnapshot(userId));
  });

  app.put('/api/notifications/settings', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    const settings = accountStore.updateNotificationSettings(userId, req.body);
    const snap = accountStore.getNotificationsSnapshot(userId);
    pushToUser(userId, { type: 'notifications:sync', unreadCount: snap.unreadCount });
    res.json({ settings, unreadCount: snap.unreadCount });
  });

  app.post('/api/notifications/read-all', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    const result = accountStore.markAllNotificationsRead(userId);
    pushToUser(userId, { type: 'notifications:sync', unreadCount: result.unreadCount });
    res.json(result);
  });

  app.post('/api/notifications/:id/read', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    const result = accountStore.markNotificationRead(
      userId,
      String(req.params.id || ''),
    );
    pushToUser(userId, { type: 'notifications:sync', unreadCount: result.unreadCount });
    res.json(result);
  });

  app.delete('/api/notifications', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    const result = accountStore.clearNotifications(userId);
    pushToUser(userId, { type: 'notifications:sync', unreadCount: result.unreadCount });
    res.json(result);
  });

  // --- Exclusive Owner Admin RBAC Routes (Backend + Database Enforced) ---

  async function requireOwnerAuthContext(
    req: Request,
    res: Response,
  ): Promise<RequestAuthContext | null> {
    const authCtx = await resolveRequestAuthContext(req);
    if (!authCtx) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return null;
    }
    const isOwner = await verifyOwnerAccess(authCtx);
    if (!isOwner) {
      res.status(403).json({
        error:
          'Acesso restrito exclusivamente à conta proprietária autorizada do BLACK STREAM.',
      });
      return null;
    }
    return authCtx;
  }

  app.get('/api/admin/status', async (req: Request, res: Response) => {
    const authCtx = await resolveRequestAuthContext(req);
    const isOwner = authCtx ? await verifyOwnerAccess(authCtx) : false;
    res.json({
      isAdmin: isOwner,
      hasAnyAdmin: true,
      requiresEnvSecret: false,
    });
  });

  // Insecure self-claim flow permanently removed/blocked
  app.post('/api/admin/claim', (_req: Request, res: Response) => {
    res.status(403).json({
      error:
        'A reivindicação de privilégios administrativos foi desativada. O acesso é exclusivo da conta proprietária registrada no Supabase.',
    });
  });

  // --- Pix Donations & Webhook Routes ---

  app.get('/api/pix/status', async (_req: Request, res: Response) => {
    await pixService.ensureReady();
    res.json(pixService.getPublicSupportStatus());
  });

  app.post('/api/pix/charges', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const userId = await resolveRequestUserId(req);
    const user = userId ? accountStore.getUserById(userId) : null;
    try {
      const body = (req.body || {}) as { amountBrl?: unknown };
      const charge = await pixService.createCharge({
        amountBrl: body.amountBrl,
        createdByUserId: user?.id ?? null,
        payerEmail: user?.email ?? null,
      });
      res.status(201).json({ charge });
    } catch (err) {
      if (err instanceof PixValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      if (err instanceof PixConfigurationError) {
        res.status(503).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao gerar cobrança Pix.' });
    }
  });

  app.get('/api/pix/charges/:id', async (req: Request, res: Response) => {
    await pixService.ensureReady();
    const chargeId = String(req.params.id || '');
    const before = pixService.getCharge(chargeId);
    const charge = await pixService.refreshChargeStatus(chargeId);
    if (!charge) {
      res.status(404).json({ error: 'Cobrança Pix não encontrada.' });
      return;
    }
    if (before && before.status !== charge.status) {
      const ownerId = pixService.getChargeOwnerUserId(charge.id);
      pushPixChargeUpdate(charge, ownerId);
    }
    res.json({ charge });
  });

  async function processPixWebhook(
    provider: PixProviderId,
    req: Request,
    res: Response,
  ): Promise<void> {
    try {
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers[k.toLowerCase()] = v;
        else if (Array.isArray(v) && v[0]) headers[k.toLowerCase()] = v[0];
      }
      const query: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(req.query)) {
        if (typeof v === 'string') query[k] = v;
      }

      const result = await pixService.handleWebhook({
        provider,
        headers,
        query,
        body: req.body,
      });

      if (result.charge && result.changed) {
        pushPixChargeUpdate(result.charge, result.ownerUserId);
        if (result.charge.status === 'paid' && result.ownerUserId) {
          const notice = accountStore.createNotification({
            userId: result.ownerUserId,
            type: 'account_notice',
            title: 'Contribuição recebida!',
            description: `Obrigado por apoiar o BLACK STREAM com R$ ${result.charge.amountBrl.toFixed(2).replace('.', ',')}.`,
            dedupKey: `pix-paid:${result.charge.id}`,
            actionType: 'profile',
          });
          if (notice) {
            pushToUser(result.ownerUserId, {
              type: 'notification:new',
              notification: notice,
            });
          }
        }
      }

      res.status(200).json({
        ok: true,
        handled: result.handled,
        duplicate: result.duplicate,
        status: result.charge?.status ?? null,
      });
    } catch (err) {
      if (err instanceof PixWebhookAuthError) {
        res.status(401).json({ error: err.message });
        return;
      }
      if (err instanceof PixConfigurationError) {
        res.status(503).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao processar webhook Pix.' });
    }
  }

  app.post('/api/pix/webhook/:provider', async (req: Request, res: Response) => {
    const rawProvider = String(req.params.provider || '').toLowerCase();
    if (rawProvider !== 'mercadopago' && rawProvider !== 'asaas') {
      res.status(400).json({ error: 'Provedor Pix inválido.' });
      return;
    }
    await processPixWebhook(rawProvider, req, res);
  });

  app.get('/api/admin/supabase/status', async (req: Request, res: Response) => {
    const authCtx = await requireOwnerAuthContext(req, res);
    if (!authCtx) return;
    const status = await verifyOwnerSupabaseConsistency();
    res.json({ status });
  });

  app.get('/api/admin/streams/diagnostics', async (req: Request, res: Response) => {
    const authCtx = await requireOwnerAuthContext(req, res);
    if (!authCtx) return;

    const cfg = getLiveKitConfig();
    const turnStatus = getConfiguredTurnStatus();
    const freshProbe =
      lastLiveKitProbe &&
      Date.now() - lastLiveKitProbe.checkedAt <= LIVEKIT_PROBE_CACHE_TTL_MS
        ? lastLiveKitProbe
        : null;
    const livekitStatus: AdminStreamDiagnosticsResponse['livekitStatus'] = !cfg.configured
      ? 'unconfigured'
      : freshProbe
        ? freshProbe.outcome === 'ok'
          ? 'ok'
          : freshProbe.outcome === 'bandwidth-exceeded'
            ? 'bandwidth-exceeded'
            : 'unavailable'
        : 'unknown';

    const hasCloudflareTurn = Boolean(
      (process.env.CLOUDFLARE_TURN_KEY_ID || '').trim() &&
        (process.env.CLOUDFLARE_TURN_API_TOKEN || '').trim(),
    );
    const turnProviderLabel = hasCloudflareTurn
      ? 'Cloudflare TURN (TLS 443)'
      : turnStatus.turnSource === 'rest'
        ? 'TURN REST externo'
        : turnStatus.turnSource === 'hmac'
          ? 'TURN HMAC (coturn)'
          : turnStatus.turnSource === 'static'
            ? 'TURN estático'
            : 'Apenas STUN (sem TURN configurado)';

    const streams: AdminStreamDiagnosticItem[] = Array.from(activeStreams.values())
      .map((s) => ({
        roomName: s.roomName,
        title: s.title,
        hostName: s.hostName,
        streamMode: s.streamMode,
        isLiveConfirmed: s.isLiveConfirmed,
        transport: s.transport,
        transportReason: s.transportReason,
        p2pConnectionPath: s.p2pConnectionPath,
        viewerCount: s.viewerCount,
        quality: s.quality,
        fps: s.fps,
        hasTabAudio: s.hasTabAudio,
        displaySurface: s.displaySurface,
        inviteRevoked: s.inviteRevoked,
        inviteExpiresAt: s.inviteExpiresAt,
        startedAt: s.startedAt,
      }))
      .sort((a, b) => b.startedAt - a.startedAt);

    const payload: AdminStreamDiagnosticsResponse = {
      livekitConfigured: cfg.configured,
      livekitStatus,
      livekitDetail: freshProbe?.detail ?? null,
      hasTurn: turnStatus.hasTurn,
      hasTurnTls443: turnStatus.hasTurnTls443,
      turnSource: turnStatus.turnSource,
      turnProviderLabel,
      activeStreamsCount: streams.length,
      streams,
    };
    res.json(payload);
  });

  app.get('/api/admin/pix/config', async (req: Request, res: Response) => {
    const owner = await requireOwnerAuthContext(req, res);
    if (!owner) return;
    await pixService.ensureReady();
    res.json({ config: pixService.getPublicConfig() });
  });

  app.put('/api/admin/pix/config', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const owner = await requireOwnerAuthContext(req, res);
    if (!owner) return;
    try {
      const config = await pixService.updateConfig(
        (req.body || {}) as Record<string, unknown>,
        owner.userId,
      );
      res.json({ config });
    } catch (err) {
      if (err instanceof PixValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao atualizar configuração Pix.' });
    }
  });

  app.get('/api/admin/pix/history', async (req: Request, res: Response) => {
    const owner = await requireOwnerAuthContext(req, res);
    if (!owner) return;
    await pixService.ensureReady();
    res.json(pixService.getAdminHistory());
  });

  // --- Official Announcements & Updates Routes ---

  app.get('/api/announcements', async (_req: Request, res: Response) => {
    const supaAll = await fetchAllAnnouncementsFromSupabase();
    if (supaAll && supaAll.length > 0) {
      accountStore.mergeExternalAnnouncements(supaAll);
    }
    res.json({ announcements: accountStore.getPublishedAnnouncements() });
  });

  app.get('/api/admin/announcements', async (req: Request, res: Response) => {
    const owner = await requireOwnerAuthContext(req, res);
    if (!owner) return;
    const supaAll = await fetchAllAnnouncementsFromSupabase();
    if (supaAll && supaAll.length > 0) {
      accountStore.mergeExternalAnnouncements(supaAll);
    }
    res.json({ announcements: accountStore.getAllAnnouncementsForAdmin() });
  });

  app.post('/api/admin/announcements', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const owner = await requireOwnerAuthContext(req, res);
    if (!owner) return;
    try {
      const { announcement, deliveredNotifications } =
        accountStore.createAnnouncement(
          owner.userId,
          (req.body || {}) as Record<string, unknown>,
          { verifiedOwner: true },
        );
      await syncAnnouncementToSupabase(announcement);
      if (announcement.status === 'published') {
        for (const ntf of deliveredNotifications) {
          pushToUser(ntf.userId, { type: 'notification:new', notification: ntf });
        }
        for (const uid of wsClientsByUser.keys()) {
          pushToUser(uid, { type: 'announcement:published', announcement });
        }
      }
      res.status(201).json({ announcement });
    } catch (err) {
      if (err instanceof AccountValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      if (err instanceof AccountPermissionError) {
        res.status(403).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao criar comunicado.' });
    }
  });

  app.put('/api/admin/announcements/:id', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const owner = await requireOwnerAuthContext(req, res);
    if (!owner) return;
    try {
      const announcement = accountStore.updateAnnouncement(
        owner.userId,
        String(req.params.id || ''),
        (req.body || {}) as Record<string, unknown>,
        { verifiedOwner: true },
      );
      await syncAnnouncementToSupabase(announcement);
      for (const uid of wsClientsByUser.keys()) {
        pushToUser(uid, { type: 'announcement:updated', announcement });
      }
      res.json({ announcement });
    } catch (err) {
      if (err instanceof AccountValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      if (err instanceof AccountPermissionError) {
        res.status(403).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao editar comunicado.' });
    }
  });

  app.post('/api/admin/announcements/:id/publish', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const owner = await requireOwnerAuthContext(req, res);
    if (!owner) return;
    try {
      const { announcement, deliveredNotifications } =
        accountStore.publishAnnouncement(
          owner.userId,
          String(req.params.id || ''),
          { verifiedOwner: true },
        );
      await syncAnnouncementToSupabase(announcement);
      for (const ntf of deliveredNotifications) {
        pushToUser(ntf.userId, { type: 'notification:new', notification: ntf });
      }
      for (const uid of wsClientsByUser.keys()) {
        pushToUser(uid, { type: 'announcement:published', announcement });
      }
      res.json({ announcement });
    } catch (err) {
      if (err instanceof AccountValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      if (err instanceof AccountPermissionError) {
        res.status(403).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao publicar atualização.' });
    }
  });

  app.delete('/api/admin/announcements/:id', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const owner = await requireOwnerAuthContext(req, res);
    if (!owner) return;
    try {
      const targetId = String(req.params.id || '');
      accountStore.deleteAnnouncement(owner.userId, targetId, {
        verifiedOwner: true,
      });
      await deleteAnnouncementFromSupabase(targetId);
      for (const uid of wsClientsByUser.keys()) {
        pushToUser(uid, { type: 'announcement:deleted', announcementId: targetId });
      }
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof AccountValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      if (err instanceof AccountPermissionError) {
        res.status(403).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao excluir comunicado.' });
    }
  });

  // --- Complaints / Bugs / Suggestions ("Reclamações") Routes ---

  app.get('/api/feedback', async (req: Request, res: Response) => {
    const authCtx = await resolveRequestAuthContext(req);
    const statusParam = String(req.query.status || 'all');
    const statusFilter =
      statusParam === 'pending' || statusParam === 'resolved'
        ? statusParam
        : 'all';
    if (authCtx) {
      res.json(
        feedbackStore.listReports({
          viewerKey: `u:${authCtx.userId}`,
          visitorHash: null,
          isAuthenticated: true,
          statusFilter,
        }),
      );
      return;
    }
    const visitorId = getOrIssueVisitorId(req, res, false);
    const visitorHash = computeVisitorAntiAbuseHash(req);
    res.json(
      feedbackStore.listReports({
        viewerKey: visitorId ? `v:${visitorId}` : null,
        visitorHash,
        isAuthenticated: false,
        statusFilter,
      }),
    );
  });

  app.post('/api/feedback', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const authCtx = await resolveRequestAuthContext(req);
    if (!authCtx) {
      res.status(401).json({
        error: 'Faça login na sua conta para publicar uma reclamação, bug ou sugestão.',
      });
      return;
    }
    const localUser = accountStore.getUserById(authCtx.userId);
    const fallbackName =
      localUser?.name ||
      (authCtx.email ? authCtx.email.split('@')[0] : '') ||
      'Usuário';
    const fallbackUsername =
      localUser?.username ||
      fallbackName
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '')
        .slice(0, 24) ||
      'usuario';

    try {
      const body = (req.body || {}) as {
        category?: unknown;
        title?: unknown;
        description?: unknown;
      };
      const report = feedbackStore.createReport(
        {
          id: authCtx.userId,
          name: fallbackName,
          username: fallbackUsername,
          avatarUrl: localUser?.avatarUrl ?? null,
        },
        body,
      );
      for (const uid of wsClientsByUser.keys()) {
        pushToUser(uid, { type: 'feedback:updated' });
      }
      res.status(201).json({ report });
    } catch (err) {
      if (err instanceof FeedbackStoreError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao publicar relato.' });
    }
  });

  app.post('/api/feedback/:id/like', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const reportId = String(req.params.id || '').trim();
    if (!reportId) {
      res.status(400).json({ error: 'Relato inválido.' });
      return;
    }

    const authCtx = await resolveRequestAuthContext(req);
    const visitorHash = computeVisitorAntiAbuseHash(req);
    const rateKey = authCtx ? `u:${authCtx.userId}` : `vh:${visitorHash}`;
    const now = Date.now();
    const bucket = feedbackLikeAttempts.get(rateKey);
    if (bucket && now < bucket.resetAt && bucket.count >= 45) {
      res.status(429).json({
        error: 'Muitas curtidas em sequência. Aguarde alguns segundos.',
      });
      return;
    }
    if (!bucket || now >= bucket.resetAt) {
      feedbackLikeAttempts.set(rateKey, { count: 1, resetAt: now + 60_000 });
    } else {
      bucket.count += 1;
    }

    try {
      let report;
      if (authCtx) {
        report = feedbackStore.toggleLike(reportId, {
          viewerKey: `u:${authCtx.userId}`,
          visitorHash: null,
          isAuthenticated: true,
        });
      } else {
        const visitorId = getOrIssueVisitorId(req, res, true)!;
        report = feedbackStore.toggleLike(reportId, {
          viewerKey: `v:${visitorId}`,
          visitorHash,
          isAuthenticated: false,
        });
      }
      for (const uid of wsClientsByUser.keys()) {
        pushToUser(uid, { type: 'feedback:updated' });
      }
      res.json({ report });
    } catch (err) {
      if (err instanceof FeedbackStoreError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao atualizar curtida.' });
    }
  });

  app.patch('/api/feedback/:id/status', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const owner = await requireOwnerAuthContext(req, res);
    if (!owner) return;
    try {
      const localAdmin = accountStore.getUserById(owner.userId);
      const body = (req.body || {}) as { status?: unknown };
      const report = feedbackStore.updateStatus(
        String(req.params.id || ''),
        body.status,
        localAdmin?.name || 'Administrador',
      );
      for (const uid of wsClientsByUser.keys()) {
        pushToUser(uid, { type: 'feedback:updated' });
      }
      res.json({ report });
    } catch (err) {
      if (err instanceof FeedbackStoreError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao atualizar status do relato.' });
    }
  });

  app.delete('/api/feedback/:id', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const owner = await requireOwnerAuthContext(req, res);
    if (!owner) return;
    try {
      const result = feedbackStore.deleteReport(String(req.params.id || ''));
      for (const uid of wsClientsByUser.keys()) {
        pushToUser(uid, { type: 'feedback:updated' });
      }
      res.json({ ok: true, deletedId: result.deletedId });
    } catch (err) {
      if (err instanceof FeedbackStoreError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao excluir relato.' });
    }
  });

  app.get('/api/preferences', async (req: Request, res: Response) => {
    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    const user = accountStore.getUserById(userId);
    if (!user) {
      res.status(401).json({ error: 'Conta não encontrada.' });
      return;
    }
    res.json({ preferences: user.preferences, playerSettings: user.playerSettings });
  });

  app.put('/api/preferences', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const body = (req.body || {}) as {
      userId?: unknown;
      accountId?: unknown;
      preferences?: unknown;
      playerSettings?: unknown;
    };
    const requestedPrefsPayload = body.preferences ?? (body.playerSettings ? undefined : body);
    const targetsAnimeTheme = payloadUsesAnimeCategoryTheme(requestedPrefsPayload);

    const userId = await resolveRequestUserId(req);
    if (!userId) {
      res.status(401).json({
        error: targetsAnimeTheme
          ? 'Entre ou crie uma conta para aplicar e salvar personalizações de Anime.'
          : 'Faça login para salvar na conta.',
        code: targetsAnimeTheme ? 'AUTH_REQUIRED_FOR_ANIME_THEME' : 'AUTH_REQUIRED',
      });
      return;
    }

    // Enforce strict account ownership: reject any attempt to overwrite another user's customizations
    const explicitTargetId =
      typeof body.userId === 'string' && body.userId.trim()
        ? body.userId.trim()
        : typeof body.accountId === 'string' && body.accountId.trim()
          ? body.accountId.trim()
          : null;
    if (explicitTargetId && explicitTargetId !== userId) {
      res.status(403).json({
        error: 'Você só pode alterar a personalização vinculada à sua própria conta.',
      });
      return;
    }

    const existingUser = accountStore.getUserById(userId);
    if (!existingUser) {
      res.status(401).json({ error: 'Conta não encontrada.' });
      return;
    }

    try {
      const preferences = body.preferences
        ? accountStore.updatePreferences(userId, body.preferences)
        : body.playerSettings
          ? existingUser.preferences
          : accountStore.updatePreferences(userId, body);
      const playerSettings = body.playerSettings
        ? accountStore.updatePlayerSettings(userId, body.playerSettings)
        : undefined;
      res.json({ preferences, playerSettings });
    } catch (err) {
      if (err instanceof AccountAuthError) {
        res.status(401).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erro ao salvar personalizações.' });
    }
  });

  let lastLiveKitProbe: LiveKitProbeResult | null = null;

  function normalizePreferredTransport(value: unknown): PreferredStreamTransport {
    if (value === 'livekit' || value === 'p2p') return value;
    return 'auto';
  }

  async function buildP2PBootstrap(
    stream: InternalStreamRecord,
    peerId: string,
    peerRole: 'host' | 'viewer',
    userId: string,
    principalType: 'user' | 'guest' = 'user',
    inviteVersion?: number,
  ): Promise<P2PSignalingBootstrap> {
    const channelId = stream.p2pChannelId || crypto.randomBytes(16).toString('hex');
    stream.p2pChannelId = channelId;
    const ice = await resolveP2PIceServers({ peerId });
    const signalingToken = signP2PSignalingToken({
      roomName: stream.roomName,
      channelId,
      peerId,
      role: peerRole,
      userId,
      principalType,
      ...(inviteVersion !== undefined ? { inviteVersion } : {}),
    });
    return {
      channelId,
      // Always route P2P signaling through the server-authoritative /api/ws relay
      // so friendship verification, guest invite checks, and real-time revocation are strictly enforced.
      signalingProvider: 'backend-ws',
      peerId,
      peerRole,
      signalingToken,
      iceServers: ice.iceServers,
      hasTurn: ice.hasTurn,
      hasTurnTls443: ice.hasTurnTls443,
      turnSource: ice.turnSource,
      turnNotice: ice.turnNotice,
    };
  }

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.get('/api/config/status', (_req: Request, res: Response) => {
    const cfg = getLiveKitConfig();
    const turnStatus = getConfiguredTurnStatus();
    const freshProbe =
      lastLiveKitProbe &&
      Date.now() - lastLiveKitProbe.checkedAt <= LIVEKIT_PROBE_CACHE_TTL_MS
        ? lastLiveKitProbe
        : null;
    const livekitStatus: ConfigStatus['livekitStatus'] = !cfg.configured
      ? 'unconfigured'
      : freshProbe
        ? freshProbe.outcome === 'ok'
          ? 'ok'
          : freshProbe.outcome === 'bandwidth-exceeded'
            ? 'bandwidth-exceeded'
            : 'unavailable'
        : 'unknown';
    const status: ConfigStatus = {
      configured: cfg.configured,
      missing: cfg.missing,
      p2pAvailable: true,
      hasTurn: turnStatus.hasTurn,
      hasTurnTls443: turnStatus.hasTurnTls443,
      turnSource: turnStatus.turnSource,
      livekitStatus,
      hasSupabaseAuthConfig: isServerSupabaseConfigured(),
    };
    res.json(status);
  });

  app.get('/api/streams', async (req: Request, res: Response) => {
    const auth = await resolveRequestAuthContext(req);
    if (auth) {
      const streams = await getAuthorizedStreamListForUser(auth);
      res.json({ streams, authenticated: true });
      return;
    }
    const guestSession = resolveGuestStreamSession(req);
    if (guestSession) {
      const streams = getAuthorizedStreamListForGuest(guestSession);
      res.json({ streams, authenticated: false });
      return;
    }
    res.json({ streams: [], authenticated: false });
  });

  app.get('/api/streams/events', async (req: Request, res: Response) => {
    const auth = await resolveRequestAuthContext(req);
    const guestSession = auth ? null : resolveGuestStreamSession(req);
    if (!auth && !guestSession) {
      res.status(401).json({
        error:
          'Faça login na sua conta ou utilize um convite válido para acompanhar transmissões ao vivo.',
      });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const initialStreams = auth
      ? await getAuthorizedStreamListForUser(auth)
      : getAuthorizedStreamListForGuest(guestSession!);
    const principalKey = auth
      ? `u:${auth.userId}`
      : `g:${guestSession!.guestSessionId}`;

    const client: StreamSseClient = {
      res,
      auth,
      guestSessionId: guestSession?.guestSessionId ?? null,
      principalKey,
      visibleRooms: new Set(initialStreams.map((s) => s.roomName)),
    };
    sseClients.add(client);

    const snapshot: StreamServerEvent = {
      type: 'streams:snapshot',
      streams: initialStreams,
    };
    sendSseToClient(client, snapshot);

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(client);
      }
    }, 20_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(client);
    });
  });

  async function createHostJwt(
    cfg: ReturnType<typeof getLiveKitConfig>,
    roomName: string,
    hostIdentity: string,
    hostName: string,
  ): Promise<string> {
    const token = new AccessToken(cfg.apiKey, cfg.apiSecret, {
      identity: hostIdentity,
      name: hostName,
      ttl: '4h',
    });

    token.addGrant({
      roomCreate: true,
      roomJoin: true,
      room: roomName,
      canPublish: true,
      canPublishSources: [
        TrackSource.SCREEN_SHARE,
        TrackSource.SCREEN_SHARE_AUDIO,
      ],
      canSubscribe: false,
      canPublishData: false,
      canUpdateOwnMetadata: false,
    });

    return token.toJwt();
  }

  function replaceExistingPrincipalViewerEntries(
    stream: InternalStreamRecord,
    principalKey: string,
  ): void {
    const staleIdentities: string[] = [];
    for (const [identity, viewer] of stream.activeViewersByIdentity.entries()) {
      if (viewer.principalKey === principalKey) {
        staleIdentities.push(identity);
      }
    }
    if (staleIdentities.length === 0) return;

    const roomPeers =
      stream.transport === 'p2p' && stream.p2pChannelId
        ? p2pRelayRooms.get(stream.p2pChannelId)
        : undefined;

    for (const staleId of staleIdentities) {
      stream.activeViewersByIdentity.delete(staleId);
      stream.activeViewerIdentities.delete(staleId);
      if (roomPeers) {
        const staleWs = roomPeers.get(staleId);
        if (staleWs) {
          roomPeers.delete(staleId);
          if (staleWs.readyState === WebSocket.OPEN) {
            try {
              staleWs.close(4008, 'Replaced by reconnect');
            } catch {
              // ignore socket close errors
            }
          }
        }
        const hostByePayload = JSON.stringify({
          type: 'p2p:signal',
          envelope: {
            kind: 'peer-bye',
            reason: 'replaced-by-reconnect',
            roomName: stream.roomName,
            channelId: stream.p2pChannelId,
            fromPeerId: staleId,
            fromRole: 'viewer',
            sentAt: Date.now(),
          },
        });
        for (const [otherPeerId, otherWs] of roomPeers.entries()) {
          if (otherPeerId !== staleId && otherWs.readyState === WebSocket.OPEN) {
            try {
              otherWs.send(hostByePayload);
            } catch {
              // ignore socket send errors
            }
          }
        }
      }
    }
    stream.viewerCount = stream.activeViewerIdentities.size;
  }

  async function issueViewerJoinPayload(
    cfg: ReturnType<typeof getLiveKitConfig>,
    stream: InternalStreamRecord,
    viewerAuth: RequestAuthContext,
  ) {
    const viewerIdentity = `viewer-${crypto.randomUUID().slice(0, 12)}`;
    const viewerProfile = accountStore.getUserById(viewerAuth.userId);
    const viewerDisplayName = viewerProfile?.name || 'Espectador';
    const principalKey = `u:${viewerAuth.userId}`;

    // Replace any stale viewer identity for the same user in this room so
    // reconnects never leave duplicate participants or ghost P2P sockets.
    replaceExistingPrincipalViewerEntries(stream, principalKey);

    // Track viewer ownership for real-time friendship re-verification and unfriend revocation
    stream.revokedUserIds.delete(viewerAuth.userId);
    stream.revokedPrincipalKeys.delete(principalKey);
    stream.activeViewersByIdentity.set(viewerIdentity, {
      viewerIdentity,
      userId: viewerAuth.userId,
      displayName: viewerDisplayName,
      principalType: 'user',
      principalKey,
      authSource: viewerAuth.source,
      supabaseToken: viewerAuth.supabaseToken,
      joinedAt: Date.now(),
    });

    if (stream.transport === 'p2p') {
      stream.activeViewerIdentities.add(viewerIdentity);
      stream.viewerCount = stream.activeViewerIdentities.size;
      const publicStream = toPublicStream(stream, principalKey);
      if (!stream.isPrivate) {
        void broadcastStreamEventForRecord(stream, 'stream:updated');
      }
      return {
        wsUrl: '',
        token: '',
        viewerIdentity,
        stream: publicStream,
        transport: 'p2p' as const,
        transportReason: stream.transportReason,
        p2p: await buildP2PBootstrap(
          stream,
          viewerIdentity,
          'viewer',
          viewerAuth.userId,
          'user',
        ),
      };
    }

    const token = new AccessToken(cfg.apiKey, cfg.apiSecret, {
      identity: viewerIdentity,
      name: viewerDisplayName,
      ttl: '30m',
    });

    token.addGrant({
      roomJoin: true,
      room: stream.roomName,
      canPublish: false,
      canPublishSources: [],
      canSubscribe: true,
      canPublishData: false,
      canUpdateOwnMetadata: false,
    });

    const jwt = await token.toJwt();
    stream.activeViewerIdentities.add(viewerIdentity);
    stream.viewerCount = stream.activeViewerIdentities.size;
    const publicStream = toPublicStream(stream, principalKey);
    if (!stream.isPrivate) {
      void broadcastStreamEventForRecord(stream, 'stream:updated');
    }

    return {
      wsUrl: cfg.wsUrl,
      token: jwt,
      viewerIdentity,
      stream: publicStream,
      transport: 'livekit' as const,
      transportReason: stream.transportReason,
    };
  }

  async function issueGuestViewerJoinPayload(
    cfg: ReturnType<typeof getLiveKitConfig>,
    stream: InternalStreamRecord,
    principal: {
      principalType: 'user' | 'guest';
      principalId: string;
      displayName: string;
      authSource: 'local' | 'supabase' | 'guest';
      supabaseToken?: string;
    },
  ) {
    const viewerIdentity = `viewer-${crypto.randomUUID().slice(0, 12)}`;
    const principalKey =
      principal.principalType === 'guest'
        ? `g:${principal.principalId}`
        : `u:${principal.principalId}`;

    replaceExistingPrincipalViewerEntries(stream, principalKey);

    stream.revokedPrincipalKeys.delete(principalKey);
    stream.activeViewersByIdentity.set(viewerIdentity, {
      viewerIdentity,
      userId: principal.principalId,
      displayName: principal.displayName,
      principalType: principal.principalType,
      principalKey,
      authSource: principal.authSource,
      supabaseToken: principal.supabaseToken,
      inviteVersion: stream.inviteVersion,
      joinedAt: Date.now(),
    });

    if (stream.transport === 'p2p') {
      stream.activeViewerIdentities.add(viewerIdentity);
      stream.viewerCount = stream.activeViewerIdentities.size;
      const publicStream = toPublicStream(stream, principalKey);
      void broadcastStreamEventForRecord(stream, 'stream:updated');
      return {
        wsUrl: '',
        token: '',
        viewerIdentity,
        stream: publicStream,
        transport: 'p2p' as const,
        transportReason: stream.transportReason,
        p2p: await buildP2PBootstrap(
          stream,
          viewerIdentity,
          'viewer',
          principal.principalId,
          principal.principalType,
          stream.inviteVersion,
        ),
      };
    }

    const token = new AccessToken(cfg.apiKey, cfg.apiSecret, {
      identity: viewerIdentity,
      name: principal.displayName,
      ttl: '30m',
    });

    token.addGrant({
      roomJoin: true,
      room: stream.roomName,
      canPublish: false,
      canPublishSources: [],
      canSubscribe: true,
      canPublishData: false,
      canUpdateOwnMetadata: false,
    });

    const jwt = await token.toJwt();
    stream.activeViewerIdentities.add(viewerIdentity);
    stream.viewerCount = stream.activeViewerIdentities.size;
    const publicStream = toPublicStream(stream, principalKey);
    void broadcastStreamEventForRecord(stream, 'stream:updated');

    return {
      wsUrl: cfg.wsUrl,
      token: jwt,
      viewerIdentity,
      stream: publicStream,
      transport: 'livekit' as const,
      transportReason: stream.transportReason,
    };
  }

  function applyStreamHeartbeatUpdate(
    stream: InternalStreamRecord,
    body: {
      viewerCount?: number;
      quality?: unknown;
      fps?: unknown;
      actualWidth?: number | null;
      actualHeight?: number | null;
      actualFps?: number | null;
      hasTabAudio?: boolean;
      displaySurface?: unknown;
      originDiagnostics?: unknown;
      p2pConnectionPath?: unknown;
    },
  ): boolean {
    let changed = false;
    if (
      (body.quality === '480p' ||
        body.quality === '720p' ||
        body.quality === '1080p' ||
        body.quality === '1440p' ||
        body.quality === '2160p') &&
      body.quality !== stream.quality
    ) {
      stream.quality = body.quality;
      changed = true;
    }
    if (
      (body.fps === 30 ||
        body.fps === 60 ||
        body.fps === 90 ||
        body.fps === 120) &&
      body.fps !== stream.fps
    ) {
      stream.fps = body.fps;
      changed = true;
    }
    if (
      typeof body.viewerCount === 'number' &&
      body.viewerCount >= 0 &&
      body.viewerCount !== stream.viewerCount
    ) {
      stream.viewerCount = Math.round(body.viewerCount);
      changed = true;
    }
    if (
      typeof body.actualWidth === 'number' &&
      body.actualWidth > 0 &&
      body.actualWidth !== stream.actualWidth
    ) {
      stream.actualWidth = Math.round(body.actualWidth);
      changed = true;
    }
    if (
      typeof body.actualHeight === 'number' &&
      body.actualHeight > 0 &&
      body.actualHeight !== stream.actualHeight
    ) {
      stream.actualHeight = Math.round(body.actualHeight);
      changed = true;
    }
    if (
      typeof body.actualFps === 'number' &&
      body.actualFps > 0 &&
      body.actualFps !== stream.actualFps
    ) {
      stream.actualFps = Math.round(body.actualFps);
      changed = true;
    }
    if (
      typeof body.hasTabAudio === 'boolean' &&
      body.hasTabAudio !== stream.hasTabAudio
    ) {
      stream.hasTabAudio = body.hasTabAudio;
      changed = true;
    }
    if (body.displaySurface !== undefined) {
      const nextSurface = normalizeDisplaySurface(body.displaySurface);
      if (nextSurface !== stream.displaySurface) {
        stream.displaySurface = nextSurface;
        changed = true;
      }
    }
    if (body.originDiagnostics !== undefined) {
      const nextOrigin = sanitizeOriginDiagnostics(body.originDiagnostics);
      const prevOrigin = stream.originDiagnostics ?? null;
      if (JSON.stringify(nextOrigin) !== JSON.stringify(prevOrigin)) {
        stream.originDiagnostics = nextOrigin;
        changed = true;
      }
    }
    if (
      body.p2pConnectionPath === 'direct-stun' ||
      body.p2pConnectionPath === 'turn-relay' ||
      body.p2pConnectionPath === 'unknown'
    ) {
      stream.p2pConnectionPath = body.p2pConnectionPath;
    }
    return changed;
  }

  async function provisionStreamRoomTransport(params: {
    roomName: string;
    title: string;
    hostName: string;
    quality: StreamQuality;
    fps: StreamFps;
    isPrivate: boolean;
    hostIdentity: string;
    preferredTransport: PreferredStreamTransport;
    createRecord: (
      transport: StreamTransport,
      transportReason: StreamTransportReason,
      p2pChannelId: string | null,
    ) => InternalStreamRecord;
    principalId: string;
    principalType: 'user' | 'guest';
    principalKey: string;
    extraResponseFields?: Record<string, unknown>;
    res: Response;
  }): Promise<void> {
    const {
      roomName,
      title,
      hostName,
      quality,
      fps,
      isPrivate,
      hostIdentity,
      preferredTransport,
      createRecord,
      principalId,
      principalType,
      principalKey,
      extraResponseFields = {},
      res,
    } = params;
    const cfg = getLiveKitConfig();

    const respondWithP2P = async (reason: StreamTransportReason) => {
      const p2pChannelId = crypto.randomBytes(16).toString('hex');
      const record = createRecord('p2p', reason, p2pChannelId);
      activeStreams.set(roomName, record);
      const p2p = await buildP2PBootstrap(
        record,
        hostIdentity,
        'host',
        principalId,
        principalType,
        record.streamMode === 'guest-private' ? record.inviteVersion : undefined,
      );
      res.status(201).json({
        wsUrl: '',
        token: '',
        hostSecret: record.hostSecret,
        hostIdentity,
        streamMode: record.streamMode,
        ...extraResponseFields,
        stream: toPublicStream(record, principalKey),
        transport: 'p2p',
        transportReason: reason,
        p2p,
      });
    };

    if (preferredTransport === 'p2p') {
      await respondWithP2P('manual-p2p-test');
      return;
    }

    if (!cfg.configured) {
      if (preferredTransport === 'auto') {
        await respondWithP2P('livekit-unconfigured');
        return;
      }
      res.status(503).json({
        error: `Credenciais do LiveKit não configuradas no servidor (${cfg.missing.join(', ')}).`,
        missing: cfg.missing,
        code: 'LIVEKIT_UNCONFIGURED',
        canFallbackToP2p: true,
      });
      return;
    }

    if (
      preferredTransport === 'auto' &&
      !options.onProbeLiveKit &&
      lastLiveKitProbe &&
      lastLiveKitProbe.outcome === 'bandwidth-exceeded' &&
      Date.now() - lastLiveKitProbe.checkedAt <= LIVEKIT_PROBE_CACHE_TTL_MS
    ) {
      await respondWithP2P('livekit-bandwidth-exceeded');
      return;
    }

    const cleanupLiveKitRoomBestEffort = async () => {
      if (options.onCreateRoom) return;
      try {
        const roomService = new RoomServiceClient(
          cfg.httpUrl,
          cfg.apiKey,
          cfg.apiSecret,
        );
        await roomService.deleteRoom(roomName);
      } catch {
        // Ignore cleanup failure
      }
    };

    try {
      const createLiveKitRoomOnce = async () => {
        if (options.onCreateRoom) {
          await options.onCreateRoom({ roomName, title, hostName, quality, fps });
        } else {
          const roomService = new RoomServiceClient(
            cfg.httpUrl,
            cfg.apiKey,
            cfg.apiSecret,
          );
          await roomService.createRoom({
            name: roomName,
            emptyTimeout: 90,
            departureTimeout: 45,
            maxParticipants: 50,
            metadata: JSON.stringify({
              title,
              hostName,
              quality,
              fps,
              isPrivate,
            }),
          });
        }
      };

      try {
        await createLiveKitRoomOnce();
      } catch (firstCreateErr) {
        const firstMsg =
          firstCreateErr instanceof Error ? firstCreateErr.message : '';
        const firstStatus =
          typeof (firstCreateErr as { status?: unknown })?.status === 'number'
            ? ((firstCreateErr as { status?: number }).status ?? null)
            : null;
        const firstOutcome = classifyLiveKitHttpFailure(firstStatus, firstMsg);
        if (firstOutcome === 'unavailable') {
          await new Promise((r) => setTimeout(r, 350));
          await createLiveKitRoomOnce();
        } else {
          throw firstCreateErr;
        }
      }

      const jwt = await createHostJwt(cfg, roomName, hostIdentity, hostName);

      const probeFn =
        options.onProbeLiveKit ??
        (options.onCreateRoom ? null : probeLiveKitRtcValidate);

      if (probeFn) {
        let probe = await probeFn({ httpUrl: cfg.httpUrl, token: jwt });
        if (probe.outcome === 'unavailable') {
          await new Promise((r) => setTimeout(r, 350));
          probe = await probeFn({ httpUrl: cfg.httpUrl, token: jwt });
        }
        lastLiveKitProbe = probe;

        if (probe.outcome === 'bandwidth-exceeded') {
          await cleanupLiveKitRoomBestEffort();
          if (preferredTransport === 'auto') {
            await respondWithP2P('livekit-bandwidth-exceeded');
            return;
          }
          res.status(503).json({
            error:
              'A franquia de largura de banda do LiveKit Cloud foi excedida (HTTP 429).',
            code: 'LIVEKIT_BANDWIDTH_EXCEEDED',
            canFallbackToP2p: true,
          });
          return;
        }

        if (probe.outcome === 'unavailable') {
          await cleanupLiveKitRoomBestEffort();
          if (preferredTransport === 'auto') {
            await respondWithP2P('livekit-unavailable');
            return;
          }
          res.status(502).json({
            error: `O servidor LiveKit Cloud está temporariamente indisponível (${probe.detail}).`,
            code: 'LIVEKIT_UNAVAILABLE',
            canFallbackToP2p: true,
          });
          return;
        }

        if (probe.outcome === 'auth-error') {
          await cleanupLiveKitRoomBestEffort();
          if (preferredTransport === 'auto') {
            await respondWithP2P('livekit-unavailable');
            return;
          }
          res.status(502).json({
            error:
              'As credenciais do LiveKit Cloud foram rejeitadas pelo servidor (401/403).',
            code: 'LIVEKIT_AUTH_ERROR',
            canFallbackToP2p: true,
          });
          return;
        }
      }

      const record = createRecord('livekit', 'primary', null);
      activeStreams.set(roomName, record);

      res.status(201).json({
        wsUrl: cfg.wsUrl,
        token: jwt,
        hostSecret: record.hostSecret,
        hostIdentity,
        streamMode: record.streamMode,
        ...extraResponseFields,
        stream: toPublicStream(record, principalKey),
        transport: 'livekit',
        transportReason: 'primary',
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Falha ao criar sala no LiveKit.';
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? ((err as { status?: number }).status ?? null)
          : null;
      const outcome = classifyLiveKitHttpFailure(status, message);

      if (outcome === 'bandwidth-exceeded') {
        lastLiveKitProbe = {
          outcome: 'bandwidth-exceeded',
          httpStatus: status ?? 429,
          detail: message,
          checkedAt: Date.now(),
        };
        if (preferredTransport === 'auto') {
          await respondWithP2P('livekit-bandwidth-exceeded');
          return;
        }
        res.status(503).json({
          error:
            'A franquia de largura de banda do LiveKit Cloud foi excedida (HTTP 429).',
          code: 'LIVEKIT_BANDWIDTH_EXCEEDED',
          canFallbackToP2p: true,
        });
        return;
      }

      if (outcome === 'unavailable' && preferredTransport === 'auto') {
        lastLiveKitProbe = {
          outcome: 'unavailable',
          httpStatus: status,
          detail: message,
          checkedAt: Date.now(),
        };
        await respondWithP2P('livekit-unavailable');
        return;
      }

      res.status(502).json({
        error: `Não foi possível iniciar a sala no LiveKit Cloud: ${message}`,
        code: outcome === 'auth-error' ? 'LIVEKIT_AUTH_ERROR' : 'LIVEKIT_UNAVAILABLE',
        canFallbackToP2p: outcome !== 'auth-error',
      });
    }
  }

  app.post('/api/streams/start', async (req: Request, res: Response) => {
    const auth = await resolveRequestAuthContext(req);
    if (!auth) {
      const hasBearerJwt = getRequestAuthCandidates(req).some(
        (c) => c.fromBearer && c.token.split('.').length === 3,
      );
      if (hasBearerJwt && !isServerSupabaseConfigured()) {
        res.status(503).json({
          error:
            'O servidor ainda não tem SUPABASE_URL e SUPABASE_PUBLISHABLE_KEY configuradas para validar contas autenticadas. Configure essas variáveis no backend hospedado.',
          code: 'supabase-auth-unconfigured',
          requiresAuth: false,
        });
        return;
      }
      res.status(401).json({
        error:
          'Faça login na sua conta para iniciar uma transmissão exclusiva para seus amigos.',
        requiresAuth: true,
      });
      return;
    }

    const body = (req.body || {}) as Partial<StartStreamRequest>;
    const preferredTransport = normalizePreferredTransport(body.preferredTransport);

    const hostAccount = accountStore.getUserById(auth.userId);
    const title = sanitizeText(body.title, DEFAULT_TITLE, 80);
    const hostName = sanitizeText(
      body.hostName,
      hostAccount?.name || `Host #${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
      40,
    );
    const quality = normalizeQuality(body.quality);
    const fps = normalizeFps(body.fps);
    const isPrivate = Boolean(body.isPrivate);
    const displaySurface = normalizeDisplaySurface(body.displaySurface);

    const roomName = `bs-${crypto.randomUUID().slice(0, 8)}`;
    const hostIdentity = `host-${crypto.randomUUID().slice(0, 12)}`;
    const hostSecret = crypto.randomBytes(32).toString('hex');
    const accessCode = isPrivate ? generatePrivateAccessCode(activeStreams) : null;

    await provisionStreamRoomTransport({
      roomName,
      title,
      hostName,
      quality,
      fps,
      isPrivate,
      hostIdentity,
      preferredTransport,
      principalId: auth.userId,
      principalType: 'user',
      principalKey: `u:${auth.userId}`,
      extraResponseFields: accessCode ? { accessCode } : {},
      res,
      createRecord: (transport, transportReason, p2pChannelId) => {
        const now = Date.now();
        return {
          roomName,
          title,
          hostName,
          quality,
          fps,
          actualWidth:
            typeof body.actualWidth === 'number' && body.actualWidth > 0
              ? Math.round(body.actualWidth)
              : null,
          actualHeight:
            typeof body.actualHeight === 'number' && body.actualHeight > 0
              ? Math.round(body.actualHeight)
              : null,
          actualFps:
            typeof body.actualFps === 'number' && body.actualFps > 0
              ? Math.round(body.actualFps)
              : null,
          hasTabAudio: Boolean(body.hasTabAudio),
          displaySurface,
          viewerCount: 0,
          startedAt: now,
          streamMode: 'friends',
          isPrivate,
          originDiagnostics: sanitizeOriginDiagnostics(body.originDiagnostics),
          hostUserId: auth.userId,
          hostGuestSessionId: null,
          hostAuthSource: auth.source,
          hostSupabaseToken: auth.supabaseToken,
          hostSecret,
          hostIdentity,
          accessCode,
          inviteCode: null,
          inviteVersion: 0,
          inviteRevoked: false,
          inviteExpiresAt: null,
          authorizedGuestGrants: new Map<string, GuestInviteGrant>(),
          hostDisconnectedAt: null,
          isLiveConfirmed: false,
          lastHeartbeatAt: now,
          activeViewerIdentities: new Set<string>(),
          activeViewersByIdentity: new Map<string, ActiveStreamViewer>(),
          revokedUserIds: new Set<string>(),
          revokedPrincipalKeys: new Set<string>(),
          transport,
          transportReason,
          p2pChannelId,
          p2pConnectionPath: 'unknown',
        };
      },
    });
  });

  app.post('/api/streams/:roomName/confirm', async (req: Request, res: Response) => {
    const roomName = String(req.params.roomName || '');
    const stream = activeStreams.get(roomName);
    if (!stream || stream.streamMode !== 'friends') {
      res.status(404).json({ error: 'Transmissão não encontrada.' });
      return;
    }

    const secret = extractHostSecret(req);
    if (!timingSafeMatch(secret, stream.hostSecret)) {
      res.status(403).json({ error: 'Não autorizado para esta transmissão.' });
      return;
    }

    const body = (req.body || {}) as Partial<StartStreamRequest>;
    if (typeof body.actualWidth === 'number' && body.actualWidth > 0) {
      stream.actualWidth = Math.round(body.actualWidth);
    }
    if (typeof body.actualHeight === 'number' && body.actualHeight > 0) {
      stream.actualHeight = Math.round(body.actualHeight);
    }
    if (typeof body.actualFps === 'number' && body.actualFps > 0) {
      stream.actualFps = Math.round(body.actualFps);
    }
    if (typeof body.hasTabAudio === 'boolean') {
      stream.hasTabAudio = body.hasTabAudio;
    }
    if (body.displaySurface) {
      stream.displaySurface = normalizeDisplaySurface(body.displaySurface);
    }
    if (body.originDiagnostics !== undefined) {
      stream.originDiagnostics = sanitizeOriginDiagnostics(
        body.originDiagnostics,
      );
    }

    stream.hostDisconnectedAt = null;
    stream.lastHeartbeatAt = Date.now();
    if (stream.hostAuthSource === 'supabase') {
      const freshHostAuth = await resolveRequestAuthContext(req);
      if (
        freshHostAuth?.source === 'supabase' &&
        freshHostAuth.userId === stream.hostUserId &&
        freshHostAuth.supabaseToken
      ) {
        stream.hostSupabaseToken = freshHostAuth.supabaseToken;
      }
    }
    const wasConfirmed = stream.isLiveConfirmed;
    stream.isLiveConfirmed = true;

    const publicStream = toPublicStream(stream, `u:${stream.hostUserId}`);
    if (!stream.isPrivate) {
      await broadcastStreamEventForRecord(
        stream,
        wasConfirmed ? 'stream:updated' : 'stream:started',
      );
    }

    res.json({ stream: publicStream });
  });

  app.post(
    '/api/streams/:roomName/rejoin',
    async (req: Request, res: Response) => {
      const roomName = String(req.params.roomName || '');
      const stream = activeStreams.get(roomName);
      if (!stream) {
        const body = (req.body || {}) as Partial<StartStreamRequest> & {
          restoreIfMissing?: unknown;
          p2pChannelId?: unknown;
        };
        if (
          body.restoreIfMissing !== true ||
          recentlyEndedRooms.has(roomName) ||
          !/^bs-[a-z0-9-]{4,80}$/i.test(roomName)
        ) {
          res.status(404).json({
            error: 'A sala anterior já expirou e foi encerrada.',
          });
          return;
        }
        // Strictly require server-verified account authentication before restoring a vanished room
        // (never trust X-Host-Secret alone once in-memory state was lost).
        const auth = await resolveRequestAuthContext(req);
        if (!auth) {
          res.status(401).json({
            error: 'Faça login na sua conta para restaurar a transmissão.',
            requiresAuth: true,
          });
          return;
        }
        // Prevent duplicate active friends streams for the same host account
        let existingOwned: InternalStreamRecord | null = null;
        for (const candidate of activeStreams.values()) {
          if (candidate.streamMode === 'friends' && candidate.hostUserId === auth.userId) {
            existingOwned = candidate;
            break;
          }
        }
        if (existingOwned) {
          existingOwned.hostDisconnectedAt = null;
          existingOwned.lastHeartbeatAt = Date.now();
          if (existingOwned.hostAuthSource === 'supabase' && auth.supabaseToken) {
            existingOwned.hostSupabaseToken = auth.supabaseToken;
          }
          res.json({
            wsUrl: '',
            token: '',
            hostIdentity: existingOwned.hostIdentity,
            hostSecret: existingOwned.hostSecret,
            restored: false,
            streamMode: existingOwned.streamMode,
            ...(existingOwned.accessCode ? { accessCode: existingOwned.accessCode } : {}),
            stream: toPublicStream(existingOwned, `u:${existingOwned.hostUserId}`),
            transport: existingOwned.transport,
            transportReason: existingOwned.transportReason,
            ...(existingOwned.transport === 'p2p'
              ? {
                  p2p: await buildP2PBootstrap(
                    existingOwned,
                    existingOwned.hostIdentity,
                    'host',
                    existingOwned.hostUserId,
                    'user',
                  ),
                }
              : {}),
          });
          return;
        }

        const now = Date.now();
        const hostAccount = accountStore.getUserById(auth.userId);
        const title = sanitizeText(body.title, DEFAULT_TITLE, 80);
        const hostName = sanitizeText(
          body.hostName,
          hostAccount?.name || `Host #${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
          40,
        );
        const quality = normalizeQuality(body.quality);
        const fps = normalizeFps(body.fps);
        const isPrivate = Boolean(body.isPrivate);
        const displaySurface = normalizeDisplaySurface(body.displaySurface);
        const hostIdentity = `host-${crypto.randomUUID().slice(0, 12)}`;
        const candidateSecret = extractHostSecret(req);
        const hostSecret =
          candidateSecret && /^[a-f0-9]{64}$/i.test(candidateSecret)
            ? candidateSecret
            : crypto.randomBytes(32).toString('hex');
        const requestedChannelId =
          typeof body.p2pChannelId === 'string' &&
          /^[a-f0-9]{24,64}$/i.test(body.p2pChannelId.trim())
            ? body.p2pChannelId.trim()
            : null;
        const channelInUse =
          requestedChannelId !== null &&
          Array.from(activeStreams.values()).some(
            (s) => s.p2pChannelId === requestedChannelId,
          );
        const p2pChannelId =
          requestedChannelId && !channelInUse
            ? requestedChannelId
            : crypto.randomBytes(16).toString('hex');
        const accessCode = isPrivate ? generatePrivateAccessCode(activeStreams) : null;

        const restoredRecord: InternalStreamRecord = {
          roomName,
          title,
          hostName,
          quality,
          fps,
          actualWidth:
            typeof body.actualWidth === 'number' && body.actualWidth > 0
              ? Math.round(body.actualWidth)
              : null,
          actualHeight:
            typeof body.actualHeight === 'number' && body.actualHeight > 0
              ? Math.round(body.actualHeight)
              : null,
          actualFps:
            typeof body.actualFps === 'number' && body.actualFps > 0
              ? Math.round(body.actualFps)
              : null,
          hasTabAudio: Boolean(body.hasTabAudio),
          displaySurface,
          viewerCount: 0,
          startedAt: now,
          streamMode: 'friends',
          isPrivate,
          originDiagnostics: sanitizeOriginDiagnostics(body.originDiagnostics),
          hostUserId: auth.userId,
          hostGuestSessionId: null,
          hostAuthSource: auth.source,
          hostSupabaseToken: auth.supabaseToken,
          hostSecret,
          hostIdentity,
          accessCode,
          inviteCode: null,
          inviteVersion: 0,
          inviteRevoked: false,
          inviteExpiresAt: null,
          authorizedGuestGrants: new Map<string, GuestInviteGrant>(),
          hostDisconnectedAt: null,
          isLiveConfirmed: true,
          lastHeartbeatAt: now,
          activeViewerIdentities: new Set<string>(),
          activeViewersByIdentity: new Map<string, ActiveStreamViewer>(),
          revokedUserIds: new Set<string>(),
          revokedPrincipalKeys: new Set<string>(),
          transport: 'p2p',
          transportReason: 'primary',
          p2pChannelId,
          p2pConnectionPath: 'unknown',
        };
        activeStreams.set(roomName, restoredRecord);
        if (!restoredRecord.isPrivate) {
          void broadcastStreamEventForRecord(restoredRecord, 'stream:started');
        }
        res.json({
          wsUrl: '',
          token: '',
          hostIdentity: restoredRecord.hostIdentity,
          hostSecret: restoredRecord.hostSecret,
          restored: true,
          streamMode: restoredRecord.streamMode,
          ...(restoredRecord.accessCode ? { accessCode: restoredRecord.accessCode } : {}),
          stream: toPublicStream(restoredRecord, `u:${restoredRecord.hostUserId}`),
          transport: 'p2p',
          transportReason: 'primary',
          p2p: await buildP2PBootstrap(
            restoredRecord,
            restoredRecord.hostIdentity,
            'host',
            restoredRecord.hostUserId,
            'user',
          ),
        });
        return;
      }
      if (stream.streamMode !== 'friends') {
        res.status(404).json({
          error: 'A sala anterior já expirou e foi encerrada.',
        });
        return;
      }

      const secret = extractHostSecret(req);
      if (!timingSafeMatch(secret, stream.hostSecret)) {
        res.status(403).json({ error: 'Não autorizado para reconectar.' });
        return;
      }

      const callerAuth = await resolveRequestAuthContext(req);
      if (callerAuth && callerAuth.userId !== stream.hostUserId) {
        res.status(403).json({
          error: 'Apenas a conta que iniciou a transmissão pode reconectar como host.',
        });
        return;
      }

      if (stream.transport === 'p2p') {
        stream.hostDisconnectedAt = null;
        stream.lastHeartbeatAt = Date.now();
        res.json({
          wsUrl: '',
          token: '',
          hostIdentity: stream.hostIdentity,
          streamMode: stream.streamMode,
          ...(stream.accessCode ? { accessCode: stream.accessCode } : {}),
          stream: toPublicStream(stream, `u:${stream.hostUserId}`),
          transport: 'p2p',
          transportReason: stream.transportReason,
          p2p: await buildP2PBootstrap(
            stream,
            stream.hostIdentity,
            'host',
            stream.hostUserId,
            'user',
          ),
        });
        return;
      }

      const cfg = getLiveKitConfig();
      if (!cfg.configured) {
        res.status(503).json({
          error: 'LiveKit não configurado no servidor.',
        });
        return;
      }

      try {
        if (!options.onCreateRoom) {
          const roomService = new RoomServiceClient(
            cfg.httpUrl,
            cfg.apiKey,
            cfg.apiSecret,
          );
          try {
            await roomService.createRoom({
              name: roomName,
              emptyTimeout: 90,
              departureTimeout: 45,
              maxParticipants: 50,
              metadata: JSON.stringify({
                title: stream.title,
                hostName: stream.hostName,
                quality: stream.quality,
                fps: stream.fps,
                isPrivate: stream.isPrivate,
              }),
            });
          } catch {
            // Room may already exist; token grant can still rejoin it
          }
        }

        const jwt = await createHostJwt(
          cfg,
          stream.roomName,
          stream.hostIdentity,
          stream.hostName,
        );
        stream.hostDisconnectedAt = null;
        stream.lastHeartbeatAt = Date.now();

        res.json({
          wsUrl: cfg.wsUrl,
          token: jwt,
          hostIdentity: stream.hostIdentity,
          streamMode: stream.streamMode,
          ...(stream.accessCode ? { accessCode: stream.accessCode } : {}),
          stream: toPublicStream(stream, `u:${stream.hostUserId}`),
          transport: 'livekit',
          transportReason: stream.transportReason,
        });
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'Falha ao gerar token de reconexão.';
        res.status(502).json({ error: message });
      }
    },
  );

  app.post('/api/streams/:roomName/heartbeat', async (req: Request, res: Response) => {
    const roomName = String(req.params.roomName || '');
    const stream = activeStreams.get(roomName);
    if (!stream && recentlyEndedRooms.has(roomName)) {
      res.status(410).json({
        error: 'Esta transmissão já foi encerrada.',
        code: 'STREAM_ENDED',
      });
      return;
    }
    if (!stream || stream.streamMode !== 'friends') {
      res.status(404).json({
        error: 'Transmissão não encontrada.',
        code: 'STREAM_NOT_FOUND',
      });
      return;
    }

    const secret = extractHostSecret(req);
    if (!timingSafeMatch(secret, stream.hostSecret)) {
      res.status(403).json({ error: 'Não autorizado.' });
      return;
    }

    stream.hostDisconnectedAt = null;
    stream.lastHeartbeatAt = Date.now();
    if (stream.hostAuthSource === 'supabase') {
      const candidateToken =
        extractCustomAuthHeaderToken(req) ??
        extractBearerTokenValue(req.headers.authorization);
      if (candidateToken && candidateToken !== stream.hostSupabaseToken) {
        const freshHostAuth = await verifySupabaseAccessToken(candidateToken);
        if (freshHostAuth && freshHostAuth.id === stream.hostUserId) {
          stream.hostSupabaseToken = candidateToken;
        }
      }
    }

    const changed = applyStreamHeartbeatUpdate(stream, req.body || {});
    const publicStream = toPublicStream(stream, `u:${stream.hostUserId}`);
    if (changed && stream.isLiveConfirmed && !stream.isPrivate) {
      void broadcastStreamEventForRecord(stream, 'stream:updated');
    }

    res.json({
      stream: publicStream,
      connectedViewers: toConnectedStreamViewers(stream),
    });
  });

  app.post('/api/streams/:roomName/refresh-ice', async (req: Request, res: Response) => {
    const roomName = String(req.params.roomName || '');
    const stream = activeStreams.get(roomName);
    if (!stream || stream.streamMode !== 'friends') {
      res.status(404).json({
        error: 'Transmissão não encontrada.',
        code: 'STREAM_NOT_FOUND',
      });
      return;
    }
    if (stream.transport !== 'p2p') {
      res.status(400).json({
        error: 'Esta transmissão não utiliza transporte P2P.',
      });
      return;
    }

    const secret = extractHostSecret(req);
    if (secret) {
      if (!timingSafeMatch(secret, stream.hostSecret)) {
        res.status(403).json({ error: 'Não autorizado para renovar credenciais P2P.' });
        return;
      }
      const callerAuth = await resolveRequestAuthContext(req);
      if (callerAuth && callerAuth.userId !== stream.hostUserId) {
        res.status(403).json({
          error: 'Apenas a conta que iniciou a transmissão pode renovar como host.',
        });
        return;
      }
      stream.hostDisconnectedAt = null;
      stream.lastHeartbeatAt = Date.now();
      if (
        stream.hostAuthSource === 'supabase' &&
        callerAuth?.supabaseToken &&
        callerAuth.userId === stream.hostUserId
      ) {
        stream.hostSupabaseToken = callerAuth.supabaseToken;
      }
      res.json({
        p2p: await buildP2PBootstrap(
          stream,
          stream.hostIdentity,
          'host',
          stream.hostUserId,
          'user',
        ),
      });
      return;
    }

    const auth = await resolveRequestAuthContext(req);
    if (!auth) {
      res.status(401).json({
        error: 'Faça login na sua conta para renovar a conexão P2P.',
        requiresAuth: true,
      });
      return;
    }
    if (stream.revokedUserIds.has(auth.userId)) {
      res.status(403).json({
        error: 'Seu acesso a esta transmissão foi revogado.',
        accessDenied: true,
      });
      return;
    }
    const isFriendOrHost = await canUserAccessHostStream(
      auth,
      stream.hostUserId,
      accountStore,
      { bypassCache: true },
    );
    if (!isFriendOrHost) {
      res.status(403).json({
        error: 'Você não tem permissão para assistir a esta transmissão.',
        accessDenied: true,
      });
      return;
    }

    const rawPeerId = (req.body as { peerId?: unknown } | undefined)?.peerId;
    const requestedPeerId =
      typeof rawPeerId === 'string' && rawPeerId.trim().length > 0 && rawPeerId.trim().length <= 128
        ? rawPeerId.trim()
        : null;

    let resolvedViewer =
      requestedPeerId ? stream.activeViewersByIdentity.get(requestedPeerId) ?? null : null;
    if (resolvedViewer && resolvedViewer.userId !== auth.userId) {
      resolvedViewer = null;
    }
    if (!resolvedViewer) {
      for (const candidate of stream.activeViewersByIdentity.values()) {
        if (candidate.principalType === 'user' && candidate.userId === auth.userId) {
          resolvedViewer = candidate;
          break;
        }
      }
    }

    if (!resolvedViewer && stream.isPrivate) {
      res.status(403).json({
        error: 'Acesso à sala privada não confirmado para renovação.',
        requiresAccessCode: true,
      });
      return;
    }

    if (resolvedViewer) {
      if (auth.supabaseToken) {
        resolvedViewer.supabaseToken = auth.supabaseToken;
      }
      resolvedViewer.authFailureSince = null;
      resolvedViewer.lastFriendshipVerifiedAt = Date.now();
    }
    const peerId =
      resolvedViewer?.viewerIdentity ??
      `viewer-${auth.userId.slice(0, 8)}-${crypto.randomBytes(4).toString('hex')}`;

    res.json({
      p2p: await buildP2PBootstrap(stream, peerId, 'viewer', auth.userId, 'user'),
    });
  });

  app.post('/api/streams/:roomName/end', async (req: Request, res: Response) => {
    const roomName = String(req.params.roomName || '');
    const stream = activeStreams.get(roomName);
    if (!stream) {
      res.json({ ok: true, alreadyEnded: true });
      return;
    }
    if (stream.streamMode !== 'friends') {
      res.status(403).json({ error: 'Apenas quem iniciou a transmissão pode encerrá-la.' });
      return;
    }

    const secret = extractHostSecret(req);
    if (!timingSafeMatch(secret, stream.hostSecret)) {
      res.status(403).json({
        error: 'Apenas quem iniciou a transmissão pode encerrá-la.',
      });
      return;
    }

    await endAndCleanupStream(roomName, { intentional: true });
    res.json({ ok: true });
  });

  // Server-authoritative stream revocation trigger (used after Supabase friendship deletion
  // so active viewers are evicted immediately without waiting for the reconcile sweep).
  // Never trusts the client blindly: always re-verifies on the server that the friendship is gone.
  app.post('/api/streams/revoke-access', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const auth = await resolveRequestAuthContext(req);
    if (!auth) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    const body = (req.body || {}) as { otherUserId?: unknown };
    const otherUserId =
      typeof body.otherUserId === 'string' ? body.otherUserId.trim() : '';
    if (!otherUserId || otherUserId === auth.userId || otherUserId.length > 128) {
      res.status(400).json({ error: 'Identificador inválido.' });
      return;
    }

    invalidateFriendshipCacheForPair(auth.userId, otherUserId);
    const stillFriends = await canUserAccessHostStream(
      auth,
      otherUserId,
      accountStore,
      { bypassCache: true },
    );
    if (!stillFriends) {
      await revokeStreamAccessBetweenUsers(auth.userId, otherUserId);
    }
    res.json({ ok: true, revoked: !stillFriends });
  });

  // Server-authoritative stream visibility sync after a Supabase friendship acceptance.
  // Never trusts the client: always verifies active friendships server-side with cache bypass.
  app.post('/api/streams/sync-friendship', async (req: Request, res: Response) => {
    const { fromBearer } = getRequestSessionToken(req);
    if (!isTrustedMutationRequest(req, fromBearer)) {
      res.status(403).json({ error: 'Solicitação inválida.' });
      return;
    }
    const auth = await resolveRequestAuthContext(req);
    if (!auth) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    for (const stream of activeStreams.values()) {
      if (
        !stream.isLiveConfirmed ||
        stream.streamMode !== 'friends' ||
        stream.isPrivate ||
        stream.hostUserId === auth.userId
      ) {
        continue;
      }
      invalidateFriendshipCacheForPair(auth.userId, stream.hostUserId);
      const allowed = await canUserAccessHostStream(
        auth,
        stream.hostUserId,
        accountStore,
        {
          bypassCache: true,
          fallbackSupabaseToken: stream.hostSupabaseToken,
        },
      );
      if (allowed) {
        await syncSseVisibilityForNewFriendship(auth.userId, stream.hostUserId);
      }
    }
    res.json({ ok: true });
  });

  app.post('/api/streams/join-by-code', async (req: Request, res: Response) => {
    const auth = await resolveRequestAuthContext(req);
    if (!auth) {
      res.status(401).json({
        error:
          'Faça login na sua conta para assistir a transmissões exclusivas de amigos.',
        requiresAuth: true,
      });
      return;
    }

    const providedCode = normalizeAccessCode(
      (req.body as { accessCode?: unknown } | undefined)?.accessCode,
    );
    if (!providedCode) {
      res.status(400).json({
        error: 'Informe o código de acesso da transmissão privada.',
      });
      return;
    }

    let matched: InternalStreamRecord | null = null;
    for (const stream of activeStreams.values()) {
      if (
        stream.streamMode === 'friends' &&
        stream.isLiveConfirmed &&
        stream.isPrivate &&
        stream.accessCode &&
        timingSafeMatch(providedCode, stream.accessCode)
      ) {
        matched = stream;
      }
    }

    if (!matched) {
      res.status(404).json({
        error: 'Código inválido ou nenhuma transmissão privada ativa encontrada.',
      });
      return;
    }

    const isFriendOrHost = await canUserAccessHostStream(
      auth,
      matched.hostUserId,
      accountStore,
      { bypassCache: true },
    );
    if (!isFriendOrHost) {
      res.status(403).json({
        error:
          'Esta transmissão é exclusiva para amigos aceitos do transmissor. Conhecer o código ou link não concede acesso.',
        accessDenied: true,
      });
      return;
    }

    const cfg = getLiveKitConfig();
    if (matched.transport !== 'p2p' && !cfg.configured) {
      res.status(503).json({
        error: 'LiveKit não configurado no servidor.',
      });
      return;
    }

    try {
      const payload = await issueViewerJoinPayload(cfg, matched, auth);
      res.json(payload);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Erro ao gerar acesso.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/streams/:roomName/join', async (req: Request, res: Response) => {
    const auth = await resolveRequestAuthContext(req);
    if (!auth) {
      res.status(401).json({
        error:
          'Faça login na sua conta para assistir a transmissões exclusivas de amigos.',
        requiresAuth: true,
      });
      return;
    }

    const roomName = String(req.params.roomName || '');
    const stream = activeStreams.get(roomName);
    if (!stream || !stream.isLiveConfirmed) {
      res.status(404).json({
        error: 'Esta transmissão já foi encerrada ou não está mais disponível.',
      });
      return;
    }

    if (stream.streamMode !== 'friends') {
      res.status(403).json({
        error:
          'Esta é uma Live privada por convite. Utilize o link ou código de convite válido para assistir.',
        accessDenied: true,
      });
      return;
    }

    // Always verify accepted friendship BEFORE revealing whether the room requires an access code
    const isFriendOrHost = await canUserAccessHostStream(
      auth,
      stream.hostUserId,
      accountStore,
      { bypassCache: true },
    );
    if (!isFriendOrHost) {
      res.status(403).json({
        error:
          'Esta transmissão é exclusiva para amigos aceitos do transmissor. Você não tem permissão para assisti-la.',
        accessDenied: true,
      });
      return;
    }

    if (stream.isPrivate) {
      const providedCode = normalizeAccessCode(
        (req.body as { accessCode?: unknown } | undefined)?.accessCode,
      );
      if (!providedCode) {
        res.status(403).json({
          error:
            'Esta transmissão possui código adicional. Informe o código para assistir.',
          requiresAccessCode: true,
        });
        return;
      }
      if (!stream.accessCode || !timingSafeMatch(providedCode, stream.accessCode)) {
        res.status(403).json({
          error: 'Código de acesso inválido para esta transmissão.',
          requiresAccessCode: true,
        });
        return;
      }
    }

    const cfg = getLiveKitConfig();
    if (stream.transport !== 'p2p' && !cfg.configured) {
      res.status(503).json({
        error: 'LiveKit não configurado no servidor.',
      });
      return;
    }

    try {
      const payload = await issueViewerJoinPayload(cfg, stream, auth);
      res.json(payload);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Erro ao gerar acesso.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/streams/:roomName/leave', (req: Request, res: Response) => {
    const roomName = String(req.params.roomName || '');
    const stream = activeStreams.get(roomName);
    if (!stream) {
      res.json({ ok: true });
      return;
    }

    const body = (req.body || {}) as { viewerIdentity?: unknown };
    if (typeof body.viewerIdentity === 'string' && body.viewerIdentity) {
      stream.activeViewerIdentities.delete(body.viewerIdentity);
      stream.activeViewersByIdentity.delete(body.viewerIdentity);
      stream.viewerCount = stream.activeViewerIdentities.size;
      if (
        stream.isLiveConfirmed &&
        (stream.streamMode === 'guest-private' || !stream.isPrivate)
      ) {
        void broadcastStreamEventForRecord(stream, 'stream:updated');
      }
    }

    res.json({ ok: true });
  });

  // =========================================================================
  // STAGE 2: Private Lives by Invite Code
  // Supports BOTH unauthenticated visitor hosts AND authenticated user hosts,
  // completely isolated from friends-only /api/streams/* visibility rules.
  // =========================================================================

  app.post('/api/guest/streams/start', async (req: Request, res: Response) => {
    const existingAuth = await resolveRequestAuthContext(req);
    const body = (req.body || {}) as Partial<StartStreamRequest>;
    const preferredTransport = normalizePreferredTransport(body.preferredTransport);

    let hostUserId = '';
    let hostGuestSessionId: string | null = null;
    let hostGuestSessionToken: string | undefined;
    let hostAuthSource: 'local' | 'supabase' | 'guest' = 'guest';
    let hostSupabaseToken: string | undefined;
    let hostPrincipalType: 'user' | 'guest' = 'guest';
    let hostPrincipalId = '';
    let hostPrincipalKey = '';
    let defaultHostName = 'Visitante';

    if (existingAuth) {
      // Authenticated user hosting a Private Live by code: keep real auth identity,
      // never bind to any leftover guest cookie or issue a new guest session cookie.
      const hostAccount = accountStore.getUserById(existingAuth.userId);
      hostUserId = existingAuth.userId;
      hostGuestSessionId = null;
      hostAuthSource = existingAuth.source;
      hostSupabaseToken = existingAuth.supabaseToken;
      hostPrincipalType = 'user';
      hostPrincipalId = existingAuth.userId;
      hostPrincipalKey = `u:${existingAuth.userId}`;
      defaultHostName =
        hostAccount?.name || `Host #${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    } else {
      const issued = getOrIssueGuestStreamSessionWithToken(req, res);
      const guestSession = issued.session;
      hostGuestSessionId = guestSession.guestSessionId;
      hostGuestSessionToken = issued.signedToken;
      hostPrincipalType = 'guest';
      hostPrincipalId = guestSession.guestSessionId;
      hostPrincipalKey = `g:${guestSession.guestSessionId}`;
      defaultHostName = `Visitante #${guestSession.guestSessionId.slice(0, 4).toUpperCase()}`;
    }

    const title = sanitizeText(body.title, 'Live privada', 80);
    const hostName = sanitizeText(body.hostName, defaultHostName, 40);
    const quality = normalizeQuality(body.quality);
    const fps = normalizeFps(body.fps);
    const displaySurface = normalizeDisplaySurface(body.displaySurface);

    const expiresInMinutes = normalizeInviteExpiresInMinutes(
      body.inviteExpiresInMinutes,
    );
    const now = Date.now();
    const inviteExpiresAt =
      expiresInMinutes !== null ? now + expiresInMinutes * 60 * 1000 : null;

    const roomName = `bsg-${crypto.randomUUID().slice(0, 10)}`;
    const hostIdentity =
      hostPrincipalType === 'user'
        ? `host-${crypto.randomUUID().slice(0, 12)}`
        : `ghost-${crypto.randomUUID().slice(0, 12)}`;
    const hostSecret = crypto.randomBytes(32).toString('hex');
    const normalizedInviteCode = generateHighEntropyInviteCode(
      collectActiveInviteCodes(),
    );
    const formattedInviteCode = formatInviteCode(normalizedInviteCode);

    await provisionStreamRoomTransport({
      roomName,
      title,
      hostName,
      quality,
      fps,
      isPrivate: true,
      hostIdentity,
      preferredTransport,
      principalId: hostPrincipalId,
      principalType: hostPrincipalType,
      principalKey: hostPrincipalKey,
      extraResponseFields: {
        inviteCode: formattedInviteCode,
        inviteExpiresAt,
        ...(hostGuestSessionToken ? { guestSessionToken: hostGuestSessionToken } : {}),
      },
      res,
      createRecord: (transport, transportReason, p2pChannelId) => ({
        roomName,
        title,
        hostName,
        quality,
        fps,
        actualWidth:
          typeof body.actualWidth === 'number' && body.actualWidth > 0
            ? Math.round(body.actualWidth)
            : null,
        actualHeight:
          typeof body.actualHeight === 'number' && body.actualHeight > 0
            ? Math.round(body.actualHeight)
            : null,
        actualFps:
          typeof body.actualFps === 'number' && body.actualFps > 0
            ? Math.round(body.actualFps)
            : null,
        hasTabAudio: Boolean(body.hasTabAudio),
        displaySurface,
        viewerCount: 0,
        startedAt: now,
        streamMode: 'guest-private',
        isPrivate: true,
        originDiagnostics: sanitizeOriginDiagnostics(body.originDiagnostics),
        hostUserId,
        hostGuestSessionId,
        hostAuthSource,
        hostSupabaseToken,
        hostSecret,
        hostIdentity,
        accessCode: null,
        inviteCode: normalizedInviteCode,
        inviteVersion: 1,
        inviteRevoked: false,
        inviteExpiresAt,
        authorizedGuestGrants: new Map<string, GuestInviteGrant>(),
        hostDisconnectedAt: null,
        isLiveConfirmed: false,
        lastHeartbeatAt: now,
        activeViewerIdentities: new Set<string>(),
        activeViewersByIdentity: new Map<string, ActiveStreamViewer>(),
        revokedUserIds: new Set<string>(),
        revokedPrincipalKeys: new Set<string>(),
        transport,
        transportReason,
        p2pChannelId,
        p2pConnectionPath: 'unknown',
      }),
    });
  });

  async function verifyPrivateStreamHostAccess(
    req: Request,
    stream: InternalStreamRecord | undefined,
  ): Promise<
    | {
        ok: true;
        stream: InternalStreamRecord;
        hostPrincipalType: 'user' | 'guest';
        hostPrincipalId: string;
        hostPrincipalKey: string;
      }
    | { ok: false; status: number; error: string }
  > {
    if (!stream || stream.streamMode !== 'guest-private') {
      return { ok: false, status: 404, error: 'Live privada não encontrada.' };
    }
    const secret = extractHostSecret(req);
    if (!timingSafeMatch(secret, stream.hostSecret)) {
      return { ok: false, status: 403, error: 'Não autorizado para esta Live privada.' };
    }

    if (stream.hostAuthSource === 'guest') {
      const guestSession = resolveGuestStreamSession(req);
      if (guestSession && guestSession.guestSessionId !== stream.hostGuestSessionId) {
        return {
          ok: false,
          status: 403,
          error: 'Sessão de visitante inválida para gerenciar esta Live privada.',
        };
      }
      const resolvedGuestId = guestSession?.guestSessionId || stream.hostGuestSessionId;
      if (!resolvedGuestId) {
        return {
          ok: false,
          status: 403,
          error: 'Sessão de visitante inválida para gerenciar esta Live privada.',
        };
      }
      return {
        ok: true,
        stream,
        hostPrincipalType: 'guest',
        hostPrincipalId: resolvedGuestId,
        hostPrincipalKey: `g:${resolvedGuestId}`,
      };
    }

    const auth = await resolveRequestAuthContext(req);
    if (!auth) {
      return {
        ok: false,
        status: 401,
        error: 'Autenticação necessária para gerenciar esta Live privada.',
      };
    }
    if (auth.userId !== stream.hostUserId) {
      return {
        ok: false,
        status: 403,
        error: 'Apenas o anfitrião que criou esta Live privada pode gerenciá-la.',
      };
    }
    return {
      ok: true,
      stream,
      hostPrincipalType: 'user',
      hostPrincipalId: auth.userId,
      hostPrincipalKey: `u:${auth.userId}`,
    };
  }

  app.post('/api/guest/streams/:roomName/confirm', async (req: Request, res: Response) => {
    const roomName = String(req.params.roomName || '');
    const check = await verifyPrivateStreamHostAccess(req, activeStreams.get(roomName));
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    const { stream, hostPrincipalKey } = check;
    const body = (req.body || {}) as Partial<StartStreamRequest>;
    if (typeof body.actualWidth === 'number' && body.actualWidth > 0) {
      stream.actualWidth = Math.round(body.actualWidth);
    }
    if (typeof body.actualHeight === 'number' && body.actualHeight > 0) {
      stream.actualHeight = Math.round(body.actualHeight);
    }
    if (typeof body.actualFps === 'number' && body.actualFps > 0) {
      stream.actualFps = Math.round(body.actualFps);
    }
    if (typeof body.hasTabAudio === 'boolean') {
      stream.hasTabAudio = body.hasTabAudio;
    }
    if (body.displaySurface) {
      stream.displaySurface = normalizeDisplaySurface(body.displaySurface);
    }
    if (body.originDiagnostics !== undefined) {
      stream.originDiagnostics = sanitizeOriginDiagnostics(body.originDiagnostics);
    }

    stream.hostDisconnectedAt = null;
    stream.lastHeartbeatAt = Date.now();
    const wasConfirmed = stream.isLiveConfirmed;
    stream.isLiveConfirmed = true;

    await broadcastStreamEventForRecord(
      stream,
      wasConfirmed ? 'stream:updated' : 'stream:started',
    );
    res.json({
      stream: toPublicStream(stream, hostPrincipalKey),
      connectedViewers: toConnectedStreamViewers(stream),
    });
  });

  app.post('/api/guest/streams/:roomName/rejoin', async (req: Request, res: Response) => {
    const roomName = String(req.params.roomName || '');
    const existingStream = activeStreams.get(roomName);
    if (!existingStream) {
      const body = (req.body || {}) as Partial<StartStreamRequest> & {
        restoreIfMissing?: unknown;
        inviteCode?: unknown;
        p2pChannelId?: unknown;
      };
      if (
        body.restoreIfMissing !== true ||
        recentlyEndedRooms.has(roomName) ||
        !/^bsg-[a-z0-9-]{4,80}$/i.test(roomName)
      ) {
        res.status(404).json({ error: 'Live privada não encontrada.' });
        return;
      }
      const existingAuth = await resolveRequestAuthContext(req);
      const guestSession = existingAuth ? null : resolveGuestStreamSession(req);
      if (!existingAuth && !guestSession) {
        res.status(401).json({
          error: 'Sessão não autenticada para restaurar a Live privada.',
        });
        return;
      }
      const hostPrincipalType: 'user' | 'guest' = existingAuth ? 'user' : 'guest';
      const hostPrincipalId = existingAuth
        ? existingAuth.userId
        : guestSession!.guestSessionId;
      const hostPrincipalKey =
        hostPrincipalType === 'user'
          ? `u:${hostPrincipalId}`
          : `g:${hostPrincipalId}`;

      // Prevent duplicate active guest-private rooms for the same host principal
      let existingOwned: InternalStreamRecord | null = null;
      for (const candidate of activeStreams.values()) {
        if (candidate.streamMode !== 'guest-private') continue;
        const candidateKey =
          candidate.hostAuthSource === 'guest' && candidate.hostGuestSessionId
            ? `g:${candidate.hostGuestSessionId}`
            : `u:${candidate.hostUserId}`;
        if (candidateKey === hostPrincipalKey) {
          existingOwned = candidate;
          break;
        }
      }
      if (existingOwned) {
        existingOwned.hostDisconnectedAt = null;
        existingOwned.lastHeartbeatAt = Date.now();
        res.json({
          wsUrl: '',
          token: '',
          hostIdentity: existingOwned.hostIdentity,
          hostSecret: existingOwned.hostSecret,
          restored: false,
          streamMode: existingOwned.streamMode,
          inviteCode: existingOwned.inviteCode
            ? formatInviteCode(existingOwned.inviteCode)
            : undefined,
          inviteExpiresAt: existingOwned.inviteExpiresAt,
          stream: toPublicStream(existingOwned, hostPrincipalKey),
          transport: existingOwned.transport,
          transportReason: existingOwned.transportReason,
          ...(existingOwned.transport === 'p2p'
            ? {
                p2p: await buildP2PBootstrap(
                  existingOwned,
                  existingOwned.hostIdentity,
                  'host',
                  hostPrincipalId,
                  hostPrincipalType,
                  existingOwned.inviteVersion,
                ),
              }
            : {}),
        });
        return;
      }

      const now = Date.now();
      const hostAccount = existingAuth
        ? accountStore.getUserById(existingAuth.userId)
        : null;
      const defaultHostName = existingAuth
        ? hostAccount?.name ||
          `Host #${crypto.randomBytes(2).toString('hex').toUpperCase()}`
        : `Visitante #${hostPrincipalId.slice(0, 4).toUpperCase()}`;
      const title = sanitizeText(body.title, 'Live privada', 80);
      const hostName = sanitizeText(body.hostName, defaultHostName, 40);
      const quality = normalizeQuality(body.quality);
      const fps = normalizeFps(body.fps);
      const displaySurface = normalizeDisplaySurface(body.displaySurface);
      const hostIdentity =
        hostPrincipalType === 'user'
          ? `host-${crypto.randomUUID().slice(0, 12)}`
          : `ghost-${crypto.randomUUID().slice(0, 12)}`;
      const candidateSecret = extractHostSecret(req);
      const hostSecret =
        candidateSecret && /^[a-f0-9]{64}$/i.test(candidateSecret)
          ? candidateSecret
          : crypto.randomBytes(32).toString('hex');
      const requestedChannelId =
        typeof body.p2pChannelId === 'string' &&
        /^[a-f0-9]{24,64}$/i.test(body.p2pChannelId.trim())
          ? body.p2pChannelId.trim()
          : null;
      const channelInUse =
        requestedChannelId !== null &&
        Array.from(activeStreams.values()).some(
          (s) => s.p2pChannelId === requestedChannelId,
        );
      const p2pChannelId =
        requestedChannelId && !channelInUse
          ? requestedChannelId
          : crypto.randomBytes(16).toString('hex');
      const activeCodes = collectActiveInviteCodes();
      const requestedInvite =
        typeof body.inviteCode === 'string' ? normalizeInviteCode(body.inviteCode) : '';
      const normalizedInviteCode =
        requestedInvite &&
        requestedInvite.length >= 8 &&
        requestedInvite.length <= 24 &&
        !activeCodes.has(requestedInvite)
          ? requestedInvite
          : generateHighEntropyInviteCode(activeCodes);
      const formattedInviteCode = formatInviteCode(normalizedInviteCode);

      const restoredRecord: InternalStreamRecord = {
        roomName,
        title,
        hostName,
        quality,
        fps,
        actualWidth:
          typeof body.actualWidth === 'number' && body.actualWidth > 0
            ? Math.round(body.actualWidth)
            : null,
        actualHeight:
          typeof body.actualHeight === 'number' && body.actualHeight > 0
            ? Math.round(body.actualHeight)
            : null,
        actualFps:
          typeof body.actualFps === 'number' && body.actualFps > 0
            ? Math.round(body.actualFps)
            : null,
        hasTabAudio: Boolean(body.hasTabAudio),
        displaySurface,
        viewerCount: 0,
        startedAt: now,
        streamMode: 'guest-private',
        isPrivate: true,
        originDiagnostics: sanitizeOriginDiagnostics(body.originDiagnostics),
        hostUserId: existingAuth ? existingAuth.userId : '',
        hostGuestSessionId: existingAuth ? null : hostPrincipalId,
        hostAuthSource: existingAuth ? existingAuth.source : 'guest',
        hostSupabaseToken: existingAuth?.supabaseToken,
        hostSecret,
        hostIdentity,
        accessCode: null,
        inviteCode: normalizedInviteCode,
        inviteVersion: 1,
        inviteRevoked: false,
        inviteExpiresAt: null,
        authorizedGuestGrants: new Map<string, GuestInviteGrant>(),
        hostDisconnectedAt: null,
        isLiveConfirmed: true,
        lastHeartbeatAt: now,
        activeViewerIdentities: new Set<string>(),
        activeViewersByIdentity: new Map<string, ActiveStreamViewer>(),
        revokedUserIds: new Set<string>(),
        revokedPrincipalKeys: new Set<string>(),
        transport: 'p2p',
        transportReason: 'primary',
        p2pChannelId,
        p2pConnectionPath: 'unknown',
      };
      activeStreams.set(roomName, restoredRecord);
      void broadcastStreamEventForRecord(restoredRecord, 'stream:started');
      res.json({
        wsUrl: '',
        token: '',
        hostIdentity: restoredRecord.hostIdentity,
        hostSecret: restoredRecord.hostSecret,
        restored: true,
        streamMode: restoredRecord.streamMode,
        inviteCode: formattedInviteCode,
        inviteExpiresAt: restoredRecord.inviteExpiresAt,
        stream: toPublicStream(restoredRecord, hostPrincipalKey),
        transport: 'p2p',
        transportReason: 'primary',
        p2p: await buildP2PBootstrap(
          restoredRecord,
          restoredRecord.hostIdentity,
          'host',
          hostPrincipalId,
          hostPrincipalType,
          restoredRecord.inviteVersion,
        ),
      });
      return;
    }

    const check = await verifyPrivateStreamHostAccess(req, existingStream);
    if (!check.ok) {
      res.status(check.status).json({ error: check.error });
      return;
    }
    const { stream, hostPrincipalType, hostPrincipalId, hostPrincipalKey } = check;

    if (stream.transport === 'p2p') {
      stream.hostDisconnectedAt = null;
      stream.lastHeartbeatAt = Date.now();
      res.json({
        wsUrl: '',
        token: '',
        hostIdentity: stream.hostIdentity,
        streamMode: stream.streamMode,
        inviteCode: stream.inviteCode ? formatInviteCode(stream.inviteCode) : undefined,
        inviteExpiresAt: stream.inviteExpiresAt,
        stream: toPublicStream(stream, hostPrincipalKey),
        transport: 'p2p',
        transportReason: stream.transportReason,
        p2p: await buildP2PBootstrap(
          stream,
          stream.hostIdentity,
          'host',
          hostPrincipalId,
          hostPrincipalType,
          stream.inviteVersion,
        ),
      });
      return;
    }

    const cfg = getLiveKitConfig();
    if (!cfg.configured) {
      res.status(503).json({ error: 'LiveKit não configurado no servidor.' });
      return;
    }

    try {
      if (!options.onCreateRoom) {
        const roomService = new RoomServiceClient(
          cfg.httpUrl,
          cfg.apiKey,
          cfg.apiSecret,
        );
        try {
          await roomService.createRoom({
            name: roomName,
            emptyTimeout: 90,
            departureTimeout: 45,
            maxParticipants: 50,
            metadata: JSON.stringify({
              title: stream.title,
              hostName: stream.hostName,
              quality: stream.quality,
              fps: stream.fps,
              isPrivate: true,
            }),
          });
        } catch {
          // Room may already exist
        }
      }

      const jwt = await createHostJwt(
        cfg,
        stream.roomName,
        stream.hostIdentity,
        stream.hostName,
      );
      stream.hostDisconnectedAt = null;
      stream.lastHeartbeatAt = Date.now();

      res.json({
        wsUrl: cfg.wsUrl,
        token: jwt,
        hostIdentity: stream.hostIdentity,
        streamMode: stream.streamMode,
        inviteCode: stream.inviteCode ? formatInviteCode(stream.inviteCode) : undefined,
        inviteExpiresAt: stream.inviteExpiresAt,
        stream: toPublicStream(stream, hostPrincipalKey),
        transport: 'livekit',
        transportReason: stream.transportReason,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Falha ao gerar token de reconexão.';
      res.status(502).json({ error: message });
    }
  });

  app.post('/api/guest/streams/:roomName/heartbeat', async (req: Request, res: Response) => {
    const roomName = String(req.params.roomName || '');
    const existing = activeStreams.get(roomName);
    if (!existing && recentlyEndedRooms.has(roomName)) {
      res.status(410).json({
        error: 'Esta Live privada já foi encerrada.',
        code: 'STREAM_ENDED',
      });
      return;
    }
    const check = await verifyPrivateStreamHostAccess(req, existing);
    if (!check.ok) {
      res.status(check.status).json({
        error: check.error,
        ...(check.status === 404 ? { code: 'STREAM_NOT_FOUND' } : {}),
      });
      return;
    }
    const { stream, hostPrincipalKey } = check;
    stream.hostDisconnectedAt = null;
    stream.lastHeartbeatAt = Date.now();

    const changed = applyStreamHeartbeatUpdate(stream, req.body || {});
    if (changed && stream.isLiveConfirmed) {
      void broadcastStreamEventForRecord(stream, 'stream:updated');
    }

    res.json({
      stream: toPublicStream(stream, hostPrincipalKey),
      connectedViewers: toConnectedStreamViewers(stream),
    });
  });

  app.post('/api/guest/streams/:roomName/refresh-ice', async (req: Request, res: Response) => {
    const roomName = String(req.params.roomName || '');
    const stream = activeStreams.get(roomName);
    if (!stream || stream.streamMode !== 'guest-private') {
      res.status(404).json({
        error: 'Esta Live privada já foi encerrada ou não está mais disponível.',
        code: 'STREAM_NOT_FOUND',
      });
      return;
    }
    if (stream.transport !== 'p2p') {
      res.status(400).json({ error: 'Esta Live privada não utiliza transporte P2P.' });
      return;
    }

    const secret = extractHostSecret(req);
    if (secret) {
      const check = await verifyPrivateStreamHostAccess(req, stream);
      if (!check.ok) {
        res.status(check.status).json({ error: check.error });
        return;
      }
      stream.hostDisconnectedAt = null;
      stream.lastHeartbeatAt = Date.now();
      res.json({
        p2p: await buildP2PBootstrap(
          stream,
          stream.hostIdentity,
          'host',
          check.hostPrincipalId,
          check.hostPrincipalType,
          stream.inviteVersion,
        ),
      });
      return;
    }

    if (stream.inviteRevoked || isGuestInviteExpired(stream)) {
      res.status(403).json({
        error: stream.inviteRevoked
          ? 'O convite desta Live privada foi revogado pelo transmissor.'
          : 'O convite desta Live privada expirou.',
        accessDenied: true,
      });
      return;
    }

    const auth = await resolveRequestAuthContext(req);
    const guestSession = auth ? null : resolveGuestStreamSession(req);
    const principalType: 'user' | 'guest' | null = auth
      ? 'user'
      : guestSession
        ? 'guest'
        : null;
    const principalId = auth ? auth.userId : guestSession?.guestSessionId ?? null;
    const principalKey =
      principalType === 'user' && principalId
        ? `u:${principalId}`
        : principalType === 'guest' && principalId
          ? `g:${principalId}`
          : null;

    if (
      !principalType ||
      !principalId ||
      !principalKey ||
      stream.revokedPrincipalKeys.has(principalKey) ||
      !isPrincipalAuthorizedForGuestStream(stream, principalKey)
    ) {
      res.status(403).json({
        error: 'Acesso não autorizado para renovar credenciais desta Live privada.',
        accessDenied: true,
      });
      return;
    }

    const rawPeerId = (req.body as { peerId?: unknown } | undefined)?.peerId;
    const requestedPeerId =
      typeof rawPeerId === 'string' && rawPeerId.trim().length > 0 && rawPeerId.trim().length <= 128
        ? rawPeerId.trim()
        : null;

    let resolvedViewer =
      requestedPeerId ? stream.activeViewersByIdentity.get(requestedPeerId) ?? null : null;
    if (resolvedViewer && resolvedViewer.principalKey !== principalKey) {
      resolvedViewer = null;
    }
    if (!resolvedViewer) {
      for (const candidate of stream.activeViewersByIdentity.values()) {
        if (candidate.principalKey === principalKey) {
          resolvedViewer = candidate;
          break;
        }
      }
    }

    const peerId =
      resolvedViewer?.viewerIdentity ??
      `${principalType === 'guest' ? 'guest' : 'viewer'}-${principalId.slice(0, 8)}-${crypto.randomBytes(4).toString('hex')}`;

    res.json({
      p2p: await buildP2PBootstrap(
        stream,
        peerId,
        'viewer',
        principalId,
        principalType,
        stream.inviteVersion,
      ),
    });
  });

  app.post('/api/guest/streams/:roomName/end', async (req: Request, res: Response) => {
    const roomName = String(req.params.roomName || '');
    const stream = activeStreams.get(roomName);
    if (!stream) {
      res.json({ ok: true, alreadyEnded: true });
      return;
    }
    if (stream.streamMode !== 'guest-private') {
      res.status(403).json({ error: 'Apenas o criador da Live privada pode encerrá-la.' });
      return;
    }
    const secret = extractHostSecret(req);
    if (!timingSafeMatch(secret, stream.hostSecret)) {
      res.status(403).json({
        error: 'Apenas o criador da Live privada pode encerrá-la.',
      });
      return;
    }
    // Verify identity consistency if session credentials are present (preserves sendBeacon compatibility)
    if (stream.hostAuthSource === 'guest') {
      const guestSession = resolveGuestStreamSession(req);
      if (guestSession && guestSession.guestSessionId !== stream.hostGuestSessionId) {
        res.status(403).json({ error: 'Sessão de visitante incompatível.' });
        return;
      }
    } else {
      const auth = await resolveRequestAuthContext(req);
      if (auth && auth.userId !== stream.hostUserId) {
        res.status(403).json({ error: 'Conta incompatível com o anfitrião da Live privada.' });
        return;
      }
    }

    await endAndCleanupStream(roomName, { intentional: true });
    res.json({ ok: true });
  });

  app.post(
    '/api/guest/streams/:roomName/invite/revoke',
    async (req: Request, res: Response) => {
      const roomName = String(req.params.roomName || '');
      const check = await verifyPrivateStreamHostAccess(req, activeStreams.get(roomName));
      if (!check.ok) {
        res.status(check.status).json({ error: check.error });
        return;
      }
      const { stream } = check;
      stream.inviteRevoked = true;
      stream.inviteCode = null;
      stream.inviteVersion += 1;

      const revokedViewerCount = await revokeAllGuestViewersForStream(
        stream,
        'O convite desta Live privada foi revogado pelo transmissor.',
      );

      if (stream.isLiveConfirmed) {
        void broadcastStreamEventForRecord(stream, 'stream:updated');
      }

      res.json({
        ok: true,
        roomName: stream.roomName,
        inviteCode: null,
        inviteRevoked: true,
        inviteExpiresAt: stream.inviteExpiresAt,
        revokedViewerCount,
      });
    },
  );

  app.post(
    '/api/guest/streams/:roomName/invite/regenerate',
    async (req: Request, res: Response) => {
      const roomName = String(req.params.roomName || '');
      const check = await verifyPrivateStreamHostAccess(req, activeStreams.get(roomName));
      if (!check.ok) {
        res.status(check.status).json({ error: check.error });
        return;
      }
      const { stream } = check;
      const body = (req.body || {}) as { inviteExpiresInMinutes?: unknown };
      if (body.inviteExpiresInMinutes !== undefined) {
        const mins = normalizeInviteExpiresInMinutes(body.inviteExpiresInMinutes);
        stream.inviteExpiresAt = mins !== null ? Date.now() + mins * 60 * 1000 : null;
      }

      const freshCode = generateHighEntropyInviteCode(collectActiveInviteCodes());
      stream.inviteCode = freshCode;
      stream.inviteVersion += 1;
      stream.inviteRevoked = false;

      // Revoke viewers tied to older invite versions so only holders of the new invite can watch
      const revokedViewerCount = await revokeAllGuestViewersForStream(
        stream,
        'O transmissor gerou um novo convite para esta Live privada.',
      );

      if (stream.isLiveConfirmed) {
        void broadcastStreamEventForRecord(stream, 'stream:updated');
      }

      res.json({
        ok: true,
        roomName: stream.roomName,
        inviteCode: formatInviteCode(freshCode),
        inviteRevoked: false,
        inviteExpiresAt: stream.inviteExpiresAt,
        revokedViewerCount,
      });
    },
  );

  app.post('/api/guest/streams/join-by-invite', async (req: Request, res: Response) => {
    const clientKey = computeVisitorAntiAbuseHash(req);
    const rateCheck = inviteRateLimiter.check(clientKey);
    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
      res.status(429).json({
        error: `Muitas tentativas inválidas de convite. Aguarde ${rateCheck.retryAfterSeconds}s e tente novamente.`,
        retryAfterSeconds: rateCheck.retryAfterSeconds,
      });
      return;
    }

    const rawCode = (req.body as { inviteCode?: unknown } | undefined)?.inviteCode;
    const normalizedCode = normalizeInviteCode(rawCode);
    if (!normalizedCode || normalizedCode.length < 6) {
      inviteRateLimiter.recordFailure(clientKey);
      res.status(400).json({
        error: 'Informe um código de convite válido.',
      });
      return;
    }

    let matched: InternalStreamRecord | null = null;
    for (const stream of activeStreams.values()) {
      if (
        stream.streamMode === 'guest-private' &&
        stream.isLiveConfirmed &&
        stream.inviteCode &&
        timingSafeMatch(normalizedCode, stream.inviteCode)
      ) {
        matched = stream;
      }
    }

    if (!matched) {
      inviteRateLimiter.recordFailure(clientKey);
      res.status(404).json({
        error: 'Convite inválido, revogado ou Live privada já encerrada.',
      });
      return;
    }

    if (matched.inviteRevoked || isGuestInviteExpired(matched)) {
      inviteRateLimiter.recordFailure(clientKey);
      res.status(403).json({
        error: matched.inviteRevoked
          ? 'Este convite foi revogado pelo transmissor.'
          : 'Este convite expirou.',
        accessDenied: true,
      });
      return;
    }

    inviteRateLimiter.recordSuccess(clientKey);

    const cfg = getLiveKitConfig();
    if (matched.transport !== 'p2p' && !cfg.configured) {
      res.status(503).json({
        error: 'LiveKit não configurado no servidor.',
      });
      return;
    }

    // Both unauthenticated guests AND authenticated users with a valid invite can watch a guest-private live
    const auth = await resolveRequestAuthContext(req);
    let principal: {
      principalType: 'user' | 'guest';
      principalId: string;
      displayName: string;
      authSource: 'local' | 'supabase' | 'guest';
      supabaseToken?: string;
    };

    let issuedGuestSessionToken: string | undefined;
    if (auth) {
      const profile = accountStore.getUserById(auth.userId);
      principal = {
        principalType: 'user',
        principalId: auth.userId,
        displayName: profile?.name || 'Convidado',
        authSource: auth.source,
        supabaseToken: auth.supabaseToken,
      };
    } else {
      const issued = getOrIssueGuestStreamSessionWithToken(req, res);
      const guestSession = issued.session;
      issuedGuestSessionToken = issued.signedToken;
      principal = {
        principalType: 'guest',
        principalId: guestSession.guestSessionId,
        displayName: `Convidado #${guestSession.guestSessionId.slice(0, 4).toUpperCase()}`,
        authSource: 'guest',
      };
    }

    const principalKey =
      principal.principalType === 'guest'
        ? `g:${principal.principalId}`
        : `u:${principal.principalId}`;

    matched.authorizedGuestGrants.set(principalKey, {
      principalKey,
      principalType: principal.principalType,
      principalId: principal.principalId,
      inviteVersion: matched.inviteVersion,
      grantedAt: Date.now(),
    });
    matched.revokedPrincipalKeys.delete(principalKey);

    pushStreamEventToPrincipal(principalKey, matched, 'stream:started');

    try {
      const payload = await issueGuestViewerJoinPayload(cfg, matched, principal);
      res.json(
        issuedGuestSessionToken
          ? { ...payload, guestSessionToken: issuedGuestSessionToken }
          : payload,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Erro ao gerar acesso para convidado.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/guest/streams/:roomName/join', async (req: Request, res: Response) => {
    const roomName = String(req.params.roomName || '');
    const stream = activeStreams.get(roomName);
    if (!stream || !stream.isLiveConfirmed) {
      res.status(404).json({
        error: 'Esta Live privada já foi encerrada ou não está mais disponível.',
      });
      return;
    }
    if (stream.streamMode !== 'guest-private') {
      res.status(403).json({
        error: 'Esta transmissão é exclusiva para amigos autenticados.',
        accessDenied: true,
      });
      return;
    }

    const auth = await resolveRequestAuthContext(req);
    const guestSession = auth ? null : resolveGuestStreamSession(req);
    const providedCode = normalizeInviteCode(
      (req.body as { inviteCode?: unknown } | undefined)?.inviteCode,
    );

    const isHost = Boolean(
      (stream.hostAuthSource === 'guest' &&
        guestSession &&
        guestSession.guestSessionId === stream.hostGuestSessionId) ||
        (stream.hostAuthSource !== 'guest' &&
          auth &&
          auth.userId === stream.hostUserId),
    );

    if (!isHost && (stream.inviteRevoked || isGuestInviteExpired(stream))) {
      res.status(403).json({
        error: stream.inviteRevoked
          ? 'O convite desta Live privada foi revogado pelo transmissor.'
          : 'O convite desta Live privada expirou.',
        accessDenied: true,
      });
      return;
    }

    let principalKey: string | null = auth
      ? `u:${auth.userId}`
      : guestSession
        ? `g:${guestSession.guestSessionId}`
        : null;

    let authorized = Boolean(
      principalKey && isPrincipalAuthorizedForGuestStream(stream, principalKey),
    );

    // Optional invite code upgrade if supplied directly to the room endpoint (still rate-limited)
    let issuedGuestSessionToken: string | undefined;
    if (!authorized && providedCode) {
      const clientKey = computeVisitorAntiAbuseHash(req);
      const rateCheck = inviteRateLimiter.check(clientKey);
      if (!rateCheck.allowed) {
        res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
        res.status(429).json({
          error: `Muitas tentativas inválidas. Aguarde ${rateCheck.retryAfterSeconds}s.`,
          retryAfterSeconds: rateCheck.retryAfterSeconds,
        });
        return;
      }
      if (stream.inviteCode && timingSafeMatch(providedCode, stream.inviteCode)) {
        inviteRateLimiter.recordSuccess(clientKey);
        const issued = auth ? null : getOrIssueGuestStreamSessionWithToken(req, res);
        const resolvedGuest = issued?.session ?? null;
        issuedGuestSessionToken = issued?.signedToken;
        principalKey = auth
          ? `u:${auth.userId}`
          : `g:${resolvedGuest!.guestSessionId}`;
        stream.authorizedGuestGrants.set(principalKey, {
          principalKey,
          principalType: auth ? 'user' : 'guest',
          principalId: auth ? auth.userId : resolvedGuest!.guestSessionId,
          inviteVersion: stream.inviteVersion,
          grantedAt: Date.now(),
        });
        stream.revokedPrincipalKeys.delete(principalKey);
        authorized = true;
      } else {
        inviteRateLimiter.recordFailure(clientKey);
      }
    }

    if (!authorized || !principalKey) {
      res.status(principalKey ? 403 : 401).json({
        error:
          'Acesso negado. Conhecer o endereço da sala não concede acesso sem um convite válido.',
        accessDenied: true,
      });
      return;
    }

    const cfg = getLiveKitConfig();
    if (stream.transport !== 'p2p' && !cfg.configured) {
      res.status(503).json({
        error: 'LiveKit não configurado no servidor.',
      });
      return;
    }

    const principal = auth
      ? {
          principalType: 'user' as const,
          principalId: auth.userId,
          displayName: accountStore.getUserById(auth.userId)?.name || 'Convidado',
          authSource: auth.source,
          supabaseToken: auth.supabaseToken,
        }
      : {
          principalType: 'guest' as const,
          principalId: principalKey.slice(2),
          displayName: `Convidado #${principalKey.slice(2, 6).toUpperCase()}`,
          authSource: 'guest' as const,
        };

    try {
      const payload = await issueGuestViewerJoinPayload(cfg, stream, principal);
      res.json(
        issuedGuestSessionToken
          ? { ...payload, guestSessionToken: issuedGuestSessionToken }
          : payload,
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Erro ao gerar acesso.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/guest/streams/:roomName/leave', (req: Request, res: Response) => {
    const roomName = String(req.params.roomName || '');
    const stream = activeStreams.get(roomName);
    if (!stream || stream.streamMode !== 'guest-private') {
      res.json({ ok: true });
      return;
    }

    const body = (req.body || {}) as { viewerIdentity?: unknown };
    if (typeof body.viewerIdentity === 'string' && body.viewerIdentity) {
      stream.activeViewerIdentities.delete(body.viewerIdentity);
      stream.activeViewersByIdentity.delete(body.viewerIdentity);
      stream.viewerCount = stream.activeViewerIdentities.size;
      if (stream.isLiveConfirmed) {
        void broadcastStreamEventForRecord(stream, 'stream:updated');
      }
    }

    res.json({ ok: true });
  });

  // Safe Supabase OAuth PKCE callback bridge (handles popup in iframe preview + full-page redirect)
  // Zero secrets, zero query interpolation into HTML, strict same-origin postMessage,
  // and never redirects a PKCE code into a detached context that lacks its code_verifier.
  app.get(['/auth/callback', '/auth/callback/'], (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.type('html').send(`<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>BLACK STREAM — Concluindo login</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #050706;
        color: #e4e4e7;
        font-family: system-ui, -apple-system, sans-serif;
        font-size: 14px;
        padding: 16px;
        box-sizing: border-box;
      }
      .card {
        padding: 24px 28px;
        border-radius: 16px;
        border: 1px solid rgba(16, 185, 129, 0.25);
        background: rgba(9, 21, 16, 0.92);
        text-align: center;
        max-width: 380px;
        width: 100%;
      }
      .title {
        font-weight: 700;
        color: #ffffff;
        margin: 0 0 8px;
      }
      .sub {
        margin: 0;
        color: #a1a1aa;
        font-size: 13px;
        line-height: 1.5;
      }
      .actions {
        margin-top: 16px;
        display: none;
        gap: 10px;
        justify-content: center;
        flex-wrap: wrap;
      }
      .btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 40px;
        padding: 0 16px;
        border-radius: 10px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        text-decoration: none;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: #000000;
        color: #ffffff;
      }
      .btn-primary {
        background: #059669;
        border-color: #10b981;
      }
    </style>
  </head>
  <body>
    <div class="card">
      <p class="title">BLACK STREAM</p>
      <p class="sub" id="bs-status">Concluindo autenticação com segurança...</p>
      <div class="actions" id="bs-actions">
        <a class="btn btn-primary" href="/?tab=account">Abrir BLACK STREAM</a>
        <button class="btn" type="button" id="bs-close-btn">Fechar janela</button>
      </div>
    </div>
    <script>
      (function () {
        var searchParams = new URLSearchParams(window.location.search || '');
        var hashRaw = (window.location.hash || '').replace(/^#/, '');
        var hashParams = new URLSearchParams(hashRaw);
        var code = searchParams.get('code') || '';
        var flowId = searchParams.get('sb_flow_id') || '';
        var error = searchParams.get('error') || hashParams.get('error') || '';
        var errorDescription =
          searchParams.get('error_description') ||
          hashParams.get('error_description') ||
          '';

        function hasStorageCodeVerifier(storage) {
          try {
            if (!storage) return false;
            for (var i = 0; i < storage.length; i += 1) {
              var k = storage.key(i);
              if (
                k &&
                /^sb-.*-code-verifier(?:-[a-z0-9_-]+)?$/i.test(k) &&
                !/-code-verifier-index$/i.test(k) &&
                storage.getItem(k)
              ) {
                return true;
              }
            }
          } catch (e) {
            return false;
          }
          return false;
        }

        function showDetachedPopupNotice(message) {
          var statusEl = document.getElementById('bs-status');
          var actionsEl = document.getElementById('bs-actions');
          var closeBtn = document.getElementById('bs-close-btn');
          if (statusEl) statusEl.textContent = message;
          if (actionsEl) actionsEl.style.display = 'flex';
          if (closeBtn) {
            closeBtn.addEventListener('click', function () {
              window.close();
            });
          }
        }

        if (window.opener && !window.opener.closed) {
          try {
            window.opener.postMessage(
              {
                type: 'BLACK_STREAM_OAUTH_CALLBACK',
                code: code,
                flowId: flowId,
                error: error,
                errorDescription: errorDescription
              },
              window.location.origin
            );
            window.close();
            return;
          } catch (e) {
            // Fall through to detached-context safety check
          }
        }

        var isNamedPopup = window.name === 'black_stream_google_oauth';
        var hasLocalVerifier =
          hasStorageCodeVerifier(window.localStorage) ||
          hasStorageCodeVerifier(window.sessionStorage);

        // Never redirect a PKCE code into a context that lacks its original code_verifier
        if (code && (isNamedPopup || !hasLocalVerifier)) {
          try {
            window.history.replaceState({}, '', '/auth/callback');
          } catch (e) {
            // ignore
          }
          showDetachedPopupNotice(
            'A comunicação segura com a janela principal foi interrompida pelo navegador. Abra o BLACK STREAM nesta aba para entrar com Google normalmente.'
          );
          return;
        }

        if (error && isNamedPopup) {
          try {
            window.history.replaceState({}, '', '/auth/callback');
          } catch (e) {
            // ignore
          }
          showDetachedPopupNotice(
            'O login com Google não foi concluído. Você pode fechar esta janela e tentar novamente.'
          );
          return;
        }

        var nextUrl = '/' + (window.location.search || '') + (window.location.hash || '');
        window.location.replace(nextUrl);
      })();
    </script>
  </body>
</html>`);
  });

  const serverDir = path.dirname(fileURLToPath(import.meta.url));
  const distDir = fs.existsSync(path.resolve(serverDir, 'dist'))
    ? path.resolve(serverDir, 'dist')
    : path.resolve(process.cwd(), 'dist');
  const hasDistBundle = fs.existsSync(path.join(distDir, 'index.html'));
  const isExplicitDev =
    process.env.NODE_ENV === 'development' ||
    process.env.npm_lifecycle_event === 'dev';
  const isProd =
    !isExplicitDev &&
    (process.env.NODE_ENV === 'production' ||
      process.env.npm_lifecycle_event === 'start' ||
      (Boolean(process.env.K_SERVICE) && hasDistBundle));

  if (!options.skipVite) {
    if (!isProd) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else if (hasDistBundle) {
      const distIndexPath = path.join(distDir, 'index.html');
      const renderIndexHtmlWithPublicConfig = (): string => {
        const html = fs.readFileSync(distIndexPath, 'utf8');
        const supaCfg = getServerSupabaseConfig();
        const publicConfig = {
          supabaseUrl: supaCfg.url,
          supabasePublishableKey: supaCfg.publishableKey,
        };
        if (!publicConfig.supabaseUrl && !publicConfig.supabasePublishableKey) {
          return html;
        }
        const safeJson = JSON.stringify(publicConfig).replace(/</g, '\\u003c');
        const scriptTag = `<script>window.__BLACK_STREAM_PUBLIC_CONFIG__=${safeJson};</script>`;
        if (html.includes('<head>')) {
          return html.replace('<head>', `<head>${scriptTag}`);
        }
        return html.includes('</head>')
          ? html.replace('</head>', `${scriptTag}</head>`)
          : `${scriptTag}${html}`;
      };

      app.use(express.static(distDir, { index: false }));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/')) {
          next();
          return;
        }
        res.setHeader('Cache-Control', 'no-store');
        res.type('html').send(renderIndexHtmlWithPublicConfig());
      });
    } else {
      console.warn(
        `[BLACK STREAM] Production static bundle not found at ${distDir}. Run "npm run build" before starting in production.`,
      );
    }
  }

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', async (request, socket, head) => {
    try {
      const parsedUrl = new URL(request.url || '/', 'http://localhost');
      if (parsedUrl.pathname !== '/api/ws') {
        return;
      }
      const wsOriginHeader = request.headers.origin;
      if (wsOriginHeader) {
        const wsHost = String(
          request.headers['x-forwarded-host'] || request.headers.host || '',
        );
        const wsOriginCheck = isOriginAllowedForHost(
          wsOriginHeader,
          wsHost,
          allowedCorsOrigins,
        );
        if (!wsOriginCheck.allowed) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
      }
      const pixChargeId = parsedUrl.searchParams.get('pixChargeId') || null;
      const p2pQueryToken = parsedUrl.searchParams.get('p2pToken') || null;
      let initialP2pTicket: P2PSignalingTicketPayload | null = null;
      if (p2pQueryToken) {
        const verified = verifyP2PSignalingToken(p2pQueryToken);
        const targetStream = verified ? activeStreams.get(verified.roomName) : null;
        const access =
          verified && targetStream
            ? await verifyP2pTicketAccess(verified, targetStream, true)
            : { allowed: false };
        if (!verified || !targetStream || !access.allowed) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        initialP2pTicket = verified;
      }

      let sessionToken: string | null = null;
      let bridgeCookieVal: string | null = null;
      const cookieHeader = request.headers.cookie;
      if (cookieHeader) {
        for (const part of cookieHeader.split(';')) {
          const idx = part.indexOf('=');
          if (idx <= 0) continue;
          const k = part.slice(0, idx).trim();
          if (k === SESSION_COOKIE_NAME) {
            sessionToken = decodeURIComponent(part.slice(idx + 1).trim());
          } else if (k === AUTH_BRIDGE_COOKIE_NAME) {
            bridgeCookieVal = decodeURIComponent(part.slice(idx + 1).trim());
          }
        }
      }
      const wsTokenCandidates: string[] = [];
      const rawCustomHeader = request.headers['x-blackstream-auth'];
      const customWsToken =
        typeof rawCustomHeader === 'string'
          ? (extractBearerTokenValue(rawCustomHeader) ?? rawCustomHeader.trim())
          : null;
      if (customWsToken) wsTokenCandidates.push(customWsToken);
      const bearerWsToken = extractBearerTokenValue(request.headers.authorization);
      if (bearerWsToken && !wsTokenCandidates.includes(bearerWsToken)) {
        wsTokenCandidates.push(bearerWsToken);
      }
      if (sessionToken && !wsTokenCandidates.includes(sessionToken)) {
        wsTokenCandidates.push(sessionToken);
      }

      let userId: string | null = accountStore.verifySessionToken(sessionToken);
      if (!userId) {
        for (const candidate of wsTokenCandidates) {
          const localId = accountStore.verifySessionToken(candidate);
          if (localId) {
            userId = localId;
            break;
          }
          const supaIdentity = await verifySupabaseAccessToken(candidate);
          if (supaIdentity) {
            accountStore.upsertSupabaseShadowUser(supaIdentity);
            userId = supaIdentity.id;
            break;
          }
        }
      }
      if (!userId && bridgeCookieVal) {
        const parsedBridge = verifyAuthBridgeCookieValue(bridgeCookieVal);
        if (parsedBridge && !revokedBridgeJtis.has(parsedBridge.jti)) {
          accountStore.upsertSupabaseShadowUser({
            id: parsedBridge.uid,
            email: parsedBridge.email,
            name: parsedBridge.name,
            username: parsedBridge.username,
          });
          userId = parsedBridge.uid;
        }
      }
      if (
        !userId &&
        !pixChargeId &&
        !initialP2pTicket &&
        !isServerSupabaseConfigured()
      ) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        const connId = `ws-${crypto.randomUUID().slice(0, 12)}`;
        let isAlive = true;
        let activeP2pTicket: P2PSignalingTicketPayload | null = initialP2pTicket;

        const detachP2pRelayPeer = (notifyPeers: boolean) => {
          if (!activeP2pTicket) return;
          const { channelId, peerId, roomName, role } = activeP2pTicket;
          const roomPeers = p2pRelayRooms.get(channelId);
          let removedActivePeer = false;
          if (roomPeers) {
            if (roomPeers.get(peerId) === ws) {
              roomPeers.delete(peerId);
              removedActivePeer = true;
            }
            if (notifyPeers && roomPeers.size > 0) {
              const byePayload = JSON.stringify({
                type: 'p2p:signal',
                envelope: {
                  kind: 'peer-bye',
                  roomName,
                  channelId,
                  fromPeerId: peerId,
                  fromRole: role,
                  sentAt: Date.now(),
                },
              });
              for (const otherWs of roomPeers.values()) {
                if (otherWs.readyState === WebSocket.OPEN) {
                  try {
                    otherWs.send(byePayload);
                  } catch {
                    // ignore
                  }
                }
              }
            }
            if (roomPeers.size === 0) {
              p2pRelayRooms.delete(channelId);
            }
          }
          if (role === 'viewer' && removedActivePeer) {
            const stream = activeStreams.get(roomName);
            if (stream && stream.activeViewersByIdentity.has(peerId)) {
              stream.activeViewerIdentities.delete(peerId);
              stream.activeViewersByIdentity.delete(peerId);
              stream.viewerCount = stream.activeViewerIdentities.size;
              if (
                stream.isLiveConfirmed &&
                (stream.streamMode === 'guest-private' || !stream.isPrivate)
              ) {
                void broadcastStreamEventForRecord(stream, 'stream:updated');
              }
            }
          }
          activeP2pTicket = null;
        };

        const attachAuthenticatedUser = (uid: string) => {
          if (userId === uid) return;
          userId = uid;
          let userSet = wsClientsByUser.get(uid);
          if (!userSet) {
            userSet = new Set();
            wsClientsByUser.set(uid, userSet);
          }
          userSet.add(ws);
          accountStore.registerSocketConnection(uid, connId);
          const selfVisible = accountStore.getVisiblePresenceForViewer(uid, uid);
          sendWsEvent(ws, {
            type: 'connected',
            userId: uid,
            effectivePresence: selfVisible,
          });
          broadcastPresenceChange(uid);
        };

        if (userId) {
          const initialUid = userId;
          userId = null;
          attachAuthenticatedUser(initialUid);
        }

        const authGraceTimer =
          !userId && !pixChargeId && !initialP2pTicket
            ? setTimeout(() => {
                if (!userId && !activeP2pTicket && ws.readyState === WebSocket.OPEN) {
                  ws.close(4001, 'Unauthorized');
                }
              }, 8000)
            : null;

        if (pixChargeId) {
          let watchers = pixWatchersByChargeId.get(pixChargeId);
          if (!watchers) {
            watchers = new Set();
            pixWatchersByChargeId.set(pixChargeId, watchers);
          }
          watchers.add(ws);
        }

        ws.on('pong', () => {
          isAlive = true;
          if (userId) accountStore.touchUserActivity(userId);
        });

        ws.on('message', async (raw) => {
          try {
            const msg = JSON.parse(String(raw || '{}')) as {
              type?: string;
              pixChargeId?: string;
              token?: string;
              roomName?: string;
              channelId?: string;
              peerId?: string;
              envelope?: Record<string, unknown>;
            };
            if (msg.type === 'auth' && typeof msg.token === 'string' && msg.token) {
              const localUid = accountStore.verifySessionToken(msg.token);
              if (localUid) {
                if (authGraceTimer) clearTimeout(authGraceTimer);
                attachAuthenticatedUser(localUid);
              } else {
                const supaUser = await verifySupabaseAccessToken(msg.token);
                if (supaUser) {
                  if (authGraceTimer) clearTimeout(authGraceTimer);
                  accountStore.upsertSupabaseShadowUser(supaUser);
                  attachAuthenticatedUser(supaUser.id);
                }
              }
            } else if (msg.type === 'ping') {
              isAlive = true;
              if (userId) accountStore.touchUserActivity(userId);
              ws.send(JSON.stringify({ type: 'pong' }));
            } else if (
              msg.type === 'pix:watch' &&
              typeof msg.pixChargeId === 'string' &&
              msg.pixChargeId
            ) {
              let watchers = pixWatchersByChargeId.get(msg.pixChargeId);
              if (!watchers) {
                watchers = new Set();
                pixWatchersByChargeId.set(msg.pixChargeId, watchers);
              }
              watchers.add(ws);
            } else if (msg.type === 'p2p:join') {
              const ticket =
                typeof msg.token === 'string' && msg.token
                  ? verifyP2PSignalingToken(msg.token)
                  : activeP2pTicket;
              const stream = ticket ? activeStreams.get(ticket.roomName) : null;
              const access =
                ticket && stream
                  ? await verifyP2pTicketAccess(ticket, stream, true)
                  : { allowed: false, reason: 'Acesso à sinalização P2P não autorizado.' };
              if (
                !ticket ||
                !stream ||
                !access.allowed ||
                (msg.roomName && msg.roomName !== ticket.roomName) ||
                (msg.channelId && msg.channelId !== ticket.channelId) ||
                (msg.peerId && msg.peerId !== ticket.peerId)
              ) {
                const ticketPrincipalType =
                  ticket?.principalType === 'guest' ? 'guest' : 'user';
                const ticketPrincipalKey = ticket?.userId
                  ? ticketPrincipalType === 'guest'
                    ? `g:${ticket.userId}`
                    : `u:${ticket.userId}`
                  : '';
                const wasRevoked = Boolean(
                  stream &&
                    ticket &&
                    ((ticket.userId && stream.revokedUserIds.has(ticket.userId)) ||
                      (ticketPrincipalKey &&
                        stream.revokedPrincipalKeys.has(ticketPrincipalKey)) ||
                      stream.inviteRevoked),
                );
                ws.send(
                  JSON.stringify({
                    type: wasRevoked ? 'p2p:revoked' : 'p2p:error',
                    error:
                      access.reason ||
                      'Acesso à sinalização P2P não autorizado.',
                  }),
                );
                ws.close(4003, 'Forbidden');
                return;
              }
              if (authGraceTimer) clearTimeout(authGraceTimer);
              activeP2pTicket = ticket;
              // Ensure reconnecting authorized viewer is tracked for future revocation
              if (
                ticket.role === 'viewer' &&
                ticket.userId &&
                !stream.activeViewersByIdentity.has(ticket.peerId)
              ) {
                const pType = ticket.principalType === 'guest' ? 'guest' : 'user';
                const pKey = pType === 'guest' ? `g:${ticket.userId}` : `u:${ticket.userId}`;
                const reconnectedDisplayName =
                  pType === 'guest'
                    ? `Convidado #${ticket.userId.slice(0, 4).toUpperCase()}`
                    : accountStore.getUserById(ticket.userId)?.name || 'Espectador';
                stream.activeViewersByIdentity.set(ticket.peerId, {
                  viewerIdentity: ticket.peerId,
                  userId: ticket.userId,
                  displayName: reconnectedDisplayName,
                  principalType: pType,
                  principalKey: pKey,
                  authSource: pType === 'guest' ? 'guest' : stream.hostAuthSource,
                  supabaseToken: pType === 'guest' ? undefined : stream.hostSupabaseToken,
                  inviteVersion: ticket.inviteVersion,
                  joinedAt: Date.now(),
                });
                stream.activeViewerIdentities.add(ticket.peerId);
                stream.viewerCount = stream.activeViewerIdentities.size;
                if (
                  stream.isLiveConfirmed &&
                  (stream.streamMode === 'guest-private' || !stream.isPrivate)
                ) {
                  void broadcastStreamEventForRecord(stream, 'stream:updated');
                }
              }
              let roomPeers = p2pRelayRooms.get(ticket.channelId);
              if (!roomPeers) {
                roomPeers = new Map<string, WebSocket>();
                p2pRelayRooms.set(ticket.channelId, roomPeers);
              }
              roomPeers.set(ticket.peerId, ws);
              ws.send(
                JSON.stringify({
                  type: 'p2p:joined',
                  roomName: ticket.roomName,
                  channelId: ticket.channelId,
                  peerId: ticket.peerId,
                }),
              );
            } else if (msg.type === 'p2p:signal' && activeP2pTicket && msg.envelope) {
              const stream = activeStreams.get(activeP2pTicket.roomName);
              if (!stream) {
                detachP2pRelayPeer(false);
                ws.close(4004, 'Stream ended');
                return;
              }
              if (activeP2pTicket.role === 'viewer') {
                const access = await verifyP2pTicketAccess(
                  activeP2pTicket,
                  stream,
                  false,
                );
                if (!access.allowed) {
                  if (activeP2pTicket.userId) {
                    await revokeViewerFromStream(
                      stream,
                      activeP2pTicket.peerId,
                      activeP2pTicket.userId,
                      access.reason,
                      activeP2pTicket.principalType === 'guest' ? 'guest' : 'user',
                    );
                  } else {
                    ws.close(4003, 'Access revoked');
                  }
                  activeP2pTicket = null;
                  return;
                }
              }

              const env = msg.envelope;
              const kind = env.kind;
              if (
                kind !== 'peer-hello' &&
                kind !== 'peer-bye' &&
                kind !== 'offer' &&
                kind !== 'answer' &&
                kind !== 'ice-candidate' &&
                kind !== 'room-ended'
              ) {
                return;
              }
              // Only the room host may broadcast room-ended
              if (kind === 'room-ended' && activeP2pTicket.role !== 'host') {
                return;
              }
              const roomPeers = p2pRelayRooms.get(activeP2pTicket.channelId);
              if (!roomPeers) return;

              // Enforce authenticated sender identity & strip signalingToken before forwarding
              const safeEnvelope: Record<string, unknown> = {
                kind,
                roomName: activeP2pTicket.roomName,
                channelId: activeP2pTicket.channelId,
                fromPeerId: activeP2pTicket.peerId,
                fromRole: activeP2pTicket.role,
                fromPublishing: Boolean(env.fromPublishing),
                sentAt: typeof env.sentAt === 'number' ? env.sentAt : Date.now(),
              };
              if (typeof env.msgId === 'string' && env.msgId.length > 0 && env.msgId.length <= 64) {
                safeEnvelope.msgId = env.msgId;
              }
              if (env.forceRestart === true) {
                safeEnvelope.forceRestart = true;
              }
              if (typeof env.toPeerId === 'string' && env.toPeerId) {
                safeEnvelope.toPeerId = env.toPeerId;
              }
              if (env.sdp && typeof env.sdp === 'object') {
                safeEnvelope.sdp = env.sdp;
              }
              if (env.candidate && typeof env.candidate === 'object') {
                safeEnvelope.candidate = env.candidate;
              }

              const serialized = JSON.stringify({
                type: 'p2p:signal',
                envelope: safeEnvelope,
              });

              const targetPeerId =
                typeof safeEnvelope.toPeerId === 'string'
                  ? safeEnvelope.toPeerId
                  : null;
              if (targetPeerId) {
                const targetWs = roomPeers.get(targetPeerId);
                if (
                  targetWs &&
                  targetWs !== ws &&
                  targetWs.readyState === WebSocket.OPEN
                ) {
                  targetWs.send(serialized);
                }
              } else {
                for (const [otherPeerId, otherWs] of roomPeers.entries()) {
                  if (
                    otherPeerId !== activeP2pTicket.peerId &&
                    otherWs.readyState === WebSocket.OPEN
                  ) {
                    otherWs.send(serialized);
                  }
                }
              }
            } else if (msg.type === 'p2p:leave') {
              detachP2pRelayPeer(true);
            }
          } catch {
            // ignore malformed ws message
          }
        });

        const pingTimer = setInterval(() => {
          if (!isAlive) {
            ws.terminate();
            return;
          }
          isAlive = false;
          if (ws.readyState === WebSocket.OPEN) {
            ws.ping();
          }
        }, 25_000);

        ws.on('close', () => {
          if (authGraceTimer) clearTimeout(authGraceTimer);
          clearInterval(pingTimer);
          // Do NOT broadcast `peer-bye` on unexpected signaling socket close: WebRTC UDP/TURN
          // media remains alive while the client reconnects `/api/ws` in ~750 ms.
          // Explicit departures still send `p2p:leave` -> `detachP2pRelayPeer(true)`.
          detachP2pRelayPeer(false);
          if (userId) {
            const set = wsClientsByUser.get(userId);
            if (set) {
              set.delete(ws);
              if (set.size === 0) wsClientsByUser.delete(userId);
            }
            const res = accountStore.unregisterSocketConnection(userId, connId);
            if (res && res.remainingSockets === 0) {
              broadcastPresenceChange(userId);
            }
          }
          for (const [cid, watchers] of pixWatchersByChargeId.entries()) {
            watchers.delete(ws);
            if (watchers.size === 0) {
              pixWatchersByChargeId.delete(cid);
            }
          }
        });
      });
    } catch {
      socket.destroy();
    }
  });

  const reconcileTimer = options.disableReconcileTimer
    ? null
    : setInterval(() => {
        void reconcileActiveStreams();
      }, RECONCILE_INTERVAL_MS);

  const notificationAutoCleanTimer = setInterval(() => {
    const affected = accountStore.pruneExpiredNotificationsAllUsers();
    for (const item of affected) {
      pushToUser(item.userId, {
        type: 'notifications:sync',
        unreadCount: item.unreadCount,
      });
    }
  }, 60_000);
  notificationAutoCleanTimer.unref?.();

  const parsedEnvPort = Number(process.env.PORT);
  const envPort =
    Number.isInteger(parsedEnvPort) && parsedEnvPort > 0
      ? parsedEnvPort
      : DEFAULT_PORT;
  const listenPort = options.port ?? envPort;

  await new Promise<void>((resolve, reject) => {
    const onListenError = (err: Error) => {
      reject(err);
    };
    httpServer.once('error', onListenError);
    httpServer.listen(listenPort, '0.0.0.0', () => {
      httpServer.off('error', onListenError);
      if (options.port === undefined) {
        console.log(`BLACK STREAM server running on http://0.0.0.0:${listenPort}`);
      }
      resolve();
    });
  });

  return {
    app,
    httpServer,
    activeStreams,
    close: async () => {
      if (reconcileTimer) clearInterval(reconcileTimer);
      clearInterval(notificationAutoCleanTimer);
      for (const ws of wss.clients) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
      wss.close();
      wsClientsByUser.clear();
      pixWatchersByChargeId.clear();
      p2pRelayRooms.clear();
      for (const client of sseClients) {
        try {
          client.res.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      activeStreams.clear();
      recentlyEndedRooms.clear();
      guestSessionManager.clear();
      inviteRateLimiter.clear();
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections?.();
      });
    },
  };
}

if (process.env.BLACK_STREAM_SKIP_LISTEN !== '1') {
  createAppServer().catch((err) => {
    console.error('Failed to start BLACK STREAM server:', err);
    process.exit(1);
  });
}
