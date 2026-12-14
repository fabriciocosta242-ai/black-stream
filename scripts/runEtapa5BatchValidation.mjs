#!/usr/bin/env node
/**
 * BLACK STREAM 1.0.6 — ETAPA 5 — VALIDAÇÃO CONSOLIDADA EM LOTE (WINDOWS + LIBDATACHANNEL)
 *
 * Fluxo único consolidado (11 estágios, ZERO warning DEP0190, shell sempre desativado):
 *  1. Preparo automático de dependências gratuitas (libdatachannel v0.24.7 + MbedTLS v3.6.2).
 *  2. Build nativo único (black_engine_bench.exe + black_engine_webrtc.exe).
 *  3. Verificações automatizadas do projeto (lint TypeScript + vite build + release:check + suíte tsx --test).
 *  4. Regressão curta de captura/codificação (com verificação de janela em primeiro plano).
 *  5. Loopback WebRTC nativo real (black_engine_webrtc.exe --mode self-test-loopback: DTLS-SRTP + ICE + H.264).
 *  6. Loopback WebRTC em navegador padrão real (Edge/Chrome recebendo H.264 do libdatachannel com rVFC presentedFps).
 *  7. Validação opcional em rede local (LAN) com token efêmero.
 *  8. Checkpoints guiados de dispositivo externo (outro PC e celular) — NUNCA marcados como PASSED se pulados (usa PENDING_EXTERNAL_DEVICE).
 *  9. Checkpoint honesto de áudio Opus/WASAPI (experimental-video-only; módulos WASAPI preservados).
 * 10. Checkpoint da Mini Tela F9 (telemetria real de FPS apresentado via rVFC).
 * 11. Exportação consolidada JSON/CSV/TXT + comparação de baseline + gate `--include-long`.
 *
 * Uso no Windows (PowerShell):
 *   node scripts/runEtapa5BatchValidation.mjs
 *   node scripts/runEtapa5BatchValidation.mjs --include-long
 *   node scripts/runEtapa5BatchValidation.mjs --non-interactive
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runBrowserLoopbackHarness } from './runNativeWebRtcBrowserLoopback.mjs';

const require = createRequire(import.meta.url);
const bench = require('../native/black-engine-bench/index.cjs');
const webrtcHelper = require('../native/black-engine-webrtc/index.cjs');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const ETAPA5_CONSOLIDATED_STAGES = Object.freeze([
  '1-prepare-libdatachannel-deps',
  '2-build-native-binaries',
  '3-project-lint-build-release-tests',
  '4-short-encoder-capture-regression',
  '5-native-libdatachannel-loopback',
  '6-real-browser-webrtc-loopback',
  '7-lan-browser-webrtc-optional',
  '8-external-devices-pc-and-mobile',
  '9-opus-audio-status-honest-check',
  '10-mini-tela-f9-presented-fps-check',
  '11-consolidated-report-and-long-gate',
]);

/**
 * Baseline físico informado na Etapa 5 (AMD Radeon RX 7600, 1080p60, 12 Mbps, Windows 11).
 */
export const ETAPA5_PHYSICAL_BASELINE_RX7600 = Object.freeze({
  'encode-isolated-30s': {
    label: 'Encoder isolado (programas fechados)',
    encodedFps: 60.006,
    encodeLatencyP50Ms: 14.0,
    actualBitrateMbpsAvg: 12.0,
  },
  'encode-edge-fullscreen-paused-30s': {
    label: 'Encoder isolado com Edge tela cheia + vídeo pausado (antes da correção)',
    encodedFps: 34.228,
    encodeLatencyP50Ms: 31.0,
    actualBitrateMbpsAvg: 12.0,
  },
  'wgc-edge-fullscreen-30s': {
    label: 'WGC Edge 1920x1079 tela cheia (antes da correção)',
    encodedFps: 32.632,
    encodeLatencyP50Ms: 31.0,
    actualBitrateMbpsAvg: 12.0,
  },
  'encode-chrome-youtube-30s': {
    label: 'Encoder com Chrome 1080p60 (antes da correção: 37,833–47,931 FPS)',
    encodedFps: 47.931,
    encodeLatencyP50Ms: 22.0,
    actualBitrateMbpsAvg: 12.0,
  },
  'dxgi-game-30s': {
    label: 'DXGI + Encoder com jogo aberto (Zelda TotK)',
    encodedFps: 59.916,
    encodeLatencyP50Ms: 15.0,
    actualBitrateMbpsAvg: 12.0,
  },
});

export function parseBatchCliArgs(argv = []) {
  const opts = {
    skipBuild: false,
    forceBuild: false,
    skipTests: false,
    skipWebRtc: false,
    nonInteractive: false,
    includeLong: false,
    durationSec: 30,
    webrtcDurationSec: 15,
    longDurationSec: 300,
    focusCountdownSec: 3,
    baselinePath: '',
    outputDir: bench.DEFAULT_REPORTS_DIR,
    monitor: 0,
    bitrate: 12,
    fps: 60,
    wgcWindow: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] || '');
    const next = () => (i + 1 < argv.length ? String(argv[++i]) : '');
    if (arg === '--skip-build') opts.skipBuild = true;
    else if (arg === '--force-build') opts.forceBuild = true;
    else if (arg === '--skip-tests') opts.skipTests = true;
    else if (arg === '--skip-webrtc') opts.skipWebRtc = true;
    else if (arg === '--non-interactive') opts.nonInteractive = true;
    else if (arg === '--include-long') opts.includeLong = true;
    else if (arg === '--duration') {
      opts.durationSec = Math.max(5, Math.min(180, Number.parseInt(next(), 10) || 30));
    } else if (arg === '--webrtc-duration') {
      opts.webrtcDurationSec = Math.max(5, Math.min(120, Number.parseInt(next(), 10) || 15));
    } else if (arg === '--long-duration') {
      opts.longDurationSec = Math.max(60, Math.min(1800, Number.parseInt(next(), 10) || 300));
    } else if (arg === '--countdown') {
      opts.focusCountdownSec = Math.max(0, Math.min(10, Number.parseInt(next(), 10) || 3));
    } else if (arg === '--baseline') {
      opts.baselinePath = path.resolve(next());
    } else if (arg === '--output-dir') {
      opts.outputDir = path.resolve(next() || bench.DEFAULT_REPORTS_DIR);
    } else if (arg === '--monitor') {
      opts.monitor = Math.max(0, Number.parseInt(next(), 10) || 0);
    } else if (arg === '--fps') {
      const parsedFps = Number.parseInt(next(), 10);
      if (Number.isFinite(parsedFps)) opts.fps = Math.max(15, Math.min(120, parsedFps));
    } else if (arg === '--bitrate') {
      const parsedBr = Number.parseFloat(next());
      if (Number.isFinite(parsedBr)) opts.bitrate = Math.max(2, Math.min(80, parsedBr));
    } else if (arg === '--wgc-window') {
      opts.wgcWindow = next().trim();
    }
  }
  return opts;
}

