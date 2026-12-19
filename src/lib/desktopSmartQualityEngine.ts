/**
 * BLACK STREAM DESKTOP — Smart Quality Engine & Real Pipeline Diagnostics
 *
 * Exclusively for Desktop Windows optimization:
 *  - Evaluates real measured WebRTC, GPU/CPU, and network metrics without fake values.
 *  - Strictly respects manual resolution/FPS choices (`manualLocked: true` NEVER
 *    silently overwrites user settings).
 *  - Applies multi-sample hysteresis & cooldowns to eliminate quality ping-pong.
 *  - Pinpoints the exact pipeline stage causing any drop:
 *      'none' | 'capture' | 'encode' | 'network' | 'decode' | 'mini-tela-render'
 */

import type { StreamFps, StreamQuality } from '../shared/types';
import type { MiniBlackSchedulerStats } from './miniBlackFrameScheduler';

export type PipelineBottleneckStage =
  | 'none'
  | 'capture'
  | 'encode'
  | 'network'
  | 'decode'
  | 'mini-tela-render';

export type SmartQualityAction =
  | 'hold'
  | 'hold-manual'
  | 'reduce-bitrate'
  | 'reduce-fps'
  | 'reduce-resolution'
  | 'recover-bitrate'
  | 'recover-fps'
  | 'recover-resolution';

export interface SmartQualitySample {
  now: number;
  configuredQuality: StreamQuality;
  configuredFps: StreamFps;
  manualLocked: boolean;
  /** Real measured WebRTC outbound/inbound metrics (null when unavailable). */
  sourceWidth?: number | null;
  sourceHeight?: number | null;
  captureFps?: number | null;
  sentWidth?: number | null;
  sentHeight?: number | null;
  sentFps?: number | null;
  encodeTimeMs?: number | null;
  encoderMode?: 'hardware' | 'software' | 'unknown';
  qualityLimitationReason?: string | null;
  bitrateBps?: number | null;
  targetBitrateBps?: number | null;
  availableBitrateBps?: number | null;
  packetLossRate?: number | null;
  rttMs?: number | null;
  jitterMs?: number | null;
  appCpuPercent?: number | null;
  gpuProcessCpuPercent?: number | null;
  /** Receiver-side real metrics (optional). */
  receivedWidth?: number | null;
  receivedHeight?: number | null;
  receivedFps?: number | null;
  decodedFps?: number | null;
  renderedFps?: number | null;
  decodeTimeMs?: number | null;
  frameDropRatio?: number | null;
  /** Mini Tela pipeline stats (optional). */
  miniBlackStats?: MiniBlackSchedulerStats | null;
}

export interface SmartQualityDecision {
  action: SmartQualityAction;
  recommendedQuality: StreamQuality;
  recommendedFps: StreamFps;
  bitrateMultiplier: number;
  bottleneck: PipelineBottleneckStage;
  reason: string;
  stabilityScore: number; // 0..100 derived strictly from real metrics
  manualProtected: boolean;
}

export interface SmartQualityControllerOptions {
  degradeSamplesRequired?: number;
  recoverSamplesRequired?: number;
  degradeCooldownMs?: number;
  recoverCooldownMs?: number;
}

const QUALITY_LADDER: StreamQuality[] = ['480p', '720p', '1080p', '1440p', '2160p'];
const FPS_LADDER: StreamFps[] = [30, 60, 90, 120];

export function getQualityTargetHeight(quality: StreamQuality): number {
  switch (quality) {
    case '2160p':
      return 2160;
    case '1440p':
      return 1440;
    case '1080p':
      return 1080;
    case '720p':
      return 720;
    default:
      return 480;
  }
}

/**
 * Classifies where a quality/FPS drop is actually occurring based purely on real metrics.
 */
