import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ElectronMiniBlackHud } from '../src/components/ElectronOverlays';
import { ShortcutsSettingsPanel } from '../src/components/ShortcutsSettingsPanel';
import { TopActionBar } from '../src/components/TopActionBar';
import {
  buildMiniBlackWatchDirectory,
  computeMiniBlackFrameProfile,
} from '../src/lib/miniBlackState';
import {
  getPlatformCapabilities,
  type PlatformWindowLike,
} from '../src/lib/platform';
import {
  createDefaultShortcutMap,
  findMatchingShortcutsInMap,
  getVisibleShortcutDefinitions,
  sanitizeShortcutMap,
} from '../src/lib/shortcuts';
import {
  closePublishSession,
  closeWatchSession,
  createInitialSimultaneousState,
  openPublishWorkspace,
  openWatchSession,
  setSimultaneousLayoutMode,
  shouldKeepLiveStreamsSubscriptionActive,
  updatePublishSessionMeta,
} from '../src/lib/simultaneousSessions';
import { WatchView } from '../src/views/WatchView';
import type { FriendSummary, PublicStream } from '../src/shared/types';

type Bounds = { x: number; y: number; width: number; height: number };

const require = createRequire(import.meta.url);
const miniBlackWindowState = require('../electron/miniBlackWindowState.cjs') as {
  MINI_BLACK_DEFAULT_WIDTH: number;
  MINI_BLACK_DEFAULT_HEIGHT: number;
  MINI_BLACK_MIN_WIDTH: number;
  MINI_BLACK_MIN_HEIGHT: number;
  clampBoundsToWorkArea: (bounds: Bounds, workArea: Bounds) => Bounds;
  computeInitialMiniBlackBounds: (workArea: Bounds, savedBounds?: Bounds | null) => Bounds;
  computeExpandedMiniBlackBounds: (workArea: Bounds, savedBounds?: Bounds | null) => Bounds;
  createMiniBlackWindowController: () => {
    getMode: () => 'compact' | 'expanded' | 'fullscreen';
    getSnapshot: () => {
      mode: 'compact' | 'expanded' | 'fullscreen';
      modeBeforeFullscreen: 'compact' | 'expanded';
      savedCompactBounds: Bounds | null;
      savedExpandedBounds: Bounds | null;
    };
    recordBounds: (bounds: Bounds, workArea: Bounds) => void;
    resolveShowBounds: (workArea: Bounds) => Bounds;
    toggleExpand: (
      workArea: Bounds,
      currentBounds?: Bounds,
    ) => {
      nextMode: 'compact' | 'expanded' | 'fullscreen';
      exitFullscreen: boolean;
      targetBounds: Bounds;
    };
    toggleFullscreen: (
      workArea: Bounds,
      currentBounds?: Bounds,
      forceValue?: boolean,
    ) => {
      nextMode: 'compact' | 'expanded' | 'fullscreen';
      enterFullscreen: boolean;
      restoreBounds: Bounds | null;
    };
    prepareHide: () => {
      wasFullscreen: boolean;
      nextMode: 'compact' | 'expanded' | 'fullscreen';
    };
  };
};

function withSimulatedWindow<T>(
  win: PlatformWindowLike | undefined,
  fn: () => T,
): T {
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
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/134.0.0.0 Safari/537.36',
      platform: mobile ? 'iPhone' : 'Win32',
    },
  };
}

