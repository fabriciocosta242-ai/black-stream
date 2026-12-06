import assert from 'node:assert/strict';
import test from 'node:test';
import { VideoQuality, type LocalVideoTrack } from 'livekit-client';
import { isMediaStreamTrackAttachedToElement } from '../src/components/StableVideoStage';
import {
  AdaptiveEncoderSessionManager,
  enforceSenderEncodingPreset,
} from '../src/lib/streamOptimization';
import type { LiveEncoderDiagnostics } from '../src/lib/hardwareAcceleration';
import {
  computeWatchdogCooldownMs,
  diffPublicationPreferences,
} from '../src/lib/viewerOptimization';
import {
  DesktopSourceReconciler,
  normalizeDesktopSourceKey,
} from '../src/lib/windowSourceStability';

test('normalizeDesktopSourceKey collapses transient Windows HWND sub-indices cleanly', () => {
  assert.equal(normalizeDesktopSourceKey('window:98432:0', 'window'), 'window:98432');
  assert.equal(normalizeDesktopSourceKey('window:98432:1', 'window'), 'window:98432');
  assert.equal(normalizeDesktopSourceKey('screen:69733248:0', 'screen'), 'screen:69733248');
  assert.equal(normalizeDesktopSourceKey('window:0:0', 'window'), 'window:0:0');
});

test('DesktopSourceReconciler keeps borderless/DirectX game windows stable during transient OS misses, blank thumbnails, and hover freeze', () => {
  const reconciler = new DesktopSourceReconciler({
    gracePeriodMs: 4000,
    minMissesToRemove: 3,
  });

  const gameThumb = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ';
  const initial = reconciler.reconcile(
    [
      {
        id: 'screen:1:0',
        name: 'Tela inteira 1',
        kind: 'screen',
        thumbnailDataUrl: gameThumb,
      },
      {
        id: 'window:4455:0',
        name: 'Valorant (Modo Janela)',
        kind: 'window',
        thumbnailDataUrl: gameThumb,
      },
    ],
    1000,
  );
  assert.equal(initial.length, 2);
  assert.equal(initial[1].canonicalKey, 'window:4455');
  assert.equal(initial[1].isMissingTemporarily, false);

  // Poll 2: Game momentarily vanishes (alt-tab/DirectX swap) AND OS omits thumbnail
  const poll2 = reconciler.reconcile(
    [
      {
        id: 'screen:1:0',
        name: 'Tela inteira 1',
        kind: 'screen',
        thumbnailDataUrl: null,
      },
    ],
    2200,
  );
  assert.equal(poll2.length, 2);
  assert.equal(poll2[0].thumbnailDataUrl, gameThumb); // preserved valid thumbnail
  assert.equal(poll2[1].canonicalKey, 'window:4455');
  assert.equal(poll2[1].isMissingTemporarily, true);
  assert.equal(poll2[1].thumbnailDataUrl, gameThumb);

  // Poll 3: Game returns with a changed sub-index (`:1`) — same canonical key & row position
  const poll3 = reconciler.reconcile(
    [
      {
        id: 'window:4455:1',
        name: 'Valorant (Modo Janela)',
        kind: 'window',
        thumbnailDataUrl: gameThumb,
      },
      {
        id: 'screen:1:0',
        name: 'Tela inteira 1',
        kind: 'screen',
        thumbnailDataUrl: gameThumb,
      },
    ],
    3400,
  );
  assert.equal(poll3.length, 2);
  assert.equal(poll3[0].canonicalKey, 'screen:1'); // stable row order preserved
  assert.equal(poll3[1].canonicalKey, 'window:4455');
  assert.equal(poll3[1].id, 'window:4455:1');
  assert.equal(poll3[1].isMissingTemporarily, false);

  // Reference equality when identical poll repeats
  const poll3Repeat = reconciler.reconcile(
    [
      {
        id: 'screen:1:0',
        name: 'Tela inteira 1',
        kind: 'screen',
        thumbnailDataUrl: gameThumb,
      },
      {
        id: 'window:4455:1',
        name: 'Valorant (Modo Janela)',
        kind: 'window',
        thumbnailDataUrl: gameThumb,
      },
    ],
    4000,
  );
  assert.equal(poll3Repeat, poll3);

  // While user hovers/interacts, missing window MUST NEVER disappear under pointer
  reconciler.setInteracting(true);
  for (let i = 0; i < 6; i += 1) {
    const frozen = reconciler.reconcile(
      [
        {
          id: 'screen:1:0',
          name: 'Tela inteira 1',
          kind: 'screen',
          thumbnailDataUrl: gameThumb,
        },
      ],
      5000 + i * 2000,
    );
    assert.equal(frozen.length, 2);
  }

  // Once interaction ends and confirmed absent (>=3 misses AND >=4000ms), window cleanly drops
  reconciler.setInteracting(false);
  reconciler.reconcile(
    [{ id: 'screen:1:0', name: 'Tela inteira 1', kind: 'screen', thumbnailDataUrl: gameThumb }],
    18000,
  );
  reconciler.reconcile(
    [{ id: 'screen:1:0', name: 'Tela inteira 1', kind: 'screen', thumbnailDataUrl: gameThumb }],
    20000,
  );
  const removed = reconciler.reconcile(
    [{ id: 'screen:1:0', name: 'Tela inteira 1', kind: 'screen', thumbnailDataUrl: gameThumb }],
    23000,
  );
  assert.equal(removed.length, 1);
  assert.equal(removed[0].canonicalKey, 'screen:1');
});

