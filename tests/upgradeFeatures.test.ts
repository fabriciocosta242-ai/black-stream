import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { ConnectionQuality, VideoQuality, type LocalVideoTrack } from 'livekit-client';
import {
  buildMiniBlackHotkeyFromEvent,
  DEFAULT_MINI_BLACK_HOTKEY,
  DEFAULT_OVERLAY_HOTKEY,
  hotkeysConflict,
  isEditableKeyboardTarget,
} from '../src/lib/overlayHotkey';
import {
  DEFAULT_BLACK_BOOST_CONFIG,
  sanitizeBlackBoostConfig,
} from '../src/lib/preferences';
import {
  BroadcasterBitrateController,
  buildScreenShareLayerPlan,
  enforceSenderEncodingPreset,
  resolveLayerQualityForEncoding,
} from '../src/lib/streamOptimization';
import {
  AdvancedViewerAdaptiveController,
  evaluateViewerBlackScreenState,
  resolveLayerForQualityChoice,
  type ViewerDecodeCapabilitiesReport,
} from '../src/lib/viewerOptimization';
import {
  formatStreamQualityLabel,
  MAX_MANUAL_BITRATE_MBPS,
  MIN_MANUAL_BITRATE_MBPS,
  QUALITY_PRESETS,
} from '../src/shared/types';

test('2K (1440p) preset, label formatting, and simulcast layer planning', async () => {
  assert.equal(QUALITY_PRESETS['1440p'].width, 2560);
  assert.equal(QUALITY_PRESETS['1440p'].height, 1440);
  assert.equal(formatStreamQualityLabel('1440p'), '2K');
  assert.equal(formatStreamQualityLabel('1080p'), '1080p');

  const plan2k = buildScreenShareLayerPlan({
    quality: '1440p',
    fps: 60,
    nativeWidth: 2560,
    nativeHeight: 1440,
  });
  assert.equal(plan2k.effectiveWidth, 2560);
  assert.equal(plan2k.effectiveHeight, 1440);
  assert.equal(plan2k.requiredTopScaleDownBy, 1);
  assert.equal(plan2k.simulcastLayers.length, 2);
  assert.equal(plan2k.simulcastLayers[0]?.height, 480);
  assert.equal(plan2k.simulcastLayers[1]?.height, 1080);

  // 4K source capped cleanly down to 2K (scaleResolutionDownBy = 1.5)
  const planFrom4k = buildScreenShareLayerPlan({
    quality: '1440p',
    fps: 60,
    nativeWidth: 3840,
    nativeHeight: 2160,
  });
  assert.equal(planFrom4k.effectiveWidth, 2560);
  assert.equal(planFrom4k.effectiveHeight, 1440);
  assert.equal(planFrom4k.requiredTopScaleDownBy, 1.5);

  assert.equal(
    resolveLayerQualityForEncoding({ rid: 'q', index: 0, total: 3, topQuality: '1440p' }),
    '480p',
  );
  assert.equal(
    resolveLayerQualityForEncoding({ rid: 'h', index: 1, total: 3, topQuality: '1440p' }),
    '1080p',
  );
  assert.equal(
    resolveLayerQualityForEncoding({ rid: 'f', index: 2, total: 3, topQuality: '1440p' }),
    '1440p',
  );

  let appliedParams: RTCRtpSendParameters | null = null;
  const fakeTrack = {
    mediaStreamTrack: {
      getSettings: () => ({ width: 2560, height: 1440, frameRate: 60 }),
    },
    sender: {
      getParameters: () => ({
        transactionId: 'tx-2k',
        codecs: [],
        headerExtensions: [],
        rtcp: {},
        encodings: [
          { rid: 'q', active: true },
          { rid: 'h', active: true },
          { rid: 'f', active: true },
        ],
      }),
      setParameters: async (params: RTCRtpSendParameters) => {
        appliedParams = params;
      },
    },
  } as unknown as LocalVideoTrack;

  const presetRes = await enforceSenderEncodingPreset(fakeTrack, {
    quality: '1440p',
    fps: 60,
    nativeWidth: 2560,
    nativeHeight: 1440,
    bitrateScale: 1.4,
  });
  assert.equal(presetRes.ok, true);
  assert.ok(appliedParams);
  const topEnc = (appliedParams as RTCRtpSendParameters).encodings.find(
    (e) => e.rid === 'f',
  );
  assert.ok(topEnc);
  assert.equal(topEnc.scaleResolutionDownBy, 1);
  assert.equal(topEnc.maxFramerate, 60);
  assert.equal(topEnc.maxBitrate, Math.round(QUALITY_PRESETS['1440p'].bitrate60 * 1.4));
});