export function isBenchBinaryUpToDate(repoRoot = REPO_ROOT) {
  const binPath = path.join(repoRoot, 'native', 'black-engine-bench', 'bin', 'win32-x64', 'black_engine_bench.exe');
  const srcPath = path.join(repoRoot, 'native', 'black-engine-bench', 'src', 'bench_main.cpp');
  if (!fs.existsSync(binPath) || !fs.existsSync(srcPath)) return false;
  try {
    return fs.statSync(binPath).mtimeMs >= fs.statSync(srcPath).mtimeMs;
  } catch {
    return false;
  }
}

export function formatBrowserLoopbackSummary(browserRes) {
  const sum = browserRes?.evaluation?.summary;
  if (!sum) {
    const reasons = browserRes?.evaluation?.reasons || [];
    const helperErrs = browserRes?.helperDiagnostics?.helperErrors || [];
    const parts = [
      ...reasons,
      ...helperErrs.map((e) => `helper:${typeof e === 'string' ? e : e?.message || JSON.stringify(e)}`),
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(' | ') : 'Sem resposta do navegador';
  }
  const f = (v) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(1) : 'n/d');
  const base = `res=${sum.resolution}, enc=${f(sum.encodedFps)}, sent=${f(sum.sentFps)}, rx=${f(sum.receivedFps)}, dec=${f(sum.decodedFps)}, pres(rVFC)=${f(sum.presentedFps)} FPS, rtpTx=${sum.rtpPacketsSent ?? 'n/d'}, freezes=${sum.freezeCount ?? 'n/d'}, conn=${sum.connectionState}/${sum.iceConnectionState}`;
  const reasons = browserRes?.evaluation?.reasons || [];
  return reasons.length > 0 ? `${base} | motivos: ${reasons.join('; ')}` : base;
}

export function buildScenarioPlan(opts = {}) {
  const dur = opts.durationSec || 30;
  const longDur = opts.longDurationSec || 300;
  const monitor = opts.monitor ?? 0;
  const fps = opts.fps || 60;
  const bitrate = opts.bitrate || 12;

  const shortAutomated = [
    {
      id: 'encode-isolated-30s',
      group: 'short-automated',
      interactive: false,
      title: 'Encoder HW isolado (1080p60, 12 Mbps, baseline limpo)',
      prompt: null,
      expectedForegroundProcesses: [],
      minExpectedFps: 57.5,
      benchOpts: {
        mode: 'encode',
        api: 'dxgi',
        monitor,
        resolution: '1080p',
        fps,
        bitrate,
        duration: dur,
        encoder: 'hw',
        pacing: 'paced',
        validateBitstream: true,
        sceneLabel: 'etapa5-batch-encode-isolated',
      },
    },
    {
      id: 'dxgi-combined-30s',
      group: 'short-automated',
      interactive: false,
      title: 'Pipeline DXGI + GPU NV12 + Encoder HW (1080p60, 12 Mbps)',
      prompt: null,
      expectedForegroundProcesses: [],
      minExpectedFps: 55.0,
      benchOpts: {
        mode: 'combined',
        api: 'dxgi',
        monitor,
        resolution: '1080p',
        fps,
        bitrate,
        duration: dur,
        encoder: 'hw',
        pacing: 'paced',
        validateBitstream: true,
        sceneLabel: 'etapa5-batch-dxgi-combined',
      },
    },
    {
      id: 'dxgi-rtp-loopback-30s',
      group: 'short-automated',
      interactive: false,
      title: 'Pipeline DXGI + Encoder HW + RTP Loopback RFC 6184 + PLI',
      prompt: null,
      expectedForegroundProcesses: [],
      minExpectedFps: 55.0,
      benchOpts: {
        mode: 'rtp-loopback',
        api: 'dxgi',
        monitor,
        resolution: '1080p',
        fps,
        bitrate,
        duration: dur,
        encoder: 'hw',
        pacing: 'paced',
        testPliSec: Math.max(5, Math.floor(dur / 3)),
        validateBitstream: true,
        sceneLabel: 'etapa5-batch-dxgi-rtp-loopback',
      },
    },
  ];

  const shortInteractive = [
    {
      id: 'encode-edge-fullscreen-paused-30s',
      group: 'short-interactive',
      interactive: true,
      title: 'PROVA DE FOGO — Encoder HW isolado com Edge TELA CHEIA + vídeo PAUSADO',
      prompt:
        'Abra o Microsoft Edge em TELA CHEIA (cobrindo o terminal) com um vídeo do YouTube PAUSADO. Após pressionar Enter, clique no Edge durante a contagem regressiva de 3s para deixá-lo em foco.',
      expectedForegroundProcesses: ['msedge.exe'],
      minExpectedFps: 57.5,
      benchOpts: {
        mode: 'encode',
        api: 'dxgi',
        monitor,
        resolution: '1080p',
        fps,
        bitrate,
        duration: dur,
        encoder: 'hw',
        pacing: 'paced',
        validateBitstream: true,
        sceneLabel: 'etapa5-batch-edge-fullscreen-paused',
      },
    },
    {
      id: 'wgc-edge-fullscreen-30s',
      group: 'short-interactive',
      interactive: true,
      title: 'WGC Janela Edge tela cheia (reproduzindo vídeo 1080p60 ativo)',
      prompt:
        'Deixe o Microsoft Edge em TELA CHEIA REPRODUZINDO um vídeo 1080p60 (NÃO pausado). Clique no Edge durante a contagem regressiva.',
      expectedForegroundProcesses: ['msedge.exe'],
      minExpectedFps: 50.0,
      benchOpts: {
        mode: 'combined',
        api: 'wgc-window',
        window: 'msedge',
        monitor,
        resolution: '1080p',
        fps,
        bitrate,
        duration: dur,
        encoder: 'hw',
        pacing: 'uncapped',
        validateBitstream: true,
        sceneLabel: 'etapa5-batch-wgc-edge-fullscreen',
      },
    },
    {
      id: 'encode-chrome-youtube-30s',
      group: 'short-interactive',
      interactive: true,
      title: 'Encoder HW com Google Chrome em tela cheia + YouTube 1080p60',
      prompt:
        'Abra o Google Chrome em TELA CHEIA reproduzindo um vídeo 1080p60 no YouTube. Após pressionar Enter, clique no Chrome durante a contagem regressiva de 3s.',
      expectedForegroundProcesses: ['chrome.exe'],
      minExpectedFps: 55.0,
      benchOpts: {
        mode: 'encode',
        api: 'dxgi',
        monitor,
        resolution: '1080p',
        fps,
        bitrate,
        duration: dur,
        encoder: 'hw',
        pacing: 'paced',
        validateBitstream: true,
        sceneLabel: 'etapa5-batch-chrome-youtube',
      },
    },
    {
      id: 'dxgi-game-30s',
      group: 'short-interactive',
      interactive: true,
      title: 'Pipeline DXGI + Encoder HW com Jogo aberto (ex.: Zelda TotK Recomp)',
      prompt:
        'Abra seu jogo de teste (ex.: Zelda TotK Recomp) em tela cheia/janela sem bordas no monitor principal e clique na janela do jogo durante a contagem regressiva.',
      expectedForegroundProcesses: [],
      minExpectedFps: 57.0,
      benchOpts: {
        mode: 'combined',
        api: 'dxgi',
        monitor,
        resolution: '1080p',
        fps,
        bitrate,
        duration: dur,
        encoder: 'hw',
        pacing: 'paced',
        validateBitstream: true,
        sceneLabel: 'etapa5-batch-dxgi-game',
      },
    },
  ];

  const longScenarios = [
    {
      id: 'long-dxgi-combined',
      group: 'long-stability',
      interactive: false,
      title: `Estabilidade prolongada DXGI + Encoder HW (${longDur}s, 1080p60, 12 Mbps)`,
      prompt: null,
      expectedForegroundProcesses: [],
      minExpectedFps: 57.0,
      benchOpts: {
        mode: 'combined',
        api: 'dxgi',
        monitor,
        resolution: '1080p',
        fps,
        bitrate,
        duration: longDur,
        encoder: 'hw',
        pacing: 'paced',
        validateBitstream: true,
        sceneLabel: 'etapa5-batch-long-dxgi-combined',
      },
    },
    {
      id: 'long-dxgi-rtp-loopback',
      group: 'long-stability',
      interactive: false,
      title: `Estabilidade prolongada DXGI + RTP Loopback + PLI (${longDur}s)`,
      prompt: null,
      expectedForegroundProcesses: [],
      minExpectedFps: 57.0,
      benchOpts: {
        mode: 'rtp-loopback',
        api: 'dxgi',
        monitor,
        resolution: '1080p',
        fps,
        bitrate,
        duration: longDur,
        encoder: 'hw',
        pacing: 'paced',
        testPliSec: 30,
        validateBitstream: true,
        sceneLabel: 'etapa5-batch-long-dxgi-rtp',
      },
    },
  ];

  return { shortAutomated, shortInteractive, longScenarios };
}

