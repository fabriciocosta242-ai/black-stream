#!/usr/bin/env node
/**
 * BLACK STREAM — BLACK ENGINE NATIVE (Etapa 3 de 7)
 * CLI entrypoint for `npm.cmd run native:bench`.
 *
 * Examples (PowerShell on Windows):
 *   npm.cmd run native:bench -- --list
 *   npm.cmd run native:bench -- --mode capture --api dxgi --monitor 0 --fps 60 --duration 20
 *   npm.cmd run native:bench -- --mode capture --api wgc-window --hwnd 0x00120456 --fps 60 --duration 20
 *   npm.cmd run native:bench -- --mode convert --resolution 1080p --fps 60 --duration 20
 *   npm.cmd run native:bench -- --mode encode --resolution 1080p --fps 60 --bitrate 12 --duration 20 --validate-decode
 *   npm.cmd run native:bench -- --mode combined --api dxgi --monitor 0 --resolution 1080p --fps 60 --bitrate 12 --pacing paced --duration 300 --validate-bitstream
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const bench = require('../native/black-engine-bench/index.cjs');

const opts = bench.parseBenchCliArgs(process.argv.slice(2));

function printSummary(report) {
  const ad = report.adapter;
  const cap = report.stages?.capture;
  const conv = report.stages?.conversion;
  const enc = report.stages?.encode;
  const rtp = report.stages?.rtpLoopback;
  const res = report.resourceUsage;
  const sched = report.schedulingDiagnostics;

  console.log('\n=== BLACK ENGINE NATIVE (ETAPA 5 — CONSOLIDADO) — RESUMO DA EXECUÇÃO ===');
  console.log(
    `Run ID: ${report.runId} | Modo: ${report.configuration.mode} | API: ${report.configuration.api} | Cadência: ${report.configuration.pacingMode} (tol=${report.configuration.cadenceToleranceMs ?? 0.5}ms, phaseLock=${report.configuration.cadencePhaseLock ? 'SIM' : 'NÃO'}) | WGC Mode: ${report.configuration.wgcMode || 'auto'}`,
  );
  if (ad) {
    console.log(
      `GPU: ${ad.name} (${ad.vendor.toUpperCase()} | LUID ${ad.luid} | Driver ${ad.driverVersion || 'n/d'} | Cross-Adapter: ${ad.crossAdapterDetected ? 'SIM' : 'NÃO'})`,
    );
  }
  if (sched) {
    console.log(
      `[Scheduling Win11] TimerRes: ${sched.timerResolutionBeforeMs ?? 'n/d'}->${sched.timerResolutionActiveMs ?? 'n/d'} ms | EcoQoS off: ${sched.ecoQosDisabled ? 'SIM' : 'NÃO'} | IgnoreTimerRes off: ${sched.ignoreTimerResolutionDisabled ? 'SIM' : 'NÃO'} | HighResTimer: ${sched.highResWaitableTimerAvailable ? 'SIM' : 'NÃO'} | MMCSS main/worker: ${sched.mainThreadMmcssTask || 'none'}/${sched.workerThreadMmcssTask || 'none'} | FG Dominante: ${sched.dominantForegroundProcess || sched.lastForegroundProcessName || 'n/d'} (Fullscreen=${sched.foregroundFullscreenDetected ? 'SIM' : 'NÃO'}, Oclusão=${sched.foregroundOcclusionPercent ?? 0}%)`,
    );
  }
  if (!report.ok) {
    console.error(`ERRO: ${report.error}`);
    return;
  }
  if (cap) {
    const wgcInfo = cap.wgcEventMode
      ? ` | WGC: ${cap.wgcEventMode} (hr=${cap.wgcFrameArrivedRegisterHr || '0x00000000'}, callbacks=${cap.wgcFrameArrivedCallbacks ?? 0}, pollFallback=${cap.wgcPollingFallbackIterations ?? 0})`
      : '';
    const cadenceDiag =
      typeof cap.cadenceEarlyTightWindowSkips === 'number'
        ? ` | EarlyMiss(<=4ms): ${cap.cadenceEarlyTightWindowSkips} (p50=${cap.cadenceEarlySkipDeltaMs?.p50 ?? 'n/d'}ms)`
        : '';
    const dxgiHold =
      cap.dxgiLockHoldMs?.p50 !== undefined && cap.dxgiLockHoldMs?.p50 !== null
        ? ` | DXGI Hold p50/p95: ${cap.dxgiLockHoldMs.p50}/${cap.dxgiLockHoldMs.p95} ms`
        : '';
    const activity = cap.contentActivityClassification ? ` | Atividade: ${cap.contentActivityClassification}` : '';
    const accDrops = typeof cap.accumulatedFrameDrops === 'number' ? cap.accumulatedFrameDrops : 0;
    console.log(
      `[Captura] ${cap.width}x${cap.height} (${cap.targetMatchStrategy || cap.api})${wgcInfo} | API FPS: ${cap.apiDeliveredFps} | Novos FPS: ${cap.newContentFps} | p50/p95/p99: ${cap.interFrameMs?.p50}/${cap.interFrameMs?.p95}/${cap.interFrameMs?.p99} ms${dxgiHold}${activity} | Drops reais: ${cap.droppedFrames} | Acumulados descartados: ${accDrops} | Pacing skips: ${cap.pacingSkippedFrames ?? 0}${cadenceDiag} | Repetidos: ${cap.repeatedFrames} | Timeouts estáticos: ${cap.staticWaitTimeouts}`,
    );
  }
  if (conv) {
    const poolWait = conv.vramPoolWaitMs?.p50 !== undefined && conv.vramPoolWaitMs?.p50 !== null
      ? ` | PoolWait p50/p95: ${conv.vramPoolWaitMs.p50}/${conv.vramPoolWaitMs.p95} ms`
      : '';
    console.log(
      `[Conversão GPU BGRA->NV12] ${conv.srcWidth}x${conv.srcHeight}->${conv.dstWidth}x${conv.dstHeight} | FPS: ${conv.convertedFps} | Erros: ${conv.conversionErrors ?? 0} | Pool NV12 pico/tracked: ${conv.vramPoolPeakLeased ?? 'n/d'}/${conv.vramPoolTrackedReleases ?? 'n/d'} (backpressure drops: ${conv.vramPoolBackpressureDrops ?? 0})${poolWait} | GPU p50/p95: ${conv.gpuTimeMs?.p50}/${conv.gpuTimeMs?.p95} ms`,
    );
  }
  if (enc) {
    const dev =
      typeof enc.bitrateTargetDeviationPercent === 'number'
        ? `${enc.bitrateTargetDeviationPercent >= 0 ? '+' : ''}${enc.bitrateTargetDeviationPercent.toFixed(1)}%`
        : 'n/d';
    const r5 = enc.rolling5sBitrateMbps
      ? ` | Janela 5s min/méd/máx: ${enc.rolling5sBitrateMbps.min}/${enc.rolling5sBitrateMbps.mean}/${enc.rolling5sBitrateMbps.max} Mbps (${enc.rolling5sBitrateMbps.minWindowClassification || 'n/d'}, framesMin5s=${enc.rolling5sBitrateMbps.minWindowFrames ?? 'n/d'})`
      : '';
    const pumpInfo = enc.pumpGapMs?.p50 !== undefined && enc.pumpGapMs?.p50 !== null
      ? ` | PumpGap p50/p95: ${enc.pumpGapMs.p50}/${enc.pumpGapMs.p95} ms`
      : '';
    const modeTag = enc.eventDrivenMode ? ` | ${enc.eventDrivenMode}` : '';
    console.log(
      `[Encode Nativo] ${enc.encoderName} (${enc.hardware ? 'HW' : 'SW'}${modeTag} | ${enc.memoryPath}) | ${enc.encodedWidth}x${enc.encodedHeight} | In: ${enc.inputFps} FPS -> Out: ${enc.sustainedThroughputFps} FPS | Total p50/p95/p99/máx: ${enc.frameLatencyMs?.p50}/${enc.frameLatencyMs?.p95}/${enc.frameLatencyMs?.p99}/${enc.frameLatencyMs?.max} ms${pumpInfo} | Drops: ${enc.droppedFrames} (bp=${enc.backpressureDrops ?? 0}) | PLI Keyframes: ${enc.forcedKeyFrameRequests ?? 0} | Bitrate avg/pico1s: ${enc.actualBitrateMbpsAvg}/${enc.actualBitrateMbpsPeak1s} Mbps (desvio: ${dev})${r5}`,
    );
    if (enc.encodeProcessingMs || enc.submitDurationMs || enc.outputReadMs) {
      console.log(
        `[Encode Estágios p50/p95 ms] QueueWait: ${enc.queueWaitMs?.p50 ?? 'n/d'}/${enc.queueWaitMs?.p95 ?? 'n/d'} | Submit: ${enc.submitDurationMs?.p50 ?? 'n/d'}/${enc.submitDurationMs?.p95 ?? 'n/d'} | EncodeProc: ${enc.encodeProcessingMs?.p50 ?? 'n/d'}/${enc.encodeProcessingMs?.p95 ?? 'n/d'} | AvailLag: ${enc.outputAvailabilityLagMs?.p50 ?? 'n/d'}/${enc.outputAvailabilityLagMs?.p95 ?? 'n/d'} | OutputRead: ${enc.outputReadMs?.p50 ?? 'n/d'}/${enc.outputReadMs?.p95 ?? 'n/d'} | Fila In max/méd: ${enc.queueDepth?.inputQueueMax ?? 'n/d'}/${enc.queueDepth?.inputQueueMean ?? 'n/d'} | MF callbacks: ${enc.mfAsyncCallbacksReceived ?? 0}`,
      );
    }
    if (enc.integrity) {
      const ig = enc.integrity;
      const dec = ig.decodeValidation;
      console.log(
        `[Integridade H.264] ${ig.passed ? 'APROVADO' : 'FALHOU'} | Amostras/AUs válidas: ${ig.inspectedSamples}/${ig.validAccessUnits} | SPS/PPS/IDR: ${ig.spsCount}/${ig.ppsCount}/${ig.idrCount} | SPS Res: ${ig.spsWidth}x${ig.spsHeight} | PTS fora de ordem: ${ig.outOfOrderPtsCount} | Corruptos: ${ig.corruptSamples}` +
          (dec?.enabled
            ? ` | Decode: ${dec.decodedFrames} quadros (flat=${dec.blankOrFlatFrames}, barcode_ok=${dec.barcodeMatchedFrames}, barcode_err=${dec.barcodeMismatches})`
            : ''),
      );
    }
  }
  if (rtp) {
    const tailDelta = typeof rtp.shutdownTailDeltaPackets === 'number' ? `, tailDrainDelta=${rtp.shutdownTailDeltaPackets}` : '';
    const lossPct = typeof rtp.packetLossRatePrecise === 'number'
      ? (rtp.packetLossRatePrecise * 100).toFixed(4)
      : (rtp.packetLossRate * 100).toFixed(2);
    console.log(
      `[RTP Loopback RFC 6184] ${rtp.reconstructedIntegrityPassed ? 'APROVADO' : 'FALHOU'} | Enviados/Recebidos: ${rtp.sentFps}/${rtp.receivedFps} FPS (${rtp.packetsSent}/${rtp.packetsReceived} pkts, perdaMid=${rtp.packetsLostMidStream ?? rtp.packetsLost} [${lossPct}%]${tailDelta}, jitter ${rtp.rtpJitterMs} ms) | Single/STAP-A/FU-A: ${rtp.singleNalPackets}/${rtp.stapAPackets}/${rtp.fuAPackets} | SPS/PPS/IDR reconstr.: ${rtp.reconstructedSps}/${rtp.reconstructedPps}/${rtp.reconstructedIdr} | 90kHz monotônico: ${rtp.monotonicTimestamps90k ? 'SIM' : 'NÃO'}`,
    );
  }
  if (res) {
    const ramMax = res.ramWorkingSetTimelineMb?.max ?? res.processRamWorkingSetMb;
    const vramMax = res.adapterVramTimelineMb?.max ?? res.adapterVramCurrentMb;
    console.log(
      `[Recursos (Processo / Adaptador)] CPU proc: ${res.processCpuPercent}% | RAM proc atual/máx: ${res.processRamWorkingSetMb}/${ramMax} MB | VRAM adaptador atual/máx: ${res.adapterVramCurrentMb ?? 'n/d'}/${vramMax ?? 'n/d'} MB`,
    );
  }
}

if (
  opts.preset === 'quick' ||
  opts.preset === 'stage3' ||
  opts.preset === 'stage4' ||
  opts.preset === 'stage5-youtube-diag'
) {
  const targetApiForDiag = opts.window || opts.hwnd ? 'wgc-window' : opts.api || 'dxgi';
  const sequence =
    opts.preset === 'stage5-youtube-diag'
      ? [
          { ...opts, preset: '', mode: 'capture', api: targetApiForDiag, resolution: '1080p', fps: 60, pacing: 'paced', cadenceToleranceMs: 0.5, cadencePhaseLock: false, duration: opts.duration || 20, sceneLabel: 'stage5-diag-1-capture-only' },
          { ...opts, preset: '', mode: 'combined', api: targetApiForDiag, resolution: '1080p', fps: 60, bitrate: 12, pacing: 'paced', cadenceToleranceMs: 0.5, cadencePhaseLock: false, validateBitstream: true, duration: opts.duration || 20, sceneLabel: 'stage5-diag-2-combined-default-0.5ms' },
          { ...opts, preset: '', mode: 'combined', api: targetApiForDiag, resolution: '1080p', fps: 60, bitrate: 12, pacing: 'paced', cadenceToleranceMs: 3.5, cadencePhaseLock: true, validateBitstream: true, duration: opts.duration || 20, sceneLabel: 'stage5-diag-3-combined-phaselock-3.5ms' },
          { ...opts, preset: '', mode: 'combined', api: targetApiForDiag, resolution: '1080p', fps: 60, bitrate: 12, pacing: 'uncapped', cadenceToleranceMs: 0.5, cadencePhaseLock: false, validateBitstream: true, duration: opts.duration || 20, sceneLabel: 'stage5-diag-4-combined-uncapped' },
        ]
      : opts.preset === 'stage4'
      ? [
          { ...opts, preset: '', mode: 'rtp-loopback', api: 'dxgi', window: '', hwnd: '', resolution: '1080p', fps: 60, bitrate: 12, pacing: 'paced', testPliSec: 5, validateBitstream: true, sceneLabel: 'stage4-dxgi-1080p60-rtp-loopback' },
          { ...opts, preset: '', mode: 'rtp-loopback', api: 'wgc-monitor', window: '', hwnd: '', wgcMode: 'event', resolution: '1080p', fps: 60, bitrate: 12, pacing: 'paced', testPliSec: 5, validateBitstream: true, sceneLabel: 'stage4-wgc-agile-monitor-1080p60-rtp' },
          { ...opts, preset: '', mode: 'rtp-loopback', api: 'wgc-monitor', window: '', hwnd: '', wgcMode: 'poll', resolution: '1080p', fps: 60, bitrate: 12, pacing: 'paced', validateBitstream: true, sceneLabel: 'stage4-wgc-poll-fallback-1080p60-rtp' },
        ]
      : opts.preset === 'stage3'
        ? [
            { ...opts, preset: '', mode: 'convert', pacing: 'paced', sceneLabel: 'stage3-convert-1080p60' },
            { ...opts, preset: '', mode: 'encode', fps: 60, bitrate: 12, pacing: 'paced', validateBitstream: true, validateDecode: true, sceneLabel: 'stage3-encode-hw-1080p60-12m-decode' },
            { ...opts, preset: '', mode: 'encode', fps: 60, bitrate: 8, pacing: 'paced', encoder: 'sw', validateBitstream: true, sceneLabel: 'stage3-encode-sw-1080p60-8m' },
            { ...opts, preset: '', mode: 'combined', api: 'dxgi', window: '', hwnd: '', fps: 30, bitrate: 8, pacing: 'paced', validateBitstream: true, sceneLabel: 'stage3-combined-dxgi-30fps-8m' },
            { ...opts, preset: '', mode: 'combined', api: 'dxgi', window: '', hwnd: '', fps: 60, bitrate: 12, pacing: 'paced', validateBitstream: true, sceneLabel: 'stage3-combined-dxgi-60fps-12m' },
          ]
        : [
            { ...opts, preset: '', mode: 'capture', api: 'wgc-monitor', sceneLabel: opts.sceneLabel || 'quick-wgc-monitor' },
            { ...opts, preset: '', mode: 'capture', api: 'dxgi', window: '', hwnd: '', sceneLabel: opts.sceneLabel || 'quick-dxgi-monitor' },
            { ...opts, preset: '', mode: 'convert', sceneLabel: opts.sceneLabel || 'quick-convert-bgra-nv12' },
            { ...opts, preset: '', mode: 'encode', validateBitstream: true, sceneLabel: opts.sceneLabel || 'quick-encode-synth' },
            { ...opts, preset: '', mode: 'combined', api: opts.window || opts.hwnd ? 'wgc-window' : 'dxgi', validateBitstream: true, sceneLabel: opts.sceneLabel || 'quick-combined' },
          ];

  const reports = [];
  for (const step of sequence) {
    console.log(`\n>>> Executando etapa: mode=${step.mode}, api=${step.api}, ${step.resolution}@${step.fps}fps, ${step.bitrate}Mbps, pacing=${step.pacing}...`);
    const res = bench.runNativeBenchOnce(step);
    reports.push(res.report);
    printSummary(res.report);
  }
  const saved = bench.writeBenchReports(
    reports,
    opts.outputDir,
    `bench-${opts.preset}-${new Date().toISOString().replace(/[:.]/g, '-')}`,
  );
  console.log(`\nRelatórios salvos:\n  JSON: ${saved.jsonPath}\n  CSV:  ${saved.csvPath}`);
  process.exit(reports.every((r) => r.ok) ? 0 : 1);
}

const result = bench.runNativeBenchOnce(opts);
if (opts.mode === 'list') {
  if (!result.ok) {
    console.error(`[BLACK ENGINE BENCH] ${result.error}`);
    process.exit(1);
  }
  console.log(JSON.stringify(result.raw, null, 2));
  process.exit(0);
}

printSummary(result.report);
const saved = bench.writeBenchReports(result.report, opts.outputDir);
console.log(`\nRelatórios salvos:\n  JSON: ${saved.jsonPath}\n  CSV:  ${saved.csvPath}`);
process.exit(result.ok ? 0 : 1);
