import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Cpu,
  Gauge,
  Laptop,
  LogOut,
  MonitorCheck,
  RefreshCw,
} from 'lucide-react';
import { AdminPanelSection } from '../components/AdminPanelSection';
import { DesktopPerformancePanel } from '../components/DesktopPerformancePanel';
import { DesktopUpdatesSettingsCard } from '../components/DesktopUpdatesSettingsCard';
import { DesktopWindowsSettingsCard } from '../components/DesktopWindowsSettingsCard';
import { ShortcutsSettingsPanel } from '../components/ShortcutsSettingsPanel';
import {
  fetchUserSessions,
  revokeCurrentSession,
  revokeOtherSessions,
  revokeSessionById,
} from '../lib/authClient';
import {
  getHardwareModeLabel,
  type HardwareCapabilitiesReport,
} from '../lib/hardwareAcceleration';
import {
  DEFAULT_MINI_BLACK_HOTKEY,
  type OverlayHotkeyConfig,
} from '../lib/overlayHotkey';
import { getPlatformCapabilities } from '../lib/platform';
import { DEFAULT_BLACK_BOOST_CONFIG } from '../lib/preferences';
import {
  createDefaultShortcutMap,
  type ShortcutMap,
  type ShortcutRegistrationStatus,
} from '../lib/shortcuts';
import {
  MAX_MANUAL_BITRATE_MBPS,
  MIN_MANUAL_BITRATE_MBPS,
  type BlackBoostConfig,
  type BlackBoostMode,
  type HardwareAccelerationMode,
  type PublicSessionInfo,
  type PublicUser,
} from '../shared/types';

interface SettingsViewProps {
  mode: HardwareAccelerationMode;
  capabilities: HardwareCapabilitiesReport | null;
  detecting: boolean;
  overlayHotkey: OverlayHotkeyConfig;
  miniBlackHotkey?: OverlayHotkeyConfig;
  shortcutMap?: ShortcutMap;
  desktopRegistrationStatuses?: Record<string, ShortcutRegistrationStatus>;
  blackBoostConfig?: BlackBoostConfig;
  user?: PublicUser | null;
  onUserUpdated?: (user: PublicUser) => void;
  onLogout?: () => Promise<void>;
  onAnnouncementsChanged?: () => void;
  onChangeMode: (mode: HardwareAccelerationMode) => void;
  onRefreshDetection: () => void;
  onChangeOverlayHotkey: (next: OverlayHotkeyConfig) => void;
  onChangeMiniBlackHotkey?: (next: OverlayHotkeyConfig) => void;
  onResetMiniBlackHotkey?: () => void;
  onChangeShortcutMap?: (next: ShortcutMap) => void;
  onResetAllShortcuts?: () => void;
  onChangeBlackBoostConfig?: (next: BlackBoostConfig) => void;
}

const MODE_OPTIONS: {
  value: HardwareAccelerationMode;
  title: string;
  description: string;
}[] = [
  {
    value: 'auto',
    title: 'Automática (recomendada)',
    description:
      'Detecta o suporte do navegador e prioriza codificação por GPU quando disponível, com alternativa automática em software.',
  },
  {
    value: 'enabled',
    title: 'Ativada, quando suportada',
    description:
      'Solicita codificação por hardware sempre que o navegador informar suporte compatível para WebRTC.',
  },
  {
    value: 'disabled',
    title: 'Desativada',
    description:
      'Força codificação padrão por software (VP8 em CPU), sem priorizar aceleração por GPU.',
  },
];

const BLACK_BOOST_MODES: {
  value: BlackBoostMode;
  title: string;
  badge?: string;
  description: string;
}[] = [
  {
    value: 'economic',
    title: 'Econômico',
    description:
      'Mantém o bitrate próximo ao preset escolhido para economizar banda e priorizar estabilidade em conexões limitadas.',
  },
  {
    value: 'balanced',
    title: 'Equilibrado',
    badge: 'Recomendado',
    description:
      'Aproveita sobra real de upload até um teto seguro com folga extra contra oscilações de rede.',
  },
  {
    value: 'high',
    title: 'Alto aproveitamento',
    description:
      'Explora ao máximo a capacidade de upload medida para nitidez superior em jogos rápidos, com recuo imediato em congestionamento.',
  },
  {
    value: 'custom',
    title: 'Personalizado',
    description:
      'Define o teto máximo em Mbps permitido ao Black Boost, sempre protegido contra perda de pacotes, RTT alto e carga do codificador.',
  },
];

