import {
  MAX_DESKTOP_MANUAL_BITRATE_MBPS,
  resolveTargetBitrateBps,
  type StreamFps,
  type StreamQuality,
} from '../shared/types';
import type { EncoderExecutionMode } from './hardwareAcceleration';

export interface DesktopVideoSdpTuningOptions {
  targetBitrateBps: number;
  fps: StreamFps;
  quality: StreamQuality;
  manualBitrateMbps?: number | null;
  maxManualBitrateMbps?: number;
  enabled?: boolean;
}

export interface DesktopVideoSdpBitrateBounds {
  minKbps: number;
  startKbps: number;
  maxKbps: number;
}

export function computeDesktopVideoSdpBitrateBounds(
  options: DesktopVideoSdpTuningOptions,
): DesktopVideoSdpBitrateBounds {
  const effectiveManualCapMbps =
    typeof options.maxManualBitrateMbps === 'number' &&
    Number.isFinite(options.maxManualBitrateMbps) &&
    options.maxManualBitrateMbps > 0
      ? options.maxManualBitrateMbps
      : MAX_DESKTOP_MANUAL_BITRATE_MBPS;

  const safeTargetBps =
    typeof options.targetBitrateBps === 'number' &&
    Number.isFinite(options.targetBitrateBps) &&
    options.targetBitrateBps > 0
      ? options.targetBitrateBps
      : resolveTargetBitrateBps(
          options.quality,
          options.fps,
          options.manualBitrateMbps ?? null,
          effectiveManualCapMbps,
        );

  const isManual =
    typeof options.manualBitrateMbps === 'number' && options.manualBitrateMbps > 0;
  // Auto mode keeps <=1080p streams in a GPU-efficient ceiling (max 18 Mbps) so
  // NVENC/AMF/QSV encoders do not spike encode time above ~10 ms during heavy 3D games,
  // Auto 1440p/4K allows up to 50 Mbps, and Desktop manual bitrate respects up to 80 Mbps.
  const ceilingKbps = isManual
    ? Math.max(35_000, Math.round(effectiveManualCapMbps * 1000))
    : options.quality === '480p' ||
        options.quality === '720p' ||
        options.quality === '1080p'
      ? 18_000
      : 50_000;
  const maxKbps = Math.max(
    800,
    Math.min(ceilingKbps, Math.round(safeTargetBps / 1000)),
  );
  // Parsec-inspired fast ramp: start near 65% of target bitrate (minimum 2.5 Mbps when max allows)
  // instead of Chromium WebRTC's ~300 kbps cold start that causes heavy motion macroblocking.
  const startRatio = isManual ? 0.75 : options.fps >= 60 ? 0.68 : 0.6;
  const startKbps = Math.max(
    Math.min(maxKbps, 2_500),
    Math.min(maxKbps, Math.round(maxKbps * startRatio)),
  );
  const minKbps = Math.max(
    500,
    Math.min(startKbps, Math.round(maxKbps * (isManual ? 0.35 : 0.22))),
  );

  return { minKbps, startKbps, maxKbps };
}

function upsertSdpFmtpParam(params: string, key: string, value: string): string {
  const trimmed = params.trim();
  if (!trimmed) return `${key}=${value}`;
  const regex = new RegExp(`(^|;\\s*)${key}=[^;\\s]+`, 'i');
  if (regex.test(trimmed)) {
    return trimmed.replace(regex, `$1${key}=${value}`);
  }
  return `${trimmed};${key}=${value}`;
}

/**
 * Tunes ONLY the WebRTC `m=video` SDP section for Desktop Windows low-latency streaming:
 * - Injects `x-google-start-bitrate`, `x-google-min-bitrate`, and `x-google-max-bitrate`
 *   on active video codecs (H264, H265/HEVC, VP9, VP8, AV1) so high-motion gameplay starts
 *   sharp without a 10-second ~300 kbps ramp-up.
 * - Preserves all existing codec parameters (including H.264 `packetization-mode=1`,
 *   `level-asymmetry-allowed=1`, `profile-level-id`) and NEVER strips unsupported codecs.
 * - Leaves `m=audio` untouched so Opus WASAPI tuning remains intact.
 */
export function tuneVideoSdpForDesktopLowLatency(
  sdp: string,
  options: DesktopVideoSdpTuningOptions,
): string {
  if (!sdp || options.enabled === false) return sdp;

  const lineEnding = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);

  const videoStart = lines.findIndex((line) => line.startsWith('m=video '));
  if (videoStart === -1) return sdp;

  let videoEnd = lines.length;
  for (let i = videoStart + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith('m=')) {
      videoEnd = i;
      break;
    }
  }

  const bounds = computeDesktopVideoSdpBitrateBounds(options);
  const videoCodecNames = new Set(['h264', 'h265', 'hevc', 'vp9', 'vp8', 'av1', 'av1x']);
  const primaryVideoPts = new Set<string>();
  const existingFmtpPts = new Set<string>();

  for (let i = videoStart + 1; i < videoEnd; i += 1) {
    const rtpmapMatch = lines[i].match(/^a=rtpmap:(\d+)\s+([a-zA-Z0-9_-]+)\/\d+/);
    if (rtpmapMatch) {
      const pt = rtpmapMatch[1];
      const codec = rtpmapMatch[2].toLowerCase();
      if (videoCodecNames.has(codec)) {
        primaryVideoPts.add(pt);
      }
    }
    const fmtpMatch = lines[i].match(/^a=fmtp:(\d+)\s+(.+)$/);
    if (fmtpMatch) {
      existingFmtpPts.add(fmtpMatch[1]);
    }
  }

  if (primaryVideoPts.size === 0) return sdp;

  const output: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (i > videoStart && i < videoEnd) {
      const fmtpMatch = line.match(/^a=fmtp:(\d+)\s+(.+)$/);
      if (fmtpMatch && primaryVideoPts.has(fmtpMatch[1])) {
        let params = fmtpMatch[2];
        params = upsertSdpFmtpParam(params, 'x-google-min-bitrate', String(bounds.minKbps));
        params = upsertSdpFmtpParam(params, 'x-google-start-bitrate', String(bounds.startKbps));
        params = upsertSdpFmtpParam(params, 'x-google-max-bitrate', String(bounds.maxKbps));
        output.push(`a=fmtp:${fmtpMatch[1]} ${params}`);
        continue;
      }

      output.push(line);

      const rtpmapMatch = line.match(/^a=rtpmap:(\d+)\s+([a-zA-Z0-9_-]+)\/\d+/);
      if (
        rtpmapMatch &&
        primaryVideoPts.has(rtpmapMatch[1]) &&
        !existingFmtpPts.has(rtpmapMatch[1])
      ) {
        output.push(
          `a=fmtp:${rtpmapMatch[1]} x-google-min-bitrate=${bounds.minKbps};x-google-start-bitrate=${bounds.startKbps};x-google-max-bitrate=${bounds.maxKbps}`,
        );
      }
      continue;
    }

    output.push(line);
  }

  return output.join(lineEnding);
}

export interface DesktopSenderEncodingHints {
  maxBitrate: number;
  maxFramerate: number;
  scaleResolutionDownBy: number;
  priority: 'high';
  networkPriority: 'high';
  degradationPreference: 'maintain-framerate' | 'maintain-resolution' | 'balanced';
  scalabilityMode?: 'L1T1';
}

export function buildDesktopLowLatencySenderEncoding(params: {
  maxBitrate: number;
  maxFramerate: number;
  scaleResolutionDownBy: number;
  degradationPreference?: 'maintain-framerate' | 'maintain-resolution' | 'balanced';
  enableSingleLayerScalability?: boolean;
}): DesktopSenderEncodingHints {
  const hints: DesktopSenderEncodingHints = {
    maxBitrate: Math.max(500_000, Math.round(params.maxBitrate)),
    maxFramerate: Math.max(15, Math.min(120, Math.round(params.maxFramerate))),
    scaleResolutionDownBy: Math.max(1, Number(params.scaleResolutionDownBy.toFixed(3))),
    priority: 'high',
    networkPriority: 'high',
    degradationPreference: params.degradationPreference ?? 'maintain-framerate',
  };
  if (params.enableSingleLayerScalability) {
    hints.scalabilityMode = 'L1T1';
  }
  return hints;
}

export type DesktopReceiverBufferProfile =
  | 'ultra-low'
  | 'low-latency'
  | 'balanced'
  | 'protective';

export interface DesktopReceiverBufferDecision {
  targetMs: number;
  playoutDelaySeconds: number;
  profile: DesktopReceiverBufferProfile;
  reason: string;
}

/**
 * Computes a Parsec-inspired adaptive low-latency jitter buffer target for Desktop Windows
 * WebRTC receivers (`RTCRtpReceiver.jitterBufferTarget` in ms + `playoutDelayHint` in s).
 *
 * - Keeps playout ultra-tight (18–26 ms, ~1.2 frames at 60 FPS) on clean connections.
 * - Expands quickly on jitter/loss/freezes to prevent stutter.
 * - Shrinks smoothly (max -6 ms per step) during recovery so video cadence never jumps.
 */
