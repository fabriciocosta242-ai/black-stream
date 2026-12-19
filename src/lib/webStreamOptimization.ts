/**
 * BLACK STREAM — BLACK ENGINE NATIVE (Etapa 4 de 7)
 * Site / Web & Mobile Web streaming, playback, and honest 16-metric diagnostics helpers.
 *
 * Scope: EXCLUSIVO WEB + COMPARTILHADO VIEWER (ZERO imports nativos Windows/Electron).
 * Honest limitations:
 *  - Windows DXGI/WGC native capture NEVER runs inside the browser.
 *  - Browsers capture via getDisplayMedia and decode native Desktop H.264 streams
 *    via standard WebRTC RTCPeerConnection hardware decoders (when available).
 */

export interface WebDisplayCaptureConstraintsPlan {
  video: {
    width: { ideal: number; max: number };
    height: { ideal: number; max: number };
    frameRate: { ideal: number; max: number };
    cursor?: 'always' | 'motion' | 'never';
  };
  audio: boolean;
  recommendedContentHint: 'motion' | 'detail';
  nativeWindowsCaptureUsed: false;
  platformNote: string;
}

/**
 * Builds browser getDisplayMedia constraints focused on Full HD 60 FPS gameplay
 * without claiming native Windows capture inside the browser.
 */
export function buildWebDisplayCaptureConstraints(options?: {
  resolution?: '720p' | '1080p';
  fps?: 30 | 60;
  includeAudio?: boolean;
  isGameplay?: boolean;
}): WebDisplayCaptureConstraintsPlan {
  const res = options?.resolution ?? '1080p';
  const fps = options?.fps ?? 60;
  const width = res === '720p' ? 1280 : 1920;
  const height = res === '720p' ? 720 : 1080;

  return {
    video: {
      width: { ideal: width, max: width },
      height: { ideal: height, max: height },
      frameRate: { ideal: fps, max: fps },
      cursor: 'always',
    },
    audio: options?.includeAudio ?? true,
    recommendedContentHint: options?.isGameplay === false ? 'detail' : 'motion',
    nativeWindowsCaptureUsed: false,
    platformNote:
      'Captura executada via API padrão getDisplayMedia do navegador (captura nativa DXGI/WGC é exclusiva do aplicativo Desktop Windows).',
  };
}

export function configureWebCaptureTrackFor60Fps(
  track: MediaStreamTrack | null | undefined,
  contentHint: 'motion' | 'detail' = 'motion',
): boolean {
  if (!track || track.kind !== 'video') return false;
  try {
    if ('contentHint' in track) {
      (track as MediaStreamTrack & { contentHint: string }).contentHint = contentHint;
    }
    return true;
  } catch {
    return false;
  }
}

export interface WebBrowserEncoderPolicy {
  preferredCodecOrder: readonly ('H264' | 'VP9' | 'VP8')[];
  targetBitrateBps: number;
  maxBitrateBps: number;
  maxFramerate: 30 | 60;
  degradationPreference: 'maintain-resolution';
  allowHardwareAcceleration: boolean;
  allowNaturalStaticBitrateDrop: true;
  generateArtificialPaddingTraffic: false;
}

/**
 * Configures Web browser RTCRtpSender encoding parameters prioritizing 1080p 60 FPS,
 * never forcing hardware acceleration when disabled by the user, and never silently
 * dropping Full HD to 720p.
 */
export function buildWebRtcBrowserEncodingPolicy(params: {
  targetBitrateMbps: number;
  targetFps?: 30 | 60;
  hardwareAccelerationDisabled?: boolean;
}): WebBrowserEncoderPolicy {
  const clampedMbps = Math.max(2, Math.min(20, params.targetBitrateMbps));
  const targetBps = Math.round(clampedMbps * 1_000_000);
  // Allow modest +15% burst headroom when network permits (e.g., 12 Mbps -> 13.8 Mbps)
  const maxBps = Math.round(targetBps * 1.15);
  const hwAllowed = !params.hardwareAccelerationDisabled;

  return {
    preferredCodecOrder: hwAllowed ? ['H264', 'VP9', 'VP8'] : ['VP8', 'H264', 'VP9'],
    targetBitrateBps: targetBps,
    maxBitrateBps: maxBps,
    maxFramerate: params.targetFps ?? 60,
    degradationPreference: 'maintain-resolution',
    allowHardwareAcceleration: hwAllowed,
    allowNaturalStaticBitrateDrop: true,
    generateArtificialPaddingTraffic: false,
  };
}

