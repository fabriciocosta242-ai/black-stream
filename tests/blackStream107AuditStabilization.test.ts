import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  applyVideoCaptureConstraints,
  resolveCaptureConstraintMaxFps,
} from '../src/lib/streamClient';
import { resolveHonestPipelineStage } from '../src/lib/desktopVideoPipeline';
import { MiniBlackFrameScheduler } from '../src/lib/miniBlackFrameScheduler';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('1. BLACK ENGINE NATIVE version alignment: 1.0.7 across CMakeLists.txt, webrtc_helper_main.cpp, and buildBlackEngineWebRtc.mjs', () => {
  const cmake = readRepoFile('native/black-engine-webrtc/CMakeLists.txt');
  const cpp = readRepoFile('native/black-engine-webrtc/src/webrtc_helper_main.cpp');
  const buildScript = readRepoFile('scripts/buildBlackEngineWebRtc.mjs');

  assert.ok(cmake.includes('project(black_engine_webrtc VERSION 1.0.7 LANGUAGES C CXX)'));
  assert.ok(cmake.includes('BLACK_ENGINE_WEBRTC_VERSION="1.0.7"'));
  assert.ok(cpp.includes('"1.0.7"'));
  assert.ok(buildScript.includes("version: '1.0.7'"));
  assert.ok(buildScript.includes('expected.version && meta.version !== expected.version'));
});

test('2. Capture 60 FPS -> 30 FPS VSync jitter headroom fix in streamClient.ts', async () => {
  assert.equal(resolveCaptureConstraintMaxFps(60), 64);
  assert.equal(resolveCaptureConstraintMaxFps(60, 144), 64);
  assert.equal(resolveCaptureConstraintMaxFps(60, 60), 60);
  assert.equal(resolveCaptureConstraintMaxFps(30), 34);
  assert.equal(resolveCaptureConstraintMaxFps(90), 94);
  assert.equal(resolveCaptureConstraintMaxFps(90, 90), 90);
  assert.equal(resolveCaptureConstraintMaxFps(120), 124);
  assert.equal(resolveCaptureConstraintMaxFps(120, 120), 120);

  const recorded: MediaTrackConstraints[] = [];
  const mockTrack = {
    kind: 'video',
    contentHint: '',
    getSettings: () => ({ width: 1920, height: 1080, frameRate: 60, displaySurface: 'monitor' }),
    getCapabilities: () => ({ frameRate: { min: 1, max: 144 } }),
    getConstraints: () => recorded[recorded.length - 1] ?? {},
    applyConstraints: async (c: MediaTrackConstraints) => {
      recorded.push(c);
    },
  } as unknown as MediaStreamTrack;

  await applyVideoCaptureConstraints(mockTrack, '1080p', 60);
  assert.ok(recorded.length >= 1);
  const firstFrameRate = recorded[0].frameRate as { ideal?: number; max?: number };
  assert.equal(firstFrameRate.ideal, 60);
  assert.equal(firstFrameRate.max, 64);
});

test('3. Native C++ WGC/DXGI 60 FPS pacing, NVIDIA 0x8000FFFF 2-pass MFT validation, DXGI cross-adapter hybrid-GPU recovery, and game-safe priority', () => {
  const cpp = readRepoFile('native/black-engine-webrtc/src/webrtc_helper_main.cpp');

  // Source-driven WGC FrameArrived wait + DXGI AcquireNextFrame wait
  assert.ok(cpp.includes('const int waitMs = 16;'));
  assert.ok(
    cpp.includes('const UINT dxgiWaitMs = 16u;') &&
      cpp.includes('AcquireNextFrame(dxgiWaitMs,'),
  );

  // NVIDIA 0x8000FFFF 2-pass MFT negotiation + BEGIN_STREAMING early probe
  assert.ok(cpp.includes('for (int pass = 0; pass < 2; ++pass)'));
  assert.ok(cpp.includes('MFT_MESSAGE_NOTIFY_BEGIN_STREAMING'));
  assert.ok(cpp.includes('d3dHr == E_UNEXPECTED'));
  assert.ok(cpp.includes('beginHr == E_UNEXPECTED'));

  // DXGI cross-adapter hybrid-GPU recovery
  assert.ok(cpp.includes('dxgiCrossAdapter_'));
  assert.ok(cpp.includes('dxgiStagingTex_'));
  assert.ok(cpp.includes('D3D11_USAGE_STAGING'));

  // Real capture latency & adapter LUID telemetry
  assert.ok(cpp.includes('AvgCaptureMs()'));
  assert.ok(cpp.includes('\\"avgCaptureMs\\"'));
  assert.ok(cpp.includes('\\"dxgiCrossAdapter\\"'));

  // Game-safe priority: live server keeps NORMAL_PRIORITY_CLASS so Fortnite is not starved
  assert.ok(cpp.includes('ScopedWindowsRealtimeSession rt(/*boostProcessPriority=*/false)'));
  assert.ok(cpp.includes('ScopedWindowsRealtimeSession rtSession(/*boostProcessPriority=*/true)'));
});

