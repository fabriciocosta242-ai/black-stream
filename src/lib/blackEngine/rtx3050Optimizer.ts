import type { GpuAdapterInfo, LiveEncoderDiagnostics } from '../hardwareAcceleration';
import type { StreamFps, StreamQuality } from '../../shared/types';
import { QUALITY_PRESETS } from '../../shared/types';
import type { BlackHardwareProfile } from './hardwareDetection';
import type { UniversalEncoderVerification } from './encoderManager';
import type { NetworkEvaluationResult } from './networkEngine';
import { bpsToMbps, computeFrameBudgetMs } from './qualityEngine';

export interface ConstrainedNvencGpuMatch {
  isConstrainedNvenc: boolean;
  isRtx3050Family: boolean;
  estimatedVramGb: number | null;
  reason: string | null;
}

export type GpuPolicyVendorClass =
  | 'nvidia-constrained-nvenc'
  | 'nvidia-high-capacity-nvenc'
  | 'amd-amf'
  | 'intel-qsv'
  | 'apple-videotoolbox'
  | 'software-or-unknown';

export interface TargetedNvencTelemetryInput {
  encoderImplementation?: string | null;
  encoderMode?: 'hardware' | 'software' | 'unknown';
  encodeFps?: number | null;
  captureFps?: number | null;
  encodeTimeMs?: number | null;
  qualityLimitationReason?: string | null;
  framesDropped?: number | null;
  activeLayersCount?: number | null;
  nvencConfirmed?: boolean;
  /** True when prior samples in the current session confirmed mixed simulcast or NVENC overload */
  observedSessionOverloadOrMixed?: boolean;
  /** True when real network telemetry indicates severe bandwidth starvation */
  networkBandwidthConstrained?: boolean;
}

export interface TargetedNvencStreamPolicy {
  active: boolean;
  gpuMatch: ConstrainedNvencGpuMatch;
  /** Classified GPU policy tier across NVIDIA, AMD, Intel, and Apple */
  vendorPolicyClass: GpuPolicyVendorClass;
  /** Whether simulcast is preserved by policy (true on capable GPUs; false when single-layer is recommended) */
  preserveSimulcast: boolean;
  /** True when real telemetry or high-FPS constrained NVENC recommends single-layer H.264 */
  singleLayerRecommended: boolean;
  /** Clear technical reason when single-layer policy is activated */
  singleLayerReason: string | null;
  /** Cap extra simulcast layers to avoid 3x concurrent NVENC session exhaustion & 2-3 Mbps bottom-up starvation */
  maxExtraSimulcastLayers: number | undefined;
  /** Use 'balanced' instead of 'maintain-framerate' at 60 FPS so transient GPU spikes do not collapse 1080p to 540p */
  preserveResolutionAt60Fps: boolean;
  /** Recommended degradationPreference for 60/90/120 FPS gaming considering real hardware and network headroom */
  recommendedDegradationPreference: RTCDegradationPreference;
  /** Prefer H.264 Constrained Baseline / Main ahead of High Profile for MediaFoundation NVENC stability */
  preferBaselineH264ForNvenc: boolean;
  /** Shed extra simulcast layers rapidly when mixed HW+SW simulcast or NVENC contention appears, keeping 1080p top layer */
  fastShedExtraLayersOnContention: boolean;
  /** True when hybrid multi-GPU (e.g., Intel 13th-gen iGPU + RTX 3050 dGPU) is detected */
  hybridMultiGpuDetected: boolean;
  summary: string | null;
}

export interface MixedSimulcastAndBackpressureSignal {
  isMixedSimulcast: boolean;
  isEncoderBackpressuredCapture: boolean;
  topLayerStarvedToLowerTier: boolean;
  detail: string | null;
}

export type FourStagePrimaryLossStage =
  | 'none'
  | 'game-or-os-capture'
  | 'capture-to-encode'
  | 'encode-to-network'
  | 'network-to-viewer'
  | 'unknown';

