import type {
  CodecCapabilityDetail,
  GpuAdapterInfo,
  GpuVendor,
  HardwareCapabilitiesReport,
} from '../hardwareAcceleration';
import type { StreamFps, StreamQuality, SupportedVideoCodec } from '../../shared/types';
import { QUALITY_PRESETS } from '../../shared/types';

export type HardwareEncoderFamily =
  | 'nvidia-nvenc'
  | 'amd-amf-vcn'
  | 'intel-quicksync'
  | 'apple-videotoolbox'
  | 'generic-hardware'
  | 'cpu-software'
  | 'unknown';

export type GpuTierEstimate = 'high' | 'mid' | 'entry' | 'integrated' | 'software' | 'unknown';

export interface DetectedGpuAdapter {
  vendor: GpuVendor;
  renderer: string | null;
  architecture: string | null;
  rawVendor: string | null;
  isSoftwareRenderer: boolean;
  isIntegrated: boolean;
  powerPreference: 'high-performance' | 'low-power' | 'default';
  source: 'webgpu' | 'webgl' | 'none';
  encoderFamily: HardwareEncoderFamily;
  tier: GpuTierEstimate;
  supportsAv1HardwareEncodeHint: boolean;
}

export interface SystemEnvironmentInfo {
  cpuLogicalCores: number | null;
  deviceMemoryGb: number | null;
  screenWidth: number | null;
  screenHeight: number | null;
  devicePixelRatio: number | null;
  platform: 'windows' | 'macos' | 'linux' | 'chromeos' | 'other' | 'unknown';
  browserFamily: 'chromium' | 'firefox' | 'safari' | 'unknown';
  isSecureContext: boolean | null;
  hasWebGpu: boolean;
  hasMediaCapabilities: boolean;
  hasWebCodecs: boolean;
  hasHybridMultiGpu: boolean;
}

export interface CodecProfileSupportEntry {
  codec: SupportedVideoCodec;
  quality: Exclude<StreamQuality, '480p'>;
  fps: StreamFps;
  encodeSupported: boolean | null;
  encodePowerEfficient: boolean | null;
  encodeSmooth: boolean | null;
  decodeSupported: boolean | null;
  decodePowerEfficient: boolean | null;
  decodeSmooth: boolean | null;
}

export interface BlackHardwareProfile {
  detectedAt: number;
  environment: SystemEnvironmentInfo;
  primaryGpu: DetectedGpuAdapter;
  secondaryGpus: DetectedGpuAdapter[];
  availableSenderCodecs: SupportedVideoCodec[];
  availableReceiverCodecs: SupportedVideoCodec[];
  codecReports: CodecCapabilityDetail[];
  capabilityMatrix: CodecProfileSupportEntry[];
  encodeHardwareDetected: boolean;
  decodeHardwareDetected: boolean;
  /** Note: detection hints capability only; real usage is only confirmed via WebRTC getStats() */
  maxRecommendedQualityHint: StreamQuality;
  maxRecommendedFpsHint: StreamFps;
  environmentLimitations: string[];
}

const MATRIX_QUALITIES: Array<Exclude<StreamQuality, '480p'>> = ['720p', '1080p', '1440p'];
const MATRIX_FPS: StreamFps[] = [30, 60, 90, 120];
const MATRIX_CODECS: SupportedVideoCodec[] = ['h264', 'vp9', 'av1', 'vp8'];

const CODEC_MIME_PROBES: Record<SupportedVideoCodec, string> = {
  h264: 'video/mp4; codecs="avc1.640032"',
  h265: 'video/mp4; codecs="hvc1.1.6.L120.B0"',
  vp9: 'video/webm; codecs="vp09.00.41.08"',
  av1: 'video/mp4; codecs="av01.0.08M.08"',
  vp8: 'video/webm; codecs="vp8"',
};

