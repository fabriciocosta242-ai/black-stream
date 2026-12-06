/**
 * Non-blocking, backpressure-aware frame scheduler for the Electron Mini Black
 * overlay preview.
 *
 * Eliminates the main-thread freeze caused by synchronous `canvas.toDataURL()`
 * inside a tight `setInterval(45)` loop by:
 * 1. Enforcing a strict single-flight guard (`inFlight`) so async encodes never pile up.
 * 2. Skipping duplicate/static frames when `video.currentTime` has not advanced or playback is paused.
 * 3. Using asynchronous `canvas.toBlob()` (off the synchronous JS execution path) with modest
 *    preview dimensions (<= 360px wide) and quality (0.62) tailored for the corner Mini Black widget.
 * 4. Dynamically backing off capture cadence (80 ms -> up to 200 ms) whenever encode latency
 *    exceeds 12 ms, so primary 60/90/120 FPS capture and WebRTC decoding stay completely unburdened.
 */

export interface MiniBlackFrameSource {
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  currentTime: number;
  paused?: boolean;
  ended?: boolean;
}

export interface MiniBlackSchedulerStats {
  framesDispatched: number;
  framesSkippedDuplicate: number;
  framesSkippedInFlight: number;
  framesSkippedUnavailable: number;
  currentIntervalMs: number;
  lastEncodeDurationMs: number | null;
}

export interface MiniBlackFrameSchedulerOptions {
  /** Base interval between frames when encode time is fast (default: 80 ms ≈ 12.5 FPS) */
  baseIntervalMs?: number;
  /** Maximum interval when stepping down under main-thread / GPU pressure (default: 200 ms ≈ 5 FPS) */
  maxIntervalMs?: number;
  /** Maximum preview width in pixels (default: 360 px) */
  maxWidth?: number;
  /** Minimum preview height in pixels (default: 144 px) */
  minHeight?: number;
  /** WebP quality for async encoding (default: 0.62) */
  quality?: number;
  /** Encode latency threshold above which cadence backs off (default: 12 ms) */
  slowEncodeThresholdMs?: number;
  /** Encode latency threshold below which cadence recovers (default: 8 ms) */
  fastEncodeThresholdMs?: number;
  /** Optional clock override for deterministic tests */
  now?: () => number;
}

export function computeMiniBlackPreviewDimensions(
  videoWidth: number,
  videoHeight: number,
  maxWidth = 360,
  minHeight = 144,
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(videoWidth));
  const safeH = Math.max(1, Math.round(videoHeight));
  const targetWidth = Math.min(maxWidth, safeW);
  const proportionalHeight = Math.round((safeH / safeW) * targetWidth);
  const targetHeight = Math.max(minHeight, Math.min(maxWidth, proportionalHeight));
  // Ensure even dimensions for cleaner GPU/codec blitting
  return {
    width: targetWidth % 2 === 0 ? targetWidth : targetWidth - 1,
    height: targetHeight % 2 === 0 ? targetHeight : targetHeight - 1,
  };
}

export class MiniBlackFrameScheduler {
  private readonly baseIntervalMs: number;
  private readonly maxIntervalMs: number;
  private readonly maxWidth: number;
  private readonly minHeight: number;
  private readonly quality: number;
  private readonly slowEncodeThresholdMs: number;
  private readonly fastEncodeThresholdMs: number;
  private readonly now: () => number;

  private currentIntervalMs: number;
  private inFlight = false;
  private disposed = false;
  private lastDispatchedVideoTime: number | null = null;
  private lastEncodeDurationMs: number | null = null;
  private framesDispatched = 0;
  private framesSkippedDuplicate = 0;
  private framesSkippedInFlight = 0;
  private framesSkippedUnavailable = 0;

  constructor(options?: MiniBlackFrameSchedulerOptions) {
    this.baseIntervalMs = Math.max(50, options?.baseIntervalMs ?? 80);
    this.maxIntervalMs = Math.max(this.baseIntervalMs, options?.maxIntervalMs ?? 200);
    this.maxWidth = Math.max(160, options?.maxWidth ?? 360);
    this.minHeight = Math.max(90, options?.minHeight ?? 144);
    this.quality = Math.min(0.85, Math.max(0.4, options?.quality ?? 0.62));
    this.slowEncodeThresholdMs = Math.max(4, options?.slowEncodeThresholdMs ?? 12);
    this.fastEncodeThresholdMs = Math.max(2, options?.fastEncodeThresholdMs ?? 8);
    this.now =
      options?.now ??
      (() =>
        typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now()
          : Date.now());
    this.currentIntervalMs = this.baseIntervalMs;
  }

