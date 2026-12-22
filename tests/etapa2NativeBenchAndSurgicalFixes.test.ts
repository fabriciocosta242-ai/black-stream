import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  buildCodecAccelerationTransparency,
  resolveDesktopCodecForActiveGpu,
} from '../src/lib/desktopPerformanceEngine';
import {
  evaluateResolutionPreservationStatus,
  resolveBroadcastDegradationPreference,
} from '../src/lib/streamOptimization';
import {
  ChromiumPipelineBenchmarkRecorder,
  chromiumBenchmarkReportToCsv,
} from '../src/lib/chromiumPipelineBenchmark';
import { P2PRoomSession } from '../src/lib/p2pStreamEngine';
import type { HardwareCapabilitiesReport } from '../src/lib/hardwareAcceleration';

const require = createRequire(import.meta.url);
const REPO_ROOT = process.cwd();

const {
  createDesktopBroadcastTeardown,
} = require(path.join(REPO_ROOT, 'electron', 'desktopBroadcastTeardown.cjs'));

const nativeBench = require(path.join(REPO_ROOT, 'native', 'black-engine-bench', 'index.cjs'));

function makeGpuHwReport(vendorHint: string): HardwareCapabilitiesReport {
  return {
    webCodecsSupported: true,
    detectedRenderer: vendorHint,
    gpuTier: 'high',
    codecs: [
      { codec: 'h264', senderSupported: true, encodeHardware: true, encodeSoftware: true, decodeHardware: true },
      { codec: 'vp8', senderSupported: true, encodeHardware: false, encodeSoftware: true, decodeHardware: true },
      { codec: 'vp9', senderSupported: true, encodeHardware: true, encodeSoftware: true, decodeHardware: true },
      { codec: 'av1', senderSupported: true, encodeHardware: true, encodeSoftware: true, decodeHardware: true },
    ],
    recommendedCodec: 'h264',
    summary: `GPU detectada (${vendorHint})`,
  } as unknown as HardwareCapabilitiesReport;
}

// ============================================================================
// CORREÇÃO 1: Codec com aceleração de hardware desativada
// ============================================================================

test('Etapa 2 / Correção 1: hardwareMode=disabled forces software VP8 policy even when AMD/NVIDIA/Intel GPU has HW H.264', () => {
  for (const vendor of [
    'AMD Radeon RX 7600',
    'NVIDIA GeForce RTX 4070',
    'Intel(R) UHD Graphics 770',
  ]) {
    const hwReport = makeGpuHwReport(vendor);
    const decision = resolveDesktopCodecForActiveGpu({
      preferredCodec: 'auto',
      gpuPreference: 'auto',
      hardwareMode: 'disabled',
      sysTelemetry: null,
      hwReport,
      transport: 'p2p',
    });
    assert.equal(
      decision.p2pPrimaryCodec,
      'vp8',
      `Expected VP8 software fallback for ${vendor} when hardwareMode=disabled, got ${decision.p2pPrimaryCodec}`,
    );
    assert.equal(decision.forcedSoftware, true);
    assert.match(decision.reason ?? '', /desativada|software|CPU/i);
  }
});

test('Etapa 2 / Correção 1: hardwareMode=disabled honors explicit user-pinned codec while clearly flagging software mode', () => {
  const hwReport = makeGpuHwReport('AMD Radeon RX 7600');
  const pinnedH264 = resolveDesktopCodecForActiveGpu({
    preferredCodec: 'h264',
    gpuPreference: 'dedicated',
    hardwareMode: 'disabled',
    sysTelemetry: null,
    hwReport,
    transport: 'p2p',
  });
  assert.equal(pinnedH264.p2pPrimaryCodec, 'h264');
  assert.equal(pinnedH264.forcedSoftware, true);
  assert.match(pinnedH264.reason ?? '', /software|desativada/i);

  const pinnedVp9 = resolveDesktopCodecForActiveGpu({
    preferredCodec: 'vp9',
    gpuPreference: 'auto',
    hardwareMode: 'disabled',
    sysTelemetry: null,
    hwReport,
    transport: 'p2p',
  });
  assert.equal(pinnedVp9.p2pPrimaryCodec, 'vp9');
  assert.equal(pinnedVp9.forcedSoftware, true);
});