export interface FourStageLossReport {
  stage1GameOrSource: {
    requestedWidth: number;
    requestedHeight: number;
    requestedFps: StreamFps;
    trackSettingsFps: number | null;
    trackCapabilitiesMaxFps: number | null;
    browserCannotReadGameInternalFps: true;
  };
  stage2Capture: {
    width: number | null;
    height: number | null;
    fps: number | null;
    belowTargetFps: boolean;
    belowTargetResolution: boolean;
  };
  stage3Encoder: {
    width: number | null;
    height: number | null;
    encodeFps: number | null;
    sentFps: number | null;
    encodeTimeMs: number | null;
    frameBudgetMs: number;
    framesDropped: number | null;
    codec: string | null;
    encoderImplementation: string | null;
    encoderMode: 'hardware' | 'software' | 'unknown';
    nvencConfirmed: boolean;
    isMixedSimulcast: boolean;
    qualityLimitationReason: string | null;
    activeLayersCount: number | null;
    activeLayerRids: string[];
    targetBitrateMbps: number | null;
    actualSentBitrateMbps: number | null;
    availableOutgoingMbps: number | null;
  };
  stage4Viewer: {
    width: number | null;
    height: number | null;
    receivedFps: number | null;
    renderedFps: number | null;
    receivedBitrateMbps: number | null;
    rttMs: number | null;
    jitterMs: number | null;
    packetLossPct: number | null;
    networkPathKind: string | null;
  };
  primaryLossStage: FourStagePrimaryLossStage;
  isConstrainedNvencTarget: boolean;
  hybridGpuContentionRisk: boolean;
  vramSessionContentionRisk: boolean;
  diagnosisSummary: string;
}

const HW_IMPL_TOKENS = [
  'nvenc',
  'mediafoundation',
  'externalencoder',
  'videotoolbox',
  'vaapi',
  'qsv',
  'quicksync',
  'amf',
  'vda',
  'dxva',
  'd3d11',
  'd3d12',
  'mediacodec',
  'hardware',
  'mfvea',
];

const SW_IMPL_TOKENS = [
  'libvpx',
  'openh264',
  'libaom',
  'software',
  'ffmpeg',
  'libx264',
  'x264',
];

/**
 * Strictly identifies NVIDIA RTX 3050 (including 6 GB desktop / laptop variants)
 * and comparable 4-6 GB entry-mid NVENC GPUs without matching RTX 3060+, RTX 40xx/50xx,
 * AMD, Intel, or Apple hardware.
 */
export function matchConstrainedNvidiaNvencGpu(
  gpu: GpuAdapterInfo | null | undefined,
): ConstrainedNvencGpuMatch {
  if (!gpu || gpu.isSoftwareRenderer || gpu.vendor !== 'NVIDIA') {
    return {
      isConstrainedNvenc: false,
      isRtx3050Family: false,
      estimatedVramGb: null,
      reason: null,
    };
  }

  const desc = `${gpu.renderer ?? ''} ${gpu.rawVendor ?? ''}`.toLowerCase();
  if (!desc.trim()) {
    return {
      isConstrainedNvenc: false,
      isRtx3050Family: false,
      estimatedVramGb: null,
      reason: null,
    };
  }

  const vramMatch = desc.match(/\b(4|6|8|12|16|24)\s*gb\b/i);
  const parsedVramGb = vramMatch ? parseInt(vramMatch[1], 10) : null;

  const isRtx3050Family = /\brtx\s*3050\b/.test(desc);
  if (isRtx3050Family) {
    const vramLabel = parsedVramGb ? ` (${parsedVramGb} GB VRAM reportados)` : '';
    return {
      isConstrainedNvenc: true,
      isRtx3050Family: true,
      estimatedVramGb: parsedVramGb,
      reason: `NVIDIA GeForce RTX 3050 detectada${vramLabel}: perfil NVENC direcionado ativo para evitar contenção de sessões simulcast e fallback para OpenH264.`,
    };
  }

  const isEntryNvenc6GbOrLess =
    /\b(rtx\s*2050|gtx\s*1650|gtx\s*1660|gtx\s*1050|gtx\s*1060)\b/.test(desc) ||
    (parsedVramGb !== null && parsedVramGb <= 6 && /\b(rtx|gtx)\b/.test(desc));

  if (isEntryNvenc6GbOrLess) {
    return {
      isConstrainedNvenc: true,
      isRtx3050Family: false,
      estimatedVramGb: parsedVramGb,
      reason:
        'GPU NVIDIA com orçamento reduzido de VRAM/sessões NVENC detectada: perfil NVENC enxuto aplicado sem afetar GPUs de maior porte.',
    };
  }

  return {
    isConstrainedNvenc: false,
    isRtx3050Family: false,
    estimatedVramGb: parsedVramGb,
    reason: null,
  };
}