const CODEC_WEBRTC_MIME: Record<SupportedVideoCodec, string> = {
  h264: 'video/H264',
  h265: 'video/H265',
  vp9: 'video/VP9',
  av1: 'video/AV1',
  vp8: 'video/VP8',
};

export function inferHardwareEncoderFamily(
  vendor: GpuVendor,
  isSoftwareRenderer: boolean,
): HardwareEncoderFamily {
  if (isSoftwareRenderer) return 'cpu-software';
  switch (vendor) {
    case 'NVIDIA':
      return 'nvidia-nvenc';
    case 'AMD':
      return 'amd-amf-vcn';
    case 'Intel':
      return 'intel-quicksync';
    case 'Apple':
      return 'apple-videotoolbox';
    default:
      return 'unknown';
  }
}

export function isIntegratedGpuRenderer(vendor: GpuVendor, renderer: string | null): boolean {
  const r = (renderer || '').toLowerCase();
  if (!r) return false;
  if (vendor === 'Intel') {
    // Intel Arc discrete GPUs (A380, A580, A750, A770, B570, B580) are discrete
    if (/\barc\b/.test(r) && /\b[ab]\d{3}\b/.test(r)) return false;
    return true;
  }
  if (vendor === 'Apple') return true; // Unified memory SoC with dedicated Media Engine
  if (vendor === 'AMD') {
    if (
      /radeon\(tm\)\s*graphics\b/i.test(r) ||
      /\bvega\s*(3|6|7|8|9|10|11)\b/i.test(r) ||
      /\bradeon\s*(610m|660m|680m|740m|760m|780m|880m|890m)\b/i.test(r)
    ) {
      return true;
    }
    return false;
  }
  return false;
}

export function supportsAv1HardwareEncodeByAdapter(
  vendor: GpuVendor,
  renderer: string | null,
  isSoftwareRenderer: boolean,
): boolean {
  if (isSoftwareRenderer || !renderer) return false;
  const r = renderer.toLowerCase();
  if (vendor === 'NVIDIA') {
    // Ada Lovelace (RTX 40xx) and Blackwell (RTX 50xx) include dual/single AV1 NVENC
    return /\brtx\s*(40\d{2}|50\d{2})\b/.test(r) || /\bl40?s?\b/.test(r);
  }
  if (vendor === 'AMD') {
    // RDNA 3 (RX 7000) and RDNA 4 (RX 9000) include VCN 4+ AV1 encode
    return /\brx\s*(7\d{3}|9\d{3})\b/.test(r) || /\bradeon\s*(780m|880m|890m)\b/.test(r);
  }
  if (vendor === 'Intel') {
    // Intel Arc Alchemist/Battlemage & Core Ultra (Meteor Lake / Lunar Lake / Arrow Lake)
    return /\barc\b/.test(r);
  }
  if (vendor === 'Apple') {
    // M3/M4+ have AV1 decode; hardware AV1 encode is still generally absent in WebRTC
    return false;
  }
  return false;
}

export function estimateGpuTier(
  vendor: GpuVendor,
  renderer: string | null,
  isSoftwareRenderer: boolean,
  isIntegrated: boolean,
): GpuTierEstimate {
  if (isSoftwareRenderer) return 'software';
  if (!renderer) return vendor ? (isIntegrated ? 'integrated' : 'unknown') : 'unknown';
  const r = renderer.toLowerCase();

  if (vendor === 'NVIDIA') {
    if (/\brtx\s*(40[789]0|50[789]0|30[89]0|4060\s*ti|3070)/.test(r)) return 'high';
    if (/\brtx\s*(20\d{2}|30[567]0|40[56]0|50[56]0)|gtx\s*16[56]\d/.test(r)) return 'mid';
    return 'entry';
  }
  if (vendor === 'AMD') {
    if (/\brx\s*(6[89]00|7[789]00|90[789]0)/.test(r)) return 'high';
    if (/\brx\s*(5[67]00|6[67]00|7600|9060)/.test(r)) return 'mid';
    return isIntegrated ? 'integrated' : 'entry';
  }
  if (vendor === 'Intel') {
    if (/\barc\s*[ab][57]\d{2}/.test(r)) return 'mid';
    if (/\barc\b|\biris\s*xe\b/.test(r)) return 'integrated';
    return 'integrated';
  }
  if (vendor === 'Apple') {
    if (/\bm[2345]\s*(max|ultra|pro)\b/.test(r)) return 'high';
    if (/\bm[12345]\b/.test(r)) return 'mid';
    return 'integrated';
  }
  return isIntegrated ? 'integrated' : 'unknown';
}

