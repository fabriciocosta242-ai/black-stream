import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import type { SupabaseClient } from '@supabase/supabase-js';
import { VideoQuality } from 'livekit-client';
import { setSupabaseVerifierOverride } from '../src/server/supabaseVerifier.ts';
import {
  invalidateFriendshipCacheForUser,
  setStreamFriendshipVerifierOverride,
} from '../src/server/streamAuth.ts';
import type { PublicStream, StartStreamResponse } from '../src/shared/types.ts';
import {
  clearLocalSupabaseAuthTokens,
  isSupabasePkceStorageKey,
  setSupabaseClientOverride,
  setSupabaseSessionPersistence,
} from '../src/lib/supabaseClient.ts';
import {
  supabaseCompleteOAuthCallbackFromUrl,
  supabaseLogoutAccount,
  supabaseSignInWithGoogle,
} from '../src/lib/supabaseData.ts';
import { normalizeStreamAccessCodeInput } from '../src/lib/streamDirectory.ts';
import { normalizeInviteCode } from '../src/server/guestStreamAuth.ts';
import { resolveBroadcastDegradationPreference } from '../src/lib/streamOptimization.ts';
import { evaluateDesktopLiveComparison } from '../src/lib/desktopPerformanceEngine.ts';
import { inferActiveLayerLabel } from '../src/lib/viewerOptimization.ts';

const require = createRequire(import.meta.url);
const runtimeConfig = require('../electron/runtimeConfig.cjs');

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

function installMockBrowser(url = 'https://black-stream.onrender.com/') {
  const localStorage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  let currentHref = url;

  const mockWindow = {
    location: {
      get href() {
        return currentHref;
      },
      set href(v: string) {
        currentHref = v;
      },
      get origin() {
        return new URL(currentHref).origin;
      },
      get protocol() {
        return new URL(currentHref).protocol;
      },
    },
    history: {
      replaceState(_s: unknown, _t: string, nextUrl: string) {
        currentHref = new URL(nextUrl, currentHref).toString();
      },
    },
    localStorage,
    sessionStorage,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    addEventListener: () => {},
    removeEventListener: () => {},
    blackStreamDesktop: undefined as unknown,
  };

  Object.defineProperty(mockWindow, 'top', { value: mockWindow });
  Object.defineProperty(mockWindow, 'self', { value: mockWindow });
  (globalThis as unknown as { window: unknown }).window = mockWindow;
  return { mockWindow, localStorage, sessionStorage };
}

function uninstallMockBrowser() {
  setSupabaseClientOverride(null);
  delete (globalThis as unknown as { window?: unknown }).window;
}

test('Desktop OAuth deep-link parser extracts sb_flow_id and strips Windows shell quotes', () => {
  const parsed = runtimeConfig.parseDesktopOAuthCallbackUrl(
    '"blackstream://app/auth/callback?code=pkce-code-123&sb_flow_id=flow-abc-999"',
  );
  assert.deepEqual(parsed, {
    code: 'pkce-code-123',
    flowId: 'flow-abc-999',
    error: '',
    errorDescription: '',
  });
});

test('PKCE verifier keys stay in localStorage when keepSignedIn is toggled to false while auth token migrates', () => {
  const { localStorage, sessionStorage } = installMockBrowser();
  try {
    localStorage.setItem('sb-proj-auth-token', '{"access_token":"adm-tok"}');
    localStorage.setItem('sb-proj-auth-token-code-verifier', 'verifier-123');
    localStorage.setItem('sb-proj-auth-token-code-verifier-flow42', 'verifier-slot-42');
    localStorage.setItem('sb-proj-auth-token-code-verifier-index', '["flow42"]');

    assert.equal(isSupabasePkceStorageKey('sb-proj-auth-token-code-verifier'), true);
    assert.equal(isSupabasePkceStorageKey('sb-proj-auth-token-code-verifier-flow42'), true);
    assert.equal(isSupabasePkceStorageKey('sb-proj-auth-token'), false);

    setSupabaseSessionPersistence(false);

    // Auth token moved to sessionStorage
    assert.equal(localStorage.getItem('sb-proj-auth-token'), null);
    assert.equal(sessionStorage.getItem('sb-proj-auth-token'), '{"access_token":"adm-tok"}');
    // PKCE verifier keys stayed safely in localStorage
    assert.equal(localStorage.getItem('sb-proj-auth-token-code-verifier'), 'verifier-123');
    assert.equal(
      localStorage.getItem('sb-proj-auth-token-code-verifier-flow42'),
      'verifier-slot-42',
    );

    // Clearing local auth tokens without includePkceVerifiers preserves PKCE keys
    clearLocalSupabaseAuthTokens({ includePkceVerifiers: false });
    assert.equal(sessionStorage.getItem('sb-proj-auth-token'), null);
    assert.equal(localStorage.getItem('sb-proj-auth-token-code-verifier'), 'verifier-123');
  } finally {
    uninstallMockBrowser();
  }
});

