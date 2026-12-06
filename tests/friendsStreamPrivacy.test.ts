import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { setSupabaseVerifierOverride } from '../src/server/supabaseVerifier.ts';
import { setStreamFriendshipVerifierOverride } from '../src/server/streamAuth.ts';
import { BackendWebSocketSignalingTransport } from '../src/lib/p2pSignaling.ts';
import { P2PRoomSession } from '../src/lib/p2pStreamEngine.ts';
import type {
  JoinStreamResponse,
  P2PSignalingBootstrap,
  StartStreamResponse,
  StreamServerEvent,
} from '../src/shared/types.ts';

if (typeof globalThis.WebSocket === 'undefined') {
  (globalThis as unknown as { WebSocket: typeof WebSocket }).WebSocket = WebSocket;
}

class FakeMediaStreamTrack {
  readonly id: string;
  readonly kind: 'video' | 'audio';
  enabled = true;
  muted = false;
  readyState: 'live' | 'ended' = 'live';
  onmute: (() => void) | null = null;
  onunmute: (() => void) | null = null;

  constructor(id: string, kind: 'video' | 'audio') {
    this.id = id;
    this.kind = kind;
  }

  stop(): void {
    this.readyState = 'ended';
  }
}

class FakeRTCPeerConnection {
  readonly config: RTCConfiguration;
  signalingState: RTCSignalingState = 'stable';
  iceConnectionState: RTCIceConnectionState = 'new';
  connectionState: RTCPeerConnectionState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  senders: Array<{ track: MediaStreamTrack | null; setParameters: () => Promise<void>; getParameters: () => RTCRtpSendParameters }> = [];
  closed = false;

  onicecandidate: ((ev: RTCPeerConnectionIceEvent) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ontrack: ((ev: RTCTrackEvent) => void) | null = null;
  onnegotiationneeded: (() => void) | null = null;

  constructor(config: RTCConfiguration) {
    this.config = config;
  }

  addTrack(track: MediaStreamTrack): RTCRtpSender {
    const sender = {
      track,
      getParameters: () => ({ encodings: [{}] }) as RTCRtpSendParameters,
      setParameters: async () => {},
    };
    this.senders.push(sender);
    return sender as unknown as RTCRtpSender;
  }

  getSenders(): RTCRtpSender[] {
    return this.senders as unknown as RTCRtpSender[];
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    const tracks = this.senders
      .filter((s) => s.track)
      .map((s) => `${s.track!.kind}:${s.track!.id}`)
      .join(',');
    return { type: 'offer', sdp: `v=0\r\na=tracks:${tracks}\r\n` };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'answer', sdp: 'v=0\r\na=tracks:\r\n' };
  }

  async setLocalDescription(desc?: RTCSessionDescriptionInit): Promise<void> {
    if (!desc) return;
    this.localDescription = desc;
    if (desc.type === 'offer') this.signalingState = 'have-local-offer';
    else if (desc.type === 'answer') {
      this.signalingState = 'stable';
      queueMicrotask(() => this.markConnected());
    }
    queueMicrotask(() => {
      if (this.closed) return;
      this.onicecandidate?.({
        candidate: {
          candidate: 'candidate:1 1 tcp 16777215 203.0.113.10 443 typ relay raddr 10.0.0.2 rport 50000',
          sdpMid: '0',
          sdpMLineIndex: 0,
          toJSON() {
            return {
              candidate: this.candidate,
              sdpMid: this.sdpMid,
              sdpMLineIndex: this.sdpMLineIndex,
            };
          },
        },
      } as unknown as RTCPeerConnectionIceEvent);
    });
  }

  async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.remoteDescription = desc;
    if (desc.type === 'offer') {
      this.signalingState = 'have-remote-offer';
      const match = /a=tracks:([^\r\n]*)/.exec(desc.sdp || '');
      const list = (match?.[1] || '').split(',').filter(Boolean);
      for (const item of list) {
        const [kind, id] = item.split(':') as ['video' | 'audio', string];
        const track = new FakeMediaStreamTrack(id, kind) as unknown as MediaStreamTrack;
        queueMicrotask(() => {
          if (this.closed) return;
          this.ontrack?.({ track, streams: [] } as unknown as RTCTrackEvent);
        });
      }
    } else if (desc.type === 'answer') {
      this.signalingState = 'stable';
      queueMicrotask(() => this.markConnected());
    }
  }

  async addIceCandidate(): Promise<void> {}

  markConnected(): void {
    if (this.closed) return;
    this.iceConnectionState = 'connected';
    this.connectionState = 'connected';
    this.oniceconnectionstatechange?.();
    this.onconnectionstatechange?.();
  }

  close(): void {
    this.closed = true;
    this.iceConnectionState = 'closed';
    this.connectionState = 'closed';
  }
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3500,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

