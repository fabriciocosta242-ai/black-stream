import {
  ConnectionQuality,
  Track,
  VideoQuality,
  type RemoteTrack,
  type RemoteTrackPublication,
  type Room,
  type VideoCodec,
} from 'livekit-client';
import {
  detectGpuInfo,
  type EncoderExecutionMode,
  type GpuAdapterInfo,
} from './hardwareAcceleration';
import type { OriginEncoderTelemetry } from '../shared/types';

export type DecoderExecutionMode = EncoderExecutionMode;

export interface ViewerCodecDecodeDetail {
  codec: VideoCodec;
  label: string;
  receiverSupported: boolean;
  supported720p60: boolean | null;
  powerEfficient720p60: boolean | null;
  smooth720p60: boolean | null;
  supported1080p60: boolean | null;
  powerEfficient1080p60: boolean | null;
  smooth1080p60: boolean | null;
  supported1080p120?: boolean | null;
  powerEfficient1080p120?: boolean | null;
  supported1440p60?: boolean | null;
  powerEfficient1440p60?: boolean | null;
  smooth1440p60?: boolean | null;
  supported1440p120?: boolean | null;
  powerEfficient1440p120?: boolean | null;
  supported2160p60?: boolean | null;
  powerEfficient2160p60?: boolean | null;
  smooth2160p60?: boolean | null;
}

export interface ViewerDecodeCapabilitiesReport {
  detectedAt: number;
  gpu: GpuAdapterInfo;
  availableReceiverCodecs: string[];
  codecs: ViewerCodecDecodeDetail[];
  decodeHardwareSupported: boolean | null;
  canSmooth1080p60: boolean | null;
  canDecode1080p120: boolean | null;
  canDecode1440p60?: boolean | null;
  canSmooth1440p60?: boolean | null;
  canDecode1440p120?: boolean | null;
  canDecode2160p60?: boolean | null;
  canSmooth2160p60?: boolean | null;
  preferredDecodeCodecs: VideoCodec[];
}

export interface ViewerInternalTelemetry {
  timestamp: number;
  receivedWidth: number | null;
  receivedHeight: number | null;
  receivedFps: number | null;
  decodedFps: number | null;
  renderedFps: number | null;
  framesDroppedDelta: number;
  playbackDroppedDelta: number;
  framesDecodedTotal: number | null;
  framesDroppedTotal: number | null;
  playbackDroppedTotal: number | null;
  packetsDiscardedTotal: number | null;
  frameDropRatio: number;
  packetsLostDelta: number;
  packetsDiscardedDelta: number;
  lossRate: number;
  cumulativePacketLossRate?: number | null;
  receivedBitrateBps: number | null;
  availableIncomingBitrateBps: number | null;
  jitterMs: number;
  jitterBufferMs: number | null;
  playoutDelayMs: number | null;
  freezeDelta: number;
  freezeCountTotal?: number | null;
  pauseDelta: number;
  decoderImplementation: string | null;
  decoderMode: DecoderExecutionMode;
  codec: string | null;
  decodeTimeMs: number | null;
}

export type FpsCapValue = 0 | 30 | 60 | 90 | 120;

export interface ViewerAdaptiveDecision {
  targetQuality: VideoQuality;
  targetFpsCap: FpsCapValue;
  targetPlayoutDelaySec: number;
  qualityChanged: boolean;
  fpsChanged: boolean;
  playoutChanged: boolean;
  reason: 'network' | 'decode' | 'recovery' | 'steady';
}

export interface ViewerTelemetryPrevState {
  timestamp: number;
  framesReceived: number;
  framesDecoded: number;
  framesDropped: number;
  packetsReceived: number;
  packetsLost: number;
  packetsDiscarded: number;
  bytesReceived: number;
  freezeCount: number;
  pauseCount: number;
  jitterBufferDelay: number;
  jitterBufferEmittedCount: number;
  playbackTotalFrames: number | null;
  playbackDroppedFrames: number | null;
  rvfcFrames: number | null;
  totalDecodeTime: number | null;
}

interface DecodeProbeConfig {
  codec: VideoCodec;
  label: string;
  contentTypes: string[];
}

const VIEWER_DECODE_PROBES: DecodeProbeConfig[] = [
  {
    codec: 'h264',
    label: 'H.264',
    contentTypes: [
      'video/H264; profile-level-id=64002a',
      'video/H264; profile-level-id=42e02a',
      'video/H264; profile-level-id=42e01f',
      'video/H264; profile-level-id=42001f',
      'video/H264; profile-level-id=640028',
    ],
  },
  {
    codec: 'vp9',
    label: 'VP9',
    contentTypes: ['video/VP9; profile-id=0', 'video/VP9'],
  },
  {
    codec: 'av1',
    label: 'AV1',
    contentTypes: ['video/AV1'],
  },
  {
    codec: 'vp8',
    label: 'VP8',
    contentTypes: ['video/VP8'],
  },
];

function normalizeReceiverMimeToLabel(mimeType: string): string | null {
  const lower = mimeType.toLowerCase();
  if (lower === 'video/h264') return 'H.264';
  if (lower === 'video/vp8') return 'VP8';
  if (lower === 'video/vp9') return 'VP9';
  if (lower === 'video/av1') return 'AV1';
  if (lower === 'video/h265' || lower === 'video/hevc') return 'H.265';
  return null;
}

function normalizeReceiverMimeToVideoCodec(mimeType: string): VideoCodec | null {
  const lower = mimeType.toLowerCase();
  if (lower === 'video/h264') return 'h264';
  if (lower === 'video/vp9') return 'vp9';
  if (lower === 'video/av1') return 'av1';
  if (lower === 'video/vp8') return 'vp8';
  if (lower === 'video/h265' || lower === 'video/hevc') return 'h265';
  return null;
}

function getReceiverSupportedCodecLabels(): string[] {
  try {
    const caps = RTCRtpReceiver.getCapabilities?.('video');
    if (!caps?.codecs) return [];
    const seen = new Set<string>();
    const list: string[] = [];
    for (const c of caps.codecs) {
      const label = normalizeReceiverMimeToLabel(c.mimeType);
      if (label && !seen.has(label)) {
        seen.add(label);
        list.push(label);
      }
    }
    return list;
  } catch {
    return [];
  }
}

async function queryWebRtcDecodeProfile(
  contentTypes: string[],
  width: number,
  height: number,
  bitrate: number,
  framerate: number,
): Promise<{
  supported: boolean | null;
  powerEfficient: boolean | null;
  smooth: boolean | null;
}> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaCapabilities ||
    typeof navigator.mediaCapabilities.decodingInfo !== 'function'
  ) {
    return { supported: null, powerEfficient: null, smooth: null };
  }

  let anySupported = false;
  let anyPowerEfficient = false;
  let anySmooth = false;
  let queried = false;

  for (const contentType of contentTypes) {
    try {
      const info = await navigator.mediaCapabilities.decodingInfo({
        type: 'webrtc',
        video: {
          contentType,
          width,
          height,
          bitrate,
          framerate,
        },
      });
      queried = true;
      if (info.supported) {
        anySupported = true;
        if (info.smooth) anySmooth = true;
        if (info.powerEfficient) {
          anyPowerEfficient = true;
          if (info.smooth) break;
        }
      }
    } catch {
      // Try next profile string
    }
  }

  if (!queried) {
    return { supported: null, powerEfficient: null, smooth: null };
  }

  return {
    supported: anySupported,
    powerEfficient: anySupported ? anyPowerEfficient : false,
    smooth: anySupported ? anySmooth : false,
  };
}

/**
 * Detects viewer GPU adapter (NVIDIA/AMD/Intel/Apple) and WebRTC hardware
 * decode capabilities across 720p60 and 1080p60 profiles.
 */
export async function detectViewerDecodeCapabilities(): Promise<ViewerDecodeCapabilitiesReport> {
  const [gpu, receiverLabels] = await Promise.all([
    detectGpuInfo(),
    Promise.resolve(getReceiverSupportedCodecLabels()),
  ]);

  const codecs: ViewerCodecDecodeDetail[] = await Promise.all(
    VIEWER_DECODE_PROBES.map(async (item) => {
      const receiverSupported = receiverLabels.includes(item.label);
      const [p720, p1080, p1080_120, p1440, p1440_120, p2160] = await Promise.all([
        queryWebRtcDecodeProfile(item.contentTypes, 1280, 720, 5_000_000, 60),
        queryWebRtcDecodeProfile(item.contentTypes, 1920, 1080, 9_000_000, 60),
        queryWebRtcDecodeProfile(item.contentTypes, 1920, 1080, 15_000_000, 120),
        queryWebRtcDecodeProfile(item.contentTypes, 2560, 1440, 14_000_000, 60),
        queryWebRtcDecodeProfile(item.contentTypes, 2560, 1440, 24_000_000, 120),
        queryWebRtcDecodeProfile(item.contentTypes, 3840, 2160, 28_000_000, 60),
      ]);

      return {
        codec: item.codec,
        label: item.label,
        receiverSupported,
        supported720p60: p720.supported,
        powerEfficient720p60: p720.powerEfficient,
        smooth720p60: p720.smooth,
        supported1080p60: p1080.supported,
        powerEfficient1080p60: p1080.powerEfficient,
        smooth1080p60: p1080.smooth,
        supported1080p120: p1080_120.supported,
        powerEfficient1080p120: p1080_120.powerEfficient,
        supported1440p60: p1440.supported,
        powerEfficient1440p60: p1440.powerEfficient,
        smooth1440p60: p1440.smooth,
        supported1440p120: p1440_120.supported,
        powerEfficient1440p120: p1440_120.powerEfficient,
        supported2160p60: p2160.supported,
        powerEfficient2160p60: p2160.powerEfficient,
        smooth2160p60: p2160.smooth,
      };
    }),
  );

  const hasApi = codecs.some((c) => c.powerEfficient1080p60 !== null);
  const hwCapable = codecs.filter(
    (c) =>
      !gpu.isSoftwareRenderer &&
      c.receiverSupported &&
      ((c.supported1080p60 === true && c.powerEfficient1080p60 === true) ||
        (c.supported720p60 === true && c.powerEfficient720p60 === true)),
  );

  // Order hardware-capable codecs first (H.264 -> VP9 -> AV1 -> VP8) matching publisher 1080p60 preference,
  // then software fallback codecs without removing fallback support
  const baseOrder: VideoCodec[] = ['h264', 'vp9', 'av1', 'vp8'];
  const preferredDecodeCodecs: VideoCodec[] = [];

  for (const c of baseOrder) {
    if (hwCapable.some((item) => item.codec === c)) {
      preferredDecodeCodecs.push(c);
    }
  }
  for (const c of baseOrder) {
    const detail = codecs.find((item) => item.codec === c);
    if (
      detail?.receiverSupported &&
      !preferredDecodeCodecs.includes(c)
    ) {
      preferredDecodeCodecs.push(c);
    }
  }

  const canSmooth1080p60 = hasApi
    ? codecs.some(
        (c) =>
          c.receiverSupported &&
          c.supported1080p60 === true &&
          c.smooth1080p60 === true,
      )
    : null;

  const canDecode1080p120 = hasApi
    ? codecs.some(
        (c) => c.receiverSupported && c.supported1080p120 === true,
      )
    : null;

  const has1440Api = codecs.some((c) => c.supported1440p60 !== null && c.supported1440p60 !== undefined);
  const canDecode1440p60 = has1440Api
    ? codecs.some((c) => c.receiverSupported && c.supported1440p60 === true)
    : null;
  const canSmooth1440p60 = has1440Api
    ? codecs.some(
        (c) =>
          c.receiverSupported &&
          c.supported1440p60 === true &&
          c.smooth1440p60 === true,
      )
    : null;

  const canDecode1440p120 = has1440Api
    ? codecs.some((c) => c.receiverSupported && c.supported1440p120 === true)
    : null;

  const has2160Api = codecs.some((c) => c.supported2160p60 !== null && c.supported2160p60 !== undefined);
  const canDecode2160p60 = has2160Api
    ? codecs.some((c) => c.receiverSupported && c.supported2160p60 === true)
    : null;
  const canSmooth2160p60 = has2160Api
    ? codecs.some(
        (c) =>
          c.receiverSupported &&
          c.supported2160p60 === true &&
          c.smooth2160p60 === true,
      )
    : null;

  return {
    detectedAt: Date.now(),
    gpu,
    availableReceiverCodecs: receiverLabels,
    codecs,
    decodeHardwareSupported: hasApi ? hwCapable.length > 0 : null,
    canSmooth1080p60,
    canDecode1080p120,
    canDecode1440p60,
    canSmooth1440p60,
    canDecode1440p120,
    canDecode2160p60,
    canSmooth2160p60,
    preferredDecodeCodecs,
  };
}

