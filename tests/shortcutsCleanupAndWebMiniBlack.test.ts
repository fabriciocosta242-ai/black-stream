import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ElectronMiniBlackHud, ElectronOverlayHud } from '../src/components/ElectronOverlays';
import { ShortcutsSettingsPanel } from '../src/components/ShortcutsSettingsPanel';
import {
  getPlatformCapabilities,
  isElectronDesktopEnvironment,
  type PlatformWindowLike,
} from '../src/lib/platform';
import {
  createDefaultShortcutMap,
  findMatchingShortcutsInMap,
  getEnabledDesktopGlobalShortcuts,
  getVisibleShortcutDefinitions,
  sanitizeShortcutMap,
  SHORTCUT_CATEGORIES,
  SHORTCUT_DEFINITION_BY_ID,
  SHORTCUT_DEFINITIONS,
} from '../src/lib/shortcuts';
import {
  openPublishWorkspace,
  openWatchSession,
  createInitialSimultaneousState,
  updatePublishSessionMeta,
} from '../src/lib/simultaneousSessions';
import { PersonalizationView } from '../src/views/PersonalizationView';
import { WatchView } from '../src/views/WatchView';
import { DEFAULT_USER_PREFERENCES } from '../src/lib/preferences';

function withSimulatedWindow<T>(win: PlatformWindowLike | undefined, fn: () => T): T {
  const g = globalThis as unknown as { window?: unknown };
  const prevWin = g.window;
  if (win === undefined) {
    delete g.window;
  } else {
    g.window = win;
  }
  try {
    return fn();
  } finally {
    if (prevWin === undefined) delete g.window;
    else g.window = prevWin;
  }
}

function makeWebWindow(mobile = false): PlatformWindowLike {
  return {
    navigator: {
      userAgent: mobile
        ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36',
      platform: mobile ? 'iPhone' : 'Win32',
    },
  };
}

function makeWindowsDesktopWindow(): PlatformWindowLike {
  return {
    navigator: {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/35.7.5',
      platform: 'Win32',
    },
    blackStreamDesktop: {
      isElectronDesktop: true,
      platform: 'win32',
      isWindowsDesktop: true,
      isDesktopOverlaySupported: true,
      isDesktopTraySupported: true,
      isDesktopUpdaterSupported: true,
      isDesktopOAuthSupported: true,
      isDesktopPerformanceEngineSupported: true,
      toggleAlwaysOnTopOverlay: () => {},
      toggleElectronMiniBlack: () => {},
      sendElectronMiniBlackFrame: () => {},
      updateElectronOverlayState: () => {},
      syncGlobalShortcuts: async () => ({}),
    },
  };
}

