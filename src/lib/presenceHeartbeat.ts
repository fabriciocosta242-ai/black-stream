import type {
  FriendSummary,
  PresenceStatus,
  VisiblePresenceStatus,
} from '../shared/types';

/**
 * Maximum age (ms) of a user's `last_seen_at` confirmation before they are
 * considered offline. Must stay aligned with `ONLINE_WINDOW_MS` on the server.
 */
export const PRESENCE_EXPIRATION_MS = 10 * 60_000;

/**
 * Lightweight heartbeat interval (3.5 minutes) while the app is open.
 * Fits squarely inside the 3-4 minute budget and tolerates up to two
 * transient failures before presence expires at 10 minutes.
 */
export const PRESENCE_HEARTBEAT_INTERVAL_MS = 210_000;

/**
 * Minimum gap (45 seconds) between non-forced heartbeats (such as repeated
 * tab focus/visibility switches) to prevent excessive Supabase requests.
 */
export const PRESENCE_HEARTBEAT_MIN_GAP_MS = 45_000;

export type PresenceHeartbeatReason =
  | 'startup'
  | 'interval'
  | 'stream-confirmed'
  | 'resume'
  | 'reconnect'
  | 'manual';

export type PresenceActivityState = 'streaming' | 'active' | 'background';

export interface PresenceHeartbeatContext {
  reason: PresenceHeartbeatReason;
  activityState: PresenceActivityState;
  timestamp: number;
}

export interface PresenceLiveOverride {
  effectivePresence: VisiblePresenceStatus;
  isOnline: boolean;
  lastSeenAt?: number;
  presenceStatus?: PresenceStatus;
  showActivityStatus?: boolean;
}

/**
 * Parses an ISO string or epoch timestamp into a valid positive epoch ms value.
 * Returns `null` when missing or malformed so callers fail closed to offline.
 */
