import { describe, it, beforeEach, afterEach } from 'node:test';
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
} from '../src/lib/apiBase';

const require = createRequire(import.meta.url);
const verifyBuildConfig = require('../scripts/verifyDesktopBuildConfig.cjs') as {
  MANIFEST_FILENAME: string;
  OFFICIAL_PRODUCTION_API_URL: string;
  isDeprecatedApiHostname: (hostname: string) => boolean;
  validateDesktopRuntimeManifest: (distDir: string) => {
    ok: boolean;
    apiHost: string | null;
    code: string;
    error: string | null;
  };
};

describe('Etapa 1 — Unificação do Backend Oficial (https://black-stream.ai.studio) e Isolamento Web/Desktop', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalFetch = globalThis.fetch;
  const originalViteApiEnv = process.env.VITE_BLACK_STREAM_API_URL;

  beforeEach(() => {
    setApiBaseUrlOverrideForTests(undefined);
  });

  afterEach(() => {
    setApiBaseUrlOverrideForTests(undefined);
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
    if (originalViteApiEnv === undefined) {
      delete process.env.VITE_BLACK_STREAM_API_URL;
    } else {
      process.env.VITE_BLACK_STREAM_API_URL = originalViteApiEnv;
    }
  });

  it('Site HTTPS (PC e Mobile Web) utiliza estritamente a mesma origem mesmo se VITE_BLACK_STREAM_API_URL apontar para o Render', async () => {
    process.env.VITE_BLACK_STREAM_API_URL = 'https://black-stream.onrender.com';
    let proxyCalled = false;
    const fetchedUrls: string[] = [];

    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'https:',
        host: 'black-stream.ai.studio',
        origin: 'https://black-stream.ai.studio',
      },
      blackStreamDesktop: {
        apiBaseUrl: 'https://black-stream.onrender.com',
        proxyDesktopApiFetch: async () => {
          proxyCalled = true;
          return { ok: true, status: 200, statusText: 'OK', headers: [], bodyText: '{}' };
        },
      },
    };

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetchedUrls.push(String(input));
      return new Response(JSON.stringify({ streams: [] }), { status: 200 });
    }) as typeof fetch;

    assert.equal(readConfiguredApiBaseUrl(), null);
    assert.equal(isBackendApiAvailable(), true);
    assert.equal(resolveApiUrl('/api/streams'), '/api/streams');
    assert.equal(
      resolveApiUrl('/api/guest/streams/join-by-invite'),
      '/api/guest/streams/join-by-invite',
    );
    assert.equal(
      resolveApiWsUrl('/api/ws?p2pToken=tok123'),
      'wss://black-stream.ai.studio/api/ws?p2pToken=tok123',
    );

    const res = await apiFetch('/api/streams');
    assert.equal(res.status, 200);
    assert.deepEqual(fetchedUrls, ['/api/streams']);
    assert.equal(proxyCalled, false, 'Site HTTPS nunca deve usar proxy IPC do Desktop');
  });

  it('Site HTTP (desenvolvimento local / LAN) utiliza estritamente a mesma origem e ws:// local', async () => {
    process.env.VITE_BLACK_STREAM_API_URL = 'https://black-stream.onrender.com';
    const fetchedUrls: string[] = [];

    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'http:',
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
      },
    };

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetchedUrls.push(String(input));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    assert.equal(readConfiguredApiBaseUrl(), null);
    assert.equal(isBackendApiAvailable(), true);
    assert.equal(resolveApiUrl('/api/config/status'), '/api/config/status');
    assert.equal(resolveApiWsUrl('/api/ws'), 'ws://localhost:3000/api/ws');

    await apiFetch('/api/config/status');
    assert.deepEqual(fetchedUrls, ['/api/config/status']);
  });

  it('Desktop empacotado (blackstream://app) continua resolvendo https://black-stream.ai.studio via window.blackStreamDesktop.apiBaseUrl e usando proxy Electron', async () => {
    const proxiedCalls: Array<{ path: string; method: string }> = [];
    const directFetchUrls: string[] = [];

    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'blackstream:',
        host: 'app',
        origin: 'blackstream://app',
      },
      blackStreamDesktop: {
        apiBaseUrl: 'https://black-stream.ai.studio',
        proxyDesktopApiFetch: async (req: { path: string; method: string }) => {
          proxiedCalls.push({ path: req.path, method: req.method });
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: [['content-type', 'application/json']],
            bodyText: JSON.stringify({ streams: [], authenticated: true }),
          };
        },
      },
    };

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      directFetchUrls.push(String(input));
      return new Response('data: {}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    }) as typeof fetch;

    assert.equal(readConfiguredApiBaseUrl(), 'https://black-stream.ai.studio');
    assert.equal(isBackendApiAvailable(), true);
    assert.equal(
      resolveApiUrl('/api/streams'),
      'https://black-stream.ai.studio/api/streams',
    );
    assert.equal(
      resolveApiWsUrl('/api/ws'),
      'wss://black-stream.ai.studio/api/ws',
    );

    // JSON request goes through Electron IPC proxy (cookie jar preserved)
    const jsonRes = await apiFetch('/api/streams', { method: 'GET' });
    assert.equal(jsonRes.status, 200);
    assert.deepEqual(proxiedCalls, [{ path: '/api/streams', method: 'GET' }]);

    // SSE request goes through same-origin blackstream:// protocol streaming handler
    const sseRes = await apiFetch('/api/streams/events', {
      headers: { Accept: 'text/event-stream' },
    });
    assert.equal(sseRes.status, 200);
    assert.deepEqual(directFetchUrls, ['/api/streams/events']);
  });

  it('Desktop empacotado (blackstream://app) também respeita fallback de build VITE_BLACK_STREAM_API_URL quando preload não define apiBaseUrl', () => {
    process.env.VITE_BLACK_STREAM_API_URL = 'https://black-stream.ai.studio/';

    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'blackstream:',
        host: 'app',
        origin: 'blackstream://app',
      },
    };

    assert.equal(readConfiguredApiBaseUrl(), 'https://black-stream.ai.studio');
    assert.equal(isBackendApiAvailable(), true);
    assert.equal(
      resolveApiWsUrl('/api/ws?p2pToken=abc'),
      'wss://black-stream.ai.studio/api/ws?p2pToken=abc',
    );
  });

  it('Overrides de teste (setApiBaseUrlOverrideForTests) e override explícito __BLACK_STREAM_PUBLIC_CONFIG__.apiBaseUrl continuam funcionando', () => {
    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'https:',
        host: 'black-stream.ai.studio',
        origin: 'https://black-stream.ai.studio',
      },
      __BLACK_STREAM_PUBLIC_CONFIG__: {
        apiBaseUrl: 'https://staging-api.example.com/',
      },
    };

    // Explicit runtime server-injected config on Web
    assert.equal(readConfiguredApiBaseUrl(), 'https://staging-api.example.com');
    assert.equal(
      resolveApiUrl('/api/streams'),
      'https://staging-api.example.com/api/streams',
    );
    assert.equal(
      resolveApiWsUrl('/api/ws'),
      'wss://staging-api.example.com/api/ws',
    );

    // Same-origin runtime config collapses to relative /api/*
    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'https:',
        host: 'black-stream.ai.studio',
        origin: 'https://black-stream.ai.studio',
      },
      __BLACK_STREAM_PUBLIC_CONFIG__: {
        apiBaseUrl: 'https://black-stream.ai.studio',
      },
    };
    assert.equal(readConfiguredApiBaseUrl(), null);
    assert.equal(resolveApiUrl('/api/streams'), '/api/streams');

    // Explicit test override takes precedence over everything
    setApiBaseUrlOverrideForTests('https://test-override.example.com');
    assert.equal(readConfiguredApiBaseUrl(), 'https://test-override.example.com');
    assert.equal(
      resolveApiWsUrl('/api/ws'),
      'wss://test-override.example.com/api/ws',
    );

    // Test override matching current Web origin still preserves relative /api/*
    setApiBaseUrlOverrideForTests('https://black-stream.ai.studio');
    assert.equal(readConfiguredApiBaseUrl(), null);
    assert.equal(resolveApiUrl('/api/streams'), '/api/streams');

    // Null test override disables Desktop backend cleanly
    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'blackstream:',
        host: 'app',
        origin: 'blackstream://app',
      },
      blackStreamDesktop: {
        apiBaseUrl: 'https://black-stream.ai.studio',
      },
    };
    setApiBaseUrlOverrideForTests(null);
    assert.equal(readConfiguredApiBaseUrl(), null);
    assert.equal(isBackendApiAvailable(), false);
    assert.equal(resolveApiWsUrl('/api/ws'), null);
  });

  it('Guard de empacotamento Desktop e workflow Windows aprovam https://black-stream.ai.studio e bloqueiam Render legado', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-stage1-guard-'));
    const manifestPath = path.join(tmpDir, verifyBuildConfig.MANIFEST_FILENAME);

    try {
      assert.equal(
        verifyBuildConfig.OFFICIAL_PRODUCTION_API_URL,
        'https://black-stream.ai.studio',
      );
      assert.equal(
        verifyBuildConfig.isDeprecatedApiHostname('black-stream.onrender.com'),
        true,
      );
      assert.equal(
        verifyBuildConfig.isDeprecatedApiHostname('black-stream.ai.studio'),
        false,
      );

      // Legacy Render URL must be blocked
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({ apiBaseUrl: 'https://black-stream.onrender.com' }),
        'utf8',
      );
      const renderResult = verifyBuildConfig.validateDesktopRuntimeManifest(tmpDir);
      assert.equal(renderResult.ok, false);
      assert.equal(renderResult.code, 'api-url-deprecated-render');

      // Official Cloud Run URL must pass
      fs.writeFileSync(
        manifestPath,
        JSON.stringify({ apiBaseUrl: 'https://black-stream.ai.studio' }),
        'utf8',
      );
      const officialResult = verifyBuildConfig.validateDesktopRuntimeManifest(tmpDir);
      assert.equal(officialResult.ok, true);
      assert.equal(officialResult.code, 'ok');
      assert.equal(officialResult.apiHost, 'black-stream.ai.studio');

      // GitHub Actions Windows release workflow defaults to Cloud Run and rejects Render
      const workflowContent = fs.readFileSync(
        path.resolve(import.meta.dirname, '..', '.github', 'workflows', 'release-windows.yml'),
        'utf8',
      );
      assert.match(workflowContent, /https:\/\/black-stream\.ai\.studio/);
      assert.match(workflowContent, /black-stream\\\.onrender\\\.com/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
