#!/usr/bin/env node
/**
 * BLACK STREAM 1.0.6 — VALIDAÇÃO CONSOLIDADA EM COMANDO ÚNICO (BLACK ENGINE NATIVE)
 *
 * Executa no Windows x64, em um único comando PowerShell, toda a cadeia necessária:
 *  1. Prepara/verifica dependências gratuitas (`libdatachannel v0.24.7`, OpenSSL detectado
 *     automaticamente ou fallback `MbedTLS v3.6.2`, e `libopus v1.5.2`).
 *  2. Compila incrementalmente SOMENTE `black_engine_webrtc.exe` (não recompila
 *     `black_engine_bench.exe` nem gera instaladores).
 *  3. Executa loopback WebRTC nativo -> nativo (`--mode self-test-loopback --test-audio`),
 *     validando TLS backend, controle real de bitrate vs alvo (12 Mbps), quadros H.264
 *     (SPS/PPS/IDR/VCL, 0 corrupções) e áudio Opus real na mesma PeerConnection.
 *  4. Executa loopback WebRTC real em navegador padrão — fonte `synthetic` (D3D11 DEFAULT).
 *  5. Executa loopback WebRTC real em navegador padrão — fonte `dxgi` (monitor real).
 *  6. Executa loopback WebRTC real em navegador padrão — fonte `wgc-window` (janela real,
 *     se informada via `--wgc-window` ou prompt; caso omitida, marca `SKIPPED_NO_WINDOW`).
 *  7. Executa verificações de integridade do projeto (release check + testes automatizados
 *     de integração nativa, áudio e fallback) salvo se `--skip-project-checks` for passado.
 *  8. Salva relatório consolidado JSON + TXT SEM truncamento em `reports/black-engine-bench/`
 *     (incluindo logs DTLS/OpenSSL/MbedTLS/SRTP/SDP completos e status honesto
 *     `PENDING_EXTERNAL_DEVICE` para celular / outro PC).
 *
 * Regras de segurança:
 *  - shell sempre desativado em todos os subprocessos (ZERO warning Node.js DEP0190).
 *  - ZERO caminhos com nome de usuário fixo.
 *  - ZERO publicação no GitHub, ZERO alteração de versão (permanece 1.0.6).
 *
 * Uso no Windows (PowerShell):
 *   node scripts/runEtapa5WebRtcTransportValidation.mjs
 *   node scripts/runEtapa5WebRtcTransportValidation.mjs --wgc-window msedge --verbose-rtc
 *   node scripts/runEtapa5WebRtcTransportValidation.mjs --tls-backend openssl --openssl-root "C:\path\to\x64-windows-static"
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

export function parseTransportValidationArgs(argv = []) {
  const opts = {
    durationSec: 15,
    fps: 60,
    bitrateMbps: 12,
    monitor: 0,
    wgcWindow: '',
    tlsBackend: 'auto',
    opensslRoot: '',
    enableOpus: true,
    skipBuild: false,
    forceBuild: false,
    skipProjectChecks: false,
    nonInteractive: false,
    verboseRtc: false,
    outputDir: bench.DEFAULT_REPORTS_DIR,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] || '');
    const next = () => (i + 1 < argv.length ? String(argv[++i]) : '');
    if (arg === '--duration') {
      opts.durationSec = Math.max(5, Math.min(120, Number.parseInt(next(), 10) || 15));
    } else if (arg === '--fps') {
      const parsed = Number.parseInt(next(), 10);
      if (Number.isFinite(parsed)) opts.fps = Math.max(15, Math.min(120, parsed));
    } else if (arg === '--bitrate') {
      const parsed = Number.parseFloat(next());
      if (Number.isFinite(parsed)) opts.bitrateMbps = Math.max(2, Math.min(80, parsed));
    } else if (arg === '--monitor') {
      opts.monitor = Math.max(0, Number.parseInt(next(), 10) || 0);
    } else if (arg === '--wgc-window') {
      opts.wgcWindow = next().trim();
    } else if (arg === '--tls-backend') {
      const v = next().trim().toLowerCase();
      if (v === 'auto' || v === 'openssl' || v === 'mbedtls') opts.tlsBackend = v;
    } else if (arg === '--openssl-root') {
      opts.opensslRoot = next().trim();
    } else if (arg === '--no-opus') {
      opts.enableOpus = false;
    } else if (arg === '--skip-build') {
      opts.skipBuild = true;
    } else if (arg === '--force-build') {
      opts.forceBuild = true;
    } else if (arg === '--skip-project-checks') {
      opts.skipProjectChecks = true;
    } else if (arg === '--non-interactive') {
      opts.nonInteractive = true;
    } else if (arg === '--verbose-rtc') {
      opts.verboseRtc = true;
    } else if (arg === '--output-dir') {
      opts.outputDir = path.resolve(next() || bench.DEFAULT_REPORTS_DIR);
    }
  }
  return opts;
}

export function evaluateNativeLoopbackResult(lbJson, exitCode = 0, targetFps = 60, options = {}) {
  if (!lbJson || typeof lbJson !== 'object') {
    return {
      ok: false,
      status: 'FAILED',
      reasons: [`Saída JSON inválida ou ausente (exit=${exitCode}).`],
    };
  }
  const reasons = [];
  if (exitCode !== 0) reasons.push(`Processo retornou código ${exitCode}`);
  if (!lbJson.ok) reasons.push(`Helper reportou ok=false${lbJson.error ? ` (${lbJson.error})` : ''}`);
  if (!lbJson.iceConnected) reasons.push('ICE não conectou');
  if (!lbJson.dtlsConnected) reasons.push('DTLS não conectou');

  const receivedFrames = Number(lbJson.receivedFrames || 0);
  const rtpPacketsSent = Number(lbJson.rtpPacketsSent || 0);
  const rtpPacketsReceived = Number(lbJson.rtpPacketsReceived || 0);
  const receivedSps = Number(lbJson.spsCount ?? lbJson.receivedSps ?? 0);
  const receivedPps = Number(lbJson.ppsCount ?? lbJson.receivedPps ?? 0);
  const receivedIdr = Number(lbJson.idrCount ?? lbJson.receivedIdr ?? 0);
  const corruptFrames = Number(lbJson.corruptFrames || 0);
  const receivedFps = Number(lbJson.receivedFps || 0);

  if (rtpPacketsSent <= 0) reasons.push('Nenhum pacote RTP foi realmente emitido pelo packetizer (rtpPacketsSent=0)');
  if (rtpPacketsReceived <= 0) reasons.push('Nenhum pacote RTP chegou no receptor (rtpPacketsReceived=0)');
  if (receivedFrames <= 0) reasons.push('Nenhum quadro H.264 foi reconstruído pelo depacketizer (receivedFrames=0)');
  if (receivedSps <= 0 || receivedPps <= 0 || receivedIdr <= 0) {
    reasons.push(`Bitstream H.264 recebido incompleto (sps=${receivedSps}, pps=${receivedPps}, idr=${receivedIdr})`);
  }
  if (corruptFrames > 0) reasons.push(`Detectados ${corruptFrames} quadros corrompidos`);
  if (receivedFps < targetFps * 0.75) {
    reasons.push(`receivedFps=${receivedFps.toFixed(2)} abaixo do mínimo esperado (${(targetFps * 0.75).toFixed(1)} FPS)`);
  }

  const maxBitrateDeviationPct = Number(options.maxBitrateDeviationPct || 40);
  const requestedBitrateMbps = Number(lbJson.requestedBitrateMbps || 0);
  const encodedBitrateMbps = Number(lbJson.encodedBitrateMbps || 0);
  if (requestedBitrateMbps > 0 && encodedBitrateMbps > 0) {
    const deviationPct = ((encodedBitrateMbps - requestedBitrateMbps) / requestedBitrateMbps) * 100;
    if (Math.abs(deviationPct) > maxBitrateDeviationPct) {
      reasons.push(
        `Desvio de bitrate elevado: encoded=${encodedBitrateMbps.toFixed(2)} Mbps vs alvo=${requestedBitrateMbps.toFixed(2)} Mbps (${deviationPct.toFixed(1)}%)`,
      );
    }
  }

  if (options.expectAudio && lbJson.opusCompiled) {
    const audioTx = Number(lbJson.audioRtpPacketsSent || 0);
    const audioRx = Number(lbJson.audioRtpPacketsReceived || 0);
    if (audioTx <= 0 || audioRx <= 0) {
      reasons.push(`Loopback de áudio Opus sem pacotes (audioTx=${audioTx}, audioRx=${audioRx})`);
    }
  }

  return {
    ok: reasons.length === 0,
    status: reasons.length === 0 ? 'PASSED' : 'FAILED',
    reasons,
  };
}

function fmtNum(v, digits = 2) {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : 'n/d';
}

function appendBrowserStageLines(lines, label, stage) {
  if (!stage) return;
  lines.push(`\n[${stage.status}] ${label}`);
  if (stage.status === 'SKIPPED_NO_WINDOW') {
    lines.push(`  Motivo: ${stage.summary || 'Janela WGC não informada.'}`);
    return;
  }
  const data = stage.data || {};
  const sum = data.evaluation?.summary;
  if (sum) {
    lines.push(
      `  Estado: connection=${sum.connectionState} | ice=${sum.iceConnectionState} | rota=${sum.iceRouteType} | TLS=${sum.tlsBackend} (${sum.tlsLibraryVersion}) | handshake=${sum.handshakeMs} ms`,
    );
    lines.push(
      `  Resolução: ${sum.resolution} | Decoder: ${sum.decoderImplementation} | Freezes: ${sum.freezeCount} | Jitter: ${fmtNum(sum.jitterMs)} ms | RTT: ${fmtNum(sum.rttMs)} ms | Perda: ${fmtNum(sum.packetLossPercent, 3)}%`,
    );
    lines.push(
      `  Bitrate: alvo=${fmtNum(sum.requestedBitrateMbps)} Mbps | encoded=${fmtNum(sum.encodedBitrateMbps)} Mbps (${fmtNum(sum.bitrateDeviationPct, 1)}%) | recebido(browser)=${fmtNum(sum.bitrateMbps)} Mbps`,
    );
    lines.push(
      `  5 Estágios FPS: encoded=${fmtNum(sum.encodedFps)} | sent=${fmtNum(sum.sentFps)} | received=${fmtNum(sum.receivedFps)} | decoded=${fmtNum(sum.decodedFps)} | presented(rVFC)=${fmtNum(sum.presentedFps)}`,
    );
    lines.push(
      `  RTP Real (Helper): rtpPacketsSent=${sum.rtpPacketsSent} | rtpBytesSent=${sum.rtpBytesSent} | zeroPacketFrames=${sum.zeroPacketFrames} | audioRxPackets=${sum.audioPacketsReceived ?? 0}`,
    );
    lines.push(
      `  ICE Candidatos: rx=${sum.remoteCandidatesReceived}, added=${sum.remoteCandidatesAdded}, failed=${sum.remoteCandidatesFailed}, localMdns=${sum.localMdnsCandidates}`,
    );
  }
  for (const r of data.evaluation?.reasons || []) {
    lines.push(`  [FALHA] ${r}`);
  }
  const sigErrs = data.browserMetrics?.signalingErrors || [];
  if (sigErrs.length > 0) {
    lines.push('  --- Browser Signaling Errors (sem truncamento) ---');
    for (const err of sigErrs) lines.push(`    ${err}`);
  }
  const helperErrs = data.helperDiagnostics?.helperErrors || [];
  if (helperErrs.length > 0) {
    lines.push('  --- Helper Errors (sem truncamento) ---');
    for (const err of helperErrs) {
      lines.push(`    ${typeof err === 'string' ? err : JSON.stringify(err)}`);
    }
  }
  const sdpDiags = data.helperDiagnostics?.sdpDiagnostics || [];
  if (sdpDiags.length > 0) {
    lines.push('  --- SDP Diagnostics (sem truncamento) ---');
    for (const d of sdpDiags) {
      lines.push(`    [${d.direction}/${d.sdpType}] ${d.summary}`);
    }
  }
  const rtcLogs = data.helperDiagnostics?.rtcLogs || [];
  if (rtcLogs.length > 0) {
    lines.push(`  --- libdatachannel / OpenSSL / MbedTLS / DTLS / SRTP Logs (${rtcLogs.length} linhas, sem truncamento) ---`);
    for (const entry of rtcLogs) {
      lines.push(`    [${entry.level || 'INFO'}] ${entry.message || ''}`);
    }
  }
}

export function formatTransportSummaryText(report) {
  const lines = [];
  lines.push('===============================================================================');
  lines.push('BLACK STREAM 1.0.6 — VALIDAÇÃO CONSOLIDADA DO BLACK ENGINE NATIVE (WEBRTC)');
  lines.push('===============================================================================');
  lines.push(`Run ID: ${report.runId}`);
  lines.push(`Data: ${report.generatedAt} | Plataforma: ${report.platform}`);
  lines.push(
    `libdatachannel: v0.24.7 | TLS compilado: ${report.tlsBackend || 'n/d'} (${report.tlsLibraryVersion || 'n/d'}) | Opus: ${report.opusEnabled ? 'v1.5.2 (habilitado)' : 'desabilitado'}`,
  );
  lines.push(`Status Geral: ${report.overallStatus}`);
  lines.push(
    `Deps: ${report.depsStep?.status || 'n/d'} (${report.depsStep?.durationMs || 0}ms) | Build black_engine_webrtc.exe: ${report.buildStep?.status || 'n/d'} (${report.buildStep?.durationMs || 0}ms)`,
  );
  if (report.blockingError) {
    lines.push(`ERRO BLOQUEANTE: ${report.blockingError}`);
  }

  const nat = report.stages?.nativeToNative;
  if (nat) {
    lines.push(`\n[${nat.status}] 1. Loopback WebRTC Nativo -> Nativo (self-test-loopback + áudio Opus)`);
    const d = nat.data || {};
    const sps = d.spsCount ?? d.receivedSps ?? 'n/d';
    const pps = d.ppsCount ?? d.receivedPps ?? 'n/d';
    const idr = d.idrCount ?? d.receivedIdr ?? 'n/d';
    const vcl = d.vclCount ?? d.receivedVcl ?? 'n/d';
    lines.push(
      `  TLS=${d.tlsBackend || 'n/d'} (${d.tlsLibraryVersion || 'n/d'}) | ICE=${Boolean(d.iceConnected)} | DTLS=${Boolean(d.dtlsConnected)} | Rota=${d.iceRouteType || 'n/d'} | Handshake=${fmtNum(d.handshakeMs, 3)} ms`,
    );
    lines.push(
      `  FPS: encoded=${fmtNum(d.encodedFps)} | sent=${fmtNum(d.sentFps)} | received=${fmtNum(d.receivedFps)}`,
    );
    lines.push(
      `  Bitrate (estágios): alvo=${fmtNum(d.requestedBitrateMbps)} Mbps | encoded=${fmtNum(d.encodedBitrateMbps)} Mbps (${fmtNum(d.bitrateDeviationPct, 1)}%) | sentPayload=${fmtNum(d.sentPayloadBitrateMbps)} Mbps | txWire=${fmtNum(d.txRtpWireBitrateMbps)} Mbps | rxPayload=${fmtNum(d.receivedBitrateMbps)} Mbps | rxWire=${fmtNum(d.rxRtpWireBitrateMbps)} Mbps`,
    );
    lines.push(
      `  Frames: encoded=${d.encodedFrames ?? 'n/d'} | sent=${d.sentFrames ?? 'n/d'} | received=${d.receivedFrames ?? 'n/d'} | zeroPacketFrames=${d.zeroPacketFrames ?? 'n/d'}`,
    );
    lines.push(
      `  RTP Vídeo: tx=${d.rtpPacketsSent ?? 'n/d'} (${d.rtpBytesSent ?? 'n/d'} B) | rx=${d.rtpPacketsReceived ?? 'n/d'} (${d.rtpBytesReceived ?? 'n/d'} B) | rtcpRx=${d.rtcpPacketsReceived ?? 'n/d'}`,
    );
    lines.push(
      `  RTP Áudio Opus: compiled=${Boolean(d.opusCompiled)} (${d.opusVersion || 'n/d'}) | tx=${d.audioRtpPacketsSent ?? 0} | rx=${d.audioRtpPacketsReceived ?? 0}`,
    );
    lines.push(
      `  H.264 NALUs RX: SPS=${sps} | PPS=${pps} | IDR=${idr} | VCL=${vcl} | Corrupt=${d.corruptFrames ?? 'n/d'}`,
    );
    if (d.localSdpSummary) lines.push(`  Offer SDP:  ${d.localSdpSummary}`);
    if (d.remoteSdpSummary) lines.push(`  Answer SDP: ${d.remoteSdpSummary}`);
    for (const r of nat.reasons || []) lines.push(`  [FALHA] ${r}`);
    if (Array.isArray(d.dtlsLogs) && d.dtlsLogs.length > 0) {
      lines.push(`  --- Native Loopback DTLS/TLS/SRTP Logs (${d.dtlsLogs.length} linhas, sem truncamento) ---`);
      for (const l of d.dtlsLogs) lines.push(`    ${l}`);
    }
  }

  appendBrowserStageLines(lines, '2. Loopback WebRTC Nativo -> Navegador (Synthetic D3D11 DEFAULT)', report.stages?.browserSynthetic);
  appendBrowserStageLines(lines, '3. Loopback WebRTC Nativo -> Navegador (DXGI Monitor Real)', report.stages?.browserDxgi);
  appendBrowserStageLines(lines, '4. Loopback WebRTC Nativo -> Navegador (WGC Janela Real)', report.stages?.browserWgcWindow);

  if (report.stages?.projectChecks) {
    const pc = report.stages.projectChecks;
    lines.push(`\n[${pc.status}] 5. Verificações de Integridade & Integração Desktop (${pc.summary || ''})`);
    for (const item of pc.checks || []) {
      lines.push(`  - [${item.ok ? 'OK' : 'FAIL'}] ${item.name} (${item.durationMs} ms)`);
    }
  }

  lines.push('\n[PENDING_EXTERNAL_DEVICE] 6. Teste Real Desktop -> Celular / Outro PC');
  lines.push('  Requer dispositivo externo na LAN ou internet (abra o Desktop com BLACK ENGINE NATIVE ativado nas configurações e assista pelo Site/Web ou celular, ou rode --lan no loopback).');

  lines.push('\n===============================================================================');
  return `${lines.join('\n')}\n`;
}

function runNoShell(executable, args, capture = false) {
  return spawnSync(executable, args, {
    cwd: REPO_ROOT,
    stdio: capture ? 'pipe' : 'inherit',
    encoding: capture ? 'utf8' : undefined,
    shell: false,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
}

async function promptLine(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(String(answer || '').trim());
    });
  });
}

async function main() {
  const opts = parseTransportValidationArgs(process.argv.slice(2));
  const runId = `black-engine-native-consolidated-${new Date().toISOString().replace(/[:.]/g, '-')}`;

  const report = {
    schemaVersion: '1.1.0',
    runId,
    generatedAt: new Date().toISOString(),
    appVersion: '1.0.6',
    libdatachannelTargetVersion: '0.24.7',
    tlsBackend: opts.tlsBackend,
    tlsLibraryVersion: 'unknown',
    opusEnabled: opts.enableOpus,
    platform: process.platform,
    options: {
      durationSec: opts.durationSec,
      fps: opts.fps,
      bitrateMbps: opts.bitrateMbps,
      monitor: opts.monitor,
      wgcWindow: opts.wgcWindow,
      tlsBackend: opts.tlsBackend,
      opensslRootProvided: Boolean(opts.opensslRoot),
      enableOpus: opts.enableOpus,
      verboseRtc: opts.verboseRtc,
    },
    overallStatus: 'IN_PROGRESS',
    blockingError: null,
    depsStep: { status: 'skipped', durationMs: 0, error: null },
    buildStep: { status: 'skipped', durationMs: 0, error: null },
    stages: {
      nativeToNative: { status: 'NOT_RUN', reasons: [], data: null },
      browserSynthetic: { status: 'NOT_RUN', summary: '', data: null },
      browserDxgi: { status: 'NOT_RUN', summary: '', data: null },
      browserWgcWindow: { status: 'SKIPPED_NO_WINDOW', summary: 'Janela WGC não informada.', data: null },
      projectChecks: { status: 'SKIPPED', summary: '', checks: [] },
      externalMobileAndPc: { status: 'PENDING_EXTERNAL_DEVICE' },
    },
  };

  console.log('\n===============================================================================');
  console.log('BLACK STREAM 1.0.6 — VALIDAÇÃO CONSOLIDADA DO BLACK ENGINE NATIVE');
  console.log('===============================================================================');

  if (process.platform !== 'win32') {
    report.overallStatus = 'ABORTED_NON_WINDOWS';
    report.blockingError = 'Validação física WebRTC nativa requer Windows x64 (win32).';
    console.error(`[ERRO] ${report.blockingError}`);
    process.exit(1);
  }

  const persistAndExit = (exitCode) => {
    fs.mkdirSync(opts.outputDir, { recursive: true });
    const jsonPath = path.join(opts.outputDir, `${runId}.json`);
    const txtPath = path.join(opts.outputDir, `${runId}.txt`);
    const txtSummary = formatTransportSummaryText(report);
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');
    fs.writeFileSync(txtPath, txtSummary, 'utf8');
    console.log('\n' + txtSummary);
    console.log(`Relatórios salvos (SEM truncamento):\n  JSON: ${jsonPath}\n  TXT:  ${txtPath}`);
    process.exit(exitCode);
  };

  // [1/6] Preparar dependências (libdatachannel v0.24.7 + OpenSSL auto/MbedTLS + libopus v1.5.2)
  if (!opts.skipBuild) {
    console.log(`\n[1/6] Verificando/preparando dependências (tls=${opts.tlsBackend}, opus=${opts.enableOpus})...`);
    const t0 = Date.now();
    const depArgs = [
      path.join(REPO_ROOT, 'scripts', 'prepareLibDataChannel.mjs'),
      '--tls-backend',
      opts.tlsBackend,
    ];
    if (opts.opensslRoot) depArgs.push('--openssl-root', opts.opensslRoot);
    if (!opts.enableOpus) depArgs.push('--no-opus');
    const depRes = runNoShell(process.execPath, depArgs);
    report.depsStep.durationMs = Date.now() - t0;
    if (depRes.status !== 0) {
      report.depsStep.status = 'failed';
      report.depsStep.error = `prepareLibDataChannel.mjs falhou (exit=${depRes.status})`;
      report.overallStatus = 'FAILED_DEPS';
      report.blockingError = report.depsStep.error;
      persistAndExit(1);
      return;
    }
    report.depsStep.status = 'passed';

    // [2/6] Compilar incrementalmente SOMENTE black_engine_webrtc.exe
    console.log('\n[2/6] Compilando incrementalmente SOMENTE black_engine_webrtc.exe...');
    const t1 = Date.now();
    const buildArgs = [
      path.join(REPO_ROOT, 'scripts', 'buildBlackEngineWebRtc.mjs'),
      '--no-prepare-deps',
      '--tls-backend',
      opts.tlsBackend,
    ];
    if (opts.opensslRoot) buildArgs.push('--openssl-root', opts.opensslRoot);
    if (!opts.enableOpus) buildArgs.push('--no-opus');
    if (opts.forceBuild) buildArgs.push('--force');
    const buildRes = runNoShell(process.execPath, buildArgs);
    report.buildStep.durationMs = Date.now() - t1;
    if (buildRes.status !== 0) {
      report.buildStep.status = 'failed';
      report.buildStep.error = `buildBlackEngineWebRtc.mjs falhou (exit=${buildRes.status})`;
      report.overallStatus = 'FAILED_BUILD';
      report.blockingError = report.buildStep.error;
      persistAndExit(1);
      return;
    }
    report.buildStep.status = 'passed';
  }

  const probe = webrtcHelper.probeNativeWebRtcHelper({ rootDir: REPO_ROOT });
  if (!probe.available) {
    report.overallStatus = 'FAILED_BINARY_MISSING';
    report.blockingError = `black_engine_webrtc.exe não encontrado após build (${probe.reason}).`;
    persistAndExit(1);
    return;
  }
  report.tlsBackend = probe.meta?.tlsBackend || report.tlsBackend;
  report.opusEnabled = probe.meta?.opusEnabled !== false;

  // [3/6] Loopback WebRTC Nativo -> Nativo (+ áudio Opus sintético na mesma PC)
  console.log(`\n[3/6] Executando loopback WebRTC Nativo -> Nativo (${opts.durationSec}s, ${opts.fps} FPS, ${opts.bitrateMbps} Mbps, áudio Opus)...`);
  const lbArgs = webrtcHelper.buildSelfTestLoopbackArgs({
    source: 'synthetic',
    width: 1920,
    height: 1080,
    fps: opts.fps,
    bitrateMbps: opts.bitrateMbps,
    durationSec: opts.durationSec,
  });
  if (report.opusEnabled) lbArgs.push('--test-audio');
  if (opts.verboseRtc) lbArgs.push('--verbose-rtc');

  const lbExec = spawnSync(probe.binaryPath, lbArgs, {
    cwd: path.dirname(probe.binaryPath),
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  const lbStdout = String(lbExec.stdout || '').trim();
  const lbLastLine = lbStdout.split(/\r?\n/).filter(Boolean).pop() || '';
  const lbJson = webrtcHelper.parseJsonLine(lbLastLine);
  if (lbJson?.tlsBackend) report.tlsBackend = lbJson.tlsBackend;
  if (lbJson?.tlsLibraryVersion) report.tlsLibraryVersion = lbJson.tlsLibraryVersion;

  const natEval = evaluateNativeLoopbackResult(lbJson, lbExec.status ?? 1, opts.fps, {
    expectAudio: report.opusEnabled,
  });
  report.stages.nativeToNative = {
    status: natEval.status,
    reasons: natEval.reasons,
    exitCode: lbExec.status,
    stderr: String(lbExec.stderr || '').trim(),
    data: lbJson,
  };
  console.log(
    `  -> Nativo -> Nativo: ${natEval.status} | TLS=${lbJson?.tlsBackend ?? 'n/d'} | enc=${fmtNum(lbJson?.encodedBitrateMbps)} Mbps (${fmtNum(lbJson?.bitrateDeviationPct, 1)}%) | rxFrames=${lbJson?.receivedFrames ?? 'n/d'} | audioRx=${lbJson?.audioRtpPacketsReceived ?? 0}`,
  );

  // [4/6] Loopback WebRTC Nativo -> Navegador (Synthetic D3D11 DEFAULT)
  console.log(`\n[4/6] Executando loopback WebRTC Nativo -> Navegador (fonte: synthetic, ${opts.durationSec}s)...`);
  const browserSynth = await runBrowserLoopbackHarness({
    source: 'synthetic',
    durationSec: opts.durationSec,
    fps: opts.fps,
    bitrateMbps: opts.bitrateMbps,
    lan: false,
    launchBrowser: true,
    verboseRtc: opts.verboseRtc,
  });
  report.stages.browserSynthetic = {
    status: browserSynth.ok ? 'PASSED' : 'FAILED',
    summary: browserSynth.evaluation?.verdict || 'FAILED',
    data: browserSynth,
  };
  console.log(
    `  -> Navegador Synthetic: ${report.stages.browserSynthetic.status} | res=${browserSynth.evaluation?.summary?.resolution ?? 'n/d'} | dec=${browserSynth.evaluation?.summary?.decodedFps?.toFixed?.(1) ?? 'n/d'} FPS | pres=${browserSynth.evaluation?.summary?.presentedFps?.toFixed?.(1) ?? 'n/d'} FPS`,
  );

  // [5/6-A] Loopback WebRTC Nativo -> Navegador (DXGI Monitor Real)
  console.log(`\n[5/6-A] Executando loopback WebRTC Nativo -> Navegador (fonte: dxgi monitor ${opts.monitor}, ${opts.durationSec}s)...`);
  const browserDxgi = await runBrowserLoopbackHarness({
    source: 'dxgi',
    monitorIndex: opts.monitor,
    durationSec: opts.durationSec,
    fps: opts.fps,
    bitrateMbps: opts.bitrateMbps,
    lan: false,
    launchBrowser: true,
    verboseRtc: opts.verboseRtc,
  });
  report.stages.browserDxgi = {
    status: browserDxgi.ok ? 'PASSED' : 'FAILED',
    summary: browserDxgi.evaluation?.verdict || 'FAILED',
    data: browserDxgi,
  };
  console.log(
    `  -> Navegador DXGI: ${report.stages.browserDxgi.status} | res=${browserDxgi.evaluation?.summary?.resolution ?? 'n/d'} | dec=${browserDxgi.evaluation?.summary?.decodedFps?.toFixed?.(1) ?? 'n/d'} FPS | pres=${browserDxgi.evaluation?.summary?.presentedFps?.toFixed?.(1) ?? 'n/d'} FPS`,
  );

  // [5/6-B] Loopback WebRTC Nativo -> Navegador (WGC Janela Real — opcional)
  let targetWgcWindow = opts.wgcWindow;
  if (!targetWgcWindow && !opts.nonInteractive) {
    const ans = await promptLine(
      '\n[5/6-B] Deseja validar captura WGC de janela real via WebRTC? Digite parte do título/processo (ex.: msedge ou Zelda) ou [ENTER] para pular: ',
    );
    if (ans && ans.toLowerCase() !== 'p' && ans.toLowerCase() !== 'n') {
      targetWgcWindow = ans;
    }
  }

  if (targetWgcWindow) {
    console.log(`\n[5/6-B] Executando loopback WebRTC Nativo -> Navegador (fonte: wgc-window "${targetWgcWindow}", ${opts.durationSec}s)...`);
    const browserWgc = await runBrowserLoopbackHarness({
      source: 'wgc-window',
      windowQuery: targetWgcWindow,
      durationSec: opts.durationSec,
      fps: opts.fps,
      bitrateMbps: opts.bitrateMbps,
      lan: false,
      launchBrowser: true,
      verboseRtc: opts.verboseRtc,
    });
    report.stages.browserWgcWindow = {
      status: browserWgc.ok ? 'PASSED' : 'FAILED',
      summary: browserWgc.evaluation?.verdict || 'FAILED',
      data: browserWgc,
    };
  } else {
    report.stages.browserWgcWindow = {
      status: 'SKIPPED_NO_WINDOW',
      summary: 'Nenhuma janela WGC informada (use --wgc-window <nome> ou informe no prompt).',
      data: null,
    };
  }

  // [6/6] Integridade do projeto (release check + testes de integração nativa)
  if (!opts.skipProjectChecks) {
    console.log('\n[6/6] Executando verificações de integridade e testes automatizados de integração...');
    const checks = [];
    const runCheck = (name, cmd, args) => {
      const start = Date.now();
      const res = runNoShell(cmd, args, true);
      checks.push({
        name,
        ok: res.status === 0,
        exitCode: res.status,
        durationMs: Date.now() - start,
        outputTail: res.status === 0 ? '' : String(res.stderr || res.stdout || '').slice(-1500),
      });
    };

    runCheck('Official Release Check (1.0.6)', process.execPath, [
      path.join(REPO_ROOT, 'scripts', 'runOfficialReleaseCheck.cjs'),
    ]);

    const tsxCli = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    if (fs.existsSync(tsxCli)) {
      runCheck('Testes Etapa 5 + Integração Nativa', process.execPath, [
        tsxCli,
        '--test',
        path.join(REPO_ROOT, 'tests', 'etapa5NativeWebRtcHardening.test.ts'),
        path.join(REPO_ROOT, 'tests', 'nativeEngineIntegration.test.ts'),
      ]);
    }

    const allChecksOk = checks.every((c) => c.ok);
    report.stages.projectChecks = {
      status: allChecksOk ? 'PASSED' : 'FAILED',
      summary: `${checks.filter((c) => c.ok).length}/${checks.length} aprovados`,
      checks,
    };
  }

  const requiredStages = [
    report.stages.nativeToNative,
    report.stages.browserSynthetic,
    report.stages.browserDxgi,
  ];
  const allRequiredPassed = requiredStages.every((s) => s.status === 'PASSED');
  const wgcFailed = report.stages.browserWgcWindow.status === 'FAILED';
  const checksFailed = report.stages.projectChecks.status === 'FAILED';

  report.overallStatus =
    allRequiredPassed && !wgcFailed && !checksFailed ? 'PASSED' : 'FAILED_TRANSPORT';
  persistAndExit(report.overallStatus === 'PASSED' ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error('[ERRO FATAL]', err instanceof Error ? err.stack || err.message : String(err));
    process.exit(1);
  });
}
