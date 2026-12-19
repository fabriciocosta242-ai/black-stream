/**
 * BLACK STREAM — Electron Desktop Global Hotkey & Always-On-Top Overlay Process
 *
 * Provides OS-level globalShortcut registration for all customizable desktop
 * shortcuts and focusless always-on-top overlay windows (Floating Control Panel
 * & Mini Black) so hotkeys and HUDs work over games without stealing focus.
 */
const {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  powerSaveBlocker,
  protocol,
  screen,
  session,
  shell,
  Tray,
  utilityProcess,
} = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Main-process resilience (v1.0.7): prevent broken child-process stdio/IPC pipes
// (EPIPE / ERR_STREAM_DESTROYED / ECONNRESET) from triggering Electron's fatal JS error dialog.
const isBenignPipeError = (err) => {
  if (!err || typeof err !== 'object') return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toUpperCase();
  return (
    code === 'EPIPE' ||
    code === 'ERR_STREAM_DESTROYED' ||
    code === 'ERR_STREAM_WRITE_AFTER_END' ||
    code === 'ECONNRESET' ||
    msg.includes('WRITE EPIPE')
  );
};
if (process.stdout && typeof process.stdout.on === 'function') {
  process.stdout.on('error', (err) => {
    if (!isBenignPipeError(err)) {
      console.error('[BLACK STREAM] stdout error:', err);
    }
  });
}
if (process.stderr && typeof process.stderr.on === 'function') {
  process.stderr.on('error', (err) => {
    if (!isBenignPipeError(err)) {
      console.error('[BLACK STREAM] stderr error:', err);
    }
  });
}
process.on('uncaughtException', (err) => {
  if (isBenignPipeError(err)) {
    try {
      console.warn('[BLACK STREAM] Ignored benign broken-pipe error in main process:', err.message);
    } catch {
      // ignore closed console
    }
    return;
  }
  console.error('[BLACK STREAM] Uncaught exception in main process:', err);
});
const {
  extractProcessHint,
  resolveDesktopSourceWithRetries,
  withTimeout,
} = require('./windowMatcher.cjs');
const {
  APP_NAME,
  APP_USER_MODEL_ID,
  LOCAL_APP_ORIGIN,
  LOCAL_APP_SCHEME,
  buildProxyResponseHeaders,
  buildWindowUrl,
  isAllowedNavigationUrl,
  isAllowedOAuthExternalUrl,
  isDesktopFocusProtocolUrl,
  isOAuthProviderUrl,
  isSafeExternalUrl,
  parseDesktopOAuthCallbackUrl,
  resolveDesktopRuntimeConfig,
  resolveLocalDistFile,
  resolveMainWindowIconPath,
  resolveTrayIconPath,
  resolveWindowIconPath,
} = require('./runtimeConfig.cjs');
const { createDesktopUpdaterController } = require('./updater.cjs');
const {
  DEFAULT_DESKTOP_SETTINGS,
  applyDesktopLoginItemSettings,
  inspectWindowsStartupStatus,
  isMinimizedSecondInstanceArgv,
  loadDesktopSettings,
  resolveDesktopSettingsPath,
  sanitizeDesktopSettings,
  saveDesktopSettings,
  shouldHideToTrayOnClose,
  shouldLaunchHiddenToTray,
} = require('./desktopSettings.cjs');
const { buildTrayMenuTemplate, getTrayTooltip } = require('./trayController.cjs');
const {
  MINI_BLACK_DEFAULT_HEIGHT,
  MINI_BLACK_DEFAULT_WIDTH,
  MINI_BLACK_MIN_HEIGHT,
  MINI_BLACK_MIN_WIDTH,
  createMiniBlackWindowController,
} = require('./miniBlackWindowState.cjs');
const {
  DEFAULT_DESKTOP_PERFORMANCE_CONFIG,
  buildWindowsCaptureFeatureFlags,
  buildWindowsGpuLaunchConfig,
  extractLastGpuSummary,
  loadDesktopPerformanceConfig,
  mergeNativeVideoHardwareTelemetry,
  parseGpuTelemetry,
  resolveDesktopPerformanceConfigPath,
  saveDesktopPerformanceConfig,
  summarizeAppMetrics,
  summarizeDisplays,
} = require('./performanceTelemetry.cjs');
const {
  probeWindowsNativeVideoHardware,
} = require('../native/windows-video-accel/index.cjs');
const { validateDesktopGlobalAccelerator } = require('./globalShortcutGuard.cjs');
const { createDesktopOAuthLoopbackController } = require('./desktopOAuthServer.cjs');
const { createDesktopApiProxy } = require('./desktopApiProxy.cjs');
const {
  createDesktopDiagnosticsLogger,
  extractSafeHostname,
} = require('./desktopDiagnostics.cjs');
const {
  createDesktopProtocolLifecycle,
  createWindowForegroundController,
  registerDesktopProtocolClient,
} = require('./desktopWindowFocus.cjs');
const { createWindowsAudioService } = require('./windowsAudioService.cjs');
const {
  DESKTOP_PUBLIC_CONFIG_FILENAME,
  createDesktopPublicConfigController,
  injectDesktopPublicConfigIntoHtml,
} = require('./desktopPublicConfig.cjs');
const {
  ACTIVITY_STATES,
  WINDOW_POWER_STATES,
  createDesktopResourceController,
} = require('./desktopResourceManager.cjs');
const {
  createDesktopBroadcastTeardown,
} = require('./desktopBroadcastTeardown.cjs');

const DEFAULT_ACCELERATOR = 'F10';
const FAST_ENUM_TIMEOUT_MS = 2500;
const THUMBNAIL_ENUM_TIMEOUT_MS = 3500;
const IS_SMOKE_TEST =
  process.argv.includes('--smoke-test') ||
  String(process.env.BLACK_STREAM_SMOKE_TEST || '').trim() === '1';

// Register privileged local protocol BEFORE app.whenReady() so packaged dist/
// gets a fixed Secure Context origin (blackstream://app) with persistent
// localStorage, IndexedDB, WebRTC/getDisplayMedia, and clean /assets/* paths.
protocol.registerSchemesAsPrivileged([
  {
    scheme: LOCAL_APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

app.setName(APP_NAME);
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_USER_MODEL_ID);
}

// Enforce single desktop instance immediately (unless running an isolated smoke
// test) so a rejected second instance NEVER registers protocol/IPC handlers,
// touches disk/logs, parses argv, or creates any BrowserWindow.
const hasSingleInstanceLock = IS_SMOKE_TEST ? true : app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
  return;
}

const runtimeConfig = resolveDesktopRuntimeConfig({
  isPackaged: app.isPackaged,
  env: process.env,
  argv: process.argv,
  baseDir: __dirname,
});
// Main BrowserWindow & Windows Taskbar use Option 1 (window-icon.ico / .png);
// System Tray uses Option 5 adapted for small DPI sizes (tray-icon.ico / .png).
const WINDOW_ICON_PATH = resolveMainWindowIconPath(__dirname, process.platform);
const TRAY_ICON_PATH = resolveTrayIconPath(__dirname, process.platform);
const PRELOAD_ADDITIONAL_ARGS = runtimeConfig.apiBaseUrl
  ? [`--blackstream-api-url=${runtimeConfig.apiBaseUrl}`]
  : [];

const desktopDiagnostics = createDesktopDiagnosticsLogger({
  apiBaseUrl: runtimeConfig.apiBaseUrl,
});

const protocolRegistrationResult = registerDesktopProtocolClient(app, {
  scheme: LOCAL_APP_SCHEME,
  isPackaged: app.isPackaged,
  isSmokeTest: IS_SMOKE_TEST,
  platform: process.platform,
  execPath: process.execPath,
});
desktopDiagnostics.setProtocolRegistered(protocolRegistrationResult.registered);
desktopDiagnostics.record('runtime', 'startup-config', {
  mode: runtimeConfig.mode,
  isPackaged: app.isPackaged,
  platform: process.platform,
  apiHost: extractSafeHostname(runtimeConfig.apiBaseUrl),
  apiConfigured: Boolean(runtimeConfig.apiBaseUrl),
  protocolRegistered: protocolRegistrationResult.registered,
  protocolReason: protocolRegistrationResult.reason,
});

let desktopPerformanceConfigPath = null;
let desktopPerformanceConfig = { ...DEFAULT_DESKTOP_PERFORMANCE_CONFIG };
let launchedCaptureFlags = buildWindowsCaptureFeatureFlags('wgc');
let launchedGpuConfig = buildWindowsGpuLaunchConfig(DEFAULT_DESKTOP_PERFORMANCE_CONFIG);

try {
  desktopPerformanceConfigPath = resolveDesktopPerformanceConfigPath(
    app.getPath('userData'),
  );
  desktopPerformanceConfig = loadDesktopPerformanceConfig(
    desktopPerformanceConfigPath,
  );
} catch {
  desktopPerformanceConfig = { ...DEFAULT_DESKTOP_PERFORMANCE_CONFIG };
}

// Desktop v1.0.6: Do NOT apply global disable-background-timer-throttling /
// disable-renderer-backgrounding / disable-backgrounding-occluded-windows at boot.
// Those global flags kept idle/occluded windows compositing on the GPU while games
// like Fortnite ran in the foreground. Instead, electron/desktopResourceManager.cjs
// dynamically toggles webContents.setBackgroundThrottling(false) + powerSaveBlocker
// ONLY while broadcasting, watching, or displaying an active Mini Tela window.
// Prevent AudioContext / viewer <audio> from being silently suspended when streams
// are started or watched via Mini Black (F10) / Mini Tela (F9) IPC without a main-window click.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (process.platform === 'win32') {
  launchedCaptureFlags = buildWindowsCaptureFeatureFlags(
    desktopPerformanceConfig.captureEngine,
  );
  if (launchedCaptureFlags.enableFeatures.length > 0) {
    app.commandLine.appendSwitch(
      'enable-features',
      launchedCaptureFlags.enableFeatures.join(','),
    );
  }
  if (launchedCaptureFlags.disableFeatures.length > 0) {
    app.commandLine.appendSwitch(
      'disable-features',
      launchedCaptureFlags.disableFeatures.join(','),
    );
  }
  const hasDisableGpuFlag = process.argv.some((a) => a === '--disable-gpu');
  if (!hasDisableGpuFlag) {
    launchedGpuConfig = buildWindowsGpuLaunchConfig(desktopPerformanceConfig);
    for (const entry of launchedGpuConfig.switches) {
      if (Array.isArray(entry) && entry[0]) {
        if (entry[1] !== undefined) {
          app.commandLine.appendSwitch(entry[0], String(entry[1]));
        } else {
          app.commandLine.appendSwitch(entry[0]);
        }
      }
    }
    if (launchedGpuConfig.effectiveTargetMode !== 'cpu') {
      app.commandLine.appendSwitch('enable-gpu-rasterization');
      app.commandLine.appendSwitch('enable-zero-copy');
    }
  }
}

let mainWindow = null;
let overlayWindow = null;
let miniBlackWindow = null;
let nativeMiniTelaPipWindow = null;
let tray = null;
let activeAccelerator = null; // Legacy single-shortcut compat
const registeredAccelerators = new Map(); // actionId -> accelerator
let isQuitting = false;
let isBroadcastLive = false;
let livePowerSaveBlockerId = null;

function syncLivePowerSaveBlocker(active) {
  try {
    if (active) {
      if (
        livePowerSaveBlockerId === null ||
        !powerSaveBlocker.isStarted(livePowerSaveBlockerId)
      ) {
        livePowerSaveBlockerId = powerSaveBlocker.start('prevent-display-sleep');
      }
    } else if (livePowerSaveBlockerId !== null) {
      if (powerSaveBlocker.isStarted(livePowerSaveBlockerId)) {
        powerSaveBlocker.stop(livePowerSaveBlockerId);
      }
      livePowerSaveBlockerId = null;
    }
  } catch {
    // Ignore powerSaveBlocker errors on headless/unsupported hosts
  }
}

