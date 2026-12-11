import { VideoQuality } from 'livekit-client';
import type {
  PublicationLayerCapabilities,
  ViewerFpsChoiceValue,
  ViewerInternalTelemetry,
  ViewerQualityChoiceValue,
} from '../viewerOptimization';
import {
  evaluateViewerActiveDeliveryState,
  resolveLayerForQualityChoice,
} from '../viewerOptimization';
import { QUALITY_PRESETS, type StreamFps, type StreamQuality } from '../../shared/types';

export type ViewerLimitationCategory =
  | 'none'
  | 'capture'
  | 'encode'
  | 'sfu-layer'
  | 'network'
  | 'decode'
  | 'render';

export interface ViewerLayerRecoveryDecision {
  shouldReassert: boolean;
  targetQuality: VideoQuality;
  targetDimensions: { width: number; height: number } | null;
  reason: string | null;
}

export interface UniversalViewerDeliveryDiagnosis {
  category: ViewerLimitationCategory;
  deliveredQualityTier: StreamQuality | null;
  isQualityDelivered: boolean;
  isFpsDelivered: boolean;
  technicalReason: string | null;
}

const QUALITY_TARGET_HEIGHT: Record<Exclude<ViewerQualityChoiceValue, 'auto'>, number> = {
  '480p': 480,
  '720p': 720,
  '1080p': 1080,
  '1440p': 1440,
  '2160p': 2160,
};

/**
 * Guard against SFU stuck-on-720p / AdaptiveStream / Dynacast ramp-up stall:
 *
 * When a viewer explicitly chooses 1080p, 2K (1440p), or 4K (2160p) (or Auto on capable hardware
 * with a large player), and the publication genuinely advertises that top layer,
 * LiveKit SFU can initially serve 720p during startup BWE ramp-up and stay there
 * unless layer preference + dimensions are cleanly re-asserted once BWE & decode are healthy.
 *
 * Bounded by maxAttempts & cooldownMs so it never spams the SFU or causes black screens.
 */
export class BlackViewerLayerRecoveryController {
  private mismatchStreak = 0;
  private attemptsForCurrentTarget = 0;
  private lastAttemptAt = 0;
  private lastTargetKey = '';

  private readonly maxAttempts: number;
  private readonly cooldownMs: number;
  private readonly requiredMismatchSamples: number;

  constructor(options?: {
    maxAttempts?: number;
    cooldownMs?: number;
    requiredMismatchSamples?: number;
  }) {
    this.maxAttempts = options?.maxAttempts ?? 4;
    this.cooldownMs = options?.cooldownMs ?? 8_000;
    this.requiredMismatchSamples = options?.requiredMismatchSamples ?? 3;
  }

  reset(): void {
    this.mismatchStreak = 0;
    this.attemptsForCurrentTarget = 0;
    this.lastAttemptAt = 0;
    this.lastTargetKey = '';
  }