export function identifyPipelineBottleneck(sample: {
  configuredQuality?: StreamQuality | null;
  configuredFps?: number | null;
  sourceHeight?: number | null;
  captureFps?: number | null;
  sentHeight?: number | null;
  sentFps?: number | null;
  encodeTimeMs?: number | null;
  qualityLimitationReason?: string | null;
  packetLossRate?: number | null;
  rttMs?: number | null;
  jitterMs?: number | null;
  receivedHeight?: number | null;
  receivedFps?: number | null;
  decodedFps?: number | null;
  renderedFps?: number | null;
  decodeTimeMs?: number | null;
  frameDropRatio?: number | null;
  miniBlackStats?: MiniBlackSchedulerStats | null;
  signalingConnected?: boolean | null;
  iceConnected?: boolean | null;
  dtlsConnected?: boolean | null;
  isReconnecting?: boolean;
  isFailed?: boolean;
}): {
  stage: PipelineBottleneckStage;
  label: string;
  detail: string;
} {
  const targetFps = sample.configuredFps ?? 60;
  const frameBudgetMs = 1000 / Math.max(1, targetFps);

  // 0. Transport/signaling gate — never claim healthy if WebRTC/signaling is down or reconnecting
  if (sample.isFailed) {
    return {
      stage: 'network',
      label: 'Conexão encerrada / falha',
      detail: 'A sessão WebRTC foi encerrada ou falhou ao negociar rota de mídia.',
    };
  }
  if (sample.isReconnecting || sample.signalingConnected === false) {
    return {
      stage: 'network',
      label: 'Sinalização / Reconexão WebRTC',
      detail: 'Canal de sinalização ou transporte WebRTC em reconexão — fluxo não confirmado.',
    };
  }
  if (sample.iceConnected === false || sample.dtlsConnected === false) {
    return {
      stage: 'network',
      label:
        sample.iceConnected === false
          ? 'Negociação ICE pendente'
          : 'Handshake DTLS pendente',
      detail:
        sample.iceConnected === false
          ? 'Aguardando rota ICE conectada (host, srflx ou TURN relay).'
          : 'Rota ICE ativa, aguardando conclusão do túnel DTLS para liberar mídia.',
    };
  }

  // 1. Mini Tela rendering pipeline check (if source is healthy but Mini Tela dropped severely)
  if (sample.miniBlackStats && sample.miniBlackStats.framesSent > 5) {
    const mb = sample.miniBlackStats;
    if (
      mb.lastEncodeMs > 22 ||
      (mb.deliveredFps > 0 && mb.deliveredFps < Math.min(20, mb.targetFps * 0.5)) ||
      (mb.sourceWidth >= 1280 && mb.lastWidth > 0 && mb.lastWidth < 640)
    ) {
      return {
        stage: 'mini-tela-render',
        label: 'Renderização do Mini Tela',
        detail: `Mini Tela entregando ${mb.lastWidth}×${mb.lastHeight} · ${mb.deliveredFps} FPS (${mb.lastEncodeMs} ms/fr).`,
      };
    }
  }

  // 2. Network check (real packet loss / bandwidth limitation / high RTT)
  const loss = sample.packetLossRate ?? 0;
  const rtt = sample.rttMs ?? 0;
  if (
    sample.qualityLimitationReason === 'bandwidth' ||
    loss >= 0.035 ||
    rtt >= 180
  ) {
    return {
      stage: 'network',
      label: 'Rede / Largura de banda',
      detail:
        loss >= 0.035
          ? `Perda real de pacotes em ${(loss * 100).toFixed(1)}%${rtt > 0 ? ` · RTT ${Math.round(rtt)} ms` : ''}.`
          : rtt >= 180
            ? `Latência elevada (RTT ${Math.round(rtt)} ms).`
            : 'WebRTC sinalizou limitação ativa por largura de banda (bandwidth).',
    };
  }

  // 3. Encoder check (real CPU/GPU limitation or encode time exceeding frame budget)
  if (
    sample.qualityLimitationReason === 'cpu' ||
    (typeof sample.encodeTimeMs === 'number' &&
      sample.encodeTimeMs > frameBudgetMs * 0.92 &&
      typeof sample.sentFps === 'number' &&
      sample.sentFps < targetFps * 0.88)
  ) {
    return {
      stage: 'encode',
      label: 'Codificação (Encoder GPU/CPU)',
      detail:
        typeof sample.encodeTimeMs === 'number'
          ? `Codificação em ${sample.encodeTimeMs.toFixed(1)} ms/frame (orçamento de ${frameBudgetMs.toFixed(1)} ms para ${targetFps} FPS).`
          : 'WebRTC sinalizou limitação de codificação (cpu/encoder).',
    };
  }

  // 4. Capture check (source capture FPS significantly below configured FPS while encoder is fine)
  if (
    typeof sample.captureFps === 'number' &&
    sample.captureFps > 0 &&
    sample.captureFps < targetFps * 0.72 &&
    (sample.encodeTimeMs === null ||
      sample.encodeTimeMs === undefined ||
      sample.encodeTimeMs < frameBudgetMs * 0.8)
  ) {
    return {
      stage: 'capture',
      label: 'Captura de tela/janela',
      detail: `Captura fornecendo ${Math.round(sample.captureFps)} FPS (alvo: ${targetFps} FPS).`,
    };
  }

  // 5. Receiver decode check (frames arriving but decoder/renderer dropping)
  const dropRatio = sample.frameDropRatio ?? 0;
  if (
    dropRatio >= 0.08 ||
    (typeof sample.decodeTimeMs === 'number' && sample.decodeTimeMs > 18) ||
    (typeof sample.receivedFps === 'number' &&
      typeof sample.renderedFps === 'number' &&
      sample.receivedFps >= 25 &&
      sample.renderedFps < sample.receivedFps * 0.75)
  ) {
    return {
      stage: 'decode',
      label: 'Decodificação / Renderização local',
      detail:
        typeof sample.decodeTimeMs === 'number' && sample.decodeTimeMs > 18
          ? `Decodificação local levando ${sample.decodeTimeMs.toFixed(1)} ms/frame.`
          : `Descarte local de quadros (${(dropRatio * 100).toFixed(1)}%).`,
    };
  }

  const hasPositiveMeasuredMedia =
    (typeof sample.captureFps === 'number' && sample.captureFps > 0) ||
    (typeof sample.sentFps === 'number' && sample.sentFps > 0) ||
    (typeof sample.receivedFps === 'number' && sample.receivedFps > 0) ||
    (typeof sample.decodedFps === 'number' && sample.decodedFps > 0) ||
    (typeof sample.renderedFps === 'number' && sample.renderedFps > 0) ||
    Boolean(sample.miniBlackStats && sample.miniBlackStats.deliveredFps > 0);

  if (!hasPositiveMeasuredMedia) {
    return {
      stage: 'none',
      label: 'Aguardando mídia real',
      detail: 'Ainda não há quadros recebidos, decodificados ou exibidos para confirmar saúde do fluxo.',
    };
  }

  return {
    stage: 'none',
    label: 'Fluxo saudável',
    detail: 'Sem gargalo detectado em captura, codificação, rede ou decodificação.',
  };
}

