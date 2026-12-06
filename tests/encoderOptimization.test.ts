import {
  describe,
  it,
  afterEach,
} from 'node:test';
import assert from 'node:assert/strict';
import {
  ConnectionQuality,
  ConnectionState,
  Track,
  VideoQuality,
  type LocalAudioTrack,
  type LocalTrackPublication,
  type LocalVideoTrack,
  type Room,
  type TrackPublishOptions,
} from 'livekit-client';
import {
  classifyOriginBottleneck,
  probeSenderFmtpLines,
  readLiveEncoderDiagnostics,
  resolvePublishCodecPlan,
  scoreFmtpLinePreference,
  type DiscoveredSenderCodec,
  type HardwareCapabilitiesReport,
  type LiveEncoderDiagnostics,
} from '../src/lib/hardwareAcceleration';
import {
  AdaptiveAudioBitrateController,
  DISPLAY_AUDIO_STEREO_BITRATE_BPS,
} from '../src/lib/audioOptimization';
import {
  captureExclusiveTabScreen,
  ScreenCaptureError,
  type ScreenCaptureResult,
} from '../src/lib/streamClient';
import {
  AdaptiveEncoderSessionManager,
  applyPublisherCodecPreferences,
  BroadcasterBitrateController,
  BroadcasterPerformanceProtectionController,
  buildAdaptiveCodecQueue,
  buildPreferredPublisherCodecCapabilities,
  buildScreenShareLayerPlan,
  enforceSenderEncodingPreset,
  evaluateMeasuredEncoderInefficiency,
  getPreferredSvcScalabilityMode,
  isLocalVideoTrackReplaceable,
  PERFORMANCE_PROTECTION_COOLDOWN_MS,
  PERFORMANCE_PROTECTION_RECOVER_SAMPLES,
  PERFORMANCE_PROTECTION_REDUCE_SAMPLES,
  resolveBroadcastDegradationPreference,
  resolveLayerFpsForEncoding,
  stopMediaTrackSafely,
  switchActiveScreenShareSource,
  switchLiveKitPublishCodecSafely,
  type AdaptiveCodecCandidate,
  type ShareSourceSwitchRoomAdapter,
} from '../src/lib/streamOptimization';
import {
  AdvancedViewerAdaptiveController,
  resolveViewportQualityCap,
  type ViewerInternalTelemetry,
} from '../src/lib/viewerOptimization';
import {
  BROADCASTER_DIAGNOSTIC_HISTORY_CAPACITY,
  BroadcasterDiagnosticHistoryBuffer,
  createBroadcasterDiagnosticSample,
  updateBroadcasterDiagnostics,
  type BlackStreamDiagnosticsStore,
} from '../src/lib/diagnosticsRegistry';
import {
  getBitrateForPreset,
  QUALITY_PRESETS,
  resolveTargetBitrateBps,
} from '../src/shared/types';

function makeLiveDiag(
  overrides: Partial<LiveEncoderDiagnostics> = {},
): LiveEncoderDiagnostics {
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
    framesEncoded: 1800,
    encodeTimeMs: 4.5,
    packetLossRate: 0,
    jitterMs: 3,
    rttMs: 12,
    availableOutgoingBitrate: 12_000_000,
    encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
    qualityLimitationReason: 'none',
    qualityLimitationDurations: null,
    qualityLimitationDurationsDelta: null,
    bottleneck: 'none',
    activeLayersCount: 1,
    activeLayerRids: [],
    ...overrides,
  };
}

function makeCaps(
  overrides: Partial<HardwareCapabilitiesReport> = {},
): HardwareCapabilitiesReport {
  return {
    detectedAt: 1_000_000,
    gpu: {
      vendor: 'AMD',
      renderer: 'AMD Radeon RX 7600',
      rawVendor: 'ATI Technologies Inc.',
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
        senderFmtpLines: [
          'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032',
          'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
        ],
        preferredSenderFmtpLines: [
          'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032',
          'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
        ],
        encodeSupported: true,
        encodePowerEfficient: true,
        encodeSmooth: true,
        decodeSupported: true,
        decodePowerEfficient: true,
      },
      {
        codec: 'vp9',
        label: 'VP9',
        senderSupported: true,
        receiverSupported: true,
        encodeSupported: true,
        encodePowerEfficient: true,
        encodeSmooth: true,
        encodeL1T1Supported: true,
        encodeL1T1PowerEfficient: true,
        encodeL1T1Smooth: true,
        encodeL1T3Supported: true,
        encodeL1T3PowerEfficient: true,
        encodeL1T3Smooth: true,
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
        encodeL1T1Supported: true,
        encodeL1T1PowerEfficient: true,
        encodeL1T1Smooth: true,
        encodeL1T3Supported: true,
        encodeL1T3PowerEfficient: true,
        encodeL1T3Smooth: true,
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
    encodeHardwareSupported: true,
    decodeHardwareSupported: true,
    preferredHardwareCodec: 'h264',
    ...overrides,
  };
}

const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  'navigator',
);
const originalRtcSenderDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  'RTCRtpSender',
);
const originalWindowDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  'window',
);

afterEach(() => {
  if (originalNavigatorDescriptor) {
    Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor);
  }
  if (originalRtcSenderDescriptor) {
    Object.defineProperty(globalThis, 'RTCRtpSender', originalRtcSenderDescriptor);
  } else {
    delete (globalThis as Record<string, unknown>).RTCRtpSender;
  }
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
  } else {
    delete (globalThis as Record<string, unknown>).window;
  }
});

describe('1. AMD RX 7600 reference preservation (1080p60)', () => {
  it('selects confirmed-hw H.264 first and keeps 1080p60 without unnecessary switches', () => {
    const caps = makeCaps();
    const queue = buildAdaptiveCodecQueue({
      hwMode: 'auto',
      caps,
      localSupportOverride: () => true,
    });

    assert.equal(queue[0]?.codec, 'h264');
    assert.equal(queue[0]?.reason, 'confirmed-hw');
    assert.equal(queue[0]?.expectedHardware, true);

    const mgr = new AdaptiveEncoderSessionManager({
      queue,
      initialCandidate: queue[0],
      cooldownMs: 4000,
    });

    for (let i = 0; i < 4; i += 1) {
      const decision = mgr.ingestAndDecide({
        diagnostics: makeLiveDiag({
          codec: 'H.264',
          encoderMode: 'hardware',
          encodeFps: 60,
          encodeTimeMs: 4.2,
          bottleneck: 'none',
        }),
        targetFps: 60,
        activeViewers: 2,
        now: 10_000 + i * 2_000,
      });
      assert.equal(decision.action, 'keep');
    }

    assert.equal(mgr.getCurrentCandidate().codec, 'h264');
    assert.equal(mgr.getSwitchAttempts(), 0);
    assert.equal(mgr.isSettled(), true);
  });
});

