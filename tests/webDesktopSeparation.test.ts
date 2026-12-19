import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  getPlatformCapabilities,
  isElectronDesktopEnvironment,
  isWebBrowserEnvironment,
  isWindowsDesktopEnvironment,
  type PlatformWindowLike,
} from '../src/lib/platform.ts';
import {
  createDefaultShortcutMap,
  getVisibleShortcutDefinitions,
} from '../src/lib/shortcuts.ts';
import { detectBrowserOverlayCapabilities } from '../src/lib/browserCapabilities.ts';
import { isDesktopUpdaterBridgeAvailable } from '../src/hooks/useDesktopUpdater.ts';
import { DesktopWindowsSettingsCard } from '../src/components/DesktopWindowsSettingsCard.tsx';
import { DesktopUpdatesSettingsCard } from '../src/components/DesktopUpdatesSettingsCard.tsx';
import { DesktopUpdateBanner } from '../src/components/DesktopUpdateBanner.tsx';
import { ShortcutsSettingsPanel } from '../src/components/ShortcutsSettingsPanel.tsx';
import { ElectronOverlayHud } from '../src/components/ElectronOverlays.tsx';
import { setSupabaseVerifierOverride } from '../src/server/supabaseVerifier.ts';
import { setStreamFriendshipVerifierOverride } from '../src/server/streamAuth.ts';
import { GUEST_STREAM_HEADER_NAME } from '../src/server/guestStreamAuth.ts';
import type {
  JoinStreamResponse,
  PublicStream,
  StartStreamResponse,
} from '../src/shared/types.ts';

const require = createRequire(import.meta.url);
const desktopSettingsMod = require('../electron/desktopSettings.cjs') as {
  buildWindowsLoginItemSettings: (
    settings: { launchAtLogin: boolean; startMinimized: boolean },
    runtime?: { execPath?: string },
  ) => { openAtLogin: boolean; args: string[]; path?: string };
  shouldHideToTrayOnClose: (opts: {
    isQuitting: boolean;
    isBroadcastLive: boolean;
    settings: { closeToTray: boolean };
  }) => boolean;
};
const trayControllerMod = require('../electron/trayController.cjs') as {
  buildTrayMenuTemplate: (opts?: {
    isLive?: boolean;
    overlayVisible?: boolean;
    hotkeyLabel?: string;
    handlers?: Record<string, () => void>;
  }) => Array<{ id?: string; label?: string; type?: string; click?: () => void }>;
  getTrayTooltip: (isLive: boolean) => string;
};

function createMockWindowsElectronWindow(): PlatformWindowLike {
  return {
    navigator: {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/45.0.0',
      platform: 'Win32',
    },
    blackStreamDesktop: {
      isElectronDesktop: true,
      platform: 'win32',
      isWindowsDesktop: true,
      isDesktopOverlaySupported: true,
      isDesktopOAuthSupported: true,
      isDesktopUpdaterSupported: true,
      isDesktopTraySupported: true,
      isDesktopPerformanceEngineSupported: true,
      apiBaseUrl: 'https://black-stream.onrender.com',
      toggleAlwaysOnTopOverlay: () => {},
      updateElectronOverlayState: () => {},
      toggleElectronMiniBlack: () => {},
      listDesktopSources: async () => [],
      selectDesktopSource: async () => ({ ok: true }),
      openExternalOAuthUrl: async () => ({ ok: true }),
      getUpdaterState: async () => ({
        supported: true,
        channelConfigured: true,
        providerLabel: 'GitHub Releases',
        status: 'idle',
        currentVersion: '1.0.0',
        availableVersion: null,
        releaseDate: null,
        releaseNotes: null,
        progress: null,
        deferred: false,
        lastCheckedAt: null,
        error: null,
        manualTrigger: false,
      }),
      checkForDesktopUpdates: async () => ({
        ok: true,
        state: {
          supported: true,
          channelConfigured: true,
          providerLabel: 'GitHub Releases',
          status: 'not-available',
          currentVersion: '1.0.0',
          availableVersion: null,
          releaseDate: null,
          releaseNotes: null,
          progress: null,
          deferred: false,
          lastCheckedAt: Date.now(),
          error: null,
          manualTrigger: true,
        },
      }),
      getDesktopSettings: async () => ({
        settings: {
          launchAtLogin: false,
          startMinimized: false,
          closeToTray: true,
          minimizeToTray: false,
        },
        supportsLoginItem: true,
        isPackaged: true,
        platform: 'win32',
      }),
      updateDesktopSettings: async (patch) => ({
        ok: true,
        settings: {
          launchAtLogin: Boolean(patch.launchAtLogin),
          startMinimized: Boolean(patch.startMinimized),
          closeToTray: patch.closeToTray ?? true,
          minimizeToTray: Boolean(patch.minimizeToTray),
        },
        supportsLoginItem: true,
        isPackaged: true,
      }),
    },
  };
}

