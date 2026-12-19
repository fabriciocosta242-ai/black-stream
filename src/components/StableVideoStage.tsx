import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Track } from 'livekit-client';

interface StableVideoStageProps {
  /** LiveKit Remote/Local video Track, or raw local MediaStreamTrack for preview */
  videoTrack?: Track | null;
  rawVideoTrack?: MediaStreamTrack | null;
  /** Separate LiveKit Remote audio Track (viewer only; never pass for local preview) */
  audioTrack?: Track | null;
  volume?: number;
  muted?: boolean;
  onAudioBlocked?: () => void;
  audioUnlockTrigger?: number;
  /** Internal callback for measuring playback quality / rendered FPS */
  onVideoElement?: (el: HTMLVideoElement | null) => void;
  /** Internal callback for inspecting real <audio> element state/volume */
  onAudioElement?: (el: HTMLAudioElement | null) => void;
  /** Pauses local rawVideoTrack <video> preview rendering without stopping capture/publish */
  paused?: boolean;
  /** Silent video-only recovery counter (never touches audio element) */
  recoveryTrigger?: number;
  /**
   * Etapa 3: When true, captures a single snapshot of the last valid decoded video frame
   * onto a lightweight overlay canvas during temporary track swaps/interruptions so the
   * user never sees an abrupt black flash. Immediately cleared when set to false (e.g., stream ended).
   */
  preserveLastFrame?: boolean;
  /** Notifies caller whenever the <video> element renders a valid live frame (videoWidth > 0) */
  onValidFrameRendered?: () => void;
  className?: string;
}

export function isMediaStreamTrackAttachedToElement(
  videoEl: { srcObject?: unknown } | null,
  expectedTrack: MediaStreamTrack | null | undefined,
): boolean {
  if (!videoEl || !expectedTrack || expectedTrack.readyState === 'ended') {
    return false;
  }
  const srcObj = videoEl.srcObject as
    | { getVideoTracks?: () => MediaStreamTrack[] }
    | null
    | undefined;
  if (!srcObj || typeof srcObj.getVideoTracks !== 'function') {
    return false;
  }
  const tracks = srcObj.getVideoTracks();
  return tracks.some((t) => t === expectedTrack && t.readyState !== 'ended');
}

/**
 * Memoized media stage engineered to prevent mobile/desktop Chrome flickering and black flashes:
 * 1. <video> is ALWAYS muted so autoplay policies never stall or restart video frames.
 * 2. Audio is attached to an independent <audio> element, updated only when audioTrack.sid changes.
 * 3. Video attachment depends strictly on track SID / MediaStreamTrack ID / paused — never on UI overlays, stats ticks, or recoveryTrigger.
 * 4. recoveryTrigger runs non-destructively (play() nudge first; only re-attaches if srcObject is genuinely detached/ended).
 * 5. When preserveLastFrame is enabled, captures one static frame before track detach/rebind and reveals live video immediately once the replacement frame decodes.
 */