export interface ViewerPlaybackOptimizationPlan {
  deviceClass: 'desktop-web' | 'mobile-web' | 'desktop-electron';
  targetPlayoutDelaySec: number;
  maxJitterBufferMs: number;
  preferHardwareH264Decode: boolean;
  expectedIncomingProfile: 'H264-ConstrainedBaseline-or-Main-NoBFrames';
  audioVideoSyncToleranceMs: number;
  reconnectBackoffMs: readonly number[];
}

/**
 * Optimizes Web & Mobile Web playback for standard H.264 WebRTC streams produced by
 * either the Windows Desktop Native Engine or another Web browser.
 */
export function buildViewerPlaybackOptimizationPlan(options: {
  userAgent?: string;
  isElectron?: boolean;
  hardwareAccelerationDisabled?: boolean;
}): ViewerPlaybackOptimizationPlan {
  const ua = (options.userAgent ?? '').toLowerCase();
  const isMobile = /android|iphone|ipad|ipod|mobile/.test(ua);
  const deviceClass: ViewerPlaybackOptimizationPlan['deviceClass'] = options.isElectron
    ? 'desktop-electron'
    : isMobile
      ? 'mobile-web'
      : 'desktop-web';

  return {
    deviceClass,
    // Keep low latency on Desktop (~45ms) and slightly wider jitter absorption on Mobile Web (~85ms)
    targetPlayoutDelaySec: deviceClass === 'mobile-web' ? 0.085 : 0.045,
    maxJitterBufferMs: deviceClass === 'mobile-web' ? 120 : 65,
    preferHardwareH264Decode: !options.hardwareAccelerationDisabled,
    expectedIncomingProfile: 'H264-ConstrainedBaseline-or-Main-NoBFrames',
    audioVideoSyncToleranceMs: 45,
    reconnectBackoffMs: [500, 1200, 2500, 5000, 8000],
  };
}

/**
 * Applies low-latency WebRTC playout hints on RTCRtpReceiver (when supported by browser)
 * and safe playback attributes on HTMLVideoElement without throwing on unsupported engines.
 */
export function tuneReceiverAndVideoForLowLatency60Fps(params: {
  receiver?: (RTCRtpReceiver & { playoutDelayHint?: number; jitterBufferTarget?: number | null }) | null;
  videoEl?: HTMLVideoElement | null;
  plan: ViewerPlaybackOptimizationPlan;
}): { receiverTuned: boolean; videoTuned: boolean } {
  let receiverTuned = false;
  let videoTuned = false;

  if (params.receiver) {
    try {
      if ('playoutDelayHint' in params.receiver) {
        params.receiver.playoutDelayHint = params.plan.targetPlayoutDelaySec;
        receiverTuned = true;
      }
      if ('jitterBufferTarget' in params.receiver) {
        params.receiver.jitterBufferTarget = Math.round(params.plan.targetPlayoutDelaySec * 1000);
        receiverTuned = true;
      }
    } catch {
      // Browser rejected optional hint; playback continues normally
    }
  }

  if (params.videoEl) {
    try {
      params.videoEl.playsInline = true;
      params.videoEl.disablePictureInPicture = false;
      if (
        params.plan.deviceClass === 'mobile-web' &&
        'disableRemotePlayback' in params.videoEl
      ) {
        (params.videoEl as HTMLVideoElement & { disableRemotePlayback?: boolean }).disableRemotePlayback = true;
      }
      videoTuned = true;
    } catch {
      // Ignore readonly element properties in test environments
    }
  }

  return { receiverTuned, videoTuned };
}

/**
 * Section 12 — Honest 16-Metric Real Pipeline Diagnostics.
 * Strictly separates configured targets from measured real values; any unmeasured
 * metric MUST remain `null` (never estimated or filled with requested FPS/bitrate).
 */
