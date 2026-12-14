import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Cpu,
  Gauge,
  Monitor,
  RefreshCw,
  RotateCcw,
  Sliders,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  buildRecommendedDesktopProfile,
  evaluateDesktopCodecOptions,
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
  type DesktopCaptureEngine,
  type DesktopCodecPreference,
  type DesktopGpuPreference,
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
  const [gpuNotice, setGpuNotice] = useState<string | null>(null);
  const [gpuNeedsRestart, setGpuNeedsRestart] = useState(false);
  const [relaunchingApp, setRelaunchingApp] = useState(false);
  const [refreshingTelemetry, setRefreshingTelemetry] = useState(false);
  const [nativeEngineStatus, setNativeEngineStatus] = useState<{
    enabled: boolean;
    running: boolean;
    audioMode: string;
    tlsBackend: string;
    opusEnabled: boolean;
    libdatachannelVersion: string;
    preferredCaptureApi: 'dxgi' | 'wgc-window';
    probe: {
      supported: boolean;
      available: boolean;
      binaryPath: string;
      reason: string;
      tlsBackend?: string;
      opusEnabled?: boolean;
    };
  } | null>(null);
  const [nativeEngineBusy, setNativeEngineBusy] = useState(false);
  const [nativeEngineNotice, setNativeEngineNotice] = useState<string | null>(null);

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
          preferredCaptureApi: status.preferredCaptureApi === 'wgc-window' ? 'wgc-window' : 'dxgi',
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
  }, [supported, externalTelemetry, refreshTelemetry, refreshNativeEngineStatus]);

  const handleToggleExperimentalNativeEngine = useCallback(
    async (nextEnabled: boolean, preferredCaptureApi?: 'dxgi' | 'wgc-window') => {
      if (!bridge?.setExperimentalNativeEngineEnabled || nativeEngineBusy) return;
      setNativeEngineBusy(true);
      setNativeEngineNotice(null);
      try {
        const res = await bridge.setExperimentalNativeEngineEnabled({
          enabled: nextEnabled,
          preferredCaptureApi: preferredCaptureApi ?? nativeEngineStatus?.preferredCaptureApi ?? 'dxgi',
        });
        if (res?.ok) {
          setNativeEngineStatus((prev) => ({
            enabled: Boolean(res.enabled),
            running: Boolean(res.running),
            audioMode: res.audioMode || res.probe?.audioMode || prev?.audioMode || 'native-opus-wasapi',
            tlsBackend: res.tlsBackend || res.probe?.tlsBackend || prev?.tlsBackend || 'openssl',
            opusEnabled:
              res.opusEnabled !== undefined
                ? Boolean(res.opusEnabled)
                : res.probe?.opusEnabled !== undefined
                  ? Boolean(res.probe.opusEnabled)
                  : (prev?.opusEnabled ?? true),
            libdatachannelVersion:
              res.libdatachannelVersion ||
              res.probe?.libdatachannelVersion ||
              prev?.libdatachannelVersion ||
              '0.24.7',
            preferredCaptureApi: res.preferredCaptureApi === 'wgc-window' ? 'wgc-window' : 'dxgi',
            probe: res.probe,
          }));
          setNativeEngineNotice(
            res.enabled
              ? res.probe.available
                ? 'BLACK ENGINE NATIVE habilitado por opção. Na próxima transmissão Desktop o motor nativo assumirá captura D3D11 + H.264 HW + WebRTC com áudio WASAPI Opus sincronizado e fallback automático para Chromium/WebRTC.'
                : 'Preferência salva, mas black_engine_webrtc.exe ainda não foi compilado nesta máquina. O app usará Chromium/WebRTC automaticamente.'
              : 'Revertido imediatamente para o motor padrão Chromium/WebRTC (zero processo nativo em execução).',
          );
        }
      } catch {
        setNativeEngineNotice('Não foi possível atualizar o motor nativo; Chromium/WebRTC permanece ativo.');
      } finally {
        setNativeEngineBusy(false);
      }
    },
    [bridge, nativeEngineBusy, nativeEngineStatus?.preferredCaptureApi],
  );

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
        activeGpuPreference,
      );
      commitProfile(recommended);
      onChangeHardwareMode?.(activeGpuPreference === 'cpu' ? 'disabled' : 'auto');
      return;
    }
    commitProfile({ ...profile, mode: 'manual' });
  };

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
            'Preferência de GPU salva no Electron. Reinicie o BLACK STREAM para trocar o adaptador gráfico D3D11/WebRTC.',
          );
        } else {
          setGpuNotice(
            nextPref === 'cpu'
              ? 'Modo CPU/software ativo para codificação.'
              : 'Preferência de GPU aplicada e sincronizada com o motor de transmissão.',
          );
        }
        if (externalTelemetry === undefined) {
          void refreshTelemetry();
        }
      } catch {
        setGpuNotice('Preferência salva localmente; reinicie o app se desejar trocar a GPU física.');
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
    const nextGpuPref: DesktopGpuPreference =
      nextHw === 'disabled'
        ? 'cpu'
        : activeGpuPreference === 'cpu'
          ? 'auto'
          : activeGpuPreference;
    commitProfile({
      ...profile,
      hardwareAcceleration: nextHw,
      gpuPreference: nextGpuPref,
    });
    onChangeHardwareMode?.(nextHw);
    if (bridge?.setDesktopGpuPreference && nextGpuPref !== activeGpuPreference) {
      void bridge.setDesktopGpuPreference(nextGpuPref).then((res) => {
        if (res?.requiresRestart) setGpuNeedsRestart(true);
      }).catch(() => {});
    }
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

      {/* GPU Selection & Multi-GPU Hardware Inventory (Windows Desktop Exclusive) */}
      <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="text-xs font-semibold text-white">
              Seleção de GPU para Codificação (NVIDIA NVENC / AMD AMF / Intel Quick Sync)
            </span>
            <p className="text-[11px] text-[#A1A1AA]">
              Prioriza automaticamente a GPU dedicada compatível sem forçar hardware incompatível e preserva PCs com GPU integrada.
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

        {nativeEngineStatus?.enabled && (
          <p className="text-[11px] text-[#A1A1AA] leading-relaxed">
            No <strong className="text-[#E4E4E7]">BLACK ENGINE NATIVE</strong>, a captura de tela via DXGI utiliza a GPU conectada ao monitor e a codificação H.264 exige hardware GPU. Selecionar <strong className="text-[#E4E4E7]">CPU (SW)</strong> usa automaticamente o motor convencional (Chromium/WebRTC).
          </p>
        )}

        {(gpuNeedsRestart ||
          gpuSelectionState?.requiresRestart ||
          gpuSelectionState?.gpuMismatchDetected ||
          gpuNotice) && (
          <div className="rounded-lg border border-amber-500/35 bg-amber-950/25 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-200">
            <span className="leading-relaxed">
              {gpuSelectionState?.gpuMismatchDetected
                ? `GPU selecionada (${gpuSelectionState.selectedGpuName}) difere da GPU ativa no Electron (${gpuSelectionState.activeElectronGpuName}). Reinicie o aplicativo para ativar o encoder na GPU selecionada.`
                : gpuNotice ||
                  'Reinicie o BLACK STREAM para que o Electron/D3D11 aplique a nova GPU selecionada.'}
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
              GPUs detectadas no computador ({detectedGpuAdapters.filter((a) => a.kind !== 'software').length || detectedGpuAdapters.length})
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
                  const decList = [
                    gpu.decodeCapabilities.h264 ? 'H.264' : null,
                    gpu.decodeCapabilities.hevc ? 'HEVC' : null,
                    gpu.decodeCapabilities.av1 ? 'AV1' : null,
                    gpu.decodeCapabilities.vp9 ? 'VP9' : null,
                  ].filter(Boolean);
                  const isCaptureGpu = gpuSelectionState?.captureGpuId === gpu.id;
                  const isRecommended = gpuSelectionState?.recommendedGpuId === gpu.id;
                  return (
                    <div
                      key={gpu.id}
                      className="rounded-lg border border-white/[0.08] bg-[#0B080A] p-2.5 space-y-1 text-[11px]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="font-semibold text-white truncate">
                          {gpu.name}
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[9px] font-semibold uppercase ${
                              gpu.kind === 'dedicated'
                                ? 'bg-red-500/20 text-[#FCA5A5] border border-red-500/30'
                                : 'bg-white/[0.07] text-[#D4D4D8] border border-white/[0.1]'
                            }`}
                          >
                            {gpu.kind === 'dedicated' ? 'Dedicada' : 'Integrada'}
                          </span>
                          {gpu.activeInElectron && (
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-400/30">
                              Ativa no App
                            </span>
                          )}
                          {isCaptureGpu && (
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-sky-500/15 text-sky-300 border border-sky-400/30">
                              Captura
                            </span>
                          )}
                          {isRecommended && (
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-white/[0.08] text-white">
                              Recomendada
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="text-[10px] font-mono-tabular text-[#A1A1AA] flex flex-wrap gap-x-2 gap-y-0.5">
                        <span>{gpu.encoderFamily}</span>
                        {typeof gpu.vramMb === 'number' && gpu.vramMb > 0 && (
                          <span>· {gpu.vramMb >= 1024 ? `${(gpu.vramMb / 1024).toFixed(gpu.vramMb % 1024 === 0 ? 0 : 1)} GB VRAM` : `${gpu.vramMb} MB VRAM`}</span>
                        )}
                        {gpu.d3d11FeatureLevel && <span>· D3D11 {gpu.d3d11FeatureLevel}</span>}
                        {gpu.vramUsageMb !== null && gpu.vramBudgetMb !== null && gpu.vramBudgetMb > 0 && (
                          <span>· Uso VRAM: {gpu.vramUsageMb}/{gpu.vramBudgetMb} MB</span>
                        )}
                      </div>
                      <div className="text-[10px] text-[#A1A1AA] space-y-0.5">
                        <div>
                          <span className="text-[#71717A]">Encode HW: </span>
                          {gpu.encodeCapabilities.supported && encList.length > 0 ? (
                            <span className="text-[#E4E4E7] font-mono-tabular">
                              {encList.join(' / ')}
                              {gpu.encodeCapabilities.verifiedByMft ? ' (MFT verificado)' : ''}
                            </span>
                          ) : (
                            <span className="text-amber-300">
                              {gpu.encodeCapabilities.incompatibleReason || 'Indisponível (CPU fallback)'}
                            </span>
                          )}
                        </div>
                        <div>
                          <span className="text-[#71717A]">Decode HW: </span>
                          <span className="text-[#D4D4D8] font-mono-tabular">
                            {decList.length > 0 ? decList.join(' / ') : 'Indisponível'}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        )}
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
      <div className="rounded-xl border border-white/[0.08] bg-[#090608] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/[0.06]">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-white">
              Opções do Motor Convencional (Chromium / WebRTC)
            </span>
            <span
              className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                nativeEngineStatus?.enabled
                  ? 'bg-amber-500/15 border-amber-400/30 text-amber-300'
                  : 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
              }`}
            >
              {nativeEngineStatus?.enabled
                ? 'Em standby (Nativo ativo)'
                : 'Motor ativo'}
            </span>
          </div>
          {nativeEngineStatus?.enabled && (
            <span className="text-[11px] text-[#A1A1AA]">
              Resolução, FPS e Bitrate acima valem para ambos os motores.
            </span>
          )}
        </div>

        {nativeEngineStatus?.enabled && (
          <p className="text-[11px] text-amber-200/90 leading-relaxed">
            Enquanto o <strong>BLACK ENGINE NATIVE</strong> estiver ativado, o vídeo usa H.264 por hardware (MFT) + áudio Opus 48 kHz com captura DXGI/WGC nativa. As opções abaixo (HEVC/VP9/AV1, captura Chromium e modo CPU) são aplicadas ao motor convencional ou em caso de fallback automático.
          </p>
        )}

      <div className={`grid grid-cols-1 lg:grid-cols-2 gap-4 ${nativeEngineStatus?.enabled ? 'opacity-75' : ''}`}>
        {/* Codec */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#E4E4E7]">
              Codec de Vídeo (Motor Convencional)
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
              Motor de Captura Chromium (Windows)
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
              Aceleração por Hardware (Fallback CPU no Convencional)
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
      </div>

      {/* Experimental Opt-In BLACK ENGINE NATIVE (libdatachannel H.264 — OFF by default) */}
      {bridge?.getExperimentalNativeEngineStatus && (
        <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-white">
                  BLACK ENGINE NATIVE (Experimental — libdatachannel H.264)
                </span>
                <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-400/30 text-amber-300">
                  Opt-in · Desligado por padrão
                </span>
                {nativeEngineStatus && (
                  <span
                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                      nativeEngineStatus.probe.available
                        ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-300'
                        : 'bg-white/[0.06] border-white/[0.12] text-[#A1A1AA]'
                    }`}
                  >
                    {nativeEngineStatus.probe.available
                      ? `Binário pronto (libdatachannel ${nativeEngineStatus.libdatachannelVersion} · ${
                          nativeEngineStatus.tlsBackend === 'mbedtls' ? 'MbedTLS' : 'OpenSSL'
                        })`
                      : 'Binário não compilado'}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#A1A1AA] leading-relaxed">
                Captura D3D11 (DXGI/WGC) + encoder H.264 por hardware + WebRTC nativo fora do Electron, integrado à transmissão real do Desktop. Zero impacto quando desligado ou ocioso; reversão imediata e fallback automático para Chromium/WebRTC.
              </p>
              <p className="text-[10px] text-emerald-300/90">
                {nativeEngineStatus?.opusEnabled === false
                  ? 'Áudio Opus desabilitado no build atual (modo somente vídeo H.264; módulos WASAPI preservados).'
                  : 'Áudio sincronizado na mesma sessão WebRTC: captura WASAPI por aplicativo/mixer preservada + encoder Opus nativo (48 kHz estéreo).'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={disabled || isLive || nativeEngineBusy}
                onClick={() =>
                  void handleToggleExperimentalNativeEngine(!nativeEngineStatus?.enabled)
                }
                className={`min-h-[32px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                  nativeEngineStatus?.enabled
                    ? 'bg-[#DC2626] hover:bg-[#EF4444] text-white'
                    : 'border border-white/[0.14] bg-[#140E10] hover:bg-white/[0.08] text-[#E4E4E7]'
                }`}
              >
                {nativeEngineStatus?.enabled ? 'Ativado (Experimental)' : 'Ativar Experimental'}
              </button>

              {nativeEngineStatus?.enabled && (
                <button
                  type="button"
                  disabled={nativeEngineBusy}
                  onClick={() => void handleToggleExperimentalNativeEngine(false)}
                  className="min-h-[32px] px-2.5 rounded-lg border border-white/[0.12] bg-[#0B080A] hover:bg-white/[0.08] text-[11px] font-medium text-[#E4E4E7] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reverter para Chromium/WebRTC
                </button>
              )}
            </div>
          </div>

          {nativeEngineStatus?.enabled && (
            <div className="pt-2 border-t border-white/[0.06] space-y-1 text-[11px] text-[#A1A1AA]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-[#E4E4E7]">Captura nativa automática por fonte:</span>
                <span className="px-2 py-0.5 rounded bg-white/[0.05] border border-white/[0.08] text-[#D4D4D8]">
                  Tela / Monitor → DXGI Desktop Duplication
                </span>
                <span className="px-2 py-0.5 rounded bg-white/[0.05] border border-white/[0.08] text-[#D4D4D8]">
                  Janela específica → WGC Janela exclusiva
                </span>
              </div>
              <p className="text-[10px] text-[#71717A] leading-relaxed">
                O motor nativo escolhe automaticamente DXGI ao compartilhar um monitor inteiro e WGC ao compartilhar uma janela específica (sem fallback silencioso de janela para tela inteira). Codec fixo: H.264 HW (GPU) + Opus 48 kHz (CBR).
              </p>
            </div>
          )}

          {nativeEngineNotice && (
            <p className="text-[11px] text-[#D4D4D8] leading-relaxed">{nativeEngineNotice}</p>
          )}
        </div>
      )}
    </section>
  );
}