export function classifyGpuAdapterFromInfo(
  gpu: GpuAdapterInfo,
  powerPreference: 'high-performance' | 'low-power' | 'default' = 'default',
  architecture: string | null = null,
): DetectedGpuAdapter {
  const isIntegrated = isIntegratedGpuRenderer(gpu.vendor, gpu.renderer);
  return {
    vendor: gpu.vendor,
    renderer: gpu.renderer,
    architecture,
    rawVendor: gpu.rawVendor,
    isSoftwareRenderer: gpu.isSoftwareRenderer,
    isIntegrated,
    powerPreference,
    source: gpu.source,
    encoderFamily: inferHardwareEncoderFamily(gpu.vendor, gpu.isSoftwareRenderer),
    tier: estimateGpuTier(gpu.vendor, gpu.renderer, gpu.isSoftwareRenderer, isIntegrated),
    supportsAv1HardwareEncodeHint: supportsAv1HardwareEncodeByAdapter(
      gpu.vendor,
      gpu.renderer,
      gpu.isSoftwareRenderer,
    ),
  };
}

function normalizeVendorString(raw: string | null): GpuVendor {
  if (!raw) return null;
  const s = raw.toLowerCase();
  if (s.includes('nvidia') || s.includes('geforce') || s.includes('rtx') || s.includes('gtx')) {
    return 'NVIDIA';
  }
  if (s.includes('amd') || s.includes('radeon') || s.includes('ati')) {
    return 'AMD';
  }
  if (s.includes('intel') || s.includes('iris') || s.includes('uhd') || s.includes('arc')) {
    return 'Intel';
  }
  if (s.includes('apple')) {
    return 'Apple';
  }
  return null;
}

function isSoftwareString(text: string): boolean {
  const s = text.toLowerCase();
  return (
    s.includes('swiftshader') ||
    s.includes('llvmpipe') ||
    s.includes('software') ||
    s.includes('microsoft basic render') ||
    s.includes('warp') ||
    s.includes('softpipe')
  );
}

interface WebGpuAdapterLike {
  info?: {
    vendor?: string;
    architecture?: string;
    device?: string;
    description?: string;
  };
  requestAdapterInfo?: () => Promise<{
    vendor?: string;
    architecture?: string;
    device?: string;
    description?: string;
  }>;
  isFallbackAdapter?: boolean;
}

async function probeWebGpuAdapterByPreference(
  powerPreference: 'high-performance' | 'low-power',
): Promise<DetectedGpuAdapter | null> {
  if (typeof navigator === 'undefined') return null;
  const gpuApi = (
    navigator as unknown as {
      gpu?: {
        requestAdapter?: (opts?: {
          powerPreference?: 'high-performance' | 'low-power';
        }) => Promise<WebGpuAdapterLike | null>;
      };
    }
  ).gpu;
  if (!gpuApi?.requestAdapter) return null;

  try {
    const adapter = (await gpuApi.requestAdapter({
      powerPreference,
    })) as WebGpuAdapterLike | null;
    if (!adapter) return null;
    const info =
      adapter.info ??
      (typeof adapter.requestAdapterInfo === 'function'
        ? await adapter.requestAdapterInfo().catch(() => null)
        : null);
    const rawVendor = info?.vendor ?? null;
    const description = info?.description || info?.device || info?.architecture || null;
    const combined = `${rawVendor ?? ''} ${description ?? ''}`.trim();
    const vendor = normalizeVendorString(combined || null);
    const isSoftware =
      Boolean(adapter.isFallbackAdapter) || (combined ? isSoftwareString(combined) : false);
    const gpuInfo: GpuAdapterInfo = {
      vendor,
      renderer: description,
      rawVendor,
      isSoftwareRenderer: isSoftware,
      source: 'webgpu',
    };
    return classifyGpuAdapterFromInfo(gpuInfo, powerPreference, info?.architecture ?? null);
  } catch {
    return null;
  }
}

