/**
 * BLACK STREAM DESKTOP — PERFORMANCE ENGINE (Windows Electron Exclusive)
 *
 * Pure, testable decision & diagnostics engine for Windows Desktop streaming:
 *  - Persisted Desktop Performance Profile (Auto vs Manual, WGC vs DXGI, Codec,
 *    Resolution 720p/1080p/1440p/4K, FPS 30/60/90/120, Bitrate Auto vs Manual up to 80 Mbps,
 *    Hardware Acceleration AMD AMF / NVIDIA NVENC / Intel QSV / Software CPU fallback)
 *  - Honest capability evaluation: NEVER exposes unsupported resolutions, FPS, or codecs
 *    as guaranteed; validates against monitor refresh rate (Hz), GPU HW encoder, and WebRTC probes
 *  - Configured vs Achieved live health evaluation: detects capture FPS cap, encoder drop,
 *    HW->SW fallback, or network congestion WITHOUT silently hijacking manual user choices
 */
import type {
  GpuAdapterInfo,
  GpuVendor,
  HardwareCapabilitiesReport,
  LiveEncoderDiagnostics,
} from './hardwareAcceleration';
import type {
  DesktopDetectedGpuAdapter,
  DesktopSystemTelemetryPayload,
} from './overlayHotkey';
import {
  MAX_DESKTOP_MANUAL_BITRATE_MBPS,
  MIN_MANUAL_BITRATE_MBPS,
  QUALITY_PRESETS,
  formatStreamQualityLabel,
  getBitrateForPreset,
  type DesktopCaptureEngine,
  type DesktopCodecPreference,
  type DesktopGpuPreference,
  type DesktopPerformanceMode,
  type DesktopPerformanceProfile,
  type HardwareAccelerationMode,
  type StreamFps,
  type StreamQuality,
  type SupportedVideoCodec,
} from '../shared/types';

export const DESKTOP_PERF_STORAGE_KEY = 'black_stream_desktop_perf_v1';

export const DESKTOP_QUALITY_OPTIONS: StreamQuality[] = [
  '720p',
  '1080p',
  '1440p',
  '2160p',
];

// 120 FPS is preserved internally for future work; Desktop max selectable FPS is 90.
export const DESKTOP_FPS_OPTIONS: StreamFps[] = [30, 60, 90];

export const DEFAULT_DESKTOP_PERFORMANCE_PROFILE: DesktopPerformanceProfile = {
  mode: 'auto',
  captureEngine: 'wgc',
  preferredCodec: 'auto',
  quality: '1080p',
  fps: 60,
  bitrateMode: 'auto',
  manualBitrateMbps: 14,
  hardwareAcceleration: 'auto',
  gpuPreference: 'auto',
};

export interface DesktopBitrateBounds {
  minMbps: number;
  recommendedMbps: number;
  highDetailMbps: number;
  maxMbps: number;
}

export interface DesktopResolutionOptionState {
  quality: StreamQuality;
  label: string;
  dimensionsLabel: string;
  supported: boolean;
  recommended: boolean;
  warning: string | null;
  reason: string | null;
}

export interface DesktopFpsOptionState {
  fps: StreamFps;
  label: string;
  supported: boolean;
  recommended: boolean;
  warning: string | null;
  reason: string | null;
}

export interface DesktopCodecOptionState {
  id: DesktopCodecPreference;
  label: string;
  available: boolean;
  hardwareAccelerated: boolean;
  encoderFamily: string;
  viewerCompatibility: 'universal' | 'modern-with-backup' | 'limited-with-backup';
  note: string;
  unavailableReason: string | null;
}

export interface DesktopGpuOptionState {
  id: DesktopGpuPreference;
  label: string;
  subtitle: string;
  available: boolean;
  compatible: boolean;
  recommended: boolean;
  gpuName: string | null;
  encoderFamily: string;
  warning: string | null;
  unavailableReason: string | null;
}

export interface DesktopLiveHealthAlert {
  id: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  detail: string;
}

export interface DesktopLiveComparison {
  configuredResolution: string;
  capturedResolution: string;
  achievedResolution: string;
  configuredFps: number;
  captureFps: number | null;
  captureIntervalMs: number | null;
  encodeFps: number | null;
  encodeTimeMs: number | null;
  packetSendDelayMs: number | null;
  keyFramesEncoded: number | null;
  sentFps: number | null;
  configuredBitrateMbps: number;
  effectiveBitrateMbps: number | null;
  configuredCodec: string;
  activeCodec: string;
  encoderModeLabel: string;
  encoderImplementation: string;
  captureBackendLabel: string;
  rttMs: number | null;
  jitterMs: number | null;
  packetLossPercent: number | null;
  qualityLimitationReason: string | null;
  droppedFrames: number | null;
  appCpuPercent: number | null;
  gpuProcessCpuPercent: number | null;
  rendererProcessCpuPercent: number | null;
  gpuName: string;
  gpuEncodeStatus: string;
  gpuPreferenceLabel: string;
  selectedGpuLabel: string;
  activeElectronGpuLabel: string;
  captureGpuLabel: string;
  gpuUsageLabel: string;
  vramUsageMb: number | null;
  vramBudgetMb: number | null;
  vramUsagePercent: number | null;
  gpuMismatchDetected: boolean;
  crossAdapterCopyLikely: boolean;
  vramContentionRisk: 'high' | 'moderate' | 'low' | 'unknown';
  gpuEngineMetricsLabel: string;
  hybridGuidance: string | null;
  resourceStateLabel: string;
  gpuRequiresRestart: boolean;
  softwareFallbackActive: boolean;
  softwareFallbackReason: string | null;
  connectionStateLabel: string;
  fpsRatio: number | null;
  bottleneckCategory: 'none' | 'capture' | 'cpu' | 'gpu' | 'network';
  bottleneckLabel: string;
  bottleneckDetail: string | null;
  overallStatus: 'optimal' | 'warning' | 'degraded';
  alerts: DesktopLiveHealthAlert[];
}

export function sanitizeDesktopPerformanceProfile(
  raw: unknown,
  fallback: DesktopPerformanceProfile = DEFAULT_DESKTOP_PERFORMANCE_PROFILE,
): DesktopPerformanceProfile {
  const input =
    raw && typeof raw === 'object' ? (raw as Partial<DesktopPerformanceProfile>) : {};

  const mode: DesktopPerformanceMode =
    input.mode === 'manual' || input.mode === 'auto' ? input.mode : fallback.mode;
  const captureEngine: DesktopCaptureEngine =
    input.captureEngine === 'dxgi' || input.captureEngine === 'wgc'
      ? input.captureEngine
      : fallback.captureEngine;
  const preferredCodec: DesktopCodecPreference =
    input.preferredCodec === 'auto' ||
    input.preferredCodec === 'h264' ||
    input.preferredCodec === 'h265' ||
    input.preferredCodec === 'vp9' ||
    input.preferredCodec === 'av1'
      ? input.preferredCodec
      : fallback.preferredCodec;
  const quality: StreamQuality =
    input.quality === '480p' ||
    input.quality === '720p' ||
    input.quality === '1080p' ||
    input.quality === '1440p' ||
    input.quality === '2160p'
      ? input.quality
      : fallback.quality;
  const fps: StreamFps =
    input.fps === 30 || input.fps === 60 || input.fps === 90
      ? input.fps
      : input.fps === 120
        ? 90
        : fallback.fps;
  const bitrateMode: 'auto' | 'manual' =
    input.bitrateMode === 'manual' || input.bitrateMode === 'auto'
      ? input.bitrateMode
      : fallback.bitrateMode;
  const rawBitrate = Number(input.manualBitrateMbps);
  const manualBitrateMbps = Number.isFinite(rawBitrate)
    ? Math.min(
        MAX_DESKTOP_MANUAL_BITRATE_MBPS,
        Math.max(MIN_MANUAL_BITRATE_MBPS, Math.round(rawBitrate)),
      )
    : fallback.manualBitrateMbps;
  const hardwareAcceleration: HardwareAccelerationMode =
    input.hardwareAcceleration === 'auto' ||
    input.hardwareAcceleration === 'enabled' ||
    input.hardwareAcceleration === 'disabled'
      ? input.hardwareAcceleration
      : fallback.hardwareAcceleration;
  const fallbackGpuPref: DesktopGpuPreference =
    fallback.gpuPreference === 'dedicated' ||
    fallback.gpuPreference === 'integrated' ||
    fallback.gpuPreference === 'cpu'
      ? fallback.gpuPreference
      : 'auto';
  const gpuPreference: DesktopGpuPreference =
    input.gpuPreference === 'auto' ||
    input.gpuPreference === 'dedicated' ||
    input.gpuPreference === 'integrated' ||
    input.gpuPreference === 'cpu'
      ? input.gpuPreference
      : hardwareAcceleration === 'disabled'
        ? 'cpu'
        : fallbackGpuPref;

  return {
    mode,
    captureEngine,
    preferredCodec,
    quality,
    fps,
    bitrateMode,
    manualBitrateMbps,
    hardwareAcceleration: gpuPreference === 'cpu' ? 'disabled' : hardwareAcceleration,
    gpuPreference,
  };
}

