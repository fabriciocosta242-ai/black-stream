import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppWindow,
  Check,
  Info,
  Monitor,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Volume2,
  X,
} from 'lucide-react';
import {
  DesktopSourceReconciler,
  type DesktopSourceKind,
  type RawDesktopSource,
  type StableDesktopSource,
} from '../lib/windowSourceStability';
import { recordWindowEnumerationAttempt } from '../lib/diagnosticsRegistry';
import {
  isWindowsSmartAudioEnvironment,
  mergeDetectedAppsWithMixerSelection,
} from '../lib/desktopSmartAudio';
import type {
  DesktopWindowsAudioCapabilities,
  DesktopWindowsAudioMixerSelection,
  DesktopWindowsAudioMode,
} from '../lib/overlayHotkey';

const METADATA_ENUM_TIMEOUT_MS = 2500;
const THUMBNAIL_ENUM_TIMEOUT_MS = 3500;

function summarizeEnumerationList(rawList: RawDesktopSource[]) {
  let windowCount = 0;
  let screenCount = 0;
  let windowsWithoutThumbnail = 0;
  let windowsWithoutIcon = 0;
  for (const item of rawList) {
    if (item.kind === 'screen') {
      screenCount += 1;
    } else {
      windowCount += 1;
      if (!item.thumbnailDataUrl) windowsWithoutThumbnail += 1;
      if (!item.appIconDataUrl) windowsWithoutIcon += 1;
    }
  }
  return {
    totalSources: rawList.length,
    windowCount,
    screenCount,
    windowsWithoutThumbnail,
    windowsWithoutIcon,
  };
}

interface DesktopSourceCardProps {
  source: StableDesktopSource;
  selected: boolean;
  thumbnailsLoading: boolean;
  onSelect: (source: StableDesktopSource) => void;
  onConfirm: (source: StableDesktopSource) => void;
}

