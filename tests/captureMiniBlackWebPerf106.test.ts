import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  computeMiniBlackFrameProfile,
  MiniBlackFrameScheduler,
} from '../src/lib/miniBlackFrameScheduler.ts';
import {
  buildViewerPlaybackOptimizationPlan,
  resolveWebSimulcastLayerCap,
  WebBroadcastPerformanceGuard,
} from '../src/lib/webStreamOptimization.ts';
import { applyVideoCaptureConstraints } from '../src/lib/streamClient.ts';
import { computeDesktopEndToEndVideoMetrics } from '../src/lib/desktopVideoPipeline.ts';

const require = createRequire(import.meta.url);
const perfTelemetry = require('../electron/performanceTelemetry.cjs');
const resourceManager = require('../electron/desktopResourceManager.cjs');

const ROOT = process.cwd();

test('Problema 1 (Desktop Capture): Windows capture flags disable WGC ZeroHz and NativeWinOcclusion', () => {
  const wgcFlags = perfTelemetry.buildWindowsCaptureFeatureFlags('wgc');
  assert.ok(wgcFlags.disableFeatures.includes('WebRtcAllowWgcZeroHz'));
  assert.ok(wgcFlags.disableFeatures.includes('CalculateNativeWinOcclusion'));

  const dxgiFlags = perfTelemetry.buildWindowsCaptureFeatureFlags('dxgi');
  assert.ok(dxgiFlags.disableFeatures.includes('WebRtcAllowWgcZeroHz'));
  assert.ok(dxgiFlags.disableFeatures.includes('CalculateNativeWinOcclusion'));
});

test('Problema 1 (Desktop Capture): applyVideoCaptureConstraints avoids min:30 trap and honors hardware FPS capabilities', async () => {
  const appliedConstraints: MediaTrackConstraints[] = [];
  const fakeTrack90 = {
    kind: 'video',
    readyState: 'live',
    getCapabilities: () => ({ frameRate: { min: 1, max: 120 }, width: { max: 1920 }, height: { max: 1080 } }),
    applyConstraints: async (c: MediaTrackConstraints) => {
      appliedConstraints.push(c);
    },
    getSettings: () => ({ width: 1920, height: 1080, frameRate: 90 }),
  } as unknown as MediaStreamTrack;

  const res90 = await applyVideoCaptureConstraints(fakeTrack90, '1080p', 90);
  assert.equal(res90.actualFps, 90);
  assert.ok(appliedConstraints.length >= 1);
  const frConstraint = appliedConstraints[0].frameRate as { min?: number; ideal?: number; max?: number };
  assert.equal(frConstraint.min, undefined, 'Must not force min:30 alongside 90 FPS ideal');
  assert.equal(frConstraint.ideal, 90);
  assert.equal(frConstraint.max, 94);

  // When track capabilities cap at 60 FPS and user asks for 120 FPS, avoid OverconstrainedError fallback to 30 FPS
  const applied60Cap: MediaTrackConstraints[] = [];
  const fakeTrack60Cap = {
    kind: 'video',
    readyState: 'live',
    getCapabilities: () => ({ frameRate: { min: 1, max: 60 }, width: { max: 1920 }, height: { max: 1080 } }),
    applyConstraints: async (c: MediaTrackConstraints) => {
      applied60Cap.push(c);
    },
    getSettings: () => ({ width: 1920, height: 1080, frameRate: 60 }),
  } as unknown as MediaStreamTrack;

  const res120On60 = await applyVideoCaptureConstraints(fakeTrack60Cap, '1080p', 120);
  const frCap = applied60Cap[0].frameRate as { ideal?: number; max?: number };
  assert.equal(frCap.ideal, 60);
  assert.equal(frCap.max, 60);
  assert.equal(res120On60.actualFps, 60);
  assert.ok(res120On60.qualityNotice, 'Should report honest notice when requested FPS exceeds capture ceiling');
});