describe('2. NVIDIA compatibility: powerEfficient:false, H.264 sdpFmtpLine, L1T1/L1T3, OpenH264 escape', () => {
  it('does NOT discard H.264/VP9/AV1 in auto mode when MediaCapabilities reports powerEfficient: false', () => {
    const nvidiaCaps = makeCaps({
      gpu: {
        vendor: 'NVIDIA',
        renderer: 'NVIDIA GeForce RTX 3060',
        rawVendor: 'NVIDIA Corporation',
        isSoftwareRenderer: false,
        source: 'webgl',
      },
      encodeHardwareSupported: false,
      preferredHardwareCodec: null,
      codecs: [
        {
          codec: 'h264',
          label: 'H.264',
          senderSupported: true,
          receiverSupported: true,
          encodeSupported: true,
          encodePowerEfficient: false,
          encodeSmooth: true,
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
          encodeL1T1Supported: true,
          encodeL1T1PowerEfficient: false,
          encodeL1T3Supported: false,
          encodeL1T3PowerEfficient: false,
          decodeSupported: true,
          decodePowerEfficient: true,
        },
        {
          codec: 'av1',
          label: 'AV1',
          senderSupported: true,
          receiverSupported: true,
          encodeSupported: true,
          encodePowerEfficient: false,
          encodeSmooth: false,
          encodeL1T1Supported: true,
          encodeL1T1PowerEfficient: false,
          encodeL1T3Supported: false,
          encodeL1T3PowerEfficient: false,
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
    });

    const queue = buildAdaptiveCodecQueue({
      hwMode: 'auto',
      caps: nvidiaCaps,
      localSupportOverride: () => true,
    });

    assert.equal(queue[0]?.codec, 'h264');
    assert.equal(queue[0]?.reason, 'probe-hw');
    assert.equal(queue[1]?.codec, 'vp9');
    assert.equal(queue[1]?.scalabilityMode, 'L1T1');
    assert.equal(queue[2]?.codec, 'vp8');
    assert.equal(queue[2]?.reason, 'software-safe');
    assert.equal(queue[3]?.codec, 'av1');
    assert.equal(queue[3]?.scalabilityMode, 'L1T1');

    const plan = resolvePublishCodecPlan('auto', nvidiaCaps, false);
    assert.equal(plan.primaryCodec, 'h264');
    assert.equal(plan.fallbackToSoftware, false);
  });

  it('probes each H.264 sdpFmtpLine independently and prioritizes compatible HW profile lines', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaCapabilities: {
          encodingInfo: async (cfg: { video?: { contentType?: string } }) => {
            const ct = cfg.video?.contentType ?? '';
            if (ct.includes('640032')) {
              return { supported: false, powerEfficient: false, smooth: false };
            }
            if (ct.includes('42e01f')) {
              return { supported: true, powerEfficient: true, smooth: true };
            }
            return { supported: true, powerEfficient: false, smooth: true };
          },
        },
      },
    });

    const discovered: DiscoveredSenderCodec = {
      codec: 'h264',
      label: 'H.264',
      mimeTypes: ['video/H264'],
      fmtpLines: [
        'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032',
        'level-asymmetry-allowed=1;packetization-mode=0;profile-level-id=42001f',
        'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
      ],
    };

    const probed = await probeSenderFmtpLines('h264', discovered);
    assert.equal(probed.preferredFmtpLines[0], 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f');
    assert.equal(
      probed.preferredFmtpLines.some((l) => l.includes('640032')),
      false,
      'unsupported 640032 should be omitted from preferredFmtpLines',
    );
    assert.ok(
      scoreFmtpLinePreference('h264', 'packetization-mode=1;profile-level-id=640032', {
        supported: true,
        powerEfficient: true,
        smooth: true,
      }) >
        scoreFmtpLinePreference('h264', 'packetization-mode=1;profile-level-id=42001f', {
          supported: true,
          powerEfficient: false,
          smooth: true,
        }),
    );
  });

  it('selects L1T1 for VP9/AV1 unless L1T3 is confirmed supported, powerEfficient, and smooth', () => {
    const partialCaps = makeCaps({
      codecs: [
        {
          codec: 'vp9',
          label: 'VP9',
          senderSupported: true,
          receiverSupported: true,
          encodeSupported: true,
          encodePowerEfficient: true,
          encodeSmooth: true,
          encodeL1T3Supported: true,
          encodeL1T3PowerEfficient: true,
          encodeL1T3Smooth: false,
          decodeSupported: true,
          decodePowerEfficient: true,
        },
        {
          codec: 'av1',
          label: 'AV1',
          senderSupported: true,
          receiverSupported: true,
          encodeSupported: true,
          encodePowerEfficient: false,
          encodeSmooth: true,
          encodeL1T3Supported: null,
          encodeL1T3PowerEfficient: null,
          encodeL1T3Smooth: null,
          decodeSupported: true,
          decodePowerEfficient: true,
        },
      ],
    });

    assert.equal(getPreferredSvcScalabilityMode('vp9', partialCaps), 'L1T1');
    assert.equal(getPreferredSvcScalabilityMode('av1', partialCaps), 'L1T1');
    assert.equal(getPreferredSvcScalabilityMode('vp9', null), 'L1T1');
    assert.equal(getPreferredSvcScalabilityMode('vp9', makeCaps()), 'L1T3');
    assert.equal(getPreferredSvcScalabilityMode('h264', makeCaps()), undefined);
  });

  it('detects OpenH264 slow software (22fps @ 13ms) and switches quickly without oscillation', () => {
    const bottleneck = classifyOriginBottleneck({
      targetFps: 60,
      trackSettingsFps: 30,
      mediaSourceFps: 60,
      encodeFps: 22,
      sentFps: 22,
      framesEncoded: 300,
      encodeTimeMs: 13.5,
      encoderMode: 'software',
      qualityLimitationReason: 'none',
      qualityLimitationDurationsDelta: null,
      packetLossRate: 0,
      sourceHeight: 1080,
      txHeight: 1080,
    });
    assert.equal(bottleneck, 'cpu-encode');

    const check = evaluateMeasuredEncoderInefficiency({
      activeViewers: 1,
      captureFps: 60,
      targetFps: 60,
      framesEncoded: 300,
      encodeFps: 22,
      encodeTimeMs: 13.5,
      encoderMode: 'software',
      qualityLimitationReason: 'none',
      bottleneck,
      expectedHardware: false,
    });
    assert.deepEqual(check, { inefficient: true, reason: 'slow-software' });

    const queue: AdaptiveCodecCandidate[] = [
      { codec: 'h264', expectedHardware: false, reason: 'probe-hw' },
      { codec: 'vp9', scalabilityMode: 'L1T1', expectedHardware: false, reason: 'probe-hw' },
      { codec: 'vp8', expectedHardware: false, reason: 'software-safe' },
    ];
    const mgr = new AdaptiveEncoderSessionManager({ queue, cooldownMs: 4000 });

    const d1 = mgr.ingestAndDecide({
      diagnostics: makeLiveDiag({
        codec: 'H.264',
        encoderMode: 'software',
        encoderImplementation: 'OpenH264',
        trackSettingsFps: 30,
        mediaSourceFps: 60,
        captureFps: 60,
        encodeFps: 22,
        encodeTimeMs: 13.5,
        bottleneck,
      }),
      targetFps: 60,
      activeViewers: 1,
      now: 1000,
    });
    assert.equal(d1.action, 'keep');

    const d2 = mgr.ingestAndDecide({
      diagnostics: makeLiveDiag({
        codec: 'H.264',
        encoderMode: 'software',
        encoderImplementation: 'OpenH264',
        trackSettingsFps: 30,
        mediaSourceFps: 60,
        captureFps: 60,
        encodeFps: 20,
        encodeTimeMs: 14.0,
        bottleneck,
      }),
      targetFps: 60,
      activeViewers: 1,
      now: 3000,
    });
    assert.equal(d2.action, 'switch');
    assert.equal(d2.target?.codec, 'vp9');
    assert.equal(d2.target?.scalabilityMode, 'L1T1');

    mgr.confirmSwitchPublished('vp9', true);

    // Next candidate reaches 60 FPS HW and settles cleanly
    for (let i = 0; i < 3; i += 1) {
      const keep = mgr.ingestAndDecide({
        diagnostics: makeLiveDiag({
          codec: 'VP9',
          encoderMode: 'hardware',
          encodeFps: 60,
          encodeTimeMs: 4.8,
          bottleneck: 'none',
        }),
        targetFps: 60,
        activeViewers: 1,
        now: 8000 + i * 2000,
      });
      assert.equal(keep.action, 'keep');
    }
    assert.equal(mgr.isSettled(), true);
  });
});