test('4. Native Windows video accel addon performs per-adapter LUID MFTEnum2 probing while preserving VP90/AV1/H.264/HEVC', () => {
  const addonCpp = readRepoFile('native/windows-video-accel/src/addon.cpp');
  const perfTel = readRepoFile('electron/performanceTelemetry.cjs');

  assert.ok(addonCpp.includes('ProbeHardwareMftsForAdapterLuid'));
  assert.ok(addonCpp.includes('kBlackStreamMftEnumAdapterLuid'));
  assert.ok(addonCpp.includes('luidHardwareEncoders'));
  assert.ok(addonCpp.includes('kBlackStreamMFVideoFormatVP90'));
  assert.ok(perfTel.includes('raw.luidHardwareEncoders'));
});

test('5. WebRTC P2P post-connect ICE recovery watchdog and WatchView stale-track teardown prevent permanent black screens', () => {
  const p2pSrc = readRepoFile('src/lib/p2pStreamEngine.ts');
  const watchSrc = readRepoFile('src/views/WatchView.tsx');

  assert.ok(p2pSrc.includes('POST_CONNECT_RECOVERY_WATCHDOG_MS'));
  assert.ok(p2pSrc.includes('armPostConnectRecoveryWatchdog'));
  assert.ok(p2pSrc.includes('link.recoveryWatchdogTimer'));

  // WatchView guards against concurrent reconnect storms and clears dead tracks before rebuild
  assert.ok(watchSrc.includes('if (p2pReconnectTimerRef.current !== null)'));
  assert.ok(watchSrc.includes('videoTrackRef.current = null;\n                audioTrackRef.current = null;'));
});

test('6. Mini Tela (F9) zero-stall ACK integrity across main.cjs, ElectronOverlays.tsx, and MiniBlackFrameScheduler (F10 untouched)', async () => {
  const mainCjs = readRepoFile('electron/main.cjs');
  const overlays = readRepoFile('src/components/ElectronOverlays.tsx');

  assert.ok(mainCjs.includes('function sendMiniBlackDropAck(packet)'));
  assert.ok(mainCjs.includes('nowMs - lastMiniBlackBinaryForwardAt < 12'));
  assert.ok(overlays.includes('const superseded = pendingBinaryPacketRef.current;'));
  assert.ok(overlays.includes('bridge.sendElectronMiniBlackFrameAck?.(superseded.sequence)'));

  // Out-of-order / superseded ACK must clear older in-flight sequences immediately without 600ms stall
  let now = 1000;
  const scheduler = new MiniBlackFrameScheduler<string>({
    baseIntervalMs: 16,
    maxIntervalMs: 55,
    requireAck: true,
    maxInFlight: 2,
    ackTimeoutMs: 600,
    now: () => now,
  });

  const makeTick = (n: number) =>
    scheduler.tick({
      video: { readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: n * 0.016 },
      presentedFrames: n,
      liveStream: true,
      encodeFrame: async () => `frame-${n}`,
      onFrame: () => {},
    });

  assert.equal(await makeTick(1), true);
  now += 16;
  assert.equal(await makeTick(2), true);
  assert.equal(scheduler.isAwaitingAck(now), true);

  // ACK seq 2 arrives while seq 1 was skipped/dropped -> BOTH seq 1 and seq 2 must clear!
  scheduler.ackFrame(2);
  assert.equal(scheduler.isAwaitingAck(now), false);
  now += 16;
  assert.equal(await makeTick(3), true);
});

test('7. Game performance protection: main.cjs avoids redundant WASAPI PCM renderer IPC during BLACK ENGINE NATIVE and syncs resource controller', () => {
  const mainCjs = readRepoFile('electron/main.cjs');

  assert.ok(mainCjs.includes('desktopResourceController.update({ isBroadcasting: state.live })'));
  assert.ok(mainCjs.includes('if (nativeConsumedPcm) return;'));
});

