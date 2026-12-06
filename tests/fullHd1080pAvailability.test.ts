import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ConnectionState,
  Track,
  VideoQuality,
  type LocalAudioTrack,
  type LocalTrackPublication,
  type LocalVideoTrack,
  type RemoteTrackPublication,
} from 'livekit-client';
import { applyVideoCaptureConstraints, type ScreenCaptureResult } from '../src/lib/streamClient';
import {
  evaluateHardwareEncoderVerification,
  isNvidiaH264PrimaryGpu,
  readLiveEncoderDiagnostics,
  type HardwareCapabilitiesReport,
} from '../src/lib/hardwareAcceleration';
import {
  BroadcasterPerformanceProtectionController,
  buildAdaptiveCodecQueue,
  buildScreenShareLayerPlan,
  PERFORMANCE_PROTECTION_COOLDOWN_MS,
  PERFORMANCE_PROTECTION_RECOVER_SAMPLES,
  PERFORMANCE_PROTECTION_REDUCE_SAMPLES,
  shouldRepublishVideoForLayerUpgrade,
  switchActiveScreenShareSource,
  type ShareSourceSwitchRoomAdapter,
} from '../src/lib/streamOptimization';
import {
  collectViewerTelemetrySample,
  diagnoseViewerPlaybackLimitation,
  evaluateViewerActiveDeliveryState,
  evaluateViewerQualityAvailability,
  getPublicationCapabilitiesSignature,
  inspectPublicationCapabilities,
  resolveLayerForQualityChoice,
} from '../src/lib/viewerOptimization';

function makeMockVideoTrack(params: {
  width: number;
  height: number;
  frameRate?: number;
  displaySurface?: 'monitor' | 'window' | 'browser';
  rejectResolutionCap?: boolean;
}) {
  let currentWidth = params.width;
  let currentHeight = params.height;
  let currentFps = params.frameRate ?? 60;
  const appliedConstraints: MediaTrackConstraints[] = [];

  const track = {
    kind: 'video',
    id: `mock-video-${params.width}x${params.height}`,
    readyState: 'live',
    contentHint: '',
    getSettings: () => ({
      width: currentWidth,
      height: currentHeight,
      frameRate: currentFps,
      displaySurface: params.displaySurface ?? 'monitor',
    }),
    getCapabilities: () => ({
      frameRate: { min: 1, max: 60 },
    }),
    getConstraints: () => appliedConstraints[appliedConstraints.length - 1] ?? {},
    applyConstraints: async (constraints: MediaTrackConstraints) => {
      appliedConstraints.push(constraints);
      const wMax =
        typeof constraints.width === 'object' && constraints.width !== null
          ? constraints.width.max
          : undefined;
      const hMax =
        typeof constraints.height === 'object' && constraints.height !== null
          ? constraints.height.max
          : undefined;
      if ((wMax || hMax) && params.rejectResolutionCap) {
        throw new DOMException('Overconstrained', 'OverconstrainedError');
      }
      if (typeof wMax === 'number' && currentWidth > wMax) currentWidth = wMax;
      if (typeof hMax === 'number' && currentHeight > hMax) currentHeight = hMax;
      const fr =
        typeof constraints.frameRate === 'object' && constraints.frameRate !== null
          ? constraints.frameRate.ideal
          : typeof constraints.frameRate === 'number'
            ? constraints.frameRate
            : undefined;
      if (typeof fr === 'number') currentFps = Math.min(currentFps, fr);
    },
    stop: () => {},
  };

  return { track: track as unknown as MediaStreamTrack, appliedConstraints };
}

