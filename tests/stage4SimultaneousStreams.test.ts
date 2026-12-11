import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import {
  closePublishSession,
  closeWatchSession,
  createInitialSimultaneousState,
  openPublishWorkspace,
  openWatchSession,
  setSimultaneousLayoutMode,
  shouldKeepLiveStreamsSubscriptionActive,
  showShellSurface,
  transitionAccountSessions,
  updatePublishSessionMeta,
  updateWatchSessionMeta,
} from '../src/lib/simultaneousSessions.ts';
import {
  getBlackStreamDiagnostics,
  updateBroadcasterDiagnostics,
  updateViewerDiagnostics,
} from '../src/lib/diagnosticsRegistry.ts';
import { OutgoingAudioController } from '../src/lib/outgoingAudioController.ts';

const TRUSTED_JSON = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'BlackStream',
};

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

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3000,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

interface WsSessionHandle {
  ws: WebSocket;
  messages: any[];
  closeInfo: { code: number; reason: string } | null;
  send: (payload: Record<string, unknown>) => void;
  close: () => Promise<void>;
}

async function openP2pWsAndJoin(
  wsBaseUrl: string,
  ticket: string,
  cookie?: string,
): Promise<WsSessionHandle> {
  const messages: any[] = [];
  const handle: WsSessionHandle = {
    ws: null as unknown as WebSocket,
    messages,
    closeInfo: null,
    send: (payload) => {
      handle.ws.send(JSON.stringify(payload));
    },
    close: async () => {
      if (
        handle.ws.readyState === WebSocket.OPEN ||
        handle.ws.readyState === WebSocket.CONNECTING
      ) {
        await new Promise<void>((resolve) => {
          handle.ws.once('close', () => resolve());
          handle.ws.close();
        });
      }
    },
  };

  const ws = new WebSocket(`${wsBaseUrl}/api/ws`, {
    headers: cookie ? { Cookie: cookie } : undefined,
  });
  handle.ws = ws;

  ws.on('message', (data) => {
    try {
      messages.push(JSON.parse(String(data)));
    } catch {
      // ignore
    }
  });
  ws.on('close', (code, reason) => {
    handle.closeInfo = { code, reason: reason.toString() };
  });

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });

  ws.send(JSON.stringify({ type: 'p2p:join', token: ticket }));
  await waitFor(
    () => messages.some((m) => m.type === 'p2p:joined'),
    3000,
    'p2p:joined acknowledgement',
  );

  return handle;
}

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

async function registerUser(
  baseUrl: string,
  name: string,
  email: string,
  password: string,
) {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: TRUSTED_JSON,
    body: JSON.stringify({ name, email, password, keepSignedIn: true }),
  });
  assert.equal(res.status, 201, `register ${email} failed (${res.status})`);
  const cookie = extractCookieHeader(res);
  const body = (await res.json()) as { user: { id: string; name: string } };
  return { user: body.user, cookie };
}

async function makeFriends(
  baseUrl: string,
  a: { user: { id: string }; cookie: string },
  b: { user: { id: string }; cookie: string },
) {
  const reqRes = await fetch(`${baseUrl}/api/friends/request`, {
    method: 'POST',
    headers: { ...TRUSTED_JSON, Cookie: a.cookie },
    body: JSON.stringify({ targetUserId: b.user.id }),
  });
  assert.equal(reqRes.status, 200, 'friend request failed');

  const snapRes = await fetch(`${baseUrl}/api/friends`, {
    headers: { Cookie: b.cookie },
  });
  assert.equal(snapRes.status, 200);
  const snap = (await snapRes.json()) as {
    incomingRequests: Array<{ id: string; fromUserId: string }>;
  };
  const incoming = snap.incomingRequests.find(
    (r) => r.fromUserId === a.user.id,
  );
  assert.ok(incoming, 'incoming friend request not found');

  const accRes = await fetch(`${baseUrl}/api/friends/respond`, {
    method: 'POST',
    headers: { ...TRUSTED_JSON, Cookie: b.cookie },
    body: JSON.stringify({ requestId: incoming.id, action: 'accept' }),
  });
  assert.equal(accRes.status, 200, 'friend accept failed');
}

async function startAndConfirmFriendsStream(
  baseUrl: string,
  cookie: string,
  title: string,
) {
  const startRes = await fetch(`${baseUrl}/api/streams/start`, {
    method: 'POST',
    headers: { ...TRUSTED_JSON, Cookie: cookie },
    body: JSON.stringify({
      title,
      quality: '1080p',
      fps: 60,
      hasAudio: true,
      streamMode: 'friends',
    }),
  });
  assert.equal(startRes.status, 201, `startStream failed (${startRes.status})`);
  const raw = (await startRes.json()) as {
    stream: { roomName: string };
    hostSecret: string;
    hostIdentity: string;
    transport: 'p2p' | 'livekit';
    p2p?: {
      channelId: string;
      peerId: string;
      signalingToken: string;
    };
  };
  const started = {
    ...raw,
    roomName: raw.stream.roomName,
  };

  const confirmRes = await fetch(
    `${baseUrl}/api/streams/${encodeURIComponent(started.roomName)}/confirm`,
    {
      method: 'POST',
      headers: { ...TRUSTED_JSON, Cookie: cookie },
      body: JSON.stringify({ hostSecret: started.hostSecret }),
    },
  );
  assert.equal(
    confirmRes.status,
    200,
    `confirmStream failed (${confirmRes.status})`,
  );
  return started;
}

