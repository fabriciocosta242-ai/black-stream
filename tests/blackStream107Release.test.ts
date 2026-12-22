import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  computeMiniBlackFrameProfile,
  MiniBlackFrameScheduler,
} from '../src/lib/miniBlackFrameScheduler';
import { DesktopPerformancePanel } from '../src/components/DesktopPerformancePanel';
import { DesktopLiveDiagnosticsCard } from '../src/components/DesktopLiveDiagnosticsCard';

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

class FakePipeWritable extends EventEmitter {
  destroyed = false;
  writableEnded = false;
  writable = true;
  writeCalls = 0;
  emitEpipeOnWrite = false;

  write(_chunk: string, _enc?: unknown, cb?: (err?: Error | null) => void) {
    this.writeCalls += 1;
    const callback = typeof _enc === 'function' ? (_enc as (err?: Error | null) => void) : cb;
    if (this.emitEpipeOnWrite) {
      const err = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
      queueMicrotask(() => {
        this.emit('error', err);
        callback?.(err);
      });
      return false;
    }
    callback?.(null);
    return true;
  }

  end() {
    this.writableEnded = true;
    this.writable = false;
  }
}

class FakeChildProcess extends EventEmitter {
  stdin = new FakePipeWritable();
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;
  exitCode: number | null = null;
  signalCode: string | null = null;

  kill() {
    this.killed = true;
    this.exitCode = 1;
    this.emit('exit', 1, null);
    return true;
  }
}

test('1.0.7 EPIPE Immunity: LibDataChannelHelperBackend catches async write EPIPE, flushes stats resolvers, and stops cleanly on unexpected exit', async () => {
  const { LibDataChannelHelperBackend } = require(
    path.join(REPO_ROOT, 'electron', 'libdatachannelBackend.cjs'),
  );

  const fakeChild = new FakeChildProcess();
  const backend = new LibDataChannelHelperBackend({
    startTimeoutMs: 2000,
    stopTimeoutMs: 500,
    spawnImpl: () => {
      queueMicrotask(() => {
        fakeChild.stdout.emit('data', Buffer.from('{"event":"ready","version":"1.0.8"}\n'));
        queueMicrotask(() => {
          fakeChild.stdout.emit(
            'data',
            Buffer.from(
              JSON.stringify({
                event: 'started',
                ok: true,
                tlsBackend: 'openssl',
                opusCompiled: true,
                audioActive: true,
                audioMode: 'native-opus-wasapi',
              }) + '\n',
            ),
          );
        });
      });
      return fakeChild;
    },
  });
  backend.getProbe = () => ({
    available: true,
    binaryPath: '/fake/black_engine_webrtc.exe',
    meta: { tlsBackend: 'openssl', opusEnabled: true },
  });

  const started = await backend.start({
    captureApi: 'dxgi',
    width: 1920,
    height: 1080,
    fps: 60,
    requestedBitrateMbps: 12,
  });
  assert.equal(started.ok, true);
  assert.equal(backend.isRunning(), true);

  // Trigger an async EPIPE on stdin write — MUST NOT throw uncaught exception!
  fakeChild.stdin.emitEpipeOnWrite = true;
  const statsPromise = backend.requestStats(1500);
  backend.updateBitrateMbps(16);

  await new Promise((r) => setTimeout(r, 25));

  const diagAfterEpipe = backend.getDiagnostics();
  assert.ok(diagAfterEpipe.pipeErrorCount >= 1, 'pipeErrorCount must record caught EPIPE');
  assert.equal(backend.isRunning(), false, 'Broken stdin pipe must transition backend out of running state');

  // Unexpected helper exit MUST flush pendingStatsResolvers immediately (no 1500ms hang)
  fakeChild.exitCode = 3221225477;
  fakeChild.emit('exit', fakeChild.exitCode, null);
  const statsResolved = await Promise.race([
    statsPromise.then(() => 'flushed'),
    new Promise((r) => setTimeout(() => r('timed-out'), 300)),
  ]);
  assert.equal(statsResolved, 'flushed', 'pendingStatsResolvers must resolve immediately on child exit');

  // Stopping after unexpected exit MUST NOT attempt another stdin.write or hang
  const writesBeforeStop = fakeChild.stdin.writeCalls;
  await backend.stop();
  assert.equal(fakeChild.stdin.writeCalls, writesBeforeStop, 'stop() must not write to exited child stdin');

  // Verify main.cjs has main-process EPIPE resilience & safe IPC error wrappers
  const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'main.cjs'), 'utf8');
  assert.ok(mainSrc.includes('isBenignPipeError'));
  assert.ok(mainSrc.includes("msg.includes('WRITE EPIPE')"));
});

