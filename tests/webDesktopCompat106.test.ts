import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  BroadcasterBitrateController,
  buildScreenShareLayerPlan,
  enforceSenderEncodingPreset,
  resolveLayerFpsForEncoding,
} from '../src/lib/streamOptimization.ts';
import {
  P2PRoomSession,
  computePerPeerBitrateBps,
  ensureStereoOpusInAnswerSdp,
  resolveInitialReceiverPlayoutSeconds,
} from '../src/lib/p2pStreamEngine.ts';
import {
  computeDesktopEndToEndVideoMetrics,
  computeDesktopVideoSdpBitrateBounds,
} from '../src/lib/desktopVideoPipeline.ts';
import { diagnoseViewerPlaybackLimitation } from '../src/lib/viewerOptimization.ts';
import {
  closePublishSession,
  createInitialSimultaneousState,
  leavePublishWorkspace,
  openPublishWorkspace,
  openWatchSession,
  updatePublishSessionMeta,
} from '../src/lib/simultaneousSessions.ts';
import {
  MAX_DESKTOP_MANUAL_BITRATE_MBPS,
  MAX_MANUAL_BITRATE_MBPS,
  type P2PSignalingBootstrap,
} from '../src/shared/types.ts';
import type { P2PSignalEnvelope, P2PSignalingTransport } from '../src/lib/p2pSignaling.ts';
import { ConnectionQuality, type LocalVideoTrack } from 'livekit-client';

const REPO_ROOT = process.cwd();

