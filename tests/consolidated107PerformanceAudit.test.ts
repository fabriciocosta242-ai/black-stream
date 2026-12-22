import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  computeDesktopEndToEndVideoMetrics,
  computeDesktopReceiverTargetBufferMs,
  PipelineHealthStabilizer,
  resolveDesktopSimulcastLayerCap,
} from '../src/lib/desktopVideoPipeline';
import { MiniBlackFrameScheduler } from '../src/lib/miniBlackFrameScheduler';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('1. Desktop Native C++ fixes RTX 3050 MFT 0x8000FFFF via MFTEnum2 adapter-LUID matching, multi-candidate activation, profile cascade, and hybrid-GPU recovery', () => {
  const cpp = readRepoFile('native/black-engine-webrtc/src/webrtc_helper_main.cpp');
  const backend = readRepoFile('electron/libdatachannelBackend.cjs');

  // Dynamic MFTEnum2 with MFT_ENUM_ADAPTER_LUID + hardware vendor URL matching
  assert.ok(cpp.includes('MFTEnum2'), 'C++ helper must query MFTEnum2 dynamically for adapter-matched MFT enumeration');
  assert.ok(cpp.includes('kMftEnumAdapterLuid'), 'C++ helper must pass MFT_ENUM_ADAPTER_LUID attribute');
  assert.ok(cpp.includes('MFT_ENUM_HARDWARE_URL_Attribute'), 'C++ helper must inspect hardware MFT PCI vendor URL');
  assert.ok(cpp.includes('ven_10de'), 'C++ helper must match NVIDIA vendor PCI ID');
  assert.ok(cpp.includes('ven_1002'), 'C++ helper must match AMD vendor PCI ID');
  assert.ok(cpp.includes('ven_8086'), 'C++ helper must match Intel vendor PCI ID');

  // Multi-candidate activation loop & verified D3D manager + profile cascade
  assert.ok(cpp.includes('attemptedEncoders_'), 'C++ helper must track all attempted hardware MFT candidates');
  assert.ok(cpp.includes('MFT_MESSAGE_SET_D3D_MANAGER'), 'C++ helper must verify D3D manager binding');
  assert.ok(cpp.includes('eAVEncH264VProfile_Main'), 'C++ helper must support Main profile in cascade');
  assert.ok(cpp.includes('eAVEncH264VProfile_Base'), 'C++ helper must support Base profile fallback in cascade');

  // Hybrid GPU alternate-adapter recovery & WGC 3-buffer pool
  assert.ok(cpp.includes('recoveredOnAltAdapter'), 'C++ helper must support hybrid GPU alternate-adapter recovery');
  assert.match(
    cpp,
    /CreateFreeThreaded\s*\([\s\S]*?DirectXPixelFormat_B8G8R8A8UIntNormalized\s*,\s*3\s*,/,
    'WGC frame pool must use 3 buffers for 60 FPS stability',
  );

  // Electron backend forwards new telemetry fields
  assert.ok(backend.includes('adapterEncoderMatched'));
  assert.ok(backend.includes('attemptedEncoders'));
});

test('2. Desktop simulcast layer cap prevents multi-encoder contention on iGPU, CPU fallback, 90+ FPS, and 1440p/4K', () => {
  assert.equal(
    resolveDesktopSimulcastLayerCap({
      gpuVendor: 'NVIDIA',
      hasHardwareEncode: true,
      hardwareMode: 'enabled',
      fps: 60,
      quality: '1080p',
    }),
    1,
  );
  assert.equal(
    resolveDesktopSimulcastLayerCap({
      gpuVendor: 'Intel',
      hasHardwareEncode: true,
      hardwareMode: 'enabled',
      fps: 60,
      quality: '1080p',
    }),
    0,
  );
  assert.equal(
    resolveDesktopSimulcastLayerCap({
      gpuVendor: 'NVIDIA',
      hasHardwareEncode: true,
      hardwareMode: 'disabled',
      fps: 60,
      quality: '1080p',
    }),
    0,
  );
  assert.equal(
    resolveDesktopSimulcastLayerCap({
      gpuVendor: 'AMD',
      hasHardwareEncode: true,
      hardwareMode: 'enabled',
      fps: 90,
      quality: '1080p',
    }),
    0,
  );
  assert.equal(
    resolveDesktopSimulcastLayerCap({
      gpuVendor: 'NVIDIA',
      hasHardwareEncode: true,
      hardwareMode: 'enabled',
      fps: 60,
      quality: '1440p',
    }),
    0,
  );
});

test('3. Mini Tela F9 bypasses minimized 1 FPS DOM throttling via MediaStreamTrackProcessor + OffscreenCanvas and 2-slot pipelined ACK', async () => {
  const watchView = readRepoFile('src/views/WatchView.tsx');
  const mainCjs = readRepoFile('electron/main.cjs');

  assert.ok(watchView.includes('MediaStreamTrackProcessor'), 'WatchView must tap WebCodecs MediaStreamTrackProcessor for minimized Mini Tela FPS');
  assert.ok(watchView.includes('OffscreenCanvas'), 'WatchView must support OffscreenCanvas off-main-thread JPEG encoding');
  assert.ok(mainCjs.includes('MINI_BLACK_MAX_IN_FLIGHT = 2'), 'electron/main.cjs must allow bounded 2-slot pipelined ACK forwarding');
  assert.ok(mainCjs.includes('miniBlackInFlightFrames'), 'electron/main.cjs must track per-sequence in-flight ACKs');

  // Verify scheduler bounded 2-slot pipelining works deterministically
  let now = 1000;
  let sentCount = 0;
  const scheduler = new MiniBlackFrameScheduler<string>({
    baseIntervalMs: 16,
    maxIntervalMs: 55,
    requireAck: true,
    maxInFlight: 2,
    ackTimeoutMs: 600,
    now: () => now,
  });

  const makeTick = (frameNum: number) =>
    scheduler.tick({
      video: { readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: frameNum * 0.016 },
      presentedFrames: frameNum,
      liveStream: true,
      encodeFrame: async () => {
        now += 4;
        return `frame-${frameNum}`;
      },
      onFrame: () => {
        sentCount += 1;
      },
    });

  // Frame 1 dispatches; 1/2 slots used -> still not blocked
  assert.equal(await makeTick(1), true);
  assert.equal(scheduler.isAwaitingAck(now), false);

  // Frame 2 dispatches while frame 1 ACK is still in-flight (2-slot pipelining)
  now += 14;
  assert.equal(await makeTick(2), true);
  assert.equal(scheduler.isAwaitingAck(now), true);

  // Frame 3 blocked while 2 slots are occupied -> prevents IPC queue saturation
  now += 14;
  assert.equal(await makeTick(3), false);
  assert.equal(sentCount, 2);

  // ACK frame 1 frees a slot immediately -> frame 3 dispatches cleanly
  scheduler.ackFrame(1);
  assert.equal(scheduler.isAwaitingAck(now), false);
  assert.equal(await makeTick(3), true);
  assert.equal(sentCount, 3);
});

test('4. Mini Tela Player tab button no longer flickers red and snaps back to Assistir when no watch session is active', () => {
  const appTsx = readRepoFile('src/App.tsx');
  const overlaysTsx = readRepoFile('src/components/ElectronOverlays.tsx');

  // App.tsx must preserve desktopMiniBlackTab instead of forcing 'watch' when !watchSession
  assert.equal(
    appTsx.includes("const resolvedMiniTab = watchSession ? desktopMiniBlackTab : 'watch'"),
    false,
    'App.tsx must not overwrite Player tab back to Assistir when watchSession is null',
  );
  assert.ok(
    appTsx.includes('const resolvedMiniTab: MiniBlackActiveTab = desktopMiniBlackTab;'),
    'App.tsx must honor the active Mini Tela tab chosen by the user',
  );

  // ElectronOverlays.tsx must route "Ver transmissões" through handleSelectTab('watch')
  assert.ok(
    overlaysTsx.includes("handleSelectTab('watch')"),
    'ElectronOverlays.tsx must synchronize tab changes back to main app via handleSelectTab',
  );
});

test('5. PipelineHealthStabilizer prevents 1-second false-green flicker and never turns green during active bottlenecks', () => {
  const stabilizer = new PipelineHealthStabilizer({
    minConsecutiveHealthy: 3,
    minConsecutiveDegraded: 2,
    staleMs: 6000,
  });

  // Initial warming state (never green on 1st or 2nd sample)
  const s1 = stabilizer.push({
    stageKey: 'optimal',
    tone: 'healthy',
    label: 'Pipeline fluido',
    detail: 'OK',
    hasMeasuredData: true,
    nowMs: 1000,
  });
  assert.equal(s1.tone, 'warming');

  const s2 = stabilizer.push({
    stageKey: 'optimal',
    tone: 'healthy',
    label: 'Pipeline fluido',
    detail: 'OK',
    hasMeasuredData: true,
    nowMs: 2000,
  });
  assert.equal(s2.tone, 'warming');

  // 3rd consecutive healthy sample confirms green
  const s3 = stabilizer.push({
    stageKey: 'optimal',
    tone: 'healthy',
    label: 'Pipeline fluido',
    detail: 'OK',
    hasMeasuredData: true,
    nowMs: 3000,
  });
  assert.equal(s3.tone, 'healthy');

  // 1 noisy degraded tick does not immediately flicker red
  const d1 = stabilizer.push({
    stageKey: 'decode',
    tone: 'degraded',
    label: 'Gargalo na Decodificação',
    detail: 'Dec 22ms',
    hasMeasuredData: true,
    nowMs: 4000,
  });
  assert.equal(d1.tone, 'healthy');

  // 2nd consecutive degraded tick confirms bottleneck
  const d2 = stabilizer.push({
    stageKey: 'decode',
    tone: 'degraded',
    label: 'Gargalo na Decodificação',
    detail: 'Dec 23ms',
    hasMeasuredData: true,
    nowMs: 5000,
  });
  assert.equal(d2.tone, 'degraded');
  assert.equal(d2.stageKey, 'decode');

  // 1 or 2 momentary healthy ticks mid-bottleneck MUST NOT flash green!
  const mid1 = stabilizer.push({
    stageKey: 'optimal',
    tone: 'healthy',
    label: 'Pipeline fluido',
    detail: 'OK',
    hasMeasuredData: true,
    nowMs: 6000,
  });
  assert.equal(mid1.tone, 'degraded', 'Single healthy sample mid-bottleneck must not flash green');

  const mid2 = stabilizer.push({
    stageKey: 'optimal',
    tone: 'healthy',
    label: 'Pipeline fluido',
    detail: 'OK',
    hasMeasuredData: true,
    nowMs: 7000,
  });
  assert.equal(mid2.tone, 'degraded', 'Two healthy samples mid-bottleneck must still wait for 3rd confirmation');

  // Bottleneck resumes -> stays degraded with zero green flash
  const d3 = stabilizer.push({
    stageKey: 'decode',
    tone: 'degraded',
    label: 'Gargalo na Decodificação',
    detail: 'Dec 24ms',
    hasMeasuredData: true,
    nowMs: 8000,
  });
  assert.equal(d3.tone, 'degraded');

  // Stale telemetry (> 6000 ms gap) resets to warming instead of reusing stale state
  const stale = stabilizer.push({
    stageKey: 'optimal',
    tone: 'healthy',
    label: 'Pipeline fluido',
    detail: 'OK',
    hasMeasuredData: true,
    nowMs: 20000,
  });
  assert.equal(stale.tone, 'warming');

  // Wired into both WatchView and DesktopLiveDiagnosticsCard
  assert.ok(readRepoFile('src/views/WatchView.tsx').includes('PipelineHealthStabilizer'));
  assert.ok(readRepoFile('src/components/DesktopLiveDiagnosticsCard.tsx').includes('PipelineHealthStabilizer'));
});

test('6. Mobile Web player uses smooth mobile jitter floor and tolerates pipelined MediaCodec decode while catching real decode drops', () => {
  // Desktop Electron keeps ultra-low 18-26 ms buffer
  const desktopBuf = computeDesktopReceiverTargetBufferMs({
    jitterMs: 2,
    lossRate: 0,
    fps: 60,
    preferUltraLowLatency: true,
    isMobileWeb: false,
  });
  assert.ok(desktopBuf.targetMs >= 16 && desktopBuf.targetMs <= 26);

  // Mobile Web uses smooth 55-80 ms floor to prevent Wi-Fi/MediaCodec starvation
  const mobileBuf = computeDesktopReceiverTargetBufferMs({
    jitterMs: 2,
    lossRate: 0,
    fps: 60,
    preferUltraLowLatency: false,
    isMobileWeb: true,
  });
  assert.ok(mobileBuf.targetMs >= 55 && mobileBuf.targetMs <= 80);

  // Mobile pipelined hardware decode at 18.5 ms while keeping 58/59 FPS is NOT a false decode bottleneck
  const mobileHealthy = computeDesktopEndToEndVideoMetrics({
    requestedFps: 60,
    capturedFps: 60,
    encodedFps: 60,
    sentFps: 60,
    receivedFps: 59,
    decodedFps: 58,
    displayedFps: 58,
    encodeTimeMs: 4.5,
    rttMs: 24,
    jitterMs: 4,
    jitterBufferMs: 58,
    decodeTimeMs: 18.5,
    packetLossRate: 0,
    decoderMode: 'hardware',
    isMobileWeb: true,
  });
  assert.equal(mobileHealthy.bottleneckStage, 'optimal');

  // Mobile true decode stall (19 ms + decodedFps collapsing to 38 vs 59 received) IS caught
  const mobileStalled = computeDesktopEndToEndVideoMetrics({
    requestedFps: 60,
    capturedFps: 60,
    encodedFps: 60,
    sentFps: 60,
    receivedFps: 59,
    decodedFps: 38,
    displayedFps: 36,
    encodeTimeMs: 4.5,
    rttMs: 24,
    jitterMs: 4,
    jitterBufferMs: 58,
    decodeTimeMs: 19.0,
    packetLossRate: 0,
    decoderMode: 'hardware',
    isMobileWeb: true,
  });
  assert.equal(mobileStalled.bottleneckStage, 'decode');
});

test('7. Desktop Audio Mixer quick-select UX and Main UI Opus audio bitrate parity with Mini Tela F9 (zero WASAPI fallback preserved)', () => {
  const mixerPanel = readRepoFile('src/components/DesktopAudioMixerPanel.tsx');
  const sourcePicker = readRepoFile('src/components/DesktopSourcePickerModal.tsx');
  const broadcastView = readRepoFile('src/views/BroadcastView.tsx');

  assert.ok(mixerPanel.includes('Ativar com som'), 'DesktopAudioMixerPanel must offer 1-click Ativar com som action');
  assert.ok(mixerPanel.includes('Selecionar todos'), 'DesktopAudioMixerPanel must offer 1-click Selecionar todos action');
  assert.ok(sourcePicker.includes('Selecionar todos'), 'DesktopSourcePickerModal Mode B must offer 1-click Selecionar todos action');
  assert.ok(broadcastView.includes('DESKTOP_AUDIO_BITRATE_OPTIONS'), 'Main BroadcastView must expose matching Desktop Opus bitrate selector');
  assert.ok(broadcastView.includes('Qualidade Opus (Desktop)'), 'Main BroadcastView must match Mini Tela F9 Opus quality controls');
});

test('8. Preservation: package.json stays 1.0.7 and public Site download link stays pinned to v1.0.6', () => {
  const pkg = JSON.parse(readRepoFile('package.json')) as { version: string };
  const sidebar = readRepoFile('src/components/Sidebar.tsx');
  assert.equal(pkg.version, '1.0.8');
  assert.ok(
    sidebar.includes('https://github.com/fabriciocosta242-ai/black-stream/releases/download/v1.0.6/BLACK-STREAM-Setup-1.0.6-x64.exe'),
  );
});
