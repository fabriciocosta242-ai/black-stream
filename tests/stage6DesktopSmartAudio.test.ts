/**
 * BLACK STREAM — Etapa 6: Desktop Windows Per-App Smart Audio Tests
 *
 * Covers:
 *  1. Mode A exclusive per-process capture (HWND -> PID, process tree, shared-process warning).
 *  2. Strict exclusion of unselected apps (Discord, browser, notifications).
 *  3. Mode B multi-source mixer (combining selected apps, 48 kHz stereo normalization, soft-clipping, zero duplication).
 *  4. Real-time individual volume control per app.
 *  5. Real-time individual mute control per app.
 *  6. Lifecycle handling (process exit, respawn auto-reattach, protected process, unsupported OS, zero silent fallback).
 *  7. Zero microphone capture guarantee across native C++ addon and Electron/renderer pipeline.
 *  8. LiveKit ScreenShareAudio integration & zero duplicate broadcast/connection.
 *  9. Strict Web & Mobile Web separation.
 * 10. Electron UtilityProcess worker & native WASAPI C++ addon structure + packaging safety.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const mixer = require('../electron/windowsAudioMixer.cjs');
const { createWindowsAudioService } = require('../electron/windowsAudioService.cjs');
const { loadNativeAddon } = require('../native/windows-wasapi-loopback/index.cjs');

import {
  buildDesktopSmartAudioNotice,
  isWindowsSmartAudioEnvironment,
  mergeDetectedAppsWithMixerSelection,
} from '../src/lib/desktopSmartAudio';

interface MockCaptureEntry {
  captureId: number;
  pid: number;
  includeProcessTree: boolean;
  onPcm: (pcm: Float32Array, sampleRate: number, channels: number) => void;
  onEvent: (evt: { type: string; message?: string }) => void;
}

function createMockNativeAdapter(options?: {
  supported?: boolean;
  windowsBuild?: number;
  sessions?: Array<{
    pid: number;
    processName: string;
    displayName: string;
    peakLevel?: number;
    state?: string;
    isSystemSounds?: boolean;
  }>;
  windowMap?: Record<number, { pid: number; processName: string; displayName: string }>;
  denyPids?: Set<number>;
}) {
  let nextCaptureId = 1;
  let sessions = options?.sessions ? [...options.sessions] : [];
  const windowMap = options?.windowMap ?? {};
  const denyPids = options?.denyPids ?? new Set<number>();
  const active = new Map<number, MockCaptureEntry>();
  const startedPids: number[] = [];
  const stoppedCaptureIds: number[] = [];

  const adapter = {
    getCapabilities: () => ({
      supported: options?.supported ?? true,
      platform: 'win32',
      nativeModuleLoaded: true,
      processLoopbackSupported: options?.supported ?? true,
      windowsBuild: options?.windowsBuild ?? 22631,
      reason:
        options?.supported === false
          ? 'Windows anterior ao build 19041 (WASAPI Process Loopback indisponível).'
          : null,
    }),
    listAudioSessions: () => sessions.map((s) => ({ ...s })),
    resolveWindowProcess: (hwnd: number) => {
      const hit = windowMap[hwnd];
      if (!hit) return { ok: false, error: 'hwnd-not-found' };
      return { ok: true, ...hit };
    },
    startProcessCapture: (opts: {
      pid: number;
      includeProcessTree: boolean;
      onPcm: (pcm: Float32Array, sampleRate: number, channels: number) => void;
      onEvent: (evt: { type: string; message?: string }) => void;
    }) => {
      if (denyPids.has(opts.pid)) {
        return {
          ok: false,
          error: 'E_ACCESSDENIED (0x80070005) protected process',
        };
      }
      const captureId = nextCaptureId++;
      startedPids.push(opts.pid);
      active.set(captureId, {
        captureId,
        pid: opts.pid,
        includeProcessTree: Boolean(opts.includeProcessTree),
        onPcm: opts.onPcm,
        onEvent: opts.onEvent,
      });
      return {
        ok: true,
        captureId,
        sampleRate: 48000,
        channels: 2,
      };
    },
    stopProcessCapture: (captureId: number) => {
      stoppedCaptureIds.push(captureId);
      return active.delete(captureId);
    },
    stopAllCaptures: () => {
      active.clear();
      return true;
    },
  };

  return {
    adapter,
    active,
    startedPids,
    stoppedCaptureIds,
    setSessions(next: typeof sessions) {
      sessions = [...next];
    },
    pushPcmForPid(
      pid: number,
      value: number,
      frames = 960,
      sampleRate = 48000,
      channels = 2,
    ) {
      for (const cap of active.values()) {
        if (cap.pid !== pid) continue;
        const buf = new Float32Array(frames * channels);
        buf.fill(value);
        cap.onPcm(buf, sampleRate, channels);
      }
    },
    emitEventForPid(pid: number, evt: { type: string; message?: string }) {
      for (const cap of active.values()) {
        if (cap.pid === pid) {
          cap.onEvent(evt);
        }
      }
    },
  };
}

test('1. Mode A (app-exclusive): resolves HWND to PID, captures ONLY selected app process tree, and excludes Discord/other apps', () => {
  const mock = createMockNativeAdapter({
    windowMap: {
      131072: { pid: 4001, processName: 'Zelda.exe', displayName: 'The Legend of Zelda' },
    },
    sessions: [
      { pid: 4001, processName: 'Zelda.exe', displayName: 'The Legend of Zelda', peakLevel: 0.7, state: 'active' },
      { pid: 5002, processName: 'Discord.exe', displayName: 'Discord', peakLevel: 0.8, state: 'active' },
      { pid: 6003, processName: 'chrome.exe', displayName: 'Google Chrome', peakLevel: 0.5, state: 'active' },
    ],
  });

  const packets: Array<{ pcm: Float32Array; activeSourceCount: number }> = [];
  const engine = mixer.createWindowsAudioMixerEngine({
    selfPid: 9999,
    nativeAdapter: mock.adapter,
    onMixedPcm: (pkt: { pcm: Float32Array; activeSourceCount: number }) => packets.push(pkt),
  });

  const startRes = engine.startSession({
    mode: 'app-exclusive',
    sourceId: 'window:131072:0',
    sourceName: 'The Legend of Zelda',
    disableTimer: true,
  });

  assert.equal(startRes.ok, true);
  assert.equal(startRes.state.mode, 'app-exclusive');
  assert.equal(startRes.state.status, 'active');
  assert.equal(startRes.state.targetApp.pid, 4001);
  assert.equal(startRes.state.allowSystemLoopbackFallback, false);
  assert.equal(startRes.state.capturesMicrophone, false);

  // Only PID 4001 (Zelda) should have been started with includeProcessTree=true
  assert.deepEqual(mock.startedPids, [4001]);
  const capEntry = Array.from(mock.active.values())[0];
  assert.equal(capEntry.includeProcessTree, true);

  // Push audio from Zelda ONLY (Discord is never captured at all)
  mock.pushPcmForPid(4001, 0.35, 960, 48000, 2);
  mock.pushPcmForPid(5002, 0.9, 960, 48000, 2); // No active capture for Discord -> ignored

  const tick = engine.flushMixTick();
  assert.ok(tick);
  assert.equal(packets.length, 1);
  assert.equal(tick.activeSourceCount, 1);
  assert.equal(tick.sampleRate, 48000);
  assert.equal(tick.channels, 2);
  assert.ok(Math.abs(tick.pcm[0] - 0.35) < 0.001);

  engine.stopSession();
  assert.equal(mock.active.size, 0);
});

test('2. Mode A shared-process disclosure: flags Chrome/Edge/Firefox/Electron transparently', () => {
  const mock = createMockNativeAdapter({
    windowMap: {
      262144: { pid: 7001, processName: 'chrome.exe', displayName: 'Google Chrome' },
    },
  });

  const engine = mixer.createWindowsAudioMixerEngine({
    selfPid: 9999,
    nativeAdapter: mock.adapter,
  });

  const res = engine.startSession({
    mode: 'app-exclusive',
    sourceId: 'window:262144:0',
    sourceName: 'YouTube - Google Chrome',
    disableTimer: true,
  });

  assert.equal(res.ok, true);
  assert.equal(res.state.targetApp.isSharedProcess, true);
  assert.ok(
    res.state.sharedProcessWarning &&
      res.state.sharedProcessWarning.includes('processo compartilhado'),
  );
  engine.stopSession();
});

test('3. Mode B (screen-mixer): combines Zelda + Spotify while strictly excluding Discord + Chrome, normalizes 44.1kHz mono -> 48kHz stereo, and prevents hard clipping', () => {
  const mock = createMockNativeAdapter({
    sessions: [
      { pid: 4001, processName: 'Zelda.exe', displayName: 'Zelda', peakLevel: 0.7, state: 'active' },
      { pid: 4002, processName: 'Spotify.exe', displayName: 'Spotify', peakLevel: 0.6, state: 'active' },
      { pid: 5002, processName: 'Discord.exe', displayName: 'Discord', peakLevel: 0.9, state: 'active' },
      { pid: 6003, processName: 'chrome.exe', displayName: 'Chrome', peakLevel: 0.4, state: 'active' },
      // Duplicate session for Spotify (different child PID) & self PID & system sounds
      { pid: 4099, processName: 'Spotify.exe', displayName: 'Spotify', peakLevel: 0.2, state: 'active' },
      { pid: 9999, processName: 'BLACK STREAM.exe', displayName: 'BLACK STREAM', peakLevel: 0.5, state: 'active' },
      { pid: 0, processName: 'System', displayName: 'System Sounds', isSystemSounds: true },
    ],
  });

  const engine = mixer.createWindowsAudioMixerEngine({
    selfPid: 9999,
    nativeAdapter: mock.adapter,
  });

  const apps = engine.listAudioApps();
  // Deduplicated: Zelda, Spotify (1 entry with 2 pids), Discord, Chrome — self PID & system sounds excluded!
  assert.equal(apps.length, 4);
  const spotifyApp = apps.find((a: { appKey: string }) => a.appKey === 'spotify.exe');
  assert.ok(spotifyApp);
  assert.deepEqual(spotifyApp.pids.sort(), [4002, 4099]);
  assert.equal(
    apps.some((a: { pid: number }) => a.pid === 9999 || a.pid === 0),
    false,
  );

  // Select ONLY Zelda + Spotify; leave Discord + Chrome excluded
  const startRes = engine.startSession({
    mode: 'screen-mixer',
    disableTimer: true,
    selectedApps: [
      { appKey: 'zelda.exe', processName: 'zelda.exe', displayName: 'Zelda', enabled: true, muted: false, volume: 1 },
      { appKey: 'spotify.exe', processName: 'spotify.exe', displayName: 'Spotify', enabled: true, muted: false, volume: 1 },
      { appKey: 'discord.exe', processName: 'discord.exe', displayName: 'Discord', enabled: false, muted: false, volume: 1 },
    ],
  });

  assert.equal(startRes.ok, true);
  // Zero duplication: only 1 primary PID captured per selected app (4001 & 4002), Discord NEVER started
  assert.deepEqual(mock.startedPids.sort((a, b) => a - b), [4001, 4002]);

  // Feed 44.1 kHz mono from Zelda (0.25) + 48 kHz stereo from Spotify (0.30)
  mock.pushPcmForPid(4001, 0.25, 882, 44100, 1);
  mock.pushPcmForPid(4002, 0.30, 960, 48000, 2);

  const mixedNormal = engine.flushMixTick();
  assert.ok(mixedNormal);
  assert.equal(mixedNormal.activeSourceCount, 2);
  // 0.25 + 0.30 = 0.55 (below soft-knee 0.85 -> linear exact sum)
  assert.ok(Math.abs(mixedNormal.pcm[10] - 0.55) < 0.01);
  assert.ok(Math.abs(mixedNormal.pcm[11] - 0.55) < 0.01);

  // Hot signal soft-clipping prevention: 0.8 + 0.8 = 1.6 -> must be soft-limited <= 0.995
  mock.pushPcmForPid(4001, 0.8, 960, 48000, 2);
  mock.pushPcmForPid(4002, 0.8, 960, 48000, 2);
  const mixedHot = engine.flushMixTick();
  assert.ok(mixedHot);
  assert.ok(mixedHot.pcm[0] > 0.85 && mixedHot.pcm[0] <= 0.995);
  assert.ok(mixedHot.peakLeft <= 0.995);

  engine.stopSession();
});

test('4 & 5. Individual volume and mute per app work live without dropping other apps', () => {
  const mock = createMockNativeAdapter({
    sessions: [
      { pid: 4001, processName: 'Zelda.exe', displayName: 'Zelda', peakLevel: 0.7, state: 'active' },
      { pid: 4002, processName: 'Spotify.exe', displayName: 'Spotify', peakLevel: 0.6, state: 'active' },
    ],
  });

  const engine = mixer.createWindowsAudioMixerEngine({
    selfPid: 9999,
    nativeAdapter: mock.adapter,
  });

  engine.startSession({
    mode: 'screen-mixer',
    disableTimer: true,
    selectedApps: [
      { appKey: 'zelda.exe', processName: 'zelda.exe', displayName: 'Zelda', enabled: true, muted: false, volume: 0.5 },
      { appKey: 'spotify.exe', processName: 'spotify.exe', displayName: 'Spotify', enabled: true, muted: false, volume: 0.25 },
    ],
  });

  // Zelda 0.4 * 0.5 = 0.20, Spotify 0.4 * 0.25 = 0.10 -> sum = 0.30
  mock.pushPcmForPid(4001, 0.4, 960, 48000, 2);
  mock.pushPcmForPid(4002, 0.4, 960, 48000, 2);
  const tickVol = engine.flushMixTick();
  assert.ok(tickVol);
  assert.ok(Math.abs(tickVol.pcm[0] - 0.30) < 0.005);

  // Mute Spotify live -> only Zelda (0.20) remains
  engine.updateMixer({
    apps: [
      { appKey: 'spotify.exe', processName: 'spotify.exe', displayName: 'Spotify', enabled: true, muted: true, volume: 0.25 },
    ],
  });
  mock.pushPcmForPid(4001, 0.4, 960, 48000, 2);
  mock.pushPcmForPid(4002, 0.4, 960, 48000, 2);
  const tickMuted = engine.flushMixTick();
  assert.ok(tickMuted);
  assert.equal(tickMuted.activeSourceCount, 1);
  assert.ok(Math.abs(tickMuted.pcm[0] - 0.20) < 0.005);

  // Exclude Spotify completely -> stops its native capture PID 4002
  engine.updateMixer({
    apps: [
      { appKey: 'spotify.exe', processName: 'spotify.exe', displayName: 'Spotify', enabled: false, muted: false, volume: 0.25 },
    ],
  });
  assert.equal(mock.active.size, 1);
  assert.deepEqual(engine.getState().activeCapturePids, [4001]);

  engine.stopSession();
});

test('6. Lifecycle & zero-silent-fallback: process exit + respawn re-attach, protected process, and unsupported OS never fall back to global loopback', () => {
  // 6A: Process exit and automatic re-attach on respawn with new PID
  const mock = createMockNativeAdapter({
    windowMap: {
      55555: { pid: 4001, processName: 'Game.exe', displayName: 'Meu Jogo' },
    },
    sessions: [
      { pid: 4001, processName: 'Game.exe', displayName: 'Meu Jogo', peakLevel: 0.5, state: 'active' },
    ],
  });

  const engine = mixer.createWindowsAudioMixerEngine({
    selfPid: 9999,
    nativeAdapter: mock.adapter,
  });

  engine.startSession({
    mode: 'app-exclusive',
    sourceId: 'window:55555:0',
    sourceName: 'Meu Jogo',
    disableTimer: true,
  });

  // Simulate game exit
  mock.emitEventForPid(4001, { type: 'process-exited' });
  assert.equal(engine.getState().status, 'process-exited');
  assert.equal(engine.getState().activeCapturePids.length, 0);

  // Simulate game reopened with new PID 8888
  mock.setSessions([
    { pid: 8888, processName: 'Game.exe', displayName: 'Meu Jogo', peakLevel: 0.6, state: 'active' },
  ]);
  engine.refreshSessionsAndReconcile();
  assert.equal(engine.getState().status, 'active');
  assert.equal(engine.getState().targetApp.pid, 8888);
  assert.deepEqual(engine.getState().activeCapturePids, [8888]);
  engine.stopSession();

  // 6B: Protected/DRM/elevated process -> explicit error, zero silent fallback
  const protectedMock = createMockNativeAdapter({
    windowMap: {
      77777: { pid: 4444, processName: 'ProtectedGame.exe', displayName: 'Protected Game' },
    },
    denyPids: new Set([4444]),
  });
  const protectedEngine = mixer.createWindowsAudioMixerEngine({
    selfPid: 9999,
    nativeAdapter: protectedMock.adapter,
  });
  const protRes = protectedEngine.startSession({
    mode: 'app-exclusive',
    sourceId: 'window:77777:0',
    sourceName: 'Protected Game',
    disableTimer: true,
  });
  assert.equal(protRes.ok, false);
  assert.equal(protRes.error, 'protected-process');
  assert.equal(protRes.state.allowSystemLoopbackFallback, false);
  assert.ok(protRes.state.notice && protRes.state.notice.includes('NÃO aplicou fallback'));

  // 6C: Unsupported Windows build -> explicit unsupported state, zero silent fallback
  const oldWinMock = createMockNativeAdapter({ supported: false, windowsBuild: 18363 });
  const oldWinEngine = mixer.createWindowsAudioMixerEngine({
    selfPid: 9999,
    nativeAdapter: oldWinMock.adapter,
  });
  const oldRes = oldWinEngine.startSession({
    mode: 'screen-mixer',
    selectedApps: [],
    disableTimer: true,
  });
  assert.equal(oldRes.ok, false);
  assert.equal(oldRes.state.status, 'unsupported');
  assert.equal(oldRes.state.allowSystemLoopbackFallback, false);
});

test('7. Zero microphone capture guarantee across C++ native module and TS/CJS audio pipeline', () => {
  const addonCpp = fs.readFileSync(
    path.resolve('native/windows-wasapi-loopback/src/addon.cpp'),
    'utf8',
  );
  const desktopSmartAudioTs = fs.readFileSync(
    path.resolve('src/lib/desktopSmartAudio.ts'),
    'utf8',
  );

  // Strip comments so explanatory doc comments mentioning "never eCapture" don't false-positive
  const stripComments = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const addonCode = stripComments(addonCpp);
  const smartAudioCode = stripComments(desktopSmartAudioTs);

  // Native WASAPI uses Process Loopback + eRender session enumeration only, NEVER eCapture (microphone)
  assert.ok(addonCode.includes('VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK'));
  assert.ok(addonCode.includes('PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE'));
  assert.ok(addonCode.includes('PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE'));
  assert.equal(addonCode.includes('AUDIOCLIENT_PROCESS_LOOPBACK_MODE_'), false);
  assert.ok(addonCode.includes('ActivateAudioInterfaceAsync'));
  assert.equal(/\beCapture\b/.test(addonCode), false);
  assert.equal(/getUserMedia\s*\(/.test(smartAudioCode), false);
});

test('8 & 9. Strict Web/Mobile Web separation and existing LiveKit ScreenShareAudio integration', () => {
  // In Node / non-Windows Web environment, Windows Smart Audio is strictly disabled
  assert.equal(isWindowsSmartAudioEnvironment(), false);

  const broadcastView = fs.readFileSync(
    path.resolve('src/views/BroadcastView.tsx'),
    'utf8',
  );
  const mixerPanel = fs.readFileSync(
    path.resolve('src/components/DesktopAudioMixerPanel.tsx'),
    'utf8',
  );
  const electronMain = fs.readFileSync(
    path.resolve('electron/main.cjs'),
    'utf8',
  );

  // DesktopAudioMixerPanel guards on isWindowsDesktop
  assert.ok(mixerPanel.includes('if (!platform.isWindowsDesktop || !state)'));
  // BroadcastView gates DesktopAudioMixerPanel on Windows Desktop only
  assert.ok(
    broadcastView.includes('getPlatformCapabilities().isWindowsDesktop && desktopSmartAudioState'),
  );
  // BroadcastView attaches Smart Audio onto existing ScreenCaptureResult.audioTrack -> startBroadcastWithCapture / applyLiveSwitchCapture (no second LiveKit connection)
  assert.ok(broadcastView.includes('attachDesktopSmartAudioToCapture'));
  assert.ok(broadcastView.includes('audioTrack: smartResult.audioTrack'));
  // Electron main prevents system-wide 'loopback' when Smart Audio mode is active
  assert.ok(electronMain.includes("audioMode === 'app-exclusive' || audioMode === 'screen-mixer'"));
  assert.ok(electronMain.includes('utilityProcess'));
  assert.ok(electronMain.includes("ipcMain.handle('blackstream:windows-audio-start'"));

  // Helper pure functions work reliably
  const notice = buildDesktopSmartAudioNotice({
    mode: 'screen-mixer',
    status: 'active',
    capabilities: {
      supported: true,
      platform: 'win32',
      nativeModuleLoaded: true,
      processLoopbackSupported: true,
      microphoneCaptureAllowed: false,
      systemLoopbackFallbackAllowed: false,
      windowsBuild: 22631,
      reason: null,
    },
    notice: null,
    errorCode: null,
    sharedProcessWarning: null,
    targetApp: null,
    selectedApps: [
      { appKey: 'zelda.exe', processName: 'zelda.exe', displayName: 'Zelda', enabled: true, muted: false, volume: 1 },
      { appKey: 'spotify.exe', processName: 'spotify.exe', displayName: 'Spotify', enabled: true, muted: false, volume: 0.7 },
    ],
    availableApps: [],
    activeCapturePids: [4001, 4002],
    sampleRate: 48000,
    channels: 2,
    allowSystemLoopbackFallback: false,
    capturesMicrophone: false,
  });
  assert.ok(notice && notice.includes('Zelda + Spotify'));

  const merged = mergeDetectedAppsWithMixerSelection(
    [
      {
        appKey: 'zelda.exe',
        pid: 4001,
        pids: [4001],
        processName: 'zelda.exe',
        displayName: 'Zelda',
        isPlaying: true,
        peakLevel: 0.8,
        state: 'active',
        isSharedProcess: false,
        sharedProcessWarning: null,
      },
    ],
    [],
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].enabled, false);
});

test('10. Non-Windows safe native loader, UtilityProcess service fallback, and electron-builder packaging integrity', async () => {
  // On Linux build environment, native loader fails cleanly without throwing
  const loaded = loadNativeAddon();
  if (process.platform !== 'win32') {
    assert.equal(loaded.addon, null);
    assert.ok(typeof loaded.error === 'string' && loaded.error.length > 0);
  } else if (loaded.addon === null) {
    assert.ok(typeof loaded.error === 'string' && loaded.error.length > 0);
  } else {
    assert.equal(typeof loaded.addon, 'object');
    assert.ok(typeof loaded.binaryPath === 'string' && loaded.binaryPath.length > 0);
    assert.equal(fs.existsSync(loaded.binaryPath), true);
  }

  // Main-process audio service returns safe unsupported response on Linux without throwing
  const service = createWindowsAudioService({ utilityProcess: null });
  const caps = await service.getCapabilities();
  assert.equal(caps.supported, false);
  assert.equal(caps.systemLoopbackFallbackAllowed, false);
  assert.equal(caps.microphoneCaptureAllowed, false);

  const startRes = await service.startSession({ mode: 'app-exclusive', sourceId: 'window:10:0' });
  assert.equal(startRes.ok, false);
  assert.equal(startRes.state.allowSystemLoopbackFallback, false);

  // Verify build scripts and electron-builder packaging whitelist
  assert.equal(fs.existsSync(path.resolve('native/windows-wasapi-loopback/binding.gyp')), true);
  assert.equal(fs.existsSync(path.resolve('native/windows-wasapi-loopback/README.md')), true);
  assert.equal(fs.existsSync(path.resolve('scripts/buildWindowsAudioAddon.mjs')), true);
  const builderYml = fs.readFileSync(path.resolve('electron-builder.yml'), 'utf8');
  assert.ok(builderYml.includes('native/windows-wasapi-loopback'));
  assert.ok(builderYml.includes('asarUnpack:'));
});

test('11. Windows 31.25ms timer jitter does not drop WASAPI audio, device-invalidated reconnects quiet target PID, and Desktop avoids AudioContext suspension', () => {
  const mock = createMockNativeAdapter({
    windowMap: {
      131072: { pid: 4001, processName: 'Zelda.exe', displayName: 'The Legend of Zelda' },
    },
    sessions: [
      { pid: 4001, processName: 'Zelda.exe', displayName: 'The Legend of Zelda', peakLevel: 0.7, state: 'active' },
    ],
  });

  let totalFramesEmitted = 0;
  const engine = mixer.createWindowsAudioMixerEngine({
    selfPid: 9999,
    nativeAdapter: mock.adapter,
    onMixedPcm: (pkt: { frames: number }) => {
      totalFramesEmitted += pkt.frames;
    },
  });

  const startRes = engine.startSession({
    mode: 'app-exclusive',
    sourceId: 'window:131072:0',
    sourceName: 'The Legend of Zelda',
    disableTimer: true,
  });
  assert.equal(startRes.ok, true);

  // Simulate 1 full second (32 ticks * 31.25 ms) under default Windows 15.625ms timer granularity.
  // Each tick receives 1500 stereo frames (31.25 ms @ 48 kHz) = 48,000 stereo frames total.
  let fakeNow = Date.now();
  for (let tick = 0; tick < 32; tick += 1) {
    mock.pushPcmForPid(4001, 0.25, 1500, 48000, 2);
    fakeNow += 32;
    engine.drainReadyMixFrames(fakeNow);
  }
  assert.equal(
    totalFramesEmitted,
    48000,
    'drainReadyMixFrames must drain 100% of 48kHz audio without starvation or drops under 31.25ms Windows timer ticks',
  );

  // Simulate Windows audio device switch (e.g., headset unplug) while game is momentarily silent
  mock.emitEventForPid(4001, { type: 'device-invalidated' });
  assert.equal(mock.active.size, 0);
  mock.setSessions([]); // momentarily silent / absent from active session list
  engine.refreshSessionsAndReconcile();
  assert.equal(
    mock.active.size,
    1,
    'device-invalidated should reconnect directly to the target PID even if momentarily quiet',
  );
  assert.equal(engine.getState().status, 'active');
  engine.stopSession();

  // Verify Desktop main.cjs disables autoplay blocking and smart audio bridge auto-resumes suspended AudioContext
  const mainSrc = fs.readFileSync(path.resolve('electron/main.cjs'), 'utf8');
  assert.ok(
    mainSrc.includes("app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')"),
    'electron/main.cjs must disable autoplay blocking so Mini Black/Mini Tela never stall AudioContext or <audio>',
  );
  const smartAudioSrc = fs.readFileSync(path.resolve('src/lib/desktopSmartAudio.ts'), 'utf8');
  assert.ok(smartAudioSrc.includes("addEventListener('statechange'"));
  assert.ok(smartAudioSrc.includes('lastResumeAttemptAt'));
});

