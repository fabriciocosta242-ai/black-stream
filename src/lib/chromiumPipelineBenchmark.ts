/**
 * BLACK STREAM — On-Demand Chromium/WebRTC Pipeline Benchmark Recorder (Etapa 2 de 7)
 *
 * Strictly opt-in diagnostic collector (0 overhead when inactive).
 * Allows direct apples-to-apples comparison between the production Chromium/WebRTC
 * pipeline and the isolated Windows native benchmark (`native/black-engine-bench/`).
 *
 * Hard epistemic rules:
 *  - Explicitly separates NOMINAL, MEASURED, DERIVED, and UNAVAILABLE metrics.
 *  - NEVER reports nominal `videoTrack.getSettings().frameRate` as measured capture FPS.
 *  - Separates average bitrate, instantaneous 1s peak bitrate, and measurement window.
 *  - Contains ZERO tokens, credentials, user PII, or captured video frames.
 */

import type { QualityLimitationDurations } from '../shared/types';

export interface ChromiumNominalTrackSettings {
  width: number | null;
  height: number | null;
  frameRate: number | null;
  displaySurface: string | null;
  resizeMode: string | null;
}

export interface ChromiumBenchmarkSampleInput {
  timestampMs: number;
  trackSettings?: Partial<ChromiumNominalTrackSettings> | null;
  mediaSourceFps: number | null;
  framesEncoded: number | null;
  framesSent: number | null;
  framesDropped: number | null;
  totalEncodeTimeSec: number | null;
  encodeFps: number | null;
  sentFps: number | null;
  encodeTimeMs: number | null;
  qualityLimitationReason: string | null;
  qualityLimitationDurations: QualityLimitationDurations | null;
  encoderImplementation: string | null;
  powerEfficientEncoder: boolean | null;
  codec: string | null;
  hugeFramesSent: number | null;
  nackCount: number | null;
  pliCount: number | null;
  bitrateBps: number | null;
  outboundWidth: number | null;
  outboundHeight: number | null;
  rttMs: number | null;
  packetLossRate: number | null;
}

export interface ChromiumBenchmarkSample {
  timestampMs: number;
  elapsedSec: number;
  nominal: {
    trackWidth: number | null;
    trackHeight: number | null;
    trackFrameRate: number | null;
    displaySurface: string | null;
    resizeMode: string | null;
  };
  measured: {
    mediaSourceFps: number | null;
    framesEncoded: number | null;
    framesSent: number | null;
    framesDropped: number | null;
    totalEncodeTimeSec: number | null;
    qualityLimitationReason: string | null;
    qualityLimitationDurations: QualityLimitationDurations | null;
    encoderImplementation: string | null;
    powerEfficientEncoder: boolean | null;
    codec: string | null;
    hugeFramesSent: number | null;
    nackCount: number | null;
    pliCount: number | null;
    outboundWidth: number | null;
    outboundHeight: number | null;
    rttMs: number | null;
    packetLossRate: number | null;
  };
  derived: {
    encodeFps: number | null;
    sentFps: number | null;
    encodeTimeMs: number | null;
    bitrateMbpsInstant: number | null;
  };
}

export interface PercentileSummary {
  count: number;
  min: number | null;
  mean: number | null;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
}

export interface ChromiumBenchmarkReport {
  schemaVersion: '1.0.0';
  engine: 'chromium-webrtc-current';
  runId: string;
  generatedAt: string;
  appVersion: string;
  transport: 'p2p' | 'livekit';
  configuration: {
    requestedQuality: string;
    requestedFps: number;
    manualBitrateMbps: number | null;
    manualResolutionLock: boolean;
    requestedCodec: string;
    requestedHardwareAcceleration: string;
    sceneLabel: string | null;
  };
  manualGameFps: {
    beforeTestFps: number | null;
    duringTestFps: number | null;
  };
  durationSec: number;
  sampleCount: number;
  nominalTrackSettings: ChromiumNominalTrackSettings;
  measuredSummary: {
    encoderImplementation: string | null;
    negotiatedCodec: string | null;
    powerEfficientEncoder: boolean | null;
    deliveredWidth: number | null;
    deliveredHeight: number | null;
    framesEncodedDelta: number | null;
    framesSentDelta: number | null;
    framesDroppedDelta: number | null;
    hugeFramesSentDelta: number | null;
    nackCountDelta: number | null;
    pliCountDelta: number | null;
    dominantQualityLimitationReason: string | null;
    lastQualityLimitationDurations: QualityLimitationDurations | null;
  };
  derivedSummary: {
    mediaSourceFps: PercentileSummary;
    encodeFps: PercentileSummary;
    sentFps: PercentileSummary;
    encodeTimeMs: PercentileSummary;
    bitrateMbpsAvg: number | null;
    bitrateMbpsPeak1s: number | null;
    bitrateWindowSec: number;
    rttMs: PercentileSummary;
    packetLossRateAvg: number | null;
  };
  unavailableMetrics: string[];
  samples: ChromiumBenchmarkSample[];
  privacyGuarantee: {
    containsTokensOrCredentials: false;
    containsCapturedImagesOrPixels: false;
    autoUploadedExternally: false;
  };
}