export function detectSystemEnvironment(): SystemEnvironmentInfo {
  const hasNav = typeof navigator !== 'undefined';
  const hasWin = typeof window !== 'undefined';
  const ua = hasNav ? navigator.userAgent || '' : '';

  const cpuLogicalCores =
    hasNav &&
    typeof navigator.hardwareConcurrency === 'number' &&
    Number.isFinite(navigator.hardwareConcurrency) &&
    navigator.hardwareConcurrency > 0
      ? Math.round(navigator.hardwareConcurrency)
      : null;

  const rawMem = hasNav
    ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
    : undefined;
  const deviceMemoryGb =
    typeof rawMem === 'number' && Number.isFinite(rawMem) && rawMem > 0 ? rawMem : null;

  const screenWidth =
    hasWin && typeof window.screen?.width === 'number' && window.screen.width > 0
      ? Math.round(window.screen.width)
      : null;
  const screenHeight =
    hasWin && typeof window.screen?.height === 'number' && window.screen.height > 0
      ? Math.round(window.screen.height)
      : null;
  const devicePixelRatio =
    hasWin &&
    typeof window.devicePixelRatio === 'number' &&
    Number.isFinite(window.devicePixelRatio) &&
    window.devicePixelRatio > 0
      ? Number(window.devicePixelRatio.toFixed(2))
      : null;

  let platform: SystemEnvironmentInfo['platform'] = 'unknown';
  if (/windows/i.test(ua)) platform = 'windows';
  else if (/mac os x|macintosh/i.test(ua)) platform = 'macos';
  else if (/cros/i.test(ua)) platform = 'chromeos';
  else if (/linux/i.test(ua)) platform = 'linux';
  else if (ua) platform = 'other';

  let browserFamily: SystemEnvironmentInfo['browserFamily'] = 'unknown';
  if (/firefox/i.test(ua)) browserFamily = 'firefox';
  else if (/chrome|chromium|edg|opr|brave/i.test(ua)) browserFamily = 'chromium';
  else if (/safari/i.test(ua)) browserFamily = 'safari';

  const isSecureContext =
    hasWin && typeof window.isSecureContext === 'boolean' ? window.isSecureContext : null;

  const hasWebGpu = Boolean(
    hasNav && typeof (navigator as Navigator & { gpu?: unknown }).gpu === 'object',
  );
  const hasMediaCapabilities = Boolean(
    hasNav && typeof navigator.mediaCapabilities !== 'undefined',
  );
  const hasWebCodecs = typeof (globalThis as Record<string, unknown>).VideoEncoder === 'function';

  return {
    cpuLogicalCores,
    deviceMemoryGb,
    screenWidth,
    screenHeight,
    devicePixelRatio,
    platform,
    browserFamily,
    isSecureContext,
    hasWebGpu,
    hasMediaCapabilities,
    hasWebCodecs,
    hasHybridMultiGpu: false,
  };
}

