import type {
  EncoderExecutionMode,
  GpuAdapterInfo,
  HardwareCapabilitiesReport,
  HardwareEncoderVerification,
  HardwareEncoderVerificationStatus,
} from '../hardwareAcceleration';
import { evaluateHardwareEncoderVerification } from '../hardwareAcceleration';
import type {
  HardwareAccelerationMode,
  StreamFps,
  StreamQuality,
  SupportedVideoCodec,
} from '../../shared/types';
import type {
  BlackHardwareProfile,
  HardwareEncoderFamily,
} from './hardwareDetection';
import {
  buildBlackHardwareProfileFromReport,
  inferHardwareEncoderFamily,
} from './hardwareDetection';

export type UniversalEncoderVerificationStatus =
  | 'nvidia-nvenc-confirmed'
  | 'amd-amf-confirmed'
  | 'intel-qsv-confirmed'
  | 'apple-videotoolbox-confirmed'
  | 'hardware-confirmed'
  | 'mixed-simulcast'
  | 'software-cpu'
  | 'unconfirmed';

export interface UniversalEncoderVerification {
  status: UniversalEncoderVerificationStatus;
  legacyStatus: HardwareEncoderVerificationStatus;
  verifiedHardware: boolean;
  verifiedVendorFamily: HardwareEncoderFamily;
  isNvidiaNvenc: boolean;
  isAmdAmf: boolean;
  isIntelQuickSync: boolean;
  isAppleVideoToolbox: boolean;
  isSoftwareCpu: boolean;
  isMixedSimulcast: boolean;
  encoderImplementation: string | null;
  codec: string | null;
  notice: string | null;
}

export interface UniversalCodecRankEntry {
  codec: SupportedVideoCodec;
  score: number;
  expectedHardware: boolean;
  preferredFamily: HardwareEncoderFamily;
  viewerCompatibility: 'universal' | 'wide' | 'modern';
  reason: string;
}

export interface UniversalEncoderSelectionPlan {
  rankedCodecs: UniversalCodecRankEntry[];
  primaryCodec: SupportedVideoCodec;
  backupCodec: SupportedVideoCodec;
  transport: 'livekit' | 'p2p';
  hardwareMode: HardwareAccelerationMode;
  summary: string;
}

/**
 * Inspects real live WebRTC outbound-rtp encoder telemetry and verifies whether
 * GPU hardware encoding is genuinely active — strictly from live stats, never
 * assuming a detected GPU is actively encoding.
 */
