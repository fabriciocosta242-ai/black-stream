import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import WebSocket from 'ws';

import {
  isBackendApiAvailable,
  normalizeApiBaseUrl,
  resolveApiUrl,
  resolveApiWsUrl,
  setApiBaseUrlOverrideForTests,
} from '../src/lib/apiBase';
import {
  buildAllowedCorsOrigins,
  DESKTOP_APP_ORIGIN,
  isOriginAllowedForHost,
  normalizeCorsOrigin,
} from '../src/server/corsPolicy';

process.env.BLACK_STREAM_SKIP_LISTEN = '1';
const { createAppServer } = await import('../server.ts');

import { build as viteBuild } from 'vite';
import { resolvePublicBuildEnv } from '../scripts/publicBuildEnv';

const require = createRequire(import.meta.url);
const runtimeConfig = require('../electron/runtimeConfig.cjs') as {
  buildProxyResponseHeaders: (headers: Headers) => Headers;
  isAllowedOAuthExternalUrl: (rawUrl: string) => boolean;
  parseDesktopOAuthCallbackUrl: (
    rawUrl: string,
  ) => { code: string; error: string; errorDescription: string } | null;
  readBundledDesktopApiBaseUrl: (distDir: string) => string | null;
  resolveDesktopRuntimeConfig: (options?: {
    isPackaged?: boolean;
    env?: Record<string, string | undefined>;
    distDir?: string;
    baseDir?: string;
  }) => {
    mode: string;
    appUrl: string;
    origin: string;
    distDir: string;
    useLocalProtocol: boolean;
    apiBaseUrl: string | null;
  };
};

