import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import {
  createDefaultShortcutMap,
  getEnabledDesktopGlobalShortcuts,
  isSafeDesktopGlobalBinding,
  updateShortcutInMap,
} from '../src/lib/shortcuts.ts';
import {
  apiFetch,
  resolveApiUrl,
  setApiBaseUrlOverrideForTests,
} from '../src/lib/apiBase.ts';
import {
  clearSupabaseVerifierCaches,
  setSupabaseVerifierOverride,
} from '../src/server/supabaseVerifier.ts';
import { setStreamFriendshipVerifierOverride } from '../src/server/streamAuth.ts';
import type {
  JoinStreamResponse,
  PublicStream,
  StartStreamResponse,
} from '../src/shared/types.ts';

const require = createRequire(import.meta.url);

const shortcutGuardMod = require('../electron/globalShortcutGuard.cjs') as {
  validateDesktopGlobalAccelerator: (acc: string) => {
    safe: boolean;
    accelerator: string;
    reason?: string;
  };
  isSafeDesktopGlobalAccelerator: (acc: string) => boolean;
  filterSafeDesktopGlobalShortcuts: (
    items: Array<{ id: string; accelerator: string }>,
  ) => {
    allowed: Array<{ id: string; accelerator: string }>;
    rejected: Array<{ id: string; accelerator: string; reason: string }>;
  };
};

const oauthServerMod = require('../electron/desktopOAuthServer.cjs') as {
  createDesktopOAuthLoopbackController: (opts?: {
    onCallback?: (payload: {
      code: string;
      flowId: string;
      error: string;
      errorDescription: string;
      source: string;
    }) => void;
    preferredPorts?: number[];
    timeoutMs?: number;
  }) => {
    startSession: () => Promise<{
      ok: boolean;
      port: number | null;
      redirectTo: string | null;
      error?: string;
    }>;
    stopSession: () => void;
    getActiveRedirectTo: () => string | null;
  };
};

const runtimeConfigMod = require('../electron/runtimeConfig.cjs') as {
  parseDesktopOAuthCallbackUrl: (rawUrl: string) => {
    code: string;
    flowId: string;
    error: string;
    errorDescription: string;
  } | null;
};

const desktopApiProxyMod = require('../electron/desktopApiProxy.cjs') as {
  createDesktopApiProxy: (opts?: { fetchImpl?: typeof fetch }) => {
    cookieJar: {
      snapshot: (origin: string) => Record<string, string>;
      clear: (origin?: string) => void;
    };
    invokeApiFetch: (
      apiBaseUrl: string | null,
      payload: {
        path: string;
        method?: string;
        headers?: Record<string, string>;
        body?: string;
      },
    ) => Promise<{
      ok: boolean;
      status: number;
      statusText: string;
      headers: Array<[string, string]>;
      bodyText: string;
    }>;
  };
};

function setupTestEnv(): void {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  process.env.LIVEKIT_URL = 'wss://test-livekit.example.com';
  process.env.LIVEKIT_API_KEY = 'APItestkey123456';
  process.env.LIVEKIT_API_SECRET = 'test_secret_key_for_unit_tests_32chars';
}

// ============================================================================
// §4 — Windows Keyboard Hijacking Protection (I, P, M & bare typing keys)
// ============================================================================