test('1.0.7 Official BLACK ENGINE Native: enabled by default, migrates legacy 1.0.6 config, and packages binary in electron-builder.yml', async () => {
  const {
    NativeEngineDesktopController,
    loadExperimentalConfig,
    OFFICIAL_ENGINE_SCHEMA_VERSION,
  } = require(path.join(REPO_ROOT, 'electron', 'nativeEngineDesktopController.cjs'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-107-ctrl-'));
  try {
    // 1. Fresh install defaults to Official BLACK ENGINE Native ON
    const ctrl = new NativeEngineDesktopController({
      rootDir: REPO_ROOT,
      userDataDir: tmpDir,
    });
    const status = ctrl.getStatus();
    assert.equal(status.officialEngine, 'black-engine-native');
    assert.equal(status.defaultEnabled, true);
    assert.equal(status.enabled, true);
    assert.equal(status.running, false);
    assert.equal(status.confirmedActive, false, 'Must NEVER report native engine active when not actually running');
    assert.equal(status.confirmedReady, Boolean(status.probe.available), 'confirmedReady must reflect real probe.available');
    assert.equal(status.fallbackEngine, 'chromium-webrtc');

    // 2. Legacy 1.0.6 config ({ enabled: false } without schemaVersion: 2) migrates automatically to enabled: true
    const cfgPath = path.join(tmpDir, 'desktop-native-engine-experimental.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ enabled: false, preferredCaptureApi: 'dxgi' }), 'utf8');
    const migrated = loadExperimentalConfig(cfgPath);
    assert.equal(migrated.enabled, true);
    assert.equal(migrated.schemaVersion, OFFICIAL_ENGINE_SCHEMA_VERSION);

    // 3. Explicit v2 fallback opt-out is honored
    await ctrl.setEnabled(false);
    const reloadedOptOut = loadExperimentalConfig(cfgPath);
    assert.equal(reloadedOptOut.enabled, false);
    assert.equal(reloadedOptOut.schemaVersion, OFFICIAL_ENGINE_SCHEMA_VERSION);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 4. electron-builder.yml bundles and unpacks native/black-engine-webrtc/bin/**/*
  const builderYml = fs.readFileSync(path.join(REPO_ROOT, 'electron-builder.yml'), 'utf8');
  assert.ok(builderYml.includes('native/black-engine-webrtc/bin/**/*'));
  assert.ok(builderYml.includes('from: native/black-engine-webrtc'));

  // 5. native/black-engine-webrtc/index.cjs supports app.asar.unpacked resolution and version 1.0.7
  const nativeIndexMod = require(path.join(REPO_ROOT, 'native', 'black-engine-webrtc', 'index.cjs'));
  assert.equal(typeof nativeIndexMod.resolveAsarUnpackedPath, 'function');
  assert.equal(nativeIndexMod.BLACK_ENGINE_WEBRTC_META.version, '1.0.8');
});

test('1.0.7 Mini Tela (F9) Deep Fix: fluid 60 FPS without artificial 30 FPS cap, ACK immediate-pump, and Windows return-focus safety (Mini Black F10 untouched)', async () => {
  const compact = computeMiniBlackFrameProfile('compact');
  const expanded = computeMiniBlackFrameProfile('expanded');
  const fullscreen = computeMiniBlackFrameProfile('fullscreen');

  // No artificial 30 FPS cap: all standalone modes target full 60 FPS governed by strict 1-in-flight ACK
  assert.equal(compact.targetFps, 60);
  assert.equal(compact.baseIntervalMs, 16);
  assert.equal(expanded.targetFps, 60);
  assert.equal(fullscreen.targetFps, 60);

  // Verify scheduler sustains 60 FPS cadence cleanly under 1-in-flight ACK without stalling
  let now = 1000;
  let sentCount = 0;
  const scheduler = new MiniBlackFrameScheduler<string>({
    baseIntervalMs: 16,
    maxIntervalMs: 55,
    requireAck: true,
    ackTimeoutMs: 600,
    now: () => now,
  });

  for (let i = 1; i <= 10; i += 1) {
    const ok = await scheduler.tick({
      video: { readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: i * 0.016 },
      presentedFrames: i,
      liveStream: true,
      encodeFrame: async () => {
        now += 3;
        return `frame-${i}`;
      },
      onFrame: () => {
        sentCount += 1;
      },
    });
    assert.equal(ok, true);
    scheduler.ackFrame(i);
    now += 14;
  }
  assert.equal(sentCount, 10);

  // Verify lost-ACK watchdog auto-releases inside isAwaitingAck() so Mini Tela NEVER freezes if an ACK is dropped
  const stalledOk = await scheduler.tick({
    video: { readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: 0.2 },
    presentedFrames: 11,
    liveStream: true,
    encodeFrame: async () => {
      now += 3;
      return 'frame-11';
    },
    onFrame: () => {
      sentCount += 1;
    },
  });
  assert.equal(stalledOk, true);
  assert.equal(scheduler.isAwaitingAck(now), true);
  now += 610; // past ackTimeoutMs (600ms) without receiving ACK
  assert.equal(scheduler.isAwaitingAck(now), false, 'isAwaitingAck must auto-release after ackTimeoutMs to prevent deadlocks');
  assert.ok((scheduler.getStats().ackTimeouts ?? 0) >= 1);

  // Verify WatchView pumps immediately on ACK and includes frozen-frame watchdog recovery
  const watchSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'views', 'WatchView.tsx'), 'utf8');
  assert.ok(watchSrc.includes('pendingFrameWhileAwaitingAck'));
  assert.ok(watchSrc.includes('scheduler.ackFrame(seq)'));
  assert.ok(watchSrc.includes('scheduler.getLastSentAt()'));

  // Verify main.cjs releases alwaysOnTop BEFORE hiding Mini Tela, allows 60 FPS (>=12ms), and verifies focus recovery
  const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'main.cjs'), 'utf8');
  assert.ok(mainSrc.includes('miniBlackWindow.setAlwaysOnTop(false)'));
  assert.ok(mainSrc.includes('mini-tela-return-verify'));
  assert.ok(mainSrc.includes('nowMs - lastMiniBlackBinaryForwardAt < 12'));
  // Mini Black (F10) overlayWindow remains intact
  assert.ok(mainSrc.includes("title: 'BLACK STREAM Mini Black'"));
});