function withSimulatedWindow<T>(win: PlatformWindowLike | undefined, fn: () => T): T {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  if (win === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = win;
  }
  try {
    return fn();
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }
}

function setupServerTestEnv(): void {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  process.env.LIVEKIT_URL = 'wss://test-livekit.example.com';
  process.env.LIVEKIT_API_KEY = 'APItestkey123456';
  process.env.LIVEKIT_API_SECRET = 'test_secret_key_for_unit_tests_32chars';
}

test('Platform detection cleanly separates Web browsers, Windows Electron Desktop, non-Windows Electron, and SSR', () => {
  // 1) Standard Chrome/Edge on Windows (Web browser — NO window.blackStreamDesktop)
  const webWin: PlatformWindowLike = {
    navigator: {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/134.0.0.0 Safari/537.36',
      platform: 'Win32',
    },
  };
  assert.equal(isWebBrowserEnvironment(webWin), true);
  assert.equal(isElectronDesktopEnvironment(webWin), false);
  assert.equal(isWindowsDesktopEnvironment(webWin), false);

  const webCaps = getPlatformCapabilities(webWin);
  assert.deepEqual(webCaps, {
    platform: 'web',
    isWeb: true,
    isDesktop: false,
    isWindowsDesktop: false,
    supportsSystemTray: false,
    supportsLaunchAtLogin: false,
    supportsGlobalF10MiniPanel: false,
    supportsMiniBlack: false,
    supportsDesktopAutoUpdater: false,
    supportsDesktopSourcePicker: false,
    supportsDesktopOAuth: false,
    supportsDesktopPerformanceEngine: false,
  });

  // 2) Installed Electron app on Windows
  const desktopWin = createMockWindowsElectronWindow();
  assert.equal(isWebBrowserEnvironment(desktopWin), false);
  assert.equal(isElectronDesktopEnvironment(desktopWin), true);
  assert.equal(isWindowsDesktopEnvironment(desktopWin), true);

  const desktopCaps = getPlatformCapabilities(desktopWin);
  assert.deepEqual(desktopCaps, {
    platform: 'desktop-windows',
    isWeb: false,
    isDesktop: true,
    isWindowsDesktop: true,
    supportsSystemTray: true,
    supportsLaunchAtLogin: true,
    supportsGlobalF10MiniPanel: true,
    supportsMiniBlack: true,
    supportsDesktopAutoUpdater: true,
    supportsDesktopSourcePicker: true,
    supportsDesktopOAuth: true,
    supportsDesktopPerformanceEngine: true,
  });

  // 3) Electron on Linux/macOS does not falsely claim Windows-exclusive features
  const linuxDesktop: PlatformWindowLike = {
    navigator: { platform: 'Linux x86_64' },
    blackStreamDesktop: {
      isElectronDesktop: true,
      platform: 'linux',
      isWindowsDesktop: false,
      listDesktopSources: async () => [],
      selectDesktopSource: async () => ({ ok: true }),
    },
  };
  const linuxCaps = getPlatformCapabilities(linuxDesktop);
  assert.equal(linuxCaps.platform, 'desktop-other');
  assert.equal(linuxCaps.isDesktop, true);
  assert.equal(linuxCaps.isWindowsDesktop, false);
  assert.equal(linuxCaps.supportsSystemTray, false);
  assert.equal(linuxCaps.supportsLaunchAtLogin, false);
  assert.equal(linuxCaps.supportsGlobalF10MiniPanel, false);
  assert.equal(linuxCaps.supportsDesktopAutoUpdater, false);
  assert.equal(linuxCaps.supportsDesktopPerformanceEngine, false);

  // 4) SSR / Node without window never throws and resolves safely to Web
  const ssrCaps = getPlatformCapabilities(null);
  assert.equal(ssrCaps.platform, 'web');
  assert.equal(ssrCaps.isWeb, true);
  assert.equal(ssrCaps.isDesktop, false);
});

