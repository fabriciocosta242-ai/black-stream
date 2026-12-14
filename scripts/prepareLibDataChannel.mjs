#!/usr/bin/env node
/**
 * BLACK STREAM 1.0.6 — Automated Free Dependency Preparation for BLACK ENGINE NATIVE WebRTC
 *
 * Prepares strictly free, open-source C/C++ dependencies required to compile
 * native/black-engine-webrtc/bin/black_engine_webrtc.exe on Windows x64:
 *  - Primary TLS backend (auto-detected when installed locally): OpenSSL static (e.g. vcpkg x64-windows-static)
 *    for full Chromium/Edge/Firefox/Safari DTLS-SRTP compatibility
 *  - Optional fallback TLS backend: MbedTLS v3.6.2 (recursive submodules + MBEDTLS_SSL_DTLS_SRTP)
 *  - Core WebRTC C++17 stack: libdatachannel v0.24.7 (MPL-2.0) + libjuice + libsrtp + usrsctp + plog
 *  - Synchronized WASAPI audio codec: libopus v1.5.2 (BSD-3-Clause)
 *  - Zero hardcoded usernames, zero shell: true with args (zero DEP0190 warnings), CMake 4.x policy safe
 *
 * Usage:
 *   node scripts/prepareLibDataChannel.mjs
 *   node scripts/prepareLibDataChannel.mjs --tls-backend openssl --openssl-root "C:\path\to\vcpkg\installed\x64-windows-static"
 *   node scripts/prepareLibDataChannel.mjs --tls-backend mbedtls
 *   node scripts/prepareLibDataChannel.mjs --check-only
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const LIBDATACHANNEL_DEPENDENCY_MANIFEST = Object.freeze({
  version: '1.0.6',
  stage: 'native-integration-consolidated',
  costModel: '100%-free-open-source',
  paidServicesUsed: false,
  electronAbiCoupling: false,
  cmakePolicyVersionMinimum: '3.5',
  supportedTlsBackends: Object.freeze(['openssl', 'mbedtls']),
  dependencies: Object.freeze([
    Object.freeze({
      name: 'libdatachannel',
      version: 'v0.24.7',
      license: 'MPL-2.0',
      repository: 'https://github.com/paullouisageneau/libdatachannel.git',
      role: 'Core WebRTC C++17 transport (SDP, DTLS-SRTP, RFC 6184 H.264 + RFC 7587 Opus RTP packetizers, RTCP SR/NACK/PLI)',
      localDir: 'libdatachannel-src',
      estimatedStaticBinaryImpactMB: 2.9,
      required: true,
    }),
    Object.freeze({
      name: 'openssl',
      version: '3.x (local static/vcpkg)',
      license: 'Apache-2.0',
      repository: 'https://github.com/openssl/openssl.git',
      role: 'Primary DTLS 1.2 / SRTP cryptography backend for full Chromium/Edge/Firefox/Safari handshake compatibility',
      localDir: 'external-openssl-prefix',
      estimatedStaticBinaryImpactMB: 4.5,
      required: false,
    }),
    Object.freeze({
      name: 'mbedtls',
      version: 'v3.6.2',
      license: 'Apache-2.0 OR GPL-2.0-or-later',
      repository: 'https://github.com/Mbed-TLS/mbedtls.git',
      role: 'Optional fallback DTLS 1.2 / SRTP cryptography backend with recursive submodules + MBEDTLS_SSL_DTLS_SRTP',
      localDir: 'mbedtls-src',
      installDir: 'mbedtls-install',
      estimatedStaticBinaryImpactMB: 1.9,
      required: false,
    }),
    Object.freeze({
      name: 'opus',
      version: 'v1.5.2',
      license: 'BSD-3-Clause',
      repository: 'https://github.com/xiph/opus.git',
      role: 'Pure C low-latency 48 kHz stereo Opus audio encoder for synchronized WASAPI audio on the same WebRTC PeerConnection',
      localDir: 'opus-src',
      estimatedStaticBinaryImpactMB: 0.6,
      required: true,
    }),
    Object.freeze({
      name: 'libjuice (submodule of libdatachannel)',
      version: 'bundled-with-v0.24.7',
      license: 'MPL-2.0',
      repository: 'https://github.com/paullouisageneau/libjuice.git',
      role: 'ICE / STUN / TURN connectivity agent',
      localDir: 'libdatachannel-src/deps/libjuice',
      estimatedStaticBinaryImpactMB: 0.4,
      required: true,
    }),
    Object.freeze({
      name: 'libsrtp (submodule of libdatachannel)',
      version: 'bundled-with-v0.24.7',
      license: 'BSD-3-Clause',
      repository: 'https://github.com/cisco/libsrtp.git',
      role: 'SRTP / SRTCP media encryption',
      localDir: 'libdatachannel-src/deps/libsrtp',
      estimatedStaticBinaryImpactMB: 0.5,
      required: true,
    }),
    Object.freeze({
      name: 'usrsctp (submodule of libdatachannel)',
      version: 'bundled-with-v0.24.7',
      license: 'BSD-3-Clause',
      repository: 'https://github.com/sctplab/usrsctp.git',
      role: 'SCTP transport bundled by libdatachannel',
      localDir: 'libdatachannel-src/deps/usrsctp',
      estimatedStaticBinaryImpactMB: 0.7,
      required: true,
    }),
    Object.freeze({
      name: 'plog (submodule of libdatachannel)',
      version: 'bundled-with-v0.24.7',
      license: 'MIT',
      repository: 'https://github.com/SergiusTheBest/plog.git',
      role: 'Header-only logger used internally by libdatachannel',
      localDir: 'libdatachannel-src/deps/plog',
      estimatedStaticBinaryImpactMB: 0.05,
      required: true,
    }),
  ]),
});

function runCommandSafe(executable, args, cwd = ROOT_DIR, inheritStdio = false) {
  return spawnSync(executable, args, {
    cwd,
    encoding: 'utf8',
    stdio: inheritStdio ? 'inherit' : 'pipe',
    shell: false,
    windowsHide: true,
  });
}

function readOpenSslVersionFromHeader(includeDir) {
  try {
    const hdr = path.join(includeDir, 'openssl', 'opensslv.h');
    if (!fs.existsSync(hdr)) return null;
    const text = fs.readFileSync(hdr, 'utf8');
    const mStr = text.match(/#\s*define\s+OPENSSL_VERSION_STR\s+"([^"]+)"/);
    if (mStr) return mStr[1];
    const mText = text.match(/#\s*define\s+OPENSSL_VERSION_TEXT\s+"([^"]+)"/);
    return mText ? mText[1] : null;
  } catch {
    return null;
  }
}

export function inspectOpenSslPrefix(candidateRoot, sourceLabel = 'candidate') {
  if (!candidateRoot || typeof candidateRoot !== 'string') return null;
  const resolved = path.resolve(candidateRoot);
  if (!fs.existsSync(resolved)) return null;

  const includeDir = path.join(resolved, 'include');
  const sslHeader = path.join(includeDir, 'openssl', 'ssl.h');
  if (!fs.existsSync(sslHeader)) return null;

  const libPairs = [
    [path.join(resolved, 'lib', 'libssl.lib'), path.join(resolved, 'lib', 'libcrypto.lib'), false],
    [path.join(resolved, 'lib', 'VC', 'x64', 'MT', 'libssl.lib'), path.join(resolved, 'lib', 'VC', 'x64', 'MT', 'libcrypto.lib'), true],
    [path.join(resolved, 'lib', 'VC', 'x64', 'MD', 'libssl.lib'), path.join(resolved, 'lib', 'VC', 'x64', 'MD', 'libcrypto.lib'), false],
    [path.join(resolved, 'lib', 'libssl.a'), path.join(resolved, 'lib', 'libcrypto.a'), false],
  ];

  let matchedPair = null;
  for (const pair of libPairs) {
    if (fs.existsSync(pair[0]) && fs.existsSync(pair[1])) {
      matchedPair = pair;
      break;
    }
  }
  if (!matchedPair) return null;

  const cmakeConfigPath = path.join(resolved, 'share', 'openssl', 'OpenSSLConfig.cmake');
  const binDir = path.join(resolved, 'bin');
  const hasSharedDlls =
    fs.existsSync(binDir) &&
    fs.readdirSync(binDir).some((f) => /^lib(ssl|crypto).*\.dll$/i.test(f));

  const lowerRoot = resolved.toLowerCase();
  const isStaticTriplet =
    matchedPair[2] ||
    lowerRoot.includes('x64-windows-static') ||
    (!hasSharedDlls && matchedPair[0].toLowerCase().endsWith('.lib'));

  return {
    found: true,
    rootDir: resolved,
    includeDir,
    sslLib: matchedPair[0],
    cryptoLib: matchedPair[1],
    cmakeConfigExists: fs.existsSync(cmakeConfigPath),
    version: readOpenSslVersionFromHeader(includeDir),
    isStaticTriplet,
    msvcStaticRuntime: lowerRoot.includes('x64-windows-static') || matchedPair[2],
    source: sourceLabel,
  };
}

export function detectOpenSslInstall(options = {}) {
  const candidates = [];
  if (options.opensslRoot) {
    candidates.push([options.opensslRoot, 'cli:--openssl-root']);
  }
  if (process.env.BLACK_ENGINE_OPENSSL_ROOT) {
    candidates.push([process.env.BLACK_ENGINE_OPENSSL_ROOT, 'env:BLACK_ENGINE_OPENSSL_ROOT']);
  }
  if (process.env.OPENSSL_ROOT_DIR) {
    candidates.push([process.env.OPENSSL_ROOT_DIR, 'env:OPENSSL_ROOT_DIR']);
  }
  if (process.env.VCPKG_ROOT) {
    candidates.push([path.join(process.env.VCPKG_ROOT, 'installed', 'x64-windows-static'), 'env:VCPKG_ROOT/x64-windows-static']);
    candidates.push([path.join(process.env.VCPKG_ROOT, 'installed', 'x64-windows'), 'env:VCPKG_ROOT/x64-windows']);
  }

  const homeDir = options.homeDir || os.homedir();
  if (homeDir) {
    candidates.push([path.join(homeDir, 'Downloads', 'vcpkg', 'installed', 'x64-windows-static'), 'home:Downloads/vcpkg/x64-windows-static']);
    candidates.push([path.join(homeDir, 'vcpkg', 'installed', 'x64-windows-static'), 'home:vcpkg/x64-windows-static']);
    candidates.push([path.join(homeDir, 'Downloads', 'vcpkg', 'installed', 'x64-windows'), 'home:Downloads/vcpkg/x64-windows']);
  }

  if (process.platform === 'win32') {
    candidates.push(['C:\\vcpkg\\installed\\x64-windows-static', 'system:C:\\vcpkg\\x64-windows-static']);
    candidates.push(['C:\\vcpkg\\installed\\x64-windows', 'system:C:\\vcpkg\\x64-windows']);
    candidates.push(['C:\\Program Files\\OpenSSL-Win64', 'system:ProgramFiles/OpenSSL-Win64']);
  }

  for (const [dir, label] of candidates) {
    const inspected = inspectOpenSslPrefix(dir, label);
    if (inspected) return inspected;
  }

  return {
    found: false,
    rootDir: null,
    includeDir: null,
    sslLib: null,
    cryptoLib: null,
    cmakeConfigExists: false,
    version: null,
    isStaticTriplet: false,
    msvcStaticRuntime: false,
    source: null,
  };
}

export function resolveTlsBackendSelection(options = {}) {
  const requestedRaw = String(options.tlsBackend || process.env.BLACK_ENGINE_TLS_BACKEND || 'auto').trim().toLowerCase();
  const requested = requestedRaw === 'openssl' || requestedRaw === 'mbedtls' ? requestedRaw : 'auto';
  const openssl = options.opensslInfo || detectOpenSslInstall({
    opensslRoot: options.opensslRoot,
    homeDir: options.homeDir,
  });

  if (requested === 'openssl') {
    if (!openssl.found) {
      return {
        ok: false,
        requested,
        backend: 'openssl',
        openssl,
        msvcStaticRuntime: false,
        error:
          'OpenSSL foi solicitado (--tls-backend openssl), mas libssl.lib/libcrypto.lib e include/openssl/ssl.h não foram encontrados. Informe --openssl-root ou defina BLACK_ENGINE_OPENSSL_ROOT / OPENSSL_ROOT_DIR.',
      };
    }
    return {
      ok: true,
      requested,
      backend: 'openssl',
      openssl,
      msvcStaticRuntime: Boolean(openssl.msvcStaticRuntime),
      reason: `explicit-openssl (${openssl.source})`,
    };
  }

  if (requested === 'mbedtls') {
    return {
      ok: true,
      requested,
      backend: 'mbedtls',
      openssl,
      msvcStaticRuntime: false,
      reason: 'explicit-mbedtls-fallback',
    };
  }

  // auto: prefer OpenSSL whenever verified locally (browser DTLS compatibility), fallback to MbedTLS
  if (openssl.found) {
    return {
      ok: true,
      requested: 'auto',
      backend: 'openssl',
      openssl,
      msvcStaticRuntime: Boolean(openssl.msvcStaticRuntime),
      reason: `auto-detected-openssl (${openssl.source})`,
    };
  }

  return {
    ok: true,
    requested: 'auto',
    backend: 'mbedtls',
    openssl,
    msvcStaticRuntime: false,
    reason: 'auto-fallback-mbedtls (OpenSSL local não detectado)',
  };
}

export function findVsWherePath() {
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

export function findCmakeExecutable() {
  const probe = runCommandSafe('cmake', ['--version']);
  if (probe.status === 0) {
    return { found: true, path: 'cmake', version: String(probe.stdout || '').split(/\r?\n/)[0]?.trim() || 'unknown' };
  }
  if (process.platform === 'win32') {
    const vswhere = findVsWherePath();
    if (vswhere) {
      const res = runCommandSafe(vswhere, [
        '-latest',
        '-products', '*',
        '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        '-property', 'installationPath',
      ]);
      const installPath = String(res.stdout || '').trim().split(/\r?\n/)[0]?.trim();
      if (installPath) {
        const bundledCmake = path.join(
          installPath,
          'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake', 'CMake', 'bin', 'cmake.exe',
        );
        if (fs.existsSync(bundledCmake)) {
          const ver = runCommandSafe(bundledCmake, ['--version']);
          return {
            found: true,
            path: bundledCmake,
            version: String(ver.stdout || '').split(/\r?\n/)[0]?.trim() || 'vs-bundled',
          };
        }
      }
    }
  }
  return { found: false, path: null, version: null };
}

export function resolveVisualStudioGenerator(vsInstallPath = '') {
  const normalized = String(vsInstallPath || '').toLowerCase();
  if (normalized.includes('2026') || normalized.includes('\\18\\') || normalized.includes('/18/')) {
    return { generator: 'Visual Studio 18 2026', arch: 'x64' };
  }
  if (normalized.includes('2022') || normalized.includes('\\17\\') || normalized.includes('/17/')) {
    return { generator: 'Visual Studio 17 2022', arch: 'x64' };
  }
  if (normalized.includes('2019') || normalized.includes('\\16\\') || normalized.includes('/16/')) {
    return { generator: 'Visual Studio 16 2019', arch: 'x64' };
  }
  return { generator: null, arch: 'x64' };
}

export function detectWindowsBuildTools(options = {}) {
  const gitRes = runCommandSafe('git', ['--version']);
  const cmakeInfo = findCmakeExecutable();
  const vswherePath = process.platform === 'win32' ? findVsWherePath() : null;
  let vsInstallPath = null;
  if (vswherePath) {
    const vsRes = runCommandSafe(vswherePath, [
      '-latest',
      '-products', '*',
      '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property', 'installationPath',
    ]);
    vsInstallPath = String(vsRes.stdout || '').trim().split(/\r?\n/)[0]?.trim() || null;
  }
  const openssl = detectOpenSslInstall({ opensslRoot: options.opensslRoot });

  return {
    platform: process.platform,
    arch: process.arch,
    git: {
      found: gitRes.status === 0,
      version: gitRes.status === 0 ? String(gitRes.stdout || '').trim() : null,
    },
    cmake: cmakeInfo,
    msvc: {
      found: Boolean(vsInstallPath),
      vswherePath,
      installPath: vsInstallPath,
    },
    openssl,
  };
}

export function ensureMbedTlsDtlsSrtpConfig(configPath) {
  if (!configPath || !fs.existsSync(configPath)) {
    return { ok: false, changed: false, enabled: false, reason: 'config-missing' };
  }
  const original = fs.readFileSync(configPath, 'utf8');
  if (/^\s*#define\s+MBEDTLS_SSL_DTLS_SRTP\b/m.test(original)) {
    return { ok: true, changed: false, enabled: true, reason: 'already-enabled' };
  }
  const commentedRe = /^(\s*)\/\/\s*#define\s+MBEDTLS_SSL_DTLS_SRTP\b/m;
  let updated;
  if (commentedRe.test(original)) {
    updated = original.replace(commentedRe, '$1#define MBEDTLS_SSL_DTLS_SRTP');
  } else {
    updated = `${original}\n/* Enabled automatically by BLACK STREAM 1.0.6 for WebRTC DTLS-SRTP */\n#define MBEDTLS_SSL_DTLS_SRTP\n`;
  }
  fs.writeFileSync(configPath, updated, 'utf8');
  return { ok: true, changed: true, enabled: true, reason: 'patched' };
}