function formatSupportBadge(value: boolean | null): string {
  if (value === true) return 'Suportada';
  if (value === false) return 'Não suportada';
  return 'Não disponível';
}

export function SettingsView({
  mode,
  capabilities,
  detecting,
  overlayHotkey,
  miniBlackHotkey = DEFAULT_MINI_BLACK_HOTKEY,
  shortcutMap,
  desktopRegistrationStatuses,
  blackBoostConfig = DEFAULT_BLACK_BOOST_CONFIG,
  user = null,
  onUserUpdated,
  onLogout,
  onAnnouncementsChanged,
  onChangeMode,
  onRefreshDetection,
  onChangeOverlayHotkey,
  onChangeMiniBlackHotkey,
  onResetMiniBlackHotkey,
  onChangeShortcutMap,
  onResetAllShortcuts,
  onChangeBlackBoostConfig,
}: SettingsViewProps) {
  const [sessions, setSessions] = useState<PublicSessionInfo[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    if (!user) {
      setSessions([]);
      return;
    }
    setLoadingSessions(true);
    setSessionError(null);
    try {
      const data = await fetchUserSessions();
      setSessions(data.sessions);
    } catch (err) {
      setSessionError(
        err instanceof Error ? err.message : 'Erro ao listar sessões.',
      );
    } finally {
      setLoadingSessions(false);
    }
  }, [user?.id]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  async function handleEndCurrentSession() {
    setSessionBusy(true);
    setSessionError(null);
    try {
      await revokeCurrentSession();
      await onLogout?.();
    } catch (err) {
      setSessionError(
        err instanceof Error ? err.message : 'Erro ao encerrar sessão.',
      );
    } finally {
      setSessionBusy(false);
    }
  }

  async function handleRevokeSession(sessionId: string, isCurrent: boolean) {
    setSessionBusy(true);
    setSessionError(null);
    try {
      const res = await revokeSessionById(sessionId);
      if (isCurrent || res.revokedCurrent) {
        await onLogout?.();
        return;
      }
      setSessions(res.sessions);
    } catch (err) {
      setSessionError(
        err instanceof Error ? err.message : 'Erro ao encerrar sessão.',
      );
    } finally {
      setSessionBusy(false);
    }
  }

  async function handleRevokeOthers() {
    setSessionBusy(true);
    setSessionError(null);
    try {
      const res = await revokeOtherSessions();
      setSessions(res.sessions);
    } catch (err) {
      setSessionError(
        err instanceof Error ? err.message : 'Erro ao encerrar outras sessões.',
      );
    } finally {
      setSessionBusy(false);
    }
  }

  const effectiveShortcutMap: ShortcutMap = shortcutMap ?? {
    ...createDefaultShortcutMap(),
    floatingPanelToggle: { ...overlayHotkey, enabled: true },
    miniBlackToggle: { ...miniBlackHotkey, enabled: true },
  };

  function handleShortcutMapUpdate(next: ShortcutMap) {
    if (onChangeShortcutMap) {
      onChangeShortcutMap(next);
      return;
    }
    onChangeOverlayHotkey({
      code: next.floatingPanelToggle.code,
      key: next.floatingPanelToggle.key,
      ctrlKey: next.floatingPanelToggle.ctrlKey,
      altKey: next.floatingPanelToggle.altKey,
      shiftKey: next.floatingPanelToggle.shiftKey,
      label: next.floatingPanelToggle.label,
    });
    onChangeMiniBlackHotkey?.({
      code: next.miniBlackToggle.code,
      key: next.miniBlackToggle.key,
      ctrlKey: next.miniBlackToggle.ctrlKey,
      altKey: next.miniBlackToggle.altKey,
      shiftKey: next.miniBlackToggle.shiftKey,
      label: next.miniBlackToggle.label,
    });
  }

  function handleResetAll() {
    if (onResetAllShortcuts) {
      onResetAllShortcuts();
      return;
    }
    const defs = createDefaultShortcutMap();
    onChangeOverlayHotkey(defs.floatingPanelToggle);
    onResetMiniBlackHotkey?.();
  }

  const gpu = capabilities?.gpu;
  const gpuSummary = gpu?.renderer
    ? gpu.isSoftwareRenderer
      ? `${gpu.renderer} (renderizador por software)`
      : gpu.vendor &&
          !gpu.renderer.toLowerCase().includes(gpu.vendor.toLowerCase())
        ? `${gpu.vendor} — ${gpu.renderer}`
        : gpu.renderer
    : gpu?.vendor
      ? gpu.vendor
      : 'Não disponível';

  return (
    <main className="flex-1 px-4 sm:px-8 lg:px-10 py-8 sm:py-10 max-w-5xl w-full mx-auto space-y-8">
      <header className="border-b border-white/[0.08] pb-5">
        <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
          Configurações
        </h1>
        <p className="mt-1.5 text-sm text-[#A1A1AA]">
          Atalhos de teclado personalizáveis, BLACK BOOST de upload e preferências de codificação por hardware.
        </p>
      </header>

      {/* Complete Customizable Keyboard Shortcuts */}
      <ShortcutsSettingsPanel
        shortcutMap={effectiveShortcutMap}
        onChangeShortcutMap={handleShortcutMapUpdate}
        onResetAllShortcuts={handleResetAll}
        desktopRegistrationStatuses={desktopRegistrationStatuses}
      />

      {/* BLACK BOOST */}
      <section className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Gauge className="w-4 h-4 text-[#EF4444]" />
            <span>BLACK BOOST — Aproveitamento de Upload</span>
          </div>
          <span className="text-xs text-[#A1A1AA]">
            Teto dinâmico inteligente (sempre com proteção de áudio)
          </span>
        </div>

        <p className="text-xs text-[#A1A1AA] leading-relaxed">
          Quando o bitrate da transmissão está em Automático, o BLACK BOOST avalia em tempo real a capacidade de upload livre e ajusta o envio acima do preset base sem desperdiçar banda além do ganho visual útil. Em caso de perda de pacotes, RTT alto ou sobrecarga do codificador, recua imediatamente.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {BLACK_BOOST_MODES.map((opt) => {
            const selected = blackBoostConfig.mode === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() =>
                  onChangeBlackBoostConfig?.({
                    ...blackBoostConfig,
                    mode: opt.value,
                  })
                }
                className={`text-left rounded-xl border p-4 transition-all duration-150 cursor-pointer flex items-start gap-3 ${
                  selected
                    ? 'border-[#DC2626] bg-[#24090F]'
                    : 'border-white/[0.08] bg-[#080607] hover:border-white/[0.18]'
                }`}
              >
                <span
                  className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                    selected
                      ? 'border-[#EF4444] bg-[#DC2626] text-white'
                      : 'border-white/[0.25]'
                  }`}
                >
                  {selected && <Check className="w-2.5 h-2.5" />}
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-semibold text-white">
                      {opt.title}
                    </span>
                    {opt.badge && (
                      <span className="px-1.5 py-0.5 rounded-md bg-[#DC2626]/20 border border-[#EF4444]/35 text-[10px] font-semibold text-[#FCA5A5]">
                        {opt.badge}
                      </span>
                    )}
                  </div>
                  <span className="mt-1 block text-xs text-[#A1A1AA] leading-relaxed">
                    {opt.description}
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        {blackBoostConfig.mode === 'custom' && (
          <div className="rounded-xl border border-white/[0.08] bg-[#080607] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <label
                htmlFor="settings-black-boost-max"
                className="font-semibold text-white"
              >
                Limite máximo do BLACK BOOST (Personalizado)
              </label>
              <span className="font-mono-tabular font-semibold text-[#FCA5A5]">
                {blackBoostConfig.customMaxMbps} Mbps
              </span>
            </div>
            <input
              id="settings-black-boost-max"
              type="range"
              min={MIN_MANUAL_BITRATE_MBPS}
              max={MAX_MANUAL_BITRATE_MBPS}
              step={1}
              value={blackBoostConfig.customMaxMbps}
              onChange={(e) =>
                onChangeBlackBoostConfig?.({
                  ...blackBoostConfig,
                  mode: 'custom',
                  customMaxMbps: Number(e.target.value),
                })
              }
              className="w-full accent-[#DC2626] cursor-pointer"
            />
            <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[#71717A]">
              <span>{MIN_MANUAL_BITRATE_MBPS} Mbps</span>
              <span>{MAX_MANUAL_BITRATE_MBPS} Mbps</span>
            </div>
            <p className="text-[11px] text-[#71717A]">
              Proteção anti-congestionamento ativa: o controlador nunca ultrapassa o upload real disponível nem sacrifica o áudio.
            </p>
          </div>
        )}
      </section>

      {/* Hardware Acceleration Modes */}
      <section className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-white">
            Aceleração de hardware
          </h2>
          <span className="text-xs text-[#A1A1AA]">
            Atual: {getHardwareModeLabel(mode)}
          </span>
        </div>

        <div className="space-y-2.5">
          {MODE_OPTIONS.map((opt) => {
            const selected = mode === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => onChangeMode(opt.value)}
                className={`w-full text-left rounded-xl border p-4 transition-all duration-150 cursor-pointer flex items-start gap-3 ${
                  selected
                    ? 'border-[#DC2626] bg-[#24090F]'
                    : 'border-white/[0.08] bg-[#080607] hover:border-white/[0.18]'
                }`}
              >
                <span
                  className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                    selected
                      ? 'border-[#EF4444] bg-[#DC2626] text-white'
                      : 'border-white/[0.25]'
                  }`}
                >
                  {selected && <Check className="w-2.5 h-2.5" />}
                </span>
                <div className="min-w-0">
                  <span className="block text-sm font-semibold text-white">
                    {opt.title}
                  </span>
                  <span className="mt-0.5 block text-xs text-[#A1A1AA] leading-relaxed">
                    {opt.description}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Detected Hardware & Browser Capabilities */}
      <section className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-5 sm:p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
            <Cpu className="w-4 h-4 text-[#EF4444]" />
            Detecção de hardware do navegador
          </div>
          <button
            type="button"
            onClick={onRefreshDetection}
            disabled={detecting}
            className="bs-fx-btn min-h-[34px] px-3 rounded-lg border border-white/[0.1] bg-[#140E10] hover:bg-white/[0.06] text-xs text-[#E4E4E7] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-[#EF4444] ${detecting ? 'animate-spin' : ''}`}
            />
            Reverificar
          </button>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div className="sm:col-span-2">
            <dt className="text-[#71717A]">GPU / Adaptador detectado</dt>
            <dd className="mt-1 font-mono-tabular text-white break-words">
              {detecting && !capabilities ? 'Verificando...' : gpuSummary}
            </dd>
          </div>

          <div>
            <dt className="text-[#71717A]">Fabricante identificado</dt>
            <dd className="mt-1 font-mono-tabular text-white">
              {gpu?.vendor ?? 'Não disponível'}
            </dd>
          </div>

          <div>
            <dt className="text-[#71717A]">Codec HW preferencial (WebRTC)</dt>
            <dd className="mt-1 font-mono-tabular text-white">
              {capabilities?.preferredHardwareCodec
                ? capabilities.preferredHardwareCodec.toUpperCase()
                : 'Não disponível'}
            </dd>
          </div>

          <div>
            <dt className="text-[#71717A]">Codificação por hardware</dt>
            <dd className="mt-1 font-mono-tabular text-white">
              {capabilities
                ? formatSupportBadge(capabilities.encodeHardwareSupported)
                : 'Não disponível'}
            </dd>
          </div>

          <div>
            <dt className="text-[#71717A]">Decodificação por hardware</dt>
            <dd className="mt-1 font-mono-tabular text-white">
              {capabilities
                ? formatSupportBadge(capabilities.decodeHardwareSupported)
                : 'Não disponível'}
            </dd>
          </div>

          <div className="sm:col-span-2">
            <dt className="text-[#71717A]">Codecs WebRTC disponíveis (envio)</dt>
            <dd className="mt-1 font-mono-tabular text-white">
              {capabilities && capabilities.availableSenderCodecs.length > 0
                ? capabilities.availableSenderCodecs.join(', ')
                : 'Não disponível'}
            </dd>
          </div>
        </dl>

        <p className="text-[11px] text-[#71717A] leading-relaxed flex items-start gap-2 pt-3 border-t border-white/[0.06]">
          <MonitorCheck className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#EF4444]" />
          <span>
            A confirmação definitiva de uso da GPU aparece em tempo real no painel de diagnóstico após iniciar a transmissão.
          </span>
        </p>
      </section>

      {/* Devices & Sessions Management */}
      {user && (
        <section className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Laptop className="w-4 h-4 text-emerald-400" />
              <span>Dispositivos e sessões</span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {sessions.length > 1 && (
                <button
                  type="button"
                  disabled={sessionBusy}
                  onClick={() => void handleRevokeOthers()}
                  className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-[#E4E4E7] cursor-pointer disabled:opacity-50"
                >
                  Encerrar outras sessões
                </button>
              )}
              <button
                type="button"
                disabled={sessionBusy}
                onClick={() => void handleEndCurrentSession()}
                className="bs-fx-btn min-h-[34px] px-3.5 rounded-lg border border-red-500/40 bg-red-950/45 hover:bg-red-900/60 text-xs font-semibold text-[#FCA5A5] hover:text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <LogOut className="w-3.5 h-3.5" />
                Encerrar minha sessão
              </button>
            </div>
          </div>

          <p className="text-xs text-[#A1A1AA] leading-relaxed">
            Gerencie os dispositivos conectados à sua conta ({user.email}). Ao encerrar uma sessão, o token deste dispositivo é revogado imediatamente no servidor.
          </p>

          {sessionError && (
            <p className="text-xs text-[#FCA5A5] bg-red-950/40 border border-red-500/30 rounded-xl px-3.5 py-2">
              {sessionError}
            </p>
          )}

          {loadingSessions && sessions.length === 0 ? (
            <p className="text-xs text-[#A1A1AA]">Carregando sessões ativas...</p>
          ) : sessions.length === 0 ? (
            <p className="text-xs text-[#A1A1AA]">
              Nenhuma sessão registrada no servidor.
            </p>
          ) : (
            <div className="space-y-2">
              {sessions.map((ses) => (
                <div
                  key={ses.id}
                  className="rounded-xl border border-white/[0.08] bg-[#080607] p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white">
                        {ses.deviceLabel}
                      </span>
                      {ses.isCurrent && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-[10px] font-semibold text-emerald-300">
                          Sessão atual
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded-md bg-white/[0.05] border border-white/[0.08] text-[10px] text-[#D4D4D8]">
                        {ses.persistent
                          ? 'Conectado por 30 dias'
                          : 'Somente enquanto o navegador estiver aberto'}
                      </span>
                    </div>
                    <p className="text-[11px] font-mono-tabular text-[#71717A]">
                      Última atividade:{' '}
                      {new Date(ses.lastUsedAt).toLocaleString('pt-BR')}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={sessionBusy}
                    onClick={() => void handleRevokeSession(ses.id, ses.isCurrent)}
                    className="min-h-[32px] px-3 rounded-lg border border-red-500/35 bg-red-950/35 hover:bg-red-900/50 text-[11px] font-semibold text-[#FCA5A5] cursor-pointer disabled:opacity-50"
                  >
                    {ses.isCurrent ? 'Encerrar sessão atual' : 'Revogar dispositivo'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {getPlatformCapabilities().supportsDesktopPerformanceEngine && (
        <DesktopPerformancePanel
          hwCapabilities={capabilities}
          hwMode={mode}
          onChangeHardwareMode={onChangeMode}
        />
      )}

      {(getPlatformCapabilities().supportsSystemTray ||
        getPlatformCapabilities().supportsLaunchAtLogin) && (
        <DesktopWindowsSettingsCard />
      )}

      {getPlatformCapabilities().supportsDesktopAutoUpdater && (
        <DesktopUpdatesSettingsCard />
      )}

      <AdminPanelSection
        user={user}
        onUserUpdated={onUserUpdated}
        onAnnouncementsChanged={onAnnouncementsChanged}
      />
    </main>
  );
}