test('WEB UI isolation: Settings, Shortcuts, Updater, and Capabilities never expose Windows/Electron-only features on Web', () => {
  const webWindow: PlatformWindowLike = {
    navigator: {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/134.0.0.0',
      platform: 'Win32',
    },
  };

  withSimulatedWindow(webWindow, () => {
    // 1) Desktop-only settings cards and update banner render completely empty on Web
    assert.equal(renderToStaticMarkup(React.createElement(DesktopWindowsSettingsCard)), '');
    assert.equal(renderToStaticMarkup(React.createElement(DesktopUpdatesSettingsCard)), '');
    assert.equal(renderToStaticMarkup(React.createElement(DesktopUpdateBanner)), '');
    assert.equal(isDesktopUpdaterBridgeAvailable(), false);

    // 2) Shortcuts list exposes ONLY the 11 kept shortcuts (no F10, no Mini Black, no removed shortcuts)
    const webShortcuts = getVisibleShortcutDefinitions(undefined, { isDesktop: false });
    assert.equal(webShortcuts.length, 11);
    assert.equal(
      webShortcuts.some((s) => s.id === 'broadcastStart'),
      true,
      'Shared broadcastStart shortcut must remain available on Web',
    );
    assert.equal(
      webShortcuts.some((s) => s.id === 'broadcastStopRequest'),
      true,
      'Shared broadcastStopRequest shortcut must remain available on Web',
    );
    assert.equal(
      webShortcuts.some((s) => s.id === 'playerPlayPause'),
      true,
      'Shared playerPlayPause shortcut must remain available on Web',
    );
    assert.equal(
      webShortcuts.some((s) => s.id === 'playerMuteToggle'),
      true,
      'Shared playerMuteToggle shortcut must remain available on Web',
    );
    assert.equal(
      webShortcuts.some((s) => s.id === 'playerFullscreenToggle'),
      true,
      'Shared playerFullscreenToggle shortcut must remain available on Web',
    );

    // Mini Black is strictly disabled on Web/Mobile Web
    assert.equal(getPlatformCapabilities().supportsMiniBlack, false);

    const shortcutsHtml = renderToStaticMarkup(
      React.createElement(ShortcutsSettingsPanel, {
        shortcutMap: createDefaultShortcutMap(),
        onChangeShortcutMap: () => {},
        onResetAllShortcuts: () => {},
      }),
    );
    assert.ok(!shortcutsHtml.includes('F10'), 'Web ShortcutsSettingsPanel must not show F10');
    assert.ok(!shortcutsHtml.includes('Mini Painel'), 'Web ShortcutsSettingsPanel must not mention Mini Painel');
    assert.ok(!shortcutsHtml.includes('Electron'), 'Web ShortcutsSettingsPanel must not mention Electron');
    assert.ok(!shortcutsHtml.includes('Global no Desktop'), 'Web ShortcutsSettingsPanel must not show Global no Desktop');
    assert.ok(
      shortcutsHtml.includes('Atalhos do navegador'),
      'Web ShortcutsSettingsPanel should explain browser-tab shortcut scope cleanly',
    );

    // 3) Browser capability detection stays strictly Web and omits F10
    const browserCaps = detectBrowserOverlayCapabilities();
    assert.equal(browserCaps.isElectronDesktop, false);
    assert.ok(!browserCaps.capabilitySummary.includes('F10'));
  });
});