export const StableVideoStage = React.memo(function StableVideoStage({
  videoTrack = null,
  rawVideoTrack = null,
  audioTrack = null,
  volume = 1,
  muted = false,
  onAudioBlocked,
  audioUnlockTrigger = 0,
  onVideoElement,
  onAudioElement,
  paused = false,
  recoveryTrigger = 0,
  preserveLastFrame = false,
  onValidFrameRendered,
  className = '',
}: StableVideoStageProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const frozenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [hasFrozenFrame, setHasFrozenFrame] = useState(false);

  const onAudioBlockedRef = useRef(onAudioBlocked);
  onAudioBlockedRef.current = onAudioBlocked;
  const onVideoElementRef = useRef(onVideoElement);
  onVideoElementRef.current = onVideoElement;
  const onAudioElementRef = useRef(onAudioElement);
  onAudioElementRef.current = onAudioElement;
  const onValidFrameRenderedRef = useRef(onValidFrameRendered);
  onValidFrameRenderedRef.current = onValidFrameRendered;
  const preserveLastFrameRef = useRef(preserveLastFrame);
  preserveLastFrameRef.current = preserveLastFrame;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  const videoSid = videoTrack?.sid ?? null;
  const rawVideoId = rawVideoTrack?.id ?? null;
  const audioSid = audioTrack?.sid ?? null;

  const captureFrozenFrameSnapshot = useCallback(() => {
    if (!preserveLastFrameRef.current) return;
    const videoEl = videoRef.current;
    const canvas = frozenCanvasRef.current;
    if (
      !videoEl ||
      !canvas ||
      videoEl.videoWidth <= 0 ||
      videoEl.videoHeight <= 0 ||
      videoEl.readyState < 2
    ) {
      return;
    }
    try {
      const targetW = Math.min(1920, videoEl.videoWidth);
      const targetH = Math.max(
        1,
        Math.round((videoEl.videoHeight / videoEl.videoWidth) * targetW),
      );
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d', { alpha: false });
      if (ctx) {
        ctx.drawImage(videoEl, 0, 0, targetW, targetH);
        setHasFrozenFrame(true);
      }
    } catch {
      // Ignore transient canvas capture failure (e.g. uninitialized GPU surface)
    }
  }, []);

  const clearFrozenFrameSnapshot = useCallback(() => {
    setHasFrozenFrame(false);
    const canvas = frozenCanvasRef.current;
    if (canvas && canvas.width > 0 && canvas.height > 0) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, []);

  // Immediately clear frozen frame when preserveLastFrame turns off (e.g. broadcast ended or local pause)
  useEffect(() => {
    if (!preserveLastFrame || paused) {
      clearFrozenFrameSnapshot();
    }
  }, [preserveLastFrame, paused, clearFrozenFrameSnapshot]);

  useEffect(() => {
    onVideoElementRef.current?.(videoRef.current);
    onAudioElementRef.current?.(audioRef.current);
    return () => {
      onVideoElementRef.current?.(null);
      onAudioElementRef.current?.(null);
    };
  }, []);

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;

    const notifyLiveFrameReady = () => {
      if (
        videoEl.videoWidth > 0 &&
        videoEl.videoHeight > 0 &&
        videoEl.readyState >= 2 &&
        !videoEl.paused
      ) {
        setHasFrozenFrame(false);
        onValidFrameRenderedRef.current?.();
      }
    };

    const kickPlay = () => {
      if (videoEl.paused) {
        videoEl.play().catch(() => {
          // Muted playsInline video auto-plays on modern browsers; ignore transient abort
        });
      }
      notifyLiveFrameReady();
    };

    if (videoTrack) {
      if (!isMediaStreamTrackAttachedToElement(videoEl, videoTrack.mediaStreamTrack)) {
        captureFrozenFrameSnapshot();
        videoTrack.attach(videoEl);
      }
      kickPlay();

      const underlying = videoTrack.mediaStreamTrack;
      videoEl.addEventListener('loadedmetadata', kickPlay);
      videoEl.addEventListener('loadeddata', notifyLiveFrameReady);
      videoEl.addEventListener('canplay', kickPlay);
      videoEl.addEventListener('playing', notifyLiveFrameReady);
      videoEl.addEventListener('resize', notifyLiveFrameReady);
      underlying?.addEventListener('unmute', kickPlay);

      return () => {
        // Capture last valid decoded frame right before detaching so track swaps / brief
        // unsubscribes never flash a black screen while the replacement track arrives.
        captureFrozenFrameSnapshot();
        videoEl.removeEventListener('loadedmetadata', kickPlay);
        videoEl.removeEventListener('loadeddata', notifyLiveFrameReady);
        videoEl.removeEventListener('canplay', kickPlay);
        videoEl.removeEventListener('playing', notifyLiveFrameReady);
        videoEl.removeEventListener('resize', notifyLiveFrameReady);
        underlying?.removeEventListener('unmute', kickPlay);
        videoTrack.detach(videoEl);
      };
    }

    if (paused) {
      clearFrozenFrameSnapshot();
      if (!videoEl.paused) {
        videoEl.pause();
      }
      videoEl.srcObject = null;
      return undefined;
    }

    if (rawVideoTrack) {
      const stream = new MediaStream([rawVideoTrack]);
      videoEl.srcObject = stream;
      kickPlay();
      const handleVisibilityOrFocus = () => {
        if (
          typeof document === 'undefined' ||
          document.visibilityState !== 'hidden'
        ) {
          kickPlay();
        }
      };
      videoEl.addEventListener('loadedmetadata', kickPlay);
      videoEl.addEventListener('loadeddata', notifyLiveFrameReady);
      videoEl.addEventListener('canplay', kickPlay);
      videoEl.addEventListener('playing', notifyLiveFrameReady);
      rawVideoTrack.addEventListener('unmute', kickPlay);
      window.addEventListener('focus', handleVisibilityOrFocus);
      document.addEventListener('visibilitychange', handleVisibilityOrFocus);

      return () => {
        videoEl.removeEventListener('loadedmetadata', kickPlay);
        videoEl.removeEventListener('loadeddata', notifyLiveFrameReady);
        videoEl.removeEventListener('canplay', kickPlay);
        videoEl.removeEventListener('playing', notifyLiveFrameReady);
        rawVideoTrack.removeEventListener('unmute', kickPlay);
        window.removeEventListener('focus', handleVisibilityOrFocus);
        document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
        if (videoEl.srcObject === stream) {
          videoEl.srcObject = null;
        }
      };
    }

    // No active track right now: capture last valid frame before releasing srcObject if preserving
    captureFrozenFrameSnapshot();
    videoEl.srcObject = null;
    return undefined;
  }, [
    videoTrack,
    videoSid,
    rawVideoTrack,
    rawVideoId,
    paused,
    captureFrozenFrameSnapshot,
    clearFrozenFrameSnapshot,
  ]);

  // Non-destructive recovery nudge: avoids blanking the video surface with detach() when
  // the exact live MediaStreamTrack is already bound to <video>.
  useEffect(() => {
    if (recoveryTrigger <= 0 || paused) return;
    const videoEl = videoRef.current;
    if (!videoEl) return;

    if (videoTrack) {
      if (!isMediaStreamTrackAttachedToElement(videoEl, videoTrack.mediaStreamTrack)) {
        captureFrozenFrameSnapshot();
        videoTrack.attach(videoEl);
      }
      if (videoEl.paused) {
        videoEl.play().catch(() => {});
      }
      return;
    }

    if (rawVideoTrack) {
      if (!isMediaStreamTrackAttachedToElement(videoEl, rawVideoTrack)) {
        videoEl.srcObject = new MediaStream([rawVideoTrack]);
      }
      if (videoEl.paused) {
        videoEl.play().catch(() => {});
      }
    }
  }, [
    recoveryTrigger,
    videoTrack,
    videoSid,
    rawVideoTrack,
    rawVideoId,
    paused,
    captureFrozenFrameSnapshot,
  ]);

  useEffect(() => {
    const audioEl = audioRef.current;
    if (!audioEl || !audioTrack) return;

    audioEl.muted = mutedRef.current;
    try {
      audioEl.volume = Math.max(0, Math.min(1, volumeRef.current));
    } catch {
      // iOS Safari treats HTMLMediaElement.volume as read-only
    }
    audioTrack.attach(audioEl);

    const kickAudioPlay = () => {
      if (mutedRef.current) return;
      if (audioEl.paused) {
        audioEl.play().catch(() => {
          onAudioBlockedRef.current?.();
        });
      }
    };

    audioEl.play().catch(() => {
      if (!mutedRef.current) {
        onAudioBlockedRef.current?.();
      }
    });

    const underlyingAudio = audioTrack.mediaStreamTrack;
    underlyingAudio?.addEventListener('unmute', kickAudioPlay);
    audioEl.addEventListener('canplay', kickAudioPlay);

    return () => {
      underlyingAudio?.removeEventListener('unmute', kickAudioPlay);
      audioEl.removeEventListener('canplay', kickAudioPlay);
      audioTrack.detach(audioEl);
      if (!audioEl.paused) {
        audioEl.pause();
      }
      audioEl.srcObject = null;
    };
  }, [audioTrack, audioSid]);

  useEffect(() => {
    const audioEl = audioRef.current;
    if (!audioEl || !audioTrack || audioUnlockTrigger <= 0) return;
    audioEl.play().catch(() => {
      onAudioBlockedRef.current?.();
    });
  }, [audioTrack, audioUnlockTrigger]);

  useEffect(() => {
    const audioEl = audioRef.current;
    if (!audioEl) return;
    audioEl.muted = muted;
    try {
      audioEl.volume = Math.max(0, Math.min(1, volume));
    } catch {
      // iOS Safari treats HTMLMediaElement.volume as read-only
    }
    if (!muted && audioEl.paused && audioEl.srcObject) {
      audioEl.play().catch(() => {
        onAudioBlockedRef.current?.();
      });
    }
  }, [muted, volume]);

  return (
    <div className={`relative w-full h-full bg-black overflow-hidden ${className}`}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        disableRemotePlayback
        disablePictureInPicture={false}
        className="stable-video-element w-full h-full object-contain bg-black"
      />
      <canvas
        ref={frozenCanvasRef}
        aria-hidden="true"
        className={`pointer-events-none absolute inset-0 w-full h-full object-contain transition-opacity duration-150 ${
          preserveLastFrame && hasFrozenFrame ? 'opacity-100' : 'opacity-0'
        }`}
      />
      <audio ref={audioRef} autoPlay playsInline aria-hidden="true" className="sr-only" />
    </div>
  );
});
