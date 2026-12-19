import {
  BackupCodecPolicy,
  ConnectionQuality,
  ConnectionState,
  supportsAV1,
  supportsVP9,
  Track,
  VideoPreset,
  VideoQuality,
  type BackupVideoCodec,
  type LocalAudioTrack,
  type LocalTrackPublication,
  type LocalVideoTrack,
  type RemoteTrack,
  type RemoteTrackPublication,
  type Room,
  type ScalabilityMode,
  type TrackPublishOptions,
  type VideoCodec,
} from 'livekit-client';
import {
  AdaptiveAudioBitrateController,
  buildDisplayAudioPublishOptions,
  enforceAudioSenderEncoding,
} from './audioOptimization';
import type { ScreenCaptureResult } from './streamClient';
import {
  isAmdAmfGpu,
  isAmdRdna3Av1Gpu,
  isNvidiaH264PrimaryGpu,
  type EncoderExecutionMode,
  type HardwareCapabilitiesReport,
  type LiveEncoderDiagnostics,
  type PublishCodecPlan,
} from './hardwareAcceleration';
import {
  MAX_MANUAL_BITRATE_MBPS,
  QUALITY_PRESETS,
  resolveTargetBitrateBps,
  type AdaptiveEncoderObservability,
  type AdaptiveEncoderSwitchEvent,
  type BlackBoostConfig,
  type BlackBoostTelemetry,
  type DesktopCodecPreference,
  type HardwareAccelerationMode,
  type OriginBottleneck,
  type QualityPresetConfig,
  type StreamFps,
  type StreamQuality,
} from '../shared/types';

export interface NetworkMetricsSample {
  lossRate: number;
  retransmitRate: number;
  jitterMs: number;
  rttMs: number;
  bandwidthLimited: boolean;
  targetBitrateBps: number | null;
  availableOutgoingBitrateBps?: number | null;
  bitrateBps?: number | null;
  encodeTimeMs?: number | null;
  encodeFps?: number | null;
  targetFps?: number | null;
  bottleneck?: OriginBottleneck;
}

export interface BroadcasterBitratePrev {
  packetsSent: number;
  packetsLost: number;
  retransmittedPacketsSent: number;
  bytesSent?: number;
  timestamp: number;
}

export interface BitrateAdjustmentResult {
  scale: number;
  changed: boolean;
  appliedMaxBitrate: number | null;
  sample: NetworkMetricsSample | null;
}

export function normalizeServerMimeToVideoCodec(mime?: string): VideoCodec | null {
  if (!mime) return null;
  const lower = mime.toLowerCase();
  if (lower.includes('h264')) return 'h264';
  if (lower.includes('vp9')) return 'vp9';
  if (lower.includes('av1')) return 'av1';
  if (lower.includes('vp8')) return 'vp8';
  if (lower.includes('h265') || lower.includes('hevc')) return 'h265';
  return null;
}

function isServerVersionAbove(
  serverVersion: string | undefined,
  minVersion: string,
): boolean {
  if (!serverVersion) return false;
  const parse = (v: string) =>
    v
      .replace(/^v/i, '')
      .split('.')
      .slice(0, 3)
      .map((n) => parseInt(n, 10) || 0);
  const a = parse(serverVersion);
  const b = parse(minVersion);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] ?? 0) > (b[i] ?? 0)) return true;
    if ((a[i] ?? 0) < (b[i] ?? 0)) return false;
  }
  return false;
}

export interface ScreenShareLayerPlan {
  targetPreset: QualityPresetConfig;
  effectiveWidth: number;
  effectiveHeight: number;
  maxBitrate: number;
  simulcastLayers: VideoPreset[];
  requiredTopScaleDownBy: number;
}

export function getSimulcastExtraLayerBitrate(
  layerQuality: StreamQuality,
  primaryMaxBitrate: number,
): number {
  if (layerQuality === '1080p') {
    return Math.min(
      8_500_000,
      Math.max(3_200_000, Math.round(primaryMaxBitrate * 0.55)),
    );
  }
  if (layerQuality === '720p') {
    return Math.min(
      2_500_000,
      Math.max(1_000_000, Math.round(primaryMaxBitrate * 0.5)),
    );
  }
  return Math.min(
    1_000_000,
    Math.max(350_000, Math.round(primaryMaxBitrate * 0.4)),
  );
}

/**
 * Computes strictly bounded simulcast presets and downscale factor so selecting
 * 480p / 720p / 1080p / 1440p (2K) NEVER leaks a higher resolution layer even
 * when Chrome getDisplayMedia keeps native tab dimensions.
 */
export function buildScreenShareLayerPlan(params: {
  quality: StreamQuality;
  fps: StreamFps;
  nativeWidth: number | null;
  nativeHeight: number | null;
  manualBitrateMbps?: number | null;
  maxManualBitrateMbps?: number;
  /** Optional cap on extra simulcast layers (e.g. 1 on constrained 6 GB NVENC GPUs to avoid 3x concurrent NVENC sessions) */
  maxExtraSimulcastLayers?: number;
}): ScreenShareLayerPlan {
  const {
    quality,
    fps,
    nativeWidth,
    nativeHeight,
    manualBitrateMbps,
    maxManualBitrateMbps = MAX_MANUAL_BITRATE_MBPS,
    maxExtraSimulcastLayers,
  } = params;
  const targetPreset = QUALITY_PRESETS[quality];
  const maxBitrate = resolveTargetBitrateBps(
    quality,
    fps,
    manualBitrateMbps,
    maxManualBitrateMbps,
  );

  const boundedWidth = nativeWidth
    ? Math.min(nativeWidth, targetPreset.width)
    : targetPreset.width;
  const boundedHeight = nativeHeight
    ? Math.min(nativeHeight, targetPreset.height)
    : targetPreset.height;

  const simulcastLayers: VideoPreset[] = [];
  const lowLayerFps = Math.min(fps, 30) as StreamFps;
  // Keep 1080p / 720p mid-tier layers smooth (up to 60 FPS) when host streams >= 60 FPS
  const midLayerFps = (fps >= 60 ? 60 : fps) as StreamFps;
  const p480 = QUALITY_PRESETS['480p'];
  const p720 = QUALITY_PRESETS['720p'];
  const p1080 = QUALITY_PRESETS['1080p'];

  if (quality === '2160p') {
    if (boundedHeight >= 560) {
      simulcastLayers.push(
        new VideoPreset(
          p480.width,
          p480.height,
          getSimulcastExtraLayerBitrate('480p', maxBitrate),
          lowLayerFps,
        ),
      );
    }
    if (boundedHeight >= 1150) {
      simulcastLayers.push(
        new VideoPreset(
          p1080.width,
          p1080.height,
          getSimulcastExtraLayerBitrate('1080p', maxBitrate),
          midLayerFps,
        ),
      );
    } else if (boundedHeight >= 800) {
      simulcastLayers.push(
        new VideoPreset(
          p720.width,
          p720.height,
          getSimulcastExtraLayerBitrate('720p', maxBitrate),
          midLayerFps,
        ),
      );
    }
  } else if (quality === '1440p') {
    if (boundedHeight >= 560) {
      simulcastLayers.push(
        new VideoPreset(
          p480.width,
          p480.height,
          getSimulcastExtraLayerBitrate('480p', maxBitrate),
          lowLayerFps,
        ),
      );
    }
    if (boundedHeight >= 1150) {
      simulcastLayers.push(
        new VideoPreset(
          p1080.width,
          p1080.height,
          getSimulcastExtraLayerBitrate('1080p', maxBitrate),
          midLayerFps,
        ),
      );
    } else if (boundedHeight >= 800) {
      simulcastLayers.push(
        new VideoPreset(
          p720.width,
          p720.height,
          getSimulcastExtraLayerBitrate('720p', maxBitrate),
          midLayerFps,
        ),
      );
    }
  } else if (quality === '1080p') {
    if (boundedHeight >= 560) {
      simulcastLayers.push(
        new VideoPreset(
          p480.width,
          p480.height,
          getSimulcastExtraLayerBitrate('480p', maxBitrate),
          lowLayerFps,
        ),
      );
    }
    if (boundedHeight >= 800) {
      simulcastLayers.push(
        new VideoPreset(
          p720.width,
          p720.height,
          getSimulcastExtraLayerBitrate('720p', maxBitrate),
          lowLayerFps,
        ),
      );
    }
  } else if (quality === '720p') {
    if (boundedHeight >= 560) {
      simulcastLayers.push(
        new VideoPreset(
          p480.width,
          p480.height,
          getSimulcastExtraLayerBitrate('480p', maxBitrate),
          lowLayerFps,
        ),
      );
    }
  }
  // For '480p', publish a single stream without extra lower simulcast layers.

  // When maxExtraSimulcastLayers is explicitly bounded (e.g. 1 on RTX 3050 6 GB),
  // keep the highest-resolution fallback layer (720p for 1080p, 1080p for 1440p)
  // and drop the redundant lowest layer so NVENC opens at most 2 concurrent sessions.
  const boundedSimulcastLayers =
    typeof maxExtraSimulcastLayers === 'number' &&
    Number.isFinite(maxExtraSimulcastLayers) &&
    maxExtraSimulcastLayers >= 0 &&
    simulcastLayers.length > maxExtraSimulcastLayers
      ? simulcastLayers.slice(simulcastLayers.length - maxExtraSimulcastLayers)
      : simulcastLayers;

  const safeNativeHeight =
    typeof nativeHeight === 'number' &&
    Number.isFinite(nativeHeight) &&
    nativeHeight > 0
      ? nativeHeight
      : null;

  const requiredTopScaleDownBy =
    safeNativeHeight !== null && safeNativeHeight > targetPreset.height
      ? Math.max(1, Number((safeNativeHeight / targetPreset.height).toFixed(3)))
      : 1;

  return {
    targetPreset,
    effectiveWidth: boundedWidth,
    effectiveHeight: boundedHeight,
    maxBitrate,
    simulcastLayers: boundedSimulcastLayers,
    requiredTopScaleDownBy,
  };
}

export interface EnforceSenderPresetResult {
  ok: boolean;
  error?: string;
  appliedEncodings: number;
  scalabilityModeRejected?: boolean;
  scalabilityModeError?: string;
}

const senderUpdateChains = new WeakMap<RTCRtpSender, Promise<unknown>>();

function isRetryableSenderParamError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = `${err.name} ${err.message}`.toLowerCase();
  return (
    err.name === 'InvalidModificationError' ||
    msg.includes('transaction') ||
    msg.includes('invalidmodification')
  );
}

/**
 * Serializes RTCRtpSender.getParameters/setParameters updates across both app callers
 * and LiveKit LocalVideoTrack.senderLock to prevent transactionId race errors.
 */
export async function runSerializedSenderUpdate<T>(
  localTrack: LocalVideoTrack | null,
  action: (sender: RTCRtpSender) => Promise<T>,
  options?: { retries?: number },
): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  const sender = localTrack?.sender;
  if (
    !sender ||
    typeof sender.getParameters !== 'function' ||
    typeof sender.setParameters !== 'function'
  ) {
    return {
      ok: false,
      error: 'RTCRtpSender indisponível para atualização de parâmetros.',
    };
  }

  const maxRetries = options?.retries ?? 3;
  const prevChain = senderUpdateChains.get(sender) ?? Promise.resolve();

  const task = prevChain
    .catch(() => undefined)
    .then(async (): Promise<{ ok: true; value: T } | { ok: false; error: string }> => {
      const trackWithLock = localTrack as unknown as {
        senderLock?: { lock?: () => Promise<() => void> };
      } | null;

      let unlock: (() => void) | undefined;
      if (typeof trackWithLock?.senderLock?.lock === 'function') {
        unlock = await trackWithLock.senderLock.lock();
      }

      try {
        let lastErr: unknown;
        for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
          try {
            const value = await action(sender);
            return { ok: true, value };
          } catch (err) {
            lastErr = err;
            if (!isRetryableSenderParamError(err) || attempt === maxRetries) {
              break;
            }
            await new Promise((resolve) =>
              setTimeout(resolve, 35 * (attempt + 1)),
            );
          }
        }
        const message =
          lastErr instanceof Error
            ? `${lastErr.name}: ${lastErr.message}`
            : 'Falha desconhecida ao aplicar setParameters no sender.';
        return { ok: false, error: message };
      } finally {
        if (unlock) {
          unlock();
        }
      }
    });

  senderUpdateChains.set(sender, task);
  return task;
}

export function resolveLayerQualityForEncoding(params: {
  rid?: string;
  index: number;
  total: number;
  topQuality: StreamQuality;
}): StreamQuality {
  const { rid, index, total, topQuality } = params;
  if (total <= 1) {
    return topQuality;
  }
  const midTier: StreamQuality =
    topQuality === '1440p' || topQuality === '2160p' ? '1080p' : '720p';
  if (rid === 'q') {
    return '480p';
  }
  if (rid === 'h') {
    return total === 2 ? topQuality : topQuality === '480p' ? '480p' : midTier;
  }
  if (rid === 'f') {
    return topQuality;
  }

  if (total >= 3) {
    return index === 0 ? '480p' : index === 1 ? midTier : topQuality;
  }
  return index === 0 ? '480p' : topQuality;
}

export function resolveLayerFpsForEncoding(
  layerQuality: StreamQuality,
  topQuality: StreamQuality,
  requestedFps: StreamFps,
): StreamFps {
  if (layerQuality === topQuality) {
    return requestedFps;
  }
  // Keep 1080p mid-tier layer inside 2K (1440p) or 4K (2160p) streams smooth up to 60 FPS
  if ((topQuality === '1440p' || topQuality === '2160p') && layerQuality === '1080p') {
    return Math.min(requestedFps, 60) as StreamFps;
  }
  // Extra simulcast layers (720p inside 1080p, 480p inside 1080p/720p) are capped at 30 FPS
  return Math.min(requestedFps, 30) as StreamFps;
}

export function resolveBroadcastDegradationPreference(
  _quality: StreamQuality,
  fps: StreamFps,
  options?: {
    preserveResolutionAt60Fps?: boolean;
    /** True when Desktop user explicitly locked quality in Manual mode */
    manualResolutionLock?: boolean;
    /** True when real network telemetry confirms severe bandwidth starvation */
    networkConstrained?: boolean;
    /** True when confirmed single-layer HW NVENC/AMF/QSV has headroom to lock 60 FPS gaming */
    singleLayerConfirmedHardware?: boolean;
  },
): RTCDegradationPreference {
  // For 30 FPS desktop/content sharing, prioritize sharp resolution.
  if (fps < 60) {
    return 'maintain-resolution';
  }
  // When Desktop user explicitly chose Manual quality mode and network is not severely
  // starved, prevent Chromium WebRTC from silently downscaling below selected resolution.
  if (options?.manualResolutionLock && !options?.networkConstrained) {
    return 'maintain-resolution';
  }
  // When severe network bandwidth congestion is measured, avoid collapsing resolution to
  // unreadable levels at 60/90/120 FPS — balance framerate and resolution instead.
  if (options?.networkConstrained) {
    return 'balanced';
  }
  // On constrained 6 GB NVENC targets (e.g., RTX 3050 6 GB) running multi-layer simulcast
  // or unverified hardware at 60 FPS, use 'balanced' to prevent sudden 1080p -> 540p spikes.
  // Once single-layer confirmed NVENC is active with healthy network, unlock 'maintain-framerate'.
  if (
    fps === 60 &&
    options?.preserveResolutionAt60Fps &&
    !options?.singleLayerConfirmedHardware
  ) {
    return 'balanced';
  }
  // Prioritize framerate fluidity for gaming broadcasts at 60, 90, and 120 FPS.
  return 'maintain-framerate';
}

export interface ResolutionPreservationStatus {
  mode: 'manual-locked' | 'adaptive';
  requestedWidth: number;
  requestedHeight: number;
  deliveredWidth: number | null;
  deliveredHeight: number | null;
  isReducedBelowRequested: boolean;
  reason: string | null;
  notice: string | null;
}

/**
 * Evaluates whether the delivered encoded resolution matches the requested quality
 * preset, distinguishing Manual Resolution Lock from Adaptive mode and surfacing an
 * honest notice if the browser/encoder/hardware still reduced resolution despite
 * `degradationPreference: 'maintain-resolution'`.
 */
export function evaluateResolutionPreservationStatus(input: {
  quality: StreamQuality;
  manualResolutionLock: boolean;
  deliveredWidth: number | null;
  deliveredHeight: number | null;
  qualityLimitationReason?: string | null;
}): ResolutionPreservationStatus {
  const preset = QUALITY_PRESETS[input.quality];
  const requestedWidth = preset.width;
  const requestedHeight = preset.height;
  const deliveredWidth =
    typeof input.deliveredWidth === 'number' && input.deliveredWidth > 0
      ? Math.round(input.deliveredWidth)
      : null;
  const deliveredHeight =
    typeof input.deliveredHeight === 'number' && input.deliveredHeight > 0
      ? Math.round(input.deliveredHeight)
      : null;

  const isReducedBelowRequested =
    deliveredHeight !== null && deliveredHeight < requestedHeight - 16;

  const rawReason = input.qualityLimitationReason ?? null;
  const reasonLabel =
    rawReason === 'cpu'
      ? 'sobrecarga de CPU/codificador'
      : rawReason === 'bandwidth'
        ? 'limitação de banda de rede'
        : rawReason && rawReason !== 'none'
          ? `restrição do navegador/encoder (${rawReason})`
          : 'restrição interna do encoder/hardware';

  let notice: string | null = null;
  if (isReducedBelowRequested && deliveredWidth !== null && deliveredHeight !== null) {
    if (input.manualResolutionLock) {
      notice = `Resolução manual solicitada (${requestedWidth}×${requestedHeight}), porém o navegador/encoder entregou ${deliveredWidth}×${deliveredHeight} por ${reasonLabel}.`;
    } else {
      notice = `Modo adaptativo ajustou a resolução de ${requestedWidth}×${requestedHeight} para ${deliveredWidth}×${deliveredHeight} (${reasonLabel}).`;
    }
  }

  return {
    mode: input.manualResolutionLock ? 'manual-locked' : 'adaptive',
    requestedWidth,
    requestedHeight,
    deliveredWidth,
    deliveredHeight,
    isReducedBelowRequested,
    reason: isReducedBelowRequested ? rawReason ?? 'encoder-constraint' : null,
    notice,
  };
}

/**
 * Directly updates the active RTCRtpSender encoding parameters in a serialized lock
 * so quality caps (scaleResolutionDownBy by RID), target FPS (maxFramerate), bitrate,
 * and degradation preference are genuinely enforced without race conditions.
 */
export type PerformanceProtectionStep = 1 | 1.5 | 2;

