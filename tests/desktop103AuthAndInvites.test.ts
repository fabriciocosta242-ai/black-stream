import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  hydrateDesktopPublicSupabaseConfig,
  isSupabaseConfigured,
  readSupabaseEnvConfig,
  setSupabaseClientOverride,
} from '../src/lib/supabaseClient';
import { loginAccount, loginWithGoogle } from '../src/lib/authClient';
import { setApiBaseUrlOverrideForTests } from '../src/lib/apiBase';
import {
  joinGuestStreamByInvite,
  joinStreamByCode,
  normalizeStreamAccessCodeInput,
} from '../src/lib/streamDirectory';
import { resolvePublicBuildEnv } from '../scripts/publicBuildEnv';

process.env.BLACK_STREAM_SKIP_LISTEN = '1';
const { createAppServer } = await import('../server.ts');

const require = createRequire(import.meta.url);
const desktopPublicConfig = require('../electron/desktopPublicConfig.cjs') as {
  DESKTOP_PUBLIC_CONFIG_FILENAME: string;
  createDesktopPublicConfigController: (options?: {
    apiBaseUrl?: string | null;
    env?: Record<string, string | undefined>;
    cacheFilePath?: string | null;
    allowDefaultProductionFallback?: boolean;
    fetchImpl?: typeof fetch;
    onDiagnostic?: (cat: string, ev: string, details: Record<string, unknown>) => void;
  }) => {
    ensureLoaded: (opts?: { forceRefresh?: boolean; timeoutMs?: number }) => Promise<{
      apiBaseUrl: string | null;
      supabaseUrl: string;
      supabasePublishableKey: string;
      supabaseConfigured: boolean;
      source: string;
    }>;
    getPublicConfig: () => {
      apiBaseUrl: string | null;
      supabaseUrl: string;
      supabasePublishableKey: string;
      supabaseConfigured: boolean;
      source: string;
    };
    loadFromCache: () => { supabaseUrl: string; supabasePublishableKey: string } | null;
    setCacheFilePath: (p: string) => void;
  };
  extractPublicConfigFromHtml: (
    html: string,
  ) => { supabaseUrl: string; supabasePublishableKey: string } | null;
  injectDesktopPublicConfigIntoHtml: (
    html: string,
    cfg: {
      apiBaseUrl?: string | null;
      supabaseUrl?: string;
      supabasePublishableKey?: string;
    },
  ) => string;
  isDisallowedSecretSupabaseKey: (raw: string) => boolean;
  validatePublicSupabaseKey: (raw: string) => string | null;
  validatePublicSupabaseUrl: (raw: string) => string | null;
};