/**
 * Classifies active WebRTC video decoder using real stats only.
 * Never claims hardware decoding without explicit evidence.
 */
export function classifyDecoderImplementation(
  implementation: string | null,
  powerEfficientDecoder?: boolean,
): DecoderExecutionMode {
  if (typeof powerEfficientDecoder === 'boolean') {
    return powerEfficientDecoder ? 'hardware' : 'software';
  }
  if (!implementation) return 'unknown';

  const lower = implementation.toLowerCase();
  const hwTokens = [
    'd3d11',
    'd3d12',
    'nvdec',
    'cuvid',
    'dxva',
    'mediafoundation',
    'videotoolbox',
    'vtdec',
    'vdavideodecoder',
    'vaapi',
    'v4l2',
    'mediacodec',
    'externaldecoder',
    'mfdec',
    'hardware',
  ];
  const swTokens = [
    'ffmpeg',
    'libvpx',
    'dav1d',
    'openh264',
    'libaom',
    'software',
    'vpxvideodecoder',
  ];

  // Note: bare "MojoVideoDecoder" can wrap either HW or SW fallback;
  // without powerEfficientDecoder or explicit inner HW/SW token, return 'unknown'.
  if (hwTokens.some((t) => lower.includes(t))) return 'hardware';
  if (swTokens.some((t) => lower.includes(t))) return 'software';
  return 'unknown';
}

export interface RtpCodecLike {
  mimeType: string;
  clockRate: number;
  channels?: number;
  sdpFmtpLine?: string;
}

/**
 * Reorders full RTCRtpReceiver video codec capabilities so hardware-decodable codecs
 * sit at highest priority without stripping fallback or RTX/RED/ULPFEC codecs.
 */
export function buildPreferredReceiverCodecCapabilities<T extends RtpCodecLike>(
  allCodecs: readonly T[],
  preferredOrder: readonly VideoCodec[],
): T[] {
  if (allCodecs.length === 0 || preferredOrder.length === 0) {
    return [...allCodecs];
  }

  const orderRank = new Map<VideoCodec, number>();
  preferredOrder.forEach((c, idx) => orderRank.set(c, idx));

  const primaryBuckets = new Map<number, T[]>();
  const ancillary: T[] = [];

  for (const codec of allCodecs) {
    const mimeLower = codec.mimeType.toLowerCase();
    if (
      mimeLower === 'video/rtx' ||
      mimeLower === 'video/red' ||
      mimeLower === 'video/ulpfec' ||
      mimeLower === 'video/flexfec-03'
    ) {
      ancillary.push(codec);
      continue;
    }

    const mapped = normalizeReceiverMimeToVideoCodec(codec.mimeType);
    const rank = mapped && orderRank.has(mapped) ? orderRank.get(mapped)! : 999;
    const list = primaryBuckets.get(rank) ?? [];
    list.push(codec);
    primaryBuckets.set(rank, list);
  }

  const sortedRanks = Array.from(primaryBuckets.keys()).sort((a, b) => a - b);
  const result: T[] = [];
  for (const rank of sortedRanks) {
    result.push(...(primaryBuckets.get(rank) ?? []));
  }
  result.push(...ancillary);
  return result;
}

/**
 * Safely prioritizes hardware-decodable codecs on subscriber video transceivers
 * when the browser exposes RTCRtpTransceiver.setCodecPreferences.
 */
export function applyReceiverHardwareCodecPreference(
  room: Room,
  decodeCaps: ViewerDecodeCapabilitiesReport | null,
): void {
  if (!decodeCaps || decodeCaps.preferredDecodeCodecs.length === 0) return;

  let rawCodecs: RTCRtpCodec[] | undefined;
  try {
    rawCodecs = RTCRtpReceiver.getCapabilities?.('video')?.codecs;
  } catch {
    return;
  }
  if (!rawCodecs || rawCodecs.length === 0) return;

  const ordered = buildPreferredReceiverCodecCapabilities(
    rawCodecs,
    decodeCaps.preferredDecodeCodecs,
  );

  const applyToSubscriberPc = (pc: RTCPeerConnection | null | undefined) => {
    if (!pc || typeof pc.getTransceivers !== 'function') return;
    try {
      for (const transceiver of pc.getTransceivers()) {
        if (
          transceiver.direction === 'stopped' ||
          transceiver.currentDirection === 'stopped'
        ) {
          continue;
        }
        const trackKind =
          transceiver.receiver?.track?.kind || transceiver.sender?.track?.kind;
        if (
          (trackKind === 'video' || !trackKind) &&
          typeof transceiver.setCodecPreferences === 'function'
        ) {
          try {
            transceiver.setCodecPreferences(ordered);
          } catch {
            // Browser rejected reordering for an incompatible/mid-negotiation transceiver
          }
        }
      }
    } catch {
      // Ignore transceiver inspection unavailability
    }
  };

  try {
    const roomInternal = room as unknown as {
      engine?: {
        on?: (ev: string, cb: (...args: unknown[]) => void) => void;
        pcManager?: {
          subscriber?: { _pc?: RTCPeerConnection };
        };
      };
    };

    // Only inspect _pc when already created (never trigger PCTransport.pc getter prematurely)
    const existingPc = roomInternal.engine?.pcManager?.subscriber?._pc;
    if (existingPc) {
      applyToSubscriberPc(existingPc);
    }

    roomInternal.engine?.on?.('transportsCreated', (_pub, sub) => {
      const subTransport = sub as { _pc?: RTCPeerConnection } | undefined;
      if (subTransport?._pc) {
        applyToSubscriberPc(subTransport._pc);
      }
    });
  } catch {
    // Never disrupt LiveKit Room lifecycle
  }
}

export interface PublicationLayerInfo {
  quality: VideoQuality;
  width: number;
  height: number;
  bitrate: number;
}

export interface PublicationLayerCapabilities {
  hasSimulcast: boolean;
  availableQualities: VideoQuality[];
  layers: PublicationLayerInfo[];
  codecs: string[];
  sourceWidth: number | null;
  sourceHeight: number | null;
}

export function inspectPublicationCapabilities(
  pub: RemoteTrackPublication | null,
): PublicationLayerCapabilities {
  if (!pub) {
    return {
      hasSimulcast: false,
      availableQualities: [VideoQuality.HIGH],
      layers: [],
      codecs: [],
      sourceWidth: null,
      sourceHeight: null,
    };
  }

  const internal = pub as unknown as {
    simulcasted?: boolean;
    dimensions?: { width?: number; height?: number };
    trackInfo?: {
      simulcast?: boolean;
      width?: number;
      height?: number;
      mimeType?: string;
      codecs?: Array<{ mimeType?: string }>;
      layers?: Array<{
        quality: VideoQuality;
        width?: number;
        height?: number;
        bitrate?: number;
      }>;
    };
  };

  const rawLayers = internal.trackInfo?.layers ?? [];
  const layersMap = new Map<VideoQuality, PublicationLayerInfo>();
  for (const l of rawLayers) {
    if (
      l.quality === VideoQuality.LOW ||
      l.quality === VideoQuality.MEDIUM ||
      l.quality === VideoQuality.HIGH
    ) {
      const w = typeof l.width === 'number' && l.width > 0 ? Math.round(l.width) : 0;
      const h = typeof l.height === 'number' && l.height > 0 ? Math.round(l.height) : 0;
      const b = typeof l.bitrate === 'number' && l.bitrate > 0 ? Math.round(l.bitrate) : 0;
      const existing = layersMap.get(l.quality);
      if (!existing || h > existing.height) {
        layersMap.set(l.quality, {
          quality: l.quality,
          width: w,
          height: h,
          bitrate: b,
        });
      }
    }
  }

  const layers = Array.from(layersMap.values()).sort((a, b) => a.quality - b.quality);
  const uniqueQualities = layers.map((l) => l.quality);

  const codecList: string[] = [];
  const seenCodecs = new Set<string>();
  if (internal.trackInfo?.mimeType) {
    const label = normalizeReceiverMimeToLabel(internal.trackInfo.mimeType);
    if (label) {
      seenCodecs.add(label);
      codecList.push(label);
    }
  }
  for (const c of internal.trackInfo?.codecs ?? []) {
    if (c.mimeType) {
      const label = normalizeReceiverMimeToLabel(c.mimeType);
      if (label && !seenCodecs.has(label)) {
        seenCodecs.add(label);
        codecList.push(label);
      }
    }
  }

  const hasSimulcast =
    uniqueQualities.length > 1 ||
    Boolean(internal.simulcasted) ||
    Boolean(internal.trackInfo?.simulcast);

  const layerMaxWidth = layers.reduce((m, l) => Math.max(m, l.width), 0);
  const layerMaxHeight = layers.reduce((m, l) => Math.max(m, l.height), 0);

  return {
    hasSimulcast,
    availableQualities:
      uniqueQualities.length > 0 ? uniqueQualities : [VideoQuality.HIGH],
    layers,
    codecs: codecList,
    sourceWidth:
      internal.dimensions?.width ??
      internal.trackInfo?.width ??
      (layerMaxWidth > 0 ? layerMaxWidth : null),
    sourceHeight:
      internal.dimensions?.height ??
      internal.trackInfo?.height ??
      (layerMaxHeight > 0 ? layerMaxHeight : null),
  };
}

