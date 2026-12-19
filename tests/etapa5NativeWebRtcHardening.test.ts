import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  ETAPA5_AMD_AMF_VS_MEDIA_FOUNDATION_EVALUATION,
  ETAPA5_ELECTRON_TARGET_VERSION,
  ETAPA5_WEBRTC_BACKEND_EVALUATION,
  HysteresisCongestionController,
  STAGE5_HARDWARE_COMPATIBILITY_MATRIX,
  STAGE5_NATIVE_AUDIO_CONTRACT,
  analyzeSourceCadenceDiagnostics,
  buildStage5RealDiagnosticsSnapshot,
  classifyStage5Maturity,
  evaluateAvSyncDrift,
  evaluateHardwareStreamingRecommendation,
} from '../src/lib/nativeWebRtcArchitecture.ts';
import {
  PresentedFrameTimingTracker,
  extractWebRtcInboundVideoMetrics,
} from '../src/lib/webStreamOptimization.ts';
import {
  ETAPA5_PHYSICAL_BASELINE_RX7600,
  buildConsolidatedCsv,
  buildReadableSummary,
  buildScenarioPlan,
  compareWithBaseline,
  evaluateScenarioStatus,
  parseBatchCliArgs,
} from '../scripts/runEtapa5BatchValidation.mjs';

const require = createRequire(import.meta.url);
const bridgeApi = require('../electron/nativeWebRtcBridge.cjs');
const benchApi = require('../native/black-engine-bench/index.cjs');

const REPO_ROOT = process.cwd();
const CPP_SOURCE = fs.readFileSync(
  path.join(REPO_ROOT, 'native', 'black-engine-bench', 'src', 'bench_main.cpp'),
  'utf8',
);

test('Etapa 5: preserves validated Windows WGC ABI Invoke fix and adds Chrome/YouTube, RTP drain, and 5s window diagnostics', () => {
  // User's manual Windows WGC ABI fix MUST be preserved verbatim
  assert.ok(
    CPP_SOURCE.includes('ABI::Windows::Graphics::Capture::IGraphicsCaptureItem*, TArgs'),
    'Must preserve IGraphicsCaptureItem* ABI overload',
  );
  assert.ok(
    CPP_SOURCE.includes('ABI::Windows::Graphics::Capture::IDirect3D11CaptureFramePool*, TArgs'),
    'Must preserve IDirect3D11CaptureFramePool* ABI overload',
  );
  assert.ok(CPP_SOURCE.includes('HRESULT InvokeCore()'), 'Must preserve InvokeCore()');

  // Default DXGI 30-min cadence tolerance MUST remain 0.5ms unless opt-in diagnostic flag is passed
  assert.ok(CPP_SOURCE.includes('double leadToleranceMs = 0.5;'));
  assert.ok(CPP_SOURCE.includes('double cadenceToleranceMs = 0.5;'));
  assert.ok(CPP_SOURCE.includes('--cadence-tolerance-ms'));
  assert.ok(CPP_SOURCE.includes('--cadence-phase-lock'));
  assert.ok(CPP_SOURCE.includes('earlyTightWindowSkips'));
  assert.ok(CPP_SOURCE.includes('pumpGapMs'));
  assert.equal(CPP_SOURCE.includes('earlySkipDeltaMs.Clear()'), false, 'Must use Reset(), never Clear()');
  assert.ok(CPP_SOURCE.includes('earlySkipDeltaMs.Reset()'));

  // RTP shutdown drain & precise loss rate (37-packet delta investigation)
  assert.ok(CPP_SOURCE.includes('drainRequested.store(true'));
  assert.ok(CPP_SOURCE.includes('shutdownTailDeltaPackets'));
  assert.ok(CPP_SOURCE.includes('packetLossRatePrecise'));

  // 5-second rolling bitrate static-scene vs stall classification (0.16 Mbps investigation)
  assert.ok(CPP_SOURCE.includes('framesPerSecondBucket'));
  assert.ok(CPP_SOURCE.includes('minWindowClassification'));
  assert.ok(CPP_SOURCE.includes('excludedTrailingPartialSecond'));

  // CLI orchestrator parses & passes opt-in diagnostic flags without altering defaults
  const defaultOpts = benchApi.parseBenchCliArgs(['--mode', 'combined', '--api', 'dxgi']);
  assert.equal(defaultOpts.cadenceToleranceMs, 0.5);
  assert.equal(defaultOpts.cadencePhaseLock, false);
  const defaultCli = benchApi.buildNativeCliArgs(defaultOpts);
  assert.equal(defaultCli.includes('--cadence-tolerance-ms'), false);
  assert.equal(defaultCli.includes('--cadence-phase-lock'), false);

  const diagOpts = benchApi.parseBenchCliArgs([
    '--mode', 'combined',
    '--api', 'wgc-window',
    '--hwnd', '0x001A08C2',
    '--cadence-tolerance-ms', '3.5',
    '--cadence-phase-lock',
  ]);
  assert.equal(diagOpts.cadenceToleranceMs, 3.5);
  assert.equal(diagOpts.cadencePhaseLock, true);
  const diagCli = benchApi.buildNativeCliArgs(diagOpts);
  assert.ok(diagCli.includes('--cadence-tolerance-ms') && diagCli.includes('3.5'));
  assert.ok(diagCli.includes('--cadence-phase-lock'));

  const runScript = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'runNativeBench.mjs'), 'utf8');
  assert.ok(runScript.includes('stage5-youtube-diag'));
});

test('Etapa 5: hardened nativeWebRtcBridge enforces preflight, real backend gate, byte-bounded queues, per-viewer isolation, H.264 P-slice IDR recovery, cancelable start, idempotent stop, and credential redaction', async () => {
  // 1. Pre-flight rejects incomplete setup & marks video-only honestly
  const badPreflight = bridgeApi.validateNativeSessionPreflight({
    experimentalNativeEngineEnabled: false,
    platform: 'linux',
    capturePermissionGranted: false,
    captureApi: 'wgc-window',
    hardwareAccelerationMode: 'disabled',
    encoderMode: 'hw',
    encoderAvailable: false,
    peerBackendReady: false,
    width: 1920,
    height: 1080,
    fps: 60,
    requestedBitrateMbps: 12,
  });
  assert.equal(badPreflight.ok, false);
  assert.equal(badPreflight.canFallbackToChromium, true);
  assert.equal(badPreflight.audioMode, 'experimental-video-only');
  assert.ok(badPreflight.errors.length >= 5);

  const okPreflight = bridgeApi.validateNativeSessionPreflight({
    experimentalNativeEngineEnabled: true,
    platform: 'win32',
    capturePermissionGranted: true,
    captureApi: 'dxgi',
    hardwareAccelerationMode: 'auto',
    encoderMode: 'hw',
    encoderAvailable: true,
    peerBackendReady: true,
    opusAudioBackendReady: false,
    width: 1920,
    height: 1080,
    fps: 60,
    requestedBitrateMbps: 12,
  });
  assert.equal(okPreflight.ok, true);
  assert.equal(okPreflight.audioMode, 'experimental-video-only');

  // 2. NEVER marks session active without a real WebRTC transport backend
  const noBackendBridge = new bridgeApi.NativeWebRtcSessionBridge({});
  await assert.rejects(
    () => noBackendBridge.start({ captureApi: 'dxgi' }),
    /não está disponível/i,
  );
  assert.equal(noBackendBridge.isIdle(), true);
  assert.equal(noBackendBridge.ingestEncodedAccessUnit({ isIdr: true, annexB: new Uint8Array([0, 0, 0, 1, 0x65]) }), false);
  assert.equal(noBackendBridge.getDiagnostics().stats.framesForwardedToTransport, 0);

  // 3. Byte-budget bounded queue strictly enforces memory ceiling
  const byteQ = new bridgeApi.BoundedH264FrameQueue(8, { maxBytes: 128 * 1024, strictPFrameDependency: false });
  byteQ.push({ isIdr: true, annexB: new Uint8Array(60 * 1024) });
  byteQ.push({ isIdr: false, annexB: new Uint8Array(50 * 1024) });
  byteQ.push({ isIdr: false, annexB: new Uint8Array(50 * 1024) }); // exceeds 128 KiB -> evicts old P-frame
  assert.ok(byteQ.currentBytes <= 128 * 1024);
  assert.ok(byteQ.droppedByteBudgetCount >= 1);
  assert.equal(byteQ.dependencyRecoveryRequired, true);

  // 4. Per-viewer isolation + real transport backpressure + H.264 P-slice IDR recovery
  const sentByPeer: Record<string, number> = { fast: 0, slow: 0 };
  let slowCongested = true;
  let idrRequests = 0;

  const multiBridge = new bridgeApi.NativeWebRtcSessionBridge({
    maxQueuedFrames: 2,
    pliCooldownMs: 50,
    peerBackend: {
      start: async () => {},
      sendH264AccessUnit: (_frame: unknown, peerId: string) => {
        if (peerId === 'slow' && slowCongested) {
          return false; // real transport backpressure on slow viewer only
        }
        sentByPeer[peerId] = (sentByPeer[peerId] || 0) + 1;
        return true;
      },
      handleSignal: async () => null,
      removePeer: async () => {},
      stop: async () => {},
    },
    encoderControl: {
      requestKeyFrame: () => {
        idrRequests += 1;
      },
      updateBitrateMbps: () => {},
      stop: async () => {},
    },
  });

  await multiBridge.start({
    captureApi: 'dxgi',
    iceServers: [
      {
        urls: 'turn:relay.example.com:443',
        username: 'user1',
        credential: 'SUPER_SECRET_TURN_PASSWORD',
      },
    ],
  });
  await multiBridge.handleSignalingEnvelope({ kind: 'offer', fromPeerId: 'fast', fromRole: 'viewer' });
  await multiBridge.handleSignalingEnvelope({ kind: 'offer', fromPeerId: 'slow', fromRole: 'viewer' });

  const idrAu = { isIdr: true, annexB: new Uint8Array([0, 0, 0, 1, 0x65, 1, 2, 3]) };
  const pAu = { isIdr: false, annexB: new Uint8Array([0, 0, 0, 1, 0x41, 4, 5, 6]) };

  // Feed 1 IDR + 3 P-frames while 'slow' refuses packets:
  // 'fast' MUST receive all 4 frames without being blocked; 'slow' drops P-frames & triggers IDR recovery!
  multiBridge.ingestEncodedAccessUnit(idrAu);
  multiBridge.ingestEncodedAccessUnit(pAu);
  multiBridge.ingestEncodedAccessUnit(pAu);
  multiBridge.ingestEncodedAccessUnit(pAu);

  assert.equal(sentByPeer.fast, 4, 'Healthy viewer must NEVER be stalled by a slow viewer');
  assert.equal(sentByPeer.slow, 0, 'Rejected frames must NEVER be counted as sent');
  assert.ok(idrRequests >= 1, 'Dropped dependent P-frame must trigger IDR keyframe request');

  // Verify slow viewer enters awaitingIdrSync and skips broken P-frame until fresh IDR arrives
  const midDiag = multiBridge.getDiagnostics();
  const slowPeerDiag = midDiag.peers.find((p: { peerId: string }) => p.peerId === 'slow');
  assert.equal(slowPeerDiag.awaitingIdrSync, true);

  // Unclog slow viewer and deliver a fresh IDR -> slow viewer recovers cleanly!
  slowCongested = false;
  multiBridge.ingestEncodedAccessUnit(idrAu);
  assert.equal(sentByPeer.fast, 5);
  assert.ok(sentByPeer.slow >= 1, 'Fresh IDR must resynchronize previously congested viewer');

  // 5. Credential redaction: TURN password MUST NEVER appear in diagnostics JSON
  const diagJson = JSON.stringify(multiBridge.getDiagnostics());
  assert.equal(diagJson.includes('SUPER_SECRET_TURN_PASSWORD'), false);
  assert.ok(diagJson.includes('[REDACTED]'));
  assert.equal(multiBridge.getDiagnostics().audioMode, 'experimental-video-only');

  // 6. Idempotent stop
  await Promise.all([multiBridge.stop(), multiBridge.stop()]);
  assert.equal(multiBridge.isIdle(), true);

  // 7. Cancelable incomplete startup
  let releaseStart!: () => void;
  let backendStopCalls = 0;
  const slowStartBridge = new bridgeApi.NativeWebRtcSessionBridge({
    peerBackend: {
      start: () =>
        new Promise<void>((resolve) => {
          releaseStart = resolve;
        }),
      sendH264AccessUnit: () => true,
      stop: async () => {
        backendStopCalls += 1;
      },
    },
  });
  const startPromise = slowStartBridge.start({ captureApi: 'dxgi' });
  const stopPromise = slowStartBridge.stop();
  releaseStart();
  await assert.rejects(() => startPromise, /cancelada/i);
  await stopPromise;
  assert.equal(slowStartBridge.isIdle(), true);
  assert.ok(backendStopCalls >= 1);
});

