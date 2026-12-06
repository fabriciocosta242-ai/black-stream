import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import crypto from 'node:crypto';
import {
  buildP2PIceServers,
  classifyLiveKitHttpFailure,
  generateEphemeralTurnHmacCredentials,
  resolveP2PIceServers,
  signP2PSignalingToken,
  sortTurnUrlsByPriority,
  verifyP2PSignalingToken,
  type LiveKitProbeResult,
} from '../src/server/livekitHealth';
import {
  BackendWebSocketSignalingTransport,
  DualBridgeSignalingTransport,
  type P2PSignalEnvelope,
  type P2PSignalingTransport,
} from '../src/lib/p2pSignaling';
import {
  classifyP2PConnectionFailure,
  computePerPeerBitrateBps,
  diagnoseP2PConnectionFailure,
  P2PRoomSession,
} from '../src/lib/p2pStreamEngine';
import type {
  JoinStreamResponse,
  P2PSignalingBootstrap,
  StartStreamResponse,
} from '../src/shared/types';

// Ensure global WebSocket is available for BackendWebSocketSignalingTransport in Node tests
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

class FakeRTCRtpSender {
  track: MediaStreamTrack | null;
  lastParams: RTCRtpSendParameters = {
    transactionId: 'tx-1',
    codecs: [],
    headerExtensions: [],
    rtcp: {},
    encodings: [{ active: true }],
  };

  constructor(track: MediaStreamTrack | null) {
    this.track = track;
  }

  async replaceTrack(next: MediaStreamTrack | null): Promise<void> {
    this.track = next;
  }

  getParameters(): RTCRtpSendParameters {
    return {
      ...this.lastParams,
      encodings: (this.lastParams.encodings ?? []).map((e) => ({ ...e })),
    };
  }

  async setParameters(params: RTCRtpSendParameters): Promise<void> {
    this.lastParams = {
      ...params,
      encodings: (params.encodings ?? []).map((e) => ({ ...e })),
    };
  }
}

/**
 * Deterministic RTCPeerConnection mock that faithfully enforces WebRTC
 * signalingState transitions, Perfect Negotiation rollback, early ICE rejection
 * before remoteDescription, ICE restart, track delivery, and RTCStatsReport.
 */
class FakeRTCPeerConnection {
  readonly config: RTCConfiguration;
  signalingState: RTCSignalingState = 'stable';
  iceConnectionState: RTCIceConnectionState = 'new';
  connectionState: RTCPeerConnectionState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;

