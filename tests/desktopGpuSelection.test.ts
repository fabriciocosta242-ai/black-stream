import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

import {
  DEFAULT_DESKTOP_PERFORMANCE_PROFILE,
  evaluateDesktopGpuOptions,
  evaluateDesktopLiveComparison,
  resolveDesktopCodecForActiveGpu,
  resolveDesktopEffectiveGpuInfo,
  resolveEffectiveDesktopHardwareMode,
  sanitizeDesktopPerformanceProfile,
} from '../src/lib/desktopPerformanceEngine';
import type {
  DesktopSystemTelemetryPayload,
} from '../src/lib/overlayHotkey';
import type {
  HardwareCapabilitiesReport,
  LiveEncoderDiagnostics,
} from '../src/lib/hardwareAcceleration';

const require = createRequire(import.meta.url);
const perfTelemetry = require('../electron/performanceTelemetry.cjs');

function makeHybridRtx3050NativeProbe() {
  return {
    nativeModuleLoaded: true,
    dxgiReady: true,
    d3d11Ready: true,
    d3d11FeatureLevel: '11.1',
    mediaFoundationReady: true,
    adapters: [
      {
        adapterIndex: 0,
        name: 'Intel(R) UHD Graphics 770',
        vendorId: 0x8086,
        deviceId: 0xa780,
        dedicatedVideoMemoryMb: 128,
        sharedSystemMemoryMb: 8192,
        vramUsageMb: 96,
        vramBudgetMb: 4096,
        isSoftware: false,
        d3d11Ready: true,
        d3d11FeatureLevel: '11.1',
        attachedDisplayCount: 1,
      },
      {
        adapterIndex: 1,
        name: 'NVIDIA GeForce RTX 3050 6GB',
        vendorId: 0x10de,
        deviceId: 0x2584,
        dedicatedVideoMemoryMb: 6144,
        sharedSystemMemoryMb: 8192,
        vramUsageMb: 1420,
        vramBudgetMb: 5400,
        isSoftware: false,
        d3d11Ready: true,
        d3d11FeatureLevel: '11.1',
        attachedDisplayCount: 0,
      },
      {
        adapterIndex: 2,
        name: 'Microsoft Basic Render Driver',
        vendorId: 0x1414,
        deviceId: 0x008c,
        dedicatedVideoMemoryMb: 0,
        sharedSystemMemoryMb: 8192,
        isSoftware: true,
        d3d11Ready: false,
        d3d11FeatureLevel: 'unknown',
        attachedDisplayCount: 0,
      },
    ],
    displays: [
      {
        deviceName: '\\\\.\\DISPLAY1',
        adapterIndex: 0,
        adapterName: 'Intel(R) UHD Graphics 770',
        adapterVendorId: 0x8086,
        width: 1920,
        height: 1080,
        refreshRateHz: 144,
        attachedToDesktop: true,
      },
    ],
    hardwareEncoders: {
      h264: {
        available: true,
        count: 2,
        vendors: ['nvidia', 'intel'],
        names: [
          'NVIDIA H.264 Encoder MFT',
          'Intel Quick Sync Video H.264 Encoder MFT',
        ],
      },
      hevc: {
        available: true,
        count: 2,
        vendors: ['nvidia', 'intel'],
        names: [
          'NVIDIA HEVC Encoder MFT',
          'Intel Quick Sync Video HEVC Encoder MFT',
        ],
      },
      av1: { available: false, count: 0, vendors: [], names: [] },
      vp9: {
        available: true,
        count: 1,
        vendors: ['intel'],
        names: ['Intel Quick Sync Video VP9 Encoder MFT'],
      },
    },
    hardwareDecoders: {
      h264: { available: true, count: 2, vendors: ['nvidia', 'intel'], names: [] },
      hevc: { available: true, count: 2, vendors: ['nvidia', 'intel'], names: [] },
      av1: { available: true, count: 2, vendors: ['nvidia', 'intel'], names: [] },
      vp9: { available: true, count: 2, vendors: ['nvidia', 'intel'], names: [] },
    },
  };
}