function getAvailableCodecsFromCapabilities(kind: 'sender' | 'receiver'): SupportedVideoCodec[] {
  const api =
    kind === 'sender'
      ? typeof RTCRtpSender !== 'undefined'
        ? RTCRtpSender
        : null
      : typeof RTCRtpReceiver !== 'undefined'
        ? RTCRtpReceiver
        : null;
  if (!api || typeof api.getCapabilities !== 'function') return [];
  try {
    const caps = api.getCapabilities('video');
    const mimes = new Set((caps?.codecs ?? []).map((c) => c.mimeType.toLowerCase()));
    const result: SupportedVideoCodec[] = [];
    for (const codec of MATRIX_CODECS) {
      if (mimes.has(CODEC_WEBRTC_MIME[codec].toLowerCase())) {
        result.push(codec);
      }
    }
    return result;
  } catch {
    return [];
  }
}

async function probeCodecMatrixEntry(
  codec: SupportedVideoCodec,
  quality: Exclude<StreamQuality, '480p'>,
  fps: StreamFps,
  senderSupported: boolean,
  receiverSupported: boolean,
): Promise<CodecProfileSupportEntry> {
  const preset = QUALITY_PRESETS[quality];
  const bitrate =
    fps === 120
      ? preset.bitrate120
      : fps === 90
        ? preset.bitrate90
        : fps === 60
          ? preset.bitrate60
          : preset.bitrate30;

  const entry: CodecProfileSupportEntry = {
    codec,
    quality,
    fps,
    encodeSupported: null,
    encodePowerEfficient: null,
    encodeSmooth: null,
    decodeSupported: null,
    decodePowerEfficient: null,
    decodeSmooth: null,
  };

  if (typeof navigator === 'undefined' || !navigator.mediaCapabilities) {
    return entry;
  }

  const mc = navigator.mediaCapabilities;

  if (senderSupported && typeof mc.encodingInfo === 'function') {
    try {
      const res = await mc.encodingInfo({
        type: 'webrtc',
        video: {
          contentType: CODEC_WEBRTC_MIME[codec],
          width: preset.width,
          height: preset.height,
          bitrate,
          framerate: fps,
        },
      });
      entry.encodeSupported = Boolean(res.supported);
      entry.encodePowerEfficient = Boolean(res.powerEfficient);
      entry.encodeSmooth = Boolean(res.smooth);
    } catch {
      // Leave null when browser refuses specific combination
    }
  }

  if (receiverSupported && typeof mc.decodingInfo === 'function') {
    try {
      const res = await mc.decodingInfo({
        type: 'webrtc',
        video: {
          contentType: CODEC_WEBRTC_MIME[codec],
          width: preset.width,
          height: preset.height,
          bitrate,
          framerate: fps,
        },
      });
      entry.decodeSupported = Boolean(res.supported);
      entry.decodePowerEfficient = Boolean(res.powerEfficient);
      entry.decodeSmooth = Boolean(res.smooth);
    } catch {
      try {
        const res = await mc.decodingInfo({
          type: 'media-source',
          video: {
            contentType: CODEC_MIME_PROBES[codec],
            width: preset.width,
            height: preset.height,
            bitrate,
            framerate: fps,
          },
        });
        entry.decodeSupported = Boolean(res.supported);
        entry.decodePowerEfficient = Boolean(res.powerEfficient);
        entry.decodeSmooth = Boolean(res.smooth);
      } catch {
        // Leave null
      }
    }
  }

  return entry;
}

