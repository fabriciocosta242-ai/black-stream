import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { setSupabaseVerifierOverride } from '../src/server/supabaseVerifier.ts';
import { setStreamFriendshipVerifierOverride } from '../src/server/streamAuth.ts';
import {
  GUEST_STREAM_COOKIE_NAME,
  GuestStreamSessionManager,
  InviteBruteForceLimiter,
  formatInviteCode,
  generateHighEntropyInviteCode,
  normalizeInviteCode,
} from '../src/server/guestStreamAuth.ts';
import { BackendWebSocketSignalingTransport } from '../src/lib/p2pSignaling.ts';
import { P2PRoomSession } from '../src/lib/p2pStreamEngine.ts';
import type {
  AdminStreamDiagnosticsResponse,
  JoinStreamResponse,
  PublicStream,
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
  senders: Array<{
    track: MediaStreamTrack | null;
    setParameters: () => Promise<void>;
    getParameters: () => RTCRtpSendParameters;
  }> = [];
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
          candidate:
            'candidate:1 1 tcp 16777215 203.0.113.10 443 typ relay raddr 10.0.0.2 rport 50000',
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
        const track = new FakeMediaStreamTrack(
          id,
          kind,
        ) as unknown as MediaStreamTrack;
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

function extractCookiePair(res: Response, cookieName: string): string | null {
  const getSetCookie = (
    res.headers as Headers & { getSetCookie?: () => string[] }
  ).getSetCookie;
  const setCookies =
    typeof getSetCookie === 'function'
      ? getSetCookie.call(res.headers)
      : [res.headers.get('set-cookie') ?? ''].filter(Boolean);
  for (const raw of setCookies) {
    const firstPart = raw.split(';')[0]?.trim() ?? '';
    if (firstPart.startsWith(`${cookieName}=`)) {
      return firstPart;
    }
  }
  return null;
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
    headers: {
      Accept: 'text/event-stream',
      ...headers,
    },
    signal: controller.signal,
  });
  assert.equal(res.status, 200, 'SSE endpoint should return 200');
  assert.ok(res.body, 'SSE response must have a readable body');

  const events: StreamServerEvent[] = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  void (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf('\n\n');
        while (idx !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const dataLines = frame
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trim());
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

test('GuestStreamAuth unit checks: HMAC-signed server guest sessions, high-entropy invite codes, and brute-force rate limiter', () => {
  const manager = new GuestStreamSessionManager('stage2-unit-test-secret');
  const { session, signedToken } = manager.issueSession(10_000);
  assert.equal(session.guestSessionId.length, 48, 'guestSessionId must have 24-byte hex entropy');

  const setCookie = manager.buildSetCookieHeader(signedToken);
  assert.ok(setCookie.includes(`${GUEST_STREAM_COOKIE_NAME}=`));
  assert.ok(setCookie.includes('HttpOnly'));

  const verified = manager.verifySignedToken(signedToken, 10_500);
  assert.equal(verified?.guestSessionId, session.guestSessionId);
  assert.equal(
    manager.verifySignedToken('forged-id.deadbeef', 10_500),
    null,
    'Forged guest session tokens must always be rejected',
  );
  assert.equal(
    manager.verifySignedToken(`${session.guestSessionId}.${'0'.repeat(64)}`, 10_500),
    null,
    'Tampered HMAC signatures must be rejected',
  );

  const codes = new Set<string>();
  for (let i = 0; i < 40; i++) {
    const raw = generateHighEntropyInviteCode(codes);
    const formatted = formatInviteCode(raw);
    assert.match(formatted, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    codes.add(raw);
  }
  assert.equal(codes.size, 40, 'High-entropy invite codes should be unique');
  assert.equal(normalizeInviteCode(' ab2c - 3d4e - 5f6g '), 'AB2C3D4E5F6G');
  assert.equal(formatInviteCode('ab2c3d4e5f6g'), 'AB2C-3D4E-5F6G');

  let now = 10_000;
  const limiter = new InviteBruteForceLimiter({
    maxFailures: 3,
    windowMs: 60_000,
  });
  assert.equal(limiter.check('198.51.100.5', now).allowed, true);
  limiter.recordFailure('198.51.100.5', now);
  limiter.recordFailure('198.51.100.5', now);
  assert.equal(limiter.check('198.51.100.5', now).allowed, true);
  limiter.recordFailure('198.51.100.5', now);
  const blocked = limiter.check('198.51.100.5', now);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);
  now += 61_000;
  assert.equal(limiter.check('198.51.100.5', now).allowed, true);
});

test('Stage 2 end-to-end: Guest Private Lives, single-button auto privacy, invite revoke/regenerate/expire/rate-limit, LiveKit->P2P+TURN auto fallback, isolation, Stage 1 friends preservation, and Owner-only diagnostics', async () => {
  setupTestEnv();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-guest-stage2-'));

  const removedLiveKitParticipants: Array<{ roomName: string; identity: string }> = [];
  const originalFetch = globalThis.fetch;
  const originalRtc = globalThis.RTCPeerConnection;

  const prevCfKey = process.env.CLOUDFLARE_TURN_KEY_ID;
  const prevCfTok = process.env.CLOUDFLARE_TURN_API_TOKEN;
  const prevOwnerEmail = process.env.BLACK_STREAM_OWNER_EMAIL;
  const prevOwnerId = process.env.BLACK_STREAM_OWNER_USER_ID;
  const ownerUid = '00000000-0000-4000-8000-000000000001';
  process.env.CLOUDFLARE_TURN_KEY_ID = 'cf_stage2_key_id';
  process.env.CLOUDFLARE_TURN_API_TOKEN = 'cf_stage2_super_secret_token';
  process.env.BLACK_STREAM_OWNER_EMAIL = 'owner@blackstream.local';
  process.env.BLACK_STREAM_OWNER_USER_ID = ownerUid;

  let cloudflareTurnCalls = 0;
  let liveKitProbeMode: 'ok' | 'bandwidth-exceeded' = 'ok';

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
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
            username: 'cf-stage2-temp-user',
            credential: 'cf-stage2-temp-cred',
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  (globalThis as unknown as { RTCPeerConnection: typeof FakeRTCPeerConnection }).RTCPeerConnection =
    FakeRTCPeerConnection;

  const tokAlice = 'supa-stage2-jwt-alice-regular-0001';
  const tokBob = 'supa-stage2-jwt-bob-regular-000002';
  const tokCharlie = 'supa-stage2-jwt-charlie-regular-03';
  const tokSolo = 'supa-stage2-jwt-solo-regular-00004';
  const tokOwner = 'supa-stage2-jwt-owner-admin-000000';

  const uidAlice = '11111111-1111-4111-8111-111111111101';
  const uidBob = '22222222-2222-4222-8222-222222222202';
  const uidCharlie = '33333333-3333-4333-8333-333333333303';
  const uidSolo = '44444444-4444-4444-8444-444444444404';

  // Regular accounts (Alice, Bob, Charlie, Solo) + Owner
  const accounts: Record<
    string,
    { id: string; email: string; name: string }
  > = {
    [tokAlice]: {
      id: uidAlice,
      email: 'alice@example.com',
      name: 'Alice',
    },
    [tokBob]: {
      id: uidBob,
      email: 'bob@example.com',
      name: 'Bob',
    },
    [tokCharlie]: {
      id: uidCharlie,
      email: 'charlie@example.com',
      name: 'Charlie',
    },
    [tokSolo]: {
      id: uidSolo,
      email: 'solo@example.com',
      name: 'Solo',
    },
    [tokOwner]: {
      id: ownerUid,
      email: 'owner@blackstream.local',
      name: 'Owner',
    },
  };

  // Accepted friendships: Alice <-> Bob ONLY (Charlie & Solo have 0 friends with Alice)
  const acceptedFriendships = new Set<string>([
    `${uidAlice}:${uidBob}`,
    `${uidBob}:${uidAlice}`,
  ]);

  setSupabaseVerifierOverride(async (token: string) => {
    const acc = accounts[token];
    if (!acc) return null;
    return {
      id: acc.id,
      email: acc.email,
      name: acc.name,
      emailConfirmed: true,
    };
  });

  setStreamFriendshipVerifierOverride(
    async (userIdA: string, userIdB: string) =>
      acceptedFriendships.has(`${userIdA}:${userIdB}`),
    async (userId: string) => {
      const out: string[] = [];
      for (const pair of acceptedFriendships) {
        const [a, b] = pair.split(':');
        if (a === userId && b) out.push(b);
      }
      return out;
    },
  );

  const { createAppServer } = await import('../server.ts');
  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
    onCreateRoom: async () => {},
    onProbeLiveKit: async () =>
      liveKitProbeMode === 'ok'
        ? {
            outcome: 'ok',
            httpStatus: 200,
            detail: 'LiveKit ok',
            checkedAt: Date.now(),
          }
        : {
            outcome: 'bandwidth-exceeded',
            httpStatus: 429,
            detail: 'LiveKit bandwidth limit exceeded',
            checkedAt: Date.now(),
          },
    onRemoveParticipant: async ({ roomName, identity }) => {
      removedLiveKitParticipants.push({ roomName, identity });
    },
  });

  const addr = server.httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsEndpointUrl = `ws://127.0.0.1:${addr.port}/api/ws`;
  const activeSse: SseCollector[] = [];

  try {
    // -------------------------------------------------------------------------
    // SCENARIO 1 & 2: Authenticated user (Alice with friend Bob, Solo with 0 friends)
    // starts broadcast -> NO invite code generated, private for accepted friends only
    // -------------------------------------------------------------------------
    const aliceStartRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokAlice}`,
      },
      body: JSON.stringify({
        title: 'Partida da Alice',
        hostName: 'Alice',
        quality: '1440p',
        fps: 120,
        hasTabAudio: true,
        displaySurface: 'window',
        preferredTransport: 'auto',
      }),
    });
    assert.equal(aliceStartRes.status, 201);
    const aliceStart = (await aliceStartRes.json()) as StartStreamResponse;
    assert.equal(aliceStart.stream.streamMode, 'friends');
    assert.equal(aliceStart.stream.quality, '1440p');
    assert.equal(aliceStart.stream.fps, 120);
    assert.equal(aliceStart.stream.hasTabAudio, true);
    assert.equal(aliceStart.stream.displaySurface, 'window');
    assert.equal(
      aliceStart.inviteCode,
      undefined,
      'Authenticated friends stream MUST NOT generate guest invite code',
    );
    assert.equal(
      aliceStart.accessCode,
      undefined,
      'Default authenticated stream MUST NOT generate access code',
    );

    const confirmAlice = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceStart.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokAlice}`,
          'X-Host-Secret': aliceStart.hostSecret,
        },
        body: JSON.stringify({
          hasTabAudio: true,
          displaySurface: 'window',
        }),
      },
    );
    assert.equal(confirmAlice.status, 200);

    // Solo user (0 friends) starts a broadcast
    const soloStartRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokSolo}`,
      },
      body: JSON.stringify({
        title: 'Live Isolada do Solo',
        hostName: 'Solo',
        quality: '720p',
        fps: 30,
        hasTabAudio: false,
        displaySurface: 'browser',
      }),
    });
    assert.equal(soloStartRes.status, 201);
    const soloStart = (await soloStartRes.json()) as StartStreamResponse;
    assert.equal(soloStart.stream.streamMode, 'friends');
    assert.equal(soloStart.inviteCode, undefined);
    await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(soloStart.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokSolo}`,
          'X-Host-Secret': soloStart.hostSecret,
        },
        body: JSON.stringify({}),
      },
    );

    // Visibility check: Bob sees ONLY Alice's stream; Charlie sees NONE; Solo sees ONLY own stream; Guest sees NONE
    const bobList = (await (
      await fetch(`${baseUrl}/api/streams`, {
        headers: { Authorization: `Bearer ${tokBob}` },
      })
    ).json()) as { streams: PublicStream[] };
    assert.deepEqual(
      bobList.streams.map((s) => s.roomName),
      [aliceStart.stream.roomName],
      'Accepted friend Bob must see Alice stream and NOT Solo stream',
    );

    const charlieList = (await (
      await fetch(`${baseUrl}/api/streams`, {
        headers: { Authorization: `Bearer ${tokCharlie}` },
      })
    ).json()) as { streams: PublicStream[] };
    assert.equal(charlieList.streams.length, 0, 'Non-friend Charlie must see 0 streams');

    const soloList = (await (
      await fetch(`${baseUrl}/api/streams`, {
        headers: { Authorization: `Bearer ${tokSolo}` },
      })
    ).json()) as { streams: PublicStream[] };
    assert.deepEqual(
      soloList.streams.map((s) => s.roomName),
      [soloStart.stream.roomName],
      'Solo user sees only own stream',
    );
    assert.equal(soloList.streams[0]?.isOwnStream, true);

    const anonList = (await (await fetch(`${baseUrl}/api/streams`)).json()) as {
      streams: PublicStream[];
    };
    assert.equal(anonList.streams.length, 0, 'Unauthenticated guest must NOT see friends streams');

    // Authenticated user CAN create a Private Live by code via /api/guest/streams/start
    // without issuing a guest cookie and staying completely hidden from friends & public
    const authOnGuestStart = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokAlice}`,
      },
      body: JSON.stringify({ title: 'Live Privada da Alice', hostName: 'Alice' }),
    });
    assert.equal(
      authOnGuestStart.status,
      201,
      'Authenticated users can start private-by-code lives via /api/guest/streams/start',
    );
    assert.equal(
      extractCookiePair(authOnGuestStart, GUEST_STREAM_COOKIE_NAME),
      null,
      'Authenticated host must NOT receive a guest session cookie',
    );
    const alicePrivate = (await authOnGuestStart.json()) as StartStreamResponse;
    assert.equal(alicePrivate.stream.streamMode, 'guest-private');
    assert.ok(alicePrivate.inviteCode);
    const bobListDuringPrivate = (await (
      await fetch(`${baseUrl}/api/streams`, {
        headers: { Authorization: `Bearer ${tokBob}` },
      })
    ).json()) as { streams: PublicStream[] };
    assert.equal(
      bobListDuringPrivate.streams.some((s) => s.roomName === alicePrivate.stream.roomName),
      false,
      'Accepted friend Bob must NOT see Alice private-by-code live without code',
    );
    await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(alicePrivate.stream.roomName)}/end`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokAlice}`,
        },
        body: JSON.stringify({ hostSecret: alicePrivate.hostSecret }),
      },
    );

    // Unauthenticated guest CANNOT start or join Stage 1 friends routes (-> 401)
    const guestOnFriendsStart = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Guest on friends route' }),
    });
    assert.equal(guestOnFriendsStart.status, 401);

    const guestOnFriendsJoin = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ viewerName: 'Intruder' }),
      },
    );
    assert.equal(guestOnFriendsJoin.status, 401);

    // -------------------------------------------------------------------------
    // SCENARIO 3, 4, 5, 6, 7, 12, 13: Guest Private Lives (Live A + Live B)
    // -------------------------------------------------------------------------
    const guestHostAStartRes = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Try supplying a forged guest cookie -> server MUST ignore it and issue a fresh signed cookie
        Cookie: `${GUEST_STREAM_COOKIE_NAME}=forged-host-id.badsignature`,
      },
      body: JSON.stringify({
        title: 'Live Privada A',
        hostName: 'Visitante A',
        quality: '1080p',
        fps: 60,
        hasTabAudio: true,
        displaySurface: 'monitor',
        inviteExpiresInMinutes: 60,
        preferredTransport: 'auto',
      }),
    });
    assert.equal(guestHostAStartRes.status, 201);
    const guestHostACookie = extractCookiePair(
      guestHostAStartRes,
      GUEST_STREAM_COOKIE_NAME,
    );
    assert.ok(guestHostACookie, 'Guest host must receive a server-signed guest session cookie');
    assert.ok(
      !guestHostACookie.includes('forged-host-id'),
      'Server must never accept forged guest session IDs',
    );

    const guestAStart = (await guestHostAStartRes.json()) as StartStreamResponse;
    assert.equal(guestAStart.stream.streamMode, 'guest-private');
    assert.equal(guestAStart.transport, 'livekit', 'Auto selection chooses LiveKit when healthy');
    assert.equal(guestAStart.stream.displaySurface, 'monitor');
    assert.equal(guestAStart.stream.hasTabAudio, true);
    assert.ok(guestAStart.inviteCode, 'Guest Private Live must generate a high-entropy invite code');
    assert.match(guestAStart.inviteCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.ok(
      typeof guestAStart.inviteExpiresAt === 'number' &&
        guestAStart.inviteExpiresAt > Date.now(),
      'Invite expiration timestamp must be returned',
    );

    const confirmGuestA = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(guestAStart.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: guestHostACookie,
          'X-Host-Secret': guestAStart.hostSecret,
        },
        body: JSON.stringify({
          hasTabAudio: true,
          displaySurface: 'monitor',
        }),
      },
    );
    assert.equal(confirmGuestA.status, 200);

    // Start a second concurrent Guest Private Live (Live B) for isolation testing
    const guestHostBStartRes = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Live Privada B',
        hostName: 'Visitante B',
        quality: '480p',
        fps: 30,
        hasTabAudio: false,
        displaySurface: 'browser',
      }),
    });
    assert.equal(guestHostBStartRes.status, 201);
    const guestHostBCookie = extractCookiePair(
      guestHostBStartRes,
      GUEST_STREAM_COOKIE_NAME,
    );
    assert.ok(guestHostBCookie);
    const guestBStart = (await guestHostBStartRes.json()) as StartStreamResponse;
    assert.ok(guestBStart.inviteCode);
    assert.notEqual(
      guestAStart.inviteCode,
      guestBStart.inviteCode,
      'Each Guest Private Live must receive a unique invite code',
    );
    await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(guestBStart.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: guestHostBCookie,
          'X-Host-Secret': guestBStart.hostSecret,
        },
        body: JSON.stringify({}),
      },
    );

    // Strict list isolation: Host A sees ONLY Live A; Host B sees ONLY Live B; uninvited guest sees 0
    const hostAList = (await (
      await fetch(`${baseUrl}/api/streams`, {
        headers: { Cookie: guestHostACookie },
      })
    ).json()) as { streams: PublicStream[] };
    assert.deepEqual(
      hostAList.streams.map((s) => s.roomName),
      [guestAStart.stream.roomName],
    );
    assert.equal(hostAList.streams[0]?.isOwnStream, true);

    const hostBList = (await (
      await fetch(`${baseUrl}/api/streams`, {
        headers: { Cookie: guestHostBCookie },
      })
    ).json()) as { streams: PublicStream[] };
    assert.deepEqual(
      hostBList.streams.map((s) => s.roomName),
      [guestBStart.stream.roomName],
    );

    // Scenario 6 & 12: Uninvited guest attempting bare roomName/URL access is blocked (401/403)
    const bareJoinGuestA = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(guestAStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    assert.ok(
      bareJoinGuestA.status === 401 || bareJoinGuestA.status === 403,
      `Bare roomName join must fail, got ${bareJoinGuestA.status}`,
    );

    // Host B (different group) trying to join Live A without invite is blocked (403)
    const crossGroupJoin = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(guestAStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: guestHostBCookie,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(crossGroupJoin.status, 403);

    // Friends endpoint rejects guest rooms even for authenticated users
    const authFriendsJoinGuestRoom = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(guestAStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokAlice}`,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(authFriendsJoinGuestRoom.status, 403);

    // Scenario 5: Invited guest redeems invite code for Live A WITHOUT an account
    const viewerARedeemRes = await fetch(
      `${baseUrl}/api/guest/streams/join-by-invite`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inviteCode: guestAStart.inviteCode,
        }),
      },
    );
    assert.equal(viewerARedeemRes.status, 200);
    const viewerACookie = extractCookiePair(
      viewerARedeemRes,
      GUEST_STREAM_COOKIE_NAME,
    );
    assert.ok(viewerACookie, 'Invited viewer must receive a signed guest session cookie');
    const viewerAJoin = (await viewerARedeemRes.json()) as JoinStreamResponse;
    assert.equal(viewerAJoin.stream.roomName, guestAStart.stream.roomName);
    assert.equal(viewerAJoin.stream.streamMode, 'guest-private');
    assert.equal(viewerAJoin.transport, 'livekit');
    assert.ok(viewerAJoin.token.length > 10);

    // Viewer A now sees ONLY Live A in personalized list (never Live B, never Alice/Solo)
    const viewerAList = (await (
      await fetch(`${baseUrl}/api/streams`, {
        headers: { Cookie: viewerACookie },
      })
    ).json()) as { streams: PublicStream[] };
    assert.deepEqual(
      viewerAList.streams.map((s) => s.roomName),
      [guestAStart.stream.roomName],
    );

    // Scenario 13: Viewer A's invite for Live A NEVER grants access to Live B
    const viewerAOnLiveB = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(guestBStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: viewerACookie,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(viewerAOnLiveB.status, 403, 'Live A invite must NOT grant access to Live B');

    // Scenario 10: Authorized invited guest reconnects cleanly via HTTP
    const viewerAReconnect = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(guestAStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: viewerACookie,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(viewerAReconnect.status, 200);

    // Open SSE for Viewer A to observe real-time revocation event
    const viewerASse = await openSseStream(baseUrl, { Cookie: viewerACookie });
    activeSse.push(viewerASse);

    // -------------------------------------------------------------------------
    // SCENARIO 8 & 11: Revoke invite -> immediately evicts active LiveKit viewer,
    // emits SSE stream:revoked, blocks old code & blocks reconnect; then Regenerate
    // -------------------------------------------------------------------------
    const revokeRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(guestAStart.stream.roomName)}/invite/revoke`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: guestHostACookie,
          'X-Host-Secret': guestAStart.hostSecret,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(revokeRes.status, 200);

    // LiveKit active participant eviction called immediately
    assert.ok(
      removedLiveKitParticipants.some(
        (p) => p.roomName === guestAStart.stream.roomName,
      ),
      'Active LiveKit guest viewer must be evicted immediately on invite revoke',
    );

    // SSE stream:revoked delivered to Viewer A
    await waitFor(
      () =>
        viewerASse.events.some(
          (e) =>
            e.type === 'stream:revoked' &&
            e.roomName === guestAStart.stream.roomName,
        ),
      2500,
      'SSE stream:revoked on guest invite revoke',
    );

    // Old invite code immediately stops working
    const oldCodeAfterRevoke = await fetch(
      `${baseUrl}/api/guest/streams/join-by-invite`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inviteCode: guestAStart.inviteCode,
        }),
      },
    );
    assert.ok(
      oldCodeAfterRevoke.status === 403 || oldCodeAfterRevoke.status === 404,
      `Revoked invite code must be rejected, got ${oldCodeAfterRevoke.status}`,
    );

    // Revoked guest viewer reconnect is immediately blocked (403)
    const revokedViewerReconnect = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(guestAStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: viewerACookie,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(
      revokedViewerReconnect.status,
      403,
      'Revoked guest viewer must NOT reconnect',
    );

    // Regenerate invite -> new working code issued, old code still rejected
    const regenRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(guestAStart.stream.roomName)}/invite/regenerate`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: guestHostACookie,
          'X-Host-Secret': guestAStart.hostSecret,
        },
        body: JSON.stringify({
          inviteExpiresInMinutes: 30,
        }),
      },
    );
    assert.equal(regenRes.status, 200);
    const regenData = (await regenRes.json()) as {
      inviteCode: string;
      inviteExpiresAt: number | null;
    };
    assert.notEqual(regenData.inviteCode, guestAStart.inviteCode);
    assert.match(regenData.inviteCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    const newViewerJoin = await fetch(
      `${baseUrl}/api/guest/streams/join-by-invite`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inviteCode: regenData.inviteCode,
        }),
      },
    );
    assert.equal(newViewerJoin.status, 200, 'Regenerated invite code must work immediately');

    // Invite expiration check: force inviteExpiresAt into the past on Live A and verify redemption is blocked
    const internalLiveA = server.activeStreams.get(guestAStart.stream.roomName);
    assert.ok(internalLiveA);
    internalLiveA.inviteExpiresAt = Date.now() - 10_000;
    const expiredInviteRes = await fetch(
      `${baseUrl}/api/guest/streams/join-by-invite`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteCode: regenData.inviteCode }),
      },
    );
    assert.ok(
      expiredInviteRes.status === 410 || expiredInviteRes.status === 403 || expiredInviteRes.status === 404,
      `Expired invite must be blocked, got ${expiredInviteRes.status}`,
    );

    // -------------------------------------------------------------------------
    // SCENARIO 15: Automatic LiveKit -> WebRTC P2P + Cloudflare TURN fallback
    // on Guest Private Live + WS signaling + P2P real-time revocation + reconnect block
    // -------------------------------------------------------------------------
    liveKitProbeMode = 'bandwidth-exceeded';

    const p2pGuestStartRes = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Live P2P Automatica',
        hostName: 'Visitante P2P',
        quality: '1080p',
        fps: 60,
        hasTabAudio: true,
        displaySurface: 'monitor',
        preferredTransport: 'auto',
      }),
    });
    assert.equal(p2pGuestStartRes.status, 201);
    const p2pHostCookie = extractCookiePair(
      p2pGuestStartRes,
      GUEST_STREAM_COOKIE_NAME,
    );
    assert.ok(p2pHostCookie);
    const p2pHostStart = (await p2pGuestStartRes.json()) as StartStreamResponse;
    assert.equal(
      p2pHostStart.transport,
      'p2p',
      'Automatic fallback must select WebRTC P2P when LiveKit returns 429',
    );
    assert.equal(p2pHostStart.transportReason, 'livekit-bandwidth-exceeded');
    assert.ok(p2pHostStart.p2p, 'P2P bootstrap must be included');
    assert.ok(
      p2pHostStart.p2p.iceServers.some((s) =>
        (Array.isArray(s.urls) ? s.urls : [s.urls]).some((u) =>
          u.startsWith('turns:'),
        ),
      ),
      'Cloudflare TURN TLS 443 server must be included in P2P ICE servers',
    );
    assert.ok(
      !JSON.stringify(p2pHostStart).includes('cf_stage2_super_secret_token'),
      'Cloudflare API secret token must NEVER leak in API responses',
    );
    assert.ok(cloudflareTurnCalls >= 1, 'Cloudflare TURN API must have been called');

    await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(p2pHostStart.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: p2pHostCookie,
          'X-Host-Secret': p2pHostStart.hostSecret,
        },
        body: JSON.stringify({}),
      },
    );

    // Heartbeat reports Cloudflare TURN relay path for Admin diagnostics
    await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(p2pHostStart.stream.roomName)}/heartbeat`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: p2pHostCookie,
          'X-Host-Secret': p2pHostStart.hostSecret,
        },
        body: JSON.stringify({
          viewerCount: 1,
          quality: '1080p',
          fps: 60,
          hasTabAudio: true,
          p2pConnectionPath: 'turn-relay',
        }),
      },
    );

    // Guest viewer joins P2P live via invite code
    const p2pViewerRedeemRes = await fetch(
      `${baseUrl}/api/guest/streams/join-by-invite`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inviteCode: p2pHostStart.inviteCode,
        }),
      },
    );
    assert.equal(p2pViewerRedeemRes.status, 200);
    const p2pViewerCookie = extractCookiePair(
      p2pViewerRedeemRes,
      GUEST_STREAM_COOKIE_NAME,
    );
    assert.ok(p2pViewerCookie);
    const p2pViewerJoin = (await p2pViewerRedeemRes.json()) as JoinStreamResponse;
    assert.equal(p2pViewerJoin.transport, 'p2p');
    assert.ok(p2pViewerJoin.p2p);

    // Complete real P2P WebSocket signaling + fake WebRTC media handshake
    let viewerReceivedTracks = 0;
    let viewerRevokedReason: string | null = null;

    const hostP2p = new P2PRoomSession({
      roomName: p2pHostStart.stream.roomName,
      bootstrap: p2pHostStart.p2p,
      transport: new BackendWebSocketSignalingTransport({
        roomName: p2pHostStart.stream.roomName,
        channelId: p2pHostStart.p2p.channelId,
        peerId: p2pHostStart.p2p.peerId,
        signalingToken: p2pHostStart.p2p.signalingToken,
        wsEndpointUrl,
      }),
      peerConnectionFactory: (cfg) =>
        new FakeRTCPeerConnection(cfg) as unknown as RTCPeerConnection,
      callbacks: {},
    });
    const viewerP2p = new P2PRoomSession({
      roomName: p2pHostStart.stream.roomName,
      bootstrap: p2pViewerJoin.p2p,
      transport: new BackendWebSocketSignalingTransport({
        roomName: p2pHostStart.stream.roomName,
        channelId: p2pViewerJoin.p2p.channelId,
        peerId: p2pViewerJoin.p2p.peerId,
        signalingToken: p2pViewerJoin.p2p.signalingToken,
        wsEndpointUrl,
      }),
      peerConnectionFactory: (cfg) =>
        new FakeRTCPeerConnection(cfg) as unknown as RTCPeerConnection,
      callbacks: {
        onRemoteTrack: () => {
          viewerReceivedTracks += 1;
        },
        onAccessRevoked: (reason: string) => {
          viewerRevokedReason = reason;
        },
      },
    });

    await hostP2p.connect();
    await hostP2p.setLocalTracks(
      new FakeMediaStreamTrack('vid-guest-1', 'video') as unknown as MediaStreamTrack,
      new FakeMediaStreamTrack('aud-guest-1', 'audio') as unknown as MediaStreamTrack,
    );
    await viewerP2p.connect();

    await waitFor(
      () => viewerReceivedTracks >= 2,
      3500,
      'Invited guest P2P viewer receives video + audio tracks over WS signaling',
    );

    // Verify Owner-only Admin Diagnostics endpoint BEFORE ending P2P stream
    const diagGuest = await fetch(`${baseUrl}/api/admin/streams/diagnostics`);
    assert.equal(diagGuest.status, 401, 'Guests must not access admin stream diagnostics');

    const diagRegularUser = await fetch(`${baseUrl}/api/admin/streams/diagnostics`, {
      headers: { Authorization: `Bearer ${tokAlice}` },
    });
    assert.equal(
      diagRegularUser.status,
      403,
      'Regular authenticated users must not access admin stream diagnostics',
    );

    const diagOwnerRes = await fetch(`${baseUrl}/api/admin/streams/diagnostics`, {
      headers: { Authorization: `Bearer ${tokOwner}` },
    });
    assert.equal(diagOwnerRes.status, 200);
    const diagOwner = (await diagOwnerRes.json()) as AdminStreamDiagnosticsResponse;
    assert.equal(diagOwner.livekitStatus, 'bandwidth-exceeded');
    assert.equal(diagOwner.hasTurn, true);
    assert.equal(diagOwner.hasTurnTls443, true);
    const p2pDiagRow = diagOwner.streams.find(
      (s) => s.roomName === p2pHostStart.stream.roomName,
    );
    assert.ok(p2pDiagRow, 'Admin diagnostics must list active guest P2P stream');
    assert.equal(p2pDiagRow.streamMode, 'guest-private');
    assert.equal(p2pDiagRow.transport, 'p2p');
    assert.equal(p2pDiagRow.p2pConnectionPath, 'turn-relay');

    // Revoke invite on P2P live -> active P2P viewer gets real-time p2p:revoked & WS reconnect is rejected (401)
    const p2pRevokeRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(p2pHostStart.stream.roomName)}/invite/revoke`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: p2pHostCookie,
          'X-Host-Secret': p2pHostStart.hostSecret,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(p2pRevokeRes.status, 200);

    await waitFor(
      () => viewerRevokedReason !== null,
      2500,
      'Active P2P guest viewer receives real-time p2p:revoked event',
    );

    // Attempt WS reconnect with previously issued p2pToken -> rejected with 401
    const wsReconnectRejected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(
        `${wsEndpointUrl}?p2pToken=${encodeURIComponent(p2pViewerJoin.p2p!.signalingToken)}`,
      );
      ws.on('open', () => {
        ws.close();
        resolve(false);
      });
      ws.on('unexpected-response', (_req, res) => {
        resolve(res.statusCode === 401);
      });
      ws.on('error', () => {
        resolve(true);
      });
    });
    assert.equal(
      wsReconnectRejected,
      true,
      'Revoked guest viewer WebSocket reconnect must be rejected',
    );

    await hostP2p.disconnect(false);
    await viewerP2p.disconnect(false);

    // -------------------------------------------------------------------------
    // SCENARIO 9: Ending Guest Private Live blocks new entries & reconnections
    // -------------------------------------------------------------------------
    const endGuestB = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(guestBStart.stream.roomName)}/end`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: guestHostBCookie,
          'X-Host-Secret': guestBStart.hostSecret,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(endGuestB.status, 200);

    const joinEndedByInvite = await fetch(
      `${baseUrl}/api/guest/streams/join-by-invite`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inviteCode: guestBStart.inviteCode,
        }),
      },
    );
    assert.equal(joinEndedByInvite.status, 404);

    const rejoinEndedGuestB = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(guestBStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: guestHostBCookie,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(rejoinEndedGuestB.status, 404);

    // -------------------------------------------------------------------------
    // SCENARIO 14 & 15 (Stage 1 regression): Unfriend immediately revokes friends access
    // -------------------------------------------------------------------------
    liveKitProbeMode = 'ok';
    const bobJoinAlice = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokBob}`,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(bobJoinAlice.status, 200);

    // Remove friendship Alice <-> Bob
    acceptedFriendships.delete(`${uidAlice}:${uidBob}`);
    acceptedFriendships.delete(`${uidBob}:${uidAlice}`);

    const bobJoinAfterUnfriend = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(aliceStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokBob}`,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(
      bobJoinAfterUnfriend.status,
      403,
      'Unfriended user must immediately lose access to Stage 1 friends stream',
    );

    // -------------------------------------------------------------------------
    // SCENARIO 16: Brute-force invite rate limiting returns HTTP 429
    // -------------------------------------------------------------------------
    let got429 = false;
    for (let i = 0; i < 12; i++) {
      const badRes = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteCode: `ZZZZ-ZZZZ-ZZZ${i % 9}` }),
      });
      if (badRes.status === 429) {
        got429 = true;
        break;
      }
    }
    assert.equal(
      got429,
      true,
      'Repeated invalid invite attempts must trigger HTTP 429 rate limit',
    );

    // -------------------------------------------------------------------------
    // SCENARIO 19: Verify manual LiveKit/P2P selector removed from user UI
    // and technical diagnostics moved exclusively into AdminPanelSection
    // -------------------------------------------------------------------------
    const broadcastViewSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/views/BroadcastView.tsx'),
      'utf8',
    );
    assert.ok(
      !broadcastViewSource.includes('Mecanismo de transmissão'),
      'Manual transport selector must be removed from BroadcastView',
    );
    assert.ok(
      !broadcastViewSource.includes('Iniciar via WebRTC P2P agora'),
      'Manual P2P fallback button must be removed from BroadcastView',
    );

    const adminPanelSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/AdminPanelSection.tsx'),
      'utf8',
    );
    assert.ok(
      adminPanelSource.includes('Diagnóstico de Conexão') &&
        adminPanelSource.includes('fetchAdminStreamDiagnostics'),
      'AdminPanelSection must expose owner-only connection diagnostics',
    );
  } finally {
    for (const sse of activeSse) sse.close();
    setSupabaseVerifierOverride(null);
    setStreamFriendshipVerifierOverride(null, null);
    globalThis.fetch = originalFetch;
    (globalThis as unknown as { RTCPeerConnection: typeof RTCPeerConnection }).RTCPeerConnection =
      originalRtc;
    if (prevCfKey === undefined) delete process.env.CLOUDFLARE_TURN_KEY_ID;
    else process.env.CLOUDFLARE_TURN_KEY_ID = prevCfKey;
    if (prevCfTok === undefined) delete process.env.CLOUDFLARE_TURN_API_TOKEN;
    else process.env.CLOUDFLARE_TURN_API_TOKEN = prevCfTok;
    if (prevOwnerEmail === undefined) delete process.env.BLACK_STREAM_OWNER_EMAIL;
    else process.env.BLACK_STREAM_OWNER_EMAIL = prevOwnerEmail;
    if (prevOwnerId === undefined) delete process.env.BLACK_STREAM_OWNER_USER_ID;
    else process.env.BLACK_STREAM_OWNER_USER_ID = prevOwnerId;
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
