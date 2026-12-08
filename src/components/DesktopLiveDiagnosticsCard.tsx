import { useMemo } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Gauge,
  Info,
  Radio,
} from 'lucide-react';
import { evaluateDesktopLiveComparison } from '../lib/desktopPerformanceEngine';
import type { LiveEncoderDiagnostics } from '../lib/hardwareAcceleration';
import type { DesktopSystemTelemetryPayload } from '../lib/overlayHotkey';
import { getPlatformCapabilities } from '../lib/platform';
import type {
  DesktopCodecPreference,
  HardwareAccelerationMode,
  StreamFps,
  StreamQuality,
} from '../shared/types';

export interface DesktopLiveDiagnosticsCardProps {
  configuredQuality: StreamQuality;
  configuredFps: StreamFps;
  configuredBitrateBps: number;
  configuredCodec: DesktopCodecPreference;
  hardwareMode: HardwareAccelerationMode;
  diagnostics: LiveEncoderDiagnostics | null;
  sysTelemetry: DesktopSystemTelemetryPayload | null;
  connectionStateLabel: string;
}

export function DesktopLiveDiagnosticsCard({
  configuredQuality,
  configuredFps,
  configuredBitrateBps,
  configuredCodec,
  hardwareMode,
  diagnostics,
  sysTelemetry,
  connectionStateLabel,
}: DesktopLiveDiagnosticsCardProps) {
  const caps = getPlatformCapabilities();
  const supported = caps.supportsDesktopPerformanceEngine;

  const comparison = useMemo(
    () =>
      evaluateDesktopLiveComparison({
        configuredQuality,
        configuredFps,
        configuredBitrateBps,
        configuredCodec,
        hardwareMode,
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

  return (
    <section
      aria-label="Diagnóstico em tempo real do Desktop Performance Engine"
      className="rounded-xl border border-red-500/20 bg-[#0B080A] p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-3">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-[#EF4444]" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
            Diagnóstico Desktop — Configurado vs Alcançado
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
          <span className="text-[11px] text-[#71717A] block">FPS (Alvo / Captura / Envio)</span>
          <p className="font-mono-tabular font-semibold text-white">
            {comparison.configuredFps} →{' '}
            {comparison.captureFps !== null ? Math.round(comparison.captureFps) : '—'} →{' '}
            <span
              className={
                comparison.sentFps !== null &&
                comparison.sentFps < comparison.configuredFps * 0.8
                  ? 'text-amber-300'
                  : 'text-emerald-300'
              }
            >
              {comparison.sentFps !== null ? `${Math.round(comparison.sentFps)} FPS` : '—'}
            </span>
          </p>
          <span className="text-[10px] text-[#A1A1AA] block">
            Quadros descartados: {comparison.droppedFrames ?? 0}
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
          <span className="text-[10px] text-[#A1A1AA] flex items-center gap-1 flex-wrap">
            <Radio className="w-3 h-3 text-[#EF4444] shrink-0" />
            {comparison.connectionStateLabel} · RTT:{' '}
            {comparison.rttMs !== null ? `${Math.round(comparison.rttMs)} ms` : '—'} · Perda:{' '}
            {comparison.packetLossPercent !== null
              ? `${comparison.packetLossPercent.toFixed(1).replace('.', ',')}%`
              : '—'}
          </span>
        </div>

        <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-3 space-y-1">
          <span className="text-[11px] text-[#71717A] block">Codec & Codificador</span>
          <p className="font-mono-tabular font-semibold text-white truncate">
            {comparison.configuredCodec} → {comparison.activeCodec}
          </p>
          <span className="text-[10px] text-[#A1A1AA] block truncate" title={comparison.encoderImplementation}>
            {comparison.encoderModeLabel}
          </span>
        </div>
      </div>

      {/* System Telemetry Row (CPU / GPU / Encoder Implementation) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[11px]">
        <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-3 py-2 flex items-center justify-between gap-2">
          <span className="text-[#71717A] inline-flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5 text-[#EF4444]" />
            CPU App / GPU Proc
          </span>
          <span className="font-mono-tabular font-semibold text-[#E4E4E7]">
            {comparison.appCpuPercent !== null ? `${comparison.appCpuPercent}%` : '—'} /{' '}
            {comparison.gpuProcessCpuPercent !== null
              ? `${comparison.gpuProcessCpuPercent}%`
              : '—'}
          </span>
        </div>

        <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-3 py-2 flex items-center justify-between gap-2 min-w-0">
          <span className="text-[#71717A] inline-flex items-center gap-1.5 shrink-0">
            <Gauge className="w-3.5 h-3.5 text-[#EF4444]" />
            GPU Windows
          </span>
          <span className="font-mono-tabular font-semibold text-[#E4E4E7] truncate" title={comparison.gpuName}>
            {comparison.gpuName}
          </span>
        </div>

        <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-3 py-2 flex items-center justify-between gap-2 min-w-0">
          <span className="text-[#71717A] shrink-0">Implementação</span>
          <span
            className="font-mono-tabular font-semibold text-[#E4E4E7] truncate"
            title={comparison.encoderImplementation}
          >
            {comparison.encoderImplementation}
          </span>
        </div>
      </div>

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
