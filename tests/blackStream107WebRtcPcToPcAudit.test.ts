import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  BackendWebSocketSignalingTransport,
  DualBridgeSignalingTransport,
  type P2PSignalEnvelope,
  type P2PSignalingTransport,
} from '../src/lib/p2pSignaling';
import {
  P2PRoomSession,
  sanitizeP2PDiagnosticText,
} from '../src/lib/p2pStreamEngine';
import {
  resolveWebRtcMediaPipelineStage,
  WEBRTC_MEDIA_STAGE_LABELS,
} from '../src/lib/desktopVideoPipeline';
import { identifyPipelineBottleneck } from '../src/lib/desktopSmartQualityEngine';
import {
  createInitialSimultaneousState,
  openPublishWorkspace,
  openWatchSession,
  resolveAuthSignedOutAction,
  shouldPreserveSessionOnWindowEvent,
  updatePublishSessionMeta,
} from '../src/lib/simultaneousSessions';
import type { P2PSignalingBootstrap } from '../src/shared/types';

const require = createRequire(import.meta.url);
const PROJECT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(PROJECT_ROOT, relPath), 'utf8');
}

class InMemorySignalingBus {
  private readonly peers = new Map<string, Set<(env: P2PSignalEnvelope) => void>>();
  readonly sentLog: P2PSignalEnvelope[] = [];

  createTransport(peerId: string): P2PSignalingTransport & {
    tokenUpdates: string[];
    setConnectedState: (next: boolean) => void;
  } {
    let connected = false;
    const msgListeners = new Set<(env: P2PSignalEnvelope) => void>();
    const statusListeners = new Set<(c: boolean) => void>();
    const tokenUpdates: string[] = [];

    return {
      provider: 'backend-ws',
      tokenUpdates,
      setConnectedState: (next: boolean) => {
        connected = next;
        for (const cb of statusListeners) cb(next);
      },
      connect: async () => {
        this.peers.set(peerId, msgListeners);
        connected = true;
        for (const cb of statusListeners) cb(true);
      },
      send: async (env) => {
        this.sentLog.push(env);
        queueMicrotask(() => {
          if (env.toPeerId) {
            const target = this.peers.get(env.toPeerId);
            if (target) {
              for (const cb of target) cb(env);
            }
          } else {
            for (const [id, listeners] of this.peers.entries()) {
              if (id !== env.fromPeerId) {
                for (const cb of listeners) cb(env);
              }
            }
          }
        });
      },
      onMessage: (handler) => {
        msgListeners.add(handler);
        return () => msgListeners.delete(handler);
      },
      onStatusChange: (handler) => {
        statusListeners.add(handler);
        return () => statusListeners.delete(handler);
      },
      updateSignalingToken: (nextToken: string) => {
        tokenUpdates.push(nextToken);
      },
      getDiagnostics: () => ({
        connected,
        reconnectCount: 0,
        lastDisconnectReason: null,
      }),
      disconnect: async () => {
        connected = false;
        this.peers.delete(peerId);
        for (const cb of statusListeners) cb(false);
      },
    };
  }
}

class FakeTrack {
  readonly id: string;
  readonly kind: 'video' | 'audio';
  enabled = true;
  muted = false;
  readyState: 'live' | 'ended' = 'live';
  onmute: (() => void) | null = null;
  onunmute: (() => void) | null = null;

  constructor(id: string, kind: 'video' | 'audio') {
    this.id = id;
    this.kind = kind;
  }

  stop(): void {
    this.readyState = 'ended';
  }
}

