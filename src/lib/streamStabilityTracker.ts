/**
 * BLACK STREAM v1.0.6 — Shared Sustained Quality, Game Capture Diagnosis & Runtime Copy Helpers
 *
 * Shared cleanly across WEB and DESKTOP (zero Electron-only APIs):
 *  - Evaluates sustained FPS & stability over a rolling window (never declares 60 FPS
 *    achieved from a single momentary spike).
 *  - Classifies game-capture bottlenecks honestly (distinguishing GPU 3D/DWM/WGC capture
 *    contention from encoder saturation, network congestion, and decode/render drops).
 *  - Provides platform-accurate terminology so Desktop never mentions "navegador" / "Chrome"
 *    while Web preserves accurate browser wording.
 */

import { isElectronDesktopEnvironment, type PlatformWindowLike } from './platform';

export type SustainedFpsStatus =
  | 'insufficient-data'
  | 'sustained'
  | 'fluctuating'
  | 'below-target';

export interface StreamStabilitySample {
  timestamp: number;
  targetFps: number;
  capturedFps?: number | null;
  encodedFps?: number | null;
  sentFps?: number | null;
  receivedFps?: number | null;
  displayedFps?: number | null;
  bitrateBps?: number | null;
  rttMs?: number | null;
  jitterMs?: number | null;
  packetLossRate?: number | null;
  freezeDelta?: number | null;
  encodeTimeMs?: number | null;
  decodeTimeMs?: number | null;
  audioVideoDriftMs?: number | null;
}

export interface StreamStabilitySummary {
  sampleCount: number;
  targetFps: number;
  status: SustainedFpsStatus;
  statusLabel: string;
  /** Primary measured FPS series used for sustained evaluation (sent/encoded on TX, displayed/decoded on RX) */
  p50Fps: number | null;
  p10Fps: number | null;
  minFps: number | null;
  maxFps: number | null;
  /** Percentage of samples meeting >= 90% of target FPS */
  sustainedRatioPercent: number | null;
  avgBitrateBps: number | null;
  bitrateStabilityPercent: number | null;
  avgRttMs: number | null;
  avgJitterMs: number | null;
  avgPacketLossRate: number | null;
  cumulativeFreezes: number;
  maxAudioVideoDriftMs: number | null;
  /** True ONLY when sustained window confirms stable delivery (never from 1 spike) */
  isTargetFpsSustained: boolean;
}

function percentile(sortedAsc: number[], p: number): number | null {
  if (sortedAsc.length === 0) return null;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.floor((sortedAsc.length - 1) * p)),
  );
  return sortedAsc[idx];
}

export class StreamStabilityTracker {
  private readonly maxSamples: number;
  private readonly minSamplesForSustained: number;
  private samples: StreamStabilitySample[] = [];
  private cumulativeFreezes = 0;

  constructor(options?: { maxSamples?: number; minSamplesForSustained?: number }) {
    this.maxSamples = Math.max(10, Math.min(120, options?.maxSamples ?? 30));
    this.minSamplesForSustained = Math.max(
      4,
      Math.min(this.maxSamples, options?.minSamplesForSustained ?? 8),
    );
  }

  reset(): void {
    this.samples = [];
    this.cumulativeFreezes = 0;
  }

  record(sample: StreamStabilitySample): StreamStabilitySummary {
    if (
      typeof sample.freezeDelta === 'number' &&
      Number.isFinite(sample.freezeDelta) &&
      sample.freezeDelta > 0
    ) {
      this.cumulativeFreezes += Math.round(sample.freezeDelta);
    }

    this.samples.push({ ...sample });
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }

