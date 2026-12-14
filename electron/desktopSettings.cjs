/**
 * BLACK STREAM — Persisted Desktop App Settings & Windows Startup Helper
 *
 * Manages persisted user preferences for the Windows desktop shell:
 * - launchAtLogin ("Iniciar com o Windows") via Electron app.setLoginItemSettings
 *   + deterministic Windows HKCU Run registry synchronization & verification
 *   (handles paths with spaces like `BLACK STREAM.exe`, prevents duplicate legacy
 *   `electron.app.BLACK STREAM` keys, respects disable toggle, and checks
 *   Windows StartupApproved status).
 * - startMinimized ("Iniciar minimizado na bandeja")
 * - closeToTray ("Manter na bandeja ao fechar")
 * - minimizeToTray ("Ocultar na bandeja ao minimizar")
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const WINDOWS_STARTUP_ARG = '--startup';
const START_MINIMIZED_ARG = '--start-minimized';
const WINDOWS_RUN_REGISTRY_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const WINDOWS_STARTUP_APPROVED_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
const WINDOWS_RUN_VALUE_NAME = 'BLACK STREAM';
const LEGACY_WINDOWS_RUN_VALUE_NAMES = Object.freeze([
  'electron.app.BLACK STREAM',
  'com.blackstream.desktop',
]);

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

/**
 * Formats the exact Windows HKCU\...\Run REG_SZ command line, always wrapping
 * the executable path in double quotes so installation paths with spaces
 * (e.g. `C:\Users\...\BLACK STREAM\BLACK STREAM.exe`) launch reliably at boot.
 *
 * Desktop v1.0.6: Appends `--startup` exclusively to the Windows Run entry
 * (plus `--start-minimized` when configured) so automatic Windows boot opens
 * silently in the system tray while manual clicks on Desktop/Start/Taskbar
 * shortcuts ALWAYS open the main window normally.
 */
function buildWindowsRunCommand(execPath, settings = DEFAULT_DESKTOP_SETTINGS) {
  const cleanExec = String(execPath || '')
    .trim()
    .replace(/^"+|"+$/g, '')
    .replace(/[\r\n\0]/g, '');
  if (!cleanExec) return '';
  const sanitized = sanitizeDesktopSettings(settings, DEFAULT_DESKTOP_SETTINGS);
  const quoted = `"${cleanExec}"`;
  return sanitized.startMinimized
    ? `${quoted} ${WINDOWS_STARTUP_ARG} ${START_MINIMIZED_ARG}`
    : `${quoted} ${WINDOWS_STARTUP_ARG}`;
}

function buildWindowsLoginItemSettings(settings, runtime = {}) {
  const sanitized = sanitizeDesktopSettings(settings, DEFAULT_DESKTOP_SETTINGS);
  const args = sanitized.startMinimized
    ? [WINDOWS_STARTUP_ARG, START_MINIMIZED_ARG]
    : [WINDOWS_STARTUP_ARG];
  const payload = {
    openAtLogin: sanitized.launchAtLogin,
    name: WINDOWS_RUN_VALUE_NAME,
    args,
  };
  if (typeof runtime.execPath === 'string' && runtime.execPath.trim()) {
    payload.path = runtime.execPath.trim();
  }
  return payload;
}

