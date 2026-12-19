/**
 * BLACK STREAM — Mini Tela (Electron Desktop) High-Quality Async Frame Pipeline
 *
 * Eliminates the old 420px / 5–12.5 FPS / Base64 / WebP-CPU-bottleneck:
 *  - Dynamically targets native Mini Tela pixel dimensions (bounds * scaleFactor)
 *    with crisp minimum floors (960px compact, 1280px expanded, 1920px+ fullscreen)
 *    never upscaling beyond the real received video source.
 *  - Encodes via fast SIMD `image/jpeg` (q=0.88–0.92) straight to binary `Uint8Array`
 *    (no `FileReader`, no Base64 +33% string bloat, no React DOM `<img>` re-renders).
 *  - Uses single-flight backpressure, video-timestamp deduplication (skips identical
 *    frames while keeping real-time cadence on motion), and gentle adaptive pacing
 *    with a high FPS floor so video never collapses to choppy 5 FPS.
 *  - Preserves 100% backward compatibility with `MiniBlackFrameScheduler` and
 *    `encodeCanvasToDataUrlAsync` for existing tests and fallback paths.
 */

export interface MiniBlackFrameDimensions {
  width: number;
  height: number;
}

export interface MiniBlackViewportHint {
  width?: number;
  height?: number;
  scaleFactor?: number;
}

export interface MiniBlackSchedulerOptions {
  /** Base target interval in ms (e.g. 33ms ≈ 30 FPS compact, 25ms ≈ 40 FPS expanded, 22ms ≈ 45 FPS fullscreen). */
  baseIntervalMs?: number;
  /** Maximum backoff interval in ms under real encode pressure. */
  maxIntervalMs?: number;
  /** Maximum width in pixels (aspect ratio preserved, never upscaled beyond source). */
  maxWidth?: number;
  /** Minimum height in pixels when scaling down. */
  minHeight?: number;
  /** Encoding quality (0.5–0.96). */
  quality?: number;
  /** Image MIME type ('image/jpeg' uses Chromium's fast libjpeg-turbo SIMD encoder). */
  mimeType?: 'image/jpeg' | 'image/webp';
  /** Encode duration threshold (ms) above which interval backs off gently. */
  slowEncodeThresholdMs?: number;
  /** Encode duration threshold (ms) below which interval recovers toward baseIntervalMs. */
  fastEncodeThresholdMs?: number;
  /** When true, enforces bounded receiver ACK backpressure before encoding more frames. */
  requireAck?: boolean;
  /** Maximum frames allowed in-flight awaiting receiver ACK (default 1; set 2 for pipelined 60 FPS). */
  maxInFlight?: number;
  /** Maximum ms to wait for a receiver ACK before watchdog releases backpressure (prevents deadlocks). */
  ackTimeoutMs?: number;
  /** Optional custom monotonic clock (ms) for deterministic scheduling/testing. */
  now?: () => number;
}

export interface MiniBlackVideoLike {
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  paused?: boolean;
  currentTime?: number;
}

export type MiniBlackWindowModeLike = 'compact' | 'expanded' | 'fullscreen';

export interface MiniBlackFrameProfile {
  windowMode: MiniBlackWindowModeLike;
  maxWidth: number;
  minHeight: number;
  quality: number;
  baseIntervalMs: number;
  maxIntervalMs: number;
  mimeType: 'image/jpeg' | 'image/webp';
  targetFps: number;
}

export interface MiniBlackFrameProfileOptions {
  /** When the user is broadcasting live at the same time, cap Mini Tela GPU/IPC overhead strictly. */
  simultaneousBroadcastActive?: boolean;
}

export interface MiniBlackSchedulerStats {
  framesSent: number;
  framesSkipped: number;
  framesSkippedDuplicate: number;
  framesSkippedInFlight: number;
  framesSkippedAwaitingAck?: number;
  ackTimeouts?: number;
  droppedOverload: number;
  lastEncodeMs: number;
  lastWidth: number;
  lastHeight: number;
  sourceWidth: number;
  sourceHeight: number;
  deliveredFps: number;
  targetFps: number;
  currentIntervalMs: number;
}

/**
 * Computes fluid, GPU-safe encoding parameters for each Desktop Mini Tela window mode.
 * Does NOT artificially hide performance issues behind a low 30 FPS cap: allows real up-to-60 FPS
 * fluidity governed strictly by 1-in-flight receiver ACK backpressure and measured encode time,
 * preventing IPC flooding or UI freezes while maintaining crisp clarity in all window modes.
 */
