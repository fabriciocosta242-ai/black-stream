import type { StreamFps, StreamQuality, SupportedVideoCodec } from '../../shared/types';
import { getBitrateForPreset, QUALITY_PRESETS } from '../../shared/types';

export interface ResolutionDimensions {
  width: number | null;
  height: number | null;
}

export type ResolutionPipelineStage =
  | 'requested'
  | 'captured'
  | 'encoded'
  | 'published'
  | 'received'
  | 'rendered';

export interface SixStageResolutionPipeline {
  requested: ResolutionDimensions;
  captured: ResolutionDimensions;
  encoded: ResolutionDimensions;
  published: ResolutionDimensions;
  received: ResolutionDimensions;
  rendered: ResolutionDimensions;
  matchesRequested: boolean;
  divergenceStage: ResolutionPipelineStage | null;
  divergenceReason: string | null;
}

export type FpsPipelineStage =
  | 'capture'
  | 'encode'
  | 'publish'
  | 'receive'
  | 'render';

export interface FiveStageFpsPipeline {
  targetFps: StreamFps;
  captureFps: number | null;
  encodeFps: number | null;
  publishedFps: number | null;
  receivedFps: number | null;
  renderedFps: number | null;
  matchesTarget: boolean;
  dropStage: FpsPipelineStage | null;
  dropReason: string | null;
}

export type SceneComplexityLevel = 'static' | 'low' | 'moderate' | 'high' | 'extreme';

export interface SceneComplexityEstimate {
  level: SceneComplexityLevel;
  /** Multiplier relative to baseline bitrate (0.85 static .. 1.25 extreme high-motion gaming) */
  bitrateFactor: number;
  avgQpPerFrame: number | null;
  utilizationRatio: number | null;
}

export interface SmartBitrateRecommendation {
  baselineBps: number;
  recommendedBps: number;
  minSafeBps: number;
  maxOptimalBps: number;
  codecEfficiencyFactor: number;
  complexityFactor: number;
  headroomCappedBps: number | null;
  recommendedMbps: number;
  recommendedMBps: number;
}

const CODEC_EFFICIENCY_MULTIPLIER: Record<SupportedVideoCodec, number> = {
  av1: 0.78,
  h265: 0.85,
  vp9: 0.88,
  h264: 1.0,
  vp8: 1.12,
};

/**
 * Strict unit conversion helpers so megabits/sec (Mbps) and megabytes/sec (MB/s)
 * are never confused anywhere in diagnostics or telemetry.
 */
export function bpsToMbps(bps: number): number {
  if (!Number.isFinite(bps) || bps <= 0) return 0;
  return Number((bps / 1_000_000).toFixed(2));
}

export function bpsToMBps(bps: number): number {
  if (!Number.isFinite(bps) || bps <= 0) return 0;
  return Number((bps / 8_000_000).toFixed(2));
}

export function mbpsToBps(mbps: number): number {
  if (!Number.isFinite(mbps) || mbps <= 0) return 0;
  return Math.round(mbps * 1_000_000);
}

export function formatBitrateMbps(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps) || bps <= 0) return '—';
  const mbps = bps / 1_000_000;
  return mbps >= 10 ? `${mbps.toFixed(1)} Mbps` : `${mbps.toFixed(2)} Mbps`;
}

/**
 * Real per-frame time budget for a target FPS:
 * 30 FPS -> 33.3 ms, 60 FPS -> 16.7 ms, 90 FPS -> 11.1 ms, 120 FPS -> 8.3 ms.
 */
export function computeFrameBudgetMs(targetFps: StreamFps): number {
  return Number((1000 / Math.max(1, targetFps)).toFixed(2));
}

/**
 * Evaluates scene motion/complexity from real WebRTC outbound-rtp stats:
 * - qpSum / framesEncodedDelta (higher QP indicates harder-to-compress motion/detail)
 * - actual bitrate utilization vs target bitrate
 */