/**
 * Resolve explicit CLI invocations with `shell: false` (eliminating Node.js DEP0190 forever).
 */
export function buildSafeProjectVerificationCommands(repoRoot = REPO_ROOT) {
  const testsDir = path.join(repoRoot, 'tests');
  const testFiles = fs.existsSync(testsDir)
    ? fs.readdirSync(testsDir)
        .filter((f) => f.endsWith('.test.ts'))
        .sort()
        .map((f) => path.join(testsDir, f))
    : [];

  return {
    lint: {
      executable: process.execPath,
      args: [path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit'],
    },
    build: {
      executable: process.execPath,
      args: [path.join(repoRoot, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'],
    },
    releaseCheck: {
      executable: process.execPath,
      args: [path.join(repoRoot, 'scripts', 'runOfficialReleaseCheck.cjs')],
    },
    tests: {
      executable: process.execPath,
      args: [path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'), '--test', ...testFiles],
    },
  };
}

/**
 * Avalia um relatório individual de cenário e classifica:
 *  - `criticalFailure`: aborta imediatamente o restante do lote.
 *  - `warnings`: alertas não-fatais (incluindo janela-alvo fora do primeiro plano ou vídeo estático/pausado).
 */
export function evaluateScenarioStatus(scenario, report) {
  const criticalReasons = [];
  const warnings = [];

  if (!report || !report.ok) {
    criticalReasons.push(report?.error || 'Execução do cenário retornou ok=false.');
  }

  const enc = report?.stages?.encode;
  const cap = report?.stages?.capture;
  const rtp = report?.stages?.rtpLoopback;
  const sched = report?.schedulingDiagnostics;

  if (enc) {
    if (!enc.outputFrames || enc.outputFrames === 0) {
      criticalReasons.push('Encoder produziu 0 quadros H.264.');
    }
    if (scenario.benchOpts?.encoder === 'hw' && enc.hardware === false) {
      criticalReasons.push('Encoder solicitado em HW caiu silenciosamente para software.');
    }
    if (enc.encodedWidth !== 1920 || enc.encodedHeight !== 1080) {
      criticalReasons.push(
        `Resolução codificada divergiu de 1920x1080 (${enc.encodedWidth}x${enc.encodedHeight}).`,
      );
    }
    if (enc.integrity) {
      if (!enc.integrity.passed) {
        criticalReasons.push('Validação de integridade do bitstream H.264 FALHOU.');
      }
      if ((enc.integrity.corruptSamples || 0) > 0) {
        criticalReasons.push(`Detectadas ${enc.integrity.corruptSamples} amostras H.264 corrompidas.`);
      }
    }
    if (typeof enc.sustainedThroughputFps === 'number' && scenario.minExpectedFps) {
      const isStaticContent = cap?.contentActivityClassification === 'static-or-paused-content';
      if (enc.sustainedThroughputFps < scenario.minExpectedFps) {
        if (isStaticContent) {
          warnings.push(
            `FPS codificados (${enc.sustainedThroughputFps.toFixed(3)}) refletem conteúdo estático/pausado na janela capturada (${cap.contentActivityClassification}), não defeito de throughput dinâmico.`,
          );
        } else {
          warnings.push(
            `FPS codificados (${enc.sustainedThroughputFps.toFixed(3)}) abaixo da meta (${scenario.minExpectedFps} FPS).`,
          );
        }
      }
    }
    if (typeof enc.bitrateTargetDeviationPercent === 'number' && Math.abs(enc.bitrateTargetDeviationPercent) > 25) {
      warnings.push(`Desvio de bitrate elevado (${enc.bitrateTargetDeviationPercent.toFixed(1)}%).`);
    }
  }

  if (cap) {
    if (scenario.benchOpts?.pacing === 'uncapped' && (cap.pacingSkippedFrames || 0) > 0) {
      warnings.push(
        `pacingSkippedFrames=${cap.pacingSkippedFrames} em modo uncapped (esperado 0 após correção).`,
      );
    }
  }

  if (rtp && rtp.reconstructedIntegrityPassed === false) {
    criticalReasons.push('Reconstrução RFC 6184 RTP Loopback falhou.');
  }

  // Validate real foreground target process for browser scenarios so un-focused runs are flagged honestly
  const expectedFg = Array.isArray(scenario.expectedForegroundProcesses) ? scenario.expectedForegroundProcesses : [];
  if (expectedFg.length > 0 && sched) {
    const dominant = String(sched.dominantForegroundProcess || sched.lastForegroundProcessName || '').toLowerCase();
    const matched = expectedFg.some((p) => dominant.includes(p.toLowerCase()));
    if (!matched) {
      warnings.push(
        `Janela-alvo esperada (${expectedFg.join('/')}) NÃO dominou o primeiro plano (detectado: "${dominant || 'desconhecido'}"); cenário não deve ser dado como validação definitiva de navegador em tela cheia.`,
      );
    }
  }

  if (sched && sched.foregroundOcclusionDetected && typeof sched.timerResolutionActiveMs === 'number' && sched.timerResolutionActiveMs > 2.5) {
    warnings.push(
      `Timer do Windows em ${sched.timerResolutionActiveMs} ms mesmo sob oclusão de janela cheia.`,
    );
  }

  return {
    passed: criticalReasons.length === 0 && warnings.length === 0,
    criticalFailure: criticalReasons.length > 0,
    criticalReasons,
    warnings,
  };
}

export function compareWithBaseline(currentRuns, baselineData) {
  const baselineMap = new Map();
  let baselineSource = 'physical-rx7600-etapa5-validated';

  if (baselineData && Array.isArray(baselineData.scenarios)) {
    baselineSource = baselineData.batchId || 'previous-batch-json';
    for (const item of baselineData.scenarios) {
      if (item && item.scenarioId && item.report?.stages?.encode) {
        baselineMap.set(item.scenarioId, {
          encodedFps: item.report.stages.encode.sustainedThroughputFps ?? null,
          encodeLatencyP50Ms: item.report.stages.encode.frameLatencyMs?.p50 ?? null,
          encodeProcessingP50Ms: item.report.stages.encode.encodeProcessingMs?.p50 ?? null,
          actualBitrateMbpsAvg: item.report.stages.encode.actualBitrateMbpsAvg ?? null,
        });
      }
    }
  } else {
    for (const [id, metrics] of Object.entries(ETAPA5_PHYSICAL_BASELINE_RX7600)) {
      baselineMap.set(id, metrics);
    }
  }

  const comparisons = [];
  let regressionsCount = 0;
  let improvementsCount = 0;

  for (const run of currentRuns) {
    if (run.skipped || !run.report?.stages?.encode) continue;
    const base = baselineMap.get(run.scenarioId);
    if (!base) continue;

    const enc = run.report.stages.encode;
    const curFps = typeof enc.sustainedThroughputFps === 'number' ? enc.sustainedThroughputFps : null;
    const curLat = typeof enc.frameLatencyMs?.p50 === 'number' ? enc.frameLatencyMs.p50 : null;
    const fpsDelta = curFps !== null && typeof base.encodedFps === 'number' ? Number((curFps - base.encodedFps).toFixed(3)) : null;
    const latencyDeltaMs =
      curLat !== null && typeof base.encodeLatencyP50Ms === 'number'
        ? Number((curLat - base.encodeLatencyP50Ms).toFixed(3))
        : null;

    const regressionReasons = [];
    if (fpsDelta !== null && fpsDelta <= -2.0) {
      regressionReasons.push(`Queda de ${Math.abs(fpsDelta).toFixed(2)} FPS vs baseline (${base.encodedFps} -> ${curFps}).`);
    }
    if (latencyDeltaMs !== null && latencyDeltaMs >= 4.0) {
      regressionReasons.push(`Aumento de latência p50 em +${latencyDeltaMs.toFixed(2)} ms (${base.encodeLatencyP50Ms} -> ${curLat} ms).`);
    }
    if ((enc.integrity?.corruptSamples || 0) > 0) {
      regressionReasons.push(`Amostras corrompidas detectadas (${enc.integrity.corruptSamples}).`);
    }

    const isRegression = regressionReasons.length > 0;
    const isImprovement = !isRegression && ((fpsDelta !== null && fpsDelta >= 2.0) || (latencyDeltaMs !== null && latencyDeltaMs <= -4.0));
    if (isRegression) regressionsCount += 1;
    if (isImprovement) improvementsCount += 1;

    comparisons.push({
      scenarioId: run.scenarioId,
      baselineFps: base.encodedFps ?? null,
      currentFps: curFps,
      fpsDelta,
      baselineLatencyP50Ms: base.encodeLatencyP50Ms ?? null,
      currentLatencyP50Ms: curLat,
      latencyDeltaMs,
      status: isRegression ? 'REGRESSION' : isImprovement ? 'IMPROVEMENT' : 'STABLE',
      regressionReasons,
    });
  }

  return {
    baselineSource,
    regressionsCount,
    improvementsCount,
    comparisons,
  };
}

function csvCell(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

export function buildConsolidatedCsv(batchResult) {
  const headers = [
    'batchId',
    'scenarioId',
    'group',
    'skipped',
    'ok',
    'criticalFailure',
    'encodedFps',
    'inputFps',
    'bitrateAvgMbps',
    'frameLatencyP50Ms',
    'queueWaitP50Ms',
    'submitP50Ms',
    'encodeProcessingP50Ms',
    'outputAvailLagP50Ms',
    'outputReadP50Ms',
    'eventDrivenMode',
    'accumulatedFrameDrops',
    'pacingSkippedFrames',
    'dxgiLockHoldP50Ms',
    'contentActivity',
    'backpressureDrops',
    'corruptSamples',
    'timerResActiveMs',
    'ecoQosDisabled',
    'ignoreTimerResDisabled',
    'highResTimer',
    'mainMmcss',
    'workerMmcss',
    'dominantFgProcess',
    'fgFullscreen',
    'fgOccludedPct',
    'baselineFpsDelta',
    'baselineStatus',
  ];

  const compMap = new Map((batchResult.baselineComparison?.comparisons || []).map((c) => [c.scenarioId, c]));
  const rows = [headers.join(',')];

  for (const s of batchResult.scenarios || []) {
    const r = s.report;
    const enc = r?.stages?.encode;
    const cap = r?.stages?.capture;
    const sched = r?.schedulingDiagnostics;
    const comp = compMap.get(s.scenarioId);
    const vals = [
      batchResult.batchId,
      s.scenarioId,
      s.group,
      Boolean(s.skipped),
      r ? Boolean(r.ok) : '',
      Boolean(s.evaluation?.criticalFailure),
      enc?.sustainedThroughputFps ?? '',
      enc?.inputFps ?? '',
      enc?.actualBitrateMbpsAvg ?? '',
      enc?.frameLatencyMs?.p50 ?? '',
      enc?.queueWaitMs?.p50 ?? '',
      enc?.submitDurationMs?.p50 ?? '',
      enc?.encodeProcessingMs?.p50 ?? '',
      enc?.outputAvailabilityLagMs?.p50 ?? '',
      enc?.outputReadMs?.p50 ?? '',
      enc?.eventDrivenMode ?? '',
      cap?.accumulatedFrameDrops ?? '',
      cap?.pacingSkippedFrames ?? '',
      cap?.dxgiLockHoldMs?.p50 ?? '',
      cap?.contentActivityClassification ?? '',
      enc?.backpressureDrops ?? '',
      enc?.integrity?.corruptSamples ?? '',
      sched?.timerResolutionActiveMs ?? '',
      sched?.ecoQosDisabled ?? '',
      sched?.ignoreTimerResolutionDisabled ?? '',
      sched?.highResWaitableTimerAvailable ?? '',
      sched?.mainThreadMmcssTask ?? '',
      sched?.workerThreadMmcssTask ?? '',
      sched?.dominantForegroundProcess ?? sched?.lastForegroundProcessName ?? '',
      sched?.foregroundFullscreenDetected ?? '',
      sched?.foregroundOcclusionPercent ?? '',
      comp?.fpsDelta ?? '',
      comp?.status ?? '',
    ];
    rows.push(vals.map(csvCell).join(','));
  }

  return `${rows.join('\n')}\n`;
}

export function buildReadableSummary(batchResult) {
  const lines = [];
  lines.push('===============================================================================');
  lines.push('BLACK STREAM 1.0.6 — ETAPA 5 — RELATÓRIO CONSOLIDADO DE VALIDAÇÃO EM LOTE (NATIVE + LIBDATACHANNEL)');
  lines.push('===============================================================================');
  lines.push(`Batch ID: ${batchResult.batchId}`);
  lines.push(`Data: ${batchResult.generatedAt}`);
  lines.push(`Plataforma: ${batchResult.platform} | Status geral: ${batchResult.overallStatus}`);
  lines.push(
    `Deps: ${batchResult.depsStep?.status || 'n/d'} | Build bench: ${batchResult.buildStep.status} | Build WebRTC: ${batchResult.webrtcBuildStep?.status || 'n/d'} | Verificações/Testes: ${batchResult.testsStep.status}`,
  );
  if (batchResult.abortedDueToCriticalFailure) {
    lines.push(`ABORTADO POR FALHA CRÍTICA: ${batchResult.abortReason}`);
  }
  lines.push('');
  lines.push('--- CENÁRIOS DE CAPTURA / CODIFICAÇÃO ---');
  for (const s of batchResult.scenarios || []) {
    if (s.skipped) {
      lines.push(`[PULADO] ${s.scenarioId} — ${s.title}`);
      continue;
    }
    const enc = s.report?.stages?.encode;
    const cap = s.report?.stages?.capture;
    const sched = s.report?.schedulingDiagnostics;
    const statusTag = s.evaluation?.criticalFailure
      ? 'FALHA CRÍTICA'
      : s.evaluation?.warnings?.length
        ? 'ALERTA'
        : 'APROVADO';
    lines.push(`[${statusTag}] ${s.scenarioId} — ${s.title}`);
    if (enc) {
      lines.push(
        `  FPS Out/In: ${enc.sustainedThroughputFps}/${enc.inputFps} | Bitrate: ${enc.actualBitrateMbpsAvg} Mbps | Modo: ${enc.eventDrivenMode || 'n/d'} | Corruptos: ${enc.integrity?.corruptSamples ?? 'n/d'}`,
      );
      lines.push(
        `  Latência p50 (ms): Total=${enc.frameLatencyMs?.p50 ?? 'n/d'} | Wait=${enc.queueWaitMs?.p50 ?? 'n/d'} | Submit=${enc.submitDurationMs?.p50 ?? 'n/d'} | EncodeProc=${enc.encodeProcessingMs?.p50 ?? 'n/d'} | Read=${enc.outputReadMs?.p50 ?? 'n/d'}`,
      );
    }
    if (cap) {
      lines.push(
        `  Captura: ${cap.width}x${cap.height} | API FPS=${cap.apiDeliveredFps} | DXGI Hold p50=${cap.dxgiLockHoldMs?.p50 ?? 'n/d'}ms | Atividade=${cap.contentActivityClassification || 'n/d'} | Acumulados=${cap.accumulatedFrameDrops ?? 0} | PacingSkips=${cap.pacingSkippedFrames ?? 0}`,
      );
    }
    if (sched) {
      lines.push(
        `  Scheduling Win11: Timer=${sched.timerResolutionActiveMs ?? 'n/d'}ms | FG=${sched.dominantForegroundProcess || sched.lastForegroundProcessName || 'none'} (Fullscreen=${sched.foregroundFullscreenDetected ? 'SIM' : 'NÃO'}, Occl=${sched.foregroundOcclusionPercent ?? 0}%)`,
      );
    }
    for (const reason of s.evaluation?.criticalReasons || []) {
      lines.push(`  [CRÍTICO] ${reason}`);
    }
    for (const warn of s.evaluation?.warnings || []) {
      lines.push(`  [ALERTA] ${warn}`);
    }
  }

  if (batchResult.webrtcStages) {
    lines.push('');
    lines.push('--- ESTÁGIOS WEBRTC REAL (LIBDATACHANNEL) & CHECKPOINTS ---');
    for (const [key, item] of Object.entries(batchResult.webrtcStages)) {
      lines.push(`  [${item.status}] ${key}: ${item.summary || ''}`);
    }
  }

  const comp = batchResult.baselineComparison;
  if (comp && comp.comparisons.length > 0) {
    lines.push('');
    lines.push(`--- COMPARAÇÃO COM BASELINE (${comp.baselineSource}) ---`);
    lines.push(`Regressões: ${comp.regressionsCount} | Melhorias: ${comp.improvementsCount}`);
    for (const c of comp.comparisons) {
      const sign = c.fpsDelta !== null && c.fpsDelta >= 0 ? '+' : '';
      lines.push(
        `  [${c.status}] ${c.scenarioId}: FPS ${c.baselineFps ?? 'n/d'} -> ${c.currentFps ?? 'n/d'} (${c.fpsDelta !== null ? `${sign}${c.fpsDelta}` : 'n/d'}) | Lat p50 ${c.baselineLatencyP50Ms ?? 'n/d'} -> ${c.currentLatencyP50Ms ?? 'n/d'} ms`,
      );
      for (const r of c.regressionReasons) {
        lines.push(`    -> REGRESSÃO: ${r}`);
      }
    }
  }

  lines.push('===============================================================================');
  return `${lines.join('\n')}\n`;
}

function findLatestBaselineJson(outputDir) {
  if (!fs.existsSync(outputDir)) return null;
  const files = fs
    .readdirSync(outputDir)
    .filter((f) => /^etapa5-batch-.*\.json$/.test(f))
    .sort()
    .reverse();
  if (files.length === 0) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(outputDir, files[0]), 'utf8'));
  } catch {
    return null;
  }
}

async function promptUserInteractive(questionText) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(questionText, (answer) => {
      rl.close();
      resolve(String(answer || '').trim().toLowerCase());
    });
  });
}