export function loadDesktopPerformanceProfile(): DesktopPerformanceProfile {
  try {
    if (typeof localStorage === 'undefined') {
      return { ...DEFAULT_DESKTOP_PERFORMANCE_PROFILE };
    }
    const raw = localStorage.getItem(DESKTOP_PERF_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_DESKTOP_PERFORMANCE_PROFILE };
    return sanitizeDesktopPerformanceProfile(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_DESKTOP_PERFORMANCE_PROFILE };
  }
}

export function saveDesktopPerformanceProfile(
  profile: DesktopPerformanceProfile,
): DesktopPerformanceProfile {
  const sanitized = sanitizeDesktopPerformanceProfile(profile);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DESKTOP_PERF_STORAGE_KEY, JSON.stringify(sanitized));
    }
  } catch {
    // Ignore storage unavailability
  }
  return sanitized;
}

/**
 * Returns realistic Desktop bitrate bounds (in Mbps) for each resolution × FPS
 * combination — removing low browser-oriented ceilings while keeping clear
 * recommended & high-detail targets up to 80 Mbps.
 */
export function getDesktopBitrateBounds(
  quality: StreamQuality,
  fps: StreamFps,
): DesktopBitrateBounds {
  if (quality === '2160p') {
    if (fps === 120) return { minMbps: 24, recommendedMbps: 50, highDetailMbps: 68, maxMbps: 80 };
    if (fps === 90) return { minMbps: 20, recommendedMbps: 38, highDetailMbps: 54, maxMbps: 75 };
    if (fps === 60) return { minMbps: 16, recommendedMbps: 28, highDetailMbps: 42, maxMbps: 65 };
    return { minMbps: 10, recommendedMbps: 16, highDetailMbps: 26, maxMbps: 45 };
  }
  if (quality === '1440p') {
    if (fps === 120) return { minMbps: 14, recommendedMbps: 24, highDetailMbps: 38, maxMbps: 60 };
    if (fps === 90) return { minMbps: 12, recommendedMbps: 19, highDetailMbps: 30, maxMbps: 50 };
    if (fps === 60) return { minMbps: 8, recommendedMbps: 14, highDetailMbps: 24, maxMbps: 45 };
    return { minMbps: 6, recommendedMbps: 8, highDetailMbps: 14, maxMbps: 28 };
  }
  if (quality === '1080p') {
    if (fps === 120) return { minMbps: 8, recommendedMbps: 15, highDetailMbps: 26, maxMbps: 45 };
    if (fps === 90) return { minMbps: 7, recommendedMbps: 12, highDetailMbps: 20, maxMbps: 38 };
    if (fps === 60) return { minMbps: 5, recommendedMbps: 9, highDetailMbps: 16, maxMbps: 35 };
    return { minMbps: 3, recommendedMbps: 4, highDetailMbps: 8, maxMbps: 20 };
  }
  if (quality === '720p') {
    if (fps === 120) return { minMbps: 5, recommendedMbps: 8, highDetailMbps: 14, maxMbps: 24 };
    if (fps === 90) return { minMbps: 4, recommendedMbps: 7, highDetailMbps: 11, maxMbps: 20 };
    if (fps === 60) return { minMbps: 3, recommendedMbps: 5, highDetailMbps: 9, maxMbps: 16 };
    return { minMbps: 3, recommendedMbps: 3, highDetailMbps: 6, maxMbps: 12 };
  }
  return { minMbps: 3, recommendedMbps: 3, highDetailMbps: 5, maxMbps: 10 };
}

/**
 * Evaluates which resolutions (720p, 1080p, 1440p, 4K) are genuinely supported
 * by the Windows GPU/encoder and connected monitors.
 */
export function evaluateDesktopResolutionOptions(
  hwReport: HardwareCapabilitiesReport | null,
  sysTelemetry: DesktopSystemTelemetryPayload | null,
  hardwareMode: HardwareAccelerationMode = 'auto',
): DesktopResolutionOptionState[] {
  const maxDisplayHeight = sysTelemetry?.displays.maxHeight ?? null;
  const hwAvailable =
    hardwareMode !== 'disabled' &&
    Boolean(
      sysTelemetry?.gpu.hardwareEncodeAvailable ||
        hwReport?.encodeHardwareSupported === true,
    );
  const isSoftwareGpu = Boolean(hwReport?.gpu.isSoftwareRenderer);
  const probe2160 = hwReport?.encode2160pSupported ?? null;
  const probe1440 = hwReport?.encode1440pSupported ?? null;

  return DESKTOP_QUALITY_OPTIONS.map((quality) => {
    const label = formatStreamQualityLabel(quality);
    const dims =
      quality === '2160p'
        ? '3840×2160'
        : quality === '1440p'
          ? '2560×1440'
          : quality === '1080p'
            ? '1920×1080'
            : '1280×720';

    if (quality === '2160p') {
      const displaySupports4k =
        maxDisplayHeight === null ? true : maxDisplayHeight >= 2000;
      const encoderSupports4k =
        !isSoftwareGpu &&
        hardwareMode !== 'disabled' &&
        (probe2160 === true || (probe2160 !== false && hwAvailable));

      if (!encoderSupports4k) {
        return {
          quality,
          label,
          dimensionsLabel: dims,
          supported: false,
          recommended: false,
          warning: null,
          reason:
            hardwareMode === 'disabled'
              ? '4K requer codificação por hardware ativa.'
              : 'GPU/codificador atual não confirmou suporte estável para 4K em tempo real.',
        };
      }
      if (!displaySupports4k) {
        return {
          quality,
          label,
          dimensionsLabel: dims,
          supported: false,
          recommended: false,
          warning: null,
          reason: `Maior monitor detectado tem altura ${maxDisplayHeight}p (abaixo de 2160p).`,
        };
      }
      return {
        quality,
        label,
        dimensionsLabel: dims,
        supported: true,
        recommended: false,
        warning:
          '4K exige upload alto (28–50 Mbps) e GPU dedicada. Espectadores com tela menor receberão camada 1080p/480p automaticamente.',
        reason: null,
      };
    }

    if (quality === '1440p') {
      const displaySupports2k =
        maxDisplayHeight === null ? true : maxDisplayHeight >= 1260;
      const encoderSupports2k =
        !isSoftwareGpu && (probe1440 !== false || hwAvailable);
      if (!encoderSupports2k) {
        return {
          quality,
          label,
          dimensionsLabel: dims,
          supported: false,
          recommended: false,
          warning: null,
          reason: 'Codificador atual não confirmou suporte estável para 1440p.',
        };
      }
      return {
        quality,
        label,
        dimensionsLabel: dims,
        supported: true,
        recommended: displaySupports2k && hwAvailable,
        warning: !displaySupports2k
          ? `Monitor detectado em ${maxDisplayHeight}p — a captura manterá a resolução nativa sem upscale artificial.`
          : null,
        reason: null,
      };
    }

    return {
      quality,
      label,
      dimensionsLabel: dims,
      supported: true,
      recommended: quality === '1080p',
      warning: null,
      reason: null,
    };
  });
}

/**
 * Evaluates 30 / 60 / 90 / 120 FPS honestly against physical monitor refresh
 * rate (Hz), WebRTC 120 FPS encoder probe, hardware encode state, and live capture FPS.
 */