export class DesktopSmartQualityController {
  private readonly degradeSamplesRequired: number;
  private readonly recoverSamplesRequired: number;
  private readonly degradeCooldownMs: number;
  private readonly recoverCooldownMs: number;

  private activeQuality: StreamQuality;
  private activeFps: StreamFps;
  private bitrateMultiplier = 1.0;

  private consecutiveStressSamples = 0;
  private consecutiveHealthySamples = 0;
  private lastDegradeAt = 0;
  private lastRecoverAt = 0;

  constructor(
    initialQuality: StreamQuality,
    initialFps: StreamFps,
    options: SmartQualityControllerOptions = {},
  ) {
    this.activeQuality = initialQuality;
    this.activeFps = initialFps;
    this.degradeSamplesRequired = Math.max(2, options.degradeSamplesRequired ?? 4);
    this.recoverSamplesRequired = Math.max(4, options.recoverSamplesRequired ?? 8);
    this.degradeCooldownMs = Math.max(3000, options.degradeCooldownMs ?? 10_000);
    this.recoverCooldownMs = Math.max(5000, options.recoverCooldownMs ?? 18_000);
  }

  syncConfiguredTargets(quality: StreamQuality, fps: StreamFps): void {
    this.activeQuality = quality;
    this.activeFps = fps;
    this.bitrateMultiplier = 1.0;
    this.consecutiveStressSamples = 0;
    this.consecutiveHealthySamples = 0;
  }

