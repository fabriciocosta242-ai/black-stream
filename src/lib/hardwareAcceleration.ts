import {
  supportsAV1,
  supportsVP9,
  type BackupVideoCodec,
  type LocalVideoTrack,
  type ScalabilityMode,
  type VideoCodec,
} from 'livekit-client';
import { readVideoTrackCaptureMetadata } from './streamClient';
import type {
  HardwareAccelerationMode,
  OriginBottleneck,
  QualityLimitationDurations,
} from '../shared/types';

const HW_MODE_STORAGE_KEY = 'black_stream_hw_accel_v1';

export type GpuVendor = 'NVIDIA' | 'AMD' | 'Intel' | 'Apple' | null;

export interface GpuAdapterInfo {
  vendor: GpuVendor;
  renderer: string | null;
  rawVendor: string | null;
  isSoftwareRenderer: boolean;
  source: 'webgl' | 'webgpu' | 'none';
}

export interface SenderFmtpProbeResult {
  fmtpLine: string;
  contentType: string;
  supported: boolean | null;
  powerEfficient: boolean | null;
  smooth: boolean | null;
  score: number;
}

export interface CodecCapabilityDetail {
  codec: VideoCodec;
  label: string;
  senderSupported: boolean;
  receiverSupported: boolean;
  senderFmtpLines?: string[];
  senderFmtpProbes?: SenderFmtpProbeResult[];
  preferredSenderFmtpLines?: string[];
  encodeSupported: boolean | null;
  encodePowerEfficient: boolean | null;
  encodeSmooth?: boolean | null;
  encodeL1T1Supported?: boolean | null;
  encodeL1T1PowerEfficient?: boolean | null;
  encodeL1T1Smooth?: boolean | null;
  encodeL1T3PowerEfficient?: boolean | null;
  encodeL1T3Supported?: boolean | null;
  encodeL1T3Smooth?: boolean | null;
  encode120FpsSupported?: boolean | null;
  encode1440pSupported?: boolean | null;
  encode1440pPowerEfficient?: boolean | null;
  encode1440pSmooth?: boolean | null;
  encode2160pSupported?: boolean | null;
  encode2160pPowerEfficient?: boolean | null;
  encode2160pSmooth?: boolean | null;
  decodeSupported: boolean | null;
  decodePowerEfficient: boolean | null;
}

export interface HardwareCapabilitiesReport {
  detectedAt: number;
  gpu: GpuAdapterInfo;
  availableSenderCodecs: string[];
  availableReceiverCodecs: string[];
  codecs: CodecCapabilityDetail[];
  encodeHardwareSupported: boolean | null;
  decodeHardwareSupported: boolean | null;
  preferredHardwareCodec: VideoCodec | null;
  encode1440pSupported?: boolean | null;
  encode2160pSupported?: boolean | null;
}

export interface PublishCodecPlan {
  primaryCodec: VideoCodec;
  backupCodec: false | { codec: BackupVideoCodec };
  scalabilityMode?: ScalabilityMode;
  expectedHardware: boolean;
  fallbackToSoftware: boolean;
  notice: string | null;
}

export type EncoderExecutionMode = 'hardware' | 'software' | 'unknown';

export interface LiveEncoderDiagnostics {
  encoderMode: EncoderExecutionMode;
  codec: string | null;
  sourceWidth: number | null;
  sourceHeight: number | null;
  captureFps: number | null;
  trackSettingsFps: number | null;
  trackCapabilitiesMinFps: number | null;
  trackCapabilitiesMaxFps: number | null;
  trackConstraintsMaxFps: number | null;
  mediaSourceFps: number | null;
  encodeFps: number | null;
  sentFps: number | null;
  txWidth: number | null;
  txHeight: number | null;
  bitrateBps: number | null;
  senderMaxBitrateBps: number | null;
  framesDropped: number | null;
  framesEncoded: number | null;
  encodeTimeMs: number | null;
  packetLossRate: number | null;
  jitterMs: number | null;
  rttMs: number | null;
  availableOutgoingBitrate: number | null;
  encoderImplementation: string | null;
  qualityLimitationReason: string | null;
  qualityLimitationDurations: QualityLimitationDurations | null;
  qualityLimitationDurationsDelta: QualityLimitationDurations | null;
  bottleneck: OriginBottleneck;
  activeLayersCount: number | null;
  activeLayerRids: string[];
  qpDelta?: number | null;
  framesEncodedDelta?: number | null;
  packetSendDelayMs?: number | null;
  keyFramesEncoded?: number | null;
  powerEfficientEncoder?: boolean | null;
}

export interface StatsPrevSnapshot {
  bytesSent: number;
  framesEncoded: number | null;
  framesSent: number | null;
  totalEncodeTime: number | null;
  totalPacketSendDelay?: number | null;
  qpSum?: number | null;
  packetsSent: number;
  packetsLost: number;
  hasRemoteInbound: boolean;
  qualityLimitationDurations: QualityLimitationDurations | null;
  timestamp: number;
}

export function getStoredHardwareMode(): HardwareAccelerationMode {
  try {
    const raw = localStorage.getItem(HW_MODE_STORAGE_KEY);
    if (raw === 'auto' || raw === 'enabled' || raw === 'disabled') {
      return raw;
    }
  } catch {
    // Ignore storage unavailability
  }
  return 'auto';
}

export function setStoredHardwareMode(mode: HardwareAccelerationMode): void {
  try {
    localStorage.setItem(HW_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage unavailability
  }
}

export function getHardwareModeLabel(mode: HardwareAccelerationMode): string {
  if (mode === 'auto') return 'Automática (recomendada)';
  if (mode === 'enabled') return 'Ativada, quando suportada';
  return 'Desativada';
}

function parseGpuVendor(text: string): GpuVendor {
  const lower = text.toLowerCase();
  if (
    lower.includes('nvidia') ||
    lower.includes('geforce') ||
    lower.includes('quadro') ||
    lower.includes('rtx ') ||
    lower.includes('gtx ')
  ) {
    return 'NVIDIA';
  }
  if (
    lower.includes('amd') ||
    lower.includes('radeon') ||
    lower.includes('ati ') ||
    lower.includes('rx ')
  ) {
    return 'AMD';
  }
  if (
    lower.includes('intel') ||
    lower.includes('uhd graphics') ||
    lower.includes('iris') ||
    lower.includes('arc ')
  ) {
    return 'Intel';
  }
  if (lower.includes('apple')) {
    return 'Apple';
  }
  return null;
}

function isSoftwareRendererString(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('swiftshader') ||
    lower.includes('llvmpipe') ||
    lower.includes('softpipe') ||
    lower.includes('microsoft basic render') ||
    lower.includes('software rasterizer')
  );
}

function cleanAngleRenderer(renderer: string): string {
  // e.g. "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)"
  const match = renderer.match(/^ANGLE\s*\((.+)\)$/i);
  if (!match) return renderer;
  const parts = match[1].split(',').map((p) => p.trim());
  const gpuPart = parts.length >= 2 ? parts[1] : parts[0];
  return gpuPart
    .replace(/\s*\(0x[0-9a-f]+\)/gi, '')
    .replace(/\s*Direct3D\d+.*$/i, '')
    .replace(/\s*OpenGL.*$/i, '')
    .replace(/\s*Vulkan.*$/i, '')
    .trim();
}