export function computeDesktopReceiverTargetBufferMs(input: {
  jitterMs: number | null;
  lossRate: number | null;
  rttMs?: number | null;
  freezeDelta?: number;
  fps?: number | null;
  previousTargetMs?: number | null;
  preferUltraLowLatency?: boolean;
  isMobileWeb?: boolean;
}): DesktopReceiverBufferDecision {
  const jitter =
    typeof input.jitterMs === 'number' && Number.isFinite(input.jitterMs)
      ? Math.max(0, input.jitterMs)
      : 0;
  const loss =
    typeof input.lossRate === 'number' && Number.isFinite(input.lossRate)
      ? Math.max(0, input.lossRate)
      : 0;
  const freezes = Math.max(0, input.freezeDelta ?? 0);
  const fps = typeof input.fps === 'number' && input.fps > 0 ? input.fps : 60;
  const frameMs = 1000 / Math.max(24, Math.min(120, fps));
  const isMobile = input.isMobileWeb === true;
  // Mobile hardware MediaCodec/VideoToolbox decoders pipeline 2-3 frames over Wi-Fi/cellular;
  // a ~55 ms clean-network floor absorbs decode jitter without starving frames, while
  // Desktop Electron keeps ultra-low ~18-26 ms latency.
  const floorMs = isMobile
    ? Math.max(55, Math.round(frameMs * 3.3))
    : input.preferUltraLowLatency !== false
      ? Math.max(16, Math.round(frameMs * 1.15))
      : 28;

  let desiredMs: number;
  let profile: DesktopReceiverBufferProfile;
  let reason: string;

  if (freezes > 0 || loss >= 0.03 || jitter >= 25) {
    desiredMs = Math.min(120, Math.round(Math.max(isMobile ? 90 : 68, jitter * 2.6 + loss * 650)));
    profile = 'protective';
    reason = `Jitter/perda elevados (${jitter.toFixed(1)} ms · ${(loss * 100).toFixed(1)}%) — ampliando buffer para evitar travamentos.`;
  } else if (loss >= 0.01 || jitter >= 12) {
    desiredMs = Math.min(isMobile ? 96 : 68, Math.round(Math.max(isMobile ? 72 : 38, jitter * 2.2 + (isMobile ? 32 : 14))));
    profile = 'balanced';
    reason = `Oscilação moderada (${jitter.toFixed(1)} ms) — mantendo buffer balanceado.`;
  } else if (loss >= 0.003 || jitter >= 6) {
    desiredMs = Math.min(isMobile ? 84 : 38, Math.round(Math.max(isMobile ? 64 : 26, jitter * 2.0 + (isMobile ? 28 : 12))));
    profile = 'low-latency';
    reason = `Rede estável com baixo jitter (${jitter.toFixed(1)} ms) — buffer de baixa latência.`;
  } else {
    desiredMs = isMobile
      ? Math.max(floorMs, Math.min(80, Math.round(floorMs + jitter * 1.5)))
      : Math.max(floorMs, Math.min(26, Math.round(floorMs + jitter * 1.2)));
    profile = isMobile ? 'low-latency' : 'ultra-low';
    reason = isMobile
      ? `Rede móvel estável (${jitter.toFixed(1)} ms jitter) — buffer móvel suave (~${desiredMs} ms).`
      : `Rede limpa (${jitter.toFixed(1)} ms jitter) — buffer ultrabaixo (~${desiredMs} ms).`;
  }

  let targetMs = desiredMs;
  if (
    typeof input.previousTargetMs === 'number' &&
    Number.isFinite(input.previousTargetMs) &&
    input.previousTargetMs > 0
  ) {
    if (desiredMs < input.previousTargetMs) {
      // Smooth hysteresis downward so video cadence never accelerates abruptly
      targetMs = Math.max(desiredMs, Math.round(input.previousTargetMs - 6));
    }
  }

  targetMs = Math.max(16, Math.min(120, Math.round(targetMs)));
  const playoutDelaySeconds = Number((targetMs / 1000).toFixed(3));

  return {
    targetMs,
    playoutDelaySeconds,
    profile,
    reason,
  };
}

export interface DesktopAdaptiveNetworkInput {
  availableOutgoingBitrateBps: number | null;
  targetBitrateBps: number;
  actualBitrateBps: number | null;
  rttMs: number | null;
  jitterMs: number | null;
  packetLossRate: number | null;
  configuredQuality: StreamQuality;
  configuredFps: StreamFps;
  realEncodeFps: number | null;
  realSentFps: number | null;
  bandwidthLimited: boolean;
  manualBitrateMbps: number | null;
  manualQualityLocked?: boolean;
  manualFpsLocked?: boolean;
  previousBitrateScale?: number;
}

export interface DesktopAdaptiveNetworkPlan {
  respectsManualSettings: boolean;
  effectiveBitrateScale: number;
  recommendedBitrateBps: number;
  recommendedAction:
    | 'maintain'
    | 'smooth-step-down'
    | 'smooth-recover'
    | 'respect-manual-settings';
  advisoryMessage: string | null;
}

/**
 * Desktop Windows adaptive network planner.
 *
 * Hard invariant:
 * - When manual bitrate/quality/FPS is active, NEVER silently overrides user settings;
 *   returns `effectiveBitrateScale = 1.0` and an optional advisory notice if real uplink
 *   headroom is insufficient for the chosen manual target.
 */
export function evaluateDesktopAdaptiveNetworkPlan(
  input: DesktopAdaptiveNetworkInput,
): DesktopAdaptiveNetworkPlan {
  const prevScale =
    typeof input.previousBitrateScale === 'number' &&
    Number.isFinite(input.previousBitrateScale)
      ? Math.max(0.55, Math.min(1.0, input.previousBitrateScale))
      : 1.0;

  const isManualBitrate =
    typeof input.manualBitrateMbps === 'number' && input.manualBitrateMbps > 0;
  const manualLocked = Boolean(
    isManualBitrate || input.manualQualityLocked || input.manualFpsLocked,
  );

  const loss = Math.max(0, input.packetLossRate ?? 0);
  const jitter = Math.max(0, input.jitterMs ?? 0);
  const rtt = Math.max(0, input.rttMs ?? 0);
  const bwe = input.availableOutgoingBitrateBps;
  const headroom =
    typeof bwe === 'number' && bwe > 0 && input.targetBitrateBps > 0
      ? bwe / input.targetBitrateBps
      : null;

  const severePressure =
    loss >= 0.04 ||
    (rtt >= 260 && loss >= 0.015) ||
    (headroom !== null && headroom < 0.65 && input.bandwidthLimited);
  const moderatePressure =
    !severePressure &&
    (loss >= 0.018 ||
      jitter >= 30 ||
      (headroom !== null && headroom < 0.85 && input.bandwidthLimited));

  if (manualLocked) {
    let advisoryMessage: string | null = null;
    if (severePressure || moderatePressure) {
      const targetMbps = (input.targetBitrateBps / 1_000_000).toFixed(1).replace('.', ',');
      const availText =
        typeof bwe === 'number' && bwe > 0
          ? ` (banda estimada ${(bwe / 1_000_000).toFixed(1).replace('.', ',')} Mbps)`
          : '';
      advisoryMessage = `Configuração manual preservada (${targetMbps} Mbps), mas há pressão na rede${availText}.`;
    }
    return {
      respectsManualSettings: true,
      effectiveBitrateScale: 1.0,
      recommendedBitrateBps: Math.round(input.targetBitrateBps),
      recommendedAction: 'respect-manual-settings',
      advisoryMessage,
    };
  }

  let nextScale = prevScale;
  let action: DesktopAdaptiveNetworkPlan['recommendedAction'] = 'maintain';
  let advisoryMessage: string | null = null;

  if (severePressure) {
    nextScale = Number(Math.max(0.55, prevScale - 0.1).toFixed(2));
    action = 'smooth-step-down';
    advisoryMessage = `Congestionamento detectado — reduzindo bitrate suavemente para ${Math.round(nextScale * 100)}% mantendo fluidez.`;
  } else if (moderatePressure) {
    nextScale = Number(Math.max(0.7, prevScale - 0.05).toFixed(2));
    action = 'smooth-step-down';
    advisoryMessage = `Oscilação de rede — ajustando bitrate para ${Math.round(nextScale * 100)}%.`;
  } else if (
    prevScale < 1.0 &&
    loss < 0.005 &&
    jitter < 15 &&
    !input.bandwidthLimited &&
    (headroom === null || headroom >= 0.95)
  ) {
    nextScale = Number(Math.min(1.0, prevScale + 0.05).toFixed(2));
    action = 'smooth-recover';
    advisoryMessage = `Conexão estabilizada — recuperando bitrate para ${Math.round(nextScale * 100)}%.`;
  }

  return {
    respectsManualSettings: true,
    effectiveBitrateScale: nextScale,
    recommendedBitrateBps: Math.max(
      800_000,
      Math.round(input.targetBitrateBps * nextScale),
    ),
    recommendedAction: action,
    advisoryMessage,
  };
}

export type DesktopVideoBottleneckStage =
  | 'optimal'
  | 'capture'
  | 'encode'
  | 'network'
  | 'decode'
  | 'render';

export interface DesktopEndToEndVideoMetricsInput {
  requestedFps: number;
  capturedFps: number | null;
  encodedFps: number | null;
  sentFps: number | null;
  receivedFps: number | null;
  decodedFps?: number | null;
  displayedFps: number | null;
  encodeTimeMs: number | null;
  packetSendDelayMs?: number | null;
  rttMs: number | null;
  jitterMs: number | null;
  jitterBufferMs: number | null;
  decodeTimeMs: number | null;
  packetLossRate: number | null;
  qualityLimitationReason?: string | null;
  encoderMode?: EncoderExecutionMode;
  decoderMode?: EncoderExecutionMode;
  droppedFrames?: number | null;
  isMobileWeb?: boolean;
}

export interface DesktopEndToEndVideoMetrics {
  requestedFps: number;
  capturedFps: number | null;
  encodedFps: number | null;
  sentFps: number | null;
  receivedFps: number | null;
  decodedFps: number | null;
  displayedFps: number | null;
  localVsyncLimited: boolean;
  captureIntervalMs: number | null;
  encodeTimeMs: number | null;
  packetSendDelayMs: number | null;
  networkOneWayMs: number | null;
  jitterBufferMs: number | null;
  decodeTimeMs: number | null;
  totalVideoLatencyMs: number | null;
  bottleneckStage: DesktopVideoBottleneckStage;
  bottleneckLabel: string;
  bottleneckDetail: string;
}

