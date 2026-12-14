/**
 * BLACK STREAM — BLACK ENGINE NATIVE (Etapa 5 de 7)
 * Shared architectural evaluation, audio/A-V sync contracts, hardware maturity & weak-PC
 * compatibility rules, 5-bitrate hysteresis congestion control, Chrome/YouTube 60 Hz cadence
 * analyzer, and expanded 28-metric honest real diagnostics.
 *
 * Scope: COMPARTILHADO (Desktop + Web / Mobile Web).
 * Strict isolation: ZERO Windows native imports, ZERO Electron imports, ZERO Node built-ins.
 */

// ---------------------------------------------------------------------------
// 1. Section 5 — Formal 15-Point Native WebRTC Backend Technical Evaluation
// ---------------------------------------------------------------------------

export interface WebRtcBackend15PointEvaluation {
  readonly id:
    | 'libdatachannel-cpp-embedded'
    | 'node-datachannel-napi'
    | 'pion-webrtc-go-sidecar'
    | 'libwebrtc-cpp';
  readonly displayName: string;
  readonly exactVersionTarget: string;
  readonly recommendedRank: 1 | 2 | 3 | 4;
  readonly requiresUserApprovalBeforeInstall: true;
  readonly installedInPackageJson: false;
  readonly requiredExternalDependencies: readonly string[];
  readonly criteria: {
    readonly electronCompatibility: string;
    readonly napiAndAbiStability: string;
    readonly windowsX64BuildAndDistribution: string;
    readonly rawPreEncodedH264Injection: string;
    readonly dtlsSrtpSupport: string;
    readonly iceStunTurnSupport: string;
    readonly rtcpPliFirNackSupport: string;
    readonly congestionControl: string;
    readonly packetRetransmission: string;
    readonly opusAndAvSyncSupport: string;
    readonly licensing: string;
    readonly installerSizeImpactMb: string;
    readonly maintenanceSecurityMaturity: string;
    readonly existingP2pSignalingCompatibility: string;
    readonly desktopAndMobileBrowserCompatibility: string;
  };
  readonly keyLimitations: readonly string[];
  readonly engineeringRationale: string;
}

export const ETAPA5_ELECTRON_TARGET_VERSION = '^45.6.1';