export function evaluateDesktopFpsOptions(
  hwReport: HardwareCapabilitiesReport | null,
  sysTelemetry: DesktopSystemTelemetryPayload | null,
  hardwareMode: HardwareAccelerationMode = 'auto',
  measuredCaptureFps?: number | null,
): DesktopFpsOptionState[] {
  const maxHz = sysTelemetry?.displays.maxRefreshRateHz ?? null;
  const hwAvailable =
    hardwareMode !== 'disabled' &&
    Boolean(
      sysTelemetry?.gpu.hardwareEncodeAvailable ||
        hwReport?.encodeHardwareSupported === true,
    );
  const any120Supported = hwReport
    ? hwReport.codecs.some(
        (c) => c.senderSupported && c.encode120FpsSupported === true,
      )
    : null;

  return DESKTOP_FPS_OPTIONS.map((fps) => {
    const label = `${fps} FPS`;

    if (fps === 30 || fps === 60) {
      return {
        fps,
        label,
        supported: true,
        recommended: fps === 60,
        warning: null,
        reason: null,
      };
    }

    if (fps === 90 || fps === 120) {
      const belowMonitorHz = maxHz !== null && maxHz < fps - 2;
      const hwDisabledOrMissing = hardwareMode === 'disabled' || !hwAvailable;

      if (hwDisabledOrMissing && fps === 120) {
        return {
          fps,
          label,
          supported: false,
          recommended: false,
          warning: null,
          reason:
            '120 FPS requer aceleração de hardware ativa (AMD AMF, NVENC ou QSV) para evitar sobrecarga de CPU.',
        };
      }

      if (fps === 120 && any120Supported === false) {
        return {
          fps,
          label,
          supported: false,
          recommended: false,
          warning: null,
          reason:
            'Nenhum codec WebRTC ativo confirmou suporte a codificação 120 FPS neste ambiente.',
        };
      }

      const warnings: string[] = [];
      if (belowMonitorHz) {
        warnings.push(
          `Seu monitor principal está em ${maxHz} Hz — o Windows/WGC não entregará ${fps} FPS reais acima da taxa de atualização da tela.`,
        );
      }
      if (
        typeof measuredCaptureFps === 'number' &&
        measuredCaptureFps > 5 &&
        measuredCaptureFps < fps * 0.8
      ) {
        warnings.push(
          `A captura atual está entregando ~${Math.round(measuredCaptureFps)} FPS (abaixo de ${fps} FPS configurados).`,
        );
      }
      if (hwDisabledOrMissing) {
        warnings.push(
          'Sem aceleração de hardware confirmada; 90 FPS pode elevar uso de CPU.',
        );
      }

      return {
        fps,
        label,
        supported: true,
        recommended: !belowMonitorHz && hwAvailable && fps === 120,
        warning: warnings.length > 0 ? warnings.join(' ') : null,
        reason: null,
      };
    }

    return {
      fps,
      label,
      supported: true,
      recommended: false,
      warning: null,
      reason: null,
    };
  });
}

/**
 * Returns ONLY codecs that can genuinely be selected on this Windows Desktop
 * machine, explicitly marking unavailable codecs with honest reasons.
 */
export function evaluateDesktopCodecOptions(
  hwReport: HardwareCapabilitiesReport | null,
  sysTelemetry: DesktopSystemTelemetryPayload | null,
  hardwareMode: HardwareAccelerationMode = 'auto',
  roomEnabledCodecs?: Array<{ mime?: string }>,
): DesktopCodecOptionState[] {
  const gpuFamily = sysTelemetry?.gpu.hardwareEncoderFamily ?? 'GPU';
  const hwEnabled =
    hardwareMode !== 'disabled' &&
    !hwReport?.gpu.isSoftwareRenderer &&
    Boolean(
      sysTelemetry?.gpu.hardwareEncodeAvailable ||
        hwReport?.encodeHardwareSupported === true,
    );

  const roomSet = new Set<string>();
  if (roomEnabledCodecs && roomEnabledCodecs.length > 0) {
    for (const c of roomEnabledCodecs) {
      const m = String(c.mime || '').toLowerCase();
      if (m.includes('h264')) roomSet.add('h264');
      else if (m.includes('h265') || m.includes('hevc')) roomSet.add('h265');
      else if (m.includes('vp9')) roomSet.add('vp9');
      else if (m.includes('av1')) roomSet.add('av1');
    }
  }
  const allowedByRoom = (id: string) => roomSet.size === 0 || roomSet.has(id);

  const getDetail = (id: 'h264' | 'h265' | 'vp9' | 'av1') =>
    hwReport?.codecs.find((c) => c.codec === id) ?? null;

  const options: DesktopCodecOptionState[] = [
    {
      id: 'auto',
      label: 'Automático (Melhor HW)',
      available: true,
      hardwareAccelerated: hwEnabled,
      encoderFamily: hwEnabled ? gpuFamily : 'Software (CPU)',
      viewerCompatibility: 'universal',
      note: hwEnabled
        ? `Seleciona o melhor codec acelerado por ${gpuFamily} com fallback automático.`
        : 'Seleciona o codec mais estável disponível (com fallback para CPU).',
      unavailableReason: null,
    },
  ];

  // H.264
  const dH264 = getDetail('h264');
  const h264Supported =
    allowedByRoom('h264') && (dH264 ? dH264.senderSupported : true);
  const h264Hw =
    hwEnabled &&
    Boolean(
      dH264?.encodePowerEfficient === true ||
        sysTelemetry?.gpu.hardwareEncodeAvailable,
    );
  options.push({
    id: 'h264',
    label: 'H.264 (AVC)',
    available: h264Supported,
    hardwareAccelerated: h264Hw,
    encoderFamily: h264Hw ? gpuFamily : 'Software (CPU)',
    viewerCompatibility: 'universal',
    note: h264Hw
      ? `Máxima compatibilidade Web + Desktop com baixa latência em ${gpuFamily}.`
      : 'Compatibilidade universal (pode usar CPU se HW não confirmar).',
    unavailableReason: h264Supported
      ? null
      : 'H.264 não está anunciado pelo WebRTC/servidor atual.',
  });

  // AV1
  const dAv1 = getDetail('av1');
  const av1Sender = Boolean(dAv1?.senderSupported);
  const av1Supported = allowedByRoom('av1') && av1Sender;
  const av1Hw =
    hwEnabled &&
    Boolean(
      dAv1?.encodePowerEfficient === true ||
        sysTelemetry?.gpu.supportsAv1HardwareHint,
    );
  options.push({
    id: 'av1',
    label: 'AV1',
    available: av1Supported,
    hardwareAccelerated: av1Hw,
    encoderFamily: av1Hw ? `${gpuFamily} (AV1 HW)` : 'Software (CPU)',
    viewerCompatibility: 'modern-with-backup',
    note: av1Hw
      ? 'Alta nitidez em menor bitrate; backup H.264 ativo para navegadores sem decode AV1.'
      : 'Disponível via software — só recomendado se CPU tiver sobra.',
    unavailableReason: !av1Sender
      ? 'WebRTC deste ambiente não expõe sender AV1.'
      : !allowedByRoom('av1')
        ? 'Servidor LiveKit atual não anunciou AV1 nesta sala.'
        : null,
  });

  // VP9
  const dVp9 = getDetail('vp9');
  const vp9Sender = Boolean(dVp9?.senderSupported);
  const vp9Supported = allowedByRoom('vp9') && vp9Sender;
  const vp9Hw = hwEnabled && dVp9?.encodePowerEfficient === true;
  options.push({
    id: 'vp9',
    label: 'VP9',
    available: vp9Supported,
    hardwareAccelerated: vp9Hw,
    encoderFamily: vp9Hw ? gpuFamily : 'Software (CPU)',
    viewerCompatibility: 'modern-with-backup',
    note: vp9Hw
      ? 'Boa eficiência para texto/jogos com camada SVC e backup H.264.'
      : 'Codificação VP9 por CPU (AMD RX 7000 geralmente usa AMF em H.264/AV1/HEVC, não VP9).',
    unavailableReason: !vp9Sender
      ? 'WebRTC não expõe sender VP9 neste ambiente.'
      : !allowedByRoom('vp9')
        ? 'Servidor LiveKit atual não anunciou VP9.'
        : null,
  });

  // H.265 / HEVC — ONLY mark available when BOTH WebRTC sender AND room support it!
  const dH265 = getDetail('h265');
  const h265Sender = Boolean(dH265?.senderSupported);
  const h265Supported = allowedByRoom('h265') && h265Sender;
  const h265Hw =
    hwEnabled &&
    Boolean(
      dH265?.encodePowerEfficient === true ||
        sysTelemetry?.gpu.supportsHevcHardwareHint,
    );
  options.push({
    id: 'h265',
    label: 'HEVC (H.265)',
    available: h265Supported,
    hardwareAccelerated: h265Hw,
    encoderFamily: h265Hw ? `${gpuFamily} (HEVC HW)` : 'Indisponível',
    viewerCompatibility: 'limited-with-backup',
    note: h265Hw
      ? 'Alta eficiência em 1440p/4K via MediaFoundation HEVC com backup H.264 para Web.'
      : 'Requer suporte HEVC no WebRTC/Chromium e no servidor LiveKit.',
    unavailableReason: !h265Sender
      ? 'WebRTC/Chromium deste ambiente não habilitou sender H.265/HEVC.'
      : !allowedByRoom('h265')
        ? 'Servidor LiveKit atual não habilitou H.265 nesta sala.'
        : null,
  });

  return options;
}