export function getPublicationCapabilitiesSignature(
  caps: PublicationLayerCapabilities,
): string {
  const layerSig = caps.layers
    .map((l) => `${l.quality}:${l.width}x${l.height}:${l.bitrate}`)
    .join('|');
  return `${caps.hasSimulcast ? 1 : 0};${caps.sourceWidth ?? 0}x${caps.sourceHeight ?? 0};${caps.codecs.join(',')};${layerSig}`;
}

export type ViewerQualityChoiceValue =
  | 'auto'
  | '480p'
  | '720p'
  | '1080p'
  | '1440p'
  | '2160p';
export type ViewerFpsChoiceValue = 'auto' | 30 | 60 | 90 | 120;
export type DeliveredQualityTier = '480p' | '720p' | '1080p' | '1440p' | '2160p';

export function classifyHeightToQualityTier(
  height: number | null | undefined,
): DeliveredQualityTier | null {
  if (typeof height !== 'number' || !Number.isFinite(height) || height <= 0) {
    return null;
  }
  if (height >= 2000) return '2160p';
  if (height >= 1260) return '1440p';
  if (height >= 940) return '1080p';
  if (height >= 640) return '720p';
  return '480p';
}

/**
 * Evaluates whether a manual quality tier is genuinely available to the viewer,
 * preventing false hiding of published 1080p layers (e.g. when a 1440p/4K monitor
 * publishes a 1080p preset and LiveKit SFU reports native HIGH height >= 1260 while
 * sourceMaxHeight is 1080, or when 1080p frames are already being delivered).
 */
export function evaluateViewerQualityAvailability(params: {
  choice: ViewerQualityChoiceValue;
  pubCaps: PublicationLayerCapabilities;
  sourceMaxHeight: number;
  hasVideoPub: boolean;
  receivedHeight?: number | null;
  originEncodedHeight?: number | null;
}): boolean {
  const {
    choice,
    pubCaps,
    sourceMaxHeight,
    hasVideoPub,
    receivedHeight = null,
    originEncodedHeight = null,
  } = params;

  if (choice === 'auto') return true;

  const hasKnownLayers = pubCaps.layers.length > 0;
  const deliveredTier = classifyHeightToQualityTier(receivedHeight);
  const originEncodedTier = classifyHeightToQualityTier(originEncodedHeight);

  if (choice === '2160p') {
    const confirmed4kDelivery =
      deliveredTier === '2160p' || originEncodedTier === '2160p';
    if (sourceMaxHeight > 0 && sourceMaxHeight < 2000 && !confirmed4kDelivery) {
      return false;
    }
    if (hasKnownLayers) {
      return (
        pubCaps.layers.some((l) => l.height >= 2000) || confirmed4kDelivery
      );
    }
    return sourceMaxHeight >= 2000 || confirmed4kDelivery;
  }

  if (choice === '1440p') {
    if (sourceMaxHeight > 0 && sourceMaxHeight < 1260) return false;
    if (hasKnownLayers) {
      return pubCaps.layers.some((l) => l.height >= 1260);
    }
    return sourceMaxHeight >= 1260;
  }

  if (choice === '1080p') {
    const confirmed1080Delivery =
      deliveredTier === '1080p' || originEncodedTier === '1080p';

    if (
      sourceMaxHeight > 0 &&
      sourceMaxHeight < 940 &&
      !confirmed1080Delivery
    ) {
      return false;
    }
    if (hasKnownLayers) {
      const hasDirect1080Layer = pubCaps.layers.some((l) =>
        l.height > 0
          ? l.height >= 940 && l.height < 1260
          : l.quality === VideoQuality.HIGH,
      );
      if (hasDirect1080Layer) return true;

      // When a 1440p/4K monitor broadcasts a 1080p preset, LiveKit SFU can advertise
      // the top layer with native capture height (>=1260) while the sender scales it to 1080p.
      const hasDownscaledHighFor1080 =
        sourceMaxHeight >= 940 &&
        sourceMaxHeight < 1260 &&
        pubCaps.layers.some(
          (l) =>
            l.height >= 1260 &&
            (l.quality === VideoQuality.HIGH || pubCaps.layers.length === 1),
        );
      if (hasDownscaledHighFor1080) return true;

      return confirmed1080Delivery;
    }
    return sourceMaxHeight >= 940 || confirmed1080Delivery;
  }

  if (choice === '720p') {
    if (
      sourceMaxHeight > 0 &&
      sourceMaxHeight < 640 &&
      deliveredTier !== '720p'
    ) {
      return false;
    }
    if (hasKnownLayers) {
      return pubCaps.layers.some((l) =>
        l.height > 0
          ? l.height >= 640 && l.height <= 820
          : l.quality === VideoQuality.MEDIUM,
      );
    }
    return sourceMaxHeight >= 640;
  }

  // 480p
  if (hasKnownLayers) {
    return pubCaps.layers.some((l) =>
      l.height > 0 ? l.height <= 560 : l.quality === VideoQuality.LOW,
    );
  }
  if (hasVideoPub && !pubCaps.hasSimulcast && sourceMaxHeight > 560) {
    return false;
  }
  return true;
}

export interface ViewerActiveDeliveryState {
  deliveredQualityTier: DeliveredQualityTier | null;
  isSelectedQualityDelivered: boolean;
  qualityMismatchLabel: string | null;
  isSelectedFpsDelivered: boolean;
  fpsMismatchLabel: string | null;
}

/**
 * Compares the viewer's requested quality and FPS against real measured WebRTC
 * inbound video frames so the UI never displays 1080p or 60 FPS as "active" when
 * a lower resolution or frame rate is actually being delivered.
 */
export function evaluateViewerActiveDeliveryState(params: {
  selectedQuality: ViewerQualityChoiceValue;
  selectedFps: ViewerFpsChoiceValue;
  receivedHeight: number | null;
  receivedFps: number | null;
}): ViewerActiveDeliveryState {
  const { selectedQuality, selectedFps, receivedHeight, receivedFps } = params;
  const deliveredQualityTier = classifyHeightToQualityTier(receivedHeight);

  const formatTierLabel = (tier: DeliveredQualityTier | ViewerQualityChoiceValue): string =>
    tier === '2160p' ? '4K' : tier === '1440p' ? '2K' : tier;

  let isSelectedQualityDelivered = true;
  let qualityMismatchLabel: string | null = null;
  if (
    selectedQuality !== 'auto' &&
    deliveredQualityTier !== null &&
    deliveredQualityTier !== selectedQuality
  ) {
    isSelectedQualityDelivered = false;
    qualityMismatchLabel = `${formatTierLabel(selectedQuality)} solicitado · recebendo ${formatTierLabel(deliveredQualityTier)}`;
  }

  let isSelectedFpsDelivered = true;
  let fpsMismatchLabel: string | null = null;
  if (
    typeof selectedFps === 'number' &&
    typeof receivedFps === 'number' &&
    Number.isFinite(receivedFps) &&
    receivedFps > 0
  ) {
    const minAcceptableFps = Math.max(selectedFps - 8, Math.round(selectedFps * 0.82));
    if (receivedFps < minAcceptableFps) {
      isSelectedFpsDelivered = false;
      fpsMismatchLabel = `${selectedFps} FPS solicitado · recebendo ${receivedFps} FPS`;
    }
  }

  return {
    deliveredQualityTier,
    isSelectedQualityDelivered,
    qualityMismatchLabel,
    isSelectedFpsDelivered,
    fpsMismatchLabel,
  };
}