export const ETAPA5_WEBRTC_BACKEND_EVALUATION: readonly WebRtcBackend15PointEvaluation[] = [
  {
    id: 'libdatachannel-cpp-embedded',
    displayName: 'libdatachannel C++17 (embutido no processo nativo Windows)',
    exactVersionTarget: 'paullouisageneau/libdatachannel v0.24.7 (C++17, CMake + MbedTLS 3.6.2 + libsrtp2 + libjuice)',
    recommendedRank: 1,
    requiresUserApprovalBeforeInstall: true,
    installedInPackageJson: false,
    requiredExternalDependencies: [
      'libdatachannel v0.24.7 (C++17 static/DLL library)',
      'libjuice (embutido como submódulo ICE/STUN/TURN)',
      'libsrtp2 (embutido como submódulo SRTP)',
      'OpenSSL 3.x ou MbedTLS 3.x (DTLS 1.2)',
      'libopus 1.5.x (para etapa de áudio Opus sincronizado via WASAPI)',
    ],
    criteria: {
      electronCompatibility:
        'Totalmente independente da versão do Electron (^45.6.1): roda no processo auxiliar nativo Windows, comunicando apenas sinalização SDP/ICE/controle via JSON leve com o Electron.',
      napiAndAbiStability:
        'Imune a quebras de ABI do Node/Electron (não depende de NODE_MODULE_VERSION nem rebuild a cada atualização do Electron).',
      windowsX64BuildAndDistribution:
        'Compila nativamente com MSVC x64 (CMake + Ninja/MSBuild) gerando DLL/EXE autocontido empacotado em extraResources do electron-builder.',
      rawPreEncodedH264Injection:
        'Suporte nativo de primeira classe via rtc::H264RtpPacketizer + rtc::Track::sendFrame() diretamente a partir dos NALUs do Media Foundation sem cópia IPC de vídeo.',
      dtlsSrtpSupport:
        'DTLS-SRTP padrão RFC 5764/3711 via OpenSSL 3 ou MbedTLS + libsrtp2 (zero criptografia improvisada).',
      iceStunTurnSupport:
        'ICE completo (UDP/TCP, trickle ICE, ICE restart) com STUN e TURN autenticados via libjuice.',
      rtcpPliFirNackSupport:
        'Handlers nativos de RTCP PLI, FIR, SR/RR e NACK (rtc::PliHandler, rtc::RtcpNackResponder, rtc::RtcpSrReporter).',
      congestionControl:
        'LIMITAÇÃO REAL: não possui Google Congestion Controller (GCC/TWCC) automático embutido como o libwebrtc; o controle de bitrate deve ser pilotado pela aplicação via RTCP RR/REMB/NACK -> ICodecAPI.',
      packetRetransmission:
        'Suporta retransmissão RTX/NACK via RtcpNackResponder com buffer circular de pacotes RTP enviados.',
      opusAndAvSyncSupport:
        'Suporta track de áudio rtc::OpusRtpPacketizer (48 kHz) com RtcpSrReporter compartilhando relógio monotônico NTP/RTP com o vídeo (requer encoder libopus para os frames PCM do WASAPI).',
      licensing:
        'MPL-2.0 (libdatachannel), MPL-2.0 (libjuice), BSD-3-Clause (libsrtp2), Apache-2.0 (OpenSSL 3 / MbedTLS) — todos gratuitos e compatíveis com distribuição comercial/fechada.',
      installerSizeImpactMb: '+4 a +7 MB no instalador NSIS Windows x64.',
      maintenanceSecurityMaturity:
        'Projeto ativo, amplamente usado em streaming de jogos (Sunshine/Moonlight/OBS plugins), auditoria contínua e dependências TLS/SRTP maduras.',
      existingP2pSignalingCompatibility:
        '100% compatível com o P2PSignalEnvelope existente (Supabase Realtime + Backend /api/ws) e credenciais TURN atuais; inicialização P2P direta (LiveKit/SFU requer validação futura separada).',
      desktopAndMobileBrowserCompatibility:
        'Interoperável com Chrome, Edge, Firefox, Safari macOS/iOS e Android Chrome usando H.264 Constrained Baseline/Main (packetization-mode=1, zero B-frames).',
    },
    keyLimitations: [
      'Não inclui GCC/TWCC pronto; nossa camada HysteresisCongestionController precisa consumir RTCP RR/NACK/REMB para ajustar ICodecAPI.',
      'Requer compilação CMake/MSVC x64 no ambiente de build Windows (ou pacote binário pré-compilado versionado).',
      'Escopo inicial validável é P2P; LiveKit/SFU não deve ser declarado compatível antes de validação específica.',
    ],
    engineeringRationale:
      'Melhor equilíbrio técnico para o BLACK STREAM: elimina totalmente a travessia de vídeo H.264 por IPC/Node, evita quebras de ABI com Electron ^45.6.1, adiciona apenas ~4-7 MB e injeta NALUs H.264 do Media Foundation diretamente em RTP/DTLS-SRTP.',
  },
  {
    id: 'node-datachannel-napi',
    displayName: 'node-datachannel (binding N-API do libdatachannel no Electron)',
    exactVersionTarget: 'node-datachannel@^0.29.0 (N-API v8 prebuilds para win32-x64)',
    recommendedRank: 2,
    requiresUserApprovalBeforeInstall: true,
    installedInPackageJson: false,
    requiredExternalDependencies: [
      'node-datachannel (pacote npm com binários N-API pré-compilados win32-x64)',
    ],
    criteria: {
      electronCompatibility:
        'Compatível com Electron ^45.6.1 via N-API (recomendado rodar em Electron utilityProcess para não bloquear o Main Process).',
      napiAndAbiStability:
        'Usa N-API estável (independe do ABI interno do V8), mas ainda depende da disponibilidade de prebuild win32-x64 compatível ou CMake local.',
      windowsX64BuildAndDistribution:
        'Instalação npm mais rápida quando há prebuild win32-x64; exige asarUnpack no electron-builder.',
      rawPreEncodedH264Injection:
        'Suporta Track.sendMessageBinary() com pacotes RTP/H.264 pré-codificados, mas exige transportar os buffers H.264 do executável C++ nativo até o processo Node (Named Pipe / Shared Memory).',
      dtlsSrtpSupport: 'Mesmo stack DTLS-SRTP do libdatachannel (OpenSSL/MbedTLS + libsrtp2).',
      iceStunTurnSupport: 'Mesmo stack ICE/STUN/TURN (libjuice).',
      rtcpPliFirNackSupport:
        'Suporte parcial exposto na API JS (bindings de media/RTCP são menos completos que na API C++ direta do libdatachannel).',
      congestionControl:
        'Mesma limitação do libdatachannel: sem GCC automático embutido; exige telemetria RTCP manual.',
      packetRetransmission:
        'Limitado ao que o wrapper JS expõe da cadeia RtcpNackResponder/RTP.',
      opusAndAvSyncSupport:
        'Possível com pacote Opus adicional, mas exige sincronizar timestamps entre processo C++ de vídeo e processo Node de áudio/WebRTC.',
      licensing: 'MPL-2.0 (gratuito).',
      installerSizeImpactMb: '+5 a +8 MB (binário .node + DLLs desempacotados em app.asar.unpacked).',
      maintenanceSecurityMaturity:
        'Wrapper mantido pela comunidade sobre libdatachannel; menor cobertura de recursos avançados de mídia/RTCP em comparação à API C++ direta.',
      existingP2pSignalingCompatibility: '100% compatível com P2PSignalEnvelope existente.',
      desktopAndMobileBrowserCompatibility: 'Compatível com navegadores Desktop e Mobile via H.264 padrão.',
    },
    keyLimitations: [
      'A API JS de mídia/RTCP (PLI/NACK/SR/RTP chain) é mais restrita que o libdatachannel C++ direto.',
      'Exige canal local adicional (Named Pipe / Shared Memory) entre o encoder C++ e o Node.',
    ],
    engineeringRationale:
      'Alternativa viável caso se deseje evitar CMake C++ imediato, porém inferior ao libdatachannel C++ embutido em controle de RTCP (PLI/NACK/SR), latência zero-copy e sincronização audiovisual.',
  },
  {
    id: 'pion-webrtc-go-sidecar',
    displayName: 'pion/webrtc (sidecar Go Windows x64)',
    exactVersionTarget: 'github.com/pion/webrtc/v4 (Go 1.23+)',
    recommendedRank: 3,
    requiresUserApprovalBeforeInstall: true,
    installedInPackageJson: false,
    requiredExternalDependencies: ['Toolchain Go 1.23+', 'github.com/pion/webrtc/v4', 'github.com/pion/interceptor'],
    criteria: {
      electronCompatibility: 'Independente do Electron (executável sidecar separado).',
      napiAndAbiStability: 'Sem dependência de ABI Node/Electron.',
      windowsX64BuildAndDistribution: 'Gera EXE estático Windows x64, porém exige instalar toolchain Go no build.',
      rawPreEncodedH264Injection: 'Excelente via TrackLocalStaticSample / WriteSample com H.264 Annex-B.',
      dtlsSrtpSupport: 'DTLS 1.2 e SRTP nativos em Go puro.',
      iceStunTurnSupport: 'ICE/STUN/TURN completo (pion/ice + pion/turn).',
      rtcpPliFirNackSupport: 'Excelente: interceptores nativos de PLI, FIR, NACK e TWCC.',
      congestionControl: 'Inclui interceptor GCC/TWCC opcional no pion/interceptor.',
      packetRetransmission: 'Retransmissão NACK nativa por interceptor.',
      opusAndAvSyncSupport: 'Suporte nativo a Opus RTP e RTCP SR, mas requer ponte IPC para vídeo C++ e áudio WASAPI.',
      licensing: 'MIT (gratuito).',
      installerSizeImpactMb: '+12 a +18 MB no instalador Windows.',
      maintenanceSecurityMaturity: 'Muito maduro e amplamente usado inclusive pelo próprio servidor LiveKit.',
      existingP2pSignalingCompatibility: 'Compatível com P2P existente e com futuro caminho LiveKit Go SDK.',
      desktopAndMobileBrowserCompatibility: 'Excelente interoperabilidade Desktop e Mobile.',
    },
    keyLimitations: [
      'Adiciona segundo ecossistema de compilação (Go) além de MSVC/C++.',
      'Introduz processo sidecar extra + transporte IPC entre encoder C++ e sidecar Go.',
      'Maior impacto no instalador (+12 a +18 MB).',
    ],
    engineeringRationale:
      'Excelente stack WebRTC (inclusive com GCC e caminho LiveKit), porém mais pesado em toolchain e IPC do que embutir libdatachannel C++ diretamente no motor nativo.',
  },
  {
    id: 'libwebrtc-cpp',
    displayName: 'Google libwebrtc (C++ completo)',
    exactVersionTarget: 'Chromium libwebrtc M130+ (static SDK)',
    recommendedRank: 4,
    requiresUserApprovalBeforeInstall: true,
    installedInPackageJson: false,
    requiredExternalDependencies: ['depot_tools / GN / Ninja', 'Árvore fonte libwebrtc (>20 GB) ou SDK pré-compilado'],
    criteria: {
      electronCompatibility: 'Independente do Electron se rodar em executável nativo.',
      napiAndAbiStability: 'C++ ABI rígido (exige flags MSVC exatas iguais às da build do SDK).',
      windowsX64BuildAndDistribution: 'Complexidade muito alta: >20 GB de checkout e horas de compilação.',
      rawPreEncodedH264Injection: 'Possível via webrtc::VideoEncoderFactory customizado injetando EncodedImage.',
      dtlsSrtpSupport: 'BoringSSL + libsrtp (referência da indústria).',
      iceStunTurnSupport: 'Referência da indústria.',
      rtcpPliFirNackSupport: 'Referência da indústria.',
      congestionControl: 'Melhor GCC/TWCC/pacing disponível nativamente.',
      packetRetransmission: 'RTX/NACK/FEC completo.',
      opusAndAvSyncSupport: 'Opus + NetEQ + A/V sync integrados.',
      licensing: 'BSD-3-Clause (gratuito).',
      installerSizeImpactMb: '+45 a +70 MB no instalador Windows.',
      maintenanceSecurityMaturity: 'Referência máxima, porém custo operacional altíssimo para manter patches/rebuilds.',
      existingP2pSignalingCompatibility: '100% compatível com P2P existente.',
      desktopAndMobileBrowserCompatibility: 'Máxima compatibilidade (mesmo código do Chromium).',
    },
    keyLimitations: [
      'Peso proibitivo no instalador (+45 a +70 MB) e manutenção complexa para o estágio atual.',
    ],
    engineeringRationale:
      'Tecnicamente completo, porém desproporcional em tamanho (+45-70 MB) e custo de build comparado ao libdatachannel C++ (+4-7 MB).',
  },
];

