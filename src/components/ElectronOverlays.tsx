import { useEffect, useState } from 'react';
import {
  Activity,
  AppWindow,
  Check,
  Copy,
  CornerUpLeft,
  KeyRound,
  LogIn,
  Minus,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Square,
  Users,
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
    connecting: false,
    quality: '1080p',
    supportedQualities: ['480p', '720p', '1080p'],
    currentFps: null,
    currentResolution: '—',
    hasAudioTrack: false,
    outgoingAudioMuted: false,
    outgoingAudioVolume: 1,
    hotkeyLabel: 'F10',
    confirmingStop: false,
    isAuthenticated: false,
    userName: null,
    selectedMode: 'guest-private',
    activeMode: 'guest-private',
    inviteCode: null,
    viewerCount: 0,
    audioNotice: null,
    statusMessage: null,
  });
  const [copiedCode, setCopiedCode] = useState(false);

  useEffect(() => {
    document.documentElement.style.backgroundColor = 'transparent';
    document.body.style.backgroundColor = 'transparent';
    const bridge = window.blackStreamDesktop;
    if (!bridge?.onElectronOverlayState) return undefined;
    return bridge.onElectronOverlayState((next) => {
      if (next) setState(next);
    });
  }, []);

  useEffect(() => {
    if (!copiedCode) return undefined;
    const timer = window.setTimeout(() => setCopiedCode(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copiedCode]);

  const sendCmd = (type: string, payload?: unknown) => {
    window.blackStreamDesktop?.sendElectronOverlayCommand?.({ type, payload });
  };

  const handleCopyInviteCode = async () => {
    const code = state.inviteCode?.trim();
    if (!code) return;
    try {
      if (window.blackStreamDesktop?.copyTextToClipboard) {
        const res = await window.blackStreamDesktop.copyTextToClipboard(code);
        if (res?.ok) {
          setCopiedCode(true);
          return;
        }
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
        setCopiedCode(true);
      }
    } catch {
      // Clipboard access can fail in restricted environments; ignore gracefully.
    }
  };

  const volumePercent = Math.round(
    (state.outgoingAudioMuted ? 0 : (state.outgoingAudioVolume ?? 1)) * 100,
  );
  const qualities = (state.supportedQualities ?? ['480p', '720p', '1080p']) as StreamQuality[];
  const isAuthenticated = Boolean(state.isAuthenticated);
  const selectedMode: 'friends' | 'guest-private' =
    state.selectedMode ?? (isAuthenticated ? 'friends' : 'guest-private');
  const activeMode: 'friends' | 'guest-private' = state.activeMode ?? selectedMode;
  const friendsNeedsLogin = selectedMode === 'friends' && !isAuthenticated;
  const isLive = Boolean(state.live);
  const isConnecting = Boolean(state.connecting) && !isLive;
  const viewerCount = typeof state.viewerCount === 'number' ? state.viewerCount : 0;

  return (
    <div className="min-h-screen w-full p-2 bg-transparent text-[#F7F7F8] select-none">
      <aside className="bs-fx-floating bs-fx-border w-full rounded-2xl border border-[#DC2626]/45 bg-[#090709]/95 shadow-[0_20px_50px_rgba(0,0,0,0.88)] overflow-hidden">
        <div
          className="px-3.5 py-2.5 border-b border-white/[0.08] bg-[#13080B]/95 flex items-center justify-between gap-2"
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                isLive
                  ? 'bg-[#EF4444] animate-pulse'
                  : isConnecting
                    ? 'bg-[#F59E0B] animate-pulse'
                    : 'bg-[#71717A]'
              }`}
            />
            <span className="text-xs font-semibold tracking-wider uppercase text-white truncate">
              BLACK STREAM · Mini Painel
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
              aria-label="Ocultar mini painel"
              className="w-6 h-6 rounded-md text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="p-3.5 space-y-2.5 text-xs">
          {/* Status + conta */}
          <div className="rounded-xl border border-white/[0.08] bg-[#060506]/90 px-3 py-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-semibold text-white">
                <Activity
                  className={`w-3.5 h-3.5 ${
                    isLive
                      ? 'text-[#EF4444]'
                      : isConnecting
                        ? 'text-[#F59E0B]'
                        : 'text-[#A1A1AA]'
                  }`}
                />
                {isLive ? 'AO VIVO' : isConnecting ? 'Conectando...' : 'Em espera'}
              </span>
              {isLive ? (
                <span className="font-mono-tabular text-[11px] text-[#D4D4D8]">
                  {state.currentResolution || '—'} ·{' '}
                  {state.currentFps ? `${state.currentFps} FPS` : '— FPS'}
                </span>
              ) : (
                <span className="text-[11px] text-[#A1A1AA] truncate max-w-[140px]">
                  {isAuthenticated
                    ? state.userName || 'Conta ativa'
                    : 'Modo convidado'}
                </span>
              )}
            </div>

            {isLive && (
              <div className="flex items-center justify-between gap-2 text-[11px] text-[#A1A1AA] pt-1 border-t border-white/[0.06]">
                <span className="inline-flex items-center gap-1 text-[#E4E4E7]">
                  {activeMode === 'friends' ? (
                    <>
                      <Users className="w-3 h-3 text-[#EF4444]" />
                      Somente amigos
                    </>
                  ) : (
                    <>
                      <KeyRound className="w-3 h-3 text-[#EF4444]" />
                      Privada por código
                    </>
                  )}
                </span>
                <span className="font-mono-tabular text-[#D4D4D8]">
                  {viewerCount} {viewerCount === 1 ? 'espectador' : 'espectadores'}
                </span>
              </div>
            )}
          </div>

          {!isLive ? (
            <>
              {/* Seleção de modo antes da live */}
              <div className="rounded-xl border border-white/[0.08] bg-[#060506]/90 p-2.5 space-y-2">
                <span className="block text-[11px] font-medium text-[#A1A1AA]">
                  Modo da transmissão
                </span>
                <div className="grid grid-cols-1 gap-1.5">
                  <button
                    type="button"
                    disabled={isConnecting}
                    onClick={() => sendCmd('set-broadcast-mode', 'friends')}
                    className={`w-full min-h-[34px] px-2.5 py-1.5 rounded-lg border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-50 ${
                      selectedMode === 'friends'
                        ? 'border-[#DC2626] bg-[#220A0F] text-white'
                        : 'border-white/[0.08] bg-[#120D0F] text-[#D4D4D8] hover:bg-white/[0.06]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <Users className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
                      <span className="font-medium truncate">Transmitir para amigos</span>
                    </span>
                    {!isAuthenticated && (
                      <span className="text-[10px] text-[#FCA5A5] shrink-0">
                        Requer login
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={isConnecting}
                    onClick={() => sendCmd('set-broadcast-mode', 'guest-private')}
                    className={`w-full min-h-[34px] px-2.5 py-1.5 rounded-lg border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-50 ${
                      selectedMode === 'guest-private'
                        ? 'border-[#DC2626] bg-[#220A0F] text-white'
                        : 'border-white/[0.08] bg-[#120D0F] text-[#D4D4D8] hover:bg-white/[0.06]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <KeyRound className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
                      <span className="font-medium truncate">
                        Transmissão privada por código
                      </span>
                    </span>
                    <span className="text-[10px] text-[#A1A1AA] shrink-0">
                      App + Site
                    </span>
                  </button>
                </div>

                {friendsNeedsLogin && (
                  <div className="rounded-lg border border-[#EF4444]/35 bg-[#1D0A0E] p-2 space-y-1.5">
                    <p className="text-[11px] text-[#FCA5A5] leading-snug">
                      Entre na sua conta para transmitir somente para seus amigos, ou use o
                      modo privado por código.
                    </p>
                    <button
                      type="button"
                      onClick={() => sendCmd('open-account')}
                      className="w-full min-h-[28px] px-2.5 rounded-md bg-white/[0.08] hover:bg-white/[0.14] text-white font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <LogIn className="w-3 h-3 text-[#EF4444]" />
                      Entrar na conta
                    </button>
                  </div>
                )}
              </div>

              {state.statusMessage && (
                <p className="text-[11px] text-[#A1A1AA] px-1 leading-snug">
                  {state.statusMessage}
                </p>
              )}

              <button
                type="button"
                disabled={isConnecting || friendsNeedsLogin}
                onClick={() => sendCmd('start-stream', { mode: selectedMode })}
                className="w-full min-h-[38px] px-3 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                {isConnecting ? 'Iniciando transmissão...' : 'Iniciar transmissão'}
              </button>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => sendCmd('open-main-app')}
                  className="min-h-[32px] px-2.5 rounded-xl border border-white/[0.1] bg-[#140E10] hover:bg-white/[0.08] text-white font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <AppWindow className="w-3.5 h-3.5 text-[#EF4444]" />
                  Abrir app
                </button>
                <button
                  type="button"
                  onClick={() => sendCmd('open-settings')}
                  className="min-h-[32px] px-2.5 rounded-xl border border-white/[0.1] bg-[#140E10] hover:bg-white/[0.08] text-white font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5 text-[#EF4444]" />
                  Configurações
                </button>
              </div>
            </>
          ) : (
            <>
              {/* Código de acesso da live privada */}
              {state.inviteCode && (
                <div className="rounded-xl border border-[#DC2626]/40 bg-[#16080B]/95 p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#FCA5A5]">
                      Código de acesso privado
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyInviteCode()}
                      className="px-2 py-1 rounded-md bg-[#DC2626] hover:bg-[#EF4444] text-[10px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copiedCode ? (
                        <>
                          <Check className="w-3 h-3" />
                          Copiado!
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          Copiar
                        </>
                      )}
                    </button>
                  </div>
                  <div className="font-mono-tabular text-sm font-bold tracking-[0.16em] text-white bg-black/50 border border-white/[0.08] rounded-lg px-2.5 py-1.5 text-center select-text">
                    {state.inviteCode}
                  </div>
                </div>
              )}

              {/* Controles de áudio */}
              <div className="rounded-xl border border-white/[0.08] bg-[#060506]/90 p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-[#A1A1AA]">
                    Áudio transmitido
                  </span>
                  <span className="font-mono-tabular text-white font-semibold">
                    {state.hasAudioTrack ? `${volumePercent}%` : 'Sem áudio'}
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
                {!state.hasAudioTrack && state.audioNotice && (
                  <p className="text-[10px] text-[#A1A1AA] leading-snug">
                    {state.audioNotice}
                  </p>
                )}
              </div>

              {/* Qualidade */}
              <div className="rounded-xl border border-white/[0.08] bg-[#060506]/90 p-2.5 space-y-1.5">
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

              {/* Ações rápidas */}
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => sendCmd('switch-source')}
                  className="min-h-[32px] px-2.5 rounded-xl border border-white/[0.12] bg-[#140E10] hover:bg-white/[0.08] text-white font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[#EF4444]" />
                  Trocar tela
                </button>
                <button
                  type="button"
                  onClick={() => sendCmd('open-main-app')}
                  className="min-h-[32px] px-2.5 rounded-xl border border-white/[0.12] bg-[#140E10] hover:bg-white/[0.08] text-white font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <AppWindow className="w-3.5 h-3.5 text-[#EF4444]" />
                  Abrir app
                </button>
              </div>

              {/* Encerrar transmissão */}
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
            </>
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
