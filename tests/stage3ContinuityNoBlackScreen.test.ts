import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeP2pReconnectBackoffMs,
  DISCREET_BADGE_DELAY_MS,
  MAX_FROZEN_FRAME_HOLD_MS,
  VideoContinuityGuard,
} from '../src/lib/streamContinuity';
import {
  clearDiagnosticsEventHistory,
  getBlackStreamDiagnostics,
  recordStreamLifecycleEvent,
  resolveStreamLifecycleEvents,
} from '../src/lib/diagnosticsRegistry';
import {
  buildViewerUniversalSnapshot,
  diagnoseUniversalViewerDelivery,
} from '../src/lib/blackEngine';
import { P2PRoomSession } from '../src/lib/p2pStreamEngine';
import type { P2PSignalEnvelope, P2PSignalingTransport } from '../src/lib/p2pSignaling';
import type { P2PSignalingBootstrap } from '../src/shared/types';

class MockTrack {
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

class MockSender {
  track: MediaStreamTrack | null;
  private params: RTCRtpSendParameters = {
    transactionId: 'tx-s3',
    codecs: [],
    headerExtensions: [],
    rtcp: {},
    encodings: [{ active: true }],
  };

  constructor(track: MediaStreamTrack | null) {
    this.track = track;
  }

  async replaceTrack(next: MediaStreamTrack | null): Promise<void> {
    this.track = next;
  }

  getParameters(): RTCRtpSendParameters {
    return {
      ...this.params,
      encodings: (this.params.encodings ?? []).map((e) => ({ ...e })),
    };
  }

  async setParameters(params: RTCRtpSendParameters): Promise<void> {
    this.params = {
      ...params,
      encodings: (params.encodings ?? []).map((e) => ({ ...e })),
    };
  }
}

class MockPeerConnection {
  readonly config: RTCConfiguration;
  signalingState: RTCSignalingState = 'stable';
  iceConnectionState: RTCIceConnectionState = 'new';
  connectionState: RTCPeerConnectionState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;

  onicecandidate: ((event: { candidate: RTCIceCandidate | null }) => void) | null = null;
  onnegotiationneeded: (() => void) | null = null;
  ontrack: ((event: { track: MediaStreamTrack }) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;

  readonly senders: MockSender[] = [];
  iceRestartOffersCreated = 0;
  closed = false;
  private offerSeq = 0;
  private deliveredTracks = new Set<string>();

  constructor(config: RTCConfiguration) {
    this.config = config;
  }

  addTrack(track: MediaStreamTrack): RTCRtpSender {
    const sender = new MockSender(track);
    this.senders.push(sender);
    queueMicrotask(() => {
      if (!this.closed) this.onnegotiationneeded?.();
    });
    return sender as unknown as RTCRtpSender;
  }

  removeTrack(sender: RTCRtpSender): void {
    const idx = this.senders.indexOf(sender as unknown as MockSender);
    if (idx >= 0) this.senders.splice(idx, 1);
  }

  getSenders(): RTCRtpSender[] {
    return this.senders as unknown as RTCRtpSender[];
  }

  async createOffer(options?: RTCOfferOptions): Promise<RTCSessionDescriptionInit> {
    this.offerSeq += 1;
    if (options?.iceRestart) {
      this.iceRestartOffersCreated += 1;
    }
    const tracks = this.senders
      .map((s) => (s.track ? `${s.track.kind}:${s.track.id}` : null))
      .filter((x): x is string => Boolean(x));
    return {
      type: 'offer',
      sdp: JSON.stringify({ seq: this.offerSeq, iceRestart: Boolean(options?.iceRestart), tracks }),
    };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return {
      type: 'answer',
      sdp: JSON.stringify({ seq: this.offerSeq + 1, tracks: [] }),
    };
  }

  async setLocalDescription(desc?: RTCSessionDescriptionInit): Promise<void> {
    if (this.closed) return;
    if (!desc) {
      if (this.signalingState === 'have-remote-offer') {
        this.localDescription = await this.createAnswer();
        this.signalingState = 'stable';
      } else {
        this.localDescription = await this.createOffer();
        this.signalingState = 'have-local-offer';
      }
    } else if (desc.type === 'rollback') {
      this.localDescription = null;
      this.signalingState = 'stable';
      return;
    } else {
      this.localDescription = desc;
      this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable';
    }
    if (this.signalingState === 'stable') {
      queueMicrotask(() => this.markConnected());
    }
  }

  async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    if (this.closed) return;
    this.remoteDescription = desc;
    this.signalingState = desc.type === 'offer' ? 'have-remote-offer' : 'stable';
    try {
      const parsed = JSON.parse(desc.sdp || '{}') as { tracks?: string[] };
      for (const spec of parsed.tracks ?? []) {
        if (this.deliveredTracks.has(spec)) continue;
        this.deliveredTracks.add(spec);
        const [kind, id] = spec.split(':') as ['video' | 'audio', string];
        const remoteTrack = new MockTrack(id || `${kind}-r`, kind) as unknown as MediaStreamTrack;
        queueMicrotask(() => {
          if (!this.closed) this.ontrack?.({ track: remoteTrack });
        });
      }
    } catch {
      // ignore
    }
    if (this.signalingState === 'stable') {
      this.markConnected();
    }
  }