interface RegularTestAccount {
  id: string;
  name: string;
  username: string;
  cookie: string;
}

interface SseCollector {
  events: StreamServerEvent[];
  close: () => void;
}

async function openSseStream(
  baseUrl: string,
  headers: Record<string, string>,
): Promise<SseCollector> {
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}/api/streams/events`, {
    headers: { Accept: 'text/event-stream', ...headers },
    signal: controller.signal,
  });
  assert.equal(res.status, 200, 'Authorized SSE must return 200');
  assert.ok(res.body);

  const events: StreamServerEvent[] = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();

  void (async () => {
    let buffer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let idx = buffer.indexOf('\n\n');
        while (idx !== -1) {
          const block = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const dataLines = block
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart());
          if (dataLines.length > 0) {
            try {
              events.push(JSON.parse(dataLines.join('\n')) as StreamServerEvent);
            } catch {
              // ignore non-JSON frames
            }
          }
          idx = buffer.indexOf('\n\n');
        }
      }
    } catch {
      // closed via abort
    }
  })();

  await waitFor(
    () => events.some((e) => e.type === 'streams:snapshot'),
    2500,
    'initial streams:snapshot SSE event',
  );

  return {
    events,
    close: () => {
      controller.abort();
      void reader.cancel().catch(() => {});
    },
  };
}

function setupTestEnv(): void {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  process.env.LIVEKIT_URL = 'wss://test-livekit.example.com';
  process.env.LIVEKIT_API_KEY = 'APItestkey123456';
  process.env.LIVEKIT_API_SECRET = 'test_secret_key_for_unit_tests_32chars';
}

test('Friends-only streaming privacy (regular non-admin accounts): bidirectional friends, group isolation, pending requests, link/code blocking, LiveKit + P2P+TURN real-time unfriend revocation, and reconnection rejection', async () => {
  setupTestEnv();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-friends-privacy-'));

  const removedLiveKitParticipants: Array<{ roomName: string; identity: string }> = [];
  const originalFetch = globalThis.fetch;

  // Mock Cloudflare Realtime TURN API (without altering local 127.0.0.1 requests)
  const prevCfKey = process.env.CLOUDFLARE_TURN_KEY_ID;
  const prevCfTok = process.env.CLOUDFLARE_TURN_API_TOKEN;
  process.env.CLOUDFLARE_TURN_KEY_ID = 'cf_test_key_id_friends';
  process.env.CLOUDFLARE_TURN_API_TOKEN = 'cf_test_secret_token_friends';

  let cloudflareTurnCalls = 0;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.includes('rtc.live.cloudflare.com/v1/turn/keys/')) {
      cloudflareTurnCalls += 1;
      return new Response(
        JSON.stringify({
          iceServers: {
            urls: [
              'stun:stun.cloudflare.com:3478',
              'turn:turn.cloudflare.com:3478?transport=udp',
              'turns:turn.cloudflare.com:443?transport=tcp',
            ],
            username: 'cf-ephemeral-user',
            credential: 'cf-ephemeral-cred',
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const { createAppServer } = await import('../server.ts');
  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
    onCreateRoom: async () => {},
    onProbeLiveKit: async () => ({
      outcome: 'ok',
      httpStatus: 200,
      detail: 'OK',
      checkedAt: Date.now(),
    }),
    onRemoveParticipant: async ({ roomName, identity }) => {
      removedLiveKitParticipants.push({ roomName, identity });
    },
  });

  const addr = server.httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsEndpointUrl = `ws://127.0.0.1:${addr.port}/api/ws`;

  async function registerRegularUser(
    name: string,
    username: string,
    email: string,
  ): Promise<RegularTestAccount> {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ name, username, email, password: 'Password123!' }),
    });
    assert.equal(res.status, 201, `Register ${username} failed`);
    const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
    const body = (await res.json()) as {
      user: { id: string; isAdmin?: boolean; isOwner?: boolean };
    };
    // Strictly verify regular non-admin accounts
    assert.notEqual(body.user.isAdmin, true, `${username} must NOT be admin`);
    assert.notEqual(body.user.isOwner, true, `${username} must NOT be owner`);
    return { id: body.user.id, name, username, cookie };
  }

  async function sendFriendRequest(from: RegularTestAccount, to: RegularTestAccount): Promise<string> {
    const res = await fetch(`${baseUrl}/api/friends/request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: from.cookie,
      },
      body: JSON.stringify({ targetUserId: to.id }),
    });
    assert.equal(res.status, 200);
    const snap = (await fetch(`${baseUrl}/api/friends`, {
      headers: { Cookie: to.cookie },
    }).then((r) => r.json())) as {
      incomingRequests: Array<{ id: string; fromUserId: string }>;
    };
    const match = snap.incomingRequests.find((r) => r.fromUserId === from.id);
    assert.ok(match, 'Incoming friend request must exist');
    return match.id;
  }

  async function acceptFriendRequest(recipient: RegularTestAccount, requestId: string): Promise<void> {
    const res = await fetch(`${baseUrl}/api/friends/respond`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: recipient.cookie,
      },
      body: JSON.stringify({ requestId, action: 'accept' }),
    });
    assert.equal(res.status, 200);
  }

  async function makeFriends(u1: RegularTestAccount, u2: RegularTestAccount): Promise<void> {
    const reqId = await sendFriendRequest(u1, u2);
    await acceptFriendRequest(u2, reqId);
  }

  async function startAndConfirmStream(
    host: RegularTestAccount,
    opts: {
      title: string;
      preferredTransport: 'livekit' | 'p2p';
      isPrivate?: boolean;
    },
  ): Promise<StartStreamResponse> {
    const startRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: host.cookie,
      },
      body: JSON.stringify({
        title: opts.title,
        hostName: host.name,
        quality: '1080p',
        fps: 60,
        isPrivate: Boolean(opts.isPrivate),
        preferredTransport: opts.preferredTransport,
      }),
    });
    assert.equal(startRes.status, 201);
    const data = (await startRes.json()) as StartStreamResponse;
    const confirmRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(data.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Secret': data.hostSecret,
          Cookie: host.cookie,
        },
        body: JSON.stringify({ actualWidth: 1920, actualHeight: 1080, actualFps: 60 }),
      },
    );
    assert.equal(confirmRes.status, 200);
    return data;
  }

  const openSseClosers: Array<() => void> = [];

  try {
    // Register 6 regular non-admin users:
    // Group 1: Alice, Bob, Carol
    // Group 2: Dave, Eve
    // Pending user: Frank (sends request to Alice, NOT yet accepted)
    const alice = await registerRegularUser('Alice', 'alice_priv', 'alice.priv@example.com');
    const bob = await registerRegularUser('Bob', 'bob_priv', 'bob.priv@example.com');
    const carol = await registerRegularUser('Carol', 'carol_priv', 'carol.priv@example.com');
    const dave = await registerRegularUser('Dave', 'dave_priv', 'dave.priv@example.com');
    const eve = await registerRegularUser('Eve', 'eve_priv', 'eve.priv@example.com');
    const frank = await registerRegularUser('Frank', 'frank_priv', 'frank.priv@example.com');

    // Group 1 friendships
    await makeFriends(alice, bob);
    await makeFriends(alice, carol);
    await makeFriends(bob, carol);

    // Group 2 friendship (completely isolated from Group 1)
    await makeFriends(dave, eve);

    // Pending request: Frank -> Alice (NOT accepted yet)
    const frankPendingReqId = await sendFriendRequest(frank, alice);

    // Open SSE streams for Bob (Group 1), Dave (Group 2), and Frank (pending)
    const bobSse = await openSseStream(baseUrl, { Cookie: bob.cookie });
    const daveSse = await openSseStream(baseUrl, { Cookie: dave.cookie });
    const frankSse = await openSseStream(baseUrl, { Cookie: frank.cookie });
    openSseClosers.push(bobSse.close, daveSse.close, frankSse.close);

    // -----------------------------------------------------------------------
    // SCENARIO 1 & 9: Unauthenticated access blocked everywhere
    // -----------------------------------------------------------------------
    const anonList = (await fetch(`${baseUrl}/api/streams`).then((r) => r.json())) as {
      streams: unknown[];
    };
    assert.equal(anonList.streams.length, 0, 'Unauthenticated /api/streams must return []');

    const anonSse = await fetch(`${baseUrl}/api/streams/events`);
    assert.equal(anonSse.status, 401, 'Unauthenticated SSE must return 401');

    const anonStart = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ quality: '1080p', fps: 60 }),
    });
    assert.equal(anonStart.status, 401, 'Unauthenticated /start must return 401');

    // -----------------------------------------------------------------------
    // SCENARIO 1, 2, 3, 5: Alice (Group 1) & Dave (Group 2) go live simultaneously
    // -----------------------------------------------------------------------
    const aliceLkStream = await startAndConfirmStream(alice, {
      title: 'Alice LiveKit Privada Amigos',
      preferredTransport: 'livekit',
    });
    const daveLkStream = await startAndConfirmStream(dave, {
      title: 'Dave Grupo 2',
      preferredTransport: 'livekit',
    });

    // Group 1 (Bob, Carol) sees ONLY Alice's stream; Group 2 (Eve) sees ONLY Dave's stream
    const bobList = (await fetch(`${baseUrl}/api/streams`, {
      headers: { Cookie: bob.cookie },
    }).then((r) => r.json())) as { streams: Array<{ roomName: string }> };
    assert.deepEqual(
      bobList.streams.map((s) => s.roomName),
      [aliceLkStream.stream.roomName],
      'Bob must see ONLY Alice stream',
    );

    const carolList = (await fetch(`${baseUrl}/api/streams`, {
      headers: { Cookie: carol.cookie },
    }).then((r) => r.json())) as { streams: Array<{ roomName: string }> };
    assert.deepEqual(
      carolList.streams.map((s) => s.roomName),
      [aliceLkStream.stream.roomName],
      'Carol must see ONLY Alice stream',
    );

    const eveList = (await fetch(`${baseUrl}/api/streams`, {
      headers: { Cookie: eve.cookie },
    }).then((r) => r.json())) as { streams: Array<{ roomName: string }> };
    assert.deepEqual(
      eveList.streams.map((s) => s.roomName),
      [daveLkStream.stream.roomName],
      'Eve (Group 2) must see ONLY Dave stream',
    );

    // Pending friend (Frank) sees ZERO streams
    const frankListBefore = (await fetch(`${baseUrl}/api/streams`, {
      headers: { Cookie: frank.cookie },
    }).then((r) => r.json())) as { streams: Array<{ roomName: string }> };
    assert.equal(frankListBefore.streams.length, 0, 'Pending friend must NOT see streams');

    // Verify SSE event isolation
    await waitFor(
      () =>
        bobSse.events.some(
          (e) => e.type === 'stream:started' && e.stream.roomName === aliceLkStream.stream.roomName,
        ),
      2500,
      'Bob SSE receives Alice stream:started',
    );
    assert.equal(
      bobSse.events.some(
        (e) => e.type === 'stream:started' && e.stream.roomName === daveLkStream.stream.roomName,
      ),
      false,
      'Bob SSE must NEVER receive Dave (Group 2) events',
    );
    assert.equal(
      daveSse.events.some(
        (e) => e.type === 'stream:started' && e.stream.roomName === aliceLkStream.stream.roomName,
      ),
      false,
      'Dave SSE must NEVER receive Alice (Group 1) events',
    );
    assert.equal(
      frankSse.events.some(
        (e) => e.type === 'stream:started' && e.stream.roomName === aliceLkStream.stream.roomName,
      ),
      false,
      'Pending friend Frank SSE must NEVER receive Alice events',
    );

    // -----------------------------------------------------------------------
    // SCENARIO 1: Bidirectional friendship — Bob watches Alice, and Bob starts
    // a stream that Alice watches
    // -----------------------------------------------------------------------
    const bobJoinAliceRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceLkStream.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: bob.cookie,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(bobJoinAliceRes.status, 200);
    const bobJoinAlice = (await bobJoinAliceRes.json()) as JoinStreamResponse;
    assert.equal(bobJoinAlice.transport, 'livekit');
    assert.ok(bobJoinAlice.token.length > 10);

    const bobStream = await startAndConfirmStream(bob, {
      title: 'Live de Bob para Alice',
      preferredTransport: 'livekit',
    });
    const aliceJoinBobRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(bobStream.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: alice.cookie,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(aliceJoinBobRes.status, 200, 'Bidirectional friendship must allow Alice to watch Bob');

    // -----------------------------------------------------------------------
    // SCENARIO 2, 4, 5: Direct link / roomName / leaked accessCode blocked for
    // non-friends, pending friends, and unauthenticated users
    // -----------------------------------------------------------------------
    const aliceCodeStream = await startAndConfirmStream(alice, {
      title: 'Alice Com Codigo Extra',
      preferredTransport: 'livekit',
      isPrivate: true,
    });
    assert.ok(aliceCodeStream.accessCode);

    // Dave (non-friend) tries direct link to Alice's normal stream -> 403
    const daveJoinNormal = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceLkStream.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: dave.cookie },
        body: JSON.stringify({}),
      },
    );
    assert.equal(daveJoinNormal.status, 403);
    const daveJoinNormalBody = (await daveJoinNormal.json()) as Record<string, unknown>;
    assert.equal(daveJoinNormalBody.stream, undefined, 'No stream metadata leaked on 403');
    assert.equal(daveJoinNormalBody.token, undefined);

    // Dave tries direct link to Alice's code-protected stream WITHOUT revealing requiresAccessCode
    const daveJoinCodeDirect = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceCodeStream.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: dave.cookie },
        body: JSON.stringify({ accessCode: aliceCodeStream.accessCode }),
      },
    );
    assert.equal(daveJoinCodeDirect.status, 403);
    const daveCodeDirectBody = (await daveJoinCodeDirect.json()) as Record<string, unknown>;
    assert.equal(daveCodeDirectBody.requiresAccessCode, undefined, 'Must NOT reveal requiresAccessCode to non-friends');

    // Dave tries /join-by-code with LEAKED valid accessCode -> 403
    const daveJoinByCode = await fetch(`${baseUrl}/api/streams/join-by-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: dave.cookie },
      body: JSON.stringify({ accessCode: aliceCodeStream.accessCode }),
    });
    assert.equal(daveJoinByCode.status, 403, 'Leaked accessCode must NEVER grant access to non-friend');

    // Unauthenticated user tries /join & /join-by-code -> 401
    const anonJoin = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceLkStream.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    assert.equal(anonJoin.status, 401);

    const anonJoinCode = await fetch(`${baseUrl}/api/streams/join-by-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessCode: aliceCodeStream.accessCode }),
    });
    assert.equal(anonJoinCode.status, 401);

    // Pending friend (Frank) tries /join -> 403
    const frankJoinPending = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceLkStream.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: frank.cookie },
        body: JSON.stringify({}),
      },
    );
    assert.equal(frankJoinPending.status, 403, 'Pending friend request must NOT grant access');

    // Alice ACCEPTS Frank -> Frank IMMEDIATELY gets SSE visibility & 200 on /join
    await acceptFriendRequest(alice, frankPendingReqId);
    await waitFor(
      () =>
        frankSse.events.some(
          (e) => e.type === 'stream:started' && e.stream.roomName === aliceLkStream.stream.roomName,
        ),
      2500,
      'Frank receives Alice stream:started immediately after acceptance',
    );
    const frankJoinAccepted = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceLkStream.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: frank.cookie },
        body: JSON.stringify({}),
      },
    );
    assert.equal(frankJoinAccepted.status, 200, 'Accepted friend must gain immediate access');

    // -----------------------------------------------------------------------
    // SCENARIO 10: /rejoin rejects another authenticated user even with hostSecret
    // -----------------------------------------------------------------------
    const spoofRejoin = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceLkStream.stream.roomName)}/rejoin`,
      {
        method: 'POST',
        headers: {
          'X-Host-Secret': aliceLkStream.hostSecret,
          Cookie: bob.cookie,
        },
      },
    );
    assert.equal(spoofRejoin.status, 403, 'Another authenticated user cannot rejoin host room even with hostSecret');

    // -----------------------------------------------------------------------
    // SCENARIO 6 & 7: WebRTC P2P + Cloudflare TURN active session + LiveKit
    // BOTH immediately revoked when Alice unfriends Bob!
    // -----------------------------------------------------------------------
    const aliceP2pStream = await startAndConfirmStream(alice, {
      title: 'Alice P2P + Cloudflare TURN',
      preferredTransport: 'p2p',
    });
    assert.equal(aliceP2pStream.transport, 'p2p');
    assert.ok(aliceP2pStream.p2p);
    assert.equal(aliceP2pStream.p2p.hasTurn, true, 'Cloudflare TURN must be active on host bootstrap');
    assert.equal(aliceP2pStream.p2p.hasTurnTls443, true, 'Cloudflare TURN TLS 443 must be active');
    assert.ok(cloudflareTurnCalls >= 1, 'Cloudflare TURN API must have been called');

    const bobJoinP2pRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceP2pStream.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: bob.cookie,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(bobJoinP2pRes.status, 200);
    const bobJoinP2p = (await bobJoinP2pRes.json()) as JoinStreamResponse;
    assert.equal(bobJoinP2p.transport, 'p2p');
    assert.ok(bobJoinP2p.p2p);
    assert.equal(bobJoinP2p.p2p.hasTurn, true, 'Cloudflare TURN must be active on viewer bootstrap');
    assert.equal(bobJoinP2p.p2p.signalingProvider, 'backend-ws');

    // Connect real P2PRoomSession for Alice (host) and Bob (viewer) over /api/ws
    const createP2pSession = (
      roomName: string,
      bootstrap: P2PSignalingBootstrap,
      callbacks: {
        onRemoteTrack?: (id: string) => void;
        onAccessRevoked?: (reason: string) => void;
      } = {},
    ) =>
      new P2PRoomSession({
        roomName,
        bootstrap,
        transport: new BackendWebSocketSignalingTransport({
          roomName,
          channelId: bootstrap.channelId,
          peerId: bootstrap.peerId,
          signalingToken: bootstrap.signalingToken,
          wsEndpointUrl,
        }),
        peerConnectionFactory: (cfg) =>
          new FakeRTCPeerConnection(cfg) as unknown as RTCPeerConnection,
        callbacks: {
          onRemoteTrack: (info) => callbacks.onRemoteTrack?.(`${info.kind}:${info.track.id}`),
          onAccessRevoked: callbacks.onAccessRevoked,
        },
      });

    const aliceP2pSession = createP2pSession(aliceP2pStream.stream.roomName, aliceP2pStream.p2p);
    await aliceP2pSession.connect();
    await aliceP2pSession.setLocalTracks(
      new FakeMediaStreamTrack('alice-p2p-vid', 'video') as unknown as MediaStreamTrack,
      null,
    );

    const bobReceivedTracks = new Set<string>();
    let bobRevokedReason: string | null = null;
    const bobP2pSession = createP2pSession(aliceP2pStream.stream.roomName, bobJoinP2p.p2p, {
      onRemoteTrack: (t) => bobReceivedTracks.add(t),
      onAccessRevoked: (reason) => {
        bobRevokedReason = reason;
      },
    });
    await bobP2pSession.connect();

    await waitFor(
      () =>
        aliceP2pSession.getConnectedPeerCount() === 1 &&
        bobReceivedTracks.has('video:alice-p2p-vid'),
      4000,
      'Alice <-> Bob P2P video stream connected',
    );

    // Save Bob's valid P2P signaling token before unfriend to verify reconnect rejection!
    const bobOldP2pToken = bobJoinP2p.p2p.signalingToken;

    // NOW ALICE UNFRIENDS BOB -> IMMEDIATE REVOCATION ACROSS LIVEKIT + P2P + SSE + LISTING
    const unfriendRes = await fetch(`${baseUrl}/api/friends/${encodeURIComponent(bob.id)}`, {
      method: 'DELETE',
      headers: {
        'X-Requested-With': 'BlackStream',
        Cookie: alice.cookie,
      },
    });
    assert.equal(unfriendRes.status, 200);

    // 1. LiveKit: onRemoveParticipant MUST be invoked for Bob's viewer identity
    await waitFor(
      () =>
        removedLiveKitParticipants.some(
          (p) =>
            p.roomName === aliceLkStream.stream.roomName &&
            p.identity === bobJoinAlice.viewerIdentity,
        ),
      2500,
      'LiveKit removeParticipant called for Bob',
    );

    // 2. SSE: Bob MUST receive stream:revoked for Alice's streams
    await waitFor(
      () =>
        bobSse.events.some(
          (e) => e.type === 'stream:revoked' && e.roomName === aliceLkStream.stream.roomName,
        ) &&
        bobSse.events.some(
          (e) => e.type === 'stream:revoked' && e.roomName === aliceP2pStream.stream.roomName,
        ),
      2500,
      'Bob SSE receives stream:revoked for Alice streams',
    );

    // 3. WebRTC P2P: Bob's session receives onAccessRevoked AND Alice closes Bob's PeerConnection
    await waitFor(
      () => bobRevokedReason !== null && aliceP2pSession.getConnectedPeerCount() === 0,
      3000,
      'P2P viewer revoked and host peer connection dropped to 0',
    );

    // 4. Listing: Bob no longer sees any of Alice's streams (only his own Bob stream)
    const bobListAfterUnfriend = (await fetch(`${baseUrl}/api/streams`, {
      headers: { Cookie: bob.cookie },
    }).then((r) => r.json())) as { streams: Array<{ roomName: string }> };
    assert.equal(
      bobListAfterUnfriend.streams.some((s) => s.roomName === aliceLkStream.stream.roomName),
      false,
      'Bob listing must NOT include Alice LiveKit stream after unfriend',
    );
    assert.equal(
      bobListAfterUnfriend.streams.some((s) => s.roomName === aliceP2pStream.stream.roomName),
      false,
      'Bob listing must NOT include Alice P2P stream after unfriend',
    );

    // -----------------------------------------------------------------------
    // SCENARIO 7 (Reconnection bypass protection):
    // Bob cannot re-join via HTTP /join AND cannot reconnect /api/ws with old token
    // -----------------------------------------------------------------------
    const bobRetryJoinLk = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceLkStream.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: bob.cookie },
        body: JSON.stringify({}),
      },
    );
    assert.equal(bobRetryJoinLk.status, 403, 'Unfriended Bob must be blocked on HTTP /join retry');

    const bobRetryJoinP2p = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceP2pStream.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: bob.cookie },
        body: JSON.stringify({}),
      },
    );
    assert.equal(bobRetryJoinP2p.status, 403, 'Unfriended Bob must be blocked on P2P /join retry');

    // Old valid HMAC P2P token MUST be rejected on /api/ws upgrade with 401
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(
        `${wsEndpointUrl}?p2pToken=${encodeURIComponent(bobOldP2pToken)}`,
      );
      let settled = false;
      ws.once('unexpected-response', (_req, res) => {
        settled = true;
        assert.equal(res.statusCode, 401, 'Revoked P2P token must be rejected with 401 on WS upgrade');
        resolve();
      });
      ws.once('open', () => {
        ws.close();
        if (!settled) {
          settled = true;
          reject(new Error('Revoked P2P token should NEVER be allowed to reconnect /api/ws'));
        }
      });
      ws.once('error', () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });
    });

    // Carol (still Alice's friend) can STILL watch Alice's stream without disruption
    const carolStillAllowed = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceP2pStream.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: carol.cookie },
        body: JSON.stringify({}),
      },
    );
    assert.equal(carolStillAllowed.status, 200, 'Other accepted friends must remain unaffected');

    await Promise.all([
      aliceP2pSession.disconnect(true),
      bobP2pSession.disconnect(false),
    ]);
  } finally {
    for (const close of openSseClosers) close();
    globalThis.fetch = originalFetch;
    if (prevCfKey === undefined) delete process.env.CLOUDFLARE_TURN_KEY_ID;
    else process.env.CLOUDFLARE_TURN_KEY_ID = prevCfKey;
    if (prevCfTok === undefined) delete process.env.CLOUDFLARE_TURN_API_TOKEN;
    else process.env.CLOUDFLARE_TURN_API_TOKEN = prevCfTok;
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Supabase mode friends-only privacy: Bearer JWT auth, listing, SSE, /join, /revoke-access, and P2P WS enforcement with regular non-admin UUIDs', async () => {
  setupTestEnv();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-supa-friends-'));

  const userA = '11111111-1111-4111-8111-111111111111';
  const userB = '22222222-2222-4222-8222-222222222222';
  const userC = '33333333-3333-4333-8333-333333333333';

  const tokAlice = 'supa-jwt-token-alice-regular-0001';
  const tokBob = 'supa-jwt-token-bob-regular-000002';
  const tokCharlie = 'supa-jwt-token-charlie-regular-03';

  const tokenToUser: Record<string, { id: string; email: string; name: string }> = {
    [tokAlice]: { id: userA, email: 'alice.supa@example.com', name: 'Alice Supa' },
    [tokBob]: { id: userB, email: 'bob.supa@example.com', name: 'Bob Supa' },
    [tokCharlie]: { id: userC, email: 'charlie.supa@example.com', name: 'Charlie Supa' },
  };

  // Dynamic accepted friendship graph in Supabase mock
  const friendPairs = new Set<string>([`${userA}::${userB}`]);
  const pairKey = (a: string, b: string) => (a < b ? `${a}::${b}` : `${b}::${a}`);

  setSupabaseVerifierOverride(async (token) => {
    const info = tokenToUser[token];
    if (!info) return null;
    return {
      id: info.id,
      email: info.email,
      name: info.name,
      emailConfirmed: true,
    };
  });

  setStreamFriendshipVerifierOverride(
    async (a, b) => friendPairs.has(pairKey(a, b)),
    async (uid) => {
      const ids: string[] = [];
      for (const key of friendPairs) {
        const [x, y] = key.split('::');
        if (x === uid) ids.push(y);
        else if (y === uid) ids.push(x);
      }
      return ids;
    },
  );

  const removedParticipants: Array<{ roomName: string; identity: string }> = [];
  const { createAppServer } = await import('../server.ts');
  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
    onCreateRoom: async () => {},
    onProbeLiveKit: async () => ({
      outcome: 'ok',
      httpStatus: 200,
      detail: 'OK',
      checkedAt: Date.now(),
    }),
    onRemoveParticipant: async ({ roomName, identity }) => {
      removedParticipants.push({ roomName, identity });
    },
  });

  const addr = server.httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsEndpointUrl = `ws://127.0.0.1:${addr.port}/api/ws`;
  const sseClosers: Array<() => void> = [];

  try {
    // Open SSE for Bob (friend) and Charlie (non-friend) via Bearer JWT
    const bobSse = await openSseStream(baseUrl, { Authorization: `Bearer ${tokBob}` });
    const charlieSse = await openSseStream(baseUrl, { Authorization: `Bearer ${tokCharlie}` });
    sseClosers.push(bobSse.close, charlieSse.close);

    // Alice starts a LiveKit stream and a P2P stream with Supabase Bearer JWT
    const startLkRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokAlice}`,
      },
      body: JSON.stringify({
        title: 'Supabase LiveKit Amigos',
        quality: '1080p',
        fps: 60,
        preferredTransport: 'livekit',
      }),
    });
    assert.equal(startLkRes.status, 201);
    const lkData = (await startLkRes.json()) as StartStreamResponse;
    await fetch(`${baseUrl}/api/streams/${encodeURIComponent(lkData.stream.roomName)}/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokAlice}`,
        'X-Host-Secret': lkData.hostSecret,
      },
      body: JSON.stringify({ actualWidth: 1920, actualHeight: 1080, actualFps: 60 }),
    });

    const startP2pRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokAlice}`,
      },
      body: JSON.stringify({
        title: 'Supabase P2P Amigos',
        quality: '720p',
        fps: 60,
        preferredTransport: 'p2p',
      }),
    });
    assert.equal(startP2pRes.status, 201);
    const p2pData = (await startP2pRes.json()) as StartStreamResponse;
    await fetch(`${baseUrl}/api/streams/${encodeURIComponent(p2pData.stream.roomName)}/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokAlice}`,
        'X-Host-Secret': p2pData.hostSecret,
      },
      body: JSON.stringify({ actualWidth: 1280, actualHeight: 720, actualFps: 60 }),
    });

    // Listing: Bob sees 2 streams, Charlie sees 0
    const bobList = (await fetch(`${baseUrl}/api/streams`, {
      headers: { Authorization: `Bearer ${tokBob}` },
    }).then((r) => r.json())) as { streams: Array<{ roomName: string }> };
    assert.equal(bobList.streams.length, 2);

    const charlieList = (await fetch(`${baseUrl}/api/streams`, {
      headers: { Authorization: `Bearer ${tokCharlie}` },
    }).then((r) => r.json())) as { streams: Array<{ roomName: string }> };
    assert.equal(charlieList.streams.length, 0);

    // SSE: Bob received stream:started, Charlie did NOT
    await waitFor(
      () => bobSse.events.some((e) => e.type === 'stream:started' && e.stream.roomName === lkData.stream.roomName),
      2500,
      'Supabase Bob SSE receives stream:started',
    );
    assert.equal(
      charlieSse.events.some((e) => e.type === 'stream:started'),
      false,
      'Supabase Charlie SSE must NOT receive friend streams',
    );

    // Charlie cannot join -> 403
    const charlieJoin = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(lkData.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokCharlie}` },
        body: JSON.stringify({}),
      },
    );
    assert.equal(charlieJoin.status, 403);

    // Bob joins both LiveKit & P2P streams -> 200
    const bobJoinLk = (await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(lkData.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokBob}` },
        body: JSON.stringify({}),
      },
    ).then((r) => r.json())) as JoinStreamResponse;
    assert.ok(bobJoinLk.token);

    const bobJoinP2p = (await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(p2pData.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokBob}` },
        body: JSON.stringify({}),
      },
    ).then((r) => r.json())) as JoinStreamResponse;
    assert.ok(bobJoinP2p.p2p?.signalingToken);

    // Calling /api/streams/revoke-access while STILL friends must NOT revoke (server re-verifies!)
    const prematureRevoke = await fetch(`${baseUrl}/api/streams/revoke-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokAlice}` },
      body: JSON.stringify({ otherUserId: userB }),
    });
    assert.equal(prematureRevoke.status, 200);
    const prematureBody = (await prematureRevoke.json()) as { revoked: boolean };
    assert.equal(prematureBody.revoked, false, 'Must NOT revoke while friendship is still active');

    // Remove friendship in Supabase graph + call /api/streams/revoke-access
    friendPairs.delete(pairKey(userA, userB));
    const revokeRes = await fetch(`${baseUrl}/api/streams/revoke-access`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokAlice}` },
      body: JSON.stringify({ otherUserId: userB }),
    });
    assert.equal(revokeRes.status, 200);
    const revokeBody = (await revokeRes.json()) as { revoked: boolean };
    assert.equal(revokeBody.revoked, true);

    await waitFor(
      () =>
        removedParticipants.some(
          (p) => p.roomName === lkData.stream.roomName && p.identity === bobJoinLk.viewerIdentity,
        ) &&
        bobSse.events.some(
          (e) => e.type === 'stream:revoked' && e.roomName === lkData.stream.roomName,
        ),
      2500,
      'Supabase LiveKit & SSE revocation triggered',
    );

    // Bob's old Supabase P2P token is rejected on /api/ws upgrade
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(
        `${wsEndpointUrl}?p2pToken=${encodeURIComponent(bobJoinP2p.p2p!.signalingToken)}`,
      );
      let done = false;
      ws.once('unexpected-response', (_req, res) => {
        done = true;
        assert.equal(res.statusCode, 401);
        resolve();
      });
      ws.once('open', () => {
        ws.close();
        if (!done) {
          done = true;
          reject(new Error('Revoked Supabase P2P token must not open WS'));
        }
      });
      ws.once('error', () => {
        if (!done) {
          done = true;
          resolve();
        }
      });
    });
  } finally {
    for (const close of sseClosers) close();
    setSupabaseVerifierOverride(null);
    setStreamFriendshipVerifierOverride(null, null);
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
