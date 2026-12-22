import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import { buildClCommandLine } from '../scripts/buildBlackEngineBench.mjs';
import {
  H264RtpDepacketizer,
  H264RtpPacketizer,
  KeyframeRequestThrottle,
  convert100nsPtsToRtp90k,
  evaluateNativeBitrateAdaptation,
  extractAnnexBNalus,
  validateH264WebRtcSdp,
} from '../src/lib/h264RtpPacketizer.ts';
import {
  buildRealPipelineDiagnostics,
  buildViewerPlaybackOptimizationPlan,
  buildWebDisplayCaptureConstraints,
  buildWebRtcBrowserEncodingPolicy,
  tuneReceiverAndVideoForLowLatency60Fps,
} from '../src/lib/webStreamOptimization.ts';
import {
  STAGE4_VALIDATED_HARDWARE_BASELINE,
  STAGE4_WEBRTC_INTEGRATION_CONTRACT,
  STAGE4_WEBRTC_TRANSPORT_CANDIDATES,
} from '../src/lib/nativeEngineContracts.ts';

const require = createRequire(import.meta.url);
const benchApi = require('../native/black-engine-bench/index.cjs');
const bridgeApi = require('../electron/nativeWebRtcBridge.cjs');

const REPO_ROOT = process.cwd();
const CPP_SOURCE = fs.readFileSync(
  path.join(REPO_ROOT, 'native', 'black-engine-bench', 'src', 'bench_main.cpp'),
  'utf8',
);

test('Etapa 4: WGC agile callback fixes 0x8000001C while preserving 2ms polling fallback and DXGI wait decoupling', () => {
  // Winsock2 MUST precede windows.h on MSVC
  const winsockIdx = CPP_SOURCE.indexOf('#include <winsock2.h>');
  const windowsIdx = CPP_SOURCE.indexOf('#include <windows.h>');
  assert.ok(winsockIdx > 0 && windowsIdx > winsockIdx, 'winsock2.h must precede windows.h');
  assert.ok(CPP_SOURCE.includes('#include <objbase.h>'));
  assert.ok(CPP_SOURCE.includes('#include <functional>'));
  assert.ok(CPP_SOURCE.includes('ws2_32.lib'));

  // Agile COM/WinRT callback fixing RO_E_MUST_BE_AGILE (0x8000001C)
  assert.ok(CPP_SOURCE.includes('class AgileWgcEventHandler'));
  assert.ok(CPP_SOURCE.includes('IAgileObject'));
  assert.ok(CPP_SOURCE.includes('CoCreateFreeThreadedMarshaler'));
  assert.ok(CPP_SOURCE.includes('struct WgcSharedEventState'));
  assert.ok(CPP_SOURCE.includes('wgcFrameArrivedRegisterHr'));
  assert.ok(CPP_SOURCE.includes('agile-frame-arrived'));
  assert.ok(CPP_SOURCE.includes('polling-fallback-2ms'));
  assert.ok(CPP_SOURCE.includes('Sleep(2)'));

  // Preserved Etapa 3 DXGI wait decoupling fix
  const dxgiSection = CPP_SOURCE.slice(CPP_SOURCE.indexOf('void RunDxgiDuplicationLoop'));
  assert.ok(dxgiSection.includes('AcquireNextFrame(waitMs, &fi, &res)'));
  assert.equal(dxgiSection.includes('cadence.ComputeAcquireWaitMs'), false);

  // Real C++ RFC 6184 RTP Loopback + PLI ForceKeyFrame
  assert.ok(CPP_SOURCE.includes('struct Rfc6184RtpLoopbackSession'));
  assert.ok(CPP_SOURCE.includes('CODECAPI_AVEncVideoForceKeyFrame'));
  assert.ok(CPP_SOURCE.includes('--wgc-mode'));
  assert.ok(CPP_SOURCE.includes('--test-pli-sec'));
  assert.ok(CPP_SOURCE.includes('rtp-loopback'));

  // Build helper includes ws2_32.lib while preserving MSVC fixes
  const clCmd = buildClCommandLine({
    srcFile: 'C:\\src\\bench_main.cpp',
    outObj: 'C:\\out\\bench_main.obj',
    outExe: 'C:\\out\\black_engine_bench.exe',
  });
  assert.ok(clCmd.includes('ws2_32.lib'));
  assert.ok(clCmd.includes('mf.lib'));
  assert.ok(clCmd.includes('/Fo"C:\\out\\bench_main.obj"'));
});

