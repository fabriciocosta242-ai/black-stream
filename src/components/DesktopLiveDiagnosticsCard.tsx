import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Gauge,
  Info,
  Monitor,
  Radio,
  RotateCcw,
} from 'lucide-react';
import { evaluateDesktopLiveComparison } from '../lib/desktopPerformanceEngine';
import type { LiveEncoderDiagnostics } from '../lib/hardwareAcceleration';
import type { DesktopSystemTelemetryPayload } from '../lib/overlayHotkey';
import { getDesktopBridge, getPlatformCapabilities } from '../lib/platform';
import type {
  DesktopCodecPreference,
  DesktopGpuPreference,
  HardwareAccelerationMode,
  StreamFps,
  StreamQuality,
} from '../shared/types';

import type {
  GameCaptureDiagnosis,
  StreamStabilitySummary,
} from '../lib/streamStabilityTracker';

export interface DesktopLiveDiagnosticsCardProps {
  configuredQuality: StreamQuality;
  configuredFps: StreamFps;
  configuredBitrateBps: number;
  configuredCodec: DesktopCodecPreference;
  hardwareMode: HardwareAccelerationMode;
  gpuPreference?: DesktopGpuPreference;
  diagnostics: LiveEncoderDiagnostics | null;
  sysTelemetry: DesktopSystemTelemetryPayload | null;
  connectionStateLabel: string;
  stabilitySummary?: StreamStabilitySummary | null;
  gameCaptureDiagnosis?: GameCaptureDiagnosis | null;
  connectionPathLabel?: string | null;
  signalingConnected?: boolean | null;
  recoveryAttempts?: number | null;
  lastDisconnectReason?: string | null;
}