export function getDesktopGpuPreferenceLabel(
  pref: DesktopGpuPreference | undefined,
): string {
  if (pref === 'dedicated') return 'GPU dedicada';
  if (pref === 'integrated') return 'GPU integrada';
  if (pref === 'cpu') return 'CPU / Software';
  return 'Automático (recomendado)';
}

export function resolveEffectiveDesktopHardwareMode(
  gpuPreference: DesktopGpuPreference | undefined,
  hwMode: HardwareAccelerationMode,
): HardwareAccelerationMode {
  if (gpuPreference === 'cpu') return 'disabled';
  if (gpuPreference === 'dedicated' || gpuPreference === 'integrated') {
    return 'enabled';
  }
  return hwMode;
}

function mapTelemetryVendorToGpuVendor(
  vendor: DesktopDetectedGpuAdapter['vendor'] | DesktopSystemTelemetryPayload['gpu']['vendor'] | undefined,
): GpuVendor {
  if (vendor === 'nvidia') return 'NVIDIA';
  if (vendor === 'amd') return 'AMD';
  if (vendor === 'intel') return 'Intel';
  if (vendor === 'apple') return 'Apple';
  return null;
}

/**
 * Resolves the real GPU adapter info for Desktop Windows streaming decisions
 * (NVENC/AMF/QSV codec ranking & RTX 3050 policy) by preferring Electron's
 * verified DXGI/GPU-process adapter over potentially masked WebGL strings.
 */
export function resolveDesktopEffectiveGpuInfo(
  baseGpu: GpuAdapterInfo | null | undefined,
  sysTelemetry: DesktopSystemTelemetryPayload | null | undefined,
  gpuPreference: DesktopGpuPreference = 'auto',
): GpuAdapterInfo | null {
  if (gpuPreference === 'cpu') {
    return {
      vendor: baseGpu?.vendor ?? null,
      renderer: 'Software (CPU)',
      rawVendor: baseGpu?.rawVendor ?? null,
      isSoftwareRenderer: true,
      source: baseGpu?.source ?? 'none',
    };
  }
  const adapters = sysTelemetry?.gpu?.adapters ?? [];
  const selection = sysTelemetry?.gpu?.selection ?? null;

  // Prefer the GPU Electron is ACTUALLY running on right now so WebRTC policy
  // never falsely assumes NVENC if Chromium is still running on Intel iGPU.
  const activeAdapter =
    (selection?.activeElectronGpuId
      ? adapters.find((a) => a.id === selection.activeElectronGpuId)
      : null) ??
    adapters.find((a) => a.activeInElectron) ??
    (selection?.selectedGpuId
      ? adapters.find((a) => a.id === selection.selectedGpuId)
      : null) ??
    null;

  if (activeAdapter) {
    return {
      vendor: mapTelemetryVendorToGpuVendor(activeAdapter.vendor),
      renderer: activeAdapter.name,
      rawVendor: activeAdapter.vendor.toUpperCase(),
      isSoftwareRenderer: activeAdapter.kind === 'software',
      source: baseGpu?.source ?? 'webgl',
    };
  }

  if (sysTelemetry?.gpu && sysTelemetry.gpu.vendor !== 'unknown') {
    return {
      vendor: mapTelemetryVendorToGpuVendor(sysTelemetry.gpu.vendor),
      renderer: sysTelemetry.gpu.renderer,
      rawVendor: sysTelemetry.gpu.vendor.toUpperCase(),
      isSoftwareRenderer: false,
      source: baseGpu?.source ?? 'webgl',
    };
  }

  return baseGpu ?? null;
}

/**
 * Evaluates the 4 Desktop GPU selection options honestly against detected physical GPUs:
 *  - Automático (recomendado)
 *  - GPU dedicada
 *  - GPU integrada (quando compatível)
 *  - CPU/software (alternativa segura)
 */
export function evaluateDesktopGpuOptions(
  sysTelemetry: DesktopSystemTelemetryPayload | null,
): DesktopGpuOptionState[] {
  const adapters = sysTelemetry?.gpu?.adapters ?? [];
  const selection = sysTelemetry?.gpu?.selection ?? null;
  const dedicatedAdapter =
    adapters.find((a) => a.kind === 'dedicated' && a.encodeCapabilities.supported) ??
    adapters.find((a) => a.kind === 'dedicated') ??
    null;
  const integratedAdapter =
    adapters.find((a) => a.kind === 'integrated' && a.encodeCapabilities.supported) ??
    adapters.find((a) => a.kind === 'integrated') ??
    null;

  const dedicatedAvailable = Boolean(dedicatedAdapter || selection?.dedicatedGpuAvailable);
  const dedicatedCompatible = Boolean(
    dedicatedAdapter?.encodeCapabilities.supported ?? selection?.dedicatedGpuCompatible,
  );
  const dedicatedName = dedicatedAdapter?.name ?? selection?.dedicatedGpuName ?? null;

  const integratedAvailable = Boolean(integratedAdapter || selection?.integratedGpuAvailable);
  const integratedCompatible = Boolean(
    integratedAdapter?.encodeCapabilities.supported ?? selection?.integratedGpuCompatible,
  );
  const integratedName = integratedAdapter?.name ?? selection?.integratedGpuName ?? null;

  const autoTargetName =
    selection?.recommendedGpuName ??
    (dedicatedCompatible ? dedicatedName : integratedCompatible ? integratedName : null);
  const autoFamily =
    (dedicatedCompatible
      ? dedicatedAdapter?.encoderFamily
      : integratedCompatible
        ? integratedAdapter?.encoderFamily
        : null) ??
    sysTelemetry?.gpu?.hardwareEncoderFamily ??
    'Hardware GPU';

  return [
    {
      id: 'auto',
      label: 'Automático (recomendado)',
      subtitle: autoTargetName
        ? `Prioriza ${autoTargetName} (${autoFamily})`
        : 'Prioriza GPU dedicada compatível ou iGPU sem forçar hardware incompatível',
      available: true,
      compatible: true,
      recommended: true,
      gpuName: autoTargetName,
      encoderFamily: autoFamily,
      warning: null,
      unavailableReason: null,
    },
    {
      id: 'dedicated',
      label: 'GPU dedicada',
      subtitle: dedicatedName
        ? `${dedicatedName}${dedicatedAdapter?.vramMb ? ` · ${Math.round(dedicatedAdapter.vramMb / 1024)} GB` : ''} · ${dedicatedAdapter?.encoderFamily ?? 'GPU HW'}`
        : 'Nenhuma placa dedicada detectada',
      available: dedicatedAvailable,
      compatible: dedicatedCompatible,
      recommended: false,
      gpuName: dedicatedName,
      encoderFamily: dedicatedAdapter?.encoderFamily ?? 'Indisponível',
      warning:
        dedicatedAvailable && !dedicatedCompatible
          ? dedicatedAdapter?.encodeCapabilities.incompatibleReason ||
            'Esta GPU dedicada não confirmou codificação por hardware — fallback seguro será aplicado.'
          : null,
      unavailableReason: !dedicatedAvailable
        ? 'Este computador possui apenas GPU integrada.'
        : !dedicatedCompatible
          ? dedicatedAdapter?.encodeCapabilities.incompatibleReason ||
            'GPU dedicada sem suporte a codificação por hardware.'
          : null,
    },
    {
      id: 'integrated',
      label: 'GPU integrada',
      subtitle: integratedName
        ? `${integratedName} · ${integratedAdapter?.encoderFamily ?? 'Quick Sync / iGPU'}`
        : 'Nenhuma GPU integrada detectada',
      available: integratedAvailable,
      compatible: integratedCompatible,
      recommended: false,
      gpuName: integratedName,
      encoderFamily: integratedAdapter?.encoderFamily ?? 'Indisponível',
      warning:
        integratedAvailable && !integratedCompatible
          ? 'GPU integrada detectada sem confirmação de codificação por hardware.'
          : null,
      unavailableReason: !integratedAvailable
        ? 'Nenhuma GPU integrada detectada neste computador.'
        : !integratedCompatible
          ? 'GPU integrada não confirmou suporte a codificação por hardware.'
          : null,
    },
    {
      id: 'cpu',
      label: 'CPU / Software',
      subtitle: 'Codificação por software (VP8/CPU) como alternativa segura',
      available: true,
      compatible: true,
      recommended: false,
      gpuName: sysTelemetry?.cpu?.model ?? 'Processador (CPU)',
      encoderFamily: 'Software (CPU)',
      warning:
        'Aumenta o uso do processador durante jogos pesados; recomendado apenas como alternativa.',
      unavailableReason: null,
    },
  ];
}