test('Etapa 5: 15-point WebRTC backend evaluation, WASAPI preservation, hardware maturity, and 5-bitrate hysteresis congestion control', () => {
  // 15-point evaluation covers all 4 candidates, recommends libdatachannel C++, zero unauthorized installs
  assert.equal(ETAPA5_ELECTRON_TARGET_VERSION, '^45.6.1');
  assert.equal(ETAPA5_WEBRTC_BACKEND_EVALUATION.length, 4);
  const top = ETAPA5_WEBRTC_BACKEND_EVALUATION[0];
  assert.equal(top.id, 'libdatachannel-cpp-embedded');
  assert.equal(top.recommendedRank, 1);
  assert.equal(top.requiresUserApprovalBeforeInstall, true);
  assert.equal(top.installedInPackageJson, false);
  assert.equal(Object.keys(top.criteria).length, 15);

  // Audio contract preserves existing WASAPI modules & never auto-enables system loopback
  for (const modPath of STAGE5_NATIVE_AUDIO_CONTRACT.preservedWasapiModules) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, modPath)), `Preserved WASAPI module missing: ${modPath}`);
  }
  assert.equal(STAGE5_NATIVE_AUDIO_CONTRACT.currentStatus, 'experimental-video-only');
  assert.equal(STAGE5_NATIVE_AUDIO_CONTRACT.allowSilentSystemLoopbackFallback, false);
  assert.equal(STAGE5_NATIVE_AUDIO_CONTRACT.allowProgressiveAudioDelayToMaskVideoStall, false);

  const inSync = evaluateAvSyncDrift({
    audioRtpTimestamp48k: 48000,
    audioBaseRtp48k: 0,
    videoRtpTimestamp90k: 90000,
    videoBaseRtp90k: 0,
  });
  assert.equal(inSync.withinTolerance, true);
  assert.equal(inSync.action, 'in-sync');
  assert.equal(inSync.introducesProgressiveAudioDelay, false);

  const drifted = evaluateAvSyncDrift({
    audioRtpTimestamp48k: 48000 + 48 * 120,
    audioBaseRtp48k: 0,
    videoRtpTimestamp90k: 90000,
    videoBaseRtp90k: 0,
  });
  assert.equal(drifted.withinTolerance, false);
  assert.equal(drifted.action, 'resync-rtcp-sr');

  // 5-level maturity honesty: RX 7600 is benchmark-validated ONLY (not real remote WebRTC yet)
  assert.equal(
    classifyStage5Maturity({
      detected: true,
      available: true,
      initialized: true,
      benchmarkValidated: true,
      realTransmissionValidated: false,
    }),
    'validado-benchmark',
  );
  const amdEntry = STAGE5_HARDWARE_COMPATIBILITY_MATRIX.find((e) => e.gpuClass === 'amd-dedicated');
  const nvEntry = STAGE5_HARDWARE_COMPATIBILITY_MATRIX.find((e) => e.gpuClass === 'nvidia-dedicated');
  assert.equal(amdEntry?.maturityLevel, 'validado-benchmark');
  assert.equal(amdEntry?.physicallyValidatedRealWebRtc, false);
  assert.equal(nvEntry?.physicallyValidatedBenchmark, false);

  // Weak-PC policy NEVER silently drops user's 1080p unless explicitly authorized
  const weakDefault = evaluateHardwareStreamingRecommendation({
    gpuClass: 'intel-integrated',
    userSelectedResolution: '1080p',
    userSelectedFps: 60,
  });
  assert.equal(weakDefault.effectiveResolution, '1080p');
  assert.equal(weakDefault.suggestedAlternative, '720p60');

  const weakOptIn = evaluateHardwareStreamingRecommendation({
    gpuClass: 'cpu-software',
    userSelectedResolution: '1080p',
    userSelectedFps: 60,
    hardwareAccelerationDisabled: true,
    userAuthorized720p60Fallback: true,
  });
  assert.equal(weakOptIn.effectiveResolution, '720p');
  assert.equal(weakOptIn.effectiveFps, 60);
  assert.equal(weakOptIn.allowHardwareEncoder, false);

  // Hysteresis congestion controller: ignores single transient blip, steps down on sustained loss, recovers gradually
  const cc = new HysteresisCongestionController({
    requestedMbps: 12,
    consecutiveBadToStepDown: 2,
    consecutiveGoodToStepUp: 2,
    recoveryCooldownMs: 3000,
  });
  const blip = cc.evaluate({ nowMs: 1000, packetLossRate: 0.04, rttMs: 120 });
  assert.equal(blip.changed, false, 'Hysteresis must ignore single transient congestion sample');
  assert.equal(blip.bitrates.congestionAllowedMbps, 12);

  const sustained = cc.evaluate({
    nowMs: 2000,
    packetLossRate: 0.04,
    rttMs: 130,
    encoderProducedMbps: 11.8,
    transportSentMbps: 10.5,
    viewerReceivedMbps: 9.8,
  });
  assert.equal(sustained.changed, true);
  assert.equal(sustained.state, 'congested');
  assert.ok(sustained.bitrates.congestionAllowedMbps < 12);
  assert.equal(sustained.preserveResolution1080p, true);
  assert.equal(sustained.silentFpsCapTo30Applied, false);
  assert.ok(sustained.qualityReductionReason);

  // Recovery requires cooldown + consecutive clean samples
  cc.evaluate({ nowMs: 3500, packetLossRate: 0, rttMs: 25 });
  const tooEarly = cc.evaluate({ nowMs: 4000, packetLossRate: 0, rttMs: 25 });
  assert.equal(tooEarly.changed, false, 'Must wait for recovery cooldown before stepping up');
  const recovered = cc.evaluate({ nowMs: 5500, packetLossRate: 0, rttMs: 25 });
  assert.equal(recovered.changed, true);
  assert.ok(recovered.bitrates.congestionAllowedMbps > sustained.bitrates.congestionAllowedMbps);
});

