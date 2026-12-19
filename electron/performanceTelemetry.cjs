/**
 * BLACK STREAM DESKTOP — Windows Performance Engine, Multi-GPU Selection & Telemetry
 *
 * Pure Electron main-process helper (Windows Desktop exclusive):
 *  - Persists Windows capture engine preference ('wgc' vs 'dxgi' fallback),
 *    GPU preference ('auto' | 'dedicated' | 'integrated' | 'cpu'), and last detected
 *    GPU compatibility summary so Chromium/Electron launches on the right physical GPU.
 *  - Builds Chromium command-line switches & feature flags applied BEFORE app.whenReady()
 *    (prioritizing compatible dedicated GPUs via --force_high_performance_gpu + D3D11 ANGLE,
 *    never forcing NVENC/AMF/QSV on incompatible hardware or harming integrated-only PCs).
 *  - Enumerates ALL physical GPUs (dedicated + integrated), classifies real encode/decode
 *    capabilities per GPU (NVIDIA NVENC, AMD AMF/VCN, Intel Quick Sync), maps display capture
 *    ownership, detects Electron active GPU vs selected GPU mismatches, and collects real
 *    DXGI VRAM usage + per-process CPU metrics.
 */
const fs = require('node:fs');
const path = require('node:path');

const VALID_GPU_PREFERENCES = new Set(['auto', 'dedicated', 'integrated', 'cpu']);

const DEFAULT_DESKTOP_PERFORMANCE_CONFIG = Object.freeze({
  captureEngine: 'wgc',
  gpuPreference: 'auto',
  lastGpuSummary: null,
});

function sanitizeCaptureEngine(raw, fallback = 'wgc') {
  if (raw === 'wgc' || raw === 'dxgi') return raw;
  return fallback === 'dxgi' ? 'dxgi' : 'wgc';
}

function sanitizeGpuPreference(raw, fallback = 'auto') {
  if (typeof raw === 'string' && VALID_GPU_PREFERENCES.has(raw)) {
    return raw;
  }
  return VALID_GPU_PREFERENCES.has(fallback) ? fallback : 'auto';
}

function sanitizeLastGpuSummary(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    hasDedicatedGpu: Boolean(raw.hasDedicatedGpu),
    dedicatedSupportsHwEncode: Boolean(raw.dedicatedSupportsHwEncode),
    hasIntegratedGpu: Boolean(raw.hasIntegratedGpu),
    integratedSupportsHwEncode: Boolean(raw.integratedSupportsHwEncode),
    dedicatedGpuName:
      typeof raw.dedicatedGpuName === 'string' && raw.dedicatedGpuName.trim()
        ? raw.dedicatedGpuName.trim()
        : null,
    integratedGpuName:
      typeof raw.integratedGpuName === 'string' && raw.integratedGpuName.trim()
        ? raw.integratedGpuName.trim()
        : null,
  };
}

function sanitizeDesktopPerformanceConfig(raw, fallback = DEFAULT_DESKTOP_PERFORMANCE_CONFIG) {
  const base =
    fallback && typeof fallback === 'object'
      ? fallback
      : DEFAULT_DESKTOP_PERFORMANCE_CONFIG;
  const input = raw && typeof raw === 'object' ? raw : {};
  return {
    captureEngine: sanitizeCaptureEngine(input.captureEngine, base.captureEngine),
    gpuPreference: sanitizeGpuPreference(input.gpuPreference, base.gpuPreference),
    lastGpuSummary:
      input.lastGpuSummary !== undefined
        ? sanitizeLastGpuSummary(input.lastGpuSummary)
        : sanitizeLastGpuSummary(base.lastGpuSummary),
  };
}

function resolveDesktopPerformanceConfigPath(userDataDir) {
  return path.join(String(userDataDir || '.'), 'desktop-performance.json');
}

function loadDesktopPerformanceConfig(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) {
      return { ...DEFAULT_DESKTOP_PERFORMANCE_CONFIG };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return sanitizeDesktopPerformanceConfig(parsed, DEFAULT_DESKTOP_PERFORMANCE_CONFIG);
  } catch {
    return { ...DEFAULT_DESKTOP_PERFORMANCE_CONFIG };
  }
}

