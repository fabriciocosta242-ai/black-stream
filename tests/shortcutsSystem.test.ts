import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  bindingsConflict,
  buildShortcutBindingFromEvent,
  createDefaultShortcutMap,
  findMatchingShortcutsInMap,
  findShortcutConflict,
  getEnabledDesktopGlobalShortcuts,
  isDangerousSystemShortcut,
  loadShortcutMap,
  resetSingleShortcutInMap,
  saveShortcutMap,
  setShortcutEnabledInMap,
  SHORTCUT_CATEGORIES,
  SHORTCUT_DEFINITIONS,
  SHORTCUT_STORAGE_KEY,
  toElectronAcceleratorFromBinding,
  updateShortcutInMap,
} from '../src/lib/shortcuts';
import {
  DEFAULT_MINI_BLACK_HOTKEY,
  DEFAULT_OVERLAY_HOTKEY,
  getStoredMiniBlackHotkey,
  getStoredOverlayHotkey,
  MINI_BLACK_HOTKEY_STORAGE_KEY,
} from '../src/lib/overlayHotkey';
import { evaluateViewerBlackScreenState } from '../src/lib/viewerOptimization';

function makeKeyboardEvent(
  init: Partial<{
    code: string;
    key: string;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    metaKey: boolean;
    repeat: boolean;
  }>,
): KeyboardEvent {
  return {
    code: init.code ?? 'KeyK',
    key: init.key ?? 'k',
    ctrlKey: Boolean(init.ctrlKey),
    altKey: Boolean(init.altKey),
    shiftKey: Boolean(init.shiftKey),
    metaKey: Boolean(init.metaKey),
    repeat: Boolean(init.repeat),
  } as KeyboardEvent;
}

function installMockLocalStorage() {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  return store;
}

test('default shortcut map has zero conflicts and covers all 5 categories', () => {
  const defaults = createDefaultShortcutMap();
  const categoryIds = new Set(SHORTCUT_CATEGORIES.map((c) => c.id));

  assert.equal(SHORTCUT_CATEGORIES.length, 5);
  assert.ok(SHORTCUT_DEFINITIONS.length >= 25);

  for (const def of SHORTCUT_DEFINITIONS) {
    assert.ok(categoryIds.has(def.category));
    const binding = defaults[def.id];
    assert.ok(binding, `Missing default binding for ${def.id}`);
    assert.equal(binding.enabled, true);

    const conflict = findShortcutConflict(binding, defaults, def.id);
    assert.equal(
      conflict,
      null,
      `Default shortcut ${def.id} (${binding.label}) conflicts with ${conflict?.id}`,
    );
    assert.equal(isDangerousSystemShortcut(binding).dangerous, false);
  }

  assert.equal(defaults.floatingPanelToggle.label, DEFAULT_OVERLAY_HOTKEY.label);
  assert.equal(defaults.miniBlackToggle.label, DEFAULT_MINI_BLACK_HOTKEY.label);
});

test('custom key capture accepts single keys, modifiers, F-keys and arrows while rejecting bare modifiers', () => {
  const modOnly = buildShortcutBindingFromEvent(
    makeKeyboardEvent({ code: 'ControlLeft', key: 'Control', ctrlKey: true }),
  );
  assert.equal(modOnly.ok, false);

  const single = buildShortcutBindingFromEvent(
    makeKeyboardEvent({ code: 'KeyU', key: 'u' }),
  );
  assert.equal(single.ok, true);
  if (single.ok) {
    assert.equal(single.binding.label, 'U');
  }

  const combo = buildShortcutBindingFromEvent(
    makeKeyboardEvent({
      code: 'KeyJ',
      key: 'j',
      ctrlKey: true,
      shiftKey: true,
    }),
  );
  assert.equal(combo.ok, true);
  if (combo.ok) {
    assert.equal(combo.binding.label, 'Ctrl+Shift+J');
    assert.equal(
      toElectronAcceleratorFromBinding(combo.binding),
      'CommandOrControl+Shift+J',
    );
  }

  const arrow = buildShortcutBindingFromEvent(
    makeKeyboardEvent({ code: 'ArrowUp', key: 'ArrowUp', altKey: true }),
  );
  assert.equal(arrow.ok, true);
  if (arrow.ok) {
    assert.equal(arrow.binding.label, 'Alt+Seta Cima');
    assert.equal(toElectronAcceleratorFromBinding(arrow.binding), 'Alt+Up');
  }

  const fnKey = buildShortcutBindingFromEvent(
    makeKeyboardEvent({ code: 'F8', key: 'F8' }),
  );
  assert.equal(fnKey.ok, true);
  if (fnKey.ok) {
    assert.equal(fnKey.binding.label, 'F8');
    assert.equal(toElectronAcceleratorFromBinding(fnKey.binding), 'F8');
  }
});