export function deriveRecommendedCeilingHint(params: {
  primaryGpu: DetectedGpuAdapter;
  environment: SystemEnvironmentInfo;
  encodeHardwareDetected: boolean;
  capabilityMatrix: CodecProfileSupportEntry[];
}): { quality: StreamQuality; fps: StreamFps; limitations: string[] } {
  const { primaryGpu, environment, encodeHardwareDetected, capabilityMatrix } = params;
  const limitations: string[] = [];

  if (primaryGpu.isSoftwareRenderer) {
    limitations.push('Renderer WebGL/WebGPU em software detectado; codificação em CPU será usada.');
  }
  if (environment.hasHybridMultiGpu) {
    limitations.push(
      'Sistema com múltiplas GPUs (híbrido) detectado; o navegador pode alternar entre GPU integrada e dedicada.',
    );
  }
  if (environment.cpuLogicalCores !== null && environment.cpuLogicalCores <= 4) {
    limitations.push(
      `CPU com ${environment.cpuLogicalCores} threads lógicos detectada; alta carga em software pode limitar 1080p/2K acima de 60 FPS.`,
    );
  }
  if (environment.deviceMemoryGb !== null && environment.deviceMemoryGb <= 4) {
    limitations.push(
      `Memória aproximada de ${environment.deviceMemoryGb} GB reportada pelo navegador.`,
    );
  }
  if (environment.browserFamily === 'firefox') {
    limitations.push(
      'Firefox pode limitar alguns perfis de hardware WebRTC/MediaCapabilities em relação a navegadores Chromium.',
    );
  }

  const has1440Hw = capabilityMatrix.some(
    (e) =>
      e.quality === '1440p' &&
      e.fps >= 60 &&
      e.encodeSupported === true &&
      (e.encodePowerEfficient === true || e.encodeSmooth === true),
  );
  const has1080At120 = capabilityMatrix.some(
    (e) =>
      e.quality === '1080p' &&
      e.fps === 120 &&
      e.encodeSupported === true &&
      (e.encodePowerEfficient === true || e.encodeSmooth === true),
  );
  const has1440At120 = capabilityMatrix.some(
    (e) =>
      e.quality === '1440p' &&
      e.fps === 120 &&
      e.encodeSupported === true &&
      (e.encodePowerEfficient === true || e.encodeSmooth === true),
  );

  let quality: StreamQuality = '1080p';
  let fps: StreamFps = 60;

  if (primaryGpu.isSoftwareRenderer) {
    const cores = environment.cpuLogicalCores ?? 4;
    quality = cores >= 8 ? '1080p' : '720p';
    fps = cores >= 8 ? 60 : 30;
  } else if (
    primaryGpu.tier === 'high' ||
    (primaryGpu.tier === 'mid' && (encodeHardwareDetected || has1440Hw))
  ) {
    quality = '1440p';
    fps = has1440At120 || has1080At120 || primaryGpu.tier === 'high' ? 120 : 60;
  } else if (primaryGpu.tier === 'mid' || encodeHardwareDetected) {
    quality = has1440Hw ? '1440p' : '1080p';
    fps = has1080At120 ? 120 : 60;
  } else if (primaryGpu.tier === 'integrated' || primaryGpu.tier === 'entry') {
    quality = '1080p';
    fps = 60;
  }

  return { quality, fps, limitations };
}

/**
 * Builds a complete BlackHardwareProfile from an existing HardwareCapabilitiesReport
 * (fast, synchronous, deterministic — ideal for runtime telemetry & automated tests).
 */
