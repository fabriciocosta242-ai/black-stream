import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import {
  clearSupabaseVerifierCaches,
  isServerSupabaseConfigured,
  setSupabaseVerifierOverride,
  verifySupabaseAccessToken,
} from '../src/server/supabaseVerifier.ts';
import { setStreamFriendshipVerifierOverride } from '../src/server/streamAuth.ts';
import { GUEST_STREAM_HEADER_NAME } from '../src/server/guestStreamAuth.ts';
import type {
  ConfigStatus,
  JoinStreamResponse,
  PublicStream,
  StartStreamResponse,
} from '../src/shared/types.ts';

const require = createRequire(import.meta.url);
const desktopSettingsMod = require('../electron/desktopSettings.cjs') as {
  DEFAULT_DESKTOP_SETTINGS: {
    launchAtLogin: boolean;
    startMinimized: boolean;
    closeToTray: boolean;
    minimizeToTray: boolean;
  };
  START_MINIMIZED_ARG: string;
  applyDesktopLoginItemSettings: (
    appRef: { isPackaged?: boolean; setLoginItemSettings?: (cfg: unknown) => void },
    settings: Partial<{
      launchAtLogin: boolean;
      startMinimized: boolean;
      closeToTray: boolean;
      minimizeToTray: boolean;
    }>,
    runtime?: { platform?: string; isPackaged?: boolean; execPath?: string; allowUnpackagedForTest?: boolean },
  ) => {
    applied: boolean;
    supported: boolean;
    skippedUnpackaged?: boolean;
    payload?: { openAtLogin: boolean; args: string[]; path?: string };
    settings: {
      launchAtLogin: boolean;
      startMinimized: boolean;
      closeToTray: boolean;
      minimizeToTray: boolean;
    };
  };
  buildWindowsLoginItemSettings: (
    settings: Partial<{ launchAtLogin: boolean; startMinimized: boolean }>,
    runtime?: { execPath?: string },
  ) => { openAtLogin: boolean; args: string[]; path?: string };
  loadDesktopSettings: (filePath: string) => {
    launchAtLogin: boolean;
    startMinimized: boolean;
    closeToTray: boolean;
    minimizeToTray: boolean;
  };
  resolveDesktopSettingsPath: (userDataDir: string) => string;
  saveDesktopSettings: (
    filePath: string,
    settings: Partial<{
      launchAtLogin: boolean;
      startMinimized: boolean;
      closeToTray: boolean;
      minimizeToTray: boolean;
    }>,
  ) => {
    launchAtLogin: boolean;
    startMinimized: boolean;
    closeToTray: boolean;
    minimizeToTray: boolean;
  };
  shouldHideToTrayOnClose: (opts: {
    isQuitting: boolean;
    isBroadcastLive: boolean;
    settings: { closeToTray: boolean };
  }) => boolean;
  shouldLaunchHiddenToTray: (
    argv: string[],
    settings: { startMinimized: boolean },
  ) => boolean;
};

const trayControllerMod = require('../electron/trayController.cjs') as {
  buildTrayMenuTemplate: (opts?: {
    isLive?: boolean;
    overlayVisible?: boolean;
    hotkeyLabel?: string;
    handlers?: Record<string, () => void>;
  }) => Array<{ id?: string; label?: string; type?: string; click?: () => void }>;
  getTrayTooltip: (isLive: boolean) => string;
};

function setupTestEnv(): void {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  process.env.LIVEKIT_URL = 'wss://test-livekit.example.com';
  process.env.LIVEKIT_API_KEY = 'APItestkey123456';
  process.env.LIVEKIT_API_SECRET = 'test_secret_key_for_unit_tests_32chars';
}

function base64UrlEncode(input: string | Buffer): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function signHs256Jwt(payload: Record<string, unknown>, secret: string): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify(payload));
  const sig = base64UrlEncode(
    crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest(),
  );
  return `${header}.${body}.${sig}`;
}

