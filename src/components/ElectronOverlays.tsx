import { MiniTabSelection } from '../lib/desktopVideoRecovery';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AppWindow,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  CornerUpLeft,
  Expand,
  KeyRound,
  LogIn,
  Maximize2,
  Minimize2,
  Minus,
  Monitor,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Settings,
  Shrink,
  SlidersHorizontal,
  Square,
  Tv,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  isEditableKeyboardTarget,
  type ElectronMiniBlackSyncState,
  type ElectronOverlaySyncState,
} from '../lib/overlayHotkey';
import type { MiniBlackActiveTab, MiniBlackWindowMode } from '../lib/miniBlackState';
import type { MiniBlackQualityValue } from './MiniBlackDocumentPip';
import { matchesShortcutBinding } from '../lib/shortcuts';
import {
  DESKTOP_AUDIO_BITRATE_OPTIONS,
  DEFAULT_DESKTOP_AUDIO_BITRATE_KBPS,
  sanitizeDesktopAudioBitrateKbps,
  type DesktopAudioBitrateKbps,
} from '../lib/audioOptimization';
import type { RawDesktopSource } from '../lib/windowSourceStability';
import {
  formatStreamQualityLabel,
  getBitrateForPreset,
  MAX_DESKTOP_MANUAL_BITRATE_MBPS,
  MIN_MANUAL_BITRATE_MBPS,
  type StreamFps,
  type StreamQuality,
} from '../shared/types';

export interface ElectronOverlayHudProps {
  initialState?: Partial<ElectronOverlaySyncState>;
}

function formatOverlayBitrateMbps(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '—';
  const mbps = bps / 1_000_000;
  return mbps >= 10 ? `${Math.round(mbps)} Mbps` : `${mbps.toFixed(1)} Mbps`;
}