function defaultRunRegCommand(args) {
  return execFileSync('reg.exe', args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 4000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function parseRegQueryStringValue(stdout, valueName) {
  const text = String(stdout || '');
  const escaped = valueName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^\\s*${escaped}\\s+REG_(?:EXPAND_)?SZ\\s+(.+?)\\s*$`, 'im').exec(
    text,
  );
  return match ? match[1].trim() : null;
}

/**
 * Parses `reg query ...\StartupApproved\Run /v "<name>"` output.
 * In Windows, the first byte of the 12-byte REG_BINARY value indicates status:
 *  - 02 or 06 (even): enabled
 *  - 03 or 07 (odd): disabled by user in Task Manager / Windows Settings
 */
function parseWindowsStartupApprovedBinary(stdout, valueName = WINDOWS_RUN_VALUE_NAME) {
  const text = String(stdout || '');
  const escaped = valueName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`^\\s*${escaped}\\s+REG_BINARY\\s+([0-9a-fA-F]+)`, 'im').exec(text);
  if (!match || match[1].length < 2) {
    return { present: false, disabled: false, hexPrefix: null };
  }
  const firstByteHex = match[1].slice(0, 2).toLowerCase();
  const firstByte = Number.parseInt(firstByteHex, 16);
  const disabled = Number.isFinite(firstByte) ? (firstByte & 0x01) === 1 : false;
  return { present: true, disabled, hexPrefix: firstByteHex };
}

function deleteRegistryValueQuietly(runReg, keyPath, valueName) {
  try {
    runReg(['delete', keyPath, '/v', valueName, '/f']);
    return true;
  } catch {
    return false;
  }
}

function queryWindowsRunEntry(runReg, valueName = WINDOWS_RUN_VALUE_NAME) {
  try {
    const out = runReg(['query', WINDOWS_RUN_REGISTRY_KEY, '/v', valueName]);
    return parseRegQueryStringValue(out, valueName);
  } catch {
    return null;
  }
}

function queryWindowsStartupApprovedStatus(runReg, valueName = WINDOWS_RUN_VALUE_NAME) {
  try {
    const out = runReg(['query', WINDOWS_STARTUP_APPROVED_KEY, '/v', valueName]);
    return parseWindowsStartupApprovedBinary(out, valueName);
  } catch {
    return { present: false, disabled: false, hexPrefix: null };
  }
}

/**
 * Synchronizes Windows HKCU\...\Run directly so paths with spaces, `--start-minimized`,
 * legacy duplicate key cleanup (`electron.app.BLACK STREAM`), and Windows StartupApproved
 * state behave deterministically across reboots and app updates.
 */
function syncWindowsStartupRegistry(settings, runtime = {}) {
  const sanitized = sanitizeDesktopSettings(settings, DEFAULT_DESKTOP_SETTINGS);
  const runReg =
    typeof runtime.runRegCommand === 'function' ? runtime.runRegCommand : defaultRunRegCommand;
  const execPath = String(runtime.execPath || process.execPath || '').trim();
  const expectedCommand = buildWindowsRunCommand(execPath, sanitized);

  // Always remove legacy duplicate keys written by older Electron defaults so Windows
  // never shows duplicate entries or executes a stale path.
  for (const legacyName of LEGACY_WINDOWS_RUN_VALUE_NAMES) {
    deleteRegistryValueQuietly(runReg, WINDOWS_RUN_REGISTRY_KEY, legacyName);
    deleteRegistryValueQuietly(runReg, WINDOWS_STARTUP_APPROVED_KEY, legacyName);
  }

  if (!sanitized.launchAtLogin) {
    deleteRegistryValueQuietly(runReg, WINDOWS_RUN_REGISTRY_KEY, WINDOWS_RUN_VALUE_NAME);
    const remaining = queryWindowsRunEntry(runReg, WINDOWS_RUN_VALUE_NAME);
    return {
      synced: true,
      verified: remaining === null,
      registryCommand: remaining,
      disabledByWindows: false,
      error: null,
    };
  }

  if (!expectedCommand) {
    return {
      synced: false,
      verified: false,
      registryCommand: null,
      disabledByWindows: false,
      error: 'Caminho do executável inválido para registrar inicialização do Windows.',
    };
  }

  try {
    runReg([
      'add',
      WINDOWS_RUN_REGISTRY_KEY,
      '/v',
      WINDOWS_RUN_VALUE_NAME,
      '/t',
      'REG_SZ',
      '/d',
      expectedCommand,
      '/f',
    ]);

    // If the user explicitly enabled "Iniciar com o Windows" in BLACK STREAM settings,
    // remove any stale StartupApproved disabled override so Windows actually boots the app.
    if (runtime.explicitUserToggle) {
      deleteRegistryValueQuietly(runReg, WINDOWS_STARTUP_APPROVED_KEY, WINDOWS_RUN_VALUE_NAME);
    }

    const actualCommand = queryWindowsRunEntry(runReg, WINDOWS_RUN_VALUE_NAME);
    const approved = queryWindowsStartupApprovedStatus(runReg, WINDOWS_RUN_VALUE_NAME);
    const verified =
      typeof actualCommand === 'string' &&
      actualCommand.toLowerCase() === expectedCommand.toLowerCase();

    return {
      synced: true,
      verified,
      registryCommand: actualCommand,
      disabledByWindows: Boolean(approved.disabled),
      error: verified
        ? null
        : 'O registro de inicialização do Windows não confirmou o comando esperado.',
    };
  } catch (err) {
    return {
      synced: false,
      verified: false,
      registryCommand: null,
      disabledByWindows: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function inspectWindowsStartupStatus(settings, runtime = {}) {
  const sanitized = sanitizeDesktopSettings(settings, DEFAULT_DESKTOP_SETTINGS);
  const platform = runtime.platform || process.platform;
  const isPackaged =
    typeof runtime.isPackaged === 'boolean' ? runtime.isPackaged : false;

  if (platform !== 'win32' || (!isPackaged && !runtime.allowUnpackagedForTest)) {
    return {
      registered: false,
      disabledByWindows: false,
      registryCommand: null,
      matchesExpected: false,
    };
  }

  const runReg =
    typeof runtime.runRegCommand === 'function' ? runtime.runRegCommand : defaultRunRegCommand;
  const expectedCommand = buildWindowsRunCommand(
    runtime.execPath || process.execPath,
    sanitized,
  );
  const actualCommand = queryWindowsRunEntry(runReg, WINDOWS_RUN_VALUE_NAME);
  const approved = queryWindowsStartupApprovedStatus(runReg, WINDOWS_RUN_VALUE_NAME);

  return {
    registered: Boolean(actualCommand),
    disabledByWindows: Boolean(approved.disabled),
    registryCommand: actualCommand,
    matchesExpected: sanitized.launchAtLogin
      ? Boolean(
          actualCommand &&
            expectedCommand &&
            actualCommand.toLowerCase() === expectedCommand.toLowerCase(),
        )
      : actualCommand === null,
  };
}

function applyDesktopLoginItemSettings(appRef, settings, runtime = {}) {
  const sanitized = sanitizeDesktopSettings(settings, DEFAULT_DESKTOP_SETTINGS);
  const platform = runtime.platform || process.platform;
  const isPackaged =
    typeof runtime.isPackaged === 'boolean'
      ? runtime.isPackaged
      : Boolean(appRef && appRef.isPackaged);
  const execPath = runtime.execPath || process.execPath;

  if (platform !== 'win32' && platform !== 'darwin') {
    return { applied: false, supported: false, verified: false, settings: sanitized };
  }

  // Only mutate OS startup registry for packaged builds (or explicit test mocks)
  // so running `electron .` during local development never registers node/electron.exe.
  if (!isPackaged && !runtime.allowUnpackagedForTest) {
    return {
      applied: false,
      supported: true,
      skippedUnpackaged: true,
      verified: false,
      settings: sanitized,
    };
  }

  if (!appRef || typeof appRef.setLoginItemSettings !== 'function') {
    return { applied: false, supported: false, verified: false, settings: sanitized };
  }

  const payload = buildWindowsLoginItemSettings(sanitized, { execPath });
  let electronError = null;

  try {
    appRef.setLoginItemSettings(payload);
    // Clean legacy Electron default key if app is disabling startup
    if (platform === 'win32' && !sanitized.launchAtLogin) {
      for (const legacyName of LEGACY_WINDOWS_RUN_VALUE_NAMES) {
        try {
          appRef.setLoginItemSettings({
            openAtLogin: false,
            name: legacyName,
            path: execPath,
            args: [],
          });
        } catch {
          // ignore legacy cleanup errors
        }
      }
    }
  } catch (err) {
    electronError = err instanceof Error ? err.message : String(err);
  }

  // On Windows, enforce deterministic HKCU\...\Run registry synchronization so paths
  // containing spaces (`BLACK STREAM.exe`) and `--start-minimized` always survive reboot
  // and never duplicate legacy keys.
  if (platform === 'win32' && runtime.syncWindowsRegistry !== false && process.platform === 'win32' || (platform === 'win32' && typeof runtime.runRegCommand === 'function')) {
    const regResult = syncWindowsStartupRegistry(sanitized, {
      execPath,
      runRegCommand: runtime.runRegCommand,
      explicitUserToggle: Boolean(runtime.explicitUserToggle),
    });

    if (regResult.synced && regResult.verified) {
      return {
        applied: true,
        supported: true,
        verified: true,
        registrySynced: true,
        registryCommand: regResult.registryCommand,
        disabledByWindows: regResult.disabledByWindows,
        payload,
        settings: sanitized,
        error: regResult.disabledByWindows
          ? 'A inicialização automática está desativada no Gerenciador de Tarefas do Windows (Aplicativos de Inicialização). Reative o BLACK STREAM por lá se necessário.'
          : null,
      };
    }

    if (electronError && regResult.error) {
      return {
        applied: false,
        supported: true,
        verified: false,
        registrySynced: false,
        registryCommand: regResult.registryCommand,
        disabledByWindows: regResult.disabledByWindows,
        error: regResult.error || electronError,
        payload,
        settings: sanitized,
      };
    }

    return {
      applied: !electronError || regResult.synced,
      supported: true,
      verified: regResult.verified,
      registrySynced: regResult.synced,
      registryCommand: regResult.registryCommand,
      disabledByWindows: regResult.disabledByWindows,
      payload,
      settings: sanitized,
      error: regResult.error || electronError || null,
    };
  }

  if (electronError) {
    return {
      applied: false,
      supported: true,
      verified: false,
      error: electronError,
      payload,
      settings: sanitized,
    };
  }

  return {
    applied: true,
    supported: true,
    verified: true,
    payload,
    settings: sanitized,
  };
}

/**
 * Desktop v1.0.6: Distinguish Windows automatic startup from manual launch.
 *
 * - Manual launches (Desktop icon, Start Menu, Taskbar, direct .exe) have NO
 *   `--startup` or `--start-minimized` argument -> ALWAYS return `false` so
 *   the main window opens visibly in the foreground.
 * - Windows auto-start (HKCU Run entry) passes `--startup` (and optionally
 *   `--start-minimized`) -> return `true` so it starts silently in the tray.
 */
function shouldLaunchHiddenToTray(argv = [], _settings = DEFAULT_DESKTOP_SETTINGS) {
  const list = Array.isArray(argv) ? argv : [];
  return list.includes(WINDOWS_STARTUP_ARG) || list.includes(START_MINIMIZED_ARG);
}

function isMinimizedSecondInstanceArgv(argv = []) {
  return (
    Array.isArray(argv) &&
    (argv.includes(WINDOWS_STARTUP_ARG) || argv.includes(START_MINIMIZED_ARG))
  );
}

function shouldHideToTrayOnClose({ isQuitting, isBroadcastLive, settings }) {
  if (isQuitting) return false;
  if (isBroadcastLive) return true;
  return Boolean(settings && settings.closeToTray);
}

module.exports = {
  DEFAULT_DESKTOP_SETTINGS,
  LEGACY_WINDOWS_RUN_VALUE_NAMES,
  START_MINIMIZED_ARG,
  WINDOWS_RUN_REGISTRY_KEY,
  WINDOWS_RUN_VALUE_NAME,
  WINDOWS_STARTUP_APPROVED_KEY,
  WINDOWS_STARTUP_ARG,
  applyDesktopLoginItemSettings,
  buildWindowsLoginItemSettings,
  buildWindowsRunCommand,
  inspectWindowsStartupStatus,
  isMinimizedSecondInstanceArgv,
  loadDesktopSettings,
  parseRegQueryStringValue,
  parseWindowsStartupApprovedBinary,
  resolveDesktopSettingsPath,
  sanitizeDesktopSettings,
  saveDesktopSettings,
  shouldHideToTrayOnClose,
  shouldLaunchHiddenToTray,
  syncWindowsStartupRegistry,
};