test('DESKTOP WINDOWS UI: Startup/Tray settings, F10 global shortcut, Mini Panel HUD, and Updater bridge are active on Desktop Windows', () => {
  const desktopWindow = createMockWindowsElectronWindow();

  withSimulatedWindow(desktopWindow, () => {
    // 1) Desktop Windows settings card mounts cleanly
    const winSettingsHtml = renderToStaticMarkup(
      React.createElement(DesktopWindowsSettingsCard),
    );
    assert.ok(
      winSettingsHtml.includes('Aplicativo Windows e Bandeja do Sistema'),
      'Desktop Windows settings card must render on Windows Electron',
    );

    // 2) Updater bridge is detected on Windows Electron
    assert.equal(isDesktopUpdaterBridgeAvailable(), true);

    // 3) Desktop preserves Mini Tela (F9) & Mini Black (F10) in Player (13 total)
    assert.equal(getPlatformCapabilities().supportsMiniBlack, true);
    const desktopShortcuts = getVisibleShortcutDefinitions(undefined, { isDesktop: true });
    assert.equal(desktopShortcuts.length, 13);
    assert.equal(
      desktopShortcuts.some((s) => s.id === 'miniBlackToggle'),
      true,
      'miniBlackToggle (Mini Tela F9) MUST remain available on Desktop Windows',
    );
    assert.equal(
      desktopShortcuts.some((s) => s.id === 'floatingPanelToggle'),
      true,
      'floatingPanelToggle (Mini Black F10) MUST be available on Desktop Windows',
    );
    assert.equal(
      desktopShortcuts.some((s) => s.id === 'broadcastStopRequest'),
      true,
      'broadcastStopRequest MUST appear on Desktop Windows',
    );
    const shortcutsHtml = renderToStaticMarkup(
      React.createElement(ShortcutsSettingsPanel, {
        shortcutMap: createDefaultShortcutMap({ isDesktop: true }),
        onChangeShortcutMap: () => {},
        onResetAllShortcuts: () => {},
      }),
    );
    assert.ok(shortcutsHtml.includes('Modo Desktop ativo'));
    assert.ok(shortcutsHtml.includes('Global no Desktop'));
    assert.ok(shortcutsHtml.includes('Mini Tela'), 'Desktop ShortcutsSettingsPanel MUST show Mini Tela shortcut');
    assert.ok(shortcutsHtml.includes('Mini Black'), 'Desktop ShortcutsSettingsPanel MUST show Mini Black shortcut');
    assert.ok(shortcutsHtml.includes('F9'), 'Desktop ShortcutsSettingsPanel MUST show F9');
    assert.ok(shortcutsHtml.includes('F10'), 'Desktop ShortcutsSettingsPanel MUST show F10');

    // 4) Electron Mini Black (F10) Broadcast Control HUD remains preserved on Desktop Windows
    const overlayHtml = renderToStaticMarkup(React.createElement(ElectronOverlayHud));
    assert.ok(overlayHtml.includes('BLACK STREAM · Mini Black'));
    assert.ok(overlayHtml.includes('Transmitir para amigos'));
    assert.ok(overlayHtml.includes('Transmitir por convite'));
    assert.ok(overlayHtml.includes('Iniciar transmissão'));
    assert.ok(overlayHtml.includes('Abrir app'));
    assert.ok(overlayHtml.includes('Configurações'));

    // 5) Tray menu & Start-with-Windows helpers operate properly
    assert.equal(trayControllerMod.getTrayTooltip(false), 'BLACK STREAM');
    assert.equal(trayControllerMod.getTrayTooltip(true), 'BLACK STREAM — Transmitindo ao vivo');
    const trayIdle = trayControllerMod.buildTrayMenuTemplate({ isLive: false });
    assert.ok(trayIdle.some((i) => i.id === 'start-stream'));
    assert.ok(trayIdle.some((i) => i.id === 'toggle-overlay'));
    const trayLive = trayControllerMod.buildTrayMenuTemplate({ isLive: true });
    assert.ok(trayLive.some((i) => i.id === 'stop-stream'));

    const loginCfg = desktopSettingsMod.buildWindowsLoginItemSettings(
      { launchAtLogin: true, startMinimized: true },
      { execPath: 'C:\\Program Files\\BLACK STREAM\\BLACK STREAM.exe' },
    );
    assert.equal(loginCfg.openAtLogin, true);
    assert.deepEqual(loginCfg.args, ['--startup', '--start-minimized']);
    assert.equal(
      desktopSettingsMod.shouldHideToTrayOnClose({
        isQuitting: false,
        isBroadcastLive: true,
        settings: { closeToTray: false },
      }),
      true,
    );
  });
});