export function computeDesktopEndToEndVideoMetrics(
  input: DesktopEndToEndVideoMetricsInput,
): DesktopEndToEndVideoMetrics {
  const requestedFps = Math.max(15, Math.round(input.requestedFps));
  const frameBudgetMs = 1000 / requestedFps;

  const captureIntervalMs =
    typeof input.capturedFps === 'number' && input.capturedFps > 0
      ? Number((1000 / input.capturedFps).toFixed(1))
      : null;

  const networkOneWayMs =
    typeof input.rttMs === 'number' && Number.isFinite(input.rttMs) && input.rttMs >= 0
      ? Number((input.rttMs / 2).toFixed(1))
      : null;

  const encodeMs =
    typeof input.encodeTimeMs === 'number' && Number.isFinite(input.encodeTimeMs)
      ? Number(input.encodeTimeMs.toFixed(1))
      : null;
  const sendDelayMs =
    typeof input.packetSendDelayMs === 'number' && Number.isFinite(input.packetSendDelayMs)
      ? Number(input.packetSendDelayMs.toFixed(1))
      : null;
  const jbMs =
    typeof input.jitterBufferMs === 'number' && Number.isFinite(input.jitterBufferMs)
      ? Number(input.jitterBufferMs.toFixed(1))
      : null;
  const decodeMs =
    typeof input.decodeTimeMs === 'number' && Number.isFinite(input.decodeTimeMs)
      ? Number(input.decodeTimeMs.toFixed(1))
      : null;

  // Sum only real measured latency components; return null if neither network nor decode/encode is available
  let totalLatencyAcc = 0;
  let hasMeasuredComponent = false;
  for (const val of [encodeMs, sendDelayMs, networkOneWayMs, jbMs, decodeMs]) {
    if (val !== null && val >= 0) {
      totalLatencyAcc += val;
      hasMeasuredComponent = true;
    }
  }
  const totalVideoLatencyMs = hasMeasuredComponent
    ? Number(totalLatencyAcc.toFixed(1))
    : null;

  const lowThreshold = requestedFps * 0.8;
  const loss = input.packetLossRate ?? 0;
  const jitter = input.jitterMs ?? 0;

  const isMobile = input.isMobileWeb === true;
  const decodedFpsVal =
    typeof input.decodedFps === 'number' && Number.isFinite(input.decodedFps)
      ? Math.round(input.decodedFps)
      : null;
  const incomingRefFps = input.receivedFps ?? decodedFpsVal;
  const decodeLatencyHealthyLimitMs = isMobile ? frameBudgetMs * 1.25 : frameBudgetMs * 0.85;
  const decodeHealthyForVsync =
    (decodeMs === null || decodeMs <= decodeLatencyHealthyLimitMs) &&
    (decodedFpsVal === null ||
      input.receivedFps === null ||
      decodedFpsVal >= input.receivedFps * 0.85);
  const localVsyncLimited = Boolean(
    incomingRefFps !== null &&
      input.displayedFps !== null &&
      incomingRefFps >= 68 &&
      incomingRefFps - input.displayedFps >= 12 &&
      input.displayedFps >= 48 &&
      decodeHealthyForVsync,
  );

  let bottleneckStage: DesktopVideoBottleneckStage = 'optimal';
  let bottleneckLabel = 'Pipeline fluido (sem gargalo crítico)';
  let bottleneckDetail =
    'Captura, codificação, transporte, decodificação e exibição operando dentro da margem esperada.';

  // 1. Capture stage bottleneck
  if (input.capturedFps !== null && input.capturedFps > 0 && input.capturedFps < lowThreshold) {
    bottleneckStage = 'capture';
    bottleneckLabel = 'Gargalo na Captura (Origem)';
    const intervalNote =
      captureIntervalMs !== null
        ? ` (~${captureIntervalMs.toFixed(1).replace('.', ',')} ms/frame vs ${frameBudgetMs.toFixed(1).replace('.', ',')} ms alvo)`
        : '';
    const healthyEncodeNote =
      encodeMs !== null && encodeMs <= frameBudgetMs * 0.85
        ? ` Encoder saudável (${encodeMs.toFixed(1).replace('.', ',')} ms/frame) — o limite está na etapa de captura/monitor/compositor, não na codificação.`
        : '';
    bottleneckDetail = `Captura entregando ${Math.round(input.capturedFps)} FPS para alvo de ${requestedFps} FPS${intervalNote}.${healthyEncodeNote} Verifique carga 3D/VRAM da GPU no jogo, cópia entre GPUs (notebook híbrido), modo WGC/DXGI ou taxa de atualização do monitor.`;
  }
  // 2. Encode stage bottleneck
  else if (
    input.qualityLimitationReason === 'cpu' ||
    (encodeMs !== null && encodeMs > frameBudgetMs * 0.95) ||
    (input.encodedFps !== null &&
      input.capturedFps !== null &&
      input.capturedFps >= lowThreshold &&
      input.encodedFps < input.capturedFps * 0.82)
  ) {
    bottleneckStage = 'encode';
    bottleneckLabel =
      input.encoderMode === 'software'
        ? 'Gargalo na Codificação (Software/CPU)'
        : 'Gargalo na Codificação (Encoder)';
    bottleneckDetail =
      encodeMs !== null
        ? `Tempo de codificação em ${encodeMs.toFixed(1).replace('.', ',')} ms/frame (orçamento ${frameBudgetMs.toFixed(1).replace('.', ',')} ms para ${requestedFps} FPS).`
        : `Taxa codificada (${input.encodedFps ?? '—'} FPS) abaixo da captura (${input.capturedFps ?? '—'} FPS).`;
  }
  // 3. Network stage bottleneck
  else if (
    input.qualityLimitationReason === 'bandwidth' ||
    loss >= 0.02 ||
    jitter >= 30 ||
    (input.rttMs !== null && input.rttMs >= 180) ||
    (input.receivedFps !== null &&
      input.sentFps !== null &&
      input.sentFps >= lowThreshold &&
      input.receivedFps < input.sentFps * 0.82)
  ) {
    bottleneckStage = 'network';
    bottleneckLabel = 'Gargalo na Rede (Transporte P2P)';
    bottleneckDetail = `Perda ${(loss * 100).toFixed(1).replace('.', ',')}%${
      input.rttMs !== null ? ` · RTT ${Math.round(input.rttMs)} ms` : ''
    }${input.jitterMs !== null ? ` · Jitter ${input.jitterMs.toFixed(1).replace('.', ',')} ms` : ''}.`;
  }
  // 4. Decode stage bottleneck
  // Mobile hardware MediaCodec/VideoToolbox decoders pipeline multiple frames, so ~16-21 ms
  // per-frame decode time is normal while decodedFps keeps up with receivedFps; only flag
  // mobile decode bottleneck when decode time is genuinely severe (>1.35x frame budget) or
  // when decoded FPS actually trails received FPS.
  else if (
    (isMobile
      ? (decodeMs !== null && decodeMs > frameBudgetMs * 1.35) ||
        (decodeMs !== null &&
          decodeMs > frameBudgetMs * 1.05 &&
          decodedFpsVal !== null &&
          input.receivedFps !== null &&
          decodedFpsVal < input.receivedFps * 0.88)
      : decodeMs !== null && decodeMs > frameBudgetMs * 0.85) ||
    (decodedFpsVal !== null &&
      input.receivedFps !== null &&
      input.receivedFps >= lowThreshold &&
      decodedFpsVal < input.receivedFps * 0.82) ||
    (input.decoderMode === 'software' &&
      !localVsyncLimited &&
      input.displayedFps !== null &&
      input.displayedFps < lowThreshold)
  ) {
    bottleneckStage = 'decode';
    bottleneckLabel =
      input.decoderMode === 'software'
        ? 'Gargalo na Decodificação (Software/CPU)'
        : 'Gargalo na Decodificação';
    bottleneckDetail =
      decodeMs !== null
        ? `Decodificação levando ${decodeMs.toFixed(1).replace('.', ',')} ms/frame (orçamento ${frameBudgetMs.toFixed(1).replace('.', ',')} ms).`
        : 'Decodificação limitando a fluidez no espectador.';
  }
  // 5. Local monitor VSync cap (stream healthy, display refresh rate lower than stream FPS)
  else if (localVsyncLimited && incomingRefFps !== null && input.displayedFps !== null) {
    bottleneckStage = 'render';
    bottleneckLabel = 'Limitado pelo VSync do monitor local';
    bottleneckDetail = `Transmissão chegando a ${Math.round(incomingRefFps)} FPS${
      decodedFpsVal !== null ? ` (decodificados: ${decodedFpsVal} FPS)` : ''
    }, mas a tela/navegador local exibe a ${Math.round(input.displayedFps)} FPS por taxa de atualização (VSync) — não é gargalo da transmissão.`;
  }
  // 6. Display / Render stage bottleneck
  else if (
    input.displayedFps !== null &&
    input.receivedFps !== null &&
    input.receivedFps >= lowThreshold &&
    input.displayedFps < input.receivedFps * 0.82
  ) {
    bottleneckStage = 'render';
    bottleneckLabel = 'Gargalo na Renderização / Exibição';
    bottleneckDetail = `Recebendo ${Math.round(input.receivedFps)} FPS mas exibindo ${Math.round(input.displayedFps)} FPS no vídeo (verifique composição/GPU ou VSync do espectador).`;
  }

  return {
    requestedFps,
    capturedFps: input.capturedFps,
    encodedFps: input.encodedFps,
    sentFps: input.sentFps,
    receivedFps: input.receivedFps,
    decodedFps: decodedFpsVal,
    displayedFps: input.displayedFps,
    localVsyncLimited,
    captureIntervalMs,
    encodeTimeMs: encodeMs,
    packetSendDelayMs: sendDelayMs,
    networkOneWayMs,
    jitterBufferMs: jbMs,
    decodeTimeMs: decodeMs,
    totalVideoLatencyMs,
    bottleneckStage,
    bottleneckLabel,
    bottleneckDetail,
  };
}

export interface DesktopSimulcastCapInput {
  gpuVendor?: string | null;
  isSoftwareRenderer?: boolean;
  hasHardwareEncode?: boolean | null;
  hardwareMode?: 'auto' | 'enabled' | 'disabled' | null;
  fps: number;
  quality: StreamQuality;
}

