import type { LiveEncoderDiagnostics } from './hardwareAcceleration';
import type {
  LiveAudioDiagnostics,
  ViewerAudioTelemetry,
} from './audioOptimization';
import type { PerformanceProtectionState } from './streamOptimization';
import type {
  ViewerDecodeCapabilitiesReport,
  ViewerInternalTelemetry,
} from './viewerOptimization';
import type {
  AdaptiveEncoderObservability,
  BlackBoostTelemetry,
  OriginEncoderTelemetry,
  StreamFps,
  StreamQuality,
  VideoRecoveryEvent,
} from '../shared/types';
import {
  publishBroadcasterUniversalSnapshot,
  publishViewerUniversalSnapshot,
  type BlackEngineBroadcasterSnapshot,
  type BlackEngineViewerSnapshot,
} from './blackEngine/performanceMonitor';

export const BROADCASTER_DIAGNOSTIC_HISTORY_CAPACITY = 150;

export interface BroadcasterPerformanceProtectionHistoryEvent {
  ativa: boolean;
  degrau: number;
  resolucaoEnviada: string;
  camadasExtrasDesligadas: boolean;
  evento: string;
  motivo: string;
}

export interface BroadcasterDiagnosticHistorySample {
  horario: string;
  mediaSourceFps: number | null;
  encodeFps: number | null;
  sentFps: number | null;
  bitrateBps: number | null;
  encodeTimeMs: number | null;
  qualityLimitationReason: string | null;
  packetLossRate: number | null;
  rttMs: number | null;
  jitterMs: number | null;
  availableOutgoingBitrate: number | null;
  protecaoDesempenho?: BroadcasterPerformanceProtectionHistoryEvent;
}

export function createBroadcasterDiagnosticSample(
  diagnostics: LiveEncoderDiagnostics,
  now = Date.now(),
  protecaoDesempenho?: BroadcasterPerformanceProtectionHistoryEvent,
): BroadcasterDiagnosticHistorySample {
  const sample: BroadcasterDiagnosticHistorySample = {
    horario: new Date(now).toISOString(),
    mediaSourceFps: diagnostics.mediaSourceFps,
    encodeFps: diagnostics.encodeFps,
    sentFps: diagnostics.sentFps,
    bitrateBps: diagnostics.bitrateBps,
    encodeTimeMs: diagnostics.encodeTimeMs,
    qualityLimitationReason:
      diagnostics.qualityLimitationReason ??
      (diagnostics.txWidth !== null || diagnostics.framesEncoded !== null
        ? 'none'
        : null),
    packetLossRate: diagnostics.packetLossRate,
    rttMs: diagnostics.rttMs,
    jitterMs: diagnostics.jitterMs,
    availableOutgoingBitrate: diagnostics.availableOutgoingBitrate,
  };
  if (protecaoDesempenho) {
    sample.protecaoDesempenho = protecaoDesempenho;
  }
  return sample;
}

export class BroadcasterDiagnosticHistoryBuffer {
  private readonly buffer: Array<BroadcasterDiagnosticHistorySample | undefined>;
  private head = 0;
  private count = 0;

  constructor(
    private readonly capacity = BROADCASTER_DIAGNOSTIC_HISTORY_CAPACITY,
  ) {
    const safeCapacity = Math.max(1, Math.floor(capacity));
    this.capacity = safeCapacity;
    this.buffer = new Array<BroadcasterDiagnosticHistorySample | undefined>(
      safeCapacity,
    );
  }

  get length(): number {
    return this.count;
  }

  push(sample: BroadcasterDiagnosticHistorySample): void {
    if (this.count < this.capacity) {
      const writeIdx = (this.head + this.count) % this.capacity;
      this.buffer[writeIdx] = sample;
      this.count += 1;
      return;
    }
    this.buffer[this.head] = sample;
    this.head = (this.head + 1) % this.capacity;
  }

  toArray(): BroadcasterDiagnosticHistorySample[] {
    if (this.count === 0) return [];
    const result: BroadcasterDiagnosticHistorySample[] = new Array(
      this.count,
    );
    for (let i = 0; i < this.count; i += 1) {
      const idx = (this.head + i) % this.capacity;
      result[i] = this.buffer[idx] as BroadcasterDiagnosticHistorySample;
    }
    return result;
  }