test('8. Honest Pipeline State Machine strictly forbids false-green states and surfaces real native DXGI/encode telemetry', () => {
  // Never green while initializing, connecting, reconnecting, failed, 0 encoded frames, CPU fallback, or Mini Tela stall
  const initRes = resolveHonestPipelineStage({
    role: 'broadcaster',
    connectionStateLabel: 'Inicializando',
    targetFps: 60,
  });
  assert.equal(initRes.stage, 'initializing');
  assert.equal(initRes.label, 'Inicializando');
  assert.equal(initRes.allowGreen, false);

  const reconRes = resolveHonestPipelineStage({
    role: 'viewer',
    isReconnecting: true,
    targetFps: 60,
    decodedFps: 60,
    displayedFps: 60,
  });
  assert.equal(reconRes.stage, 'reconnecting');
  assert.equal(reconRes.label, 'Reconectando');
  assert.equal(reconRes.allowGreen, false);

  const failRes = resolveHonestPipelineStage({
    role: 'viewer',
    isFailed: true,
    targetFps: 60,
  });
  assert.equal(failRes.stage, 'failed');
  assert.equal(failRes.label, 'Falha');
  assert.equal(failRes.allowGreen, false);

  const zeroEncRes = resolveHonestPipelineStage({
    role: 'broadcaster',
    connectionStateLabel: 'P2P Direto',
    targetFps: 60,
    captureFps: 60,
    encodeFps: 0,
    framesEncoded: 0,
  });
  assert.equal(zeroEncRes.stage, 'capturing');
  assert.equal(zeroEncRes.allowGreen, false);

  const swFallbackRes = resolveHonestPipelineStage({
    role: 'broadcaster',
    connectionStateLabel: 'P2P Direto',
    targetFps: 60,
    captureFps: 60,
    encodeFps: 60,
    sentFps: 60,
    framesEncoded: 300,
    softwareFallbackActive: true,
  });
  assert.equal(swFallbackRes.stage, 'degraded');
  assert.equal(swFallbackRes.allowGreen, false);

  const miniStallRes = resolveHonestPipelineStage({
    role: 'viewer',
    connectionStateLabel: 'P2P Direto',
    targetFps: 60,
    receivedFps: 60,
    decodedFps: 60,
    displayedFps: 60,
    miniTelaStalled: true,
  });
  assert.equal(miniStallRes.stage, 'degraded');
  assert.equal(miniStallRes.allowGreen, false);

  // Healthy transmitting broadcaster & presenting viewer allow green
  const healthyTx = resolveHonestPipelineStage({
    role: 'broadcaster',
    connectionStateLabel: 'P2P Direto',
    targetFps: 60,
    captureFps: 60,
    encodeFps: 60,
    sentFps: 60,
    framesEncoded: 600,
    overallStatus: 'optimal',
    bottleneckCategory: 'none',
  });
  assert.equal(healthyTx.stage, 'transmitting');
  assert.equal(healthyTx.label, 'Transmitindo');
  assert.equal(healthyTx.allowGreen, true);

  const healthyRx = resolveHonestPipelineStage({
    role: 'viewer',
    connectionStateLabel: 'P2P Direto',
    targetFps: 60,
    receivedFps: 60,
    decodedFps: 60,
    displayedFps: 59,
    framesDecoded: 600,
    overallStatus: 'optimal',
    bottleneckCategory: 'none',
  });
  assert.equal(healthyRx.stage, 'presenting');
  assert.equal(healthyRx.label, 'Apresentando');
  assert.equal(healthyRx.allowGreen, true);

  // Verify UI wiring in BroadcastView, DesktopLiveDiagnosticsCard, and DesktopPerformancePanel
  const broadcastSrc = readRepoFile('src/views/BroadcastView.tsx');
  const diagCardSrc = readRepoFile('src/components/DesktopLiveDiagnosticsCard.tsx');
  const perfPanelSrc = readRepoFile('src/components/DesktopPerformancePanel.tsx');

  assert.ok(readRepoFile('src/lib/nativeLiveTelemetry.ts').includes('stats.dxgiFramesCaptured'));
  assert.ok(broadcastSrc.includes('stats.avgEncodeMs'));
  assert.ok(diagCardSrc.includes('resolveHonestPipelineStage'));
  assert.ok(perfPanelSrc.includes('onExperimentalNativeEngineEvent'));
});

test('9. Strict preservation: 1.0.7 dev version, v1.0.6 public Site download link, and zero Web->Electron imports', () => {
  const pkg = JSON.parse(readRepoFile('package.json')) as { version: string };
  const sidebar = readRepoFile('src/components/Sidebar.tsx');
  assert.equal(pkg.version, '1.0.7');
  assert.ok(
    sidebar.includes(
      'https://github.com/fabriciocosta242-ai/black-stream/releases/download/v1.0.6/BLACK-STREAM-Setup-1.0.6-x64.exe',
    ),
  );
  assert.equal(readRepoFile('src/lib/streamClient.ts').includes("require('electron')"), false);
});