    return this.getSummary(sample.targetFps);
  }

  getSummary(fallbackTargetFps = 60): StreamStabilitySummary {
    const count = this.samples.length;
    const targetFps = Math.max(
      15,
      Math.round(this.samples[count - 1]?.targetFps ?? fallbackTargetFps),
    );

    const primaryFpsValues: number[] = [];
    const bitrates: number[] = [];
    const rtts: number[] = [];
    const jitters: number[] = [];
    const losses: number[] = [];
    const drifts: number[] = [];

    for (const s of this.samples) {
      const candidateFps =
        s.displayedFps ??
        s.sentFps ??
        s.encodedFps ??
        s.receivedFps ??
        s.capturedFps ??
        null;
      if (typeof candidateFps === 'number' && Number.isFinite(candidateFps) && candidateFps >= 0) {
        primaryFpsValues.push(candidateFps);
      }
      if (typeof s.bitrateBps === 'number' && Number.isFinite(s.bitrateBps) && s.bitrateBps > 0) {
        bitrates.push(s.bitrateBps);
      }
      if (typeof s.rttMs === 'number' && Number.isFinite(s.rttMs) && s.rttMs >= 0) {
        rtts.push(s.rttMs);
      }
      if (typeof s.jitterMs === 'number' && Number.isFinite(s.jitterMs) && s.jitterMs >= 0) {
        jitters.push(s.jitterMs);
      }
      if (
        typeof s.packetLossRate === 'number' &&
        Number.isFinite(s.packetLossRate) &&
        s.packetLossRate >= 0
      ) {
        losses.push(s.packetLossRate);
      }
      if (
        typeof s.audioVideoDriftMs === 'number' &&
        Number.isFinite(s.audioVideoDriftMs)
      ) {
        drifts.push(Math.abs(s.audioVideoDriftMs));
      }
    }

    const sortedFps = [...primaryFpsValues].sort((a, b) => a - b);
    const p50Fps =
      sortedFps.length > 0 ? Math.round(percentile(sortedFps, 0.5) ?? 0) : null;
    const p10Fps =
      sortedFps.length > 0 ? Math.round(percentile(sortedFps, 0.1) ?? 0) : null;
    const minFps = sortedFps.length > 0 ? Math.round(sortedFps[0]) : null;
    const maxFps =
      sortedFps.length > 0 ? Math.round(sortedFps[sortedFps.length - 1]) : null;

    const sustainedThreshold = targetFps * 0.9;
    const sustainedHits = primaryFpsValues.filter((v) => v >= sustainedThreshold).length;
    const sustainedRatioPercent =
      primaryFpsValues.length > 0
        ? Math.round((sustainedHits / primaryFpsValues.length) * 100)
        : null;

    const avg = (arr: number[]) =>
      arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;

    const avgBitrateBps =
      bitrates.length > 0 ? Math.round(avg(bitrates) ?? 0) : null;
    let bitrateStabilityPercent: number | null = null;
    if (bitrates.length >= 4 && avgBitrateBps && avgBitrateBps > 0) {
      const variance =
        bitrates.reduce((acc, v) => acc + Math.pow(v - avgBitrateBps, 2), 0) /
        bitrates.length;
      const cv = Math.sqrt(variance) / avgBitrateBps;
      bitrateStabilityPercent = Math.max(0, Math.min(100, Math.round((1 - cv) * 100)));
    }

    const avgRttMs = rtts.length > 0 ? Math.round(avg(rtts) ?? 0) : null;
    const avgJitterMs =
      jitters.length > 0 ? Number((avg(jitters) ?? 0).toFixed(1)) : null;
    const avgPacketLossRate =
      losses.length > 0 ? Number((avg(losses) ?? 0).toFixed(4)) : null;
    const maxAudioVideoDriftMs =
      drifts.length > 0 ? Math.round(Math.max(...drifts)) : null;

    const recentWindow = this.samples.slice(-6);
    const recentFreezes = recentWindow.reduce(
      (sum, s) => sum + (typeof s.freezeDelta === 'number' && s.freezeDelta > 0 ? s.freezeDelta : 0),
      0,
    );

    let status: SustainedFpsStatus = 'insufficient-data';
    let statusLabel = `Coletando estabilidade (${primaryFpsValues.length}/${this.minSamplesForSustained} amostras)`;
    let isTargetFpsSustained = false;

    if (primaryFpsValues.length >= this.minSamplesForSustained && p50Fps !== null && p10Fps !== null) {
      if (
        p50Fps >= targetFps * 0.9 &&
        p10Fps >= targetFps * 0.82 &&
        (sustainedRatioPercent ?? 0) >= 80 &&
        recentFreezes === 0
      ) {
        status = 'sustained';
        statusLabel = `${targetFps} FPS sustentado (mediana ${p50Fps} · p10 ${p10Fps})`;
        isTargetFpsSustained = true;
      } else if (p50Fps >= targetFps * 0.78 || (maxFps !== null && maxFps >= targetFps * 0.9)) {
        status = 'fluctuating';
        statusLabel = `Oscilando (mediana ${p50Fps} · p10 ${p10Fps} / meta ${targetFps} FPS)`;
      } else {
        status = 'below-target';
        statusLabel = `Abaixo da meta sustentada (mediana ${p50Fps} · p10 ${p10Fps} / meta ${targetFps} FPS)`;
      }
    }

    return {
      sampleCount: primaryFpsValues.length,
      targetFps,
      status,
      statusLabel,
      p50Fps,
      p10Fps,
      minFps,
      maxFps,
      sustainedRatioPercent,
      avgBitrateBps,
      bitrateStabilityPercent,
      avgRttMs,
      avgJitterMs,
      avgPacketLossRate,
      cumulativeFreezes: this.cumulativeFreezes,
      maxAudioVideoDriftMs,
      isTargetFpsSustained,
    };
  }
}