export async function detectGpuInfo(): Promise<GpuAdapterInfo> {
  let rawVendor: string | null = null;
  let renderer: string | null = null;
  let source: 'webgl' | 'webgpu' | 'none' = 'none';

  // 1. WebGL inspection (disposed immediately via loseContext)
  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas');
      const gl =
        (canvas.getContext('webgl2') as WebGL2RenderingContext | null) ||
        (canvas.getContext('webgl') as WebGLRenderingContext | null);

      if (gl) {
        source = 'webgl';
        const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
        if (debugExt) {
          const v = gl.getParameter(debugExt.UNMASKED_VENDOR_WEBGL);
          const r = gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL);
          if (typeof v === 'string' && v.trim()) rawVendor = v.trim();
          if (typeof r === 'string' && r.trim()) renderer = cleanAngleRenderer(r.trim());
        }
        if (!renderer) {
          const r = gl.getParameter(gl.RENDERER);
          if (typeof r === 'string' && r.trim()) renderer = cleanAngleRenderer(r.trim());
        }
        if (!rawVendor) {
          const v = gl.getParameter(gl.VENDOR);
          if (typeof v === 'string' && v.trim()) rawVendor = v.trim();
        }
        const loseCtx = gl.getExtension('WEBGL_lose_context');
        loseCtx?.loseContext();
      }
    } catch {
      // Ignore WebGL unavailability
    }
  }

  // 2. WebGPU adapter info fallback/enrichment when available
  if (typeof navigator !== 'undefined') {
    try {
      const navGpu = (
        navigator as Navigator & {
          gpu?: {
            requestAdapter?: () => Promise<{
              info?: {
                vendor?: string;
                architecture?: string;
                device?: string;
                description?: string;
              };
            } | null>;
          };
        }
      ).gpu;

      if (navGpu && typeof navGpu.requestAdapter === 'function') {
        const adapter = await navGpu.requestAdapter();
        const info = adapter?.info;
        if (info) {
          const desc =
            info.description?.trim() ||
            info.device?.trim() ||
            info.architecture?.trim() ||
            '';
          const vend = info.vendor?.trim() || '';
          const combined = `${vend} ${desc}`.trim();
          if (combined && (!renderer || renderer.toLowerCase() === 'webgl')) {
            renderer = desc || vend;
            rawVendor = vend || rawVendor;
            source = 'webgpu';
          } else if (!rawVendor && vend) {
            rawVendor = vend;
          }
        }
      }
    } catch {
      // Ignore WebGPU unavailability
    }
  }

  const combinedText = `${rawVendor || ''} ${renderer || ''}`.trim();
  const vendor = combinedText ? parseGpuVendor(combinedText) : null;
  const isSoftwareRenderer = combinedText
    ? isSoftwareRendererString(combinedText)
    : false;

  return {
    vendor,
    renderer: renderer || null,
    rawVendor: rawVendor || null,
    isSoftwareRenderer,
    source,
  };
}

function normalizeMimeToCodecLabel(mimeType: string): string | null {
  const lower = mimeType.toLowerCase();
  if (lower === 'video/h264') return 'H.264';
  if (lower === 'video/vp8') return 'VP8';
  if (lower === 'video/vp9') return 'VP9';
  if (lower === 'video/av1') return 'AV1';
  if (lower === 'video/h265' || lower === 'video/hevc') return 'H.265';
  return null;
}

function normalizeMimeToVideoCodec(mimeType: string): VideoCodec | null {
  const lower = mimeType.toLowerCase();
  if (lower === 'video/h264') return 'h264';
  if (lower === 'video/vp8') return 'vp8';
  if (lower === 'video/vp9') return 'vp9';
  if (lower === 'video/av1') return 'av1';
  if (lower === 'video/h265' || lower === 'video/hevc') return 'h265';
  return null;
}

