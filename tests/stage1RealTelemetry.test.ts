import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBroadcasterUniversalSnapshot,
  buildGpuEncoderIdentityReport,
  buildSixStagePipelineTelemetry,
  buildViewerUniversalSnapshot,
  buildBlackHardwareProfileFromReport,
  estimateSceneComplexity,
  verifyActiveEncoderFromStats,
  diagnoseUniversalViewerDelivery,
} from '../src/lib/blackEngine';
import {
  clearDiagnosticsEventHistory,
  getBlackStreamDiagnostics,
  recordRouteTransition,
  recordStreamLifecycleEvent,
  recordWindowEnumerationAttempt,
  recordWindowSelectionResolution,
  resolveStreamLifecycleEvents,
} from '../src/lib/diagnosticsRegistry';
import {
  P2PRoomSession,
  type P2PRouteTransitionEvent,
} from '../src/lib/p2pStreamEngine';
import type { P2PSignalEnvelope, P2PSignalingTransport } from '../src/lib/p2pSignaling';
import type { HardwareCapabilitiesReport, LiveEncoderDiagnostics } from '../src/lib/hardwareAcceleration';
import type { ViewerInternalTelemetry } from '../src/lib/viewerOptimization';
import type { P2PSignalingBootstrap } from '../src/shared/types';

function createEmptyDiagnostics(
  overrides: Partial<LiveEncoderDiagnostics> = {},
): LiveEncoderDiagnostics {
  return {
    encoderMode: 'unknown',
    codec: null,
    sourceWidth: null,
    sourceHeight: null,
    captureFps: null,
    trackSettingsFps: null,
    trackCapabilitiesMinFps: null,
    trackCapabilitiesMaxFps: null,
    trackConstraintsMaxFps: null,
    mediaSourceFps: null,
    encodeFps: null,
    sentFps: null,
    txWidth: null,
    txHeight: null,
    bitrateBps: null,
    framesEncoded: null,
    framesDropped: null,
    encodeTimeMs: null,
    encoderImplementation: null,
    qualityLimitationReason: null,
    qualityLimitationDurations: null,
    qualityLimitationDurationsDelta: null,
    availableOutgoingBitrate: null,
    packetLossRate: null,
    jitterMs: null,
    rttMs: null,
    bottleneck: 'unknown',
    senderMaxBitrateBps: null,
    activeLayersCount: null,
    activeLayerRids: [],
    qpDelta: null,
    framesEncodedDelta: null,
    powerEfficientEncoder: null,
    ...overrides,
  };
}

function createHardwareReport(
  renderer: string,
  vendor: HardwareCapabilitiesReport['gpu']['vendor'],
): HardwareCapabilitiesReport {
  return {
    detectedAt: 1_700_000_000_000,
    gpu: {
      vendor,
      rawVendor: vendor,
      renderer,
      isSoftwareRenderer: renderer.toLowerCase().includes('swiftshader'),
      source: 'webgl',
    },
    availableSenderCodecs: ['H.264', 'VP9', 'VP8'],
    availableReceiverCodecs: ['H.264', 'VP9', 'VP8'],
    codecs: [
      {
        codec: 'h264',
        label: 'H.264',
        senderSupported: true,
        receiverSupported: true,
        encodeSupported: true,
        encodePowerEfficient: true,
        encodeSmooth: true,
        decodeSupported: true,
        decodePowerEfficient: true,
      },
    ],
    encodeHardwareSupported: true,
    decodeHardwareSupported: true,
    preferredHardwareCodec: 'h264',
  };
}

class InMemorySignalTransport implements P2PSignalingTransport {
  readonly provider = 'in-memory' as const;
  private listeners = new Set<(env: P2PSignalEnvelope) => void>();

  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}
  async send(_env: P2PSignalEnvelope): Promise<void> {}
  onMessage(listener: (env: P2PSignalEnvelope) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onStatusChange(): () => void {
    return () => {};
  }
  deliver(env: P2PSignalEnvelope): void {
    for (const l of this.listeners) l(env);
  }
}