function makeTelemetryPayload(gpuMerged: any): DesktopSystemTelemetryPayload {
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
    cpu: {
      model: '13th Gen Intel(R) Core(TM) i5-13400',
      cores: 16,
      appCpuPercent: 11.4,
      gpuProcessCpuPercent: 3.2,
      browserProcessCpuPercent: 2.1,
      rendererProcessCpuPercent: 6.1,
      memoryWorkingSetMb: 420,
      totalMemoryGb: 16,
      freeMemoryGb: 9.2,
    },
    gpu: gpuMerged,
    displays: {
      count: 1,
      maxWidth: 1920,
      maxHeight: 1080,
      maxRefreshRateHz: 144,
      items: [
        {
          id: '1',
          label: 'Monitor 1',
          width: 1920,
          height: 1080,
          scaleFactor: 1,
          refreshRateHz: 144,
          internal: false,
        },
      ],
    },
  };
}

function makeHwReport(vendor: 'NVIDIA' | 'AMD' | 'Intel' | null, renderer: string): HardwareCapabilitiesReport {
  return {
    detectedAt: Date.now(),
    gpu: {
      vendor,
      renderer,
      rawVendor: vendor,
      isSoftwareRenderer: false,
      source: 'webgl',
    },
    availableSenderCodecs: ['H.264', 'VP9', 'AV1', 'VP8'],
    availableReceiverCodecs: ['H.264', 'VP9', 'AV1', 'VP8'],
    codecs: [
      {
        codec: 'h264',
        label: 'H.264',
        senderSupported: true,
        receiverSupported: true,
        encodeSupported: true,
        encodeSmooth: true,
        encodePowerEfficient: true,
        decodeSupported: true,
        decodePowerEfficient: true,
        encode120FpsSupported: true,
        encode1440pSupported: true,
        encode2160pSupported: true,
      },
      {
        codec: 'vp9',
        label: 'VP9',
        senderSupported: true,
        receiverSupported: true,
        encodeSupported: true,
        encodeSmooth: true,
        encodePowerEfficient: vendor === 'Intel',
        decodeSupported: true,
        decodePowerEfficient: true,
        encode120FpsSupported: false,
        encode1440pSupported: true,
        encode2160pSupported: false,
      },
      {
        codec: 'av1',
        label: 'AV1',
        senderSupported: true,
        receiverSupported: true,
        encodeSupported: vendor === 'AMD',
        encodeSmooth: vendor === 'AMD',
        encodePowerEfficient: vendor === 'AMD',
        decodeSupported: true,
        decodePowerEfficient: true,
        encode120FpsSupported: false,
        encode1440pSupported: vendor === 'AMD',
        encode2160pSupported: vendor === 'AMD',
      },
    ],
    encodeHardwareSupported: true,
    decodeHardwareSupported: true,
    preferredHardwareCodec: 'h264',
    encode1440pSupported: true,
    encode2160pSupported: true,
  };
}

function makeLiveDiagnostics(overrides: Partial<LiveEncoderDiagnostics>): LiveEncoderDiagnostics {
  return {
    encoderMode: 'hardware',
    codec: 'H264',
    sourceWidth: 1920,
    sourceHeight: 1080,
    captureFps: 60,
    trackSettingsFps: 60,
    trackCapabilitiesMinFps: 1,
    trackCapabilitiesMaxFps: 144,
    trackConstraintsMaxFps: 60,
    mediaSourceFps: 60,
    encodeFps: 60,
    sentFps: 60,
    txWidth: 1920,
    txHeight: 1080,
    bitrateBps: 9_000_000,
    senderMaxBitrateBps: 10_000_000,
    framesDropped: 0,
    framesEncoded: 3600,
    encodeTimeMs: 3.5,
    packetLossRate: 0,
    jitterMs: 2,
    rttMs: 18,
    availableOutgoingBitrate: 30_000_000,
    encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
    qualityLimitationReason: 'none',
    qualityLimitationDurations: null,
    qualityLimitationDurationsDelta: null,
    bottleneck: 'none',
    activeLayersCount: 1,
    activeLayerRids: ['f'],
    ...overrides,
  };
}