describe('3. Intel compatibility, publisher setCodecPreferences & RTX/RED preservation', () => {
  it('orders preferred codec & H.264 fmtp first while preserving all fallbacks and RTX/RED/ULPFEC/FlexFEC', () => {
    const intelCaps = makeCaps({
      gpu: {
        vendor: 'Intel',
        renderer: 'Intel(R) UHD Graphics 770',
        rawVendor: 'Intel',
        isSoftwareRenderer: false,
        source: 'webgl',
      },
    });
    const browserCodecs = [
      { mimeType: 'video/VP8', clockRate: 90000 },
      { mimeType: 'video/rtx', clockRate: 90000, sdpFmtpLine: 'apt=96' },
      { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f' },
      { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032' },
      { mimeType: 'video/VP9', clockRate: 90000, sdpFmtpLine: 'profile-id=0' },
      { mimeType: 'video/red', clockRate: 90000 },
      { mimeType: 'video/ulpfec', clockRate: 90000 },
      { mimeType: 'video/flexfec-03', clockRate: 90000 },
    ];

    const { codecs: ordered } = buildPreferredPublisherCodecCapabilities(
      browserCodecs,
      'h264',
      intelCaps,
    );

    assert.equal(ordered.length, browserCodecs.length);
    assert.equal(ordered[0]?.mimeType, 'video/H264');
    assert.ok(ordered[0]?.sdpFmtpLine?.includes('640032'));
    assert.equal(ordered[1]?.mimeType, 'video/H264');
    assert.ok(ordered[1]?.sdpFmtpLine?.includes('42e01f'));
    assert.ok(ordered.some((c) => c.mimeType === 'video/VP8'));
    assert.ok(ordered.some((c) => c.mimeType === 'video/rtx'));
    assert.ok(ordered.some((c) => c.mimeType === 'video/red'));
    assert.ok(ordered.some((c) => c.mimeType === 'video/ulpfec'));
    assert.ok(ordered.some((c) => c.mimeType === 'video/flexfec-03'));

    Object.defineProperty(globalThis, 'RTCRtpSender', {
      configurable: true,
      value: {
        getCapabilities: () => ({ codecs: browserCodecs }),
      },
    });

    const mockSender = { track: { kind: 'video' } } as unknown as RTCRtpSender;
    let appliedToTransceiver: RTCRtpCodec[] | null = null;
    const mockRoom = {
      engine: {
        pcManager: {
          publisher: {
            pc: {
              getTransceivers: () => [
                {
                  sender: mockSender,
                  direction: 'sendonly',
                  currentDirection: null,
                  setCodecPreferences: (list: RTCRtpCodec[]) => {
                    appliedToTransceiver = list;
                  },
                },
              ],
            },
          },
        },
      },
    } as unknown as Room;

    const applyRes = applyPublisherCodecPreferences({
      room: mockRoom,
      sender: mockSender,
      targetCodec: 'h264',
      caps: intelCaps,
    });
    assert.equal(applyRes.ok, true);
    assert.equal(applyRes.applied, true);
    assert.equal((appliedToTransceiver as unknown as typeof browserCodecs)[0]?.mimeType, 'video/H264');
  });

  it('continues gracefully when setCodecPreferences or scalabilityMode is rejected', async () => {
    const browserCodecs = [
      { mimeType: 'video/VP8', clockRate: 90000 },
      { mimeType: 'video/VP9', clockRate: 90000, sdpFmtpLine: 'profile-id=0' },
      { mimeType: 'video/rtx', clockRate: 90000 },
    ];
    Object.defineProperty(globalThis, 'RTCRtpSender', {
      configurable: true,
      value: {
        getCapabilities: () => ({ codecs: browserCodecs }),
      },
    });

    const mockSender = { track: { kind: 'video' } } as unknown as RTCRtpSender;
    const rejectingRoom = {
      engine: {
        pcManager: {
          publisher: {
            pc: {
              getTransceivers: () => [
                {
                  sender: mockSender,
                  direction: 'sendonly',
                  currentDirection: null,
                  setCodecPreferences: () => {
                    throw new Error('InvalidAccessError: simulated rejection');
                  },
                },
              ],
            },
          },
        },
      },
    } as unknown as Room;

    const prefRes = applyPublisherCodecPreferences({
      room: rejectingRoom,
      sender: mockSender,
      targetCodec: 'vp9',
      caps: null,
    });
    assert.equal(prefRes.applied, false);
    assert.ok(prefRes.error?.includes('simulated rejection'));

    let appliedParams: RTCRtpSendParameters | null = null;
    const mockLocalTrack = {
      mediaStreamTrack: {
        getSettings: () => ({ width: 1920, height: 1080 }),
      },
      sender: {
        getParameters: () => ({
          encodings: [{ active: true }],
          transactionId: '1',
          codecs: [],
          headerExtensions: [],
          rtcp: {},
        }),
        setParameters: async (p: RTCRtpSendParameters) => {
          const enc = p.encodings[0] as RTCRtpEncodingParameters & {
            scalabilityMode?: string;
          };
          if (enc.scalabilityMode) {
            throw new Error('OperationError: scalabilityMode unsupported');
          }
          appliedParams = p;
        },
      },
    } as unknown as LocalVideoTrack;

    const presetRes = await enforceSenderEncodingPreset(mockLocalTrack, {
      quality: '1080p',
      fps: 60,
      nativeWidth: 1920,
      nativeHeight: 1080,
      scalabilityMode: 'L1T3',
    });

    assert.equal(presetRes.ok, true);
    assert.equal(presetRes.scalabilityModeRejected, true);
    assert.ok(appliedParams);
  });
});

describe('4. Software-only machines keep functional VP8 software fallback', () => {
  it('starts on VP8 software-safe for software GPU or disabled HW mode and locks cleanly', () => {
    const swCaps = makeCaps({
      gpu: {
        vendor: null,
        renderer: 'Google SwiftShader',
        rawVendor: 'Google Inc.',
        isSoftwareRenderer: true,
        source: 'webgl',
      },
      encodeHardwareSupported: false,
      preferredHardwareCodec: null,
    });

    const queueAuto = buildAdaptiveCodecQueue({
      hwMode: 'auto',
      caps: swCaps,
      localSupportOverride: () => true,
    });
    assert.equal(queueAuto[0]?.codec, 'vp8');
    assert.equal(queueAuto[0]?.reason, 'software-safe');

    const queueDisabled = buildAdaptiveCodecQueue({
      hwMode: 'disabled',
      caps: makeCaps(),
      localSupportOverride: () => true,
    });
    assert.equal(queueDisabled[0]?.codec, 'vp8');
    assert.equal(queueDisabled[0]?.reason, 'software-safe');

    const mgr = new AdaptiveEncoderSessionManager({
      queue: [queueAuto[0]],
      initialCandidate: queueAuto[0],
    });
    const d1 = mgr.ingestAndDecide({
      diagnostics: makeLiveDiag({
        codec: 'VP8',
        encoderMode: 'software',
        encoderImplementation: 'libvpx',
        encodeFps: 25,
        encodeTimeMs: 14,
        bottleneck: 'cpu-encode',
      }),
      targetFps: 60,
      activeViewers: 1,
      now: 1000,
    });
    const d2 = mgr.ingestAndDecide({
      diagnostics: makeLiveDiag({
        codec: 'VP8',
        encoderMode: 'software',
        encoderImplementation: 'libvpx',
        encodeFps: 25,
        encodeTimeMs: 14,
        bottleneck: 'cpu-encode',
      }),
      targetFps: 60,
      activeViewers: 1,
      now: 3000,
    });
    assert.equal(d1.action, 'keep');
    assert.equal(d2.action, 'keep');
    assert.equal(mgr.isLockedToBest(), true);
    assert.equal(mgr.getCurrentCandidate().codec, 'vp8');
  });
});

describe('5. Codec publish failure & deferred demotion recovery', () => {
  it('never demotes the previous working codec until the new codec publishes, and recovers cleanly on failure', async () => {
    const queue: AdaptiveCodecCandidate[] = [
      { codec: 'h264', expectedHardware: false, reason: 'probe-hw' },
      { codec: 'vp9', scalabilityMode: 'L1T1', expectedHardware: false, reason: 'probe-hw' },
      { codec: 'vp8', expectedHardware: false, reason: 'software-safe' },
    ];
    const mgr = new AdaptiveEncoderSessionManager({ queue, cooldownMs: 4000 });

    mgr.ingestAndDecide({
      diagnostics: makeLiveDiag({
        codec: 'H.264',
        encoderMode: 'software',
        encodeFps: 24,
        encodeTimeMs: 14,
        bottleneck: 'cpu-encode',
      }),
      targetFps: 60,
      activeViewers: 1,
      now: 1000,
    });
    const switchDecision = mgr.ingestAndDecide({
      diagnostics: makeLiveDiag({
        codec: 'H.264',
        encoderMode: 'software',
        encodeFps: 24,
        encodeTimeMs: 14,
        bottleneck: 'cpu-encode',
      }),
      targetFps: 60,
      activeViewers: 1,
      now: 3000,
    });
    assert.equal(switchDecision.action, 'switch');
    assert.equal(switchDecision.target?.codec, 'vp9');

    // Demotion MUST NOT happen before confirmSwitchPublished
    assert.equal(mgr.getDemotedCodecs().has('h264'), false);

    const mockRawVideoTrack = { readyState: 'live' } as unknown as MediaStreamTrack;
    const mockRoom = {
      state: ConnectionState.Connected,
      localParticipant: {
        unpublishTrack: async () => undefined,
        publishTrack: async (_track: MediaStreamTrack, opts?: TrackPublishOptions) => {
          if (opts?.videoCodec === 'vp9') {
            throw new Error('Simulated SFU rejection on VP9');
          }
          return {
            videoTrack: {
              kind: Track.Kind.Video,
              codec: opts?.videoCodec,
            } as unknown as LocalVideoTrack,
          } as never;
        },
      },
    };

    const swapRes = await switchLiveKitPublishCodecSafely({
      room: mockRoom,
      rawVideoTrack: mockRawVideoTrack,
      targetCandidate: switchDecision.target!,
      previousCandidate: queue[0],
      buildPublishOptions: (candidate) => ({
        videoCodec: candidate.codec,
        scalabilityMode: candidate.scalabilityMode,
      }),
    });

    assert.equal(swapRes.ok, false);
    assert.equal(swapRes.recoveredToFallback, true);
    assert.equal(swapRes.publishedCodec, 'h264');

    mgr.revertFailedSwitch('vp9', swapRes.appliedCandidate ?? queue[0], 4000);
    assert.equal(mgr.getDemotedCodecs().has('vp9'), true);
    assert.equal(mgr.getDemotedCodecs().has('h264'), false);
    assert.equal(mgr.getCurrentCandidate().codec, 'h264');

    // Subsequent queue rebuild excluding demotedCodecs retains H.264 and skips failed VP9
    const rebuilt = buildAdaptiveCodecQueue({
      hwMode: 'auto',
      caps: makeCaps({ encodeHardwareSupported: false, preferredHardwareCodec: null }),
      avoidCodecs: mgr.getDemotedCodecs(),
      localSupportOverride: () => true,
    });
    assert.equal(rebuilt.some((c) => c.codec === 'vp9'), false);
    assert.equal(rebuilt.some((c) => c.codec === 'h264'), true);

    // And when a switch succeeds, demotion IS confirmed cleanly
    const mgr2 = new AdaptiveEncoderSessionManager({ queue, cooldownMs: 1000 });
    for (let i = 0; i < 2; i += 1) {
      mgr2.ingestAndDecide({
        diagnostics: makeLiveDiag({
          codec: 'H.264',
          encoderMode: 'software',
          encodeFps: 20,
          encodeTimeMs: 15,
          bottleneck: 'cpu-encode',
        }),
        targetFps: 60,
        activeViewers: 1,
        now: 1000 + i * 2000,
      });
    }
    mgr2.confirmSwitchPublished('vp9', true);
    assert.equal(mgr2.getDemotedCodecs().has('h264'), true);
  });
});

describe('6. Zero-viewer real-sample evaluation safety', () => {
  it('ignores 0-viewer idle/no-frame intervals and never false-stalls', () => {
    const queue: AdaptiveCodecCandidate[] = [
      { codec: 'h264', expectedHardware: false, reason: 'probe-hw' },
      { codec: 'vp8', expectedHardware: false, reason: 'software-safe' },
    ];
    const mgr = new AdaptiveEncoderSessionManager({ queue });

    const idleDecision = mgr.ingestAndDecide({
      diagnostics: makeLiveDiag({
        framesEncoded: 0,
        encodeFps: 0,
        captureFps: 60,
        mediaSourceFps: 60,
      }),
      targetFps: 60,
      activeViewers: 0,
      now: 2000,
    });
    assert.equal(idleDecision.action, 'keep');
    assert.equal(mgr.getMeasuredRecords().length, 0);
  });

  it('evaluates and switches at 0 viewers ONLY when real active encoding samples exist', () => {
    const queue: AdaptiveCodecCandidate[] = [
      { codec: 'h264', expectedHardware: false, reason: 'probe-hw' },
      { codec: 'vp8', expectedHardware: false, reason: 'software-safe' },
    ];
    const mgr = new AdaptiveEncoderSessionManager({ queue });

    const s1 = mgr.ingestAndDecide({
      diagnostics: makeLiveDiag({
        codec: 'H.264',
        encoderMode: 'software',
        encoderImplementation: 'OpenH264',
        captureFps: 60,
        mediaSourceFps: 60,
        framesEncoded: 120,
        encodeFps: 18,
        encodeTimeMs: 16,
        bottleneck: 'cpu-encode',
      }),
      targetFps: 60,
      activeViewers: 0,
      now: 2000,
    });
    assert.equal(s1.action, 'keep');

    const s2 = mgr.ingestAndDecide({
      diagnostics: makeLiveDiag({
        codec: 'H.264',
        encoderMode: 'software',
        encoderImplementation: 'OpenH264',
        captureFps: 60,
        mediaSourceFps: 60,
        framesEncoded: 240,
        encodeFps: 18,
        encodeTimeMs: 16,
        bottleneck: 'cpu-encode',
      }),
      targetFps: 60,
      activeViewers: 0,
      now: 4000,
    });
    assert.equal(s2.action, 'switch');
    assert.equal(s2.target?.codec, 'vp8');
    assert.equal(mgr.getMeasuredRecords().length, 1);
  });
});

describe('7. Bitrate presets (1080p60/720p60), maintain-framerate, manual bitrate & packet-loss-only controller', () => {
  it('uses updated 9 Mbps (1080p60) & 5 Mbps (720p60) presets, keeps other tiers, and resolves manual Mbps overrides', () => {
    assert.equal(QUALITY_PRESETS['1080p'].bitrate60, 9_000_000);
    assert.equal(QUALITY_PRESETS['720p'].bitrate60, 5_000_000);
    assert.equal(QUALITY_PRESETS['1080p'].bitrate30, 4_000_000);
    assert.equal(QUALITY_PRESETS['720p'].bitrate30, 2_000_000);
    assert.equal(QUALITY_PRESETS['480p'].bitrate60, 1_400_000);

    assert.equal(getBitrateForPreset('1080p', 60), 9_000_000);
    assert.equal(getBitrateForPreset('720p', 60), 5_000_000);

    assert.equal(resolveTargetBitrateBps('1080p', 60, null), 9_000_000);
    assert.equal(resolveTargetBitrateBps('1080p', 60, 15), 15_000_000);
    assert.equal(resolveTargetBitrateBps('720p', 60, 3), 3_000_000);
    assert.equal(resolveTargetBitrateBps('1080p', 60, 30), 30_000_000);

    const planManual = buildScreenShareLayerPlan({
      quality: '1080p',
      fps: 60,
      nativeWidth: 1920,
      nativeHeight: 1080,
      manualBitrateMbps: 18,
    });
    assert.equal(planManual.maxBitrate, 18_000_000);
  });

  it('uses maintain-framerate at >=60 FPS and applies manual maxBitrate in place via sender.setParameters', async () => {
    assert.equal(resolveBroadcastDegradationPreference('1080p', 60), 'maintain-framerate');
    assert.equal(resolveBroadcastDegradationPreference('720p', 60), 'maintain-framerate');
    assert.equal(resolveBroadcastDegradationPreference('1080p', 30), 'maintain-resolution');

    let storedParams: RTCRtpSendParameters = {
      encodings: [{ active: true, maxBitrate: 9_000_000 }],
      transactionId: 'tx-1',
      codecs: [],
      headerExtensions: [],
      rtcp: {},
    };

    const mockTrack = {
      mediaStreamTrack: {
        getSettings: () => ({ width: 1920, height: 1080, frameRate: 60 }),
      },
      sender: {
        getParameters: () => structuredClone(storedParams),
        setParameters: async (next: RTCRtpSendParameters) => {
          storedParams = structuredClone(next);
        },
        getStats: async () => new Map(),
      },
    } as unknown as LocalVideoTrack;

    const autoRes = await enforceSenderEncodingPreset(mockTrack, {
      quality: '1080p',
      fps: 60,
      nativeWidth: 1920,
      nativeHeight: 1080,
      manualBitrateMbps: null,
    });
    assert.equal(autoRes.ok, true);
    assert.equal(storedParams.degradationPreference, 'maintain-framerate');
    assert.equal(storedParams.encodings[0]?.maxBitrate, 9_000_000);
    assert.equal(storedParams.encodings[0]?.maxFramerate, 60);

    const manualRes = await enforceSenderEncodingPreset(mockTrack, {
      quality: '1080p',
      fps: 60,
      nativeWidth: 1920,
      nativeHeight: 1080,
      manualBitrateMbps: 20,
    });
    assert.equal(manualRes.ok, true);
    assert.equal(storedParams.encodings[0]?.maxBitrate, 20_000_000);

    const diagRes = await readLiveEncoderDiagnostics(mockTrack, null, null, 60);
    assert.equal(diagRes.diagnostics.senderMaxBitrateBps, 20_000_000);
  });

  it('BroadcasterBitrateController ignores bandwidth-only limitation and caps loss reduction at 0.75', () => {
    const controller = new BroadcasterBitrateController(12_000_000);

    // 10 consecutive bandwidth-limited samples with 0% packet loss must keep scale at 1.0
    for (let i = 0; i < 10; i += 1) {
      const res = controller.evaluateSample(
        {
          lossRate: 0,
          retransmitRate: 0,
          jitterMs: 12,
          rttMs: 40,
          bandwidthLimited: true,
          targetBitrateBps: 2_000_000,
        },
        ConnectionQuality.Good,
        10_000 + i * 2_000,
      );
      assert.equal(res.changed, false);
      assert.equal(res.nextScale, 1.0);
    }

    // Real packet loss reduces bitrate, but never below 0.75
    for (let i = 0; i < 20; i += 1) {
      controller.evaluateSample(
        {
          lossRate: 0.12,
          retransmitRate: 0.15,
          jitterMs: 30,
          rttMs: 90,
          bandwidthLimited: true,
          targetBitrateBps: 4_000_000,
        },
        ConnectionQuality.Poor,
        40_000 + i * 2_000,
      );
    }
    assert.equal(controller.getCurrentScale(), 0.75);
  });
});

describe('8. Broadcaster circular diagnostic history (150 samples) & candidate-pair availableOutgoingBitrate', () => {
  it('stores at most 150 samples in chronological circular order and exposes window.__BLACK_STREAM_DIAGNOSTICS__.broadcaster.history', () => {
    assert.equal(BROADCASTER_DIAGNOSTIC_HISTORY_CAPACITY, 150);

    const history = new BroadcasterDiagnosticHistoryBuffer(150);
    for (let i = 0; i < 165; i += 1) {
      const sample = createBroadcasterDiagnosticSample(
        makeLiveDiag({
          encodeFps: 50 + (i % 11),
          bitrateBps: (5 + (i % 6)) * 1_000_000,
          availableOutgoingBitrate: 15_000_000 + i * 1000,
        }),
        1_700_000_000_000 + i * 2_000,
      );
      history.push(sample);
    }

    assert.equal(history.length, 150);
    const items = history.toArray();
    assert.equal(items.length, 150);
    // First 15 samples (0..14) evicted, oldest remaining is i=15
    assert.equal(items[0]?.availableOutgoingBitrate, 15_015_000);
    assert.equal(items[149]?.availableOutgoingBitrate, 15_164_000);
    assert.equal(items[0]?.horario, new Date(1_700_000_000_000 + 15 * 2_000).toISOString());

    const mockWindow: { __BLACK_STREAM_DIAGNOSTICS__?: BlackStreamDiagnosticsStore } = {};
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: mockWindow,
    });

    updateBroadcasterDiagnostics({
      updatedAt: 1_700_000_328_000,
      roomName: 'room-test',
      targetQuality: '1080p',
      targetFps: 60,
      diagnostics: makeLiveDiag(),
      history: items,
    });

    assert.equal(mockWindow.__BLACK_STREAM_DIAGNOSTICS__?.broadcaster?.history.length, 150);
    assert.equal(
      mockWindow.__BLACK_STREAM_DIAGNOSTICS__?.broadcaster?.history[0]?.availableOutgoingBitrate,
      15_015_000,
    );
  });

  it('extracts availableOutgoingBitrate from the selected candidate-pair in getStats()', async () => {
    const mockStats = new Map<string, Record<string, unknown>>([
      ['t1', { id: 't1', type: 'transport', selectedCandidatePairId: 'cp-selected' }],
      [
        'cp-other',
        {
          id: 'cp-other',
          type: 'candidate-pair',
          nominated: false,
          state: 'succeeded',
          availableOutgoingBitrate: 4_000_000,
        },
      ],
      [
        'cp-selected',
        {
          id: 'cp-selected',
          type: 'candidate-pair',
          nominated: true,
          state: 'succeeded',
          availableOutgoingBitrate: 18_450_000,
        },
      ],
      [
        'ms1',
        {
          id: 'ms1',
          type: 'media-source',
          kind: 'video',
          width: 1920,
          height: 1080,
          framesPerSecond: 60,
        },
      ],
      [
        'ob1',
        {
          id: 'ob1',
          type: 'outbound-rtp',
          kind: 'video',
          mediaType: 'video',
          timestamp: 2000,
          bytesSent: 1_000_000,
          framesEncoded: 120,
          framesSent: 120,
          framesPerSecond: 60,
          frameWidth: 1920,
          frameHeight: 1080,
          mediaSourceId: 'ms1',
          qualityLimitationReason: 'none',
          active: true,
        },
      ],
    ]);

    const mockTrack = {
      mediaStreamTrack: {
        getSettings: () => ({ width: 1920, height: 1080, frameRate: 60 }),
      },
      sender: {
        getParameters: () => ({ encodings: [{ active: true, maxBitrate: 9_000_000 }] }),
        getStats: async () => mockStats,
      },
    } as unknown as LocalVideoTrack;

    const res = await readLiveEncoderDiagnostics(mockTrack, null, null, 60);
    assert.equal(res.diagnostics.availableOutgoingBitrate, 18_450_000);
    assert.equal(res.diagnostics.mediaSourceFps, 60);
    assert.equal(res.diagnostics.encodeFps, 60);

    const sample = createBroadcasterDiagnosticSample(res.diagnostics, 1_700_000_000_000);
    assert.deepEqual(Object.keys(sample), [
      'horario',
      'mediaSourceFps',
      'encodeFps',
      'sentFps',
      'bitrateBps',
      'encodeTimeMs',
      'qualityLimitationReason',
      'packetLossRate',
      'rttMs',
      'jitterMs',
      'availableOutgoingBitrate',
    ]);
    assert.equal(sample.availableOutgoingBitrate, 18_450_000);
  });
});

