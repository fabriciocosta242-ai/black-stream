import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  CornerUpLeft,
  ExternalLink,
  Eye,
  EyeOff,
  Minus,
  Monitor,
  Plus,
  RefreshCw,
  Square,
  Volume2,
  VolumeX,
  Wifi,
  X,
} from 'lucide-react';
import { ConnectionState } from 'livekit-client';
import {
  formatStreamQualityLabel,
  type StreamQuality,
} from '../shared/types';
import {
  copyStylesIntoPiPWindow,
  detectBrowserOverlayCapabilities,
  getDocumentPiPApi,
  type DocumentPiPWindowLike,
} from '../lib/browserCapabilities';
import {
  isEditableKeyboardTarget,
  matchesOverlayHotkey,
  type OverlayHotkeyConfig,
} from '../lib/overlayHotkey';

export interface FloatingControlPanelHandle {
  openExternalPiPFromGesture: () => Promise<boolean>;
  closeExternalPiP: () => void;
  toggleExternalPiPFromGesture: () => Promise<void>;
}

interface FloatingControlPanelProps {
  open: boolean;
  hotkeyLabel: string;
  overlayHotkey?: OverlayHotkeyConfig;
  hasAudioTrack: boolean;
  outgoingAudioMuted: boolean;
  outgoingAudioVolume: number;
  quality: StreamQuality;
  supportedQualities: StreamQuality[];
  isUpdatingQuality: boolean;
  currentFps: number | null;
  currentResolution: string;
  connectionState: ConnectionState;
  isReconnectingNetwork: boolean;
  previewVideoTrack?: MediaStreamTrack | null;
  onSwitchSource?: () => void;
  onExternalPiPStateChange?: (isExternal: boolean) => void;
  onClose: () => void;
  onToggleOpen?: () => void;
  onToggleOutgoingMute: () => void;
  onChangeOutgoingVolume: (next: number) => void;
  onSelectQuality: (q: StreamQuality) => void;
  onStopBroadcast: () => void;
}

export const FloatingControlPanel = forwardRef<
  FloatingControlPanelHandle,
  FloatingControlPanelProps
