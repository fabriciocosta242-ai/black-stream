/**
 * BLACK STREAM Desktop — Safe Optional Loader for Native Windows Video Accel Probe
 *
 * Loads `blackstream_video_accel.node` on Windows when built and falls back cleanly
 * without errors on non-Windows hosts or Windows machines without the optional binary.
 */
const fs = require('node:fs');
const path = require('node:path');

function resolveVideoAddonBinaryPaths() {
  const candidates = [
    path.join(__dirname, 'build', 'Release', 'blackstream_video_accel.node'),
    path.join(__dirname, 'build', 'Debug', 'blackstream_video_accel.node'),
  ];
  if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
    candidates.unshift(
      path.join(
        process.resourcesPath,
        'app.asar.unpacked',
        'native',
        'windows-video-accel',
        'build',
        'Release',
        'blackstream_video_accel.node',
      ),
      path.join(
        process.resourcesPath,
        'native',
        'windows-video-accel',
        'blackstream_video_accel.node',
      ),
    );
  }
  return candidates;
}

function loadNativeVideoAddon(options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32') {
    return {
      addon: null,
      binaryPath: null,
      error:
        'Sonda nativa DXGI/D3D11/MediaFoundation disponível apenas no Desktop Windows.',
    };
  }

  const candidates = Array.isArray(options.candidates)
    ? options.candidates
    : resolveVideoAddonBinaryPaths();
  let lastError = null;
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const loaded = require(candidate);
      return { addon: loaded, binaryPath: candidate, error: null };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    addon: null,
    binaryPath: null,
    error:
      lastError ||
      'Módulo nativo opcional (blackstream_video_accel.node) não compilado — usando telemetria GPU padrão do Electron.',
  };
}

function probeWindowsNativeVideoHardware(options = {}) {
  const loaded = loadNativeVideoAddon(options);
  if (!loaded.addon || typeof loaded.addon.probeHardwareVideoCapabilities !== 'function') {
    return {
      nativeModuleLoaded: false,
      dxgiReady: false,
      d3d11Ready: false,
      d3d11FeatureLevel: null,
      mediaFoundationReady: false,
      adapters: [],
      displays: [],
      hardwareEncoders: null,
      hardwareDecoders: null,
      fallbackReason: loaded.error,
    };
  }

  try {
    const raw = loaded.addon.probeHardwareVideoCapabilities();
    if (!raw || typeof raw !== 'object' || raw.supported !== true) {
      return {
        nativeModuleLoaded: false,
        dxgiReady: false,
        d3d11Ready: false,
        d3d11FeatureLevel: null,
        mediaFoundationReady: false,
        adapters: [],
        displays: [],
        hardwareEncoders: null,
        hardwareDecoders: null,
        fallbackReason:
          (raw && typeof raw.reason === 'string' && raw.reason) ||
          'Sonda nativa DXGI/MediaFoundation indisponível neste sistema.',
      };
    }

    return {
      nativeModuleLoaded: true,
      dxgiReady: Boolean(raw.dxgiReady),
      d3d11Ready: Boolean(raw.d3d11Ready),
      d3d11FeatureLevel:
        typeof raw.d3d11FeatureLevel === 'string' && raw.d3d11FeatureLevel !== 'unknown'
          ? raw.d3d11FeatureLevel
          : null,
      mediaFoundationReady: Boolean(raw.mediaFoundationReady),
      adapters: Array.isArray(raw.adapters) ? raw.adapters : [],
      displays: Array.isArray(raw.displays) ? raw.displays : [],
      hardwareEncoders:
        raw.hardwareEncoders && typeof raw.hardwareEncoders === 'object'
          ? raw.hardwareEncoders
          : null,
      hardwareDecoders:
        raw.hardwareDecoders && typeof raw.hardwareDecoders === 'object'
          ? raw.hardwareDecoders
          : null,
      fallbackReason: null,
    };
  } catch (err) {
    return {
      nativeModuleLoaded: false,
      dxgiReady: false,
      d3d11Ready: false,
      d3d11FeatureLevel: null,
      mediaFoundationReady: false,
      adapters: [],
      displays: [],
      hardwareEncoders: null,
      hardwareDecoders: null,
      fallbackReason: err instanceof Error ? err.message : String(err),
    };
  }
}

module.exports = {
  loadNativeVideoAddon,
  probeWindowsNativeVideoHardware,
  resolveVideoAddonBinaryPaths,
};
