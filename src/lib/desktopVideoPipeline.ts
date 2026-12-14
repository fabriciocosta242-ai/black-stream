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
  const floorMs = input.preferUltraLowLatency !== false ? Math.max(16, Math.round(frameMs * 1.15)) : 28;

  let desiredMs: number;
  let profile: DesktopReceiverBufferProfile;
  let reason: string;

  if (freezes > 0 || loss >= 0.03 || jitter >= 25) {
    desiredMs = Math.min(120, Math.round(Math.max(68, jitter * 2.6 + loss * 650)));
    profile = 'protective';
    reason = `Jitter/perda elevados (${jitter.toFixed(1)} ms · ${(loss * 100).toFixed(1)}%) — ampliando buffer para evitar travamentos.`;
  } else if (loss >= 0.01 || jitter >= 12) {
    desiredMs = Math.min(68, Math.round(Math.max(38, jitter * 2.2 + 14)));
    profile = 'balanced';
    reason = `Oscilação moderada (${jitter.toFixed(1)} ms) — mantendo buffer balanceado.`;
  } else if (loss >= 0.003 || jitter >= 6) {
    desiredMs = Math.min(38, Math.round(Math.max(26, jitter * 2.0 + 12)));
    profile = 'low-latency';
    reason = `Rede estável com baixo jitter (${jitter.toFixed(1)} ms) — buffer de baixa latência.`;
  } else {
    desiredMs = Math.max(floorMs, Math.min(26, Math.round(floorMs + jitter * 1.2)));
    profile = 'ultra-low';
    reason = `Rede limpa (${jitter.toFixed(1)} ms jitter) — buffer ultrabaixo (~${desiredMs} ms).`;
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
}

export interface DesktopEndToEndVideoMetrics {
  requestedFps: number;
  capturedFps: number | null;
  encodedFps: number | null;
  sentFps: number | null;
  receivedFps: number | null;
  displayedFps: number | null;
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

  let bottleneckStage: DesktopVideoBottleneckStage = 'optimal';
  let bottleneckLabel = 'Pipeline fluido (sem gargalo crítico)';
  let bottleneckDetail =
    'Captura, codificação, transporte, decodificação e exibição operando dentro da margem esperada.';

  // 1. Capture stage bottleneck
  if (input.capturedFps !== null && input.capturedFps > 0 && input.capturedFps < lowThreshold) {
    bottleneckStage = 'capture';
    bottleneckLabel = 'Gargalo na Captura (Windows)';
    const intervalNote =
      captureIntervalMs !== null
        ? ` (~${captureIntervalMs.toFixed(1).replace('.', ',')} ms/frame vs ${frameBudgetMs.toFixed(1).replace('.', ',')} ms alvo)`
        : '';
    bottleneckDetail = `Captura entregando ${Math.round(input.capturedFps)} FPS para alvo de ${requestedFps} FPS${intervalNote}. Verifique carga 3D/VRAM da GPU no jogo, cópia entre GPUs ou taxa do monitor.`;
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
  else if (
    (decodeMs !== null && decodeMs > frameBudgetMs * 0.85) ||
    (input.decoderMode === 'software' &&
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
        : 'Decodificação em software limitando a fluidez no espectador.';
  }
  // 5. Display / Render stage bottleneck
  else if (
    input.displayedFps !== null &&
    input.receivedFps !== null &&
    input.receivedFps >= lowThreshold &&
    input.displayedFps < input.receivedFps * 0.82
  ) {
    bottleneckStage = 'render';
    bottleneckLabel = 'Gargalo na Renderização / Exibição';
    bottleneckDetail = `Recebendo ${Math.round(input.receivedFps)} FPS mas exibindo ${Math.round(input.displayedFps)} FPS no vídeo (verifique composição/GPU do espectador).`;
  }

  return {
    requestedFps,
    capturedFps: input.capturedFps,
    encodedFps: input.encodedFps,
    sentFps: input.sentFps,
    receivedFps: input.receivedFps,
    displayedFps: input.displayedFps,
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