export function computeMiniBlackFrameProfile(
  windowMode: MiniBlackWindowModeLike,
  viewport?: MiniBlackViewportHint | null,
  options?: MiniBlackFrameProfileOptions | null,
): MiniBlackFrameProfile {
  const scaleFactor =
    viewport && Number.isFinite(viewport.scaleFactor) && (viewport.scaleFactor ?? 0) > 0
      ? Math.min(2.5, Math.max(1, viewport.scaleFactor!))
      : 1;
  const physicalViewportWidth =
    viewport && Number.isFinite(viewport.width) && (viewport.width ?? 0) > 0
      ? Math.round(viewport.width! * scaleFactor)
      : 0;
  const simultaneous = Boolean(options?.simultaneousBroadcastActive);

  if (windowMode === 'fullscreen') {
    const dynamicMaxW = simultaneous
      ? 1280
      : physicalViewportWidth > 0
        ? Math.max(1280, Math.min(1920, physicalViewportWidth))
        : 1600;
    return {
      windowMode: 'fullscreen',
      maxWidth: dynamicMaxW,
      minHeight: simultaneous ? 540 : 720,
      quality: simultaneous ? 0.8 : 0.85,
      baseIntervalMs: simultaneous ? 22 : 16, // 45 FPS while broadcasting, full 60 FPS standalone
      maxIntervalMs: 55,
      mimeType: 'image/jpeg',
      targetFps: simultaneous ? 45 : 60,
    };
  }
  if (windowMode === 'expanded') {
    const dynamicMaxW = simultaneous
      ? 960
      : physicalViewportWidth > 0
        ? Math.max(960, Math.min(1440, physicalViewportWidth))
        : 1280;
    return {
      windowMode: 'expanded',
      maxWidth: dynamicMaxW,
      minHeight: 480,
      quality: simultaneous ? 0.78 : 0.82,
      baseIntervalMs: simultaneous ? 22 : 16, // 45 FPS while broadcasting, full 60 FPS standalone
      maxIntervalMs: 55,
      mimeType: 'image/jpeg',
      targetFps: simultaneous ? 45 : 60,
    };
  }

  // Compact mode: crisp HD-friendly preview at true fluid up-to-60 FPS governed by ACK backpressure.
  const dynamicMaxW = simultaneous
    ? 720
    : physicalViewportWidth > 0
      ? Math.max(720, Math.min(960, physicalViewportWidth))
      : 800;
  return {
    windowMode: 'compact',
    maxWidth: dynamicMaxW,
    minHeight: 360,
    quality: simultaneous ? 0.78 : 0.8,
    baseIntervalMs: simultaneous ? 22 : 16, // 45 FPS while broadcasting, full 60 FPS standalone
    maxIntervalMs: 55,
    mimeType: 'image/jpeg',
    targetFps: simultaneous ? 45 : 60,
  };
}

export const DEFAULT_MINI_BLACK_FRAME_OPTIONS: Required<Omit<MiniBlackSchedulerOptions, 'now'>> = {
  baseIntervalMs: 16,
  maxIntervalMs: 55,
  maxWidth: 800,
  minHeight: 360,
  quality: 0.8,
  mimeType: 'image/jpeg',
  slowEncodeThresholdMs: 26,
  fastEncodeThresholdMs: 12,
  requireAck: false,
  maxInFlight: 1,
  ackTimeoutMs: 600,
};

export function computeMiniBlackFrameSize(
  videoWidth: number,
  videoHeight: number,
  maxWidth: number = DEFAULT_MINI_BLACK_FRAME_OPTIONS.maxWidth,
  minHeight: number = DEFAULT_MINI_BLACK_FRAME_OPTIONS.minHeight,
): MiniBlackFrameDimensions | null {
  if (
    !Number.isFinite(videoWidth) ||
    !Number.isFinite(videoHeight) ||
    videoWidth <= 0 ||
    videoHeight <= 0
  ) {
    return null;
  }

  // Never upscale beyond source native resolution; preserve exact aspect ratio
  const targetWidth = Math.min(videoWidth, Math.max(240, Math.round(maxWidth)));
  const scaledHeight = Math.round((videoHeight / videoWidth) * targetWidth);
  const clampedHeight = Math.min(
    videoHeight,
    Math.max(Math.min(videoHeight, minHeight), scaledHeight),
  );
  // Keep even pixel dimensions for optimal chroma subsampling in JPEG/WebP
  const width = Math.max(2, targetWidth - (targetWidth % 2));
  const height = Math.max(2, clampedHeight - (clampedHeight % 2));
  return { width, height };
}