/**
 * Prevents Desktop Windows LiveKit broadcasts from spawning 3 concurrent encoders
 * (1080p + 720p + 480p), which triggers NVENC/AMF/QSV session contention or mixed
 * SimulcastEncoderAdapter CPU fallback and drags sustained 60 FPS down to 40–50 FPS.
 *
 * - Software / CPU / disabled HW accel: 0 extra layers (1 encoder total)
 * - 90/120 FPS or 1440p/4K: 0 extra layers (dedicate 100% HW encode headroom to main layer)
 * - Dedicated NVIDIA/AMD HW GPU at <=1080p & <=60 FPS: max 1 extra layer (2 encoders total)
 * - Integrated Intel/unknown GPU: 0 extra layers (1 encoder total for solid 60 FPS)
 */
export function resolveDesktopSimulcastLayerCap(
  input: DesktopSimulcastCapInput,
): number {
  if (
    input.isSoftwareRenderer === true ||
    input.hasHardwareEncode === false ||
    input.hardwareMode === 'disabled'
  ) {
    return 0;
  }
  if (input.fps >= 90) {
    return 0;
  }
  if (input.quality === '1440p' || input.quality === '2160p') {
    return 0;
  }
  const vendor = (input.gpuVendor ?? '').toUpperCase();
  if ((vendor === 'NVIDIA' || vendor === 'AMD') && input.fps <= 60) {
    return 1;
  }
  return 0;
}

export type StabilizedPipelineHealthTone = 'warming' | 'healthy' | 'warning' | 'degraded';

export interface PipelineHealthSampleInput {
  stageKey: string;
  tone: Exclude<StabilizedPipelineHealthTone, 'warming'>;
  label: string;
  detail: string;
  hasMeasuredData: boolean;
  nowMs?: number;
}

export interface StabilizedPipelineHealth {
  tone: StabilizedPipelineHealthTone;
  stageKey: string;
  label: string;
  detail: string;
  consecutiveHealthySamples: number;
  isStable: boolean;
}

/**
 * Temporal sliding-window & hysteresis stabilizer for real-time pipeline diagnostics
 * (Desktop Broadcaster, Desktop Viewer, Web Viewer, and Mobile Web Viewer).
 *
 * Anti-flicker invariants:
 * - NEVER shows `healthy` (green) on a single noisy sample or while warming up:
 *   requires `minConsecutiveHealthy` (default 3) consecutive clean samples across all stages.
 * - NEVER shows `healthy` while any critical stage is degraded.
 * - Switching from `healthy` to `degraded`/`warning` (or switching between two bottleneck
 *   stages) requires `minConsecutiveDegraded` (default 2) consecutive samples so transient
 *   1-second jitter never flashes green/red or ping-pongs labels.
 * - Never fabricates FPS or reuses stale metrics: samples older than `staleMs` reset cleanly
 *   to `warming` until fresh telemetry arrives.
 */
export class PipelineHealthStabilizer {
  private readonly minConsecutiveHealthy: number;
  private readonly minConsecutiveDegraded: number;
  private readonly staleMs: number;
  private lastSampleAtMs = 0;
  private lastSampleSignature = '';
  private healthyStreak = 0;
  private pendingKey = '';
  private pendingCount = 0;
  private current: StabilizedPipelineHealth = {
    tone: 'warming',
    stageKey: 'warming',
    label: 'Estabilizando telemetria...',
    detail: 'Coletando amostras reais do pipeline antes de confirmar o estado geral.',
    consecutiveHealthySamples: 0,
    isStable: false,
  };

  constructor(options?: {
    minConsecutiveHealthy?: number;
    minConsecutiveDegraded?: number;
    staleMs?: number;
  }) {
    this.minConsecutiveHealthy = Math.max(2, options?.minConsecutiveHealthy ?? 3);
    this.minConsecutiveDegraded = Math.max(1, options?.minConsecutiveDegraded ?? 2);
    this.staleMs = Math.max(2000, options?.staleMs ?? 6000);
  }

  reset(): void {
    this.lastSampleAtMs = 0;
    this.lastSampleSignature = '';
    this.healthyStreak = 0;
    this.pendingKey = '';
    this.pendingCount = 0;
    this.current = {
      tone: 'warming',
      stageKey: 'warming',
      label: 'Estabilizando telemetria...',
      detail: 'Coletando amostras reais do pipeline antes de confirmar o estado geral.',
      consecutiveHealthySamples: 0,
      isStable: false,
    };
  }

  getCurrent(): StabilizedPipelineHealth {
    return { ...this.current };
  }

  push(sample: PipelineHealthSampleInput): StabilizedPipelineHealth {
    const now = sample.nowMs ?? Date.now();
    if (!sample.hasMeasuredData) {
      if (this.lastSampleAtMs > 0 && now - this.lastSampleAtMs > this.staleMs) {
        this.reset();
      }
      return this.getCurrent();
    }

    if (this.lastSampleAtMs > 0 && now - this.lastSampleAtMs > this.staleMs) {
      this.reset();
    }

    // Deduplicate React re-renders that evaluate the exact same snapshot within <250ms
    const sig = `${sample.tone}|${sample.stageKey}|${sample.label}|${sample.detail}`;
    if (sig === this.lastSampleSignature && now - this.lastSampleAtMs < 250) {
      return this.getCurrent();
    }
    this.lastSampleAtMs = now;
    this.lastSampleSignature = sig;

    if (sample.tone === 'healthy') {
      this.healthyStreak += 1;
      this.pendingKey = '';
      this.pendingCount = 0;

      if (this.healthyStreak >= this.minConsecutiveHealthy) {
        this.current = {
          tone: 'healthy',
          stageKey: sample.stageKey,
          label: sample.label,
          detail: sample.detail,
          consecutiveHealthySamples: this.healthyStreak,
          isStable: true,
        };
      } else if (this.current.tone === 'warming') {
        this.current = {
          tone: 'warming',
          stageKey: 'warming',
          label: 'Estabilizando telemetria...',
          detail: `Confirmando estabilidade real do pipeline (${this.healthyStreak}/${this.minConsecutiveHealthy} amostras saudáveis).`,
          consecutiveHealthySamples: this.healthyStreak,
          isStable: false,
        };
      } else {
        // Hold current degraded/warning state until minConsecutiveHealthy clean ticks occur
        // so the indicator NEVER flashes green for 1 second mid-bottleneck.
        this.current = {
          ...this.current,
          consecutiveHealthySamples: this.healthyStreak,
        };
      }
      return this.getCurrent();
    }

    // Non-healthy (warning or degraded) sample
    this.healthyStreak = 0;
    const candidateKey = `${sample.tone}:${sample.stageKey}`;

    if (this.current.tone === sample.tone && this.current.stageKey === sample.stageKey) {
      // Same ongoing issue — refresh live detail text cleanly without flicker
      this.pendingKey = '';
      this.pendingCount = 0;
      this.current = {
        tone: sample.tone,
        stageKey: sample.stageKey,
        label: sample.label,
        detail: sample.detail,
        consecutiveHealthySamples: 0,
        isStable: true,
      };
      return this.getCurrent();
    }

    if (this.pendingKey === candidateKey) {
      this.pendingCount += 1;
    } else {
      this.pendingKey = candidateKey;
      this.pendingCount = 1;
    }

    // While warming up, surface an immediate confirmed bottleneck on the 1st sample if
    // minConsecutiveDegraded is 1, or on the 2nd consecutive sample otherwise; never turn green.
    const required =
      this.current.tone === 'warming'
        ? Math.min(this.minConsecutiveDegraded, 2)
        : this.minConsecutiveDegraded;

    if (this.pendingCount >= required) {
      this.pendingKey = '';
      this.pendingCount = 0;
      this.current = {
        tone: sample.tone,
        stageKey: sample.stageKey,
        label: sample.label,
        detail: sample.detail,
        consecutiveHealthySamples: 0,
        isStable: true,
      };
    }

    return this.getCurrent();
  }
}

export type HonestPipelineStage =
  | 'initializing'
  | 'connecting'
  | 'capturing'
  | 'encoding'
  | 'transmitting'
  | 'receiving'
  | 'decoding'
  | 'presenting'
  | 'degraded'
  | 'reconnecting'
  | 'failed';

export interface HonestPipelineStageResult {
  stage: HonestPipelineStage;
  label: string;
  tone: StabilizedPipelineHealthTone;
  allowGreen: boolean;
  reason: string;
}

export interface HonestPipelineStageInput {
  role: 'broadcaster' | 'viewer';
  connectionStateLabel?: string | null;
  isReconnecting?: boolean;
  isFailed?: boolean;
  targetFps: number;
  captureFps?: number | null;
  encodeFps?: number | null;
  sentFps?: number | null;
  receivedFps?: number | null;
  decodedFps?: number | null;
  displayedFps?: number | null;
  framesEncoded?: number | null;
  framesDecoded?: number | null;
  softwareFallbackActive?: boolean;
  bottleneckCategory?: string | null;
  overallStatus?: 'optimal' | 'warning' | 'degraded' | null;
  miniTelaStalled?: boolean;
}

const HONEST_STAGE_LABELS: Record<HonestPipelineStage, string> = {
  initializing: 'Inicializando',
  connecting: 'Conectando',
  capturing: 'Capturando',
  encoding: 'Codificando',
  transmitting: 'Transmitindo',
  receiving: 'Recebendo',
  decoding: 'Decodificando',
  presenting: 'Apresentando',
  degraded: 'Degradado',
  reconnecting: 'Reconectando',
  failed: 'Falha',
};

/**
 * Resolves an honest, non-fabricated pipeline stage from real telemetry.
 * Strictly forbids green (`allowGreen: false`) while initializing, connecting,
 * reconnecting, failed, stalled (0 frames), running CPU software fallback,
 * or delivering below 80% of target FPS.
 */