test('Hybrid Intel 13th-gen + NVIDIA RTX 3050 6 GB: detects both GPUs, real encode/decode caps, and prioritizes RTX 3050 in Auto mode', () => {
  const electronGpuInfo = {
    gpuDevice: [
      { vendorId: 0x8086, deviceId: 0xa780, description: 'Intel(R) UHD Graphics 770', active: false },
      { vendorId: 0x10de, deviceId: 0x2584, description: 'NVIDIA GeForce RTX 3050 6GB', active: true, driverVersion: '566.14' },
    ],
    auxAttributes: {
      glRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 6GB Direct3D11 vs_5_0 ps_5_0, D3D11)',
      glVendor: 'Google Inc. (NVIDIA)',
    },
  };
  const parsed = perfTelemetry.parseGpuTelemetry(
    electronGpuInfo,
    { video_encode: 'enabled', video_decode: 'enabled' },
    {
      gpuPreference: 'auto',
      activePreferenceAtLaunch: 'auto',
      launchSwitchesApplied: ['--use-angle=d3d11', '--force_high_performance_gpu'],
    },
  );
  const merged = perfTelemetry.mergeNativeVideoHardwareTelemetry(
    parsed,
    makeHybridRtx3050NativeProbe(),
    {
      gpuPreference: 'auto',
      activePreferenceAtLaunch: 'auto',
      launchSwitchesApplied: ['--use-angle=d3d11', '--force_high_performance_gpu'],
    },
  );

  // Detects both dedicated and integrated GPUs (excluding software Basic Render Driver from gpuCount)
  assert.equal(merged.gpuCount, 2);
  assert.equal(merged.selection.hasHybridMultiGpu, true);
  assert.equal(merged.selection.effectiveTargetMode, 'dedicated');
  assert.equal(merged.selection.selectedGpuName, 'NVIDIA GeForce RTX 3050 6GB');
  assert.equal(merged.selection.selectedEncoderFamily, 'NVIDIA NVENC');
  assert.equal(merged.selection.activeElectronGpuName, 'NVIDIA GeForce RTX 3050 6GB');
  assert.equal(merged.selection.captureGpuName, 'Intel(R) UHD Graphics 770');
  assert.equal(merged.selection.gpuMismatchDetected, false);
  assert.equal(merged.selection.requiresRestart, false);

  // Per-GPU encode/decode capability verification
  const rtx = merged.adapters.find((a: any) => a.vendor === 'nvidia');
  const intel = merged.adapters.find((a: any) => a.vendor === 'intel');
  assert.ok(rtx && intel);
  assert.equal(rtx.kind, 'dedicated');
  assert.equal(rtx.vramMb, 6144);
  assert.equal(rtx.vramUsageMb, 1420);
  assert.equal(rtx.encodeCapabilities.h264, true);
  assert.equal(rtx.encodeCapabilities.hevc, true);
  assert.equal(rtx.encodeCapabilities.av1, false); // Ampere RTX 3050 does NOT encode AV1
  assert.equal(rtx.encodeCapabilities.vp9, false); // NVENC does NOT encode VP9
  assert.equal(rtx.decodeCapabilities.av1, true); // Ampere DOES decode AV1

  assert.equal(intel.kind, 'integrated');
  assert.equal(intel.encoderFamily, 'Intel Quick Sync');
  assert.equal(intel.encodeCapabilities.h264, true);
  assert.equal(intel.encodeCapabilities.vp9, true);

  // Launch config emits safe high-performance GPU + D3D11 ANGLE switches (never --ignore-gpu-blocklist)
  const summary = perfTelemetry.extractLastGpuSummary(merged);
  const launchCfg = perfTelemetry.buildWindowsGpuLaunchConfig({
    captureEngine: 'wgc',
    gpuPreference: 'auto',
    lastGpuSummary: summary,
  });
  assert.equal(launchCfg.effectiveTargetMode, 'dedicated');
  assert.ok(launchCfg.switchLabels.includes('--force_high_performance_gpu'));
  assert.ok(launchCfg.switchLabels.includes('--use-angle=d3d11'));
  assert.ok(!launchCfg.switchLabels.some((s: string) => s.includes('ignore-gpu-blocklist')));

  // Streaming engine picks H.264 for RTX 3050 on BOTH LiveKit and P2P
  const payload = makeTelemetryPayload(merged);
  const hwReport = makeHwReport('NVIDIA', 'NVIDIA GeForce RTX 3050 6GB');
  const livekitCodec = resolveDesktopCodecForActiveGpu({
    preferredCodec: 'auto',
    gpuPreference: 'auto',
    sysTelemetry: payload,
    hwReport,
    transport: 'livekit',
  });
  const p2pCodec = resolveDesktopCodecForActiveGpu({
    preferredCodec: 'auto',
    gpuPreference: 'auto',
    sysTelemetry: payload,
    hwReport,
    transport: 'p2p',
  });
  assert.equal(livekitCodec.effectiveCodec, 'h264');
  assert.equal(livekitCodec.forcedSoftware, false);
  assert.equal(p2pCodec.p2pPrimaryCodec, 'h264');

  // Effective GPU info recovers RTX 3050 even if WebGL masked the renderer string
  const resolvedGpu = resolveDesktopEffectiveGpuInfo(
    { vendor: null, renderer: 'ANGLE (Generic)', rawVendor: null, isSoftwareRenderer: false, source: 'webgl' },
    payload,
    'auto',
  );
  assert.equal(resolvedGpu?.vendor, 'NVIDIA');
  assert.match(resolvedGpu?.renderer || '', /RTX 3050/i);

  // UI options: all 4 modes enabled & compatible on hybrid Intel + RTX 3050
  const gpuOptions = evaluateDesktopGpuOptions(payload);
  assert.equal(gpuOptions.length, 4);
  assert.equal(gpuOptions.find((o) => o.id === 'dedicated')?.compatible, true);
  assert.equal(gpuOptions.find((o) => o.id === 'integrated')?.compatible, true);
  assert.equal(gpuOptions.find((o) => o.id === 'cpu')?.available, true);
});