  evaluate(params: {
    selectedQuality: ViewerQualityChoiceValue;
    pubCaps: PublicationLayerCapabilities | null;
    sourceMaxHeight: number;
    telemetry: ViewerInternalTelemetry | null;
    playerCssWidth?: number | null;
    playerCssHeight?: number | null;
    now?: number;
  }): ViewerLayerRecoveryDecision {
    const now = params.now ?? Date.now();
    const { selectedQuality, pubCaps, sourceMaxHeight, telemetry } = params;

    if (!pubCaps || !telemetry || !telemetry.receivedHeight || telemetry.receivedHeight <= 0) {
      return { shouldReassert: false, targetQuality: VideoQuality.HIGH, targetDimensions: null, reason: null };
    }

    // Only recover when explicit choice is >= 1080p (manual priority over player dimensions!)
    // OR Auto mode when source >= 1080p and player is large enough (>= 900px wide)
    const effectiveChoice: Exclude<ViewerQualityChoiceValue, 'auto'> | null =
      selectedQuality !== 'auto'
        ? selectedQuality
        : sourceMaxHeight >= 2000 && (params.playerCssWidth ?? 0) >= 1400
          ? '2160p'
          : sourceMaxHeight >= 1440 && (params.playerCssWidth ?? 0) >= 1200
            ? '1440p'
            : sourceMaxHeight >= 1000 && (params.playerCssWidth ?? 0) >= 860
              ? '1080p'
              : null;

    if (!effectiveChoice || effectiveChoice === '480p' || effectiveChoice === '720p') {
      this.mismatchStreak = 0;
      return { shouldReassert: false, targetQuality: VideoQuality.HIGH, targetDimensions: null, reason: null };
    }

    const desiredHeight = QUALITY_TARGET_HEIGHT[effectiveChoice];
    const targetKey = `${selectedQuality}:${effectiveChoice}:${sourceMaxHeight}`;
    if (targetKey !== this.lastTargetKey) {
      this.lastTargetKey = targetKey;
      this.mismatchStreak = 0;
      this.attemptsForCurrentTarget = 0;
    }

    // Source must genuinely support the desired height
    if (sourceMaxHeight < Math.round(desiredHeight * 0.88)) {
      this.mismatchStreak = 0;
      return { shouldReassert: false, targetQuality: VideoQuality.HIGH, targetDimensions: null, reason: null };
    }

    // Already receiving the target tier
    if (telemetry.receivedHeight >= Math.round(desiredHeight * 0.88)) {
      this.mismatchStreak = 0;
      this.attemptsForCurrentTarget = 0;
      return { shouldReassert: false, targetQuality: VideoQuality.HIGH, targetDimensions: null, reason: null };
    }

    // Don't force upgrade while connection or local decoder is visibly stressed
    const networkHealthy =
      telemetry.lossRate < 0.015 &&
      telemetry.freezeDelta === 0 &&
      telemetry.pauseDelta === 0 &&
      telemetry.frameDropRatio < 0.05;
    if (!networkHealthy) {
      this.mismatchStreak = 0;
      return { shouldReassert: false, targetQuality: VideoQuality.HIGH, targetDimensions: null, reason: null };
    }

    this.mismatchStreak += 1;
    if (
      this.mismatchStreak < this.requiredMismatchSamples ||
      this.attemptsForCurrentTarget >= this.maxAttempts ||
      now - this.lastAttemptAt < this.cooldownMs
    ) {
      return { shouldReassert: false, targetQuality: VideoQuality.HIGH, targetDimensions: null, reason: null };
    }

    const resolved = resolveLayerForQualityChoice(effectiveChoice, pubCaps, {
      sourceMaxHeight,
    });
    const preset = QUALITY_PRESETS[effectiveChoice];
    const targetDimensions = resolved.matchedLayer
      ? { width: resolved.matchedLayer.width, height: resolved.matchedLayer.height }
      : { width: preset.width, height: preset.height };

    this.attemptsForCurrentTarget += 1;
    this.lastAttemptAt = now;
    this.mismatchStreak = 0;

    return {
      shouldReassert: true,
      targetQuality: resolved.targetQuality,
      targetDimensions,
      reason: `Camada travada em ${telemetry.receivedHeight}p apesar da rede saudável — solicitando novamente ${effectiveChoice} (${targetDimensions.width}×${targetDimensions.height}) ao SFU.`,
    };
  }
}

/**
 * Produces an honest, technically accurate diagnosis when the viewer's received
 * resolution or FPS differs from their requested selection.
 */