  clear(): void {
    this.buffer.fill(undefined);
    this.head = 0;
    this.count = 0;
  }
}

export interface BroadcasterDiagnosticSnapshot {
  updatedAt: number;
  roomName: string | null;
  targetQuality: StreamQuality;
  targetFps: StreamFps;
  diagnostics: LiveEncoderDiagnostics;
  history: BroadcasterDiagnosticHistorySample[];
  audioDiagnostics?: LiveAudioDiagnostics | null;
  adaptiveEncoder?: AdaptiveEncoderObservability | null;
  originDiagnostics?: OriginEncoderTelemetry | null;
  performanceProtection?: PerformanceProtectionState | null;
  blackBoost?: BlackBoostTelemetry | null;
  blackEngine?: BlackEngineBroadcasterSnapshot | null;
}

export interface ViewerDiagnosticSnapshot {
  updatedAt: number;
  roomName: string;
  selectedQuality: 'auto' | StreamQuality;
  selectedFps: 'auto' | StreamFps;
  decodeCapabilities: ViewerDecodeCapabilitiesReport | null;
  telemetry: ViewerInternalTelemetry;
  audioTelemetry?: ViewerAudioTelemetry | null;
  videoRecoveryEvents?: VideoRecoveryEvent[];
  blackEngine?: BlackEngineViewerSnapshot | null;
}

export type RouteTransportType = 'livekit' | 'p2p' | 'turn' | 'none';

export interface RouteTransitionEvent {
  id: string;
  timestamp: number;
  isoTime: string;
  role: 'broadcaster' | 'viewer';
  roomName: string | null;
  peerId: string | null;
  fromTransport: RouteTransportType | null;
  toTransport: RouteTransportType;
  fromCandidateType: string | null;
  toCandidateType: string | null;
  iceState: string | null;
  usingRelayFallback: boolean;
  reason: string;
}

export type StreamLifecycleCategory =
  | 'interruption'
  | 'black-screen'
  | 'reconnect'
  | 'recovery'
  | 'codec-switch'
  | 'quality-change'
  | 'track-lifecycle';

export type StreamLifecycleClassification =
  | 'temporary-interruption'
  | 'permanent-loss'
  | 'active-recovery'
  | 'normal-transition';

export interface StreamLifecycleEvent {
  id: string;
  timestamp: number;
  isoTime: string;
  role: 'broadcaster' | 'viewer';
  roomName: string | null;
  transport: 'livekit' | 'p2p' | null;
  category: StreamLifecycleCategory;
  event: string;
  reason: string;
  detail: string | null;
  resolvedAt: number | null;
  durationMs: number | null;
  startedAt?: number | null;
  recoveryAttempts?: number | null;
  classification?: StreamLifecycleClassification | null;
  recoverySucceeded?: boolean | null;
}

export interface WindowEnumerationAttempt {
  timestamp: number;
  isoTime: string;
  mode: 'electron' | 'browser';
  trigger: 'open' | 'poll' | 'manual' | 'focus' | 'capture';
  phase?: 'metadata' | 'thumbnails' | 'combined';
  durationMs: number | null;
  timedOut: boolean;
  totalSources: number | null;
  windowCount: number | null;
  screenCount: number | null;
  windowsWithoutThumbnail: number | null;
  windowsWithoutIcon: number | null;
  thumbnailFailedCount?: number | null;
  error: string | null;
}

export type WindowSelectionMatchKind =
  | 'exact-id'
  | 'hwnd-prefix'
  | 'title-match'
  | 'process-match'
  | 'fallback-screen'
  | 'browser-picker'
  | 'unmatched';

export interface WindowSelectionResolutionEvent {
  timestamp: number;
  isoTime: string;
  mode: 'electron' | 'browser';
  requestedSourceId: string | null;
  requestedKind: 'window' | 'screen' | 'browser' | 'unknown';
  requestedName: string | null;
  processHint?: string | null;
  matchedSourceId: string | null;
  matchedKind: 'window' | 'screen' | 'browser' | 'unknown' | null;
  matchedBy: WindowSelectionMatchKind;
  matchAttempts?: number | null;
  durationMs?: number | null;
  fallbackToScreenOccurred: boolean;
  error: string | null;
}