test('Hybrid Intel 13th-gen + RTX 3050 6 GB: detects Electron active-GPU mismatch & WebRTC software fallback clearly', () => {
  // Simulate pre-fix / Optimus launch where Electron started on Intel iGPU instead of RTX 3050
  const electronGpuInfo = {
    gpuDevice: [
      { vendorId: 0x8086, deviceId: 0xa780, description: 'Intel(R) UHD Graphics 770', active: true },
      { vendorId: 0x10de, deviceId: 0x2584, description: 'NVIDIA GeForce RTX 3050 6GB', active: false },
    ],
    auxAttributes: {
      glRenderer: 'ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    },
  };
  const parsed = perfTelemetry.parseGpuTelemetry(
    electronGpuInfo,
    { video_encode: 'enabled', video_decode: 'enabled' },
    {
      gpuPreference: 'dedicated',
      activePreferenceAtLaunch: 'auto',
      launchSwitchesApplied: ['--use-angle=d3d11'],
    },
  );
  const merged = perfTelemetry.mergeNativeVideoHardwareTelemetry(
    parsed,
    makeHybridRtx3050NativeProbe(),
    {
      gpuPreference: 'dedicated',
      activePreferenceAtLaunch: 'auto',
      launchSwitchesApplied: ['--use-angle=d3d11'],
    },
  );

  assert.equal(merged.selection.selectedGpuName, 'NVIDIA GeForce RTX 3050 6GB');
  assert.equal(merged.selection.activeElectronGpuName, 'Intel(R) UHD Graphics 770');
  assert.equal(merged.selection.gpuMismatchDetected, true);
  assert.equal(merged.selection.requiresRestart, true);

  const payload = makeTelemetryPayload(merged);
  const swDiagnostics = makeLiveDiagnostics({
    codec: 'H264',
    encoderImplementation: 'OpenH264',
    encoderMode: 'software',
    encodeFps: 54,
    encodeTimeMs: 14.2,
    sentFps: 54,
    bitrateBps: 7_800_000,
    rttMs: 22,
    qualityLimitationReason: 'cpu',
    framesDropped: 12,
    bottleneck: 'cpu-encode',
  });

  const comparison = evaluateDesktopLiveComparison({
    configuredQuality: '1080p',
    configuredFps: 60,
    configuredBitrateBps: 9_000_000,
    configuredCodec: 'auto',
    hardwareMode: 'enabled',
    gpuPreference: 'dedicated',
    diagnostics: swDiagnostics,
    sysTelemetry: payload,
    connectionStateLabel: 'Ao vivo (LiveKit)',
  });

  assert.equal(comparison.gpuMismatchDetected, true);
  assert.equal(comparison.softwareFallbackActive, true);
  assert.equal(comparison.selectedGpuLabel, 'NVIDIA GeForce RTX 3050 6GB');
  assert.equal(comparison.activeElectronGpuLabel, 'Intel(R) UHD Graphics 770');
  assert.equal(comparison.captureGpuLabel, 'Intel(R) UHD Graphics 770');
  assert.equal(comparison.encodeFps, 54);
  assert.equal(comparison.encodeTimeMs, 14.2);
  assert.match(comparison.softwareFallbackReason || '', /diverge da GPU ativa/i);
  assert.ok(comparison.alerts.some((a) => a.id === 'gpu-adapter-mismatch'));
  assert.ok(comparison.alerts.some((a) => a.id === 'hw-fallback-software'));
});

test('Hybrid PC user choice: Integrated mode emits --force_low_power_gpu and CPU mode disables HW encode cleanly', () => {
  const summary = {
    hasDedicatedGpu: true,
    dedicatedSupportsHwEncode: true,
    hasIntegratedGpu: true,
    integratedSupportsHwEncode: true,
    dedicatedGpuName: 'NVIDIA GeForce RTX 3050 6GB',
    integratedGpuName: 'Intel(R) UHD Graphics 770',
  };

  const integratedLaunch = perfTelemetry.buildWindowsGpuLaunchConfig({
    captureEngine: 'wgc',
    gpuPreference: 'integrated',
    lastGpuSummary: summary,
  });
  assert.equal(integratedLaunch.effectiveTargetMode, 'integrated');
  assert.ok(integratedLaunch.switchLabels.includes('--force_low_power_gpu'));
  assert.ok(!integratedLaunch.switchLabels.includes('--force_high_performance_gpu'));

  const cpuLaunch = perfTelemetry.buildWindowsGpuLaunchConfig({
    captureEngine: 'wgc',
    gpuPreference: 'cpu',
    lastGpuSummary: summary,
  });
  assert.equal(cpuLaunch.effectiveTargetMode, 'cpu');
  assert.deepEqual(cpuLaunch.switchLabels, ['--disable-accelerated-video-encode']);

  assert.equal(resolveEffectiveDesktopHardwareMode('cpu', 'auto'), 'disabled');
  assert.equal(resolveEffectiveDesktopHardwareMode('dedicated', 'auto'), 'enabled');
  assert.equal(resolveEffectiveDesktopHardwareMode('integrated', 'auto'), 'enabled');

  const cpuCodec = resolveDesktopCodecForActiveGpu({
    preferredCodec: 'h264',
    gpuPreference: 'cpu',
    sysTelemetry: null,
    hwReport: null,
    transport: 'p2p',
  });
  assert.equal(cpuCodec.forcedSoftware, true);
  assert.equal(cpuCodec.p2pPrimaryCodec, 'vp8');

  const sanitized = sanitizeDesktopPerformanceProfile({
    ...DEFAULT_DESKTOP_PERFORMANCE_PROFILE,
    gpuPreference: 'cpu',
    hardwareAcceleration: 'auto',
  });
  assert.equal(sanitized.gpuPreference, 'cpu');
  assert.equal(sanitized.hardwareAcceleration, 'disabled');
});

test('Integrated-only PC (Intel UHD / Iris Xe): never forces dedicated GPU and marks dedicated option unavailable honestly', () => {
  const electronGpuInfo = {
    gpuDevice: [
      { vendorId: 0x8086, deviceId: 0x9a49, description: 'Intel(R) Iris(R) Xe Graphics', active: true },
    ],
    auxAttributes: {
      glRenderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)',
    },
  };
  const nativeProbe = {
    nativeModuleLoaded: true,
    dxgiReady: true,
    d3d11Ready: true,
    d3d11FeatureLevel: '11.1',
    mediaFoundationReady: true,
    adapters: [
      {
        adapterIndex: 0,
        name: 'Intel(R) Iris(R) Xe Graphics',
        vendorId: 0x8086,
        deviceId: 0x9a49,
        dedicatedVideoMemoryMb: 128,
        vramUsageMb: 210,
        vramBudgetMb: 3800,
        isSoftware: false,
        d3d11Ready: true,
        d3d11FeatureLevel: '11.1',
        attachedDisplayCount: 1,
      },
    ],
    displays: [
      {
        deviceName: '\\\\.\\DISPLAY1',
        adapterIndex: 0,
        adapterName: 'Intel(R) Iris(R) Xe Graphics',
        adapterVendorId: 0x8086,
        width: 1920,
        height: 1080,
        refreshRateHz: 60,
        attachedToDesktop: true,
      },
    ],
    hardwareEncoders: {
      h264: { available: true, count: 1, vendors: ['intel'], names: ['Intel Quick Sync Video H.264 Encoder MFT'] },
      hevc: { available: true, count: 1, vendors: ['intel'], names: ['Intel Quick Sync Video HEVC Encoder MFT'] },
      av1: { available: false, count: 0, vendors: [], names: [] },
      vp9: { available: true, count: 1, vendors: ['intel'], names: ['Intel Quick Sync Video VP9 Encoder MFT'] },
    },
    hardwareDecoders: {
      h264: { available: true, count: 1, vendors: ['intel'], names: [] },
      hevc: { available: true, count: 1, vendors: ['intel'], names: [] },
      av1: { available: true, count: 1, vendors: ['intel'], names: [] },
      vp9: { available: true, count: 1, vendors: ['intel'], names: [] },
    },
  };

  const parsed = perfTelemetry.parseGpuTelemetry(
    electronGpuInfo,
    { video_encode: 'enabled', video_decode: 'enabled' },
    { gpuPreference: 'auto', activePreferenceAtLaunch: 'auto' },
  );
  const merged = perfTelemetry.mergeNativeVideoHardwareTelemetry(parsed, nativeProbe, {
    gpuPreference: 'auto',
    activePreferenceAtLaunch: 'auto',
  });

  assert.equal(merged.selection.hasHybridMultiGpu, false);
  assert.equal(merged.selection.dedicatedGpuAvailable, false);
  assert.equal(merged.selection.integratedGpuCompatible, true);
  assert.equal(merged.selection.effectiveTargetMode, 'integrated');
  assert.equal(merged.selection.selectedGpuName, 'Intel(R) Iris(R) Xe Graphics');
  assert.equal(merged.selection.selectedEncoderFamily, 'Intel Quick Sync');
  assert.equal(merged.selection.gpuMismatchDetected, false);

  const summary = perfTelemetry.extractLastGpuSummary(merged);
  const launchCfg = perfTelemetry.buildWindowsGpuLaunchConfig({
    captureEngine: 'wgc',
    gpuPreference: 'auto',
    lastGpuSummary: summary,
  });
  assert.equal(launchCfg.effectiveTargetMode, 'integrated');
  assert.ok(!launchCfg.switchLabels.includes('--force_high_performance_gpu'));

  const options = evaluateDesktopGpuOptions(makeTelemetryPayload(merged));
  const dedicatedOpt = options.find((o) => o.id === 'dedicated');
  const integratedOpt = options.find((o) => o.id === 'integrated');
  assert.equal(dedicatedOpt?.available, false);
  assert.equal(dedicatedOpt?.compatible, false);
  assert.match(dedicatedOpt?.unavailableReason || '', /apenas GPU integrada/i);
  assert.equal(integratedOpt?.available, true);
  assert.equal(integratedOpt?.compatible, true);
});