export interface GameCaptureDiagnosisInput {
  targetFps: number;
  capturedFps: number | null;
  encodedFps: number | null;
  encodeTimeMs: number | null;
  encoderMode: 'hardware' | 'software' | 'unknown';
  displaySurface: 'browser' | 'window' | 'monitor' | 'unknown';
  sourceWidth?: number | null;
  sourceHeight?: number | null;
  encodedWidth?: number | null;
  encodedHeight?: number | null;
  crossAdapterCopyLikely?: boolean;
  vramContentionRisk?: 'high' | 'moderate' | 'low' | 'unknown';
  isDesktop?: boolean;
}

export interface GameCaptureDiagnosis {
  category:
    | 'healthy'
    | 'gpu-dwm-capture-contention'
    | 'cross-adapter-copy'
    | 'encoder-saturation'
    | 'unnecessary-rescaling'
    | 'window-capture-pacing';
  title: string;
  detail: string;
  actionableTip: string;
}

/**
 * Diagnoses the exact difference between smooth media capture (e.g. YouTube 4K60)
 * and throttled 3D game capture (e.g. Fortnite at ~31-36 FPS even when encode time is 7-11 ms).
 */
export function classifyGameCaptureDiagnosis(
  input: GameCaptureDiagnosisInput,
): GameCaptureDiagnosis {
  const targetFps = Math.max(15, Math.round(input.targetFps));
  const frameBudgetMs = 1000 / targetFps;
  const capFps = input.capturedFps;
  const encFps = input.encodedFps;
  const encMs = input.encodeTimeMs;
  const captureUnderTarget =
    typeof capFps === 'number' && capFps > 0 && capFps < targetFps * 0.78;
  const encoderHasHeadroom =
    encMs === null || (typeof encMs === 'number' && encMs < frameBudgetMs * 0.85);

  // 1. Cross-adapter copy on hybrid laptops (game on dGPU, compositor/encoder on different GPU)
  if (captureUnderTarget && input.crossAdapterCopyLikely) {
    return {
      category: 'cross-adapter-copy',
      title: 'Cópia de quadros entre GPUs reduzindo a captura',
      detail: `Captura em ${Math.round(capFps!)} FPS (meta ${targetFps} FPS) com transferência entre GPU integrada e dedicada.`,
      actionableTip:
        'Alinhe a GPU do BLACK STREAM com a GPU do monitor/jogo ou teste GPU integrada quando a GPU dedicada estiver saturada pelo jogo em 3D.',
    };
  }

  // 2. Classic 3D Game vs YouTube pattern: encoder has plenty of headroom (e.g. 7.5ms CPU or 11.3ms GPU)
  //    but WGC/DWM capture only delivers ~31-36 FPS because the game saturates GPU 3D / VRAM / compositor queue.
  if (captureUnderTarget && encoderHasHeadroom) {
    const isWindowSurface = input.displaySurface === 'window';
    const intervalMs = (1000 / capFps!).toFixed(1).replace('.', ',');
    const encSummary =
      typeof encMs === 'number'
        ? ` (encoder saudável em ${encMs.toFixed(1).replace('.', ',')} ms/frame — o gargalo não é o encoder)`
        : '';

    if (isWindowSurface) {
      return {
        category: 'window-capture-pacing',
        title: 'Captura de janela limitada pelo compositor/jogo',
        detail: `A captura da janela entregou ${Math.round(capFps!)} FPS (~${intervalMs} ms/frame)${encSummary}.`,
        actionableTip: input.isDesktop
          ? 'Em jogos 3D pesados, teste usar o jogo em Janela sem Bordas com limite de FPS (ex.: 60/90/120 FPS) ou alternar entre Captura de Tela Inteira (DXGI/WGC) e Janela para aliviar a fila do DWM.'
          : 'Em jogos 3D pesados, use Janela sem Bordas com limite de FPS no jogo para deixar margem de GPU ao compositor do sistema.',
      };
    }

    return {
      category: 'gpu-dwm-capture-contention',
      title: 'Contenção de GPU 3D / DWM na captura do jogo',
      detail: `Captura em ${Math.round(capFps!)} FPS (~${intervalMs} ms/frame) para meta de ${targetFps} FPS${encSummary}.${
        input.vramContentionRisk === 'high' ? ' VRAM próxima do limite.' : ''
      }`,
      actionableTip:
        'Limitar o FPS do jogo para deixar ~10–15% de folga na GPU 3D (ou selecionar GPU integrada em notebooks híbridos) costuma liberar o DWM/WGC para sustentar 60 FPS reais.',
    };
  }

  // 3. Real encoder saturation (encodeTimeMs exceeds frame budget or encodedFps falls behind captureFps)
  if (
    (typeof encMs === 'number' && encMs > frameBudgetMs * 0.95) ||
    (typeof capFps === 'number' &&
      typeof encFps === 'number' &&
      capFps >= targetFps * 0.85 &&
      encFps < capFps * 0.8)
  ) {
    return {
      category: 'encoder-saturation',
      title:
        input.encoderMode === 'software'
          ? 'Saturação na codificação por CPU (software)'
          : 'Saturação na codificação de vídeo (GPU/Encoder)',
      detail:
        typeof encMs === 'number'
          ? `Tempo de codificação em ${encMs.toFixed(1).replace('.', ',')} ms/frame (orçamento de ${frameBudgetMs.toFixed(1).replace('.', ',')} ms para ${targetFps} FPS).`
          : `Codificação em ${Math.round(encFps ?? 0)} FPS abaixo da captura (${Math.round(capFps ?? 0)} FPS).`,
      actionableTip:
        input.encoderMode === 'software'
          ? 'Ative codificação por hardware (NVENC/AMF/QSV) ou reduza resolução/FPS para aliviar a CPU.'
          : 'Reduza bitrate excessivo ou resolução para manter o tempo de codificação abaixo do orçamento por quadro.',
    };
  }

  // 4. Unnecessary rescaling check (captured and encoded dimensions differ unexpectedly)
  if (
    typeof input.sourceWidth === 'number' &&
    typeof input.sourceHeight === 'number' &&
    typeof input.encodedWidth === 'number' &&
    typeof input.encodedHeight === 'number' &&
    input.sourceWidth > 0 &&
    input.encodedWidth > 0 &&
    (input.encodedWidth < input.sourceWidth * 0.85 ||
      input.encodedHeight < input.sourceHeight * 0.85)
  ) {
    return {
      category: 'unnecessary-rescaling',
      title: 'Redimensionamento ativo na transmissão',
      detail: `Captura em ${input.sourceWidth}×${input.sourceHeight} sendo enviada em ${input.encodedWidth}×${input.encodedHeight}.`,
      actionableTip:
        'Verifique se a resolução escolhida corresponde à origem ou se o controle de congestionamento WebRTC reduziu a escala por banda/CPU.',
    };
  }

  return {
    category: 'healthy',
    title: 'Captura e codificação em cadência saudável',
    detail:
      typeof capFps === 'number'
        ? `Captura entregando ${Math.round(capFps)} FPS dentro da margem esperada para ${targetFps} FPS.`
        : 'Aguardando estabilização das métricas de captura.',
    actionableTip: 'Nenhuma contenção crítica identificada na captura.',
  };
}

