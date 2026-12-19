import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

import {
  computeMiniBlackFrameProfile,
  createUnthrottledMiniTelaTicker,
  MiniBlackFrameScheduler,
} from '../src/lib/miniBlackFrameScheduler';
import {
  computeDesktopEndToEndVideoMetrics,
  computeDesktopVideoSdpBitrateBounds,
} from '../src/lib/desktopVideoPipeline';
import { evaluateDesktopLiveComparison } from '../src/lib/desktopPerformanceEngine';

const require = createRequire(import.meta.url);
const REPO_ROOT = process.cwd();

const desktopResourceManager = require(
  path.join(REPO_ROOT, 'electron', 'desktopResourceManager.cjs'),
) as {
  ACTIVITY_STATES: {
    IDLE: 'idle';
    BROADCASTING: 'broadcasting';
    WATCHING: 'watching';
    MINIMIZED_TRAY: 'minimized-tray';
  };
  WINDOW_POWER_STATES: {
    ACTIVE: 'active';
    UNFOCUSED: 'unfocused';
    HIDDEN: 'hidden';
  };
  resolveDesktopResourcePolicy: (input: Record<string, unknown>) => {
    effectiveState: string;
    mainWindowBackgroundThrottling: boolean;
    miniTelaBackgroundThrottling: boolean;
    overlayBackgroundThrottling: boolean;
    powerSaveBlockerActive: boolean;
    pauseAnimations: boolean;
    pauseLocalPreview: boolean;
    telemetryIntervalMs: number;
    lazyWindowsEnabled: boolean;
  };
  createDesktopResourceController: (options?: {
    onPolicyChange?: (policy: Record<string, unknown>) => void;
  }) => {
    update: (patch: Record<string, unknown>) => Record<string, unknown>;
    getPolicy: () => Record<string, unknown>;
  };
};

const desktopSettings = require(
  path.join(REPO_ROOT, 'electron', 'desktopSettings.cjs'),
) as {
  WINDOWS_STARTUP_ARG: string;
  START_MINIMIZED_ARG: string;
  buildWindowsRunCommand: (
    execPath: string,
    settings?: { launchAtLogin?: boolean; startMinimized?: boolean },
  ) => string;
  buildWindowsLoginItemSettings: (
    settings?: { launchAtLogin?: boolean; startMinimized?: boolean },
    runtime?: { execPath?: string },
  ) => { openAtLogin: boolean; name: string; args: string[]; path?: string };
  shouldLaunchHiddenToTray: (
    argv?: string[],
    settings?: { launchAtLogin?: boolean; startMinimized?: boolean },
  ) => boolean;
  isMinimizedSecondInstanceArgv: (argv?: string[]) => boolean;
};

const perfTelemetry = require(
  path.join(REPO_ROOT, 'electron', 'performanceTelemetry.cjs'),
) as {
  parseGpuTelemetry: (
    gpuInfo: unknown,
    featureStatus: unknown,
    options?: Record<string, unknown>,
  ) => {
    selection: {
      hasHybridMultiGpu: boolean;
      crossAdapterCopyLikely: boolean;
      vramContentionRisk: string;
      gpuEngineMetrics: {
        threeDPercent: number | null;
        videoEncodePercent: number | null;
        copyPercent: number | null;
        status: string;
        reason: string;
      };
      hybridGuidance: string | null;
      chromiumGpuControlDisclosure: string | null;
    };
  };
  mergeNativeVideoHardwareTelemetry: (
    parsedGpu: unknown,
    nativeProbe: unknown,
    options?: Record<string, unknown>,
  ) => {
    selection: {
      hasHybridMultiGpu: boolean;
      crossAdapterCopyLikely: boolean;
      vramContentionRisk: string;
      gpuEngineMetrics: {
        status: string;
        threeDPercent: number | null;
      };
      hybridGuidance: string | null;
    };
  };
};

// ── TESTE A: Ociosidade e Economia de GPU no Desktop ────────────────────────