test('Etapa 2 / Correção 1: hardwareMode=auto with capable GPU still selects H.264 hardware (no regression)', () => {
  const hwReport = makeGpuHwReport('NVIDIA GeForce RTX 4070');
  const decision = resolveDesktopCodecForActiveGpu({
    preferredCodec: 'auto',
    gpuPreference: 'auto',
    hardwareMode: 'auto',
    sysTelemetry: null,
    hwReport,
    transport: 'p2p',
  });
  assert.equal(decision.p2pPrimaryCodec, 'h264');
  assert.equal(decision.forcedSoftware, false);
});

test('Etapa 2 / Correção 1: buildCodecAccelerationTransparency exposes requested vs negotiated codec and requested vs effective acceleration', () => {
  const snap = buildCodecAccelerationTransparency({
    requestedCodec: 'vp8',
    negotiatedCodec: 'vp8',
    encoderImplementation: 'libvpx',
    requestedHardwareMode: 'disabled',
    effectiveEncoderMode: 'software',
  });
  assert.equal(snap.requestedCodec, 'VP8');
  assert.equal(snap.negotiatedCodec, 'VP8');
  assert.equal(snap.activeEncoder, 'libvpx');
  assert.equal(snap.requestedHardwareAcceleration, 'disabled');
  assert.equal(snap.effectiveHardwareAcceleration, 'software');
});

// ============================================================================
// CORREÇÃO 2: Bloqueio manual de resolução no P2P (consistente com LiveKit)
// ============================================================================

test('Etapa 2 / Correção 2: resolveBroadcastDegradationPreference enforces maintain-resolution when manualResolutionLock=true and adaptive when false', () => {
  assert.equal(
    resolveBroadcastDegradationPreference('1080p', 60, {
      manualResolutionLock: true,
      preserveResolutionAt60Fps: false,
    }),
    'maintain-resolution',
  );
  assert.equal(
    resolveBroadcastDegradationPreference('1080p', 120, {
      manualResolutionLock: true,
    }),
    'maintain-resolution',
  );
  assert.equal(
    resolveBroadcastDegradationPreference('1080p', 60, {
      manualResolutionLock: false,
      preserveResolutionAt60Fps: false,
    }),
    'maintain-framerate',
  );
});

test('Etapa 2 / Correção 2: P2PRoomSession propagates manualResolutionLock into RTCRtpSender degradationPreference', async () => {
  const appliedParams: Array<RTCRtpSendParameters> = [];
  const fakeSender = {
    getParameters: () => ({
      encodings: [{}],
      degradationPreference: 'balanced' as RTCDegradationPreference,
    }),
    setParameters: async (params: RTCRtpSendParameters) => {
      appliedParams.push(structuredClone(params));
    },
  } as unknown as RTCRtpSender;

  const session = new P2PRoomSession({
    roomName: 'room-etapa2-p2p',
    bootstrap: {
      channelId: 'ch-etapa2-p2p',
      signalingProvider: 'backend-ws',
      peerId: 'host-1',
      peerRole: 'host',
      signalingToken: 'sig-tok-1',
      iceServers: [],
      hasTurn: false,
      turnNotice: null,
    },
    encoding: {
      quality: '1080p',
      fps: 60,
      preferredCodec: 'vp8',
      manualBitrateMbps: null,
      manualResolutionLock: true,
    },
  });

  const internals = session as unknown as {
    localVideoTrack: MediaStreamTrack | null;
    applyEncodingParametersToPeer: (link: {
      videoSender: RTCRtpSender | null;
      audioSender: RTCRtpSender | null;
      lastAppliedDegradationPreference?: RTCDegradationPreference | null;
    }) => Promise<void>;
  };
  internals.localVideoTrack = { kind: 'video', id: 'vid-1' } as unknown as MediaStreamTrack;
  const fakeLink = {
    videoSender: fakeSender,
    audioSender: null,
    lastAppliedDegradationPreference: null as RTCDegradationPreference | null,
  };

  await internals.applyEncodingParametersToPeer(fakeLink);
  assert.equal(appliedParams.length, 1);
  assert.equal(appliedParams[0].degradationPreference, 'maintain-resolution');
  assert.equal(fakeLink.lastAppliedDegradationPreference, 'maintain-resolution');

  await session.updateEncodingConfig({
    quality: '1080p',
    fps: 60,
    preferredCodec: 'vp8',
    manualBitrateMbps: null,
    manualResolutionLock: false,
  });
  await internals.applyEncodingParametersToPeer(fakeLink);
  assert.equal(appliedParams.length, 2);
  assert.equal(appliedParams[1].degradationPreference, 'maintain-framerate');
  assert.equal(fakeLink.lastAppliedDegradationPreference, 'maintain-framerate');
});

