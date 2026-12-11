import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  SHORTCUT_CATEGORIES,
  SHORTCUT_DEFINITION_BY_ID,
  SHORTCUT_DESKTOP_STORAGE_KEY,
  SHORTCUT_STORAGE_KEY,
  buildShortcutBindingFromEvent,
  createDefaultShortcutMap,
  findMatchingShortcutsInMap,
  getDefaultBindingForAction,
  getEnabledDesktopGlobalShortcuts,
  getVisibleShortcutDefinitions,
  isSafeDesktopGlobalBinding,
  isShortcutBindingAssigned,
  loadShortcutMap,
  resetSingleShortcutInMap,
  saveShortcutMap,
  setShortcutEnabledInMap,
  updateShortcutInMap,
} from '../src/lib/shortcuts';
import {
  loadDesktopPerformanceProfile,
  saveDesktopPerformanceProfile,
} from '../src/lib/desktopPerformanceEngine';
import { getPlatformCapabilities } from '../src/lib/platform';
import {
  ElectronMiniBlackHud,
  ElectronOverlayHud,
} from '../src/components/ElectronOverlays';
import { ShortcutsSettingsPanel } from '../src/components/ShortcutsSettingsPanel';
import { TopActionBar } from '../src/components/TopActionBar';
import { WatchView } from '../src/views/WatchView';

const require = createRequire(import.meta.url);
const globalShortcutGuard = require('../electron/globalShortcutGuard.cjs') as {
  validateDesktopGlobalAccelerator: (acc: string) => {
    safe: boolean;
    reason?: string;
  };
};
const trayController = require('../electron/trayController.cjs') as {
  buildTrayMenuTemplate: (opts?: {
    isLive?: boolean;
    overlayVisible?: boolean;
    hotkeyLabel?: string;
  }) => Array<{ id?: string; label?: string }>;
};

function makeKeyEvent(
  init: Partial<KeyboardEvent> & { code: string; key: string },
): KeyboardEvent {
  return {
    code: init.code,
    key: init.key,
    ctrlKey: Boolean(init.ctrlKey),
    altKey: Boolean(init.altKey),
    shiftKey: Boolean(init.shiftKey),
    metaKey: Boolean(init.metaKey),
    repeat: Boolean(init.repeat),
  } as KeyboardEvent;
}

function makeWindowsDesktopWindow() {
  return {
    navigator: {
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Electron/35.7.5 Chrome/134.0.0.0 Safari/537.36',
      platform: 'Win32',
    },
    location: { protocol: 'blackstream:', href: 'blackstream://app/' },
    blackStreamDesktop: {
      isElectron: true,
      platform: 'win32',
      toggleAlwaysOnTopOverlay: () => {},
      toggleElectronMiniBlack: () => {},
      syncGlobalShortcuts: async () => ({}),
      onOverlayVisibilityChanged: () => () => {},
      onElectronOverlayState: () => () => {},
      onElectronOverlayCommand: () => () => {},
      sendElectronOverlayCommand: () => {},
      onElectronMiniBlackState: () => () => {},
      onElectronMiniBlackFrame: () => () => {},
      onElectronMiniBlackWindowState: () => () => {},
      sendElectronMiniBlackCommand: () => {},
    },
  };
}

function makeWebWindow(mobile = false) {
  return {
    navigator: {
      userAgent: mobile
        ? 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/134.0.0.0 Mobile Safari/537.36'
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36',
      platform: mobile ? 'Linux armv8l' : 'Win32',
    },
    location: { protocol: 'https:', href: 'https://black-stream.ai.studio/' },
  };
}

function withSimulatedWindow<T>(mockWin: Record<string, unknown>, fn: () => T): T {
  const prevWin = (globalThis as unknown as Record<string, unknown>).window;
  const prevNav = (globalThis as unknown as Record<string, unknown>).navigator;
  (globalThis as unknown as Record<string, unknown>).window = mockWin;
  Object.defineProperty(globalThis, 'navigator', {
    value: mockWin.navigator,
    configurable: true,
    writable: true,
  });
  try {
    return fn();
  } finally {
    if (prevWin === undefined) {
      delete (globalThis as unknown as Record<string, unknown>).window;
    } else {
      (globalThis as unknown as Record<string, unknown>).window = prevWin;
    }
    if (prevNav !== undefined) {
      Object.defineProperty(globalThis, 'navigator', {
        value: prevNav,
        configurable: true,
        writable: true,
      });
    }
  }
}