function applyDesktopResourcePolicy(policy) {
  syncLivePowerSaveBlocker(Boolean(policy.powerSaveBlockerActive));
  try {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
      mainWindow.webContents.setBackgroundThrottling(
        Boolean(policy.mainWindowBackgroundThrottling),
      );
      mainWindow.webContents.send('blackstream:desktop-power-state', policy);
    }
  } catch {
    // Ignore transient window teardown errors
  }
  try {
    if (miniBlackWindow && !miniBlackWindow.isDestroyed() && miniBlackWindow.webContents) {
      miniBlackWindow.webContents.setBackgroundThrottling(
        Boolean(policy.miniTelaBackgroundThrottling),
      );
      miniBlackWindow.webContents.send('blackstream:desktop-power-state', policy);
    }
  } catch {
    // Ignore transient window teardown errors
  }
  try {
    if (
      nativeMiniTelaPipWindow &&
      !nativeMiniTelaPipWindow.isDestroyed() &&
      nativeMiniTelaPipWindow.webContents
    ) {
      nativeMiniTelaPipWindow.webContents.setBackgroundThrottling(false);
    }
  } catch {
    // Ignore transient PiP teardown errors
  }
  try {
    if (overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.webContents) {
      overlayWindow.webContents.setBackgroundThrottling(
        Boolean(policy.overlayBackgroundThrottling),
      );
    }
  } catch {
    // Ignore transient window teardown errors
  }
}

const desktopResourceController = createDesktopResourceController({
  onPolicyChange: (policy) => {
    applyDesktopResourcePolicy(policy);
  },
});
let overlayVisible = false;
let miniBlackVisible = false;
let latestOverlayState = null;
let latestMiniBlackState = null;
let pendingDesktopSourceSelection = null;
let pendingOAuthCallbackPayload = null;
let desktopUpdater = null;
let desktopSettingsPath = null;
let desktopSettings = { ...DEFAULT_DESKTOP_SETTINGS };
let cachedGpuTelemetry = null;
let cachedGpuTelemetryAt = 0;

const windowFocusController = createWindowForegroundController({
  platform: process.platform,
});
const miniBlackWindowController = createMiniBlackWindowController();

const desktopApiProxy = createDesktopApiProxy({
  onDiagnostic: (category, eventName, details) => {
    desktopDiagnostics.record(category, eventName, details);
  },
});
const desktopBroadcastTeardown = createDesktopBroadcastTeardown({
  invokeApiFetch: (baseUrl, payload) => desktopApiProxy.invokeApiFetch(baseUrl, payload),
  getApiBaseUrl: () => runtimeConfig.apiBaseUrl,
  recordDiagnostic: (category, eventName, details) => {
    desktopDiagnostics.record(category, eventName, details);
  },
});
const desktopPublicConfig = createDesktopPublicConfigController({
  apiBaseUrl: runtimeConfig.apiBaseUrl,
  env: process.env,
  allowDefaultProductionFallback: app.isPackaged,
  onDiagnostic: (category, eventName, details) => {
    desktopDiagnostics.record(category, eventName, details);
  },
});
let desktopOAuthLoopback = null;

function broadcastUpdaterState(updaterState) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('blackstream:updater-state', updaterState);
    }
  } catch {
    // Ignore broadcast failure during window teardown
  }
}

function sendShellCommandToMain(command) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('blackstream:shell-command', command);
    }
  } catch {
    // Ignore send failure during teardown
  }
}

function showAndFocusMainWindow(targetView, reason = 'shell') {
  if (!app.isReady()) {
    protocolLifecycle.markPendingFocus(reason);
    return {
      ok: false,
      reason,
      deferred: true,
      wasMinimized: false,
      wasHidden: false,
      usedTopPulse: false,
      focused: false,
    };
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow({ forceShow: true });
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    const focusResult = windowFocusController.bringToForeground(mainWindow, app, {
      reason,
    });
    if (typeof targetView === 'string' && targetView.trim()) {
      sendShellCommandToMain({ type: 'navigate', view: targetView.trim() });
    }
    return focusResult;
  }
  return {
    ok: false,
    reason,
    deferred: false,
    wasMinimized: false,
    wasHidden: false,
    usedTopPulse: false,
    focused: false,
  };
}

function destroyTraySafely() {
  if (tray && !tray.isDestroyed()) {
    try {
      tray.destroy();
    } catch {
      // ignore
    }
  }
  tray = null;
}

function resolveTrayIconImage() {
  const candidates = [
    TRAY_ICON_PATH,
    resolveWindowIconPath(__dirname, process.platform),
    WINDOW_ICON_PATH,
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const img = nativeImage.createFromPath(candidate);
    if (!img.isEmpty()) {
      // Multi-resolution .ico on Windows natively supplies 16/24/32/48px layers for crisp DPI scaling;
      // only downscale fallback PNGs explicitly to 16x16 on Windows.
      if (process.platform === 'win32' && !candidate.toLowerCase().endsWith('.ico')) {
        return img.resize({ width: 16, height: 16, quality: 'best' });
      }
      return img;
    }
  }
  return nativeImage.createEmpty();
}

function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const hotkeyLabel =
    (latestOverlayState && typeof latestOverlayState.hotkeyLabel === 'string'
      ? latestOverlayState.hotkeyLabel
      : registeredAccelerators.get('floatingPanelToggle')) || DEFAULT_ACCELERATOR;

  tray.setToolTip(getTrayTooltip(isBroadcastLive));
  const template = buildTrayMenuTemplate({
    isLive: isBroadcastLive,
    overlayVisible,
    hotkeyLabel,
    handlers: {
      onOpenApp: () => showAndFocusMainWindow(),
      onToggleOverlay: () => {
        if (overlayVisible) {
          hideOverlayWindow();
        } else {
          showOverlayWindow();
        }
      },
      onStartStream: () => {
        showAndFocusMainWindow('broadcast');
        sendShellCommandToMain({ type: 'start-stream' });
      },
      onStopStream: () => {
        sendShellCommandToMain({ type: 'stop-stream' });
      },
      onOpenSettings: () => {
        showAndFocusMainWindow('settings');
      },
      onQuit: () => {
        isQuitting = true;
        destroyTraySafely();
        app.quit();
      },
    },
  });
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function ensureSystemTray() {
  if (IS_SMOKE_TEST) return null;
  if (tray && !tray.isDestroyed()) {
    refreshTrayMenu();
    return tray;
  }
  try {
    tray = new Tray(resolveTrayIconImage());
    tray.setToolTip(getTrayTooltip(isBroadcastLive));
    tray.on('click', () => {
      showAndFocusMainWindow();
    });
    tray.on('double-click', () => {
      showAndFocusMainWindow();
    });
    refreshTrayMenu();
  } catch (err) {
    console.warn('[BLACK STREAM] Não foi possível inicializar o ícone da bandeja:', err);
    tray = null;
  }
  return tray;
}

function prepareAppForUpdateRestart() {
  isQuitting = true;
  destroyTraySafely();
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.removeAllListeners('close');
    overlayWindow.destroy();
    overlayWindow = null;
  }
  if (miniBlackWindow && !miniBlackWindow.isDestroyed()) {
    miniBlackWindow.removeAllListeners('close');
    miniBlackWindow.destroy();
    miniBlackWindow = null;
  }
  if (nativeMiniTelaPipWindow && !nativeMiniTelaPipWindow.isDestroyed()) {
    nativeMiniTelaPipWindow.removeAllListeners('close');
    nativeMiniTelaPipWindow.destroy();
    nativeMiniTelaPipWindow = null;
  }
}

function ensureDesktopUpdater() {
  if (desktopUpdater) return desktopUpdater;
  desktopUpdater = createDesktopUpdaterController({
    isPackaged: app.isPackaged,
    platform: process.platform,
    currentVersion: app.getVersion(),
    resourcesPath: process.resourcesPath || '',
    updateFeedUrl: runtimeConfig.updateFeedUrl || '',
    enableGithubApiFallback: true,
    downloadDir: path.join(app.getPath('temp'), 'black-stream-updates'),
    onStateChange: broadcastUpdaterState,
    onBeforeInstallQuit: prepareAppForUpdateRestart,
    onQuitAfterExternalInstaller: () => {
      setTimeout(() => {
        app.quit();
      }, 250);
    },
    onOpenExternalUrl: (url) => {
      if (isSafeExternalUrl(url)) {
        void shell.openExternal(url);
      }
    },
  });
  desktopUpdater.init();
  return desktopUpdater;
}

const recentOAuthCallbackCodes = new Map();
const OAUTH_CODE_DEDUP_TTL_MS = 2 * 60 * 1000;

function isDuplicateOAuthCode(code) {
  if (!code) return false;
  const now = Date.now();
  for (const [seenCode, seenAt] of recentOAuthCallbackCodes.entries()) {
    if (now - seenAt > OAUTH_CODE_DEDUP_TTL_MS) {
      recentOAuthCallbackCodes.delete(seenCode);
    }
  }
  if (recentOAuthCallbackCodes.has(code)) {
    return true;
  }
  recentOAuthCallbackCodes.set(code, now);
  return false;
}

function dispatchDesktopOAuthCallback(payload) {
  if (!payload) return;
  if (payload.code && isDuplicateOAuthCode(payload.code)) {
    const focusRes = showAndFocusMainWindow(undefined, 'oauth-callback-duplicate');
    desktopDiagnostics.record('oauth', 'window-focus', {
      source: payload.source || 'protocol',
      result: focusRes.focused ? 'focused' : 'shown',
      duplicate: true,
      wasMinimized: focusRes.wasMinimized,
      wasHidden: focusRes.wasHidden,
      usedTopPulse: focusRes.usedTopPulse,
    });
    return;
  }
  // Keep payload queued until renderer explicitly consumes or acknowledges it
  // so cold-start / mounting race conditions never drop the Google OAuth code.
  pendingOAuthCallbackPayload = payload;
  desktopDiagnostics.record('oauth', 'callback-dispatched', {
    source: payload.source || 'protocol',
    hasCode: Boolean(payload.code),
    hasError: Boolean(payload.error),
    errorCode: payload.error || null,
  });

  const focusRes = showAndFocusMainWindow(undefined, 'oauth-callback');
  desktopDiagnostics.record('oauth', 'window-focus', {
    source: payload.source || 'protocol',
    result: focusRes.focused ? 'focused' : 'shown',
    wasMinimized: focusRes.wasMinimized,
    wasHidden: focusRes.wasHidden,
    usedTopPulse: focusRes.usedTopPulse,
  });

  if (
    mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainWindow.webContents.isLoading()
  ) {
    mainWindow.webContents.send('blackstream:oauth-callback', payload);
  }
}

desktopOAuthLoopback = createDesktopOAuthLoopbackController({
  onCallback: (payload) => {
    dispatchDesktopOAuthCallback(payload);
  },
  onFocusRequest: (meta) => {
    const source = (meta && meta.source) || 'loopback-focus';
    const focusRes = showAndFocusMainWindow(undefined, source);
    desktopDiagnostics.record('oauth', 'window-focus', {
      source,
      result: focusRes.focused ? 'focused' : 'shown',
      wasMinimized: focusRes.wasMinimized,
      wasHidden: focusRes.wasHidden,
      usedTopPulse: focusRes.usedTopPulse,
    });
  },
  onDiagnostic: (eventName, details) => {
    desktopDiagnostics.record('oauth', eventName, details);
  },
});

const protocolLifecycle = createDesktopProtocolLifecycle({
  parseOAuthCallbackUrl: parseDesktopOAuthCallbackUrl,
  isFocusProtocolUrl: isDesktopFocusProtocolUrl,
  isAppReady: () => app.isReady(),
  hasSingleInstanceLock: () => hasSingleInstanceLock,
  onDispatchOAuthCallback: (payload) => {
    dispatchDesktopOAuthCallback(payload);
  },
  onFocusWindow: (reason) => {
    const focusRes = showAndFocusMainWindow(undefined, reason);
    desktopDiagnostics.record('oauth', 'window-focus', {
      source: reason,
      result: focusRes.focused ? 'focused' : 'shown',
      deferred: Boolean(focusRes.deferred),
      wasMinimized: focusRes.wasMinimized,
      wasHidden: focusRes.wasHidden,
      usedTopPulse: focusRes.usedTopPulse,
    });
  },
});

function handleIncomingProtocolUrl(rawUrl) {
  return protocolLifecycle.handleProtocolUrl(rawUrl).handled;
}