export function classifyGpuPolicyVendor(
  gpu: GpuAdapterInfo | null | undefined,
  gpuMatch?: ConstrainedNvencGpuMatch,
): GpuPolicyVendorClass {
  if (!gpu || gpu.isSoftwareRenderer) return 'software-or-unknown';
  const match = gpuMatch ?? matchConstrainedNvidiaNvencGpu(gpu);
  if (match.isConstrainedNvenc) return 'nvidia-constrained-nvenc';
  if (gpu.vendor === 'NVIDIA') return 'nvidia-high-capacity-nvenc';
  if (gpu.vendor === 'AMD') return 'amd-amf';
  if (gpu.vendor === 'Intel') return 'intel-qsv';
  if (gpu.vendor === 'Apple') return 'apple-videotoolbox';
  return 'software-or-unknown';
}

/**
 * Evaluates real Etapa 1 telemetry to decide whether a constrained NVENC GPU
 * (RTX 3050 6 GB / entry 4-6 GB NVENC) has concrete evidence of overload or
 * mixed HW+SW simulcast requiring single-layer H.264 NVENC (`maxExtraSimulcastLayers: 0`).
 */
export function hasRealNvencOverloadOrMixedSimulcastEvidence(params: {
  telemetry: TargetedNvencTelemetryInput | null | undefined;
  targetFps: StreamFps;
}): { triggered: boolean; reason: string | null } {
  const t = params.telemetry;
  if (!t) return { triggered: false, reason: null };

  if (isMixedSimulcastImplementation(t.encoderImplementation)) {
    return {
      triggered: true,
      reason:
        'Simulcast híbrido (HW + CPU/OpenH264) detectado na telemetria real — política de camada única NVENC ativada para manter H.264 100% em GPU.',
    };
  }

  if (t.observedSessionOverloadOrMixed) {
    return {
      triggered: true,
      reason:
        'Sobrecarga prévia ou simulcast híbrido confirmado na sessão — mantendo camada única NVENC H.264.',
    };
  }

  const frameBudgetMs = computeFrameBudgetMs(params.targetFps);
  const encodeOverBudget =
    t.encodeTimeMs !== null &&
    t.encodeTimeMs !== undefined &&
    t.encodeTimeMs > frameBudgetMs * 0.92;
  const encodeBelowTargetWithHealthyCapture =
    t.encodeFps !== null &&
    t.encodeFps !== undefined &&
    t.encodeFps > 0 &&
    t.encodeFps < params.targetFps * 0.8 &&
    (t.captureFps === null ||
      t.captureFps === undefined ||
      t.captureFps >= params.targetFps * 0.85);
  const cpuLimited = t.qualityLimitationReason === 'cpu';

  if (cpuLimited || (encodeOverBudget && encodeBelowTargetWithHealthyCapture)) {
    return {
      triggered: true,
      reason: `Sobrecarga real no encoder (${t.encodeTimeMs ?? '?'} ms/fr · ${t.encodeFps ?? '?'} FPS · limite=${t.qualityLimitationReason ?? 'none'}) — camada única NVENC ativada sem reduzir a resolução principal.`,
    };
  }

  return { triggered: false, reason: null };
}

/**
 * Builds a strictly scoped streaming policy for RTX 3050 6 GB / constrained NVENC systems,
 * while preserving full simulcast on capable NVIDIA (RTX 3060+/40xx/50xx), AMD (AMF/VCN),
 * Intel (QuickSync/Arc), and Apple Silicon GPUs.
 *
 * Uses real Etapa 1 telemetry when provided to activate single-layer H.264 NVENC on
 * RTX 3050 6 GB only when there is real evidence of overload, mixed simulcast, or
 * high-FPS (90/120 FPS) budget pressure — never blindly reducing quality.
 */
