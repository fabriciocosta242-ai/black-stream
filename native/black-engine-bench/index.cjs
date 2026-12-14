'use strict';

/**
 * BLACK STREAM — BLACK ENGINE NATIVE (Etapa 3 de 7)
 * Cross-platform orchestrator, report generator (JSON/CSV), and safe non-Windows guard
 * for the isolated Windows native video pipeline benchmark (`black_engine_bench.exe`).
 *
 * Strictly experimental diagnostic tooling:
 *  - NEVER loaded automatically at app startup.
 *  - NEVER imported into the Web bundle.
 *  - NEVER modifies production Chromium/WebRTC broadcast pipeline.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const BENCH_DIR = __dirname;
const REPO_ROOT = path.resolve(BENCH_DIR, '..', '..');
const DEFAULT_BINARY_PATH = path.join(BENCH_DIR, 'build', 'Release', 'black_engine_bench.exe');
const DEFAULT_REPORTS_DIR = path.join(REPO_ROOT, 'reports', 'native-bench');

const SUPPORTED_MODES = new Set(['list', 'capture', 'convert', 'encode', 'combined', 'rtp-loopback']);
const SUPPORTED_APIS = new Set(['wgc-monitor', 'wgc-window', 'dxgi']);
const SUPPORTED_ENCODERS = new Set(['auto', 'hw', 'sw']);
const SUPPORTED_PACING = new Set(['paced', 'uncapped']);
const SUPPORTED_WGC_MODES = new Set(['auto', 'event', 'poll']);

function getAppVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : '1.0.6';
  } catch {
    return '1.0.6';
  }
}

function computePercentiles(samples) {
  const clean = Array.isArray(samples)
    ? samples.filter((v) => typeof v === 'number' && Number.isFinite(v))
    : [];
  if (clean.length === 0) {
    return { count: 0, min: null, mean: null, p50: null, p95: null, p99: null, max: null };
  }
  const sorted = [...clean].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const pick = (q) => {
    if (sorted.length === 1) return sorted[0];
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

function parseBenchCliArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const opts = {
    mode: 'capture',
    api: 'wgc-monitor',
    adapter: 'auto',
    monitor: 0,
    window: '',
    hwnd: '',
    resolution: '1080p',
    fps: 60,
    bitrate: 12,
    duration: 15,
    encoder: 'auto',
    pacing: 'paced',
    wgcMode: 'auto',
    cadenceToleranceMs: 0.5,
    cadencePhaseLock: false,
    encodeTimeoutMs: 100,
    testPliSec: 0,
    rtpMtu: 1200,
    validateBitstream: false,
    validateDecode: false,
    dumpH264: '',
    preset: '',
    gameFpsBefore: null,
    gameFpsDuring: null,
    sceneLabel: '',
    outputDir: DEFAULT_REPORTS_DIR,
    binaryPath: DEFAULT_BINARY_PATH,
  };

  for (let i = 0; i < args.length; i += 1) {
    const key = String(args[i] || '');
    const next = () => (i + 1 < args.length ? String(args[++i]) : '');
    if (key === '--list') opts.mode = 'list';
    else if (key === '--mode') opts.mode = next().toLowerCase();
    else if (key === '--api') opts.api = next().toLowerCase();
    else if (key === '--adapter') opts.adapter = next();
    else if (key === '--monitor') opts.monitor = Math.max(0, Number.parseInt(next(), 10) || 0);
    else if (key === '--window') opts.window = next();
    else if (key === '--hwnd') opts.hwnd = next();
    else if (key === '--resolution') opts.resolution = next();
    else if (key === '--fps') opts.fps = Math.max(15, Math.min(240, Number.parseInt(next(), 10) || 60));
    else if (key === '--bitrate') opts.bitrate = Math.max(1, Math.min(100, Number.parseInt(next(), 10) || 12));
    else if (key === '--duration') opts.duration = Math.max(2, Math.min(3600, Number.parseInt(next(), 10) || 15));
    else if (key === '--encoder') opts.encoder = next().toLowerCase();
    else if (key === '--pacing') opts.pacing = next().toLowerCase();
    else if (key === '--wgc-mode') opts.wgcMode = next().toLowerCase();
    else if (key === '--cadence-tolerance-ms') {
      const val = Number(next());
      opts.cadenceToleranceMs = Number.isFinite(val) ? Math.max(0.25, Math.min(8.0, val)) : 0.5;
    } else if (key === '--cadence-phase-lock') {
      opts.cadencePhaseLock = true;
    } else if (key === '--encode-timeout-ms') {
      opts.encodeTimeoutMs = Math.max(20, Math.min(1000, Number.parseInt(next(), 10) || 100));
    } else if (key === '--test-pli-sec') {
      opts.testPliSec = Math.max(0, Math.min(300, Number.parseInt(next(), 10) || 0));
    } else if (key === '--rtp-mtu') {
      opts.rtpMtu = Math.max(512, Math.min(1460, Number.parseInt(next(), 10) || 1200));
    } else if (key === '--validate-bitstream') opts.validateBitstream = true;
    else if (key === '--validate-decode') {
      opts.validateBitstream = true;
      opts.validateDecode = true;
    } else if (key === '--dump-h264') {
      opts.validateBitstream = true;
      opts.dumpH264 = next();
    } else if (key === '--preset') opts.preset = next().toLowerCase();
    else if (key === '--scene') opts.sceneLabel = next();
    else if (key === '--game-fps-before') {
      const n = Number(next());
      opts.gameFpsBefore = Number.isFinite(n) && n >= 0 ? n : null;
    } else if (key === '--game-fps-during') {
      const n = Number(next());
      opts.gameFpsDuring = Number.isFinite(n) && n >= 0 ? n : null;
    } else if (key === '--output-dir') {
      opts.outputDir = path.resolve(next() || DEFAULT_REPORTS_DIR);
    } else if (key === '--binary') {
      opts.binaryPath = path.resolve(next() || DEFAULT_BINARY_PATH);
    }
  }

  return opts;
}

function validateBenchOptions(opts) {
  const errors = [];
  if (!SUPPORTED_MODES.has(opts.mode)) {
    errors.push(`Modo inválido: ${opts.mode}. Use: list, capture, convert, encode, combined ou rtp-loopback.`);
  }
  if (!SUPPORTED_APIS.has(opts.api)) {
    errors.push(`API inválida: ${opts.api}. Use: wgc-monitor, wgc-window ou dxgi.`);
  }
  if (!SUPPORTED_ENCODERS.has(opts.encoder)) {
    errors.push(`Encoder inválido: ${opts.encoder}. Use: auto, hw ou sw.`);
  }
  if (!SUPPORTED_PACING.has(opts.pacing || 'paced')) {
    errors.push(`Modo de cadência inválido: ${opts.pacing}. Use: paced ou uncapped.`);
  }
  if (!SUPPORTED_WGC_MODES.has(opts.wgcMode || 'auto')) {
    errors.push(`Modo WGC inválido: ${opts.wgcMode}. Use: auto, event ou poll.`);
  }
  if (opts.api === 'dxgi' && (opts.window || opts.hwnd)) {
    errors.push(
      'DXGI Desktop Duplication captura apenas monitores inteiros; use --api wgc-window com --window ou --hwnd para captura de janela.',
    );
  }
  if (
    opts.api === 'wgc-window' &&
    (opts.mode === 'capture' || opts.mode === 'combined' || opts.mode === 'rtp-loopback') &&
    !opts.window &&
    !opts.hwnd
  ) {
    errors.push('Modo wgc-window exige --hwnd "0x..." ou --window "<título ou processo>".');
  }
  return errors;
}

function buildNativeCliArgs(opts) {
  if (opts.mode === 'list') return ['--list'];
  const out = [
    '--mode', opts.mode,
    '--api', opts.api,
    '--adapter', String(opts.adapter || 'auto'),
    '--monitor', String(opts.monitor ?? 0),
    '--resolution', String(opts.resolution || '1080p'),
    '--fps', String(opts.fps || 60),
    '--bitrate', String(opts.bitrate || 12),
    '--duration', String(opts.duration || 15),
    '--encoder', String(opts.encoder || 'auto'),
    '--pacing', String(opts.pacing || 'paced'),
    '--wgc-mode', String(opts.wgcMode || 'auto'),
    '--encode-timeout-ms', String(opts.encodeTimeoutMs || 100),
    '--rtp-mtu', String(opts.rtpMtu || 1200),
  ];
  if (typeof opts.cadenceToleranceMs === 'number' && opts.cadenceToleranceMs !== 0.5) {
    out.push('--cadence-tolerance-ms', String(opts.cadenceToleranceMs));
  }
  if (opts.cadencePhaseLock) {
    out.push('--cadence-phase-lock');
  }
  if (opts.testPliSec && opts.testPliSec > 0) {
    out.push('--test-pli-sec', String(opts.testPliSec));
  }
  if (opts.window) {
    out.push('--window', opts.window);
  }
  if (opts.hwnd) {
    out.push('--hwnd', opts.hwnd);
  }
  if (opts.validateDecode) {
    out.push('--validate-decode');
  } else if (opts.validateBitstream) {
    out.push('--validate-bitstream');
  }
  if (opts.dumpH264) {
    out.push('--dump-h264', opts.dumpH264);
  }
  return out;
}

function sanitizeTextField(value) {
  if (typeof value !== 'string') return null;
  return value
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/[A-Za-z0-9_-]{32,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, '[REDACTED_JWT]')
    .trim();
}

function buildSanitizedReport(rawNativeResult, opts, envOverride) {
  const env = envOverride || {
    platform: process.platform,
    osRelease: os.release(),
    osVersion: typeof os.version === 'function' ? os.version() : os.release(),
    arch: process.arch,
    cpuModel: (os.cpus()[0] && os.cpus()[0].model) || 'unavailable',
    cpuLogicalCores: os.cpus().length || 1,
    totalRamGb: Number((os.totalmem() / (1024 ** 3)).toFixed(2)),
  };

  const runId = `bench-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
  const native = rawNativeResult && typeof rawNativeResult === 'object' ? rawNativeResult : {};
  const captureStage = native.capture || null;

  // Hard rule: a capture/combined/rtp-loopback run with 0 delivered frames is NEVER ok!
  let ok = Boolean(native.ok);
  let error = sanitizeTextField(native.error) || null;
  if (
    ok &&
    (opts.mode === 'capture' || opts.mode === 'combined' || opts.mode === 'rtp-loopback') &&
    captureStage &&
    typeof captureStage.apiDeliveredFrames === 'number' &&
    captureStage.apiDeliveredFrames === 0
  ) {
    ok = false;
    error =
      error ||
      'Captura entregou 0 quadros; teste marcado como falha (verifique janela/HWND alvo e se não está minimizada).';
  }

  return {
    schemaVersion: '2.3.0',
    runId,
    generatedAt: new Date().toISOString(),
    appName: 'BLACK STREAM',
    appVersion: getAppVersion(),
    stage: 'etapa-4-native-webrtc',
    diagnosticRevision: 'etapa-5-consolidated-fix',
    environment: {
      platform: env.platform,
      windowsVersion: env.osVersion || env.osRelease,
      osRelease: env.osRelease,
      arch: env.arch,
      cpuModel: sanitizeTextField(env.cpuModel),
      cpuLogicalCores: env.cpuLogicalCores,
      totalRamGb: env.totalRamGb,
    },
    configuration: {
      mode: opts.mode,
      api: opts.api,
      pacingMode: opts.pacing || 'paced',
      wgcMode: opts.wgcMode || 'auto',
      cadenceToleranceMs: typeof opts.cadenceToleranceMs === 'number' ? opts.cadenceToleranceMs : 0.5,
      cadencePhaseLock: Boolean(opts.cadencePhaseLock),
      adapterRequested: opts.adapter,
      monitorIndex: opts.monitor,
      windowQuery: sanitizeTextField(opts.window) || null,
      hwndQuery: sanitizeTextField(opts.hwnd) || null,
      resolutionRequested: opts.resolution,
      fpsRequested: opts.fps,
      bitrateMbpsRequested: opts.bitrate,
      durationSecRequested: opts.duration,
      encoderRequested: opts.encoder,
      encodeTimeoutMs: opts.encodeTimeoutMs || 100,
      testPliSec: opts.testPliSec || 0,
      rtpMtu: opts.rtpMtu || 1200,
      validateBitstream: Boolean(opts.validateBitstream),
      validateDecode: Boolean(opts.validateDecode),
      sceneLabel: sanitizeTextField(opts.sceneLabel) || null,
    },
    manualGameFps: {
      beforeTestFps: opts.gameFpsBefore,
      duringTestFps: opts.gameFpsDuring,
      note: 'Registrado manualmente pelo usuário (sem hooks ou injeção no jogo).',
    },
    ok,
    error,
    elapsedSec: typeof native.elapsedSec === 'number' ? native.elapsedSec : null,
    schedulingDiagnostics: native.schedulingDiagnostics || null,
    adapter: native.adapter || null,
    stages: {
      capture: captureStage,
      conversion: native.conversion || null,
      encode: native.encode || null,
      rtpLoopback: native.rtpLoopback || null,
    },
    resourceUsage: native.resourceUsage || null,
    availableEncoders: Array.isArray(native.availableEncoders) ? native.availableEncoders : [],
    privacyGuarantee: {
      containsTokensOrCredentials: false,
      containsCapturedImagesOrPixels: false,
      containsPersonalInfo: false,
      autoUploadedExternally: false,
    },
  };
}

function csvCell(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function reportsToCsv(reports) {
  const list = Array.isArray(reports) ? reports : [reports];
  const headers = [
    'runId',
    'generatedAt',
    'appVersion',
    'mode',
    'api',
    'pacingMode',
    'sceneLabel',
    'ok',
    'error',
    'adapterName',
    'adapterVendor',
    'adapterLuid',
    'driverVersion',
    'crossAdapterDetected',
    'resolutionRequested',
    'fpsRequested',
    'bitrateMbpsRequested',
    'gameFpsBefore',
    'gameFpsDuring',
    'captureWidth',
    'captureHeight',
    'captureMemoryPath',
    'captureApiDeliveredFps',
    'captureNewContentFps',
    'captureInterFrameP50Ms',
    'captureInterFrameP95Ms',
    'captureInterFrameP99Ms',
    'captureDroppedFrames',
    'captureAccumulatedFrameDrops',
    'capturePacingSkippedFrames',
    'captureRepeatedFrames',
    'captureStaticTimeouts',
    'captureDxgiLockHoldP50Ms',
    'captureContentActivity',
    'convertFps',
    'convertErrors',
    'convertGpuP50Ms',
    'convertGpuP95Ms',
    'convertCpuSubmitP50Ms',
    'poolPeakLeased',
    'poolTrackedReleases',
    'poolBackpressureDrops',
    'encodeName',
    'encodeHardware',
    'encodeEventDrivenMode',
    'encodeMemoryPath',
    'encodedWidth',
    'encodedHeight',
    'encodeInputFps',
    'encodeOutputThroughputFps',
    'encodeLatencyP50Ms',
    'encodeLatencyP95Ms',
    'encodeLatencyP99Ms',
    'encodeQueueWaitP50Ms',
    'encodeSubmitP50Ms',
    'encodeProcessingP50Ms',
    'encodeOutputAvailLagP50Ms',
    'encodeOutputReadP50Ms',
    'encodeInputQueueMax',
    'encodeDroppedFrames',
    'encodeBackpressureDrops',
    'encodeBitrateAvgMbps',
    'encodeBitratePeak1sMbps',
    'encodeBitrateDeviationPct',
    'encodeRolling5sMaxMbps',
    'integrityPassed',
    'integrityValidAccessUnits',
    'integritySpsWidth',
    'integritySpsHeight',
    'integrityDecodedFrames',
    'integrityBarcodeMismatches',
    'wgcEventMode',
    'wgcFrameArrivedRegisterHr',
    'wgcFrameArrivedCallbacks',
    'rtpSentFps',
    'rtpReceivedFps',
    'rtpPacketLossRate',
    'rtpJitterMs',
    'rtpIntegrityPassed',
    'schedTimerResActiveMs',
    'schedEcoQosDisabled',
    'schedIgnoreTimerResDisabled',
    'schedHighResWaitableTimer',
    'schedMainMmcssRegistered',
    'schedWorkerMmcssRegistered',
    'schedForegroundOccludedPct',
    'schedDominantForegroundProcess',
    'schedForegroundFullscreen',
    'processCpuPercent',
    'processRamWorkingSetMb',
    'processRamWorkingSetMaxMb',
    'adapterVramCurrentMb',
    'adapterVramMaxMb',
  ];

  const rows = [headers.join(',')];
  for (const r of list) {
    const cap = r.stages && r.stages.capture;
    const conv = r.stages && r.stages.conversion;
    const enc = r.stages && r.stages.encode;
    const rtp = r.stages && r.stages.rtpLoopback;
    const integ = enc && enc.integrity;
    const ad = r.adapter;
    const res = r.resourceUsage;
    const sched = r.schedulingDiagnostics;
    const vals = [
      r.runId,
      r.generatedAt,
      r.appVersion,
      r.configuration && r.configuration.mode,
      r.configuration && r.configuration.api,
      r.configuration && r.configuration.pacingMode,
      r.configuration && r.configuration.sceneLabel,
      r.ok,
      r.error,
      ad && ad.name,
      ad && ad.vendor,
      ad && ad.luid,
      ad && ad.driverVersion,
      ad && ad.crossAdapterDetected,
      r.configuration && r.configuration.resolutionRequested,
      r.configuration && r.configuration.fpsRequested,
      r.configuration && r.configuration.bitrateMbpsRequested,
      r.manualGameFps && r.manualGameFps.beforeTestFps,
      r.manualGameFps && r.manualGameFps.duringTestFps,
      cap && cap.width,
      cap && cap.height,
      cap && cap.memoryPath,
      cap && cap.apiDeliveredFps,
      cap && cap.newContentFps,
      cap && cap.interFrameMs && cap.interFrameMs.p50,
      cap && cap.interFrameMs && cap.interFrameMs.p95,
      cap && cap.interFrameMs && cap.interFrameMs.p99,
      cap && cap.droppedFrames,
      cap && cap.accumulatedFrameDrops,
      cap && cap.pacingSkippedFrames,
      cap && cap.repeatedFrames,
      cap && cap.staticWaitTimeouts,
      cap && cap.dxgiLockHoldMs && cap.dxgiLockHoldMs.p50,
      cap && cap.contentActivityClassification,
      conv && conv.convertedFps,
      conv && conv.conversionErrors,
      conv && conv.gpuTimeMs && conv.gpuTimeMs.p50,
      conv && conv.gpuTimeMs && conv.gpuTimeMs.p95,
      conv && conv.cpuSubmitMs && conv.cpuSubmitMs.p50,
      conv && conv.vramPoolPeakLeased,
      conv && conv.vramPoolTrackedReleases,
      conv && conv.vramPoolBackpressureDrops,
      enc && enc.encoderName,
      enc && enc.hardware,
      enc && enc.eventDrivenMode,
      enc && enc.memoryPath,
      enc && enc.encodedWidth,
      enc && enc.encodedHeight,
      enc && enc.inputFps,
      enc && enc.sustainedThroughputFps,
      enc && enc.frameLatencyMs && enc.frameLatencyMs.p50,
      enc && enc.frameLatencyMs && enc.frameLatencyMs.p95,
      enc && enc.frameLatencyMs && enc.frameLatencyMs.p99,
      enc && enc.queueWaitMs && enc.queueWaitMs.p50,
      enc && enc.submitDurationMs && enc.submitDurationMs.p50,
      enc && enc.encodeProcessingMs && enc.encodeProcessingMs.p50,
      enc && enc.outputAvailabilityLagMs && enc.outputAvailabilityLagMs.p50,
      enc && enc.outputReadMs && enc.outputReadMs.p50,
      enc && enc.queueDepth && enc.queueDepth.inputQueueMax,
      enc && enc.droppedFrames,
      enc && enc.backpressureDrops,
      enc && enc.actualBitrateMbpsAvg,
      enc && enc.actualBitrateMbpsPeak1s,
      enc && enc.bitrateTargetDeviationPercent,
      enc && enc.rolling5sBitrateMbps && enc.rolling5sBitrateMbps.max,
      integ && integ.passed,
      integ && integ.validAccessUnits,
      integ && integ.spsWidth,
      integ && integ.spsHeight,
      integ && integ.decodeValidation && integ.decodeValidation.decodedFrames,
      integ && integ.decodeValidation && integ.decodeValidation.barcodeMismatches,
      cap && cap.wgcEventMode,
      cap && cap.wgcFrameArrivedRegisterHr,
      cap && cap.wgcFrameArrivedCallbacks,
      rtp && rtp.sentFps,
      rtp && rtp.receivedFps,
      rtp && rtp.packetLossRate,
      rtp && rtp.rtpJitterMs,
      rtp && rtp.reconstructedIntegrityPassed,
      sched && sched.timerResolutionActiveMs,
      sched && sched.ecoQosDisabled,
      sched && sched.ignoreTimerResolutionDisabled,
      sched && sched.highResWaitableTimerAvailable,
      sched && sched.mainThreadMmcssRegistered,
      sched && sched.workerThreadMmcssRegistered,
      sched && sched.foregroundOcclusionPercent,
      sched && sched.dominantForegroundProcess,
      sched && sched.foregroundFullscreenDetected,
      res && res.processCpuPercent,
      res && res.processRamWorkingSetMb,
      res && res.ramWorkingSetTimelineMb && res.ramWorkingSetTimelineMb.max,
      res && res.adapterVramCurrentMb,
      res && res.adapterVramTimelineMb && res.adapterVramTimelineMb.max,
    ];
    rows.push(vals.map(csvCell).join(','));
  }
  return `${rows.join('\n')}\n`;
}

function writeBenchReports(reports, outputDir, prefix) {
  const list = Array.isArray(reports) ? reports : [reports];
  fs.mkdirSync(outputDir, { recursive: true });
  const baseName = prefix || (list[0] && list[0].runId) || `bench-${Date.now()}`;
  const jsonPath = path.join(outputDir, `${baseName}.json`);
  const csvPath = path.join(outputDir, `${baseName}.csv`);
  fs.writeFileSync(
    jsonPath,
    JSON.stringify(list.length === 1 ? list[0] : { runs: list }, null, 2),
    'utf8',
  );
  fs.writeFileSync(csvPath, reportsToCsv(list), 'utf8');
  return { jsonPath, csvPath };
}

function getBenchCapabilityStatus(options) {
  const platform = (options && options.platform) || process.platform;
  const binaryPath = (options && options.binaryPath) || DEFAULT_BINARY_PATH;
  if (platform !== 'win32') {
    return {
      supported: false,
      platform,
      binaryExists: false,
      binaryPath,
      reason:
        'Benchmark nativo Windows (WGC/DXGI/D3D11/MediaFoundation) só pode ser compilado e executado em Windows (win32).',
    };
  }
  const binaryExists = fs.existsSync(binaryPath);
  return {
    supported: true,
    platform,
    binaryExists,
    binaryPath,
    reason: binaryExists
      ? null
      : 'Binário nativo ainda não compilado. Execute `npm.cmd run native:bench:build` no Windows.',
  };
}

function runNativeBenchOnce(opts, execDeps) {
  const platform = (execDeps && execDeps.platform) || process.platform;
  const status = getBenchCapabilityStatus({ platform, binaryPath: opts.binaryPath });
  if (!status.supported || !status.binaryExists) {
    return {
      ok: false,
      error: status.reason,
      report: buildSanitizedReport({ ok: false, error: status.reason }, opts),
    };
  }
  const validationErrors = validateBenchOptions(opts);
  if (validationErrors.length > 0) {
    const errMsg = validationErrors.join(' ');
    return {
      ok: false,
      error: errMsg,
      report: buildSanitizedReport({ ok: false, error: errMsg }, opts),
    };
  }

  const cliArgs = buildNativeCliArgs(opts);
  const spawner = (execDeps && execDeps.spawnSync) || spawnSync;
  const res = spawner(opts.binaryPath, cliArgs, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });

  if (res.error) {
    const errMsg = `Falha ao executar black_engine_bench.exe: ${res.error.message}`;
    return {
      ok: false,
      error: errMsg,
      report: buildSanitizedReport({ ok: false, error: errMsg }, opts),
    };
  }

  const stdout = String(res.stdout || '').trim();
  const lastLine = stdout.split(/\r?\n/).filter(Boolean).pop() || '';
  let parsed = null;
  try {
    parsed = JSON.parse(lastLine);
  } catch {
    const errMsg = `Saída JSON inválida do benchmark nativo (exit=${res.status}): ${lastLine.slice(0, 240)}`;
    return {
      ok: false,
      error: errMsg,
      report: buildSanitizedReport({ ok: false, error: errMsg }, opts),
    };
  }

  if (opts.mode === 'list') {
    return { ok: Boolean(parsed.ok), raw: parsed, report: null };
  }

  const report = buildSanitizedReport(parsed, opts);
  return { ok: report.ok, error: report.error, report };
}

module.exports = {
  BENCH_DIR,
  DEFAULT_BINARY_PATH,
  DEFAULT_REPORTS_DIR,
  SUPPORTED_MODES,
  SUPPORTED_APIS,
  SUPPORTED_ENCODERS,
  SUPPORTED_PACING,
  SUPPORTED_WGC_MODES,
  computePercentiles,
  parseBenchCliArgs,
  validateBenchOptions,
  buildNativeCliArgs,
  buildSanitizedReport,
  reportsToCsv,
  writeBenchReports,
  getBenchCapabilityStatus,
  runNativeBenchOnce,
};
