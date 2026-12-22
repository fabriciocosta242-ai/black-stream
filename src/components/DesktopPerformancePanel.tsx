import {nativeBaseMbps} from '../lib/desktopNativeRate';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Cpu,
  Gauge,
  Monitor,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import {
  evaluateDesktopFpsOptions,
  evaluateDesktopGpuOptions,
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
  type DesktopGpuPreference,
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
  const [gpuNotice, setGpuNotice] = useState<string | null>(null);
  const [gpuNeedsRestart, setGpuNeedsRestart] = useState(false);
  const [relaunchingApp, setRelaunchingApp] = useState(false);
  const [refreshingTelemetry, setRefreshingTelemetry] = useState(false);
  const [enablingNative, setEnablingNative] = useState(false);
  const [nativeEnableError, setNativeEnableError] = useState(false);
  const [nativeEngineStatus, setNativeEngineStatus] = useState<{
    enabled: boolean;
    running: boolean;
    audioMode: string;
    tlsBackend: string;
    opusEnabled: boolean;
    libdatachannelVersion: string;
    probe: {
      supported: boolean;
      available: boolean;
      binaryPath: string;
      reason: string;
      tlsBackend?: string;
      opusEnabled?: boolean;
    };
  } | null>(null);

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

  const refreshNativeEngineStatus = useCallback(async () => {
    if (!supported || !bridge?.getExperimentalNativeEngineStatus) return;
    try {
      const status = await bridge.getExperimentalNativeEngineStatus();
      if (status?.ok) {
        setNativeEngineStatus({
          enabled: Boolean(status.enabled),
          running: Boolean(status.running),
          audioMode: status.audioMode || status.probe?.audioMode || 'native-opus-wasapi',
          tlsBackend: status.tlsBackend || status.probe?.tlsBackend || 'openssl',
          opusEnabled:
            status.opusEnabled !== undefined
              ? Boolean(status.opusEnabled)
              : status.probe?.opusEnabled !== false,
          libdatachannelVersion:
            status.libdatachannelVersion || status.probe?.libdatachannelVersion || '0.24.7',
          probe: status.probe,
        });
      }
    } catch {
      // Ignore transient IPC read errors; fallback engine remains Chromium/WebRTC
    }
  }, [supported, bridge]);

  useEffect(() => {
    if (!supported) return;
    if (externalTelemetry === undefined) {
      void refreshTelemetry();
    }
    void refreshNativeEngineStatus();
    const disposeNativeEvents = bridge?.onExperimentalNativeEngineEvent?.((event) => {
      // ICE candidates, stats and SDP messages do not change the engine status.
      if (['status', 'started', 'stopped', 'exit', 'error'].includes(String(event?.type)))
        void refreshNativeEngineStatus();
    });
    return () => {
      disposeNativeEvents?.();
    };
  }, [
    supported,
    externalTelemetry,
    isLive,
    bridge,
    refreshTelemetry,
    refreshNativeEngineStatus,
  ]);

  const commitProfile = useCallback(
    (next: DesktopPerformanceProfile) => {
      const saved = saveDesktopPerformanceProfile(next);
      setInternalProfile(saved);
      onChangeProfile?.(saved);
    },
    [onChangeProfile],
  );

  const resolutionOptions = useMemo(
    () => evaluateDesktopResolutionOptions(hwCapabilities, telemetry, hwMode),
    [hwCapabilities, telemetry, hwMode],
  );

  const fpsOptions = useMemo(
    () => evaluateDesktopFpsOptions(hwCapabilities, telemetry, hwMode),
    [hwCapabilities, telemetry, hwMode],
  );

  const gpuOptions = useMemo(
    () => evaluateDesktopGpuOptions(telemetry),
    [telemetry],
  );

  const activeGpuPreference: DesktopGpuPreference =
    profile.gpuPreference ?? (hwMode === 'disabled' ? 'cpu' : 'auto');
  const activeGpuOptionMeta = gpuOptions.find((g) => g.id === activeGpuPreference);
  const detectedGpuAdapters = telemetry?.gpu?.adapters ?? [];
  const gpuSelectionState = telemetry?.gpu?.selection ?? null;

  const bitrateBounds = useMemo(
    () => ({...getDesktopBitrateBounds(profile.quality, profile.fps),
      recommendedMbps:nativeBaseMbps(profile.quality,profile.fps)}),
    [profile.quality, profile.fps],
  );

  const activeResolutionMeta = resolutionOptions.find(
    (r) => r.quality === profile.quality,
  );
  const activeFpsMeta = fpsOptions.find((f) => f.fps === profile.fps);

  const handleGpuPreferenceChange = async (nextPref: DesktopGpuPreference) => {
    const nextHwMode: HardwareAccelerationMode =
      nextPref === 'cpu'
        ? 'disabled'
        : nextPref === 'auto'
          ? 'auto'
          : 'enabled';
    commitProfile({
      ...profile,
      gpuPreference: nextPref,
      hardwareAcceleration: nextHwMode,
    });
    onChangeHardwareMode?.(nextHwMode);

    if (bridge?.setDesktopGpuPreference) {
      try {
        const res = await bridge.setDesktopGpuPreference(nextPref);
        const restartNeeded = Boolean(res?.requiresRestart);
        setGpuNeedsRestart(restartNeeded);
        if (restartNeeded) {
          setGpuNotice(
            'Preferência de GPU salva. Reinicie o BLACK STREAM para trocar o adaptador gráfico.',
          );
        } else {
          setGpuNotice(
            nextPref === 'cpu'
              ? 'Modo CPU (software) ativo — fallback automático para Chromium/WebRTC.'
              : 'Preferência de GPU aplicada ao motor oficial de transmissão.',
          );
        }
        if (externalTelemetry === undefined) {
          void refreshTelemetry();
        }
      } catch {
        setGpuNotice('Preferência salva localmente; reinicie o app para trocar a GPU física.');
      }
    }
  };

  const handleRelaunchForGpu = async () => {
    if (!bridge?.relaunchDesktopApp || relaunchingApp) return;
    setRelaunchingApp(true);
    try {
      await bridge.relaunchDesktopApp();
    } catch {
      setRelaunchingApp(false);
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

  // STRICT WEB ISOLATION: NEVER render Desktop hardware/engine panel on Web or non-Windows.
  if (!supported) {
    return null;
  }

  const cpuFallbackForced = activeGpuPreference === 'cpu' || hwMode === 'disabled';
  const nativeConfirmedRunning = Boolean(
    !cpuFallbackForced && nativeEngineStatus?.running,
  );
  const nativeConfirmedReady = Boolean(
    !cpuFallbackForced &&
      nativeEngineStatus &&
      nativeEngineStatus.enabled &&
      nativeEngineStatus.probe.available,
  );

  const officialEngineLabel = cpuFallbackForced
    ? 'Chromium/WebRTC (Fallback CPU)'
    : nativeConfirmedRunning
      ? 'BLACK ENGINE NATIVE (Ativo)'
      : nativeConfirmedReady
        ? 'BLACK ENGINE NATIVE (Oficial · Pronto)'
        : nativeEngineStatus === null
          ? 'Verificando BLACK ENGINE NATIVE...'
          : 'Chromium/WebRTC (Fallback Automático)';

  const officialEngineDetail = cpuFallbackForced
    ? 'Modo CPU (software) selecionado — usando Chromium/WebRTC.'
    : nativeConfirmedRunning || nativeConfirmedReady
      ? `DXGI/WGC + H.264 HW + Opus WASAPI (libdatachannel ${nativeEngineStatus?.libdatachannelVersion || '0.24.7'})`
      : nativeEngineStatus === null
        ? 'Aguardando confirmação real do binário nativo (com fallback automático para Chromium/WebRTC).'
        : !nativeEngineStatus.probe.available
          ? `Binário nativo indisponível (${nativeEngineStatus.probe.reason || 'não compilado'}) — fallback automático Chromium/WebRTC.`
          : !nativeEngineStatus.enabled
            ? 'Motor nativo desativado na configuração local.'
            : 'Fallback automático ativo mantendo vídeo e áudio compatíveis.';

  const monitorPrimarySummary = telemetry
    ? `${telemetry.displays.maxWidth}×${telemetry.displays.maxHeight} · ${telemetry.displays.maxRefreshRateHz} Hz`
    : 'Lendo monitor...';

  return (
    <section
      aria-label="Informações do Computador e Motor Oficial Desktop"
      className={`rounded-2xl border border-red-500/20 bg-[#0B080A] ${
        compact ? 'p-4 space-y-3' : 'p-5 sm:p-6 space-y-5'
      }`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.08] pb-3.5">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-red-600/15 border border-red-500/35 flex items-center justify-center shrink-0 mt-0.5">
            <Zap className="w-4 h-4 text-[#EF4444]" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-semibold text-white">
                {compact
                  ? 'Seu computador'
                  : 'Computador e Qualidade de Transmissão (Desktop)'}
              </h2>
              <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-md bg-red-500/15 border border-red-500/30 text-[#FCA5A5]">
                BLACK ENGINE NATIVE
              </span>
            </div>
            <p className="text-xs text-[#A1A1AA] mt-0.5">
              {compact
                ? 'A transmissão verifica o vídeo antes de iniciar.'
                : 'Configuração única de qualidade, bitrate, GPU e diagnóstico real do seu computador.'}
            </p>
          </div>
        </div>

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

      {/* Computer Info Card: Monitor (Resolution + Hz), GPU & Official Engine */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
        <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-3 space-y-1">
          <span className="flex items-center gap-1.5 text-[11px] text-[#71717A]">
            <Monitor className="w-3.5 h-3.5 text-[#EF4444]" />
            Monitor Detectado (Resolução e Hz)
          </span>
          <p className="font-semibold text-white font-mono-tabular">
            {monitorPrimarySummary}
          </p>
          <p className="text-[11px] text-[#A1A1AA]">
            {telemetry
              ? `${telemetry.displays.count} tela(s) · taxa real do monitor`
              : 'Detectando resolução e taxa de atualização'}
          </p>
        </div>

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
            <ShieldCheck className="w-3.5 h-3.5 text-[#EF4444]" />
            Motor de Transmissão
          </span>
          <p className="font-semibold text-white truncate">
            {officialEngineLabel}
          </p>
          <p className="text-[11px] text-[#A1A1AA] line-clamp-2 leading-snug">
            {officialEngineDetail}
          </p>
          {!isLive && !cpuFallbackForced && nativeEngineStatus?.enabled === false &&
            nativeEngineStatus.probe.available && bridge?.setExperimentalNativeEngineEnabled && (
            <>
              <button
                type="button"
                disabled={disabled || enablingNative}
                onClick={async () => {
                  setEnablingNative(true);
                  setNativeEnableError(false);
                  try {
                    const result = await bridge.setExperimentalNativeEngineEnabled?.({ enabled: true });
                    if (!result?.ok || !result.enabled) setNativeEnableError(true);
                    await refreshNativeEngineStatus();
                  } catch {
                    setNativeEnableError(true);
                  } finally {
                    setEnablingNative(false);
                  }
                }}
                className="mt-1 rounded-md border border-red-500/40 px-2 py-1 text-xs text-[#FCA5A5] disabled:opacity-50"
              >
                {enablingNative ? 'Ativando...' : 'Ativar motor nativo'}
              </button>
              {nativeEnableError && <p className="text-xs text-[#FCA5A5]">Não foi possível ativar. Tente novamente.</p>}
            </>
          )}
        </div>
      </div>

      {/* Compact mode (BroadcastView) stops here so Resolution/FPS/Bitrate are NEVER duplicated! */}
      {!compact && (
        <>
          {/* Single Main Quality Setting: Resolution + FPS */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#E4E4E7]">
                  Resolução Principal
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
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#E4E4E7]">
                  FPS Principal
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
            </div>
          </div>

          {/* Bitrate Control (Auto vs Manual up to 80 Mbps) */}
          <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-xs font-semibold text-white">
                  Bitrate da Transmissão (até {MAX_DESKTOP_MANUAL_BITRATE_MBPS} Mbps)
                </span>
                <p className="text-[11px] text-[#A1A1AA]">
                  Base do motor nativo para {profile.quality === '2160p' ? '4K' : profile.quality} @ {profile.fps} FPS:{' '}
                  <span className="text-white font-mono-tabular">{bitrateBounds.recommendedMbps} Mbps</span>{' '}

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

          <details>
            <summary className="cursor-pointer text-sm text-zinc-400">
              {activeGpuPreference === 'auto' ? 'GPU automática' : 'GPU personalizada'} · Opções avançadas
            </summary>
          <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Gauge className="w-3.5 h-3.5 text-[#EF4444]" />
                  Aceleração por Hardware e GPU (NVIDIA NVENC / AMD AMF / Intel Quick Sync)
                </span>
                <p className="text-[11px] text-[#A1A1AA] mt-0.5">
                  O BLACK ENGINE NATIVE escolhe automaticamente DXGI (tela) ou WGC (janela) com aceleração por GPU e fallback automático para Chromium/WebRTC se necessário.
                </p>
              </div>
              {gpuSelectionState?.hasHybridMultiGpu && (
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/30 text-emerald-300">
                  Sistema Híbrido (iGPU + Dedicada)
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {gpuOptions.map((opt) => {
                const selected = activeGpuPreference === opt.id;
                const isDisabled = disabled || (!opt.available && opt.id !== 'auto' && opt.id !== 'cpu');
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isDisabled}
                    title={opt.unavailableReason || opt.warning || opt.subtitle}
                    onClick={() => void handleGpuPreferenceChange(opt.id)}
                    className={`rounded-xl border p-2.5 text-left transition-colors ${
                      selected
                        ? 'border-[#DC2626] bg-[#24090F] text-white cursor-pointer'
                        : !isDisabled
                          ? 'border-white/[0.08] bg-[#0B080A] text-[#D4D4D8] hover:border-white/[0.2] cursor-pointer'
                          : 'border-white/[0.05] bg-[#060506] text-[#52525B] cursor-not-allowed opacity-60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-xs font-semibold truncate">{opt.label}</span>
                      {opt.recommended && (
                        <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-red-500/20 text-[#FCA5A5] shrink-0">
                          Rec.
                        </span>
                      )}
                    </div>
                    <p className="text-[10px] text-[#A1A1AA] mt-1 line-clamp-2 leading-snug">
                      {opt.unavailableReason || opt.subtitle}
                    </p>
                  </button>
                );
              })}
            </div>

            {activeGpuOptionMeta?.warning && (
              <p className="text-[11px] text-amber-300/90 flex items-start gap-1.5 leading-relaxed">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{activeGpuOptionMeta.warning}</span>
              </p>
            )}

            {(gpuNeedsRestart ||
              gpuSelectionState?.requiresRestart ||
              gpuSelectionState?.gpuMismatchDetected ||
              gpuNotice) && (
              <div className="rounded-lg border border-amber-500/35 bg-amber-950/25 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-200">
                <span className="leading-relaxed">
                  {gpuSelectionState?.gpuMismatchDetected
                    ? `GPU selecionada (${gpuSelectionState.selectedGpuName}) difere da GPU ativa (${gpuSelectionState.activeElectronGpuName}). Reinicie o aplicativo para aplicar.`
                    : gpuNotice ||
                      'Reinicie o BLACK STREAM para aplicar a nova GPU selecionada.'}
                </span>
                {(gpuNeedsRestart ||
                  gpuSelectionState?.requiresRestart ||
                  gpuSelectionState?.gpuMismatchDetected) &&
                  bridge?.relaunchDesktopApp && (
                    <button
                      type="button"
                      disabled={relaunchingApp || isLive}
                      title={
                        isLive
                          ? 'Encerre a transmissão antes de reiniciar o aplicativo'
                          : 'Reiniciar BLACK STREAM para aplicar a seleção de GPU'
                      }
                      onClick={() => void handleRelaunchForGpu()}
                      className="min-h-[30px] px-2.5 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-white text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" />
                      {relaunchingApp ? 'Reiniciando...' : 'Reiniciar para aplicar GPU'}
                    </button>
                  )}
              </div>
            )}

            {detectedGpuAdapters.length > 0 && (
              <div className="space-y-1.5 pt-1 border-t border-white/[0.06]">
                <span className="text-[11px] font-medium text-[#A1A1AA] block">
                  GPUs detectadas ({detectedGpuAdapters.filter((a) => a.kind !== 'software').length || detectedGpuAdapters.length})
                </span>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {detectedGpuAdapters
                    .filter((a) => a.kind !== 'software')
                    .map((gpu) => {
                      const encList = [
                        gpu.encodeCapabilities.h264 ? 'H.264' : null,
                        gpu.encodeCapabilities.hevc ? 'HEVC' : null,
                        gpu.encodeCapabilities.av1 ? 'AV1' : null,
                        gpu.encodeCapabilities.vp9 ? 'VP9' : null,
                      ].filter(Boolean);
                      return (
                        <div
                          key={gpu.id}
                          className="rounded-lg border border-white/[0.08] bg-[#0B080A] p-2.5 space-y-1 text-[11px]"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span className="font-semibold text-white truncate">
                              {gpu.name}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase ${
                                gpu.kind === 'dedicated'
                                  ? 'bg-red-500/20 text-[#FCA5A5] border border-red-500/30'
                                  : 'bg-white/[0.07] text-[#D4D4D8] border border-white/[0.1]'
                              }`}
                            >
                              {gpu.kind === 'dedicated' ? 'Dedicada' : 'Integrada'}
                            </span>
                          </div>
                          <div className="text-[10px] font-mono-tabular text-[#A1A1AA] flex flex-wrap gap-x-2 gap-y-0.5">
                            <span>{gpu.encoderFamily}</span>
                            {typeof gpu.vramMb === 'number' && gpu.vramMb > 0 && (
                              <span>
                                ·{' '}
                                {gpu.vramMb >= 1024
                                  ? `${(gpu.vramMb / 1024).toFixed(gpu.vramMb % 1024 === 0 ? 0 : 1)} GB VRAM`
                                  : `${gpu.vramMb} MB VRAM`}
                              </span>
                            )}
                            {encList.length > 0 && <span>· Encode: {encList.join('/')}</span>}
                          </div>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
          </details>
        </>
      )}
    </section>
  );
}
