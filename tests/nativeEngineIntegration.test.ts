import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  NativeP2PBroadcastSession,
  resolveNativeCaptureTargetFromDesktopSource,
  type NativeDesktopEngineBridge,
} from '../src/lib/nativeP2pBroadcastSession';
import type { P2PSignalEnvelope, P2PSignalingTransport } from '../src/lib/p2pSignaling';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

test('Native Engine Integration: OpenSSL static CRT (/MT) primary TLS, isolated build caches, MbedTLS fallback, and portable OpenSSL detection', async () => {
  const prepMod = await import('../scripts/prepareLibDataChannel.mjs');
  const buildMod = await import('../scripts/buildBlackEngineWebRtc.mjs');

  const cmakeSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'native', 'black-engine-webrtc', 'CMakeLists.txt'),
    'utf8',
  );
  assert.match(cmakeSrc, /CMP0091/, 'CMake must enable CMP0091 for MSVC_RUNTIME_LIBRARY');
  assert.match(cmakeSrc, /BLACK_ENGINE_MSVC_STATIC_RT/, 'CMake must support static /MT CRT alignment for static OpenSSL');
  assert.match(cmakeSrc, /BLACK_ENGINE_TLS_BACKEND/, 'CMake must support configurable TLS backend');
  assert.match(cmakeSrc, /OpenSSL::SSL/, 'CMake must link OpenSSL::SSL when OpenSSL backend is selected');
  assert.match(cmakeSrc, /OpenSSL::Crypto/, 'CMake must link OpenSSL::Crypto when OpenSSL backend is selected');
  assert.match(cmakeSrc, /BLACK_ENGINE_ENABLE_OPUS/, 'CMake must support libopus v1.5.2');
  assert.match(cmakeSrc, /MultiThreaded/, 'CMake must set MultiThreaded static CRT');

  // Portable OpenSSL prefix inspection using temp directory (zero hardcoded usernames)
  const tmpPrefix = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-openssl-test-'));
  try {
    fs.mkdirSync(path.join(tmpPrefix, 'include', 'openssl'), { recursive: true });
    fs.mkdirSync(path.join(tmpPrefix, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(tmpPrefix, 'include', 'openssl', 'ssl.h'), '// mock\n');
    fs.writeFileSync(path.join(tmpPrefix, 'lib', 'libssl.lib'), 'mock');
    fs.writeFileSync(path.join(tmpPrefix, 'lib', 'libcrypto.lib'), 'mock');

    const inspected = prepMod.inspectOpenSslPrefix(tmpPrefix);
    assert.ok(inspected);
    assert.equal(inspected.found, true);
    assert.ok(String(inspected.sslLib).endsWith('libssl.lib'));
    assert.ok(String(inspected.cryptoLib).endsWith('libcrypto.lib'));

    const autoSelection = prepMod.resolveTlsBackendSelection({
      tlsBackend: 'auto',
      opensslRoot: tmpPrefix,
    });
    assert.equal(autoSelection.backend, 'openssl');
    assert.equal(autoSelection.openssl?.rootDir, tmpPrefix);

    const mbedSelection = prepMod.resolveTlsBackendSelection({
      tlsBackend: 'mbedtls',
      opensslRoot: tmpPrefix,
    });
    assert.equal(mbedSelection.backend, 'mbedtls');

    // Separate build dirs avoid CMakeCache pollution between OpenSSL & MbedTLS
    const opensslBuildDir = buildMod.resolveWebRtcBuildDir(REPO_ROOT, 'openssl');
    const mbedtlsBuildDir = buildMod.resolveWebRtcBuildDir(REPO_ROOT, 'mbedtls');
    assert.notEqual(opensslBuildDir, mbedtlsBuildDir);
    assert.ok(opensslBuildDir.endsWith('build-openssl'));
    assert.ok(mbedtlsBuildDir.endsWith('build-mbedtls'));
  } finally {
    fs.rmSync(tmpPrefix, { recursive: true, force: true });
  }

  // Verify zero hardcoded personal Windows usernames in scripts
  const scriptsToCheck = [
    'scripts/prepareLibDataChannel.mjs',
    'scripts/buildBlackEngineWebRtc.mjs',
    'scripts/runEtapa5WebRtcTransportValidation.mjs',
    'scripts/runNativeWebRtcBrowserLoopback.mjs',
  ];
  for (const rel of scriptsToCheck) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.equal(/C:\\+Users\\+Fabri/i.test(content), false, `${rel} must never hardcode user-specific Windows paths`);
    assert.equal(content.charCodeAt(0) === 0xfeff, false, `${rel} must be UTF-8 without BOM`);
  }
});