// ---------------------------------------------------------------------------
// 2. Section 10 — Audio WASAPI Preservation & A/V Synchronization Contracts
// ---------------------------------------------------------------------------

export type NativeAudioIntegrationStatus =
  | 'experimental-video-only'
  | 'opus-webrtc-synced';

export interface NativeAudioSyncContract {
  readonly preservedWasapiModules: readonly [
    'electron/windowsAudioWorker.cjs',
    'electron/windowsAudioService.cjs',
    'native/windows-wasapi-loopback/index.cjs',
  ];
  readonly currentStatus: NativeAudioIntegrationStatus;
  readonly targetCodec: 'audio/opus';
  readonly opusClockRateHz: 48000;
  readonly videoClockRateHz: 90000;
  readonly opusFrameDurationMs: 20;
  readonly channels: 2;
  readonly allowSilentSystemLoopbackFallback: false;
  readonly allowProgressiveAudioDelayToMaskVideoStall: false;
  readonly syncMechanism: 'monotonic-qpc-ntp-rtcp-sr';
  readonly maxAcceptableDriftMs: 45;
  readonly statusMessagePt: string;
}

export const STAGE5_NATIVE_AUDIO_CONTRACT: NativeAudioSyncContract = {
  preservedWasapiModules: [
    'electron/windowsAudioWorker.cjs',
    'electron/windowsAudioService.cjs',
    'native/windows-wasapi-loopback/index.cjs',
  ],
  currentStatus: 'experimental-video-only',
  targetCodec: 'audio/opus',
  opusClockRateHz: 48000,
  videoClockRateHz: 90000,
  opusFrameDurationMs: 20,
  channels: 2,
  allowSilentSystemLoopbackFallback: false,
  allowProgressiveAudioDelayToMaskVideoStall: false,
  syncMechanism: 'monotonic-qpc-ntp-rtcp-sr',
  maxAcceptableDriftMs: 45,
  statusMessagePt:
    'Transmissão nativa experimental somente vídeo (libdatachannel v0.24.7 autorizado para vídeo H.264; integração Opus/RTCP SR com os módulos WASAPI existentes planejada e ainda não validada fisicamente).',
};

export interface Etapa5LibDataChannelIntegrationStatus {
  readonly authorizedByUser: true;
  readonly backendId: 'libdatachannel-cpp-helper';
  readonly libdatachannelVersion: '0.24.7';
  readonly libdatachannelLicense: 'MPL-2.0';
  readonly tlsBackend: 'MbedTLS 3.6.2 (Apache-2.0 / GPL-2.0-or-later)';
  readonly electronAbiIndependent: true;
  readonly installedInPackageJson: false;
  readonly rtcpSrEnabled: true;
  readonly rtcpNackEnabled: true;
  readonly rtcpPliEnabled: true;
  readonly twccSupported: false;
  readonly gccSupported: false;
  readonly audioMode: 'experimental-video-only';
  readonly livekitSfuValidated: false;
  readonly physicalWindowsValidationPending: true;
}

export const ETAPA5_LIBDATACHANNEL_INTEGRATION_STATUS: Etapa5LibDataChannelIntegrationStatus = {
  authorizedByUser: true,
  backendId: 'libdatachannel-cpp-helper',
  libdatachannelVersion: '0.24.7',
  libdatachannelLicense: 'MPL-2.0',
  tlsBackend: 'MbedTLS 3.6.2 (Apache-2.0 / GPL-2.0-or-later)',
  electronAbiIndependent: true,
  installedInPackageJson: false,
  rtcpSrEnabled: true,
  rtcpNackEnabled: true,
  rtcpPliEnabled: true,
  twccSupported: false,
  gccSupported: false,
  audioMode: 'experimental-video-only',
  livekitSfuValidated: false,
  physicalWindowsValidationPending: true,
};


export interface AvSyncDriftEvaluation {
  readonly driftMs: number;
  readonly withinTolerance: boolean;
  readonly action: 'in-sync' | 'adjust-video-pacing-only' | 'resync-rtcp-sr';
  readonly introducesProgressiveAudioDelay: false;
}

/**
 * Evaluates monotonic clock drift between audio (48 kHz RTP) and video (90 kHz RTP)
 * using shared monotonic QPC/NTP timestamps without ever introducing growing audio delay.
 */
export function evaluateAvSyncDrift(params: {
  audioRtpTimestamp48k: number;
  audioBaseRtp48k: number;
  videoRtpTimestamp90k: number;
  videoBaseRtp90k: number;
  toleranceMs?: number;
}): AvSyncDriftEvaluation {
  const tolerance = Math.max(15, params.toleranceMs ?? 45);
  const audioElapsedMs = ((params.audioRtpTimestamp48k - params.audioBaseRtp48k) >>> 0) / 48;
  const videoElapsedMs = ((params.videoRtpTimestamp90k - params.videoBaseRtp90k) >>> 0) / 90;
  const driftMs = Number((audioElapsedMs - videoElapsedMs).toFixed(2));
  const absDrift = Math.abs(driftMs);

  let action: AvSyncDriftEvaluation['action'] = 'in-sync';
  if (absDrift > tolerance * 2) {
    action = 'resync-rtcp-sr';
  } else if (absDrift > tolerance) {
    action = 'adjust-video-pacing-only';
  }

  return {
    driftMs,
    withinTolerance: absDrift <= tolerance,
    action,
    introducesProgressiveAudioDelay: false,
  };
}