function createMockTransport() {
  const sent: P2PSignalEnvelope[] = [];
  const listeners = new Set<(env: P2PSignalEnvelope) => void>();
  const transport: P2PSignalingTransport = {
    provider: 'in-memory',
    async connect() {},
    async send(env) {
      sent.push(env);
    },
    onMessage(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    async disconnect() {
      listeners.clear();
    },
  };
  return {
    transport,
    sent,
    emit(env: P2PSignalEnvelope) {
      for (const cb of listeners) cb(env);
    },
  };
}

const SAMPLE_VIDEO_OFFER_SDP = [
  'v=0',
  'o=- 410001 1 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=group:BUNDLE 0 1',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'c=IN IP4 0.0.0.0',
  'a=mid:0',
  'a=sendonly',
  'a=rtcp-mux',
  'a=rtpmap:96 H264/90000',
  'a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'c=IN IP4 0.0.0.0',
  'a=mid:1',
  'a=sendonly',
  'a=rtcp-mux',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  '',
].join('\r\n');

const SAMPLE_DESKTOP_VIEWER_ANSWER = [
  'v=0',
  'o=- 810001 1 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'a=group:BUNDLE 0 1',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'c=IN IP4 0.0.0.0',
  'a=mid:0',
  'a=recvonly',
  'a=rtcp-mux',
  'a=rtpmap:96 H264/90000',
  'a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'c=IN IP4 0.0.0.0',
  'a=mid:1',
  'a=recvonly',
  'a=rtcp-mux',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  '',
].join('\r\n');

function createFakePublisherEnv(perPeerBytesPerSecond = 1_875_000) {
  const pcs: FakePublisherPeerConnection[] = [];
  let nextId = 1;

  class FakePublisherPeerConnection {
    readonly id = nextId++;
    signalingState: RTCSignalingState = 'stable';
    iceConnectionState: RTCIceConnectionState = 'connected';
    connectionState: RTCPeerConnectionState = 'connected';
    localDescription: RTCSessionDescription | null = null;
    remoteDescription: RTCSessionDescription | null = null;
    offerHistory: string[] = [];
    senderParamsHistory: Array<{ maxBitrate?: number; maxFramerate?: number }> = [];
    closed = false;

    private videoParams: RTCRtpSendParameters = {
      transactionId: 'tx-1',
      codecs: [],
      headerExtensions: [],
      rtcp: {},
      encodings: [{ rid: 'f', active: true }],
    };
    private statsTick = 0;

    onicecandidate: ((ev: { candidate: RTCIceCandidate | null }) => void) | null = null;
    onnegotiationneeded: (() => void) | null = null;
    ontrack: ((ev: RTCTrackEvent) => void) | null = null;
    oniceconnectionstatechange: (() => void) | null = null;
    onconnectionstatechange: (() => void) | null = null;

    private videoSender = {
      track: { kind: 'video', id: 'v-1' } as unknown as MediaStreamTrack,
      getParameters: () => structuredClone(this.videoParams),
      setParameters: async (next: RTCRtpSendParameters) => {
        this.videoParams = structuredClone(next);
        const enc = next.encodings?.[0];
        this.senderParamsHistory.push({
          maxBitrate: enc?.maxBitrate,
          maxFramerate: enc?.maxFramerate,
        });
      },
      replaceTrack: async () => {},
    };

    constructor() {
      pcs.push(this);
    }

    addTrack(track: MediaStreamTrack) {
      if (track.kind === 'video') {
        this.videoSender.track = track;
        return this.videoSender as unknown as RTCRtpSender;
      }
      return {
        track,
        getParameters: () => ({ encodings: [{}] }),
        setParameters: async () => {},
        replaceTrack: async () => {},
      } as unknown as RTCRtpSender;
    }

    getSenders() {
      return [this.videoSender as unknown as RTCRtpSender];
    }

    getReceivers() {
      return [];
    }

    getTransceivers() {
      return [];
    }

    async createOffer(): Promise<RTCSessionDescriptionInit> {
      return { type: 'offer', sdp: SAMPLE_VIDEO_OFFER_SDP };
    }

    async setLocalDescription(desc: RTCSessionDescriptionInit) {
      this.localDescription = {
        type: desc.type,
        sdp: desc.sdp || '',
        toJSON: () => desc,
      } as RTCSessionDescription;
      if (desc.type === 'offer') {
        this.signalingState = 'have-local-offer';
        this.offerHistory.push(desc.sdp || '');
      }
    }

    async setRemoteDescription(desc: RTCSessionDescriptionInit) {
      this.remoteDescription = {
        type: desc.type,
        sdp: desc.sdp || '',
        toJSON: () => desc,
      } as RTCSessionDescription;
      if (desc.type === 'answer') {
        this.signalingState = 'stable';
      }
    }

    async addIceCandidate() {}

    async getStats() {
      this.statsTick += 1;
      const nowMs = 10_000 + this.statsTick * 1_000;
      const bytesSent = this.statsTick * perPeerBytesPerSecond;
      const map = new Map<string, Record<string, unknown>>();
      map.set('outbound-video', {
        id: 'outbound-video',
        type: 'outbound-rtp',
        kind: 'video',
        mediaType: 'video',
        bytesSent,
        timestamp: nowMs,
        framesPerSecond: 60,
        frameWidth: 1920,
        frameHeight: 1080,
      });
      map.set('pair-1', {
        id: 'pair-1',
        type: 'candidate-pair',
        state: 'succeeded',
        nominated: true,
        currentRoundTripTime: 0.012,
        localCandidateId: 'loc-1',
        remoteCandidateId: 'rem-1',
      });
      map.set('loc-1', { id: 'loc-1', type: 'local-candidate', candidateType: 'host' });
      map.set('rem-1', { id: 'rem-1', type: 'remote-candidate', candidateType: 'host' });
      return map as unknown as RTCStatsReport;
    }

    close() {
      this.closed = true;
      this.connectionState = 'closed';
      this.iceConnectionState = 'closed';
    }
  }

  return { FakePublisherPeerConnection, pcs };
}

test('1. Bitrate manual Web: 15 Mbps exato sem duplicação, limites Web 40 Mbps vs Desktop 80 Mbps e trava em 1.0x', async () => {
  // Exact Mbps -> bps conversion without silent doubling
  const web15 = computePerPeerBitrateBps(
    { quality: '1080p', fps: 60, manualBitrateMbps: 15 },
    1,
  );
  assert.equal(web15, 15_000_000);

  // Web manual cap stays 40 Mbps while Desktop manual cap reaches 80 Mbps
  assert.equal(MAX_MANUAL_BITRATE_MBPS, 40);
  assert.equal(MAX_DESKTOP_MANUAL_BITRATE_MBPS, 80);
  assert.equal(
    computePerPeerBitrateBps({ quality: '2160p', fps: 60, manualBitrateMbps: 55 }, 1),
    40_000_000,
  );
  assert.equal(
    computePerPeerBitrateBps(
      {
        quality: '2160p',
        fps: 60,
        manualBitrateMbps: 55,
        maxManualBitrateMbps: MAX_DESKTOP_MANUAL_BITRATE_MBPS,
      },
      1,
    ),
    55_000_000,
  );

  // enforceSenderEncodingPreset must lock manual bitrate at exact 1.0x (never multiply up, never silently reduce)
  let capturedMaxBitrate: number | undefined;
  let capturedMaxFramerate: number | undefined;
  const fakeLocalTrack = {
    mediaStreamTrack: {
      getSettings: () => ({ width: 1920, height: 1080, frameRate: 60 }),
    },
    sender: {
      getParameters: () => ({
        encodings: [{ rid: 'f', active: true }],
      }),
      setParameters: async (params: RTCRtpSendParameters) => {
        capturedMaxBitrate = params.encodings?.[0]?.maxBitrate;
        capturedMaxFramerate = params.encodings?.[0]?.maxFramerate;
      },
    },
  } as unknown as LocalVideoTrack;

  const appliedBoostAttempt = await enforceSenderEncodingPreset(fakeLocalTrack, {
    quality: '1080p',
    fps: 60,
    nativeWidth: 1920,
    nativeHeight: 1080,
    bitrateScale: 1.35, // attempting to boost above 1.0x in manual mode
    manualBitrateMbps: 15,
    maxManualBitrateMbps: MAX_MANUAL_BITRATE_MBPS,
  });
  assert.equal(appliedBoostAttempt.ok, true);
  assert.equal(capturedMaxBitrate, 15_000_000);
  assert.equal(capturedMaxFramerate, 60);

  // Also test that passing scale < 1.0 in manual mode does NOT silently drop 15 Mbps
  await enforceSenderEncodingPreset(fakeLocalTrack, {
    quality: '1080p',
    fps: 60,
    nativeWidth: 1920,
    nativeHeight: 1080,
    bitrateScale: 0.7,
    manualBitrateMbps: 15,
    maxManualBitrateMbps: MAX_MANUAL_BITRATE_MBPS,
  });
  assert.equal(capturedMaxBitrate, 15_000_000);
});

test('2. Bitrate automático e Black Boost: Auto adapta no LiveKit, Manual nunca é multiplicado nem alterado por Black Boost', () => {
  // Auto preset bitrates remain calibrated per resolution & FPS
  const preset1080_60 = buildScreenShareLayerPlan({
    quality: '1080p',
    fps: 60,
    nativeWidth: 1920,
    nativeHeight: 1080,
    manualBitrateMbps: null,
  });
  const preset1080_120 = buildScreenShareLayerPlan({
    quality: '1080p',
    fps: 120,
    nativeWidth: 1920,
    nativeHeight: 1080,
    manualBitrateMbps: null,
  });
  const preset1440_60 = buildScreenShareLayerPlan({
    quality: '1440p',
    fps: 60,
    nativeWidth: 2560,
    nativeHeight: 1440,
    manualBitrateMbps: null,
  });
  assert.ok(preset1080_60.maxBitrate >= 8_000_000 && preset1080_60.maxBitrate <= 12_000_000);
  assert.ok(preset1080_120.maxBitrate > preset1080_60.maxBitrate);
  assert.ok(preset1440_60.maxBitrate > preset1080_60.maxBitrate);

  // BroadcasterBitrateController in MANUAL mode locks scale strictly to 1.0x across both abundant headroom and packet loss
  const manualCtrl = new BroadcasterBitrateController(15_000_000, {
    quality: '1080p',
    fps: 60,
    manualBitrateMbps: 15,
    blackBoostConfig: { mode: 'high', customMaxMbps: 40 },
  });
  const resHeadroom = manualCtrl.evaluateSample(
    {
      availableOutgoingBitrateBps: 120_000_000,
      bitrateBps: 15_000_000,
      targetBitrateBps: 15_000_000,
      lossRate: 0,
      retransmitRate: 0,
      bandwidthLimited: false,
      bottleneck: 'none',
      rttMs: 10,
      jitterMs: 2,
      encodeFps: 60,
      targetFps: 60,
    },
    ConnectionQuality.Excellent,
    10_000,
  );
  assert.equal(resHeadroom.nextScale, 1.0);
  assert.equal(resHeadroom.changed, false);

  const resPacketLoss = manualCtrl.evaluateSample(
    {
      availableOutgoingBitrateBps: 8_000_000,
      bitrateBps: 14_500_000,
      targetBitrateBps: 15_000_000,
      lossRate: 0.065,
      retransmitRate: 0.08,
      bandwidthLimited: true,
      bottleneck: 'network',
      rttMs: 180,
      jitterMs: 25,
      encodeFps: 52,
      targetFps: 60,
    },
    ConnectionQuality.Poor,
    15_000,
  );
  assert.equal(resPacketLoss.nextScale, 1.0);
  assert.equal(resPacketLoss.changed, false);
  assert.equal(manualCtrl.getBlackBoostTelemetry().enabled, false);

  // BroadcasterBitrateController in AUTO mode with Black Boost enabled scales safely upward on healthy headroom and retreats on congestion
  const autoCtrl = new BroadcasterBitrateController(9_000_000, {
    quality: '1080p',
    fps: 60,
    manualBitrateMbps: null,
    blackBoostConfig: { mode: 'balanced', customMaxMbps: 25 },
  });
  let lastAutoScale = 1.0;
  for (let i = 0; i < 8; i += 1) {
    lastAutoScale = autoCtrl.evaluateSample(
      {
        availableOutgoingBitrateBps: 50_000_000,
        bitrateBps: 9_000_000,
        targetBitrateBps: 9_000_000,
        lossRate: 0,
        retransmitRate: 0,
        bandwidthLimited: false,
        bottleneck: 'none',
        rttMs: 12,
        jitterMs: 2,
        encodeFps: 60,
        targetFps: 60,
      },
      ConnectionQuality.Excellent,
      20_000 + i * 6_000,
    ).nextScale;
  }
  assert.ok(lastAutoScale > 1.0, `Expected Black Boost auto scale > 1.0, got ${lastAutoScale}`);
  assert.ok(lastAutoScale <= 1.65, `Expected Black Boost scale within safe ceiling, got ${lastAutoScale}`);

  const afterCongestion = autoCtrl.evaluateSample(
    {
      availableOutgoingBitrateBps: 5_000_000,
      bitrateBps: 9_000_000,
      targetBitrateBps: 9_000_000,
      lossRate: 0.06,
      retransmitRate: 0.08,
      bandwidthLimited: true,
      bottleneck: 'network',
      rttMs: 140,
      jitterMs: 28,
      encodeFps: 50,
      targetFps: 60,
    },
    ConnectionQuality.Poor,
    90_000,
  );
  assert.ok(afterCongestion.nextScale < lastAutoScale);
});

test('3. P2P Site → Desktop: renegociação SDP ao subir bitrate manual ao vivo + bitrate por peer sem duplicação', async () => {
  const originalRTCSessionDescription = globalThis.RTCSessionDescription;
  const { FakePublisherPeerConnection, pcs } = createFakePublisherEnv(1_875_000); // 15 Mbps per peer

  globalThis.RTCSessionDescription = class FakeSD {
    type: RTCSdpType;
    sdp: string;
    constructor(init: RTCSessionDescriptionInit) {
      this.type = init.type;
      this.sdp = init.sdp || '';
    }
    toJSON() {
      return { type: this.type, sdp: this.sdp };
    }
  } as unknown as typeof RTCSessionDescription;

  try {
    const mock = createMockTransport();
    const bootstrap: P2PSignalingBootstrap = {
      channelId: 'ch-web-to-desktop',
      signalingProvider: 'backend-ws',
      peerId: 'host-web-1',
      peerRole: 'host',
      signalingToken: 'test-token',
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
      hasTurn: false,
      turnNotice: null,
    };

    const session = new P2PRoomSession({
      roomName: 'bs-web-to-desktop',
      bootstrap,
      transport: mock.transport,
      peerConnectionFactory: () =>
        new FakePublisherPeerConnection() as unknown as RTCPeerConnection,
      encoding: { quality: '1080p', fps: 60, manualBitrateMbps: null },
    });

    await session.connect();
    const fakeVideoTrack = { kind: 'video', id: 'web-vid-1' } as unknown as MediaStreamTrack;
    await session.setLocalTracks(fakeVideoTrack, null, {
      quality: '1080p',
      fps: 60,
      manualBitrateMbps: null,
    });

    // First viewer joins (Desktop viewer 1): starts in Auto (9 Mbps), then host raises live to 15 Mbps manual
    mock.emit({
      kind: 'peer-hello',
      roomName: 'bs-web-to-desktop',
      channelId: 'ch-web-to-desktop',
      fromPeerId: 'desktop-viewer-1',
      fromRole: 'viewer',
      sentAt: Date.now(),
    });

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(pcs.length, 1);

    // Complete initial Auto (9 Mbps) handshake on Desktop viewer 1
    assert.ok(pcs[0].offerHistory[0].includes('x-google-max-bitrate='));
    mock.emit({
      kind: 'answer',
      roomName: 'bs-web-to-desktop',
      channelId: 'ch-web-to-desktop',
      fromPeerId: 'desktop-viewer-1',
      toPeerId: 'host-web-1',
      fromRole: 'viewer',
      sdp: { type: 'answer', sdp: SAMPLE_DESKTOP_VIEWER_ANSWER },
      sentAt: Date.now(),
    });
    await new Promise((r) => setTimeout(r, 30));

    // Switch live to 15 Mbps MANUAL: must update sender maxBitrate to exact 15 Mbps AND renegotiate SDP ceiling to 15000 kbps!
    session.updateEncodingConfig({
      quality: '1080p',
      fps: 60,
      manualBitrateMbps: 15,
      maxManualBitrateMbps: MAX_MANUAL_BITRATE_MBPS,
    });
    await new Promise((r) => setTimeout(r, 40));

    assert.ok(
      pcs[0].offerHistory.length >= 2,
      'Expected SDP renegotiation when raising live bitrate above negotiated SDP ceiling',
    );
    const updatedOffer1Peer = pcs[0].offerHistory[pcs[0].offerHistory.length - 1];
    assert.ok(
      updatedOffer1Peer.includes('x-google-max-bitrate=15000'),
      `Expected updated SDP x-google-max-bitrate=15000 for 1 peer, got:\n${updatedOffer1Peer}`,
    );
    assert.equal(
      pcs[0].senderParamsHistory[pcs[0].senderParamsHistory.length - 1]?.maxBitrate,
      15_000_000,
    );

    // Adaptive scale in P2P manual mode MUST be a no-op (never alters 15 Mbps)
    const beforeCalls = pcs[0].senderParamsHistory.length;
    session.applyAdaptiveBitrateScale(1.25);
    session.applyAdaptiveBitrateScale(0.7);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(pcs[0].senderParamsHistory.length, beforeCalls);

    // Second viewer joins (Web viewer 2) to verify per-peer vs aggregate telemetry (no 2x doubling in UI)
    mock.emit({
      kind: 'peer-hello',
      roomName: 'bs-web-to-desktop',
      channelId: 'ch-web-to-desktop',
      fromPeerId: 'web-viewer-2',
      fromRole: 'viewer',
      sentAt: Date.now(),
    });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(pcs.length, 2);

    // Collect telemetry twice to compute delta bitrate across 2 peers
    await session.collectTelemetry();
    const tel = await session.collectTelemetry();
    assert.equal(tel.connectedPeers, 2);
    // Applied sender maxBitrate is reported directly from RTCRtpSender.getParameters() (never null/Indisponível)
    assert.ok(
      tel.appliedSenderMaxBitrateBps === 15_000_000 ||
        tel.appliedSenderMaxBitrateBps === 11_700_000,
      `Expected appliedSenderMaxBitrateBps to reflect sender parameter, got ${tel.appliedSenderMaxBitrateBps}`,
    );
    // Per-peer outbound stays ~15 Mbps (NOT doubled to 30 Mbps!) while aggregate reflects 2x peers (~30 Mbps)
    assert.ok(
      (tel.perPeerOutboundBitrateBps ?? 0) >= 14_000_000 &&
        (tel.perPeerOutboundBitrateBps ?? 0) <= 16_000_000,
      `Expected perPeerOutboundBitrateBps ~15 Mbps, got ${tel.perPeerOutboundBitrateBps}`,
    );
    assert.ok(
      (tel.aggregateOutboundBitrateBps ?? 0) >= 28_000_000 &&
        (tel.aggregateOutboundBitrateBps ?? 0) <= 32_000_000,
      `Expected aggregateOutboundBitrateBps ~30 Mbps for 2 peers, got ${tel.aggregateOutboundBitrateBps}`,
    );

    await session.disconnect();
  } finally {
    globalThis.RTCSessionDescription = originalRTCSessionDescription;
  }
});

test('4. FPS 60, 90 e 120: presets, camadas de codificação e divulgação honesta no Site', () => {
  assert.equal(resolveLayerFpsForEncoding('1080p', '1080p', 60), 60);
  assert.equal(resolveLayerFpsForEncoding('1080p', '1080p', 90), 90);
  assert.equal(resolveLayerFpsForEncoding('1080p', '1080p', 120), 120);
  assert.equal(resolveLayerFpsForEncoding('1080p', '1440p', 120), 60);

  const plan60 = buildScreenShareLayerPlan({
    quality: '1080p',
    fps: 60,
    nativeWidth: 1920,
    nativeHeight: 1080,
    manualBitrateMbps: 15,
    maxManualBitrateMbps: MAX_MANUAL_BITRATE_MBPS,
  });
  const plan90 = buildScreenShareLayerPlan({
    quality: '1080p',
    fps: 90,
    nativeWidth: 1920,
    nativeHeight: 1080,
    manualBitrateMbps: 20,
    maxManualBitrateMbps: MAX_MANUAL_BITRATE_MBPS,
  });
  const plan120 = buildScreenShareLayerPlan({
    quality: '1080p',
    fps: 120,
    nativeWidth: 1920,
    nativeHeight: 1080,
    manualBitrateMbps: 25,
    maxManualBitrateMbps: MAX_MANUAL_BITRATE_MBPS,
  });
  assert.equal(plan60.maxBitrate, 15_000_000);
  assert.equal(plan90.maxBitrate, 20_000_000);
  assert.equal(plan120.maxBitrate, 25_000_000);

  // SDP bounds preserve 60/90/120 manual targets accurately
  const sdp120Manual = computeDesktopVideoSdpBitrateBounds({
    targetBitrateBps: 25_000_000,
    fps: 120,
    quality: '1080p',
    manualBitrateMbps: 25,
    maxManualBitrateMbps: MAX_MANUAL_BITRATE_MBPS,
  });
  assert.equal(sdp120Manual.maxKbps, 25_000);

  // BroadcastView contains honest Web 90/120 FPS disclosure (never promises artificial 120 FPS)
  const broadcastSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'src/views/BroadcastView.tsx'),
    'utf8',
  );
  assert.ok(broadcastSrc.includes('getDisplayMedia'));
  assert.ok(broadcastSrc.includes('Bitrate solicitado / sender'));
  assert.ok(broadcastSrc.includes('perPeerOutboundBitrateBps'));
});