function installMockLocalStorage() {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return store;
}

// ============================================================================
// 1. Mini Tela (F9) — default shortcut, friends list, watch playback preserved
// ============================================================================

test('[1 & 2] Mini Tela uses F9 by default, registers as safe OS global shortcut, and renders friends streams + player controls', () => {
  const desktopDefaults = createDefaultShortcutMap({ isDesktop: true });
  assert.equal(SHORTCUT_DEFINITION_BY_ID.miniBlackToggle.label, 'Mini Tela');
  assert.equal(desktopDefaults.miniBlackToggle.code, 'F9');
  assert.equal(desktopDefaults.miniBlackToggle.label, 'F9');
  assert.equal(desktopDefaults.miniBlackToggle.enabled, true);
  assert.equal(isSafeDesktopGlobalBinding(desktopDefaults.miniBlackToggle), true);
  assert.equal(globalShortcutGuard.validateDesktopGlobalAccelerator('F9').safe, true);

  const globals = getEnabledDesktopGlobalShortcuts(desktopDefaults);
  assert.ok(
    globals.some((g) => g.id === 'miniBlackToggle' && g.accelerator === 'F9'),
    'Mini Tela (F9) must be exported to Electron OS-level global shortcuts',
  );

  // Renders friends directory in compact watch window
  const watchListHtml = withSimulatedWindow(makeWindowsDesktopWindow(), () =>
    renderToStaticMarkup(
      React.createElement(ElectronMiniBlackHud, {
        initialState: {
          active: true,
          activeTab: 'watch',
          hasWatchSession: false,
          hotkeyLabel: 'F9',
          isAuthenticated: true,
          liveStreamsCount: 1,
          friends: [
            {
              id: 'friend-1',
              name: 'Lucas Gamer',
              username: 'lucasgamer',
              avatarUrl: null,
              status: 'streaming',
              presenceStatus: 'online',
              stream: {
                roomName: 'bs-lucas-live',
                title: 'Valorant Ranked',
                hostName: 'Lucas Gamer',
                hostUserId: 'friend-1',
                viewerCount: 4,
                quality: '1080p',
                hasAudio: true,
                streamMode: 'friends',
                startedAt: Date.now() - 60_000,
              },
            },
          ],
          extraLiveStreams: [],
        },
      }),
    ),
  );
  assert.ok(watchListHtml.includes('Mini Tela'));
  assert.ok(watchListHtml.includes('Lucas Gamer'));
  assert.ok(watchListHtml.includes('Valorant Ranked'));
  assert.ok(watchListHtml.includes('Assistir'));
  assert.ok(watchListHtml.includes('F9'));

  // Renders live player controls cleanly with existing video/audio controls intact
  const playerHtml = withSimulatedWindow(makeWindowsDesktopWindow(), () =>
    renderToStaticMarkup(
      React.createElement(ElectronMiniBlackHud, {
        initialState: {
          active: true,
          activeTab: 'player',
          hasWatchSession: true,
          roomName: 'bs-lucas-live',
          title: 'Valorant Ranked',
          hostName: 'Lucas Gamer',
          hotkeyLabel: 'F9',
          hasAudioTrack: true,
          muted: false,
          volume: 0.85,
          availableQualities: [
            { value: 'auto', label: 'Automático' },
            { value: '720p', label: '720p' },
            { value: '1080p', label: '1080p' },
          ],
          selectedQuality: '1080p',
        },
      }),
    ),
  );
  assert.ok(playerHtml.includes('Mini Tela'));
  assert.ok(playerHtml.includes('aria-label="Volume do Mini Tela"'));
  assert.ok(playerHtml.includes('aria-label="Qualidade de reprodução do Mini Tela"'));
  assert.ok(playerHtml.includes('Encerrar'));
});

// ============================================================================
// 2. Mini Black (F10) — independent broadcast control window (mode, quality, bitrate, start/stop)
// ============================================================================

