import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ConnectionQuality, VideoQuality } from 'livekit-client';
import {
  buildTargetedNvencStreamPolicy,
  classifyGpuPolicyVendor,
  hasRealNvencOverloadOrMixedSimulcastEvidence,
} from '../src/lib/blackEngine/rtx3050Optimizer';
import { shouldDeferPerformanceScaleDuringCodecProbe } from '../src/lib/blackEngine/performanceMonitor';
import {
  AdaptiveEncoderSessionManager,
  BroadcasterPerformanceProtectionController,
  buildScreenShareLayerPlan,
  resolveBroadcastDegradationPreference,
  ViewerAdaptiveController,
  type AdaptiveCodecCandidate,
} from '../src/lib/streamOptimization';
import {
  AdvancedViewerAdaptiveController,
  type ViewerInternalTelemetry,
} from '../src/lib/viewerOptimization';
import {
  computeMiniBlackPreviewDimensions,
  MiniBlackFrameScheduler,
} from '../src/lib/miniBlackFrameScheduler';
import type {
  GpuAdapterInfo,
  LiveEncoderDiagnostics,
} from '../src/lib/hardwareAcceleration';

function makeDiag(
  overrides: Partial<LiveEncoderDiagnostics> = {},
): LiveEncoderDiagnostics {
  return {
    codec: 'H.264',
    encoderMode: 'hardware',
    encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
    sourceWidth: 1920,
    sourceHeight: 1080,
    captureFps: 60,
    trackSettingsFps: 60,
    trackCapabilitiesMinFps: 1,
    trackCapabilitiesMaxFps: 120,
    trackConstraintsMaxFps: 60,
    mediaSourceFps: 60,
    encodeFps: 60,
    sentFps: 60,
    txWidth: 1920,
    txHeight: 1080,
    bitrateBps: 8_500_000,
    senderMaxBitrateBps: 10_000_000,
    framesDropped: 0,
    framesEncoded: 300,
    encodeTimeMs: 4.5,
    packetLossRate: 0,
    jitterMs: 3,
    rttMs: 18,
    availableOutgoingBitrate: 25_000_000,
    qualityLimitationReason: 'none',
    qualityLimitationDurations: null,
    qualityLimitationDurationsDelta: null,
    bottleneck: 'none',
    activeLayersCount: 2,
    activeLayerRids: ['h', 'f'],
    qpDelta: null,
    framesEncodedDelta: 120,
    powerEfficientEncoder: true,
    ...overrides,
  };
}

function makeViewerTelemetry(
  overrides: Partial<ViewerInternalTelemetry> = {},
): ViewerInternalTelemetry {
  return {
    timestamp: 10_000,
    receivedWidth: 1920,
    receivedHeight: 1080,
    receivedFps: 60,
    decodedFps: 60,
    renderedFps: 60,
    framesDroppedDelta: 0,
    playbackDroppedDelta: 0,
    framesDecodedTotal: 600,
    framesDroppedTotal: 0,
    playbackDroppedTotal: 0,
    packetsDiscardedTotal: 0,
    receivedBitrateBps: 8_000_000,
    availableIncomingBitrateBps: 25_000_000,
    lossRate: 0,
    packetsLostDelta: 0,
    packetsDiscardedDelta: 0,
    jitterMs: 5,
    jitterBufferMs: 18,
    playoutDelayMs: 60,
    frameDropRatio: 0,
    freezeDelta: 0,
    pauseDelta: 0,
    codec: 'H.264',
    decoderMode: 'hardware',
    decoderImplementation: 'D3D11VideoDecoder',
    decodeTimeMs: 3.5,
    ...overrides,
  };
}