/**
 * Resolves the best concrete video codec for Desktop Windows taking into account
 * the user's GPU preference, the active Electron GPU's real hardware encode capabilities
 * (e.g., NVIDIA RTX 3050 NVENC supports H.264/HEVC, NOT VP9/AV1), and manual codec preference.
 */
export function resolveDesktopCodecForActiveGpu(params: {
  preferredCodec: DesktopCodecPreference;
  gpuPreference: DesktopGpuPreference;
  hardwareMode?: HardwareAccelerationMode;
  sysTelemetry: DesktopSystemTelemetryPayload | null;
  hwReport: HardwareCapabilitiesReport | null;
  transport: 'livekit' | 'p2p';
}): {
  effectiveCodec: DesktopCodecPreference;
  p2pPrimaryCodec: SupportedVideoCodec;
  forcedSoftware: boolean;
  reason: string | null;
} {
  const {
    preferredCodec,
    gpuPreference,
    hardwareMode = 'auto',
    sysTelemetry,
    hwReport,
    transport,
  } = params;

  const softwareForcedByConfig =
    gpuPreference === 'cpu' || hardwareMode === 'disabled';

  if (softwareForcedByConfig) {
    // In explicit CPU mode, avoid slow OpenH264 when preferredCodec is 'h264' (preserve VP8 CPU contract).
    // When hardwareMode is 'disabled' with a non-CPU profile and the user explicitly pinned a codec, honor it transparently.
    if (
      preferredCodec !== 'auto' &&
      !(gpuPreference === 'cpu' && preferredCodec === 'h264')
    ) {
      const detail = hwReport?.codecs.find((c) => c.codec === preferredCodec);
      const senderOk = detail ? detail.senderSupported : preferredCodec !== 'h265';
      if (senderOk) {
        const p2pCodec: SupportedVideoCodec =
          preferredCodec === 'h265' ? 'vp8' : preferredCodec;
        return {
          effectiveCodec: preferredCodec === 'h265' ? 'auto' : preferredCodec,
          p2pPrimaryCodec: p2pCodec,
          forcedSoftware: true,
          reason: `Aceleração de hardware desativada — respeitando codec solicitado (${p2pCodec.toUpperCase()}) em software.`,
        };
      }
    }
    return {
      effectiveCodec: 'auto',
      p2pPrimaryCodec: 'vp8',
      forcedSoftware: true,
      reason:
        gpuPreference === 'cpu'
          ? 'Modo CPU/software ativo — priorizando política de software (VP8 com fallback compatível).'
          : 'Aceleração de hardware desativada — ignorando suporte de hardware da GPU e priorizando política de software (VP8 com fallback compatível).',
    };
  }

  const adapters = sysTelemetry?.gpu?.adapters ?? [];
  const selection = sysTelemetry?.gpu?.selection ?? null;
  const activeAdapter =
    (selection?.activeElectronGpuId
      ? adapters.find((a) => a.id === selection.activeElectronGpuId)
      : null) ??
    adapters.find((a) => a.activeInElectron) ??
    (selection?.selectedGpuId
      ? adapters.find((a) => a.id === selection.selectedGpuId)
      : null) ??
    null;

  // If the user pinned a specific codec, honor it unless that codec is impossible in WebRTC sender
  if (preferredCodec !== 'auto') {
    const detail = hwReport?.codecs.find((c) => c.codec === preferredCodec);
    const senderOk = detail ? detail.senderSupported : preferredCodec !== 'h265';
    if (senderOk) {
      const p2pCodec: SupportedVideoCodec =
        preferredCodec === 'h265' ? 'h264' : preferredCodec;
      return {
        effectiveCodec: preferredCodec,
        p2pPrimaryCodec: p2pCodec,
        forcedSoftware: false,
        reason: null,
      };
    }
  }

  if (activeAdapter && activeAdapter.kind !== 'software' && activeAdapter.encodeCapabilities.supported) {
    // NVIDIA NVENC (especially RTX 3050 / 30xx / 20xx / 16xx) accelerates H.264 & HEVC, NOT VP9/AV1.
    // Prioritizing H.264 guarantees real NVENC hardware encoding instead of CPU fallback.
    if (activeAdapter.vendor === 'nvidia') {
      return {
        effectiveCodec: 'h264',
        p2pPrimaryCodec: 'h264',
        forcedSoftware: false,
        reason: `Priorizando H.264 para ${activeAdapter.name} (${activeAdapter.encoderFamily}).`,
      };
    }
    if (activeAdapter.vendor === 'amd') {
      // H.264 AMF has universal viewer decode + reliable low-latency Windows MediaFoundation VEA
      return {
        effectiveCodec: 'h264',
        p2pPrimaryCodec: 'h264',
        forcedSoftware: false,
        reason: `Priorizando H.264 para ${activeAdapter.name} (${activeAdapter.encoderFamily}).`,
      };
    }
    if (activeAdapter.vendor === 'intel') {
      const h264Ready = activeAdapter.encodeCapabilities.h264;
      const vp9Ready = activeAdapter.encodeCapabilities.vp9;
      const chosen: SupportedVideoCodec = h264Ready ? 'h264' : vp9Ready ? 'vp9' : 'vp8';
      return {
        effectiveCodec: chosen === 'vp8' ? 'auto' : chosen,
        p2pPrimaryCodec: chosen,
        forcedSoftware: chosen === 'vp8',
        reason: `Priorizando ${chosen.toUpperCase()} para ${activeAdapter.name} (${activeAdapter.encoderFamily}).`,
      };
    }
  }

  const fallbackP2p: SupportedVideoCodec =
    transport === 'p2p' && hwReport?.preferredHardwareCodec && hwReport.preferredHardwareCodec !== 'h265'
      ? hwReport.preferredHardwareCodec
      : 'h264';

  return {
    effectiveCodec: preferredCodec,
    p2pPrimaryCodec: fallbackP2p,
    forcedSoftware: false,
    reason: null,
  };
}

export interface CodecAccelerationTransparency {
  requestedCodec: string;
  negotiatedCodec: string;
  activeEncoder: string;
  requestedHardwareAcceleration: 'auto' | 'enabled' | 'disabled';
  effectiveHardwareAcceleration: 'hardware' | 'software' | 'unknown';
}

export function buildCodecAccelerationTransparency(input: {
  requestedCodec?: string | null;
  negotiatedCodec?: string | null;
  encoderImplementation?: string | null;
  requestedHardwareMode: HardwareAccelerationMode;
  effectiveEncoderMode?: 'hardware' | 'software' | 'unknown' | null;
}): CodecAccelerationTransparency {
  return {
    requestedCodec: input.requestedCodec ? input.requestedCodec.toUpperCase() : 'AUTO',
    negotiatedCodec: input.negotiatedCodec ? input.negotiatedCodec.toUpperCase() : 'Não negociado',
    activeEncoder: input.encoderImplementation?.trim() || 'Indisponível',
    requestedHardwareAcceleration: input.requestedHardwareMode,
    effectiveHardwareAcceleration: input.effectiveEncoderMode ?? 'unknown',
  };
}

/**
 * Computes an automatic intelligent Desktop Performance Profile recommendation
 * based on detected GPU, monitor resolution/Hz, and WebRTC hardware probes.
 */
