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
  sanitizeShortcutMap,
  saveShortcutMap,
  setShortcutEnabledInMap,
  SHORTCUT_CATEGORIES,
  SHORTCUT_DEFINITIONS,
  SHORTCUT_STORAGE_KEY,
  toElectronAcceleratorFromBinding,
  updateShortcutInMap,
} from '../src/lib/shortcuts';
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

test('default shortcut map has zero conflicts and covers ONLY the 3 active categories (11 Web / 13 Desktop with 2 Mini Black shortcuts)', () => {
  const defaults = createDefaultShortcutMap();
  const categoryIds = SHORTCUT_CATEGORIES.map((c) => c.id);

  assert.deepEqual(categoryIds, ['player', 'transmissao', 'navegacao']);
  assert.equal(SHORTCUT_DEFINITIONS.length, 13);

  const byCat = {
    player: SHORTCUT_DEFINITIONS.filter((d) => d.category === 'player').map((d) => d.id),
    transmissao: SHORTCUT_DEFINITIONS.filter((d) => d.category === 'transmissao').map((d) => d.id),
    navegacao: SHORTCUT_DEFINITIONS.filter((d) => d.category === 'navegacao').map((d) => d.id),
  };

  assert.deepEqual(byCat.player, [
    'miniBlackToggle',
    'floatingPanelToggle',
    'playerPlayPause',
    'playerMuteToggle',
    'playerFullscreenToggle',
  ]);
  assert.deepEqual(byCat.transmissao, [
    'broadcastStart',
    'broadcastStopRequest',
  ]);
  assert.deepEqual(byCat.navegacao, [
    'navHome',
    'navStreams',
    'navPersonalization',
    'navAccount',
    'navSettings',
    'sidebarToggle',
  ]);

  for (const def of SHORTCUT_DEFINITIONS) {
    assert.ok(categoryIds.includes(def.category));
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
    makeKeyboardEvent({ code: 'KeyP', key: 'p' }), // already used by playerPlayPause
  );
  assert.equal(captured.ok, true);
  if (!captured.ok) return;

  const outcome = updateShortcutInMap(map, 'playerMuteToggle', captured.binding);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.conflictWith?.id, 'playerPlayPause');
  assert.match(outcome.error || '', /Pausar/i);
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

  // Disable Play/Pause (P), freeing key P
  const disabledRes = setShortcutEnabledInMap(map, 'playerPlayPause', false);
  assert.equal(disabledRes.ok, true);
  map = disabledRes.map;
  assert.equal(map.playerPlayPause.enabled, false);
  assert.equal(bindingsConflict(map.playerPlayPause, map.playerMuteToggle), false);

  // Assign P to playerMuteToggle while playerPlayPause is disabled
  const keyP = buildShortcutBindingFromEvent(
    makeKeyboardEvent({ code: 'KeyP', key: 'p' }),
  );
  assert.equal(keyP.ok, true);
  if (!keyP.ok) return;
  const assignRes = updateShortcutInMap(map, 'playerMuteToggle', keyP.binding);
  assert.equal(assignRes.ok, true);
  map = assignRes.map;

  // Trying to re-enable playerPlayPause must now report conflict cleanly
  const reenableBlocked = setShortcutEnabledInMap(map, 'playerPlayPause', true);
  assert.equal(reenableBlocked.ok, false);
  assert.equal(reenableBlocked.conflictWith?.id, 'playerMuteToggle');

  // Restoring single default while another action took its key is also blocked
  const singleResetBlocked = resetSingleShortcutInMap(map, 'playerPlayPause');
  assert.equal(singleResetBlocked.ok, false);

  // Full reset brings everything back to clean defaults
  const fullDefaults = createDefaultShortcutMap();
  assert.equal(fullDefaults.playerPlayPause.label, 'P');
  assert.equal(fullDefaults.playerMuteToggle.label, 'M');
  assert.equal(fullDefaults.playerFullscreenToggle.label, 'F');
});

test('persistence saves sanitized map and strips any legacy removed shortcut keys', () => {
  const store = installMockLocalStorage();
  const map = createDefaultShortcutMap();

  const f8 = buildShortcutBindingFromEvent(
    makeKeyboardEvent({ code: 'F8', key: 'F8' }),
  );
  assert.equal(f8.ok, true);
  if (!f8.ok) return;

  const updated = updateShortcutInMap(map, 'broadcastStopRequest', f8.binding);
  assert.equal(updated.ok, true);
  saveShortcutMap(updated.map);

  assert.ok(store.has(SHORTCUT_STORAGE_KEY));

  // Inject legacy removed shortcut keys into storage and confirm loadShortcutMap strips them
  const rawStored = JSON.parse(store.get(SHORTCUT_STORAGE_KEY) || '{}') as Record<string, unknown>;
  rawStored.miniBlackReturn = { code: 'KeyI', key: 'i', ctrlKey: false, altKey: false, shiftKey: true, label: 'Shift+I', enabled: true };
  rawStored.uiDensityToggle = { code: 'KeyD', key: 'd', ctrlKey: false, altKey: true, shiftKey: true, label: 'Alt+Shift+D', enabled: true };
  store.set(SHORTCUT_STORAGE_KEY, JSON.stringify(rawStored));

  const reloaded = loadShortcutMap();
  assert.equal(reloaded.broadcastStopRequest.label, 'F8');
  assert.equal(reloaded.miniBlackToggle.label, 'F9');
  assert.equal(reloaded.floatingPanelToggle.label, 'F10');
  assert.equal('miniBlackReturn' in reloaded, false);
  assert.equal('uiDensityToggle' in reloaded, false);
  assert.equal(Object.keys(sanitizeShortcutMap(rawStored)).length, 13);
});