export function parsePresenceTimestampMs(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

/**
 * Fail-closed presence evaluation:
 * - Never marks a user online without a valid recent `lastSeenAtMs` confirmation.
 * - Respects `showActivityStatus === false` and `presenceStatus === 'invisible'`.
 * - Expires cleanly to `'offline'` once `nowMs - lastSeenAtMs > PRESENCE_EXPIRATION_MS`.
 */
export function resolveEffectivePresenceFromTimestamp(
  presenceStatus: PresenceStatus,
  showActivityStatus: boolean,
  lastSeenAtMs: number | null | undefined,
  nowMs: number = Date.now(),
): VisiblePresenceStatus {
  if (!showActivityStatus) return 'offline';
  if (presenceStatus === 'invisible') return 'offline';
  if (
    typeof lastSeenAtMs !== 'number' ||
    !Number.isFinite(lastSeenAtMs) ||
    lastSeenAtMs <= 0
  ) {
    return 'offline';
  }
  if (nowMs - lastSeenAtMs > PRESENCE_EXPIRATION_MS) {
    return 'offline';
  }
  if (presenceStatus === 'busy') return 'busy';
  if (presenceStatus === 'away') return 'away';
  return 'online';
}

export function isPresenceOnline(
  effectivePresence: VisiblePresenceStatus,
): boolean {
  return effectivePresence !== 'offline';
}

/**
 * Resolves a friend's currently displayed presence, combining their snapshot
 * record with any live realtime update and re-evaluating expiration locally so
 * friends who lose connectivity or close the app without logout transition to
 * `'offline'` once their last heartbeat expires.
 */
export function evaluateFriendPresence(
  friend: Pick<FriendSummary, 'presenceStatus' | 'isOnline' | 'lastSeenAt'>,
  liveOverride?: PresenceLiveOverride | null,
  nowMs: number = Date.now(),
): { effectivePresence: VisiblePresenceStatus; isOnline: boolean } {
  if (liveOverride) {
    if (liveOverride.effectivePresence === 'offline') {
      return { effectivePresence: 'offline', isOnline: false };
    }
    if (
      typeof liveOverride.lastSeenAt === 'number' &&
      Number.isFinite(liveOverride.lastSeenAt) &&
      liveOverride.lastSeenAt > 0 &&
      nowMs - liveOverride.lastSeenAt > PRESENCE_EXPIRATION_MS
    ) {
      return { effectivePresence: 'offline', isOnline: false };
    }
    return {
      effectivePresence: liveOverride.effectivePresence,
      isOnline: isPresenceOnline(liveOverride.effectivePresence),
    };
  }

  const basePresence = friend.presenceStatus;
  if (basePresence === 'offline') {
    return { effectivePresence: 'offline', isOnline: false };
  }
  if (
    typeof friend.lastSeenAt === 'number' &&
    Number.isFinite(friend.lastSeenAt) &&
    friend.lastSeenAt > 0 &&
    nowMs - friend.lastSeenAt > PRESENCE_EXPIRATION_MS
  ) {
    return { effectivePresence: 'offline', isOnline: false };
  }
  return {
    effectivePresence: basePresence,
    isOnline: isPresenceOnline(basePresence),
  };
}

export interface PresenceHeartbeatControllerOptions {
  sendBeat: (ctx: PresenceHeartbeatContext) => Promise<boolean>;
  canSend?: () => boolean;
  isNetworkOnline?: () => boolean;
  getActivityState?: () => PresenceActivityState;
  intervalMs?: number;
  minGapMs?: number;
  now?: () => number;
}

export interface PresenceHeartbeatController {
  start: () => void;
  stop: () => void;
  trigger: (
    reason: PresenceHeartbeatReason,
    options?: { force?: boolean },
  ) => Promise<boolean>;
  getStats: () => {
    running: boolean;
    lastSuccessAt: number | null;
    lastAttemptAt: number | null;
    consecutiveFailures: number;
    successCount: number;
  };
}

export function createPresenceHeartbeatController(
  options: PresenceHeartbeatControllerOptions,
): PresenceHeartbeatController {
  const intervalMs = options.intervalMs ?? PRESENCE_HEARTBEAT_INTERVAL_MS;
  const minGapMs = options.minGapMs ?? PRESENCE_HEARTBEAT_MIN_GAP_MS;
  const now = options.now ?? (() => Date.now());

  let running = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<boolean> | null = null;
  let lastSuccessAt: number | null = null;
  let lastAttemptAt: number | null = null;
  let consecutiveFailures = 0;
  let successCount = 0;

  async function trigger(
    reason: PresenceHeartbeatReason,
    triggerOpts?: { force?: boolean },
  ): Promise<boolean> {
    if (!running) return false;
    if (options.isNetworkOnline && !options.isNetworkOnline()) {
      return false;
    }
    if (options.canSend && !options.canSend()) {
      return false;
    }
    if (inFlight) {
      return inFlight;
    }

    const currentTs = now();
    const force =
      Boolean(triggerOpts?.force) ||
      reason === 'startup' ||
      reason === 'stream-confirmed' ||
      reason === 'reconnect';

    if (
      !force &&
      lastSuccessAt !== null &&
      currentTs - lastSuccessAt < minGapMs
    ) {
      return false;
    }

    const activityState: PresenceActivityState = options.getActivityState
      ? options.getActivityState()
      : 'active';

    lastAttemptAt = currentTs;
    const promise = (async () => {
      try {
        const ok = await options.sendBeat({
          reason,
          activityState,
          timestamp: currentTs,
        });
        if (ok) {
          lastSuccessAt = now();
          consecutiveFailures = 0;
          successCount += 1;
          return true;
        }
        consecutiveFailures += 1;
        return false;
      } catch {
        // Never mark the user offline on a single transient failure.
        consecutiveFailures += 1;
        return false;
      } finally {
        inFlight = null;
      }
    })();

    inFlight = promise;
    return promise;
  }

  function start() {
    if (running) return;
    running = true;
    void trigger('startup', { force: true });
    timer = setInterval(() => {
      void trigger('interval');
    }, intervalMs);
  }

  function stop() {
    running = false;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    inFlight = null;
  }

  function getStats() {
    return {
      running,
      lastSuccessAt,
      lastAttemptAt,
      consecutiveFailures,
      successCount,
    };
  }

  return { start, stop, trigger, getStats };
}

type HeartbeatListener = (
  reason: PresenceHeartbeatReason,
  options?: { force?: boolean },
) => void;

const activeHeartbeatListeners = new Set<HeartbeatListener>();

export function registerPresenceHeartbeatListener(
  listener: HeartbeatListener,
): () => void {
  activeHeartbeatListeners.add(listener);
  return () => {
    activeHeartbeatListeners.delete(listener);
  };
}

export function notifyPresenceHeartbeat(
  reason: PresenceHeartbeatReason,
  options?: { force?: boolean },
): void {
  for (const listener of Array.from(activeHeartbeatListeners)) {
    try {
      listener(reason, options);
    } catch {
      // ignore listener errors
    }
  }
}