test('OAuth callback ALWAYS exchanges fresh code even if prior ADM session was in storage (Desktop & Site account switch fix)', async () => {
  installMockBrowser(
    'https://black-stream.onrender.com/?code=fresh-user-b-code&sb_flow_id=flow-user-b',
  );
  try {
    let activeUserId = 'adm-user-id';
    const exchangedCalls: Array<{ code: string; flowId?: string }> = [];

    const mockSupabase = {
      auth: {
        getSession: async () => ({
          data: {
            session: {
              access_token: `tok-${activeUserId}`,
              refresh_token: 'ref-1',
              expires_at: Math.floor(Date.now() / 1000) + 3600,
              user: {
                id: activeUserId,
                email: `${activeUserId}@example.com`,
                email_confirmed_at: new Date().toISOString(),
                app_metadata: { provider: 'google' },
                user_metadata: { name: activeUserId },
              },
            },
          },
          error: null,
        }),
        exchangeCodeForSession: async (
          code: string,
          options?: { flowId?: string },
        ) => {
          exchangedCalls.push({ code, flowId: options?.flowId });
          activeUserId = 'google-user-b';
          return { data: { session: {}, user: {} }, error: null };
        },
        signOut: async () => ({ error: null }),
      },
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              if (table === 'profiles') {
                return {
                  data: {
                    id: activeUserId,
                    name: 'Conta B',
                    username: 'contab',
                    email: 'contab@example.com',
                    bio: '',
                    avatar_url: null,
                    banner_url: null,
                    role: 'user',
                    presence_status: 'online',
                    privacy: {},
                    notification_settings: {},
                    created_at: new Date().toISOString(),
                    last_seen_at: new Date().toISOString(),
                  },
                  error: null,
                };
              }
              return {
                data: {
                  user_id: activeUserId,
                  schema_version: 2,
                  preferences: { accentColor: '#3B82F6' },
                  profile_customization: {},
                  chat_customization: {},
                  player_settings: {},
                },
                error: null,
              };
            },
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    setSupabaseClientOverride(mockSupabase);

    const res = await supabaseCompleteOAuthCallbackFromUrl();
    assert.equal(res.handled, true);
    assert.equal(res.error, null);
    assert.equal(res.user?.id, 'google-user-b');
    assert.equal(res.user?.role, 'user');
    assert.deepEqual(exchangedCalls, [
      { code: 'fresh-user-b-code', flowId: 'flow-user-b' },
    ]);
  } finally {
    uninstallMockBrowser();
  }
});