export async function enforceSenderEncodingPreset(
  localTrack: LocalVideoTrack | null,
  params: {
    quality: StreamQuality;
    fps: StreamFps;
    nativeWidth: number | null;
    nativeHeight: number | null;
    bitrateScale?: number;
    manualBitrateMbps?: number | null;
    maxManualBitrateMbps?: number;
    scalabilityMode?: ScalabilityMode;
    performanceScaleStep?: PerformanceProtectionStep;
    disableExtraSimulcastLayers?: boolean;
    restoreExtraSimulcastLayers?: boolean;
    preserveResolutionAt60Fps?: boolean;
    manualResolutionLock?: boolean;
    networkConstrained?: boolean;
    singleLayerConfirmedHardware?: boolean;
  },
): Promise<EnforceSenderPresetResult> {
  const {
    quality,
    fps,
    nativeWidth,
    nativeHeight,
    bitrateScale = 1,
    manualBitrateMbps = null,
    maxManualBitrateMbps = MAX_MANUAL_BITRATE_MBPS,
    scalabilityMode,
    performanceScaleStep = 1,
    disableExtraSimulcastLayers = false,
    restoreExtraSimulcastLayers = false,
    preserveResolutionAt60Fps = false,
    manualResolutionLock = false,
    networkConstrained = false,
    singleLayerConfirmedHardware = false,
  } = params;

  let liveSettingsWidth: number | null = null;
  let liveSettingsHeight: number | null = null;
  try {
    const rawSettings = localTrack?.mediaStreamTrack?.getSettings?.();
    if (
      rawSettings &&
      typeof rawSettings.width === 'number' &&
      Number.isFinite(rawSettings.width) &&
      rawSettings.width > 0
    ) {
      liveSettingsWidth = Math.round(rawSettings.width);
    }
    if (
      rawSettings &&
      typeof rawSettings.height === 'number' &&
      Number.isFinite(rawSettings.height) &&
      rawSettings.height > 0
    ) {
      liveSettingsHeight = Math.round(rawSettings.height);
    }
  } catch {
    // Ignore unsupported getSettings
  }

  const resolvedNativeWidth =
    liveSettingsWidth ??
    (typeof nativeWidth === 'number' &&
    Number.isFinite(nativeWidth) &&
    nativeWidth > 0
      ? Math.round(nativeWidth)
      : null);
  const resolvedNativeHeight =
    liveSettingsHeight ??
    (typeof nativeHeight === 'number' &&
    Number.isFinite(nativeHeight) &&
    nativeHeight > 0
      ? Math.round(nativeHeight)
      : null);

  const plan = buildScreenShareLayerPlan({
    quality,
    fps,
    nativeWidth: resolvedNativeWidth,
    nativeHeight: resolvedNativeHeight,
    manualBitrateMbps,
    maxManualBitrateMbps,
  });
  const baseHeight = resolvedNativeHeight ?? plan.targetPreset.height;
  const targetDegradation = resolveBroadcastDegradationPreference(quality, fps, {
    preserveResolutionAt60Fps,
    manualResolutionLock,
    networkConstrained,
    singleLayerConfirmedHardware,
  });
  const safePerfStep =
    !manualResolutionLock &&
    (performanceScaleStep === 1.5 || performanceScaleStep === 2)
      ? performanceScaleStep
      : 1;

  const outcome = await runSerializedSenderUpdate(localTrack, async (sender) => {
    const applyParams = async (withScalabilityMode: boolean) => {
      const senderParams = sender.getParameters();
      if (!senderParams.encodings || senderParams.encodings.length === 0) {
        throw new Error('Sender sem encodings configurados.');
      }

      const total = senderParams.encodings.length;
      let anyParamChanged = senderParams.degradationPreference !== targetDegradation;

      senderParams.encodings.forEach((enc, idx) => {
        const layerQuality = resolveLayerQualityForEncoding({
          rid: enc.rid,
          index: idx,
          total,
          topQuality: quality,
        });

        const layerFps = resolveLayerFpsForEncoding(layerQuality, quality, fps);
        if (enc.maxFramerate !== layerFps) {
          anyParamChanged = true;
        }
        enc.maxFramerate = layerFps;

        const tierHeight = QUALITY_PRESETS[layerQuality].height;
        const desiredScale =
          baseHeight > tierHeight
            ? Math.max(1, Number((baseHeight / tierHeight).toFixed(3)))
            : 1;

        const isTopLayer = layerQuality === quality;
        const baseTopScale = Math.max(1, plan.requiredTopScaleDownBy);
        const nextScaleDown = isTopLayer
          ? Number((baseTopScale * safePerfStep).toFixed(3))
          : desiredScale;
        if (
          typeof enc.scaleResolutionDownBy !== 'number' ||
          Math.abs(enc.scaleResolutionDownBy - nextScaleDown) > 0.005
        ) {
          anyParamChanged = true;
        }
        enc.scaleResolutionDownBy = nextScaleDown;

        if (!isTopLayer) {
          if (disableExtraSimulcastLayers) {
            if (enc.active !== false) anyParamChanged = true;
            enc.active = false;
          } else if (restoreExtraSimulcastLayers) {
            if (enc.active !== true) anyParamChanged = true;
            enc.active = true;
          }
        } else if (disableExtraSimulcastLayers || restoreExtraSimulcastLayers) {
          if (enc.active !== true) anyParamChanged = true;
          enc.active = true;
        }

        const tierBitrate = isTopLayer
          ? plan.maxBitrate
          : getSimulcastExtraLayerBitrate(layerQuality, plan.maxBitrate);

        const safeBitrateScale =
          typeof manualBitrateMbps === 'number' && Number.isFinite(manualBitrateMbps)
            ? 1
            : Math.max(0.75, Math.min(2.6, bitrateScale));

        const nextBitrate = Math.max(
          180_000,
          Math.round(tierBitrate * safeBitrateScale),
        );
        if (
          typeof enc.maxBitrate !== 'number' ||
          Math.abs(enc.maxBitrate - nextBitrate) > Math.max(10_000, nextBitrate * 0.01)
        ) {
          anyParamChanged = true;
        }
        enc.maxBitrate = nextBitrate;

        if (withScalabilityMode && scalabilityMode) {
          const encWithSvc = enc as RTCRtpEncodingParameters & {
            scalabilityMode?: string;
          };
          if (encWithSvc.scalabilityMode !== scalabilityMode) {
            anyParamChanged = true;
          }
          encWithSvc.scalabilityMode = scalabilityMode;
        }
      });

      senderParams.degradationPreference = targetDegradation;
      if (anyParamChanged) {
        await sender.setParameters(senderParams);
      }
      return total;
    };

    let total = 0;
    let scalabilityModeRejected = false;
    let scalabilityModeError: string | undefined;
    try {
      total = await applyParams(Boolean(scalabilityMode));
    } catch (err) {
      if (scalabilityMode) {
        scalabilityModeRejected = true;
        scalabilityModeError =
          err instanceof Error ? err.message : 'scalabilityMode rejected';
        // Retry without scalabilityMode if browser refuses changing SVC mode dynamically
        total = await applyParams(false);
      } else {
        throw err;
      }
    }

    const verified = sender.getParameters();
    const trackInternal = localTrack as unknown as {
      degradationPreference?: RTCDegradationPreference;
      encodings?: RTCRtpEncodingParameters[];
    } | null;
    if (trackInternal) {
      trackInternal.degradationPreference = targetDegradation;
      if (verified.encodings && verified.encodings.length > 0) {
        trackInternal.encodings = verified.encodings;
      }
    }
    return {
      appliedEncodings: verified.encodings?.length ?? total,
      scalabilityModeRejected,
      scalabilityModeError,
    };
  });

  if (!outcome.ok) {
    return {
      ok: false,
      error: outcome.error,
      appliedEncodings: 0,
    };
  }

  return {
    ok: true,
    appliedEncodings: outcome.value.appliedEncodings,
    scalabilityModeRejected: outcome.value.scalabilityModeRejected,
    scalabilityModeError: outcome.value.scalabilityModeError,
  };
}

export interface AdaptiveCodecCandidate {
  codec: VideoCodec;
  scalabilityMode?: ScalabilityMode;
  expectedHardware: boolean;
  reason: 'confirmed-hw' | 'probe-hw' | 'software-safe';
}

export interface PublisherRtpCodecLike {
  mimeType: string;
  clockRate: number;
  channels?: number;
  sdpFmtpLine?: string;
}

export function getPreferredSvcScalabilityMode(
  codec: VideoCodec,
  caps: HardwareCapabilitiesReport | null,
): ScalabilityMode | undefined {
  if (codec !== 'vp9' && codec !== 'av1') return undefined;
  const detail = caps?.codecs.find((c) => c.codec === codec);
  // Use L1T3 ONLY when MediaCapabilities confirms L1T3 itself is supported, powerEfficient, and smooth;
  // otherwise use universal single-layer L1T1 so HW/SW encoders never get forced into unsupported L1T3.
  if (
    detail &&
    detail.encodeL1T3Supported === true &&
    detail.encodeL1T3PowerEfficient === true &&
    detail.encodeL1T3Smooth !== false
  ) {
    return 'L1T3';
  }
  return 'L1T1';
}

function normalizeFmtpForCompare(fmtp?: string): string {
  return (fmtp ?? '').trim().toLowerCase().replace(/\s+/g, '');
}

/**
 * Reorders full RTCRtpSender video codec capabilities so the target codec (and its
 * best compatible sdpFmtpLine profiles) sit first, while preserving ALL fallback
 * codecs and ancillary recovery codecs (RTX/RED/ULPFEC/FlexFEC) intact.
 */
export function buildPreferredPublisherCodecCapabilities<
  T extends PublisherRtpCodecLike,
>(
  allCodecs: readonly T[],
  targetCodec: VideoCodec,
  caps: HardwareCapabilitiesReport | null,
  fallbackOrder: readonly VideoCodec[] = ['h264', 'vp9', 'av1', 'vp8'],
  options?: { preferBaselineH264ForNvenc?: boolean },
): {
  codecs: T[];
  preferredFmtpLinesByCodec: Record<string, string[]>;
} {
  if (allCodecs.length === 0) {
    return { codecs: [], preferredFmtpLinesByCodec: {} };
  }

  const orderedCodecs: VideoCodec[] = [targetCodec];
  for (const c of fallbackOrder) {
    if (!orderedCodecs.includes(c)) orderedCodecs.push(c);
  }
  const orderRank = new Map<VideoCodec, number>();
  orderedCodecs.forEach((c, idx) => orderRank.set(c, idx));

  const preferredFmtpByCodec = new Map<VideoCodec, string[]>();
  const preferredFmtpLinesByCodec: Record<string, string[]> = {};
  if (caps) {
    for (const detail of caps.codecs) {
      if (
        detail.preferredSenderFmtpLines &&
        detail.preferredSenderFmtpLines.length > 0
      ) {
        preferredFmtpByCodec.set(detail.codec, detail.preferredSenderFmtpLines);
        preferredFmtpLinesByCodec[detail.codec] = [
          ...detail.preferredSenderFmtpLines,
        ];
      }
    }
  }

  const buckets = new Map<number, Array<{ codecObj: T; originalIdx: number; mapped: VideoCodec | null }>>();
  const ancillary: T[] = [];

  allCodecs.forEach((codecObj, idx) => {
    const mimeLower = codecObj.mimeType.toLowerCase();
    if (
      mimeLower === 'video/rtx' ||
      mimeLower === 'video/red' ||
      mimeLower === 'video/ulpfec' ||
      mimeLower === 'video/flexfec-03'
    ) {
      ancillary.push(codecObj);
      return;
    }

    const mapped = normalizeServerMimeToVideoCodec(codecObj.mimeType);
    const rank = mapped && orderRank.has(mapped) ? orderRank.get(mapped)! : 999;
    const list = buckets.get(rank) ?? [];
    list.push({ codecObj, originalIdx: idx, mapped });
    buckets.set(rank, list);
  });

  const result: T[] = [];
  const sortedRanks = Array.from(buckets.keys()).sort((a, b) => a - b);

  const scoreNvencStableH264Fmtp = (fmtp?: string): number => {
    const lower = (fmtp ?? '').toLowerCase();
    let score = lower.includes('packetization-mode=1') ? 10 : 0;
    const match = lower.match(/profile-level-id=([0-9a-f]{6})/);
    if (!match) return score;
    const hex = match[1];
    const profileIdc = hex.slice(0, 2);
    const constraintFlags = parseInt(hex.slice(2, 4), 16);
    const levelIdc = parseInt(hex.slice(4, 6), 16);
    // Prefer Constrained Baseline (42e0xx) then Main (4d00xx) over High (6400xx) on RTX 3050
    // Windows MediaFoundation MFT to avoid High-Profile simulcast fallback to OpenH264.
    if (profileIdc === '42' && (constraintFlags & 0x40) !== 0) {
      score += 40;
    } else if (profileIdc === '4d') {
      score += 32;
    } else if (profileIdc === '42') {
      score += 24;
    } else if (profileIdc === '64') {
      score += 18;
    }
    if (Number.isFinite(levelIdc) && levelIdc >= 0x2a) {
      score += 6;
    }
    return score;
  };

  for (const rank of sortedRanks) {
    const entries = buckets.get(rank) ?? [];
    const bucketCodec = entries[0]?.mapped ?? null;
    const fmtpOrder = bucketCodec ? preferredFmtpByCodec.get(bucketCodec) : undefined;

    if (
      options?.preferBaselineH264ForNvenc &&
      bucketCodec === 'h264' &&
      entries.length > 1
    ) {
      entries.sort((a, b) => {
        const diff =
          scoreNvencStableH264Fmtp(b.codecObj.sdpFmtpLine) -
          scoreNvencStableH264Fmtp(a.codecObj.sdpFmtpLine);
        if (diff !== 0) return diff;
        return a.originalIdx - b.originalIdx;
      });
      preferredFmtpLinesByCodec.h264 = entries
        .map((e) => e.codecObj.sdpFmtpLine)
        .filter((line): line is string => Boolean(line));
    } else if (fmtpOrder && fmtpOrder.length > 0 && entries.length > 1) {
      const normalizedOrder = fmtpOrder.map(normalizeFmtpForCompare);
      entries.sort((a, b) => {
        const aNorm = normalizeFmtpForCompare(a.codecObj.sdpFmtpLine);
        const bNorm = normalizeFmtpForCompare(b.codecObj.sdpFmtpLine);
        const aRank = normalizedOrder.indexOf(aNorm);
        const bRank = normalizedOrder.indexOf(bNorm);
        const aEffective = aRank >= 0 ? aRank : 999;
        const bEffective = bRank >= 0 ? bRank : 999;
        if (aEffective !== bEffective) return aEffective - bEffective;
        return a.originalIdx - b.originalIdx;
      });
    }

    for (const item of entries) {
      result.push(item.codecObj);
    }
  }

  result.push(...ancillary);
  return { codecs: result, preferredFmtpLinesByCodec };
}

export interface ApplyPublisherCodecPreferencesResult {
  ok: boolean;
  applied: boolean;
  preferredFmtpLinesByCodec: Record<string, string[]>;
  error?: string;
}

/**
 * Safely applies RTCRtpTransceiver.setCodecPreferences on the active publisher
 * video transceiver inside LiveKit's LocalSenderCreated hook before SDP offer creation.
 * Preserves all fallback codecs and RTX/RED/ULPFEC/FlexFEC; never throws on failure.
 */
export function applyPublisherCodecPreferences(params: {
  room: Room;
  sender: RTCRtpSender;
  targetCodec: VideoCodec;
  caps: HardwareCapabilitiesReport | null;
  fallbackOrder?: readonly VideoCodec[];
  preferBaselineH264ForNvenc?: boolean;
}): ApplyPublisherCodecPreferencesResult {
  const {
    room,
    sender,
    targetCodec,
    caps,
    fallbackOrder,
    preferBaselineH264ForNvenc = false,
  } = params;

  let rawCodecs: RTCRtpCodec[] | undefined;
  try {
    rawCodecs = RTCRtpSender.getCapabilities?.('video')?.codecs;
  } catch (err) {
    return {
      ok: false,
      applied: false,
      preferredFmtpLinesByCodec: {},
      error:
        err instanceof Error
          ? err.message
          : 'RTCRtpSender.getCapabilities indisponível',
    };
  }

  if (!rawCodecs || rawCodecs.length === 0) {
    return {
      ok: true,
      applied: false,
      preferredFmtpLinesByCodec: {},
      error: 'Nenhum codec de vídeo retornado por RTCRtpSender.getCapabilities',
    };
  }

  const { codecs: ordered, preferredFmtpLinesByCodec } =
    buildPreferredPublisherCodecCapabilities(
      rawCodecs,
      targetCodec,
      caps,
      fallbackOrder,
      { preferBaselineH264ForNvenc },
    );

  const pc = (
    room as unknown as {
      engine?: {
        pcManager?: {
          publisher?: {
            pc?: RTCPeerConnection;
          };
        };
      };
    }
  )?.engine?.pcManager?.publisher?.pc;

  if (!pc || typeof pc.getTransceivers !== 'function') {
    return {
      ok: false,
      applied: false,
      preferredFmtpLinesByCodec,
      error: 'PeerConnection publisher indisponível para localizar transceiver',
    };
  }

  const transceiver = pc
    .getTransceivers()
    .find(
      (t) =>
        t.sender === sender &&
        t.direction !== 'stopped' &&
        t.currentDirection !== 'stopped',
    );

  if (!transceiver || typeof transceiver.setCodecPreferences !== 'function') {
    return {
      ok: false,
      applied: false,
      preferredFmtpLinesByCodec,
      error: 'Transceiver de vídeo ou setCodecPreferences indisponível',
    };
  }

  try {
    transceiver.setCodecPreferences(ordered);
    return {
      ok: true,
      applied: true,
      preferredFmtpLinesByCodec,
    };
  } catch (err) {
    return {
      ok: false,
      applied: false,
      preferredFmtpLinesByCodec,
      error:
        err instanceof Error
          ? `${err.name}: ${err.message}`
          : 'setCodecPreferences recusado pelo navegador',
    };
  }
}

/**
 * Builds a strictly vendor-agnostic ordered queue of eligible video codecs
 * by intersecting browser WebRTC sender capabilities with codecs allowed by the LiveKit room.
 */