function saveDesktopPerformanceConfig(filePath, patch, existing = null) {
  const base = existing || loadDesktopPerformanceConfig(filePath);
  const merged = {
    ...base,
    ...(patch && typeof patch === 'object' ? patch : {}),
  };
  const sanitized = sanitizeDesktopPerformanceConfig(merged, DEFAULT_DESKTOP_PERFORMANCE_CONFIG);
  if (!filePath) return sanitized;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(sanitized, null, 2)}\n`, 'utf8');
  } catch {
    // Ignore read-only userData path failures
  }
  return sanitized;
}

/**
 * Builds Chromium command-line feature flags for Windows capture & HW encoding.
 * Applied before app.whenReady() so Windows Graphics Capture (WGC) or DXGI
 * Desktop Duplication fallback and MediaFoundation D3D11/HEVC paths initialize cleanly.
 */
function buildWindowsCaptureFeatureFlags(captureEngine = 'wgc') {
  const normalized = sanitizeCaptureEngine(captureEngine, 'wgc');
  const commonEnable = [
    'MediaFoundationD3D11VideoCapture',
    'PlatformHEVCEncoderSupport',
    'PlatformHEVCDecoderSupport',
    'D3D11VideoDecoderUseSharedHandle',
    'WebRtcUseMinMaxVEADimensions',
  ];
  const wgcFeatures = [
    'WebRtcAllowWgcDesktopCapturer',
    'WebRtcAllowWgcWindowCapturer',
    'WebRtcAllowWgcScreenCapturer',
  ];
  // Explicitly disable WGC 0Hz throttling (drops capture cadence to ~15–20 FPS on windowed apps)
  // and CalculateNativeWinOcclusion (prevents Windows occlusion tracking from throttling the
  // live capture/compositor pipeline when a fullscreen/borderless game covers mainWindow,
  // while desktopResourceManager.cjs still throttles truly idle/hidden windows dynamically).
  const wgcThrottleFeaturesToDisable = [
    'WebRtcAllowWgcZeroHz',
    'CalculateNativeWinOcclusion',
  ];

  if (normalized === 'dxgi') {
    return {
      captureEngine: 'dxgi',
      activeBackendLabel: 'DXGI Desktop Duplication (Fallback)',
      enableFeatures: [...commonEnable],
      disableFeatures: [...wgcFeatures, ...wgcThrottleFeaturesToDisable],
    };
  }

  return {
    captureEngine: 'wgc',
    activeBackendLabel: 'Windows Graphics Capture (WGC + D3D11)',
    enableFeatures: [...commonEnable, ...wgcFeatures],
    disableFeatures: [...wgcThrottleFeaturesToDisable],
  };
}

/**
 * Builds safe Chromium GPU launch switches applied BEFORE app.whenReady() on Windows.
 *
 * Rules:
 * - 'dedicated': requests high-performance discrete GPU (--force_high_performance_gpu + D3D11 ANGLE)
 *   unless cached telemetry proves NO dedicated GPU exists on the machine.
 * - 'auto': prioritizes a compatible dedicated GPU (e.g. RTX 3050 6 GB over Intel 13th-gen iGPU)
 *   by passing --force_high_performance_gpu when either first launch (unknown inventory) or
 *   dedicated GPU supports HW encode. On integrated-only machines or encode-less dGPU + capable iGPU
 *   systems (e.g. GT 1030 / RX 6400 + Intel QSV), avoids forcing an incompatible dedicated GPU.
 * - 'integrated': requests low-power integrated GPU (--force_low_power_gpu + D3D11 ANGLE).
 * - 'cpu': disables accelerated video encode (--disable-accelerated-video-encode) so WebRTC
 *   encodes cleanly in CPU/software without touching GPU VEA.
 * Never forces --ignore-gpu-blocklist on incompatible hardware.
 */
function buildWindowsGpuLaunchConfig(config = DEFAULT_DESKTOP_PERFORMANCE_CONFIG) {
  const sanitized = sanitizeDesktopPerformanceConfig(config, DEFAULT_DESKTOP_PERFORMANCE_CONFIG);
  const preference = sanitized.gpuPreference;
  const summary = sanitized.lastGpuSummary;
  const switches = [];

  if (preference === 'cpu') {
    switches.push(['disable-accelerated-video-encode']);
    return {
      preference,
      effectiveTargetMode: 'cpu',
      switches,
      switchLabels: ['--disable-accelerated-video-encode'],
      reason: 'Modo CPU/software selecionado pelo usuário.',
    };
  }

  if (preference === 'integrated') {
    switches.push(['use-angle', 'd3d11']);
    if (!summary || summary.hasIntegratedGpu) {
      switches.push(['force_low_power_gpu']);
    }
    return {
      preference,
      effectiveTargetMode: 'integrated',
      switches,
      switchLabels: switches.map(([k, v]) => (v ? `--${k}=${v}` : `--${k}`)),
      reason: 'GPU integrada priorizada via preferência de energia DXGI/ANGLE.',
    };
  }

  if (preference === 'dedicated') {
    switches.push(['use-angle', 'd3d11']);
    if (!summary || summary.hasDedicatedGpu) {
      switches.push(['force_high_performance_gpu']);
      return {
        preference,
        effectiveTargetMode: 'dedicated',
        switches,
        switchLabels: switches.map(([k, v]) => (v ? `--${k}=${v}` : `--${k}`)),
        reason: 'GPU dedicada solicitada via DXGI High Performance + ANGLE D3D11.',
      };
    }
    return {
      preference,
      effectiveTargetMode: 'integrated',
      switches,
      switchLabels: switches.map(([k, v]) => (v ? `--${k}=${v}` : `--${k}`)),
      reason: 'Nenhuma GPU dedicada detectada no último boot — mantendo GPU integrada compatível.',
    };
  }

  // preference === 'auto' (recommended)
  switches.push(['use-angle', 'd3d11']);
  if (summary) {
    if (summary.hasDedicatedGpu && summary.dedicatedSupportsHwEncode) {
      switches.push(['force_high_performance_gpu']);
      return {
        preference,
        effectiveTargetMode: 'dedicated',
        switches,
        switchLabels: switches.map(([k, v]) => (v ? `--${k}=${v}` : `--${k}`)),
        reason:
          'Modo automático priorizando GPU dedicada compatível com codificação por hardware.',
      };
    }
    if (
      summary.hasDedicatedGpu &&
      !summary.dedicatedSupportsHwEncode &&
      summary.hasIntegratedGpu &&
      summary.integratedSupportsHwEncode
    ) {
      switches.push(['force_low_power_gpu']);
      return {
        preference,
        effectiveTargetMode: 'integrated',
        switches,
        switchLabels: switches.map(([k, v]) => (v ? `--${k}=${v}` : `--${k}`)),
        reason:
          'GPU dedicada detectada sem encoder HW — modo automático priorizando GPU integrada compatível.',
      };
    }
    if (!summary.hasDedicatedGpu && summary.hasIntegratedGpu) {
      return {
        preference,
        effectiveTargetMode: 'integrated',
        switches,
        switchLabels: switches.map(([k, v]) => (v ? `--${k}=${v}` : `--${k}`)),
        reason: 'Sistema somente com GPU integrada — mantendo aceleração nativa compatível.',
      };
    }
  }

  // First launch before inventory cache: --force_high_performance_gpu safely picks
  // the discrete GPU on hybrid Intel+NVIDIA/AMD systems and falls back cleanly to
  // the sole iGPU on integrated-only PCs.
  switches.push(['force_high_performance_gpu']);
  return {
    preference,
    effectiveTargetMode: 'dedicated',
    switches,
    switchLabels: switches.map(([k, v]) => (v ? `--${k}=${v}` : `--${k}`)),
    reason: 'Modo automático priorizando GPU de alto desempenho (compatível com sistemas híbridos e iGPU).',
  };
}

function isSoftwareAdapterText(text) {
  const lower = String(text || '').toLowerCase();
  return (
    lower.includes('microsoft basic render') ||
    lower.includes('swiftshader') ||
    lower.includes('llvmpipe') ||
    lower.includes('softpipe') ||
    lower.includes('warp') ||
    lower.includes('software rasterizer')
  );
}

function detectVendorFromDevice(device, textHint = '') {
  const vendorId = Number(device && device.vendorId);
  const text = `${String((device && (device.name || device.description || device.deviceString)) || '')} ${String((device && device.vendorString) || '')} ${textHint}`.toLowerCase();

  if (vendorId === 0x10de || /\b(nvidia|geforce|rtx|gtx|quadro|tesla)\b/i.test(text)) {
    return 'nvidia';
  }
  if (vendorId === 0x1002 || /\b(amd|radeon|rx\s*\d{3,4}|advanced micro devices)\b/i.test(text)) {
    return 'amd';
  }
  if (vendorId === 0x8086 || /\b(intel|arc\s*[ab]?\d|iris|uhd\s*graphics|hd\s*graphics)\b/i.test(text)) {
    return 'intel';
  }
  if (vendorId === 0x106b || /\bapple\s*m\d/i.test(text)) {
    return 'apple';
  }
  return 'unknown';
}

function isDiscreteGpuName(vendor, name, vramMb = null) {
  const lower = String(name || '').toLowerCase();
  if (isSoftwareAdapterText(lower)) return false;
  if (vendor === 'nvidia') return true;
  if (vendor === 'amd') {
    if (
      /\brx\s*\d{3,4}\b/i.test(lower) ||
      /\bpro\s*w\d/i.test(lower) ||
      /\bvega\s*(56|64)\b/i.test(lower) ||
      /\br[79]\s*\d{3}\b/i.test(lower)
    ) {
      return true;
    }
    if (
      /\bradeon\(tm\)\s*graphics\b/i.test(lower) ||
      /\bvega\s*(3|6|7|8|9|10|11)\b/i.test(lower) ||
      /\bradeon\s*(610m|660m|680m|740m|760m|780m|880m|890m)\b/i.test(lower)
    ) {
      return false;
    }
    if (typeof vramMb === 'number' && vramMb >= 1536) return true;
    if (typeof vramMb === 'number' && vramMb > 0 && vramMb <= 1024) return false;
    return true;
  }
  if (vendor === 'intel') {
    // Intel Arc discrete GPUs (A310/A380/A580/A750/A770, B570/B580) vs Intel UHD / Iris Xe / Arc iGPU
    if (/\barc\b/i.test(lower) && /\b[ab]\d{3}\b/i.test(lower)) return true;
    if (typeof vramMb === 'number' && vramMb >= 2048 && /\barc\b/i.test(lower)) return true;
    return false;
  }
  if (vendor === 'apple') return false;
  if (typeof vramMb === 'number' && vramMb >= 1536) return true;
  return false;
}

/**
 * Identifies dedicated GPUs known to lack a hardware video encoder silicon block
 * (e.g. NVIDIA GT 1030 / GeForce MX series, AMD RX 6400 / RX 6500 XT) so BLACK STREAM
 * never promises or forces NVENC/AMF on incompatible hardware.
 */
function detectEncodeLessGpuReason(vendor, name) {
  const lower = String(name || '').toLowerCase();
  if (vendor === 'nvidia') {
    if (/\bgt\s*1030\b/i.test(lower)) {
      return 'NVIDIA GeForce GT 1030 não possui bloco NVENC de codificação por hardware.';
    }
    if (/\bmx\s*(110|130|150|230|250|330|350|450|550)\b/i.test(lower)) {
      return 'GPU NVIDIA GeForce MX desta série não possui codificador NVENC dedicado.';
    }
    if (/\bgt\s*(710|720|730|610|620|630)\b/i.test(lower)) {
      return 'GPU NVIDIA legada sem suporte a NVENC moderno.';
    }
  }
  if (vendor === 'amd') {
    if (/\brx\s*6(400|500\s*xt?)\b/i.test(lower)) {
      return 'AMD Radeon RX 6400/6500 XT não possui bloco VCN/AMF de codificação por hardware.';
    }
  }
  return null;
}

function detectAv1HardwareHint(vendor, name) {
  const lower = String(name || '').toLowerCase();
  if (detectEncodeLessGpuReason(vendor, lower)) return false;
  if (vendor === 'amd') {
    // AMD RDNA 3 (VCN 4.0) RX 7000 series (including RX 7600) and RDNA 4 RX 8000/9000 support HW AV1 encode
    return (
      /\brx\s*[789]\d{3}\b/i.test(lower) ||
      /\brdna\s*[34]\b/i.test(lower) ||
      /\bw7\d{3}\b/i.test(lower) ||
      /\bradeon\s*(780m|880m|890m)\b/i.test(lower)
    );
  }
  if (vendor === 'nvidia') {
    // NVIDIA Ada Lovelace (RTX 40 series) & Blackwell (RTX 50 series) support HW AV1 encode;
    // Ampere (RTX 3050/30xx) does NOT support HW AV1 encode (decode only).
    return /\brtx\s*[45]\d{3}\b/i.test(lower) || /\bada\b/i.test(lower) || /\bl40?s?\b/i.test(lower);
  }
  if (vendor === 'intel') {
    return /\barc\b/i.test(lower);
  }
  return false;
}

function detectHevcHardwareHint(vendor, name) {
  const lower = String(name || '').toLowerCase();
  if (detectEncodeLessGpuReason(vendor, lower)) return false;
  if (vendor === 'amd') {
    return /\b(rx\s*[456789]\d{2,3}|radeon|vega|rdna)\b/i.test(lower);
  }
  if (vendor === 'nvidia') {
    return /\b(rtx|gtx\s*1[06]\d{2}|gtx\s*9[56]0|quadro\s*(p|rtx|t))\b/i.test(lower);
  }
  if (vendor === 'intel') {
    return /\b(arc|iris|uhd|hd\s*graphics\s*[56]\d{2})\b/i.test(lower);
  }
  if (vendor === 'apple') {
    return true;
  }
  return false;
}

function detectVp9HardwareEncodeHint(vendor, name) {
  const lower = String(name || '').toLowerCase();
  if (detectEncodeLessGpuReason(vendor, lower)) return false;
  // Intel Gen 9.5+ / 11th–14th gen UHD/Iris Xe & Arc support Quick Sync VP9 HW encode.
  // NVIDIA NVENC & AMD AMF generally do NOT expose VP9 hardware encode on Windows.
  if (vendor === 'intel') {
    return /\b(arc|iris|uhd)\b/i.test(lower);
  }
  return false;
}

function detectAv1HardwareDecodeHint(vendor, name) {
  const lower = String(name || '').toLowerCase();
  if (vendor === 'nvidia') {
    // Ampere (RTX 3050 / 30xx), Ada (40xx), Blackwell (50xx) all include HW AV1 decode
    return /\brtx\s*[345]\d{3}\b/i.test(lower);
  }
  if (vendor === 'amd') {
    return (
      /\brx\s*[6789]\d{3}\b/i.test(lower) ||
      /\bradeon\s*(680m|760m|780m|880m|890m)\b/i.test(lower)
    );
  }
  if (vendor === 'intel') {
    return /\b(arc|iris\s*xe|uhd\s*graphics\s*(7[357]0|xe)?|1[1234]th)\b/i.test(lower) || /\buhd\s*graphics\b/i.test(lower);
  }
  return false;
}

function isGpuFeatureAccelerated(statusValue) {
  const normalized = String(statusValue || '').trim().toLowerCase();
  if (!normalized) return false;
  if (
    normalized.includes('disabled') ||
    normalized.includes('unavailable') ||
    normalized.includes('software')
  ) {
    return false;
  }
  return (
    normalized === 'enabled' ||
    normalized === 'enabled_on' ||
    normalized.startsWith('enabled')
  );
}

function getHardwareEncoderFamily(vendor, hwEncodeAvailable) {
  if (!hwEncodeAvailable) return 'Software (CPU)';
  if (vendor === 'amd') return 'AMD AMF / VCN';
  if (vendor === 'nvidia') return 'NVIDIA NVENC';
  if (vendor === 'intel') return 'Intel Quick Sync';
  if (vendor === 'apple') return 'Apple VideoToolbox';
  return 'Hardware GPU';
}

function normalizeAdapterKey(vendorId, deviceId, name) {
  const v = Number(vendorId);
  const d = Number(deviceId);
  if (Number.isFinite(v) && v > 0 && Number.isFinite(d) && d > 0) {
    return `${v.toString(16).padStart(4, '0')}:${d.toString(16).padStart(4, '0')}`;
  }
  const cleanName = String(name || '')
    .toLowerCase()
    .replace(/\(r\)|\(tm\)/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleanName || 'unknown-gpu';
}

function cleanGlRendererName(glRenderer) {
  const raw = String(glRenderer || '').trim();
  if (!raw) return '';
  const match = raw.match(/^ANGLE\s*\((.+)\)$/i);
  if (!match) return raw;
  const parts = match[1].split(',').map((p) => p.trim());
  const gpuPart = parts.length >= 2 ? parts[1] : parts[0];
  return gpuPart
    .replace(/\s*\(0x[0-9a-f]+\)/gi, '')
    .replace(/\s*Direct3D\d+.*$/i, '')
    .replace(/\s*OpenGL.*$/i, '')
    .replace(/\s*Vulkan.*$/i, '')
    .trim();
}

function adapterMatchesGlRenderer(adapter, glRenderer) {
  const cleanGl = cleanGlRendererName(glRenderer).toLowerCase();
  if (!cleanGl) return false;
  const name = String(adapter.name || '').toLowerCase();
  if (name && (cleanGl.includes(name) || name.includes(cleanGl))) return true;
  if (adapter.vendor === 'nvidia' && /\b(nvidia|geforce|rtx|gtx)\b/i.test(cleanGl)) {
    const modelMatch = name.match(/\b(rtx|gtx|gt|mx)\s*\d{3,4}(\s*ti|\s*super)?\b/i);
    if (!modelMatch || cleanGl.includes(modelMatch[0].toLowerCase())) return true;
  }
  if (adapter.vendor === 'amd' && /\b(amd|radeon)\b/i.test(cleanGl)) {
    const modelMatch = name.match(/\brx\s*\d{3,4}\b/i);
    if (!modelMatch || cleanGl.includes(modelMatch[0].toLowerCase())) return true;
  }
  if (adapter.vendor === 'intel' && /\b(intel|uhd|iris|arc)\b/i.test(cleanGl)) {
    return true;
  }
  return false;
}

function mftMatchesVendor(mftEntry, vendor) {
  if (!mftEntry || !mftEntry.available) return false;
  const vendors = Array.isArray(mftEntry.vendors) ? mftEntry.vendors : [];
  if (vendors.includes(vendor)) return true;
  const names = Array.isArray(mftEntry.names) ? mftEntry.names : [];
  for (const n of names) {
    const lower = String(n || '').toLowerCase();
    if (vendor === 'nvidia' && (lower.includes('nvidia') || lower.includes('nvenc'))) return true;
    if (vendor === 'amd' && (lower.includes('amd') || lower.includes('amf') || lower.includes('radeon'))) return true;
    if (vendor === 'intel' && (lower.includes('intel') || lower.includes('quick sync') || lower.includes('qsv'))) return true;
  }
  return false;
}

function evaluateAdapterCapabilities(adapter, context) {
  const { vendor, name, kind, d3d11Ready } = adapter;
  const { electronHwEncode, electronHwDecode, nativeEncoders, nativeDecoders } = context;

  if (kind === 'software') {
    return {
      encodeCapabilities: {
        h264: false,
        hevc: false,
        av1: false,
        vp9: false,
        supported: false,
        verifiedByMft: false,
        incompatibleReason: 'Adaptador gráfico por software (sem encoder de vídeo em hardware).',
      },
      decodeCapabilities: {
        h264: false,
        hevc: false,
        av1: false,
        vp9: false,
        supported: false,
      },
    };
  }

  const encodeLessReason = detectEncodeLessGpuReason(vendor, name);
  if (encodeLessReason) {
    return {
      encodeCapabilities: {
        h264: false,
        hevc: false,
        av1: false,
        vp9: false,
        supported: false,
        verifiedByMft: false,
        incompatibleReason: encodeLessReason,
      },
      decodeCapabilities: {
        h264: true,
        hevc: true,
        av1: false,
        vp9: true,
        supported: true,
      },
    };
  }

  const hasMftData = Boolean(nativeEncoders && typeof nativeEncoders === 'object');
  const mftAnyNamedVendor =
    hasMftData &&
    ['h264', 'hevc', 'av1', 'vp9'].some((codec) => {
      const entry = nativeEncoders[codec];
      if (!entry || !entry.available) return false;
      return (
        (Array.isArray(entry.vendors) && entry.vendors.length > 0) ||
        (Array.isArray(entry.names) && entry.names.length > 0)
      );
    });

  const mftH264 = hasMftData && mftMatchesVendor(nativeEncoders.h264, vendor);
  const mftHevc = hasMftData && mftMatchesVendor(nativeEncoders.hevc, vendor);
  const mftAv1 = hasMftData && mftMatchesVendor(nativeEncoders.av1, vendor);
  const mftVp9 = hasMftData && mftMatchesVendor(nativeEncoders.vp9, vendor);
  const verifiedByMft = Boolean(mftH264 || mftHevc || mftAv1 || mftVp9);

  const genericMftH264 = Boolean(hasMftData && !mftAnyNamedVendor && nativeEncoders.h264 && nativeEncoders.h264.available);
  const genericMftHevc = Boolean(hasMftData && !mftAnyNamedVendor && nativeEncoders.hevc && nativeEncoders.hevc.available);
  const genericMftAv1 = Boolean(hasMftData && !mftAnyNamedVendor && nativeEncoders.av1 && nativeEncoders.av1.available);
  const genericMftVp9 = Boolean(hasMftData && !mftAnyNamedVendor && nativeEncoders.vp9 && nativeEncoders.vp9.available);

  const knownHwVendor = vendor === 'nvidia' || vendor === 'amd' || vendor === 'intel' || vendor === 'apple';
  const h264Enc = Boolean(
    mftH264 ||
      genericMftH264 ||
      (knownHwVendor && (electronHwEncode || d3d11Ready !== false)),
  );
  const hevcEnc = Boolean(
    mftHevc ||
      genericMftHevc ||
      (h264Enc && detectHevcHardwareHint(vendor, name)),
  );
  const av1Enc = Boolean(
    mftAv1 ||
      (genericMftAv1 && detectAv1HardwareHint(vendor, name)) ||
      (!hasMftData && h264Enc && detectAv1HardwareHint(vendor, name)),
  );
  const vp9Enc = Boolean(
    mftVp9 ||
      (genericMftVp9 && detectVp9HardwareEncodeHint(vendor, name)) ||
      (!hasMftData && h264Enc && detectVp9HardwareEncodeHint(vendor, name)),
  );

  const encodeSupported = Boolean(h264Enc || hevcEnc || av1Enc || vp9Enc);

  const hasDecMft = Boolean(nativeDecoders && typeof nativeDecoders === 'object');
  const h264Dec = Boolean(
    (hasDecMft && nativeDecoders.h264 && nativeDecoders.h264.available) ||
      electronHwDecode ||
      knownHwVendor,
  );
  const hevcDec = Boolean(
    (hasDecMft && nativeDecoders.hevc && nativeDecoders.hevc.available) ||
      detectHevcHardwareHint(vendor, name),
  );
  const av1Dec = Boolean(
    (hasDecMft && mftMatchesVendor(nativeDecoders.av1, vendor)) ||
      detectAv1HardwareDecodeHint(vendor, name),
  );
  const vp9Dec = Boolean(
    (hasDecMft && nativeDecoders.vp9 && nativeDecoders.vp9.available) ||
      knownHwVendor,
  );

  return {
    encodeCapabilities: {
      h264: h264Enc,
      hevc: hevcEnc,
      av1: av1Enc,
      vp9: vp9Enc,
      supported: encodeSupported,
      verifiedByMft,
      incompatibleReason: encodeSupported
        ? null
        : 'Codificação por hardware não confirmada para esta GPU.',
    },
    decodeCapabilities: {
      h264: h264Dec,
      hevc: hevcDec,
      av1: av1Dec,
      vp9: vp9Dec,
      supported: Boolean(h264Dec || hevcDec || av1Dec || vp9Dec),
    },
  };
}

function scoreAdapterPriority(adapter) {
  if (adapter.kind === 'software') return -100;
  let score = 0;
  if (adapter.encodeCapabilities.supported) score += 100;
  if (adapter.kind === 'dedicated' && adapter.encodeCapabilities.supported) score += 60;
  if (adapter.kind === 'integrated' && adapter.encodeCapabilities.supported) score += 25;
  if (adapter.encodeCapabilities.verifiedByMft) score += 20;
  if (adapter.encodeCapabilities.h264) score += 15;
  if (adapter.encodeCapabilities.hevc) score += 8;
  if (adapter.encodeCapabilities.av1) score += 10;
  if (typeof adapter.vramMb === 'number' && adapter.vramMb > 0) {
    score += Math.min(24, Math.floor(adapter.vramMb / 1024) * 3);
  }
  if (adapter.d3d11Ready) score += 5;
  return score;
}

function buildGpuSelectionSummary(params) {
  const {
    adapters,
    activeElectronGpu,
    captureGpu,
    preference,
    activePreferenceAtLaunch,
    launchSwitchesApplied,
    hardwareEncodeAvailable,
  } = params;

  const hardwareAdapters = adapters.filter((a) => a.kind !== 'software');
  const dedicatedCandidates = hardwareAdapters
    .filter((a) => a.kind === 'dedicated')
    .sort((a, b) => b.priorityScore - a.priorityScore);
  const integratedCandidates = hardwareAdapters
    .filter((a) => a.kind === 'integrated')
    .sort((a, b) => b.priorityScore - a.priorityScore);

  const bestDedicated = dedicatedCandidates[0] || null;
  const bestIntegrated = integratedCandidates[0] || null;
  const dedicatedGpuCompatible = Boolean(
    bestDedicated && bestDedicated.encodeCapabilities.supported,
  );
  const integratedGpuCompatible = Boolean(
    bestIntegrated && bestIntegrated.encodeCapabilities.supported,
  );

  // Recommended GPU: prefer compatible dedicated GPU (e.g. RTX 3050 6 GB over Intel 13th iGPU),
  // otherwise fall back to compatible integrated GPU (so integrated-only or encode-less dGPU PCs work cleanly).
  const recommendedGpu =
    (dedicatedGpuCompatible ? bestDedicated : null) ||
    (integratedGpuCompatible ? bestIntegrated : null) ||
    bestDedicated ||
    bestIntegrated ||
    null;

  let effectiveTargetMode = 'cpu';
  let selectedGpu = null;
  let fallbackReason = null;

  if (preference === 'cpu') {
    effectiveTargetMode = 'cpu';
    selectedGpu = null;
    fallbackReason = null;
  } else if (preference === 'dedicated') {
    if (bestDedicated && dedicatedGpuCompatible) {
      effectiveTargetMode = 'dedicated';
      selectedGpu = bestDedicated;
    } else if (bestDedicated && !dedicatedGpuCompatible) {
      fallbackReason =
        bestDedicated.encodeCapabilities.incompatibleReason ||
        `${bestDedicated.name} não possui codificação por hardware compatível.`;
      if (bestIntegrated && integratedGpuCompatible) {
        effectiveTargetMode = 'integrated';
        selectedGpu = bestIntegrated;
      } else {
        effectiveTargetMode = 'cpu';
        selectedGpu = null;
      }
    } else if (bestIntegrated && integratedGpuCompatible) {
      effectiveTargetMode = 'integrated';
      selectedGpu = bestIntegrated;
      fallbackReason =
        'Nenhuma GPU dedicada detectada — utilizando GPU integrada compatível como fallback seguro.';
    } else {
      effectiveTargetMode = 'cpu';
      selectedGpu = null;
      fallbackReason =
        'Nenhuma GPU dedicada ou integrada compatível com codificação HW — fallback para CPU/software.';
    }
  } else if (preference === 'integrated') {
    if (bestIntegrated && integratedGpuCompatible) {
      effectiveTargetMode = 'integrated';
      selectedGpu = bestIntegrated;
    } else if (bestDedicated && dedicatedGpuCompatible) {
      effectiveTargetMode = 'dedicated';
      selectedGpu = bestDedicated;
      fallbackReason =
        'GPU integrada compatível não disponível — mantendo GPU dedicada compatível.';
    } else {
      effectiveTargetMode = 'cpu';
      selectedGpu = null;
      fallbackReason =
        'GPU integrada indisponível para codificação por hardware — fallback para CPU/software.';
    }
  } else {
    // 'auto'
    if (dedicatedGpuCompatible && bestDedicated) {
      effectiveTargetMode = 'dedicated';
      selectedGpu = bestDedicated;
    } else if (integratedGpuCompatible && bestIntegrated) {
      effectiveTargetMode = 'integrated';
      selectedGpu = bestIntegrated;
      if (bestDedicated && !dedicatedGpuCompatible) {
        fallbackReason =
          bestDedicated.encodeCapabilities.incompatibleReason ||
          `GPU dedicada (${bestDedicated.name}) sem encoder HW — priorizando GPU integrada compatível (${bestIntegrated.name}).`;
      }
    } else {
      effectiveTargetMode = 'cpu';
      selectedGpu = null;
      fallbackReason = hardwareEncodeAvailable
        ? null
        : 'Nenhuma GPU compatível com codificação por hardware confirmada — fallback seguro para CPU/software.';
    }
  }

  const gpuMismatchDetected = Boolean(
    selectedGpu &&
      activeElectronGpu &&
      activeElectronGpu.id !== selectedGpu.id &&
      activeElectronGpu.vendor !== selectedGpu.vendor,
  );

  const requiresRestart =
    preference !== activePreferenceAtLaunch ||
    (gpuMismatchDetected &&
      preference !== 'cpu' &&
      !(
        effectiveTargetMode === 'dedicated' &&
        Array.isArray(launchSwitchesApplied) &&
        launchSwitchesApplied.includes('--force_high_performance_gpu')
      ) &&
      !(
        effectiveTargetMode === 'integrated' &&
        Array.isArray(launchSwitchesApplied) &&
        launchSwitchesApplied.includes('--force_low_power_gpu')
      ));

  const crossAdapterCopyLikely = Boolean(
    captureGpu &&
      activeElectronGpu &&
      captureGpu.id &&
      activeElectronGpu.id &&
      captureGpu.id !== activeElectronGpu.id,
  );

  const vramCandidate = activeElectronGpu || selectedGpu || null;
  const vramPct =
    vramCandidate && typeof vramCandidate.vramUsagePercent === 'number'
      ? vramCandidate.vramUsagePercent
      : null;
  const vramContentionRisk =
    vramPct === null
      ? 'unknown'
      : vramPct >= 85
        ? 'high'
        : vramPct >= 70
          ? 'moderate'
          : 'low';

  const hasHybridMultiGpu = Boolean(bestDedicated && bestIntegrated);
  let hybridGuidance = null;
  if (hasHybridMultiGpu) {
    if (crossAdapterCopyLikely) {
      hybridGuidance = `Cópia entre adaptadores detectada: o monitor/captura está em ${captureGpu.name}, enquanto o Electron roda em ${activeElectronGpu.name}. Essa transferência via PCIe pode limitar a captura em ~30–40 FPS sob carga 3D.`;
    } else if (effectiveTargetMode === 'dedicated' && vramContentionRisk === 'high') {
      hybridGuidance = `VRAM alta na GPU dedicada (${bestDedicated.name}). Em jogos pesados, reduza o limite de FPS do jogo em ~10% ou teste GPU integrada (${bestIntegrated.name}) se o jogo sofrer engasgos.`;
    } else if (effectiveTargetMode === 'dedicated') {
      hybridGuidance = `Sistema híbrido (${bestDedicated.name} + ${bestIntegrated.name}): GPU dedicada selecionada para codificação HW (${bestDedicated.encoderFamily}). Evite 100% de carga 3D/VRAM no jogo para manter 60 FPS na captura WGC.`;
    } else if (effectiveTargetMode === 'integrated') {
      hybridGuidance = `Sistema híbrido usando GPU integrada (${bestIntegrated.name} · ${bestIntegrated.encoderFamily}) para aliviar a GPU dedicada (${bestDedicated.name}) durante jogos pesados.`;
    }
  }

  return {
    preference,
    activePreferenceAtLaunch,
    effectiveTargetMode,
    recommendedGpuId: recommendedGpu ? recommendedGpu.id : null,
    recommendedGpuName: recommendedGpu ? recommendedGpu.name : null,
    selectedGpuId: selectedGpu ? selectedGpu.id : null,
    selectedGpuName: selectedGpu ? selectedGpu.name : null,
    selectedGpuKind: selectedGpu ? selectedGpu.kind : 'cpu',
    selectedEncoderFamily: selectedGpu
      ? selectedGpu.encoderFamily
      : 'Software (CPU)',
    activeElectronGpuId: activeElectronGpu ? activeElectronGpu.id : null,
    activeElectronGpuName: activeElectronGpu ? activeElectronGpu.name : null,
    activeElectronGpuKind: activeElectronGpu ? activeElectronGpu.kind : 'unknown',
    captureGpuId: captureGpu ? captureGpu.id : null,
    captureGpuName: captureGpu ? captureGpu.name : null,
    captureGpuKind: captureGpu ? captureGpu.kind : 'unknown',
    hasHybridMultiGpu,
    dedicatedGpuAvailable: Boolean(bestDedicated),
    dedicatedGpuCompatible,
    dedicatedGpuName: bestDedicated ? bestDedicated.name : null,
    integratedGpuAvailable: Boolean(bestIntegrated),
    integratedGpuCompatible,
    integratedGpuName: bestIntegrated ? bestIntegrated.name : null,
    gpuMismatchDetected,
    crossAdapterCopyLikely,
    vramContentionRisk,
    gpuEngineMetrics: {
      threeDPercent: null,
      videoEncodePercent: null,
      copyPercent: null,
      status: 'unavailable',
      reason:
        'Windows/Electron não expõe uso por motor GPU (3D / Video Encode / Copy) sem contador PDH nativo.',
    },
    hybridGuidance,
    chromiumGpuControlDisclosure:
      'Electron controla a preferência de adaptador DXGI/ANGLE e aceleração de vídeo na inicialização; a GPU que renderiza o jogo e a saída física do monitor continuam sob controle do Windows e do driver.',
    requiresRestart,
    launchSwitchesApplied: Array.isArray(launchSwitchesApplied)
      ? [...launchSwitchesApplied]
      : [],
    fallbackReason,
  };
}

function parseGpuTelemetry(gpuInfo, gpuFeatureStatus, options = {}) {
  const info = gpuInfo && typeof gpuInfo === 'object' ? gpuInfo : {};
  const features = gpuFeatureStatus && typeof gpuFeatureStatus === 'object' ? gpuFeatureStatus : {};
  const aux = info.auxAttributes && typeof info.auxAttributes === 'object' ? info.auxAttributes : {};
  const glRenderer = typeof aux.glRenderer === 'string' ? aux.glRenderer.trim() : '';
  const glVendor = typeof aux.glVendor === 'string' ? aux.glVendor.trim() : '';

  const videoEncodeStatus = String(
    features.video_encode || features.videoEncode || 'unknown',
  );
  const videoDecodeStatus = String(
    features.video_decode || features.videoDecode || 'unknown',
  );
  const hardwareEncodeAvailable = isGpuFeatureAccelerated(videoEncodeStatus);
  const hardwareDecodeAvailable = isGpuFeatureAccelerated(videoDecodeStatus);

  const rawDevices = Array.isArray(info.gpuDevice)
    ? info.gpuDevice.filter((d) => d && typeof d === 'object')
    : [];

  const adapters = [];
  const seenKeys = new Set();

  for (let i = 0; i < rawDevices.length; i += 1) {
    const dev = rawDevices[i];
    const desc = String(dev.description || dev.deviceString || '').trim();
    const vendor = detectVendorFromDevice(dev, dev.active ? glRenderer : '');
    const isSoft = isSoftwareAdapterText(desc) || (dev.active && isSoftwareAdapterText(glRenderer));
    const displayName =
      desc ||
      (dev.active && cleanGlRendererName(glRenderer)) ||
      (vendor === 'nvidia'
        ? 'NVIDIA GPU'
        : vendor === 'amd'
          ? 'AMD Radeon GPU'
          : vendor === 'intel'
            ? 'Intel Graphics'
            : 'GPU não identificada');

    const id = normalizeAdapterKey(dev.vendorId, dev.deviceId, displayName);
    if (seenKeys.has(id)) continue;
    seenKeys.add(id);

    const kind = isSoft
      ? 'software'
      : isDiscreteGpuName(vendor, displayName, null)
        ? 'dedicated'
        : 'integrated';

    const caps = evaluateAdapterCapabilities(
      { vendor, name: displayName, kind, d3d11Ready: !isSoft },
      {
        electronHwEncode: hardwareEncodeAvailable,
        electronHwDecode: hardwareDecodeAvailable,
        nativeEncoders: null,
        nativeDecoders: null,
      },
    );

    const activeInElectron = Boolean(
      dev.active || (!rawDevices.some((d) => d.active) && adapterMatchesGlRenderer({ vendor, name: displayName }, glRenderer)),
    );

    const entry = {
      id,
      adapterIndex: i,
      name: displayName,
      vendor,
      vendorId: Number.isFinite(Number(dev.vendorId)) ? Number(dev.vendorId) : null,
      deviceId: Number.isFinite(Number(dev.deviceId)) ? Number(dev.deviceId) : null,
      kind,
      driverVersion:
        (typeof dev.driverVersion === 'string' && dev.driverVersion.trim()) ||
        (activeInElectron && typeof aux.driverVersion === 'string' && aux.driverVersion.trim()) ||
        null,
      vramMb: null,
      vramUsageMb: null,
      vramBudgetMb: null,
      vramUsagePercent: null,
      d3d11Ready: !isSoft,
      d3d11FeatureLevel: null,
      activeInElectron,
      attachedDisplayCount: 0,
      attachedDisplays: [],
      encoderFamily: getHardwareEncoderFamily(vendor, caps.encodeCapabilities.supported),
      encodeCapabilities: caps.encodeCapabilities,
      decodeCapabilities: caps.decodeCapabilities,
      priorityScore: 0,
    };
    entry.priorityScore = scoreAdapterPriority(entry);
    adapters.push(entry);
  }

  // Fallback synthetic entry when Electron only reported glRenderer without gpuDevice entries
  if (adapters.length === 0 && glRenderer) {
    const cleanName = cleanGlRendererName(glRenderer) || glRenderer;
    const isSoft = isSoftwareAdapterText(glRenderer);
    const vendor = detectVendorFromDevice(null, `${glRenderer} ${glVendor}`);
    const kind = isSoft
      ? 'software'
      : isDiscreteGpuName(vendor, cleanName, null)
        ? 'dedicated'
        : 'integrated';
    const caps = evaluateAdapterCapabilities(
      { vendor, name: cleanName, kind, d3d11Ready: !isSoft },
      {
        electronHwEncode: hardwareEncodeAvailable,
        electronHwDecode: hardwareDecodeAvailable,
        nativeEncoders: null,
        nativeDecoders: null,
      },
    );
    const entry = {
      id: normalizeAdapterKey(null, null, cleanName),
      adapterIndex: 0,
      name: cleanName,
      vendor,
      vendorId: null,
      deviceId: null,
      kind,
      driverVersion:
        typeof aux.driverVersion === 'string' && aux.driverVersion.trim()
          ? aux.driverVersion.trim()
          : null,
      vramMb: null,
      vramUsageMb: null,
      vramBudgetMb: null,
      vramUsagePercent: null,
      d3d11Ready: !isSoft,
      d3d11FeatureLevel: null,
      activeInElectron: true,
      attachedDisplayCount: 0,
      attachedDisplays: [],
      encoderFamily: getHardwareEncoderFamily(vendor, caps.encodeCapabilities.supported),
      encodeCapabilities: caps.encodeCapabilities,
      decodeCapabilities: caps.decodeCapabilities,
      priorityScore: 0,
    };
    entry.priorityScore = scoreAdapterPriority(entry);
    adapters.push(entry);
  }

  adapters.sort((a, b) => b.priorityScore - a.priorityScore);

  const activeElectronGpu =
    adapters.find((a) => a.activeInElectron) ||
    adapters.find((a) => adapterMatchesGlRenderer(a, glRenderer)) ||
    adapters[0] ||
    null;

  const preference = sanitizeGpuPreference(options.gpuPreference, 'auto');
  const activePreferenceAtLaunch = sanitizeGpuPreference(
    options.activePreferenceAtLaunch,
    preference,
  );
  const launchSwitchesApplied = Array.isArray(options.launchSwitchesApplied)
    ? options.launchSwitchesApplied
    : [];

  const selection = buildGpuSelectionSummary({
    adapters,
    activeElectronGpu,
    captureGpu: activeElectronGpu,
    preference,
    activePreferenceAtLaunch,
    launchSwitchesApplied,
    hardwareEncodeAvailable,
  });

  // Primary reported GPU prefers the active Electron GPU if it matches selection,
  // otherwise reports the highest-priority compatible hardware GPU (never hiding RTX 3050 behind iGPU).
  const primary =
    adapters.find((a) => a.id === selection.selectedGpuId) ||
    activeElectronGpu ||
    adapters[0] ||
    null;

  const renderer = primary ? primary.name : glRenderer || 'GPU não identificada';
  const vendor = primary ? primary.vendor : detectVendorFromDevice(null, `${glRenderer} ${glVendor}`);
  const driverVersion =
    (primary && primary.driverVersion) ||
    (typeof aux.driverVersion === 'string' && aux.driverVersion.trim()) ||
    null;

  return {
    vendor,
    renderer,
    driverVersion,
    hardwareEncoderFamily: getHardwareEncoderFamily(vendor, hardwareEncodeAvailable),
    videoEncodeStatus,
    videoDecodeStatus,
    hardwareEncodeAvailable,
    supportsAv1HardwareHint: hardwareEncodeAvailable && detectAv1HardwareHint(vendor, renderer),
    supportsHevcHardwareHint: hardwareEncodeAvailable && detectHevcHardwareHint(vendor, renderer),
    gpuCount: adapters.filter((a) => a.kind !== 'software').length || adapters.length,
    glRenderer: glRenderer || null,
    adapters,
    selection,
  };
}

function summarizeAppMetrics(metrics) {
  const list = Array.isArray(metrics) ? metrics : [];
  let appCpuPercent = 0;
  let gpuProcessCpuPercent = 0;
  let browserProcessCpuPercent = 0;
  let rendererProcessCpuPercent = 0;
  let workingSetKb = 0;

  for (const proc of list) {
    if (!proc || typeof proc !== 'object') continue;
    const cpuVal = Number(proc.cpu && proc.cpu.percentCPUUsage);
    const safeCpu = Number.isFinite(cpuVal) && cpuVal >= 0 ? cpuVal : 0;
    appCpuPercent += safeCpu;

    const type = String(proc.type || '').toLowerCase();
    if (type === 'gpu') {
      gpuProcessCpuPercent += safeCpu;
    } else if (type === 'browser') {
      browserProcessCpuPercent += safeCpu;
    } else if (type === 'tab' || type === 'renderer') {
      rendererProcessCpuPercent += safeCpu;
    }

    const memKb = Number(proc.memory && proc.memory.workingSetSize);
    if (Number.isFinite(memKb) && memKb > 0) {
      workingSetKb += memKb;
    }
  }

  return {
    appCpuPercent: Math.round(appCpuPercent * 10) / 10,
    gpuProcessCpuPercent: Math.round(gpuProcessCpuPercent * 10) / 10,
    browserProcessCpuPercent: Math.round(browserProcessCpuPercent * 10) / 10,
    rendererProcessCpuPercent: Math.round(rendererProcessCpuPercent * 10) / 10,
    memoryWorkingSetMb: Math.round(workingSetKb / 1024),
    processCount: list.length,
  };
}

function summarizeDisplays(displays) {
  const list = Array.isArray(displays) ? displays : [];
  let maxWidth = 0;
  let maxHeight = 0;
  let maxRefreshRateHz = 60;

  const items = list.map((d, index) => {
    const scaleFactor =
      Number.isFinite(Number(d && d.scaleFactor)) && Number(d.scaleFactor) > 0
        ? Number(d.scaleFactor)
        : 1;
    const logicalW = Number(
      (d && d.size && d.size.width) || (d && d.bounds && d.bounds.width) || 1920,
    );
    const logicalH = Number(
      (d && d.size && d.size.height) || (d && d.bounds && d.bounds.height) || 1080,
    );
    const width = Math.round(logicalW * scaleFactor);
    const height = Math.round(logicalH * scaleFactor);
    const rawHz = Number(d && d.displayFrequency);
    const refreshRateHz =
      Number.isFinite(rawHz) && rawHz >= 24 && rawHz <= 540 ? Math.round(rawHz) : 60;

    if (width * height > maxWidth * maxHeight) {
      maxWidth = width;
      maxHeight = height;
    }
    if (refreshRateHz > maxRefreshRateHz) {
      maxRefreshRateHz = refreshRateHz;
    }

    return {
      id: String((d && d.id) ?? index),
      label:
        (d && typeof d.label === 'string' && d.label.trim()) ||
        `Monitor ${index + 1}`,
      width,
      height,
      scaleFactor,
      refreshRateHz,
      internal: Boolean(d && d.internal),
    };
  });

  if (items.length === 0) {
    maxWidth = 1920;
    maxHeight = 1080;
    maxRefreshRateHz = 60;
  }

  return {
    count: items.length,
    maxWidth,
    maxHeight,
    maxRefreshRateHz,
    items,
  };
}

/**
 * Enriches Electron's GPU telemetry with real driver-level DXGI / D3D11 / Media Foundation
 * multi-adapter probe data (per-GPU VRAM, live VRAM usage, D3D11 level, monitor ownership,
 * and Hardware MFT vendor verification). Preserves full fallback when native module is absent.
 */
function mergeNativeVideoHardwareTelemetry(gpuTelemetry, nativeProbe, options = {}) {
  const base = gpuTelemetry && typeof gpuTelemetry === 'object' ? { ...gpuTelemetry } : {};
  const existingAdapters = Array.isArray(base.adapters)
    ? base.adapters.map((a) => ({ ...a }))
    : [];

  if (!nativeProbe || !nativeProbe.nativeModuleLoaded) {
    const preference = sanitizeGpuPreference(
      options.gpuPreference,
      base.selection && base.selection.preference ? base.selection.preference : 'auto',
    );
    const activePreferenceAtLaunch = sanitizeGpuPreference(
      options.activePreferenceAtLaunch,
      base.selection && base.selection.activePreferenceAtLaunch
        ? base.selection.activePreferenceAtLaunch
        : preference,
    );
    const launchSwitchesApplied = Array.isArray(options.launchSwitchesApplied)
      ? options.launchSwitchesApplied
      : (base.selection && base.selection.launchSwitchesApplied) || [];
    const activeElectronGpu =
      existingAdapters.find((a) => a.activeInElectron) || existingAdapters[0] || null;
    const selection = buildGpuSelectionSummary({
      adapters: existingAdapters,
      activeElectronGpu,
      captureGpu: activeElectronGpu,
      preference,
      activePreferenceAtLaunch,
      launchSwitchesApplied,
      hardwareEncodeAvailable: Boolean(base.hardwareEncodeAvailable),
    });

    return {
      ...base,
      vramMb: null,
      vramUsageMb: null,
      vramBudgetMb: null,
      vramUsagePercent: null,
      d3d11FeatureLevel: null,
      adapters: existingAdapters,
      selection,
      nativeVideoProbe: {
        nativeModuleLoaded: false,
        dxgiReady: false,
        d3d11Ready: false,
        mediaFoundationReady: false,
        hwEncoders: null,
        hwDecoders: null,
        fallbackReason:
          (nativeProbe && typeof nativeProbe.fallbackReason === 'string'
            ? nativeProbe.fallbackReason
            : null) || null,
      },
    };
  }

  const nativeEncoders = nativeProbe.hardwareEncoders || {};
  const nativeDecoders = nativeProbe.hardwareDecoders || {};
  const nativeDisplays = Array.isArray(nativeProbe.displays) ? nativeProbe.displays : [];
  const nativeAdapters = Array.isArray(nativeProbe.adapters)
    ? nativeProbe.adapters.filter((a) => a && typeof a === 'object')
    : [];

  const mergedById = new Map();
  for (const existing of existingAdapters) {
    mergedById.set(existing.id, { ...existing });
  }

  for (let i = 0; i < nativeAdapters.length; i += 1) {
    const raw = nativeAdapters[i];
    const name = String(raw.name || '').trim() || 'GPU DXGI';
    const isSoft = Boolean(raw.isSoftware) || isSoftwareAdapterText(name);
    const vendor = detectVendorFromDevice(raw, name);
    const vramMb = Number.isFinite(Number(raw.dedicatedVideoMemoryMb))
      ? Math.round(Number(raw.dedicatedVideoMemoryMb))
      : null;
    const vramUsageMb = Number.isFinite(Number(raw.vramUsageMb))
      ? Math.round(Number(raw.vramUsageMb))
      : null;
    const vramBudgetMb = Number.isFinite(Number(raw.vramBudgetMb))
      ? Math.round(Number(raw.vramBudgetMb))
      : null;
    const vramUsagePercent =
      vramUsageMb !== null && vramBudgetMb !== null && vramBudgetMb > 0
        ? Math.min(100, Math.round((vramUsageMb / vramBudgetMb) * 100))
        : vramUsageMb !== null && vramMb !== null && vramMb > 0
          ? Math.min(100, Math.round((vramUsageMb / vramMb) * 100))
          : null;

    const id = normalizeAdapterKey(raw.vendorId, raw.deviceId, name);
    // Also check name-based match against Electron gpuDevice entries that lacked PCI IDs
    let matchKey = mergedById.has(id) ? id : null;
    if (!matchKey) {
      for (const [k, existing] of mergedById.entries()) {
        if (
          existing.vendor === vendor &&
          existing.name &&
          name.toLowerCase().includes(existing.name.toLowerCase().slice(0, 12))
        ) {
          matchKey = k;
          break;
        }
      }
    }

    const prev = matchKey ? mergedById.get(matchKey) : null;
    if (matchKey && matchKey !== id) {
      mergedById.delete(matchKey);
    }

    const kind = isSoft
      ? 'software'
      : isDiscreteGpuName(vendor, name, vramMb)
        ? 'dedicated'
        : 'integrated';

    const adapterIndex =
      Number.isFinite(Number(raw.adapterIndex)) ? Number(raw.adapterIndex) : i;
    const ownedDisplays = nativeDisplays
      .filter((d) => {
        if (!d || typeof d !== 'object') return false;
        if (Number.isFinite(Number(d.adapterIndex))) {
          return Number(d.adapterIndex) === adapterIndex;
        }
        return (
          typeof d.adapterName === 'string' &&
          d.adapterName.trim().toLowerCase() === name.toLowerCase()
        );
      })
      .map((d) => ({
        deviceName: String(d.deviceName || 'Display'),
        width: Number(d.width) || 0,
        height: Number(d.height) || 0,
        refreshRateHz: Number(d.refreshRateHz) || 60,
        attachedToDesktop: Boolean(d.attachedToDesktop),
      }));

    const attachedDisplayCount = Number.isFinite(Number(raw.attachedDisplayCount))
      ? Number(raw.attachedDisplayCount)
      : ownedDisplays.filter((d) => d.attachedToDesktop).length;

    const d3d11Ready =
      typeof raw.d3d11Ready === 'boolean'
        ? raw.d3d11Ready
        : Boolean(raw.d3d11FeatureLevel && raw.d3d11FeatureLevel !== 'unknown');
    const d3d11FeatureLevel =
      typeof raw.d3d11FeatureLevel === 'string' && raw.d3d11FeatureLevel !== 'unknown'
        ? raw.d3d11FeatureLevel
        : null;

    const perAdapterLuidEncoders =
      raw.luidHardwareEncoders && typeof raw.luidHardwareEncoders === 'object'
        ? raw.luidHardwareEncoders
        : null;
    const hasPerAdapterLuidData = Boolean(
      perAdapterLuidEncoders &&
        ((perAdapterLuidEncoders.h264 && perAdapterLuidEncoders.h264.available) ||
          (perAdapterLuidEncoders.hevc && perAdapterLuidEncoders.hevc.available) ||
          (perAdapterLuidEncoders.av1 && perAdapterLuidEncoders.av1.available) ||
          (perAdapterLuidEncoders.vp9 && perAdapterLuidEncoders.vp9.available)),
    );

    const caps = evaluateAdapterCapabilities(
      { vendor, name, kind, d3d11Ready },
      {
        electronHwEncode: Boolean(base.hardwareEncodeAvailable),
        electronHwDecode: isGpuFeatureAccelerated(base.videoDecodeStatus),
        nativeEncoders: hasPerAdapterLuidData ? perAdapterLuidEncoders : nativeEncoders,
        nativeDecoders,
      },
    );

    const activeInElectron = Boolean(
      (prev && prev.activeInElectron) ||
        adapterMatchesGlRenderer({ vendor, name }, base.glRenderer || ''),
    );

    const mergedEntry = {
      id,
      adapterIndex,
      name,
      vendor,
      vendorId: Number.isFinite(Number(raw.vendorId)) ? Number(raw.vendorId) : prev ? prev.vendorId : null,
      deviceId: Number.isFinite(Number(raw.deviceId)) ? Number(raw.deviceId) : prev ? prev.deviceId : null,
      kind,
      driverVersion: prev ? prev.driverVersion : null,
      vramMb,
      vramUsageMb,
      vramBudgetMb,
      vramUsagePercent,
      d3d11Ready,
      d3d11FeatureLevel,
      activeInElectron,
      attachedDisplayCount,
      attachedDisplays: ownedDisplays,
      encoderFamily: getHardwareEncoderFamily(vendor, caps.encodeCapabilities.supported),
      encodeCapabilities: caps.encodeCapabilities,
      decodeCapabilities: caps.decodeCapabilities,
      priorityScore: 0,
    };
    mergedEntry.priorityScore = scoreAdapterPriority(mergedEntry);
    mergedById.set(id, mergedEntry);
  }

  // Re-evaluate any remaining Electron-only adapters with MFT info
  const adapters = Array.from(mergedById.values()).map((entry) => {
    const caps = evaluateAdapterCapabilities(entry, {
      electronHwEncode: Boolean(base.hardwareEncodeAvailable),
      electronHwDecode: isGpuFeatureAccelerated(base.videoDecodeStatus),
      nativeEncoders,
      nativeDecoders,
    });
    const next = {
      ...entry,
      encoderFamily: getHardwareEncoderFamily(entry.vendor, caps.encodeCapabilities.supported),
      encodeCapabilities: caps.encodeCapabilities,
      decodeCapabilities: caps.decodeCapabilities,
    };
    next.priorityScore = scoreAdapterPriority(next);
    return next;
  });

  adapters.sort((a, b) => b.priorityScore - a.priorityScore);

  const hardwareAdapters = adapters.filter((a) => a.kind !== 'software');
  const activeElectronGpu =
    adapters.find((a) => a.activeInElectron) || hardwareAdapters[0] || adapters[0] || null;
  const captureGpu =
    hardwareAdapters.find((a) => a.attachedDisplayCount > 0 && a.activeInElectron) ||
    hardwareAdapters.find((a) => a.attachedDisplayCount > 0) ||
    activeElectronGpu;

  const preference = sanitizeGpuPreference(
    options.gpuPreference,
    base.selection && base.selection.preference ? base.selection.preference : 'auto',
  );
  const activePreferenceAtLaunch = sanitizeGpuPreference(
    options.activePreferenceAtLaunch,
    base.selection && base.selection.activePreferenceAtLaunch
      ? base.selection.activePreferenceAtLaunch
      : preference,
  );
  const launchSwitchesApplied = Array.isArray(options.launchSwitchesApplied)
    ? options.launchSwitchesApplied
    : (base.selection && base.selection.launchSwitchesApplied) || [];

  const mfH264Enc = Boolean(nativeEncoders.h264 && nativeEncoders.h264.available);
  const mfHevcEnc = Boolean(nativeEncoders.hevc && nativeEncoders.hevc.available);
  const mfAv1Enc = Boolean(nativeEncoders.av1 && nativeEncoders.av1.available);
  const mfVp9Enc = Boolean(nativeEncoders.vp9 && nativeEncoders.vp9.available);
  const hardwareEncodeAvailable = Boolean(
    base.hardwareEncodeAvailable || mfH264Enc || mfHevcEnc || mfAv1Enc,
  );

  const selection = buildGpuSelectionSummary({
    adapters,
    activeElectronGpu,
    captureGpu,
    preference,
    activePreferenceAtLaunch,
    launchSwitchesApplied,
    hardwareEncodeAvailable,
  });

  const primaryAdapter =
    adapters.find((a) => a.id === selection.selectedGpuId) ||
    activeElectronGpu ||
    hardwareAdapters[0] ||
    null;

  const renderer =
    (primaryAdapter && primaryAdapter.name) ||
    base.renderer ||
    'GPU não identificada';
  const vendor =
    (primaryAdapter && primaryAdapter.vendor) ||
    base.vendor ||
    'unknown';
  const vramMb = primaryAdapter && typeof primaryAdapter.vramMb === 'number'
    ? primaryAdapter.vramMb
    : null;
  const vramUsageMb = primaryAdapter && typeof primaryAdapter.vramUsageMb === 'number'
    ? primaryAdapter.vramUsageMb
    : null;
  const vramBudgetMb = primaryAdapter && typeof primaryAdapter.vramBudgetMb === 'number'
    ? primaryAdapter.vramBudgetMb
    : null;
  const vramUsagePercent = primaryAdapter && typeof primaryAdapter.vramUsagePercent === 'number'
    ? primaryAdapter.vramUsagePercent
    : null;

  return {
    ...base,
    vendor,
    renderer,
    hardwareEncodeAvailable,
    hardwareEncoderFamily:
      selection.effectiveTargetMode === 'cpu'
        ? 'Software (CPU)'
        : getHardwareEncoderFamily(
            vendor,
            Boolean(
              primaryAdapter
                ? primaryAdapter.encodeCapabilities.supported
                : hardwareEncodeAvailable,
            ),
          ),
    supportsAv1HardwareHint: Boolean(
      primaryAdapter
        ? primaryAdapter.encodeCapabilities.av1
        : base.supportsAv1HardwareHint || mfAv1Enc,
    ),
    supportsHevcHardwareHint: Boolean(
      primaryAdapter
        ? primaryAdapter.encodeCapabilities.hevc
        : base.supportsHevcHardwareHint || mfHevcEnc,
    ),
    gpuCount: hardwareAdapters.length || adapters.length,
    vramMb,
    vramUsageMb,
    vramBudgetMb,
    vramUsagePercent,
    d3d11FeatureLevel:
      (primaryAdapter && primaryAdapter.d3d11FeatureLevel) ||
      nativeProbe.d3d11FeatureLevel ||
      null,
    adapters,
    selection,
    nativeVideoProbe: {
      nativeModuleLoaded: true,
      dxgiReady: Boolean(nativeProbe.dxgiReady),
      d3d11Ready: Boolean(nativeProbe.d3d11Ready),
      mediaFoundationReady: Boolean(nativeProbe.mediaFoundationReady),
      hwEncoders: {
        h264: mfH264Enc,
        hevc: mfHevcEnc,
        av1: mfAv1Enc,
        vp9: mfVp9Enc,
        names: [
          ...(Array.isArray(nativeEncoders.h264 && nativeEncoders.h264.names)
            ? nativeEncoders.h264.names
            : []),
          ...(Array.isArray(nativeEncoders.hevc && nativeEncoders.hevc.names)
            ? nativeEncoders.hevc.names
            : []),
          ...(Array.isArray(nativeEncoders.av1 && nativeEncoders.av1.names)
            ? nativeEncoders.av1.names
            : []),
        ].slice(0, 8),
      },
      hwDecoders: {
        h264: Boolean(nativeDecoders.h264 && nativeDecoders.h264.available),
        hevc: Boolean(nativeDecoders.hevc && nativeDecoders.hevc.available),
        av1: Boolean(nativeDecoders.av1 && nativeDecoders.av1.available),
        vp9: Boolean(nativeDecoders.vp9 && nativeDecoders.vp9.available),
      },
      fallbackReason: null,
    },
  };
}

function extractLastGpuSummary(mergedGpuTelemetry) {
  const sel = mergedGpuTelemetry && mergedGpuTelemetry.selection;
  if (!sel || typeof sel !== 'object') return null;
  return sanitizeLastGpuSummary({
    hasDedicatedGpu: Boolean(sel.dedicatedGpuAvailable),
    dedicatedSupportsHwEncode: Boolean(sel.dedicatedGpuCompatible),
    hasIntegratedGpu: Boolean(sel.integratedGpuAvailable),
    integratedSupportsHwEncode: Boolean(sel.integratedGpuCompatible),
    dedicatedGpuName: sel.dedicatedGpuName || null,
    integratedGpuName: sel.integratedGpuName || null,
  });
}

module.exports = {
  DEFAULT_DESKTOP_PERFORMANCE_CONFIG,
  buildWindowsCaptureFeatureFlags,
  buildWindowsGpuLaunchConfig,
  detectEncodeLessGpuReason,
  extractLastGpuSummary,
  loadDesktopPerformanceConfig,
  mergeNativeVideoHardwareTelemetry,
  parseGpuTelemetry,
  resolveDesktopPerformanceConfigPath,
  sanitizeCaptureEngine,
  sanitizeDesktopPerformanceConfig,
  sanitizeGpuPreference,
  saveDesktopPerformanceConfig,
  summarizeAppMetrics,
  summarizeDisplays,
};
