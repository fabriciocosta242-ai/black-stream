/**
 * Etapa 3 — Video Continuity, Grace Period & Non-Destructive Interruption Guard.
 *
 * Prevents recurring black screens and premature "procurando vídeo / aguardando transmissão"
 * overlays during brief network, ICE, codec, or quality transitions while guaranteeing that
 * genuinely ended broadcasts are NEVER masked behind a stale frozen frame.
 */

export type InterruptionCause =
  | 'track-unsubscribed'
  | 'track-muted'
  | 'stream-state-paused'
  | 'quality-or-codec-transition'
  | 'ice-disconnected'
  | 'ice-restart'
  | 'room-reconnecting'
  | 'p2p-peer-left'
  | 'host-temporarily-offline'
  | 'video-stall'
  | 'permanent-end';

export type InterruptionClassification =
  | 'temporary-interruption'
  | 'permanent-loss'
  | 'active-recovery';

export interface ActiveVideoInterruption {
  cause: InterruptionCause;
  detail: string | null;
  startedAt: number;
  graceWindowMs: number;
  recoveryAttempts: number;
}

export interface CompletedVideoInterruption {
  cause: InterruptionCause;
  detail: string | null;
  startedAt: number;
  endedAt: number;
  recoveryTimeMs: number;
  recoveryAttempts: number;
  classification: 'temporary-interruption' | 'permanent-loss';
  recoverySucceeded: boolean;
}

export interface VideoContinuityDisplayState {
  /** Keep the captured last valid frame visible over <video> during temporary interruption */
  keepFrozenFrameVisible: boolean;
  /** True only when blocking waiting/offline overlay should cover the player */
  showFullBlockingOverlay: boolean;
  /** Discreet non-blocking corner indicator shown during temporary recovery (>600 ms) */
  showDiscreetReconnectingBadge: boolean;
  /** Human-readable discreet status label when badge is active */
  badgeLabel: string | null;
  /** True while inside the grace window for an active temporary interruption */
  inGraceWindow: boolean;
  /** Elapsed time in ms since active interruption began (or 0 if healthy) */
  interruptionElapsedMs: number;
}

export interface VideoContinuityTelemetrySummary {
  hasEverRenderedValidFrame: boolean;
  preservingLastFrame: boolean;
  activeInterruption: {
    cause: InterruptionCause;
    detail: string | null;
    startedAt: number;
    elapsedMs: number;
    recoveryAttempts: number;
    classification: InterruptionClassification;
  } | null;
  lastCompletedInterruption: CompletedVideoInterruption | null;
  totalTemporaryInterruptionsRecovered: number;
  totalPermanentLosses: number;
}

export const DEFAULT_GRACE_WINDOWS_MS: Record<InterruptionCause, number> = {
  'track-muted': 3_500,
  'stream-state-paused': 3_500,
  'track-unsubscribed': 6_000,
  'quality-or-codec-transition': 6_000,
  'video-stall': 5_000,
  'ice-disconnected': 10_000,
  'ice-restart': 10_000,
  'room-reconnecting': 10_000,
  'p2p-peer-left': 12_000,
  'host-temporarily-offline': 12_000,
  'permanent-end': 0,
};

/** Hard upper bound so a frozen frame can NEVER remain stuck forever if signaling stalls */
export const MAX_FROZEN_FRAME_HOLD_MS = 20_000;

/** Micro-glitches shorter than this stay completely invisible (no flicker badge) */
export const DISCREET_BADGE_DELAY_MS = 650;

/**
 * Exponential backoff for full P2P session reconnects (when in-place ICE restart was exhausted).
 * Prevents rapid reconnect storms that tear down media repeatedly.
 */
export function computeP2pReconnectBackoffMs(attempt: number): number {
  const safe = Math.max(1, Math.floor(attempt));
  const schedule = [2_500, 5_000, 9_000, 14_000];
  return schedule[Math.min(safe - 1, schedule.length - 1)] ?? 14_000;
}

export class VideoContinuityGuard {
  private hasEverRenderedValidFrame = false;
  private lastValidFrameAt: number | null = null;
  private permanentlyEnded = false;
  private activeInterruption: ActiveVideoInterruption | null = null;
  private lastCompletedInterruption: CompletedVideoInterruption | null = null;
  private totalTemporaryInterruptionsRecovered = 0;
  private totalPermanentLosses = 0;

  resetForNewSession(): void {
    this.hasEverRenderedValidFrame = false;
    this.lastValidFrameAt = null;
    this.permanentlyEnded = false;
    this.activeInterruption = null;
    this.lastCompletedInterruption = null;
  }

  hasRenderedValidFrame(): boolean {
    return this.hasEverRenderedValidFrame;
  }