describe('Etapa 2 — Estabilidade de FPS, Políticas por GPU, Proteção contra Fallback CPU, Mini Black e Viewer', () => {
  it('1. RTX 3050 6 GB ativa camada única apenas com evidência real de sobrecarga, simulcast híbrido ou 90/120 FPS', () => {
    const rtx3050: GpuAdapterInfo = {
      vendor: 'NVIDIA',
      renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 6GB Direct3D11 vs_5_0 ps_5_0)',
      rawVendor: 'NVIDIA Corporation',
      isSoftwareRenderer: false,
      source: 'webgl',
    };

    // Sem sobrecarga em 1080p60: mantém até 2 camadas (1 extra) com H.264 NVENC prioritário
    const healthy60 = buildTargetedNvencStreamPolicy({
      gpu: rtx3050,
      quality: '1080p',
      fps: 60,
      transport: 'livekit',
      liveTelemetry: {
        encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
        encoderMode: 'hardware',
        encodeFps: 60,
        captureFps: 60,
        encodeTimeMs: 6.2,
        qualityLimitationReason: 'none',
        nvencConfirmed: true,
      },
    });
    assert.equal(healthy60.active, true);
    assert.equal(healthy60.vendorPolicyClass, 'nvidia-constrained-nvenc');
    assert.equal(healthy60.preferBaselineH264ForNvenc, true);
    assert.equal(healthy60.singleLayerRecommended, false);
    assert.equal(healthy60.maxExtraSimulcastLayers, 1);

    // Com evidência real de simulcast híbrido (MediaFoundation + OpenH264): ativa camada única
    const mixedSimulcast = buildTargetedNvencStreamPolicy({
      gpu: rtx3050,
      quality: '1080p',
      fps: 60,
      transport: 'livekit',
      liveTelemetry: {
        encoderImplementation:
          'SimulcastEncoderAdapter (MediaFoundationVideoEncodeAccelerator, OpenH264)',
        encoderMode: 'unknown',
        encodeFps: 29,
        captureFps: 60,
        encodeTimeMs: 24.5,
        qualityLimitationReason: 'cpu',
      },
    });
    assert.equal(mixedSimulcast.singleLayerRecommended, true);
    assert.equal(mixedSimulcast.maxExtraSimulcastLayers, 0);
    assert.equal(mixedSimulcast.preserveSimulcast, false);
    assert.ok(mixedSimulcast.singleLayerReason?.includes('camada única NVENC'));

    const singleLayerPlan = buildScreenShareLayerPlan({
      quality: '1080p',
      fps: 60,
      nativeWidth: 1920,
      nativeHeight: 1080,
      manualBitrateMbps: 12,
      maxExtraSimulcastLayers: mixedSimulcast.maxExtraSimulcastLayers,
    });
    assert.equal(singleLayerPlan.simulcastLayers.length, 0);
    // Preserva bitrate manual escolhido pelo usuário
    assert.equal(singleLayerPlan.maxBitrate, 12_000_000);

    // Em 90/120 FPS na RTX 3050 6 GB: recomenda camada única NVENC para respeitar orçamento de 8.3–11.1 ms
    const highFps120 = buildTargetedNvencStreamPolicy({
      gpu: rtx3050,
      quality: '1080p',
      fps: 120,
      transport: 'livekit',
      liveTelemetry: {
        nvencConfirmed: true,
        networkBandwidthConstrained: false,
      },
    });
    assert.equal(highFps120.singleLayerRecommended, true);
    assert.equal(highFps120.maxExtraSimulcastLayers, 0);
    assert.equal(highFps120.recommendedDegradationPreference, 'maintain-framerate');

    // Verificação direta da função de evidência de sobrecarga
    const overloadCheck = hasRealNvencOverloadOrMixedSimulcastEvidence({
      targetFps: 60,
      telemetry: {
        encodeTimeMs: 17.5,
        encodeFps: 42,
        captureFps: 60,
        qualityLimitationReason: 'none',
      },
    });
    assert.equal(overloadCheck.triggered, true);
  });

  it('2. Outras GPUs (NVIDIA RTX 4070, AMD RX 7600, Intel Arc A750) preservam simulcast quando há capacidade', () => {
    const gpus: Array<{
      gpu: GpuAdapterInfo;
      expectedClass: ReturnType<typeof classifyGpuPolicyVendor>;
    }> = [
      {
        gpu: {
          vendor: 'NVIDIA',
          renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)',
          rawVendor: 'NVIDIA Corporation',
          isSoftwareRenderer: false,
          source: 'webgl',
        },
        expectedClass: 'nvidia-high-capacity-nvenc',
      },
      {
        gpu: {
          vendor: 'AMD',
          renderer: 'ANGLE (AMD, AMD Radeon RX 7600 Direct3D11)',
          rawVendor: 'ATI Technologies Inc.',
          isSoftwareRenderer: false,
          source: 'webgl',
        },
        expectedClass: 'amd-amf',
      },
      {
        gpu: {
          vendor: 'Intel',
          renderer: 'ANGLE (Intel, Intel(R) Arc(TM) A750 Graphics Direct3D11)',
          rawVendor: 'Intel Inc.',
          isSoftwareRenderer: false,
          source: 'webgl',
        },
        expectedClass: 'intel-qsv',
      },
    ];

    for (const entry of gpus) {
      for (const fps of [60, 90, 120] as const) {
        const policy = buildTargetedNvencStreamPolicy({
          gpu: entry.gpu,
          quality: '1080p',
          fps,
          transport: 'livekit',
        });
        assert.equal(policy.active, false);
        assert.equal(policy.vendorPolicyClass, entry.expectedClass);
        assert.equal(policy.preserveSimulcast, true);
        assert.equal(policy.singleLayerRecommended, false);
        assert.equal(policy.maxExtraSimulcastLayers, undefined);
        assert.equal(policy.recommendedDegradationPreference, 'maintain-framerate');

        const layerPlan = buildScreenShareLayerPlan({
          quality: '1080p',
          fps,
          nativeWidth: 1920,
          nativeHeight: 1080,
          maxExtraSimulcastLayers: policy.maxExtraSimulcastLayers,
        });
        assert.ok(
          layerPlan.simulcastLayers.length >= 2,
          `Simulcast completo deve ser preservado em ${entry.expectedClass} @ ${fps} FPS`,
        );
      }
    }
  });

  it('3. Evita fallback desnecessário para CPU: descarta camadas extras no simulcast híbrido ANTES de rebaixar H.264 HW para VP8 CPU', () => {
    const queue: AdaptiveCodecCandidate[] = [
      { codec: 'h264', expectedHardware: true, reason: 'confirmed-hw' },
      { codec: 'vp8', expectedHardware: false, reason: 'software-safe' },
    ];
    const mgr = new AdaptiveEncoderSessionManager({
      queue,
      initialCandidate: queue[0],
      hysteresisSamples: 3,
      cooldownMs: 8000,
    });
    const perfCtrl = new BroadcasterPerformanceProtectionController();

    const mixedDiag = makeDiag({
      codec: 'H.264',
      encoderMode: 'software',
      encoderImplementation:
        'SimulcastEncoderAdapter (MediaFoundationVideoEncodeAccelerator, OpenH264)',
      encodeFps: 27,
      encodeTimeMs: 26,
      qualityLimitationReason: 'cpu',
      bottleneck: 'cpu-encode',
    });

    // Com camadas simulcast extras ativas, AdaptiveEncoderSessionManager NÃO deve pular para VP8 CPU
    for (let i = 0; i < 4; i++) {
      const codecDecision = mgr.ingestAndDecide({
        diagnostics: mixedDiag,
        targetFps: 60,
        activeViewers: 2,
        hasActiveExtraSimulcastLayers: true,
        now: 10_000 + i * 2000,
      });
      assert.equal(codecDecision.action, 'keep');
      assert.equal(mgr.getCurrentCandidate().codec, 'h264');
    }

    // Coordenação permite que BroadcasterPerformanceProtectionController desative camadas extras imediatamente
    const coord = shouldDeferPerformanceScaleDuringCodecProbe({
      encoderSettled: mgr.isSettled(),
      encoderSwitchInFlight: false,
      hasAlternativeCodecCandidate: true,
      encoderMode: 'software',
      isMixedSimulcast: true,
      hasActiveExtraLayers: true,
    });
    assert.equal(coord.defer, false);

    // Em 2 amostras de simulcast misto, descarta camadas extras mantendo resolução 1080p (scaleStep = 1)
    perfCtrl.evaluate({
      diagnostics: mixedDiag,
      targetQuality: '1080p',
      targetFps: 60,
      nativeWidth: 1920,
      nativeHeight: 1080,
      hasSimulcastLayers: true,
      hasActiveExtraLayers: true,
      deferDuringCodecProbe: coord.defer,
      isMixedSimulcast: true,
      fastShedExtraLayersOnContention: true,
      now: 10_000,
    });
    const shed = perfCtrl.evaluate({
      diagnostics: mixedDiag,
      targetQuality: '1080p',
      targetFps: 60,
      nativeWidth: 1920,
      nativeHeight: 1080,
      hasSimulcastLayers: true,
      hasActiveExtraLayers: true,
      deferDuringCodecProbe: coord.defer,
      isMixedSimulcast: true,
      fastShedExtraLayersOnContention: true,
      now: 12_000,
    });
    assert.equal(shed.state.extraLayersDisabled, true);
    assert.equal(shed.state.scaleStep, 1);

    // Também protege um encoder HW confirmado (NVENC/AMF/QSV) com queda moderada (>=65% do alvo) contra fallback para CPU VP8
    const hwGuardMgr = new AdaptiveEncoderSessionManager({
      queue,
      initialCandidate: queue[0],
      hysteresisSamples: 2,
    });
    const moderateHwDip = makeDiag({
      codec: 'H.264',
      encoderMode: 'hardware',
      encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
      encodeFps: 42, // 70% de 60 FPS
      encodeTimeMs: 19.5,
      bottleneck: 'gpu-encode',
    });
    for (let i = 0; i < 5; i++) {
      const res = hwGuardMgr.ingestAndDecide({
        diagnostics: moderateHwDip,
        targetFps: 60,
        activeViewers: 1,
        now: 20_000 + i * 2000,
      });
      assert.equal(res.action, 'keep');
    }
    assert.equal(hwGuardMgr.getCurrentCandidate().codec, 'h264');
  });

  it('4. Avalia maintain-framerate para jogos em 60, 90 e 120 FPS respeitando hardware e rede', () => {
    // 30 FPS mantém prioridade na nitidez
    assert.equal(
      resolveBroadcastDegradationPreference('1080p', 30),
      'maintain-resolution',
    );

    // 60, 90 e 120 FPS em hardware capaz + rede saudável => maintain-framerate
    assert.equal(
      resolveBroadcastDegradationPreference('1080p', 60),
      'maintain-framerate',
    );
    assert.equal(
      resolveBroadcastDegradationPreference('1080p', 90),
      'maintain-framerate',
    );
    assert.equal(
      resolveBroadcastDegradationPreference('1080p', 120),
      'maintain-framerate',
    );

    // RTX 3050 6 GB com simulcast multi-camada a 60 FPS usa balanced para evitar colapso 1080p -> 540p
    assert.equal(
      resolveBroadcastDegradationPreference('1080p', 60, {
        preserveResolutionAt60Fps: true,
      }),
      'balanced',
    );

    // RTX 3050 6 GB em camada única NVENC confirmada + rede saudável libera maintain-framerate em 60 FPS
    assert.equal(
      resolveBroadcastDegradationPreference('1080p', 60, {
        preserveResolutionAt60Fps: true,
        singleLayerConfirmedHardware: true,
        networkConstrained: false,
      }),
      'maintain-framerate',
    );

    // Sob gargalo severo de banda na rede, 60/90/120 FPS usa balanced para não destruir legibilidade
    assert.equal(
      resolveBroadcastDegradationPreference('1080p', 90, {
        networkConstrained: true,
      }),
      'balanced',
    );
    assert.equal(
      resolveBroadcastDegradationPreference('1080p', 120, {
        networkConstrained: true,
      }),
      'balanced',
    );
  });

  it('5. MiniBlackFrameScheduler evita sobrecarga na thread principal com single-flight, deduplicação e backoff adaptativo', async () => {
    assert.deepEqual(computeMiniBlackPreviewDimensions(1920, 1080, 360, 144), {
      width: 360,
      height: 202,
    });

    let clockMs = 1000;
    const scheduler = new MiniBlackFrameScheduler({
      baseIntervalMs: 80,
      maxIntervalMs: 200,
      slowEncodeThresholdMs: 12,
      fastEncodeThresholdMs: 8,
      now: () => clockMs,
    });

    const dispatched: string[] = [];
    const deferred: { resolve: ((url: string | null) => void) | null } = {
      resolve: null,
    };

    // 1) Guarda single-flight: uma chamada concorrente enquanto o primeiro encode está em voo é ignorada
    const firstTick = scheduler.tick({
      video: { readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: 1.0 },
      localPaused: false,
      encodeFrame: () =>
        new Promise<string | null>((resolve) => {
          deferred.resolve = resolve;
        }),
      onFrame: (url) => dispatched.push(url),
    });

    const overlappingTick = await scheduler.tick({
      video: { readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: 1.1 },
      localPaused: false,
      encodeFrame: async () => 'data:image/webp;base64,overlap',
      onFrame: (url) => dispatched.push(url),
    });
    assert.equal(overlappingTick, false);

    // Simula encode lento (18 ms > 12 ms) => cadência deve recuar de 80 ms para 110 ms
    clockMs += 18;
    deferred.resolve?.('data:image/webp;base64,frame1');
    assert.equal(await firstTick, true);
    assert.equal(dispatched.length, 1);
    assert.equal(scheduler.getCurrentIntervalMs(), 110);

    // 2) Deduplicação: mesmo currentTime não redesenha nem recodifica
    const dupTick = await scheduler.tick({
      video: { readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: 1.0 },
      localPaused: false,
      encodeFrame: async () => 'data:image/webp;base64,dup',
      onFrame: (url) => dispatched.push(url),
    });
    assert.equal(dupTick, false);
    assert.equal(scheduler.getStats().framesSkippedDuplicate, 1);
    assert.equal(scheduler.getStats().framesSkippedInFlight, 1);

    // 3) Quando o encode volta a ser rápido (< 8 ms), cadência recupera suavemente
    const fastTick = await scheduler.tick({
      video: { readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: 1.25 },
      localPaused: false,
      encodeFrame: async () => {
        clockMs += 4;
        return 'data:image/webp;base64,frame2';
      },
      onFrame: (url) => dispatched.push(url),
    });
    assert.equal(fastTick, true);
    assert.equal(scheduler.getCurrentIntervalMs(), 100);
  });

  it('6. Viewer não reduz FPS por oscilações breves (1–3 amostras), apenas sob estresse severo sustentado (>=4 amostras e >=6s), e preserva controle manual', () => {
    const controller = new AdvancedViewerAdaptiveController();
    controller.syncAppliedPreferences(VideoQuality.HIGH, 0);

    // Oscilação breve de 2 amostras severas (stream single-layer / sem camada inferior) + retorno saudável
    for (let i = 0; i < 2; i++) {
      const dec = controller.evaluateTelemetry({
        telemetry: makeViewerTelemetry({ lossRate: 0.1, freezeDelta: 2 }),
        autoQualityEnabled: true,
        autoFpsEnabled: true,
        connectionQuality: ConnectionQuality.Poor,
        hasSimulcast: false,
        availableQualities: [VideoQuality.HIGH],
        sourceMaxFps: 60,
        now: 10_000 + i * 2000,
      });
      assert.equal(dec.targetFpsCap, 0, 'Oscilação breve NÃO deve cortar FPS para 30');
      assert.equal(dec.fpsChanged, false);
    }

    // Amostra saudável reseta o contador severo de FPS
    controller.evaluateTelemetry({
      telemetry: makeViewerTelemetry({ lossRate: 0.0, freezeDelta: 0 }),
      autoQualityEnabled: true,
      autoFpsEnabled: true,
      connectionQuality: ConnectionQuality.Excellent,
      hasSimulcast: false,
      availableQualities: [VideoQuality.HIGH],
      sourceMaxFps: 60,
      now: 14_000,
    });

    // Terceira amostra severa isolada após recuperação ainda NÃO reduz FPS
    const postRecoverySpike = controller.evaluateTelemetry({
      telemetry: makeViewerTelemetry({ lossRate: 0.12, freezeDelta: 3 }),
      autoQualityEnabled: true,
      autoFpsEnabled: true,
      connectionQuality: ConnectionQuality.Poor,
      hasSimulcast: false,
      availableQualities: [VideoQuality.HIGH],
      sourceMaxFps: 60,
      now: 16_000,
    });
    assert.equal(postRecoverySpike.targetFpsCap, 0);

    // Estresse severo realmente sustentado por >= 4 amostras consecutivas e >= 6 s => reduz FPS
    let finalDecision = postRecoverySpike;
    for (let i = 1; i <= 3; i++) {
      finalDecision = controller.evaluateTelemetry({
        telemetry: makeViewerTelemetry({ lossRate: 0.12, freezeDelta: 3 }),
        autoQualityEnabled: true,
        autoFpsEnabled: true,
        connectionQuality: ConnectionQuality.Poor,
        hasSimulcast: false,
        availableQualities: [VideoQuality.HIGH],
        sourceMaxFps: 60,
        now: 16_000 + i * 2000,
      });
    }
    assert.equal(finalDecision.targetFpsCap, 30);
    assert.equal(finalDecision.fpsChanged, true);

    // Controle manual de FPS (autoFpsEnabled: false) nunca é reduzido mesmo sob estresse sustentado
    const manualController = new AdvancedViewerAdaptiveController();
    manualController.resetManualOverride(VideoQuality.HIGH, 60);
    for (let i = 0; i < 6; i++) {
      const dec = manualController.evaluateTelemetry({
        telemetry: makeViewerTelemetry({ lossRate: 0.15, freezeDelta: 4 }),
        autoQualityEnabled: false,
        autoFpsEnabled: false,
        connectionQuality: ConnectionQuality.Poor,
        hasSimulcast: false,
        availableQualities: [VideoQuality.HIGH],
        sourceMaxFps: 60,
        now: 30_000 + i * 2000,
      });
      assert.equal(dec.targetFpsCap, 60);
      assert.equal(dec.fpsChanged, false);
    }

    // Legacy ViewerAdaptiveController também exige estresse severo sustentado para reduzir FPS
    const legacy = new ViewerAdaptiveController();
    legacy.resetManualOverride(VideoQuality.LOW, 0);
    for (let i = 0; i < 2; i++) {
      const dec = legacy.evaluateInbound({
        sample: {
          lossRate: 0.08,
          jitterMs: 55,
          frameDropRatio: 0.2,
          freezeDelta: 2,
          jitterBufferMs: 120,
        },
        autoQualityEnabled: false,
        autoFpsEnabled: true,
        connectionQuality: ConnectionQuality.Poor,
        now: 50_000 + i * 2000,
      });
      assert.equal(dec.targetFpsCap, 0);
    }
  });
});
