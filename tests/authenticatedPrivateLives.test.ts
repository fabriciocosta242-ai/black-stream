import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { setSupabaseVerifierOverride } from '../src/server/supabaseVerifier.ts';
import { setStreamFriendshipVerifierOverride } from '../src/server/streamAuth.ts';
import { GUEST_STREAM_COOKIE_NAME } from '../src/server/guestStreamAuth.ts';
import type {
  JoinStreamResponse,
  PublicStream,
  StartStreamResponse,
  StreamHeartbeatResponse,
  StreamServerEvent,
} from '../src/shared/types.ts';

function extractCookie(res: Response, cookieName: string): string | null {
  const getSetCookie = (
    res.headers as unknown as { getSetCookie?: () => string[] }
  ).getSetCookie;
  const values =
    typeof getSetCookie === 'function'
      ? getSetCookie.call(res.headers)
      : [res.headers.get('set-cookie')].filter((v): v is string => Boolean(v));
  for (const header of values) {
    const match = header.match(new RegExp(`(${cookieName}=[^;]+)`));
    if (match) return match[1];
  }
  return null;
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out after ${ms}ms waiting for ${label}`));
    }, ms);
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function createSseCollector(url: string, headers: Record<string, string> = {}) {
  const controller = new AbortController();
  const events: StreamServerEvent[] = [];
  const readyState: {
    resolve: (() => void) | null;
    reject: ((err: Error) => void) | null;
  } = { resolve: null, reject: null };
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const ready = withTimeout(
    new Promise<void>((resolve, reject) => {
      readyState.resolve = resolve;
      readyState.reject = reject;
    }),
    4000,
    `SSE ready (${url})`,
  );

  void (async () => {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'text/event-stream', ...headers },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        readyState.reject?.(
          new Error(`SSE connect failed with HTTP ${res.status} for ${url}`),
        );
        readyState.reject = null;
        return;
      }
      const reader = res.body.getReader();
      activeReader = reader;
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() ?? '';
        for (const chunk of chunks) {
          const line = chunk
            .split('\n')
            .find((entry) => entry.startsWith('data:'));
          if (!line) continue;
          try {
            const parsed = JSON.parse(line.slice(5).trim()) as StreamServerEvent;
            events.push(parsed);
            if (parsed.type === 'streams:snapshot' && readyState.resolve) {
              const resolveFn = readyState.resolve;
              readyState.resolve = null;
              readyState.reject = null;
              resolveFn();
            }
          } catch {
            // ignore malformed event lines
          }
        }
      }
    } catch {
      // closed via abort
    }
  })();

  return {
    events,
    ready,
    async close() {
      controller.abort();
      if (activeReader) {
        void activeReader.cancel().catch(() => {});
        activeReader = null;
      }
    },
  };
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3000,
  label = 'condition',
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function connectP2pWs(
  wsBaseUrl: string,
  roomName: string,
  channelId: string,
  peerId: string,
  signalingToken: string,
): Promise<{
  ws: WebSocket;
  messages: Array<Record<string, unknown>>;
  closeEvent: Promise<{ code: number; reason: string }>;
}> {
  return withTimeout(
    new Promise((resolve, reject) => {
      const ws = new WebSocket(
        `${wsBaseUrl}/api/ws?p2pToken=${encodeURIComponent(signalingToken)}`,
      );
      const messages: Array<Record<string, unknown>> = [];
      let closeResolve: ((v: { code: number; reason: string }) => void) | null =
        null;
      const closeEvent = new Promise<{ code: number; reason: string }>((res) => {
        closeResolve = res;
      });

      let settled = false;
      ws.on('message', (raw) => {
        try {
          const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
          messages.push(parsed);
          if (!settled && parsed.type === 'p2p:joined') {
            settled = true;
            resolve({ ws, messages, closeEvent });
          } else if (!settled && parsed.type === 'p2p:error') {
            settled = true;
            reject(new Error(`WS error: ${String(parsed.error)}`));
          }
        } catch {
          // ignore
        }
      });

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'p2p:join',
            roomName,
            channelId,
            peerId,
            token: signalingToken,
          }),
        );
      });

      ws.on('close', (code, reasonBuf) => {
        const ev = { code, reason: reasonBuf.toString('utf8') };
        if (closeResolve) {
          const resolveFn = closeResolve;
          closeResolve = null;
          resolveFn(ev);
        }
        if (!settled) {
          settled = true;
          reject(new Error(`WS closed before join: ${code} ${ev.reason}`));
        }
      });

      ws.on('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
    }),
    4000,
    `P2P WS connect (${peerId})`,
  );
}

test(
  'Authenticated users can host private lives by code alongside friends lives with full security, P2P+TURN, LiveKit eviction, and real-time viewers list',
  { timeout: 15_000 },
  async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackstream-auth-priv-'));
  const prevLkUrl = process.env.LIVEKIT_URL;
  const prevLkKey = process.env.LIVEKIT_API_KEY;
  const prevLkSecret = process.env.LIVEKIT_API_SECRET;
  const prevCfId = process.env.CLOUDFLARE_TURN_KEY_ID;
  const prevCfToken = process.env.CLOUDFLARE_TURN_API_TOKEN;
  const prevFetch = globalThis.fetch;

  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  process.env.LIVEKIT_URL = 'wss://test.livekit.invalid';
  process.env.LIVEKIT_API_KEY = 'devkey_test_123456';
  process.env.LIVEKIT_API_SECRET = 'secret_test_123456789012345678901234567890';
  process.env.CLOUDFLARE_TURN_KEY_ID = 'cf-turn-test-id';
  process.env.CLOUDFLARE_TURN_API_TOKEN = 'cf-turn-test-token';

  // Stub Cloudflare TURN credentials endpoint while passing localhost requests through
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url.includes('rtc.live.cloudflare.com')) {
      return new Response(
        JSON.stringify({
          iceServers: [
            { urls: ['stun:stun.cloudflare.com:3478'] },
            {
              urls: [
                'turn:turn.cloudflare.com:3478?transport=udp',
                'turns:turn.cloudflare.com:5349?transport=tcp',
              ],
              username: 'cf-temp-user',
              credential: 'cf-temp-cred',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return prevFetch(input, init);
  }) as typeof fetch;

  const { createAppServer } = await import('../server.ts');

  const TOK_ALICE = 'supa-auth-priv-jwt-alice-host-00001';
  const TOK_BOB = 'supa-auth-priv-jwt-bob-friend-00002';
  const TOK_CHARLIE = 'supa-auth-priv-jwt-charlie-str-0003';

  const USERS: Record<string, { id: string; email: string; name: string }> = {
    [TOK_ALICE]: { id: 'user-alice-1', email: 'alice@example.com', name: 'Alice Host' },
    [TOK_BOB]: { id: 'user-bob-2', email: 'bob@example.com', name: 'Bob Amigo' },
    [TOK_CHARLIE]: {
      id: 'user-charlie-3',
      email: 'charlie@example.com',
      name: 'Charlie VisitanteConta',
    },
  };

  let aliceBobFriends = true;
  const removedLiveKitParticipants: Array<{ roomName: string; identity: string }> = [];

  setSupabaseVerifierOverride(async (token) => {
    const u = USERS[token];
    if (!u) return null;
    return {
      id: u.id,
      email: u.email,
      name: u.name,
      emailConfirmed: true,
    };
  });

  setStreamFriendshipVerifierOverride(
    async (userA, userB) => {
      if (userA === userB) return true;
      const pair = [userA, userB].sort().join(':');
      return aliceBobFriends && pair === 'user-alice-1:user-bob-2';
    },
    async (userId) => {
      if (!aliceBobFriends) return [];
      if (userId === 'user-alice-1') return ['user-bob-2'];
      if (userId === 'user-bob-2') return ['user-alice-1'];
      return [];
    },
  );

  const { httpServer, close } = await createAppServer({
    port: 0,
    dataDir: tmpDir,
    skipVite: true,
    disableReconcileTimer: true,
    onCreateRoom: async () => {},
    onProbeLiveKit: async () => ({
      outcome: 'ok',
      httpStatus: 200,
      detail: 'LiveKit ok',
      checkedAt: Date.now(),
    }),
    onRemoveParticipant: async ({ roomName, identity }) => {
      removedLiveKitParticipants.push({ roomName, identity });
    },
  });

  const addr = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsBaseUrl = `ws://127.0.0.1:${addr.port}`;

  // Unauthenticated visitor without any invite/session MUST be rejected from SSE (401)
  const anonSseRes = await fetch(`${baseUrl}/api/streams/events`, {
    headers: { Accept: 'text/event-stream' },
  });
  assert.equal(anonSseRes.status, 401);

  // Open SSE listeners for Bob (accepted friend) and Charlie (authenticated stranger)
  const bobSse = createSseCollector(`${baseUrl}/api/streams/events`, {
    Authorization: `Bearer ${TOK_BOB}`,
  });
  const charlieSse = createSseCollector(`${baseUrl}/api/streams/events`, {
    Authorization: `Bearer ${TOK_CHARLIE}`,
  });

  try {
    await Promise.all([bobSse.ready, charlieSse.ready]);

    // =========================================================================
    // SCENARIO 1 & 12: Authenticated user creates Live para Amigos (preserved)
    // =========================================================================
    const friendsStartRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TOK_ALICE}`,
      },
      body: JSON.stringify({
        title: 'Live Amigos da Alice',
        hostName: 'Alice Host',
        quality: '1080p',
        fps: 60,
      }),
    });
    assert.equal(friendsStartRes.status, 201);
    const friendsStart = (await friendsStartRes.json()) as StartStreamResponse;
    assert.equal(friendsStart.stream.streamMode, 'friends');
    assert.equal(friendsStart.inviteCode ?? null, null);
    assert.equal(friendsStart.transport, 'livekit');

    const friendsConfirmRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(friendsStart.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_ALICE}`,
        },
        body: JSON.stringify({ hostSecret: friendsStart.hostSecret }),
      },
    );
    assert.equal(friendsConfirmRes.status, 200);

    // Bob (accepted friend) sees friends live; Charlie & Guest do NOT
    const bobList1 = (await (
      await fetch(`${baseUrl}/api/streams`, {
        headers: { Authorization: `Bearer ${TOK_BOB}` },
      })
    ).json()) as { streams: PublicStream[] };
    assert.deepEqual(
      bobList1.streams.map((s) => s.roomName),
      [friendsStart.stream.roomName],
    );

    const charlieList1 = (await (
      await fetch(`${baseUrl}/api/streams`, {
        headers: { Authorization: `Bearer ${TOK_CHARLIE}` },
      })
    ).json()) as { streams: PublicStream[] };
    assert.equal(charlieList1.streams.length, 0);

    const anonList1 = (await (await fetch(`${baseUrl}/api/streams`)).json()) as {
      streams: PublicStream[];
    };
    assert.equal(anonList1.streams.length, 0);

    // =========================================================================
    // SCENARIO 2: Authenticated user creates Private Live by Code (P2P + Cloudflare TURN)
    // =========================================================================
    const authPrivateStartRes = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TOK_ALICE}`,
      },
      body: JSON.stringify({
        title: 'Live Privada por Código da Alice',
        hostName: 'Alice Host',
        quality: '1080p',
        fps: 60,
        preferredTransport: 'p2p',
        inviteExpiresInMinutes: 60,
      }),
    });
    assert.equal(authPrivateStartRes.status, 201);
    assert.equal(
      extractCookie(authPrivateStartRes, GUEST_STREAM_COOKIE_NAME),
      null,
      'Authenticated host must not receive a guest session cookie',
    );
    const authPrivate = (await authPrivateStartRes.json()) as StartStreamResponse;
    assert.equal(authPrivate.stream.streamMode, 'guest-private');
    assert.equal(authPrivate.transport, 'p2p');
    assert.ok(authPrivate.p2p?.signalingToken, 'Host P2P signaling token must be issued');
    assert.ok(
      authPrivate.p2p.iceServers.some((s) =>
        (Array.isArray(s.urls) ? s.urls : [s.urls]).some((u) =>
          u.startsWith('turn:'),
        ),
      ),
      'Cloudflare TURN ICE servers must be present in P2P bootstrap',
    );
    assert.match(
      authPrivate.inviteCode ?? '',
      /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/,
      'High-entropy 60-bit formatted code must be generated',
    );
    assert.ok(authPrivate.inviteExpiresAt && authPrivate.inviteExpiresAt > Date.now());

    // Confirm private live as authenticated host
    const authPrivateConfirmRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivate.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_ALICE}`,
        },
        body: JSON.stringify({ hostSecret: authPrivate.hostSecret }),
      },
    );
    assert.equal(authPrivateConfirmRes.status, 200);

    // Connect Alice as P2P host on signaling WS
    const aliceP2pHost = await connectP2pWs(
      wsBaseUrl,
      authPrivate.stream.roomName,
      authPrivate.p2p.channelId,
      authPrivate.p2p.peerId,
      authPrivate.p2p.signalingToken,
    );

    // =========================================================================
    // SCENARIO 6 & 11: Private live is INVISIBLE to public, strangers, AND accepted friends
    // =========================================================================
    const bobList2 = (await (
      await fetch(`${baseUrl}/api/streams`, {
        headers: { Authorization: `Bearer ${TOK_BOB}` },
      })
    ).json()) as { streams: PublicStream[] };
    assert.deepEqual(
      bobList2.streams.map((s) => s.roomName),
      [friendsStart.stream.roomName],
      'Accepted friend Bob sees ONLY Alice friends live, NEVER Alice private-by-code live',
    );

    const charlieList2 = (await (
      await fetch(`${baseUrl}/api/streams`, {
        headers: { Authorization: `Bearer ${TOK_CHARLIE}` },
      })
    ).json()) as { streams: PublicStream[] };
    assert.equal(charlieList2.streams.length, 0);

    const anonList2 = (await (await fetch(`${baseUrl}/api/streams`)).json()) as {
      streams: PublicStream[];
    };
    assert.equal(anonList2.streams.length, 0);

    // SSE must NEVER leak private live to Bob (accepted friend) or Charlie (stranger)
    await new Promise((r) => setTimeout(r, 120));
    for (const [label, collector] of [
      ['Bob SSE', bobSse],
      ['Charlie SSE', charlieSse],
    ] as const) {
      const leaked = collector.events.some(
        (ev) =>
          (ev.type === 'stream:started' || ev.type === 'stream:updated') &&
          ev.stream.roomName === authPrivate.stream.roomName,
      );
      assert.equal(leaked, false, `${label} must never receive private live event without code`);
    }

    // Direct join by roomName WITHOUT code MUST fail for guest, stranger, AND accepted friend Bob
    const anonDirectJoin = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivate.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ viewerName: 'Intruso' }),
      },
    );
    assert.equal(anonDirectJoin.status, 401);

    const bobDirectJoin = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivate.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_BOB}`,
        },
        body: JSON.stringify({ viewerName: 'Bob Amigo' }),
      },
    );
    assert.equal(
      bobDirectJoin.status,
      403,
      'Even an accepted friend cannot enter private-by-code live without redeeming the code',
    );

    // =========================================================================
    // SCENARIO 4: Unauthenticated visitor watches authenticated user's private live with code
    // =========================================================================
    const guestRedeemRes = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        inviteCode: authPrivate.inviteCode,
        viewerName: 'Convidado Sem Conta',
      }),
    });
    assert.equal(guestRedeemRes.status, 200);
    const guestViewerCookie = extractCookie(guestRedeemRes, GUEST_STREAM_COOKIE_NAME);
    assert.ok(
      guestViewerCookie,
      'Unauthenticated guest viewer receives HttpOnly guest session cookie',
    );
    const guestJoin = (await guestRedeemRes.json()) as JoinStreamResponse;
    assert.equal(guestJoin.stream.roomName, authPrivate.stream.roomName);
    assert.equal(guestJoin.stream.streamMode, 'guest-private');
    assert.equal(guestJoin.transport, 'p2p');
    assert.ok(guestJoin.p2p?.signalingToken);

    // Verify guest payload exposes ZERO sensitive host fields (email, userId, hostSecret)
    const rawGuestJson = JSON.stringify(guestJoin);
    assert.equal(rawGuestJson.includes('alice@example.com'), false);
    assert.equal(rawGuestJson.includes('user-alice-1'), false);
    assert.equal(rawGuestJson.includes(authPrivate.hostSecret), false);

    // Verify guest CANNOT access host's profile, friends list, or Alice's friends-only live
    const guestProfileAttempt = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: guestViewerCookie },
    });
    const guestProfileBody = (await guestProfileAttempt.json()) as {
      authenticated?: boolean;
      user?: unknown;
    };
    assert.equal(Boolean(guestProfileBody.authenticated), false);
    assert.equal(guestProfileBody.user ?? null, null);

    const guestFriendsAttempt = await fetch(`${baseUrl}/api/friends`, {
      headers: { Cookie: guestViewerCookie },
    });
    assert.equal(guestFriendsAttempt.status, 401);

    const guestStreamsList = (await (
      await fetch(`${baseUrl}/api/streams`, {
        headers: { Cookie: guestViewerCookie },
      })
    ).json()) as { streams: PublicStream[] };
    assert.deepEqual(
      guestStreamsList.streams.map((s) => s.roomName),
      [authPrivate.stream.roomName],
      'Guest with invite grant sees ONLY the authorized private live, never host friends live',
    );

    const guestOnAliceFriendsLive = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(friendsStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: guestViewerCookie,
        },
        body: JSON.stringify({ viewerName: 'Convidado Sem Conta' }),
      },
    );
    assert.equal(guestOnAliceFriendsLive.status, 401);

    // Connect guest viewer on P2P WS & SSE
    const guestSse = createSseCollector(`${baseUrl}/api/streams/events`, {
      Cookie: guestViewerCookie,
    });
    await guestSse.ready;
    const guestP2pViewer = await connectP2pWs(
      wsBaseUrl,
      authPrivate.stream.roomName,
      guestJoin.p2p.channelId,
      guestJoin.p2p.peerId,
      guestJoin.p2p.signalingToken,
    );

    // =========================================================================
    // SCENARIO 5: Authenticated user (Charlie, non-friend) watches Alice's private live with code
    // =========================================================================
    const charlieRedeemRes = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TOK_CHARLIE}`,
      },
      body: JSON.stringify({
        inviteCode: authPrivate.inviteCode,
        viewerName: 'Charlie VisitanteConta',
      }),
    });
    assert.equal(charlieRedeemRes.status, 200);
    const charlieJoin = (await charlieRedeemRes.json()) as JoinStreamResponse;
    assert.equal(charlieJoin.stream.roomName, authPrivate.stream.roomName);
    assert.ok(charlieJoin.p2p?.signalingToken);

    const charlieP2pViewer = await connectP2pWs(
      wsBaseUrl,
      authPrivate.stream.roomName,
      charlieJoin.p2p.channelId,
      charlieJoin.p2p.peerId,
      charlieJoin.p2p.signalingToken,
    );

    // =========================================================================
    // SCENARIO 10: Real-time connected viewers list & reconnect handling
    // =========================================================================
    const hbRes1 = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivate.stream.roomName)}/heartbeat`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_ALICE}`,
        },
        body: JSON.stringify({
          hostSecret: authPrivate.hostSecret,
          viewerCount: 2,
        }),
      },
    );
    assert.equal(hbRes1.status, 200);
    const hbData1 = (await hbRes1.json()) as StreamHeartbeatResponse;
    const viewers1 = hbData1.connectedViewers ?? [];
    assert.equal(viewers1.length, 2);
    const viewerTypes = new Set(viewers1.map((v) => v.principalType));
    assert.deepEqual(viewerTypes, new Set(['guest', 'user']));
    assert.ok(
      viewers1.some(
        (v) =>
          v.principalType === 'guest' && /^Convidado #[A-F0-9]{4}$/.test(v.displayName),
      ),
    );
    assert.ok(
      viewers1.some(
        (v) =>
          v.principalType === 'user' && v.displayName === 'Charlie VisitanteConta',
      ),
    );
    // Ensure connectedViewers never leaks private account emails or raw userIds
    const viewersJson = JSON.stringify(viewers1);
    assert.equal(viewersJson.includes('charlie@example.com'), false);
    assert.equal(viewersJson.includes('user-charlie-3'), false);

    // Disconnect Charlie WS -> verify connectedViewers drops to 1, then reconnect Charlie -> back to 2
    charlieP2pViewer.ws.close();
    await charlieP2pViewer.closeEvent;
    await new Promise((r) => setTimeout(r, 80));

    const hbResAfterLeave = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivate.stream.roomName)}/heartbeat`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_ALICE}`,
        },
        body: JSON.stringify({ hostSecret: authPrivate.hostSecret }),
      },
    );
    const hbAfterLeave = (await hbResAfterLeave.json()) as StreamHeartbeatResponse;
    const viewersAfterLeave = hbAfterLeave.connectedViewers ?? [];
    assert.equal(viewersAfterLeave.length, 1);
    assert.equal(viewersAfterLeave[0]?.principalType, 'guest');

    // Charlie reconnects via roomName join (already has valid grant)
    const charlieRejoinRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivate.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_CHARLIE}`,
        },
        body: JSON.stringify({ viewerName: 'Charlie VisitanteConta' }),
      },
    );
    assert.equal(charlieRejoinRes.status, 200);
    const charlieRejoin = (await charlieRejoinRes.json()) as JoinStreamResponse;
    const charlieP2pViewer2 = await connectP2pWs(
      wsBaseUrl,
      authPrivate.stream.roomName,
      charlieRejoin.p2p!.channelId,
      charlieRejoin.p2p!.peerId,
      charlieRejoin.p2p!.signalingToken,
    );

    const hbResAfterReconnect = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivate.stream.roomName)}/heartbeat`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_ALICE}`,
        },
        body: JSON.stringify({ hostSecret: authPrivate.hostSecret }),
      },
    );
    const hbAfterReconnect = (await hbResAfterReconnect.json()) as StreamHeartbeatResponse;
    assert.equal((hbAfterReconnect.connectedViewers ?? []).length, 2);

    // Cross-host security: Charlie (another authenticated user) CANNOT revoke Alice's invite
    const charlieRevokeAttempt = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivate.stream.roomName)}/invite/revoke`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_CHARLIE}`,
        },
        body: JSON.stringify({ hostSecret: authPrivate.hostSecret }),
      },
    );
    assert.equal(charlieRevokeAttempt.status, 403);

    // =========================================================================
    // SCENARIO 8: Regenerate invite code invalidates old code & evicts old viewers
    // =========================================================================
    const oldCode = authPrivate.inviteCode!;
    const regenRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivate.stream.roomName)}/invite/regenerate`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_ALICE}`,
        },
        body: JSON.stringify({
          hostSecret: authPrivate.hostSecret,
          inviteExpiresInMinutes: 30,
        }),
      },
    );
    assert.equal(regenRes.status, 200);
    const regenData = (await regenRes.json()) as {
      inviteCode: string;
      inviteExpiresAt: number | null;
    };
    assert.notEqual(regenData.inviteCode, oldCode);
    assert.match(regenData.inviteCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.ok(regenData.inviteExpiresAt && regenData.inviteExpiresAt > Date.now());

    // Both active viewers from version 1 MUST be disconnected immediately (WS 4003)
    const [guestClose1, charlieClose1] = await withTimeout(
      Promise.all([guestP2pViewer.closeEvent, charlieP2pViewer2.closeEvent]),
      4000,
      'eviction WS close on regenerate',
    );
    assert.equal(guestClose1.code, 4003);
    assert.equal(charlieClose1.code, 4003);

    // Old code MUST fail (404)
    const oldCodeAttempt = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteCode: oldCode, viewerName: 'Late Guest' }),
    });
    assert.equal(oldCodeAttempt.status, 404);

    // New code MUST succeed for guest viewer
    const guestNewCodeRes = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: guestViewerCookie,
      },
      body: JSON.stringify({
        inviteCode: regenData.inviteCode,
        viewerName: 'Convidado v2',
      }),
    });
    assert.equal(guestNewCodeRes.status, 200);
    const guestNewJoin = (await guestNewCodeRes.json()) as JoinStreamResponse;
    const guestP2pViewer2 = await connectP2pWs(
      wsBaseUrl,
      authPrivate.stream.roomName,
      guestNewJoin.p2p!.channelId,
      guestNewJoin.p2p!.peerId,
      guestNewJoin.p2p!.signalingToken,
    );

    // =========================================================================
    // SCENARIO 7: Revoke invite code disconnects active viewers & blocks rejoin
    // =========================================================================
    const revokeRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivate.stream.roomName)}/invite/revoke`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_ALICE}`,
        },
        body: JSON.stringify({ hostSecret: authPrivate.hostSecret }),
      },
    );
    assert.equal(revokeRes.status, 200);

    const guestClose2 = await withTimeout(
      guestP2pViewer2.closeEvent,
      4000,
      'eviction WS close on revoke',
    );
    assert.equal(guestClose2.code, 4003);

    await waitForCondition(
      () =>
        guestSse.events.some(
          (ev) =>
            ev.type === 'stream:revoked' &&
            ev.roomName === authPrivate.stream.roomName,
        ),
      2000,
      'guest SSE stream:revoked event',
    );

    const revokedCodeAttempt = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestViewerCookie },
      body: JSON.stringify({ inviteCode: regenData.inviteCode }),
    });
    assert.equal(revokedCodeAttempt.status, 404);

    const revokedRoomRejoin = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivate.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: guestViewerCookie },
        body: JSON.stringify({ viewerName: 'Convidado v2' }),
      },
    );
    assert.equal(revokedRoomRejoin.status, 403);

    // =========================================================================
    // SCENARIO 9: Host ends private live with connected viewers -> immediate disconnect
    // =========================================================================
    const regenForEndRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivate.stream.roomName)}/invite/regenerate`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_ALICE}`,
        },
        body: JSON.stringify({ hostSecret: authPrivate.hostSecret }),
      },
    );
    const regenForEnd = (await regenForEndRes.json()) as { inviteCode: string };
    const guestJoin3Res = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: guestViewerCookie },
      body: JSON.stringify({
        inviteCode: regenForEnd.inviteCode,
        viewerName: 'Convidado Final',
      }),
    });
    assert.equal(guestJoin3Res.status, 200);
    const guestJoin3 = (await guestJoin3Res.json()) as JoinStreamResponse;
    const guestP2pViewer3 = await connectP2pWs(
      wsBaseUrl,
      authPrivate.stream.roomName,
      guestJoin3.p2p!.channelId,
      guestJoin3.p2p!.peerId,
      guestJoin3.p2p!.signalingToken,
    );

    const endPrivateRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(authPrivate.stream.roomName)}/end`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_ALICE}`,
        },
        body: JSON.stringify({ hostSecret: authPrivate.hostSecret }),
      },
    );
    assert.equal(endPrivateRes.status, 200);

    const guestCloseEnd = await withTimeout(
      guestP2pViewer3.closeEvent,
      4000,
      'viewer WS close on host end',
    );
    assert.equal(
      guestCloseEnd.code,
      4004,
      'Active P2P viewer must be disconnected when host ends stream',
    );
    assert.ok(
      guestP2pViewer3.messages.some(
        (m) =>
          m.type === 'p2p:signal' &&
          typeof m.envelope === 'object' &&
          m.envelope !== null &&
          (m.envelope as Record<string, unknown>).kind === 'room-ended',
      ),
      'Viewer must receive room-ended signal on host end',
    );
    aliceP2pHost.ws.close();
    await withTimeout(aliceP2pHost.closeEvent, 3000, 'host WS close');

    await waitForCondition(
      () =>
        guestSse.events.some(
          (ev) =>
            ev.type === 'stream:ended' &&
            ev.roomName === authPrivate.stream.roomName,
        ),
      2000,
      'guest SSE stream:ended event',
    );

    const afterEndJoin = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteCode: regenForEnd.inviteCode }),
    });
    assert.equal(afterEndJoin.status, 404);
    await guestSse.close();

    // =========================================================================
    // SCENARIO 2 (LiveKit path) + LiveKit viewer eviction on end
    // =========================================================================
    const lkPrivateStartRes = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TOK_ALICE}`,
      },
      body: JSON.stringify({
        title: 'Live Privada LiveKit da Alice',
        hostName: 'Alice Host',
        quality: '1080p',
        fps: 60,
        preferredTransport: 'livekit',
      }),
    });
    assert.equal(lkPrivateStartRes.status, 201);
    const lkPrivate = (await lkPrivateStartRes.json()) as StartStreamResponse;
    assert.equal(lkPrivate.transport, 'livekit');
    assert.ok(lkPrivate.token && lkPrivate.wsUrl);
    await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(lkPrivate.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_ALICE}`,
        },
        body: JSON.stringify({ hostSecret: lkPrivate.hostSecret }),
      },
    );
    const lkGuestJoinRes = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        inviteCode: lkPrivate.inviteCode,
        viewerName: 'Guest LiveKit',
      }),
    });
    assert.equal(lkGuestJoinRes.status, 200);
    const lkGuestJoin = (await lkGuestJoinRes.json()) as JoinStreamResponse;
    assert.equal(lkGuestJoin.transport, 'livekit');
    assert.ok(lkGuestJoin.token && lkGuestJoin.wsUrl);

    await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(lkPrivate.stream.roomName)}/end`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_ALICE}`,
        },
        body: JSON.stringify({ hostSecret: lkPrivate.hostSecret }),
      },
    );
    assert.ok(
      removedLiveKitParticipants.some(
        (entry) => entry.roomName === lkPrivate.stream.roomName,
      ),
      'Ending a LiveKit private live must evict active LiveKit viewers',
    );

    // =========================================================================
    // SCENARIO 3: Unauthenticated visitor creates private live (fully preserved)
    // =========================================================================
    const visitorStartRes = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Live Privada de Visitante',
        hostName: 'Visitante Anônimo',
        preferredTransport: 'p2p',
      }),
    });
    assert.equal(visitorStartRes.status, 201);
    const visitorHostCookie = extractCookie(visitorStartRes, GUEST_STREAM_COOKIE_NAME);
    assert.ok(
      visitorHostCookie,
      'Unauthenticated visitor host MUST still receive HttpOnly guest session cookie',
    );
    const visitorStream = (await visitorStartRes.json()) as StartStreamResponse;
    assert.equal(visitorStream.stream.streamMode, 'guest-private');
    assert.ok(visitorStream.inviteCode);

    // Unauthenticated visitor still CANNOT create friends live
    const visitorFriendsAttempt = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: visitorHostCookie },
      body: JSON.stringify({ title: 'Não permitido' }),
    });
    assert.equal(visitorFriendsAttempt.status, 401);

    // Clean up visitor stream
    const visitorEndRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(visitorStream.stream.roomName)}/end`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: visitorHostCookie },
        body: JSON.stringify({ hostSecret: visitorStream.hostSecret }),
      },
    );
    assert.equal(visitorEndRes.status, 200);

    // =========================================================================
    // SCENARIO 12: Friends live stayed alive & healthy the entire time; Bob joins & unfriend revokes
    // =========================================================================
    const bobFriendsJoin = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(friendsStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_BOB}`,
        },
        body: JSON.stringify({ viewerName: 'Bob Amigo' }),
      },
    );
    assert.equal(bobFriendsJoin.status, 200);

    // Unfriend Bob -> verify immediate revocation on friends live
    aliceBobFriends = false;
    const unfriendRevokeRes = await fetch(`${baseUrl}/api/streams/revoke-access`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${TOK_ALICE}`,
      },
      body: JSON.stringify({ otherUserId: 'user-bob-2' }),
    });
    assert.equal(unfriendRevokeRes.status, 200);
    assert.ok(
      removedLiveKitParticipants.some(
        (entry) => entry.roomName === friendsStart.stream.roomName,
      ),
    );

    await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(friendsStart.stream.roomName)}/end`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TOK_ALICE}`,
        },
        body: JSON.stringify({ hostSecret: friendsStart.hostSecret }),
      },
    );

    // Brute-force protection on join-by-invite returns 429 after repeated invalid attempts
    let saw429 = false;
    for (let i = 0; i < 16; i += 1) {
      const badRes = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteCode: 'AAAA-BBBB-CCCC' }),
      });
      if (badRes.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(
      saw429,
      true,
      'Repeated invalid invite attempts must trigger HTTP 429 rate limiting',
    );
  } finally {
    await Promise.all([bobSse.close(), charlieSse.close()]);
    setSupabaseVerifierOverride(null);
    setStreamFriendshipVerifierOverride(null);
    await close();
    globalThis.fetch = prevFetch;
    if (prevLkUrl === undefined) delete process.env.LIVEKIT_URL;
    else process.env.LIVEKIT_URL = prevLkUrl;
    if (prevLkKey === undefined) delete process.env.LIVEKIT_API_KEY;
    else process.env.LIVEKIT_API_KEY = prevLkKey;
    if (prevLkSecret === undefined) delete process.env.LIVEKIT_API_SECRET;
    else process.env.LIVEKIT_API_SECRET = prevLkSecret;
    if (prevCfId === undefined) delete process.env.CLOUDFLARE_TURN_KEY_ID;
    else process.env.CLOUDFLARE_TURN_KEY_ID = prevCfId;
    if (prevCfToken === undefined) delete process.env.CLOUDFLARE_TURN_API_TOKEN;
    else process.env.CLOUDFLARE_TURN_API_TOKEN = prevCfToken;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('BroadcastView UI exposes both Friends and Private-by-Code options for authenticated users plus invite & viewer controls', () => {
  const broadcastSrc = fs.readFileSync(
    path.resolve('src/views/BroadcastView.tsx'),
    'utf8',
  );
  assert.ok(broadcastSrc.includes('Modalidade da transmissão'));
  assert.ok(broadcastSrc.includes('Live para amigos'));
  assert.ok(broadcastSrc.includes('Live privada por código'));
  assert.ok(broadcastSrc.includes('Compartilhar convite'));
  assert.ok(broadcastSrc.includes('Espectadores conectados'));
  assert.ok(broadcastSrc.includes('Gerar novo convite'));
  assert.ok(broadcastSrc.includes('Revogar convite'));
});
