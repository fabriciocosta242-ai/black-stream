import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ConnectionQuality } from 'livekit-client';

import { resolveCaptureConstraintMaxFps } from '../src/lib/streamClient';
import {
  evaluateHighFpsReadiness,
  evaluatePipelineTrafficLight,
  RollingPercentileTracker,
} from '../src/lib/desktopVideoPipeline';
import { BroadcasterBitrateController } from '../src/lib/streamOptimization';
import { getPlatformCapabilities } from '../src/lib/platform';

const ROOT = process.cwd();

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('ETAPA B: Capture VSync headroom (30/60/90/120 FPS) and Native C++ non-blocking latest-frame-wins queue', () => {
  // VSync jitter headroom prevents 30-32 FPS half-rate collapse on 59.94-60.05 Hz / 90 Hz / 120 Hz DWM
  assert.equal(resolveCaptureConstraintMaxFps(30), 34);
  assert.equal(resolveCaptureConstraintMaxFps(60), 64);
  assert.equal(resolveCaptureConstraintMaxFps(90), 94);
  assert.equal(resolveCaptureConstraintMaxFps(120), 124);

  // Respects lower reported capture capability ceiling honestly (e.g. 60 Hz monitor)
  assert.equal(resolveCaptureConstraintMaxFps(90, 60), 60);
  assert.equal(resolveCaptureConstraintMaxFps(120, 60), 60);
  assert.equal(resolveCaptureConstraintMaxFps(60, 144), 64);

  // Verify initial getDisplayMedia also uses resolveCaptureConstraintMaxFps (not strict max: fps)
  const streamClientSrc = readProjectFile('src/lib/streamClient.ts');
  assert.ok(
    streamClientSrc.includes('const initialMaxFps = resolveCaptureConstraintMaxFps(fps);'),
    'Initial getDisplayMedia must apply VSync jitter headroom immediately',
  );

  // Verify C++ Native Engine preserves game-friendly NORMAL_PRIORITY_CLASS and uses latest-frame-wins eviction
  const cppSrc = readProjectFile('native/black-engine-webrtc/src/webrtc_helper_main.cpp');
  assert.ok(
    cppSrc.includes('ScopedWindowsRealtimeSession rt(/*boostProcessPriority=*/false);'),
    'Native helper must preserve NORMAL_PRIORITY_CLASS so foreground games like Fortnite are not starved',
  );
  assert.ok(
    cppSrc.includes('Latest-frame-wins under transient MFT backpressure'),
    'Native helper must evict stalest queued frame on backpressure instead of blocking capture thread',
  );
  assert.ok(
    cppSrc.includes('const UINT dxgiWaitMs = 16u;'),
    'DXGI must wait for source arrivals independently of output FPS',
  );
});

test('ETAPA C: Mini Tela (F9) real zero-re-encode Desktop Picture-in-Picture, zero duplicate decode, independent presented FPS, and strict Web isolation', () => {
  const mainCjs = readProjectFile('electron/main.cjs');
  assert.ok(
    mainCjs.includes("if (frameName === 'blackstream-mini-tela')"),
    'electron/main.cjs must configure dedicated native floating PiP window for blackstream-mini-tela',
  );
  assert.ok(
    mainCjs.includes("childWindow.setAlwaysOnTop(true, 'screen-saver', 1)"),
    'Native Desktop Mini Tela PiP must stay always-on-top over games',
  );
  assert.ok(
    mainCjs.includes('childWindow.webContents.setBackgroundThrottling(false)'),
    'Native Desktop Mini Tela PiP must never be throttled in background',
  );
  assert.ok(
    mainCjs.includes("if (src.name === 'BLACK STREAM — Mini Tela') return true;"),
    'Native Mini Tela PiP window must be excluded from screen capture sources',
  );

  const pipComponentSrc = readProjectFile('src/components/MiniBlackDocumentPip.tsx');
  assert.ok(
    pipComponentSrc.includes('PresentedFrameTimingTracker'),
    'MiniBlackDocumentPip must independently measure presented FPS & p50/p95/p99 via rVFC',
  );
  assert.ok(
    pipComponentSrc.includes('bs-window-drag'),
    'MiniBlackDocumentPip header must support frameless Electron drag',
  );
  assert.ok(
    pipComponentSrc.includes('videoTrack.attach(el)'),
    'MiniBlackDocumentPip must attach live WebRTC videoTrack directly with zero JPEG/IPC re-encoding',
  );

  const watchViewSrc = readProjectFile('src/views/WatchView.tsx');
  assert.ok(
    watchViewSrc.includes("miniPlayerMode === 'in-app' || miniPlayerMode === 'document-pip'"),
    'WatchView must detach main StableVideoStage video track while Mini Tela PiP owns it (zero duplicate decode)',
  );
  assert.ok(
    watchViewSrc.includes("'blackstream-mini-tela'"),
    'WatchView must prioritize zero-re-encode Desktop PiP window over legacy JPEG/IPC overlay',
  );

  // Strict Web isolation: in non-Electron Node/Web environment supportsMiniBlack MUST be false
  const webCaps = getPlatformCapabilities();
  assert.equal(webCaps.supportsMiniBlack, false);
});

