import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  classifyEncoderImplementation,
  type GpuAdapterInfo,
  type LiveEncoderDiagnostics,
} from '../src/lib/hardwareAcceleration';
import {
  BroadcasterPerformanceProtectionController,
  buildPreferredPublisherCodecCapabilities,
  buildScreenShareLayerPlan,
  evaluateMeasuredEncoderInefficiency,
  resolveBroadcastDegradationPreference,
} from '../src/lib/streamOptimization';
import {
  buildBlackHardwareProfileFromReport,
  buildBroadcasterUniversalSnapshot,
  buildFourStageLossReport,
  buildTargetedNvencStreamPolicy,
  evaluateMixedSimulcastAndBackpressure,
  isMixedSimulcastImplementation,
  matchConstrainedNvidiaNvencGpu,
  verifyActiveEncoderFromStats,
  type BlackHardwareProfile,
} from '../src/lib/blackEngine';

const RTX_3050_6GB_GPU: GpuAdapterInfo = {
  vendor: 'NVIDIA',
  renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 6GB Direct3D11 vs_5_0 ps_5_0)',
  rawVendor: 'Google Inc. (NVIDIA)',
  isSoftwareRenderer: false,
  source: 'webgl',
};

const RTX_3050_LAPTOP_GPU: GpuAdapterInfo = {
  vendor: 'NVIDIA',
  renderer: 'NVIDIA GeForce RTX 3050 Laptop GPU',
  rawVendor: 'NVIDIA Corporation',
  isSoftwareRenderer: false,
  source: 'webgpu',
};

const RTX_4070_GPU: GpuAdapterInfo = {
  vendor: 'NVIDIA',
  renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0)',
  rawVendor: 'Google Inc. (NVIDIA)',
  isSoftwareRenderer: false,
  source: 'webgl',
};

const AMD_RX_7600_GPU: GpuAdapterInfo = {
  vendor: 'AMD',
  renderer: 'ANGLE (AMD, AMD Radeon RX 7600 Direct3D11 vs_5_0 ps_5_0)',
  rawVendor: 'Google Inc. (AMD)',
  isSoftwareRenderer: false,
  source: 'webgl',
};

const INTEL_IGPU: GpuAdapterInfo = {
  vendor: 'Intel',
  renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 730 Direct3D11 vs_5_0 ps_5_0)',
  rawVendor: 'Google Inc. (Intel)',
  isSoftwareRenderer: false,
  source: 'webgl',
};

function makeRtx3050HardwareProfile(hybrid = true): BlackHardwareProfile {
  const base = buildBlackHardwareProfileFromReport({
    detectedAt: 1_700_000_000_000,
    gpu: RTX_3050_6GB_GPU,
    availableSenderCodecs: ['h264', 'vp9', 'vp8'],
    availableReceiverCodecs: ['h264', 'vp9', 'vp8'],
    codecs: [],
    encodeHardwareSupported: true,
    decodeHardwareSupported: true,
    preferredHardwareCodec: 'h264',
    encode1440pSupported: true,
  });
  return {
    ...base,
    environment: {
      ...base.environment,
      platform: 'windows',
      hasHybridMultiGpu: hybrid,
    },
  };
}

function makeDiag(
  overrides: Partial<LiveEncoderDiagnostics>,
): LiveEncoderDiagnostics {
  return {
    encoderMode: 'unknown',
    codec: null,
    sourceWidth: null,
    sourceHeight: null,
    captureFps: null,
    trackSettingsFps: null,
    trackCapabilitiesMinFps: null,
    trackCapabilitiesMaxFps: null,
    trackConstraintsMaxFps: null,
    mediaSourceFps: null,
    encodeFps: null,
    sentFps: null,
    txWidth: null,
    txHeight: null,
    bitrateBps: null,
    senderMaxBitrateBps: null,
    framesDropped: null,
    framesEncoded: null,
    encodeTimeMs: null,
    packetLossRate: null,
    jitterMs: null,
    rttMs: null,
    availableOutgoingBitrate: null,
    encoderImplementation: null,
    qualityLimitationReason: null,
    qualityLimitationDurations: null,
    qualityLimitationDurationsDelta: null,
    bottleneck: 'none',
    activeLayersCount: null,
    activeLayerRids: [],
    qpDelta: null,
    framesEncodedDelta: null,
    powerEfficientEncoder: null,
    ...overrides,
  };
}

