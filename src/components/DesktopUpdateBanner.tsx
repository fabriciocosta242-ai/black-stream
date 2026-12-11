import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { formatBytesCompact, useDesktopUpdater } from '../hooks/useDesktopUpdater';

/**
 * Non-intrusive desktop update notification card rendered ONLY inside the
 * installed Electron desktop app. Returns null on Web with zero network calls.
 */
export function DesktopUpdateBanner() {
  const {
    isAvailable,
    state,
    busy,
    checkForUpdates,
    downloadUpdate,
    deferUpdate,
    installAndRestart,
    openManualDownload,
  } = useDesktopUpdater();
  const [dismissedError, setDismissedError] = useState(false);

  if (!isAvailable || !state || !state.supported) {
    return null;
  }

  const shouldShowAvailable = state.status === 'available' && !state.deferred;
  const shouldShowDownloading = state.status === 'downloading';
  const shouldShowDownloaded = state.status === 'downloaded' && !state.deferred;
  const shouldShowInstalling = state.status === 'installing';
  const shouldShowError =
    state.status === 'error' && state.manualTrigger && !dismissedError;

  if (
    !shouldShowAvailable &&
    !shouldShowDownloading &&
    !shouldShowDownloaded &&
    !shouldShowInstalling &&
    !shouldShowError
  ) {
    return null;
  }

  const percent = state.progress ? Math.round(state.progress.percent) : 0;

  return (
    <aside
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-[90] w-[min(390px,calc(100vw-2rem))] rounded-2xl border border-white/[0.12] bg-[#0D0A0B]/95 backdrop-blur-xl shadow-2xl shadow-black/70 p-4 space-y-3 text-xs text-[#E4E4E7]"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          {shouldShowDownloaded || shouldShowInstalling ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : shouldShowError ? (
            <AlertTriangle className="w-4 h-4 text-[#FCA5A5] shrink-0 mt-0.5" />
          ) : (
            <Download className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
          )}
          <div className="min-w-0 space-y-0.5">
            <p className="font-semibold text-white text-[13px] leading-tight">
              {shouldShowAvailable && 'Nova versão do BLACK STREAM disponível'}
              {shouldShowDownloading && 'Baixando atualização do BLACK STREAM'}
              {shouldShowDownloaded && 'Atualização pronta para instalar'}
              {shouldShowInstalling && 'Reiniciando para concluir atualização...'}
              {shouldShowError && 'Falha na atualização automática'}
            </p>
            <p className="text-[11px] font-mono-tabular text-[#A1A1AA]">
              Atual: v{state.currentVersion}
              {state.availableVersion ? ` → Nova: v${state.availableVersion}` : ''}
            </p>
          </div>
        </div>

        {(shouldShowAvailable || shouldShowDownloaded || shouldShowError) && (
          <button
            type="button"
            aria-label="Atualizar depois"
            onClick={() => {
              if (shouldShowError) {
                setDismissedError(true);
              } else {
                void deferUpdate();
              }
            }}
            className="p-1 rounded-lg text-[#71717A] hover:text-white hover:bg-white/[0.06] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {shouldShowAvailable && state.releaseNotes && (
        <div className="rounded-xl border border-white/[0.07] bg-[#080607] px-3 py-2 max-h-24 overflow-y-auto text-[11px] text-[#D4D4D8] whitespace-pre-line leading-relaxed">
          {state.releaseNotes}
        </div>
      )}

      {shouldShowDownloading && state.progress && (
        <div className="space-y-1.5">
          <div className="h-2 w-full rounded-full bg-white/[0.08] overflow-hidden">
            <div
              className="h-full rounded-full bg-[#EF4444] transition-all duration-200"
              style={{ width: `${Math.max(2, Math.min(100, percent))}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[#A1A1AA]">
            <span>{percent}%</span>
            <span>
              {formatBytesCompact(state.progress.transferred)}
              {state.progress.total > 0
                ? ` / ${formatBytesCompact(state.progress.total)}`
                : ''}
              {state.progress.bytesPerSecond > 0
                ? ` • ${formatBytesCompact(state.progress.bytesPerSecond)}/s`
                : ''}
            </span>
          </div>
        </div>
      )}

      {shouldShowDownloaded && (
        <p className="text-[11px] text-[#A1A1AA] leading-relaxed flex items-start gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
          <span>
            Pacote verificado. Sua conta, sessão, perfil e configurações locais serão preservados ao reiniciar.
          </span>
        </p>
      )}

      {shouldShowError && state.error && (
        <p className="text-[11px] text-[#FCA5A5] bg-red-950/35 border border-red-500/30 rounded-xl px-3 py-2 leading-relaxed">
          {state.error}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {shouldShowAvailable && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => void deferUpdate()}
              className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-[#E4E4E7] cursor-pointer disabled:opacity-50"
            >
              Atualizar depois
            </button>
            {state.manualDownloadUrl && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void openManualDownload()}
                className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-[#E4E4E7] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Baixar manualmente
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setDismissedError(false);
                void downloadUpdate();
              }}
              className="bs-fx-btn min-h-[34px] px-3.5 rounded-lg bg-[#EF4444] hover:bg-[#DC2626] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              Baixar atualização
            </button>
          </>
        )}

        {shouldShowDownloaded && (
          <>
            <button
              type="button"
              disabled={busy}
              onClick={() => void deferUpdate()}
              className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-[#E4E4E7] cursor-pointer disabled:opacity-50"
            >
              Depois
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void installAndRestart()}
              className="bs-fx-btn min-h-[34px] px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RotateCw className="w-3.5 h-3.5" />
              Instalar e reiniciar
            </button>
          </>
        )}

        {shouldShowError && (
          <>
            <button
              type="button"
              onClick={() => setDismissedError(true)}
              className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-[#E4E4E7] cursor-pointer"
            >
              Fechar
            </button>
            {state.manualDownloadUrl && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void openManualDownload()}
                className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-[#E4E4E7] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Baixar manualmente
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setDismissedError(false);
                void (state.availableVersion ? downloadUpdate() : checkForUpdates());
              }}
              className="bs-fx-btn min-h-[34px] px-3.5 rounded-lg bg-[#EF4444] hover:bg-[#DC2626] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Tentar novamente
            </button>
          </>
        )}
      </div>
    </aside>
  );
}