export function computePercentileSummary(values: Array<number | null | undefined>): PercentileSummary {
  const clean = values.filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v),
  );
  if (clean.length === 0) {
    return { count: 0, min: null, mean: null, p50: null, p95: null, p99: null, max: null };
  }
  const sorted = [...clean].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const pick = (q: number): number => {
    if (sorted.length === 1) return Number(sorted[0].toFixed(3));
    const idx = q * (sorted.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.min(sorted.length - 1, lo + 1);
    const frac = idx - lo;
    return Number((sorted[lo] * (1 - frac) + sorted[hi] * frac).toFixed(3));
  };
  return {
    count: sorted.length,
    min: Number(sorted[0].toFixed(3)),
    mean: Number((sum / sorted.length).toFixed(3)),
    p50: pick(0.5),
    p95: pick(0.95),
    p99: pick(0.99),
    max: Number(sorted[sorted.length - 1].toFixed(3)),
  };
}

function diffCounter(first: number | null, last: number | null): number | null {
  if (typeof first !== 'number' || typeof last !== 'number') return null;
  if (!Number.isFinite(first) || !Number.isFinite(last)) return null;
  return Math.max(0, Math.round(last - first));
}

export class ChromiumPipelineBenchmarkRecorder {
  private active = false;
  private startedAtMs = 0;
  private maxSamples = 600;
  private samples: ChromiumBenchmarkSample[] = [];
  private meta: {
    appVersion: string;
    transport: 'p2p' | 'livekit';
    requestedQuality: string;
    requestedFps: number;
    manualBitrateMbps: number | null;
    manualResolutionLock: boolean;
    requestedCodec: string;
    requestedHardwareAcceleration: string;
    sceneLabel: string | null;
    gameFpsBefore: number | null;
    gameFpsDuring: number | null;
  } | null = null;

  isActive(): boolean {
    return this.active;
  }

  getSampleCount(): number {
    return this.samples.length;
  }

  start(config: {
    appVersion?: string;
    transport: 'p2p' | 'livekit';
    requestedQuality: string;
    requestedFps: number;
    manualBitrateMbps: number | null;
    manualResolutionLock: boolean;
    requestedCodec: string;
    requestedHardwareAcceleration: string;
    sceneLabel?: string | null;
    gameFpsBefore?: number | null;
    gameFpsDuring?: number | null;
    maxSamples?: number;
  }): void {
    this.active = true;
    this.startedAtMs = Date.now();
    this.maxSamples = Math.max(10, Math.min(3600, config.maxSamples ?? 600));
    this.samples = [];
    this.meta = {
      appVersion: config.appVersion ?? '1.0.6',
      transport: config.transport,
      requestedQuality: config.requestedQuality,
      requestedFps: config.requestedFps,
      manualBitrateMbps: config.manualBitrateMbps,
      manualResolutionLock: config.manualResolutionLock,
      requestedCodec: config.requestedCodec,
      requestedHardwareAcceleration: config.requestedHardwareAcceleration,
      sceneLabel: config.sceneLabel ?? null,
      gameFpsBefore: config.gameFpsBefore ?? null,
      gameFpsDuring: config.gameFpsDuring ?? null,
    };
  }

  record(input: ChromiumBenchmarkSampleInput): void {
    if (!this.active) return;
    const ts = Number.isFinite(input.timestampMs) ? input.timestampMs : Date.now();
    if (this.samples.length === 0) {
      this.startedAtMs = ts;
    }
    const elapsedSec = Number(Math.max(0, (ts - this.startedAtMs) / 1000).toFixed(2));
    const bitrateMbpsInstant =
      typeof input.bitrateBps === 'number' && Number.isFinite(input.bitrateBps) && input.bitrateBps >= 0
        ? Number((input.bitrateBps / 1_000_000).toFixed(3))
        : null;