export function isMbedTlsDtlsSrtpEnabled(configPath) {
  if (!configPath || !fs.existsSync(configPath)) return false;
  const content = fs.readFileSync(configPath, 'utf8');
  return /^\s*#define\s+MBEDTLS_SSL_DTLS_SRTP\b/m.test(content);
}

export function verifyMbedTlsInstall(rootDir = ROOT_DIR) {
  const thirdParty = path.resolve(rootDir, 'native', 'black-engine-webrtc', 'third_party');
  const installDir = path.join(thirdParty, 'mbedtls-install');
  const libDir = path.join(installDir, 'lib');
  const mbedtlsLib = path.join(libDir, 'mbedtls.lib');
  const mbedcryptoLib = path.join(libDir, 'mbedcrypto.lib');
  const mbedx509Lib = path.join(libDir, 'mbedx509.lib');
  const cmakeCfg = path.join(libDir, 'cmake', 'MbedTLS', 'MbedTLSConfig.cmake');
  const installedConfigH = path.join(installDir, 'include', 'mbedtls', 'mbedtls_config.h');

  const libsExist =
    fs.existsSync(mbedtlsLib) &&
    fs.existsSync(mbedcryptoLib) &&
    fs.existsSync(mbedx509Lib);
  const cmakeConfigExists = fs.existsSync(cmakeCfg);
  const dtlsSrtpEnabled = isMbedTlsDtlsSrtpEnabled(installedConfigH);

  return {
    ready: libsExist && cmakeConfigExists && dtlsSrtpEnabled,
    installDir,
    libDir,
    mbedtlsLib,
    mbedcryptoLib,
    mbedx509Lib,
    cmakeCfg,
    installedConfigH,
    libsExist,
    cmakeConfigExists,
    dtlsSrtpEnabled,
  };
}

