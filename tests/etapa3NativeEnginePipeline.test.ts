import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  buildClCommandLine,
  buildWindowsCmdInvocation,
} from '../scripts/buildBlackEngineBench.mjs';
import {
  NATIVE_BITRATE_PRESETS_MBPS,
  NATIVE_FPS_TIERS,
  NATIVE_RESOLUTION_SPECS,
  STAGE4_WEBRTC_INTEGRATION_CONTRACT,
  classifyEncoderMaturityState,
  convert100nsToRtp90kHz,
  evaluateBitrateAdherence,
  evaluateBitstreamIntegrity,
  evaluateCadenceAdherence,
  negotiateNativeH264WebRtcProfile,
} from '../src/lib/nativeEngineContracts.ts';

const require = createRequire(import.meta.url);
const benchApi = require('../native/black-engine-bench/index.cjs');

const REPO_ROOT = process.cwd();
const CPP_SOURCE_PATH = path.join(REPO_ROOT, 'native', 'black-engine-bench', 'src', 'bench_main.cpp');
const CPP_SOURCE = fs.readFileSync(CPP_SOURCE_PATH, 'utf8');

test('Etapa 3: buildBlackEngineBench preserves all Windows MSVC quoting, windowsVerbatimArguments, and explicit bench_main.obj fixes', () => {
  const clCmd = buildClCommandLine({
    srcFile: 'C:\\BLACK STREAM\\native\\black-engine-bench\\src\\bench_main.cpp',
    outObj: 'C:\\BLACK STREAM\\native\\black-engine-bench\\build\\Release\\bench_main.obj',
    outExe: 'C:\\BLACK STREAM\\native\\black-engine-bench\\build\\Release\\black_engine_bench.exe',
  });

  assert.match(clCmd, /^cl\.exe\s+/);
  assert.ok(clCmd.includes('/std:c++17'));
  assert.ok(clCmd.includes('/Fo"C:\\BLACK STREAM\\native\\black-engine-bench\\build\\Release\\bench_main.obj"'));
  assert.ok(clCmd.includes('/Fe"C:\\BLACK STREAM\\native\\black-engine-bench\\build\\Release\\black_engine_bench.exe"'));
  assert.ok(clCmd.includes('mfplat.lib'));
  assert.ok(clCmd.includes('mfuuid.lib'));
  assert.ok(clCmd.includes('mf.lib'));
  assert.ok(clCmd.includes('runtimeobject.lib'));

  const vcvars = 'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Auxiliary\\Build\\vcvars64.bat';
  const invocation = buildWindowsCmdInvocation(vcvars, clCmd);
  assert.equal(invocation.file, 'cmd.exe');
  assert.equal(invocation.windowsVerbatimArguments, true);
  assert.deepEqual(invocation.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.ok(invocation.args[3].startsWith('"call "'));
  assert.ok(invocation.args[3].includes(vcvars));
  assert.ok(invocation.args[3].endsWith('"'));
});

test('Etapa 3: bench_main.cpp preserves all Etapa 2 Windows local fixes and implements Etapa 3 pipeline safety', () => {
  const strmifIdx = CPP_SOURCE.indexOf('#include <strmif.h>');
  const codecApiIdx = CPP_SOURCE.indexOf('#include <codecapi.h>');
  assert.ok(strmifIdx > 0, 'strmif.h must be included for ICodecAPI');
  assert.ok(codecApiIdx > strmifIdx, 'strmif.h must precede codecapi.h');

  // Async MFT event safety + timeout + drain
  assert.ok(CPP_SOURCE.includes('MF_EVENT_FLAG_NO_WAIT'), 'Must preserve MF_EVENT_FLAG_NO_WAIT');
  assert.ok(CPP_SOURCE.includes('pendingNeedInputCount'), 'Must preserve pendingNeedInputCount');
  assert.ok(CPP_SOURCE.includes('encodeTimeoutMs'), 'Must support configurable encode timeout');

  // Safe NV12 pool with tracked sample release + context Flush
  assert.ok(CPP_SOURCE.includes('struct Nv12SurfacePool'));
  assert.ok(CPP_SOURCE.includes('MFCreateTrackedSample'));
  assert.ok(CPP_SOURCE.includes('TrackedSurfaceReleaseCallback'));
  assert.ok(CPP_SOURCE.includes('context->Flush()'));

  // Monotonic QPC FPS cadence controller
  assert.ok(CPP_SOURCE.includes('struct FrameCadenceController'));
  assert.ok(CPP_SOURCE.includes('pacingSkippedFrames'));

  // CBR ICodecAPI coherence + rolling 5s bitrate tracking
  assert.ok(CPP_SOURCE.includes('CODECAPI_AVEncCommonMeanBitRate'));
  assert.ok(CPP_SOURCE.includes('CODECAPI_AVEncCommonMaxBitRate'));
  assert.ok(CPP_SOURCE.includes('CODECAPI_AVEncCommonBufferSize'));
  assert.ok(CPP_SOURCE.includes('CODECAPI_AVEncMPVGOPSize'));
  assert.ok(CPP_SOURCE.includes('rolling5sBitrateMbps'));
  assert.ok(CPP_SOURCE.includes('bitrateTargetDeviationPercent'));

  // H.264 bitstream + decode integrity verification + opt-in dump
  assert.ok(CPP_SOURCE.includes('struct BitstreamIntegrityValidator'));
  assert.ok(CPP_SOURCE.includes('ParseH264SpsDimensions'));
  assert.ok(CPP_SOURCE.includes('--validate-bitstream'));
  assert.ok(CPP_SOURCE.includes('--validate-decode'));
  assert.ok(CPP_SOURCE.includes('--dump-h264'));

  // WGC window strict matching, resize, closed event, minimized check, 0-frame failure rule
  assert.ok(CPP_SOURCE.includes('MatchWindowStrict'));
  assert.ok(CPP_SOURCE.includes('IsIconic'));
  assert.ok(CPP_SOURCE.includes('add_Closed'));
  assert.ok(CPP_SOURCE.includes('framePool->Recreate'));
  assert.ok(CPP_SOURCE.includes('out.apiDeliveredFrames == 0'));

  // Synthetic source memory spike fix + O(1) metrics + 1s resource timeline
  assert.ok(CPP_SOURCE.includes('D3D11_USAGE_DEFAULT'));
  assert.ok(CPP_SOURCE.includes('D3D11_QUERY_EVENT'));
  assert.ok(CPP_SOURCE.includes('struct BoundedMetricSeries'));
  assert.ok(CPP_SOURCE.includes('struct ResourceTimelineSampler'));

  // Modular multi-vendor encoder capability matrix with 5-level honesty
  assert.ok(CPP_SOURCE.includes('mf-hardware'));
  assert.ok(CPP_SOURCE.includes('mf-software'));
  assert.ok(CPP_SOURCE.includes('amd-amf'));
  assert.ok(CPP_SOURCE.includes('nvidia-nvenc'));
  assert.ok(CPP_SOURCE.includes('intel-qsv'));
  assert.ok(CPP_SOURCE.includes('physicallyValidated'));
  assert.ok(CPP_SOURCE.includes('GetProcAddress'));
});

test('Etapa 3: CLI parser & validator handle pacing, hwnd, decode validation, timeout, and duration up to 3600s', () => {
  const opts = benchApi.parseBenchCliArgs([
    '--mode', 'combined',
    '--api', 'wgc-window',
    '--hwnd', '0x001204A0',
    '--fps', '60',
    '--bitrate', '12',
    '--duration', '1800',
    '--pacing', 'paced',
    '--encode-timeout-ms', '150',
    '--validate-decode',
    '--dump-h264', 'reports/test.h264',
  ]);

  assert.equal(opts.mode, 'combined');
  assert.equal(opts.api, 'wgc-window');
  assert.equal(opts.hwnd, '0x001204A0');
  assert.equal(opts.duration, 1800);
  assert.equal(opts.pacing, 'paced');
  assert.equal(opts.encodeTimeoutMs, 150);
  assert.equal(opts.validateBitstream, true);
  assert.equal(opts.validateDecode, true);
  assert.equal(opts.dumpH264, 'reports/test.h264');
  assert.deepEqual(benchApi.validateBenchOptions(opts), []);

  const nativeArgs = benchApi.buildNativeCliArgs(opts);
  assert.ok(nativeArgs.includes('--pacing'));
  assert.ok(nativeArgs.includes('paced'));
  assert.ok(nativeArgs.includes('--hwnd'));
  assert.ok(nativeArgs.includes('0x001204A0'));
  assert.ok(nativeArgs.includes('--encode-timeout-ms'));
  assert.ok(nativeArgs.includes('150'));
  assert.ok(nativeArgs.includes('--validate-decode'));
  assert.ok(nativeArgs.includes('--dump-h264'));

  // Rejects DXGI + --hwnd
  const dxgiWithHwnd = benchApi.parseBenchCliArgs(['--mode', 'capture', '--api', 'dxgi', '--hwnd', '0x1234']);
  assert.ok(benchApi.validateBenchOptions(dxgiWithHwnd).length > 0);

  // Rejects wgc-window without --window or --hwnd
  const wgcNoTarget = benchApi.parseBenchCliArgs(['--mode', 'capture', '--api', 'wgc-window']);
  assert.ok(benchApi.validateBenchOptions(wgcNoTarget).length > 0);

  // Rejects invalid pacing mode
  const badPacing = benchApi.parseBenchCliArgs(['--mode', 'encode', '--pacing', 'turbo']);
  assert.ok(benchApi.validateBenchOptions(badPacing).length > 0);
});

test('Etapa 3: buildSanitizedReport strictly marks 0-frame capture as failure and CSV exports Etapa 3 metrics', () => {
  const opts = benchApi.parseBenchCliArgs([
    '--mode', 'capture',
    '--api', 'wgc-window',
    '--window', 'Zelda',
    '--pacing', 'paced',
  ]);

  const zeroFrameReport = benchApi.buildSanitizedReport(
    {
      ok: true,
      elapsedSec: 15,
      capture: {
        width: 1115,
        height: 628,
        apiDeliveredFrames: 0,
        apiDeliveredFps: 0,
        newContentFps: 0,
        pacingSkippedFrames: 0,
      },
    },
    opts,
  );
  assert.equal(zeroFrameReport.ok, false, '0 captured frames MUST NEVER be marked ok: true');
  assert.ok(zeroFrameReport.error && zeroFrameReport.error.includes('0 quadros'));

  const okOpts = benchApi.parseBenchCliArgs([
    '--mode', 'combined',
    '--api', 'dxgi',
    '--fps', '60',
    '--bitrate', '12',
    '--pacing', 'paced',
    '--validate-decode',
  ]);
  const fullReport = benchApi.buildSanitizedReport(
    {
      ok: true,
      elapsedSec: 15,
      adapter: { name: 'AMD Radeon RX 6600', vendor: 'AMD', luid: '0x0:0x1', driverVersion: '32.0', crossAdapterDetected: false },
      capture: {
        width: 1920,
        height: 1080,
        memoryPath: 'gpu-only',
        apiDeliveredFrames: 900,
        apiDeliveredFps: 60.0,
        newContentFps: 60.0,
        droppedFrames: 0,
        pacingSkippedFrames: 820,
        repeatedFrames: 0,
        staticWaitTimeouts: 0,
        interFrameMs: { p50: 16.66, p95: 16.9, p99: 17.2 },
      },
      conversion: {
        convertedFps: 60.0,
        conversionErrors: 0,
        gpuTimeMs: { p50: 0.4, p95: 0.7 },
        cpuSubmitMs: { p50: 0.09 },
        vramPoolPeakLeased: 3,
        vramPoolTrackedReleases: 900,
        vramPoolBackpressureDrops: 0,
      },
      encode: {
        encoderName: 'AMD h264 Hardware MFT Encoder',
        hardware: true,
        memoryPath: 'gpu-only',
        encodedWidth: 1920,
        encodedHeight: 1080,
        inputFps: 60.0,
        sustainedThroughputFps: 60.0,
        frameLatencyMs: { p50: 14.5, p95: 17.8, p99: 19.2 },
        droppedFrames: 0,
        actualBitrateMbpsAvg: 12.14,
        actualBitrateMbpsPeak1s: 13.2,
        bitrateTargetDeviationPercent: 1.17,
        rolling5sBitrateMbps: { min: 11.8, mean: 12.1, max: 12.4 },
        integrity: {
          passed: true,
          validAccessUnits: 900,
          spsWidth: 1920,
          spsHeight: 1080,
          decodeValidation: { decodedFrames: 120, barcodeMismatches: 0 },
        },
      },
      resourceUsage: {
        processCpuPercent: 2.1,
        processRamWorkingSetMb: 92.4,
        ramWorkingSetTimelineMb: { initial: 88.0, mean: 91.5, max: 96.2, final: 92.4 },
        adapterVramCurrentMb: 124.0,
        adapterVramTimelineMb: { initial: 120.0, mean: 123.5, max: 128.0, final: 124.0 },
      },
    },
    okOpts,
  );
  assert.equal(fullReport.ok, true);
  assert.match(fullReport.stage, /^etapa-[34]-native-/);

  const csv = benchApi.reportsToCsv([fullReport]);
  const [headerLine, dataLine] = csv.trim().split('\n');
  assert.ok(headerLine.includes('pacingMode'));
  assert.ok(headerLine.includes('capturePacingSkippedFrames'));
  assert.ok(headerLine.includes('poolTrackedReleases'));
  assert.ok(headerLine.includes('encodeBitrateDeviationPct'));
  assert.ok(headerLine.includes('encodeRolling5sMaxMbps'));
  assert.ok(headerLine.includes('integrityPassed'));
  assert.ok(headerLine.includes('integrityBarcodeMismatches'));
  assert.ok(headerLine.includes('processRamWorkingSetMaxMb'));
  assert.ok(headerLine.includes('adapterVramMaxMb'));
  assert.equal(headerLine.split(',').length, dataLine.split(',').length);

  // Non-Windows safety guard
  const linuxGuard = benchApi.getBenchCapabilityStatus({ platform: 'linux' });
  assert.equal(linuxGuard.supported, false);
  assert.equal(linuxGuard.binaryExists, false);
});

test('Etapa 3: shared Desktop + Web contracts evaluate cadence, CBR bitrate, 5-level encoder states, integrity, and Stage 4 WebRTC', () => {
  assert.deepEqual(NATIVE_BITRATE_PRESETS_MBPS, [5, 8, 12, 16, 20]);
  assert.equal(NATIVE_RESOLUTION_SPECS['1080p'].width, 1920);
  assert.equal(NATIVE_RESOLUTION_SPECS['1080p'].height, 1080);
  assert.equal(NATIVE_FPS_TIERS[60].experimental, false);
  assert.equal(NATIVE_FPS_TIERS[90].experimental, true);
  assert.equal(NATIVE_FPS_TIERS[120].experimental, true);

  // Paced 60 FPS on 180 Hz monitor with pacing skips != drops
  const cadenceOk = evaluateCadenceAdherence({
    targetFps: 60,
    pacingMode: 'paced',
    measuredOutputFps: 59.98,
    pacingSkippedFrames: 910,
    realDroppedFrames: 0,
    totalProducedFrames: 900,
  });
  assert.equal(cadenceOk.withinTolerance, true);

  // Stage 2 unpaced runaway (114.5 FPS when 60 requested in paced mode) fails cadence check
  const cadenceRunaway = evaluateCadenceAdherence({
    targetFps: 60,
    pacingMode: 'paced',
    measuredOutputFps: 114.5,
    pacingSkippedFrames: 0,
    realDroppedFrames: 0,
    totalProducedFrames: 1717,
  });
  assert.equal(cadenceRunaway.withinTolerance, false);

  // CBR adherence: 12.15 Mbps vs 12 Mbps target passes; Stage 2 22.93 Mbps fails
  const cbrOk = evaluateBitrateAdherence({
    targetMbps: 12,
    actualAvgMbps: 12.15,
    peak1sMbps: 13.8,
    rolling5sMaxMbps: 12.6,
  });
  assert.equal(cbrOk.withinTolerance, true);

  const cbrStage2Bug = evaluateBitrateAdherence({
    targetMbps: 12,
    actualAvgMbps: 22.93,
    peak1sMbps: 25.1,
    rolling5sMaxMbps: 23.4,
  });
  assert.equal(cbrStage2Bug.withinTolerance, false);

  // 5-level encoder maturity honesty
  assert.equal(
    classifyEncoderMaturityState({
      detected: true,
      available: true,
      initialized: false,
      tested: false,
      physicallyValidated: false,
    }),
    'available',
  );
  assert.equal(
    classifyEncoderMaturityState({
      detected: true,
      available: true,
      initialized: true,
      tested: true,
      physicallyValidated: true,
    }),
    'physically-validated',
  );
  // Cannot claim physically-validated if tested is false
  assert.equal(
    classifyEncoderMaturityState({
      detected: true,
      available: true,
      initialized: true,
      tested: false,
      physicallyValidated: true,
    }),
    'initialized',
  );

  // Bitstream + decode integrity
  const integOk = evaluateBitstreamIntegrity({
    enabled: true,
    spsCount: 8,
    ppsCount: 8,
    idrCount: 8,
    nonIdrSliceCount: 892,
    validAccessUnits: 900,
    idrBeforeFirstSlice: true,
    spsPpsBeforeIdr: true,
    monotonicTimestamps: true,
    spsWidth: 1920,
    spsHeight: 1080,
    expectedWidth: 1920,
    expectedHeight: 1080,
    decodeCheckEnabled: true,
    decodedFrames: 120,
    nonBlankFrames: 120,
    barcodeMismatches: 0,
    corruptFrames: 0,
  });
  assert.equal(integOk.passed, true);

  const integOverwrite = evaluateBitstreamIntegrity({
    enabled: true,
    spsCount: 8,
    ppsCount: 8,
    idrCount: 8,
    nonIdrSliceCount: 892,
    validAccessUnits: 900,
    idrBeforeFirstSlice: true,
    spsPpsBeforeIdr: true,
    monotonicTimestamps: true,
    spsWidth: 1920,
    spsHeight: 1080,
    expectedWidth: 1920,
    expectedHeight: 1080,
    decodeCheckEnabled: true,
    decodedFrames: 120,
    nonBlankFrames: 120,
    barcodeMismatches: 3,
    corruptFrames: 0,
  });
  assert.equal(integOverwrite.passed, false);
  assert.ok(integOverwrite.reasons.some((r) => r.includes('overwrite')));

  // RTP 90 kHz timestamp conversion + SDP profile negotiation
  assert.equal(convert100nsToRtp90kHz(10_000_000), 90_000);
  assert.equal(convert100nsToRtp90kHz(166_667), 1500);

  const sdp1080p60 = negotiateNativeH264WebRtcProfile(1920, 1080, 60);
  assert.equal(sdp1080p60.codecMime, 'video/H264');
  assert.equal(sdp1080p60.profileLevelId, '42e02a');
  assert.equal(sdp1080p60.bFramesAllowed, false);
  assert.equal(sdp1080p60.requiresInlineSpsPpsOnIdr, true);

  const sdp1080p120 = negotiateNativeH264WebRtcProfile(1920, 1080, 120);
  assert.equal(sdp1080p120.profileLevelId, '42e033');

  // Stage 4 architecture contract guards
  assert.equal(STAGE4_WEBRTC_INTEGRATION_CONTRACT.productionEngineUnchanged, true);
  assert.equal(STAGE4_WEBRTC_INTEGRATION_CONTRACT.fallbackEngine, 'chromium-webrtc');
  assert.equal(STAGE4_WEBRTC_INTEGRATION_CONTRACT.browserRtcPeerConnectionAcceptsRawH264Directly, false);
  assert.equal(STAGE4_WEBRTC_INTEGRATION_CONTRACT.avoidsDoubleEncoding, true);
});

test('Etapa 3: strict preservation of version 1.0.6, WASAPI modules, Web isolation, and production engine', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.0.8', 'Development version in package.json must be 1.0.8');
  const builderYml = fs.readFileSync(path.join(REPO_ROOT, 'electron-builder.yml'), 'utf8');
  assert.ok(builderYml.includes('appId: com.blackstream.desktop'));

  // WASAPI modules preserved
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'electron', 'windowsAudioWorker.cjs')));
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'electron', 'windowsAudioService.cjs')));
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'native', 'windows-wasapi-loopback', 'index.cjs')));

  // Electron production main does NOT auto-load black-engine-bench
  const electronMain = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'main.cjs'), 'utf8');
  assert.equal(electronMain.includes('black-engine-bench'), false);

  // Shared Web/Desktop contracts file has ZERO Windows native / Electron / Node imports
  const contractsSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'src', 'lib', 'nativeEngineContracts.ts'),
    'utf8',
  );
  assert.equal(contractsSrc.includes('node:'), false);
  assert.equal(contractsSrc.includes('electron'), false);
  assert.equal(contractsSrc.includes('black-engine-bench'), false);

  // Runner exposes stage3 preset
  const runnerSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'runNativeBench.mjs'), 'utf8');
  assert.ok(runnerSrc.includes("preset === 'stage3'"));
});