export interface WindowEnumerationTelemetry {
  updatedAt: number | null;
  lastAttempt: WindowEnumerationAttempt | null;
  attempts: WindowEnumerationAttempt[];
  selectionEvents: WindowSelectionResolutionEvent[];
  totals: {
    attemptsCount: number;
    failuresCount: number;
    timeoutsCount: number;
    thumbnailFailuresCount: number;
    thumbnailTimeoutsCount: number;
    identificationIssuesCount: number;
    silentScreenFallbackCount: number;
  };
}

export interface BlackStreamDiagnosticsStore {
  broadcaster: BroadcasterDiagnosticSnapshot | null;
  viewer: ViewerDiagnosticSnapshot | null;
  routeTransitions: RouteTransitionEvent[];
  lifecycleEvents: StreamLifecycleEvent[];
  windowEnumeration: WindowEnumerationTelemetry;
}

export const ROUTE_TRANSITION_HISTORY_CAPACITY = 100;
export const STREAM_LIFECYCLE_HISTORY_CAPACITY = 150;
export const WINDOW_ENUMERATION_HISTORY_CAPACITY = 60;

function createEmptyWindowEnumerationTelemetry(): WindowEnumerationTelemetry {
  return {
    updatedAt: null,
    lastAttempt: null,
    attempts: [],
    selectionEvents: [],
    totals: {
      attemptsCount: 0,
      failuresCount: 0,
      timeoutsCount: 0,
      thumbnailFailuresCount: 0,
      thumbnailTimeoutsCount: 0,
      identificationIssuesCount: 0,
      silentScreenFallbackCount: 0,
    },
  };
}

let eventSeq = 0;
function nextEventId(prefix: string, now: number): string {
  eventSeq += 1;
  return `${prefix}-${now}-${eventSeq}`;
}

const diagnosticsStore: BlackStreamDiagnosticsStore = {
  broadcaster: null,
  viewer: null,
  routeTransitions: [],
  lifecycleEvents: [],
  windowEnumeration: createEmptyWindowEnumerationTelemetry(),
};

function syncWindowDiagnostics(): void {
  if (typeof window === 'undefined') return;
  (
    window as unknown as {
      __BLACK_STREAM_DIAGNOSTICS__?: BlackStreamDiagnosticsStore;
    }
  ).__BLACK_STREAM_DIAGNOSTICS__ = {
    broadcaster: diagnosticsStore.broadcaster,
    viewer: diagnosticsStore.viewer,
    routeTransitions: [...diagnosticsStore.routeTransitions],
    lifecycleEvents: [...diagnosticsStore.lifecycleEvents],
    windowEnumeration: {
      updatedAt: diagnosticsStore.windowEnumeration.updatedAt,
      lastAttempt: diagnosticsStore.windowEnumeration.lastAttempt
        ? { ...diagnosticsStore.windowEnumeration.lastAttempt }
        : null,
      attempts: diagnosticsStore.windowEnumeration.attempts.map((a) => ({ ...a })),
      selectionEvents: diagnosticsStore.windowEnumeration.selectionEvents.map((e) => ({ ...e })),
      totals: { ...diagnosticsStore.windowEnumeration.totals },
    },
  };
}

export function recordRouteTransition(params: {
  role: 'broadcaster' | 'viewer';
  roomName?: string | null;
  peerId?: string | null;
  fromTransport?: RouteTransportType | null;
  toTransport: RouteTransportType;
  fromCandidateType?: string | null;
  toCandidateType?: string | null;
  iceState?: string | null;
  usingRelayFallback?: boolean;
  reason: string;
  timestamp?: number;
}): RouteTransitionEvent {
  const now = params.timestamp ?? Date.now();
  const entry: RouteTransitionEvent = {
    id: nextEventId('route', now),
    timestamp: now,
    isoTime: new Date(now).toISOString(),
    role: params.role,
    roomName: params.roomName ?? null,
    peerId: params.peerId ?? null,
    fromTransport: params.fromTransport ?? null,
    toTransport: params.toTransport,
    fromCandidateType: params.fromCandidateType ?? null,
    toCandidateType: params.toCandidateType ?? null,
    iceState: params.iceState ?? null,
    usingRelayFallback: Boolean(params.usingRelayFallback),
    reason: params.reason,
  };
  diagnosticsStore.routeTransitions.push(entry);
  if (diagnosticsStore.routeTransitions.length > ROUTE_TRANSITION_HISTORY_CAPACITY) {
    diagnosticsStore.routeTransitions.splice(
      0,
      diagnosticsStore.routeTransitions.length - ROUTE_TRANSITION_HISTORY_CAPACITY,
    );
  }
  syncWindowDiagnostics();
  return entry;
}

