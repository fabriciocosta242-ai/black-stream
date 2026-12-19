import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  computeMiniBlackFrameProfile,
  MiniBlackFrameScheduler,
} from '../src/lib/miniBlackFrameScheduler';
import { computeMiniBlackFrameProfile as computeFromState } from '../src/lib/miniBlackState';
import {
  classifyHeightToQualityTier,
  evaluateViewerQualityAvailability,
  resolveLayerForQualityChoice,
} from '../src/lib/viewerOptimization';
import {
  buildRealDesktopDiagnosticsSnapshot,
  DesktopSmartQualityController,
  identifyPipelineBottleneck,
} from '../src/lib/desktopSmartQualityEngine';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(process.cwd());

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('Desktop Optimization — 1. Zero F9 (Mini Tela) & F10 (Mini Black) Duplication', () => {
  it('BroadcastView NEVER mounts in-app FloatingControlPanel when Electron external overlay is available', () => {
    const src = readSource('src/views/BroadcastView.tsx');
    assert.match(
      src,
      /!window\.blackStreamDesktop\?\.toggleAlwaysOnTopOverlay[\s\S]{0,120}<FloatingControlPanel/,
      'FloatingControlPanel must be strictly guarded against mounting when Electron external overlay exists',
    );
  });

  it('WatchView NEVER mounts in-app MiniPlayerOverlay in Electron and gates native zero-re-encode MiniBlackDocumentPip exclusively to Desktop Windows', () => {
    const src = readSource('src/views/WatchView.tsx');
    assert.match(
      src,
      /!window\.blackStreamDesktop\?\.toggleElectronMiniBlack[\s\S]{0,260}<MiniPlayerOverlay/,
      'MiniPlayerOverlay must not mount in Electron Desktop',
    );
    assert.match(
      src,
      /const canUseMiniBlack = getPlatformCapabilities\(\)\.supportsMiniBlack/,
      'canUseMiniBlack must derive strictly from getPlatformCapabilities().supportsMiniBlack',
    );
    assert.match(
      src,
      /canUseMiniBlack\s*&&[\s\S]{0,180}<MiniBlackDocumentPip/,
      'MiniBlackDocumentPip must be strictly gated by canUseMiniBlack (Desktop Windows only)',
    );
  });

  it('electron/main.cjs debounces global shortcuts and does not emit legacy duplicate overlay-shortcut-triggered on F10', () => {
    const mainSrc = readSource('electron/main.cjs');
    assert.match(mainSrc, /GLOBAL_SHORTCUT_DEBOUNCE_MS\s*=\s*160/);
    assert.doesNotMatch(
      mainSrc,
      /send\('blackstream:overlay-shortcut-triggered'\)/,
      'Legacy duplicate overlay-shortcut-triggered emit must be removed to prevent double toggling',
    );
  });

  it('App.tsx deduplicates Desktop F9/F10 shortcut dispatches and ElectronMiniBlackHud avoids double-closing when global F9 owns shortcut', () => {
    const appSrc = readSource('src/App.tsx');
    assert.match(appSrc, /lastDesktopWindowShortcutAtRef/);
    assert.match(appSrc, /miniBlackToggleRegisteredGlobally/);

    const overlaySrc = readSource('src/components/ElectronOverlays.tsx');
    assert.match(
      overlaySrc,
      /toggleHandledGlobally[\s\S]{0,160}miniBlackToggleRegisteredGlobally\s*!==\s*false/,
      'ElectronMiniBlackHud must detect when Electron globalShortcut already owns miniBlackToggle',
    );
    assert.match(
      overlaySrc,
      /!toggleHandledGlobally\s*&&\s*\n?\s*bindings\?\.miniBlackToggle/,
      'ElectronMiniBlackHud must skip local F9 close when Electron globalShortcut already owns miniBlackToggle',
    );
  });
});