export function estimateSceneComplexity(params: {
  qpDelta?: number | null;
  framesEncodedDelta?: number | null;
  actualBitrateBps?: number | null;
  targetBitrateBps?: number | null;
  codec?: SupportedVideoCodec | string | null;
}): SceneComplexityEstimate {
  const { qpDelta, framesEncodedDelta, actualBitrateBps, targetBitrateBps, codec } = params;
  const normalizedCodec = (codec || 'h264').toLowerCase();

  let avgQpPerFrame: number | null = null;
  if (
    typeof qpDelta === 'number' &&
    typeof framesEncodedDelta === 'number' &&
    qpDelta >= 0 &&
    framesEncodedDelta > 0
  ) {
    avgQpPerFrame = Number((qpDelta / framesEncodedDelta).toFixed(1));
  }

  let utilizationRatio: number | null = null;
  if (
    typeof actualBitrateBps === 'number' &&
    typeof targetBitrateBps === 'number' &&
    actualBitrateBps >= 0 &&
    targetBitrateBps > 0
  ) {
    utilizationRatio = Number((actualBitrateBps / targetBitrateBps).toFixed(2));
  }

  // QP ranges differ by codec: H.264 uses 0..51, VP8/VP9/AV1 use 0..63 (or 0..255 q-index in WebRTC)
  const isH264 = normalizedCodec.includes('264');
  const highQpThreshold = isH264 ? 34 : 110;
  const extremeQpThreshold = isH264 ? 41 : 155;
  const lowQpThreshold = isH264 ? 18 : 40;

  if (avgQpPerFrame !== null) {
    if (avgQpPerFrame >= extremeQpThreshold && (utilizationRatio === null || utilizationRatio >= 0.8)) {
      return { level: 'extreme', bitrateFactor: 1.25, avgQpPerFrame, utilizationRatio };
    }
    if (avgQpPerFrame >= highQpThreshold && (utilizationRatio === null || utilizationRatio >= 0.65)) {
      return { level: 'high', bitrateFactor: 1.14, avgQpPerFrame, utilizationRatio };
    }
    if (avgQpPerFrame <= lowQpThreshold && utilizationRatio !== null && utilizationRatio < 0.35) {
      return { level: 'static', bitrateFactor: 0.9, avgQpPerFrame, utilizationRatio };
    }
    if (avgQpPerFrame <= lowQpThreshold) {
      return { level: 'low', bitrateFactor: 0.96, avgQpPerFrame, utilizationRatio };
    }
    return { level: 'moderate', bitrateFactor: 1.04, avgQpPerFrame, utilizationRatio };
  }

  if (utilizationRatio !== null) {
    if (utilizationRatio >= 0.92) {
      return { level: 'high', bitrateFactor: 1.14, avgQpPerFrame: null, utilizationRatio };
    }
    if (utilizationRatio < 0.25) {
      return { level: 'static', bitrateFactor: 0.92, avgQpPerFrame: null, utilizationRatio };
    }
    if (utilizationRatio < 0.5) {
      return { level: 'low', bitrateFactor: 0.98, avgQpPerFrame: null, utilizationRatio };
    }
    return { level: 'moderate', bitrateFactor: 1.04, avgQpPerFrame: null, utilizationRatio };
  }

  return { level: 'moderate', bitrateFactor: 1.0, avgQpPerFrame: null, utilizationRatio: null };
}

/**
 * Computes smart target bitrate envelope across 720p/1080p/1440p and 30/60/90/120 FPS,
 * incorporating codec efficiency, scene motion/complexity, and available upload headroom.
 */
export function computeSmartBitrateRecommendation(params: {
  quality: StreamQuality;
  fps: StreamFps;
  codec?: SupportedVideoCodec | null;
  complexity?: SceneComplexityEstimate | null;
  availableOutgoingBitrateBps?: number | null;
  manualBitrateMbps?: number | null;
}): SmartBitrateRecommendation {
  const {
    quality,
    fps,
    codec = 'h264',
    complexity = null,
    availableOutgoingBitrateBps = null,
    manualBitrateMbps = null,
  } = params;

  const baselineBps = getBitrateForPreset(quality, fps);
  const codecFactor = codec ? (CODEC_EFFICIENCY_MULTIPLIER[codec] ?? 1.0) : 1.0;
  const complexityFactor = complexity?.bitrateFactor ?? 1.0;

  if (
    typeof manualBitrateMbps === 'number' &&
    Number.isFinite(manualBitrateMbps) &&
    manualBitrateMbps > 0
  ) {
    const manualBps = mbpsToBps(manualBitrateMbps);
    return {
      baselineBps,
      recommendedBps: manualBps,
      minSafeBps: Math.round(manualBps * 0.75),
      maxOptimalBps: manualBps,
      codecEfficiencyFactor: codecFactor,
      complexityFactor,
      headroomCappedBps: null,
      recommendedMbps: bpsToMbps(manualBps),
      recommendedMBps: bpsToMBps(manualBps),
    };
  }

  const minSafeBps = Math.round(baselineBps * 0.75);
  const maxOptimalBps = Math.round(baselineBps * 1.55 * codecFactor);
  let targetBps = Math.round(baselineBps * codecFactor * complexityFactor);

  // Never drop below baseline when healthy; only allow codec/static trim to stay >= 0.85 * baseline
  targetBps = Math.max(Math.round(baselineBps * 0.85), Math.min(maxOptimalBps, targetBps));

  let headroomCappedBps: number | null = null;
  if (
    typeof availableOutgoingBitrateBps === 'number' &&
    Number.isFinite(availableOutgoingBitrateBps) &&
    availableOutgoingBitrateBps > 0
  ) {
    // Keep 20% safety headroom below measured BWE to avoid saturating upload queue
    const safeHeadroom = Math.round(availableOutgoingBitrateBps * 0.8);
    if (safeHeadroom < targetBps) {
      headroomCappedBps = Math.max(minSafeBps, safeHeadroom);
      targetBps = headroomCappedBps;
    }
  }

  return {
    baselineBps,
    recommendedBps: targetBps,
    minSafeBps,
    maxOptimalBps,
    codecEfficiencyFactor: codecFactor,
    complexityFactor,
    headroomCappedBps,
    recommendedMbps: bpsToMbps(targetBps),
    recommendedMBps: bpsToMBps(targetBps),
  };
}