test('Desktop Google sign-in clears prior ADM session before generating PKCE and forwards flowId from deep link', async () => {
  const { mockWindow } = installMockBrowser('blackstream://app/');
  try {
    const sequence: string[] = [];
    let callbackListener: ((payload: Record<string, string>) => void) | null = null;
    let activeUserId = 'adm-user-id';

    mockWindow.blackStreamDesktop = {
      openExternalOAuthUrl: async (url: string) => {
        sequence.push(`openExternal:${url.includes('google') ? 'ok' : 'bad'}`);
        setTimeout(() => {
          callbackListener?.({
            code: 'desktop-pkce-code-77',
            flowId: 'desktop-flow-77',
          });
        }, 5);
        return { ok: true };
      },
      onDesktopOAuthCallback: (cb: (payload: Record<string, string>) => void) => {
        callbackListener = cb;
        return () => {
          callbackListener = null;
        };
      },
    };

    const mockSupabase = {
      auth: {
        getSession: async () => ({
          data: {
            session: {
              access_token: `tok-${activeUserId}`,
              refresh_token: 'ref-1',
              expires_at: Math.floor(Date.now() / 1000) + 3600,
              user: {
                id: activeUserId,
                email: `${activeUserId}@example.com`,
                email_confirmed_at: new Date().toISOString(),
                app_metadata: { provider: 'google' },
                user_metadata: { name: activeUserId },
              },
            },
          },
          error: null,
        }),
        signOut: async (opts?: { scope?: string }) => {
          sequence.push(`signOut:${opts?.scope ?? 'default'}`);
          return { error: null };
        },
        signInWithOAuth: async (args: {
          provider: string;
          options?: { queryParams?: { prompt?: string } };
        }) => {
          sequence.push(`signInWithOAuth:${args.options?.queryParams?.prompt ?? ''}`);
          return {
            data: { url: 'https://proj.supabase.co/auth/v1/authorize?provider=google' },
            error: null,
          };
        },
        exchangeCodeForSession: async (
          code: string,
          opts?: { flowId?: string },
        ) => {
          sequence.push(`exchange:${code}:${opts?.flowId ?? ''}`);
          activeUserId = 'desktop-user-b';
          return { data: { session: {}, user: {} }, error: null };
        },
      },
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              if (table === 'profiles') {
                return {
                  data: {
                    id: activeUserId,
                    name: 'Desktop User B',
                    username: 'desktop_b',
                    email: 'desktopb@example.com',
                    bio: '',
                    avatar_url: null,
                    banner_url: null,
                    role: 'user',
                    presence_status: 'online',
                    privacy: {},
                    notification_settings: {},
                    created_at: new Date().toISOString(),
                    last_seen_at: new Date().toISOString(),
                  },
                  error: null,
                };
              }
              return {
                data: {
                  user_id: activeUserId,
                  schema_version: 2,
                  preferences: {},
                  profile_customization: {},
                  chat_customization: {},
                  player_settings: {},
                },
                error: null,
              };
            },
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    setSupabaseClientOverride(mockSupabase);

    const res = await supabaseSignInWithGoogle(true);
    assert.equal(res.mode, 'popup');
    assert.equal(res.user.id, 'desktop-user-b');
    assert.deepEqual(sequence, [
      'signOut:local',
      'signInWithOAuth:select_account',
      'openExternal:ok',
      'exchange:desktop-pkce-code-77:desktop-flow-77',
    ]);
  } finally {
    uninstallMockBrowser();
  }
});

test('supabaseLogoutAccount clears local tokens even if global network signOut fails', async () => {
  const { localStorage, sessionStorage } = installMockBrowser();
  try {
    localStorage.setItem('sb-proj-auth-token', '{"access_token":"adm-token"}');
    sessionStorage.setItem('sb-proj-auth-token', '{"access_token":"adm-token"}');
    const scopes: string[] = [];
    setSupabaseClientOverride({
      auth: {
        signOut: async (opts?: { scope?: string }) => {
          scopes.push(opts?.scope ?? 'default');
          if (opts?.scope === 'global') {
            throw new Error('offline');
          }
          return { error: null };
        },
      },
    } as unknown as SupabaseClient);

    await supabaseLogoutAccount();
    assert.deepEqual(scopes, ['global', 'local']);
    assert.equal(localStorage.getItem('sb-proj-auth-token'), null);
    assert.equal(sessionStorage.getItem('sb-proj-auth-token'), null);
  } finally {
    uninstallMockBrowser();
  }
});

test('Mobile private stream code normalization handles URLs, lowercase, spaces, Unicode dashes, and zero-width chars', () => {
  assert.equal(
    normalizeStreamAccessCodeInput('  abcd – efgh — jklm\u200B  '),
    'ABCD-EFGH-JKLM',
  );
  assert.equal(
    normalizeStreamAccessCodeInput(
      'Assista minha live: https://black-stream.onrender.com/?invite=ab23-cd45-ef67',
    ),
    'AB23-CD45-EF67',
  );
  assert.equal(
    normalizeInviteCode(
      'https://black-stream.onrender.com/?invite=ab23-cd45-ef67\uFEFF',
    ),
    'AB23CD45EF67',
  );
  assert.equal(normalizeInviteCode(' ab23  cd45 — ef67 '), 'AB23CD45EF67');
});