test('Etapa 4: RFC 6184 H.264 RTP packetizer/depacketizer preserves bit-exact SPS+PPS (STAP-A), Single NAL, and FU-A + NACK', () => {
  // Build synthetic Annex-B Access Unit: SPS (7) + PPS (8) + large 3200-byte IDR (5)
  const sps = Uint8Array.from([0x67, 0x42, 0xe0, 0x2a, 0x96, 0x54, 0x03, 0xc0, 0x11, 0x3f]);
  const pps = Uint8Array.from([0x68, 0xce, 0x3c, 0x80]);
  const idr = new Uint8Array(3200);
  idr[0] = 0x65; // IDR slice
  for (let i = 1; i < idr.length; i += 1) idr[i] = (i * 37 + 11) & 0xff;

  const sc = Uint8Array.from([0, 0, 0, 1]);
  const idrAu = new Uint8Array(sc.length * 3 + sps.length + pps.length + idr.length);
  let off = 0;
  for (const part of [sc, sps, sc, pps, sc, idr]) {
    idrAu.set(part, off);
    off += part.length;
  }

  assert.equal(extractAnnexBNalus(idrAu).length, 3);
  assert.equal(convert100nsPtsToRtp90k(10_000_000), 90_000);

  const packetizer = new H264RtpPacketizer({ mtuBytes: 1200, initialSeq: 100 });
  const depacketizer = new H264RtpDepacketizer();

  const pkts1 = packetizer.packetizeAnnexBAccessUnit(idrAu, 166_667);
  assert.ok(pkts1.length >= 4, 'Must aggregate SPS+PPS into STAP-A and fragment 3200B IDR via FU-A');
  assert.equal(pkts1[0].packetizationKind, 'stap-a');
  assert.equal(pkts1[1].packetizationKind, 'fu-a');
  assert.equal(pkts1[pkts1.length - 1].marker, true, 'Final RTP packet of AU must set marker bit');
  assert.equal(pkts1[0].timestamp90k, 1500);

  let completed = null;
  for (const pkt of pkts1) {
    const res = depacketizer.pushPacket(pkt.raw);
    if (res.completedAccessUnit) completed = res.completedAccessUnit;
  }
  assert.ok(completed, 'Depacketizer must reconstruct full Access Unit on marker bit');
  assert.equal(completed.containsSps, true);
  assert.equal(completed.containsPps, true);
  assert.equal(completed.containsIdr, true);
  assert.equal(completed.incomplete, false);
  assert.deepEqual(completed.annexB, idrAu, 'Reconstructed Annex-B bytes must be 100% bit-exact');

  // Verify NACK cache lookup returns exact lost packet
  const retrans = packetizer.getRetransmissionPackets([pkts1[1].sequenceNumber]);
  assert.equal(retrans.length, 1);
  assert.deepEqual(retrans[0].raw, pkts1[1].raw);

  // Verify inline SPS/PPS injection when a later IDR arrives without SPS/PPS
  const idrOnly = new Uint8Array(sc.length + idr.length);
  idrOnly.set(sc, 0);
  idrOnly.set(idr, sc.length);
  const pkts2 = packetizer.packetizeAnnexBAccessUnit(idrOnly, 333_333);
  assert.equal(packetizer.spsPpsInjectedCount, 1);
  assert.equal(pkts2[0].packetizationKind, 'stap-a');

  // Verify loss gap detection & PLI trigger on dropped packets
  const smallSlice = Uint8Array.from([0, 0, 0, 1, 0x41, 0x9a, 0x22, 0x33, 0x44]);
  for (let k = 0; k < 5; k += 1) {
    packetizer.packetizeAnnexBAccessUnit(smallSlice, 500_000 + k * 166_667);
  }
  const latePkts = packetizer.packetizeAnnexBAccessUnit(smallSlice, 2_000_000);
  const lossRes = depacketizer.pushPacket(latePkts[0].raw);
  assert.ok(lossRes.newlyMissingSeqs.length >= 4);
  assert.equal(lossRes.shouldRequestPli, true);
});