  onicecandidate: ((event: { candidate: RTCIceCandidate | null }) => void) | null = null;
  onnegotiationneeded: (() => void) | null = null;
  ontrack: ((event: { track: MediaStreamTrack }) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;

  readonly senders: FakeRTCRtpSender[] = [];
  readonly addedIceCandidates: RTCIceCandidateInit[] = [];
  iceRestartOffersCreated = 0;
  private offerCounter = 0;
  private closed = false;
  private deliveredRemoteTrackKeys = new Set<string>();
  private statsBytes = 250_000;

  constructor(config: RTCConfiguration) {
    this.config = config;
  }

  addTrack(track: MediaStreamTrack): RTCRtpSender {
    const sender = new FakeRTCRtpSender(track);
    this.senders.push(sender);
    queueMicrotask(() => {
      if (!this.closed) {
        this.onnegotiationneeded?.();
      }
    });
    return sender as unknown as RTCRtpSender;
  }

  removeTrack(sender: RTCRtpSender): void {
    const idx = this.senders.indexOf(sender as unknown as FakeRTCRtpSender);
    if (idx >= 0) {
      this.senders.splice(idx, 1);
    }
  }

  getSenders(): RTCRtpSender[] {
    return this.senders as unknown as RTCRtpSender[];
  }

  async createOffer(options?: RTCOfferOptions): Promise<RTCSessionDescriptionInit> {
    this.offerCounter += 1;
    if (options?.iceRestart) {
      this.iceRestartOffersCreated += 1;
    }
    const trackSpecs = this.senders
      .map((s) => (s.track ? `${s.track.kind}:${s.track.id}` : null))
      .filter((x): x is string => Boolean(x));
    return {
      type: 'offer',
      sdp: JSON.stringify({
        seq: this.offerCounter,
        iceRestart: Boolean(options?.iceRestart),
        tracks: trackSpecs,
      }),
    };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    const trackSpecs = this.senders
      .map((s) => (s.track ? `${s.track.kind}:${s.track.id}` : null))
      .filter((x): x is string => Boolean(x));
    return {
      type: 'answer',
      sdp: JSON.stringify({
        seq: this.offerCounter + 1,
        tracks: trackSpecs,
      }),
    };
  }

  async setLocalDescription(desc?: RTCSessionDescriptionInit): Promise<void> {
    if (this.closed) return;
    if (!desc) {
      if (this.signalingState === 'have-remote-offer') {
        const answer = await this.createAnswer();
        this.localDescription = answer;
        this.signalingState = 'stable';
      } else {
        const offer = await this.createOffer();
        this.localDescription = offer;
        this.signalingState = 'have-local-offer';
      }
    } else if (desc.type === 'rollback') {
      this.localDescription = null;
      this.signalingState = 'stable';
      return;
    } else {
      this.localDescription = desc;
      this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable';
    }

    if (this.signalingState === 'stable') {
      queueMicrotask(() => this.markConnected());
    }

    queueMicrotask(() => {
      if (this.closed) return;
      const candInit = {
        candidate: 'candidate:1 1 udp 2122260223 192.168.1.10 54321 typ host',
        sdpMid: '0',
        sdpMLineIndex: 0,
      };
      this.onicecandidate?.({
        candidate: {
          ...candInit,
          toJSON: () => candInit,
        } as unknown as RTCIceCandidate,
      });
    });
  }

  async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    if (this.closed) return;
    if (desc.type === 'rollback') {
      this.remoteDescription = null;
      this.signalingState = 'stable';
      return;
    }
    this.remoteDescription = desc;
    this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable';

    // Deliver advertised remote tracks on SDP exchange
    try {
      const parsed = JSON.parse(desc.sdp || '{}') as { tracks?: string[] };
      for (const spec of parsed.tracks ?? []) {
        if (this.deliveredRemoteTrackKeys.has(spec)) continue;
        this.deliveredRemoteTrackKeys.add(spec);
        const [kind, id] = spec.split(':') as ['video' | 'audio', string];
        const remoteTrack = new FakeMediaStreamTrack(
          id || `${kind}-remote`,
          kind,
        ) as unknown as MediaStreamTrack;
        queueMicrotask(() => {
          if (!this.closed) {
            this.ontrack?.({ track: remoteTrack });
          }
        });
      }
    } catch {
      // ignore non-JSON sdp
    }

    if (this.signalingState === 'stable') {
      this.markConnected();
    }
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!this.remoteDescription) {
      throw new Error('Cannot add ICE candidate before remoteDescription is set');
    }
    this.addedIceCandidates.push(candidate);
  }

  markConnected(): void {
    if (this.closed) return;
    this.iceConnectionState = 'connected';
    this.connectionState = 'connected';
    this.oniceconnectionstatechange?.();
    this.onconnectionstatechange?.();
  }

  simulateIceState(
    iceState: RTCIceConnectionState,
    connState: RTCPeerConnectionState,
  ): void {
    if (this.closed) return;
    this.iceConnectionState = iceState;
    this.connectionState = connState;
    this.oniceconnectionstatechange?.();
    this.onconnectionstatechange?.();
  }

  async getStats(): Promise<RTCStatsReport> {
    this.statsBytes += 120_000;
    const entries = new Map<string, Record<string, unknown>>([
      ['codec-v', { id: 'codec-v', type: 'codec', mimeType: 'video/VP9' }],
      [
        'loc-cand',
        { id: 'loc-cand', type: 'local-candidate', candidateType: 'srflx' },
      ],
      [
        'pair-1',
        {
          id: 'pair-1',
          type: 'candidate-pair',
          nominated: true,
          state: 'succeeded',
          localCandidateId: 'loc-cand',
          currentRoundTripTime: 0.024,
        },
      ],
      [
        'out-v',
        {
          id: 'out-v',
          type: 'outbound-rtp',
          kind: 'video',
          bytesSent: this.statsBytes,
          framesPerSecond: 60,
          codecId: 'codec-v',
          timestamp: Date.now(),
        },
      ],
      [
        'in-v',
        {
          id: 'in-v',
          type: 'inbound-rtp',
          kind: 'video',
          bytesReceived: this.statsBytes,
          framesPerSecond: 60,
          frameWidth: 1920,
          frameHeight: 1080,
          packetsLost: 1,
          packetsReceived: 999,
          jitter: 0.004,
          codecId: 'codec-v',
          timestamp: Date.now(),
        },
      ],
    ]);
    return entries as unknown as RTCStatsReport;
  }

  close(): void {
    this.closed = true;
    this.iceConnectionState = 'closed';
    this.connectionState = 'closed';
  }
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 4000,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`);
}

function setupLiveKitTestEnv(): void {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  process.env.LIVEKIT_URL = 'wss://test-livekit.example.com';
  process.env.LIVEKIT_API_KEY = 'APItestkey123456';
  process.env.LIVEKIT_API_SECRET = 'test_secret_key_for_unit_tests_32chars';
  delete process.env.TURN_URLS;
  delete process.env.TURN_USERNAME;
  delete process.env.TURN_CREDENTIAL;
}

test('LiveKit HTTP error classification, ICE server builder, and HMAC P2P token verification', () => {
  assert.equal(
    classifyLiveKitHttpFailure(429, 'bandwidth usage exceeded. please contact the project owner'),
    'bandwidth-exceeded',
  );
  assert.equal(
    classifyLiveKitHttpFailure(401, 'unauthorized token'),
    'auth-error',
  );
  assert.equal(
    classifyLiveKitHttpFailure(503, 'service unavailable'),
    'unavailable',
  );

  // STUN-only fallback honesty
  delete process.env.TURN_URLS;
  const stunOnly = buildP2PIceServers();
  assert.equal(stunOnly.hasTurn, false);
  assert.ok(stunOnly.iceServers.length >= 2);
  assert.ok(stunOnly.turnNotice && stunOnly.turnNotice.includes('TURN'));

  // Optional TURN configured from server env
  process.env.TURN_URLS = 'turn:turn.example.com:3478,turns:turn.example.com:5349';
  process.env.TURN_USERNAME = 'bs-user';
  process.env.TURN_CREDENTIAL = 'bs-pass';
  const withTurn = buildP2PIceServers();
  assert.equal(withTurn.hasTurn, true);
  assert.equal(withTurn.turnNotice, null);
  assert.ok(
    withTurn.iceServers.some(
      (s) => s.username === 'bs-user' && s.credential === 'bs-pass',
    ),
  );
  delete process.env.TURN_URLS;
  delete process.env.TURN_USERNAME;
  delete process.env.TURN_CREDENTIAL;

  // Token signing & tamper rejection
  const token = signP2PSignalingToken({
    roomName: 'bs-room-1',
    channelId: 'chan-abc',
    peerId: 'host-1',
    role: 'host',
  });
  const verified = verifyP2PSignalingToken(token);
  assert.ok(verified);
  assert.equal(verified.roomName, 'bs-room-1');
  assert.equal(verified.peerId, 'host-1');
  assert.equal(verified.role, 'host');
  assert.equal(verifyP2PSignalingToken(`${token}tampered`), null);

  // Bitrate scaling per peer as fanout grows
  const bps1 = computePerPeerBitrateBps({ quality: '1080p', fps: 60 }, 1);
  const bps3 = computePerPeerBitrateBps({ quality: '1080p', fps: 60 }, 3);
  assert.ok(bps3 < bps1 && bps3 >= 850_000);
});

test('Hybrid backend routing: LiveKit primary, 429 auto-fallback, 503 retry, 401 auth error, and controlled P2P mode', async () => {
  setupLiveKitTestEnv();
  const { createAppServer } = await import('../server');

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-p2p-probe-'));
  let probeSequence: LiveKitProbeResult[] = [];
  let createRoomCalls = 0;
  let probeCalls = 0;

  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
    onCreateRoom: async () => {
      createRoomCalls += 1;
    },
    onProbeLiveKit: async () => {
      probeCalls += 1;
      const next = probeSequence.shift();
      return (
        next ?? {
          outcome: 'ok',
          httpStatus: 200,
          detail: 'OK',
          checkedAt: Date.now(),
        }
      );
    },
  });

  const addr = server.httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'Probe Host',
        username: 'probe_host',
        email: 'probe.host@example.com',
        password: 'Password123!',
      }),
    });
    assert.equal(regRes.status, 201);
    const hostCookie = (regRes.headers.get('set-cookie') || '').split(';')[0];
    const authHeaders = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'BlackStream',
      Cookie: hostCookie,
    };

    // 1. LiveKit healthy -> primary LiveKit selected
    probeSequence = [
      { outcome: 'ok', httpStatus: 200, detail: 'OK', checkedAt: Date.now() },
    ];
    const r1 = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ quality: '1080p', fps: 60, preferredTransport: 'auto' }),
    });
    assert.equal(r1.status, 201);
    const d1 = (await r1.json()) as StartStreamResponse;
    assert.equal(d1.transport, 'livekit');
    assert.equal(d1.transportReason, 'primary');
    assert.equal(d1.p2p, undefined);

    // 2. Transient 503 -> retries once and succeeds on 2nd attempt
    probeSequence = [
      { outcome: 'unavailable', httpStatus: 503, detail: '503', checkedAt: Date.now() },
      { outcome: 'ok', httpStatus: 200, detail: 'OK', checkedAt: Date.now() },
    ];
    const beforeRetryProbes = probeCalls;
    const r2 = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ quality: '720p', fps: 60, preferredTransport: 'auto' }),
    });
    assert.equal(r2.status, 201);
    const d2 = (await r2.json()) as StartStreamResponse;
    assert.equal(d2.transport, 'livekit');
    assert.equal(probeCalls - beforeRetryProbes, 2);

    // 3. Persistent 503 (2 failures) in auto mode -> switches to P2P (livekit-unavailable)
    probeSequence = [
      { outcome: 'unavailable', httpStatus: 503, detail: '503', checkedAt: Date.now() },
      { outcome: 'unavailable', httpStatus: 503, detail: '503', checkedAt: Date.now() },
    ];
    const r3 = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ quality: '720p', fps: 60, preferredTransport: 'auto' }),
    });
    assert.equal(r3.status, 201);
    const d3 = (await r3.json()) as StartStreamResponse;
    assert.equal(d3.transport, 'p2p');
    assert.equal(d3.transportReason, 'livekit-unavailable');
    assert.ok(d3.p2p?.signalingToken);

    // 4. 401 auth error -> returns 502 LIVEKIT_AUTH_ERROR (NOT misclassified as quota)
    probeSequence = [
      { outcome: 'auth-error', httpStatus: 401, detail: 'unauthorized', checkedAt: Date.now() },
    ];
    const r4 = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ quality: '720p', fps: 60, preferredTransport: 'livekit' }),
    });
    assert.equal(r4.status, 502);
    const d4 = (await r4.json()) as { code?: string };
    assert.equal(d4.code, 'LIVEKIT_AUTH_ERROR');

    // 5. 429 bandwidth exceeded in 'livekit'-only mode -> returns 503 with canFallbackToP2p: true
    probeSequence = [
      {
        outcome: 'bandwidth-exceeded',
        httpStatus: 429,
        detail: 'bandwidth usage exceeded',
        checkedAt: Date.now(),
      },
    ];
    const r5 = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ quality: '1080p', fps: 60, preferredTransport: 'livekit' }),
    });
    assert.equal(r5.status, 503);
    const d5 = (await r5.json()) as { code?: string; canFallbackToP2p?: boolean };
    assert.equal(d5.code, 'LIVEKIT_BANDWIDTH_EXCEEDED');
    assert.equal(d5.canFallbackToP2p, true);

    // 6. 429 bandwidth exceeded in 'auto' mode -> seamlessly starts via WebRTC P2P
    probeSequence = [
      {
        outcome: 'bandwidth-exceeded',
        httpStatus: 429,
        detail: 'bandwidth usage exceeded',
        checkedAt: Date.now(),
      },
    ];
    const r6 = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ quality: '1080p', fps: 60, preferredTransport: 'auto' }),
    });
    assert.equal(r6.status, 201);
    const d6 = (await r6.json()) as StartStreamResponse;
    assert.equal(d6.transport, 'p2p');
    assert.equal(d6.transportReason, 'livekit-bandwidth-exceeded');
    assert.ok(d6.p2p?.channelId);

    // 7. Controlled manual P2P test mode -> bypasses LiveKit completely (0 LiveKit calls)
    const beforeManualCreate = createRoomCalls;
    const beforeManualProbe = probeCalls;
    const r7 = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ quality: '720p', fps: 60, preferredTransport: 'p2p' }),
    });
    assert.equal(r7.status, 201);
    const d7 = (await r7.json()) as StartStreamResponse;
    assert.equal(d7.transport, 'p2p');
    assert.equal(d7.transportReason, 'manual-p2p-test');
    assert.equal(createRoomCalls, beforeManualCreate);
    assert.equal(probeCalls, beforeManualProbe);

    // 8. Config status exposes P2P availability and LiveKit health
    const cfgRes = await fetch(`${baseUrl}/api/config/status`);
    assert.equal(cfgRes.status, 200);
    const cfg = (await cfgRes.json()) as {
      p2pAvailable?: boolean;
      livekitStatus?: string;
    };
    assert.equal(cfg.p2pAvailable, true);
    assert.equal(cfg.livekitStatus, 'bandwidth-exceeded');
  } finally {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Private P2P stream security and /api/ws token + sender authentication', async () => {
  setupLiveKitTestEnv();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-p2p-sec-'));
  const { createAppServer } = await import('../server');
  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  const addr = server.httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsBaseUrl = `ws://127.0.0.1:${addr.port}/api/ws`;

  async function regUser(name: string, username: string, email: string) {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream' },
      body: JSON.stringify({ name, username, email, password: 'Password123!' }),
    });
    assert.equal(res.status, 201);
    const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
    const body = (await res.json()) as { user: { id: string } };
    return { id: body.user.id, cookie };
  }

  try {
    const aliceUser = await regUser('Alice', 'alice_sec', 'alice.sec@example.com');
    const bobUser = await regUser('Bob', 'bob_sec', 'bob.sec@example.com');

    // Make Alice and Bob accepted friends
    await fetch(`${baseUrl}/api/friends/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: bobUser.cookie },
      body: JSON.stringify({ targetUserId: aliceUser.id }),
    });
    const snap = (await fetch(`${baseUrl}/api/friends`, {
      headers: { Cookie: aliceUser.cookie },
    }).then((r) => r.json())) as { incomingRequests: Array<{ id: string }> };
    await fetch(`${baseUrl}/api/friends/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: aliceUser.cookie },
      body: JSON.stringify({ requestId: snap.incomingRequests[0].id, action: 'accept' }),
    });

    // Start & confirm a private P2P stream
    const startRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: aliceUser.cookie },
      body: JSON.stringify({
        title: 'Sala Privada P2P',
        hostName: 'Alice',
        quality: '720p',
        fps: 60,
        isPrivate: true,
        preferredTransport: 'p2p',
      }),
    });
    assert.equal(startRes.status, 201);
    const started = (await startRes.json()) as StartStreamResponse;
    assert.equal(started.transport, 'p2p');
    assert.ok(started.accessCode);
    assert.ok(started.p2p);

    await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Secret': started.hostSecret,
          Cookie: aliceUser.cookie,
        },
        body: JSON.stringify({ actualWidth: 1280, actualHeight: 720, actualFps: 60 }),
      },
    );

    // Friend list must NOT leak private (code-protected) stream, accessCode, or p2pChannelId
    const listRes = await fetch(`${baseUrl}/api/streams`, {
      headers: { Cookie: bobUser.cookie },
    });
    const listData = (await listRes.json()) as { streams: Array<Record<string, unknown>> };
    assert.equal(listData.streams.length, 0);

    // Unauthorized join without valid code -> 403 and NO p2p bootstrap leaked
    const badJoinRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: bobUser.cookie },
        body: JSON.stringify({ accessCode: 'WRONGCOD' }),
      },
    );
    assert.equal(badJoinRes.status, 403);
    const badJoinBody = (await badJoinRes.json()) as Record<string, unknown>;
    assert.equal(badJoinBody.p2p, undefined);

    // Authorized friend join with valid access code -> 200 + P2P viewer bootstrap
    const goodJoinRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: bobUser.cookie },
        body: JSON.stringify({ accessCode: started.accessCode }),
      },
    );
    assert.equal(goodJoinRes.status, 200);
    const joined = (await goodJoinRes.json()) as JoinStreamResponse;
    assert.equal(joined.transport, 'p2p');
    assert.ok(joined.p2p?.signalingToken);

    // Forged /api/ws p2pToken must be rejected on upgrade
    await new Promise<void>((resolve) => {
      const badWs = new WebSocket(`${wsBaseUrl}?p2pToken=forged.token.value`);
      let rejected = false;
      badWs.once('unexpected-response', (_req, res) => {
        assert.equal(res.statusCode, 401);
        rejected = true;
        resolve();
      });
      badWs.once('error', () => {
        if (!rejected) resolve();
      });
      badWs.once('open', () => {
        badWs.close();
        assert.fail('Forged p2pToken should never open /api/ws');
      });
    });

    // Viewer cannot spoof fromPeerId, leak signalingToken, or forge room-ended
    const hostWs = new WebSocket(
      `${wsBaseUrl}?p2pToken=${encodeURIComponent(started.p2p.signalingToken)}`,
    );
    const viewerWs = new WebSocket(
      `${wsBaseUrl}?p2pToken=${encodeURIComponent(joined.p2p.signalingToken)}`,
    );

    await Promise.all([
      new Promise<void>((r) => hostWs.once('open', () => r())),
      new Promise<void>((r) => viewerWs.once('open', () => r())),
    ]);

    const hostReceived: P2PSignalEnvelope[] = [];
    hostWs.on('message', (raw) => {
      const msg = JSON.parse(String(raw)) as { type?: string; envelope?: P2PSignalEnvelope };
      if (msg.type === 'p2p:signal' && msg.envelope) {
        hostReceived.push(msg.envelope);
      }
    });

    hostWs.send(JSON.stringify({ type: 'p2p:join' }));
    viewerWs.send(JSON.stringify({ type: 'p2p:join' }));
    await new Promise((r) => setTimeout(r, 50));

    // Viewer tries to spoof room-ended (must be dropped)
    viewerWs.send(
      JSON.stringify({
        type: 'p2p:signal',
        envelope: {
          kind: 'room-ended',
          roomName: started.stream.roomName,
          channelId: joined.p2p.channelId,
          fromPeerId: started.p2p.peerId, // spoofed!
          fromRole: 'host', // spoofed!
          signalingToken: 'secret-should-be-stripped',
          sentAt: Date.now(),
        },
      }),
    );

    // Viewer sends peer-hello with spoofed fromPeerId/fromRole & token
    viewerWs.send(
      JSON.stringify({
        type: 'p2p:signal',
        envelope: {
          kind: 'peer-hello',
          roomName: started.stream.roomName,
          channelId: joined.p2p.channelId,
          fromPeerId: 'spoofed-peer',
          fromRole: 'host',
          signalingToken: 'secret-should-be-stripped',
          sentAt: Date.now(),
        },
      }),
    );

    await waitFor(() => hostReceived.length >= 1, 2000, 'host receives viewer hello');
    assert.equal(
      hostReceived.some((e) => e.kind === 'room-ended'),
      false,
      'Viewer must never be allowed to send room-ended',
    );
    const hello = hostReceived.find((e) => e.kind === 'peer-hello');
    assert.ok(hello);
    // Server must overwrite fromPeerId & fromRole with authenticated ticket identity
    assert.equal(hello.fromPeerId, joined.p2p.peerId);
    assert.equal(hello.fromRole, 'viewer');
    assert.equal(hello.signalingToken, undefined);

    hostWs.close();
    viewerWs.close();
  } finally {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Multi-participant P2P (>= 4 users): fanout, join/leave isolation, concurrent rooms, role reversal, glare & resilience', async () => {
  setupLiveKitTestEnv();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-p2p-multi-'));
  const { createAppServer } = await import('../server');
  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  const addr = server.httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsEndpointUrl = `ws://127.0.0.1:${addr.port}/api/ws`;

  type TestAccount = { id: string; name: string; cookie: string };

  async function regAccount(name: string, slug: string): Promise<TestAccount> {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream' },
      body: JSON.stringify({
        name,
        username: `${slug}_multi`,
        email: `${slug}.multi@example.com`,
        password: 'Password123!',
      }),
    });
    assert.equal(res.status, 201);
    const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
    const body = (await res.json()) as { user: { id: string } };
    return { id: body.user.id, name, cookie };
  }

  async function befriend(u1: TestAccount, u2: TestAccount): Promise<void> {
    const reqRes = await fetch(`${baseUrl}/api/friends/request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: u1.cookie },
      body: JSON.stringify({ targetUserId: u2.id }),
    });
    assert.equal(reqRes.status, 200);
    const snap = (await fetch(`${baseUrl}/api/friends`, {
      headers: { Cookie: u2.cookie },
    }).then((r) => r.json())) as { incomingRequests: Array<{ id: string; fromUserId: string }> };
    const req = snap.incomingRequests.find((r) => r.fromUserId === u1.id);
    assert.ok(req);
    const accRes = await fetch(`${baseUrl}/api/friends/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: u2.cookie },
      body: JSON.stringify({ requestId: req.id, action: 'accept' }),
    });
    assert.equal(accRes.status, 200);
  }

  async function startP2PRoom(host: TestAccount, hostLabel?: string): Promise<StartStreamResponse> {
    const res = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: host.cookie },
      body: JSON.stringify({
        title: `Live de ${hostLabel || host.name}`,
        hostName: hostLabel || host.name,
        quality: '1080p',
        fps: 60,
        preferredTransport: 'p2p',
      }),
    });
    assert.equal(res.status, 201);
    const data = (await res.json()) as StartStreamResponse;
    await fetch(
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
    return data;
  }

  async function joinP2PRoom(roomName: string, viewer: TestAccount): Promise<JoinStreamResponse> {
    const res = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/join`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream', Cookie: viewer.cookie },
        body: JSON.stringify({}),
      },
    );
    assert.equal(res.status, 200);
    return (await res.json()) as JoinStreamResponse;
  }

  function createSession(
    roomName: string,
    bootstrap: P2PSignalingBootstrap,
    onRemoteTrack?: (info: { remotePeerId: string; kind: 'video' | 'audio'; track: MediaStreamTrack }) => void,
    onError?: (msg: string) => void,
    createdPcs?: FakeRTCPeerConnection[],
  ): P2PRoomSession {
    const transport = new BackendWebSocketSignalingTransport({
      roomName,
      channelId: bootstrap.channelId,
      peerId: bootstrap.peerId,
      signalingToken: bootstrap.signalingToken,
      wsEndpointUrl,
    });
    return new P2PRoomSession({
      roomName,
      bootstrap,
      transport,
      peerConnectionFactory: (cfg) => {
        const pc = new FakeRTCPeerConnection(cfg);
        createdPcs?.push(pc);
        return pc as unknown as RTCPeerConnection;
      },
      callbacks: {
        onRemoteTrack: (info) => onRemoteTrack?.(info),
        onError,
      },
    });
  }

  try {
    const accAlice = await regAccount('Alice', 'alice');
    const accBob = await regAccount('Bob', 'bob');
    const accCarol = await regAccount('Carol', 'carol');
    const accDave = await regAccount('Dave', 'dave');
    const accEve = await regAccount('Eve', 'eve');

    // Establish accepted friendships among the friend circle
    await befriend(accAlice, accBob);
    await befriend(accAlice, accCarol);
    await befriend(accAlice, accDave);
    await befriend(accAlice, accEve);
    await befriend(accBob, accCarol);
    await befriend(accBob, accDave);

    // -----------------------------------------------------------------------
    // Combination 1: Alice broadcasts -> Bob, Carol, Dave watch (4 participants)
    // Bob leaves mid-stream; Eve joins mid-stream without disrupting Carol/Dave
    // -----------------------------------------------------------------------
    const roomA = await startP2PRoom(accAlice, 'Alice');
    assert.ok(roomA.p2p);
    const alicePcs: FakeRTCPeerConnection[] = [];
    const alice = createSession(roomA.stream.roomName, roomA.p2p, undefined, undefined, alicePcs);
    await alice.connect();
    await alice.setLocalTracks(
      new FakeMediaStreamTrack('alice-vid-1', 'video') as unknown as MediaStreamTrack,
      new FakeMediaStreamTrack('alice-aud-1', 'audio') as unknown as MediaStreamTrack,
      { quality: '1080p', fps: 60, nativeWidth: 1920, nativeHeight: 1080 },
    );

    const bobJoin = await joinP2PRoom(roomA.stream.roomName, accBob);
    const carolJoin = await joinP2PRoom(roomA.stream.roomName, accCarol);
    const daveJoin = await joinP2PRoom(roomA.stream.roomName, accDave);
    assert.ok(bobJoin.p2p && carolJoin.p2p && daveJoin.p2p);

    const bobTracks = new Set<string>();
    const carolTracks = new Set<string>();
    const daveTracks = new Set<string>();

    const bob = createSession(roomA.stream.roomName, bobJoin.p2p, (i) =>
      bobTracks.add(`${i.kind}:${i.track.id}`),
    );
    const carol = createSession(roomA.stream.roomName, carolJoin.p2p, (i) =>
      carolTracks.add(`${i.kind}:${i.track.id}`),
    );
    const dave = createSession(roomA.stream.roomName, daveJoin.p2p, (i) =>
      daveTracks.add(`${i.kind}:${i.track.id}`),
    );

    await Promise.all([bob.connect(), carol.connect(), dave.connect()]);

    await waitFor(
      () =>
        alice.getConnectedPeerCount() === 3 &&
        bobTracks.has('video:alice-vid-1') &&
        bobTracks.has('audio:alice-aud-1') &&
        carolTracks.has('video:alice-vid-1') &&
        daveTracks.has('video:alice-vid-1'),
      5000,
      '1->3 fanout connected with video+audio',
    );

    // Telemetry check on live P2P broadcaster
    const tel1 = await alice.collectTelemetry();
    const tel2 = await alice.collectTelemetry();
    assert.equal(tel1.connectedPeers, 3);
    assert.equal(tel2.dominantCandidateType, 'srflx');
    assert.equal(tel2.rttMs, 24);
    assert.equal(tel2.codec, 'VP9');

    // Bob leaves mid-stream -> Carol and Dave stay connected & undisturbed
    await bob.disconnect(false);
    await waitFor(() => alice.getConnectedPeerCount() === 2, 3000, 'Bob removed from Alice');
    assert.equal(carol.getConnectedPeerCount(), 1);
    assert.equal(dave.getConnectedPeerCount(), 1);

    // Eve joins late -> connects cleanly while Carol and Dave remain unaffected
    const eveJoin = await joinP2PRoom(roomA.stream.roomName, accEve);
    assert.ok(eveJoin.p2p);
    const eveTracks = new Set<string>();
    const eve = createSession(roomA.stream.roomName, eveJoin.p2p, (i) =>
      eveTracks.add(`${i.kind}:${i.track.id}`),
    );
    await eve.connect();
    await waitFor(
      () => alice.getConnectedPeerCount() === 3 && eveTracks.has('video:alice-vid-1'),
      4000,
      'Eve late join',
    );
    assert.equal(carol.getConnectedPeerCount(), 1);
    assert.equal(dave.getConnectedPeerCount(), 1);

    // Resilience: replaceTracks swaps tracks without duplicating senders
    await alice.replaceTracks(
      new FakeMediaStreamTrack('alice-vid-2', 'video') as unknown as MediaStreamTrack,
      new FakeMediaStreamTrack('alice-aud-2', 'audio') as unknown as MediaStreamTrack,
      { quality: '720p', fps: 30, nativeWidth: 1920, nativeHeight: 1080 },
    );
    const carolLinkPc = alice.getPeerConnection(carolJoin.p2p.peerId) as unknown as FakeRTCPeerConnection;
    assert.equal(carolLinkPc.senders.length, 2, 'replaceTracks must not duplicate senders');
    assert.equal(
      carolLinkPc.senders.find((s) => s.track?.kind === 'video')?.track?.id,
      'alice-vid-2',
    );

    // Resilience: updateEncodingConfig applies FPS/bitrate/downscale across peers
    await alice.updateEncodingConfig({
      quality: '720p',
      fps: 30,
      manualBitrateMbps: 4,
      nativeWidth: 1920,
      nativeHeight: 1080,
    });
    const videoSender = carolLinkPc.senders.find((s) => s.track?.kind === 'video');
    assert.equal(videoSender?.lastParams.encodings[0]?.maxFramerate, 30);
    assert.equal(videoSender?.lastParams.encodings[0]?.scaleResolutionDownBy, 1.5);

    // Resilience: ICE disconnected -> automatic ICE restart triggers cleanly
    const beforeRestarts = carolLinkPc.iceRestartOffersCreated;
    carolLinkPc.simulateIceState('disconnected', 'disconnected');
    await waitFor(
      () =>
        carolLinkPc.iceRestartOffersCreated > beforeRestarts &&
        carolLinkPc.connectionState === 'connected',
      5000,
      'automatic ICE restart after disconnected',
    );
    assert.equal(carolLinkPc.connectionState, 'connected');

    // -----------------------------------------------------------------------
    // Combination 2: Concurrent independent rooms (Carol broadcasts Room 2
    // watched by Bob while Alice's Room 1 continues simultaneously)
    // -----------------------------------------------------------------------
    const roomC = await startP2PRoom(accCarol, 'CarolHost');
    assert.ok(roomC.p2p);
    const carolHost = createSession(roomC.stream.roomName, roomC.p2p);
    await carolHost.connect();
    await carolHost.setLocalTracks(
      new FakeMediaStreamTrack('carol-vid-room2', 'video') as unknown as MediaStreamTrack,
      null,
    );
    const bobJoinRoom2 = await joinP2PRoom(roomC.stream.roomName, accBob);
    assert.ok(bobJoinRoom2.p2p);
    const bobRoom2Tracks = new Set<string>();
    const bobRoom2 = createSession(roomC.stream.roomName, bobJoinRoom2.p2p, (i) =>
      bobRoom2Tracks.add(`${i.kind}:${i.track.id}`),
    );
    await bobRoom2.connect();
    await waitFor(
      () => bobRoom2Tracks.has('video:carol-vid-room2'),
      4000,
      'concurrent second room active',
    );
    assert.equal(bobRoom2Tracks.has('video:alice-vid-1'), false, 'No cross-room leakage');
    assert.equal(alice.getConnectedPeerCount(), 3, 'Room 1 unaffected by Room 2');

    await Promise.all([
      alice.disconnect(true),
      carol.disconnect(false),
      dave.disconnect(false),
      eve.disconnect(false),
      carolHost.disconnect(true),
      bobRoom2.disconnect(false),
    ]);

    // -----------------------------------------------------------------------
    // Combination 3: Role reversal — Bob broadcasts, Alice + Carol + Dave watch
    // -----------------------------------------------------------------------
    const roomBob = await startP2PRoom(accBob, 'Bob');
    assert.ok(roomBob.p2p);
    const bobHost = createSession(roomBob.stream.roomName, roomBob.p2p);
    await bobHost.connect();
    await bobHost.setLocalTracks(
      new FakeMediaStreamTrack('bob-vid-1', 'video') as unknown as MediaStreamTrack,
      new FakeMediaStreamTrack('bob-aud-1', 'audio') as unknown as MediaStreamTrack,
    );

    const [aJoin, cJoin, dJoin] = await Promise.all([
      joinP2PRoom(roomBob.stream.roomName, accAlice),
      joinP2PRoom(roomBob.stream.roomName, accCarol),
      joinP2PRoom(roomBob.stream.roomName, accDave),
    ]);
    assert.ok(aJoin.p2p && cJoin.p2p && dJoin.p2p);

    const aRec = new Set<string>();
    const cRec = new Set<string>();
    const dRec = new Set<string>();
    const aliceW = createSession(roomBob.stream.roomName, aJoin.p2p, (i) => aRec.add(i.track.id));
    const carolW = createSession(roomBob.stream.roomName, cJoin.p2p, (i) => cRec.add(i.track.id));
    const daveW = createSession(roomBob.stream.roomName, dJoin.p2p, (i) => dRec.add(i.track.id));
    await Promise.all([aliceW.connect(), carolW.connect(), daveW.connect()]);

    await waitFor(
      () =>
        bobHost.getConnectedPeerCount() === 3 &&
        aRec.has('bob-vid-1') &&
        cRec.has('bob-vid-1') &&
        dRec.has('bob-vid-1'),
      4000,
      'role reversal Bob->Alice+Carol+Dave',
    );

    // -----------------------------------------------------------------------
    // Combination 4: Multi-broadcaster same room (Alice ALSO publishes inside
    // Bob's room simultaneously -> Perfect Negotiation handles SDP glare!)
    // -----------------------------------------------------------------------
    const bobReceivedFromAlice = new Set<string>();
    const roomMesh = await startP2PRoom(accAlice, 'MeshHost');
    assert.ok(roomMesh.p2p);
    const peer1 = createSession(roomMesh.stream.roomName, roomMesh.p2p, (i) =>
      bobReceivedFromAlice.add(i.track.id),
    );
    const join2 = await joinP2PRoom(roomMesh.stream.roomName, accBob);
    assert.ok(join2.p2p);
    const peer2Received = new Set<string>();
    const peer2 = createSession(roomMesh.stream.roomName, join2.p2p, (i) =>
      peer2Received.add(i.track.id),
    );

    await Promise.all([peer1.connect(), peer2.connect()]);
    // Both publish simultaneously -> tests glare resolution & bidirectional tracks
    await Promise.all([
      peer1.setLocalTracks(
        new FakeMediaStreamTrack('mesh-p1-vid', 'video') as unknown as MediaStreamTrack,
        null,
      ),
      peer2.setLocalTracks(
        new FakeMediaStreamTrack('mesh-p2-vid', 'video') as unknown as MediaStreamTrack,
        null,
      ),
    ]);

    await waitFor(
      () => peer2Received.has('mesh-p1-vid') && bobReceivedFromAlice.has('mesh-p2-vid'),
      4000,
      'bidirectional multi-broadcaster mesh',
    );

    // Honest NAT/TURN failure diagnosis when ICE fails without TURN
    const failMsg = classifyP2PConnectionFailure({
      iceState: 'failed',
      hasTurn: false,
      hadRelayCandidate: false,
    });
    assert.ok(failMsg.includes('NAT') && failMsg.includes('TURN'));

    await Promise.all([
      bobHost.disconnect(true),
      aliceW.disconnect(false),
      carolW.disconnect(false),
      daveW.disconnect(false),
      peer1.disconnect(true),
      peer2.disconnect(false),
    ]);
  } finally {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('TURN TLS 443 prioritization, static/HMAC/REST resolvers, and SSRF guard (no invented TURN)', async () => {
  // 1. URL priority: turns:443?transport=tcp > turns:443 > turns:5349 > turn:443 > turn:tcp > turn:udp
  const sorted = sortTurnUrlsByPriority([
    'turn:turn.example.com:3478?transport=udp',
    'turns:turn.example.com:5349',
    'turn:turn.example.com:443?transport=tcp',
    'turns:turn.example.com:443',
    'turns:turn.example.com:443?transport=tcp',
    'turn:turn.example.com:3478?transport=tcp',
    'http://ignored.example.com',
  ]);
  assert.deepEqual(sorted, [
    'turns:turn.example.com:443?transport=tcp',
    'turns:turn.example.com:443',
    'turns:turn.example.com:5349',
    'turn:turn.example.com:443?transport=tcp',
    'turn:turn.example.com:3478?transport=tcp',
    'turn:turn.example.com:3478?transport=udp',
  ]);

  // 2. Empty env -> STUN-only, zero fabricated TURN credentials
  const emptyRes = await resolveP2PIceServers({ env: {} });
  assert.equal(emptyRes.hasTurn, false);
  assert.equal(emptyRes.hasTurnTls443, false);
  assert.equal(emptyRes.turnSource, 'none');
  assert.ok(emptyRes.iceServers.every((s) => String(s.urls).startsWith('stun:')));

  // 3. Static TURN with TLS 443 -> STUN remains first, TURN TLS 443 flagged
  const staticRes = await resolveP2PIceServers({
    env: {
      TURN_URLS: 'turn:relay.example.com:3478,turns:relay.example.com:443?transport=tcp',
      TURN_USERNAME: 'u-static',
      TURN_CREDENTIAL: 'p-static',
    },
  });
  assert.equal(staticRes.hasTurn, true);
  assert.equal(staticRes.hasTurnTls443, true);
  assert.equal(staticRes.turnSource, 'static');
  assert.ok(String(staticRes.iceServers[0].urls).startsWith('stun:'));
  const staticTurn = staticRes.iceServers.find((s) => s.username === 'u-static');
  assert.ok(staticTurn);
  assert.deepEqual(staticTurn.urls, [
    'turns:relay.example.com:443?transport=tcp',
    'turn:relay.example.com:3478',
  ]);

  // 4. coturn HMAC ephemeral credentials -> valid RFC HMAC-SHA1
  const hmacCreds = generateEphemeralTurnHmacCredentials({
    sharedSecret: 'super-secret-coturn-key',
    peerId: 'viewer_42',
    ttlSeconds: 1800,
    nowSec: 1_700_000_000,
  });
  assert.equal(hmacCreds.username, '1700001800:viewer_42');
  const expectedDigest = crypto
    .createHmac('sha1', 'super-secret-coturn-key')
    .update('1700001800:viewer_42')
    .digest('base64');
  assert.equal(hmacCreds.credential, expectedDigest);

  const hmacRes = await resolveP2PIceServers({
    env: {
      TURN_URLS: 'turns:coturn.example.com:443?transport=tcp',
      TURN_SHARED_SECRET: 'super-secret-coturn-key',
    },
    peerId: 'host-99',
  });
  assert.equal(hmacRes.hasTurn, true);
  assert.equal(hmacRes.hasTurnTls443, true);
  assert.equal(hmacRes.turnSource, 'hmac');
  const hmacTurn = hmacRes.iceServers.find((s) => s.username?.endsWith(':host-99'));
  assert.ok(hmacTurn?.credential);

  // 5. Cloudflare Calls TURN REST provider (mocked fetchImpl)
  let cfFetchCalled = false;
  const cfRes = await resolveP2PIceServers({
    env: {
      CLOUDFLARE_TURN_KEY_ID: 'cf_key_id_12345678',
      CLOUDFLARE_TURN_API_TOKEN: 'cf_api_token_secret',
      TURN_TTL_SECONDS: '900',
    },
    fetchImpl: (async (input: string | URL | Request) => {
      cfFetchCalled = true;
      assert.ok(String(input).includes('rtc.live.cloudflare.com/v1/turn/keys/cf_key_id_12345678'));
      return new Response(
        JSON.stringify({
          iceServers: {
            urls: [
              'turn:turn.cloudflare.com:3478?transport=udp',
              'turns:turn.cloudflare.com:443?transport=tcp',
            ],
            username: 'cf-temp-user',
            credential: 'cf-temp-cred',
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch,
  });
  assert.equal(cfFetchCalled, true);
  assert.equal(cfRes.hasTurn, true);
  assert.equal(cfRes.hasTurnTls443, true);
  assert.equal(cfRes.turnSource, 'rest');
  assert.ok(String(cfRes.iceServers[0].urls).startsWith('stun:'));
  const cfTurn = cfRes.iceServers.find((s) => s.username === 'cf-temp-user');
  assert.ok(cfTurn);
  assert.equal(Array.isArray(cfTurn.urls) ? cfTurn.urls[0] : cfTurn.urls, 'turns:turn.cloudflare.com:443?transport=tcp');

  // 6. Generic HTTPS REST SSRF guard rejects http://, loopback, and metadata IPs
  let ssrfFetchCalls = 0;
  const guardFetch = (async () => {
    ssrfFetchCalls += 1;
    return new Response('[]', { status: 200 });
  }) as typeof fetch;

  for (const unsafeUrl of [
    'http://turn-rest.example.com/creds',
    'https://127.0.0.1/creds',
    'https://169.254.169.254/latest/meta-data',
    'https://localhost/creds',
  ]) {
    const res = await resolveP2PIceServers({
      env: { TURN_REST_API_URL: unsafeUrl },
      fetchImpl: guardFetch,
    });
    assert.equal(res.hasTurn, false);
    assert.equal(res.turnSource, 'none');
  }
  assert.equal(ssrfFetchCalls, 0, 'Unsafe SSRF TURN_REST_API_URL must never be fetched');
});

class InMemoryBus {
  private peers = new Map<string, Set<(env: P2PSignalEnvelope) => void>>();

  createTransport(params: {
    provider: 'supabase-realtime' | 'backend-ws';
    peerId: string;
    failConnect?: boolean;
  }): P2PSignalingTransport {
    const { provider, peerId, failConnect = false } = params;
    const listeners = new Set<(env: P2PSignalEnvelope) => void>();
    const statusListeners = new Set<(connected: boolean) => void>();
    let connected = false;

    return {
      provider,
      connect: async () => {
        if (failConnect) {
          throw new Error(`${provider} blocked`);
        }
        connected = true;
        this.peers.set(peerId, listeners);
        for (const cb of statusListeners) cb(true);
      },
      send: async (env: P2PSignalEnvelope) => {
        if (!connected) return;
        for (const [targetPeerId, targetListeners] of this.peers.entries()) {
          if (targetPeerId === peerId) continue;
          if (env.toPeerId && env.toPeerId !== targetPeerId) continue;
          for (const cb of targetListeners) {
            queueMicrotask(() => cb(env));
          }
        }
      },
      onMessage: (handler) => {
        listeners.add(handler);
        return () => listeners.delete(handler);
      },
      onStatusChange: (handler) => {
        statusListeners.add(handler);
        return () => statusListeners.delete(handler);
      },
      disconnect: async () => {
        connected = false;
        this.peers.delete(peerId);
        for (const cb of statusListeners) cb(false);
        listeners.clear();
        statusListeners.clear();
      },
    };
  }
}

test('DualBridgeSignalingTransport eliminates split-brain and deduplicates signals across buses', async () => {
  const supaBus = new InMemoryBus();
  const wsBus = new InMemoryBus();

  // Peer A reaches BOTH Supabase Realtime and /api/ws
  const peerABridge = new DualBridgeSignalingTransport({
    peerId: 'host-a',
    transports: [
      supaBus.createTransport({ provider: 'supabase-realtime', peerId: 'host-a' }),
      wsBus.createTransport({ provider: 'backend-ws', peerId: 'host-a' }),
    ],
  });

  // Peer B has Supabase Realtime blocked, ONLY /api/ws succeeds
  const peerBBridge = new DualBridgeSignalingTransport({
    peerId: 'viewer-b',
    transports: [
      supaBus.createTransport({
        provider: 'supabase-realtime',
        peerId: 'viewer-b',
        failConnect: true,
      }),
      wsBus.createTransport({ provider: 'backend-ws', peerId: 'viewer-b' }),
    ],
  });

  // Peer C reaches BOTH buses (verifies exact-once deduplication!)
  const peerCBridge = new DualBridgeSignalingTransport({
    peerId: 'viewer-c',
    transports: [
      supaBus.createTransport({ provider: 'supabase-realtime', peerId: 'viewer-c' }),
      wsBus.createTransport({ provider: 'backend-ws', peerId: 'viewer-c' }),
    ],
  });

  const receivedByA: P2PSignalEnvelope[] = [];
  const receivedByB: P2PSignalEnvelope[] = [];
  const receivedByC: P2PSignalEnvelope[] = [];
  peerABridge.onMessage((env) => receivedByA.push(env));
  peerBBridge.onMessage((env) => receivedByB.push(env));
  peerCBridge.onMessage((env) => receivedByC.push(env));

  await Promise.all([peerABridge.connect(), peerBBridge.connect(), peerCBridge.connect()]);

  // Peer A broadcasts -> Peer B receives via /api/ws (zero split-brain!), Peer C receives ONCE (deduped!)
  await peerABridge.send({
    kind: 'peer-hello',
    roomName: 'room-dual',
    channelId: 'chan-dual',
    fromPeerId: 'host-a',
    fromRole: 'host',
    fromPublishing: true,
    sentAt: Date.now(),
  });

  // Peer B responds over /api/ws -> Peer A receives cleanly
  await peerBBridge.send({
    kind: 'peer-hello',
    roomName: 'room-dual',
    channelId: 'chan-dual',
    fromPeerId: 'viewer-b',
    fromRole: 'viewer',
    toPeerId: 'host-a',
    sentAt: Date.now(),
  });

  await waitFor(
    () => receivedByA.length === 1 && receivedByB.length === 1 && receivedByC.length === 1,
    2000,
    'dual-bridge delivery without split-brain',
  );
  // Wait a bit longer to confirm NO duplicate delivery on Peer C (connected to both buses)
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(receivedByC.length, 1, 'Dual-bus signal must be deduplicated to exactly 1 delivery');
  assert.equal(receivedByB[0]?.fromPeerId, 'host-a');
  assert.equal(receivedByA[0]?.fromPeerId, 'viewer-b');

  await Promise.all([
    peerABridge.disconnect(),
    peerBBridge.disconnect(),
    peerCBridge.disconnect(),
  ]);
});

test('No SDP offer storm on repeated peer-hello during ICE checking & automatic direct->TURN relay escalation', async () => {
  const bus = new InMemoryBus();

  // 1. Verify NO offer storm when viewer sends 5 peer-hellos while host ICE stays in 'checking'
  let hostOfferCount = 0;
  let hostPcChecking: FakeRTCPeerConnection | null = null;

  const hostBootstrap: P2PSignalingBootstrap = {
    channelId: 'chan-storm',
    peerId: 'host-storm',
    peerRole: 'host',
    signalingProvider: 'backend-ws',
    signalingToken: 'tok-host',
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    hasTurn: false,
    turnNotice: null,
  };

  const hostSession = new P2PRoomSession({
    roomName: 'room-storm',
    bootstrap: hostBootstrap,
    transport: bus.createTransport({ provider: 'backend-ws', peerId: 'host-storm' }),
    peerConnectionFactory: (cfg) => {
      const pc = new FakeRTCPeerConnection(cfg);
      // Keep ICE in 'checking' instead of instantly marking connected
      pc.markConnected = () => {
        pc.iceConnectionState = 'checking';
        pc.connectionState = 'connecting';
      };
      const origCreateOffer = pc.createOffer.bind(pc);
      pc.createOffer = async (opts) => {
        hostOfferCount += 1;
        return origCreateOffer(opts);
      };
      hostPcChecking = pc;
      return pc as unknown as RTCPeerConnection;
    },
  });

  await hostSession.connect();
  await hostSession.setLocalTracks(
    new FakeMediaStreamTrack('vid-storm', 'video') as unknown as MediaStreamTrack,
    new FakeMediaStreamTrack('aud-storm', 'audio') as unknown as MediaStreamTrack,
  );

  const rawViewerTransport = bus.createTransport({
    provider: 'backend-ws',
    peerId: 'viewer-storm',
  });
  await rawViewerTransport.connect();

  // Viewer spams 5 peer-hello envelopes rapidly while ICE is checking
  for (let i = 0; i < 5; i += 1) {
    await rawViewerTransport.send({
      kind: 'peer-hello',
      roomName: 'room-storm',
      channelId: 'chan-storm',
      fromPeerId: 'viewer-storm',
      fromRole: 'viewer',
      sentAt: Date.now() + i,
    });
    await new Promise((r) => setTimeout(r, 25));
  }

  await waitFor(() => hostOfferCount >= 1, 2000, 'host creates initial offer');
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(hostPcChecking);
  assert.equal(
    hostOfferCount,
    1,
    'Host must suppress double-offer from onnegotiationneeded and ignore redundant peer-hellos during ICE checking',
  );

  await hostSession.disconnect(false);
  await rawViewerTransport.disconnect();

  // 2. Verify STUN-first ('all') -> automatic TURN ('relay') escalation when hasTurn: true
  const relayBus = new InMemoryBus();
  const viewerConfigs: RTCConfiguration[] = [];
  const viewerPcs: FakeRTCPeerConnection[] = [];

  const hostRelayBootstrap: P2PSignalingBootstrap = {
    channelId: 'chan-relay',
    peerId: 'host-relay',
    peerRole: 'host',
    signalingProvider: 'backend-ws',
    signalingToken: 'tok-h',
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'turns:turn.example.com:443?transport=tcp', username: 'u', credential: 'p' },
    ],
    hasTurn: true,
    hasTurnTls443: true,
    turnSource: 'static',
    turnNotice: null,
  };
  const viewerRelayBootstrap: P2PSignalingBootstrap = {
    ...hostRelayBootstrap,
    peerId: 'viewer-relay',
    peerRole: 'viewer',
    signalingToken: 'tok-v',
  };

  const hostRelaySession = new P2PRoomSession({
    roomName: 'room-relay',
    bootstrap: hostRelayBootstrap,
    transport: relayBus.createTransport({ provider: 'backend-ws', peerId: 'host-relay' }),
    peerConnectionFactory: (cfg) => new FakeRTCPeerConnection(cfg) as unknown as RTCPeerConnection,
  });
  const viewerRelaySession = new P2PRoomSession({
    roomName: 'room-relay',
    bootstrap: viewerRelayBootstrap,
    transport: relayBus.createTransport({ provider: 'backend-ws', peerId: 'viewer-relay' }),
    relayFallbackDelayMs: 5000,
    peerConnectionFactory: (cfg) => {
      viewerConfigs.push(cfg);
      const pc = new FakeRTCPeerConnection(cfg);
      // On the FIRST attempt (iceTransportPolicy: 'all'), simulate blocked direct NAT ('checking' -> 'failed')
      if (cfg.iceTransportPolicy !== 'relay') {
        pc.markConnected = () => {
          pc.iceConnectionState = 'checking';
          pc.connectionState = 'connecting';
        };
      }
      viewerPcs.push(pc);
      return pc as unknown as RTCPeerConnection;
    },
  });

  await hostRelaySession.connect();
  await hostRelaySession.setLocalTracks(
    new FakeMediaStreamTrack('vid-relay', 'video') as unknown as MediaStreamTrack,
    null,
  );
  await viewerRelaySession.connect();

  await waitFor(() => viewerPcs.length === 1, 2000, 'initial STUN-first PC created');
  assert.equal(viewerConfigs[0]?.iceTransportPolicy, 'all');

  // Direct ICE fails -> engine automatically escalates to TURN relay ('relay') and recovers!
  viewerPcs[0].simulateIceState('failed', 'failed');

  await waitFor(
    () =>
      viewerConfigs.length >= 2 &&
      viewerConfigs[1]?.iceTransportPolicy === 'relay' &&
      viewerRelaySession.getConnectedPeerCount() === 1,
    3000,
    'automatic escalation to TURN relay and recovery',
  );
  const tel = await viewerRelaySession.collectTelemetry();
  assert.equal(tel.usingRelayFallback, true);
  assert.equal(tel.hasTurnTls443, true);

  await Promise.all([
    hostRelaySession.disconnect(false),
    viewerRelaySession.disconnect(false),
  ]);
});

test('Granular P2P failure diagnostics pinpoint signaling, SDP, ICE gathering, ICE connectivity, and TURN relay stages', () => {
  const sig = diagnoseP2PConnectionFailure({
    stage: 'signaling',
    iceState: 'new',
    hasTurn: false,
    hadRelayCandidate: false,
    signalingProvider: 'hybrid-dual',
  });
  assert.equal(sig.stage, 'signaling');
  assert.ok(sig.message.includes('sinalização') && sig.message.includes('Supabase Realtime + WebSocket'));

  const sdpOffer = diagnoseP2PConnectionFailure({
    iceState: 'new',
    hasTurn: false,
    hadRelayCandidate: false,
    offerSent: false,
    offerReceived: false,
  });
  assert.equal(sdpOffer.stage, 'sdp-offer');
  assert.ok(sdpOffer.message.includes('SDP'));

  const sdpAnswer = diagnoseP2PConnectionFailure({
    iceState: 'new',
    signalingState: 'have-local-offer',
    hasTurn: false,
    hadRelayCandidate: false,
    offerSent: true,
    answerReceived: false,
  });
  assert.equal(sdpAnswer.stage, 'sdp-answer');
  assert.ok(sdpAnswer.message.includes('SDP') && sdpAnswer.message.includes('have-local-offer'));

  const gather = diagnoseP2PConnectionFailure({
    iceState: 'failed',
    hasTurn: false,
    hadRelayCandidate: false,
    offerReceived: true,
    answerSent: true,
    localCandidates: { host: 2, srflx: 0, prflx: 0, relay: 0 },
    remoteCandidates: { host: 1, srflx: 1, prflx: 0, relay: 0 },
  });
  assert.equal(gather.stage, 'ice-gathering');
  assert.ok(gather.message.includes('coleta de candidatos ICE') && gather.message.includes('srflx:0'));

  const natNoTurn = diagnoseP2PConnectionFailure({
    iceState: 'failed',
    hasTurn: false,
    hadRelayCandidate: false,
    offerReceived: true,
    answerSent: true,
    localCandidates: { host: 1, srflx: 1, prflx: 0, relay: 0 },
    remoteCandidates: { host: 1, srflx: 1, prflx: 0, relay: 0 },
  });
  assert.equal(natNoTurn.stage, 'ice-connectivity');
  assert.ok(natNoTurn.message.includes('NAT') && natNoTurn.message.includes('TURN'));

  const turnFailed = diagnoseP2PConnectionFailure({
    iceState: 'failed',
    hasTurn: true,
    hasTurnTls443: true,
    hadRelayCandidate: false,
    offerReceived: true,
    answerSent: true,
    localCandidates: { host: 1, srflx: 1, prflx: 0, relay: 0 },
  });
  assert.equal(turnFailed.stage, 'turn-relay');
  assert.ok(turnFailed.message.includes('TURN TLS 443') && turnFailed.message.includes('relay'));
});