test('1.0.7 Simplified Settings, Monitor Hz Computer Info Card & Honest 6-Stage FPS Display', () => {
  const g = globalThis as unknown as { window?: unknown };
  const prevWin = g.window;
  const fakeTelemetry = {
    gpu: {
      renderer: 'NVIDIA GeForce RTX 4070',
      vendor: 'NVIDIA',
      hardwareEncoderFamily: 'NVIDIA NVENC',
      supportsAv1HardwareHint: true,
      adapters: [],
      selection: null,
    },
    displays: {
      count: 1,
      maxWidth: 2560,
      maxHeight: 1440,
      maxRefreshRateHz: 165,
      list: [{ id: 1, width: 2560, height: 1440, refreshRateHz: 165, primary: true }],
    },
    captureEngine: {
      configured: 'wgc' as const,
      activeAtLaunch: 'wgc' as const,
      activeBackendLabel: 'Windows Graphics Capture (WGC + D3D11)',
      requiresRestart: false,
    },
    cpu: { appCpuPercent: 4, gpuProcessCpuPercent: 3, memoryWorkingSetMb: 180 },
    resourceState: { label: 'Ativo' },
  };

  try {
    g.window = {
      navigator: { userAgent: 'Electron/45.6.1', platform: 'Win32' },
      blackStreamDesktop: {
        isElectronDesktop: true,
        platform: 'win32',
        isWindowsDesktop: true,
        isDesktopPerformanceEngineSupported: true,
      },
    };

    // Compact mode (BroadcastView): ONLY Computer Info Card (Monitor Hz + GPU + Official Engine) — ZERO duplicate Resolution/FPS/Bitrate!
    const compactHtml = renderToStaticMarkup(
      React.createElement(DesktopPerformancePanel, {
        hwCapabilities: null,
        hwMode: 'auto',
        sysTelemetry: fakeTelemetry as never,
        compact: true,
      }),
    );
    assert.match(compactHtml, /2560×1440 · 165 Hz/);
    assert.match(compactHtml, /NVIDIA GeForce RTX 4070/);
    // Before IPC probe confirmation, UI must NOT falsely claim BLACK ENGINE NATIVE is already active
    assert.match(compactHtml, /Verificando BLACK ENGINE NATIVE/);
    assert.equal(compactHtml.includes('BLACK ENGINE NATIVE (Ativo)'), false);
    assert.equal(compactHtml.includes('Resolução Principal'), false, 'Compact mode MUST NOT duplicate Resolution selector');
    assert.equal(compactHtml.includes('FPS Principal'), false, 'Compact mode MUST NOT duplicate FPS selector');
    assert.equal(compactHtml.includes('Ativar Experimental'), false, 'Experimental manual toggle must be removed');

    // CPU fallback mode is disclosed honestly
    const cpuFallbackHtml = renderToStaticMarkup(
      React.createElement(DesktopPerformancePanel, {
        hwCapabilities: null,
        hwMode: 'disabled',
        sysTelemetry: fakeTelemetry as never,
        compact: true,
      }),
    );
    assert.match(cpuFallbackHtml, /Chromium\/WebRTC \(Fallback CPU\)/);

    // Full mode (SettingsView): ONE Resolution, ONE FPS, ONE Bitrate, ONE GPU selector — zero competing manual engine panels
    const fullHtml = renderToStaticMarkup(
      React.createElement(DesktopPerformancePanel, {
        hwCapabilities: null,
        hwMode: 'auto',
        sysTelemetry: fakeTelemetry as never,
        compact: false,
      }),
    );
    assert.match(fullHtml, /Monitor Detectado \(Resolução e Hz\)/);
    assert.match(fullHtml, /2560×1440 · 165 Hz/);
    assert.match(fullHtml, /Resolução Principal/);
    assert.match(fullHtml, /FPS Principal/);
    assert.equal(fullHtml.includes('Opções do Motor Convencional'), false);
    assert.equal(fullHtml.includes('Ativar Experimental'), false);

    // Honest Broadcaster FPS stages (Capture / Encode / Sent separated, never substituting target FPS)
    const diagHtml = renderToStaticMarkup(
      React.createElement(DesktopLiveDiagnosticsCard, {
        configuredQuality: '1080p',
        configuredFps: 90,
        configuredBitrateBps: 14_000_000,
        configuredCodec: 'h264',
        hardwareMode: 'auto',
        diagnostics: null,
        sysTelemetry: fakeTelemetry as never,
        connectionStateLabel: 'Conectado',
      }),
    );
    assert.match(diagHtml, /Cap —/);
    assert.match(diagHtml, /Enc/);
    assert.match(diagHtml, /Env/);
  } finally {
    if (prevWin === undefined) delete g.window;
    else g.window = prevWin;
  }
});