test('Etapa 2 / Correção 2: evaluateResolutionPreservationStatus honestly reports manual lock vs WebRTC-enforced downscale', () => {
  const lockedOk = evaluateResolutionPreservationStatus({
    quality: '1080p',
    manualResolutionLock: true,
    deliveredWidth: 1920,
    deliveredHeight: 1080,
    qualityLimitationReason: 'none',
  });
  assert.equal(lockedOk.mode, 'manual-locked');
  assert.equal(lockedOk.isReducedBelowRequested, false);

  const lockedButReducedByWebRtc = evaluateResolutionPreservationStatus({
    quality: '1080p',
    manualResolutionLock: true,
    deliveredWidth: 1280,
    deliveredHeight: 720,
    qualityLimitationReason: 'cpu',
  });
  assert.equal(lockedButReducedByWebRtc.mode, 'manual-locked');
  assert.equal(lockedButReducedByWebRtc.isReducedBelowRequested, true);
  assert.match(lockedButReducedByWebRtc.notice ?? '', /1280[x×]720/);
  assert.match(lockedButReducedByWebRtc.notice ?? '', /CPU|codificador|WebRTC/i);

  const adaptive = evaluateResolutionPreservationStatus({
    quality: '1080p',
    manualResolutionLock: false,
    deliveredWidth: 1920,
    deliveredHeight: 1080,
    qualityLimitationReason: 'none',
  });
  assert.equal(adaptive.mode, 'adaptive');
});

// ============================================================================
// CORREÇÃO 3: Live fantasma (Desktop main teardown + Backend 410 + Web client)
// ============================================================================

test('Etapa 2 / Correção 3: desktopBroadcastTeardown sends authenticated POST /end, retries once on manual stop, and supports guest-private', async () => {
  const calls: Array<{ baseUrl: string; payload: any }> = [];
  let attempt = 0;

  const ctrl = createDesktopBroadcastTeardown({
    getApiBaseUrl: () => 'https://blackstream.example',
    invokeApiFetch: async (baseUrl: string, payload: any) => {
      calls.push({ baseUrl, payload });
      attempt += 1;
      if (attempt === 1) {
        return { ok: false, status: 503 };
      }
      return { ok: true, status: 200 };
    },
    timeoutMs: 1000,
  });

  ctrl.setActiveSession({
    roomName: 'room-ghost-1',
    hostSecret: 'host-secret-xyz',
    streamMode: 'friends',
    authToken: 'jwt-abc',
  });
  assert.equal(ctrl.getActiveSession()?.roomName, 'room-ghost-1');

  const res = await ctrl.endSession(null, 'manual');
  assert.equal(res.ok, true);
  assert.equal(calls.length, 2, 'Manual end should retry once after transient 503');
  assert.equal(calls[0].payload.path, '/api/streams/room-ghost-1/end');
  assert.equal(calls[0].payload.headers['X-Host-Secret'], 'host-secret-xyz');
  assert.equal(calls[0].payload.headers.Authorization, 'Bearer jwt-abc');
  assert.equal(ctrl.getActiveSession(), null);
  assert.equal(ctrl.hasEndedRoom('room-ghost-1'), true);

  calls.length = 0;
  ctrl.setActiveSession({
    roomName: 'guest-room-9',
    hostSecret: 'guest-secret-9',
    streamMode: 'guest-private',
    guestSessionToken: 'guest-tok-9',
  });
  const guestRes = await ctrl.endSession(null, 'manual');
  assert.equal(guestRes.ok, true);
  assert.equal(calls[0].payload.path, '/api/guest/streams/guest-room-9/end');
  assert.equal(calls[0].payload.headers['X-Guest-Stream-Session'], 'guest-tok-9');
});