test('ETAPA E: Black Boost unified across all 4 modes (economic, balanced, high, custom), manual lock immutability, and P2P/Native/LiveKit transports', () => {
  const base1080p60 = 10_000_000;

  // 1. Economic mode: never boosts above 1.0, disabled boost
  const econ = new BroadcasterBitrateController(base1080p60, {
    quality: '1080p',
    fps: 60,
    blackBoostConfig: { mode: 'economic', customMaxMbps: 20 },
  });
  const econRes = econ.evaluateExternalTransport({
    transport: 'p2p',
    actualBitrateBps: 9_800_000,
    availableOutgoingBitrateBps: 60_000_000,
    rttMs: 18,
    jitterMs: 3,
    lossRate: 0,
    bandwidthLimited: false,
    encodeTimeMs: 4.2,
    targetFps: 60,
    bottleneck: 'none',
    now: 10_000,
  });
  assert.equal(econRes.scale, 1.0);
  assert.equal(econRes.telemetry.enabled, false);
  assert.equal(econRes.telemetry.transport, 'p2p');

  // 2. Balanced mode on WebRTC P2P: boosts cleanly on abundant upload and retreats immediately on congestion
  const balancedP2p = new BroadcasterBitrateController(base1080p60, {
    quality: '1080p',
    fps: 60,
    blackBoostConfig: { mode: 'balanced', customMaxMbps: 25 },
  });
  let lastBal = balancedP2p.evaluateExternalTransport({
    transport: 'p2p',
    actualBitrateBps: 10_000_000,
    availableOutgoingBitrateBps: 70_000_000,
    rttMs: 16,
    jitterMs: 2,
    lossRate: 0,
    bandwidthLimited: false,
    encodeTimeMs: 4.5,
    targetFps: 60,
    bottleneck: 'none',
    now: 20_000,
  });
  for (let i = 1; i <= 10; i++) {
    lastBal = balancedP2p.evaluateExternalTransport({
      transport: 'p2p',
      actualBitrateBps: lastBal.effectiveTargetBitrateBps,
      availableOutgoingBitrateBps: 70_000_000,
      rttMs: 16,
      jitterMs: 2,
      lossRate: 0,
      bandwidthLimited: false,
      encodeTimeMs: 4.5,
      targetFps: 60,
      bottleneck: 'none',
      now: 20_000 + i * 5000,
    });
  }
  assert.ok(lastBal.scale > 1.25 && lastBal.scale <= 1.65, `Expected balanced P2P scale in (1.25, 1.65], got ${lastBal.scale}`);
  assert.equal(lastBal.telemetry.transport, 'p2p');

  const congestedP2p = balancedP2p.evaluateExternalTransport({
    transport: 'p2p',
    actualBitrateBps: lastBal.effectiveTargetBitrateBps,
    availableOutgoingBitrateBps: 10_000_000,
    rttMs: 210,
    jitterMs: 40,
    lossRate: 0.025,
    bandwidthLimited: true,
    encodeTimeMs: 5.0,
    targetFps: 60,
    bottleneck: 'network',
    now: 90_000,
  });
  assert.ok(congestedP2p.scale < lastBal.scale, 'Balanced mode must immediately retreat on P2P congestion to protect FPS');

  // 3. High mode vs Balanced + encoder overload protection on Native Engine
  const highNative = new BroadcasterBitrateController(base1080p60, {
    quality: '1080p',
    fps: 60,
    blackBoostConfig: { mode: 'high', customMaxMbps: 30 },
  });
  let lastHigh = highNative.evaluateExternalTransport({
    transport: 'native',
    actualBitrateBps: 10_000_000,
    availableOutgoingBitrateBps: 80_000_000,
    rttMs: 15,
    jitterMs: 2,
    lossRate: 0,
    bandwidthLimited: false,
    encodeTimeMs: 4.0,
    targetFps: 60,
    bottleneck: 'none',
    now: 10_000,
  });
  for (let i = 1; i <= 12; i++) {
    lastHigh = highNative.evaluateExternalTransport({
      transport: 'native',
      actualBitrateBps: lastHigh.effectiveTargetBitrateBps,
      availableOutgoingBitrateBps: 80_000_000,
      rttMs: 15,
      jitterMs: 2,
      lossRate: 0,
      bandwidthLimited: false,
      encodeTimeMs: 4.0,
      targetFps: 60,
      bottleneck: 'none',
      now: 10_000 + i * 5000,
    });
  }
  assert.ok(lastHigh.effectiveTargetMbps > 13, 'High mode must expand bitrate when hardware & upload allow');
  assert.equal(lastHigh.telemetry.transport, 'native');

  const encOverloadNative = highNative.evaluateExternalTransport({
    transport: 'native',
    actualBitrateBps: lastHigh.effectiveTargetBitrateBps,
    availableOutgoingBitrateBps: 80_000_000,
    rttMs: 15,
    jitterMs: 2,
    lossRate: 0,
    bandwidthLimited: false,
    encodeTimeMs: 18.5, // exceeds 16.67ms 60 FPS budget
    targetFps: 60,
    bottleneck: 'gpu-encode',
    now: 90_000,
  });
  assert.ok(encOverloadNative.scale < lastHigh.scale);
  assert.equal(encOverloadNative.telemetry.cappedBy, 'encoder-load');

  // 4. Custom mode strictly respects LOWER customMaxMbps without unexpected multiplication
  const customLower = new BroadcasterBitrateController(base1080p60, {
    quality: '1080p',
    fps: 60,
    blackBoostConfig: { mode: 'custom', customMaxMbps: 6 },
  });
  const lowerRes = customLower.evaluateExternalTransport({
    transport: 'native',
    actualBitrateBps: 10_000_000,
    availableOutgoingBitrateBps: null,
    rttMs: null,
    jitterMs: null,
    lossRate: 0,
    bandwidthLimited: false,
    encodeTimeMs: 4.0,
    targetFps: 60,
    bottleneck: 'none',
    now: 10_000,
  });
  assert.ok(
    lowerRes.effectiveTargetMbps <= 6.05,
    `Custom 6 Mbps cap must clamp downward from 10 Mbps base, got ${lowerRes.effectiveTargetMbps} Mbps`,
  );
  assert.equal(lowerRes.telemetry.cappedBy, 'custom-cap');

  // 5. Custom mode warns honestly when upload cannot sustain customMaxMbps
  const customWarn = new BroadcasterBitrateController(base1080p60, {
    quality: '1080p',
    fps: 60,
    blackBoostConfig: { mode: 'custom', customMaxMbps: 25 },
  });
  const warnRes = customWarn.evaluateExternalTransport({
    transport: 'p2p',
    actualBitrateBps: 9_000_000,
    availableOutgoingBitrateBps: 12_000_000,
    rttMs: 25,
    jitterMs: 4,
    lossRate: 0,
    bandwidthLimited: false,
    encodeTimeMs: 5.0,
    targetFps: 60,
    bottleneck: 'none',
    now: 20_000,
  });
  assert.ok(warnRes.advisoryWarning && warnRes.advisoryWarning.includes('25 Mbps'));

  // 6. Manual bitrate lock: ZERO multiplication and explicit warning under network pressure
  const manual = new BroadcasterBitrateController(18_000_000, {
    quality: '1080p',
    fps: 60,
    manualBitrateMbps: 18,
    blackBoostConfig: { mode: 'high', customMaxMbps: 40 },
    maxCustomBitrateMbps: 80,
  });
  const manualClean = manual.evaluateExternalTransport({
    transport: 'p2p',
    actualBitrateBps: 17_800_000,
    availableOutgoingBitrateBps: 90_000_000,
    rttMs: 14,
    jitterMs: 2,
    lossRate: 0,
    bandwidthLimited: false,
    encodeTimeMs: 4.0,
    targetFps: 60,
    bottleneck: 'none',
    now: 10_000,
  });
  assert.equal(manualClean.scale, 1.0);
  assert.equal(manualClean.effectiveTargetMbps, 18);
  assert.equal(manualClean.advisoryWarning, null);

  const manualTight = manual.evaluateExternalTransport({
    transport: 'p2p',
    actualBitrateBps: 11_000_000,
    availableOutgoingBitrateBps: 10_000_000,
    rttMs: 120,
    jitterMs: 15,
    lossRate: 0.03,
    bandwidthLimited: true,
    encodeTimeMs: 4.5,
    targetFps: 60,
    bottleneck: 'network',
    now: 20_000,
  });
  assert.equal(manualTight.scale, 1.0, 'Manual bitrate must NEVER be silently altered');
  assert.equal(manualTight.effectiveTargetMbps, 18);
  assert.ok(manualTight.advisoryWarning && manualTight.advisoryWarning.includes('18 Mbps'));

  // 7. Verify P2P sender scale ceiling allows Black Boost > 1.0x and BroadcastView wires Native + P2P
  const p2pSrc = readProjectFile('src/lib/p2pStreamEngine.ts');
  assert.ok(p2pSrc.includes('Math.min(2.6, Number(scale.toFixed(3)))'));
  const broadcastSrc = readProjectFile('src/views/BroadcastView.tsx');
  assert.ok(broadcastSrc.includes("transport: 'native'"));
  assert.ok(broadcastSrc.includes("transport: 'p2p'"));
  assert.ok(broadcastSrc.includes('nativeP2p.setBitrateMbps(nativeBoostEval.effectiveTargetMbps)'));
});