  async addIceCandidate(): Promise<void> {
    // no-op
  }

  markConnected(): void {
    if (this.closed) return;
    this.iceConnectionState = 'connected';
    this.connectionState = 'connected';
    this.oniceconnectionstatechange?.();
    this.onconnectionstatechange?.();
  }

  simulateIceState(ice: RTCIceConnectionState, conn: RTCPeerConnectionState): void {
    if (this.closed) return;
    this.iceConnectionState = ice;
    this.connectionState = conn;
    this.oniceconnectionstatechange?.();
    this.onconnectionstatechange?.();
  }

  async getStats(): Promise<RTCStatsReport> {
    return new Map() as unknown as RTCStatsReport;
  }

  close(): void {
    this.closed = true;
    this.iceConnectionState = 'closed';
    this.connectionState = 'closed';
  }
}

class LocalSignalBus {
  private peers = new Map<string, Set<(env: P2PSignalEnvelope) => void>>();

  createTransport(peerId: string): P2PSignalingTransport {
    const listeners = new Set<(env: P2PSignalEnvelope) => void>();
    const statusListeners = new Set<(connected: boolean) => void>();
    let connected = false;
    return {
      provider: 'backend-ws',
      connect: async () => {
        connected = true;
        this.peers.set(peerId, listeners);
        for (const cb of statusListeners) cb(true);
      },
      send: async (env: P2PSignalEnvelope) => {
        if (!connected) return;
        for (const [targetPeerId, targetListeners] of this.peers.entries()) {
          if (targetPeerId === peerId) continue;
          if (env.toPeerId && env.toPeerId !== targetPeerId) continue;
          for (const cb of targetListeners) {
            queueMicrotask(() => cb(env));
          }
        }
      },
      onMessage: (handler) => {
        listeners.add(handler);
        return () => listeners.delete(handler);
      },
      onStatusChange: (handler) => {
        statusListeners.add(handler);
        return () => statusListeners.delete(handler);
      },
      disconnect: async () => {
        connected = false;
        this.peers.delete(peerId);
        for (const cb of statusListeners) cb(false);
        listeners.clear();
        statusListeners.clear();
      },
    };
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000, label = 'cond'): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`);
}

test('Etapa 3: VideoContinuityGuard preserves last valid frame during temporary transitions without black screen and logs exact recovery', () => {
  const guard = new VideoContinuityGuard();
  const t0 = 1_000_000;

  // Before first frame ever renders: honest initial connecting overlay is shown
  const initial = guard.evaluateDisplayState({
    hasLiveVideoTrack: false,
    videoRenderingHealthy: false,
    isSourcePaused: false,
    hostTemporarilyOffline: false,
    isReconnecting: false,
    isPermanentlyEnded: false,
    now: t0,
  });
  assert.equal(initial.keepFrozenFrameVisible, false);
  assert.equal(initial.showFullBlockingOverlay, true);

  // First valid frame rendered -> playback healthy
  assert.equal(guard.markValidFrameRendered(t0 + 500), null);
  assert.equal(guard.hasRenderedValidFrame(), true);

  // Brief TrackUnsubscribed during quality/codec switch (300ms — below discreet badge delay)
  guard.beginInterruption({
    cause: 'track-unsubscribed',
    detail: 'TR_VC_old',
    now: t0 + 1_000,
  });
  const briefState = guard.evaluateDisplayState({
    hasLiveVideoTrack: false,
    videoRenderingHealthy: false,
    isSourcePaused: false,
    hostTemporarilyOffline: false,
    isReconnecting: false,
    isPermanentlyEnded: false,
    now: t0 + 1_300,
  });
  assert.equal(briefState.keepFrozenFrameVisible, true);
  assert.equal(briefState.showFullBlockingOverlay, false, 'Must NOT flash blocking "Aguardando vídeo" overlay');
  assert.equal(briefState.showDiscreetReconnectingBadge, false, 'Micro-glitch <650ms must not flicker badge');
  assert.equal(briefState.inGraceWindow, true);

  // Interruption continues past 650ms -> discreet non-blocking corner badge appears while frozen frame stays visible
  const discreetState = guard.evaluateDisplayState({
    hasLiveVideoTrack: false,
    videoRenderingHealthy: false,
    isSourcePaused: false,
    hostTemporarilyOffline: false,
    isReconnecting: false,
    isPermanentlyEnded: false,
    now: t0 + 1_000 + DISCREET_BADGE_DELAY_MS + 100,
  });
  assert.equal(discreetState.keepFrozenFrameVisible, true);
  assert.equal(discreetState.showFullBlockingOverlay, false);
  assert.equal(discreetState.showDiscreetReconnectingBadge, true);
  assert.equal(discreetState.badgeLabel, 'Ajustando transmissão...');

  // Recovery attempt recorded, then valid live frame returns at +1850ms
  assert.equal(guard.recordRecoveryAttempt(), 1);
  const completed = guard.markValidFrameRendered(t0 + 2_850);
  assert.ok(completed);
  assert.equal(completed.cause, 'track-unsubscribed');
  assert.equal(completed.startedAt, t0 + 1_000);
  assert.equal(completed.recoveryTimeMs, 1_850);
  assert.equal(completed.recoveryAttempts, 1);
  assert.equal(completed.classification, 'temporary-interruption');
  assert.equal(completed.recoverySucceeded, true);

  // Healthy display state immediately restored
  const healthy = guard.evaluateDisplayState({
    hasLiveVideoTrack: true,
    videoRenderingHealthy: true,
    isSourcePaused: false,
    hostTemporarilyOffline: false,
    isReconnecting: false,
    isPermanentlyEnded: false,
    now: t0 + 2_900,
  });
  assert.equal(healthy.keepFrozenFrameVisible, false);
  assert.equal(healthy.showFullBlockingOverlay, false);
  assert.equal(healthy.showDiscreetReconnectingBadge, false);
});

test('Etapa 3: Genuine broadcast termination and hard hold cap IMMEDIATELY release frozen frame (never masks ended stream)', () => {
  const guard = new VideoContinuityGuard();
  const t0 = 2_000_000;
  guard.markValidFrameRendered(t0);

  // Start temporary interruption
  guard.beginInterruption({
    cause: 'host-temporarily-offline',
    detail: 'host-1',
    now: t0 + 1_000,
  });
  guard.recordRecoveryAttempt();
  guard.recordRecoveryAttempt();

  // Within hold cap -> frozen frame preserved with discreet badge
  const during = guard.evaluateDisplayState({
    hasLiveVideoTrack: false,
    videoRenderingHealthy: false,
    isSourcePaused: false,
    hostTemporarilyOffline: true,
    isReconnecting: true,
    isPermanentlyEnded: false,
    now: t0 + 5_000,
  });
  assert.equal(during.keepFrozenFrameVisible, true);
  assert.equal(during.showFullBlockingOverlay, false);
  assert.equal(during.badgeLabel, 'Reconectando transmissor...');

  // Past MAX_FROZEN_FRAME_HOLD_MS (20s) -> releases frozen frame cleanly so user is never stuck with stale image
  const pastCap = guard.evaluateDisplayState({
    hasLiveVideoTrack: false,
    videoRenderingHealthy: false,
    isSourcePaused: false,
    hostTemporarilyOffline: true,
    isReconnecting: true,
    isPermanentlyEnded: false,
    now: t0 + 1_000 + MAX_FROZEN_FRAME_HOLD_MS + 500,
  });
  assert.equal(pastCap.keepFrozenFrameVisible, false);
  assert.equal(pastCap.showFullBlockingOverlay, true);

  // Explicit permanent termination immediately clears frozen frame and classifies as permanent-loss
  const lost = guard.markStreamPermanentlyEnded('host-ended-broadcast', t0 + 25_000);
  assert.equal(lost.classification, 'permanent-loss');
  assert.equal(lost.recoverySucceeded, false);
  assert.equal(lost.recoveryAttempts, 2);
  assert.equal(lost.recoveryTimeMs, 24_000);

  const afterEnd = guard.evaluateDisplayState({
    hasLiveVideoTrack: false,
    videoRenderingHealthy: false,
    isSourcePaused: false,
    hostTemporarilyOffline: false,
    isReconnecting: false,
    isPermanentlyEnded: true,
    now: t0 + 25_100,
  });
  assert.equal(afterEnd.keepFrozenFrameVisible, false);
  assert.equal(afterEnd.showFullBlockingOverlay, true);
  assert.equal(afterEnd.showDiscreetReconnectingBadge, false);
});

test('Etapa 3: P2P already-connected peer prioritizes non-destructive in-place ICE restart BEFORE tearing down to TURN relay', async () => {
  const bus = new LocalSignalBus();
  const hostPcs: MockPeerConnection[] = [];
  const viewerPcs: MockPeerConnection[] = [];
  const viewerStates: string[] = [];

  const baseBootstrap: P2PSignalingBootstrap = {
    channelId: 'chan-s3-inplace',
    peerId: 'host-s3',
    peerRole: 'host',
    signalingProvider: 'backend-ws',
    signalingToken: 'tok-s3',
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'turns:turn.example.com:443?transport=tcp', username: 'u', credential: 'p' },
    ],
    hasTurn: true,
    hasTurnTls443: true,
    turnSource: 'static',
    turnNotice: null,
  };

  const hostSession = new P2PRoomSession({
    roomName: 'room-s3-inplace',
    bootstrap: baseBootstrap,
    transport: bus.createTransport('host-s3'),
    peerConnectionFactory: (cfg) => {
      const pc = new MockPeerConnection(cfg);
      hostPcs.push(pc);
      return pc as unknown as RTCPeerConnection;
    },
  });

  const viewerSession = new P2PRoomSession({
    roomName: 'room-s3-inplace',
    bootstrap: { ...baseBootstrap, peerId: 'viewer-s3', peerRole: 'viewer' },
    transport: bus.createTransport('viewer-s3'),
    peerConnectionFactory: (cfg) => {
      const pc = new MockPeerConnection(cfg);
      viewerPcs.push(pc);
      return pc as unknown as RTCPeerConnection;
    },
    callbacks: {
      onConnectionStateChange: (st) => viewerStates.push(st),
    },
  });

  await hostSession.connect();
  await hostSession.setLocalTracks(
    new MockTrack('vid-s3', 'video') as unknown as MediaStreamTrack,
    new MockTrack('aud-s3', 'audio') as unknown as MediaStreamTrack,
  );
  await viewerSession.connect();

  await waitFor(
    () => hostSession.getConnectedPeerCount() === 1 && viewerSession.getConnectedPeerCount() === 1,
    3000,
    'initial P2P connected',
  );
  assert.equal(hostPcs.length, 1);
  assert.equal(viewerPcs.length, 1);
  const originalHostPc = hostPcs[0];
  const originalViewerPc = viewerPcs[0];

  // 1. Sub-second ICE disconnected flicker recovers before 1200ms hysteresis -> viewer MUST NOT flash 'reconnecting'
  const statesBeforeFlicker = viewerStates.length;
  originalViewerPc.simulateIceState('disconnected', 'disconnected');
  await new Promise((r) => setTimeout(r, 150));
  originalViewerPc.markConnected();
  const statesDuringFlicker = viewerStates.slice(statesBeforeFlicker);
  assert.equal(
    statesDuringFlicker.includes('reconnecting'),
    false,
    'Sub-second ICE flicker on already-connected peer must not flash reconnecting',
  );

  // 2. Mid-stream ICE 'failed' on ALREADY-CONNECTED host peer -> MUST attempt IN-PLACE ICE restart
  // on the EXISTING RTCPeerConnection (NOT destroy and recreate on TURN relay!)
  const restartsBefore = originalHostPc.iceRestartOffersCreated;
  originalHostPc.simulateIceState('failed', 'failed');

  await waitFor(
    () =>
      originalHostPc.iceRestartOffersCreated > restartsBefore &&
      originalHostPc.connectionState === 'connected',
    3000,
    'in-place ICE restart on existing PeerConnection',
  );

  assert.equal(hostPcs.length, 1, 'Host PeerConnection must NOT be torn down when in-place ICE restart succeeds');
  assert.equal(viewerPcs.length, 1, 'Viewer PeerConnection must NOT be torn down when in-place ICE restart succeeds');
  assert.equal(originalHostPc.closed, false);
  assert.equal(originalViewerPc.closed, false);
  assert.equal(viewerSession.getConnectedPeerCount(), 1);

  await Promise.all([hostSession.disconnect(false), viewerSession.disconnect(false)]);
});

test('Etapa 3: Reconnect backoff schedule prevents reconnect storms and diagnostics record full interruption lifecycle + continuity summary', () => {
  // Exponential bounded backoff
  assert.equal(computeP2pReconnectBackoffMs(1), 2_500);
  assert.equal(computeP2pReconnectBackoffMs(2), 5_000);
  assert.equal(computeP2pReconnectBackoffMs(3), 9_000);
  assert.equal(computeP2pReconnectBackoffMs(4), 14_000);
  assert.equal(computeP2pReconnectBackoffMs(10), 14_000);

  // Diagnostics registry records startedAt, recoveryAttempts, durationMs, classification, and recoverySucceeded
  clearDiagnosticsEventHistory();
  const tStart = 3_000_000;
  recordStreamLifecycleEvent({
    role: 'viewer',
    roomName: 'room-diag-s3',
    transport: 'livekit',
    category: 'interruption',
    event: 'video-track-unsubscribed',
    reason: 'remote-video-track-unsubscribed',
    startedAt: tStart,
    timestamp: tStart,
    classification: 'active-recovery',
  });
  resolveStreamLifecycleEvents({
    role: 'viewer',
    roomName: 'room-diag-s3',
    categories: ['interruption'],
    resolvedAt: tStart + 1_450,
    recoveryAttempts: 1,
    classification: 'temporary-interruption',
    recoverySucceeded: true,
  });

  const diagSnap = getBlackStreamDiagnostics();
  const ev = diagSnap.lifecycleEvents.find((e) => e.event === 'video-track-unsubscribed');
  assert.ok(ev);
  assert.equal(ev.startedAt, tStart);
  assert.equal(ev.durationMs, 1_450);
  assert.equal(ev.recoveryAttempts, 1);
  assert.equal(ev.classification, 'temporary-interruption');
  assert.equal(ev.recoverySucceeded, true);

  // Viewer universal snapshot attaches continuity summary cleanly
  const guard = new VideoContinuityGuard();
  guard.markValidFrameRendered(tStart);
  guard.beginInterruption({ cause: 'ice-disconnected', now: tStart + 500 });
  guard.recordRecoveryAttempt();
  guard.markValidFrameRendered(tStart + 1_700);
  const summary = guard.getTelemetrySummary(true, tStart + 1_800);

  const diagnosis = diagnoseUniversalViewerDelivery({
    selectedQuality: '1080p',
    selectedFps: 60,
    sourceMaxHeight: 1080,
    sourceMaxFps: 60,
    originEncodedHeight: 1080,
    originCaptureHeight: 1080,
    originEncodeFps: 60,
    telemetry: null,
  });
  const viewerSnap = buildViewerUniversalSnapshot({
    updatedAt: tStart + 1_800,
    transport: 'p2p',
    roomName: 'room-diag-s3',
    requestedQuality: '1080p',
    targetFps: 60,
    hardware: null,
    telemetry: null,
    network: null,
    diagnosis,
    continuity: summary,
  });
  assert.ok(viewerSnap.continuity);
  assert.equal(viewerSnap.continuity.totalTemporaryInterruptionsRecovered, 1);
  assert.equal(viewerSnap.continuity.totalPermanentLosses, 0);
  assert.equal(viewerSnap.continuity.lastCompletedInterruption?.recoveryTimeMs, 1_200);
  assert.equal(viewerSnap.continuity.lastCompletedInterruption?.recoverySucceeded, true);
});