test('Etapa 2 / Correção 3: handleBeforeQuit flushes active live with bounded timeout and never hangs app quit', async () => {
  let quitCalls = 0;
  let preventDefaultCalls = 0;
  let endTriggered = false;

  const ctrl = createDesktopBroadcastTeardown({
    getApiBaseUrl: () => 'https://blackstream.example',
    invokeApiFetch: async () => {
      endTriggered = true;
      await new Promise((r) => setTimeout(r, 1500));
      return { ok: true, status: 200 };
    },
    timeoutMs: 320,
  });

  assert.equal(
    ctrl.handleBeforeQuit(
      { preventDefault: () => { preventDefaultCalls += 1; } },
      { quit: () => { quitCalls += 1; } },
    ),
    false,
  );
  assert.equal(preventDefaultCalls, 0);

  ctrl.setActiveSession({
    roomName: 'room-quit-flush',
    hostSecret: 'sec-quit',
    streamMode: 'friends',
  });

  const startedAt = Date.now();
  const intercepted = ctrl.handleBeforeQuit(
    { preventDefault: () => { preventDefaultCalls += 1; } },
    { quit: () => { quitCalls += 1; } },
  );
  assert.equal(intercepted, true);
  assert.equal(preventDefaultCalls, 1);

  await new Promise((r) => setTimeout(r, 450));
  const elapsed = Date.now() - startedAt;
  assert.equal(endTriggered, true);
  assert.equal(quitCalls, 1, 'app.quit() must run after bounded teardown timeout');
  assert.ok(elapsed < 1200, `Bounded quit flush took too long (${elapsed} ms)`);
  assert.equal(ctrl.getActiveSession(), null);

  const second = ctrl.handleBeforeQuit(
    { preventDefault: () => { preventDefaultCalls += 1; } },
    { quit: () => { quitCalls += 1; } },
  );
  assert.equal(second, false);
});

test('Etapa 2 / Correção 3: server.ts returns 410 STREAM_ENDED on late heartbeat for intentionally ended rooms while preserving 404 recovery and hostSecret checks', () => {
  const serverSource = fs.readFileSync(path.join(REPO_ROOT, 'server.ts'), 'utf8');
  assert.match(serverSource, /code:\s*'STREAM_ENDED'/);
  assert.match(serverSource, /status\(410\)\.json\(/);
  assert.match(serverSource, /recentlyEndedRooms\.has\(roomName\)/);
  assert.match(serverSource, /alreadyEnded:\s*true/);
  assert.match(serverSource, /hostSecret/);

  const streamClientSource = fs.readFileSync(
    path.join(REPO_ROOT, 'src', 'lib', 'streamClient.ts'),
    'utf8',
  );
  assert.match(streamClientSource, /res\.status === 410/);
  assert.match(streamClientSource, /onEnded\?\.\(\)/);
  assert.match(streamClientSource, /endDesktopBroadcastSession/);

  const streamDirSource = fs.readFileSync(
    path.join(REPO_ROOT, 'src', 'lib', 'streamDirectory.ts'),
    'utf8',
  );
  assert.match(streamDirSource, /blackstream:streams-refresh-requested/);

  const mainSource = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'main.cjs'), 'utf8');
  assert.match(mainSource, /desktopBroadcastTeardown\.cjs/);
  assert.match(mainSource, /desktopBroadcastTeardown\.handleBeforeQuit\(event,\s*app\)/);
  assert.match(mainSource, /blackstream:set-active-broadcast-session/);
  assert.match(mainSource, /blackstream:end-active-broadcast-session/);
});

// ============================================================================
// BITRATE / FLUIDEZ / BENCHMARK CHROMIUM SOB DEMANDA
// ============================================================================