    const sample: ChromiumBenchmarkSample = {
      timestampMs: ts,
      elapsedSec,
      nominal: {
        trackWidth:
          typeof input.trackSettings?.width === 'number' ? Math.round(input.trackSettings.width) : null,
        trackHeight:
          typeof input.trackSettings?.height === 'number' ? Math.round(input.trackSettings.height) : null,
        trackFrameRate:
          typeof input.trackSettings?.frameRate === 'number'
            ? Number(input.trackSettings.frameRate.toFixed(2))
            : null,
        displaySurface: input.trackSettings?.displaySurface ?? null,
        resizeMode: input.trackSettings?.resizeMode ?? null,
      },
      measured: {
        mediaSourceFps: input.mediaSourceFps,
        framesEncoded: input.framesEncoded,
        framesSent: input.framesSent,
        framesDropped: input.framesDropped,
        totalEncodeTimeSec: input.totalEncodeTimeSec,
        qualityLimitationReason: input.qualityLimitationReason,
        qualityLimitationDurations: input.qualityLimitationDurations,
        encoderImplementation: input.encoderImplementation,
        powerEfficientEncoder: input.powerEfficientEncoder,
        codec: input.codec,
        hugeFramesSent: input.hugeFramesSent,
        nackCount: input.nackCount,
        pliCount: input.pliCount,
        outboundWidth: input.outboundWidth,
        outboundHeight: input.outboundHeight,
        rttMs: input.rttMs,
        packetLossRate: input.packetLossRate,
      },
      derived: {
        encodeFps: input.encodeFps,
        sentFps: input.sentFps,
        encodeTimeMs: input.encodeTimeMs,
        bitrateMbpsInstant,
      },
    };

    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) {
      this.samples.shift();
    }
  }

  stop(opts?: {
    gameFpsBefore?: number | null;
    gameFpsDuring?: number | null;
  }): ChromiumBenchmarkReport {
    this.active = false;
    if (this.meta && opts && typeof opts.gameFpsBefore === 'number' && Number.isFinite(opts.gameFpsBefore)) {
      this.meta.gameFpsBefore = opts.gameFpsBefore;
    }
    if (this.meta && opts && typeof opts.gameFpsDuring === 'number' && Number.isFinite(opts.gameFpsDuring)) {
      this.meta.gameFpsDuring = opts.gameFpsDuring;
    }
    const samples = [...this.samples];
    const first = samples[0] ?? null;
    const last = samples[samples.length - 1] ?? null;
    const durationSec =
      first && last && last.timestampMs > first.timestampMs
        ? Number(((last.timestampMs - first.timestampMs) / 1000).toFixed(2))
        : 0;

    const mediaSourceFps = computePercentileSummary(samples.map((s) => s.measured.mediaSourceFps));
    const encodeFps = computePercentileSummary(samples.map((s) => s.derived.encodeFps));
    const sentFps = computePercentileSummary(samples.map((s) => s.derived.sentFps));
    const encodeTimeMs = computePercentileSummary(samples.map((s) => s.derived.encodeTimeMs));
    const bitrateStats = computePercentileSummary(samples.map((s) => s.derived.bitrateMbpsInstant));
    const rttMs = computePercentileSummary(samples.map((s) => s.measured.rttMs));
    const lossValues = samples
      .map((s) => s.measured.packetLossRate)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const packetLossRateAvg =
      lossValues.length > 0
        ? Number((lossValues.reduce((a, b) => a + b, 0) / lossValues.length).toFixed(5))
        : null;

    const reasonCounts = new Map<string, number>();
    for (const s of samples) {
      const r = s.measured.qualityLimitationReason;
      if (r) reasonCounts.set(r, (reasonCounts.get(r) ?? 0) + 1);
    }
    let dominantReason: string | null = null;
    let dominantCount = 0;
    for (const [r, c] of reasonCounts.entries()) {
      if (c > dominantCount) {
        dominantReason = r;
        dominantCount = c;
      }
    }

    const unavailableMetrics: string[] = [];
    if (mediaSourceFps.count === 0) unavailableMetrics.push('media-source.framesPerSecond');
    if (encodeFps.count === 0) unavailableMetrics.push('outbound-rtp.framesEncoded');
    if (encodeTimeMs.count === 0) unavailableMetrics.push('outbound-rtp.totalEncodeTime');
    if (!samples.some((s) => s.measured.hugeFramesSent !== null)) unavailableMetrics.push('outbound-rtp.hugeFramesSent');
    if (!samples.some((s) => s.measured.nackCount !== null)) unavailableMetrics.push('outbound-rtp.nackCount');
    if (!samples.some((s) => s.measured.pliCount !== null)) unavailableMetrics.push('outbound-rtp.pliCount');
    if (!samples.some((s) => s.measured.qualityLimitationDurations !== null)) {
      unavailableMetrics.push('outbound-rtp.qualityLimitationDurations');
    }

    const meta = this.meta ?? {
      appVersion: '1.0.6',
      transport: 'p2p' as const,
      requestedQuality: '1080p',
      requestedFps: 60,
      manualBitrateMbps: null,
      manualResolutionLock: false,
      requestedCodec: 'auto',
      requestedHardwareAcceleration: 'auto',
      sceneLabel: null,
      gameFpsBefore: null,
      gameFpsDuring: null,
    };

    const runId = `chromium-bench-${new Date().toISOString().replace(/[:.]/g, '-')}`;

    return {
      schemaVersion: '1.0.0',
      engine: 'chromium-webrtc-current',
      runId,
      generatedAt: new Date().toISOString(),
      appVersion: meta.appVersion,
      transport: meta.transport,
      configuration: {
        requestedQuality: meta.requestedQuality,
        requestedFps: meta.requestedFps,
        manualBitrateMbps: meta.manualBitrateMbps,
        manualResolutionLock: meta.manualResolutionLock,
        requestedCodec: meta.requestedCodec,
        requestedHardwareAcceleration: meta.requestedHardwareAcceleration,
        sceneLabel: meta.sceneLabel,
      },
      manualGameFps: {
        beforeTestFps: meta.gameFpsBefore,
        duringTestFps: meta.gameFpsDuring,
      },
      durationSec,
      sampleCount: samples.length,
      nominalTrackSettings: {
        width: last?.nominal.trackWidth ?? null,
        height: last?.nominal.trackHeight ?? null,
        frameRate: last?.nominal.trackFrameRate ?? null,
        displaySurface: last?.nominal.displaySurface ?? null,
        resizeMode: last?.nominal.resizeMode ?? null,
      },
      measuredSummary: {
        encoderImplementation: last?.measured.encoderImplementation ?? null,
        negotiatedCodec: last?.measured.codec ?? null,
        powerEfficientEncoder: last?.measured.powerEfficientEncoder ?? null,
        deliveredWidth: last?.measured.outboundWidth ?? null,
        deliveredHeight: last?.measured.outboundHeight ?? null,
        framesEncodedDelta: diffCounter(first?.measured.framesEncoded ?? null, last?.measured.framesEncoded ?? null),
        framesSentDelta: diffCounter(first?.measured.framesSent ?? null, last?.measured.framesSent ?? null),
        framesDroppedDelta: diffCounter(first?.measured.framesDropped ?? null, last?.measured.framesDropped ?? null),
        hugeFramesSentDelta: diffCounter(first?.measured.hugeFramesSent ?? null, last?.measured.hugeFramesSent ?? null),
        nackCountDelta: diffCounter(first?.measured.nackCount ?? null, last?.measured.nackCount ?? null),
        pliCountDelta: diffCounter(first?.measured.pliCount ?? null, last?.measured.pliCount ?? null),
        dominantQualityLimitationReason: dominantReason,
        lastQualityLimitationDurations: last?.measured.qualityLimitationDurations ?? null,
      },
      derivedSummary: {
        mediaSourceFps,
        encodeFps,
        sentFps,
        encodeTimeMs,
        bitrateMbpsAvg: bitrateStats.mean,
        bitrateMbpsPeak1s: bitrateStats.max,
        bitrateWindowSec: durationSec,
        rttMs,
        packetLossRateAvg,
      },
      unavailableMetrics,
      samples,
      privacyGuarantee: {
        containsTokensOrCredentials: false,
        containsCapturedImagesOrPixels: false,
        autoUploadedExternally: false,
      },
    };
  }
}