test('Encode-less dedicated GPU (NVIDIA GT 1030 / AMD RX 6400) + Intel QSV: never forces NVENC/AMF and safely prioritizes compatible iGPU', () => {
  assert.ok(perfTelemetry.detectEncodeLessGpuReason('nvidia', 'NVIDIA GeForce GT 1030'));
  assert.ok(perfTelemetry.detectEncodeLessGpuReason('amd', 'AMD Radeon RX 6400'));
  assert.equal(perfTelemetry.detectEncodeLessGpuReason('nvidia', 'NVIDIA GeForce RTX 3050 6GB'), null);
  assert.equal(perfTelemetry.detectEncodeLessGpuReason('amd', 'AMD Radeon RX 7600'), null);

  const electronGpuInfo = {
    gpuDevice: [
      { vendorId: 0x8086, deviceId: 0xa780, description: 'Intel(R) UHD Graphics 770', active: true },
      { vendorId: 0x10de, deviceId: 0x1d01, description: 'NVIDIA GeForce GT 1030', active: false },
    ],
    auxAttributes: {
      glRenderer: 'ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)',
    },
  };
  const parsed = perfTelemetry.parseGpuTelemetry(
    electronGpuInfo,
    { video_encode: 'enabled', video_decode: 'enabled' },
    { gpuPreference: 'auto', activePreferenceAtLaunch: 'auto' },
  );

  assert.equal(parsed.selection.dedicatedGpuAvailable, true);
  assert.equal(parsed.selection.dedicatedGpuCompatible, false);
  assert.equal(parsed.selection.integratedGpuCompatible, true);
  assert.equal(parsed.selection.effectiveTargetMode, 'integrated');
  assert.equal(parsed.selection.selectedGpuName, 'Intel(R) UHD Graphics 770');
  assert.match(parsed.selection.fallbackReason || '', /GT 1030/i);

  const summary = perfTelemetry.extractLastGpuSummary(parsed);
  const launchCfg = perfTelemetry.buildWindowsGpuLaunchConfig({
    captureEngine: 'wgc',
    gpuPreference: 'auto',
    lastGpuSummary: summary,
  });
  assert.equal(launchCfg.effectiveTargetMode, 'integrated');
  assert.ok(launchCfg.switchLabels.includes('--force_low_power_gpu'));
  assert.ok(!launchCfg.switchLabels.includes('--force_high_performance_gpu'));
});

