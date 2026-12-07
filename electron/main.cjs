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
  desktopCapturer,
  globalShortcut,
  ipcMain,
  protocol,
  screen,
  session,
  shell,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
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
  isOAuthProviderUrl,
  isSafeExternalUrl,
  parseDesktopOAuthCallbackUrl,
  resolveDesktopRuntimeConfig,
  resolveLocalDistFile,
  resolveWindowIconPath,
} = require('./runtimeConfig.cjs');
const { createDesktopUpdaterController } = require('./updater.cjs');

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

const runtimeConfig = resolveDesktopRuntimeConfig({
  isPackaged: app.isPackaged,
  env: process.env,
  argv: process.argv,
  baseDir: __dirname,
});
const WINDOW_ICON_PATH = resolveWindowIconPath(__dirname, process.platform);
const PRELOAD_ADDITIONAL_ARGS = runtimeConfig.apiBaseUrl
  ? [`--blackstream-api-url=${runtimeConfig.apiBaseUrl}`]
  : [];

if (app.isPackaged && !IS_SMOKE_TEST) {
  try {
    app.setAsDefaultProtocolClient(LOCAL_APP_SCHEME);
  } catch {
    // Ignore protocol registration restriction on non-standard launch
  }
}

// Enforce single desktop instance unless running an isolated smoke test.
const hasSingleInstanceLock = IS_SMOKE_TEST ? true : app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
}

// Prevent Chromium/Electron from throttling screen capture, WebRTC pacing, and
// hardware encoder queues when a fullscreen or borderless game occludes BLACK STREAM.
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
if (process.platform === 'win32') {
  // Enable zero-copy Windows MediaFoundation D3D11 video capture without forcing
  // discrete GPU affinity (which can break DXGI capture on Optimus dual-GPU laptops).
  app.commandLine.appendSwitch('enable-features', 'MediaFoundationD3D11VideoCapture');
}

let mainWindow = null;
let overlayWindow = null;
let miniBlackWindow = null;
let activeAccelerator = null; // Legacy single-shortcut compat
const registeredAccelerators = new Map(); // actionId -> accelerator
let isQuitting = false;
let overlayVisible = false;
let miniBlackVisible = false;
let latestOverlayState = null;
let latestMiniBlackState = null;
let pendingDesktopSourceSelection = null;
let pendingOAuthCallbackPayload = null;
let desktopUpdater = null;

function broadcastUpdaterState(updaterState) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('blackstream:updater-state', updaterState);
    }
  } catch {
    // Ignore broadcast failure during window teardown
  }
}

function prepareAppForUpdateRestart() {
  isQuitting = true;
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
}

function ensureDesktopUpdater() {
  if (desktopUpdater) return desktopUpdater;
  desktopUpdater = createDesktopUpdaterController({
    isPackaged: app.isPackaged,
    platform: process.platform,
    currentVersion: app.getVersion(),
    resourcesPath: process.resourcesPath || '',
    updateFeedUrl: runtimeConfig.updateFeedUrl || '',
    onStateChange: broadcastUpdaterState,
    onBeforeInstallQuit: prepareAppForUpdateRestart,
  });
  desktopUpdater.init();
  return desktopUpdater;
}

function dispatchDesktopOAuthCallback(payload) {
  if (!payload) return;
  if (
    mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainWindow.webContents.isLoading()
  ) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('blackstream:oauth-callback', payload);
    return;
  }
  pendingOAuthCallbackPayload = payload;
}

function handleIncomingProtocolUrl(rawUrl) {
  const parsedCallback = parseDesktopOAuthCallbackUrl(rawUrl);
  if (parsedCallback) {
    dispatchDesktopOAuthCallback(parsedCallback);
    return true;
  }
  return false;
}