export interface RealPipelineDiagnosticsSnapshot {
  readonly measuredAt: number;
  readonly engine: 'chromium-webrtc' | 'black-engine-native-experimental';
  readonly activeEncoderName: string | null;
  readonly encoderHardware: boolean | null;
  readonly configuredResolution: { width: number; height: number };
  readonly configuredFps: number;
  readonly requestedBitrateMbps: number;

  // Strictly measured real FPS per pipeline stage (null when not measured)
  readonly captureFps: number | null;
  readonly uniqueContentFps: number | null;
  readonly convertedFps: number | null;
  readonly encodedFps: number | null;
  readonly sentFps: number | null;
  readonly receivedFps: number | null;
  readonly decodedFps: number | null;
  readonly displayedFps: number | null;

  // Strictly measured bitrate & network transport health
  readonly actualBitrateMbps: number | null;
  readonly packetLossRate: number | null;
  readonly congested: boolean | null;
  readonly droppedFramesTotal: number | null;
  readonly freezeCountTotal: number | null;

  // Per-stage measured latencies in milliseconds
  readonly stageLatencyMs: {
    readonly captureWaitMs: number | null;
    readonly gpuConvertMs: number | null;
    readonly encodeMs: number | null;
    readonly networkRttMs: number | null;
    readonly jitterBufferMs: number | null;
    readonly decodeMs: number | null;
  };

  // Measured system & GPU resource usage
  readonly resources: {
    readonly processCpuPercent: number | null;
    readonly gpuUtilizationPercent: number | null;
    readonly processRamMb: number | null;
    readonly adapterVramMb: number | null;
  };
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(3)) : null;
}

export function buildRealPipelineDiagnostics(input: {
  engine: RealPipelineDiagnosticsSnapshot['engine'];
  activeEncoderName?: string | null;
  encoderHardware?: boolean | null;
  configuredWidth: number;
  configuredHeight: number;
  configuredFps: number;
  requestedBitrateMbps: number;
  captureFps?: number | null;
  uniqueContentFps?: number | null;
  convertedFps?: number | null;
  encodedFps?: number | null;
  sentFps?: number | null;
  receivedFps?: number | null;
  decodedFps?: number | null;
  displayedFps?: number | null;
  actualBitrateMbps?: number | null;
  packetLossRate?: number | null;
  congested?: boolean | null;
  droppedFramesTotal?: number | null;
  freezeCountTotal?: number | null;
  captureWaitMs?: number | null;
  gpuConvertMs?: number | null;
  encodeMs?: number | null;
  networkRttMs?: number | null;
  jitterBufferMs?: number | null;
  decodeMs?: number | null;
  processCpuPercent?: number | null;
  gpuUtilizationPercent?: number | null;
  processRamMb?: number | null;
  adapterVramMb?: number | null;
}): RealPipelineDiagnosticsSnapshot {
  return {
    measuredAt: Date.now(),
    engine: input.engine,
    activeEncoderName: input.activeEncoderName ?? null,
    encoderHardware: typeof input.encoderHardware === 'boolean' ? input.encoderHardware : null,
    configuredResolution: {
      width: input.configuredWidth,
      height: input.configuredHeight,
    },
    configuredFps: input.configuredFps,
    requestedBitrateMbps: input.requestedBitrateMbps,
    captureFps: finiteOrNull(input.captureFps),
    uniqueContentFps: finiteOrNull(input.uniqueContentFps),
    convertedFps: finiteOrNull(input.convertedFps),
    encodedFps: finiteOrNull(input.encodedFps),
    sentFps: finiteOrNull(input.sentFps),
    receivedFps: finiteOrNull(input.receivedFps),
    decodedFps: finiteOrNull(input.decodedFps),
    displayedFps: finiteOrNull(input.displayedFps),
    actualBitrateMbps: finiteOrNull(input.actualBitrateMbps),
    packetLossRate: finiteOrNull(input.packetLossRate),
    congested: typeof input.congested === 'boolean' ? input.congested : null,
    droppedFramesTotal: finiteOrNull(input.droppedFramesTotal),
    freezeCountTotal: finiteOrNull(input.freezeCountTotal),
    stageLatencyMs: {
      captureWaitMs: finiteOrNull(input.captureWaitMs),
      gpuConvertMs: finiteOrNull(input.gpuConvertMs),
      encodeMs: finiteOrNull(input.encodeMs),
      networkRttMs: finiteOrNull(input.networkRttMs),
      jitterBufferMs: finiteOrNull(input.jitterBufferMs),
      decodeMs: finiteOrNull(input.decodeMs),
    },
    resources: {
      processCpuPercent: finiteOrNull(input.processCpuPercent),
      gpuUtilizationPercent: finiteOrNull(input.gpuUtilizationPercent),
      processRamMb: finiteOrNull(input.processRamMb),
      adapterVramMb: finiteOrNull(input.adapterVramMb),
    },
  };
}

