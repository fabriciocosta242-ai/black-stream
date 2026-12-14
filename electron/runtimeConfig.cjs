/**
 * BLACK STREAM — Electron Desktop Runtime & Local Production Bundle Resolver
 *
 * Pure CommonJS helpers shared between electron/main.cjs and automated tests.
 * Handles:
 *  - Dev mode (http://localhost:3000) vs packaged local production dist/ loading
 *  - Custom privileged scheme (blackstream://app) with fixed origin & secure context
 *  - Strict path-traversal protection for serving dist/ files (including inside app.asar)
 *  - Optional public backend API base URL parsing (never handles secrets)
 *  - Window icon resolution and safe external/OAuth URL validation
 */
const fs = require('node:fs');
const path = require('node:path');

const APP_NAME = 'BLACK STREAM';
const APP_USER_MODEL_ID = 'com.blackstream.desktop';
const DEFAULT_DEV_URL = 'http://localhost:3000';
const LOCAL_APP_SCHEME = 'blackstream';
const LOCAL_APP_HOST = 'app';
const LOCAL_APP_ORIGIN = `${LOCAL_APP_SCHEME}://${LOCAL_APP_HOST}`;
const LOCAL_APP_URL = `${LOCAL_APP_ORIGIN}/`;
const DESKTOP_RUNTIME_MANIFEST_FILENAME = 'desktop-runtime.json';
const OFFICIAL_PRODUCTION_API_URL = 'https://black-stream.ai.studio';
const DEPRECATED_API_HOSTS = new Set(['black-stream.onrender.com']);

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
});