test('Shared features work on BOTH Web and Desktop Windows with full bidirectional interoperability (Private code + Friends)', async () => {
  setupServerTestEnv();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-web-desktop-interop-'));

  const userAId = 'aaaa1111-1111-4111-8111-111111111111';
  const userBId = 'bbbb2222-2222-4222-8222-222222222222';
  const userCId = 'cccc3333-3333-4333-8333-333333333333';
  const tokA = 'supa-interop-test-jwt-user-a-0001';
  const tokB = 'supa-interop-test-jwt-user-b-0002';
  const tokC = 'supa-interop-test-jwt-user-c-0003';

  setSupabaseVerifierOverride(async (token) => {
    if (token === tokA) return { id: userAId, email: 'a@bs.test', name: 'AliceWeb', emailConfirmed: true };
    if (token === tokB) return { id: userBId, email: 'b@bs.test', name: 'BobDesktop', emailConfirmed: true };
    if (token === tokC) return { id: userCId, email: 'c@bs.test', name: 'CharlieOther', emailConfirmed: true };
    return null;
  });
  setStreamFriendshipVerifierOverride(
    async (a, b) => (a === userAId && b === userBId) || (a === userBId && b === userAId),
    async (uid) => {
      if (uid === userAId) return [userBId];
      if (uid === userBId) return [userAId];
      return [];
    },
  );

  const { createAppServer } = await import('../server.ts');
  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
    onCreateRoom: async () => {},
    onProbeLiveKit: async () => ({
      outcome: 'ok',
      httpStatus: 200,
      detail: 'LiveKit ok',
      checkedAt: Date.now(),
    }),
  });

  try {
    const addr = server.httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // A) Web host starts Private-by-code stream -> Desktop Windows viewer joins by code
    const webPrivateStart = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: {
        Origin: 'https://black-stream.onrender.com',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Live Privada Web', quality: '1080p', streamerName: 'HostWeb' }),
    });
    assert.equal(webPrivateStart.status, 201);
    const webPrivateData = (await webPrivateStart.json()) as StartStreamResponse;
    assert.ok(webPrivateData.stream?.roomName && webPrivateData.inviteCode && webPrivateData.guestSessionToken);

    const webPrivateConfirm = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(webPrivateData.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          Origin: 'https://black-stream.onrender.com',
          'Content-Type': 'application/json',
          'X-Host-Secret': webPrivateData.hostSecret,
          [GUEST_STREAM_HEADER_NAME]: webPrivateData.guestSessionToken,
        },
        body: JSON.stringify({ videoPublished: true }),
      },
    );
    assert.equal(webPrivateConfirm.status, 200);

    const desktopJoinsWeb = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: {
        Origin: 'blackstream://app',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ inviteCode: webPrivateData.inviteCode, viewerName: 'ViewerDesktop' }),
    });
    assert.equal(desktopJoinsWeb.status, 200, 'Desktop viewer must join Web private live by code');
    const desktopJoinBody = (await desktopJoinsWeb.json()) as JoinStreamResponse;
    assert.equal(desktopJoinBody.stream?.roomName, webPrivateData.stream.roomName);

    // B) Web authenticated user starts Friends stream -> Desktop friend sees & joins; non-friend blocked
    const webFriendsStart = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        Origin: 'https://black-stream.onrender.com',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokA}`,
      },
      body: JSON.stringify({ title: 'Live Amigos Web', quality: '1080p', mode: 'friends' }),
    });
    assert.equal(webFriendsStart.status, 201);
    const webFriendsData = (await webFriendsStart.json()) as StartStreamResponse;
    const webFriendsRoom = webFriendsData.stream.roomName;

    const webFriendsConfirm = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(webFriendsRoom)}/confirm`,
      {
        method: 'POST',
        headers: {
          Origin: 'https://black-stream.onrender.com',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokA}`,
          'X-Host-Secret': webFriendsData.hostSecret,
        },
        body: JSON.stringify({ videoPublished: true }),
      },
    );
    assert.equal(webFriendsConfirm.status, 200);

    const desktopFriendDir = await fetch(`${baseUrl}/api/streams`, {
      headers: { Origin: 'blackstream://app', Authorization: `Bearer ${tokB}` },
    });
    const desktopFriendList = (await desktopFriendDir.json()) as { streams: PublicStream[] };
    assert.equal(
      desktopFriendList.streams.some((s) => s.roomName === webFriendsRoom),
      true,
      'Desktop friend must see Web friends-only live',
    );

    const desktopFriendJoin = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(webFriendsRoom)}/join`,
      {
        method: 'POST',
        headers: {
          Origin: 'blackstream://app',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokB}`,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(desktopFriendJoin.status, 200, 'Desktop friend must join Web friends-only live for playback');

    const strangerJoin = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(webFriendsRoom)}/join`,
      {
        method: 'POST',
        headers: {
          Origin: 'https://black-stream.onrender.com',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokC}`,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(strangerJoin.status, 403, 'Non-friend must be blocked from joining friends-only live');

    // C) Desktop Windows authenticated user starts Friends stream -> Web friend sees & joins
    const desktopFriendsStart = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        Origin: 'blackstream://app',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokB}`,
      },
      body: JSON.stringify({ title: 'Live Amigos Desktop', quality: '1080p', mode: 'friends' }),
    });
    assert.equal(desktopFriendsStart.status, 201);
    const desktopFriendsData = (await desktopFriendsStart.json()) as StartStreamResponse;
    const desktopFriendsRoom = desktopFriendsData.stream.roomName;

    const desktopFriendsConfirm = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(desktopFriendsRoom)}/confirm`,
      {
        method: 'POST',
        headers: {
          Origin: 'blackstream://app',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokB}`,
          'X-Host-Secret': desktopFriendsData.hostSecret,
        },
        body: JSON.stringify({ videoPublished: true }),
      },
    );
    assert.equal(desktopFriendsConfirm.status, 200);

    const webFriendJoin = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(desktopFriendsRoom)}/join`,
      {
        method: 'POST',
        headers: {
          Origin: 'https://black-stream.onrender.com',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokA}`,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(webFriendJoin.status, 200, 'Web friend must join Desktop friends-only live for playback');
  } finally {
    setSupabaseVerifierOverride(null);
    setStreamFriendshipVerifierOverride(null, null);
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Structural guards ensure Web cannot trigger Electron HUD routes, F10 mini panel, Desktop cards, or alter updater/version', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as { version: string };
  assert.equal(pkg.version, '1.0.7', 'package.json dev version must be 1.0.7');

  const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.ok(appSrc.includes('if (!isElectronDesktopEnvironment()) return null;'));
  assert.ok(appSrc.includes('getPlatformCapabilities().supportsDesktopAutoUpdater'));
  assert.ok(appSrc.includes('if (def.desktopOnly && !desktopCaps.supportsGlobalF10MiniPanel)'));

  const settingsSrc = fs.readFileSync(path.resolve('src/views/SettingsView.tsx'), 'utf8');
  assert.ok(settingsSrc.includes('getPlatformCapabilities().supportsSystemTray'));
  assert.ok(settingsSrc.includes('getPlatformCapabilities().supportsDesktopAutoUpdater'));

  const personalizationSrc = fs.readFileSync(path.resolve('src/views/PersonalizationView.tsx'), 'utf8');
  assert.ok(personalizationSrc.includes('showDesktopMiniPanelOptions'));
  assert.ok(personalizationSrc.includes('showDesktopMiniBlackOptions'));
  assert.ok(personalizationSrc.includes("t.id === 'floatingPanel'"));
  assert.ok(personalizationSrc.includes("t.id === 'miniPlayer'"));

  const watchSrc = fs.readFileSync(path.resolve('src/views/WatchView.tsx'), 'utf8');
  assert.ok(watchSrc.includes('getPlatformCapabilities().supportsMiniBlack'));

  const broadcastSrc = fs.readFileSync(path.resolve('src/views/BroadcastView.tsx'), 'utf8');
  assert.ok(broadcastSrc.includes('getPlatformCapabilities().supportsGlobalF10MiniPanel'));

  const preloadSrc = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
  assert.ok(preloadSrc.includes('isElectronDesktop: true'));
  assert.ok(preloadSrc.includes('platform: process.platform'));
  assert.ok(preloadSrc.includes('isWindowsDesktop: process.platform === \'win32\''));

  // Auto-updater remains completely intact
  const updaterSrc = fs.readFileSync(path.resolve('electron/updater.cjs'), 'utf8');
  assert.ok(updaterSrc.includes('createDesktopUpdaterController'));
});