test('Cross-origin Electron Desktop private stream works WITHOUT cookies via X-Guest-Stream-Session + X-Host-Secret and Web viewer joins by code', async () => {
  setupTestEnv();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-desktop-private-'));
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
      detail: 'LiveKit ok',
      checkedAt: Date.now(),
    }),
  });

  try {
    const addr = server.httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1) CORS preflight from packaged Electron custom scheme must allow X-Guest-Stream-Session
    const preflight = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'blackstream://app',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, X-Host-Secret, X-Guest-Stream-Session',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'blackstream://app');
    const allowHeaders = (preflight.headers.get('access-control-allow-headers') || '').toLowerCase();
    assert.ok(
      allowHeaders.includes('x-guest-stream-session'),
      `CORS must allow X-Guest-Stream-Session header, got: ${allowHeaders}`,
    );

    // 2) Desktop guest starts private stream WITHOUT storing/sending any browser cookies
    const startRes = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: {
        Origin: 'blackstream://app',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Live Desktop Privada',
        quality: '1080p',
        streamerName: 'HostDesktop',
      }),
    });
    assert.equal(startRes.status, 201);
    const startData = (await startRes.json()) as StartStreamResponse;
    const roomName = startData.stream?.roomName;
    assert.ok(roomName, 'stream.roomName must be returned');
    assert.ok(startData.hostSecret, 'hostSecret must be returned');
    assert.ok(startData.inviteCode, 'inviteCode must be returned');
    assert.ok(
      startData.guestSessionToken && startData.guestSessionToken.includes('.'),
      'signed guestSessionToken must be returned in JSON for cookie-less Electron clients',
    );

    // 3) Confirm live from Desktop using X-Guest-Stream-Session + X-Host-Secret (NO Cookie header!)
    const confirmRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          Origin: 'blackstream://app',
          'Content-Type': 'application/json',
          'X-Host-Secret': startData.hostSecret,
          [GUEST_STREAM_HEADER_NAME]: startData.guestSessionToken!,
        },
        body: JSON.stringify({ videoPublished: true }),
      },
    );
    assert.equal(confirmRes.status, 200, 'Desktop confirm without cookies must succeed');

    // 4) Even if Electron omits BOTH cookie and X-Guest-Stream-Session on heartbeat, valid 256-bit X-Host-Secret authorizes the host
    const hbRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(roomName)}/heartbeat`,
      {
        method: 'POST',
        headers: {
          Origin: 'blackstream://app',
          'Content-Type': 'application/json',
          'X-Host-Secret': startData.hostSecret,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(hbRes.status, 200, 'Valid X-Host-Secret heartbeat must succeed even when Electron drops cookies');

    // 5) A DIFFERENT guest session presenting the hostSecret must still be rejected (403)
    const attackerStart = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Outra Live', quality: '720p' }),
    });
    const attackerData = (await attackerStart.json()) as StartStreamResponse;
    const spoofRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(roomName)}/heartbeat`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Secret': startData.hostSecret,
          [GUEST_STREAM_HEADER_NAME]: attackerData.guestSessionToken!,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(
      spoofRes.status,
      403,
      'Mismatched guestSessionToken must be rejected even if X-Host-Secret is supplied',
    );

    // 6) Web viewer (different origin, no login) joins Desktop's private stream using lowercase unformatted code
    const rawCode = startData.inviteCode!.replace(/-/g, '').toLowerCase();
    const webJoinRes = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: {
        Origin: 'https://black-stream.onrender.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        inviteCode: rawCode,
        viewerName: 'EspectadorWeb',
      }),
    });
    assert.equal(webJoinRes.status, 200, 'Web viewer must join Desktop private live by invite code');
    const webJoin = (await webJoinRes.json()) as JoinStreamResponse;
    assert.equal(webJoin.stream?.roomName, roomName);
    assert.ok(webJoin.guestSessionToken, 'Web guest viewer should also receive signed guestSessionToken');
    assert.ok(webJoin.token || webJoin.p2p, 'Join response must provide transport credentials');

    // 7) Private stream must NEVER appear in public /api/streams directory
    const dirRes = await fetch(`${baseUrl}/api/streams`);
    const dirData = (await dirRes.json()) as { streams: PublicStream[] };
    assert.equal(
      dirData.streams.some((s) => s.roomName === roomName),
      false,
      'Private code stream must never leak into public directory',
    );

    // 8) Regenerating code from Desktop without cookies invalidates old code and activates new code
    const regenRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(roomName)}/invite/regenerate`,
      {
        method: 'POST',
        headers: {
          Origin: 'blackstream://app',
          'Content-Type': 'application/json',
          'X-Host-Secret': startData.hostSecret,
          [GUEST_STREAM_HEADER_NAME]: startData.guestSessionToken!,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(regenRes.status, 200);
    const regenData = (await regenRes.json()) as { inviteCode: string };
    assert.notEqual(regenData.inviteCode, startData.inviteCode);

    const oldCodeJoin = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteCode: startData.inviteCode }),
    });
    assert.equal(oldCodeJoin.status, 404, 'Old invite code must be invalid after regeneration');

    const newCodeJoin = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteCode: regenData.inviteCode }),
    });
    assert.equal(newCodeJoin.status, 200, 'New invite code must immediately work');

    // 9) Ending stream from Desktop without cookies closes the room and invalidates the code
    const endRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(roomName)}/end`,
      {
        method: 'POST',
        headers: {
          Origin: 'blackstream://app',
          'Content-Type': 'application/json',
          'X-Host-Secret': startData.hostSecret,
          [GUEST_STREAM_HEADER_NAME]: startData.guestSessionToken!,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(endRes.status, 200);

    const afterEndJoin = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inviteCode: regenData.inviteCode }),
    });
    assert.equal(afterEndJoin.status, 404, 'Ended stream invite code must return 404');
  } finally {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Authenticated Friends stream works Desktop -> Web and returns truthful 503 if backend lacks Supabase auth config', async () => {
  setupTestEnv();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-friends-auth-'));

  const prevUrl = process.env.VITE_SUPABASE_URL;
  const prevSupaUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  const prevSupaKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  const prevAnon = process.env.VITE_SUPABASE_ANON_KEY;
  const prevSupaAnon = process.env.SUPABASE_ANON_KEY;

  delete process.env.VITE_SUPABASE_URL;
  delete process.env.SUPABASE_URL;
  delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  delete process.env.SUPABASE_PUBLISHABLE_KEY;
  delete process.env.VITE_SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_ANON_KEY;
  setSupabaseVerifierOverride(null);
  setStreamFriendshipVerifierOverride(null);
  clearSupabaseVerifierCaches();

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
      detail: 'LiveKit ok',
      checkedAt: Date.now(),
    }),
  });

  try {
    const addr = server.httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1) /api/config/status truthfully reports hasSupabaseAuthConfig=false when unconfigured
    const cfgRes = await fetch(`${baseUrl}/api/config/status`);
    assert.equal(cfgRes.status, 200);
    const cfg = (await cfgRes.json()) as ConfigStatus;
    assert.equal(cfg.hasSupabaseAuthConfig, false);

    // 2) Sending a Supabase JWT to /api/streams/start when backend lacks Supabase config returns 503 (not misleading 401!)
    const unconfiguredRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        Origin: 'blackstream://app',
        'Content-Type': 'application/json',
        Authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.sig',
      },
      body: JSON.stringify({ title: 'Live Amigos', quality: '1080p', mode: 'friends' }),
    });
    assert.equal(unconfiguredRes.status, 503);
    const unconfiguredBody = (await unconfiguredRes.json()) as { code?: string; error?: string };
    assert.equal(unconfiguredBody.code, 'supabase-auth-unconfigured');

    // 3) Now wire valid Supabase auth verification & friendship check -> Friends live works Desktop -> Web
    const hostId = '11111111-1111-4111-8111-111111111111';
    const friendId = '22222222-2222-4222-8222-222222222222';
    const strangerId = '33333333-3333-4333-8333-333333333333';
    const tokHost = 'supa-desktop-test-jwt-host-000001';
    const tokFriend = 'supa-desktop-test-jwt-friend-0002';
    const tokStranger = 'supa-desktop-test-jwt-stranger-03';

    setSupabaseVerifierOverride(async (token) => {
      if (token === tokHost) {
        return { id: hostId, email: 'host@test.local', name: 'HostUser', emailConfirmed: true };
      }
      if (token === tokFriend) {
        return { id: friendId, email: 'friend@test.local', name: 'FriendUser', emailConfirmed: true };
      }
      if (token === tokStranger) {
        return { id: strangerId, email: 'stranger@test.local', name: 'StrangerUser', emailConfirmed: true };
      }
      return null;
    });
    setStreamFriendshipVerifierOverride(
      async (a, b) => (a === hostId && b === friendId) || (a === friendId && b === hostId),
      async (uid) => {
        if (uid === friendId) return [hostId];
        if (uid === hostId) return [friendId];
        return [];
      },
    );

    const startRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        Origin: 'blackstream://app',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokHost}`,
      },
      body: JSON.stringify({ title: 'Live para Amigos', quality: '1080p', mode: 'friends' }),
    });
    assert.equal(startRes.status, 201);
    const startData = (await startRes.json()) as StartStreamResponse;
    const friendsRoomName = startData.stream?.roomName;
    assert.ok(friendsRoomName);

    const confirmRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(friendsRoomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          Origin: 'blackstream://app',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokHost}`,
          'X-Host-Secret': startData.hostSecret,
        },
        body: JSON.stringify({ videoPublished: true }),
      },
    );
    assert.equal(confirmRes.status, 200);

    // Accepted friend on Web sees the live
    const friendListRes = await fetch(`${baseUrl}/api/streams`, {
      headers: {
        Origin: 'https://black-stream.onrender.com',
        Authorization: `Bearer ${tokFriend}`,
      },
    });
    const friendList = (await friendListRes.json()) as { streams: PublicStream[] };
    assert.equal(
      friendList.streams.some((s) => s.roomName === friendsRoomName),
      true,
      'Accepted friend on Web must see Desktop friends stream',
    );

    // Stranger does NOT see the friends live
    const strangerListRes = await fetch(`${baseUrl}/api/streams`, {
      headers: { Authorization: `Bearer ${tokStranger}` },
    });
    const strangerList = (await strangerListRes.json()) as { streams: PublicStream[] };
    assert.equal(
      strangerList.streams.some((s) => s.roomName === friendsRoomName),
      false,
      'Non-friend must NOT see friends-only stream',
    );
  } finally {
    setSupabaseVerifierOverride(null);
    setStreamFriendshipVerifierOverride(null);
    clearSupabaseVerifierCaches();
    if (prevUrl !== undefined) process.env.VITE_SUPABASE_URL = prevUrl;
    if (prevSupaUrl !== undefined) process.env.SUPABASE_URL = prevSupaUrl;
    if (prevKey !== undefined) process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevKey;
    if (prevSupaKey !== undefined) process.env.SUPABASE_PUBLISHABLE_KEY = prevSupaKey;
    if (prevAnon !== undefined) process.env.VITE_SUPABASE_ANON_KEY = prevAnon;
    if (prevSupaAnon !== undefined) process.env.SUPABASE_ANON_KEY = prevSupaAnon;
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Supabase verifier HS256 JWT fallback validates signature, issuer, audience, and expiration securely', async () => {
  const prevViteUrl = process.env.VITE_SUPABASE_URL;
  const prevUrl = process.env.SUPABASE_URL;
  const prevViteKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  const prevKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  const prevSecret = process.env.SUPABASE_JWT_SECRET;
  const originalFetch = globalThis.fetch;

  const projectUrl = 'https://unitproject.supabase.co';
  const jwtSecret = 'unit-test-super-secret-supabase-jwt-hmac-key-256';
  delete process.env.VITE_SUPABASE_URL;
  delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  process.env.SUPABASE_URL = projectUrl;
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_unit_test_key';
  process.env.SUPABASE_JWT_SECRET = jwtSecret;
  setSupabaseVerifierOverride(null);
  clearSupabaseVerifierCaches();

  // Force /auth/v1/user network fetch to fail transiently so HS256 fallback is exercised
  globalThis.fetch = (async () => {
    throw new Error('Simulated transient upstream outage');
  }) as typeof fetch;

  try {
    assert.equal(isServerSupabaseConfigured(), true);
    const nowSec = Math.floor(Date.now() / 1000);
    const validToken = signHs256Jwt(
      {
        sub: '44444444-4444-4444-8444-444444444444',
        email: 'hs256@blackstream.test',
        aud: 'authenticated',
        iss: `${projectUrl}/auth/v1`,
        exp: nowSec + 300,
        user_metadata: { name: 'GamerHS256', email_verified: true },
      },
      jwtSecret,
    );

    const verified = await verifySupabaseAccessToken(validToken);
    assert.ok(verified, 'Valid HS256 Supabase token must be accepted when SUPABASE_JWT_SECRET matches');
    assert.equal(verified?.id, '44444444-4444-4444-8444-444444444444');
    assert.equal(verified?.name, 'GamerHS256');

    const badSecretToken = signHs256Jwt(
      {
        sub: '44444444-4444-4444-8444-444444444444',
        email: 'hs256@blackstream.test',
        aud: 'authenticated',
        iss: `${projectUrl}/auth/v1`,
        exp: nowSec + 300,
      },
      'wrong-secret',
    );
    assert.equal(await verifySupabaseAccessToken(badSecretToken), null, 'Forged HMAC signature must be rejected');

    const expiredToken = signHs256Jwt(
      {
        sub: '44444444-4444-4444-8444-444444444444',
        email: 'hs256@blackstream.test',
        aud: 'authenticated',
        iss: `${projectUrl}/auth/v1`,
        exp: nowSec - 60,
      },
      jwtSecret,
    );
    assert.equal(await verifySupabaseAccessToken(expiredToken), null, 'Expired JWT must be rejected');

    const wrongIssuerToken = signHs256Jwt(
      {
        sub: '44444444-4444-4444-8444-444444444444',
        email: 'hs256@blackstream.test',
        aud: 'authenticated',
        iss: 'https://evilproject.supabase.co/auth/v1',
        exp: nowSec + 300,
      },
      jwtSecret,
    );
    assert.equal(await verifySupabaseAccessToken(wrongIssuerToken), null, 'Wrong issuer JWT must be rejected');
  } finally {
    globalThis.fetch = originalFetch;
    clearSupabaseVerifierCaches();
    if (prevViteUrl === undefined) delete process.env.VITE_SUPABASE_URL;
    else process.env.VITE_SUPABASE_URL = prevViteUrl;
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevViteKey === undefined) delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    else process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevViteKey;
    if (prevKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = prevKey;
    if (prevSecret === undefined) delete process.env.SUPABASE_JWT_SECRET;
    else process.env.SUPABASE_JWT_SECRET = prevSecret;
  }
});