/** Backward-compatible alias preserved for Stage 2 preview dimension callers/tests. */
export function computeMiniBlackPreviewDimensions(
  videoWidth: number,
  videoHeight: number,
  maxWidth: number = DEFAULT_MINI_BLACK_FRAME_OPTIONS.maxWidth,
  minHeight: number = DEFAULT_MINI_BLACK_FRAME_OPTIONS.minHeight,
): MiniBlackFrameDimensions | null {
  return computeMiniBlackFrameSize(videoWidth, videoHeight, maxWidth, minHeight);
}

export class MiniBlackFrameScheduler<TFrame = string> {
  private opts: Required<Omit<MiniBlackSchedulerOptions, 'now'>>;
  private readonly defaultNowFn: () => number;
  private inFlight = false;
  private awaitingAck = false;
  private awaitingAckSince = 0;
  private inFlightAcks: Array<{ seq: number; sentAt: number }> = [];
  private disposed = false;
  private currentIntervalMs: number;
  private lastVideoTime: number | null = null;
  private lastPresentedFrames: number | null = null;
  private lastSentAt = 0;
  private framesSent = 0;
  private framesSkipped = 0;
  private framesSkippedDuplicate = 0;
  private framesSkippedInFlight = 0;
  private framesSkippedAwaitingAck = 0;
  private ackTimeouts = 0;
  private droppedOverload = 0;
  private lastEncodeMs = 0;
  private lastWidth = 0;
  private lastHeight = 0;
  private sourceWidth = 0;
  private sourceHeight = 0;
  private fpsWindowStart = 0;
  private fpsWindowFrames = 0;
  private deliveredFps = 0;

  constructor(options: MiniBlackSchedulerOptions = {}) {
    const { now, ...rest } = options;
    this.opts = { ...DEFAULT_MINI_BLACK_FRAME_OPTIONS, ...rest };
    this.opts.maxInFlight = Math.max(1, Math.min(3, Math.round(this.opts.maxInFlight || 1)));
    this.defaultNowFn = now ?? (() => performance.now());
    this.currentIntervalMs = this.opts.baseIntervalMs;
  }

  updateOptions(patch: Partial<Omit<MiniBlackSchedulerOptions, 'now'>>): void {
    this.opts = { ...this.opts, ...patch };
    this.opts.maxInFlight = Math.max(1, Math.min(3, Math.round(this.opts.maxInFlight || 1)));
    if (this.currentIntervalMs < this.opts.baseIntervalMs) {
      this.currentIntervalMs = this.opts.baseIntervalMs;
    }
    if (this.currentIntervalMs > this.opts.maxIntervalMs) {
      this.currentIntervalMs = this.opts.maxIntervalMs;
    }
  }

  private pruneExpiredAcks(currentNow: number): void {
    if (!this.opts.requireAck || this.inFlightAcks.length === 0) return;
    let expired = 0;
    while (
      this.inFlightAcks.length > 0 &&
      currentNow - this.inFlightAcks[0].sentAt >= this.opts.ackTimeoutMs
    ) {
      this.inFlightAcks.shift();
      expired += 1;
    }
    if (expired > 0) {
      this.ackTimeouts += expired;
    }
    this.awaitingAck = this.inFlightAcks.length >= this.opts.maxInFlight;
    this.awaitingAckSince = this.inFlightAcks[0]?.sentAt ?? 0;
  }

  ackFrame(sequence?: number): void {
    if (typeof sequence === 'number') {
      const beforeLen = this.inFlightAcks.length;
      // Purge the acknowledged sequence AND any older superseded sequences
      // so a skipped intermediate packet never wedges an in-flight slot for 600ms.
      this.inFlightAcks = this.inFlightAcks.filter((item) => item.seq > sequence);
      if (this.inFlightAcks.length === beforeLen && this.inFlightAcks.length > 0) {
        this.inFlightAcks.shift();
      }
    } else if (this.inFlightAcks.length > 0) {
      this.inFlightAcks.shift();
    }
    this.awaitingAck = this.inFlightAcks.length >= this.opts.maxInFlight;
    this.awaitingAckSince = this.inFlightAcks[0]?.sentAt ?? 0;
  }