// ---------------------------------------------------------------------------
// 3. Section 12 — Hardware Compatibility Matrix & 5-Level Honest Maturity
// ---------------------------------------------------------------------------

export type Stage5MaturityLevel =
  | 'nao-detectado'
  | 'detectado'
  | 'disponivel'
  | 'inicializado'
  | 'validado-benchmark'
  | 'validado-transmissao-real';

export type GpuHardwareClass =
  | 'amd-dedicated'
  | 'amd-integrated'
  | 'nvidia-dedicated'
  | 'intel-integrated'
  | 'intel-dedicated'
  | 'multi-gpu'
  | 'cpu-software';

export interface HardwareCompatibilityEntry {
  readonly gpuClass: GpuHardwareClass;
  readonly labelPt: string;
  readonly encoderBackend: string;
  readonly maturityLevel: Stage5MaturityLevel;
  readonly physicallyValidatedBenchmark: boolean;
  readonly physicallyValidatedRealWebRtc: boolean;
  readonly recommendedMaxTarget: '1080p60' | '720p60';
  readonly notesPt: string;
}

export function classifyStage5Maturity(flags: {
  detected: boolean;
  available: boolean;
  initialized: boolean;
  benchmarkValidated: boolean;
  realTransmissionValidated: boolean;
}): Stage5MaturityLevel {
  if (
    flags.detected &&
    flags.available &&
    flags.initialized &&
    flags.benchmarkValidated &&
    flags.realTransmissionValidated
  ) {
    return 'validado-transmissao-real';
  }
  if (flags.detected && flags.available && flags.initialized && flags.benchmarkValidated) {
    return 'validado-benchmark';
  }
  if (flags.detected && flags.available && flags.initialized) {
    return 'inicializado';
  }
  if (flags.detected && flags.available) {
    return 'disponivel';
  }
  if (flags.detected) {
    return 'detectado';
  }
  return 'nao-detectado';
}

export const STAGE5_HARDWARE_COMPATIBILITY_MATRIX: readonly HardwareCompatibilityEntry[] = [
  {
    gpuClass: 'amd-dedicated',
    labelPt: 'AMD Dedicada (ex.: Radeon RX 7600)',
    encoderBackend: 'Media Foundation Hardware H.264 (AMD VCN)',
    maturityLevel: 'validado-benchmark',
    physicallyValidatedBenchmark: true,
    physicallyValidatedRealWebRtc: false,
    recommendedMaxTarget: '1080p60',
    notesPt:
      'RX 7600 validada fisicamente em benchmark DXGI+H.264+RTP local por 30 min (59,92 FPS, 12 Mbps, 0 corrompidos); transmissão WebRTC real remota ainda pendente de validação física.',
  },
  {
    gpuClass: 'amd-integrated',
    labelPt: 'AMD Integrada (APU Radeon Graphics)',
    encoderBackend: 'Media Foundation Hardware H.264 (AMD VCN iGPU)',
    maturityLevel: 'disponivel',
    physicallyValidatedBenchmark: false,
    physicallyValidatedRealWebRtc: false,
    recommendedMaxTarget: '720p60',
    notesPt: 'Não validada fisicamente ainda; sugerir 720p60 opcionalmente em PCs com memória compartilhada.',
  },
  {
    gpuClass: 'nvidia-dedicated',
    labelPt: 'NVIDIA Dedicada (GeForce / RTX — NVENC via MF)',
    encoderBackend: 'Media Foundation Hardware H.264 (NVENC MFT)',
    maturityLevel: 'disponivel',
    physicallyValidatedBenchmark: false,
    physicallyValidatedRealWebRtc: false,
    recommendedMaxTarget: '1080p60',
    notesPt: 'Suporte via MFT padrão preparado, porém NVENC NÃO foi validado fisicamente ainda.',
  },
  {
    gpuClass: 'intel-integrated',
    labelPt: 'Intel Integrada (UHD / Iris Xe — Quick Sync via MF)',
    encoderBackend: 'Media Foundation Hardware H.264 (QSV MFT)',
    maturityLevel: 'disponivel',
    physicallyValidatedBenchmark: false,
    physicallyValidatedRealWebRtc: false,
    recommendedMaxTarget: '720p60',
    notesPt: 'Quick Sync NÃO foi validado fisicamente ainda; permitir 720p60 quando escolhido pelo usuário.',
  },
  {
    gpuClass: 'intel-dedicated',
    labelPt: 'Intel Dedicada (Arc — Quick Sync via MF)',
    encoderBackend: 'Media Foundation Hardware H.264 (QSV MFT)',
    maturityLevel: 'disponivel',
    physicallyValidatedBenchmark: false,
    physicallyValidatedRealWebRtc: false,
    recommendedMaxTarget: '1080p60',
    notesPt: 'Suporte preparado via MFT; requer validação física dedicada.',
  },
  {
    gpuClass: 'multi-gpu',
    labelPt: 'Múltiplas GPUs (Notebook híbrido / Desktop iGPU + dGPU)',
    encoderBackend: 'Seleção explícita por LUID do adaptador efetivo',
    maturityLevel: 'disponivel',
    physicallyValidatedBenchmark: false,
    physicallyValidatedRealWebRtc: false,
    recommendedMaxTarget: '1080p60',
    notesPt: 'Detecta cross-adapter e informa adaptador selecionado vs efetivamente usado.',
  },
  {
    gpuClass: 'cpu-software',
    labelPt: 'Codificação por Software (CPU — MF Software MFT)',
    encoderBackend: 'Media Foundation Software H.264 MFT',
    maturityLevel: 'disponivel',
    physicallyValidatedBenchmark: false,
    physicallyValidatedRealWebRtc: false,
    recommendedMaxTarget: '720p60',
    notesPt:
      'Respeita aceleração por hardware desativada; recomenda 720p60 mediante escolha/autorização do usuário sem forçar 1080p60.',
  },
];

export interface HardwareStreamingRecommendation {
  readonly preserveUserSelection: true;
  readonly effectiveResolution: '720p' | '1080p';
  readonly effectiveFps: 30 | 60;
  readonly suggestedAlternative: '720p60' | null;
  readonly allowHardwareEncoder: boolean;
  readonly noticePt: string | null;
}

/**
 * Evaluates weak-PC / hardware acceleration policy without ever silently downgrading
 * user-selected 1080p -> 720p (only uses 720p60 when selected/authorized by the user).
 */