export function verifyPreparedDependencies(rootDir = ROOT_DIR, options = {}) {
  const thirdParty = path.resolve(rootDir, 'native', 'black-engine-webrtc', 'third_party');
  const libdcDir = path.join(thirdParty, 'libdatachannel-src');
  const mbedDir = path.join(thirdParty, 'mbedtls-src');
  const mbedBuildDir = path.join(thirdParty, 'mbedtls-build');
  const opusDir = path.join(thirdParty, 'opus-src');
  const manifestFile = path.join(thirdParty, 'DEPENDENCIES.json');

  const libdcReady = fs.existsSync(path.join(libdcDir, 'CMakeLists.txt'));
  let libdcTag = null;
  if (libdcReady && fs.existsSync(path.join(libdcDir, '.git'))) {
    const tagRes = runCommandSafe('git', ['describe', '--tags', '--exact-match'], libdcDir);
    if (tagRes.status === 0) {
      libdcTag = String(tagRes.stdout || '').trim() || null;
    }
  }
  const opusReady = fs.existsSync(path.join(opusDir, 'CMakeLists.txt'));
  const mbedReady = fs.existsSync(path.join(mbedDir, 'CMakeLists.txt'));
  const mbedFrameworkReady = fs.existsSync(path.join(mbedDir, 'framework', 'CMakeLists.txt')) ||
    fs.existsSync(path.join(mbedDir, 'framework', 'README.md'));
  const mbedConfigPath = path.join(mbedDir, 'include', 'mbedtls', 'mbedtls_config.h');
  const mbedDtlsSrtpEnabled = isMbedTlsDtlsSrtpEnabled(mbedConfigPath);
  const mbedInstall = verifyMbedTlsInstall(rootDir);
  const tlsSelection = resolveTlsBackendSelection({
    tlsBackend: options.tlsBackend,
    opensslRoot: options.opensslRoot,
  });
  const manifestReady = fs.existsSync(manifestFile);

  const tlsReady = tlsSelection.backend === 'openssl' ? Boolean(tlsSelection.openssl.found) : mbedReady;
  const opusRequired = options.enableOpus !== false;

  return {
    ready: libdcReady && tlsReady && (!opusRequired || opusReady),
    thirdPartyDir: thirdParty,
    libdatachannelSourceDir: libdcDir,
    libdatachannelTag: libdcTag,
    libdatachannelTargetTag: 'v0.24.7',
    libdatachannelNeedsUpgrade: libdcReady && libdcTag !== 'v0.24.7',
    opusSourceDir: opusDir,
    opusTargetTag: 'v1.5.2',
    opusReady,
    mbedtlsSourceDir: mbedDir,
    mbedtlsBuildDir: mbedBuildDir,
    mbedtlsInstallDir: mbedInstall.installDir,
    mbedtlsInstall: mbedInstall,
    tlsSelection,
    manifestFile,
    libdcReady,
    mbedReady,
    mbedFrameworkReady,
    mbedDtlsSrtpEnabled,
    manifestReady,
  };
}

