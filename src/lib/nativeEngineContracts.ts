/**
 * BLACK STREAM — BLACK ENGINE NATIVE (Etapa 3 de 7)
 * Shared Desktop + Web architectural contracts for the native encoding pipeline
 * and Stage 4 WebRTC transport preparation.
 *
 * Scope: COMPARTILHADO (Desktop + Web / Mobile Web).
 * Strict isolation rules:
 *  - ZERO Windows native imports, ZERO Electron imports, ZERO Node fs/child_process imports.
 *  - Safe to bundle in Vite (Web & Mobile Web) and import in Desktop renderer/tests.
 *  - Does NOT replace or alter the production Chromium/WebRTC broadcast engine.
 */

export type NativeResolutionPreset = '720p' | '1080p' | '1440p';
export type NativeTargetFps = 30 | 60 | 90 | 120;
export type NativePacingMode = 'paced' | 'uncapped';
export type NativeBitratePresetMbps = 5 | 8 | 12 | 16 | 20;

export type NativeEncoderBackendId =
  | 'mf-hardware'
  | 'mf-software'
  | 'amd-amf'
  | 'nvidia-nvenc'
  | 'intel-qsv';

export type EncoderMaturityState =
  | 'not-detected'
  | 'detected'
  | 'available'
  | 'initialized'
  | 'tested'
  | 'physically-validated';

export interface NativeResolutionSpec {
  readonly preset: NativeResolutionPreset;
  readonly width: number;
  readonly height: number;
  readonly experimental: boolean;
}

export const NATIVE_RESOLUTION_SPECS: Record<NativeResolutionPreset, NativeResolutionSpec> = {
  '720p': { preset: '720p', width: 1280, height: 720, experimental: false },
  '1080p': { preset: '1080p', width: 1920, height: 1080, experimental: false },
  '1440p': { preset: '1440p', width: 2560, height: 1440, experimental: true },
};

export const NATIVE_FPS_TIERS: Record<
  NativeTargetFps,
  { readonly fps: NativeTargetFps; readonly frameIntervalMs: number; readonly experimental: boolean }
> = {
  30: { fps: 30, frameIntervalMs: 1000 / 30, experimental: false },
  60: { fps: 60, frameIntervalMs: 1000 / 60, experimental: false },
  90: { fps: 90, frameIntervalMs: 1000 / 90, experimental: true },
  120: { fps: 120, frameIntervalMs: 1000 / 120, experimental: true },
};

export const NATIVE_BITRATE_PRESETS_MBPS: readonly NativeBitratePresetMbps[] = [5, 8, 12, 16, 20];

export interface NativeEncoderCapabilityRecord {
  backendId: NativeEncoderBackendId;
  displayName: string;
  vendor: 'AMD' | 'NVIDIA' | 'Intel' | 'Microsoft' | 'Generic';
  hardware: boolean;
  detected: boolean;
  available: boolean;
  initialized: boolean;
  tested: boolean;
  physicallyValidated: boolean;
  reason?: string | null;
}

export function classifyEncoderMaturityState(
  record: Pick<
    NativeEncoderCapabilityRecord,
    'detected' | 'available' | 'initialized' | 'tested' | 'physicallyValidated'
  >,
): EncoderMaturityState {
  // Strict monotonicity: higher validation stages require lower stages to be true.
  if (
    record.detected &&
    record.available &&
    record.initialized &&
    record.tested &&
    record.physicallyValidated
  ) {
    return 'physically-validated';
  }
  if (record.detected && record.available && record.initialized && record.tested) {
    return 'tested';
  }
  if (record.detected && record.available && record.initialized) {
    return 'initialized';
  }
  if (record.detected && record.available) {
    return 'available';
  }
  if (record.detected) {
    return 'detected';
  }
  return 'not-detected';
}

export interface CadenceAdherenceInput {
  targetFps: number;
  pacingMode: NativePacingMode;
  measuredOutputFps: number;
  pacingSkippedFrames: number;
  realDroppedFrames: number;
  totalProducedFrames: number;
}

export interface CadenceAdherenceReport {
  withinTolerance: boolean;
  fpsDeviationPercent: number;
  realDropRatePercent: number;
  pacingSkipsAreExpected: boolean;
  summary: string;
}

/**
 * Evaluates FPS cadence adherence without misclassifying intentional high-Hz pacing skips
 * (e.g., 120/180 Hz game captured at 60 FPS target) as pipeline drops.
 */