export function evaluateHardwareStreamingRecommendation(params: {
  gpuClass: GpuHardwareClass;
  userSelectedResolution: '720p' | '1080p';
  userSelectedFps: 30 | 60;
  hardwareAccelerationDisabled?: boolean;
  userAuthorized720p60Fallback?: boolean;
}): HardwareStreamingRecommendation {
  const hwDisabled = Boolean(params.hardwareAccelerationDisabled);
  const weakTier =
    hwDisabled ||
    params.gpuClass === 'cpu-software' ||
    params.gpuClass === 'amd-integrated' ||
    params.gpuClass === 'intel-integrated';

  if (params.userSelectedResolution === '720p') {
    return {
      preserveUserSelection: true,
      effectiveResolution: '720p',
      effectiveFps: params.userSelectedFps,
      suggestedAlternative: null,
      allowHardwareEncoder: !hwDisabled && params.gpuClass !== 'cpu-software',
      noticePt: hwDisabled
        ? 'Aceleração por hardware desativada: usando caminho compatível por software em 720p.'
        : null,
    };
  }

  if (weakTier && params.userAuthorized720p60Fallback) {
    return {
      preserveUserSelection: true,
      effectiveResolution: '720p',
      effectiveFps: 60,
      suggestedAlternative: null,
      allowHardwareEncoder: !hwDisabled && params.gpuClass !== 'cpu-software',
      noticePt: 'Modo 720p60 autorizado pelo usuário para maior fluidez neste hardware.',
    };
  }

  return {
    preserveUserSelection: true,
    effectiveResolution: '1080p',
    effectiveFps: params.userSelectedFps,
    suggestedAlternative: weakTier ? '720p60' : null,
    allowHardwareEncoder: !hwDisabled && params.gpuClass !== 'cpu-software',
    noticePt: weakTier
      ? 'Este hardware/modo pode não sustentar Full HD 60 FPS estáveis; recomendamos selecionar 720p60 manualmente se houver queda de quadros (resolução 1080p mantida sem redução silenciosa).'
      : null,
  };
}

// ---------------------------------------------------------------------------
// 4. Section 8 — 5-Bitrate Hysteresis Congestion Controller
// ---------------------------------------------------------------------------

export interface FiveBitrateTelemetry {
  readonly requestedMbps: number;
  readonly congestionAllowedMbps: number;
  readonly encoderProducedMbps: number | null;
  readonly transportSentMbps: number | null;
  readonly viewerReceivedMbps: number | null;
}

export interface HysteresisCongestionStepInput {
  readonly nowMs: number;
  readonly packetLossRate: number;
  readonly rttMs: number;
  readonly baselineRttMs?: number;
  readonly estimatedAvailableMbps?: number | null;
  readonly encoderProducedMbps?: number | null;
  readonly transportSentMbps?: number | null;
  readonly viewerReceivedMbps?: number | null;
}

export interface HysteresisCongestionDecision {
  readonly state: 'stable' | 'congested' | 'recovering';
  readonly changed: boolean;
  readonly preserveResolution1080p: true;
  readonly silentFpsCapTo30Applied: false;
  readonly bitrates: FiveBitrateTelemetry;
  readonly qualityReductionReason: string | null;
}

/**
 * Gradual bitrate adaptation controller with hysteresis (Section 8).
 * - Requires consecutive congested intervals before stepping down (prevents jitter oscillation).
 * - Requires recovery cooldown + clean intervals before stepping up gradually.
 * - NEVER silently downgrades 1080p -> 720p or caps FPS to 30.
 * - Clearly distinguishes all 5 bitrate measurements.
 */
export class HysteresisCongestionController {
  private readonly requestedMbps: number;
  private readonly minMbps: number;
  private readonly maxMbps: number;
  private readonly consecutiveBadToStepDown: number;
  private readonly consecutiveGoodToStepUp: number;
  private readonly recoveryCooldownMs: number;

  private allowedMbps: number;
  private badStreak = 0;
  private goodStreak = 0;
  private lastStepDownAt = -Infinity;
  private state: 'stable' | 'congested' | 'recovering' = 'stable';
  private lastReason: string | null = null;

  constructor(options: {
    requestedMbps: number;
    minMbps?: number;
    maxMbps?: number;
    consecutiveBadToStepDown?: number;
    consecutiveGoodToStepUp?: number;
    recoveryCooldownMs?: number;
  }) {
    this.requestedMbps = Math.max(1.5, Math.min(25, options.requestedMbps));
    this.minMbps = Math.max(1.5, options.minMbps ?? 2.0);
    this.maxMbps = Math.max(this.requestedMbps, options.maxMbps ?? this.requestedMbps);
    this.consecutiveBadToStepDown = Math.max(1, options.consecutiveBadToStepDown ?? 2);
    this.consecutiveGoodToStepUp = Math.max(2, options.consecutiveGoodToStepUp ?? 3);
    this.recoveryCooldownMs = Math.max(1000, options.recoveryCooldownMs ?? 4000);
    this.allowedMbps = this.requestedMbps;
  }

