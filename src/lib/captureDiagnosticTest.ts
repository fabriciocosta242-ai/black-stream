export type CaptureTestVariantId = 'current-1080p60' | 'framerate-only-60';

export interface CaptureTestVariantSpec {
  variantId: CaptureTestVariantId;
  label: string;
  constraintsSummary: string;
  videoConstraints: MediaTrackConstraints;
}

export const ISOLATED_CAPTURE_VARIANTS: readonly CaptureTestVariantSpec[] = [
  {
    variantId: 'current-1080p60',
    label: 'Variante 1 · Constraints atuais (1080p60)',
    constraintsSummary:
      'width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 60, max: 60 }',
    videoConstraints: {
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 60, max: 60 },
    },
  },
  {
    variantId: 'framerate-only-60',
    label: 'Variante 2 · Apenas frameRate (sem width/height)',
    constraintsSummary: 'frameRate: { ideal: 60 }',
    videoConstraints: {
      frameRate: { ideal: 60 },
    },
  },
];

export interface CaptureTestVariantProgress {
  variantId: CaptureTestVariantId;
  label: string;
  elapsedMs: number;
  durationMs: number;
  currentFps: number | null;
  frameCount: number;
  deliveredWidth: number | null;
  deliveredHeight: number | null;
  displaySurface: 'monitor' | 'window' | 'browser' | 'unknown';
}

export interface CaptureTestVariantResult {
  variantId: CaptureTestVariantId;
  label: string;
  constraintsSummary: string;
  durationMs: number;
  frameCount: number;
  avgFps: number;
  minFps: number;
  maxFps: number;
  deliveredWidth: number | null;
  deliveredHeight: number | null;
  displaySurface: 'monitor' | 'window' | 'browser' | 'unknown';
  endedEarly: boolean;
}

export interface RunIsolatedCaptureVariantOptions {
  spec: CaptureTestVariantSpec;
  durationMs?: number;
  onProgress?: (progress: CaptureTestVariantProgress) => void;
  signal?: AbortSignal;
}

export function isUserActivationRequiredError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    err.name === 'InvalidStateError' ||
    msg.includes('user activation') ||
    msg.includes('transient activation') ||
    msg.includes('user gesture')
  );
}

function readTrackDisplaySurface(
  videoTrack: MediaStreamTrack,
): 'monitor' | 'window' | 'browser' | 'unknown' {
  try {
    const settings = videoTrack.getSettings() as MediaTrackSettings & {
      displaySurface?: string;
    };
    if (
      settings.displaySurface === 'monitor' ||
      settings.displaySurface === 'window' ||
      settings.displaySurface === 'browser'
    ) {
      return settings.displaySurface;
    }
  } catch {
    // Ignore unsupported getSettings
  }
  return 'unknown';
}

function readTrackDimensions(
  videoTrack: MediaStreamTrack,
  videoEl: HTMLVideoElement,
): { width: number | null; height: number | null } {
  let width: number | null = null;
  let height: number | null = null;
  try {
    const settings = videoTrack.getSettings();
    if (typeof settings.width === 'number' && settings.width > 0) {
      width = Math.round(settings.width);
    }
    if (typeof settings.height === 'number' && settings.height > 0) {
      height = Math.round(settings.height);
    }
  } catch {
    // Ignore unsupported getSettings
  }
  if (!width && videoEl.videoWidth > 0) {
    width = videoEl.videoWidth;
  }
  if (!height && videoEl.videoHeight > 0) {
    height = videoEl.videoHeight;
  }
  return { width, height };
}

function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

