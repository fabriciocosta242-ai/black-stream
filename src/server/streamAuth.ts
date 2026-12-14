import type { AccountStore } from './accountStore.ts';
import { getSupabaseServiceClient, type RequestAuthContext } from './supabaseAdmin.ts';
import { getServerSupabaseConfig } from './supabaseVerifier.ts';

export type StreamFriendshipVerifierOverride = (
  userIdA: string,
  userIdB: string,
) => Promise<boolean> | boolean;

export type StreamFriendListVerifierOverride = (
  userId: string,
) => Promise<string[]> | string[];

let friendshipVerifierOverride: StreamFriendshipVerifierOverride | null = null;
let friendListVerifierOverride: StreamFriendListVerifierOverride | null = null;

/**
 * Test-only hook matching setSupabaseVerifierOverride / setOwnerVerifierOverride.
 * Never used in production paths unless explicitly set by automated tests.
 */
export function setStreamFriendshipVerifierOverride(
  pairFn: StreamFriendshipVerifierOverride | null,
  listFn?: StreamFriendListVerifierOverride | null,
): void {
  friendshipVerifierOverride = pairFn;
  friendListVerifierOverride = listFn ?? null;
  pairCache.clear();
}

const PAIR_CACHE_TTL_MS = 5_000;
const pairCache = new Map<string, { allowed: boolean; expiresAt: number }>();

function makePairKey(userIdA: string, userIdB: string): string {
  return userIdA < userIdB ? `${userIdA}::${userIdB}` : `${userIdB}::${userIdA}`;
}

export function invalidateFriendshipCacheForPair(
  userIdA: string,
  userIdB: string,
): void {
  if (!userIdA || !userIdB) return;
  pairCache.delete(makePairKey(userIdA, userIdB));
}

export function invalidateFriendshipCacheForUser(userId: string): void {
  if (!userId) return;
  for (const key of Array.from(pairCache.keys())) {
    if (key.startsWith(`${userId}::`) || key.endsWith(`::${userId}`)) {
      pairCache.delete(key);
    }
  }
}

function getSupabaseRestConfig(): { url: string; apiKey: string } | null {
  const { url, publishableKey } = getServerSupabaseConfig();
  if (!url || !publishableKey) return null;
  return { url, apiKey: publishableKey };
}

function isSafeUuidOrId(value: string): boolean {
  return /^[a-zA-Z0-9_-]{4,128}$/.test(value);
}

interface PairLookupResult {
  ok: boolean;
  allowed: boolean;
}

interface FriendListLookupResult {
  ok: boolean;
  friendIds: Set<string>;
}