export function recordStreamLifecycleEvent(params: {
  role: 'broadcaster' | 'viewer';
  roomName?: string | null;
  transport?: 'livekit' | 'p2p' | null;
  category: StreamLifecycleCategory;
  event: string;
  reason: string;
  detail?: string | null;
  timestamp?: number;
  startedAt?: number | null;
  resolvedAt?: number | null;
  durationMs?: number | null;
  recoveryAttempts?: number | null;
  classification?: StreamLifecycleClassification | null;
  recoverySucceeded?: boolean | null;
}): StreamLifecycleEvent {
  const now = params.timestamp ?? Date.now();
  const startedAt = params.startedAt ?? now;
  const resolvedAt = params.resolvedAt ?? null;
  const durationMs =
    params.durationMs !== undefined
      ? params.durationMs
      : resolvedAt !== null
        ? Math.max(0, resolvedAt - startedAt)
        : null;
  const entry: StreamLifecycleEvent = {
    id: nextEventId('life', now),
    timestamp: now,
    isoTime: new Date(now).toISOString(),
    role: params.role,
    roomName: params.roomName ?? null,
    transport: params.transport ?? null,
    category: params.category,
    event: params.event,
    reason: params.reason,
    detail: params.detail ?? null,
    resolvedAt,
    durationMs,
    ...(params.startedAt !== undefined ? { startedAt: params.startedAt } : {}),
    ...(params.recoveryAttempts !== undefined
      ? { recoveryAttempts: params.recoveryAttempts }
      : {}),
    ...(params.classification !== undefined
      ? { classification: params.classification }
      : {}),
    ...(params.recoverySucceeded !== undefined
      ? { recoverySucceeded: params.recoverySucceeded }
      : {}),
  };
  diagnosticsStore.lifecycleEvents.push(entry);
  if (diagnosticsStore.lifecycleEvents.length > STREAM_LIFECYCLE_HISTORY_CAPACITY) {
    diagnosticsStore.lifecycleEvents.splice(
      0,
      diagnosticsStore.lifecycleEvents.length - STREAM_LIFECYCLE_HISTORY_CAPACITY,
    );
  }
  syncWindowDiagnostics();
  return entry;
}

export function resolveStreamLifecycleEvents(params: {
  role: 'broadcaster' | 'viewer';
  roomName?: string | null;
  categories?: StreamLifecycleCategory[];
  resolvedAt?: number;
  recoveryAttempts?: number | null;
  classification?: StreamLifecycleClassification | null;
  recoverySucceeded?: boolean | null;
}): number {
  const resolvedAt = params.resolvedAt ?? Date.now();
  const allowedCategories = params.categories ? new Set(params.categories) : null;
  let resolvedCount = 0;
  for (const item of diagnosticsStore.lifecycleEvents) {
    if (item.role !== params.role) continue;
    if (params.roomName && item.roomName && item.roomName !== params.roomName) continue;
    if (allowedCategories && !allowedCategories.has(item.category)) continue;
    if (item.resolvedAt === null) {
      const originTs = item.startedAt ?? item.timestamp;
      item.resolvedAt = resolvedAt;
      item.durationMs = Math.max(0, resolvedAt - originTs);
      if (params.recoveryAttempts !== undefined) {
        item.recoveryAttempts = params.recoveryAttempts;
      }
      if (params.classification !== undefined) {
        item.classification = params.classification;
      } else if (item.classification === undefined) {
        item.classification = 'temporary-interruption';
      }
      if (params.recoverySucceeded !== undefined) {
        item.recoverySucceeded = params.recoverySucceeded;
      } else if (item.recoverySucceeded === undefined) {
        item.recoverySucceeded = true;
      }
      resolvedCount += 1;
    }
  }
  if (resolvedCount > 0) {
    syncWindowDiagnostics();
  }
  return resolvedCount;
}