async function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runNodeCommandNoShell(executable, args) {
  return spawnSync(executable, args, {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    shell: false,
    windowsHide: true,
  });
}

async function runBatchMain() {
  const opts = parseBatchCliArgs(process.argv.slice(2));
  const batchId = `etapa5-batch-${new Date().toISOString().replace(/[:.]/g, '-')}`;

  const batchResult = {
    schemaVersion: '2.0.0',
    batchId,
    generatedAt: new Date().toISOString(),
    appVersion: '1.0.6',
    platform: process.platform,
    overallStatus: 'IN_PROGRESS',
    abortedDueToCriticalFailure: false,
    abortReason: null,
    depsStep: { status: 'skipped', durationMs: 0, error: null },
    buildStep: { status: 'skipped', durationMs: 0, error: null },
    webrtcBuildStep: { status: 'skipped', durationMs: 0, error: null },
    testsStep: { status: 'skipped', durationMs: 0, error: null },
    scenarios: [],
    webrtcStages: {
      nativeLibdatachannelLoopback: { status: 'NOT_RUN', summary: 'Pendente', data: null },
      realBrowserWebRtcLoopback: { status: 'NOT_RUN', summary: 'Pendente (synthetic)', data: null },
      realBrowserWebRtcDxgiLoopback: { status: 'NOT_RUN', summary: 'Pendente (DXGI)', data: null },
      realBrowserWebRtcWgcWindowLoopback: { status: 'NOT_RUN', summary: 'Opcional (janela WGC real)', data: null },
      lanBrowserWebRtc: { status: 'PENDING_EXTERNAL_DEVICE', summary: 'Não executado neste lote.', data: null },
      externalPcViewer: { status: 'PENDING_EXTERNAL_DEVICE', summary: 'Requer validação física em outro PC.', data: null },
      externalMobileViewer: { status: 'PENDING_EXTERNAL_DEVICE', summary: 'Requer validação física em celular.', data: null },
      opusAudioIntegration: {
        status: 'EXPERIMENTAL_VIDEO_ONLY',
        summary: 'Transporte nativo Etapa 5 é explicitamente somente vídeo; módulos WASAPI preservados intactos para etapa Opus.',
        data: null,
      },
      miniTelaF9PresentedFps: {
        status: 'PENDING_PHYSICAL_CONFIRMATION',
        summary: 'PresentedFrameTimingTracker (rVFC) integrado em WatchView.tsx; aguardando confirmação visual física com jogo aberto.',
        data: null,
      },
    },
    baselineComparison: null,
  };

  console.log('\n===============================================================================');
  console.log('BLACK STREAM 1.0.6 — ETAPA 5 — VALIDAÇÃO CONSOLIDADA (11 ESTÁGIOS)');
  console.log('===============================================================================');

  if (process.platform !== 'win32') {
    batchResult.overallStatus = 'ABORTED_NON_WINDOWS';
    batchResult.abortedDueToCriticalFailure = true;
    batchResult.abortReason =
      'Este script executa build MSVC/CMake e validação física D3D11/WGC/DXGI/libdatachannel exclusivamente no Windows (win32).';
    console.error(`[ERRO] ${batchResult.abortReason}`);
    process.exit(1);
  }

  let baselineData = null;
  if (opts.baselinePath && fs.existsSync(opts.baselinePath)) {
    try {
      baselineData = JSON.parse(fs.readFileSync(opts.baselinePath, 'utf8'));
    } catch {
      baselineData = null;
    }
  } else {
    baselineData = findLatestBaselineJson(opts.outputDir);
  }

  const persistAndFinish = (exitCode) => {
    batchResult.baselineComparison = compareWithBaseline(batchResult.scenarios, baselineData);
    fs.mkdirSync(opts.outputDir, { recursive: true });
    const jsonPath = path.join(opts.outputDir, `${batchId}.json`);
    const csvPath = path.join(opts.outputDir, `${batchId}.csv`);
    const txtPath = path.join(opts.outputDir, `${batchId}.txt`);
    const summaryText = buildReadableSummary(batchResult);
    fs.writeFileSync(jsonPath, JSON.stringify(batchResult, null, 2), 'utf8');
    fs.writeFileSync(csvPath, buildConsolidatedCsv(batchResult), 'utf8');
    fs.writeFileSync(txtPath, summaryText, 'utf8');
    console.log('\n' + summaryText);
    console.log(`Relatórios salvos:\n  JSON: ${jsonPath}\n  CSV:  ${csvPath}\n  TXT:  ${txtPath}`);
    process.exit(exitCode);
  };

  // [1/11] Preparo automático de dependências gratuitas (libdatachannel + MbedTLS)
  if (!opts.skipBuild && !opts.skipWebRtc) {
    console.log('\n[1/11] Preparando dependências gratuitas (libdatachannel v0.24.7 + MbedTLS v3.6.2)...');
    const t0 = Date.now();
    const depRes = runNodeCommandNoShell(process.execPath, [path.join(REPO_ROOT, 'scripts', 'prepareLibDataChannel.mjs')]);
    batchResult.depsStep.durationMs = Date.now() - t0;
    if (depRes.status !== 0) {
      batchResult.depsStep.status = 'failed';
      batchResult.depsStep.error = `prepareLibDataChannel.mjs retornou código ${depRes.status}`;
      batchResult.overallStatus = 'FAILED_DEPS';
      batchResult.abortedDueToCriticalFailure = true;
      batchResult.abortReason = batchResult.depsStep.error;
      persistAndFinish(1);
      return;
    }
    batchResult.depsStep.status = 'passed';
  }

  // [2/11] Build nativo incremental (black_engine_bench.exe + black_engine_webrtc.exe)
  if (!opts.skipBuild) {
    if (!opts.forceBuild && isBenchBinaryUpToDate(REPO_ROOT)) {
      console.log('\n[2/11] black_engine_bench.exe já está atualizado (use --force-build para recompilar).');
      batchResult.buildStep.status = 'up-to-date';
    } else {
      console.log('\n[2/11] Compilando black_engine_bench.exe...');
      const t0 = Date.now();
      const buildBenchRes = runNodeCommandNoShell(process.execPath, [path.join(REPO_ROOT, 'scripts', 'buildBlackEngineBench.mjs')]);
      batchResult.buildStep.durationMs = Date.now() - t0;
      if (buildBenchRes.status !== 0) {
        batchResult.buildStep.status = 'failed';
        batchResult.buildStep.error = `buildBlackEngineBench.mjs retornou código ${buildBenchRes.status}`;
        batchResult.overallStatus = 'FAILED_BUILD';
        batchResult.abortedDueToCriticalFailure = true;
        batchResult.abortReason = batchResult.buildStep.error;
        persistAndFinish(1);
        return;
      }
      batchResult.buildStep.status = 'passed';
    }

    if (!opts.skipWebRtc) {
      console.log('\n[2/11] Verificando/compilando black_engine_webrtc.exe (libdatachannel C++17 + MbedTLS pré-compilado)...');
      const t1 = Date.now();
      const webrtcBuildArgs = [path.join(REPO_ROOT, 'scripts', 'buildBlackEngineWebRtc.mjs'), '--no-prepare-deps'];
      if (opts.forceBuild) webrtcBuildArgs.push('--force');
      const buildWebRtcRes = runNodeCommandNoShell(process.execPath, webrtcBuildArgs);
      batchResult.webrtcBuildStep.durationMs = Date.now() - t1;
      if (buildWebRtcRes.status !== 0) {
        batchResult.webrtcBuildStep.status = 'failed';
        batchResult.webrtcBuildStep.error = `buildBlackEngineWebRtc.mjs retornou código ${buildWebRtcRes.status}`;
        batchResult.overallStatus = 'FAILED_WEBRTC_BUILD';
        batchResult.abortedDueToCriticalFailure = true;
        batchResult.abortReason = batchResult.webrtcBuildStep.error;
        persistAndFinish(1);
        return;
      }
      batchResult.webrtcBuildStep.status = 'passed';
    }
  }

  // [3/11] Verificações automatizadas do projeto (shell sempre desativado -> ZERO DEP0190)
  if (!opts.skipTests) {
    console.log('\n[3/11] Executando lint + build Web + release:check + testes automatizados (sem DEP0190)...');
    const t0 = Date.now();
    const cmds = buildSafeProjectVerificationCommands(REPO_ROOT);
    for (const [stepName, cmd] of Object.entries(cmds)) {
      const res = runNodeCommandNoShell(cmd.executable, cmd.args);
      if (res.status !== 0) {
        batchResult.testsStep.durationMs = Date.now() - t0;
        batchResult.testsStep.status = 'failed';
        batchResult.testsStep.error = `Verificação "${stepName}" falhou (exit=${res.status})`;
        batchResult.overallStatus = 'FAILED_TESTS';
        batchResult.abortedDueToCriticalFailure = true;
        batchResult.abortReason = batchResult.testsStep.error;
        persistAndFinish(1);
        return;
      }
    }
    batchResult.testsStep.durationMs = Date.now() - t0;
    batchResult.testsStep.status = 'passed';
  }

  // [4/11] Cenários curtos de regressão (captura + codificação + validação de foco)
  const plan = buildScenarioPlan(opts);
  const shortQueue = opts.nonInteractive
    ? plan.shortAutomated
    : [...plan.shortAutomated, ...plan.shortInteractive];

  console.log(`\n[4/11] Executando ${shortQueue.length} cenários curtos de captura/codificação (${opts.durationSec}s cada)...`);
  for (const scenario of shortQueue) {
    if (scenario.interactive) {
      console.log(`\n-------------------------------------------------------------------------------`);
      console.log(`CENÁRIO INTERATIVO: ${scenario.title}`);
      console.log(`INSTRUÇÃO: ${scenario.prompt}`);
      const ans = await promptUserInteractive('Pressione [ENTER] para iniciar ou digite "p" para pular: ');
      if (ans === 'p' || ans === 's' || ans === 'skip') {
        batchResult.scenarios.push({
          scenarioId: scenario.id,
          group: scenario.group,
          title: scenario.title,
          skipped: true,
          report: null,
          evaluation: null,
        });
        continue;
      }
      if (opts.focusCountdownSec > 0) {
        console.log(`Iniciando em ${opts.focusCountdownSec}s — clique na janela alvo agora...`);
        await sleepMs(opts.focusCountdownSec * 1000);
      }
    } else {
      console.log(`\n>>> [AUTO] ${scenario.title}...`);
    }

    const runOpts = { ...bench.parseBenchCliArgs([]), ...scenario.benchOpts };
    const execRes = bench.runNativeBenchOnce(runOpts);
    const evaluation = evaluateScenarioStatus(scenario, execRes.report);

    batchResult.scenarios.push({
      scenarioId: scenario.id,
      group: scenario.group,
      title: scenario.title,
      skipped: false,
      report: execRes.report,
      evaluation,
    });

    const enc = execRes.report?.stages?.encode;
    console.log(
      `  Resultado: ${evaluation.criticalFailure ? 'FALHA CRÍTICA' : evaluation.warnings.length ? 'ALERTA' : 'APROVADO'} | Out FPS: ${enc?.sustainedThroughputFps ?? 'n/d'} | Lat p50: ${enc?.frameLatencyMs?.p50 ?? 'n/d'} ms`,
    );

    if (evaluation.criticalFailure) {
      batchResult.overallStatus = 'ABORTED_CRITICAL_FAILURE';
      batchResult.abortedDueToCriticalFailure = true;
      batchResult.abortReason = `Falha crítica no cenário ${scenario.id}: ${evaluation.criticalReasons.join(' | ')}`;
      persistAndFinish(1);
      return;
    }
  }

  // [5/11] Loopback WebRTC nativo real (libdatachannel C++ Sender <-> Receiver)
  if (!opts.skipWebRtc) {
    const probe = webrtcHelper.probeNativeWebRtcHelper({ rootDir: REPO_ROOT });
    if (probe.available) {
      console.log(`\n[5/11] Executando loopback WebRTC nativo real (libdatachannel DTLS-SRTP + ICE + H.264, ${opts.webrtcDurationSec}s)...`);
      const lbArgs = webrtcHelper.buildSelfTestLoopbackArgs({
        source: 'synthetic',
        width: 1920,
        height: 1080,
        fps: opts.fps,
        bitrateMbps: opts.bitrate,
        durationSec: opts.webrtcDurationSec,
      });
      const lbRes = spawnSync(probe.binaryPath, lbArgs, {
        cwd: path.dirname(probe.binaryPath),
        encoding: 'utf8',
        shell: false,
        windowsHide: true,
      });
      const lastLine = String(lbRes.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
      const lbJson = webrtcHelper.parseJsonLine(lastLine);
      if (lbRes.status === 0 && lbJson && lbJson.ok) {
        batchResult.webrtcStages.nativeLibdatachannelLoopback = {
          status: 'PASSED',
          summary: `DTLS/ICE OK (${lbJson.iceRouteType}), enc=${lbJson.encodedFps} FPS, sent=${lbJson.sentFps ?? 'n/d'} FPS, rx=${lbJson.receivedFps} FPS, rtpTx=${lbJson.rtpPacketsSent ?? 'n/d'}, rtpRx=${lbJson.rtpPacketsReceived ?? 'n/d'}, ${lbJson.receivedBitrateMbps} Mbps, corrupt=${lbJson.corruptFrames}`,
          data: lbJson,
        };
      } else {
        batchResult.webrtcStages.nativeLibdatachannelLoopback = {
          status: 'FAILED',
          summary: `Falha no loopback WebRTC nativo (exit=${lbRes.status}): ${lbJson?.error || lastLine}`,
          data: lbJson,
        };
        batchResult.overallStatus = 'ABORTED_CRITICAL_FAILURE';
        batchResult.abortedDueToCriticalFailure = true;
        batchResult.abortReason = batchResult.webrtcStages.nativeLibdatachannelLoopback.summary;
        persistAndFinish(1);
        return;
      }

      // [6/11] Loopback WebRTC em navegador real (synthetic + DXGI + opcional WGC janela)
      console.log('\n[6/11-A] Executando validação WebRTC real em navegador padrão (fonte: synthetic D3D11 DEFAULT)...');
      const browserSynthRes = await runBrowserLoopbackHarness({
        source: 'synthetic',
        durationSec: opts.webrtcDurationSec,
        fps: opts.fps,
        bitrateMbps: opts.bitrate,
        lan: false,
        launchBrowser: true,
      });
      batchResult.webrtcStages.realBrowserWebRtcLoopback = {
        status: browserSynthRes.ok ? 'PASSED' : 'FAILED',
        summary: formatBrowserLoopbackSummary(browserSynthRes),
        data: browserSynthRes,
      };

      console.log('\n[6/11-B] Executando validação WebRTC real em navegador padrão (fonte: DXGI monitor ao vivo)...');
      const browserDxgiRes = await runBrowserLoopbackHarness({
        source: 'dxgi',
        monitor: opts.monitor,
        durationSec: opts.webrtcDurationSec,
        fps: opts.fps,
        bitrateMbps: opts.bitrate,
        lan: false,
        launchBrowser: true,
      });
      batchResult.webrtcStages.realBrowserWebRtcDxgiLoopback = {
        status: browserDxgiRes.ok ? 'PASSED' : 'FAILED',
        summary: formatBrowserLoopbackSummary(browserDxgiRes),
        data: browserDxgiRes,
      };

      let targetWgcWindow = opts.wgcWindow;
      if (!targetWgcWindow && !opts.nonInteractive) {
        const wgcAns = await promptUserInteractive(
          '\n[6/11-C] Deseja testar captura WGC real de janela via WebRTC? Digite parte do título/processo (ex.: msedge ou Zelda) ou [ENTER] para pular: ',
        );
        if (wgcAns && wgcAns !== 'p' && wgcAns !== 'n') {
          targetWgcWindow = wgcAns;
        }
      }
      if (targetWgcWindow) {
        console.log(`\n[6/11-C] Executando validação WebRTC real em navegador padrão (fonte: wgc-window "${targetWgcWindow}")...`);
        const browserWgcRes = await runBrowserLoopbackHarness({
          source: 'wgc-window',
          window: targetWgcWindow,
          durationSec: opts.webrtcDurationSec,
          fps: opts.fps,
          bitrateMbps: opts.bitrate,
          lan: false,
          launchBrowser: true,
        });
        batchResult.webrtcStages.realBrowserWebRtcWgcWindowLoopback = {
          status: browserWgcRes.ok ? 'PASSED' : 'FAILED',
          summary: formatBrowserLoopbackSummary(browserWgcRes),
          data: browserWgcRes,
        };
      }

      // [7/11 & 8/11] LAN / Outro PC / Celular (guiado; NUNCA marcado como PASSED se pulado!)
      if (!opts.nonInteractive) {
        const lanAns = await promptUserInteractive(
          '\n[7/11] Deseja testar agora em LAN (outro PC ou celular na mesma rede)? Digite "s" para abrir servidor LAN ou [ENTER] para manter como PENDING_EXTERNAL_DEVICE: ',
        );
        if (lanAns === 's' || lanAns === 'sim') {
          const lanRes = await runBrowserLoopbackHarness({
            source: 'dxgi',
            monitor: opts.monitor,
            durationSec: opts.webrtcDurationSec,
            fps: opts.fps,
            bitrateMbps: opts.bitrate,
            lan: true,
            launchBrowser: false,
          });
          batchResult.webrtcStages.lanBrowserWebRtc = {
            status: lanRes.ok ? 'PASSED' : 'FAILED',
            summary: `LAN ${formatBrowserLoopbackSummary(lanRes)}`,
            data: lanRes,
          };
        }
      }
    } else {
      batchResult.webrtcStages.nativeLibdatachannelLoopback = {
        status: 'SKIPPED_BINARY_MISSING',
        summary: `black_engine_webrtc.exe não encontrado (${probe.reason}).`,
        data: null,
      };
    }
  }

  // [11/11] Gate de cenários prolongados (--include-long): exige aprovação dos cenários curtos E dos loopbacks WebRTC
  const anyShortWarning = batchResult.scenarios.some(
    (s) => !s.skipped && (s.evaluation?.criticalFailure || (s.evaluation?.warnings?.length || 0) > 0),
  );
  const anyShortWebRtcFailure = [
    batchResult.webrtcStages.nativeLibdatachannelLoopback,
    batchResult.webrtcStages.realBrowserWebRtcLoopback,
    batchResult.webrtcStages.realBrowserWebRtcDxgiLoopback,
    batchResult.webrtcStages.realBrowserWebRtcWgcWindowLoopback,
  ].some((st) => st && st.status === 'FAILED');

  if (opts.includeLong) {
    if (anyShortWarning || anyShortWebRtcFailure) {
      console.log(
        '\n[11/11] Cenários prolongados PULADOS automaticamente porque houve alertas/falhas nos cenários curtos ou no WebRTC real.',
      );
    } else {
      console.log(`\n[11/11] Executando cenários prolongados (${opts.longDurationSec}s)...`);
      for (const scenario of plan.longScenarios) {
        console.log(`\n>>> [LONGO] ${scenario.title}...`);
        const runOpts = { ...bench.parseBenchCliArgs([]), ...scenario.benchOpts };
        const execRes = bench.runNativeBenchOnce(runOpts);
        const evaluation = evaluateScenarioStatus(scenario, execRes.report);
        batchResult.scenarios.push({
          scenarioId: scenario.id,
          group: scenario.group,
          title: scenario.title,
          skipped: false,
          report: execRes.report,
          evaluation,
        });
        if (evaluation.criticalFailure) {
          batchResult.overallStatus = 'ABORTED_CRITICAL_FAILURE';
          batchResult.abortedDueToCriticalFailure = true;
          batchResult.abortReason = `Falha crítica no cenário longo ${scenario.id}: ${evaluation.criticalReasons.join(' | ')}`;
          persistAndFinish(1);
          return;
        }
      }
    }
  }

  const hasWarnings = batchResult.scenarios.some(
    (s) => !s.skipped && (s.evaluation?.warnings?.length || 0) > 0,
  );
  const hasWebRtcFailure = Object.values(batchResult.webrtcStages).some((s) => s.status === 'FAILED');
  batchResult.overallStatus = hasWebRtcFailure
    ? 'PASSED_WITH_WEBRTC_WARNINGS'
    : hasWarnings
      ? 'PASSED_WITH_WARNINGS'
      : 'PASSED';
  persistAndFinish(0);
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectEntry) {
  runBatchMain().catch((err) => {
    console.error('[BLACK ENGINE BATCH] Erro inesperado:', err);
    process.exit(1);
  });
}
