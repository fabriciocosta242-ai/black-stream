/**
 * BLACK STREAM DESKTOP — Windows Performance Engine Telemetry & Capture Engine Config
 *
 * Pure Electron main-process helper (Windows Desktop exclusive):
 *  - Persists Windows capture engine preference ('wgc' vs 'dxgi' fallback)
 *  - Builds Chromium feature flags applied BEFORE app.whenReady()
 *  - Parses real Electron GPU info (AMD AMF/VCN including Radeon RX 7600 / RDNA 3,
 *    NVIDIA NVENC, Intel Quick Sync), GPU feature status, per-process CPU metrics,
 *    and physical display resolutions + refresh rates (Hz).
 */
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DESKTOP_PERFORMANCE_CONFIG = Object.freeze({
  captureEngine: 'wgc',
});

function sanitizeCaptureEngine(raw, fallback = 'wgc') {
  if (raw === 'wgc' || raw === 'dxgi') return raw;
  return fallback === 'dxgi' ? 'dxgi' : 'wgc';
}

function sanitizeDesktopPerformanceConfig(raw, fallback = DEFAULT_DESKTOP_PERFORMANCE_CONFIG) {
  const base =
    fallback && typeof fallback === 'object'
      ? fallback
      : DEFAULT_DESKTOP_PERFORMANCE_CONFIG;
  const input = raw && typeof raw === 'object' ? raw : {};
  return {
    captureEngine: sanitizeCaptureEngine(input.captureEngine, base.captureEngine),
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

function saveDesktopPerformanceConfig(filePath, patch) {
  const sanitized = sanitizeDesktopPerformanceConfig(patch, DEFAULT_DESKTOP_PERFORMANCE_CONFIG);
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
    'WebRtcAllowWgcZeroHz',
  ];

  if (normalized === 'dxgi') {
    return {
      captureEngine: 'dxgi',
      activeBackendLabel: 'DXGI Desktop Duplication (Fallback)',
      enableFeatures: [...commonEnable],
      disableFeatures: [...wgcFeatures],
    };
  }

  return {
    captureEngine: 'wgc',
    activeBackendLabel: 'Windows Graphics Capture (WGC + D3D11)',
    enableFeatures: [...commonEnable, ...wgcFeatures],
    disableFeatures: [],
  };
}

function detectVendorFromDevice(device, textHint = '') {
  const vendorId = Number(device && device.vendorId);
  const text = `${String((device && device.description) || '')} ${String((device && device.vendorString) || '')} ${textHint}`.toLowerCase();

  if (vendorId === 0x1002 || /\b(amd|radeon|rx\s*\d{3,4}|advanced micro devices)\b/i.test(text)) {
    return 'amd';
  }
  if (vendorId === 0x10de || /\b(nvidia|geforce|rtx|gtx|quadro)\b/i.test(text)) {
    return 'nvidia';
  }
  if (vendorId === 0x8086 || /\b(intel|arc\s*a?\d|iris|uhd\s*graphics)\b/i.test(text)) {
    return 'intel';
  }
  if (vendorId === 0x106b || /\bapple\s*m\d/i.test(text)) {
    return 'apple';
  }
  return 'unknown';
}

function isDiscreteGpuName(vendor, name) {
  const lower = String(name || '').toLowerCase();
  if (vendor === 'nvidia') return true;
  if (vendor === 'amd') {
    if (/\brx\s*\d{3,4}\b/i.test(lower) || /\bpro\s*w\d/i.test(lower) || /\bvega\s*(56|64)\b/i.test(lower)) {
      return true;
    }
    if (/\b(radeon\(tm\)\s*graphics|vega\s*[3-9]|vega\s*1[01])\b/i.test(lower)) {
      return false;
    }
    return true;
  }
  if (vendor === 'intel') {
    return /\barc\b/i.test(lower);
  }
  return false;
}

function detectAv1HardwareHint(vendor, name) {
  const lower = String(name || '').toLowerCase();
  if (vendor === 'amd') {
    // AMD RDNA 3 (VCN 4.0) RX 7000 series (including RX 7600) and RDNA 4 RX 8000/9000 support HW AV1 encode
    return /\brx\s*[789]\d{3}\b/i.test(lower) || /\brdna\s*[34]\b/i.test(lower) || /\bw7\d{3}\b/i.test(lower);
  }
  if (vendor === 'nvidia') {
    // NVIDIA Ada Lovelace (RTX 40 series) & Blackwell (RTX 50 series) support HW AV1 encode
    return /\brtx\s*[45]\d{3}\b/i.test(lower) || /\bada\b/i.test(lower);
  }
  if (vendor === 'intel') {
    return /\barc\b/i.test(lower);
  }
  return false;
}

function detectHevcHardwareHint(vendor, name) {
  const lower = String(name || '').toLowerCase();
  if (vendor === 'amd') {
    return /\b(rx\s*[456789]\d{2,3}|radeon|vega|rdna)\b/i.test(lower);
  }
  if (vendor === 'nvidia') {
    return /\b(rtx|gtx\s*1[06]\d{2}|gtx\s*9[56]0)\b/i.test(lower);
  }
  if (vendor === 'intel') {
    return /\b(arc|iris|uhd)\b/i.test(lower);
  }
  if (vendor === 'apple') {
    return true;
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

function parseGpuTelemetry(gpuInfo, gpuFeatureStatus) {
  const info = gpuInfo && typeof gpuInfo === 'object' ? gpuInfo : {};
  const features = gpuFeatureStatus && typeof gpuFeatureStatus === 'object' ? gpuFeatureStatus : {};
  const aux = info.auxAttributes && typeof info.auxAttributes === 'object' ? info.auxAttributes : {};
  const glRenderer = typeof aux.glRenderer === 'string' ? aux.glRenderer.trim() : '';
  const glVendor = typeof aux.glVendor === 'string' ? aux.glVendor.trim() : '';

  const devices = Array.isArray(info.gpuDevice)
    ? info.gpuDevice.filter((d) => d && typeof d === 'object')
    : [];

  // Score candidate GPU devices to prefer active discrete GPUs (e.g., AMD Radeon RX 7600 over iGPU)
  let selected = null;
  let bestScore = -1;
  for (const dev of devices) {
    const desc = String(dev.description || dev.deviceString || '').trim();
    const vendor = detectVendorFromDevice(dev, glRenderer);
    let score = 0;
    if (dev.active) score += 40;
    if (isDiscreteGpuName(vendor, desc)) score += 30;
    if (vendor !== 'unknown') score += 10;
    if (desc) score += 5;
    if (score > bestScore) {
      bestScore = score;
      selected = dev;
    }
  }

  const primaryDesc = selected
    ? String(selected.description || selected.deviceString || '').trim()
    : '';
  const renderer = primaryDesc || glRenderer || 'GPU não identificada';
  const vendor = detectVendorFromDevice(selected, `${glRenderer} ${glVendor}`);
  const driverVersion =
    (selected && typeof selected.driverVersion === 'string' && selected.driverVersion.trim()) ||
    (typeof aux.driverVersion === 'string' && aux.driverVersion.trim()) ||
    null;

  const videoEncodeStatus = String(
    features.video_encode || features.videoEncode || 'unknown',
  );
  const videoDecodeStatus = String(
    features.video_decode || features.videoDecode || 'unknown',
  );
  const hardwareEncodeAvailable = isGpuFeatureAccelerated(videoEncodeStatus);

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
    gpuCount: devices.length,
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
 * hardware MFT probe data when the optional native Windows addon is present.
 * Preserves full fallback behavior whenever the native module is absent.
 */
function mergeNativeVideoHardwareTelemetry(gpuTelemetry, nativeProbe) {
  const base = gpuTelemetry && typeof gpuTelemetry === 'object' ? { ...gpuTelemetry } : {};
  if (!nativeProbe || !nativeProbe.nativeModuleLoaded) {
    return {
      ...base,
      vramMb: null,
      d3d11FeatureLevel: null,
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

  const adapters = Array.isArray(nativeProbe.adapters)
    ? nativeProbe.adapters.filter((a) => a && typeof a === 'object' && !a.isSoftware)
    : [];
  adapters.sort(
    (a, b) => Number(b.dedicatedVideoMemoryMb || 0) - Number(a.dedicatedVideoMemoryMb || 0),
  );
  const topAdapter = adapters[0] || null;
  const vramMb =
    topAdapter && Number.isFinite(Number(topAdapter.dedicatedVideoMemoryMb))
      ? Math.round(Number(topAdapter.dedicatedVideoMemoryMb))
      : null;

  const enc = nativeProbe.hardwareEncoders || {};
  const dec = nativeProbe.hardwareDecoders || {};
  const mfH264Enc = Boolean(enc.h264 && enc.h264.available);
  const mfHevcEnc = Boolean(enc.hevc && enc.hevc.available);
  const mfAv1Enc = Boolean(enc.av1 && enc.av1.available);
  const mfVp9Enc = Boolean(enc.vp9 && enc.vp9.available);

  const renderer =
    base.renderer && base.renderer !== 'GPU não identificada'
      ? base.renderer
      : (topAdapter && typeof topAdapter.name === 'string' && topAdapter.name.trim()) ||
        base.renderer ||
        'GPU não identificada';

  const hardwareEncodeAvailable = Boolean(
    base.hardwareEncodeAvailable || mfH264Enc || mfHevcEnc || mfAv1Enc,
  );
  const vendor =
    base.vendor && base.vendor !== 'unknown'
      ? base.vendor
      : detectVendorFromDevice(topAdapter, renderer);

  return {
    ...base,
    vendor,
    renderer,
    hardwareEncodeAvailable,
    hardwareEncoderFamily: getHardwareEncoderFamily(vendor, hardwareEncodeAvailable),
    supportsAv1HardwareHint: Boolean(base.supportsAv1HardwareHint || mfAv1Enc),
    supportsHevcHardwareHint: Boolean(base.supportsHevcHardwareHint || mfHevcEnc),
    vramMb,
    d3d11FeatureLevel: nativeProbe.d3d11FeatureLevel || null,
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
          ...(Array.isArray(enc.h264 && enc.h264.names) ? enc.h264.names : []),
          ...(Array.isArray(enc.hevc && enc.hevc.names) ? enc.hevc.names : []),
          ...(Array.isArray(enc.av1 && enc.av1.names) ? enc.av1.names : []),
        ].slice(0, 6),
      },
      hwDecoders: {
        h264: Boolean(dec.h264 && dec.h264.available),
        hevc: Boolean(dec.hevc && dec.hevc.available),
        av1: Boolean(dec.av1 && dec.av1.available),
        vp9: Boolean(dec.vp9 && dec.vp9.available),
      },
      fallbackReason: null,
    },
  };
}

module.exports = {
  DEFAULT_DESKTOP_PERFORMANCE_CONFIG,
  buildWindowsCaptureFeatureFlags,
  loadDesktopPerformanceConfig,
  mergeNativeVideoHardwareTelemetry,
  parseGpuTelemetry,
  resolveDesktopPerformanceConfigPath,
  sanitizeCaptureEngine,
  sanitizeDesktopPerformanceConfig,
  saveDesktopPerformanceConfig,
  summarizeAppMetrics,
  summarizeDisplays,
};
