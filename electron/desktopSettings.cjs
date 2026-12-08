/**
 * BLACK STREAM — Persisted Desktop App Settings & Windows Startup Helper
 *
 * Manages persisted user preferences for the Windows desktop shell:
 * - launchAtLogin ("Iniciar com o Windows") via Electron app.setLoginItemSettings
 * - startMinimized ("Iniciar minimizado na bandeja")
 * - closeToTray ("Manter na bandeja ao fechar")
 * - minimizeToTray ("Ocultar na bandeja ao minimizar")
 */
const fs = require('node:fs');
const path = require('node:path');

const START_MINIMIZED_ARG = '--start-minimized';

const DEFAULT_DESKTOP_SETTINGS = Object.freeze({
  launchAtLogin: false,
  startMinimized: false,
  closeToTray: true,
  minimizeToTray: false,
});

function sanitizeDesktopSettings(raw, fallback = DEFAULT_DESKTOP_SETTINGS) {
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_DESKTOP_SETTINGS;
  const input = raw && typeof raw === 'object' ? raw : {};
  const launchAtLogin =
    typeof input.launchAtLogin === 'boolean'
      ? input.launchAtLogin
      : Boolean(base.launchAtLogin);
  const startMinimized =
    typeof input.startMinimized === 'boolean'
      ? input.startMinimized
      : Boolean(base.startMinimized);
  const closeToTray =
    typeof input.closeToTray === 'boolean'
      ? input.closeToTray
      : Boolean(base.closeToTray);
  const minimizeToTray =
    typeof input.minimizeToTray === 'boolean'
      ? input.minimizeToTray
      : Boolean(base.minimizeToTray);

  return {
    launchAtLogin,
    startMinimized,
    closeToTray,
    minimizeToTray,
  };
}

function resolveDesktopSettingsPath(userDataDir) {
  return path.join(String(userDataDir || '.'), 'desktop-settings.json');
}

function loadDesktopSettings(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) {
      return { ...DEFAULT_DESKTOP_SETTINGS };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return sanitizeDesktopSettings(parsed, DEFAULT_DESKTOP_SETTINGS);
  } catch {
    return { ...DEFAULT_DESKTOP_SETTINGS };
  }
}

function saveDesktopSettings(filePath, settings) {
  const sanitized = sanitizeDesktopSettings(settings, DEFAULT_DESKTOP_SETTINGS);
  if (!filePath) return sanitized;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(sanitized, null, 2)}\n`, 'utf8');
  } catch {
    // Ignore write failure on read-only userData path
  }
  return sanitized;
}

function buildWindowsLoginItemSettings(settings, runtime = {}) {
  const sanitized = sanitizeDesktopSettings(settings, DEFAULT_DESKTOP_SETTINGS);
  const args = sanitized.startMinimized ? [START_MINIMIZED_ARG] : [];
  const payload = {
    openAtLogin: sanitized.launchAtLogin,
    args,
  };
  if (typeof runtime.execPath === 'string' && runtime.execPath.trim()) {
    payload.path = runtime.execPath.trim();
  }
  return payload;
}

function applyDesktopLoginItemSettings(appRef, settings, runtime = {}) {
  const sanitized = sanitizeDesktopSettings(settings, DEFAULT_DESKTOP_SETTINGS);
  const platform = runtime.platform || process.platform;
  const isPackaged =
    typeof runtime.isPackaged === 'boolean'
      ? runtime.isPackaged
      : Boolean(appRef && appRef.isPackaged);

  if (platform !== 'win32' && platform !== 'darwin') {
    return { applied: false, supported: false, settings: sanitized };
  }

  // Only mutate OS startup registry for packaged builds (or explicit test mocks)
  // so running `electron .` during local development never registers node/electron.exe.
  if (!isPackaged && !runtime.allowUnpackagedForTest) {
    return { applied: false, supported: true, skippedUnpackaged: true, settings: sanitized };
  }

  if (!appRef || typeof appRef.setLoginItemSettings !== 'function') {
    return { applied: false, supported: false, settings: sanitized };
  }

  try {
    const payload = buildWindowsLoginItemSettings(sanitized, {
      execPath: runtime.execPath || process.execPath,
    });
    appRef.setLoginItemSettings(payload);
    return { applied: true, supported: true, payload, settings: sanitized };
  } catch (err) {
    return {
      applied: false,
      supported: true,
      error: err instanceof Error ? err.message : String(err),
      settings: sanitized,
    };
  }
}

function shouldLaunchHiddenToTray(argv = [], settings = DEFAULT_DESKTOP_SETTINGS) {
  const list = Array.isArray(argv) ? argv : [];
  if (list.includes(START_MINIMIZED_ARG)) {
    return true;
  }
  return Boolean(settings && settings.startMinimized);
}

function shouldHideToTrayOnClose({ isQuitting, isBroadcastLive, settings }) {
  if (isQuitting) return false;
  if (isBroadcastLive) return true;
  return Boolean(settings && settings.closeToTray);
}

module.exports = {
  DEFAULT_DESKTOP_SETTINGS,
  START_MINIMIZED_ARG,
  applyDesktopLoginItemSettings,
  buildWindowsLoginItemSettings,
  loadDesktopSettings,
  resolveDesktopSettingsPath,
  sanitizeDesktopSettings,
  saveDesktopSettings,
  shouldHideToTrayOnClose,
  shouldLaunchHiddenToTray,
};