test('1.0.7 Preservation & Versioning: WASAPI, Video Accel, BLACK ENGINE Native, dev version 1.0.7, and published stable v1.0.6 site download link preserved', () => {
  // Protected native modules & scripts remain intact
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'native', 'windows-wasapi-loopback', 'src', 'addon.cpp')), true);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'native', 'windows-video-accel', 'src', 'addon.cpp')), true);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'native', 'black-engine-webrtc', 'src', 'webrtc_helper_main.cpp')), true);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'electron', 'windowsAudioMixer.cjs')), true);

  // Dev version in package.json is 1.0.7 while public site download link remains pinned to latest published stable v1.0.6
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.0.8');
  const sidebarSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'components', 'Sidebar.tsx'), 'utf8');
  assert.ok(
    sidebarSrc.includes('https://github.com/fabriciocosta242-ai/black-stream/releases/download/v1.0.6/BLACK-STREAM-Setup-1.0.6-x64.exe'),
    'Public site download link must remain pinned to confirmed published stable v1.0.6 until v1.0.7 is officially released',
  );
  const tsconfig = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tsconfig.json'), 'utf8'));
  assert.ok(
    Array.isArray(tsconfig.exclude) && tsconfig.exclude.includes('BLACK_STREAM_1.0.7_CORRECAO_FINAL'),
    'tsconfig.json must exclude BLACK_STREAM_1.0.7_CORRECAO_FINAL',
  );
});