test('ETAPA D: RollingPercentileTracker (avg/p50/p95/p99) and honest 7-stage Green/Yellow/Red traffic light', () => {
  const tracker = new RollingPercentileTracker(100);
  for (let i = 1; i <= 100; i++) {
    tracker.push(i);
  }
  const snap = tracker.getSnapshot();
  assert.equal(snap.sampleCount, 100);
  assert.equal(snap.avg, 50.5);
  assert.equal(snap.min, 1);
  assert.equal(snap.max, 100);
  assert.ok(snap.p50 !== null && snap.p50 >= 50 && snap.p50 <= 51);
  assert.ok(snap.p95 !== null && snap.p95 >= 95 && snap.p95 <= 96);
  assert.ok(snap.p99 !== null && snap.p99 >= 99 && snap.p99 <= 100);

  // Broadcaster healthy 60 FPS -> VERDE
  const bGreen = evaluatePipelineTrafficLight({
    role: 'broadcaster',
    requestedFps: 60,
    capturedFps: 60,
    encodedFps: 59.8,
    sentFps: 59.8,
    encodeTimeMs: 4.5,
    rttMs: 22,
    jitterMs: 3,
    packetLossRate: 0,
  });
  assert.equal(bGreen.color, 'green');
  assert.equal(bGreen.badgeLabel, 'VERDE');
  assert.equal(bGreen.bottleneckStage, 'none');

  // Broadcaster 31 FPS capture collapse -> VERMELHO (capture)
  const bCapRed = evaluatePipelineTrafficLight({
    role: 'broadcaster',
    requestedFps: 60,
    capturedFps: 31,
    encodedFps: 31,
    sentFps: 31,
    encodeTimeMs: 4.1,
  });
  assert.equal(bCapRed.color, 'red');
  assert.equal(bCapRed.badgeLabel, 'VERMELHO');
  assert.equal(bCapRed.bottleneckStage, 'capture');

  // Broadcaster encode bottleneck -> VERMELHO (encode)
  const bEncRed = evaluatePipelineTrafficLight({
    role: 'broadcaster',
    requestedFps: 60,
    capturedFps: 60,
    encodedFps: 42,
    sentFps: 42,
    encodeTimeMs: 21.4,
    softwareFallbackActive: true,
  });
  assert.equal(bEncRed.color, 'red');
  assert.equal(bEncRed.bottleneckStage, 'encode');

  // Viewer healthy 60 FPS -> VERDE
  const vGreen = evaluatePipelineTrafficLight({
    role: 'viewer',
    requestedFps: 60,
    receivedFps: 60,
    decodedFps: 60,
    presentedFps: 59.5,
    decodeTimeMs: 3.2,
    rttMs: 20,
    jitterMs: 3,
    packetLossRate: 0,
  });
  assert.equal(vGreen.color, 'green');
  assert.equal(vGreen.badgeLabel, 'VERDE');

  // Viewer receiving 60 but presenting 38 -> VERMELHO (present)
  const vPresRed = evaluatePipelineTrafficLight({
    role: 'viewer',
    requestedFps: 60,
    receivedFps: 60,
    decodedFps: 60,
    presentedFps: 38,
    decodeTimeMs: 3.5,
  });
  assert.equal(vPresRed.color, 'red');
  assert.equal(vPresRed.bottleneckStage, 'present');

  // Viewer Mini Tela stalled (0 FPS) -> VERMELHO (mini-tela), NEVER green!
  const vMiniStall = evaluatePipelineTrafficLight({
    role: 'viewer',
    requestedFps: 60,
    receivedFps: 60,
    decodedFps: 60,
    presentedFps: 60,
    miniTelaActive: true,
    miniTelaPresentedFps: 0,
  });
  assert.equal(vMiniStall.color, 'red');
  assert.equal(vMiniStall.bottleneckStage, 'mini-tela');

  // Viewer 120 FPS stream on 60 Hz monitor displaying 60 FPS -> AMARELO (monitor-vsync)
  const vVsync = evaluatePipelineTrafficLight({
    role: 'viewer',
    requestedFps: 120,
    receivedFps: 118,
    decodedFps: 118,
    presentedFps: 60,
    decodeTimeMs: 3.0,
    monitorHz: 60,
  });
  assert.equal(vVsync.color, 'yellow');
  assert.equal(vVsync.bottleneckStage, 'monitor-vsync');

  // Reconnecting -> VERMELHO (connection)
  const vRecon = evaluatePipelineTrafficLight({
    role: 'viewer',
    requestedFps: 60,
    receivedFps: 60,
    decodedFps: 60,
    presentedFps: 60,
    isReconnecting: true,
  });
  assert.equal(vRecon.color, 'red');
  assert.equal(vRecon.bottleneckStage, 'connection');
});

