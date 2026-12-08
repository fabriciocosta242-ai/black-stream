/**
 * BLACK STREAM — Electron Desktop Windows Foreground Focus & Protocol Helpers
 *
 * Pure CommonJS helpers used exclusively by electron/main.cjs to:
 *  1. Restore and bring the main BrowserWindow to the foreground reliably on
 *     Windows 10/11 (even when minimized or hidden to tray) WITHOUT ever
 *     leaving the window permanently pinned always-on-top.
 *  2. Register the `blackstream://` custom URL protocol cleanly at runtime on
 *     Windows, including packaged per-user installs.
 */

const DEFAULT_TOP_PULSE_MS = 160;

function createWindowForegroundController(options = {}) {
  const platform =
    typeof options.platform === 'string' ? options.platform : process.platform;
  const topPulseMs =
    typeof options.topPulseMs === 'number' && options.topPulseMs >= 0
      ? options.topPulseMs
      : DEFAULT_TOP_PULSE_MS;
  const setTimer =
    typeof options.setTimeout === 'function' ? options.setTimeout : setTimeout;
  const clearTimer =
    typeof options.clearTimeout === 'function' ? options.clearTimeout : clearTimeout;

  let activePulseTimer = null;

  function clearPendingPulse() {
    if (activePulseTimer !== null) {
      clearTimer(activePulseTimer);
      activePulseTimer = null;
    }
  }

  function releaseAlwaysOnTopSafely(win) {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
      return;
    }
    try {
      if (typeof win.setAlwaysOnTop === 'function') {
        win.setAlwaysOnTop(false);
      }
    } catch {
      // Ignore teardown errors
    }
  }

  /**
   * Restores a minimized/hidden main window and brings it to the foreground.
   * On Windows 10/11, uses a brief, guaranteed-released alwaysOnTop pulse plus
   * app.focus({ steal: true }) and moveTop() to cooperate with SetForegroundWindow.
   */
  function bringToForeground(win, appRef, meta = {}) {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) {
      return {
        ok: false,
        reason: meta.reason || 'unknown',
        wasMinimized: false,
        wasHidden: false,
        usedTopPulse: false,
        focused: false,
      };
    }

    const wasMinimized =
      typeof win.isMinimized === 'function' ? Boolean(win.isMinimized()) : false;
    const wasHidden =
      typeof win.isVisible === 'function' ? !win.isVisible() : false;

    try {
      if (wasMinimized && typeof win.restore === 'function') {
        win.restore();
      }
      if (typeof win.show === 'function') {
        win.show();
      }
    } catch {
      // Continue trying to focus
    }

    let usedTopPulse = false;
    if (platform === 'win32' && typeof win.setAlwaysOnTop === 'function') {
      clearPendingPulse();
      try {
        // Temporary screen-saver pulse helps Windows lift the window above the
        // external browser, and is ALWAYS reverted to false shortly afterwards.
        win.setAlwaysOnTop(true, 'screen-saver');
        usedTopPulse = true;
      } catch {
        usedTopPulse = false;
      }
    }

    try {
      if (typeof win.moveTop === 'function') {
        win.moveTop();
      }
      if (appRef && typeof appRef.focus === 'function') {
        try {
          appRef.focus({ steal: true });
        } catch {
          appRef.focus();
        }
      }
      if (typeof win.focus === 'function') {
        win.focus();
      }
    } catch {
      // Never crash on focus attempt
    }

    if (usedTopPulse) {
      if (topPulseMs === 0) {
        releaseAlwaysOnTopSafely(win);
      } else {
        activePulseTimer = setTimer(() => {
          activePulseTimer = null;
          releaseAlwaysOnTopSafely(win);
        }, topPulseMs);
        if (activePulseTimer && typeof activePulseTimer.unref === 'function') {
          activePulseTimer.unref();
        }
      }
    }

    const focused =
      typeof win.isFocused === 'function' ? Boolean(win.isFocused()) : true;

    // If Windows still withheld foreground lock, gently signal in taskbar so the
    // user sees the window immediately without getting stuck behind the browser.
    if (!focused && platform === 'win32' && typeof win.flashFrame === 'function') {
      try {
        win.flashFrame(true);
      } catch {
        // ignore
      }
    }

    return {
      ok: true,
      reason: meta.reason || 'unknown',
      wasMinimized,
      wasHidden,
      usedTopPulse,
      focused,
    };
  }

  return {
    bringToForeground,
    clearPendingPulse,
  };
}

/**
 * Registers the custom protocol client (`blackstream://`) with Electron/Windows.
 * In packaged Windows apps, explicitly passes `process.execPath` so HKCU registry
 * keys always point to the active installation path even after moving/reinstalling.
 */