test('1.0.7 Sustained 60 FPS Guard & Mini Tela Viewport Positioning: caps concurrent Desktop simulcast encoders and forbids off-screen -left-[9999px] culling', async () => {
  const { resolveDesktopSimulcastLayerCap } = await import('../src/lib/desktopVideoPipeline.ts');

  // Dedicated NVIDIA/AMD GPUs at <=1080p 60 FPS allow at most 1 extra layer (never 3 concurrent encoders)
  assert.equal(
    resolveDesktopSimulcastLayerCap({
      gpuVendor: 'NVIDIA',
      isSoftwareRenderer: false,
      hasHardwareEncode: true,
      hardwareMode: 'auto',
      fps: 60,
      quality: '1080p',
    }),
    1,
  );
  assert.equal(
    resolveDesktopSimulcastLayerCap({
      gpuVendor: 'AMD',
      isSoftwareRenderer: false,
      hasHardwareEncode: true,
      hardwareMode: 'enabled',
      fps: 60,
      quality: '1080p',
    }),
    1,
  );

  // Integrated Intel, software CPU, 1440p/4K, or 90/120 FPS use single encoder (0 extra layers) for sustained FPS
  assert.equal(
    resolveDesktopSimulcastLayerCap({
      gpuVendor: 'INTEL',
      isSoftwareRenderer: false,
      hasHardwareEncode: true,
      hardwareMode: 'auto',
      fps: 60,
      quality: '1080p',
    }),
    0,
  );
  assert.equal(
    resolveDesktopSimulcastLayerCap({
      gpuVendor: 'NVIDIA',
      isSoftwareRenderer: false,
      hasHardwareEncode: true,
      hardwareMode: 'disabled',
      fps: 60,
      quality: '1080p',
    }),
    0,
  );
  assert.equal(
    resolveDesktopSimulcastLayerCap({
      gpuVendor: 'NVIDIA',
      isSoftwareRenderer: false,
      hasHardwareEncode: true,
      hardwareMode: 'auto',
      fps: 60,
      quality: '1440p',
    }),
    0,
  );
  assert.equal(
    resolveDesktopSimulcastLayerCap({
      gpuVendor: 'AMD',
      isSoftwareRenderer: false,
      hasHardwareEncode: true,
      hardwareMode: 'auto',
      fps: 90,
      quality: '1080p',
    }),
    0,
  );

  // BroadcastView wires resolveDesktopSimulcastLayerCap into resolveEffectiveMaxExtraSimulcastLayers
  const broadcastSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'views', 'BroadcastView.tsx'), 'utf8');
  assert.ok(
    broadcastSrc.includes('resolveDesktopSimulcastLayerCap({'),
    'BroadcastView must apply resolveDesktopSimulcastLayerCap for Desktop Windows 60 FPS stability',
  );

  // App.tsx must keep mounted Watch pane inside viewport bounds (never off-screen -left-[9999px] culling)
  const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'App.tsx'), 'utf8');
  assert.equal(
    appSrc.includes('-left-[9999px]'),
    false,
    'App.tsx must never move active WatchView off-screen (-left-[9999px]) where Chromium throttles Mini Tela decode to 1 FPS',
  );
  assert.ok(
    appSrc.includes('opacity-[0.004]'),
    'App.tsx must keep background WatchView inside viewport bounds with near-zero opacity',
  );
});