  evaluate(input: HysteresisCongestionStepInput): HysteresisCongestionDecision {
    const baselineRtt = input.baselineRttMs ?? 35;
    const lossBad = input.packetLossRate >= 0.02;
    const rttBad = input.rttMs > baselineRtt + 65 && input.rttMs >= 110;
    const bwBad =
      typeof input.estimatedAvailableMbps === 'number' &&
      Number.isFinite(input.estimatedAvailableMbps) &&
      input.estimatedAvailableMbps < this.allowedMbps * 0.88;

    const isCongestedSample = lossBad || rttBad || bwBad;
    let changed = false;

    if (isCongestedSample) {
      this.badStreak += 1;
      this.goodStreak = 0;
      if (this.badStreak >= this.consecutiveBadToStepDown) {
        const severe = input.packetLossRate >= 0.06 || input.rttMs >= 220;
        const factor = severe ? 0.78 : 0.88;
        let next = Number((this.allowedMbps * factor).toFixed(2));
        if (
          typeof input.estimatedAvailableMbps === 'number' &&
          Number.isFinite(input.estimatedAvailableMbps)
        ) {
          next = Math.min(next, Number((input.estimatedAvailableMbps * 0.92).toFixed(2)));
        }
        next = Math.max(this.minMbps, Math.min(this.maxMbps, next));
        if (next < this.allowedMbps) {
          this.allowedMbps = next;
          changed = true;
        }
        this.lastStepDownAt = input.nowMs;
        this.state = 'congested';
        this.badStreak = 0;
        this.lastReason =
          `Capacidade de rede insuficiente (perda ${(input.packetLossRate * 100).toFixed(2)}%, RTT ${Math.round(input.rttMs)} ms): bitrate ajustado gradualmente para ${this.allowedMbps.toFixed(1)} Mbps mantendo resolução configurada.`;
      }
    } else {
      this.badStreak = 0;
      this.goodStreak += 1;
      if (
        this.allowedMbps < this.requestedMbps &&
        this.goodStreak >= this.consecutiveGoodToStepUp &&
        input.nowMs - this.lastStepDownAt >= this.recoveryCooldownMs
      ) {
        const next = Math.min(
          this.requestedMbps,
          Number((this.allowedMbps * 1.08 + 0.25).toFixed(2)),
        );
        if (next > this.allowedMbps) {
          this.allowedMbps = next;
          changed = true;
        }
        this.goodStreak = 0;
        this.state = this.allowedMbps >= this.requestedMbps ? 'stable' : 'recovering';
        if (this.state === 'stable') {
          this.lastReason = null;
        }
      } else if (this.allowedMbps >= this.requestedMbps) {
        this.state = 'stable';
        this.lastReason = null;
      }
    }

    return {
      state: this.state,
      changed,
      preserveResolution1080p: true,
      silentFpsCapTo30Applied: false,
      bitrates: {
        requestedMbps: this.requestedMbps,
        congestionAllowedMbps: this.allowedMbps,
        encoderProducedMbps:
          typeof input.encoderProducedMbps === 'number' && Number.isFinite(input.encoderProducedMbps)
            ? Number(input.encoderProducedMbps.toFixed(3))
            : null,
        transportSentMbps:
          typeof input.transportSentMbps === 'number' && Number.isFinite(input.transportSentMbps)
            ? Number(input.transportSentMbps.toFixed(3))
            : null,
        viewerReceivedMbps:
          typeof input.viewerReceivedMbps === 'number' && Number.isFinite(input.viewerReceivedMbps)
            ? Number(input.viewerReceivedMbps.toFixed(3))
            : null,
      },
      qualityReductionReason: this.lastReason,
    };
  }

  getAllowedBitrateMbps(): number {
    return this.allowedMbps;
  }
}

// ---------------------------------------------------------------------------
// 5. Section 9 — Chrome/YouTube 60 Hz ~31 FPS Investigation Analyzer
// ---------------------------------------------------------------------------

export interface CadenceDiagnosticEvidenceInput {
  readonly targetFps: number;
  readonly captureOnlyFps: number;
  readonly combinedDefaultFps: number;
  readonly combinedPhaseLockFps?: number | null;
  readonly combinedUncappedFps?: number | null;
  readonly earlyTightWindowSkips: number;
  readonly encodeLatencyP50Ms: number;
  readonly pumpGapP50Ms?: number | null;
}

export interface CadenceDiagnosticConclusion {
  readonly halfRateAliasingDetected: boolean;
  readonly pumpWaitInflationSuspected: boolean;
  readonly gpuMediaContentionSuspected: boolean;
  readonly evidenceSummaryPt: string;
}

/**
 * Classifies the measured A/B evidence from `stage5-youtube-diag` runs without assuming
 * a cause when data is missing.
 */
export function analyzeSourceCadenceDiagnostics(
  input: CadenceDiagnosticEvidenceInput,
): CadenceDiagnosticConclusion {
  const droppedNearHalf =
    input.captureOnlyFps >= input.targetFps * 0.85 &&
    input.combinedDefaultFps <= input.targetFps * 0.62;

  const fixedByPhaseLock =
    typeof input.combinedPhaseLockFps === 'number' &&
    input.combinedPhaseLockFps >= input.targetFps * 0.9;

  const halfRateAliasingDetected =
    droppedNearHalf && (input.earlyTightWindowSkips > 10 || fixedByPhaseLock);

  const pumpWaitInflationSuspected =
    typeof input.pumpGapP50Ms === 'number' &&
    input.pumpGapP50Ms >= 14 &&
    Math.abs(input.encodeLatencyP50Ms - input.pumpGapP50Ms) <= 8;

  const gpuMediaContentionSuspected =
    droppedNearHalf &&
    typeof input.combinedUncappedFps === 'number' &&
    input.combinedUncappedFps < input.targetFps * 0.8;

  const reasons: string[] = [];
  if (halfRateAliasingDetected) {
    reasons.push(
      `Quantização de cadência 2:1 em fonte próxima de ${input.targetFps} Hz (earlyTightWindowSkips=${input.earlyTightWindowSkips}).`,
    );
  }
  if (pumpWaitInflationSuspected) {
    reasons.push(
      `Latência p50 (${input.encodeLatencyP50Ms.toFixed(1)} ms) acompanha o intervalo de PumpAsyncEvents (${input.pumpGapP50Ms?.toFixed(1)} ms).`,
    );
  }
  if (gpuMediaContentionSuspected) {
    reasons.push(
      `Mesmo em uncapped (${input.combinedUncappedFps?.toFixed(1)} FPS) o throughput permanece abaixo do alvo, indicando contenção GPU decode/encode ou D3D11.`,
    );
  }
  if (reasons.length === 0) {
    reasons.push(
      'Evidência A/B insuficiente para cravar causa única; execute --preset stage5-youtube-diag no Windows.',
    );
  }

  return {
    halfRateAliasingDetected,
    pumpWaitInflationSuspected,
    gpuMediaContentionSuspected,
    evidenceSummaryPt: reasons.join(' '),
  };
}

// ---------------------------------------------------------------------------
// 6. Section 16 — Expanded 28-Metric Honest Real Diagnostics Snapshot
// ---------------------------------------------------------------------------

export type IceConnectionRouteType = 'direct-host' | 'direct-srflx' | 'direct-prflx' | 'relay-turn' | 'unavailable';

export interface AmdAmfVsMediaFoundationEvaluation {
  readonly evaluatedAtStage: 'etapa-5-consolidated-fix';
  readonly defaultProductionBackend: 'media-foundation-hw-mft-event-driven';
  readonly amfSdkInstalled: false;
  readonly requiresUserApprovalBeforeAmfBackend: true;
  readonly triggerConditionForExperimentalAmf: string;
  readonly rootCauseBeforeBackendSwitch: string;
  readonly comparison: ReadonlyArray<{
    readonly backendId: 'media-foundation-hw-mft-event-driven' | 'amd-amf-direct-amfrt64';
    readonly displayName: string;
    readonly vendorScope: 'multi-vendor-amd-nvidia-intel' | 'amd-only';
    readonly externalSdkRequired: boolean;
    readonly zeroCopyD3d11Support: boolean;
    readonly lowLatencyControl: string;
    readonly maintenanceRisk: 'baixo' | 'medio';
    readonly expectedGainIfSchedulingFixed: string;
    readonly decision: 'manter-como-padrao-e-validar-fisicamente' | 'avaliar-backend-experimental-somente-se-mf-ainda-gargalar';
  }>;
}

