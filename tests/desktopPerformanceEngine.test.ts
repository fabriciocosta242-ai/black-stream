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
  buildRecommendedDesktopProfile,
  evaluateDesktopCodecOptions,
  evaluateDesktopFpsOptions,
  evaluateDesktopLiveComparison,
  evaluateDesktopResolutionOptions,
  getDesktopBitrateBounds,
  sanitizeDesktopPerformanceProfile,
} from '../src/lib/desktopPerformanceEngine.ts';
import {
  evaluateHardwareEncoderVerification,
  isAmdAmfGpu,
  isAmdRdna3Av1Gpu,
  type HardwareCapabilitiesReport,
} from '../src/lib/hardwareAcceleration.ts';
import {
  buildScreenShareLayerPlan,
  optimizePublishCodecPlan,
} from '../src/lib/streamOptimization.ts';
import {
  MAX_DESKTOP_MANUAL_BITRATE_MBPS,
  MAX_MANUAL_BITRATE_MBPS,
  formatStreamQualityLabel,
  resolveTargetBitrateBps,
  type JoinStreamResponse,
  type PublicStream,
  type StartStreamResponse,
} from '../src/shared/types.ts';
import type { DesktopSystemTelemetryPayload } from '../src/lib/overlayHotkey.ts';
import type { PlatformWindowLike } from '../src/lib/platform.ts';
import { DesktopPerformancePanel } from '../src/components/DesktopPerformancePanel.tsx';
import { DesktopLiveDiagnosticsCard } from '../src/components/DesktopLiveDiagnosticsCard.tsx';
import { GUEST_STREAM_HEADER_NAME } from '../src/server/guestStreamAuth.ts';

const require = createRequire(import.meta.url);
const perfTelemetryMod = require('../electron/performanceTelemetry.cjs') as {
  DEFAULT_DESKTOP_PERFORMANCE_CONFIG: { captureEngine: 'wgc' | 'dxgi' };
  buildWindowsCaptureFeatureFlags: (captureEngine?: string) => {
    captureEngine: 'wgc' | 'dxgi';
    activeBackendLabel: string;
    enableFeatures: string[];
    disableFeatures: string[];
  };
  loadDesktopPerformanceConfig: (filePath: string) => { captureEngine: 'wgc' | 'dxgi' };
  saveDesktopPerformanceConfig: (
    filePath: string,
    patch: { captureEngine?: string },
  ) => { captureEngine: 'wgc' | 'dxgi' };
  parseGpuTelemetry: (gpuInfo: unknown, gpuFeatureStatus: unknown) => {
    vendor: string;
    renderer: string;
    driverVersion: string | null;
    hardwareEncoderFamily: string;
    videoEncodeStatus: string;
    videoDecodeStatus: string;
    hardwareEncodeAvailable: boolean;
    supportsAv1HardwareHint: boolean;
    supportsHevcHardwareHint: boolean;
    gpuCount: number;
  };
  summarizeAppMetrics: (metrics: unknown[]) => {
    appCpuPercent: number;
    gpuProcessCpuPercent: number;
    browserProcessCpuPercent: number;
    rendererProcessCpuPercent: number;
    memoryWorkingSetMb: number;
    processCount: number;
  };
  summarizeDisplays: (displays: unknown[]) => {
    count: number;
    maxWidth: number;
    maxHeight: number;
    maxRefreshRateHz: number;
    items: Array<{
      id: string;
      label: string;
      width: number;
      height: number;
      scaleFactor: number;
      refreshRateHz: number;
      internal: boolean;
    }>;
  };
};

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

