import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import {
  clearSupabaseVerifierCaches,
  setSupabaseJwksFetcherOverride,
  setSupabaseVerifierOverride,
  verifySupabaseAccessToken,
} from '../src/server/supabaseVerifier.ts';
import { setStreamFriendshipVerifierOverride } from '../src/server/streamAuth.ts';
import { setOwnerVerifierOverride } from '../src/server/supabaseAdmin.ts';
import { GUEST_STREAM_COOKIE_NAME } from '../src/server/guestStreamAuth.ts';
import {
  ensureFreshSupabaseSession,
  setSupabaseClientOverride,
} from '../src/lib/supabaseClient.ts';
import { buildAuthHeaders } from '../src/lib/authClient.ts';
import { startStreamSession } from '../src/lib/streamClient.ts';
import type {
  JoinStreamResponse,
  PublicStream,
  StartStreamResponse,
} from '../src/shared/types.ts';

async function startTestServer() {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  const { createAppServer } = await import('../server.ts');
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'bs-auth-broadcast-test-'),
  );
  const srv = await createAppServer({
    port: 0,
    dataDir: tmpDir,
    skipVite: true,
    disableReconcileTimer: true,
  });

  const addr = srv.httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    srv,
    cleanup: async () => {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function extractCookiePair(res: Response, name: string): string | null {
  const anyHeaders = res.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies =
    typeof anyHeaders.getSetCookie === 'function'
      ? anyHeaders.getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie') as string]
        : [];
  for (const raw of setCookies) {
    const firstPart = raw.split(';')[0]?.trim() || '';
    if (firstPart.startsWith(`${name}=`)) {
      return firstPart;
    }
  }
  return null;
}

const ADM_ID = '11111111-1111-4111-8111-111111111111';
const FRIEND_ID = '22222222-2222-4222-8222-222222222222';
const STRANGER_ID = '33333333-3333-4333-8333-333333333333';

const ADM_TOKEN = 'sb-adm-valid-token-0000000000000000000001';
const ADM_FRESH_TOKEN = 'sb-adm-refreshed-token-000000000000000002';
const FRIEND_TOKEN = 'sb-friend-valid-token-000000000000000003';
const STRANGER_TOKEN = 'sb-stranger-valid-token-0000000000000004';
const EXPIRED_TOKEN = 'sb-adm-expired-token-00000000000000000005';
const PROXY_OVERWRITE_TOKEN = 'proxy-iap-oidc-token-00000000000000000006';

const REGULAR_A_ID = '44444444-4444-4444-8444-444444444444';
const REGULAR_B_ID = '55555555-5555-4555-8555-555555555555';
const REGULAR_A_TOKEN = 'sb-regular-a-valid-token-000000000000000007';
const REGULAR_B_TOKEN = 'sb-regular-b-valid-token-000000000000000008';

function installTestVerifiers() {
  const tokenMap = new Map([
    [
      ADM_TOKEN,
      {
        id: ADM_ID,
        email: 'owner@blackstream.test',
        name: 'ADM Owner',
        username: 'adm_owner',
        emailConfirmed: true,
      },
    ],
    [
      ADM_FRESH_TOKEN,
      {
        id: ADM_ID,
        email: 'owner@blackstream.test',
        name: 'ADM Owner',
        username: 'adm_owner',
        emailConfirmed: true,
      },
    ],
    [
      FRIEND_TOKEN,
      {
        id: FRIEND_ID,
        email: 'friend@blackstream.test',
        name: 'Celular Amigo',
        username: 'celular_amigo',
        emailConfirmed: true,
      },
    ],
    [
      STRANGER_TOKEN,
      {
        id: STRANGER_ID,
        email: 'stranger@blackstream.test',
        name: 'Desconhecido',
        username: 'stranger',
        emailConfirmed: true,
      },
    ],
    [
      REGULAR_A_TOKEN,
      {
        id: REGULAR_A_ID,
        email: 'usera@blackstream.test',
        name: 'Usuario Comum A',
        username: 'user_comum_a',
        emailConfirmed: true,
      },
    ],
    [
      REGULAR_B_TOKEN,
      {
        id: REGULAR_B_ID,
        email: 'userb@blackstream.test',
        name: 'Usuario Comum B',
        username: 'user_comum_b',
        emailConfirmed: true,
      },
    ],
  ]);

  setSupabaseVerifierOverride(async (token) => tokenMap.get(token) ?? null);
  setOwnerVerifierOverride(async (auth) => auth.userId === ADM_ID);
  setStreamFriendshipVerifierOverride(
    async (a, b) =>
      (a === ADM_ID && b === FRIEND_ID) ||
      (a === FRIEND_ID && b === ADM_ID) ||
      (a === REGULAR_A_ID && b === REGULAR_B_ID) ||
      (a === REGULAR_B_ID && b === REGULAR_A_ID),
    async (uid) => {
      if (uid === ADM_ID) return [FRIEND_ID];
      if (uid === FRIEND_ID) return [ADM_ID];
      if (uid === REGULAR_A_ID) return [REGULAR_B_ID];
      if (uid === REGULAR_B_ID) return [REGULAR_A_ID];
      return [];
    },
  );
}

function clearTestVerifiers() {
  setSupabaseVerifierOverride(null);
  setSupabaseJwksFetcherOverride(null);
  clearSupabaseVerifierCaches();
  setOwnerVerifierOverride(null);
  setStreamFriendshipVerifierOverride(null, null);
  setSupabaseClientOverride(null);
}

test('ADM authenticated via X-BlackStream-Auth succeeds even when proxy strips or overwrites Authorization header, and accepted friend sees & joins broadcast', async () => {
  installTestVerifiers();
  const { baseUrl, cleanup } = await startTestServer();
  try {
    // Scenario A: Upstream proxy overwrote Authorization with an unrelated OIDC token,
    // but X-BlackStream-Auth preserves the authentic Supabase JWT.
    const startRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Authorization: `Bearer ${PROXY_OVERWRITE_TOKEN}`,
        'X-BlackStream-Auth': ADM_TOKEN,
      },
      body: JSON.stringify({
        title: 'Live ADM PC',
        hostName: 'ADM Owner',
        quality: '1080p',
        fps: 60,
        preferredTransport: 'p2p',
      }),
    });
    assert.equal(startRes.status, 201);
    const started = (await startRes.json()) as StartStreamResponse;
    assert.equal(started.stream.streamMode, 'friends');
    assert.equal(started.inviteCode ?? null, null);
    assert.equal(started.accessCode ?? null, null);

    // Confirm live
    const confirmRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Secret': started.hostSecret,
          'X-BlackStream-Auth': ADM_TOKEN,
        },
        body: JSON.stringify({ actualWidth: 1920, actualHeight: 1080, actualFps: 60 }),
      },
    );
    assert.equal(confirmRes.status, 200);

    // Accepted friend (phone) lists streams even when Authorization was stripped by proxy (only X-BlackStream-Auth present)
    const friendListRes = await fetch(`${baseUrl}/api/streams`, {
      headers: { 'X-BlackStream-Auth': FRIEND_TOKEN },
    });
    assert.equal(friendListRes.status, 200);
    const friendList = (await friendListRes.json()) as { streams: PublicStream[] };
    assert.equal(friendList.streams.length, 1);
    assert.equal(friendList.streams[0].roomName, started.stream.roomName);
    assert.equal(friendList.streams[0].streamMode, 'friends');

    // Accepted friend joins ADM's broadcast
    const friendJoinRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-BlackStream-Auth': FRIEND_TOKEN,
        },
        body: '{}',
      },
    );
    assert.equal(friendJoinRes.status, 200);
    const joined = (await friendJoinRes.json()) as JoinStreamResponse;
    assert.equal(joined.stream.roomName, started.stream.roomName);

    // Non-friend authenticated user cannot discover or join ADM's broadcast
    const strangerListRes = await fetch(`${baseUrl}/api/streams`, {
      headers: { Authorization: `Bearer ${STRANGER_TOKEN}` },
    });
    const strangerList = (await strangerListRes.json()) as { streams: PublicStream[] };
    assert.equal(strangerList.streams.length, 0);

    const strangerJoinRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${STRANGER_TOKEN}`,
        },
        body: '{}',
      },
    );
    assert.equal(strangerJoinRes.status, 403);

    // Visitor without account still gets 401 on friends-only routes
    const guestStartRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-BlackStream-Auth': 'forged-invalid-token-000000000000000000',
      },
      body: JSON.stringify({ title: 'Tentativa' }),
    });
    assert.equal(guestStartRes.status, 401);

    const guestJoinRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      },
    );
    assert.equal(guestJoinRes.status, 401);
  } finally {
    clearTestVerifiers();
    await cleanup();
  }
});

test('Leftover bs_guest_stream_session cookie never hijacks authenticated ADM account and case-insensitive bearer scheme works', async () => {
  installTestVerifiers();
  const { baseUrl, cleanup } = await startTestServer();
  try {
    // First obtain a real bs_guest_stream_session cookie (simulating prior guest testing on same PC browser)
    const priorGuestRes = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ title: 'Live antiga visitante', preferredTransport: 'p2p' }),
    });
    assert.equal(priorGuestRes.status, 201);
    const guestCookie = extractCookiePair(priorGuestRes, GUEST_STREAM_COOKIE_NAME);
    assert.ok(guestCookie, 'Expected bs_guest_stream_session cookie');

    // Now the ADM logs in and sends BOTH the leftover guest cookie AND their authenticated Bearer token (lowercase "bearer")
    const admStartRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: guestCookie,
        Authorization: `bearer ${ADM_TOKEN}`,
      },
      body: JSON.stringify({
        title: 'Live ADM com cookie visitante residual',
        hostName: 'ADM Owner',
        preferredTransport: 'p2p',
      }),
    });
    assert.equal(admStartRes.status, 201);
    const admStream = (await admStartRes.json()) as StartStreamResponse;
    assert.equal(admStream.stream.streamMode, 'friends');
    assert.equal(admStream.inviteCode ?? null, null);

    // Authenticated ADM with leftover guest cookie CAN start a private-by-code live,
    // and ownership MUST stay bound to the authenticated ADM (never to the leftover guest cookie)
    const authPrivateRoute = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: guestCookie,
        'X-BlackStream-Auth': ADM_TOKEN,
      },
      body: JSON.stringify({
        title: 'Live privada do ADM com cookie residual',
        preferredTransport: 'p2p',
      }),
    });
    assert.equal(authPrivateRoute.status, 201);
    const authPrivateData = (await authPrivateRoute.json()) as StartStreamResponse;
    assert.equal(authPrivateData.stream.streamMode, 'guest-private');
    assert.ok(authPrivateData.inviteCode);
    assert.equal(
      extractCookiePair(authPrivateRoute, 'bs_guest_stream'),
      null,
      'Must not issue a new guest cookie for an authenticated host',
    );

    // Leftover guest cookie ALONE (without ADM auth) MUST NOT be able to manage ADM's private live
    const guestHijackManage = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivateData.stream.roomName)}/invite/revoke`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: guestCookie,
        },
        body: JSON.stringify({ hostSecret: authPrivateData.hostSecret }),
      },
    );
    assert.equal(
      guestHijackManage.status,
      401,
      'Leftover guest cookie alone must never control an authenticated host private live',
    );

    // Authenticated ADM can cleanly end their private live
    const admPrivateEnd = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivateData.stream.roomName)}/end`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          'X-BlackStream-Auth': ADM_TOKEN,
        },
        body: JSON.stringify({ hostSecret: authPrivateData.hostSecret }),
      },
    );
    assert.equal(admPrivateEnd.status, 200);
  } finally {
    clearTestVerifiers();
    await cleanup();
  }
});

test('startStreamSession automatically force-refreshes expired Supabase token on 401 and retries in friends mode', async () => {
  installTestVerifiers();
  const { baseUrl, cleanup } = await startTestServer();
  const prevUrl = process.env.VITE_SUPABASE_URL;
  const prevKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  const originalFetch = globalThis.fetch;

  try {
    process.env.VITE_SUPABASE_URL = 'https://example-test-project.supabase.co';
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_key_1234567890';

    let activeToken = EXPIRED_TOKEN;
    let refreshCalls = 0;
    const futureExp = Math.floor(Date.now() / 1000) + 3600;

    // Mock Supabase client returning an expired/revoked access_token first (even though local expires_at looks valid)
    // and returning ADM_FRESH_TOKEN upon forced refreshSession().
    setSupabaseClientOverride({
      auth: {
        getSession: async () => ({
          data: {
            session: {
              access_token: activeToken,
              refresh_token: 'refresh-tok-valid',
              expires_at: futureExp,
              user: { id: ADM_ID, email: 'owner@blackstream.test' },
            },
          },
          error: null,
        }),
        refreshSession: async () => {
          refreshCalls += 1;
          activeToken = ADM_FRESH_TOKEN;
          return {
            data: {
              session: {
                access_token: activeToken,
                refresh_token: 'refresh-tok-rotated',
                expires_at: futureExp + 3600,
                user: { id: ADM_ID, email: 'owner@blackstream.test' },
              },
            },
            error: null,
          };
        },
      },
    } as unknown as import('@supabase/supabase-js').SupabaseClient);

    // Verify buildAuthHeaders attaches both Authorization and X-BlackStream-Auth
    const initialHeaders = await buildAuthHeaders({ 'Content-Type': 'application/json' });
    assert.equal(initialHeaders.Authorization, `Bearer ${EXPIRED_TOKEN}`);
    assert.equal(initialHeaders['X-BlackStream-Auth'], EXPIRED_TOKEN);

    // Route relative /api/* fetches to our live test Express server
    const capturedStreamStartAuthHeaders: Array<string | null> = [];
    let sessionSyncCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = typeof input === 'string' ? input : input.toString();
      const targetUrl = rawUrl.startsWith('/') ? `${baseUrl}${rawUrl}` : rawUrl;
      const hdrs = new Headers(init?.headers);
      if (rawUrl.includes('/api/streams/start')) {
        capturedStreamStartAuthHeaders.push(hdrs.get('X-BlackStream-Auth'));
      }
      if (rawUrl.includes('/api/auth/session-sync')) {
        sessionSyncCalls += 1;
      }
      return originalFetch(targetUrl, init);
    }) as typeof fetch;

    const started = await startStreamSession(
      {
        title: 'Live apos refresh automatico',
        hostName: 'ADM Owner',
        quality: '1080p',
        fps: 60,
        preferredTransport: 'p2p',
      },
      'friends',
    );

    assert.equal(refreshCalls, 1, 'Expected exactly one forced refresh on 401');
    assert.equal(sessionSyncCalls, 1, 'Expected backend auth bridge sync before retry');
    assert.deepEqual(capturedStreamStartAuthHeaders, [EXPIRED_TOKEN, ADM_FRESH_TOKEN]);
    assert.equal(started.stream.streamMode, 'friends');
    assert.equal(started.inviteCode ?? null, null);

    // Also verify ensureFreshSupabaseSession recovers when another tab rotated refresh_token
    const otherTabSession = {
      access_token: ADM_FRESH_TOKEN,
      refresh_token: 'other-tab-refresh',
      expires_at: Math.floor(Date.now() / 1000) + 1800,
      user: { id: ADM_ID },
    };
    let getSessionCount = 0;
    const recovered = await ensureFreshSupabaseSession(
      {
        auth: {
          getSession: async () => {
            getSessionCount += 1;
            if (getSessionCount === 1) {
              return {
                data: {
                  session: {
                    access_token: EXPIRED_TOKEN,
                    refresh_token: 'already-used-refresh',
                    expires_at: Math.floor(Date.now() / 1000) - 10,
                    user: { id: ADM_ID },
                  },
                },
                error: null,
              };
            }
            return { data: { session: otherTabSession }, error: null };
          },
          refreshSession: async () => ({
            data: { session: null },
            error: new Error('Invalid Refresh Token: Already Used'),
          }),
        },
      } as unknown as import('@supabase/supabase-js').SupabaseClient,
    );
    assert.equal(recovered?.access_token, ADM_FRESH_TOKEN);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevUrl === undefined) delete process.env.VITE_SUPABASE_URL;
    else process.env.VITE_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    else process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevKey;
    clearTestVerifiers();
    await cleanup();
  }
});

test('Regular (non-ADM) authenticated users can start friends broadcasts, see each other without invite code, and remain isolated from other friend groups', async () => {
  installTestVerifiers();
  const { baseUrl, cleanup } = await startTestServer();
  try {
    // Regular user A starts a friends-only broadcast
    const startRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Authorization: `Bearer ${REGULAR_A_TOKEN}`,
        'X-BlackStream-Auth': REGULAR_A_TOKEN,
      },
      body: JSON.stringify({
        title: 'Live Usuario Comum A',
        hostName: 'Usuario Comum A',
        quality: '1080p',
        fps: 60,
        preferredTransport: 'p2p',
      }),
    });
    assert.equal(startRes.status, 201);
    const started = (await startRes.json()) as StartStreamResponse;
    assert.equal(started.stream.streamMode, 'friends');
    assert.equal(started.inviteCode ?? null, null);
    assert.equal(started.accessCode ?? null, null);

    // Confirm live
    const confirmRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Secret': started.hostSecret,
          Authorization: `Bearer ${REGULAR_A_TOKEN}`,
        },
        body: JSON.stringify({ actualWidth: 1920, actualHeight: 1080, actualFps: 60 }),
      },
    );
    assert.equal(confirmRes.status, 200);

    // Regular user B (accepted friend of A) sees & joins without invite code
    const listB = await fetch(`${baseUrl}/api/streams`, {
      headers: { Authorization: `Bearer ${REGULAR_B_TOKEN}` },
    });
    assert.equal(listB.status, 200);
    const streamsB = ((await listB.json()) as { streams: PublicStream[] }).streams;
    assert.equal(streamsB.length, 1);
    assert.equal(streamsB[0].roomName, started.stream.roomName);

    const joinB = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${REGULAR_B_TOKEN}`,
        },
        body: '{}',
      },
    );
    assert.equal(joinB.status, 200);

    // ADM (not friends with Regular A) CANNOT see or join Regular A's private friend broadcast
    const listAdm = await fetch(`${baseUrl}/api/streams`, {
      headers: { Authorization: `Bearer ${ADM_TOKEN}` },
    });
    const streamsAdm = ((await listAdm.json()) as { streams: PublicStream[] }).streams;
    assert.equal(streamsAdm.length, 0);

    const joinAdm = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ADM_TOKEN}`,
        },
        body: '{}',
      },
    );
    assert.equal(joinAdm.status, 403);
  } finally {
    clearTestVerifiers();
    await cleanup();
  }
});

test('POST /api/auth/session-sync issues verified HttpOnly bs_auth_bridge cookie that authenticates friends broadcasts even when proxy strips ALL auth headers, and revokes on logout', async () => {
  installTestVerifiers();
  const { baseUrl, cleanup } = await startTestServer();
  try {
    // Step 1: Sync regular user A's Supabase JWT via JSON body (works even if proxy strips Authorization AND X-BlackStream-Auth)
    const syncRes = await fetch(`${baseUrl}/api/auth/session-sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ accessToken: REGULAR_A_TOKEN }),
    });
    assert.equal(syncRes.status, 200);
    const bridgeCookie = extractCookiePair(syncRes, 'bs_auth_bridge');
    assert.ok(bridgeCookie, 'Expected HttpOnly bs_auth_bridge cookie from /api/auth/session-sync');

    // Step 2: Start a friends broadcast sending ONLY the HttpOnly cookie (zero Authorization/X-BlackStream-Auth headers!)
    const startRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: bridgeCookie,
      },
      body: JSON.stringify({
        title: 'Live via Auth Bridge Cookie',
        hostName: 'Usuario Comum A',
        preferredTransport: 'p2p',
      }),
    });
    assert.equal(startRes.status, 201);
    const started = (await startRes.json()) as StartStreamResponse;
    assert.equal(started.stream.streamMode, 'friends');
    assert.equal(started.inviteCode ?? null, null);

    // Step 3: Invalid token sent to /api/auth/session-sync must be rejected with 401
    const badSyncRes = await fetch(`${baseUrl}/api/auth/session-sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ accessToken: 'forged-token-000000000000000000000000' }),
    });
    assert.equal(badSyncRes.status, 401);

    // Step 4: Logout revokes the bs_auth_bridge jti immediately (replay of stolen/old cookie fails with 401)
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: bridgeCookie,
      },
      body: '{}',
    });
    assert.equal(logoutRes.status, 200);

    const afterLogoutRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: bridgeCookie,
      },
      body: JSON.stringify({ title: 'Deve falhar apos logout', preferredTransport: 'p2p' }),
    });
    assert.equal(afterLogoutRes.status, 401);
  } finally {
    clearTestVerifiers();
    await cleanup();
  }
});

test('verifySupabaseAccessToken verifies authentic ES256 Supabase JWT cryptographically via JWKS with ZERO backend API keys and rejects forged/expired tokens', async () => {
  clearTestVerifiers();
  const prevUrl = process.env.VITE_SUPABASE_URL;
  const prevPub = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  const prevServerPub = process.env.SUPABASE_PUBLISHABLE_KEY;
  const prevAnon = process.env.VITE_SUPABASE_ANON_KEY;
  const prevServerAnon = process.env.SUPABASE_ANON_KEY;

  try {
    // Simulate Cloud Run production where ONLY VITE_SUPABASE_URL is present in runtime env (zero API keys)
    process.env.VITE_SUPABASE_URL = 'https://jwks-test-project.supabase.co';
    delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    delete process.env.VITE_SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_ANON_KEY;

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
      namedCurve: 'P-256',
    });
    const publicJwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
    const kid = 'test-es256-kid-1';
    setSupabaseJwksFetcherOverride(async () => ({
      keys: [{ ...publicJwk, kid, alg: 'ES256', use: 'sig' }],
    }));

    const signEs256Jwt = (
      payload: Record<string, unknown>,
      signingKey = privateKey,
      headerKid = kid,
    ) => {
      const headerB64 = Buffer.from(
        JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: headerKid }),
      ).toString('base64url');
      const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const signingInput = `${headerB64}.${payloadB64}`;
      const sig = crypto.sign('sha256', Buffer.from(signingInput), {
        key: signingKey,
        dsaEncoding: 'ieee-p1363',
      });
      return `${signingInput}.${sig.toString('base64url')}`;
    };

    const nowSec = Math.floor(Date.now() / 1000);
    const validJwt = signEs256Jwt({
      sub: REGULAR_A_ID,
      aud: 'authenticated',
      iss: 'https://jwks-test-project.supabase.co/auth/v1',
      email: 'jwks-user@blackstream.test',
      user_metadata: { full_name: 'JWKS Verified User', username: 'jwks_user' },
      exp: nowSec + 1800,
      iat: nowSec - 5,
    });

    const verified = await verifySupabaseAccessToken(validJwt);
    assert.ok(verified, 'Expected authentic ES256 JWT to verify via JWKS without API keys');
    assert.equal(verified.id, REGULAR_A_ID);
    assert.equal(verified.email, 'jwks-user@blackstream.test');
    assert.equal(verified.name, 'JWKS Verified User');

    // Reject expired JWT
    const expiredJwt = signEs256Jwt({
      sub: REGULAR_A_ID,
      aud: 'authenticated',
      iss: 'https://jwks-test-project.supabase.co/auth/v1',
      exp: nowSec - 60,
    });
    assert.equal(await verifySupabaseAccessToken(expiredJwt), null);

    // Reject wrong issuer JWT
    const wrongIssuerJwt = signEs256Jwt({
      sub: REGULAR_A_ID,
      aud: 'authenticated',
      iss: 'https://evil-project.supabase.co/auth/v1',
      exp: nowSec + 1800,
    });
    assert.equal(await verifySupabaseAccessToken(wrongIssuerJwt), null);

    // Reject JWT forged with a different EC private key
    const attackerKey = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    const forgedJwt = signEs256Jwt(
      {
        sub: ADM_ID,
        aud: 'authenticated',
        iss: 'https://jwks-test-project.supabase.co/auth/v1',
        exp: nowSec + 1800,
      },
      attackerKey,
    );
    assert.equal(await verifySupabaseAccessToken(forgedJwt), null);
  } finally {
    if (prevUrl === undefined) delete process.env.VITE_SUPABASE_URL;
    else process.env.VITE_SUPABASE_URL = prevUrl;
    if (prevPub === undefined) delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    else process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevPub;
    if (prevServerPub === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = prevServerPub;
    if (prevAnon === undefined) delete process.env.VITE_SUPABASE_ANON_KEY;
    else process.env.VITE_SUPABASE_ANON_KEY = prevAnon;
    if (prevServerAnon === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = prevServerAnon;
    clearTestVerifiers();
  }
});

test('Visitor Private Live with invite & mobile redemption remains fully functional while visitors stay blocked from friends streams', async () => {
  installTestVerifiers();
  const { baseUrl, cleanup } = await startTestServer();
  try {
    // Visitor creates a guest Private Live
    const guestStart = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        title: 'Live Privada Visitante',
        hostName: 'Visitante PC',
        preferredTransport: 'p2p',
      }),
    });
    assert.equal(guestStart.status, 201);
    const guestCreated = (await guestStart.json()) as StartStreamResponse;
    assert.equal(guestCreated.stream.streamMode, 'guest-private');
    assert.ok(guestCreated.inviteCode && guestCreated.inviteCode.length >= 12);

    const hostCookie = extractCookiePair(guestStart, GUEST_STREAM_COOKIE_NAME);
    assert.ok(hostCookie);

    const guestConfirm = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(guestCreated.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Secret': guestCreated.hostSecret,
          Cookie: hostCookie,
        },
        body: JSON.stringify({ actualWidth: 1280, actualHeight: 720, actualFps: 60 }),
      },
    );
    assert.equal(guestConfirm.status, 200);

    // Another visitor (mobile) redeems the invite code without logging in
    const mobileJoin = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ inviteCode: guestCreated.inviteCode }),
    });
    assert.equal(mobileJoin.status, 200);
    const mobileJoined = (await mobileJoin.json()) as JoinStreamResponse;
    assert.equal(mobileJoined.stream.roomName, guestCreated.stream.roomName);

    // Visitor cannot start a friends stream
    const visitorFriendsAttempt = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: hostCookie,
      },
      body: JSON.stringify({ title: 'Visitante tentando modo amigos' }),
    });
    assert.equal(visitorFriendsAttempt.status, 401);
  } finally {
    clearTestVerifiers();
    await cleanup();
  }
});