test('Native Engine Integration: webrtc_helper_main.cpp enforces CBR VBV bitrate control, honest multi-stage telemetry, Opus single-PC track, and zero tr->onMessage overwrite', () => {
  const cppSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'native', 'black-engine-webrtc', 'src', 'webrtc_helper_main.cpp'),
    'utf8',
  );

  // CBR VBV strict bitrate fixes
  assert.match(cppSrc, /CODECAPI_AVEncCommonMaxBitRate/, 'Encoder must enforce MaxBitRate ceiling');
  assert.match(cppSrc, /CODECAPI_AVEncCommonBufferSize/, 'Encoder must set 1s VBV BufferSize');
  assert.match(cppSrc, /CODECAPI_AVEncCommonQualityVsSpeed/, 'Encoder must configure QualityVsSpeed for low-latency HW');
  assert.match(cppSrc, /bitrateDeviationPct/, 'Helper must report bitrateDeviationPct');
  assert.match(cppSrc, /encodedBitrateMbps/, 'Helper must report encodedBitrateMbps');
  assert.match(cppSrc, /sentPayloadBitrateMbps/, 'Helper must report sentPayloadBitrateMbps');
  assert.match(cppSrc, /txRtpWireBitrateMbps/, 'Helper must report txRtpWireBitrateMbps');

  // Native Opus audio bridge on exact same PeerConnection
  assert.match(cppSrc, /NativeOpusAudioBridge/, 'Helper must implement NativeOpusAudioBridge');
  assert.match(cppSrc, /OpusRtpPacketizer/, 'Helper must packetize Opus RTP on the same PeerConnection');
  assert.match(cppSrc, /127\.0\.0\.1/, 'Audio pipe must bind strictly to localhost 127.0.0.1');
  assert.match(cppSrc, /BSAP/, 'Audio pipe must require authenticated binary BSAP handshake');
  assert.match(cppSrc, /--test-audio/, 'Self-test loopback must support synthetic Opus audio validation');
  assert.match(cppSrc, /audioRtpPacketsReceived/, 'Self-test loopback must report received Opus RTP packets');

  // Ensure tr->onMessage does NOT overwrite tr->onFrame in RunSelfTestLoopback
  const loopbackStart = cppSrc.indexOf('int RunSelfTestLoopback');
  assert.ok(loopbackStart > 0);
  const loopbackBody = cppSrc.slice(loopbackStart, loopbackStart + 14000);
  assert.equal(
    /tr->onMessage\s*\(/.test(loopbackBody),
    false,
    'RunSelfTestLoopback must NOT call tr->onMessage after tr->onFrame (which overwrites the depacketizer frame callback)',
  );
});