export function diagnoseUniversalViewerDelivery(params: {
  selectedQuality: ViewerQualityChoiceValue;
  selectedFps: ViewerFpsChoiceValue;
  sourceMaxHeight: number;
  sourceMaxFps: StreamFps;
  originEncodedHeight?: number | null;
  originCaptureHeight?: number | null;
  originEncodeFps?: number | null;
  telemetry: ViewerInternalTelemetry | null;
}): UniversalViewerDeliveryDiagnosis {
  const {
    selectedQuality,
    selectedFps,
    sourceMaxHeight,
    sourceMaxFps,
    originEncodedHeight = null,
    originCaptureHeight = null,
    originEncodeFps = null,
    telemetry,
  } = params;

  const effectiveDeliveredFps =
    telemetry?.renderedFps != null && telemetry?.decodedFps != null
      ? Math.min(telemetry.renderedFps, telemetry.decodedFps)
      : (telemetry?.renderedFps ?? telemetry?.decodedFps ?? telemetry?.receivedFps ?? null);

  const activeState = evaluateViewerActiveDeliveryState({
    selectedQuality,
    selectedFps,
    receivedHeight: telemetry?.receivedHeight ?? null,
    receivedFps: effectiveDeliveredFps,
  });

  if (!telemetry) {
    return {
      category: 'none',
      deliveredQualityTier: activeState.deliveredQualityTier,
      isQualityDelivered: activeState.isSelectedQualityDelivered,
      isFpsDelivered: activeState.isSelectedFpsDelivered,
      technicalReason: null,
    };
  }

  // Quality mismatch diagnosis
  if (selectedQuality !== 'auto' && !activeState.isSelectedQualityDelivered) {
    const wantedHeight = QUALITY_TARGET_HEIGHT[selectedQuality];
    if (originCaptureHeight !== null && originCaptureHeight < Math.round(wantedHeight * 0.88)) {
      return {
        category: 'capture',
        deliveredQualityTier: activeState.deliveredQualityTier,
        isQualityDelivered: false,
        isFpsDelivered: activeState.isSelectedFpsDelivered,
        technicalReason: `A captura na origem está em ${originCaptureHeight}p (abaixo de ${selectedQuality}).`,
      };
    }
    if (originEncodedHeight !== null && originEncodedHeight < Math.round(wantedHeight * 0.88)) {
      return {
        category: 'encode',
        deliveredQualityTier: activeState.deliveredQualityTier,
        isQualityDelivered: false,
        isFpsDelivered: activeState.isSelectedFpsDelivered,
        technicalReason: `O transmissor está codificando em ${originEncodedHeight}p no momento.`,
      };
    }
    if (telemetry.lossRate >= 0.02 || telemetry.freezeDelta > 0) {
      return {
        category: 'network',
        deliveredQualityTier: activeState.deliveredQualityTier,
        isQualityDelivered: false,
        isFpsDelivered: activeState.isSelectedFpsDelivered,
        technicalReason: `Perda de pacotes (${(telemetry.lossRate * 100).toFixed(1)}%) ou limite de banda manteve a recepção em ${telemetry.receivedHeight ?? '?'}p.`,
      };
    }
    if (sourceMaxHeight >= Math.round(wantedHeight * 0.88)) {
      return {
        category: 'sfu-layer',
        deliveredQualityTier: activeState.deliveredQualityTier,
        isQualityDelivered: false,
        isFpsDelivered: activeState.isSelectedFpsDelivered,
        technicalReason: `A camada ${selectedQuality} existe na transmissão, mas o servidor ainda está entregando ${telemetry.receivedHeight ?? '?'}p (estimativa de banda ou troca de camada pendente).`,
      };
    }
  }

  // FPS mismatch diagnosis
  if (selectedFps !== 'auto' && !activeState.isSelectedFpsDelivered) {
    if (
      telemetry.renderedFps !== null &&
      telemetry.decodedFps !== null &&
      telemetry.renderedFps < Math.round(telemetry.decodedFps * 0.8)
    ) {
      return {
        category: 'render',
        deliveredQualityTier: activeState.deliveredQualityTier,
        isQualityDelivered: activeState.isSelectedQualityDelivered,
        isFpsDelivered: false,
        technicalReason: `Renderização local em ${telemetry.renderedFps} FPS abaixo do decodificado (${telemetry.decodedFps} FPS).`,
      };
    }
    if (
      telemetry.frameDropRatio >= 0.06 ||
      (telemetry.decodeTimeMs !== null && telemetry.decodeTimeMs > 1000 / selectedFps)
    ) {
      return {
        category: 'decode',
        deliveredQualityTier: activeState.deliveredQualityTier,
        isQualityDelivered: activeState.isSelectedQualityDelivered,
        isFpsDelivered: false,
        technicalReason: `Decodificador local (${telemetry.decoderMode === 'hardware' ? 'GPU' : 'CPU'}) descartando quadros em ${selectedFps} FPS.`,
      };
    }
    if (originEncodeFps !== null && originEncodeFps < Math.round(selectedFps * 0.82)) {
      return {
        category: 'encode',
        deliveredQualityTier: activeState.deliveredQualityTier,
        isQualityDelivered: activeState.isSelectedQualityDelivered,
        isFpsDelivered: false,
        technicalReason: `A origem está enviando ${originEncodeFps} FPS (abaixo de ${selectedFps} FPS).`,
      };
    }
    if (sourceMaxFps < selectedFps) {
      return {
        category: 'capture',
        deliveredQualityTier: activeState.deliveredQualityTier,
        isQualityDelivered: activeState.isSelectedQualityDelivered,
        isFpsDelivered: false,
        technicalReason: `Transmissão configurada em ${sourceMaxFps} FPS na origem.`,
      };
    }
    return {
      category: 'network',
      deliveredQualityTier: activeState.deliveredQualityTier,
      isQualityDelivered: activeState.isSelectedQualityDelivered,
      isFpsDelivered: false,
      technicalReason: `Recepção atual em ${telemetry.decodedFps ?? telemetry.receivedFps ?? '?'} FPS (meta ${selectedFps} FPS).`,
    };
  }

  return {
    category: 'none',
    deliveredQualityTier: activeState.deliveredQualityTier,
    isQualityDelivered: activeState.isSelectedQualityDelivered,
    isFpsDelivered: activeState.isSelectedFpsDelivered,
    technicalReason: null,
  };
}