  getCurrentIntervalMs(): number {
    return this.currentIntervalMs;
  }

  getQuality(): number {
    return this.quality;
  }

  getStats(): MiniBlackSchedulerStats {
    return {
      framesDispatched: this.framesDispatched,
      framesSkippedDuplicate: this.framesSkippedDuplicate,
      framesSkippedInFlight: this.framesSkippedInFlight,
      framesSkippedUnavailable: this.framesSkippedUnavailable,
      currentIntervalMs: this.currentIntervalMs,
      lastEncodeDurationMs: this.lastEncodeDurationMs,
    };
  }

  dispose(): void {
    this.disposed = true;
  }

  /**
   * Executes one guarded async frame capture & encode tick.
   * Returns true if a frame was dispatched, false if skipped or errored.
   */
  async tick(params: {
    video: MiniBlackFrameSource | null;
    localPaused: boolean;
    encodeFrame: (dims: { width: number; height: number; quality: number }) => Promise<string | null>;
    onFrame: (dataUrl: string) => void;
  }): Promise<boolean> {
    if (this.disposed) return false;
    if (this.inFlight) {
      this.framesSkippedInFlight += 1;
      return false;
    }

    const { video, localPaused, encodeFrame, onFrame } = params;
    if (
      localPaused ||
      !video ||
      video.paused ||
      video.ended ||
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0
    ) {
      this.framesSkippedUnavailable += 1;
      return false;
    }

    // Skip redraw + re-encode when no new video frame has arrived since last dispatch
    if (
      this.lastDispatchedVideoTime !== null &&
      Number.isFinite(video.currentTime) &&
      video.currentTime > 0 &&
      Math.abs(video.currentTime - this.lastDispatchedVideoTime) < 0.001
    ) {
      this.framesSkippedDuplicate += 1;
      return false;
    }

    const dims = computeMiniBlackPreviewDimensions(
      video.videoWidth,
      video.videoHeight,
      this.maxWidth,
      this.minHeight,
    );

    this.inFlight = true;
    const startedAt = this.now();
    try {
      const dataUrl = await encodeFrame({
        width: dims.width,
        height: dims.height,
        quality: this.quality,
      });
      const elapsedMs = Math.max(0, this.now() - startedAt);
      this.lastEncodeDurationMs = Number(elapsedMs.toFixed(1));
      this.adjustCadence(elapsedMs);

      if (this.disposed || !dataUrl) {
        return false;
      }

      if (Number.isFinite(video.currentTime) && video.currentTime > 0) {
        this.lastDispatchedVideoTime = video.currentTime;
      }
      this.framesDispatched += 1;
      onFrame(dataUrl);
      return true;
    } catch {
      const elapsedMs = Math.max(0, this.now() - startedAt);
      this.adjustCadence(Math.max(elapsedMs, this.slowEncodeThresholdMs + 1));
      return false;
    } finally {
      this.inFlight = false;
    }
  }

  private adjustCadence(encodeDurationMs: number): void {
    if (encodeDurationMs > this.slowEncodeThresholdMs) {
      this.currentIntervalMs = Math.min(
        this.maxIntervalMs,
        Math.round(this.currentIntervalMs + 30),
      );
    } else if (encodeDurationMs < this.fastEncodeThresholdMs) {
      this.currentIntervalMs = Math.max(
        this.baseIntervalMs,
        Math.round(this.currentIntervalMs - 10),
      );
    }
  }
}

/**
 * Encodes an HTMLCanvasElement to a WebP (or PNG fallback) data URL asynchronously
 * via `canvas.toBlob` + `FileReader` so the main UI/WebRTC thread is not stalled by
 * synchronous `canvas.toDataURL()`.
 */
export function encodeCanvasToDataUrlAsync(
  canvas: HTMLCanvasElement,
  mimeType = 'image/webp',
  quality = 0.62,
): Promise<string | null> {
  if (typeof canvas.toBlob !== 'function') {
    try {
      return Promise.resolve(canvas.toDataURL(mimeType, quality));
    } catch {
      return Promise.resolve(null);
    }
  }

  return new Promise<string | null>((resolve) => {
    try {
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
    } catch {
      resolve(null);
    }
  });
}