test('BLACK BOOST controller scales upload headroom safely across all 4 modes and retreats on congestion', () => {
  const baseMax = QUALITY_PRESETS['1080p'].bitrate60; // 9 Mbps
  const healthyUploadSample = {
    lossRate: 0,
    retransmitRate: 0,
    jitterMs: 6,
    rttMs: 25,
    targetBitrateBps: baseMax,
    bandwidthLimited: false,
    availableOutgoingBitrateBps: 80_000_000, // 80 Mbps upload headroom
    bitrateBps: 9_000_000,
    encodeTimeMs: 4.5,
    targetFps: 60 as const,
    bottleneck: 'none' as const,
  };

  // 1. Economic mode stays strictly at 1.0
  const econCtrl = new BroadcasterBitrateController(baseMax, {
    quality: '1080p',
    fps: 60,
    blackBoostConfig: { mode: 'economic', customMaxMbps: 20 },
  });
  for (let i = 0; i < 6; i++) {
    econCtrl.evaluateSample(healthyUploadSample, ConnectionQuality.Excellent, 10_000 + i * 5000);
  }
  assert.equal(econCtrl.getCurrentScale(), 1.0);
  assert.equal(econCtrl.getBlackBoostTelemetry().enabled, false);

  // 2. Balanced mode scales smoothly up to safe visual/upload cap
  const balCtrl = new BroadcasterBitrateController(baseMax, {
    quality: '1080p',
    fps: 60,
    blackBoostConfig: { mode: 'balanced', customMaxMbps: 20 },
  });
  for (let i = 0; i < 12; i++) {
    balCtrl.evaluateSample(healthyUploadSample, ConnectionQuality.Excellent, 20_000 + i * 5000);
  }
  const balTelemetry = balCtrl.getBlackBoostTelemetry();
  assert.ok(balCtrl.getCurrentScale() > 1.3);
  assert.ok(balCtrl.getCurrentScale() <= 1.65);
  assert.equal(balTelemetry.enabled, true);
  assert.equal(balTelemetry.estimatedUploadCapacityBps, 80_000_000);

  // Congestion spikes while boosted immediately pull boost back toward 1.0
  const congestedRes = balCtrl.evaluateSample(
    {
      ...healthyUploadSample,
      bandwidthLimited: true,
      rttMs: 240,
      lossRate: 0.02,
    },
    ConnectionQuality.Good,
    100_000,
  );
  assert.equal(congestedRes.changed, true);
  assert.ok(congestedRes.nextScale < balTelemetry.boostScale);

  // 3. High mode scales higher than balanced up to visual utility ceiling
  const highCtrl = new BroadcasterBitrateController(baseMax, {
    quality: '1080p',
    fps: 60,
    blackBoostConfig: { mode: 'high', customMaxMbps: 20 },
  });
  for (let i = 0; i < 16; i++) {
    highCtrl.evaluateSample(healthyUploadSample, ConnectionQuality.Excellent, 20_000 + i * 5000);
  }
  assert.ok(highCtrl.getCurrentScale() > balTelemetry.boostScale);

  // Encoder overload stops Black Boost expansion immediately
  const overloadedRes = highCtrl.evaluateSample(
    {
      ...healthyUploadSample,
      bottleneck: 'gpu-encode',
      encodeTimeMs: 22,
    },
    ConnectionQuality.Excellent,
    150_000,
  );
  assert.equal(overloadedRes.changed, true);
  assert.equal(highCtrl.getBlackBoostTelemetry().cappedBy, 'encoder-load');

  // 4. Custom mode enforces customMaxMbps cap
  const customCtrl = new BroadcasterBitrateController(baseMax, {
    quality: '1080p',
    fps: 60,
    blackBoostConfig: { mode: 'custom', customMaxMbps: 12 },
  });
  for (let i = 0; i < 10; i++) {
    customCtrl.evaluateSample(healthyUploadSample, ConnectionQuality.Excellent, 20_000 + i * 5000);
  }
  const customTelemetry = customCtrl.getBlackBoostTelemetry();
  assert.ok(customTelemetry.effectiveTargetBitrateBps <= 12_100_000);
  assert.equal(customTelemetry.cappedBy, 'custom-cap');

  // Manual lock disables dynamic boost
  customCtrl.resetBaseBitrates(15_000_000, { manualBitrateMbps: 15 });
  assert.equal(customCtrl.getBlackBoostTelemetry().enabled, false);
});

