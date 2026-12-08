const { contextBridge, ipcRenderer } = require('electron');

function normalizePreloadHttpUrl(rawValue) {
  if (typeof rawValue !== 'string') return null;
  const candidate = rawValue.trim();
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    }
  } catch {
    // ignore invalid runtime arg
  }
  return null;
}

function readPreloadApiBaseUrl() {
  const prefix = '--blackstream-api-url=';
  const arg = Array.isArray(process.argv)
    ? process.argv.find((item) => typeof item === 'string' && item.startsWith(prefix))
    : null;
  if (arg) {
    const fromArg = normalizePreloadHttpUrl(arg.slice(prefix.length));
    if (fromArg) return fromArg;
  }
  try {
    const fromIpc = ipcRenderer.sendSync('blackstream:get-api-base-url-sync');
    return normalizePreloadHttpUrl(fromIpc);
  } catch {
    return null;
  }
}

contextBridge.exposeInMainWorld('blackStreamDesktop', {
  isElectronDesktop: true,
  platform: process.platform,
  isWindowsDesktop: process.platform === 'win32',
  isDesktopOverlaySupported: true,
  isDesktopOAuthSupported: true,
  isDesktopUpdaterSupported: true,
  isDesktopTraySupported: true,
  isDesktopPerformanceEngineSupported: process.platform === 'win32',
  apiBaseUrl: readPreloadApiBaseUrl(),
  registerOverlayShortcut: async (accelerator, onTrigger) => {
    ipcRenderer.removeAllListeners('blackstream:overlay-shortcut-triggered');
    ipcRenderer.on('blackstream:overlay-shortcut-triggered', () => {
      if (typeof onTrigger === 'function') {
        onTrigger();
      }
    });
    return ipcRenderer.invoke('blackstream:register-shortcut', accelerator);
  },
  unregisterOverlayShortcut: () => {
    ipcRenderer.removeAllListeners('blackstream:overlay-shortcut-triggered');
    ipcRenderer.send('blackstream:unregister-shortcut');
  },
  toggleAlwaysOnTopOverlay: (visible) => {
    ipcRenderer.send('blackstream:toggle-overlay', Boolean(visible));
  },
  onOverlayVisibilityChanged: (cb) => {
    const listener = (_event, visible) => {
      if (typeof cb === 'function') cb(Boolean(visible));
    };
    ipcRenderer.on('blackstream:overlay-visibility', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:overlay-visibility', listener);
    };
  },
  syncGlobalShortcuts: (items) =>
    ipcRenderer.invoke('blackstream:sync-global-shortcuts', items),
  unregisterAllGlobalShortcuts: () => {
    ipcRenderer.send('blackstream:unregister-all-shortcuts');
  },
  onGlobalShortcutTriggered: (cb) => {
    const listener = (_event, actionId) => {
      if (typeof cb === 'function' && typeof actionId === 'string') {
        cb(actionId);
      }
    };
    ipcRenderer.on('blackstream:global-shortcut-triggered', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:global-shortcut-triggered', listener);
    };
  },
  updateElectronOverlayState: (state) => {
    ipcRenderer.send('blackstream:overlay-state', state);
  },
  onElectronOverlayState: (cb) => {
    const listener = (_event, state) => {
      if (typeof cb === 'function') cb(state);
    };
    ipcRenderer.on('blackstream:overlay-state', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:overlay-state', listener);
    };
  },
  sendElectronOverlayCommand: (cmd) => {
    ipcRenderer.send('blackstream:overlay-command', cmd);
  },
  onElectronOverlayCommand: (cb) => {
    const listener = (_event, cmd) => {
      if (typeof cb === 'function') cb(cmd);
    };
    ipcRenderer.on('blackstream:overlay-command', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:overlay-command', listener);
    };
  },
  toggleElectronMiniBlack: (state) => {
    ipcRenderer.send('blackstream:toggle-mini-black', state);
  },
  sendElectronMiniBlackFrame: (dataUrl) => {
    ipcRenderer.send('blackstream:mini-black-frame', dataUrl);
  },
  onElectronMiniBlackState: (cb) => {
    const listener = (_event, state) => {
      if (typeof cb === 'function') cb(state);
    };
    ipcRenderer.on('blackstream:mini-black-state', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:mini-black-state', listener);
    };
  },
  onElectronMiniBlackFrame: (cb) => {
    const listener = (_event, dataUrl) => {
      if (typeof cb === 'function') cb(dataUrl);
    };
    ipcRenderer.on('blackstream:mini-black-frame', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:mini-black-frame', listener);
    };
  },
  sendElectronMiniBlackCommand: (cmd) => {
    ipcRenderer.send('blackstream:mini-black-command', cmd);
  },
  onElectronMiniBlackCommand: (cb) => {
    const listener = (_event, cmd) => {
      if (typeof cb === 'function') cb(cmd);
    };
    ipcRenderer.on('blackstream:mini-black-command', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:mini-black-command', listener);
    };
  },
  listDesktopSources: (options) =>
    ipcRenderer.invoke('blackstream:list-desktop-sources', options),
  fetchDesktopSourceThumbnails: (options) =>
    ipcRenderer.invoke('blackstream:fetch-desktop-thumbnails', options),
  selectDesktopSource: (payload) =>
    ipcRenderer.invoke('blackstream:select-desktop-source', payload),
  onDesktopSelectionResolved: (cb) => {
    const listener = (_event, payload) => {
      if (typeof cb === 'function' && payload && typeof payload === 'object') {
        cb(payload);
      }
    };
    ipcRenderer.on('blackstream:desktop-selection-resolved', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:desktop-selection-resolved', listener);
    };
  },
  getDesktopRuntimeInfo: () =>
    ipcRenderer.invoke('blackstream:get-runtime-info'),
  getDesktopDiagnostics: () =>
    ipcRenderer.invoke('blackstream:get-desktop-diagnostics'),
  startDesktopOAuthSession: () =>
    ipcRenderer.invoke('blackstream:start-desktop-oauth-session'),
  cancelDesktopOAuthSession: () =>
    ipcRenderer.invoke('blackstream:cancel-desktop-oauth-session'),
  ackDesktopOAuthCallback: (code) =>
    ipcRenderer.invoke('blackstream:ack-oauth-callback', code),
  proxyDesktopApiFetch: (payload) =>
    ipcRenderer.invoke('blackstream:proxy-api-fetch', payload),
  clearDesktopApiCookies: () =>
    ipcRenderer.invoke('blackstream:clear-desktop-api-cookies'),
  openExternalOAuthUrl: (url) =>
    ipcRenderer.invoke('blackstream:open-oauth-external', url),
  onDesktopOAuthCallback: (cb) => {
    const listener = (_event, payload) => {
      if (typeof cb === 'function' && payload && typeof payload === 'object') {
        cb(payload);
      }
    };
    ipcRenderer.on('blackstream:oauth-callback', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:oauth-callback', listener);
    };
  },
  consumePendingDesktopOAuthCallback: () =>
    ipcRenderer.invoke('blackstream:consume-pending-oauth-callback'),
  getUpdaterState: () =>
    ipcRenderer.invoke('blackstream:updater-get-state'),
  checkForDesktopUpdates: () =>
    ipcRenderer.invoke('blackstream:updater-check'),
  downloadDesktopUpdate: () =>
    ipcRenderer.invoke('blackstream:updater-download'),
  deferDesktopUpdate: () =>
    ipcRenderer.invoke('blackstream:updater-defer'),
  installDesktopUpdateAndRestart: () =>
    ipcRenderer.invoke('blackstream:updater-install'),
  onDesktopUpdaterState: (cb) => {
    const listener = (_event, payload) => {
      if (typeof cb === 'function' && payload && typeof payload === 'object') {
        cb(payload);
      }
    };
    ipcRenderer.on('blackstream:updater-state', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:updater-state', listener);
    };
  },
  getDesktopSettings: () =>
    ipcRenderer.invoke('blackstream:get-desktop-settings'),
  updateDesktopSettings: (patch) =>
    ipcRenderer.invoke('blackstream:update-desktop-settings', patch),
  getDesktopPerformanceTelemetry: () =>
    ipcRenderer.invoke('blackstream:get-desktop-performance-telemetry'),
  setDesktopCaptureEngine: (captureEngine) =>
    ipcRenderer.invoke('blackstream:set-desktop-capture-engine', captureEngine),
  openMainWindow: (targetView) => {
    ipcRenderer.send('blackstream:open-main-window', targetView);
  },
  setDesktopLiveState: (isLive) => {
    ipcRenderer.send('blackstream:set-live-state', Boolean(isLive));
  },
  copyTextToClipboard: (text) =>
    ipcRenderer.invoke('blackstream:copy-text', text),
  onDesktopShellCommand: (cb) => {
    const listener = (_event, cmd) => {
      if (typeof cb === 'function' && cmd && typeof cmd === 'object') {
        cb(cmd);
      }
    };
    ipcRenderer.on('blackstream:shell-command', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:shell-command', listener);
    };
  },
});