export function evaluateCadenceAdherence(
  input: CadenceAdherenceInput,
  maxDeviationPercent = 5,
  maxRealDropRatePercent = 1.5,
): CadenceAdherenceReport {
  const safeTarget = Math.max(1, input.targetFps);
  const measured = Math.max(0, input.measuredOutputFps);
  const fpsDeviationPercent = Number((((measured - safeTarget) / safeTarget) * 100).toFixed(2));
  const denom = Math.max(1, input.totalProducedFrames + Math.max(0, input.realDroppedFrames));
  const realDropRatePercent = Number(((Math.max(0, input.realDroppedFrames) / denom) * 100).toFixed(2));

  if (input.pacingMode === 'uncapped') {
    const within = realDropRatePercent <= maxRealDropRatePercent && measured > 0;
    return {
      withinTolerance: within,
      fpsDeviationPercent,
      realDropRatePercent,
      pacingSkipsAreExpected: false,
      summary: within
        ? `Modo uncapped saudável (${measured.toFixed(2)} FPS, perdas reais ${realDropRatePercent}%).`
        : `Modo uncapped com perdas reais acima do limite (${realDropRatePercent}%).`,
    };
  }

  const withinFps = Math.abs(fpsDeviationPercent) <= maxDeviationPercent;
  const withinDrops = realDropRatePercent <= maxRealDropRatePercent;
  const withinTolerance = withinFps && withinDrops;

  return {
    withinTolerance,
    fpsDeviationPercent,
    realDropRatePercent,
    pacingSkipsAreExpected: input.pacingSkippedFrames >= 0,
    summary: withinTolerance
      ? `Cadência estável em ${measured.toFixed(2)} FPS (alvo ${safeTarget} FPS, desvio ${fpsDeviationPercent}%, perdas reais ${realDropRatePercent}%, descartes de pacing ${input.pacingSkippedFrames}).`
      : `Cadência fora da tolerância: ${measured.toFixed(2)} FPS (alvo ${safeTarget} FPS, desvio ${fpsDeviationPercent}%, perdas reais ${realDropRatePercent}%).`,
  };
}

export interface BitrateAdherenceInput {
  targetMbps: number;
  actualAvgMbps: number;
  peak1sMbps: number;
  rolling5sMaxMbps?: number | null;
}

export interface BitrateAdherenceReport {
  withinTolerance: boolean;
  deviationPercent: number;
  peakRatio: number;
  rolling5sRatio: number | null;
  summary: string;
}

/**
 * Evaluates CBR bitrate adherence against target Mbps, rolling 5s window, and 1s peak bursts.
 */
export function evaluateBitrateAdherence(
  input: BitrateAdherenceInput,
  options?: {
    maxAvgDeviationPercent?: number;
    maxPeak1sRatio?: number;
    maxRolling5sRatio?: number;
  },
): BitrateAdherenceReport {
  const maxAvgDev = options?.maxAvgDeviationPercent ?? 12;
  const maxPeakRatio = options?.maxPeak1sRatio ?? 1.45;
  const maxRolling5sRatio = options?.maxRolling5sRatio ?? 1.22;

  const target = Math.max(0.1, input.targetMbps);
  const avg = Math.max(0, input.actualAvgMbps);
  const peak = Math.max(0, input.peak1sMbps);
  const deviationPercent = Number((((avg - target) / target) * 100).toFixed(2));
  const peakRatio = Number((peak / target).toFixed(3));
  const rolling5sRatio =
    typeof input.rolling5sMaxMbps === 'number' && Number.isFinite(input.rolling5sMaxMbps)
      ? Number((Math.max(0, input.rolling5sMaxMbps) / target).toFixed(3))
      : null;

  const avgOk = Math.abs(deviationPercent) <= maxAvgDev;
  const peakOk = peakRatio <= maxPeakRatio;
  const rollingOk = rolling5sRatio === null ? true : rolling5sRatio <= maxRolling5sRatio;
  const withinTolerance = avgOk && peakOk && rollingOk;

  return {
    withinTolerance,
    deviationPercent,
    peakRatio,
    rolling5sRatio,
    summary: withinTolerance
      ? `Bitrate CBR aderente: média ${avg.toFixed(2)} Mbps (alvo ${target} Mbps, desvio ${deviationPercent}%), pico 1s ${peak.toFixed(2)} Mbps.`
      : `Bitrate CBR fora da tolerância: média ${avg.toFixed(2)} Mbps (desvio ${deviationPercent}%), pico 1s ${peak.toFixed(2)} Mbps (${peakRatio}x).`,
  };
}

