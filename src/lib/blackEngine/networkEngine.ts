export type NetworkCongestionState = 'healthy' | 'mild' | 'congested' | 'severe';

export type NetworkPathKind =
  | 'sfu-cloud'
  | 'direct-lan'
  | 'direct-stun'
  | 'turn-relay'
  | 'unknown';

export interface NetworkSampleInput {
  rttMs: number | null;
  jitterMs: number | null;
  packetLossRate: number | null; // 0..1
  retransmitRate?: number | null; // 0..1
  availableOutgoingBitrateBps?: number | null;
  availableIncomingBitrateBps?: number | null;
  targetBitrateBps?: number | null;
  bandwidthLimited?: boolean;
  candidateType?: 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown' | null;
  transport?: 'livekit' | 'p2p';
  now?: number;
}

export interface NetworkEvaluationResult {
  congestionState: NetworkCongestionState;
  pathKind: NetworkPathKind;
  recommendedBitrateScale: number; // 0.65 .. 1.0
  isRecovering: boolean;
  shouldAvoidAggressiveDowngrade: boolean;
  rttMs: number | null;
  jitterMs: number | null;
  packetLossPct: number | null;
  bweHeadroomRatio: number | null;
  reason: string;
}

export function classifyNetworkPathKind(params: {
  transport?: 'livekit' | 'p2p';
  candidateType?: 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown' | null;
}): NetworkPathKind {
  if (params.transport === 'livekit') return 'sfu-cloud';
  switch (params.candidateType) {
    case 'host':
      return 'direct-lan';
    case 'srflx':
    case 'prflx':
      return 'direct-stun';
    case 'relay':
      return 'turn-relay';
    default:
      return 'unknown';
  }
}

/**
 * Black Network Engine — non-aggressive, anti-oscillation network health &
 * congestion controller.
 *
 * Design rules:
 * - Never reacts to a single transient spike (requires sustained samples).
 * - Preserves STUN/direct transport priority; only observes TURN relay usage.
 * - Steps bitrate down gradually (never collapsing quality on first dip) and
 *   recovers smoothly once loss/RTT/jitter stabilize.
 */
export class BlackNetworkEngine {
  private congestionState: NetworkCongestionState = 'healthy';
  private recommendedScale = 1.0;
  private badStreak = 0;
  private healthyStreak = 0;
  private lastScaleChangeAt = 0;
  private lastEvaluation: NetworkEvaluationResult | null = null;

  private readonly minScale: number;
  private readonly downCooldownMs: number;
  private readonly upCooldownMs: number;

  constructor(options?: {
    minScale?: number;
    downCooldownMs?: number;
    upCooldownMs?: number;
  }) {
    this.minScale = options?.minScale ?? 0.72;
    this.downCooldownMs = options?.downCooldownMs ?? 5_000;
    this.upCooldownMs = options?.upCooldownMs ?? 8_000;
  }

  getState(): NetworkEvaluationResult | null {
    return this.lastEvaluation;
  }

  getRecommendedBitrateScale(): number {
    return this.recommendedScale;
  }

  reset(): void {
    this.congestionState = 'healthy';
    this.recommendedScale = 1.0;
    this.badStreak = 0;
    this.healthyStreak = 0;
    this.lastScaleChangeAt = 0;
    this.lastEvaluation = null;
  }