describe('Desktop Backend Connectivity, CORS, SSE/WS Routing & Electron OAuth', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  beforeEach(() => {
    setApiBaseUrlOverrideForTests(undefined);
  });

  afterEach(() => {
    setApiBaseUrlOverrideForTests(undefined);
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('unifica resolução HTTP/SSE/WS no frontend preservando web relativa e habilitando backend hospedado no desktop', () => {
    assert.equal(normalizeApiBaseUrl('https://api.blackstream.app///'), 'https://api.blackstream.app');
    assert.equal(normalizeApiBaseUrl('javascript:alert(1)'), null);
    assert.equal(normalizeApiBaseUrl('file:///etc/passwd'), null);

    // Web same-origin keeps relative /api/* and ws(s)://<host>/api/ws
    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'https:',
        host: 'web.blackstream.app',
        origin: 'https://web.blackstream.app',
      },
    };
    setApiBaseUrlOverrideForTests('https://web.blackstream.app');
    assert.equal(resolveApiUrl('/api/streams'), '/api/streams');
    assert.equal(
      resolveApiWsUrl('/api/ws?p2pToken=abc'),
      'wss://web.blackstream.app/api/ws?p2pToken=abc',
    );
    assert.equal(isBackendApiAvailable(), true);

    // Packaged Electron desktop (blackstream://app) WITHOUT backend URL:
    // does not open invalid ws://app/api/ws loop
    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'blackstream:',
        host: 'app',
        origin: 'blackstream://app',
      },
    };
    setApiBaseUrlOverrideForTests(null);
    assert.equal(isBackendApiAvailable(), false);
    assert.equal(resolveApiWsUrl('/api/ws'), null);
    assert.equal(resolveApiUrl('/api/config/status'), '/api/config/status');

    // Packaged Electron desktop WITH configured HTTPS backend URL
    setApiBaseUrlOverrideForTests('https://api.blackstream.app/');
    assert.equal(isBackendApiAvailable(), true);
    assert.equal(
      resolveApiUrl('/api/streams/events'),
      'https://api.blackstream.app/api/streams/events',
    );
    assert.equal(
      resolveApiWsUrl('/api/ws?p2pToken=xyz'),
      'wss://api.blackstream.app/api/ws?p2pToken=xyz',
    );

    // Non-/api paths remain untouched
    assert.equal(resolveApiUrl('/assets/logo.png'), '/assets/logo.png');

    // Electron preload runtime override (window.blackStreamDesktop.apiBaseUrl) works synchronously
    setApiBaseUrlOverrideForTests(undefined);
    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'blackstream:',
        host: 'app',
        origin: 'blackstream://app',
      },
      blackStreamDesktop: {
        apiBaseUrl: 'https://runtime-api.blackstream.app',
      },
    };
    assert.equal(
      resolveApiUrl('/api/streams'),
      'https://runtime-api.blackstream.app/api/streams',
    );
    assert.equal(
      resolveApiWsUrl('/api/ws'),
      'wss://runtime-api.blackstream.app/api/ws',
    );
  });

  it('valida política estrita de CORS no servidor (sem wildcard *)', () => {
    assert.equal(normalizeCorsOrigin('*'), null);
    assert.equal(normalizeCorsOrigin('null'), null);
    assert.equal(normalizeCorsOrigin('blackstream://app'), DESKTOP_APP_ORIGIN);
    assert.equal(normalizeCorsOrigin('blackstream://other'), null);

    const allowed = buildAllowedCorsOrigins({
      NODE_ENV: 'production',
      APP_URL: 'https://web.blackstream.app/path',
      CORS_ALLOWED_ORIGINS: 'https://cdn.blackstream.app, *, javascript:alert(1)',
    });
    assert.equal(allowed.has(DESKTOP_APP_ORIGIN), true);
    assert.equal(allowed.has('https://web.blackstream.app'), true);
    assert.equal(allowed.has('https://cdn.blackstream.app'), true);
    assert.equal(allowed.has('*'), false);

    assert.equal(
      isOriginAllowedForHost('blackstream://app', 'api.blackstream.app', allowed).allowed,
      true,
    );
    assert.equal(
      isOriginAllowedForHost('https://api.blackstream.app', 'api.blackstream.app', allowed)
        .allowed,
      true,
    );
    assert.equal(
      isOriginAllowedForHost('https://evil.example.com', 'api.blackstream.app', allowed)
        .allowed,
      false,
    );
  });

  it('server.ts aceita CORS e WebSocket de blackstream://app e bloqueia origens não autorizadas', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-cors-test-'));
    const srv = await createAppServer({ port: 0, skipVite: true, dataDir: tmpDir });
    const addr = srv.httpServer.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. Preflight from Electron desktop app succeeds with exact origin + credentials
      const okPreflight = await fetch(`${baseUrl}/api/streams/start`, {
        method: 'OPTIONS',
        headers: { Origin: 'blackstream://app' },
      });
      assert.equal(okPreflight.status, 204);
      assert.equal(
        okPreflight.headers.get('access-control-allow-origin'),
        'blackstream://app',
      );
      assert.equal(
        okPreflight.headers.get('access-control-allow-credentials'),
        'true',
      );
      assert.match(String(okPreflight.headers.get('vary')), /Origin/i);

      // 2. GET /api/config/status from Electron desktop app includes exact CORS origin
      const okGet = await fetch(`${baseUrl}/api/config/status`, {
        headers: { Origin: 'blackstream://app' },
      });
      assert.equal(okGet.status, 200);
      assert.equal(
        okGet.headers.get('access-control-allow-origin'),
        'blackstream://app',
      );

      // 3. Preflight from untrusted external site is blocked with 403
      const blockedPreflight = await fetch(`${baseUrl}/api/streams/start`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example.com' },
      });
      assert.equal(blockedPreflight.status, 403);
      assert.equal(blockedPreflight.headers.get('access-control-allow-origin'), null);

      // 4. GET from untrusted site never reflects Access-Control-Allow-Origin
      const untrustedGet = await fetch(`${baseUrl}/api/config/status`, {
        headers: { Origin: 'https://evil.example.com' },
      });
      assert.equal(untrustedGet.headers.get('access-control-allow-origin'), null);

      // 5. WebSocket /api/ws rejects unauthorized cross-origin upgrade with 403
      const wsRejectedStatus = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/api/ws`, {
          headers: { Origin: 'https://evil.example.com' },
        });
        ws.on('unexpected-response', (_req, res) => {
          resolve(res.statusCode || 0);
        });
        ws.on('open', () => {
          ws.close();
          reject(new Error('Expected unauthorized WebSocket origin to be rejected'));
        });
        ws.on('error', () => {
          // expected after unexpected-response
        });
      });
      assert.equal(wsRejectedStatus, 403);

      // 6. WebSocket /api/ws accepts Electron desktop origin blackstream://app
      // (reaches auth check -> 401 when unauthenticated, and opens 101 when authenticated)
      const wsDesktopUnauthStatus = await new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/api/ws`, {
          headers: { Origin: 'blackstream://app' },
        });
        ws.on('unexpected-response', (_req, res) => {
          resolve(res.statusCode || 0);
        });
        ws.on('open', () => {
          ws.close();
          reject(new Error('Expected unauthenticated WS to require auth'));
        });
        ws.on('error', () => {
          // expected after 401
        });
      });
      assert.equal(wsDesktopUnauthStatus, 401);

      const wsDesktopAuthOpen = await new Promise<boolean>((resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${addr.port}/api/ws?pixChargeId=charge_test_origin`,
          {
            headers: { Origin: 'blackstream://app' },
          },
        );
        ws.on('open', () => {
          ws.close();
          resolve(true);
        });
        ws.on('unexpected-response', (_req, res) => {
          reject(new Error(`Unexpected WS rejection: ${res.statusCode}`));
        });
        ws.on('error', reject);
      });
      assert.equal(wsDesktopAuthOpen, true);
    } finally {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('valida helpers de streaming SSE proxy e Google OAuth via deep link blackstream:// no Electron', () => {
    // SSE proxy response headers strip hop-by-hop headers while preserving text/event-stream
    const rawHeaders = new Headers({
      'content-type': 'text/event-stream; charset=utf-8',
      'transfer-encoding': 'chunked',
      'content-encoding': 'gzip',
      'content-length': '999',
      connection: 'keep-alive',
      'x-custom-test': 'ok',
    });
    const cleanHeaders = runtimeConfig.buildProxyResponseHeaders(rawHeaders);
    assert.equal(
      cleanHeaders.get('content-type'),
      'text/event-stream; charset=utf-8',
    );
    assert.equal(cleanHeaders.get('x-custom-test'), 'ok');
    assert.equal(cleanHeaders.get('transfer-encoding'), null);
    assert.equal(cleanHeaders.get('content-encoding'), null);
    assert.equal(cleanHeaders.get('content-length'), null);
    assert.equal(cleanHeaders.get('connection'), null);

    // External OAuth URL allowlist
    assert.equal(
      runtimeConfig.isAllowedOAuthExternalUrl(
        'https://abc123.supabase.co/auth/v1/authorize?provider=google',
      ),
      true,
    );
    assert.equal(
      runtimeConfig.isAllowedOAuthExternalUrl(
        'https://accounts.google.com/o/oauth2/v2/auth',
      ),
      true,
    );
    assert.equal(
      runtimeConfig.isAllowedOAuthExternalUrl(
        'http://abc123.supabase.co/auth/v1/authorize',
      ),
      false,
    );
    assert.equal(
      runtimeConfig.isAllowedOAuthExternalUrl('https://evil.example.com/oauth'),
      false,
    );
    assert.equal(
      runtimeConfig.isAllowedOAuthExternalUrl('file:///C:/Windows/calc.exe'),
      false,
    );

    // Deep-link callback parsing
    const okCb = runtimeConfig.parseDesktopOAuthCallbackUrl(
      'blackstream://app/auth/callback?code=pkce_code_123',
    );
    assert.deepEqual(okCb, {
      code: 'pkce_code_123',
      flowId: '',
      error: '',
      errorDescription: '',
    });

    const errCb = runtimeConfig.parseDesktopOAuthCallbackUrl(
      'blackstream://app/auth/callback?error=access_denied&error_description=Cancelled',
    );
    assert.deepEqual(errCb, {
      code: '',
      flowId: '',
      error: 'access_denied',
      errorDescription: 'Cancelled',
    });

    assert.equal(
      runtimeConfig.parseDesktopOAuthCallbackUrl('blackstream://evil/auth/callback?code=1'),
      null,
    );
    assert.equal(
      runtimeConfig.parseDesktopOAuthCallbackUrl('blackstream://app/other?code=1'),
      null,
    );
    assert.equal(
      runtimeConfig.parseDesktopOAuthCallbackUrl('https://app/auth/callback?code=1'),
      null,
    );

    // electron-builder.yml registers blackstream protocol for Windows NSIS
    const builderYml = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'electron-builder.yml'),
      'utf8',
    );
    assert.match(builderYml, /protocols:/);
    assert.match(builderYml, /-\s*blackstream/);
  });

  it('carrega VITE_BLACK_STREAM_API_URL de .env.production.local mesmo com UTF-8 BOM, UTF-16LE ou placeholder vazio no ambiente', () => {
    const tmpEnvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-public-env-'));
    try {
      // 1. UTF-8 BOM (Windows Notepad) + empty .env placeholder + empty process.env placeholder
      fs.writeFileSync(
        path.join(tmpEnvDir, '.env'),
        'VITE_BLACK_STREAM_API_URL=""\nSUPABASE_SERVICE_ROLE_KEY=never_expose_me\n',
      );
      fs.writeFileSync(
        path.join(tmpEnvDir, '.env.production.local'),
        '\uFEFFVITE_BLACK_STREAM_API_URL=https://black-stream.onrender.com/\r\nVITE_SUPABASE_URL=https://demo.supabase.co\r\nSUPABASE_SERVICE_ROLE_KEY=secret_2\r\n',
        'utf8',
      );
      const fromBom = resolvePublicBuildEnv('production', tmpEnvDir, {
        VITE_BLACK_STREAM_API_URL: '',
      });
      assert.equal(fromBom.apiBaseUrl, 'https://black-stream.onrender.com');
      assert.equal(fromBom.supabaseUrl, 'https://demo.supabase.co');
      assert.equal(
        'SUPABASE_SERVICE_ROLE_KEY' in (fromBom as unknown as Record<string, unknown>),
        false,
      );

      // 2. UTF-16LE with BOM (Windows PowerShell Out-File / >)
      const utf16Content = Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from(
          'VITE_BLACK_STREAM_API_URL=https://black-stream.onrender.com\r\n',
          'utf16le',
        ),
      ]);
      fs.writeFileSync(path.join(tmpEnvDir, '.env.production.local'), utf16Content);
      const fromUtf16 = resolvePublicBuildEnv('production', tmpEnvDir, {});
      assert.equal(fromUtf16.apiBaseUrl, 'https://black-stream.onrender.com');
    } finally {
      fs.rmSync(tmpEnvDir, { recursive: true, force: true });
    }
  });

  it('build de produção Vite embute VITE_BLACK_STREAM_API_URL no bundle e em dist/desktop-runtime.json para o Electron empacotado', async () => {
    const tmpEnvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-vite-env-'));
    const tmpOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-vite-out-'));
    const secretSentinel = 'SERVICE_ROLE_SECRET_MUST_NEVER_LEAK_9911';

    try {
      // Simulate Windows .env.production.local saved with UTF-8 BOM + CRLF
      fs.writeFileSync(
        path.join(tmpEnvDir, '.env.production.local'),
        [
          '\uFEFFVITE_BLACK_STREAM_API_URL=https://black-stream.onrender.com',
          'VITE_SUPABASE_URL=https://demo.supabase.co',
          'VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_demo_only',
          `SUPABASE_SERVICE_ROLE_KEY=${secretSentinel}`,
        ].join('\r\n'),
        'utf8',
      );

      await viteBuild({
        configFile: path.resolve(import.meta.dirname, '..', 'vite.config.ts'),
        envDir: tmpEnvDir,
        logLevel: 'silent',
        build: { outDir: tmpOutDir },
      });

      // 1. Verify dist/desktop-runtime.json contains ONLY public apiBaseUrl (zero secrets)
      const manifestPath = path.join(tmpOutDir, 'desktop-runtime.json');
      assert.equal(fs.existsSync(manifestPath), true, 'dist/desktop-runtime.json deve ser gerado');
      const manifestRaw = fs.readFileSync(manifestPath, 'utf8');
      assert.equal(manifestRaw.includes(secretSentinel), false);
      assert.equal(manifestRaw.includes('sb_publishable_demo_only'), false);
      const manifest = JSON.parse(manifestRaw) as { apiBaseUrl?: unknown };
      assert.deepEqual(manifest, { apiBaseUrl: 'https://black-stream.onrender.com' });

      // 2. Verify compiled JS bundle embeds the production backend URL and zero secrets
      const assetsDir = path.join(tmpOutDir, 'assets');
      const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
      let foundBackendUrl = false;
      for (const file of jsFiles) {
        const content = fs.readFileSync(path.join(assetsDir, file), 'utf8');
        assert.equal(
          content.includes(secretSentinel),
          false,
          `Bundle ${file} não pode conter segredos do servidor`,
        );
        if (content.includes('https://black-stream.onrender.com')) {
          foundBackendUrl = true;
        }
      }
      assert.equal(
        foundBackendUrl,
        true,
        'Bundle de produção deve conter VITE_BLACK_STREAM_API_URL embutida',
      );

      // 3. Verify packaged Electron app resolves apiBaseUrl from dist/desktop-runtime.json even with empty process.env
      const packagedCfg = runtimeConfig.resolveDesktopRuntimeConfig({
        isPackaged: true,
        env: {},
        distDir: tmpOutDir,
      });
      assert.equal(packagedCfg.mode, 'local-dist');
      assert.equal(packagedCfg.apiBaseUrl, 'https://black-stream.onrender.com');

      // 4. Verify runtime env override still takes precedence over bundled manifest
      const overrideCfg = runtimeConfig.resolveDesktopRuntimeConfig({
        isPackaged: true,
        env: { BLACK_STREAM_API_URL: 'https://override.blackstream.app/' },
        distDir: tmpOutDir,
      });
      assert.equal(overrideCfg.apiBaseUrl, 'https://override.blackstream.app');

      // 5. Verify dev-server mode does NOT inherit stale dist/desktop-runtime.json
      const devCfg = runtimeConfig.resolveDesktopRuntimeConfig({
        isPackaged: false,
        env: {},
        distDir: tmpOutDir,
      });
      assert.equal(devCfg.mode, 'dev-server');
      assert.equal(devCfg.apiBaseUrl, null);
    } finally {
      fs.rmSync(tmpEnvDir, { recursive: true, force: true });
      fs.rmSync(tmpOutDir, { recursive: true, force: true });
    }
  });
});
