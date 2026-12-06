import type { LiveEncoderDiagnostics } from '../hardwareAcceleration';
import type { PerformanceProtectionState } from '../streamOptimization';
import type { VideoContinuityTelemetrySummary } from '../streamContinuity';
import type { ViewerInternalTelemetry } from '../viewerOptimization';
import type {
  BlackBoostTelemetry,
  OriginBottleneck,
  QualityLimitationDurations,
  StreamFps,
  StreamQuality,
} from '../../shared/types';
import type { BlackHardwareProfile } from './hardwareDetection';
import type { UniversalEncoderVerification } from './encoderManager';
import type {
  FiveStageFpsPipeline,
  SceneComplexityEstimate,
  SixStagePipelineTelemetry,
  SixStageResolutionPipeline,
} from './qualityEngine';
import {
  bpsToMbps,
  buildFiveStageFpsPipeline,
  buildSixStagePipelineTelemetry,
  buildSixStageResolutionPipeline,
  computeFrameBudgetMs,
} from './qualityEngine';
import type { NetworkEvaluationResult } from './networkEngine';
import type { UniversalViewerDeliveryDiagnosis } from './viewerOptimization';
import {
  buildFourStageLossReport,
  isMixedSimulcastImplementation,
  type FourStageLossReport,
} from './rtx3050Optimizer';

export type UniversalBottleneckCategory =
  | 'none'
  | 'capture'
  | 'cpu-encode'
  | 'gpu-encode'
  | 'network'
  | 'decode'
  | 'render';

export type GpuEncoderMatchStatus =
  | 'confirmed-match'
  | 'nvidia-software-fallback'
  | 'mixed-simulcast'
  | 'hybrid-gpu-risk'
  | 'software-expected'
  | 'unconfirmed';

export interface GpuEncoderIdentityReport {
  detectedGpu: {
    vendor: string | null;
    renderer: string | null;
    rawVendor: string | null;
    source: string | null;
    isSoftwareRenderer: boolean | null;
    hasHybridMultiGpu: boolean | null;
    secondaryGpus: string[];
  };
  activeEncoder: {
    codec: string | null;
    implementation: string | null;
    mode: 'hardware' | 'software' | 'unknown';
    powerEfficientEncoder: boolean | null;
    verifiedNvidiaNvenc: boolean;
    isMixedSimulcast: boolean;
  };
  matchStatus: GpuEncoderMatchStatus;
  mismatchDetail: string | null;
}

export interface GpuDecoderIdentityReport {
  detectedGpu: {
    vendor: string | null;
    renderer: string | null;
    rawVendor: string | null;
    source: string | null;
    isSoftwareRenderer: boolean | null;
    hasHybridMultiGpu: boolean | null;
    secondaryGpus: string[];
  };
  activeDecoder: {
    codec: string | null;
    implementation: string | null;
    mode: 'hardware' | 'software' | 'unknown';
  };
}

