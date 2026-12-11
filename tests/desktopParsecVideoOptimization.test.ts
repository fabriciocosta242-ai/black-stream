import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildDesktopLowLatencySenderEncoding,
  computeDesktopEndToEndVideoMetrics,
  computeDesktopReceiverTargetBufferMs,
  computeDesktopVideoSdpBitrateBounds,
  evaluateDesktopAdaptiveNetworkPlan,
  tuneVideoSdpForDesktopLowLatency,
} from '../src/lib/desktopVideoPipeline';
import { evaluateDesktopLiveComparison } from '../src/lib/desktopPerformanceEngine';
import { createP2PRemoteTrackAdapter } from '../src/lib/p2pStreamEngine';
import { applySyncPlayoutDelay } from '../src/lib/viewerOptimization';
import type { LiveEncoderDiagnostics } from '../src/lib/hardwareAcceleration';

async function runTests() {
  console.log('=== BLACK STREAM — Desktop Parsec-Inspired Video Optimization Tests ===');

  // 1. Video SDP low-latency fast-ramp tuning (preserves H.264 params & Opus audio untouched)
  {
    const sampleSdp = [
      'v=0',
      'o=- 12345 2 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      'm=audio 9 UDP/TLS/RTP/SAVPF 111',
      'a=rtpmap:111 opus/48000/2',
      'a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;maxaveragebitrate=256000',
      'm=video 9 UDP/TLS/RTP/SAVPF 102 103 96 97',
      'a=rtpmap:102 H264/90000',
      'a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
      'a=rtpmap:103 rtx/90000',
      'a=fmtp:103 apt=102',
      'a=rtpmap:96 VP9/90000',
      'a=rtpmap:97 rtx/90000',
      'a=fmtp:97 apt=96',
    ].join('\r\n');

    const bounds = computeDesktopVideoSdpBitrateBounds({
      targetBitrateBps: 12_000_000,
      fps: 60,
      quality: '1080p',
    });
    assert.equal(bounds.maxKbps, 12000);
    assert.ok(bounds.startKbps >= 7000, `Expected sharp start bitrate >= 7000 kbps, got ${bounds.startKbps}`);
    assert.ok(bounds.minKbps >= 2000 && bounds.minKbps < bounds.startKbps);

    const tuned = tuneVideoSdpForDesktopLowLatency(sampleSdp, {
      targetBitrateBps: 12_000_000,
      fps: 60,
      quality: '1080p',
      enabled: true,
    });

    // H.264 keeps packetization-mode & profile-level-id AND gains x-google bitrate bounds
    assert.match(
      tuned,
      /a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f;x-google-min-bitrate=\d+;x-google-start-bitrate=\d+;x-google-max-bitrate=12000/,
    );
    // VP9 without existing fmtp receives an fmtp line with bitrate bounds
    assert.match(
      tuned,
      /a=rtpmap:96 VP9\/90000\r\na=fmtp:96 x-google-min-bitrate=\d+;x-google-start-bitrate=\d+;x-google-max-bitrate=12000/,
    );
    // RTX lines are untouched
    assert.ok(tuned.includes('a=fmtp:103 apt=102\r\n'));
    assert.ok(tuned.includes('a=fmtp:97 apt=96'));
    // Audio Opus line is 100% untouched
    assert.ok(
      tuned.includes(
        'a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;maxaveragebitrate=256000',
      ),
    );
    // Strict Web isolation: enabled:false returns untouched SDP
    assert.equal(
      tuneVideoSdpForDesktopLowLatency(sampleSdp, {
        targetBitrateBps: 12_000_000,
        fps: 60,
        quality: '1080p',
        enabled: false,
      }),
      sampleSdp,
    );
    console.log('✓ 1. Video SDP low-latency tuning verified (H264/VP9 fast ramp, Opus/RTX/Web untouched)');
  }

  // 2. High-priority single-layer sender encoding hints
  {
    const hints = buildDesktopLowLatencySenderEncoding({
      maxBitrate: 12_000_000,
      maxFramerate: 60,
      scaleResolutionDownBy: 1,
      degradationPreference: 'maintain-framerate',
      enableSingleLayerScalability: true,
    });
    assert.equal(hints.priority, 'high');
    assert.equal(hints.networkPriority, 'high');
    assert.equal(hints.scalabilityMode, 'L1T1');
    assert.equal(hints.maxBitrate, 12_000_000);
    assert.equal(hints.maxFramerate, 60);
    assert.equal(hints.degradationPreference, 'maintain-framerate');
    console.log('✓ 2. High-priority low-latency sender encoding hints verified');
  }

  // 3. P2P remote track adapter setPlayoutDelay -> RTCRtpReceiver jitterBufferTarget + playoutDelayHint + A/V sync
  {
    const fakeVideoTrack = {
      id: 'v-1',
      kind: 'video',
      muted: false,
      addEventListener() {},
    } as unknown as MediaStreamTrack;
    const fakeAudioTrack = {
      id: 'a-1',
      kind: 'audio',
      muted: false,
      addEventListener() {},
    } as unknown as MediaStreamTrack;

    const fakeVideoReceiver = {
      track: fakeVideoTrack,
      jitterBufferTarget: null as number | null,
      playoutDelayHint: null as number | null,
    };
    const fakeAudioReceiver = {
      track: fakeAudioTrack,
      jitterBufferTarget: null as number | null,
      playoutDelayHint: null as number | null,
    };
    const fakePc = {
      getReceivers: () => [fakeVideoReceiver, fakeAudioReceiver],
    } as unknown as RTCPeerConnection;

    const videoAdapter = createP2PRemoteTrackAdapter({
      mediaStreamTrack: fakeVideoTrack,
      sid: 'p2p-v-1',
      kind: 'video',
      getPeerConnection: () => fakePc,
    });
    const audioAdapter = createP2PRemoteTrackAdapter({
      mediaStreamTrack: fakeAudioTrack,
      sid: 'p2p-a-1',
      kind: 'audio',
      getPeerConnection: () => fakePc,
    });

    assert.equal(typeof videoAdapter.setPlayoutDelay, 'function');
    assert.equal(typeof audioAdapter.setPlayoutDelay, 'function');

    // Apply synchronized low-latency playout (22 ms) across both video and audio
    applySyncPlayoutDelay(
      videoAdapter as unknown as Parameters<typeof applySyncPlayoutDelay>[0],
      audioAdapter as unknown as Parameters<typeof applySyncPlayoutDelay>[1],
      0.022,
    );
    assert.equal(fakeVideoReceiver.jitterBufferTarget, 22);
    assert.equal(fakeVideoReceiver.playoutDelayHint, 0.022);
    assert.equal(fakeAudioReceiver.jitterBufferTarget, 22);
    assert.equal(fakeAudioReceiver.playoutDelayHint, 0.022);
    console.log('✓ 3. P2P receiver jitterBufferTarget + playoutDelayHint + A/V sync verified');
  }

  // 4. Adaptive Desktop receiver low-latency buffer sizing & smooth downward hysteresis
  {
    const clean = computeDesktopReceiverTargetBufferMs({
      jitterMs: 2.5,
      lossRate: 0,
      freezeDelta: 0,
      fps: 60,
      preferUltraLowLatency: true,
    });
    assert.equal(clean.profile, 'ultra-low');
    assert.ok(clean.targetMs >= 16 && clean.targetMs <= 26, `Expected 16..26 ms, got ${clean.targetMs}`);

    const spike = computeDesktopReceiverTargetBufferMs({
      jitterMs: 32,
      lossRate: 0.04,
      freezeDelta: 1,
      fps: 60,
      previousTargetMs: clean.targetMs,
    });
    assert.equal(spike.profile, 'protective');
    assert.ok(spike.targetMs >= 70 && spike.targetMs <= 120, `Expected protective buffer, got ${spike.targetMs}`);

    // Recovery must step down smoothly (max -6 ms per sample) instead of abruptly jumping
    const recoverStep1 = computeDesktopReceiverTargetBufferMs({
      jitterMs: 2.0,
      lossRate: 0,
      freezeDelta: 0,
      fps: 60,
      previousTargetMs: spike.targetMs,
    });
    assert.equal(recoverStep1.targetMs, spike.targetMs - 6);
    console.log('✓ 4. Adaptive low-latency jitter buffer & smooth hysteresis verified');
  }

  // 5. Adaptive network engine strictly respects manual settings and adapts smoothly in Auto mode
  {
    const manualPlan = evaluateDesktopAdaptiveNetworkPlan({
      availableOutgoingBitrateBps: 5_000_000,
      targetBitrateBps: 15_000_000,
      actualBitrateBps: 14_500_000,
      rttMs: 95,
      jitterMs: 35,
      packetLossRate: 0.05,
      configuredQuality: '1080p',
      configuredFps: 60,
      realEncodeFps: 58,
      realSentFps: 56,
      bandwidthLimited: true,
      manualBitrateMbps: 15,
      previousBitrateScale: 1.0,
    });
    assert.equal(manualPlan.respectsManualSettings, true);
    assert.equal(manualPlan.effectiveBitrateScale, 1.0);
    assert.equal(manualPlan.recommendedBitrateBps, 15_000_000);
    assert.equal(manualPlan.recommendedAction, 'respect-manual-settings');
    assert.ok(manualPlan.advisoryMessage && manualPlan.advisoryMessage.includes('manual'));

    const autoStepDown = evaluateDesktopAdaptiveNetworkPlan({
      availableOutgoingBitrateBps: 6_000_000,
      targetBitrateBps: 12_000_000,
      actualBitrateBps: 7_000_000,
      rttMs: 120,
      jitterMs: 18,
      packetLossRate: 0.045,
      configuredQuality: '1080p',
      configuredFps: 60,
      realEncodeFps: 60,
      realSentFps: 55,
      bandwidthLimited: true,
      manualBitrateMbps: null,
      previousBitrateScale: 1.0,
    });
    assert.equal(autoStepDown.recommendedAction, 'smooth-step-down');
    assert.equal(autoStepDown.effectiveBitrateScale, 0.9);

    const autoRecover = evaluateDesktopAdaptiveNetworkPlan({
      availableOutgoingBitrateBps: 20_000_000,
      targetBitrateBps: 12_000_000,
      actualBitrateBps: 10_800_000,
      rttMs: 18,
      jitterMs: 3,
      packetLossRate: 0,
      configuredQuality: '1080p',
      configuredFps: 60,
      realEncodeFps: 60,
      realSentFps: 60,
      bandwidthLimited: false,
      manualBitrateMbps: null,
      previousBitrateScale: 0.9,
    });
    assert.equal(autoRecover.recommendedAction, 'smooth-recover');
    assert.equal(autoRecover.effectiveBitrateScale, 0.95);
    console.log('✓ 5. Manual-safe adaptive network planner verified');
  }

  // 6. 6-stage FPS separation, end-to-end latency breakdown & 5-stage bottleneck classification
  {
    const optimal = computeDesktopEndToEndVideoMetrics({
      requestedFps: 60,
      capturedFps: 60,
      encodedFps: 60,
      sentFps: 60,
      receivedFps: 60,
      displayedFps: 60,
      encodeTimeMs: 4.2,
      packetSendDelayMs: 1.8,
      rttMs: 16,
      jitterMs: 2.0,
      jitterBufferMs: 20,
      decodeTimeMs: 3.0,
      packetLossRate: 0,
      encoderMode: 'hardware',
      decoderMode: 'hardware',
    });
    assert.equal(optimal.bottleneckStage, 'optimal');
    assert.equal(optimal.captureIntervalMs, 16.7);
    assert.equal(optimal.networkOneWayMs, 8);
    // 4.2 + 1.8 + 8 + 20 + 3.0 = 37.0 ms
    assert.equal(optimal.totalVideoLatencyMs, 37);

    const captureBottleneck = computeDesktopEndToEndVideoMetrics({
      requestedFps: 60,
      capturedFps: 18,
      encodedFps: 18,
      sentFps: 18,
      receivedFps: 18,
      displayedFps: 18,
      encodeTimeMs: 4.0,
      rttMs: 20,
      jitterMs: 2,
      jitterBufferMs: 22,
      decodeTimeMs: 3.0,
      packetLossRate: 0,
    });
    assert.equal(captureBottleneck.bottleneckStage, 'capture');

    const encodeBottleneck = computeDesktopEndToEndVideoMetrics({
      requestedFps: 60,
      capturedFps: 60,
      encodedFps: 32,
      sentFps: 32,
      receivedFps: 32,
      displayedFps: 32,
      encodeTimeMs: 22.5,
      rttMs: 18,
      jitterMs: 2,
      jitterBufferMs: 22,
      decodeTimeMs: 3.0,
      packetLossRate: 0,
      encoderMode: 'software',
    });
    assert.equal(encodeBottleneck.bottleneckStage, 'encode');
    assert.ok(encodeBottleneck.bottleneckLabel.includes('Software/CPU'));

    const networkBottleneck = computeDesktopEndToEndVideoMetrics({
      requestedFps: 60,
      capturedFps: 60,
      encodedFps: 60,
      sentFps: 60,
      receivedFps: 42,
      displayedFps: 42,
      encodeTimeMs: 4.5,
      rttMs: 220,
      jitterMs: 40,
      jitterBufferMs: 85,
      decodeTimeMs: 3.0,
      packetLossRate: 0.04,
      qualityLimitationReason: 'bandwidth',
    });
    assert.equal(networkBottleneck.bottleneckStage, 'network');

    const decodeBottleneck = computeDesktopEndToEndVideoMetrics({
      requestedFps: 60,
      capturedFps: 60,
      encodedFps: 60,
      sentFps: 60,
      receivedFps: 60,
      displayedFps: 35,
      encodeTimeMs: 4.5,
      rttMs: 15,
      jitterMs: 2,
      jitterBufferMs: 20,
      decodeTimeMs: 19.5,
      packetLossRate: 0,
      decoderMode: 'software',
    });
    assert.equal(decodeBottleneck.bottleneckStage, 'decode');

    const renderBottleneck = computeDesktopEndToEndVideoMetrics({
      requestedFps: 60,
      capturedFps: 60,
      encodedFps: 60,
      sentFps: 60,
      receivedFps: 60,
      displayedFps: 36,
      encodeTimeMs: 4.0,
      rttMs: 15,
      jitterMs: 2,
      jitterBufferMs: 20,
      decodeTimeMs: 3.5,
      packetLossRate: 0,
      decoderMode: 'hardware',
    });
    assert.equal(renderBottleneck.bottleneckStage, 'render');

    // Never invents metrics when nothing is measured
    const unmeasured = computeDesktopEndToEndVideoMetrics({
      requestedFps: 60,
      capturedFps: null,
      encodedFps: null,
      sentFps: null,
      receivedFps: null,
      displayedFps: null,
      encodeTimeMs: null,
      rttMs: null,
      jitterMs: null,
      jitterBufferMs: null,
      decodeTimeMs: null,
      packetLossRate: null,
    });
    assert.equal(unmeasured.captureIntervalMs, null);
    assert.equal(unmeasured.totalVideoLatencyMs, null);
    console.log('✓ 6. 6-stage FPS & 5-stage bottleneck classification verified');
  }

  // 7. DesktopLiveComparison exposes real captureIntervalMs, packetSendDelayMs, jitterMs, keyFramesEncoded
  {
    const diag: LiveEncoderDiagnostics = {
      encoderMode: 'hardware',
      codec: 'H264',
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
      bitrateBps: 11_800_000,
      senderMaxBitrateBps: 12_000_000,
      framesDropped: 0,
      framesEncoded: 3600,
      encodeTimeMs: 4.1,
      packetSendDelayMs: 1.9,
      keyFramesEncoded: 12,
      packetLossRate: 0,
      jitterMs: 2.4,
      rttMs: 14,
      availableOutgoingBitrate: 30_000_000,
      encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
      qualityLimitationReason: 'none',
      qualityLimitationDurations: null,
      qualityLimitationDurationsDelta: null,
      bottleneck: 'none',
      activeLayersCount: 1,
      activeLayerRids: [],
    };
    const cmp = evaluateDesktopLiveComparison({
      configuredQuality: '1080p',
      configuredFps: 60,
      configuredBitrateBps: 12_000_000,
      configuredCodec: 'h264',
      hardwareMode: 'auto',
      gpuPreference: 'dedicated',
      diagnostics: diag,
      sysTelemetry: null,
      connectionStateLabel: 'P2P Direto',
    });
    assert.equal(cmp.captureIntervalMs, 16.7);
    assert.equal(cmp.packetSendDelayMs, 1.9);
    assert.equal(cmp.jitterMs, 2.4);
    assert.equal(cmp.keyFramesEncoded, 12);
    assert.equal(cmp.overallStatus, 'optimal');
    console.log('✓ 7. DesktopLiveComparison extended broadcaster telemetry verified');
  }

  // 8. Electron powerSaveBlocker lifecycle, strict Desktop isolation & package.json version untouched
  {
    const mainCjs = fs.readFileSync(
      path.resolve(process.cwd(), 'electron/main.cjs'),
      'utf8',
    );
    assert.ok(mainCjs.includes('powerSaveBlocker'));
    assert.ok(mainCjs.includes("powerSaveBlocker.start('prevent-display-sleep')"));
    assert.ok(mainCjs.includes('syncLivePowerSaveBlocker(false)'));

    const p2pSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/lib/p2pStreamEngine.ts'),
      'utf8',
    );
    assert.ok(p2pSrc.includes('tuneVideoSdpForDesktopLowLatency'));
    assert.ok(p2pSrc.includes('buildDesktopLowLatencySenderEncoding'));
    assert.ok(p2pSrc.includes('jitterBufferTarget'));
    assert.ok(p2pSrc.includes('isDesktopWindowsAudioEnhancedRuntime()'));

    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'),
    );
    assert.equal(pkg.version, '1.0.3', 'Version must remain 1.0.3 (no release bump)');
    console.log('✓ 8. Electron powerSaveBlocker, Desktop isolation & version 1.0.3 verified');
  }

  console.log('ALL 8 PARSEC-INSPIRED DESKTOP VIDEO OPTIMIZATION TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