export function resolveLayerForQualityChoice(
  choice: '480p' | '720p' | '1080p' | '1440p' | '2160p',
  pubCaps: PublicationLayerCapabilities,
  options?: { sourceMaxHeight?: number | null },
): {
  targetQuality: VideoQuality;
  matchedLayer: PublicationLayerInfo | null;
  exactMatch: boolean;
  limitationReason: string | null;
} {
  const sourceMaxHeight = options?.sourceMaxHeight ?? null;
  const layers = pubCaps.layers;
  if (layers.length === 0) {
    const fallback =
      choice === '480p'
        ? VideoQuality.LOW
        : choice === '720p'
          ? VideoQuality.MEDIUM
          : VideoQuality.HIGH;

    const srcH = pubCaps.sourceHeight;
    if (!pubCaps.hasSimulcast && srcH && srcH > 0) {
      if (choice === '2160p' && srcH < 2000) {
        return {
          targetQuality: fallback,
          matchedLayer: null,
          exactMatch: false,
          limitationReason: `A transmissão foi publicada em ${srcH}p — não há camada 4K (2160p) disponível.`,
        };
      }
      if (choice === '1440p' && srcH < 1260) {
        return {
          targetQuality: fallback,
          matchedLayer: null,
          exactMatch: false,
          limitationReason: `A transmissão foi publicada em ${srcH}p — não há camada 2K (1440p) disponível.`,
        };
      }
      if (choice === '1080p' && srcH < 940) {
        return {
          targetQuality: fallback,
          matchedLayer: null,
          exactMatch: false,
          limitationReason: `A transmissão foi publicada em ${srcH}p — não há camada 1080p disponível.`,
        };
      }
      if (choice === '720p' && (srcH < 640 || srcH > 820)) {
        return {
          targetQuality: fallback,
          matchedLayer: null,
          exactMatch: false,
          limitationReason: `A transmissão foi publicada em camada única (${srcH}p) sem simulcast; seleção de 720p indisponível.`,
        };
      }
      if (choice === '480p' && srcH > 560) {
        return {
          targetQuality: fallback,
          matchedLayer: null,
          exactMatch: false,
          limitationReason: `A transmissão foi publicada em camada única (${srcH}p) sem simulcast; redução para 480p indisponível.`,
        };
      }
    }

    return {
      targetQuality: fallback,
      matchedLayer: null,
      exactMatch: true,
      limitationReason: null,
    };
  }

  const sortedByHeight = [...layers].sort(
    (a, b) => a.height - b.height || a.quality - b.quality,
  );
  const lowest = sortedByHeight[0];
  const highest = sortedByHeight[sortedByHeight.length - 1];

  const is480Layer = (l: PublicationLayerInfo) =>
    l.height > 0 ? l.height >= 360 && l.height <= 560 : l.quality === VideoQuality.LOW;
  const is720Layer = (l: PublicationLayerInfo) =>
    l.height > 0 ? l.height >= 640 && l.height <= 820 : l.quality === VideoQuality.MEDIUM;
  const is2160Layer = (l: PublicationLayerInfo) =>
    l.height > 0 ? l.height >= 2000 : false;
  const is1440Layer = (l: PublicationLayerInfo) =>
    l.height > 0 ? l.height >= 1260 && l.height < 2000 : false;
  const isSourceCappedTo1080 =
    sourceMaxHeight !== null &&
    sourceMaxHeight >= 940 &&
    sourceMaxHeight < 1260;
  const is1080Layer = (l: PublicationLayerInfo) =>
    l.height > 0
      ? (l.height >= 940 && l.height < 1260) ||
        (isSourceCappedTo1080 &&
          l.height >= 1260 &&
          (l.quality === VideoQuality.HIGH || sortedByHeight.length === 1))
      : l.quality === VideoQuality.HIGH &&
        !sortedByHeight.some(is1440Layer) &&
        !sortedByHeight.some(is2160Layer);

  let chosen: PublicationLayerInfo;
  let exactMatch: boolean;

  if (choice === '480p') {
    chosen =
      sortedByHeight.find(is480Layer) ??
      sortedByHeight.find((l) => l.quality === VideoQuality.LOW) ??
      lowest;
    exactMatch = is480Layer(chosen);
  } else if (choice === '2160p') {
    chosen =
      sortedByHeight.find(is2160Layer) ??
      sortedByHeight.find((l) => l.quality === VideoQuality.HIGH) ??
      highest;
    exactMatch = is2160Layer(chosen);
  } else if (choice === '1440p') {
    chosen =
      sortedByHeight.find(is1440Layer) ??
      sortedByHeight.find((l) => l.height >= 1260) ??
      sortedByHeight.find((l) => l.quality === VideoQuality.HIGH) ??
      highest;
    exactMatch = is1440Layer(chosen) || chosen.height >= 1260;
  } else if (choice === '1080p') {
    chosen =
      sortedByHeight.find(is1080Layer) ??
      sortedByHeight.find((l) => l.height >= 940) ??
      sortedByHeight.find((l) => l.quality === VideoQuality.HIGH) ??
      highest;
    exactMatch = is1080Layer(chosen) || (chosen.height >= 940 && chosen.height < 1260);
  } else {
    chosen =
      sortedByHeight.find(is720Layer) ??
      sortedByHeight.find((l) => l.quality === VideoQuality.MEDIUM) ??
      sortedByHeight.reduce((best, cur) =>
        Math.abs(cur.height - 720) < Math.abs(best.height - 720) ? cur : best,
      );
    exactMatch = is720Layer(chosen);
  }

  let limitationReason: string | null = null;
  if (!exactMatch) {
    const availText =
      highest.height > 0
        ? `camada máxima disponível: ${highest.height}p`
        : 'sem camada compatível publicada';
    const choiceLabel =
      choice === '2160p' ? '4K (2160p)' : choice === '1440p' ? '2K (1440p)' : choice;
    limitationReason = !pubCaps.hasSimulcast && layers.length <= 1
      ? `A transmissão está em camada única (${onlyLayerLabel(chosen, pubCaps.sourceHeight)}); ${choiceLabel} não está disponível.`
      : `A camada ${choiceLabel} não foi publicada pelo transmissor (${availText}).`;
  }

  return {
    targetQuality: chosen.quality,
    matchedLayer: chosen,
    exactMatch,
    limitationReason,
  };
}

function onlyLayerLabel(
  layer: PublicationLayerInfo,
  sourceHeight: number | null,
): string {
  if (layer.height > 0) return `${layer.height}p`;
  if (sourceHeight && sourceHeight > 0) return `${sourceHeight}p`;
  return 'única';
}

export function inferActiveLayerLabel(
  receivedHeight: number | null,
  pubCaps: PublicationLayerCapabilities,
): string | null {
  if (!receivedHeight || receivedHeight <= 0) return null;
  if (!pubCaps.hasSimulcast && pubCaps.layers.length <= 1) {
    if (receivedHeight >= 2000) return `4K (${receivedHeight}p · camada única)`;
    return receivedHeight >= 1260
      ? `2K (${receivedHeight}p · camada única)`
      : `${receivedHeight}p (camada única)`;
  }
  if (receivedHeight >= 2000) return '4K (2160p · máxima)';
  if (receivedHeight >= 1260) return '2K (1440p · máxima)';
  if (receivedHeight >= 940) return '1080p (alta)';
  if (receivedHeight >= 640) return '720p (média)';
  if (receivedHeight >= 400) return '480p (baixa)';
  return `${receivedHeight}p`;
}

function formatOriginLimitationReason(reason: string | null): string | null {
  if (!reason || reason === 'none') return null;
  if (reason === 'cpu') return 'sobrecarga de CPU no codificador do transmissor';
  if (reason === 'bandwidth') return 'largura de banda de envio do transmissor';
  return `limitação do codificador de origem (${reason})`;
}