export function buildGpuEncoderIdentityReport(params: {
  hardware: BlackHardwareProfile | null;
  diagnostics: LiveEncoderDiagnostics;
  verification: UniversalEncoderVerification;
}): GpuEncoderIdentityReport {
  const { hardware, diagnostics, verification } = params;
  const primary = hardware?.primaryGpu ?? null;
  const hasHybridMultiGpu = hardware ? hardware.environment.hasHybridMultiGpu : null;
  const secondaryGpus = hardware
    ? hardware.secondaryGpus
        .map((g) => g.renderer || g.vendor || '')
        .filter((s) => s.length > 0)
    : [];
  const isMixedSimulcast = isMixedSimulcastImplementation(
    diagnostics.encoderImplementation,
  );

  let matchStatus: GpuEncoderMatchStatus = 'unconfirmed';
  let mismatchDetail: string | null = null;

  if (isMixedSimulcast) {
    matchStatus = 'mixed-simulcast';
    mismatchDetail = `Simulcast híbrido detectado (${diagnostics.encoderImplementation ?? 'desconhecido'}): parte das camadas caiu para software/CPU.`;
  } else if (primary?.isSoftwareRenderer) {
    matchStatus = 'software-expected';
    mismatchDetail = 'Renderizador por software detectado no navegador.';
  } else if (diagnostics.encoderMode === 'software') {
    if (primary?.vendor === 'NVIDIA') {
      matchStatus = 'nvidia-software-fallback';
      mismatchDetail = `GPU NVIDIA detectada (${primary.renderer ?? 'NVIDIA'}), mas o encoder ativo está em software (${diagnostics.encoderImplementation ?? 'CPU'}) para ${diagnostics.codec ?? 'codec desconhecido'}.`;
    } else if (hasHybridMultiGpu) {
      matchStatus = 'hybrid-gpu-risk';
      mismatchDetail = `Sistema multi-GPU híbrido detectado com encoder em software (${diagnostics.encoderImplementation ?? 'CPU'}).`;
    } else {
      matchStatus = 'software-expected';
      mismatchDetail = `Encoder ativo em software (${diagnostics.encoderImplementation ?? 'CPU'}).`;
    }
  } else if (diagnostics.encoderMode === 'hardware') {
    if (hasHybridMultiGpu && !verification.isNvidiaNvenc && primary?.vendor !== 'NVIDIA') {
      matchStatus = 'hybrid-gpu-risk';
      mismatchDetail = `Hardware ativo (${diagnostics.encoderImplementation ?? 'HW'}), mas o navegador está em GPU integrada (${primary?.renderer ?? primary?.vendor ?? 'desconhecida'}) em sistema híbrido multi-GPU.`;
    } else {
      matchStatus = 'confirmed-match';
    }
  }

  return {
    detectedGpu: {
      vendor: primary?.vendor ?? null,
      renderer: primary?.renderer ?? null,
      rawVendor: primary?.rawVendor ?? null,
      source: primary?.source ?? null,
      isSoftwareRenderer: primary ? primary.isSoftwareRenderer : null,
      hasHybridMultiGpu,
      secondaryGpus,
    },
    activeEncoder: {
      codec: diagnostics.codec,
      implementation: diagnostics.encoderImplementation,
      mode: diagnostics.encoderMode,
      powerEfficientEncoder: diagnostics.powerEfficientEncoder ?? null,
      verifiedNvidiaNvenc: verification.isNvidiaNvenc,
      isMixedSimulcast,
    },
    matchStatus,
    mismatchDetail,
  };
}

export interface BlackEngineBroadcasterSnapshot {
  updatedAt: number;
  engineVersion: 'black-engine-universal-1.0';
  transport: 'livekit' | 'p2p';
  roomName: string | null;
  hardware: BlackHardwareProfile | null;
  gpuEncoderIdentity: GpuEncoderIdentityReport;
  encoder: {
    codec: string | null;
    verification: UniversalEncoderVerification;
    encodeTimeMs: number | null;
    frameBudgetMs: number;
    frameBudgetUtilizationPct: number | null;
    activeLayersCount: number;
    activeLayerRids: string[];
    qualityLimitationReason: string | null;
    qualityLimitationDurations: QualityLimitationDurations | null;
    framesDropped: number | null;
  };
  resolutionPipeline: SixStageResolutionPipeline;
  fpsPipeline: FiveStageFpsPipeline;
  sixStagePipeline: SixStagePipelineTelemetry;
  bitrate: {
    targetMbps: number | null;
    actualMbps: number | null;
    availableOutgoingMbps: number | null;
    manualLockMbps: number | null;
    boostScale: number | null;
    complexity: SceneComplexityEstimate;
  };
  network: NetworkEvaluationResult | null;
  adaptation: {
    encoderSettled: boolean | null;
    performanceProtectionStep: number;
    extraLayersDisabled: boolean;
    coordinationNote: string;
  };
  bottleneck: UniversalBottleneckCategory;
  bottleneckDetail: string | null;
  fourStageLoss: FourStageLossReport;
}

export interface BlackEngineViewerSnapshot {
  updatedAt: number;
  engineVersion: 'black-engine-universal-1.0';
  transport: 'livekit' | 'p2p';
  roomName: string | null;
  hardware: BlackHardwareProfile | null;
  gpuDecoderIdentity: GpuDecoderIdentityReport;
  decoder: {
    codec: string | null;
    mode: 'hardware' | 'software' | 'unknown';
    implementation: string | null;
    decodeTimeMs: number | null;
  };
  resolutionPipeline: SixStageResolutionPipeline;
  fpsPipeline: FiveStageFpsPipeline;
  sixStagePipeline: SixStagePipelineTelemetry;
  bitrate: {
    receivedMbps: number | null;
    availableIncomingMbps: number | null;
  };
  network: NetworkEvaluationResult | null;
  diagnosis: UniversalViewerDeliveryDiagnosis;
  continuity?: VideoContinuityTelemetrySummary | null;
  bottleneck: UniversalBottleneckCategory;
  bottleneckDetail: string | null;
}