  evaluate(sample: SmartQualitySample): SmartQualityDecision {
    const bottleneckInfo = identifyPipelineBottleneck({
      configuredQuality: sample.configuredQuality,
      configuredFps: sample.configuredFps,
      sourceHeight: sample.sourceHeight,
      captureFps: sample.captureFps,
      sentHeight: sample.sentHeight,
      sentFps: sample.sentFps,
      encodeTimeMs: sample.encodeTimeMs,
      qualityLimitationReason: sample.qualityLimitationReason,
      packetLossRate: sample.packetLossRate,
      rttMs: sample.rttMs,
      jitterMs: sample.jitterMs,
      receivedHeight: sample.receivedHeight,
      receivedFps: sample.receivedFps,
      decodedFps: sample.decodedFps,
      renderedFps: sample.renderedFps,
      decodeTimeMs: sample.decodeTimeMs,
      frameDropRatio: sample.frameDropRatio,
      miniBlackStats: sample.miniBlackStats,
    });

    // Compute objective stability score (0..100) from real telemetry only
    let stabilityScore = 100;
    const loss = sample.packetLossRate ?? 0;
    const rtt = sample.rttMs ?? 0;
    const cpu = sample.appCpuPercent ?? 0;
    if (loss > 0.005) stabilityScore -= Math.min(40, Math.round(loss * 600));
    if (rtt > 60) stabilityScore -= Math.min(25, Math.round((rtt - 60) / 8));
    if (sample.qualityLimitationReason === 'bandwidth') stabilityScore -= 20;
    if (sample.qualityLimitationReason === 'cpu') stabilityScore -= 22;
    if (cpu > 75) stabilityScore -= Math.min(20, Math.round(cpu - 75));
    if (typeof sample.frameDropRatio === 'number' && sample.frameDropRatio > 0.02) {
      stabilityScore -= Math.min(25, Math.round(sample.frameDropRatio * 200));
    }
    stabilityScore = Math.max(0, Math.min(100, stabilityScore));

    // Strictly respect manual user configuration: NEVER silently downgrade resolution or FPS
    if (sample.manualLocked) {
      this.activeQuality = sample.configuredQuality;
      this.activeFps = sample.configuredFps;
      this.bitrateMultiplier = 1.0;
      return {
        action: 'hold-manual',
        recommendedQuality: sample.configuredQuality,
        recommendedFps: sample.configuredFps,
        bitrateMultiplier: 1.0,
        bottleneck: bottleneckInfo.stage,
        reason:
          bottleneckInfo.stage === 'none'
            ? 'Configuração manual preservada com desempenho estável.'
            : `Configuração manual preservada (${bottleneckInfo.label}: ${bottleneckInfo.detail})`,
        stabilityScore,
        manualProtected: true,
      };
    }

    const severeStress =
      bottleneckInfo.stage === 'network' ||
      bottleneckInfo.stage === 'encode' ||
      bottleneckInfo.stage === 'decode' ||
      stabilityScore < 65;

    const clearlyHealthy =
      bottleneckInfo.stage === 'none' &&
      stabilityScore >= 88 &&
      loss < 0.01 &&
      (rtt === 0 || rtt < 90);

    if (severeStress) {
      this.consecutiveStressSamples += 1;
      this.consecutiveHealthySamples = 0;
    } else if (clearlyHealthy) {
      this.consecutiveHealthySamples += 1;
      this.consecutiveStressSamples = 0;
    } else {
      // Neutral hysteresis band: decay counters gently so transient spikes never oscillate
      this.consecutiveStressSamples = Math.max(0, this.consecutiveStressSamples - 1);
      this.consecutiveHealthySamples = Math.max(0, this.consecutiveHealthySamples - 1);
    }

    // 1. Degrade ONLY after sustained stress AND outside cooldown
    if (
      this.consecutiveStressSamples >= this.degradeSamplesRequired &&
      sample.now - this.lastDegradeAt >= this.degradeCooldownMs
    ) {
      this.lastDegradeAt = sample.now;
      this.consecutiveStressSamples = 0;

      // Step A: Trim bitrate first before ever touching FPS or resolution
      if (this.bitrateMultiplier > 0.72) {
        this.bitrateMultiplier = Math.max(
          0.68,
          Math.round((this.bitrateMultiplier - 0.14) * 100) / 100,
        );
        return {
          action: 'reduce-bitrate',
          recommendedQuality: this.activeQuality,
          recommendedFps: this.activeFps,
          bitrateMultiplier: this.bitrateMultiplier,
          bottleneck: bottleneckInfo.stage,
          reason: `Ajuste suave de bitrate (${Math.round(this.bitrateMultiplier * 100)}%) por ${bottleneckInfo.label.toLowerCase()}.`,
          stabilityScore,
          manualProtected: false,
        };
      }

      // Step B: Step down high FPS (> 60 -> 60 -> 30) while preserving resolution
      const fpsIdx = FPS_LADDER.indexOf(this.activeFps);
      if (fpsIdx > 0 && (this.activeFps > 60 || bottleneckInfo.stage === 'encode')) {
        this.activeFps = FPS_LADDER[fpsIdx - 1];
        return {
          action: 'reduce-fps',
          recommendedQuality: this.activeQuality,
          recommendedFps: this.activeFps,
          bitrateMultiplier: this.bitrateMultiplier,
          bottleneck: bottleneckInfo.stage,
          reason: `Redução gradual de FPS para ${this.activeFps} FPS para manter estabilidade (${bottleneckInfo.label}).`,
          stabilityScore,
          manualProtected: false,
        };
      }

      // Step C: Last resort — step down resolution by one tier
      const qIdx = QUALITY_LADDER.indexOf(this.activeQuality);
      if (qIdx > 1) {
        this.activeQuality = QUALITY_LADDER[qIdx - 1];
        return {
          action: 'reduce-resolution',
          recommendedQuality: this.activeQuality,
          recommendedFps: this.activeFps,
          bitrateMultiplier: this.bitrateMultiplier,
          bottleneck: bottleneckInfo.stage,
          reason: `Redução controlada de resolução para ${this.activeQuality} após estresse sustentado.`,
          stabilityScore,
          manualProtected: false,
        };
      }
    }

    // 2. Recover gradually ONLY after sustained healthy window AND recovery cooldown
    if (
      this.consecutiveHealthySamples >= this.recoverSamplesRequired &&
      sample.now - this.lastRecoverAt >= this.recoverCooldownMs &&
      sample.now - this.lastDegradeAt >= this.recoverCooldownMs
    ) {
      const targetQIdx = QUALITY_LADDER.indexOf(sample.configuredQuality);
      const curQIdx = QUALITY_LADDER.indexOf(this.activeQuality);
      const targetFpsIdx = FPS_LADDER.indexOf(sample.configuredFps);
      const curFpsIdx = FPS_LADDER.indexOf(this.activeFps);

      if (curQIdx < targetQIdx) {
        this.lastRecoverAt = sample.now;
        this.consecutiveHealthySamples = 0;
        this.activeQuality = QUALITY_LADDER[curQIdx + 1];
        return {
          action: 'recover-resolution',
          recommendedQuality: this.activeQuality,
          recommendedFps: this.activeFps,
          bitrateMultiplier: this.bitrateMultiplier,
          bottleneck: 'none',
          reason: `Conexão e GPU estáveis — restaurando resolução para ${this.activeQuality}.`,
          stabilityScore,
          manualProtected: false,
        };
      }

      if (curFpsIdx < targetFpsIdx) {
        this.lastRecoverAt = sample.now;
        this.consecutiveHealthySamples = 0;
        this.activeFps = FPS_LADDER[curFpsIdx + 1];
        return {
          action: 'recover-fps',
          recommendedQuality: this.activeQuality,
          recommendedFps: this.activeFps,
          bitrateMultiplier: this.bitrateMultiplier,
          bottleneck: 'none',
          reason: `Folga estável confirmada — restaurando fluidez para ${this.activeFps} FPS.`,
          stabilityScore,
          manualProtected: false,
        };
      }

      if (this.bitrateMultiplier < 1.0) {
        this.lastRecoverAt = sample.now;
        this.consecutiveHealthySamples = 0;
        this.bitrateMultiplier = Math.min(
          1.0,
          Math.round((this.bitrateMultiplier + 0.14) * 100) / 100,
        );
        return {
          action: 'recover-bitrate',
          recommendedQuality: this.activeQuality,
          recommendedFps: this.activeFps,
          bitrateMultiplier: this.bitrateMultiplier,
          bottleneck: 'none',
          reason: `Folga estável — elevando bitrate para ${Math.round(this.bitrateMultiplier * 100)}%.`,
          stabilityScore,
          manualProtected: false,
        };
      }
    }

    return {
      action: 'hold',
      recommendedQuality: this.activeQuality,
      recommendedFps: this.activeFps,
      bitrateMultiplier: this.bitrateMultiplier,
      bottleneck: bottleneckInfo.stage,
      reason: bottleneckInfo.detail,
      stabilityScore,
      manualProtected: false,
    };
  }
}