test('Mixed SimulcastEncoderAdapter + OpenH264 on RTX 3050 is flagged honestly with real VRAM & encode FPS diagnostics', () => {
  const electronGpuInfo = {
    gpuDevice: [
      { vendorId: 0x10de, deviceId: 0x2584, description: 'NVIDIA GeForce RTX 3050 6GB', active: true },
    ],
    auxAttributes: {
      glRenderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 6GB Direct3D11 vs_5_0 ps_5_0, D3D11)',
    },
  };
  const parsed = perfTelemetry.parseGpuTelemetry(
    electronGpuInfo,
    { video_encode: 'enabled', video_decode: 'enabled' },
    { gpuPreference: 'auto', activePreferenceAtLaunch: 'auto' },
  );
  const merged = perfTelemetry.mergeNativeVideoHardwareTelemetry(
    parsed,
    makeHybridRtx3050NativeProbe(),
    { gpuPreference: 'auto', activePreferenceAtLaunch: 'auto' },
  );
  const payload = makeTelemetryPayload(merged);

  const comparison = evaluateDesktopLiveComparison({
    configuredQuality: '1080p',
    configuredFps: 60,
    configuredBitrateBps: 10_000_000,
    configuredCodec: 'h264',
    hardwareMode: 'auto',
    gpuPreference: 'auto',
    diagnostics: makeLiveDiagnostics({
      codec: 'H264',
      encoderImplementation: 'SimulcastEncoderAdapter (MediaFoundationVideoEncodeAccelerator, OpenH264)',
      encoderMode: 'hardware',
      encodeFps: 59,
      encodeTimeMs: 4.8,
      sentFps: 59,
      bitrateBps: 9_800_000,
    }),
    sysTelemetry: payload,
    connectionStateLabel: 'Ao vivo (LiveKit)',
  });

  assert.equal(comparison.softwareFallbackActive, true);
  assert.match(comparison.encoderModeLabel, /Híbrido/i);
  assert.match(comparison.gpuUsageLabel, /VRAM 1420\/5400 MB/i);
  assert.equal(comparison.vramUsageMb, 1420);
  assert.equal(comparison.vramBudgetMb, 5400);
  assert.ok(comparison.alerts.some((a) => a.id === 'hw-fallback-software'));
});