export async function runIsolatedCaptureVariant({
  spec,
  durationMs = 15_000,
  onProgress,
  signal,
}: RunIsolatedCaptureVariantOptions): Promise<CaptureTestVariantResult> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getDisplayMedia !== 'function'
  ) {
    throw new Error(
      'Este navegador não suporta getDisplayMedia para o teste de captura.',
    );
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: spec.videoConstraints,
      audio: false,
      selfBrowserSurface: 'exclude',
    } as DisplayMediaStreamOptions & Record<string, unknown>);
  } catch (err) {
    if (err instanceof Error && err.name === 'TypeError') {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: spec.videoConstraints,
        audio: false,
      });
    } else {
      throw err;
    }
  }

  const stopAllTracks = () => {
    for (const track of stream.getTracks()) {
      try {
        track.onended = null;
        track.stop();
      } catch {
        // Ignore track stop errors
      }
    }
  };

  if (signal?.aborted) {
    stopAllTracks();
    throw new DOMException('Teste de captura cancelado.', 'AbortError');
  }

  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) {
    stopAllTracks();
    throw new Error('Nenhuma faixa de vídeo foi retornada por getDisplayMedia.');
  }

  // Stop any non-selected extra tracks just in case
  for (const track of stream.getTracks()) {
    if (track !== videoTrack) {
      try {
        track.stop();
      } catch {
        // Ignore
      }
    }
  }

  const hiddenVideo = document.createElement('video');
  hiddenVideo.muted = true;
  hiddenVideo.playsInline = true;
  hiddenVideo.autoplay = true;
  hiddenVideo.setAttribute('aria-hidden', 'true');
  hiddenVideo.style.cssText =
    'position:fixed;top:0;left:0;width:2px;height:2px;opacity:0;pointer-events:none;z-index:-1;';
  document.body.appendChild(hiddenVideo);

  if (typeof hiddenVideo.requestVideoFrameCallback !== 'function') {
    hiddenVideo.remove();
    stopAllTracks();
    throw new Error(
      'Este navegador não suporta requestVideoFrameCallback para medir o FPS de entrega.',
    );
  }

  const displaySurface = readTrackDisplaySurface(videoTrack);
  let { width: deliveredWidth, height: deliveredHeight } = readTrackDimensions(
    videoTrack,
    hiddenVideo,
  );

  hiddenVideo.srcObject = new MediaStream([videoTrack]);
  await hiddenVideo.play().catch(() => {});

  return new Promise<CaptureTestVariantResult>((resolve, reject) => {
    const startMs = performance.now();
    let settled = false;
    let rvfcId: number | null = null;
    let finishTimer: number | null = null;
    let progressTimer: number | null = null;

    let callbackCount = 0;
    let firstNow: number | null = null;
    let firstPresentedFrames = 0;
    let lastNow: number | null = null;
    let lastPresentedFrames = 0;
    let windowStartNow: number | null = null;
    let windowStartFrames = 0;
    let currentWindowFps: number | null = null;
    const perSecondFps: number[] = [];

    const cleanup = () => {
      if (rvfcId !== null && typeof hiddenVideo.cancelVideoFrameCallback === 'function') {
        try {
          hiddenVideo.cancelVideoFrameCallback(rvfcId);
        } catch {
          // Ignore
        }
        rvfcId = null;
      }
      if (finishTimer !== null) {
        window.clearTimeout(finishTimer);
        finishTimer = null;
      }
      if (progressTimer !== null) {
        window.clearInterval(progressTimer);
        progressTimer = null;
      }
      videoTrack.onended = null;
      signal?.removeEventListener('abort', handleAbort);
      try {
        hiddenVideo.pause();
        hiddenVideo.srcObject = null;
      } catch {
        // Ignore
      }
      hiddenVideo.remove();
      stopAllTracks();
    };

    const finalize = (endedEarly: boolean) => {
      if (settled) return;
      settled = true;

      const dims = readTrackDimensions(videoTrack, hiddenVideo);
      if (dims.width) deliveredWidth = dims.width;
      if (dims.height) deliveredHeight = dims.height;

      const actualDurationMs = Math.max(
        0,
        Math.round(performance.now() - startMs),
      );

      // Include trailing window if no full 1s bucket was recorded yet and we have >= 400ms
      if (
        perSecondFps.length === 0 &&
        windowStartNow !== null &&
        lastNow !== null &&
        lastNow - windowStartNow >= 400
      ) {
        const tailFrames = Math.max(0, lastPresentedFrames - windowStartFrames);
        perSecondFps.push((tailFrames * 1000) / (lastNow - windowStartNow));
      }

      const spanMs =
        firstNow !== null && lastNow !== null ? lastNow - firstNow : 0;
      const avgFps =
        spanMs > 250
          ? roundToOneDecimal(
              ((lastPresentedFrames - firstPresentedFrames) * 1000) / spanMs,
            )
          : 0;
      const minFps =
        perSecondFps.length > 0
          ? roundToOneDecimal(Math.min(...perSecondFps))
          : avgFps;
      const maxFps =
        perSecondFps.length > 0
          ? roundToOneDecimal(Math.max(...perSecondFps))
          : avgFps;

      cleanup();

      resolve({
        variantId: spec.variantId,
        label: spec.label,
        constraintsSummary: spec.constraintsSummary,
        durationMs: actualDurationMs,
        frameCount: callbackCount,
        avgFps,
        minFps,
        maxFps,
        deliveredWidth,
        deliveredHeight,
        displaySurface,
        endedEarly,
      });
    };

    const handleAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException('Teste de captura cancelado.', 'AbortError'));
    };

    signal?.addEventListener('abort', handleAbort, { once: true });

    videoTrack.onended = () => {
      finalize(true);
    };

    const onFrame = (now: number, metadata: VideoFrameCallbackMetadata) => {
      if (settled) return;

      if (!deliveredWidth || !deliveredHeight) {
        const dims = readTrackDimensions(videoTrack, hiddenVideo);
        if (dims.width) deliveredWidth = dims.width;
        if (dims.height) deliveredHeight = dims.height;
      }

      callbackCount += 1;
      const presented =
        typeof metadata.presentedFrames === 'number'
          ? metadata.presentedFrames
          : callbackCount;

      if (firstNow === null) {
        firstNow = now;
        firstPresentedFrames = presented;
        windowStartNow = now;
        windowStartFrames = presented;
      }
      lastNow = now;
      lastPresentedFrames = presented;

      if (windowStartNow !== null && now - windowStartNow >= 1000) {
        const deltaFrames = Math.max(0, presented - windowStartFrames);
        const sampleFps = (deltaFrames * 1000) / (now - windowStartNow);
        perSecondFps.push(sampleFps);
        currentWindowFps = roundToOneDecimal(sampleFps);
        windowStartNow = now;
        windowStartFrames = presented;
      }

      rvfcId = hiddenVideo.requestVideoFrameCallback(onFrame);
    };

    onProgress?.({
      variantId: spec.variantId,
      label: spec.label,
      elapsedMs: 0,
      durationMs,
      currentFps: null,
      frameCount: 0,
      deliveredWidth,
      deliveredHeight,
      displaySurface,
    });

    progressTimer = window.setInterval(() => {
      if (settled) return;
      onProgress?.({
        variantId: spec.variantId,
        label: spec.label,
        elapsedMs: Math.min(durationMs, Math.round(performance.now() - startMs)),
        durationMs,
        currentFps: currentWindowFps,
        frameCount: callbackCount,
        deliveredWidth,
        deliveredHeight,
        displaySurface,
      });
    }, 500);

    finishTimer = window.setTimeout(() => {
      finalize(false);
    }, durationMs);

    rvfcId = hiddenVideo.requestVideoFrameCallback(onFrame);
  });
}