/**
 * Avaliação técnica formal (Etapa 5 — Seção 5):
 * Media Foundation Hardware MFT (event-driven + scheduling Win11 corrigido)
 * vs. AMD AMF direto via `amfrt64.dll`.
 *
 * Princípio de engenharia: corrigir primeiro a causa raiz comprovada
 * (background timer coalescing do Windows 11 + Sleep(1) + polling síncrono do MFT)
 * mantendo o backend multi-GPU Media Foundation estável, antes de adicionar um
 * backend proprietário extra (AMF direto) que exige headers do AMF SDK e manutenção separada.
 */
export const ETAPA5_AMD_AMF_VS_MEDIA_FOUNDATION_EVALUATION: AmdAmfVsMediaFoundationEvaluation = {
  evaluatedAtStage: 'etapa-5-consolidated-fix',
  defaultProductionBackend: 'media-foundation-hw-mft-event-driven',
  amfSdkInstalled: false,
  requiresUserApprovalBeforeAmfBackend: true,
  triggerConditionForExperimentalAmf:
    'Implementar backend AMD AMF direto opcional (carregamento dinâmico de amfrt64.dll) SOMENTE se, após aplicar a correção consolidada de scheduling Windows 11 + Async MFT event-driven (BeginGetEvent + thread dedicada), os testes físicos na RX 7600 com Edge/Chrome em tela cheia ainda exibirem encodeProcessingMs > 12 ms ou FPS abaixo de 58 FPS.',
  rootCauseBeforeBackendSwitch:
    'Os resultados físicos mostraram 60,006 FPS (isolado) e 59,995 FPS (Zelda / Edge meia tela), caindo para exatos 34,228 FPS em Edge tela cheia com vídeo pausado (idêntico em 180 Hz e 60 Hz). Esse padrão prova gargalo de timer/scheduling em segundo plano do Windows 11 (coalescência de 15,625 ms) amplificado por Sleep(1) e polling síncrono na thread principal — não limitação do bloco VCN/H.264 da RX 7600.',
  comparison: [
    {
      backendId: 'media-foundation-hw-mft-event-driven',
      displayName: 'Windows Media Foundation Hardware MFT (AMDh264Encoder / NVENC / QSV) — Event-Driven',
      vendorScope: 'multi-vendor-amd-nvidia-intel',
      externalSdkRequired: false,
      zeroCopyD3d11Support: true,
      lowLatencyControl:
        'CODECAPI_AVLowLatencyMode + CBR + Async MFT via BeginGetEvent + thread dedicada MMCSS + pool NV12 com condition_variable.',
      maintenanceRisk: 'baixo',
      expectedGainIfSchedulingFixed:
        'Elimina travamento de 15,625 ms sob oclusão de janela cheia e separa latência real do silício (encodeProcessingMs) da espera de fila/leitura, mantendo compatibilidade única com AMD, NVIDIA e Intel.',
      decision: 'manter-como-padrao-e-validar-fisicamente',
    },
    {
      backendId: 'amd-amf-direct-amfrt64',
      displayName: 'AMD AMF Direto (Carregamento Dinâmico de amfrt64.dll)',
      vendorScope: 'amd-only',
      externalSdkRequired: true,
      zeroCopyD3d11Support: true,
      lowLatencyControl:
        'Controle direto de AMF_VIDEO_ENCODER_USAGE_ULTRA_LOW_LATENCY, B-frames=0, VBV buffer, intra-refresh e fila interna sem camada MFT intermediária.',
      maintenanceRisk: 'medio',
      expectedGainIfSchedulingFixed:
        'Pode reduzir overhead de camada MFT em ~1–3 ms e oferecer controle fino de VBV/rate-control em GPUs AMD caso o MFT da AMD ainda apresente contenção sob browsers em tela cheia; porém não atende NVIDIA/Intel e não resolveria sozinho o timer coalescing do Windows 11.',
      decision: 'avaliar-backend-experimental-somente-se-mf-ainda-gargalar',
    },
  ],
};

export interface Stage5RealDiagnosticsSnapshot {
  readonly measuredAt: number;
  readonly metricTrustPolicy: 'measured-only-null-when-unavailable';
  // 1..5 Engine, capture, GPU selected vs effective, encoder
  readonly engineUsed: 'chromium-webrtc' | 'black-engine-native-experimental';
  readonly captureApiUsed: 'dxgi' | 'wgc-window' | 'wgc-monitor' | 'getDisplayMedia' | 'desktopCapturer' | null;
  readonly selectedGpuName: string | null;
  readonly effectiveGpuName: string | null;
  readonly effectiveEncoderName: string | null;
  readonly encoderEventDrivenMode: string | null;
  // 6..8 Resolutions
  readonly capturedResolution: { width: number; height: number } | null;
  readonly encodedResolution: { width: number; height: number } | null;
  readonly receivedResolution: { width: number; height: number } | null;
  // 9..15 Per-stage real FPS
  readonly captureFps: number | null;
  readonly uniqueFps: number | null;
  readonly encodedFps: number | null;
  readonly sentFps: number | null;
  readonly receivedFps: number | null;
  readonly decodedFps: number | null;
  readonly presentedFps: number | null;
  // 16 Bitrate requested vs real (5-tier)
  readonly bitrateMbps: FiveBitrateTelemetry;
  readonly rolling5sMinWindowClassification:
    | 'normal-cbr'
    | 'static-scene-low-activity'
    | 'low-motion-scene'
    | 'zero-frame-static-or-stall'
    | null;
  // 17..24 Latency, jitter, RTT, precise loss, retransmissions, PLI/FIR, drops, backpressure
  readonly stageLatencyMs: {
    readonly captureWaitMs: number | null;
    readonly gpuConvertMs: number | null;
    readonly encodeQueueWaitP50Ms: number | null;
    readonly encodeSubmitP50Ms: number | null;
    readonly encodeProcessingP50Ms: number | null;
    readonly encodeOutputReadP50Ms: number | null;
    readonly encodeP50Ms: number | null;
    readonly encodeP95Ms: number | null;
    readonly decodeMs: number | null;
    readonly jitterBufferMs: number | null;
  };
  readonly schedulingTimerResolutionMs: number | null;
  readonly jitterMs: number | null;
  readonly rttMs: number | null;
  readonly packetLossRatePrecise: number | null;
  readonly shutdownTailDeltaPackets: number | null;
  readonly retransmissionsCount: number | null;
  readonly pliFirCount: number | null;
  readonly droppedFramesTotal: number | null;
  readonly accumulatedFrameDropsTotal: number | null;
  readonly backpressureEventsTotal: number | null;
  // 25 Resources
  readonly resources: {
    readonly processCpuPercent: number | null;
    readonly processRamMb: number | null;
    readonly adapterVramMb: number | null;
  };
  // 26..28 Fallback, quality drop, ICE state & route type
  readonly fallbackReason: string | null;
  readonly qualityReductionReason: string | null;
  readonly iceState: RTCIceConnectionState | 'unavailable';
  readonly iceRouteType: IceConnectionRouteType;
}