const DesktopSourceCard = React.memo(
  function DesktopSourceCard({
    source,
    selected,
    thumbnailsLoading,
    onSelect,
    onConfirm,
  }: DesktopSourceCardProps) {
    return (
      <button
        type="button"
        onClick={() => onSelect(source)}
        onDoubleClick={() => onConfirm(source)}
        className={`group text-left rounded-xl border p-2.5 transition-colors cursor-pointer flex flex-col gap-2 bg-[#090608] ${
          selected
            ? 'border-[#EF4444] ring-1 ring-[#EF4444]/60 bg-[#1B090E]'
            : 'border-white/[0.08] hover:border-white/25 hover:bg-white/[0.04]'
        }`}
      >
        <div className="relative w-full aspect-video rounded-lg overflow-hidden bg-black border border-white/[0.06] flex items-center justify-center">
          {source.thumbnailDataUrl ? (
            <img
              src={source.thumbnailDataUrl}
              alt={source.name}
              draggable={false}
              className="w-full h-full object-contain select-none"
            />
          ) : (
            <div className="flex flex-col items-center gap-1.5 text-[#71717A] px-2 text-center">
              {source.kind === 'screen' ? (
                <Monitor className="w-6 h-6" />
              ) : (
                <AppWindow className="w-6 h-6" />
              )}
              <span className="text-[11px]">
                {thumbnailsLoading
                  ? 'Carregando prévia...'
                  : 'Janela pronta (prévia indisponível)'}
              </span>
            </div>
          )}

          {selected && (
            <span className="absolute top-2 right-2 w-6 h-6 rounded-full bg-[#DC2626] text-white flex items-center justify-center shadow">
              <Check className="w-3.5 h-3.5" />
            </span>
          )}

          {source.isMissingTemporarily && (
            <span className="absolute bottom-1.5 left-1.5 px-2 py-0.5 rounded bg-black/80 border border-white/15 text-[10px] text-[#E4E4E7]">
              Mantida na lista
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 min-w-0">
          {source.appIconDataUrl ? (
            <img
              src={source.appIconDataUrl}
              alt=""
              className="w-4 h-4 rounded-sm shrink-0 object-contain"
            />
          ) : source.kind === 'screen' ? (
            <Monitor className="w-4 h-4 text-[#EF4444] shrink-0" />
          ) : (
            <AppWindow className="w-4 h-4 text-[#A1A1AA] shrink-0" />
          )}
          <span className="text-xs font-medium text-white truncate flex-1">
            {source.name}
          </span>
        </div>
      </button>
    );
  },
  (prev, next) =>
    prev.selected === next.selected &&
    prev.thumbnailsLoading === next.thumbnailsLoading &&
    prev.source.canonicalKey === next.source.canonicalKey &&
    prev.source.id === next.source.id &&
    prev.source.name === next.source.name &&
    prev.source.thumbnailDataUrl === next.source.thumbnailDataUrl &&
    prev.source.appIconDataUrl === next.source.appIconDataUrl &&
    prev.source.isMissingTemporarily === next.source.isMissingTemporarily,
);

interface DesktopSourcePickerModalProps {
  open: boolean;
  initialKind: DesktopSourceKind;
  onClose: () => void;
  onConfirmSource: (payload: {
    source: StableDesktopSource;
    includeAudio: boolean;
    audioMode?: DesktopWindowsAudioMode;
    initialMixerApps?: DesktopWindowsAudioMixerSelection[];
  }) => void;
}

export function DesktopSourcePickerModal({
  open,
  initialKind,
  onClose,
  onConfirmSource,
}: DesktopSourcePickerModalProps) {
  const reconcilerRef = useRef<DesktopSourceReconciler | null>(null);
  if (!reconcilerRef.current) {
    reconcilerRef.current = new DesktopSourceReconciler({
      gracePeriodMs: 4200,
      minMissesToRemove: 3,
    });
  }

  const isWinSmartAudio = isWindowsSmartAudioEnvironment();
  const [activeTab, setActiveTab] = useState<DesktopSourceKind>(initialKind);
  const [sources, setSources] = useState<StableDesktopSource[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [includeAudio, setIncludeAudio] = useState(true);
  const [includeExclusiveWindowAudio, setIncludeExclusiveWindowAudio] =
    useState(true);
  const [smartAudioCaps, setSmartAudioCaps] =
    useState<DesktopWindowsAudioCapabilities | null>(null);
  const [mixerApps, setMixerApps] = useState<
    DesktopWindowsAudioMixerSelection[]
  >([]);
  const [loadingAudioApps, setLoadingAudioApps] = useState(false);
  const [loading, setLoading] = useState(true);
  const [thumbnailsLoading, setThumbnailsLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const metadataInFlightRef = useRef(false);
  const thumbnailsInFlightRef = useRef(false);
  const openSessionRef = useRef(0);

  const loadWindowsAudioApps = useCallback(async () => {
    const bridge = window.blackStreamDesktop;
    if (!isWindowsSmartAudioEnvironment() || !bridge?.listWindowsAudioApps) {
      return;
    }
    setLoadingAudioApps(true);
    try {
      const res = await bridge.listWindowsAudioApps();
      if (res?.capabilities) {
        setSmartAudioCaps(res.capabilities);
      }
      if (Array.isArray(res?.apps)) {
        setMixerApps((prev) =>
          mergeDetectedAppsWithMixerSelection(res.apps, prev),
        );
      }
    } catch {
      // Keep previous list on transient error
    } finally {
      setLoadingAudioApps(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setActiveTab(initialKind);
      setSearchTerm('');
      setSelectedKey(null);
      setError(null);
      if (isWinSmartAudio) {
        void loadWindowsAudioApps();
      }
    }
  }, [open, initialKind, isWinSmartAudio, loadWindowsAudioApps]);

  const hydrateThumbnailsAsync = useCallback(
    async (
      trigger: 'open' | 'poll' | 'manual' | 'focus',
      targetSourceIds: string[],
      sessionToken: number,
    ) => {
      const bridge = window.blackStreamDesktop;
      if (
        !bridge?.fetchDesktopSourceThumbnails ||
        thumbnailsInFlightRef.current ||
        targetSourceIds.length === 0
      ) {
        return;
      }

      thumbnailsInFlightRef.current = true;
      setThumbnailsLoading(true);
      const startedAt =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
      try {
        const batch = await bridge.fetchDesktopSourceThumbnails({
          sourceIds: targetSourceIds,
          timeoutMs: THUMBNAIL_ENUM_TIMEOUT_MS,
        });
        if (openSessionRef.current !== sessionToken) return;
        const durationMs =
          typeof batch.durationMs === 'number'
            ? batch.durationMs
            : Math.max(
                0,
                Math.round(
                  (typeof performance !== 'undefined'
                    ? performance.now()
                    : Date.now()) - startedAt,
                ),
              );

        let windowCount = 0;
        let screenCount = 0;
        let windowsWithoutThumbnail = 0;
        let windowsWithoutIcon = 0;
        for (const item of batch.items) {
          if (item.kind === 'screen') {
            screenCount += 1;
          } else {
            windowCount += 1;
            if (!item.thumbnailDataUrl) windowsWithoutThumbnail += 1;
            if (!item.appIconDataUrl) windowsWithoutIcon += 1;
          }
        }

        recordWindowEnumerationAttempt({
          mode: 'electron',
          trigger,
          phase: 'thumbnails',
          durationMs,
          timedOut: batch.timedOut || durationMs >= THUMBNAIL_ENUM_TIMEOUT_MS,
          totalSources: batch.items.length,
          windowCount,
          screenCount,
          windowsWithoutThumbnail,
          windowsWithoutIcon,
          thumbnailFailedCount: batch.failedCount,
          error: batch.error,
        });

        if (batch.items.length > 0 && reconcilerRef.current) {
          const updated = reconcilerRef.current.mergeThumbnails(batch.items);
          setSources(updated);
        }
      } catch (err) {
        if (openSessionRef.current !== sessionToken) return;
        const durationMs = Math.max(
          0,
          Math.round(
            (typeof performance !== 'undefined'
              ? performance.now()
              : Date.now()) - startedAt,
          ),
        );
        recordWindowEnumerationAttempt({
          mode: 'electron',
          trigger,
          phase: 'thumbnails',
          durationMs,
          timedOut: durationMs >= THUMBNAIL_ENUM_TIMEOUT_MS,
          totalSources: 0,
          windowCount: null,
          screenCount: null,
          windowsWithoutThumbnail: targetSourceIds.length,
          windowsWithoutIcon: null,
          thumbnailFailedCount: targetSourceIds.length,
          error:
            err instanceof Error
              ? err.message
              : 'fetchDesktopSourceThumbnails-failed',
        });
      } finally {
        thumbnailsInFlightRef.current = false;
        if (openSessionRef.current === sessionToken) {
          setThumbnailsLoading(false);
        }
      }
    },
    [],
  );

  const runEnumeration = useCallback(
    async (
      trigger: 'open' | 'poll' | 'manual' | 'focus',
      sessionToken: number,
      forceThumbnails = false,
    ) => {
      const bridge = window.blackStreamDesktop;
      if (!bridge?.listDesktopSources || metadataInFlightRef.current) return;
      if (openSessionRef.current !== sessionToken) return;

      metadataInFlightRef.current = true;
      if (trigger === 'manual' || trigger === 'focus') {
        setRefreshing(true);
      }

      const supportsDecoupledThumbnails = Boolean(
        bridge.fetchDesktopSourceThumbnails,
      );
      const startedAt =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
      try {
        // Priority #1: fast metadata-only enumeration so slow DirectX/Vulkan thumbnails NEVER block the list
        const rawList = await bridge.listDesktopSources(
          supportsDecoupledThumbnails
            ? {
                includeThumbnails: false,
                includeIcons: false,
                timeoutMs: METADATA_ENUM_TIMEOUT_MS,
              }
            : undefined,
        );
        const finishedAt =
          typeof performance !== 'undefined' ? performance.now() : Date.now();
        const durationMs = Math.max(0, Math.round(finishedAt - startedAt));
        const summary = summarizeEnumerationList(rawList);

        recordWindowEnumerationAttempt({
          mode: 'electron',
          trigger,
          phase: supportsDecoupledThumbnails ? 'metadata' : 'combined',
          durationMs,
          timedOut: durationMs >= METADATA_ENUM_TIMEOUT_MS,
          ...summary,
          error: null,
        });

        if (openSessionRef.current !== sessionToken) return;
        const next = reconcilerRef.current!.reconcile(rawList, Date.now());
        setSources(next);
        setError(null);
        setLoading(false);

        // Priority #2: hydrate thumbnails asynchronously & on-demand (missing thumbs, open, manual, or focus)
        if (supportsDecoupledThumbnails && next.length > 0) {
          const idsNeedingThumbnails = forceThumbnails
            ? next.map((s) => s.id)
            : next
                .filter((s) => !s.thumbnailDataUrl && !s.isMissingTemporarily)
                .map((s) => s.id);
          if (idsNeedingThumbnails.length > 0) {
            void hydrateThumbnailsAsync(
              trigger,
              idsNeedingThumbnails,
              sessionToken,
            );
          }
        }
      } catch (err) {
        const finishedAt =
          typeof performance !== 'undefined' ? performance.now() : Date.now();
        const durationMs = Math.max(0, Math.round(finishedAt - startedAt));
        const msg =
          err instanceof Error ? err.message : 'listDesktopSources-failed';
        recordWindowEnumerationAttempt({
          mode: 'electron',
          trigger,
          phase: supportsDecoupledThumbnails ? 'metadata' : 'combined',
          durationMs,
          timedOut:
            durationMs >= METADATA_ENUM_TIMEOUT_MS || msg.includes('timeout'),
          totalSources: null,
          windowCount: null,
          screenCount: null,
          windowsWithoutThumbnail: null,
          windowsWithoutIcon: null,
          error: msg,
        });
        if (
          openSessionRef.current === sessionToken &&
          reconcilerRef.current!.getSources().length === 0
        ) {
          setError('Não foi possível listar as telas e janelas do sistema.');
        }
      } finally {
        metadataInFlightRef.current = false;
        if (openSessionRef.current === sessionToken) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [hydrateThumbnailsAsync],
  );

  useEffect(() => {
    if (!open) {
      openSessionRef.current += 1;
      reconcilerRef.current?.reset();
      setSources([]);
      setThumbnailsLoading(false);
      setRefreshing(false);
      return undefined;
    }

    const sessionToken = openSessionRef.current + 1;
    openSessionRef.current = sessionToken;

    const bridge = window.blackStreamDesktop;
    if (!bridge?.listDesktopSources) {
      setLoading(false);
      setError('Listagem nativa de janelas disponível apenas no app Desktop.');
      return undefined;
    }

    setLoading(true);
    void runEnumeration('open', sessionToken, true);

    const timer = window.setInterval(() => {
      void runEnumeration('poll', sessionToken, false);
    }, 2200);

    // Auto-refresh immediately when returning from a newly launched or un-minimized game
    const handleWindowFocus = () => {
      void runEnumeration('focus', sessionToken, false);
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void runEnumeration('focus', sessionToken, false);
      }
    };

    window.addEventListener('focus', handleWindowFocus);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      openSessionRef.current += 1;
      window.clearInterval(timer);
      window.removeEventListener('focus', handleWindowFocus);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [open, runEnumeration]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const filteredSources = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return sources.filter((src) => {
      if (src.kind !== activeTab) return false;
      if (!q) return true;
      return (
        src.name.toLowerCase().includes(q) ||
        Boolean(src.processHint && src.processHint.includes(q))
      );
    });
  }, [sources, activeTab, searchTerm]);

  const selectedSource = useMemo(() => {
    if (!selectedKey) return filteredSources[0] ?? null;
    return (
      sources.find((s) => s.canonicalKey === selectedKey) ??
      filteredSources[0] ??
      null
    );
  }, [sources, filteredSources, selectedKey]);

  if (!open) return null;

  const handleManualRefresh = () => {
    void runEnumeration('manual', openSessionRef.current, true);
    if (isWinSmartAudio) {
      void loadWindowsAudioApps();
    }
  };

  const buildConfirmPayload = (item: StableDesktopSource) => {
    if (isWinSmartAudio) {
      if (item.kind === 'window') {
        const audioMode: DesktopWindowsAudioMode = includeExclusiveWindowAudio
          ? 'app-exclusive'
          : 'muted';
        return {
          source: item,
          includeAudio: false, // Never pass Electron system-wide loopback when WASAPI handles audio
          audioMode,
        };
      }
      const audioMode: DesktopWindowsAudioMode = includeAudio
        ? 'screen-mixer'
        : 'muted';
      return {
        source: item,
        includeAudio: false, // Never pass Electron system-wide loopback when Mode B Mixer handles audio
        audioMode,
        initialMixerApps: includeAudio ? mixerApps : [],
      };
    }

    return {
      source: item,
      includeAudio: item.kind === 'screen' ? includeAudio : false,
      audioMode: 'muted' as DesktopWindowsAudioMode,
    };
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Selecionar fonte para transmissão"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl max-h-[86vh] flex flex-col rounded-2xl border border-white/[0.12] bg-[#0B0709] text-[#F7F7F8] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base sm:text-lg font-bold text-white">
              Selecionar tela ou janela
            </h2>
            <p className="text-xs text-[#A1A1AA]">
              Lista rápida e estabilizada para jogos e aplicativos — atualiza automaticamente ao retornar.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar seletor"
            className="w-9 h-9 rounded-lg border border-white/[0.1] bg-[#140E10] hover:bg-white/[0.08] flex items-center justify-center text-[#A1A1AA] hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs & Search */}
        <div className="px-5 py-3 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3 bg-[#080507]">
          <div className="inline-flex p-1 rounded-xl bg-[#050405] border border-white/[0.08] gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('screen')}
              className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeTab === 'screen'
                  ? 'bg-[#DC2626] text-white'
                  : 'text-[#A1A1AA] hover:text-white'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              Tela inteira
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('window')}
              className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeTab === 'window'
                  ? 'bg-[#DC2626] text-white'
                  : 'text-[#A1A1AA] hover:text-white'
              }`}
            >
              <AppWindow className="w-3.5 h-3.5" />
              Janela
            </button>
          </div>

          <div className="flex items-center gap-2 flex-1 min-w-[210px] max-w-xs">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Filtrar janela ou jogo..."
                className="w-full min-h-[34px] pl-8 pr-3 rounded-lg border border-white/[0.1] bg-[#060507] text-xs text-white placeholder-[#71717A] focus:outline-none focus:border-[#EF4444]"
              />
            </div>
            <button
              type="button"
              onClick={handleManualRefresh}
              title="Atualizar lista"
              aria-label="Atualizar lista"
              className="w-[34px] h-[34px] rounded-lg border border-white/[0.1] bg-[#140E10] hover:bg-white/[0.08] flex items-center justify-center text-[#A1A1AA] hover:text-white cursor-pointer shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[#EF4444]' : ''}`}
              />
            </button>
          </div>
        </div>

        {/* Grid (freezes deletion/reordering while pointer hovers or interacts, while still appending new windows) */}
        <div
          className="flex-1 overflow-y-auto p-5 space-y-4"
          onMouseEnter={() => reconcilerRef.current?.setInteracting(true)}
          onMouseLeave={() => reconcilerRef.current?.setInteracting(false)}
          onFocusCapture={() => reconcilerRef.current?.setInteracting(true)}
          onBlurCapture={() => reconcilerRef.current?.setInteracting(false)}
        >
          {loading && sources.length === 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {[1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-white/[0.06] bg-[#090608] p-2.5 space-y-2 animate-pulse"
                >
                  <div className="w-full aspect-video rounded-lg bg-white/[0.04]" />
                  <div className="h-3.5 w-2/3 rounded bg-white/[0.05]" />
                </div>
              ))}
            </div>
          ) : error && filteredSources.length === 0 ? (
            <div className="rounded-xl border border-[#EF4444]/30 bg-[#1B080D] p-4 text-xs text-[#FCA5A5]">
              {error}
            </div>
          ) : filteredSources.length === 0 ? (
            <div className="py-8 text-center space-y-2">
              <p className="text-sm font-medium text-white">
                {activeTab === 'window'
                  ? 'Nenhuma janela correspondente encontrada'
                  : 'Nenhuma tela detectada'}
              </p>
              <p className="text-xs text-[#A1A1AA] max-w-md mx-auto">
                {activeTab === 'window'
                  ? 'Se o jogo não apareceu, confira se ele está em Janela sem bordas (não tela cheia exclusiva), sem estar minimizado e com o mesmo nível de permissão do BLACK STREAM.'
                  : 'Verifique se há um monitor conectado e clique em atualizar.'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {filteredSources.map((src) => (
                <DesktopSourceCard
                  key={src.canonicalKey}
                  source={src}
                  selected={selectedSource?.canonicalKey === src.canonicalKey}
                  thumbnailsLoading={thumbnailsLoading}
                  onSelect={(item) => setSelectedKey(item.canonicalKey)}
                  onConfirm={(item) => onConfirmSource(buildConfirmPayload(item))}
                />
              ))}
            </div>
          )}

          {activeTab === 'screen' && isWinSmartAudio && includeAudio && (
            <div className="rounded-xl border border-white/[0.1] bg-[#080507] p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#EF4444]" />
                  <p className="text-xs font-semibold text-white">
                    Modo B — Mixer de aplicativos da tela inteira
                  </p>
                  {mixerApps.length > 0 && (
                    <span className="text-[10px] font-mono text-[#A1A1AA]">
                      ({mixerApps.filter((a) => a.enabled).length}/{mixerApps.length} selecionados)
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {mixerApps.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const allEnabled = mixerApps.every((a) => a.enabled);
                        setMixerApps((prev) =>
                          prev.map((item) => ({ ...item, enabled: !allEnabled })),
                        );
                      }}
                      className="text-[11px] font-medium text-[#FCA5A5] hover:text-white cursor-pointer"
                    >
                      {mixerApps.every((a) => a.enabled)
                        ? 'Limpar seleção'
                        : 'Selecionar todos'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void loadWindowsAudioApps()}
                    className="text-[11px] text-[#A1A1AA] hover:text-white inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${loadingAudioApps ? 'animate-spin text-[#EF4444]' : ''}`}
                    />
                    Atualizar apps
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-[#A1A1AA] leading-relaxed">
                Marque os aplicativos cujo áudio deve entrar na transmissão (ex.: jogo + Spotify). Discord, navegador, notificações desmarcadas e microfone ficam de fora. Você também pode ajustar o Mixer ao vivo durante a transmissão.
              </p>

              {smartAudioCaps && !smartAudioCaps.supported ? (
                <div className="rounded-lg border border-[#EF4444]/30 bg-[#1B080D] px-3 py-2 text-[11px] text-[#FCA5A5] flex items-start gap-2">
                  <ShieldAlert className="w-3.5 h-3.5 text-[#EF4444] shrink-0 mt-0.5" />
                  <span>
                    {smartAudioCaps.reason ||
                      'Módulo nativo WASAPI Process Loopback indisponível neste Windows. Nenhum fallback de áudio global será aplicado.'}
                  </span>
                </div>
              ) : mixerApps.length === 0 ? (
                <p className="text-[11px] text-[#71717A]">
                  Nenhum aplicativo reproduzindo áudio foi detectado agora. Você poderá marcar aplicativos assim que iniciarem som no Mixer ao vivo.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto pr-1">
                  {mixerApps.map((app) => {
                    const hasActiveSignal = (app.peakLevel ?? 0) > 0.01;
                    return (
                      <button
                        key={app.appKey}
                        type="button"
                        onClick={() =>
                          setMixerApps((prev) =>
                            prev.map((item) =>
                              item.appKey === app.appKey
                                ? { ...item, enabled: !item.enabled }
                                : item,
                            ),
                          )
                        }
                        aria-pressed={app.enabled}
                        className={`rounded-lg border px-2.5 py-1.5 text-left flex items-center gap-2 cursor-pointer transition-colors ${
                          app.enabled
                            ? 'border-[#EF4444]/50 bg-[#1B080D] text-white'
                            : 'border-white/[0.08] bg-[#0B0709] text-[#D4D4D8] hover:border-white/20'
                        }`}
                      >
                        <span
                          className={`w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0 ${
                            app.enabled
                              ? 'bg-[#DC2626] border-[#EF4444] text-white'
                              : 'border-white/25 bg-black/40 text-transparent'
                          }`}
                        >
                          <Check className="w-2.5 h-2.5" />
                        </span>
                        {hasActiveSignal && (
                          <span
                            title="Emitindo áudio agora"
                            className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0"
                          />
                        )}
                        <span className="text-[11px] font-medium truncate flex-1">
                          {app.displayName}
                        </span>
                        <span className="text-[10px] font-mono text-[#71717A] truncate max-w-[90px]">
                          {app.processName}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {activeTab === 'window' && (
            <div className="space-y-2.5">
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/15 px-3.5 py-2.5 text-[11px] text-[#D4D4D8] flex items-start gap-2.5">
                <Volume2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-1 leading-relaxed">
                  <p className="text-emerald-200 font-medium">
                    Modo A — Áudio exclusivo do aplicativo selecionado (Windows WASAPI Process Loopback)
                  </p>
                  <p className="text-[#A1A1AA]">
                    Captura somente o áudio do processo da janela escolhida e de seus subprocessos compatíveis. Discord, microfone e outros programas não vazam. Em navegadores ou apps com processo compartilhado (Chrome, Edge, Firefox, Electron), o isolamento ocorre por processo principal.
                  </p>
                  {smartAudioCaps && !smartAudioCaps.supported && (
                    <p className="text-[#FCA5A5]">
                      Status atual: {smartAudioCaps.reason} (sem fallback para áudio geral do sistema).
                    </p>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#080507] px-3.5 py-2.5 text-[11px] text-[#A1A1AA] flex items-start gap-2.5">
                <Info className="w-3.5 h-3.5 text-[#EF4444] shrink-0 mt-0.5" />
                <div className="space-y-1 leading-relaxed">
                  <p className="text-[#E4E4E7] font-medium">
                    Não encontrou seu jogo DirectX ou Vulkan?
                  </p>
                  <p>
                    <strong className="text-[#E4E4E7]">Tela cheia exclusiva:</strong> altere o modo de exibição do jogo para <strong className="text-white">Janela sem bordas</strong>.{' '}
                    <strong className="text-[#E4E4E7]">Executando como Administrador:</strong> abra o BLACK STREAM como Administrador ou use <strong className="text-white">Tela inteira</strong>.{' '}
                    <strong className="text-[#E4E4E7]">Minimizado:</strong> restaure a janela do jogo e volte ao seletor.
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-white/[0.08] bg-[#080507] flex flex-wrap items-center justify-between gap-3">
          {activeTab === 'screen' ? (
            <label className="inline-flex items-center gap-2 text-xs text-[#E4E4E7] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeAudio}
                onChange={(e) => setIncludeAudio(e.target.checked)}
                className="accent-[#DC2626] w-4 h-4 rounded cursor-pointer"
              />
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#EF4444]" />
              {isWinSmartAudio
                ? 'Usar Mixer de aplicativos na tela inteira (WASAPI)'
                : 'Compartilhar áudio nesta tela'}
            </label>
          ) : (
            <label className="inline-flex items-center gap-2 text-xs text-[#E4E4E7] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeExclusiveWindowAudio}
                onChange={(e) =>
                  setIncludeExclusiveWindowAudio(e.target.checked)
                }
                className="accent-emerald-500 w-4 h-4 rounded cursor-pointer"
              />
              <Volume2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>
                Áudio exclusivo desta janela/app{' '}
                <span className="text-[#A1A1AA]">
                  (WASAPI · isola Discord e outros apps)
                </span>
              </span>
            </label>
          )}

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[38px] px-4 rounded-xl border border-white/[0.12] bg-[#140E10] hover:bg-white/[0.08] text-xs font-medium text-white cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={!selectedSource}
              onClick={() => {
                if (selectedSource) {
                  onConfirmSource(buildConfirmPayload(selectedSource));
                }
              }}
              className="min-h-[38px] px-5 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Compartilhar seleção
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