test('RTX 3050 matcher strictly scopes to RTX 3050 / <=6GB NVENC without affecting RTX 4070, AMD, or Intel', () => {
  const m3050 = matchConstrainedNvidiaNvencGpu(RTX_3050_6GB_GPU);
  assert.equal(m3050.isConstrainedNvenc, true);
  assert.equal(m3050.isRtx3050Family, true);
  assert.equal(m3050.estimatedVramGb, 6);

  const m3050Laptop = matchConstrainedNvidiaNvencGpu(RTX_3050_LAPTOP_GPU);
  assert.equal(m3050Laptop.isConstrainedNvenc, true);
  assert.equal(m3050Laptop.isRtx3050Family, true);

  assert.equal(matchConstrainedNvidiaNvencGpu(RTX_4070_GPU).isConstrainedNvenc, false);
  assert.equal(matchConstrainedNvidiaNvencGpu(AMD_RX_7600_GPU).isConstrainedNvenc, false);
  assert.equal(matchConstrainedNvidiaNvencGpu(INTEL_IGPU).isConstrainedNvenc, false);

  const policyRtx3050 = buildTargetedNvencStreamPolicy({
    gpu: RTX_3050_6GB_GPU,
    hardwareProfile: makeRtx3050HardwareProfile(true),
    quality: '1080p',
    fps: 60,
    transport: 'livekit',
  });
  assert.equal(policyRtx3050.active, true);
  assert.equal(policyRtx3050.maxExtraSimulcastLayers, 1);
  assert.equal(policyRtx3050.preserveResolutionAt60Fps, true);
  assert.equal(policyRtx3050.preferBaselineH264ForNvenc, true);
  assert.equal(policyRtx3050.fastShedExtraLayersOnContention, true);
  assert.equal(policyRtx3050.hybridMultiGpuDetected, true);

  // Non-RTX-3050 GPUs remain completely untouched
  for (const otherGpu of [RTX_4070_GPU, AMD_RX_7600_GPU, INTEL_IGPU]) {
    const otherPolicy = buildTargetedNvencStreamPolicy({
      gpu: otherGpu,
      quality: '1080p',
      fps: 60,
      transport: 'livekit',
    });
    assert.equal(otherPolicy.active, false);
    assert.equal(otherPolicy.maxExtraSimulcastLayers, undefined);
    assert.equal(otherPolicy.preserveResolutionAt60Fps, false);
    assert.equal(otherPolicy.preferBaselineH264ForNvenc, false);
    assert.equal(otherPolicy.fastShedExtraLayersOnContention, false);
  }
});

test('classifyEncoderImplementation exposes mixed HW+SW SimulcastEncoderAdapter as software instead of masking OpenH264 fallback', () => {
  const mixedImpl =
    'SimulcastEncoderAdapter (MediaFoundationVideoEncodeAccelerator, OpenH264, OpenH264)';
  assert.equal(isMixedSimulcastImplementation(mixedImpl), true);
  assert.equal(classifyEncoderImplementation(mixedImpl, true), 'software');
  assert.equal(classifyEncoderImplementation(mixedImpl, false), 'software');

  // Pure hardware simulcast remains classified as hardware
  const pureHwImpl =
    'SimulcastEncoderAdapter (MediaFoundationVideoEncodeAccelerator, MediaFoundationVideoEncodeAccelerator)';
  assert.equal(isMixedSimulcastImplementation(pureHwImpl), false);
  assert.equal(classifyEncoderImplementation(pureHwImpl, true), 'hardware');
  assert.equal(
    classifyEncoderImplementation('MediaFoundationVideoEncodeAccelerator', true),
    'hardware',
  );
});

test('targeted RTX 3050 simulcast plan caps 1080p60 to 2 layers (720p + 1080p) while default stays 3 layers', () => {
  const defaultPlan = buildScreenShareLayerPlan({
    quality: '1080p',
    fps: 60,
    nativeWidth: 1920,
    nativeHeight: 1080,
  });
  assert.equal(defaultPlan.simulcastLayers.length, 2); // 480p + 720p extra layers (+ 1080p top = 3 total)

  const targetedPlan = buildScreenShareLayerPlan({
    quality: '1080p',
    fps: 60,
    nativeWidth: 1920,
    nativeHeight: 1080,
    maxExtraSimulcastLayers: 1,
  });
  assert.equal(targetedPlan.simulcastLayers.length, 1);
  assert.equal(targetedPlan.simulcastLayers[0].height, 720); // Keeps 720p fallback, drops redundant 480p NVENC session
  assert.equal(targetedPlan.maxBitrate, defaultPlan.maxBitrate); // Does NOT degrade top 1080p60 bitrate

  // Degradation preference preserves Full HD resolution on targeted 60 FPS policy without altering global default
  assert.equal(resolveBroadcastDegradationPreference('1080p', 60), 'maintain-framerate');
  assert.equal(
    resolveBroadcastDegradationPreference('1080p', 60, {
      preserveResolutionAt60Fps: true,
    }),
    'balanced',
  );
});