export interface BitstreamIntegritySummary {
  enabled: boolean;
  spsCount: number;
  ppsCount: number;
  idrCount: number;
  nonIdrSliceCount: number;
  validAccessUnits: number;
  idrBeforeFirstSlice: boolean;
  spsPpsBeforeIdr: boolean;
  monotonicTimestamps: boolean;
  spsWidth: number;
  spsHeight: number;
  expectedWidth: number;
  expectedHeight: number;
  decodeCheckEnabled?: boolean;
  decodedFrames?: number;
  nonBlankFrames?: number;
  barcodeMismatches?: number;
  corruptFrames?: number;
}

export interface BitstreamIntegrityEvaluation {
  passed: boolean;
  reasons: string[];
}

export function evaluateBitstreamIntegrity(
  summary: BitstreamIntegritySummary,
): BitstreamIntegrityEvaluation {
  const reasons: string[] = [];
  if (!summary.enabled) {
    return { passed: false, reasons: ['Validação de bitstream não foi executada.'] };
  }
  if (summary.spsCount <= 0) reasons.push('Nenhum NAL SPS detectado no bitstream H.264.');
  if (summary.ppsCount <= 0) reasons.push('Nenhum NAL PPS detectado no bitstream H.264.');
  if (summary.idrCount <= 0) reasons.push('Nenhum keyframe IDR detectado no bitstream H.264.');
  if (summary.validAccessUnits <= 0) reasons.push('Nenhuma access unit H.264 válida encontrada.');
  if (!summary.idrBeforeFirstSlice) reasons.push('Primeiro slice não precedido por keyframe IDR.');
  if (!summary.spsPpsBeforeIdr) reasons.push('SPS/PPS não emitidos antes do keyframe IDR.');
  if (!summary.monotonicTimestamps) reasons.push('Timestamps PTS fora de ordem monotônica.');
  if (
    summary.spsWidth > 0 &&
    summary.spsHeight > 0 &&
    (summary.spsWidth !== summary.expectedWidth || summary.spsHeight !== summary.expectedHeight)
  ) {
    reasons.push(
      `Dimensão SPS (${summary.spsWidth}x${summary.spsHeight}) diverge da resolução esperada (${summary.expectedWidth}x${summary.expectedHeight}).`,
    );
  }
  if (summary.decodeCheckEnabled) {
    if ((summary.decodedFrames ?? 0) <= 0) {
      reasons.push('Decodificação de verificação não produziu quadros.');
    }
    if ((summary.nonBlankFrames ?? 0) <= 0) {
      reasons.push('Quadros decodificados apresentam luma vazia/corrompida.');
    }
    if ((summary.barcodeMismatches ?? 0) > 0) {
      reasons.push(
        `Detectadas ${summary.barcodeMismatches} divergências no marcador sequencial (indício de overwrite prematuro no pool NV12).`,
      );
    }
    if ((summary.corruptFrames ?? 0) > 0) {
      reasons.push(`Detectados ${summary.corruptFrames} quadros corrompidos na decodificação.`);
    }
  }
  return {
    passed: reasons.length === 0,
    reasons,
  };
}

/**
 * Converts Media Foundation 100-nanosecond PTS timestamps into standard WebRTC
 * 90 kHz unsigned 32-bit RTP clock ticks (RFC 6184 H.264 payload format).
 */
export function convert100nsToRtp90kHz(pts100ns: number): number {
  if (!Number.isFinite(pts100ns) || pts100ns <= 0) return 0;
  // 1 second = 10_000_000 ticks of 100ns = 90_000 RTP clock ticks => ratio 9 / 1000.
  const ticks = Math.floor((pts100ns * 9) / 1000);
  return ticks >>> 0;
}

export interface H264SdpNegotiationProfile {
  codecMime: 'video/H264';
  rtpClockRateHz: 90000;
  packetizationMode: 1;
  profileLevelId: string;
  levelAsymmetryAllowed: 1;
  bFramesAllowed: false;
  gopSeconds: 2;
  requiresInlineSpsPpsOnIdr: true;
  compatibleWithWebAndMobileViewers: true;
}

/**
 * Selects an H.264 SDP profile-level-id compatible with Desktop Chrome/Edge,
 * Safari/iOS WebKit, and Android Chrome WebRTC hardware decoders.
 */