export function buildMbedTlsCmakeConfigureArgs(options = {}) {
  const sourceDir = options.sourceDir;
  const buildDir = options.buildDir;
  const installDir = options.installDir;
  const gen = resolveVisualStudioGenerator(options.vsInstallPath);
  const args = ['-S', sourceDir, '-B', buildDir];
  if (gen.generator) {
    args.push('-G', gen.generator, '-A', gen.arch);
  } else {
    args.push('-A', 'x64');
  }
  args.push(
    '-DCMAKE_POLICY_VERSION_MINIMUM=3.5',
    '-DCMAKE_BUILD_TYPE=Release',
    `-DCMAKE_INSTALL_PREFIX=${installDir}`,
    '-DENABLE_TESTING=OFF',
    '-DENABLE_PROGRAMS=OFF',
    '-DUSE_SHARED_MBEDTLS_LIBRARY=OFF',
    '-DUSE_STATIC_MBEDTLS_LIBRARY=ON',
    '-DMBEDTLS_FATAL_WARNINGS=OFF',
  );
  return args;
}

export function buildAndInstallMbedTlsIfNeeded(options = {}) {
  const rootDir = options.rootDir || ROOT_DIR;
  const force = Boolean(options.force);
  const status = verifyPreparedDependencies(rootDir, { tlsBackend: 'mbedtls' });

  if (!force && status.mbedtlsInstall.ready) {
    return {
      ok: true,
      status: 'cached',
      installDir: status.mbedtlsInstallDir,
      dtlsSrtpEnabled: true,
    };
  }

  if (process.platform !== 'win32') {
    return {
      ok: false,
      skipped: true,
      status: 'skipped-non-windows',
      installDir: status.mbedtlsInstallDir,
    };
  }

  if (!status.mbedReady) {
    throw new Error(`Fonte MbedTLS não encontrado em ${status.mbedtlsSourceDir}`);
  }

  if (!status.mbedFrameworkReady) {
    const subRes = runCommandSafe('git', ['submodule', 'update', '--init', '--recursive', '--depth', '1'], status.mbedtlsSourceDir, true);
    if (subRes.status !== 0) {
      throw new Error('Falha ao inicializar submódulos recursivos do MbedTLS (framework/).');
    }
  }

  const srcConfigH = path.join(status.mbedtlsSourceDir, 'include', 'mbedtls', 'mbedtls_config.h');
  const patchRes = ensureMbedTlsDtlsSrtpConfig(srcConfigH);
  if (!patchRes.ok) {
    throw new Error(`Não foi possível habilitar MBEDTLS_SSL_DTLS_SRTP em ${srcConfigH}`);
  }

  const tools = options.tools || detectWindowsBuildTools();
  const cmake = tools.cmake || findCmakeExecutable();
  if (!cmake.found || !cmake.path) {
    throw new Error('CMake não encontrado para compilar MbedTLS.');
  }

  if (force && fs.existsSync(status.mbedtlsBuildDir)) {
    fs.rmSync(status.mbedtlsBuildDir, { recursive: true, force: true });
  }

  const jobs = Math.max(2, Math.min(os.cpus()?.length || 4, 16));
  const cfgArgs = buildMbedTlsCmakeConfigureArgs({
    sourceDir: status.mbedtlsSourceDir,
    buildDir: status.mbedtlsBuildDir,
    installDir: status.mbedtlsInstallDir,
    vsInstallPath: tools.msvc?.installPath || '',
  });

  console.log('[prepare-libdatachannel] Configurando MbedTLS v3.6.2 (DTLS-SRTP + CMake 4.x policy)...');
  const cfgRes = runCommandSafe(cmake.path, cfgArgs, rootDir, true);
  if (cfgRes.status !== 0) {
    throw new Error(`CMake configure do MbedTLS falhou (exit=${cfgRes.status}).`);
  }

  console.log('[prepare-libdatachannel] Compilando MbedTLS v3.6.2 Release x64...');
  const bldRes = runCommandSafe(
    cmake.path,
    ['--build', status.mbedtlsBuildDir, '--config', 'Release', '--parallel', String(jobs)],
    rootDir,
    true,
  );
  if (bldRes.status !== 0) {
    throw new Error(`CMake build do MbedTLS falhou (exit=${bldRes.status}).`);
  }

  console.log('[prepare-libdatachannel] Instalando MbedTLS v3.6.2 em third_party/mbedtls-install...');
  const instRes = runCommandSafe(
    cmake.path,
    ['--install', status.mbedtlsBuildDir, '--config', 'Release', '--prefix', status.mbedtlsInstallDir],
    rootDir,
    true,
  );
  if (instRes.status !== 0) {
    throw new Error(`CMake install do MbedTLS falhou (exit=${instRes.status}).`);
  }

  const after = verifyMbedTlsInstall(rootDir);
  if (!after.ready) {
    throw new Error(
      `Instalação MbedTLS incompleta após build (libs=${after.libsExist}, cmakeCfg=${after.cmakeConfigExists}, dtlsSrtp=${after.dtlsSrtpEnabled}).`,
    );
  }

  return {
    ok: true,
    status: 'built-and-installed',
    installDir: after.installDir,
    dtlsSrtpEnabled: after.dtlsSrtpEnabled,
  };
}