test('§4: Electron globalShortcutGuard strictly blocks bare I, P, M, Shift+I, Shift+P, Shift+M and all plain typing keys while allowing safe F-keys and Ctrl/Alt combos', () => {
  const blocked = [
    'I',
    'i',
    'Shift+I',
    'P',
    'p',
    'Shift+P',
    'M',
    'm',
    'Shift+M',
    'A',
    'Z',
    '1',
    'Space',
    'Enter',
    'Backspace',
    'Escape',
    'Tab',
    'Up',
    'Alt+F4',
    'Alt+Tab',
    'CommandOrControl+C',
    'CommandOrControl+V',
    'F5',
    'F12',
    'Super+I',
  ];

  for (const acc of blocked) {
    const res = shortcutGuardMod.validateDesktopGlobalAccelerator(acc);
    assert.equal(
      res.safe,
      false,
      `Accelerator "${acc}" MUST be blocked from OS-level globalShortcut registration`,
    );
  }

  const allowed = [
    'F10',
    'F9',
    'F8',
    'F6',
    'F11',
    'Shift+F9',
    'CommandOrControl+Shift+M',
    'CommandOrControl+Shift+E',
    'CommandOrControl+Shift+P',
    'Alt+S',
    'Alt+I',
    'Alt+P',
    'Alt+M',
    'CommandOrControl+Alt+I',
  ];

  for (const acc of allowed) {
    const res = shortcutGuardMod.validateDesktopGlobalAccelerator(acc);
    assert.equal(
      res.safe,
      true,
      `Safe global accelerator "${acc}" should be allowed (got error: ${res.reason})`,
    );
  }

  // Verify default Desktop shortcut map NEVER exports bare typing keys (I, Shift+I, P, M, F) as OS globals
  // while cleanly exporting safe F-keys (F9 Mini Tela, F10 Mini Black) and Ctrl+Shift+E.
  const defaults = createDefaultShortcutMap({ isDesktop: true });
  const exportedGlobals = getEnabledDesktopGlobalShortcuts(defaults);
  const exportedAccs = new Set(exportedGlobals.map((item) => item.accelerator));
  assert.equal(exportedAccs.has('I'), false);
  assert.equal(exportedAccs.has('Shift+I'), false);
  assert.equal(exportedAccs.has('P'), false);
  assert.equal(exportedAccs.has('M'), false);
  assert.equal(exportedAccs.has('F'), false);
  assert.equal(exportedAccs.has('F9'), true);
  assert.equal(exportedAccs.has('F10'), true);
  assert.equal(exportedAccs.has('CommandOrControl+Shift+E'), true);

  // Verify isSafeDesktopGlobalBinding directly on default kept Desktop bindings
  assert.equal(isSafeDesktopGlobalBinding(defaults.miniBlackToggle), true);
  assert.equal(isSafeDesktopGlobalBinding(defaults.floatingPanelToggle), true);
  assert.equal(isSafeDesktopGlobalBinding(defaults.playerPlayPause), false);
  assert.equal(isSafeDesktopGlobalBinding(defaults.playerMuteToggle), false);
  assert.equal(isSafeDesktopGlobalBinding(defaults.playerFullscreenToggle), false);
  assert.equal(isSafeDesktopGlobalBinding(defaults.broadcastStopRequest), true);

  // Rebinding playerMuteToggle to Alt+M makes it safely exportable as OS global
  const rebound = updateShortcutInMap(defaults, 'playerMuteToggle', {
    code: 'KeyM',
    key: 'm',
    ctrlKey: false,
    altKey: true,
    shiftKey: false,
    label: 'Alt+M',
    enabled: true,
  });
  assert.equal(rebound.ok, true);
  const afterRebind = getEnabledDesktopGlobalShortcuts(rebound.map);
  assert.ok(
    afterRebind.some(
      (item) => item.id === 'playerMuteToggle' && item.accelerator === 'Alt+M',
    ),
  );
});

test('§4: electron/main.cjs enforces globalShortcutGuard on syncGlobalShortcuts & registerDesktopShortcut and unregisters on quit', () => {
  const mainSource = fs.readFileSync(
    path.resolve(process.cwd(), 'electron/main.cjs'),
    'utf8',
  );
  assert.ok(mainSource.includes("require('./globalShortcutGuard.cjs')"));
  assert.ok(mainSource.includes('validateDesktopGlobalAccelerator(accelerator)'));
  assert.ok(mainSource.includes("app.on('before-quit'"));
  assert.ok(mainSource.includes('unregisterAllManagedShortcuts();'));
  assert.ok(mainSource.includes('globalShortcut.unregisterAll();'));
});

// ============================================================================
// §2 — Desktop Google OAuth RFC 8252 Loopback Server & Deep-Link Variants
// ============================================================================

