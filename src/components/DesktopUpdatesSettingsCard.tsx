import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCw,
  ShieldCheck,
} from 'lucide-react';
import { formatBytesCompact, useDesktopUpdater } from '../hooks/useDesktopUpdater';

/**
 * Settings card for managing BLACK STREAM Windows desktop auto-updates.
 * Renders null on the Web version so Web Settings stays completely clean.
 */
export function DesktopUpdatesSettingsCard() {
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

  if (!isAvailable || !state) {
    return null;
  }

  const percent = state.progress ? Math.round(state.progress.percent) : 0;
  const isChecking = state.status === 'checking';
  const isDownloading = state.status === 'downloading';
  const isDownloaded = state.status === 'downloaded';
  const isAvailableUpdate = state.status === 'available';
  const isInstalling = state.status === 'installing';

  return (
    <section className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-5 sm:p-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Download className="w-4 h-4 text-[#EF4444]" />
          <span>Atualizações do aplicativo Windows</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {state.supported && !isDownloading && !isInstalling && (
            <button
              type="button"
              disabled={busy || isChecking}
              onClick={() => void checkForUpdates()}
              className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-[#E4E4E7] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
              {isChecking ? 'Verificando...' : 'Verificar atualizações'}
            </button>
          )}

          {isAvailableUpdate && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void downloadUpdate()}
              className="bs-fx-btn min-h-[34px] px-3.5 rounded-lg bg-[#EF4444] hover:bg-[#DC2626] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              Baixar v{state.availableVersion}
            </button>
          )}

          {isDownloaded && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void installAndRestart()}
              className="bs-fx-btn min-h-[34px] px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RotateCw className="w-3.5 h-3.5" />
              Instalar e reiniciar
            </button>
          )}

          {(isAvailableUpdate || state.status === 'error') && state.manualDownloadUrl && (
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
        </div>
      </div>

      <dl className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
        <div className="rounded-xl border border-white/[0.07] bg-[#080607] p-3 space-y-1">
          <dt className="text-[11px] text-[#71717A]">Versão instalada</dt>
          <dd className="font-semibold font-mono-tabular text-white">
            v{state.currentVersion}
          </dd>
        </div>

        <div className="rounded-xl border border-white/[0.07] bg-[#080607] p-3 space-y-1">
          <dt className="text-[11px] text-[#71717A]">Versão disponível</dt>
          <dd className="font-semibold font-mono-tabular text-white">
            {state.availableVersion
              ? `v${state.availableVersion}`
              : state.status === 'not-available'
                ? 'Atualizado'
                : '—'}
          </dd>
        </div>

        <div className="rounded-xl border border-white/[0.07] bg-[#080607] p-3 space-y-1">
          <dt className="text-[11px] text-[#71717A]">Canal de distribuição</dt>
          <dd className="font-medium text-[#E4E4E7] truncate" title={state.providerLabel}>
            {state.providerLabel}
          </dd>
        </div>
      </dl>

      {!state.supported && (
        <p className="text-xs text-[#A1A1AA] bg-[#080607] border border-white/[0.07] rounded-xl px-3.5 py-2.5 leading-relaxed">
          {!state.channelConfigured
            ? 'O canal oficial de atualizações será ativado automaticamente nos pacotes publicados via GitHub Releases ou servidor HTTPS configurado.'
            : 'As atualizações automáticas ficam ativas no aplicativo instalado no Windows.'}
        </p>
      )}

      {state.status === 'not-available' && (
        <p className="text-xs text-emerald-300 bg-emerald-950/30 border border-emerald-500/30 rounded-xl px-3.5 py-2.5 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>Você já está usando a versão mais recente do BLACK STREAM (v{state.currentVersion}).</span>
        </p>
      )}

      {isAvailableUpdate && (
        <div className="rounded-xl border border-red-500/30 bg-red-950/20 p-3.5 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold text-white">
              Nova versão v{state.availableVersion} disponível para download
            </p>
            {!state.deferred && (
              <button
                type="button"
                onClick={() => void deferUpdate()}
                className="text-[11px] text-[#A1A1AA] hover:text-white cursor-pointer"
              >
                Atualizar depois
              </button>
            )}
          </div>
          {state.releaseNotes && (
            <p className="text-[11px] text-[#D4D4D8] whitespace-pre-line leading-relaxed">
              {state.releaseNotes}
            </p>
          )}
        </div>
      )}

      {isDownloading && state.progress && (
        <div className="rounded-xl border border-white/[0.08] bg-[#080607] p-3.5 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-white">
              Baixando v{state.availableVersion}...
            </span>
            <span className="font-mono-tabular text-[#EF4444] font-semibold">
              {percent}%
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-white/[0.08] overflow-hidden">
            <div
              className="h-full rounded-full bg-[#EF4444] transition-all duration-200"
              style={{ width: `${Math.max(2, Math.min(100, percent))}%` }}
            />
          </div>
          <p className="text-[11px] font-mono-tabular text-[#A1A1AA]">
            {formatBytesCompact(state.progress.transferred)}
            {state.progress.total > 0
              ? ` de ${formatBytesCompact(state.progress.total)}`
              : ''}
            {state.progress.bytesPerSecond > 0
              ? ` • ${formatBytesCompact(state.progress.bytesPerSecond)}/s`
              : ''}
          </p>
        </div>
      )}

      {isDownloaded && (
        <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/25 p-3.5 space-y-1.5 text-xs">
          <p className="font-semibold text-emerald-300 flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>Atualização v{state.availableVersion} baixada e verificada</span>
          </p>
          <p className="text-[11px] text-[#D4D4D8] leading-relaxed">
            Clique em &ldquo;Instalar e reiniciar&rdquo; quando quiser aplicar agora, ou continue usando normalmente — o pacote já salvo não será baixado novamente.
          </p>
        </div>
      )}

      {state.status === 'error' && state.error && (
        <p className="text-xs text-[#FCA5A5] bg-red-950/35 border border-red-500/30 rounded-xl px-3.5 py-2.5 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{state.error}</span>
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06] text-[11px] text-[#71717A]">
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span>
            Integridade SHA-512 / SHA-256 verificada. Conta, sessão, perfil e configurações são preservados.
          </span>
        </span>
        {state.lastCheckedAt && (
          <span className="inline-flex items-center gap-1 font-mono-tabular">
            <Clock className="w-3 h-3" />
            Última verificação: {new Date(state.lastCheckedAt).toLocaleTimeString('pt-BR')}
          </span>
        )}
      </div>
    </section>
  );
}