export interface WebRtcInboundVideoStatsSummary {
  readonly decodedWidth: number | null;
  readonly decodedHeight: number | null;
  readonly decodedFps: number | null;
  readonly framesReceived: number | null;
  readonly framesDecoded: number | null;
  readonly framesDropped: number | null;
  readonly freezeCount: number | null;
  readonly totalFreezesDurationSec: number | null;
  readonly jitterMs: number | null;
  readonly jitterBufferDelayMs: number | null;
  readonly rttMs: number | null;
  readonly packetsReceived: number | null;
  readonly packetsLost: number | null;
  readonly packetLossRatePrecise: number | null;
  readonly nackCount: number | null;
  readonly pliCount: number | null;
  readonly firCount: number | null;
  readonly decoderImplementation: string | null;
  readonly iceRouteType: 'direct-host' | 'direct-srflx' | 'direct-prflx' | 'relay-turn' | 'unavailable';
}

/**
 * Extracts strictly measured inbound WebRTC video & ICE route telemetry from standard
 * browser `RTCPeerConnection.getStats()` (works on Desktop Web, Mobile Web, and Electron
 * receiving either Chromium or Native Engine H.264 streams). Never fabricates missing metrics.
 */
export function extractWebRtcInboundVideoMetrics(
  statsEntries: Iterable<Record<string, unknown>>,
): WebRtcInboundVideoStatsSummary {
  let inbound: Record<string, unknown> | null = null;
  let activePair: Record<string, unknown> | null = null;
  const localCandidates = new Map<string, Record<string, unknown>>();
  const remoteCandidates = new Map<string, Record<string, unknown>>();

  for (const entry of statsEntries) {
    if (!entry || typeof entry !== 'object') continue;
    const type = entry.type;
    if (type === 'inbound-rtp' && (entry.kind === 'video' || entry.mediaType === 'video')) {
      inbound = entry;
    } else if (type === 'candidate-pair' && (entry.selected === true || entry.nominated === true)) {
      if (!activePair || entry.state === 'succeeded') {
        activePair = entry;
      }
    } else if (type === 'local-candidate' && typeof entry.id === 'string') {
      localCandidates.set(entry.id, entry);
    } else if (type === 'remote-candidate' && typeof entry.id === 'string') {
      remoteCandidates.set(entry.id, entry);
    }
  }

  let iceRouteType: WebRtcInboundVideoStatsSummary['iceRouteType'] = 'unavailable';
  if (activePair) {
    const local =
      typeof activePair.localCandidateId === 'string'
        ? localCandidates.get(activePair.localCandidateId)
        : undefined;
    const remote =
      typeof activePair.remoteCandidateId === 'string'
        ? remoteCandidates.get(activePair.remoteCandidateId)
        : undefined;
    const cType = String(local?.candidateType ?? remote?.candidateType ?? '').toLowerCase();
    if (cType === 'relay') iceRouteType = 'relay-turn';
    else if (cType === 'host') iceRouteType = 'direct-host';
    else if (cType === 'srflx') iceRouteType = 'direct-srflx';
    else if (cType === 'prflx') iceRouteType = 'direct-prflx';
  }

  const packetsReceived = finiteOrNull(inbound?.packetsReceived);
  const packetsLost = finiteOrNull(inbound?.packetsLost);
  const totalPkts =
    packetsReceived !== null && packetsLost !== null ? packetsReceived + Math.max(0, packetsLost) : null;
  const packetLossRatePrecise =
    totalPkts !== null && totalPkts > 0 && packetsLost !== null
      ? Number((Math.max(0, packetsLost) / totalPkts).toFixed(6))
      : null;

  const jbDelaySec = finiteOrNull(inbound?.jitterBufferDelay);
  const jbEmitted = finiteOrNull(inbound?.jitterBufferEmittedCount);
  const jitterBufferDelayMs =
    jbDelaySec !== null && jbEmitted !== null && jbEmitted > 0
      ? Number(((jbDelaySec / jbEmitted) * 1000).toFixed(3))
      : null;

  const jitterSec = finiteOrNull(inbound?.jitter);
  const rttSec = finiteOrNull(activePair?.currentRoundTripTime);

  return {
    decodedWidth: finiteOrNull(inbound?.frameWidth),
    decodedHeight: finiteOrNull(inbound?.frameHeight),
    decodedFps: finiteOrNull(inbound?.framesPerSecond),
    framesReceived: finiteOrNull(inbound?.framesReceived),
    framesDecoded: finiteOrNull(inbound?.framesDecoded),
    framesDropped: finiteOrNull(inbound?.framesDropped),
    freezeCount: finiteOrNull(inbound?.freezeCount),
    totalFreezesDurationSec: finiteOrNull(inbound?.totalFreezesDuration),
    jitterMs: jitterSec !== null ? Number((jitterSec * 1000).toFixed(3)) : null,
    jitterBufferDelayMs,
    rttMs: rttSec !== null ? Number((rttSec * 1000).toFixed(3)) : null,
    packetsReceived,
    packetsLost,
    packetLossRatePrecise,
    nackCount: finiteOrNull(inbound?.nackCount),
    pliCount: finiteOrNull(inbound?.pliCount),
    firCount: finiteOrNull(inbound?.firCount),
    decoderImplementation:
      typeof inbound?.decoderImplementation === 'string' && inbound.decoderImplementation.trim()
        ? inbound.decoderImplementation.trim()
        : null,
    iceRouteType,
  };
}