test('Etapa 5: Chrome/YouTube analyzer, 28-metric honest diagnostics, Web/Mobile inbound metrics, Mini Tela F9 optimization, and strict preservation', () => {
  const cadenceDiag = analyzeSourceCadenceDiagnostics({
    targetFps: 60,
    captureOnlyFps: 56,
    combinedDefaultFps: 31,
    combinedPhaseLockFps: 59.1,
    combinedUncappedFps: 58.9,
    earlyTightWindowSkips: 420,
    encodeLatencyP50Ms: 31,
    pumpGapP50Ms: 32,
  });
  assert.equal(cadenceDiag.halfRateAliasingDetected, true);
  assert.equal(cadenceDiag.pumpWaitInflationSuspected, true);
  assert.equal(cadenceDiag.gpuMediaContentionSuspected, false);

  // 28-metric honest diagnostics keep unmeasured metrics strictly null
  const snap = buildStage5RealDiagnosticsSnapshot({
    engineUsed: 'black-engine-native-experimental',
    captureApiUsed: 'dxgi',
    selectedGpuName: 'AMD Radeon RX 7600',
    effectiveGpuName: 'AMD Radeon RX 7600',
    effectiveEncoderName: 'AMDh264Encoder',
    requestedBitrateMbps: 12,
    captureFps: 117.213,
    encodedFps: 59.92,
    sentFps: 59.92,
    packetLossRatePrecise: 0.000015,
    shutdownTailDeltaPackets: 0,
    rolling5sMinWindowClassification: 'static-scene-low-activity',
    iceState: 'connected',
    iceRouteType: 'direct-srflx',
  });
  assert.equal(snap.presentedFps, null);
  assert.equal(snap.decodedFps, null);
  assert.equal(snap.packetLossRatePrecise, 0.000015);
  assert.equal(snap.iceRouteType, 'direct-srflx');
  assert.equal(snap.rolling5sMinWindowClassification, 'static-scene-low-activity');

  // Web & Mobile inbound WebRTC stats extraction + presented frame time percentiles
  const inbound = extractWebRtcInboundVideoMetrics([
    {
      type: 'inbound-rtp',
      kind: 'video',
      frameWidth: 1920,
      frameHeight: 1080,
      framesPerSecond: 59.8,
      framesReceived: 3600,
      framesDecoded: 3598,
      framesDropped: 2,
      freezeCount: 0,
      jitter: 0.004,
      jitterBufferDelay: 18,
      jitterBufferEmittedCount: 1000,
      packetsReceived: 10000,
      packetsLost: 2,
      nackCount: 1,
      pliCount: 1,
      firCount: 0,
      decoderImplementation: 'ExternalDecoder',
    },
    {
      type: 'candidate-pair',
      selected: true,
      state: 'succeeded',
      localCandidateId: 'lc1',
      remoteCandidateId: 'rc1',
      currentRoundTripTime: 0.028,
    },
    { type: 'local-candidate', id: 'lc1', candidateType: 'relay' },
  ]);
  assert.equal(inbound.decodedWidth, 1920);
  assert.equal(inbound.decodedFps, 59.8);
  assert.equal(inbound.jitterMs, 4);
  assert.equal(inbound.jitterBufferDelayMs, 18);
  assert.equal(inbound.rttMs, 28);
  assert.equal(inbound.iceRouteType, 'relay-turn');
  assert.equal(inbound.packetLossRatePrecise, Number((2 / 10002).toFixed(6)));

  const tracker = new PresentedFrameTimingTracker(120);
  for (let i = 0; i < 61; i += 1) {
    tracker.recordPresentation(1000 + i * 16.6667, i + 1);
  }
  const presented = tracker.getSnapshot();
  assert.ok(presented.presentedFps !== null && presented.presentedFps >= 59 && presented.presentedFps <= 61);
  assert.ok(presented.frameTimeP50Ms !== null && presented.frameTimeP50Ms > 16 && presented.frameTimeP50Ms < 17.5);

  // Mini Tela F9 optimization checks (WatchView rVFC watchdog + main.cjs IPC burst guard)
  const watchSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'views', 'WatchView.tsx'), 'utf8');
  assert.ok(watchSrc.includes('rvfcIsHealthy'), 'WatchView must yield Web Worker ticker while rVFC is healthy');
  assert.ok(watchSrc.includes('desynchronized: true'));

  const mainCjs = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'main.cjs'), 'utf8');
  assert.ok(mainCjs.includes('lastMiniBlackBinaryForwardAt'), 'main.cjs must guard Mini Tela binary IPC bursts');
  assert.equal(mainCjs.includes('nativeWebRtcBridge'), false, 'main.cjs must NOT auto-load experimental native bridge');

  // Strict preservation: version 1.0.6, appId intact, zero unauthorized external deps added, Web bundle isolated
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const builderYml = fs.readFileSync(path.join(REPO_ROOT, 'electron-builder.yml'), 'utf8');
  assert.equal(pkg.version, '1.0.7');
  assert.ok(/appId:\s*com\.blackstream\.desktop/.test(builderYml));
  assert.equal(Boolean(pkg.dependencies?.['node-datachannel']), false);
  assert.equal(Boolean(pkg.devDependencies?.['node-datachannel']), false);

  const archSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'lib', 'nativeWebRtcArchitecture.ts'), 'utf8');
  assert.equal(archSrc.includes('node:'), false);
  assert.equal(/(?:from\s+['"]electron['"]|require\(\s*['"]electron['"]\s*\))/.test(archSrc), false);
});

test('Etapa 5 Consolidada: Windows 11 scheduling RAII, high-res waitable timer, event-driven Async MFT worker, pacing-skip separation, and per-stage telemetry', () => {
  // 1. Windows 11 background timer coalescing & EcoQoS opt-out (RAII, process-scoped, never REALTIME)
  assert.ok(CPP_SOURCE.includes('class ScopedWindowsRealtimeSession'));
  assert.ok(CPP_SOURCE.includes('BENCH_POWER_THROTTLING_EXECUTION_SPEED'));
  assert.ok(CPP_SOURCE.includes('BENCH_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION'));
  assert.ok(CPP_SOURCE.includes('SetProcessInformation'));
  assert.ok(CPP_SOURCE.includes('ABOVE_NORMAL_PRIORITY_CLASS'));
  assert.equal(CPP_SOURCE.includes('SetPriorityClass(GetCurrentProcess(), REALTIME_PRIORITY_CLASS)'), false);
  assert.ok(CPP_SOURCE.includes('timeBeginPeriod'));
  assert.ok(CPP_SOURCE.includes('timeEndPeriod'));
  assert.ok(CPP_SOURCE.includes('NtQueryTimerResolution'));
  assert.ok(CPP_SOURCE.includes('SampleForegroundState'));

  // 2. High-resolution waitable timer + MMCSS RAII (Capture / Pro Audio)
  assert.ok(CPP_SOURCE.includes('class HighResWaitableTimer'));
  assert.ok(CPP_SOURCE.includes('CREATE_WAITABLE_TIMER_HIGH_RESOLUTION'));
  assert.ok(CPP_SOURCE.includes('class ScopedMmcssThread'));
  assert.ok(CPP_SOURCE.includes('AvSetMmThreadCharacteristicsW'));
  assert.ok(CPP_SOURCE.includes('AvRevertMmThreadCharacteristics'));

  // 3. Event-driven Async MFT (BeginGetEvent + EndGetEvent + decoupled encoder worker + NV12 pool cv)
  assert.ok(CPP_SOURCE.includes('class MfAsyncEventCallback'));
  assert.ok(CPP_SOURCE.includes('BeginGetEvent'));
  assert.ok(CPP_SOURCE.includes('EndGetEvent'));
  assert.ok(CPP_SOURCE.includes('void EncoderWorkerLoop()'));
  assert.ok(CPP_SOURCE.includes('WaitAcquireForConvert'));
  assert.ok(CPP_SOURCE.includes('kMaxInputQueueDepth'));
  // Preserve Etapa 2/3 compatibility invariants
  assert.ok(CPP_SOURCE.includes('MF_EVENT_FLAG_NO_WAIT'));
  assert.ok(CPP_SOURCE.includes('pendingNeedInputCount'));
  assert.ok(CPP_SOURCE.includes('Sleep(2)'));

  // 4. WGC accumulated frames NEVER miscounted as pacingSkippedFrames (critical for --pacing uncapped)
  assert.ok(CPP_SOURCE.includes('out.accumulatedFrameDrops++'));
  assert.equal(CPP_SOURCE.includes('out.pacingSkippedFrames++'), false, 'WGC drain must NEVER increment pacingSkippedFrames');
  assert.ok(CPP_SOURCE.includes('out.pacingSkippedFrames = cadence.pacingSkippedFrames;'));

  // 5. Separate per-stage latency & scheduling telemetry in C++ and Node CSV/JSON report
  for (const field of [
    '\\"schedulingDiagnostics\\"',
    '\\"eventDrivenMode\\"',
    '\\"mfAsyncCallbacksReceived\\"',
    '\\"submitDurationMs\\"',
    '\\"encodeProcessingMs\\"',
    '\\"outputAvailabilityLagMs\\"',
    '\\"outputReadMs\\"',
    '\\"queueDepth\\"',
    '\\"skippedFramesByReason\\"',
    '\\"accumulatedFrameDrops\\"',
  ]) {
    assert.ok(CPP_SOURCE.includes(field), `bench_main.cpp missing telemetry field ${field}`);
  }

  const fakeNative = {
    ok: true,
    elapsedSec: 30,
    schedulingDiagnostics: {
      ecoQosDisabled: true,
      ignoreTimerResolutionDisabled: true,
      timerPeriod1msActive: true,
      highResWaitableTimerAvailable: true,
      timerResolutionBeforeMs: 15.625,
      timerResolutionActiveMs: 0.5,
      mainThreadMmcssRegistered: true,
      mainThreadMmcssTask: 'Capture',
      workerThreadMmcssRegistered: true,
      workerThreadMmcssTask: 'Capture',
      foregroundOcclusionDetected: true,
      foregroundOcclusionPercent: 95.0,
      lastForegroundProcessName: 'msedge.exe',
    },
    capture: {
      width: 1920,
      height: 1080,
      apiDeliveredFrames: 1800,
      apiDeliveredFps: 60,
      newContentFps: 60,
      droppedFrames: 0,
      accumulatedFrameDrops: 12,
      pacingSkippedFrames: 0,
    },
    encode: {
      encoderName: 'AMDh264Encoder',
      hardware: true,
      eventDrivenMode: 'async-mft-begin-get-event',
      encodedWidth: 1920,
      encodedHeight: 1080,
      inputFps: 60.0,
      sustainedThroughputFps: 59.98,
      frameLatencyMs: { p50: 4.2, p95: 6.1, p99: 7.8 },
      queueWaitMs: { p50: 0.2 },
      submitDurationMs: { p50: 0.3 },
      encodeProcessingMs: { p50: 3.1 },
      outputAvailabilityLagMs: { p50: 0.1 },
      outputReadMs: { p50: 0.5 },
      queueDepth: { inputQueueMax: 1, inputQueueMean: 0.2 },
      droppedFrames: 0,
      backpressureDrops: 0,
      actualBitrateMbpsAvg: 12.01,
      integrity: { passed: true, corruptSamples: 0 },
    },
  };
  const sanitized = benchApi.buildSanitizedReport(
    fakeNative,
    benchApi.parseBenchCliArgs(['--mode', 'combined', '--api', 'wgc-window', '--window', 'msedge', '--pacing', 'uncapped']),
  );
  assert.equal(sanitized.stage, 'etapa-4-native-webrtc');
  assert.equal(sanitized.schedulingDiagnostics.timerResolutionActiveMs, 0.5);
  const csv = benchApi.reportsToCsv([sanitized]);
  assert.ok(csv.includes('captureAccumulatedFrameDrops'));
  assert.ok(csv.includes('encodeProcessingP50Ms'));
  assert.ok(csv.includes('schedIgnoreTimerResDisabled'));
  assert.ok(csv.includes('async-mft-begin-get-event'));

  // 6. Formal AMD AMF vs Media Foundation technical evaluation (zero unauthorized AMF SDK install)
  assert.equal(ETAPA5_AMD_AMF_VS_MEDIA_FOUNDATION_EVALUATION.defaultProductionBackend, 'media-foundation-hw-mft-event-driven');
  assert.equal(ETAPA5_AMD_AMF_VS_MEDIA_FOUNDATION_EVALUATION.amfSdkInstalled, false);
  assert.equal(ETAPA5_AMD_AMF_VS_MEDIA_FOUNDATION_EVALUATION.requiresUserApprovalBeforeAmfBackend, true);
  assert.equal(ETAPA5_AMD_AMF_VS_MEDIA_FOUNDATION_EVALUATION.comparison.length, 2);
});

test('Etapa 5 Consolidada: automated batch validation script plan, critical failure abort, baseline regression/improvement comparison, CSV and readable summary', () => {
  const opts = parseBatchCliArgs(['--duration', '30', '--include-long', '--long-duration', '300']);
  assert.equal(opts.durationSec, 30);
  assert.equal(opts.includeLong, true);
  assert.equal(opts.longDurationSec, 300);

  const plan = buildScenarioPlan(opts);
  assert.equal(plan.shortAutomated.length, 3);
  assert.equal(plan.shortInteractive.length, 4);
  assert.equal(plan.longScenarios.length, 2);
  assert.ok(plan.shortInteractive.some((s) => s.id === 'encode-edge-fullscreen-paused-30s'));
  assert.equal(ETAPA5_PHYSICAL_BASELINE_RX7600['encode-edge-fullscreen-paused-30s'].encodedFps, 34.228);

  // Critical failure must be flagged on 0 frames, corrupt H.264, or silent downscale
  const scenario = plan.shortInteractive.find((s) => s.id === 'encode-edge-fullscreen-paused-30s')!;
  const badEval = evaluateScenarioStatus(scenario, {
    ok: true,
    stages: {
      encode: {
        outputFrames: 0,
        hardware: false,
        encodedWidth: 1280,
        encodedHeight: 720,
        integrity: { passed: false, corruptSamples: 3 },
      },
    },
  });
  assert.equal(badEval.criticalFailure, true);
  assert.ok(badEval.criticalReasons.length >= 4);

  // Baseline comparison detects both improvements (+25.7 FPS on Edge fullscreen!) and regressions
  const edgeFixedRun = {
    scenarioId: 'encode-edge-fullscreen-paused-30s',
    group: 'short-interactive',
    title: scenario.title,
    skipped: false,
    evaluation: { passed: true, criticalFailure: false, criticalReasons: [], warnings: [] },
    report: {
      ok: true,
      schedulingDiagnostics: {
        timerResolutionBeforeMs: 15.625,
        timerResolutionActiveMs: 0.5,
        ecoQosDisabled: true,
        ignoreTimerResolutionDisabled: true,
        highResWaitableTimerAvailable: true,
        mainThreadMmcssTask: 'Capture',
        workerThreadMmcssTask: 'Capture',
        foregroundOcclusionDetected: true,
        foregroundOcclusionPercent: 96,
        lastForegroundProcessName: 'msedge.exe',
      },
      stages: {
        encode: {
          sustainedThroughputFps: 59.98,
          inputFps: 60.0,
          actualBitrateMbpsAvg: 12.02,
          eventDrivenMode: 'async-mft-begin-get-event',
          frameLatencyMs: { p50: 4.5 },
          queueWaitMs: { p50: 0.2 },
          submitDurationMs: { p50: 0.3 },
          encodeProcessingMs: { p50: 3.4 },
          outputAvailabilityLagMs: { p50: 0.1 },
          outputReadMs: { p50: 0.5 },
          backpressureDrops: 0,
          integrity: { passed: true, corruptSamples: 0 },
        },
      },
    },
  };

  const regressedRun = {
    scenarioId: 'encode-isolated-30s',
    group: 'short-automated',
    title: 'Encoder isolado',
    skipped: false,
    evaluation: { passed: false, criticalFailure: false, criticalReasons: [], warnings: ['FPS baixo'] },
    report: {
      ok: true,
      stages: {
        encode: {
          sustainedThroughputFps: 52.0,
          inputFps: 52.0,
          actualBitrateMbpsAvg: 11.9,
          frameLatencyMs: { p50: 21.0 },
          integrity: { passed: true, corruptSamples: 0 },
        },
      },
    },
  };

  const comp = compareWithBaseline([edgeFixedRun, regressedRun], null);
  assert.equal(comp.improvementsCount, 1);
  assert.equal(comp.regressionsCount, 1);
  const edgeComp = comp.comparisons.find((c) => c.scenarioId === 'encode-edge-fullscreen-paused-30s');
  const isoComp = comp.comparisons.find((c) => c.scenarioId === 'encode-isolated-30s');
  assert.equal(edgeComp?.status, 'IMPROVEMENT');
  assert.ok((edgeComp?.fpsDelta || 0) > 25);
  assert.equal(isoComp?.status, 'REGRESSION');
  assert.ok((isoComp?.regressionReasons.length || 0) >= 2);

  const batchSummaryObj = {
    batchId: 'etapa5-batch-test',
    generatedAt: '2026-12-13T10:00:00.000Z',
    platform: 'win32',
    overallStatus: 'PASSED_WITH_WARNINGS',
    abortedDueToCriticalFailure: false,
    abortReason: null,
    buildStep: { status: 'passed' },
    testsStep: { status: 'passed' },
    scenarios: [edgeFixedRun, regressedRun],
    baselineComparison: comp,
  };
  const batchCsv = buildConsolidatedCsv(batchSummaryObj);
  assert.ok(batchCsv.includes('encodeProcessingP50Ms'));
  assert.ok(batchCsv.includes('IMPROVEMENT'));
  assert.ok(batchCsv.includes('REGRESSION'));

  const readable = buildReadableSummary(batchSummaryObj);
  assert.ok(readable.includes('RELATÓRIO CONSOLIDADO DE VALIDAÇÃO EM LOTE'));
  assert.ok(readable.includes('encode-edge-fullscreen-paused-30s'));
  assert.ok(readable.includes('REGRESSÃO'));
});

test('Etapa 5 libdatachannel real: bench_main.cpp C2039 fix, DXGI early ReleaseFrame, MFT eventGenMtx teardown safety, and foreground window identification', () => {
  // Preserve local C2039 fix permanently
  assert.equal(CPP_SOURCE.includes('inputDepthSummary.valid'), false, 'Old C2039 .valid bug must never return');
  assert.ok(CPP_SOURCE.includes('inputDepthSummary.count > 0 ? inputDepthSummary.meanVal : 0.0'));

  // DXGI lock must be released BEFORE SubmitFrameToConvertAndEncode
  const dxgiIdx = CPP_SOURCE.indexOf('IDXGIOutputDuplication');
  const copyIdx = CPP_SOURCE.lastIndexOf('context->CopyResource(targetTex, srcTex.Get());');
  const releaseIdx = CPP_SOURCE.indexOf('dup->ReleaseFrame();', copyIdx);
  const submitIdx = CPP_SOURCE.indexOf('SubmitFrameToConvertAndEncode(', copyIdx);
  assert.ok(dxgiIdx > 0 && copyIdx > dxgiIdx && releaseIdx > copyIdx && submitIdx > releaseIdx, 'DXGI ReleaseFrame must happen BEFORE SubmitFrameToConvertAndEncode');
  assert.ok(CPP_SOURCE.includes('dxgiLockHoldMs'));
  assert.ok(CPP_SOURCE.includes('contentActivityClassification'));

  // Race-free MFT async event teardown mutex
  assert.ok(CPP_SOURCE.includes('std::mutex eventGenMtx;'));

  // Windows 11 foreground detection improvements (GA_ROOTOWNER + terminal allowlist + fullscreen check)
  assert.ok(CPP_SOURCE.includes('GA_ROOTOWNER'));
  assert.ok(CPP_SOURCE.toLowerCase().includes('windowsterminal.exe'));
  assert.ok(CPP_SOURCE.includes('dominantForegroundProcess'));
  assert.ok(CPP_SOURCE.includes('foregroundFullscreenDetected'));
});

test('Etapa 5 libdatachannel real: CMakeLists, C++17 WebRTC helper, dependency manifest, build scripts, Electron adapter, browser harness, Mini Tela F9 presented FPS, and zero DEP0190', async () => {
  const cmakeSrc = fs.readFileSync(path.join(REPO_ROOT, 'native', 'black-engine-webrtc', 'CMakeLists.txt'), 'utf8');
  const helperCpp = fs.readFileSync(path.join(REPO_ROOT, 'native', 'black-engine-webrtc', 'src', 'webrtc_helper_main.cpp'), 'utf8');
  const helperIndex = require(path.join(REPO_ROOT, 'native', 'black-engine-webrtc', 'index.cjs'));
  const libdcBackend = require(path.join(REPO_ROOT, 'electron', 'libdatachannelBackend.cjs'));
  const prepMod = await import('../scripts/prepareLibDataChannel.mjs');
  const buildMod = await import('../scripts/buildBlackEngineWebRtc.mjs');
  const browserMod = await import('../scripts/runNativeWebRtcBrowserLoopback.mjs');
  const batchMod = await import('../scripts/runEtapa5BatchValidation.mjs');
  const archMod = await import('../src/lib/nativeWebRtcArchitecture.ts');

  // 1. CMake uses strictly free libdatachannel v0.24.7 + MbedTLS v3.6.2 (zero manual OpenSSL)
  assert.ok(cmakeSrc.includes('v0.24.7'));
  assert.ok(cmakeSrc.includes('v3.6.2'));
  assert.ok(cmakeSrc.includes('USE_MBEDTLS ON'));
  assert.ok(cmakeSrc.includes('ENABLE_MEDIA ON'));

  // 2. Real libdatachannel C++17 API calls, H.264 packetizer/depacketizer, real RTP counters & honest congestion telemetry in webrtc_helper_main.cpp
  for (const sym of [
    '#include <rtc/rtc.hpp>',
    'rtc::PeerConnection',
    'rtc::Description::Video',
    'rtc::H264RtpPacketizer',
    'rtc::H264RtpDepacketizer',
    'rtc::NalUnit::Separator::LongStartSequence',
    'rtc::RtcpSrReporter',
    'rtc::RtcpNackResponder',
    'rtc::PliHandler',
    'rtc::RtcpReceivingSession',
    'RtpPacketCounterHandler',
    'rtc::CertificateType::Ecdsa',
    'RtcDiagnosticLogger',
    'SummarizeSdpForDiagnostics',
    'onFrame',
    'getSelectedCandidatePair',
    'self-test-loopback',
    'BuildSelfContainedKeyFrame',
    'RedactIceUrl',
    'rtpPacketsSent',
    'rtpPacketsReceived',
    'zeroPacketFrames',
    '\\"twccSupported\\":false',
    '\\"gccSupported\\":false',
    'experimental-video-only',
  ]) {
    assert.ok(helperCpp.includes(sym), `webrtc_helper_main.cpp missing required symbol: ${sym}`);
  }

  // 3. Cross-platform probe, ICE formatter & credential redaction
  const linuxProbe = helperIndex.probeNativeWebRtcHelper({ platform: 'linux', arch: 'x64' });
  assert.equal(linuxProbe.supported, false);
  assert.equal(linuxProbe.available, false);
  assert.equal(helperIndex.redactIceUrl('turn:alice:supersecret@turn.blackstream.local:3478'), 'turn:[REDACTED]@turn.blackstream.local:3478');
  assert.equal(
    helperIndex.redactSensitiveText('auth turn:user:pass123@example.com:3478 token=abc999').includes('pass123'),
    false,
  );
  const formattedIce = helperIndex.formatIceServersForHelper([
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'turn:relay.example.com:3478', username: 'u1', credential: 'p1' },
  ]);
  assert.deepEqual(formattedIce, [
    'stun:stun.l.google.com:19302',
    'turn:u1:p1@relay.example.com:3478',
  ]);

  // 4. Dependency manifest & CMake argument builders
  assert.equal(prepMod.LIBDATACHANNEL_DEPENDENCY_MANIFEST.paidServicesUsed, false);
  assert.equal(prepMod.LIBDATACHANNEL_DEPENDENCY_MANIFEST.electronAbiCoupling, false);
  assert.ok(prepMod.LIBDATACHANNEL_DEPENDENCY_MANIFEST.dependencies.some((d: { name: string }) => d.name === 'libdatachannel'));
  assert.ok(prepMod.LIBDATACHANNEL_DEPENDENCY_MANIFEST.dependencies.some((d: { name: string }) => d.name === 'mbedtls'));

  const cfgArgsOpenSsl = buildMod.buildWebRtcCmakeConfigureArgs({
    vsInstallPath: 'C:\\Program Files\\Microsoft Visual Studio\\2022\\BuildTools',
    tlsBackend: 'openssl',
  });
  assert.ok(cfgArgsOpenSsl.includes('Visual Studio 17 2022'));
  assert.ok(cfgArgsOpenSsl.includes('-DBLACK_ENGINE_TLS_BACKEND=openssl'));
  assert.ok(cfgArgsOpenSsl.includes('-DUSE_MBEDTLS=OFF'));

  const cfgArgsMbedTls = buildMod.buildWebRtcCmakeConfigureArgs({
    vsInstallPath: 'C:\\Program Files\\Microsoft Visual Studio\\2022\\BuildTools',
    tlsBackend: 'mbedtls',
  });
  assert.ok(cfgArgsMbedTls.includes('Visual Studio 17 2022'));
  assert.ok(cfgArgsMbedTls.includes('-DBLACK_ENGINE_TLS_BACKEND=mbedtls'));
  assert.ok(cfgArgsMbedTls.includes('-DUSE_MBEDTLS=ON'));
  const bldArgs = buildMod.buildWebRtcCmakeBuildArgs({ jobs: 8 });
  assert.ok(bldArgs.includes('--config') && bldArgs.includes('Release') && bldArgs.includes('8'));

  // 5. Electron adapter outbound P2PSignalEnvelope translation & zero shell: true
  const offerEnv = libdcBackend.buildOutboundSignalEnvelope(
    { roomName: 'room-1', channelId: 'ch-1', broadcasterPeerId: 'host-1' },
    { event: 'local_sdp', peerId: 'viewer-1', type: 'offer', sdp: 'v=0\r\n' },
  );
  assert.equal(offerEnv.kind, 'offer');
  assert.equal(offerEnv.fromRole, 'host');
  assert.equal(offerEnv.fromPublishing, true);
  assert.equal(offerEnv.toPeerId, 'viewer-1');
  assert.equal(offerEnv.sdp.sdp, 'v=0\r\n');

  const candEnv = libdcBackend.buildOutboundSignalEnvelope(
    { roomName: 'room-1', channelId: 'ch-1', broadcasterPeerId: 'host-1' },
    { event: 'local_candidate', peerId: 'viewer-1', candidate: 'candidate:1 1 UDP 1 127.0.0.1 5000 typ host', mid: '0' },
  );
  assert.equal(candEnv.kind, 'ice-candidate');
  assert.equal(candEnv.candidate.sdpMid, '0');

  const backendSrc = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'libdatachannelBackend.cjs'), 'utf8');
  assert.equal(/\bshell\s*:\s*true\b/.test(backendSrc), false, 'libdatachannelBackend.cjs must NEVER execute with shell: true');

  // 6. Browser loopback harness URL builder, safe DOM, and metrics evaluator
  const lbUrl = browserMod.buildBrowserLoopbackUrl({ host: '0.0.0.0', port: 41234, token: 'tok123', durationSec: 20 });
  assert.equal(lbUrl, 'http://127.0.0.1:41234/?token=tok123&duration=20');
  const html = browserMod.buildBrowserViewerHtml({ token: 'tok123', durationSec: 20 });
  assert.ok(html.includes('requestVideoFrameCallback'));
  assert.equal(html.includes('innerHTML'), false, 'Viewer HTML must use textContent, never innerHTML');
  const passEval = browserMod.evaluateBrowserLoopbackMetrics({
    connectionState: 'connected',
    iceConnectionState: 'connected',
    receivedWidth: 1920,
    receivedHeight: 1080,
    receivedFps: 59.9,
    decodedFps: 59.8,
    presentedFps: 59.5,
    freezeCount: 0,
  }, 60);
  assert.equal(passEval.ok, true);
  assert.equal(passEval.verdict, 'PASSED');
  const failEval = browserMod.evaluateBrowserLoopbackMetrics({
    connectionState: 'failed',
    iceConnectionState: 'failed',
    receivedWidth: 0,
    receivedHeight: 0,
    decodedFps: 0,
    presentedFps: 0,
    freezeCount: 5,
  }, 60);
  assert.equal(failEval.ok, false);

  // 7. Mini Tela F9 presented FPS telemetry in WatchView.tsx
  const watchSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'views', 'WatchView.tsx'), 'utf8');
  assert.ok(watchSrc.includes('new PresentedFrameTimingTracker(180)'));
  assert.ok(watchSrc.includes('presentedTimingTracker.recordPresentation(now, metadata?.presentedFrames)'));
  assert.ok(watchSrc.includes('miniBlackPresentedTiming?.presentedFps'));

  // 8. Batch validation: 11 stages, ZERO shell: true (zero DEP0190), foreground check, honest PENDING_EXTERNAL_DEVICE
  assert.equal(batchMod.ETAPA5_CONSOLIDATED_STAGES.length, 11);
  const batchSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'runEtapa5BatchValidation.mjs'), 'utf8');
  assert.equal(/\bshell\s*:\s*true\b/.test(batchSrc), false, 'runEtapa5BatchValidation.mjs must NEVER execute with shell: true (zero DEP0190)');
  assert.ok(batchSrc.includes('PENDING_EXTERNAL_DEVICE'));
  assert.ok(batchSrc.includes('EXPERIMENTAL_VIDEO_ONLY'));
  const safeCmds = batchMod.buildSafeProjectVerificationCommands(REPO_ROOT);
  assert.ok(safeCmds.tests.args.includes('--test'));
  assert.ok(safeCmds.tests.args.some((a: string) => a.endsWith('etapa5NativeWebRtcHardening.test.ts')));

  // Foreground mismatch produces honest warning instead of false approval
  const edgeScenario = batchMod.buildScenarioPlan({ durationSec: 30 }).shortInteractive.find(
    (s: { id: string }) => s.id === 'encode-edge-fullscreen-paused-30s',
  )!;
  const fgWarnEval = batchMod.evaluateScenarioStatus(edgeScenario, {
    ok: true,
    schedulingDiagnostics: { dominantForegroundProcess: 'WindowsTerminal.exe', foregroundFullscreenDetected: false },
    stages: {
      encode: {
        outputFrames: 1800,
        hardware: true,
        encodedWidth: 1920,
        encodedHeight: 1080,
        sustainedThroughputFps: 59.99,
        integrity: { passed: true, corruptSamples: 0 },
      },
    },
  });
  assert.equal(fgWarnEval.criticalFailure, false);
  assert.ok(fgWarnEval.warnings.some((w: string) => w.includes('NÃO dominou o primeiro plano')));

  // 9. Honest Etapa 5 architecture status export
  assert.equal(archMod.ETAPA5_LIBDATACHANNEL_INTEGRATION_STATUS.libdatachannelVersion, '0.24.7');
  assert.equal(archMod.ETAPA5_LIBDATACHANNEL_INTEGRATION_STATUS.twccSupported, false);
  assert.equal(archMod.ETAPA5_LIBDATACHANNEL_INTEGRATION_STATUS.gccSupported, false);
  assert.equal(archMod.ETAPA5_LIBDATACHANNEL_INTEGRATION_STATUS.audioMode, 'experimental-video-only');
  assert.equal(archMod.ETAPA5_LIBDATACHANNEL_INTEGRATION_STATUS.installedInPackageJson, false);
});