test('Etapa 2 / Chromium Benchmark: zero overhead when idle, separates nominal vs measured vs derived vs unavailable, exports sanitized JSON/CSV', () => {
  const rec = new ChromiumPipelineBenchmarkRecorder();
  assert.equal(rec.isActive(), false);

  rec.record({
    timestampMs: 1000,
    mediaSourceFps: 60,
    framesEncoded: 60,
    framesSent: 60,
    framesDropped: 0,
    totalEncodeTimeSec: 0.4,
    encodeFps: 60,
    sentFps: 60,
    encodeTimeMs: 6.5,
    qualityLimitationReason: 'none',
    qualityLimitationDurations: { none: 1, cpu: 0, bandwidth: 0, other: 0 },
    encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
    powerEfficientEncoder: true,
    codec: 'h264',
    hugeFramesSent: 1,
    nackCount: 0,
    pliCount: 0,
    bitrateBps: 12_000_000,
    outboundWidth: 1920,
    outboundHeight: 1080,
    rttMs: 18,
    packetLossRate: 0,
  });
  assert.equal(rec.getSampleCount(), 0);

  rec.start({
    appVersion: '1.0.6',
    transport: 'p2p',
    requestedQuality: '1080p',
    requestedFps: 60,
    manualBitrateMbps: null,
    manualResolutionLock: true,
    requestedCodec: 'h264',
    requestedHardwareAcceleration: 'auto',
    sceneLabel: 'Zelda 1080p60',
    gameFpsBefore: 60,
    gameFpsDuring: 58,
  });

  const samples = [
    { ts: 10_000, mediaFps: 59, encFps: 58, sentFps: 58, encMs: 5.1, framesEnc: 100, framesSent: 100, dropped: 0, huge: 0, nack: 0, pli: 0, bps: 10_000_000 },
    { ts: 12_000, mediaFps: 60, encFps: 59, sentFps: 59, encMs: 6.2, framesEnc: 218, framesSent: 218, dropped: 1, huge: 3, nack: 2, pli: 1, bps: 28_500_000 },
    { ts: 14_000, mediaFps: 60, encFps: 60, sentFps: 60, encMs: 4.8, framesEnc: 338, framesSent: 338, dropped: 1, huge: 4, nack: 2, pli: 1, bps: 11_500_000 },
  ];
  for (const s of samples) {
    rec.record({
      timestampMs: s.ts,
      trackSettings: { width: 1920, height: 1080, frameRate: 60, displaySurface: 'window', resizeMode: 'none' },
      mediaSourceFps: s.mediaFps,
      framesEncoded: s.framesEnc,
      framesSent: s.framesSent,
      framesDropped: s.dropped,
      totalEncodeTimeSec: s.framesEnc * 0.005,
      encodeFps: s.encFps,
      sentFps: s.sentFps,
      encodeTimeMs: s.encMs,
      qualityLimitationReason: 'none',
      qualityLimitationDurations: { none: 4, cpu: 0, bandwidth: 0, other: 0 },
      encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
      powerEfficientEncoder: true,
      codec: 'h264',
      hugeFramesSent: s.huge,
      nackCount: s.nack,
      pliCount: s.pli,
      bitrateBps: s.bps,
      outboundWidth: 1920,
      outboundHeight: 1080,
      rttMs: 14,
      packetLossRate: 0.001,
    });
  }

  const report = rec.stop({ gameFpsDuring: 57 });
  assert.equal(rec.isActive(), false);
  assert.equal(report.manualGameFps.duringTestFps, 57);
  assert.equal(report.sampleCount, 3);
  assert.equal(report.durationSec, 4);
  assert.equal(report.nominalTrackSettings.frameRate, 60);
  assert.equal(report.measuredSummary.framesEncodedDelta, 238);
  assert.equal(report.measuredSummary.hugeFramesSentDelta, 4);
  assert.equal(report.measuredSummary.nackCountDelta, 2);
  assert.equal(report.measuredSummary.pliCountDelta, 1);
  assert.equal(report.derivedSummary.bitrateMbpsPeak1s, 28.5);
  assert.ok(
    report.derivedSummary.bitrateMbpsAvg !== null &&
      report.derivedSummary.bitrateMbpsAvg < report.derivedSummary.bitrateMbpsPeak1s!,
    'Average bitrate must remain distinct from 1s peak bitrate',
  );
  assert.equal(report.privacyGuarantee.containsTokensOrCredentials, false);
  assert.equal(report.privacyGuarantee.containsCapturedImagesOrPixels, false);

  const csv = chromiumBenchmarkReportToCsv(report);
  assert.match(csv, /^elapsedSec,nominalTrackWidth,nominalTrackHeight,nominalTrackFps,measuredMediaSourceFps/);
  assert.match(csv, /28\.5/);
});