async function querySupabaseFriendshipPairWithToken(
  cfg: { url: string; apiKey: string },
  low: string,
  high: string,
  token: string,
): Promise<PairLookupResult> {
  const endpoint =
    `${cfg.url}/rest/v1/friendships` +
    `?select=user_a,user_b` +
    `&user_a=eq.${encodeURIComponent(low)}` +
    `&user_b=eq.${encodeURIComponent(high)}` +
    `&limit=1`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      let res: Response;
      try {
        res = await fetch(endpoint, {
          method: 'GET',
          headers: {
            apikey: cfg.apiKey,
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      if (res.ok) {
        const rows = (await res.json()) as unknown;
        return { ok: true, allowed: Array.isArray(rows) && rows.length > 0 };
      }
      if ((res.status >= 500 || res.status === 429) && attempt === 0) {
        continue;
      }
      return { ok: false, allowed: false };
    } catch {
      if (attempt === 0) continue;
      return { ok: false, allowed: false };
    }
  }
  return { ok: false, allowed: false };
}

async function querySupabaseFriendshipPair(
  userIdA: string,
  userIdB: string,
  callerSupabaseToken?: string,
  fallbackSupabaseToken?: string,
): Promise<PairLookupResult> {
  if (!isSafeUuidOrId(userIdA) || !isSafeUuidOrId(userIdB)) {
    return { ok: true, allowed: false };
  }
  const [low, high] = userIdA < userIdB ? [userIdA, userIdB] : [userIdB, userIdA];

  // Primary path: service-role client (bypasses RLS, authoritative for server-side checks)
  const svc = getSupabaseServiceClient();
  if (svc) {
    try {
      const { data, error } = await svc
        .from('friendships')
        .select('user_a, user_b')
        .eq('user_a', low)
        .eq('user_b', high)
        .limit(1);
      if (error) {
        return { ok: false, allowed: false };
      }
      return { ok: true, allowed: Array.isArray(data) && data.length > 0 };
    } catch {
      return { ok: false, allowed: false };
    }
  }

  // Fallback path when privileged service client is absent:
  // Query PostgREST using the caller's (or active stream host's) already-verified Supabase Bearer JWT.
  // Existing RLS policy `friendships_select_participant` allows auth.uid() = user_a or user_b.
  const cfg = getSupabaseRestConfig();
  if (!cfg) {
    return { ok: false, allowed: false };
  }

  const candidateTokens: string[] = [];
  if (callerSupabaseToken && callerSupabaseToken.trim()) {
    candidateTokens.push(callerSupabaseToken.trim());
  }
  if (
    fallbackSupabaseToken &&
    fallbackSupabaseToken.trim() &&
    fallbackSupabaseToken.trim() !== callerSupabaseToken?.trim()
  ) {
    candidateTokens.push(fallbackSupabaseToken.trim());
  }

  for (const token of candidateTokens) {
    const res = await querySupabaseFriendshipPairWithToken(cfg, low, high, token);
    if (res.ok) {
      return res;
    }
  }

  return { ok: false, allowed: false };
}

async function querySupabaseFriendIds(
  userId: string,
  callerSupabaseToken?: string,
): Promise<FriendListLookupResult> {
  const result = new Set<string>();
  if (!isSafeUuidOrId(userId)) {
    return { ok: true, friendIds: result };
  }

  const svc = getSupabaseServiceClient();
  if (svc) {
    try {
      const { data, error } = await svc
        .from('friendships')
        .select('user_a, user_b')
        .or(`user_a.eq.${userId},user_b.eq.${userId}`);
      if (error || !Array.isArray(data)) {
        return { ok: false, friendIds: result };
      }
      for (const row of data as Array<{ user_a?: string; user_b?: string }>) {
        if (row.user_a === userId && typeof row.user_b === 'string') {
          result.add(row.user_b);
        } else if (row.user_b === userId && typeof row.user_a === 'string') {
          result.add(row.user_a);
        }
      }
      return { ok: true, friendIds: result };
    } catch {
      return { ok: false, friendIds: result };
    }
  }

  const cfg = getSupabaseRestConfig();
  if (!cfg || !callerSupabaseToken) {
    return { ok: false, friendIds: result };
  }

  const orExpr = encodeURIComponent(`(user_a.eq.${userId},user_b.eq.${userId})`);
  const endpoint = `${cfg.url}/rest/v1/friendships?select=user_a,user_b&or=${orExpr}`;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      let res: Response;
      try {
        res = await fetch(endpoint, {
          method: 'GET',
          headers: {
            apikey: cfg.apiKey,
            Authorization: `Bearer ${callerSupabaseToken}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      if (res.ok) {
        const rows = (await res.json()) as unknown;
        if (!Array.isArray(rows)) return { ok: false, friendIds: result };
        for (const row of rows as Array<{ user_a?: string; user_b?: string }>) {
          if (row.user_a === userId && typeof row.user_b === 'string') {
            result.add(row.user_b);
          } else if (row.user_b === userId && typeof row.user_a === 'string') {
            result.add(row.user_a);
          }
        }
        return { ok: true, friendIds: result };
      }
      if ((res.status >= 500 || res.status === 429) && attempt === 0) {
        continue;
      }
      return { ok: false, friendIds: result };
    } catch {
      if (attempt === 0) continue;
      return { ok: false, friendIds: result };
    }
  }
  return { ok: false, friendIds: result };
}

/**
 * Authoritative server-side check: are `viewerAuth.userId` and `hostUserId`
 * either the exact same user OR mutually accepted friends?
 * Pending friend requests never grant access. Always fails closed on errors.
 */
export async function canUserAccessHostStream(
  viewerAuth: RequestAuthContext,
  hostUserId: string,
  accountStore: AccountStore,
  options?: { bypassCache?: boolean; fallbackSupabaseToken?: string },
): Promise<boolean> {
  if (!viewerAuth?.userId || !hostUserId) return false;
  if (viewerAuth.userId === hostUserId) return true;

  if (friendshipVerifierOverride) {
    try {
      return Boolean(await friendshipVerifierOverride(viewerAuth.userId, hostUserId));
    } catch {
      return false;
    }
  }

  // Local mode: instant, authoritative check against AccountStore's accepted friends list
  if (viewerAuth.source === 'local') {
    const friends = accountStore.getFriendIds(viewerAuth.userId);
    return friends.includes(hostUserId);
  }

  // Supabase mode: check short-TTL cache only when explicitly allowed (hot-path signaling)
  const pairKey = makePairKey(viewerAuth.userId, hostUserId);
  if (!options?.bypassCache) {
    const cached = pairCache.get(pairKey);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.allowed;
    }
  }

  const lookup = await querySupabaseFriendshipPair(
    viewerAuth.userId,
    hostUserId,
    viewerAuth.supabaseToken,
    options?.fallbackSupabaseToken,
  );
  // Only cache authoritative responses — never poison the cache with transient lookup failures.
  if (lookup.ok) {
    pairCache.set(pairKey, {
      allowed: lookup.allowed,
      expiresAt: Date.now() + PAIR_CACHE_TTL_MS,
    });
  }
  return lookup.allowed;
}

/**
 * Server-side pair check returning both authoritative status (`ok`) and result (`allowed`).
 * Background sweeps MUST inspect `ok` so transient PostgREST glitches or expired viewer
 * JWTs NEVER falsely evict active friends from an ongoing stream.
 */
export async function areUsersAcceptedFriendsServerSideWithStatus(
  userIdA: string,
  userIdB: string,
  authSource: 'local' | 'supabase',
  accountStore: AccountStore,
  options?: {
    bypassCache?: boolean;
    supabaseToken?: string;
    fallbackSupabaseToken?: string;
  },
): Promise<{ ok: boolean; allowed: boolean }> {
  if (!userIdA || !userIdB) return { ok: true, allowed: false };
  if (userIdA === userIdB) return { ok: true, allowed: true };

  if (friendshipVerifierOverride) {
    try {
      const allowed = Boolean(await friendshipVerifierOverride(userIdA, userIdB));
      return { ok: true, allowed };
    } catch {
      return { ok: false, allowed: false };
    }
  }

  if (authSource === 'local') {
    const friendsA = accountStore.getFriendIds(userIdA);
    const friendsB = accountStore.getFriendIds(userIdB);
    return {
      ok: true,
      allowed: friendsA.includes(userIdB) && friendsB.includes(userIdA),
    };
  }

  const pairKey = makePairKey(userIdA, userIdB);
  if (!options?.bypassCache) {
    const cached = pairCache.get(pairKey);
    if (cached && Date.now() < cached.expiresAt) {
      return { ok: true, allowed: cached.allowed };
    }
  }

  const lookup = await querySupabaseFriendshipPair(
    userIdA,
    userIdB,
    options?.supabaseToken,
    options?.fallbackSupabaseToken,
  );
  if (lookup.ok) {
    pairCache.set(pairKey, {
      allowed: lookup.allowed,
      expiresAt: Date.now() + PAIR_CACHE_TTL_MS,
    });
  }
  return lookup;
}

/**
 * Server-side pair check for initial access control, P2P signaling, and
 * revocation validation (fail-closed on lookup error).
 */
export async function areUsersAcceptedFriendsServerSide(
  userIdA: string,
  userIdB: string,
  authSource: 'local' | 'supabase',
  accountStore: AccountStore,
  options?: {
    bypassCache?: boolean;
    supabaseToken?: string;
    fallbackSupabaseToken?: string;
  },
): Promise<boolean> {
  const lookup = await areUsersAcceptedFriendsServerSideWithStatus(
    userIdA,
    userIdB,
    authSource,
    accountStore,
    options,
  );
  return lookup.ok && lookup.allowed;
}

/**
 * Returns the complete set of accepted friend userIds for `auth.userId` along
 * with whether the authoritative lookup succeeded (`ok`).
 */
export async function getAcceptedFriendIdsForUserWithStatus(
  auth: RequestAuthContext,
  accountStore: AccountStore,
): Promise<FriendListLookupResult> {
  if (!auth?.userId) return { ok: true, friendIds: new Set<string>() };

  if (friendListVerifierOverride) {
    try {
      const list = await friendListVerifierOverride(auth.userId);
      return { ok: true, friendIds: new Set(Array.isArray(list) ? list : []) };
    } catch {
      return { ok: false, friendIds: new Set<string>() };
    }
  }

  if (auth.source === 'local') {
    return { ok: true, friendIds: new Set(accountStore.getFriendIds(auth.userId)) };
  }

  return querySupabaseFriendIds(auth.userId, auth.supabaseToken);
}

/**
 * Returns the complete set of accepted friend userIds for `auth.userId`.
 * Pending requests are never included. Fails closed (empty Set) on error.
 */
export async function getAcceptedFriendIdsForUser(
  auth: RequestAuthContext,
  accountStore: AccountStore,
): Promise<Set<string>> {
  const { friendIds } = await getAcceptedFriendIdsForUserWithStatus(
    auth,
    accountStore,
  );
  return friendIds;
}