export function buildBlackHardwareProfileFromReport(
  report: HardwareCapabilitiesReport | null,
  options?: {
    environmentOverride?: Partial<SystemEnvironmentInfo>;
    secondaryGpus?: DetectedGpuAdapter[];
    capabilityMatrix?: CodecProfileSupportEntry[];
  },
): BlackHardwareProfile {
  const baseEnv = detectSystemEnvironment();
  const secondaryGpus = options?.secondaryGpus ?? [];
  const primaryGpu: DetectedGpuAdapter = report
    ? classifyGpuAdapterFromInfo(report.gpu, 'default')
    : {
        vendor: null,
        renderer: null,
        architecture: null,
        rawVendor: null,
        isSoftwareRenderer: false,
        isIntegrated: false,
        powerPreference: 'default',
        source: 'none',
        encoderFamily: 'unknown',
        tier: 'unknown',
        supportsAv1HardwareEncodeHint: false,
      };

  const hasHybridMultiGpu =
    options?.environmentOverride?.hasHybridMultiGpu ??
    secondaryGpus.some(
      (sec) =>
        sec.vendor !== primaryGpu.vendor ||
        (sec.renderer && primaryGpu.renderer && sec.renderer !== primaryGpu.renderer),
    );

  const environment: SystemEnvironmentInfo = {
    ...baseEnv,
    ...options?.environmentOverride,
    hasHybridMultiGpu,
  };

  const codecReports = report?.codecs ?? [];
  const isSupportedCodec = (c: string): c is SupportedVideoCodec =>
    c === 'h264' || c === 'vp8' || c === 'vp9' || c === 'av1';
  const availableSenderCodecs: SupportedVideoCodec[] = codecReports
    .filter((c) => c.senderSupported && isSupportedCodec(c.codec))
    .map((c) => c.codec as SupportedVideoCodec);
  const availableReceiverCodecs: SupportedVideoCodec[] = codecReports
    .filter((c) => c.receiverSupported && isSupportedCodec(c.codec))
    .map((c) => c.codec as SupportedVideoCodec);

  const capabilityMatrix = options?.capabilityMatrix ?? [];
  const encodeHardwareDetected = Boolean(
    report?.encodeHardwareSupported ||
      capabilityMatrix.some((e) => e.encodeSupported && e.encodePowerEfficient),
  );
  const decodeHardwareDetected = Boolean(
    report?.decodeHardwareSupported ||
      capabilityMatrix.some((e) => e.decodeSupported && e.decodePowerEfficient),
  );

  const ceiling = deriveRecommendedCeilingHint({
    primaryGpu,
    environment,
    encodeHardwareDetected,
    capabilityMatrix,
  });

  return {
    detectedAt: report?.detectedAt ?? Date.now(),
    environment,
    primaryGpu,
    secondaryGpus,
    availableSenderCodecs,
    availableReceiverCodecs,
    codecReports,
    capabilityMatrix,
    encodeHardwareDetected,
    decodeHardwareDetected,
    maxRecommendedQualityHint: ceiling.quality,
    maxRecommendedFpsHint: ceiling.fps,
    environmentLimitations: ceiling.limitations,
  };
}

let cachedBlackHardwareProfile: BlackHardwareProfile | null = null;
let pendingProfilePromise: Promise<BlackHardwareProfile> | null = null;

/**
 * Full async Black Hardware Detection probe:
 * Combines existing WebGL/MediaCapabilities report with dual-preference WebGPU adapter
 * probing (to expose hybrid Intel+NVIDIA / AMD+NVIDIA systems) and full
 * 720p/1080p/1440p × 30/60/90/120 FPS encode+decode matrix checks.
 */
