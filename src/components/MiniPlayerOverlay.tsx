import { useEffect, useRef, useState } from 'react';
import type { RemoteTrack } from 'livekit-client';
import {
  CornerUpLeft,
  Eye,
  EyeOff,
  Maximize2,
  Pause,
  Play,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';

interface MiniPlayerOverlayProps {
  videoTrack: RemoteTrack | null;
  title: string;
  hotkeyLabel?: string;
  volume: number;
  muted: boolean;
  localPaused?: boolean;
  onToggleMute: () => void;
  onChangeVolume: (next: number) => void;
  onTogglePlayPause?: () => void;
  onReturnToNormal: () => void;
  onCloseMiniPlayer: () => void;
}

/**
 * In-page draggable & corner-resizable Mini Black fallback.
 * Reuses the exact existing LiveKit RemoteTrack without opening a second connection.
 * Audio stays synced via WatchView's single <audio> element.
 */
export function MiniPlayerOverlay({
  videoTrack,
  title,
  hotkeyLabel,
  volume,
  muted,
  localPaused = false,
  onToggleMute,
  onChangeVolume,
  onTogglePlayPause,
  onReturnToNormal,
  onCloseMiniPlayer,
}: MiniPlayerOverlayProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [size, setSize] = useState<{ width: number; height: number }>({
    width: 340,
    height: 215,
  });
  const [pos, setPos] = useState<{ x: number; y: number }>(() => {
    if (typeof window === 'undefined') return { x: 20, y: 20 };
    return {
      x: Math.max(16, window.innerWidth - 364),
      y: Math.max(16, window.innerHeight - 275),
    };
  });

  const dragStateRef = useRef<{
    mode: 'drag' | 'resize';
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
  } | null>(null);

  const videoSid = videoTrack?.sid ?? null;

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

  useEffect(() => {
    function handlePointerMove(e: PointerEvent) {
      const st = dragStateRef.current;
      if (!st) return;

      const dx = e.clientX - st.startX;
      const dy = e.clientY - st.startY;

      if (st.mode === 'drag') {
        const maxX = Math.max(12, window.innerWidth - st.origW - 12);
        const maxY = Math.max(12, window.innerHeight - st.origH - 12);
        setPos({
          x: Math.min(maxX, Math.max(12, st.origX + dx)),
          y: Math.min(maxY, Math.max(12, st.origY + dy)),
        });
      } else {
        const nextW = Math.min(580, Math.max(250, st.origW + dx));
        const nextH = Math.round(nextW * (9 / 16)) + 34;
        setSize({ width: nextW, height: nextH });
      }
    }

    function handlePointerUp() {
      dragStateRef.current = null;
    }

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, []);

  return (
    <div
      role="region"
      aria-label="Mini Black"
      style={{
        left: `${pos.x}px`,
        top: `${pos.y}px`,
        width: `${size.width}px`,
        height: `${size.height}px`,
      }}
      className="bs-fx-mini bs-fx-border fixed z-50 rounded-2xl border border-[#DC2626]/45 bg-[#090607] shadow-[0_18px_50px_rgba(0,0,0,0.85),0_0_24px_rgba(220,38,38,0.2)] flex flex-col overflow-hidden select-none"
    >
      {/* Draggable Title Bar */}
      <div
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          dragStateRef.current = {
            mode: 'drag',
            startX: e.clientX,
            startY: e.clientY,
            origX: pos.x,
            origY: pos.y,
            origW: size.width,
            origH: size.height,
          };
        }}
        className="h-9 px-2.5 bg-[#140A0D] border-b border-white/[0.08] flex items-center justify-between gap-2 cursor-move shrink-0"
      >
        <div className="min-w-0 flex items-center gap-1.5">
          <span className="px-1.5 py-0.5 rounded bg-[#DC2626]/20 border border-[#DC2626]/40 text-[9px] font-bold uppercase tracking-wider text-[#FCA5A5] shrink-0">
            Mini Black
          </span>
          <span className="text-[11px] font-semibold text-white truncate">
            {title}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setControlsVisible((prev) => !prev)}
            title={controlsVisible ? 'Ocultar controles' : 'Mostrar controles'}
            aria-label={controlsVisible ? 'Ocultar controles' : 'Mostrar controles'}
            className="w-6 h-6 rounded-md text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center cursor-pointer"
          >
            {controlsVisible ? (
              <EyeOff className="w-3.5 h-3.5" />
            ) : (
              <Eye className="w-3.5 h-3.5 text-[#EF4444]" />
            )}
          </button>
          <button
            type="button"
            onClick={onReturnToNormal}
            title={
              hotkeyLabel
                ? `Voltar ao player normal (${hotkeyLabel})`
                : 'Voltar ao player normal'
            }
            aria-label="Voltar ao player normal"
            className="w-6 h-6 rounded-md text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onCloseMiniPlayer}
            title="Fechar Mini Black"
            aria-label="Fechar Mini Black"
            className="w-6 h-6 rounded-md text-[#A1A1AA] hover:text-[#EF4444] hover:bg-white/[0.08] inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Video Surface */}
      <div className="relative flex-1 bg-black overflow-hidden">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          disableRemotePlayback
          className="stable-video-element w-full h-full object-contain bg-black"
        />

        {/* Bottom Audio & Return Controls Overlay */}
        {controlsVisible && (
          <div className="absolute inset-x-0 bottom-0 px-2.5 py-1.5 bg-gradient-to-t from-black/90 to-transparent flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {onTogglePlayPause && (
                <button
                  type="button"
                  onClick={onTogglePlayPause}
                  aria-label={localPaused ? 'Continuar reprodução' : 'Pausar reprodução'}
                  className="w-7 h-7 rounded-md bg-black/50 hover:bg-white/[0.15] text-white inline-flex items-center justify-center cursor-pointer"
                >
                  {localPaused ? (
                    <Play className="w-3.5 h-3.5 text-[#EF4444] fill-current" />
                  ) : (
                    <Pause className="w-3.5 h-3.5 text-white" />
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={onToggleMute}
                aria-label={muted ? 'Ativar som' : 'Silenciar'}
                className="w-7 h-7 rounded-md bg-black/50 hover:bg-white/[0.15] text-white inline-flex items-center justify-center cursor-pointer"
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
                className="w-16 accent-[#DC2626] cursor-pointer"
              />
            </div>

            <button
              type="button"
              onClick={onReturnToNormal}
              className="bs-fx-btn min-h-[26px] px-2.5 py-1 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-[10px] font-semibold text-white inline-flex items-center gap-1 shadow-[0_0_12px_rgba(220,38,38,0.35)] transition-colors cursor-pointer"
            >
              <CornerUpLeft className="w-3 h-3" />
              Voltar ao player
            </button>
          </div>
        )}

        {/* Bottom-right Resize Handle */}
        <div
          role="separator"
          aria-label="Redimensionar Mini Black"
          onPointerDown={(e) => {
            e.stopPropagation();
            dragStateRef.current = {
              mode: 'resize',
              startX: e.clientX,
              startY: e.clientY,
              origX: pos.x,
              origY: pos.y,
              origW: size.width,
              origH: size.height,
            };
          }}
          className="absolute right-0 bottom-0 w-4 h-4 cursor-nwse-resize flex items-end justify-end p-0.5"
        >
          <span className="w-2 h-2 border-r-2 border-b-2 border-[#EF4444]/80" />
        </div>
      </div>
    </div>
  );
}