export function negotiateNativeH264WebRtcProfile(
  width: number,
  height: number,
  fps: number,
  preferConstrainedBaseline = true,
): H264SdpNegotiationProfile {
  const macroblocksPerSec = Math.ceil(width / 16) * Math.ceil(height / 16) * Math.max(1, fps);
  // Level 4.0 (28) up to 1080p30, Level 4.2 (2a) up to 1080p60, Level 5.0 (32) / 5.1 (33) for 1080p120 or 1440p60+
  let levelHex = '2a';
  if (macroblocksPerSec <= 245760) {
    levelHex = '28';
  } else if (macroblocksPerSec <= 522240) {
    levelHex = '2a';
  } else if (macroblocksPerSec <= 589824) {
    levelHex = '32';
  } else {
    levelHex = '33';
  }
  // 42e0 = Constrained Baseline (broadest Web + Mobile Safari/Android HW decoder compatibility)
  // 4d40 = Main Profile (when explicitly negotiated by both endpoints)
  const profilePrefix = preferConstrainedBaseline ? '42e0' : '4d40';
  return {
    codecMime: 'video/H264',
    rtpClockRateHz: 90000,
    packetizationMode: 1,
    profileLevelId: `${profilePrefix}${levelHex}`,
    levelAsymmetryAllowed: 1,
    bFramesAllowed: false,
    gopSeconds: 2,
    requiresInlineSpsPpsOnIdr: true,
    compatibleWithWebAndMobileViewers: true,
  };
}

export interface Stage4WebRtcIntegrationContract {
  readonly stage: 'etapa-4-preparation';
  readonly productionEngineUnchanged: true;
  readonly fallbackEngine: 'chromium-webrtc';
  readonly browserRtcPeerConnectionAcceptsRawH264Directly: false;
  readonly avoidsDoubleEncoding: true;
  readonly targetTransportArchitecture: string;
  readonly rtpPayloadFormat: 'RFC6184-H264-FUA-STAPA';
  readonly rtpClockRateHz: 90000;
  readonly keyframeRecovery: {
    readonly signals: readonly ['PLI', 'FIR'];
    readonly encoderControl: 'CODECAPI_AVEncVideoForceKeyFrame';
    readonly minRequestIntervalMs: 250;
    readonly prependSpsPps: true;
  };
  readonly congestionControl: {
    readonly feedbackMechanisms: readonly ['TWCC', 'REMB', 'NACK'];
    readonly minBitrateMbps: 1.5;
    readonly maxBitrateMbps: 20;
    readonly stepDownRatio: 0.8;
    readonly stepUpRatio: 1.08;
    readonly recoveryCooldownMs: 2500;
  };
  readonly viewerCompatibility: {
    readonly desktopWeb: 'standard-webrtc-h264-decoder';
    readonly mobileWeb: 'standard-webrtc-h264-decoder';
    readonly desktopElectron: 'standard-webrtc-h264-decoder';
    readonly requiresViewerPlugin: false;
  };
}

export const STAGE4_WEBRTC_INTEGRATION_CONTRACT: Stage4WebRtcIntegrationContract = {
  stage: 'etapa-4-preparation',
  productionEngineUnchanged: true,
  fallbackEngine: 'chromium-webrtc',
  browserRtcPeerConnectionAcceptsRawH264Directly: false,
  avoidsDoubleEncoding: true,
  targetTransportArchitecture:
    'Native Windows RTP/SRTP/ICE/DTLS publisher process sending RFC 6184 H.264 directly to existing P2P/LiveKit WebRTC peers and standard Web/Mobile Web RTCPeerConnection viewers without re-encoding inside Chromium.',
  rtpPayloadFormat: 'RFC6184-H264-FUA-STAPA',
  rtpClockRateHz: 90000,
  keyframeRecovery: {
    signals: ['PLI', 'FIR'],
    encoderControl: 'CODECAPI_AVEncVideoForceKeyFrame',
    minRequestIntervalMs: 250,
    prependSpsPps: true,
  },
  congestionControl: {
    feedbackMechanisms: ['TWCC', 'REMB', 'NACK'],
    minBitrateMbps: 1.5,
    maxBitrateMbps: 20,
    stepDownRatio: 0.8,
    stepUpRatio: 1.08,
    recoveryCooldownMs: 2500,
  },
  viewerCompatibility: {
    desktopWeb: 'standard-webrtc-h264-decoder',
    mobileWeb: 'standard-webrtc-h264-decoder',
    desktopElectron: 'standard-webrtc-h264-decoder',
    requiresViewerPlugin: false,
  },
};

export interface NativeWebRtcTransportCandidate {
  readonly id: 'libdatachannel' | 'pion-webrtc' | 'libwebrtc';
  readonly recommended: boolean;
  readonly license: string;
  readonly avoidsDoubleEncoding: true;
  readonly reusesExistingP2PSignalingAndTurn: true;
  readonly compatibleWithBrowserViewers: true;
  readonly liveKitPath: string;
  readonly estimatedInstallerImpactMb: string;
  readonly windowsBuildComplexity: 'baixa' | 'media' | 'muito-alta';
  readonly requiresNewDependencyApproval: true;
  readonly pros: readonly string[];
  readonly limitations: readonly string[];
}