const { createDesktopApiProxy } = require('../electron/desktopApiProxy.cjs') as {
  createDesktopApiProxy: (options?: { fetchImpl?: typeof fetch }) => {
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

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString(
    'base64url',
  );
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.signature_placeholder_123456`;
}

describe('BLACK STREAM Desktop 1.0.3 — Autenticação ADM, Google OAuth e Convites por Código', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of [
      'VITE_SUPABASE_URL',
      'VITE_SUPABASE_PUBLISHABLE_KEY',
      'VITE_SUPABASE_ANON_KEY',
      'SUPABASE_URL',
      'SUPABASE_PUBLISHABLE_KEY',
      'SUPABASE_ANON_KEY',
    ]) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    setSupabaseClientOverride(null);
    setApiBaseUrlOverrideForTests(undefined);
  });

  afterEach(() => {
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
    setSupabaseClientOverride(null);
    setApiBaseUrlOverrideForTests(undefined);
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('valida estritamente URLs/chaves públicas do Supabase e bloqueia qualquer service_role ou segredo no Desktop', () => {
    assert.equal(
      desktopPublicConfig.validatePublicSupabaseUrl('https://demo123.supabase.co/'),
      'https://demo123.supabase.co',
    );
    assert.equal(
      desktopPublicConfig.validatePublicSupabaseUrl('http://demo123.supabase.co'),
      null,
    );
    assert.equal(
      desktopPublicConfig.validatePublicSupabaseUrl('https://supabase.com/dashboard/project/abc'),
      null,
    );
    assert.equal(
      desktopPublicConfig.validatePublicSupabaseUrl('https://demo123.supabase.co/auth/v1'),
      null,
    );
    assert.equal(
      desktopPublicConfig.validatePublicSupabaseUrl('https://evil.example.com'),
      null,
    );

    // Public keys pass
    assert.equal(
      desktopPublicConfig.validatePublicSupabaseKey('sb_publishable_ValidPublicKey123456'),
      'sb_publishable_ValidPublicKey123456',
    );
    const anonJwt = makeFakeJwt({ role: 'anon', ref: 'demo123' });
    assert.equal(desktopPublicConfig.validatePublicSupabaseKey(anonJwt), anonJwt);

    // Secret keys MUST be rejected
    assert.equal(
      desktopPublicConfig.validatePublicSupabaseKey('sb_secret_NEVER_ALLOW_THIS_KEY_12345'),
      null,
    );
    const serviceRoleJwt = makeFakeJwt({ role: 'service_role', ref: 'demo123' });
    assert.equal(desktopPublicConfig.validatePublicSupabaseKey(serviceRoleJwt), null);
    assert.equal(desktopPublicConfig.isDisallowedSecretSupabaseKey(serviceRoleJwt), true);
  });

  it('bootstraps public Supabase config do backend oficial, salva cache local, injeta no index.html e nunca vaza chaves nos logs', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-desktop-pubcfg-'));
    const cacheFilePath = path.join(tmpDir, desktopPublicConfig.DESKTOP_PUBLIC_CONFIG_FILENAME);
    const diagnostics: Array<{ cat: string; ev: string; details: Record<string, unknown> }> = [];
    const demoKey = 'sb_publishable_DesktopBootstrapTestKey998877';

    try {
      const fakeHtml = `<!doctype html><html><head><script>window.__BLACK_STREAM_PUBLIC_CONFIG__={"supabaseUrl":"https://demo999.supabase.co","supabasePublishableKey":"${demoKey}"};</script></head><body></body></html>`;

      const controller = desktopPublicConfig.createDesktopPublicConfigController({
        apiBaseUrl: 'https://black-stream.ai.studio',
        env: {},
        cacheFilePath,
        fetchImpl: (async (url: string | URL) => {
          assert.equal(String(url), 'https://black-stream.ai.studio/');
          return new Response(fakeHtml, {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          });
        }) as typeof fetch,
        onDiagnostic: (cat, ev, details) => {
          diagnostics.push({ cat, ev, details });
        },
      });

      const resolved = await controller.ensureLoaded({ timeoutMs: 3000 });
      assert.equal(resolved.supabaseConfigured, true);
      assert.equal(resolved.source, 'remote');
      assert.equal(resolved.apiBaseUrl, 'https://black-stream.ai.studio');
      assert.equal(resolved.supabaseUrl, 'https://demo999.supabase.co');
      assert.equal(resolved.supabasePublishableKey, demoKey);

      // Diagnostics MUST never contain the key
      const serializedDiag = JSON.stringify(diagnostics);
      assert.equal(serializedDiag.includes(demoKey), false);

      // HTML injection writes safe window.__BLACK_STREAM_PUBLIC_CONFIG__ into dist/index.html
      const distHtml = '<!doctype html><html><head><title>BLACK STREAM</title></head><body><div id="root"></div></body></html>';
      const injected = desktopPublicConfig.injectDesktopPublicConfigIntoHtml(distHtml, resolved);
      assert.match(injected, /window\.__BLACK_STREAM_PUBLIC_CONFIG__=/);
      assert.equal(injected.includes('https://black-stream.ai.studio'), true);
      assert.equal(injected.includes('https://demo999.supabase.co'), true);
      assert.equal(injected.includes(demoKey), true);

      const extractedBack = desktopPublicConfig.extractPublicConfigFromHtml(injected);
      assert.deepEqual(extractedBack, {
        supabaseUrl: 'https://demo999.supabase.co',
        supabasePublishableKey: demoKey,
      });

      // Second cold boot offline must load instantaneously from userData cache
      const offlineController = desktopPublicConfig.createDesktopPublicConfigController({
        apiBaseUrl: 'https://black-stream.ai.studio',
        env: {},
        cacheFilePath,
        fetchImpl: (async () => {
          throw new Error('offline');
        }) as unknown as typeof fetch,
      });
      offlineController.loadFromCache();
      const fromCache = await offlineController.ensureLoaded({ timeoutMs: 1000 });
      assert.equal(fromCache.supabaseConfigured, true);
      assert.equal(fromCache.source, 'cache');
      assert.equal(fromCache.supabaseUrl, 'https://demo999.supabase.co');
      assert.equal(fromCache.supabasePublishableKey, demoKey);

      // Deprecated Render host must be rejected by controller
      const renderController = desktopPublicConfig.createDesktopPublicConfigController({
        apiBaseUrl: 'https://black-stream.onrender.com',
        env: {},
        fetchImpl: (async () => {
          throw new Error('should-not-be-called');
        }) as unknown as typeof fetch,
      });
      const renderRes = await renderController.ensureLoaded({ timeoutMs: 1000 });
      assert.equal(renderRes.supabaseConfigured, false);
      assert.equal(renderRes.apiBaseUrl, null);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('hidrata Supabase no Desktop instalado (preload/IPC) habilitando login ADM e Google sem afetar a Web', async () => {
    const demoKey = 'sb_publishable_ElectronHydrationKey123456';

    // 1. Web client (no window.blackStreamDesktop): hydrateDesktopPublicSupabaseConfig is a strict no-op
    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'https:',
        host: 'black-stream.ai.studio',
        origin: 'https://black-stream.ai.studio',
      },
    };
    assert.equal(isSupabaseConfigured(), false);
    assert.equal(await hydrateDesktopPublicSupabaseConfig(), false);
    assert.equal(isSupabaseConfigured(), false);

    // 2. Packaged Electron Desktop with synchronous preload publicConfig fallback
    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'blackstream:',
        host: 'app',
        origin: 'blackstream://app',
      },
      blackStreamDesktop: {
        isElectronDesktop: true,
        apiBaseUrl: 'https://black-stream.ai.studio',
        publicConfig: {
          apiBaseUrl: 'https://black-stream.ai.studio',
          supabaseUrl: 'https://demo103.supabase.co',
          supabasePublishableKey: demoKey,
        },
      },
    };
    assert.equal(isSupabaseConfigured(), true);
    assert.deepEqual(readSupabaseEnvConfig(), {
      url: 'https://demo103.supabase.co',
      publishableKey: demoKey,
    });

    // 3. Packaged Electron Desktop booted briefly offline (no publicConfig yet) -> recovers via IPC refresh
    let refreshCalls = 0;
    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'blackstream:',
        host: 'app',
        origin: 'blackstream://app',
      },
      blackStreamDesktop: {
        isElectronDesktop: true,
        apiBaseUrl: 'https://black-stream.ai.studio',
        publicConfig: null,
        refreshDesktopPublicConfig: async () => {
          refreshCalls += 1;
          return {
            apiBaseUrl: 'https://black-stream.ai.studio',
            supabaseUrl: 'https://demo103.supabase.co',
            supabasePublishableKey: demoKey,
            supabaseConfigured: true,
          };
        },
      },
    };
    assert.equal(isSupabaseConfigured(), false);
    const hydrated = await hydrateDesktopPublicSupabaseConfig();
    assert.equal(hydrated, true);
    assert.equal(refreshCalls, 1);
    assert.equal(isSupabaseConfigured(), true);
  });

  it('executa login ADM (e-mail/senha) e login Google via Supabase Auth após hidratação Desktop, sem cair no /api/auth/login legado', async () => {
    const demoKey = 'sb_publishable_AdmAndGoogleTestKey123456';
    let legacyLoginCalled = false;
    let sessionSyncCalled = false;
    let oauthStarted = false;
    let supabasePasswordLoginCalls = 0;

    const admId = '00000000-0000-4000-8000-000000000001';
    const fakeProfileRow = {
      id: admId,
      name: 'ADM Principal',
      username: 'adm_black',
      email: 'adm@blackstream.app',
      bio: '',
      avatar_url: null,
      banner_url: 'preset:gamer-red-black',
      role: 'admin',
      presence_status: 'online',
      last_seen_at: new Date().toISOString(),
      notification_settings: null,
      privacy: null,
      legacy_user_id: null,
      created_at: new Date().toISOString(),
    };
    const fakeCustomRow = {
      user_id: admId,
      preferences: {},
      profile_customization: {},
      chat_customization: {},
      player_settings: {},
    };

    const fakeSupabaseClient = {
      auth: {
        getSession: async () => ({
          data: {
            session: {
              access_token: makeFakeJwt({ sub: admId, exp: Math.floor(Date.now() / 1000) + 3600 }),
              refresh_token: 'refresh_tok_123',
              user: { id: admId, email: fakeProfileRow.email, user_metadata: {} },
            },
          },
          error: null,
        }),
        signOut: async () => ({ error: null }),
        signInWithPassword: async ({ email }: { email: string; password: string }) => {
          supabasePasswordLoginCalls += 1;
          assert.equal(email, 'adm@blackstream.app');
          return {
            data: {
              user: { id: admId, email, user_metadata: {} },
              session: {
                access_token: makeFakeJwt({ sub: admId, exp: Math.floor(Date.now() / 1000) + 3600 }),
                refresh_token: 'refresh_tok_123',
                user: { id: admId, email, user_metadata: {} },
              },
            },
            error: null,
          };
        },
        signInWithOAuth: async () => {
          oauthStarted = true;
          return {
            data: { url: 'https://demo103.supabase.co/auth/v1/authorize?provider=google' },
            error: null,
          };
        },
      },
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: table === 'profiles' ? fakeProfileRow : fakeCustomRow,
              error: null,
            }),
            single: async () => ({
              data: table === 'profiles' ? fakeProfileRow : fakeCustomRow,
              error: null,
            }),
          }),
        }),
        update: () => ({
          eq: async () => ({ error: null }),
        }),
        upsert: () => ({
          select: () => ({
            single: async () => ({
              data: table === 'profiles' ? fakeProfileRow : fakeCustomRow,
              error: null,
            }),
          }),
        }),
      }),
    };

    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'blackstream:',
        host: 'app',
        origin: 'blackstream://app',
        href: 'blackstream://app/',
      },
      localStorage: {
        length: 0,
        key: () => null,
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
      sessionStorage: {
        length: 0,
        key: () => null,
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      blackStreamDesktop: {
        isElectronDesktop: true,
        isDesktopOAuthSupported: true,
        apiBaseUrl: 'https://black-stream.ai.studio',
        publicConfig: null,
        refreshDesktopPublicConfig: async () => ({
          apiBaseUrl: 'https://black-stream.ai.studio',
          supabaseUrl: 'https://demo103.supabase.co',
          supabasePublishableKey: demoKey,
          supabaseConfigured: true,
        }),
        clearDesktopApiCookies: async () => ({ ok: true }),
        proxyDesktopApiFetch: async (payload: { path: string }) => {
          if (payload.path === '/api/auth/login') {
            legacyLoginCalled = true;
          }
          if (payload.path === '/api/auth/session-sync') {
            sessionSyncCalled = true;
          }
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: [['content-type', 'application/json']],
            bodyText: JSON.stringify({ ok: true }),
          };
        },
        startDesktopOAuthSession: async () => ({
          ok: true,
          redirectTo: 'http://127.0.0.1:43821/auth/callback',
          port: 43821,
          mode: 'loopback',
        }),
        cancelDesktopOAuthSession: async () => ({ ok: true }),
        openExternalOAuthUrl: async () => ({ ok: false, error: 'browser-launch-cancelled-in-test' }),
        onDesktopOAuthCallback: () => () => {},
      },
    };

    setSupabaseClientOverride(fakeSupabaseClient as never);

    // 1. ADM email/password login hydrates Supabase config first, executes Supabase Auth,
    //    preserves role === 'admin', syncs session cookie, and NEVER touches legacy /api/auth/login.
    assert.equal(isSupabaseConfigured(), false);
    const admUser = await loginAccount({
      email: 'adm@blackstream.app',
      password: 'ValidTestPassword!123',
      keepSignedIn: true,
    });
    assert.equal(isSupabaseConfigured(), true);
    assert.equal(supabasePasswordLoginCalls, 1);
    assert.equal(legacyLoginCalled, false);
    assert.equal(sessionSyncCalled, true);
    assert.equal(admUser.role, 'admin');
    assert.equal(admUser.email, 'adm@blackstream.app');

    // 2. Google OAuth starts Supabase PKCE flow cleanly instead of throwing
    //    "O login com Google requer a integração Supabase configurada."
    await assert.rejects(
      () => loginWithGoogle({ keepSignedIn: true }),
      (err: unknown) =>
        err instanceof Error &&
        err.message === 'browser-launch-cancelled-in-test',
    );
    assert.equal(oauthStarted, true);
  });

  it('normaliza códigos e links de convite no Desktop (incluindo ?INVITE= em maiúsculas e blackstream://app/?invite=)', () => {
    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'blackstream:',
        host: 'app',
        origin: 'blackstream://app',
      },
      blackStreamDesktop: {
        isElectronDesktop: true,
      },
    };

    assert.equal(
      normalizeStreamAccessCodeInput('abcd-efgh-ijkl'),
      'ABCD-EFGH-IJKL',
    );
    assert.equal(
      normalizeStreamAccessCodeInput(
        'HTTPS://BLACK-STREAM.AI.STUDIO/?INVITE=ABCD-EFGH-IJKL',
      ),
      'ABCD-EFGH-IJKL',
    );
    assert.equal(
      normalizeStreamAccessCodeInput(
        'https://black-stream.ai.studio/?invite=abcd-efgh-ijkl',
      ),
      'ABCD-EFGH-IJKL',
    );
    assert.equal(
      normalizeStreamAccessCodeInput(
        'blackstream://app/?invite=ABCD-EFGH-IJKL',
      ),
      'ABCD-EFGH-IJKL',
    );
    assert.equal(
      normalizeStreamAccessCodeInput(
        'BLACKSTREAM://APP/?CODE=XYZ98765',
      ),
      'XYZ98765',
    );
  });

  it('reconhece lives abertas por código no Desktop via desktopApiProxy (guest-private código + URL e friends-private autenticado) preservando bloqueio de códigos inválidos', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-desktop-invite-e2e-'));
    const srv = await createAppServer({ port: 0, skipVite: true, dataDir: tmpDir });
    const addr = srv.httpServer.address();
    assert.ok(addr && typeof addr === 'object');
    const apiBase = `http://127.0.0.1:${addr.port}`;

    try {
      const hostProxy = createDesktopApiProxy();
      const viewerProxy = createDesktopApiProxy();

      // 1. Start and confirm a guest-private live
      const startRes = await hostProxy.invokeApiFetch(apiBase, {
        path: '/api/guest/streams/start',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Live Privada Desktop 1.0.3',
          quality: '720p',
          fps: 30,
          preferredTransport: 'p2p',
        }),
      });
      assert.equal(startRes.status, 201);
      const started = JSON.parse(startRes.bodyText) as {
        inviteCode: string;
        hostSecret: string;
        guestSessionToken?: string;
        stream: { roomName: string };
      };
      assert.ok(started.inviteCode);

      // Before confirm, invite code MUST NOT be joinable (security rule preserved)
      const preConfirmJoin = await viewerProxy.invokeApiFetch(apiBase, {
        path: '/api/guest/streams/join-by-invite',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteCode: started.inviteCode }),
      });
      assert.equal(preConfirmJoin.status, 404);

      const confirmRes = await hostProxy.invokeApiFetch(apiBase, {
        path: `/api/guest/streams/${encodeURIComponent(started.stream.roomName)}/confirm`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Secret': started.hostSecret,
          ...(started.guestSessionToken
            ? { 'X-Guest-Stream-Session': started.guestSessionToken }
            : {}),
        },
        body: JSON.stringify({
          actualWidth: 1280,
          actualHeight: 720,
          actualFps: 30,
          hasTabAudio: false,
          displaySurface: 'monitor',
        }),
      });
      assert.equal(confirmRes.status, 200);

      // Mount packaged Electron Desktop window bridge pointing to viewerProxy
      (globalThis as { window?: unknown }).window = {
        location: {
          protocol: 'blackstream:',
          host: 'app',
          origin: 'blackstream://app',
        },
        blackStreamDesktop: {
          isElectronDesktop: true,
          apiBaseUrl: apiBase,
          proxyDesktopApiFetch: (payload: {
            path: string;
            method?: string;
            headers?: Record<string, string>;
            body?: string;
          }) => viewerProxy.invokeApiFetch(apiBase, payload),
        },
      };

      // 2. Join by raw code via joinGuestStreamByInvite
      const joinedByCode = await joinGuestStreamByInvite(started.inviteCode);
      assert.equal(joinedByCode.stream.roomName, started.stream.roomName);

      // 3. Join by pasted uppercased invite URL (regression for .toUpperCase() bug)
      const joinedByUrl = await joinGuestStreamByInvite(
        `HTTPS://BLACK-STREAM.AI.STUDIO/?INVITE=${started.inviteCode}`,
      );
      assert.equal(joinedByUrl.stream.roomName, started.stream.roomName);

      // 4. Join by pasted blackstream:// invite URL
      const joinedByProtocolUrl = await joinGuestStreamByInvite(
        `blackstream://app/?invite=${started.inviteCode}`,
      );
      assert.equal(joinedByProtocolUrl.stream.roomName, started.stream.roomName);

      // 5. Invalid invite code is still rejected with 404
      await assert.rejects(
        () => joinGuestStreamByInvite('XXXX-YYYY-ZZZZ'),
        (err: unknown) => err instanceof Error && /inválido|encerrada/i.test(err.message),
      );

      // 6. Unauthenticated joinStreamByCode still enforces 401 auth requirement
      await assert.rejects(
        () => joinStreamByCode('ABCD1234'),
        (err: unknown) => err instanceof Error && /login|conta/i.test(err.message),
      );
    } finally {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('suporta fallback de variáveis públicas SUPABASE_URL/SUPABASE_PUBLISHABLE_KEY no build sem nunca expor segredos e gera link HTTPS no BroadcastView Desktop', () => {
    const tmpEnvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-build-env-103-'));
    try {
      fs.writeFileSync(
        path.join(tmpEnvDir, '.env.production.local'),
        [
          'VITE_BLACK_STREAM_API_URL=https://black-stream.ai.studio',
          'SUPABASE_URL=https://fallback103.supabase.co',
          'SUPABASE_PUBLISHABLE_KEY=sb_publishable_FallbackPublicKey123456',
          'SUPABASE_SERVICE_ROLE_KEY=never_leak_service_role_999',
        ].join('\n'),
        'utf8',
      );
      const env = resolvePublicBuildEnv('production', tmpEnvDir, {});
      assert.equal(env.apiBaseUrl, 'https://black-stream.ai.studio');
      assert.equal(env.supabaseUrl, 'https://fallback103.supabase.co');
      assert.equal(
        env.supabasePublishableKey,
        'sb_publishable_FallbackPublicKey123456',
      );
      assert.equal(
        JSON.stringify(env).includes('never_leak_service_role_999'),
        false,
      );
    } finally {
      fs.rmSync(tmpEnvDir, { recursive: true, force: true });
    }

    // Verify BroadcastView uses official HTTPS origin on Desktop rather than blackstream://app
    const broadcastSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'views', 'BroadcastView.tsx'),
      'utf8',
    );
    assert.match(
      broadcastSrc,
      /const baseOrigin = isElectronDesktopEnvironment\(\)\s*\?\s*readConfiguredApiBaseUrl\(\)\s*\|\|\s*'https:\/\/black-stream\.ai\.studio'\s*:\s*window\.location\.origin;/,
    );

    // Ensure electron/desktopPublicConfig.cjs never embeds server-only secret env names
    const pubCfgSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'electron', 'desktopPublicConfig.cjs'),
      'utf8',
    );
    for (const forbidden of [
      'SUPABASE_SERVICE_ROLE_KEY',
      'LIVEKIT_API_SECRET',
      'GOOGLE_CLIENT_SECRET',
      'PIX_WEBHOOK_SECRET',
    ]) {
      assert.equal(pubCfgSrc.includes(forbidden), false);
    }
  });
});
