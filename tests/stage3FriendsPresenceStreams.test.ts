import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  PRESENCE_EXPIRATION_MS,
  PRESENCE_HEARTBEAT_INTERVAL_MS,
  createPresenceHeartbeatController,
  evaluateFriendPresence,
  isPresenceOnline,
  parsePresenceTimestampMs,
  resolveEffectivePresenceFromTimestamp,
} from '../src/lib/presenceHeartbeat.ts';
import { resolveEffectivePresenceFromRow } from '../src/lib/supabaseData.ts';
import {
  findActiveStreamForFriend,
  isFriendStreamEligibleForBadge,
  mapActiveFriendStreamsByHost,
} from '../src/lib/friendStreams.ts';
import type { PublicStream, StreamServerEvent } from '../src/shared/types.ts';

function extractCookieHeader(res: Response): string {
  const getSetCookie = (
    res.headers as Headers & { getSetCookie?: () => string[] }
  ).getSetCookie;
  const rawList =
    typeof getSetCookie === 'function'
      ? getSetCookie.call(res.headers)
      : [res.headers.get('set-cookie') || ''].filter(Boolean);
  return rawList
    .map((c) => c.split(';')[0]?.trim())
    .filter(Boolean)
    .join('; ');
}

function mergeCookies(existing: string, incoming: string): string {
  const map = new Map<string, string>();
  for (const part of `${existing}; ${incoming}`.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    map.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

interface SseCollector {
  events: StreamServerEvent[];
  close: () => void;
}

async function openSse(
  baseUrl: string,
  headers: Record<string, string>,
): Promise<SseCollector> {
  const controller = new AbortController();
  const events: StreamServerEvent[] = [];
  const res = await fetch(`${baseUrl}/api/streams/events`, {
    method: 'GET',
    headers: { Accept: 'text/event-stream', ...headers },
    signal: controller.signal,
  });
  assert.equal(res.status, 200, `Expected SSE 200, got ${res.status}`);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  void (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf('\n\n');
        while (idx !== -1) {
          const chunk = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          for (const line of chunk.split('\n')) {
            if (line.startsWith('data:')) {
              const raw = line.slice(5).trim();
              if (!raw) continue;
              try {
                events.push(JSON.parse(raw) as StreamServerEvent);
              } catch {
                // ignore malformed chunk
              }
            }
          }
          idx = buffer.indexOf('\n\n');
        }
      }
    } catch {
      // closed
    }
  })();

  return {
    events,
    close: () => controller.abort(),
  };
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3000,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

const TRUSTED_JSON = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'BlackStream',
};

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