test('preferBaselineH264ForNvenc orders Constrained Baseline & Main ahead of High Profile while preserving recovery codecs', () => {
  const rawCodecs: RTCRtpCodec[] = [
    {
      mimeType: 'video/H264',
      clockRate: 90000,
      sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032',
    },
    {
      mimeType: 'video/H264',
      clockRate: 90000,
      sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e02a',
    },
    {
      mimeType: 'video/H264',
      clockRate: 90000,
      sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=4d0032',
    },
    { mimeType: 'video/rtx', clockRate: 90000, sdpFmtpLine: 'apt=102' },
    { mimeType: 'video/VP8', clockRate: 90000 },
  ];

  // Default behavior keeps High Profile (640032) first
  const defaultOrder = buildPreferredPublisherCodecCapabilities(rawCodecs, 'h264', null);
  assert.match(defaultOrder.codecs[0].sdpFmtpLine ?? '', /640032/);

  // Targeted NVENC preference puts Constrained Baseline (42e02a) then Main (4d0032) before High (640032)
  const targetedOrder = buildPreferredPublisherCodecCapabilities(
    rawCodecs,
    'h264',
    null,
    undefined,
    { preferBaselineH264ForNvenc: true },
  );
  assert.match(targetedOrder.codecs[0].sdpFmtpLine ?? '', /42e02a/);
  assert.match(targetedOrder.codecs[1].sdpFmtpLine ?? '', /4d0032/);
  assert.match(targetedOrder.codecs[2].sdpFmtpLine ?? '', /640032/);
  assert.ok(targetedOrder.codecs.some((c) => c.mimeType === 'video/rtx'));
});

test('evaluateMeasuredEncoderInefficiency catches RTX 3050 encoder-backpressured <20 FPS capture while ignoring static desktop', () => {
  // Choked OpenH264 / mixed simulcast backpressuring capture down to 14 FPS
  const backpressured = evaluateMeasuredEncoderInefficiency({
    activeViewers: 1,
    framesEncoded: 140,
    encoderMode: 'software',
    encoderImplementation:
      'SimulcastEncoderAdapter (MediaFoundationVideoEncodeAccelerator, OpenH264, OpenH264)',
    encodeFps: 14,
    captureFps: 14,
    targetFps: 60,
    encodeTimeMs: 36,
    qualityLimitationReason: 'cpu',
    bottleneck: 'cpu-encode',
  });
  assert.equal(backpressured.inefficient, true);

  // Genuinely static desktop (5 FPS capture, fast 4 ms encode, no CPU limit) is still NOT flagged
  const staticDesktop = evaluateMeasuredEncoderInefficiency({
    activeViewers: 1,
    framesEncoded: 50,
    encoderMode: 'hardware',
    encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
    encodeFps: 5,
    captureFps: 5,
    targetFps: 60,
    encodeTimeMs: 4,
    qualityLimitationReason: 'none',
    bottleneck: 'none',
  });
  assert.equal(staticDesktop.inefficient, false);
});

test('performance protection sheds extra simulcast layers in 2 samples on mixed HW+SW contention while preserving 1080p scaleStep=1', () => {
  const ctrl = new BroadcasterPerformanceProtectionController();
  ctrl.setEnabled(true, {
    targetQuality: '1080p',
    nativeWidth: 1920,
    nativeHeight: 1080,
    now: 1_000,
  });
  const contendedDiag = makeDiag({
    codec: 'h264',
    encoderMode: 'software',
    encoderImplementation:
      'SimulcastEncoderAdapter (MediaFoundationVideoEncodeAccelerator, OpenH264, OpenH264)',
    sourceWidth: 1920,
    sourceHeight: 1080,
    txWidth: 1280,
    txHeight: 720,
    mediaSourceFps: 17,
    encodeFps: 16,
    encodeTimeMs: 31,
    bitrateBps: 2_400_000,
    activeLayerRids: ['q', 'h'],
    activeLayersCount: 3,
    qualityLimitationReason: 'cpu',
    bottleneck: 'cpu-encode',
  });

  const sample1 = ctrl.evaluate({
    diagnostics: contendedDiag,
    targetQuality: '1080p',
    targetFps: 60,
    nativeWidth: 1920,
    nativeHeight: 1080,
    hasSimulcastLayers: true,
    hasActiveExtraLayers: true,
    isMixedSimulcast: true,
    fastShedExtraLayersOnContention: true,
    now: 20_000,
  });
  assert.equal(sample1.state.extraLayersDisabled, false);

  const sample2 = ctrl.evaluate({
    diagnostics: contendedDiag,
    targetQuality: '1080p',
    targetFps: 60,
    nativeWidth: 1920,
    nativeHeight: 1080,
    hasSimulcastLayers: true,
    hasActiveExtraLayers: true,
    isMixedSimulcast: true,
    fastShedExtraLayersOnContention: true,
    now: 21_500,
  });
  assert.equal(sample2.state.extraLayersDisabled, true);
  assert.equal(sample2.state.scaleStep, 1); // Full HD 1080p preserved — only extra simulcast layers shed!
  assert.equal(sample2.needsSenderUpdate, true);
});