export interface RealDesktopDiagnosticsSnapshot {
  role: 'transmitter' | 'receiver';
  bottleneckStage: PipelineBottleneckStage;
  bottleneckLabel: string;
  bottleneckDetail: string;
  transmitter: {
    sentResolution: string | null;
    sentFps: number | null;
    bitrateBps: number | null;
    codec: string | null;
    encoderMode: string | null;
    encoderImplementation: string | null;
    encodeTimeMs: number | null;
    framesDropped: number | null;
    rttMs: number | null;
    jitterMs: number | null;
    packetLossRate: number | null;
    appCpuPercent: number | null;
    gpuHardwareFamily: string | null;
    vramMb: number | null;
    d3d11FeatureLevel: string | null;
  };
  receiver: {
    receivedResolution: string | null;
    receivedFps: number | null;
    decodedFps: number | null;
    renderedFps: number | null;
    bitrateBps: number | null;
    codec: string | null;
    decoderMode: string | null;
    decoderImplementation: string | null;
    decodeTimeMs: number | null;
    framesDroppedTotal: number | null;
    packetsDiscardedTotal: number | null;
    jitterMs: number | null;
    lossRate: number | null;
  };
  miniTela: {
    active: boolean;
    sourceResolution: string | null;
    deliveredResolution: string | null;
    deliveredFps: number | null;
    targetFps: number | null;
    encodeMs: number | null;
    droppedOverload: number | null;
  };
}

