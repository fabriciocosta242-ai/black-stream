'use strict';

/**
 * BLACK STREAM 1.0.6 — Native libdatachannel WebRTC Helper Descriptor & Probe
 *
 * Isolates all path resolution, platform guards, CLI argument building,
 * JSON-line parsing, build metadata inspection, and credential redaction
 * for the standalone Windows x64 black_engine_webrtc.exe process.
 *
 * Never spawns any native binary at require() time (zero idle overhead).
 */

const fs = require('node:fs');
const path = require('node:path');

const HELPER_DIR = __dirname;
const HELPER_BINARY_NAME = 'black_engine_webrtc.exe';
const HELPER_BINARY_PATH = path.join(HELPER_DIR, 'bin', HELPER_BINARY_NAME);
const BUILD_META_PATH = path.join(HELPER_DIR, 'bin', 'build-meta.json');
const DEPENDENCIES_MANIFEST_PATH = path.join(HELPER_DIR, 'third_party', 'DEPENDENCIES.json');

const BLACK_ENGINE_WEBRTC_META = Object.freeze({
  version: '1.0.8',
  stage: 'official-desktop-engine',
  backendId: 'libdatachannel-cpp-helper',
  libdatachannelVersion: '0.24.7',
  libdatachannelLicense: 'MPL-2.0',
  tlsBackend: 'openssl',
  tlsStack: 'OpenSSL 3.5.10 (primary) / MbedTLS 3.6.2 (fallback)',
  opusEnabled: true,
  opusVersion: '1.5.2',
  audioMode: 'native-opus-wasapi',
  processIsolated: true,
  electronAbiIndependent: true,
  rtcpCapabilities: Object.freeze({
    rtcpSr: true,
    rtcpNack: true,
    rtcpPli: true,
    twccSupported: false,
    gccSupported: false,
  }),
});

function resolveAsarUnpackedPath(candidatePath) {
  if (typeof candidatePath !== 'string' || !candidatePath) return candidatePath;
  if (candidatePath.includes('app.asar') && !candidatePath.includes('app.asar.unpacked')) {
    const unpacked = candidatePath.replace('app.asar', 'app.asar.unpacked');
    if (fs.existsSync(unpacked)) {
      return unpacked;
    }
  }
  return candidatePath;
}

function getWebRtcHelperBinaryPath(rootDir) {
  const candidate = rootDir
    ? path.resolve(rootDir, 'native', 'black-engine-webrtc', 'bin', HELPER_BINARY_NAME)
    : HELPER_BINARY_PATH;
  return resolveAsarUnpackedPath(candidate);
}

function readHelperBuildMeta(rootDir) {
  const candidate = rootDir
    ? path.resolve(rootDir, 'native', 'black-engine-webrtc', 'bin', 'build-meta.json')
    : BUILD_META_PATH;
  const metaPath = resolveAsarUnpackedPath(candidate);
  if (!fs.existsSync(metaPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    return null;
  }
}

function readDependenciesManifest(rootDir) {
  const manifestPath = rootDir
    ? path.resolve(rootDir, 'native', 'black-engine-webrtc', 'third_party', 'DEPENDENCIES.json')
    : DEPENDENCIES_MANIFEST_PATH;
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }
}

function buildEffectiveMeta(buildMeta) {
  if (!buildMeta || typeof buildMeta !== 'object') {
    return BLACK_ENGINE_WEBRTC_META;
  }
  const tlsBackend = buildMeta.tlsBackend === 'mbedtls' ? 'mbedtls' : 'openssl';
  const tlsStack =
    tlsBackend === 'openssl'
      ? `OpenSSL ${buildMeta.opensslVersion || '3.x'} (Apache-2.0)`
      : `MbedTLS ${buildMeta.mbedtlsVersion || '3.6.2'} (Apache-2.0 / GPL-2.0-or-later)`;
  const opusEnabled = buildMeta.opusEnabled !== false;
  return Object.freeze({
    ...BLACK_ENGINE_WEBRTC_META,
    tlsBackend,
    tlsStack,
    opusEnabled,
    opusVersion: opusEnabled ? (buildMeta.opusVersion || '1.5.2') : null,
    audioMode: buildMeta.audioMode || (opusEnabled ? 'native-opus-wasapi' : 'experimental-video-only'),
    msvcStaticRuntime: Boolean(buildMeta.msvcStaticRuntime),
    builtAt: buildMeta.builtAt || null,
  });
}

function probeNativeWebRtcHelper(options = {}) {
  const platform = options.platform || process.platform;
  const arch = options.arch || process.arch;
  const binaryPath = options.binaryPath || getWebRtcHelperBinaryPath(options.rootDir);
  const binaryExists = Boolean(binaryPath && fs.existsSync(binaryPath));
  const manifest = readDependenciesManifest(options.rootDir);
  const buildMeta = readHelperBuildMeta(options.rootDir);
  const effectiveMeta = buildEffectiveMeta(buildMeta);

  if (platform !== 'win32') {
    return {
      supported: false,
      available: false,
      platform,
      arch,
      binaryPath,
      binaryExists,
      reason: 'non-windows-platform',
      meta: effectiveMeta,
      buildMeta,
      dependenciesPrepared: Boolean(manifest),
    };
  }

  if (arch !== 'x64') {
    return {
      supported: false,
      available: false,
      platform,
      arch,
      binaryPath,
      binaryExists,
      reason: 'unsupported-architecture',
      meta: effectiveMeta,
      buildMeta,
      dependenciesPrepared: Boolean(manifest),
    };
  }

  return {
    supported: true,
    available: binaryExists,
    platform,
    arch,
    binaryPath,
    binaryExists,
    reason: binaryExists ? 'ready' : 'helper-binary-not-built',
    meta: effectiveMeta,
    buildMeta,
    dependenciesPrepared: Boolean(manifest),
  };
}

function redactIceUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  const atIndex = rawUrl.indexOf('@');
  if (atIndex === -1) return rawUrl;
  const colonIndex = rawUrl.indexOf(':');
  if (colonIndex === -1 || colonIndex > atIndex) {
    return `[REDACTED]@${rawUrl.slice(atIndex + 1)}`;
  }
  let prefixLen = colonIndex + 1;
  if (rawUrl.slice(prefixLen, prefixLen + 2) === '//') {
    prefixLen += 2;
  }
  return `${rawUrl.slice(0, prefixLen)}[REDACTED]@${rawUrl.slice(atIndex + 1)}`;
}

function redactSensitiveText(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/\b(turns?:(?:\/\/)?)([^@\s"']+)@/gi, '$1[REDACTED]@')
    .replace(/(["']?(?:credential|password|token|signalingToken|secret|authorization|audioPipeToken)["']?\s*[:=]\s*["']?)([^"'\s,}]+)/gi, '$1[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_JWT]');
}

function formatIceServersForHelper(iceServers) {
  const out = new Set();
  if (!Array.isArray(iceServers)) return [];
  for (const entry of iceServers) {
    const value = typeof entry === 'string' ? entry : entry?.urls ?? entry?.url;
    for (const raw of Array.isArray(value) ? value : [value]) {
      if (typeof raw !== 'string') continue;
      const m = /^(stun|turns?):(?:\/\/)?(?:([^:@\s/?#]+):([^@\s/?#]*)@)?(\[[a-f\d:.]+\]|[\w.-]+)(?::(\d{1,5}))?(?:\?transport=(tcp|udp))?$/i.exec(raw.trim());
      if (!m) continue;
      const scheme = m[1].toLowerCase(), transport = m[6]?.toLowerCase();
      if (m[5] && (+m[5] < 1 || +m[5] > 65535)) continue;
      if (m[4].startsWith('[') && !require('node:net').isIPv6(m[4].slice(1,-1))) continue;
      if (scheme === 'stun' && (m[2] || transport)) continue;
      if (scheme === 'turns' && transport === 'udp') continue;
      let auth = '';
      if (scheme !== 'stun') {
        try {
          const user = m[2] ? decodeURIComponent(m[2]) : entry.username;
          const pass = m[2] ? decodeURIComponent(m[3]) : entry.credential;
          if (user || pass) {
            if (!user || !pass || typeof user !== 'string' || typeof pass !== 'string' ||
                /[\x00-\x1f\x7f]/.test(user + pass)) continue;
            auth = encodeURIComponent(user) + ':' + encodeURIComponent(pass) + '@';
          }
        } catch { continue; }
      }
      out.add(scheme + ':' + auth + m[4].toLowerCase() + (m[5] ? ':' + m[5] : '') +
        (transport ? '?transport=' + transport : ''));
    }
  }
  return [...out];
}

function buildSelfTestLoopbackArgs(options = {}) {
  const args = ['--mode', 'self-test-loopback'];
  if (options.source) args.push('--source', String(options.source));
  if (Number.isFinite(options.monitorIndex)) args.push('--monitor', String(Math.max(0, Math.trunc(options.monitorIndex))));
  if (options.windowQuery) args.push('--window', String(options.windowQuery));
  if (options.hwnd) args.push('--hwnd', String(options.hwnd));
  if (Number.isFinite(options.width)) args.push('--width', String(Math.trunc(options.width)));
  if (Number.isFinite(options.height)) args.push('--height', String(Math.trunc(options.height)));
  if (Number.isFinite(options.fps)) args.push('--fps', String(Math.trunc(options.fps)));
  if (Number.isFinite(options.bitrateMbps)) args.push('--bitrate', String(options.bitrateMbps));
  if (Number.isFinite(options.durationSec)) args.push('--duration', String(options.durationSec));
  if (options.testAudio) args.push('--test-audio');
  return args;
}

function parseJsonLine(line) {
  if (typeof line !== 'string') return null;
  const trimmed = line.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

module.exports = {
  HELPER_DIR,
  HELPER_BINARY_NAME,
  HELPER_BINARY_PATH,
  BUILD_META_PATH,
  DEPENDENCIES_MANIFEST_PATH,
  BLACK_ENGINE_WEBRTC_META,
  resolveAsarUnpackedPath,
  getWebRtcHelperBinaryPath,
  readHelperBuildMeta,
  readDependenciesManifest,
  probeNativeWebRtcHelper,
  redactIceUrl,
  redactSensitiveText,
  formatIceServersForHelper,
  buildSelfTestLoopbackArgs,
  parseJsonLine,
};