export function resolveHonestPipelineStage(
  input: HonestPipelineStageInput,
): HonestPipelineStageResult {
  const connLower = String(input.connectionStateLabel || '').toLowerCase();
  const safeTargetFps = Math.max(15, Math.round(input.targetFps || 60));
  const minHealthyFps = safeTargetFps * 0.8;

  if (
    input.isFailed ||
    connLower.includes('falha') ||
    connLower.includes('encerrad') ||
    connLower.includes('desconect')
  ) {
    return {
      stage: 'failed',
      label: HONEST_STAGE_LABELS.failed,
      tone: 'degraded',
      allowGreen: false,
      reason: 'Sessão sem conexão ativa ou encerrada.',
    };
  }

  if (input.isReconnecting || connLower.includes('reconect')) {
    return {
      stage: 'reconnecting',
      label: HONEST_STAGE_LABELS.reconnecting,
      tone: 'warning',
      allowGreen: false,
      reason: 'Reconectando transporte WebRTC — nunca exibir estado verde durante recuperação.',
    };
  }

  if (
    connLower.includes('conectando') ||
    connLower.includes('negociando') ||
    connLower.includes('inicializ')
  ) {
    const isInit = connLower.includes('inicializ');
    return {
      stage: isInit ? 'initializing' : 'connecting',
      label: isInit ? HONEST_STAGE_LABELS.initializing : HONEST_STAGE_LABELS.connecting,
      tone: 'warming',
      allowGreen: false,
      reason: 'Aguardando conclusão da negociação e primeiros quadros reais.',
    };
  }

  if (input.miniTelaStalled) {
    return {
      stage: 'degraded',
      label: HONEST_STAGE_LABELS.degraded,
      tone: 'degraded',
      allowGreen: false,
      reason: 'Mini Tela (F9) sem novos quadros apresentados.',
    };
  }

  if (input.role === 'broadcaster') {
    const capFps = typeof input.captureFps === 'number' ? input.captureFps : null;
    const encFps = typeof input.encodeFps === 'number' ? input.encodeFps : null;
    const sntFps = typeof input.sentFps === 'number' ? input.sentFps : null;
    const encodedTotal = typeof input.framesEncoded === 'number' ? input.framesEncoded : null;

    if (capFps === null && encFps === null && sntFps === null) {
      return {
        stage: 'initializing',
        label: HONEST_STAGE_LABELS.initializing,
        tone: 'warming',
        allowGreen: false,
        reason: 'Coletando amostras iniciais de captura e codificação.',
      };
    }

    if (encodedTotal === 0 || (encFps !== null && encFps <= 0)) {
      const stage: HonestPipelineStage = capFps !== null && capFps > 0 ? 'capturing' : 'initializing';
      return {
        stage,
        label: HONEST_STAGE_LABELS[stage],
        tone: 'warming',
        allowGreen: false,
        reason: 'Captura ativa aguardando primeiros quadros codificados.',
      };
    }

    const bottleneckActive =
      Boolean(input.bottleneckCategory && input.bottleneckCategory !== 'none') ||
      input.overallStatus === 'degraded' ||
      input.overallStatus === 'warning' ||
      Boolean(input.softwareFallbackActive) ||
      (capFps !== null && capFps < minHealthyFps) ||
      (encFps !== null && encFps < minHealthyFps) ||
      (sntFps !== null && sntFps > 0 && sntFps < minHealthyFps);

    if (bottleneckActive) {
      return {
        stage: 'degraded',
        label: HONEST_STAGE_LABELS.degraded,
        tone: input.overallStatus === 'degraded' ? 'degraded' : 'warning',
        allowGreen: false,
        reason: input.softwareFallbackActive
          ? 'Fallback em CPU (Software) ativo.'
          : 'Taxa de quadros ou transporte abaixo do alvo.',
      };
    }

    if (sntFps !== null && sntFps >= minHealthyFps) {
      return {
        stage: 'transmitting',
        label: HONEST_STAGE_LABELS.transmitting,
        tone: 'healthy',
        allowGreen: true,
        reason: 'Captura, codificação e envio operando no alvo.',
      };
    }

    return {
      stage: 'encoding',
      label: HONEST_STAGE_LABELS.encoding,
      tone: 'healthy',
      allowGreen: true,
      reason: 'Captura e codificação no alvo aguardando espectadores.',
    };
  }

  // Viewer role
  const rxFps = typeof input.receivedFps === 'number' ? input.receivedFps : null;
  const decFps = typeof input.decodedFps === 'number' ? input.decodedFps : null;
  const dispFps = typeof input.displayedFps === 'number' ? input.displayedFps : null;
  const decodedTotal = typeof input.framesDecoded === 'number' ? input.framesDecoded : null;

  if (rxFps === null && decFps === null && dispFps === null) {
    return {
      stage: 'connecting',
      label: HONEST_STAGE_LABELS.connecting,
      tone: 'warming',
      allowGreen: false,
      reason: 'Aguardando primeiros quadros recebidos do transmissor.',
    };
  }

  if (decodedTotal === 0 || (decFps !== null && decFps <= 0)) {
    const stage: HonestPipelineStage = rxFps !== null && rxFps > 0 ? 'receiving' : 'connecting';
    return {
      stage,
      label: HONEST_STAGE_LABELS[stage],
      tone: 'warming',
      allowGreen: false,
      reason: 'Recebendo fluxo, aguardando decodificação do primeiro quadro.',
    };
  }

  const viewerDegraded =
    Boolean(input.bottleneckCategory && input.bottleneckCategory !== 'none' && input.bottleneckCategory !== 'optimal') ||
    input.overallStatus === 'degraded' ||
    input.overallStatus === 'warning' ||
    (decFps !== null && decFps < minHealthyFps) ||
    (dispFps !== null && dispFps < minHealthyFps);

  if (viewerDegraded) {
    return {
      stage: 'degraded',
      label: HONEST_STAGE_LABELS.degraded,
      tone: input.overallStatus === 'degraded' ? 'degraded' : 'warning',
      allowGreen: false,
      reason: 'Recepção, decodificação ou apresentação abaixo da taxa alvo.',
    };
  }

  if (dispFps !== null && dispFps >= minHealthyFps) {
    return {
      stage: 'presenting',
      label: HONEST_STAGE_LABELS.presenting,
      tone: 'healthy',
      allowGreen: true,
      reason: 'Recepção, decodificação e apresentação estáveis no alvo.',
    };
  }

  return {
    stage: 'decoding',
    label: HONEST_STAGE_LABELS.decoding,
    tone: 'healthy',
    allowGreen: true,
    reason: 'Decodificando vídeo no alvo.',
  };
}

export type WebRtcMediaPipelineStage =
  | 'initializing'
  | 'signaling-connected'
  | 'ice-checking'
  | 'ice-connected'
  | 'dtls-connected'
  | 'receiving-media'
  | 'decoding'
  | 'presenting'
  | 'reconnecting'
  | 'failed';

export interface WebRtcMediaPipelineStageInput {
  signalingConnected?: boolean | null;
  signalingState?: 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed' | string | null;
  iceConnectionState?: RTCIceConnectionState | 'unknown' | string | null;
  dtlsState?: 'new' | 'connecting' | 'connected' | 'closed' | 'failed' | 'unknown' | string | null;
  connectionStateLabel?: string | null;
  isReconnecting?: boolean;
  isFailed?: boolean;
  tracksReceived?: number | null;
  framesReceived?: number | null;
  framesDecoded?: number | null;
  framesPresented?: number | null;
  receivedFps?: number | null;
  decodedFps?: number | null;
  displayedFps?: number | null;
  targetFps?: number | null;
  bottleneckStage?: string | null;
  overallStatus?: 'optimal' | 'warning' | 'degraded' | null;
  miniTelaStalled?: boolean;
}

export interface WebRtcMediaPipelineStageResult {
  stage: WebRtcMediaPipelineStage;
  label: string;
  tone: StabilizedPipelineHealthTone;
  allowGreen: boolean;
  hasRealMedia: boolean;
  reason: string;
}

export const WEBRTC_MEDIA_STAGE_LABELS: Record<WebRtcMediaPipelineStage, string> = {
  initializing: 'Inicializando',
  'signaling-connected': 'Sinalização conectada',
  'ice-checking': 'ICE checking',
  'ice-connected': 'ICE connected',
  'dtls-connected': 'DTLS conectado',
  'receiving-media': 'Recebendo mídia',
  decoding: 'Decodificando',
  presenting: 'Apresentando quadros',
  reconnecting: 'Reconectando',
  failed: 'Falha definitiva',
};

/**
 * Resolves the 10-state separated WebRTC/Media pipeline stage from real transport & media telemetry.
 * STRICT INVARIANT:
 * - Never emits `allowGreen: true` or `tone: 'healthy'` unless signaling is active, ICE is connected/completed,
 *   DTLS is connected, at least one media track is received, real frames are decoded AND presented, and
 *   no active bottleneck/degradation exists.
 * - Eliminates false-positive "Fluxo saudável" on black screens, ICE unknown, DTLS pending, or signaling reconnect loops.
 */