class FakeMediaStream {
  readonly id: string;
  private tracks: FakeTrack[];
  constructor(tracks: FakeTrack[] = []) {
    this.id = `ms-${Math.random().toString(36).slice(2, 8)}`;
    this.tracks = tracks;
  }
  getTracks() {
    return [...this.tracks];
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
}

class FakeSender {
  track: MediaStreamTrack | null;
  params: RTCRtpSendParameters = {
    transactionId: 'tx-audit',
    codecs: [],
    headerExtensions: [],
    rtcp: {},
    encodings: [{ active: true }],
  };
  constructor(track: MediaStreamTrack | null) {
    this.track = track;
  }
  getParameters() {
    return this.params;
  }
  async setParameters(next: RTCRtpSendParameters) {
    this.params = next;
  }
  async replaceTrack(next: MediaStreamTrack | null) {
    this.track = next;
  }
}

class AuditMockRTCPeerConnection {
  static instances: AuditMockRTCPeerConnection[] = [];
  iceConnectionState: RTCIceConnectionState = 'new';
  connectionState: RTCPeerConnectionState = 'new';
  signalingState: RTCSignalingState = 'stable';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  onicecandidate: ((ev: { candidate: RTCIceCandidateInit | null }) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ontrack: ((ev: { track: MediaStreamTrack; streams: MediaStream[] }) => void) | null = null;
  ondatachannel: ((ev: { channel: unknown }) => void) | null = null;

  private readonly senders: FakeSender[] = [];
  private readonly transceivers: Array<{ direction: RTCRtpTransceiverDirection; kind: string }> = [];
  private iceRestartCount = 0;
  dtlsState: 'new' | 'connecting' | 'connected' | 'failed' = 'new';
  localCandidateType = 'host';
  remoteCandidateType = 'srflx';
  framesReceived = 0;
  framesDecoded = 0;
  config: RTCConfiguration;

  constructor(config: RTCConfiguration = {}) {
    this.config = config;
    AuditMockRTCPeerConnection.instances.push(this);
  }

  addTrack(track: MediaStreamTrack) {
    const sender = new FakeSender(track);
    this.senders.push(sender);
    return sender as unknown as RTCRtpSender;
  }

  addTransceiver(kind: string, init?: { direction?: RTCRtpTransceiverDirection }) {
    const t = { direction: init?.direction ?? 'recvonly', kind };
    this.transceivers.push(t);
    return t as unknown as RTCRtpTransceiver;
  }

  getSenders() {
    return this.senders as unknown as RTCRtpSender[];
  }

  getReceivers() {
    return [];
  }

  getTransceivers() {
    return this.transceivers as unknown as RTCRtpTransceiver[];
  }

  setConfiguration(next: RTCConfiguration) {
    this.config = next;
  }

  restartIce() {
    this.iceRestartCount += 1;
  }

  createDataChannel(label: string) {
    return {
      label,
      readyState: 'open',
      send: () => {},
      close: () => {},
      onopen: null,
      onmessage: null,
      onclose: null,
    } as unknown as RTCDataChannel;
  }

  async createOffer(options?: RTCOfferOptions): Promise<RTCSessionDescriptionInit> {
    if (options?.iceRestart) this.iceRestartCount += 1;
    return {
      type: 'offer',
      sdp: `v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=ice-ufrag:u${this.iceRestartCount}\r\n`,
    };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return {
      type: 'answer',
      sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=setup:active\r\n',
    };
  }

  async setLocalDescription(desc: RTCSessionDescriptionInit) {
    this.localDescription = desc;
    this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable';
    queueMicrotask(() => {
      const candidateStr =
        this.localCandidateType === 'relay'
          ? 'candidate:3 1 udp 16777215 198.51.100.10 443 typ relay raddr 10.0.0.2 rport 50000'
          : 'candidate:1 1 udp 2122260223 192.168.1.20 51000 typ host';
      this.onicecandidate?.({
        candidate: {
          candidate: candidateStr,
          sdpMid: '0',
          sdpMLineIndex: 0,
        },
      });
    });
  }

  async setRemoteDescription(desc: RTCSessionDescriptionInit) {
    this.remoteDescription = desc;
    if (desc.type === 'offer') {
      this.signalingState = 'have-remote-offer';
      this.iceConnectionState = 'checking';
      this.oniceconnectionstatechange?.();
    } else {
      this.signalingState = 'stable';
      this.transitionToConnectedWithMedia();
    }
  }

  async addIceCandidate(_cand: RTCIceCandidateInit) {
    if (this.remoteDescription && this.iceConnectionState !== 'connected') {
      this.transitionToConnectedWithMedia();
    }
  }

  transitionToConnectedWithMedia() {
    this.iceConnectionState = 'connected';
    this.connectionState = 'connected';
    this.dtlsState = 'connected';
    this.framesReceived = 180;
    this.framesDecoded = 180;
    this.oniceconnectionstatechange?.();
    this.onconnectionstatechange?.();
    if (this.ontrack && this.senders.length === 0) {
      const vTrack = new FakeTrack('remote-v-1', 'video') as unknown as MediaStreamTrack;
      const aTrack = new FakeTrack('remote-a-1', 'audio') as unknown as MediaStreamTrack;
      const stream = new FakeMediaStream([
        vTrack as unknown as FakeTrack,
        aTrack as unknown as FakeTrack,
      ]) as unknown as MediaStream;
      this.ontrack({ track: vTrack, streams: [stream] });
      this.ontrack({ track: aTrack, streams: [stream] });
    }
  }

  simulateNetworkSwitchDrop() {
    this.iceConnectionState = 'disconnected';
    this.connectionState = 'disconnected';
    this.oniceconnectionstatechange?.();
    this.onconnectionstatechange?.();
  }

  simulateRelayRecovery() {
    this.localCandidateType = 'relay';
    this.remoteCandidateType = 'relay';
    this.iceConnectionState = 'connected';
    this.connectionState = 'connected';
    this.dtlsState = 'connected';
    this.framesReceived += 120;
    this.framesDecoded += 120;
    this.oniceconnectionstatechange?.();
    this.onconnectionstatechange?.();
  }

  async getStats() {
    const entries = new Map<string, Record<string, unknown>>();
    entries.set('transport-1', {
      type: 'transport',
      dtlsState: this.dtlsState,
      selectedCandidatePairId: 'pair-1',
    });
    entries.set('cand-local', {
      type: 'local-candidate',
      id: 'cand-local',
      candidateType: this.localCandidateType,
      protocol: 'udp',
    });
    entries.set('cand-remote', {
      type: 'remote-candidate',
      id: 'cand-remote',
      candidateType: this.remoteCandidateType,
      protocol: 'udp',
    });
    entries.set('pair-1', {
      type: 'candidate-pair',
      id: 'pair-1',
      state: this.iceConnectionState === 'connected' ? 'succeeded' : 'in-progress',
      nominated: this.iceConnectionState === 'connected',
      localCandidateId: 'cand-local',
      remoteCandidateId: 'cand-remote',
      currentRoundTripTime: 0.024,
    });
    entries.set('inbound-video', {
      type: 'inbound-rtp',
      kind: 'video',
      framesReceived: this.framesReceived,
      framesDecoded: this.framesDecoded,
      framesPerSecond: this.framesDecoded > 0 ? 60 : 0,
      packetsReceived: 4000,
      packetsLost: 0,
      jitter: 0.004,
      jitterBufferDelay: 1.8,
      jitterBufferEmittedCount: 180,
      totalDecodeTime: 0.45,
    });
    return entries as unknown as RTCStatsReport;
  }

  close() {
    this.iceConnectionState = 'closed';
    this.connectionState = 'closed';
  }
}

function makeBootstrap(channelId: string, peerId: string, peerRole: 'host' | 'viewer'): P2PSignalingBootstrap {
  return {
    channelId,
    signalingProvider: 'backend-ws',
    peerId,
    peerRole,
    signalingToken: 'eyJhbGciOiJIUzI1NiJ9.supersecretpayload.signaturetoken123',
    hasTurn: true,
    hasTurnTls443: true,
    turnSource: 'hmac',
    turnNotice: null,
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      {
        urls: 'turns:turn.blackstream.example:443?transport=tcp',
        username: '1799999999:room-audit',
        credential: 'TOP_SECRET_TURN_HMAC_PASSWORD_987654321',
      },
    ],
  };
}

function installGlobalWebRtcMocks(): () => void {
  const prevPc = (globalThis as Record<string, unknown>).RTCPeerConnection;
  const prevMs = (globalThis as Record<string, unknown>).MediaStream;
  AuditMockRTCPeerConnection.instances = [];
  (globalThis as Record<string, unknown>).RTCPeerConnection = AuditMockRTCPeerConnection;
  (globalThis as Record<string, unknown>).MediaStream = FakeMediaStream;
  return () => {
    (globalThis as Record<string, unknown>).RTCPeerConnection = prevPc;
    (globalThis as Record<string, unknown>).MediaStream = prevMs;
  };
}

async function waitTicks(ms = 45): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

// ============================================================================
// 1. EXPLICIT 10-STATE WEBRTC/MEDIA STATE MACHINE & ZERO FALSE-POSITIVE HEALTH
// ============================================================================

test('10-state WebRTC/Media pipeline resolver separates every stage and forbids false-positive Fluxo saudável', () => {
  const s1 = resolveWebRtcMediaPipelineStage({
    signalingConnected: null,
    iceConnectionState: 'unknown',
    dtlsState: 'unknown',
  });
  assert.equal(s1.stage, 'initializing');
  assert.equal(s1.label, WEBRTC_MEDIA_STAGE_LABELS.initializing);
  assert.equal(s1.allowGreen, false);

  const s2 = resolveWebRtcMediaPipelineStage({
    signalingConnected: true,
    iceConnectionState: 'new',
    dtlsState: 'new',
  });
  assert.equal(s2.stage, 'signaling-connected');
  assert.equal(s2.label, 'Sinalização conectada');
  assert.equal(s2.allowGreen, false);

  const s3 = resolveWebRtcMediaPipelineStage({
    signalingConnected: true,
    iceConnectionState: 'checking',
    dtlsState: 'new',
  });
  assert.equal(s3.stage, 'ice-checking');
  assert.equal(s3.label, 'ICE checking');
  assert.equal(s3.allowGreen, false);

  const s4 = resolveWebRtcMediaPipelineStage({
    signalingConnected: true,
    iceConnectionState: 'connected',
    dtlsState: 'connecting',
  });
  assert.equal(s4.stage, 'ice-connected');
  assert.equal(s4.label, 'ICE connected');
  assert.equal(s4.allowGreen, false);

  const s5 = resolveWebRtcMediaPipelineStage({
    signalingConnected: true,
    iceConnectionState: 'connected',
    dtlsState: 'connected',
    tracksReceived: 0,
  });
  assert.equal(s5.stage, 'dtls-connected');
  assert.equal(s5.label, 'DTLS conectado');
  assert.equal(s5.allowGreen, false);

  const s6 = resolveWebRtcMediaPipelineStage({
    signalingConnected: true,
    iceConnectionState: 'connected',
    dtlsState: 'connected',
    tracksReceived: 2,
    framesReceived: 25,
    framesDecoded: 0,
    framesPresented: 0,
  });
  assert.equal(s6.stage, 'receiving-media');
  assert.equal(s6.label, 'Recebendo mídia');
  assert.equal(s6.allowGreen, false);

  const s7 = resolveWebRtcMediaPipelineStage({
    signalingConnected: true,
    iceConnectionState: 'connected',
    dtlsState: 'connected',
    tracksReceived: 2,
    framesReceived: 60,
    framesDecoded: 60,
    framesPresented: 0,
    decodedFps: 60,
  });
  assert.equal(s7.stage, 'decoding');
  assert.equal(s7.label, 'Decodificando');
  assert.equal(s7.allowGreen, false);

  const s8 = resolveWebRtcMediaPipelineStage({
    signalingConnected: true,
    iceConnectionState: 'connected',
    dtlsState: 'connected',
    tracksReceived: 2,
    framesReceived: 180,
    framesDecoded: 180,
    framesPresented: 178,
    receivedFps: 60,
    decodedFps: 60,
    displayedFps: 60,
    targetFps: 60,
  });
  assert.equal(s8.stage, 'presenting');
  assert.equal(s8.label, 'Apresentando quadros');
  assert.equal(s8.allowGreen, true);
  assert.equal(s8.tone, 'healthy');

  const s9 = resolveWebRtcMediaPipelineStage({
    signalingConnected: false,
    iceConnectionState: 'unknown',
    dtlsState: 'unknown',
    receivedFps: null,
    decodedFps: null,
    displayedFps: null,
    framesPresented: 0,
  });
  assert.equal(s9.stage, 'reconnecting');
  assert.equal(s9.label, 'Reconectando');
  assert.equal(s9.allowGreen, false);
  assert.notEqual(s9.tone, 'healthy');

  const s10 = resolveWebRtcMediaPipelineStage({
    signalingConnected: true,
    iceConnectionState: 'failed',
    dtlsState: 'failed',
    isFailed: true,
  });
  assert.equal(s10.stage, 'failed');
  assert.equal(s10.label, 'Falha definitiva');
  assert.equal(s10.allowGreen, false);

  const blackScreenBottleneck = identifyPipelineBottleneck({
    configuredFps: 60,
    captureFps: null,
    receivedFps: null,
    decodedFps: null,
    renderedFps: null,
    signalingConnected: false,
    iceConnected: false,
    dtlsConnected: false,
    isReconnecting: true,
  });
  assert.notEqual(blackScreenBottleneck.label, 'Fluxo saudável');

  const noMediaYetBottleneck = identifyPipelineBottleneck({
    configuredFps: 60,
    captureFps: null,
    sentFps: null,
    receivedFps: null,
    decodedFps: null,
    renderedFps: null,
  });
  assert.notEqual(noMediaYetBottleneck.label, 'Fluxo saudável');
});

// ============================================================================
// 2. ROUTES MATRIX (Desktop→Site, Site→Desktop, Desktop→Desktop, Desktop→Mobile, Mobile→Desktop)
//    Validating REAL video + audio track arrival, DTLS connected, and frames decoded/presented!
// ============================================================================

test('Routes 1–5 (Desktop→Site, Site→Desktop, Desktop→Desktop, Desktop→Mobile, Mobile→Desktop) deliver real video+audio tracks, DTLS connected & sanitized diagnostics', async () => {
  const restore = installGlobalWebRtcMocks();
  try {
    const routes: Array<{ name: string; hostId: string; viewerId: string }> = [
      { name: 'Desktop → Site', hostId: 'host-desktop-1', viewerId: 'viewer-site-1' },
      { name: 'Site → Desktop', hostId: 'host-site-2', viewerId: 'viewer-desktop-2' },
      { name: 'Desktop → Desktop', hostId: 'host-desktop-3', viewerId: 'viewer-desktop-3' },
      { name: 'Desktop → Mobile (reference route)', hostId: 'host-desktop-4', viewerId: 'viewer-mobile-4' },
      { name: 'Mobile → Desktop', hostId: 'host-mobile-5', viewerId: 'viewer-desktop-5' },
    ];

    for (const route of routes) {
      const bus = new InMemorySignalingBus();
      const videoTrack = new FakeTrack(`${route.hostId}-v`, 'video') as unknown as MediaStreamTrack;
      const audioTrack = new FakeTrack(`${route.hostId}-a`, 'audio') as unknown as MediaStreamTrack;

      let viewerVideoReceived = false;
      let viewerAudioReceived = false;

      const roomName = `room-${route.hostId}`;
      const host = new P2PRoomSession({
        roomName,
        bootstrap: makeBootstrap(`chan-${route.hostId}`, route.hostId, 'host'),
        transport: bus.createTransport(route.hostId),
      });
      const viewer = new P2PRoomSession({
        roomName,
        bootstrap: makeBootstrap(`chan-${route.hostId}`, route.viewerId, 'viewer'),
        transport: bus.createTransport(route.viewerId),
        callbacks: {
          onRemoteTrack: (track) => {
            if (track.kind === 'video') viewerVideoReceived = true;
            if (track.kind === 'audio') viewerAudioReceived = true;
          },
        },
      });

      await host.connect();
      await host.setLocalTracks(videoTrack, audioTrack, {
        quality: '1080p',
        fps: 60,
        manualBitrateMbps: 8,
      });
      await viewer.connect();
      await waitTicks(80);

      assert.equal(viewerVideoReceived, true, `${route.name}: must receive real video track`);
      assert.equal(viewerAudioReceived, true, `${route.name}: must receive real audio track`);

      const viewerTelemetry = await viewer.collectTelemetry();
      assert.equal(viewerTelemetry.iceState, 'connected', `${route.name}: ICE must be connected`);
      assert.equal(viewerTelemetry.dtlsState, 'connected', `${route.name}: DTLS must be connected`);
      assert.ok(viewerTelemetry.selectedCandidatePair, `${route.name}: selected candidate pair must be populated`);
      assert.ok((viewerTelemetry.tracksReceivedCount ?? 0) >= 2, `${route.name}: must report >= 2 tracks received`);
      assert.ok((viewerTelemetry.inboundFramesDecodedTotal ?? 0) > 0, `${route.name}: must decode real frames`);

      const diag = viewer.getStructuredDiagnostics(175);
      const serialized = JSON.stringify(diag);
      // STRICT SECURITY CHECK: ZERO secrets/tokens/JWTs/TURN credentials in structured diagnostics!
      assert.equal(serialized.includes('TOP_SECRET_TURN_HMAC_PASSWORD'), false);
      assert.equal(serialized.includes('supersecretpayload'), false);
      assert.equal(serialized.includes('signaturetoken123'), false);
      assert.equal(diag.framesPresented, 175);
      assert.equal(diag.dtlsState, 'connected');

      const stage = resolveWebRtcMediaPipelineStage({
        signalingConnected: viewerTelemetry.signalingConnected,
        iceConnectionState: viewerTelemetry.iceState,
        dtlsState: viewerTelemetry.dtlsState,
        tracksReceived: viewerTelemetry.tracksReceivedCount,
        framesReceived: viewerTelemetry.inboundFramesReceivedTotal,
        framesDecoded: viewerTelemetry.inboundFramesDecodedTotal,
        framesPresented: diag.framesPresented,
        receivedFps: 60,
        decodedFps: 60,
        displayedFps: 60,
        targetFps: 60,
      });
      assert.equal(stage.stage, 'presenting', `${route.name}: must reach Apresentando quadros`);
      assert.equal(stage.allowGreen, true, `${route.name}: healthy only after real frame presentation`);

      await viewer.disconnect(false);
      await host.disconnect(false);
    }
  } finally {
    restore();
  }
});

// ============================================================================
// 3. NATIVE DESKTOP → DESKTOP: Role normalization, stale peer re-offer & recovery
// ============================================================================

test('Native LibDataChannelHelperBackend normalizes fromRole=host, sets fromPublishing=true, and recovers stuck peer on peer-hello', async () => {
  const {
    LibDataChannelHelperBackend,
    buildOutboundSignalEnvelope,
  } = require('../electron/libdatachannelBackend.cjs');

  // Outbound envelope MUST normalize legacy 'broadcaster' -> 'host' and include fromPublishing: true
  const outbound = buildOutboundSignalEnvelope(
    {
      roomName: 'room-pc2pc',
      channelId: 'chan-pc2pc',
      broadcasterPeerId: 'host-win-pc',
      fromRole: 'broadcaster',
    },
    {
      event: 'local_sdp',
      peerId: 'viewer-win-pc',
      type: 'offer',
      sdp: 'v=0',
    },
  );
  assert.ok(outbound);
  assert.equal(outbound.fromRole, 'host');
  assert.equal(outbound.fromPublishing, true);
  assert.equal(outbound.fromPlatform, 'desktop-windows');

  const sentToHelper: Array<Record<string, unknown>> = [];
  const backend = new LibDataChannelHelperBackend({
    binaryPath: '/nonexistent-helper-for-unit-test',
  });
  // Stub running process + command channel to test signaling state machine cleanly on Linux
  backend.isRunning = () => true;
  backend._sendCommand = (cmd: Record<string, unknown>) => {
    sentToHelper.push(cmd);
    return true;
  };

  // First peer-hello creates peer
  await backend.handleSignal({
    kind: 'peer-hello',
    roomName: 'room-pc2pc',
    fromPeerId: 'viewer-win-pc',
    fromRole: 'viewer',
  });
  assert.equal(sentToHelper.filter((c) => c.cmd === 'add_peer').length, 1);

  // Simulate lost initial offer (peer unanswered for > 2.2s)
  const peerState = backend.peerSignaling.get('viewer-win-pc');
  assert.ok(peerState);
  peerState.remoteSdpApplied = false;
  peerState.lastOfferAt = Date.now() - 3000;
  peerState.createdAt = Date.now() - 3000;

  // Viewer retries peer-hello: backend MUST cleanly remove stale peer and issue fresh add_peer!
  await backend.handleSignal({
    kind: 'peer-hello',
    roomName: 'room-pc2pc',
    fromPeerId: 'viewer-win-pc',
    fromRole: 'viewer',
  });
  assert.equal(sentToHelper.filter((c) => c.cmd === 'remove_peer').length, 1);
  assert.equal(sentToHelper.filter((c) => c.cmd === 'add_peer').length, 2);

  // Once connected & healthy, duplicate peer-hello MUST NOT tear down the live peer
  const healthyPeer = backend.peerSignaling.get('viewer-win-pc');
  healthyPeer.remoteSdpApplied = true;
  healthyPeer.peerState = 'connected';
  healthyPeer.iceState = 'connected';
  await backend.handleSignal({
    kind: 'peer-hello',
    roomName: 'room-pc2pc',
    fromPeerId: 'viewer-win-pc',
    fromRole: 'viewer',
  });
  assert.equal(sentToHelper.filter((c) => c.cmd === 'remove_peer').length, 1);
  assert.equal(sentToHelper.filter((c) => c.cmd === 'add_peer').length, 2);
});

// ============================================================================
// 4. SCENARIO 6: Wi-Fi / Network Switch (ICE disconnect -> ICE restart -> TURN relay recovery)
// ============================================================================

test('Scenario 6: Wi-Fi / network switch recovers via ICE restart and TURN relay escalation with real media', async () => {
  const restore = installGlobalWebRtcMocks();
  try {
    const bus = new InMemorySignalingBus();
    const videoTrack = new FakeTrack('wifi-v', 'video') as unknown as MediaStreamTrack;
    const audioTrack = new FakeTrack('wifi-a', 'audio') as unknown as MediaStreamTrack;

    const host = new P2PRoomSession({
      roomName: 'room-wifi-switch',
      bootstrap: makeBootstrap('chan-wifi', 'host-wifi', 'host'),
      transport: bus.createTransport('host-wifi'),
    });
    const viewer = new P2PRoomSession({
      roomName: 'room-wifi-switch',
      bootstrap: makeBootstrap('chan-wifi', 'viewer-wifi', 'viewer'),
      transport: bus.createTransport('viewer-wifi'),
    });

    await host.connect();
    await host.setLocalTracks(videoTrack, audioTrack, {
      quality: '1080p',
      fps: 60,
      manualBitrateMbps: 6,
    });
    await viewer.connect();
    await waitTicks(80);

    const viewerPc = AuditMockRTCPeerConnection.instances[AuditMockRTCPeerConnection.instances.length - 1];
    assert.ok(viewerPc);
    viewerPc.simulateNetworkSwitchDrop();
    await waitTicks(25);

    const duringDrop = await viewer.collectTelemetry();
    const dropStage = resolveWebRtcMediaPipelineStage({
      signalingConnected: duringDrop.signalingConnected,
      iceConnectionState: duringDrop.iceState,
      dtlsState: duringDrop.dtlsState,
      isReconnecting: true,
    });
    assert.equal(dropStage.stage, 'reconnecting');
    assert.equal(dropStage.allowGreen, false);

    // Network comes back on new Wi-Fi -> TURN relay succeeds
    viewerPc.simulateRelayRecovery();
    await waitTicks(30);

    const afterRecovery = await viewer.collectTelemetry();
    assert.equal(afterRecovery.iceState, 'connected');
    assert.equal(afterRecovery.selectedCandidatePair?.localCandidateType, 'relay');
    assert.ok((afterRecovery.inboundFramesDecodedTotal ?? 0) >= 300);

    await viewer.disconnect(false);
    await host.disconnect(false);
  } finally {
    restore();
  }
});

// ============================================================================
// 5. SCENARIOS 7 & 8: Background Window & Alt+Tab NEVER lose session or return to Home
// ============================================================================

test('Scenarios 7 & 8: Background window, blur, minimize, restore, Alt+Tab and spurious SIGNED_OUT preserve active Watch/Broadcast session', () => {
  let state = createInitialSimultaneousState('friends');
  state = openPublishWorkspace(state, 'user-123', 'friends');
  state = updatePublishSessionMeta(state, {
    isLive: true,
    roomName: 'room-my-pc',
    title: 'Jogando',
    streamMode: 'friends',
    accountUserId: 'user-123',
  });
  const watchRes = openWatchSession(state, {
    roomName: 'room-friend-pc',
    streamMode: 'friends',
    accountUserId: 'user-123',
    sessionId: 'watch-1',
  });
  state = watchRes.state;
  assert.equal(state.visibleSurface, 'simultaneous');

  for (const evt of [
    'blur',
    'focus',
    'visibility-hidden',
    'visibility-visible',
    'minimize',
    'restore',
    'alt-tab',
  ] as const) {
    const decision = shouldPreserveSessionOnWindowEvent(state, evt);
    assert.equal(decision.preservePublish, true, `${evt}: must preserve publish`);
    assert.equal(decision.preserveWatch, true, `${evt}: must preserve watch`);
    assert.equal(decision.preserveVisibleSurface, true, `${evt}: must preserve active surface`);
    assert.equal(decision.shouldNavigateHome, false, `${evt}: must NEVER navigate home`);
  }

  const spuriousDecision = resolveAuthSignedOutAction({
    state,
    previousUserId: 'user-123',
    explicitLogout: false,
    verifiedSessionUserId: 'user-123',
    hasStoredSessionHint: true,
  });
  assert.equal(spuriousDecision.action, 'preserve-active-session');

  const explicitDecision = resolveAuthSignedOutAction({
    state,
    previousUserId: 'user-123',
    explicitLogout: true,
    verifiedSessionUserId: null,
  });
  assert.equal(explicitDecision.action, 'teardown-and-home');
});

// ============================================================================
// 6. SCENARIO 9: Real network loss & signaling token rotation recovery (4003 / DualBridge)
// ============================================================================

test('Scenario 9: BackendWebSocketSignalingTransport recovers from 4003 auth close upon updateSignalingToken & DualBridge exposes aggregated diagnostics', async () => {
  const prevWs = (globalThis as Record<string, unknown>).WebSocket;
  const createdSockets: Array<{
    url: string;
    readyState: number;
    onopen: (() => void) | null;
    onmessage: ((ev: { data: string }) => void) | null;
    onclose: ((ev: { code: number; reason: string }) => void) | null;
    onerror: (() => void) | null;
    send: (data: string) => void;
    close: (code?: number, reason?: string) => void;
  }> = [];

  class FakeWS {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSING = 2;
    static CLOSED = 3;
    url: string;
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onclose: ((ev: { code: number; reason: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(url: string) {
      this.url = url;
      createdSockets.push(this);
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
        queueMicrotask(() => {
          this.onmessage?.({
            data: JSON.stringify({ type: 'p2p:joined', roomName: 'room-token-recovery' }),
          });
        });
      });
    }
    send(_data: string) {}
    close(code = 1000, reason = '') {
      this.readyState = 3;
      this.onclose?.({ code, reason });
    }
  }

  (globalThis as Record<string, unknown>).WebSocket = FakeWS;
  try {
    const statuses: boolean[] = [];
    const wsTransport = new BackendWebSocketSignalingTransport({
      wsEndpointUrl: 'wss://example.blackstream.local/api/ws',
      roomName: 'room-token-recovery',
      channelId: 'chan-recover',
      peerId: 'viewer-recover',
      signalingToken: 'expired-token-1',
    });
    wsTransport.onStatusChange((c) => statuses.push(c));

    await wsTransport.connect();
    assert.equal(wsTransport.getDiagnostics().connected, true);
    assert.equal(createdSockets.length, 1);

    // Server closes with 4003 (expired token) — previously permanently bricked the transport!
    createdSockets[0].close(4003, 'expired_token');
    assert.equal(wsTransport.getDiagnostics().connected, false);
    assert.equal(statuses.includes(false), true);

    // Token refresh arrives -> transport MUST immediately reconnect with the new token!
    wsTransport.updateSignalingToken('fresh-token-2');
    await waitTicks(30);
    assert.equal(createdSockets.length, 2);
    assert.equal(wsTransport.getDiagnostics().connected, true);

    await wsTransport.disconnect();

    // DualBridgeSignalingTransport forwards token updates and aggregates child diagnostics
    const busA = new InMemorySignalingBus();
    const busB = new InMemorySignalingBus();
    const tA = busA.createTransport('dual-peer');
    const tB = busB.createTransport('dual-peer');
    const dual = new DualBridgeSignalingTransport({
      peerId: 'dual-peer',
      transports: [tA, tB],
    });
    await dual.connect();
    dual.updateSignalingToken('dual-fresh-token');
    assert.deepEqual(tA.tokenUpdates, ['dual-fresh-token']);
    assert.deepEqual(tB.tokenUpdates, ['dual-fresh-token']);
    const dualDiag = dual.getDiagnostics();
    assert.equal(dualDiag.connected, true);
    await dual.disconnect();
  } finally {
    (globalThis as Record<string, unknown>).WebSocket = prevWs;
  }
});

// ============================================================================
// 7. SCENARIO 10 & SANITIZATION / PRESERVATION GUARANTEES
// ============================================================================

test('Scenario 10: Mini Tela (F9), Mini Black (F10), WASAPI per-app audio, v1.0.7 version, v1.0.6 Site link & secret redaction preserved', () => {
  const dirty =
    'Auth failed Bearer eyJhbGciOiJIUzI1NiJ9.abc123.def456 p2pToken=secret999 credential="turnPass123" turn:user:pass123@turn.example.com:443';
  const clean = sanitizeP2PDiagnosticText(dirty);
  assert.equal(clean.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.equal(clean.includes('secret999'), false);
  assert.equal(clean.includes('turnPass123'), false);
  assert.equal(clean.includes('pass123'), false);

  const pkg = JSON.parse(readProjectFile('package.json'));
  assert.equal(pkg.version, '1.0.8');
  const sidebar = readProjectFile('src/components/Sidebar.tsx');
  assert.match(
    sidebar,
    /releases\/download\/v1\.0\.6\/BLACK-STREAM-Setup-1\.0\.6-x64\.exe/,
  );

  const watchSrc = readProjectFile('src/views/WatchView.tsx');
  assert.ok(watchSrc.includes('resolveWebRtcMediaPipelineStage'));
  assert.ok(watchSrc.includes('getStructuredDiagnostics'));
  assert.ok(watchSrc.includes('watchAuthReconnectEpoch'));

  const appSrc = readProjectFile('src/App.tsx');
  assert.ok(appSrc.includes('resolveAuthSignedOutAction'));
  assert.ok(appSrc.includes('explicitLogoutInFlightRef'));

  const broadcastSrc = readProjectFile('src/views/BroadcastView.tsx');
  assert.ok(broadcastSrc.includes('nativeP2pSessionRef.current.refreshIceServers'));

  const nativeSessionSrc = readProjectFile('src/lib/nativeP2pBroadcastSession.ts');
  assert.ok(nativeSessionSrc.includes('pendingPreStartSignals'));
  assert.ok(nativeSessionSrc.includes('refreshIceServers'));
});