test('Native Engine Integration: binary PCM audio pipe framing, mute/volume scaling, and NativeEngineDesktopController lifecycle', async () => {
  const libdcBackend = require('../electron/libdatachannelBackend.cjs');
  const { NativeEngineDesktopController } = require('../electron/nativeEngineDesktopController.cjs');

  // 1. Handshake framing ([BSAP][uint32LE tokenLen][token])
  const hs = libdcBackend.buildAudioPipeHandshake('abcdef0123456789');
  assert.equal(hs.subarray(0, 4).toString('ascii'), 'BSAP');
  assert.equal(hs.readUInt32LE(4), 16);
  assert.equal(hs.subarray(8).toString('ascii'), 'abcdef0123456789');

  // 2. PCM packet encoding with volume & mute ([sampleRate][channels][frames][Float32...])
  const pcmIn = new Float32Array([0.5, -0.5, 0.8, -0.8]);
  const fullVolBuf = libdcBackend.encodeAudioPcmPacket(
    { pcmBuffer: pcmIn.buffer, sampleRate: 48000, channels: 2 },
    { volume: 1.0, muted: false },
  );
  assert.ok(fullVolBuf);
  assert.equal(fullVolBuf.readUInt32LE(0), 48000);
  assert.equal(fullVolBuf.readUInt32LE(4), 2);
  assert.equal(fullVolBuf.readUInt32LE(8), 2); // 2 stereo frames
  assert.ok(Math.abs(fullVolBuf.readFloatLE(12) - 0.5) < 1e-5);

  const halfVolBuf = libdcBackend.encodeAudioPcmPacket(
    { pcmBuffer: pcmIn.buffer, sampleRate: 48000, channels: 2 },
    { volume: 0.5, muted: false },
  );
  assert.ok(Math.abs(halfVolBuf.readFloatLE(12) - 0.25) < 1e-5);

  const mutedBuf = libdcBackend.encodeAudioPcmPacket(
    { pcmBuffer: pcmIn.buffer, sampleRate: 48000, channels: 2 },
    { volume: 1.0, muted: true },
  );
  assert.equal(mutedBuf.readFloatLE(12), 0);
  assert.equal(mutedBuf.readFloatLE(16), 0);

  // 3. Controller defaults OFF and routes live PCM / audio control / bitrate updates cleanly
  const pushedFrames: unknown[] = [];
  let appliedAudioControl: Record<string, unknown> | null = null;
  let appliedBitrateMbps = 0;
  let stoppedCount = 0;

  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-native-ctrl-'));
  try {
    const controller = new NativeEngineDesktopController({
      rootDir: REPO_ROOT,
      userDataPath: tmpUserData,
      backendFactory: () => {
        let running = false;
        return {
          on() {},
          isRunning: () => running,
          async start() {
            running = true;
            return {
              ok: true,
              tlsBackend: 'openssl',
              tlsLibraryVersion: 'OpenSSL 3.x',
              audioActive: true,
              audioMode: 'native-opus-wasapi',
            };
          },
          async stop() {
            running = false;
            stoppedCount += 1;
          },
          pushAudioPcmFrame(pkt: unknown) {
            pushedFrames.push(pkt);
            return true;
          },
          setAudioControl(patch: Record<string, unknown>) {
            appliedAudioControl = patch;
            return { volume: patch.volume ?? 1, muted: Boolean(patch.muted) };
          },
          updateBitrateMbps(mbps: number) {
            appliedBitrateMbps = mbps;
            return true;
          },
          async handleSignal() {},
          async requestStats() {
            return { encodedFps: 60 };
          },
          getDiagnostics() {
            return { running };
          },
        };
      },
    });

    // Must default ON in 1.0.7 as the official Desktop engine (with instant reversible fallback)
    assert.equal(controller.getStatus().enabled, true);
    assert.equal(controller.getStatus().defaultEnabled, true);
    assert.equal(controller.getStatus().officialEngine, 'black-engine-native');

    // Explicit fallback to Chromium/WebRTC cleanly blocks native startup without spawning
    await controller.setEnabled(false);
    assert.equal(controller.getStatus().enabled, false);
    const blocked = await controller.startSession({ allowCustomBackendForTest: true });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.fallbackToChromium, true);

    // Re-enable official engine & start
    await controller.setEnabled(true, 'dxgi');
    const started = await controller.startSession({
      allowCustomBackendForTest: true,
      captureApi: 'dxgi',
      width: 1920,
      height: 1080,
      fps: 60,
      bitrateMbps: 12,
      enableAudio: true,
      audioVolume: 0.75,
      audioMuted: false,
    });
    assert.equal(started.ok, true);
    assert.equal(controller.isSessionRunning(), true);
    assert.deepEqual(appliedAudioControl, { volume: 0.75, muted: false });

    assert.equal(controller.pushAudioPcmFrame({ pcmBuffer: pcmIn.buffer }), true);
    assert.equal(pushedFrames.length, 1);

    const brRes = controller.updateBitrateMbps(16);
    assert.equal(brRes.ok, true);
    assert.equal(appliedBitrateMbps, 16);

    await controller.dispose();
    assert.equal(controller.isSessionRunning(), false);
    assert.ok(stoppedCount >= 1);
  } finally {
    fs.rmSync(tmpUserData, { recursive: true, force: true });
  }
});