test('Desktop Manual mode preserves manual resolution (maintain-resolution) and telemetry reports honest captured/sent res & packet loss', () => {
  assert.equal(
    resolveBroadcastDegradationPreference('2160p', 60, {
      manualResolutionLock: true,
      networkConstrained: false,
    }),
    'maintain-resolution',
  );
  assert.equal(
    resolveBroadcastDegradationPreference('1080p', 60, {
      manualResolutionLock: false,
      networkConstrained: false,
    }),
    'maintain-framerate',
  );

  const comparison = evaluateDesktopLiveComparison({
    configuredQuality: '2160p',
    configuredFps: 60,
    configuredBitrateBps: 25_000_000,
    configuredCodec: 'h264',
    hardwareMode: 'auto',
    diagnostics: {
      encoderMode: 'hardware',
      codec: 'h264',
      sourceWidth: 1920,
      sourceHeight: 1080,
      captureFps: 60,
      trackSettingsFps: 60,
      trackCapabilitiesMinFps: 1,
      trackCapabilitiesMaxFps: 60,
      trackConstraintsMaxFps: 60,
      mediaSourceFps: 60,
      encodeFps: 48,
      sentFps: 48,
      txWidth: 1600,
      txHeight: 900,
      bitrateBps: 12_000_000,
      framesEncoded: 500,
      framesDropped: 12,
      encodeTimeMs: 8.5,
      encoderImplementation: 'MediaFoundation',
      qualityLimitationReason: 'bandwidth',
      qualityLimitationDurations: null,
      qualityLimitationDurationsDelta: null,
      availableOutgoingBitrate: 14_000_000,
      packetLossRate: 0.032,
      jitterMs: 6,
      rttMs: 42,
      bottleneck: 'network',
      activeLayersCount: 1,
      activeLayerRids: ['f'],
      qpDelta: null,
      framesEncodedDelta: 48,
      powerEfficientEncoder: true,
      senderMaxBitrateBps: 25_000_000,
    },
    sysTelemetry: null,
    connectionStateLabel: 'Conectado',
  });

  assert.equal(comparison.capturedResolution, '1920×1080');
  assert.equal(comparison.achievedResolution, '1600×900');
  assert.equal(comparison.packetLossPercent, 3.2);
  assert.equal(comparison.qualityLimitationReason, 'bandwidth');
  assert.ok(
    comparison.alerts.some((a) => a.id === 'capture-resolution-below-target'),
    'Must warn honestly when capture resolution is below 4K target',
  );
  assert.ok(
    comparison.alerts.some((a) => a.id === 'packet-loss-elevated'),
    'Must warn honestly when packet loss >= 2%',
  );

  // Honest viewer layer labeling: 4K only when >= 2000px
  assert.equal(
    inferActiveLayerLabel(2160, {
      hasSimulcast: true,
      availableQualities: [VideoQuality.HIGH, VideoQuality.MEDIUM],
      layers: [
        { width: 3840, height: 2160, bitrate: 25_000_000, quality: VideoQuality.HIGH },
        { width: 1920, height: 1080, bitrate: 8_000_000, quality: VideoQuality.MEDIUM },
      ],
      codecs: ['h264'],
      sourceWidth: 3840,
      sourceHeight: 2160,
    }),
    '4K (2160p · máxima)',
  );
  assert.equal(
    inferActiveLayerLabel(2160, {
      hasSimulcast: false,
      availableQualities: [VideoQuality.HIGH],
      layers: [{ width: 3840, height: 2160, bitrate: 25_000_000, quality: VideoQuality.HIGH }],
      codecs: ['h264'],
      sourceWidth: 3840,
      sourceHeight: 2160,
    }),
    '4K (2160p · camada única)',
  );
});

test('Desktop scrollbar/resize stabilization CSS is strictly scoped to html[data-bs-platform="desktop"]', () => {
  const css = fs.readFileSync(path.resolve('src/index.css'), 'utf8');
  assert.ok(
    css.includes('html[data-bs-platform="desktop"]'),
    'Desktop scrollbar stabilization must be scoped to data-bs-platform="desktop"',
  );
  assert.ok(
    css.includes('scrollbar-gutter: stable'),
    'Desktop root must stabilize scrollbar gutter to prevent non-maximized flicker',
  );
  assert.ok(
    css.includes('html[data-bs-platform="desktop"][data-bs-resizing="1"]'),
    'Desktop live resize stabilization must be scoped to desktop platform only',
  );
});