export async function detectBlackHardwareProfile(
  baseReport: HardwareCapabilitiesReport | null,
  forceRefresh = false,
): Promise<BlackHardwareProfile> {
  if (!forceRefresh && cachedBlackHardwareProfile) {
    return cachedBlackHardwareProfile;
  }
  if (!forceRefresh && pendingProfilePromise) {
    return pendingProfilePromise;
  }

  pendingProfilePromise = (async () => {
    const [highPerfAdapter, lowPowerAdapter] = await Promise.all([
      probeWebGpuAdapterByPreference('high-performance'),
      probeWebGpuAdapterByPreference('low-power'),
    ]);

    const secondaryGpus: DetectedGpuAdapter[] = [];
    const primaryRendererKey = (baseReport?.gpu.renderer || '').toLowerCase();
    for (const candidate of [highPerfAdapter, lowPowerAdapter]) {
      if (!candidate) continue;
      const candKey = (candidate.renderer || '').toLowerCase();
      const duplicateOfPrimary =
        candKey && primaryRendererKey && (candKey === primaryRendererKey || primaryRendererKey.includes(candKey));
      const duplicateInSecondary = secondaryGpus.some(
        (existing) =>
          existing.vendor === candidate.vendor &&
          (existing.renderer || '').toLowerCase() === candKey,
      );
      if (!duplicateOfPrimary && !duplicateInSecondary) {
        secondaryGpus.push(candidate);
      }
    }

    const isSupportedCodec = (c: string): c is SupportedVideoCodec =>
      c === 'h264' || c === 'vp8' || c === 'vp9' || c === 'av1';
    const senderCodecs =
      baseReport && baseReport.codecs.length > 0
        ? baseReport.codecs
            .filter((c) => c.senderSupported && isSupportedCodec(c.codec))
            .map((c) => c.codec as SupportedVideoCodec)
        : getAvailableCodecsFromCapabilities('sender');
    const receiverCodecs =
      baseReport && baseReport.codecs.length > 0
        ? baseReport.codecs
            .filter((c) => c.receiverSupported && isSupportedCodec(c.codec))
            .map((c) => c.codec as SupportedVideoCodec)
        : getAvailableCodecsFromCapabilities('receiver');

    const senderSet = new Set(senderCodecs);
    const receiverSet = new Set(receiverCodecs);

    // Probe key resolution × FPS points in parallel (720p@60/120, 1080p@30/60/90/120, 1440p@30/60/90/120)
    const probeTargets: Array<{ q: Exclude<StreamQuality, '480p'>; f: StreamFps }> = [
      { q: '720p', f: 60 },
      { q: '720p', f: 120 },
      { q: '1080p', f: 30 },
      { q: '1080p', f: 60 },
      { q: '1080p', f: 90 },
      { q: '1080p', f: 120 },
      { q: '1440p', f: 30 },
      { q: '1440p', f: 60 },
      { q: '1440p', f: 90 },
      { q: '1440p', f: 120 },
    ];

    const matrixPromises: Array<Promise<CodecProfileSupportEntry>> = [];
    for (const codec of MATRIX_CODECS) {
      if (!senderSet.has(codec) && !receiverSet.has(codec)) continue;
      for (const target of probeTargets) {
        matrixPromises.push(
          probeCodecMatrixEntry(
            codec,
            target.q,
            target.f,
            senderSet.has(codec),
            receiverSet.has(codec),
          ),
        );
      }
    }

    const capabilityMatrix = await Promise.all(matrixPromises);

    // If baseReport had unknown GPU but WebGPU returned a high-performance adapter, prefer it
    const effectiveReport: HardwareCapabilitiesReport | null =
      baseReport && baseReport.gpu.vendor
        ? baseReport
        : highPerfAdapter
          ? {
              detectedAt: baseReport?.detectedAt ?? Date.now(),
              gpu: {
                vendor: highPerfAdapter.vendor,
                renderer: highPerfAdapter.renderer,
                rawVendor: highPerfAdapter.rawVendor,
                isSoftwareRenderer: highPerfAdapter.isSoftwareRenderer,
                source: 'webgpu',
              },
              availableSenderCodecs: baseReport?.availableSenderCodecs ?? [],
              availableReceiverCodecs: baseReport?.availableReceiverCodecs ?? [],
              codecs: baseReport?.codecs ?? [],
              encodeHardwareSupported: baseReport?.encodeHardwareSupported ?? false,
              decodeHardwareSupported: baseReport?.decodeHardwareSupported ?? false,
              preferredHardwareCodec: baseReport?.preferredHardwareCodec ?? null,
            }
          : baseReport;

    const profile = buildBlackHardwareProfileFromReport(effectiveReport, {
      secondaryGpus,
      capabilityMatrix,
    });
    cachedBlackHardwareProfile = profile;
    return profile;
  })().finally(() => {
    pendingProfilePromise = null;
  });

  return pendingProfilePromise;
}

export function clearBlackHardwareProfileCache(): void {
  cachedBlackHardwareProfile = null;
  pendingProfilePromise = null;
}

export { MATRIX_QUALITIES, MATRIX_FPS, MATRIX_CODECS };