function createMockPeerConnection(
  getStatsImpl: () => Promise<Map<string, Record<string, unknown>>>,
): RTCPeerConnection {
  const pc: Record<string, unknown> = {
    connectionState: 'connected',
    iceConnectionState: 'connected',
    signalingState: 'stable',
    localDescription: { type: 'offer', sdp: 'v=0' },
    remoteDescription: null,
    onicecandidate: null,
    onnegotiationneeded: null,
    ontrack: null,
    oniceconnectionstatechange: null,
    onconnectionstatechange: null,
    async createOffer() {
      return { type: 'offer', sdp: 'v=0' };
    },
    async createAnswer() {
      return { type: 'answer', sdp: 'v=0' };
    },
    async setLocalDescription(desc: unknown) {
      pc.localDescription = desc;
    },
    async setRemoteDescription(desc: unknown) {
      pc.remoteDescription = desc;
    },
    async addIceCandidate() {},
    addTrack() {
      return {
        track: null,
        getParameters: () => ({ encodings: [{}] }),
        setParameters: async () => {},
        replaceTrack: async () => {},
      };
    },
    removeTrack() {},
    getTransceivers: () => [],
    getStats: getStatsImpl,
    close() {},
  };
  return pc as unknown as RTCPeerConnection;
}

describe('Etapa 1 — Telemetria e Diagnóstico Real', () => {
  beforeEach(() => {
    clearDiagnosticsEventHistory();
  });

  it('1 & 5. Mede independentemente as 6 etapas de FPS e resolução sem duplicar valores indisponíveis', () => {
    const pipeline = buildSixStagePipelineTelemetry({
      targetQuality: '1080p',
      targetFps: 60,
      captureWidth: 1920,
      captureHeight: 1080,
      captureRealFps: null, // indisponível — NÃO deve copiar trackSettingsFps!
      trackSettingsFps: 60,
      encoderInputWidth: 1920,
      encoderInputHeight: 1080,
      encoderInputFps: null,
      encodedWidth: 1920,
      encodedHeight: 1080,
      encodeFps: 58,
      sentWidth: 1920,
      sentHeight: 1080,
      sentFps: null, // indisponível — NÃO deve copiar encodeFps!
      receivedWidth: 1920,
      receivedHeight: 1080,
      receivedFps: 55,
      decodedFps: 52,
      renderedWidth: null, // indisponível — NÃO deve copiar receivedWidth!
      renderedHeight: null,
      renderedFps: 49,
    });

    assert.equal(pipeline.stage1Capture.fps, null);
    assert.equal(pipeline.stage1Capture.trackSettingsFps, 60);
    assert.equal(pipeline.stage1Capture.width, 1920);
    assert.equal(pipeline.stage2EncoderInput.fps, null);
    assert.equal(pipeline.stage3EncoderOutput.fps, 58);
    assert.equal(pipeline.stage4WebRtcSend.fps, null);
    assert.equal(pipeline.stage5ViewerReceive.fps, 55);
    assert.equal(pipeline.stage5ViewerReceive.decodedFps, 52);
    assert.equal(pipeline.stage6ViewerRender.width, null);
    assert.equal(pipeline.stage6ViewerRender.height, null);
    assert.equal(pipeline.stage6ViewerRender.fps, 49);
  });

  it('1 & 5. buildViewerUniversalSnapshot preserva null quando publishedFps/rendered estão ausentes (sem duplicação)', () => {
    const telemetry: ViewerInternalTelemetry = {
      timestamp: 1_700_000_001_000,
      receivedWidth: 1920,
      receivedHeight: 1080,
      receivedFps: 59,
      decodedFps: 57,
      renderedFps: 54,
      framesDroppedDelta: 0,
      playbackDroppedDelta: 0,
      framesDecodedTotal: 600,
      framesDroppedTotal: 0,
      playbackDroppedTotal: 0,
      packetsDiscardedTotal: 0,
      frameDropRatio: 0,
      packetsLostDelta: 0,
      packetsDiscardedDelta: 0,
      lossRate: 0.001,
      receivedBitrateBps: 7_500_000,
      availableIncomingBitrateBps: 14_000_000,
      jitterMs: 4.2,
      jitterBufferMs: 18,
      playoutDelayMs: 40,
      freezeDelta: 0,
      pauseDelta: 0,
      decoderImplementation: 'ExternalDecoder (NVDEC)',
      decoderMode: 'hardware',
      codec: 'H264',
      decodeTimeMs: 3.1,
    };

    const diagnosis = diagnoseUniversalViewerDelivery({
      selectedQuality: '1080p',
      selectedFps: 60,
      sourceMaxHeight: 1080,
      sourceMaxFps: 60,
      originEncodedHeight: 1080,
      originCaptureHeight: 1080,
      originEncodeFps: 60,
      telemetry,
    });

    const snap = buildViewerUniversalSnapshot({
      transport: 'livekit',
      roomName: 'room-stage1',
      requestedQuality: '1080p',
      targetFps: 60,
      hardware: null,
      telemetry,
      network: null,
      diagnosis,
      originCaptured: { width: 1920, height: 1080 },
      originEncoded: { width: 1920, height: 1080 },
      publishedMax: { width: 1920, height: 1080 },
      rendered: { width: null, height: null },
      originCaptureFps: 60,
      originEncodeFps: 59,
      originSentFps: null,
    });

    assert.equal(snap.fpsPipeline.publishedFps, null);
    assert.equal(snap.sixStagePipeline.stage3EncoderOutput.fps, 59);
    assert.equal(snap.sixStagePipeline.stage4WebRtcSend.fps, null);
    assert.equal(snap.sixStagePipeline.stage5ViewerReceive.fps, 59);
    assert.equal(snap.sixStagePipeline.stage5ViewerReceive.decodedFps, 57);
    assert.equal(snap.sixStagePipeline.stage6ViewerRender.width, null);
    assert.equal(snap.sixStagePipeline.stage6ViewerRender.height, null);
    assert.equal(snap.resolutionPipeline.rendered.width, null);
  });

  it('2. Separa claramente GPU detectada vs encoder efetivamente utilizado (NVENC ok, software fallback NVIDIA e simulcast híbrido)', () => {
    const rtxReport = createHardwareReport(
      'ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 Direct3D11 vs_5_0 ps_5_0)',
      'NVIDIA',
    );
    const hwProfile = buildBlackHardwareProfileFromReport(rtxReport);

    // Caso A: RTX 3050 + NVENC hardware confirmado
    const hwDiag = createEmptyDiagnostics({
      encoderMode: 'hardware',
      codec: 'H264',
      encoderImplementation: 'ExternalEncoder (MediaFoundationVideoEncodeAccelerator)',
      powerEfficientEncoder: true,
      encodeTimeMs: 4.5,
      encodeFps: 60,
    });
    const hwVerif = verifyActiveEncoderFromStats(rtxReport.gpu, {
      encoderMode: hwDiag.encoderMode,
      encoderImplementation: hwDiag.encoderImplementation,
      codec: hwDiag.codec,
      encodeTimeMs: hwDiag.encodeTimeMs,
      encodeFps: hwDiag.encodeFps,
      powerEfficientEncoder: hwDiag.powerEfficientEncoder,
    });
    const hwIdentity = buildGpuEncoderIdentityReport({
      hardware: hwProfile,
      diagnostics: hwDiag,
      verification: hwVerif,
    });
    assert.equal(hwIdentity.detectedGpu.vendor, 'NVIDIA');
    assert.ok(hwIdentity.detectedGpu.renderer?.includes('RTX 3050'));
    assert.equal(hwIdentity.activeEncoder.mode, 'hardware');
    assert.equal(hwIdentity.activeEncoder.verifiedNvidiaNvenc, true);
    assert.equal(hwIdentity.matchStatus, 'confirmed-match');

    // Caso B: RTX 3050 detectada, mas encoder caiu para OpenH264 em CPU
    const swDiag = createEmptyDiagnostics({
      encoderMode: 'software',
      codec: 'H264',
      encoderImplementation: 'OpenH264',
      powerEfficientEncoder: false,
      encodeTimeMs: 22.4,
      encodeFps: 31,
    });
    const swVerif = verifyActiveEncoderFromStats(rtxReport.gpu, {
      encoderMode: swDiag.encoderMode,
      encoderImplementation: swDiag.encoderImplementation,
      codec: swDiag.codec,
      encodeTimeMs: swDiag.encodeTimeMs,
      encodeFps: swDiag.encodeFps,
      powerEfficientEncoder: swDiag.powerEfficientEncoder,
    });
    const swIdentity = buildGpuEncoderIdentityReport({
      hardware: hwProfile,
      diagnostics: swDiag,
      verification: swVerif,
    });
    assert.equal(swIdentity.matchStatus, 'nvidia-software-fallback');
    assert.equal(swIdentity.activeEncoder.verifiedNvidiaNvenc, false);
    assert.ok(swIdentity.mismatchDetail?.includes('OpenH264'));

    // Caso C: Simulcast híbrido (NVENC + OpenH264 na mesma sessão)
    const mixedDiag = createEmptyDiagnostics({
      encoderMode: 'hardware',
      codec: 'H264',
      encoderImplementation:
        'SimulcastEncoderAdapter (ExternalEncoder, OpenH264)',
      encodeTimeMs: 14.2,
      encodeFps: 44,
    });
    const mixedIdentity = buildGpuEncoderIdentityReport({
      hardware: hwProfile,
      diagnostics: mixedDiag,
      verification: hwVerif,
    });
    assert.equal(mixedIdentity.activeEncoder.isMixedSimulcast, true);
    assert.equal(mixedIdentity.matchStatus, 'mixed-simulcast');

    // Broadcaster snapshot expõe gpuEncoderIdentity + sixStagePipeline + qualityLimitationDurations + framesDropped
    const broadcasterSnap = buildBroadcasterUniversalSnapshot({
      transport: 'p2p',
      roomName: 'room-rtx',
      targetQuality: '1080p',
      targetFps: 60,
      hardware: hwProfile,
      diagnostics: createEmptyDiagnostics({
        ...hwDiag,
        sourceWidth: 1920,
        sourceHeight: 1080,
        txWidth: 1920,
        txHeight: 1080,
        mediaSourceFps: 60,
        encodeFps: 59,
        sentFps: 58,
        framesDropped: 3,
        qualityLimitationReason: 'none',
        qualityLimitationDurations: { none: 12.5, cpu: 0.4, bandwidth: 0.1, other: 0 },
      }),
      verification: hwVerif,
      complexity: estimateSceneComplexity({
        qpDelta: 1200,
        framesEncodedDelta: 60,
        actualBitrateBps: 8_000_000,
        targetBitrateBps: 8_000_000,
        codec: 'H264',
      }),
      network: null,
    });
    assert.equal(broadcasterSnap.gpuEncoderIdentity.matchStatus, 'confirmed-match');
    assert.equal(broadcasterSnap.encoder.framesDropped, 3);
    assert.deepEqual(broadcasterSnap.encoder.qualityLimitationDurations, {
      none: 12.5,
      cpu: 0.4,
      bandwidth: 0.1,
      other: 0,
    });
    assert.equal(broadcasterSnap.sixStagePipeline.stage1Capture.fps, 60);
    assert.equal(broadcasterSnap.sixStagePipeline.stage3EncoderOutput.fps, 59);
    assert.equal(broadcasterSnap.sixStagePipeline.stage4WebRtcSend.fps, 58);
  });

  it('3 & 6. P2P collectTelemetry coleta media-source, encodeFps/sentFps independentes, framesDropped, qualityLimitationDurations e transições de rota', async () => {
    const transport = new InMemorySignalTransport();
    const routeEvents: P2PRouteTransitionEvent[] = [];

    let tick = 0;
    const mockPc = createMockPeerConnection(async () => {
      tick += 1;
      const map = new Map<string, Record<string, unknown>>();
      map.set('codec-h264', { id: 'codec-h264', type: 'codec', mimeType: 'video/H264' });
      map.set('cand-local', {
        id: 'cand-local',
        type: 'local-candidate',
        candidateType: tick === 1 ? 'srflx' : 'relay',
      });
      map.set('pair-1', {
        id: 'pair-1',
        type: 'candidate-pair',
        nominated: true,
        state: 'succeeded',
        localCandidateId: 'cand-local',
        currentRoundTripTime: 0.028,
        availableOutgoingBitrate: 12_000_000,
      });
      map.set('ms-video', {
        id: 'ms-video',
        type: 'media-source',
        kind: 'video',
        width: 1920,
        height: 1080,
        framesPerSecond: 60,
      });

      if (tick === 1) {
        map.set('out-video', {
          id: 'out-video',
          type: 'outbound-rtp',
          kind: 'video',
          mediaSourceId: 'ms-video',
          codecId: 'codec-h264',
          timestamp: 1000,
          bytesSent: 1_000_000,
          frameWidth: 1920,
          frameHeight: 1080,
          framesEncoded: 100,
          framesSent: 100,
          framesDropped: 2,
          totalEncodeTime: 0.5,
          qpSum: 2000,
          encoderImplementation: 'ExternalEncoder',
          powerEfficientEncoder: true,
          qualityLimitationReason: 'cpu',
          qualityLimitationDurations: { none: 4.0, cpu: 1.0, bandwidth: 0.0, other: 0.0 },
        });
      } else {
        // +1.0 segundo: 60 frames codificados, 45 enviados (divergentes!), 5 descartados, +0.6s cpu
        map.set('out-video', {
          id: 'out-video',
          type: 'outbound-rtp',
          kind: 'video',
          mediaSourceId: 'ms-video',
          codecId: 'codec-h264',
          timestamp: 2000,
          bytesSent: 2_000_000,
          frameWidth: 1920,
          frameHeight: 1080,
          framesEncoded: 160,
          framesSent: 145,
          framesDropped: 7,
          totalEncodeTime: 0.8,
          qpSum: 3200,
          encoderImplementation: 'ExternalEncoder',
          powerEfficientEncoder: true,
          qualityLimitationReason: 'cpu',
          qualityLimitationDurations: { none: 4.4, cpu: 1.6, bandwidth: 0.0, other: 0.0 },
        });
      }
      return map;
    });

    const bootstrap: P2PSignalingBootstrap = {
      channelId: 'ch-test',
      peerId: 'host-1',
      peerRole: 'host',
      signalingProvider: 'backend-ws',
      signalingToken: 'tok-1',
      hasTurn: true,
      hasTurnTls443: true,
      turnSource: 'rest',
      turnNotice: null,
      iceServers: [],
    };

    const session = new P2PRoomSession({
      roomName: 'room-p2p-stage1',
      bootstrap,
      transport,
      peerConnectionFactory: () => mockPc,
      callbacks: {
        onRouteTransition: (ev) => routeEvents.push(ev),
      },
    });
    await session.connect();

    // Injeta peer remoto via sinal peer-hello
    transport.deliver({
      kind: 'peer-hello',
      roomName: 'room-p2p-stage1',
      channelId: 'ch-test',
      fromPeerId: 'viewer-1',
      fromRole: 'viewer',
      signalingToken: 'tok-1',
      sentAt: Date.now(),
    });

    const snap1 = await session.collectTelemetry();
    assert.equal(snap1.mediaSourceWidth, 1920);
    assert.equal(snap1.mediaSourceHeight, 1080);
    assert.equal(snap1.mediaSourceFps, 60);
    assert.equal(snap1.framesDropped, 2);
    assert.equal(snap1.encodeFps, null); // 1ª amostra ainda não tem delta
    assert.equal(snap1.sentFps, null);

    const snap2 = await session.collectTelemetry();
    assert.equal(snap2.mediaSourceFps, 60);
    assert.equal(snap2.encodeFps, 60); // (160 - 100) / 1s
    assert.equal(snap2.sentFps, 45); // (145 - 100) / 1s — independente do encodeFps!
    assert.equal(snap2.framesDropped, 7);
    assert.equal(snap2.framesDroppedDelta, 5);
    assert.deepEqual(snap2.qualityLimitationDurations, {
      none: 4.4,
      cpu: 1.6,
      bandwidth: 0,
      other: 0,
    });
    assert.deepEqual(snap2.qualityLimitationDurationsDelta, {
      none: 0.4,
      cpu: 0.6,
      bandwidth: 0,
      other: 0,
    });

    // Verifica transições de rota emitidas: none->p2p (srflx) e p2p->turn (relay)
    assert.equal(routeEvents.length, 2);
    assert.equal(routeEvents[0].fromTransport, 'none');
    assert.equal(routeEvents[0].toTransport, 'p2p');
    assert.equal(routeEvents[0].toCandidateType, 'srflx');
    assert.equal(routeEvents[1].fromTransport, 'p2p');
    assert.equal(routeEvents[1].toTransport, 'turn');
    assert.equal(routeEvents[1].fromCandidateType, 'srflx');
    assert.equal(routeEvents[1].toCandidateType, 'relay');

    await session.disconnect(false);
  });

  it('6. P2P collectTelemetry NUNCA duplica encodeFps em sentFps quando framesSent e framesPerSecond estão ausentes', async () => {
    const transport = new InMemorySignalTransport();
    let tick = 0;
    const mockPc = createMockPeerConnection(async () => {
      tick += 1;
      const map = new Map<string, Record<string, unknown>>();
      map.set('out-video', {
        id: 'out-video',
        type: 'outbound-rtp',
        kind: 'video',
        timestamp: tick * 1000,
        bytesSent: tick * 500_000,
        framesEncoded: tick * 60,
        // framesSent omitido e framesPerSecond omitido!
      });
      return map;
    });

    const session = new P2PRoomSession({
      roomName: 'room-no-dup',
      bootstrap: {
        channelId: 'ch-nodup',
        peerId: 'host-2',
        peerRole: 'host',
        signalingProvider: 'backend-ws',
        signalingToken: 'tok-2',
        hasTurn: false,
        turnNotice: null,
        iceServers: [],
      },
      transport,
      peerConnectionFactory: () => mockPc,
    });
    await session.connect();
    transport.deliver({
      kind: 'peer-hello',
      roomName: 'room-no-dup',
      channelId: 'ch-nodup',
      fromPeerId: 'viewer-2',
      fromRole: 'viewer',
      signalingToken: 'tok-2',
      sentAt: Date.now(),
    });

    await session.collectTelemetry();
    const snap2 = await session.collectTelemetry();
    assert.equal(snap2.encodeFps, 60);
    assert.equal(snap2.sentFps, null);
    assert.equal(snap2.mediaSourceFps, null);
    assert.equal(snap2.framesDropped, null);

    await session.disconnect(false);
  });

  it('3 & 4. Registra histórico temporal de rotas (P2P/TURN/LiveKit) e interrupções/telas pretas/recuperações no transmissor e espectador', () => {
    recordRouteTransition({
      role: 'broadcaster',
      roomName: 'room-hist',
      fromTransport: 'none',
      toTransport: 'p2p',
      toCandidateType: 'srflx',
      reason: 'p2p-connected',
      timestamp: 10_000,
    });
    recordRouteTransition({
      role: 'broadcaster',
      roomName: 'room-hist',
      peerId: 'viewer-a',
      fromTransport: 'p2p',
      toTransport: 'turn',
      fromCandidateType: 'srflx',
      toCandidateType: 'relay',
      usingRelayFallback: true,
      reason: 'escalate-to-turn-relay',
      timestamp: 15_000,
    });
    recordRouteTransition({
      role: 'viewer',
      roomName: 'room-hist',
      fromTransport: 'turn',
      toTransport: 'livekit',
      reason: 'fallback-livekit',
      timestamp: 20_000,
    });

    recordStreamLifecycleEvent({
      role: 'viewer',
      roomName: 'room-hist',
      transport: 'livekit',
      category: 'black-screen',
      event: 'watchdog-reattach',
      reason: 'videoWidth === 0 após 4500ms',
      timestamp: 30_000,
    });
    const resolved = resolveStreamLifecycleEvents({
      role: 'viewer',
      roomName: 'room-hist',
      categories: ['black-screen'],
      resolvedAt: 32_450,
    });
    assert.equal(resolved, 1);

    const store = getBlackStreamDiagnostics();
    assert.equal(store.routeTransitions.length, 3);
    assert.equal(store.routeTransitions[1].toTransport, 'turn');
    assert.equal(store.routeTransitions[1].usingRelayFallback, true);
    assert.equal(store.lifecycleEvents.length, 1);
    assert.equal(store.lifecycleEvents[0].durationMs, 2450);
    assert.equal(store.lifecycleEvents[0].resolvedAt, 32_450);
  });

  it('7. Telemetria de enumeração e resolução de seleção de janelas detecta falhas de miniatura, timeouts e fallback silencioso para tela', () => {
    recordWindowEnumerationAttempt({
      mode: 'electron',
      trigger: 'open',
      durationMs: 320,
      timedOut: false,
      totalSources: 5,
      windowCount: 4,
      screenCount: 1,
      windowsWithoutThumbnail: 2,
      windowsWithoutIcon: 1,
      error: null,
    });
    recordWindowEnumerationAttempt({
      mode: 'electron',
      trigger: 'poll',
      durationMs: 4350,
      timedOut: true,
      totalSources: null,
      windowCount: null,
      screenCount: null,
      windowsWithoutThumbnail: null,
      windowsWithoutIcon: null,
      error: 'ipc-timeout',
    });
    recordWindowSelectionResolution({
      mode: 'electron',
      requestedSourceId: 'window:9981:0',
      requestedKind: 'window',
      requestedName: 'Cyberpunk 2077',
      matchedSourceId: 'screen:0:0',
      matchedKind: 'screen',
      matchedBy: 'fallback-screen',
      fallbackToScreenOccurred: true,
      error: null,
    });

    const store = getBlackStreamDiagnostics();
    assert.equal(store.windowEnumeration.totals.attemptsCount, 2);
    assert.equal(store.windowEnumeration.totals.failuresCount, 1);
    assert.equal(store.windowEnumeration.totals.timeoutsCount, 1);
    assert.equal(store.windowEnumeration.totals.identificationIssuesCount, 1);
    assert.equal(store.windowEnumeration.totals.silentScreenFallbackCount, 1);
    assert.equal(store.windowEnumeration.attempts[0].windowsWithoutThumbnail, 2);
    assert.equal(store.windowEnumeration.selectionEvents[0].matchedBy, 'fallback-screen');
    assert.equal(
      store.windowEnumeration.selectionEvents[0].fallbackToScreenOccurred,
      true,
    );
  });
});