export interface PresentedFrameTimingSnapshot {
  readonly presentedFps: number | null;
  readonly frameTimeP50Ms: number | null;
  readonly frameTimeP95Ms: number | null;
  readonly frameTimeP99Ms: number | null;
  readonly sampleCount: number;
}

/**
 * Tracks real viewer presentation FPS and frame-time percentiles (p50/p95/p99)
 * using bounded ring storage (O(1) memory) for Desktop Web, Mobile Web, and Electron.
 */
export class PresentedFrameTimingTracker {
  private readonly maxSamples: number;
  private deltasMs: number[] = [];
  private lastPresentedAtMs: number | null = null;
  private lastPresentedCount: number | null = null;

  constructor(maxSamples = 240) {
    this.maxSamples = Math.max(30, Math.min(1200, maxSamples));
  }

  recordPresentation(nowMs: number, presentedFrames?: number): void {
    if (!Number.isFinite(nowMs)) return;
    if (
      typeof presentedFrames === 'number' &&
      this.lastPresentedCount !== null &&
      presentedFrames <= this.lastPresentedCount
    ) {
      return;
    }
    if (this.lastPresentedAtMs !== null) {
      const dt = nowMs - this.lastPresentedAtMs;
      if (dt > 0.5 && dt < 2000) {
        this.deltasMs.push(dt);
        if (this.deltasMs.length > this.maxSamples) {
          this.deltasMs.shift();
        }
      }
    }
    this.lastPresentedAtMs = nowMs;
    if (typeof presentedFrames === 'number') {
      this.lastPresentedCount = presentedFrames;
    }
  }

  reset(): void {
    this.deltasMs = [];
    this.lastPresentedAtMs = null;
    this.lastPresentedCount = null;
  }

  getSnapshot(): PresentedFrameTimingSnapshot {
    if (this.deltasMs.length === 0) {
      return {
        presentedFps: null,
        frameTimeP50Ms: null,
        frameTimeP95Ms: null,
        frameTimeP99Ms: null,
        sampleCount: 0,
      };
    }
    const sorted = [...this.deltasMs].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const meanMs = sum / sorted.length;
    const pick = (q: number) => {
      if (sorted.length === 1) return Number(sorted[0].toFixed(3));
      const idx = q * (sorted.length - 1);
      const lo = Math.floor(idx);
      const hi = Math.min(sorted.length - 1, lo + 1);
      const frac = idx - lo;
      return Number((sorted[lo] * (1 - frac) + sorted[hi] * frac).toFixed(3));
    };
    return {
      presentedFps: meanMs > 0 ? Number((1000 / meanMs).toFixed(2)) : null,
      frameTimeP50Ms: pick(0.5),
      frameTimeP95Ms: pick(0.95),
      frameTimeP99Ms: pick(0.99),
      sampleCount: sorted.length,
    };
  }
}