export function verifyActiveEncoderFromStats(
  gpu: GpuAdapterInfo | null,
  live: {
    encoderMode: EncoderExecutionMode;
    encoderImplementation: string | null;
    codec: string | null;
    encodeTimeMs: number | null;
    encodeFps: number | null;
    powerEfficientEncoder?: boolean | null;
  },
): UniversalEncoderVerification {
  const base: HardwareEncoderVerification = evaluateHardwareEncoderVerification(gpu, live);
  const impl = live.encoderImplementation?.trim() || null;
  const implLower = (impl || '').toLowerCase();

  if (base.status === 'mixed-simulcast') {
    return {
      status: 'mixed-simulcast',
      legacyStatus: base.status,
      verifiedHardware: false,
      verifiedVendorFamily: 'unknown',
      isNvidiaNvenc: false,
      isAmdAmf: false,
      isIntelQuickSync: false,
      isAppleVideoToolbox: false,
      isSoftwareCpu: false,
      isMixedSimulcast: true,
      encoderImplementation: impl,
      codec: live.codec,
      notice: base.notice,
    };
  }

  if (base.status === 'software-cpu') {
    return {
      status: 'software-cpu',
      legacyStatus: base.status,
      verifiedHardware: false,
      verifiedVendorFamily: 'cpu-software',
      isNvidiaNvenc: false,
      isAmdAmf: false,
      isIntelQuickSync: false,
      isAppleVideoToolbox: false,
      isSoftwareCpu: true,
      isMixedSimulcast: false,
      encoderImplementation: impl,
      codec: live.codec,
      notice: base.notice,
    };
  }

  if (base.status === 'unconfirmed') {
    return {
      status: 'unconfirmed',
      legacyStatus: base.status,
      verifiedHardware: false,
      verifiedVendorFamily: 'unknown',
      isNvidiaNvenc: false,
      isAmdAmf: false,
      isIntelQuickSync: false,
      isAppleVideoToolbox: false,
      isSoftwareCpu: false,
      isMixedSimulcast: false,
      encoderImplementation: impl,
      codec: live.codec,
      notice: base.notice,
    };
  }

  // Hardware confirmed by live getStats()
  const isVideoToolboxImpl = implLower.includes('videotoolbox') || implLower.includes('vtcompression');
  const isNvencImpl = implLower.includes('nvenc') || implLower.includes('nvidia');
  const isAmfImpl = implLower.includes('amf') || implLower.includes('vcn') || implLower.includes('amd');
  const isQsvImpl = implLower.includes('qsv') || implLower.includes('quicksync') || implLower.includes('intel');

  if (base.verifiedNvidiaNvenc || isNvencImpl) {
    return {
      status: 'nvidia-nvenc-confirmed',
      legacyStatus: 'nvidia-nvenc-confirmed',
      verifiedHardware: true,
      verifiedVendorFamily: 'nvidia-nvenc',
      isNvidiaNvenc: true,
      isAmdAmf: false,
      isIntelQuickSync: false,
      isAppleVideoToolbox: false,
      isSoftwareCpu: false,
      isMixedSimulcast: false,
      encoderImplementation: impl,
      codec: live.codec,
      notice: null,
    };
  }

  if (isVideoToolboxImpl || (gpu?.vendor === 'Apple' && !gpu.isSoftwareRenderer)) {
    return {
      status: 'apple-videotoolbox-confirmed',
      legacyStatus: 'hardware-confirmed',
      verifiedHardware: true,
      verifiedVendorFamily: 'apple-videotoolbox',
      isNvidiaNvenc: false,
      isAmdAmf: false,
      isIntelQuickSync: false,
      isAppleVideoToolbox: true,
      isSoftwareCpu: false,
      isMixedSimulcast: false,
      encoderImplementation: impl,
      codec: live.codec,
      notice: null,
    };
  }

  if (isAmfImpl || (gpu?.vendor === 'AMD' && !gpu.isSoftwareRenderer)) {
    return {
      status: 'amd-amf-confirmed',
      legacyStatus: 'hardware-confirmed',
      verifiedHardware: true,
      verifiedVendorFamily: 'amd-amf-vcn',
      isNvidiaNvenc: false,
      isAmdAmf: true,
      isIntelQuickSync: false,
      isAppleVideoToolbox: false,
      isSoftwareCpu: false,
      isMixedSimulcast: false,
      encoderImplementation: impl,
      codec: live.codec,
      notice: null,
    };
  }

  if (isQsvImpl || (gpu?.vendor === 'Intel' && !gpu.isSoftwareRenderer)) {
    return {
      status: 'intel-qsv-confirmed',
      legacyStatus: 'hardware-confirmed',
      verifiedHardware: true,
      verifiedVendorFamily: 'intel-quicksync',
      isNvidiaNvenc: false,
      isAmdAmf: false,
      isIntelQuickSync: true,
      isAppleVideoToolbox: false,
      isSoftwareCpu: false,
      isMixedSimulcast: false,
      encoderImplementation: impl,
      codec: live.codec,
      notice: null,
    };
  }

  return {
    status: 'hardware-confirmed',
    legacyStatus: 'hardware-confirmed',
    verifiedHardware: true,
    verifiedVendorFamily: 'generic-hardware',
    isNvidiaNvenc: false,
    isAmdAmf: false,
    isIntelQuickSync: false,
    isAppleVideoToolbox: false,
    isSoftwareCpu: false,
    isMixedSimulcast: false,
    encoderImplementation: impl,
    codec: live.codec,
    notice: null,
  };
}

/**
 * Evaluates and ranks available codecs universally across NVIDIA, AMD, Intel,
 * Apple Silicon, and CPU software environments, factoring in target quality/FPS,
 * transport (LiveKit SFU vs P2P direct), and viewer decode compatibility.
 */
