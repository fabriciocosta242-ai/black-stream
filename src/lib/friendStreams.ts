import type { PublicStream } from '../shared/types';

/**
 * Determines whether a stream entry represents an active friends-mode live
 * broadcast eligible to display the "Ao vivo" indicator on a friend's card.
 *
 * Security note: `streams` already comes strictly authorized from `/api/streams`
 * and `/api/streams/events` (which only include confirmed, non-ended streams
 * that the current user is allowed to see). This helper also filters out
 * private-by-code rooms and invalid entries as defense in depth.
 */
export function isFriendStreamEligibleForBadge(stream: PublicStream): boolean {
  if (!stream || !stream.roomName || !stream.hostUserId) {
    return false;
  }
  if (stream.streamMode === 'guest-private') {
    return false;
  }
  if (stream.isPrivate) {
    return false;
  }
  return true;
}

/**
 * Builds a lookup map of `hostUserId -> PublicStream` for friends currently
 * broadcasting live. If a host somehow has multiple entries, keeps the most
 * recently started stream.
 */
export function mapActiveFriendStreamsByHost(
  streams: readonly PublicStream[],
): Map<string, PublicStream> {
  const byHost = new Map<string, PublicStream>();
  for (const stream of streams) {
    if (!isFriendStreamEligibleForBadge(stream)) continue;
    const hostId = stream.hostUserId!;
    const existing = byHost.get(hostId);
    if (!existing || stream.startedAt >= existing.startedAt) {
      byHost.set(hostId, stream);
    }
  }
  return byHost;
}

/**
 * Returns the active friends-mode live stream for a given friend user ID, or
 * `null` if the friend is not currently live.
 */
export function findActiveStreamForFriend(
  friendId: string,
  streams: readonly PublicStream[],
): PublicStream | null {
  if (!friendId) return null;
  let matched: PublicStream | null = null;
  for (const stream of streams) {
    if (!isFriendStreamEligibleForBadge(stream)) continue;
    if (stream.hostUserId !== friendId) continue;
    if (!matched || stream.startedAt >= matched.startedAt) {
      matched = stream;
    }
  }
  return matched;
}
