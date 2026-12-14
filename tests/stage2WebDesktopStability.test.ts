import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import {
  classifyGameCaptureDiagnosis,
  getPlatformRuntimeTerm,
  StreamStabilityTracker,
} from '../src/lib/streamStabilityTracker.ts';
import { computeP2pReconnectBackoffMs } from '../src/lib/streamContinuity.ts';
import { areUsersAcceptedFriendsServerSideWithStatus } from '../src/server/streamAuth.ts';

const ROOT = process.cwd();
const TRUSTED_JSON = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'BlackStream',
};

function readFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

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

interface WsHandle {
  ws: WebSocket;
  messages: any[];
  close: () => Promise<void>;
}

async function connectP2pWs(
  wsBaseUrl: string,
  ticket: string,
  cookie?: string,
): Promise<WsHandle> {
  const messages: any[] = [];
  const ws = new WebSocket(`${wsBaseUrl}/api/ws`, {
    headers: cookie ? { Cookie: cookie } : undefined,
  });
  ws.on('message', (raw) => {
    try {
      messages.push(JSON.parse(String(raw)));
    } catch {
      // ignore
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  ws.send(JSON.stringify({ type: 'p2p:join', token: ticket }));
  await waitFor(
    () => messages.some((m) => m.type === 'p2p:joined'),
    3000,
    'p2p:joined',
  );
  return {
    ws,
    messages,
    close: async () => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        await new Promise<void>((resolve) => {
          ws.once('close', () => resolve());
          ws.close();
        });
      }
    },
  };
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
  assert.equal(res.status, 201, `register failed for ${email}`);
  const data = (await res.json()) as { user: { id: string; name: string } };
  return {
    id: data.user.id,
    displayName: data.user.name,
    cookie: extractCookieHeader(res),
  };
}

async function makeFriends(
  baseUrl: string,
  userA: { id: string; cookie: string },
  userB: { id: string; cookie: string },
) {
  const reqRes = await fetch(`${baseUrl}/api/friends/request`, {
    method: 'POST',
    headers: { ...TRUSTED_JSON, Cookie: userA.cookie },
    body: JSON.stringify({ targetUserId: userB.id }),
  });
  assert.equal(reqRes.status, 200);

  const snapRes = await fetch(`${baseUrl}/api/friends`, {
    headers: { Cookie: userB.cookie },
  });
  assert.equal(snapRes.status, 200);
  const snap = (await snapRes.json()) as {
    incomingRequests: Array<{ id: string; fromUserId: string }>;
  };
  const incoming = snap.incomingRequests.find(
    (r) => r.fromUserId === userA.id,
  );
  assert.ok(incoming, 'Expected incoming friend request');

  const acceptRes = await fetch(`${baseUrl}/api/friends/respond`, {
    method: 'POST',
    headers: { ...TRUSTED_JSON, Cookie: userB.cookie },
    body: JSON.stringify({ requestId: incoming.id, action: 'accept' }),
  });
  assert.equal(acceptRes.status, 200);
}

describe('BLACK STREAM v1.0.6 Stage 2 — Web & Desktop stability, quality, and connection resilience', () => {
  it('StreamStabilityTracker never declares 60 FPS sustained from a single spike or oscillating feed', () => {
    const tracker = new StreamStabilityTracker({ minSamplesForSustained: 8 });

    // Single 60 FPS spike must remain insufficient-data
    const first = tracker.record({
      timestamp: 1000,
      targetFps: 60,
      capturedFps: 60,
      encodedFps: 60,
      sentFps: 60,
      bitrateBps: 12_000_000,
    });
    assert.equal(first.status, 'insufficient-data');
    assert.equal(first.isTargetFpsSustained, false);

    // Fluctuating 34–60 FPS over 10 samples must NOT be sustained
    const oscillating = [34, 60, 36, 58, 35, 60, 37, 59, 34, 60];
    let summary = first;
    oscillating.forEach((fps, idx) => {
      summary = tracker.record({
        timestamp: 2000 + idx * 1000,
        targetFps: 60,
        capturedFps: fps,
        encodedFps: fps,
        sentFps: fps,
        bitrateBps: 10_000_000,
      });
    });
    assert.equal(summary.isTargetFpsSustained, false);
    assert.notEqual(summary.status, 'sustained');

    // Sustained 58–60 FPS over a fresh window with zero freezes IS sustained
    tracker.reset();
    let steadySummary = tracker.getSummary(60);
    for (let i = 0; i < 10; i += 1) {
      steadySummary = tracker.record({
        timestamp: 10_000 + i * 1000,
        targetFps: 60,
        capturedFps: 60,
        encodedFps: 59,
        sentFps: 59,
        bitrateBps: 14_000_000,
        rttMs: 18,
        jitterMs: 2.4,
        packetLossRate: 0.001,
        freezeDelta: 0,
      });
    }
    assert.equal(steadySummary.status, 'sustained');
    assert.equal(steadySummary.isTargetFpsSustained, true);
    assert.ok((steadySummary.p50Fps ?? 0) >= 58);
    assert.ok((steadySummary.p10Fps ?? 0) >= 58);

    // A freeze invalidates sustained status immediately
    const afterFreeze = tracker.record({
      timestamp: 25_000,
      targetFps: 60,
      capturedFps: 60,
      encodedFps: 59,
      sentFps: 59,
      freezeDelta: 1,
    });
    assert.equal(afterFreeze.isTargetFpsSustained, false);
    assert.equal(afterFreeze.cumulativeFreezes, 1);
  });

  it('classifyGameCaptureDiagnosis separates GPU 3D/DWM capture contention from encoder saturation', () => {
    // Real user evidence: Fortnite ~31 FPS CPU VP8 @ 7.5 ms encode time (encoder has plenty of headroom)
    const cpuEvidence = classifyGameCaptureDiagnosis({
      targetFps: 60,
      capturedFps: 31,
      encodedFps: 31,
      encodeTimeMs: 7.5,
      encoderMode: 'software',
      displaySurface: 'monitor',
      isDesktop: true,
    });
    assert.equal(cpuEvidence.category, 'gpu-dwm-capture-contention');

    // Real user evidence: Fortnite ~35 FPS GPU H.264 @ 11.3 ms encode time on window capture
    const gpuWindowEvidence = classifyGameCaptureDiagnosis({
      targetFps: 60,
      capturedFps: 35,
      encodedFps: 35,
      encodeTimeMs: 11.3,
      encoderMode: 'hardware',
      displaySurface: 'window',
      isDesktop: true,
    });
    assert.equal(gpuWindowEvidence.category, 'window-capture-pacing');

    // Hybrid laptop cross-adapter copy
    const crossAdapter = classifyGameCaptureDiagnosis({
      targetFps: 60,
      capturedFps: 34,
      encodedFps: 34,
      encodeTimeMs: 9.0,
      encoderMode: 'hardware',
      displaySurface: 'monitor',
      crossAdapterCopyLikely: true,
      isDesktop: true,
    });
    assert.equal(crossAdapter.category, 'cross-adapter-copy');

    // Actual encoder overload (>16.7 ms/frame at 60 FPS)
    const overloaded = classifyGameCaptureDiagnosis({
      targetFps: 60,
      capturedFps: 60,
      encodedFps: 42,
      encodeTimeMs: 22.4,
      encoderMode: 'software',
      displaySurface: 'monitor',
      isDesktop: false,
    });
    assert.equal(overloaded.category, 'encoder-saturation');
  });

  it('computeP2pReconnectBackoffMs uses bounded progressive steps (~44.5s across 5 attempts)', () => {
    assert.deepEqual(
      [1, 2, 3, 4, 5, 6].map((n) => computeP2pReconnectBackoffMs(n)),
      [2500, 5000, 9000, 14000, 14000, 14000],
    );
  });

  it('getPlatformRuntimeTerm returns Desktop copy in Electron and browser copy on Web', () => {
    const desktopWin = {
      blackStreamDesktop: { isElectronDesktop: true },
    };
    const webWin = {};
    assert.equal(getPlatformRuntimeTerm('subject', desktopWin), 'aplicativo Desktop');
    assert.equal(getPlatformRuntimeTerm('subject', webWin), 'navegador');
    assert.equal(
      getPlatformRuntimeTerm('chrome-or-app', desktopWin),
      'o aplicativo BLACK STREAM',
    );
    assert.equal(
      getPlatformRuntimeTerm('chrome-or-app', webWin),
      'o Google Chrome',
    );
  });

  it('areUsersAcceptedFriendsServerSideWithStatus distinguishes transient errors from real unfriend and uses fallback token', async () => {
    const originalFetch = globalThis.fetch;
    const origUrl = process.env.SUPABASE_URL;
    const origKey = process.env.SUPABASE_PUBLISHABLE_KEY;
    const fakeStore = { getFriendIds: () => [] } as unknown as Parameters<
      typeof areUsersAcceptedFriendsServerSideWithStatus
    >[3];
    try {
      process.env.SUPABASE_URL = 'https://example.supabase.co';
      process.env.SUPABASE_PUBLISHABLE_KEY = 'anon-key-test';

      // Case 1: Transient 503 returns ok:false so active friend is NOT evicted
      globalThis.fetch = (async () =>
        new Response('service unavailable', { status: 503 })) as typeof fetch;
      const transient = await areUsersAcceptedFriendsServerSideWithStatus(
        'host-1',
        'viewer-1',
        'supabase',
        fakeStore,
        { bypassCache: true, supabaseToken: 'expired-or-flaky-token' },
      );
      assert.deepEqual(transient, { ok: false, allowed: false });

      // Case 2: Viewer token 401 expires after 1h, fallback host token succeeds with accepted friendship
      let calls = 0;
      globalThis.fetch = (async (_url, init) => {
        calls += 1;
        const auth = (init?.headers as Record<string, string>)?.Authorization || '';
        if (auth.includes('viewer-expired')) {
          return new Response('jwt expired', { status: 401 });
        }
        return new Response(JSON.stringify([{ user_a: 'host-1', user_b: 'viewer-1' }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;
      const withFallback = await areUsersAcceptedFriendsServerSideWithStatus(
        'host-1',
        'viewer-1',
        'supabase',
        fakeStore,
        {
          bypassCache: true,
          supabaseToken: 'viewer-expired',
          fallbackSupabaseToken: 'host-fresh-token',
        },
      );
      assert.equal(calls, 2);
      assert.deepEqual(withFallback, { ok: true, allowed: true });

      // Case 3: Authoritative empty array -> ok:true, allowed:false (genuine unfriend)
      globalThis.fetch = (async () =>
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;
      const unfriended = await areUsersAcceptedFriendsServerSideWithStatus(
        'host-1',
        'viewer-1',
        'supabase',
        fakeStore,
        { bypassCache: true, supabaseToken: 'valid-token' },
      );
      assert.deepEqual(unfriended, { ok: true, allowed: false });
    } finally {
      globalThis.fetch = originalFetch;
      if (origUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = origUrl;
      if (origKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
      else process.env.SUPABASE_PUBLISHABLE_KEY = origKey;
    }
  });

  it('Live server preserves P2P media on unexpected WS close, emits peer-bye on explicit leave, and refreshes ICE securely', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-stage2-'));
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
    const sockets: WsHandle[] = [];

    try {
      const host = await registerUser(
        baseUrl,
        'Stage2 Host',
        'stage2-host@example.com',
        'SenhaForte123!',
      );
      const friend = await registerUser(
        baseUrl,
        'Stage2 Friend',
        'stage2-friend@example.com',
        'SenhaForte123!',
      );
      const outsider = await registerUser(
        baseUrl,
        'Stage2 Outsider',
        'stage2-outsider@example.com',
        'SenhaForte123!',
      );
      await makeFriends(baseUrl, host, friend);

      // Start & confirm friends stream
      const startRes = await fetch(`${baseUrl}/api/streams/start`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: host.cookie },
        body: JSON.stringify({
          title: 'Stage 2 Stability Test',
          quality: '1080p',
          fps: 60,
          streamMode: 'friends',
        }),
      });
      assert.equal(startRes.status, 201);
      const startData = (await startRes.json()) as {
        stream: { roomName: string };
        hostSecret: string;
        p2p: { signalingToken: string };
      };
      const roomName = startData.stream.roomName;

      const confirmRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/confirm`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: host.cookie,
            'X-Host-Secret': startData.hostSecret,
          },
          body: JSON.stringify({ actualWidth: 1920, actualHeight: 1080, actualFps: 60 }),
        },
      );
      assert.equal(confirmRes.status, 200);

      // Friend joins
      const joinRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/join`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: friend.cookie },
          body: JSON.stringify({}),
        },
      );
      assert.equal(joinRes.status, 200);
      const joinData = (await joinRes.json()) as {
        viewerIdentity: string;
        p2p: { signalingToken: string };
      };

      // Both connect to P2P WS relay
      const hostWs = await connectP2pWs(wsBaseUrl, startData.p2p.signalingToken, host.cookie);
      sockets.push(hostWs);
      const friendWs = await connectP2pWs(wsBaseUrl, joinData.p2p.signalingToken, friend.cookie);
      sockets.push(friendWs);

      // Verify ping/pong keep-alive works
      friendWs.ws.send(JSON.stringify({ type: 'ping' }));
      await waitFor(
        () => friendWs.messages.some((m) => m.type === 'pong'),
        2000,
        'pong response',
      );

      // 1) Unexpected WS close from friend MUST NOT emit peer-bye to host
      await friendWs.close();
      await new Promise((r) => setTimeout(r, 180));
      const unexpectedPeerBye = hostWs.messages.some(
        (m) => m.type === 'p2p:signal' && m.envelope?.kind === 'peer-bye',
      );
      assert.equal(
        unexpectedPeerBye,
        false,
        'Unexpected WS close must NOT broadcast peer-bye and kill active WebRTC media',
      );

      // 2) Reconnect friend WS and send explicit p2p:leave -> MUST emit peer-bye to host
      const friendWs2 = await connectP2pWs(wsBaseUrl, joinData.p2p.signalingToken, friend.cookie);
      sockets.push(friendWs2);
      friendWs2.ws.send(JSON.stringify({ type: 'p2p:leave' }));
      await waitFor(
        () =>
          hostWs.messages.some(
            (m) => m.type === 'p2p:signal' && m.envelope?.kind === 'peer-bye',
          ),
        2000,
        'explicit peer-bye after p2p:leave',
      );

      // 3) Refresh ICE endpoint security + functionality
      const unauthRefresh = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/refresh-ice`,
        {
          method: 'POST',
          headers: TRUSTED_JSON,
          body: JSON.stringify({}),
        },
      );
      assert.equal(unauthRefresh.status, 401);

      const outsiderRefresh = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/refresh-ice`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: outsider.cookie },
          body: JSON.stringify({}),
        },
      );
      assert.equal(outsiderRefresh.status, 403);

      const hostRefresh = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/refresh-ice`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: host.cookie,
            'X-Host-Secret': startData.hostSecret,
          },
          body: JSON.stringify({}),
        },
      );
      assert.equal(hostRefresh.status, 200);
      const hostRefreshBody = (await hostRefresh.json()) as {
        p2p: { iceServers: unknown[]; signalingToken: string };
      };
      assert.ok(hostRefreshBody.p2p);
      assert.ok(Array.isArray(hostRefreshBody.p2p.iceServers));
      assert.ok(hostRefreshBody.p2p.signalingToken.length > 20);

      const friendRefresh = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/refresh-ice`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: friend.cookie },
          body: JSON.stringify({ peerId: joinData.viewerIdentity }),
        },
      );
      assert.equal(friendRefresh.status, 200);
      const friendRefreshBody = (await friendRefresh.json()) as {
        p2p: { iceServers: unknown[]; signalingToken: string };
      };
      assert.ok(friendRefreshBody.p2p);
      assert.ok(Array.isArray(friendRefreshBody.p2p.iceServers));
      assert.ok(friendRefreshBody.p2p.signalingToken.length > 20);

      // 4) Heartbeat on non-existent room returns 404 with code STREAM_NOT_FOUND
      const missingHb = await fetch(
        `${baseUrl}/api/streams/non-existent-room-stage2/heartbeat`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            'X-Host-Secret': 'bogus-secret',
          },
          body: JSON.stringify({ viewerCount: 0 }),
        },
      );
      assert.equal(missingHb.status, 404);
      const missingHbBody = (await missingHb.json()) as { code?: string };
      assert.equal(missingHbBody.code, 'STREAM_NOT_FOUND');
    } finally {
      for (const s of sockets) {
        await s.close().catch(() => {});
      }
      await close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Shared WEB+DESKTOP video optimizations, keep-alive signaling, 4K60 probe, and v1.0.6 preservation invariants hold', () => {
    const serverSrc = readFile('server.ts');
    const livekitHealthSrc = readFile('src/server/livekitHealth.ts');
    const p2pEngineSrc = readFile('src/lib/p2pStreamEngine.ts');
    const p2pSignalingSrc = readFile('src/lib/p2pSignaling.ts');
    const viewerOptSrc = readFile('src/lib/viewerOptimization.ts');
    const broadcastSrc = readFile('src/views/BroadcastView.tsx');
    const watchSrc = readFile('src/views/WatchView.tsx');
    const sidebarSrc = readFile('src/components/Sidebar.tsx');
    const pkg = JSON.parse(readFile('package.json')) as { version: string };

    // Server TTL & non-destructive WS close & fail-safe reconciliation
    assert.match(serverSrc, /HEARTBEAT_TTL_MS\s*=\s*90_000/);
    assert.match(serverSrc, /HOST_RECONNECT_GRACE_MS\s*=\s*90_000/);
    assert.match(serverSrc, /ws\.on\('close',\s*\(\)\s*=>\s*\{[\s\S]*?detachP2pRelayPeer\(false\)/);
    assert.match(serverSrc, /friendshipCheck\.ok\s*&&\s*!friendshipCheck\.allowed/);

    // 6-hour TURN & signaling TTL headroom for 4h streams
    assert.match(livekitHealthSrc, /21_600/);

    // Shared WEB + DESKTOP low-latency video pipeline (NOT gated on Desktop-only) + ICE refresh + online recovery
    assert.match(p2pEngineSrc, /refreshIceServers\s*\(/);
    assert.match(p2pEngineSrc, /connectionPathLabel/);
    assert.match(p2pEngineSrc, /cumulativePacketLossRate/);
    assert.match(p2pEngineSrc, /isDesktopWindowsAudioEnhancedRuntime\(\)/);
    assert.match(p2pSignalingSrc, /updateSignalingToken/);
    assert.match(p2pSignalingSrc, /type:\s*'ping'/);

    // 4K60 viewer decode probe & cumulative packet loss / freezes
    assert.match(viewerOptSrc, /canDecode2160p60/);
    assert.match(viewerOptSrc, /3840/);
    assert.match(viewerOptSrc, /cumulativePacketLossRate/);

    // Background-safe heartbeats & 3h ICE refresh wired in BroadcastView and WatchView
    assert.match(broadcastSrc, /createBackgroundSafeInterval/);
    assert.match(broadcastSrc, /refreshStreamIceCredentials/);
    assert.match(watchSrc, /MAX_P2P_AUTO_RECONNECTS\s*=\s*5/);
    assert.match(watchSrc, /refreshStreamIceCredentials/);

    // Preservation constraints
    assert.equal(pkg.version, '1.0.6');
    assert.ok(
      sidebarSrc.includes(
        'https://github.com/fabriciocosta242-ai/black-stream/releases/download/v1.0.5/BLACK-STREAM-Setup-1.0.5-x64.exe',
      ),
      'WEB download link must remain on official v1.0.5 release',
    );
    assert.ok(
      fs.existsSync(path.join(ROOT, 'electron/windowsAudioWorker.cjs')),
      'WASAPI worker must be preserved',
    );
    assert.ok(
      fs.existsSync(path.join(ROOT, 'native/windows-wasapi-loopback/index.cjs')),
      'WASAPI native bridge must be preserved',
    );
  });

  it('Safe 404 room restoration restores vanished rooms for verified hosts, blocks duplicates, blocks unauthorized callers, and never resurrects intentionally ended rooms', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-review-404-'));
    process.env.BLACK_STREAM_SKIP_LISTEN = '1';
    delete process.env.LIVEKIT_URL;
    delete process.env.LIVEKIT_API_KEY;
    delete process.env.LIVEKIT_API_SECRET;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    process.env.NODE_ENV = 'test';

    const { createAppServer } = await import('../server.ts');
    const { httpServer, activeStreams, close } = await createAppServer({
      port: 0,
      dataDir: tmpDir,
      skipVite: true,
      disableReconcileTimer: true,
    });
    const port = (httpServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const host = await registerUser(
        baseUrl,
        'Restore Host',
        'restore-host@example.com',
        'SenhaForte123!',
      );
      const friend = await registerUser(
        baseUrl,
        'Restore Friend',
        'restore-friend@example.com',
        'SenhaForte123!',
      );
      const outsider = await registerUser(
        baseUrl,
        'Restore Outsider',
        'restore-outsider@example.com',
        'SenhaForte123!',
      );
      await makeFriends(baseUrl, host, friend);

      // 1) Start & confirm a friends stream
      const startRes = await fetch(`${baseUrl}/api/streams/start`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: host.cookie },
        body: JSON.stringify({
          title: 'Live Sobrevive Reincio',
          quality: '1080p',
          fps: 60,
          streamMode: 'friends',
        }),
      });
      assert.equal(startRes.status, 201);
      const startData = (await startRes.json()) as {
        stream: { roomName: string };
        hostSecret: string;
        p2p: { channelId: string };
      };
      const roomName = startData.stream.roomName;

      // Simulate sudden server restart wiping in-memory activeStreams
      activeStreams.delete(roomName);
      assert.equal(activeStreams.size, 0);

      // Heartbeat now returns 404 STREAM_NOT_FOUND
      const hb404 = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/heartbeat`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: host.cookie,
            'X-Host-Secret': startData.hostSecret,
          },
          body: JSON.stringify({ viewerCount: 1 }),
        },
      );
      assert.equal(hb404.status, 404);

      // 2) Unauthenticated restore attempt with only X-Host-Secret MUST be rejected (401)
      const unauthRestore = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/rejoin`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            'X-Host-Secret': startData.hostSecret,
          },
          body: JSON.stringify({
            restoreIfMissing: true,
            title: 'Unauth Hijack',
            quality: '1080p',
            fps: 60,
          }),
        },
      );
      assert.equal(unauthRestore.status, 401);
      assert.equal(activeStreams.size, 0);

      // 3) Legacy rejoin without restoreIfMissing still returns 404 (backward compat)
      const legacyRejoin = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/rejoin`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: host.cookie,
            'X-Host-Secret': startData.hostSecret,
          },
          body: JSON.stringify({}),
        },
      );
      assert.equal(legacyRejoin.status, 404);

      // 4) Authenticated host restores vanished room cleanly
      const restoreRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/rejoin`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: host.cookie,
            'X-Host-Secret': startData.hostSecret,
          },
          body: JSON.stringify({
            restoreIfMissing: true,
            title: 'Live Sobrevive Reincio',
            quality: '1080p',
            fps: 60,
            p2pChannelId: startData.p2p.channelId,
          }),
        },
      );
      assert.equal(restoreRes.status, 200);
      const restoreData = (await restoreRes.json()) as {
        restored?: boolean;
        hostSecret?: string;
        stream: { roomName: string };
        p2p: { channelId: string; signalingToken: string };
      };
      assert.equal(restoreData.restored, true);
      assert.equal(restoreData.stream.roomName, roomName);
      assert.equal(restoreData.p2p.channelId, startData.p2p.channelId);
      assert.equal(activeStreams.size, 1);

      // Outsider still CANNOT join restored friends room, while accepted friend CAN
      const outsiderJoin = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/join`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: outsider.cookie },
          body: JSON.stringify({}),
        },
      );
      assert.equal(outsiderJoin.status, 403);

      const friendJoin = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/join`,
        {
          method: 'POST',
          headers: { ...TRUSTED_JSON, Cookie: friend.cookie },
          body: JSON.stringify({}),
        },
      );
      assert.equal(friendJoin.status, 200);

      // 5) Anti-duplicate protection: attempting restore with a second roomName while host
      // already has an active friends room returns existing room instead of creating a duplicate
      const dupAttempt = await fetch(
        `${baseUrl}/api/streams/bs-otherdup99/rejoin`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: host.cookie,
            'X-Host-Secret': startData.hostSecret,
          },
          body: JSON.stringify({
            restoreIfMissing: true,
            title: 'Should Not Duplicate',
            quality: '1080p',
            fps: 60,
          }),
        },
      );
      assert.equal(dupAttempt.status, 200);
      const dupBody = (await dupAttempt.json()) as {
        restored?: boolean;
        stream: { roomName: string };
      };
      assert.equal(dupBody.restored, false);
      assert.equal(dupBody.stream.roomName, roomName);
      assert.equal(activeStreams.size, 1, 'Must never create duplicate active rooms for same host');

      // 6) Intentional /end tombstones the room so stray heartbeats/rejoins NEVER resurrect it
      const endRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/end`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: host.cookie,
            'X-Host-Secret': restoreData.hostSecret || startData.hostSecret,
          },
        },
      );
      assert.equal(endRes.status, 200);
      assert.equal(activeStreams.size, 0);

      const resurrectAttempt = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(roomName)}/rejoin`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: host.cookie,
            'X-Host-Secret': startData.hostSecret,
          },
          body: JSON.stringify({
            restoreIfMissing: true,
            title: 'Zombie Room',
            quality: '1080p',
            fps: 60,
          }),
        },
      );
      assert.equal(
        resurrectAttempt.status,
        404,
        'Intentionally ended room must NEVER be resurrected by stray rejoin/heartbeat',
      );
      assert.equal(activeStreams.size, 0);
    } finally {
      await close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('BackendWebSocketSignalingTransport rotates token on open socket, replaces p2pToken in URL, and never leaks duplicate sockets', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-review-wsrot-'));
    process.env.BLACK_STREAM_SKIP_LISTEN = '1';
    delete process.env.LIVEKIT_URL;
    delete process.env.LIVEKIT_API_KEY;
    delete process.env.LIVEKIT_API_SECRET;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    process.env.NODE_ENV = 'test';

    const { createAppServer } = await import('../server.ts');
    const { BackendWebSocketSignalingTransport } = await import('../src/lib/p2pSignaling.ts');
    const { httpServer, close } = await createAppServer({
      port: 0,
      dataDir: tmpDir,
      skipVite: true,
      disableReconcileTimer: true,
    });
    const port = (httpServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsBaseUrl = `ws://127.0.0.1:${port}`;

    // Provide Node global WebSocket polyfill using ws library for transport test
    const origGlobalWs = (globalThis as Record<string, unknown>).WebSocket;
    (globalThis as Record<string, unknown>).WebSocket = WebSocket;

    try {
      const host = await registerUser(
        baseUrl,
        'WS Rotate Host',
        'ws-rotate-host@example.com',
        'SenhaForte123!',
      );
      const startRes = await fetch(`${baseUrl}/api/streams/start`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: host.cookie },
        body: JSON.stringify({
          title: 'WS Token Rotation',
          quality: '1080p',
          fps: 60,
          streamMode: 'friends',
        }),
      });
      const startData = (await startRes.json()) as {
        stream: { roomName: string };
        hostSecret: string;
        p2p: { channelId: string; peerId: string; signalingToken: string };
      };

      const transport = new BackendWebSocketSignalingTransport({
        roomName: startData.stream.roomName,
        channelId: startData.p2p.channelId,
        peerId: startData.p2p.peerId,
        signalingToken: startData.p2p.signalingToken,
        wsEndpointUrl: `${wsBaseUrl}/api/ws?p2pToken=${encodeURIComponent(startData.p2p.signalingToken)}`,
      });

      await transport.connect();
      assert.equal(transport.getDiagnostics().connected, true);
      assert.equal(transport.getDiagnostics().reconnectCount, 0);

      // Fetch fresh token via /refresh-ice and rotate on the live open socket
      const refreshRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(startData.stream.roomName)}/refresh-ice`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: host.cookie,
            'X-Host-Secret': startData.hostSecret,
          },
          body: JSON.stringify({}),
        },
      );
      assert.equal(refreshRes.status, 200);
      const refreshData = (await refreshRes.json()) as {
        p2p: { signalingToken: string };
      };
      transport.updateSignalingToken(refreshData.p2p.signalingToken);

      // Verify resolveWsUrl replaces p2pToken even when wsEndpointUrl initially contained p2pToken=
      const resolvedUrl = (
        transport as unknown as { resolveWsUrl: () => string }
      ).resolveWsUrl();
      assert.ok(
        resolvedUrl.includes(encodeURIComponent(refreshData.p2p.signalingToken)) ||
          resolvedUrl.includes(refreshData.p2p.signalingToken),
        'resolveWsUrl must replace stale p2pToken in wsEndpointUrl',
      );
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(transport.getDiagnostics().connected, true);
      assert.equal(
        transport.getDiagnostics().reconnectCount,
        0,
        'In-place token rotation must not disconnect or inflate reconnectCount',
      );

      await transport.disconnect();
      assert.equal(transport.getDiagnostics().connected, false);
    } finally {
      if (origGlobalWs === undefined) {
        delete (globalThis as Record<string, unknown>).WebSocket;
      } else {
        (globalThis as Record<string, unknown>).WebSocket = origGlobalWs;
      }
      await close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('P2PRoomSession.refreshIceServers updates ICE config on all peers and triggers ICE restart ONLY for TURN-relayed peers', async () => {
    const { P2PRoomSession } = await import('../src/lib/p2pStreamEngine.ts');

    const sentEnvelopes: Array<Record<string, unknown>> = [];
    let updatedToken: string | null = null;
    const mockTransport = {
      provider: 'backend-ws' as const,
      connect: async () => {},
      send: async (env: Record<string, unknown>) => {
        sentEnvelopes.push(env);
      },
      onMessage: () => () => {},
      onStatusChange: () => () => {},
      updateSignalingToken: (t: string) => {
        updatedToken = t;
      },
      getDiagnostics: () => ({
        connected: true,
        reconnectCount: 0,
        lastDisconnectReason: null,
      }),
      disconnect: async () => {},
    };

    const setConfigCalls: Array<{ peer: string; urls: unknown }> = [];
    const iceRestartOffers: string[] = [];

    const makeMockPc = (peerLabel: string) =>
      ({
        iceConnectionState: 'connected',
        connectionState: 'connected',
        signalingState: 'stable',
        setConfiguration: (cfg: RTCConfiguration) => {
          setConfigCalls.push({ peer: peerLabel, urls: cfg.iceServers });
        },
        createOffer: async (opts?: RTCOfferOptions) => {
          if (opts?.iceRestart) iceRestartOffers.push(peerLabel);
          return { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' };
        },
        setLocalDescription: async () => {},
        getSenders: () => [],
        getReceivers: () => [],
        getStats: async () => new Map(),
        close: () => {},
      }) as unknown as RTCPeerConnection;

    const session = new P2PRoomSession({
      roomName: 'bs-relay-refresh',
      bootstrap: {
        channelId: 'chan-1',
        signalingProvider: 'backend-ws',
        peerId: 'host-1',
        peerRole: 'host',
        signalingToken: 'tok-initial',
        iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
        hasTurn: true,
        hasTurnTls443: true,
        turnSource: 'rest',
        turnNotice: null,
      },
      transport: mockTransport as never,
    });

    await session.connect();

    // Inject two active peers: one direct P2P (srflx) and one TURN relay (relay)
    const peersMap = (
      session as unknown as { peers: Map<string, Record<string, unknown>> }
    ).peers;
    peersMap.set('viewer-direct', {
      remotePeerId: 'viewer-direct',
      remoteRole: 'viewer',
      pc: makeMockPc('viewer-direct'),
      iceTransportPolicy: 'all',
      lastCandidateType: 'srflx',
      makingOffer: false,
      iceRestartAttempts: 0,
      hasConnectedOnce: true,
    });
    peersMap.set('viewer-relay', {
      remotePeerId: 'viewer-relay',
      remoteRole: 'viewer',
      pc: makeMockPc('viewer-relay'),
      iceTransportPolicy: 'all',
      lastCandidateType: 'relay',
      makingOffer: false,
      iceRestartAttempts: 0,
      hasConnectedOnce: true,
    });

    const newIceServers: RTCIceServer[] = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'turns:turn.example.com:443?transport=tcp', username: 'u2', credential: 'c2' },
    ];
    session.refreshIceServers(newIceServers, 'tok-refreshed');
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(updatedToken, 'tok-refreshed');
    assert.equal(
      setConfigCalls.length,
      2,
      'setConfiguration should update both direct and relay peers',
    );
    assert.deepEqual(
      iceRestartOffers,
      ['viewer-relay'],
      'In-place ICE restart should run ONLY on TURN-relayed peer, leaving direct P2P peer undisturbed',
    );
    await session.disconnect();
  });

  it('Bounded transient-auth grace cap, 50-min viewer auth renewal, Desktop 1.0.5 wire compat, and low-end PC compatibility hold', async () => {
    const serverSrc = readFile('server.ts');
    const watchSrc = readFile('src/views/WatchView.tsx');
    const broadcastSrc = readFile('src/views/BroadcastView.tsx');

    // Bounded transient auth grace (never permanent authorization on auth errors)
    assert.match(serverSrc, /MAX_TRANSIENT_AUTH_GRACE_MS\s*=\s*5\s*\*\s*60\s*\*\s*1000/);
    assert.match(serverSrc, /authFailureSince/);
    assert.match(serverSrc, /now\s*-\s*failureSince\s*>\s*MAX_TRANSIENT_AUTH_GRACE_MS/);
    assert.match(serverSrc, /recentlyEndedRooms/);

    // Viewer refreshes Supabase JWT + TURN/signaling every 50 min (< 1h JWT TTL)
    assert.match(watchSrc, /FIFTY_MINUTES_MS\s*=\s*50\s*\*\s*60\s*\*\s*1000/);
    assert.match(broadcastSrc, /restoreIfMissing:\s*true/);

    // Low-end / iGPU-only / CPU-only PC compatibility: never require dedicated GPU
    const { evaluateDesktopGpuOptions } = await import('../src/lib/desktopPerformanceEngine.ts');

    const igpuOnlyOptions = evaluateDesktopGpuOptions({
      gpu: {
        adapters: [],
        selection: {
          dedicatedGpuAvailable: false,
          dedicatedGpuCompatible: false,
          dedicatedGpuName: null,
          integratedGpuAvailable: true,
          integratedGpuCompatible: true,
          integratedGpuName: 'Intel UHD Graphics 620',
          recommendedGpuName: 'Intel UHD Graphics 620',
        },
        hardwareEncoderFamily: 'Intel Quick Sync',
      },
    } as never);
    const byModeIgpu = new Map(igpuOnlyOptions.map((o) => [o.id, o]));
    assert.equal(byModeIgpu.get('auto')?.available, true);
    assert.equal(byModeIgpu.get('integrated')?.available, true);
    assert.equal(byModeIgpu.get('cpu')?.available, true);
    assert.equal(byModeIgpu.get('dedicated')?.available, false);

    const cpuOnlyOptions = evaluateDesktopGpuOptions({
      gpu: {
        adapters: [],
        selection: {
          dedicatedGpuAvailable: false,
          dedicatedGpuCompatible: false,
          dedicatedGpuName: null,
          integratedGpuAvailable: false,
          integratedGpuCompatible: false,
          integratedGpuName: null,
          recommendedGpuName: null,
        },
        hardwareEncoderFamily: 'CPU Software',
      },
    } as never);
    const byModeCpu = new Map(cpuOnlyOptions.map((o) => [o.id, o]));
    assert.equal(byModeCpu.get('auto')?.available, true);
    assert.equal(byModeCpu.get('cpu')?.available, true);
    assert.equal(byModeCpu.get('dedicated')?.available, false);

    // Desktop 1.0.5 legacy wire compatibility against updated backend
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-review-v105-'));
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

    try {
      const legacyHost = await registerUser(
        baseUrl,
        'Legacy 1.0.5 Host',
        'legacy105@example.com',
        'SenhaForte123!',
      );
      // v1.0.5 style start payload (minimal fields, no 1.0.6 extensions)
      const sRes = await fetch(`${baseUrl}/api/streams/start`, {
        method: 'POST',
        headers: { ...TRUSTED_JSON, Cookie: legacyHost.cookie },
        body: JSON.stringify({
          title: 'Desktop 1.0.5 Stream',
          quality: '1080p',
          fps: 60,
        }),
      });
      assert.equal(sRes.status, 201);
      const sData = (await sRes.json()) as {
        stream: { roomName: string };
        hostSecret: string;
      };
      // v1.0.5 style confirm + minimal heartbeat
      const cRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(sData.stream.roomName)}/confirm`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: legacyHost.cookie,
            'X-Host-Secret': sData.hostSecret,
          },
          body: JSON.stringify({}),
        },
      );
      assert.equal(cRes.status, 200);
      const hRes = await fetch(
        `${baseUrl}/api/streams/${encodeURIComponent(sData.stream.roomName)}/heartbeat`,
        {
          method: 'POST',
          headers: {
            ...TRUSTED_JSON,
            Cookie: legacyHost.cookie,
            'X-Host-Secret': sData.hostSecret,
          },
          body: JSON.stringify({ viewerCount: 0 }),
        },
      );
      assert.equal(hRes.status, 200);
    } finally {
      await close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

