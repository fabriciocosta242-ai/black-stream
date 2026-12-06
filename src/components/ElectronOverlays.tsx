import { useEffect, useState } from 'react';
import {
  Activity,
  CornerUpLeft,
  Minus,
  Plus,
  RefreshCw,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  ElectronMiniBlackSyncState,
  ElectronOverlaySyncState,
} from '../lib/overlayHotkey';
import { formatStreamQualityLabel, type StreamQuality } from '../shared/types';

export function ElectronOverlayHud() {
  const [state, setState] = useState<ElectronOverlaySyncState>({
    live: false,
    quality: '1080p',
    supportedQualities: ['480p', '720p', '1080p'],
    currentFps: null,
    currentResolution: '—',
    hasAudioTrack: false,
    outgoingAudioMuted: false,
    outgoingAudioVolume: 1,
    hotkeyLabel: 'F10',
    confirmingStop: false,
  });

  useEffect(() => {
    document.documentElement.style.backgroundColor = 'transparent';
    document.body.style.backgroundColor = 'transparent';
    const bridge = window.blackStreamDesktop;
    if (!bridge?.onElectronOverlayState) return undefined;
    return bridge.onElectronOverlayState((next) => {
      if (next) setState(next);
    });
  }, []);

  const sendCmd = (type: string, payload?: unknown) => {
    window.blackStreamDesktop?.sendElectronOverlayCommand?.({ type, payload });
  };

  const volumePercent = Math.round(
    (state.outgoingAudioMuted ? 0 : (state.outgoingAudioVolume ?? 1)) * 100,
  );
  const qualities = (state.supportedQualities ?? ['480p', '720p', '1080p']) as StreamQuality[];

  return (
    <div className="min-h-screen w-full p-2 bg-transparent text-[#F7F7F8] select-none">
      <aside className="bs-fx-floating bs-fx-border w-full rounded-2xl border border-[#DC2626]/45 bg-[#090709]/95 shadow-[0_20px_50px_rgba(0,0,0,0.88)] overflow-hidden">
        <div
          className="px-3.5 py-2.5 border-b border-white/[0.08] bg-[#13080B]/95 flex items-center justify-between gap-2"
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2 h-2 rounded-full bg-[#EF4444] animate-pulse shrink-0" />
            <span className="text-xs font-semibold tracking-wider uppercase text-white truncate">
              Painel Rápido
            </span>
          </div>

          <div
            className="flex items-center gap-1.5 shrink-0"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          >
            <span className="px-1.5 py-0.5 rounded bg-black/50 border border-white/[0.1] text-[10px] font-mono-tabular text-[#D4D4D8]">
              {state.hotkeyLabel || 'F10'}
            </span>
            <button
              type="button"
              onClick={() => sendCmd('close-overlay')}
              aria-label="Fechar painel"
              className="w-6 h-6 rounded-md text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="p-3.5 space-y-3 text-xs">
          <div className="rounded-xl border border-white/[0.08] bg-[#060506]/90 px-3 py-2 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#E4E4E7]">
              <Activity className="w-3.5 h-3.5 text-[#EF4444]" />
              {state.live ? 'Ao vivo' : 'Em espera'}
            </span>
            <span className="font-mono-tabular text-[#D4D4D8]">
              {state.currentResolution || '—'} ·{' '}
              {state.currentFps ? `${state.currentFps} FPS` : '— FPS'}
            </span>
          </div>

          <div className="rounded-xl border border-white/[0.08] bg-[#060506]/90 p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[#A1A1AA]">
                Áudio transmitido
              </span>
              <span className="font-mono-tabular text-white font-semibold">
                {state.hasAudioTrack ? `${volumePercent}%` : 'Sem faixa'}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!state.hasAudioTrack}
                onClick={() => sendCmd('toggle-mute')}
                className={`flex-1 min-h-[30px] px-2 rounded-lg font-semibold inline-flex items-center justify-center gap-1 cursor-pointer disabled:opacity-45 ${
                  state.outgoingAudioMuted
                    ? 'bg-[#3B0D14] text-[#FCA5A5] border border-[#EF4444]/50'
                    : 'bg-[#150E10] text-white border border-white/[0.1] hover:bg-white/[0.08]'
                }`}
              >
                {state.outgoingAudioMuted ? (
                  <>
                    <VolumeX className="w-3.5 h-3.5 text-[#EF4444]" />
                    Mudo
                  </>
                ) : (
                  <>
                    <Volume2 className="w-3.5 h-3.5 text-[#EF4444]" />
                    Ativo
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={!state.hasAudioTrack}
                onClick={() =>
                  sendCmd(
                    'set-volume',
                    Math.max(0, (state.outgoingAudioVolume ?? 1) - 0.1),
                  )
                }
                aria-label="Diminuir volume"
                className="w-7 h-[30px] rounded-lg border border-white/[0.1] bg-[#150E10] text-white inline-flex items-center justify-center cursor-pointer disabled:opacity-45"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!state.hasAudioTrack}
                onClick={() =>
                  sendCmd(
                    'set-volume',
                    Math.min(1, (state.outgoingAudioVolume ?? 1) + 0.1),
                  )
                }
                aria-label="Aumentar volume"
                className="w-7 h-[30px] rounded-lg border border-white/[0.1] bg-[#150E10] text-white inline-flex items-center justify-center cursor-pointer disabled:opacity-45"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-white/[0.08] bg-[#060506]/90 p-2.5 space-y-2">
            <span className="block text-[11px] font-medium text-[#A1A1AA]">
              Qualidade
            </span>
            <div className="grid grid-cols-3 gap-1">
              {qualities.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => sendCmd('set-quality', q)}
                  className={`min-h-[28px] rounded-lg text-[11px] font-semibold font-mono-tabular cursor-pointer ${
                    state.quality === q
                      ? 'bg-[#DC2626] text-white'
                      : 'bg-[#140E10] text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  {formatStreamQualityLabel(q)}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => sendCmd('switch-source')}
            className="w-full min-h-[34px] px-3 rounded-xl border border-white/[0.12] bg-[#140E10] hover:bg-white/[0.08] text-white font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#EF4444]" />
            Trocar compartilhamento
          </button>

          {state.confirmingStop ? (
            <div className="rounded-xl border border-[#EF4444]/60 bg-[#260B11] p-2.5 space-y-2">
              <p className="text-[11px] text-[#FCA5A5] font-medium">
                Confirmar encerramento da transmissão?
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => sendCmd('cancel-stop')}
                  className="min-h-[30px] rounded-lg border border-white/[0.12] bg-[#120D0F] text-white font-medium cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => sendCmd('confirm-stop')}
                  className="min-h-[30px] rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold cursor-pointer"
                >
                  Encerrar
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => sendCmd('request-stop')}
              className="w-full min-h-[36px] px-3 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              ENCERRAR TRANSMISSÃO
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}

export function ElectronMiniBlackHud() {
  const [state, setState] = useState<ElectronMiniBlackSyncState>({
    active: true,
    title: 'BLACK STREAM',
    hotkeyLabel: 'I',
    returnHotkeyLabel: 'Shift+I',
    muted: false,
    volume: 1,
  });
  const [frameSrc, setFrameSrc] = useState<string | null>(null);

  useEffect(() => {
    const bridge = window.blackStreamDesktop;
    if (!bridge) return undefined;
    const disposeState = bridge.onElectronMiniBlackState?.((next) => {
      if (next) setState(next);
    });
    const disposeFrame = bridge.onElectronMiniBlackFrame?.((dataUrl) => {
      if (typeof dataUrl === 'string' && dataUrl) {
        setFrameSrc(dataUrl);
      }
    });
    return () => {
      disposeState?.();
      disposeFrame?.();
    };
  }, []);

  const sendCmd = (type: string, payload?: unknown) => {
    window.blackStreamDesktop?.sendElectronMiniBlackCommand?.({ type, payload });
  };

  const vol = state.muted ? 0 : (state.volume ?? 1);

  return (
    <div className="h-screen w-screen bg-[#060608] text-[#F7F7F8] flex flex-col overflow-hidden border border-[#DC2626]/50 select-none">
      <div
        className="px-2.5 py-1.5 bg-[#12080B] border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="w-2 h-2 rounded-full bg-[#EF4444] shrink-0" />
          <span className="text-[11px] font-semibold text-white truncate">
            Mini Black · {state.title || 'BLACK STREAM'}
          </span>
        </div>

        <div
          className="flex items-center gap-1 shrink-0"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <button
            type="button"
            onClick={() => sendCmd('return-focus')}
            title={`Voltar ao player normal (${state.returnHotkeyLabel || 'Shift+I'})`}
            className="px-2 py-1 rounded bg-[#DC2626] hover:bg-[#EF4444] text-[10px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer"
          >
            <CornerUpLeft className="w-3 h-3" />
            Voltar ao player
          </button>
          <button
            type="button"
            onClick={() => sendCmd('close')}
            aria-label="Fechar Mini Black"
            className="w-6 h-6 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[#D4D4D8] inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div className="flex-1 bg-black flex items-center justify-center overflow-hidden relative">
        {frameSrc ? (
          <img
            src={frameSrc}
            alt="Mini Black"
            className="w-full h-full object-contain pointer-events-none"
          />
        ) : (
          <span className="text-xs text-[#A1A1AA]">
            Sincronizando vídeo do Mini Black...
          </span>
        )}
      </div>

      <div className="px-2.5 py-1.5 bg-[#0C080A] border-t border-white/[0.08] flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => sendCmd('toggle-mute')}
          aria-label={state.muted ? 'Ativar som' : 'Silenciar'}
          className="w-7 h-7 rounded bg-white/[0.06] hover:bg-white/[0.12] text-white inline-flex items-center justify-center cursor-pointer shrink-0"
        >
          {vol === 0 ? (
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
          value={vol}
          onChange={(e) => sendCmd('set-volume', Number(e.target.value))}
          aria-label="Volume do Mini Black"
          className="flex-1 accent-[#DC2626] cursor-pointer"
        />
        <span className="text-[10px] font-mono-tabular text-[#A1A1AA] w-8 text-right">
          {Math.round(vol * 100)}%
        </span>
      </div>
    </div>
  );
}