test('Mini Black hotkey defaults to I, ignores editable inputs, and detects conflicts', () => {
  assert.equal(DEFAULT_MINI_BLACK_HOTKEY.label, 'I');
  assert.equal(DEFAULT_MINI_BLACK_HOTKEY.code, 'KeyI');

  const mKey = buildMiniBlackHotkeyFromEvent({
    code: 'KeyM',
    key: 'm',
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
  } as KeyboardEvent);
  assert.ok(mKey);
  assert.equal(mKey.label, 'M');

  // Reject unsafe system/navigation keys or metaKey
  assert.equal(
    buildMiniBlackHotkeyFromEvent({
      code: 'Escape',
      key: 'Escape',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    } as KeyboardEvent),
    null,
  );
  assert.equal(
    buildMiniBlackHotkeyFromEvent({
      code: 'KeyI',
      key: 'i',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: true,
    } as KeyboardEvent),
    null,
  );

  assert.equal(isEditableKeyboardTarget({ tagName: 'INPUT' } as unknown as EventTarget), true);
  assert.equal(isEditableKeyboardTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget), true);
  assert.equal(
    isEditableKeyboardTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget),
    true,
  );
  assert.equal(isEditableKeyboardTarget({ tagName: 'BUTTON' } as unknown as EventTarget), false);

  assert.equal(hotkeysConflict(DEFAULT_OVERLAY_HOTKEY, DEFAULT_MINI_BLACK_HOTKEY), false);
  assert.equal(hotkeysConflict(DEFAULT_OVERLAY_HOTKEY, DEFAULT_OVERLAY_HOTKEY), true);

  const clampedHigh = sanitizeBlackBoostConfig({ mode: 'custom', customMaxMbps: 999 });
  assert.equal(clampedHigh.customMaxMbps, MAX_MANUAL_BITRATE_MBPS);
  const clampedLow = sanitizeBlackBoostConfig({ mode: 'custom', customMaxMbps: 0 });
  assert.equal(clampedLow.customMaxMbps, MIN_MANUAL_BITRATE_MBPS);
  const badMode = sanitizeBlackBoostConfig({ mode: 'invalid-mode', customMaxMbps: 20 });
  assert.equal(badMode.mode, DEFAULT_BLACK_BOOST_CONFIG.mode);
});