/**
 * Returns platform-accurate terminology so Electron Desktop never refers to itself
 * as "o navegador" or "o Google Chrome", while Web preserves exact browser wording.
 */
export function getPlatformRuntimeTerm(
  variant: 'subject' | 'definite' | 'in' | 'from' | 'chrome-or-app' = 'definite',
  win?: PlatformWindowLike | null,
): string {
  const desktop = isElectronDesktopEnvironment(win);
  switch (variant) {
    case 'subject':
      return desktop ? 'aplicativo Desktop' : 'navegador';
    case 'definite':
      return desktop ? 'o aplicativo Desktop' : 'o navegador';
    case 'in':
      return desktop ? 'no aplicativo Desktop' : 'no navegador';
    case 'from':
      return desktop ? 'do aplicativo Desktop' : 'do navegador';
    case 'chrome-or-app':
      return desktop ? 'o aplicativo BLACK STREAM' : 'o Google Chrome';
  }
}

/**
 * Runs an interval timer inside a lightweight Web Worker when supported so Chromium
 * never throttles heartbeats to 60s+ when a browser tab or Electron window sits behind
 * a fullscreen 3D game. Falls back transparently to window.setInterval when unavailable.
 */
export function createBackgroundSafeInterval(
  callback: () => void,
  intervalMs: number,
): () => void {
  const safeMs = Math.max(1000, Math.round(intervalMs));
  let stopped = false;
  let worker: Worker | null = null;
  let workerUrl: string | null = null;
  let fallbackTimer: ReturnType<typeof setInterval> | null = null;

  if (
    typeof Worker === 'function' &&
    typeof Blob === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    try {
      const code = `
        var id = setInterval(function () { self.postMessage('tick'); }, ${safeMs});
        self.onmessage = function (e) {
          if (e.data === 'stop') {
            clearInterval(id);
            self.close();
          }
        };
      `;
      workerUrl = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
      worker = new Worker(workerUrl);
      worker.onmessage = () => {
        if (!stopped) callback();
      };
      worker.onerror = () => {
        if (stopped || fallbackTimer !== null) return;
        fallbackTimer = setInterval(() => {
          if (!stopped) callback();
        }, safeMs);
      };
    } catch {
      worker = null;
    }
  }

  if (!worker) {
    fallbackTimer = setInterval(() => {
      if (!stopped) callback();
    }, safeMs);
  }

  return () => {
    stopped = true;
    if (fallbackTimer !== null) {
      clearInterval(fallbackTimer);
      fallbackTimer = null;
    }
    if (worker) {
      try {
        worker.postMessage('stop');
        worker.terminate();
      } catch {
        // ignore
      }
      worker = null;
    }
    if (workerUrl) {
      try {
        URL.revokeObjectURL(workerUrl);
      } catch {
        // ignore
      }
      workerUrl = null;
    }
  };
}