>(function FloatingControlPanel(
  {
    open,
    hotkeyLabel,
    overlayHotkey,
    hasAudioTrack,
    outgoingAudioMuted,
    outgoingAudioVolume,
    quality,
    supportedQualities,
    isUpdatingQuality,
    currentFps,
    currentResolution,
    connectionState,
    isReconnectingNetwork,
    previewVideoTrack = null,
    onSwitchSource,
    onExternalPiPStateChange,
    onClose,
    onToggleOpen,
    onToggleOutgoingMute,
    onChangeOutgoingVolume,
    onSelectQuality,
    onStopBroadcast,
  },
  ref,
) {
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [controlsMinimized, setControlsMinimized] = useState(false);
  const [showMiniPreview, setShowMiniPreview] = useState(false);
  const [pipWindow, setPipWindow] = useState<DocumentPiPWindowLike | null>(null);
  const [pipContainer, setPipContainer] = useState<HTMLElement | null>(null);

  const pipWindowRef = useRef<DocumentPiPWindowLike | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const openingPiPRef = useRef(false);

  const capabilities = useMemo(() => detectBrowserOverlayCapabilities(), []);
  const canDocumentPiP = capabilities.hasDocumentPiP && !capabilities.isElectronDesktop;

  useEffect(() => {
    onExternalPiPStateChange?.(Boolean(pipContainer));
  }, [pipContainer, onExternalPiPStateChange]);

  useEffect(() => {
    if (!open && !pipWindow) {
      setConfirmEnd(false);
    }
  }, [open, pipWindow]);

  const closeExternalPiP = useCallback(() => {
    const win = pipWindowRef.current;
    pipWindowRef.current = null;
    if (win && !win.closed) {
      try {
        win.close();
      } catch {
        // ignore
      }
    }
    setPipWindow(null);
    setPipContainer(null);
  }, []);

  // Attach optional compact live preview ("Mini Black do transmissor") inside floating/PiP panel
  useEffect(() => {
    const el = previewVideoRef.current;
    if (!el || !showMiniPreview || !previewVideoTrack) {
      if (el) el.srcObject = null;
      return undefined;
    }
    const stream = new MediaStream([previewVideoTrack]);
    el.srcObject = stream;
    el.play().catch(() => {});

    return () => {
      el.srcObject = null;
    };
  }, [showMiniPreview, previewVideoTrack, pipContainer, open]);

  useEffect(() => {
    if (!pipWindow || pipWindow.closed || !overlayHotkey) return undefined;
    const handlePipKeyDown = (e: KeyboardEvent) => {
      if (isEditableKeyboardTarget(e.target)) return;
      if (matchesOverlayHotkey(e, overlayHotkey)) {
        e.preventDefault();
        closeExternalPiP();
        try {
          window.focus();
        } catch {
          // ignore
        }
      }
    };
    pipWindow.addEventListener('keydown', handlePipKeyDown);
    return () => {
      pipWindow.removeEventListener('keydown', handlePipKeyDown);
    };
  }, [pipWindow, overlayHotkey, closeExternalPiP]);

  useEffect(() => {
    return () => {
      const win = pipWindowRef.current;
      pipWindowRef.current = null;
      if (win && !win.closed) {
        try {
          win.close();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const openExternalPiPFromGesture = useCallback(async (): Promise<boolean> => {
    const api = getDocumentPiPApi();
    if (!api) return false;
    if (pipWindowRef.current && !pipWindowRef.current.closed) {
      return true;
    }
    if (openingPiPRef.current) return false;

    openingPiPRef.current = true;
    try {
      // Must call requestWindow synchronously before any await so Chrome preserves userActivation
      const pipPromise = api.requestWindow({
        width: 332,
        height: showMiniPreview ? 590 : 510,
      });
      const win = await pipPromise;
      try {
        const availW = window.screen?.availWidth ?? 1920;
        const availH = window.screen?.availHeight ?? 1080;
        win.moveTo(
          Math.max(0, availW - 348),
          Math.max(24, Math.round((availH - 540) / 2)),
        );
      } catch {
        // Browser may disallow moveTo on PiP window
      }

      win.document.title = 'BLACK STREAM — Painel Flutuante';
      copyStylesIntoPiPWindow(win.document);
      win.document.body.className =
        'bg-[#060608] text-[#F7F7F8] antialiased p-3 m-0 overflow-y-auto select-none';

      const mount = win.document.createElement('div');
      win.document.body.appendChild(mount);

      const handlePageHide = () => {
        if (pipWindowRef.current === win) {
          pipWindowRef.current = null;
        }
        setPipWindow(null);
        setPipContainer(null);
      };
      win.addEventListener('pagehide', handlePageHide);

      pipWindowRef.current = win;
      setPipWindow(win);
      setPipContainer(mount);
      return true;
    } catch {
      return false;
    } finally {
      openingPiPRef.current = false;
    }
  }, [showMiniPreview]);

  const toggleExternalPiPFromGesture = useCallback(async () => {
    if (pipWindowRef.current && !pipWindowRef.current.closed) {
      closeExternalPiP();
      return;
    }
    const opened = await openExternalPiPFromGesture();
    if (!opened) {
      if (onToggleOpen) {
        onToggleOpen();
      }
    }
  }, [closeExternalPiP, openExternalPiPFromGesture, onToggleOpen]);

  useImperativeHandle(
    ref,
    () => ({
      openExternalPiPFromGesture,
      closeExternalPiP,
      toggleExternalPiPFromGesture,
    }),
    [
      openExternalPiPFromGesture,
      closeExternalPiP,
      toggleExternalPiPFromGesture,
    ],
  );

  const volumePercent = Math.round(
    (outgoingAudioMuted ? 0 : outgoingAudioVolume) * 100,
  );

  const connectionLabel = isReconnectingNetwork
    ? 'Reconectando...'
    : connectionState === ConnectionState.Connected
      ? 'Conectado'
      : connectionState === ConnectionState.Reconnecting
        ? 'Reconectando...'
        : connectionState === ConnectionState.Connecting
          ? 'Conectando...'
          : 'Desconectado';

  const connectionToneClass =
    connectionLabel === 'Conectado'
      ? 'text-white'
      : connectionLabel === 'Desconectado'
        ? 'text-[#EF4444]'
        : 'text-[#FCA5A5]';

  const handleReturnToTab = () => {
    if (pipWindowRef.current && !pipWindowRef.current.closed) {
      closeExternalPiP();
    }
    try {
      window.focus();
    } catch {
      // ignore
    }
  };

  const panelBody = (isExternal: boolean) => (
    <aside
      aria-label="Painel rápido de transmissão"
      className={`bs-fx-floating bs-fx-border rounded-2xl border border-[#DC2626]/40 bs-panel-surface text-[#F7F7F8] shadow-[0_16px_44px_rgba(0,0,0,0.8),0_0_24px_rgba(220,38,38,0.18)] ${
        isExternal ? 'w-full p-3 space-y-3' : 'w-[300px] p-4 space-y-3.5'
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.08]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-display text-xs font-bold tracking-wider uppercase text-white truncate">
            Painel Rápido
          </span>
          <span className="text-[10px] font-mono-tabular text-[#FCA5A5] border border-[#DC2626]/40 bg-[#260B11] px-1.5 py-0.5 rounded shrink-0">
            {hotkeyLabel}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {previewVideoTrack && (
            <button
              type="button"
              onClick={() => setShowMiniPreview((prev) => !prev)}
              title={
                showMiniPreview
                  ? 'Ocultar prévia Mini Black'
                  : 'Mostrar prévia Mini Black'
              }
              aria-label={
                showMiniPreview
                  ? 'Ocultar prévia Mini Black'
                  : 'Mostrar prévia Mini Black'
              }
              className={`w-7 h-7 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                showMiniPreview
                  ? 'bg-[#DC2626]/25 text-[#FCA5A5]'
                  : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.08]'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setControlsMinimized((prev) => !prev)}
            title={
              controlsMinimized ? 'Mostrar controles' : 'Ocultar controles'
            }
            aria-label={
              controlsMinimized ? 'Mostrar controles' : 'Ocultar controles'
            }
            className="w-7 h-7 rounded-lg text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            {controlsMinimized ? (
              <Eye className="w-3.5 h-3.5 text-[#EF4444]" />
            ) : (
              <EyeOff className="w-3.5 h-3.5" />
            )}
          </button>

          {canDocumentPiP && (
            <button
              type="button"
              onClick={() => void toggleExternalPiPFromGesture()}
              title={
                isExternal
                  ? 'Voltar para painel na página'
                  : 'Destacar em janela flutuante (Chrome PiP)'
              }
              aria-label={
                isExternal
                  ? 'Voltar para painel na página'
                  : 'Destacar painel flutuante'
              }
              className="w-7 h-7 rounded-lg text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (isExternal) {
                closeExternalPiP();
                onClose();
              } else {
                onClose();
              }
            }}
            aria-label="Fechar painel rápido"
            className="w-7 h-7 rounded-lg text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Optional Compact Mini Black Stream Preview */}
      {showMiniPreview && previewVideoTrack && (
        <div className="rounded-xl overflow-hidden border border-white/[0.1] bg-black aspect-video relative">
          <video
            ref={previewVideoRef}
            autoPlay
            playsInline
            muted
            className="w-full h-full object-contain"
          />
          <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 border border-[#DC2626]/40 text-[9px] font-bold uppercase tracking-wider text-[#FCA5A5]">
            Prévia · {currentResolution}
          </span>
        </div>
      )}

      {!controlsMinimized ? (
        <>
          {/* Audio Section */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                Áudio enviado
              </span>
              <span className="text-xs font-mono-tabular text-white">
                {hasAudioTrack ? `${volumePercent}%` : 'Sem faixa'}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!hasAudioTrack}
                onClick={onToggleOutgoingMute}
                aria-label={
                  outgoingAudioMuted
                    ? 'Ativar áudio enviado'
                    : 'Mutar áudio enviado'
                }
                className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  outgoingAudioMuted
                    ? 'border-[#EF4444]/60 bg-[#3B0D14] text-[#FCA5A5]'
                    : 'border-white/[0.1] bg-[#140D10] hover:bg-white/[0.08] text-white'
                }`}
              >
                {outgoingAudioMuted ? (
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
                disabled={!hasAudioTrack}
                onClick={() =>
                  onChangeOutgoingVolume(Math.max(0, outgoingAudioVolume - 0.1))
                }
                aria-label="Diminuir volume enviado"
                className="w-8 h-[34px] rounded-lg border border-white/[0.1] bg-[#140D10] hover:bg-white/[0.08] text-white inline-flex items-center justify-center cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                disabled={!hasAudioTrack}
                onClick={() =>
                  onChangeOutgoingVolume(Math.min(1, outgoingAudioVolume + 0.1))
                }
                aria-label="Aumentar volume enviado"
                className="w-8 h-[34px] rounded-lg border border-white/[0.1] bg-[#140D10] hover:bg-white/[0.08] text-white inline-flex items-center justify-center cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              disabled={!hasAudioTrack}
              value={outgoingAudioMuted ? 0 : outgoingAudioVolume}
              onChange={(e) => onChangeOutgoingVolume(Number(e.target.value))}
              aria-label="Volume do áudio enviado"
              className="w-full accent-[#DC2626] cursor-pointer disabled:opacity-45"
            />
          </div>

          {/* Quality Section */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                Qualidade
              </span>
              <span className="text-[11px] font-mono-tabular text-[#D4D4D8]">
                {currentResolution}
              </span>
            </div>

            <div
              className="grid gap-1.5 p-1 rounded-xl bg-[#070506] border border-white/[0.08]"
              style={{
                gridTemplateColumns: `repeat(${Math.max(1, supportedQualities.length)}, minmax(0, 1fr))`,
              }}
            >
              {supportedQualities.map((q) => {
                const active = quality === q;
                return (
                  <button
                    key={q}
                    type="button"
                    disabled={isUpdatingQuality}
                    onClick={() => onSelectQuality(q)}
                    className={`min-h-[34px] rounded-lg text-xs font-semibold font-mono-tabular transition-colors cursor-pointer disabled:opacity-60 ${
                      active
                        ? 'bg-[#DC2626] text-white'
                        : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.05]'
                    }`}
                  >
                    {formatStreamQualityLabel(q)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Real-time Telemetry */}
          <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-3 grid grid-cols-3 gap-2 text-center">
            <div>
              <span className="block text-[10px] text-[#71717A] uppercase">
                FPS
              </span>
              <span className="mt-0.5 block text-xs font-semibold font-mono-tabular text-white inline-flex items-center justify-center gap-1">
                <Activity className="w-3 h-3 text-[#EF4444]" />
                {currentFps !== null ? currentFps : '--'}
              </span>
            </div>

            <div>
              <span className="block text-[10px] text-[#71717A] uppercase">
                Res.
              </span>
              <span className="mt-0.5 block text-xs font-semibold font-mono-tabular text-white truncate">
                {currentResolution}
              </span>
            </div>

            <div>
              <span className="block text-[10px] text-[#71717A] uppercase">
                Rede
              </span>
              <span
                className={`mt-0.5 block text-[11px] font-semibold inline-flex items-center justify-center gap-1 ${connectionToneClass}`}
              >
                <Wifi className="w-3 h-3 shrink-0" />
                <span className="truncate">{connectionLabel}</span>
              </span>
            </div>
          </div>

          {/* Quick Actions: Return / Switch Source */}
          {(isExternal || onSwitchSource) && (
            <div className="grid grid-cols-2 gap-2">
              {onSwitchSource && (
                <button
                  type="button"
                  onClick={onSwitchSource}
                  className={`min-h-[34px] px-2.5 rounded-xl border border-white/[0.12] bg-[#140D10] hover:bg-white/[0.08] text-[11px] font-medium text-white inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                    !isExternal ? 'col-span-2' : ''
                  }`}
                >
                  <RefreshCw className="w-3 h-3 text-[#EF4444]" />
                  Trocar fonte
                </button>
              )}

              {isExternal && (
                <button
                  type="button"
                  onClick={handleReturnToTab}
                  className={`min-h-[34px] px-2.5 rounded-xl border border-white/[0.12] bg-[#140D10] hover:bg-white/[0.08] text-[11px] font-medium text-white inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                    !onSwitchSource ? 'col-span-2' : ''
                  }`}
                >
                  <CornerUpLeft className="w-3 h-3 text-[#EF4444]" />
                  Voltar p/ aba
                </button>
              )}
            </div>
          )}

          {/* End Broadcast with Confirmation */}
          <div className="pt-1 border-t border-white/[0.08]">
            {!confirmEnd ? (
              <button
                type="button"
                onClick={() => setConfirmEnd(true)}
                className="bs-fx-btn w-full min-h-[38px] px-3 rounded-xl border border-[#DC2626]/50 bg-[#260B11] hover:bg-[#DC2626] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                Encerrar transmissão
              </button>
            ) : (
              <div className="space-y-2">
                <p className="text-[11px] text-[#FCA5A5] text-center">
                  Confirmar encerramento da live?
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmEnd(false)}
                    className="min-h-[36px] rounded-lg border border-white/[0.12] bg-[#140E10] text-xs font-medium text-[#E4E4E7] hover:text-white cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmEnd(false);
                      onStopBroadcast();
                    }}
                    className="bs-fx-btn min-h-[36px] rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white cursor-pointer"
                  >
                    Confirmar
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="flex items-center justify-between gap-2 text-xs text-[#A1A1AA]">
          <span className="font-mono-tabular text-white">
            {currentFps !== null ? `${currentFps} FPS` : '-- FPS'} · {currentResolution}
          </span>
          {isExternal && (
            <button
              type="button"
              onClick={handleReturnToTab}
              className="px-2.5 py-1 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-[11px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer"
            >
              <CornerUpLeft className="w-3 h-3" />
              Voltar
            </button>
          )}
        </div>
      )}

      {!capabilities.isElectronDesktop && !controlsMinimized && (
        <p className="text-[10px] text-[#71717A] leading-relaxed">
          {canDocumentPiP
            ? 'Modo Chrome PiP: sobrepõe outros apps e jogos em janela/sem bordas. F10 responde com a aba ou o painel em foco.'
            : capabilities.unavailableDetails || capabilities.capabilitySummary}
        </p>
      )}
    </aside>
  );

  return (
    <>
      {pipContainer && createPortal(panelBody(true), pipContainer)}

      <div
        className={`fixed right-4 top-1/2 -translate-y-1/2 z-40 transition-all duration-150 ease-out ${
          open && !pipContainer
            ? 'opacity-100 translate-x-0 pointer-events-auto'
            : 'opacity-0 translate-x-6 pointer-events-none'
        }`}
        aria-hidden={!open || Boolean(pipContainer)}
      >
        {panelBody(false)}
      </div>
    </>
  );
});