test('Viewer 2K layer selection, incapable hardware fallback, and black-screen recovery escalation', () => {
  const pubCaps2k = {
    hasSimulcast: true,
    codecs: ['H264'],
    sourceWidth: 2560,
    sourceHeight: 1440,
    availableQualities: [VideoQuality.LOW, VideoQuality.MEDIUM, VideoQuality.HIGH],
    layers: [
      { quality: VideoQuality.LOW, width: 854, height: 480, bitrate: 1_400_000 },
      { quality: VideoQuality.MEDIUM, width: 1920, height: 1080, bitrate: 4_500_000 },
      { quality: VideoQuality.HIGH, width: 2560, height: 1440, bitrate: 14_000_000 },
    ],
  };
  const resolved2k = resolveLayerForQualityChoice('1440p', pubCaps2k);
  assert.equal(resolved2k.exactMatch, true);
  assert.equal(resolved2k.targetQuality, VideoQuality.HIGH);

  const pubCaps1080 = {
    hasSimulcast: true,
    codecs: ['VP8'],
    sourceWidth: 1920,
    sourceHeight: 1080,
    availableQualities: [VideoQuality.LOW, VideoQuality.MEDIUM, VideoQuality.HIGH],
    layers: [
      { quality: VideoQuality.LOW, width: 854, height: 480, bitrate: 1_400_000 },
      { quality: VideoQuality.MEDIUM, width: 1280, height: 720, bitrate: 3_000_000 },
      { quality: VideoQuality.HIGH, width: 1920, height: 1080, bitrate: 9_000_000 },
    ],
  };
  const fallbackFrom2k = resolveLayerForQualityChoice('1440p', pubCaps1080);
  assert.equal(fallbackFrom2k.exactMatch, false);
  assert.ok(fallbackFrom2k.limitationReason?.includes('2K'));

  // Incapable 2K decoder forces adaptive controller down from HIGH to lower layer
  const controller = new AdvancedViewerAdaptiveController();
  const weakDecodeCaps: ViewerDecodeCapabilitiesReport = {
    detectedAt: 10_000,
    gpu: { vendor: null, renderer: null, rawVendor: null, isSoftwareRenderer: true, source: 'none' },
    availableReceiverCodecs: ['VP8', 'VP9'],
    codecs: [],
    decodeHardwareSupported: false,
    canSmooth1080p60: true,
    canDecode1080p120: false,
    canDecode1440p60: false,
    canSmooth1440p60: false,
    preferredDecodeCodecs: ['vp9', 'vp8'],
  };
  const eval2kFallback = controller.evaluateTelemetry({
    telemetry: {
      timestamp: 10_000,
      receivedWidth: 2560,
      receivedHeight: 1440,
      receivedFps: 60,
      decodedFps: 40,
      renderedFps: 40,
      framesDroppedDelta: 2,
      playbackDroppedDelta: 0,
      framesDecodedTotal: 200,
      framesDroppedTotal: 10,
      playbackDroppedTotal: 0,
      packetsDiscardedTotal: 0,
      receivedBitrateBps: 14_000_000,
      availableIncomingBitrateBps: 30_000_000,
      lossRate: 0,
      packetsLostDelta: 0,
      packetsDiscardedDelta: 0,
      jitterMs: 5,
      jitterBufferMs: 15,
      playoutDelayMs: 60,
      frameDropRatio: 0.05,
      freezeDelta: 0,
      pauseDelta: 0,
      codec: 'VP9',
      decoderMode: 'software',
      decoderImplementation: 'libvpx',
      decodeTimeMs: 22,
    },
    autoQualityEnabled: true,
    autoFpsEnabled: true,
    connectionQuality: ConnectionQuality.Excellent,
    hasSimulcast: true,
    availableQualities: [VideoQuality.LOW, VideoQuality.MEDIUM, VideoQuality.HIGH],
    viewportCapQuality: VideoQuality.HIGH,
    sourceMaxFps: 60,
    decodeCaps: weakDecodeCaps,
    now: 10_000,
  });
  assert.equal(eval2kFallback.targetQuality, VideoQuality.MEDIUM);
  assert.equal(eval2kFallback.qualityChanged, true);

  // Black screen watchdog gently escalates without interrupting hidden tab / offline host
  assert.equal(
    evaluateViewerBlackScreenState({
      hasVideoPublication: true,
      isSubscribed: true,
      isEnabled: true,
      isTrackMuted: false,
      hostTemporarilyOffline: true,
      isHiddenTab: false,
      isMiniBlackInApp: false,
      videoWidth: 0,
      videoHeight: 0,
      readyState: 0,
      paused: true,
      stalledDurationMs: 5000,
      consecutiveAttemptCount: 0,
    }).action,
    'none',
  );

  // When Mini Black in-app is open, hidden-tab bypass shouldn't apply when visible; hidden tab with normal player skips
  assert.equal(
    evaluateViewerBlackScreenState({
      hasVideoPublication: true,
      isSubscribed: true,
      isEnabled: true,
      isTrackMuted: false,
      hostTemporarilyOffline: false,
      isHiddenTab: true,
      isMiniBlackInApp: false,
      videoWidth: 0,
      videoHeight: 0,
      readyState: 0,
      paused: true,
      stalledDurationMs: 5000,
      consecutiveAttemptCount: 0,
    }).action,
    'none',
  );

  // Disabled track immediately recovers via re-enable
  assert.equal(
    evaluateViewerBlackScreenState({
      hasVideoPublication: true,
      isSubscribed: true,
      isEnabled: false,
      isTrackMuted: false,
      hostTemporarilyOffline: false,
      isHiddenTab: false,
      isMiniBlackInApp: false,
      videoWidth: 0,
      videoHeight: 0,
      readyState: 0,
      paused: false,
      stalledDurationMs: 500,
      consecutiveAttemptCount: 0,
    }).action,
    're-enable',
  );

  // Progressive escalation on zero-frame black screen: play -> reattach -> re-enable -> resubscribe
  const baseBlackParams = {
    hasVideoPublication: true,
    isSubscribed: true,
    isEnabled: true,
    isTrackMuted: false,
    hostTemporarilyOffline: false,
    isHiddenTab: false,
    isMiniBlackInApp: false,
    videoWidth: 0,
    videoHeight: 0,
    readyState: 0,
    paused: true,
    stalledDurationMs: 2000,
  };
  assert.equal(
    evaluateViewerBlackScreenState({ ...baseBlackParams, consecutiveAttemptCount: 0 }).action,
    'play',
  );
  assert.equal(
    evaluateViewerBlackScreenState({ ...baseBlackParams, consecutiveAttemptCount: 1 }).action,
    'reattach',
  );
  assert.equal(
    evaluateViewerBlackScreenState({ ...baseBlackParams, consecutiveAttemptCount: 2 }).action,
    're-enable',
  );
  assert.equal(
    evaluateViewerBlackScreenState({ ...baseBlackParams, consecutiveAttemptCount: 3 }).action,
    'resubscribe',
  );
});

