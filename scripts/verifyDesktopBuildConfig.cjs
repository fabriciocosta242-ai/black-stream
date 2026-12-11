/**
 * BLACK STREAM — Pre-Packaging Desktop API Configuration Guard
 *
 * Runs strictly before `electron-builder` in Windows Desktop packaging scripts
 * (`dist:win`, `dist:win:dir`, `dist:win:publish`). Ensures `dist/desktop-runtime.json`
 * contains a valid, non-null, public HTTPS `apiBaseUrl` so a packaged Desktop
 * installer can never be shipped disconnected from the production backend.
 *
 * Does NOT affect Web/Site builds (`npm run build` / `npm run build:web`) and
 * NEVER prints `.env` contents, tokens, keys, or secrets.
 */

const fs = require('node:fs');
const path = require('node:path');

const MANIFEST_FILENAME = 'desktop-runtime.json';
const OFFICIAL_PRODUCTION_API_URL = 'https://black-stream.ai.studio';
const DEPRECATED_API_HOSTS = new Set(['black-stream.onrender.com']);

function isDeprecatedApiHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return DEPRECATED_API_HOSTS.has(host);
}

function isDisallowedLocalHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }
  return false;
}

function validateDesktopRuntimeManifest(distDir, io = {}) {
  const existsSync = typeof io.existsSync === 'function' ? io.existsSync : fs.existsSync;
  const readFileSync = typeof io.readFileSync === 'function' ? io.readFileSync : fs.readFileSync;
  const resolvedDist = path.resolve(distDir || path.resolve(__dirname, '..', 'dist'));
  const manifestPath = path.join(resolvedDist, MANIFEST_FILENAME);

  if (!existsSync(manifestPath)) {
    return {
      ok: false,
      apiHost: null,
      code: 'manifest-missing',
      error:
        'Arquivo dist/desktop-runtime.json não encontrado. Execute o build com VITE_BLACK_STREAM_API_URL configurada antes de empacotar o Desktop.',
    };
  }

  let parsed;
  try {
    const raw = readFileSync(manifestPath, 'utf8');
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      apiHost: null,
      code: 'manifest-invalid-json',
      error:
        'Arquivo dist/desktop-runtime.json contém JSON inválido. Gere novamente o build de produção antes de empacotar o Desktop.',
    };
  }

  const rawApiBaseUrl =
    parsed && typeof parsed === 'object' && typeof parsed.apiBaseUrl === 'string'
      ? parsed.apiBaseUrl.trim()
      : '';

  if (!rawApiBaseUrl) {
    return {
      ok: false,
      apiHost: null,
      code: 'api-url-missing',
      error:
        `Empacotamento Desktop bloqueado: dist/desktop-runtime.json está com apiBaseUrl ausente ou nulo. Configure VITE_BLACK_STREAM_API_URL=${OFFICIAL_PRODUCTION_API_URL} (ex.: via .env.production.local ou variáveis do CI) antes de executar dist:win ou dist:win:dir.`,
    };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawApiBaseUrl);
  } catch {
    return {
      ok: false,
      apiHost: null,
      code: 'api-url-invalid',
      error:
        `Empacotamento Desktop bloqueado: apiBaseUrl em dist/desktop-runtime.json não é uma URL válida. Configure VITE_BLACK_STREAM_API_URL=${OFFICIAL_PRODUCTION_API_URL}.`,
    };
  }

  if (parsedUrl.protocol !== 'https:') {
    return {
      ok: false,
      apiHost: parsedUrl.host.toLowerCase(),
      code: 'api-url-not-https',
      error:
        `Empacotamento Desktop bloqueado: apiBaseUrl deve utilizar protocolo HTTPS válido. Configure VITE_BLACK_STREAM_API_URL=${OFFICIAL_PRODUCTION_API_URL}.`,
    };
  }

  if (isDisallowedLocalHostname(parsedUrl.hostname)) {
    return {
      ok: false,
      apiHost: parsedUrl.host.toLowerCase(),
      code: 'api-url-localhost',
      error:
        `Empacotamento Desktop bloqueado: apiBaseUrl não pode apontar para localhost/endereço local em um build empacotado. Configure VITE_BLACK_STREAM_API_URL=${OFFICIAL_PRODUCTION_API_URL}.`,
    };
  }

  if (isDeprecatedApiHostname(parsedUrl.hostname)) {
    return {
      ok: false,
      apiHost: parsedUrl.host.toLowerCase(),
      code: 'api-url-deprecated-render',
      error:
        `Empacotamento Desktop bloqueado: o backend legado Render (${parsedUrl.hostname}) foi descontinuado em produção. Configure VITE_BLACK_STREAM_API_URL=${OFFICIAL_PRODUCTION_API_URL}.`,
    };
  }

  return {
    ok: true,
    apiHost: parsedUrl.host.toLowerCase(),
    code: 'ok',
    error: null,
  };
}

if (require.main === module) {
  const customDist = process.argv[2] ? path.resolve(process.argv[2]) : undefined;
  const result = validateDesktopRuntimeManifest(customDist);
  if (!result.ok) {
    console.error(`[BLACK STREAM Desktop Build Guard] ${result.error}`);
    process.exit(1);
  }
  console.log(
    `[BLACK STREAM Desktop Build Guard] Configuração validada (API host HTTPS: ${result.apiHost}).`,
  );
}

module.exports = {
  DEPRECATED_API_HOSTS,
  MANIFEST_FILENAME,
  OFFICIAL_PRODUCTION_API_URL,
  isDeprecatedApiHostname,
  isDisallowedLocalHostname,
  validateDesktopRuntimeManifest,
};