test('4-stage loss report cleanly separates game/capture/encoder/viewer stages and flags RTX 3050 failure signature', () => {
  const hw = makeRtx3050HardwareProfile(true);
  const rtx3050FaultDiag = makeDiag({
    codec: 'h264',
    encoderMode: 'software',
    encoderImplementation:
      'SimulcastEncoderAdapter (MediaFoundationVideoEncodeAccelerator, OpenH264, OpenH264)',
    powerEfficientEncoder: true,
    sourceWidth: 1920,
    sourceHeight: 1080,
    txWidth: 1280,
    txHeight: 720,
    mediaSourceFps: 58,
    captureFps: 58,
    encodeFps: 17,
    sentFps: 17,
    encodeTimeMs: 34,
    bitrateBps: 2_500_000,
    senderMaxBitrateBps: 9_000_000,
    availableOutgoingBitrate: 14_000_000,
    activeLayersCount: 3,
    activeLayerRids: ['q', 'h'],
    qualityLimitationReason: 'cpu',
    bottleneck: 'cpu-encode',
  });

  const signal = evaluateMixedSimulcastAndBackpressure({
    diagnostics: rtx3050FaultDiag,
    targetQuality: '1080p',
    targetFps: 60,
  });
  assert.equal(signal.isMixedSimulcast, true);
  assert.equal(signal.topLayerStarvedToLowerTier, true);

  const verification = verifyActiveEncoderFromStats(RTX_3050_6GB_GPU, {
    encoderMode: rtx3050FaultDiag.encoderMode,
    encoderImplementation: rtx3050FaultDiag.encoderImplementation,
    codec: rtx3050FaultDiag.codec,
    encodeTimeMs: rtx3050FaultDiag.encodeTimeMs,
    encodeFps: rtx3050FaultDiag.encodeFps,
    powerEfficientEncoder: rtx3050FaultDiag.powerEfficientEncoder,
  });

  const report = buildFourStageLossReport({
    targetQuality: '1080p',
    targetFps: 60,
    hardware: hw,
    diagnostics: rtx3050FaultDiag,
    verification,
    network: null,
    viewerReceived: {
      width: 1280,
      height: 720,
      receivedFps: 17,
      renderedFps: 17,
      receivedBitrateBps: 2_450_000,
    },
  });

  assert.equal(report.stage1GameOrSource.browserCannotReadGameInternalFps, true);
  assert.equal(report.stage2Capture.fps, 58);
  assert.equal(report.stage2Capture.belowTargetFps, false);
  assert.equal(report.stage3Encoder.encodeFps, 17);
  assert.equal(report.stage3Encoder.isMixedSimulcast, true);
  assert.equal(report.stage3Encoder.nvencConfirmed, false);
  assert.equal(report.stage4Viewer.height, 720);
  assert.equal(report.primaryLossStage, 'capture-to-encode');
  assert.equal(report.isConstrainedNvencTarget, true);
  assert.equal(report.hybridGpuContentionRisk, true);
  assert.equal(report.vramSessionContentionRisk, true);

  // Verify snapshot integration carries fourStageLoss
  const snapshot = buildBroadcasterUniversalSnapshot({
    updatedAt: Date.now(),
    transport: 'livekit',
    roomName: 'rtx3050-diag',
    targetQuality: '1080p',
    targetFps: 60,
    hardware: hw,
    diagnostics: rtx3050FaultDiag,
    verification,
    complexity: {
      level: 'high',
      bitrateFactor: 1.15,
      avgQpPerFrame: 34,
      utilizationRatio: 0.28,
    },
    network: null,
    manualBitrateMbps: null,
  });
  assert.equal(snapshot.fourStageLoss.primaryLossStage, 'capture-to-encode');
  assert.equal(snapshot.fourStageLoss.stage1GameOrSource.browserCannotReadGameInternalFps, true);
});

test('Electron main process prevents occluded/background capture throttling without forcing hybrid-breaking GPU flags', () => {
  const electronMain = fs.readFileSync(
    path.join(process.cwd(), 'electron', 'main.cjs'),
    'utf8',
  );
  assert.match(electronMain, /disable-background-timer-throttling/);
  assert.match(electronMain, /disable-renderer-backgrounding/);
  assert.match(electronMain, /disable-backgrounding-occluded-windows/);
  assert.match(electronMain, /backgroundThrottling:\s*false/);
  assert.doesNotMatch(electronMain, /appendSwitch\(['"]force_high_performance_gpu['"]\)/);
});