export function recordWindowEnumerationAttempt(params: {
  mode: 'electron' | 'browser';
  trigger: WindowEnumerationAttempt['trigger'];
  phase?: 'metadata' | 'thumbnails' | 'combined';
  durationMs?: number | null;
  timedOut?: boolean;
  totalSources?: number | null;
  windowCount?: number | null;
  screenCount?: number | null;
  windowsWithoutThumbnail?: number | null;
  windowsWithoutIcon?: number | null;
  thumbnailFailedCount?: number | null;
  error?: string | null;
  timestamp?: number;
}): WindowEnumerationAttempt {
  const now = params.timestamp ?? Date.now();
  const attempt: WindowEnumerationAttempt = {
    timestamp: now,
    isoTime: new Date(now).toISOString(),
    mode: params.mode,
    trigger: params.trigger,
    phase: params.phase ?? 'combined',
    durationMs:
      typeof params.durationMs === 'number' && Number.isFinite(params.durationMs)
        ? Math.max(0, Math.round(params.durationMs))
        : null,
    timedOut: Boolean(params.timedOut),
    totalSources:
      typeof params.totalSources === 'number' && Number.isFinite(params.totalSources)
        ? params.totalSources
        : null,
    windowCount:
      typeof params.windowCount === 'number' && Number.isFinite(params.windowCount)
        ? params.windowCount
        : null,
    screenCount:
      typeof params.screenCount === 'number' && Number.isFinite(params.screenCount)
        ? params.screenCount
        : null,
    windowsWithoutThumbnail:
      typeof params.windowsWithoutThumbnail === 'number' &&
      Number.isFinite(params.windowsWithoutThumbnail)
        ? params.windowsWithoutThumbnail
        : null,
    windowsWithoutIcon:
      typeof params.windowsWithoutIcon === 'number' &&
      Number.isFinite(params.windowsWithoutIcon)
        ? params.windowsWithoutIcon
        : null,
    thumbnailFailedCount:
      typeof params.thumbnailFailedCount === 'number' &&
      Number.isFinite(params.thumbnailFailedCount)
        ? params.thumbnailFailedCount
        : null,
    error: params.error ?? null,
  };

  const store = diagnosticsStore.windowEnumeration;
  store.updatedAt = now;
  store.lastAttempt = attempt;
  store.attempts.push(attempt);
  if (store.attempts.length > WINDOW_ENUMERATION_HISTORY_CAPACITY) {
    store.attempts.splice(0, store.attempts.length - WINDOW_ENUMERATION_HISTORY_CAPACITY);
  }
  store.totals.attemptsCount += 1;
  if (attempt.error) store.totals.failuresCount += 1;
  if (attempt.timedOut) store.totals.timeoutsCount += 1;
  if (attempt.phase === 'thumbnails') {
    if (attempt.timedOut) store.totals.thumbnailTimeoutsCount += 1;
    if (attempt.error || (attempt.thumbnailFailedCount ?? 0) > 0) {
      store.totals.thumbnailFailuresCount += Math.max(
        1,
        attempt.thumbnailFailedCount ?? 0,
      );
    }
  } else if ((attempt.thumbnailFailedCount ?? 0) > 0) {
    store.totals.thumbnailFailuresCount += attempt.thumbnailFailedCount ?? 0;
  }

  syncWindowDiagnostics();
  return attempt;
}