function makeViewerTelemetry(
  overrides: Partial<ViewerInternalTelemetry> = {},
): ViewerInternalTelemetry {
  return {
    timestamp: 1000,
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
    receivedBitrateBps: 8_500_000,
    availableIncomingBitrateBps: 25_000_000,
    jitterMs: 3,
    jitterBufferMs: 12,
    playoutDelayMs: 60,
    freezeDelta: 0,
    pauseDelta: 0,
    decoderImplementation: 'MediaFoundation',
    decoderMode: 'hardware',
    codec: 'H.264',
    decodeTimeMs: 3.5,
    ...overrides,
  };
}

describe('Part A: BroadcasterPerformanceProtectionController & sender scaling', () => {
  it('stays completely idle under healthy conditions and never reduces when encodeFps >= 0.9 * target or bottleneck is capture', () => {
    const ctrl = new BroadcasterPerformanceProtectionController();
    assert.equal(ctrl.isEnabled(), true);
    assert.equal(ctrl.getScaleStep(), 1);

    // 1. Healthy samples: zero changes
    for (let i = 0; i < 10; i++) {
      const res = ctrl.evaluate({
        diagnostics: makeLiveDiag({ encodeTimeMs: 4.5, encodeFps: 60, mediaSourceFps: 60 }),
        targetQuality: '1080p',
        targetFps: 60,
        nativeWidth: 1920,
        nativeHeight: 1080,
        hasSimulcastLayers: true,
        hasActiveExtraLayers: true,
        now: 10_000 + i * 2000,
      });
      assert.equal(res.changed, false);
      assert.equal(ctrl.getScaleStep(), 1);
      assert.equal(ctrl.areExtraLayersDisabled(), false);
    }

    // 2. encodeFps >= 0.9 * targetFps (54 >= 54), even with encodeTimeMs > 18: never reduces
    for (let i = 0; i < 6; i++) {
      const res = ctrl.evaluate({
        diagnostics: makeLiveDiag({ encodeTimeMs: 22, encodeFps: 55, mediaSourceFps: 58 }),
        targetQuality: '1080p',
        targetFps: 60,
        nativeWidth: 1920,
        nativeHeight: 1080,
        hasSimulcastLayers: true,
        hasActiveExtraLayers: true,
        now: 40_000 + i * 2000,
      });
      assert.equal(res.changed, false);
      assert.equal(ctrl.getScaleStep(), 1);
      assert.equal(ctrl.areExtraLayersDisabled(), false);
    }

    // 3. Capture bottleneck (low mediaSourceFps with low encodeTimeMs / bottleneck: 'capture'): never reduces
    for (let i = 0; i < 6; i++) {
      const res = ctrl.evaluate({
        diagnostics: makeLiveDiag({
          mediaSourceFps: 30,
          encodeFps: 30,
          encodeTimeMs: 19,
          bottleneck: 'capture',
        }),
        targetQuality: '1080p',
        targetFps: 60,
        nativeWidth: 1920,
        nativeHeight: 1080,
        hasSimulcastLayers: true,
        hasActiveExtraLayers: true,
        now: 70_000 + i * 2000,
      });
      assert.equal(res.changed, false);
      assert.equal(ctrl.getScaleStep(), 1);
      assert.equal(ctrl.areExtraLayersDisabled(), false);
    }
  });

  it('disables extra simulcast layers first, then steps 1.0 -> 1.5 -> 2.0 respecting >= 540p and 20s cooldown, and recovers after 15 healthy samples', () => {
    const ctrl = new BroadcasterPerformanceProtectionController();
    let now = 100_000;

    // 4 consecutive stressed samples -> disables extra simulcast layers first (keeps primary 1080p)
    for (let i = 0; i < PERFORMANCE_PROTECTION_REDUCE_SAMPLES - 1; i++) {
      const res = ctrl.evaluate({
        diagnostics: makeLiveDiag({ encodeTimeMs: 21, encodeFps: 42, mediaSourceFps: 60 }),
        targetQuality: '1080p',
        targetFps: 60,
        nativeWidth: 1920,
        nativeHeight: 1080,
        hasSimulcastLayers: true,
        hasActiveExtraLayers: true,
        now: (now += 2000),
      });
      assert.equal(res.changed, false);
    }
    const disableExtra = ctrl.evaluate({
      diagnostics: makeLiveDiag({ encodeTimeMs: 22, encodeFps: 40, mediaSourceFps: 60 }),
      targetQuality: '1080p',
      targetFps: 60,
      nativeWidth: 1920,
      nativeHeight: 1080,
      hasSimulcastLayers: true,
      hasActiveExtraLayers: true,
      now: (now += 2000),
    });
    assert.equal(disableExtra.changed, true);
    assert.equal(disableExtra.state.extraLayersDisabled, true);
    assert.equal(disableExtra.state.scaleStep, 1);
    assert.equal(disableExtra.state.lastEvent, 'disabled-extra-layers');

    // Within 20s cooldown, even 4 stressed samples cannot step down
    for (let i = 0; i < 5; i++) {
      const res = ctrl.evaluate({
        diagnostics: makeLiveDiag({ encodeTimeMs: 22, encodeFps: 40, mediaSourceFps: 60 }),
        targetQuality: '1080p',
        targetFps: 60,
        nativeWidth: 1920,
        nativeHeight: 1080,
        hasSimulcastLayers: true,
        hasActiveExtraLayers: false,
        now: (now += 2000),
      });
      assert.equal(res.changed, false);
      assert.equal(ctrl.getScaleStep(), 1);
    }

    // After 20s cooldown passes, next stressed sample triggers step 1.0 -> 1.5 (1280x720)
    now += PERFORMANCE_PROTECTION_COOLDOWN_MS;
    const step15 = ctrl.evaluate({
      diagnostics: makeLiveDiag({ encodeTimeMs: 24, encodeFps: 38, mediaSourceFps: 60 }),
      targetQuality: '1080p',
      targetFps: 60,
      nativeWidth: 1920,
      nativeHeight: 1080,
      hasSimulcastLayers: true,
      hasActiveExtraLayers: false,
      now,
    });
    assert.equal(step15.changed, true);
    assert.equal(step15.state.scaleStep, 1.5);
    assert.equal(step15.state.sentHeight, 720);
    assert.equal(step15.state.lastEvent, 'step-down');

    // Step 1.5 -> 2.0 (960x540) after cooldown + 4 stressed samples
    now += PERFORMANCE_PROTECTION_COOLDOWN_MS;
    for (let i = 0; i < PERFORMANCE_PROTECTION_REDUCE_SAMPLES - 1; i++) {
      const r = ctrl.evaluate({
        diagnostics: makeLiveDiag({ encodeTimeMs: 24, encodeFps: 38, mediaSourceFps: 60 }),
        targetQuality: '1080p',
        targetFps: 60,
        nativeWidth: 1920,
        nativeHeight: 1080,
        hasSimulcastLayers: true,
        hasActiveExtraLayers: false,
        now: (now += 2000),
      });
      assert.equal(r.changed, false);
    }
    const step20 = ctrl.evaluate({
      diagnostics: makeLiveDiag({ encodeTimeMs: 24, encodeFps: 38, mediaSourceFps: 60 }),
      targetQuality: '1080p',
      targetFps: 60,
      nativeWidth: 1920,
      nativeHeight: 1080,
      hasSimulcastLayers: true,
      hasActiveExtraLayers: false,
      now: (now += 2000),
    });
    assert.equal(step20.changed, true);
    assert.equal(step20.state.scaleStep, 2);
    assert.equal(step20.state.sentHeight, 540);

    // 720p must never drop below 540p (720 / 1.5 = 480 < 540, so blocked)
    const ctrl720 = new BroadcasterPerformanceProtectionController();
    for (let i = 0; i < PERFORMANCE_PROTECTION_REDUCE_SAMPLES; i++) {
      ctrl720.evaluate({
        diagnostics: makeLiveDiag({ encodeTimeMs: 24, encodeFps: 38, mediaSourceFps: 60 }),
        targetQuality: '720p',
        targetFps: 60,
        nativeWidth: 1280,
        nativeHeight: 720,
        hasSimulcastLayers: false,
        hasActiveExtraLayers: false,
        now: 10_000 + i * 2000,
      });
    }
    assert.equal(ctrl720.getScaleStep(), 1);

    // Recovery: requires 15 consecutive healthy samples (encodeTimeMs < 10 && encodeFps >= 0.9 * target) + 20s cooldown
    now += PERFORMANCE_PROTECTION_COOLDOWN_MS;
    for (let i = 0; i < PERFORMANCE_PROTECTION_RECOVER_SAMPLES - 1; i++) {
      const r = ctrl.evaluate({
        diagnostics: makeLiveDiag({ encodeTimeMs: 6, encodeFps: 56, mediaSourceFps: 60 }),
        targetQuality: '1080p',
        targetFps: 60,
        nativeWidth: 1920,
        nativeHeight: 1080,
        hasSimulcastLayers: true,
        hasActiveExtraLayers: false,
        now: (now += 2000),
      });
      assert.equal(r.changed, false);
    }
    const recoverTo15 = ctrl.evaluate({
      diagnostics: makeLiveDiag({ encodeTimeMs: 6, encodeFps: 56, mediaSourceFps: 60 }),
      targetQuality: '1080p',
      targetFps: 60,
      nativeWidth: 1920,
      nativeHeight: 1080,
      hasSimulcastLayers: true,
      hasActiveExtraLayers: false,
      now: (now += 2000),
    });
    assert.equal(recoverTo15.changed, true);
    assert.equal(recoverTo15.state.scaleStep, 1.5);
    assert.equal(recoverTo15.state.lastEvent, 'step-up');

    // Step up 1.5 -> 1.0 then restore extra simulcast layers
    now += PERFORMANCE_PROTECTION_COOLDOWN_MS;
    for (let i = 0; i < PERFORMANCE_PROTECTION_RECOVER_SAMPLES; i++) {
      ctrl.evaluate({
        diagnostics: makeLiveDiag({ encodeTimeMs: 5, encodeFps: 58, mediaSourceFps: 60 }),
        targetQuality: '1080p',
        targetFps: 60,
        nativeWidth: 1920,
        nativeHeight: 1080,
        hasSimulcastLayers: true,
        hasActiveExtraLayers: false,
        now: (now += 2000),
      });
    }
    assert.equal(ctrl.getScaleStep(), 1);

    now += PERFORMANCE_PROTECTION_COOLDOWN_MS;
    let restoreEval = null;
    for (let i = 0; i < PERFORMANCE_PROTECTION_RECOVER_SAMPLES; i++) {
      restoreEval = ctrl.evaluate({
        diagnostics: makeLiveDiag({ encodeTimeMs: 5, encodeFps: 59, mediaSourceFps: 60 }),
        targetQuality: '1080p',
        targetFps: 60,
        nativeWidth: 1920,
        nativeHeight: 1080,
        hasSimulcastLayers: true,
        hasActiveExtraLayers: false,
        now: (now += 2000),
      });
    }
    assert.equal(restoreEval?.changed, true);
    assert.equal(restoreEval?.restoreExtraLayers, true);
    assert.equal(ctrl.areExtraLayersDisabled(), false);

    // Turning protection OFF resets step to 1 and restores layers; history attaches event
    const sampleWithEvent = createBroadcasterDiagnosticSample(
      makeLiveDiag(),
      now,
      {
        ativa: true,
        degrau: 1.5,
        resolucaoEnviada: '1280×720',
        camadasExtrasDesligadas: true,
        evento: 'step-down',
        motivo: 'Teste',
      },
    );
    assert.equal(sampleWithEvent.protecaoDesempenho?.degrau, 1.5);
    assert.equal(sampleWithEvent.protecaoDesempenho?.evento, 'step-down');
  });

  it('multiplies preset scaleResolutionDownBy instead of replacing it, and toggles extra simulcast layers on sender', async () => {
    let latestParams: RTCRtpSendParameters = {
      encodings: [
        { rid: 'q', active: true, maxBitrate: 1_000_000, maxFramerate: 30 },
        { rid: 'h', active: true, maxBitrate: 2_500_000, maxFramerate: 30 },
        { rid: 'f', active: true, maxBitrate: 9_000_000, maxFramerate: 60 },
      ],
      headerExtensions: [],
      rtcp: {},
      codecs: [],
      transactionId: 'tx-1',
    };
    const mockTrack = {
      mediaStreamTrack: {
        getSettings: () => ({ width: 2560, height: 1440, frameRate: 60 }),
      },
      sender: {
        getParameters: () => structuredClone(latestParams),
        setParameters: async (next: RTCRtpSendParameters) => {
          latestParams = structuredClone(next);
        },
      },
    } as unknown as LocalVideoTrack;

    // 1440p -> 1080p already requires 1.333 scale down; step 1.5 multiplies it (~2.0) and disables q/h layers
    const res = await enforceSenderEncodingPreset(mockTrack, {
      quality: '1080p',
      fps: 60,
      nativeWidth: 2560,
      nativeHeight: 1440,
      performanceScaleStep: 1.5,
      disableExtraSimulcastLayers: true,
    });
    assert.equal(res.ok, true);
    assert.equal(latestParams.encodings[0].active, false);
    assert.equal(latestParams.encodings[1].active, false);
    assert.equal(latestParams.encodings[2].active, true);
    assert.ok(Math.abs((latestParams.encodings[2].scaleResolutionDownBy ?? 0) - 2) < 0.01);
    assert.equal(latestParams.encodings[2].maxFramerate, 60);
    assert.equal(latestParams.encodings[2].maxBitrate, 9_000_000);

    // Restoring extra layers reactivates q and h with exact simulcast settings
    const restoreRes = await enforceSenderEncodingPreset(mockTrack, {
      quality: '1080p',
      fps: 60,
      nativeWidth: 2560,
      nativeHeight: 1440,
      performanceScaleStep: 1,
      disableExtraSimulcastLayers: false,
      restoreExtraSimulcastLayers: true,
    });
    assert.equal(restoreRes.ok, true);
    assert.equal(latestParams.encodings[0].active, true);
    assert.equal(latestParams.encodings[1].active, true);
    assert.equal(latestParams.encodings[2].active, true);
    assert.equal(latestParams.encodings[0].maxBitrate, 1_000_000);
    assert.equal(latestParams.encodings[1].maxBitrate, 2_500_000);
    assert.equal(latestParams.encodings[2].maxBitrate, 9_000_000);
    assert.equal(latestParams.encodings[0].maxFramerate, 30);
    assert.equal(latestParams.encodings[1].maxFramerate, 30);
    assert.equal(latestParams.encodings[2].maxFramerate, 60);
  });
});