// Capture any blackstream:// URL supplied on cold start without creating a
// BrowserWindow before app.whenReady(). Pending actions flush once ready.
protocolLifecycle.handleArgv(process.argv);

function buildAppUrl(queryKey, queryValue) {
  return buildWindowUrl(runtimeConfig.appUrl, queryKey, queryValue);
}

function buildMissingDistHtml(expectedPath) {
  const safePath = String(expectedPath || 'dist/index.html').replace(/[<>&"]/g, '');
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>BLACK STREAM</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #060608; color: #f7f7f8; font-family: system-ui, -apple-system, sans-serif; }
    main { max-width: 520px; padding: 28px; border-radius: 16px; border: 1px solid rgba(220,38,38,.35); background: #0e090b; }
    h1 { margin: 0 0 10px; font-size: 20px; color: #ef4444; }
    p { margin: 8px 0; line-height: 1.5; color: #d4d4d8; font-size: 14px; }
    code { background: #18181b; padding: 2px 6px; border-radius: 6px; color: #fafafa; }
  </style>
</head>
<body>
  <main>
    <h1>BLACK STREAM — Build local não encontrado</h1>
    <p>O bundle de produção (<code>dist/index.html</code>) não foi localizado em <code>${safePath}</code>.</p>
    <p>Execute <code>npm run build</code> antes de iniciar no modo desktop local ou gere o instalador com <code>npm run dist:win</code>.</p>
  </main>
</body>
</html>`;
}

function setupLocalDistProtocol() {
  if (!runtimeConfig.useLocalProtocol) return;

  protocol.handle(LOCAL_APP_SCHEME, async (request) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(request.url);
    } catch {
      return new Response('Bad Request', { status: 400 });
    }

    const resolved = resolveLocalDistFile(runtimeConfig.distDir, parsedUrl.pathname);

    if (resolved.kind === 'api') {
      return desktopApiProxy.handleProtocolApiRequest(
        runtimeConfig.apiBaseUrl,
        request,
        parsedUrl,
      );
    }

    if (resolved.kind === 'missing-dist') {
      return new Response(buildMissingDistHtml(resolved.expectedIndexPath), {
        status: 503,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        },
      });
    }

    if (resolved.kind !== 'file') {
      return new Response('Not Found', { status: resolved.status || 404 });
    }

    try {
      const isHtmlFile =
        path.extname(resolved.filePath).toLowerCase() === '.html';
      if (isHtmlFile) {
        if (!IS_SMOKE_TEST) {
          await desktopPublicConfig.ensureLoaded({ timeoutMs: 4500 });
        }
        const rawHtml = await fs.promises.readFile(resolved.filePath, 'utf8');
        const hydratedHtml = injectDesktopPublicConfigIntoHtml(
          rawHtml,
          desktopPublicConfig.getPublicConfig(),
        );
        return new Response(hydratedHtml, {
          status: 200,
          headers: {
            'content-type': resolved.contentType,
            'cache-control': resolved.cacheControl || 'no-store',
          },
        });
      }
      const data = await fs.promises.readFile(resolved.filePath);
      return new Response(data, {
        status: 200,
        headers: {
          'content-type': resolved.contentType,
          'cache-control': resolved.cacheControl || 'no-store',
        },
      });
    } catch {
      return new Response('Not Found', { status: 404 });
    }
  });
}

function isInternalBlackStreamWindow(src) {
  const overlayMediaId =
    overlayWindow && !overlayWindow.isDestroyed()
      ? overlayWindow.getMediaSourceId()
      : null;
  const miniBlackMediaId =
    miniBlackWindow && !miniBlackWindow.isDestroyed()
      ? miniBlackWindow.getMediaSourceId()
      : null;
  const nativePipMediaId =
    nativeMiniTelaPipWindow && !nativeMiniTelaPipWindow.isDestroyed()
      ? nativeMiniTelaPipWindow.getMediaSourceId()
      : null;
  if (overlayMediaId && src.id === overlayMediaId) return true;
  if (miniBlackMediaId && src.id === miniBlackMediaId) return true;
  if (nativePipMediaId && src.id === nativePipMediaId) return true;
  if (src.name === 'BLACK STREAM Overlay Control') return true;
  if (src.name === 'BLACK STREAM Mini Black') return true;
  if (src.name === 'BLACK STREAM Mini Tela') return true;
  if (src.name === 'BLACK STREAM — Mini Tela') return true;
  return false;
}

let overlayCustomPosition = null;
let suppressOverlayMoveCapture = false;

function positionOverlayOnRight(win) {
  if (!win || win.isDestroyed()) return;
  const display = screen.getPrimaryDisplay();
  const { x, y, width, height } = display.workArea;
  const panelWidth = 356;
  const panelHeight = Math.min(680, Math.max(540, height - 32));
  let posX = Math.round(x + width - panelWidth - 16);
  let posY = Math.round(y + Math.max(16, (height - panelHeight) / 2));

  if (
    overlayCustomPosition &&
    Number.isFinite(overlayCustomPosition.x) &&
    Number.isFinite(overlayCustomPosition.y)
  ) {
    let targetArea = display.workArea;
    try {
      const matched = screen.getDisplayNearestPoint({
        x: Math.round(overlayCustomPosition.x),
        y: Math.round(overlayCustomPosition.y),
      });
      if (matched && matched.workArea) {
        targetArea = matched.workArea;
      }
    } catch {
      targetArea = display.workArea;
    }
    const maxX = targetArea.x + Math.max(0, targetArea.width - panelWidth);
    const maxY = targetArea.y + Math.max(0, targetArea.height - panelHeight);
    posX = Math.round(Math.min(maxX, Math.max(targetArea.x, overlayCustomPosition.x)));
    posY = Math.round(Math.min(maxY, Math.max(targetArea.y, overlayCustomPosition.y)));
  }

  suppressOverlayMoveCapture = true;
  try {
    win.setBounds({ x: posX, y: posY, width: panelWidth, height: panelHeight });
  } finally {
    suppressOverlayMoveCapture = false;
  }
}

function getMiniBlackDisplayWorkArea(win) {
  try {
    if (win && !win.isDestroyed()) {
      const bounds = win.getBounds();
      if (bounds && bounds.width > 0 && bounds.height > 0) {
        const display = screen.getDisplayMatching(bounds);
        if (display && display.workArea) {
          return display.workArea;
        }
      }
    }
  } catch {
    // Fallback to primary display
  }
  return screen.getPrimaryDisplay().workArea;
}

let miniBlackResizeBroadcastTimer = null;

function broadcastMiniBlackWindowState() {
  let bounds = null;
  let scaleFactor = 1;
  try {
    if (miniBlackWindow && !miniBlackWindow.isDestroyed()) {
      const b = miniBlackWindow.getBounds();
      if (b && b.width > 0 && b.height > 0) {
        bounds = { width: b.width, height: b.height };
        const disp = screen.getDisplayMatching(b);
        if (disp && Number.isFinite(disp.scaleFactor) && disp.scaleFactor > 0) {
          scaleFactor = disp.scaleFactor;
        }
      }
    }
  } catch {
    // Ignore bounds inspection error
  }
  const payload = {
    visible: miniBlackVisible,
    windowMode: miniBlackWindowController.getMode(),
    ...(bounds ? { bounds } : {}),
    scaleFactor,
  };
  try {
    if (miniBlackWindow && !miniBlackWindow.isDestroyed()) {
      miniBlackWindow.webContents.send('blackstream:mini-black-window-state', payload);
    }
  } catch {
    // Ignore teardown send errors
  }
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('blackstream:mini-black-window-state', payload);
    }
  } catch {
    // Ignore teardown send errors
  }
}

function positionMiniBlackCorner(win) {
  if (!win || win.isDestroyed()) return;
  const workArea = getMiniBlackDisplayWorkArea(win);
  const targetBounds = miniBlackWindowController.resolveShowBounds(workArea);
  miniBlackWindowController.setSuppressBoundsCapture(true);
  try {
    win.setBounds(targetBounds);
  } finally {
    miniBlackWindowController.setSuppressBoundsCapture(false);
  }
}

function createMainWindow(options = {}) {
  if (!app.isReady()) {
    return null;
  }
  const launchHidden =
    !options.forceShow &&
    !IS_SMOKE_TEST &&
    shouldLaunchHiddenToTray(process.argv, desktopSettings);

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: APP_NAME,
    ...(WINDOW_ICON_PATH ? { icon: WINDOW_ICON_PATH } : {}),
    backgroundColor: '#060608',
    autoHideMenuBar: true,
    show: !IS_SMOKE_TEST && !launchHidden,
    paintWhenInitiallyHidden: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: PRELOAD_ADDITIONAL_ARGS,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: true,
    },
  });

  desktopResourceController.update({
    mainWindowPowerState: launchHidden
      ? WINDOW_POWER_STATES.HIDDEN
      : WINDOW_POWER_STATES.ACTIVE,
  });

  if (launchHidden) {
    desktopDiagnostics.record('runtime', 'startup-hidden-to-tray', {
      startMinimizedSetting: Boolean(desktopSettings.startMinimized),
      hasStartupArg: process.argv.includes('--startup'),
      hasStartMinimizedArg: process.argv.includes('--start-minimized'),
      trayActive: Boolean(tray && !tray.isDestroyed()),
    });
  }

  mainWindow.webContents.on('did-finish-load', () => {
    if (pendingOAuthCallbackPayload && mainWindow && !mainWindow.isDestroyed()) {
      // Do NOT clear pendingOAuthCallbackPayload here; renderer clears it via
      // consumePendingDesktopOAuthCallback() or ackDesktopOAuthCallback() once mounted.
      mainWindow.webContents.send(
        'blackstream:oauth-callback',
        pendingOAuthCallbackPayload,
      );
    }
    if (desktopUpdater && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('blackstream:updater-state', desktopUpdater.getState());
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      const currentPolicy = desktopResourceController.getPolicy();
      mainWindow.webContents.setBackgroundThrottling(
        Boolean(currentPolicy.mainWindowBackgroundThrottling),
      );
      mainWindow.webContents.send('blackstream:desktop-power-state', currentPolicy);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    // Desktop Windows ONLY: Real zero-re-encode Mini Tela (F9) Picture-in-Picture window.
    // Shares the same renderer MediaStreamTrack directly with <video> — ZERO canvas capture,
    // ZERO JPEG encoding, ZERO IPC frame copying, and ZERO duplicate WebRTC connection.
    if (frameName === 'blackstream-mini-tela') {
      const display = screen.getPrimaryDisplay();
      const area = display?.workArea || { x: 0, y: 0, width: 1280, height: 720 };
      const savedBounds =
        typeof miniBlackWindowController?.getCustomBounds === 'function'
          ? miniBlackWindowController.getCustomBounds()
          : null;
      const pipWidth = Math.max(
        320,
        Math.min(1280, Math.round(savedBounds?.width || 480)),
      );
      const pipHeight = Math.max(
        200,
        Math.min(800, Math.round(savedBounds?.height || 310)),
      );
      const pipX = Number.isFinite(savedBounds?.x)
        ? Math.round(savedBounds.x)
        : Math.round(area.x + area.width - pipWidth - 20);
      const pipY = Number.isFinite(savedBounds?.y)
        ? Math.round(savedBounds.y)
        : Math.round(area.y + area.height - pipHeight - 20);

      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          title: 'BLACK STREAM — Mini Tela',
          ...(WINDOW_ICON_PATH ? { icon: WINDOW_ICON_PATH } : {}),
          x: pipX,
          y: pipY,
          width: pipWidth,
          height: pipHeight,
          minWidth: 320,
          minHeight: 200,
          frame: false,
          alwaysOnTop: true,
          resizable: true,
          minimizable: true,
          maximizable: true,
          fullscreenable: true,
          autoHideMenuBar: true,
          backgroundColor: '#060608',
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false,
          },
        },
      };
    }

    if (!url || url === 'about:blank' || isOAuthProviderUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          ...(WINDOW_ICON_PATH ? { icon: WINDOW_ICON_PATH } : {}),
          autoHideMenuBar: true,
          backgroundColor: '#060608',
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
          },
        },
      };
    }
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-create-window', (childWindow, details) => {
    if (details?.frameName !== 'blackstream-mini-tela') return;
    if (
      nativeMiniTelaPipWindow &&
      nativeMiniTelaPipWindow !== childWindow &&
      !nativeMiniTelaPipWindow.isDestroyed()
    ) {
      try {
        nativeMiniTelaPipWindow.close();
      } catch {
        // ignore stale PiP teardown error
      }
    }
    nativeMiniTelaPipWindow = childWindow;
    try {
      childWindow.setAlwaysOnTop(true, 'screen-saver', 1);
      if (typeof childWindow.setVisibleOnAllWorkspaces === 'function') {
        childWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      }
      if (childWindow.webContents && !childWindow.webContents.isDestroyed()) {
        childWindow.webContents.setBackgroundThrottling(false);
      }
    } catch {
      // ignore platform-specific always-on-top limitation
    }
    desktopResourceController.update({
      miniTelaVisible: true,
      miniTelaPlaying: true,
    });

    const savePipBounds = () => {
      if (!childWindow || childWindow.isDestroyed()) return;
      if (childWindow.isMinimized() || childWindow.isMaximized() || childWindow.isFullScreen()) {
        return;
      }
      try {
        if (typeof miniBlackWindowController?.saveCustomBounds === 'function') {
          miniBlackWindowController.saveCustomBounds(childWindow.getBounds());
        }
      } catch {
        // ignore
      }
    };
    childWindow.on('moved', savePipBounds);
    childWindow.on('resized', savePipBounds);
    childWindow.on('closed', () => {
      if (nativeMiniTelaPipWindow === childWindow) {
        nativeMiniTelaPipWindow = null;
      }
      const fallbackMiniVisible = Boolean(
        miniBlackWindow && !miniBlackWindow.isDestroyed() && miniBlackWindow.isVisible(),
      );
      desktopResourceController.update({
        miniTelaVisible: fallbackMiniVisible,
        miniTelaPlaying: fallbackMiniVisible,
      });
    });
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedNavigationUrl(targetUrl, runtimeConfig.origin)) {
      event.preventDefault();
      if (isSafeExternalUrl(targetUrl)) {
        void shell.openExternal(targetUrl);
      }
    }
  });

  mainWindow.loadURL(runtimeConfig.appUrl);

  mainWindow.on('focus', () => {
    if (mainWindow && !mainWindow.isDestroyed() && typeof mainWindow.flashFrame === 'function') {
      try {
        mainWindow.flashFrame(false);
      } catch {
        // ignore
      }
    }
    desktopResourceController.update({
      mainWindowPowerState: WINDOW_POWER_STATES.ACTIVE,
    });
  });

  mainWindow.on('blur', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isVisible() || mainWindow.isMinimized()) {
      desktopResourceController.update({
        mainWindowPowerState: WINDOW_POWER_STATES.HIDDEN,
      });
    } else {
      desktopResourceController.update({
        mainWindowPowerState: WINDOW_POWER_STATES.UNFOCUSED,
      });
    }
  });

  mainWindow.on('show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    desktopResourceController.update({
      mainWindowPowerState: mainWindow.isFocused()
        ? WINDOW_POWER_STATES.ACTIVE
        : WINDOW_POWER_STATES.UNFOCUSED,
    });
  });

  mainWindow.on('restore', () => {
    desktopResourceController.update({
      mainWindowPowerState: WINDOW_POWER_STATES.ACTIVE,
    });
  });

  mainWindow.on('hide', () => {
    desktopResourceController.update({
      mainWindowPowerState: WINDOW_POWER_STATES.HIDDEN,
    });
  });

  mainWindow.on('minimize', (event) => {
    desktopResourceController.update({
      mainWindowPowerState: WINDOW_POWER_STATES.HIDDEN,
    });
    if (!isQuitting && desktopSettings.minimizeToTray && tray && !tray.isDestroyed()) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('close', (event) => {
    if (
      tray &&
      !tray.isDestroyed() &&
      shouldHideToTrayOnClose({
        isQuitting,
        isBroadcastLive,
        settings: desktopSettings,
      })
    ) {
      event.preventDefault();
      mainWindow.hide();
      return;
    }
    isQuitting = true;
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.destroy();
    }
    overlayWindow = null;
    if (miniBlackWindow && !miniBlackWindow.isDestroyed()) {
      miniBlackWindow.destroy();
    }
    miniBlackWindow = null;
  });
}

function ensureOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    return overlayWindow;
  }

  overlayWindow = new BrowserWindow({
    width: 356,
    height: 640,
    title: 'BLACK STREAM Mini Black',
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: PRELOAD_ADDITIONAL_ARGS,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  overlayWindow.setAlwaysOnTop(true, 'screen-saver', 1);
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  positionOverlayOnRight(overlayWindow);
  overlayWindow.loadURL(buildAppUrl('electronOverlay', '1'));
  overlayWindow.webContents.on('did-finish-load', () => {
    if (latestOverlayState && overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.webContents.send('blackstream:overlay-state', latestOverlayState);
    }
  });

  overlayWindow.on('move', () => {
    if (suppressOverlayMoveCapture || !overlayWindow || overlayWindow.isDestroyed()) return;
    try {
      const b = overlayWindow.getBounds();
      if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) {
        overlayCustomPosition = { x: b.x, y: b.y };
      }
    } catch {
      // Ignore transient bounds read errors
    }
  });

  // Never destroy the overlay window when hidden/closed unless quitting
  overlayWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hideOverlayWindow();
    }
  });

  return overlayWindow;
}

function ensureMiniBlackWindow() {
  if (miniBlackWindow && !miniBlackWindow.isDestroyed()) {
    return miniBlackWindow;
  }

  miniBlackWindow = new BrowserWindow({
    width: MINI_BLACK_DEFAULT_WIDTH,
    height: MINI_BLACK_DEFAULT_HEIGHT,
    minWidth: MINI_BLACK_MIN_WIDTH,
    minHeight: MINI_BLACK_MIN_HEIGHT,
    title: 'BLACK STREAM Mini Tela',
    ...(WINDOW_ICON_PATH ? { icon: WINDOW_ICON_PATH } : {}),
    frame: false,
    transparent: false,
    resizable: true,
    minimizable: true,
    maximizable: true,
    fullscreenable: true,
    skipTaskbar: false,
    alwaysOnTop: true,
    focusable: true,
    show: false,
    backgroundColor: '#060608',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: PRELOAD_ADDITIONAL_ARGS,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  miniBlackWindow.setAlwaysOnTop(true, 'screen-saver', 1);
  miniBlackWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  positionMiniBlackCorner(miniBlackWindow);
  miniBlackWindow.loadURL(buildAppUrl('electronMiniBlack', '1'));
  miniBlackWindow.webContents.on('did-finish-load', () => {
    if (latestMiniBlackState && miniBlackWindow && !miniBlackWindow.isDestroyed()) {
      miniBlackWindow.webContents.send('blackstream:mini-black-state', latestMiniBlackState);
    }
    if (miniBlackWindow && !miniBlackWindow.isDestroyed()) {
      miniBlackWindow.webContents.setBackgroundThrottling(!miniBlackVisible);
    }
    broadcastMiniBlackWindowState();
  });

  const captureUserBounds = () => {
    if (!miniBlackVisible || !miniBlackWindow || miniBlackWindow.isDestroyed()) return;
    if (miniBlackWindow.isFullScreen() || miniBlackWindow.isMinimized()) return;
    miniBlackWindowController.recordBounds(
      miniBlackWindow.getBounds(),
      getMiniBlackDisplayWorkArea(miniBlackWindow),
    );
  };
  miniBlackWindow.on('move', captureUserBounds);
  miniBlackWindow.on('resize', () => {
    captureUserBounds();
    if (miniBlackResizeBroadcastTimer) {
      clearTimeout(miniBlackResizeBroadcastTimer);
    }
    miniBlackResizeBroadcastTimer = setTimeout(() => {
      miniBlackResizeBroadcastTimer = null;
      broadcastMiniBlackWindowState();
    }, 90);
  });

  miniBlackWindow.on('enter-full-screen', () => {
    miniBlackWindowController.syncExternalFullscreenChange(true);
    if (miniBlackWindow && !miniBlackWindow.isDestroyed()) {
      miniBlackWindow.setAlwaysOnTop(false);
    }
    broadcastMiniBlackWindowState();
  });

  miniBlackWindow.on('leave-full-screen', () => {
    miniBlackWindowController.syncExternalFullscreenChange(false);
    if (miniBlackWindow && !miniBlackWindow.isDestroyed()) {
      miniBlackWindow.setAlwaysOnTop(true, 'screen-saver', 1);
    }
    broadcastMiniBlackWindowState();
  });

  miniBlackWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hideMiniBlackWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('blackstream:mini-black-command', { type: 'close' });
      }
    }
  });

  return miniBlackWindow;
}

function showOverlayWindow() {
  const win = ensureOverlayWindow();
  positionOverlayOnRight(win);
  win.setAlwaysOnTop(true, 'screen-saver', 1);
  win.showInactive();
  overlayVisible = true;
  desktopResourceController.update({ overlayVisible: true });
  refreshTrayMenu();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('blackstream:overlay-visibility', true);
  }
}

function hideOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.hide();
  }
  overlayVisible = false;
  desktopResourceController.update({ overlayVisible: false });
  refreshTrayMenu();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('blackstream:overlay-visibility', false);
  }
}

function showMiniBlackWindow(options = {}) {
  const win = ensureMiniBlackWindow();
  const wasVisible = miniBlackVisible;
  if (!wasVisible) {
    positionMiniBlackCorner(win);
  }
  if (!win.isFullScreen()) {
    win.setAlwaysOnTop(true, 'screen-saver', 1);
  }
  if (!wasVisible) {
    if (options.focus === false) {
      win.showInactive();
    } else {
      win.show();
      win.focus();
    }
  } else if (options.focus === true) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  miniBlackVisible = true;
  desktopResourceController.update({
    miniTelaVisible: true,
    miniTelaPlaying: Boolean(
      latestMiniBlackState &&
        latestMiniBlackState.hasWatchSession &&
        !latestMiniBlackState.localPaused,
    ),
  });
  if (win && !win.isDestroyed() && win.webContents) {
    win.webContents.setBackgroundThrottling(false);
  }
  broadcastMiniBlackWindowState();
}

function hideMiniBlackWindow() {
  const prep = miniBlackWindowController.prepareHide();
  if (miniBlackWindow && !miniBlackWindow.isDestroyed()) {
    // Release alwaysOnTop BEFORE exiting fullscreen/hiding so Windows never traps Z-order
    // or blocks mainWindow foreground restoration.
    try {
      miniBlackWindow.setAlwaysOnTop(false);
    } catch {
      // ignore
    }
    if (prep.wasFullscreen || miniBlackWindow.isFullScreen()) {
      try {
        miniBlackWindow.setFullScreen(false);
      } catch {
        // ignore fullscreen exit error during hide
      }
    }
    try {
      miniBlackWindow.hide();
    } catch {
      // ignore
    }
    if (miniBlackWindow.webContents && !miniBlackWindow.webContents.isDestroyed()) {
      miniBlackWindow.webContents.setBackgroundThrottling(true);
    }
  }
  miniBlackVisible = false;
  miniBlackInFlightFrames.clear();
  lastMiniBlackBinaryForwardAt = 0;
  desktopResourceController.update({
    miniTelaVisible: false,
    miniTelaPlaying: false,
  });
  broadcastMiniBlackWindowState();
}

function toggleOverlayFromShortcut() {
  if (overlayVisible) {
    hideOverlayWindow();
  } else {
    showOverlayWindow();
  }
}

function unregisterAllManagedShortcuts() {
  for (const acc of registeredAccelerators.values()) {
    try {
      globalShortcut.unregister(acc);
    } catch {
      // ignore
    }
  }
  registeredAccelerators.clear();
  if (activeAccelerator) {
    try {
      globalShortcut.unregister(activeAccelerator);
    } catch {
      // ignore
    }
    activeAccelerator = null;
  }
}

const lastGlobalShortcutTriggerAt = new Map();
const GLOBAL_SHORTCUT_DEBOUNCE_MS = 160;

function handleManagedShortcutAction(actionId) {
  const now = Date.now();
  const prevAt = lastGlobalShortcutTriggerAt.get(actionId) || 0;
  if (now - prevAt < GLOBAL_SHORTCUT_DEBOUNCE_MS) {
    return;
  }
  lastGlobalShortcutTriggerAt.set(actionId, now);

  if (actionId === 'floatingPanelToggle') {
    // Toggle ONLY the single independent Electron Mini Black (F10) window.
    // showOverlayWindow / hideOverlayWindow already broadcasts `blackstream:overlay-visibility`
    // to mainWindow — do NOT emit a second legacy trigger event.
    if (overlayVisible) {
      hideOverlayWindow();
    } else {
      showOverlayWindow();
    }
    return;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('blackstream:global-shortcut-triggered', actionId);
  }
}

function syncGlobalShortcuts(items) {
  unregisterAllManagedShortcuts();

  const list = Array.isArray(items) ? items : [];
  const results = {};

  for (const item of list) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    const accelerator =
      typeof item?.accelerator === 'string' ? item.accelerator.trim() : '';
    if (!id || !accelerator) continue;

    // Enforce OS-level global shortcut safety guard: NEVER steal plain typing keys
    // (I, P, M, A-Z, 0-9, etc.) or Shift+<printable> from Windows applications.
    const safetyCheck = validateDesktopGlobalAccelerator(accelerator);
    if (!safetyCheck.safe) {
      results[id] = {
        id,
        ok: false,
        accelerator,
        error:
          safetyCheck.reason ||
          `Atalho "${accelerator}" não pode ser registrado globalmente no Windows.`,
      };
      continue;
    }

    // Avoid duplicate accelerator registration inside our own map
    let duplicateOf = null;
    for (const [existingId, existingAcc] of registeredAccelerators.entries()) {
      if (existingAcc.toLowerCase() === accelerator.toLowerCase()) {
        duplicateOf = existingId;
        break;
      }
    }
    if (duplicateOf) {
      results[id] = {
        id,
        ok: false,
        accelerator,
        error: `Atalho "${accelerator}" duplicado com outra ação (${duplicateOf}).`,
      };
      continue;
    }

    try {
      const ok = globalShortcut.register(accelerator, () => {
        handleManagedShortcutAction(id);
      });
      if (!ok) {
        results[id] = {
          id,
          ok: false,
          accelerator,
          error: `O atalho global "${accelerator}" já está reservado por outro programa ou pelo sistema.`,
        };
      } else {
        registeredAccelerators.set(id, accelerator);
        results[id] = { id, ok: true, accelerator };
      }
    } catch (err) {
      results[id] = {
        id,
        ok: false,
        accelerator,
        error:
          err instanceof Error
            ? err.message
            : `Não foi possível registrar "${accelerator}".`,
      };
    }
  }

  return results;
}

function registerDesktopShortcut(acceleratorRaw) {
  const accelerator =
    typeof acceleratorRaw === 'string' && acceleratorRaw.trim()
      ? acceleratorRaw.trim()
      : DEFAULT_ACCELERATOR;

  const safetyCheck = validateDesktopGlobalAccelerator(accelerator);
  if (!safetyCheck.safe) {
    return {
      ok: false,
      accelerator,
      error:
        safetyCheck.reason ||
        `O atalho "${accelerator}" não pode ser registrado globalmente no Windows.`,
    };
  }

  if (activeAccelerator) {
    try {
      globalShortcut.unregister(activeAccelerator);
    } catch {
      // ignore
    }
    activeAccelerator = null;
  }

  try {
    const ok = globalShortcut.register(accelerator, () => {
      toggleOverlayFromShortcut();
    });
    if (!ok) {
      return {
        ok: false,
        accelerator,
        error: `O atalho global "${accelerator}" já está em uso por outro aplicativo. Escolha outro atalho em Configurações.`,
      };
    }
    activeAccelerator = accelerator;
    return { ok: true, accelerator };
  } catch (err) {
    return {
      ok: false,
      accelerator,
      error:
        err instanceof Error
          ? err.message
          : `Não foi possível registrar o atalho "${accelerator}".`,
    };
  }
}

ipcMain.on('blackstream:get-api-base-url-sync', (event) => {
  event.returnValue = runtimeConfig.apiBaseUrl || null;
});

ipcMain.on('blackstream:get-public-config-sync', (event) => {
  const cfg = desktopPublicConfig.getPublicConfig();
  event.returnValue = {
    apiBaseUrl: cfg.apiBaseUrl || runtimeConfig.apiBaseUrl || null,
    supabaseUrl: cfg.supabaseUrl || '',
    supabasePublishableKey: cfg.supabasePublishableKey || '',
  };
});

ipcMain.handle('blackstream:refresh-public-config', async () => {
  const cfg = await desktopPublicConfig.ensureLoaded({
    forceRefresh: true,
    timeoutMs: 6000,
  });
  return {
    apiBaseUrl: cfg.apiBaseUrl || runtimeConfig.apiBaseUrl || null,
    supabaseUrl: cfg.supabaseUrl || '',
    supabasePublishableKey: cfg.supabasePublishableKey || '',
    supabaseConfigured: Boolean(cfg.supabaseConfigured),
  };
});

ipcMain.handle('blackstream:get-runtime-info', () => {
  const updaterState = desktopUpdater ? desktopUpdater.getState() : null;
  const publicCfg = desktopPublicConfig.getPublicConfig();
  return {
    appName: APP_NAME,
    appVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    mode: runtimeConfig.mode,
    platform: process.platform,
    apiBaseUrl: runtimeConfig.apiBaseUrl,
    apiHost: extractSafeHostname(runtimeConfig.apiBaseUrl),
    supabaseConfigured: Boolean(publicCfg.supabaseConfigured),
    protocolRegistered: protocolRegistrationResult.registered,
    isUpdaterSupported: Boolean(updaterState && updaterState.supported),
  };
});

ipcMain.handle('blackstream:get-desktop-diagnostics', () => {
  return desktopDiagnostics.getSnapshot({
    appVersion: app.getVersion(),
    mode: runtimeConfig.mode,
    isPackaged: app.isPackaged,
    platform: process.platform,
    activeCookieNames: desktopApiProxy.getActiveCookieNames(runtimeConfig.apiBaseUrl),
    oauthLoopbackActive: Boolean(
      desktopOAuthLoopback && desktopOAuthLoopback.getActiveRedirectTo(),
    ),
  });
});

ipcMain.handle('blackstream:updater-get-state', () => {
  return ensureDesktopUpdater().getState();
});

ipcMain.handle('blackstream:updater-check', async () => {
  return ensureDesktopUpdater().checkForUpdates({ manual: true });
});

ipcMain.handle('blackstream:updater-download', async () => {
  return ensureDesktopUpdater().downloadUpdate();
});

ipcMain.handle('blackstream:updater-defer', () => {
  return ensureDesktopUpdater().deferUpdate();
});

ipcMain.handle('blackstream:updater-install', () => {
  return ensureDesktopUpdater().installAndRestart();
});

ipcMain.handle('blackstream:updater-open-manual-download', () => {
  return ensureDesktopUpdater().openManualDownload();
});

ipcMain.handle('blackstream:start-desktop-oauth-session', async () => {
  try {
    const loopback = await desktopOAuthLoopback.startSession();
    if (loopback.ok && loopback.redirectTo) {
      return {
        ok: true,
        redirectTo: loopback.redirectTo,
        port: loopback.port,
        mode: 'loopback',
      };
    }
  } catch {
    // Fall back to custom protocol redirect if loopback bind fails
  }
  return {
    ok: true,
    redirectTo: `${LOCAL_APP_ORIGIN}/auth/callback`,
    port: null,
    mode: 'protocol',
  };
});

ipcMain.handle('blackstream:cancel-desktop-oauth-session', () => {
  if (desktopOAuthLoopback) {
    desktopOAuthLoopback.stopSession();
  }
  return { ok: true };
});

ipcMain.handle('blackstream:ack-oauth-callback', (_event, ackCode) => {
  if (pendingOAuthCallbackPayload) {
    if (
      !ackCode ||
      typeof ackCode !== 'string' ||
      !pendingOAuthCallbackPayload.code ||
      pendingOAuthCallbackPayload.code === ackCode
    ) {
      pendingOAuthCallbackPayload = null;
    }
  }
  const focusRes = showAndFocusMainWindow(undefined, 'oauth-renderer-ack');
  desktopDiagnostics.record('oauth', 'renderer-ack', {
    focused: focusRes.focused,
    wasMinimized: focusRes.wasMinimized,
    wasHidden: focusRes.wasHidden,
  });
  return { ok: true };
});

ipcMain.handle('blackstream:proxy-api-fetch', async (_event, payload) => {
  return desktopApiProxy.invokeApiFetch(runtimeConfig.apiBaseUrl, payload);
});

ipcMain.handle('blackstream:clear-desktop-api-cookies', () => {
  desktopApiProxy.cookieJar.clear();
  desktopDiagnostics.record('api-proxy', 'cookies-cleared', {
    apiHost: extractSafeHostname(runtimeConfig.apiBaseUrl),
  });
  return { ok: true };
});

ipcMain.handle('blackstream:open-oauth-external', async (_event, rawUrl) => {
  if (!isAllowedOAuthExternalUrl(rawUrl)) {
    return {
      ok: false,
      error: 'URL de autenticação OAuth inválida ou não autorizada.',
    };
  }
  try {
    await shell.openExternal(rawUrl);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Não foi possível abrir o navegador do sistema para o login com Google.',
    };
  }
});

ipcMain.handle('blackstream:sync-global-shortcuts', (_event, items) => {
  return syncGlobalShortcuts(items);
});

ipcMain.on('blackstream:unregister-all-shortcuts', () => {
  unregisterAllManagedShortcuts();
});

ipcMain.handle('blackstream:register-shortcut', (_event, accelerator) => {
  return registerDesktopShortcut(accelerator);
});

ipcMain.on('blackstream:unregister-shortcut', () => {
  if (activeAccelerator) {
    try {
      globalShortcut.unregister(activeAccelerator);
    } catch {
      // ignore
    }
    activeAccelerator = null;
  }
});

ipcMain.handle('blackstream:get-desktop-settings', () => {
  const startupStatus = inspectWindowsStartupStatus(desktopSettings, {
    platform: process.platform,
    isPackaged: app.isPackaged,
    execPath: process.execPath,
  });
  return {
    settings: { ...desktopSettings },
    supportsLoginItem: process.platform === 'win32' || process.platform === 'darwin',
    isPackaged: app.isPackaged,
    platform: process.platform,
    startupStatus,
  };
});

ipcMain.handle('blackstream:update-desktop-settings', (_event, patch) => {
  const merged = sanitizeDesktopSettings(
    { ...desktopSettings, ...(patch && typeof patch === 'object' ? patch : {}) },
    desktopSettings,
  );
  desktopSettings = saveDesktopSettings(desktopSettingsPath, merged);
  const loginResult = applyDesktopLoginItemSettings(app, desktopSettings, {
    platform: process.platform,
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    explicitUserToggle: Boolean(
      patch && typeof patch === 'object' && ('launchAtLogin' in patch || 'startMinimized' in patch),
    ),
  });
  desktopDiagnostics.record('runtime', 'desktop-settings-updated', {
    launchAtLogin: desktopSettings.launchAtLogin,
    startMinimized: desktopSettings.startMinimized,
    closeToTray: desktopSettings.closeToTray,
    applied: Boolean(loginResult.applied),
    verified: Boolean(loginResult.verified),
    disabledByWindows: Boolean(loginResult.disabledByWindows),
    error: loginResult.error || null,
  });
  refreshTrayMenu();
  return {
    ok: !loginResult.error,
    settings: { ...desktopSettings },
    supportsLoginItem: process.platform === 'win32' || process.platform === 'darwin',
    isPackaged: app.isPackaged,
    loginItemApplied: Boolean(loginResult.applied),
    loginItemVerified: Boolean(loginResult.verified),
    disabledByWindows: Boolean(loginResult.disabledByWindows),
    error: loginResult.error || null,
  };
});

ipcMain.handle('blackstream:get-desktop-performance-telemetry', async () => {
  const now = Date.now();
  if (!cachedGpuTelemetry || now - cachedGpuTelemetryAt > 15_000) {
    let rawGpuInfo = null;
    try {
      rawGpuInfo = await app.getGPUInfo('complete');
    } catch {
      try {
        rawGpuInfo = await app.getGPUInfo('basic');
      } catch {
        rawGpuInfo = null;
      }
    }
    let featureStatus = null;
    try {
      featureStatus = app.getGPUFeatureStatus();
    } catch {
      featureStatus = null;
    }
    const gpuSelectionOptions = {
      gpuPreference: desktopPerformanceConfig.gpuPreference,
      activePreferenceAtLaunch: launchedGpuConfig.preference,
      launchSwitchesApplied: launchedGpuConfig.switchLabels,
    };
    const parsedGpu = parseGpuTelemetry(
      rawGpuInfo,
      featureStatus,
      gpuSelectionOptions,
    );
    const nativeVideoProbe = probeWindowsNativeVideoHardware();
    cachedGpuTelemetry = mergeNativeVideoHardwareTelemetry(
      parsedGpu,
      nativeVideoProbe,
      gpuSelectionOptions,
    );
    cachedGpuTelemetryAt = now;

    // Persist compact dGPU/iGPU capability summary so next boot selects safe GPU flags
    try {
      const nextSummary = extractLastGpuSummary(cachedGpuTelemetry);
      if (
        nextSummary &&
        JSON.stringify(nextSummary) !==
          JSON.stringify(desktopPerformanceConfig.lastGpuSummary)
      ) {
        if (!desktopPerformanceConfigPath) {
          desktopPerformanceConfigPath = resolveDesktopPerformanceConfigPath(
            app.getPath('userData'),
          );
        }
        desktopPerformanceConfig = saveDesktopPerformanceConfig(
          desktopPerformanceConfigPath,
          { lastGpuSummary: nextSummary },
          desktopPerformanceConfig,
        );
      }
    } catch {
      // Ignore non-critical summary cache write error
    }
  }

  let appMetricsSummary = summarizeAppMetrics([]);
  try {
    appMetricsSummary = summarizeAppMetrics(app.getAppMetrics());
  } catch {
    // ignore metrics error
  }

  let displaysSummary = summarizeDisplays([]);
  try {
    displaysSummary = summarizeDisplays(screen.getAllDisplays());
  } catch {
    // ignore display error
  }

  const cpuList = os.cpus() || [];
  const totalMemoryGb = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;
  const freeMemoryGb = Math.round((os.freemem() / (1024 ** 3)) * 10) / 10;

  return {
    collectedAt: now,
    platform: process.platform,
    isWindowsDesktop: process.platform === 'win32',
    electronVersion: process.versions.electron || null,
    chromiumVersion: process.versions.chrome || null,
    captureEngine: {
      configured: desktopPerformanceConfig.captureEngine,
      activeAtLaunch: launchedCaptureFlags.captureEngine,
      activeBackendLabel: launchedCaptureFlags.activeBackendLabel,
      requiresRestart:
        desktopPerformanceConfig.captureEngine !== launchedCaptureFlags.captureEngine,
    },
    gpu: cachedGpuTelemetry,
    displays: displaysSummary,
    cpu: {
      model: cpuList[0] ? String(cpuList[0].model || '').trim() : 'CPU desconhecida',
      cores: cpuList.length || 1,
      appCpuPercent: appMetricsSummary.appCpuPercent,
      gpuProcessCpuPercent: appMetricsSummary.gpuProcessCpuPercent,
      browserProcessCpuPercent: appMetricsSummary.browserProcessCpuPercent,
      rendererProcessCpuPercent: appMetricsSummary.rendererProcessCpuPercent,
      memoryWorkingSetMb: appMetricsSummary.memoryWorkingSetMb,
      totalMemoryGb,
      freeMemoryGb,
    },
    resourcePolicy: desktopResourceController.getPolicy(),
  };
});

ipcMain.handle('blackstream:set-desktop-capture-engine', (_event, engine) => {
  if (!desktopPerformanceConfigPath) {
    desktopPerformanceConfigPath = resolveDesktopPerformanceConfigPath(
      app.getPath('userData'),
    );
  }
  desktopPerformanceConfig = saveDesktopPerformanceConfig(
    desktopPerformanceConfigPath,
    { captureEngine: engine },
    desktopPerformanceConfig,
  );
  return {
    ok: true,
    configured: desktopPerformanceConfig.captureEngine,
    activeAtLaunch: launchedCaptureFlags.captureEngine,
    activeBackendLabel: launchedCaptureFlags.activeBackendLabel,
    requiresRestart:
      desktopPerformanceConfig.captureEngine !== launchedCaptureFlags.captureEngine,
  };
});

ipcMain.handle('blackstream:set-desktop-gpu-preference', (_event, gpuPreference) => {
  if (!desktopPerformanceConfigPath) {
    desktopPerformanceConfigPath = resolveDesktopPerformanceConfigPath(
      app.getPath('userData'),
    );
  }
  desktopPerformanceConfig = saveDesktopPerformanceConfig(
    desktopPerformanceConfigPath,
    { gpuPreference },
    desktopPerformanceConfig,
  );
  // Invalidate cached telemetry so next poll immediately reflects updated selection & restart state
  cachedGpuTelemetry = null;
  cachedGpuTelemetryAt = 0;

  const projectedLaunch = buildWindowsGpuLaunchConfig(desktopPerformanceConfig);
  const requiresRestart =
    desktopPerformanceConfig.gpuPreference !== launchedGpuConfig.preference ||
    projectedLaunch.effectiveTargetMode !== launchedGpuConfig.effectiveTargetMode;

  desktopDiagnostics.record('gpu', 'preference-updated', {
    configured: desktopPerformanceConfig.gpuPreference,
    activeAtLaunch: launchedGpuConfig.preference,
    effectiveTargetMode: projectedLaunch.effectiveTargetMode,
    requiresRestart,
  });

  return {
    ok: true,
    configured: desktopPerformanceConfig.gpuPreference,
    activeAtLaunch: launchedGpuConfig.preference,
    effectiveTargetMode: projectedLaunch.effectiveTargetMode,
    launchSwitchesProjected: projectedLaunch.switchLabels,
    requiresRestart,
  };
});

// Official Desktop BLACK ENGINE Native (libdatachannel 0.24.7 + OpenSSL + H.264 HW + Opus 1.5.2)
// Lazy-instantiated on first IPC call (zero idle helper process until broadcast starts).
let lazyNativeEngineController = null;
function getLazyNativeEngineController() {
  if (!lazyNativeEngineController) {
    const { NativeEngineDesktopController } = require('./nativeEngineDesktopController.cjs');
    lazyNativeEngineController = new NativeEngineDesktopController({
      rootDir: path.resolve(__dirname, '..'),
      userDataDir: app.getPath('userData'),
      onRendererEvent: (payload) => {
        try {
          if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
            mainWindow.webContents.send('blackstream:native-engine-event', payload);
          }
        } catch {
          // Ignore disposed webContents during shutdown
        }
      },
    });
  }
  return lazyNativeEngineController;
}

ipcMain.handle('blackstream:native-engine-status', () => {
  try {
    return getLazyNativeEngineController().getStatus();
  } catch (err) {
    return {
      ok: false,
      enabled: false,
      running: false,
      fallbackEngine: 'chromium-webrtc',
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

ipcMain.handle('blackstream:native-engine-set-enabled', async (_event, payload) => {
  try {
    const enabled = Boolean(payload && typeof payload === 'object' ? payload.enabled : payload);
    const preferredCaptureApi =
      payload && typeof payload === 'object' ? payload.preferredCaptureApi : null;
    return await getLazyNativeEngineController().setEnabled(enabled, preferredCaptureApi);
  } catch (err) {
    return {
      ok: false,
      fallbackEngine: 'chromium-webrtc',
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

ipcMain.handle('blackstream:native-engine-start', async (_event, sessionConfig) => {
  try {
    return await getLazyNativeEngineController().startSession(sessionConfig || {});
  } catch (err) {
    return {
      ok: false,
      fallbackToChromium: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

ipcMain.handle('blackstream:native-engine-signal', async (_event, envelope) => {
  try {
    return await getLazyNativeEngineController().handleSignal(envelope);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

ipcMain.handle('blackstream:native-engine-stats', async () => {
  try {
    return await getLazyNativeEngineController().requestStats();
  } catch (err) {
    return {
      ok: false,
      running: false,
      stats: null,
      diagnostics: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

ipcMain.handle('blackstream:native-engine-audio-control', (_event, patch) => {
  if (!lazyNativeEngineController) {
    return { ok: false, running: false };
  }
  try {
    return lazyNativeEngineController.setAudioControl(patch || {});
  } catch (err) {
    return {
      ok: false,
      running: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

ipcMain.handle('blackstream:native-engine-set-bitrate', (_event, bitrateMbps) => {
  if (!lazyNativeEngineController) {
    return { ok: false, running: false };
  }
  try {
    return lazyNativeEngineController.updateBitrateMbps(bitrateMbps);
  } catch (err) {
    return {
      ok: false,
      running: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

ipcMain.handle('blackstream:native-engine-stop', async () => {
  if (!lazyNativeEngineController) {
    return { ok: true, running: false, fallbackEngine: 'chromium-webrtc' };
  }
  try {
    return await lazyNativeEngineController.stopSession();
  } catch (err) {
    return {
      ok: true,
      running: false,
      fallbackEngine: 'chromium-webrtc',
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

ipcMain.handle('blackstream:relaunch-desktop-app', () => {
  try {
    isQuitting = true;
    app.relaunch();
    app.exit(0);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

ipcMain.handle('blackstream:consume-pending-oauth-callback', () => {
  const payload = pendingOAuthCallbackPayload;
  pendingOAuthCallbackPayload = null;
  return payload || null;
});

ipcMain.on('blackstream:open-main-window', (_event, targetView) => {
  showAndFocusMainWindow(typeof targetView === 'string' ? targetView : undefined);
});

ipcMain.on('blackstream:set-live-state', (_event, liveFlag) => {
  const nextLive = Boolean(liveFlag);
  if (isBroadcastLive !== nextLive) {
    isBroadcastLive = nextLive;
    const currentPolicy = desktopResourceController.getPolicy();
    desktopResourceController.update({
      activityState: nextLive
        ? ACTIVITY_STATES.BROADCASTING
        : currentPolicy.activityState === ACTIVITY_STATES.BROADCASTING
          ? ACTIVITY_STATES.IDLE
          : currentPolicy.activityState,
    });
    refreshTrayMenu();
  }
});

ipcMain.on('blackstream:set-active-broadcast-session', (_event, payload) => {
  desktopBroadcastTeardown.setActiveSession(payload);
});

ipcMain.handle('blackstream:end-active-broadcast-session', async (_event, payload) => {
  return desktopBroadcastTeardown.endSession(payload, 'manual');
});

ipcMain.on('blackstream:set-desktop-activity-state', (_event, payload) => {
  if (!payload || typeof payload !== 'object') return;
  const patch = {};
  if (typeof payload.state === 'string') {
    patch.activityState = payload.state;
  }
  if (typeof payload.miniTelaPlaying === 'boolean') {
    patch.miniTelaPlaying = payload.miniTelaPlaying;
  }
  if (typeof payload.diagnosticsExpanded === 'boolean') {
    patch.diagnosticsExpanded = payload.diagnosticsExpanded;
  }
  desktopResourceController.update(patch);
});

ipcMain.handle('blackstream:get-desktop-resource-state', () => {
  return desktopResourceController.getPolicy();
});

ipcMain.handle('blackstream:copy-text', (_event, rawText) => {
  if (typeof rawText !== 'string' || !rawText) {
    return { ok: false };
  }
  try {
    clipboard.writeText(rawText);
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

ipcMain.on('blackstream:toggle-overlay', (_event, visible) => {
  if (visible) {
    showOverlayWindow();
  } else {
    hideOverlayWindow();
  }
});

ipcMain.on('blackstream:overlay-state', (_event, state) => {
  latestOverlayState = state || null;
  if (state && typeof state.live === 'boolean' && state.live !== isBroadcastLive) {
    isBroadcastLive = state.live;
    syncLivePowerSaveBlocker(state.live);
    desktopResourceController.update({ isBroadcasting: state.live });
    refreshTrayMenu();
  }
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send('blackstream:overlay-state', latestOverlayState);
  }
});

ipcMain.on('blackstream:overlay-command', (_event, cmd) => {
  if (cmd && typeof cmd === 'object') {
    if (cmd.type === 'close-overlay') {
      hideOverlayWindow();
    } else if (cmd.type === 'open-main-app') {
      showAndFocusMainWindow();
    } else if (cmd.type === 'open-settings') {
      showAndFocusMainWindow('settings');
    } else if (cmd.type === 'open-account') {
      showAndFocusMainWindow('account');
    }
    // Note: start-stream, set-source, switch-source, set-quality, set-fps, set-bitrate,
    // and set-audio-bitrate run directly from Mini Black without forcing mainWindow open.
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('blackstream:overlay-command', cmd);
  }
});

ipcMain.on('blackstream:toggle-mini-black', (_event, state) => {
  latestMiniBlackState = state || null;
  if (state && state.active) {
    showMiniBlackWindow({
      focus: typeof state.focusWindow === 'boolean' ? state.focusWindow : undefined,
    });
    desktopResourceController.update({
      miniTelaVisible: true,
      miniTelaPlaying: Boolean(state.hasWatchSession && !state.localPaused),
    });
    if (miniBlackWindow && !miniBlackWindow.isDestroyed()) {
      miniBlackWindow.webContents.send('blackstream:mini-black-state', state);
    }
  } else {
    hideMiniBlackWindow();
  }
});

ipcMain.on('blackstream:mini-black-frame', (_event, dataUrl) => {
  if (miniBlackVisible && miniBlackWindow && !miniBlackWindow.isDestroyed()) {
    miniBlackWindow.webContents.send('blackstream:mini-black-frame', dataUrl);
  }
});

const MINI_BLACK_FRAME_ACK_TIMEOUT_MS = 600;
const MINI_BLACK_MAX_IN_FLIGHT = 2;
let lastMiniBlackBinaryForwardAt = 0;
const miniBlackInFlightFrames = new Map();

function pruneExpiredMiniBlackInFlight(nowMs) {
  for (const [seq, sentAt] of miniBlackInFlightFrames.entries()) {
    if (nowMs - sentAt >= MINI_BLACK_FRAME_ACK_TIMEOUT_MS) {
      miniBlackInFlightFrames.delete(seq);
    }
  }
}

ipcMain.handle('blackstream:mini-black-get-state', () => {
  return latestMiniBlackState || null;
});

ipcMain.on('blackstream:mini-black-ready', () => {
  miniBlackInFlightFrames.clear();
  lastMiniBlackBinaryForwardAt = 0;
  if (latestMiniBlackState && miniBlackWindow && !miniBlackWindow.isDestroyed()) {
    miniBlackWindow.webContents.send('blackstream:mini-black-state', latestMiniBlackState);
  }
  broadcastMiniBlackWindowState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('blackstream:mini-black-ready');
  }
});

ipcMain.on('blackstream:mini-black-frame-ack', (_event, sequence) => {
  if (typeof sequence === 'number') {
    miniBlackInFlightFrames.delete(sequence);
    // Clean any older un-acked sequence numbers if an intermediate ACK was skipped
    for (const seq of miniBlackInFlightFrames.keys()) {
      if (seq < sequence) {
        miniBlackInFlightFrames.delete(seq);
      }
    }
  } else {
    miniBlackInFlightFrames.clear();
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('blackstream:mini-black-frame-ack', sequence);
  }
});

function sendMiniBlackDropAck(packet) {
  if (
    packet &&
    typeof packet === 'object' &&
    typeof packet.sequence === 'number' &&
    mainWindow &&
    !mainWindow.isDestroyed()
  ) {
    mainWindow.webContents.send('blackstream:mini-black-frame-ack', packet.sequence);
  }
}

ipcMain.on('blackstream:mini-black-frame-binary', (_event, packet) => {
  if (
    !miniBlackVisible ||
    !miniBlackWindow ||
    miniBlackWindow.isDestroyed() ||
    miniBlackWindow.webContents.isLoading() ||
    !packet ||
    typeof packet !== 'object'
  ) {
    sendMiniBlackDropAck(packet);
    return;
  }

  // Only forward video frames while Mini Tela is actually on the Player tab
  if (
    latestMiniBlackState &&
    latestMiniBlackState.activeTab &&
    latestMiniBlackState.activeTab !== 'player'
  ) {
    sendMiniBlackDropAck(packet);
    return;
  }

  const nowMs = Date.now();
  pruneExpiredMiniBlackInFlight(nowMs);

  // Bounded 2-slot pipelined receiver ACK backpressure (with 600ms watchdog recovery):
  // hides the 4-hop IPC round-trip latency so Mini Tela can sustain smooth 30-60 FPS
  // while strictly preventing unbounded IPC queue growth or full-app freezes.
  // Always ACK skipped frames back to mainWindow so the sender scheduler never stalls
  // for 600ms waiting on an un-forwarded sequence number.
  if (miniBlackInFlightFrames.size >= MINI_BLACK_MAX_IN_FLIGHT) {
    sendMiniBlackDropAck(packet);
    return;
  }

  // Allow full 60 FPS cadence (16.6ms with OS timer jitter) while preventing duplicate micro-bursts
  if (nowMs - lastMiniBlackBinaryForwardAt < 12) {
    sendMiniBlackDropAck(packet);
    return;
  }

  lastMiniBlackBinaryForwardAt = nowMs;
  const seq = typeof packet.sequence === 'number' ? packet.sequence : nowMs;
  miniBlackInFlightFrames.set(seq, nowMs);
  miniBlackWindow.webContents.send('blackstream:mini-black-frame-binary', packet);
});

ipcMain.on('blackstream:mini-black-command', (_event, cmd) => {
  if (!cmd || typeof cmd.type !== 'string') return;

  if (cmd.type === 'toggle-expand' && miniBlackWindow && !miniBlackWindow.isDestroyed()) {
    const workArea = getMiniBlackDisplayWorkArea(miniBlackWindow);
    const res = miniBlackWindowController.toggleExpand(workArea, miniBlackWindow.getBounds());
    miniBlackWindowController.setSuppressBoundsCapture(true);
    try {
      if (res.exitFullscreen || miniBlackWindow.isFullScreen()) {
        miniBlackWindow.setFullScreen(false);
        miniBlackWindow.setAlwaysOnTop(true, 'screen-saver', 1);
      }
      if (res.targetBounds) {
        miniBlackWindow.setBounds(res.targetBounds, true);
      }
    } finally {
      miniBlackWindowController.setSuppressBoundsCapture(false);
    }
    broadcastMiniBlackWindowState();
    return;
  }

  if (
    (cmd.type === 'toggle-fullscreen' || cmd.type === 'exit-fullscreen') &&
    miniBlackWindow &&
    !miniBlackWindow.isDestroyed()
  ) {
    const workArea = getMiniBlackDisplayWorkArea(miniBlackWindow);
    const forceValue = cmd.type === 'exit-fullscreen' ? false : undefined;
    const res = miniBlackWindowController.toggleFullscreen(
      workArea,
      miniBlackWindow.getBounds(),
      forceValue,
    );
    miniBlackWindowController.setSuppressBoundsCapture(true);
    try {
      if (res.enterFullscreen) {
        miniBlackWindow.setAlwaysOnTop(false);
        miniBlackWindow.setFullScreen(true);
      } else {
        miniBlackWindow.setFullScreen(false);
        miniBlackWindow.setAlwaysOnTop(true, 'screen-saver', 1);
        if (res.restoreBounds) {
          miniBlackWindow.setBounds(res.restoreBounds, true);
        }
      }
    } finally {
      miniBlackWindowController.setSuppressBoundsCapture(false);
    }
    broadcastMiniBlackWindowState();
    return;
  }

  if (cmd.type === 'close') {
    hideMiniBlackWindow();
  } else if (cmd.type === 'return-focus' || cmd.type === 'open-main-app') {
    hideMiniBlackWindow();
    if (mainWindow && !mainWindow.isDestroyed() && typeof mainWindow.setSkipTaskbar === 'function') {
      try {
        mainWindow.setSkipTaskbar(false);
      } catch {
        // ignore
      }
    }
    showAndFocusMainWindow(undefined, 'mini-tela-return');
    // On Windows, if Mini Tela was exiting fullscreen or held screen-saver Z-order,
    // verify foreground restoration after 60ms so mainWindow never stays stuck hidden/behind apps.
    setTimeout(() => {
      if (
        !isQuitting &&
        mainWindow &&
        !mainWindow.isDestroyed() &&
        (!mainWindow.isVisible() || mainWindow.isMinimized() || !mainWindow.isFocused())
      ) {
        showAndFocusMainWindow(undefined, 'mini-tela-return-verify');
      }
    }, 60);
  } else if (cmd.type === 'open-account') {
    hideMiniBlackWindow();
    showAndFocusMainWindow('account', 'mini-tela-account');
  } else if (cmd.type === 'open-settings') {
    hideMiniBlackWindow();
    showAndFocusMainWindow('settings', 'mini-tela-settings');
  }
  // All broadcast-* commands execute silently in the shared BroadcastView without forcing mainWindow open.

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('blackstream:mini-black-command', cmd);
  }
});

ipcMain.handle('blackstream:list-desktop-sources', async (_event, options) => {
  const opts = options && typeof options === 'object' ? options : {};
  const includeThumbnails = opts.includeThumbnails === true;
  const includeIcons = opts.includeIcons === true;
  const timeoutMs =
    typeof opts.timeoutMs === 'number' && opts.timeoutMs >= 500
      ? Math.min(10_000, opts.timeoutMs)
      : FAST_ENUM_TIMEOUT_MS;

  const sources = await withTimeout(
    desktopCapturer.getSources({
      types: ['window', 'screen'],
      thumbnailSize: includeThumbnails
        ? { width: 320, height: 180 }
        : { width: 0, height: 0 },
      fetchWindowIcons: includeIcons,
    }),
    timeoutMs,
    'desktop-enumeration-timeout',
  );

  return sources
    .filter((src) => !isInternalBlackStreamWindow(src))
    .map((src) => ({
      id: src.id,
      name: src.name,
      kind: src.id.startsWith('screen:') ? 'screen' : 'window',
      processHint: extractProcessHint(src.name),
      thumbnailDataUrl:
        includeThumbnails && src.thumbnail && !src.thumbnail.isEmpty()
          ? src.thumbnail.toDataURL()
          : null,
      appIconDataUrl:
        includeIcons && src.appIcon && !src.appIcon.isEmpty()
          ? src.appIcon.toDataURL()
          : null,
    }));
});

ipcMain.handle('blackstream:fetch-desktop-thumbnails', async (_event, options) => {
  const opts = options && typeof options === 'object' ? options : {};
  const filterSet =
    Array.isArray(opts.sourceIds) && opts.sourceIds.length > 0
      ? new Set(opts.sourceIds.filter((id) => typeof id === 'string'))
      : null;
  const timeoutMs =
    typeof opts.timeoutMs === 'number' && opts.timeoutMs >= 500
      ? Math.min(10_000, opts.timeoutMs)
      : THUMBNAIL_ENUM_TIMEOUT_MS;

  const startedAt = Date.now();
  try {
    const sources = await withTimeout(
      desktopCapturer.getSources({
        types: ['window', 'screen'],
        thumbnailSize: { width: 320, height: 180 },
        fetchWindowIcons: true,
      }),
      timeoutMs,
      'desktop-thumbnail-timeout',
    );

    const items = [];
    let failedCount = 0;
    for (const src of sources) {
      if (isInternalBlackStreamWindow(src)) continue;
      if (filterSet && !filterSet.has(src.id)) continue;
      const thumbUrl =
        src.thumbnail && !src.thumbnail.isEmpty()
          ? src.thumbnail.toDataURL()
          : null;
      const iconUrl =
        src.appIcon && !src.appIcon.isEmpty()
          ? src.appIcon.toDataURL()
          : null;
      if (!thumbUrl) failedCount += 1;
      items.push({
        id: src.id,
        kind: src.id.startsWith('screen:') ? 'screen' : 'window',
        thumbnailDataUrl: thumbUrl,
        appIconDataUrl: iconUrl,
      });
    }

    return {
      items,
      durationMs: Math.max(0, Date.now() - startedAt),
      timedOut: false,
      failedCount,
      error: null,
    };
  } catch (err) {
    const isTimeout = Boolean(
      (err && err.code === 'ETIMEDOUT') ||
        (err && typeof err.message === 'string' && err.message.includes('timeout')),
    );
    return {
      items: [],
      durationMs: Math.max(0, Date.now() - startedAt),
      timedOut: isTimeout,
      failedCount: filterSet ? filterSet.size : 1,
      error: err && err.message ? String(err.message) : 'thumbnail-fetch-failed',
    };
  }
});

ipcMain.handle('blackstream:select-desktop-source', (_event, payload) => {
  if (!payload || typeof payload.sourceId !== 'string' || !payload.sourceId.trim()) {
    pendingDesktopSourceSelection = null;
    return { ok: false };
  }
  const sourceId = payload.sourceId.trim();
  const inferredKind = sourceId.startsWith('screen:') ? 'screen' : 'window';
  const sourceName =
    typeof payload.sourceName === 'string' && payload.sourceName.trim()
      ? payload.sourceName.trim()
      : null;
  const processHint =
    typeof payload.processHint === 'string' && payload.processHint.trim()
      ? payload.processHint.trim()
      : extractProcessHint(sourceName);
  const audioMode =
    payload.audioMode === 'app-exclusive' ||
    payload.audioMode === 'screen-mixer' ||
    payload.audioMode === 'muted'
      ? payload.audioMode
      : null;
  // Etapa 6: when Windows Smart Audio (WASAPI Process Loopback) is active,
  // NEVER attach Electron's system-wide `'loopback'` audio to getDisplayMedia.
  const allowDisplayMediaLoopback =
    audioMode === 'app-exclusive' || audioMode === 'screen-mixer' || audioMode === 'muted'
      ? false
      : Boolean(payload.includeAudio);

  pendingDesktopSourceSelection = {
    sourceId,
    sourceName,
    processHint,
    sourceKind:
      payload.sourceKind === 'screen' || payload.sourceKind === 'window'
        ? payload.sourceKind
        : inferredKind,
    includeAudio: allowDisplayMediaLoopback,
    audioMode,
    selectedAt: Date.now(),
  };
  return { ok: true };
});

const windowsAudioService = createWindowsAudioService({
  utilityProcess,
  onPcmFrame: (packet) => {
    let nativeConsumedPcm = false;
    try {
      if (lazyNativeEngineController && lazyNativeEngineController.isSessionRunning()) {
        lazyNativeEngineController.pushAudioPcmFrame(packet);
        nativeConsumedPcm = true;
      }
    } catch {
      // Never block WASAPI audio pipeline on native engine tap error
    }
    // Avoid sending 50-100 raw Float32 PCM IPC buffers/sec to the renderer while
    // BLACK ENGINE NATIVE is already encoding WASAPI PCM natively over localhost TCP.
    if (nativeConsumedPcm) return;
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('blackstream:windows-audio-pcm', packet);
      }
    } catch {
      // Ignore IPC send failure during window teardown
    }
  },
  onStateChange: (state) => {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('blackstream:windows-audio-state', state);
      }
    } catch {
      // Ignore IPC send failure during window teardown
    }
  },
  onLog: (event, details) => {
    try {
      desktopDiagnostics.recordEvent(event, details || {});
    } catch {
      // Ignore diagnostics logging failure
    }
  },
});

ipcMain.handle('blackstream:windows-audio-capabilities', async () =>
  windowsAudioService.getCapabilities(),
);

ipcMain.handle('blackstream:windows-audio-list-apps', async () =>
  windowsAudioService.listAudioApps(),
);

ipcMain.handle('blackstream:windows-audio-resolve-window', async (_event, payload) =>
  windowsAudioService.resolveWindowProcess(payload),
);

ipcMain.handle('blackstream:windows-audio-start', async (_event, config) =>
  windowsAudioService.startSession(config),
);

ipcMain.handle('blackstream:windows-audio-update-mixer', async (_event, update) =>
  windowsAudioService.updateMixer(update),
);

ipcMain.handle('blackstream:windows-audio-stop', async () =>
  windowsAudioService.stopSession(),
);

function emitDesktopSelectionResolved(payload) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('blackstream:desktop-selection-resolved', payload);
    }
  } catch {
    // Ignore IPC send failure if renderer is tearing down
  }
}

function setupDisplayMediaHandler() {
  session.defaultSession.setDisplayMediaRequestHandler(
    async (_request, callback) => {
      const pending = pendingDesktopSourceSelection;
      pendingDesktopSourceSelection = null;
      const isFreshPending = Boolean(
        pending && Date.now() - pending.selectedAt <= 25_000,
      );
      const activeTarget = isFreshPending ? pending : null;
      const requestedSourceId = activeTarget ? activeTarget.sourceId : null;
      const requestedKind = activeTarget ? activeTarget.sourceKind : 'unknown';
      const requestedName = activeTarget ? activeTarget.sourceName : null;
      const requestedProcessHint = activeTarget ? activeTarget.processHint : null;
      const includeAudio = Boolean(activeTarget && activeTarget.includeAudio);

      try {
        const resolution = await resolveDesktopSourceWithRetries({
          target: activeTarget,
          maxRetries: 2,
          retryDelaysMs: [140, 240],
          fetchSources: async () => {
            const raw = await withTimeout(
              desktopCapturer.getSources({
                types: ['window', 'screen'],
                thumbnailSize: { width: 0, height: 0 },
              }),
              FAST_ENUM_TIMEOUT_MS,
              'capture-source-match-timeout',
            );
            return raw.filter((src) => !isInternalBlackStreamWindow(src));
          },
        });

        const chosen = resolution.chosen;
        if (!chosen) {
          emitDesktopSelectionResolved({
            timestamp: Date.now(),
            requestedSourceId,
            requestedKind,
            requestedName,
            processHint: requestedProcessHint,
            matchedSourceId: null,
            matchedKind: null,
            matchedBy: 'unmatched',
            matchAttempts: resolution.attempts,
            durationMs: resolution.durationMs,
            fallbackToScreenOccurred: false,
            error: resolution.error || 'requested-window-unavailable',
          });
          callback({});
          return;
        }

        const isScreen = chosen.id.startsWith('screen:');
        const matchedKind = isScreen ? 'screen' : 'window';
        const fallbackToScreenOccurred =
          requestedKind === 'window' && isScreen;

        emitDesktopSelectionResolved({
          timestamp: Date.now(),
          requestedSourceId,
          requestedKind,
          requestedName,
          processHint: requestedProcessHint,
          matchedSourceId: chosen.id,
          matchedKind,
          matchedBy: resolution.matchedBy,
          matchAttempts: resolution.attempts,
          durationMs: resolution.durationMs,
          fallbackToScreenOccurred,
          error: null,
        });

        callback({
          video: chosen,
          ...(includeAudio ? { audio: 'loopback' } : {}),
        });
      } catch (err) {
        emitDesktopSelectionResolved({
          timestamp: Date.now(),
          requestedSourceId,
          requestedKind,
          requestedName,
          processHint: requestedProcessHint,
          matchedSourceId: null,
          matchedKind: null,
          matchedBy: 'unmatched',
          matchAttempts: 1,
          durationMs: null,
          fallbackToScreenOccurred: false,
          error: err && err.message ? String(err.message) : 'desktop-capture-handler-error',
        });
        callback({});
      }
    },
    { useSystemPicker: false },
  );
}

app.on('open-url', (event, rawUrl) => {
  event.preventDefault();
  protocolLifecycle.handleProtocolUrl(rawUrl);
});

app.on('second-instance', (_event, commandLine) => {
  const result = protocolLifecycle.handleArgv(commandLine);
  if (!result.handled && !isMinimizedSecondInstanceArgv(commandLine)) {
    showAndFocusMainWindow(undefined, 'second-instance');
  }
});

if (hasSingleInstanceLock) {
  app.whenReady().then(() => {
    try {
      const userDataDir = app.getPath('userData');
      desktopDiagnostics.setLogFilePath(
        path.join(userDataDir, 'logs', 'desktop-diagnostics.log'),
      );
      desktopPublicConfig.setCacheFilePath(
        path.join(userDataDir, DESKTOP_PUBLIC_CONFIG_FILENAME),
      );
      desktopPublicConfig.loadFromCache();
      if (!IS_SMOKE_TEST && runtimeConfig.useLocalProtocol) {
        desktopPublicConfig.refreshInBackground(4500);
      }
    } catch {
      // Keep in-memory diagnostics if userData path is unavailable
    }

    desktopSettingsPath = resolveDesktopSettingsPath(app.getPath('userData'));
    desktopSettings = loadDesktopSettings(desktopSettingsPath);
    const startupSyncResult = applyDesktopLoginItemSettings(app, desktopSettings, {
      platform: process.platform,
      isPackaged: app.isPackaged,
      execPath: process.execPath,
    });
    desktopDiagnostics.record('runtime', 'windows-startup-sync', {
      launchAtLogin: desktopSettings.launchAtLogin,
      startMinimized: desktopSettings.startMinimized,
      applied: Boolean(startupSyncResult.applied),
      verified: Boolean(startupSyncResult.verified),
      disabledByWindows: Boolean(startupSyncResult.disabledByWindows),
      error: startupSyncResult.error || null,
    });

    setupLocalDistProtocol();
    setupDisplayMediaHandler();
    ensureSystemTray();
    createMainWindow({ forceShow: protocolLifecycle.hasPendingStartupAction() });

    if (IS_SMOKE_TEST && mainWindow) {
      const smokeTimeout = setTimeout(() => {
        console.error('[BLACK STREAM] Smoke test timed out waiting for renderer load.');
        app.exit(1);
      }, 15_000);
      mainWindow.webContents.once('did-finish-load', () => {
        clearTimeout(smokeTimeout);
        console.log(
          JSON.stringify({
            smokeTest: 'ok',
            appName: APP_NAME,
            appVersion: app.getVersion(),
            mode: runtimeConfig.mode,
            appUrl: runtimeConfig.appUrl,
            distDir: runtimeConfig.distDir,
            hasIcon: Boolean(WINDOW_ICON_PATH),
          }),
        );
        app.exit(0);
      });
      mainWindow.webContents.once('did-fail-load', (_event, errorCode, errorDesc) => {
        clearTimeout(smokeTimeout);
        console.error(
          `[BLACK STREAM] Smoke test load failed (${errorCode}): ${errorDesc}`,
        );
        app.exit(1);
      });
      return;
    }

    protocolLifecycle.flushPendingOnReady();

    // Desktop v1.0.6: Do NOT eagerly spawn overlayWindow (Mini Black F10) or
    // miniBlackWindow (Mini Tela F9) on boot. Both are lazy-created on demand
    // so idle boot uses only a single renderer and zero hidden DWM layers.
    const updater = ensureDesktopUpdater();
    updater.startAutoCheckSchedule();

    app.on('activate', () => {
      showAndFocusMainWindow();
    });
  });
}

app.on('before-quit', (event) => {
  isQuitting = true;
  if (lazyNativeEngineController) {
    void lazyNativeEngineController.dispose().catch(() => {});
  }
  if (desktopBroadcastTeardown.handleBeforeQuit(event, app)) {
    return;
  }
  syncLivePowerSaveBlocker(false);
  windowFocusController.clearPendingPulse();
  windowsAudioService.shutdown();
  if (desktopOAuthLoopback) {
    desktopOAuthLoopback.stopSession();
  }
  unregisterAllManagedShortcuts();
  destroyTraySafely();
  if (desktopUpdater) {
    desktopUpdater.stopAutoCheckSchedule();
  }
});

app.on('will-quit', () => {
  if (lazyNativeEngineController) {
    void lazyNativeEngineController.dispose().catch(() => {});
  }
  syncLivePowerSaveBlocker(false);
  windowsAudioService.shutdown();
  if (desktopOAuthLoopback) {
    desktopOAuthLoopback.stopSession();
  }
  unregisterAllManagedShortcuts();
  globalShortcut.unregisterAll();
  destroyTraySafely();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && (isQuitting || !tray || tray.isDestroyed())) {
    app.quit();
  }
});
