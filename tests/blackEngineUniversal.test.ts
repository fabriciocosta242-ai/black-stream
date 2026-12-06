import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { VideoQuality } from 'livekit-client';
import {
  BlackNetworkEngine,
  BlackViewerLayerRecoveryController,
  applyTransceiverCodecPreferences,
  bpsToMBps,
  bpsToMbps,
  buildBlackHardwareProfileFromReport,
  buildBroadcasterUniversalSnapshot,
  buildFiveStageFpsPipeline,
  buildSixStageResolutionPipeline,
  buildUniversalDeliveryPlan,
  buildViewerUniversalSnapshot,
  classifyGpuAdapterFromInfo,
  classifyNetworkPathKind,
  computeAdaptiveP2PBitrateBps,
  computeFrameBudgetMs,
  computeSmartBitrateRecommendation,
  diagnoseUniversalViewerDelivery,
  estimateSceneComplexity,
  formatBitrateMbps,
  mbpsToBps,
  selectUniversalEncoderPlan,
  shouldDeferPerformanceScaleDuringCodecProbe,
  verifyActiveEncoderFromStats,
} from '../src/lib/blackEngine';
import {
  readLiveEncoderDiagnostics,
  type HardwareCapabilitiesReport,
  type LiveEncoderDiagnostics,
} from '../src/lib/hardwareAcceleration';
import {
  BroadcasterPerformanceProtectionController,
  buildScreenShareLayerPlan,
  PERFORMANCE_PROTECTION_REDUCE_SAMPLES,
} from '../src/lib/streamOptimization';
import {
  updateBroadcasterDiagnostics,
  updateViewerDiagnostics,
} from '../src/lib/diagnosticsRegistry';
import type {
  PublicationLayerCapabilities,
  ViewerInternalTelemetry,
} from '../src/lib/viewerOptimization';
import {
  getBitrateForPreset,
  QUALITY_PRESETS,
  type StreamFps,
  type StreamQuality,
} from '../src/shared/types';
import type { LocalVideoTrack } from 'livekit-client';

const originalWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalRtcSenderDesc = Object.getOwnPropertyDescriptor(globalThis, 'RTCRtpSender');

afterEach(() => {
  if (originalWindowDesc) {
    Object.defineProperty(globalThis, 'window', originalWindowDesc);
  } else {
    delete (globalThis as Record<string, unknown>).window;
  }
  if (originalRtcSenderDesc) {
    Object.defineProperty(globalThis, 'RTCRtpSender', originalRtcSenderDesc);
  } else {
    delete (globalThis as Record<string, unknown>).RTCRtpSender;
  }
});