test('Native Engine Integration: resolveNativeCaptureTargetFromDesktopSource enforces strict WGC window targeting with zero monitor fallback', () => {
  // Window source -> wgc-window with parsed HWND
  const winRes = resolveNativeCaptureTargetFromDesktopSource(
    { id: 'window:459216:0', name: 'Zelda TotK Recomp', kind: 'window', processHint: 'Zelda.exe' },
    'dxgi',
  );
  assert.equal(winRes.ok, true);
  assert.equal(winRes.captureApi, 'wgc-window');
  assert.equal(winRes.windowHwnd, 459216);
  assert.equal(winRes.windowQuery, 'Zelda TotK Recomp');

  // Broken window source without HWND or title -> MUST fail, NEVER fall back to DXGI monitor
  const badWin = resolveNativeCaptureTargetFromDesktopSource(
    { id: 'window:0:0', name: '', kind: 'window' },
    'dxgi',
  );
  assert.equal(badWin.ok, false);
  assert.equal(badWin.captureApi, 'wgc-window');

  // Monitor source -> dxgi with exact screen list index
  const monRes = resolveNativeCaptureTargetFromDesktopSource(
    { id: 'screen:2528732444:0', name: 'Monitor 2', kind: 'screen' },
    'wgc-window',
    ['screen:111111:0', 'screen:2528732444:0'],
  );
  assert.equal(monRes.ok, true);
  assert.equal(monRes.captureApi, 'dxgi');
  assert.equal(monRes.monitorIndex, 1);
});