export function recordWindowSelectionResolution(params: {
  mode: 'electron' | 'browser';
  requestedSourceId?: string | null;
  requestedKind: 'window' | 'screen' | 'browser' | 'unknown';
  requestedName?: string | null;
  processHint?: string | null;
  matchedSourceId?: string | null;
  matchedKind?: 'window' | 'screen' | 'browser' | 'unknown' | null;
  matchedBy: WindowSelectionMatchKind;
  matchAttempts?: number | null;
  durationMs?: number | null;
  fallbackToScreenOccurred?: boolean;
  error?: string | null;
  timestamp?: number;
}): WindowSelectionResolutionEvent {
  const now = params.timestamp ?? Date.now();
  const fallbackToScreenOccurred = Boolean(params.fallbackToScreenOccurred);
  const entry: WindowSelectionResolutionEvent = {
    timestamp: now,
    isoTime: new Date(now).toISOString(),
    mode: params.mode,
    requestedSourceId: params.requestedSourceId ?? null,
    requestedKind: params.requestedKind,
    requestedName: params.requestedName ?? null,
    processHint: params.processHint ?? null,
    matchedSourceId: params.matchedSourceId ?? null,
    matchedKind: params.matchedKind ?? null,
    matchedBy: params.matchedBy,
    matchAttempts:
      typeof params.matchAttempts === 'number' && Number.isFinite(params.matchAttempts)
        ? params.matchAttempts
        : null,
    durationMs:
      typeof params.durationMs === 'number' && Number.isFinite(params.durationMs)
        ? Math.max(0, Math.round(params.durationMs))
        : null,
    fallbackToScreenOccurred,
    error: params.error ?? null,
  };

  const store = diagnosticsStore.windowEnumeration;
  store.updatedAt = now;
  store.selectionEvents.push(entry);
  if (store.selectionEvents.length > WINDOW_ENUMERATION_HISTORY_CAPACITY) {
    store.selectionEvents.splice(
      0,
      store.selectionEvents.length - WINDOW_ENUMERATION_HISTORY_CAPACITY,
    );
  }
  if (
    entry.matchedBy === 'unmatched' ||
    entry.matchedBy === 'fallback-screen' ||
    Boolean(entry.error)
  ) {
    store.totals.identificationIssuesCount += 1;
  }
  if (fallbackToScreenOccurred) {
    store.totals.silentScreenFallbackCount += 1;
  }

  syncWindowDiagnostics();
  return entry;
}

export function clearDiagnosticsEventHistory(): void {
  diagnosticsStore.routeTransitions = [];
  diagnosticsStore.lifecycleEvents = [];
  diagnosticsStore.windowEnumeration = createEmptyWindowEnumerationTelemetry();
  syncWindowDiagnostics();
}

export function updateBroadcasterDiagnostics(
  snapshot: BroadcasterDiagnosticSnapshot | null,
): void {
  diagnosticsStore.broadcaster = snapshot;
  if (snapshot?.blackEngine !== undefined) {
    publishBroadcasterUniversalSnapshot(snapshot.blackEngine ?? null);
  } else if (snapshot === null) {
    publishBroadcasterUniversalSnapshot(null);
  }
  syncWindowDiagnostics();
}

export function updateViewerDiagnostics(
  snapshot: ViewerDiagnosticSnapshot | null,
): void {
  diagnosticsStore.viewer = snapshot;
  if (snapshot?.blackEngine !== undefined) {
    publishViewerUniversalSnapshot(snapshot.blackEngine ?? null);
  } else if (snapshot === null) {
    publishViewerUniversalSnapshot(null);
  }
  syncWindowDiagnostics();
}

export function getBlackStreamDiagnostics(): BlackStreamDiagnosticsStore {
  return {
    broadcaster: diagnosticsStore.broadcaster,
    viewer: diagnosticsStore.viewer,
    routeTransitions: [...diagnosticsStore.routeTransitions],
    lifecycleEvents: [...diagnosticsStore.lifecycleEvents],
    windowEnumeration: {
      updatedAt: diagnosticsStore.windowEnumeration.updatedAt,
      lastAttempt: diagnosticsStore.windowEnumeration.lastAttempt
        ? { ...diagnosticsStore.windowEnumeration.lastAttempt }
        : null,
      attempts: diagnosticsStore.windowEnumeration.attempts.map((a) => ({ ...a })),
      selectionEvents: diagnosticsStore.windowEnumeration.selectionEvents.map((e) => ({ ...e })),
      totals: { ...diagnosticsStore.windowEnumeration.totals },
    },
  };
}