export function diagnoseViewerPlaybackLimitation(params: {
  selectedQuality: ViewerQualityChoiceValue;
  selectedFps: 'auto' | 30 | 60 | 90 | 120;
  sourceMaxHeight: number;
  sourceMaxFps: number;
  pubCaps: PublicationLayerCapabilities;
  telemetry: ViewerInternalTelemetry | null;
  originDiagnostics?: OriginEncoderTelemetry | null;
}): string | null {
  const {
    selectedQuality,
    selectedFps,
    sourceMaxHeight,
    sourceMaxFps,
    pubCaps,
    telemetry,
    originDiagnostics = null,
  } = params;

  const activeCodec = (telemetry?.codec ?? pubCaps.codecs[0] ?? '').toUpperCase();
  const recvW = telemetry?.receivedWidth ?? null;
  const recvH = telemetry?.receivedHeight ?? null;
  const incomingFps =
    telemetry?.receivedFps ?? telemetry?.decodedFps ?? telemetry?.renderedFps ?? null;
  const decodedFps = telemetry?.decodedFps ?? null;
  const renderedFps = telemetry?.renderedFps ?? null;
  const recvFps = incomingFps;

  if (selectedQuality === '2160p' && sourceMaxHeight > 0 && sourceMaxHeight < 2000) {
    return `O transmissor está enviando em até ${sourceMaxHeight}p — o player não consegue aumentar além da resolução de origem.`;
  }
  if (selectedQuality === '1440p' && sourceMaxHeight > 0 && sourceMaxHeight < 1260) {
    return `O transmissor está enviando em até ${sourceMaxHeight}p — o player não consegue aumentar além da resolução de origem.`;
  }
  if (selectedQuality === '1080p' && sourceMaxHeight > 0 && sourceMaxHeight < 940) {
    return `O transmissor está enviando em até ${sourceMaxHeight}p — o player não consegue aumentar além da resolução de origem.`;
  }
  if (selectedQuality === '720p' && sourceMaxHeight > 0 && sourceMaxHeight < 640) {
    return `O transmissor está enviando em ${sourceMaxHeight}p — resolução máxima limitada pela origem.`;
  }
  if (selectedQuality !== 'auto') {
    const resolved = resolveLayerForQualityChoice(selectedQuality, pubCaps, {
      sourceMaxHeight,
    });
    if (!resolved.exactMatch && resolved.limitationReason) {
      return resolved.limitationReason;
    }
    if (!pubCaps.hasSimulcast && pubCaps.layers.length <= 1 && telemetry !== null) {
      const activeH = recvH ?? sourceMaxHeight;
      if (
        (selectedQuality === '480p' && activeH > 560) ||
        (selectedQuality === '720p' && (activeH < 640 || activeH > 820)) ||
        (selectedQuality === '1080p' && (activeH < 940 || activeH >= 1260)) ||
        (selectedQuality === '1440p' && (activeH < 1260 || activeH >= 2000)) ||
        (selectedQuality === '2160p' && activeH < 2000)
      ) {
        return `A transmissão foi publicada em camada única (${activeH}p) sem simulcast; seleção de camada alternativa indisponível.`;
      }
    }
  }

  // Real mismatch between manual viewer quality and what origin encoder actually outputs
  if (
    originDiagnostics?.encodedHeight &&
    originDiagnostics.encodedHeight > 0 &&
    ((selectedQuality === '2160p' && originDiagnostics.encodedHeight < 2000) ||
      (selectedQuality === '1440p' && originDiagnostics.encodedHeight < 1260) ||
      (selectedQuality === '1080p' && originDiagnostics.encodedHeight < 940))
  ) {
    const originRes = `${originDiagnostics.encodedWidth ?? '?'}×${originDiagnostics.encodedHeight}`;
    const reasonText = formatOriginLimitationReason(
      originDiagnostics.qualityLimitationReason,
    );
    const codecText = originDiagnostics.codec
      ? ` (${originDiagnostics.codec}${originDiagnostics.encoderMode === 'software' ? ' em software' : ''})`
      : '';
    return `O transmissor está codificando em ${originRes}${codecText}${reasonText ? ` devido a ${reasonText}` : ''} — não está entregando camada ${selectedQuality === '1440p' ? '2K' : '1080p'}.`;
  }

  if (typeof selectedFps === 'number') {
    if (selectedFps > sourceMaxFps + 4) {
      return `O transmissor está capturando/codificando a ${sourceMaxFps} FPS reais — não é possível entregar ${selectedFps} FPS.`;
    }
    const originCaptureFps =
      originDiagnostics?.mediaSourceFps ?? originDiagnostics?.captureFps ?? null;
    if (
      originDiagnostics?.bottleneck === 'capture' &&
      originCaptureFps !== null &&
      originCaptureFps > 0 &&
      originCaptureFps < selectedFps * 0.8
    ) {
      const trackPart =
        originDiagnostics.trackSettingsFps !== null &&
        originDiagnostics.trackSettingsFps !== undefined
          ? ` (track: ${originDiagnostics.trackSettingsFps} FPS)`
          : '';
      return `A captura na origem está entregando ${originCaptureFps} FPS reais${trackPart} — limite do monitor, janela ou navegador.`;
    }
    if (
      originCaptureFps !== null &&
      originCaptureFps > 0 &&
      originCaptureFps < selectedFps * 0.75
    ) {
      return `A captura na origem está entregando ${originCaptureFps} FPS reais (monitor ou conteúdo abaixo de ${selectedFps} FPS).`;
    }
    if (
      originDiagnostics?.encodeFps !== null &&
      originDiagnostics?.encodeFps !== undefined &&
      originDiagnostics.encodeFps > 0 &&
      originDiagnostics.encodeFps < selectedFps * 0.75
    ) {
      const reasonText = formatOriginLimitationReason(
        originDiagnostics.qualityLimitationReason,
      );
      const encodeMsText =
        originDiagnostics.encodeTimeMs !== null &&
        originDiagnostics.encodeTimeMs !== undefined &&
        originDiagnostics.encodeTimeMs > 16.7
          ? ` · ${originDiagnostics.encodeTimeMs.toFixed(1).replace('.', ',')} ms/fr`
          : '';
      const modePrefix =
        originDiagnostics.bottleneck === 'gpu-encode'
          ? 'GPU'
          : originDiagnostics.bottleneck === 'cpu-encode'
            ? 'CPU'
            : null;
      return `O codificador da origem${modePrefix ? ` (${modePrefix})` : ''} está entregando ${originDiagnostics.encodeFps} FPS reais${reasonText ? ` (${reasonText})` : ''}${encodeMsText}.`;
    }
    if (
      activeCodec === 'H.264' &&
      recvFps !== null &&
      selectedFps < sourceMaxFps - 10 &&
      recvFps > selectedFps + 8
    ) {
      return `O transmissor está usando ${activeCodec} sem camadas temporais (L1T1); a redução de FPS pelo SFU requer VP8/VP9/AV1 temporal.`;
    }
  }

  if (
    originDiagnostics?.encodeTimeMs !== null &&
    originDiagnostics?.encodeTimeMs !== undefined &&
    originDiagnostics.encodeTimeMs > 16.7 &&
    ((typeof selectedFps === 'number' && selectedFps >= 55) || sourceMaxFps >= 55) &&
    recvFps !== null &&
    recvFps > 0 &&
    recvFps < 54
  ) {
    return `O codificador da origem está levando ${originDiagnostics.encodeTimeMs.toFixed(1).replace('.', ',')} ms/frame (limite de 16,7 ms para 60 FPS), reduzindo o FPS real enviado.`;
  }

  if (telemetry) {
    if (telemetry.lossRate >= 0.03) {
      return `Perda de pacotes detectada (${(telemetry.lossRate * 100).toFixed(1).replace('.', ',')}%), podendo limitar resolução ou FPS reais.`;
    }
    if (telemetry.frameDropRatio >= 0.08) {
      const decodeMsSuffix =
        telemetry.decodeTimeMs !== null && telemetry.decodeTimeMs > 16.7
          ? ` · tempo de decodificação: ${telemetry.decodeTimeMs.toFixed(1).replace('.', ',')} ms/fr`
          : '';
      return `Descarte de frames na decodificação (${Math.round(telemetry.frameDropRatio * 100)}%) neste dispositivo (${telemetry.decoderMode === 'software' ? 'CPU' : 'GPU'}${decodeMsSuffix}).`;
    }
    if (
      telemetry.decodeTimeMs !== null &&
      telemetry.decodeTimeMs > 16.7 &&
      ((typeof selectedFps === 'number' && selectedFps >= 55) || sourceMaxFps >= 55) &&
      recvFps !== null &&
      recvFps > 0 &&
      recvFps < 54
    ) {
      return `A decodificação neste dispositivo está levando ${telemetry.decodeTimeMs.toFixed(1).replace('.', ',')} ms/frame (acima de 16,7 ms para 60 FPS) em ${telemetry.decoderMode === 'software' ? 'CPU' : 'GPU'}.`;
    }
    if (
      selectedQuality === '1080p' &&
      recvH !== null &&
      recvH > 0 &&
      recvH < 940
    ) {
      if (
        telemetry.availableIncomingBitrateBps !== null &&
        telemetry.availableIncomingBitrateBps < 3_500_000
      ) {
        const bweMbps = (telemetry.availableIncomingBitrateBps / 1_000_000)
          .toFixed(2)
          .replace('.', ',');
        return `1080p selecionado, mas a banda disponível estimada (BWE: ${bweMbps} Mbps) fez o SFU entregar ${recvW ?? '?'}×${recvH}.`;
      }
      return `1080p selecionado manualmente, mas o SFU está enviando ${recvW ?? '?'}×${recvH} no momento (aguardando camada superior ou limitado na origem).`;
    }
    if (
      incomingFps !== null &&
      renderedFps !== null &&
      incomingFps >= 68 &&
      incomingFps - renderedFps >= 12 &&
      renderedFps >= 48 &&
      (decodedFps === null || decodedFps >= incomingFps * 0.85)
    ) {
      return `A transmissão está entregando ${incomingFps} FPS reais${
        decodedFps !== null ? ` (decodificados: ${decodedFps} FPS)` : ''
      }, mas a exibição local está limitada a ${renderedFps} FPS pela taxa de atualização (VSync) do monitor ou navegador.`;
    }
    if (
      typeof selectedFps === 'number' &&
      recvFps !== null &&
      recvFps > 0 &&
      recvFps < selectedFps * 0.75
    ) {
      return `${selectedFps} FPS selecionado, mas a taxa real entregue está em ${recvFps} FPS (tela estática ou limite de captura/codificação).`;
    }
  }

  return null;
}

/**
 * Resolves the highest quality layer appropriate for the player viewport when
 * the viewer is in 'Automático' mode.
 * Screen-sharing prioritizes crisp text on desktop/tablet, capping only very
 * small mobile/compact viewports when simulcast layers are available.
 */
export function resolveViewportQualityCap(params: {
  stageWidth: number;
  stageHeight: number;
  devicePixelRatio: number;
  isFullscreen: boolean;
  availableQualities: VideoQuality[];
}): VideoQuality {
  const { availableQualities } = params;

  // 'Automático' always targets the highest available quality layer regardless of viewport size
  // so desktop windows and mobile viewers receive crisp source quality unless severe issues occur.
  return availableQualities.length > 0
    ? availableQualities[availableQualities.length - 1]
    : VideoQuality.HIGH;
}

interface InboundVideoStat extends RTCInboundRtpStreamStats {
  mediaType?: string;
  frameWidth?: number;
  frameHeight?: number;
  framesPerSecond?: number;
  framesReceived?: number;
  framesDecoded?: number;
  framesDropped?: number;
  packetsReceived?: number;
  packetsLost?: number;
  packetsDiscarded?: number;
  bytesReceived?: number;
  jitter?: number;
  jitterBufferDelay?: number;
  jitterBufferEmittedCount?: number;
  playoutDelay?: number;
  freezeCount?: number;
  pauseCount?: number;
  decoderImplementation?: string;
  powerEfficientDecoder?: boolean;
  totalDecodeTime?: number;
  codecId?: string;
}

/**
 * Collects full internal viewer metrics from WebRTC RTCStatsReport and
 * <video> presentation quality without displaying any diagnostic overlay.
 */