  isAwaitingAck(now?: number): boolean {
    if (!this.opts.requireAck) return false;
    const currentNow = now ?? this.defaultNowFn();
    this.pruneExpiredAcks(currentNow);
    return this.inFlightAcks.length >= this.opts.maxInFlight;
  }

  getLastSentAt(): number {
    return this.lastSentAt;
  }

  resetDeliveryState(): void {
    this.awaitingAck = false;
    this.awaitingAckSince = 0;
    this.inFlightAcks = [];
    this.lastVideoTime = null;
    this.lastPresentedFrames = null;
    this.lastSentAt = 0;
    this.fpsWindowStart = 0;
    this.fpsWindowFrames = 0;
    this.deliveredFps = 0;
    this.currentIntervalMs = this.opts.baseIntervalMs;
  }

  getCurrentIntervalMs(): number {
    return this.currentIntervalMs;
  }

  getFramesSent(): number {
    return this.framesSent;
  }

  getFramesSkipped(): number {
    return this.framesSkipped;
  }

  getLastEncodeMs(): number {
    return this.lastEncodeMs;
  }

  isInFlight(): boolean {
    return this.inFlight;
  }

  getStats(): MiniBlackSchedulerStats {
    return {
      framesSent: this.framesSent,
      framesSkipped: this.framesSkipped,
      framesSkippedDuplicate: this.framesSkippedDuplicate,
      framesSkippedInFlight: this.framesSkippedInFlight,
      framesSkippedAwaitingAck: this.framesSkippedAwaitingAck,
      ackTimeouts: this.ackTimeouts,
      droppedOverload: this.droppedOverload,
      lastEncodeMs: Math.round(this.lastEncodeMs * 10) / 10,
      lastWidth: this.lastWidth,
      lastHeight: this.lastHeight,
      sourceWidth: this.sourceWidth,
      sourceHeight: this.sourceHeight,
      deliveredFps: this.deliveredFps,
      targetFps: Math.round(1000 / Math.max(1, this.opts.baseIntervalMs)),
      currentIntervalMs: Math.round(this.currentIntervalMs),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.awaitingAck = false;
    this.awaitingAckSince = 0;
  }

  async tick(params: {
    video: MiniBlackVideoLike | null;
    localPaused?: boolean;
    now?: number;
    /** Optional HTMLVideoElement.requestVideoFrameCallback presentedFrames counter. */
    presentedFrames?: number | null;
    /** When true (live WebRTC stream), never stall at 500ms if currentTime freezes while mainWindow is hidden/occluded. */
    liveStream?: boolean;
    encodeFrame: (args: {
      width: number;
      height: number;
      quality: number;
      mimeType: 'image/jpeg' | 'image/webp';
    }) => Promise<TFrame | null>;
    onFrame: (
      frame: TFrame,
      meta: {
        width: number;
        height: number;
        sourceWidth: number;
        sourceHeight: number;
        encodeMs: number;
        sequence: number;
        mimeType: 'image/jpeg' | 'image/webp';
      },
    ) => void;
    nowFn?: () => number;
  }): Promise<boolean> {
    if (this.disposed || this.inFlight) {
      this.framesSkipped += 1;
      if (this.inFlight) {
        this.framesSkippedInFlight += 1;
        this.droppedOverload += 1;
      }
      return false;
    }

    const {
      video,
      localPaused = false,
      presentedFrames = null,
      liveStream = false,
      encodeFrame,
      onFrame,
    } = params;
    const nowFn = params.nowFn ?? this.defaultNowFn;
    const now = params.now ?? nowFn();

    // Bounded receiver ACK backpressure (with ackTimeoutMs watchdog recovery).
    if (this.opts.requireAck) {
      this.pruneExpiredAcks(now);
      if (this.inFlightAcks.length >= this.opts.maxInFlight) {
        this.framesSkipped += 1;
        this.framesSkippedAwaitingAck += 1;
        return false;
      }
    }

    // When ACK-gated pacing is active (live Electron Mini Tela), enforce currentIntervalMs
    // so 60-144Hz rVFC callbacks never bypass our GPU-safe target frame budget.
    if (
      this.opts.requireAck &&
      this.lastSentAt > 0 &&
      now - this.lastSentAt < this.currentIntervalMs * 0.85
    ) {
      this.framesSkipped += 1;
      return false;
    }

    if (localPaused || !video || video.readyState < 2) {
      this.framesSkipped += 1;
      return false;
    }

    const size = computeMiniBlackFrameSize(
      video.videoWidth,
      video.videoHeight,
      this.opts.maxWidth,
      this.opts.minHeight,
    );
    if (!size) {
      this.framesSkipped += 1;
      return false;
    }

    // Deduplication:
    // 1. If requestVideoFrameCallback reports a newer presentedFrames count, NEVER skip.
    // 2. On live WebRTC streams when mainWindow is hidden/occluded, video.currentTime can stop
    //    advancing even though decoded WebRTC frames keep arriving — cap duplicate hold to
    //    currentIntervalMs so Mini Tela NEVER collapses to 1–2 FPS.
    const hasFreshPresentedFrame =
      typeof presentedFrames === 'number' &&
      Number.isFinite(presentedFrames) &&
      (this.lastPresentedFrames === null || presentedFrames !== this.lastPresentedFrames);

    const videoTime =
      typeof video.currentTime === 'number' && Number.isFinite(video.currentTime)
        ? video.currentTime
        : null;
    const duplicateRefreshLimitMs = liveStream
      ? Math.max(20, Math.min(45, this.currentIntervalMs))
      : 500;

    if (
      !hasFreshPresentedFrame &&
      videoTime !== null &&
      this.lastVideoTime !== null &&
      Math.abs(videoTime - this.lastVideoTime) < 0.0001 &&
      now - this.lastSentAt < duplicateRefreshLimitMs
    ) {
      this.framesSkipped += 1;
      this.framesSkippedDuplicate += 1;
      return false;
    }

    this.inFlight = true;
    const start = nowFn();
    try {
      const encoded = await encodeFrame({
        width: size.width,
        height: size.height,
        quality: this.opts.quality,
        mimeType: this.opts.mimeType,
      });
      const elapsed = Math.max(0, nowFn() - start);
      this.lastEncodeMs = elapsed;

      if (this.disposed) {
        return false;
      }

      // Adaptive pacing: back off +30ms under genuine encode pressure (>26ms, capped at maxIntervalMs)
      // and recover -10ms promptly toward baseIntervalMs once headroom returns.
      if (elapsed > this.opts.slowEncodeThresholdMs) {
        this.currentIntervalMs = Math.min(
          this.opts.maxIntervalMs,
          this.currentIntervalMs + 30,
        );
      } else if (elapsed < this.opts.fastEncodeThresholdMs) {
        this.currentIntervalMs = Math.max(
          this.opts.baseIntervalMs,
          this.currentIntervalMs - 10,
        );
      }

      if (encoded !== null && encoded !== undefined) {
        this.framesSent += 1;
        this.lastVideoTime = videoTime;
        if (typeof presentedFrames === 'number' && Number.isFinite(presentedFrames)) {
          this.lastPresentedFrames = presentedFrames;
        }
        const sentNow = nowFn();
        this.lastSentAt = sentNow;
        this.lastWidth = size.width;
        this.lastHeight = size.height;
        this.sourceWidth = video.videoWidth;
        this.sourceHeight = video.videoHeight;
        if (this.opts.requireAck) {
          this.inFlightAcks.push({ seq: this.framesSent, sentAt: sentNow });
          this.awaitingAck = this.inFlightAcks.length >= this.opts.maxInFlight;
          this.awaitingAckSince = this.inFlightAcks[0]?.sentAt ?? sentNow;
        }

        if (this.fpsWindowStart === 0) {
          this.fpsWindowStart = sentNow;
        }
        this.fpsWindowFrames += 1;
        const windowElapsed = sentNow - this.fpsWindowStart;
        if (windowElapsed >= 1000) {
          this.deliveredFps = Math.round((this.fpsWindowFrames * 1000) / windowElapsed);
          this.fpsWindowStart = sentNow;
          this.fpsWindowFrames = 0;
        }

        onFrame(encoded, {
          width: size.width,
          height: size.height,
          sourceWidth: video.videoWidth,
          sourceHeight: video.videoHeight,
          encodeMs: Math.round(elapsed * 10) / 10,
          sequence: this.framesSent,
          mimeType: this.opts.mimeType,
        });
        return true;
      }

      this.framesSkipped += 1;
      return false;
    } catch {
      this.framesSkipped += 1;
      return false;
    } finally {
      this.inFlight = false;
    }
  }
}

/**
 * Encodes a canvas asynchronously to a compact binary Uint8Array via
 * `canvas.toBlob` + `blob.arrayBuffer()` (zero Base64 inflation, zero FileReader).
 */
export function encodeCanvasToBinaryAsync(
  canvas: HTMLCanvasElement,
  mimeType: 'image/jpeg' | 'image/webp' = 'image/jpeg',
  quality: number = DEFAULT_MINI_BLACK_FRAME_OPTIONS.quality,
): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== 'function') {
      resolve(null);
      return;
    }

    canvas.toBlob(
      (blob) => {
        if (!blob) {
          resolve(null);
          return;
        }
        blob
          .arrayBuffer()
          .then((buffer) => {
            resolve(new Uint8Array(buffer));
          })
          .catch(() => {
            resolve(null);
          });
      },
      mimeType,
      quality,
    );
  });
}