export function buildAdaptiveCodecQueue(params: {
  hwMode: HardwareAccelerationMode;
  caps: HardwareCapabilitiesReport | null;
  roomEnabledCodecs?: Array<{ mime?: string }>;
  avoidCodecs?: ReadonlySet<VideoCodec>;
  localSupportOverride?: (codec: VideoCodec) => boolean;
  preferredCodec?: DesktopCodecPreference;
}): AdaptiveCodecCandidate[] {
  const {
    hwMode,
    caps,
    roomEnabledCodecs,
    avoidCodecs,
    localSupportOverride,
    preferredCodec = 'auto',
  } = params;

  const roomAllowed = new Set<VideoCodec>();
  if (roomEnabledCodecs && roomEnabledCodecs.length > 0) {
    for (const c of roomEnabledCodecs) {
      const normalized = normalizeServerMimeToVideoCodec(c.mime);
      if (normalized) roomAllowed.add(normalized);
    }
  }

  const isRoomAllowed = (codec: VideoCodec): boolean =>
    roomAllowed.size === 0 || roomAllowed.has(codec);

  const isAvoided = (codec: VideoCodec): boolean =>
    Boolean(avoidCodecs?.has(codec));

  const isLocallySupported = (codec: VideoCodec): boolean => {
    if (localSupportOverride) return localSupportOverride(codec);
    if (codec === 'vp9' && !supportsVP9()) return false;
    if (codec === 'av1' && !supportsAV1()) return false;
    if (!caps) return codec === 'vp8' || codec === 'h264';
    const detail = caps.codecs.find((c) => c.codec === codec);
    return detail ? detail.senderSupported : codec === 'vp8';
  };

  const getDetail = (codec: VideoCodec) =>
    caps?.codecs.find((c) => c.codec === codec);

  const isEligible = (codec: VideoCodec): boolean =>
    !isAvoided(codec) && isRoomAllowed(codec) && isLocallySupported(codec);

  const queue: AdaptiveCodecCandidate[] = [];
  const added = new Set<VideoCodec>();
  const pushCandidate = (candidate: AdaptiveCodecCandidate) => {
    if (added.has(candidate.codec) || !isEligible(candidate.codec)) return;
    added.add(candidate.codec);
    queue.push(candidate);
  };

  const isSoftwareGpu = caps?.gpu.isSoftwareRenderer ?? false;

  // If the Desktop user explicitly selected a supported codec (and it is eligible),
  // place it at the front of the queue while preserving automatic fallbacks behind it.
  if (preferredCodec && preferredCodec !== 'auto' && isEligible(preferredCodec)) {
    const prefDetail = getDetail(preferredCodec);
    const prefConfirmedHw = Boolean(
      hwMode !== 'disabled' &&
        !isSoftwareGpu &&
        prefDetail &&
        prefDetail.senderSupported &&
        prefDetail.encodeSupported === true &&
        prefDetail.encodePowerEfficient === true,
    );
    pushCandidate({
      codec: preferredCodec,
      scalabilityMode: getPreferredSvcScalabilityMode(preferredCodec, caps),
      expectedHardware: prefConfirmedHw,
      reason:
        hwMode === 'disabled' || isSoftwareGpu
          ? 'software-safe'
          : prefConfirmedHw
            ? 'confirmed-hw'
            : 'probe-hw',
    });
  }

  if (hwMode === 'disabled' || isSoftwareGpu) {
    pushCandidate({
      codec: 'vp8',
      expectedHardware: false,
      reason: 'software-safe',
    });
    for (const c of ['vp9', 'av1', 'h264'] as VideoCodec[]) {
      pushCandidate({
        codec: c,
        scalabilityMode: getPreferredSvcScalabilityMode(c, caps),
        expectedHardware: false,
        reason: 'software-safe',
      });
    }
    return queue;
  }

  // 1. Confirmed power-efficient HW codecs (smooth first, then non-smooth)
  const hwPool: VideoCodec[] = ['h264', 'vp9', 'av1', 'h265', 'vp8'];
  const confirmedHw = hwPool.filter((codec) => {
    const d = getDetail(codec);
    return (
      isEligible(codec) &&
      Boolean(
        d &&
          d.senderSupported &&
          d.encodeSupported === true &&
          d.encodePowerEfficient === true,
      )
    );
  });

  for (const codec of confirmedHw) {
    if (getDetail(codec)?.encodeSmooth !== false) {
      pushCandidate({
        codec,
        scalabilityMode: getPreferredSvcScalabilityMode(codec, caps),
        expectedHardware: true,
        reason: 'confirmed-hw',
      });
    }
  }
  for (const codec of confirmedHw) {
    pushCandidate({
      codec,
      scalabilityMode: getPreferredSvcScalabilityMode(codec, caps),
      expectedHardware: true,
      reason: 'confirmed-hw',
    });
  }

  // 2. Probe remaining compatible HW-capable codecs cleanly via real WebRTC getStats()
  // WITHOUT discarding them merely because MediaCapabilities returned powerEfficient: false.
  // Codecs reporting BOTH powerEfficient: false AND smooth: false (e.g. heavy CPU libaom)
  // defer to Step 4 behind multi-threaded VP8 software-safe.
  const preferH264ProbeFirst =
    isNvidiaH264PrimaryGpu(caps?.gpu) ||
    (isAmdAmfGpu(caps?.gpu) && !isAmdRdna3Av1Gpu(caps?.gpu));
  const baseProbeOrder: VideoCodec[] = isAmdRdna3Av1Gpu(caps?.gpu)
    ? ['h264', 'av1', 'vp9']
    : ['h264', 'vp9', 'av1'];
  const rankedProbe = [...baseProbeOrder]
    .filter((codec) => {
      const detail = getDetail(codec);
      if (detail?.encodeSupported === false) return false;
      if (
        detail?.encodePowerEfficient === false &&
        detail?.encodeSmooth === false
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      // On NVIDIA GPUs whose NVENC accelerates H.264 (not VP9/AV1), or AMD pre-RDNA3,
      // probe H.264 first via real WebRTC getStats() without forcing it —
      // AdaptiveEncoderSessionManager still demotes to VP8 software-safe if slow OpenH264 runs.
      if (preferH264ProbeFirst && (a === 'h264' || b === 'h264')) {
        return a === 'h264' ? -1 : 1;
      }
      const da = getDetail(a);
      const db = getDetail(b);
      const scoreDetail = (d?: ReturnType<typeof getDetail>) => {
        if (!d) return 1;
        if (d.encodeSupported === true && d.encodeSmooth === true) return 3;
        if (d.encodeSupported === true) return 2;
        return 1;
      };
      const diff = scoreDetail(db) - scoreDetail(da);
      if (diff !== 0) return diff;
      return baseProbeOrder.indexOf(a) - baseProbeOrder.indexOf(b);
    });

  for (const codec of rankedProbe) {
    pushCandidate({
      codec,
      scalabilityMode: getPreferredSvcScalabilityMode(codec, caps),
      expectedHardware: false,
      reason: 'probe-hw',
    });
  }

  // 3. Universal multi-threaded software baseline (VP8)
  pushCandidate({
    codec: 'vp8',
    expectedHardware: false,
    reason: 'software-safe',
  });

  // 4. Remaining eligible codecs if queue still has room-allowed alternatives (last-resort fallback)
  for (const codec of ['h264', 'vp9', 'av1', 'h265'] as VideoCodec[]) {
    pushCandidate({
      codec,
      scalabilityMode: getPreferredSvcScalabilityMode(codec, caps),
      expectedHardware: false,
      reason: 'probe-hw',
    });
  }

  if (queue.length === 0) {
    const anyRoomCodec =
      Array.from(roomAllowed).find((c) => !isAvoided(c)) ??
      Array.from(roomAllowed)[0] ??
      'vp8';
    queue.push({
      codec: anyRoomCodec,
      scalabilityMode: getPreferredSvcScalabilityMode(anyRoomCodec, caps),
      expectedHardware: false,
      reason: 'software-safe',
    });
  }

  return queue;
}

/**
 * Selects the optimal initial video codec given hardware preference, local WebRTC/MediaCapabilities,
 * measured session exclusions (avoidCodecs), and codecs advertised by the LiveKit room.
 * Never forces H.264 blindly when there is no evidence of power-efficient hardware acceleration.
 */
export function optimizePublishCodecPlan(params: {
  hwMode: HardwareAccelerationMode;
  caps: HardwareCapabilitiesReport | null;
  roomEnabledCodecs?: Array<{ mime?: string }>;
  usingSimulcast: boolean;
  quality: StreamQuality;
  fps: StreamFps;
  serverVersion?: string;
  avoidCodecs?: ReadonlySet<VideoCodec>;
  localSupportOverride?: (codec: VideoCodec) => boolean;
  preferredCodec?: DesktopCodecPreference;
  enableViewerBackupCodec?: boolean;
}): PublishCodecPlan {
  const {
    hwMode,
    caps,
    preferredCodec = 'auto',
    enableViewerBackupCodec = false,
  } = params;
  const queue = buildAdaptiveCodecQueue(params);
  const chosen = queue[0] ?? {
    codec: 'vp8' as VideoCodec,
    expectedHardware: false,
    reason: 'software-safe' as const,
  };

  // When Desktop publishes AV1, H.265/HEVC, or VP9 and backup codec is enabled,
  // provide H.264/VP8 fallback via LiveKit backupCodec so Web/legacy viewers always decode cleanly.
  const backupCodec: false | { codec: BackupVideoCodec } =
    enableViewerBackupCodec &&
    (chosen.codec === 'av1' || chosen.codec === 'h265' || chosen.codec === 'vp9')
      ? { codec: 'h264' }
      : false;

  const preferredMissedNotice =
    preferredCodec !== 'auto' && chosen.codec !== preferredCodec
      ? `Codec ${preferredCodec.toUpperCase()} não está disponível neste ambiente/sala; usando ${chosen.codec.toUpperCase()}.`
      : null;

  if (hwMode === 'disabled') {
    return {
      primaryCodec: chosen.codec,
      backupCodec,
      scalabilityMode: chosen.scalabilityMode,
      expectedHardware: false,
      fallbackToSoftware: false,
      notice:
        preferredMissedNotice ??
        'Aceleração de hardware desativada nas configurações — usando codificação por software (VP8).',
    };
  }

  if (chosen.reason === 'confirmed-hw') {
    return {
      primaryCodec: chosen.codec,
      backupCodec,
      scalabilityMode: chosen.scalabilityMode,
      expectedHardware: true,
      fallbackToSoftware: false,
      notice: preferredMissedNotice,
    };
  }

  if (chosen.reason === 'probe-hw') {
    return {
      primaryCodec: chosen.codec,
      backupCodec,
      scalabilityMode: chosen.scalabilityMode,
      expectedHardware: false,
      fallbackToSoftware: false,
      notice:
        preferredMissedNotice ??
        'Aceleração de hardware sem pré-confirmação definitiva; testando codificador real via WebRTC.',
    };
  }

  const reason = caps?.gpu.isSoftwareRenderer
    ? 'Renderizador gráfico por software detectado — usando VP8 em software.'
    : caps?.encodeHardwareSupported === false
      ? 'Nenhuma aceleração de hardware eficiente confirmada — iniciando em VP8 para evitar sobrecarga de CPU.'
      : 'Aceleração por hardware não confirmada pelo navegador — iniciando em VP8 e monitorando desempenho real.';

  return {
    primaryCodec: chosen.codec,
    backupCodec,
    scalabilityMode: chosen.scalabilityMode,
    expectedHardware: false,
    fallbackToSoftware: true,
    notice: preferredMissedNotice ?? reason,
  };
}

export interface MeasuredEncoderInefficiencyCheck {
  inefficient: boolean;
  reason: 'stall' | 'slow-software' | 'encoder-bottleneck' | null;
}

/**
 * Evaluates whether live WebRTC stats provide clear, non-idle evidence that
 * the active encoder is stalled or bottlenecked on CPU/GPU encode, while ignoring
 * static screens, capture bottlenecks, and pure network congestion.
 */
export function evaluateMeasuredEncoderInefficiency(params: {
  activeViewers: number;
  captureFps: number | null;
  targetFps: StreamFps;
  framesEncoded: number | null;
  encodeFps: number | null;
  encodeTimeMs: number | null;
  encoderMode: EncoderExecutionMode;
  encoderImplementation?: string | null;
  qualityLimitationReason: string | null;
  bottleneck?: OriginBottleneck;
  expectedHardware?: boolean;
  /** When true and mixed simulcast is active, allow extra-layer shedding to restore pure HW before demoting to CPU */
  hasActiveExtraSimulcastLayers?: boolean;
}): MeasuredEncoderInefficiencyCheck {
  const {
    activeViewers,
    captureFps,
    targetFps,
    framesEncoded,
    encodeFps,
    encodeTimeMs,
    encoderMode,
    encoderImplementation = null,
    qualityLimitationReason,
    bottleneck,
    expectedHardware = false,
    hasActiveExtraSimulcastLayers = false,
  } = params;

  const frameBudgetMs = 1000 / (targetFps > 0 ? targetFps : 60);
  const implLower = (encoderImplementation ?? '').toLowerCase();
  const isMixedSimulcast =
    implLower.includes('simulcastencoderadapter') &&
    (implLower.includes('mediafoundation') ||
      implLower.includes('nvenc') ||
      implLower.includes('amf') ||
      implLower.includes('qsv') ||
      implLower.includes('quicksync') ||
      implLower.includes('videotoolbox') ||
      implLower.includes('vaapi') ||
      implLower.includes('externalencoder')) &&
    (implLower.includes('openh264') ||
      implLower.includes('libvpx') ||
      implLower.includes('libaom'));

  // When hardware+software mixed simulcast occurs while extra simulcast layers are still enabled,
  // defer codec demotion so BroadcasterPerformanceProtectionController sheds the extra simulcast
  // layers first and restores pure single-layer GPU hardware encoding instead of jumping to CPU VP8.
  if (isMixedSimulcast && hasActiveExtraSimulcastLayers && (framesEncoded ?? 1) > 0) {
    return { inefficient: false, reason: null };
  }

  // Distinguish genuinely static desktop (low captureFps + low encodeTimeMs + no CPU limit)
  // from an overloaded encoder exerting backpressure on mediaSourceFps below 20 FPS.
  const hasEncoderBackpressureAtLowCaptureFps = Boolean(
    captureFps !== null &&
      captureFps >= 6 &&
      captureFps < 20 &&
      ((encodeTimeMs !== null && encodeTimeMs > frameBudgetMs * 1.1) ||
        qualityLimitationReason === 'cpu' ||
        isMixedSimulcast ||
        (encoderMode === 'software' &&
          encodeTimeMs !== null &&
          encodeTimeMs >= 15)),
  );

  const hasValidRealSample =
    captureFps !== null &&
    (captureFps >= 20 || hasEncoderBackpressureAtLowCaptureFps) &&
    framesEncoded !== null &&
    framesEncoded > 0 &&
    encodeFps !== null &&
    encodeFps > 0;

  if (activeViewers <= 0 && !hasValidRealSample) {
    return { inefficient: false, reason: null };
  }

  if (bottleneck === 'network' || qualityLimitationReason === 'bandwidth') {
    return { inefficient: false, reason: null };
  }

  // Do not penalize idle/static desktops or capture-capped displays where capture itself delivers < 20 FPS
  // UNLESS there is active encoder backpressure evidence (high encodeTimeMs / CPU limit / mixed simulcast).
  if (
    captureFps === null ||
    (captureFps < 20 && !hasEncoderBackpressureAtLowCaptureFps)
  ) {
    return { inefficient: false, reason: null };
  }

  if (framesEncoded === 0) {
    if (activeViewers <= 0) {
      return { inefficient: false, reason: null };
    }
    return { inefficient: true, reason: 'stall' };
  }

  if (hasEncoderBackpressureAtLowCaptureFps) {
    if (encoderMode === 'software' || qualityLimitationReason === 'cpu' || isMixedSimulcast) {
      return { inefficient: true, reason: 'slow-software' };
    }
    return { inefficient: true, reason: 'encoder-bottleneck' };
  }

  // If the bottleneck is strictly capture (and not lagging software encode), switching codec won't help
  if (
    bottleneck === 'capture' &&
    !(
      encoderMode === 'software' &&
      encodeFps !== null &&
      encodeFps > 0 &&
      encodeFps < captureFps * 0.8
    )
  ) {
    return { inefficient: false, reason: null };
  }

  const effectiveTarget = Math.min(targetFps, captureFps);

  // If encoderMode is 'unknown' and it is keeping up smoothly within target, keep it untouched
  if (
    encoderMode === 'unknown' &&
    qualityLimitationReason !== 'cpu' &&
    encodeFps !== null &&
    encodeFps >= effectiveTarget * 0.85 &&
    (encodeTimeMs === null || encodeTimeMs <= frameBudgetMs * 1.15)
  ) {
    return { inefficient: false, reason: null };
  }

  const isCpuOrSoftware =
    encoderMode === 'software' ||
    qualityLimitationReason === 'cpu' ||
    bottleneck === 'cpu-encode';

  // Software / CPU-constrained encoder delivering well below target FPS (even with 10-19ms or missing encodeTimeMs)
  if (
    isCpuOrSoftware &&
    encodeFps !== null &&
    encodeFps > 0 &&
    encodeFps < effectiveTarget * 0.78
  ) {
    return { inefficient: true, reason: 'slow-software' };
  }

  // Moderate software / CPU bottleneck with elevated frame encode time
  if (
    isCpuOrSoftware &&
    encodeTimeMs !== null &&
    encodeTimeMs > Math.max(15, frameBudgetMs * 0.95) &&
    encodeFps !== null &&
    encodeFps < effectiveTarget * 0.88
  ) {
    return { inefficient: true, reason: 'slow-software' };
  }

  // Unexpected software fallback when hardware acceleration was expected and FPS/encode time is constrained
  if (
    expectedHardware &&
    encoderMode === 'software' &&
    ((encodeFps !== null && encodeFps < effectiveTarget * 0.92) ||
      (encodeTimeMs !== null && encodeTimeMs > frameBudgetMs * 0.95))
  ) {
    return { inefficient: true, reason: 'slow-software' };
  }

  // General encoder bottleneck (including over-budget GPU/unknown encoder or severe sub-60% drop)
  if (
    encodeFps !== null &&
    encodeFps > 0 &&
    (((bottleneck === 'cpu-encode' ||
      bottleneck === 'gpu-encode' ||
      (encodeTimeMs !== null && encodeTimeMs > frameBudgetMs * 1.15)) &&
      encodeFps < effectiveTarget * 0.75) ||
      (encoderMode !== 'hardware' && encodeFps < effectiveTarget * 0.58))
  ) {
    return { inefficient: true, reason: 'encoder-bottleneck' };
  }

  return { inefficient: false, reason: null };
}

/**
 * Resolves a verified, room-compatible fallback codec after sustained measured
 * inefficiency, never looping to already-attempted codecs.
 */
export function resolveNextFallbackCodec(params: {
  currentCodec: VideoCodec;
  attemptedCodecs: ReadonlySet<VideoCodec>;
  caps: HardwareCapabilitiesReport | null;
  roomEnabledCodecs?: Array<{ mime?: string }>;
  hwMode?: HardwareAccelerationMode;
  localSupportOverride?: (codec: VideoCodec) => boolean;
}): {
  codec: VideoCodec;
  scalabilityMode?: ScalabilityMode;
  expectedHardware: boolean;
} | null {
  const {
    currentCodec,
    attemptedCodecs,
    caps,
    roomEnabledCodecs,
    hwMode = 'auto',
    localSupportOverride,
  } = params;

  const queue = buildAdaptiveCodecQueue({
    hwMode,
    caps,
    roomEnabledCodecs,
    avoidCodecs: attemptedCodecs,
    localSupportOverride,
  });

  const next = queue.find((item) => item.codec !== currentCodec);
  if (!next) return null;

  return {
    codec: next.codec,
    scalabilityMode: next.scalabilityMode,
    expectedHardware: next.expectedHardware,
  };
}

export interface MeasuredCodecRecord {
  candidate: AdaptiveCodecCandidate;
  samples: number;
  hwSamples: number;
  swSamples: number;
  unknownSamples: number;
  cpuLimitationSamples: number;
  stallSamples: number;
  avgEncodeFps: number;
  avgEncodeTimeMs: number;
  avgMediaSourceFps: number;
  score: number;
}

export interface AdaptiveEncoderSwitchDecision {
  action: 'keep' | 'switch' | 'rollback';
  target?: AdaptiveCodecCandidate;
  reason?:
    | 'stall'
    | 'slow-software'
    | 'encoder-bottleneck'
    | 'rollback-best-measured';
  bestMeasuredCodec: VideoCodec | null;
  bestMeasuredScore: number | null;
  attemptsUsed: number;
  maxSwitchAttempts: number;
  lockedToBest: boolean;
}

export function scoreEncoderPerformance(params: {
  targetFps: StreamFps;
  avgEncodeFps: number;
  avgMediaSourceFps: number;
  avgEncodeTimeMs: number;
  hwSamples: number;
  swSamples: number;
  cpuLimitationSamples: number;
  stallSamples: number;
  samples: number;
}): number {
  const {
    targetFps,
    avgEncodeFps,
    avgMediaSourceFps,
    avgEncodeTimeMs,
    hwSamples,
    swSamples,
    cpuLimitationSamples,
    stallSamples,
    samples,
  } = params;

  if (samples <= 0) return 0;
  const effectiveTarget =
    avgMediaSourceFps >= 15 ? Math.min(targetFps, avgMediaSourceFps) : targetFps;
  const safeTarget = effectiveTarget > 0 ? effectiveTarget : 60;
  const frameBudgetMs = 1000 / (targetFps > 0 ? targetFps : 60);

  const fpsRatio = Math.min(1.05, Math.max(0, avgEncodeFps / safeTarget));
  let score = fpsRatio * 100;

  if (avgEncodeTimeMs > frameBudgetMs) {
    score -= Math.min(45, (avgEncodeTimeMs - frameBudgetMs) * 2.2);
  }

  if (hwSamples > swSamples) {
    score += 15;
  } else if (swSamples > hwSamples && avgEncodeTimeMs > frameBudgetMs * 0.65) {
    score -= 6;
  }

  score -= (cpuLimitationSamples / samples) * 25;
  if (stallSamples > 0 && avgEncodeFps < 5) {
    score -= 100;
  }

  return Number(score.toFixed(1));
}

/**
 * Stateful, vendor-agnostic session manager that tracks real WebRTC performance
 * per codec, enforces switch budgets, hysteresis, and cooldowns, prevents loops,
 * and can roll back to the best measured encoder when alternatives underperform.
 */
export class AdaptiveEncoderSessionManager {
  private readonly queue: AdaptiveCodecCandidate[];
  private readonly availableCandidateCodecs: string[];
  private readonly initialCandidate: AdaptiveCodecCandidate;
  private readonly maxSwitchAttempts: number;
  private readonly cooldownMs: number;
  private readonly hysteresisSamples: number;
  private readonly records = new Map<VideoCodec, MeasuredCodecRecord>();
  private readonly attemptedCodecs = new Set<VideoCodec>();
  private readonly demotedCodecs = new Set<VideoCodec>();
  private readonly switchHistory: AdaptiveEncoderSwitchEvent[] = [];
  private currentCandidate: AdaptiveCodecCandidate;
  private switchAttempts = 0;
  private lastSwitchAt = 0;
  private hasSwitched = false;
  private pendingDemotionCodec: VideoCodec | null = null;
  private inefficiencyStreak = 0;
  private stallStreak = 0;
  private lockedToBest = false;
  private lastDecisionAction: 'keep' | 'switch' | 'rollback' | null = null;
  private lastDecisionReason: string | null = null;
  private preferredFmtpLines: Record<string, string[]> = {};
  private codecPreferencesApplied: boolean | null = null;
  private codecPreferencesError: string | null = null;
  private scalabilityModeRejected: boolean | null = null;

  constructor(params: {
    queue: AdaptiveCodecCandidate[];
    initialCandidate?: AdaptiveCodecCandidate;
    availableCandidateCodecs?: string[];
    maxSwitchAttempts?: number;
    cooldownMs?: number;
    hysteresisSamples?: number;
    now?: number;
  }) {
    this.queue =
      params.queue.length > 0
        ? [...params.queue]
        : [
            {
              codec: 'vp8',
              expectedHardware: false,
              reason: 'software-safe',
            },
          ];
    this.initialCandidate = params.initialCandidate ?? this.queue[0];
    this.currentCandidate = this.initialCandidate;
    this.availableCandidateCodecs =
      params.availableCandidateCodecs && params.availableCandidateCodecs.length > 0
        ? [...params.availableCandidateCodecs]
        : this.queue.map((c) => c.codec);
    this.maxSwitchAttempts = Math.max(1, params.maxSwitchAttempts ?? 3);
    this.cooldownMs = Math.max(1000, params.cooldownMs ?? 4000);
    this.hysteresisSamples = Math.max(2, params.hysteresisSamples ?? 2);
    this.attemptedCodecs.add(this.currentCandidate.codec);
    this.lastSwitchAt = 0;
    this.hasSwitched = false;
  }

  getCurrentCandidate(): AdaptiveCodecCandidate {
    return this.currentCandidate;
  }

  getSwitchAttempts(): number {
    return this.switchAttempts;
  }

  isLockedToBest(): boolean {
    return this.lockedToBest;
  }

  isSettled(): boolean {
    if (this.lockedToBest) return true;
    const currentRecord = this.records.get(this.currentCandidate.codec);
    return (
      (currentRecord?.samples ?? 0) >= 2 &&
      this.inefficiencyStreak === 0 &&
      this.stallStreak === 0
    );
  }

  getAttemptedCodecs(): ReadonlySet<VideoCodec> {
    return this.attemptedCodecs;
  }

  getDemotedCodecs(): ReadonlySet<VideoCodec> {
    return this.demotedCodecs;
  }

  getMeasuredRecords(): MeasuredCodecRecord[] {
    return Array.from(this.records.values());
  }

  getBestMeasuredRecord(): MeasuredCodecRecord | null {
    let best: MeasuredCodecRecord | null = null;
    for (const rec of this.records.values()) {
      if (rec.samples < 1) continue;
      if (!best || rec.score > best.score) {
        best = rec;
      }
    }
    return best;
  }

  recordNegotiationStatus(status: {
    preferredFmtpLines?: Record<string, string[]>;
    codecPreferencesApplied?: boolean | null;
    codecPreferencesError?: string | null;
    scalabilityModeRejected?: boolean | null;
  }): void {
    if (status.preferredFmtpLines) {
      this.preferredFmtpLines = {
        ...this.preferredFmtpLines,
        ...status.preferredFmtpLines,
      };
    }
    if (status.codecPreferencesApplied !== undefined) {
      this.codecPreferencesApplied = status.codecPreferencesApplied;
    }
    if (status.codecPreferencesError !== undefined) {
      this.codecPreferencesError = status.codecPreferencesError;
    }
    if (status.scalabilityModeRejected !== undefined) {
      this.scalabilityModeRejected = status.scalabilityModeRejected;
    }
  }

  recordPublishResult(event: {
    action: AdaptiveEncoderSwitchEvent['action'];
    fromCodec: string | null;
    toCodec: string;
    reason: string;
    outcome: AdaptiveEncoderSwitchEvent['outcome'];
    error?: string | null;
    timestamp?: number;
  }): void {
    this.switchHistory.push({
      timestamp: event.timestamp ?? Date.now(),
      action: event.action,
      fromCodec: event.fromCodec,
      toCodec: event.toCodec,
      reason: event.reason,
      outcome: event.outcome,
      error: event.error ? event.error.slice(0, 120) : null,
    });
    if (this.switchHistory.length > 25) {
      this.switchHistory.splice(0, this.switchHistory.length - 25);
    }
  }

  getObservabilitySnapshot(now = Date.now()): AdaptiveEncoderObservability {
    const best = this.getBestMeasuredRecord();
    const elapsedSinceSwitch = this.hasSwitched
      ? Math.max(0, now - this.lastSwitchAt)
      : this.cooldownMs;
    const cooldownRemainingMs = this.hasSwitched
      ? Math.max(0, this.cooldownMs - elapsedSinceSwitch)
      : 0;

    return {
      availableCandidateCodecs: [...this.availableCandidateCodecs],
      codecQueue: this.queue.map((item) => ({
        codec: item.codec,
        scalabilityMode: item.scalabilityMode,
        expectedHardware: item.expectedHardware,
        reason: item.reason,
      })),
      initialCodec: this.initialCandidate.codec,
      currentCodec: this.currentCandidate.codec,
      bestMeasuredCodec: best?.candidate.codec ?? null,
      bestMeasuredScore: best?.score ?? null,
      attemptsUsed: this.switchAttempts,
      maxSwitchAttempts: this.maxSwitchAttempts,
      cooldownMs: this.cooldownMs,
      cooldownRemainingMs,
      lockedToBest: this.lockedToBest,
      lastDecisionAction: this.lastDecisionAction,
      lastDecisionReason: this.lastDecisionReason,
      candidateScores: Array.from(this.records.values()).map((rec) => ({
        codec: rec.candidate.codec,
        scalabilityMode: rec.candidate.scalabilityMode,
        samples: rec.samples,
        avgEncodeFps: Number(rec.avgEncodeFps.toFixed(1)),
        avgEncodeTimeMs: Number(rec.avgEncodeTimeMs.toFixed(1)),
        avgMediaSourceFps: Number(rec.avgMediaSourceFps.toFixed(1)),
        hwSamples: rec.hwSamples,
        swSamples: rec.swSamples,
        unknownSamples: rec.unknownSamples,
        cpuLimitationSamples: rec.cpuLimitationSamples,
        stallSamples: rec.stallSamples,
        score: rec.score,
      })),
      switchHistory: this.switchHistory.map((item) => ({ ...item })),
      preferredFmtpLines:
        Object.keys(this.preferredFmtpLines).length > 0
          ? { ...this.preferredFmtpLines }
          : undefined,
      codecPreferencesApplied: this.codecPreferencesApplied,
      codecPreferencesError: this.codecPreferencesError,
      scalabilityModeRejected: this.scalabilityModeRejected,
    };
  }

  confirmSwitchPublished(targetCodec: VideoCodec, demotePrevious = true): void {
    if (
      demotePrevious &&
      this.pendingDemotionCodec &&
      this.pendingDemotionCodec !== targetCodec
    ) {
      this.demotedCodecs.add(this.pendingDemotionCodec);
    }
    this.pendingDemotionCodec = null;
  }

  revertFailedSwitch(
    failedCodec: VideoCodec,
    recoveredCandidate: AdaptiveCodecCandidate,
    now = Date.now(),
  ): void {
    this.demotedCodecs.add(failedCodec);
    this.attemptedCodecs.add(failedCodec);
    this.pendingDemotionCodec = null;
    this.demotedCodecs.delete(recoveredCandidate.codec);
    this.currentCandidate = recoveredCandidate;
    this.attemptedCodecs.add(recoveredCandidate.codec);
    this.inefficiencyStreak = 0;
    this.stallStreak = 0;
    this.hasSwitched = true;
    this.lastSwitchAt = now;
  }

  recordExternalSwitch(
    nextCandidate: AdaptiveCodecCandidate,
    demotePrevious = false,
    now = Date.now(),
  ): void {
    if (demotePrevious && this.currentCandidate.codec !== nextCandidate.codec) {
      this.demotedCodecs.add(this.currentCandidate.codec);
    }
    this.pendingDemotionCodec = null;
    this.currentCandidate = nextCandidate;
    this.attemptedCodecs.add(nextCandidate.codec);
    this.inefficiencyStreak = 0;
    this.stallStreak = 0;
    this.hasSwitched = true;
    this.lastSwitchAt = now;
  }

  markCandidateFailedToPublish(codec: VideoCodec): void {
    this.demotedCodecs.add(codec);
    this.attemptedCodecs.add(codec);
  }

  ingestAndDecide(params: {
    diagnostics: LiveEncoderDiagnostics;
    targetFps: StreamFps;
    activeViewers: number;
    hasActiveExtraSimulcastLayers?: boolean;
    now?: number;
  }): AdaptiveEncoderSwitchDecision {
    const {
      diagnostics,
      targetFps,
      activeViewers,
      hasActiveExtraSimulcastLayers = false,
      now = Date.now(),
    } = params;

    const currentCodec = this.currentCandidate.codec;
    const captureFps =
      diagnostics.mediaSourceFps ??
      diagnostics.captureFps ??
      diagnostics.trackSettingsFps;

    const hasValidRealSample =
      captureFps !== null &&
      captureFps >= 20 &&
      diagnostics.framesEncoded !== null &&
      diagnostics.framesEncoded > 0 &&
      diagnostics.encodeFps !== null &&
      diagnostics.encodeFps > 0;

    // Record measured performance when viewers are present (with active or stalled frames)
    // OR at 0 viewers ONLY when real active encoding samples exist.
    if (
      (activeViewers > 0 &&
        (diagnostics.encodeFps !== null || diagnostics.framesEncoded === 0)) ||
      (activeViewers <= 0 && hasValidRealSample)
    ) {
      const existing = this.records.get(currentCodec);
      const prevN = existing?.samples ?? 0;
      const nextN = prevN + 1;
      const encFps = diagnostics.encodeFps ?? 0;
      const encTime = diagnostics.encodeTimeMs ?? 0;
      const msFps = captureFps ?? 0;

      const avgEncodeFps =
        (prevN * (existing?.avgEncodeFps ?? 0) + encFps) / nextN;
      const avgEncodeTimeMs =
        diagnostics.encodeTimeMs !== null
          ? (prevN * (existing?.avgEncodeTimeMs ?? 0) + encTime) / nextN
          : existing?.avgEncodeTimeMs ?? 0;
      const avgMediaSourceFps =
        captureFps !== null
          ? (prevN * (existing?.avgMediaSourceFps ?? 0) + msFps) / nextN
          : existing?.avgMediaSourceFps ?? 0;

      const hwSamples =
        (existing?.hwSamples ?? 0) +
        (diagnostics.encoderMode === 'hardware' ? 1 : 0);
      const swSamples =
        (existing?.swSamples ?? 0) +
        (diagnostics.encoderMode === 'software' ? 1 : 0);
      const unknownSamples =
        (existing?.unknownSamples ?? 0) +
        (diagnostics.encoderMode === 'unknown' ? 1 : 0);
      const cpuLimitationSamples =
        (existing?.cpuLimitationSamples ?? 0) +
        (diagnostics.qualityLimitationReason === 'cpu' ? 1 : 0);
      const stallSamples =
        (existing?.stallSamples ?? 0) +
        (activeViewers > 0 && diagnostics.framesEncoded === 0 ? 1 : 0);

      const score = scoreEncoderPerformance({
        targetFps,
        avgEncodeFps,
        avgMediaSourceFps,
        avgEncodeTimeMs,
        hwSamples,
        swSamples,
        cpuLimitationSamples,
        stallSamples,
        samples: nextN,
      });

      this.records.set(currentCodec, {
        candidate: this.currentCandidate,
        samples: nextN,
        hwSamples,
        swSamples,
        unknownSamples,
        cpuLimitationSamples,
        stallSamples,
        avgEncodeFps,
        avgEncodeTimeMs,
        avgMediaSourceFps,
        score,
      });
    }

    const best = this.getBestMeasuredRecord();
    const baseResult = {
      bestMeasuredCodec: best?.candidate.codec ?? null,
      bestMeasuredScore: best?.score ?? null,
      attemptsUsed: this.switchAttempts,
      maxSwitchAttempts: this.maxSwitchAttempts,
      lockedToBest: this.lockedToBest,
    };

    if (this.lockedToBest || (activeViewers <= 0 && !hasValidRealSample)) {
      this.lastDecisionAction = 'keep';
      this.lastDecisionReason = this.lockedToBest
        ? 'locked-to-best'
        : 'no-active-viewers-no-samples';
      return { action: 'keep', ...baseResult };
    }

    // Cooldown guard prevents rapid oscillation right after a codec swap
    if (this.hasSwitched && now - this.lastSwitchAt < this.cooldownMs) {
      this.lastDecisionAction = 'keep';
      this.lastDecisionReason = 'cooldown-active';
      return { action: 'keep', ...baseResult };
    }

    const implLower = (diagnostics.encoderImplementation ?? '').toLowerCase();
    const isMixedSimulcastSample =
      implLower.includes('simulcastencoderadapter') &&
      (implLower.includes('mediafoundation') ||
        implLower.includes('nvenc') ||
        implLower.includes('amf') ||
        implLower.includes('qsv') ||
        implLower.includes('quicksync') ||
        implLower.includes('videotoolbox') ||
        implLower.includes('vaapi') ||
        implLower.includes('externalencoder')) &&
      (implLower.includes('openh264') ||
        implLower.includes('libvpx') ||
        implLower.includes('libaom'));

    if (
      isMixedSimulcastSample &&
      hasActiveExtraSimulcastLayers &&
      (diagnostics.framesEncoded ?? 1) > 0
    ) {
      this.inefficiencyStreak = 0;
      this.stallStreak = 0;
      this.lastDecisionAction = 'keep';
      this.lastDecisionReason = 'defer-mixed-simulcast-layer-shed';
      return { action: 'keep', ...baseResult };
    }

    const check = evaluateMeasuredEncoderInefficiency({
      activeViewers,
      captureFps,
      targetFps,
      framesEncoded: diagnostics.framesEncoded,
      encodeFps: diagnostics.encodeFps,
      encodeTimeMs: diagnostics.encodeTimeMs,
      encoderMode: diagnostics.encoderMode,
      encoderImplementation: diagnostics.encoderImplementation,
      qualityLimitationReason: diagnostics.qualityLimitationReason,
      bottleneck: diagnostics.bottleneck,
      expectedHardware: this.currentCandidate.expectedHardware,
      hasActiveExtraSimulcastLayers,
    });

    if (!check.inefficient || !check.reason) {
      this.inefficiencyStreak = 0;
      this.stallStreak = 0;
      this.lastDecisionAction = 'keep';
      this.lastDecisionReason =
        diagnostics.bottleneck === 'capture'
          ? 'capture-bottleneck-ignored'
          : diagnostics.bottleneck === 'network' ||
              diagnostics.qualityLimitationReason === 'bandwidth'
            ? 'network-bottleneck-ignored'
            : captureFps === null || captureFps < 20
              ? 'static-or-low-capture-fps'
              : 'within-target-performance';
      return { action: 'keep', ...baseResult };
    }

    // Look ahead at the next candidate so we can protect confirmed GPU hardware encoders
    // (NVENC / AMF / QSV / VideoToolbox) from unnecessary fallback to software CPU encoding.
    const nextCandidate =
      this.switchAttempts < this.maxSwitchAttempts
        ? this.queue.find(
            (c) =>
              c.codec !== currentCodec &&
              !this.attemptedCodecs.has(c.codec) &&
              !this.demotedCodecs.has(c.codec),
          )
        : undefined;

    const currentRecord = this.records.get(currentCodec);
    const isConfirmedHardwareActive =
      diagnostics.encoderMode === 'hardware' ||
      ((currentRecord?.hwSamples ?? 0) > 0 &&
        (currentRecord?.hwSamples ?? 0) >= (currentRecord?.swSamples ?? 0) &&
        diagnostics.encoderMode !== 'software');
    const nextIsSoftwareFallback = Boolean(
      nextCandidate &&
        !nextCandidate.expectedHardware &&
        nextCandidate.reason === 'software-safe',
    );
    const effectiveTargetFps =
      captureFps !== null && captureFps > 0
        ? Math.min(targetFps, captureFps)
        : targetFps;

    // Never abandon a confirmed working GPU hardware encoder for CPU software encoding
    // during moderate dips (encodeFps >= 65% of effective target) — keep GPU encoding active.
    if (
      isConfirmedHardwareActive &&
      nextIsSoftwareFallback &&
      check.reason !== 'stall' &&
      diagnostics.encoderMode === 'hardware' &&
      diagnostics.encodeFps !== null &&
      diagnostics.encodeFps >= effectiveTargetFps * 0.65
    ) {
      this.inefficiencyStreak = 0;
      this.lastDecisionAction = 'keep';
      this.lastDecisionReason = 'protect-confirmed-hw-over-cpu';
      return { action: 'keep', ...baseResult };
    }

    const requiredInefficiencySamples =
      isConfirmedHardwareActive && nextIsSoftwareFallback
        ? this.hysteresisSamples + 1
        : this.hysteresisSamples;

    if (check.reason === 'stall') {
      this.stallStreak += 1;
      this.inefficiencyStreak = 0;
      if (this.stallStreak < this.hysteresisSamples) {
        this.lastDecisionAction = 'keep';
        this.lastDecisionReason = `hysteresis-stall-${this.stallStreak}/${this.hysteresisSamples}`;
        return { action: 'keep', ...baseResult };
      }
    } else {
      this.stallStreak = 0;
      this.inefficiencyStreak += 1;
      if (this.inefficiencyStreak < requiredInefficiencySamples) {
        this.lastDecisionAction = 'keep';
        this.lastDecisionReason = `hysteresis-${check.reason}-${this.inefficiencyStreak}/${requiredInefficiencySamples}`;
        return { action: 'keep', ...baseResult };
      }
    }

    if (nextCandidate) {
      // Defer demotion of currentCodec until caller confirms alternative published cleanly
      this.pendingDemotionCodec = currentCodec;
      this.attemptedCodecs.add(nextCandidate.codec);
      this.currentCandidate = nextCandidate;
      this.switchAttempts += 1;
      this.hasSwitched = true;
      this.lastSwitchAt = now;
      this.inefficiencyStreak = 0;
      this.stallStreak = 0;
      this.lastDecisionAction = 'switch';
      this.lastDecisionReason = check.reason;
      return {
        action: 'switch',
        target: nextCandidate,
        reason: check.reason,
        bestMeasuredCodec: best?.candidate.codec ?? null,
        bestMeasuredScore: best?.score ?? null,
        attemptsUsed: this.switchAttempts,
        maxSwitchAttempts: this.maxSwitchAttempts,
        lockedToBest: this.lockedToBest,
      };
    }

    // Queue exhausted or attempt cap reached: roll back once to the best measured encoder if better
    if (
      best &&
      best.candidate.codec !== currentCodec &&
      best.score > (currentRecord?.score ?? -999) + 5
    ) {
      this.pendingDemotionCodec = null;
      this.lockedToBest = true;
      this.currentCandidate = best.candidate;
      this.hasSwitched = true;
      this.lastSwitchAt = now;
      this.inefficiencyStreak = 0;
      this.stallStreak = 0;
      this.lastDecisionAction = 'rollback';
      this.lastDecisionReason = 'rollback-best-measured';
      return {
        action: 'rollback',
        target: best.candidate,
        reason: 'rollback-best-measured',
        bestMeasuredCodec: best.candidate.codec,
        bestMeasuredScore: best.score,
        attemptsUsed: this.switchAttempts,
        maxSwitchAttempts: this.maxSwitchAttempts,
        lockedToBest: true,
      };
    }

    this.lockedToBest = true;
    this.lastDecisionAction = 'keep';
    this.lastDecisionReason = 'no-better-candidate-locked';
    return {
      action: 'keep',
      bestMeasuredCodec: best?.candidate.codec ?? null,
      bestMeasuredScore: best?.score ?? null,
      attemptsUsed: this.switchAttempts,
      maxSwitchAttempts: this.maxSwitchAttempts,
      lockedToBest: true,
    };
  }
}

export interface SafeLiveKitCodecSwitchResult {
  ok: boolean;
  publishedCodec: VideoCodec;
  appliedCandidate: AdaptiveCodecCandidate | null;
  recoveredToFallback: boolean;
  videoTrack: LocalVideoTrack | null;
  error?: string;
}

/**
 * Performs a safe LiveKit video-only codec swap (`stopOnUnpublish: false`) without
 * interrupting audio tracks, room connection, or participants. Always recovers to
 * the previous working codec (or VP8) if publishing the candidate codec fails.
 */
export async function switchLiveKitPublishCodecSafely(params: {
  room: Pick<Room, 'state'> & {
    localParticipant: {
      unpublishTrack: (
        track: MediaStreamTrack,
        stopOnUnpublish?: boolean,
      ) => Promise<LocalTrackPublication | undefined>;
      publishTrack: (
        track: MediaStreamTrack,
        options?: TrackPublishOptions,
      ) => Promise<LocalTrackPublication>;
    };
  };
  rawVideoTrack: MediaStreamTrack;
  targetCandidate: AdaptiveCodecCandidate;
  previousCandidate: AdaptiveCodecCandidate;
  buildPublishOptions: (candidate: AdaptiveCodecCandidate) => TrackPublishOptions;
}): Promise<SafeLiveKitCodecSwitchResult> {
  const {
    room,
    rawVideoTrack,
    targetCandidate,
    previousCandidate,
    buildPublishOptions,
  } = params;

  if (
    room.state !== ConnectionState.Connected ||
    rawVideoTrack.readyState !== 'live'
  ) {
    return {
      ok: false,
      publishedCodec: previousCandidate.codec,
      appliedCandidate: null,
      recoveredToFallback: false,
      videoTrack: null,
      error: 'Sala desconectada ou faixa de vídeo encerrada.',
    };
  }

  try {
    await room.localParticipant.unpublishTrack(rawVideoTrack, false);
  } catch (unpubErr) {
    return {
      ok: false,
      publishedCodec: previousCandidate.codec,
      appliedCandidate: null,
      recoveredToFallback: false,
      videoTrack: null,
      error:
        unpubErr instanceof Error
          ? unpubErr.message
          : 'Falha ao despublicar faixa de vídeo anterior.',
    };
  }

  if (
    room.state !== ConnectionState.Connected ||
    rawVideoTrack.readyState !== 'live'
  ) {
    return {
      ok: false,
      publishedCodec: previousCandidate.codec,
      appliedCandidate: null,
      recoveredToFallback: false,
      videoTrack: null,
      error: 'Sala desconectada durante a troca de codec.',
    };
  }

  try {
    const nextPub = await room.localParticipant.publishTrack(
      rawVideoTrack,
      buildPublishOptions(targetCandidate),
    );
    return {
      ok: true,
      publishedCodec: targetCandidate.codec,
      appliedCandidate: targetCandidate,
      recoveredToFallback: false,
      videoTrack: nextPub.videoTrack ?? null,
    };
  } catch (publishErr) {
    const primaryError =
      publishErr instanceof Error
        ? publishErr.message
        : 'Falha ao publicar novo codec.';

    // Immediate recovery to previous working codec or VP8 so viewers never lose video
    const recoveryCandidates: AdaptiveCodecCandidate[] = [previousCandidate];
    if (previousCandidate.codec !== 'vp8') {
      recoveryCandidates.push({
        codec: 'vp8',
        expectedHardware: false,
        reason: 'software-safe',
      });
    }

    for (const recovery of recoveryCandidates) {
      if (recovery.codec === targetCandidate.codec) continue;
      if (
        room.state !== ConnectionState.Connected ||
        rawVideoTrack.readyState !== 'live'
      ) {
        break;
      }
      try {
        const recPub = await room.localParticipant.publishTrack(
          rawVideoTrack,
          buildPublishOptions(recovery),
        );
        return {
          ok: false,
          publishedCodec: recovery.codec,
          appliedCandidate: recovery,
          recoveredToFallback: true,
          videoTrack: recPub.videoTrack ?? null,
          error: primaryError,
        };
      } catch {
        // Try next recovery option
      }
    }

    return {
      ok: false,
      publishedCodec: previousCandidate.codec,
      appliedCandidate: null,
      recoveredToFallback: false,
      videoTrack: null,
      error: primaryError,
    };
  }
}

export const BROADCAST_PUBLISH_BACKUP_POLICY = BackupCodecPolicy.PREFER_REGRESSION;

export function getVisualUtilityCeilingBps(
  quality: StreamQuality,
  fps: StreamFps,
): number {
  if (quality === '2160p') {
    if (fps >= 120) return 72_000_000;
    if (fps >= 90) return 56_000_000;
    if (fps >= 60) return 42_000_000;
    return 24_000_000;
  }
  if (quality === '1440p') {
    if (fps >= 90) return 34_000_000;
    if (fps >= 60) return 26_000_000;
    return 16_000_000;
  }
  if (quality === '1080p') {
    if (fps >= 90) return 20_000_000;
    if (fps >= 60) return 16_000_000;
    return 10_000_000;
  }
  if (quality === '720p') {
    if (fps >= 90) return 11_000_000;
    if (fps >= 60) return 9_500_000;
    return 6_000_000;
  }
  return fps >= 60 ? 4_800_000 : 3_200_000;
}

/**
 * Single unified broadcaster bitrate & Black Boost controller with hysteresis and cooldown.
 * Never lowers resolution or framerate constraints chosen by the broadcaster, and cleanly
 * exploits verified upload headroom (with anti-congestion backoff) without wasting bitrate.
 */
export class BroadcasterBitrateController {
  private scale = 1.0;
  private readonly minScale = 0.75;
  private readonly baseMaxScale = 1.0;
  private unhealthyStreak = 0;
  private healthyStreak = 0;
  private lastDecreaseAt = 0;
  private prev: BroadcasterBitratePrev | null = null;
  private lastAppliedScale = 1.0;
  private baseBitrateByEncoding = new Map<string, number>();

  private quality: StreamQuality;
  private fps: StreamFps;
  private manualBitrateMbps: number | null;
  private blackBoostConfig: BlackBoostConfig;
  private lastSample: NetworkMetricsSample | null = null;
  private lastCappedBy: BlackBoostTelemetry['cappedBy'] = 'none';
  private lastEstimatedUploadBps: number | null = null;
  private lastSafeHeadroomBps: number | null = null;
  private lastTransport: 'livekit' | 'p2p' | 'native' = 'livekit';
  private lastAdvisoryWarning: string | null = null;

  private maxCustomBitrateMbps: number;

  constructor(
    private baseMaxBitrate: number,
    options?: {
      quality?: StreamQuality;
      fps?: StreamFps;
      manualBitrateMbps?: number | null;
      blackBoostConfig?: BlackBoostConfig;
      maxCustomBitrateMbps?: number;
    },
  ) {
    this.quality = options?.quality ?? '1080p';
    this.fps = options?.fps ?? 60;
    this.manualBitrateMbps = options?.manualBitrateMbps ?? null;
    this.maxCustomBitrateMbps =
      options?.maxCustomBitrateMbps ?? MAX_MANUAL_BITRATE_MBPS;
    this.blackBoostConfig = options?.blackBoostConfig
      ? { ...options.blackBoostConfig }
      : { mode: 'balanced', customMaxMbps: 20 };
  }

  resetBaseBitrates(
    nextBaseMaxBitrate: number,
    options?: {
      quality?: StreamQuality;
      fps?: StreamFps;
      manualBitrateMbps?: number | null;
    },
  ): void {
    this.baseMaxBitrate = nextBaseMaxBitrate;
    if (options?.quality) this.quality = options.quality;
    if (options?.fps) this.fps = options.fps;
    if (options && 'manualBitrateMbps' in options) {
      this.manualBitrateMbps = options.manualBitrateMbps ?? null;
    }
    this.scale = 1.0;
    this.lastAppliedScale = 1.0;
    this.unhealthyStreak = 0;
    this.healthyStreak = 0;
    this.lastDecreaseAt = 0;
    this.prev = null;
    this.baseBitrateByEncoding.clear();
    this.lastCappedBy = 'none';
  }

  setBlackBoostConfig(config: BlackBoostConfig): void {
    this.blackBoostConfig = { ...config };
    if (config.mode === 'economic' && this.scale > 1.0) {
      this.scale = 1.0;
      this.healthyStreak = 0;
    }
  }

  getBlackBoostConfig(): BlackBoostConfig {
    return { ...this.blackBoostConfig };
  }

  getCurrentScale(): number {
    return this.scale;
  }

  getBlackBoostTelemetry(): BlackBoostTelemetry {
    const mode = this.blackBoostConfig.mode;
    const manualLocked =
      typeof this.manualBitrateMbps === 'number' &&
      Number.isFinite(this.manualBitrateMbps);
    const enabled = mode !== 'economic' && !manualLocked;
    const effectiveTargetBitrateBps = Math.max(
      180_000,
      Math.round(this.baseMaxBitrate * this.scale),
    );

    let statusLabel = 'Estável no preset base';
    if (manualLocked) {
      statusLabel = `Bitrate manual fixo (${this.manualBitrateMbps} Mbps)`;
    } else if (mode === 'economic') {
      statusLabel = 'Modo Econômico (focado em baixo consumo)';
    } else if (this.scale > 1.03) {
      statusLabel = `Boost ativo (+${Math.round((this.scale - 1) * 100)}%) aproveitando upload livre`;
    } else if (this.lastCappedBy === 'congestion') {
      statusLabel = 'Boost recuado temporariamente para proteger estabilidade da rede';
    } else if (this.lastCappedBy === 'encoder-load') {
      statusLabel = 'Boost limitado pelo headroom do codificador';
    } else if (this.lastEstimatedUploadBps === null) {
      statusLabel = 'Aguardando leitura da capacidade real de upload';
    } else {
      statusLabel = 'Monitorando sobra de upload sem congestionamento';
    }

    return {
      mode,
      enabled,
      baseTargetBitrateBps: this.baseMaxBitrate,
      effectiveTargetBitrateBps,
      actualSendBitrateBps: this.lastSample?.bitrateBps ?? null,
      estimatedUploadCapacityBps: this.lastEstimatedUploadBps,
      safeHeadroomBps: this.lastSafeHeadroomBps,
      boostScale: this.scale,
      cappedBy: this.lastCappedBy,
      bottleneck: this.lastSample?.bottleneck ?? 'none',
      statusLabel,
      transport: this.lastTransport,
      advisoryWarning: this.lastAdvisoryWarning,
    };
  }

  private computeDynamicMaxScale(
    sample: NetworkMetricsSample,
    connectionQuality: ConnectionQuality,
  ): {
    maxAllowedScale: number;
    cappedBy: BlackBoostTelemetry['cappedBy'];
    safeHeadroomBps: number | null;
  } {
    const manualLocked =
      typeof this.manualBitrateMbps === 'number' &&
      Number.isFinite(this.manualBitrateMbps);
    const frameBudgetMs = 1000 / Math.max(30, sample.targetFps ?? this.fps);
    const encoderOverloaded =
      sample.bottleneck === 'cpu-encode' ||
      sample.bottleneck === 'gpu-encode' ||
      (typeof sample.encodeTimeMs === 'number' &&
        sample.encodeTimeMs > frameBudgetMs * 0.9);
    const availableUpload = sample.availableOutgoingBitrateBps ?? null;
    const hasUploadEstimate =
      availableUpload !== null &&
      Number.isFinite(availableUpload) &&
      availableUpload > 0;

    if (manualLocked) {
      const manualBps = Math.round(this.manualBitrateMbps! * 1_000_000);
      if (encoderOverloaded) {
        this.lastAdvisoryWarning = `Bitrate manual (${this.manualBitrateMbps} Mbps) preservado, mas o codificador está sob sobrecarga (${sample.encodeTimeMs?.toFixed(1) ?? '—'} ms/frame).`;
      } else if (
        sample.bandwidthLimited ||
        sample.lossRate >= 0.02 ||
        (hasUploadEstimate && availableUpload! < manualBps * 0.85)
      ) {
        const estMbps = hasUploadEstimate
          ? ` (upload estimado ${(availableUpload! / 1_000_000).toFixed(1).replace('.', ',')} Mbps)`
          : '';
        this.lastAdvisoryWarning = `Bitrate manual (${this.manualBitrateMbps} Mbps) preservado sem multiplicação, porém há pressão na rede${estMbps}.`;
      } else {
        this.lastAdvisoryWarning = null;
      }
      return { maxAllowedScale: 1.0, cappedBy: 'none', safeHeadroomBps: null };
    }

    if (this.blackBoostConfig.mode === 'economic') {
      this.lastAdvisoryWarning = null;
      return { maxAllowedScale: 1.0, cappedBy: 'none', safeHeadroomBps: null };
    }

    const mode = this.blackBoostConfig.mode;
    const safeBase = Math.max(1, this.baseMaxBitrate);
    const customCapMbps = Math.min(
      this.maxCustomBitrateMbps,
      Math.max(3, Math.round(this.blackBoostConfig.customMaxMbps)),
    );
    const customCapBps = customCapMbps * 1_000_000;

    // Even when upload BWE has not reported yet (e.g., BLACK ENGINE Native or fresh P2P peer),
    // Custom mode MUST still strictly respect customMaxMbps when lower than preset base,
    // and never multiply beyond the explicit custom ceiling.
    if (!hasUploadEstimate) {
      if (mode === 'custom') {
        const rawCustomScale = customCapBps / safeBase;
        const clampedCustomScale = Math.max(
          0.35,
          Math.min(2.6, Number(rawCustomScale.toFixed(3))),
        );
        if (encoderOverloaded) {
          this.lastAdvisoryWarning = `Teto personalizado (${customCapMbps} Mbps) pode pressionar o codificador (${sample.encodeTimeMs?.toFixed(1) ?? '—'} ms/frame).`;
          return {
            maxAllowedScale: Math.min(1.0, clampedCustomScale),
            cappedBy: 'encoder-load',
            safeHeadroomBps: null,
          };
        }
        this.lastAdvisoryWarning = null;
        return {
          maxAllowedScale: clampedCustomScale,
          cappedBy: 'custom-cap',
          safeHeadroomBps: null,
        };
      }
      this.lastAdvisoryWarning = null;
      return { maxAllowedScale: 1.0, cappedBy: 'none', safeHeadroomBps: null };
    }

    const reserveFactor = mode === 'balanced' ? 0.72 : 0.85;
    const safeHeadroomBps = Math.round(availableUpload! * reserveFactor);

    if (encoderOverloaded) {
      this.lastAdvisoryWarning =
        mode === 'custom'
          ? `Codificador sobrecarregado — segurando Black Boost abaixo do teto personalizado (${customCapMbps} Mbps) para proteger o FPS.`
          : null;
      return {
        maxAllowedScale: mode === 'custom' ? Math.min(1.0, customCapBps / safeBase) : 1.0,
        cappedBy: 'encoder-load',
        safeHeadroomBps,
      };
    }

    const congested =
      sample.bandwidthLimited ||
      sample.lossRate >= 0.015 ||
      sample.retransmitRate >= 0.03 ||
      sample.jitterMs >= 32 ||
      sample.rttMs >= 170 ||
      connectionQuality === ConnectionQuality.Poor;

    if (congested) {
      this.lastAdvisoryWarning =
        mode === 'custom' && safeHeadroomBps < customCapBps
          ? `Rede congestionada para o teto personalizado (${customCapMbps} Mbps) — recuando para preservar fluidez.`
          : null;
      return {
        maxAllowedScale: mode === 'custom' ? Math.min(1.0, customCapBps / safeBase) : 1.0,
        cappedBy: 'congestion',
        safeHeadroomBps,
      };
    }

    const visualCeilingBps = getVisualUtilityCeilingBps(this.quality, this.fps);

    let modeCapBps: number;
    if (mode === 'custom') {
      modeCapBps = customCapBps;
    } else if (mode === 'high') {
      modeCapBps = Math.min(visualCeilingBps, Math.round(safeBase * 2.4));
    } else {
      modeCapBps = Math.min(visualCeilingBps, Math.round(safeBase * 1.65));
    }

    const effectiveCapBps = Math.min(safeHeadroomBps, modeCapBps);
    let cappedBy: BlackBoostTelemetry['cappedBy'] = 'upload-capacity';
    if (mode === 'custom' && modeCapBps <= safeHeadroomBps) {
      cappedBy = 'custom-cap';
    } else if (visualCeilingBps <= safeHeadroomBps && mode !== 'custom') {
      cappedBy = 'visual-ceiling';
    }

    if (mode === 'custom' && safeHeadroomBps < customCapBps) {
      this.lastAdvisoryWarning = `Upload livre estimado (${(safeHeadroomBps / 1_000_000).toFixed(1).replace('.', ',')} Mbps seguros) está abaixo do teto personalizado (${customCapMbps} Mbps).`;
    } else {
      this.lastAdvisoryWarning = null;
    }

    const rawScale = effectiveCapBps / safeBase;
    const minScaleFloor = mode === 'custom' ? 0.35 : 1.0;
    const maxAllowedScale = Math.max(
      minScaleFloor,
      Math.min(2.6, Number(rawScale.toFixed(3))),
    );
    return { maxAllowedScale, cappedBy, safeHeadroomBps };
  }

  evaluateSample(
    sample: NetworkMetricsSample,
    connectionQuality: ConnectionQuality,
    now = Date.now(),
  ): { nextScale: number; changed: boolean } {
    this.lastSample = sample;
    if (
      typeof sample.availableOutgoingBitrateBps === 'number' &&
      Number.isFinite(sample.availableOutgoingBitrateBps) &&
      sample.availableOutgoingBitrateBps > 0
    ) {
      this.lastEstimatedUploadBps = Math.round(sample.availableOutgoingBitrateBps);
    }

    const { maxAllowedScale, cappedBy, safeHeadroomBps } =
      this.computeDynamicMaxScale(sample, connectionQuality);
    this.lastCappedBy = cappedBy;
    this.lastSafeHeadroomBps = safeHeadroomBps;

    const manualLocked =
      typeof this.manualBitrateMbps === 'number' &&
      Number.isFinite(this.manualBitrateMbps);
    if (manualLocked) {
      this.unhealthyStreak = 0;
      this.healthyStreak = 0;
      const changed = Math.abs(this.scale - 1.0) >= 0.01;
      this.scale = 1.0;
      return { nextScale: 1.0, changed };
    }

    const severeLoss =
      sample.lossRate >= 0.08 ||
      (connectionQuality === ConnectionQuality.Poor && sample.lossRate >= 0.03);

    // Only reduce below 1.0 on real packet loss (never merely for qualityLimitationReason: 'bandwidth',
    // GCC BWE ramp-up, jitter, or RTT alone).
    const realPacketLoss = severeLoss || sample.lossRate >= 0.03;

    // While boosted above 1.0, immediately retreat toward 1.0 on early congestion or encoder pressure.
    const boostedCongestionOrLoad =
      this.scale > 1.0 &&
      (sample.bandwidthLimited ||
        sample.lossRate >= 0.015 ||
        sample.retransmitRate >= 0.03 ||
        sample.jitterMs >= 32 ||
        sample.rttMs >= 170 ||
        cappedBy === 'encoder-load' ||
        connectionQuality === ConnectionQuality.Poor);

    const unhealthy = realPacketLoss;

    const healthy =
      sample.lossRate < 0.008 &&
      sample.jitterMs < 22 &&
      sample.rttMs < 180 &&
      sample.retransmitRate < 0.02 &&
      !sample.bandwidthLimited &&
      cappedBy !== 'encoder-load' &&
      connectionQuality !== ConnectionQuality.Poor;

    if (unhealthy) {
      this.unhealthyStreak += 1;
      this.healthyStreak = 0;

      if (severeLoss || this.unhealthyStreak >= 2) {
        const stepFactor = severeLoss ? 0.85 : 0.92;
        const candidate = Math.max(this.minScale, this.scale * stepFactor);
        this.unhealthyStreak = 0;
        if (Math.abs(candidate - this.scale) >= 0.01) {
          this.scale = Number(candidate.toFixed(3));
          this.lastDecreaseAt = now;
          return { nextScale: this.scale, changed: true };
        }
      }
      return { nextScale: this.scale, changed: false };
    }

    if (boostedCongestionOrLoad) {
      this.unhealthyStreak = 0;
      this.healthyStreak = 0;
      const retreated = Math.max(1.0, this.scale * 0.85);
      if (Math.abs(retreated - this.scale) >= 0.01) {
        this.scale = Number(retreated.toFixed(3));
        this.lastDecreaseAt = now;
        return { nextScale: this.scale, changed: true };
      }
      return { nextScale: this.scale, changed: false };
    }

    this.unhealthyStreak = 0;

    // If user switched to Economic/lower custom cap or upload headroom dropped below active boost:
    if (this.scale > maxAllowedScale + 0.02) {
      this.healthyStreak = 0;
      const floorClamp = this.blackBoostConfig.mode === 'custom' ? 0.35 : 1.0;
      const clamped = Math.max(floorClamp, maxAllowedScale);
      if (Math.abs(clamped - this.scale) >= 0.01) {
        this.scale = Number(clamped.toFixed(3));
        return { nextScale: this.scale, changed: true };
      }
      return { nextScale: this.scale, changed: false };
    }

    const effectiveTargetMax =
      this.blackBoostConfig.mode === 'custom'
        ? maxAllowedScale
        : Math.max(this.baseMaxScale, maxAllowedScale);

    if (healthy && this.scale < effectiveTargetMax) {
      const recoveryCooldown = this.scale < 1.0 ? 8_000 : 4_000;
      const cooldownElapsed = now - this.lastDecreaseAt >= recoveryCooldown;
      if (cooldownElapsed) {
        this.healthyStreak += 1;
        if (this.healthyStreak >= 2) {
          this.healthyStreak = 0;
          const stepDelta = this.scale < 1.0 ? 0.1 : 0.14;
          const next = Math.min(effectiveTargetMax, this.scale + stepDelta);
          if (Math.abs(next - this.scale) >= 0.01) {
            this.scale = Number(next.toFixed(3));
            return { nextScale: this.scale, changed: true };
          }
        }
      }
    } else if (!healthy) {
      this.healthyStreak = 0;
    }

    return { nextScale: this.scale, changed: false };
  }

  /**
   * Transport-agnostic Black Boost evaluation for WebRTC P2P and BLACK ENGINE Native
   * (where media does not flow through a LiveKit LocalVideoTrack).
   * Returns the exact unified scale, target bitrate in bps/Mbps, telemetry, and any advisory warning.
   */
  evaluateExternalTransport(input: {
    transport: 'p2p' | 'native' | 'livekit';
    actualBitrateBps: number | null;
    availableOutgoingBitrateBps: number | null;
    rttMs: number | null;
    jitterMs: number | null;
    lossRate: number | null;
    retransmitRate?: number | null;
    bandwidthLimited: boolean;
    encodeTimeMs: number | null;
    targetFps: StreamFps;
    bottleneck: OriginBottleneck;
    connectionQuality?: ConnectionQuality;
    now?: number;
  }): {
    scale: number;
    changed: boolean;
    effectiveTargetBitrateBps: number;
    effectiveTargetMbps: number;
    telemetry: BlackBoostTelemetry;
    advisoryWarning: string | null;
  } {
    this.lastTransport = input.transport;
    const loss = Math.max(0, input.lossRate ?? 0);
    const jitter = Math.max(0, input.jitterMs ?? 0);
    const rtt = Math.max(0, input.rttMs ?? 0);
    const inferredQuality =
      input.connectionQuality ??
      (loss >= 0.04 || rtt >= 260
        ? ConnectionQuality.Poor
        : loss >= 0.015 || rtt >= 140 || jitter >= 30
          ? ConnectionQuality.Good
          : ConnectionQuality.Excellent);

    const sample: NetworkMetricsSample = {
      lossRate: loss,
      retransmitRate: Math.max(0, input.retransmitRate ?? 0),
      jitterMs: jitter,
      rttMs: rtt,
      bandwidthLimited: input.bandwidthLimited,
      bitrateBps: input.actualBitrateBps ?? 0,
      targetBitrateBps: Math.round(this.baseMaxBitrate * this.scale),
      availableOutgoingBitrateBps: input.availableOutgoingBitrateBps,
      encodeTimeMs: input.encodeTimeMs,
      targetFps: input.targetFps,
      bottleneck: input.bottleneck,
    };

    const res = this.evaluateSample(sample, inferredQuality, input.now ?? Date.now());
    const telemetry = this.getBlackBoostTelemetry();
    const effectiveTargetBitrateBps = telemetry.effectiveTargetBitrateBps;
    const effectiveTargetMbps = Number(
      Math.max(1.5, Math.min(this.maxCustomBitrateMbps, effectiveTargetBitrateBps / 1_000_000)).toFixed(2),
    );
    return {
      scale: res.nextScale,
      changed: res.changed,
      effectiveTargetBitrateBps,
      effectiveTargetMbps,
      telemetry,
      advisoryWarning: telemetry.advisoryWarning ?? null,
    };
  }

  async step(
    localTrack: LocalVideoTrack | null,
    connectionQuality: ConnectionQuality,
    isLocked?: () => boolean,
    extraContext?: {
      targetFps?: StreamFps;
      bottleneck?: OriginBottleneck;
      encodeFps?: number | null;
    },
  ): Promise<BitrateAdjustmentResult> {
    if (isLocked?.()) {
      return {
        scale: this.scale,
        changed: false,
        appliedMaxBitrate: null,
        sample: null,
      };
    }

    const sender = localTrack?.sender;
    if (!sender || typeof sender.getStats !== 'function') {
      return {
        scale: this.scale,
        changed: false,
        appliedMaxBitrate: null,
        sample: null,
      };
    }

    const report = await sender.getStats();
    let packetsSent = 0;
    let packetsLost = 0;
    let retransmitted = 0;
    let bytesSent = 0;
    let maxJitterSec = 0;
    let maxRttSec = 0;
    let bandwidthLimited = false;
    let primaryTargetBitrate: number | null = null;
    let maxTimestamp = 0;
    let highestHeight = -1;
    let selectedPairId: string | null = null;
    let availableOutgoingBitrateBps: number | null = null;
    let encodeTimeMs: number | null = null;

    const remoteInbounds = new Map<
      string,
      { packetsLost?: number; jitter?: number; roundTripTime?: number }
    >();
    const candidatePairs = new Map<
      string,
      { nominated?: boolean; state?: string; availableOutgoingBitrate?: number }
    >();

    report.forEach((stat) => {
      if (stat.type === 'remote-inbound-rtp') {
        const ri = stat as unknown as {
          id: string;
          kind?: string;
          packetsLost?: number;
          jitter?: number;
          roundTripTime?: number;
        };
        if (!ri.kind || ri.kind === 'video') {
          remoteInbounds.set(ri.id, ri);
        }
      } else if (stat.type === 'transport') {
        const tr = stat as unknown as { selectedCandidatePairId?: string };
        if (tr.selectedCandidatePairId) {
          selectedPairId = tr.selectedCandidatePairId;
        }
      } else if (stat.type === 'candidate-pair') {
        const cp = stat as unknown as {
          id: string;
          nominated?: boolean;
          state?: string;
          availableOutgoingBitrate?: number;
        };
        if (cp.nominated || cp.state === 'succeeded') {
          candidatePairs.set(cp.id, cp);
        }
      }
    });

    if (selectedPairId && candidatePairs.has(selectedPairId)) {
      const bwe = candidatePairs.get(selectedPairId)?.availableOutgoingBitrate;
      if (typeof bwe === 'number' && Number.isFinite(bwe) && bwe > 0) {
        availableOutgoingBitrateBps = Math.round(bwe);
      }
    } else {
      for (const cp of candidatePairs.values()) {
        if (
          typeof cp.availableOutgoingBitrate === 'number' &&
          Number.isFinite(cp.availableOutgoingBitrate) &&
          cp.availableOutgoingBitrate > 0
        ) {
          availableOutgoingBitrateBps = Math.round(cp.availableOutgoingBitrate);
          break;
        }
      }
    }

    const activeOutbounds: Array<
      RTCOutboundRtpStreamStats & {
        kind?: string;
        mediaType?: string;
        rid?: string;
        retransmittedPacketsSent?: number;
        targetBitrate?: number;
        qualityLimitationReason?: string;
        remoteId?: string;
        frameHeight?: number;
        framesEncoded?: number;
        totalEncodeTime?: number;
        active?: boolean;
      }
    > = [];

    report.forEach((stat) => {
      if (stat.type === 'outbound-rtp') {
        const ob = stat as unknown as RTCOutboundRtpStreamStats & {
          kind?: string;
          mediaType?: string;
          rid?: string;
          retransmittedPacketsSent?: number;
          targetBitrate?: number;
          qualityLimitationReason?: string;
          remoteId?: string;
          frameHeight?: number;
          framesEncoded?: number;
          totalEncodeTime?: number;
          active?: boolean;
        };
        if (ob.kind !== 'video' && ob.mediaType !== 'video') return;
        if (ob.active === false) return;
        if ((ob.packetsSent ?? 0) === 0 && (ob.bytesSent ?? 0) === 0) return;
        activeOutbounds.push(ob);
      }
    });

    const senderHasTopRidF =
      sender
        .getParameters?.()
        ?.encodings?.some((enc) => enc.rid === 'f' && enc.active !== false) ??
      false;

    const ridRank = (rid?: string) =>
      rid === 'f' ? 3 : rid === 'h' ? 2 : rid === 'q' ? 1 : 0;
    let bestOutboundRank = -1;

    for (const ob of activeOutbounds) {
      packetsSent += ob.packetsSent ?? 0;
      retransmitted += ob.retransmittedPacketsSent ?? 0;
      bytesSent += ob.bytesSent ?? 0;
      if (ob.timestamp > maxTimestamp) maxTimestamp = ob.timestamp;

      const currentRank = ridRank(ob.rid);
      const obHeight = typeof ob.frameHeight === 'number' ? ob.frameHeight : 0;
      const isBetterStream =
        currentRank > bestOutboundRank ||
        (currentRank === bestOutboundRank && obHeight >= highestHeight);

      if (isBetterStream) {
        bestOutboundRank = currentRank;
        highestHeight = obHeight;
        // If 'f' is active on the sender but only 'q'/'h' reported so far, don't
        // miscompare a lower layer's targetBitrate against the top-tier baseMaxBitrate.
        const isTopLayerCandidate =
          !senderHasTopRidF || ob.rid === 'f' || obHeight >= 900;
        if (isTopLayerCandidate && typeof ob.targetBitrate === 'number') {
          primaryTargetBitrate = ob.targetBitrate;
        } else if (!isTopLayerCandidate) {
          primaryTargetBitrate = null;
        }
        bandwidthLimited = ob.qualityLimitationReason === 'bandwidth';
        if (
          typeof ob.totalEncodeTime === 'number' &&
          typeof ob.framesEncoded === 'number' &&
          ob.framesEncoded > 0
        ) {
          encodeTimeMs = Number(
            ((ob.totalEncodeTime / ob.framesEncoded) * 1000).toFixed(1),
          );
        }
      }

      if (ob.remoteId) {
        const ri = remoteInbounds.get(ob.remoteId);
        if (ri) {
          packetsLost += Math.max(0, ri.packetsLost ?? 0);
          if (typeof ri.jitter === 'number' && ri.jitter > maxJitterSec) {
            maxJitterSec = ri.jitter;
          }
          if (
            typeof ri.roundTripTime === 'number' &&
            ri.roundTripTime > maxRttSec
          ) {
            maxRttSec = ri.roundTripTime;
          }
        }
      }
    }

    if (maxTimestamp === 0) {
      return {
        scale: this.scale,
        changed: false,
        appliedMaxBitrate: null,
        sample: null,
      };
    }

    let lossRate = 0;
    let retransmitRate = 0;
    let bitrateBps: number | null = null;

    if (this.prev && maxTimestamp > this.prev.timestamp) {
      const dtSec = (maxTimestamp - this.prev.timestamp) / 1000;
      const dSent = Math.max(0, packetsSent - this.prev.packetsSent);
      const dLost = Math.max(0, packetsLost - this.prev.packetsLost);
      const dRetx = Math.max(
        0,
        retransmitted - this.prev.retransmittedPacketsSent,
      );
      if (dSent + dLost > 0) {
        lossRate = dLost / (dSent + dLost);
      }
      if (dSent > 0) {
        retransmitRate = dRetx / dSent;
      }
      if (
        dtSec > 0.2 &&
        typeof this.prev.bytesSent === 'number' &&
        bytesSent >= this.prev.bytesSent
      ) {
        bitrateBps = Math.round(((bytesSent - this.prev.bytesSent) * 8) / dtSec);
      }
    }

    const firstSample = this.prev === null;
    this.prev = {
      packetsSent,
      packetsLost,
      retransmittedPacketsSent: retransmitted,
      bytesSent,
      timestamp: maxTimestamp,
    };

    const sample: NetworkMetricsSample = {
      lossRate,
      retransmitRate,
      jitterMs: maxJitterSec * 1000,
      rttMs: maxRttSec * 1000,
      bandwidthLimited,
      targetBitrateBps: primaryTargetBitrate,
      availableOutgoingBitrateBps,
      bitrateBps,
      encodeTimeMs,
      encodeFps: extraContext?.encodeFps ?? null,
      targetFps: extraContext?.targetFps ?? this.fps,
      bottleneck: extraContext?.bottleneck ?? 'none',
    };

    if (firstSample) {
      return {
        scale: this.scale,
        changed: false,
        appliedMaxBitrate: null,
        sample,
      };
    }

    const { nextScale, changed } = this.evaluateSample(sample, connectionQuality);
    let appliedMaxBitrate: number | null = null;

    const scaleDelta = Math.abs(nextScale - this.lastAppliedScale);
    const hitsBounds =
      (nextScale === this.minScale && this.lastAppliedScale > this.minScale) ||
      (nextScale <= 1.0 && this.lastAppliedScale > 1.0);

    if (changed && !isLocked?.() && (scaleDelta >= 0.05 || hitsBounds)) {
      const updateResult = await runSerializedSenderUpdate(
        localTrack,
        async (lockedSender) => {
          if (isLocked?.()) return null;
          const senderParams = lockedSender.getParameters();
          if (!senderParams.encodings || senderParams.encodings.length === 0) {
            return null;
          }
          const prevScale = this.lastAppliedScale || 1;
          let topBitrate: number | null = null;
          senderParams.encodings.forEach((enc, idx) => {
            const key = enc.rid || String(idx);
            if (
              !this.baseBitrateByEncoding.has(key) &&
              typeof enc.maxBitrate === 'number' &&
              enc.maxBitrate > 0
            ) {
              const baseline =
                this.lastAppliedScale === 1
                  ? enc.maxBitrate
                  : Math.round(enc.maxBitrate / prevScale);
              this.baseBitrateByEncoding.set(
                key,
                enc.active === false ? enc.maxBitrate : baseline,
              );
            }
            if (enc.active === false) return;
            const originalLayerBitrate =
              this.baseBitrateByEncoding.get(key) ?? enc.maxBitrate;
            if (
              typeof originalLayerBitrate === 'number' &&
              originalLayerBitrate > 0
            ) {
              const isTopEnc =
                enc.rid === 'f' || idx === senderParams.encodings.length - 1;
              // Keep lower simulcast layers at <= 1.0x so Black Boost only elevates the top layer
              const effectiveLayerScale = isTopEnc
                ? nextScale
                : Math.min(1.0, nextScale);
              const nextLayerBitrate = Math.max(
                180_000,
                Math.round(originalLayerBitrate * effectiveLayerScale),
              );
              enc.maxBitrate = nextLayerBitrate;
              if (isTopEnc || topBitrate === null) {
                topBitrate = nextLayerBitrate;
              }
            }
          });
          await lockedSender.setParameters(senderParams);
          this.lastAppliedScale = nextScale;
          return topBitrate;
        },
        { retries: 1 },
      );

      if (updateResult.ok) {
        appliedMaxBitrate = updateResult.value;
      }
    }

    return {
      scale: this.scale,
      changed,
      appliedMaxBitrate,
      sample,
    };
  }
}

export interface ViewerInboundSample {
  lossRate: number;
  jitterMs: number;
  frameDropRatio: number;
  freezeDelta: number;
  jitterBufferMs: number | null;
}

export interface ViewerAdaptationDecision {
  targetQuality: VideoQuality;
  targetFpsCap: 0 | 30;
  targetPlayoutDelaySec: number;
  qualityChanged: boolean;
  fpsChanged: boolean;
  playoutChanged: boolean;
}

/**
 * Independent per-viewer adaptive quality & low-latency playout controller.
 * Active only when viewer selects 'Automático' for quality/FPS; never overrides manual picks
 * and never alters broadcaster or other viewers' settings.
 */
export class ViewerAdaptiveController {
  private currentQuality: VideoQuality = VideoQuality.HIGH;
  private currentFpsCap: 0 | 30 = 0;
  private currentPlayoutDelaySec = 0.04;
  private unhealthyStreak = 0;
  private severeFpsStreak = 0;
  private firstSevereFpsAt = 0;
  private healthyStreak = 0;
  private lastDowngradeAt = 0;

  private prevStats: {
    packetsReceived: number;
    packetsLost: number;
    framesDecoded: number;
    framesDropped: number;
    freezeCount: number;
    jitterBufferDelay: number;
    jitterBufferEmittedCount: number;
    timestamp: number;
  } | null = null;

  getCurrentTier(): VideoQuality {
    return this.currentQuality;
  }

  getCurrentFpsCap(): 0 | 30 {
    return this.currentFpsCap;
  }

  getCurrentPlayoutDelay(): number {
    return this.currentPlayoutDelaySec;
  }

  resetManualOverride(quality: VideoQuality, fpsCap: 0 | 30): void {
    this.currentQuality = quality;
    this.currentFpsCap = fpsCap;
    this.unhealthyStreak = 0;
    this.severeFpsStreak = 0;
    this.firstSevereFpsAt = 0;
    this.healthyStreak = 0;
  }

  evaluateInbound(params: {
    sample: ViewerInboundSample;
    autoQualityEnabled: boolean;
    autoFpsEnabled: boolean;
    connectionQuality: ConnectionQuality;
    now?: number;
  }): ViewerAdaptationDecision {
    const {
      sample,
      autoQualityEnabled,
      autoFpsEnabled,
      connectionQuality,
      now = Date.now(),
    } = params;

    // 1. Dynamic low-latency playout delay (synced for both video & audio)
    let targetPlayoutDelaySec = 0.04; // 40ms low-latency baseline
    if (
      sample.freezeDelta > 0 ||
      sample.lossRate >= 0.02 ||
      sample.jitterMs >= 38 ||
      connectionQuality === ConnectionQuality.Poor
    ) {
      targetPlayoutDelaySec = 0.14; // 140ms cushion to absorb spikes without freezing
    } else if (sample.lossRate >= 0.005 || sample.jitterMs >= 18) {
      targetPlayoutDelaySec = 0.08; // 80ms balanced low-latency
    }

    const playoutChanged =
      Math.abs(targetPlayoutDelaySec - this.currentPlayoutDelaySec) >= 0.02;
    if (playoutChanged) {
      this.currentPlayoutDelaySec = targetPlayoutDelaySec;
    }

    let qualityChanged = false;
    let fpsChanged = false;

    if (!autoQualityEnabled && !autoFpsEnabled) {
      return {
        targetQuality: this.currentQuality,
        targetFpsCap: this.currentFpsCap,
        targetPlayoutDelaySec: this.currentPlayoutDelaySec,
        qualityChanged: false,
        fpsChanged: false,
        playoutChanged,
      };
    }

    const severeProblem =
      sample.freezeDelta > 0 ||
      sample.lossRate >= 0.05 ||
      sample.frameDropRatio >= 0.14 ||
      connectionQuality === ConnectionQuality.Poor;

    const unhealthy =
      severeProblem ||
      sample.lossRate >= 0.025 ||
      sample.jitterMs >= 40 ||
      sample.frameDropRatio >= 0.08;

    const healthy =
      sample.freezeDelta === 0 &&
      sample.lossRate < 0.005 &&
      sample.jitterMs < 20 &&
      sample.frameDropRatio < 0.02 &&
      connectionQuality !== ConnectionQuality.Poor;

    if (severeProblem) {
      if (this.severeFpsStreak === 0) {
        this.firstSevereFpsAt = now;
      }
      this.severeFpsStreak += 1;
    } else {
      this.severeFpsStreak = 0;
      this.firstSevereFpsAt = 0;
    }

    if (unhealthy) {
      this.unhealthyStreak += 1;
      this.healthyStreak = 0;

      if (severeProblem || this.unhealthyStreak >= 2) {
        this.unhealthyStreak = 0;

        if (autoQualityEnabled && this.currentQuality === VideoQuality.HIGH) {
          this.currentQuality = VideoQuality.MEDIUM;
          this.lastDowngradeAt = now;
          qualityChanged = true;
        } else if (
          autoQualityEnabled &&
          this.currentQuality === VideoQuality.MEDIUM
        ) {
          this.currentQuality = VideoQuality.LOW;
          this.lastDowngradeAt = now;
          qualityChanged = true;
        } else if (
          autoFpsEnabled &&
          this.currentFpsCap === 0 &&
          this.severeFpsStreak >= 4 &&
          now - this.firstSevereFpsAt >= 6_000
        ) {
          this.currentFpsCap = 30;
          this.severeFpsStreak = 0;
          this.firstSevereFpsAt = 0;
          this.lastDowngradeAt = now;
          fpsChanged = true;
        }
      }
    } else {
      this.unhealthyStreak = 0;

      if (healthy) {
        const cooldownElapsed = now - this.lastDowngradeAt >= 12_000;
        if (cooldownElapsed) {
          this.healthyStreak += 1;
          if (this.healthyStreak >= 4) {
            this.healthyStreak = 0;
            if (autoFpsEnabled && this.currentFpsCap === 30) {
              this.currentFpsCap = 0;
              fpsChanged = true;
            } else if (
              autoQualityEnabled &&
              this.currentQuality === VideoQuality.LOW
            ) {
              this.currentQuality = VideoQuality.MEDIUM;
              qualityChanged = true;
            } else if (
              autoQualityEnabled &&
              this.currentQuality === VideoQuality.MEDIUM
            ) {
              this.currentQuality = VideoQuality.HIGH;
              qualityChanged = true;
            }
          }
        }
      } else {
        this.healthyStreak = 0;
      }
    }

    return {
      targetQuality: this.currentQuality,
      targetFpsCap: this.currentFpsCap,
      targetPlayoutDelaySec: this.currentPlayoutDelaySec,
      qualityChanged,
      fpsChanged,
      playoutChanged,
    };
  }

  ingestStatsReport(params: {
    report: RTCStatsReport;
    publication: RemoteTrackPublication | null;
    videoTrack: RemoteTrack | null;
    audioTrack: RemoteTrack | null;
    autoQualityEnabled: boolean;
    autoFpsEnabled: boolean;
    connectionQuality: ConnectionQuality;
  }): {
    decision: ViewerAdaptationDecision | null;
    sample: ViewerInboundSample | null;
  } {
    const {
      report,
      publication,
      videoTrack,
      audioTrack,
      autoQualityEnabled,
      autoFpsEnabled,
      connectionQuality,
    } = params;

    let inboundVideo:
      | (RTCInboundRtpStreamStats & {
          framesDecoded?: number;
          framesDropped?: number;
          freezeCount?: number;
          jitterBufferDelay?: number;
          jitterBufferEmittedCount?: number;
        })
      | null = null;

    report.forEach((stat) => {
      if (stat.type === 'inbound-rtp' && (stat as { kind?: string }).kind === 'video') {
        inboundVideo = stat as RTCInboundRtpStreamStats & {
          framesDecoded?: number;
          framesDropped?: number;
          freezeCount?: number;
          jitterBufferDelay?: number;
          jitterBufferEmittedCount?: number;
        };
      }
    });

    if (!inboundVideo) {
      return { decision: null, sample: null };
    }

    const v = inboundVideo as RTCInboundRtpStreamStats & {
      packetsReceived?: number;
      packetsLost?: number;
      jitter?: number;
      framesDecoded?: number;
      framesDropped?: number;
      freezeCount?: number;
      jitterBufferDelay?: number;
      jitterBufferEmittedCount?: number;
      timestamp: number;
    };

    const packetsReceived = v.packetsReceived ?? 0;
    const packetsLost = Math.max(0, v.packetsLost ?? 0);
    const framesDecoded = v.framesDecoded ?? 0;
    const framesDropped = v.framesDropped ?? 0;
    const freezeCount = v.freezeCount ?? 0;
    const jbDelay = v.jitterBufferDelay ?? 0;
    const jbEmitted = v.jitterBufferEmittedCount ?? 0;

    let lossRate = 0;
    let frameDropRatio = 0;
    let freezeDelta = 0;
    let jitterBufferMs: number | null = null;

    const firstSample = this.prevStats === null;
    if (this.prevStats && v.timestamp > this.prevStats.timestamp) {
      const dRecv = Math.max(0, packetsReceived - this.prevStats.packetsReceived);
      const dLost = Math.max(0, packetsLost - this.prevStats.packetsLost);
      if (dRecv + dLost > 0) {
        lossRate = dLost / (dRecv + dLost);
      }

      const dDecoded = Math.max(0, framesDecoded - this.prevStats.framesDecoded);
      const dDropped = Math.max(0, framesDropped - this.prevStats.framesDropped);
      if (dDecoded + dDropped > 0) {
        frameDropRatio = dDropped / (dDecoded + dDropped);
      }

      freezeDelta = Math.max(0, freezeCount - this.prevStats.freezeCount);

      const dJbDelay = Math.max(0, jbDelay - this.prevStats.jitterBufferDelay);
      const dJbEmitted = Math.max(
        0,
        jbEmitted - this.prevStats.jitterBufferEmittedCount,
      );
      if (dJbEmitted > 0) {
        jitterBufferMs = Math.round((dJbDelay / dJbEmitted) * 1000);
      }
    }

    this.prevStats = {
      packetsReceived,
      packetsLost,
      framesDecoded,
      framesDropped,
      freezeCount,
      jitterBufferDelay: jbDelay,
      jitterBufferEmittedCount: jbEmitted,
      timestamp: v.timestamp,
    };

    const sample: ViewerInboundSample = {
      lossRate,
      jitterMs: (v.jitter ?? 0) * 1000,
      frameDropRatio,
      freezeDelta,
      jitterBufferMs,
    };

    if (firstSample) {
      return { decision: null, sample };
    }

    const decision = this.evaluateInbound({
      sample,
      autoQualityEnabled,
      autoFpsEnabled,
      connectionQuality,
    });

    if (publication && publication.isSubscribed) {
      if (autoQualityEnabled && decision.qualityChanged) {
        publication.setVideoQuality(decision.targetQuality);
      }
      if (autoFpsEnabled && decision.fpsChanged) {
        publication.setVideoFPS(decision.targetFpsCap);
      }
    }

    if (decision.playoutChanged) {
      applySyncPlayoutDelay(videoTrack, audioTrack, decision.targetPlayoutDelaySec);
    }

    return { decision, sample };
  }
}

export function applySyncPlayoutDelay(
  videoTrack: RemoteTrack | null,
  audioTrack: RemoteTrack | null,
  delayInSeconds: number,
): void {
  try {
    if (videoTrack && typeof videoTrack.setPlayoutDelay === 'function') {
      videoTrack.setPlayoutDelay(delayInSeconds);
    }
  } catch {
    // Ignore unsupported playoutDelayHint
  }
  try {
    if (audioTrack && typeof audioTrack.setPlayoutDelay === 'function') {
      audioTrack.setPlayoutDelay(delayInSeconds);
    }
  } catch {
    // Ignore unsupported playoutDelayHint
  }
}

export type PerformanceProtectionEvent =
  | 'initial'
  | 'disabled-extra-layers'
  | 'step-down'
  | 'step-up'
  | 'enabled-extra-layers'
  | 'toggled-off'
  | 'toggled-on'
  | 'reset';

export interface PerformanceProtectionState {
  enabled: boolean;
  scaleStep: PerformanceProtectionStep;
  extraLayersDisabled: boolean;
  sentWidth: number;
  sentHeight: number;
  lastReason: string;
  lastEvent: PerformanceProtectionEvent;
  lastChangeAt: number;
  stressStreak: number;
  healthyStreak: number;
}

export interface PerformanceProtectionEvaluation {
  changed: boolean;
  needsSenderUpdate: boolean;
  restoreExtraLayers: boolean;
  state: PerformanceProtectionState;
}

export const PERFORMANCE_PROTECTION_REDUCE_SAMPLES = 4;
export const PERFORMANCE_PROTECTION_RECOVER_SAMPLES = 15;
export const PERFORMANCE_PROTECTION_COOLDOWN_MS = 20_000;
export const PERFORMANCE_PROTECTION_MIN_HEIGHT = 540;

/**
 * Stress-only broadcaster performance protection.
 * Under healthy conditions it never interferes with resolution or simulcast layers.
 * Under sustained encoder stress (4 samples with encodeTimeMs > 18 and encodeFps < 0.8 * targetFps),
 * disables extra simulcast layers first, then steps sent resolution down (1.0 -> 1.5 -> 2.0, >= 540p)
 * via RTCRtpSender.setParameters without touching capture constraints or republishing tracks.
 */
export class BroadcasterPerformanceProtectionController {
  private enabled = true;
  private scaleStep: PerformanceProtectionStep = 1;
  private extraLayersDisabled = false;
  private stressStreak = 0;
  private healthyStreak = 0;
  private lastChangeAt = 0;
  private lastEvent: PerformanceProtectionEvent = 'initial';
  private lastReason = 'Monitorando em espera (condições saudáveis)';

  isEnabled(): boolean {
    return this.enabled;
  }

  getScaleStep(): PerformanceProtectionStep {
    return this.scaleStep;
  }

  areExtraLayersDisabled(): boolean {
    return this.extraLayersDisabled;
  }

  private resolveTargetSentDimensions(params: {
    targetQuality: StreamQuality;
    nativeWidth: number | null;
    nativeHeight: number | null;
    step?: PerformanceProtectionStep;
  }): { baseWidth: number; baseHeight: number; sentWidth: number; sentHeight: number } {
    const {
      targetQuality,
      nativeWidth,
      nativeHeight,
      step = this.scaleStep,
    } = params;
    const preset = QUALITY_PRESETS[targetQuality];
    const safeNativeW =
      typeof nativeWidth === 'number' &&
      Number.isFinite(nativeWidth) &&
      nativeWidth > 0
        ? Math.round(nativeWidth)
        : null;
    const safeNativeH =
      typeof nativeHeight === 'number' &&
      Number.isFinite(nativeHeight) &&
      nativeHeight > 0
        ? Math.round(nativeHeight)
        : null;

    const baseWidth = safeNativeW ? Math.min(safeNativeW, preset.width) : preset.width;
    const baseHeight = safeNativeH ? Math.min(safeNativeH, preset.height) : preset.height;
    return {
      baseWidth,
      baseHeight,
      sentWidth: Math.max(1, Math.round(baseWidth / step)),
      sentHeight: Math.max(1, Math.round(baseHeight / step)),
    };
  }

  getState(params: {
    targetQuality: StreamQuality;
    nativeWidth: number | null;
    nativeHeight: number | null;
  }): PerformanceProtectionState {
    const dims = this.resolveTargetSentDimensions(params);
    return {
      enabled: this.enabled,
      scaleStep: this.scaleStep,
      extraLayersDisabled: this.extraLayersDisabled,
      sentWidth: dims.sentWidth,
      sentHeight: dims.sentHeight,
      lastReason: this.lastReason,
      lastEvent: this.lastEvent,
      lastChangeAt: this.lastChangeAt,
      stressStreak: this.stressStreak,
      healthyStreak: this.healthyStreak,
    };
  }

  setEnabled(
    nextEnabled: boolean,
    params: {
      targetQuality: StreamQuality;
      nativeWidth: number | null;
      nativeHeight: number | null;
      now?: number;
    },
  ): PerformanceProtectionEvaluation {
    const now = params.now ?? Date.now();
    if (this.enabled === nextEnabled) {
      return {
        changed: false,
        needsSenderUpdate: false,
        restoreExtraLayers: false,
        state: this.getState(params),
      };
    }

    const hadReduction = this.scaleStep !== 1 || this.extraLayersDisabled;
    const hadExtraDisabled = this.extraLayersDisabled;
    this.enabled = nextEnabled;
    this.stressStreak = 0;
    this.healthyStreak = 0;
    this.lastChangeAt = now;

    if (!nextEnabled) {
      this.scaleStep = 1;
      this.extraLayersDisabled = false;
      this.lastEvent = 'toggled-off';
      this.lastReason = 'Proteção desativada manualmente pelo transmissor';
      return {
        changed: true,
        needsSenderUpdate: hadReduction,
        restoreExtraLayers: hadExtraDisabled,
        state: this.getState(params),
      };
    }

    this.lastEvent = 'toggled-on';
    this.lastReason = 'Proteção ativada manualmente pelo transmissor';
    return {
      changed: true,
      needsSenderUpdate: false,
      restoreExtraLayers: false,
      state: this.getState(params),
    };
  }

  resetForNewStreamConfig(
    params: {
      targetQuality: StreamQuality;
      nativeWidth: number | null;
      nativeHeight: number | null;
      now?: number;
    },
  ): PerformanceProtectionState {
    this.scaleStep = 1;
    this.extraLayersDisabled = false;
    this.stressStreak = 0;
    this.healthyStreak = 0;
    this.lastChangeAt = params.now ?? 0;
    this.lastEvent = 'reset';
    this.lastReason = this.enabled
      ? 'Reiniciada para nova configuração de transmissão'
      : 'Proteção desativada manualmente pelo transmissor';
    return this.getState(params);
  }

  evaluate(params: {
    diagnostics: LiveEncoderDiagnostics;
    targetQuality: StreamQuality;
    targetFps: StreamFps;
    nativeWidth: number | null;
    nativeHeight: number | null;
    hasSimulcastLayers: boolean;
    hasActiveExtraLayers: boolean;
    deferDuringCodecProbe?: boolean;
    /** True when SimulcastEncoderAdapter has fallen back partially to CPU/OpenH264 */
    isMixedSimulcast?: boolean;
    /** Opt-in fast extra-layer shedding on constrained 6 GB NVENC targets (keeps 1080p top layer) */
    fastShedExtraLayersOnContention?: boolean;
    now?: number;
  }): PerformanceProtectionEvaluation {
    const {
      diagnostics,
      targetQuality,
      targetFps,
      nativeWidth,
      nativeHeight,
      hasSimulcastLayers,
      hasActiveExtraLayers,
      deferDuringCodecProbe = false,
      isMixedSimulcast = false,
      fastShedExtraLayersOnContention = false,
      now = Date.now(),
    } = params;

    if (!this.enabled || deferDuringCodecProbe) {
      return {
        changed: false,
        needsSenderUpdate: false,
        restoreExtraLayers: false,
        state: this.getState({ targetQuality, nativeWidth, nativeHeight }),
      };
    }

    const encodeTimeMs = diagnostics.encodeTimeMs;
    const encodeFps = diagnostics.encodeFps;
    const mediaSourceFps = diagnostics.mediaSourceFps;

    const fpsWithinHealthyTarget =
      encodeFps !== null && encodeFps >= 0.9 * targetFps;

    // Frame-budget-aware threshold: 18 ms at 60 FPS (preserved), 26 ms at 30 FPS, 11.5 ms at 90/120 FPS
    const stressEncodeTimeThresholdMs =
      targetFps <= 30 ? 26 : targetFps >= 90 ? 11.5 : 18;
    const healthyEncodeTimeThresholdMs =
      targetFps <= 30 ? 16 : targetFps >= 90 ? 7.5 : 10;

    // Never reduce when the bottleneck is capture (low mediaSourceFps while encoder keeps up or encodeTimeMs is low)
    const isCaptureBottleneck =
      !isMixedSimulcast &&
      (diagnostics.bottleneck === 'capture' ||
        (mediaSourceFps !== null &&
          mediaSourceFps > 0 &&
          mediaSourceFps < 0.8 * targetFps &&
          ((encodeTimeMs !== null && encodeTimeMs <= stressEncodeTimeThresholdMs) ||
            (encodeFps !== null && encodeFps >= mediaSourceFps * 0.85))));

    // Targeted fast extra-layer shed ONLY: frees NVENC sessions & 2-3 Mbps simulcast overhead
    // for the Full HD top layer WITHOUT ever downscaling resolution (scaleStep stays 1).
    const shouldFastShedExtraLayers = Boolean(
      hasSimulcastLayers &&
        !this.extraLayersDisabled &&
        hasActiveExtraLayers &&
        (isMixedSimulcast ||
          (fastShedExtraLayersOnContention &&
            encodeFps !== null &&
            encodeFps > 0 &&
            encodeFps < 0.65 * targetFps &&
            (diagnostics.qualityLimitationReason === 'cpu' ||
              (encodeTimeMs !== null && encodeTimeMs > 14) ||
              (diagnostics.txHeight !== null &&
                diagnostics.sourceHeight !== null &&
                diagnostics.txHeight < diagnostics.sourceHeight * 0.85)))),
    );

    const isStressed =
      shouldFastShedExtraLayers ||
      (!fpsWithinHealthyTarget &&
        !isCaptureBottleneck &&
        encodeTimeMs !== null &&
        encodeTimeMs > stressEncodeTimeThresholdMs &&
        encodeFps !== null &&
        encodeFps > 0 &&
        encodeFps < 0.8 * targetFps);

    const isHealthy =
      !isMixedSimulcast &&
      encodeTimeMs !== null &&
      encodeTimeMs < healthyEncodeTimeThresholdMs &&
      encodeFps !== null &&
      encodeFps >= 0.9 * targetFps;

    const cooldownElapsed =
      this.lastChangeAt === 0 ||
      now - this.lastChangeAt >= PERFORMANCE_PROTECTION_COOLDOWN_MS;

    if (isStressed) {
      this.stressStreak += 1;
      this.healthyStreak = 0;

      const requiredSamples = shouldFastShedExtraLayers
        ? 2
        : PERFORMANCE_PROTECTION_REDUCE_SAMPLES;

      if (this.stressStreak >= requiredSamples && cooldownElapsed) {
        if (
          hasSimulcastLayers &&
          !this.extraLayersDisabled &&
          hasActiveExtraLayers
        ) {
          this.extraLayersDisabled = true;
          this.stressStreak = 0;
          this.lastChangeAt = now;
          this.lastEvent = 'disabled-extra-layers';
          this.lastReason = isMixedSimulcast
            ? 'Simulcast misto (HW + CPU/OpenH264) detectado: camadas simulcast extras desativadas para dedicar NVENC à resolução principal'
            : `Estresse no encoder (${encodeTimeMs !== null ? encodeTimeMs.toFixed(1).replace('.', ',') : '?'} ms/fr · ${encodeFps ?? '?'} FPS): camadas simulcast extras desativadas`;
          return {
            changed: true,
            needsSenderUpdate: true,
            restoreExtraLayers: false,
            state: this.getState({ targetQuality, nativeWidth, nativeHeight }),
          };
        }

        const encodeMsLabel =
          encodeTimeMs !== null
            ? encodeTimeMs.toFixed(1).replace('.', ',')
            : 'N/D';
        const nextStep: PerformanceProtectionStep | null =
          this.scaleStep === 1 ? 1.5 : this.scaleStep === 1.5 ? 2 : null;

        if (nextStep !== null) {
          const nextDims = this.resolveTargetSentDimensions({
            targetQuality,
            nativeWidth,
            nativeHeight,
            step: nextStep,
          });
          if (nextDims.sentHeight >= PERFORMANCE_PROTECTION_MIN_HEIGHT) {
            if (hasSimulcastLayers) {
              this.extraLayersDisabled = true;
            }
            this.scaleStep = nextStep;
            this.stressStreak = 0;
            this.lastChangeAt = now;
            this.lastEvent = 'step-down';
            this.lastReason = `Estresse no encoder (${encodeMsLabel} ms/fr · ${encodeFps ?? 'N/D'} FPS): resolução enviada reduzida para ${nextDims.sentWidth}×${nextDims.sentHeight} (degrau ${nextStep}x)`;
            return {
              changed: true,
              needsSenderUpdate: true,
              restoreExtraLayers: false,
              state: this.getState({ targetQuality, nativeWidth, nativeHeight }),
            };
          }
        }

        if (hasSimulcastLayers && !this.extraLayersDisabled) {
          this.extraLayersDisabled = true;
          this.stressStreak = 0;
          this.lastChangeAt = now;
          this.lastEvent = 'disabled-extra-layers';
          this.lastReason = `Estresse no encoder (${encodeMsLabel} ms/fr · ${encodeFps ?? 'N/D'} FPS): camadas simulcast extras desativadas (piso 540p atingido)`;
          return {
            changed: true,
            needsSenderUpdate: true,
            restoreExtraLayers: false,
            state: this.getState({ targetQuality, nativeWidth, nativeHeight }),
          };
        }
      }

      return {
        changed: false,
        needsSenderUpdate: false,
        restoreExtraLayers: false,
        state: this.getState({ targetQuality, nativeWidth, nativeHeight }),
      };
    }

    this.stressStreak = 0;

    if (isHealthy && (this.scaleStep > 1 || this.extraLayersDisabled)) {
      this.healthyStreak += 1;
      if (
        this.healthyStreak >= PERFORMANCE_PROTECTION_RECOVER_SAMPLES &&
        cooldownElapsed
      ) {
        this.healthyStreak = 0;
        this.lastChangeAt = now;

        if (this.scaleStep === 2) {
          this.scaleStep = 1.5;
          const nextDims = this.resolveTargetSentDimensions({
            targetQuality,
            nativeWidth,
            nativeHeight,
            step: 1.5,
          });
          this.lastEvent = 'step-up';
          this.lastReason = `Desempenho estável (${encodeTimeMs.toFixed(1).replace('.', ',')} ms/fr · ${encodeFps} FPS): resolução aumentada para ${nextDims.sentWidth}×${nextDims.sentHeight} (degrau 1.5x)`;
          return {
            changed: true,
            needsSenderUpdate: true,
            restoreExtraLayers: false,
            state: this.getState({ targetQuality, nativeWidth, nativeHeight }),
          };
        }

        if (this.scaleStep === 1.5) {
          this.scaleStep = 1;
          const nextDims = this.resolveTargetSentDimensions({
            targetQuality,
            nativeWidth,
            nativeHeight,
            step: 1,
          });
          this.lastEvent = 'step-up';
          this.lastReason = `Desempenho estável (${encodeTimeMs.toFixed(1).replace('.', ',')} ms/fr · ${encodeFps} FPS): resolução restaurada para ${nextDims.sentWidth}×${nextDims.sentHeight} (degrau 1x)`;
          return {
            changed: true,
            needsSenderUpdate: true,
            restoreExtraLayers: false,
            state: this.getState({ targetQuality, nativeWidth, nativeHeight }),
          };
        }

        if (this.extraLayersDisabled) {
          this.extraLayersDisabled = false;
          this.lastEvent = 'enabled-extra-layers';
          this.lastReason = `Desempenho estável (${encodeTimeMs.toFixed(1).replace('.', ',')} ms/fr · ${encodeFps} FPS): camadas simulcast extras reativadas`;
          return {
            changed: true,
            needsSenderUpdate: true,
            restoreExtraLayers: true,
            state: this.getState({ targetQuality, nativeWidth, nativeHeight }),
          };
        }
      }
    } else if (!isHealthy) {
      this.healthyStreak = 0;
    }

    return {
      changed: false,
      needsSenderUpdate: false,
      restoreExtraLayers: false,
      state: this.getState({ targetQuality, nativeWidth, nativeHeight }),
    };
  }
}

export interface ShareSourceSwitchRoomAdapter {
  state: ConnectionState;
  localParticipant: {
    getTrackPublication?: (
      source: Track.Source,
    ) => LocalTrackPublication | undefined;
    publishTrack: (
      track: MediaStreamTrack,
      options?: TrackPublishOptions,
    ) => Promise<LocalTrackPublication>;
    unpublishTrack: (
      track: MediaStreamTrack | LocalVideoTrack | LocalAudioTrack,
      stopOnUnpublish?: boolean,
    ) => Promise<LocalTrackPublication | undefined>;
  };
}

export interface SwitchScreenShareSourceResult {
  ok: boolean;
  videoMode: 'replaced' | 'republished' | 'none';
  audioMode:
    | 'replaced'
    | 'republished'
    | 'published'
    | 'unpublished'
    | 'unchanged';
  localVideoTrack: LocalVideoTrack | null;
  localAudioTrack: LocalAudioTrack | null;
  audioBitrateController: AdaptiveAudioBitrateController | null;
  finalCapture: ScreenCaptureResult;
  layerPlan: ScreenShareLayerPlan | null;
  audioWarning: string | null;
  error?: string;
}

export function stopMediaTrackSafely(
  track?: MediaStreamTrack | null,
): void {
  if (!track) return;
  try {
    track.onended = null;
  } catch {
    // ignore
  }
  try {
    track.stop();
  } catch {
    // ignore
  }
}

/**
 * Checks whether an existing LiveKit LocalVideoTrack can be swapped in-place via
 * `replaceTrack()` without SDP renegotiation or re-publishing.
 */
export function isLocalVideoTrackReplaceable(
  room: Pick<ShareSourceSwitchRoomAdapter, 'state' | 'localParticipant'>,
  localVideoTrack: LocalVideoTrack | null,
): boolean {
  if (room.state !== ConnectionState.Connected || !localVideoTrack) {
    return false;
  }
  if (
    typeof localVideoTrack.replaceTrack !== 'function' ||
    !localVideoTrack.sender
  ) {
    return false;
  }
  if (typeof room.localParticipant.getTrackPublication === 'function') {
    const pub = room.localParticipant.getTrackPublication(
      Track.Source.ScreenShare,
    );
    return pub?.track === localVideoTrack;
  }
  return true;
}

/**
 * Determines whether switching to a new screen-share source must republish the
 * video track (without touching audio) so the LiveKit SFU updates `trackInfo.layers`
 * when upgrading from a lower resolution tier (e.g. 720p window -> 1080p monitor).
 */
export function shouldRepublishVideoForLayerUpgrade(params: {
  oldCapture: Pick<ScreenCaptureResult, 'actualWidth' | 'actualHeight'> | null;
  newCapture: Pick<ScreenCaptureResult, 'actualWidth' | 'actualHeight'>;
  quality: StreamQuality;
  fps: StreamFps;
}): boolean {
  const { oldCapture, newCapture, quality, fps } = params;
  if (!oldCapture || !oldCapture.actualHeight || !newCapture.actualHeight) {
    return false;
  }
  const oldPlan = buildScreenShareLayerPlan({
    quality,
    fps,
    nativeWidth: oldCapture.actualWidth,
    nativeHeight: oldCapture.actualHeight,
  });
  const newPlan = buildScreenShareLayerPlan({
    quality,
    fps,
    nativeWidth: newCapture.actualWidth,
    nativeHeight: newCapture.actualHeight,
  });

  if (newPlan.simulcastLayers.length > oldPlan.simulcastLayers.length) {
    return true;
  }
  if (oldPlan.effectiveHeight < 940 && newPlan.effectiveHeight >= 940) {
    return true;
  }
  if (oldPlan.effectiveHeight < 1260 && newPlan.effectiveHeight >= 1260) {
    return true;
  }
  return false;
}

/**
 * Switches the broadcaster's active screen-share video and display-audio tracks inside
 * the existing LiveKit room without ending the session or disconnecting viewers:
 * 1. Validates the room connection and new `MediaStreamTrack` before stopping old tracks.
 * 2. Prefers `LocalVideoTrack.replaceTrack()` when published & active, immediately
 *    re-enforcing sender encoding presets (`maxBitrate`, `maxFramerate`, `scaleResolutionDownBy`)
 *    because LiveKit resets sender encodings after swapping tracks.
 * 3. Safely falls back to unpublishing/republishing video in the SAME room when `replaceTrack`
 *    is unavailable (e.g. after Chrome native "Stop sharing" auto-unpublish) or fails.
 * 4. Handles all 4 display-audio transitions (keep/replace, mono<->stereo republish, gain audio,
 *    lose audio, no audio) cleanly without aborting the video switch if audio publish fails.
 */
export async function switchActiveScreenShareSource(params: {
  room: ShareSourceSwitchRoomAdapter;
  oldCapture: ScreenCaptureResult | null;
  newCapture: ScreenCaptureResult;
  currentLocalVideoTrack: LocalVideoTrack | null;
  currentLocalAudioTrack: LocalAudioTrack | null;
  currentAudioBitrateController: AdaptiveAudioBitrateController | null;
  quality: StreamQuality;
  fps: StreamFps;
  manualBitrateMbps: number | null;
  maxManualBitrateMbps?: number;
  scalabilityMode?: ScalabilityMode;
  performanceScaleStep?: PerformanceProtectionStep;
  disableExtraSimulcastLayers?: boolean;
  republishVideoTrack: (capture: ScreenCaptureResult) => Promise<{
    localVideoTrack: LocalVideoTrack | null;
    layerPlan: ScreenShareLayerPlan;
  }>;
}): Promise<SwitchScreenShareSourceResult> {
  const {
    room,
    oldCapture,
    newCapture,
    currentLocalVideoTrack,
    currentLocalAudioTrack,
    currentAudioBitrateController,
    quality,
    fps,
    manualBitrateMbps,
    maxManualBitrateMbps = MAX_MANUAL_BITRATE_MBPS,
    scalabilityMode,
    performanceScaleStep = 1,
    disableExtraSimulcastLayers = false,
    republishVideoTrack,
  } = params;

  if (room.state !== ConnectionState.Connected) {
    return {
      ok: false,
      videoMode: 'none',
      audioMode: 'unchanged',
      localVideoTrack: currentLocalVideoTrack,
      localAudioTrack: currentLocalAudioTrack,
      audioBitrateController: currentAudioBitrateController,
      finalCapture: oldCapture ?? newCapture,
      layerPlan: null,
      audioWarning: null,
      error: 'A sala não está conectada no momento.',
    };
  }

  if (!newCapture.videoTrack || newCapture.videoTrack.readyState !== 'live') {
    return {
      ok: false,
      videoMode: 'none',
      audioMode: 'unchanged',
      localVideoTrack: currentLocalVideoTrack,
      localAudioTrack: currentLocalAudioTrack,
      audioBitrateController: currentAudioBitrateController,
      finalCapture: oldCapture ?? newCapture,
      layerPlan: null,
      audioWarning: null,
      error: 'A nova fonte de vídeo selecionada não está ativa.',
    };
  }

  let nextVideoTrack: LocalVideoTrack | null = currentLocalVideoTrack;
  let videoMode: SwitchScreenShareSourceResult['videoMode'] = 'none';
  let nextLayerPlan: ScreenShareLayerPlan | null = null;
  let videoSwapped = false;

  const requiresLayerUpgradeRepublish = shouldRepublishVideoForLayerUpgrade({
    oldCapture,
    newCapture,
    quality,
    fps,
  });

  if (
    !requiresLayerUpgradeRepublish &&
    isLocalVideoTrackReplaceable(room, currentLocalVideoTrack)
  ) {
    try {
      await currentLocalVideoTrack!.replaceTrack(newCapture.videoTrack, {
        userProvidedTrack: true,
      });
      await enforceSenderEncodingPreset(currentLocalVideoTrack, {
        quality,
        fps,
        nativeWidth: newCapture.actualWidth,
        nativeHeight: newCapture.actualHeight,
        manualBitrateMbps,
        maxManualBitrateMbps,
        scalabilityMode,
        performanceScaleStep,
        disableExtraSimulcastLayers,
      });
      nextLayerPlan = buildScreenShareLayerPlan({
        quality,
        fps,
        nativeWidth: newCapture.actualWidth,
        nativeHeight: newCapture.actualHeight,
        manualBitrateMbps,
        maxManualBitrateMbps,
      });
      nextVideoTrack = currentLocalVideoTrack;
      videoMode = 'replaced';
      videoSwapped = true;
      if (
        oldCapture?.videoTrack &&
        oldCapture.videoTrack !== newCapture.videoTrack
      ) {
        stopMediaTrackSafely(oldCapture.videoTrack);
      }
    } catch {
      videoSwapped = false;
    }
  }

  if (!videoSwapped) {
    const hasGetTrackPub =
      typeof room.localParticipant.getTrackPublication === 'function';
    const existingVideoPub = hasGetTrackPub
      ? room.localParticipant.getTrackPublication!(Track.Source.ScreenShare)
      : undefined;
    const trackToUnpublish =
      existingVideoPub?.track ??
      currentLocalVideoTrack ??
      oldCapture?.videoTrack ??
      null;

    if (trackToUnpublish && (!hasGetTrackPub || existingVideoPub)) {
      try {
        await room.localParticipant.unpublishTrack(
          trackToUnpublish as LocalVideoTrack | MediaStreamTrack,
          false,
        );
      } catch {
        // Ignore if LiveKit already auto-unpublished the ended track
      }
    }

    try {
      const republished = await republishVideoTrack(newCapture);
      nextVideoTrack = republished.localVideoTrack;
      nextLayerPlan = republished.layerPlan;
      videoMode = 'republished';
      if (
        oldCapture?.videoTrack &&
        oldCapture.videoTrack !== newCapture.videoTrack
      ) {
        stopMediaTrackSafely(oldCapture.videoTrack);
      }
    } catch (videoErr) {
      return {
        ok: false,
        videoMode: 'none',
        audioMode: 'unchanged',
        localVideoTrack: currentLocalVideoTrack,
        localAudioTrack: currentLocalAudioTrack,
        audioBitrateController: currentAudioBitrateController,
        finalCapture: oldCapture ?? newCapture,
        layerPlan: null,
        audioWarning: null,
        error:
          videoErr instanceof Error
            ? videoErr.message
            : 'Falha ao publicar a nova fonte de vídeo na sala.',
      };
    }
  }

  // Handle all 4 display audio transition combinations
  const hasGetTrackPub =
    typeof room.localParticipant.getTrackPublication === 'function';
  const existingAudioPub = hasGetTrackPub
    ? room.localParticipant.getTrackPublication!(Track.Source.ScreenShareAudio)
    : undefined;
  const publishedOldAudioTrack: LocalAudioTrack | null = hasGetTrackPub
    ? ((existingAudioPub?.audioTrack as LocalAudioTrack | undefined) ??
        (existingAudioPub?.track as LocalAudioTrack | undefined) ??
        null)
    : currentLocalAudioTrack;

  const oldRawAudio = oldCapture?.audioTrack ?? null;
  const newRawAudio =
    newCapture.audioTrack && newCapture.audioTrack.readyState === 'live'
      ? newCapture.audioTrack
      : null;

  let finalCapture: ScreenCaptureResult = { ...newCapture };
  let nextAudioTrack: LocalAudioTrack | null = publishedOldAudioTrack;
  let nextAudioCtrl: AdaptiveAudioBitrateController | null =
    currentAudioBitrateController;
  let audioMode: SwitchScreenShareSourceResult['audioMode'] = 'unchanged';
  let audioWarning: string | null = null;

  if (publishedOldAudioTrack && newRawAudio && oldRawAudio === newRawAudio) {
    nextAudioTrack = publishedOldAudioTrack;
    nextAudioCtrl = currentAudioBitrateController;
    audioMode = 'unchanged';
  } else if (publishedOldAudioTrack && newRawAudio) {
    const nextAudioPlan = buildDisplayAudioPublishOptions(
      newRawAudio,
      newCapture.displaySurface,
    );
    const prevForceStereo = oldRawAudio
      ? buildDisplayAudioPublishOptions(
          oldRawAudio,
          oldCapture?.displaySurface ?? 'unknown',
        ).forceStereo
      : null;

    let audioReplaced = false;
    if (
      typeof publishedOldAudioTrack.replaceTrack === 'function' &&
      publishedOldAudioTrack.sender &&
      prevForceStereo === nextAudioPlan.forceStereo &&
      oldRawAudio !== newRawAudio
    ) {
      try {
        await publishedOldAudioTrack.replaceTrack(newRawAudio, {
          userProvidedTrack: true,
        });
        await enforceAudioSenderEncoding(
          publishedOldAudioTrack,
          nextAudioPlan.targetBitrateBps,
        );
        nextAudioTrack = publishedOldAudioTrack;
        nextAudioCtrl = new AdaptiveAudioBitrateController(
          nextAudioPlan.forceStereo,
        );
        audioMode = 'replaced';
        audioReplaced = true;
        stopMediaTrackSafely(oldRawAudio);
      } catch {
        audioReplaced = false;
      }
    }

    if (!audioReplaced) {
      try {
        await room.localParticipant.unpublishTrack(publishedOldAudioTrack, false);
      } catch {
        // ignore if already unpublished
      }
      if (oldRawAudio && oldRawAudio !== newRawAudio) {
        stopMediaTrackSafely(oldRawAudio);
      }
      try {
        const audioPub = await room.localParticipant.publishTrack(
          newRawAudio,
          nextAudioPlan.publishOptions,
        );
        const pubAudio = (audioPub?.audioTrack as LocalAudioTrack | undefined) ?? null;
        nextAudioTrack = pubAudio;
        if (pubAudio) {
          await enforceAudioSenderEncoding(
            pubAudio,
            nextAudioPlan.targetBitrateBps,
          );
        }
        nextAudioCtrl = new AdaptiveAudioBitrateController(
          nextAudioPlan.forceStereo,
        );
        audioMode = 'republished';
      } catch {
        stopMediaTrackSafely(newRawAudio);
        nextAudioTrack = null;
        nextAudioCtrl = null;
        audioMode = 'unpublished';
        audioWarning =
          newCapture.audioNotice ??
          'A nova fonte de vídeo foi aplicada, mas o navegador não permitiu publicar a faixa de áudio.';
        finalCapture = {
          ...newCapture,
          audioTrack: null,
          hasTabAudio: false,
          audioNotice: audioWarning,
        };
      }
    }
  } else if (!publishedOldAudioTrack && newRawAudio) {
    if (oldRawAudio && oldRawAudio !== newRawAudio) {
      stopMediaTrackSafely(oldRawAudio);
    }
    const nextAudioPlan = buildDisplayAudioPublishOptions(
      newRawAudio,
      newCapture.displaySurface,
    );
    try {
      const audioPub = await room.localParticipant.publishTrack(
        newRawAudio,
        nextAudioPlan.publishOptions,
      );
      const pubAudio = (audioPub?.audioTrack as LocalAudioTrack | undefined) ?? null;
      nextAudioTrack = pubAudio;
      if (pubAudio) {
        await enforceAudioSenderEncoding(
          pubAudio,
          nextAudioPlan.targetBitrateBps,
        );
      }
      nextAudioCtrl = new AdaptiveAudioBitrateController(
        nextAudioPlan.forceStereo,
      );
      audioMode = 'published';
    } catch {
      stopMediaTrackSafely(newRawAudio);
      nextAudioTrack = null;
      nextAudioCtrl = null;
      audioMode = 'unchanged';
      audioWarning =
        newCapture.audioNotice ??
        'A nova fonte de vídeo foi aplicada, mas não foi possível publicar o áudio capturado.';
      finalCapture = {
        ...newCapture,
        audioTrack: null,
        hasTabAudio: false,
        audioNotice: audioWarning,
      };
    }
  } else if (publishedOldAudioTrack && !newRawAudio) {
    try {
      await room.localParticipant.unpublishTrack(publishedOldAudioTrack, false);
    } catch {
      // ignore if already unpublished
    }
    stopMediaTrackSafely(oldRawAudio);
    nextAudioTrack = null;
    nextAudioCtrl = null;
    audioMode = 'unpublished';
  } else {
    if (oldRawAudio && oldRawAudio !== newRawAudio) {
      stopMediaTrackSafely(oldRawAudio);
    }
    nextAudioTrack = null;
    nextAudioCtrl = null;
    audioMode = 'unchanged';
  }

  return {
    ok: true,
    videoMode,
    audioMode,
    localVideoTrack: nextVideoTrack,
    localAudioTrack: nextAudioTrack,
    audioBitrateController: nextAudioCtrl,
    finalCapture,
    layerPlan: nextLayerPlan,
    audioWarning,
  };
}
