import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Cpu,
  Gauge,
  Monitor,
  RefreshCw,
  Sliders,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  buildRecommendedDesktopProfile,
  evaluateDesktopCodecOptions,
  evaluateDesktopFpsOptions,
  evaluateDesktopResolutionOptions,
  getDesktopBitrateBounds,
  loadDesktopPerformanceProfile,
  saveDesktopPerformanceProfile,
} from '../lib/desktopPerformanceEngine';
import type { HardwareCapabilitiesReport } from '../lib/hardwareAcceleration';
import type { DesktopSystemTelemetryPayload } from '../lib/overlayHotkey';
import { getDesktopBridge, getPlatformCapabilities } from '../lib/platform';
import {
  MAX_DESKTOP_MANUAL_BITRATE_MBPS,
  MIN_MANUAL_BITRATE_MBPS,
  type DesktopCaptureEngine,
  type DesktopCodecPreference,
  type DesktopPerformanceMode,
  type DesktopPerformanceProfile,
  type HardwareAccelerationMode,
  type StreamFps,
  type StreamQuality,
} from '../shared/types';

export interface DesktopPerformancePanelProps {
  hwCapabilities: HardwareCapabilitiesReport | null;
  hwMode: HardwareAccelerationMode;
  profile?: DesktopPerformanceProfile;
  sysTelemetry?: DesktopSystemTelemetryPayload | null;
  roomEnabledCodecs?: Array<{ mime?: string }>;
  isLive?: boolean;
  disabled?: boolean;
  compact?: boolean;
  onChangeProfile?: (next: DesktopPerformanceProfile) => void;
  onChangeHardwareMode?: (next: HardwareAccelerationMode) => void;
}