export function buildTargetedNvencStreamPolicy(params: {
  gpu: GpuAdapterInfo | null | undefined;
  hardwareProfile?: BlackHardwareProfile | null;
  quality: StreamQuality;
  fps: StreamFps;
  transport: 'livekit' | 'p2p';
  liveTelemetry?: TargetedNvencTelemetryInput | null;
}): TargetedNvencStreamPolicy {
  const gpuMatch = matchConstrainedNvidiaNvencGpu(params.gpu);
  const vendorPolicyClass = classifyGpuPolicyVendor(params.gpu, gpuMatch);
  const hybridMultiGpuDetected = Boolean(
    params.hardwareProfile?.environment.hasHybridMultiGpu,
  );
  const networkConstrained = Boolean(params.liveTelemetry?.networkBandwidthConstrained);

  const defaultDegradation: RTCDegradationPreference =
    params.fps < 60
      ? 'maintain-resolution'
      : networkConstrained
        ? 'balanced'
        : 'maintain-framerate';

  if (!gpuMatch.isConstrainedNvenc) {
    return {
      active: false,
      gpuMatch,
      vendorPolicyClass,
      preserveSimulcast: params.transport === 'livekit',
      singleLayerRecommended: false,
      singleLayerReason: null,
      maxExtraSimulcastLayers: undefined,
      preserveResolutionAt60Fps: false,
      recommendedDegradationPreference: defaultDegradation,
      preferBaselineH264ForNvenc: false,
      fastShedExtraLayersOnContention: false,
      hybridMultiGpuDetected,
      summary: null,
    };
  }

  const isHighResHighFps =
    (params.quality === '1080p' || params.quality === '1440p') &&
    params.fps >= 60;
  const isVeryHighFpsGaming = isHighResHighFps && params.fps >= 90;

  const overloadEvidence = hasRealNvencOverloadOrMixedSimulcastEvidence({
    telemetry: params.liveTelemetry,
    targetFps: params.fps,
  });

  // On RTX 3050 6 GB / constrained NVENC over LiveKit:
  // - Single-layer H.264 NVENC (maxExtraSimulcastLayers: 0) when real telemetry confirms
  //   overload or mixed HW+SW simulcast, OR when targeting 90/120 FPS at 1080p/1440p where
  //   opening multiple concurrent NVENC sessions breaches the 8.3–11.1 ms frame budget.
  // - Otherwise 2 layers (maxExtraSimulcastLayers: 1) at 1080p/1440p @ 60 FPS so healthy
  //   sessions retain adaptive viewer layers without 3-session NVENC exhaustion.
  const singleLayerRecommended =
    params.transport === 'livekit' &&
    (overloadEvidence.triggered || isVeryHighFpsGaming);

  const singleLayerReason = overloadEvidence.triggered
    ? overloadEvidence.reason
    : isVeryHighFpsGaming
      ? `RTX 3050 / NVENC enxuto em ${params.quality} @ ${params.fps} FPS: camada única H.264 NVENC selecionada para preservar orçamento de ${computeFrameBudgetMs(params.fps).toFixed(1)} ms/frame sem quedas de FPS.`
      : null;

  const maxExtraSimulcastLayers =
    params.transport !== 'livekit'
      ? undefined
      : singleLayerRecommended
        ? 0
        : isHighResHighFps
          ? 1
          : undefined;

  // At 60 FPS on RTX 3050:
  // - Multi-layer simulcast or unverified NVENC uses 'balanced' (`preserveResolutionAt60Fps: true`)
  //   so brief GPU spikes don't collapse 1080p to 540p.
  // - Once single-layer confirmed NVENC is active with healthy network, gaming streams can safely
  //   use 'maintain-framerate' to lock 60 FPS fluidly.
  // - At 90/120 FPS, use 'maintain-framerate' unless real telemetry shows severe bandwidth starvation.
  const singleLayerConfirmedNvenc =
    (singleLayerRecommended || params.transport === 'p2p') &&
    Boolean(params.liveTelemetry?.nvencConfirmed) &&
    !networkConstrained;

  const preserveResolutionAt60Fps =
    isHighResHighFps && params.fps === 60 && !singleLayerConfirmedNvenc;

  const recommendedDegradationPreference: RTCDegradationPreference =
    params.fps < 60
      ? 'maintain-resolution'
      : networkConstrained || preserveResolutionAt60Fps
        ? 'balanced'
        : 'maintain-framerate';

  return {
    active: true,
    gpuMatch,
    vendorPolicyClass,
    preserveSimulcast: params.transport === 'livekit' && !singleLayerRecommended,
    singleLayerRecommended,
    singleLayerReason,
    maxExtraSimulcastLayers,
    preserveResolutionAt60Fps,
    recommendedDegradationPreference,
    // Prefer H.264 Constrained Baseline / Main over High Profile for Windows MediaFoundation NVENC reliability.
    preferBaselineH264ForNvenc: true,
    // Immediately shed extra simulcast layers on mixed HW+SW or NVENC contention, preserving 1080p60 top layer.
    fastShedExtraLayersOnContention: params.transport === 'livekit',
    hybridMultiGpuDetected,
    summary: singleLayerReason ?? gpuMatch.reason,
  };
}