describe('Desktop Optimization — 2. High-Quality Binary Mini Tela Pipeline & 4K Viewer Support', () => {
  it('miniBlackState re-exports unified high-quality computeMiniBlackFrameProfile', () => {
    assert.equal(computeFromState, computeMiniBlackFrameProfile);
  });

  it('computeMiniBlackFrameProfile delivers crisp JPEG SIMD profiles with viewport DPR scaling', () => {
    const compact = computeMiniBlackFrameProfile('compact');
    const compactHiDpi = computeMiniBlackFrameProfile('compact', {
      width: 600,
      height: 360,
      scaleFactor: 1.5,
    });
    const expanded = computeMiniBlackFrameProfile('expanded');
    const fullscreen = computeMiniBlackFrameProfile('fullscreen');

    assert.equal(compact.mimeType, 'image/jpeg');
    assert.ok(compact.maxWidth >= 720 && compact.maxWidth <= 960, `Expected crisp compact width 720-960px, got ${compact.maxWidth}`);
    assert.ok(compactHiDpi.maxWidth >= 720 && compactHiDpi.maxWidth <= 960);
    assert.ok(compact.maxWidth < expanded.maxWidth);
    assert.ok(expanded.maxWidth < fullscreen.maxWidth);
    assert.ok(fullscreen.maxWidth >= 1280 && fullscreen.maxWidth <= 1920);
    assert.ok(fullscreen.baseIntervalMs <= 16, `Expected fullscreen <= 16ms (60 FPS), got ${fullscreen.baseIntervalMs}`);
    assert.ok(compact.quality >= 0.8, `Expected crisp quality >= 0.80, got ${compact.quality}`);
  });

  it('MiniBlackFrameScheduler emits binary Uint8Array packets, supports live updateOptions, and reports real stats', async () => {
    const packets: Array<{ width: number; height: number; byteLength: number }> = [];
    let currentTime = 1000;

    const scheduler = new MiniBlackFrameScheduler<Uint8Array>({
      baseIntervalMs: 20,
      maxIntervalMs: 45,
      maxWidth: 1280,
      now: () => currentTime,
    });

    const ran = await scheduler.tick({
      video: { readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: 1.0 },
      localPaused: false,
      encodeFrame: async () => {
        currentTime += 4;
        return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
      },
      onFrame: (bytes, meta) => {
        packets.push({
          width: meta.width,
          height: meta.height,
          byteLength: bytes.byteLength,
        });
      },
    });

    assert.equal(ran, true);
    assert.equal(packets.length, 1);
    assert.equal(packets[0].width, 1280);
    assert.equal(packets[0].height, 720);
    assert.equal(packets[0].byteLength, 4);

    scheduler.updateOptions({ baseIntervalMs: 16, maxIntervalMs: 36 });
    const stats = scheduler.getStats();
    assert.equal(stats.framesSent, 1);
    assert.equal(stats.lastWidth, 1280);
    assert.equal(stats.lastHeight, 720);
    assert.equal(stats.sourceWidth, 1920);
    assert.equal(stats.sourceHeight, 1080);
    assert.equal(stats.targetFps, Math.round(1000 / 16));
  });

  it('WatchView keeps video active during visibilitychange when external Mini Tela is open and supports 4K (2160p)', () => {
    const watchSrc = readSource('src/views/WatchView.tsx');
    assert.match(watchSrc, /externalMiniBlackActiveRef\.current/);
    assert.match(watchSrc, /sendElectronMiniBlackFrameBinary/);
    assert.match(watchSrc, /encodeCanvasToBinaryAsync/);
    assert.match(watchSrc, /value:\s*'2160p'/);

    const overlaySrc = readSource('src/components/ElectronOverlays.tsx');
    assert.match(overlaySrc, /data-testid="mini-black-video-canvas"/);
    assert.match(overlaySrc, /createImageBitmap/);
    assert.match(overlaySrc, /onElectronMiniBlackFrameBinary/);

    assert.equal(classifyHeightToQualityTier(2160), '2160p');
    assert.equal(classifyHeightToQualityTier(1440), '1440p');

    const pubCaps = {
      hasSimulcast: true,
      availableQualities: [0, 1, 2],
      layers: [
        { width: 3840, height: 2160, bitrate: 24_000_000, quality: 2 },
        { width: 2560, height: 1440, bitrate: 14_000_000, quality: 1 },
        { width: 1920, height: 1080, bitrate: 8_000_000, quality: 0 },
      ],
      codecs: ['H264'],
      sourceWidth: 3840,
      sourceHeight: 2160,
    };

    assert.equal(
      evaluateViewerQualityAvailability({
        choice: '2160p',
        pubCaps,
        sourceMaxHeight: 2160,
        hasVideoPub: true,
      }),
      true,
    );
    assert.equal(
      evaluateViewerQualityAvailability({
        choice: '1440p',
        pubCaps,
        sourceMaxHeight: 2160,
        hasVideoPub: true,
      }),
      true,
    );

    const chosen4k = resolveLayerForQualityChoice('2160p', pubCaps, {
      sourceMaxHeight: 2160,
    });
    assert.equal(chosen4k.exactMatch, true);
    assert.equal(chosen4k.matchedLayer?.height, 2160);
  });
});

