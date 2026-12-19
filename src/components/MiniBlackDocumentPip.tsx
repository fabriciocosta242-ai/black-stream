import { useEffect, useRef, useState } from 'react';
import type { RemoteTrack } from 'livekit-client';
import {
  CornerUpLeft,
  Eye,
  EyeOff,
  Pause,
  Play,
  RefreshCw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  PresentedFrameTimingTracker,
  type PresentedFrameTimingSnapshot,
} from '../lib/webStreamOptimization';

export type MiniBlackQualityValue = 'auto' | '480p' | '720p' | '1080p' | '1440p' | '2160p';

interface MiniBlackDocumentPipProps {
  videoTrack: RemoteTrack | null;
  title: string;
  hotkeyLabel: string;
  muted: boolean;
  volume: number;
  localPaused: boolean;
  canPlaybackAudio: boolean;
  hasAudioTrack: boolean;
  selectedQuality: MiniBlackQualityValue;
  availableQualities: Array<{ value: MiniBlackQualityValue; label: string }>;
  resolutionText: string;
  fpsText: string;
  connectionLabel: string;
  isReconnecting: boolean;
  onToggleMute: () => void;
  onChangeVolume: (next: number) => void;
  onUnlockAudio: () => void;
  onTogglePlayPause: () => void;
  onSelectQuality: (q: MiniBlackQualityValue) => void;
  onSafeReconnect: () => void;
  onReturnToNormal: () => void;
  onClose: () => void;
  onVideoElement?: (el: HTMLVideoElement | null) => void;
  onPresentedTiming?: (snapshot: PresentedFrameTimingSnapshot | null) => void;
}