test('[3, 4, 5 & 6] Mini Black uses F10 by default and exposes mode, quality, bitrate (Auto/manual), start, and stop confirmation controls', () => {
  const desktopDefaults = createDefaultShortcutMap({ isDesktop: true });
  assert.equal(SHORTCUT_DEFINITION_BY_ID.floatingPanelToggle.label, 'Mini Black');
  assert.equal(desktopDefaults.floatingPanelToggle.code, 'F10');
  assert.equal(desktopDefaults.floatingPanelToggle.label, 'F10');
  assert.equal(desktopDefaults.floatingPanelToggle.enabled, true);
  assert.equal(isSafeDesktopGlobalBinding(desktopDefaults.floatingPanelToggle), true);
  assert.equal(globalShortcutGuard.validateDesktopGlobalAccelerator('F10').safe, true);

  const globals = getEnabledDesktopGlobalShortcuts(desktopDefaults);
  assert.ok(
    globals.some((g) => g.id === 'floatingPanelToggle' && g.accelerator === 'F10'),
    'Mini Black (F10) must be exported to Electron OS-level global shortcuts',
  );

  // Idle / setup state: mode selector, quality selector, bitrate selector, start broadcast
  const setupHtml = withSimulatedWindow(makeWindowsDesktopWindow(), () =>
    renderToStaticMarkup(
      React.createElement(ElectronOverlayHud, {
        initialState: {
          live: false,
          connecting: false,
          isAuthenticated: true,
          userName: 'Matheus',
          selectedMode: 'friends',
          activeMode: 'friends',
          quality: '1080p',
          supportedQualities: ['480p', '720p', '1080p', '1440p', '2160p'],
          fps: 60,
          manualBitrateMbps: null,
          autoBitrateBps: 10_000_000,
          minManualBitrateMbps: 2,
          maxManualBitrateMbps: 35,
          hotkeyLabel: 'F10',
        },
      }),
    ),
  );
  assert.ok(setupHtml.includes('BLACK STREAM · Mini Black'));
  assert.ok(setupHtml.includes('F10'));
  assert.ok(setupHtml.includes('Transmitir para amigos'));
  assert.ok(setupHtml.includes('Transmitir por convite'));
  assert.ok(setupHtml.includes('Qualidade'));
  assert.ok(setupHtml.includes('1080p'));
  assert.ok(setupHtml.includes('2K'));
  assert.ok(setupHtml.includes('4K'));
  assert.ok(setupHtml.includes('Bitrate'));
  assert.ok(setupHtml.includes('aria-label="Bitrate da transmissão em Mbps"'));
  assert.ok(setupHtml.includes('Iniciar transmissão'));

  // Live state: stop confirmation, quality/bitrate live adjustments, audio controls, invite code
  const liveHtml = withSimulatedWindow(makeWindowsDesktopWindow(), () =>
    renderToStaticMarkup(
      React.createElement(ElectronOverlayHud, {
        initialState: {
          live: true,
          connecting: false,
          title: 'CS2 ao vivo',
          isAuthenticated: true,
          activeMode: 'guest-private',
          inviteCode: 'BLK-9988',
          viewerCount: 3,
          quality: '1440p',
          supportedQualities: ['720p', '1080p', '1440p'],
          fps: 60,
          manualBitrateMbps: 14,
          currentBitrateBps: 13_800_000,
          minManualBitrateMbps: 2,
          maxManualBitrateMbps: 35,
          hasAudioTrack: true,
          outgoingAudioMuted: false,
          outgoingAudioVolume: 0.9,
          confirmingStop: true,
          hotkeyLabel: 'F10',
        },
      }),
    ),
  );
  assert.ok(liveHtml.includes('BLACK STREAM · Mini Black'));
  assert.ok(liveHtml.includes('BLK-9988'));
  assert.ok(liveHtml.includes('14 Mbps'));
  assert.ok(liveHtml.includes('Real: 14 Mbps'));
  assert.ok(liveHtml.includes('Confirmar encerramento da transmissão?'));
  assert.ok(liveHtml.includes('mini-black-confirm-stop'));
  assert.ok(liveHtml.includes('Encerrar'));
  assert.ok(liveHtml.includes('Cancelar'));

  // Verify App.tsx & BroadcastView.tsx wire set-quality, set-bitrate, set-broadcast-mode, start-stream, and confirm-stop
  const appSource = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  const broadcastSource = fs.readFileSync(path.resolve('src/views/BroadcastView.tsx'), 'utf8');
  assert.ok(appSource.includes("cmd.type === 'set-quality'"));
  assert.ok(appSource.includes("cmd.type === 'set-bitrate'"));
  assert.ok(appSource.includes("cmd.type === 'set-broadcast-mode'"));
  assert.ok(appSource.includes("cmd.type === 'start-stream'"));
  assert.ok(broadcastSource.includes("cmd.type === 'set-quality'"));
  assert.ok(broadcastSource.includes("cmd.type === 'set-bitrate'"));
  assert.ok(broadcastSource.includes("cmd.type === 'request-stop'"));
  assert.ok(broadcastSource.includes("cmd.type === 'confirm-stop'"));

  // Quality & bitrate persist via desktopPerformanceEngine before BroadcastView mounts
  installMockLocalStorage();
  const baseProfile = loadDesktopPerformanceProfile();
  saveDesktopPerformanceProfile({
    ...baseProfile,
    quality: '1440p',
    bitrateMode: 'manual',
    manualBitrateMbps: 16,
  });
  const reloadedProfile = loadDesktopPerformanceProfile();
  assert.equal(reloadedProfile.quality, '1440p');
  assert.equal(reloadedProfile.bitrateMode, 'manual');
  assert.equal(reloadedProfile.manualBitrateMbps, 16);
});