describe('v1.0.6 Teste A — Eliminação de consumo ocioso de GPU (state-based resource manager & lazy windows)', () => {
  it('habilita backgroundThrottling, desliga powerSaveBlocker, pausa animações e zera polling quando idle/unfocused ou na bandeja', () => {
    const idleUnfocused = desktopResourceManager.resolveDesktopResourcePolicy({
      activityState: 'idle',
      mainWindowPowerState: 'unfocused',
      miniTelaVisible: false,
      miniTelaPlaying: false,
      overlayVisible: false,
    });

    assert.equal(idleUnfocused.effectiveState, 'idle');
    assert.equal(idleUnfocused.mainWindowBackgroundThrottling, true);
    assert.equal(idleUnfocused.miniTelaBackgroundThrottling, true);
    assert.equal(idleUnfocused.overlayBackgroundThrottling, true);
    assert.equal(idleUnfocused.powerSaveBlockerActive, false);
    assert.equal(idleUnfocused.pauseAnimations, true);
    assert.equal(idleUnfocused.telemetryIntervalMs, 0);

    const trayHidden = desktopResourceManager.resolveDesktopResourcePolicy({
      activityState: 'idle',
      mainWindowPowerState: 'hidden',
      miniTelaVisible: false,
      miniTelaPlaying: false,
      overlayVisible: false,
    });

    assert.equal(trayHidden.effectiveState, 'minimized-tray');
    assert.equal(trayHidden.mainWindowBackgroundThrottling, true);
    assert.equal(trayHidden.powerSaveBlockerActive, false);
    assert.equal(trayHidden.pauseAnimations, true);
    assert.equal(trayHidden.telemetryIntervalMs, 0);
  });

  it('desativa backgroundThrottling e ativa powerSaveBlocker durante broadcasting/watching, pausando preview local quando jogo está em primeiro plano', () => {
    const broadcastingBehindGame = desktopResourceManager.resolveDesktopResourcePolicy({
      activityState: 'broadcasting',
      mainWindowPowerState: 'unfocused',
      miniTelaVisible: false,
      miniTelaPlaying: false,
      overlayVisible: false,
      diagnosticsExpanded: false,
    });

    assert.equal(broadcastingBehindGame.effectiveState, 'broadcasting');
    assert.equal(broadcastingBehindGame.mainWindowBackgroundThrottling, false);
    assert.equal(broadcastingBehindGame.powerSaveBlockerActive, true);
    assert.equal(broadcastingBehindGame.pauseAnimations, true);
    assert.equal(broadcastingBehindGame.pauseLocalPreview, true);
    assert.ok(broadcastingBehindGame.telemetryIntervalMs >= 5000);

    const watchingMiniTela = desktopResourceManager.resolveDesktopResourcePolicy({
      activityState: 'watching',
      mainWindowPowerState: 'hidden',
      miniTelaVisible: true,
      miniTelaPlaying: true,
      overlayVisible: false,
    });

    assert.equal(watchingMiniTela.effectiveState, 'watching');
    assert.equal(watchingMiniTela.mainWindowBackgroundThrottling, false);
    assert.equal(watchingMiniTela.miniTelaBackgroundThrottling, false);
    assert.equal(watchingMiniTela.powerSaveBlockerActive, true);
  });

  it('electron/main.cjs remove switches globais de anti-throttling no boot, usa criação sob demanda de janelas auxiliares e escopa CSS de economia somente no Desktop', () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'main.cjs'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'index.css'), 'utf8');

    assert.doesNotMatch(mainSrc, /appendSwitch\(['"]disable-background-timer-throttling['"]\)/);
    assert.doesNotMatch(mainSrc, /appendSwitch\(['"]disable-renderer-backgrounding['"]\)/);
    assert.doesNotMatch(mainSrc, /appendSwitch\(['"]disable-backgrounding-occluded-windows['"]\)/);
    assert.match(mainSrc, /createDesktopResourceController/);
    assert.match(mainSrc, /setBackgroundThrottling/);
    assert.match(mainSrc, /paintWhenInitiallyHidden:\s*false/);

    // Verify overlayWindow & miniBlackWindow are NOT eagerly instantiated inside app.whenReady()
    const whenReadyIdx = mainSrc.indexOf('app.whenReady().then');
    assert.ok(whenReadyIdx > 0);
    const whenReadyBlock = mainSrc.slice(whenReadyIdx);
    assert.doesNotMatch(whenReadyBlock, /^\s*ensureOverlayWindow\(\);/m);
    assert.doesNotMatch(whenReadyBlock, /^\s*ensureMiniBlackWindow\(\);/m);

    // Verify CSS power-saving rules are strictly scoped to Desktop (never Web)
    assert.match(cssSrc, /html\[data-bs-platform="desktop"\]\[data-bs-desktop-power="idle-unfocused"\]/);
    assert.match(cssSrc, /html\[data-bs-platform="desktop"\]\[data-bs-desktop-power="hidden"\]/);
  });
});

// ── TESTE B: Multi-GPU, Pipeline 60 FPS e Diagnóstico Honesto ───────────────

describe('v1.0.6 Teste B — Multi-GPU, contenção de VRAM/bitrate 1080p60 e diagnóstico honesto', () => {
  it('detecta cópia entre adaptadores (Display ≠ Electron), risco de VRAM e reporta motores 3D/Encode/Copy como Indisponível sem PDH', () => {
    const parsed = perfTelemetry.parseGpuTelemetry(
      {
        gpuDevice: [
          { vendorId: 0x10de, deviceId: 0x25a2, active: false, description: 'NVIDIA GeForce RTX 3050 6GB' },
          { vendorId: 0x8086, deviceId: 0x46a6, active: true, description: 'Intel(R) UHD Graphics' },
        ],
        auxAttributes: { glRenderer: 'ANGLE (Intel, Intel(R) UHD Graphics Direct3D11)' },
      },
      { video_encode: 'enabled', video_decode: 'enabled' },
      { gpuPreference: 'integrated', activePreferenceAtLaunch: 'integrated' },
    );

    const merged = perfTelemetry.mergeNativeVideoHardwareTelemetry(
      parsed,
      {
        nativeModuleLoaded: true,
        dxgiReady: true,
        d3d11Ready: true,
        mediaFoundationReady: true,
        adapters: [
          {
            adapterIndex: 0,
            name: 'NVIDIA GeForce RTX 3050 6GB',
            vendor: 'nvidia',
            vendorId: 0x10de,
            deviceId: 0x25a2,
            isSoftware: false,
            vramMb: 6144,
            vramUsageMb: 5500,
            vramBudgetMb: 6000,
            vramUsagePercent: 92,
            d3d11Ready: true,
            d3d11FeatureLevel: '11.1',
            attachedDisplayCount: 1,
          },
          {
            adapterIndex: 1,
            name: 'Intel(R) UHD Graphics',
            vendor: 'intel',
            vendorId: 0x8086,
            deviceId: 0x46a6,
            isSoftware: false,
            vramMb: 128,
            vramUsageMb: 60,
            vramBudgetMb: 4096,
            vramUsagePercent: 2,
            d3d11Ready: true,
            d3d11FeatureLevel: '11.1',
            attachedDisplayCount: 0,
          },
        ],
        displays: [
          {
            adapterIndex: 0,
            deviceName: '\\\\.\\DISPLAY1',
            width: 1920,
            height: 1080,
            refreshRateHz: 144,
            attachedToDesktop: true,
          },
        ],
        hwEncoders: {
          h264: { available: true, names: ['NVIDIA H.264 Encoder MFT', 'Intel Quick Sync H.264 Encoder MFT'] },
          hevc: { available: true, names: ['NVIDIA HEVC Encoder MFT'] },
          av1: { available: false, names: [] },
          vp9: { available: false, names: [] },
        },
        hwDecoders: { h264: { available: true }, hevc: { available: true }, av1: { available: false }, vp9: { available: true } },
      },
      { gpuPreference: 'integrated', activePreferenceAtLaunch: 'integrated' },
    );

    assert.equal(merged.selection.hasHybridMultiGpu, true);
    assert.equal(merged.selection.crossAdapterCopyLikely, true);
    assert.equal(merged.selection.gpuEngineMetrics.status, 'unavailable');
    assert.equal(merged.selection.gpuEngineMetrics.threeDPercent, null);
    assert.ok(merged.selection.hybridGuidance?.includes('Cópia entre adaptadores'));
  });

  it('mantém teto auto GPU-friendly em 1080p60 (<=18 Mbps) preservando manual até 35 Mbps, e alerta sobre 27.76 Mbps + 11.3 ms encode', () => {
    const auto1080 = computeDesktopVideoSdpBitrateBounds({
      targetBitrateBps: 28_000_000,
      fps: 60,
      quality: '1080p',
      manualBitrateMbps: null,
    });
    assert.ok(auto1080.maxKbps <= 18_000, `Auto 1080p60 maxKbps should be <= 18000, got ${auto1080.maxKbps}`);

    const manual1080 = computeDesktopVideoSdpBitrateBounds({
      targetBitrateBps: 28_000_000,
      fps: 60,
      quality: '1080p',
      manualBitrateMbps: 28,
    });
    assert.equal(manual1080.maxKbps, 28_000);

    // Real Fortnite report diagnostic check (35 FPS capture, 11.3 ms encode, 27.76 Mbps)
    const e2e = computeDesktopEndToEndVideoMetrics({
      requestedFps: 60,
      capturedFps: 35,
      encodedFps: 35,
      sentFps: 35,
      receivedFps: 33,
      displayedFps: 33,
      encodeTimeMs: 11.3,
      decodeTimeMs: 0.4,
      rttMs: 22,
      jitterMs: 2.1,
      jitterBufferMs: 18,
      packetLossRate: 0,
    });
    assert.equal(e2e.captureIntervalMs, 28.6);
    assert.equal(e2e.bottleneckStage, 'capture');
    assert.match(e2e.bottleneckDetail, /28,6 ms\/frame/);

    const comparison = evaluateDesktopLiveComparison({
      configuredQuality: '1080p',
      configuredFps: 60,
      configuredBitrateBps: 12_000_000,
      configuredCodec: 'h264',
      hardwareMode: 'auto',
      gpuPreference: 'dedicated',
      connectionStateLabel: 'Conectado (P2P)',
      diagnostics: {
        codec: 'H264',
        encoderImplementation: 'MediaFoundation (NVIDIA H.264)',
        encoderMode: 'hardware',
        powerEfficientEncoder: true,
        txWidth: 1728,
        txHeight: 1080,
        sourceWidth: 1728,
        sourceHeight: 1080,
        captureFps: 35,
        encodeFps: 35,
        sentFps: 35,
        encodeTimeMs: 11.3,
        bitrateBps: 27_760_000,
        rttMs: 22,
        jitterMs: 2,
        packetLossRate: 0,
        framesDropped: 0,
        qualityLimitationReason: 'none',
      } as never,
      sysTelemetry: null,
    });

    assert.equal(comparison.gpuEngineMetricsLabel, 'Indisponível (sem PDH Windows)');
    assert.ok(
      comparison.alerts.some((a) => a.id === 'high-bitrate-encode-pressure'),
      'Expected high-bitrate encode pressure alert for 27.76 Mbps + 11.3 ms encode on 1080p',
    );
  });
});

// ── TESTE C: Mini Tela — Correção definitiva do bug de 1 FPS ────────────────

describe('v1.0.6 Teste C — Mini Tela fluida mesmo pequena/oculta (sem queda para 1 FPS)', () => {
  it('compact mode opera com alvo fluido de 60 FPS (16ms) governado por ACK e liveStream nunca trava em 500ms mesmo se video.currentTime congelar', async () => {
    const compact = computeMiniBlackFrameProfile('compact');
    assert.equal(compact.baseIntervalMs, 16);
    assert.equal(compact.targetFps, 60);

    let clock = 1000;
    const emitted: Array<{ seq: number; mimeType: string }> = [];
    const scheduler = new MiniBlackFrameScheduler<Uint8Array>({
      baseIntervalMs: compact.baseIntervalMs,
      maxIntervalMs: compact.maxIntervalMs,
      maxWidth: compact.maxWidth,
      now: () => clock,
    });

    // Simulate mainWindow hidden behind game: video.currentTime freezes at 12.345
    // while liveStream: true keeps pumping decoded WebRTC frames every 35ms (~30 FPS).
    for (let i = 0; i < 10; i += 1) {
      await scheduler.tick({
        video: { readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: 12.345 },
        localPaused: false,
        liveStream: true,
        encodeFrame: async () => {
          clock += 2;
          return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
        },
        onFrame: (_frame, meta) => {
          emitted.push({ seq: meta.sequence, mimeType: meta.mimeType });
        },
      });
      clock += 33;
    }

    assert.equal(
      emitted.length,
      10,
      `Expected all 10 live Mini Tela frames without 500ms/1-FPS stall, got ${emitted.length}`,
    );
    assert.equal(emitted[0].mimeType, 'image/jpeg');
  });

  it('requestVideoFrameCallback presentedFrames sempre libera frame novo imediatamente', async () => {
    let clock = 5000;
    let sent = 0;
    const scheduler = new MiniBlackFrameScheduler<Uint8Array>({
      baseIntervalMs: 16,
      maxIntervalMs: 36,
      maxWidth: 960,
      now: () => clock,
    });

    for (let f = 1; f <= 5; f += 1) {
      const ok = await scheduler.tick({
        video: { readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: 4.0 },
        presentedFrames: f,
        liveStream: false,
        encodeFrame: async () => new Uint8Array([1, 2, 3]),
        onFrame: () => {
          sent += 1;
        },
      });
      assert.equal(ok, true);
      clock += 16;
    }
    assert.equal(sent, 5);
  });

  it('createUnthrottledMiniTelaTicker agenda e limpa corretamente mesmo em ambiente Node/fallback', async () => {
    let ticks = 0;
    await new Promise<void>((resolve) => {
      const ticker = createUnthrottledMiniTelaTicker(() => {
        ticks += 1;
        ticker.stop();
        resolve();
      });
      ticker.scheduleNext(10);
    });
    assert.equal(ticks, 1);
  });
});

// ── TESTE D: Inicialização com o Windows vs Abertura Manual ─────────────────

describe('v1.0.6 Teste D — Inicialização com o Windows (--startup) vs abertura manual', () => {
  it('abertura manual SEMPRE abre janela principal mesmo com launchAtLogin e startMinimized ativados', () => {
    assert.equal(
      desktopSettings.shouldLaunchHiddenToTray(['BLACK STREAM.exe'], {
        launchAtLogin: true,
        startMinimized: true,
      }),
      false,
      'Manual click must NEVER launch hidden in system tray',
    );
    assert.equal(
      desktopSettings.isMinimizedSecondInstanceArgv(['BLACK STREAM.exe']),
      false,
      'Manual second-instance click must restore & focus mainWindow',
    );
  });

  it('entrada HKCU Run usa --startup (e --start-minimized) exclusivamente para inicialização automática na bandeja', () => {
    const exePath = 'C:\\Users\\Gamer\\AppData\\Local\\Programs\\BLACK STREAM\\BLACK STREAM.exe';
    const cmdWithMinimized = desktopSettings.buildWindowsRunCommand(exePath, {
      launchAtLogin: true,
      startMinimized: true,
    });
    assert.equal(cmdWithMinimized, `"${exePath}" --startup --start-minimized`);

    const cmdAutoStart = desktopSettings.buildWindowsRunCommand(exePath, {
      launchAtLogin: true,
      startMinimized: false,
    });
    assert.equal(cmdAutoStart, `"${exePath}" --startup`);

    assert.equal(
      desktopSettings.shouldLaunchHiddenToTray(['BLACK STREAM.exe', '--startup'], {
        launchAtLogin: true,
        startMinimized: false,
      }),
      true,
    );
    assert.equal(
      desktopSettings.shouldLaunchHiddenToTray(
        ['BLACK STREAM.exe', '--startup', '--start-minimized'],
        { launchAtLogin: true, startMinimized: true },
      ),
      true,
    );
    assert.equal(
      desktopSettings.isMinimizedSecondInstanceArgv(['BLACK STREAM.exe', '--startup']),
      true,
    );

    const loginItem = desktopSettings.buildWindowsLoginItemSettings(
      { launchAtLogin: true, startMinimized: true },
      { execPath: exePath },
    );
    assert.deepEqual(loginItem.args, ['--startup', '--start-minimized']);
  });
});

// ── TESTE E: Regressões, Base Oficial v1.0.5 WASAPI, Isolamento Web e Versão 1.0.6 ──

describe('v1.0.6 Teste E — Preservação de WASAPI v1.0.5, isolamento Web v1.0.5 e versão 1.0.6', () => {
  it('versão Desktop atualizada para 1.0.6, link oficial Web preservado em v1.0.5 e módulos WASAPI intactos', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'),
    ) as { version: string };
    assert.equal(pkg.version, '1.0.7');

    // Web download link in Sidebar.tsx points to official v1.0.6 release
    const sidebarSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'components', 'Sidebar.tsx'),
      'utf8',
    );
    assert.match(
      sidebarSrc,
      /https:\/\/github\.com\/fabriciocosta242-ai\/black-stream\/releases\/download\/v1\.0\.6\/BLACK-STREAM-Setup-1\.0\.6-x64\.exe/,
    );

    // Official v1.0.5 WASAPI files exist and contain native addon loader
    const workerSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'electron', 'windowsAudioWorker.cjs'),
      'utf8',
    );
    const wasapiIndexSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'native', 'windows-wasapi-loopback', 'index.cjs'),
      'utf8',
    );
    assert.ok(workerSrc.length > 500);
    assert.ok(wasapiIndexSrc.length > 500);

    // Auto-updater & Mini Black (F10) / Mini Tela (F9) separation preserved
    const updaterSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'electron', 'updater.cjs'),
      'utf8',
    );
    assert.ok(updaterSrc.includes('createDesktopUpdaterController'));
  });
});