export function resolveWebRtcMediaPipelineStage(
  input: WebRtcMediaPipelineStageInput,
): WebRtcMediaPipelineStageResult {
  const connLower = String(input.connectionStateLabel || '').toLowerCase();
  const sigState = String(input.signalingState || '').toLowerCase();
  const iceState = String(input.iceConnectionState || 'unknown').toLowerCase();
  const dtlsState = String(input.dtlsState || 'unknown').toLowerCase();

  const tracksReceived =
    typeof input.tracksReceived === 'number' && Number.isFinite(input.tracksReceived)
      ? input.tracksReceived
      : 0;
  const framesReceived =
    typeof input.framesReceived === 'number' && Number.isFinite(input.framesReceived)
      ? input.framesReceived
      : 0;
  const framesDecoded =
    typeof input.framesDecoded === 'number' && Number.isFinite(input.framesDecoded)
      ? input.framesDecoded
      : 0;
  const framesPresented =
    typeof input.framesPresented === 'number' && Number.isFinite(input.framesPresented)
      ? input.framesPresented
      : 0;
  const rxFps =
    typeof input.receivedFps === 'number' && Number.isFinite(input.receivedFps)
      ? input.receivedFps
      : null;
  const decFps =
    typeof input.decodedFps === 'number' && Number.isFinite(input.decodedFps)
      ? input.decodedFps
      : null;
  const dispFps =
    typeof input.displayedFps === 'number' && Number.isFinite(input.displayedFps)
      ? input.displayedFps
      : null;

  const hasReceivingMedia =
    tracksReceived > 0 && (framesReceived > 0 || (rxFps !== null && rxFps > 0));
  const hasDecodingMedia =
    tracksReceived > 0 && (framesDecoded > 0 || (decFps !== null && decFps > 0));
  const hasPresentingMedia =
    tracksReceived > 0 &&
    (framesPresented > 0 || (dispFps !== null && dispFps > 0)) &&
    (hasDecodingMedia || (dispFps !== null && dispFps > 0));

  const iceConnected = iceState === 'connected' || iceState === 'completed';
  const iceChecking = iceState === 'checking';
  const iceFailed = iceState === 'failed' || iceState === 'closed';
  const iceDisconnected = iceState === 'disconnected';
  const dtlsConnected = dtlsState === 'connected';
  const dtlsFailed = dtlsState === 'failed' || dtlsState === 'closed';

  // 1. Definitive failure
  if (
    input.isFailed ||
    dtlsFailed ||
    (iceFailed && !input.isReconnecting) ||
    connLower.includes('falha') ||
    connLower.includes('encerrad')
  ) {
    return {
      stage: 'failed',
      label: WEBRTC_MEDIA_STAGE_LABELS.failed,
      tone: 'degraded',
      allowGreen: false,
      hasRealMedia: false,
      reason: dtlsFailed
        ? 'Handshake DTLS falhou ou foi encerrado.'
        : iceFailed
          ? 'Negociação ICE falhou sem rota ativa.'
          : 'Conexão WebRTC encerrada com falha definitiva.',
    };
  }

  // 2. Active reconnection (signaling or ICE disconnected/reconnecting)
  if (
    input.isReconnecting ||
    input.signalingConnected === false ||
    sigState === 'reconnecting' ||
    iceDisconnected ||
    connLower.includes('reconect')
  ) {
    return {
      stage: 'reconnecting',
      label: WEBRTC_MEDIA_STAGE_LABELS.reconnecting,
      tone: 'warning',
      allowGreen: false,
      hasRealMedia: false,
      reason:
        input.signalingConnected === false || sigState === 'reconnecting'
          ? 'Sinalização em reconexão — aguardando restabelecimento real da rota.'
          : 'Transporte WebRTC/ICE em reconexão ativa.',
    };
  }

  // 3. Real presenting frames — ONLY state allowed to become green
  if (hasPresentingMedia && iceConnected && dtlsConnected) {
    const safeTargetFps = Math.max(15, Math.round(input.targetFps || 60));
    const minHealthyFps = safeTargetFps * 0.8;
    const hasBottleneck =
      Boolean(input.miniTelaStalled) ||
      Boolean(
        input.bottleneckStage &&
          input.bottleneckStage !== 'none' &&
          input.bottleneckStage !== 'optimal',
      ) ||
      input.overallStatus === 'degraded' ||
      input.overallStatus === 'warning' ||
      (decFps !== null && decFps < minHealthyFps) ||
      (dispFps !== null && dispFps < minHealthyFps);

    if (hasBottleneck) {
      return {
        stage: 'presenting',
        label: WEBRTC_MEDIA_STAGE_LABELS.presenting,
        tone: input.overallStatus === 'degraded' || input.miniTelaStalled ? 'degraded' : 'warning',
        allowGreen: false,
        hasRealMedia: true,
        reason: input.miniTelaStalled
          ? 'Quadros principais ativos, mas Mini Tela (F9) sem avanço de quadros.'
          : 'Apresentando quadros abaixo do alvo ou com gargalo ativo.',
      };
    }

    return {
      stage: 'presenting',
      label: WEBRTC_MEDIA_STAGE_LABELS.presenting,
      tone: 'healthy',
      allowGreen: true,
      hasRealMedia: true,
      reason: 'Sinalização, ICE, DTLS, decodificação e apresentação de quadros confirmados.',
    };
  }

  // 4. Decoding frames (not yet confirmed presenting)
  if (hasDecodingMedia && iceConnected && dtlsConnected) {
    return {
      stage: 'decoding',
      label: WEBRTC_MEDIA_STAGE_LABELS.decoding,
      tone: 'warming',
      allowGreen: false,
      hasRealMedia: true,
      reason: 'Quadros decodificados — aguardando apresentação confirmada no vídeo.',
    };
  }

  // 5. Receiving media tracks/packets (not yet decoded)
  if ((hasReceivingMedia || tracksReceived > 0) && iceConnected && dtlsConnected) {
    return {
      stage: 'receiving-media',
      label: WEBRTC_MEDIA_STAGE_LABELS['receiving-media'],
      tone: 'warming',
      allowGreen: false,
      hasRealMedia: false,
      reason: 'Faixas de mídia recebidas via DTLS — aguardando primeiro quadro decodificado.',
    };
  }

  // 6. DTLS connected (waiting for media tracks/frames)
  if (dtlsConnected && iceConnected) {
    return {
      stage: 'dtls-connected',
      label: WEBRTC_MEDIA_STAGE_LABELS['dtls-connected'],
      tone: 'warming',
      allowGreen: false,
      hasRealMedia: false,
      reason: 'Túnel DTLS estabelecido — aguardando chegada de faixas de vídeo/áudio.',
    };
  }

  // 7. ICE connected (waiting for DTLS handshake)
  if (iceConnected) {
    return {
      stage: 'ice-connected',
      label: WEBRTC_MEDIA_STAGE_LABELS['ice-connected'],
      tone: 'warming',
      allowGreen: false,
      hasRealMedia: false,
      reason: 'Rota ICE conectada — aguardando conclusão do handshake DTLS.',
    };
  }

  // 8. ICE checking
  if (iceChecking) {
    return {
      stage: 'ice-checking',
      label: WEBRTC_MEDIA_STAGE_LABELS['ice-checking'],
      tone: 'warming',
      allowGreen: false,
      hasRealMedia: false,
      reason: 'Testando pares de candidatos ICE (host / srflx / TURN relay).',
    };
  }

  // 9. Signaling connected (waiting for SDP / ICE checking)
  if (input.signalingConnected === true || sigState === 'connected') {
    return {
      stage: 'signaling-connected',
      label: WEBRTC_MEDIA_STAGE_LABELS['signaling-connected'],
      tone: 'warming',
      allowGreen: false,
      hasRealMedia: false,
      reason: 'Sinalização conectada — aguardando oferta SDP e verificação ICE.',
    };
  }

  // 10. Initializing
  return {
    stage: 'initializing',
    label: WEBRTC_MEDIA_STAGE_LABELS.initializing,
    tone: 'warming',
    allowGreen: false,
    hasRealMedia: false,
    reason: 'Inicializando sessão WebRTC e canal de sinalização.',
  };
}

export interface PercentileStatsSnapshot {
  readonly avg: number | null;
  readonly p50: number | null;
  readonly p95: number | null;
  readonly p99: number | null;
  readonly min: number | null;
  readonly max: number | null;
  readonly sampleCount: number;
}

/**
 * Bounded O(1)-memory sliding-window percentile tracker (avg / p50 / p95 / p99)
 * for per-stage pipeline latencies: capture, encode, transport RTT, jitter, decode,
 * and frame presentation interval.
 */
export class RollingPercentileTracker {
  private readonly maxSamples: number;
  private values: number[] = [];

  constructor(maxSamples = 180) {
    this.maxSamples = Math.max(10, Math.min(1200, Math.round(maxSamples)));
  }

  push(value: number | null | undefined): void {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return;
    this.values.push(value);
    if (this.values.length > this.maxSamples) {
      this.values.shift();
    }
  }

  reset(): void {
    this.values = [];
  }

  getSnapshot(): PercentileStatsSnapshot {
    if (this.values.length === 0) {
      return {
        avg: null,
        p50: null,
        p95: null,
        p99: null,
        min: null,
        max: null,
        sampleCount: 0,
      };
    }
    const sorted = [...this.values].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const pick = (q: number): number => {
      if (sorted.length === 1) return Number(sorted[0].toFixed(2));
      const idx = q * (sorted.length - 1);
      const lo = Math.floor(idx);
      const hi = Math.min(sorted.length - 1, lo + 1);
      const frac = idx - lo;
      return Number((sorted[lo] * (1 - frac) + sorted[hi] * frac).toFixed(2));
    };
    return {
      avg: Number((sum / sorted.length).toFixed(2)),
      p50: pick(0.5),
      p95: pick(0.95),
      p99: pick(0.99),
      min: Number(sorted[0].toFixed(2)),
      max: Number(sorted[sorted.length - 1].toFixed(2)),
      sampleCount: sorted.length,
    };
  }
}

export type PipelineTrafficLightColor = 'green' | 'yellow' | 'red';

export interface SevenStageFpsBreakdown {
  readonly requestedFps: number;
  readonly capturedFps: number | null;
  readonly encodedFps: number | null;
  readonly sentFps: number | null;
  readonly receivedFps: number | null;
  readonly decodedFps: number | null;
  readonly presentedFps: number | null;
  readonly miniTelaPresentedFps: number | null;
}

export interface PipelineTrafficLightInput {
  role: 'broadcaster' | 'viewer';
  requestedFps: number;
  capturedFps?: number | null;
  encodedFps?: number | null;
  sentFps?: number | null;
  receivedFps?: number | null;
  decodedFps?: number | null;
  presentedFps?: number | null;
  miniTelaActive?: boolean;
  miniTelaPresentedFps?: number | null;
  encodeTimeMs?: number | null;
  decodeTimeMs?: number | null;
  rttMs?: number | null;
  jitterMs?: number | null;
  packetLossRate?: number | null;
  droppedFramesDelta?: number | null;
  softwareFallbackActive?: boolean;
  isReconnecting?: boolean;
  isFailed?: boolean;
  monitorHz?: number | null;
  isMobileWeb?: boolean;
}

export interface PipelineTrafficLightResult {
  readonly color: PipelineTrafficLightColor;
  readonly badgeLabel: 'VERDE' | 'AMARELO' | 'VERMELHO';
  readonly headline: string;
  readonly bottleneckStage:
    | 'none'
    | 'connection'
    | 'capture'
    | 'encode'
    | 'transport'
    | 'decode'
    | 'present'
    | 'mini-tela'
    | 'monitor-vsync';
  readonly explanation: string;
  readonly effectiveTargetFps: number;
  readonly fps: SevenStageFpsBreakdown;
}