/**
 * Legacy helper preserved for fallback/tests: encodes a canvas asynchronously via
 * `canvas.toBlob` + `FileReader.readAsDataURL` so the main UI / WebRTC thread is
 * never blocked by synchronous `canvas.toDataURL`.
 */
export function encodeCanvasToDataUrlAsync(
  canvas: HTMLCanvasElement,
  mimeType: string = 'image/jpeg',
  quality: number = DEFAULT_MINI_BLACK_FRAME_OPTIONS.quality,
): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== 'function') {
      try {
        resolve(canvas.toDataURL(mimeType, quality));
      } catch {
        resolve(null);
      }
      return;
    }

    canvas.toBlob(
      (blob) => {
        if (!blob) {
          resolve(null);
          return;
        }
        const reader = new FileReader();
        reader.onloadend = () => {
          resolve(typeof reader.result === 'string' ? reader.result : null);
        };
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      },
      mimeType,
      quality,
    );
  });
}

export interface UnthrottledMiniTelaTicker {
  scheduleNext: (delayMs: number) => void;
  stop: () => void;
  readonly usesWorker: boolean;
}

/**
 * Creates a background-safe high-frequency ticker backed by a dedicated Web Worker
 * so Chromium never clamps Mini Tela frame delivery to 1 Hz (1 FPS) when the main
 * window is minimized, hidden, or occluded behind a fullscreen game.
 * Falls back cleanly to `setTimeout` when Web Workers are unavailable.
 */