function roundOrNull(v: unknown, decimals = 3): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(decimals)) : null;
}

export function buildStage5RealDiagnosticsSnapshot(input: {
  engineUsed: Stage5RealDiagnosticsSnapshot['engineUsed'];
  captureApiUsed?: Stage5RealDiagnosticsSnapshot['captureApiUsed'];
  selectedGpuName?: string | null;
  effectiveGpuName?: string | null;
  effectiveEncoderName?: string | null;
  encoderEventDrivenMode?: string | null;
  capturedResolution?: { width: number; height: number } | null;
  encodedResolution?: { width: number; height: number } | null;
  receivedResolution?: { width: number; height: number } | null;
  captureFps?: number | null;
  uniqueFps?: number | null;
  encodedFps?: number | null;
  sentFps?: number | null;
  receivedFps?: number | null;
  decodedFps?: number | null;
  presentedFps?: number | null;
  requestedBitrateMbps: number;
  congestionAllowedBitrateMbps?: number | null;
  encoderProducedBitrateMbps?: number | null;
  transportSentBitrateMbps?: number | null;
  viewerReceivedBitrateMbps?: number | null;
  rolling5sMinWindowClassification?: Stage5RealDiagnosticsSnapshot['rolling5sMinWindowClassification'];
  captureWaitMs?: number | null;
  gpuConvertMs?: number | null;
  encodeQueueWaitP50Ms?: number | null;
  encodeSubmitP50Ms?: number | null;
  encodeProcessingP50Ms?: number | null;
  encodeOutputReadP50Ms?: number | null;
  encodeP50Ms?: number | null;
  encodeP95Ms?: number | null;
  decodeMs?: number | null;
  jitterBufferMs?: number | null;
  schedulingTimerResolutionMs?: number | null;
  jitterMs?: number | null;
  rttMs?: number | null;
  packetLossRatePrecise?: number | null;
  shutdownTailDeltaPackets?: number | null;
  retransmissionsCount?: number | null;
  pliFirCount?: number | null;
  droppedFramesTotal?: number | null;
  accumulatedFrameDropsTotal?: number | null;
  backpressureEventsTotal?: number | null;
  processCpuPercent?: number | null;
  processRamMb?: number | null;
  adapterVramMb?: number | null;
  fallbackReason?: string | null;
  qualityReductionReason?: string | null;
  iceState?: Stage5RealDiagnosticsSnapshot['iceState'];
  iceRouteType?: IceConnectionRouteType;
}): Stage5RealDiagnosticsSnapshot {
  return {
    measuredAt: Date.now(),
    metricTrustPolicy: 'measured-only-null-when-unavailable',
    engineUsed: input.engineUsed,
    captureApiUsed: input.captureApiUsed ?? null,
    selectedGpuName: input.selectedGpuName ?? null,
    effectiveGpuName: input.effectiveGpuName ?? null,
    effectiveEncoderName: input.effectiveEncoderName ?? null,
    encoderEventDrivenMode: input.encoderEventDrivenMode ?? null,
    capturedResolution: input.capturedResolution ?? null,
    encodedResolution: input.encodedResolution ?? null,
    receivedResolution: input.receivedResolution ?? null,
    captureFps: roundOrNull(input.captureFps),
    uniqueFps: roundOrNull(input.uniqueFps),
    encodedFps: roundOrNull(input.encodedFps),
    sentFps: roundOrNull(input.sentFps),
    receivedFps: roundOrNull(input.receivedFps),
    decodedFps: roundOrNull(input.decodedFps),
    presentedFps: roundOrNull(input.presentedFps),
    bitrateMbps: {
      requestedMbps: Number(input.requestedBitrateMbps.toFixed(3)),
      congestionAllowedMbps:
        typeof input.congestionAllowedBitrateMbps === 'number' &&
        Number.isFinite(input.congestionAllowedBitrateMbps)
          ? Number(input.congestionAllowedBitrateMbps.toFixed(3))
          : Number(input.requestedBitrateMbps.toFixed(3)),
      encoderProducedMbps: roundOrNull(input.encoderProducedBitrateMbps),
      transportSentMbps: roundOrNull(input.transportSentBitrateMbps),
      viewerReceivedMbps: roundOrNull(input.viewerReceivedBitrateMbps),
    },
    rolling5sMinWindowClassification: input.rolling5sMinWindowClassification ?? null,
    stageLatencyMs: {
      captureWaitMs: roundOrNull(input.captureWaitMs),
      gpuConvertMs: roundOrNull(input.gpuConvertMs),
      encodeQueueWaitP50Ms: roundOrNull(input.encodeQueueWaitP50Ms),
      encodeSubmitP50Ms: roundOrNull(input.encodeSubmitP50Ms),
      encodeProcessingP50Ms: roundOrNull(input.encodeProcessingP50Ms),
      encodeOutputReadP50Ms: roundOrNull(input.encodeOutputReadP50Ms),
      encodeP50Ms: roundOrNull(input.encodeP50Ms),
      encodeP95Ms: roundOrNull(input.encodeP95Ms),
      decodeMs: roundOrNull(input.decodeMs),
      jitterBufferMs: roundOrNull(input.jitterBufferMs),
    },
    schedulingTimerResolutionMs: roundOrNull(input.schedulingTimerResolutionMs),
    jitterMs: roundOrNull(input.jitterMs),
    rttMs: roundOrNull(input.rttMs),
    packetLossRatePrecise: roundOrNull(input.packetLossRatePrecise, 6),
    shutdownTailDeltaPackets: roundOrNull(input.shutdownTailDeltaPackets, 0),
    retransmissionsCount: roundOrNull(input.retransmissionsCount, 0),
    pliFirCount: roundOrNull(input.pliFirCount, 0),
    droppedFramesTotal: roundOrNull(input.droppedFramesTotal, 0),
    accumulatedFrameDropsTotal: roundOrNull(input.accumulatedFrameDropsTotal, 0),
    backpressureEventsTotal: roundOrNull(input.backpressureEventsTotal, 0),
    resources: {
      processCpuPercent: roundOrNull(input.processCpuPercent, 2),
      processRamMb: roundOrNull(input.processRamMb, 2),
      adapterVramMb: roundOrNull(input.adapterVramMb, 2),
    },
    fallbackReason: input.fallbackReason ?? null,
    qualityReductionReason: input.qualityReductionReason ?? null,
    iceState: input.iceState ?? 'unavailable',
    iceRouteType: input.iceRouteType ?? 'unavailable',
  };
}