function makeWindowsDesktopWindow(): PlatformWindowLike {
  return {
    navigator: {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/45.6.1',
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

function makeFriend(
  overrides: Partial<FriendSummary> & { id: string; name: string },
): FriendSummary {
  return {
    id: overrides.id,
    name: overrides.name,
    username: overrides.username ?? overrides.name.toLowerCase(),
    bio: overrides.bio ?? '',
    avatarUrl: overrides.avatarUrl ?? null,
    bannerUrl: overrides.bannerUrl ?? null,
    profileCustomization: overrides.profileCustomization ?? {
      accentColor: '#DC2626',
      visualTheme: 'default',
      lightingEnabled: false,
      lightingIntensity: 0,
      bannerAppearance: 'sharp',
      bannerOverlayOpacity: 0.5,
      elementStyle: 'elevated-3d',
    },
    presenceStatus: overrides.presenceStatus ?? 'online',
    isOnline: overrides.isOnline ?? overrides.presenceStatus !== 'offline',
    lastSeenAt: overrides.lastSeenAt ?? Date.now(),
    isFriend: overrides.isFriend ?? true,
    canViewProfile: overrides.canViewProfile ?? true,
  };
}

function makeStream(
  overrides: Partial<PublicStream> & { roomName: string; hostName: string },
): PublicStream {
  return {
    roomName: overrides.roomName,
    title: overrides.title ?? `Live de ${overrides.hostName}`,
    hostName: overrides.hostName,
    hostUserId: overrides.hostUserId ?? null,
    streamMode: overrides.streamMode ?? 'friends',
    quality: overrides.quality ?? '1080p',
    fps: overrides.fps ?? 60,
    viewerCount: overrides.viewerCount ?? 2,
    startedAt: overrides.startedAt ?? Date.now() - 60_000,
    hasTabAudio: overrides.hasTabAudio ?? true,
    displaySurface: overrides.displaySurface ?? 'monitor',
    actualWidth: overrides.actualWidth ?? 1920,
    actualHeight: overrides.actualHeight ?? 1080,
    actualFps: overrides.actualFps ?? 60,
    transport: overrides.transport ?? 'livekit',
  };
}

const WORK_AREA_1080P: Bounds = { x: 0, y: 0, width: 1920, height: 1080 };

// ── 1. Abrir e fechar Mini Black (Janela Independente + Single Instance) ──────

test('Stage 5 [1]: Independent Mini Black window opens, closes cleanly, stays single-instance, and is excluded from screen capture', () => {
  const controller = miniBlackWindowState.createMiniBlackWindowController();
  const initialBounds = controller.resolveShowBounds(WORK_AREA_1080P);
  assert.equal(initialBounds.width, miniBlackWindowState.MINI_BLACK_DEFAULT_WIDTH);
  assert.equal(initialBounds.height, miniBlackWindowState.MINI_BLACK_DEFAULT_HEIGHT);
  assert.equal(controller.getMode(), 'compact');

  // Closing from fullscreen cleanly exits fullscreen and restores compact mode
  controller.toggleFullscreen(WORK_AREA_1080P, initialBounds, true);
  assert.equal(controller.getMode(), 'fullscreen');
  const hideRes = controller.prepareHide();
  assert.equal(hideRes.wasFullscreen, true);
  assert.equal(hideRes.nextMode, 'compact');

  const mainCjs = fs.readFileSync(path.resolve('electron/main.cjs'), 'utf8');
  const preloadCjs = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');

  assert.ok(mainCjs.includes('app.requestSingleInstanceLock()'));
  assert.ok(mainCjs.includes('resizable: true'));
  assert.ok(mainCjs.includes('fullscreenable: true'));
  assert.ok(mainCjs.includes("miniBlackWindow.on('close'"));
  assert.ok(mainCjs.includes("'blackstream:mini-black-window-state'"));
  assert.ok(
    mainCjs.includes('isInternalBlackStreamWindow') &&
      mainCjs.includes('miniBlackWindow'),
  );
  assert.ok(preloadCjs.includes('onElectronMiniBlackWindowState'));
  assert.ok(preloadCjs.includes('sendElectronMiniBlackCommand'));
});

// ── 2. Atalhos F9 (Mini Tela) e F10 (Mini Black) (Desktop-only + reatribuição) ──

test('Stage 5 [2]: Desktop preserves Mini Tela (F9) and Mini Black (F10) in Player category with custom rebinding support', () => {
  const defaults = createDefaultShortcutMap({ isDesktop: true });
  assert.equal(defaults.miniBlackToggle.code, 'F9');
  assert.equal(defaults.miniBlackToggle.shiftKey, false);
  assert.equal(defaults.floatingPanelToggle.code, 'F10');
  assert.equal(defaults.floatingPanelToggle.shiftKey, false);

  const playerDesktopDefs = getVisibleShortcutDefinitions('player', {
    isDesktop: true,
  });
  assert.deepEqual(
    playerDesktopDefs.map((d) => d.id),
    [
      'miniBlackToggle',
      'floatingPanelToggle',
      'playerPlayPause',
      'playerMuteToggle',
      'playerFullscreenToggle',
    ],
  );

  // Match default F9 and F10 on Desktop
  const matchF9 = findMatchingShortcutsInMap(
    makeKeyEvent({ code: 'F9', key: 'F9' }),
    defaults,
    undefined,
    { includeDesktopOnly: true },
  );
  assert.equal(matchF9[0], 'miniBlackToggle');

  const matchF10 = findMatchingShortcutsInMap(
    makeKeyEvent({ code: 'F10', key: 'F10' }),
    defaults,
    undefined,
    { includeDesktopOnly: true },
  );
  assert.equal(matchF10[0], 'floatingPanelToggle');

  // Rebinding works via sanitizeShortcutMap
  const rebound = sanitizeShortcutMap(
    {
      ...defaults,
      miniBlackToggle: {
        code: 'KeyM',
        key: 'm',
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
        label: 'Ctrl+M',
        enabled: true,
      },
    },
    { isDesktop: true },
  );
  assert.equal(rebound.miniBlackToggle.code, 'KeyM');
  assert.equal(rebound.miniBlackToggle.ctrlKey, true);

  // App.tsx allows miniBlackToggle and floatingPanelToggle on Desktop
  const appSource = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.ok(appSource.includes("if (actionId === 'miniBlackToggle')"));
  assert.ok(appSource.includes("if (actionId === 'floatingPanelToggle')"));
  assert.ok(appSource.includes('handleToggleDesktopMiniBlack()'));
  assert.ok(appSource.includes('handleToggleDesktopMiniBlackControl()'));
});

// ── 3. Movimentação e redimensionamento da janela ─────────────────────────────

test('Stage 5 [3]: Mini Black window persists moved & resized bounds and clamps within workArea', () => {
  const controller = miniBlackWindowState.createMiniBlackWindowController();
  controller.recordBounds(
    { x: 240, y: 180, width: 640, height: 420 },
    WORK_AREA_1080P,
  );

  // Closing and reopening restores the user's saved position & size
  controller.prepareHide();
  const reopened = controller.resolveShowBounds(WORK_AREA_1080P);
  assert.deepEqual(reopened, { x: 240, y: 180, width: 640, height: 420 });

  // Off-screen coordinates and tiny dimensions are safely clamped
  const clamped = miniBlackWindowState.clampBoundsToWorkArea(
    { x: 9999, y: -500, width: 120, height: 90 },
    WORK_AREA_1080P,
  );
  assert.equal(clamped.width, miniBlackWindowState.MINI_BLACK_MIN_WIDTH);
  assert.equal(clamped.height, miniBlackWindowState.MINI_BLACK_MIN_HEIGHT);
  assert.ok(clamped.x >= WORK_AREA_1080P.x);
  assert.ok(clamped.x + clamped.width <= WORK_AREA_1080P.x + WORK_AREA_1080P.width);
  assert.ok(clamped.y >= WORK_AREA_1080P.y);
});

// ── 4. Expansão e tela cheia ──────────────────────────────────────────────────

test('Stage 5 [4]: Expand/collapse and fullscreen transitions restore compact bounds and scale frame profile', () => {
  const controller = miniBlackWindowState.createMiniBlackWindowController();
  const userCompact: Bounds = { x: 100, y: 120, width: 480, height: 340 };
  controller.recordBounds(userCompact, WORK_AREA_1080P);

  // Expand from compact
  const expanded = controller.toggleExpand(WORK_AREA_1080P, userCompact);
  assert.equal(expanded.nextMode, 'expanded');
  assert.ok(expanded.targetBounds.width > 480);
  assert.ok(expanded.targetBounds.height > 340);

  // Enter fullscreen from expanded
  const fsOn = controller.toggleFullscreen(
    WORK_AREA_1080P,
    expanded.targetBounds,
    true,
  );
  assert.equal(fsOn.nextMode, 'fullscreen');
  assert.equal(fsOn.enterFullscreen, true);
  assert.equal(controller.getMode(), 'fullscreen');

  // Exit fullscreen restores expanded mode & bounds
  const fsOff = controller.toggleFullscreen(
    WORK_AREA_1080P,
    expanded.targetBounds,
    false,
  );
  assert.equal(fsOff.nextMode, 'expanded');
  assert.equal(fsOff.enterFullscreen, false);
  assert.ok(fsOff.restoreBounds);

  // Collapse back to compact restores user's original 480x340 bounds
  const collapsed = controller.toggleExpand(
    WORK_AREA_1080P,
    fsOff.restoreBounds ?? expanded.targetBounds,
  );
  assert.equal(collapsed.nextMode, 'compact');
  assert.deepEqual(collapsed.targetBounds, userCompact);

  // Frame profiles scale smoothly from compact -> expanded -> fullscreen
  const compactProfile = computeMiniBlackFrameProfile('compact');
  const expandedProfile = computeMiniBlackFrameProfile('expanded');
  const fullscreenProfile = computeMiniBlackFrameProfile('fullscreen');
  assert.ok(compactProfile.maxWidth < expandedProfile.maxWidth);
  assert.ok(expandedProfile.maxWidth < fullscreenProfile.maxWidth);
  assert.ok(fullscreenProfile.baseIntervalMs <= compactProfile.baseIntervalMs);
});

// ── 5. Listagem de amigos transmitindo (Aba Assistir) ─────────────────────────

test('Stage 5 [5]: Watch directory differentiates streaming, online, and offline friends and reacts to stream end', () => {
  const friends: FriendSummary[] = [
    makeFriend({ id: 'u-offline', name: 'Carlos', presenceStatus: 'offline', isOnline: false }),
    makeFriend({ id: 'u-online', name: 'Bruno', presenceStatus: 'online', isOnline: true }),
    makeFriend({ id: 'u-live', name: 'Alice', presenceStatus: 'online', isOnline: true }),
  ];

  const liveStreams: PublicStream[] = [
    makeStream({
      roomName: 'bs-alice',
      hostName: 'Alice',
      hostUserId: 'u-live',
      title: 'Valorant Ranked',
      viewerCount: 4,
    }),
    makeStream({
      roomName: 'bs-me',
      hostName: 'Eu',
      hostUserId: 'u-me',
      title: 'Minha Própria Live',
    }),
    makeStream({
      roomName: 'bsg-guest-1',
      hostName: 'Convidado',
      streamMode: 'guest-private',
      title: 'Sala Privada Autorizada',
    }),
  ];

  const dir = buildMiniBlackWatchDirectory({
    friends,
    presenceUpdates: {
      'u-online': { presenceStatus: 'away', isOnline: true, lastSeenAt: Date.now() },
    },
    streams: liveStreams,
    ownPublishRoomName: 'bs-me',
    ownUserId: 'u-me',
  });

  assert.equal(dir.streamingFriends.length, 1);
  assert.equal(dir.onlineFriends.length, 1);
  assert.equal(dir.offlineFriends.length, 1);
  assert.deepEqual(
    dir.friends.map((f) => [f.name, f.status]),
    [
      ['Alice', 'streaming'],
      ['Bruno', 'online'],
      ['Carlos', 'offline'],
    ],
  );
  // Own broadcast room is excluded from selectable extra streams
  assert.equal(dir.extraLiveStreams.length, 1);
  assert.equal(dir.extraLiveStreams[0].roomName, 'bsg-guest-1');

  // Render Watch tab inside ElectronMiniBlackHud and verify all three statuses appear
  const html = withSimulatedWindow(makeWindowsDesktopWindow(), () =>
    renderToStaticMarkup(
      React.createElement(ElectronMiniBlackHud, {
        initialState: {
          active: true,
          activeTab: 'watch',
          hasWatchSession: false,
          isAuthenticated: true,
          friends: dir.friends,
          extraLiveStreams: dir.extraLiveStreams,
          liveStreamsCount: 2,
        },
      }),
    ),
  );
  assert.ok(html.includes('Assistir'));
  assert.ok(html.includes('data-friend-status="streaming"'));
  assert.ok(html.includes('Alice'));
  assert.ok(html.includes('Valorant Ranked'));
  assert.ok(html.includes('Ao vivo'));
  assert.ok(html.includes('data-friend-status="online"'));
  assert.ok(html.includes('Bruno'));
  assert.ok(html.includes('Ausente'));
  assert.ok(html.includes('data-friend-status="offline"'));
  assert.ok(html.includes('Carlos'));
  assert.ok(html.includes('Offline'));
  assert.ok(html.includes('Sala Privada Autorizada'));

  // When Alice's stream ends, she immediately moves from streaming -> online
  const afterEnd = buildMiniBlackWatchDirectory({
    friends,
    presenceUpdates: {},
    streams: [],
    ownPublishRoomName: null,
    ownUserId: 'u-me',
  });
  assert.equal(afterEnd.streamingFriends.length, 0);
  assert.equal(afterEnd.friends.find((f) => f.id === 'u-live')?.status, 'online');
});

// ── 6. Seleção e reprodução de transmissão no Mini Black ──────────────────────

test('Stage 5 [6]: Selecting a stream inside Mini Black opens Watch without stealing main window surface and renders Player HUD', () => {
  const sim = createInitialSimultaneousState();
  const opened = openWatchSession(sim, {
    roomName: 'bs-alice',
    streamMode: 'friends',
    accountUserId: 'u-me',
    sessionId: 'watch-mb-1',
    preserveVisibleSurface: true,
  });
  assert.equal(opened.blockedReason, undefined);
  assert.equal(opened.state.watch?.roomName, 'bs-alice');
  assert.equal(opened.state.visibleSurface, 'shell');

  const html = withSimulatedWindow(makeWindowsDesktopWindow(), () =>
    renderToStaticMarkup(
      React.createElement(ElectronMiniBlackHud, {
        initialState: {
          active: true,
          activeTab: 'player',
          hasWatchSession: true,
          roomName: 'bs-alice',
          title: 'Valorant Ranked',
          hostName: 'Alice',
          connectionState: 'connected',
          connectionLabel: 'Conectado',
          resolutionText: '1920×1080',
          fpsText: '60 FPS',
        },
        initialFrameSrc:
          'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=',
      }),
    ),
  );
  assert.ok(html.includes('Valorant Ranked'));
  assert.ok(html.includes('Conectado'));
  assert.ok(html.includes('1920×1080'));
  assert.ok(html.includes('60 FPS'));
  assert.ok(html.includes('data:image/webp;base64,'));
});

// ── 7. Controles de áudio, volume, pausa e desbloqueio ────────────────────────

test('Stage 5 [7]: Mini Black renders real play/pause, mute/unmute, volume slider, and audio unlock controls', () => {
  const html = withSimulatedWindow(makeWindowsDesktopWindow(), () =>
    renderToStaticMarkup(
      React.createElement(ElectronMiniBlackHud, {
        initialState: {
          active: true,
          activeTab: 'player',
          hasWatchSession: true,
          roomName: 'bs-alice',
          title: 'CS2 Finals',
          muted: false,
          volume: 0.72,
          localPaused: false,
          canPlaybackAudio: false,
          hasAudioTrack: true,
        },
      }),
    ),
  );
  assert.ok(html.includes('aria-label="Pausar reprodução"'));
  assert.ok(html.includes('aria-label="Silenciar"'));
  assert.ok(html.includes('aria-label="Volume do Mini Tela"'));
  assert.ok(html.includes('value="0.72"'));
  assert.ok(html.includes('72%'));
  assert.ok(html.includes('Ativar áudio'));

  // Verify WatchView wires all real playback commands from Electron Mini Black
  const watchSource = fs.readFileSync(path.resolve('src/views/WatchView.tsx'), 'utf8');
  assert.ok(watchSource.includes("cmd.type === 'toggle-play-pause'"));
  assert.ok(watchSource.includes("cmd.type === 'toggle-mute'"));
  assert.ok(watchSource.includes("cmd.type === 'set-volume'"));
  assert.ok(watchSource.includes("cmd.type === 'unlock-audio'"));
  assert.ok(watchSource.includes("cmd.type === 'safe-reconnect'"));
});

// ── 8. Alteração de qualidade (somente qualidades realmente suportadas) ───────

test('Stage 5 [8]: Quality selector exposes ONLY genuinely supported qualities and never invents unsupported options', () => {
  const html = withSimulatedWindow(makeWindowsDesktopWindow(), () =>
    renderToStaticMarkup(
      React.createElement(ElectronMiniBlackHud, {
        initialState: {
          active: true,
          activeTab: 'player',
          hasWatchSession: true,
          roomName: 'bs-alice',
          title: 'Live 720p',
          selectedQuality: '720p',
          availableQualities: [
            { value: 'auto', label: 'Automático' },
            { value: '480p', label: '480p' },
            { value: '720p', label: '720p' },
          ],
        },
      }),
    ),
  );
  assert.ok(html.includes('aria-label="Qualidade de reprodução do Mini Tela"'));
  assert.ok(html.includes('Automático'));
  assert.ok(html.includes('480p'));
  assert.ok(html.includes('720p'));
  assert.ok(!html.includes('>1080p<'));
  assert.ok(!html.includes('>2K<'));

  // WatchView validates set-quality against isQualityAvailable before applying
  const watchSource = fs.readFileSync(path.resolve('src/views/WatchView.tsx'), 'utf8');
  assert.ok(
    watchSource.includes("cmd.type === 'set-quality'") &&
      watchSource.includes('isQualityAvailable(requested)'),
  );
});

// ── 9. Encerramento da visualização ───────────────────────────────────────────

test('Stage 5 [9]: Ending viewing from Mini Black renders Encerrar button and closes ONLY the watch session', () => {
  const html = withSimulatedWindow(makeWindowsDesktopWindow(), () =>
    renderToStaticMarkup(
      React.createElement(ElectronMiniBlackHud, {
        initialState: {
          active: true,
          activeTab: 'player',
          hasWatchSession: true,
          roomName: 'bs-alice',
          title: 'Live do Amigo',
        },
      }),
    ),
  );
  assert.ok(html.includes('aria-label="Encerrar visualização"'));
  assert.ok(html.includes('Encerrar'));

  let sim = createInitialSimultaneousState();
  sim = openWatchSession(sim, {
    roomName: 'bs-alice',
    streamMode: 'friends',
    accountUserId: 'u-me',
    sessionId: 'watch-1',
    preserveVisibleSurface: true,
  }).state;
  sim = closeWatchSession(sim);
  assert.equal(sim.watch, null);
  assert.equal(sim.visibleSurface, 'shell');
});

// ── 10. Assistir amigo no Mini Black enquanto transmite simultaneamente ───────

test('Stage 5 [10]: Watching a friend inside Mini Black while broadcasting keeps own broadcast 100% live and undisturbed', () => {
  let sim = createInitialSimultaneousState();
  sim = openPublishWorkspace(sim, 'u-me', 'friends');
  sim = updatePublishSessionMeta(sim, {
    isLive: true,
    roomName: 'bs-me',
    title: 'Minha Live Principal',
    streamMode: 'friends',
    accountUserId: 'u-me',
  });
  assert.equal(sim.visibleSurface, 'broadcast');
  assert.equal(sim.publish.isLive, true);

  // Live streams subscription stays active when Mini Black is open while broadcasting
  assert.equal(shouldKeepLiveStreamsSubscriptionActive(sim, true), true);

  // Selecting own live is blocked cleanly
  const selfAttempt = openWatchSession(sim, {
    roomName: 'bs-me',
    streamMode: 'friends',
    accountUserId: 'u-me',
    sessionId: 'watch-self',
    preserveVisibleSurface: true,
  });
  assert.equal(selfAttempt.blockedReason, 'self-broadcast');
  assert.equal(selfAttempt.state.publish.isLive, true);

  // Selecting friend's stream mounts Watch while preserving main window on 'broadcast'
  const openedFriend = openWatchSession(sim, {
    roomName: 'bs-alice',
    streamMode: 'friends',
    accountUserId: 'u-me',
    sessionId: 'watch-alice',
    preserveVisibleSurface: true,
  });
  assert.equal(openedFriend.blockedReason, undefined);
  assert.equal(openedFriend.state.publish.isLive, true);
  assert.equal(openedFriend.state.publish.roomName, 'bs-me');
  assert.equal(openedFriend.state.watch?.roomName, 'bs-alice');
  assert.equal(openedFriend.state.visibleSurface, 'broadcast');

  // Mini Black shows simultaneous live badge ("Sua live ativa")
  const html = withSimulatedWindow(makeWindowsDesktopWindow(), () =>
    renderToStaticMarkup(
      React.createElement(ElectronMiniBlackHud, {
        initialState: {
          active: true,
          activeTab: 'player',
          hasWatchSession: true,
          roomName: 'bs-alice',
          title: 'Live da Alice',
          isOwnBroadcastLive: true,
          ownBroadcastTitle: 'Minha Live Principal',
        },
      }),
    ),
  );
  assert.ok(html.includes('data-testid="mini-black-own-broadcast-badge"'));
  assert.ok(html.includes('Sua live ativa'));

  // Ending viewing in Mini Black closes ONLY Watch; own broadcast remains live
  const afterStopWatch = closeWatchSession(openedFriend.state);
  assert.equal(afterStopWatch.watch, null);
  assert.equal(afterStopWatch.publish.mounted, true);
  assert.equal(afterStopWatch.publish.isLive, true);
  assert.equal(afterStopWatch.publish.roomName, 'bs-me');
  assert.equal(afterStopWatch.visibleSurface, 'broadcast');

  // App.tsx keeps hidden Watch pane inside viewport bounds (never display:none or -left-[9999px] culled)
  const appSource = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.ok(appSource.includes('keepWatchOffscreenForMiniBlack'));
  assert.ok(appSource.includes('opacity-[0.004]'));
  assert.ok(appSource.includes('-z-50'));
});

// ── 11. Preservação integral da Etapa 4 (transmissões simultâneas) ────────────

test('Stage 5 [11]: Stage 4 simultaneous stream layouts and independent session lifecycles remain intact', () => {
  let sim = createInitialSimultaneousState();
  sim = openPublishWorkspace(sim, 'u-1', 'friends');
  sim = updatePublishSessionMeta(sim, {
    isLive: true,
    roomName: 'bs-host',
    title: 'Host Live',
    streamMode: 'friends',
    accountUserId: 'u-1',
  });
  // Standard Watch open (without preserveVisibleSurface) still enters 'simultaneous' split view
  sim = openWatchSession(sim, {
    roomName: 'bs-friend',
    streamMode: 'friends',
    accountUserId: 'u-1',
    sessionId: 'w-1',
  }).state;
  assert.equal(sim.visibleSurface, 'simultaneous');
  assert.equal(sim.layoutMode, 'split');

  sim = setSimultaneousLayoutMode(sim, 'focus-watch');
  assert.equal(sim.layoutMode, 'focus-watch');

  // Closing publish leaves watch running
  const watchOnly = closePublishSession(sim);
  assert.equal(watchOnly.publish.mounted, false);
  assert.equal(watchOnly.watch?.roomName, 'bs-friend');
  assert.equal(watchOnly.visibleSurface, 'watch');
});

// ── 12. Ausência contínua do Mini Black na Web e Mobile Web ───────────────────

test('Stage 5 [12]: Mini Black stays 100% absent on Web and Mobile Web across TopActionBar, WatchView, and Shortcuts', () => {
  for (const isMobile of [false, true]) {
    withSimulatedWindow(makeWebWindow(isMobile), () => {
      assert.equal(getPlatformCapabilities().supportsMiniBlack, false);

      const topBarHtml = renderToStaticMarkup(
        React.createElement(TopActionBar, {
          unreadNotificationsCount: 0,
          onOpenFeedback: () => {},
          onOpenNotifications: () => {},
          onOpenPixSupport: () => {},
          onOpenAnnouncements: () => {},
          miniBlackOpen: false,
          miniBlackShortcutLabel: 'I',
          miniBlackLiveCount: 3,
          onToggleMiniBlack: () => {},
        }),
      );
      assert.ok(!topBarHtml.includes('Mini Black'));
      assert.ok(!topBarHtml.includes('desktop-mini-black-trigger'));

      const watchHtml = renderToStaticMarkup(
        React.createElement(WatchView, {
          roomName: 'bs-friend-room',
          onBackHome: () => {},
          externalMiniBlackActive: true,
          onRequestToggleDesktopMiniBlack: () => {},
        }),
      );
      assert.ok(!watchHtml.includes('Mini Black'));
      assert.ok(!watchHtml.includes('Reproduzindo no Mini Black'));

      const shortcutsHtml = renderToStaticMarkup(
        React.createElement(ShortcutsSettingsPanel, {
          shortcutMap: createDefaultShortcutMap(),
          onChangeShortcutMap: () => {},
          onResetAllShortcuts: () => {},
        }),
      );
      assert.ok(!shortcutsHtml.includes('Mini Black'));
    });
  }

  // Confirm Desktop TopActionBar DOES render Mini Tela & Mini Black triggers when provided
  const desktopTopBarHtml = withSimulatedWindow(makeWindowsDesktopWindow(), () =>
    renderToStaticMarkup(
      React.createElement(TopActionBar, {
        unreadNotificationsCount: 0,
        onOpenFeedback: () => {},
        onOpenNotifications: () => {},
        onOpenPixSupport: () => {},
        onOpenAnnouncements: () => {},
        miniBlackOpen: false,
        miniBlackShortcutLabel: 'F9',
        miniBlackLiveCount: 2,
        onToggleMiniBlack: () => {},
        miniBlackControlOpen: false,
        miniBlackControlShortcutLabel: 'F10',
        onToggleMiniBlackControl: () => {},
      }),
    ),
  );
  assert.ok(desktopTopBarHtml.includes('desktop-mini-black-trigger'));
  assert.ok(desktopTopBarHtml.includes('Mini Tela'));
  assert.ok(desktopTopBarHtml.includes('desktop-mini-black-control-trigger'));
  assert.ok(desktopTopBarHtml.includes('Mini Black'));
});