export function DesktopPerformancePanel({
  hwCapabilities,
  hwMode,
  profile: controlledProfile,
  sysTelemetry: externalTelemetry,
  roomEnabledCodecs,
  isLive = false,
  disabled = false,
  compact = false,
  onChangeProfile,
  onChangeHardwareMode,
}: DesktopPerformancePanelProps) {
  const caps = getPlatformCapabilities();
  const bridge = getDesktopBridge();
  const supported = caps.supportsDesktopPerformanceEngine;

  const [internalProfile, setInternalProfile] = useState<DesktopPerformanceProfile>(
    () => loadDesktopPerformanceProfile(),
  );
  const [internalTelemetry, setInternalTelemetry] =
    useState<DesktopSystemTelemetryPayload | null>(null);
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);
  const [refreshingTelemetry, setRefreshingTelemetry] = useState(false);

  const profile = controlledProfile ?? internalProfile;
  const telemetry = externalTelemetry !== undefined ? externalTelemetry : internalTelemetry;

  const refreshTelemetry = useCallback(async () => {
    if (!supported || !bridge?.getDesktopPerformanceTelemetry) return;
    setRefreshingTelemetry(true);
    try {
      const next = await bridge.getDesktopPerformanceTelemetry();
      if (next) {
        setInternalTelemetry(next);
      }
    } catch {
      // Ignore transient IPC read errors
    } finally {
      setRefreshingTelemetry(false);
    }
  }, [supported, bridge]);

  useEffect(() => {
    if (!supported || externalTelemetry !== undefined) return;
    void refreshTelemetry();
  }, [supported, externalTelemetry, refreshTelemetry]);

  const commitProfile = useCallback(
    (next: DesktopPerformanceProfile) => {
      const saved = saveDesktopPerformanceProfile(next);
      setInternalProfile(saved);
      onChangeProfile?.(saved);
    },
    [onChangeProfile],
  );

  const resolutionOptions = useMemo(
    () =>
      evaluateDesktopResolutionOptions(
        hwCapabilities,
        telemetry,
        hwMode,
      ),
    [hwCapabilities, telemetry, hwMode],
  );

  const fpsOptions = useMemo(
    () =>
      evaluateDesktopFpsOptions(
        hwCapabilities,
        telemetry,
        hwMode,
      ),
    [hwCapabilities, telemetry, hwMode],
  );

  const codecOptions = useMemo(
    () =>
      evaluateDesktopCodecOptions(
        hwCapabilities,
        telemetry,
        hwMode,
        roomEnabledCodecs,
      ),
    [hwCapabilities, telemetry, hwMode, roomEnabledCodecs],
  );

  const bitrateBounds = useMemo(
    () => getDesktopBitrateBounds(profile.quality, profile.fps),
    [profile.quality, profile.fps],
  );

  const activeResolutionMeta = resolutionOptions.find(
    (r) => r.quality === profile.quality,
  );
  const activeFpsMeta = fpsOptions.find((f) => f.fps === profile.fps);
  const activeCodecMeta = codecOptions.find(
    (c) => c.id === profile.preferredCodec,
  );

  const handleModeChange = (mode: DesktopPerformanceMode) => {
    if (mode === 'auto') {
      const recommended = buildRecommendedDesktopProfile(
        hwCapabilities,
        telemetry,
        profile.captureEngine,
      );
      commitProfile(recommended);
      onChangeHardwareMode?.('auto');
      return;
    }
    commitProfile({ ...profile, mode: 'manual' });
  };

  const handleCaptureEngineChange = async (engine: DesktopCaptureEngine) => {
    commitProfile({ ...profile, captureEngine: engine });
    if (bridge?.setDesktopCaptureEngine) {
      try {
        const res = await bridge.setDesktopCaptureEngine(engine);
        if (res?.requiresRestart) {
          setCaptureNotice(
            `Motor de captura salvo (${engine.toUpperCase()}). Reinicie o BLACK STREAM para aplicar o novo backend do Windows.`,
          );
        } else {
          setCaptureNotice(
            `Motor de captura ativo: ${res?.activeBackendLabel || engine.toUpperCase()}.`,
          );
        }
        if (externalTelemetry === undefined) {
          void refreshTelemetry();
        }
      } catch {
        setCaptureNotice('Não foi possível salvar a preferência de captura no Electron.');
      }
    }
  };

  const handleQualityChange = (nextQuality: StreamQuality) => {
    const nextBounds = getDesktopBitrateBounds(nextQuality, profile.fps);
    commitProfile({
      ...profile,
      mode: 'manual',
      quality: nextQuality,
      manualBitrateMbps:
        profile.bitrateMode === 'manual'
          ? profile.manualBitrateMbps
          : nextBounds.recommendedMbps,
    });
  };

  const handleFpsChange = (nextFps: StreamFps) => {
    const nextBounds = getDesktopBitrateBounds(profile.quality, nextFps);
    commitProfile({
      ...profile,
      mode: 'manual',
      fps: nextFps,
      manualBitrateMbps:
        profile.bitrateMode === 'manual'
          ? profile.manualBitrateMbps
          : nextBounds.recommendedMbps,
    });
  };

  const handleCodecChange = (nextCodec: DesktopCodecPreference) => {
    commitProfile({
      ...profile,
      mode: 'manual',
      preferredCodec: nextCodec,
    });
  };

  const handleHardwareChange = (nextHw: HardwareAccelerationMode) => {
    commitProfile({
      ...profile,
      hardwareAcceleration: nextHw,
    });
    onChangeHardwareMode?.(nextHw);
  };

  // STRICT WEB ISOLATION: NEVER render Performance Engine UI on Web or non-Windows.
  if (!supported) {
    return null;
  }

  return (
    <section
      aria-label="Motor de Desempenho Desktop Windows"
      className={`rounded-2xl border border-red-500/20 bg-[#0B080A] ${
        compact ? 'p-4 space-y-4' : 'p-5 sm:p-6 space-y-5'
      }`}
    >
      {/* Header & Real Windows Hardware Summary */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.08] pb-4">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-red-600/15 border border-red-500/35 flex items-center justify-center shrink-0 mt-0.5">
            <Zap className="w-4 h-4 text-[#EF4444]" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-semibold text-white">
                Performance Engine Desktop (Windows)
              </h2>
              <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-md bg-red-500/15 border border-red-500/30 text-[#FCA5A5]">
                Exclusivo Windows
              </span>
            </div>
            <p className="text-xs text-[#A1A1AA] mt-0.5">
              Captura nativa WGC/D3D11, aceleração de GPU (AMD AMF, NVENC, QSV), controle real até 4K / 120 FPS e 80 Mbps.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {externalTelemetry === undefined && (
            <button
              type="button"
              onClick={() => void refreshTelemetry()}
              disabled={refreshingTelemetry}
              className="min-h-[32px] px-2.5 rounded-lg border border-white/[0.1] bg-[#140E10] hover:bg-white/[0.08] text-[11px] font-medium text-[#E4E4E7] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${refreshingTelemetry ? 'animate-spin' : ''}`} />
              Atualizar HW
            </button>
          )}
        </div>
      </div>

      {/* Detected Hardware Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
        <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-3 space-y-1">
          <span className="flex items-center gap-1.5 text-[11px] text-[#71717A]">
            <Cpu className="w-3.5 h-3.5 text-[#EF4444]" />
            GPU & Codificador HW
          </span>
          <p className="font-semibold text-white truncate">
            {telemetry?.gpu.renderer || hwCapabilities?.gpu.renderer || 'Detectando GPU...'}
          </p>
          <p className="text-[11px] text-[#A1A1AA]">
            {telemetry?.gpu.hardwareEncoderFamily || 'Verificando aceleração'}
            {telemetry?.gpu.supportsAv1HardwareHint ? ' · AV1 HW' : ''}
          </p>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-3 space-y-1">
          <span className="flex items-center gap-1.5 text-[11px] text-[#71717A]">
            <Monitor className="w-3.5 h-3.5 text-[#EF4444]" />
            Monitor(es) Detectados
          </span>
          <p className="font-semibold text-white font-mono-tabular">
            {telemetry
              ? `${telemetry.displays.maxWidth}×${telemetry.displays.maxHeight} · ${telemetry.displays.maxRefreshRateHz} Hz`
              : 'Lendo monitores...'}
          </p>
          <p className="text-[11px] text-[#A1A1AA]">
            {telemetry
              ? `${telemetry.displays.count} tela(s) · limite real de captura`
              : 'Validação de resolução e Hz'}
          </p>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-3 space-y-1">
          <span className="flex items-center gap-1.5 text-[11px] text-[#71717A]">
            <Gauge className="w-3.5 h-3.5 text-[#EF4444]" />
            Motor de Captura Ativo
          </span>
          <p className="font-semibold text-white truncate">
            {telemetry?.captureEngine.activeBackendLabel ||
              'Windows Graphics Capture (WGC + D3D11)'}
          </p>
          <p className="text-[11px] text-[#A1A1AA]">
            {telemetry?.cpu
              ? `CPU App: ${telemetry.cpu.appCpuPercent}% · RAM: ${telemetry.cpu.memoryWorkingSetMb} MB`
              : 'Zero-copy D3D11 no Windows'}
          </p>
        </div>
      </div>

      {/* Mode Switch: Auto vs Manual */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <button
          type="button"
          disabled={disabled}
          onClick={() => handleModeChange('auto')}
          className={`text-left rounded-xl border p-3.5 transition-colors cursor-pointer disabled:opacity-50 ${
            profile.mode === 'auto'
              ? 'border-[#DC2626] bg-[#24090F]'
              : 'border-white/[0.08] bg-[#070506] hover:border-white/[0.18]'
          }`}
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <Sparkles className="w-3.5 h-3.5 text-[#EF4444]" />
            Modo Automático Inteligente
          </div>
          <p className="text-[11px] text-[#A1A1AA] mt-1 leading-relaxed">
            Ajusta resolução, FPS, bitrate e codec automaticamente conforme sua GPU e taxa do monitor.
          </p>
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={() => handleModeChange('manual')}
          className={`text-left rounded-xl border p-3.5 transition-colors cursor-pointer disabled:opacity-50 ${
            profile.mode === 'manual'
              ? 'border-[#DC2626] bg-[#24090F]'
              : 'border-white/[0.08] bg-[#070506] hover:border-white/[0.18]'
          }`}
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-white">
            <Sliders className="w-3.5 h-3.5 text-[#EF4444]" />
            Modo Manual (Controle Total)
          </div>
          <p className="text-[11px] text-[#A1A1AA] mt-1 leading-relaxed">
            Preserva suas escolhas de resolução, FPS, bitrate e codec sem sobrescrever silenciosamente.
          </p>
        </button>
      </div>

      {/* Resolution & FPS Selectors */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#E4E4E7]">
              Resolução Desktop
            </span>
            <span className="text-[11px] font-mono-tabular text-[#A1A1AA]">
              {activeResolutionMeta?.dimensionsLabel || profile.quality}
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1.5 p-1 rounded-xl bg-[#070506] border border-white/[0.08]">
            {resolutionOptions.map((opt) => {
              const selected = profile.quality === opt.quality;
              return (
                <button
                  key={opt.quality}
                  type="button"
                  disabled={disabled || !opt.supported}
                  title={opt.reason || opt.warning || opt.dimensionsLabel}
                  onClick={() => handleQualityChange(opt.quality)}
                  className={`min-h-[38px] px-2 rounded-lg text-xs font-semibold font-mono-tabular transition-colors ${
                    selected
                      ? 'bg-[#DC2626] text-white cursor-pointer'
                      : opt.supported
                        ? 'text-[#D4D4D8] hover:text-white hover:bg-white/[0.06] cursor-pointer'
                        : 'text-[#52525B] cursor-not-allowed line-through'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {activeResolutionMeta?.warning && (
            <p className="text-[11px] text-amber-300/90 leading-relaxed">
              {activeResolutionMeta.warning}
            </p>
          )}
          {resolutionOptions.some((r) => !r.supported) && (
            <p className="text-[11px] text-[#71717A] leading-relaxed">
              {resolutionOptions
                .filter((r) => !r.supported && r.reason)
                .map((r) => `${r.label}: ${r.reason}`)
                .join(' ')}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#E4E4E7]">
              Taxa de Quadros (FPS Real)
            </span>
            <span className="text-[11px] font-mono-tabular text-[#A1A1AA]">
              Monitor: {telemetry?.displays.maxRefreshRateHz ?? '—'} Hz
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1.5 p-1 rounded-xl bg-[#070506] border border-white/[0.08]">
            {fpsOptions.map((opt) => {
              const selected = profile.fps === opt.fps;
              return (
                <button
                  key={opt.fps}
                  type="button"
                  disabled={disabled || !opt.supported}
                  title={opt.reason || opt.warning || opt.label}
                  onClick={() => handleFpsChange(opt.fps)}
                  className={`min-h-[38px] px-2 rounded-lg text-xs font-semibold font-mono-tabular transition-colors ${
                    selected
                      ? 'bg-[#DC2626] text-white cursor-pointer'
                      : opt.supported
                        ? 'text-[#D4D4D8] hover:text-white hover:bg-white/[0.06] cursor-pointer'
                        : 'text-[#52525B] cursor-not-allowed line-through'
                  }`}
                >
                  {opt.fps}
                </button>
              );
            })}
          </div>
          {activeFpsMeta?.warning && (
            <p className="text-[11px] text-amber-300/90 flex items-start gap-1.5 leading-relaxed">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{activeFpsMeta.warning}</span>
            </p>
          )}
          {fpsOptions.some((f) => !f.supported && f.reason) && (
            <p className="text-[11px] text-[#71717A] leading-relaxed">
              {fpsOptions
                .filter((f) => !f.supported && f.reason)
                .map((f) => `${f.fps} FPS: ${f.reason}`)
                .join(' ')}
            </p>
          )}
        </div>
      </div>

      {/* Bitrate Real Control (Auto vs Manual up to 80 Mbps) */}
      <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-xs font-semibold text-white">
              Bitrate Desktop (até {MAX_DESKTOP_MANUAL_BITRATE_MBPS} Mbps)
            </span>
            <p className="text-[11px] text-[#A1A1AA]">
              Recomendado para {profile.quality === '2160p' ? '4K' : profile.quality} @ {profile.fps} FPS:{' '}
              <span className="text-white font-mono-tabular">{bitrateBounds.recommendedMbps} Mbps</span>{' '}
              (alta nitidez: <span className="font-mono-tabular">{bitrateBounds.highDetailMbps} Mbps</span>)
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                commitProfile({
                  ...profile,
                  bitrateMode: 'auto',
                })
              }
              className={`min-h-[30px] px-3 rounded-lg text-xs font-semibold cursor-pointer ${
                profile.bitrateMode === 'auto'
                  ? 'bg-[#DC2626] text-white'
                  : 'border border-white/[0.1] text-[#A1A1AA] hover:text-white'
              }`}
            >
              Auto ({bitrateBounds.recommendedMbps} Mbps)
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                commitProfile({
                  ...profile,
                  mode: 'manual',
                  bitrateMode: 'manual',
                })
              }
              className={`min-h-[30px] px-3 rounded-lg text-xs font-semibold cursor-pointer ${
                profile.bitrateMode === 'manual'
                  ? 'bg-[#DC2626] text-white'
                  : 'border border-white/[0.1] text-[#A1A1AA] hover:text-white'
              }`}
            >
              Manual ({profile.manualBitrateMbps} Mbps)
            </button>
          </div>
        </div>

        <input
          type="range"
          aria-label="Bitrate manual Desktop em Mbps"
          min={MIN_MANUAL_BITRATE_MBPS}
          max={MAX_DESKTOP_MANUAL_BITRATE_MBPS}
          step={1}
          disabled={disabled}
          value={
            profile.bitrateMode === 'manual'
              ? profile.manualBitrateMbps
              : bitrateBounds.recommendedMbps
          }
          onChange={(e) =>
            commitProfile({
              ...profile,
              mode: 'manual',
              bitrateMode: 'manual',
              manualBitrateMbps: Number(e.target.value),
            })
          }
          className="w-full accent-[#DC2626] cursor-pointer disabled:opacity-50"
        />
        <div className="flex items-center justify-between text-[10px] font-mono-tabular text-[#71717A]">
          <span>{MIN_MANUAL_BITRATE_MBPS} Mbps</span>
          <span>Rec: {bitrateBounds.recommendedMbps} Mbps</span>
          <span>{MAX_DESKTOP_MANUAL_BITRATE_MBPS} Mbps</span>
        </div>
      </div>

      {/* Codec Selection (Verified Only) & Capture Engine + HW Acceleration */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Codec */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#E4E4E7]">
              Codec de Vídeo (Verificados)
            </span>
            {isLive && (
              <span className="text-[10px] text-[#A1A1AA]">
                Aplicado na próxima sessão/reconexão
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
            {codecOptions.map((c) => {
              const selected = profile.preferredCodec === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  disabled={disabled || !c.available}
                  title={c.unavailableReason || c.note}
                  onClick={() => handleCodecChange(c.id)}
                  className={`rounded-xl border px-2.5 py-2 text-left transition-colors ${
                    selected
                      ? 'border-[#DC2626] bg-[#24090F] text-white cursor-pointer'
                      : c.available
                        ? 'border-white/[0.08] bg-[#070506] text-[#D4D4D8] hover:border-white/[0.2] cursor-pointer'
                        : 'border-white/[0.05] bg-[#060506] text-[#52525B] cursor-not-allowed opacity-60'
                  }`}
                >
                  <div className="text-xs font-semibold truncate">{c.label}</div>
                  <div className="text-[10px] text-[#A1A1AA] truncate">
                    {c.available
                      ? c.hardwareAccelerated
                        ? 'HW GPU'
                        : 'Software'
                      : 'Indisponível'}
                  </div>
                </button>
              );
            })}
          </div>
          {activeCodecMeta && (
            <p className="text-[11px] text-[#A1A1AA] leading-relaxed">
              {activeCodecMeta.note}
            </p>
          )}
        </div>

        {/* Capture Engine & Hardware Acceleration */}
        <div className="space-y-3">
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-[#E4E4E7] block">
              Motor de Captura Windows
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={disabled}
                onClick={() => void handleCaptureEngineChange('wgc')}
                className={`rounded-xl border px-3 py-2 text-left text-xs cursor-pointer transition-colors ${
                  profile.captureEngine === 'wgc'
                    ? 'border-[#DC2626] bg-[#24090F] text-white'
                    : 'border-white/[0.08] bg-[#070506] text-[#D4D4D8] hover:border-white/[0.2]'
                }`}
              >
                <div className="font-semibold">WGC + D3D11</div>
                <div className="text-[10px] text-[#A1A1AA]">
                  Recomendado (Win 10/11)
                </div>
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => void handleCaptureEngineChange('dxgi')}
                className={`rounded-xl border px-3 py-2 text-left text-xs cursor-pointer transition-colors ${
                  profile.captureEngine === 'dxgi'
                    ? 'border-[#DC2626] bg-[#24090F] text-white'
                    : 'border-white/[0.08] bg-[#070506] text-[#D4D4D8] hover:border-white/[0.2]'
                }`}
              >
                <div className="font-semibold">DXGI Fallback</div>
                <div className="text-[10px] text-[#A1A1AA]">
                  Alternativa clássica
                </div>
              </button>
            </div>
            {(captureNotice || telemetry?.captureEngine.requiresRestart) && (
              <p className="text-[11px] text-amber-300/90 leading-relaxed">
                {captureNotice ||
                  `Reinicie o aplicativo para ativar o motor ${telemetry?.captureEngine.configured.toUpperCase()}.`}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-[#E4E4E7] block">
              Aceleração por Hardware (Fallback CPU automático)
            </span>
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#070506] border border-white/[0.08]">
              {(
                [
                  { id: 'auto', label: 'Automática' },
                  { id: 'enabled', label: 'GPU HW' },
                  { id: 'disabled', label: 'CPU (SW)' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => handleHardwareChange(item.id)}
                  className={`min-h-[34px] px-2 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                    hwMode === item.id
                      ? 'bg-[#DC2626] text-white'
                      : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.05]'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
