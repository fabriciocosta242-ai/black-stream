
const fs = require('node:fs');
const path = require('node:path');

const BINARY_NAME = 'blackstream_wasapi_loopback.node';

function resolveBinaryPaths() {
  const relativePath = path.join(
    'native',
    'windows-wasapi-loopback',
    'build',
    'Release',
    BINARY_NAME,
  );

  const candidates = [
    path.join(__dirname, 'build', 'Release', BINARY_NAME),
    path.join(__dirname, 'build', 'Debug', BINARY_NAME),
  ];

  if (typeof process.resourcesPath === 'string' && process.resourcesPath) {
    candidates.unshift(
      path.join(
        process.resourcesPath,
        'app.asar.unpacked',
        relativePath,
      ),
      path.join(process.resourcesPath, relativePath),
    );
  }

  const asarPath = path.join(
    __dirname,
    'build',
    'Release',
    BINARY_NAME,
  );

  if (asarPath.includes(`${path.sep}app.asar${path.sep}`)) {
    candidates.push(
      asarPath.replace(
        `${path.sep}app.asar${path.sep}`,
        `${path.sep}app.asar.unpacked${path.sep}`,
      ),
    );
  }

  return [...new Set(candidates)];
}

function loadNativeAddon() {
  if (process.platform !== 'win32') {
    return {
      addon: null,
      binaryPath: null,
      error:
        'A captura de áudio exclusiva por aplicativo (WASAPI Process Loopback) é suportada apenas no Desktop Windows.',
    };
  }

  const candidates = resolveBinaryPaths();
  let lastError = null;

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;

    try {
      const loaded = require(candidate);

      return {
        addon: loaded,
        binaryPath: candidate,
        error: null,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    addon: null,
    binaryPath: null,
    error:
      lastError ||
      'Módulo nativo WASAPI (blackstream_wasapi_loopback.node) não foi encontrado. Verifique a compilação e o empacotamento do módulo.',
  };
}

module.exports = {
  loadNativeAddon,
  resolveBinaryPaths,
};