// ============================================================================
// 3. Customization of F9/F10 + Desktop Player unassigned defaults vs Web intact
// ============================================================================

test('[7 & 8] Desktop Player starts with F9 (Mini Tela), F10 (Mini Black), and 3 unassigned disabled Player shortcuts; all customizable; Web stays intact', () => {
  installMockLocalStorage();

  // Desktop defaults
  const desktopDefaults = createDefaultShortcutMap({ isDesktop: true });
  assert.equal(desktopDefaults.miniBlackToggle.label, 'F9');
  assert.equal(desktopDefaults.miniBlackToggle.enabled, true);
  assert.equal(desktopDefaults.floatingPanelToggle.label, 'F10');
  assert.equal(desktopDefaults.floatingPanelToggle.enabled, true);

  const unassignedDesktopIds = [
    'playerPlayPause',
    'playerMuteToggle',
    'playerFullscreenToggle',
  ] as const;

  for (const id of unassignedDesktopIds) {
    const b = desktopDefaults[id];
    assert.equal(isShortcutBindingAssigned(b), false, `${id} must start unassigned on Desktop`);
    assert.equal(b.code, '');
    assert.equal(b.key, '');
    assert.equal(b.label, '');
    assert.equal(b.enabled, false, `${id} must start disabled on Desktop`);

    // Cannot be enabled while unassigned
    const enableAttempt = setShortcutEnabledInMap(desktopDefaults, id, true, {
      includeDesktopOnly: true,
    });
    assert.equal(enableAttempt.ok, false);
  }

  // Pressing P, M, F on Desktop triggers NO action while unassigned
  for (const ev of [
    makeKeyEvent({ code: 'KeyP', key: 'p' }),
    makeKeyEvent({ code: 'KeyM', key: 'm' }),
    makeKeyEvent({ code: 'KeyF', key: 'f' }),
  ]) {
    assert.deepEqual(
      findMatchingShortcutsInMap(ev, desktopDefaults, undefined, {
        includeDesktopOnly: true,
      }),
      [],
    );
  }

  // User can individually configure one of the unassigned Desktop Player shortcuts
  const altP = buildShortcutBindingFromEvent(
    makeKeyEvent({ code: 'KeyP', key: 'p', altKey: true }),
  );
  assert.equal(altP.ok, true);
  if (!altP.ok) return;
  const assignOutcome = updateShortcutInMap(
    desktopDefaults,
    'playerPlayPause',
    altP.binding,
    { includeDesktopOnly: true },
  );
  assert.equal(assignOutcome.ok, true);
  assert.equal(assignOutcome.map.playerPlayPause.label, 'Alt+P');
  assert.equal(assignOutcome.map.playerPlayPause.enabled, true);
  assert.equal(isShortcutBindingAssigned(assignOutcome.map.playerMuteToggle), false);
  assert.equal(isShortcutBindingAssigned(assignOutcome.map.playerFullscreenToggle), false);

  // Resetting single Desktop Player shortcut restores it to unassigned/disabled
  const resetPlayer = resetSingleShortcutInMap(assignOutcome.map, 'playerPlayPause', {
    includeDesktopOnly: true,
    isDesktop: true,
  });
  assert.equal(resetPlayer.ok, true);
  assert.equal(isShortcutBindingAssigned(resetPlayer.map.playerPlayPause), false);
  assert.equal(resetPlayer.map.playerPlayPause.enabled, false);

  // User can customize F9 (Mini Tela) and F10 (Mini Black) cleanly without conflict
  const f7 = buildShortcutBindingFromEvent(makeKeyEvent({ code: 'F7', key: 'F7' }));
  const f8 = buildShortcutBindingFromEvent(makeKeyEvent({ code: 'F8', key: 'F8' }));
  assert.equal(f7.ok, true);
  assert.equal(f8.ok, true);
  if (!f7.ok || !f8.ok) return;

  const rebindF9 = updateShortcutInMap(desktopDefaults, 'miniBlackToggle', f7.binding, {
    includeDesktopOnly: true,
  });
  assert.equal(rebindF9.ok, true);
  const rebindF10 = updateShortcutInMap(rebindF9.map, 'floatingPanelToggle', f8.binding, {
    includeDesktopOnly: true,
  });
  assert.equal(rebindF10.ok, true);
  assert.equal(rebindF10.map.miniBlackToggle.label, 'F7');
  assert.equal(rebindF10.map.floatingPanelToggle.label, 'F8');

  // Persists across Desktop reloads via SHORTCUT_DESKTOP_STORAGE_KEY
  saveShortcutMap(rebindF10.map, { isDesktop: true });
  assert.ok(globalThis.localStorage.getItem(SHORTCUT_DESKTOP_STORAGE_KEY));
  const reloadedDesktop = loadShortcutMap({ isDesktop: true });
  assert.equal(reloadedDesktop.miniBlackToggle.label, 'F7');
  assert.equal(reloadedDesktop.floatingPanelToggle.label, 'F8');

  // Conflict check between Mini Tela and Mini Black blocks duplicate key
  const conflict = updateShortcutInMap(reloadedDesktop, 'floatingPanelToggle', f7.binding, {
    includeDesktopOnly: true,
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.conflictWith?.id, 'miniBlackToggle');

  // Legacy v1 localStorage migration on Desktop keeps custom Transmissão/Navegação while applying new Desktop Player defaults
  const store = installMockLocalStorage();
  store.set(
    SHORTCUT_STORAGE_KEY,
    JSON.stringify({
      playerPlayPause: { code: 'KeyP', key: 'p', ctrlKey: false, altKey: false, shiftKey: false, label: 'P', enabled: true },
      miniBlackToggle: { code: 'KeyI', key: 'i', ctrlKey: false, altKey: false, shiftKey: false, label: 'I', enabled: true },
      broadcastStart: { code: 'F6', key: 'F6', ctrlKey: false, altKey: false, shiftKey: false, label: 'F6', enabled: true },
      navHome: { code: 'Digit9', key: '9', ctrlKey: false, altKey: true, shiftKey: false, label: 'Alt+9', enabled: true },
    }),
  );
  const migratedDesktop = loadShortcutMap({ isDesktop: true });
  assert.equal(migratedDesktop.miniBlackToggle.label, 'F9');
  assert.equal(migratedDesktop.floatingPanelToggle.label, 'F10');
  assert.equal(isShortcutBindingAssigned(migratedDesktop.playerPlayPause), false);
  assert.equal(migratedDesktop.broadcastStart.label, 'F6');
  assert.equal(migratedDesktop.navHome.label, 'Alt+9');

  // Web & Mobile Web keep P/M/F defaults intact and NEVER expose Mini Tela / Mini Black
  for (const mobile of [false, true]) {
    withSimulatedWindow(makeWebWindow(mobile), () => {
      const caps = getPlatformCapabilities();
      assert.equal(caps.supportsMiniBlack, false);
      assert.equal(caps.supportsGlobalF10MiniPanel, false);

      const webDefaults = createDefaultShortcutMap({ isDesktop: false });
      assert.equal(webDefaults.playerPlayPause.label, 'P');
      assert.equal(webDefaults.playerPlayPause.enabled, true);
      assert.equal(webDefaults.playerMuteToggle.label, 'M');
      assert.equal(webDefaults.playerFullscreenToggle.label, 'F');

      const webVisible = getVisibleShortcutDefinitions('player', { isDesktop: false });
      assert.deepEqual(
        webVisible.map((d) => d.id),
        ['playerPlayPause', 'playerMuteToggle', 'playerFullscreenToggle'],
      );

      const webShortcutsHtml = renderToStaticMarkup(
        React.createElement(ShortcutsSettingsPanel, {
          shortcutMap: webDefaults,
          onChangeShortcutMap: () => {},
          onResetAllShortcuts: () => {},
        }),
      );
      assert.ok(!webShortcutsHtml.includes('Mini Tela'));
      assert.ok(!webShortcutsHtml.includes('Mini Black'));
      assert.ok(!webShortcutsHtml.includes('Sem atalho'));

      const webTopBarHtml = renderToStaticMarkup(
        React.createElement(TopActionBar, {
          unreadNotificationsCount: 0,
          onOpenFeedback: () => {},
          onOpenNotifications: () => {},
          onOpenPixSupport: () => {},
          onOpenAnnouncements: () => {},
          miniBlackOpen: false,
          miniBlackShortcutLabel: 'F9',
          onToggleMiniBlack: () => {},
          miniBlackControlOpen: false,
          miniBlackControlShortcutLabel: 'F10',
          onToggleMiniBlackControl: () => {},
        }),
      );
      assert.ok(!webTopBarHtml.includes('Mini Tela'));
      assert.ok(!webTopBarHtml.includes('Mini Black'));

      const webWatchHtml = renderToStaticMarkup(
        React.createElement(WatchView, {
          roomName: 'bs-web-room',
          shortcutMap: webDefaults,
          onBackHome: () => {},
        }),
      );
      assert.ok(!webWatchHtml.includes('Mini Tela'));
      assert.ok(!webWatchHtml.includes('Mini Black'));
    });
  }

  // Desktop ShortcutsSettingsPanel shows "Sem atalho" for unassigned Player controls and F9/F10 for Mini Tela/Mini Black
  const desktopShortcutsHtml = withSimulatedWindow(makeWindowsDesktopWindow(), () =>
    renderToStaticMarkup(
      React.createElement(ShortcutsSettingsPanel, {
        shortcutMap: desktopDefaults,
        onChangeShortcutMap: () => {},
        onResetAllShortcuts: () => {},
      }),
    ),
  );
  assert.ok(desktopShortcutsHtml.includes('Mini Tela'));
  assert.ok(desktopShortcutsHtml.includes('Mini Black'));
  assert.ok(desktopShortcutsHtml.includes('F9'));
  assert.ok(desktopShortcutsHtml.includes('F10'));
  assert.ok(desktopShortcutsHtml.includes('Sem atalho'));
  assert.equal(getDefaultBindingForAction('playerPlayPause', { isDesktop: true }).enabled, false);
  assert.equal(getDefaultBindingForAction('playerPlayPause', { isDesktop: false }).label, 'P');
});

// ============================================================================
// 4. Transmission & Navigation shortcuts preserved unchanged
// ============================================================================

test('[9] Transmission and Navigation shortcuts remain completely unchanged and functional on Desktop and Web', () => {
  assert.deepEqual(
    SHORTCUT_CATEGORIES.map((c) => c.id),
    ['player', 'transmissao', 'navegacao'],
  );

  for (const isDesktop of [true, false]) {
    const map = createDefaultShortcutMap({ isDesktop });
    assert.equal(map.broadcastStart.label, 'Ctrl+Shift+B');
    assert.equal(map.broadcastStart.enabled, true);
    assert.equal(map.broadcastStopRequest.label, 'Ctrl+Shift+E');
    assert.equal(map.broadcastStopRequest.enabled, true);
    assert.equal(map.navHome.label, 'Alt+1');
    assert.equal(map.navStreams.label, 'Alt+2');
    assert.equal(map.navPersonalization.label, 'Alt+3');
    assert.equal(map.navAccount.label, 'Alt+4');
    assert.equal(map.navSettings.label, 'Alt+5');
    assert.equal(map.sidebarToggle.label, 'Alt+B');

    const expectedMatches: Array<[string, KeyboardEvent]> = [
      ['broadcastStart', makeKeyEvent({ code: 'KeyB', key: 'b', ctrlKey: true, shiftKey: true })],
      ['broadcastStopRequest', makeKeyEvent({ code: 'KeyE', key: 'e', ctrlKey: true, shiftKey: true })],
      ['navHome', makeKeyEvent({ code: 'Digit1', key: '1', altKey: true })],
      ['navStreams', makeKeyEvent({ code: 'Digit2', key: '2', altKey: true })],
      ['navPersonalization', makeKeyEvent({ code: 'Digit3', key: '3', altKey: true })],
      ['navAccount', makeKeyEvent({ code: 'Digit4', key: '4', altKey: true })],
      ['navSettings', makeKeyEvent({ code: 'Digit5', key: '5', altKey: true })],
      ['sidebarToggle', makeKeyEvent({ code: 'KeyB', key: 'b', altKey: true })],
    ];
    for (const [id, ev] of expectedMatches) {
      assert.deepEqual(
        findMatchingShortcutsInMap(ev, map, undefined, { includeDesktopOnly: isDesktop }),
        [id],
        `Expected ${id} to match on isDesktop=${isDesktop}`,
      );
    }
  }
});

// ============================================================================
// 5. Independence between Mini Tela (F9) and Mini Black (F10) Electron windows
// ============================================================================

test('[10] Mini Tela (F9) and Mini Black (F10) use completely independent Electron windows, IPC channels, and tray labels', () => {
  const mainSrc = fs.readFileSync(path.resolve('electron/main.cjs'), 'utf8');

  // Separate BrowserWindow constructors & distinct window titles
  assert.ok(mainSrc.includes("title: 'BLACK STREAM Mini Black'"));
  assert.ok(mainSrc.includes("title: 'BLACK STREAM Mini Tela'"));
  assert.ok(mainSrc.includes("buildAppUrl('electronOverlay', '1')"));
  assert.ok(mainSrc.includes("buildAppUrl('electronMiniBlack', '1')"));

  // Both internal windows excluded from screen capture
  assert.ok(mainSrc.includes("if (src.name === 'BLACK STREAM Mini Black') return true;"));
  assert.ok(mainSrc.includes("if (src.name === 'BLACK STREAM Mini Tela') return true;"));

  // Independent shortcut routing in Electron main process
  assert.ok(mainSrc.includes("if (actionId === 'floatingPanelToggle')"));
  assert.ok(mainSrc.includes("mainWindow.webContents.send('blackstream:global-shortcut-triggered', actionId)"));

  // Independent visibility toggles do NOT close or touch each other
  const showOverlayFn = mainSrc.slice(
    mainSrc.indexOf('function showOverlayWindow()'),
    mainSrc.indexOf('function showMiniBlackWindow('),
  );
  assert.ok(!showOverlayFn.includes('hideMiniBlackWindow'));
  const showMiniTelaFn = mainSrc.slice(
    mainSrc.indexOf('function showMiniBlackWindow('),
    mainSrc.indexOf('function toggleOverlayFromShortcut('),
  );
  assert.ok(!showMiniTelaFn.includes('hideOverlayWindow'));

  // Tray controller reflects Mini Black (F10)
  const idleTray = trayController.buildTrayMenuTemplate({
    isLive: false,
    overlayVisible: false,
    hotkeyLabel: 'F10',
  });
  const openTray = trayController.buildTrayMenuTemplate({
    isLive: true,
    overlayVisible: true,
    hotkeyLabel: 'F10',
  });
  assert.equal(
    idleTray.find((i) => i.id === 'toggle-overlay')?.label,
    'Abrir Mini Black (F10)',
  );
  assert.equal(
    openTray.find((i) => i.id === 'toggle-overlay')?.label,
    'Ocultar Mini Black (F10)',
  );
});