describe('Part C: Simulcast layers, top-layer readback & Automático viewer stability', () => {
  it('builds 480p (~1 Mbps/30fps) + 720p (~2.5 Mbps/30fps) simulcast layers for 1080p60 while preserving primary 9 Mbps / 60 fps', () => {
    const plan1080 = buildScreenShareLayerPlan({
      quality: '1080p',
      fps: 60,
      nativeWidth: 1920,
      nativeHeight: 1080,
    });
    assert.equal(plan1080.maxBitrate, 9_000_000);
    assert.equal(plan1080.simulcastLayers.length, 2);
    assert.equal(plan1080.simulcastLayers[0].height, 480);
    assert.equal(plan1080.simulcastLayers[0].encoding.maxBitrate, 1_000_000);
    assert.equal(plan1080.simulcastLayers[0].encoding.maxFramerate, 30);
    assert.equal(plan1080.simulcastLayers[1].height, 720);
    assert.equal(plan1080.simulcastLayers[1].encoding.maxBitrate, 2_500_000);
    assert.equal(plan1080.simulcastLayers[1].encoding.maxFramerate, 30);

    assert.equal(resolveLayerFpsForEncoding('720p', '1080p', 60), 30);
    assert.equal(resolveLayerFpsForEncoding('1080p', '1080p', 60), 60);

    const plan720 = buildScreenShareLayerPlan({
      quality: '720p',
      fps: 60,
      nativeWidth: 1280,
      nativeHeight: 720,
    });
    assert.equal(plan720.maxBitrate, 5_000_000);
    assert.equal(plan720.simulcastLayers.length, 1);
    assert.equal(plan720.simulcastLayers[0].height, 480);
    assert.equal(plan720.simulcastLayers[0].encoding.maxBitrate, 1_000_000);
    assert.equal(plan720.simulcastLayers[0].encoding.maxFramerate, 30);

    const plan480 = buildScreenShareLayerPlan({
      quality: '480p',
      fps: 60,
      nativeWidth: 854,
      nativeHeight: 480,
    });
    assert.equal(plan480.simulcastLayers.length, 0);
  });

  it('readLiveEncoderDiagnostics reports primary top-layer senderMaxBitrateBps instead of 480p encodings[0]', async () => {
    const mockStats = new Map<string, Record<string, unknown>>([
      [
        'ob_f',
        {
          id: 'ob_f',
          type: 'outbound-rtp',
          kind: 'video',
          mediaType: 'video',
          rid: 'f',
          timestamp: 2000,
          bytesSent: 1_000_000,
          framesEncoded: 120,
          framesSent: 120,
          framesPerSecond: 60,
          frameWidth: 1920,
          frameHeight: 1080,
          qualityLimitationReason: 'none',
          active: true,
        },
      ],
    ]);

    const mockTrack = {
      mediaStreamTrack: {
        getSettings: () => ({ width: 1920, height: 1080, frameRate: 60 }),
      },
      sender: {
        getParameters: () => ({
          encodings: [
            { rid: 'q', active: true, maxBitrate: 1_000_000 },
            { rid: 'h', active: true, maxBitrate: 2_500_000 },
            { rid: 'f', active: true, maxBitrate: 9_000_000 },
          ],
        }),
        getStats: async () => mockStats,
      },
    } as unknown as LocalVideoTrack;

    const res = await readLiveEncoderDiagnostics(mockTrack, null, null, 60);
    assert.equal(res.diagnostics.senderMaxBitrateBps, 9_000_000);
  });

  it('viewer Automático keeps highest layer on mobile/small viewports and mild jitter, stepping down ONLY on severeProblem', () => {
    assert.equal(
      resolveViewportQualityCap({
        stageWidth: 360,
        stageHeight: 202,
        devicePixelRatio: 2,
        isFullscreen: false,
        availableQualities: [VideoQuality.LOW, VideoQuality.MEDIUM, VideoQuality.HIGH],
      }),
      VideoQuality.HIGH,
    );

    const controller = new AdvancedViewerAdaptiveController();
    controller.syncAppliedPreferences(VideoQuality.HIGH, 0);
    // Mild jitter (40 ms) and mild loss (3%) -> networkStressed, NOT severeProblem -> stays HIGH
    for (let i = 0; i < 6; i++) {
      const decision = controller.evaluateTelemetry({
        telemetry: makeViewerTelemetry({ lossRate: 0.03, jitterMs: 40 }),
        autoQualityEnabled: true,
        autoFpsEnabled: true,
        connectionQuality: ConnectionQuality.Good,
        hasSimulcast: true,
        availableQualities: [VideoQuality.LOW, VideoQuality.MEDIUM, VideoQuality.HIGH],
        now: 1000 + i * 2000,
      });
      assert.equal(decision.targetQuality, VideoQuality.HIGH);
      assert.equal(decision.qualityChanged, false);
    }

    // Severe problem (lossRate >= 8% sustained for 2 samples) -> steps down HIGH -> MEDIUM
    controller.evaluateTelemetry({
      telemetry: makeViewerTelemetry({ lossRate: 0.1, freezeDelta: 2 }),
      autoQualityEnabled: true,
      autoFpsEnabled: true,
      connectionQuality: ConnectionQuality.Poor,
      hasSimulcast: true,
      availableQualities: [VideoQuality.LOW, VideoQuality.MEDIUM, VideoQuality.HIGH],
      now: 20_000,
    });
    const downDecision = controller.evaluateTelemetry({
      telemetry: makeViewerTelemetry({ lossRate: 0.1, freezeDelta: 2 }),
      autoQualityEnabled: true,
      autoFpsEnabled: true,
      connectionQuality: ConnectionQuality.Poor,
      hasSimulcast: true,
      availableQualities: [VideoQuality.LOW, VideoQuality.MEDIUM, VideoQuality.HIGH],
      now: 22_000,
    });
    assert.equal(downDecision.targetQuality, VideoQuality.MEDIUM);
    assert.equal(downDecision.qualityChanged, true);
  });
});