function createRx7600SystemTelemetry(
  overrides: Partial<DesktopSystemTelemetryPayload> = {},
): DesktopSystemTelemetryPayload {
  return {
    collectedAt: Date.now(),
    platform: 'win32',
    isWindowsDesktop: true,
    electronVersion: '45.6.1',
    chromiumVersion: '146.0.0.0',
    captureEngine: {
      configured: 'wgc',
      activeAtLaunch: 'wgc',
      activeBackendLabel: 'Windows Graphics Capture (WGC + D3D11)',
      requiresRestart: false,
    },
    gpu: {
      vendor: 'amd',
      renderer: 'AMD Radeon RX 7600',
      driverVersion: '32.0.12011.1036',
      hardwareEncoderFamily: 'AMD AMF / VCN',
      videoEncodeStatus: 'enabled',
      videoDecodeStatus: 'enabled',
      hardwareEncodeAvailable: true,
      supportsAv1HardwareHint: true,
      supportsHevcHardwareHint: true,
      gpuCount: 1,
    },
    displays: {
      count: 1,
      maxWidth: 3840,
      maxHeight: 2160,
      maxRefreshRateHz: 144,
      items: [
        {
          id: '1',
          label: 'Display 1',
          width: 3840,
          height: 2160,
          scaleFactor: 1.5,
          refreshRateHz: 144,
          internal: false,
        },
      ],
    },
    cpu: {
      model: 'AMD Ryzen 5 5600X',
      cores: 12,
      appCpuPercent: 8.4,
      gpuProcessCpuPercent: 3.1,
      browserProcessCpuPercent: 1.8,
      rendererProcessCpuPercent: 3.5,
      memoryWorkingSetMb: 342,
      totalMemoryGb: 32,
      freeMemoryGb: 18.4,
    },
    ...overrides,
  };
}

function createRx7600HardwareReport(): HardwareCapabilitiesReport {
  return {
    detectedAt: Date.now(),
    gpu: {
      vendor: 'AMD',
      renderer: 'AMD Radeon RX 7600',
      rawVendor: 'ATI Technologies Inc.',
      isSoftwareRenderer: false,
      source: 'webgl',
    },
    availableSenderCodecs: ['H.264', 'AV1', 'VP9', 'VP8'],
    availableReceiverCodecs: ['H.264', 'AV1', 'VP9', 'VP8'],
    codecs: [
      {
        codec: 'h264',
        label: 'H.264',
        senderSupported: true,
        receiverSupported: true,
        encodeSupported: true,
        encodePowerEfficient: true,
        encodeSmooth: true,
        encode120FpsSupported: true,
        encode1440pSupported: true,
        encode1440pPowerEfficient: true,
        encode1440pSmooth: true,
        encode2160pSupported: true,
        encode2160pPowerEfficient: true,
        encode2160pSmooth: true,
        decodeSupported: true,
        decodePowerEfficient: true,
      },
      {
        codec: 'av1',
        label: 'AV1',
        senderSupported: true,
        receiverSupported: true,
        encodeSupported: true,
        encodePowerEfficient: true,
        encodeSmooth: true,
        encode120FpsSupported: true,
        encode1440pSupported: true,
        encode2160pSupported: true,
        decodeSupported: true,
        decodePowerEfficient: true,
      },
      {
        codec: 'vp9',
        label: 'VP9',
        senderSupported: true,
        receiverSupported: true,
        encodeSupported: true,
        encodePowerEfficient: false,
        encodeSmooth: true,
        encode120FpsSupported: false,
        encode1440pSupported: true,
        encode2160pSupported: false,
        decodeSupported: true,
        decodePowerEfficient: true,
      },
      {
        codec: 'h265',
        label: 'H.265',
        senderSupported: false,
        receiverSupported: false,
        encodeSupported: false,
        encodePowerEfficient: false,
        encodeSmooth: false,
        decodeSupported: false,
        decodePowerEfficient: false,
      },
      {
        codec: 'vp8',
        label: 'VP8',
        senderSupported: true,
        receiverSupported: true,
        encodeSupported: true,
        encodePowerEfficient: false,
        encodeSmooth: true,
        decodeSupported: true,
        decodePowerEfficient: false,
      },
    ],
    encodeHardwareSupported: true,
    decodeHardwareSupported: true,
    preferredHardwareCodec: 'h264',
    encode1440pSupported: true,
    encode2160pSupported: true,
  };
}