  getActiveInterruption(): ActiveVideoInterruption | null {
    return this.activeInterruption ? { ...this.activeInterruption } : null;
  }

  getLastCompletedInterruption(): CompletedVideoInterruption | null {
    return this.lastCompletedInterruption
      ? { ...this.lastCompletedInterruption }
      : null;
  }

  /**
   * Call when the <video> element has decoded/rendered a valid non-black frame.
   * Resolves any active temporary interruption and records exact recovery duration.
   */
  markValidFrameRendered(now = Date.now()): CompletedVideoInterruption | null {
    this.hasEverRenderedValidFrame = true;
    this.lastValidFrameAt = now;
    this.permanentlyEnded = false;

    if (!this.activeInterruption) {
      return null;
    }

    const completed: CompletedVideoInterruption = {
      cause: this.activeInterruption.cause,
      detail: this.activeInterruption.detail,
      startedAt: this.activeInterruption.startedAt,
      endedAt: now,
      recoveryTimeMs: Math.max(0, now - this.activeInterruption.startedAt),
      recoveryAttempts: this.activeInterruption.recoveryAttempts,
      classification: 'temporary-interruption',
      recoverySucceeded: true,
    };
    this.activeInterruption = null;
    this.lastCompletedInterruption = completed;
    this.totalTemporaryInterruptionsRecovered += 1;
    return completed;
  }

  /**
   * Begins (or escalates) a temporary interruption while keeping the original `startedAt`
   * so recovery duration reflects the true user-perceived interruption window.
   */
  beginInterruption(params: {
    cause: InterruptionCause;
    detail?: string | null;
    graceWindowMs?: number;
    now?: number;
  }): ActiveVideoInterruption {
    const now = params.now ?? Date.now();
    const graceWindowMs =
      params.graceWindowMs ?? DEFAULT_GRACE_WINDOWS_MS[params.cause] ?? 6_000;

    if (params.cause === 'permanent-end') {
      this.markStreamPermanentlyEnded(params.detail ?? 'stream-ended', now);
      return {
        cause: 'permanent-end',
        detail: params.detail ?? null,
        startedAt: now,
        graceWindowMs: 0,
        recoveryAttempts: 0,
      };
    }

    if (this.activeInterruption) {
      this.activeInterruption = {
        ...this.activeInterruption,
        // Preserve the stronger grace window if escalating (e.g., muted -> unsubscribed -> reconnecting)
        graceWindowMs: Math.max(this.activeInterruption.graceWindowMs, graceWindowMs),
        cause:
          this.activeInterruption.cause === 'track-muted' &&
          params.cause !== 'track-muted'
            ? params.cause
            : this.activeInterruption.cause,
        detail: params.detail ?? this.activeInterruption.detail,
      };
      return { ...this.activeInterruption };
    }

    this.activeInterruption = {
      cause: params.cause,
      detail: params.detail ?? null,
      startedAt: now,
      graceWindowMs,
      recoveryAttempts: 0,
    };
    return { ...this.activeInterruption };
  }

  recordRecoveryAttempt(): number {
    if (!this.activeInterruption) {
      return 0;
    }
    this.activeInterruption.recoveryAttempts += 1;
    return this.activeInterruption.recoveryAttempts;
  }

  /**
   * Marks the broadcast as genuinely ended / access revoked / unrecoverable.
   * Immediately disables frozen-frame holding so we NEVER hide a real ended stream.
   */
  markStreamPermanentlyEnded(
    detail: string | null = null,
    now = Date.now(),
  ): CompletedVideoInterruption {
    this.permanentlyEnded = true;
    const prev = this.activeInterruption;
    const completed: CompletedVideoInterruption = {
      cause: prev?.cause ?? 'permanent-end',
      detail: detail ?? prev?.detail ?? 'stream-ended',
      startedAt: prev?.startedAt ?? now,
      endedAt: now,
      recoveryTimeMs: prev ? Math.max(0, now - prev.startedAt) : 0,
      recoveryAttempts: prev?.recoveryAttempts ?? 0,
      classification: 'permanent-loss',
      recoverySucceeded: false,
    };
    this.activeInterruption = null;
    this.lastCompletedInterruption = completed;
    this.totalPermanentLosses += 1;
    return completed;
  }