function createMockMediaTrack(opts: {
  kind: 'video' | 'audio';
  id?: string;
  readyState?: MediaStreamTrackState;
  width?: number;
  height?: number;
  frameRate?: number;
  channelCount?: number;
  displaySurface?: string;
}): MediaStreamTrack & { stoppedCount: number } {
  const state = {
    readyState: opts.readyState ?? ('live' as MediaStreamTrackState),
    stoppedCount: 0,
  };
  return {
    kind: opts.kind,
    id: opts.id ?? `${opts.kind}-${Math.random().toString(36).slice(2, 8)}`,
    get readyState() {
      return state.readyState;
    },
    set readyState(val: MediaStreamTrackState) {
      state.readyState = val;
    },
    get stoppedCount() {
      return state.stoppedCount;
    },
    onended: null,
    contentHint: '',
    stop() {
      state.stoppedCount += 1;
      state.readyState = 'ended';
    },
    getSettings() {
      if (opts.kind === 'video') {
        return {
          width: opts.width ?? 1920,
          height: opts.height ?? 1080,
          frameRate: opts.frameRate ?? 60,
          displaySurface: opts.displaySurface ?? 'window',
        };
      }
      return {
        channelCount: opts.channelCount ?? 2,
        sampleRate: 48000,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      };
    },
    getCapabilities() {
      return { frameRate: { min: 1, max: 60 } };
    },
    async applyConstraints() {
      return undefined;
    },
  } as unknown as MediaStreamTrack & { stoppedCount: number };
}