export function MiniBlackDocumentPip({
  videoTrack,
  title,
  hotkeyLabel,
  muted,
  volume,
  localPaused,
  canPlaybackAudio,
  hasAudioTrack,
  selectedQuality,
  availableQualities,
  resolutionText,
  fpsText,
  connectionLabel,
  isReconnecting,
  onToggleMute,
  onChangeVolume,
  onUnlockAudio,
  onTogglePlayPause,
  onSelectQuality,
  onSafeReconnect,
  onReturnToNormal,
  onClose,
  onVideoElement,
  onPresentedTiming,
}: MiniBlackDocumentPipProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [independentPresentedFps, setIndependentPresentedFps] = useState<number | null>(
    null,
  );
  const onPresentedTimingRef = useRef(onPresentedTiming);
  onPresentedTimingRef.current = onPresentedTiming;
  const videoSid = videoTrack?.sid ?? null;

  useEffect(() => {
    const el = videoRef.current;
    onVideoElement?.(el);
    return () => {
      onVideoElement?.(null);
    };
  }, [onVideoElement]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !videoTrack) return undefined;

    const kickPlay = () => {
      if (!localPaused && el.paused) {
        el.play().catch(() => {});
      }
    };

    videoTrack.attach(el);
    kickPlay();
    const underlying = videoTrack.mediaStreamTrack;
    el.addEventListener('loadedmetadata', kickPlay);
    el.addEventListener('canplay', kickPlay);
    underlying?.addEventListener('unmute', kickPlay);

    return () => {
      el.removeEventListener('loadedmetadata', kickPlay);
      el.removeEventListener('canplay', kickPlay);
      underlying?.removeEventListener('unmute', kickPlay);
      videoTrack.detach(el);
    };
  }, [videoTrack, videoSid, localPaused]);

  // Independent real presented FPS measurement directly on the Mini Tela <video> element
  // (zero re-capture, zero JPEG, never reuses main player FPS or received FPS).
  useEffect(() => {
    const el = videoRef.current as
      | (HTMLVideoElement & {
          requestVideoFrameCallback?: (
            cb: (now: number, metadata: { presentedFrames?: number }) => void,
          ) => number;
          cancelVideoFrameCallback?: (handle: number) => void;
        })
      | null;
    if (!el || !videoTrack || localPaused) {
      setIndependentPresentedFps(null);
      onPresentedTimingRef.current?.(null);
      return undefined;
    }

    const tracker = new PresentedFrameTimingTracker(180);
    let active = true;
    let rvfcHandle: number | null = null;
    let lastEmitAt = 0;

    const scheduleRvfc = () => {
      if (!active || typeof el.requestVideoFrameCallback !== 'function') return;
      rvfcHandle = el.requestVideoFrameCallback((now, metadata) => {
        if (!active) return;
        tracker.recordPresentation(now, metadata?.presentedFrames);
        const wallNow = Date.now();
        if (wallNow - lastEmitAt >= 500) {
          lastEmitAt = wallNow;
          const snap = tracker.getSnapshot();
          setIndependentPresentedFps(
            snap.presentedFps !== null ? Math.round(snap.presentedFps) : null,
          );
          onPresentedTimingRef.current?.(snap.sampleCount > 0 ? snap : null);
        }
        scheduleRvfc();
      });
    };

    scheduleRvfc();

    // Stall detector: if no frame is presented for >2s while unpaused, publish 0 FPS honestly
    const watchdog = window.setInterval(() => {
      if (!active) return;
      const wallNow = Date.now();
      if (lastEmitAt > 0 && wallNow - lastEmitAt > 2000) {
        setIndependentPresentedFps(0);
        onPresentedTimingRef.current?.({
          presentedFps: 0,
          frameTimeP50Ms: null,
          frameTimeP95Ms: null,
          frameTimeP99Ms: null,
          sampleCount: 0,
        });
      }
    }, 1000);

    return () => {
      active = false;
      window.clearInterval(watchdog);
      if (rvfcHandle !== null && typeof el.cancelVideoFrameCallback === 'function') {
        try {
          el.cancelVideoFrameCallback(rvfcHandle);
        } catch {
          // ignore
        }
      }
      tracker.reset();
      onPresentedTimingRef.current?.(null);
    };
  }, [videoTrack, videoSid, localPaused]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (localPaused) {
      try {
        el.pause();
      } catch {
        // ignore
      }
    } else if (el.paused) {
      el.play().catch(() => {});
    }
  }, [localPaused]);

  const effectiveFpsLabel =
    independentPresentedFps !== null
      ? `${independentPresentedFps} FPS (Mini Tela)`
      : fpsText;

  return (
    <div className="h-screen w-screen bg-[#060608] text-[#F7F7F8] flex flex-col overflow-hidden select-none">
      {/* Top Bar (frameless Electron drag strip, buttons stay clickable via .bs-window-drag) */}
      {controlsVisible && (
        <header className="bs-window-drag shrink-0 flex items-center justify-between gap-2 px-2.5 py-1.5 bg-[#12080B] border-b border-white/[0.1]">
          <div className="min-w-0 flex items-center gap-1.5">
            <span className="px-1.5 py-0.5 rounded bg-[#DC2626]/20 border border-[#DC2626]/45 text-[9px] font-bold uppercase tracking-wider text-[#FCA5A5] shrink-0">
              Mini Tela
            </span>
            <span className="text-[11px] font-semibold text-white truncate">
              {title}
            </span>
            <span className="hidden sm:inline text-[10px] font-mono-tabular text-[#A1A1AA] shrink-0">
              {resolutionText} · {effectiveFpsLabel}
            </span>
          </div>

          <div className="bs-no-drag flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setControlsVisible(false)}
              title="Ocultar controles"
              aria-label="Ocultar controles da Mini Tela"
              className="w-7 h-7 rounded-md bg-white/[0.05] hover:bg-white/[0.12] text-[#D4D4D8] hover:text-white inline-flex items-center justify-center cursor-pointer"
            >
              <EyeOff className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={onReturnToNormal}
              title={
                hotkeyLabel
                  ? `Voltar ao player normal (${hotkeyLabel})`
                  : 'Voltar ao player normal'
              }
              className="h-7 px-2.5 rounded-md bg-[#DC2626] hover:bg-[#EF4444] text-[11px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <CornerUpLeft className="w-3 h-3" />
              Voltar ao player
            </button>

            <button
              type="button"
              onClick={onClose}
              title="Fechar Mini Tela"
              aria-label="Fechar Mini Tela"
              className="w-7 h-7 rounded-md bg-white/[0.05] hover:bg-[#DC2626]/30 text-[#D4D4D8] hover:text-white inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </header>
      )}

      {/* Video Stage */}
      <div className="relative flex-1 bg-black flex items-center justify-center overflow-hidden">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          disableRemotePlayback
          className="stable-video-element w-full h-full object-contain bg-black"
        />

        {localPaused && (
          <div className="absolute inset-0 bg-black/65 flex flex-col items-center justify-center gap-2 px-3 text-center">
            <p className="text-xs font-semibold text-white">Reprodução pausada</p>
            <button
              type="button"
              onClick={onTogglePlayPause}
              className="h-8 px-3 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Continuar
            </button>
          </div>
        )}

        {!controlsVisible && (
          <div className="absolute top-2 right-2 flex items-center gap-1 opacity-75 hover:opacity-100 transition-opacity">
            <button
              type="button"
              onClick={() => setControlsVisible(true)}
              title="Mostrar controles"
              aria-label="Mostrar controles do Mini Black"
              className="h-7 px-2 rounded-md bg-black/80 border border-white/15 text-[11px] font-medium text-white inline-flex items-center gap-1 cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5 text-[#EF4444]" />
              Controles
            </button>
            <button
              type="button"
              onClick={onReturnToNormal}
              title="Voltar ao player normal"
              aria-label="Voltar ao player normal"
              className="h-7 px-2 rounded-md bg-[#DC2626]/90 hover:bg-[#EF4444] text-[11px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer"
            >
              <CornerUpLeft className="w-3 h-3" />
              Voltar
            </button>
          </div>
        )}

        {!canPlaybackAudio && hasAudioTrack && (
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10">
            <button
              type="button"
              onClick={onUnlockAudio}
              className="h-8 px-3.5 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white inline-flex items-center gap-1.5 shadow-lg cursor-pointer whitespace-nowrap"
            >
              <Volume2 className="w-3.5 h-3.5" />
              Ativar áudio
            </button>
          </div>
        )}
      </div>

      {/* Bottom Controls */}
      {controlsVisible && (
        <footer className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 bg-[#0D090B] border-t border-white/[0.08]">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onTogglePlayPause}
              title={localPaused ? 'Continuar' : 'Pausar'}
              aria-label={localPaused ? 'Continuar reprodução' : 'Pausar reprodução'}
              className="w-7 h-7 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-white inline-flex items-center justify-center cursor-pointer"
            >
              {localPaused ? (
                <Play className="w-3.5 h-3.5 text-[#EF4444] fill-current" />
              ) : (
                <Pause className="w-3.5 h-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={onToggleMute}
              title={muted ? 'Ativar som' : 'Silenciar'}
              aria-label={muted ? 'Ativar som' : 'Silenciar'}
              className="w-7 h-7 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-white inline-flex items-center justify-center cursor-pointer"
            >
              {muted || volume === 0 ? (
                <VolumeX className="w-3.5 h-3.5 text-[#A1A1AA]" />
              ) : (
                <Volume2 className="w-3.5 h-3.5 text-[#EF4444]" />
              )}
            </button>

            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => onChangeVolume(Number(e.target.value))}
              aria-label="Volume do Mini Black"
              className="w-16 sm:w-20 accent-[#DC2626] cursor-pointer"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <select
              aria-label="Qualidade no Mini Black"
              value={selectedQuality}
              onChange={(e) =>
                onSelectQuality(e.target.value as MiniBlackQualityValue)
              }
              className="h-7 rounded-md border border-white/[0.12] bg-[#160F12] px-1.5 text-[11px] font-semibold text-white focus:outline-none focus:border-[#DC2626] cursor-pointer"
            >
              {availableQualities.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={isReconnecting}
              onClick={onSafeReconnect}
              title={`Reconectar (${connectionLabel})`}
              aria-label="Reconectar à transmissão"
              className="h-7 px-2 rounded-md border border-white/[0.12] bg-white/[0.05] hover:bg-white/[0.1] text-[11px] text-[#E4E4E7] inline-flex items-center gap-1 cursor-pointer disabled:opacity-45"
            >
              <RefreshCw
                className={`w-3 h-3 text-[#EF4444] ${isReconnecting ? 'animate-spin' : ''}`}
              />
              <span className="hidden sm:inline">Reconectar</span>
            </button>
          </div>
        </footer>
      )}
    </div>
  );
}