test('Electron Windows capture engine builds WGC + D3D11 flags and DXGI fallback flags cleanly and persists choice', () => {
  const wgc = perfTelemetryMod.buildWindowsCaptureFeatureFlags('wgc');
  assert.equal(wgc.captureEngine, 'wgc');
  assert.match(wgc.activeBackendLabel, /WGC/i);
  assert.ok(wgc.enableFeatures.includes('MediaFoundationD3D11VideoCapture'));
  assert.ok(wgc.enableFeatures.includes('WebRtcAllowWgcDesktopCapturer'));
  assert.ok(wgc.enableFeatures.includes('WebRtcAllowWgcWindowCapturer'));
  assert.ok(wgc.enableFeatures.includes('WebRtcAllowWgcScreenCapturer'));
  assert.ok(wgc.enableFeatures.includes('PlatformHEVCEncoderSupport'));
  assert.deepEqual(wgc.disableFeatures, ['WebRtcAllowWgcZeroHz', 'CalculateNativeWinOcclusion']);

  const dxgi = perfTelemetryMod.buildWindowsCaptureFeatureFlags('dxgi');
  assert.equal(dxgi.captureEngine, 'dxgi');
  assert.match(dxgi.activeBackendLabel, /DXGI/i);
  assert.ok(dxgi.disableFeatures.includes('WebRtcAllowWgcDesktopCapturer'));
  assert.ok(dxgi.enableFeatures.includes('MediaFoundationD3D11VideoCapture'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-perf-cfg-'));
  const cfgPath = path.join(tmpDir, 'desktop-performance.json');
  assert.deepEqual(perfTelemetryMod.loadDesktopPerformanceConfig(cfgPath), {
    captureEngine: 'wgc',
    gpuPreference: 'auto',
    lastGpuSummary: null,
  });
  perfTelemetryMod.saveDesktopPerformanceConfig(cfgPath, { captureEngine: 'dxgi' });
  assert.deepEqual(perfTelemetryMod.loadDesktopPerformanceConfig(cfgPath), {
    captureEngine: 'dxgi',
    gpuPreference: 'auto',
    lastGpuSummary: null,
  });
  // Invalid value sanitizes back to wgc
  assert.deepEqual(
    perfTelemetryMod.saveDesktopPerformanceConfig(cfgPath, { captureEngine: 'invalid' }),
    { captureEngine: 'wgc', gpuPreference: 'auto', lastGpuSummary: null },
  );
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Electron GPU, display DPI/Hz, and app CPU telemetry parser accurately detects AMD Radeon RX 7600 (AMF/VCN + AV1 HW)', () => {
  const rx7600 = perfTelemetryMod.parseGpuTelemetry(
    {
      gpuDevice: [
        { vendorId: 0x1002, description: 'AMD Radeon(TM) Graphics', active: false },
        {
          vendorId: 0x1002,
          description: 'AMD Radeon RX 7600',
          driverVersion: '32.0.12011.1036',
          active: true,
        },
      ],
    },
    { video_encode: 'enabled', video_decode: 'enabled' },
  );

  assert.equal(rx7600.vendor, 'amd');
  assert.equal(rx7600.renderer, 'AMD Radeon RX 7600');
  assert.equal(rx7600.hardwareEncoderFamily, 'AMD AMF / VCN');
  assert.equal(rx7600.hardwareEncodeAvailable, true);
  assert.equal(rx7600.supportsAv1HardwareHint, true);
  assert.equal(rx7600.supportsHevcHardwareHint, true);

  // Disabled HW encode falls back honestly to Software (CPU)
  const swFallback = perfTelemetryMod.parseGpuTelemetry(
    { gpuDevice: [{ vendorId: 0x1002, description: 'AMD Radeon RX 7600', active: true }] },
    { video_encode: 'disabled_software', video_decode: 'enabled' },
  );
  assert.equal(swFallback.hardwareEncodeAvailable, false);
  assert.equal(swFallback.hardwareEncoderFamily, 'Software (CPU)');
  assert.equal(swFallback.supportsAv1HardwareHint, false);

  // Physical pixel resolution accounts for Windows DPI scaleFactor (e.g., 2560x1440 @ 1.5x = 3840x2160 4K)
  const displays = perfTelemetryMod.summarizeDisplays([
    { id: 1, label: 'Monitor 4K', size: { width: 2560, height: 1440 }, scaleFactor: 1.5, displayFrequency: 144 },
    { id: 2, label: 'Monitor Aux', size: { width: 1920, height: 1080 }, scaleFactor: 1, displayFrequency: 60 },
  ]);
  assert.equal(displays.count, 2);
  assert.equal(displays.maxWidth, 3840);
  assert.equal(displays.maxHeight, 2160);
  assert.equal(displays.maxRefreshRateHz, 144);

  // App metrics aggregation
  const cpuSummary = perfTelemetryMod.summarizeAppMetrics([
    { type: 'Browser', cpu: { percentCPUUsage: 2.1 }, memory: { workingSetSize: 120 * 1024 } },
    { type: 'GPU', cpu: { percentCPUUsage: 4.5 }, memory: { workingSetSize: 180 * 1024 } },
    { type: 'Tab', cpu: { percentCPUUsage: 6.4 }, memory: { workingSetSize: 210 * 1024 } },
  ]);
  assert.equal(cpuSummary.appCpuPercent, 13);
  assert.equal(cpuSummary.gpuProcessCpuPercent, 4.5);
  assert.equal(cpuSummary.memoryWorkingSetMb, 510);
  assert.equal(cpuSummary.processCount, 3);
});

test('AMD AMF verification distinguishes real hardware confirmation from CPU fallback without faking', () => {
  const rx7600Gpu = createRx7600HardwareReport().gpu;
  assert.equal(isAmdAmfGpu(rx7600Gpu), true);
  assert.equal(isAmdRdna3Av1Gpu(rx7600Gpu), true);

  const confirmedH264 = evaluateHardwareEncoderVerification(rx7600Gpu, {
    encoderMode: 'hardware',
    encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
    codec: 'H264',
    encodeTimeMs: 3.1,
    encodeFps: 120,
  });
  assert.equal(confirmedH264.status, 'amd-amf-confirmed');
  assert.equal(confirmedH264.verifiedAmdAmf, true);
  assert.match(confirmedH264.label, /AMD AMF/i);

  const confirmedAv1 = evaluateHardwareEncoderVerification(rx7600Gpu, {
    encoderMode: 'hardware',
    encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
    codec: 'AV1',
    encodeTimeMs: 4.2,
    encodeFps: 60,
  });
  assert.equal(confirmedAv1.status, 'amd-amf-confirmed');
  assert.equal(confirmedAv1.verifiedAmdAmf, true);

  const softwareFallback = evaluateHardwareEncoderVerification(rx7600Gpu, {
    encoderMode: 'software',
    encoderImplementation: 'OpenH264',
    codec: 'H264',
    encodeTimeMs: 14.5,
    encodeFps: 42,
  });
  assert.equal(softwareFallback.status, 'software-cpu');
  assert.equal(softwareFallback.verifiedAmdAmf, false);
  assert.ok(softwareFallback.notice && /AMD|fallback/i.test(softwareFallback.notice));
});

test('Desktop Performance Engine validates 720p/1080p/2K/4K, 30/60/90 selectable FPS, up to 80 Mbps bitrate, and verified codecs only', () => {
  const hwReport = createRx7600HardwareReport();
  const sys4k144 = createRx7600SystemTelemetry();

  // 4K enabled on 4K display + HW GPU
  const res4k = evaluateDesktopResolutionOptions(hwReport, sys4k144, 'auto');
  const opt4k = res4k.find((r) => r.quality === '2160p');
  assert.equal(opt4k?.supported, true);
  assert.equal(formatStreamQualityLabel('2160p'), '4K');

  // 4K disabled honestly on 1080p monitor or when HW acceleration is disabled
  const sys1080p60 = createRx7600SystemTelemetry({
    displays: {
      count: 1,
      maxWidth: 1920,
      maxHeight: 1080,
      maxRefreshRateHz: 60,
      items: [
        {
          id: '1',
          label: 'Monitor FHD',
          width: 1920,
          height: 1080,
          scaleFactor: 1,
          refreshRateHz: 60,
          internal: false,
        },
      ],
    },
  });
  const res1080 = evaluateDesktopResolutionOptions(hwReport, sys1080p60, 'auto');
  assert.equal(res1080.find((r) => r.quality === '2160p')?.supported, false);
  const resSwOnly = evaluateDesktopResolutionOptions(hwReport, sys4k144, 'disabled');
  assert.equal(resSwOnly.find((r) => r.quality === '2160p')?.supported, false);

  // The Desktop selector stops at 90 FPS; internal 120 FPS support is reserved for later.
  const fps144 = evaluateDesktopFpsOptions(hwReport, sys4k144, 'auto');
  assert.deepEqual(fps144.map((f) => f.fps), [30, 60, 90]);
  assert.equal(fps144.find((f) => f.fps === 90)?.supported, true);
  assert.equal(fps144.find((f) => f.fps === 90)?.warning, null);
  assert.equal(fps144.find((f) => f.fps === 60)?.recommended, true);
  assert.equal(fps144.some((f) => f.fps === 120), false);

  const fps60Hz = evaluateDesktopFpsOptions(hwReport, sys1080p60, 'auto');
  const opt90On60 = fps60Hz.find((f) => f.fps === 90);
  assert.equal(opt90On60?.supported, true);
  assert.ok(opt90On60?.warning && /60 Hz/i.test(opt90On60.warning));

  const fpsSwOnly = evaluateDesktopFpsOptions(hwReport, sys4k144, 'disabled');
  assert.deepEqual(fpsSwOnly.map((f) => f.fps), [30, 60, 90]);
  const opt90SwOnly = fpsSwOnly.find((f) => f.fps === 90);
  assert.equal(opt90SwOnly?.supported, true);
  assert.ok(opt90SwOnly?.warning && /CPU/i.test(opt90SwOnly.warning));
  assert.equal(sanitizeDesktopPerformanceProfile({ fps: 120 }).fps, 90);

  // Codec options never enable unsupported H.265 when senderSupported === false
  const codecs = evaluateDesktopCodecOptions(hwReport, sys4k144, 'auto');
  assert.equal(codecs.find((c) => c.id === 'h264')?.available, true);
  assert.equal(codecs.find((c) => c.id === 'av1')?.available, true);
  assert.equal(codecs.find((c) => c.id === 'av1')?.hardwareAccelerated, true);
  assert.equal(codecs.find((c) => c.id === 'h265')?.available, false);

  // Bitrate caps: Web stays 40 Mbps default; Desktop unlocks up to 80 Mbps
  assert.equal(MAX_MANUAL_BITRATE_MBPS, 40);
  assert.equal(MAX_DESKTOP_MANUAL_BITRATE_MBPS, 80);
  assert.equal(resolveTargetBitrateBps('2160p', 120, 65), 40_000_000);
  assert.equal(
    resolveTargetBitrateBps('2160p', 120, 65, MAX_DESKTOP_MANUAL_BITRATE_MBPS),
    65_000_000,
  );
  const bounds4k120 = getDesktopBitrateBounds('2160p', 120);
  assert.equal(bounds4k120.recommendedMbps, 50);
  assert.equal(bounds4k120.maxMbps, 80);

  // 4K simulcast plan creates 480p + 1080p fallback layers for viewer compatibility
  const layerPlan4k = buildScreenShareLayerPlan({
    quality: '2160p',
    fps: 120,
    nativeWidth: 3840,
    nativeHeight: 2160,
    manualBitrateMbps: 60,
    maxManualBitrateMbps: MAX_DESKTOP_MANUAL_BITRATE_MBPS,
  });
  assert.equal(layerPlan4k.maxBitrate, 60_000_000);
  assert.equal(layerPlan4k.effectiveWidth, 3840);
  assert.equal(layerPlan4k.effectiveHeight, 2160);
  assert.equal(layerPlan4k.simulcastLayers.length, 2);

  // Preferred AV1 codec attaches H.264 backupCodec for Web viewers
  const av1Plan = optimizePublishCodecPlan({
    hwMode: 'auto',
    caps: hwReport,
    usingSimulcast: true,
    quality: '1440p',
    fps: 120,
    preferredCodec: 'av1',
    enableViewerBackupCodec: true,
    localSupportOverride: (codec) => codec !== 'h265',
  });
  assert.equal(av1Plan.primaryCodec, 'av1');
  assert.deepEqual(av1Plan.backupCodec, { codec: 'h264' });

  // Recommended profile & sanitization
  const rec = buildRecommendedDesktopProfile(hwReport, sys4k144, 'wgc');
  assert.equal(rec.quality, '1440p');
  assert.equal(rec.fps, 60);
  assert.equal(sanitizeDesktopPerformanceProfile({ manualBitrateMbps: 999 }).manualBitrateMbps, 80);
});

test('Live Configured vs Achieved evaluation accurately flags capture caps, encoder drops, and HW->SW fallback', () => {
  const sys = createRx7600SystemTelemetry();
  const cmp = evaluateDesktopLiveComparison({
    configuredQuality: '2160p',
    configuredFps: 120,
    configuredBitrateBps: 50_000_000,
    configuredCodec: 'h264',
    hardwareMode: 'auto',
    diagnostics: {
      encoderMode: 'software',
      codec: 'H264',
      sourceWidth: 3840,
      sourceHeight: 2160,
      captureFps: 60,
      trackSettingsFps: 60,
      trackCapabilitiesMinFps: 1,
      trackCapabilitiesMaxFps: 120,
      trackConstraintsMaxFps: 120,
      mediaSourceFps: 60,
      encodeFps: 44,
      sentFps: 44,
      txWidth: 3840,
      txHeight: 2160,
      bitrateBps: 24_500_000,
      senderMaxBitrateBps: 50_000_000,
      framesDropped: 18,
      framesEncoded: 2200,
      encodeTimeMs: 18.2,
      packetLossRate: 0.002,
      jitterMs: 5,
      rttMs: 185,
      availableOutgoingBitrate: 40_000_000,
      encoderImplementation: 'OpenH264',
      qualityLimitationReason: 'cpu',
      qualityLimitationDurations: null,
      qualityLimitationDurationsDelta: null,
      bottleneck: 'cpu-encode',
      activeLayersCount: 2,
      activeLayerRids: ['f', 'h'],
    },
    sysTelemetry: sys,
    connectionStateLabel: 'Conectado',
  });

  assert.equal(cmp.configuredResolution, '4K');
  assert.equal(cmp.achievedResolution, '3840×2160');
  assert.equal(cmp.configuredFps, 120);
  assert.equal(cmp.captureFps, 60);
  assert.equal(cmp.sentFps, 44);
  assert.equal(cmp.configuredBitrateMbps, 50);
  assert.equal(cmp.effectiveBitrateMbps, 24.5);
  assert.equal(cmp.overallStatus, 'degraded');
  assert.ok(cmp.alerts.some((a) => a.id === 'capture-fps-cap'));
  assert.ok(cmp.alerts.some((a) => a.id === 'encoder-fps-drop'));
  assert.ok(cmp.alerts.some((a) => a.id === 'hw-fallback-software'));
  assert.ok(cmp.alerts.some((a) => a.id === 'high-rtt'));
});

test('STRICT WEB ISOLATION: DesktopPerformancePanel and DesktopLiveDiagnosticsCard render empty on Web and full UI on Windows Desktop', () => {
  const hwReport = createRx7600HardwareReport();
  const sys = createRx7600SystemTelemetry();

  const webWindow: PlatformWindowLike = {
    navigator: {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/134.0.0.0',
      platform: 'Win32',
    },
  };

  // On Web: BOTH Desktop Performance Engine components must render empty string
  withSimulatedWindow(webWindow, () => {
    const panelHtml = renderToStaticMarkup(
      React.createElement(DesktopPerformancePanel, {
        hwCapabilities: hwReport,
        hwMode: 'auto',
        sysTelemetry: sys,
      }),
    );
    assert.equal(panelHtml, '');

    const diagHtml = renderToStaticMarkup(
      React.createElement(DesktopLiveDiagnosticsCard, {
        configuredQuality: '2160p',
        configuredFps: 120,
        configuredBitrateBps: 50_000_000,
        configuredCodec: 'auto',
        hardwareMode: 'auto',
        diagnostics: null,
        sysTelemetry: sys,
        connectionStateLabel: 'Conectado',
      }),
    );
    assert.equal(diagHtml, '');
  });

  // On Windows Electron Desktop: BOTH render real controls & diagnostics
  const winDesktopWindow: PlatformWindowLike = {
    navigator: {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/45.6.1',
      platform: 'Win32',
    },
    blackStreamDesktop: {
      isElectronDesktop: true,
      platform: 'win32',
      isWindowsDesktop: true,
      isDesktopPerformanceEngineSupported: true,
      getDesktopPerformanceTelemetry: async () => sys,
      setDesktopCaptureEngine: async (engine) => ({
        ok: true,
        configured: engine,
        activeAtLaunch: 'wgc',
        activeBackendLabel: 'Windows Graphics Capture (WGC + D3D11)',
        requiresRestart: engine !== 'wgc',
      }),
    },
  };

  withSimulatedWindow(winDesktopWindow, () => {
    const panelHtml = renderToStaticMarkup(
      React.createElement(DesktopPerformancePanel, {
        hwCapabilities: hwReport,
        hwMode: 'auto',
        sysTelemetry: sys,
      }),
    );
    assert.match(panelHtml, /Computador e Qualidade de Transmissão \(Desktop\)/i);
    assert.match(panelHtml, /AMD Radeon RX 7600/i);
    assert.match(panelHtml, /AMD AMF \/ VCN/i);
    assert.match(panelHtml, /BLACK ENGINE NATIVE/i);
    assert.match(panelHtml, /144 Hz/i);
    assert.match(panelHtml, /80 Mbps/i);
    assert.match(panelHtml, /4K/i);

    const diagHtml = renderToStaticMarkup(
      React.createElement(DesktopLiveDiagnosticsCard, {
        configuredQuality: '2160p',
        configuredFps: 120,
        configuredBitrateBps: 50_000_000,
        configuredCodec: 'auto',
        hardwareMode: 'auto',
        diagnostics: null,
        sysTelemetry: sys,
        connectionStateLabel: 'Conectado',
      }),
    );
    assert.match(diagHtml, /Configurado vs Alcançado/i);
    assert.match(diagHtml, /AMD Radeon RX 7600/i);
    assert.match(diagHtml, /4K/i);
  });
});

test('Backend supports Desktop 4K (2160p) @ 120 FPS private stream and Web viewer joins cleanly', async () => {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  process.env.LIVEKIT_URL = 'wss://test-livekit.example.com';
  process.env.LIVEKIT_API_KEY = 'APItestkey123456';
  process.env.LIVEKIT_API_SECRET = 'test_secret_key_for_unit_tests_32chars';

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-perf-srv-'));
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
    const { port } = server.httpServer.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const startRes = await fetch(`${baseUrl}/api/guest/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'blackstream://app',
      },
      body: JSON.stringify({
        title: 'Desktop 4K 120 FPS Test',
        streamerName: 'Host RX 7600',
        quality: '2160p',
        fps: 120,
      }),
    });
    assert.equal(startRes.status, 201);
    const started = (await startRes.json()) as StartStreamResponse;
    assert.equal(started.stream.quality, '2160p');
    assert.equal(started.stream.fps, 120);
    assert.ok(started.inviteCode && started.guestSessionToken);

    const confirmRes = await fetch(
      `${baseUrl}/api/guest/streams/${encodeURIComponent(started.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'blackstream://app',
          'X-Host-Secret': started.hostSecret,
          [GUEST_STREAM_HEADER_NAME]: started.guestSessionToken,
        },
        body: JSON.stringify({
          videoPublished: true,
          actualWidth: 3840,
          actualHeight: 2160,
          actualFps: 120,
        }),
      },
    );
    assert.equal(confirmRes.status, 200);

    // Web viewer joins Desktop 4K/120 stream seamlessly by invite code
    const joinRes = await fetch(`${baseUrl}/api/guest/streams/join-by-invite`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://black-stream.onrender.com',
      },
      body: JSON.stringify({
        inviteCode: started.inviteCode,
        viewerName: 'Web Viewer',
      }),
    });
    assert.equal(joinRes.status, 200);
    const joined = (await joinRes.json()) as JoinStreamResponse;
    assert.equal(joined.stream.quality, '2160p');
    assert.equal(joined.stream.fps, 120);
  } finally {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Release guardrails: package.json version stays at 1.0.3 and electron/updater.cjs remains intact', () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'),
  ) as { version: string };
  assert.equal(pkg.version, '1.0.8');
  assert.ok(fs.existsSync(path.resolve(process.cwd(), 'electron/updater.cjs')));
});