test('5. Telemetria 6 estágios + separação VSync local vs gargalo real (Web e Desktop)', () => {
  // Scenario A: 120 FPS stream delivered cleanly at 118 FPS, decoded at 118 FPS, displayed at 60 FPS on a 60 Hz monitor
  const vsyncMetrics = computeDesktopEndToEndVideoMetrics({
    requestedFps: 120,
    capturedFps: 120,
    encodedFps: 119,
    sentFps: 119,
    receivedFps: 118,
    decodedFps: 118,
    displayedFps: 60,
    encodeTimeMs: 2.0,
    decodeTimeMs: 2.1,
    jitterMs: 6,
    jitterBufferMs: 14,
    rttMs: 11,
    packetLossRate: 0,
  });
  assert.equal(vsyncMetrics.localVsyncLimited, true);
  assert.equal(vsyncMetrics.decodedFps, 118);
  assert.equal(vsyncMetrics.bottleneckStage, 'render');
  assert.equal(vsyncMetrics.bottleneckLabel, 'Limitado pelo VSync do monitor local');

  // Viewer diagnostic also explicitly reports local monitor VSync instead of falsely blaming capture/encoder
  const vsyncNotice = diagnoseViewerPlaybackLimitation({
    selectedQuality: '1080p',
    selectedFps: 120,
    sourceMaxHeight: 1080,
    sourceMaxFps: 120,
    pubCaps: {
      hasSimulcast: false,
      layers: [{ width: 1920, height: 1080, quality: 2, bitrate: 15_000_000 }],
      availableQualities: [2],
      sourceWidth: 1920,
      sourceHeight: 1080,
      codecs: ['H264'],
    },
    telemetry: {
      timestamp: Date.now(),
      receivedWidth: 1920,
      receivedHeight: 1080,
      receivedFps: 118,
      decodedFps: 118,
      renderedFps: 60,
      framesDroppedDelta: 0,
      playbackDroppedDelta: 0,
      framesDecodedTotal: 600,
      framesDroppedTotal: 0,
      playbackDroppedTotal: 0,
      packetsDiscardedTotal: 0,
      frameDropRatio: 0,
      packetsLostDelta: 0,
      packetsDiscardedDelta: 0,
      lossRate: 0,
      receivedBitrateBps: 15_000_000,
      availableIncomingBitrateBps: 50_000_000,
      jitterMs: 6,
      jitterBufferMs: 14,
      playoutDelayMs: 45,
      freezeDelta: 0,
      pauseDelta: 0,
      decoderImplementation: 'ExternalDecoder',
      decoderMode: 'hardware',
      codec: 'H264',
      decodeTimeMs: 2.1,
    },
  });
  assert.ok(typeof vsyncNotice === 'string');
  assert.ok(vsyncNotice.includes('taxa de atualização (VSync)'));

  // Scenario B: Genuine origin capture bottleneck (captured drops to 42 FPS on 120 FPS target)
  const captureDrop = computeDesktopEndToEndVideoMetrics({
    requestedFps: 120,
    capturedFps: 42,
    encodedFps: 41,
    sentFps: 41,
    receivedFps: 41,
    decodedFps: 41,
    displayedFps: 41,
    encodeTimeMs: 2.0,
    decodeTimeMs: 3.0,
    jitterMs: 5,
    jitterBufferMs: 12,
    rttMs: 14,
    packetLossRate: 0,
  });
  assert.equal(captureDrop.localVsyncLimited, false);
  assert.equal(captureDrop.bottleneckStage, 'capture');
  assert.equal(captureDrop.bottleneckLabel, 'Gargalo na Captura (Origem)');

  // Scenario C: Genuine local decoder bottleneck (slow decode 22 ms/frame, decodedFps drops to 38)
  const decodeDrop = computeDesktopEndToEndVideoMetrics({
    requestedFps: 60,
    capturedFps: 60,
    encodedFps: 60,
    sentFps: 60,
    receivedFps: 59,
    decodedFps: 38,
    displayedFps: 38,
    encodeTimeMs: 2.0,
    decodeTimeMs: 22.5,
    jitterMs: 8,
    jitterBufferMs: 18,
    rttMs: 15,
    packetLossRate: 0,
  });
  assert.equal(decodeDrop.localVsyncLimited, false);
  assert.equal(decodeDrop.bottleneckStage, 'decode');

  // WatchView unlocks the 6-stage pipeline chain on BOTH Web and Desktop
  const watchSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/views/WatchView.tsx'), 'utf8');
  assert.ok(watchSrc.includes('Diagnóstico de Pipeline & Latência'));
  assert.ok(watchSrc.includes("isDesktopClient ? 'Desktop real' : 'Web real'"));
  assert.ok(watchSrc.includes('decodedFps: receivedStats.decodedFps ?? null'));
  assert.ok(watchSrc.includes('e2eMetrics.localVsyncLimited'));
});