test('conflict detection blocks duplicates with clear action name and preserves prior binding', () => {
  const map = createDefaultShortcutMap();
  const captured = buildShortcutBindingFromEvent(
    makeKeyboardEvent({ code: 'KeyI', key: 'i' }), // already used by miniBlackToggle
  );
  assert.equal(captured.ok, true);
  if (!captured.ok) return;

  const outcome = updateShortcutInMap(map, 'playerMuteToggle', captured.binding);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.conflictWith?.id, 'miniBlackToggle');
  assert.match(outcome.error || '', /Mini Black/i);
  assert.equal(outcome.map.playerMuteToggle.label, map.playerMuteToggle.label);
});

test('critical OS and browser shortcuts are blocked cleanly', () => {
  const dangerousCombos = [
    { code: 'F4', key: 'F4', altKey: true },
    { code: 'Tab', key: 'Tab', altKey: true },
    { code: 'KeyW', key: 'w', ctrlKey: true },
    { code: 'KeyQ', key: 'q', ctrlKey: true },
    { code: 'KeyT', key: 't', ctrlKey: true },
    { code: 'KeyN', key: 'n', ctrlKey: true },
    { code: 'KeyR', key: 'r', ctrlKey: true },
    { code: 'F5', key: 'F5' },
    { code: 'F12', key: 'F12' },
    { code: 'KeyK', key: 'k', metaKey: true },
  ];

  for (const combo of dangerousCombos) {
    const res = buildShortcutBindingFromEvent(makeKeyboardEvent(combo));
    assert.equal(res.ok, false, `Expected ${JSON.stringify(combo)} to be blocked`);
  }
});

test('disable, re-enable, single restore, and restore all defaults respect conflicts', () => {
  let map = createDefaultShortcutMap();

  // Disable Mini Black toggle (I), freeing key I
  const disabledRes = setShortcutEnabledInMap(map, 'miniBlackToggle', false);
  assert.equal(disabledRes.ok, true);
  map = disabledRes.map;
  assert.equal(map.miniBlackToggle.enabled, false);
  assert.equal(bindingsConflict(map.miniBlackToggle, map.playerMuteToggle), false);

  // Assign I to playerMuteToggle while miniBlackToggle is disabled
  const keyI = buildShortcutBindingFromEvent(
    makeKeyboardEvent({ code: 'KeyI', key: 'i' }),
  );
  assert.equal(keyI.ok, true);
  if (!keyI.ok) return;
  const assignRes = updateShortcutInMap(map, 'playerMuteToggle', keyI.binding);
  assert.equal(assignRes.ok, true);
  map = assignRes.map;

  // Trying to re-enable miniBlackToggle must now report conflict cleanly
  const reenableBlocked = setShortcutEnabledInMap(map, 'miniBlackToggle', true);
  assert.equal(reenableBlocked.ok, false);
  assert.equal(reenableBlocked.conflictWith?.id, 'playerMuteToggle');

  // Restoring single default while another action took its key is also blocked
  const singleResetBlocked = resetSingleShortcutInMap(map, 'miniBlackToggle');
  assert.equal(singleResetBlocked.ok, false);

  // Full reset brings everything back to clean defaults
  const fullDefaults = createDefaultShortcutMap();
  assert.equal(fullDefaults.miniBlackToggle.label, 'I');
  assert.equal(fullDefaults.playerMuteToggle.label, 'M');
});

test('persistence saves unified map and syncs legacy overlay/mini-black storage keys', () => {
  const store = installMockLocalStorage();
  const map = createDefaultShortcutMap();

  const f8 = buildShortcutBindingFromEvent(
    makeKeyboardEvent({ code: 'F8', key: 'F8' }),
  );
  assert.equal(f8.ok, true);
  if (!f8.ok) return;

  const updated = updateShortcutInMap(map, 'floatingPanelToggle', f8.binding);
  assert.equal(updated.ok, true);
  saveShortcutMap(updated.map);

  assert.ok(store.has(SHORTCUT_STORAGE_KEY));
  assert.ok(store.has(MINI_BLACK_HOTKEY_STORAGE_KEY));

  const reloaded = loadShortcutMap();
  assert.equal(reloaded.floatingPanelToggle.label, 'F8');
  assert.equal(getStoredOverlayHotkey().label, 'F8');
  assert.equal(getStoredMiniBlackHotkey().label, 'I');
});