test('desktop global shortcut list only exports safe global-capable kept shortcuts (F9, F10, Ctrl+Shift+E; never bare typing keys P/M/F) and matches keyboard dispatch', () => {
  let map = createDefaultShortcutMap({ isDesktop: false });
  const globals = getEnabledDesktopGlobalShortcuts(map);

  // Safe global kept shortcuts: F9 (Mini Tela), F10 (Mini Black), Ctrl+Shift+E (Stop Broadcast)
  const globalIds = new Set(globals.map((g) => g.id));
  assert.ok(globalIds.has('miniBlackToggle'));
  assert.ok(globalIds.has('floatingPanelToggle'));
  assert.ok(globalIds.has('broadcastStopRequest'));
  assert.equal(globalIds.size, 3);

  // Plain typing keys (P, M, F) MUST NOT be exported as OS-level global shortcuts
  assert.equal(globalIds.has('playerPlayPause'), false);
  assert.equal(globalIds.has('playerMuteToggle'), false);
  assert.equal(globalIds.has('playerFullscreenToggle'), false);

  // Navigation stays app-scoped
  assert.equal(globalIds.has('navHome'), false);
  assert.equal(globalIds.has('sidebarToggle'), false);

  // Rebinding miniBlackToggle to a safe modifier combo (Alt+I) keeps OS-level global export on Desktop
  const altI = buildShortcutBindingFromEvent(
    makeKeyboardEvent({ code: 'KeyI', key: 'i', altKey: true }),
  );
  assert.equal(altI.ok, true);
  if (altI.ok) {
    const reboundMini = updateShortcutInMap(map, 'miniBlackToggle', altI.binding);
    assert.equal(reboundMini.ok, true);
    const reboundMiniGlobals = getEnabledDesktopGlobalShortcuts(reboundMini.map);
    assert.ok(
      reboundMiniGlobals.some(
        (g) => g.id === 'miniBlackToggle' && g.accelerator === 'Alt+I',
      ),
    );
  }

  // Rebinding playerMuteToggle to a safe modifier combo (Alt+M) enables OS-level global export
  const altM = buildShortcutBindingFromEvent(
    makeKeyboardEvent({ code: 'KeyM', key: 'm', altKey: true }),
  );
  assert.equal(altM.ok, true);
  if (altM.ok) {
    const rebound = updateShortcutInMap(map, 'playerMuteToggle', altM.binding);
    assert.equal(rebound.ok, true);
    const reboundGlobals = getEnabledDesktopGlobalShortcuts(rebound.map);
    assert.ok(
      reboundGlobals.some(
        (g) => g.id === 'playerMuteToggle' && g.accelerator === 'Alt+M',
      ),
    );
  }

  // Disabling broadcastStopRequest removes it from Electron global registration payload
  map = setShortcutEnabledInMap(map, 'broadcastStopRequest', false).map;
  const updatedGlobals = getEnabledDesktopGlobalShortcuts(map);
  assert.equal(
    updatedGlobals.some((g) => g.id === 'broadcastStopRequest'),
    false,
  );

  // Matching event inside BLACK STREAM still matches M/P/F on Web, ignores repeat presses, matches F9/F10 only on Desktop, and ignores removed keys (H, T, I)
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

  assert.deepEqual(
    findMatchingShortcutsInMap(
      makeKeyboardEvent({ code: 'F9', key: 'F9' }),
      map,
      undefined,
      { includeDesktopOnly: true },
    ),
    ['miniBlackToggle'],
  );
  assert.deepEqual(
    findMatchingShortcutsInMap(
      makeKeyboardEvent({ code: 'F9', key: 'F9' }),
      map,
      undefined,
      { includeDesktopOnly: false },
    ),
    [],
  );

  for (const removedEv of [
    { code: 'KeyT', key: 't' },
    { code: 'KeyH', key: 'h' },
    { code: 'KeyI', key: 'i' },
  ]) {
    assert.deepEqual(
      findMatchingShortcutsInMap(makeKeyboardEvent(removedEv), map),
      [],
      `Removed key ${JSON.stringify(removedEv)} must not match any shortcut`,
    );
  }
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

test('Electron main and preload scripts preserve multi-shortcut global IPC and focusless Desktop Mini Black overlay', () => {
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