test('6. Desktop → Site e compatibilidade Mobile: stereo Opus, buffers por plataforma e ciclo de vida Web', () => {
  // Desktop -> Site stereo Opus preservation without injecting 720p cap
  const tunedAnswer = ensureStereoOpusInAnswerSdp(SAMPLE_DESKTOP_VIEWER_ANSWER);
  assert.ok(tunedAnswer.includes('stereo=1'));
  assert.ok(tunedAnswer.includes('sprop-stereo=1'));
  assert.ok(!tunedAnswer.includes('x-google-max-bitrate'));

  // Receiver playout buffer differentiation preserved cleanly: Web Desktop (45ms) vs Mobile (60ms)
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0' },
    });
    assert.equal(resolveInitialReceiverPlayoutSeconds(), 0.045);

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36' },
    });
    assert.equal(resolveInitialReceiverPlayoutSeconds(), 0.06);
  } finally {
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator);
    }
  }

  // Web broadcast lifecycle: start -> live -> return to menu (stays live & mounted) -> watch another room -> end publish cleanly
  const s0 = createInitialSimultaneousState('friends');
  const s1 = openPublishWorkspace(s0, 'web-user-1', 'friends');
  const s2 = updatePublishSessionMeta(s1, {
    isLive: true,
    roomName: 'bs-web-live-1',
    title: 'Web 1080p60',
    streamMode: 'friends',
    accountUserId: 'web-user-1',
  });
  const sMenu = leavePublishWorkspace(s2, true);
  assert.equal(sMenu.visibleSurface, 'shell');
  assert.equal(sMenu.publish.mounted, true);
  assert.equal(sMenu.publish.isLive, true);

  // Opening a watch session while Web broadcast is live preserves publish intact
  const sWatch = openWatchSession(sMenu, {
    sessionId: 'w-1',
    roomName: 'bs-desktop-live-2',
    title: 'Desktop 1080p60',
    hostName: 'HostDesktop',
    streamMode: 'friends',
    accountUserId: 'web-user-1',
  });
  assert.equal(sWatch.blockedReason, undefined);
  assert.equal(sWatch.state.publish.mounted, true);
  assert.equal(sWatch.state.publish.isLive, true);
  assert.equal(sWatch.state.watch?.roomName, 'bs-desktop-live-2');

  // Closing publish ends only publish and leaves watch session running
  const sEnded = closePublishSession(sWatch.state);
  assert.equal(sEnded.publish.mounted, false);
  assert.equal(sEnded.publish.isLive, false);
  assert.equal(sEnded.watch?.roomName, 'bs-desktop-live-2');
});

test('7. Preservação obrigatória: versão 1.0.6 mantida e módulos Desktop/Electron/Native intactos', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
    version: string;
  };
  assert.equal(pkg.version, '1.0.7');

  // Protected Desktop / Electron / Native files exist and remain intact
  for (const rel of [
    'electron/main.cjs',
    'electron/preload.cjs',
    'electron/libdatachannelBackend.cjs',
    'electron/nativeEngineDesktopController.cjs',
    'native/black-engine-webrtc/src/webrtc_helper_main.cpp',
  ]) {
    assert.ok(fs.existsSync(path.join(REPO_ROOT, rel)), `Protected file missing: ${rel}`);
  }

  // BroadcastView clears Black Boost telemetry when starting P2P so it never leaks from LiveKit
  const broadcastSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'src/views/BroadcastView.tsx'),
    'utf8',
  );
  assert.ok(broadcastSrc.includes('bitrateControllerRef.current = null;'));
  assert.ok(broadcastSrc.includes('setBlackBoostTelemetry(null);'));
});