test('Etapa 4: SDP H.264/DTLS validation, PLI throttle, and congestion policy preserve 1080p resolution and natural headroom', () => {
  const validSdp = [
    'v=0',
    'o=- 1 2 IN IP4 127.0.0.1',
    'a=fingerprint:sha-256 AA:BB:CC:DD',
    'm=video 9 UDP/TLS/RTP/SAVPF 96',
    'a=rtpmap:96 H264/90000',
    'a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e02a',
    'a=rtcp-fb:96 nack',
    'a=rtcp-fb:96 nack pli',
    'a=rtcp-fb:96 ccm fir',
    'a=rtcp-fb:96 transport-cc',
  ].join('\r\n');

  const okSdp = validateH264WebRtcSdp(validSdp);
  assert.equal(okSdp.compatible, true);
  assert.equal(okSdp.selectedPayloadType, 96);
  assert.equal(okSdp.profileLevelId, '42e02a');
  assert.equal(okSdp.supportsNack, true);
  assert.equal(okSdp.supportsPli, true);
  assert.equal(okSdp.supportsFir, true);
  assert.equal(okSdp.supportsTransportCc, true);
  assert.equal(okSdp.hasDtlsFingerprint, true);

  // Rejects improvised insecure SDP missing DTLS-SRTP fingerprint
  const noDtls = validateH264WebRtcSdp(validSdp.replace('a=fingerprint:sha-256 AA:BB:CC:DD\r\n', ''));
  assert.equal(noDtls.compatible, false);
  assert.equal(noDtls.hasDtlsFingerprint, false);

  // PLI cooldown >= 250ms prevents keyframe storms
  const pliGate = new KeyframeRequestThrottle(250);
  assert.equal(pliGate.shouldTrigger(1000), true);
  assert.equal(pliGate.shouldTrigger(1100), false);
  assert.equal(pliGate.shouldTrigger(1260), true);
  assert.equal(pliGate.suppressedCount, 1);

  // Healthy 12 Mbps link allows modest burst headroom (~13.8 Mbps) without silent resolution drop
  const healthy = evaluateNativeBitrateAdaptation({
    requestedBitrateMbps: 12,
    currentTargetBitrateMbps: 12,
    packetLossRate: 0,
    rttMs: 22,
  });
  assert.equal(healthy.congested, false);
  assert.equal(healthy.nextTargetBitrateMbps, 12);
  assert.ok(healthy.maxAllowedBurstMbps >= 13.5 && healthy.maxAllowedBurstMbps <= 14.5);
  assert.equal(healthy.preserveResolution, true);

  // Congestion smoothly reduces bitrate with clear notice, still preserving 1080p resolution
  const congested = evaluateNativeBitrateAdaptation({
    requestedBitrateMbps: 12,
    currentTargetBitrateMbps: 12,
    packetLossRate: 0.05,
    rttMs: 140,
  });
  assert.equal(congested.congested, true);
  assert.ok(congested.nextTargetBitrateMbps < 12);
  assert.equal(congested.preserveResolution, true);
  assert.ok(congested.adaptationNotice && congested.adaptationNotice.includes('Full HD'));
});