describe('Full HD (1080p) availability, NVENC verification & honest viewer delivery state', () => {
  it('caps oversized 1440p/4K capture tracks to 1080p safely with fallback, and warns honestly on DPI-scaled <940p sources', async () => {
    // 1. 2560x1440 monitor broadcasting 1080p -> capped cleanly to 1920x1080
    const monitor2k = makeMockVideoTrack({ width: 2560, height: 1440, frameRate: 60 });
    const res2k = await applyVideoCaptureConstraints(monitor2k.track, '1080p', 60);
    assert.equal(res2k.actualWidth, 1920);
    assert.equal(res2k.actualHeight, 1080);
    assert.equal(res2k.qualityNotice, null);

    // 2. If browser rejects width/height cap, gracefully falls back to frameRate-only without throwing
    const strict2k = makeMockVideoTrack({
      width: 2560,
      height: 1440,
      frameRate: 60,
      rejectResolutionCap: true,
    });
    const resStrict = await applyVideoCaptureConstraints(strict2k.track, '1080p', 60);
    assert.equal(resStrict.actualWidth, 2560);
    assert.equal(resStrict.actualHeight, 1440);
    assert.ok(strict2k.appliedConstraints.length >= 2);

    // 3. 1080p laptop at 125% Windows DPI (1536x864) -> never artificially caps or upscales, emits honest notice
    const dpi125 = makeMockVideoTrack({ width: 1536, height: 864, frameRate: 60 });
    const resDpi = await applyVideoCaptureConstraints(dpi125.track, '1080p', 60);
    assert.equal(resDpi.actualWidth, 1536);
    assert.equal(resDpi.actualHeight, 864);
    assert.equal(dpi125.appliedConstraints.length, 1);
    assert.equal((dpi125.appliedConstraints[0] as Record<string, unknown>).width, undefined);
    assert.ok(resDpi.qualityNotice?.includes('1536×864'));
  });

  it('republishes video-only on 720p -> 1080p source upgrade without interrupting audio', async () => {
    const oldCapture: ScreenCaptureResult = {
      mediaStream: {} as MediaStream,
      videoTrack: makeMockVideoTrack({ width: 1280, height: 720, displaySurface: 'window' }).track,
      audioTrack: { kind: 'audio', id: 'live-audio', readyState: 'live', stop: () => {} } as unknown as MediaStreamTrack,
      displaySurface: 'window',
      actualWidth: 1280,
      actualHeight: 720,
      actualFps: 60,
      capabilityMaxFps: 60,
      constraintsMaxFps: 60,
      hasTabAudio: true,
      audioNotice: null,
      qualityNotice: null,
    };
    const newCapture: ScreenCaptureResult = {
      ...oldCapture,
      videoTrack: makeMockVideoTrack({ width: 1920, height: 1080, displaySurface: 'monitor' }).track,
      displaySurface: 'monitor',
      actualWidth: 1920,
      actualHeight: 1080,
    };

    assert.equal(
      shouldRepublishVideoForLayerUpgrade({
        oldCapture,
        newCapture,
        quality: '1080p',
        fps: 60,
      }),
      true,
    );

    // Same tier (1080p -> 1440p capped at 1080p) must NOT trigger unnecessary republish
    assert.equal(
      shouldRepublishVideoForLayerUpgrade({
        oldCapture: { actualWidth: 1920, actualHeight: 1080 },
        newCapture: { actualWidth: 2560, actualHeight: 1440 },
        quality: '1080p',
        fps: 60,
      }),
      false,
    );

    const events: string[] = [];
    const existingAudioTrack = {
      kind: 'audio',
      sender: {},
      replaceTrack: async () => {
        events.push('audio-replace-should-not-happen');
      },
    } as unknown as LocalAudioTrack;
    const oldLocalVideo = {
      sender: {},
      replaceTrack: async () => {
        events.push('video-replace-should-not-happen');
      },
    } as unknown as LocalVideoTrack;
    const newLocalVideo = { sender: {}, sid: 'video-1080p' } as unknown as LocalVideoTrack;

    const mockRoom: ShareSourceSwitchRoomAdapter = {
      state: ConnectionState.Connected,
      localParticipant: {
        getTrackPublication: (source) => {
          if (source === Track.Source.ScreenShare) {
            return { track: oldLocalVideo } as unknown as LocalTrackPublication;
          }
          if (source === Track.Source.ScreenShareAudio) {
            return {
              track: existingAudioTrack,
              audioTrack: existingAudioTrack,
            } as unknown as LocalTrackPublication;
          }
          return undefined;
        },
        unpublishTrack: async (track) => {
          events.push(track === existingAudioTrack ? 'audio-unpublished' : 'video-unpublished');
          return undefined;
        },
        publishTrack: async () => {
          events.push('audio-published');
          return {} as LocalTrackPublication;
        },
      },
    };

    const res = await switchActiveScreenShareSource({
      room: mockRoom,
      oldCapture,
      newCapture,
      currentLocalVideoTrack: oldLocalVideo,
      currentLocalAudioTrack: existingAudioTrack,
      currentAudioBitrateController: null,
      quality: '1080p',
      fps: 60,
      manualBitrateMbps: null,
      republishVideoTrack: async (cap) => {
        events.push('video-republished');
        return {
          localVideoTrack: newLocalVideo,
          layerPlan: buildScreenShareLayerPlan({
            quality: '1080p',
            fps: 60,
            nativeWidth: cap.actualWidth,
            nativeHeight: cap.actualHeight,
          }),
        };
      },
    });

    assert.equal(res.ok, true);
    assert.equal(res.videoMode, 'republished');
    assert.equal(res.localVideoTrack, newLocalVideo);
    assert.ok(events.includes('video-unpublished'));
    assert.ok(events.includes('video-republished'));
    assert.ok(!events.includes('video-replace-should-not-happen'));
    assert.ok(!events.includes('audio-unpublished'));
  });

  it('keeps 1080p available when a 1440p/4K monitor publishes a 1080p preset and never hides published 1080p layers', () => {
    const mockPub2kDownscaledTo1080 = {
      dimensions: { width: 2560, height: 1440 },
      trackInfo: {
        simulcast: true,
        width: 2560,
        height: 1440,
        codecs: [{ mimeType: 'video/h264' }],
        layers: [
          { quality: VideoQuality.LOW, width: 854, height: 480, bitrate: 1_000_000 },
          { quality: VideoQuality.MEDIUM, width: 1280, height: 720, bitrate: 2_500_000 },
          { quality: VideoQuality.HIGH, width: 2560, height: 1440, bitrate: 9_000_000 },
        ],
      },
    } as unknown as RemoteTrackPublication;

    const pubCaps = inspectPublicationCapabilities(mockPub2kDownscaledTo1080);

    // Preset capped to 1080p -> sourceMaxHeight = 1080
    assert.equal(
      evaluateViewerQualityAvailability({
        choice: '1080p',
        pubCaps,
        sourceMaxHeight: 1080,
        hasVideoPub: true,
      }),
      true,
    );
    assert.equal(
      evaluateViewerQualityAvailability({
        choice: '1440p',
        pubCaps,
        sourceMaxHeight: 1080,
        hasVideoPub: true,
      }),
      false,
    );

    const resolved = resolveLayerForQualityChoice('1080p', pubCaps, {
      sourceMaxHeight: 1080,
    });
    assert.equal(resolved.targetQuality, VideoQuality.HIGH);
    assert.equal(resolved.exactMatch, true);
    assert.equal(resolved.limitationReason, null);

    const notice = diagnoseViewerPlaybackLimitation({
      selectedQuality: '1080p',
      selectedFps: 60,
      sourceMaxHeight: 1080,
      sourceMaxFps: 60,
      pubCaps,
      telemetry: null,
    });
    assert.equal(notice, null);

    // Genuinely 720p-only publication must NOT expose 1080p
    const mockPub720 = {
      dimensions: { width: 1280, height: 720 },
      trackInfo: {
        simulcast: true,
        width: 1280,
        height: 720,
        layers: [
          { quality: VideoQuality.LOW, width: 854, height: 480, bitrate: 1_000_000 },
          { quality: VideoQuality.MEDIUM, width: 1280, height: 720, bitrate: 5_000_000 },
        ],
      },
    } as unknown as RemoteTrackPublication;
    const caps720 = inspectPublicationCapabilities(mockPub720);
    assert.equal(
      evaluateViewerQualityAvailability({
        choice: '1080p',
        pubCaps: caps720,
        sourceMaxHeight: 720,
        hasVideoPub: true,
      }),
      false,
    );

    // Signature changes whenever layer dimensions update, even with same length & sourceHeight
    const sigA = getPublicationCapabilitiesSignature({
      ...caps720,
      layers: [
        { quality: VideoQuality.LOW, width: 854, height: 480, bitrate: 1_000_000 },
        { quality: VideoQuality.HIGH, width: 1280, height: 720, bitrate: 5_000_000 },
      ],
    });
    const sigB = getPublicationCapabilitiesSignature({
      ...caps720,
      layers: [
        { quality: VideoQuality.LOW, width: 854, height: 480, bitrate: 1_000_000 },
        { quality: VideoQuality.HIGH, width: 1920, height: 1080, bitrate: 9_000_000 },
      ],
    });
    assert.notEqual(sigA, sigB);
  });

  it('never presents 1080p or 60 FPS as active when received video is actually 720p or 30 FPS', () => {
    const mismatch = evaluateViewerActiveDeliveryState({
      selectedQuality: '1080p',
      selectedFps: 60,
      receivedHeight: 720,
      receivedFps: 30,
    });
    assert.equal(mismatch.deliveredQualityTier, '720p');
    assert.equal(mismatch.isSelectedQualityDelivered, false);
    assert.equal(mismatch.qualityMismatchLabel, '1080p solicitado · recebendo 720p');
    assert.equal(mismatch.isSelectedFpsDelivered, false);
    assert.equal(mismatch.fpsMismatchLabel, '60 FPS solicitado · recebendo 30 FPS');

    const delivered = evaluateViewerActiveDeliveryState({
      selectedQuality: '1080p',
      selectedFps: 60,
      receivedHeight: 1080,
      receivedFps: 59,
    });
    assert.equal(delivered.deliveredQualityTier, '1080p');
    assert.equal(delivered.isSelectedQualityDelivered, true);
    assert.equal(delivered.qualityMismatchLabel, null);
    assert.equal(delivered.isSelectedFpsDelivered, true);
    assert.equal(delivered.fpsMismatchLabel, null);
  });

  it('probes H.264 first on RTX 3050 without forcing NVENC and only confirms NVENC from real WebRTC hardware stats', () => {
    const rtx3050Gpu = {
      vendor: 'NVIDIA' as const,
      renderer: 'NVIDIA GeForce RTX 3050 6GB Laptop GPU',
      rawVendor: 'NVIDIA Corporation',
      isSoftwareRenderer: false,
      source: 'webgl' as const,
    };
    const rtx4060Gpu = {
      ...rtx3050Gpu,
      renderer: 'NVIDIA GeForce RTX 4060',
    };

    assert.equal(isNvidiaH264PrimaryGpu(rtx3050Gpu), true);
    assert.equal(isNvidiaH264PrimaryGpu(rtx4060Gpu), false);

    // MediaCapabilities returned powerEfficient: false for H.264, smooth: true for VP9 CPU
    const caps: HardwareCapabilitiesReport = {
      detectedAt: Date.now(),
      gpu: rtx3050Gpu,
      availableSenderCodecs: ['H.264', 'VP9', 'AV1', 'VP8'],
      availableReceiverCodecs: ['H.264', 'VP9', 'AV1', 'VP8'],
      codecs: [
        {
          codec: 'h264',
          label: 'H.264',
          senderSupported: true,
          receiverSupported: true,
          encodeSupported: true,
          encodePowerEfficient: false,
          encodeSmooth: false,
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
          decodePowerEfficient: true,
        },
      ],
      encodeHardwareSupported: false,
      decodeHardwareSupported: true,
      preferredHardwareCodec: null,
    };

    // Even when H.264 reported powerEfficient: false & smooth: true, RTX 3050 probes H.264 first
    // while keeping VP8 software-safe fallback intact (never forcing NVENC blindly).
    caps.codecs[0].encodeSmooth = true;
    const queue = buildAdaptiveCodecQueue({
      hwMode: 'auto',
      caps,
      localSupportOverride: () => true,
    });
    assert.equal(queue[0]?.codec, 'h264');
    assert.equal(queue[0]?.expectedHardware, false);
    assert.ok(queue.some((c) => c.codec === 'vp8' && c.reason === 'software-safe'));

    // Verification strictly requires live getStats() hardware evidence
    const unconfirmed = evaluateHardwareEncoderVerification(rtx3050Gpu, {
      encoderMode: 'unknown',
      encoderImplementation: null,
      codec: 'H.264',
      encodeTimeMs: null,
      encodeFps: null,
    });
    assert.equal(unconfirmed.verifiedNvidiaNvenc, false);
    assert.equal(unconfirmed.status, 'unconfirmed');

    const softwareCpu = evaluateHardwareEncoderVerification(rtx3050Gpu, {
      encoderMode: 'software',
      encoderImplementation: 'OpenH264',
      codec: 'H.264',
      encodeTimeMs: 21.5,
      encodeFps: 42,
    });
    assert.equal(softwareCpu.verifiedNvidiaNvenc, false);
    assert.equal(softwareCpu.status, 'software-cpu');
    assert.ok(softwareCpu.notice);

    const mixedSimulcast = evaluateHardwareEncoderVerification(rtx3050Gpu, {
      encoderMode: 'hardware',
      encoderImplementation:
        'SimulcastEncoderAdapter (MediaFoundationVideoEncodeAccelerator, OpenH264, OpenH264)',
      codec: 'H.264',
      encodeTimeMs: 14.2,
      encodeFps: 56,
    });
    assert.equal(mixedSimulcast.verifiedNvidiaNvenc, false);
    assert.equal(mixedSimulcast.status, 'mixed-simulcast');

    const verifiedNvenc = evaluateHardwareEncoderVerification(rtx3050Gpu, {
      encoderMode: 'hardware',
      encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
      codec: 'H.264',
      encodeTimeMs: 4.8,
      encodeFps: 60,
    });
    assert.equal(verifiedNvenc.verifiedNvidiaNvenc, true);
    assert.equal(verifiedNvenc.status, 'nvidia-nvenc-confirmed');
  });

  it('measures captured, encoded, published, and received metrics separately and recovers gradually from 720p back to 1080p', async () => {
    const rawTrack = makeMockVideoTrack({ width: 1920, height: 1080, frameRate: 60 }).track;
    const makeSenderStats = (t: number, bytes: number, frames: number, encTimeSec: number, lost: number, h: number) =>
      new Map<string, Record<string, unknown>>([
        ['codec-h264', { id: 'codec-h264', type: 'codec', mimeType: 'video/H264' }],
        ['ms-1', { id: 'ms-1', type: 'media-source', kind: 'video', width: 1920, height: 1080, framesPerSecond: 60 }],
        ['rib-f', { id: 'rib-f', type: 'remote-inbound-rtp', packetsLost: lost, jitter: 0.004, roundTripTime: 0.018 }],
        [
          'out-f',
          {
            id: 'out-f',
            type: 'outbound-rtp',
            kind: 'video',
            rid: 'f',
            active: true,
            codecId: 'codec-h264',
            mediaSourceId: 'ms-1',
            remoteId: 'rib-f',
            timestamp: t,
            frameWidth: h === 1080 ? 1920 : 1280,
            frameHeight: h,
            framesPerSecond: 60,
            framesEncoded: frames,
            framesSent: frames,
            bytesSent: bytes,
            packetsSent: frames * 12,
            totalEncodeTime: encTimeSec,
            encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
            powerEfficientEncoder: true,
            qualityLimitationReason: 'none',
          },
        ],
      ]) as unknown as RTCStatsReport;

    let currentStats = makeSenderStats(1000, 1_000_000, 60, 0.28, 0, 1080);
    const mockLocalTrack = {
      mediaStreamTrack: rawTrack,
      sender: {
        getParameters: () => ({
          encodings: [
            { rid: 'q', maxBitrate: 1_000_000, active: true },
            { rid: 'h', maxBitrate: 2_500_000, active: true },
            { rid: 'f', maxBitrate: 9_000_000, active: true },
          ],
        }),
        getStats: async () => currentStats,
      },
    } as unknown as LocalVideoTrack;

    const s1 = await readLiveEncoderDiagnostics(mockLocalTrack, rawTrack, null, 60);
    currentStats = makeSenderStats(2000, 2_125_000, 120, 0.56, 2, 1080);
    const s2 = await readLiveEncoderDiagnostics(mockLocalTrack, rawTrack, s1.nextSnapshot, 60);

    assert.equal(s2.diagnostics.sourceWidth, 1920);
    assert.equal(s2.diagnostics.sourceHeight, 1080);
    assert.equal(s2.diagnostics.txWidth, 1920);
    assert.equal(s2.diagnostics.txHeight, 1080);
    assert.equal(s2.diagnostics.encodeFps, 60);
    assert.equal(s2.diagnostics.bitrateBps, 9_000_000);
    assert.equal(s2.diagnostics.encoderMode, 'hardware');
    assert.equal(s2.diagnostics.encoderImplementation, 'MediaFoundationVideoEncodeAccelerator');
    assert.ok((s2.diagnostics.packetLossRate ?? 1) < 0.01);

    // Viewer inbound stats sample
    const makeViewerStats = (t: number, bytes: number, frames: number, lost: number) =>
      new Map<string, Record<string, unknown>>([
        ['codec-h264', { id: 'codec-h264', type: 'codec', mimeType: 'video/H264' }],
        [
          'in-1',
          {
            id: 'in-1',
            type: 'inbound-rtp',
            kind: 'video',
            codecId: 'codec-h264',
            timestamp: t,
            frameWidth: 1920,
            frameHeight: 1080,
            framesPerSecond: 60,
            framesReceived: frames,
            framesDecoded: frames,
            framesDropped: 0,
            packetsReceived: frames * 12,
            packetsLost: lost,
            packetsDiscarded: 0,
            bytesReceived: bytes,
            jitter: 0.005,
            jitterBufferDelay: 0.3,
            jitterBufferEmittedCount: frames,
            totalDecodeTime: frames * 0.004,
            decoderImplementation: 'ExternalDecoder',
            powerEfficientDecoder: true,
          },
        ],
      ]) as unknown as RTCStatsReport;

    const v1 = collectViewerTelemetrySample({
      report: makeViewerStats(1000, 1_000_000, 60, 0),
      videoEl: null,
      rvfcFramesCount: null,
      prevState: null,
    });
    const v2 = collectViewerTelemetrySample({
      report: makeViewerStats(2000, 2_125_000, 120, 1),
      videoEl: null,
      rvfcFramesCount: null,
      prevState: v1.nextState,
    });
    assert.equal(v2.telemetry?.receivedWidth, 1920);
    assert.equal(v2.telemetry?.receivedHeight, 1080);
    assert.equal(v2.telemetry?.decodedFps, 60);
    assert.equal(v2.telemetry?.receivedBitrateBps, 9_000_000);
    assert.equal(v2.telemetry?.decoderMode, 'hardware');

    // Gradual stability step-down & recovery (never forcing 1080p under sustained overload)
    const perfCtrl = new BroadcasterPerformanceProtectionController();
    let now = 10_000;
    for (let i = 0; i < PERFORMANCE_PROTECTION_REDUCE_SAMPLES; i++) {
      perfCtrl.evaluate({
        diagnostics: { ...s2.diagnostics, encodeTimeMs: 22, encodeFps: 40, mediaSourceFps: 60 },
        targetQuality: '1080p',
        targetFps: 60,
        nativeWidth: 1920,
        nativeHeight: 1080,
        hasSimulcastLayers: true,
        hasActiveExtraLayers: true,
        now: (now += 2000),
      });
    }
    assert.equal(perfCtrl.areExtraLayersDisabled(), true);
    assert.equal(perfCtrl.getScaleStep(), 1);

    now += PERFORMANCE_PROTECTION_COOLDOWN_MS;
    for (let i = 0; i < PERFORMANCE_PROTECTION_REDUCE_SAMPLES; i++) {
      perfCtrl.evaluate({
        diagnostics: { ...s2.diagnostics, encodeTimeMs: 24, encodeFps: 38, mediaSourceFps: 60 },
        targetQuality: '1080p',
        targetFps: 60,
        nativeWidth: 1920,
        nativeHeight: 1080,
        hasSimulcastLayers: true,
        hasActiveExtraLayers: false,
        now: (now += 2000),
      });
    }
    assert.equal(perfCtrl.getScaleStep(), 1.5); // Stabilized at 1280x720

    // Gradual recovery back to 1080p after cooldown + healthy samples
    now += PERFORMANCE_PROTECTION_COOLDOWN_MS;
    for (let i = 0; i < PERFORMANCE_PROTECTION_RECOVER_SAMPLES; i++) {
      perfCtrl.evaluate({
        diagnostics: { ...s2.diagnostics, encodeTimeMs: 5.0, encodeFps: 60, mediaSourceFps: 60 },
        targetQuality: '1080p',
        targetFps: 60,
        nativeWidth: 1920,
        nativeHeight: 1080,
        hasSimulcastLayers: true,
        hasActiveExtraLayers: false,
        now: (now += 2000),
      });
    }
    assert.equal(perfCtrl.getScaleStep(), 1); // Recovered gradually to 1920x1080
  });
});