export function chromiumBenchmarkReportToCsv(report: ChromiumBenchmarkReport): string {
  const headers = [
    'elapsedSec',
    'nominalTrackWidth',
    'nominalTrackHeight',
    'nominalTrackFps',
    'measuredMediaSourceFps',
    'derivedEncodeFps',
    'derivedSentFps',
    'derivedEncodeTimeMs',
    'derivedBitrateMbpsInstant',
    'measuredOutboundWidth',
    'measuredOutboundHeight',
    'measuredFramesEncoded',
    'measuredFramesSent',
    'measuredFramesDropped',
    'measuredHugeFramesSent',
    'measuredNackCount',
    'measuredPliCount',
    'measuredQualityLimitationReason',
    'measuredEncoderImplementation',
    'measuredCodec',
    'measuredRttMs',
    'measuredPacketLossRate',
  ];
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.join(',')];
  for (const s of report.samples) {
    lines.push(
      [
        s.elapsedSec,
        s.nominal.trackWidth,
        s.nominal.trackHeight,
        s.nominal.trackFrameRate,
        s.measured.mediaSourceFps,
        s.derived.encodeFps,
        s.derived.sentFps,
        s.derived.encodeTimeMs,
        s.derived.bitrateMbpsInstant,
        s.measured.outboundWidth,
        s.measured.outboundHeight,
        s.measured.framesEncoded,
        s.measured.framesSent,
        s.measured.framesDropped,
        s.measured.hugeFramesSent,
        s.measured.nackCount,
        s.measured.pliCount,
        s.measured.qualityLimitationReason,
        s.measured.encoderImplementation,
        s.measured.codec,
        s.measured.rttMs,
        s.measured.packetLossRate,
      ]
        .map(cell)
        .join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}