  evaluate(sample: NetworkSampleInput): NetworkEvaluationResult {
    const now = sample.now ?? Date.now();
    const loss =
      typeof sample.packetLossRate === 'number' && Number.isFinite(sample.packetLossRate)
        ? Math.max(0, sample.packetLossRate)
        : 0;
    const retransmit =
      typeof sample.retransmitRate === 'number' && Number.isFinite(sample.retransmitRate)
        ? Math.max(0, sample.retransmitRate)
        : 0;
    const rtt =
      typeof sample.rttMs === 'number' && Number.isFinite(sample.rttMs)
        ? sample.rttMs
        : null;
    const jitter =
      typeof sample.jitterMs === 'number' && Number.isFinite(sample.jitterMs)
        ? sample.jitterMs
        : null;

    const bwe = sample.availableOutgoingBitrateBps ?? sample.availableIncomingBitrateBps ?? null;
    const bweHeadroomRatio =
      typeof bwe === 'number' &&
      bwe > 0 &&
      typeof sample.targetBitrateBps === 'number' &&
      sample.targetBitrateBps > 0
        ? Number((bwe / sample.targetBitrateBps).toFixed(2))
        : null;

    const pathKind = classifyNetworkPathKind({
      transport: sample.transport,
      candidateType: sample.candidateType,
    });

    const isSevereInstant =
      loss >= 0.06 ||
      retransmit >= 0.1 ||
      (rtt !== null && rtt >= 320 && loss >= 0.02);

    const isCongestedInstant =
      !isSevereInstant &&
      (loss >= 0.025 ||
        retransmit >= 0.05 ||
        (jitter !== null && jitter >= 45 && loss >= 0.01) ||
        (rtt !== null && rtt >= 220 && Boolean(sample.bandwidthLimited)));

    const isMildInstant =
      !isSevereInstant &&
      !isCongestedInstant &&
      (loss >= 0.01 ||
        (jitter !== null && jitter >= 28) ||
        (bweHeadroomRatio !== null && bweHeadroomRatio < 0.85 && Boolean(sample.bandwidthLimited)));

    let isRecovering = false;
    let reason = 'Rede estável com boa margem de envio.';

    if (isSevereInstant || isCongestedInstant) {
      this.badStreak += 1;
      this.healthyStreak = 0;

      // Anti-oscillation: require 2 consecutive congested samples (or 1 severe if already congested)
      const requiredBadSamples = isSevereInstant && this.congestionState !== 'healthy' ? 1 : 2;
      if (this.badStreak >= requiredBadSamples) {
        this.congestionState = isSevereInstant ? 'severe' : 'congested';
        if (now - this.lastScaleChangeAt >= this.downCooldownMs) {
          const stepDown = isSevereInstant ? 0.1 : 0.06;
          this.recommendedScale = Number(
            Math.max(this.minScale, this.recommendedScale - stepDown).toFixed(2),
          );
          this.lastScaleChangeAt = now;
        }
        reason = isSevereInstant
          ? `Congestionamento severo (perda ${(loss * 100).toFixed(1)}%${rtt !== null ? `, RTT ${Math.round(rtt)} ms` : ''}) — redução gradual ativa.`
          : `Congestionamento moderado (perda ${(loss * 100).toFixed(1)}%${rtt !== null ? `, RTT ${Math.round(rtt)} ms` : ''}) — ajustando bitrate suavemente.`;
      } else {
        this.congestionState = 'mild';
        reason = 'Oscilação pontual detectada — aguardando confirmação antes de reduzir qualidade.';
      }
    } else if (isMildInstant) {
      this.badStreak = Math.max(0, this.badStreak - 1);
      this.healthyStreak = 0;
      this.congestionState = 'mild';
      reason = 'Sinal leve de pressão de rede — mantendo resolução e FPS atuais.';
    } else {
      this.badStreak = 0;
      this.healthyStreak += 1;

      if (this.recommendedScale < 1.0) {
        isRecovering = true;
        if (this.healthyStreak >= 3 && now - this.lastScaleChangeAt >= this.upCooldownMs) {
          this.recommendedScale = Number(
            Math.min(1.0, this.recommendedScale + 0.05).toFixed(2),
          );
          this.lastScaleChangeAt = now;
          this.healthyStreak = 0;
        }
        this.congestionState = this.recommendedScale >= 0.98 ? 'healthy' : 'mild';
        reason = `Rede estabilizada — recuperando bitrate gradualmente (${Math.round(this.recommendedScale * 100)}%).`;
      } else {
        this.congestionState = 'healthy';
        reason =
          pathKind === 'turn-relay'
            ? 'Conexão estável via Cloudflare TURN relay.'
            : pathKind === 'direct-stun' || pathKind === 'direct-lan'
              ? 'Conexão P2P direta estável sem relay TURN.'
              : 'Conexão estável com margem adequada.';
      }
    }

    const result: NetworkEvaluationResult = {
      congestionState: this.congestionState,
      pathKind,
      recommendedBitrateScale: this.recommendedScale,
      isRecovering,
      shouldAvoidAggressiveDowngrade: this.badStreak < 2 || this.congestionState === 'mild',
      rttMs: rtt !== null ? Math.round(rtt) : null,
      jitterMs: jitter !== null ? Number(jitter.toFixed(1)) : null,
      packetLossPct: Number((loss * 100).toFixed(2)),
      bweHeadroomRatio,
      reason,
    };
    this.lastEvaluation = result;
    return result;
  }
}