function dimsBelow(
  actual: ResolutionDimensions,
  referenceHeight: number,
  toleranceRatio = 0.88,
): boolean {
  if (actual.height === null || actual.height <= 0) return false;
  return actual.height < Math.round(referenceHeight * toleranceRatio);
}

/**
 * Tracks all 6 stages of the resolution pipeline:
 * requested -> captured -> encoded -> published -> received -> rendered
 */
export function buildSixStageResolutionPipeline(params: {
  requestedQuality: StreamQuality;
  captured: ResolutionDimensions;
  encoded: ResolutionDimensions;
  published: ResolutionDimensions;
  received?: ResolutionDimensions;
  rendered?: ResolutionDimensions;
}): SixStageResolutionPipeline {
  const preset = QUALITY_PRESETS[params.requestedQuality];
  const requested: ResolutionDimensions = {
    width: preset.width,
    height: preset.height,
  };
  const received = params.received ?? { width: null, height: null };
  const rendered = params.rendered ?? { width: null, height: null };

  let divergenceStage: ResolutionPipelineStage | null = null;
  let divergenceReason: string | null = null;

  if (dimsBelow(params.captured, preset.height)) {
    divergenceStage = 'captured';
    divergenceReason = `Captura entregou ${params.captured.width ?? '?'}×${params.captured.height} (abaixo de ${preset.width}×${preset.height} — janela menor ou escala DPI do sistema).`;
  } else if (
    params.encoded.height !== null &&
    dimsBelow(
      params.encoded,
      Math.min(preset.height, params.captured.height ?? preset.height),
    )
  ) {
    divergenceStage = 'encoded';
    divergenceReason = `Encoder reduziu saída para ${params.encoded.width ?? '?'}×${params.encoded.height} (limitação de CPU/GPU ou scaleResolutionDownBy).`;
  } else if (
    params.published.height !== null &&
    dimsBelow(
      params.published,
      Math.min(preset.height, params.encoded.height ?? preset.height),
    )
  ) {
    divergenceStage = 'published';
    divergenceReason = `Camada máxima publicada (${params.published.width ?? '?'}×${params.published.height}) está abaixo da resolução codificada.`;
  } else if (
    received.height !== null &&
    dimsBelow(
      received,
      Math.min(preset.height, params.published.height ?? preset.height),
    )
  ) {
    divergenceStage = 'received';
    divergenceReason = `Espectador está recebendo ${received.width ?? '?'}×${received.height} em vez de ${preset.width}×${preset.height} (camada SFU ou BWE).`;
  } else if (
    rendered.height !== null &&
    received.height !== null &&
    dimsBelow(rendered, received.height, 0.85)
  ) {
    divergenceStage = 'rendered';
    divergenceReason = `Player renderizando ${rendered.width ?? '?'}×${rendered.height} abaixo do vídeo recebido (${received.width ?? '?'}×${received.height}).`;
  }

  return {
    requested,
    captured: params.captured,
    encoded: params.encoded,
    published: params.published,
    received,
    rendered,
    matchesRequested: divergenceStage === null,
    divergenceStage,
    divergenceReason,
  };
}

/**
 * Tracks all 5 stages of the frame rate pipeline:
 * capture -> encode -> publish -> receive -> render
 */