for (const arg of process.argv) {
  if (handleIncomingProtocolUrl(arg)) {
    break;
  }
}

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
      if (runtimeConfig.apiBaseUrl) {
        try {
          const targetUrl = `${runtimeConfig.apiBaseUrl}${parsedUrl.pathname}${parsedUrl.search}`;
          const forwardedHeaders = new Headers();
          for (const [key, value] of request.headers.entries()) {
            const lower = key.toLowerCase();
            if (lower === 'host' || lower === 'origin' || lower === 'referer') continue;
            forwardedHeaders.set(key, value);
          }
          forwardedHeaders.set('origin', LOCAL_APP_ORIGIN);
          const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
          const bodyBuffer = hasBody ? Buffer.from(await request.arrayBuffer()) : undefined;
          const upstream = await fetch(targetUrl, {
            method: request.method,
            headers: forwardedHeaders,
            body: bodyBuffer,
            signal: request.signal,
          });
          const respHeaders = buildProxyResponseHeaders(upstream.headers);
          const isSse = (upstream.headers.get('content-type') || '')
            .toLowerCase()
            .includes('text/event-stream');
          if (isSse) {
            respHeaders.set('cache-control', 'no-cache, no-transform');
          }
          // Stream upstream.body directly instead of buffering so SSE (/api/streams/events)
          // and large responses never hang in the Electron desktop shell.
          return new Response(upstream.body, {
            status: upstream.status,
            statusText: upstream.statusText,
            headers: respHeaders,
          });
        } catch (err) {
          return new Response(
            JSON.stringify({
              error: 'Falha ao conectar ao backend remoto do BLACK STREAM.',
              detail: err instanceof Error ? err.message : String(err),
            }),
            {
              status: 502,
              headers: { 'content-type': 'application/json; charset=utf-8' },
            },
          );
        }
      }

      return new Response(
        JSON.stringify({
          error: 'Backend HTTP não configurado no modo desktop local.',
          standaloneDesktop: true,
        }),
        {
          status: 503,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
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
  if (overlayMediaId && src.id === overlayMediaId) return true;
  if (miniBlackMediaId && src.id === miniBlackMediaId) return true;
  if (src.name === 'BLACK STREAM Overlay Control') return true;
  if (src.name === 'BLACK STREAM Mini Black') return true;
  return false;
}

function positionOverlayOnRight(win) {
  if (!win || win.isDestroyed()) return;
  const display = screen.getPrimaryDisplay();
  const { x, y, width, height } = display.workArea;
  const panelWidth = 318;
  const panelHeight = 496;
  const posX = Math.round(x + width - panelWidth - 16);
  const posY = Math.round(y + Math.max(24, (height - panelHeight) / 2));
  win.setBounds({ x: posX, y: posY, width: panelWidth, height: panelHeight });
}

function positionMiniBlackCorner(win) {
  if (!win || win.isDestroyed()) return;
  const display = screen.getPrimaryDisplay();
  const { x, y, width, height } = display.workArea;
  const bounds = win.getBounds();
  const miniWidth = bounds.width >= 260 ? bounds.width : 390;
  const miniHeight = bounds.height >= 180 ? bounds.height : 260;
  if (bounds.x === 0 && bounds.y === 0) {
    const posX = Math.round(x + width - miniWidth - 20);
    const posY = Math.round(y + height - miniHeight - 20);
    win.setBounds({ x: posX, y: posY, width: miniWidth, height: miniHeight });
  }
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: APP_NAME,
    ...(WINDOW_ICON_PATH ? { icon: WINDOW_ICON_PATH } : {}),
    backgroundColor: '#060608',
    autoHideMenuBar: true,
    show: !IS_SMOKE_TEST,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: PRELOAD_ADDITIONAL_ARGS,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (pendingOAuthCallbackPayload && mainWindow && !mainWindow.isDestroyed()) {
      const payload = pendingOAuthCallbackPayload;
      pendingOAuthCallbackPayload = null;
      mainWindow.webContents.send('blackstream:oauth-callback', payload);
    }
    if (desktopUpdater && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('blackstream:updater-state', desktopUpdater.getState());
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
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

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedNavigationUrl(targetUrl, runtimeConfig.origin)) {
      event.preventDefault();
      if (isSafeExternalUrl(targetUrl)) {
        void shell.openExternal(targetUrl);
      }
    }
  });

  mainWindow.loadURL(runtimeConfig.appUrl);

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
    width: 318,
    height: 496,
    title: 'BLACK STREAM Overlay Control',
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
    width: 390,
    height: 260,
    minWidth: 280,
    minHeight: 190,
    title: 'BLACK STREAM Mini Black',
    frame: false,
    transparent: false,
    resizable: true,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    show: false,
    backgroundColor: '#060608',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: PRELOAD_ADDITIONAL_ARGS,
      contextIsolation: true,
      nodeIntegration: false,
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
  });

  miniBlackWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hideMiniBlackWindow();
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
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('blackstream:overlay-visibility', true);
  }
}

function hideOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.hide();
  }
  overlayVisible = false;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('blackstream:overlay-visibility', false);
  }
}

function showMiniBlackWindow() {
  const win = ensureMiniBlackWindow();
  positionMiniBlackCorner(win);
  win.setAlwaysOnTop(true, 'screen-saver', 1);
  win.showInactive();
  miniBlackVisible = true;
}

function hideMiniBlackWindow() {
  if (miniBlackWindow && !miniBlackWindow.isDestroyed()) {
    miniBlackWindow.hide();
  }
  miniBlackVisible = false;
}

function toggleOverlayFromShortcut() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('blackstream:overlay-shortcut-triggered');
  }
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

function handleManagedShortcutAction(actionId) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('blackstream:global-shortcut-triggered', actionId);
  }
  if (actionId === 'floatingPanelToggle') {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('blackstream:overlay-shortcut-triggered');
    }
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

ipcMain.handle('blackstream:get-runtime-info', () => {
  const updaterState = desktopUpdater ? desktopUpdater.getState() : null;
  return {
    appName: APP_NAME,
    appVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    mode: runtimeConfig.mode,
    platform: process.platform,
    apiBaseUrl: runtimeConfig.apiBaseUrl,
    isUpdaterSupported: Boolean(updaterState && updaterState.supported),
  };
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

ipcMain.on('blackstream:toggle-overlay', (_event, visible) => {
  if (visible) {
    showOverlayWindow();
  } else {
    hideOverlayWindow();
  }
});

ipcMain.on('blackstream:overlay-state', (_event, state) => {
  latestOverlayState = state || null;
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send('blackstream:overlay-state', latestOverlayState);
  }
});

ipcMain.on('blackstream:overlay-command', (_event, cmd) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('blackstream:overlay-command', cmd);
  }
});

ipcMain.on('blackstream:toggle-mini-black', (_event, state) => {
  latestMiniBlackState = state || null;
  if (state && state.active) {
    showMiniBlackWindow();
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

ipcMain.on('blackstream:mini-black-command', (_event, cmd) => {
  if (cmd && cmd.type === 'return-focus' && mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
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
  pendingDesktopSourceSelection = {
    sourceId,
    sourceName,
    processHint,
    sourceKind:
      payload.sourceKind === 'screen' || payload.sourceKind === 'window'
        ? payload.sourceKind
        : inferredKind,
    includeAudio: Boolean(payload.includeAudio),
    selectedAt: Date.now(),
  };
  return { ok: true };
});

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
          ...(isScreen && includeAudio ? { audio: 'loopback' } : {}),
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
  handleIncomingProtocolUrl(rawUrl);
});

app.on('second-instance', (_event, commandLine) => {
  if (Array.isArray(commandLine)) {
    for (const arg of commandLine) {
      if (handleIncomingProtocolUrl(arg)) {
        break;
      }
    }
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

if (hasSingleInstanceLock) {
  app.whenReady().then(() => {
    setupLocalDistProtocol();
    setupDisplayMediaHandler();
    createMainWindow();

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

    ensureOverlayWindow();
    ensureMiniBlackWindow();
    const updater = ensureDesktopUpdater();
    updater.startAutoCheckSchedule();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createMainWindow();
      }
    });
  });
}

app.on('before-quit', () => {
  isQuitting = true;
  if (desktopUpdater) {
    desktopUpdater.stopAutoCheckSchedule();
  }
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