test('Regression: ADM broadcast started on Site appears for accepted friend on mobile (including proxy/bridge fallback), stays blocked for non-friends, and default mode resets to friends on login', async () => {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  const prevUrl = process.env.VITE_SUPABASE_URL;
  const prevKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  const prevService = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevFetch = globalThis.fetch;

  const ADM_ID = 'aaaa1111-1111-4111-8111-111111111111';
  const FRIEND_ID = 'bbbb2222-2222-4222-8222-222222222222';
  const STRANGER_ID = 'cccc3333-3333-4333-8333-333333333333';
  const ADM_TOKEN = 'adm-supabase-jwt-token-000000000000000001';
  const FRIEND_TOKEN = 'friend-supabase-jwt-token-000000000000002';
  const STRANGER_TOKEN = 'stranger-supabase-jwt-token-0000000000003';

  process.env.VITE_SUPABASE_URL = 'https://mock-project.supabase.co';
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_key_123456';
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  // Intercept ONLY Supabase PostgREST calls so we test real streamAuth.ts RLS/fallback logic
  // (including when the viewer's own bulk query fails/401s and must fall back to ADM's hostSupabaseToken).
  let simulateViewerBulkLookupFailure = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.startsWith('https://mock-project.supabase.co/rest/v1/friendships')) {
      const headers = new Headers(init?.headers);
      const authHeader = headers.get('authorization') || '';
      const isViewerToken = authHeader === `Bearer ${FRIEND_TOKEN}`;
      const isHostToken = authHeader === `Bearer ${ADM_TOKEN}`;
      const isStrangerToken = authHeader === `Bearer ${STRANGER_TOKEN}`;

      // Bulk friend list query: ?select=user_a,user_b&or=...
      if (urlStr.includes('&or=')) {
        if (isViewerToken && simulateViewerBulkLookupFailure) {
          return new Response(JSON.stringify({ message: 'JWT expired' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (isViewerToken) {
          return new Response(
            JSON.stringify([{ user_a: ADM_ID, user_b: FRIEND_ID }]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (isStrangerToken) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // Pair query: ?select=user_a,user_b&user_a=eq.<low>&user_b=eq.<high>&limit=1
      const parsed = new URL(urlStr);
      const userA = (parsed.searchParams.get('user_a') || '').replace(/^eq\./, '');
      const userB = (parsed.searchParams.get('user_b') || '').replace(/^eq\./, '');
      if (isViewerToken && simulateViewerBulkLookupFailure) {
        return new Response(JSON.stringify({ message: 'JWT expired' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (
        (isHostToken || isViewerToken) &&
        userA === ADM_ID &&
        userB === FRIEND_ID
      ) {
        return new Response(
          JSON.stringify([{ user_a: ADM_ID, user_b: FRIEND_ID }]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return prevFetch(input, init);
  }) as typeof fetch;

  setStreamFriendshipVerifierOverride(null, null);
  setSupabaseVerifierOverride(async (token) => {
    if (token === ADM_TOKEN) {
      return {
        id: ADM_ID,
        email: 'adm@blackstream.test',
        name: 'ADM Principal',
        emailConfirmed: true,
      };
    }
    if (token === FRIEND_TOKEN) {
      return {
        id: FRIEND_ID,
        email: 'amigo@blackstream.test',
        name: 'Conta Secundaria Amiga',
        emailConfirmed: true,
      };
    }
    if (token === STRANGER_TOKEN) {
      return {
        id: STRANGER_ID,
        email: 'estranho@blackstream.test',
        name: 'Nao Amigo',
        emailConfirmed: true,
      };
    }
    return null;
  });

  const { createAppServer } = await import('../server.ts');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-adm-mobile-live-'));
  const srv = await createAppServer({
    port: 0,
    dataDir: tmpDir,
    skipVite: true,
    disableReconcileTimer: true,
  });

  try {
    const addr = srv.httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. ADM starts and confirms a 'friends' broadcast from Site on PC
    const startRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Authorization: `Bearer ${ADM_TOKEN}`,
        'X-BlackStream-Auth': ADM_TOKEN,
      },
      body: JSON.stringify({
        title: 'Live ADM no PC',
        hostName: 'ADM Principal',
        preferredTransport: 'p2p',
        isPrivate: false,
      }),
    });
    assert.equal(startRes.status, 201);
    const started = (await startRes.json()) as StartStreamResponse;
    assert.equal(started.stream.streamMode, 'friends');

    const confirmRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          'X-Host-Secret': started.hostSecret,
          Authorization: `Bearer ${ADM_TOKEN}`,
          'X-BlackStream-Auth': ADM_TOKEN,
        },
        body: JSON.stringify({ actualWidth: 1920, actualHeight: 1080, actualFps: 60 }),
      },
    );
    assert.equal(confirmRes.status, 200);

    // 2. Unauthenticated request returns authenticated:false so mobile client knows to sync & retry
    const unauthRes = await fetch(`${baseUrl}/api/streams`);
    assert.equal(unauthRes.status, 200);
    const unauthData = (await unauthRes.json()) as {
      streams: PublicStream[];
      authenticated: boolean;
    };
    assert.equal(unauthData.authenticated, false);
    assert.equal(unauthData.streams.length, 0);

    // 3. Accepted friend logs in on mobile and lists streams normally -> MUST see ADM's live
    const friendRes = await fetch(`${baseUrl}/api/streams`, {
      headers: {
        Authorization: `Bearer ${FRIEND_TOKEN}`,
        'X-BlackStream-Auth': FRIEND_TOKEN,
      },
    });
    assert.equal(friendRes.status, 200);
    const friendData = (await friendRes.json()) as {
      streams: PublicStream[];
      authenticated: boolean;
    };
    assert.equal(friendData.authenticated, true);
    assert.equal(friendData.streams.length, 1);
    assert.equal(friendData.streams[0].roomName, started.stream.roomName);

    // 4. Even when mobile proxy strips auth headers and viewer's bulk PostgREST lookup fails,
    // bs_auth_bridge + hostSupabaseToken fallback MUST still list ADM's live for the accepted friend!
    const syncRes = await fetch(`${baseUrl}/api/auth/session-sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ accessToken: FRIEND_TOKEN }),
    });
    assert.equal(syncRes.status, 200);
    const setCookieHeader = syncRes.headers.get('set-cookie') || '';
    const bridgeCookie = setCookieHeader.split(';')[0]?.trim() || '';
    assert.ok(bridgeCookie.startsWith('bs_auth_bridge='));

    invalidateFriendshipCacheForUser(FRIEND_ID);
    simulateViewerBulkLookupFailure = true;

    const mobileProxyRes = await fetch(`${baseUrl}/api/streams`, {
      headers: { Cookie: bridgeCookie },
    });
    assert.equal(mobileProxyRes.status, 200);
    const mobileProxyData = (await mobileProxyRes.json()) as {
      streams: PublicStream[];
      authenticated: boolean;
    };
    assert.equal(mobileProxyData.authenticated, true);
    assert.equal(mobileProxyData.streams.length, 1);
    assert.equal(mobileProxyData.streams[0].roomName, started.stream.roomName);

    // 5. Non-friend (stranger) MUST STILL see 0 streams and be rejected with 403 on join
    const strangerListRes = await fetch(`${baseUrl}/api/streams`, {
      headers: {
        Authorization: `Bearer ${STRANGER_TOKEN}`,
        'X-BlackStream-Auth': STRANGER_TOKEN,
      },
    });
    assert.equal(strangerListRes.status, 200);
    const strangerListData = (await strangerListRes.json()) as {
      streams: PublicStream[];
      authenticated: boolean;
    };
    assert.equal(strangerListData.authenticated, true);
    assert.equal(strangerListData.streams.length, 0);

    const strangerJoinRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(started.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Authorization: `Bearer ${STRANGER_TOKEN}`,
          'X-BlackStream-Auth': STRANGER_TOKEN,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(strangerJoinRes.status, 403);

    // 6. Structural guard: App.tsx resets default broadcast mode to 'friends' upon login/switch
    const appSource = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
    assert.ok(
      appSource.includes("desktopOverlayModeTouchedRef.current = false;") &&
        appSource.includes("setDesktopOverlayMode('friends');"),
      'App.tsx must reset broadcast mode to friends upon authenticated login so ADM broadcasts never stick in guest-private',
    );
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    setSupabaseVerifierOverride(null);
    setStreamFriendshipVerifierOverride(null, null);
    invalidateFriendshipCacheForUser(ADM_ID);
    invalidateFriendshipCacheForUser(FRIEND_ID);
    invalidateFriendshipCacheForUser(STRANGER_ID);
    globalThis.fetch = prevFetch;
    if (prevUrl === undefined) delete process.env.VITE_SUPABASE_URL;
    else process.env.VITE_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
    else process.env.VITE_SUPABASE_PUBLISHABLE_KEY = prevKey;
    if (prevService === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevService;
  }
});