async function main() {
  console.log('\nBLACK STREAM — Etapa 3: Amigos, Presença, Heartbeat, Ao Vivo e Convites\n');

  // =========================================================================
  // PART A — Unit tests for Presence, Heartbeat, Live Badge, and Source Guards
  // =========================================================================

  await test('5 & 6. Presence fail-closed on missing/invalid/expired last_seen_at & consistent isOnline', () => {
    const now = 1_700_000_000_000;
    const visiblePrivacy = {
      profileVisibility: 'everyone' as const,
      allowDirectMessages: 'friends' as const,
      friendsListVisibility: 'friends' as const,
      allowFriendRequests: 'everyone' as const,
      showActivityStatus: true,
    };
    const hiddenPrivacy = { ...visiblePrivacy, showActivityStatus: false };

    // Fresh confirmations
    assert.equal(
      resolveEffectivePresenceFromTimestamp('online', true, now - 60_000, now),
      'online',
    );
    assert.equal(
      resolveEffectivePresenceFromTimestamp('busy', true, now - 60_000, now),
      'busy',
    );
    assert.equal(
      resolveEffectivePresenceFromTimestamp('away', true, now - 60_000, now),
      'away',
    );
    assert.equal(isPresenceOnline('online'), true);
    assert.equal(isPresenceOnline('busy'), true);
    assert.equal(isPresenceOnline('away'), true);
    assert.equal(isPresenceOnline('offline'), false);

    // Missing / null / NaN / 0 timestamps MUST fail closed to offline (never false online)
    assert.equal(parsePresenceTimestampMs(null), null);
    assert.equal(parsePresenceTimestampMs(undefined), null);
    assert.equal(parsePresenceTimestampMs('not-a-date'), null);
    assert.equal(
      resolveEffectivePresenceFromRow('online', visiblePrivacy, null, now),
      'offline',
    );
    assert.equal(
      resolveEffectivePresenceFromRow('online', visiblePrivacy, undefined, now),
      'offline',
    );
    assert.equal(
      resolveEffectivePresenceFromRow('online', visiblePrivacy, Number.NaN, now),
      'offline',
    );
    assert.equal(
      resolveEffectivePresenceFromRow('online', visiblePrivacy, 0, now),
      'offline',
    );

    // Real presence expiration after 10 minutes
    assert.equal(
      resolveEffectivePresenceFromRow(
        'online',
        visiblePrivacy,
        now - PRESENCE_EXPIRATION_MS - 1,
        now,
      ),
      'offline',
    );
    assert.equal(
      resolveEffectivePresenceFromRow(
        'online',
        visiblePrivacy,
        now - PRESENCE_EXPIRATION_MS + 1000,
        now,
      ),
      'online',
    );

    // Privacy & invisible respected
    assert.equal(
      resolveEffectivePresenceFromRow('online', hiddenPrivacy, now - 1000, now),
      'offline',
    );
    assert.equal(
      resolveEffectivePresenceFromRow('invisible', visiblePrivacy, now - 1000, now),
      'offline',
    );

    // Client-side friend card re-evaluation transitions stale online -> offline automatically
    const freshFriend = evaluateFriendPresence(
      { presenceStatus: 'online', isOnline: true, lastSeenAt: now - 120_000 },
      null,
      now,
    );
    assert.equal(freshFriend.effectivePresence, 'online');
    assert.equal(freshFriend.isOnline, true);

    const expiredFriend = evaluateFriendPresence(
      {
        presenceStatus: 'online',
        isOnline: true,
        lastSeenAt: now - PRESENCE_EXPIRATION_MS - 5_000,
      },
      null,
      now,
    );
    assert.equal(expiredFriend.effectivePresence, 'offline');
    assert.equal(expiredFriend.isOnline, false);

    const expiredLiveOverride = evaluateFriendPresence(
      { presenceStatus: 'online', isOnline: true, lastSeenAt: now - 1000 },
      {
        effectivePresence: 'online',
        isOnline: true,
        lastSeenAt: now - PRESENCE_EXPIRATION_MS - 10_000,
      },
      now,
    );
    assert.equal(expiredLiveOverride.effectivePresence, 'offline');
  });

  await test('5 & 16. Heartbeat controller: 3.5m interval, throttle, transient failure resilience & offline/online reconnect', async () => {
    assert.ok(
      PRESENCE_HEARTBEAT_INTERVAL_MS >= 180_000 &&
        PRESENCE_HEARTBEAT_INTERVAL_MS <= 240_000,
      `Heartbeat interval should be 3-4 min, got ${PRESENCE_HEARTBEAT_INTERVAL_MS}`,
    );

    let fakeNow = 1_700_000_000_000;
    let online = true;
    let visibleStatusAllowed = true;
    let shouldFailNext = false;
    let activity: 'streaming' | 'active' | 'background' = 'active';
    const beats: Array<{ reason: string; activityState: string }> = [];

    const controller = createPresenceHeartbeatController({
      intervalMs: 60_000,
      minGapMs: 45_000,
      now: () => fakeNow,
      isNetworkOnline: () => online,
      canSend: () => visibleStatusAllowed,
      getActivityState: () => activity,
      sendBeat: async (ctx) => {
        if (shouldFailNext) {
          shouldFailNext = false;
          throw new Error('transient network timeout');
        }
        beats.push({ reason: ctx.reason, activityState: ctx.activityState });
        return true;
      },
    });

    controller.start();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(beats.length, 1);
    assert.equal(beats[0].reason, 'startup');
    assert.equal(beats[0].activityState, 'active');

    // Rapid resume within throttle gap must NOT spam backend
    fakeNow += 10_000;
    const throttled = await controller.trigger('resume');
    assert.equal(throttled, false);
    assert.equal(beats.length, 1);

    // Stream confirmation bypasses throttle and records 'streaming' activity
    activity = 'streaming';
    const streamBeat = await controller.trigger('stream-confirmed', { force: true });
    assert.equal(streamBeat, true);
    assert.equal(beats.length, 2);
    assert.equal(beats[1].reason, 'stream-confirmed');
    assert.equal(beats[1].activityState, 'streaming');

    // Single transient failure does not stop controller or throw
    fakeNow += 60_000;
    shouldFailNext = true;
    const failedBeat = await controller.trigger('interval');
    assert.equal(failedBeat, false);
    assert.equal(controller.getStats().consecutiveFailures, 1);
    assert.equal(controller.getStats().running, true);

    // Next beat succeeds and resets consecutiveFailures
    fakeNow += 60_000;
    const recoveredBeat = await controller.trigger('interval');
    assert.equal(recoveredBeat, true);
    assert.equal(controller.getStats().consecutiveFailures, 0);

    // Offline network skips cleanly; coming back online triggers forced reconnect beat
    online = false;
    assert.equal(await controller.trigger('reconnect', { force: true }), false);
    online = true;
    assert.equal(await controller.trigger('reconnect', { force: true }), true);
    assert.equal(beats[beats.length - 1].reason, 'reconnect');

    // Invisible / disabled activity skips writes completely
    visibleStatusAllowed = false;
    fakeNow += 120_000;
    assert.equal(await controller.trigger('interval'), false);

    controller.stop();
  });

  await test('8 & 9. Friend stream badge mapping only matches active confirmed friends-mode streams', () => {
    const friendsStream: PublicStream = {
      roomName: 'bs-room-1',
      title: 'Jogando Ranked',
      hostName: 'Alice',
      hostUserId: 'user-alice',
      quality: '1080p',
      fps: 60,
      actualWidth: 1920,
      actualHeight: 1080,
      actualFps: 60,
      hasTabAudio: true,
      displaySurface: 'window',
      viewerCount: 2,
      startedAt: 1000,
      streamMode: 'friends',
      isPrivate: false,
    };
    const guestPrivateStream: PublicStream = {
      ...friendsStream,
      roomName: 'bsg-private-1',
      hostUserId: 'user-bob',
      streamMode: 'guest-private',
      isPrivate: true,
    };
    const privateFriendsStream: PublicStream = {
      ...friendsStream,
      roomName: 'bs-priv-2',
      hostUserId: 'user-carol',
      streamMode: 'friends',
      isPrivate: true,
    };

    assert.equal(isFriendStreamEligibleForBadge(friendsStream), true);
    assert.equal(isFriendStreamEligibleForBadge(guestPrivateStream), false);
    assert.equal(isFriendStreamEligibleForBadge(privateFriendsStream), false);

    const byHost = mapActiveFriendStreamsByHost([
      friendsStream,
      guestPrivateStream,
      privateFriendsStream,
    ]);
    assert.equal(byHost.size, 1);
    assert.equal(byHost.get('user-alice')?.roomName, 'bs-room-1');
    assert.equal(findActiveStreamForFriend('user-alice', [friendsStream])?.roomName, 'bs-room-1');
    assert.equal(findActiveStreamForFriend('user-alice', []), null);
  });

  await test('11. BroadcastView never discloses private invite code before confirmStreamLive on Web OR Desktop', () => {
    const broadcastSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/views/BroadcastView.tsx'),
      'utf8',
    );
    // Ensure the old premature `!isDesktopApp` reveal branch is completely gone
    assert.equal(
      broadcastSrc.includes('if (!isDesktopApp) {\n          setPrivateAccessCode(resolvedPrivateCode);'),
      false,
      'BroadcastView must NOT reveal privateAccessCode prematurely on Web before confirmStreamLive()',
    );
    const startIdx = broadcastSrc.indexOf('async function startBroadcastWithCapture');
    assert.ok(startIdx > 0, 'startBroadcastWithCapture must exist');
    const fnSlice = broadcastSrc.slice(startIdx, startIdx + 10_000);
    const publishP2pIdx = fnSlice.indexOf('await connectAndPublishP2P(');
    const publishLkIdx = fnSlice.indexOf('await connectAndPublishToRoom(');
    const revealIdx = fnSlice.indexOf('setPrivateAccessCode(resolvedPrivateCode)');
    assert.ok(publishP2pIdx > 0 && publishLkIdx > 0 && revealIdx > 0);
    assert.ok(
      revealIdx > publishP2pIdx && revealIdx > publishLkIdx,
      'setPrivateAccessCode(resolvedPrivateCode) must occur strictly AFTER publish/confirm for both Web and Desktop',
    );
    assert.ok(
      broadcastSrc.includes("notifyPresenceHeartbeat('stream-confirmed'"),
      'BroadcastView must trigger presence heartbeat upon stream confirmation',
    );
  });

  // =========================================================================
  // PART B — Real Server Integration Tests (All 17 Scenarios End-to-End)
  // =========================================================================

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-stage3-'));
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  const prevLkUrl = process.env.LIVEKIT_URL;
  const prevLkKey = process.env.LIVEKIT_API_KEY;
  const prevLkSecret = process.env.LIVEKIT_API_SECRET;
  delete process.env.LIVEKIT_URL;
  delete process.env.LIVEKIT_API_KEY;
  delete process.env.LIVEKIT_API_SECRET;

  const { createAppServer } = await import('../server.ts');
  const { httpServer, close } = await createAppServer({
    port: 0,
    dataDir: tmpDir,
    skipVite: true,
    disableReconcileTimer: true,
  });

  const addr = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function registerUser(name: string, email: string, password: string) {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: TRUSTED_JSON,
      body: JSON.stringify({ name, email, password, keepSignedIn: true }),
    });
    assert.equal(res.status, 201, `Register ${email} failed (${res.status})`);
    const cookie = extractCookieHeader(res);
    const data = (await res.json()) as {
      user: { id: string; name: string; username: string };
    };
    return { user: data.user, cookie };
  }

  try {
    const alice = await registerUser('Alice Host', 'alice@stage3.test', 'StrongPass123!');
    const bob = await registerUser('Bob Friend', 'bob@stage3.test', 'StrongPass123!');
    const carol = await registerUser('Carol Outsider', 'carol@stage3.test', 'StrongPass123!');
    const dave = await registerUser('Dave Blocked', 'dave@stage3.test', 'StrongPass123!');

    // Extract Bob's raw session cookie value to also test Desktop Bearer/Header parity (Scenario 17)
    const bobSessionToken =
      bob.cookie.match(/bs_session=([^;]+)/)?.[1] ?? '';
    assert.ok(bobSessionToken.length > 10, 'Session token should be issued');

    // Scenario 1, 2, 4: Send, decline, cancel, strict pending vs accepted separation, and privacy block
    await test('2 & 4. Decline and cancel friend requests cleanly without creating accepted friendship', async () => {
      // Alice -> Bob request
      const reqRes = await fetch(`${baseUrl}/api/friends/request`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
        body: JSON.stringify({ targetUserId: bob.user.id }),
      });
      assert.equal(reqRes.status, 200);
      const aliceSnap1 = (await reqRes.json()) as {
        friends: Array<{ id: string }>;
        outgoingRequests: Array<{ id: string; toUserId: string }>;
      };
      assert.equal(aliceSnap1.friends.length, 0, 'Pending request must NOT appear in accepted friends');
      assert.equal(aliceSnap1.outgoingRequests.length, 1);
      const req1Id = aliceSnap1.outgoingRequests[0].id;

      // Bob sees incoming request, still NOT in accepted friends
      const bobSnap1Res = await fetch(`${baseUrl}/api/friends`, {
        headers: { Cookie: bob.cookie },
      });
      const bobSnap1 = (await bobSnap1Res.json()) as {
        friends: Array<{ id: string }>;
        incomingRequests: Array<{ id: string; fromUserId: string }>;
      };
      assert.equal(bobSnap1.friends.length, 0);
      assert.equal(bobSnap1.incomingRequests.length, 1);

      // Bob declines request -> removed from both, no friendship created
      const declineRes = await fetch(`${baseUrl}/api/friends/respond`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: bob.cookie },
        body: JSON.stringify({ requestId: req1Id, action: 'decline' }),
      });
      assert.equal(declineRes.status, 200);
      const bobAfterDecline = (await declineRes.json()) as {
        friends: Array<{ id: string }>;
        incomingRequests: Array<{ id: string }>;
      };
      assert.equal(bobAfterDecline.friends.length, 0);
      assert.equal(bobAfterDecline.incomingRequests.length, 0);

      // Alice sends again, then cancels before Bob responds
      const req2Res = await fetch(`${baseUrl}/api/friends/request`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
        body: JSON.stringify({ targetUserId: bob.user.id }),
      });
      const req2Snap = (await req2Res.json()) as {
        outgoingRequests: Array<{ id: string }>;
      };
      const req2Id = req2Snap.outgoingRequests[0].id;

      const cancelRes = await fetch(`${baseUrl}/api/friends/respond`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
        body: JSON.stringify({ requestId: req2Id, action: 'cancel' }),
      });
      assert.equal(cancelRes.status, 200);
      const aliceAfterCancel = (await cancelRes.json()) as {
        friends: Array<{ id: string }>;
        outgoingRequests: Array<{ id: string }>;
      };
      assert.equal(aliceAfterCancel.friends.length, 0);
      assert.equal(aliceAfterCancel.outgoingRequests.length, 0);
    });

    await test('1 & 15. Privacy block (allowFriendRequests=nobody), self-add block, and non-existent user error', async () => {
      // Dave disables friend requests
      const privRes = await fetch(`${baseUrl}/api/auth/profile`, {
        method: 'PUT',
        headers: { ...TRUSTED_JSON, Cookie: dave.cookie },
        body: JSON.stringify({
          privacy: {
            profileVisibility: 'friends',
            allowDirectMessages: 'friends',
            friendsListVisibility: 'friends',
            allowFriendRequests: 'nobody',
            showActivityStatus: true,
          },
        }),
      });
      assert.equal(privRes.status, 200);

      const blockedReq = await fetch(`${baseUrl}/api/friends/request`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
        body: JSON.stringify({ targetUserId: dave.user.id }),
      });
      assert.equal(blockedReq.status, 403);

      const selfReq = await fetch(`${baseUrl}/api/friends/request`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
        body: JSON.stringify({ targetUserId: alice.user.id }),
      });
      assert.equal(selfReq.status, 400);

      const ghostReq = await fetch(`${baseUrl}/api/friends/request`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
        body: JSON.stringify({ targetUserId: 'non-existent-user-id' }),
      });
      assert.equal(ghostReq.status, 400);
    });

    await test('4 & 15. Pending friend request NEVER grants access to friends-only streams', async () => {
      // Alice sends pending request to Carol (not accepted)
      const reqRes = await fetch(`${baseUrl}/api/friends/request`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
        body: JSON.stringify({ targetUserId: carol.user.id }),
      });
      assert.equal(reqRes.status, 200);

      // Alice starts and confirms a friends-mode stream
      const startRes = await fetch(`${baseUrl}/api/streams/start`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
        body: JSON.stringify({
          title: 'Live de Teste Pendente',
          quality: '1080p',
          fps: 60,
          preferredTransport: 'p2p',
        }),
      });
      assert.equal(startRes.status, 201);
      const started = (await startRes.json()) as {
        stream: PublicStream;
        hostSecret: string;
      };

      // Before confirm: NOT visible even to Alice
      const preConfirm = await fetch(`${baseUrl}/api/streams`, {
        headers: { Cookie: alice.cookie },
      });
      const preConfirmBody = (await preConfirm.json()) as { streams: PublicStream[] };
      assert.equal(preConfirmBody.streams.length, 0);

      // Confirm stream live
      const confirmRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/confirm`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: alice.cookie,
            'X-Host-Secret': started.hostSecret,
          },
          body: JSON.stringify({ actualWidth: 1920, actualHeight: 1080, actualFps: 60 }),
        },
      );
      assert.equal(confirmRes.status, 200);

      // Carol (pending request only!) sees ZERO streams and gets 403 on direct join
      const carolStreamsRes = await fetch(`${baseUrl}/api/streams`, {
        headers: { Cookie: carol.cookie },
      });
      const carolStreams = (await carolStreamsRes.json()) as { streams: PublicStream[] };
      assert.equal(carolStreams.streams.length, 0);

      const carolJoinRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/join`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: carol.cookie },
          body: JSON.stringify({}),
        },
      );
      assert.equal(carolJoinRes.status, 403);

      // Unauthenticated visitor gets 401 on friends-mode join
      const anonJoinRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/join`,
        {
          method: 'POST',
          headers: TRUSTED_JSON,
          body: JSON.stringify({}),
        },
      );
      assert.equal(anonJoinRes.status, 401);

      // End Alice's test stream
      await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/end`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: alice.cookie,
            'X-Host-Secret': started.hostSecret,
          },
          body: JSON.stringify({}),
        },
      );
    });

    await test('1, 5, 6 & 17. Accept friendship, presence heartbeat, offline marking & Desktop/Site sync', async () => {
      // Alice sends request to Bob (Web Cookie)
      const sendRes = await fetch(`${baseUrl}/api/friends/request`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
        body: JSON.stringify({ targetUserId: bob.user.id }),
      });
      const sendSnap = (await sendRes.json()) as {
        outgoingRequests: Array<{ id: string; toUserId: string }>;
      };
      const bobReq = sendSnap.outgoingRequests.find(
        (r) => r.toUserId === bob.user.id,
      );
      assert.ok(bobReq, 'Outgoing request to Bob should exist');
      const reqId = bobReq.id;

      // Bob accepts from Desktop-style Bearer token auth
      const acceptRes = await fetch(`${baseUrl}/api/friends/respond`, {
        method: 'POST',
        headers: {
          ...TRUSTED_JSON,
          Authorization: `Bearer ${bobSessionToken}`,
        },
        body: JSON.stringify({ requestId: reqId, action: 'accept' }),
      });
      assert.equal(acceptRes.status, 200);
      const bobSnap = (await acceptRes.json()) as {
        friends: Array<{ id: string; isOnline: boolean; lastSeenAt?: number | null }>;
        incomingRequests: Array<{ id: string }>;
        outgoingRequests: Array<{ id: string }>;
      };
      assert.equal(bobSnap.friends.length, 1);
      assert.equal(bobSnap.friends[0].id, alice.user.id);
      assert.equal(bobSnap.incomingRequests.length, 0);
      assert.equal(bobSnap.outgoingRequests.length, 0);

      // Duplicate add after already friends -> 409
      const dupRes = await fetch(`${baseUrl}/api/friends/request`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
        body: JSON.stringify({ targetUserId: bob.user.id }),
      });
      assert.equal(dupRes.status, 409);

      // Presence heartbeat endpoint works for both Web Cookie and Desktop Bearer
      const hbRes = await fetch(`${baseUrl}/api/presence/heartbeat`, {
        method: 'POST',
        headers: {
          ...TRUSTED_JSON,
          Authorization: `Bearer ${bobSessionToken}`,
        },
        body: JSON.stringify({ activityState: 'active', reason: 'interval' }),
      });
      assert.equal(hbRes.status, 200);
      const hbBody = (await hbRes.json()) as {
        ok: boolean;
        effectivePresence: string;
        lastSeenAt: number;
      };
      assert.equal(hbBody.ok, true);
      assert.equal(hbBody.effectivePresence, 'online');
      assert.ok(hbBody.lastSeenAt > 0);

      // Explicit offline endpoint marks Bob offline for Alice immediately
      await fetch(`${baseUrl}/api/presence/offline`, {
        method: 'POST',
        headers: {
          ...TRUSTED_JSON,
          Authorization: `Bearer ${bobSessionToken}`,
        },
        body: JSON.stringify({ reason: 'logout' }),
      });
      const aliceFriendsAfterOffline = await fetch(`${baseUrl}/api/friends`, {
        headers: { Cookie: alice.cookie },
      });
      const aliceSnapOffline = (await aliceFriendsAfterOffline.json()) as {
        friends: Array<{ id: string; presenceStatus: string; isOnline: boolean }>;
      };
      assert.equal(aliceSnapOffline.friends[0].presenceStatus, 'offline');
      assert.equal(aliceSnapOffline.friends[0].isOnline, false);

      // Heartbeat restores Bob back to online
      await fetch(`${baseUrl}/api/presence/heartbeat`, {
        method: 'POST',
        headers: {
          ...TRUSTED_JSON,
          Authorization: `Bearer ${bobSessionToken}`,
        },
        body: JSON.stringify({ activityState: 'active', reason: 'reconnect' }),
      });
      const aliceFriendsBackOnline = await fetch(`${baseUrl}/api/friends`, {
        headers: { Cookie: alice.cookie },
      });
      const aliceSnapOnline = (await aliceFriendsBackOnline.json()) as {
        friends: Array<{ id: string; presenceStatus: string; isOnline: boolean }>;
      };
      assert.equal(aliceSnapOnline.friends[0].presenceStatus, 'online');
      assert.equal(aliceSnapOnline.friends[0].isOnline, true);
    });

    await test('7, 8, 9, 10 & 17. Friend starts live -> SSE Ao vivo appears -> direct join -> disappears on end', async () => {
      // Bob opens SSE stream using Desktop Bearer header
      const bobSse = await openSse(baseUrl, {
        Authorization: `Bearer ${bobSessionToken}`,
      });
      try {
        await waitFor(
          () => bobSse.events.some((e) => e.type === 'streams:snapshot'),
          2000,
          'initial SSE snapshot for Bob',
        );

        // Alice (Site Cookie) starts friends-only stream
        const startRes = await fetch(`${baseUrl}/api/streams/start`, {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
          body: JSON.stringify({
            title: 'Partida ao Vivo',
            quality: '1080p',
            fps: 60,
            preferredTransport: 'p2p',
          }),
        });
        const started = (await startRes.json()) as {
          stream: PublicStream;
          hostSecret: string;
        };

        // Confirm stream live
        const confirmRes = await fetch(
          `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/confirm`,
          {
            method: 'POST',
            headers: {
              ...TRUSTED_JSON,
              Cookie: alice.cookie,
              'X-Host-Secret': started.hostSecret,
            },
            body: JSON.stringify({ actualWidth: 1920, actualHeight: 1080, actualFps: 60 }),
          },
        );
        assert.equal(confirmRes.status, 200);

        // Bob immediately receives SSE stream:started
        await waitFor(
          () =>
            bobSse.events.some(
              (e) =>
                e.type === 'stream:started' &&
                e.stream.roomName === started.stream.roomName,
            ),
          2500,
          'Bob SSE stream:started',
        );

        // /api/streams returns Alice's stream for Bob -> friend badge resolves directly
        const bobListRes = await fetch(`${baseUrl}/api/streams`, {
          headers: { Authorization: `Bearer ${bobSessionToken}` },
        });
        const bobList = (await bobListRes.json()) as { streams: PublicStream[] };
        const liveForAlice = findActiveStreamForFriend(alice.user.id, bobList.streams);
        assert.ok(liveForAlice, 'Ao vivo indicator must resolve Alice active stream');
        assert.equal(liveForAlice.roomName, started.stream.roomName);

        // Direct watch from friends panel -> /api/streams/:roomName/join succeeds
        const joinRes = await fetch(
          `${baseUrl}/api/streams/${encodeURIComponent(liveForAlice.roomName)}/join`,
          {
            method: 'POST',
            headers: {
              ...TRUSTED_JSON,
              Authorization: `Bearer ${bobSessionToken}`,
            },
            body: JSON.stringify({}),
          },
        );
        assert.equal(joinRes.status, 200);

        // Host ends stream -> Bob receives stream:ended and Ao vivo disappears
        await fetch(
          `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/end`,
          {
            method: 'POST',
            headers: {
              ...TRUSTED_JSON,
              Cookie: alice.cookie,
              'X-Host-Secret': started.hostSecret,
            },
            body: JSON.stringify({}),
          },
        );
        await waitFor(
          () =>
            bobSse.events.some(
              (e) =>
                e.type === 'stream:ended' &&
                e.roomName === started.stream.roomName,
            ),
          2500,
          'Bob SSE stream:ended',
        );

        const afterEndRes = await fetch(`${baseUrl}/api/streams`, {
          headers: { Authorization: `Bearer ${bobSessionToken}` },
        });
        const afterEnd = (await afterEndRes.json()) as { streams: PublicStream[] };
        assert.equal(findActiveStreamForFriend(alice.user.id, afterEnd.streams), null);
      } finally {
        bobSse.close();
      }
    });

    await test('3 & 15. Removing friend immediately revokes stream visibility and access', async () => {
      const bobSse = await openSse(baseUrl, {
        Authorization: `Bearer ${bobSessionToken}`,
      });
      try {
        const startRes = await fetch(`${baseUrl}/api/streams/start`, {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
          body: JSON.stringify({
            title: 'Live Revogação Amizade',
            quality: '720p',
            fps: 60,
            preferredTransport: 'p2p',
          }),
        });
        const started = (await startRes.json()) as {
          stream: PublicStream;
          hostSecret: string;
        };
        await fetch(
          `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/confirm`,
          {
            method: 'POST',
            headers: {
              ...TRUSTED_JSON,
              Cookie: alice.cookie,
              'X-Host-Secret': started.hostSecret,
            },
            body: JSON.stringify({}),
          },
        );
        await waitFor(
          () =>
            bobSse.events.some(
              (e) =>
                e.type === 'stream:started' &&
                e.stream.roomName === started.stream.roomName,
            ),
          2500,
          'Bob receives stream before unfriend',
        );

        // Bob joins while friends
        const joinWhileFriend = await fetch(
          `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/join`,
          {
            method: 'POST',
            headers: {
              ...TRUSTED_JSON,
              Authorization: `Bearer ${bobSessionToken}`,
            },
            body: JSON.stringify({}),
          },
        );
        assert.equal(joinWhileFriend.status, 200);

        // Alice removes Bob
        const removeRes = await fetch(
          `${baseUrl}/api/friends/${encodeURIComponent(bob.user.id)}`,
          {
            method: 'DELETE',
            headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
          },
        );
        assert.equal(removeRes.status, 200);
        const afterRemove = (await removeRes.json()) as { friends: Array<{ id: string }> };
        assert.equal(afterRemove.friends.length, 0);

        // Bob receives stream:revoked/stream:ended and is immediately blocked (403)
        await waitFor(
          () =>
            bobSse.events.some(
              (e) =>
                (e.type === 'stream:revoked' || e.type === 'stream:ended') &&
                e.roomName === started.stream.roomName,
            ),
          2500,
          'Bob receives revocation event on unfriend',
        );
        const joinAfterUnfriend = await fetch(
          `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/join`,
          {
            method: 'POST',
            headers: {
              ...TRUSTED_JSON,
              Authorization: `Bearer ${bobSessionToken}`,
            },
            body: JSON.stringify({}),
          },
        );
        assert.equal(joinAfterUnfriend.status, 403);

        await fetch(
          `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/end`,
          {
            method: 'POST',
            headers: {
              ...TRUSTED_JSON,
              Cookie: alice.cookie,
              'X-Host-Secret': started.hostSecret,
            },
            body: JSON.stringify({}),
          },
        );
      } finally {
        bobSse.close();
      }
    });

    await test('11, 12, 13, 14, 15 & 16. Private invites: valid, invalid, unconfirmed, revoked, expired, unauthorized & host rejoin', async () => {
      // Alice starts a private live by code
      const startRes = await fetch(`${baseUrl}/api/guest/streams/start`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
        body: JSON.stringify({
          title: 'Sala Privada Etapa 3',
          quality: '1080p',
          fps: 60,
          preferredTransport: 'p2p',
        }),
      });
      assert.equal(startRes.status, 201);
      const started = (await startRes.json()) as {
        stream: PublicStream;
        hostSecret: string;
        inviteCode: string;
      };
      assert.ok(started.inviteCode && started.inviteCode.length >= 8);

      // Before confirmStreamLive: even the real invite code MUST be rejected (404)
      const prematureJoin = await fetch(
        `${baseUrl}/api/guest/streams/join-by-invite`,
        {
          method: 'POST',
          headers: TRUSTED_JSON,
          body: JSON.stringify({ inviteCode: started.inviteCode }),
        },
      );
      assert.equal(
        prematureJoin.status,
        404,
        'Unconfirmed room must NOT allow invite join before confirmStreamLive',
      );

      // Confirm live
      const confirmRes = await fetch(
        `${baseUrl}/api/guest/streams/${encodeURIComponent(started.stream.roomName)}/confirm`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: alice.cookie,
            'X-Host-Secret': started.hostSecret,
          },
          body: JSON.stringify({ actualWidth: 1920, actualHeight: 1080, actualFps: 60 }),
        },
      );
      assert.equal(confirmRes.status, 200);

      // Invalid code -> rejected (404 / 400)
      const badCodeRes = await fetch(
        `${baseUrl}/api/guest/streams/join-by-invite`,
        {
          method: 'POST',
          headers: TRUSTED_JSON,
          body: JSON.stringify({ inviteCode: 'XXXX-YYYY-ZZZZ' }),
        },
      );
      assert.equal(badCodeRes.status, 404);

      // Unauthorized direct room join without invite -> 401/403
      const unauthDirect = await fetch(
        `${baseUrl}/api/guest/streams/${encodeURIComponent(started.stream.roomName)}/join`,
        {
          method: 'POST',
          headers: TRUSTED_JSON,
          body: JSON.stringify({}),
        },
      );
      assert.ok(unauthDirect.status === 401 || unauthDirect.status === 403);

      // Valid invite join succeeds for guest
      const validJoin = await fetch(
        `${baseUrl}/api/guest/streams/join-by-invite`,
        {
          method: 'POST',
          headers: TRUSTED_JSON,
          body: JSON.stringify({ inviteCode: started.inviteCode }),
        },
      );
      assert.equal(validJoin.status, 200);
      let guestCookie = extractCookieHeader(validJoin);
      const validJoinData = (await validJoin.json()) as {
        stream: PublicStream;
        guestSessionToken?: string;
      };
      assert.equal(validJoinData.stream.roomName, started.stream.roomName);

      // Reconnection after network drop: host rejoins same room cleanly
      const rejoinRes = await fetch(
        `${baseUrl}/api/guest/streams/${encodeURIComponent(started.stream.roomName)}/rejoin`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: alice.cookie,
            'X-Host-Secret': started.hostSecret,
          },
          body: JSON.stringify({}),
        },
      );
      assert.equal(rejoinRes.status, 200);
      const rejoinData = (await rejoinRes.json()) as { stream: PublicStream };
      assert.equal(rejoinData.stream.roomName, started.stream.roomName);

      // Revoke invite -> old code fails (404) & direct room rejoin fails (403)
      const revokeRes = await fetch(
        `${baseUrl}/api/guest/streams/${encodeURIComponent(started.stream.roomName)}/invite/revoke`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: alice.cookie,
            'X-Host-Secret': started.hostSecret,
          },
          body: JSON.stringify({}),
        },
      );
      assert.equal(revokeRes.status, 200);

      const afterRevokeCode = await fetch(
        `${baseUrl}/api/guest/streams/join-by-invite`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: guestCookie },
          body: JSON.stringify({ inviteCode: started.inviteCode }),
        },
      );
      assert.equal(afterRevokeCode.status, 404);

      const afterRevokeDirect = await fetch(
        `${baseUrl}/api/guest/streams/${encodeURIComponent(started.stream.roomName)}/join`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: guestCookie },
          body: JSON.stringify({}),
        },
      );
      assert.equal(afterRevokeDirect.status, 403);

      // Regenerate invite with short expiry and test expired invite rejection (403)
      const origDateNow = Date.now;
      const regenRes = await fetch(
        `${baseUrl}/api/guest/streams/${encodeURIComponent(started.stream.roomName)}/invite/regenerate`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: alice.cookie,
            'X-Host-Secret': started.hostSecret,
          },
          body: JSON.stringify({ inviteExpiresInMinutes: 15 }),
        },
      );
      assert.equal(regenRes.status, 200);
      const regenData = (await regenRes.json()) as {
        inviteCode: string;
        inviteExpiresAt: number;
      };
      assert.ok(regenData.inviteExpiresAt > origDateNow());

      try {
        // Advance clock past expiration
        Date.now = () => regenData.inviteExpiresAt + 5_000;
        const expiredJoin = await fetch(
          `${baseUrl}/api/guest/streams/join-by-invite`,
          {
            method: 'POST',
            headers: TRUSTED_JSON,
            body: JSON.stringify({ inviteCode: regenData.inviteCode }),
          },
        );
        assert.equal(expiredJoin.status, 403);
        const expiredBody = (await expiredJoin.json()) as { error?: string };
        assert.ok(
          (expiredBody.error || '').toLowerCase().includes('expirou'),
          `Expected expired message, got: ${expiredBody.error}`,
        );
        guestCookie = mergeCookies(guestCookie, extractCookieHeader(expiredJoin));
      } finally {
        Date.now = origDateNow;
      }

      // Clean up
      await fetch(
        `${baseUrl}/api/guest/streams/${encodeURIComponent(started.stream.roomName)}/end`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: alice.cookie,
            'X-Host-Secret': started.hostSecret,
          },
          body: JSON.stringify({}),
        },
      );
    });
  } finally {
    await close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevLkUrl !== undefined) process.env.LIVEKIT_URL = prevLkUrl;
    if (prevLkKey !== undefined) process.env.LIVEKIT_API_KEY = prevLkKey;
    if (prevLkSecret !== undefined) process.env.LIVEKIT_API_SECRET = prevLkSecret;
  }

  console.log(`\nEtapa 3 test suite passed (${passed} checks)\n`);
}

main().catch((err) => {
  console.error('\nEtapa 3 test suite FAILED:', err);
  process.exit(1);
});
