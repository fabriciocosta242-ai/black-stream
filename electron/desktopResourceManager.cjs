'use strict';

/**
 * BLACK STREAM Desktop (Windows) — State-Based Resource & GPU Power Manager
 *
 * Eliminates idle GPU drain (e.g. when a game like Fortnite is running in the
 * foreground while BLACK STREAM sits open/idle or minimized in the tray)
 * WITHOUT globally disabling hardware acceleration or hurting active
 * broadcasting / watching / Mini Tela playback.
 *
 * States:
 *   - 'idle'           : App open, not broadcasting and not watching.
 *   - 'broadcasting'   : Active live screen/window capture + WebRTC encode.
 *   - 'watching'       : Active remote stream playback (main window or Mini Tela).
 *   - 'minimized-tray' : Main window hidden/minimized to tray with no active stream.
 */

const ACTIVITY_STATES = Object.freeze({
  IDLE: 'idle',
  BROADCASTING: 'broadcasting',
  WATCHING: 'watching',
  MINIMIZED_TRAY: 'minimized-tray',
});

const WINDOW_POWER_STATES = Object.freeze({
  ACTIVE: 'active',
  UNFOCUSED: 'unfocused',
  HIDDEN: 'hidden',
});

function sanitizeActivityState(raw) {
  if (raw === ACTIVITY_STATES.BROADCASTING) return ACTIVITY_STATES.BROADCASTING;
  if (raw === ACTIVITY_STATES.WATCHING) return ACTIVITY_STATES.WATCHING;
  if (raw === ACTIVITY_STATES.MINIMIZED_TRAY) return ACTIVITY_STATES.MINIMIZED_TRAY;
  return ACTIVITY_STATES.IDLE;
}

function sanitizeWindowPowerState(raw) {
  if (raw === WINDOW_POWER_STATES.ACTIVE) return WINDOW_POWER_STATES.ACTIVE;
  if (raw === WINDOW_POWER_STATES.HIDDEN) return WINDOW_POWER_STATES.HIDDEN;
  return WINDOW_POWER_STATES.UNFOCUSED;
}

/**
 * Resolves the exact Desktop resource policy from current runtime state.
 * Pure & deterministic so it can be unit-tested thoroughly.
 */
function resolveDesktopResourcePolicy(input = {}) {
  const rawActivity = sanitizeActivityState(input.activityState);
  const mainWindowPowerState = sanitizeWindowPowerState(input.mainWindowPowerState);
  const miniTelaVisible = Boolean(input.miniTelaVisible);
  const miniTelaPlaying = Boolean(input.miniTelaPlaying);
  const overlayVisible = Boolean(input.overlayVisible);
  const diagnosticsExpanded = Boolean(input.diagnosticsExpanded);

  const isBroadcasting = rawActivity === ACTIVITY_STATES.BROADCASTING;
  const isWatching = rawActivity === ACTIVITY_STATES.WATCHING || (miniTelaVisible && miniTelaPlaying);

  // Effective state distinguishes idle open window vs hidden in tray
  const effectiveState =
    isBroadcasting
      ? ACTIVITY_STATES.BROADCASTING
      : isWatching
        ? ACTIVITY_STATES.WATCHING
        : mainWindowPowerState === WINDOW_POWER_STATES.HIDDEN
          ? ACTIVITY_STATES.MINIMIZED_TRAY
          : ACTIVITY_STATES.IDLE;

  const isStreamActive = isBroadcasting || isWatching;

  // Main window MUST stay unthrottled when broadcasting, watching, OR while Mini Tela is visible
  // (Mini Tela relies on mainWindow to list/join streams and pump initial frames without 1 Hz stall).
  // When idle or minimized to tray with Mini Tela closed, background throttling stays enabled so GPU/CPU drop near zero.
  const mainWindowBackgroundThrottling = !(isStreamActive || miniTelaVisible);

  // Mini Tela window MUST NEVER be throttled while visible (even while choosing a friend or connecting),
  // eliminating the 1 FPS stall on open/tab-switch/reconnect. When hidden, throttle aggressively.
  const miniTelaBackgroundThrottling = !miniTelaVisible;

  // Overlay HUD (Mini Black F10) is strictly isolated from Mini Tela (F9) and only runs unthrottled when visible.
  const overlayBackgroundThrottling = !overlayVisible;

  // PowerSaveBlocker only active during live streaming or active playback — NEVER while idle!
  const powerSaveBlockerActive = isStreamActive;

  // Pause continuous CSS/UI animations when:
  //  - window is hidden/minimized (always save GPU compositor cycles), OR
  //  - window is unfocused/occluded behind a game while idle OR broadcasting
  //    (when broadcasting with game in foreground, UI animations waste dGPU cycles!)
  const pauseAnimations =
    mainWindowPowerState === WINDOW_POWER_STATES.HIDDEN ||
    (mainWindowPowerState === WINDOW_POWER_STATES.UNFOCUSED &&
      (effectiveState === ACTIVITY_STATES.IDLE ||
        effectiveState === ACTIVITY_STATES.MINIMIZED_TRAY ||
        effectiveState === ACTIVITY_STATES.BROADCASTING));

  // Pause redundant local <video> preview decoding/compositing in mainWindow while broadcasting
  // if the main window is unfocused/behind a game or hidden/minimized — never affects WebRTC upload!
  const pauseLocalPreview =
    isBroadcasting && mainWindowPowerState !== WINDOW_POWER_STATES.ACTIVE;

  // Telemetry polling cadence (ms); 0 means paused completely.
  let telemetryIntervalMs = 0;
  if (effectiveState === ACTIVITY_STATES.MINIMIZED_TRAY) {
    telemetryIntervalMs = 0;
  } else if (effectiveState === ACTIVITY_STATES.IDLE) {
    if (mainWindowPowerState === WINDOW_POWER_STATES.ACTIVE) {
      telemetryIntervalMs = diagnosticsExpanded ? 8000 : 20000;
    } else {
      telemetryIntervalMs = 0;
    }
  } else {
    // Active broadcasting or watching
    if (mainWindowPowerState === WINDOW_POWER_STATES.HIDDEN) {
      telemetryIntervalMs = 10000;
    } else if (diagnosticsExpanded) {
      telemetryIntervalMs = 2500;
    } else {
      telemetryIntervalMs = 6000;
    }
  }

  return {
    effectiveState,
    activityState: rawActivity,
    mainWindowPowerState,
    miniTelaVisible,
    miniTelaPlaying,
    overlayVisible,
    isStreamActive,
    mainWindowBackgroundThrottling,
    miniTelaBackgroundThrottling,
    overlayBackgroundThrottling,
    powerSaveBlockerActive,
    pauseAnimations,
    pauseLocalPreview,
    telemetryIntervalMs,
    lazyWindowsEnabled: true,
    updatedAt: Date.now(),
  };
}