// ============================================================================
// BENCHMARK NATIVO ISOLADO (SEGURANÇA MULTIPLATAFORMA & ISOLAMENTO WEB/DESKTOP)
// ============================================================================

test('Etapa 2 / Benchmark Nativo: non-Windows guard fails safely without throwing and rejects dxgi + --window', () => {
  const linuxStatus = nativeBench.getBenchCapabilityStatus({ platform: 'linux' });
  assert.equal(linuxStatus.supported, false);
  assert.match(linuxStatus.reason, /Windows|win32/i);

  const linuxRun = nativeBench.runNativeBenchOnce(
    nativeBench.parseBenchCliArgs(['--mode', 'capture', '--api', 'wgc-monitor']),
    { platform: 'linux' },
  );
  assert.equal(linuxRun.ok, false);
  assert.equal(linuxRun.report.privacyGuarantee.containsTokensOrCredentials, false);

  const dxgiWindowErrors = nativeBench.validateBenchOptions(
    nativeBench.parseBenchCliArgs([
      '--mode',
      'capture',
      '--api',
      'dxgi',
      '--window',
      'Fortnite',
    ]),
  );
  assert.ok(
    dxgiWindowErrors.some((e: string) => /monitor|janela|DXGI/i.test(e)),
    'DXGI Desktop Duplication must explicitly reject --window target',
  );

  const pct = nativeBench.computePercentiles([10, 20, 30, 40, 50]);
  assert.equal(pct.min, 10);
  assert.equal(pct.p50, 30);
  assert.equal(pct.max, 50);

  const csv = nativeBench.reportsToCsv(
    nativeBench.buildSanitizedReport(
      {
        ok: true,
        adapter: { name: 'AMD Radeon RX 7600', vendor: 'AMD', luid: '0x1234', driverVersion: '31.0', crossAdapterDetected: false },
        capture: {
          width: 1920,
          height: 1080,
          memoryPath: 'gpu-d3d11-vram-only',
          apiDeliveredFps: 60,
          newContentFps: 59.8,
          interFrameMs: { p50: 16.6, p95: 17.1, p99: 18.2 },
          droppedFrames: 0,
          repeatedFrames: 0,
          staticWaitTimeouts: 0,
        },
      },
      nativeBench.parseBenchCliArgs(['--mode', 'capture', '--api', 'wgc-window', '--window', 'Zelda']),
    ),
  );
  assert.match(csv, /AMD Radeon RX 7600/);
  assert.match(csv, /gpu-d3d11-vram-only/);
});

test('Etapa 2 / Isolamento e Integridade: zero native imports in Web src/, benchmark not auto-loaded in main.cjs, appId/version/WASAPI preserved', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.0.8');
  assert.ok(pkg.scripts['native:bench']);
  assert.ok(pkg.scripts['native:bench:build']);

  const builderYml = fs.readFileSync(path.join(REPO_ROOT, 'electron-builder.yml'), 'utf8');
  assert.match(builderYml, /appId:\s*com\.blackstream\.desktop/);

  for (const rel of [
    'electron/windowsAudioWorker.cjs',
    'electron/windowsAudioService.cjs',
    'native/windows-wasapi-loopback/index.cjs',
  ]) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `Missing preserved WASAPI module: ${rel}`);
  }

  const mainSource = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'main.cjs'), 'utf8');
  assert.equal(mainSource.includes('black-engine-bench'), false);

  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx|js|jsx|cjs|mjs)$/.test(entry.name)) out.push(full);
    }
    return out;
  };
  for (const file of walk(path.join(REPO_ROOT, 'src'))) {
    const text = fs.readFileSync(file, 'utf8');
    const importsNativeBench = /(?:import|require)\s*(?:\(|[^;\n]*from\s*)['"][^'"]*black-engine-bench/.test(text);
    assert.equal(
      importsNativeBench,
      false,
      `Web bundle file ${path.relative(REPO_ROOT, file)} must not import native/black-engine-bench`,
    );
  }
});