function cloneRepoIfMissing({ name, repository, version, targetDir, recursive, enforceTag = false }) {
  if (fs.existsSync(path.join(targetDir, 'CMakeLists.txt'))) {
    if (enforceTag && fs.existsSync(path.join(targetDir, '.git'))) {
      const currentTagRes = runCommandSafe('git', ['describe', '--tags', '--exact-match'], targetDir);
      const currentTag = currentTagRes.status === 0 ? String(currentTagRes.stdout || '').trim() : '';
      if (currentTag !== version) {
        console.log(`[prepare-libdatachannel] Atualizando ${name} (${currentTag || 'desconhecido'} -> ${version})...`);
        const fetchRes = runCommandSafe('git', ['fetch', '--depth', '1', 'origin', 'tag', version], targetDir, true);
        if (fetchRes.status !== 0) {
          throw new Error(`Falha ao buscar tag ${version} de ${name}: ${String(fetchRes.stderr || fetchRes.stdout || '').trim()}`);
        }
        const checkoutRes = runCommandSafe('git', ['checkout', '-f', version], targetDir, true);
        if (checkoutRes.status !== 0) {
          throw new Error(`Falha ao aplicar checkout ${version} em ${name}: ${String(checkoutRes.stderr || checkoutRes.stdout || '').trim()}`);
        }
        if (recursive) {
          const subRes = runCommandSafe('git', ['submodule', 'update', '--init', '--recursive', '--depth', '1'], targetDir, true);
          if (subRes.status !== 0) {
            throw new Error(`Falha ao atualizar submódulos de ${name} (${version}).`);
          }
        }
        return { name, status: 'upgraded', previousTag: currentTag || null, version, targetDir };
      }
    }
    if (recursive) {
      runCommandSafe('git', ['submodule', 'update', '--init', '--recursive', '--depth', '1'], targetDir);
    }
    return { name, status: 'cached', version, targetDir };
  }
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  const args = ['clone', '--depth', '1', '--branch', version];
  if (recursive) args.push('--recurse-submodules', '--shallow-submodules');
  args.push(repository, targetDir);

  const res = runCommandSafe('git', args, ROOT_DIR);
  if (res.status !== 0) {
    throw new Error(`Falha ao preparar ${name} (${version}): ${String(res.stderr || res.stdout || '').trim()}`);
  }
  return { name, status: 'cloned', version, targetDir };
}