test('Electron Desktop Settings & Start with Windows persistence and close-to-tray live protection', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-desktop-settings-'));
  try {
    const filePath = desktopSettingsMod.resolveDesktopSettingsPath(tempDir);
    const initial = desktopSettingsMod.loadDesktopSettings(filePath);
    assert.deepEqual(initial, desktopSettingsMod.DEFAULT_DESKTOP_SETTINGS);

    const saved = desktopSettingsMod.saveDesktopSettings(filePath, {
      launchAtLogin: true,
      startMinimized: true,
      closeToTray: false,
      minimizeToTray: true,
    });
    assert.equal(saved.launchAtLogin, true);
    assert.equal(saved.startMinimized, true);
    assert.equal(saved.closeToTray, false);
    assert.equal(saved.minimizeToTray, true);

    const reloaded = desktopSettingsMod.loadDesktopSettings(filePath);
    assert.deepEqual(reloaded, saved);

    // Login item payload includes --startup and --start-minimized when startMinimized=true
    const loginPayload = desktopSettingsMod.buildWindowsLoginItemSettings(reloaded, {
      execPath: 'C:\\Program Files\\BLACK STREAM\\BLACK STREAM.exe',
    });
    assert.equal(loginPayload.openAtLogin, true);
    assert.deepEqual(loginPayload.args, ['--startup', desktopSettingsMod.START_MINIMIZED_ARG]);
    assert.equal(loginPayload.path, 'C:\\Program Files\\BLACK STREAM\\BLACK STREAM.exe');

    // Apply login item calls Electron app.setLoginItemSettings on packaged Windows builds
    let capturedLoginPayload: unknown = null;
    const applied = desktopSettingsMod.applyDesktopLoginItemSettings(
      {
        isPackaged: true,
        setLoginItemSettings: (cfg) => {
          capturedLoginPayload = cfg;
        },
      },
      reloaded,
      { platform: 'win32', isPackaged: true, execPath: 'C:\\BLACK STREAM.exe' },
    );
    assert.equal(applied.applied, true);
    assert.deepEqual(capturedLoginPayload, {
      openAtLogin: true,
      name: 'BLACK STREAM',
      args: ['--startup', '--start-minimized'],
      path: 'C:\\BLACK STREAM.exe',
    });

    // Unpackaged dev runs do NOT mutate OS Windows Startup registry
    const skippedDev = desktopSettingsMod.applyDesktopLoginItemSettings(
      { isPackaged: false, setLoginItemSettings: () => { throw new Error('must not run in dev'); } },
      reloaded,
      { platform: 'win32', isPackaged: false },
    );
    assert.equal(skippedDev.applied, false);
    assert.equal(skippedDev.skippedUnpackaged, true);

    // v1.0.6: Only explicit Windows startup CLI args hide to tray; manual launch ALWAYS shows main window
    assert.equal(
      desktopSettingsMod.shouldLaunchHiddenToTray(['app.exe', '--start-minimized'], { startMinimized: false }),
      true,
    );
    assert.equal(
      desktopSettingsMod.shouldLaunchHiddenToTray(['app.exe', '--startup'], { startMinimized: true }),
      true,
    );
    assert.equal(
      desktopSettingsMod.shouldLaunchHiddenToTray(['app.exe'], { startMinimized: true }),
      false,
    );
    assert.equal(
      desktopSettingsMod.shouldLaunchHiddenToTray(['app.exe'], { startMinimized: false }),
      false,
    );

    // Close-to-tray protection: ALWAYS hides to tray when live (even if closeToTray=false), never when quitting
    assert.equal(
      desktopSettingsMod.shouldHideToTrayOnClose({
        isQuitting: false,
        isBroadcastLive: true,
        settings: { closeToTray: false },
      }),
      true,
      'Active broadcast must never be killed by closing the window',
    );
    assert.equal(
      desktopSettingsMod.shouldHideToTrayOnClose({
        isQuitting: false,
        isBroadcastLive: false,
        settings: { closeToTray: true },
      }),
      true,
    );
    assert.equal(
      desktopSettingsMod.shouldHideToTrayOnClose({
        isQuitting: false,
        isBroadcastLive: false,
        settings: { closeToTray: false },
      }),
      false,
    );
    assert.equal(
      desktopSettingsMod.shouldHideToTrayOnClose({
        isQuitting: true,
        isBroadcastLive: true,
        settings: { closeToTray: true },
      }),
      false,
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Electron Windows System Tray menu adapts dynamically between idle and live states and dispatches real actions', () => {
  const calls: string[] = [];
  const handlers = {
    onOpenApp: () => calls.push('open-app'),
    onToggleOverlay: () => calls.push('toggle-overlay'),
    onStartStream: () => calls.push('start-stream'),
    onStopStream: () => calls.push('stop-stream'),
    onOpenSettings: () => calls.push('open-settings'),
    onQuit: () => calls.push('quit'),
  };

  assert.equal(trayControllerMod.getTrayTooltip(false), 'BLACK STREAM');
  assert.equal(trayControllerMod.getTrayTooltip(true), 'BLACK STREAM — Transmitindo ao vivo');

  const idleMenu = trayControllerMod.buildTrayMenuTemplate({
    isLive: false,
    overlayVisible: false,
    hotkeyLabel: 'F10',
    handlers,
  });
  const idleIds = idleMenu.filter((i) => i.id).map((i) => i.id);
  assert.deepEqual(idleIds, [
    'open-app',
    'toggle-overlay',
    'start-stream',
    'open-settings',
    'quit-app',
  ]);
  assert.ok(idleMenu.find((i) => i.id === 'toggle-overlay')?.label?.includes('Abrir Mini Black (F10)'));

  const liveMenu = trayControllerMod.buildTrayMenuTemplate({
    isLive: true,
    overlayVisible: true,
    hotkeyLabel: 'F10',
    handlers,
  });
  const liveIds = liveMenu.filter((i) => i.id).map((i) => i.id);
  assert.deepEqual(liveIds, [
    'open-app',
    'toggle-overlay',
    'stop-stream',
    'open-settings',
    'quit-app',
  ]);
  assert.ok(liveMenu.find((i) => i.id === 'toggle-overlay')?.label?.includes('Ocultar Mini Black (F10)'));

  for (const item of idleMenu) item.click?.();
  liveMenu.find((i) => i.id === 'stop-stream')?.click?.();

  assert.deepEqual(calls, [
    'open-app',
    'toggle-overlay',
    'start-stream',
    'open-settings',
    'quit',
    'stop-stream',
  ]);
});

test('Structural verification: Electron shell preserves auto-updater, exposes Tray/Startup/Overlay APIs, keeps version 1.0.3, and discloses Windows window-audio honestly', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as {
    version: string;
  };
  assert.equal(pkg.version, '1.0.7', 'App dev version must be 1.0.7');

  const mainSrc = fs.readFileSync(path.resolve('electron/main.cjs'), 'utf8');
  assert.ok(mainSrc.includes('new Tray('), 'electron/main.cjs must instantiate real Electron Tray');
  assert.ok(mainSrc.includes('prepareAppForUpdateRestart'), 'Auto-updater restart teardown must be preserved');
  assert.ok(mainSrc.includes('blackstream:get-desktop-settings'));
  assert.ok(mainSrc.includes('blackstream:update-desktop-settings'));
  assert.ok(mainSrc.includes('blackstream:set-live-state'));
  assert.ok(mainSrc.includes('blackstream:copy-text'));

  const preloadSrc = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
  assert.ok(preloadSrc.includes('isDesktopTraySupported'));
  assert.ok(preloadSrc.includes('getDesktopSettings'));
  assert.ok(preloadSrc.includes('updateDesktopSettings'));
  assert.ok(preloadSrc.includes('copyTextToClipboard'));
  assert.ok(preloadSrc.includes('onDesktopShellCommand'));

  const pickerSrc = fs.readFileSync(
    path.resolve('src/components/DesktopSourcePickerModal.tsx'),
    'utf8',
  );
  assert.ok(
    pickerSrc.includes('includeExclusiveWindowAudio') &&
      pickerSrc.includes('WASAPI Process Loopback') &&
      pickerSrc.includes('sem fallback para áudio geral do sistema'),
    'DesktopSourcePickerModal must provide explicit per-window WASAPI opt-in state and honest disclosure without global system audio fallback',
  );

  const overlaySrc = fs.readFileSync(path.resolve('src/components/ElectronOverlays.tsx'), 'utf8');
  assert.ok(overlaySrc.includes('set-broadcast-mode'));
  assert.ok(overlaySrc.includes('start-stream'));
  assert.ok(overlaySrc.includes('copyTextToClipboard'));
  assert.ok(overlaySrc.includes('open-main-app'));
});
