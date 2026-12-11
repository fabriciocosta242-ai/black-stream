import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  apiFetch,
  isBackendApiAvailable,
  readConfiguredApiBaseUrl,
  resolveApiUrl,
  resolveApiWsUrl,
  setApiBaseUrlOverrideForTests,
} from '../src/lib/apiBase.ts';
import {
  OFFICIAL_PRODUCTION_API_URL,
  isDeprecatedPublicApiUrl,
  normalizePublicHttpBaseUrl,
  resolvePublicBuildEnv,
} from '../scripts/publicBuildEnv.ts';

const require = createRequire(import.meta.url);
const runtimeConfig = require('../electron/runtimeConfig.cjs');
const desktopApiProxy = require('../electron/desktopApiProxy.cjs');
const buildGuard = require('../scripts/verifyDesktopBuildConfig.cjs');

const OFFICIAL_BACKEND = 'https://black-stream.ai.studio';
const LEGACY_RENDER = 'https://black-stream.onrender.com';

const originalWindow = (globalThis as Record<string, unknown>).window;
const originalFetch = globalThis.fetch;
const originalViteApiEnv = process.env.VITE_BLACK_STREAM_API_URL;

function setMockWindow(win: Record<string, unknown> | undefined) {
  if (win === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = win;
  }
}

afterEach(() => {
  setApiBaseUrlOverrideForTests(undefined);
  setMockWindow(originalWindow as Record<string, unknown> | undefined);
  globalThis.fetch = originalFetch;
  if (originalViteApiEnv === undefined) {
    delete process.env.VITE_BLACK_STREAM_API_URL;
  } else {
    process.env.VITE_BLACK_STREAM_API_URL = originalViteApiEnv;
  }
});