export function createUnthrottledMiniTelaTicker(
  onTick: () => void,
): UnthrottledMiniTelaTicker {
  let stopped = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let worker: Worker | null = null;
  let workerUrl: string | null = null;

  if (
    typeof Worker === 'function' &&
    typeof Blob === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    try {
      const workerCode = `
        let timerId = null;
        self.onmessage = function (e) {
          const msg = e.data;
          if (!msg) return;
          if (msg.type === 'schedule') {
            if (timerId !== null) clearTimeout(timerId);
            const delay = Math.max(4, Math.min(250, Number(msg.delayMs) || 16));
            timerId = setTimeout(function () {
              timerId = null;
              self.postMessage({ type: 'tick' });
            }, delay);
          } else if (msg.type === 'stop') {
            if (timerId !== null) {
              clearTimeout(timerId);
              timerId = null;
            }
          }
        };
      `;
      const blob = new Blob([workerCode], { type: 'application/javascript' });
      workerUrl = URL.createObjectURL(blob);
      worker = new Worker(workerUrl);
      worker.onmessage = () => {
        if (!stopped) onTick();
      };
      worker.onerror = () => {
        // Silently degrade to standard timer if CSP blocks blob worker
        if (worker) {
          try {
            worker.terminate();
          } catch {
            // ignore
          }
          worker = null;
        }
      };
    } catch {
      worker = null;
      if (workerUrl) {
        try {
          URL.revokeObjectURL(workerUrl);
        } catch {
          // ignore
        }
        workerUrl = null;
      }
    }
  }

  return {
    get usesWorker() {
      return worker !== null;
    },
    scheduleNext(delayMs: number) {
      if (stopped) return;
      const clamped = Math.max(4, Math.min(250, Math.round(delayMs)));
      if (worker) {
        try {
          worker.postMessage({ type: 'schedule', delayMs: clamped });
          return;
        } catch {
          // fall through to setTimeout
        }
      }
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
      }
      fallbackTimer = setTimeout(() => {
        fallbackTimer = null;
        if (!stopped) onTick();
      }, clamped);
    },
    stop() {
      stopped = true;
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (worker) {
        try {
          worker.postMessage({ type: 'stop' });
          worker.terminate();
        } catch {
          // ignore
        }
        worker = null;
      }
      if (workerUrl) {
        try {
          URL.revokeObjectURL(workerUrl);
        } catch {
          // ignore
        }
        workerUrl = null;
      }
    },
  };
}