export function buildRecommendedDesktopProfile(
  hwReport: HardwareCapabilitiesReport | null,
  sysTelemetry: DesktopSystemTelemetryPayload | null,
  currentCaptureEngine: DesktopCaptureEngine = 'wgc',
  currentGpuPreference: DesktopGpuPreference = 'auto',
): DesktopPerformanceProfile {
  const hwAvailable =
    currentGpuPreference !== 'cpu' &&
    Boolean(
      sysTelemetry?.gpu.hardwareEncodeAvailable ||
        hwReport?.encodeHardwareSupported === true,
    );
  const maxHeight = sysTelemetry?.displays.maxHeight ?? 1080;
  const maxHz = sysTelemetry?.displays.maxRefreshRateHz ?? 60;

  let quality: StreamQuality = '1080p';
  if (hwAvailable && maxHeight >= 1440) {
    quality = '1440p';
  } else if (!hwAvailable) {
    quality = '720p';
  }

  let fps: StreamFps = 60;
  if (hwAvailable && maxHz >= 120) {
    fps = 60; // Safe automatic default (120 FPS explicitly selectable when user wants high-Hz)
  } else if (!hwAvailable) {
    fps = 30;
  }

  const bounds = getDesktopBitrateBounds(quality, fps);

  return {
    mode: 'auto',
    captureEngine: currentCaptureEngine,
    preferredCodec: 'auto',
    quality,
    fps,
    bitrateMode: 'auto',
    manualBitrateMbps: bounds.recommendedMbps,
    hardwareAcceleration: currentGpuPreference === 'cpu' ? 'disabled' : 'auto',
    gpuPreference: currentGpuPreference,
  };
}

/**
 * Evaluates Configured vs Achieved live telemetry and generates clear, honest
 * diagnostic alerts (never hiding bottlenecks or silently masking SW fallback).
 */