test('§2: RFC 8252 Desktop OAuth loopback server binds to 127.0.0.1, delivers PKCE code to Desktop, returns clean BLACK STREAM page, and shuts down', async () => {
  let receivedPayload: {
    code: string;
    flowId: string;
    error: string;
    errorDescription: string;
    source: string;
  } | null = null;

  const controller = oauthServerMod.createDesktopOAuthLoopbackController({
    preferredPorts: [0],
    timeoutMs: 10_000,
    postCallbackGraceMs: 250,
    onCallback: (payload) => {
      receivedPayload = payload;
    },
  } as Parameters<typeof oauthServerMod.createDesktopOAuthLoopbackController>[0]);

  try {
    const started = await controller.startSession();
    assert.equal(started.ok, true);
    assert.ok(started.port && started.port > 0);
    assert.equal(
      started.redirectTo,
      `http://127.0.0.1:${started.port}/auth/callback`,
    );

    const callbackRes = await fetch(
      `${started.redirectTo}?code=pkce_desktop_code_999&sb_flow_id=flow_abc_123`,
    );
    assert.equal(callbackRes.status, 200);
    assert.equal(
      callbackRes.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate',
    );
    assert.equal(callbackRes.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(callbackRes.headers.get('x-content-type-options'), 'nosniff');

    const html = await callbackRes.text();
    assert.ok(html.includes('BLACK STREAM DESKTOP'));
    assert.ok(html.includes('Login com Google concluído'));
    assert.ok(html.includes('href="blackstream://app/auth/focus"'));
    assert.equal(html.includes('pkce_desktop_code_999'), false);

    assert.deepEqual(receivedPayload, {
      code: 'pkce_desktop_code_999',
      flowId: 'flow_abc_123',
      error: '',
      errorDescription: '',
      source: 'loopback',
    });

    // Wait briefly for automatic shutdown after grace window
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(controller.getActiveRedirectTo(), null);
  } finally {
    controller.stopSession();
  }
});

test('§2: parseDesktopOAuthCallbackUrl accepts valid Desktop protocol variants and rejects untrusted hosts/paths', () => {
  assert.deepEqual(
    runtimeConfigMod.parseDesktopOAuthCallbackUrl(
      'blackstream://app/auth/callback?code=code_1&sb_flow_id=f1',
    ),
    { code: 'code_1', flowId: 'f1', error: '', errorDescription: '' },
  );

  assert.deepEqual(
    runtimeConfigMod.parseDesktopOAuthCallbackUrl(
      'blackstream://auth/callback?code=code_2',
    ),
    { code: 'code_2', flowId: '', error: '', errorDescription: '' },
  );

  assert.deepEqual(
    runtimeConfigMod.parseDesktopOAuthCallbackUrl(
      '--url="blackstream://app/?code=code_3"',
    ),
    { code: 'code_3', flowId: '', error: '', errorDescription: '' },
  );

  assert.equal(
    runtimeConfigMod.parseDesktopOAuthCallbackUrl(
      'blackstream://evil/auth/callback?code=bad',
    ),
    null,
  );
  assert.equal(
    runtimeConfigMod.parseDesktopOAuthCallbackUrl(
      'blackstream://app/other?code=bad',
    ),
    null,
  );
  assert.equal(
    runtimeConfigMod.parseDesktopOAuthCallbackUrl(
      'https://blackstream.app/auth/callback?code=web_only',
    ),
    null,
  );
});

// ============================================================================
// §1 & §3 — Desktop ADM Session Cookie-Jar Proxy, Friends Broadcast & Private Codes
// ============================================================================

test('§1 & §3: Packaged Desktop proxy persists bs_auth_bridge & bs_guest_stream cookies, lets ADM start friends broadcast without false login prompt, and lets mobile join Desktop private code after confirm', async () => {
  setupTestEnv();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-desktop-audit-'));
  const { createAppServer } = await import('../server.ts');

  const admId = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
  const friendId = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
  const strangerId = 'cccccccc-3333-4333-8333-cccccccccccc';

  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  process.env.SUPABASE_URL = 'https://audit-project.supabase.co';
  process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_audit_test';

  const admToken = 'adm-desktop-jwt-valid-token-0001';
  const friendToken = 'mobile-friend-jwt-valid-token-0002';
  const strangerToken = 'stranger-jwt-valid-token-0003';

  setSupabaseVerifierOverride(async (token) => {
    if (token === admToken) {
      return {
        id: admId,
        email: 'adm@blackstream.app',
        name: 'ADM Owner',
        emailConfirmed: true,
      };
    }
    if (token === friendToken) {
      return {
        id: friendId,
        email: 'friend@blackstream.app',
        name: 'Amigo Mobile',
        emailConfirmed: true,
      };
    }
    if (token === strangerToken) {
      return {
        id: strangerId,
        email: 'stranger@blackstream.app',
        name: 'Desconhecido',
        emailConfirmed: true,
      };
    }
    return null;
  });

  setStreamFriendshipVerifierOverride(async (userA, userB) => {
    const pair = new Set([userA, userB]);
    return pair.has(admId) && pair.has(friendId);
  });

  const appServer = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
    onCreateRoom: async () => {},
    onProbeLiveKit: async () => ({
      outcome: 'ok',
      httpStatus: 200,
      detail: 'LiveKit OK',
      checkedAt: Date.now(),
    }),
  });

  const addr = appServer.httpServer.address() as AddressInfo;
  const apiBaseUrl = `http://127.0.0.1:${addr.port}`;
  const desktopProxy = desktopApiProxyMod.createDesktopApiProxy();

  try {
    // ------------------------------------------------------------------------
    // §1: ADM logs in on Desktop -> syncs session -> starts friends broadcast
    // ------------------------------------------------------------------------
    const syncRes = await desktopProxy.invokeApiFetch(apiBaseUrl, {
      path: '/api/auth/session-sync',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${admToken}`,
        'X-BlackStream-Auth': admToken,
      },
      body: JSON.stringify({ accessToken: admToken }),
    });
    assert.equal(syncRes.status, 200, `Session sync failed: ${syncRes.bodyText}`);
    const jarAfterSync = desktopProxy.cookieJar.snapshot(apiBaseUrl);
    assert.ok(
      jarAfterSync.bs_auth_bridge,
      'Desktop main cookie jar MUST store bs_auth_bridge cookie from /api/auth/session-sync',
    );

    // Even if Authorization header were stripped on an upstream hop, the Desktop
    // cookie jar carries bs_auth_bridge so ADM is recognized and NEVER asked to log in again!
    const startFriendsRes = await desktopProxy.invokeApiFetch(apiBaseUrl, {
      path: '/api/streams/start',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Live ADM Desktop para Amigos',
        hostName: 'ADM Owner',
        quality: '1080p',
        fps: 60,
        isPrivate: false,
      }),
    });
    assert.equal(
      startFriendsRes.status,
      201,
      `ADM friends start should succeed via Desktop cookie jar (got ${startFriendsRes.status}: ${startFriendsRes.bodyText})`,
    );
    const friendsStart = JSON.parse(
      startFriendsRes.bodyText,
    ) as StartStreamResponse;
    assert.equal(friendsStart.stream.streamMode, 'friends');

    const confirmFriendsRes = await desktopProxy.invokeApiFetch(apiBaseUrl, {
      path: `/api/streams/${encodeURIComponent(friendsStart.stream.roomName)}/confirm`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Host-Secret': friendsStart.hostSecret,
      },
      body: JSON.stringify({
        actualWidth: 1920,
        actualHeight: 1080,
        actualFps: 60,
      }),
    });
    assert.equal(confirmFriendsRes.status, 200);

    // Accepted friend on mobile sees ADM's Desktop stream immediately
    const mobileListRes = await fetch(`${apiBaseUrl}/api/streams`, {
      headers: {
        Authorization: `Bearer ${friendToken}`,
        'X-BlackStream-Auth': friendToken,
      },
    });
    assert.equal(mobileListRes.status, 200);
    const mobileList = (await mobileListRes.json()) as {
      streams: PublicStream[];
      authenticated?: boolean;
    };
    assert.equal(mobileList.authenticated, true);
    assert.ok(
      mobileList.streams.some(
        (s) => s.roomName === friendsStart.stream.roomName,
      ),
      'Mobile friend MUST see ADM Desktop friends stream',
    );

    // Non-friend stranger cannot see or join ADM's friends stream
    const strangerListRes = await fetch(`${apiBaseUrl}/api/streams`, {
      headers: {
        Authorization: `Bearer ${strangerToken}`,
        'X-BlackStream-Auth': strangerToken,
      },
    });
    const strangerList = (await strangerListRes.json()) as {
      streams: PublicStream[];
    };
    assert.equal(
      strangerList.streams.some(
        (s) => s.roomName === friendsStart.stream.roomName,
      ),
      false,
    );

    // End friends stream cleanly
    await desktopProxy.invokeApiFetch(apiBaseUrl, {
      path: `/api/streams/${encodeURIComponent(friendsStart.stream.roomName)}/end`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Host-Secret': friendsStart.hostSecret,
      },
      body: JSON.stringify({ hostSecret: friendsStart.hostSecret }),
    });

    // ------------------------------------------------------------------------
    // §3: Desktop starts private-by-code stream -> unconfirmed rejected -> confirmed valid on mobile
    // ------------------------------------------------------------------------
    const startPrivateRes = await desktopProxy.invokeApiFetch(apiBaseUrl, {
      path: '/api/guest/streams/start',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${admToken}`,
        'X-BlackStream-Auth': admToken,
      },
      body: JSON.stringify({
        title: 'Live Privada por Código Desktop',
        hostName: 'ADM Owner',
        quality: '1080p',
        fps: 60,
        isPrivate: true,
      }),
    });
    assert.equal(
      startPrivateRes.status,
      201,
      `Desktop private start failed: ${startPrivateRes.bodyText}`,
    );
    const privateStart = JSON.parse(
      startPrivateRes.bodyText,
    ) as StartStreamResponse;
    assert.ok(privateStart.inviteCode, 'Desktop private stream must return inviteCode');

    // Before confirmStreamLive, server rejects code (this is why Desktop now waits for confirm before revealing code!)
    const preConfirmMobileJoin = await fetch(
      `${apiBaseUrl}/api/guest/streams/join-by-invite`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${friendToken}`,
          'X-BlackStream-Auth': friendToken,
        },
        body: JSON.stringify({ inviteCode: privateStart.inviteCode }),
      },
    );
    assert.equal(
      preConfirmMobileJoin.status,
      404,
      'Unconfirmed private room must not be joinable before confirmStreamLive',
    );

    // Desktop confirms the private room live via proxy (with stored bs_guest_stream + bs_auth_bridge)
    const confirmPrivateRes = await desktopProxy.invokeApiFetch(apiBaseUrl, {
      path: `/api/guest/streams/${encodeURIComponent(privateStart.stream.roomName)}/confirm`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Host-Secret': privateStart.hostSecret,
        ...(privateStart.guestSessionToken
          ? { 'X-Guest-Stream-Session': privateStart.guestSessionToken }
          : {}),
      },
      body: JSON.stringify({
        actualWidth: 1920,
        actualHeight: 1080,
        actualFps: 60,
      }),
    });
    assert.equal(
      confirmPrivateRes.status,
      200,
      `Desktop private confirm failed: ${confirmPrivateRes.bodyText}`,
    );

    // Secondary account on mobile enters the code (even lowercase with spaces) and joins cleanly!
    const mobileJoinByCodeRes = await fetch(
      `${apiBaseUrl}/api/guest/streams/join-by-invite`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${friendToken}`,
          'X-BlackStream-Auth': friendToken,
        },
        body: JSON.stringify({
          inviteCode: `  ${privateStart.inviteCode!.toLowerCase()}  `,
        }),
      },
    );
    assert.equal(
      mobileJoinByCodeRes.status,
      200,
      `Mobile join by Desktop code failed: ${await mobileJoinByCodeRes.clone().text()}`,
    );
    const mobileJoined = (await mobileJoinByCodeRes.json()) as JoinStreamResponse;
    assert.equal(mobileJoined.stream.roomName, privateStart.stream.roomName);

    // Invalid code is still rejected cleanly
    const invalidJoinRes = await fetch(
      `${apiBaseUrl}/api/guest/streams/join-by-invite`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteCode: 'XXXX-9999-ZZZZ' }),
      },
    );
    assert.equal(invalidJoinRes.status, 404);

    // Security check: desktopApiProxy MUST reject non-/api paths (no SSRF)
    const ssrfRes = await desktopProxy.invokeApiFetch(apiBaseUrl, {
      path: 'https://evil.example.com/steal',
      method: 'GET',
    });
    assert.equal(ssrfRes.status, 503);
  } finally {
    setSupabaseVerifierOverride(null);
    setStreamFriendshipVerifierOverride(null);
    clearSupabaseVerifierCaches();
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = prevKey;
    await appServer.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Web/Site Isolation Regression Guard
// ============================================================================

test('Web/Site isolation: apiFetch on HTTPS Web origin uses standard fetch(resolveApiUrl) directly and never touches Desktop proxy', async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevFetch = globalThis.fetch;
  let desktopProxyCalled = false;
  let fetchedUrl = '';

  try {
    setApiBaseUrlOverrideForTests(undefined);
    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'https:',
        origin: 'https://blackstream.app',
        host: 'blackstream.app',
      },
      blackStreamDesktop: {
        proxyDesktopApiFetch: async () => {
          desktopProxyCalled = true;
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: [],
            bodyText: '{}',
          };
        },
      },
    };

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetchedUrl = String(input);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    assert.equal(resolveApiUrl('/api/streams'), '/api/streams');
    const res = await apiFetch('/api/streams');
    assert.equal(res.status, 200);
    assert.equal(fetchedUrl, '/api/streams');
    assert.equal(
      desktopProxyCalled,
      false,
      'Web HTTPS origin MUST NEVER route through Electron Desktop IPC proxy',
    );
  } finally {
    globalThis.fetch = prevFetch;
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
    setApiBaseUrlOverrideForTests(undefined);
  }
});