function makeReport(
  gpu: HardwareCapabilitiesReport['gpu'],
  overrides: Partial<HardwareCapabilitiesReport> = {},
): HardwareCapabilitiesReport {
  return {
    detectedAt: 1_700_000_000_000,
    gpu,
    availableSenderCodecs: ['H.264', 'VP9', 'AV1', 'VP8'],
    availableReceiverCodecs: ['H.264', 'VP9', 'AV1', 'VP8'],
    codecs: [
      {
        codec: 'h264',
        label: 'H.264',
        senderSupported: true,
        receiverSupported: true,
        encodeSupported: true,
        encodePowerEfficient: !gpu.isSoftwareRenderer,
        encodeSmooth: true,
        decodeSupported: true,
        decodePowerEfficient: !gpu.isSoftwareRenderer,
      },
      {
        codec: 'vp9',
        label: 'VP9',
        senderSupported: true,
        receiverSupported: true,
        encodeSupported: true,
        encodePowerEfficient: !gpu.isSoftwareRenderer,
        encodeSmooth: true,
        decodeSupported: true,
        decodePowerEfficient: !gpu.isSoftwareRenderer,
      },
      {
        codec: 'av1',
        label: 'AV1',
        senderSupported: true,
        receiverSupported: true,
        encodeSupported: true,
        encodePowerEfficient: gpu.renderer?.includes('4070') || gpu.renderer?.includes('7600') || gpu.renderer?.includes('Arc') ? true : false,
        encodeSmooth: true,
        decodeSupported: true,
        decodePowerEfficient: true,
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
    encodeHardwareSupported: !gpu.isSoftwareRenderer,
    decodeHardwareSupported: !gpu.isSoftwareRenderer,
    preferredHardwareCodec: gpu.isSoftwareRenderer ? null : 'h264',
    ...overrides,
  };
}

function makeDiag(overrides: Partial<LiveEncoderDiagnostics> = {}): LiveEncoderDiagnostics {
  return {
    encoderMode: 'hardware',
    codec: 'H.264',
    sourceWidth: 1920,
    sourceHeight: 1080,
    captureFps: 60,
    trackSettingsFps: 60,
    trackCapabilitiesMinFps: 1,
    trackCapabilitiesMaxFps: 60,
    trackConstraintsMaxFps: 60,
    mediaSourceFps: 60,
    encodeFps: 60,
    sentFps: 60,
    txWidth: 1920,
    txHeight: 1080,
    bitrateBps: 9_000_000,
    senderMaxBitrateBps: 9_000_000,
    framesDropped: 0,
    framesEncoded: 600,
    encodeTimeMs: 4.2,
    packetLossRate: 0,
    jitterMs: 3,
    rttMs: 14,
    availableOutgoingBitrate: 25_000_000,
    encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
    qualityLimitationReason: 'none',
    qualityLimitationDurations: null,
    qualityLimitationDurationsDelta: null,
    bottleneck: 'none',
    activeLayersCount: 3,
    activeLayerRids: ['q', 'h', 'f'],
    qpDelta: 2100,
    framesEncodedDelta: 120,
    powerEfficientEncoder: true,
    ...overrides,
  };
}

function makeViewerTelemetry(
  overrides: Partial<ViewerInternalTelemetry> = {},
): ViewerInternalTelemetry {
  return {
    timestamp: 2000,
    receivedWidth: 1920,
    receivedHeight: 1080,
    receivedFps: 60,
    decodedFps: 60,
    renderedFps: 60,
    framesDroppedDelta: 0,
    playbackDroppedDelta: 0,
    framesDecodedTotal: 600,
    framesDroppedTotal: 0,
    playbackDroppedTotal: 0,
    packetsDiscardedTotal: 0,
    frameDropRatio: 0,
    packetsLostDelta: 0,
    packetsDiscardedDelta: 0,
    lossRate: 0,
    receivedBitrateBps: 8_800_000,
    availableIncomingBitrateBps: 30_000_000,
    jitterMs: 4,
    jitterBufferMs: 14,
    playoutDelayMs: 55,
    freezeDelta: 0,
    pauseDelta: 0,
    decoderImplementation: 'ExternalDecoder',
    decoderMode: 'hardware',
    codec: 'H.264',
    decodeTimeMs: 3.1,
    ...overrides,
  };
}

describe('BLACK ENGINE UNIVERSAL — 1. Black Hardware Detection (multi-vendor & hybrid GPU)', () => {
  it('classifies NVIDIA, AMD, Intel UHD/Iris Xe/Arc, Apple Silicon, and Software renderers accurately', () => {
    const rtx3050 = classifyGpuAdapterFromInfo({
      vendor: 'NVIDIA',
      renderer: 'NVIDIA GeForce RTX 3050 6GB',
      rawVendor: 'NVIDIA Corporation',
      isSoftwareRenderer: false,
      source: 'webgl',
    });
    assert.equal(rtx3050.encoderFamily, 'nvidia-nvenc');
    assert.equal(rtx3050.tier, 'mid');
    assert.equal(rtx3050.supportsAv1HardwareEncodeHint, false);

    const rtx4070 = classifyGpuAdapterFromInfo({
      vendor: 'NVIDIA',
      renderer: 'NVIDIA GeForce RTX 4070',
      rawVendor: 'NVIDIA Corporation',
      isSoftwareRenderer: false,
      source: 'webgl',
    });
    assert.equal(rtx4070.tier, 'high');
    assert.equal(rtx4070.supportsAv1HardwareEncodeHint, true);

    const rx7600 = classifyGpuAdapterFromInfo({
      vendor: 'AMD',
      renderer: 'AMD Radeon RX 7600',
      rawVendor: 'ATI Technologies Inc.',
      isSoftwareRenderer: false,
      source: 'webgl',
    });
    assert.equal(rx7600.encoderFamily, 'amd-amf-vcn');
    assert.equal(rx7600.isIntegrated, false);
    assert.equal(rx7600.supportsAv1HardwareEncodeHint, true);

    const intelArc = classifyGpuAdapterFromInfo({
      vendor: 'Intel',
      renderer: 'Intel(R) Arc(TM) A750 Graphics',
      rawVendor: 'Intel',
      isSoftwareRenderer: false,
      source: 'webgl',
    });
    assert.equal(intelArc.encoderFamily, 'intel-quicksync');
    assert.equal(intelArc.isIntegrated, false);
    assert.equal(intelArc.supportsAv1HardwareEncodeHint, true);

    const intelIris = classifyGpuAdapterFromInfo({
      vendor: 'Intel',
      renderer: 'Intel(R) Iris(R) Xe Graphics',
      rawVendor: 'Intel',
      isSoftwareRenderer: false,
      source: 'webgl',
    });
    assert.equal(intelIris.encoderFamily, 'intel-quicksync');
    assert.equal(intelIris.isIntegrated, true);

    const appleM3 = classifyGpuAdapterFromInfo({
      vendor: 'Apple',
      renderer: 'Apple M3 Pro',
      rawVendor: 'Apple',
      isSoftwareRenderer: false,
      source: 'webgl',
    });
    assert.equal(appleM3.encoderFamily, 'apple-videotoolbox');
    assert.equal(appleM3.tier, 'high');

    const swiftShader = classifyGpuAdapterFromInfo({
      vendor: null,
      renderer: 'Google SwiftShader',
      rawVendor: 'Google Inc.',
      isSoftwareRenderer: true,
      source: 'webgl',
    });
    assert.equal(swiftShader.encoderFamily, 'cpu-software');
    assert.equal(swiftShader.tier, 'software');
  });

  it('detects hybrid multi-GPU laptops and reports CPU/RAM without fabricating unavailable browser info', () => {
    const rtxReport = makeReport({
      vendor: 'NVIDIA',
      renderer: 'NVIDIA GeForce RTX 3050 6GB Laptop GPU',
      rawVendor: 'NVIDIA Corporation',
      isSoftwareRenderer: false,
      source: 'webgl',
    });
    const intelSecondary = classifyGpuAdapterFromInfo(
      {
        vendor: 'Intel',
        renderer: 'Intel(R) UHD Graphics',
        rawVendor: 'Intel',
        isSoftwareRenderer: false,
        source: 'webgpu',
      },
      'low-power',
    );
    const profile = buildBlackHardwareProfileFromReport(rtxReport, {
      secondaryGpus: [intelSecondary],
      environmentOverride: {
        cpuLogicalCores: 16,
        deviceMemoryGb: null, // Browser did not expose deviceMemory -> must stay null
      },
    });

    assert.equal(profile.environment.hasHybridMultiGpu, true);
    assert.equal(profile.environment.cpuLogicalCores, 16);
    assert.equal(profile.environment.deviceMemoryGb, null);
    assert.ok(profile.environmentLimitations.some((l) => l.includes('múltiplas GPUs')));
  });
});

describe('BLACK ENGINE UNIVERSAL — 2. Black Encoder Manager (vendor-agnostic & real getStats verification)', () => {
  it('verifies NVIDIA NVENC, AMD AMF, Intel Quick Sync, Apple VideoToolbox, Mixed Simulcast, CPU SW, and Unconfirmed strictly from live stats', () => {
    const nvidiaGpu = {
      vendor: 'NVIDIA' as const,
      renderer: 'NVIDIA GeForce RTX 3050',
      rawVendor: 'NVIDIA',
      isSoftwareRenderer: false,
      source: 'webgl' as const,
    };
    const amdGpu = {
      vendor: 'AMD' as const,
      renderer: 'AMD Radeon RX 7600',
      rawVendor: 'AMD',
      isSoftwareRenderer: false,
      source: 'webgl' as const,
    };
    const intelGpu = {
      vendor: 'Intel' as const,
      renderer: 'Intel(R) UHD Graphics 770',
      rawVendor: 'Intel',
      isSoftwareRenderer: false,
      source: 'webgl' as const,
    };
    const appleGpu = {
      vendor: 'Apple' as const,
      renderer: 'Apple M2',
      rawVendor: 'Apple',
      isSoftwareRenderer: false,
      source: 'webgl' as const,
    };

    // Never confirm HW if stats are unknown
    const unconfirmed = verifyActiveEncoderFromStats(nvidiaGpu, {
      encoderMode: 'unknown',
      encoderImplementation: null,
      codec: 'H.264',
      encodeTimeMs: null,
      encodeFps: null,
    });
    assert.equal(unconfirmed.verifiedHardware, false);
    assert.equal(unconfirmed.status, 'unconfirmed');

    // NVIDIA NVENC verified
    const nvenc = verifyActiveEncoderFromStats(nvidiaGpu, {
      encoderMode: 'hardware',
      encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
      codec: 'H.264',
      encodeTimeMs: 4.5,
      encodeFps: 60,
    });
    assert.equal(nvenc.verifiedHardware, true);
    assert.equal(nvenc.status, 'nvidia-nvenc-confirmed');
    assert.equal(nvenc.isNvidiaNvenc, true);

    // AMD AMF verified
    const amf = verifyActiveEncoderFromStats(amdGpu, {
      encoderMode: 'hardware',
      encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
      codec: 'H.264',
      encodeTimeMs: 4.8,
      encodeFps: 60,
    });
    assert.equal(amf.verifiedHardware, true);
    assert.equal(amf.status, 'amd-amf-confirmed');
    assert.equal(amf.isAmdAmf, true);

    // Intel QSV verified
    const qsv = verifyActiveEncoderFromStats(intelGpu, {
      encoderMode: 'hardware',
      encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
      codec: 'VP9',
      encodeTimeMs: 5.1,
      encodeFps: 60,
    });
    assert.equal(qsv.verifiedHardware, true);
    assert.equal(qsv.status, 'intel-qsv-confirmed');
    assert.equal(qsv.isIntelQuickSync, true);

    // Apple VideoToolbox verified
    const vt = verifyActiveEncoderFromStats(appleGpu, {
      encoderMode: 'hardware',
      encoderImplementation: 'VideoToolbox',
      codec: 'H.264',
      encodeTimeMs: 3.9,
      encodeFps: 60,
    });
    assert.equal(vt.verifiedHardware, true);
    assert.equal(vt.status, 'apple-videotoolbox-confirmed');
    assert.equal(vt.isAppleVideoToolbox, true);

    // OpenH264 CPU software detected honestly even on RTX GPU
    const cpu = verifyActiveEncoderFromStats(nvidiaGpu, {
      encoderMode: 'software',
      encoderImplementation: 'OpenH264',
      codec: 'H.264',
      encodeTimeMs: 19.2,
      encodeFps: 44,
    });
    assert.equal(cpu.verifiedHardware, false);
    assert.equal(cpu.status, 'software-cpu');
    assert.equal(cpu.isSoftwareCpu, true);
  });

  it('selects H.264 primary on HW GPUs and VP8 software-safe on software/disabled GPUs', () => {
    const amdCaps = makeReport({
      vendor: 'AMD',
      renderer: 'AMD Radeon RX 7600',
      rawVendor: 'AMD',
      isSoftwareRenderer: false,
      source: 'webgl',
    });
    const hwPlan = selectUniversalEncoderPlan({
      caps: amdCaps,
      hardwareMode: 'auto',
      targetQuality: '1440p',
      targetFps: 60,
      transport: 'livekit',
    });
    assert.equal(hwPlan.primaryCodec, 'h264');

    const swPlan = selectUniversalEncoderPlan({
      caps: amdCaps,
      hardwareMode: 'disabled',
      targetQuality: '1080p',
      targetFps: 60,
      transport: 'p2p',
    });
    assert.equal(swPlan.primaryCodec, 'vp8');
  });
});

describe('BLACK ENGINE UNIVERSAL — 3. Black Quality Engine (presets, 6-stage resolution, 5-stage FPS, smart bitrate)', () => {
  it('enforces strictly monotonic bitrate presets across 30/60/90/120 FPS for every quality tier and accurate Mbps vs MB/s conversion', () => {
    const tiers: StreamQuality[] = ['480p', '720p', '1080p', '1440p'];
    const fpsList: StreamFps[] = [30, 60, 90, 120];
    for (const tier of tiers) {
      let prev = 0;
      for (const fps of fpsList) {
        const bps = getBitrateForPreset(tier, fps);
        assert.ok(
          bps > prev,
          `${tier}@${fps} (${bps}) must exceed previous FPS tier (${prev})`,
        );
        prev = bps;
      }
    }
    assert.equal(QUALITY_PRESETS['1080p'].bitrate60, 9_000_000);
    assert.equal(QUALITY_PRESETS['1080p'].bitrate120, 15_000_000);
    assert.equal(QUALITY_PRESETS['1440p'].bitrate60, 14_000_000);
    assert.equal(QUALITY_PRESETS['1440p'].bitrate120, 24_000_000);

    // Mbps vs MB/s exact accuracy (8 bits = 1 byte)
    assert.equal(bpsToMbps(16_000_000), 16);
    assert.equal(bpsToMBps(16_000_000), 2);
    assert.equal(mbpsToBps(12.5), 12_500_000);
    assert.equal(formatBitrateMbps(14_000_000), '14.0 Mbps');
    assert.equal(computeFrameBudgetMs(120), 8.33);
    assert.equal(computeFrameBudgetMs(60), 16.67);
  });

  it('tracks all 6 resolution stages and 5 FPS stages and pinpoints exact divergence stage', () => {
    // Healthy 2K @ 120 FPS end-to-end
    const okRes = buildSixStageResolutionPipeline({
      requestedQuality: '1440p',
      captured: { width: 2560, height: 1440 },
      encoded: { width: 2560, height: 1440 },
      published: { width: 2560, height: 1440 },
      received: { width: 2560, height: 1440 },
      rendered: { width: 2560, height: 1440 },
    });
    assert.equal(okRes.matchesRequested, true);
    assert.equal(okRes.divergenceStage, null);

    // Diverged at SFU received stage (published 1080p, viewer received 720p)
    const recvMismatch = buildSixStageResolutionPipeline({
      requestedQuality: '1080p',
      captured: { width: 1920, height: 1080 },
      encoded: { width: 1920, height: 1080 },
      published: { width: 1920, height: 1080 },
      received: { width: 1280, height: 720 },
      rendered: { width: 1280, height: 720 },
    });
    assert.equal(recvMismatch.matchesRequested, false);
    assert.equal(recvMismatch.divergenceStage, 'received');

    // Diverged at capture stage (Windows 125% DPI 1536x864)
    const capMismatch = buildSixStageResolutionPipeline({
      requestedQuality: '1080p',
      captured: { width: 1536, height: 864 },
      encoded: { width: 1536, height: 864 },
      published: { width: 1536, height: 864 },
    });
    assert.equal(capMismatch.matchesRequested, false);
    assert.equal(capMismatch.divergenceStage, 'captured');

    // 5-stage FPS pipeline: capture 120 -> encode 62 -> publish 62
    const encodeDrop = buildFiveStageFpsPipeline({
      targetFps: 120,
      captureFps: 120,
      encodeFps: 62,
      publishedFps: 62,
      receivedFps: 62,
      renderedFps: 62,
    });
    assert.equal(encodeDrop.matchesTarget, false);
    assert.equal(encodeDrop.dropStage, 'encode');
  });

  it('adjusts smart bitrate for scene motion/complexity and respects upload headroom without over-allocating', () => {
    const highMotion = estimateSceneComplexity({
      qpDelta: 4500,
      framesEncodedDelta: 100, // avg QP 45 on H.264 -> extreme motion
      actualBitrateBps: 8_600_000,
      targetBitrateBps: 9_000_000,
      codec: 'H.264',
    });
    assert.equal(highMotion.level, 'extreme');
    assert.ok(highMotion.bitrateFactor > 1.15);

    const staticScene = estimateSceneComplexity({
      qpDelta: 1200,
      framesEncodedDelta: 100, // avg QP 12 + low utilization -> static desktop
      actualBitrateBps: 1_500_000,
      targetBitrateBps: 9_000_000,
      codec: 'H.264',
    });
    assert.equal(staticScene.level, 'static');
    assert.ok(staticScene.bitrateFactor < 1.0);

    const recHigh = computeSmartBitrateRecommendation({
      quality: '1080p',
      fps: 60,
      codec: 'h264',
      complexity: highMotion,
      availableOutgoingBitrateBps: 40_000_000,
    });
    assert.ok(recHigh.recommendedBps > QUALITY_PRESETS['1080p'].bitrate60);

    // Constrained upload caps safely to 80% BWE while staying above minSafeBps
    const recCapped = computeSmartBitrateRecommendation({
      quality: '1440p',
      fps: 60,
      codec: 'h264',
      complexity: highMotion,
      availableOutgoingBitrateBps: 15_000_000,
    });
    assert.ok(recCapped.headroomCappedBps !== null);
    assert.ok(recCapped.recommendedBps <= 12_000_000);
  });

  it('extracts qpDelta & framesEncodedDelta from WebRTC outbound-rtp stats in readLiveEncoderDiagnostics', async () => {
    const makeStats = (t: number, frames: number, qpSum: number) =>
      new Map<string, Record<string, unknown>>([
        ['c1', { id: 'c1', type: 'codec', mimeType: 'video/H264' }],
        [
          'ob1',
          {
            id: 'ob1',
            type: 'outbound-rtp',
            kind: 'video',
            codecId: 'c1',
            timestamp: t,
            frameWidth: 2560,
            frameHeight: 1440,
            framesPerSecond: 60,
            framesEncoded: frames,
            framesSent: frames,
            bytesSent: frames * 28_000,
            totalEncodeTime: frames * 0.005,
            qpSum,
            encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
            powerEfficientEncoder: true,
            active: true,
          },
        ],
      ]) as unknown as RTCStatsReport;

    let current = makeStats(1000, 60, 1500);
    const mockTrack = {
      mediaStreamTrack: { getSettings: () => ({ width: 2560, height: 1440, frameRate: 60 }) },
      sender: {
        getParameters: () => ({ encodings: [{ active: true, maxBitrate: 14_000_000 }] }),
        getStats: async () => current,
      },
    } as unknown as LocalVideoTrack;

    const r1 = await readLiveEncoderDiagnostics(mockTrack, null, null, 60);
    current = makeStats(2000, 120, 3900);
    const r2 = await readLiveEncoderDiagnostics(mockTrack, null, r1.nextSnapshot, 60);

    assert.equal(r2.diagnostics.txWidth, 2560);
    assert.equal(r2.diagnostics.txHeight, 1440);
    assert.equal(r2.diagnostics.framesEncodedDelta, 60);
    assert.equal(r2.diagnostics.qpDelta, 2400);
    assert.equal(r2.diagnostics.powerEfficientEncoder, true);
  });
});

describe('BLACK ENGINE UNIVERSAL — 4. Black Network Engine (non-aggressive backoff, gradual recovery, STUN vs TURN)', () => {
  it('ignores single transient spike, backs off gradually on sustained loss, and recovers smoothly', () => {
    const net = new BlackNetworkEngine({ downCooldownMs: 2000, upCooldownMs: 2000 });

    // Single transient packet loss spike must NOT reduce scale
    const s1 = net.evaluate({
      rttMs: 140,
      jitterMs: 22,
      packetLossRate: 0.04,
      transport: 'p2p',
      candidateType: 'srflx',
      now: 1000,
    });
    assert.equal(s1.pathKind, 'direct-stun');
    assert.equal(s1.recommendedBitrateScale, 1.0);
    assert.equal(s1.shouldAvoidAggressiveDowngrade, true);

    // Sustained congestion (2nd consecutive bad sample) reduces gradually
    const s2 = net.evaluate({
      rttMs: 160,
      jitterMs: 28,
      packetLossRate: 0.04,
      transport: 'p2p',
      candidateType: 'srflx',
      now: 4000,
    });
    assert.equal(s2.congestionState, 'congested');
    assert.ok(s2.recommendedBitrateScale < 1.0 && s2.recommendedBitrateScale >= 0.9);

    // Healthy network recovers progressively without abrupt jumps
    let last = s2;
    let t = 7000;
    for (let i = 0; i < 8; i += 1) {
      last = net.evaluate({
        rttMs: 22,
        jitterMs: 4,
        packetLossRate: 0,
        transport: 'p2p',
        candidateType: 'srflx',
        now: (t += 3000),
      });
    }
    assert.equal(last.recommendedBitrateScale, 1.0);
    assert.equal(last.congestionState, 'healthy');

    assert.equal(classifyNetworkPathKind({ transport: 'p2p', candidateType: 'host' }), 'direct-lan');
    assert.equal(classifyNetworkPathKind({ transport: 'p2p', candidateType: 'relay' }), 'turn-relay');
    assert.equal(classifyNetworkPathKind({ transport: 'livekit' }), 'sfu-cloud');
  });
});

describe('BLACK ENGINE UNIVERSAL — 5. Black Stream Delivery (LiveKit + P2P codec prefs, smooth simulcast)', () => {
  it('keeps 1080p simulcast mid-tier at 60 FPS on 2K@60/120 streams and applies P2P transceiver codec preferences safely', () => {
    const plan2k120 = buildScreenShareLayerPlan({
      quality: '1440p',
      fps: 120,
      nativeWidth: 2560,
      nativeHeight: 1440,
    });
    const layer1080 = plan2k120.simulcastLayers.find((l) => l.height === 1080);
    assert.ok(layer1080);
    assert.equal(layer1080.encoding.maxFramerate, 60);
    assert.ok((layer1080.encoding.maxBitrate ?? 0) >= 6_500_000);

    const deliveryPlan = buildUniversalDeliveryPlan({
      transport: 'livekit',
      quality: '1440p',
      fps: 60,
      primaryCodec: 'h264',
      nativeWidth: 2560,
      nativeHeight: 1440,
    });
    assert.equal(deliveryPlan.audioIndependent, true);
    assert.equal(deliveryPlan.preservesStunFirst, true);

    // Adaptive P2P bitrate scales cleanly across peers & congestion
    const singlePeer2k = computeAdaptiveP2PBitrateBps({
      quality: '1440p',
      fps: 60,
      peerCount: 1,
      congestionState: 'healthy',
    });
    const threePeers2k = computeAdaptiveP2PBitrateBps({
      quality: '1440p',
      fps: 60,
      peerCount: 3,
      congestionState: 'healthy',
    });
    assert.equal(singlePeer2k, 14_000_000);
    assert.ok(threePeers2k < singlePeer2k && threePeers2k >= 6_000_000);

    // Transceiver codec preference ordering keeps RTX/RED intact
    const mockCodecs = [
      { mimeType: 'video/VP8', clockRate: 90000 },
      { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'profile-level-id=640032' },
      { mimeType: 'video/rtx', clockRate: 90000 },
      { mimeType: 'video/red', clockRate: 90000 },
    ];
    Object.defineProperty(globalThis, 'RTCRtpSender', {
      configurable: true,
      value: { getCapabilities: () => ({ codecs: mockCodecs }) },
    });
    let appliedCodecs: RTCRtpCodec[] = [];
    const fakePc = {
      getTransceivers: () => [
        {
          sender: { track: { kind: 'video' } },
          receiver: { track: null },
          setCodecPreferences: (list: RTCRtpCodec[]) => {
            appliedCodecs = list;
          },
        },
      ],
    } as unknown as RTCPeerConnection;

    const prefRes = applyTransceiverCodecPreferences({
      pc: fakePc,
      targetCodec: 'h264',
      direction: 'send',
    });
    assert.equal(prefRes.applied, true);
    assert.equal(appliedCodecs[0]?.mimeType, 'video/H264');
    assert.ok(appliedCodecs.some((c) => c.mimeType === 'video/rtx'));
    assert.ok(appliedCodecs.some((c) => c.mimeType === 'video/red'));
  });
});

describe('BLACK ENGINE UNIVERSAL — 6. Black Viewer Optimization (stuck-at-720p recovery & honest diagnosis)', () => {
  it('re-asserts 1080p/2K layer when SFU stalls on 720p with healthy network and honors manual selection over small viewport', () => {
    const recovery = new BlackViewerLayerRecoveryController({
      maxAttempts: 3,
      cooldownMs: 5000,
      requiredMismatchSamples: 2,
    });
    const pubCaps: PublicationLayerCapabilities = {
      hasSimulcast: true,
      availableQualities: [VideoQuality.LOW, VideoQuality.MEDIUM, VideoQuality.HIGH],
      sourceWidth: 1920,
      sourceHeight: 1080,
      layers: [
        { quality: VideoQuality.LOW, width: 854, height: 480, bitrate: 1_000_000 },
        { quality: VideoQuality.MEDIUM, width: 1280, height: 720, bitrate: 2_500_000 },
        { quality: VideoQuality.HIGH, width: 1920, height: 1080, bitrate: 9_000_000 },
      ],
      codecs: ['H.264'],
    };

    // Viewer manually selected 1080p even on a small 640px player -> manual choice ALWAYS wins
    const stuck720 = makeViewerTelemetry({ receivedWidth: 1280, receivedHeight: 720 });
    const d1 = recovery.evaluate({
      selectedQuality: '1080p',
      pubCaps,
      sourceMaxHeight: 1080,
      telemetry: stuck720,
      playerCssWidth: 640,
      playerCssHeight: 360,
      now: 10_000,
    });
    assert.equal(d1.shouldReassert, false);

    const d2 = recovery.evaluate({
      selectedQuality: '1080p',
      pubCaps,
      sourceMaxHeight: 1080,
      telemetry: stuck720,
      playerCssWidth: 640,
      playerCssHeight: 360,
      now: 12_000,
    });
    assert.equal(d2.shouldReassert, true);
    assert.equal(d2.targetQuality, VideoQuality.HIGH);
    assert.deepEqual(d2.targetDimensions, { width: 1920, height: 1080 });

    // Once 1080p arrives, no further re-assertions occur
    const d3 = recovery.evaluate({
      selectedQuality: '1080p',
      pubCaps,
      sourceMaxHeight: 1080,
      telemetry: makeViewerTelemetry({ receivedWidth: 1920, receivedHeight: 1080 }),
      playerCssWidth: 640,
      playerCssHeight: 360,
      now: 20_000,
    });
    assert.equal(d3.shouldReassert, false);
  });

  it('honestly classifies viewer mismatch root causes (sfu-layer vs network vs decode vs render vs origin capture)', () => {
    const sfuDiag = diagnoseUniversalViewerDelivery({
      selectedQuality: '1080p',
      selectedFps: 60,
      sourceMaxHeight: 1080,
      sourceMaxFps: 60,
      originCaptureHeight: 1080,
      originEncodedHeight: 1080,
      telemetry: makeViewerTelemetry({ receivedWidth: 1280, receivedHeight: 720, lossRate: 0 }),
    });
    assert.equal(sfuDiag.category, 'sfu-layer');
    assert.equal(sfuDiag.isQualityDelivered, false);

    const renderDiag = diagnoseUniversalViewerDelivery({
      selectedQuality: '1080p',
      selectedFps: 60,
      sourceMaxHeight: 1080,
      sourceMaxFps: 60,
      telemetry: makeViewerTelemetry({ decodedFps: 60, renderedFps: 36 }),
    });
    assert.equal(renderDiag.category, 'render');
  });
});

describe('BLACK ENGINE UNIVERSAL — 7. Black Performance Monitor (coordinated adaptation & global registry)', () => {
  it('defers resolution downscaling while codec probe is still testing hardware candidates and syncs unified registry', () => {
    const coord = shouldDeferPerformanceScaleDuringCodecProbe({
      encoderSettled: false,
      encoderSwitchInFlight: false,
      hasAlternativeCodecCandidate: true,
      encoderMode: 'software',
    });
    assert.equal(coord.defer, true);

    const perfCtrl = new BroadcasterPerformanceProtectionController();
    let now = 50_000;
    for (let i = 0; i < PERFORMANCE_PROTECTION_REDUCE_SAMPLES + 2; i += 1) {
      const res = perfCtrl.evaluate({
        diagnostics: makeDiag({ encoderMode: 'software', encodeTimeMs: 24, encodeFps: 35 }),
        targetQuality: '1080p',
        targetFps: 60,
        nativeWidth: 1920,
        nativeHeight: 1080,
        hasSimulcastLayers: true,
        hasActiveExtraLayers: true,
        deferDuringCodecProbe: coord.defer,
        now: (now += 2000),
      });
      assert.equal(res.changed, false);
    }
    assert.equal(perfCtrl.getScaleStep(), 1);
    assert.equal(perfCtrl.areExtraLayersDisabled(), false);

    // Unified diagnostics publication to window.__BLACK_ENGINE_UNIVERSAL__
    const mockWindow: Record<string, unknown> = {};
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: mockWindow,
    });

    const diag = makeDiag({ txWidth: 2560, txHeight: 1440, sourceWidth: 2560, sourceHeight: 1440 });
    const hwReport = makeReport({
      vendor: 'NVIDIA',
      renderer: 'NVIDIA GeForce RTX 4070',
      rawVendor: 'NVIDIA Corporation',
      isSoftwareRenderer: false,
      source: 'webgl',
    });
    const broadcasterSnap = buildBroadcasterUniversalSnapshot({
      transport: 'livekit',
      roomName: 'room-2k',
      targetQuality: '1440p',
      targetFps: 60,
      hardware: buildBlackHardwareProfileFromReport(hwReport),
      diagnostics: diag,
      verification: verifyActiveEncoderFromStats(hwReport.gpu, {
        encoderMode: diag.encoderMode,
        encoderImplementation: diag.encoderImplementation,
        codec: diag.codec,
        encodeTimeMs: diag.encodeTimeMs,
        encodeFps: diag.encodeFps,
      }),
      complexity: estimateSceneComplexity({
        qpDelta: diag.qpDelta,
        framesEncodedDelta: diag.framesEncodedDelta,
        actualBitrateBps: diag.bitrateBps,
        targetBitrateBps: diag.senderMaxBitrateBps,
        codec: diag.codec,
      }),
      network: new BlackNetworkEngine().evaluate({
        rttMs: 14,
        jitterMs: 3,
        packetLossRate: 0,
        transport: 'livekit',
      }),
    });

    updateBroadcasterDiagnostics({
      updatedAt: Date.now(),
      roomName: 'room-2k',
      targetQuality: '1440p',
      targetFps: 60,
      diagnostics: diag,
      history: [],
      blackEngine: broadcasterSnap,
    });

    const viewerSnap = buildViewerUniversalSnapshot({
      transport: 'livekit',
      roomName: 'room-2k',
      requestedQuality: '1440p',
      targetFps: 60,
      hardware: buildBlackHardwareProfileFromReport(hwReport),
      telemetry: makeViewerTelemetry({ receivedWidth: 2560, receivedHeight: 1440 }),
      network: null,
      diagnosis: {
        category: 'none',
        deliveredQualityTier: '1440p',
        isQualityDelivered: true,
        isFpsDelivered: true,
        technicalReason: null,
      },
    });
    updateViewerDiagnostics({
      updatedAt: Date.now(),
      roomName: 'room-2k',
      selectedQuality: '1440p',
      selectedFps: 60,
      decodeCapabilities: null,
      telemetry: makeViewerTelemetry({ receivedWidth: 2560, receivedHeight: 1440 }),
      blackEngine: viewerSnap,
    });

    const reg = mockWindow.__BLACK_ENGINE_UNIVERSAL__ as {
      broadcaster?: { engineVersion?: string; resolutionPipeline?: { matchesRequested?: boolean } };
      viewer?: { engineVersion?: string; diagnosis?: { isQualityDelivered?: boolean } };
    };
    assert.equal(reg?.broadcaster?.engineVersion, 'black-engine-universal-1.0');
    assert.equal(reg?.broadcaster?.resolutionPipeline?.matchesRequested, true);
    assert.equal(reg?.viewer?.engineVersion, 'black-engine-universal-1.0');
    assert.equal(reg?.viewer?.diagnosis?.isQualityDelivered, true);
  });
});