export function collectViewerTelemetrySample(params: {
  report: RTCStatsReport;
  videoEl: HTMLVideoElement | null;
  rvfcFramesCount: number | null;
  prevState: ViewerTelemetryPrevState | null;
}): {
  telemetry: ViewerInternalTelemetry | null;
  nextState: ViewerTelemetryPrevState | null;
} {
  const { report, videoEl, rvfcFramesCount, prevState } = params;

  const codecsById = new Map<string, { mimeType?: string }>();
  const candidatePairs = new Map<string, { availableIncomingBitrate?: number }>();
  let transportSelectedPairId: string | null = null;
  let inboundVideo: InboundVideoStat | null = null;

  report.forEach((stat) => {
    if (stat.type === 'codec') {
      const c = stat as unknown as { id: string; mimeType?: string };
      codecsById.set(c.id, c);
    } else if (stat.type === 'transport') {
      const t = stat as unknown as { selectedCandidatePairId?: string };
      if (t.selectedCandidatePairId) {
        transportSelectedPairId = t.selectedCandidatePairId;
      }
    } else if (stat.type === 'candidate-pair') {
      const cp = stat as unknown as {
        id: string;
        nominated?: boolean;
        state?: string;
        availableIncomingBitrate?: number;
      };
      if (cp.nominated || cp.state === 'succeeded') {
        candidatePairs.set(cp.id, cp);
      }
    } else if (stat.type === 'inbound-rtp') {
      const ib = stat as unknown as InboundVideoStat;
      if (ib.kind === 'video' || ib.mediaType === 'video') {
        inboundVideo = ib;
      }
    }
  });

  const v = inboundVideo as InboundVideoStat | null;
  if (!v) {
    return { telemetry: null, nextState: prevState };
  }

  let availableIncomingBitrateBps: number | null = null;
  if (transportSelectedPairId && candidatePairs.has(transportSelectedPairId)) {
    const bwe = candidatePairs.get(transportSelectedPairId)?.availableIncomingBitrate;
    if (typeof bwe === 'number' && bwe > 0) availableIncomingBitrateBps = Math.round(bwe);
  } else {
    for (const cp of candidatePairs.values()) {
      if (typeof cp.availableIncomingBitrate === 'number' && cp.availableIncomingBitrate > 0) {
        availableIncomingBitrateBps = Math.round(cp.availableIncomingBitrate);
        break;
      }
    }
  }

  let playbackTotalFrames: number | null = null;
  let playbackDroppedFrames: number | null = null;
  if (videoEl && typeof videoEl.getVideoPlaybackQuality === 'function') {
    try {
      const q = videoEl.getVideoPlaybackQuality();
      playbackTotalFrames = q.totalVideoFrames;
      playbackDroppedFrames = q.droppedVideoFrames;
    } catch {
      // Ignore unavailable playback quality
    }
  }

  const framesReceived = v.framesReceived ?? 0;
  const framesDecoded = v.framesDecoded ?? 0;
  const framesDropped = v.framesDropped ?? 0;
  const packetsReceived = v.packetsReceived ?? 0;
  const packetsLost = Math.max(0, v.packetsLost ?? 0);
  const packetsDiscarded = Math.max(0, v.packetsDiscarded ?? 0);
  const bytesReceived = v.bytesReceived ?? 0;
  const freezeCount = v.freezeCount ?? 0;
  const pauseCount = v.pauseCount ?? 0;
  const jbDelay = v.jitterBufferDelay ?? 0;
  const jbEmitted = v.jitterBufferEmittedCount ?? 0;
  const totalDecodeTime =
    typeof v.totalDecodeTime === 'number' && Number.isFinite(v.totalDecodeTime)
      ? v.totalDecodeTime
      : null;

  let receivedFps: number | null = null;
  let decodedFps: number | null =
    typeof v.framesPerSecond === 'number' && v.framesPerSecond > 0
      ? Math.round(v.framesPerSecond)
      : null;
  let renderedFps: number | null = null;
  let framesDroppedDelta = 0;
  let playbackDroppedDelta = 0;
  let frameDropRatio = 0;
  let packetsLostDelta = 0;
  let packetsDiscardedDelta = 0;
  let lossRate = 0;
  let receivedBitrateBps: number | null = null;
  let jitterBufferMs: number | null = null;
  let freezeDelta = 0;
  let pauseDelta = 0;
  let decodeTimeMs: number | null = null;

  if (prevState && v.timestamp > prevState.timestamp) {
    const dtSec = (v.timestamp - prevState.timestamp) / 1000;
    if (dtSec > 0.2) {
      const dFramesRecv = Math.max(0, framesReceived - prevState.framesReceived);
      if (framesReceived > 0 && dFramesRecv >= 0) {
        receivedFps = Math.round(dFramesRecv / dtSec);
      }

      const dDecoded = Math.max(0, framesDecoded - prevState.framesDecoded);
      if (decodedFps === null && framesDecoded > 0) {
        decodedFps = Math.round(dDecoded / dtSec);
      }

      if (
        rvfcFramesCount !== null &&
        prevState.rvfcFrames !== null &&
        rvfcFramesCount >= prevState.rvfcFrames
      ) {
        renderedFps = Math.round((rvfcFramesCount - prevState.rvfcFrames) / dtSec);
      } else if (
        playbackTotalFrames !== null &&
        prevState.playbackTotalFrames !== null &&
        playbackTotalFrames >= prevState.playbackTotalFrames
      ) {
        const dTotal = playbackTotalFrames - prevState.playbackTotalFrames;
        const dPlaybackDrop =
          playbackDroppedFrames !== null && prevState.playbackDroppedFrames !== null
            ? Math.max(0, playbackDroppedFrames - prevState.playbackDroppedFrames)
            : 0;
        renderedFps = Math.max(0, Math.round((dTotal - dPlaybackDrop) / dtSec));
      }

      framesDroppedDelta = Math.max(0, framesDropped - prevState.framesDropped);
      if (
        playbackDroppedFrames !== null &&
        prevState.playbackDroppedFrames !== null
      ) {
        playbackDroppedDelta = Math.max(
          0,
          playbackDroppedFrames - prevState.playbackDroppedFrames,
        );
      }

      const combinedDrops = Math.max(framesDroppedDelta, playbackDroppedDelta);
      if (dDecoded + combinedDrops > 0) {
        frameDropRatio = combinedDrops / (dDecoded + combinedDrops);
      }

      const dPktRecv = Math.max(0, packetsReceived - prevState.packetsReceived);
      packetsLostDelta = Math.max(0, packetsLost - prevState.packetsLost);
      packetsDiscardedDelta = Math.max(
        0,
        packetsDiscarded - prevState.packetsDiscarded,
      );
      if (dPktRecv + packetsLostDelta > 0) {
        lossRate = (packetsLostDelta + packetsDiscardedDelta) / (dPktRecv + packetsLostDelta);
      }

      if (bytesReceived >= prevState.bytesReceived) {
        receivedBitrateBps = Math.round(
          ((bytesReceived - prevState.bytesReceived) * 8) / dtSec,
        );
      }

      freezeDelta = Math.max(0, freezeCount - prevState.freezeCount);
      pauseDelta = Math.max(0, pauseCount - prevState.pauseCount);

      const dJbDelay = Math.max(0, jbDelay - prevState.jitterBufferDelay);
      const dJbEmitted = Math.max(
        0,
        jbEmitted - prevState.jitterBufferEmittedCount,
      );
      if (dJbEmitted > 0) {
        jitterBufferMs = Math.round((dJbDelay / dJbEmitted) * 1000);
      }

      if (
        dDecoded > 0 &&
        totalDecodeTime !== null &&
        prevState.totalDecodeTime !== null &&
        totalDecodeTime >= prevState.totalDecodeTime
      ) {
        decodeTimeMs = Number(
          (((totalDecodeTime - prevState.totalDecodeTime) / dDecoded) * 1000).toFixed(1),
        );
      }
    }
  }

  const codecInfo = v.codecId ? codecsById.get(v.codecId) : undefined;
  const codec = codecInfo?.mimeType
    ? normalizeReceiverMimeToLabel(codecInfo.mimeType) || codecInfo.mimeType
    : null;
  const decoderImplementation =
    typeof v.decoderImplementation === 'string' &&
    v.decoderImplementation.trim().length > 0
      ? v.decoderImplementation.trim()
      : null;

  const decoderMode = classifyDecoderImplementation(
    decoderImplementation,
    v.powerEfficientDecoder,
  );

  const telemetry: ViewerInternalTelemetry = {
    timestamp: v.timestamp,
    receivedWidth:
      typeof v.frameWidth === 'number' && v.frameWidth > 0 ? v.frameWidth : null,
    receivedHeight:
      typeof v.frameHeight === 'number' && v.frameHeight > 0
        ? v.frameHeight
        : null,
    receivedFps,
    decodedFps,
    renderedFps,
    framesDroppedDelta,
    playbackDroppedDelta,
    framesDecodedTotal:
      typeof v.framesDecoded === 'number' ? v.framesDecoded : null,
    framesDroppedTotal:
      typeof v.framesDropped === 'number' ? v.framesDropped : null,
    playbackDroppedTotal: playbackDroppedFrames,
    packetsDiscardedTotal:
      typeof v.packetsDiscarded === 'number' ? v.packetsDiscarded : null,
    frameDropRatio,
    packetsLostDelta,
    packetsDiscardedDelta,
    lossRate,
    cumulativePacketLossRate:
      packetsReceived + packetsLost > 0
        ? Number((packetsLost / (packetsReceived + packetsLost)).toFixed(4))
        : null,
    receivedBitrateBps,
    availableIncomingBitrateBps,
    jitterMs: (v.jitter ?? 0) * 1000,
    jitterBufferMs,
    playoutDelayMs:
      typeof v.playoutDelay === 'number'
        ? Math.round(v.playoutDelay * 1000)
        : null,
    freezeDelta,
    freezeCountTotal: typeof v.freezeCount === 'number' ? Math.max(0, Math.round(v.freezeCount)) : null,
    pauseDelta,
    decoderImplementation,
    decoderMode,
    codec,
    decodeTimeMs,
  };

  const nextState: ViewerTelemetryPrevState = {
    timestamp: v.timestamp,
    framesReceived,
    framesDecoded,
    framesDropped,
    packetsReceived,
    packetsLost,
    packetsDiscarded,
    bytesReceived,
    freezeCount,
    pauseCount,
    jitterBufferDelay: jbDelay,
    jitterBufferEmittedCount: jbEmitted,
    playbackTotalFrames,
    playbackDroppedFrames,
    rvfcFrames: rvfcFramesCount,
    totalDecodeTime,
  };

  return { telemetry, nextState };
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

/**
 * Independent per-viewer adaptive quality, decode bottleneck guard, viewport cap,
 * and A/V-synced playout delay controller.
 * Operates exclusively in the background and never modifies broadcaster or other viewers.
 */
export class AdvancedViewerAdaptiveController {
  private currentQuality: VideoQuality = VideoQuality.HIGH;
  private currentFpsCap: FpsCapValue = 0;
  private currentPlayoutDelaySec = 0.06;
  private audioBufferHealthyStreak = 0;
  private unhealthyStreak = 0;
  private severeFpsStreak = 0;
  private firstSevereFpsAt = 0;
  private healthyStreak = 0;
  private lastDowngradeAt = 0;
  private lastDowngradeWasDecode = false;
  private prevState: ViewerTelemetryPrevState | null = null;
  private lastAppliedQuality: VideoQuality | null = null;
  private lastAppliedFpsCap: FpsCapValue | null = null;

  getCurrentTier(): VideoQuality {
    return this.currentQuality;
  }

  getCurrentFpsCap(): FpsCapValue {
    return this.currentFpsCap;
  }

  getCurrentPlayoutDelay(): number {
    return this.currentPlayoutDelaySec;
  }

  syncAppliedPreferences(
    quality: VideoQuality | null,
    fpsCap: FpsCapValue | null,
  ): void {
    if (quality !== null) {
      this.lastAppliedQuality = quality;
    }
    if (fpsCap !== null) {
      this.lastAppliedFpsCap = fpsCap;
    }
  }

  resetManualOverride(quality: VideoQuality, fpsCap: FpsCapValue): void {
    this.currentQuality = quality;
    this.currentFpsCap = fpsCap;
    this.lastAppliedQuality = quality;
    this.lastAppliedFpsCap = fpsCap;
    this.unhealthyStreak = 0;
    this.severeFpsStreak = 0;
    this.firstSevereFpsAt = 0;
    this.healthyStreak = 0;
  }

  resetToAuto(resetQuality: boolean, resetFps: boolean): void {
    if (resetQuality) {
      this.currentQuality = VideoQuality.HIGH;
      this.lastAppliedQuality = null;
    }
    if (resetFps) {
      this.currentFpsCap = 0;
      this.lastAppliedFpsCap = null;
    }
    this.unhealthyStreak = 0;
    this.severeFpsStreak = 0;
    this.firstSevereFpsAt = 0;
    this.healthyStreak = 0;
  }

  resetTelemetryHistory(): void {
    this.prevState = null;
    this.audioBufferHealthyStreak = 0;
  }

  evaluateTelemetry(params: {
    telemetry: ViewerInternalTelemetry;
    autoQualityEnabled: boolean;
    autoFpsEnabled: boolean;
    connectionQuality: ConnectionQuality;
    hasSimulcast?: boolean;
    availableQualities?: VideoQuality[];
    viewportCapQuality?: VideoQuality;
    sourceMaxFps?: number;
    decodeCaps?: ViewerDecodeCapabilitiesReport | null;
    audioJitterMs?: number | null;
    audioLossRate?: number | null;
    audioConcealedRatio?: number | null;
    now?: number;
  }): ViewerAdaptiveDecision {
    const {
      telemetry,
      autoQualityEnabled,
      autoFpsEnabled,
      connectionQuality,
      hasSimulcast = true,
      availableQualities = [
        VideoQuality.LOW,
        VideoQuality.MEDIUM,
        VideoQuality.HIGH,
      ],
      viewportCapQuality = VideoQuality.HIGH,
      sourceMaxFps = 60,
      decodeCaps = null,
      audioJitterMs = null,
      audioLossRate = null,
      audioConcealedRatio = null,
      now = Date.now(),
    } = params;

    // 1. Dynamic low-latency A/V synchronized playout delay driven by real video + audio jitter & NetEq concealment
    const effectiveJitterMs = Math.max(telemetry.jitterMs, audioJitterMs ?? 0);
    const effectiveLossRate = Math.max(telemetry.lossRate, audioLossRate ?? 0);
    const concealed = audioConcealedRatio ?? 0;

    let desiredPlayoutDelaySec = 0.06; // 60ms clean baseline (3 Opus frames, crisp A/V sync)
    if (concealed >= 0.12) {
      desiredPlayoutDelaySec = 0.18;
    } else if (
      telemetry.freezeDelta > 0 ||
      effectiveLossRate >= 0.015 ||
      effectiveJitterMs >= 28 ||
      concealed >= 0.06 ||
      connectionQuality === ConnectionQuality.Poor
    ) {
      desiredPlayoutDelaySec = 0.145;
    } else if (
      effectiveLossRate >= 0.005 ||
      effectiveJitterMs >= 15 ||
      concealed >= 0.025
    ) {
      desiredPlayoutDelaySec = 0.095;
    }

    let playoutChanged = false;
    if (desiredPlayoutDelaySec > this.currentPlayoutDelaySec + 0.015) {
      // Absorb network jitter/concealment spikes immediately so audio does not crackle
      this.audioBufferHealthyStreak = 0;
      this.currentPlayoutDelaySec = desiredPlayoutDelaySec;
      playoutChanged = true;
    } else if (desiredPlayoutDelaySec < this.currentPlayoutDelaySec - 0.015) {
      // Step playout buffer back down smoothly only after consecutive healthy intervals
      this.audioBufferHealthyStreak += 1;
      if (this.audioBufferHealthyStreak >= 3) {
        this.audioBufferHealthyStreak = 0;
        this.currentPlayoutDelaySec = desiredPlayoutDelaySec;
        playoutChanged = true;
      }
    } else {
      this.audioBufferHealthyStreak = 0;
    }

    if (!autoQualityEnabled && !autoFpsEnabled) {
      return {
        targetQuality: this.currentQuality,
        targetFpsCap: this.currentFpsCap,
        targetPlayoutDelaySec: this.currentPlayoutDelaySec,
        qualityChanged: false,
        fpsChanged: false,
        playoutChanged,
        reason: 'steady',
      };
    }

    // Clamp current tier within available qualities, viewport cap & 2K hardware decode capability
    const canHandle1440 = decodeCaps?.canDecode1440p60 !== false;
    const receiving1440 = (telemetry.receivedHeight ?? 0) >= 1260;

    let maxAllowedTier = Math.min(
      viewportCapQuality,
      availableQualities[availableQualities.length - 1] ?? VideoQuality.HIGH,
    ) as VideoQuality;

    // Auto-fallback from 2K layer to middle/1080p layer if this device cannot decode 2K smoothly
    if (
      autoQualityEnabled &&
      hasSimulcast &&
      receiving1440 &&
      !canHandle1440 &&
      availableQualities.some((q) => q < VideoQuality.HIGH)
    ) {
      const lowerThanHigh = availableQualities
        .filter((q) => q < VideoQuality.HIGH)
        .sort((a, b) => b - a);
      if (lowerThanHigh.length > 0) {
        maxAllowedTier = lowerThanHigh[0];
      }
    }

    if (this.currentQuality > maxAllowedTier && autoQualityEnabled) {
      this.currentQuality = maxAllowedTier;
    }

    // 2. Detect decode / playback bottleneck separately from network congestion
    const receivedVsDecodedDeficit =
      telemetry.receivedFps !== null &&
      telemetry.receivedFps >= 20 &&
      telemetry.decodedFps !== null &&
      (telemetry.receivedFps - telemetry.decodedFps) / telemetry.receivedFps >=
        0.28;

    const decodeStressed =
      telemetry.frameDropRatio >= 0.08 ||
      receivedVsDecodedDeficit ||
      (receiving1440 && decodeCaps?.canSmooth1440p60 === false && telemetry.frameDropRatio >= 0.04) ||
      (telemetry.decodeTimeMs !== null &&
        telemetry.decodeTimeMs > 20 &&
        telemetry.frameDropRatio >= 0.04) ||
      (telemetry.decoderMode === 'software' &&
        telemetry.frameDropRatio >= 0.04 &&
        (telemetry.receivedHeight ?? 0) >= 900);

    const networkStressed =
      telemetry.lossRate >= 0.025 ||
      telemetry.jitterMs >= 38 ||
      connectionQuality === ConnectionQuality.Poor;

    // Require sustained / repeated severe stress so a single startup freeze or transient jitter
    // spike is absorbed by playoutDelayHint instead of snapping 60 FPS down to 30 FPS.
    const severeProblem =
      telemetry.freezeDelta >= 2 ||
      telemetry.lossRate >= 0.08 ||
      telemetry.frameDropRatio >= 0.18 ||
      (connectionQuality === ConnectionQuality.Poor &&
        (telemetry.lossRate >= 0.04 || telemetry.freezeDelta > 0));

    const unhealthy = severeProblem || networkStressed || decodeStressed;

    const healthy =
      telemetry.freezeDelta === 0 &&
      telemetry.lossRate < 0.005 &&
      telemetry.jitterMs < 20 &&
      telemetry.frameDropRatio < 0.02 &&
      !receivedVsDecodedDeficit &&
      connectionQuality !== ConnectionQuality.Poor;

    let qualityChanged = false;
    let fpsChanged = false;
    let reason: ViewerAdaptiveDecision['reason'] = 'steady';

    const canStepDownQuality = (from: VideoQuality): VideoQuality | null => {
      if (!autoQualityEnabled || !hasSimulcast || !severeProblem) return null;
      const lowerOptions = availableQualities
        .filter((q) => q < from)
        .sort((a, b) => b - a);
      return lowerOptions.length > 0 ? lowerOptions[0] : null;
    };

    const canStepUpQuality = (from: VideoQuality): VideoQuality | null => {
      if (!autoQualityEnabled || !hasSimulcast) return null;
      const higherOptions = availableQualities
        .filter((q) => q > from && q <= maxAllowedTier)
        .sort((a, b) => a - b);
      return higherOptions.length > 0 ? higherOptions[0] : null;
    };

    // Track sustained severe FPS/network/decode stress independently so a brief 1–3 sample
    // oscillation (alt-tab, scene cut, transient jitter/TURN burst) never cuts 60/90/120 FPS to 30 FPS.
    if (severeProblem) {
      if (this.severeFpsStreak === 0) {
        this.firstSevereFpsAt = now;
      }
      this.severeFpsStreak += 1;
    } else {
      this.severeFpsStreak = 0;
      this.firstSevereFpsAt = 0;
    }

    const sustainedSevereForFpsDowngrade =
      severeProblem &&
      this.severeFpsStreak >= 4 &&
      now - this.firstSevereFpsAt >= 6_000;

    if (unhealthy) {
      this.unhealthyStreak += 1;
      this.healthyStreak = 0;

      if ((severeProblem && this.unhealthyStreak >= 2) || this.unhealthyStreak >= 3) {
        reason = decodeStressed && !networkStressed ? 'decode' : 'network';

        const nextLower = canStepDownQuality(this.currentQuality);
        if (nextLower !== null) {
          this.unhealthyStreak = 0;
          this.currentQuality = nextLower;
          this.lastDowngradeAt = now;
          this.lastDowngradeWasDecode = decodeStressed;
          qualityChanged = true;
        } else if (autoFpsEnabled && sustainedSevereForFpsDowngrade) {
          this.unhealthyStreak = 0;
          this.severeFpsStreak = 0;
          this.firstSevereFpsAt = 0;
          if (this.currentFpsCap === 0 && sourceMaxFps >= 75) {
            this.currentFpsCap = 60;
            this.lastDowngradeAt = now;
            this.lastDowngradeWasDecode = decodeStressed;
            fpsChanged = true;
          } else if (this.currentFpsCap === 0 || this.currentFpsCap === 60) {
            this.currentFpsCap = 30;
            this.lastDowngradeAt = now;
            this.lastDowngradeWasDecode = decodeStressed;
            fpsChanged = true;
          }
        }
      }
    } else {
      this.unhealthyStreak = 0;

      if (healthy) {
        // Fast 60 FPS recovery once network/decode stabilizes (~6-8s on network, ~12s on software CPU)
        const softwareBottleneck =
          this.lastDowngradeWasDecode &&
          (telemetry.decoderMode === 'software' ||
            decodeCaps?.canSmooth1080p60 === false);
        const cooldownMs = softwareBottleneck ? 10_000 : 5_000;
        const cooldownElapsed = now - this.lastDowngradeAt >= cooldownMs;

        if (cooldownElapsed) {
          this.healthyStreak += 1;
          if (this.healthyStreak >= 2) {
            this.healthyStreak = 0;
            if (autoFpsEnabled && this.currentFpsCap === 30) {
              this.currentFpsCap = sourceMaxFps >= 75 ? 60 : 0;
              fpsChanged = true;
              reason = 'recovery';
            } else if (autoFpsEnabled && this.currentFpsCap === 60) {
              this.currentFpsCap = 0;
              fpsChanged = true;
              reason = 'recovery';
            } else {
              const nextHigher = canStepUpQuality(this.currentQuality);
              if (nextHigher !== null) {
                this.currentQuality = nextHigher;
                qualityChanged = true;
                reason = 'recovery';
              }
            }
          }
        }
      } else {
        this.healthyStreak = 0;
      }
    }

    if (autoQualityEnabled && this.lastAppliedQuality !== this.currentQuality) {
      qualityChanged = true;
    }
    if (autoFpsEnabled && this.lastAppliedFpsCap !== this.currentFpsCap) {
      fpsChanged = true;
    }

    return {
      targetQuality: this.currentQuality,
      targetFpsCap: this.currentFpsCap,
      targetPlayoutDelaySec: this.currentPlayoutDelaySec,
      qualityChanged,
      fpsChanged,
      playoutChanged,
      reason,
    };
  }

  ingestTelemetry(params: {
    report: RTCStatsReport;
    videoEl: HTMLVideoElement | null;
    rvfcFramesCount: number | null;
    publication: RemoteTrackPublication | null;
    videoTrack: RemoteTrack | null;
    audioTrack: RemoteTrack | null;
    autoQualityEnabled: boolean;
    autoFpsEnabled: boolean;
    connectionQuality: ConnectionQuality;
    stageWidth: number;
    stageHeight: number;
    devicePixelRatio: number;
    isFullscreen: boolean;
    sourceMaxFps?: number;
    decodeCaps: ViewerDecodeCapabilitiesReport | null;
    audioJitterMs?: number | null;
    audioLossRate?: number | null;
    audioConcealedRatio?: number | null;
  }): {
    telemetry: ViewerInternalTelemetry | null;
    decision: ViewerAdaptiveDecision | null;
  } {
    const {
      report,
      videoEl,
      rvfcFramesCount,
      publication,
      videoTrack,
      audioTrack,
      autoQualityEnabled,
      autoFpsEnabled,
      connectionQuality,
      stageWidth,
      stageHeight,
      devicePixelRatio,
      isFullscreen,
      sourceMaxFps = 60,
      decodeCaps,
      audioJitterMs = null,
      audioLossRate = null,
      audioConcealedRatio = null,
    } = params;

    const firstSample = this.prevState === null;
    const { telemetry, nextState } = collectViewerTelemetrySample({
      report,
      videoEl,
      rvfcFramesCount,
      prevState: this.prevState,
    });
    this.prevState = nextState;

    if (!telemetry || firstSample) {
      return { telemetry, decision: null };
    }

    const pubCaps = inspectPublicationCapabilities(publication);
    const viewportCapQuality = resolveViewportQualityCap({
      stageWidth,
      stageHeight,
      devicePixelRatio,
      isFullscreen,
      availableQualities: pubCaps.availableQualities,
    });

    const decision = this.evaluateTelemetry({
      telemetry,
      autoQualityEnabled,
      autoFpsEnabled,
      connectionQuality,
      hasSimulcast: pubCaps.hasSimulcast,
      availableQualities: pubCaps.availableQualities,
      viewportCapQuality,
      sourceMaxFps,
      decodeCaps,
      audioJitterMs,
      audioLossRate,
      audioConcealedRatio,
    });

    if (publication && publication.isSubscribed && publication.isEnabled) {
      if (
        autoQualityEnabled &&
        decision.qualityChanged &&
        pubCaps.hasSimulcast
      ) {
        publication.setVideoQuality(decision.targetQuality);
        this.lastAppliedQuality = decision.targetQuality;
      }
      if (autoFpsEnabled && decision.fpsChanged) {
        publication.setVideoFPS(decision.targetFpsCap);
        this.lastAppliedFpsCap = decision.targetFpsCap;
      }
    }

    if (decision.playoutChanged) {
      applySyncPlayoutDelay(
        videoTrack,
        audioTrack,
        decision.targetPlayoutDelaySec,
      );
    }

    return { telemetry, decision };
  }
}

export function isVideoTrackInPictureInPicture(
  videoEl: HTMLVideoElement | null,
): boolean {
  if (typeof document === 'undefined' || !videoEl) return false;
  return document.pictureInPictureElement === videoEl;
}

export function isScreenSharePublication(pub: RemoteTrackPublication): boolean {
  return (
    pub.source === Track.Source.ScreenShare ||
    pub.kind === Track.Kind.Video
  );
}

export type ViewerBlackScreenRecoveryAction =
  | 'none'
  | 'play'
  | 'reattach'
  | 're-enable'
  | 'resubscribe';

export interface ViewerBlackScreenEvaluation {
  isBlackOrStalled: boolean;
  action: ViewerBlackScreenRecoveryAction;
  cause: string | null;
}

/**
 * Pure watchdog helper for viewer video stall / black-screen detection.
 * Escalates gently without disrupting audio or restarting the LiveKit room.
 */
export function evaluateViewerBlackScreenState(params: {
  hasVideoPublication: boolean;
  isSubscribed: boolean;
  isEnabled: boolean;
  isTrackMuted: boolean;
  hostTemporarilyOffline: boolean;
  isHiddenTab: boolean;
  isMiniBlackInApp: boolean;
  videoWidth: number;
  videoHeight: number;
  readyState: number;
  paused: boolean;
  stalledDurationMs: number;
  consecutiveAttemptCount: number;
}): ViewerBlackScreenEvaluation {
  const {
    hasVideoPublication,
    isSubscribed,
    isEnabled,
    isTrackMuted,
    hostTemporarilyOffline,
    isHiddenTab,
    isMiniBlackInApp,
    videoWidth,
    videoHeight,
    readyState,
    paused,
    stalledDurationMs,
    consecutiveAttemptCount,
  } = params;

  if (!hasVideoPublication || hostTemporarilyOffline) {
    return { isBlackOrStalled: false, action: 'none', cause: null };
  }

  // Hidden browser tab intentionally pauses video decoding unless user minimized via Mini Black
  if (isHiddenTab && !isMiniBlackInApp) {
    return { isBlackOrStalled: false, action: 'none', cause: null };
  }

  if (isTrackMuted) {
    return { isBlackOrStalled: false, action: 'none', cause: null };
  }

  if (!isSubscribed) {
    if (stalledDurationMs >= 2200) {
      return {
        isBlackOrStalled: true,
        action: 'resubscribe',
        cause: 'Faixa de vídeo temporariamente não inscrita pelo cliente',
      };
    }
    return { isBlackOrStalled: false, action: 'none', cause: null };
  }

  if (!isEnabled) {
    return {
      isBlackOrStalled: true,
      action: 're-enable',
      cause: 'Recepção de vídeo desabilitada após alternância de visibilidade/Mini Black',
    };
  }

  const missingDimensions = videoWidth === 0 || videoHeight === 0 || readyState < 2;
  const pausedWithTrack = paused && readyState >= 2;

  if (!missingDimensions && !pausedWithTrack) {
    return { isBlackOrStalled: false, action: 'none', cause: null };
  }

  if (pausedWithTrack && stalledDurationMs >= 800) {
    return {
      isBlackOrStalled: true,
      action: consecutiveAttemptCount >= 2 ? 'reattach' : 'play',
      cause: 'Elemento de vídeo pausado durante reprodução ativa',
    };
  }

  if (missingDimensions && stalledDurationMs >= 1600) {
    if (consecutiveAttemptCount === 0) {
      return {
        isBlackOrStalled: true,
        action: 'play',
        cause: 'Primeiro quadro ou metadata de vídeo pendente após transição',
      };
    }
    if (consecutiveAttemptCount === 1) {
      return {
        isBlackOrStalled: true,
        action: 'reattach',
        cause: 'Surface de vídeo sem quadros ativos (re-attach silencioso)',
      };
    }
    if (consecutiveAttemptCount === 2) {
      return {
        isBlackOrStalled: true,
        action: 're-enable',
        cause: 'Solicitando novo keyframe ao SFU via reativação da faixa de vídeo',
      };
    }
    return {
      isBlackOrStalled: true,
      action: 'resubscribe',
      cause: 'Reinscrição suave exclusiva da faixa de vídeo (áudio preservado)',
    };
  }

  return { isBlackOrStalled: false, action: 'none', cause: null };
}

export interface PublicationPreferenceSnapshot {
  trackSid: string | null;
  quality: VideoQuality | null;
  fpsCap: FpsCapValue | null;
}

export function diffPublicationPreferences(
  prev: PublicationPreferenceSnapshot,
  next: PublicationPreferenceSnapshot,
): { qualityChanged: boolean; fpsChanged: boolean } {
  const trackChanged = prev.trackSid !== next.trackSid;
  return {
    qualityChanged:
      next.quality !== null && (trackChanged || prev.quality !== next.quality),
    fpsChanged:
      next.fpsCap !== null && (trackChanged || prev.fpsCap !== next.fpsCap),
  };
}

export function computeWatchdogCooldownMs(consecutiveAttempts: number): number {
  const safeAttempts = Math.max(0, Math.floor(consecutiveAttempts));
  if (safeAttempts <= 0) return 2600;
  return Math.min(12_000, 2600 + safeAttempts * 1800);
}

