const { contextBridge, ipcRenderer } = require('electron');

const DEPRECATED_PRELOAD_API_HOSTS = new Set(['black-stream.onrender.com']);

function normalizePreloadHttpUrl(rawValue) {
  if (typeof rawValue !== 'string') return null;
  const candidate = rawValue.trim();
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      if (DEPRECATED_PRELOAD_API_HOSTS.has(parsed.hostname.toLowerCase())) {
        return null;
      }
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

function readPreloadPublicConfig() {
  try {
    const raw = ipcRenderer.sendSync('blackstream:get-public-config-sync');
    if (!raw || typeof raw !== 'object') return null;
    const apiBaseUrl = normalizePreloadHttpUrl(raw.apiBaseUrl);
    const supabaseUrl =
      typeof raw.supabaseUrl === 'string' ? raw.supabaseUrl.trim() : '';
    const supabasePublishableKey =
      typeof raw.supabasePublishableKey === 'string'
        ? raw.supabasePublishableKey.trim()
        : '';
    if (!apiBaseUrl && !supabaseUrl && !supabasePublishableKey) {
      return null;
    }
    return {
      apiBaseUrl,
      supabaseUrl,
      supabasePublishableKey,
    };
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
  isDesktopSmartAudioSupported: process.platform === 'win32',
  apiBaseUrl: readPreloadApiBaseUrl(),
  publicConfig: readPreloadPublicConfig(),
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
  sendElectronMiniBlackFrameBinary: (packet) => {
    ipcRenderer.send('blackstream:mini-black-frame-binary', packet);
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
  onElectronMiniBlackFrameBinary: (cb) => {
    const listener = (_event, packet) => {
      if (typeof cb === 'function' && packet && typeof packet === 'object') {
        cb(packet);
      }
    };
    ipcRenderer.on('blackstream:mini-black-frame-binary', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:mini-black-frame-binary', listener);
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
  onElectronMiniBlackWindowState: (cb) => {
    const listener = (_event, windowState) => {
      if (typeof cb === 'function' && windowState && typeof windowState === 'object') {
        cb(windowState);
      }
    };
    ipcRenderer.on('blackstream:mini-black-window-state', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:mini-black-window-state', listener);
    };
  },
  getMiniBlackState: () =>
    ipcRenderer.invoke('blackstream:mini-black-get-state'),
  notifyMiniBlackReady: () => {
    ipcRenderer.send('blackstream:mini-black-ready');
  },
  onElectronMiniBlackReady: (cb) => {
    const listener = () => {
      if (typeof cb === 'function') cb();
    };
    ipcRenderer.on('blackstream:mini-black-ready', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:mini-black-ready', listener);
    };
  },
  sendElectronMiniBlackFrameAck: (sequence) => {
    ipcRenderer.send('blackstream:mini-black-frame-ack', sequence);
  },
  onElectronMiniBlackFrameAck: (cb) => {
    const listener = (_event, sequence) => {
      if (typeof cb === 'function') cb(sequence);
    };
    ipcRenderer.on('blackstream:mini-black-frame-ack', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:mini-black-frame-ack', listener);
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
  getWindowsAudioCapabilities: () =>
    ipcRenderer.invoke('blackstream:windows-audio-capabilities'),
  listWindowsAudioApps: () =>
    ipcRenderer.invoke('blackstream:windows-audio-list-apps'),
  resolveWindowsWindowProcess: (payload) =>
    ipcRenderer.invoke('blackstream:windows-audio-resolve-window', payload),
  startWindowsAudioSession: (config) =>
    ipcRenderer.invoke('blackstream:windows-audio-start', config),
  updateWindowsAudioMixer: (update) =>
    ipcRenderer.invoke('blackstream:windows-audio-update-mixer', update),
  stopWindowsAudioSession: () =>
    ipcRenderer.invoke('blackstream:windows-audio-stop'),
  onWindowsAudioPcm: (cb) => {
    const listener = (_event, packet) => {
      if (typeof cb === 'function' && packet && typeof packet === 'object') {
        cb(packet);
      }
    };
    ipcRenderer.on('blackstream:windows-audio-pcm', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:windows-audio-pcm', listener);
    };
  },
  onWindowsAudioState: (cb) => {
    const listener = (_event, state) => {
      if (typeof cb === 'function' && state && typeof state === 'object') {
        cb(state);
      }
    };
    ipcRenderer.on('blackstream:windows-audio-state', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:windows-audio-state', listener);
    };
  },
  getDesktopRuntimeInfo: () =>
    ipcRenderer.invoke('blackstream:get-runtime-info'),
  refreshDesktopPublicConfig: () =>
    ipcRenderer.invoke('blackstream:refresh-public-config'),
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
  openDesktopManualUpdateDownload: () =>
    ipcRenderer.invoke('blackstream:updater-open-manual-download'),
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
  setDesktopGpuPreference: (gpuPreference) =>
    ipcRenderer.invoke('blackstream:set-desktop-gpu-preference', gpuPreference),
  getExperimentalNativeEngineStatus: () =>
    ipcRenderer.invoke('blackstream:native-engine-status'),
  setExperimentalNativeEngineEnabled: (payload) =>
    ipcRenderer.invoke('blackstream:native-engine-set-enabled', payload),
  startExperimentalNativeEngineSession: (config) =>
    ipcRenderer.invoke('blackstream:native-engine-start', config),
  sendExperimentalNativeEngineSignal: (envelope) =>
    ipcRenderer.invoke('blackstream:native-engine-signal', envelope),
  getExperimentalNativeEngineStats: () =>
    ipcRenderer.invoke('blackstream:native-engine-stats'),
  setExperimentalNativeEngineAudioControl: (patch) =>
    ipcRenderer.invoke('blackstream:native-engine-audio-control', patch),
  setExperimentalNativeEngineBitrate: (bitrateMbps) =>
    ipcRenderer.invoke('blackstream:native-engine-set-bitrate', bitrateMbps),
  stopExperimentalNativeEngineSession: () =>
    ipcRenderer.invoke('blackstream:native-engine-stop'),
  onExperimentalNativeEngineEvent: (cb) => {
    const listener = (_event, payload) => {
      if (typeof cb === 'function' && payload && typeof payload === 'object') {
        cb(payload);
      }
    };
    ipcRenderer.on('blackstream:native-engine-event', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:native-engine-event', listener);
    };
  },
  relaunchDesktopApp: () =>
    ipcRenderer.invoke('blackstream:relaunch-desktop-app'),
  openMainWindow: (targetView) => {
    ipcRenderer.send('blackstream:open-main-window', targetView);
  },
  setDesktopLiveState: (isLive) => {
    ipcRenderer.send('blackstream:set-live-state', Boolean(isLive));
  },
  setActiveDesktopBroadcastSession: (payload) => {
    ipcRenderer.send('blackstream:set-active-broadcast-session', payload ?? null);
  },
  endDesktopBroadcastSession: (payload) =>
    ipcRenderer.invoke('blackstream:end-active-broadcast-session', payload ?? null),
  setDesktopActivityState: (payload) => {
    ipcRenderer.send('blackstream:set-desktop-activity-state', payload);
  },
  getDesktopResourceState: () =>
    ipcRenderer.invoke('blackstream:get-desktop-resource-state'),
  onDesktopPowerState: (cb) => {
    const listener = (_event, state) => {
      if (typeof cb === 'function' && state && typeof state === 'object') {
        cb(state);
      }
    };
    ipcRenderer.on('blackstream:desktop-power-state', listener);
    return () => {
      ipcRenderer.removeListener('blackstream:desktop-power-state', listener);
    };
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