export function writeDependenciesManifest(rootDir = ROOT_DIR, tools = null, tlsSelection = null) {
  const thirdParty = path.resolve(rootDir, 'native', 'black-engine-webrtc', 'third_party');
  fs.mkdirSync(thirdParty, { recursive: true });
  const manifestPath = path.join(thirdParty, 'DEPENDENCIES.json');
  const payload = {
    ...LIBDATACHANNEL_DEPENDENCY_MANIFEST,
    activeTlsBackend: tlsSelection?.backend || 'auto',
    generatedAt: new Date().toISOString(),
    hostTools: tools || detectWindowsBuildTools(),
  };
  fs.writeFileSync(manifestPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return manifestPath;
}

export function prepareLibDataChannel(options = {}) {
  const checkOnly = Boolean(options.checkOnly);
  const skipMbedTlsBuild = Boolean(options.skipMbedTlsBuild);
  const enableOpus = options.enableOpus !== false;
  const tools = detectWindowsBuildTools({ opensslRoot: options.opensslRoot });
  const statusBefore = verifyPreparedDependencies(ROOT_DIR, {
    tlsBackend: options.tlsBackend,
    opensslRoot: options.opensslRoot,
    enableOpus,
  });

  if (!statusBefore.tlsSelection.ok) {
    return {
      ok: false,
      mode: checkOnly ? 'check-only' : 'prepare',
      error: statusBefore.tlsSelection.error,
      tools,
      dependencies: statusBefore,
    };
  }

  if (checkOnly) {
    return {
      ok: statusBefore.ready,
      mode: 'check-only',
      tools,
      dependencies: statusBefore,
      manifest: LIBDATACHANNEL_DEPENDENCY_MANIFEST,
    };
  }

  if (!tools.git.found) {
    return {
      ok: false,
      error: 'Git não encontrado no PATH. Instale Git for Windows para baixar libdatachannel v0.24.7 e libopus v1.5.2.',
      tools,
      dependencies: statusBefore,
    };
  }

  const actions = [];
  const selectedTls = statusBefore.tlsSelection.backend;

  // Prepare libdatachannel v0.24.7
  actions.push(cloneRepoIfMissing({
    name: 'libdatachannel',
    repository: 'https://github.com/paullouisageneau/libdatachannel.git',
    version: 'v0.24.7',
    targetDir: statusBefore.libdatachannelSourceDir,
    recursive: true,
    enforceTag: true,
  }));

  // Prepare libopus v1.5.2 (BSD-3-Clause) for synchronized WASAPI audio on same PeerConnection
  if (enableOpus) {
    actions.push(cloneRepoIfMissing({
      name: 'opus',
      repository: 'https://github.com/xiph/opus.git',
      version: 'v1.5.2',
      targetDir: statusBefore.opusSourceDir,
      recursive: false,
      enforceTag: false,
    }));
  }

  // Only clone/build MbedTLS if explicitly selected or OpenSSL was not found
  if (selectedTls === 'mbedtls' || options.includeMbedTlsFallback) {
    actions.push(cloneRepoIfMissing({
      name: 'mbedtls',
      repository: 'https://github.com/Mbed-TLS/mbedtls.git',
      version: 'v3.6.2',
      targetDir: statusBefore.mbedtlsSourceDir,
      recursive: true,
      enforceTag: false,
    }));

    const mbedConfigPath = path.join(statusBefore.mbedtlsSourceDir, 'include', 'mbedtls', 'mbedtls_config.h');
    const dtlsPatch = ensureMbedTlsDtlsSrtpConfig(mbedConfigPath);
    actions.push({ name: 'mbedtls-dtls-srtp-config', ...dtlsPatch });

    if (!skipMbedTlsBuild && selectedTls === 'mbedtls' && process.platform === 'win32' && tools.cmake.found && tools.msvc.found) {
      const mbedBuildRes = buildAndInstallMbedTlsIfNeeded({ rootDir: ROOT_DIR, tools });
      actions.push({ name: 'mbedtls-build-install', ...mbedBuildRes });
    }
  } else {
    actions.push({
      name: 'openssl-detected',
      status: 'ready',
      rootDir: statusBefore.tlsSelection.openssl.rootDir,
      version: statusBefore.tlsSelection.openssl.version,
      msvcStaticRuntime: statusBefore.tlsSelection.msvcStaticRuntime,
      source: statusBefore.tlsSelection.openssl.source,
    });
  }

  const manifestPath = writeDependenciesManifest(ROOT_DIR, tools, statusBefore.tlsSelection);
  const statusAfter = verifyPreparedDependencies(ROOT_DIR, {
    tlsBackend: options.tlsBackend,
    opensslRoot: options.opensslRoot,
    enableOpus,
  });

  return {
    ok: statusAfter.ready,
    mode: 'prepare',
    tlsBackend: selectedTls,
    actions,
    manifestPath,
    tools,
    dependencies: statusAfter,
  };
}

function parseCliArgs(argv) {
  const opts = {
    checkOnly: false,
    skipMbedTlsBuild: false,
    tlsBackend: 'auto',
    opensslRoot: undefined,
    enableOpus: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check-only') opts.checkOnly = true;
    else if (a === '--skip-mbedtls-build') opts.skipMbedTlsBuild = true;
    else if (a === '--no-opus') opts.enableOpus = false;
    else if (a === '--tls-backend' && argv[i + 1]) opts.tlsBackend = argv[++i];
    else if (a === '--openssl-root' && argv[i + 1]) opts.opensslRoot = argv[++i];
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const opts = parseCliArgs(process.argv.slice(2));
  try {
    const result = prepareLibDataChannel(opts);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok && !opts.checkOnly) {
      process.exit(1);
    }
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }, null, 2));
    process.exit(1);
  }
}