test('desktop global shortcut list only exports safe global-capable shortcuts (never bare typing keys I/P/M) and matches keyboard dispatch', () => {
  let map = createDefaultShortcutMap();
  const globals = getEnabledDesktopGlobalShortcuts(map);

  // Safe global shortcuts (F-keys and Ctrl/Alt combos) are exported to Electron
  const globalIds = new Set(globals.map((g) => g.id));
  assert.ok(globalIds.has('floatingPanelToggle'));
  assert.ok(globalIds.has('broadcastPanelToggle'));
  assert.ok(globalIds.has('broadcastAudioToggle'));
  assert.ok(globalIds.has('broadcastStopRequest'));
  assert.ok(globalIds.has('broadcastSwitchSource'));

  // Plain typing keys (I, Shift+I, P, M) MUST NOT be exported as OS-level global shortcuts
  assert.equal(globalIds.has('miniBlackToggle'), false);
  assert.equal(globalIds.has('miniBlackReturn'), false);
  assert.equal(globalIds.has('playerPlayPause'), false);
  assert.equal(globalIds.has('playerMuteToggle'), false);

  // Navigation & UI density stay app-scoped
  assert.equal(globalIds.has('navHome'), false);
  assert.equal(globalIds.has('uiDensityToggle'), false);

  // Rebinding miniBlackToggle to a safe modifier combo (Alt+I) enables OS-level global export
  const altI = buildShortcutBindingFromEvent(
    makeKeyboardEvent({ code: 'KeyI', key: 'i', altKey: true }),
  );
  assert.equal(altI.ok, true);
  if (altI.ok) {
    const rebound = updateShortcutInMap(map, 'miniBlackToggle', altI.binding);
    assert.equal(rebound.ok, true);
    const reboundGlobals = getEnabledDesktopGlobalShortcuts(rebound.map);
    assert.ok(
      reboundGlobals.some(
        (g) => g.id === 'miniBlackToggle' && g.accelerator === 'Alt+I',
      ),
    );
  }

  // Disabling floatingPanelToggle removes it from Electron global registration payload
  map = setShortcutEnabledInMap(map, 'floatingPanelToggle', false).map;
  const updatedGlobals = getEnabledDesktopGlobalShortcuts(map);
  assert.equal(
    updatedGlobals.some((g) => g.id === 'floatingPanelToggle'),
    false,
  );

  // Matching event inside BLACK STREAM still matches M/I/P locally, ignores repeat presses and respects modifiers
  const matches = findMatchingShortcutsInMap(
    makeKeyboardEvent({ code: 'KeyM', key: 'm' }),
    map,
  );
  assert.deepEqual(matches, ['playerMuteToggle']);

  const repeatIgnored = findMatchingShortcutsInMap(
    makeKeyboardEvent({ code: 'KeyM', key: 'm', repeat: true }),
    map,
  );
  assert.deepEqual(repeatIgnored, []);
});

test('WatchView black-screen watchdog continues protecting normal playback and ignores hidden-tab false alarms', () => {
  const normalRecovery = evaluateViewerBlackScreenState({
    hasVideoPublication: true,
    isSubscribed: true,
    isEnabled: true,
    isTrackMuted: false,
    hostTemporarilyOffline: false,
    isHiddenTab: false,
    isMiniBlackInApp: false,
    videoWidth: 0,
    videoHeight: 0,
    readyState: 0,
    paused: false,
    stalledDurationMs: 3600,
    consecutiveAttemptCount: 0,
  });
  assert.equal(normalRecovery.isBlackOrStalled, true);
  assert.notEqual(normalRecovery.action, 'none');

  const hiddenTabSafe = evaluateViewerBlackScreenState({
    hasVideoPublication: true,
    isSubscribed: true,
    isEnabled: false,
    isTrackMuted: false,
    hostTemporarilyOffline: false,
    isHiddenTab: true,
    isMiniBlackInApp: false,
    videoWidth: 0,
    videoHeight: 0,
    readyState: 0,
    paused: false,
    stalledDurationMs: 5000,
    consecutiveAttemptCount: 0,
  });
  assert.equal(hiddenTabSafe.isBlackOrStalled, false);
});

test('Electron main and preload scripts expose multi-shortcut global IPC and focusless Mini Black overlay', () => {
  const mainSource = fs.readFileSync(
    path.resolve('electron/main.cjs'),
    'utf8',
  );
  const preloadSource = fs.readFileSync(
    path.resolve('electron/preload.cjs'),
    'utf8',
  );

  assert.match(mainSource, /blackstream:sync-global-shortcuts/);
  assert.match(mainSource, /blackstream:global-shortcut-triggered/);
  assert.match(mainSource, /blackstream:toggle-mini-black/);
  assert.match(mainSource, /showInactive\(/);
  assert.match(mainSource, /focusable:\s*false/);
  assert.match(mainSource, /BLACK STREAM Mini Black/);

  assert.match(preloadSource, /syncGlobalShortcuts/);
  assert.match(preloadSource, /onGlobalShortcutTriggered/);
  assert.match(preloadSource, /toggleElectronMiniBlack/);
  assert.match(preloadSource, /updateElectronOverlayState/);
});