export function ElectronOverlayHud(props: ElectronOverlayHudProps) {
  const { initialState } = props;
  const [state, setState] = useState<ElectronOverlaySyncState>(() => ({
    live: false,
    connecting: false,
    quality: '1080p',
    supportedQualities: ['480p', '720p', '1080p', '1440p', '2160p'],
    fps: 60,
    supportedFps: [30, 60, 90],
    manualBitrateMbps: null,
    autoBitrateBps: getBitrateForPreset('1080p', 60),
    minManualBitrateMbps: MIN_MANUAL_BITRATE_MBPS,
    maxManualBitrateMbps: MAX_DESKTOP_MANUAL_BITRATE_MBPS,
    currentBitrateBps: null,
    audioBitrateKbps: DEFAULT_DESKTOP_AUDIO_BITRATE_KBPS,
    selectedSourceId: null,
    selectedSourceName: null,
    selectedSourceKind: null,
    shareAudio: true,
    isUpdatingSettings: false,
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
    ...initialState,
  }));
  const [copiedCode, setCopiedCode] = useState(false);
  const [moreSettingsOpen, setMoreSettingsOpen] = useState(false);
  const [availableSources, setAvailableSources] = useState<RawDesktopSource[]>(
    [],
  );
  const [sourcesLoading, setSourcesLoading] = useState(false);

  const loadCaptureSources = useCallback(async () => {
    const bridge = window.blackStreamDesktop;
    if (!bridge?.listDesktopSources) return;
    setSourcesLoading(true);
    try {
      const list = await bridge.listDesktopSources({
        includeThumbnails: false,
        includeIcons: false,
        timeoutMs: 3500,
      });
      setAvailableSources(Array.isArray(list) ? list : []);
    } catch {
      // Keep last known source list
    } finally {
      setSourcesLoading(false);
    }
  }, []);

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
    if (!moreSettingsOpen) return;
    void loadCaptureSources();
  }, [moreSettingsOpen, loadCaptureSources]);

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
  const rawQualities = (
    state.supportedQualities && state.supportedQualities.length > 0
      ? state.supportedQualities
      : ['480p', '720p', '1080p', '1440p', '2160p']
  ) as StreamQuality[];
  const qualities: StreamQuality[] = rawQualities.includes('1440p')
    ? rawQualities
    : (['480p', '720p', '1080p', '1440p', '2160p'] as StreamQuality[]).filter(
        (q) => q === '1440p' || rawQualities.includes(q),
      );
  const currentQuality = (state.quality ?? '1080p') as StreamQuality;
  const rawSupportedFps = (
    state.supportedFps && state.supportedFps.length > 0
      ? state.supportedFps
      : [30, 60, 90]
  ).filter((f): f is StreamFps => f === 30 || f === 60 || f === 90);
  const supportedFps: StreamFps[] =
    rawSupportedFps.length > 0 ? rawSupportedFps : [30, 60, 90];
  const currentFpsPreset: StreamFps =
    state.fps === 30 || state.fps === 60 || state.fps === 90
      ? state.fps
      : state.fps === 120
        ? 90
        : 60;
  const currentAudioBitrateKbps: DesktopAudioBitrateKbps =
    sanitizeDesktopAudioBitrateKbps(
      state.audioBitrateKbps ?? DEFAULT_DESKTOP_AUDIO_BITRATE_KBPS,
    );
  const shareAudioEnabled = state.shareAudio !== false;
  const minBitrateMbps = state.minManualBitrateMbps ?? MIN_MANUAL_BITRATE_MBPS;
  const maxBitrateMbps = state.maxManualBitrateMbps ?? MAX_DESKTOP_MANUAL_BITRATE_MBPS;
  const manualBitrateMbps =
    typeof state.manualBitrateMbps === 'number' && Number.isFinite(state.manualBitrateMbps)
      ? Math.min(maxBitrateMbps, Math.max(minBitrateMbps, Math.round(state.manualBitrateMbps)))
      : null;
  const autoBitrateBps =
    typeof state.autoBitrateBps === 'number' && state.autoBitrateBps > 0
      ? state.autoBitrateBps
      : getBitrateForPreset(currentQuality, currentFpsPreset);
  const sliderBitrateMbps =
    manualBitrateMbps ??
    Math.min(
      maxBitrateMbps,
      Math.max(minBitrateMbps, Math.round(autoBitrateBps / 1_000_000)),
    );
  const bitrateSummaryLabel =
    manualBitrateMbps !== null
      ? `${manualBitrateMbps} Mbps`
      : `Auto (${formatOverlayBitrateMbps(autoBitrateBps)})`;
  const isUpdatingSettings = Boolean(state.isUpdatingSettings);
  const isAuthenticated = Boolean(state.isAuthenticated);
  const selectedMode: 'friends' | 'guest-private' =
    state.selectedMode ?? (isAuthenticated ? 'friends' : 'guest-private');
  const activeMode: 'friends' | 'guest-private' = state.activeMode ?? selectedMode;
  const friendsNeedsLogin = selectedMode === 'friends' && !isAuthenticated;
  const isLive = Boolean(state.live);
  const isConnecting = Boolean(state.connecting) && !isLive;
  const viewerCount = typeof state.viewerCount === 'number' ? state.viewerCount : 0;

  const qualityAndBitrateSection = (
    <div className="space-y-2">
      {/* Qualidade da transmissão */}
      <div className="rounded-xl border border-white/[0.08] bg-[#060506]/90 p-2.5 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[#A1A1AA]">
            Qualidade
          </span>
          <span className="font-mono-tabular text-[11px] font-semibold text-white">
            {formatStreamQualityLabel(currentQuality)}
          </span>
        </div>
        <div
          className="grid gap-1"
          style={{
            gridTemplateColumns: `repeat(${Math.min(5, Math.max(3, qualities.length))}, minmax(0, 1fr))`,
          }}
        >
          {qualities.map((q) => (
            <button
              key={q}
              type="button"
              disabled={isConnecting || isUpdatingSettings}
              onClick={() => sendCmd('set-quality', q)}
              data-testid={`mini-black-quality-${q}`}
              className={`min-h-[28px] rounded-lg text-[11px] font-semibold font-mono-tabular cursor-pointer disabled:opacity-50 ${
                currentQuality === q
                  ? 'bg-[#DC2626] text-white'
                  : 'bg-[#140E10] text-[#A1A1AA] hover:text-white'
              }`}
            >
              {formatStreamQualityLabel(q)}
            </button>
          ))}
        </div>
      </div>

      {/* Bitrate da transmissão */}
      <div className="rounded-xl border border-white/[0.08] bg-[#060506]/90 p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[#A1A1AA]">
            Bitrate
          </span>
          <div className="flex items-center gap-1.5">
            <span
              data-testid="mini-black-bitrate-value"
              className="font-mono-tabular text-[11px] font-semibold text-white"
            >
              {bitrateSummaryLabel}
            </span>
            <button
              type="button"
              disabled={isConnecting || isUpdatingSettings}
              onClick={() => sendCmd('set-bitrate', null)}
              aria-pressed={manualBitrateMbps === null}
              data-testid="mini-black-bitrate-auto"
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
                manualBitrateMbps === null
                  ? 'border-[#DC2626] bg-[#260B11] text-[#FCA5A5]'
                  : 'border-white/[0.12] bg-[#140E10] text-[#A1A1AA] hover:text-white'
              }`}
            >
              Auto
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={isConnecting || isUpdatingSettings || sliderBitrateMbps <= minBitrateMbps}
            onClick={() =>
              sendCmd('set-bitrate', Math.max(minBitrateMbps, sliderBitrateMbps - 1))
            }
            aria-label="Diminuir bitrate"
            className="w-7 h-7 rounded-lg border border-white/[0.1] bg-[#150E10] text-white inline-flex items-center justify-center cursor-pointer disabled:opacity-45 shrink-0"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            min={minBitrateMbps}
            max={maxBitrateMbps}
            step={1}
            disabled={isConnecting || isUpdatingSettings}
            value={sliderBitrateMbps}
            onChange={(e) => sendCmd('set-bitrate', Number(e.target.value))}
            aria-label="Bitrate da transmissão em Mbps"
            data-testid="mini-black-bitrate-slider"
            className="flex-1 accent-[#DC2626] cursor-pointer disabled:opacity-45"
          />
          <button
            type="button"
            disabled={isConnecting || isUpdatingSettings || sliderBitrateMbps >= maxBitrateMbps}
            onClick={() =>
              sendCmd('set-bitrate', Math.min(maxBitrateMbps, sliderBitrateMbps + 1))
            }
            aria-label="Aumentar bitrate"
            className="w-7 h-7 rounded-lg border border-white/[0.1] bg-[#150E10] text-white inline-flex items-center justify-center cursor-pointer disabled:opacity-45 shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center justify-between text-[10px] font-mono-tabular text-[#71717A]">
          <span>{minBitrateMbps} Mbps</span>
          {isLive && typeof state.currentBitrateBps === 'number' && state.currentBitrateBps > 0 ? (
            <span className="text-[#D4D4D8]">
              Real: {formatOverlayBitrateMbps(state.currentBitrateBps)}
            </span>
          ) : (
            <span>{manualBitrateMbps === null ? 'Automático' : 'Manual'}</span>
          )}
          <span>{maxBitrateMbps} Mbps</span>
        </div>
      </div>

      {/* Mais configurações no próprio Mini Black (FPS, Áudio Opus Desktop, Fonte de captura) */}
      <div className="rounded-xl border border-white/[0.08] bg-[#060506]/90 overflow-hidden">
        <button
          type="button"
          onClick={() => setMoreSettingsOpen((prev) => !prev)}
          data-testid="mini-black-more-settings"
          aria-expanded={moreSettingsOpen}
          className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-[11px] font-medium text-[#E4E4E7] hover:bg-white/[0.04] cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
            Mais configurações
          </span>
          <span className="inline-flex items-center gap-1 text-[10px] font-mono-tabular text-[#A1A1AA] shrink-0">
            {currentFpsPreset} FPS · {currentAudioBitrateKbps}k
            {moreSettingsOpen ? (
              <ChevronUp className="w-3.5 h-3.5" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5" />
            )}
          </span>
        </button>

        {moreSettingsOpen && (
          <div
            data-testid="mini-black-more-settings-panel"
            className="px-2.5 pb-2.5 pt-1.5 border-t border-white/[0.06] space-y-2.5"
          >
            {/* FPS */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-[#A1A1AA]">
                <span>Taxa de quadros (FPS)</span>
                <span className="font-mono-tabular text-white font-semibold">
                  {currentFpsPreset} FPS
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1">
                {supportedFps.map((f) => (
                  <button
                    key={f}
                    type="button"
                    disabled={isConnecting || isUpdatingSettings}
                    onClick={() => sendCmd('set-fps', f)}
                    data-testid={`mini-black-fps-${f}`}
                    className={`min-h-[26px] rounded-md text-[10px] font-semibold font-mono-tabular cursor-pointer disabled:opacity-50 ${
                      currentFpsPreset === f
                        ? 'bg-[#DC2626] text-white'
                        : 'bg-[#140E10] text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            {/* Qualidade de áudio Desktop Opus */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-[#A1A1AA]">
                <span>Áudio Opus (Estéreo 48 kHz)</span>
                <span className="font-mono-tabular text-white font-semibold">
                  {currentAudioBitrateKbps} kbps
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1">
                {DESKTOP_AUDIO_BITRATE_OPTIONS.map((kbps) => (
                  <button
                    key={kbps}
                    type="button"
                    disabled={isConnecting}
                    onClick={() => sendCmd('set-audio-bitrate', kbps)}
                    data-testid={`mini-black-audio-bitrate-${kbps}`}
                    className={`min-h-[26px] rounded-md text-[10px] font-semibold font-mono-tabular cursor-pointer disabled:opacity-50 ${
                      currentAudioBitrateKbps === kbps
                        ? 'bg-[#DC2626] text-white'
                        : 'bg-[#140E10] text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    {kbps}k
                  </button>
                ))}
              </div>
            </div>

            {/* Compartilhar áudio na captura */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-[#A1A1AA]">Capturar áudio</span>
              <button
                type="button"
                disabled={isConnecting}
                onClick={() => sendCmd('set-share-audio', !shareAudioEnabled)}
                data-testid="mini-black-share-audio-toggle"
                className={`px-2 py-1 rounded-md text-[10px] font-semibold border cursor-pointer disabled:opacity-50 ${
                  shareAudioEnabled
                    ? 'border-[#DC2626] bg-[#260B11] text-[#FCA5A5]'
                    : 'border-white/[0.12] bg-[#140E10] text-[#A1A1AA]'
                }`}
              >
                {shareAudioEnabled ? 'Ativo' : 'Desativado'}
              </button>
            </div>

            {/* Fonte de captura direta (tela ou janela) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-[#A1A1AA] truncate">
                  Fonte:{' '}
                  <strong className="text-white font-medium">
                    {state.selectedSourceName || 'Tela principal (auto)'}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() => void loadCaptureSources()}
                  disabled={sourcesLoading}
                  aria-label="Atualizar fontes de captura"
                  className="px-1.5 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[10px] text-[#E4E4E7] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 shrink-0"
                >
                  <RefreshCw
                    className={`w-2.5 h-2.5 text-[#EF4444] ${sourcesLoading ? 'animate-spin' : ''}`}
                  />
                  Atualizar
                </button>
              </div>
              <div className="bs-no-drag max-h-[120px] overflow-y-auto space-y-1 pr-0.5">
                {availableSources.length === 0 ? (
                  <p className="text-[10px] text-[#71717A] py-1">
                    {sourcesLoading
                      ? 'Listando telas e janelas...'
                      : 'Clique em Atualizar ou inicie para capturar a tela principal.'}
                  </p>
                ) : (
                  availableSources.map((src) => {
                    const isSelected = state.selectedSourceId === src.id;
                    return (
                      <button
                        key={src.id}
                        type="button"
                        disabled={isConnecting}
                        onClick={() =>
                          sendCmd(isLive ? 'switch-source' : 'set-source', {
                            sourceId: src.id,
                            sourceName: src.name,
                            sourceKind: src.kind,
                            processHint: src.processHint ?? null,
                          })
                        }
                        className={`w-full px-2 py-1.5 rounded-md border text-left flex items-center justify-between gap-1.5 text-[10px] cursor-pointer disabled:opacity-50 ${
                          isSelected
                            ? 'border-[#DC2626] bg-[#220A0F] text-white'
                            : 'border-white/[0.07] bg-[#120D0F] text-[#D4D4D8] hover:bg-white/[0.06]'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <Monitor className="w-3 h-3 text-[#EF4444] shrink-0" />
                          <span className="truncate">{src.name}</span>
                        </span>
                        <span className="text-[9px] uppercase text-[#A1A1AA] shrink-0">
                          {src.kind === 'screen' ? 'Tela' : 'Janela'}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div
      data-testid="electron-mini-black-control-window"
      className="h-screen w-full p-2 bg-transparent text-[#F7F7F8] select-none flex flex-col"
    >
      <aside className="bs-no-drag bs-fx-floating bs-fx-border w-full max-h-full flex flex-col rounded-2xl border border-[#DC2626]/45 bg-[#090709]/95 shadow-[0_20px_50px_rgba(0,0,0,0.88)] overflow-hidden">
        <header className="border-b border-white/[0.08] bg-[#13080B]/95 flex items-stretch justify-between shrink-0">
          <div
            data-testid="mini-black-drag-handle"
            className="bs-window-drag flex-1 min-w-0 pl-3.5 pr-2 py-2.5 flex items-center justify-between gap-2 cursor-move"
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
                BLACK STREAM · Mini Black
              </span>
            </div>

            {state.hotkeyLabel ? (
              <span className="px-1.5 py-0.5 rounded bg-black/50 border border-white/[0.1] text-[10px] font-mono-tabular text-[#D4D4D8] shrink-0">
                {state.hotkeyLabel}
              </span>
            ) : null}
          </div>

          <div
            data-testid="mini-black-close-region"
            className="bs-no-drag flex items-center pr-2.5 py-2 shrink-0"
          >
            <button
              type="button"
              onClick={() => sendCmd('close-overlay')}
              aria-label="Fechar Mini Black"
              className="bs-no-drag w-6 h-6 rounded-md text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </header>

        <div className="bs-no-drag p-3.5 space-y-2.5 text-xs overflow-y-auto">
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
                      Privada por convite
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
                    data-testid="mini-black-mode-friends"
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
                    data-testid="mini-black-mode-invite"
                    className={`w-full min-h-[34px] px-2.5 py-1.5 rounded-lg border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-50 ${
                      selectedMode === 'guest-private'
                        ? 'border-[#DC2626] bg-[#220A0F] text-white'
                        : 'border-white/[0.08] bg-[#120D0F] text-[#D4D4D8] hover:bg-white/[0.06]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <KeyRound className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
                      <span className="font-medium truncate">
                        Transmitir por convite
                      </span>
                    </span>
                    <span className="text-[10px] text-[#A1A1AA] shrink-0">
                      Código privado
                    </span>
                  </button>
                </div>

                {friendsNeedsLogin && (
                  <div className="rounded-lg border border-[#EF4444]/35 bg-[#1D0A0E] p-2 space-y-1.5">
                    <p className="text-[11px] text-[#FCA5A5] leading-snug">
                      Entre na sua conta para transmitir somente para seus amigos, ou use o
                      modo por convite.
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

              {qualityAndBitrateSection}

              {state.statusMessage && (
                <p className="text-[11px] text-[#A1A1AA] px-1 leading-snug">
                  {state.statusMessage}
                </p>
              )}

              <button
                type="button"
                disabled={isConnecting || friendsNeedsLogin}
                onClick={() =>
                  sendCmd('start-stream', {
                    mode: selectedMode,
                    sourceId: state.selectedSourceId ?? null,
                    sourceName: state.selectedSourceName ?? null,
                    sourceKind: state.selectedSourceKind ?? null,
                    shareAudio: shareAudioEnabled,
                  })
                }
                data-testid="mini-black-start-stream"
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
                      Código de convite privado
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

              {qualityAndBitrateSection}

              {/* Ações rápidas */}
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setMoreSettingsOpen(true);
                    void loadCaptureSources();
                  }}
                  className="min-h-[32px] px-2.5 rounded-xl border border-white/[0.12] bg-[#140E10] hover:bg-white/[0.08] text-white font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[#EF4444]" />
                  Trocar fonte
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
                      data-testid="mini-black-confirm-stop"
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
                  data-testid="mini-black-stop-stream"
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


export interface ElectronMiniBlackHudProps {
  initialState?: Partial<ElectronMiniBlackSyncState>;
  initialFrameSrc?: string | null;
}

const DEFAULT_MINI_BLACK_STATE: ElectronMiniBlackSyncState = {
  active: true,
  windowMode: 'compact',
  activeTab: 'player',
  hasWatchSession: false,
  roomName: null,
  title: 'Mini Tela',
  hostName: null,
  hotkeyLabel: 'F9',
  returnHotkeyLabel: '',
  muted: false,
  volume: 1,
  localPaused: false,
  canPlaybackAudio: true,
  hasAudioTrack: true,
  selectedQuality: 'auto',
  availableQualities: [{ value: 'auto', label: 'Auto' }],
  resolutionText: '--',
  fpsText: '--',
  connectionState: 'disconnected',
  connectionLabel: 'Aguardando transmissão',
  isReconnecting: false,
  endedReason: null,
  isOwnBroadcastLive: false,
  ownBroadcastTitle: null,
  isAuthenticated: false,
  streamsLoading: false,
  friends: [],
  extraLiveStreams: [],
  liveStreamsCount: 0,
  statusNotice: null,
};

function formatPresenceLabel(presence: string): string {
  if (presence === 'away') return 'Ausente';
  if (presence === 'busy') return 'Ocupado';
  if (presence === 'online') return 'Online';
  return 'Offline';
}

export function ElectronMiniBlackHud(props: ElectronMiniBlackHudProps) {
  const { initialState, initialFrameSrc = null } = props;
  const [state, setState] = useState<ElectronMiniBlackSyncState>(() => ({
    ...DEFAULT_MINI_BLACK_STATE,
    ...initialState,
  }));
  const [windowMode, setWindowMode] = useState<MiniBlackWindowMode>(
    initialState?.windowMode ?? 'compact',
  );
  const [activeTab, setActiveTab] = useState<MiniBlackActiveTab>(
    initialState?.activeTab ??
      (initialState?.hasWatchSession ? 'player' : 'player'),
  );
  const [frameSrc, setFrameSrc] = useState<string | null>(initialFrameSrc);
  const [hasBinaryFrame, setHasBinaryFrame] = useState(false);
  const [broadcastSources, setBroadcastSources] = useState<RawDesktopSource[]>(
    [],
  );
  const [broadcastSourcesLoading, setBroadcastSourcesLoading] = useState(false);
  const [copiedBroadcastCode, setCopiedBroadcastCode] = useState(false);
  const [renderedMiniFps, setRenderedMiniFps] = useState<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const canvasElForCtxRef = useRef<HTMLCanvasElement | null>(null);
  const renderFpsCounterRef = useRef<{ windowStart: number; frames: number }>({
    windowStart: 0,
    frames: 0,
  });
  const binaryDecodeBusyRef = useRef(false);
  const pendingBinaryPacketRef = useRef<import('../lib/overlayHotkey').MiniBlackBinaryFramePacket | null>(null);
  const lastRoomRef = useRef<string | null>(initialState?.roomName ?? null);
  const stateRef = useRef(state);
  const windowModeRef = useRef(windowMode);
  stateRef.current = state;
  windowModeRef.current = windowMode;

  const loadMiniTelaSources = useCallback(async () => {
    const bridge = window.blackStreamDesktop;
    if (!bridge?.listDesktopSources) return;
    setBroadcastSourcesLoading(true);
    try {
      const list = await bridge.listDesktopSources({
        includeThumbnails: false,
        includeIcons: false,
        timeoutMs: 3500,
      });
      setBroadcastSources(Array.isArray(list) ? list : []);
    } catch {
      // Preserve last source list
    } finally {
      setBroadcastSourcesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab !== 'broadcast') return;
    void loadMiniTelaSources();
  }, [activeTab, loadMiniTelaSources]);

  useEffect(() => {
    if (!copiedBroadcastCode) return undefined;
    const t = window.setTimeout(() => setCopiedBroadcastCode(false), 2000);
    return () => window.clearTimeout(t);
  }, [copiedBroadcastCode]);

  const tabSelection = useRef(new MiniTabSelection());
  const paintedFrames = useRef(0);
  const activeTabRef = useRef<MiniBlackActiveTab>(activeTab);
  activeTabRef.current = activeTab;
  const flushPendingPacketRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const bridge = window.blackStreamDesktop;
    if (!bridge) return undefined;
    let disposed = false;

    const applyIncomingState = (next: ElectronMiniBlackSyncState | null | undefined) => {
      if (!next || disposed) return;
      setState((prev) => ({ ...prev, ...next }));
      if (next.windowMode) {
        setWindowMode(next.windowMode);
      }
      const acceptTab = tabSelection.current.accept(next.activeTab, performance.now());
      if (acceptTab && next.activeTab && next.activeTab !== activeTabRef.current) {
        setActiveTab(next.activeTab);
      } else if (acceptTab && !next.activeTab && next.roomName && next.roomName !== lastRoomRef.current) {
        setActiveTab('player');
      }
      if ((next.roomName ?? null) !== lastRoomRef.current) {
        lastRoomRef.current = next.roomName ?? null;
        pendingBinaryPacketRef.current = null;
        canvasCtxRef.current = null;
        canvasElForCtxRef.current = null;
        renderFpsCounterRef.current = { windowStart: 0, frames: 0 };
        setRenderedMiniFps(null);
        setHasBinaryFrame(false);
        if (!next.roomName) {
          setFrameSrc(null);
        }
      }
    };

    const drawBinaryPacket = async (
      packet: import('../lib/overlayHotkey').MiniBlackBinaryFramePacket,
    ) => {
      if (disposed || !packet?.bytes) return;
      if (binaryDecodeBusyRef.current) {
        // Keep only the newest packet while decoding current frame (zero queue latency),
        // and immediately ACK any superseded queued packet so sender never stalls 600ms!
        const superseded = pendingBinaryPacketRef.current;
        pendingBinaryPacketRef.current = packet;
        if (superseded && superseded.sequence !== packet.sequence) {
          bridge.sendElectronMiniBlackFrameAck?.(superseded.sequence);
        }
        return;
      }
      // If canvas is not currently mounted (e.g. switching to Player tab), hold the latest frame
      // and still ACK so sender never stalls waiting for a dropped packet.
      if (!canvasRef.current) {
        const superseded = pendingBinaryPacketRef.current;
        pendingBinaryPacketRef.current = packet;
        if (superseded && superseded.sequence !== packet.sequence) {
          bridge.sendElectronMiniBlackFrameAck?.(superseded.sequence);
        }
        bridge.sendElectronMiniBlackFrameAck?.(packet.sequence);
        return;
      }

      binaryDecodeBusyRef.current = true;
      try {
        let current: import('../lib/overlayHotkey').MiniBlackBinaryFramePacket | null = packet;
        while (current && !disposed) {
          pendingBinaryPacketRef.current = null;
          const canvas: HTMLCanvasElement | null = canvasRef.current;
          const seq = current.sequence;
          if (!canvas) {
            pendingBinaryPacketRef.current = current;
            bridge.sendElectronMiniBlackFrameAck?.(seq);
            break;
          }
          if (typeof createImageBitmap === 'function') {
            const rawBytes =
              current.bytes instanceof Uint8Array
                ? current.bytes
                : new Uint8Array(current.bytes as ArrayBufferLike);
            const blobPart: ArrayBuffer =
              rawBytes.buffer instanceof ArrayBuffer &&
              rawBytes.byteOffset === 0 &&
              rawBytes.byteLength === rawBytes.buffer.byteLength
                ? rawBytes.buffer
                : rawBytes.slice().buffer;
            const blob = new Blob([blobPart], {
              type: current.mimeType || 'image/jpeg',
            });
            const room = lastRoomRef.current;
            const bitmap = await createImageBitmap(blob).catch(() => null);
            if (!bitmap) {
              bridge.sendElectronMiniBlackFrameAck?.(seq);
              current = pendingBinaryPacketRef.current;
              continue;
            }
            try {
              if (!disposed && room === lastRoomRef.current && canvas === canvasRef.current &&
                  activeTabRef.current === 'player') {
                const targetCanvas = canvasRef.current;
                const drawW = bitmap.width || current.width;
                const drawH = bitmap.height || current.height;
                const resized =
                  targetCanvas.width !== drawW || targetCanvas.height !== drawH;
                if (resized) {
                  targetCanvas.width = drawW;
                  targetCanvas.height = drawH;
                }
                if (canvasElForCtxRef.current !== targetCanvas || !canvasCtxRef.current) {
                  canvasElForCtxRef.current = targetCanvas;
                  canvasCtxRef.current = targetCanvas.getContext('2d', {
                    alpha: false,
                    desynchronized: true,
                  });
                }
                const ctx = canvasCtxRef.current;
                if (ctx) {
                  if (resized) {
                    ctx.imageSmoothingEnabled = true;
                    ctx.imageSmoothingQuality = 'high';
                  }
                  ctx.drawImage(bitmap, 0, 0, drawW, drawH);
                  paintedFrames.current++;
                } else {
                  current = pendingBinaryPacketRef.current;
                  continue;
                }
                setHasBinaryFrame((prev) => (prev ? prev : true));

                const nowMs = performance.now();
                const counter = renderFpsCounterRef.current;
                if (counter.windowStart === 0) {
                  counter.windowStart = nowMs;
                }
                counter.frames += 1;
                const elapsedMs = nowMs - counter.windowStart;
                if (elapsedMs >= 1000) {
                  const measuredFps = Math.round((counter.frames * 1000) / elapsedMs);
                  counter.windowStart = nowMs;
                  counter.frames = 0;
                  setRenderedMiniFps(measuredFps);
                }
              }
            } finally {
              bitmap.close();
              bridge.sendElectronMiniBlackFrameAck?.(seq);
            }
          } else {
            bridge.sendElectronMiniBlackFrameAck?.(seq);
          }
          current = pendingBinaryPacketRef.current;
        }
      } catch {
        bridge.sendElectronMiniBlackFrameAck?.(packet.sequence);
      } finally {
        binaryDecodeBusyRef.current = false;
      }
    };

    flushPendingPacketRef.current = () => {
      if (disposed) return;
      const queued = pendingBinaryPacketRef.current;
      if (queued && canvasRef.current && !binaryDecodeBusyRef.current) {
        pendingBinaryPacketRef.current = null;
        void drawBinaryPacket(queued);
      }
    };

    const disposeState = bridge.onElectronMiniBlackState?.((next) => {
      applyIncomingState(next);
    });
    const disposeFrame = bridge.onElectronMiniBlackFrame?.((dataUrl) => {
      if (typeof dataUrl === 'string' && dataUrl) {
        setFrameSrc(dataUrl);
      }
    });
    const disposeBinaryFrame = bridge.onElectronMiniBlackFrameBinary?.((packet) => {
      void drawBinaryPacket(packet);
    });
    const disposeWindowState = bridge.onElectronMiniBlackWindowState?.((ws) => {
      if (ws?.windowMode) {
        setWindowMode(ws.windowMode);
      }
    });

    // Pull latest state immediately on mount (eliminates did-finish-load timing race)
    // and notify mainWindow that Mini Tela is mounted and ready for immediate frame #1.
    void bridge.getMiniBlackState?.().then((initial) => {
      if (initial) {
        applyIncomingState(initial);
      }
    }).catch(() => {});
    bridge.notifyMiniBlackReady?.();

    return () => {
      disposed = true;
      flushPendingPacketRef.current = null;
      pendingBinaryPacketRef.current = null;
      canvasCtxRef.current = null;
      canvasElForCtxRef.current = null;
      disposeState?.();
      disposeFrame?.();
      disposeBinaryFrame?.();
      disposeWindowState?.();
    };
  }, []);

  // Recover canvas cleanly whenever switching away from or returning to the Player tab
  useEffect(() => {
    if (activeTab !== 'player') {
      canvasCtxRef.current = null;
      canvasElForCtxRef.current = null;
      setHasBinaryFrame(false);
      return;
    }
    canvasCtxRef.current = null;
    canvasElForCtxRef.current = null;
    flushPendingPacketRef.current?.();
    window.blackStreamDesktop?.notifyMiniBlackReady?.();
  }, [activeTab]);

  // Watchdog: if Mini Tela is on the Player tab with an active connected stream yet
  // stops receiving binary frames for > 2.5s (e.g., after P2P reconnect or focus switch),
  // notify mainWindow to reset scheduler delivery state and resume smooth playback.
  useEffect(() => {
    if (
      activeTab !== 'player' ||
      !state.hasWatchSession ||
      !state.roomName ||
      state.localPaused ||
      state.endedReason ||
      state.connectionState !== 'connected'
    ) {
      return undefined;
    }
    let lastObservedFrames = paintedFrames.current;
    let stagnantTicks = 0;
    let resets = 0;
    const timer = window.setInterval(() => {
      const currentFrames = paintedFrames.current;
      if (currentFrames === lastObservedFrames && !binaryDecodeBusyRef.current) {
        stagnantTicks += 1;
        if (stagnantTicks >= 2 && resets < 2) {
          resets++;
          stagnantTicks = 0;
          window.blackStreamDesktop?.notifyMiniBlackReady?.();
        }
      } else {
        stagnantTicks = 0;
        if (currentFrames !== lastObservedFrames) resets = 0;
        lastObservedFrames = currentFrames;
      }
    }, 1_500);
    return () => window.clearInterval(timer);
  }, [
    activeTab,
    state.hasWatchSession,
    state.roomName,
    state.localPaused,
    state.endedReason,
    state.connectionState,
  ]);

  const sendCmd = (type: string, payload?: unknown) => {
    window.blackStreamDesktop?.sendElectronMiniBlackCommand?.({ type, payload });
  };

  // Handle keyboard shortcuts natively inside the focused Mini Tela window
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isEditableKeyboardTarget(e.target)) return;

      if (e.key === 'Escape' && windowModeRef.current === 'fullscreen') {
        e.preventDefault();
        sendCmd('exit-fullscreen');
        return;
      }

      const bindings = stateRef.current.shortcutBindings;
      // Avoid double-toggling F9 when Electron OS-level globalShortcut already owns miniBlackToggle
      const toggleHandledGlobally =
        Boolean(window.blackStreamDesktop?.isElectronDesktop) &&
        stateRef.current.miniBlackToggleRegisteredGlobally !== false;
      if (
        !toggleHandledGlobally &&
        bindings?.miniBlackToggle &&
        matchesShortcutBinding(e, bindings.miniBlackToggle)
      ) {
        e.preventDefault();
        sendCmd('close');
        return;
      }
      if (
        stateRef.current.hasWatchSession &&
        bindings?.playerPlayPause &&
        matchesShortcutBinding(e, bindings.playerPlayPause)
      ) {
        e.preventDefault();
        sendCmd('toggle-play-pause');
        return;
      }
      if (
        stateRef.current.hasWatchSession &&
        bindings?.playerMuteToggle &&
        matchesShortcutBinding(e, bindings.playerMuteToggle)
      ) {
        e.preventDefault();
        sendCmd('toggle-mute');
        return;
      }
      if (
        bindings?.playerFullscreen &&
        matchesShortcutBinding(e, bindings.playerFullscreen)
      ) {
        e.preventDefault();
        sendCmd('toggle-fullscreen');
        return;
      }

      // Fallback default binding (F9) ONLY when not already handled by Electron globalShortcut
      if (!bindings && !toggleHandledGlobally) {
        if ((e.code === 'F9' || e.key === 'F9') && !e.shiftKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          sendCmd('close');
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const hasWatchSession = Boolean(state.hasWatchSession && state.roomName);
  const vol = state.muted ? 0 : (state.volume ?? 1);
  const isExpanded = windowMode === 'expanded';
  const isFullscreen = windowMode === 'fullscreen';
  const friends = state.friends ?? [];
  const streamingFriends = friends.filter((f) => f.status === 'streaming' && f.stream);
  const onlineFriends = friends.filter((f) => f.status === 'online');
  const offlineFriends = friends.filter((f) => f.status === 'offline');
  const extraLiveStreams = state.extraLiveStreams ?? [];
  const liveCount =
    typeof state.liveStreamsCount === 'number'
      ? state.liveStreamsCount
      : streamingFriends.length + extraLiveStreams.length;
  const availableQualities =
    state.availableQualities && state.availableQualities.length > 0
      ? state.availableQualities
      : [{ value: 'auto' as MiniBlackQualityValue, label: 'Auto' }];
  const currentQuality: MiniBlackQualityValue = availableQualities.some(
    (q) => q.value === state.selectedQuality,
  )
    ? (state.selectedQuality ?? 'auto')
    : availableQualities[0].value;
  const endedReason = state.endedReason ?? null;
  const localPaused = Boolean(state.localPaused);
  const isReconnecting = Boolean(state.isReconnecting);
  const connectionLabel =
    endedReason
      ? 'Transmissão encerrada'
      : localPaused
        ? 'Reprodução pausada'
        : state.connectionLabel ||
          (state.connectionState === 'connected'
            ? 'AO VIVO'
            : state.connectionState === 'reconnecting'
              ? 'Reconectando...'
              : state.connectionState === 'connecting'
                ? 'Conectando...'
                : 'Pronto');

  const statusDotColor =
    endedReason || !hasWatchSession
      ? 'bg-[#71717A]'
      : localPaused
        ? 'bg-[#F59E0B]'
        : isReconnecting || state.connectionState === 'connecting'
          ? 'bg-[#F59E0B] animate-pulse'
          : 'bg-[#EF4444] animate-pulse';

  const handleSelectWatchStream = (roomName: string, streamMode?: string) => {
    tabSelection.current.select('player', performance.now());
    setActiveTab('player');
    sendCmd('watch-stream', { roomName, streamMode: streamMode || 'friends' });
  };

  const handleSelectTab = (nextTab: MiniBlackActiveTab) => {
    tabSelection.current.select(nextTab, performance.now());
    setActiveTab(nextTab);
    sendCmd('set-tab', nextTab);
  };

  // Shared global broadcast state mirrored from BroadcastView / App (identical to Mini Black F10)
  const bState: ElectronOverlaySyncState = state.broadcast ?? {
    live: Boolean(state.isOwnBroadcastLive),
    connecting: false,
    title: state.ownBroadcastTitle ?? undefined,
    isAuthenticated: Boolean(state.isAuthenticated),
    selectedMode: state.isAuthenticated ? 'friends' : 'guest-private',
    activeMode: state.isAuthenticated ? 'friends' : 'guest-private',
    quality: '1080p',
    supportedQualities: ['480p', '720p', '1080p', '1440p', '2160p'],
    fps: 60,
    supportedFps: [30, 60, 90],
    manualBitrateMbps: null,
    autoBitrateBps: getBitrateForPreset('1080p', 60),
    minManualBitrateMbps: MIN_MANUAL_BITRATE_MBPS,
    maxManualBitrateMbps: MAX_DESKTOP_MANUAL_BITRATE_MBPS,
    audioBitrateKbps: DEFAULT_DESKTOP_AUDIO_BITRATE_KBPS,
    shareAudio: true,
    hasAudioTrack: false,
    outgoingAudioMuted: false,
    outgoingAudioVolume: 1,
    viewerCount: 0,
  };
  const bLive = Boolean(bState.live);
  const bConnecting = Boolean(bState.connecting) && !bLive;
  const bIsAuthenticated = Boolean(bState.isAuthenticated ?? state.isAuthenticated);
  const bSelectedMode: 'friends' | 'guest-private' =
    bState.selectedMode ?? (bIsAuthenticated ? 'friends' : 'guest-private');
  const bFriendsNeedsLogin = bSelectedMode === 'friends' && !bIsAuthenticated;
  const bRawQualities = (
    bState.supportedQualities && bState.supportedQualities.length > 0
      ? bState.supportedQualities
      : ['480p', '720p', '1080p', '1440p', '2160p']
  ) as StreamQuality[];
  const bQualities: StreamQuality[] = bRawQualities.includes('1440p')
    ? bRawQualities
    : (['480p', '720p', '1080p', '1440p', '2160p'] as StreamQuality[]).filter(
        (q) => q === '1440p' || bRawQualities.includes(q),
      );
  const bQuality = (bState.quality ?? '1080p') as StreamQuality;
  const bRawSupportedFps = (
    bState.supportedFps && bState.supportedFps.length > 0
      ? bState.supportedFps
      : [30, 60, 90]
  ).filter((f): f is StreamFps => f === 30 || f === 60 || f === 90);
  const bSupportedFps: StreamFps[] =
    bRawSupportedFps.length > 0 ? bRawSupportedFps : [30, 60, 90];
  const bFps: StreamFps =
    bState.fps === 30 || bState.fps === 60 || bState.fps === 90
      ? bState.fps
      : bState.fps === 120
        ? 90
        : 60;
  const bAudioBitrateKbps: DesktopAudioBitrateKbps =
    sanitizeDesktopAudioBitrateKbps(
      bState.audioBitrateKbps ?? DEFAULT_DESKTOP_AUDIO_BITRATE_KBPS,
    );
  const bShareAudio = bState.shareAudio !== false;
  const bMinBitrate = bState.minManualBitrateMbps ?? MIN_MANUAL_BITRATE_MBPS;
  const bMaxBitrate =
    bState.maxManualBitrateMbps ?? MAX_DESKTOP_MANUAL_BITRATE_MBPS;
  const bManualBitrate =
    typeof bState.manualBitrateMbps === 'number' &&
    Number.isFinite(bState.manualBitrateMbps)
      ? Math.min(
          bMaxBitrate,
          Math.max(bMinBitrate, Math.round(bState.manualBitrateMbps)),
        )
      : null;
  const bAutoBitrateBps =
    typeof bState.autoBitrateBps === 'number' && bState.autoBitrateBps > 0
      ? bState.autoBitrateBps
      : getBitrateForPreset(bQuality, bFps);
  const bSliderBitrate =
    bManualBitrate ??
    Math.min(
      bMaxBitrate,
      Math.max(bMinBitrate, Math.round(bAutoBitrateBps / 1_000_000)),
    );

  const handleCopyBroadcastInvite = async () => {
    const code = bState.inviteCode?.trim();
    if (!code) return;
    try {
      if (window.blackStreamDesktop?.copyTextToClipboard) {
        const res = await window.blackStreamDesktop.copyTextToClipboard(code);
        if (res?.ok) {
          setCopiedBroadcastCode(true);
          return;
        }
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
        setCopiedBroadcastCode(true);
      }
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div
      data-testid="electron-mini-black-window"
      data-window-mode={windowMode}
      data-active-tab={activeTab}
      className={`h-screen w-screen bg-[#060608] text-[#F7F7F8] flex flex-col overflow-hidden border border-[#DC2626]/50 select-none ${
        isFullscreen ? '' : 'p-[4px] bs-no-drag'
      }`}
    >
      <div className="bs-no-drag flex-1 min-h-0 flex flex-col overflow-hidden">
      {/* Top Bar: ONLY the bar from far-left up to immediately before X is draggable */}
      <header className="bg-[#12080B] border-b border-white/[0.08] flex items-stretch justify-between shrink-0">
        <div
          data-testid="mini-tela-drag-handle"
          className={`flex-1 min-w-0 pl-2.5 pr-1 py-1.5 flex items-center justify-between gap-2 ${
            isFullscreen ? '' : 'bs-window-drag cursor-move'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <span className={`w-2 h-2 rounded-full shrink-0 ${statusDotColor}`} />
            <span className="text-[11px] font-semibold text-white truncate">
              Mini Tela ·{' '}
              {activeTab === 'broadcast'
                ? bLive
                  ? 'Transmitindo'
                  : 'Transmitir'
                : hasWatchSession
                  ? state.title || state.hostName || 'BLACK STREAM'
                  : 'Assistir'}
            </span>
            {(state.isOwnBroadcastLive || bLive) && (
              <span
                data-testid="mini-black-own-broadcast-badge"
                title={`Sua transmissão continua ao vivo: ${state.ownBroadcastTitle || bState.title || 'Ao vivo'}`}
                className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#DC2626]/20 border border-[#DC2626]/45 text-[9px] font-semibold text-[#FCA5A5] shrink-0"
              >
                <Radio className="w-2.5 h-2.5 text-[#EF4444]" />
                Sua live ativa
              </span>
            )}
          </div>

          <div className="bs-no-drag flex items-center gap-1 shrink-0 cursor-default">
            {/* Tab Switcher: Player / Assistir / Transmitir */}
            <div
              role="tablist"
              aria-label="Abas do Mini Tela"
              className="bs-no-drag inline-flex items-center rounded-md bg-black/45 border border-white/[0.08] p-0.5 mr-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'player'}
                onClick={() => handleSelectTab('player')}
                className={`px-2 py-0.5 rounded text-[10px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  activeTab === 'player'
                    ? 'bg-[#DC2626] text-white'
                    : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                <Tv className="w-3 h-3" />
                Player
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'watch'}
                onClick={() => handleSelectTab('watch')}
                className={`px-2 py-0.5 rounded text-[10px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  activeTab === 'watch'
                    ? 'bg-[#DC2626] text-white'
                    : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                <Users className="w-3 h-3" />
                Assistir
                {liveCount > 0 && (
                  <span className="px-1 rounded bg-white/15 text-[9px] font-mono-tabular text-white">
                    {liveCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                data-testid="mini-tela-tab-broadcast"
                aria-selected={activeTab === 'broadcast'}
                onClick={() => handleSelectTab('broadcast')}
                className={`px-2 py-0.5 rounded text-[10px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  activeTab === 'broadcast'
                    ? 'bg-[#DC2626] text-white'
                    : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                <Radio className="w-3 h-3" />
                Transmitir
                {bLive && (
                  <span className="w-1.5 h-1.5 rounded-full bg-[#FCA5A5] animate-pulse" />
                )}
              </button>
            </div>

            <button
              type="button"
              onClick={() => sendCmd('toggle-expand')}
              title={isExpanded ? 'Recolher janela do Mini Tela' : 'Expandir janela do Mini Tela'}
              aria-label={isExpanded ? 'Recolher janela' : 'Expandir janela'}
              className="w-6 h-6 rounded bg-white/[0.06] hover:bg-white/[0.14] text-[#D4D4D8] hover:text-white inline-flex items-center justify-center cursor-pointer"
            >
              {isExpanded ? (
                <Minimize2 className="w-3 h-3" />
              ) : (
                <Maximize2 className="w-3 h-3" />
              )}
            </button>

            <button
              type="button"
              onClick={() => sendCmd('toggle-fullscreen')}
              title={isFullscreen ? 'Sair da tela cheia (Esc)' : 'Tela cheia no Mini Tela'}
              aria-label={isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
              className="w-6 h-6 rounded bg-white/[0.06] hover:bg-white/[0.14] text-[#D4D4D8] hover:text-white inline-flex items-center justify-center cursor-pointer"
            >
              {isFullscreen ? (
                <Shrink className="w-3 h-3 text-[#EF4444]" />
              ) : (
                <Expand className="w-3 h-3" />
              )}
            </button>

            <button
              type="button"
              onClick={() => sendCmd('return-focus')}
              title="Voltar ao player normal"
              className="px-2 py-1 rounded bg-[#DC2626] hover:bg-[#EF4444] text-[10px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <CornerUpLeft className="w-3 h-3" />
              Voltar ao player
            </button>
          </div>
        </div>

        <div
          data-testid="mini-tela-close-region"
          className="bs-no-drag flex items-center pr-2.5 pl-0.5 py-1.5 shrink-0"
        >
          <button
            type="button"
            onClick={() => sendCmd('close')}
            title={
              state.hotkeyLabel
                ? `Fechar Mini Tela (${state.hotkeyLabel})`
                : 'Fechar Mini Tela'
            }
            aria-label="Fechar Mini Tela"
            className="bs-no-drag w-6 h-6 rounded bg-white/[0.06] hover:bg-[#DC2626]/40 text-[#D4D4D8] hover:text-white inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </header>

      {/* Main Content Area: Broadcast Tab, Assistir Tab, OR Player Tab */}
      {activeTab === 'broadcast' ? (
        <section
          data-testid="mini-tela-broadcast-panel"
          aria-label="Aba Transmitir do Mini Tela"
          className="bs-no-drag flex-1 overflow-y-auto p-3 space-y-2.5 bg-[#070609] text-xs"
        >
          {/* Status da transmissão compartilhada */}
          <div className="rounded-xl border border-white/[0.08] bg-[#0D0A0E] px-3 py-2 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-white">
              <Radio
                className={`w-3.5 h-3.5 ${
                  bLive
                    ? 'text-[#EF4444] animate-pulse'
                    : bConnecting
                      ? 'text-[#F59E0B] animate-pulse'
                      : 'text-[#A1A1AA]'
                }`}
              />
              {bLive
                ? 'TRANSMITINDO AO VIVO'
                : bConnecting
                  ? 'Conectando...'
                  : 'Pronto para transmitir'}
            </span>
            <span className="font-mono-tabular text-[11px] text-[#D4D4D8]">
              {bLive
                ? `${bState.currentResolution || formatStreamQualityLabel(bQuality)} · ${bState.currentFps ?? bFps} FPS · ${bState.viewerCount ?? 0} espectadores`
                : `${formatStreamQualityLabel(bQuality)} · ${bFps} FPS · ${bAudioBitrateKbps}k`}
            </span>
          </div>

          {!bLive && (
            <div className="rounded-xl border border-white/[0.08] bg-[#0D0A0E] p-2.5 space-y-1.5">
              <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                Modo da transmissão
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={bConnecting}
                  onClick={() => sendCmd('broadcast-set-mode', 'friends')}
                  className={`min-h-[32px] px-2 rounded-lg border text-[11px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                    bSelectedMode === 'friends'
                      ? 'border-[#DC2626] bg-[#220A0F] text-white'
                      : 'border-white/[0.08] bg-[#140E10] text-[#D4D4D8]'
                  }`}
                >
                  <Users className="w-3.5 h-3.5 text-[#EF4444]" />
                  Amigos
                </button>
                <button
                  type="button"
                  disabled={bConnecting}
                  onClick={() => sendCmd('broadcast-set-mode', 'guest-private')}
                  className={`min-h-[32px] px-2 rounded-lg border text-[11px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                    bSelectedMode === 'guest-private'
                      ? 'border-[#DC2626] bg-[#220A0F] text-white'
                      : 'border-white/[0.08] bg-[#140E10] text-[#D4D4D8]'
                  }`}
                >
                  <KeyRound className="w-3.5 h-3.5 text-[#EF4444]" />
                  Por convite
                </button>
              </div>
              {bFriendsNeedsLogin && (
                <div className="rounded-lg border border-[#EF4444]/35 bg-[#1D0A0E] px-2.5 py-1.5 flex items-center justify-between gap-2">
                  <span className="text-[10px] text-[#FCA5A5]">
                    Entre na conta para transmitir para amigos.
                  </span>
                  <button
                    type="button"
                    onClick={() => sendCmd('open-account')}
                    className="px-2 py-1 rounded bg-white/[0.1] hover:bg-white/[0.16] text-[10px] font-semibold text-white cursor-pointer shrink-0"
                  >
                    Entrar
                  </button>
                </div>
              )}
            </div>
          )}

          {bLive && bState.inviteCode && (
            <div className="rounded-xl border border-[#DC2626]/40 bg-[#16080B] p-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="block text-[10px] text-[#FCA5A5]">
                  Código de convite
                </span>
                <span className="font-mono-tabular text-sm font-bold tracking-[0.16em] text-white select-text">
                  {bState.inviteCode}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleCopyBroadcastInvite()}
                className="px-2.5 py-1 rounded-md bg-[#DC2626] hover:bg-[#EF4444] text-[10px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                {copiedBroadcastCode ? (
                  <>
                    <Check className="w-3 h-3" />
                    Copiado
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    Copiar
                  </>
                )}
              </button>
            </div>
          )}

          {/* Qualidade + FPS + Bitrate + Áudio Opus */}
          <div className="rounded-xl border border-white/[0.08] bg-[#0D0A0E] p-2.5 space-y-2.5">
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-[#A1A1AA]">
                <span>Qualidade</span>
                <span className="font-mono-tabular text-white font-semibold">
                  {formatStreamQualityLabel(bQuality)}
                </span>
              </div>
              <div
                className="grid gap-1"
                style={{
                  gridTemplateColumns: `repeat(${Math.min(5, Math.max(3, bQualities.length))}, minmax(0, 1fr))`,
                }}
              >
                {bQualities.map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={bConnecting || Boolean(bState.isUpdatingSettings)}
                    onClick={() => sendCmd('broadcast-set-quality', q)}
                    className={`min-h-[26px] rounded-md text-[10px] font-semibold font-mono-tabular cursor-pointer disabled:opacity-50 ${
                      bQuality === q
                        ? 'bg-[#DC2626] text-white'
                        : 'bg-[#140E10] text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    {formatStreamQualityLabel(q)}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <span className="block text-[10px] text-[#A1A1AA]">FPS</span>
                <div className="grid grid-cols-4 gap-1">
                  {bSupportedFps.map((f) => (
                    <button
                      key={f}
                      type="button"
                      disabled={bConnecting || Boolean(bState.isUpdatingSettings)}
                      onClick={() => sendCmd('broadcast-set-fps', f)}
                      className={`min-h-[24px] rounded text-[10px] font-semibold font-mono-tabular cursor-pointer disabled:opacity-50 ${
                        bFps === f
                          ? 'bg-[#DC2626] text-white'
                          : 'bg-[#140E10] text-[#A1A1AA] hover:text-white'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <span className="block text-[10px] text-[#A1A1AA]">
                  Áudio Opus
                </span>
                <div className="grid grid-cols-4 gap-1">
                  {DESKTOP_AUDIO_BITRATE_OPTIONS.map((kbps) => (
                    <button
                      key={kbps}
                      type="button"
                      disabled={bConnecting}
                      onClick={() => sendCmd('broadcast-set-audio-bitrate', kbps)}
                      className={`min-h-[24px] rounded text-[10px] font-semibold font-mono-tabular cursor-pointer disabled:opacity-50 ${
                        bAudioBitrateKbps === kbps
                          ? 'bg-[#DC2626] text-white'
                          : 'bg-[#140E10] text-[#A1A1AA] hover:text-white'
                      }`}
                    >
                      {kbps}k
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-[#A1A1AA]">
                <span>Bitrate de vídeo</span>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono-tabular text-white font-semibold">
                    {bManualBitrate !== null
                      ? `${bManualBitrate} Mbps`
                      : `Auto (${formatOverlayBitrateMbps(bAutoBitrateBps)})`}
                  </span>
                  <button
                    type="button"
                    disabled={bConnecting || Boolean(bState.isUpdatingSettings)}
                    onClick={() => sendCmd('broadcast-set-bitrate', null)}
                    className={`px-1.5 py-0.5 rounded text-[9px] font-semibold border cursor-pointer disabled:opacity-50 ${
                      bManualBitrate === null
                        ? 'border-[#DC2626] bg-[#260B11] text-[#FCA5A5]'
                        : 'border-white/[0.12] bg-[#140E10] text-[#A1A1AA]'
                    }`}
                  >
                    Auto
                  </button>
                </div>
              </div>
              <input
                type="range"
                min={bMinBitrate}
                max={bMaxBitrate}
                step={1}
                disabled={bConnecting || Boolean(bState.isUpdatingSettings)}
                value={bSliderBitrate}
                onChange={(e) =>
                  sendCmd('broadcast-set-bitrate', Number(e.target.value))
                }
                aria-label="Bitrate da transmissão no Mini Tela"
                className="w-full accent-[#DC2626] cursor-pointer disabled:opacity-45"
              />
            </div>

            <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.06]">
              <span className="text-[10px] text-[#A1A1AA]">
                {bLive ? 'Áudio transmitido' : 'Capturar áudio'}
              </span>
              {bLive ? (
                <button
                  type="button"
                  disabled={!bState.hasAudioTrack}
                  onClick={() => sendCmd('broadcast-toggle-mute')}
                  className={`px-2 py-1 rounded-md text-[10px] font-semibold inline-flex items-center gap-1 border cursor-pointer disabled:opacity-45 ${
                    bState.outgoingAudioMuted
                      ? 'border-[#EF4444]/50 bg-[#3B0D14] text-[#FCA5A5]'
                      : 'border-white/[0.1] bg-[#140E10] text-white'
                  }`}
                >
                  {bState.outgoingAudioMuted ? (
                    <>
                      <VolumeX className="w-3 h-3 text-[#EF4444]" />
                      Mudo
                    </>
                  ) : (
                    <>
                      <Volume2 className="w-3 h-3 text-[#EF4444]" />
                      Ativo
                    </>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={bConnecting}
                  onClick={() => sendCmd('broadcast-set-share-audio', !bShareAudio)}
                  className={`px-2 py-1 rounded-md text-[10px] font-semibold border cursor-pointer disabled:opacity-45 ${
                    bShareAudio
                      ? 'border-[#DC2626] bg-[#260B11] text-[#FCA5A5]'
                      : 'border-white/[0.1] bg-[#140E10] text-[#A1A1AA]'
                  }`}
                >
                  {bShareAudio ? 'Ativo' : 'Desativado'}
                </button>
              )}
            </div>
          </div>

          {/* Fonte de captura */}
          <div className="rounded-xl border border-white/[0.08] bg-[#0D0A0E] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-[#A1A1AA] truncate">
                Fonte:{' '}
                <strong className="text-white font-medium">
                  {bState.selectedSourceName || 'Tela principal (auto)'}
                </strong>
              </span>
              <button
                type="button"
                onClick={() => void loadMiniTelaSources()}
                disabled={broadcastSourcesLoading}
                className="px-2 py-0.5 rounded bg-white/[0.06] hover:bg-white/[0.12] text-[10px] text-[#E4E4E7] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 shrink-0"
              >
                <RefreshCw
                  className={`w-2.5 h-2.5 text-[#EF4444] ${broadcastSourcesLoading ? 'animate-spin' : ''}`}
                />
                Atualizar
              </button>
            </div>
            <div className="bs-no-drag max-h-[115px] overflow-y-auto space-y-1 pr-0.5">
              {broadcastSources.length === 0 ? (
                <p className="text-[10px] text-[#71717A] py-1">
                  {broadcastSourcesLoading
                    ? 'Listando telas e janelas...'
                    : 'A tela principal será usada automaticamente se nenhuma fonte for escolhida.'}
                </p>
              ) : (
                broadcastSources.map((src) => {
                  const isSel = bState.selectedSourceId === src.id;
                  return (
                    <button
                      key={src.id}
                      type="button"
                      disabled={bConnecting}
                      onClick={() =>
                        sendCmd('broadcast-set-source', {
                          sourceId: src.id,
                          sourceName: src.name,
                          sourceKind: src.kind,
                          processHint: src.processHint ?? null,
                        })
                      }
                      className={`w-full px-2 py-1.5 rounded-md border text-left flex items-center justify-between gap-1.5 text-[10px] cursor-pointer disabled:opacity-50 ${
                        isSel
                          ? 'border-[#DC2626] bg-[#220A0F] text-white'
                          : 'border-white/[0.07] bg-[#120D0F] text-[#D4D4D8] hover:bg-white/[0.06]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 min-w-0">
                        <Monitor className="w-3 h-3 text-[#EF4444] shrink-0" />
                        <span className="truncate">{src.name}</span>
                      </span>
                      <span className="text-[9px] uppercase text-[#A1A1AA] shrink-0">
                        {src.kind === 'screen' ? 'Tela' : 'Janela'}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {bState.statusMessage && (
            <p className="text-[11px] text-[#FCA5A5] px-1 leading-snug">
              {bState.statusMessage}
            </p>
          )}

          {/* Iniciar / Encerrar transmissão diretamente pelo Mini Tela */}
          {!bLive ? (
            <button
              type="button"
              disabled={bConnecting || bFriendsNeedsLogin}
              onClick={() =>
                sendCmd('broadcast-start', {
                  mode: bSelectedMode,
                  sourceId: bState.selectedSourceId ?? null,
                  sourceName: bState.selectedSourceName ?? null,
                  sourceKind: bState.selectedSourceKind ?? null,
                  shareAudio: bShareAudio,
                })
              }
              data-testid="mini-tela-start-broadcast"
              className="w-full min-h-[36px] px-3 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              {bConnecting ? 'Iniciando transmissão...' : 'Iniciar transmissão'}
            </button>
          ) : bState.confirmingStop ? (
            <div className="rounded-xl border border-[#EF4444]/60 bg-[#260B11] p-2.5 space-y-2">
              <p className="text-[11px] text-[#FCA5A5] font-medium">
                Confirmar encerramento da transmissão?
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => sendCmd('broadcast-cancel-stop')}
                  className="min-h-[30px] rounded-lg border border-white/[0.12] bg-[#120D0F] text-white font-medium cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => sendCmd('broadcast-confirm-stop')}
                  data-testid="mini-tela-confirm-stop"
                  className="min-h-[30px] rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold cursor-pointer"
                >
                  Encerrar
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => sendCmd('broadcast-request-stop')}
              data-testid="mini-tela-stop-broadcast"
              className="w-full min-h-[36px] px-3 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              ENCERRAR TRANSMISSÃO
            </button>
          )}
        </section>
      ) : activeTab === 'watch' ? (
        <section
          aria-label="Aba Assistir do Mini Tela"
          className="flex-1 overflow-y-auto p-3 space-y-3 bg-[#070609]"
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.08]">
            <div>
              <h2 className="text-xs font-semibold text-white">
                Transmissões dos amigos
              </h2>
              <p className="text-[10px] text-[#A1A1AA]">
                {streamingFriends.length} transmitindo · {onlineFriends.length} online ·{' '}
                {offlineFriends.length} offline
              </p>
            </div>
            <button
              type="button"
              onClick={() => sendCmd('refresh-directory')}
              aria-label="Atualizar lista de amigos e transmissões"
              className="h-7 px-2 rounded-md border border-white/[0.1] bg-white/[0.05] hover:bg-white/[0.1] text-[10px] font-medium text-[#E4E4E7] inline-flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw
                className={`w-3 h-3 text-[#EF4444] ${state.streamsLoading ? 'animate-spin' : ''}`}
              />
              Atualizar
            </button>
          </div>

          {state.statusNotice && (
            <div className="rounded-lg border border-[#EF4444]/40 bg-[#220A0F] px-2.5 py-1.5 text-[11px] text-[#FCA5A5]">
              {state.statusNotice}
            </div>
          )}

          {!state.isAuthenticated && (
            <div className="rounded-lg border border-white/[0.08] bg-[#0F0C10] px-2.5 py-2 text-[11px] text-[#A1A1AA]">
              Entre na sua conta no app principal para ver seus amigos online e transmissões de amigos.
            </div>
          )}

          {/* 1. Amigos transmitindo agora */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[#FCA5A5]">
              <span>Transmitindo agora</span>
              <span className="font-mono-tabular">{streamingFriends.length}</span>
            </div>

            {streamingFriends.length === 0 ? (
              <div className="rounded-xl border border-white/[0.07] bg-[#0D0A0E] px-3 py-3 text-center text-[11px] text-[#A1A1AA]">
                Nenhum amigo transmitindo neste momento.
              </div>
            ) : (
              <div className="space-y-1.5">
                {streamingFriends.map((friend) => {
                  const stream = friend.stream!;
                  const isWatchingThis = hasWatchSession && state.roomName === stream.roomName;
                  return (
                    <div
                      key={friend.id}
                      data-friend-status="streaming"
                      className={`rounded-xl border p-2.5 flex items-center justify-between gap-2.5 transition-colors ${
                        isWatchingThis
                          ? 'border-[#DC2626] bg-[#220A0F]'
                          : 'border-[#DC2626]/30 bg-[#120A0D] hover:border-[#EF4444]/60'
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="w-2 h-2 rounded-full bg-[#EF4444] animate-pulse shrink-0" />
                          <span className="text-xs font-semibold text-white truncate">
                            {friend.name}
                          </span>
                          <span className="text-[10px] text-[#FCA5A5] font-semibold uppercase shrink-0">
                            Ao vivo
                          </span>
                        </div>
                        <p className="text-[11px] text-[#D4D4D8] truncate">
                          {stream.title}
                        </p>
                        <div className="flex items-center gap-2 text-[10px] text-[#A1A1AA] font-mono-tabular">
                          <span>{formatStreamQualityLabel(stream.quality)}</span>
                          <span>·</span>
                          <span>
                            {stream.viewerCount}{' '}
                            {stream.viewerCount === 1 ? 'espectador' : 'espectadores'}
                          </span>
                          {!stream.hasAudio && (
                            <>
                              <span>·</span>
                              <span>Sem áudio</span>
                            </>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          handleSelectWatchStream(stream.roomName, stream.streamMode)
                        }
                        className={`shrink-0 h-8 px-3 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                          isWatchingThis
                            ? 'bg-white/[0.12] text-white hover:bg-white/[0.2]'
                            : 'bg-[#DC2626] hover:bg-[#EF4444] text-white'
                        }`}
                      >
                        <Play className="w-3 h-3 fill-current" />
                        {isWatchingThis ? 'Assistindo' : 'Assistir'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 2. Outras transmissões acessíveis (ex.: lives privadas autorizadas) */}
          {extraLiveStreams.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[#D4D4D8]">
                <span>Outras transmissões disponíveis</span>
                <span className="font-mono-tabular">{extraLiveStreams.length}</span>
              </div>
              <div className="space-y-1.5">
                {extraLiveStreams.map((stream) => {
                  const isWatchingThis = hasWatchSession && state.roomName === stream.roomName;
                  return (
                    <div
                      key={stream.roomName}
                      data-stream-room={stream.roomName}
                      className="rounded-xl border border-white/[0.1] bg-[#100D11] p-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-white truncate">
                          {stream.title}
                        </p>
                        <p className="text-[10px] text-[#A1A1AA] truncate">
                          {stream.hostName} · {formatStreamQualityLabel(stream.quality)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          handleSelectWatchStream(stream.roomName, stream.streamMode)
                        }
                        className="shrink-0 h-7 px-2.5 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-[11px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        {isWatchingThis ? 'Assistindo' : 'Assistir'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 3. Amigos online (não transmitindo) */}
          {onlineFriends.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-emerald-400">
                <span>Amigos online</span>
                <span className="font-mono-tabular">{onlineFriends.length}</span>
              </div>
              <div className="space-y-1">
                {onlineFriends.map((friend) => (
                  <div
                    key={friend.id}
                    data-friend-status="online"
                    className="rounded-lg border border-white/[0.06] bg-[#0C0B0F] px-2.5 py-1.5 flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          friend.presenceStatus === 'away'
                            ? 'bg-amber-400'
                            : friend.presenceStatus === 'busy'
                              ? 'bg-rose-500'
                              : 'bg-emerald-400'
                        }`}
                      />
                      <span className="text-[11px] font-medium text-white truncate">
                        {friend.name}
                      </span>
                      <span className="text-[10px] text-[#71717A] truncate">
                        @{friend.username}
                      </span>
                    </div>
                    <span className="text-[10px] text-emerald-400 shrink-0">
                      {formatPresenceLabel(friend.presenceStatus)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 4. Amigos offline */}
          {offlineFriends.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-[#71717A]">
                <span>Amigos offline</span>
                <span className="font-mono-tabular">{offlineFriends.length}</span>
              </div>
              <div className="space-y-1">
                {offlineFriends.map((friend) => (
                  <div
                    key={friend.id}
                    data-friend-status="offline"
                    className="rounded-lg border border-white/[0.04] bg-[#0A090C] px-2.5 py-1.5 flex items-center justify-between gap-2 opacity-75"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-2 h-2 rounded-full bg-[#52525B] shrink-0" />
                      <span className="text-[11px] text-[#D4D4D8] truncate">
                        {friend.name}
                      </span>
                      <span className="text-[10px] text-[#71717A] truncate">
                        @{friend.username}
                      </span>
                    </div>
                    <span className="text-[10px] text-[#71717A] shrink-0">
                      Offline
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      ) : (
        <>
          {/* Player Video Stage */}
          <div
            onDoubleClick={() => sendCmd('toggle-fullscreen')}
            className="flex-1 bg-black flex items-center justify-center overflow-hidden relative"
          >
            {/* High-FPS GPU-composited binary canvas (zero per-frame React re-renders) */}
            <canvas
              ref={canvasRef}
              data-testid="mini-black-video-canvas"
              aria-label={`Mini Tela — ${state.title || 'BLACK STREAM'}`}
              className={`w-full h-full object-contain pointer-events-none ${
                hasWatchSession && !endedReason && hasBinaryFrame ? 'block' : 'hidden'
              }`}
            />
            {hasWatchSession && !endedReason && !hasBinaryFrame && frameSrc ? (
              <img
                src={frameSrc}
                alt={`Mini Tela — ${state.title || 'BLACK STREAM'}`}
                className="w-full h-full object-contain pointer-events-none"
              />
            ) : hasWatchSession && endedReason ? (
              <div className="px-4 text-center space-y-2.5 max-w-xs">
                <p className="text-xs font-semibold text-white">
                  Transmissão indisponível ou encerrada
                </p>
                <p className="text-[11px] text-[#A1A1AA] leading-snug">
                  {endedReason}
                </p>
                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleSelectTab('watch')}
                    className="h-7 px-3 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-[11px] font-semibold text-white cursor-pointer"
                  >
                    Ver amigos ao vivo
                  </button>
                  <button
                    type="button"
                    onClick={() => sendCmd('stop-watching')}
                    className="h-7 px-2.5 rounded-lg border border-white/[0.12] bg-white/[0.06] hover:bg-white/[0.12] text-[11px] text-[#E4E4E7] cursor-pointer"
                  >
                    Encerrar
                  </button>
                </div>
              </div>
            ) : hasWatchSession && !hasBinaryFrame ? (
              <div className="px-4 text-center space-y-1.5">
                <span className="inline-block text-xs font-medium text-white">
                  {state.connectionLabel || 'Conectando à transmissão...'}
                </span>
                <p className="text-[11px] text-[#A1A1AA]">
                  Sincronizando vídeo do Mini Tela...
                </p>
              </div>
            ) : hasWatchSession ? null : (
              <div className="px-4 text-center space-y-2.5 max-w-xs">
                <Tv className="w-7 h-7 text-[#52525B] mx-auto" />
                <p className="text-xs font-semibold text-white">
                  Nenhuma transmissão selecionada
                </p>
                <p className="text-[11px] text-[#A1A1AA] leading-snug">
                  {liveCount > 0
                    ? `${liveCount} ${liveCount === 1 ? 'transmissão disponível' : 'transmissões disponíveis'} na aba Assistir.`
                    : 'Abra a aba Assistir para acompanhar amigos ao vivo.'}
                </p>
                <button
                  type="button"
                  onClick={() => handleSelectTab('watch')}
                  className="h-8 px-3.5 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Users className="w-3.5 h-3.5" />
                  Abrir aba Assistir
                </button>
              </div>
            )}

            {/* Compact Status Overlay (connection state + resolution/FPS) */}
            {hasWatchSession && (
              <div
                data-testid="mini-black-status-pill"
                className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-black/75 border border-white/[0.1] text-[10px] font-medium text-[#E4E4E7] inline-flex items-center gap-1.5 pointer-events-none"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${statusDotColor}`} />
                <span>{connectionLabel}</span>
                {state.resolutionText && state.resolutionText !== '--' && (
                  <span className="font-mono-tabular text-[#A1A1AA]">
                    · {state.resolutionText}
                    {renderedMiniFps !== null && renderedMiniFps > 0
                      ? ` · Mini ${renderedMiniFps} FPS`
                      : state.fpsText && state.fpsText !== '--'
                        ? ` · ${state.fpsText}`
                        : ''}
                  </span>
                )}
              </div>
            )}

            {/* Local Pause Overlay */}
            {hasWatchSession && localPaused && !endedReason && (
              <div className="absolute inset-0 bg-black/65 flex flex-col items-center justify-center gap-2 px-3 text-center">
                <p className="text-xs font-semibold text-white">Reprodução pausada</p>
                <button
                  type="button"
                  onClick={() => sendCmd('toggle-play-pause')}
                  className="h-8 px-3.5 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  Continuar
                </button>
              </div>
            )}

            {/* Audio Autoplay Unlock Prompt */}
            {hasWatchSession &&
              !endedReason &&
              state.canPlaybackAudio === false &&
              state.hasAudioTrack !== false && (
                <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10">
                  <button
                    type="button"
                    onClick={() => sendCmd('unlock-audio')}
                    className="h-8 px-3.5 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white inline-flex items-center gap-1.5 shadow-lg cursor-pointer whitespace-nowrap"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    Ativar áudio
                  </button>
                </div>
              )}
          </div>

          {/* Player Controls Footer */}
          <footer className="px-2.5 py-1.5 bg-[#0C080A] border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1.5 flex-1 min-w-[160px]">
              <button
                type="button"
                disabled={!hasWatchSession || Boolean(endedReason)}
                onClick={() => sendCmd('toggle-play-pause')}
                title={localPaused ? 'Continuar reprodução' : 'Pausar reprodução'}
                aria-label={localPaused ? 'Continuar reprodução' : 'Pausar reprodução'}
                className="w-7 h-7 rounded bg-white/[0.06] hover:bg-white/[0.14] text-white inline-flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {localPaused ? (
                  <Play className="w-3.5 h-3.5 text-[#EF4444] fill-current" />
                ) : (
                  <Pause className="w-3.5 h-3.5 text-white" />
                )}
              </button>

              <button
                type="button"
                disabled={!hasWatchSession}
                onClick={() => sendCmd('toggle-mute')}
                title={state.muted ? 'Ativar som' : 'Silenciar'}
                aria-label={state.muted ? 'Ativar som' : 'Silenciar'}
                className="w-7 h-7 rounded bg-white/[0.06] hover:bg-white/[0.14] text-white inline-flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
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
                disabled={!hasWatchSession}
                onChange={(e) => sendCmd('set-volume', Number(e.target.value))}
                aria-label="Volume do Mini Tela"
                className="flex-1 min-w-[56px] max-w-[110px] accent-[#DC2626] cursor-pointer disabled:opacity-40"
              />
              <span className="text-[10px] font-mono-tabular text-[#A1A1AA] w-8 text-right shrink-0">
                {Math.round(vol * 100)}%
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {hasWatchSession && !endedReason && (
                <select
                  aria-label="Qualidade de reprodução do Mini Tela"
                  value={currentQuality}
                  onChange={(e) => sendCmd('set-quality', e.target.value)}
                  className="h-7 rounded border border-white/[0.12] bg-[#160F12] px-1.5 text-[10px] font-semibold text-white focus:outline-none focus:border-[#DC2626] cursor-pointer"
                >
                  {availableQualities.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              )}

              {hasWatchSession && !endedReason && (
                <button
                  type="button"
                  disabled={isReconnecting}
                  onClick={() => sendCmd('safe-reconnect')}
                  title={`Reconectar (${connectionLabel})`}
                  aria-label="Reconectar à transmissão"
                  className="w-7 h-7 rounded border border-white/[0.1] bg-white/[0.05] hover:bg-white/[0.12] text-[#E4E4E7] inline-flex items-center justify-center cursor-pointer disabled:opacity-45"
                >
                  <RefreshCw
                    className={`w-3 h-3 text-[#EF4444] ${isReconnecting ? 'animate-spin' : ''}`}
                  />
                </button>
              )}

              {hasWatchSession && (
                <button
                  type="button"
                  onClick={() => sendCmd('stop-watching')}
                  title="Encerrar visualização da transmissão"
                  aria-label="Encerrar visualização"
                  className="h-7 px-2 rounded border border-[#DC2626]/45 bg-[#260B11] hover:bg-[#DC2626] text-[10px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  Encerrar
                </button>
              )}
            </div>
          </footer>
        </>
      )}
      </div>
    </div>
  );
}