  /**
   * Computes exact UI display behavior:
   * - Preserves last valid frame seamlessly during temporary interruptions within tolerance.
   * - Suppresses blocking black overlays ("Aguardando vídeo...") while preserving frame.
   * - Shows a discreet non-intrusive badge after 650 ms so brief glitches don't flicker.
   * - Releases frozen frame immediately on genuine stream termination or after hard cap.
   */
  evaluateDisplayState(params: {
    hasLiveVideoTrack: boolean;
    videoRenderingHealthy: boolean;
    isSourcePaused: boolean;
    hostTemporarilyOffline: boolean;
    isReconnecting: boolean;
    isPermanentlyEnded: boolean;
    now?: number;
  }): VideoContinuityDisplayState {
    const now = params.now ?? Date.now();
    const {
      hasLiveVideoTrack,
      videoRenderingHealthy,
      isSourcePaused,
      hostTemporarilyOffline,
      isReconnecting,
      isPermanentlyEnded,
    } = params;

    if (isPermanentlyEnded || this.permanentlyEnded) {
      return {
        keepFrozenFrameVisible: false,
        showFullBlockingOverlay: true,
        showDiscreetReconnectingBadge: false,
        badgeLabel: null,
        inGraceWindow: false,
        interruptionElapsedMs: 0,
      };
    }

    if (
      hasLiveVideoTrack &&
      videoRenderingHealthy &&
      !isSourcePaused &&
      !hostTemporarilyOffline &&
      !isReconnecting &&
      !this.activeInterruption
    ) {
      return {
        keepFrozenFrameVisible: false,
        showFullBlockingOverlay: false,
        showDiscreetReconnectingBadge: false,
        badgeLabel: null,
        inGraceWindow: false,
        interruptionElapsedMs: 0,
      };
    }

    // Before the very first valid frame has ever rendered, show normal connecting state (no frozen frame exists)
    if (!this.hasEverRenderedValidFrame) {
      return {
        keepFrozenFrameVisible: false,
        showFullBlockingOverlay: !hasLiveVideoTrack || hostTemporarilyOffline,
        showDiscreetReconnectingBadge: false,
        badgeLabel: null,
        inGraceWindow: false,
        interruptionElapsedMs: this.activeInterruption
          ? Math.max(0, now - this.activeInterruption.startedAt)
          : 0,
      };
    }

    const interruption = this.activeInterruption;
    const elapsedMs = interruption
      ? Math.max(0, now - interruption.startedAt)
      : 0;
    const graceWindowMs = interruption?.graceWindowMs ?? 6_000;
    const withinGrace = elapsedMs <= graceWindowMs;
    const withinHardHoldCap = elapsedMs <= MAX_FROZEN_FRAME_HOLD_MS;

    const needsContinuityHold =
      !hasLiveVideoTrack ||
      !videoRenderingHealthy ||
      isSourcePaused ||
      hostTemporarilyOffline ||
      isReconnecting ||
      Boolean(interruption);

    const keepFrozenFrameVisible = needsContinuityHold && withinHardHoldCap;
    const showFullBlockingOverlay =
      !keepFrozenFrameVisible && (!hasLiveVideoTrack || hostTemporarilyOffline);
    const showDiscreetReconnectingBadge =
      keepFrozenFrameVisible &&
      (elapsedMs >= DISCREET_BADGE_DELAY_MS ||
        isReconnecting ||
        hostTemporarilyOffline);

    let badgeLabel: string | null = null;
    if (showDiscreetReconnectingBadge) {
      if (hostTemporarilyOffline || interruption?.cause === 'p2p-peer-left') {
        badgeLabel = 'Reconectando transmissor...';
      } else if (
        interruption?.cause === 'quality-or-codec-transition' ||
        interruption?.cause === 'track-unsubscribed'
      ) {
        badgeLabel = 'Ajustando transmissão...';
      } else if (
        interruption?.cause === 'ice-disconnected' ||
        interruption?.cause === 'ice-restart' ||
        isReconnecting
      ) {
        badgeLabel = 'Reconectando vídeo...';
      } else {
        badgeLabel = 'Restaurando vídeo...';
      }
    }

    return {
      keepFrozenFrameVisible,
      showFullBlockingOverlay,
      showDiscreetReconnectingBadge,
      badgeLabel,
      inGraceWindow: withinGrace,
      interruptionElapsedMs: elapsedMs,
    };
  }

  getTelemetrySummary(
    preservingLastFrame: boolean,
    now = Date.now(),
  ): VideoContinuityTelemetrySummary {
    return {
      hasEverRenderedValidFrame: this.hasEverRenderedValidFrame,
      preservingLastFrame,
      activeInterruption: this.activeInterruption
        ? {
            cause: this.activeInterruption.cause,
            detail: this.activeInterruption.detail,
            startedAt: this.activeInterruption.startedAt,
            elapsedMs: Math.max(0, now - this.activeInterruption.startedAt),
            recoveryAttempts: this.activeInterruption.recoveryAttempts,
            classification: 'active-recovery',
          }
        : null,
      lastCompletedInterruption: this.lastCompletedInterruption
        ? { ...this.lastCompletedInterruption }
        : null,
      totalTemporaryInterruptionsRecovered:
        this.totalTemporaryInterruptionsRecovered,
      totalPermanentLosses: this.totalPermanentLosses,
    };
  }
}