export function buildFiveStageFpsPipeline(params: {
  targetFps: StreamFps;
  captureFps: number | null;
  encodeFps: number | null;
  publishedFps: number | null;
  receivedFps?: number | null;
  renderedFps?: number | null;
}): FiveStageFpsPipeline {
  const {
    targetFps,
    captureFps,
    encodeFps,
    publishedFps,
    receivedFps = null,
    renderedFps = null,
  } = params;

  const threshold = Math.round(targetFps * 0.82);
  let dropStage: FpsPipelineStage | null = null;
  let dropReason: string | null = null;

  if (captureFps !== null && captureFps > 0 && captureFps < threshold) {
    dropStage = 'capture';
    dropReason = `Captura em ${captureFps} FPS (meta: ${targetFps} FPS — taxa da fonte ou limite do navegador/SO).`;
  } else if (
    encodeFps !== null &&
    encodeFps > 0 &&
    encodeFps < Math.min(threshold, captureFps ? Math.round(captureFps * 0.85) : threshold)
  ) {
    dropStage = 'encode';
    dropReason = `Codificação em ${encodeFps} FPS (captura: ${captureFps ?? '?'} FPS, meta: ${targetFps} FPS).`;
  } else if (
    publishedFps !== null &&
    publishedFps > 0 &&
    publishedFps < Math.min(threshold, encodeFps ? Math.round(encodeFps * 0.85) : threshold)
  ) {
    dropStage = 'publish';
    dropReason = `Envio em ${publishedFps} FPS (codificado: ${encodeFps ?? '?'} FPS — congestão de envio/pacing).`;
  } else if (
    receivedFps !== null &&
    receivedFps > 0 &&
    receivedFps < Math.min(threshold, publishedFps ? Math.round(publishedFps * 0.85) : threshold)
  ) {
    dropStage = 'receive';
    dropReason = `Recepção em ${receivedFps} FPS (meta: ${targetFps} FPS — perda de pacotes ou limite de camada).`;
  } else if (
    renderedFps !== null &&
    renderedFps > 0 &&
    receivedFps !== null &&
    renderedFps < Math.round(receivedFps * 0.82)
  ) {
    dropStage = 'render';
    dropReason = `Renderização em ${renderedFps} FPS abaixo da recepção (${receivedFps} FPS — gargalo local de decodificação/GPU).`;
  }

  return {
    targetFps,
    captureFps,
    encodeFps,
    publishedFps,
    receivedFps,
    renderedFps,
    matchesTarget: dropStage === null,
    dropStage,
    dropReason,
  };
}

export interface PipelineStageMetrics {
  width: number | null;
  height: number | null;
  fps: number | null;
  available: boolean;
}

export interface SixStagePipelineTelemetry {
  targetQuality: StreamQuality;
  targetWidth: number;
  targetHeight: number;
  targetFps: StreamFps;
  /** Etapa 1: Captura real (media-source; trackSettingsFps separado para não mascarar) */
  stage1Capture: PipelineStageMetrics & {
    trackSettingsFps: number | null;
  };
  /** Etapa 2: Entrada recebida pelo encoder (media-source real) */
  stage2EncoderInput: PipelineStageMetrics;
  /** Etapa 3: Saída efetivamente codificada (framesEncoded delta) */
  stage3EncoderOutput: PipelineStageMetrics & {
    encodeTimeMs: number | null;
    framesDropped: number | null;
    codec: string | null;
    encoderImplementation: string | null;
    encoderMode: 'hardware' | 'software' | 'unknown';
  };
  /** Etapa 4: Envio real via WebRTC (framesSent delta — nunca copiado de encodeFps) */
  stage4WebRtcSend: PipelineStageMetrics & {
    bitrateBps: number | null;
    qualityLimitationReason: string | null;
  };
  /** Etapa 5: Recepção no espectador (framesReceived delta; decodedFps separado) */
  stage5ViewerReceive: PipelineStageMetrics & {
    decodedFps: number | null;
    receivedBitrateBps: number | null;
    packetsLostDelta: number | null;
    jitterMs: number | null;
  };
  /** Etapa 6: Renderização real no player (rvfc / VideoPlaybackQuality) */
  stage6ViewerRender: PipelineStageMetrics & {
    playbackDroppedDelta: number | null;
    decoderImplementation: string | null;
    decoderMode: 'hardware' | 'software' | 'unknown';
  };
}