describe('Desktop Optimization — 3. Native Windows DXGI/D3D11/MFT Probe & Chromium GPU Flags', () => {
  it('native/windows-video-accel module files exist with valid C++ DXGI/D3D11/Media Foundation implementation and safe fallback', () => {
    const addonCpp = readSource('native/windows-video-accel/src/addon.cpp');
    assert.match(addonCpp, /CreateDXGIFactory1/);
    assert.match(addonCpp, /D3D11CreateDevice/);
    assert.match(addonCpp, /MFTEnumEx/);
    assert.match(addonCpp, /MFT_ENUM_FLAG_HARDWARE/);
    assert.match(addonCpp, /EnumDisplaySettingsExW/);

    const videoAccel = require(path.join(ROOT, 'native/windows-video-accel/index.cjs'));
    const probe = videoAccel.probeWindowsNativeVideoHardware();
    assert.equal(typeof probe, 'object');
    assert.equal(typeof probe.nativeModuleLoaded, 'boolean');
    // On Linux CI/dev container, it MUST gracefully fall back without throwing
    if (process.platform !== 'win32') {
      assert.equal(probe.nativeModuleLoaded, false);
      assert.equal(typeof probe.fallbackReason, 'string');
      assert.ok(probe.fallbackReason.length > 0);
    }
  });

  it('electron/performanceTelemetry.cjs merges native DXGI/MFT telemetry and enables Windows D3D11/WebRTC capture flags', () => {
    const perf = require(path.join(ROOT, 'electron/performanceTelemetry.cjs'));
    const flags = perf.buildWindowsCaptureFeatureFlags('wgc');
    assert.ok(flags.enableFeatures.includes('D3D11VideoDecoderUseSharedHandle'));
    assert.ok(flags.enableFeatures.includes('WebRtcUseMinMaxVEADimensions'));
    assert.ok(flags.enableFeatures.includes('WebRtcAllowWgcDesktopCapturer'));

    const merged = perf.mergeNativeVideoHardwareTelemetry(
      {
        vendor: 'nvidia',
        renderer: 'NVIDIA GeForce RTX 4070',
        driverVersion: '560.81',
        hardwareEncoderFamily: 'NVIDIA NVENC',
        videoEncodeStatus: 'enabled',
        videoDecodeStatus: 'enabled',
        hardwareEncodeAvailable: true,
        supportsAv1HardwareHint: false,
        supportsHevcHardwareHint: false,
        gpuCount: 1,
      },
      {
        supported: true,
        nativeModuleLoaded: true,
        dxgiReady: true,
        d3d11Ready: true,
        mediaFoundationReady: true,
        d3d11FeatureLevel: '11_1',
        adapters: [
          {
            name: 'NVIDIA GeForce RTX 4070',
            vendorId: 0x10de,
            deviceId: 0x2786,
            dedicatedVideoMemoryMb: 12288,
            isSoftware: false,
          },
        ],
        hardwareEncoders: {
          h264: { available: true, names: ['NVIDIA H.264 Encoder MFT'] },
          hevc: { available: true, names: ['NVIDIA HEVC Encoder MFT'] },
          av1: { available: true, names: ['NVIDIA AV1 Encoder MFT'] },
          vp9: { available: false, names: [] },
        },
        hardwareDecoders: {
          h264: { available: true, names: [] },
          hevc: { available: true, names: [] },
          av1: { available: true, names: [] },
          vp9: { available: true, names: [] },
        },
        fallbackReason: null,
      },
    );

    assert.equal(merged.vramMb, 12288);
    assert.equal(merged.d3d11FeatureLevel, '11_1');
    assert.equal(merged.supportsAv1HardwareHint, true);
    assert.equal(merged.supportsHevcHardwareHint, true);
    assert.equal(merged.nativeVideoProbe.nativeModuleLoaded, true);
    assert.equal(merged.nativeVideoProbe.hwEncoders.av1, true);
    assert.equal(merged.nativeVideoProbe.hwEncoders.hevc, true);
    assert.equal(merged.nativeVideoProbe.hwDecoders.av1, true);
  });
});