export interface WebSimulcastCapInput {
  gpuVendor?: string | null;
  isSoftwareRenderer?: boolean;
  hasHardwareEncode?: boolean | null;
  fps: number;
  quality: string;
}

/**
 * Prevents Site/Web broadcasts from opening 3 simultaneous software/iGPU encoders
 * (1080p + 720p + 480p), which previously saturated CPU/GPU and froze the host PC.
 * Strictly browser-only logic (zero Electron/Native dependencies).
 */
export function resolveWebSimulcastLayerCap(input: WebSimulcastCapInput): number {
  if (input.isSoftwareRenderer === true || input.hasHardwareEncode === false) {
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
    // At most 1 extra layer (2 encoders total) on confirmed dedicated desktop GPU in browser
    return 1;
  }
  // Integrated GPUs (Intel UHD/Iris, Apple/mobile, unknown WebGL renderer): single layer only
  return 0;
}

export interface WebBroadcastGuardSample {
  targetFps: number;
  encodeFps: number | null;
  captureFps: number | null;
  encodeTimeMs: number | null;
  encoderMode: 'hardware' | 'software' | 'unknown';
  qualityLimitationReason: string | null;
  now?: number;
}

export interface WebBroadcastGuardState {
  stage: 0 | 1 | 2 | 3;
  scaleStep: 0 | 1 | 2;
  maxFpsCap: number | null;
  disableLocalPreview: boolean;
  notice: string | null;
}

export interface WebBroadcastGuardEvaluation {
  state: WebBroadcastGuardState;
  changed: boolean;
  overloaded: boolean;
}

/**
 * Pure-Web adaptive PC freeze protection for browser broadcasts (both P2P and LiveKit).
 * Uses 3-sample overload hysteresis, cooldowns, and smooth step-back recovery so
 * CPU/iGPU saturation never freezes the host computer while keeping streams live.
 */
export class WebBroadcastPerformanceGuard {
  private stage: 0 | 1 | 2 | 3 = 0;
  private overloadStreak = 0;
  private healthyStreak = 0;
  private lastTransitionAt = 0;
  private lastNotice: string | null = null;
  private lastMaxFpsCap: number | null = null;
  private readonly stepDownCooldownMs: number;
  private readonly recoveryCooldownMs: number;

  constructor(options?: {
    stepDownCooldownMs?: number;
    recoveryCooldownMs?: number;
  }) {
    this.stepDownCooldownMs = options?.stepDownCooldownMs ?? 8000;
    this.recoveryCooldownMs = options?.recoveryCooldownMs ?? 15000;
  }

  reset(): WebBroadcastGuardState {
    this.stage = 0;
    this.overloadStreak = 0;
    this.healthyStreak = 0;
    this.lastTransitionAt = 0;
    this.lastNotice = null;
    this.lastMaxFpsCap = null;
    return this.getState();
  }

  getState(): WebBroadcastGuardState {
    const scaleStep: 0 | 1 | 2 =
      this.stage >= 3 ? 2 : this.stage === 2 ? 1 : 0;
    return {
      stage: this.stage,
      scaleStep,
      maxFpsCap: this.lastMaxFpsCap,
      disableLocalPreview: this.stage >= 1,
      notice: this.lastNotice,
    };
  }