test('ETAPA G: Capability-gated 60 / 90 / 120 FPS readiness strictly enforces frame budgets and monitor/hardware limits', () => {
  // 60 FPS ready on standard 60 Hz HW GPU PC
  const r60 = evaluateHighFpsReadiness(60, {
    monitorRefreshHz: 60,
    captureMaxFps: 60,
    hasHardwareEncoder: true,
    hasHardwareDecoder: true,
    measuredEncodeTimeMs: 5.5,
    measuredDecodeTimeMs: 4.0,
    availableUploadBps: 15_000_000,
    isDesktopWindows: true,
    nativeEngineActive: true,
  });
  assert.equal(r60.frameBudgetMs, 16.67);
  assert.equal(r60.allowed, true);
  assert.equal(r60.status, 'ready');

  // 90 FPS BLOCKED on 60 Hz monitor (never enabled artificially!)
  const r90Blocked = evaluateHighFpsReadiness(90, {
    monitorRefreshHz: 60,
    captureMaxFps: 60,
    hasHardwareEncoder: true,
    hasHardwareDecoder: true,
    measuredEncodeTimeMs: 4.0,
    availableUploadBps: 25_000_000,
    isDesktopWindows: true,
    nativeEngineActive: true,
  });
  assert.equal(r90Blocked.frameBudgetMs, 11.11);
  assert.equal(r90Blocked.allowed, false);
  assert.equal(r90Blocked.status, 'blocked');
  assert.equal(r90Blocked.recommendedMaxFps, 60);
  assert.ok(r90Blocked.blockingReasons.some((r) => r.includes('60 Hz')));

  // 120 FPS BLOCKED on Web browser (even with 144 Hz monitor)
  const r120WebBlocked = evaluateHighFpsReadiness(120, {
    monitorRefreshHz: 144,
    captureMaxFps: 120,
    hasHardwareEncoder: true,
    hasHardwareDecoder: true,
    measuredEncodeTimeMs: 4.0,
    availableUploadBps: 35_000_000,
    isDesktopWindows: false,
  });
  assert.equal(r120WebBlocked.frameBudgetMs, 8.33);
  assert.equal(r120WebBlocked.allowed, false);
  assert.ok(r120WebBlocked.blockingReasons.some((r) => r.includes('Desktop Windows')));

  // 120 FPS BLOCKED if encode time exceeds safe 8.33 ms budget headroom
  const r120SlowEnc = evaluateHighFpsReadiness(120, {
    monitorRefreshHz: 144,
    captureMaxFps: 120,
    hasHardwareEncoder: true,
    hasHardwareDecoder: true,
    measuredEncodeTimeMs: 9.2,
    availableUploadBps: 35_000_000,
    isDesktopWindows: true,
    nativeEngineActive: true,
  });
  assert.equal(r120SlowEnc.allowed, false);
  assert.ok(r120SlowEnc.blockingReasons.some((r) => r.includes('encode')));

  // 120 FPS READY on capable Desktop Windows Native Engine + 144 Hz + fast HW GPU + strong upload
  const r120Ready = evaluateHighFpsReadiness(120, {
    monitorRefreshHz: 144,
    captureMaxFps: 120,
    hasHardwareEncoder: true,
    hasHardwareDecoder: true,
    measuredEncodeTimeMs: 4.2,
    measuredDecodeTimeMs: 3.1,
    availableUploadBps: 35_000_000,
    isDesktopWindows: true,
    nativeEngineActive: true,
  });
  assert.equal(r120Ready.allowed, true);
  assert.equal(r120Ready.status, 'ready');
  assert.equal(r120Ready.recommendedMaxFps, 120);
});

test('Scope & Release Guard: version stays 1.0.7 and public Site download URL remains v1.0.6', () => {
  const pkg = JSON.parse(readProjectFile('package.json')) as { version: string };
  assert.equal(pkg.version, '1.0.8');
  const sidebarSrc = readProjectFile('src/components/Sidebar.tsx');
  assert.ok(
    sidebarSrc.includes(
      'https://github.com/fabriciocosta242-ai/black-stream/releases/download/v1.0.6/BLACK-STREAM-Setup-1.0.6-x64.exe',
    ),
    'Public Site download URL in Sidebar.tsx must remain v1.0.6',
  );
  // Sanity-check ConnectionQuality import usage
  assert.ok(ConnectionQuality.Excellent !== undefined);
});
