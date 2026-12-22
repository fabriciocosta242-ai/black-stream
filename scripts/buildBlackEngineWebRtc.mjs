#!/usr/bin/env node
/**
 * BLACK STREAM 1.0.6 — Automated Windows x64 Build for black_engine_webrtc.exe
 *
 * Compiles native/black-engine-webrtc using CMake + MSVC x64 with:
 *  - Configurable TLS backend: OpenSSL (recommended, auto-detected when installed locally)
 *    or MbedTLS v3.6.2 (optional fallback)
 *  - Separate CMake build cache directories per TLS backend (build-openssl vs build-mbedtls)
 *    so switching TLS stacks never corrupts CMakeCache.txt or triggers LNK2038 CRT mismatches
 *  - Automatic static MSVC CRT (/MT) alignment when OpenSSL comes from vcpkg x64-windows-static
 *  - Static libopus v1.5.2 compilation for native synchronized WASAPI audio
 *  - Build metadata output (native/black-engine-webrtc/bin/build-meta.json) for honest runtime probing
 *  - Zero DEP0190 warnings (never uses shell: true with args array)
 *
 * Usage:
 *   node scripts/buildBlackEngineWebRtc.mjs
 *   node scripts/buildBlackEngineWebRtc.mjs --tls-backend openssl
 *   node scripts/buildBlackEngineWebRtc.mjs --tls-backend openssl --openssl-root "C:\path\to\x64-windows-static"
 *   node scripts/buildBlackEngineWebRtc.mjs --tls-backend mbedtls
 *   node scripts/buildBlackEngineWebRtc.mjs --force
 *   node scripts/buildBlackEngineWebRtc.mjs --clean
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  buildAndInstallMbedTlsIfNeeded,
  detectWindowsBuildTools,
  findCmakeExecutable,
  prepareLibDataChannel,
  resolveTlsBackendSelection,
  resolveVisualStudioGenerator,
  verifyPreparedDependencies,
} from './prepareLibDataChannel.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SOURCE_DIR = path.join(ROOT_DIR, 'native', 'black-engine-webrtc');
const OUTPUT_BINARY = path.join(SOURCE_DIR, 'bin', 'black_engine_webrtc.exe');
const BUILD_META_PATH = path.join(SOURCE_DIR, 'bin', 'build-meta.json');

export function resolveVisualStudioCmakeGenerator(vsInstallPath = '') {
  return resolveVisualStudioGenerator(vsInstallPath);
}

export function resolveWebRtcBuildDir(rootDir = ROOT_DIR, tlsBackend = 'openssl') {
  const safeBackend = String(tlsBackend || 'openssl').toLowerCase() === 'mbedtls' ? 'mbedtls' : 'openssl';
  return path.join(path.resolve(rootDir, 'native', 'black-engine-webrtc'), `build-${safeBackend}`);
}

export function readWebRtcBuildMeta(rootDir = ROOT_DIR) {
  const metaPath = path.join(path.resolve(rootDir, 'native', 'black-engine-webrtc'), 'bin', 'build-meta.json');
  if (!fs.existsSync(metaPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    return null;
  }
}

export function isWebRtcBinaryUpToDate(rootDir = ROOT_DIR, expected = null) {
  const srcDir = path.resolve(rootDir, 'native', 'black-engine-webrtc');
  const binPath = path.join(srcDir, 'bin', 'black_engine_webrtc.exe');
  if (!fs.existsSync(binPath)) return false;

  if (expected) {
    const meta = readWebRtcBuildMeta(rootDir);
    if (!meta) return false;
    if (expected.version && meta.version !== expected.version) return false;
    if (expected.tlsBackend && meta.tlsBackend !== expected.tlsBackend) return false;
    if (typeof expected.opusEnabled === 'boolean' && meta.opusEnabled !== expected.opusEnabled) return false;
  }

  const binMtime = fs.statSync(binPath).mtimeMs;
  const inputs = [
    path.join(srcDir, 'CMakeLists.txt'),
    path.join(srcDir, 'src', 'webrtc_helper_main.cpp'),
    path.join(srcDir, 'src', 'live_frame_cadence.h'),
    path.join(srcDir, 'src', 'desktop_receiver_feedback.h'),
    path.join(srcDir, 'src', 'desktop_send_spacing.h'),
    path.join(srcDir, 'src', 'desktop_ice.h'),
    path.join(srcDir, 'src', 'desktop_media_timing.h'),
  ];
  for (const file of inputs) {
    if (fs.existsSync(file) && fs.statSync(file).mtimeMs > binMtime) {
      return false;
    }
  }
  return true;
}

export function buildWebRtcCmakeConfigureArgs(options = {}) {
  const sourceDir = options.sourceDir || SOURCE_DIR;
  const tlsBackend = String(options.tlsBackend || 'openssl').toLowerCase() === 'mbedtls' ? 'mbedtls' : 'openssl';
  const buildDir = options.buildDir || resolveWebRtcBuildDir(ROOT_DIR, tlsBackend);
  const enableOpus = options.enableOpus !== false;
  const msvcStaticRuntime = Boolean(options.msvcStaticRuntime);
  const generatorInfo = resolveVisualStudioCmakeGenerator(options.vsInstallPath);
  const args = ['-S', sourceDir, '-B', buildDir];

  if (generatorInfo.generator) {
    args.push('-G', generatorInfo.generator, '-A', generatorInfo.arch);
  } else {
    args.push('-A', 'x64');
  }

  args.push('-DCMAKE_POLICY_VERSION_MINIMUM=3.5');
  args.push('-DCMAKE_BUILD_TYPE=Release');
  args.push(`-DBLACK_ENGINE_TLS_BACKEND=${tlsBackend}`);
  args.push(`-DBLACK_ENGINE_MSVC_STATIC_RT=${msvcStaticRuntime ? 'ON' : 'OFF'}`);
  args.push('-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded$<$<CONFIG:Debug>:Debug>' + (msvcStaticRuntime ? '' : 'DLL'));
  args.push(`-DBLACK_ENGINE_ENABLE_OPUS=${enableOpus ? 'ON' : 'OFF'}`);
  args.push(`-DUSE_MBEDTLS=${tlsBackend === 'mbedtls' ? 'ON' : 'OFF'}`);
  args.push('-DNO_WEBSOCKET=ON');
  args.push('-DNO_EXAMPLES=ON');
  args.push('-DNO_TESTS=ON');
  args.push('-DENABLE_MEDIA=ON');

  if (tlsBackend === 'openssl' && options.opensslRoot) {
    args.push(`-DBLACK_ENGINE_OPENSSL_ROOT=${options.opensslRoot}`);
    args.push(`-DOPENSSL_ROOT_DIR=${options.opensslRoot}`);
    args.push('-DOPENSSL_USE_STATIC_LIBS=ON');
    if (msvcStaticRuntime) {
      args.push('-DOPENSSL_MSVC_STATIC_RT=ON');
    }
  }
  if (options.libdatachannelSourceDir) {
    args.push(`-DBLACK_ENGINE_LIBDATACHANNEL_SOURCE_DIR=${options.libdatachannelSourceDir}`);
  }
  if (enableOpus && options.opusSourceDir) {
    args.push(`-DBLACK_ENGINE_OPUS_SOURCE_DIR=${options.opusSourceDir}`);
  }
  if (tlsBackend === 'mbedtls' && options.mbedtlsSourceDir) {
    args.push(`-DBLACK_ENGINE_MBEDTLS_SOURCE_DIR=${options.mbedtlsSourceDir}`);
  }
  if (tlsBackend === 'mbedtls' && options.mbedtlsInstallDir) {
    args.push(`-DBLACK_ENGINE_MBEDTLS_INSTALL_DIR=${options.mbedtlsInstallDir}`);
  }
  if (options.libdatachannelRoot) {
    args.push(`-DLIBDATACHANNEL_ROOT=${options.libdatachannelRoot}`);
  }
  return args;
}

// Validate generated Release projects (does not claim to inspect prebuilt libraries).
export function verifyGeneratedWebRtcRuntime(buildDir, staticRuntime) {
  const expected = staticRuntime ? 'MultiThreaded' : 'MultiThreadedDLL';
  const known = /^(black_engine_webrtc|datachannel(?:-static)?|juice(?:-static)?|srtp2|usrsctp|opus)\.vcxproj$/i;
  const checked = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (known.test(entry.name)) {
        const xml = fs.readFileSync(full, 'utf8');
        for (const group of xml.matchAll(/<ItemDefinitionGroup\b([^>]*)>([\s\S]*?)<\/ItemDefinitionGroup>/g)) {
          if (!group[1].includes('Release|x64')) continue;
          const actual = group[2].match(/<RuntimeLibrary>([^<]+)<\/RuntimeLibrary>/)?.[1];
          if (actual !== expected) throw new Error(`CRT inconsistente em ${entry.name}: esperado ${expected}, encontrado ${actual || 'indefinido'}. Execute --clean.`);
          checked.push(entry.name);
        }
      }
    }
  }
  walk(buildDir);
  if (!checked.includes('black_engine_webrtc.vcxproj')) {
    throw new Error('Não foi possível verificar o CRT Release x64 do helper.');
  }
  return checked;
}

export function buildWebRtcCmakeBuildArgs(options = {}) {
  const tlsBackend = String(options.tlsBackend || 'openssl').toLowerCase() === 'mbedtls' ? 'mbedtls' : 'openssl';
  const buildDir = options.buildDir || resolveWebRtcBuildDir(ROOT_DIR, tlsBackend);
  const jobs = Number.isFinite(options.jobs) && options.jobs > 0
    ? Math.trunc(options.jobs)
    : Math.max(2, Math.min(os.cpus()?.length || 4, 16));
  return ['--build', buildDir, '--config', 'Release', '--parallel', String(jobs)];
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function runStep(executable, args, label) {
  console.log(`[build-black-engine-webrtc] ${label}...`);
  const res = spawnSync(executable, args, {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    shell: false,
    windowsHide: true,
  });
  if (res.error) {
    throw new Error(`${label} falhou ao iniciar (${executable}): ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`${label} terminou com código ${res.status}.`);
  }
}

export function buildBlackEngineWebRtc(options = {}) {
  const enableOpus = options.enableOpus !== false;
  const tlsSelection = resolveTlsBackendSelection({
    tlsBackend: options.tlsBackend,
    opensslRoot: options.opensslRoot,
  });

  if (!tlsSelection.ok) {
    return {
      ok: false,
      stage: 'select-tls-backend',
      error: tlsSelection.error,
      tlsSelection,
    };
  }

  if (process.platform !== 'win32') {
    return {
      ok: false,
      skipped: true,
      reason: 'non-windows-platform',
      tlsBackend: tlsSelection.backend,
      opusEnabled: enableOpus,
      message: 'black_engine_webrtc.exe só pode ser compilado nativamente no Windows x64 com CMake + MSVC.',
    };
  }

  const tlsBackend = tlsSelection.backend;
  const buildDir = resolveWebRtcBuildDir(ROOT_DIR, tlsBackend);
  const force = Boolean(options.force || options.clean);

  if (!force && isWebRtcBinaryUpToDate(ROOT_DIR, { tlsBackend, opusEnabled: enableOpus })) {
    const stat = fs.statSync(OUTPUT_BINARY);
    const meta = readWebRtcBuildMeta(ROOT_DIR);
    return {
      ok: true,
      upToDate: true,
      tlsBackend,
      tlsReason: tlsSelection.reason,
      opensslVersion: tlsSelection.openssl?.version || null,
      msvcStaticRuntime: tlsSelection.msvcStaticRuntime,
      opusEnabled: enableOpus,
      binaryPath: OUTPUT_BINARY,
      sizeBytes: stat.size,
      sha256: sha256File(OUTPUT_BINARY),
      buildMeta: meta,
    };
  }

  if (options.clean && fs.existsSync(buildDir)) {
    fs.rmSync(buildDir, { recursive: true, force: true });
  }

  let depStatus = verifyPreparedDependencies(ROOT_DIR, {
    tlsBackend,
    opensslRoot: options.opensslRoot,
    enableOpus,
  });
  const libdcUpgradedBeforeBuild = Boolean(depStatus.libdatachannelNeedsUpgrade);
  if ((!depStatus.ready || depStatus.libdatachannelNeedsUpgrade) && options.prepareDeps !== false) {
    const prep = prepareLibDataChannel({
      checkOnly: false,
      skipMbedTlsBuild: true,
      tlsBackend,
      opensslRoot: options.opensslRoot,
      enableOpus,
    });
    if (!prep.ok) {
      return { ok: false, stage: 'prepare-deps', error: prep.error || 'Falha ao preparar dependências.' };
    }
    depStatus = verifyPreparedDependencies(ROOT_DIR, {
      tlsBackend,
      opensslRoot: options.opensslRoot,
      enableOpus,
    });
  }

  const tools = detectWindowsBuildTools({ opensslRoot: options.opensslRoot });
  const cmake = findCmakeExecutable();
  if (!cmake.found || !cmake.path) {
    return {
      ok: false,
      stage: 'detect-cmake',
      error: 'CMake não encontrado no PATH nem no Visual Studio. Instale CMake ou o componente C++ CMake tools no Visual Studio Installer.',
      tools,
    };
  }

  if (!tools.msvc.found) {
    return {
      ok: false,
      stage: 'detect-msvc',
      error: 'MSVC x64 Build Tools não encontrado via vswhere.exe.',
      tools,
    };
  }

  let mbedRes = { ok: true, status: 'skipped-using-openssl' };
  if (tlsBackend === 'mbedtls') {
    mbedRes = buildAndInstallMbedTlsIfNeeded({
      rootDir: ROOT_DIR,
      tools,
      force: Boolean(options.clean),
    });
    depStatus = verifyPreparedDependencies(ROOT_DIR, {
      tlsBackend,
      opensslRoot: options.opensslRoot,
      enableOpus,
    });
  }

  const cmakeCachePath = path.join(buildDir, 'CMakeCache.txt');
  const cmakeListsMtime = fs.existsSync(path.join(SOURCE_DIR, 'CMakeLists.txt'))
    ? fs.statSync(path.join(SOURCE_DIR, 'CMakeLists.txt')).mtimeMs
    : 0;
  const cacheMtime = fs.existsSync(cmakeCachePath) ? fs.statSync(cmakeCachePath).mtimeMs : 0;
  const needsConfigure =
    force ||
    !fs.existsSync(cmakeCachePath) ||
    mbedRes.status === 'built-and-installed' ||
    libdcUpgradedBeforeBuild ||
    cmakeListsMtime > cacheMtime;

  if (needsConfigure) {
    const configureArgs = buildWebRtcCmakeConfigureArgs({
      sourceDir: SOURCE_DIR,
      buildDir,
      tlsBackend,
      opensslRoot: tlsSelection.openssl?.rootDir || undefined,
      msvcStaticRuntime: tlsSelection.msvcStaticRuntime,
      enableOpus,
      vsInstallPath: tools.msvc.installPath,
      libdatachannelSourceDir: depStatus.libdcReady ? depStatus.libdatachannelSourceDir : undefined,
      opusSourceDir: depStatus.opusReady ? depStatus.opusSourceDir : undefined,
      mbedtlsSourceDir: depStatus.mbedReady ? depStatus.mbedtlsSourceDir : undefined,
      mbedtlsInstallDir: depStatus.mbedtlsInstallDir,
      libdatachannelRoot: process.env.LIBDATACHANNEL_ROOT || undefined,
    });
    runStep(
      cmake.path,
      configureArgs,
      `CMake configure (TLS=${tlsBackend}${tlsSelection.msvcStaticRuntime ? ' /MT' : ''}, Opus=${enableOpus ? 'v1.5.2' : 'OFF'}, libdatachannel v0.24.7)`,
    );
  } else {
    console.log(`[build-black-engine-webrtc] CMakeCache existente (${path.basename(buildDir)}) reutilizado (build incremental)...`);
  }

  const checkedRuntimeProjects = verifyGeneratedWebRtcRuntime(buildDir, tlsSelection.msvcStaticRuntime);
  console.log(`[build-black-engine-webrtc] CRT Release x64 verificado: ${checkedRuntimeProjects.join(', ')}`);
  const buildArgs = buildWebRtcCmakeBuildArgs({ buildDir, tlsBackend });
  runStep(cmake.path, buildArgs, `CMake build Release x64 (${tlsBackend})`);

  if (!fs.existsSync(OUTPUT_BINARY)) {
    return {
      ok: false,
      stage: 'verify-binary',
      error: `Compilação terminou mas binário não foi encontrado em ${OUTPUT_BINARY}`,
    };
  }

  const stat = fs.statSync(OUTPUT_BINARY);
  const sha256 = sha256File(OUTPUT_BINARY);
  const buildMeta = {
    version: '1.0.8',
    tlsBackend,
    tlsReason: tlsSelection.reason,
    opensslVersion: tlsBackend === 'openssl' ? (tlsSelection.openssl?.version || '3.x') : null,
    mbedtlsVersion: tlsBackend === 'mbedtls' ? '3.6.2' : null,
    msvcStaticRuntime: tlsSelection.msvcStaticRuntime,
    libdatachannelVersion: '0.24.7',
    opusEnabled: enableOpus,
    opusVersion: enableOpus ? '1.5.2' : null,
    audioMode: enableOpus ? 'native-opus-wasapi' : 'experimental-video-only',
    builtAt: new Date().toISOString(),
    sizeBytes: stat.size,
    sha256,
  };
  fs.mkdirSync(path.dirname(BUILD_META_PATH), { recursive: true });
  fs.writeFileSync(BUILD_META_PATH, `${JSON.stringify(buildMeta, null, 2)}\n`, 'utf8');

  return {
    ok: true,
    upToDate: false,
    tlsBackend,
    tlsReason: tlsSelection.reason,
    opensslVersion: buildMeta.opensslVersion,
    msvcStaticRuntime: tlsSelection.msvcStaticRuntime,
    opusEnabled: enableOpus,
    mbedtlsStatus: mbedRes.status,
    buildDir,
    binaryPath: OUTPUT_BINARY,
    sizeBytes: stat.size,
    sha256,
    cmakeVersion: cmake.version,
    vsInstallPath: tools.msvc.installPath,
    buildMeta,
  };
}

function parseCliArgs(argv) {
  const opts = {
    clean: false,
    force: false,
    prepareDeps: true,
    tlsBackend: 'auto',
    opensslRoot: undefined,
    enableOpus: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--clean') opts.clean = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--no-prepare-deps') opts.prepareDeps = false;
    else if (a === '--no-opus') opts.enableOpus = false;
    else if (a === '--tls-backend' && argv[i + 1]) opts.tlsBackend = argv[++i];
    else if (a === '--openssl-root' && argv[i + 1]) opts.opensslRoot = argv[++i];
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const opts = parseCliArgs(process.argv.slice(2));
  try {
    const result = buildBlackEngineWebRtc(opts);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) {
      process.exit(result.skipped ? 0 : 1);
    }
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }, null, 2));
    process.exit(1);
  }
}