export function DesktopLiveDiagnosticsCard({
  configuredQuality,
  configuredFps,
  configuredBitrateBps,
  configuredCodec,
  hardwareMode,
  gpuPreference,
  diagnostics,
  sysTelemetry,
  connectionStateLabel,
  stabilitySummary = null,
  gameCaptureDiagnosis = null,
  connectionPathLabel = null,
  signalingConnected = null,
  recoveryAttempts = null,
  lastDisconnectReason = null,
}: DesktopLiveDiagnosticsCardProps) {
  const caps = getPlatformCapabilities();
  const bridge = getDesktopBridge();
  const supported = caps.supportsDesktopPerformanceEngine;
  const [relaunching, setRelaunching] = useState(false);

  const comparison = useMemo(
    () =>
      evaluateDesktopLiveComparison({
        configuredQuality,
        configuredFps,
        configuredBitrateBps,
        configuredCodec,
        hardwareMode,
        gpuPreference,
        diagnostics,
        sysTelemetry,
        connectionStateLabel,
      }),
    [
      configuredQuality,
      configuredFps,
      configuredBitrateBps,
      configuredCodec,
      hardwareMode,
      gpuPreference,
      diagnostics,
      sysTelemetry,
      connectionStateLabel,
    ],
  );

  // STRICT WEB ISOLATION: NEVER render Desktop Live Diagnostics HUD on Web.
  if (!supported) {
    return null;
  }

  const statusTone =
    comparison.overallStatus === 'degraded'
      ? 'border-red-500/40 bg-red-950/35 text-[#FCA5A5]'
      : comparison.overallStatus === 'warning'
        ? 'border-amber-500/40 bg-amber-950/30 text-amber-200'
        : 'border-emerald-500/35 bg-emerald-950/30 text-emerald-300';

  const statusLabel =
    comparison.overallStatus === 'degraded'
      ? 'Atenção: desempenho abaixo do alvo'
      : comparison.overallStatus === 'warning'
        ? 'Aviso de desempenho / limite'
        : 'Desempenho estável no alvo';

  const handleRelaunch = async () => {
    if (!bridge?.relaunchDesktopApp || relaunching) return;
    setRelaunching(true);
    try {
      await bridge.relaunchDesktopApp();
    } catch {
      setRelaunching(false);
    }
  };

  return (
    <section
      aria-label="Diagnóstico em tempo real do Desktop Performance Engine"
      className="rounded-xl border border-red-500/20 bg-[#0B080A] p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-[#EF4444]" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
            Diagnóstico Desktop — Configurado vs Alcançado (GPU e Encoder)
          </h3>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-lg border ${statusTone}`}
        >
          {comparison.overallStatus === 'optimal' ? (
            <CheckCircle2 className="w-3.5 h-3.5" />
          ) : (
            <AlertTriangle className="w-3.5 h-3.5" />
          )}
          {statusLabel}
        </span>
      </div>

      {/* Configured vs Achieved Matrix */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
        <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-3 space-y-1">
          <span className="text-[11px] text-[#71717A] block">
            FPS (Solicitado / Captura / Codificação)
          </span>
          <p className="font-mono-tabular font-semibold text-white">
            {comparison.configuredFps} →{' '}
            {comparison.captureFps !== null ? Math.round(comparison.captureFps) : '—'} →{' '}
            <span
              className={
                (comparison.encodeFps ?? comparison.sentFps) !== null &&
                (comparison.encodeFps ?? comparison.sentFps)! < comparison.configuredFps * 0.8
                  ? 'text-amber-300'
                  : 'text-emerald-300'
              }
            >
              {comparison.encodeFps !== null
                ? `${Math.round(comparison.encodeFps)} FPS`
                : comparison.sentFps !== null
                  ? `${Math.round(comparison.sentFps)} FPS`
                  : '—'}
            </span>
          </p>
          <span className="text-[10px] text-[#A1A1AA] block font-mono-tabular">
            Envio: {comparison.sentFps !== null ? `${Math.round(comparison.sentFps)} FPS` : '—'}
            {comparison.captureIntervalMs !== null
              ? ` · Cap ${comparison.captureIntervalMs.toFixed(1).replace('.', ',')} ms`
              : ''}
            {comparison.encodeTimeMs !== null
              ? ` · Enc ${comparison.encodeTimeMs.toFixed(1).replace('.', ',')} ms`
              : ''}
            {comparison.packetSendDelayMs !== null
              ? ` · Fila ${comparison.packetSendDelayMs.toFixed(1).replace('.', ',')} ms`
              : ''}
            {' · '}Descartados: {comparison.droppedFrames ?? 0}
          </span>
          <span
            data-testid="desktop-diagnostics-bottleneck"
            className={`text-[10px] font-semibold block truncate ${
              comparison.bottleneckCategory === 'none'
                ? 'text-emerald-400'
                : comparison.bottleneckCategory === 'cpu' ||
                    comparison.bottleneckCategory === 'network'
                  ? 'text-[#FCA5A5]'
                  : 'text-amber-300'
            }`}
            title={comparison.bottleneckDetail || comparison.bottleneckLabel}
          >
            Gargalo: {comparison.bottleneckLabel}
          </span>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-3 space-y-1">
          <span className="text-[11px] text-[#71717A] block">Resolução (Capturada → Enviada)</span>
          <p className="font-mono-tabular font-semibold text-white">
            {comparison.capturedResolution} → {comparison.achievedResolution}
          </p>
          <span className="text-[10px] text-[#A1A1AA] block truncate">
            Alvo: {comparison.configuredResolution} · {comparison.captureBackendLabel}
          </span>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-3 space-y-1">
          <span className="text-[11px] text-[#71717A] block">Bitrate (Alvo / Efetivo)</span>
          <p className="font-mono-tabular font-semibold text-white">
            {comparison.configuredBitrateMbps} Mbps →{' '}
            {comparison.effectiveBitrateMbps !== null
              ? `${comparison.effectiveBitrateMbps} Mbps`
              : '—'}
          </p>
          <span className="text-[10px] text-[#A1A1AA] flex items-center gap-1 flex-wrap font-mono-tabular">
            <Radio className="w-3 h-3 text-[#EF4444] shrink-0" />
            {comparison.connectionStateLabel} · RTT:{' '}
            {comparison.rttMs !== null ? `${Math.round(comparison.rttMs)} ms` : '—'}
            {comparison.jitterMs !== null
              ? ` · Jitter: ${comparison.jitterMs.toFixed(1).replace('.', ',')} ms`
              : ''}{' '}
            · Perda:{' '}
            {comparison.packetLossPercent !== null
              ? `${comparison.packetLossPercent.toFixed(1).replace('.', ',')}%`
              : '—'}
            {comparison.keyFramesEncoded !== null
              ? ` · KF: ${comparison.keyFramesEncoded}`
              : ''}
          </span>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-3 space-y-1">
          <span className="text-[11px] text-[#71717A] block">Encoder Efetivamente Utilizado</span>
          <p className="font-mono-tabular font-semibold text-white truncate">
            {comparison.configuredCodec} → {comparison.activeCodec} ·{' '}
            <span
              className={
                comparison.softwareFallbackActive ? 'text-amber-300' : 'text-emerald-300'
              }
            >
              {comparison.encoderModeLabel}
            </span>
          </p>
          <span
            className="text-[10px] text-[#A1A1AA] block truncate font-mono-tabular"
            title={comparison.encoderImplementation}
          >
            {comparison.encoderImplementation}
          </span>
        </div>
      </div>

      {/* Real GPU Selection, Capture GPU, CPU Usage & GPU/VRAM Telemetry */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-[11px]">
        <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-3 py-2 space-y-0.5 min-w-0">
          <span className="text-[#71717A] inline-flex items-center gap-1.5">
            <Gauge className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
            GPU Selecionada ({comparison.gpuPreferenceLabel})
          </span>
          <p
            className="font-mono-tabular font-semibold text-[#E4E4E7] truncate"
            title={comparison.selectedGpuLabel}
          >
            {comparison.selectedGpuLabel}
          </p>
          {comparison.gpuMismatchDetected && (
            <p className="text-[10px] text-amber-300 truncate" title={comparison.activeElectronGpuLabel}>
              Ativa no app: {comparison.activeElectronGpuLabel}
            </p>
          )}
        </div>

        <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-3 py-2 space-y-0.5 min-w-0">
          <span className="text-[#71717A] inline-flex items-center gap-1.5">
            <Monitor className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
            GPU na Captura
          </span>
          <p
            className="font-mono-tabular font-semibold text-[#E4E4E7] truncate"
            title={comparison.captureGpuLabel}
          >
            {comparison.captureGpuLabel}
          </p>
        </div>

        <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-3 py-2 space-y-0.5 min-w-0">
          <span className="text-[#71717A] inline-flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
            Uso de CPU (App / Proc. GPU)
          </span>
          <p className="font-mono-tabular font-semibold text-[#E4E4E7]">
            {comparison.appCpuPercent !== null ? `${comparison.appCpuPercent}%` : '—'} /{' '}
            {comparison.gpuProcessCpuPercent !== null
              ? `${comparison.gpuProcessCpuPercent}%`
              : '—'}
          </p>
        </div>

        <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-3 py-2 space-y-0.5 min-w-0">
          <span className="text-[#71717A] inline-flex items-center gap-1.5">
            <Activity className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
            Uso de GPU / VRAM (Medido)
          </span>
          <p
            className="font-mono-tabular font-semibold text-[#E4E4E7] truncate"
            title={comparison.gpuUsageLabel}
          >
            {comparison.gpuUsageLabel}
          </p>
          <p
            className="text-[10px] text-[#71717A] truncate"
            title={comparison.gpuEngineMetricsLabel}
          >
            Motores 3D/Encode/Copy: {comparison.gpuEngineMetricsLabel}
          </p>
        </div>
      </div>

      {/* Desktop Resource State & Hybrid Multi-GPU Transparency */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px]">
        <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-3 py-2 space-y-0.5 min-w-0">
          <span className="text-[#71717A] block">Estado de Recursos Desktop (Medido)</span>
          <p className="font-mono-tabular font-semibold text-[#E4E4E7] truncate">
            {comparison.resourceStateLabel}
          </p>
          <p className="text-[10px] text-[#71717A] truncate">
            Compositor Electron: {comparison.activeElectronGpuLabel}
            {comparison.crossAdapterCopyLikely ? ' · Cópia entre GPUs ativa' : ''}
          </p>
        </div>

        <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-3 py-2 space-y-0.5 min-w-0">
          <span className="text-[#71717A] block">Nota Multi-GPU / Captura</span>
          <p className="text-[11px] text-[#D4D4D8] leading-snug">
            {gameCaptureDiagnosis && gameCaptureDiagnosis.category !== 'healthy'
              ? `${gameCaptureDiagnosis.title}: ${gameCaptureDiagnosis.detail} ${gameCaptureDiagnosis.actionableTip}`
              : comparison.hybridGuidance ||
                'Captura WGC/D3D11 + Encoder WebRTC medidos em tempo real (sem valores simulados).'}
          </p>
        </div>
      </div>

      {/* Sustained Quality & Connection Stability Row (when metrics available) */}
      {(stabilitySummary || connectionPathLabel || signalingConnected !== null) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px]">
          {stabilitySummary && (
            <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-3 py-2 space-y-0.5 min-w-0">
              <span className="text-[#71717A] block">Sustentação de FPS (janela contínua)</span>
              <p
                className={`font-mono-tabular font-semibold truncate ${
                  stabilitySummary.isTargetFpsSustained
                    ? 'text-emerald-300'
                    : stabilitySummary.status === 'below-target'
                      ? 'text-amber-300'
                      : 'text-[#E4E4E7]'
                }`}
              >
                {stabilitySummary.statusLabel}
              </p>
              {stabilitySummary.bitrateStabilityPercent !== null && (
                <p className="text-[10px] text-[#71717A] font-mono-tabular">
                  Estabilidade de bitrate: {stabilitySummary.bitrateStabilityPercent}% · Congelamentos: {stabilitySummary.cumulativeFreezes}
                </p>
              )}
            </div>
          )}
          {(connectionPathLabel || signalingConnected !== null) && (
            <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-3 py-2 space-y-0.5 min-w-0">
              <span className="text-[#71717A] block">Estabilidade da Conexão (Sinalização / ICE)</span>
              <p className="font-mono-tabular font-semibold text-[#E4E4E7] truncate">
                {connectionPathLabel || 'WebRTC'} · Sinalização:{' '}
                <span className={signalingConnected === false ? 'text-amber-300' : 'text-emerald-300'}>
                  {signalingConnected === false ? 'Reconectando' : 'Ativa'}
                </span>
              </p>
              <p className="text-[10px] text-[#71717A] font-mono-tabular truncate">
                Recuperações: {recoveryAttempts ?? 0}
                {lastDisconnectReason ? ` · Último evento: ${lastDisconnectReason}` : ''}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Explicit Software Fallback / GPU Mismatch Banner */}
      {(comparison.softwareFallbackReason || comparison.gpuMismatchDetected) && (
        <div
          className={`rounded-xl border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
            comparison.softwareFallbackActive || comparison.gpuMismatchDetected
              ? 'border-amber-500/40 bg-amber-950/30 text-amber-200'
              : 'border-white/[0.1] bg-white/[0.04] text-[#D4D4D8]'
          }`}
        >
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <div className="space-y-0.5 min-w-0">
              <div className="font-semibold">
                {comparison.gpuMismatchDetected
                  ? 'Divergência entre GPU selecionada e GPU ativa no Electron'
                  : comparison.softwareFallbackActive
                    ? 'Fallback para Software (CPU) detectado'
                    : 'Observação do motor de codificação'}
              </div>
              <div className="text-[11px] opacity-95 leading-relaxed">
                {comparison.softwareFallbackReason ||
                  `Selecionada: ${comparison.selectedGpuLabel} · Ativa no app: ${comparison.activeElectronGpuLabel}.`}
              </div>
            </div>
          </div>
          {(comparison.gpuMismatchDetected || comparison.gpuRequiresRestart) &&
            bridge?.relaunchDesktopApp && (
              <button
                type="button"
                disabled={relaunching}
                onClick={() => void handleRelaunch()}
                className="min-h-[30px] px-2.5 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-white text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
                {relaunching ? 'Reiniciando...' : 'Reiniciar para aplicar GPU'}
              </button>
            )}
        </div>
      )}

      {/* Live Alerts */}
      {comparison.alerts.length > 0 && (
        <div className="space-y-2">
          {comparison.alerts.map((alert) => (
            <div
              key={alert.id}
              className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2 ${
                alert.severity === 'critical'
                  ? 'border-red-500/40 bg-red-950/35 text-[#FCA5A5]'
                  : alert.severity === 'warning'
                    ? 'border-amber-500/35 bg-amber-950/25 text-amber-200'
                    : 'border-white/[0.12] bg-white/[0.04] text-[#D4D4D8]'
              }`}
            >
              {alert.severity === 'info' ? (
                <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              )}
              <div className="space-y-0.5">
                <div className="font-semibold">{alert.title}</div>
                <div className="text-[11px] opacity-90 leading-relaxed">
                  {alert.detail}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
