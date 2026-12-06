import type { HardwareCapabilitiesReport } from '../hardwareAcceleration';
import {
  buildPreferredPublisherCodecCapabilities,
  buildScreenShareLayerPlan,
  type ScreenShareLayerPlan,
} from '../streamOptimization';
import type {
  StreamFps,
  StreamQuality,
  SupportedVideoCodec,
} from '../../shared/types';
import { resolveTargetBitrateBps } from '../../shared/types';
import type { NetworkCongestionState } from './networkEngine';

export interface TransceiverCodecPreferenceResult {
  applied: boolean;
  preferredCodec: SupportedVideoCodec;
  orderedCodecCount: number;
  error: string | null;
}

export interface UniversalDeliveryPlan {
  transport: 'livekit' | 'p2p';
  targetQuality: StreamQuality;
  targetFps: StreamFps;
  primaryCodec: SupportedVideoCodec;
  layerPlan: ScreenShareLayerPlan;
  audioIndependent: boolean;
  preservesStunFirst: boolean;
}

/**
 * Applies hardware-preferred video codec ordering to any RTCPeerConnection
 * (both LiveKit publisher and P2P sender/receiver transceivers) while always
 * preserving RTX, RED, ULPFEC, and FlexFEC recovery codecs and fallback codecs.
 */
export function applyTransceiverCodecPreferences(params: {
  pc: RTCPeerConnection | null | undefined;
  targetCodec: SupportedVideoCodec;
  caps?: HardwareCapabilitiesReport | null;
  direction?: 'send' | 'receive';
  sender?: RTCRtpSender | null;
  preferBaselineH264ForNvenc?: boolean;
}): TransceiverCodecPreferenceResult {
  const {
    pc,
    targetCodec,
    caps = null,
    direction = 'send',
    sender = null,
    preferBaselineH264ForNvenc = false,
  } = params;

  if (!pc || typeof pc.getTransceivers !== 'function') {
    return {
      applied: false,
      preferredCodec: targetCodec,
      orderedCodecCount: 0,
      error: null,
    };
  }

  const capabilitiesApi =
    direction === 'send'
      ? typeof RTCRtpSender !== 'undefined'
        ? RTCRtpSender
        : null
      : typeof RTCRtpReceiver !== 'undefined'
        ? RTCRtpReceiver
        : null;

  if (!capabilitiesApi || typeof capabilitiesApi.getCapabilities !== 'function') {
    return {
      applied: false,
      preferredCodec: targetCodec,
      orderedCodecCount: 0,
      error: null,
    };
  }

  try {
    const rawCodecs = capabilitiesApi.getCapabilities('video')?.codecs ?? [];
    if (rawCodecs.length === 0) {
      return {
        applied: false,
        preferredCodec: targetCodec,
        orderedCodecCount: 0,
        error: null,
      };
    }

    const { codecs: ordered } = buildPreferredPublisherCodecCapabilities(
      rawCodecs,
      targetCodec,
      caps,
      undefined,
      { preferBaselineH264ForNvenc },
    );
    if (ordered.length === 0) {
      return {
        applied: false,
        preferredCodec: targetCodec,
        orderedCodecCount: 0,
        error: null,
      };
    }

    const transceivers = pc.getTransceivers();
    let appliedAny = false;
    for (const transceiver of transceivers) {
      if (typeof transceiver.setCodecPreferences !== 'function') continue;
      const matchesSender = sender && transceiver.sender === sender;
      const isVideoTransceiver =
        matchesSender ||
        transceiver.sender?.track?.kind === 'video' ||
        transceiver.receiver?.track?.kind === 'video';
      if (!isVideoTransceiver) continue;

      transceiver.setCodecPreferences(ordered);
      appliedAny = true;
    }

    return {
      applied: appliedAny,
      preferredCodec: targetCodec,
      orderedCodecCount: ordered.length,
      error: null,
    };
  } catch (err) {
    return {
      applied: false,
      preferredCodec: targetCodec,
      orderedCodecCount: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Computes adaptive per-peer P2P bitrate that balances:
 * - requested quality & FPS (720p/1080p/1440p @ 30/60/90/120 FPS)
 * - number of connected viewers (fair upload distribution)
 * - congestion state & BWE headroom (gradual adaptation without black screens)
 * - manual bitrate override (honored directly when user pins a bitrate)
 */
export function computeAdaptiveP2PBitrateBps(params: {
  quality: StreamQuality;
  fps: StreamFps;
  peerCount: number;
  manualBitrateMbps?: number | null;
  congestionState?: NetworkCongestionState;
  networkScale?: number;
  availableOutgoingBitrateBps?: number | null;
}): number {
  const {
    quality,
    fps,
    peerCount,
    manualBitrateMbps = null,
    congestionState = 'healthy',
    networkScale = 1.0,
    availableOutgoingBitrateBps = null,
  } = params;

  const baseTarget = resolveTargetBitrateBps(quality, fps, manualBitrateMbps);
  const count = Math.max(1, peerCount);

  // Fair upload budget for direct mesh P2P (higher headroom for 2K/1080p high-FPS)
  const totalBudget =
    manualBitrateMbps !== null
      ? baseTarget * count
      : quality === '1440p' || fps >= 90
        ? Math.max(baseTarget, 24_000_000)
        : Math.max(baseTarget, 14_000_000);

  let perPeer = count <= 1 ? baseTarget : Math.min(baseTarget, Math.floor(totalBudget / count));

  // Respect gradual congestion scale (only if not manually pinned)
  if (manualBitrateMbps === null) {
    const safeScale = Math.max(0.65, Math.min(1.0, networkScale));
    const congestionCap =
      congestionState === 'severe'
        ? 0.72
        : congestionState === 'congested'
          ? 0.84
          : 1.0;
    perPeer = Math.round(perPeer * Math.min(safeScale, congestionCap));

    if (
      typeof availableOutgoingBitrateBps === 'number' &&
      Number.isFinite(availableOutgoingBitrateBps) &&
      availableOutgoingBitrateBps > 0
    ) {
      const bwePerPeer = Math.round((availableOutgoingBitrateBps * 0.82) / count);
      const minFloor = Math.max(1_200_000, Math.round(baseTarget * 0.65));
      if (bwePerPeer < perPeer) {
        perPeer = Math.max(minFloor, bwePerPeer);
      }
    }
  }

  return Math.max(600_000, perPeer);
}

/**
 * Creates a unified Black Stream Delivery plan for LiveKit or P2P,
 * ensuring full 1080p / 2K (1440p) availability, audio independence,
 * and STUN-first P2P routing.
 */
export function buildUniversalDeliveryPlan(params: {
  transport: 'livekit' | 'p2p';
  quality: StreamQuality;
  fps: StreamFps;
  primaryCodec: SupportedVideoCodec;
  nativeWidth: number | null;
  nativeHeight: number | null;
  manualBitrateMbps?: number | null;
}): UniversalDeliveryPlan {
  const layerPlan = buildScreenShareLayerPlan({
    quality: params.quality,
    fps: params.fps,
    nativeWidth: params.nativeWidth,
    nativeHeight: params.nativeHeight,
    manualBitrateMbps: params.manualBitrateMbps,
  });

  return {
    transport: params.transport,
    targetQuality: params.quality,
    targetFps: params.fps,
    primaryCodec: params.primaryCodec,
    layerPlan,
    audioIndependent: true,
    preservesStunFirst: true,
  };
}