export interface BlackEngineUniversalRegistry {
  broadcaster: BlackEngineBroadcasterSnapshot | null;
  viewer: BlackEngineViewerSnapshot | null;
}

declare global {
  interface Window {
    __BLACK_ENGINE_UNIVERSAL__?: BlackEngineUniversalRegistry;
  }
}

export function mapOriginBottleneckToUniversal(
  bottleneck: OriginBottleneck,
): UniversalBottleneckCategory {
  switch (bottleneck) {
    case 'capture':
      return 'capture';
    case 'cpu-encode':
      return 'cpu-encode';
    case 'gpu-encode':
      return 'gpu-encode';
    case 'network':
      return 'network';
    default:
      return 'none';
  }
}

/**
 * Coordinates adaptation between AdaptiveEncoderSessionManager and
 * BroadcasterPerformanceProtectionController so they never fight each other:
 * while codec probing is actively switching/settling, performance scaling waits.
 */
export function shouldDeferPerformanceScaleDuringCodecProbe(params: {
  encoderSettled: boolean | null;
  encoderSwitchInFlight: boolean;
  hasAlternativeCodecCandidate: boolean;
  encoderMode: 'hardware' | 'software' | 'unknown';
  isMixedSimulcast?: boolean;
  hasActiveExtraLayers?: boolean;
}): { defer: boolean; note: string } {
  if (params.encoderSwitchInFlight) {
    return {
      defer: true,
      note: 'Troca de codec em andamento — escalonamento de resolução pausado.',
    };
  }
  if (params.isMixedSimulcast && params.hasActiveExtraLayers) {
    return {
      defer: false,
      note: 'Simulcast híbrido detectado — liberando descarte imediato de camadas extras para preservar encoder em hardware.',
    };
  }
  if (
    params.encoderSettled === false &&
    params.hasAlternativeCodecCandidate &&
    params.encoderMode === 'software'
  ) {
    return {
      defer: true,
      note: 'Aguardando sonda de codec em hardware antes de reduzir resolução.',
    };
  }
  return {
    defer: false,
    note: 'Controladores sincronizados em regime estável.',
  };
}