function cleanFps(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0
    ? Number(val.toFixed(1))
    : null;
}

/**
 * Honest 7-stage pipeline traffic light (VERDE / AMARELO / VERMELHO).
 * Strictly separates Requested, Captured, Encoded, Sent, Received, Decoded, Presented,
 * and independent Mini Tela Presented FPS — NEVER shows VERDE when any active stage
 * fails its calibrated target or hardware/network budget.
 */
export function evaluatePipelineTrafficLight(
  input: PipelineTrafficLightInput,
): PipelineTrafficLightResult {
  const requestedFps = Math.max(15, Math.min(240, Math.round(input.requestedFps || 60)));
  const monitorCap =
    typeof input.monitorHz === 'number' && Number.isFinite(input.monitorHz) && input.monitorHz >= 30
      ? Math.round(input.monitorHz)
      : null;
  const effectiveTargetFps =
    monitorCap !== null ? Math.min(requestedFps, monitorCap) : requestedFps;
  const frameBudgetMs = 1000 / effectiveTargetFps;
  const greenMinFps = effectiveTargetFps * 0.9;
  const yellowMinFps = effectiveTargetFps * 0.75;

  const fps: SevenStageFpsBreakdown = {
    requestedFps,
    capturedFps: cleanFps(input.capturedFps),
    encodedFps: cleanFps(input.encodedFps),
    sentFps: cleanFps(input.sentFps),
    receivedFps: cleanFps(input.receivedFps),
    decodedFps: cleanFps(input.decodedFps),
    presentedFps: cleanFps(input.presentedFps),
    miniTelaPresentedFps: input.miniTelaActive ? cleanFps(input.miniTelaPresentedFps) : null,
  };

  const loss = Math.max(0, input.packetLossRate ?? 0);
  const jitter = Math.max(0, input.jitterMs ?? 0);
  const rtt = Math.max(0, input.rttMs ?? 0);
  const encodeMs =
    typeof input.encodeTimeMs === 'number' && Number.isFinite(input.encodeTimeMs)
      ? input.encodeTimeMs
      : null;
  const decodeMs =
    typeof input.decodeTimeMs === 'number' && Number.isFinite(input.decodeTimeMs)
      ? input.decodeTimeMs
      : null;
  const drops = Math.max(0, input.droppedFramesDelta ?? 0);

  if (input.isFailed) {
    return {
      color: 'red',
      badgeLabel: 'VERMELHO',
      headline: 'Conexão falhou ou foi encerrada',
      bottleneckStage: 'connection',
      explanation: 'Transporte WebRTC/sinalização sem conexão ativa.',
      effectiveTargetFps,
      fps,
    };
  }

  if (input.isReconnecting) {
    return {
      color: 'red',
      badgeLabel: 'VERMELHO',
      headline: 'Reconectando transmissão',
      bottleneckStage: 'connection',
      explanation: 'Sinalização ou ICE em reconexão ativa — aguardando restabelecimento.',
      effectiveTargetFps,
      fps,
    };
  }

  if (input.miniTelaActive) {
    if (fps.miniTelaPresentedFps !== null && fps.miniTelaPresentedFps < yellowMinFps) {
      return {
        color: 'red',
        badgeLabel: 'VERMELHO',
        headline: 'Mini Tela (F9) abaixo da taxa esperada',
        bottleneckStage: 'mini-tela',
        explanation:
          fps.miniTelaPresentedFps === 0
            ? 'Mini Tela (F9) sem quadros apresentados (0 FPS).'
            : `Mini Tela apresentando ${Math.round(fps.miniTelaPresentedFps)} FPS para alvo de ${effectiveTargetFps} FPS.`,
        effectiveTargetFps,
        fps,
      };
    }
  }

  // Broadcaster stages: Capture -> Encode -> Transport/Send
  if (input.role === 'broadcaster') {
    if (fps.capturedFps === null && fps.encodedFps === null && fps.sentFps === null) {
      return {
        color: 'yellow',
        badgeLabel: 'AMARELO',
        headline: 'Aguardando medições reais',
        bottleneckStage: 'capture',
        explanation: 'Coletando amostras iniciais de captura, codificação e envio.',
        effectiveTargetFps,
        fps,
      };
    }

    if (fps.capturedFps !== null && fps.capturedFps < yellowMinFps) {
      return {
        color: 'red',
        badgeLabel: 'VERMELHO',
        headline: 'Gargalo na Captura',
        bottleneckStage: 'capture',
        explanation: `Captura em ${Math.round(fps.capturedFps)} FPS (alvo ${effectiveTargetFps} FPS) — verifique carga 3D do jogo, VSync/DWM ou captura entre GPUs.`,
        effectiveTargetFps,
        fps,
      };
    }

    if (
      (fps.encodedFps !== null && fps.encodedFps < yellowMinFps) ||
      (encodeMs !== null && encodeMs > frameBudgetMs * 1.05)
    ) {
      return {
        color: 'red',
        badgeLabel: 'VERMELHO',
        headline: input.softwareFallbackActive
          ? 'Gargalo no Encoder (Fallback CPU)'
          : 'Gargalo na Codificação',
        bottleneckStage: 'encode',
        explanation:
          encodeMs !== null && encodeMs > frameBudgetMs * 1.05
            ? `Tempo de encode em ${encodeMs.toFixed(1).replace('.', ',')} ms/frame (limite ${frameBudgetMs.toFixed(1).replace('.', ',')} ms para ${effectiveTargetFps} FPS).`
            : `Codificado em ${Math.round(fps.encodedFps ?? 0)} FPS abaixo da captura (${Math.round(fps.capturedFps ?? 0)} FPS).`,
        effectiveTargetFps,
        fps,
      };
    }

    if (loss >= 0.03 || rtt >= 220 || (fps.sentFps !== null && fps.sentFps > 0 && fps.sentFps < yellowMinFps)) {
      return {
        color: 'red',
        badgeLabel: 'VERMELHO',
        headline: 'Gargalo no Transporte/Rede',
        bottleneckStage: 'transport',
        explanation: `Transporte degradado: perda ${(loss * 100).toFixed(1).replace('.', ',')}% · RTT ${Math.round(rtt)} ms · envio ${fps.sentFps !== null ? Math.round(fps.sentFps) : '—'} FPS.`,
        effectiveTargetFps,
        fps,
      };
    }

    if (
      input.softwareFallbackActive ||
      (fps.capturedFps !== null && fps.capturedFps < greenMinFps) ||
      (fps.encodedFps !== null && fps.encodedFps < greenMinFps) ||
      (fps.sentFps !== null && fps.sentFps > 0 && fps.sentFps < greenMinFps) ||
      (encodeMs !== null && encodeMs > frameBudgetMs * 0.8) ||
      loss >= 0.01 ||
      jitter >= 22 ||
      rtt >= 130 ||
      drops >= 5
    ) {
      const stage = input.softwareFallbackActive || (encodeMs !== null && encodeMs > frameBudgetMs * 0.8)
        ? 'encode'
        : fps.capturedFps !== null && fps.capturedFps < greenMinFps
          ? 'capture'
          : 'transport';
      return {
        color: 'yellow',
        badgeLabel: 'AMARELO',
        headline: 'Desempenho parcial (atenção)',
        bottleneckStage: stage,
        explanation: input.softwareFallbackActive
          ? 'Encoder em software (CPU) ativo — prefira aceleração por hardware GPU.'
          : `Oscilação leve detectada (Cap ${fps.capturedFps ?? '—'} · Enc ${fps.encodedFps ?? '—'} · Env ${fps.sentFps ?? '—'} FPS).`,
        effectiveTargetFps,
        fps,
      };
    }

    return {
      color: 'green',
      badgeLabel: 'VERDE',
      headline: `Estável em ${effectiveTargetFps} FPS`,
      bottleneckStage: 'none',
      explanation: `Captura (${fps.capturedFps ?? '—'}), codificação (${fps.encodedFps ?? '—'}) e envio (${fps.sentFps ?? '—'}) operando dentro do orçamento de ${frameBudgetMs.toFixed(1).replace('.', ',')} ms/frame.`,
      effectiveTargetFps,
      fps,
    };
  }

  // Viewer stages: Receive -> Decode -> Present (and independent Mini Tela)
  if (fps.receivedFps === null && fps.decodedFps === null && fps.presentedFps === null) {
    return {
      color: 'yellow',
      badgeLabel: 'AMARELO',
      headline: 'Aguardando primeiros quadros',
      bottleneckStage: 'transport',
      explanation: 'Conectado aguardando recebimento, decodificação e apresentação de quadros.',
      effectiveTargetFps,
      fps,
    };
  }

  const activePresentedFps = input.miniTelaActive
    ? fps.miniTelaPresentedFps ?? fps.presentedFps
    : fps.presentedFps;
  const decodeLimitMs = input.isMobileWeb ? frameBudgetMs * 1.3 : frameBudgetMs * 0.9;

  if (loss >= 0.03 || rtt >= 220 || (fps.receivedFps !== null && fps.receivedFps < yellowMinFps)) {
    return {
      color: 'red',
      badgeLabel: 'VERMELHO',
      headline: 'Gargalo na Recepção / Rede',
      bottleneckStage: 'transport',
      explanation: `Recebendo ${Math.round(fps.receivedFps ?? 0)} FPS (alvo ${effectiveTargetFps} FPS) · perda ${(loss * 100).toFixed(1).replace('.', ',')}% · RTT ${Math.round(rtt)} ms.`,
      effectiveTargetFps,
      fps,
    };
  }

  if (
    (fps.decodedFps !== null && fps.decodedFps < yellowMinFps) ||
    (decodeMs !== null && decodeMs > decodeLimitMs)
  ) {
    return {
      color: 'red',
      badgeLabel: 'VERMELHO',
      headline: 'Gargalo na Decodificação',
      bottleneckStage: 'decode',
      explanation:
        decodeMs !== null && decodeMs > decodeLimitMs
          ? `Decodificação levando ${decodeMs.toFixed(1).replace('.', ',')} ms/frame (limite ${decodeLimitMs.toFixed(1).replace('.', ',')} ms).`
          : `Decodificado em ${Math.round(fps.decodedFps ?? 0)} FPS abaixo do recebido (${Math.round(fps.receivedFps ?? 0)} FPS).`,
      effectiveTargetFps,
      fps,
    };
  }

  const vsyncCapped = Boolean(
    monitorCap !== null &&
      requestedFps > monitorCap &&
      fps.receivedFps !== null &&
      fps.receivedFps >= requestedFps * 0.85 &&
      activePresentedFps !== null &&
      activePresentedFps >= monitorCap * 0.85,
  );
  if (vsyncCapped) {
    return {
      color: 'yellow',
      badgeLabel: 'AMARELO',
      headline: `Limitado pelo monitor (${monitorCap} Hz)`,
      bottleneckStage: 'monitor-vsync',
      explanation: `Fluxo chegando a ${Math.round(fps.receivedFps!)} FPS, mas exibido a ${Math.round(activePresentedFps!)} FPS devido ao monitor de ${monitorCap} Hz.`,
      effectiveTargetFps,
      fps,
    };
  }

  if (activePresentedFps !== null && activePresentedFps < yellowMinFps) {
    return {
      color: 'red',
      badgeLabel: 'VERMELHO',
      headline: 'Gargalo na Apresentação / Render',
      bottleneckStage: input.miniTelaActive ? 'mini-tela' : 'present',
      explanation: `Recebendo ${Math.round(fps.receivedFps ?? 0)} FPS e decodificando ${Math.round(fps.decodedFps ?? 0)} FPS, mas apresentando ${Math.round(activePresentedFps)} FPS.`,
      effectiveTargetFps,
      fps,
    };
  }

  if (
    (fps.receivedFps !== null && fps.receivedFps < greenMinFps) ||
    (fps.decodedFps !== null && fps.decodedFps < greenMinFps) ||
    (activePresentedFps !== null && activePresentedFps < greenMinFps) ||
    loss >= 0.01 ||
    jitter >= 22 ||
    rtt >= 140 ||
    drops >= 5
  ) {
    return {
      color: 'yellow',
      badgeLabel: 'AMARELO',
      headline: 'Reprodução com leve oscilação',
      bottleneckStage:
        activePresentedFps !== null && activePresentedFps < greenMinFps
          ? 'present'
          : 'transport',
      explanation: `Rx ${fps.receivedFps ?? '—'} · Dec ${fps.decodedFps ?? '—'} · Exibido ${activePresentedFps ?? '—'} FPS (alvo ${effectiveTargetFps} FPS).`,
      effectiveTargetFps,
      fps,
    };
  }

  return {
    color: 'green',
    badgeLabel: 'VERDE',
    headline: `Reprodução fluida (${effectiveTargetFps} FPS)`,
    bottleneckStage: 'none',
    explanation: `Recebendo (${fps.receivedFps ?? '—'}), decodificando (${fps.decodedFps ?? '—'}) e apresentando (${activePresentedFps ?? '—'}) dentro da meta.`,
    effectiveTargetFps,
    fps,
  };
}