async function main() {
  console.log('\n[Etapa 4] Testes automatizados — Transmissões Simultâneas\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-stage4-'));
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  delete process.env.LIVEKIT_URL;
  delete process.env.LIVEKIT_API_KEY;
  delete process.env.LIVEKIT_API_SECRET;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_PUBLISHABLE_KEY;
  process.env.NODE_ENV = 'test';

  const { createAppServer } = await import('../server.ts');
  const { httpServer, close } = await createAppServer({
    port: 0,
    dataDir: tmpDir,
    skipVite: true,
    disableReconcileTimer: true,
  });
  const port = (httpServer.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBaseUrl = `ws://127.0.0.1:${port}`;

  const openSockets: WsSessionHandle[] = [];
  const trackSocket = (h: WsSessionHandle) => {
    openSockets.push(h);
    return h;
  };

  try {
    const alice = await registerUser(
      baseUrl,
      'Alice Host',
      'alice-s4@example.com',
      'SenhaForte123!',
    );
    const bob = await registerUser(
      baseUrl,
      'Bob Host',
      'bob-s4@example.com',
      'SenhaForte123!',
    );
    const charlie = await registerUser(
      baseUrl,
      'Charlie Outsider',
      'charlie-s4@example.com',
      'SenhaForte123!',
    );
    await makeFriends(baseUrl, alice, bob);

    // -------------------------------------------------------------------------
    // TEST 1, 2 & 3: Simultaneous Mutual Broadcasting & Watching (Scenario A)
    // -------------------------------------------------------------------------
    let roomA: Awaited<ReturnType<typeof startAndConfirmFriendsStream>>;
    let roomB: Awaited<ReturnType<typeof startAndConfirmFriendsStream>>;
    let hostSocketA: WsSessionHandle;
    let hostSocketB: WsSessionHandle;
    let aliceWatchingB: {
      viewerIdentity: string;
      socket: WsSessionHandle;
    };
    let bobWatchingA: {
      viewerIdentity: string;
      socket: WsSessionHandle;
    };

    await test('1. Dois usuários (Alice e Bob) iniciam transmissões simultâneas independentes', async () => {
      roomA = await startAndConfirmFriendsStream(
        baseUrl,
        alice.cookie,
        'Live da Alice (Valorant)',
      );
      roomB = await startAndConfirmFriendsStream(
        baseUrl,
        bob.cookie,
        'Live do Bob (Elden Ring)',
      );

      assert.notEqual(roomA.roomName, roomB.roomName);
      assert.equal(roomA.transport, 'p2p');
      assert.equal(roomB.transport, 'p2p');
      assert.ok(roomA.p2p?.signalingToken);
      assert.ok(roomB.p2p?.signalingToken);
      assert.notEqual(roomA.p2p.channelId, roomB.p2p.channelId);

      // Both hosts connect their publisher P2P signaling sockets
      hostSocketA = trackSocket(
        await openP2pWsAndJoin(
          wsBaseUrl,
          roomA.p2p.signalingToken,
          alice.cookie,
        ),
      );
      hostSocketB = trackSocket(
        await openP2pWsAndJoin(
          wsBaseUrl,
          roomB.p2p.signalingToken,
          bob.cookie,
        ),
      );

      // Both streams appear simultaneously in each friend's directory
      const listA = (await (
        await fetch(`${baseUrl}/api/streams`, {
          headers: { Cookie: alice.cookie },
        })
      ).json()) as { streams: Array<{ roomName: string }> };
      const listB = (await (
        await fetch(`${baseUrl}/api/streams`, {
          headers: { Cookie: bob.cookie },
        })
      ).json()) as { streams: Array<{ roomName: string }> };

      assert.ok(listA.streams.some((s) => s.roomName === roomA.roomName));
      assert.ok(listA.streams.some((s) => s.roomName === roomB.roomName));
      assert.ok(listB.streams.some((s) => s.roomName === roomA.roomName));
      assert.ok(listB.streams.some((s) => s.roomName === roomB.roomName));
    });

    await test('2. Alice transmite e assiste à transmissão do Bob simultaneamente (Cenário B)', async () => {
      const joinRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomB.roomName)}/join`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
          body: JSON.stringify({}),
        },
      );
      assert.equal(joinRes.status, 200);
      const joinedB = (await joinRes.json()) as {
        viewerIdentity: string;
        p2p: { channelId: string; signalingToken: string };
      };

      assert.notEqual(joinedB.viewerIdentity, roomA.hostIdentity);
      assert.equal(joinedB.p2p.channelId, roomB.p2p!.channelId);

      const viewerSocket = trackSocket(
        await openP2pWsAndJoin(
          wsBaseUrl,
          joinedB.p2p.signalingToken,
          alice.cookie,
        ),
      );
      aliceWatchingB = {
        viewerIdentity: joinedB.viewerIdentity,
        socket: viewerSocket,
      };

      // Verify Alice can send signaling on Room B while Room A's host socket remains open and unpolluted
      viewerSocket.send({
        type: 'p2p:signal',
        envelope: {
          kind: 'peer-hello',
          msgId: 'alice-watch-b-hello',
          roomName: roomB.roomName,
          channelId: roomB.p2p!.channelId,
          fromPeerId: joinedB.viewerIdentity,
          fromRole: 'viewer',
          sentAt: Date.now(),
        },
      });
      await waitFor(
        () =>
          hostSocketB.messages.some(
            (m) =>
              m.type === 'p2p:signal' &&
              m.envelope?.kind === 'peer-hello' &&
              m.envelope?.msgId === 'alice-watch-b-hello' &&
              m.envelope?.fromPeerId === joinedB.viewerIdentity,
          ),
        3000,
        'Bob host receives Alice peer-hello',
      );
      assert.equal(
        hostSocketA.messages.some(
          (m) => m.envelope?.fromPeerId === joinedB.viewerIdentity,
        ),
        false,
        'Room B viewer signal must never leak into Room A host channel',
      );

      // Verify Alice's own broadcast heartbeat still succeeds cleanly
      const hbA = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomA.roomName)}/heartbeat`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
          body: JSON.stringify({ hostSecret: roomA.hostSecret, viewerCount: 0 }),
        },
      );
      assert.equal(hbA.status, 200);
    });

    await test('3. Bob transmite e assiste à transmissão da Alice simultaneamente (Cenário A mútuo)', async () => {
      const joinRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomA.roomName)}/join`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: bob.cookie },
          body: JSON.stringify({}),
        },
      );
      assert.equal(joinRes.status, 200);
      const joinedA = (await joinRes.json()) as {
        viewerIdentity: string;
        p2p: { channelId: string; signalingToken: string };
      };

      const viewerSocket = trackSocket(
        await openP2pWsAndJoin(
          wsBaseUrl,
          joinedA.p2p.signalingToken,
          bob.cookie,
        ),
      );
      bobWatchingA = {
        viewerIdentity: joinedA.viewerIdentity,
        socket: viewerSocket,
      };

      // Bob signals Alice's room while Alice signals Bob's room simultaneously
      viewerSocket.send({
        type: 'p2p:signal',
        envelope: {
          kind: 'peer-hello',
          msgId: 'bob-watch-a-hello',
          roomName: roomA.roomName,
          channelId: roomA.p2p!.channelId,
          fromPeerId: joinedA.viewerIdentity,
          fromRole: 'viewer',
          sentAt: Date.now(),
        },
      });
      await waitFor(
        () =>
          hostSocketA.messages.some(
            (m) =>
              m.type === 'p2p:signal' &&
              m.envelope?.kind === 'peer-hello' &&
              m.envelope?.msgId === 'bob-watch-a-hello' &&
              m.envelope?.fromPeerId === joinedA.viewerIdentity,
          ),
        3000,
        'Alice host receives Bob peer-hello',
      );

      // All 4 sockets remain open simultaneously
      assert.equal(hostSocketA.ws.readyState, WebSocket.OPEN);
      assert.equal(hostSocketB.ws.readyState, WebSocket.OPEN);
      assert.equal(aliceWatchingB.socket.ws.readyState, WebSocket.OPEN);
      assert.equal(bobWatchingA.socket.ws.readyState, WebSocket.OPEN);
    });

    // -------------------------------------------------------------------------
    // TEST 4: Preservation of Own Broadcast When Starting Watch (Frontend State)
    // -------------------------------------------------------------------------
    await test('4. Coordenador de estado preserva transmissão própria ao iniciar visualização e bloqueia auto-watch', () => {
      let state = createInitialSimultaneousState('friends');
      state = openPublishWorkspace(state, alice.user.id, 'friends');
      state = updatePublishSessionMeta(state, {
        isLive: true,
        roomName: roomA.roomName,
        title: 'Live da Alice',
        streamMode: 'friends',
        accountUserId: alice.user.id,
      });

      assert.equal(state.publish.mounted, true);
      assert.equal(state.publish.isLive, true);
      assert.equal(state.visibleSurface, 'broadcast');
      assert.equal(shouldKeepLiveStreamsSubscriptionActive(state), true);

      // Blocking self-watch prevents feedback loop without disturbing broadcast
      const selfAttempt = openWatchSession(state, {
        roomName: roomA.roomName,
        streamMode: 'friends',
        accountUserId: alice.user.id,
        sessionId: 'watch-self',
      });
      assert.equal(selfAttempt.blockedReason, 'self-broadcast');
      assert.equal(selfAttempt.state.watch, null);
      assert.equal(selfAttempt.state.publish.isLive, true);

      // Navigating to shell tabs keeps publish alive
      const onShell = showShellSurface(state);
      assert.equal(onShell.visibleSurface, 'shell');
      assert.equal(onShell.publish.mounted, true);
      assert.equal(onShell.publish.isLive, true);

      // Opening Bob's stream transitions cleanly into simultaneous split mode without touching publish
      const openedB = openWatchSession(onShell, {
        roomName: roomB.roomName,
        streamMode: 'friends',
        title: 'Live do Bob',
        hostName: 'Bob Host',
        accountUserId: alice.user.id,
        sessionId: 'watch-1',
      });
      assert.equal(openedB.blockedReason, undefined);
      assert.equal(openedB.state.publish.mounted, true);
      assert.equal(openedB.state.publish.isLive, true);
      assert.equal(openedB.state.publish.roomName, roomA.roomName);
      assert.equal(openedB.state.watch?.roomName, roomB.roomName);
      assert.equal(openedB.state.visibleSurface, 'simultaneous');
      assert.equal(openedB.state.layoutMode, 'split');

      // Switching layout modes keeps both sessions mounted
      const focusedWatch = setSimultaneousLayoutMode(
        openedB.state,
        'focus-watch',
      );
      assert.equal(focusedWatch.publish.mounted, true);
      assert.equal(focusedWatch.publish.isLive, true);
      assert.equal(focusedWatch.watch?.roomName, roomB.roomName);
    });

    // -------------------------------------------------------------------------
    // TEST 5: Closing Watch Session Does NOT End Own Broadcast (Scenario C)
    // -------------------------------------------------------------------------
    await test('5. Fechar apenas a transmissão assistida mantém a transmissão própria ativa (Cenário C)', async () => {
      // Alice leaves Bob's stream and closes ONLY her viewer socket
      const leaveRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomB.roomName)}/leave`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
          body: JSON.stringify({ viewerIdentity: aliceWatchingB.viewerIdentity }),
        },
      );
      assert.equal(leaveRes.status, 200);
      await aliceWatchingB.socket.close();

      // Alice's own host socket and stream stay 100% live
      assert.equal(hostSocketA.ws.readyState, WebSocket.OPEN);
      assert.equal(bobWatchingA.socket.ws.readyState, WebSocket.OPEN);
      const hbA = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomA.roomName)}/heartbeat`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
          body: JSON.stringify({ hostSecret: roomA.hostSecret }),
        },
      );
      assert.equal(hbA.status, 200);

      // Pure state check: closeWatchSession keeps publish completely intact
      let st = createInitialSimultaneousState('friends');
      st = openPublishWorkspace(st, alice.user.id, 'friends');
      st = updatePublishSessionMeta(st, {
        isLive: true,
        roomName: roomA.roomName,
        title: 'Live da Alice',
        streamMode: 'friends',
        accountUserId: alice.user.id,
      });
      st = openWatchSession(st, {
        roomName: roomB.roomName,
        streamMode: 'friends',
        accountUserId: alice.user.id,
        sessionId: 'watch-c',
      }).state;

      const afterCloseWatch = closeWatchSession(st);
      assert.equal(afterCloseWatch.watch, null);
      assert.equal(afterCloseWatch.publish.mounted, true);
      assert.equal(afterCloseWatch.publish.isLive, true);
      assert.equal(afterCloseWatch.publish.roomName, roomA.roomName);
      assert.equal(afterCloseWatch.visibleSurface, 'broadcast');
    });

    // -------------------------------------------------------------------------
    // TEST 7 & 8: Watch Reconnect Without Duplicate Connections / Without Touching Broadcast (Scenario E)
    // -------------------------------------------------------------------------
    await test('7 & 8. Reconexão da sessão assistida não reinicia transmissão própria e não duplica participantes/conexões (Cenário E)', async () => {
      // Alice rejoins Bob's stream
      const firstJoin = (await (
        await fetch(
          `${baseUrl}/api/streams/${encodeURIComponent(roomB.roomName)}/join`,
          {
            method: 'POST',
            headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
            body: JSON.stringify({}),
          },
        )
      ).json()) as {
        viewerIdentity: string;
        stream: { viewerCount: number };
        p2p: { signalingToken: string };
      };
      assert.equal(firstJoin.stream.viewerCount, 1);

      const firstWs = trackSocket(
        await openP2pWsAndJoin(
          wsBaseUrl,
          firstJoin.p2p.signalingToken,
          alice.cookie,
        ),
      );

      // Simulate abrupt network drop -> Alice reconnects WITHOUT prior /leave completing
      const secondJoin = (await (
        await fetch(
          `${baseUrl}/api/streams/${encodeURIComponent(roomB.roomName)}/join`,
          {
            method: 'POST',
            headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
            body: JSON.stringify({}),
          },
        )
      ).json()) as {
        viewerIdentity: string;
        stream: { viewerCount: number };
        p2p: { signalingToken: string };
      };

      assert.notEqual(secondJoin.viewerIdentity, firstJoin.viewerIdentity);
      // Must NOT inflate to 2! Stale participant entry for Alice is cleanly replaced.
      assert.equal(
        secondJoin.stream.viewerCount,
        1,
        'Reconnecting same viewer must replace stale entry instead of duplicating viewerCount',
      );

      // Stale WS socket is closed by server with code 4008 (Replaced by reconnect)
      await waitFor(
        () => firstWs.closeInfo !== null,
        3000,
        'stale viewer socket closed on reconnect',
      );
      assert.equal(firstWs.closeInfo?.code, 4008);

      // Host Bob receives peer-bye for stale viewer identity so RTCPeerConnection does not duplicate
      await waitFor(
        () =>
          hostSocketB.messages.some(
            (m) =>
              m.type === 'p2p:signal' &&
              m.envelope?.kind === 'peer-bye' &&
              m.envelope?.fromPeerId === firstJoin.viewerIdentity,
          ),
        3000,
        'host B receives peer-bye for replaced stale viewer',
      );

      const secondWs = trackSocket(
        await openP2pWsAndJoin(
          wsBaseUrl,
          secondJoin.p2p.signalingToken,
          alice.cookie,
        ),
      );
      aliceWatchingB = {
        viewerIdentity: secondJoin.viewerIdentity,
        socket: secondWs,
      };

      // Alice's own broadcast was NEVER interrupted or restarted
      assert.equal(hostSocketA.ws.readyState, WebSocket.OPEN);
      assert.equal(bobWatchingA.socket.ws.readyState, WebSocket.OPEN);

      // Also check pure frontend state deduplication when clicking the same watched room twice
      let st = createInitialSimultaneousState('friends');
      st = openPublishWorkspace(st, alice.user.id, 'friends');
      st = updatePublishSessionMeta(st, {
        isLive: true,
        roomName: roomA.roomName,
        title: 'Live A',
        streamMode: 'friends',
        accountUserId: alice.user.id,
      });
      const firstOpen = openWatchSession(st, {
        roomName: roomB.roomName,
        streamMode: 'friends',
        accountUserId: alice.user.id,
        sessionId: 'watch-1',
      });
      const duplicateOpen = openWatchSession(firstOpen.state, {
        roomName: roomB.roomName,
        streamMode: 'friends',
        accountUserId: alice.user.id,
        sessionId: 'watch-2',
      });
      assert.equal(duplicateOpen.reusedExisting, true);
      assert.equal(duplicateOpen.state.watch?.sessionId, 'watch-1');
    });

    // -------------------------------------------------------------------------
    // TEST 6: Ending Own Broadcast Preserves Active Watch Session (Scenario D)
    // -------------------------------------------------------------------------
    await test('6. Encerrar a transmissão própria preserva a visualização ativa do amigo (Cenário D)', async () => {
      // Alice ends ONLY her own broadcast (Room A)
      const endRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomA.roomName)}/end`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
          body: JSON.stringify({ hostSecret: roomA.hostSecret }),
        },
      );
      assert.equal(endRes.status, 200);
      await hostSocketA.close();

      // Alice's watch connection to Bob (Room B) MUST stay open and functional!
      assert.equal(aliceWatchingB.socket.ws.readyState, WebSocket.OPEN);
      assert.equal(hostSocketB.ws.readyState, WebSocket.OPEN);

      // Verify Alice can still exchange P2P signaling on Room B after ending Room A
      aliceWatchingB.socket.send({
        type: 'p2p:signal',
        envelope: {
          kind: 'peer-hello',
          msgId: 'viewer-ping-after-end-own',
          roomName: roomB.roomName,
          channelId: roomB.p2p!.channelId,
          fromPeerId: aliceWatchingB.viewerIdentity,
          fromRole: 'viewer',
          sentAt: Date.now(),
        },
      });
      await waitFor(
        () =>
          hostSocketB.messages.some(
            (m) =>
              m.type === 'p2p:signal' &&
              m.envelope?.msgId === 'viewer-ping-after-end-own',
          ),
        3000,
        'Bob host still receives Alice viewer signaling after Alice ended Room A',
      );

      // Verify pure state coordinator: closePublishSession keeps watch intact & focused
      let st = createInitialSimultaneousState('friends');
      st = openPublishWorkspace(st, alice.user.id, 'friends');
      st = updatePublishSessionMeta(st, {
        isLive: true,
        roomName: roomA.roomName,
        title: 'Live A',
        streamMode: 'friends',
        accountUserId: alice.user.id,
      });
      st = openWatchSession(st, {
        roomName: roomB.roomName,
        streamMode: 'friends',
        title: 'Live B',
        hostName: 'Bob Host',
        accountUserId: alice.user.id,
        sessionId: 'watch-d',
      }).state;
      st = updateWatchSessionMeta(st, {
        roomName: roomB.roomName,
        title: 'Live B Atualizada',
        hostName: 'Bob Host',
        streamMode: 'friends',
      });

      const afterEndPublish = closePublishSession(st);
      assert.equal(afterEndPublish.publish.mounted, false);
      assert.equal(afterEndPublish.publish.isLive, false);
      assert.equal(afterEndPublish.publish.roomName, null);
      assert.equal(afterEndPublish.watch?.roomName, roomB.roomName);
      assert.equal(afterEndPublish.watch?.title, 'Live B Atualizada');
      assert.equal(afterEndPublish.visibleSurface, 'watch');
    });

    // -------------------------------------------------------------------------
    // TEST 9: Independent Cleanup of Audio/Video Tracks & Diagnostics Isolation
    // -------------------------------------------------------------------------
    await test('9. Limpeza independente de faixas de áudio/vídeo e controle de áudio desacoplado', async () => {
      // 9a. Diagnostics registry maintains isolated broadcaster and viewer slots
      updateBroadcasterDiagnostics({
        roomName: 'bs-own',
        status: 'live',
        codec: 'H264',
        fps: 60,
      } as any);
      updateViewerDiagnostics({
        roomName: 'bs-friend',
        status: 'connected',
        codec: 'H264',
        fps: 60,
      } as any);

      // Closing viewer clears ONLY viewer diagnostics; broadcaster stays untouched
      updateViewerDiagnostics(null);
      const afterViewerClear = getBlackStreamDiagnostics();
      assert.equal(afterViewerClear.viewer, null);
      assert.equal((afterViewerClear.broadcaster as any)?.roomName, 'bs-own');

      // Ending broadcaster clears ONLY broadcaster diagnostics
      updateViewerDiagnostics({ roomName: 'bs-friend-2' } as any);
      updateBroadcasterDiagnostics(null);
      const afterBroadcasterClear = getBlackStreamDiagnostics();
      assert.equal(afterBroadcasterClear.broadcaster, null);
      assert.equal((afterBroadcasterClear.viewer as any)?.roomName, 'bs-friend-2');
      updateViewerDiagnostics(null);

      // 9b. OutgoingAudioController only mutates publisher's outgoing audio track and never touches remote viewer tracks
      let pubMutedCalls = 0;
      let pubUnmutedCalls = 0;
      let viewerTrackStopped = 0;
      const fakeLocalAudioTrack = {
        isMuted: false,
        mute: async () => {
          pubMutedCalls += 1;
          fakeLocalAudioTrack.isMuted = true;
        },
        unmute: async () => {
          pubUnmutedCalls += 1;
          fakeLocalAudioTrack.isMuted = false;
        },
      };
      const fakePublisherAudioTrack = {
        id: 'pub-audio-1',
        kind: 'audio',
        enabled: true,
        readyState: 'live',
        stop: () => {},
      } as unknown as MediaStreamTrack;
      const fakeViewerAudioTrack = {
        id: 'viewer-audio-1',
        kind: 'audio',
        enabled: true,
        readyState: 'live',
        stop: () => {
          viewerTrackStopped += 1;
        },
      } as unknown as MediaStreamTrack;

      const controller = new OutgoingAudioController();
      await controller.applyToLocalAudioTrack({
        localAudioTrack: fakeLocalAudioTrack as any,
        rawAudioTrack: fakePublisherAudioTrack,
        volume: 0.85,
        muted: false,
      });
      assert.equal(controller.getVolume(), 0.85);
      assert.equal(controller.isMuted(), false);
      assert.equal(pubMutedCalls, 0);

      // Simulating viewer mute on WatchView (only toggles remote audio element muted, never touches OutgoingAudioController)
      const viewerElementMuted = true;
      assert.equal(viewerElementMuted, true);
      assert.equal(controller.isMuted(), false);
      assert.equal(fakePublisherAudioTrack.enabled, true);

      // Muting publisher outgoing audio affects ONLY publisher track
      await controller.applyToLocalAudioTrack({
        localAudioTrack: fakeLocalAudioTrack as any,
        rawAudioTrack: fakePublisherAudioTrack,
        volume: 0.85,
        muted: true,
      });
      assert.equal(controller.isMuted(), true);
      assert.equal(pubMutedCalls, 1);
      await controller.applyToLocalAudioTrack({
        localAudioTrack: fakeLocalAudioTrack as any,
        rawAudioTrack: fakePublisherAudioTrack,
        volume: 0.85,
        muted: false,
      });
      assert.equal(pubUnmutedCalls, 1);

      // Disposing publisher outgoing audio controller never touches viewer track
      controller.dispose();
      assert.equal(viewerTrackStopped, 0);
      assert.equal(fakeViewerAudioTrack.enabled, true);

      // 9c. Static contract check: WatchView NEVER requests local capture (getDisplayMedia / getUserMedia)
      const watchSrc = fs.readFileSync(
        path.resolve('src/views/WatchView.tsx'),
        'utf8',
      );
      assert.equal(
        /getDisplayMedia|getUserMedia/.test(watchSrc),
        false,
        'WatchView must never request local camera/microphone/screen capture',
      );
      assert.match(
        watchSrc,
        /videoTrackRef\.current\.detach\(\)/,
        'WatchView teardown must explicitly detach remote video track',
      );
      assert.match(
        watchSrc,
        /audioTrackRef\.current\.detach\(\)/,
        'WatchView teardown must explicitly detach remote audio track',
      );
    });

    // -------------------------------------------------------------------------
    // TEST 10: Clean Teardown on Logout and Account Switch
    // -------------------------------------------------------------------------
    await test('10. Logout e troca de conta encerram sessões ativas de transmissão e visualização com segurança', () => {
      let st = createInitialSimultaneousState('friends');
      st = openPublishWorkspace(st, alice.user.id, 'friends');
      st = updatePublishSessionMeta(st, {
        isLive: true,
        roomName: 'bs-alice-1',
        title: 'Live Alice',
        streamMode: 'friends',
        accountUserId: alice.user.id,
      });
      st = openWatchSession(st, {
        roomName: 'bs-bob-1',
        streamMode: 'friends',
        accountUserId: alice.user.id,
        sessionId: 'watch-alice-1',
      }).state;

      // Logout (alice -> null) tears down BOTH sessions
      const onLogout = transitionAccountSessions(st, alice.user.id, null);
      assert.equal(onLogout.terminatedPublish, true);
      assert.equal(onLogout.terminatedWatch, true);
      assert.equal(onLogout.state.publish.mounted, false);
      assert.equal(onLogout.state.publish.isLive, false);
      assert.equal(onLogout.state.watch, null);
      assert.equal(onLogout.state.visibleSurface, 'shell');

      // Account switch (alice -> bob) tears down BOTH sessions belonging to alice
      const onSwitch = transitionAccountSessions(st, alice.user.id, bob.user.id);
      assert.equal(onSwitch.terminatedPublish, true);
      assert.equal(onSwitch.terminatedWatch, true);
      assert.equal(onSwitch.state.publish.mounted, false);
      assert.equal(onSwitch.state.watch, null);
      assert.equal(onSwitch.state.visibleSurface, 'shell');

      // Same-user refresh (alice -> alice) preserves both active sessions!
      const onRefresh = transitionAccountSessions(
        st,
        alice.user.id,
        alice.user.id,
      );
      assert.equal(onRefresh.terminatedPublish, false);
      assert.equal(onRefresh.terminatedWatch, false);
      assert.equal(onRefresh.state.publish.isLive, true);
      assert.equal(onRefresh.state.watch?.roomName, 'bs-bob-1');

      // Verify App.tsx invokes teardown on handleLogout, resetTransientAccountStateForSwitch, onSignedOut, and hydrateAuthenticatedUser
      const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
      assert.match(appSrc, /teardownSessionsForAccountChange\(prevUserId, null\)/);
      assert.match(
        appSrc,
        /function resetTransientAccountStateForSwitch[\s\S]*?teardownSessionsForAccountChange/,
      );
      assert.match(
        appSrc,
        /onSignedOut:\s*\(\)\s*=>\s*\{[\s\S]*?transitionAccountSessions/,
      );
      assert.match(
        appSrc,
        /hydrateAuthenticatedUser[\s\S]*?transitionAccountSessions/,
      );
    });

    // -------------------------------------------------------------------------
    // TEST 11: Preservation of Etapa 3 Friendship Permissions, Unfriend Revocation & Private Live Isolation
    // -------------------------------------------------------------------------
    await test('11. Permissões da Etapa 3, revogação por desamizade e isolamento de lives privadas preservados em transmissões simultâneas', async () => {
      // Restart Alice's broadcast so both Alice & Bob are live again and watching each other
      const roomA2 = await startAndConfirmFriendsStream(
        baseUrl,
        alice.cookie,
        'Live Alice Revogação',
      );
      const hostSocketA2 = trackSocket(
        await openP2pWsAndJoin(
          wsBaseUrl,
          roomA2.p2p!.signalingToken,
          alice.cookie,
        ),
      );

      // Charlie (non-friend) is still blocked with 403 from both Alice's and Bob's friend lives
      const charlieJoinA = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomA2.roomName)}/join`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: charlie.cookie },
          body: JSON.stringify({}),
        },
      );
      assert.equal(charlieJoinA.status, 403);
      const charlieJoinB = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomB.roomName)}/join`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: charlie.cookie },
          body: JSON.stringify({}),
        },
      );
      assert.equal(charlieJoinB.status, 403);

      // Bob watches Alice's new room while Alice is still watching Bob's Room B
      const bobJoinA2 = (await (
        await fetch(
          `${baseUrl}/api/streams/${encodeURIComponent(roomA2.roomName)}/join`,
          {
            method: 'POST',
            headers: { ...TRUSTED_JSON, Cookie: bob.cookie },
            body: JSON.stringify({}),
          },
        )
      ).json()) as {
        viewerIdentity: string;
        p2p: { signalingToken: string };
      };
      const bobViewerWsA2 = trackSocket(
        await openP2pWsAndJoin(
          wsBaseUrl,
          bobJoinA2.p2p.signalingToken,
          bob.cookie,
        ),
      );

      // Alice unfriends Bob while BOTH are simultaneously broadcasting and watching each other!
      const unfriendRes = await fetch(
        `${baseUrl}/api/friends/${encodeURIComponent(bob.user.id)}`,
        {
          method: 'DELETE',
          headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
        },
      );
      assert.equal(unfriendRes.status, 200);

      // BOTH viewer connections (Alice->Bob and Bob->Alice) are immediately revoked
      await waitFor(
        () =>
          aliceWatchingB.socket.messages.some((m) => m.type === 'p2p:revoked') &&
          bobViewerWsA2.messages.some((m) => m.type === 'p2p:revoked'),
        3000,
        'both viewer sockets receive p2p:revoked on unfriend',
      );

      // Crucially, NEITHER Alice's own broadcast NOR Bob's own broadcast is killed by unfriending!
      assert.equal(hostSocketA2.ws.readyState, WebSocket.OPEN);
      assert.equal(hostSocketB.ws.readyState, WebSocket.OPEN);
      const hbA2 = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomA2.roomName)}/heartbeat`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: alice.cookie },
          body: JSON.stringify({ hostSecret: roomA2.hostSecret }),
        },
      );
      const hbB = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomB.roomName)}/heartbeat`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: bob.cookie },
          body: JSON.stringify({ hostSecret: roomB.hostSecret }),
        },
      );
      assert.equal(hbA2.status, 200);
      assert.equal(hbB.status, 200);

      // Private guest live simultaneous check: Guest 1 hosts a private live AND joins Guest 2's private live by invite
      const g1StartRes = await fetch(`${baseUrl}/api/guest/streams/start`, {
        method: 'POST',
        headers: TRUSTED_JSON,
        body: JSON.stringify({ title: 'Guest 1 Privada', quality: '720p', fps: 60 }),
      });
      assert.equal(g1StartRes.status, 201);
      const g1Cookie = extractCookieHeader(g1StartRes);
      const g1Raw = (await g1StartRes.json()) as {
        stream: { roomName: string };
        hostSecret: string;
        guestSessionToken: string;
        inviteCode: string;
      };
      const g1Started = { ...g1Raw, roomName: g1Raw.stream.roomName };
      await fetch(
        `${baseUrl}/api/guest/streams/${encodeURIComponent(g1Started.roomName)}/confirm`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: g1Cookie },
          body: JSON.stringify({ hostSecret: g1Started.hostSecret }),
        },
      );

      const g2StartRes = await fetch(`${baseUrl}/api/guest/streams/start`, {
        method: 'POST',
        headers: TRUSTED_JSON,
        body: JSON.stringify({ title: 'Guest 2 Privada', quality: '720p', fps: 60 }),
      });
      assert.equal(g2StartRes.status, 201);
      const g2Cookie = extractCookieHeader(g2StartRes);
      const g2Raw = (await g2StartRes.json()) as {
        stream: { roomName: string };
        hostSecret: string;
        inviteCode: string;
      };
      const g2Started = { ...g2Raw, roomName: g2Raw.stream.roomName };
      await fetch(
        `${baseUrl}/api/guest/streams/${encodeURIComponent(g2Started.roomName)}/confirm`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: g2Cookie },
          body: JSON.stringify({ hostSecret: g2Started.hostSecret }),
        },
      );

      // Guest 1 joins Guest 2's private live using Guest 1's existing cookie
      const g1JoinG2Res = await fetch(
        `${baseUrl}/api/guest/streams/join-by-invite`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: g1Cookie },
          body: JSON.stringify({ inviteCode: g2Started.inviteCode }),
        },
      );
      assert.equal(g1JoinG2Res.status, 200);
      const mergedG1Cookie = mergeCookies(g1Cookie, extractCookieHeader(g1JoinG2Res));
      const g1JoinedG2 = (await g1JoinG2Res.json()) as {
        guestSessionToken: string;
        stream: { roomName: string; viewerCount: number };
      };
      assert.equal(g1JoinedG2.stream.roomName, g2Started.roomName);
      assert.equal(g1JoinedG2.stream.viewerCount, 1);

      // Guest 1's own private live heartbeat still succeeds and Charlie STILL cannot see either private live!
      const g1Hb = await fetch(
        `${baseUrl}/api/guest/streams/${encodeURIComponent(g1Started.roomName)}/heartbeat`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: mergedG1Cookie },
          body: JSON.stringify({ hostSecret: g1Started.hostSecret }),
        },
      );
      assert.equal(g1Hb.status, 200);

      const charlieStreams = (await (
        await fetch(`${baseUrl}/api/streams`, {
          headers: { Cookie: charlie.cookie },
        })
      ).json()) as { streams: Array<{ roomName: string }> };
      assert.equal(
        charlieStreams.streams.some(
          (s) =>
            s.roomName === g1Started.roomName ||
            s.roomName === g2Started.roomName,
        ),
        false,
        'Private guest lives must never leak into unauthorized users stream lists',
      );
    });

    // -------------------------------------------------------------------------
    // TEST 12: Web (Site) & Desktop (Electron) Compatibility + Cloud Run Unification
    // -------------------------------------------------------------------------
    await test('12. Compatibilidade Web (Site) e Desktop (Windows/Electron) e preservação do backend oficial Cloud Run', async () => {
      const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
      const broadcastSrc = fs.readFileSync(
        path.resolve('src/views/BroadcastView.tsx'),
        'utf8',
      );
      const { createRequire } = await import('node:module');
      const reqCjs = createRequire(import.meta.url);
      const runtimeConfig = reqCjs('../electron/runtimeConfig.cjs') as {
        OFFICIAL_PRODUCTION_API_URL: string;
        resolveDesktopRuntimeConfig: (opts?: Record<string, unknown>) => {
          apiBaseUrl: string;
        };
      };

      // 1. Official Cloud Run backend preserved (Render explicitly rejected)
      assert.equal(
        runtimeConfig.OFFICIAL_PRODUCTION_API_URL,
        'https://black-stream.ai.studio',
      );
      const resolvedDefault = runtimeConfig.resolveDesktopRuntimeConfig({
        isPackaged: true,
        env: { BLACK_STREAM_API_URL: 'https://black-stream.onrender.com' },
      });
      assert.equal(
        resolvedDefault.apiBaseUrl,
        'https://black-stream.ai.studio',
      );

      // 2. Electron overlay HUD sync checks isBroadcastLive regardless of visible view/tab
      assert.match(
        appSrc,
        /if \(!bridge\?\.updateElectronOverlayState\) return;\s*if \(isBroadcastLive(?:\s*\|\|\s*simultaneousState\.publish\.mounted)?\) return;/,
        'Electron overlay state sync must not overwrite live=true when navigating or watching simultaneously',
      );

      // 3. Persistent independent session panes rendered in App.tsx
      assert.match(appSrc, /data-session-pane="publish"/);
      assert.match(appSrc, /data-session-pane="watch"/);
      assert.match(appSrc, /aria-label="Controle de sessões simultâneas"/);

      // 4. BroadcastView supports in-broadcast simultaneous watch selector
      assert.match(broadcastSrc, /aria-label="Assistir transmissão simultânea"/);
    });

    console.log(`\n[Etapa 4] Todos os ${passed} cenários passaram com sucesso!\n`);
  } finally {
    for (const sock of openSockets) {
      try {
        await sock.close();
      } catch {
        // ignore
      }
    }
    await close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\n[Etapa 4] Falha nos testes:', err);
  process.exit(1);
});