export function buildBroadcasterUniversalSnapshot(params: {
  updatedAt?: number;
  transport: 'livekit' | 'p2p';
  roomName: string | null;
  targetQuality: StreamQuality;
  targetFps: StreamFps;
  hardware: BlackHardwareProfile | null;
  diagnostics: LiveEncoderDiagnostics;
  verification: UniversalEncoderVerification;
  complexity: SceneComplexityEstimate;
  network: NetworkEvaluationResult | null;
  manualBitrateMbps?: number | null;
  blackBoost?: BlackBoostTelemetry | null;
  performanceProtection?: PerformanceProtectionState | null;
  encoderSettled?: boolean | null;
  coordinationNote?: string;
  publishedWidth?: number | null;
  publishedHeight?: number | null;
}): BlackEngineBroadcasterSnapshot {
  const updatedAt = params.updatedAt ?? Date.now();
  const diag = params.diagnostics;
  const frameBudgetMs = computeFrameBudgetMs(params.targetFps);
  const frameBudgetUtilizationPct =
    diag.encodeTimeMs !== null
      ? Math.round((diag.encodeTimeMs / frameBudgetMs) * 100)
      : null;

  const resolutionPipeline = buildSixStageResolutionPipeline({
    requestedQuality: params.targetQuality,
    captured: { width: diag.sourceWidth, height: diag.sourceHeight },
    encoded: { width: diag.txWidth, height: diag.txHeight },
    published: {
      width: params.publishedWidth ?? diag.txWidth,
      height: params.publishedHeight ?? diag.txHeight,
    },
  });

  const fpsPipeline = buildFiveStageFpsPipeline({
    targetFps: params.targetFps,
    captureFps: diag.mediaSourceFps ?? diag.captureFps,
    encodeFps: diag.encodeFps,
    publishedFps: diag.sentFps,
  });

  const sixStagePipeline = buildSixStagePipelineTelemetry({
    targetQuality: params.targetQuality,
    targetFps: params.targetFps,
    captureWidth: diag.sourceWidth,
    captureHeight: diag.sourceHeight,
    captureRealFps: diag.mediaSourceFps,
    trackSettingsFps: diag.trackSettingsFps,
    encoderInputWidth: diag.sourceWidth,
    encoderInputHeight: diag.sourceHeight,
    encoderInputFps: diag.mediaSourceFps,
    encodedWidth: diag.txWidth,
    encodedHeight: diag.txHeight,
    encodeFps: diag.encodeFps,
    encodeTimeMs: diag.encodeTimeMs,
    framesDropped: diag.framesDropped,
    codec: diag.codec,
    encoderImplementation: diag.encoderImplementation,
    encoderMode: diag.encoderMode,
    sentWidth: params.publishedWidth ?? diag.txWidth,
    sentHeight: params.publishedHeight ?? diag.txHeight,
    sentFps: diag.sentFps,
    sentBitrateBps: diag.bitrateBps,
    qualityLimitationReason: diag.qualityLimitationReason,
  });

  const gpuEncoderIdentity = buildGpuEncoderIdentityReport({
    hardware: params.hardware,
    diagnostics: diag,
    verification: params.verification,
  });

  let bottleneck = mapOriginBottleneckToUniversal(diag.bottleneck);
  if (
    bottleneck === 'none' &&
    params.network &&
    (params.network.congestionState === 'congested' || params.network.congestionState === 'severe')
  ) {
    bottleneck = 'network';
  }

  let bottleneckDetail: string | null = null;
  if (bottleneck === 'capture') {
    bottleneckDetail =
      fpsPipeline.dropReason ??
      resolutionPipeline.divergenceReason ??
      'Captura limitada pela janela/monitor ou sistema operacional.';
  } else if (bottleneck === 'cpu-encode') {
    bottleneckDetail = `Codificação em CPU (${diag.encoderImplementation ?? 'software'}) usando ${diag.encodeTimeMs ?? '?'} ms/frame (orçamento ${frameBudgetMs} ms).`;
  } else if (bottleneck === 'gpu-encode') {
    bottleneckDetail = `Encoder de GPU (${diag.encoderImplementation ?? 'hardware'}) próximo do limite (${diag.encodeTimeMs ?? '?'} ms/frame vs orçamento ${frameBudgetMs} ms).`;
  } else if (bottleneck === 'network') {
    bottleneckDetail = params.network?.reason ?? 'Limitação de rede/upload detectada.';
  } else if (resolutionPipeline.divergenceReason) {
    bottleneckDetail = resolutionPipeline.divergenceReason;
  }

  const fourStageLoss = buildFourStageLossReport({
    targetQuality: params.targetQuality,
    targetFps: params.targetFps,
    hardware: params.hardware,
    diagnostics: diag,
    verification: params.verification,
    network: params.network,
  });

  return {
    updatedAt,
    engineVersion: 'black-engine-universal-1.0',
    transport: params.transport,
    roomName: params.roomName,
    hardware: params.hardware,
    gpuEncoderIdentity,
    encoder: {
      codec: diag.codec,
      verification: params.verification,
      encodeTimeMs: diag.encodeTimeMs,
      frameBudgetMs,
      frameBudgetUtilizationPct,
      activeLayersCount: diag.activeLayersCount ?? 0,
      activeLayerRids: diag.activeLayerRids,
      qualityLimitationReason: diag.qualityLimitationReason,
      qualityLimitationDurations: diag.qualityLimitationDurations,
      framesDropped: diag.framesDropped,
    },
    resolutionPipeline,
    fpsPipeline,
    sixStagePipeline,
    bitrate: {
      targetMbps:
        diag.senderMaxBitrateBps !== null ? bpsToMbps(diag.senderMaxBitrateBps) : null,
      actualMbps: diag.bitrateBps !== null ? bpsToMbps(diag.bitrateBps) : null,
      availableOutgoingMbps:
        diag.availableOutgoingBitrate !== null
          ? bpsToMbps(diag.availableOutgoingBitrate)
          : null,
      manualLockMbps: params.manualBitrateMbps ?? null,
      boostScale: params.blackBoost?.boostScale ?? null,
      complexity: params.complexity,
    },
    network: params.network,
    adaptation: {
      encoderSettled: params.encoderSettled ?? null,
      performanceProtectionStep: params.performanceProtection?.scaleStep ?? 1,
      extraLayersDisabled: params.performanceProtection?.extraLayersDisabled ?? false,
      coordinationNote:
        params.coordinationNote ?? 'Controladores sincronizados em regime estável.',
    },
    bottleneck,
    bottleneckDetail,
    fourStageLoss,
  };
}