/**
 * Etapa 4 Section 5 — Formal WebRTC Native Transport Architecture Comparison.
 * Kept strictly declarative until the user explicitly authorizes adding the native
 * DTLS-SRTP/ICE dependency in the next step.
 */
export const STAGE4_WEBRTC_TRANSPORT_CANDIDATES: readonly NativeWebRtcTransportCandidate[] = [
  {
    id: 'libdatachannel',
    recommended: true,
    license: 'MPL-2.0 (gratuito, compatível com distribuição comercial/fechada)',
    avoidsDoubleEncoding: true,
    reusesExistingP2PSignalingAndTurn: true,
    compatibleWithBrowserViewers: true,
    liveKitPath: 'Compatível via SDP/WHIP ou ponte SFU sem alterar clientes Web',
    estimatedInstallerImpactMb: '+4 a +6 MB (via libdatachannel C++ ou node-datachannel N-API)',
    windowsBuildComplexity: 'baixa',
    requiresNewDependencyApproval: true,
    pros: [
      'C++17 nativo com RFC 6184 H264RtpPacketizer, ICE (libjuice), DTLS (OpenSSL/MbedTLS), SRTP (libsrtp) e RTCP (PLI/FIR/NACK/REMB/TWCC).',
      'Zero dupla codificação: recebe NALUs H.264 diretamente do Media Foundation HW e envia RTP/SRTP padrão para Chrome/Edge/Safari/Mobile.',
      'Reutiliza 100% da sinalização P2P existente (Supabase Realtime + Backend WS), autenticação e credenciais STUN/TURN atuais.',
      'Impacto mínimo no instalador (~4–6 MB) e build Windows simples em minutos (ou binário N-API pré-compilado via node-datachannel).',
    ],
    limitations: [
      'Requer autorização do usuário antes de adicionar a dependência nativa (libdatachannel / node-datachannel).',
      'Controle de congestionamento (GCC/TWCC) é pilotado pela camada da aplicação usando feedback RTCP RR/REMB/NACK para ajustar ICodecAPI.',
    ],
  },
  {
    id: 'pion-webrtc',
    recommended: false,
    license: 'MIT (gratuito)',
    avoidsDoubleEncoding: true,
    reusesExistingP2PSignalingAndTurn: true,
    compatibleWithBrowserViewers: true,
    liveKitPath: 'Excelente compatibilidade via livekit/server-sdk-go',
    estimatedInstallerImpactMb: '+12 a +16 MB (sidecar executável Go estático)',
    windowsBuildComplexity: 'media',
    requiresNewDependencyApproval: true,
    pros: [
      'Implementação WebRTC completa em Go puro com interceptores NACK/PLI/FIR/TWCC/GCC prontos.',
      'Integração direta com LiveKit Go SDK além de P2P.',
    ],
    limitations: [
      'Introduz toolchain Go no build Windows e um processo sidecar adicional com IPC local.',
    ],
  },
  {
    id: 'libwebrtc',
    recommended: false,
    license: 'BSD-3-Clause (gratuito)',
    avoidsDoubleEncoding: true,
    reusesExistingP2PSignalingAndTurn: true,
    compatibleWithBrowserViewers: true,
    liveKitPath: 'Compatível via LiveKit C++ SDK',
    estimatedInstallerImpactMb: '+45 a +70 MB no instalador Windows',
    windowsBuildComplexity: 'muito-alta',
    requiresNewDependencyApproval: true,
    pros: [
      'Mesmo stack do Chromium, incluindo Google Congestion Controller (GCC) nativo.',
    ],
    limitations: [
      'Árvore de build >20 GB com depot_tools/GN/Ninja, horas de compilação no Windows e alto custo contínuo de manutenção.',
    ],
  },
];

export const STAGE4_VALIDATED_HARDWARE_BASELINE = {
  priorityTarget: '1080p@60fps',
  deferredExperimentalTargets: ['90fps', '120fps'] as const,
  physicallyValidatedGpus: [
    {
      model: 'AMD Radeon RX 7600',
      encoderFamily: 'mf-hardware',
      dxgi30MinFps: 59.916,
      dxgi30MinBitrateMbps: 12.0,
      dxgi30MinMedianEncodeMs: 5.224,
      dxgi30MinCpuPercent: 0.6,
      dxgi30MinMaxRamMb: 61.19,
      corruptFrames: 0,
      status: 'physically-validated' as const,
    },
  ],
  unvalidatedHardwareFamilies: ['NVIDIA NVENC', 'Intel Quick Sync (QSV)', 'Outros modelos AMD'] as const,
} as const;