function toValidMetricNumber(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

/**
 * Builds an independent 6-stage pipeline telemetry report separating resolution and FPS
 * at every stage without ever fabricating or duplicating unavailable metrics.
 */
export function buildSixStagePipelineTelemetry(params: {
  targetQuality: StreamQuality;
  targetFps: StreamFps;
  captureWidth?: number | null;
  captureHeight?: number | null;
  captureRealFps?: number | null;
  trackSettingsFps?: number | null;
  encoderInputWidth?: number | null;
  encoderInputHeight?: number | null;
  encoderInputFps?: number | null;
  encodedWidth?: number | null;
  encodedHeight?: number | null;
  encodeFps?: number | null;
  encodeTimeMs?: number | null;
  framesDropped?: number | null;
  codec?: string | null;
  encoderImplementation?: string | null;
  encoderMode?: 'hardware' | 'software' | 'unknown';
  sentWidth?: number | null;
  sentHeight?: number | null;
  sentFps?: number | null;
  sentBitrateBps?: number | null;
  qualityLimitationReason?: string | null;
  receivedWidth?: number | null;
  receivedHeight?: number | null;
  receivedFps?: number | null;
  decodedFps?: number | null;
  receivedBitrateBps?: number | null;
  packetsLostDelta?: number | null;
  jitterMs?: number | null;
  renderedWidth?: number | null;
  renderedHeight?: number | null;
  renderedFps?: number | null;
  playbackDroppedDelta?: number | null;
  decoderImplementation?: string | null;
  decoderMode?: 'hardware' | 'software' | 'unknown';
}): SixStagePipelineTelemetry {
  const preset = QUALITY_PRESETS[params.targetQuality];

  const capW = toValidMetricNumber(params.captureWidth);
  const capH = toValidMetricNumber(params.captureHeight);
  const capRealFps = toValidMetricNumber(params.captureRealFps);
  const trackFps = toValidMetricNumber(params.trackSettingsFps);

  const encInW = toValidMetricNumber(params.encoderInputWidth);
  const encInH = toValidMetricNumber(params.encoderInputHeight);
  const encInFps = toValidMetricNumber(params.encoderInputFps);

  const encOutW = toValidMetricNumber(params.encodedWidth);
  const encOutH = toValidMetricNumber(params.encodedHeight);
  const encOutFps = toValidMetricNumber(params.encodeFps);

  const sentW = toValidMetricNumber(params.sentWidth);
  const sentH = toValidMetricNumber(params.sentHeight);
  const sentFps = toValidMetricNumber(params.sentFps);

  const recvW = toValidMetricNumber(params.receivedWidth);
  const recvH = toValidMetricNumber(params.receivedHeight);
  const recvFps = toValidMetricNumber(params.receivedFps);
  const decFps = toValidMetricNumber(params.decodedFps);

  const rendW = toValidMetricNumber(params.renderedWidth);
  const rendH = toValidMetricNumber(params.renderedHeight);
  const rendFps = toValidMetricNumber(params.renderedFps);

  return {
    targetQuality: params.targetQuality,
    targetWidth: preset.width,
    targetHeight: preset.height,
    targetFps: params.targetFps,
    stage1Capture: {
      width: capW,
      height: capH,
      fps: capRealFps,
      trackSettingsFps: trackFps,
      available: capRealFps !== null || (capW !== null && capH !== null),
    },
    stage2EncoderInput: {
      width: encInW,
      height: encInH,
      fps: encInFps,
      available: encInFps !== null || (encInW !== null && encInH !== null),
    },
    stage3EncoderOutput: {
      width: encOutW,
      height: encOutH,
      fps: encOutFps,
      encodeTimeMs: toValidMetricNumber(params.encodeTimeMs),
      framesDropped: toValidMetricNumber(params.framesDropped),
      codec: params.codec ?? null,
      encoderImplementation: params.encoderImplementation ?? null,
      encoderMode: params.encoderMode ?? 'unknown',
      available: encOutFps !== null || (encOutW !== null && encOutH !== null),
    },
    stage4WebRtcSend: {
      width: sentW,
      height: sentH,
      fps: sentFps,
      bitrateBps: toValidMetricNumber(params.sentBitrateBps),
      qualityLimitationReason: params.qualityLimitationReason ?? null,
      available: sentFps !== null || toValidMetricNumber(params.sentBitrateBps) !== null,
    },
    stage5ViewerReceive: {
      width: recvW,
      height: recvH,
      fps: recvFps,
      decodedFps: decFps,
      receivedBitrateBps: toValidMetricNumber(params.receivedBitrateBps),
      packetsLostDelta: toValidMetricNumber(params.packetsLostDelta),
      jitterMs: toValidMetricNumber(params.jitterMs),
      available: recvFps !== null || decFps !== null || (recvW !== null && recvH !== null),
    },
    stage6ViewerRender: {
      width: rendW,
      height: rendH,
      fps: rendFps,
      playbackDroppedDelta: toValidMetricNumber(params.playbackDroppedDelta),
      decoderImplementation: params.decoderImplementation ?? null,
      decoderMode: params.decoderMode ?? 'unknown',
      available: rendFps !== null || (rendW !== null && rendH !== null),
    },
  };
}