test('Persistence round-trip preserves gpuPreference + lastGpuSummary + captureEngine without breaking existing config', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-gpu-pref-'));
  const cfgPath = perfTelemetry.resolveDesktopPerformanceConfigPath(tmpDir);
  try {
    const saved = perfTelemetry.saveDesktopPerformanceConfig(cfgPath, {
      captureEngine: 'wgc',
      gpuPreference: 'dedicated',
      lastGpuSummary: {
        hasDedicatedGpu: true,
        dedicatedSupportsHwEncode: true,
        hasIntegratedGpu: true,
        integratedSupportsHwEncode: true,
        dedicatedGpuName: 'NVIDIA GeForce RTX 3050 6GB',
        integratedGpuName: 'Intel(R) UHD Graphics 770',
      },
    });
    assert.equal(saved.gpuPreference, 'dedicated');

    const loaded = perfTelemetry.loadDesktopPerformanceConfig(cfgPath);
    assert.equal(loaded.captureEngine, 'wgc');
    assert.equal(loaded.gpuPreference, 'dedicated');
    assert.equal(loaded.lastGpuSummary?.dedicatedGpuName, 'NVIDIA GeForce RTX 3050 6GB');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Scope guard: version 1.0.3 preserved, Electron/Preload IPC wired, native WASAPI untouched, GPU UI Desktop-gated', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
  assert.equal(pkg.version, '1.0.3');

  const mainSrc = fs.readFileSync(path.resolve('electron/main.cjs'), 'utf8');
  assert.ok(mainSrc.includes('buildWindowsGpuLaunchConfig'));
  assert.ok(mainSrc.includes('blackstream:set-desktop-gpu-preference'));
  assert.ok(mainSrc.includes('blackstream:relaunch-desktop-app'));

  const preloadSrc = fs.readFileSync(path.resolve('electron/preload.cjs'), 'utf8');
  assert.ok(preloadSrc.includes('setDesktopGpuPreference'));
  assert.ok(preloadSrc.includes('relaunchDesktopApp'));

  const panelSrc = fs.readFileSync(path.resolve('src/components/DesktopPerformancePanel.tsx'), 'utf8');
  assert.ok(panelSrc.includes('Seleção de GPU para Codificação'));
  assert.ok(panelSrc.includes('Reiniciar para aplicar GPU'));

  const broadcastSrc = fs.readFileSync(path.resolve('src/views/BroadcastView.tsx'), 'utf8');
  assert.ok(broadcastSrc.includes('supportsDesktopPerformanceEngine'));
  assert.ok(broadcastSrc.includes('resolveDesktopCodecForActiveGpu'));

  const nativeCpp = fs.readFileSync(path.resolve('native/windows-video-accel/src/addon.cpp'), 'utf8');
  assert.ok(nativeCpp.includes('QueryVideoMemoryInfo'));
  assert.ok(nativeCpp.includes('vramUsageMb'));
  assert.ok(nativeCpp.includes('attachedDisplayCount'));
  assert.ok(nativeCpp.includes('MFT_ENUM_HARDWARE_URL_Attribute'));

  assert.ok(fs.existsSync(path.resolve('native/windows-wasapi-loopback/src/addon.cpp')));
});
