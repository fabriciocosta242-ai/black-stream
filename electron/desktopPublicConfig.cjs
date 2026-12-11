/**
 * BLACK STREAM — Electron Desktop Public Runtime Config Bootstrap
 *
 * Runs EXCLUSIVELY inside the Electron main process for packaged Desktop
 * (`blackstream://app/`). Ensures the Desktop renderer always receives valid
 * public Supabase configuration (`supabaseUrl`, `supabasePublishableKey`) and
 * official `apiBaseUrl` (`https://black-stream.ai.studio`) even when a Windows
 * installer was built without local `VITE_SUPABASE_*` env files.
 *
 * SECURITY:
 *  - Accepts ONLY public client-safe Supabase project URLs (`https://*.supabase.co`
 *    or `https://*.supabase.in`, root origin only) and public publishable/anon keys.
 *  - Explicitly rejects server-only secret keys (`sb_secret_*` or JWTs whose
 *    payload declares `role: "service_role"`).
 *  - Fetches strictly from the configured official HTTPS `apiBaseUrl` root
 *    (blocks HTTP, deprecated Render hosts, and cross-origin redirects).
 *  - Never logs keys, JWTs, or secret material in diagnostics.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  OFFICIAL_PRODUCTION_API_URL,
  isDeprecatedApiHost,
  parseOptionalApiBaseUrl,
} = require('./runtimeConfig.cjs');
const { extractSafeHostname } = require('./desktopDiagnostics.cjs');

const DESKTOP_PUBLIC_CONFIG_FILENAME = 'desktop-public-config.json';
const DEFAULT_BOOTSTRAP_TIMEOUT_MS = 4500;
const MAX_REMOTE_HTML_BYTES = 512 * 1024;

function validatePublicSupabaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /\s|["'`<>]/.test(trimmed)) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'supabase.com' ||
    host.endsWith('.supabase.com') ||
    (!host.endsWith('.supabase.co') && !host.endsWith('.supabase.in'))
  ) {
    return null;
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath && cleanPath !== '') {
    return null;
  }
  return parsed.origin;
}

function isDisallowedSecretSupabaseKey(rawKey) {
  const key = String(rawKey || '').trim();
  if (!key) return true;
  if (/^sb_secret_/i.test(key)) return true;
  const parts = key.split('.');
  if (parts.length === 3 && parts[1]) {
    try {
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
      const role = typeof payload?.role === 'string' ? payload.role.trim().toLowerCase() : '';
      if (role && role !== 'anon' && role !== 'authenticated') {
        return true;
      }
    } catch {
      // Non-JWT publishable keys (sb_publishable_*) are allowed below
    }
  }
  return false;
}

function validatePublicSupabaseKey(rawKey) {
  if (typeof rawKey !== 'string') return null;
  const trimmed = rawKey.trim();
  if (trimmed.length < 16 || trimmed.length > 512) return null;
  if (/\s|["'`<>]/.test(trimmed)) return null;
  if (isDisallowedSecretSupabaseKey(trimmed)) return null;
  return trimmed;
}

function sanitizePublicSupabaseConfig(candidate) {
  if (!candidate || typeof candidate !== 'object') return null;
  const supabaseUrl = validatePublicSupabaseUrl(candidate.supabaseUrl);
  const supabasePublishableKey = validatePublicSupabaseKey(
    candidate.supabasePublishableKey || candidate.supabaseAnonKey || '',
  );
  if (!supabaseUrl || !supabasePublishableKey) return null;
  return {
    supabaseUrl,
    supabasePublishableKey,
  };
}

/**
 * Extracts validated public Supabase config from the `<script>` tag emitted by
 * `https://black-stream.ai.studio/` (`window.__BLACK_STREAM_PUBLIC_CONFIG__={...};`).
 */
