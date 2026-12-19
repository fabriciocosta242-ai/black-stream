import React from 'react';
import {
  AlertTriangle,
  AppWindow,
  Check,
  Monitor,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { getPlatformCapabilities } from '../lib/platform';
import { mergeDetectedAppsWithMixerSelection } from '../lib/desktopSmartAudio';
import type {
  DesktopWindowsAudioMixerSelection,
  DesktopWindowsAudioState,
} from '../lib/overlayHotkey';

interface DesktopAudioMixerPanelProps {
  state: DesktopWindowsAudioState | null;
  refreshing?: boolean;
  onRefreshApps: () => void;
  onUpdateApps: (apps: DesktopWindowsAudioMixerSelection[]) => void;
  onUpdateExclusiveAudio?: (patch: { muted?: boolean; volume?: number }) => void;
}

export function DesktopAudioMixerPanel({
  state,
  refreshing = false,
  onRefreshApps,
  onUpdateApps,
  onUpdateExclusiveAudio,
}: DesktopAudioMixerPanelProps) {
  // Strict platform separation: NEVER render on Web or Mobile Web
  const platform = getPlatformCapabilities();
  if (!platform.isWindowsDesktop || !state) {
    return null;
  }

  const isModeA = state.mode === 'app-exclusive';
  const isModeB = state.mode === 'screen-mixer';
  const mergedMixerApps = mergeDetectedAppsWithMixerSelection(
    state.availableApps,
    state.selectedApps,
  );
  const includedApps = mergedMixerApps.filter((a) => a.enabled);
  const targetSelection =
    isModeA && state.targetApp
      ? state.selectedApps.find((a) => a.appKey === state.targetApp?.appKey) ??
        null
      : null;

  const toggleAppIncluded = (app: DesktopWindowsAudioMixerSelection) => {
    const next = mergedMixerApps.map((item) =>
      item.appKey === app.appKey
        ? { ...item, enabled: !item.enabled }
        : item,
    );
    onUpdateApps(next);
  };

  const toggleAppMuted = (app: DesktopWindowsAudioMixerSelection) => {
    const next = mergedMixerApps.map((item) =>
      item.appKey === app.appKey ? { ...item, muted: !item.muted } : item,
    );
    onUpdateApps(next);
  };

  const changeAppVolume = (
    app: DesktopWindowsAudioMixerSelection,
    volume: number,
  ) => {
    const clamped = Math.max(0, Math.min(1, volume));
    const next = mergedMixerApps.map((item) =>
      item.appKey === app.appKey
        ? { ...item, volume: clamped, muted: clamped <= 0.001 ? true : false }
        : item,
    );
    onUpdateApps(next);
  };

  const enableActiveAudioApps = () => {
    const appsWithSignal = mergedMixerApps.filter(
      (item) => (item.peakLevel ?? 0) > 0.01 && item.status !== 'exited',
    );
    const targetKeys = new Set(
      (appsWithSignal.length > 0 ? appsWithSignal : mergedMixerApps).map(
        (item) => item.appKey,
      ),
    );
    const next = mergedMixerApps.map((item) =>
      targetKeys.has(item.appKey)
        ? { ...item, enabled: true, muted: false }
        : item,
    );
    onUpdateApps(next);
  };

  const toggleSelectAllApps = () => {
    const allSelected =
      mergedMixerApps.length > 0 && includedApps.length === mergedMixerApps.length;
    const next = mergedMixerApps.map((item) => ({
      ...item,
      enabled: !allSelected,
    }));
    onUpdateApps(next);
  };

  return (
    <section
      aria-label="Áudio inteligente por aplicativo no Desktop Windows"
      className="rounded-xl border border-white/[0.1] bs-panel-surface p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {isModeB ? (
            <SlidersHorizontal className="w-4 h-4 text-[#EF4444] shrink-0" />
          ) : isModeA ? (
            <AppWindow className="w-4 h-4 text-[#EF4444] shrink-0" />
          ) : (
            <Monitor className="w-4 h-4 text-[#A1A1AA] shrink-0" />
          )}
          <div className="min-w-0">
            <h3 className="text-xs font-semibold text-white truncate">
              {isModeA
                ? 'Modo A — Áudio exclusivo do aplicativo selecionado'
                : isModeB
                  ? 'Modo B — Mixer de aplicativos da tela inteira'
                  : 'Áudio inteligente do Desktop (desativado)'}
            </h3>
            <p className="text-[11px] text-[#A1A1AA]">
              WASAPI Process Loopback · Microfone nunca é capturado · Apps não selecionados ficam fora
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onRefreshApps}
          className="min-h-[30px] px-2.5 rounded-lg border border-white/[0.1] bg-[#140E10] hover:bg-white/[0.08] text-[11px] font-medium text-[#E4E4E7] inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw
            className={`w-3 h-3 ${refreshing ? 'animate-spin text-[#EF4444]' : ''}`}
          />
          Atualizar apps
        </button>
      </div>

      {/* Unsupported or explicit error notice — zero silent fallback */}
      {(state.status === 'unsupported' ||
        state.status === 'error' ||
        state.status === 'process-exited') && (
        <div className="rounded-lg border border-[#EF4444]/30 bg-[#1B080D] px-3 py-2.5 text-xs text-[#FCA5A5] flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-medium text-white">
              {state.status === 'process-exited'
                ? 'Aplicativo encerrado'
                : 'Captura exclusiva por aplicativo indisponível'}
            </p>
            <p className="text-[11px] text-[#FCA5A5]">
              {state.notice ||
                'O módulo nativo WASAPI não conseguiu isolar o processo. Nenhum fallback para áudio geral do Windows foi ativado.'}
            </p>
          </div>
        </div>
      )}

      {/* Shared process warning (Chrome / Edge / Firefox / Electron) */}
      {state.sharedProcessWarning && (
        <div className="rounded-lg border border-amber-500/25 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-200 flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
          <span>{state.sharedProcessWarning}</span>
        </div>
      )}

      {/* Mode A — Exclusive single app status + volume/mute */}
      {isModeA && state.targetApp && (
        <div className="rounded-lg border border-white/[0.08] bg-[#080507] p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
              <span className="text-xs font-semibold text-white truncate">
                {state.targetApp.displayName}
              </span>
              <span className="text-[11px] text-[#71717A] font-mono">
                {state.targetApp.processName} (PID {state.targetApp.pid})
              </span>
            </div>
            <p className="text-[11px] text-[#A1A1AA] mt-0.5">
              Capturando somente este processo e subprocessos compatíveis. Discord, navegador e demais apps ficam silenciados na transmissão.
            </p>
          </div>

          {targetSelection && onUpdateExclusiveAudio && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  onUpdateExclusiveAudio({ muted: !targetSelection.muted })
                }
                aria-label={
                  targetSelection.muted
                    ? 'Ativar som do aplicativo'
                    : 'Silenciar som do aplicativo'
                }
                className={`w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer ${
                  targetSelection.muted
                    ? 'border-[#EF4444]/40 bg-[#1B080D] text-[#FCA5A5]'
                    : 'border-white/[0.1] bg-[#140E10] text-white hover:bg-white/[0.08]'
                }`}
              >
                {targetSelection.muted ? (
                  <VolumeX className="w-3.5 h-3.5" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={targetSelection.muted ? 0 : targetSelection.volume}
                onChange={(e) =>
                  onUpdateExclusiveAudio({
                    volume: Number(e.target.value),
                    muted: Number(e.target.value) <= 0.001,
                  })
                }
                aria-label={`Volume de ${state.targetApp.displayName}`}
                className="w-24 accent-[#DC2626] cursor-pointer"
              />
              <span className="text-[11px] font-mono text-[#D4D4D8] w-9 text-right">
                {Math.round(
                  (targetSelection.muted ? 0 : targetSelection.volume) * 100,
                )}
                %
              </span>
            </div>
          )}
        </div>
      )}

      {/* Mode B — Full-screen per-app mixer */}
      {isModeB && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#A1A1AA]">
            <span>
              Incluídos na transmissão ({includedApps.length}/{mergedMixerApps.length}):{' '}
              <strong className="text-white">
                {includedApps.length > 0
                  ? includedApps.map((a) => a.displayName).join(', ')
                  : 'nenhum aplicativo selecionado'}
              </strong>
            </span>
            <div className="flex items-center gap-1.5">
              {mergedMixerApps.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={enableActiveAudioApps}
                    className="min-h-[26px] px-2 rounded-md border border-[#EF4444]/40 bg-[#1B080D] hover:bg-[#2A0C14] text-[10px] font-semibold text-[#FCA5A5] cursor-pointer"
                  >
                    Ativar com som
                  </button>
                  <button
                    type="button"
                    onClick={toggleSelectAllApps}
                    className="min-h-[26px] px-2 rounded-md border border-white/[0.1] bg-[#140E10] hover:bg-white/[0.08] text-[10px] font-medium text-[#E4E4E7] cursor-pointer"
                  >
                    {includedApps.length === mergedMixerApps.length
                      ? 'Limpar seleção'
                      : 'Selecionar todos'}
                  </button>
                </>
              )}
              <span className="font-mono text-[#71717A] hidden sm:inline">
                48 kHz Estéreo · Soft-Limiter
              </span>
            </div>
          </div>

          {mergedMixerApps.length > 0 && includedApps.length === 0 && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-[11px] text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
              <span>
                Nenhum aplicativo marcado no Mixer ainda — a live está sem áudio de aplicativo por privacidade (WASAPI sem fallback global). Clique em um app abaixo ou em <strong className="text-white">Ativar com som</strong> para incluir o som do jogo/player.
              </span>
            </div>
          )}

          {mergedMixerApps.length === 0 ? (
            <div className="rounded-lg border border-white/[0.08] bg-[#080507] p-3 text-xs text-[#A1A1AA]">
              Nenhum aplicativo com sessão de áudio ativa foi detectado no Windows ainda. Reproduza som no jogo ou player (ex.: Spotify) e clique em <strong className="text-white">Atualizar apps</strong>.
            </div>
          ) : (
            <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
              {mergedMixerApps.map((app) => {
                const effectivePercent = Math.round(
                  (app.muted ? 0 : app.volume) * 100,
                );
                const levelWidth = Math.min(
                  100,
                  Math.round((app.peakLevel ?? 0) * 100),
                );
                const levelWidthClass =
                  levelWidth >= 90
                    ? 'w-full'
                    : levelWidth >= 75
                      ? 'w-3/4'
                      : levelWidth >= 50
                        ? 'w-1/2'
                        : levelWidth >= 25
                          ? 'w-1/4'
                          : levelWidth >= 8
                            ? 'w-2'
                            : 'w-0';
                return (
                  <div
                    key={app.appKey}
                    className={`rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-3 transition-colors ${
                      app.enabled
                        ? 'border-[#EF4444]/40 bg-[#14080B]'
                        : 'border-white/[0.08] bg-[#080507]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => toggleAppIncluded(app)}
                      aria-pressed={app.enabled}
                      className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <span
                        className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                          app.enabled
                            ? 'bg-[#DC2626] border-[#EF4444] text-white'
                            : 'border-white/25 bg-black/40 text-transparent'
                        }`}
                      >
                        <Check className="w-3 h-3" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-white truncate">
                            {app.displayName}
                          </span>
                          <span className="text-[10px] font-mono text-[#71717A] truncate">
                            {app.processName}
                          </span>
                          {app.status === 'exited' && (
                            <span className="text-[10px] text-amber-300">
                              (fechado)
                            </span>
                          )}
                        </div>
                        <div className="mt-1 h-1 w-28 rounded-full bg-white/[0.08] overflow-hidden">
                          <div
                            className={`h-full transition-all duration-150 ${levelWidthClass} ${
                              app.enabled && !app.muted
                                ? 'bg-[#EF4444]'
                                : 'bg-white/30'
                            }`}
                          />
                        </div>
                      </div>
                    </button>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={!app.enabled}
                        onClick={() => toggleAppMuted(app)}
                        aria-label={
                          app.muted
                            ? `Desmutar ${app.displayName}`
                            : `Mutar ${app.displayName}`
                        }
                        className={`w-7 h-7 rounded-md border flex items-center justify-center cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                          app.muted
                            ? 'border-[#EF4444]/40 bg-[#1B080D] text-[#FCA5A5]'
                            : 'border-white/[0.1] bg-[#140E10] text-white hover:bg-white/[0.08]'
                        }`}
                      >
                        {app.muted ? (
                          <VolumeX className="w-3.5 h-3.5" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                      </button>

                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        disabled={!app.enabled}
                        value={app.muted ? 0 : app.volume}
                        onChange={(e) =>
                          changeAppVolume(app, Number(e.target.value))
                        }
                        aria-label={`Volume de ${app.displayName}`}
                        className="w-24 accent-[#DC2626] cursor-pointer disabled:opacity-35"
                      />

                      <span className="text-[11px] font-mono text-[#D4D4D8] w-9 text-right">
                        {app.enabled ? `${effectivePercent}%` : 'OFF'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