function makeKeyEvent(init: {
  code: string;
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): KeyboardEvent {
  return {
    code: init.code,
    key: init.key,
    ctrlKey: Boolean(init.ctrlKey),
    altKey: Boolean(init.altKey),
    shiftKey: Boolean(init.shiftKey),
    metaKey: Boolean(init.metaKey),
    repeat: false,
  } as KeyboardEvent;
}

const REMOVED_SHORTCUT_IDS = [
  'playerTheaterToggle',
  'playerControlsToggle',
  'playerReconnect',
  'miniBlackReturn',
  'broadcastPanelToggle',
  'broadcastSelectSource',
  'broadcastSwitchSource',
  'broadcastAudioToggle',
  'playerScaleUp',
  'playerScaleDown',
  'playerViewReset',
  'uiDensityToggle',
  'reducedMotionToggle',
] as const;

const DESKTOP_ONLY_MINI_BLACK_SHORTCUT_IDS = [
  'miniBlackToggle',
  'floatingPanelToggle',
] as const;

const WEB_KEPT_SHORTCUT_IDS = [
  'playerPlayPause',
  'playerMuteToggle',
  'playerFullscreenToggle',
  'broadcastStart',
  'broadcastStopRequest',
  'navHome',
  'navStreams',
  'navPersonalization',
  'navAccount',
  'navSettings',
  'sidebarToggle',
] as const;

const DESKTOP_KEPT_SHORTCUT_IDS = [
  'miniBlackToggle',
  'floatingPanelToggle',
  ...WEB_KEPT_SHORTCUT_IDS,
] as const;

// ============================================================================
// 1. WEB & MOBILE WEB TESTS
// ============================================================================

test('[WEB + MOBILE WEB] Mini Black is completely removed from WatchView, PersonalizationView, and capabilities', () => {
  for (const mobile of [false, true]) {
    const label = mobile ? 'Mobile Web' : 'Web Desktop Browser';
    withSimulatedWindow(makeWebWindow(mobile), () => {
      const caps = getPlatformCapabilities();
      assert.equal(caps.isWeb, true, `${label}: must resolve as Web`);
      assert.equal(caps.isDesktop, false, `${label}: must not resolve as Desktop`);
      assert.equal(caps.supportsMiniBlack, false, `${label}: supportsMiniBlack MUST be false`);
      assert.equal(isElectronDesktopEnvironment(), false);

      // WatchView renders normal player controls WITHOUT any Mini Black button or browser-PiP text
      const watchHtml = renderToStaticMarkup(
        React.createElement(WatchView, {
          roomName: 'bs-test-room',
          shortcutMap: createDefaultShortcutMap(),
          onBackHome: () => {},
        }),
      );
      assert.ok(!watchHtml.includes('Mini Black'), `${label}: WatchView must NOT render any Mini Black text or button`);
      assert.ok(!watchHtml.includes('Abrir Mini Black'), `${label}: WatchView must NOT render Abrir Mini Black aria-label`);
      assert.ok(!watchHtml.includes('Mini Black no navegador'), `${label}: WatchView must NOT render Mini Black no navegador text`);
      // Kept player controls stay present
      assert.ok(watchHtml.includes('Pausar reprodução'), `${label}: Play/Pause button must remain intact`);
      assert.ok(watchHtml.includes('Silenciar'), `${label}: Mute button must remain intact`);
      assert.ok(watchHtml.includes('Tela cheia'), `${label}: Fullscreen button must remain intact`);
      assert.ok(watchHtml.includes('Modo teatro'), `${label}: Theater UI button remains functional (just without shortcut)`);
      assert.ok(watchHtml.includes('Ocultar controles'), `${label}: Hide controls UI button remains functional`);
      // Removed shortcuts must NOT appear in button tooltips
      assert.ok(!watchHtml.includes('(H)'), `${label}: removed (H) shortcut must not appear`);
      assert.ok(!watchHtml.includes('(T)'), `${label}: removed (T) shortcut must not appear`);
      assert.ok(!watchHtml.includes('(I)'), `${label}: removed (I) shortcut must not appear`);

      // PersonalizationView hides Mini Black preview card and target on Web & Mobile Web while keeping Personalization features
      const personalizationHtml = renderToStaticMarkup(
        React.createElement(PersonalizationView, {
          preferences: DEFAULT_USER_PREFERENCES,
          user: null,
          syncStatus: 'idle',
          syncError: null,
          canImportGuestPreferences: false,
          onUpdatePreferences: async () => true,
          onResetPreferences: async () => true,
          onRetrySyncPreferences: async () => true,
          onImportGuestPreferences: () => {},
          onGoToAccount: () => {},
        }),
      );
      assert.ok(
        !personalizationHtml.includes('Mini Black'),
        `${label}: PersonalizationView must NOT expose Mini Black visual target or preview card`,
      );
      assert.ok(
        personalizationHtml.includes('Editor Visual e Personalização'),
        `${label}: PersonalizationView features MUST remain intact`,
      );
    });
  }
});

test('[WEB + MOBILE WEB] Shortcuts UI shows ONLY Player (3), Transmissão (2), and Navegação (6) — zero Personalização/Acessibilidade categories or removed shortcuts', () => {
  withSimulatedWindow(makeWebWindow(false), () => {
    const html = renderToStaticMarkup(
      React.createElement(ShortcutsSettingsPanel, {
        shortcutMap: createDefaultShortcutMap(),
        onChangeShortcutMap: () => {},
        onResetAllShortcuts: () => {},
      }),
    );

    // Categories kept
    assert.ok(html.includes('Player'));
    assert.ok(html.includes('Transmissão'));
    assert.ok(html.includes('Navegação'));

    // Removed categories MUST NOT appear as shortcut categories
    assert.ok(!html.includes('Personalização e Escala'));
    assert.ok(!html.includes('Acessibilidade'));

    // Removed shortcut labels MUST NOT appear
    assert.ok(!html.includes('Mini Black'));
    assert.ok(!html.includes('Modo Teatro'));
    assert.ok(!html.includes('Ocultar/mostrar controles'));
    assert.ok(!html.includes('Reconectar transmissão'));
    assert.ok(!html.includes('Mini Painel flutuante'));
    assert.ok(!html.includes('Ocultar/mostrar painel da live'));
    assert.ok(!html.includes('Selecionar janela ou tela'));
    assert.ok(!html.includes('Trocar compartilhamento'));
    assert.ok(!html.includes('Mutar/desmutar áudio enviado'));
    assert.ok(!html.includes('Aumentar tamanho do player'));
    assert.ok(!html.includes('Diminuir tamanho do player'));
    assert.ok(!html.includes('Restaurar visualização do player'));
    assert.ok(!html.includes('Alternar densidade da interface'));
    assert.ok(!html.includes('Alternar movimento reduzido'));

    // All 11 kept shortcuts MUST appear
    assert.ok(html.includes('Pausar ou continuar a reprodução'));
    assert.ok(html.includes('Ativar ou desativar o áudio do player'));
    assert.ok(html.includes('Ativar ou sair da tela cheia'));
    assert.ok(html.includes('Iniciar transmissão'));
    assert.ok(html.includes('Encerrar transmissão (com confirmação)'));
    assert.ok(html.includes('Ir para Início'));
    assert.ok(html.includes('Abrir Transmissões'));
    assert.ok(html.includes('Abrir Personalização'));
    assert.ok(html.includes('Abrir Perfil'));
    assert.ok(html.includes('Abrir Configurações'));
    assert.ok(html.includes('Abrir ou fechar o painel lateral'));
  });
});

// ============================================================================
// 2. DESKTOP WINDOWS TESTS
// ============================================================================

test('[DESKTOP WINDOWS] Mini Black is fully preserved (WatchView button, PersonalizationView target, ElectronMiniBlackHud, Electron main/preload IPC)', () => {
  withSimulatedWindow(makeWindowsDesktopWindow(), () => {
    const caps = getPlatformCapabilities();
    assert.equal(caps.isDesktop, true);
    assert.equal(caps.isWindowsDesktop, true);
    assert.equal(caps.supportsMiniBlack, true);

    // WatchView renders Mini Tela button on Desktop Windows WITH its F9 shortcut label
    const watchHtml = renderToStaticMarkup(
      React.createElement(WatchView, {
        roomName: 'bs-desktop-room',
        shortcutMap: createDefaultShortcutMap({ isDesktop: true }),
        onBackHome: () => {},
      }),
    );
    assert.ok(watchHtml.includes('Mini Tela'), 'Desktop WatchView MUST preserve Mini Tela button');
    assert.ok(watchHtml.includes('Abrir Mini Tela'), 'Desktop WatchView MUST preserve Abrir Mini Tela aria-label');
    assert.ok(watchHtml.includes('Mini Tela (F9)'), 'Desktop WatchView Mini Tela button MUST preserve its active (F9) shortcut tooltip');

    // PersonalizationView keeps Mini Black target on Desktop Windows
    const personalizationHtml = renderToStaticMarkup(
      React.createElement(PersonalizationView, {
        preferences: DEFAULT_USER_PREFERENCES,
        user: null,
        syncStatus: 'idle',
        syncError: null,
        canImportGuestPreferences: false,
        onUpdatePreferences: async () => true,
        onResetPreferences: async () => true,
        onRetrySyncPreferences: async () => true,
        onImportGuestPreferences: () => {},
        onGoToAccount: () => {},
      }),
    );
    assert.ok(
      personalizationHtml.includes('Mini Black'),
      'Desktop PersonalizationView MUST preserve Mini Black target and preview',
    );

    // Electron Mini Tela (F9) HUD and Mini Black (F10) Overlay HUD
    const miniTelaHudHtml = renderToStaticMarkup(React.createElement(ElectronMiniBlackHud));
    assert.ok(miniTelaHudHtml.includes('Mini Tela'));
    assert.ok(miniTelaHudHtml.includes('Voltar ao player'));

    const overlayHudHtml = renderToStaticMarkup(React.createElement(ElectronOverlayHud));
    assert.ok(overlayHudHtml.includes('BLACK STREAM · Mini Black'));
    assert.ok(overlayHudHtml.includes('F10'));
  });

  // Electron main/preload window architecture untouched
  const mainSrc = fs.readFileSync(path.resolve('electron/main.cjs'), 'utf8');
  const preloadSrc = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
  assert.ok(mainSrc.includes('ensureMiniBlackWindow'));
  assert.ok(mainSrc.includes('blackstream:toggle-mini-black'));
  assert.ok(mainSrc.includes('blackstream:mini-black-frame'));
  assert.ok(preloadSrc.includes('toggleElectronMiniBlack'));
  assert.ok(preloadSrc.includes('onElectronMiniBlackState'));
  assert.ok(preloadSrc.includes('onElectronMiniBlackFrame'));
});

test('[DESKTOP WINDOWS] Shortcuts UI exposes Mini Tela (F9) and Mini Black (F10) in Player (13 total) while keeping all removed shortcuts absent', () => {
  withSimulatedWindow(makeWindowsDesktopWindow(), () => {
    const visibleDesktop = getVisibleShortcutDefinitions(undefined, { isDesktop: true });
    assert.deepEqual(
      visibleDesktop.map((d) => d.id),
      [...DESKTOP_KEPT_SHORTCUT_IDS],
    );

    const visibleWeb = getVisibleShortcutDefinitions(undefined, { isDesktop: false });
    assert.deepEqual(
      visibleWeb.map((d) => d.id),
      [...WEB_KEPT_SHORTCUT_IDS],
    );

    const html = renderToStaticMarkup(
      React.createElement(ShortcutsSettingsPanel, {
        shortcutMap: createDefaultShortcutMap({ isDesktop: true }),
        onChangeShortcutMap: () => {},
        onResetAllShortcuts: () => {},
      }),
    );

    assert.ok(html.includes('Modo Desktop ativo'));
    // Desktop-only Mini Tela (F9) and Mini Black (F10) shortcuts MUST appear in Player category
    assert.ok(html.includes('Mini Tela'));
    assert.ok(html.includes('Mini Black'));
    assert.ok(html.includes('F9'));
    assert.ok(html.includes('F10'));
    assert.ok(html.includes('Sem atalho'));
    // Removed shortcuts & categories MUST NOT appear on Desktop either
    assert.ok(!html.includes('Personalização e Escala'));
    assert.ok(!html.includes('Acessibilidade'));
    assert.ok(!html.includes('Modo Teatro'));
    assert.ok(!html.includes('Ocultar/mostrar controles'));
    assert.ok(!html.includes('Reconectar transmissão'));

    // Electron global shortcut export contains F9, F10, and Ctrl+Shift+E by default
    const globals = getEnabledDesktopGlobalShortcuts(createDefaultShortcutMap({ isDesktop: true }));
    assert.deepEqual(
      globals.map((g) => ({ id: g.id, accelerator: g.accelerator })),
      [
        { id: 'miniBlackToggle', accelerator: 'F9' },
        { id: 'floatingPanelToggle', accelerator: 'F10' },
        { id: 'broadcastStopRequest', accelerator: 'CommandOrControl+Shift+E' },
      ],
    );
  });
});

// ============================================================================
// 3. SHARED SHORTCUT CONTRACT & NON-SILENT EXECUTION GUARANTEES (WEB + DESKTOP)
// ============================================================================

test('[WEB + DESKTOP] 11 Web shortcuts, 13 Desktop shortcuts (+2 Mini Black), 13 globally removed shortcuts never execute silently', () => {
  assert.deepEqual(
    SHORTCUT_CATEGORIES.map((c) => c.id),
    ['player', 'transmissao', 'navegacao'],
  );
  assert.deepEqual(
    SHORTCUT_DEFINITIONS.map((d) => d.id),
    [...DESKTOP_KEPT_SHORTCUT_IDS],
  );

  for (const miniId of DESKTOP_ONLY_MINI_BLACK_SHORTCUT_IDS) {
    assert.equal(SHORTCUT_DEFINITION_BY_ID[miniId].category, 'player');
    assert.equal(SHORTCUT_DEFINITION_BY_ID[miniId].desktopOnly, true);
  }

  const defIds = new Set<string>(SHORTCUT_DEFINITIONS.map((d) => d.id));
  for (const removedId of REMOVED_SHORTCUT_IDS) {
    assert.equal(defIds.has(removedId), false, `Removed shortcut ${removedId} must not exist in SHORTCUT_DEFINITIONS`);
    assert.equal(
      removedId in SHORTCUT_DEFINITION_BY_ID,
      false,
      `Removed shortcut ${removedId} must not exist in SHORTCUT_DEFINITION_BY_ID`,
    );
  }

  // Legacy persisted payload with all removed shortcuts gets stripped cleanly
  const legacyPayload: Record<string, unknown> = {};
  for (const removedId of REMOVED_SHORTCUT_IDS) {
    legacyPayload[removedId] = {
      code: 'F9',
      key: 'F9',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      label: 'F9',
      enabled: true,
    };
  }
  const sanitized = sanitizeShortcutMap(legacyPayload);
  assert.equal(Object.keys(sanitized).length, 13);
  for (const removedId of REMOVED_SHORTCUT_IDS) {
    assert.equal(removedId in sanitized, false);
  }

  const webDefaults = createDefaultShortcutMap({ isDesktop: false });
  const desktopDefaults = createDefaultShortcutMap({ isDesktop: true });

  // Desktop matches Mini Tela (F9) and Mini Black (F10)
  assert.deepEqual(
    findMatchingShortcutsInMap(
      makeKeyEvent({ code: 'F9', key: 'F9' }),
      desktopDefaults,
      undefined,
      { includeDesktopOnly: true },
    ),
    ['miniBlackToggle'],
  );
  assert.deepEqual(
    findMatchingShortcutsInMap(
      makeKeyEvent({ code: 'F10', key: 'F10' }),
      desktopDefaults,
      undefined,
      { includeDesktopOnly: true },
    ),
    ['floatingPanelToggle'],
  );

  // Web & Mobile Web MUST NOT match Desktop-only Mini Tela (F9) or Mini Black (F10)
  assert.deepEqual(
    findMatchingShortcutsInMap(
      makeKeyEvent({ code: 'F9', key: 'F9' }),
      webDefaults,
      undefined,
      { includeDesktopOnly: false },
    ),
    [],
  );
  assert.deepEqual(
    findMatchingShortcutsInMap(
      makeKeyEvent({ code: 'F10', key: 'F10' }),
      webDefaults,
      undefined,
      { includeDesktopOnly: false },
    ),
    [],
  );

  // Verify all 11 Web kept shortcuts match on Web
  const webSharedEvents: Array<{ id: (typeof WEB_KEPT_SHORTCUT_IDS)[number]; ev: KeyboardEvent }> = [
    { id: 'playerPlayPause', ev: makeKeyEvent({ code: 'KeyP', key: 'p' }) },
    { id: 'playerMuteToggle', ev: makeKeyEvent({ code: 'KeyM', key: 'm' }) },
    { id: 'playerFullscreenToggle', ev: makeKeyEvent({ code: 'KeyF', key: 'f' }) },
    { id: 'broadcastStart', ev: makeKeyEvent({ code: 'KeyB', key: 'b', ctrlKey: true, shiftKey: true }) },
    { id: 'broadcastStopRequest', ev: makeKeyEvent({ code: 'KeyE', key: 'e', ctrlKey: true, shiftKey: true }) },
    { id: 'navHome', ev: makeKeyEvent({ code: 'Digit1', key: '1', altKey: true }) },
    { id: 'navStreams', ev: makeKeyEvent({ code: 'Digit2', key: '2', altKey: true }) },
    { id: 'navPersonalization', ev: makeKeyEvent({ code: 'Digit3', key: '3', altKey: true }) },
    { id: 'navAccount', ev: makeKeyEvent({ code: 'Digit4', key: '4', altKey: true }) },
    { id: 'navSettings', ev: makeKeyEvent({ code: 'Digit5', key: '5', altKey: true }) },
    { id: 'sidebarToggle', ev: makeKeyEvent({ code: 'KeyB', key: 'b', altKey: true }) },
  ];
  for (const item of webSharedEvents) {
    assert.deepEqual(
      findMatchingShortcutsInMap(item.ev, webDefaults, undefined, { includeDesktopOnly: false }),
      [item.id],
      `Web shortcut ${item.id} must match its default keybinding`,
    );
  }
  // On Desktop, P/M/F start unassigned and do NOT match; Transmissão & Navegação match identically
  for (const unassignedEv of [
    makeKeyEvent({ code: 'KeyP', key: 'p' }),
    makeKeyEvent({ code: 'KeyM', key: 'm' }),
    makeKeyEvent({ code: 'KeyF', key: 'f' }),
  ]) {
    assert.deepEqual(
      findMatchingShortcutsInMap(unassignedEv, desktopDefaults, undefined, { includeDesktopOnly: true }),
      [],
    );
  }

  // Verify none of the removed shortcuts trigger anything on Web or Desktop
  const removedKeyEvents: KeyboardEvent[] = [
    makeKeyEvent({ code: 'KeyT', key: 't' }), // old playerTheaterToggle
    makeKeyEvent({ code: 'KeyH', key: 'h' }), // old playerControlsToggle
    makeKeyEvent({ code: 'KeyR', key: 'r', shiftKey: true }), // old playerReconnect
    makeKeyEvent({ code: 'KeyI', key: 'i' }), // old KeyI miniBlackToggle
    makeKeyEvent({ code: 'KeyI', key: 'i', shiftKey: true }), // old Shift+I miniBlackReturn
    makeKeyEvent({ code: 'KeyS', key: 's', ctrlKey: true, shiftKey: true }), // old broadcastSelectSource
    makeKeyEvent({ code: 'KeyX', key: 'x', ctrlKey: true, shiftKey: true }), // old broadcastSwitchSource
    makeKeyEvent({ code: 'KeyM', key: 'm', ctrlKey: true, shiftKey: true }), // old broadcastAudioToggle
    makeKeyEvent({ code: 'ArrowUp', key: 'ArrowUp', altKey: true }), // old playerScaleUp
    makeKeyEvent({ code: 'ArrowDown', key: 'ArrowDown', altKey: true }), // old playerScaleDown
    makeKeyEvent({ code: 'Digit0', key: '0', altKey: true }), // old playerViewReset
    makeKeyEvent({ code: 'KeyD', key: 'd', altKey: true, shiftKey: true }), // old uiDensityToggle
    makeKeyEvent({ code: 'KeyM', key: 'm', altKey: true, shiftKey: true }), // old reducedMotionToggle
  ];
  for (const ev of removedKeyEvents) {
    assert.deepEqual(
      findMatchingShortcutsInMap(ev, desktopDefaults, undefined, { includeDesktopOnly: true }),
      [],
      `Removed keybinding ${ev.code} must produce zero matches on Desktop`,
    );
    assert.deepEqual(
      findMatchingShortcutsInMap(ev, webDefaults, undefined, { includeDesktopOnly: false }),
      [],
      `Removed keybinding ${ev.code} must produce zero matches on Web`,
    );
  }

  // Verify none of the 13 globally removed shortcut IDs remain in App.tsx, WatchView.tsx, or BroadcastView.tsx
  const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  const watchSrc = fs.readFileSync(path.resolve('src/views/WatchView.tsx'), 'utf8');
  const broadcastSrc = fs.readFileSync(path.resolve('src/views/BroadcastView.tsx'), 'utf8');
  for (const removedId of REMOVED_SHORTCUT_IDS) {
    assert.equal(appSrc.includes(removedId), false, `src/App.tsx must not reference ${removedId}`);
    assert.equal(watchSrc.includes(removedId), false, `src/views/WatchView.tsx must not reference ${removedId}`);
    assert.equal(broadcastSrc.includes(removedId), false, `src/views/BroadcastView.tsx must not reference ${removedId}`);
  }
});

test('[ETAPA 4 REGRESSION] Simultaneous publish + watch sessions remain intact on both Web and Desktop', () => {
  let state = createInitialSimultaneousState();
  state = openPublishWorkspace(state, 'user-host');
  state = updatePublishSessionMeta(state, {
    isLive: true,
    roomName: 'bs-host-room',
    title: 'Minha Live',
    streamMode: 'friends',
  });

  const openedWatch = openWatchSession(state, {
    roomName: 'bs-friend-room',
    streamMode: 'friends',
    accountUserId: 'user-host',
    sessionId: 'watch-1',
  });
  assert.equal(openedWatch.blockedReason, undefined);
  assert.equal(openedWatch.state.publish.isLive, true);
  assert.equal(openedWatch.state.watch?.roomName, 'bs-friend-room');
  assert.equal(openedWatch.state.layoutMode, 'split');
});