test('Problema 1 (Native C++ Pipeline): Flush after VideoProcessorBlt, adapter-matched MFT, DXGI recovery & 8-slot pool', () => {
  const cppPath = path.join(ROOT, 'native/black-engine-webrtc/src/webrtc_helper_main.cpp');
  const cpp = fs.readFileSync(cppPath, 'utf8');

  assert.match(cpp, /VideoProcessorBlt\([\s\S]{0,650}context_->Flush\(\)/, 'Must flush D3D11 context after VideoProcessorBlt');
  assert.match(cpp, /InferGpuVendorFromName/, 'Must match hardware H.264 MFT vendor against active D3D11 adapter');
  assert.match(cpp, /TryReacquireDxgiDuplication/, 'Must recover DXGI duplication on DXGI_ERROR_ACCESS_LOST');
  assert.match(cpp, /kPoolSize\s*=\s*8/, 'NV12 pool should have 8 slots for 90/120 FPS Async MFT');
  assert.match(cpp, /dxgiFramesCaptured/, 'Stats must expose real dxgiFramesCaptured counter');
  assert.match(cpp, /adapterEncoderMatched/, 'Stats must expose adapterEncoderMatched verification');
});

test('Problema 1 (Diagnostics): Honest capture bottleneck diagnosis preserves HW encode clarity', () => {
  const diag = computeDesktopEndToEndVideoMetrics({
    requestedFps: 90,
    capturedFps: 31,
    encodedFps: 31,
    sentFps: 31,
    receivedFps: null,
    displayedFps: null,
    encodeTimeMs: 4.5,
    encoderMode: 'hardware',
    packetLossRate: 0,
    packetSendDelayMs: null,
    rttMs: null,
    jitterMs: null,
    jitterBufferMs: null,
    decodeTimeMs: null,
    qualityLimitationReason: 'none',
  });
  assert.equal(diag.bottleneckStage, 'capture');
  assert.match(diag.bottleneckLabel, /Captura/i);
  assert.match(diag.bottleneckDetail, /Encoder saudável/i);
});

test('Problema 2 (Desktop Resource Manager): Mini Tela never throttled while visible and strictly isolated from Mini Black F10', () => {
  // Mini Tela visible BEFORE selecting a friend / before playback starts
  const openBeforeWatch = resourceManager.resolveDesktopResourcePolicy({
    activityState: 'idle',
    mainWindowPowerState: 'unfocused',
    miniTelaVisible: true,
    miniTelaPlaying: false,
    overlayVisible: false,
  });
  assert.equal(openBeforeWatch.miniTelaBackgroundThrottling, false, 'Visible Mini Tela must never throttle to 1 FPS');
  assert.equal(openBeforeWatch.mainWindowBackgroundThrottling, false, 'mainWindow must stay awake while Mini Tela is visible');
  assert.equal(openBeforeWatch.overlayBackgroundThrottling, true, 'Mini Black F10 must remain isolated/throttled when hidden');

  // Mini Black F10 visible while Mini Tela F9 is closed
  const overlayOnly = resourceManager.resolveDesktopResourcePolicy({
    activityState: 'broadcasting',
    mainWindowPowerState: 'unfocused',
    miniTelaVisible: false,
    miniTelaPlaying: false,
    overlayVisible: true,
  });
  assert.equal(overlayOnly.overlayBackgroundThrottling, false);
  assert.equal(overlayOnly.miniTelaBackgroundThrottling, true);
  assert.equal(overlayOnly.mainWindowBackgroundThrottling, false);

  // Completely idle & hidden -> low GPU/CPU power mode intact
  const idleHidden = resourceManager.resolveDesktopResourcePolicy({
    activityState: 'idle',
    mainWindowPowerState: 'hidden',
    miniTelaVisible: false,
    miniTelaPlaying: false,
    overlayVisible: false,
  });
  assert.equal(idleHidden.miniTelaBackgroundThrottling, true);
  assert.equal(idleHidden.mainWindowBackgroundThrottling, true);
  assert.equal(idleHidden.overlayBackgroundThrottling, true);
  assert.equal(idleHidden.powerSaveBlockerActive, false);
});

test('Problema 2 (Mini Tela Pipeline): GPU-safe profiles, strict receiver ACK backpressure & watchdog recovery', async () => {
  const compactProfile = computeMiniBlackFrameProfile('compact', { width: 460, height: 320, scaleFactor: 1.5 });
  assert.ok(compactProfile.maxWidth <= 960, `Compact width ${compactProfile.maxWidth} must stay GPU-safe (<=960)`);
  assert.equal(compactProfile.baseIntervalMs, 16, 'Compact interval targets fluid 60 FPS governed by strict 1-in-flight ACK');

  const simultaneousCompact = computeMiniBlackFrameProfile(
    'compact',
    { width: 460, height: 320, scaleFactor: 1.5 },
    { simultaneousBroadcastActive: true },
  );
  assert.ok(simultaneousCompact.maxWidth <= 720);
  assert.equal(simultaneousCompact.baseIntervalMs, 22);

  let clock = 1000;
  const scheduler = new MiniBlackFrameScheduler<string>({
    baseIntervalMs: 33,
    maxIntervalMs: 66,
    requireAck: true,
    ackTimeoutMs: 1000,
    now: () => clock,
  });

  const sent: number[] = [];
  const fakeVideo = { readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: 1.0 };

  // Frame 1 succeeds and enters awaitingAck
  const ok1 = await scheduler.tick({
    video: fakeVideo,
    presentedFrames: 1,
    liveStream: true,
    encodeFrame: async () => 'frame-1',
    onFrame: (_f, meta) => sent.push(meta.sequence),
  });
  assert.equal(ok1, true);
  assert.equal(scheduler.isAwaitingAck(), true);

  // Frame 2 before ACK MUST be skipped (prevents IPC flood / app freeze)
  clock += 50;
  fakeVideo.currentTime = 1.05;
  const ok2Blocked = await scheduler.tick({
    video: fakeVideo,
    presentedFrames: 2,
    liveStream: true,
    encodeFrame: async () => 'frame-2',
    onFrame: (_f, meta) => sent.push(meta.sequence),
  });
  assert.equal(ok2Blocked, false);
  assert.equal(scheduler.getStats().framesSkippedAwaitingAck, 1);

  // Receiver ACK arrives -> Frame 2 sends cleanly
  scheduler.ackFrame(1);
  assert.equal(scheduler.isAwaitingAck(), false);
  const ok2 = await scheduler.tick({
    video: fakeVideo,
    presentedFrames: 2,
    liveStream: true,
    encodeFrame: async () => 'frame-2',
    onFrame: (_f, meta) => sent.push(meta.sequence),
  });
  assert.equal(ok2, true);
  assert.equal(sent.length, 2);

  // Lost ACK watchdog recovery after ackTimeoutMs (never deadlocks Mini Tela)
  clock += 1100;
  fakeVideo.currentTime = 2.15;
  const ok3Recovered = await scheduler.tick({
    video: fakeVideo,
    presentedFrames: 3,
    liveStream: true,
    encodeFrame: async () => 'frame-3',
    onFrame: (_f, meta) => sent.push(meta.sequence),
  });
  assert.equal(ok3Recovered, true);
  assert.equal(sent.length, 3);

  // resetDeliveryState() immediately prepares clean recovery on tab switch / reconnect
  scheduler.resetDeliveryState();
  assert.equal(scheduler.isAwaitingAck(), false);
});

test('Problema 2 (Structural Wiring): No -left-[9999px] culling and full Mini Tela ACK/ready wiring', () => {
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  const mainCjs = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  const preloadCjs = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
  const overlaysTsx = fs.readFileSync(path.join(ROOT, 'src/components/ElectronOverlays.tsx'), 'utf8');

  assert.equal(appSrc.includes('-left-[9999px]'), false, 'App.tsx must not cull Mini Tela video offscreen at -9999px');
  assert.match(mainCjs, /blackstream:mini-black-frame-ack/);
  assert.match(mainCjs, /blackstream:mini-black-ready/);
  assert.match(preloadCjs, /sendElectronMiniBlackFrameAck/);
  assert.match(preloadCjs, /getMiniBlackState/);
  assert.match(overlaysTsx, /notifyMiniBlackReady/);
  assert.match(overlaysTsx, /sendElectronMiniBlackFrameAck/);
});

test('Problema 3 (Site/Web PC Freeze Guard): Simulcast layer cap prevents 3-encoder overload on browser', () => {
  assert.equal(
    resolveWebSimulcastLayerCap({
      gpuVendor: 'Intel',
      isSoftwareRenderer: false,
      hasHardwareEncode: true,
      fps: 60,
      quality: '1080p',
    }),
    0,
    'Integrated GPU in browser must stay single-layer',
  );
  assert.equal(
    resolveWebSimulcastLayerCap({
      gpuVendor: 'NVIDIA',
      isSoftwareRenderer: true,
      hasHardwareEncode: false,
      fps: 60,
      quality: '1080p',
    }),
    0,
    'Software renderer in browser must stay single-layer',
  );
  assert.equal(
    resolveWebSimulcastLayerCap({
      gpuVendor: 'NVIDIA',
      isSoftwareRenderer: false,
      hasHardwareEncode: true,
      fps: 90,
      quality: '1080p',
    }),
    0,
    'High-FPS (90/120) Web broadcast must never spawn multi-encoder simulcast',
  );
  assert.equal(
    resolveWebSimulcastLayerCap({
      gpuVendor: 'NVIDIA',
      isSoftwareRenderer: false,
      hasHardwareEncode: true,
      fps: 60,
      quality: '1080p',
    }),
    1,
    'Dedicated desktop GPU in browser caps at max 1 extra layer (never 3 simultaneous encoders)',
  );
});

test('Problema 3 (Site/Web PC Freeze Guard): WebBroadcastPerformanceGuard hysteresis, step-down & smooth recovery', () => {
  const guard = new WebBroadcastPerformanceGuard({
    stepDownCooldownMs: 5000,
    recoveryCooldownMs: 10000,
  });

  let t = 10_000;
  // 2 transient spikes must NOT trigger step-down (hysteresis = 3)
  assert.equal(
    guard.evaluate({
      targetFps: 60,
      encodeFps: 24,
      captureFps: 60,
      encodeTimeMs: 32,
      encoderMode: 'software',
      qualityLimitationReason: 'cpu',
      now: t,
    }).changed,
    false,
  );
  t += 1500;
  assert.equal(
    guard.evaluate({
      targetFps: 60,
      encodeFps: 24,
      captureFps: 60,
      encodeTimeMs: 32,
      encoderMode: 'software',
      qualityLimitationReason: 'cpu',
      now: t,
    }).changed,
    false,
  );

  // 3rd consecutive overloaded tick triggers Stage 1 (pause local preview + cap software 60->45 FPS)
  t += 1500;
  const s1 = guard.evaluate({
    targetFps: 60,
    encodeFps: 24,
    captureFps: 60,
    encodeTimeMs: 32,
    encoderMode: 'software',
    qualityLimitationReason: 'cpu',
    now: t,
  });
  assert.equal(s1.changed, true);
  assert.equal(s1.state.stage, 1);
  assert.equal(s1.state.disableLocalPreview, true);
  assert.equal(s1.state.maxFpsCap, 45);
  assert.equal(s1.state.scaleStep, 0);

  // Sustained overload after cooldown triggers Stage 2 (scaleStep 1 + 30 FPS software cap)
  t += 6000;
  for (let i = 0; i < 3; i++) {
    t += 1000;
    guard.evaluate({
      targetFps: 60,
      encodeFps: 20,
      captureFps: 60,
      encodeTimeMs: 36,
      encoderMode: 'software',
      qualityLimitationReason: 'cpu',
      now: t,
    });
  }
  assert.equal(guard.getState().stage, 2);
  assert.equal(guard.getState().scaleStep, 1);
  assert.equal(guard.getState().maxFpsCap, 30);

  // Sustained healthy recovery steps back down after recoveryCooldownMs + 5 healthy samples
  t += 12_000;
  let recovered = false;
  for (let i = 0; i < 6; i++) {
    t += 1000;
    const ev = guard.evaluate({
      targetFps: 60,
      encodeFps: 30,
      captureFps: 60,
      encodeTimeMs: 8,
      encoderMode: 'hardware',
      qualityLimitationReason: 'none',
      now: t,
    });
    if (ev.changed) recovered = true;
  }
  assert.equal(recovered, true);
  assert.equal(guard.getState().stage, 1);
});

test('Arquitetura Web vs Desktop & Cross-Platform Compatibility: Zero Electron/Native leak in Web module', () => {
  const webOptSrc = fs.readFileSync(path.join(ROOT, 'src/lib/webStreamOptimization.ts'), 'utf8');
  assert.equal(/from\s+['"][^'"]*electron|require\(['"][^'"]*electron|desktopCapturer|ipcRenderer|nativeP2p|dxgi_wgc/i.test(webOptSrc), false);

  const webPlan = buildViewerPlaybackOptimizationPlan({ userAgent: 'Mozilla/5.0 Chrome/135.0', isElectron: false });
  const mobilePlan = buildViewerPlaybackOptimizationPlan({ userAgent: 'Mozilla/5.0 Android Mobile', isElectron: false });
  const desktopPlan = buildViewerPlaybackOptimizationPlan({ userAgent: 'Electron/35.0', isElectron: true });

  assert.equal(webPlan.deviceClass, 'desktop-web');
  assert.equal(mobilePlan.deviceClass, 'mobile-web');
  assert.equal(desktopPlan.deviceClass, 'desktop-electron');
  assert.equal(webPlan.expectedIncomingProfile, desktopPlan.expectedIncomingProfile);

  // Verify protected v1.0.6 version & GitHub download link remain untouched
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.0.8');
  const sidebarSrc = fs.readFileSync(path.join(ROOT, 'src/components/Sidebar.tsx'), 'utf8');
  assert.ok(sidebarSrc.includes('BLACK-STREAM-Setup-1.0.6-x64.exe'));
});