describe('Etapa 2 — BLACK STREAM Desktop Windows -> Cloud Run (black-stream.ai.studio)', () => {
  // 1. Desktop blackstream://app resolve backend oficial
  it('1. resolves official Cloud Run backend on packaged blackstream://app even when manifest is empty or stale Render', () => {
    const emptyDist = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-stage2-empty-'));
    const staleRenderDist = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-stage2-render-'));
    try {
      fs.writeFileSync(
        path.join(staleRenderDist, 'desktop-runtime.json'),
        JSON.stringify({ apiBaseUrl: LEGACY_RENDER }),
      );

      const fromEmpty = runtimeConfig.resolveDesktopRuntimeConfig({
        isPackaged: true,
        env: {},
        distDir: emptyDist,
      });
      assert.equal(fromEmpty.mode, 'local-dist');
      assert.equal(fromEmpty.origin, 'blackstream://app');
      assert.equal(fromEmpty.useLocalProtocol, true);
      assert.equal(fromEmpty.apiBaseUrl, OFFICIAL_BACKEND);

      const fromStaleRender = runtimeConfig.resolveDesktopRuntimeConfig({
        isPackaged: true,
        env: { VITE_BLACK_STREAM_API_URL: LEGACY_RENDER },
        distDir: staleRenderDist,
      });
      assert.equal(fromStaleRender.apiBaseUrl, OFFICIAL_BACKEND);

      // Renderer on blackstream://app resolves official URL from preload bridge
      setMockWindow({
        location: {
          protocol: 'blackstream:',
          origin: 'blackstream://app',
          host: 'app',
        },
        blackStreamDesktop: {
          apiBaseUrl: OFFICIAL_BACKEND,
        },
      });
      assert.equal(readConfiguredApiBaseUrl(), OFFICIAL_BACKEND);
      assert.equal(isBackendApiAvailable(), true);
      assert.equal(resolveApiUrl('/api/streams'), `${OFFICIAL_BACKEND}/api/streams`);
      assert.equal(resolveApiUrl('/api?probe=1'), `${OFFICIAL_BACKEND}/api?probe=1`);
    } finally {
      fs.rmSync(emptyDist, { recursive: true, force: true });
      fs.rmSync(staleRenderDist, { recursive: true, force: true });
    }
  });

  // 2 & 3. Proxy IPC envia requisições ao Cloud Run mantendo Origin: blackstream://app
  it('2 & 3. routes IPC proxy requests to Cloud Run while preserving Origin: blackstream://app and X-Requested-With', async () => {
    const captured: Array<{ url: string; method: string; headers: Headers; redirect?: string }> = [];
    const proxy = desktopApiProxy.createDesktopApiProxy({
      fetchImpl: async (url: string, init: RequestInit) => {
        captured.push({
          url,
          method: String(init.method || 'GET'),
          headers: new Headers(init.headers),
          redirect: init.redirect,
        });
        return new Response(JSON.stringify({ streams: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });

    const result = await proxy.invokeApiFetch(OFFICIAL_BACKEND, {
      path: '/api/streams?scope=friends',
      method: 'GET',
      headers: {
        origin: 'https://evil.example', // must be overwritten by proxy
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, `${OFFICIAL_BACKEND}/api/streams?scope=friends`);
    assert.equal(captured[0].headers.get('origin'), 'blackstream://app');
    assert.equal(captured[0].headers.get('x-requested-with'), 'BlackStream');
    assert.equal(captured[0].redirect, 'manual');

    // Also verify apiFetch routes both relative /api/* and absolute configured-origin URLs through IPC proxy
    const ipcCalls: Array<{ path: string; method: string }> = [];
    setMockWindow({
      location: {
        protocol: 'blackstream:',
        origin: 'blackstream://app',
        host: 'app',
      },
      blackStreamDesktop: {
        apiBaseUrl: OFFICIAL_BACKEND,
        proxyDesktopApiFetch: async (req: { path: string; method: string }) => {
          ipcCalls.push({ path: req.path, method: req.method });
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: [['content-type', 'application/json']],
            bodyText: JSON.stringify({ ok: true }),
          };
        },
      },
    });

    const r1 = await apiFetch('/api/config/status');
    const r2 = await apiFetch(`${OFFICIAL_BACKEND}/api/streams?live=1`);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.deepEqual(ipcCalls, [
      { path: '/api/config/status', method: 'GET' },
      { path: '/api/streams?live=1', method: 'GET' },
    ]);
  });

  // 4, 5 & 8. Cookie jar (bs_auth_bridge + GAESA + bs_guest_stream_session), headers autenticados e session-sync
  it('4, 5 & 8. preserves auth headers, Cloud Run + auth cookies across session-sync, and clears cookies on logout', async () => {
    const requests: Array<{ url: string; method: string; headers: Headers }> = [];
    const proxy = desktopApiProxy.createDesktopApiProxy({
      fetchImpl: async (url: string, init: RequestInit) => {
        const reqHeaders = new Headers(init.headers);
        requests.push({ url, method: String(init.method || 'GET'), headers: reqHeaders });

        if (url.endsWith('/api/auth/session-sync') && init.method === 'POST') {
          const respHeaders = new Headers({ 'content-type': 'application/json' });
          respHeaders.append(
            'set-cookie',
            'bs_auth_bridge=bridge_token_123; Path=/; HttpOnly; Secure; SameSite=None',
          );
          respHeaders.append(
            'set-cookie',
            'GAESA=cloud_run_affinity_xyz; Path=/; Secure; HttpOnly',
          );
          return new Response(JSON.stringify({ authenticated: true }), {
            status: 200,
            headers: respHeaders,
          });
        }

        if (url.endsWith('/api/streams/start')) {
          const respHeaders = new Headers({ 'content-type': 'application/json' });
          respHeaders.append(
            'set-cookie',
            'bs_guest_stream_session=guest_sess_456; Path=/api; HttpOnly; Secure; SameSite=None',
          );
          return new Response(JSON.stringify({ streamId: 'live-1' }), {
            status: 200,
            headers: respHeaders,
          });
        }

        if (url.endsWith('/api/auth/logout')) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }

        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });

    // Step A: session-sync to official Cloud Run backend
    const syncRes = await proxy.invokeApiFetch(OFFICIAL_BACKEND, {
      path: '/api/auth/session-sync',
      method: 'POST',
      headers: {
        authorization: 'Bearer supabase_jwt_abc',
        'x-blackstream-auth': 'supabase_jwt_abc',
        'content-type': 'application/json',
      },
      body: JSON.stringify({}),
    });

    assert.equal(syncRes.ok, true);
    // Set-Cookie must never leak back to renderer IPC payload
    const leakedSetCookie = syncRes.headers.some(
      ([k]: [string, string]) => k.toLowerCase() === 'set-cookie',
    );
    assert.equal(leakedSetCookie, false);
    assert.deepEqual(proxy.getActiveCookieNames(OFFICIAL_BACKEND).sort(), [
      'GAESA',
      'bs_auth_bridge',
    ]);

    // Step B: authenticated stream start receives Authorization, X-BlackStream-Auth, Origin, and cookies
    const startRes = await proxy.invokeApiFetch(OFFICIAL_BACKEND, {
      path: '/api/streams/start',
      method: 'POST',
      headers: {
        authorization: 'Bearer supabase_jwt_abc',
        'x-blackstream-auth': 'supabase_jwt_abc',
        'x-host-secret': 'host_secret_789',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ title: 'Live Amigos', visibility: 'friends' }),
    });
    assert.equal(startRes.ok, true);
    assert.equal(requests[1].url, `${OFFICIAL_BACKEND}/api/streams/start`);
    assert.equal(requests[1].headers.get('origin'), 'blackstream://app');
    assert.equal(requests[1].headers.get('authorization'), 'Bearer supabase_jwt_abc');
    assert.equal(requests[1].headers.get('x-blackstream-auth'), 'supabase_jwt_abc');
    assert.equal(requests[1].headers.get('x-host-secret'), 'host_secret_789');
    const sentCookieHeader = requests[1].headers.get('cookie') || '';
    assert.match(sentCookieHeader, /bs_auth_bridge=bridge_token_123/);
    assert.match(sentCookieHeader, /GAESA=cloud_run_affinity_xyz/);

    // Step C: logout clears the Desktop cookie jar cleanly
    await proxy.invokeApiFetch(OFFICIAL_BACKEND, {
      path: '/api/auth/logout',
      method: 'POST',
    });
    assert.deepEqual(proxy.getActiveCookieNames(OFFICIAL_BACKEND), []);
  });

  // 6. WebSocket resolve para wss://black-stream.ai.studio/api/ws
  it('6. resolves WebSocket URLs to wss://black-stream.ai.studio/api/ws on blackstream://app', () => {
    setMockWindow({
      location: {
        protocol: 'blackstream:',
        origin: 'blackstream://app',
        host: 'app',
      },
      blackStreamDesktop: {
        apiBaseUrl: OFFICIAL_BACKEND,
      },
    });

    assert.equal(resolveApiWsUrl('/api/ws'), 'wss://black-stream.ai.studio/api/ws');
    assert.equal(
      resolveApiWsUrl('/api/ws?p2pToken=tok_123'),
      'wss://black-stream.ai.studio/api/ws?p2pToken=tok_123',
    );
  });

  // 7. SSE (/api/streams/events) usa backend oficial + cookie jar + fechamento limpo (AbortError)
  it('7. streams SSE /api/streams/events from Cloud Run with cookies and handles AbortError cleanly', async () => {
    const diagnostics: Array<{ event: string; payload: Record<string, unknown> }> = [];
    const sseCapture: { url: string; headers: Headers | null } = {
      url: '',
      headers: null,
    };

    const proxy = desktopApiProxy.createDesktopApiProxy({
      onDiagnostic: (_category: string, event: string, payload: Record<string, unknown>) => {
        diagnostics.push({ event, payload });
      },
      fetchImpl: async (url: string, init: RequestInit) => {
        if (url.endsWith('/api/auth/session-sync')) {
          const h = new Headers({ 'content-type': 'application/json' });
          h.append('set-cookie', 'bs_auth_bridge=sse_bridge_cookie; Path=/; HttpOnly; Secure');
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: h });
        }
        if (url.includes('/api/streams/events?abortTest=1')) {
          const abortErr = new DOMException('Aborted', 'AbortError');
          throw abortErr;
        }
        sseCapture.url = url;
        sseCapture.headers = new Headers(init.headers);
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('event: ready\ndata: {"ok":true}\n\n'));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        });
      },
    });

    await proxy.invokeApiFetch(OFFICIAL_BACKEND, {
      path: '/api/auth/session-sync',
      method: 'POST',
    });

    // Renderer apiFetch for SSE MUST bypass IPC proxy and use relative fetch('/api/streams/events')
    let rendererFetchArg = '';
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      rendererFetchArg = String(input);
      return new Response('', { status: 200 });
    }) as typeof fetch;
    setMockWindow({
      location: { protocol: 'blackstream:', origin: 'blackstream://app', host: 'app' },
      blackStreamDesktop: {
        apiBaseUrl: OFFICIAL_BACKEND,
        proxyDesktopApiFetch: async () => {
          throw new Error('SSE must not use buffered IPC proxy');
        },
      },
    });
    await apiFetch('/api/streams/events', {
      headers: { Accept: 'text/event-stream' },
    });
    assert.equal(rendererFetchArg, '/api/streams/events');

    // Main-process protocol handler streams SSE from Cloud Run with Origin + cookies + no-cache
    const parsedUrl = new URL('blackstream://app/api/streams/events');
    const req = new Request(parsedUrl.toString(), {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        Authorization: 'Bearer jwt_sse_token',
      },
    });
    const sseResp = await proxy.handleProtocolApiRequest(OFFICIAL_BACKEND, req, parsedUrl);
    assert.equal(sseResp.status, 200);
    assert.equal(sseCapture.url, `${OFFICIAL_BACKEND}/api/streams/events`);
    assert.ok(sseCapture.headers, 'Expected SSE request headers to be captured');
    assert.equal(sseCapture.headers.get('origin'), 'blackstream://app');
    assert.equal(sseCapture.headers.get('accept'), 'text/event-stream');
    assert.equal(sseCapture.headers.get('authorization'), 'Bearer jwt_sse_token');
    assert.match(sseCapture.headers.get('cookie') || '', /bs_auth_bridge=sse_bridge_cookie/);
    assert.equal(sseResp.headers.get('cache-control'), 'no-cache, no-transform');
    const text = await sseResp.text();
    assert.match(text, /event: ready/);

    // Clean AbortError on SSE teardown -> 499 + request-aborted (never false 502 network error)
    const abortController = new AbortController();
    abortController.abort();
    const abortUrl = new URL('blackstream://app/api/streams/events?abortTest=1');
    const abortReq = new Request(abortUrl.toString(), {
      method: 'GET',
      headers: { Accept: 'text/event-stream' },
      signal: abortController.signal,
    });
    const abortResp = await proxy.handleProtocolApiRequest(OFFICIAL_BACKEND, abortReq, abortUrl);
    assert.equal(abortResp.status, 499);
    const abortDiag = diagnostics.find((d) => d.event === 'request-aborted');
    assert.ok(abortDiag, 'Expected request-aborted diagnostic on SSE close');
    assert.equal(
      diagnostics.some((d) => d.event === 'request-network-error'),
      false,
    );
  });

  // 9. Falhas de rede, timeouts e redirects inesperados são tratados adequadamente
  it('9. handles network failures (502), timeouts (504), and unexpected 3xx redirects (502) cleanly', async () => {
    // 9a. Network error -> 502 desktop-api-network-error
    const netProxy = desktopApiProxy.createDesktopApiProxy({
      fetchImpl: async () => {
        throw new Error('ECONNRESET');
      },
    });
    const netRes = await netProxy.invokeApiFetch(OFFICIAL_BACKEND, { path: '/api/streams' });
    assert.equal(netRes.ok, false);
    assert.equal(netRes.status, 502);
    assert.equal(JSON.parse(netRes.bodyText).code, 'desktop-api-network-error');

    // 9b. Timeout -> 504 desktop-api-timeout
    const slowProxy = desktopApiProxy.createDesktopApiProxy({
      requestTimeoutMs: 35,
      fetchImpl: (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted', 'AbortError'));
          });
        }),
    });
    const timeoutRes = await slowProxy.invokeApiFetch(OFFICIAL_BACKEND, {
      path: '/api/streams',
    });
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.status, 504);
    assert.equal(JSON.parse(timeoutRes.bodyText).code, 'desktop-api-timeout');

    // 9c. Unexpected 302 redirect -> blocked with 502 desktop-api-unexpected-redirect
    const redirectProxy = desktopApiProxy.createDesktopApiProxy({
      fetchImpl: async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/steal-auth' },
        }),
    });
    const redirectRes = await redirectProxy.invokeApiFetch(OFFICIAL_BACKEND, {
      path: '/api/auth/session-sync',
      method: 'POST',
    });
    assert.equal(redirectRes.ok, false);
    assert.equal(redirectRes.status, 502);
    assert.equal(JSON.parse(redirectRes.bodyText).code, 'desktop-api-unexpected-redirect');

    // Protocol handler also blocks 302 redirects
    const protoUrl = new URL('blackstream://app/api/streams/events');
    const protoRedirect = await redirectProxy.handleProtocolApiRequest(
      OFFICIAL_BACKEND,
      new Request(protoUrl.toString()),
      protoUrl,
    );
    assert.equal(protoRedirect.status, 502);
    assert.equal((await protoRedirect.json()).code, 'desktop-api-unexpected-redirect');
  });

  // 10. Configuração antiga do Render é bloqueada em TODAS as camadas
  it('10. blocks legacy Render (black-stream.onrender.com) across build env, guard, runtimeConfig, preload, proxy, and renderer', async () => {
    // 10a. scripts/publicBuildEnv.ts
    assert.equal(OFFICIAL_PRODUCTION_API_URL, OFFICIAL_BACKEND);
    assert.equal(isDeprecatedPublicApiUrl(LEGACY_RENDER), true);
    assert.equal(normalizePublicHttpBaseUrl(LEGACY_RENDER), null);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-stage2-env-'));
    try {
      const envRes = resolvePublicBuildEnv('production', tmpDir, {
        VITE_BLACK_STREAM_API_URL: LEGACY_RENDER,
      });
      assert.equal(envRes.apiBaseUrl, null);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 10b. scripts/verifyDesktopBuildConfig.cjs
    const guardDist = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-stage2-guard-'));
    try {
      fs.writeFileSync(
        path.join(guardDist, 'desktop-runtime.json'),
        JSON.stringify({ apiBaseUrl: LEGACY_RENDER }),
      );
      const guardRes = buildGuard.validateDesktopRuntimeManifest(guardDist);
      assert.equal(guardRes.ok, false);
      assert.equal(guardRes.code, 'api-url-deprecated-render');
    } finally {
      fs.rmSync(guardDist, { recursive: true, force: true });
    }

    // 10c. electron/runtimeConfig.cjs
    assert.equal(runtimeConfig.isDeprecatedApiHost(LEGACY_RENDER), true);
    assert.equal(runtimeConfig.parseOptionalApiBaseUrl(LEGACY_RENDER), null);

    // 10d. electron/desktopApiProxy.cjs (IPC + protocol handler reject Render with 503)
    const proxy = desktopApiProxy.createDesktopApiProxy({
      fetchImpl: async () => {
        throw new Error('fetchImpl must NEVER be called for deprecated Render');
      },
    });
    const ipcBlocked = await proxy.invokeApiFetch(LEGACY_RENDER, { path: '/api/streams' });
    assert.equal(ipcBlocked.ok, false);
    assert.equal(ipcBlocked.status, 503);
    assert.equal(JSON.parse(ipcBlocked.bodyText).code, 'desktop-api-deprecated-render');

    const protoUrl = new URL('blackstream://app/api/streams/events');
    const protoBlocked = await proxy.handleProtocolApiRequest(
      LEGACY_RENDER,
      new Request(protoUrl.toString()),
      protoUrl,
    );
    assert.equal(protoBlocked.status, 503);
    assert.equal((await protoBlocked.json()).code, 'desktop-api-deprecated-render');

    // 10e. src/lib/apiBase.ts ignores Render on blackstream://app
    process.env.VITE_BLACK_STREAM_API_URL = LEGACY_RENDER;
    setMockWindow({
      location: { protocol: 'blackstream:', origin: 'blackstream://app', host: 'app' },
      blackStreamDesktop: { apiBaseUrl: LEGACY_RENDER },
    });
    assert.equal(readConfiguredApiBaseUrl(), null);
    assert.equal(resolveApiWsUrl('/api/ws'), null);

    // 10f. electron/preload.cjs contains deprecated Render guard
    const preloadSource = fs.readFileSync(
      path.resolve(process.cwd(), 'electron/preload.cjs'),
      'utf8',
    );
    assert.match(preloadSource, /black-stream\.onrender\.com/);
    assert.match(preloadSource, /DEPRECATED_PRELOAD_API_HOSTS/);
  });

  // 11. Overrides de desenvolvimento e testes continuam funcionando
  it('11. preserves dev-server mode, explicit non-Render env overrides, and test overrides', () => {
    const devCfg = runtimeConfig.resolveDesktopRuntimeConfig({
      isPackaged: false,
      env: {},
    });
    assert.equal(devCfg.mode, 'dev-server');
    assert.equal(devCfg.appUrl, 'http://localhost:3000');
    assert.equal(devCfg.apiBaseUrl, null);

    const customOverrideCfg = runtimeConfig.resolveDesktopRuntimeConfig({
      isPackaged: true,
      env: { BLACK_STREAM_API_URL: 'https://staging.black-stream.example/' },
    });
    assert.equal(customOverrideCfg.apiBaseUrl, 'https://staging.black-stream.example');

    const remoteUrlCfg = runtimeConfig.resolveDesktopRuntimeConfig({
      isPackaged: false,
      env: { BLACK_STREAM_DESKTOP_URL: 'http://localhost:4173' },
    });
    assert.equal(remoteUrlCfg.mode, 'remote-url');
    assert.equal(remoteUrlCfg.appUrl, 'http://localhost:4173/');

    setMockWindow({
      location: { protocol: 'blackstream:', origin: 'blackstream://app', host: 'app' },
    });
    setApiBaseUrlOverrideForTests('https://test-backend.example/');
    assert.equal(readConfiguredApiBaseUrl(), 'https://test-backend.example');
    assert.equal(resolveApiWsUrl('/api/ws'), 'wss://test-backend.example/api/ws');
  });

  // 12. Site e Mobile Web permanecem intactos (mesma origem)
  it('12. keeps Site PC and Mobile Web strictly same-origin and never calls Desktop IPC proxy', async () => {
    const fetchCalls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetchCalls.push(String(input));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    for (const webOrigin of [
      { protocol: 'https:', origin: 'https://black-stream.ai.studio', host: 'black-stream.ai.studio' },
      { protocol: 'http:', origin: 'http://localhost:3000', host: 'localhost:3000' },
    ]) {
      setMockWindow({
        location: webOrigin,
        blackStreamDesktop: {
          apiBaseUrl: 'https://should-never-be-used-on-web.example',
          proxyDesktopApiFetch: async () => {
            throw new Error('Web/Mobile must NEVER call Desktop IPC proxy');
          },
        },
      });

      assert.equal(readConfiguredApiBaseUrl(), null);
      assert.equal(resolveApiUrl('/api/streams'), '/api/streams');
      assert.equal(
        resolveApiWsUrl('/api/ws'),
        `${webOrigin.protocol === 'https:' ? 'wss:' : 'ws:'}//${webOrigin.host}/api/ws`,
      );
      await apiFetch('/api/streams');
    }

    assert.deepEqual(fetchCalls, ['/api/streams', '/api/streams']);
  });
});