test('Etapa 4: isolated Desktop Native->WebRTC bridge enforces default-off, zero-idle, bounded queue, and instant Chromium fallback', async () => {
  // Disabled by default
  assert.equal(bridgeApi.resolveNativeEngineActivation({}).useNativeEngine, false);
  assert.equal(bridgeApi.resolveNativeEngineActivation({}).engine, 'chromium-webrtc');

  // Never activates HW native when user disabled hardware acceleration
  const hwOff = bridgeApi.resolveNativeEngineActivation({
    experimentalNativeEngineEnabled: true,
    platform: 'win32',
    hardwareAccelerationMode: 'disabled',
    transportBackendAvailable: true,
  });
  assert.equal(hwOff.useNativeEngine, false);

  // Bounded queue preserves IDR keyframes while dropping stale non-IDR frames
  const q = new bridgeApi.BoundedH264FrameQueue(3);
  q.push({ seq: 1, isIdr: true, annexB: new Uint8Array([0, 0, 0, 1, 0x65]) });
  q.push({ seq: 2, isIdr: false, annexB: new Uint8Array([0, 0, 0, 1, 0x41]) });
  q.push({ seq: 3, isIdr: false, annexB: new Uint8Array([0, 0, 0, 1, 0x41]) });
  q.push({ seq: 4, isIdr: false, annexB: new Uint8Array([0, 0, 0, 1, 0x41]) });
  assert.equal(q.size, 3);
  assert.equal(q.droppedBackpressureCount, 1);
  assert.equal(q.shift().seq, 1, 'IDR keyframe must be preserved over stale P-frame');

  let forcedKeyFrames = 0;
  let lastBitrate = 12;
  let forwarded = 0;
  let stopped = false;

  const bridge = new bridgeApi.NativeWebRtcSessionBridge({
    peerBackend: {
      start: async () => {},
      sendH264AccessUnit: () => { forwarded += 1; },
      handleSignal: async (env: { fromPeerId: string }) => ({ kind: 'answer', toPeerId: env.fromPeerId }),
      removePeer: async () => {},
      stop: async () => { stopped = true; },
    },
    signalingSend: async () => {},
    encoderControl: {
      requestKeyFrame: () => { forcedKeyFrames += 1; },
      updateBitrateMbps: (m: number) => { lastBitrate = m; },
      stop: async () => {},
    },
  });

  assert.equal(bridge.isIdle(), true);

  // Never allows wgc-window without explicit HWND/window (no silent monitor substitution)
  await assert.rejects(
    () => bridge.start({ captureApi: 'wgc-window' }),
    /nunca substituir silenciosamente/i,
  );

  await bridge.start({ captureApi: 'dxgi', width: 1920, height: 1080, fps: 60, requestedBitrateMbps: 12 });
  await bridge.handleSignalingEnvelope({ kind: 'offer', fromPeerId: 'viewer-web-1', fromRole: 'viewer', forceRestart: true });
  bridge.ingestEncodedAccessUnit({ isIdr: true, annexB: new Uint8Array([0, 0, 0, 1, 0x65]) });
  bridge.handleKeyframeRequest(1000);
  bridge.handleKeyframeRequest(1050); // suppressed by 250ms throttle
  bridge.applyCongestionBitrateMbps(9.5, 'Ajuste de rede');

  const diag = bridge.getDiagnostics();
  assert.equal(diag.connectedPeers, 1);
  assert.equal(forwarded, 1);
  assert.equal(forcedKeyFrames, 1);
  assert.equal(lastBitrate, 9.5);
  assert.equal(diag.stats.iceRestartsTriggered, 1);

  const fb = await bridge.triggerFallbackToChromium('Erro simulado de transporte');
  assert.equal(fb.engine, 'chromium-webrtc');
  assert.equal(stopped, true);
  assert.equal(bridge.getDiagnostics().connectedPeers, 0);
});