  evaluate(sample: WebBroadcastGuardSample): WebBroadcastGuardEvaluation {
    const now = sample.now ?? Date.now();
    const effectiveTargetFps = Math.max(
      15,
      this.lastMaxFpsCap !== null
        ? Math.min(sample.targetFps, this.lastMaxFpsCap)
        : sample.targetFps,
    );
    const frameBudgetMs = 1000 / effectiveTargetFps;
    const cpuLimited = sample.qualityLimitationReason === 'cpu';
    const highEncodeTime =
      sample.encodeTimeMs !== null &&
      Number.isFinite(sample.encodeTimeMs) &&
      sample.encodeTimeMs > frameBudgetMs * 1.15;
    const collapsedEncodeFps =
      sample.encodeFps !== null &&
      Number.isFinite(sample.encodeFps) &&
      sample.encodeFps > 0 &&
      sample.encodeFps < effectiveTargetFps * 0.68;
    const softwareStruggling =
      sample.encoderMode === 'software' &&
      effectiveTargetFps >= 60 &&
      sample.encodeFps !== null &&
      Number.isFinite(sample.encodeFps) &&
      sample.encodeFps > 0 &&
      sample.encodeFps < effectiveTargetFps * 0.8;

    const overloaded =
      cpuLimited || highEncodeTime || collapsedEncodeFps || softwareStruggling;

    const healthy =
      !overloaded &&
      sample.qualityLimitationReason !== 'cpu' &&
      (sample.encodeTimeMs === null || sample.encodeTimeMs <= frameBudgetMs * 0.72) &&
      (sample.encodeFps === null || sample.encodeFps >= effectiveTargetFps * 0.9);

    if (overloaded) {
      this.overloadStreak += 1;
      this.healthyStreak = 0;
    } else if (healthy) {
      this.healthyStreak += 1;
      this.overloadStreak = 0;
    } else {
      this.overloadStreak = Math.max(0, this.overloadStreak - 1);
      this.healthyStreak = 0;
    }

    let changed = false;

    if (
      this.overloadStreak >= 3 &&
      this.stage < 3 &&
      (this.lastTransitionAt === 0 || now - this.lastTransitionAt >= this.stepDownCooldownMs)
    ) {
      this.stage = (this.stage + 1) as 1 | 2 | 3;
      this.overloadStreak = 0;
      this.healthyStreak = 0;
      this.lastTransitionAt = now;
      this.lastMaxFpsCap = this.computeMaxFpsCapForStage(
        this.stage,
        sample.targetFps,
        sample.encoderMode,
      );
      this.lastNotice = this.buildNoticeForStage(this.stage, this.lastMaxFpsCap);
      changed = true;
    } else if (
      this.healthyStreak >= 5 &&
      this.stage > 0 &&
      now - this.lastTransitionAt >= this.recoveryCooldownMs
    ) {
      this.stage = (this.stage - 1) as 0 | 1 | 2;
      this.healthyStreak = 0;
      this.overloadStreak = 0;
      this.lastTransitionAt = now;
      this.lastMaxFpsCap = this.computeMaxFpsCapForStage(
        this.stage,
        sample.targetFps,
        sample.encoderMode,
      );
      this.lastNotice = this.buildNoticeForStage(this.stage, this.lastMaxFpsCap);
      changed = true;
    }

    return {
      state: this.getState(),
      changed,
      overloaded,
    };
  }

  private computeMaxFpsCapForStage(
    stage: 0 | 1 | 2 | 3,
    targetFps: number,
    encoderMode: 'hardware' | 'software' | 'unknown',
  ): number | null {
    if (stage === 0) return null;
    if (stage === 1) {
      if (targetFps > 60) return 60;
      if (encoderMode === 'software' && targetFps >= 60) return 45;
      return null;
    }
    if (stage === 2) {
      if (targetFps > 60) return 60;
      return encoderMode === 'software' ? 30 : 45;
    }
    return 30;
  }

  private buildNoticeForStage(
    stage: 0 | 1 | 2 | 3,
    maxFpsCap: number | null,
  ): string | null {
    if (stage === 0) return null;
    if (stage === 1) {
      return maxFpsCap
        ? `Proteção Web ativa: prévia local pausada e FPS limitado a ${maxFpsCap} FPS para evitar travamento do PC.`
        : 'Proteção Web ativa: prévia local pausada para aliviar CPU/GPU do navegador.';
    }
    if (stage === 2) {
      return `Proteção Web ativa: redução leve de carga (${maxFpsCap ?? 45} FPS / escala 1.25x) para manter o PC fluido.`;
    }
    return 'Proteção Web máxima ativa: transmissão mantida estável em 30 FPS / escala 1.5x para evitar travamento da CPU/GPU.';
  }
}