test('Etapa 5 Correção Consolidada WebRTC Real: D3D11 DEFAULT synthetic texture, real WGC COM ABI, 60 FPS pipeline parity, bidirectional ICE queueing, MbedTLS build fix, Desktop lazy opt-in, and Web compat', async () => {
  const os = await import('node:os');
  const { EventEmitter } = await import('node:events');
  const helperCpp = fs.readFileSync(path.join(REPO_ROOT, 'native', 'black-engine-webrtc', 'src', 'webrtc_helper_main.cpp'), 'utf8');
  const cmakeSrc = fs.readFileSync(path.join(REPO_ROOT, 'native', 'black-engine-webrtc', 'CMakeLists.txt'), 'utf8');
  const p2pSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'lib', 'p2pStreamEngine.ts'), 'utf8');
  const panelSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'components', 'DesktopPerformancePanel.tsx'), 'utf8');
  const libdcBackend = require(path.join(REPO_ROOT, 'electron', 'libdatachannelBackend.cjs'));
  const desktopCtrlMod = require(path.join(REPO_ROOT, 'electron', 'nativeEngineDesktopController.cjs'));
  const prepMod = await import('../scripts/prepareLibDataChannel.mjs');
  const buildMod = await import('../scripts/buildBlackEngineWebRtc.mjs');
  const browserMod = await import('../scripts/runNativeWebRtcBrowserLoopback.mjs');
  const batchMod = await import('../scripts/runEtapa5BatchValidation.mjs');
  const webCompat = await import('../src/lib/nativeEngineWebCompat.ts');

  // 1. Synthetic D3D11 texture MUST use DEFAULT + SHADER_RESOURCE|RENDER_TARGET + CPUAccessFlags=0 + UpdateSubresource (NEVER DYNAMIC/WRITE_DISCARD)
  assert.ok(helperCpp.includes('D3D11_USAGE_DEFAULT'));
  assert.ok(helperCpp.includes('D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET'));
  assert.ok(helperCpp.includes('UpdateSubresource(bgraTex_.Get()'));
  assert.ok(helperCpp.includes('syntheticBgraBuffer_'));
  assert.equal(helperCpp.includes('D3D11_USAGE_DYNAMIC'), false, 'webrtc_helper_main.cpp must NOT create DYNAMIC textures for VideoProcessorInputView');
  assert.equal(helperCpp.includes('D3D11_MAP_WRITE_DISCARD'), false, 'webrtc_helper_main.cpp must NOT use Map(WRITE_DISCARD) on DEFAULT textures');

  // 2. Real WGC Window Capture COM ABI in webrtc_helper_main.cpp (ZERO synthetic fallback for wgc-window)
  for (const sym of [
    'IGraphicsCaptureItemInterop',
    'CreateForWindow',
    'CreateDirect3D11DeviceFromDXGIDevice',
    'CreateFreeThreaded',
    'ABI::Windows::Graphics::Capture::IGraphicsCaptureItem*, TArgs',
    'ABI::Windows::Graphics::Capture::IDirect3D11CaptureFramePool*, TArgs',
    'IDirect3DDxgiInterfaceAccessLocal',
    'CaptureWgcWindowFrame',
  ]) {
    assert.ok(helperCpp.includes(sym), `webrtc_helper_main.cpp missing real WGC symbol: ${sym}`);
  }

  // 3. 60 FPS parity & Async MFT 6-slot NV12 pool + MFCreateTrackedSample + EncoderWorkerLoop + early DXGI ReleaseFrame
  for (const sym of [
    'class ScopedWindowsRealtimeSession',
    'class ScopedMmcssThread',
    'class HighResWaitableTimer',
    'struct Nv12SurfacePool',
    'MFCreateTrackedSample',
    'EncoderWorkerLoop',
    'VideoProcessorBlt',
    'dxgiDup_->ReleaseFrame()',
  ]) {
    assert.ok(helperCpp.includes(sym), `webrtc_helper_main.cpp missing 60 FPS pipeline symbol: ${sym}`);
  }
  assert.equal(helperCpp.includes('MFCreateVideoSampleFromSurface'), false, 'Must use MFCreateTrackedSample (mfplat.lib) instead of MFCreateVideoSampleFromSurface (evr.lib)');

  // 4. Bidirectional WebRTC signaling, DTLS/MbedTLS diagnostics & depacketizer fix in C++ helper
  for (const sym of [
    'cfg.disableAutoNegotiation = true',
    'std::make_shared<rtc::H264RtpDepacketizer>',
    'rtc::NalUnit::Separator::LongStartSequence',
    'rtc::RtcpReceivingSession',
    'pendingRemoteCandidates',
    'NormalizeIceCandidateString',
    'IsMdnsLocalCandidate',
    'onGatheringStateChange',
    'signaling_diag',
    'sdp_diag',
    'rtc_log',
  ]) {
    assert.ok(helperCpp.includes(sym), `webrtc_helper_main.cpp missing signaling/transport fix: ${sym}`);
  }

  // 5. Mock-process end-to-end signaling test for LibDataChannelHelperBackend (early ICE queueing + "a=" stripping + mDNS + redaction)
  assert.equal(libdcBackend.normalizeIceCandidateString('a=candidate:1 1 UDP 1 127.0.0.1 5000 typ host'), 'candidate:1 1 UDP 1 127.0.0.1 5000 typ host');
  assert.equal(libdcBackend.isMdnsLocalCandidate('candidate:1 1 UDP 1 12345678-abcd-ef01.local 5000 typ host'), true);
  assert.equal(libdcBackend.isMdnsLocalCandidate('candidate:1 1 UDP 1 192.168.1.10 5000 typ host'), false);

  const writtenCmds: Array<Record<string, unknown>> = [];
  const outboundEnvelopes: Array<Record<string, unknown>> = [];
  const fakeChild = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    stdin: {
      writable: true,
      destroyed: false,
      write: (line: string) => {
        for (const l of String(line).split(/\r?\n/).filter(Boolean)) {
          writtenCmds.push(JSON.parse(l));
        }
        return true;
      },
      end: () => {
        fakeChild.stdin.destroyed = true;
        fakeChild.emit('exit', 0, null);
      },
    },
    kill: () => {
      fakeChild.emit('exit', 0, 'SIGTERM');
    },
  });

  const backend = new libdcBackend.LibDataChannelHelperBackend({
    binaryPath: 'C:\\fake\\black_engine_webrtc.exe',
    spawnImpl: () => fakeChild,
    onOutboundSignal: (env: Record<string, unknown>) => outboundEnvelopes.push(env),
  });
  backend.getProbe = () => ({
    supported: true,
    available: true,
    binaryPath: 'C:\\fake\\black_engine_webrtc.exe',
    reason: 'mock-ready',
  });

  const startPromise = backend.start({
    roomName: 'room-test',
    channelId: 'ch-test',
    broadcasterPeerId: 'host-test',
    captureApi: 'dxgi',
    width: 1920,
    height: 1080,
    fps: 60,
    bitrateMbps: 12,
  });
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'ready', version: '0.24.7' }) + '\n'));
  fakeChild.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'started', ok: true }) + '\n'));
  await startPromise;

  // Send ICE candidate BEFORE answer -> MUST be queued, NOT forwarded yet!
  await backend.handleSignal({
    kind: 'ice-candidate',
    fromPeerId: 'viewer-q',
    candidate: { candidate: 'a=candidate:9 1 UDP 2122260223 abcdef.local 54321 typ host', sdpMid: '0' },
  });
  assert.equal(writtenCmds.filter((c) => c.cmd === 'remote_candidate').length, 0, 'Early ICE candidate must be queued until remote SDP arrives');

  // Now send answer -> MUST write remote_sdp first, then flush queued remote_candidate with "a=" stripped!
  await backend.handleSignal({
    kind: 'answer',
    fromPeerId: 'viewer-q',
    sdp: { type: 'answer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' },
  });
  const sdpIdx = writtenCmds.findIndex((c) => c.cmd === 'remote_sdp' && c.peerId === 'viewer-q');
  const candIdx = writtenCmds.findIndex((c) => c.cmd === 'remote_candidate' && c.peerId === 'viewer-q');
  assert.ok(sdpIdx >= 0 && candIdx > sdpIdx, 'Queued remote ICE candidate must flush strictly AFTER remote_sdp');
  assert.equal(writtenCmds[candIdx].candidate, 'candidate:9 1 UDP 2122260223 abcdef.local 54321 typ host');

  // Outbound helper local_candidate with leading "a=" MUST be stripped before reaching browser viewer
  fakeChild.stdout.emit(
    'data',
    Buffer.from(
      JSON.stringify({
        event: 'local_candidate',
        peerId: 'viewer-q',
        candidate: 'a=candidate:2 1 UDP 1 127.0.0.1 60000 typ host',
        mid: '0',
      }) + '\n',
    ),
  );
  assert.equal(outboundEnvelopes.length, 1);
  assert.equal(
    (outboundEnvelopes[0].candidate as { candidate: string }).candidate,
    'candidate:2 1 UDP 1 127.0.0.1 60000 typ host',
  );

  // Helper errors, rtc_log, and sdp_diag must preserve full messages without truncation while redacting secrets
  fakeChild.stdout.emit(
    'data',
    Buffer.from(
      JSON.stringify({
        event: 'error',
        message: 'ICE failed for turn:bob:TOPSECRET99@turn.local:3478',
      }) + '\n',
    ),
  );
  fakeChild.stdout.emit(
    'data',
    Buffer.from(
      JSON.stringify({
        event: 'rtc_log',
        level: 'WARN',
        message: 'DTLS handshake failed: mbedtls_ssl_handshake returned -0x7780 for turn:u:SECRETKEY@t.local:3478',
      }) + '\n',
    ),
  );
  fakeChild.stdout.emit(
    'data',
    Buffer.from(
      JSON.stringify({
        event: 'sdp_diag',
        peerId: 'viewer-q',
        direction: 'remote',
        sdpType: 'answer',
        summary: 'm=video 9 UDP/TLS/RTP/SAVPF 96 | a=setup:active | a=fingerprint:sha-256 AA:BB',
      }) + '\n',
    ),
  );
  const bDiag = backend.getDiagnostics();
  assert.equal(JSON.stringify(bDiag).includes('TOPSECRET99'), false);
  assert.equal(JSON.stringify(bDiag).includes('SECRETKEY'), false);
  assert.ok(bDiag.helperErrors.some((e: { message: string }) => e.message.includes('[REDACTED]')));
  assert.ok(bDiag.rtcLogs.some((e: { message: string }) => e.message.includes('-0x7780') && e.message.includes('[REDACTED]')));
  assert.ok(bDiag.sdpDiagnostics.some((d: { summary: string }) => d.summary.includes('a=setup:active')));
  await backend.stop();

  // 6. Browser loopback harness & Web p2pStreamEngine ICE normalization + connection-before-countdown
  const viewerHtml = browserMod.buildBrowserViewerHtml({ token: 'tok-xyz', durationSec: 15 });
  assert.ok(viewerHtml.includes('pendingRemoteCandidates'));
  assert.ok(viewerHtml.includes('normalizeCandidateString'));
  assert.ok(viewerHtml.includes('connectTimedOut'));
  assert.ok(viewerHtml.includes('signalingErrors'));
  assert.ok(p2pSrc.includes('normalizeRemoteIceCandidate'));

  // 7. MbedTLS v3.6.2 pure-Node DTLS-SRTP config patch + CMake 4.x policy consolidation
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-mbedtls-test-'));
  try {
    const cfgPath = path.join(tmpDir, 'mbedtls_config.h');
    fs.writeFileSync(cfgPath, '// test header\n//#define MBEDTLS_SSL_DTLS_SRTP\n#define MBEDTLS_SSL_PROTO_TLS1_2\n', 'utf8');
    assert.equal(prepMod.isMbedTlsDtlsSrtpEnabled(cfgPath), false);
    const patch1 = prepMod.ensureMbedTlsDtlsSrtpConfig(cfgPath);
    assert.equal(patch1.changed, true);
    assert.equal(prepMod.isMbedTlsDtlsSrtpEnabled(cfgPath), true);
    const patch2 = prepMod.ensureMbedTlsDtlsSrtpConfig(cfgPath);
    assert.equal(patch2.changed, false, 'MbedTLS DTLS-SRTP patch must be idempotent');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  assert.ok(cmakeSrc.includes('CMAKE_POLICY_VERSION_MINIMUM 3.5'));
  assert.ok(cmakeSrc.includes('BLACK_ENGINE_MBEDTLS_INSTALL_DIR'));
  assert.ok(cmakeSrc.includes('bcrypt'));
  const mbedCfgArgs = prepMod.buildMbedTlsCmakeConfigureArgs({
    sourceDir: 'C:\\src\\mbedtls',
    buildDir: 'C:\\build\\mbedtls',
    installDir: 'C:\\install\\mbedtls',
  });
  assert.ok(mbedCfgArgs.includes('-DCMAKE_POLICY_VERSION_MINIMUM=3.5'));
  const webRtcCfgArgs = buildMod.buildWebRtcCmakeConfigureArgs({});
  assert.ok(webRtcCfgArgs.includes('-DCMAKE_POLICY_VERSION_MINIMUM=3.5'));

  // 8. Consolidated batch validation: incremental build flag, 5-stage FPS summary formatter, and DXGI/WGC browser stages
  const parsedBatch = batchMod.parseBatchCliArgs(['--force-build', '--fps', '90', '--wgc-window', 'Zelda']);
  assert.equal(parsedBatch.forceBuild, true);
  assert.equal(parsedBatch.fps, 90);
  assert.equal(parsedBatch.wgcWindow, 'Zelda');
  const fmtSum = batchMod.formatBrowserLoopbackSummary({
    evaluation: {
      summary: {
        resolution: '1920x1080',
        encodedFps: 59.9,
        sentFps: 59.8,
        receivedFps: 59.7,
        decodedFps: 59.6,
        presentedFps: 59.5,
        freezeCount: 0,
        connectionState: 'connected',
        iceConnectionState: 'connected',
      },
      reasons: [],
    },
  });
  assert.ok(fmtSum.includes('enc=59.9') && fmtSum.includes('sent=59.8') && fmtSum.includes('pres(rVFC)=59.5'));

  // 9. Lazy opt-in Desktop controller (OFF by default, zero idle process, instant fallback) & UI opt-in panel
  const ctrlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-ctrl-test-'));
  try {
    const ctrl = new desktopCtrlMod.NativeEngineDesktopController({
      userDataPath: ctrlDir,
      rootDir: REPO_ROOT,
      platform: 'linux',
    });
    const initStatus = ctrl.getStatus();
    assert.equal(initStatus.enabled, true, 'Official BLACK ENGINE Native MUST be enabled by default in 1.0.7');
    assert.equal(initStatus.defaultEnabled, true);
    assert.equal(initStatus.running, false);
    assert.equal(initStatus.fallbackEngine, 'chromium-webrtc');
    assert.ok(
      initStatus.audioMode === 'native-opus-wasapi' || initStatus.audioMode === 'experimental-video-only',
      `Unexpected audioMode: ${initStatus.audioMode}`,
    );

    // Explicit disable cleanly returns fallbackToChromium without spawning anything
    await ctrl.setEnabled(false);
    const startOff = await ctrl.startSession({ roomName: 'r1' });
    assert.equal(startOff.ok, false);
    assert.equal(startOff.fallbackToChromium, true);

    // Enable -> disable instant revert
    await ctrl.setEnabled(true, 'wgc-window');
    assert.equal(ctrl.getStatus().enabled, true);
    assert.equal(ctrl.getStatus().preferredCaptureApi, 'wgc-window');
    await ctrl.setEnabled(false);
    assert.equal(ctrl.getStatus().enabled, false);
    assert.equal(ctrl.getStatus().running, false);
  } finally {
    fs.rmSync(ctrlDir, { recursive: true, force: true });
  }
  assert.ok(panelSrc.includes('BLACK ENGINE NATIVE (Oficial · Pronto)'));
  assert.ok(panelSrc.includes('Verificando BLACK ENGINE NATIVE...'));
  assert.ok(panelSrc.includes('Chromium/WebRTC'));

  // 10. Web & Mobile Web compatibility helper (browser-only, zero Electron/Node imports)
  const webCompatSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'lib', 'nativeEngineWebCompat.ts'), 'utf8');
  assert.equal(webCompatSrc.includes('node:'), false);
  assert.equal(/(?:from\s+['"]electron['"]|require\(\s*['"]electron['"]\s*\))/.test(webCompatSrc), false);
  const normCand = webCompat.normalizeNativeIceCandidateForBrowser({
    candidate: 'a=candidate:1 1 UDP 1 127.0.0.1 1234 typ host',
    sdpMid: '0',
  });
  assert.equal(normCand?.candidate, 'candidate:1 1 UDP 1 127.0.0.1 1234 typ host');
  assert.equal(webCompat.isNativeWebTestModeEnabled('?blackEngineTest=1', null), true);
  assert.equal(webCompat.isNativeWebTestModeEnabled('?foo=bar', null), false);
});

test('Etapa 5 Transporte Fix: official release:check runner, accelerated WebRTC transport validation, and v0.24.7 dependency upgrade guard', async () => {
  const releaseCheckMod = require(path.join(REPO_ROOT, 'scripts', 'runOfficialReleaseCheck.cjs'));
  const transportValMod = await import('../scripts/runEtapa5WebRtcTransportValidation.mjs');
  const batchMod = await import('../scripts/runEtapa5BatchValidation.mjs');
  const prepMod = await import('../scripts/prepareLibDataChannel.mjs');

  // 1. Official release check replaces nonexistent checkReleaseReadiness.mjs with zero shell: true
  const batchSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'runEtapa5BatchValidation.mjs'), 'utf8');
  assert.equal(batchSrc.includes('checkReleaseReadiness.mjs'), false, 'runEtapa5BatchValidation.mjs must NOT reference nonexistent checkReleaseReadiness.mjs');
  const safeCmds = batchMod.buildSafeProjectVerificationCommands(REPO_ROOT);
  assert.ok(safeCmds.releaseCheck.args[0].endsWith('runOfficialReleaseCheck.cjs'));

  const releaseCheckSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'runOfficialReleaseCheck.cjs'), 'utf8');
  assert.equal(/\bshell\s*:\s*true\b/.test(releaseCheckSrc), false, 'runOfficialReleaseCheck.cjs must NEVER use shell: true');
  assert.ok(releaseCheckMod.OFFICIAL_RELEASE_CHECK_FILES.includes('electron/main.cjs'));
  assert.ok(releaseCheckMod.OFFICIAL_RELEASE_CHECK_FILES.includes('electron/libdatachannelBackend.cjs'));
  assert.ok(releaseCheckMod.OFFICIAL_RELEASE_CHECK_FILES.includes('native/black-engine-webrtc/index.cjs'));

  // Run syntax-only verification directly via official runner (skipping tsc here to keep test fast)
  const checkRes = releaseCheckMod.runOfficialReleaseCheck({ repoRoot: REPO_ROOT, skipTypecheck: true, silent: true });
  assert.equal(checkRes.ok, true, `runOfficialReleaseCheck failed: ${checkRes.error || ''}`);

  // 2. Prepare manifest upgrades libdatachannel to v0.24.7 while preserving MbedTLS v3.6.2
  const ldcDep = prepMod.LIBDATACHANNEL_DEPENDENCY_MANIFEST.dependencies.find((d: { name: string }) => d.name === 'libdatachannel');
  const mbedDep = prepMod.LIBDATACHANNEL_DEPENDENCY_MANIFEST.dependencies.find((d: { name: string }) => d.name === 'mbedtls');
  assert.equal(ldcDep?.version, 'v0.24.7');
  assert.equal(mbedDep?.version, 'v3.6.2');

  // 3. Accelerated WebRTC transport validation CLI, strict native loopback evaluator & untruncated DTLS report
  const transportSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'runEtapa5WebRtcTransportValidation.mjs'), 'utf8');
  assert.equal(/\bshell\s*:\s*true\b/.test(transportSrc), false, 'runEtapa5WebRtcTransportValidation.mjs must NEVER use shell: true');

  const parsedArgs = transportValMod.parseTransportValidationArgs(['--duration', '20', '--wgc-window', 'msedge', '--verbose-rtc', '--non-interactive']);
  assert.equal(parsedArgs.durationSec, 20);
  assert.equal(parsedArgs.wgcWindow, 'msedge');
  assert.equal(parsedArgs.verboseRtc, true);
  assert.equal(parsedArgs.nonInteractive, true);

  // Evaluator MUST reject false-positive native loopback with 0 received frames or 0 RTP packets
  const falsePositiveEval = transportValMod.evaluateNativeLoopbackResult({
    ok: true,
    iceConnected: true,
    dtlsConnected: true,
    encodedFrames: 901,
    sentFrames: 901,
    receivedFrames: 0,
    rtpPacketsSent: 0,
    rtpPacketsReceived: 0,
    receivedSps: 0,
    receivedPps: 0,
    receivedIdr: 0,
    corruptFrames: 0,
    receivedFps: 0,
  }, 0, 60);
  assert.equal(falsePositiveEval.ok, false);
  assert.equal(falsePositiveEval.status, 'FAILED');
  assert.ok(falsePositiveEval.reasons.some((r: string) => r.includes('rtpPacketsSent=0')));
  assert.ok(falsePositiveEval.reasons.some((r: string) => r.includes('receivedFrames=0')));

  // Evaluator passes only when real RTP packets + H.264 SPS/PPS/IDR + FPS are verified
  const validNativeEval = transportValMod.evaluateNativeLoopbackResult({
    ok: true,
    iceConnected: true,
    dtlsConnected: true,
    encodedFrames: 900,
    sentFrames: 900,
    receivedFrames: 898,
    rtpPacketsSent: 15200,
    rtpPacketsReceived: 15198,
    receivedSps: 8,
    receivedPps: 8,
    receivedIdr: 8,
    receivedVcl: 890,
    corruptFrames: 0,
    receivedFps: 59.8,
  }, 0, 60);
  assert.equal(validNativeEval.ok, true);
  assert.equal(validNativeEval.status, 'PASSED');

  // Formatter preserves full untruncated DTLS/MbedTLS logs
  const longDtlsLine = 'DTLS_MBEDTLS_DIAGNOSTIC_MARKER_' + 'X'.repeat(240) + '_END_MARKER';
  const formatted = transportValMod.formatTransportSummaryText({
    runId: 'test-run',
    generatedAt: '2026-12-13T00:00:00Z',
    platform: 'win32',
    overallStatus: 'FAILED_TRANSPORT',
    depsStep: { status: 'passed', durationMs: 10 },
    buildStep: { status: 'passed', durationMs: 20 },
    stages: {
      nativeToNative: {
        status: 'FAILED',
        reasons: ['test reason'],
        data: { dtlsLogs: [longDtlsLine] },
      },
      browserSynthetic: {
        status: 'FAILED',
        data: {
          evaluation: { verdict: 'FAILED', reasons: ['conn failed'], summary: { connectionState: 'failed', iceConnectionState: 'completed', iceRouteType: 'direct-host', handshakeMs: 40, resolution: '0x0', encodedFps: 59.9, sentFps: 0, receivedFps: 0, decodedFps: 0, presentedFps: 0, rtpPacketsSent: 0, rtpBytesSent: 0, zeroPacketFrames: 0, bitrateMbps: 0, freezeCount: 0, decoderImplementation: 'unknown', remoteCandidatesReceived: 2, remoteCandidatesAdded: 2, remoteCandidatesFailed: 0, localMdnsCandidates: 1 } },
          helperDiagnostics: { rtcLogs: [{ level: 'WARN', message: longDtlsLine }], sdpDiagnostics: [], helperErrors: [] },
          browserMetrics: { signalingErrors: [] },
        },
      },
      browserDxgi: { status: 'NOT_RUN', data: null },
      browserWgcWindow: { status: 'SKIPPED_NO_WINDOW', summary: 'Janela não informada', data: null },
    },
  });
  assert.ok(formatted.includes(longDtlsLine), 'Report formatter must NEVER truncate DTLS/MbedTLS diagnostic lines');
});




