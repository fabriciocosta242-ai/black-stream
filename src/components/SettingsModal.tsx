import {
  Check,
  Cpu,
  Gauge,
  MonitorCheck,
  RefreshCw,
  X,
} from 'lucide-react';
import { ShortcutsSettingsPanel } from './ShortcutsSettingsPanel';
import {
  getHardwareModeLabel,
  type HardwareCapabilitiesReport,
} from '../lib/hardwareAcceleration';
import {
  DEFAULT_MINI_BLACK_HOTKEY,
  type OverlayHotkeyConfig,
} from '../lib/overlayHotkey';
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
} from '../shared/types';

interface SettingsModalProps {
  open: boolean;
  mode: HardwareAccelerationMode;
  capabilities: HardwareCapabilitiesReport | null;
  detecting: boolean;
  overlayHotkey: OverlayHotkeyConfig;
  miniBlackHotkey?: OverlayHotkeyConfig;
  shortcutMap?: ShortcutMap;
  desktopRegistrationStatuses?: Record<string, ShortcutRegistrationStatus>;
  blackBoostConfig?: BlackBoostConfig;
  onChangeMode: (mode: HardwareAccelerationMode) => void;
  onRefreshDetection: () => void;
  onChangeOverlayHotkey: (next: OverlayHotkeyConfig) => void;
  onChangeMiniBlackHotkey?: (next: OverlayHotkeyConfig) => void;
  onResetMiniBlackHotkey?: () => void;
  onChangeShortcutMap?: (next: ShortcutMap) => void;
  onResetAllShortcuts?: () => void;
  onChangeBlackBoostConfig?: (next: BlackBoostConfig) => void;
  onClose: () => void;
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
}[] = [
  { value: 'economic', title: 'Econômico' },
  { value: 'balanced', title: 'Equilibrado', badge: 'Recomendado' },
  { value: 'high', title: 'Alto aproveitamento' },
  { value: 'custom', title: 'Personalizado' },
];

function formatSupportBadge(value: boolean | null): string {
  if (value === true) return 'Suportada';
  if (value === false) return 'Não suportada';
  return 'Não disponível';
}

export function SettingsModal({
  open,
  mode,
  capabilities,
  detecting,
  overlayHotkey,
  miniBlackHotkey = DEFAULT_MINI_BLACK_HOTKEY,
  shortcutMap,
  desktopRegistrationStatuses,
  blackBoostConfig = DEFAULT_BLACK_BOOST_CONFIG,
  onChangeMode,
  onRefreshDetection,
  onChangeOverlayHotkey,
  onChangeMiniBlackHotkey,
  onResetMiniBlackHotkey,
  onChangeShortcutMap,
  onResetAllShortcuts,
  onChangeBlackBoostConfig,
  onClose,
}: SettingsModalProps) {
  if (!open) return null;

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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div className="bs-fx-dialog bs-fx-border w-full max-w-2xl rounded-2xl border border-white/[0.1] bg-[#0D0A0B] text-[#F7F7F8] shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-6 py-4 border-b border-white/[0.08] flex items-center justify-between gap-4">
          <h2
            id="settings-modal-title"
            className="font-display text-lg font-semibold text-white"
          >
            Configurações de transmissão
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar configurações"
            className="min-h-[40px] min-w-[40px] rounded-lg text-[#A1A1AA] hover:text-white hover:bg-white/[0.06] inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-6 overflow-y-auto">
          <ShortcutsSettingsPanel
            shortcutMap={effectiveShortcutMap}
            onChangeShortcutMap={handleShortcutMapUpdate}
            onResetAllShortcuts={handleResetAll}
            desktopRegistrationStatuses={desktopRegistrationStatuses}
            compactMode
          />

          {/* BLACK BOOST */}
          <div className="rounded-xl border border-white/[0.08] bg-[#080607] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-white inline-flex items-center gap-2">
                <Gauge className="w-4 h-4 text-[#EF4444]" />
                BLACK BOOST (Upload)
              </span>
              <span className="text-[11px] text-[#71717A]">
                Atua no bitrate Automático
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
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
                    className={`rounded-lg border px-3 py-2 text-left text-xs font-semibold transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                      selected
                        ? 'border-[#DC2626] bg-[#24090F] text-white'
                        : 'border-white/[0.08] bg-[#100B0D] text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    <span>{opt.title}</span>
                    {opt.badge && (
                      <span className="text-[10px] text-[#FCA5A5]">
                        {opt.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {blackBoostConfig.mode === 'custom' && (
              <div className="pt-1 space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#A1A1AA]">Limite máximo</span>
                  <span className="font-mono-tabular font-semibold text-white">
                    {blackBoostConfig.customMaxMbps} Mbps
                  </span>
                </div>
                <input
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
              </div>
            )}
          </div>

          {/* Hardware Acceleration Option */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-sm font-semibold text-white">
                Aceleração de hardware
              </span>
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
                    className={`w-full text-left rounded-xl border p-3.5 transition-all cursor-pointer flex items-start gap-3 ${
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
          </div>

          {/* Detected Hardware & Browser Capabilities */}
          <div className="rounded-xl border border-white/[0.08] bg-[#080607] p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
                <Cpu className="w-3.5 h-3.5 text-[#EF4444]" />
                Detecção de hardware do navegador
              </div>
              <button
                type="button"
                onClick={onRefreshDetection}
                disabled={detecting}
                className="text-xs text-[#A1A1AA] hover:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${detecting ? 'animate-spin' : ''}`}
                />
                Reverificar
              </button>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <dt className="text-[#71717A]">GPU / Adaptador detectado</dt>
                <dd className="mt-0.5 font-mono-tabular text-white break-words">
                  {detecting && !capabilities ? 'Verificando...' : gpuSummary}
                </dd>
              </div>

              <div>
                <dt className="text-[#71717A]">Fabricante identificado</dt>
                <dd className="mt-0.5 font-mono-tabular text-white">
                  {gpu?.vendor ?? 'Não disponível'}
                </dd>
              </div>

              <div>
                <dt className="text-[#71717A]">
                  Codec HW preferencial (WebRTC)
                </dt>
                <dd className="mt-0.5 font-mono-tabular text-white">
                  {capabilities?.preferredHardwareCodec
                    ? capabilities.preferredHardwareCodec.toUpperCase()
                    : 'Não disponível'}
                </dd>
              </div>

              <div>
                <dt className="text-[#71717A]">Codificação por hardware</dt>
                <dd className="mt-0.5 font-mono-tabular text-white">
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
                <dt className="text-[#71717A]">
                  Codecs WebRTC disponíveis (envio)
                </dt>
                <dd className="mt-0.5 font-mono-tabular text-white">
                  {capabilities && capabilities.availableSenderCodecs.length > 0
                    ? capabilities.availableSenderCodecs.join(', ')
                    : 'Não disponível'}
                </dd>
              </div>
            </dl>

            <p className="text-[11px] text-[#71717A] leading-relaxed flex items-start gap-1.5 pt-1 border-t border-white/[0.06]">
              <MonitorCheck className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#A1A1AA]" />
              <span>
                A confirmação definitiva de uso da GPU aparece em tempo real no
                painel de diagnóstico após iniciar a transmissão.
              </span>
            </p>
          </div>
        </div>

        <div className="px-6 py-4 border-t border-white/[0.08] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="bs-fx-btn min-h-[42px] px-5 py-2 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold text-sm transition-colors cursor-pointer"
          >
            Concluir
          </button>
        </div>
      </div>
    </div>
  );
}