export function evaluateDesktopLiveComparison(params: {
  configuredQuality: StreamQuality;
  configuredFps: StreamFps;
  configuredBitrateBps: number;
  configuredCodec: DesktopCodecPreference;
  hardwareMode: HardwareAccelerationMode;
  gpuPreference?: DesktopGpuPreference;
  diagnostics: LiveEncoderDiagnostics | null;
  sysTelemetry: DesktopSystemTelemetryPayload | null;
  connectionStateLabel: string;
}): DesktopLiveComparison {
  const {
    configuredQuality,
    configuredFps,
    configuredBitrateBps,
    configuredCodec,
    hardwareMode,
    gpuPreference = hardwareMode === 'disabled' ? 'cpu' : 'auto',
    diagnostics,
    sysTelemetry,
    connectionStateLabel,
  } = params;

  const configuredResolution = formatStreamQualityLabel(configuredQuality);
  const capturedResolution =
    diagnostics?.sourceWidth && diagnostics?.sourceHeight
      ? `${diagnostics.sourceWidth}×${diagnostics.sourceHeight}`
      : 'Aguardando...';
  const achievedResolution =
    diagnostics?.txWidth && diagnostics?.txHeight
      ? `${diagnostics.txWidth}×${diagnostics.txHeight}`
      : 'Aguardando...';
  const packetLossPercent =
    typeof diagnostics?.packetLossRate === 'number' &&
    Number.isFinite(diagnostics.packetLossRate)
      ? Math.round(Math.max(0, diagnostics.packetLossRate) * 1000) / 10
      : null;
  const qualityLimitationReason = diagnostics?.qualityLimitationReason ?? null;

  const captureFps =
    diagnostics?.mediaSourceFps ?? diagnostics?.captureFps ?? null;
  const encodeFps = diagnostics?.encodeFps ?? null;
  const encodeTimeMs = diagnostics?.encodeTimeMs ?? null;
  const sentFps = diagnostics?.sentFps ?? diagnostics?.encodeFps ?? null;
  const configuredBitrateMbps = Math.round((configuredBitrateBps / 1_000_000) * 10) / 10;
  const effectiveBitrateMbps =
    typeof diagnostics?.bitrateBps === 'number' && diagnostics.bitrateBps > 0
      ? Math.round((diagnostics.bitrateBps / 1_000_000) * 10) / 10
      : null;

  const activeCodec = diagnostics?.codec
    ? diagnostics.codec.toUpperCase()
    : 'Aguardando...';
  const encoderImplementation =
    diagnostics?.encoderImplementation || 'Aguardando leitura WebRTC';

  const selection = sysTelemetry?.gpu?.selection ?? null;
  const adapters = sysTelemetry?.gpu?.adapters ?? [];
  const activeAdapter =
    (selection?.activeElectronGpuId
      ? adapters.find((a) => a.id === selection.activeElectronGpuId)
      : null) ??
    adapters.find((a) => a.activeInElectron) ??
    null;

  const activeGpuFamily =
    activeAdapter?.encoderFamily ||
    sysTelemetry?.gpu?.hardwareEncoderFamily ||
    'GPU';

  const implLower = encoderImplementation.toLowerCase();
  const isMixedSimulcast =
    implLower.includes('simulcastencoderadapter') &&
    (implLower.includes('openh264') || implLower.includes('libvpx'));

  const encoderModeLabel =
    isMixedSimulcast
      ? 'Híbrido (HW + CPU simulcast)'
      : diagnostics?.encoderMode === 'hardware'
        ? `Hardware (${activeGpuFamily})`
        : diagnostics?.encoderMode === 'software'
          ? 'Software (CPU)'
          : 'Verificando...';

  const gpuPreferenceLabel = getDesktopGpuPreferenceLabel(gpuPreference);
  const selectedGpuLabel =
    gpuPreference === 'cpu'
      ? 'CPU / Software'
      : selection?.selectedGpuName || sysTelemetry?.gpu?.renderer || 'Detectando GPU...';
  const activeElectronGpuLabel =
    selection?.activeElectronGpuName || sysTelemetry?.gpu?.renderer || 'Detectando GPU...';
  const captureGpuLabel =
    selection?.captureGpuName || activeElectronGpuLabel || 'Detectando GPU...';

  const vramUsageMb =
    activeAdapter?.vramUsageMb ?? sysTelemetry?.gpu?.vramUsageMb ?? null;
  const vramBudgetMb =
    activeAdapter?.vramBudgetMb ??
    activeAdapter?.vramMb ??
    sysTelemetry?.gpu?.vramBudgetMb ??
    sysTelemetry?.gpu?.vramMb ??
    null;
  const vramUsagePercent =
    activeAdapter?.vramUsagePercent ?? sysTelemetry?.gpu?.vramUsagePercent ?? null;

  const gpuUsageLabel =
    vramUsageMb !== null && vramBudgetMb !== null && vramBudgetMb > 0
      ? `VRAM ${vramUsageMb}/${vramBudgetMb} MB${vramUsagePercent !== null ? ` (${vramUsagePercent}%)` : ''}`
      : typeof sysTelemetry?.cpu?.gpuProcessCpuPercent === 'number'
        ? `Proc. GPU ${sysTelemetry.cpu.gpuProcessCpuPercent}% CPU (VRAM indisponível)`
        : 'Indisponível';

  const gpuMismatchDetected = Boolean(selection?.gpuMismatchDetected);
  const crossAdapterCopyLikely = Boolean(selection?.crossAdapterCopyLikely);
  const vramContentionRisk =
    selection?.vramContentionRisk ??
    (vramUsagePercent === null
      ? 'unknown'
      : vramUsagePercent >= 85
        ? 'high'
        : vramUsagePercent >= 70
          ? 'moderate'
          : 'low');
  const gpuEngineMetricsLabel =
    selection?.gpuEngineMetrics?.status === 'measured'
      ? 'Medido'
      : 'Indisponível (sem PDH Windows)';
  const hybridGuidance = selection?.hybridGuidance ?? null;
  const effectiveResourceState = sysTelemetry?.resourcePolicy?.effectiveState ?? null;
  const resourceStateLabel =
    effectiveResourceState === 'broadcasting'
      ? 'Transmitindo (anti-throttle ativo)'
      : effectiveResourceState === 'watching'
        ? 'Assistindo (anti-throttle ativo)'
        : effectiveResourceState === 'minimized-tray'
          ? 'Bandeja (economia máxima)'
          : effectiveResourceState === 'idle'
            ? 'Idle (economia GPU)'
            : 'Indisponível';
  const gpuRequiresRestart = Boolean(selection?.requiresRestart);

  const softwareFallbackActive = Boolean(
    (diagnostics?.encoderMode === 'software' || isMixedSimulcast) &&
      gpuPreference !== 'cpu' &&
      hardwareMode !== 'disabled',
  );

  let softwareFallbackReason: string | null = null;
  if (gpuPreference === 'cpu' || hardwareMode === 'disabled') {
    softwareFallbackReason = 'Codificação por CPU/software selecionada manualmente nas configurações.';
  } else if (isMixedSimulcast) {
    softwareFallbackReason = `Simulcast híbrido detectado (${encoderImplementation}): parte das camadas caiu para CPU (OpenH264).`;
  } else if (softwareFallbackActive) {
    if (gpuMismatchDetected) {
      softwareFallbackReason = `GPU selecionada (${selectedGpuLabel}) diverge da GPU ativa no Electron (${activeElectronGpuLabel}) — reinicie o app para ativar ${selection?.selectedEncoderFamily || 'hardware'}.`;
    } else if (
      activeAdapter?.vendor === 'nvidia' &&
      (activeCodec === 'VP9' || activeCodec === 'VP8' || (activeCodec === 'AV1' && !activeAdapter.encodeCapabilities.av1))
    ) {
      softwareFallbackReason = `Codec ${activeCodec} não tem encoder NVENC nesta GPU (${activeAdapter.name}) — usando CPU (${encoderImplementation}). Selecione H.264 para NVENC.`;
    } else if (selection?.fallbackReason) {
      softwareFallbackReason = selection.fallbackReason;
    } else {
      softwareFallbackReason = `WebRTC/Electron recorreu a software (${encoderImplementation}) no codec ${activeCodec}. Verifique o driver da GPU e aceleração de hardware do Windows.`;
    }
  } else if (selection?.fallbackReason) {
    softwareFallbackReason = selection.fallbackReason;
  }

  const alerts: DesktopLiveHealthAlert[] = [];

  const fpsRatio =
    typeof sentFps === 'number' && configuredFps > 0
      ? Number((sentFps / configuredFps).toFixed(2))
      : null;

  // 0a. GPU mismatch / restart required alert (e.g., RTX 3050 selected, Electron started on Intel iGPU)
  if (gpuMismatchDetected) {
    alerts.push({
      id: 'gpu-adapter-mismatch',
      severity: 'warning',
      title: 'GPU ativa diferente da GPU selecionada',
      detail: `Selecionada: ${selectedGpuLabel} • Ativa no processo Electron: ${activeElectronGpuLabel}. Reinicie o BLACK STREAM para que o Chromium/D3D11 utilize a GPU selecionada.`,
    });
  } else if (gpuRequiresRestart) {
    alerts.push({
      id: 'gpu-preference-restart',
      severity: 'info',
      title: 'Reinicie o app para aplicar a seleção de GPU',
      detail: `Preferência salva: ${gpuPreferenceLabel}. Reinicie o BLACK STREAM para aplicar no motor gráfico D3D11/WebRTC.`,
    });
  }

  // 0b. Cross-adapter copy warning (display GPU != active Electron/encoder GPU)
  if (crossAdapterCopyLikely) {
    alerts.push({
      id: 'gpu-cross-adapter-copy',
      severity: 'warning',
      title: 'Cópia entre GPUs detectada (Captura ≠ Encoder)',
      detail: `Captura em ${captureGpuLabel} e compositor/encoder do app em ${activeElectronGpuLabel}. A cópia entre GPUs via PCIe pode limitar a captura em ~30–40 FPS sob carga de jogo.`,
    });
  }

  // 0c. High VRAM pressure on active GPU (common on 6 GB GPUs during heavy 3D games)
  if (vramUsagePercent !== null && vramUsagePercent >= 85) {
    alerts.push({
      id: 'gpu-vram-pressure',
      severity: 'warning',
      title: 'Uso elevado de VRAM na GPU ativa',
      detail: `VRAM medida em ${vramUsageMb}/${vramBudgetMb} MB (${vramUsagePercent}%). Próximo do limite, a captura WGC e o encoder disputam memória com o jogo.`,
    });
  }

  // 0d. High bitrate increasing encode time on 1080p
  if (
    configuredQuality === '1080p' &&
    effectiveBitrateMbps !== null &&
    effectiveBitrateMbps >= 20 &&
    encodeTimeMs !== null &&
    encodeTimeMs >= 9
  ) {
    alerts.push({
      id: 'high-bitrate-encode-pressure',
      severity: 'warning',
      title: 'Bitrate elevado pressionando o tempo de codificação',
      detail: `Bitrate efetivo em ${effectiveBitrateMbps} Mbps com codificação em ${encodeTimeMs.toFixed(1).replace('.', ',')} ms/frame. Em 1080p60 com jogos pesados, reduzir para 10–15 Mbps ajuda a manter 60 FPS estáveis.`,
    });
  }

  // 1. Capture FPS below configured FPS (WGC/DXGI or game FPS cap)
  if (
    typeof captureFps === 'number' &&
    captureFps > 2 &&
    captureFps < configuredFps * 0.8
  ) {
    alerts.push({
      id: 'capture-fps-cap',
      severity: 'warning',
      title: 'Captura abaixo do FPS configurado',
      detail: `Configurado: ${configuredFps} FPS • Captura real: ${Math.round(captureFps)} FPS. Verifique a taxa do monitor (${sysTelemetry?.displays.maxRefreshRateHz ?? 60} Hz) ou o FPS do jogo.`,
    });
  }

  // 2. Sent FPS significantly below capture/configured FPS
  if (
    typeof sentFps === 'number' &&
    sentFps > 1 &&
    sentFps < configuredFps * 0.78 &&
    (captureFps === null || sentFps < captureFps * 0.85)
  ) {
    alerts.push({
      id: 'encoder-fps-drop',
      severity: 'critical',
      title: 'FPS enviado abaixo do alvo',
      detail: `Enviando ${Math.round(sentFps)} FPS de ${configuredFps} FPS configurados (${diagnostics?.qualityLimitationReason ? `motivo WebRTC: ${diagnostics.qualityLimitationReason}` : 'carga de codificação ou rede'}).`,
    });
  }

  // 3. Hardware requested/auto but running Software CPU
  if (softwareFallbackActive) {
    alerts.push({
      id: 'hw-fallback-software',
      severity: 'warning',
      title: isMixedSimulcast
        ? 'Simulcast parcialmente em Software (CPU)'
        : 'Fallback automático para Software (CPU)',
      detail:
        softwareFallbackReason ||
        `Aceleração por hardware não ficou ativa no codec ${activeCodec} (${encoderImplementation}). Para usar ${activeGpuFamily}, teste H.264 ou verifique o driver de vídeo.`,
    });
  }

  // 4. High latency / RTT
  if (typeof diagnostics?.rttMs === 'number' && diagnostics.rttMs >= 160) {
    alerts.push({
      id: 'high-rtt',
      severity: diagnostics.rttMs >= 260 ? 'critical' : 'warning',
      title: 'Latência elevada na conexão',
      detail: `RTT medido em ${Math.round(diagnostics.rttMs)} ms. Bitrate alto em conexão instável pode causar atraso para espectadores.`,
    });
  }

  // 5. High Electron app CPU load
  if (
    typeof sysTelemetry?.cpu.appCpuPercent === 'number' &&
    sysTelemetry.cpu.appCpuPercent >= 45
  ) {
    alerts.push({
      id: 'high-app-cpu',
      severity: 'warning',
      title: 'Uso elevado de CPU pelo aplicativo',
      detail: `BLACK STREAM está usando ${sysTelemetry.cpu.appCpuPercent}% de CPU (${sysTelemetry.cpu.gpuProcessCpuPercent}% no processo GPU).`,
    });
  }

  const targetHeight = QUALITY_PRESETS[configuredQuality].height;
  // 0. Honest resolution diagnostics (capture vs sent vs configured target)
  if (
    typeof diagnostics?.sourceHeight === 'number' &&
    diagnostics.sourceHeight > 0 &&
    diagnostics.sourceHeight < targetHeight * 0.88
  ) {
    alerts.push({
      id: 'capture-resolution-below-target',
      severity: 'warning',
      title: 'Captura abaixo da resolução configurada',
      detail: `Configurado: ${configuredResolution} • Captura real: ${capturedResolution}. No Windows, janelas fora de tela cheia ou escala DPI (125%/150%) podem entregar menos pixels que o monitor.`,
    });
  } else if (
    typeof diagnostics?.txHeight === 'number' &&
    diagnostics.txHeight > 0 &&
    diagnostics.txHeight < targetHeight * 0.88
  ) {
    const reasonHint =
      qualityLimitationReason && qualityLimitationReason !== 'none'
        ? `Motivo WebRTC: ${qualityLimitationReason}.`
        : 'Redução aplicada pelo codificador ou controle de banda.';
    alerts.push({
      id: 'sent-resolution-downscaled',
      severity: 'warning',
      title: 'Resolução enviada reduzida abaixo do alvo',
      detail: `Capturada: ${capturedResolution} • Enviada: ${achievedResolution} (alvo: ${configuredResolution}). ${reasonHint}`,
    });
  }

  // 4b. Packet loss warning
  if (typeof packetLossPercent === 'number' && packetLossPercent >= 2) {
    alerts.push({
      id: 'packet-loss-elevated',
      severity: packetLossPercent >= 5 ? 'critical' : 'warning',
      title: 'Perda de pacotes detectada no envio',
      detail: `Perda medida via WebRTC: ${packetLossPercent.toFixed(1).replace('.', ',')}% (RTT: ${diagnostics?.rttMs !== null && diagnostics?.rttMs !== undefined ? `${Math.round(diagnostics.rttMs)} ms` : '—'}).`,
    });
  }

  // 6. Restart pending for Capture Engine change
  if (sysTelemetry?.captureEngine.requiresRestart) {
    alerts.push({
      id: 'capture-engine-restart',
      severity: 'info',
      title: 'Reinicie o app para aplicar o motor de captura',
      detail: `Motor ativo nesta sessão: ${sysTelemetry.captureEngine.activeBackendLabel}. Reinicie o BLACK STREAM para alternar para ${sysTelemetry.captureEngine.configured.toUpperCase()}.`,
    });
  }

  // Classify primary FPS bottleneck transparently: CPU vs GPU vs Capture vs Network
  let bottleneckCategory: DesktopLiveComparison['bottleneckCategory'] = 'none';
  let bottleneckLabel = 'Sem gargalo ativo';
  let bottleneckDetail: string | null = null;

  const isLowSentFps =
    typeof sentFps === 'number' && sentFps > 0 && sentFps < configuredFps * 0.8;
  const isLowCaptureFps =
    typeof captureFps === 'number' && captureFps > 0 && captureFps < configuredFps * 0.8;
  const isSlowEncode =
    typeof encodeTimeMs === 'number' &&
    configuredFps > 0 &&
    encodeTimeMs > (1000 / configuredFps) * 1.15;
  const isNetworkLimited =
    qualityLimitationReason === 'bandwidth' ||
    (typeof packetLossPercent === 'number' && packetLossPercent >= 3) ||
    (typeof diagnostics?.rttMs === 'number' && diagnostics.rttMs >= 220);

  if (softwareFallbackActive && (isLowSentFps || isSlowEncode)) {
    bottleneckCategory = 'cpu';
    bottleneckLabel = 'Gargalo em CPU (Software)';
    bottleneckDetail = `Codificação em software (${encoderImplementation})${encodeTimeMs !== null ? ` levando ${encodeTimeMs.toFixed(1).replace('.', ',')} ms/frame` : ''}. Ative H.264 em hardware (${activeGpuFamily}).`;
  } else if (isNetworkLimited) {
    bottleneckCategory = 'network';
    bottleneckLabel = 'Gargalo de Rede';
    bottleneckDetail = `Conexão limitando envio (perda: ${packetLossPercent !== null ? `${packetLossPercent.toFixed(1).replace('.', ',')}%` : '—'}, RTT: ${diagnostics?.rttMs !== null && diagnostics?.rttMs !== undefined ? `${Math.round(diagnostics.rttMs)} ms` : '—'}).`;
  } else if (isLowCaptureFps && !isSlowEncode) {
    bottleneckCategory = 'capture';
    bottleneckLabel = 'Gargalo na Captura';
    bottleneckDetail = `Captura entregando ${Math.round(captureFps!)} FPS de ${configuredFps} FPS solicitados (${sysTelemetry?.captureEngine.activeBackendLabel ?? 'WGC'}).`;
  } else if (
    (qualityLimitationReason === 'cpu' || isSlowEncode) &&
    diagnostics?.encoderMode === 'software'
  ) {
    bottleneckCategory = 'cpu';
    bottleneckLabel = 'Gargalo em CPU';
    bottleneckDetail = `Processador sobrecarregado na codificação (${encodeTimeMs !== null ? `${encodeTimeMs.toFixed(1).replace('.', ',')} ms/frame` : 'limite CPU'}).`;
  } else if (isLowSentFps || isSlowEncode) {
    bottleneckCategory = 'gpu';
    bottleneckLabel = 'Gargalo na GPU / Encoder';
    bottleneckDetail = `Encoder ${activeGpuFamily} entregando ${encodeFps !== null ? Math.round(encodeFps) : sentFps !== null ? Math.round(sentFps) : '—'} FPS de ${configuredFps} FPS solicitados${encodeTimeMs !== null ? ` (${encodeTimeMs.toFixed(1).replace('.', ',')} ms/frame)` : ''}.`;
  }

  const overallStatus: DesktopLiveComparison['overallStatus'] = alerts.some(
    (a) => a.severity === 'critical',
  )
    ? 'degraded'
    : alerts.some((a) => a.severity === 'warning')
      ? 'warning'
      : 'optimal';

  return {
    configuredResolution,
    capturedResolution,
    achievedResolution,
    configuredFps,
    captureFps,
    captureIntervalMs:
      typeof captureFps === 'number' && captureFps > 0
        ? Number((1000 / captureFps).toFixed(1))
        : null,
    encodeFps,
    encodeTimeMs,
    packetSendDelayMs: diagnostics?.packetSendDelayMs ?? null,
    keyFramesEncoded: diagnostics?.keyFramesEncoded ?? null,
    sentFps,
    configuredBitrateMbps,
    effectiveBitrateMbps,
    configuredCodec:
      configuredCodec === 'auto' ? 'Auto' : configuredCodec.toUpperCase(),
    activeCodec,
    encoderModeLabel,
    encoderImplementation,
    captureBackendLabel:
      sysTelemetry?.captureEngine.activeBackendLabel ??
      'Windows Graphics Capture (WGC + D3D11)',
    rttMs: diagnostics?.rttMs ?? null,
    jitterMs: diagnostics?.jitterMs ?? null,
    packetLossPercent,
    qualityLimitationReason,
    droppedFrames: diagnostics?.framesDropped ?? null,
    appCpuPercent: sysTelemetry?.cpu.appCpuPercent ?? null,
    gpuProcessCpuPercent: sysTelemetry?.cpu.gpuProcessCpuPercent ?? null,
    rendererProcessCpuPercent: sysTelemetry?.cpu.rendererProcessCpuPercent ?? null,
    gpuName: activeElectronGpuLabel,
    gpuEncodeStatus: sysTelemetry?.gpu.videoEncodeStatus ?? 'unknown',
    gpuPreferenceLabel,
    selectedGpuLabel,
    activeElectronGpuLabel,
    captureGpuLabel,
    gpuUsageLabel,
    vramUsageMb,
    vramBudgetMb,
    vramUsagePercent,
    gpuMismatchDetected,
    crossAdapterCopyLikely,
    vramContentionRisk,
    gpuEngineMetricsLabel,
    hybridGuidance,
    resourceStateLabel,
    gpuRequiresRestart,
    softwareFallbackActive,
    softwareFallbackReason,
    connectionStateLabel,
    fpsRatio,
    bottleneckCategory,
    bottleneckLabel,
    bottleneckDetail,
    overallStatus,
    alerts,
  };
}

export function resolveDesktopEffectiveBitrateBps(
  profile: DesktopPerformanceProfile,
): number {
  if (profile.bitrateMode === 'manual') {
    const clamped = Math.min(
      MAX_DESKTOP_MANUAL_BITRATE_MBPS,
      Math.max(MIN_MANUAL_BITRATE_MBPS, Math.round(profile.manualBitrateMbps)),
    );
    return clamped * 1_000_000;
  }
  return getBitrateForPreset(profile.quality, profile.fps);
}