export function selectUniversalEncoderPlan(params: {
  hardwareProfile?: BlackHardwareProfile | null;
  caps?: HardwareCapabilitiesReport | null;
  hardwareMode: HardwareAccelerationMode;
  targetQuality: StreamQuality;
  targetFps: StreamFps;
  transport: 'livekit' | 'p2p';
  avoidCodecs?: ReadonlySet<SupportedVideoCodec>;
  preferredOrderOverride?: SupportedVideoCodec[];
}): UniversalEncoderSelectionPlan {
  const {
    hardwareMode,
    targetQuality,
    targetFps,
    transport,
    avoidCodecs,
  } = params;

  const profile =
    params.hardwareProfile ?? buildBlackHardwareProfileFromReport(params.caps ?? null);
  const primaryGpu = profile.primaryGpu;
  const family = inferHardwareEncoderFamily(primaryGpu.vendor, primaryGpu.isSoftwareRenderer);

  const codecMap = new Map<string, (typeof profile.codecReports)[number]>(
    profile.codecReports.map((c) => [c.codec, c]),
  );
  const allCandidates: SupportedVideoCodec[] = ['h264', 'vp9', 'av1', 'vp8'];
  const eligible = allCandidates.filter((codec) => {
    if (avoidCodecs?.has(codec)) return false;
    const report = codecMap.get(codec);
    if (report && !report.senderSupported) return false;
    return true;
  });
  const pool = eligible.length > 0 ? eligible : (['vp8'] as SupportedVideoCodec[]);

  const isHighLoad = targetQuality === '1440p' || targetFps >= 90;
  const ranked: UniversalCodecRankEntry[] = pool.map((codec) => {
    const report = codecMap.get(codec);
    const matrixHit = profile.capabilityMatrix.find(
      (m) =>
        m.codec === codec &&
        m.quality === (targetQuality === '480p' ? '720p' : targetQuality) &&
        m.fps === targetFps,
    );

    const hwPowerEfficient =
      matrixHit?.encodePowerEfficient ?? report?.encodePowerEfficient ?? false;
    const hwSmooth = matrixHit?.encodeSmooth ?? report?.encodeSmooth ?? false;
    const viewerCompatibility: UniversalCodecRankEntry['viewerCompatibility'] =
      codec === 'h264' || codec === 'vp8'
        ? 'universal'
        : codec === 'vp9'
          ? 'wide'
          : 'modern';

    let score = 0;
    let expectedHardware = false;
    let reason = 'fallback compatível';

    if (hardwareMode === 'disabled' || primaryGpu.isSoftwareRenderer) {
      // Software-safe priority: VP8 has fastest, lowest-latency multi-threaded CPU encode
      if (codec === 'vp8') {
        score = 100;
        reason = 'codificação em CPU mais estável e de menor latência';
      } else if (codec === 'h264') {
        score = 65;
        reason = 'fallback H.264 em software (compatibilidade ampla)';
      } else if (codec === 'vp9') {
        score = 50;
        reason = 'fallback VP9 em software';
      } else {
        score = 20;
        reason = 'AV1 em software tem custo elevado de CPU';
      }
      return {
        codec,
        score,
        expectedHardware: false,
        preferredFamily: 'cpu-software',
        viewerCompatibility,
        reason,
      };
    }

    // Hardware-capable path (vendor-agnostic scoring)
    if (hwPowerEfficient) {
      score += 60;
      expectedHardware = true;
    } else if (hwSmooth) {
      score += 24;
    }

    // Universal viewer decode & LiveKit/P2P reliability weighting
    if (codec === 'h264') {
      score += 42;
      if (family === 'nvidia-nvenc' || family === 'amd-amf-vcn' || family === 'intel-quicksync' || family === 'apple-videotoolbox') {
        score += 12;
      }
      reason = hwPowerEfficient
        ? `H.264 acelerado (${family}) com decodificação universal`
        : `H.264 prioritário para sonda de hardware (${family}) e compatibilidade universal`;
    } else if (codec === 'vp9') {
      score += 28;
      if (isHighLoad && hwPowerEfficient) score += 10;
      if (family === 'intel-quicksync' && hwPowerEfficient) score += 8;
      reason = hwPowerEfficient
        ? `VP9 acelerado (${family}) com ótima eficiência em ${targetQuality}/${targetFps} FPS`
        : 'VP9 como alternativa eficiente';
    } else if (codec === 'av1') {
      // Only prioritize AV1 when hardware encode is genuinely likely AND high load/efficiency benefits
      if (hwPowerEfficient && primaryGpu.supportsAv1HardwareEncodeHint) {
        score += isHighLoad ? 32 : 20;
        if (transport === 'p2p') score -= 8; // Keep H.264/VP9 ahead on P2P for broader receiver decode
        reason = `AV1 acelerado (${family}) para alta eficiência em ${targetQuality}`;
      } else {
        score += 5;
        reason = 'AV1 mantido como reserva (sem confirmação de encode em hardware)';
      }
    } else {
      // VP8 software-safe anchor
      score += 22;
      reason = 'VP8 reserva segura contra fallback lento de OpenH264';
    }

    // Penalize codecs explicitly flagged unsupported at requested target resolution/FPS
    if (matrixHit?.encodeSupported === false) {
      score -= 45;
      reason = `${codec.toUpperCase()} sem suporte reportado para ${targetQuality}@${targetFps} FPS`;
    }

    return {
      codec,
      score,
      expectedHardware,
      preferredFamily: expectedHardware ? family : 'cpu-software',
      viewerCompatibility,
      reason,
    };
  });

  ranked.sort((a, b) => b.score - a.score);

  const primaryCodec = ranked[0]?.codec ?? 'h264';
  const backupCodec =
    ranked.find((r) => r.codec !== primaryCodec && (r.codec === 'vp8' || r.codec === 'h264'))
      ?.codec ??
    ranked[1]?.codec ??
    'vp8';

  const summary =
    hardwareMode === 'disabled' || primaryGpu.isSoftwareRenderer
      ? `Modo CPU seguro: primário ${primaryCodec.toUpperCase()}, reserva ${backupCodec.toUpperCase()}.`
      : `Seleção universal (${family}): primário ${primaryCodec.toUpperCase()}, reserva ${backupCodec.toUpperCase()} (${targetQuality} @ ${targetFps} FPS · ${transport.toUpperCase()}).`;

  return {
    rankedCodecs: ranked,
    primaryCodec,
    backupCodec,
    transport,
    hardwareMode,
    summary,
  };
}