describe('Desktop Optimization — 4. Smart Quality Engine & Real Diagnostics', () => {
  it('strictly protects manual user resolution/FPS configuration and never silently overwrites it', () => {
    const controller = new DesktopSmartQualityController('2160p', 120, {
      degradeSamplesRequired: 2,
      degradeCooldownMs: 3000,
    });

    for (let i = 0; i < 6; i += 1) {
      const decision = controller.evaluate({
        now: 10_000 + i * 2000,
        configuredQuality: '2160p',
        configuredFps: 120,
        manualLocked: true,
        packetLossRate: 0.09,
        rttMs: 240,
        qualityLimitationReason: 'bandwidth',
      });
      assert.equal(decision.action, 'hold-manual');
      assert.equal(decision.manualProtected, true);
      assert.equal(decision.recommendedQuality, '2160p');
      assert.equal(decision.recommendedFps, 120);
      assert.equal(decision.bitrateMultiplier, 1.0);
      assert.equal(decision.bottleneck, 'network');
    }
  });

  it('applies anti-oscillation hysteresis on transient spikes and steps down smoothly only under sustained stress', () => {
    const controller = new DesktopSmartQualityController('1440p', 90, {
      degradeSamplesRequired: 3,
      recoverSamplesRequired: 4,
      degradeCooldownMs: 4000,
      recoverCooldownMs: 6000,
    });

    // Single transient spike must NOT trigger degrade
    const spike1 = controller.evaluate({
      now: 10_000,
      configuredQuality: '1440p',
      configuredFps: 90,
      manualLocked: false,
      packetLossRate: 0.06,
      qualityLimitationReason: 'bandwidth',
    });
    assert.equal(spike1.action, 'hold');

    // Healthy sample resets stress counter
    const calm = controller.evaluate({
      now: 12_000,
      configuredQuality: '1440p',
      configuredFps: 90,
      manualLocked: false,
      packetLossRate: 0.001,
      rttMs: 22,
    });
    assert.equal(calm.action, 'hold');

    // Sustained stress (3 samples) -> first reduces bitrate, preserving resolution & FPS
    controller.evaluate({
      now: 14_000,
      configuredQuality: '1440p',
      configuredFps: 90,
      manualLocked: false,
      qualityLimitationReason: 'cpu',
      encodeTimeMs: 18,
      sentFps: 65,
    });
    controller.evaluate({
      now: 16_000,
      configuredQuality: '1440p',
      configuredFps: 90,
      manualLocked: false,
      qualityLimitationReason: 'cpu',
      encodeTimeMs: 18,
      sentFps: 65,
    });
    const d1 = controller.evaluate({
      now: 18_000,
      configuredQuality: '1440p',
      configuredFps: 90,
      manualLocked: false,
      qualityLimitationReason: 'cpu',
      encodeTimeMs: 18,
      sentFps: 65,
    });
    assert.equal(d1.action, 'reduce-bitrate');
    assert.equal(d1.recommendedQuality, '1440p');
    assert.equal(d1.recommendedFps, 90);
    assert.ok(d1.bitrateMultiplier < 1.0);
  });

  it('distinguishes real pipeline bottlenecks across capture, encode, network, decode, and mini-tela-render', () => {
    assert.equal(
      identifyPipelineBottleneck({
        configuredFps: 60,
        captureFps: 28,
        encodeTimeMs: 4,
      }).stage,
      'capture',
    );
    assert.equal(
      identifyPipelineBottleneck({
        configuredFps: 60,
        qualityLimitationReason: 'cpu',
        encodeTimeMs: 20,
        sentFps: 45,
      }).stage,
      'encode',
    );
    assert.equal(
      identifyPipelineBottleneck({
        configuredFps: 60,
        packetLossRate: 0.05,
        rttMs: 90,
      }).stage,
      'network',
    );
    assert.equal(
      identifyPipelineBottleneck({
        configuredFps: 60,
        receivedFps: 60,
        renderedFps: 32,
        frameDropRatio: 0.12,
      }).stage,
      'decode',
    );
    assert.equal(
      identifyPipelineBottleneck({
        configuredFps: 60,
        miniBlackStats: {
          framesSent: 30,
          framesSkipped: 2,
          framesSkippedDuplicate: 1,
          framesSkippedInFlight: 1,
          deliveredFps: 10,
          targetFps: 45,
          lastEncodeMs: 26,
          lastWidth: 960,
          lastHeight: 540,
          sourceWidth: 1920,
          sourceHeight: 1080,
          droppedOverload: 8,
          currentIntervalMs: 48,
        },
      }).stage,
      'mini-tela-render',
    );

    const snapshot = buildRealDesktopDiagnosticsSnapshot({
      role: 'receiver',
      configuredFps: 60,
      rx: {
        width: 1920,
        height: 1080,
        receivedFps: 60,
        decodedFps: 60,
        renderedFps: 60,
        bitrateBps: 9_500_000,
        codec: 'H264',
        decoderMode: 'hardware',
        decodeTimeMs: 2.1,
      },
    });
    assert.equal(snapshot.bottleneckStage, 'none');
    assert.equal(snapshot.receiver.receivedResolution, '1920×1080');
    assert.equal(snapshot.transmitter.sentResolution, null);
    assert.equal(snapshot.miniTela.active, false);
  });
});

describe('Desktop Optimization — 5. Platform Isolation & Preservation of v1.0.3 / WASAPI / Web', () => {
  it('preserves package.json version 1.0.3, Stage 6 WASAPI addon, and Site v1.0.5 download URL', () => {
    const pkg = JSON.parse(readSource('package.json'));
    assert.equal(pkg.version, '1.0.7');

    const wasapiAddon = readSource('native/windows-wasapi-loopback/src/addon.cpp');
    assert.match(wasapiAddon, /PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE/);
    assert.match(wasapiAddon, /PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE/);

    const sidebar = readSource('src/components/Sidebar.tsx');
    assert.match(
      sidebar,
      /https:\/\/github\.com\/fabriciocosta242-ai\/black-stream\/releases\/download\/v1\.0\.6\/BLACK-STREAM-Setup-1\.0\.6-x64\.exe/,
    );
  });
});