/**
 * Creates a stateful controller for Electron's main process.
 */
function createDesktopResourceController(options = {}) {
  const onPolicyChange =
    typeof options.onPolicyChange === 'function' ? options.onPolicyChange : null;

  let state = {
    activityState: ACTIVITY_STATES.IDLE,
    mainWindowPowerState: WINDOW_POWER_STATES.ACTIVE,
    miniTelaVisible: false,
    miniTelaPlaying: false,
    overlayVisible: false,
    diagnosticsExpanded: false,
  };

  let currentPolicy = resolveDesktopResourcePolicy(state);

  function update(patch = {}) {
    const nextState = {
      ...state,
      ...(patch.activityState !== undefined
        ? { activityState: sanitizeActivityState(patch.activityState) }
        : {}),
      ...(patch.mainWindowPowerState !== undefined
        ? { mainWindowPowerState: sanitizeWindowPowerState(patch.mainWindowPowerState) }
        : {}),
      ...(patch.miniTelaVisible !== undefined
        ? { miniTelaVisible: Boolean(patch.miniTelaVisible) }
        : {}),
      ...(patch.miniTelaPlaying !== undefined
        ? { miniTelaPlaying: Boolean(patch.miniTelaPlaying) }
        : {}),
      ...(patch.overlayVisible !== undefined
        ? { overlayVisible: Boolean(patch.overlayVisible) }
        : {}),
      ...(patch.diagnosticsExpanded !== undefined
        ? { diagnosticsExpanded: Boolean(patch.diagnosticsExpanded) }
        : {}),
    };

    const nextPolicy = resolveDesktopResourcePolicy(nextState);
    const changed =
      nextPolicy.effectiveState !== currentPolicy.effectiveState ||
      nextPolicy.mainWindowPowerState !== currentPolicy.mainWindowPowerState ||
      nextPolicy.mainWindowBackgroundThrottling !== currentPolicy.mainWindowBackgroundThrottling ||
      nextPolicy.miniTelaBackgroundThrottling !== currentPolicy.miniTelaBackgroundThrottling ||
      nextPolicy.overlayBackgroundThrottling !== currentPolicy.overlayBackgroundThrottling ||
      nextPolicy.powerSaveBlockerActive !== currentPolicy.powerSaveBlockerActive ||
      nextPolicy.pauseAnimations !== currentPolicy.pauseAnimations ||
      nextPolicy.pauseLocalPreview !== currentPolicy.pauseLocalPreview ||
      nextPolicy.telemetryIntervalMs !== currentPolicy.telemetryIntervalMs;

    state = nextState;
    currentPolicy = nextPolicy;

    if (changed && onPolicyChange) {
      onPolicyChange(currentPolicy);
    }
    return currentPolicy;
  }

  function getPolicy() {
    return currentPolicy;
  }

  return {
    update,
    getPolicy,
  };
}

module.exports = {
  ACTIVITY_STATES,
  WINDOW_POWER_STATES,
  sanitizeActivityState,
  sanitizeWindowPowerState,
  resolveDesktopResourcePolicy,
  createDesktopResourceController,
};