test('Native Engine Integration: NativeP2PBroadcastSession executes full offer/answer/ICE/viewer-count/audio/bitrate/teardown and safe fallback', async () => {
  const sentSignals: P2PSignalEnvelope[] = [];
  const msgHandlers = new Set<(env: P2PSignalEnvelope) => void>();
  let transportDisconnected = false;

  const mockTransport: P2PSignalingTransport = {
    provider: 'in-memory',
    async connect() {},
    async send(env) {
      sentSignals.push(env);
    },
    onMessage(cb) {
      msgHandlers.add(cb);
      return () => msgHandlers.delete(cb);
    },
    async disconnect() {
      transportDisconnected = true;
    },
  };

  const bridgeListeners = new Set<(payload: Record<string, unknown>) => void>();
  const signalsToHelper: Array<Record<string, unknown>> = [];
  let helperStartedConfig: Record<string, unknown> | null = null;
  let helperStopped = false;
  let helperAudioPatch: { volume?: number; muted?: boolean } | null = null;
  let helperBitrateMbps = 0;

  const mockBridge: NativeDesktopEngineBridge = {
    async startExperimentalNativeEngineSession(cfg) {
      helperStartedConfig = cfg;
      return {
        ok: true,
        tlsBackend: 'openssl',
        tlsLibraryVersion: 'OpenSSL 3.3.0',
        audioActive: true,
        audioMode: 'native-opus-wasapi',
      };
    },
    async sendExperimentalNativeEngineSignal(env) {
      signalsToHelper.push(env);
      if (env.kind === 'peer-hello') {
        for (const cb of bridgeListeners) {
          cb({
            type: 'signal',
            envelope: {
              kind: 'offer',
              toPeerId: env.fromPeerId,
              sdp: { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' },
            },
          });
        }
      }
      return { ok: true };
    },
    async setExperimentalNativeEngineAudioControl(patch) {
      helperAudioPatch = patch;
      return { ok: true, ...patch };
    },
    async setExperimentalNativeEngineBitrate(mbps) {
      helperBitrateMbps = mbps;
      return { ok: true, bitrateMbps: mbps };
    },
    async stopExperimentalNativeEngineSession() {
      helperStopped = true;
      return { ok: true, running: false, fallbackEngine: 'chromium-webrtc' };
    },
    onExperimentalNativeEngineEvent(cb) {
      bridgeListeners.add(cb);
      return () => bridgeListeners.delete(cb);
    },
  };

  const peerCounts: number[] = [];
  const session = new NativeP2PBroadcastSession({
    roomName: 'room-native-1',
    bootstrap: {
      channelId: 'ch-native-1',
      peerId: 'host-peer-1',
      peerRole: 'host',
      signalingToken: 'tok',
      signalingProvider: 'backend-ws',
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
      hasTurn: false,
      turnNotice: null,
    },
    captureTarget: { ok: true, captureApi: 'dxgi', monitorIndex: 0 },
    width: 1920,
    height: 1080,
    fps: 60,
    bitrateMbps: 12,
    gpuPreference: 'dedicated',
    enableAudio: true,
    audioBitrateKbps: 128,
    audioVolume: 0.85,
    audioMuted: false,
    desktopBridge: mockBridge,
    signalingFactory: async () => mockTransport,
    callbacks: {
      onPeerCountChange: (c) => peerCounts.push(c),
    },
  });

  const res = await session.connect();
  assert.equal(res.ok, true);
  assert.equal(res.tlsBackend, 'openssl');
  assert.equal(res.audioActive, true);
  const startedCfg = helperStartedConfig as Record<string, unknown> | null;
  assert.equal(startedCfg?.fromRole, 'host');
  assert.equal(startedCfg?.requestedBitrateMbps, 12);

  // Host announced peer-hello with fromRole='host' & fromPublishing=true
  assert.equal(sentSignals[0]?.kind, 'peer-hello');
  assert.equal(sentSignals[0]?.fromRole, 'host');
  assert.equal(sentSignals[0]?.fromPublishing, true);

  // Viewer joins via peer-hello -> forwarded to helper -> helper emits offer -> normalized with fromRole='host'
  for (const cb of msgHandlers) {
    cb({
      kind: 'peer-hello',
      roomName: 'room-native-1',
      channelId: 'ch-native-1',
      fromPeerId: 'viewer-mobile-1',
      fromRole: 'viewer',
      sentAt: Date.now(),
    });
  }
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(signalsToHelper.length, 1);
  assert.equal(signalsToHelper[0]?.fromPeerId, 'viewer-mobile-1');
  const offerSent = sentSignals.find((s) => s.kind === 'offer');
  assert.ok(offerSent, 'Native offer must be sent on signaling transport');
  assert.equal(offerSent?.fromRole, 'host');
  assert.equal(offerSent?.toPeerId, 'viewer-mobile-1');

  // Helper reports peer_state connected -> viewer count becomes 1
  for (const cb of bridgeListeners) {
    cb({ type: 'peer_state', event: { peerId: 'viewer-mobile-1', state: 'connected' } });
  }
  assert.equal(session.getConnectedPeerCount(), 1);
  assert.deepEqual(peerCounts, [1]);

  // Live audio & bitrate controls
  assert.equal(await session.setAudioControl({ volume: 0.4, muted: true }), true);
  assert.deepEqual(helperAudioPatch, { volume: 0.4, muted: true });
  assert.equal(await session.setBitrateMbps(15), true);
  assert.equal(helperBitrateMbps, 15);

  // Clean teardown sends room-ended, disconnects transport, and stops native helper
  await session.disconnect(true);
  assert.equal(transportDisconnected, true);
  assert.equal(helperStopped, true);
  assert.ok(sentSignals.some((s) => s.kind === 'room-ended'));

  // Failure path triggers clean fallbackToChromium
  const failingSession = new NativeP2PBroadcastSession({
    roomName: 'room-fail-1',
    bootstrap: {
      channelId: 'ch-fail-1',
      peerId: 'host-peer-2',
      peerRole: 'host',
      signalingToken: 'tok',
      signalingProvider: 'backend-ws',
      iceServers: [],
      hasTurn: false,
      turnNotice: null,
    },
    captureTarget: { ok: true, captureApi: 'dxgi', monitorIndex: 0 },
    width: 1920,
    height: 1080,
    fps: 60,
    bitrateMbps: 12,
    enableAudio: false,
    desktopBridge: {
      ...mockBridge,
      async startExperimentalNativeEngineSession() {
        return { ok: false, fallbackToChromium: true, error: 'mock start failure' };
      },
    },
    signalingFactory: async () => mockTransport,
  });
  const failRes = await failingSession.connect();
  assert.equal(failRes.ok, false);
  assert.equal(failRes.fallbackToChromium, true);
});

test('Native Engine Integration: BroadcastView real wiring, runEtapa5WebRtcTransportValidation spsCount fix, and protected WASAPI preservation', async () => {
  const broadcastSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'src', 'views', 'BroadcastView.tsx'),
    'utf8',
  );
  assert.match(broadcastSrc, /NativeP2PBroadcastSession/, 'BroadcastView must integrate NativeP2PBroadcastSession');
  assert.match(broadcastSrc, /tryStartNativeDesktopBroadcast/, 'BroadcastView must attempt native Desktop broadcast when opt-in is enabled');
  assert.match(broadcastSrc, /stopExperimentalNativeEngineSession/, 'BroadcastView cleanupBroadcast must stop native helper to prevent orphan processes');
  assert.match(broadcastSrc, /setBitrateMbps/, 'BroadcastView must forward live bitrate changes to native session');
  assert.match(broadcastSrc, /setAudioControl/, 'BroadcastView must forward live audio volume/mute to native session');

  // Verify fixed spsCount/ppsCount/idrCount + bitrate deviation + Opus audio evaluation
  const valMod = await import('../scripts/runEtapa5WebRtcTransportValidation.mjs');
  const goodEval = valMod.evaluateNativeLoopbackResult(
    {
      ok: true,
      iceConnected: true,
      dtlsConnected: true,
      rtpPacketsSent: 1800,
      rtpPacketsReceived: 1800,
      receivedFrames: 900,
      spsCount: 15,
      ppsCount: 15,
      idrCount: 15,
      vclCount: 900,
      corruptFrames: 0,
      receivedFps: 59.9,
      requestedBitrateMbps: 12,
      encodedBitrateMbps: 12.2,
      opusCompiled: true,
      audioRtpPacketsSent: 740,
      audioRtpPacketsReceived: 740,
    },
    0,
    60,
    { expectAudio: true },
  );
  assert.equal(goodEval.ok, true, `Expected loopback evaluation to pass, got: ${goodEval.reasons.join('; ')}`);

  // High bitrate overshoot (like the old 23.626 Mbps vs 12 Mbps bug) MUST be flagged
  const overshootEval = valMod.evaluateNativeLoopbackResult(
    {
      ok: true,
      iceConnected: true,
      dtlsConnected: true,
      rtpPacketsSent: 1800,
      rtpPacketsReceived: 1800,
      receivedFrames: 900,
      spsCount: 15,
      ppsCount: 15,
      idrCount: 15,
      corruptFrames: 0,
      receivedFps: 59.9,
      requestedBitrateMbps: 12,
      encodedBitrateMbps: 23.626,
      opusCompiled: true,
      audioRtpPacketsSent: 740,
      audioRtpPacketsReceived: 740,
    },
    0,
    60,
    { expectAudio: true },
  );
  assert.equal(overshootEval.ok, false);
  assert.ok(overshootEval.reasons.some((r: string) => r.includes('Desvio de bitrate')));

  // Protected WASAPI files must exist and remain intact
  for (const rel of [
    'electron/windowsAudioWorker.cjs',
    'electron/windowsAudioService.cjs',
    'native/windows-wasapi-loopback/index.cjs',
    'native/black-engine-bench/src/bench_main.cpp',
  ]) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `Protected file missing: ${rel}`);
  }
});