function makeScreenCapture(
  videoTrack: MediaStreamTrack,
  audioTrack: MediaStreamTrack | null,
  surface: ScreenCaptureResult['displaySurface'] = 'window',
  width = 1920,
  height = 1080,
): ScreenCaptureResult {
  return {
    videoTrack,
    audioTrack,
    hasTabAudio: Boolean(audioTrack),
    displaySurface: surface,
    actualWidth: width,
    actualHeight: height,
    actualFps: 60,
    capabilityMaxFps: 60,
    constraintsMaxFps: null,
    audioNotice: null,
    qualityNotice: null,
  };
}

describe('Part D: Live screen-share source switching (Trocar compartilhamento)', () => {
  it('replaces active video via LocalVideoTrack.replaceTrack, re-enforces sender encodings, and stops old track only after swap', async () => {
    const oldRawVideo = createMockMediaTrack({
      kind: 'video',
      id: 'old-v',
      width: 1920,
      height: 1080,
      displaySurface: 'window',
    });
    const newRawVideo = createMockMediaTrack({
      kind: 'video',
      id: 'new-v',
      width: 2560,
      height: 1440,
      displaySurface: 'monitor',
    });

    const events: string[] = [];
    let senderParams: RTCRtpSendParameters = {
      encodings: [
        { active: true, maxBitrate: 9_000_000, maxFramerate: 60, scaleResolutionDownBy: 1 },
      ],
      transactionId: 'tx-switch-1',
      codecs: [],
      headerExtensions: [],
      rtcp: {},
    };

    let currentMockVideoTrack: MediaStreamTrack = oldRawVideo;
    const mockLocalVideo = {
      kind: Track.Kind.Video,
      get mediaStreamTrack() {
        return currentMockVideoTrack;
      },
      sender: {
        getParameters: () => structuredClone(senderParams),
        setParameters: async (next: RTCRtpSendParameters) => {
          events.push('video-setParameters');
          senderParams = structuredClone(next);
        },
      },
      async replaceTrack(nextTrack: MediaStreamTrack) {
        events.push('video-replaceTrack');
        assert.equal(oldRawVideo.stoppedCount, 0, 'old track must still be alive during replaceTrack');
        // Simulate LiveKit refreshSenderEncodings resetting sender parameters after track swap
        currentMockVideoTrack = nextTrack;
        senderParams = {
          ...senderParams,
          encodings: [{ active: true, maxBitrate: 1_500_000, scaleResolutionDownBy: 1 }],
        };
      },
    } as unknown as LocalVideoTrack;

    const mockRoom: ShareSourceSwitchRoomAdapter = {
      state: ConnectionState.Connected,
      localParticipant: {
        getTrackPublication: (source) =>
          source === Track.Source.ScreenShare
            ? ({ track: mockLocalVideo } as unknown as LocalTrackPublication)
            : undefined,
        publishTrack: async () => {
          throw new Error('publishTrack should not run when replaceTrack succeeds');
        },
        unpublishTrack: async () => {
          throw new Error('unpublishTrack should not run when replaceTrack succeeds');
        },
      },
    };

    assert.equal(isLocalVideoTrackReplaceable(mockRoom, mockLocalVideo), true);

    const res = await switchActiveScreenShareSource({
      room: mockRoom,
      oldCapture: makeScreenCapture(oldRawVideo, null, 'window', 1920, 1080),
      newCapture: makeScreenCapture(newRawVideo, null, 'monitor', 2560, 1440),
      currentLocalVideoTrack: mockLocalVideo,
      currentLocalAudioTrack: null,
      currentAudioBitrateController: null,
      quality: '1080p',
      fps: 60,
      manualBitrateMbps: 14,
      republishVideoTrack: async () => {
        throw new Error('republishVideoTrack should not run');
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.videoMode, 'replaced');
    assert.equal(res.audioMode, 'unchanged');
    assert.equal(res.localVideoTrack, mockLocalVideo);
    assert.deepEqual(events, ['video-replaceTrack', 'video-setParameters']);
    assert.equal(oldRawVideo.stoppedCount, 1);
    assert.equal(newRawVideo.stoppedCount, 0);
    // Preset re-enforced for 1440p -> 1080p (~1.333 scale) & manual 14 Mbps
    assert.equal(senderParams.encodings[0]?.maxBitrate, 14_000_000);
    assert.equal(senderParams.encodings[0]?.maxFramerate, 60);
    assert.ok(Math.abs((senderParams.encodings[0]?.scaleResolutionDownBy ?? 0) - 1440 / 1080) < 0.01);
  });

  it('handles user-cancelled picker and capture errors without stopping old tracks', async () => {
    const oldRawVideo = createMockMediaTrack({ kind: 'video', id: 'active-v' });
    const oldRawAudio = createMockMediaTrack({ kind: 'audio', id: 'active-a' });

    // 1. User cancel during getDisplayMedia()
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getDisplayMedia: async () => {
            throw new DOMException('Permission denied by user', 'NotAllowedError');
          },
        },
      },
    });

    await assert.rejects(
      () => captureExclusiveTabScreen('1080p', 60),
      (err: unknown) => err instanceof ScreenCaptureError && err.reason === 'user-cancelled',
    );
    assert.equal(oldRawVideo.stoppedCount, 0);
    assert.equal(oldRawAudio.stoppedCount, 0);

    // 2. Capture device error during getDisplayMedia()
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getDisplayMedia: async () => {
            throw new DOMException('Source unavailable', 'NotFoundError');
          },
        },
      },
    });

    await assert.rejects(
      () => captureExclusiveTabScreen('1080p', 60),
      (err: unknown) => err instanceof ScreenCaptureError && err.reason === 'unknown',
    );
    assert.equal(oldRawVideo.stoppedCount, 0);

    // 3. Ended/invalid newCapture rejected before touching old capture
    const deadNewVideo = createMockMediaTrack({
      kind: 'video',
      id: 'dead-new-v',
      readyState: 'ended',
    });
    let replaceCalled = false;
    const activeLocalVideo = {
      sender: {},
      replaceTrack: async () => {
        replaceCalled = true;
      },
    } as unknown as LocalVideoTrack;

    const failRes = await switchActiveScreenShareSource({
      room: {
        state: ConnectionState.Connected,
        localParticipant: {
          publishTrack: async () => {
            throw new Error('unexpected');
          },
          unpublishTrack: async () => undefined,
        },
      },
      oldCapture: makeScreenCapture(oldRawVideo, oldRawAudio),
      newCapture: makeScreenCapture(deadNewVideo, null),
      currentLocalVideoTrack: activeLocalVideo,
      currentLocalAudioTrack: null,
      currentAudioBitrateController: null,
      quality: '1080p',
      fps: 60,
      manualBitrateMbps: null,
      republishVideoTrack: async () => {
        throw new Error('unexpected');
      },
    });

    assert.equal(failRes.ok, false);
    assert.equal(replaceCalled, false);
    assert.equal(oldRawVideo.stoppedCount, 0);
    assert.equal(oldRawAudio.stoppedCount, 0);
  });

  it('handles all 4 audio transitions and isolates audio publish failures from video', async () => {
    const makeVideoRoomSetup = (existingAudioTrack: LocalAudioTrack | null) => {
      const oldVideo = createMockMediaTrack({ kind: 'video', id: 'v-old' });
      const newVideo = createMockMediaTrack({ kind: 'video', id: 'v-new' });
      const videoParams: RTCRtpSendParameters = {
        encodings: [{ active: true }],
        transactionId: 'tx-v',
        codecs: [],
        headerExtensions: [],
        rtcp: {},
      };
      let currentVideoMediaTrack: MediaStreamTrack = oldVideo;
      const localVideo = {
        kind: Track.Kind.Video,
        get mediaStreamTrack() {
          return currentVideoMediaTrack;
        },
        sender: {
          getParameters: () => structuredClone(videoParams),
          setParameters: async () => undefined,
        },
        replaceTrack: async (next: MediaStreamTrack) => {
          currentVideoMediaTrack = next;
        },
      } as unknown as LocalVideoTrack;

      const publishedAudioOpts: TrackPublishOptions[] = [];
      const unpublishedTracks: unknown[] = [];
      let currentPubAudio = existingAudioTrack;

      const room: ShareSourceSwitchRoomAdapter = {
        state: ConnectionState.Connected,
        localParticipant: {
          getTrackPublication: (source) => {
            if (source === Track.Source.ScreenShare) {
              return { track: localVideo } as unknown as LocalTrackPublication;
            }
            if (source === Track.Source.ScreenShareAudio && currentPubAudio) {
              return {
                track: currentPubAudio,
                audioTrack: currentPubAudio,
              } as unknown as LocalTrackPublication;
            }
            return undefined;
          },
          publishTrack: async (track, options) => {
            publishedAudioOpts.push(options ?? {});
            const audioSenderParams: RTCRtpSendParameters = {
              encodings: [{ active: true }],
              transactionId: 'tx-a',
              codecs: [],
              headerExtensions: [],
              rtcp: {},
            };
            const pubAudio = {
              kind: Track.Kind.Audio,
              mediaStreamTrack: track,
              sender: {
                getParameters: () => structuredClone(audioSenderParams),
                setParameters: async () => undefined,
              },
              replaceTrack: async () => undefined,
            } as unknown as LocalAudioTrack;
            currentPubAudio = pubAudio;
            return {
              track: pubAudio,
              audioTrack: pubAudio,
            } as unknown as LocalTrackPublication;
          },
          unpublishTrack: async (track) => {
            unpublishedTracks.push(track);
            if (track === currentPubAudio) {
              currentPubAudio = null;
            }
            return undefined;
          },
        },
      };

      return { oldVideo, newVideo, localVideo, room, publishedAudioOpts, unpublishedTracks };
    };

    // Case 1: Stereo audio -> Stereo audio (replaceTrack + bitrate enforced)
    const oldAudio1 = createMockMediaTrack({ kind: 'audio', id: 'a-old-1', channelCount: 2 });
    const newAudio1 = createMockMediaTrack({ kind: 'audio', id: 'a-new-1', channelCount: 2 });
    let audioReplacedCount = 0;
    let appliedAudioBitrate: number | undefined;
    const localAudio1 = {
      kind: Track.Kind.Audio,
      mediaStreamTrack: oldAudio1,
      sender: {
        getParameters: () => ({
          encodings: [{ active: true }],
          transactionId: 'tx-a1',
          codecs: [],
          headerExtensions: [],
          rtcp: {},
        }),
        setParameters: async (p: RTCRtpSendParameters) => {
          appliedAudioBitrate = p.encodings[0]?.maxBitrate;
        },
      },
      replaceTrack: async () => {
        audioReplacedCount += 1;
      },
    } as unknown as LocalAudioTrack;
    const setup1 = makeVideoRoomSetup(localAudio1);
    const res1 = await switchActiveScreenShareSource({
      room: setup1.room,
      oldCapture: makeScreenCapture(setup1.oldVideo, oldAudio1, 'browser'),
      newCapture: makeScreenCapture(setup1.newVideo, newAudio1, 'browser'),
      currentLocalVideoTrack: setup1.localVideo,
      currentLocalAudioTrack: localAudio1,
      currentAudioBitrateController: new AdaptiveAudioBitrateController(true),
      quality: '1080p',
      fps: 60,
      manualBitrateMbps: null,
      republishVideoTrack: async () => {
        throw new Error('unexpected');
      },
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.audioMode, 'replaced');
    assert.equal(audioReplacedCount, 1);
    assert.equal(appliedAudioBitrate, DISPLAY_AUDIO_STEREO_BITRATE_BPS);
    assert.equal(oldAudio1.stoppedCount, 1);
    assert.equal(newAudio1.stoppedCount, 0);

    // Case 2: Mono audio (1 ch) -> Stereo audio (2 ch): republishes to update forceStereo SDP
    const oldMonoAudio = createMockMediaTrack({ kind: 'audio', id: 'a-mono', channelCount: 1 });
    const newStereoAudio = createMockMediaTrack({ kind: 'audio', id: 'a-stereo', channelCount: 2 });
    const localAudioMono = {
      kind: Track.Kind.Audio,
      mediaStreamTrack: oldMonoAudio,
      sender: {
        getParameters: () => ({ encodings: [{ active: true }], transactionId: '1', codecs: [], headerExtensions: [], rtcp: {} }),
        setParameters: async () => undefined,
      },
      replaceTrack: async () => {
        throw new Error('should republish when forceStereo changes');
      },
    } as unknown as LocalAudioTrack;
    const setup2 = makeVideoRoomSetup(localAudioMono);
    const res2 = await switchActiveScreenShareSource({
      room: setup2.room,
      oldCapture: makeScreenCapture(setup2.oldVideo, oldMonoAudio, 'browser'),
      newCapture: makeScreenCapture(setup2.newVideo, newStereoAudio, 'monitor'),
      currentLocalVideoTrack: setup2.localVideo,
      currentLocalAudioTrack: localAudioMono,
      currentAudioBitrateController: new AdaptiveAudioBitrateController(false),
      quality: '1080p',
      fps: 60,
      manualBitrateMbps: null,
      republishVideoTrack: async () => {
        throw new Error('unexpected');
      },
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.audioMode, 'republished');
    assert.equal(setup2.unpublishedTracks.length, 1);
    assert.equal(setup2.publishedAudioOpts[0]?.forceStereo, true);
    assert.equal(oldMonoAudio.stoppedCount, 1);

    // Case 3: No audio -> Live audio (publishes audio)
    const gainedAudio = createMockMediaTrack({ kind: 'audio', id: 'a-gained', channelCount: 2 });
    const setup3 = makeVideoRoomSetup(null);
    const res3 = await switchActiveScreenShareSource({
      room: setup3.room,
      oldCapture: makeScreenCapture(setup3.oldVideo, null, 'window'),
      newCapture: makeScreenCapture(setup3.newVideo, gainedAudio, 'browser'),
      currentLocalVideoTrack: setup3.localVideo,
      currentLocalAudioTrack: null,
      currentAudioBitrateController: null,
      quality: '1080p',
      fps: 60,
      manualBitrateMbps: null,
      republishVideoTrack: async () => {
        throw new Error('unexpected');
      },
    });
    assert.equal(res3.ok, true);
    assert.equal(res3.audioMode, 'published');
    assert.ok(res3.localAudioTrack);
    assert.equal(res3.finalCapture.hasTabAudio, true);

    // Case 4: Live audio -> No audio (unpublishes & clears audio state)
    const lostOldAudio = createMockMediaTrack({ kind: 'audio', id: 'a-lost', channelCount: 2 });
    const localAudio4 = {
      kind: Track.Kind.Audio,
      mediaStreamTrack: lostOldAudio,
    } as unknown as LocalAudioTrack;
    const setup4 = makeVideoRoomSetup(localAudio4);
    const res4 = await switchActiveScreenShareSource({
      room: setup4.room,
      oldCapture: makeScreenCapture(setup4.oldVideo, lostOldAudio, 'browser'),
      newCapture: makeScreenCapture(setup4.newVideo, null, 'window'),
      currentLocalVideoTrack: setup4.localVideo,
      currentLocalAudioTrack: localAudio4,
      currentAudioBitrateController: new AdaptiveAudioBitrateController(true),
      quality: '1080p',
      fps: 60,
      manualBitrateMbps: null,
      republishVideoTrack: async () => {
        throw new Error('unexpected');
      },
    });
    assert.equal(res4.ok, true);
    assert.equal(res4.audioMode, 'unpublished');
    assert.equal(setup4.unpublishedTracks[0], localAudio4);
    assert.equal(res4.localAudioTrack, null);
    assert.equal(res4.audioBitrateController, null);
    assert.equal(lostOldAudio.stoppedCount, 1);
    assert.equal(res4.finalCapture.hasTabAudio, false);

    // Case 5: Audio publish fails on gained audio -> video still succeeds cleanly
    const failedAudio = createMockMediaTrack({ kind: 'audio', id: 'a-fail', channelCount: 2 });
    const setup5 = makeVideoRoomSetup(null);
    setup5.room.localParticipant.publishTrack = async () => {
      throw new Error('SFU audio publish failed');
    };
    const res5 = await switchActiveScreenShareSource({
      room: setup5.room,
      oldCapture: makeScreenCapture(setup5.oldVideo, null, 'window'),
      newCapture: makeScreenCapture(setup5.newVideo, failedAudio, 'browser'),
      currentLocalVideoTrack: setup5.localVideo,
      currentLocalAudioTrack: null,
      currentAudioBitrateController: null,
      quality: '1080p',
      fps: 60,
      manualBitrateMbps: null,
      republishVideoTrack: async () => {
        throw new Error('unexpected');
      },
    });
    assert.equal(res5.ok, true);
    assert.equal(res5.videoMode, 'replaced');
    assert.equal(res5.finalCapture.hasTabAudio, false);
    assert.equal(res5.finalCapture.audioTrack, null);
    assert.ok(res5.audioWarning);
    assert.equal(failedAudio.stoppedCount, 1);
  });

  it('recovers cleanly in the SAME room after Chrome native stop-sharing auto-unpublish (ended track fallback)', async () => {
    const endedOldVideo = createMockMediaTrack({
      kind: 'video',
      id: 'ended-old-v',
      readyState: 'ended',
    });
    const newLiveVideo = createMockMediaTrack({
      kind: 'video',
      id: 'new-live-v',
      width: 1920,
      height: 1080,
    });
    const newLiveAudio = createMockMediaTrack({
      kind: 'audio',
      id: 'new-live-a',
      channelCount: 2,
    });

    let unpublishCalls = 0;
    let republishCalls = 0;
    const republishedLocalVideo = {
      kind: Track.Kind.Video,
      mediaStreamTrack: newLiveVideo,
      sender: {
        getParameters: () => ({ encodings: [{ active: true }], transactionId: 'r1', codecs: [], headerExtensions: [], rtcp: {} }),
        setParameters: async () => undefined,
      },
    } as unknown as LocalVideoTrack;

    const republishedLocalAudio = {
      kind: Track.Kind.Audio,
      mediaStreamTrack: newLiveAudio,
      sender: {
        getParameters: () => ({ encodings: [{ active: true }], transactionId: 'a1', codecs: [], headerExtensions: [], rtcp: {} }),
        setParameters: async () => undefined,
      },
    } as unknown as LocalAudioTrack;

    const roomAfterAutoUnpublish: ShareSourceSwitchRoomAdapter = {
      state: ConnectionState.Connected,
      localParticipant: {
        // LiveKit LocalParticipant.handleTrackEnded already auto-unpublished both tracks
        getTrackPublication: () => undefined,
        publishTrack: async () =>
          ({
            track: republishedLocalAudio,
            audioTrack: republishedLocalAudio,
          }) as unknown as LocalTrackPublication,
        unpublishTrack: async () => {
          unpublishCalls += 1;
          return undefined;
        },
      },
    };

    assert.equal(isLocalVideoTrackReplaceable(roomAfterAutoUnpublish, null), false);

    const res = await switchActiveScreenShareSource({
      room: roomAfterAutoUnpublish,
      oldCapture: makeScreenCapture(endedOldVideo, null, 'window'),
      newCapture: makeScreenCapture(newLiveVideo, newLiveAudio, 'browser'),
      currentLocalVideoTrack: null,
      currentLocalAudioTrack: null,
      currentAudioBitrateController: null,
      quality: '1080p',
      fps: 60,
      manualBitrateMbps: null,
      republishVideoTrack: async () => {
        republishCalls += 1;
        return {
          localVideoTrack: republishedLocalVideo,
          layerPlan: buildScreenShareLayerPlan({
            quality: '1080p',
            fps: 60,
            nativeWidth: 1920,
            nativeHeight: 1080,
          }),
        };
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.videoMode, 'republished');
    assert.equal(res.audioMode, 'published');
    assert.equal(republishCalls, 1);
    assert.equal(unpublishCalls, 0, 'must not call unpublishTrack when LiveKit already auto-unpublished');
    assert.equal(res.localVideoTrack, republishedLocalVideo);
    assert.equal(res.localAudioTrack, republishedLocalAudio);
    assert.equal(newLiveVideo.stoppedCount, 0);

    // stopMediaTrackSafely clears onended and stops safely without throwing
    let onendedTriggered = false;
    newLiveVideo.onended = () => {
      onendedTriggered = true;
    };
    stopMediaTrackSafely(newLiveVideo);
    assert.equal(newLiveVideo.onended, null);
    assert.equal(newLiveVideo.stoppedCount, 1);
    assert.equal(onendedTriggered, false);
  });
});