test('server accepts 2K (1440p) quality, 2560x1440 dimensions, and Black Boost origin telemetry', async () => {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  process.env.LIVEKIT_URL = 'wss://test-livekit.example.com';
  process.env.LIVEKIT_API_KEY = 'APItestkey123456';
  process.env.LIVEKIT_API_SECRET = 'test_secret_key_for_unit_tests_32chars';

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-upgrade2k-'));
  const { createAppServer } = await import('../server');
  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
    onCreateRoom: async () => {},
  });

  const addr = server.httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'Tester2K',
        username: 'tester_2k',
        email: 'tester2k@example.com',
        password: 'Password123!',
      }),
    });
    assert.equal(regRes.status, 201);
    const cookie = (regRes.headers.get('set-cookie') || '').split(';')[0];

    const startRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie,
      },
      body: JSON.stringify({
        title: 'Gameplay 2K QHD',
        hostName: 'Tester2K',
        quality: '1440p',
        fps: 60,
        actualWidth: 2560,
        actualHeight: 1440,
        actualFps: 60,
      }),
    });
    assert.equal(startRes.status, 201);
    const startData = (await startRes.json()) as {
      stream: {
        roomName: string;
        quality: string;
        actualWidth: number | null;
        actualHeight: number | null;
      };
      hostSecret: string;
    };
    assert.equal(startData.stream.quality, '1440p');
    assert.equal(startData.stream.actualWidth, 2560);
    assert.equal(startData.stream.actualHeight, 1440);

    const hbRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(startData.stream.roomName)}/heartbeat`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Secret': startData.hostSecret,
          Cookie: cookie,
        },
        body: JSON.stringify({
          viewerCount: 1,
          quality: '1440p',
          fps: 60,
          actualWidth: 2560,
          actualHeight: 1440,
          actualFps: 60,
          hasTabAudio: true,
        }),
      },
    );
    assert.equal(hbRes.status, 200);
    const hbData = (await hbRes.json()) as {
      stream: { quality: string; actualWidth: number | null; actualHeight: number | null };
    };
    assert.equal(hbData.stream.quality, '1440p');
    assert.equal(hbData.stream.actualWidth, 2560);
    assert.equal(hbData.stream.actualHeight, 1440);

    await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(startData.stream.roomName)}/end`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Secret': startData.hostSecret,
          Cookie: cookie,
        },
        body: JSON.stringify({}),
      },
    );
  } finally {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