export function buildRealDesktopDiagnosticsSnapshot(params: {
  role: 'transmitter' | 'receiver';
  configuredQuality?: StreamQuality | null;
  configuredFps?: number | null;
  tx?: {
    width?: number | null;
    height?: number | null;
    captureFps?: number | null;
    sentFps?: number | null;
    bitrateBps?: number | null;
    codec?: string | null;
    encoderMode?: string | null;
    encoderImplementation?: string | null;
    encodeTimeMs?: number | null;
    framesDropped?: number | null;
    rttMs?: number | null;
    jitterMs?: number | null;
    packetLossRate?: number | null;
    qualityLimitationReason?: string | null;
    appCpuPercent?: number | null;
    gpuHardwareFamily?: string | null;
    vramMb?: number | null;
    d3d11FeatureLevel?: string | null;
  } | null;
  rx?: {
    width?: number | null;
    height?: number | null;
    receivedFps?: number | null;
    decodedFps?: number | null;
    renderedFps?: number | null;
    bitrateBps?: number | null;
    codec?: string | null;
    decoderMode?: string | null;
    decoderImplementation?: string | null;
    decodeTimeMs?: number | null;
    framesDroppedTotal?: number | null;
    packetsDiscardedTotal?: number | null;
    frameDropRatio?: number | null;
    jitterMs?: number | null;
    lossRate?: number | null;
  } | null;
  miniBlackStats?: MiniBlackSchedulerStats | null;
}): RealDesktopDiagnosticsSnapshot {
  const tx = params.tx ?? null;
  const rx = params.rx ?? null;
  const mb = params.miniBlackStats ?? null;

  const bottleneck = identifyPipelineBottleneck({
    configuredQuality: params.configuredQuality ?? null,
    configuredFps: params.configuredFps ?? null,
    sourceHeight: tx?.height ?? null,
    captureFps: tx?.captureFps ?? null,
    sentHeight: tx?.height ?? null,
    sentFps: tx?.sentFps ?? null,
    encodeTimeMs: tx?.encodeTimeMs ?? null,
    qualityLimitationReason: tx?.qualityLimitationReason ?? null,
    packetLossRate: rx?.lossRate ?? tx?.packetLossRate ?? null,
    rttMs: tx?.rttMs ?? null,
    jitterMs: rx?.jitterMs ?? tx?.jitterMs ?? null,
    receivedHeight: rx?.height ?? null,
    receivedFps: rx?.receivedFps ?? null,
    decodedFps: rx?.decodedFps ?? null,
    renderedFps: rx?.renderedFps ?? null,
    decodeTimeMs: rx?.decodeTimeMs ?? null,
    frameDropRatio: rx?.frameDropRatio ?? null,
    miniBlackStats: mb,
  });

  return {
    role: params.role,
    bottleneckStage: bottleneck.stage,
    bottleneckLabel: bottleneck.label,
    bottleneckDetail: bottleneck.detail,
    transmitter: {
      sentResolution:
        tx?.width && tx?.height ? `${tx.width}×${tx.height}` : null,
      sentFps: tx?.sentFps ?? null,
      bitrateBps: tx?.bitrateBps ?? null,
      codec: tx?.codec ?? null,
      encoderMode: tx?.encoderMode ?? null,
      encoderImplementation: tx?.encoderImplementation ?? null,
      encodeTimeMs: tx?.encodeTimeMs ?? null,
      framesDropped: tx?.framesDropped ?? null,
      rttMs: tx?.rttMs ?? null,
      jitterMs: tx?.jitterMs ?? null,
      packetLossRate: tx?.packetLossRate ?? null,
      appCpuPercent: tx?.appCpuPercent ?? null,
      gpuHardwareFamily: tx?.gpuHardwareFamily ?? null,
      vramMb: tx?.vramMb ?? null,
      d3d11FeatureLevel: tx?.d3d11FeatureLevel ?? null,
    },
    receiver: {
      receivedResolution:
        rx?.width && rx?.height ? `${rx.width}×${rx.height}` : null,
      receivedFps: rx?.receivedFps ?? null,
      decodedFps: rx?.decodedFps ?? null,
      renderedFps: rx?.renderedFps ?? null,
      bitrateBps: rx?.bitrateBps ?? null,
      codec: rx?.codec ?? null,
      decoderMode: rx?.decoderMode ?? null,
      decoderImplementation: rx?.decoderImplementation ?? null,
      decodeTimeMs: rx?.decodeTimeMs ?? null,
      framesDroppedTotal: rx?.framesDroppedTotal ?? null,
      packetsDiscardedTotal: rx?.packetsDiscardedTotal ?? null,
      jitterMs: rx?.jitterMs ?? null,
      lossRate: rx?.lossRate ?? null,
    },
    miniTela: {
      active: Boolean(mb),
      sourceResolution:
        mb && mb.sourceWidth > 0 && mb.sourceHeight > 0
          ? `${mb.sourceWidth}×${mb.sourceHeight}`
          : null,
      deliveredResolution:
        mb && mb.lastWidth > 0 && mb.lastHeight > 0
          ? `${mb.lastWidth}×${mb.lastHeight}`
          : null,
      deliveredFps: mb ? mb.deliveredFps : null,
      targetFps: mb ? mb.targetFps : null,
      encodeMs: mb ? mb.lastEncodeMs : null,
      droppedOverload: mb ? mb.droppedOverload : null,
    },
  };
}