function registerDesktopProtocolClient(appRef, options = {}) {
  const scheme = String(options.scheme || 'blackstream').trim().toLowerCase();
  const isPackaged = Boolean(options.isPackaged);
  const isSmokeTest = Boolean(options.isSmokeTest);
  const platform =
    typeof options.platform === 'string' ? options.platform : process.platform;
  const execPath =
    typeof options.execPath === 'string' && options.execPath.trim()
      ? options.execPath.trim()
      : process.execPath;

  if (!scheme || !appRef || typeof appRef.setAsDefaultProtocolClient !== 'function') {
    return { registered: false, skipped: true, reason: 'unavailable' };
  }
  if (isSmokeTest) {
    return { registered: false, skipped: true, reason: 'smoke-test' };
  }
  if (!isPackaged) {
    return { registered: false, skipped: true, reason: 'unpackaged-dev' };
  }

  try {
    const ok =
      platform === 'win32'
        ? Boolean(appRef.setAsDefaultProtocolClient(scheme, execPath, []))
        : Boolean(appRef.setAsDefaultProtocolClient(scheme));
    const isDefault =
      typeof appRef.isDefaultProtocolClient === 'function'
        ? Boolean(
            platform === 'win32'
              ? appRef.isDefaultProtocolClient(scheme, execPath, [])
              : appRef.isDefaultProtocolClient(scheme),
          )
        : ok;
    return {
      registered: ok || isDefault,
      skipped: false,
      reason: ok || isDefault ? 'registered' : 'os-declined',
    };
  } catch (err) {
    return {
      registered: false,
      skipped: false,
      reason: err instanceof Error ? err.message : 'register-error',
    };
  }
}

/**
 * Coordinates incoming `blackstream://` protocol URLs across all Electron
 * lifecycle stages without ever creating a BrowserWindow before `app.whenReady()`
 * or executing any window/protocol logic inside a rejected second instance.
 */
function createDesktopProtocolLifecycle(options = {}) {
  const parseOAuthCallbackUrl =
    typeof options.parseOAuthCallbackUrl === 'function'
      ? options.parseOAuthCallbackUrl
      : () => null;
  const isFocusProtocolUrl =
    typeof options.isFocusProtocolUrl === 'function'
      ? options.isFocusProtocolUrl
      : () => false;
  const isAppReady =
    typeof options.isAppReady === 'function' ? options.isAppReady : () => false;
  const hasSingleInstanceLock =
    typeof options.hasSingleInstanceLock === 'function'
      ? options.hasSingleInstanceLock
      : () => true;
  const onDispatchOAuthCallback =
    typeof options.onDispatchOAuthCallback === 'function'
      ? options.onDispatchOAuthCallback
      : () => {};
  const onFocusWindow =
    typeof options.onFocusWindow === 'function' ? options.onFocusWindow : () => {};

  let pendingColdStartCallback = null;
  let pendingFocusReason = null;

  function markPendingFocus(reason = 'deferred-focus') {
    if (!hasSingleInstanceLock()) return false;
    pendingFocusReason = reason;
    return true;
  }

  function handleProtocolUrl(rawUrl) {
    if (!hasSingleInstanceLock()) {
      return {
        handled: false,
        deferred: false,
        kind: null,
        ignoredReason: 'no-single-instance-lock',
      };
    }

    const parsedCallback = parseOAuthCallbackUrl(rawUrl);
    if (parsedCallback) {
      const payload = { ...parsedCallback, source: 'protocol' };
      if (!isAppReady()) {
        pendingColdStartCallback = payload;
        pendingFocusReason = 'cold-start-oauth-callback';
        return {
          handled: true,
          deferred: true,
          kind: 'oauth-callback',
          ignoredReason: null,
        };
      }
      onDispatchOAuthCallback(payload);
      return {
        handled: true,
        deferred: false,
        kind: 'oauth-callback',
        ignoredReason: null,
      };
    }

    if (isFocusProtocolUrl(rawUrl)) {
      if (!isAppReady()) {
        pendingFocusReason = 'cold-start-protocol-focus';
        return {
          handled: true,
          deferred: true,
          kind: 'focus',
          ignoredReason: null,
        };
      }
      onFocusWindow('protocol-focus');
      return {
        handled: true,
        deferred: false,
        kind: 'focus',
        ignoredReason: null,
      };
    }

    return {
      handled: false,
      deferred: false,
      kind: null,
      ignoredReason: 'unrecognized-url',
    };
  }

  function handleArgv(argv) {
    if (!hasSingleInstanceLock()) {
      return {
        handled: false,
        deferred: false,
        kind: null,
        ignoredReason: 'no-single-instance-lock',
      };
    }
    if (!Array.isArray(argv)) {
      return {
        handled: false,
        deferred: false,
        kind: null,
        ignoredReason: 'invalid-argv',
      };
    }
    for (const arg of argv) {
      const result = handleProtocolUrl(arg);
      if (result.handled) {
        return result;
      }
    }
    return {
      handled: false,
      deferred: false,
      kind: null,
      ignoredReason: 'no-protocol-arg',
    };
  }

  function hasPendingStartupAction() {
    return Boolean(pendingColdStartCallback || pendingFocusReason);
  }

  function flushPendingOnReady() {
    if (!hasSingleInstanceLock() || !isAppReady()) {
      return { flushed: false, kind: null };
    }
    if (pendingColdStartCallback) {
      const payload = pendingColdStartCallback;
      pendingColdStartCallback = null;
      pendingFocusReason = null;
      onDispatchOAuthCallback(payload);
      return { flushed: true, kind: 'oauth-callback' };
    }
    if (pendingFocusReason) {
      const reason = pendingFocusReason;
      pendingFocusReason = null;
      onFocusWindow(reason);
      return { flushed: true, kind: 'focus' };
    }
    return { flushed: false, kind: null };
  }

  return {
    handleProtocolUrl,
    handleArgv,
    markPendingFocus,
    hasPendingStartupAction,
    flushPendingOnReady,
  };
}

module.exports = {
  DEFAULT_TOP_PULSE_MS,
  createDesktopProtocolLifecycle,
  createWindowForegroundController,
  registerDesktopProtocolClient,
};
