import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const runtimeConfig = require('../electron/runtimeConfig.cjs') as {
  DESKTOP_OAUTH_FOCUS_URL: string;
  isDesktopFocusProtocolUrl: (rawUrl: string) => boolean;
  parseDesktopOAuthCallbackUrl: (rawUrl: string) => {
    code: string;
    flowId: string;
    error: string;
    errorDescription: string;
  } | null;
};

const oauthServerMod = require('../electron/desktopOAuthServer.cjs') as {
  DEFAULT_FOCUS_PATH: string;
  DEFAULT_POST_CALLBACK_GRACE_MS: number;
  createDesktopOAuthLoopbackController: (opts?: {
    onCallback?: (payload: {
      code: string;
      flowId: string;
      error: string;
      errorDescription: string;
      source: string;
    }) => void;
    onFocusRequest?: (meta: { source: string }) => void;
    onDiagnostic?: (eventName: string, details: Record<string, unknown>) => void;
    preferredPorts?: number[];
    timeoutMs?: number;
    postCallbackGraceMs?: number;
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

const windowFocusMod = require('../electron/desktopWindowFocus.cjs') as {
  createWindowForegroundController: (opts?: {
    platform?: string;
    topPulseMs?: number;
  }) => {
    bringToForeground: (
      win: Record<string, unknown>,
      appRef?: Record<string, unknown>,
      meta?: { reason?: string },
    ) => {
      ok: boolean;
      reason: string;
      wasMinimized: boolean;
      wasHidden: boolean;
      usedTopPulse: boolean;
      focused: boolean;
    };
    clearPendingPulse: () => void;
  };
  registerDesktopProtocolClient: (
    appRef: Record<string, unknown>,
    opts?: {
      scheme?: string;
      isPackaged?: boolean;
      isSmokeTest?: boolean;
      platform?: string;
      execPath?: string;
    },
  ) => {
    registered: boolean;
    skipped: boolean;
    reason: string;
  };
  createDesktopProtocolLifecycle: (opts?: {
    parseOAuthCallbackUrl?: (rawUrl: string) => Record<string, unknown> | null;
    isFocusProtocolUrl?: (rawUrl: string) => boolean;
    isAppReady?: () => boolean;
    hasSingleInstanceLock?: () => boolean;
    onDispatchOAuthCallback?: (payload: Record<string, unknown>) => void;
    onFocusWindow?: (reason: string) => void;
  }) => {
    handleProtocolUrl: (rawUrl: string) => {
      handled: boolean;
      deferred: boolean;
      kind: string | null;
      ignoredReason: string | null;
    };
    handleArgv: (argv: string[]) => {
      handled: boolean;
      deferred: boolean;
      kind: string | null;
      ignoredReason: string | null;
    };
    markPendingFocus: (reason?: string) => boolean;
    hasPendingStartupAction: () => boolean;
    flushPendingOnReady: () => { flushed: boolean; kind: string | null };
  };
};

const verifyBuildConfigMod = require('../scripts/verifyDesktopBuildConfig.cjs') as {
  MANIFEST_FILENAME: string;
  isDisallowedLocalHostname: (hostname: string) => boolean;
  validateDesktopRuntimeManifest: (distDir: string) => {
    ok: boolean;
    apiHost: string | null;
    code: string;
    error: string | null;
  };
};

const diagnosticsMod = require('../electron/desktopDiagnostics.cjs') as {
  createDesktopDiagnosticsLogger: (opts?: {
    apiBaseUrl?: string | null;
    logFilePath?: string | null;
    maxEvents?: number;
  }) => {
    record: (
      category: string,
      eventName: string,
      details?: Record<string, unknown>,
    ) => {
      at: string;
      category: string;
      event: string;
      details: Record<string, unknown>;
    };
    getSnapshot: (extra?: Record<string, unknown>) => Record<string, unknown>;
    setProtocolRegistered: (registered: boolean) => void;
  };
};

const apiProxyMod = require('../electron/desktopApiProxy.cjs') as {
  createDesktopApiProxy: (opts?: {
    fetchImpl?: typeof fetch;
    onDiagnostic?: (
      category: string,
      eventName: string,
      details: Record<string, unknown>,
    ) => void;
  }) => {
    cookieJar: {
      snapshot: (origin: string) => Record<string, string>;
      clear: (origin?: string) => void;
    };
    getActiveCookieNames: (apiBaseUrl?: string | null) => string[];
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
  matchesCookiePath: (cookiePath: string, requestPathname: string) => boolean;
};

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

// ============================================================================
// CORREÇÃO 1 — Retorno do Login Google, Foco Windows e Protocolo blackstream://
// ============================================================================

test('Etapa 1 / C1: OAuth loopback oferece retorno blackstream://app/auth/focus, endpoint /auth/focus e grace window pós-callback', async () => {
  assert.equal(oauthServerMod.DEFAULT_POST_CALLBACK_GRACE_MS, 30_000);
  assert.equal(runtimeConfig.DESKTOP_OAUTH_FOCUS_URL, 'blackstream://app/auth/focus');

  let callbackCount = 0;
  const focusSources: string[] = [];
  const diagnosticEvents: Array<{ eventName: string; details: Record<string, unknown> }> = [];

  const controller = oauthServerMod.createDesktopOAuthLoopbackController({
    preferredPorts: [0],
    timeoutMs: 10_000,
    postCallbackGraceMs: 1200,
    onCallback: () => {
      callbackCount += 1;
    },
    onFocusRequest: (meta) => {
      focusSources.push(meta.source);
    },
    onDiagnostic: (eventName, details) => {
      diagnosticEvents.push({ eventName, details });
    },
  });

  try {
    const started = await controller.startSession();
    assert.equal(started.ok, true);
    assert.ok(started.port);

    const secretCode = 'secret_oauth_pkce_code_must_not_leak';
    const cbRes = await fetch(`${started.redirectTo}?code=${secretCode}`);
    assert.equal(cbRes.status, 200);
    const html = await cbRes.text();

    // Must provide real protocol return button + local /auth/focus ping (never only window.close)
    assert.ok(html.includes('href="blackstream://app/auth/focus"'));
    assert.ok(html.includes('Voltar para o BLACK STREAM'));
    assert.ok(html.includes(oauthServerMod.DEFAULT_FOCUS_PATH));
    assert.equal(html.includes(secretCode), false);
    assert.equal(callbackCount, 1);

    // Server MUST remain active during grace period so clicking return/focus succeeds
    assert.ok(controller.getActiveRedirectTo());
    const focusRes = await fetch(`http://127.0.0.1:${started.port}/auth/focus`);
    assert.equal(focusRes.status, 200);
    const focusJson = (await focusRes.json()) as { ok: boolean; focused: boolean };
    assert.deepEqual(focusJson, { ok: true, focused: true });
    assert.ok(focusSources.includes('loopback-focus'));

    // Refreshing callback page during grace period does NOT re-deliver code but still focuses app
    const refreshRes = await fetch(`${started.redirectTo}?code=${secretCode}`);
    assert.equal(refreshRes.status, 200);
    assert.equal(callbackCount, 1);
    assert.ok(focusSources.includes('loopback-callback-refresh'));

    // Diagnostic events must NEVER contain the raw OAuth code
    const serializedDiagnostics = JSON.stringify(diagnosticEvents);
    assert.equal(serializedDiagnostics.includes(secretCode), false);
  } finally {
    controller.stopSession();
  }
});

test('Etapa 1 / C1: isDesktopFocusProtocolUrl valida somente URLs autorizadas de foco do protocolo blackstream://', () => {
  assert.equal(runtimeConfig.isDesktopFocusProtocolUrl('blackstream://app/auth/focus'), true);
  assert.equal(runtimeConfig.isDesktopFocusProtocolUrl('blackstream://auth/focus'), true);
  assert.equal(runtimeConfig.isDesktopFocusProtocolUrl('blackstream://app/focus'), true);
  assert.equal(runtimeConfig.isDesktopFocusProtocolUrl('blackstream://app/'), true);
  assert.equal(
    runtimeConfig.isDesktopFocusProtocolUrl('--url="blackstream://app/auth/focus"'),
    true,
  );

  // Reject untrusted hosts, paths, and http(s) URLs
  assert.equal(runtimeConfig.isDesktopFocusProtocolUrl('blackstream://evil/auth/focus'), false);
  assert.equal(runtimeConfig.isDesktopFocusProtocolUrl('blackstream://app/unknown'), false);
  assert.equal(runtimeConfig.isDesktopFocusProtocolUrl('https://blackstream.app/auth/focus'), false);
  assert.equal(runtimeConfig.isDesktopFocusProtocolUrl('javascript:alert(1)'), false);
});

test('Etapa 1 / C1: WindowForegroundController restaura janela minimizada/oculta no Windows 10/11 e NUNCA deixa alwaysOnTop preso', async () => {
  const calls: string[] = [];
  let alwaysOnTop = false;
  let minimized = true;
  let visible = false;

  const fakeWin = {
    isDestroyed: () => false,
    isMinimized: () => minimized,
    isVisible: () => visible,
    isFocused: () => false,
    restore: () => {
      minimized = false;
      calls.push('restore');
    },
    show: () => {
      visible = true;
      calls.push('show');
    },
    setAlwaysOnTop: (flag: boolean, level?: string) => {
      alwaysOnTop = flag;
      calls.push(`alwaysOnTop:${flag}:${level || ''}`);
    },
    moveTop: () => calls.push('moveTop'),
    focus: () => calls.push('focus'),
    flashFrame: (flag: boolean) => calls.push(`flashFrame:${flag}`),
  };

  const fakeApp = {
    focus: (opts?: { steal?: boolean }) => {
      calls.push(`app.focus:${Boolean(opts?.steal)}`);
    },
  };

  const controller = windowFocusMod.createWindowForegroundController({
    platform: 'win32',
    topPulseMs: 40,
  });

  const res = controller.bringToForeground(fakeWin, fakeApp, {
    reason: 'oauth-callback',
  });

  assert.equal(res.ok, true);
  assert.equal(res.wasMinimized, true);
  assert.equal(res.wasHidden, true);
  assert.equal(res.usedTopPulse, true);
  assert.ok(calls.includes('restore'));
  assert.ok(calls.includes('show'));
  assert.ok(calls.includes('alwaysOnTop:true:screen-saver'));
  assert.ok(calls.includes('moveTop'));
  assert.ok(calls.includes('app.focus:true'));
  assert.ok(calls.includes('focus'));
  assert.ok(calls.includes('flashFrame:true'));

  // After pulse duration, alwaysOnTop MUST be reverted to false automatically
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(alwaysOnTop, false, 'Janela principal NUNCA deve permanecer presa em alwaysOnTop');
  assert.ok(calls.includes('alwaysOnTop:false:'));
});

test('Etapa 1 / C1: registerDesktopProtocolClient registra protocolo com execPath no Windows empacotado e NSIS usa SHELL_CONTEXT protegido em atualizações', () => {
  const registeredArgs: unknown[] = [];
  const fakeApp = {
    setAsDefaultProtocolClient: (scheme: string, execPath?: string, args?: string[]) => {
      registeredArgs.push({ scheme, execPath, args });
      return true;
    },
    isDefaultProtocolClient: () => true,
  };

  const winPackaged = windowFocusMod.registerDesktopProtocolClient(fakeApp, {
    scheme: 'blackstream',
    isPackaged: true,
    isSmokeTest: false,
    platform: 'win32',
    execPath: 'C:\\Users\\Test\\AppData\\Local\\Programs\\BLACK STREAM\\BLACK STREAM.exe',
  });
  assert.equal(winPackaged.registered, true);
  assert.equal(winPackaged.skipped, false);
  assert.deepEqual(registeredArgs[0], {
    scheme: 'blackstream',
    execPath: 'C:\\Users\\Test\\AppData\\Local\\Programs\\BLACK STREAM\\BLACK STREAM.exe',
    args: [],
  });

  const unpackaged = windowFocusMod.registerDesktopProtocolClient(fakeApp, {
    scheme: 'blackstream',
    isPackaged: false,
    platform: 'win32',
  });
  assert.equal(unpackaged.skipped, true);

  // Verify NSIS installer script & electron-builder.yml protocol registration
  const builderYml = fs.readFileSync(path.join(REPO_ROOT, 'electron-builder.yml'), 'utf8');
  assert.match(builderYml, /protocols:/);
  assert.match(builderYml, /-\s*blackstream/);
  assert.match(builderYml, /include:\s*electron\/nsis\/installer\.nsh/);
  assert.match(builderYml, /perMachine:\s*false/);
  assert.match(builderYml, /!nsis\/\*\*\/\*/);

  const nshPath = path.join(REPO_ROOT, 'electron', 'nsis', 'installer.nsh');
  assert.equal(fs.existsSync(nshPath), true, 'electron/nsis/installer.nsh deve existir');
  const nsh = fs.readFileSync(nshPath, 'utf8');
  const nshExecutableLines = nsh
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith(';'))
    .join('\n');
  assert.ok(nshExecutableLines.includes('!macro customInstall'));
  assert.ok(
    nshExecutableLines.includes('WriteRegStr SHELL_CONTEXT "Software\\Classes\\blackstream"'),
    'NSIS deve usar SHELL_CONTEXT em vez de HKCU fixo',
  );
  assert.equal(
    /\bHKCU\b/.test(nshExecutableLines),
    false,
    'Instruções NSIS não devem usar HKCU hardcoded (devem usar SHELL_CONTEXT)',
  );
  assert.ok(nshExecutableLines.includes('"URL Protocol"'));
  assert.ok(nshExecutableLines.includes('\'"$INSTDIR\\${APP_EXECUTABLE_FILENAME}",0\''));
  assert.ok(nshExecutableLines.includes('shell\\open\\command'));
  assert.ok(nshExecutableLines.includes('!macro customUnInstall'));
  assert.ok(
    nshExecutableLines.includes('${ifNot} ${isUpdated}'),
    'NSIS customUnInstall deve proteger remoção do registro durante atualizações com ${ifNot} ${isUpdated}',
  );
  assert.ok(
    nshExecutableLines.includes('DeleteRegKey SHELL_CONTEXT "Software\\Classes\\blackstream"'),
  );
  assert.ok(
    nshExecutableLines.includes(
      "System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'",
    ),
    'NSIS deve notificar o Windows Shell sobre alteração de associação de protocolo',
  );
});

test('Etapa 1 / C1 (Ciclo de Vida): cold start adia blackstream:// até app.whenReady(), segunda instância encerra imediatamente e app já aberto processa na hora', () => {
  // 1. Cold start com callback OAuth em process.argv (antes de app.whenReady())
  let ready = false;
  let hasLock = true;
  const dispatchedCallbacks: Array<Record<string, unknown>> = [];
  const focusReasons: string[] = [];

  const coldLifecycle = windowFocusMod.createDesktopProtocolLifecycle({
    parseOAuthCallbackUrl: runtimeConfig.parseDesktopOAuthCallbackUrl,
    isFocusProtocolUrl: runtimeConfig.isDesktopFocusProtocolUrl,
    isAppReady: () => ready,
    hasSingleInstanceLock: () => hasLock,
    onDispatchOAuthCallback: (payload) => dispatchedCallbacks.push(payload),
    onFocusWindow: (reason) => focusReasons.push(reason),
  });

  const coldCallbackRes = coldLifecycle.handleArgv([
    'C:\\Programs\\BLACK STREAM\\BLACK STREAM.exe',
    'blackstream://app/auth/callback?code=cold_start_code_123&sb_flow_id=flow_cold_1',
  ]);
  assert.equal(coldCallbackRes.handled, true);
  assert.equal(coldCallbackRes.deferred, true);
  assert.equal(coldCallbackRes.kind, 'oauth-callback');
  assert.equal(coldLifecycle.hasPendingStartupAction(), true);
  assert.equal(
    dispatchedCallbacks.length,
    0,
    'Cold start NUNCA deve despachar callback/criar janela antes de app.whenReady()',
  );
  assert.equal(focusReasons.length, 0);

  // Flush prematuro antes de ready não faz nada
  assert.deepEqual(coldLifecycle.flushPendingOnReady(), { flushed: false, kind: null });

  // Quando app.whenReady() dispara, o callback pendente é entregue exatamente uma vez
  ready = true;
  const flushedCallback = coldLifecycle.flushPendingOnReady();
  assert.deepEqual(flushedCallback, { flushed: true, kind: 'oauth-callback' });
  assert.equal(dispatchedCallbacks.length, 1);
  assert.equal(dispatchedCallbacks[0].code, 'cold_start_code_123');
  assert.equal(dispatchedCallbacks[0].flowId, 'flow_cold_1');
  assert.equal(dispatchedCallbacks[0].source, 'protocol');
  assert.equal(coldLifecycle.hasPendingStartupAction(), false);

  // 2. Cold start com blackstream://app/auth/focus
  let focusReady = false;
  const coldFocusReasons: string[] = [];
  const coldFocusLifecycle = windowFocusMod.createDesktopProtocolLifecycle({
    parseOAuthCallbackUrl: runtimeConfig.parseDesktopOAuthCallbackUrl,
    isFocusProtocolUrl: runtimeConfig.isDesktopFocusProtocolUrl,
    isAppReady: () => focusReady,
    hasSingleInstanceLock: () => true,
    onFocusWindow: (reason) => coldFocusReasons.push(reason),
  });

  const coldFocusRes = coldFocusLifecycle.handleArgv([
    'C:\\Programs\\BLACK STREAM\\BLACK STREAM.exe',
    'blackstream://app/auth/focus',
  ]);
  assert.equal(coldFocusRes.handled, true);
  assert.equal(coldFocusRes.deferred, true);
  assert.equal(coldFocusRes.kind, 'focus');
  assert.equal(coldFocusReasons.length, 0);

  focusReady = true;
  const flushedFocus = coldFocusLifecycle.flushPendingOnReady();
  assert.deepEqual(flushedFocus, { flushed: true, kind: 'focus' });
  assert.deepEqual(coldFocusReasons, ['cold-start-protocol-focus']);

  // 3. Segunda instância (sem single-instance lock) ignora argv e protocol URLs
  hasLock = false;
  const secondInstanceCallbacks: Array<Record<string, unknown>> = [];
  const secondInstanceFocus: string[] = [];
  const secondInstanceLifecycle = windowFocusMod.createDesktopProtocolLifecycle({
    parseOAuthCallbackUrl: runtimeConfig.parseDesktopOAuthCallbackUrl,
    isFocusProtocolUrl: runtimeConfig.isDesktopFocusProtocolUrl,
    isAppReady: () => true,
    hasSingleInstanceLock: () => hasLock,
    onDispatchOAuthCallback: (payload) => secondInstanceCallbacks.push(payload),
    onFocusWindow: (reason) => secondInstanceFocus.push(reason),
  });

  const secondRes = secondInstanceLifecycle.handleArgv([
    'BLACK STREAM.exe',
    'blackstream://app/auth/callback?code=should_not_run',
  ]);
  assert.equal(secondRes.handled, false);
  assert.equal(secondRes.ignoredReason, 'no-single-instance-lock');
  assert.equal(secondInstanceCallbacks.length, 0);
  assert.equal(secondInstanceFocus.length, 0);

  // 4. Aplicativo já aberto (ready = true, hasLock = true) processa imediatamente
  const openCallbacks: Array<Record<string, unknown>> = [];
  const openFocus: string[] = [];
  const openLifecycle = windowFocusMod.createDesktopProtocolLifecycle({
    parseOAuthCallbackUrl: runtimeConfig.parseDesktopOAuthCallbackUrl,
    isFocusProtocolUrl: runtimeConfig.isDesktopFocusProtocolUrl,
    isAppReady: () => true,
    hasSingleInstanceLock: () => true,
    onDispatchOAuthCallback: (payload) => openCallbacks.push(payload),
    onFocusWindow: (reason) => openFocus.push(reason),
  });

  const liveFocusRes = openLifecycle.handleArgv([
    'BLACK STREAM.exe',
    'blackstream://app/auth/focus',
  ]);
  assert.equal(liveFocusRes.handled, true);
  assert.equal(liveFocusRes.deferred, false);
  assert.deepEqual(openFocus, ['protocol-focus']);

  const liveCallbackRes = openLifecycle.handleArgv([
    'BLACK STREAM.exe',
    'blackstream://app/auth/callback?code=live_code_456&flow=live_flow',
  ]);
  assert.equal(liveCallbackRes.handled, true);
  assert.equal(liveCallbackRes.deferred, false);
  assert.equal(openCallbacks.length, 1);
  assert.equal(openCallbacks[0].code, 'live_code_456');

  // 5. Verificação estrutural de electron/main.cjs
  const mainCjs = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'main.cjs'), 'utf8');
  const lockBlockIdx = mainCjs.indexOf('if (!hasSingleInstanceLock) {');
  const argvHandleIdx = mainCjs.indexOf('protocolLifecycle.handleArgv(process.argv)');
  const registerProtoIdx = mainCjs.indexOf('registerDesktopProtocolClient(');
  assert.ok(lockBlockIdx > 0, 'main.cjs deve verificar single-instance lock');
  assert.ok(
    mainCjs.slice(lockBlockIdx, lockBlockIdx + 120).includes('app.quit();') &&
      mainCjs.slice(lockBlockIdx, lockBlockIdx + 120).includes('return;'),
    'Segunda instância deve executar app.quit() e return imediatamente',
  );
  assert.ok(
    lockBlockIdx < registerProtoIdx && lockBlockIdx < argvHandleIdx,
    'Single-instance lock com return antecipado deve ocorrer antes do registro de protocolo e leitura de argv',
  );
  assert.ok(
    mainCjs.includes('if (!app.isReady()) {'),
    'main.cjs deve bloquear criação de BrowserWindow antes de app.whenReady()',
  );
  assert.ok(
    mainCjs.includes('protocolLifecycle.flushPendingOnReady()'),
    'main.cjs deve processar ações pendentes de cold start dentro de app.whenReady()',
  );
});

// ============================================================================
// CORREÇÃO 2 — Proxy de API, Cookies, Padronização de Headers e Diagnóstico Seguro
// ============================================================================

test('Etapa 1 / C2: Proxy Desktop padroniza X-Requested-With: BlackStream, valida path de cookies, limpa sessão no logout e grava diagnóstico sem vazar segredos', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-diag-test-'));
  const logFilePath = path.join(tmpDir, 'desktop-diagnostics.log');

  const fakeJwt =
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyLTEyMyIsImV4cCI6OTk5OTk5OTk5OX0.SUPER_SECRET_SIG_999';
  const fakeBridgeCookieVal = 'bridge_secret_cookie_value_xyz_888';
  const fakeHostSecret = 'host_secret_super_private_777';

  const capturedHeaders: Array<Record<string, string>> = [];

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const hdrs = new Headers(init?.headers);
    const flat: Record<string, string> = {};
    hdrs.forEach((v, k) => {
      flat[k.toLowerCase()] = v;
    });
    capturedHeaders.push(flat);

    if (url.pathname === '/api/auth/session-sync') {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-cookie': `bs_auth_bridge=${fakeBridgeCookieVal}; Path=/api; HttpOnly; Secure; SameSite=None`,
        },
      });
    }

    if (url.pathname === '/api/streams/start') {
      return new Response(
        JSON.stringify({
          error: 'Faça login na sua conta para iniciar uma transmissão exclusiva para seus amigos.',
          code: 'auth-required',
        }),
        {
          status: 401,
          headers: { 'content-type': 'application/json' },
        },
      );
    }

    if (url.pathname === '/api/auth/logout') {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const diagnostics = diagnosticsMod.createDesktopDiagnosticsLogger({
      apiBaseUrl: 'https://api.blackstream.example.com',
      logFilePath,
    });

    const proxy = apiProxyMod.createDesktopApiProxy({
      fetchImpl: mockFetch,
      onDiagnostic: (cat, evt, details) => diagnostics.record(cat, evt, details),
    });

    // Cookie path boundary guard
    assert.equal(apiProxyMod.matchesCookiePath('/api', '/api/streams/start'), true);
    assert.equal(apiProxyMod.matchesCookiePath('/api', '/api'), true);
    assert.equal(apiProxyMod.matchesCookiePath('/api', '/api2/other'), false);

    // 1. Session sync without explicit X-Requested-With -> proxy standardizes to 'BlackStream'
    const syncRes = await proxy.invokeApiFetch('https://api.blackstream.example.com', {
      path: '/api/auth/session-sync?p2pToken=query_secret_555',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fakeJwt}`,
        'X-BlackStream-Auth': fakeJwt,
      },
      body: JSON.stringify({ accessToken: fakeJwt }),
    });
    assert.equal(syncRes.status, 200);
    assert.equal(capturedHeaders[0]['x-requested-with'], 'BlackStream');
    assert.equal(capturedHeaders[0]['origin'], 'blackstream://app');
    assert.deepEqual(
      proxy.getActiveCookieNames('https://api.blackstream.example.com'),
      ['bs_auth_bridge'],
    );

    // 2. Subsequent call carries cookie jar + tests 401 safe error diagnostic
    const startRes = await proxy.invokeApiFetch('https://api.blackstream.example.com', {
      path: '/api/streams/start',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Host-Secret': fakeHostSecret,
      },
      body: JSON.stringify({ title: 'Teste' }),
    });
    assert.equal(startRes.status, 401);
    assert.ok(capturedHeaders[1]['cookie']?.includes(`bs_auth_bridge=${fakeBridgeCookieVal}`));

    const snapBeforeLogout = diagnostics.getSnapshot({
      activeCookieNames: proxy.getActiveCookieNames('https://api.blackstream.example.com'),
    }) as {
      apiHost: string;
      lastSessionSync: { state: string; status: number };
      lastAuthFailure: { pathname: string; status: number; errorCode: string; apiHost: string };
      activeCookieNames: string[];
    };
    assert.equal(snapBeforeLogout.apiHost, 'api.blackstream.example.com');
    assert.equal(snapBeforeLogout.lastSessionSync.state, 'synced');
    assert.equal(snapBeforeLogout.lastAuthFailure.pathname, '/api/streams/start');
    assert.equal(snapBeforeLogout.lastAuthFailure.status, 401);
    assert.equal(snapBeforeLogout.lastAuthFailure.errorCode, 'auth-required');
    assert.deepEqual(snapBeforeLogout.activeCookieNames, ['bs_auth_bridge']);

    // 3. Logout clears Desktop cookie jar cleanly
    const logoutRes = await proxy.invokeApiFetch('https://api.blackstream.example.com', {
      path: '/api/auth/logout',
      method: 'POST',
    });
    assert.equal(logoutRes.status, 200);
    assert.deepEqual(proxy.getActiveCookieNames('https://api.blackstream.example.com'), []);

    // 4. SECURITY INVARIANT: Neither memory snapshot nor log file may contain ANY secret
    const snapshotRaw = JSON.stringify(diagnostics.getSnapshot());
    const logFileRaw = fs.readFileSync(logFilePath, 'utf8');
    for (const secret of [
      fakeJwt,
      'SUPER_SECRET_SIG_999',
      fakeBridgeCookieVal,
      fakeHostSecret,
      'query_secret_555',
    ]) {
      assert.equal(snapshotRaw.includes(secret), false, `Snapshot vazou segredo: ${secret}`);
      assert.equal(logFileRaw.includes(secret), false, `Arquivo de log vazou segredo: ${secret}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// CORREÇÃO 3 — Guard de Build Desktop para apiBaseUrl HTTPS de Produção
// ============================================================================

test('Etapa 1 / C3: verifyDesktopBuildConfig bloqueia builds Desktop sem apiBaseUrl HTTPS válida sem afetar o build do Site', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-build-guard-'));
  const manifestPath = path.join(tmpDir, verifyBuildConfigMod.MANIFEST_FILENAME);

  try {
    // 1. Manifesto ausente -> bloqueia
    const missingRes = verifyBuildConfigMod.validateDesktopRuntimeManifest(tmpDir);
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.code, 'manifest-missing');

    // 2. JSON inválido -> bloqueia
    fs.writeFileSync(manifestPath, '{invalid-json', 'utf8');
    const invalidJsonRes = verifyBuildConfigMod.validateDesktopRuntimeManifest(tmpDir);
    assert.equal(invalidJsonRes.ok, false);
    assert.equal(invalidJsonRes.code, 'manifest-invalid-json');

    // 3. apiBaseUrl: null -> bloqueia
    fs.writeFileSync(manifestPath, JSON.stringify({ apiBaseUrl: null }), 'utf8');
    const nullRes = verifyBuildConfigMod.validateDesktopRuntimeManifest(tmpDir);
    assert.equal(nullRes.ok, false);
    assert.equal(nullRes.code, 'api-url-missing');

    // 4. HTTP (não-HTTPS) -> bloqueia
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ apiBaseUrl: 'http://api.blackstream.example.com' }),
      'utf8',
    );
    const httpRes = verifyBuildConfigMod.validateDesktopRuntimeManifest(tmpDir);
    assert.equal(httpRes.ok, false);
    assert.equal(httpRes.code, 'api-url-not-https');

    // 5. Hosts locais (localhost / 127.0.0.1 / ::1 / .local) -> bloqueia
    for (const localUrl of [
      'https://localhost:3000',
      'https://127.0.0.1:8443',
      'https://[::1]:3000',
      'https://blackstream.local',
    ]) {
      fs.writeFileSync(manifestPath, JSON.stringify({ apiBaseUrl: localUrl }), 'utf8');
      const localRes = verifyBuildConfigMod.validateDesktopRuntimeManifest(tmpDir);
      assert.equal(localRes.ok, false, `Deve rejeitar URL local: ${localUrl}`);
      assert.equal(localRes.code, 'api-url-localhost');
    }

    // 6. URL HTTPS pública válida -> aprova
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ apiBaseUrl: 'https://api.blackstream.example.com' }),
      'utf8',
    );
    const validRes = verifyBuildConfigMod.validateDesktopRuntimeManifest(tmpDir);
    assert.equal(validRes.ok, true);
    assert.equal(validRes.code, 'ok');
    assert.equal(validRes.apiHost, 'api.blackstream.example.com');

    // 7. Verifica integração nos scripts Desktop do package.json sem alterar build Web/Site
    const pkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    assert.equal(pkg.scripts.build, 'vite build', 'Build padrão do Site deve permanecer inalterado');
    assert.equal(pkg.scripts['build:web'], 'vite build', 'Build Web deve permanecer inalterado');

    for (const scriptName of ['dist:win:dir', 'dist:win', 'dist:win:publish']) {
      const cmd = pkg.scripts[scriptName] || '';
      assert.ok(
        cmd.includes('npm run build && node scripts/verifyDesktopBuildConfig.cjs && electron-builder'),
        `Script ${scriptName} deve validar desktop-runtime.json antes do electron-builder`,
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