/**
 * Inspects encoderImplementation string to determine whether WebRTC's
 * SimulcastEncoderAdapter is running a broken hybrid mix of hardware + CPU software layers
 * (e.g. MediaFoundationVideoEncodeAccelerator + OpenH264).
 */
export function isMixedSimulcastImplementation(
  implementation: string | null | undefined,
): boolean {
  if (!implementation) return false;
  const lower = implementation.toLowerCase();
  if (!lower.includes('simulcastencoderadapter')) return false;
  const hasHw = HW_IMPL_TOKENS.some((t) => lower.includes(t));
  const hasSw = SW_IMPL_TOKENS.some((t) => lower.includes(t));
  return hasHw && hasSw;
}

/**
 * Detects RTX 3050 / NVENC failure patterns that were previously invisible:
 * 1) Mixed HW+SW SimulcastEncoderAdapter falling back one or more layers to OpenH264/libvpx
 * 2) Encoder backpressure choking mediaSourceFps below 20 FPS while encodeTimeMs or CPU limitation is high
 * 3) Top Full HD/2K layer ('f') starved while lower layers ('q'/'h') cap bitrate around 2-3 Mbps
 */
export function evaluateMixedSimulcastAndBackpressure(params: {
  diagnostics: Pick<
    LiveEncoderDiagnostics,
    | 'encoderImplementation'
    | 'encoderMode'
    | 'mediaSourceFps'
    | 'captureFps'
    | 'encodeFps'
    | 'encodeTimeMs'
    | 'qualityLimitationReason'
    | 'txHeight'
    | 'sourceHeight'
    | 'bitrateBps'
    | 'activeLayerRids'
  >;
  targetQuality: StreamQuality;
  targetFps: StreamFps;
}): MixedSimulcastAndBackpressureSignal {
  const { diagnostics, targetQuality, targetFps } = params;
  const frameBudgetMs = computeFrameBudgetMs(targetFps);
  const captureFps = diagnostics.mediaSourceFps ?? diagnostics.captureFps;

  const isMixedSimulcast = isMixedSimulcastImplementation(
    diagnostics.encoderImplementation,
  );

  // Differentiate genuinely static desktop (low captureFps + low encodeTimeMs + no CPU limitation)
  // from an overloaded encoder exerting backpressure on capture (low captureFps + high encodeTimeMs / CPU limit).
  const isEncoderBackpressuredCapture = Boolean(
    captureFps !== null &&
      captureFps >= 6 &&
      captureFps < 20 &&
      ((diagnostics.encodeTimeMs !== null &&
        diagnostics.encodeTimeMs > frameBudgetMs * 1.1) ||
        diagnostics.qualityLimitationReason === 'cpu' ||
        isMixedSimulcast ||
        (diagnostics.encoderMode === 'software' &&
          diagnostics.encodeTimeMs !== null &&
          diagnostics.encodeTimeMs >= 15)),
  );

  const presetHeight = QUALITY_PRESETS[targetQuality].height;
  const hasLowerRidsOnly =
    diagnostics.activeLayerRids.length > 0 &&
    !diagnostics.activeLayerRids.includes('f') &&
    (diagnostics.activeLayerRids.includes('h') ||
      diagnostics.activeLayerRids.includes('q'));

  const topLayerStarvedToLowerTier = Boolean(
    (targetQuality === '1080p' || targetQuality === '1440p') &&
      diagnostics.sourceHeight !== null &&
      diagnostics.sourceHeight >= Math.round(presetHeight * 0.88) &&
      ((diagnostics.txHeight !== null &&
        diagnostics.txHeight > 0 &&
        diagnostics.txHeight < Math.round(presetHeight * 0.85)) ||
        hasLowerRidsOnly) &&
      diagnostics.bitrateBps !== null &&
      diagnostics.bitrateBps > 0 &&
      diagnostics.bitrateBps <= 3_800_000,
  );

  let detail: string | null = null;
  if (isMixedSimulcast) {
    detail =
      'Simulcast misto (HW + CPU/OpenH264) detectado — sessões simulcast excederam o orçamento do encoder em hardware.';
  } else if (isEncoderBackpressuredCapture) {
    detail = `Contrapressão do encoder reduzindo taxa capturada para ${captureFps} FPS (tempo de encode ${diagnostics.encodeTimeMs ?? '?'} ms vs orçamento ${frameBudgetMs} ms).`;
  } else if (topLayerStarvedToLowerTier) {
    detail = `Camada principal (${targetQuality}) reprimida para ${diagnostics.txHeight ?? '?'}p com bitrate em ${diagnostics.bitrateBps ? bpsToMbps(diagnostics.bitrateBps) : '?'} Mbps.`;
  }

  return {
    isMixedSimulcast,
    isEncoderBackpressuredCapture,
    topLayerStarvedToLowerTier,
    detail,
  };
}