function parseHttpUrl(rawValue) {
  if (typeof rawValue !== 'string') return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isDeprecatedApiHost(rawValue) {
  const parsed = parseHttpUrl(rawValue);
  if (!parsed) return false;
  return DEPRECATED_API_HOSTS.has(parsed.hostname.toLowerCase());
}

function parseOptionalApiBaseUrl(rawValue, options = {}) {
  const parsed = parseHttpUrl(rawValue);
  if (!parsed) return null;
  if (!options.allowDeprecated && DEPRECATED_API_HOSTS.has(parsed.hostname.toLowerCase())) {
    return null;
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

function readBundledDesktopManifest(distDir, io = {}) {
  const readFileSync =
    typeof io.readFileSync === 'function' ? io.readFileSync : fs.readFileSync;
  const manifestPath = path.join(path.resolve(distDir), DESKTOP_RUNTIME_MANIFEST_FILENAME);
  try {
    const raw = readFileSync(manifestPath, 'utf8');
    if (typeof raw !== 'string' || !raw.trim()) return { apiBaseUrl: null, updateFeedUrl: null };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { apiBaseUrl: null, updateFeedUrl: null };
    const rawUpdateUrl = typeof parsed.updateFeedUrl === 'string' ? parsed.updateFeedUrl.trim() : '';
    const parsedUpdate = parseHttpUrl(rawUpdateUrl);
    const updateFeedUrl =
      parsedUpdate && parsedUpdate.protocol === 'https:'
        ? parsedUpdate.origin + parsedUpdate.pathname.replace(/\/+$/, '')
        : null;
    return {
      apiBaseUrl: parseOptionalApiBaseUrl(parsed.apiBaseUrl),
      updateFeedUrl,
    };
  } catch {
    return { apiBaseUrl: null, updateFeedUrl: null };
  }
}

function readBundledDesktopApiBaseUrl(distDir, io = {}) {
  return readBundledDesktopManifest(distDir, io).apiBaseUrl;
}

/**
 * Resolves how Electron should load BLACK STREAM:
 * 1. Explicit BLACK_STREAM_DESKTOP_URL (http/https) -> remote/custom dev URL.
 * 2. Packaged app (app.isPackaged === true) OR BLACK_STREAM_USE_LOCAL_DIST=1 -> local dist/ via blackstream://app/.
 *    In packaged mode, apiBaseUrl resolves with priority:
 *      env (BLACK_STREAM_API_URL / VITE_BLACK_STREAM_API_URL)
 *      -> dist/desktop-runtime.json
 *      -> OFFICIAL_PRODUCTION_API_URL (https://black-stream.ai.studio).
 *    Legacy Render URLs (black-stream.onrender.com) are always rejected.
 * 3. Default unpackaged development -> http://localhost:3000.
 */
function resolveDesktopRuntimeConfig(options = {}) {
  const isPackaged = Boolean(options.isPackaged);
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;
  const argv = Array.isArray(options.argv) ? options.argv : [];
  const baseDir =
    typeof options.baseDir === 'string' && options.baseDir
      ? options.baseDir
      : __dirname;
  const distDir =
    typeof options.distDir === 'string' && options.distDir.trim()
      ? path.resolve(options.distDir)
      : path.resolve(baseDir, '..', 'dist');
  const envApiBaseUrl = parseOptionalApiBaseUrl(
    env.BLACK_STREAM_API_URL || env.VITE_BLACK_STREAM_API_URL || '',
  );
  const envUpdateParsed = parseHttpUrl(
    env.BLACK_STREAM_UPDATE_URL || env.VITE_BLACK_STREAM_UPDATE_URL || '',
  );
  const envUpdateFeedUrl =
    envUpdateParsed && envUpdateParsed.protocol === 'https:'
      ? envUpdateParsed.origin + envUpdateParsed.pathname.replace(/\/+$/, '')
      : null;

  const explicitUrl = parseHttpUrl(env.BLACK_STREAM_DESKTOP_URL || '');
  if (explicitUrl) {
    return {
      mode: 'remote-url',
      appUrl: explicitUrl.toString(),
      origin: explicitUrl.origin,
      distDir,
      useLocalProtocol: false,
      apiBaseUrl: envApiBaseUrl,
      updateFeedUrl: envUpdateFeedUrl,
    };
  }

  const forceLocalDist =
    argv.includes('--local-dist') ||
    String(env.BLACK_STREAM_USE_LOCAL_DIST || '').trim() === '1' ||
    String(env.BLACK_STREAM_USE_LOCAL_DIST || '').trim().toLowerCase() === 'true';

  if (isPackaged || forceLocalDist) {
    // Packaged Windows/macOS builds do not have .env.production.local in process.env.
    // Read the public-only build manifest dist/desktop-runtime.json (packaged inside app.asar)
    // whenever no explicit runtime env override is provided, falling back to the official
    // Cloud Run production backend in packaged mode (never legacy Render).
    const bundled = readBundledDesktopManifest(distDir, options.io);
    const packagedFallback =
      isPackaged && !options.disableProductionFallback
        ? OFFICIAL_PRODUCTION_API_URL
        : null;
    return {
      mode: 'local-dist',
      appUrl: LOCAL_APP_URL,
      origin: LOCAL_APP_ORIGIN,
      distDir,
      useLocalProtocol: true,
      apiBaseUrl: envApiBaseUrl || bundled.apiBaseUrl || packagedFallback,
      updateFeedUrl: envUpdateFeedUrl || bundled.updateFeedUrl,
    };
  }

  return {
    mode: 'dev-server',
    appUrl: DEFAULT_DEV_URL,
    origin: DEFAULT_DEV_URL,
    distDir,
    useLocalProtocol: false,
    apiBaseUrl: envApiBaseUrl,
    updateFeedUrl: envUpdateFeedUrl,
  };
}

function buildWindowUrl(baseUrl, queryKey, queryValue) {
  try {
    const url = new URL(baseUrl);
    if (queryKey) {
      url.searchParams.set(queryKey, queryValue);
    }
    return url.toString();
  } catch {
    if (!queryKey) return String(baseUrl || DEFAULT_DEV_URL);
    const sep = String(baseUrl).includes('?') ? '&' : '?';
    return `${baseUrl}${sep}${encodeURIComponent(queryKey)}=${encodeURIComponent(queryValue)}`;
  }
}

function getMimeType(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function isInsideDirectory(rootDir, targetPath) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Safely maps a blackstream://app request pathname to a file inside distDir.
 * Protects against path traversal, handles SPA fallback to dist/index.html,
 * and separates /api/* requests cleanly so they never silently return HTML.
 */
function resolveLocalDistFile(distDir, rawPathname, io = {}) {
  const existsSync = typeof io.existsSync === 'function' ? io.existsSync : fs.existsSync;
  const statSync = typeof io.statSync === 'function' ? io.statSync : fs.statSync;
  const resolvedDist = path.resolve(distDir);

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(String(rawPathname || '/'));
  } catch {
    return { kind: 'invalid', status: 400 };
  }

  if (decodedPath.includes('\0')) {
    return { kind: 'invalid', status: 400 };
  }

  const normalizedPosix = decodedPath.replace(/\\/g, '/');
  if (normalizedPosix === '/api' || normalizedPosix.startsWith('/api/')) {
    return { kind: 'api', pathname: normalizedPosix };
  }

  const trimmed = normalizedPosix.replace(/^\/+/, '');
  const relativeSegments = trimmed ? trimmed.split('/').filter(Boolean) : [];
  if (relativeSegments.some((seg) => seg === '..')) {
    return { kind: 'invalid', status: 403 };
  }

  const candidatePath =
    relativeSegments.length === 0
      ? path.join(resolvedDist, 'index.html')
      : path.resolve(resolvedDist, ...relativeSegments);

  if (!isInsideDirectory(resolvedDist, candidatePath)) {
    return { kind: 'invalid', status: 403 };
  }

  try {
    if (existsSync(candidatePath) && statSync(candidatePath).isFile()) {
      const isHtml = path.extname(candidatePath).toLowerCase() === '.html';
      const isHashedAsset = normalizedPosix.startsWith('/assets/');
      return {
        kind: 'file',
        filePath: candidatePath,
        contentType: getMimeType(candidatePath),
        cacheControl: isHtml
          ? 'no-store'
          : isHashedAsset
            ? 'public, max-age=31536000, immutable'
            : 'public, max-age=3600',
      };
    }
  } catch {
    // Fall through to SPA / not-found handling
  }

  // Only perform SPA fallback for extensionless routes (e.g. /, /live/xyz, /profile)
  const hasFileExtension = path.extname(trimmed) !== '';
  if (!hasFileExtension) {
    const indexPath = path.join(resolvedDist, 'index.html');
    try {
      if (existsSync(indexPath) && statSync(indexPath).isFile()) {
        return {
          kind: 'file',
          filePath: indexPath,
          contentType: MIME_TYPES['.html'],
          cacheControl: 'no-store',
        };
      }
    } catch {
      // missing dist
    }
    return { kind: 'missing-dist', status: 503, expectedIndexPath: indexPath };
  }

  return { kind: 'not-found', status: 404 };
}

function resolveWindowIconPath(baseDir, platform = process.platform, existsSync = fs.existsSync) {
  const assetsDir = path.resolve(baseDir, 'assets');
  const candidates =
    platform === 'win32'
      ? [path.join(assetsDir, 'icon.ico'), path.join(assetsDir, 'icon.png')]
      : [path.join(assetsDir, 'icon.png'), path.join(assetsDir, 'icon.ico')];

  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

/**
 * Resolves the official main BrowserWindow & Windows Taskbar icon (Opção 1: window-icon.ico / .png),
 * falling back to icon.ico / icon.png if absent.
 */
function resolveMainWindowIconPath(baseDir, platform = process.platform, existsSync = fs.existsSync) {
  const assetsDir = path.resolve(baseDir, 'assets');
  const candidates =
    platform === 'win32'
      ? [
          path.join(assetsDir, 'window-icon.ico'),
          path.join(assetsDir, 'window-icon.png'),
          path.join(assetsDir, 'icon.ico'),
          path.join(assetsDir, 'icon.png'),
        ]
      : [
          path.join(assetsDir, 'window-icon.png'),
          path.join(assetsDir, 'window-icon.ico'),
          path.join(assetsDir, 'icon.png'),
          path.join(assetsDir, 'icon.ico'),
        ];

  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

/**
 * Resolves the official Windows System Tray icon (Opção 5 adapted for small DPI sizes: tray-icon.ico / .png),
 * falling back to icon.ico / icon.png if absent.
 */
function resolveTrayIconPath(baseDir, platform = process.platform, existsSync = fs.existsSync) {
  const assetsDir = path.resolve(baseDir, 'assets');
  const candidates =
    platform === 'win32'
      ? [
          path.join(assetsDir, 'tray-icon.ico'),
          path.join(assetsDir, 'tray-icon.png'),
          path.join(assetsDir, 'icon.ico'),
          path.join(assetsDir, 'icon.png'),
        ]
      : [
          path.join(assetsDir, 'tray-icon.png'),
          path.join(assetsDir, 'tray-icon.ico'),
          path.join(assetsDir, 'icon.png'),
          path.join(assetsDir, 'icon.ico'),
        ];

  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

function isSafeExternalUrl(rawUrl) {
  return parseHttpUrl(rawUrl) !== null;
}

function isOAuthProviderUrl(rawUrl) {
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase();
  return (
    host === 'accounts.google.com' ||
    host.endsWith('.supabase.co') ||
    host.endsWith('.supabase.in')
  );
}

function normalizeSchemeOrigin(parsedUrl) {
  if (!parsedUrl) return '';
  if (parsedUrl.origin && parsedUrl.origin !== 'null') {
    return parsedUrl.origin.toLowerCase();
  }
  if (parsedUrl.protocol && parsedUrl.host) {
    return `${parsedUrl.protocol}//${parsedUrl.host}`.toLowerCase();
  }
  return '';
}

function isAllowedNavigationUrl(rawUrl, appOrigin) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    const normalizedAppOrigin = String(appOrigin || '').trim().toLowerCase();
    if (normalizedAppOrigin && normalizeSchemeOrigin(parsed) === normalizedAppOrigin) {
      return true;
    }
    if (isOAuthProviderUrl(rawUrl)) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Strictly validates that an external OAuth URL opened in the OS browser is
 * an HTTPS URL belonging to Supabase Auth or Google Accounts.
 */
function isAllowedOAuthExternalUrl(rawUrl) {
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed || parsed.protocol !== 'https:') return false;
  return isOAuthProviderUrl(parsed.toString());
}

/**
 * Extracts validated PKCE callback parameters from a Windows/macOS deep link:
 *   blackstream://app/auth/callback?code=...
 *   blackstream://auth/callback?code=...
 *   blackstream://app/?code=...
 */
function parseDesktopOAuthCallbackUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  let trimmed = rawUrl.trim().replace(/^["']|["']$/g, '').trim();
  if (trimmed.toLowerCase().startsWith('--url=')) {
    trimmed = trimmed.slice('--url='.length).trim().replace(/^["']|["']$/g, '').trim();
  }
  if (!trimmed.toLowerCase().startsWith(`${LOCAL_APP_SCHEME}://`)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol.toLowerCase() !== `${LOCAL_APP_SCHEME}:`) {
      return null;
    }
    const host = parsed.host.toLowerCase();
    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
    const isValidCallbackTarget =
      (host === LOCAL_APP_HOST &&
        (cleanPath === '/auth/callback' || cleanPath === '/')) ||
      (host === 'auth' && cleanPath === '/callback');
    if (!isValidCallbackTarget) {
      return null;
    }
    const hashRaw = parsed.hash ? parsed.hash.replace(/^#/, '') : '';
    const hashParams = new URLSearchParams(hashRaw);
    const code = (parsed.searchParams.get('code') || '').trim();
    const flowId = (parsed.searchParams.get('sb_flow_id') || '').trim();
    const error = (
      parsed.searchParams.get('error') ||
      hashParams.get('error') ||
      ''
    ).trim();
    const errorDescription = (
      parsed.searchParams.get('error_description') ||
      hashParams.get('error_description') ||
      ''
    ).trim();
    if (!code && !error) {
      return null;
    }
    return { code, flowId, error, errorDescription };
  } catch {
    return null;
  }
}

const DESKTOP_OAUTH_FOCUS_URL = `${LOCAL_APP_ORIGIN}/auth/focus`;

/**
 * Validates whether a Windows/macOS deep-link URL is an authorized focus/return
 * link for BLACK STREAM Desktop (e.g. `blackstream://app/auth/focus`).
 */
function isDesktopFocusProtocolUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  let trimmed = rawUrl.trim().replace(/^["']|["']$/g, '').trim();
  if (trimmed.toLowerCase().startsWith('--url=')) {
    trimmed = trimmed.slice('--url='.length).trim().replace(/^["']|["']$/g, '').trim();
  }
  if (!trimmed.toLowerCase().startsWith(`${LOCAL_APP_SCHEME}://`)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol.toLowerCase() !== `${LOCAL_APP_SCHEME}:`) {
      return false;
    }
    const host = parsed.host.toLowerCase();
    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
    if (host === LOCAL_APP_HOST) {
      return (
        cleanPath === '/auth/focus' ||
        cleanPath === '/focus' ||
        cleanPath === '/'
      );
    }
    if (host === 'auth') {
      return cleanPath === '/focus';
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Sanitizes upstream HTTP/SSE response headers for streaming forwarding
 * inside Electron's custom protocol handler without buffering SSE bodies.
 */
function buildProxyResponseHeaders(upstreamHeaders) {
  const out = new Headers();
  if (!upstreamHeaders || typeof upstreamHeaders.entries !== 'function') {
    return out;
  }
  const hopByHop = new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailers',
    'transfer-encoding',
    'upgrade',
    'content-encoding',
    'content-length',
  ]);
  for (const [key, value] of upstreamHeaders.entries()) {
    if (hopByHop.has(key.toLowerCase())) continue;
    out.append(key, value);
  }
  return out;
}

module.exports = {
  APP_NAME,
  APP_USER_MODEL_ID,
  DEFAULT_DEV_URL,
  DEPRECATED_API_HOSTS,
  DESKTOP_OAUTH_FOCUS_URL,
  DESKTOP_RUNTIME_MANIFEST_FILENAME,
  LOCAL_APP_SCHEME,
  LOCAL_APP_HOST,
  LOCAL_APP_ORIGIN,
  LOCAL_APP_URL,
  MIME_TYPES,
  OFFICIAL_PRODUCTION_API_URL,
  buildProxyResponseHeaders,
  buildWindowUrl,
  getMimeType,
  isAllowedNavigationUrl,
  isAllowedOAuthExternalUrl,
  isDeprecatedApiHost,
  isDesktopFocusProtocolUrl,
  isOAuthProviderUrl,
  isSafeExternalUrl,
  parseDesktopOAuthCallbackUrl,
  parseOptionalApiBaseUrl,
  readBundledDesktopApiBaseUrl,
  resolveDesktopRuntimeConfig,
  resolveLocalDistFile,
  resolveMainWindowIconPath,
  resolveTrayIconPath,
  resolveWindowIconPath,
};