test('Etapa 4: Web/Mobile optimizations, honest 16-metric diagnostics, CLI rtp-loopback, and strict preservation', () => {
  const capturePlan = buildWebDisplayCaptureConstraints({ resolution: '1080p', fps: 60 });
  assert.equal(capturePlan.video.width.ideal, 1920);
  assert.equal(capturePlan.video.height.ideal, 1080);
  assert.equal(capturePlan.video.frameRate.ideal, 60);
  assert.equal(capturePlan.nativeWindowsCaptureUsed, false);

  const encPolicy = buildWebRtcBrowserEncodingPolicy({
    targetBitrateMbps: 12,
    targetFps: 60,
    hardwareAccelerationDisabled: true,
  });
  assert.equal(encPolicy.allowHardwareAcceleration, false);
  assert.equal(encPolicy.degradationPreference, 'maintain-resolution');
  assert.equal(encPolicy.generateArtificialPaddingTraffic, false);

  const mobilePlan = buildViewerPlaybackOptimizationPlan({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148',
  });
  const desktopPlan = buildViewerPlaybackOptimizationPlan({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0.0.0',
  });
  assert.equal(mobilePlan.deviceClass, 'mobile-web');
  assert.equal(desktopPlan.deviceClass, 'desktop-web');
  assert.ok(mobilePlan.targetPlayoutDelaySec > desktopPlan.targetPlayoutDelaySec);

  const fakeReceiver: { playoutDelayHint?: number; jitterBufferTarget?: number } = {
    playoutDelayHint: 0,
    jitterBufferTarget: 0,
  };
  const tuned = tuneReceiverAndVideoForLowLatency60Fps({
    receiver: fakeReceiver as unknown as RTCRtpReceiver,
    plan: desktopPlan,
  });
  assert.equal(tuned.receiverTuned, true);
  assert.equal(fakeReceiver.playoutDelayHint, 0.045);

  // Honest 16-metric diagnostics NEVER copy configuredFps into unmeasured fields
  const diag = buildRealPipelineDiagnostics({
    engine: 'black-engine-native-experimental',
    configuredWidth: 1920,
    configuredHeight: 1080,
    configuredFps: 60,
    requestedBitrateMbps: 12,
    captureFps: 59.916,
    encodedFps: 59.916,
  });
  assert.equal(diag.captureFps, 59.916);
  assert.equal(diag.displayedFps, null, 'Unmeasured displayedFps must stay null, never copy configuredFps');
  assert.equal(diag.actualBitrateMbps, null);

  // CLI orchestrator supports rtp-loopback & --wgc-mode + enforces 0-frame failure rule
  const rtpOpts = benchApi.parseBenchCliArgs([
    '--mode', 'rtp-loopback',
    '--api', 'wgc-window',
    '--hwnd', '0x001A08C2',
    '--wgc-mode', 'event',
    '--test-pli-sec', '5',
    '--rtp-mtu', '1200',
  ]);
  assert.deepEqual(benchApi.validateBenchOptions(rtpOpts), []);
  const cliArgs = benchApi.buildNativeCliArgs(rtpOpts);
  assert.ok(cliArgs.includes('--wgc-mode') && cliArgs.includes('event'));
  assert.ok(cliArgs.includes('--test-pli-sec') && cliArgs.includes('5'));

  const zeroRtp = benchApi.buildSanitizedReport(
    { ok: true, capture: { apiDeliveredFrames: 0 } },
    rtpOpts,
  );
  assert.equal(zeroRtp.ok, false);

  // Architecture matrix & hardware baseline honesty
  assert.equal(STAGE4_WEBRTC_INTEGRATION_CONTRACT.browserRtcPeerConnectionAcceptsRawH264Directly, false);
  const rec = STAGE4_WEBRTC_TRANSPORT_CANDIDATES.find((c) => c.recommended);
  assert.equal(rec?.id, 'libdatachannel');
  assert.equal(rec?.requiresNewDependencyApproval, true);
  assert.equal(STAGE4_VALIDATED_HARDWARE_BASELINE.priorityTarget, '1080p@60fps');
  assert.equal(STAGE4_VALIDATED_HARDWARE_BASELINE.physicallyValidatedGpus[0].model, 'AMD Radeon RX 7600');

  // Strict preservation & Web isolation
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.0.8');
  const mainCjs = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'main.cjs'), 'utf8');
  assert.equal(mainCjs.includes('nativeWebRtcBridge'), false, 'Production main.cjs must NOT auto-load experimental bridge');
  for (const rel of [
    'src/lib/h264RtpPacketizer.ts',
    'src/lib/webStreamOptimization.ts',
    'src/lib/nativeEngineContracts.ts',
  ]) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.equal(content.includes('node:'), false, `${rel} must never import Node modules`);
    assert.equal(
      /(?:from\s+['"]electron['"]|require\(\s*['"]electron['"]\s*\))/.test(content),
      false,
      `${rel} must never import Electron`,
    );
  }
});