function extractPublicConfigFromHtml(html) {
  if (typeof html !== 'string' || !html) return null;
  const bounded = html.length > MAX_REMOTE_HTML_BYTES ? html.slice(0, MAX_REMOTE_HTML_BYTES) : html;
  const marker = 'window.__BLACK_STREAM_PUBLIC_CONFIG__=';
  const markerIdx = bounded.indexOf(marker);
  if (markerIdx === -1) return null;

  const startIdx = bounded.indexOf('{', markerIdx + marker.length);
  if (startIdx === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  let endIdx = -1;
  for (let i = startIdx; i < bounded.length; i += 1) {
    const ch = bounded[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }

  if (endIdx === -1) return null;
  try {
    const rawJson = bounded.slice(startIdx, endIdx + 1);
    const parsed = JSON.parse(rawJson);
    return sanitizePublicSupabaseConfig(parsed);
  } catch {
    return null;
  }
}

/**
 * Safely injects `window.__BLACK_STREAM_PUBLIC_CONFIG__` into `dist/index.html`
 * served over `blackstream://app/`, matching server.ts's XSS-safe serialization.
 */
function injectDesktopPublicConfigIntoHtml(html, publicConfig) {
  if (typeof html !== 'string' || !html) return html;
  const payload = {};
  const validApiBase = parseOptionalApiBaseUrl(publicConfig?.apiBaseUrl || '');
  if (validApiBase) {
    payload.apiBaseUrl = validApiBase;
  }
  const validSupabase = sanitizePublicSupabaseConfig(publicConfig);
  if (validSupabase) {
    payload.supabaseUrl = validSupabase.supabaseUrl;
    payload.supabasePublishableKey = validSupabase.supabasePublishableKey;
  }
  if (Object.keys(payload).length === 0) {
    return html;
  }

  const serialized = JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  const scriptTag = `<script>window.__BLACK_STREAM_PUBLIC_CONFIG__=${serialized};</script>`;

  const existingPattern =
    /<script>\s*window\.__BLACK_STREAM_PUBLIC_CONFIG__\s*=[\s\S]*?<\/script>/i;
  if (existingPattern.test(html)) {
    return html.replace(existingPattern, () => scriptTag);
  }
  if (html.includes('</head>')) {
    return html.replace('</head>', () => `    ${scriptTag}\n  </head>`);
  }
  return `${scriptTag}\n${html}`;
}

function resolveEnvPublicSupabaseConfig(env = process.env) {
  if (!env || typeof env !== 'object') return null;
  return sanitizePublicSupabaseConfig({
    supabaseUrl: env.VITE_SUPABASE_URL || env.SUPABASE_URL || '',
    supabasePublishableKey:
      env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      env.SUPABASE_PUBLISHABLE_KEY ||
      env.VITE_SUPABASE_ANON_KEY ||
      env.SUPABASE_ANON_KEY ||
      '',
  });
}

function createDesktopPublicConfigController(options = {}) {
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : fetch;
  const env = options.env && typeof options.env === 'object' ? options.env : process.env;
  const onDiagnostic =
    typeof options.onDiagnostic === 'function' ? options.onDiagnostic : () => {};
  const io = options.io && typeof options.io === 'object' ? options.io : {};
  const fsExistsSync = typeof io.existsSync === 'function' ? io.existsSync : fs.existsSync;
  const fsReadFileSync =
    typeof io.readFileSync === 'function' ? io.readFileSync : fs.readFileSync;
  const fsMkdirSync = typeof io.mkdirSync === 'function' ? io.mkdirSync : fs.mkdirSync;
  const fsWriteFileSync =
    typeof io.writeFileSync === 'function' ? io.writeFileSync : fs.writeFileSync;

  let apiBaseUrl =
    parseOptionalApiBaseUrl(options.apiBaseUrl || '') ||
    (options.allowDefaultProductionFallback ? OFFICIAL_PRODUCTION_API_URL : null);
  let cacheFilePath =
    typeof options.cacheFilePath === 'string' && options.cacheFilePath.trim()
      ? options.cacheFilePath.trim()
      : null;

  let currentSupabase = resolveEnvPublicSupabaseConfig(env);
  let source = currentSupabase ? 'env' : 'none';
  let inFlightBootstrap = null;

  function getApiOrigin() {
    if (!apiBaseUrl) return null;
    try {
      return new URL(apiBaseUrl).origin;
    } catch {
      return null;
    }
  }

  function setCacheFilePath(filePath) {
    if (typeof filePath === 'string' && filePath.trim()) {
      cacheFilePath = filePath.trim();
    }
  }

  function setApiBaseUrl(nextApiBaseUrl) {
    const parsed = parseOptionalApiBaseUrl(nextApiBaseUrl || '');
    if (parsed) {
      apiBaseUrl = parsed;
    }
  }

  function loadFromCache() {
    if (currentSupabase && source === 'env') {
      return currentSupabase;
    }
    if (!cacheFilePath) return currentSupabase;
    const expectedOrigin = getApiOrigin();
    try {
      if (!fsExistsSync(cacheFilePath)) return currentSupabase;
      const raw = fsReadFileSync(cacheFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return currentSupabase;
      if (
        expectedOrigin &&
        typeof parsed.apiOrigin === 'string' &&
        parsed.apiOrigin &&
        parsed.apiOrigin !== expectedOrigin
      ) {
        return currentSupabase;
      }
      const sanitized = sanitizePublicSupabaseConfig(parsed);
      if (sanitized) {
        currentSupabase = sanitized;
        source = 'cache';
        onDiagnostic('supabase-config', 'loaded-from-cache', {
          apiHost: extractSafeHostname(apiBaseUrl),
          supabaseHost: extractSafeHostname(sanitized.supabaseUrl),
          supabaseConfigured: true,
        });
      }
    } catch {
      // Ignore corrupt/unreadable cache; remote bootstrap will recover
    }
    return currentSupabase;
  }

  function saveToCache(config) {
    if (!cacheFilePath || !config) return false;
    const expectedOrigin = getApiOrigin();
    try {
      const dir = path.dirname(cacheFilePath);
      fsMkdirSync(dir, { recursive: true });
      const payload = {
        apiOrigin: expectedOrigin,
        supabaseUrl: config.supabaseUrl,
        supabasePublishableKey: config.supabasePublishableKey,
        updatedAt: Date.now(),
      };
      fsWriteFileSync(cacheFilePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      return true;
    } catch {
      return false;
    }
  }

  async function fetchRemotePublicConfig(timeoutMs = DEFAULT_BOOTSTRAP_TIMEOUT_MS) {
    if (!apiBaseUrl || isDeprecatedApiHost(apiBaseUrl)) {
      return null;
    }
    let targetUrl;
    try {
      const parsed = new URL(apiBaseUrl);
      // Only allow HTTPS (or explicit localhost in automated tests)
      const host = parsed.hostname.toLowerCase();
      const isLocalTest = host === '127.0.0.1' || host === 'localhost';
      if (parsed.protocol !== 'https:' && !isLocalTest) {
        return null;
      }
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      targetUrl = `${parsed.origin}${cleanPath}/`;
    } catch {
      return null;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      try {
        controller.abort();
      } catch {
        // ignore
      }
    }, Math.max(500, timeoutMs));
    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    try {
      const res = await fetchImpl(targetUrl, {
        method: 'GET',
        headers: {
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
          'Cache-Control': 'no-cache',
          'X-Requested-With': 'BlackStream',
        },
        redirect: 'manual',
        signal: controller.signal,
      });
      if (!res.ok) {
        onDiagnostic('supabase-config', 'remote-fetch-failed', {
          apiHost: extractSafeHostname(apiBaseUrl),
          status: res.status,
        });
        return null;
      }
      const html = await res.text();
      const extracted = extractPublicConfigFromHtml(html);
      if (!extracted) {
        onDiagnostic('supabase-config', 'remote-config-missing', {
          apiHost: extractSafeHostname(apiBaseUrl),
          status: res.status,
        });
        return null;
      }
      currentSupabase = extracted;
      source = 'remote';
      saveToCache(extracted);
      onDiagnostic('supabase-config', 'loaded-from-remote', {
        apiHost: extractSafeHostname(apiBaseUrl),
        supabaseHost: extractSafeHostname(extracted.supabaseUrl),
        supabaseConfigured: true,
      });
      return extracted;
    } catch (err) {
      onDiagnostic('supabase-config', 'remote-fetch-error', {
        apiHost: extractSafeHostname(apiBaseUrl),
        error: err instanceof Error ? err.message : 'network-error',
      });
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function getPublicConfig() {
    return {
      apiBaseUrl: apiBaseUrl || null,
      supabaseUrl: currentSupabase ? currentSupabase.supabaseUrl : '',
      supabasePublishableKey: currentSupabase ? currentSupabase.supabasePublishableKey : '',
      supabaseConfigured: Boolean(currentSupabase),
      source,
    };
  }

  async function ensureLoaded(opts = {}) {
    const forceRefresh = Boolean(opts.forceRefresh);
    const timeoutMs =
      typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0
        ? opts.timeoutMs
        : DEFAULT_BOOTSTRAP_TIMEOUT_MS;

    if (!forceRefresh && currentSupabase) {
      return getPublicConfig();
    }
    if (!forceRefresh && !currentSupabase) {
      loadFromCache();
      if (currentSupabase) {
        return getPublicConfig();
      }
    }
    if (source === 'env' && currentSupabase && !forceRefresh) {
      return getPublicConfig();
    }

    if (inFlightBootstrap) {
      await inFlightBootstrap;
      return getPublicConfig();
    }

    inFlightBootstrap = fetchRemotePublicConfig(timeoutMs).finally(() => {
      inFlightBootstrap = null;
    });
    await inFlightBootstrap;
    return getPublicConfig();
  }

  function refreshInBackground(timeoutMs = DEFAULT_BOOTSTRAP_TIMEOUT_MS) {
    if (source === 'env' && currentSupabase) return;
    if (inFlightBootstrap) return;
    inFlightBootstrap = fetchRemotePublicConfig(timeoutMs).finally(() => {
      inFlightBootstrap = null;
    });
  }

  return {
    ensureLoaded,
    getPublicConfig,
    loadFromCache,
    refreshInBackground,
    setApiBaseUrl,
    setCacheFilePath,
  };
}

module.exports = {
  DEFAULT_BOOTSTRAP_TIMEOUT_MS,
  DESKTOP_PUBLIC_CONFIG_FILENAME,
  createDesktopPublicConfigController,
  extractPublicConfigFromHtml,
  injectDesktopPublicConfigIntoHtml,
  isDisallowedSecretSupabaseKey,
  resolveEnvPublicSupabaseConfig,
  sanitizePublicSupabaseConfig,
  validatePublicSupabaseKey,
  validatePublicSupabaseUrl,
};