export function buildViewerUniversalSnapshot(params: {
  updatedAt?: number;
  transport: 'livekit' | 'p2p';
  roomName: string | null;
  requestedQuality: StreamQuality;
  targetFps: StreamFps;
  hardware: BlackHardwareProfile | null;
  telemetry: ViewerInternalTelemetry | null;
  network: NetworkEvaluationResult | null;
  diagnosis: UniversalViewerDeliveryDiagnosis;
  originCaptured?: { width: number | null; height: number | null };
  originEncoded?: { width: number | null; height: number | null };
  publishedMax?: { width: number | null; height: number | null };
  rendered?: { width: number | null; height: number | null };
  originCaptureFps?: number | null;
  originTrackSettingsFps?: number | null;
  originEncodeFps?: number | null;
  originSentFps?: number | null;
  originEncodeTimeMs?: number | null;
  originFramesDropped?: number | null;
  originBitrateBps?: number | null;
  originCodec?: string | null;
  originEncoderImplementation?: string | null;
  originEncoderMode?: 'hardware' | 'software' | 'unknown';
  originQualityLimitationReason?: string | null;
  continuity?: VideoContinuityTelemetrySummary | null;
}): BlackEngineViewerSnapshot {
  const updatedAt = params.updatedAt ?? Date.now();
  const t = params.telemetry;

  const resolutionPipeline = buildSixStageResolutionPipeline({
    requestedQuality: params.requestedQuality,
    captured: params.originCaptured ?? { width: null, height: null },
    encoded: params.originEncoded ?? { width: null, height: null },
    published: params.publishedMax ?? { width: null, height: null },
    received: { width: t?.receivedWidth ?? null, height: t?.receivedHeight ?? null },
    rendered: params.rendered ?? { width: null, height: null },
  });

  const fpsPipeline = buildFiveStageFpsPipeline({
    targetFps: params.targetFps,
    captureFps: params.originCaptureFps ?? null,
    encodeFps: params.originEncodeFps ?? null,
    publishedFps: params.originSentFps ?? null,
    receivedFps: t?.receivedFps ?? null,
    renderedFps: t?.renderedFps ?? null,
  });

  const sixStagePipeline = buildSixStagePipelineTelemetry({
    targetQuality: params.requestedQuality,
    targetFps: params.targetFps,
    captureWidth: params.originCaptured?.width ?? null,
    captureHeight: params.originCaptured?.height ?? null,
    captureRealFps: params.originCaptureFps ?? null,
    trackSettingsFps: params.originTrackSettingsFps ?? null,
    encoderInputWidth: params.originCaptured?.width ?? null,
    encoderInputHeight: params.originCaptured?.height ?? null,
    encoderInputFps: params.originCaptureFps ?? null,
    encodedWidth: params.originEncoded?.width ?? null,
    encodedHeight: params.originEncoded?.height ?? null,
    encodeFps: params.originEncodeFps ?? null,
    encodeTimeMs: params.originEncodeTimeMs ?? null,
    framesDropped: params.originFramesDropped ?? null,
    codec: params.originCodec ?? null,
    encoderImplementation: params.originEncoderImplementation ?? null,
    encoderMode: params.originEncoderMode ?? 'unknown',
    sentWidth: params.publishedMax?.width ?? null,
    sentHeight: params.publishedMax?.height ?? null,
    sentFps: params.originSentFps ?? null,
    sentBitrateBps: params.originBitrateBps ?? null,
    qualityLimitationReason: params.originQualityLimitationReason ?? null,
    receivedWidth: t?.receivedWidth ?? null,
    receivedHeight: t?.receivedHeight ?? null,
    receivedFps: t?.receivedFps ?? null,
    decodedFps: t?.decodedFps ?? null,
    receivedBitrateBps: t?.receivedBitrateBps ?? null,
    packetsLostDelta: t?.packetsLostDelta ?? null,
    jitterMs: t ? t.jitterMs : null,
    renderedWidth: params.rendered?.width ?? null,
    renderedHeight: params.rendered?.height ?? null,
    renderedFps: t?.renderedFps ?? null,
    playbackDroppedDelta: t?.playbackDroppedDelta ?? null,
    decoderImplementation: t?.decoderImplementation ?? null,
    decoderMode: t?.decoderMode ?? 'unknown',
  });

  const primaryGpu = params.hardware?.primaryGpu ?? null;
  const gpuDecoderIdentity: GpuDecoderIdentityReport = {
    detectedGpu: {
      vendor: primaryGpu?.vendor ?? null,
      renderer: primaryGpu?.renderer ?? null,
      rawVendor: primaryGpu?.rawVendor ?? null,
      source: primaryGpu?.source ?? null,
      isSoftwareRenderer: primaryGpu ? primaryGpu.isSoftwareRenderer : null,
      hasHybridMultiGpu: params.hardware ? params.hardware.environment.hasHybridMultiGpu : null,
      secondaryGpus: params.hardware
        ? params.hardware.secondaryGpus
            .map((g) => g.renderer || g.vendor || '')
            .filter((s) => s.length > 0)
        : [],
    },
    activeDecoder: {
      codec: t?.codec ?? null,
      implementation: t?.decoderImplementation ?? null,
      mode: t?.decoderMode ?? 'unknown',
    },
  };

  let bottleneck: UniversalBottleneckCategory = 'none';
  if (params.diagnosis.category === 'decode') bottleneck = 'decode';
  else if (params.diagnosis.category === 'render') bottleneck = 'render';
  else if (params.diagnosis.category === 'network' || params.diagnosis.category === 'sfu-layer') {
    bottleneck = 'network';
  } else if (params.diagnosis.category === 'capture') bottleneck = 'capture';
  else if (params.diagnosis.category === 'encode') bottleneck = 'gpu-encode';

  return {
    updatedAt,
    engineVersion: 'black-engine-universal-1.0',
    transport: params.transport,
    roomName: params.roomName,
    hardware: params.hardware,
    gpuDecoderIdentity,
    decoder: {
      codec: t?.codec ?? null,
      mode: t?.decoderMode ?? 'unknown',
      implementation: t?.decoderImplementation ?? null,
      decodeTimeMs: t?.decodeTimeMs ?? null,
    },
    resolutionPipeline,
    fpsPipeline,
    sixStagePipeline,
    bitrate: {
      receivedMbps:
        t?.receivedBitrateBps !== null && t?.receivedBitrateBps !== undefined
          ? bpsToMbps(t.receivedBitrateBps)
          : null,
      availableIncomingMbps:
        t?.availableIncomingBitrateBps !== null && t?.availableIncomingBitrateBps !== undefined
          ? bpsToMbps(t.availableIncomingBitrateBps)
          : null,
    },
    network: params.network,
    diagnosis: params.diagnosis,
    continuity: params.continuity ?? null,
    bottleneck,
    bottleneckDetail:
      params.diagnosis.technicalReason ??
      resolutionPipeline.divergenceReason ??
      fpsPipeline.dropReason,
  };
}

function getGlobalEngineRegistry(): BlackEngineUniversalRegistry | null {
  if (typeof window === 'undefined') return null;
  if (!window.__BLACK_ENGINE_UNIVERSAL__) {
    window.__BLACK_ENGINE_UNIVERSAL__ = {
      broadcaster: null,
      viewer: null,
    };
  }
  return window.__BLACK_ENGINE_UNIVERSAL__;
}

export function publishBroadcasterUniversalSnapshot(
  snapshot: BlackEngineBroadcasterSnapshot | null,
): void {
  const reg = getGlobalEngineRegistry();
  if (reg) {
    reg.broadcaster = snapshot;
  }
}

export function publishViewerUniversalSnapshot(
  snapshot: BlackEngineViewerSnapshot | null,
): void {
  const reg = getGlobalEngineRegistry();
  if (reg) {
    reg.viewer = snapshot;
  }
}