test('viewer dark-screen prevention helpers avoid redundant SFU updates, detach loops, and rapid retries', () => {
  const liveTrack = { readyState: 'live' } as unknown as MediaStreamTrack;
  const endedTrack = { readyState: 'ended' } as unknown as MediaStreamTrack;
  const otherTrack = { readyState: 'live' } as unknown as MediaStreamTrack;

  const videoEl = {
    srcObject: {
      getVideoTracks: () => [liveTrack],
    },
  };

  assert.equal(isMediaStreamTrackAttachedToElement(videoEl, liveTrack), true);
  assert.equal(isMediaStreamTrackAttachedToElement(videoEl, endedTrack), false);
  assert.equal(isMediaStreamTrackAttachedToElement(videoEl, otherTrack), false);
  assert.equal(isMediaStreamTrackAttachedToElement({ srcObject: null }, liveTrack), false);

  assert.deepEqual(
    diffPublicationPreferences(
      { trackSid: 'TR_1', quality: VideoQuality.HIGH, fpsCap: 60 },
      { trackSid: 'TR_1', quality: VideoQuality.HIGH, fpsCap: 60 },
    ),
    { qualityChanged: false, fpsChanged: false },
  );
  assert.deepEqual(
    diffPublicationPreferences(
      { trackSid: 'TR_1', quality: VideoQuality.HIGH, fpsCap: 60 },
      { trackSid: 'TR_2', quality: VideoQuality.HIGH, fpsCap: 60 },
    ),
    { qualityChanged: true, fpsChanged: true },
  );

  assert.ok(computeWatchdogCooldownMs(0) >= 2600);
  assert.ok(computeWatchdogCooldownMs(2) > computeWatchdogCooldownMs(0));
  assert.ok(computeWatchdogCooldownMs(20) <= 12_000);
});

test('enforceSenderEncodingPreset skips redundant setParameters calls and AdaptiveEncoderSessionManager respects hysteresisSamples=3', async () => {
  let setParamsCount = 0;
  let storedParams: RTCRtpSendParameters = {
    transactionId: 'tx-1',
    codecs: [],
    headerExtensions: [],
    rtcp: {},
    degradationPreference: 'balanced',
    encodings: [
      { rid: 'q', active: true, maxBitrate: 1_000_000, maxFramerate: 30, scaleResolutionDownBy: 2 },
      { rid: 'h', active: true, maxBitrate: 3_000_000, maxFramerate: 60, scaleResolutionDownBy: 1.5 },
      { rid: 'f', active: true, maxBitrate: 6_000_000, maxFramerate: 60, scaleResolutionDownBy: 1 },
    ],
  };

  const mockTrack = {
    mediaStreamTrack: {
      getSettings: () => ({ width: 1920, height: 1080 }),
    },
    sender: {
      getParameters: () => structuredClone(storedParams),
      setParameters: async (next: RTCRtpSendParameters) => {
        setParamsCount += 1;
        storedParams = structuredClone(next);
      },
    },
  } as unknown as LocalVideoTrack;

  await enforceSenderEncodingPreset(mockTrack, {
    quality: '1080p',
    fps: 60,
    nativeWidth: 1920,
    nativeHeight: 1080,
  });
  assert.equal(setParamsCount, 1);

  // Calling again with identical preset MUST NOT call setParameters() redundantly
  await enforceSenderEncodingPreset(mockTrack, {
    quality: '1080p',
    fps: 60,
    nativeWidth: 1920,
    nativeHeight: 1080,
  });
  assert.equal(setParamsCount, 1);

  // AdaptiveEncoderSessionManager with hysteresisSamples=3 waits 3 consecutive unhealthy samples
  const mgr = new AdaptiveEncoderSessionManager({
    queue: [
      { codec: 'h264', expectedHardware: true, reason: 'probe-hw' },
      { codec: 'vp9', expectedHardware: false, reason: 'software-safe' },
    ],
    hysteresisSamples: 3,
    cooldownMs: 8000,
  });

  const badSample: LiveEncoderDiagnostics = {
    codec: 'H.264',
    encoderMode: 'software',
    encoderImplementation: 'OpenH264',
    sourceWidth: 1920,
    sourceHeight: 1080,
    txWidth: 1920,
    txHeight: 1080,
    captureFps: 60,
    mediaSourceFps: 60,
    trackSettingsFps: 60,
    trackCapabilitiesMinFps: 1,
    trackCapabilitiesMaxFps: 60,
    trackConstraintsMaxFps: 60,
    encodeFps: 20,
    sentFps: 20,
    encodeTimeMs: 18,
    framesEncoded: 120,
    framesDropped: 0,
    bitrateBps: 4_000_000,
    senderMaxBitrateBps: 8_000_000,
    packetLossRate: 0,
    jitterMs: 4,
    rttMs: 18,
    availableOutgoingBitrate: 15_000_000,
    activeLayersCount: 1,
    activeLayerRids: ['f'],
    qualityLimitationReason: 'cpu',
    qualityLimitationDurations: null,
    qualityLimitationDurationsDelta: null,
    bottleneck: 'cpu-encode',
  };

  assert.equal(
    mgr.ingestAndDecide({ diagnostics: badSample, targetFps: 60, activeViewers: 1, now: 1000 }).action,
    'keep',
  );
  assert.equal(
    mgr.ingestAndDecide({ diagnostics: badSample, targetFps: 60, activeViewers: 1, now: 3000 }).action,
    'keep',
  );
  assert.equal(
    mgr.ingestAndDecide({ diagnostics: badSample, targetFps: 60, activeViewers: 1, now: 5000 }).action,
    'switch',
  );
});