function getWebRtcCodecSupportList(kind: 'sender' | 'receiver'): string[] {
  try {
    const caps =
      kind === 'sender'
        ? RTCRtpSender.getCapabilities?.('video')
        : RTCRtpReceiver.getCapabilities?.('video');
    if (!caps?.codecs) return [];

    const seen = new Set<string>();
    const list: string[] = [];
    for (const c of caps.codecs) {
      const label = normalizeMimeToCodecLabel(c.mimeType);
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

export interface DiscoveredSenderCodec {
  codec: VideoCodec;
  label: string;
  mimeTypes: string[];
  fmtpLines: string[];
}

/**
 * Dynamically reads actual WebRTC sender codec capabilities including negotiated sdpFmtpLines
 * without relying on static hardcoded profiles alone.
 */
export function discoverSenderCodecCapabilities(): Map<
  VideoCodec,
  DiscoveredSenderCodec
> {
  const map = new Map<VideoCodec, DiscoveredSenderCodec>();
  try {
    const caps = RTCRtpSender.getCapabilities?.('video');
    if (!caps?.codecs) return map;

    for (const c of caps.codecs) {
      const codec = normalizeMimeToVideoCodec(c.mimeType);
      const label = normalizeMimeToCodecLabel(c.mimeType);
      if (!codec || !label) continue;

      let entry = map.get(codec);
      if (!entry) {
        entry = { codec, label, mimeTypes: [], fmtpLines: [] };
        map.set(codec, entry);
      }
      if (!entry.mimeTypes.includes(c.mimeType)) {
        entry.mimeTypes.push(c.mimeType);
      }
      if (
        typeof c.sdpFmtpLine === 'string' &&
        c.sdpFmtpLine.trim().length > 0 &&
        !entry.fmtpLines.includes(c.sdpFmtpLine.trim())
      ) {
        entry.fmtpLines.push(c.sdpFmtpLine.trim());
      }
    }
  } catch {
    // RTCRtpSender.getCapabilities unavailable
  }
  return map;
}

function getCanonicalMimeForCodec(
  codec: VideoCodec,
  discovered?: DiscoveredSenderCodec,
): string {
  if (codec === 'h264') return 'video/H264';
  if (codec === 'vp9') return 'video/VP9';
  if (codec === 'av1') return 'video/AV1';
  if (codec === 'vp8') return 'video/VP8';
  return discovered?.mimeTypes[0] ?? 'video/H264';
}

function buildContentTypeVariantsForFmtp(
  codec: VideoCodec,
  fmtp: string,
  canonicalMime: string,
): string[] {
  const variants: string[] = [];
  const pushUnique = (ct: string) => {
    if (ct && !variants.includes(ct)) variants.push(ct);
  };

  if (codec === 'h264') {
    const plMatch = fmtp.match(/profile-level-id=([0-9a-f]+)/i);
    if (plMatch) {
      pushUnique(`video/H264; profile-level-id=${plMatch[1].toLowerCase()}`);
    }
  } else if (codec === 'vp9') {
    const pMatch = fmtp.match(/profile-id=([0-9]+)/i);
    if (pMatch) {
      pushUnique(`video/VP9; profile-id=${pMatch[1]}`);
    }
  } else if (codec === 'av1') {
    const pMatch = fmtp.match(/profile=([0-9]+)/i);
    const lMatch = fmtp.match(/level-idx=([0-9]+)/i);
    const tMatch = fmtp.match(/tier=([0-9]+)/i);
    if (pMatch || lMatch) {
      pushUnique(
        `video/AV1; profile=${pMatch?.[1] ?? '0'}; level-idx=${lMatch?.[1] ?? '8'}; tier=${tMatch?.[1] ?? '0'}`,
      );
    }
  }
  pushUnique(`${canonicalMime}; ${fmtp}`);
  return variants;
}

export function scoreFmtpLinePreference(
  codec: VideoCodec,
  fmtpLine: string,
  probe: {
    supported: boolean | null;
    powerEfficient: boolean | null;
    smooth: boolean | null;
  },
): number {
  let score = 0;
  if (probe.supported === false) {
    score -= 1000;
  } else if (probe.supported === true) {
    score += 100;
    if (probe.smooth === true) score += 100;
    if (probe.powerEfficient === true) score += 200;
  }

  const lower = fmtpLine.toLowerCase();
  if (codec === 'h264') {
    if (lower.includes('packetization-mode=1')) score += 20;
    if (lower.includes('level-asymmetry-allowed=1')) score += 5;

    const plMatch = lower.match(/profile-level-id=([0-9a-f]{6})/);
    if (plMatch) {
      const hex = plMatch[1];
      const profileIdc = hex.slice(0, 2);
      const constraintFlags = parseInt(hex.slice(2, 4), 16);
      const levelIdc = parseInt(hex.slice(4, 6), 16);

      if (profileIdc === '64') {
        score += 18; // High profile
      } else if (profileIdc === '4d') {
        score += 14; // Main profile
      } else if (profileIdc === '42' && (constraintFlags & 0x40) !== 0) {
        score += 12; // Constrained Baseline
      } else if (profileIdc === '42') {
        score += 8; // Baseline
      } else {
        score += 4;
      }

      if (Number.isFinite(levelIdc)) {
        if (levelIdc >= 0x2a) {
          score += 6; // Level 4.2+ (1080p60)
        } else if (levelIdc >= 0x28) {
          score += 4; // Level 4.0
        }
      }
    }
  } else if (codec === 'vp9') {
    if (lower.includes('profile-id=0')) score += 10;
  } else if (codec === 'av1') {
    if (lower.includes('profile=0')) score += 10;
  }

  return score;
}

export async function probeSenderFmtpLines(
  codec: VideoCodec,
  discovered: DiscoveredSenderCodec | undefined,
  framerate = 60,
  bitrate = 6_000_000,
): Promise<{
  probes: SenderFmtpProbeResult[];
  preferredFmtpLines: string[];
}> {
  if (!discovered || discovered.fmtpLines.length === 0) {
    return { probes: [], preferredFmtpLines: [] };
  }

  const canonicalMime = getCanonicalMimeForCodec(codec, discovered);
  const mc = typeof navigator !== 'undefined' ? navigator.mediaCapabilities : undefined;
  const canQuery = Boolean(mc && typeof mc.encodingInfo === 'function');

  const rawProbes: SenderFmtpProbeResult[] = await Promise.all(
    discovered.fmtpLines.map(async (fmtpLine) => {
      const candidates = buildContentTypeVariantsForFmtp(
        codec,
        fmtpLine,
        canonicalMime,
      );
      let supported: boolean | null = null;
      let powerEfficient: boolean | null = null;
      let smooth: boolean | null = null;
      let matchedContentType = candidates[0] ?? `${canonicalMime}; ${fmtpLine}`;

      if (canQuery && mc) {
        let queried = false;
        let bestSupported = false;
        let bestPowerEfficient = false;
        let bestSmooth = false;

        for (const ct of candidates) {
          try {
            const res = await mc.encodingInfo({
              type: 'webrtc',
              video: {
                contentType: ct,
                width: 1920,
                height: 1080,
                bitrate,
                framerate,
              },
            });
            queried = true;
            if (res.supported) {
              if (!bestSupported) {
                matchedContentType = ct;
              }
              bestSupported = true;
              if (res.smooth) bestSmooth = true;
              if (res.powerEfficient) {
                bestPowerEfficient = true;
                matchedContentType = ct;
                if (res.smooth) break;
              }
            }
          } catch {
            // Try normalized variant
          }
        }

        if (queried) {
          supported = bestSupported;
          powerEfficient = bestSupported ? bestPowerEfficient : false;
          smooth = bestSupported ? bestSmooth : false;
        }
      }

      const score = scoreFmtpLinePreference(codec, fmtpLine, {
        supported,
        powerEfficient,
        smooth,
      });

      return {
        fmtpLine,
        contentType: matchedContentType,
        supported,
        powerEfficient,
        smooth,
        score,
      };
    }),
  );

  const sorted = [...rawProbes].sort((a, b) => b.score - a.score);
  const compatible = sorted.filter((p) => p.supported !== false);
  const preferredFmtpLines = (compatible.length > 0 ? compatible : sorted).map(
    (p) => p.fmtpLine,
  );

  return { probes: sorted, preferredFmtpLines };
}

function buildProbeContentTypes(
  codec: VideoCodec,
  discovered: DiscoveredSenderCodec | undefined,
  fallbackContentTypes: string[],
  orderedFmtpLines?: string[],
): string[] {
  const result: string[] = [];
  const pushUnique = (ct: string) => {
    if (ct && !result.includes(ct)) result.push(ct);
  };

  if (discovered) {
    const canonicalMime = getCanonicalMimeForCodec(codec, discovered);
    const fmtpSource =
      orderedFmtpLines && orderedFmtpLines.length > 0
        ? orderedFmtpLines
        : discovered.fmtpLines;

    for (const fmtp of fmtpSource) {
      for (const variant of buildContentTypeVariantsForFmtp(
        codec,
        fmtp,
        canonicalMime,
      )) {
        pushUnique(variant);
      }
    }
  }

  for (const ct of fallbackContentTypes) {
    pushUnique(ct);
  }
  return result;
}

async function queryMediaCapability(
  direction: 'encode' | 'decode',
  contentTypes: string[],
  framerate = 60,
  bitrate = 6_000_000,
  scalabilityMode?: ScalabilityMode,
  width = 1920,
  height = 1080,
): Promise<{
  supported: boolean | null;
  powerEfficient: boolean | null;
  smooth: boolean | null;
}> {
  if (typeof navigator === 'undefined' || !navigator.mediaCapabilities) {
    return { supported: null, powerEfficient: null, smooth: null };
  }

  const mc = navigator.mediaCapabilities;
  const hasFn =
    direction === 'encode'
      ? typeof mc.encodingInfo === 'function'
      : typeof mc.decodingInfo === 'function';

  if (!hasFn) {
    return { supported: null, powerEfficient: null, smooth: null };
  }

  let anySupported = false;
  let anyPowerEfficient = false;
  let anySmooth = false;
  let queried = false;

  for (const contentType of contentTypes) {
    try {
      const videoConfig: VideoConfiguration & { scalabilityMode?: string } = {
        contentType,
        width,
        height,
        bitrate,
        framerate,
      };
      if (scalabilityMode) {
        videoConfig.scalabilityMode = scalabilityMode;
      }
      const res =
        direction === 'encode'
          ? await mc.encodingInfo({
              type: 'webrtc',
              video: videoConfig,
            })
          : await mc.decodingInfo({
              type: 'webrtc',
              video: videoConfig,
            });
      queried = true;
      if (res.supported) {
        anySupported = true;
        if (res.smooth) {
          anySmooth = true;
        }
        if (res.powerEfficient) {
          anyPowerEfficient = true;
          if (res.smooth) {
            break;
          }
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

const CODEC_PROBE_CONFIGS: {
  codec: VideoCodec;
  label: string;
  contentTypes: string[];
}[] = [
  {
    codec: 'h264',
    label: 'H.264',
    contentTypes: [
      'video/H264; profile-level-id=640032',
      'video/H264; profile-level-id=42e032',
      'video/H264; profile-level-id=64002a',
      'video/H264; profile-level-id=42e02a',
      'video/H264; profile-level-id=4d002a',
      'video/H264; profile-level-id=640028',
      'video/H264; profile-level-id=42e01f',
      'video/H264; profile-level-id=42001f',
    ],
  },
  {
    codec: 'h265',
    label: 'H.265',
    contentTypes: [
      'video/H265; profile-id=1; tier-flag=0; level-id=120',
      'video/H265; profile-id=1',
      'video/H265',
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
    contentTypes: [
      'video/AV1; profile=0; level-idx=8; tier=0',
      'video/AV1; profile=0; level-idx=5; tier=0',
      'video/AV1',
    ],
  },
  {
    codec: 'vp8',
    label: 'VP8',
    contentTypes: ['video/VP8'],
  },
];

export async function detectHardwareCapabilities(): Promise<HardwareCapabilitiesReport> {
  const [gpu, senderCodecs, receiverCodecs, discoveredSender] =
    await Promise.all([
      detectGpuInfo(),
      Promise.resolve(getWebRtcCodecSupportList('sender')),
      Promise.resolve(getWebRtcCodecSupportList('receiver')),
      Promise.resolve(discoverSenderCodecCapabilities()),
    ]);

  const codecDetails: CodecCapabilityDetail[] = await Promise.all(
    CODEC_PROBE_CONFIGS.map(async (item) => {
      const discovered = discoveredSender.get(item.codec);
      let senderSupported =
        Boolean(discovered) || senderCodecs.includes(item.label);
      if (item.codec === 'vp9') senderSupported = senderSupported && supportsVP9();
      if (item.codec === 'av1') senderSupported = senderSupported && supportsAV1();

      const receiverSupported = receiverCodecs.includes(item.label);
      const fmtpProbeResult = await probeSenderFmtpLines(
        item.codec,
        discovered,
        60,
        6_000_000,
      );
      const probeContentTypes = buildProbeContentTypes(
        item.codec,
        discovered,
        item.contentTypes,
        fmtpProbeResult.preferredFmtpLines,
      );
      const isSvc = item.codec === 'vp9' || item.codec === 'av1';

      const [enc, encL1T1, encL1T3, enc120, enc1440, enc2160, dec] = await Promise.all([
        queryMediaCapability('encode', probeContentTypes, 60, 6_000_000),
        isSvc
          ? queryMediaCapability(
              'encode',
              probeContentTypes,
              60,
              6_000_000,
              'L1T1',
            )
          : Promise.resolve({
              supported: null,
              powerEfficient: null,
              smooth: null,
            }),
        isSvc
          ? queryMediaCapability(
              'encode',
              probeContentTypes,
              60,
              6_000_000,
              'L1T3',
            )
          : Promise.resolve({
              supported: null,
              powerEfficient: null,
              smooth: null,
            }),
        queryMediaCapability('encode', probeContentTypes, 120, 9_500_000),
        queryMediaCapability(
          'encode',
          probeContentTypes,
          60,
          14_000_000,
          undefined,
          2560,
          1440,
        ),
        queryMediaCapability(
          'encode',
          probeContentTypes,
          60,
          28_000_000,
          undefined,
          3840,
          2160,
        ),
        queryMediaCapability('decode', probeContentTypes, 60, 6_000_000),
      ]);

      return {
        codec: item.codec,
        label: item.label,
        senderSupported,
        receiverSupported,
        senderFmtpLines: discovered?.fmtpLines ?? [],
        senderFmtpProbes: fmtpProbeResult.probes,
        preferredSenderFmtpLines: fmtpProbeResult.preferredFmtpLines,
        encodeSupported: enc.supported,
        encodePowerEfficient: enc.powerEfficient,
        encodeSmooth: enc.smooth,
        encodeL1T1Supported: encL1T1.supported,
        encodeL1T1PowerEfficient: encL1T1.powerEfficient,
        encodeL1T1Smooth: encL1T1.smooth,
        encodeL1T3Supported: encL1T3.supported,
        encodeL1T3PowerEfficient: encL1T3.powerEfficient,
        encodeL1T3Smooth: encL1T3.smooth,
        encode120FpsSupported: enc120.supported,
        encode1440pSupported: enc1440.supported,
        encode1440pPowerEfficient: enc1440.powerEfficient,
        encode1440pSmooth: enc1440.smooth,
        encode2160pSupported: enc2160.supported,
        encode2160pPowerEfficient: enc2160.powerEfficient,
        encode2160pSmooth: enc2160.smooth,
        decodeSupported: dec.supported,
        decodePowerEfficient: dec.powerEfficient,
      };
    }),
  );

  const hasEncodeApi = codecDetails.some((c) => c.encodePowerEfficient !== null);
  const hasDecodeApi = codecDetails.some((c) => c.decodePowerEfficient !== null);

  const encodeHwCodecs = codecDetails.filter(
    (c) =>
      c.senderSupported &&
      c.encodeSupported === true &&
      c.encodePowerEfficient === true,
  );
  const decodeHwCodecs = codecDetails.filter(
    (c) =>
      c.receiverSupported &&
      c.decodeSupported === true &&
      c.decodePowerEfficient === true,
  );

  // Order of preference for confirmed HW encode: smooth HW codecs first (H.264 -> VP9 -> AV1 -> H.265 -> VP8),
  // then remaining HW codecs even if smooth was false/unavailable. Strictly vendor-agnostic.
  const preferredOrder: VideoCodec[] = ['h264', 'vp9', 'av1', 'h265', 'vp8'];
  let preferredHardwareCodec: VideoCodec | null = null;
  for (const candidate of preferredOrder) {
    if (
      encodeHwCodecs.some(
        (c) => c.codec === candidate && c.encodeSmooth !== false,
      )
    ) {
      preferredHardwareCodec = candidate;
      break;
    }
  }
  if (!preferredHardwareCodec) {
    for (const candidate of preferredOrder) {
      if (encodeHwCodecs.some((c) => c.codec === candidate)) {
        preferredHardwareCodec = candidate;
        break;
      }
    }
  }

  const has1440Probe = codecDetails.some(
    (c) => c.encode1440pSupported !== undefined && c.encode1440pSupported !== null,
  );
  const encode1440pSupported = has1440Probe
    ? codecDetails.some(
        (c) => c.senderSupported && c.encode1440pSupported === true,
      )
    : null;

  const has2160Probe = codecDetails.some(
    (c) => c.encode2160pSupported !== undefined && c.encode2160pSupported !== null,
  );
  const encode2160pSupported = has2160Probe
    ? codecDetails.some(
        (c) => c.senderSupported && c.encode2160pSupported === true,
      )
    : null;

  return {
    detectedAt: Date.now(),
    gpu,
    availableSenderCodecs: senderCodecs,
    availableReceiverCodecs: receiverCodecs,
    codecs: codecDetails,
    encodeHardwareSupported: hasEncodeApi ? encodeHwCodecs.length > 0 : null,
    decodeHardwareSupported: hasDecodeApi ? decodeHwCodecs.length > 0 : null,
    preferredHardwareCodec,
    encode1440pSupported,
    encode2160pSupported,
  };
}

function selectScalabilityModeFromDetail(
  codec: VideoCodec,
  caps: HardwareCapabilitiesReport | null,
): ScalabilityMode | undefined {
  if (codec !== 'vp9' && codec !== 'av1') return undefined;
  const detail = caps?.codecs.find((c) => c.codec === codec);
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

export function resolvePublishCodecPlan(
  mode: HardwareAccelerationMode,
  caps: HardwareCapabilitiesReport | null,
  _usingSimulcast: boolean,
): PublishCodecPlan {
  if (mode === 'disabled') {
    return {
      primaryCodec: 'vp8',
      backupCodec: false,
      expectedHardware: false,
      fallbackToSoftware: false,
      notice:
        'Aceleração de hardware desativada nas configurações — usando codificação por software (VP8).',
    };
  }

  const hwCodec = caps?.preferredHardwareCodec ?? null;
  const isSoftwareGpu = caps?.gpu.isSoftwareRenderer ?? false;

  if (!isSoftwareGpu && hwCodec && hwCodec !== 'vp8') {
    return {
      primaryCodec: hwCodec,
      backupCodec: false,
      scalabilityMode: selectScalabilityModeFromDetail(hwCodec, caps),
      expectedHardware: true,
      fallbackToSoftware: false,
      notice: null,
    };
  }

  if (hwCodec === 'vp8' && !isSoftwareGpu) {
    return {
      primaryCodec: 'vp8',
      backupCodec: false,
      expectedHardware: true,
      fallbackToSoftware: false,
      notice: null,
    };
  }

  // Do NOT discard hardware-capable codecs solely because MediaCapabilities returned powerEfficient: false
  if (!isSoftwareGpu && caps) {
    const probeOrder: VideoCodec[] = ['h264', 'vp9', 'av1'];
    const probeCandidate = probeOrder.find((codec) => {
      const d = caps.codecs.find((c) => c.codec === codec);
      return Boolean(d && d.senderSupported && d.encodeSupported !== false);
    });
    if (probeCandidate) {
      return {
        primaryCodec: probeCandidate,
        backupCodec: false,
        scalabilityMode: selectScalabilityModeFromDetail(probeCandidate, caps),
        expectedHardware: false,
        fallbackToSoftware: false,
        notice:
          'Aceleração de hardware sem pré-confirmação definitiva; testando codificador real via WebRTC.',
      };
    }
  }

  // Fallback safely to software VP8 without interrupting or failing
  const reason = isSoftwareGpu
    ? 'Renderizador gráfico por software detectado — usando codificação por software (VP8).'
    : caps?.encodeHardwareSupported === false
      ? 'Codificação por hardware não confirmada pelo navegador — usando codificação por software (VP8) como alternativa.'
      : 'Não foi possível confirmar suporte a hardware antes do envio — iniciando em codificação por software (VP8).';

  return {
    primaryCodec: 'vp8',
    backupCodec: false,
    expectedHardware: false,
    fallbackToSoftware: true,
    notice: reason,
  };
}

export function classifyEncoderImplementation(
  implementation: string | null,
  powerEfficientEncoder?: boolean,
): EncoderExecutionMode {
  const lower = (implementation ?? '').toLowerCase();
  const hwTokens = [
    'mediafoundation',
    'videotoolbox',
    'externalencoder',
    'nvenc',
    'amf',
    'amd',
    'quicksync',
    'qsv',
    'vaapi',
    'v4l2',
    'mediacodec',
    'd3d11',
    'd3d12',
    'hardware',
    'mfvea',
  ];
  const swTokens = [
    'libvpx',
    'openh264',
    'libaom',
    'ffmpeg',
    'software',
    'libx264',
  ];

  // SimulcastEncoderAdapter wraps per-layer names inside parentheses, e.g.
  // "SimulcastEncoderAdapter (MediaFoundationVideoEncodeAccelerator, OpenH264, OpenH264)".
  // Check mixed HW+SW FIRST before trusting powerEfficientEncoder so a partial OpenH264/CPU
  // fallback inside simulcast is never masked as pure hardware encoding.
  if (lower.includes('simulcastencoderadapter')) {
    const hasHw = hwTokens.some((t) => lower.includes(t));
    const hasSw = swTokens.some((t) => lower.includes(t));
    if (hasHw && hasSw) return 'software';
    if (hasHw) return 'hardware';
    if (hasSw) return 'software';
  }

  if (typeof powerEfficientEncoder === 'boolean') {
    return powerEfficientEncoder ? 'hardware' : 'software';
  }
  if (!implementation) return 'unknown';

  if (hwTokens.some((t) => lower.includes(t))) return 'hardware';
  if (swTokens.some((t) => lower.includes(t))) return 'software';
  return 'unknown';
}

/**
 * Identifies NVIDIA GPUs whose NVENC hardware encoder accelerates H.264/HEVC
 * but does NOT have native hardware AV1 or VP9 encoding (Maxwell/Pascal/Turing/Ampere,
 * including RTX 3050 / 30xx / 20xx / GTX 16xx / 10xx). Never assumes NVENC is active —
 * only informs real-stats probing order.
 */
export function isNvidiaH264PrimaryGpu(
  gpu: GpuAdapterInfo | null | undefined,
): boolean {
  if (!gpu || gpu.isSoftwareRenderer || gpu.vendor !== 'NVIDIA') {
    return false;
  }
  const desc = `${gpu.renderer ?? ''} ${gpu.rawVendor ?? ''}`.toLowerCase();
  if (!desc.trim()) return true;
  // RTX 40xx / 50xx (Ada Lovelace / Blackwell) include AV1 hardware encoding
  if (/\b(rtx\s*[45]\d{3}|ada|blackwell)\b/.test(desc)) {
    return false;
  }
  return true;
}

/**
 * Identifies AMD Radeon GPUs supporting AMF / VCN hardware encoding on Windows
 * (including Radeon RX 7600 / RX 7000 / RX 6000 / RX 8000 / RX 9000).
 * Never assumes AMF is active without real WebRTC outbound-rtp confirmation.
 */
export function isAmdAmfGpu(
  gpu: GpuAdapterInfo | null | undefined,
): boolean {
  if (!gpu || gpu.isSoftwareRenderer) return false;
  if (gpu.vendor === 'AMD') return true;
  const desc = `${gpu.renderer ?? ''} ${gpu.rawVendor ?? ''}`.toLowerCase();
  return /\b(amd|radeon|rx\s*\d{3,4})\b/.test(desc);
}

/**
 * Identifies AMD RDNA 3 / VCN 4.0+ GPUs (e.g. Radeon RX 7600, RX 7700/7800/7900,
 * RX 8000/9000) that include native hardware AV1, HEVC (H.265), and H.264 AMF encoders.
 */
export function isAmdRdna3Av1Gpu(
  gpu: GpuAdapterInfo | null | undefined,
): boolean {
  if (!isAmdAmfGpu(gpu)) return false;
  const desc = `${gpu?.renderer ?? ''} ${gpu?.rawVendor ?? ''}`.toLowerCase();
  return /\b(rx\s*[789]\d{3}|rdna\s*[34]|w7\d{3})\b/.test(desc);
}

export type HardwareEncoderVerificationStatus =
  | 'nvidia-nvenc-confirmed'
  | 'amd-amf-confirmed'
  | 'hardware-confirmed'
  | 'mixed-simulcast'
  | 'software-cpu'
  | 'unconfirmed';

export interface HardwareEncoderVerification {
  status: HardwareEncoderVerificationStatus;
  verifiedNvidiaNvenc: boolean;
  verifiedAmdAmf?: boolean;
  label: string;
  notice: string | null;
}

/**
 * Verifies encoder hardware acceleration strictly from measured WebRTC outbound-rtp
 * diagnostics (`encoderImplementation`, `encoderMode`, `codec`). Never claims NVIDIA NVENC
 * or AMD AMF is in use without real hardware encoder confirmation from the active session.
 */
export function evaluateHardwareEncoderVerification(
  gpu: GpuAdapterInfo | null | undefined,
  diagnostics: Pick<
    LiveEncoderDiagnostics,
    'encoderMode' | 'encoderImplementation' | 'codec' | 'encodeTimeMs' | 'encodeFps'
  >,
): HardwareEncoderVerification {
  const impl = (diagnostics.encoderImplementation ?? '').trim();
  const implLower = impl.toLowerCase();
  const codecUpper = (diagnostics.codec ?? '').toUpperCase();
  const isNvidiaGpu = Boolean(gpu && !gpu.isSoftwareRenderer && gpu.vendor === 'NVIDIA');
  const isAmdGpu = isAmdAmfGpu(gpu);

  const hwTokens = [
    'nvenc',
    'mediafoundation',
    'externalencoder',
    'videotoolbox',
    'vaapi',
    'qsv',
    'amf',
    'vda',
    'dxva',
    'mediacodec',
    'hardware',
  ];
  const swTokens = [
    'libvpx',
    'openh264',
    'libaom',
    'software',
    'ffmpeg',
    'x264',
    'dav1d',
  ];

  const hasMixedSimulcast =
    implLower.includes('simulcastencoderadapter') &&
    hwTokens.some((t) => implLower.includes(t)) &&
    swTokens.some((t) => implLower.includes(t));

  if (hasMixedSimulcast) {
    return {
      status: 'mixed-simulcast',
      verifiedNvidiaNvenc: false,
      verifiedAmdAmf: false,
      label: 'Híbrido (HW + CPU nas camadas simulcast)',
      notice:
        'Parte das camadas simulcast caiu para codificação por CPU; a estabilidade será priorizada automaticamente se houver carga.',
    };
  }

  if (diagnostics.encoderMode === 'software') {
    const isAmpereNonH264 =
      isNvidiaH264PrimaryGpu(gpu) &&
      (codecUpper === 'VP9' || codecUpper === 'AV1' || codecUpper === 'VP8');
    const isAmdNonHwCodec =
      isAmdGpu &&
      (codecUpper === 'VP9' || codecUpper === 'VP8' || (codecUpper === 'AV1' && !isAmdRdna3Av1Gpu(gpu)));
    return {
      status: 'software-cpu',
      verifiedNvidiaNvenc: false,
      verifiedAmdAmf: false,
      label: 'Software (CPU)',
      notice: isAmpereNonH264
        ? `Codificando em ${codecUpper} por CPU (esta GPU NVIDIA acelera H.264 em hardware, não ${codecUpper}).`
        : isAmdNonHwCodec
          ? `Codificando em ${codecUpper} por CPU (GPU AMD acelera H.264/HEVC${isAmdRdna3Av1Gpu(gpu) ? '/AV1' : ''} via AMF).`
          : isNvidiaGpu
            ? 'GPU NVIDIA detectada, mas o codificador está rodando por CPU (verifique aceleração de hardware e driver NVIDIA).'
            : isAmdGpu
              ? 'GPU AMD detectada, mas o codificador está rodando por CPU (fallback automático ativo; verifique driver AMD Adrenalin / MediaFoundation).'
              : null,
    };
  }

  if (diagnostics.encoderMode === 'hardware') {
    const hasConfirmedHwImpl =
      implLower.includes('nvenc') ||
      implLower.includes('amf') ||
      implLower.includes('mediafoundation') ||
      implLower.includes('externalencoder') ||
      implLower.includes('vaapi') ||
      implLower.includes('hardware');

    const confirmedNvidia =
      isNvidiaGpu &&
      hasConfirmedHwImpl &&
      (codecUpper === '' ||
        codecUpper === 'H.264' ||
        codecUpper === 'H264' ||
        codecUpper === 'AVC' ||
        codecUpper === 'H.265' ||
        codecUpper === 'H265' ||
        codecUpper === 'HEVC' ||
        !isNvidiaH264PrimaryGpu(gpu));

    if (confirmedNvidia) {
      return {
        status: 'nvidia-nvenc-confirmed',
        verifiedNvidiaNvenc: true,
        verifiedAmdAmf: false,
        label: impl ? `Hardware NVIDIA (${impl})` : 'Hardware NVIDIA (confirmado)',
        notice: null,
      };
    }

    const confirmedAmd =
      isAmdGpu &&
      hasConfirmedHwImpl &&
      (codecUpper === '' ||
        codecUpper === 'H.264' ||
        codecUpper === 'H264' ||
        codecUpper === 'AVC' ||
        codecUpper === 'H.265' ||
        codecUpper === 'H265' ||
        codecUpper === 'HEVC' ||
        (codecUpper === 'AV1' && isAmdRdna3Av1Gpu(gpu)));

    if (confirmedAmd) {
      return {
        status: 'amd-amf-confirmed',
        verifiedNvidiaNvenc: false,
        verifiedAmdAmf: true,
        label: impl ? `Hardware AMD AMF (${impl})` : 'Hardware AMD AMF (confirmado)',
        notice: null,
      };
    }

    return {
      status: 'hardware-confirmed',
      verifiedNvidiaNvenc: false,
      verifiedAmdAmf: false,
      label: impl ? `Hardware (${impl})` : 'Hardware (confirmado)',
      notice: null,
    };
  }

  return {
    status: 'unconfirmed',
    verifiedNvidiaNvenc: false,
    verifiedAmdAmf: false,
    label: 'Aguardando confirmação real via WebRTC',
    notice: null,
  };
}

function parseQualityLimitationDurations(
  raw: unknown,
): QualityLimitationDurations | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const none = typeof r.none === 'number' && Number.isFinite(r.none) ? Math.max(0, r.none) : 0;
  const cpu = typeof r.cpu === 'number' && Number.isFinite(r.cpu) ? Math.max(0, r.cpu) : 0;
  const bandwidth =
    typeof r.bandwidth === 'number' && Number.isFinite(r.bandwidth)
      ? Math.max(0, r.bandwidth)
      : 0;
  const other =
    typeof r.other === 'number' && Number.isFinite(r.other) ? Math.max(0, r.other) : 0;
  if (none === 0 && cpu === 0 && bandwidth === 0 && other === 0) {
    return { none: 0, cpu: 0, bandwidth: 0, other: 0 };
  }
  return {
    none: Number(none.toFixed(3)),
    cpu: Number(cpu.toFixed(3)),
    bandwidth: Number(bandwidth.toFixed(3)),
    other: Number(other.toFixed(3)),
  };
}

/**
 * Classifies the active origin bottleneck objectively across capture, CPU encode,
 * GPU encode, network, or unknown, without relying on any GPU vendor assumptions.
 */
export function classifyOriginBottleneck(params: {
  targetFps: number;
  trackSettingsFps: number | null;
  mediaSourceFps: number | null;
  encodeFps: number | null;
  sentFps: number | null;
  framesEncoded: number | null;
  encodeTimeMs: number | null;
  encoderMode: EncoderExecutionMode;
  qualityLimitationReason: string | null;
  qualityLimitationDurationsDelta: QualityLimitationDurations | null;
  packetLossRate: number | null;
  sourceHeight: number | null;
  txHeight: number | null;
}): OriginBottleneck {
  const {
    targetFps,
    trackSettingsFps,
    mediaSourceFps,
    encodeFps,
    sentFps,
    framesEncoded,
    encodeTimeMs,
    encoderMode,
    qualityLimitationReason,
    qualityLimitationDurationsDelta,
    packetLossRate,
    sourceHeight,
    txHeight,
  } = params;

  const safeTarget = targetFps > 0 ? targetFps : 60;
  const frameBudgetMs = 1000 / safeTarget;
  const dCpu = qualityLimitationDurationsDelta?.cpu ?? 0;
  const dBw = qualityLimitationDurationsDelta?.bandwidth ?? 0;
  const dOther = qualityLimitationDurationsDelta?.other ?? 0;

  // 1. Complete encoder stall while capture track is live/delivering
  if (
    framesEncoded === 0 &&
    ((mediaSourceFps !== null && mediaSourceFps > 0) ||
      (trackSettingsFps !== null && trackSettingsFps > 0))
  ) {
    if (encoderMode === 'hardware') return 'gpu-encode';
    if (encoderMode === 'software') return 'cpu-encode';
    return 'unknown';
  }

  // 2. Network / bandwidth congestion (WebRTC limitation or real loss or send queue lag)
  if (
    qualityLimitationReason === 'bandwidth' ||
    (dBw > 0.25 && dBw >= dCpu && dBw >= dOther) ||
    (packetLossRate !== null && packetLossRate >= 0.03)
  ) {
    return 'network';
  }

  // 3. Encoder CPU/GPU saturation (prefer real mediaSourceFps when present, else trackSettingsFps)
  const effectiveCaptureFps =
    mediaSourceFps !== null && mediaSourceFps > 0
      ? mediaSourceFps
      : trackSettingsFps;

  const encodeLaggingCapture =
    effectiveCaptureFps !== null &&
    effectiveCaptureFps >= 20 &&
    encodeFps !== null &&
    encodeFps < effectiveCaptureFps * 0.85;

  const encodeOverBudget =
    encodeTimeMs !== null && encodeTimeMs > frameBudgetMs * 0.95;

  const softwareSlowOutput =
    encoderMode === 'software' &&
    encodeFps !== null &&
    encodeFps > 0 &&
    encodeFps < safeTarget * 0.85 &&
    (effectiveCaptureFps === null ||
      effectiveCaptureFps >= encodeFps * 1.15 ||
      effectiveCaptureFps >= safeTarget * 0.85);

  const cpuOrOtherLimited =
    qualityLimitationReason === 'cpu' ||
    (dCpu > 0.25 && dCpu >= dBw) ||
    ((qualityLimitationReason === 'other' || dOther > 0.25) && encodeOverBudget);

  if (
    cpuOrOtherLimited ||
    softwareSlowOutput ||
    (encodeOverBudget && encodeLaggingCapture) ||
    (encodeOverBudget &&
      encodeFps !== null &&
      encodeFps > 0 &&
      encodeFps < safeTarget * 0.88)
  ) {
    if (encoderMode === 'hardware') return 'gpu-encode';
    if (encoderMode === 'software') return 'cpu-encode';
    if (qualityLimitationReason === 'cpu' || dCpu > 0.25) return 'cpu-encode';
    return 'unknown';
  }

  // 4. Capture limitation (browser/OS/display delivering below requested target FPS while encoder keeps up)
  const captureUnderTarget =
    effectiveCaptureFps !== null &&
    effectiveCaptureFps > 0 &&
    effectiveCaptureFps < safeTarget * 0.85;

  if (captureUnderTarget && !encodeLaggingCapture) {
    return 'capture';
  }

  // 5. Encoder output below target even when capture was ok (or capture FPS unknown)
  if (encodeFps !== null && encodeFps > 0 && encodeFps < safeTarget * 0.85) {
    if (sentFps !== null && encodeFps >= safeTarget * 0.85 && sentFps < encodeFps * 0.85) {
      return 'network';
    }
    if (encoderMode === 'hardware') return 'gpu-encode';
    if (encoderMode === 'software') return 'cpu-encode';
    return 'unknown';
  }

  // 6. Resolution downscaling on active stream
  if (
    txHeight !== null &&
    txHeight > 0 &&
    sourceHeight !== null &&
    sourceHeight > 0 &&
    txHeight < sourceHeight * 0.9
  ) {
    if (encoderMode === 'hardware') return 'gpu-encode';
    if (encoderMode === 'software') return 'cpu-encode';
    return 'unknown';
  }

  if (
    encodeFps !== null &&
    encodeFps >= safeTarget * 0.85 &&
    (sentFps === null || sentFps >= safeTarget * 0.8)
  ) {
    return 'none';
  }

  return 'unknown';
}

export async function readLiveEncoderDiagnostics(
  localTrack: LocalVideoTrack | null,
  rawVideoTrack: MediaStreamTrack | null,
  prevSnapshot: StatsPrevSnapshot | null,
  targetFps = 60,
): Promise<{
  diagnostics: LiveEncoderDiagnostics;
  nextSnapshot: StatsPrevSnapshot | null;
}> {
  const trackMeta = readVideoTrackCaptureMetadata(rawVideoTrack);
  const trackCaptureW = trackMeta.settingsWidth;
  const trackCaptureH = trackMeta.settingsHeight;
  const trackSettingsFps = trackMeta.settingsFps;

  const sender = localTrack?.sender;
  let senderMaxBitrateBps: number | null = null;
  try {
    const encodings = sender?.getParameters?.()?.encodings;
    const topEnc =
      encodings && encodings.length > 0
        ? (encodings.find((e) => e.rid === 'f') ?? encodings[encodings.length - 1])
        : undefined;
    if (
      topEnc &&
      typeof topEnc.maxBitrate === 'number' &&
      Number.isFinite(topEnc.maxBitrate) &&
      topEnc.maxBitrate > 0
    ) {
      senderMaxBitrateBps = Math.round(topEnc.maxBitrate);
    }
  } catch {
    // Ignore unsupported getParameters
  }

  const buildEmptyDiagnostics = (): LiveEncoderDiagnostics => ({
    encoderMode: 'unknown',
    codec: null,
    sourceWidth: trackCaptureW,
    sourceHeight: trackCaptureH,
    captureFps: trackSettingsFps,
    trackSettingsFps,
    trackCapabilitiesMinFps: trackMeta.capabilitiesMinFps,
    trackCapabilitiesMaxFps: trackMeta.capabilitiesMaxFps,
    trackConstraintsMaxFps: trackMeta.constraintsMaxFps,
    mediaSourceFps: null,
    encodeFps: null,
    sentFps: null,
    txWidth: null,
    txHeight: null,
    bitrateBps: null,
    senderMaxBitrateBps,
    framesDropped: null,
    framesEncoded: null,
    encodeTimeMs: null,
    packetLossRate: null,
    jitterMs: null,
    rttMs: null,
    availableOutgoingBitrate: null,
    encoderImplementation: null,
    qualityLimitationReason: null,
    qualityLimitationDurations: null,
    qualityLimitationDurationsDelta: null,
    bottleneck: 'unknown',
    activeLayersCount: null,
    activeLayerRids: [],
  });

  if (!sender || typeof sender.getStats !== 'function') {
    return {
      diagnostics: buildEmptyDiagnostics(),
      nextSnapshot: prevSnapshot,
    };
  }

  const report = await sender.getStats();

  const codecsById = new Map<string, { mimeType?: string }>();
  const mediaSourcesById = new Map<
    string,
    { width?: number; height?: number; framesPerSecond?: number }
  >();
  const remoteInboundsById = new Map<
    string,
    { packetsLost?: number; jitter?: number; roundTripTime?: number }
  >();
  let transportSelectedPairId: string | null = null;
  const candidatePairs = new Map<
    string,
    {
      id: string;
      nominated?: boolean;
      state?: string;
      availableOutgoingBitrate?: number;
    }
  >();
  const outbounds: Array<
    RTCOutboundRtpStreamStats & {
      encoderImplementation?: string;
      powerEfficientEncoder?: boolean;
      framesEncoded?: number;
      framesSent?: number;
      framesDropped?: number;
      totalEncodeTime?: number;
      totalPacketSendDelay?: number;
      keyFramesEncoded?: number;
      qpSum?: number;
      packetsSent?: number;
      remoteId?: string;
      mediaSourceId?: string;
      qualityLimitationReason?: string;
      qualityLimitationDurations?: Record<string, number>;
      rid?: string;
      active?: boolean;
    }
  > = [];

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
        availableOutgoingBitrate?: number;
      };
      if (cp.nominated || cp.state === 'succeeded') {
        candidatePairs.set(cp.id, cp);
      }
    } else if (stat.type === 'media-source') {
      const ms = stat as unknown as {
        id: string;
        kind?: string;
        width?: number;
        height?: number;
        framesPerSecond?: number;
      };
      if (!ms.kind || ms.kind === 'video') {
        mediaSourcesById.set(ms.id, ms);
      }
    } else if (stat.type === 'remote-inbound-rtp') {
      const ri = stat as unknown as {
        id: string;
        kind?: string;
        packetsLost?: number;
        jitter?: number;
        roundTripTime?: number;
      };
      if (!ri.kind || ri.kind === 'video') {
        remoteInboundsById.set(ri.id, ri);
      }
    } else if (stat.type === 'outbound-rtp') {
      const ob = stat as unknown as RTCOutboundRtpStreamStats & {
        kind?: string;
        mediaType?: string;
        encoderImplementation?: string;
        powerEfficientEncoder?: boolean;
        framesEncoded?: number;
        framesSent?: number;
        framesDropped?: number;
        totalEncodeTime?: number;
        totalPacketSendDelay?: number;
        keyFramesEncoded?: number;
        qpSum?: number;
        packetsSent?: number;
        remoteId?: string;
        mediaSourceId?: string;
        qualityLimitationReason?: string;
        qualityLimitationDurations?: Record<string, number>;
        rid?: string;
        active?: boolean;
      };
      if (ob.kind === 'video' || ob.mediaType === 'video') {
        outbounds.push(ob);
      }
    }
  });

  if (outbounds.length === 0) {
    return {
      diagnostics: buildEmptyDiagnostics(),
      nextSnapshot: prevSnapshot,
    };
  }

  // Pick the highest-resolution active outbound video stream for encoder metrics
  const sorted = [...outbounds].sort((a, b) => {
    const aActive =
      a.active !== false && ((a.bytesSent ?? 0) > 0 || (a.framesEncoded ?? 0) > 0)
        ? 1
        : 0;
    const bActive =
      b.active !== false && ((b.bytesSent ?? 0) > 0 || (b.framesEncoded ?? 0) > 0)
        ? 1
        : 0;
    if (bActive !== aActive) return bActive - aActive;
    const hDiff = (b.frameHeight ?? 0) - (a.frameHeight ?? 0);
    if (hDiff !== 0) return hDiff;
    return (b.framesPerSecond ?? 0) - (a.framesPerSecond ?? 0);
  });

  const primary = sorted[0];
  const codecInfo = primary.codecId ? codecsById.get(primary.codecId) : undefined;
  const codecLabel = codecInfo?.mimeType
    ? normalizeMimeToCodecLabel(codecInfo.mimeType) || codecInfo.mimeType
    : null;

  const msInfo = primary.mediaSourceId
    ? mediaSourcesById.get(primary.mediaSourceId)
    : mediaSourcesById.values().next().value;
  const sourceWidth =
    typeof msInfo?.width === 'number' && msInfo.width > 0
      ? Math.round(msInfo.width)
      : trackCaptureW;
  const sourceHeight =
    typeof msInfo?.height === 'number' && msInfo.height > 0
      ? Math.round(msInfo.height)
      : trackCaptureH;
  const mediaSourceFps =
    typeof msInfo?.framesPerSecond === 'number' && msInfo.framesPerSecond >= 0
      ? Math.round(msInfo.framesPerSecond)
      : null;
  // Preserve backward-compatible captureFps while exposing separated trackSettingsFps & mediaSourceFps
  const captureFps =
    mediaSourceFps !== null && mediaSourceFps > 0
      ? mediaSourceFps
      : trackSettingsFps;

  // Aggregate bytesSent, packetsSent & remote-inbound losses across active layers
  const totalBytesSent = outbounds.reduce(
    (sum, item) => sum + (typeof item.bytesSent === 'number' ? item.bytesSent : 0),
    0,
  );
  const totalPacketsSent = outbounds.reduce(
    (sum, item) => sum + (typeof item.packetsSent === 'number' ? item.packetsSent : 0),
    0,
  );

  let totalPacketsLost = 0;
  let hasRemoteInbound = false;
  let maxJitterSec: number | null = null;
  let maxRttSec: number | null = null;

  for (const ob of outbounds) {
    if (ob.remoteId) {
      const ri = remoteInboundsById.get(ob.remoteId);
      if (ri) {
        hasRemoteInbound = true;
        totalPacketsLost += Math.max(0, ri.packetsLost ?? 0);
        if (typeof ri.jitter === 'number') {
          maxJitterSec =
            maxJitterSec === null ? ri.jitter : Math.max(maxJitterSec, ri.jitter);
        }
        if (typeof ri.roundTripTime === 'number') {
          maxRttSec =
            maxRttSec === null
              ? ri.roundTripTime
              : Math.max(maxRttSec, ri.roundTripTime);
        }
      }
    }
  }

  // Sum framesDropped only if the browser provides it numerically
  const droppedEntries = outbounds.filter(
    (item) => typeof item.framesDropped === 'number',
  );
  const framesDropped =
    droppedEntries.length > 0
      ? droppedEntries.reduce((sum, item) => sum + (item.framesDropped || 0), 0)
      : null;

  const framesEncoded =
    typeof primary.framesEncoded === 'number' ? primary.framesEncoded : null;
  const framesSent =
    typeof primary.framesSent === 'number' ? primary.framesSent : null;
  const totalEncodeTime =
    typeof primary.totalEncodeTime === 'number' && primary.totalEncodeTime >= 0
      ? primary.totalEncodeTime
      : null;
  const qpSum =
    typeof primary.qpSum === 'number' && primary.qpSum >= 0
      ? primary.qpSum
      : null;
  const qualityLimitationDurations = parseQualityLimitationDurations(
    primary.qualityLimitationDurations,
  );

  let bitrateBps: number | null = null;
  let encodeFps: number | null =
    typeof primary.framesPerSecond === 'number' && primary.framesPerSecond > 0
      ? Math.round(primary.framesPerSecond)
      : null;
  let sentFps: number | null = null;
  let encodeTimeMs: number | null = null;
  let packetSendDelayMs: number | null = null;
  let qpDelta: number | null = null;
  let framesEncodedDelta: number | null = null;
  let packetLossRate: number | null = null;
  let qualityLimitationDurationsDelta: QualityLimitationDurations | null = null;
  const totalPacketSendDelay =
    typeof primary.totalPacketSendDelay === 'number' &&
    Number.isFinite(primary.totalPacketSendDelay)
      ? primary.totalPacketSendDelay
      : null;
  const keyFramesEncoded =
    typeof primary.keyFramesEncoded === 'number' &&
    Number.isFinite(primary.keyFramesEncoded)
      ? primary.keyFramesEncoded
      : null;

  if (prevSnapshot && primary.timestamp > prevSnapshot.timestamp) {
    const dtSec = (primary.timestamp - prevSnapshot.timestamp) / 1000;
    if (dtSec > 0.2) {
      if (totalBytesSent >= prevSnapshot.bytesSent) {
        bitrateBps = Math.round(
          ((totalBytesSent - prevSnapshot.bytesSent) * 8) / dtSec,
        );
      }
      if (
        totalPacketSendDelay !== null &&
        typeof prevSnapshot.totalPacketSendDelay === 'number' &&
        totalPacketSendDelay >= prevSnapshot.totalPacketSendDelay
      ) {
        const dPkts = Math.max(0, totalPacketsSent - prevSnapshot.packetsSent);
        if (dPkts > 0) {
          packetSendDelayMs = Number(
            (((totalPacketSendDelay - prevSnapshot.totalPacketSendDelay) / dPkts) * 1000).toFixed(1),
          );
        }
      }
      if (
        framesEncoded !== null &&
        prevSnapshot.framesEncoded !== null &&
        framesEncoded >= prevSnapshot.framesEncoded
      ) {
        const dEncoded = framesEncoded - prevSnapshot.framesEncoded;
        framesEncodedDelta = dEncoded;
        encodeFps = Math.round(dEncoded / dtSec);
        if (
          dEncoded > 0 &&
          totalEncodeTime !== null &&
          prevSnapshot.totalEncodeTime !== null &&
          totalEncodeTime >= prevSnapshot.totalEncodeTime
        ) {
          encodeTimeMs = Number(
            (((totalEncodeTime - prevSnapshot.totalEncodeTime) / dEncoded) * 1000).toFixed(1),
          );
        }
        if (
          dEncoded > 0 &&
          qpSum !== null &&
          typeof prevSnapshot.qpSum === 'number' &&
          qpSum >= prevSnapshot.qpSum
        ) {
          qpDelta = qpSum - prevSnapshot.qpSum;
        }
      }
      if (
        framesSent !== null &&
        prevSnapshot.framesSent !== null &&
        framesSent >= prevSnapshot.framesSent
      ) {
        sentFps = Math.round((framesSent - prevSnapshot.framesSent) / dtSec);
      }
      if (hasRemoteInbound && prevSnapshot.hasRemoteInbound) {
        const dSent = Math.max(0, totalPacketsSent - prevSnapshot.packetsSent);
        const dLost = Math.max(0, totalPacketsLost - prevSnapshot.packetsLost);
        if (dSent + dLost > 0) {
          packetLossRate = dLost / (dSent + dLost);
        }
      }
      if (
        qualityLimitationDurations &&
        prevSnapshot.qualityLimitationDurations
      ) {
        qualityLimitationDurationsDelta = {
          none: Number(
            Math.max(
              0,
              qualityLimitationDurations.none -
                prevSnapshot.qualityLimitationDurations.none,
            ).toFixed(3),
          ),
          cpu: Number(
            Math.max(
              0,
              qualityLimitationDurations.cpu -
                prevSnapshot.qualityLimitationDurations.cpu,
            ).toFixed(3),
          ),
          bandwidth: Number(
            Math.max(
              0,
              qualityLimitationDurations.bandwidth -
                prevSnapshot.qualityLimitationDurations.bandwidth,
            ).toFixed(3),
          ),
          other: Number(
            Math.max(
              0,
              qualityLimitationDurations.other -
                prevSnapshot.qualityLimitationDurations.other,
            ).toFixed(3),
          ),
        };
      }
    }
  }

  const encoderImplementation =
    typeof primary.encoderImplementation === 'string' &&
    primary.encoderImplementation.trim().length > 0
      ? primary.encoderImplementation.trim()
      : null;

  const encoderMode = classifyEncoderImplementation(
    encoderImplementation,
    primary.powerEfficientEncoder,
  );

  const txWidth =
    typeof primary.frameWidth === 'number' && primary.frameWidth > 0
      ? primary.frameWidth
      : null;
  const txHeight =
    typeof primary.frameHeight === 'number' && primary.frameHeight > 0
      ? primary.frameHeight
      : null;

  const activeOutbounds = outbounds.filter(
    (item) =>
      item.active !== false &&
      ((item.bytesSent ?? 0) > 0 || (item.framesEncoded ?? 0) > 0),
  );
  const activeLayerRids = activeOutbounds
    .map((item) => item.rid)
    .filter((rid): rid is string => typeof rid === 'string' && rid.length > 0);

  const anyLimitation =
    (primary.qualityLimitationReason &&
    primary.qualityLimitationReason !== 'none'
      ? primary.qualityLimitationReason
      : null) ??
    activeOutbounds.find(
      (o) =>
        o.qualityLimitationReason && o.qualityLimitationReason !== 'none',
    )?.qualityLimitationReason ??
    null;

  const bottleneck = classifyOriginBottleneck({
    targetFps,
    trackSettingsFps,
    mediaSourceFps,
    encodeFps,
    sentFps,
    framesEncoded,
    encodeTimeMs,
    encoderMode,
    qualityLimitationReason: anyLimitation,
    qualityLimitationDurationsDelta,
    packetLossRate,
    sourceHeight,
    txHeight,
  });

  let availableOutgoingBitrate: number | null = null;
  const selectedPair =
    (transportSelectedPairId && candidatePairs.get(transportSelectedPairId)) ||
    Array.from(candidatePairs.values()).find(
      (cp) =>
        typeof cp.availableOutgoingBitrate === 'number' &&
        Number.isFinite(cp.availableOutgoingBitrate),
    );
  if (
    selectedPair &&
    typeof selectedPair.availableOutgoingBitrate === 'number' &&
    Number.isFinite(selectedPair.availableOutgoingBitrate) &&
    selectedPair.availableOutgoingBitrate >= 0
  ) {
    availableOutgoingBitrate = Math.round(selectedPair.availableOutgoingBitrate);
  }

  return {
    diagnostics: {
      encoderMode,
      codec: codecLabel,
      sourceWidth,
      sourceHeight,
      captureFps,
      trackSettingsFps,
      trackCapabilitiesMinFps: trackMeta.capabilitiesMinFps,
      trackCapabilitiesMaxFps: trackMeta.capabilitiesMaxFps,
      trackConstraintsMaxFps: trackMeta.constraintsMaxFps,
      mediaSourceFps,
      encodeFps,
      sentFps,
      txWidth,
      txHeight,
      bitrateBps,
      senderMaxBitrateBps,
      framesDropped,
      framesEncoded,
      encodeTimeMs,
      packetLossRate,
      jitterMs: maxJitterSec !== null ? Math.round(maxJitterSec * 1000) : null,
      rttMs: maxRttSec !== null ? Math.round(maxRttSec * 1000) : null,
      availableOutgoingBitrate,
      encoderImplementation,
      qualityLimitationReason: anyLimitation,
      qualityLimitationDurations,
      qualityLimitationDurationsDelta,
      bottleneck,
      activeLayersCount: activeOutbounds.length,
      activeLayerRids,
      qpDelta,
      framesEncodedDelta,
      packetSendDelayMs,
      keyFramesEncoded,
      powerEfficientEncoder:
        typeof primary.powerEfficientEncoder === 'boolean'
          ? primary.powerEfficientEncoder
          : null,
    },
    nextSnapshot: {
      bytesSent: totalBytesSent,
      framesEncoded,
      framesSent,
      totalEncodeTime,
      totalPacketSendDelay,
      qpSum,
      packetsSent: totalPacketsSent,
      packetsLost: totalPacketsLost,
      hasRemoteInbound,
      qualityLimitationDurations,
      timestamp: primary.timestamp,
    },
  };
}