/**
 * Produces an explicit 4-stage loss report separating:
 * 1) Game / OS source target (explicitly noting browser cannot read external game internal FPS)
 * 2) BLACK STREAM capture (media-source / track)
 * 3) Encoder output (NVENC / software / mixed simulcast)
 * 4) Viewer reception & rendering (when viewer telemetry is supplied)
 */
export function buildFourStageLossReport(params: {
  targetQuality: StreamQuality;
  targetFps: StreamFps;
  hardware: BlackHardwareProfile | null;
  diagnostics: LiveEncoderDiagnostics;
  verification: UniversalEncoderVerification;
  network: NetworkEvaluationResult | null;
  viewerReceived?: {
    width: number | null;
    height: number | null;
    receivedFps: number | null;
    renderedFps: number | null;
    receivedBitrateBps: number | null;
  } | null;
}): FourStageLossReport {
  const {
    targetQuality,
    targetFps,
    hardware,
    diagnostics,
    verification,
    network,
    viewerReceived = null,
  } = params;

  const preset = QUALITY_PRESETS[targetQuality];
  const frameBudgetMs = computeFrameBudgetMs(targetFps);
  const captureFps = diagnostics.mediaSourceFps ?? diagnostics.captureFps;
  const fpsThreshold = Math.round(targetFps * 0.82);
  const heightThreshold = Math.round(preset.height * 0.88);

  const signal = evaluateMixedSimulcastAndBackpressure({
    diagnostics,
    targetQuality,
    targetFps,
  });

  const gpuMatch = matchConstrainedNvidiaNvencGpu(
    hardware
      ? {
          vendor: hardware.primaryGpu.vendor,
          renderer: hardware.primaryGpu.renderer,
          rawVendor: hardware.primaryGpu.rawVendor,
          isSoftwareRenderer: hardware.primaryGpu.isSoftwareRenderer,
          source: hardware.primaryGpu.source === 'none' ? 'none' : hardware.primaryGpu.source,
        }
      : null,
  );

  const hybridGpuContentionRisk = Boolean(
    hardware?.environment.hasHybridMultiGpu &&
      (hardware.primaryGpu.vendor === 'NVIDIA' ||
        hardware.secondaryGpus.some((g) => g.vendor === 'NVIDIA')),
  );

  const vramSessionContentionRisk = Boolean(
    gpuMatch.isConstrainedNvenc &&
      ((diagnostics.activeLayersCount ?? 0) >= 3 || signal.isMixedSimulcast),
  );

  const captureBelowFps = Boolean(
    captureFps !== null && captureFps > 0 && captureFps < fpsThreshold,
  );
  const captureBelowRes = Boolean(
    diagnostics.sourceHeight !== null &&
      diagnostics.sourceHeight > 0 &&
      diagnostics.sourceHeight < heightThreshold,
  );

  const encodeBelowCaptureOrTarget = Boolean(
    signal.isMixedSimulcast ||
      signal.isEncoderBackpressuredCapture ||
      verification.isSoftwareCpu ||
      (diagnostics.encodeFps !== null &&
        diagnostics.encodeFps > 0 &&
        diagnostics.encodeFps <
          Math.min(
            fpsThreshold,
            captureFps !== null && captureFps > 0
              ? Math.round(captureFps * 0.85)
              : fpsThreshold,
          )) ||
      (diagnostics.encodeTimeMs !== null &&
        diagnostics.encodeTimeMs > frameBudgetMs * 0.95) ||
      (diagnostics.txHeight !== null &&
        diagnostics.txHeight > 0 &&
        diagnostics.sourceHeight !== null &&
        diagnostics.txHeight < Math.round(diagnostics.sourceHeight * 0.88)),
  );

  const networkConstrained = Boolean(
    diagnostics.qualityLimitationReason === 'bandwidth' ||
      (network &&
        (network.congestionState === 'congested' ||
          network.congestionState === 'severe')) ||
      (diagnostics.sentFps !== null &&
        diagnostics.encodeFps !== null &&
        diagnostics.encodeFps >= fpsThreshold &&
        diagnostics.sentFps < Math.round(diagnostics.encodeFps * 0.85)),
  );

  const viewerBelowEncoded = Boolean(
    viewerReceived &&
      ((viewerReceived.height !== null &&
        diagnostics.txHeight !== null &&
        viewerReceived.height < Math.round(diagnostics.txHeight * 0.88)) ||
        (viewerReceived.receivedFps !== null &&
          diagnostics.encodeFps !== null &&
          viewerReceived.receivedFps < Math.round(diagnostics.encodeFps * 0.82))),
  );

  let primaryLossStage: FourStagePrimaryLossStage = 'none';
  let diagnosisSummary = `Pipeline íntegro em ${targetQuality} @ ${targetFps} FPS.`;

  if (encodeBelowCaptureOrTarget) {
    primaryLossStage = 'capture-to-encode';
    if (signal.isMixedSimulcast) {
      diagnosisSummary =
        'Perda na etapa 3 (Codificador): SimulcastEncoderAdapter caiu parcialmente para software (OpenH264/CPU) ao abrir múltiplas camadas simultâneas.';
    } else if (verification.isSoftwareCpu) {
      diagnosisSummary = `Perda na etapa 3 (Codificador): codificação em CPU (${diagnostics.encoderImplementation ?? 'software'}) com ${diagnostics.encodeFps ?? '?'} FPS e ${diagnostics.encodeTimeMs ?? '?'} ms/frame (NVENC não ativo).`;
    } else if (signal.isEncoderBackpressuredCapture) {
      diagnosisSummary = `Perda na etapa 3 (Codificador com contrapressão na captura): ${diagnostics.encodeFps ?? '?'} FPS / ${diagnostics.encodeTimeMs ?? '?'} ms/frame sobrecarregando a fila de captura (${captureFps ?? '?'} FPS).`;
    } else {
      diagnosisSummary = `Perda na etapa 3 (Codificador): captura em ${captureFps ?? '?'} FPS (${diagnostics.sourceWidth ?? '?'}×${diagnostics.sourceHeight ?? '?'}), mas saída codificada em ${diagnostics.encodeFps ?? '?'} FPS (${diagnostics.txWidth ?? '?'}×${diagnostics.txHeight ?? '?'}).`;
    }
  } else if (networkConstrained) {
    primaryLossStage = 'encode-to-network';
    diagnosisSummary = `Perda na etapa 3→4 (Rede/WebRTC): limitação de banda (${diagnostics.qualityLimitationReason ?? network?.congestionState ?? 'BWE'}) com envio em ${diagnostics.bitrateBps ? bpsToMbps(diagnostics.bitrateBps) : '?'} Mbps.`;
  } else if (captureBelowFps || captureBelowRes) {
    primaryLossStage = 'game-or-os-capture';
    diagnosisSummary = `Perda na etapa 1→2 (Jogo/SO → Captura): captura recebeu ${diagnostics.sourceWidth ?? '?'}×${diagnostics.sourceHeight ?? '?'} @ ${captureFps ?? '?'} FPS (meta ${preset.width}×${preset.height} @ ${targetFps} FPS).`;
  } else if (viewerBelowEncoded) {
    primaryLossStage = 'network-to-viewer';
    diagnosisSummary = `Perda na etapa 4 (Espectador): origem codificou ${diagnostics.txWidth ?? '?'}×${diagnostics.txHeight ?? '?'} @ ${diagnostics.encodeFps ?? '?'} FPS, mas espectador recebeu ${viewerReceived?.width ?? '?'}×${viewerReceived?.height ?? '?'} @ ${viewerReceived?.receivedFps ?? '?'} FPS.`;
  } else if (diagnostics.encodeFps === null && captureFps === null) {
    primaryLossStage = 'unknown';
    diagnosisSummary = 'Aguardando amostras reais de WebRTC getStats() para classificar os 4 estágios.';
  }

  return {
    stage1GameOrSource: {
      requestedWidth: preset.width,
      requestedHeight: preset.height,
      requestedFps: targetFps,
      trackSettingsFps: diagnostics.trackSettingsFps,
      trackCapabilitiesMaxFps: diagnostics.trackCapabilitiesMaxFps,
      browserCannotReadGameInternalFps: true,
    },
    stage2Capture: {
      width: diagnostics.sourceWidth,
      height: diagnostics.sourceHeight,
      fps: captureFps,
      belowTargetFps: captureBelowFps,
      belowTargetResolution: captureBelowRes,
    },
    stage3Encoder: {
      width: diagnostics.txWidth,
      height: diagnostics.txHeight,
      encodeFps: diagnostics.encodeFps,
      sentFps: diagnostics.sentFps,
      encodeTimeMs: diagnostics.encodeTimeMs,
      frameBudgetMs,
      framesDropped: diagnostics.framesDropped,
      codec: diagnostics.codec,
      encoderImplementation: diagnostics.encoderImplementation,
      encoderMode: diagnostics.encoderMode,
      nvencConfirmed: verification.isNvidiaNvenc,
      isMixedSimulcast: signal.isMixedSimulcast,
      qualityLimitationReason: diagnostics.qualityLimitationReason,
      activeLayersCount: diagnostics.activeLayersCount,
      activeLayerRids: diagnostics.activeLayerRids,
      targetBitrateMbps:
        diagnostics.senderMaxBitrateBps !== null
          ? bpsToMbps(diagnostics.senderMaxBitrateBps)
          : null,
      actualSentBitrateMbps:
        diagnostics.bitrateBps !== null ? bpsToMbps(diagnostics.bitrateBps) : null,
      availableOutgoingMbps:
        diagnostics.availableOutgoingBitrate !== null
          ? bpsToMbps(diagnostics.availableOutgoingBitrate)
          : null,
    },
    stage4Viewer: {
      width: viewerReceived?.width ?? null,
      height: viewerReceived?.height ?? null,
      receivedFps: viewerReceived?.receivedFps ?? null,
      renderedFps: viewerReceived?.renderedFps ?? null,
      receivedBitrateMbps:
        viewerReceived?.receivedBitrateBps != null
          ? bpsToMbps(viewerReceived.receivedBitrateBps)
          : null,
      rttMs: network?.rttMs ?? diagnostics.rttMs,
      jitterMs: network?.jitterMs ?? diagnostics.jitterMs,
      packetLossPct:
        network?.packetLossPct ??
        (diagnostics.packetLossRate !== null
          ? Number((diagnostics.packetLossRate * 100).toFixed(2))
          : null),
      networkPathKind: network?.pathKind ?? null,
    },
    primaryLossStage,
    isConstrainedNvencTarget: gpuMatch.isConstrainedNvenc,
    hybridGpuContentionRisk,
    vramSessionContentionRisk,
    diagnosisSummary,
  };
}