export interface HighFpsCapabilityInput {
  monitorRefreshHz?: number | null;
  captureMaxFps?: number | null;
  hasHardwareEncoder: boolean;
  hasHardwareDecoder?: boolean;
  measuredEncodeTimeMs?: number | null;
  measuredDecodeTimeMs?: number | null;
  availableUploadBps?: number | null;
  isDesktopWindows: boolean;
  nativeEngineActive?: boolean;
}

export interface HighFpsReadinessReport {
  readonly targetFps: 60 | 90 | 120;
  readonly frameBudgetMs: number;
  readonly allowed: boolean;
  readonly status: 'ready' | 'conditional' | 'blocked';
  readonly recommendedMaxFps: 30 | 60 | 90 | 120;
  readonly blockingReasons: string[];
  readonly advisories: string[];
}

/**
 * Capability-gated readiness evaluator for 60, 90, and 120 FPS (ETAPA G).
 * Enforces strict frame budgets (16.67 ms / 11.11 ms / 8.33 ms), monitor refresh rate,
 * capture API capability, hardware encoder/decoder availability, and upload headroom.
 * NEVER artificially promotes 90/120 FPS on 60 Hz monitors or incapable hardware.
 */
export function evaluateHighFpsReadiness(
  targetFps: 60 | 90 | 120,
  caps: HighFpsCapabilityInput,
): HighFpsReadinessReport {
  const frameBudgetMs = Number((1000 / targetFps).toFixed(2));
  const blockingReasons: string[] = [];
  const advisories: string[] = [];

  if (!caps.hasHardwareEncoder) {
    if (targetFps >= 90) {
      blockingReasons.push(
        `${targetFps} FPS requer codificador de hardware (NVENC/AMF/QSV) para cumprir orçamento de ${frameBudgetMs} ms/frame.`,
      );
    } else {
      advisories.push(
        'Codificador por software (CPU) detectado — 60 FPS pode oscilar em jogos pesados.',
      );
    }
  }

  if (
    typeof caps.monitorRefreshHz === 'number' &&
    Number.isFinite(caps.monitorRefreshHz) &&
    caps.monitorRefreshHz > 0 &&
    caps.monitorRefreshHz < targetFps - 2
  ) {
    blockingReasons.push(
      `Monitor atual opera a ${Math.round(caps.monitorRefreshHz)} Hz — insuficiente para capturar/exibir ${targetFps} FPS reais.`,
    );
  }

  if (
    typeof caps.captureMaxFps === 'number' &&
    Number.isFinite(caps.captureMaxFps) &&
    caps.captureMaxFps > 0 &&
    caps.captureMaxFps < targetFps - 2
  ) {
    blockingReasons.push(
      `API de captura reportou limite máximo de ${Math.round(caps.captureMaxFps)} FPS (abaixo de ${targetFps} FPS).`,
    );
  }

  if (targetFps === 120 && !caps.isDesktopWindows) {
    blockingReasons.push(
      '120 FPS sustentado requer o aplicativo Desktop Windows (DXGI/WGC nativo) devido ao limite do compositor de navegador.',
    );
  }

  if (
    typeof caps.measuredEncodeTimeMs === 'number' &&
    Number.isFinite(caps.measuredEncodeTimeMs) &&
    caps.measuredEncodeTimeMs > frameBudgetMs * 0.78
  ) {
    blockingReasons.push(
      `Tempo médio de encode (${caps.measuredEncodeTimeMs.toFixed(1)} ms) excede margem segura de ${(frameBudgetMs * 0.78).toFixed(1)} ms para ${targetFps} FPS.`,
    );
  }

  if (caps.hasHardwareDecoder === false && targetFps >= 90) {
    blockingReasons.push(
      `Decodificação por software no espectador não garante ${targetFps} FPS sem descartes.`,
    );
  }

  if (
    typeof caps.measuredDecodeTimeMs === 'number' &&
    Number.isFinite(caps.measuredDecodeTimeMs) &&
    caps.measuredDecodeTimeMs > frameBudgetMs * 0.8
  ) {
    blockingReasons.push(
      `Tempo de decode (${caps.measuredDecodeTimeMs.toFixed(1)} ms) excede orçamento de ${frameBudgetMs} ms para ${targetFps} FPS.`,
    );
  }

  const requiredMinUploadBps =
    targetFps === 120 ? 14_000_000 : targetFps === 90 ? 11_000_000 : 6_000_000;
  if (
    typeof caps.availableUploadBps === 'number' &&
    Number.isFinite(caps.availableUploadBps) &&
    caps.availableUploadBps > 0 &&
    caps.availableUploadBps < requiredMinUploadBps
  ) {
    advisories.push(
      `Upload estimado (${(caps.availableUploadBps / 1_000_000).toFixed(1)} Mbps) abaixo do ideal (${Math.round(requiredMinUploadBps / 1_000_000)} Mbps) para ${targetFps} FPS.`,
    );
    if (targetFps >= 90) {
      blockingReasons.push(
        `Upload insuficiente para sustentar ${targetFps} FPS sem degradação severa de imagem.`,
      );
    }
  }

  if (targetFps >= 90 && caps.isDesktopWindows && caps.nativeEngineActive === false) {
    advisories.push(
      `Para ${targetFps} FPS com menor latência e menos carga em jogos, recomenda-se o BLACK ENGINE Native.`,
    );
  }

  const displayCeiling =
    typeof caps.monitorRefreshHz === 'number' && caps.monitorRefreshHz > 0
      ? caps.monitorRefreshHz
      : 120;
  const captureCeiling =
    typeof caps.captureMaxFps === 'number' && caps.captureMaxFps > 0
      ? caps.captureMaxFps
      : 120;
  const effectiveCeiling = Math.min(displayCeiling, captureCeiling);
  let recommendedMaxFps: 30 | 60 | 90 | 120 = 60;
  if (!caps.hasHardwareEncoder) {
    recommendedMaxFps = effectiveCeiling >= 60 ? 60 : 30;
  } else if (caps.isDesktopWindows && effectiveCeiling >= 118 && (caps.measuredEncodeTimeMs ?? 0) <= 6.5) {
    recommendedMaxFps = 120;
  } else if (effectiveCeiling >= 88 && (caps.measuredEncodeTimeMs ?? 0) <= 8.5) {
    recommendedMaxFps = 90;
  } else if (effectiveCeiling >= 58) {
    recommendedMaxFps = 60;
  } else {
    recommendedMaxFps = 30;
  }

  const allowed = blockingReasons.length === 0;
  const status: HighFpsReadinessReport['status'] = !allowed
    ? 'blocked'
    : advisories.length > 0
      ? 'conditional'
      : 'ready';

  return {
    targetFps,
    frameBudgetMs,
    allowed,
    status,
    recommendedMaxFps,
    blockingReasons,
    advisories,
  };
}




