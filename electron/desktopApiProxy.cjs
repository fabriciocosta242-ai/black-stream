/**
 * BLACK STREAM — Electron Desktop Authenticated API Proxy & Cookie Jar
 *
 * On packaged Windows Desktop (`blackstream://app`), Chromium's custom-scheme
 * cookie partitioning drops `SameSite=None; Secure; Partitioned` cookies
 * (`bs_auth_bridge`, `bs_guest_stream_session`) on cross-origin renderer fetches.
 *
 * This module runs ONLY inside the Electron main process and:
 *  - Strictly restricts requests to `/api` or `/api/*` on the configured
 *    `apiBaseUrl` origin (prevents SSRF or arbitrary host access).
 *  - Persists session cookies (`bs_auth_bridge`, `bs_guest_stream_session`, etc.)
 *    in an isolated per-origin in-memory cookie jar with strict path matching.
 *  - Standardizes required headers (`Origin: blackstream://app`,
 *    `X-Requested-With: BlackStream`) without weakening backend security.
 *  - Emits safe structured diagnostics (hostname, pathname without query string,
 *    HTTP status, auth/session sync status, active cookie NAMES only) — NEVER
 *    logging passwords, JWTs, cookie values, host secrets, or tokens.
 */

const {
  LOCAL_APP_ORIGIN,
  buildProxyResponseHeaders,
  isDeprecatedApiHost,
} = require('./runtimeConfig.cjs');
const { extractSafeHostname, stripQueryAndHash } = require('./desktopDiagnostics.cjs');

const DEFAULT_IPC_REQUEST_TIMEOUT_MS = 25_000;

const ALLOWED_FORWARD_HEADERS = new Set([
  'accept',
  'authorization',
  'cache-control',
  'content-type',
  'last-event-id',
  'x-blackstream-auth',
  'x-guest-stream-session',
  'x-host-secret',
  'x-requested-with',
]);

function normalizeApiPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  if (trimmed === '/api' || trimmed.startsWith('/api/') || trimmed.startsWith('/api?')) {
    return trimmed;
  }
  return null;
}

function extractSetCookieHeaders(headers) {
  if (!headers) return [];
  if (typeof headers.getSetCookie === 'function') {
    const list = headers.getSetCookie();
    if (Array.isArray(list) && list.length > 0) {
      return list;
    }
  }
  const single = typeof headers.get === 'function' ? headers.get('set-cookie') : null;
  if (!single) return [];
  // Fallback split that preserves Expires=Wed, 01 Jan ... commas
  return single.split(/,(?=\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+=)/g);
}

function parseSetCookieLine(rawLine) {
  if (typeof rawLine !== 'string') return null;
  const parts = rawLine.split(';').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const firstEq = parts[0].indexOf('=');
  if (firstEq <= 0) return null;

  const name = parts[0].slice(0, firstEq).trim();
  const value = parts[0].slice(firstEq + 1).trim();
  if (!name) return null;

  let path = '/';
  let expiresAt = null;
  let expired = false;

  for (let i = 1; i < parts.length; i += 1) {
    const attr = parts[i];
    const eq = attr.indexOf('=');
    const attrName = (eq >= 0 ? attr.slice(0, eq) : attr).trim().toLowerCase();
    const attrVal = eq >= 0 ? attr.slice(eq + 1).trim() : '';

    if (attrName === 'path' && attrVal) {
      path = attrVal;
    } else if (attrName === 'max-age') {
      const secs = Number(attrVal);
      if (Number.isFinite(secs)) {
        if (secs <= 0) {
          expired = true;
        } else {
          expiresAt = Date.now() + secs * 1000;
        }
      }
    } else if (attrName === 'expires' && attrVal) {
      const parsedMs = Date.parse(attrVal);
      if (Number.isFinite(parsedMs)) {
        if (parsedMs <= Date.now()) {
          expired = true;
        } else {
          expiresAt = parsedMs;
        }
      }
    }
  }

  return { name, value, path, expiresAt, expired };
}

function matchesCookiePath(cookiePath, requestPathname) {
  const normalizedCookiePath =
    typeof cookiePath === 'string' && cookiePath.startsWith('/') ? cookiePath : '/';
  if (normalizedCookiePath === '/') return true;
  const targetPath =
    typeof requestPathname === 'string' && requestPathname.startsWith('/')
      ? requestPathname
      : '/';
  if (targetPath === normalizedCookiePath) return true;
  const prefix = normalizedCookiePath.endsWith('/')
    ? normalizedCookiePath
    : `${normalizedCookiePath}/`;
  return targetPath.startsWith(prefix);
}

function createDesktopCookieJar() {
  // Map<origin, Map<cookieName, { name, value, path, expiresAt }>>
  const jar = new Map();

  function ingestResponseHeaders(origin, headers) {
    const receivedNames = [];
    if (!origin) return receivedNames;
    const rawCookies = extractSetCookieHeaders(headers);
    if (rawCookies.length === 0) return receivedNames;

    let originMap = jar.get(origin);
    if (!originMap) {
      originMap = new Map();
      jar.set(origin, originMap);
    }

    for (const line of rawCookies) {
      const parsed = parseSetCookieLine(line);
      if (!parsed) continue;
      receivedNames.push(parsed.name);
      if (parsed.expired || parsed.value === '') {
        originMap.delete(parsed.name);
      } else {
        originMap.set(parsed.name, {
          name: parsed.name,
          value: parsed.value,
          path: parsed.path || '/',
          expiresAt: parsed.expiresAt,
        });
      }
    }
    return receivedNames;
  }

  function getMatchingEntries(origin, pathname = '/') {
    const originMap = jar.get(origin);
    if (!originMap || originMap.size === 0) return [];
    const now = Date.now();
    const matched = [];
    for (const [name, entry] of originMap.entries()) {
      if (entry.expiresAt && entry.expiresAt <= now) {
        originMap.delete(name);
        continue;
      }
      if (matchesCookiePath(entry.path || '/', pathname)) {
        matched.push(entry);
      }
    }
    return matched;
  }

  function buildCookieHeader(origin, pathname = '/') {
    const matched = getMatchingEntries(origin, pathname);
    if (matched.length === 0) return '';
    return matched.map((entry) => `${entry.name}=${entry.value}`).join('; ');
  }

  function getCookieNames(origin, pathname = '/') {
    if (!origin) {
      const allNames = new Set();
      for (const originKey of jar.keys()) {
        for (const entry of getMatchingEntries(originKey, pathname)) {
          allNames.add(entry.name);
        }
      }
      return Array.from(allNames);
    }
    return getMatchingEntries(origin, pathname).map((entry) => entry.name);
  }

  function clear(origin) {
    if (origin) {
      jar.delete(origin);
    } else {
      jar.clear();
    }
  }

  function snapshot(origin) {
    const originMap = jar.get(origin);
    if (!originMap) return {};
    const out = {};
    for (const [name, entry] of originMap.entries()) {
      out[name] = entry.value;
    }
    return out;
  }

  return {
    ingestResponseHeaders,
    buildCookieHeader,
    getCookieNames,
    clear,
    snapshot,
  };
}

function extractSafeErrorCodeFromBody(status, bodyText) {
  if (status >= 200 && status < 400) return null;
  if (typeof bodyText === 'string' && bodyText.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(bodyText);
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.code === 'string' && parsed.code.trim()) {
          return parsed.code.trim().slice(0, 64);
        }
        if (parsed.standaloneDesktop === true) {
          return 'desktop-api-unconfigured';
        }
      }
    } catch {
      // Ignore malformed JSON body
    }
  }
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not-found';
  if (status === 500) return 'internal-server-error';
  if (status === 502) return 'bad-gateway';
  if (status === 503) return 'service-unavailable';
  if (status === 504) return 'gateway-timeout';
  return `http-${status}`;
}

function createDesktopApiProxy(options = {}) {
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : fetch;
  const onDiagnostic =
    typeof options.onDiagnostic === 'function' ? options.onDiagnostic : () => {};
  const requestTimeoutMs =
    typeof options.requestTimeoutMs === 'number' && options.requestTimeoutMs > 0
      ? options.requestTimeoutMs
      : DEFAULT_IPC_REQUEST_TIMEOUT_MS;
  const cookieJar = createDesktopCookieJar();

  function resolveTarget(apiBaseUrl, apiPath) {
    if (typeof apiBaseUrl !== 'string' || !apiBaseUrl.trim()) {
      return null;
    }
    if (isDeprecatedApiHost(apiBaseUrl)) {
      return null;
    }
    const normalizedPath = normalizeApiPath(apiPath);
    if (!normalizedPath) return null;
    try {
      const baseParsed = new URL(apiBaseUrl.trim());
      if (baseParsed.protocol !== 'http:' && baseParsed.protocol !== 'https:') {
        return null;
      }
      const cleanBasePath = baseParsed.pathname.replace(/\/+$/, '');
      const targetUrl = `${baseParsed.origin}${cleanBasePath}${normalizedPath}`;
      const targetParsed = new URL(targetUrl);
      // Verify target did not escape the configured backend origin
      if (targetParsed.origin !== baseParsed.origin) {
        return null;
      }
      return {
        origin: baseParsed.origin,
        host: baseParsed.host.toLowerCase(),
        pathname: targetParsed.pathname,
        url: targetParsed.toString(),
      };
    } catch {
      return null;
    }
  }

  function buildForwardHeaders(rawHeaders, target) {
    const out = new Headers();
    if (rawHeaders && typeof rawHeaders.entries === 'function') {
      for (const [key, value] of rawHeaders.entries()) {
        const lower = String(key).toLowerCase();
        if (!ALLOWED_FORWARD_HEADERS.has(lower)) continue;
        if (typeof value === 'string' && value.length > 0) {
          out.set(key, value);
        }
      }
    } else if (rawHeaders && typeof rawHeaders === 'object') {
      for (const [key, value] of Object.entries(rawHeaders)) {
        const lower = String(key).toLowerCase();
        if (!ALLOWED_FORWARD_HEADERS.has(lower)) continue;
        if (typeof value === 'string' && value.length > 0) {
          out.set(key, value);
        }
      }
    }

    out.set('origin', LOCAL_APP_ORIGIN);
    // Standardize CSRF header to match backend expectation without weakening checks
    if (!out.has('x-requested-with')) {
      out.set('x-requested-with', 'BlackStream');
    }

    const cookieNamesSent = cookieJar.getCookieNames(target.origin, target.pathname);
    const cookieHeader = cookieJar.buildCookieHeader(target.origin, target.pathname);
    if (cookieHeader) {
      out.set('cookie', cookieHeader);
    }

    return {
      headers: out,
      meta: {
        hasAuthHeader: Boolean(out.has('authorization') || out.has('x-blackstream-auth')),
        hasHostSecretHeader: Boolean(out.has('x-host-secret')),
        hasGuestSessionHeader: Boolean(out.has('x-guest-stream-session')),
        cookieNamesSent,
      },
    };
  }

  function shouldClearJarAfterResponse(method, pathname) {
    if (method === 'DELETE' && pathname.endsWith('/api/auth/session-sync')) {
      return true;
    }
    if (
      method === 'POST' &&
      (pathname.endsWith('/api/auth/logout') ||
        pathname.endsWith('/api/auth/sessions/revoke-current'))
    ) {
      return true;
    }
    return false;
  }

  /**
   * Executes a JSON/text API request on behalf of the Electron renderer
   * and returns a serializable IPC payload.
   */
  async function invokeApiFetch(apiBaseUrl, payload = {}) {
    const startedAt = Date.now();
    const method = String(payload.method || 'GET').toUpperCase();
    const safePath = stripQueryAndHash(typeof payload.path === 'string' ? payload.path : '');
    const target = resolveTarget(apiBaseUrl, payload.path);
    if (!target) {
      const isDeprecatedRender = isDeprecatedApiHost(apiBaseUrl);
      const rejectCode = isDeprecatedRender
        ? 'desktop-api-deprecated-render'
        : 'desktop-api-unconfigured';
      onDiagnostic('api-proxy', 'request-rejected', {
        apiHost: extractSafeHostname(apiBaseUrl),
        method,
        pathname: safePath || '(invalid)',
        status: 503,
        ok: false,
        durationMs: Math.max(0, Date.now() - startedAt),
        authErrorCode: rejectCode,
      });
      return {
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
        headers: [['content-type', 'application/json; charset=utf-8']],
        bodyText: JSON.stringify({
          error: isDeprecatedRender
            ? 'O backend legado Render foi descontinuado. Utilize https://black-stream.ai.studio.'
            : 'Backend HTTP não configurado ou caminho de API inválido no Desktop.',
          code: rejectCode,
          standaloneDesktop: !isDeprecatedRender,
        }),
      };
    }

    const allowedMethods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
    if (!allowedMethods.has(method)) {
      return {
        ok: false,
        status: 405,
        statusText: 'Method Not Allowed',
        headers: [['content-type', 'application/json; charset=utf-8']],
        bodyText: JSON.stringify({ error: 'Método HTTP não permitido.' }),
      };
    }

    const { headers, meta } = buildForwardHeaders(payload.headers, target);
    const hasBody = method !== 'GET' && method !== 'HEAD' && typeof payload.body === 'string';
    const timeoutController = new AbortController();
    let timedOut = false;
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      try {
        timeoutController.abort();
      } catch {
        // ignore abort error
      }
    }, requestTimeoutMs);

    try {
      const upstream = await fetchImpl(target.url, {
        method,
        headers,
        body: hasBody ? payload.body : undefined,
        redirect: 'manual',
        signal: timeoutController.signal,
      });

      if (upstream.status >= 300 && upstream.status < 400) {
        onDiagnostic('api-proxy', 'request-redirect-blocked', {
          apiHost: target.host,
          method,
          pathname: target.pathname,
          status: upstream.status,
          ok: false,
          durationMs: Math.max(0, Date.now() - startedAt),
          authErrorCode: 'unexpected-redirect',
        });
        return {
          ok: false,
          status: 502,
          statusText: 'Bad Gateway',
          headers: [['content-type', 'application/json; charset=utf-8']],
          bodyText: JSON.stringify({
            error: 'Redirecionamento inesperado bloqueado ao acessar o backend do BLACK STREAM.',
            code: 'desktop-api-unexpected-redirect',
          }),
        };
      }

      const cookieNamesReceived = cookieJar.ingestResponseHeaders(
        target.origin,
        upstream.headers,
      );

      if (shouldClearJarAfterResponse(method, target.pathname)) {
        cookieJar.clear(target.origin);
      }

      const bodyText = method === 'HEAD' ? '' : await upstream.text();
      const respHeaders = buildProxyResponseHeaders(upstream.headers);
      // Do not forward Set-Cookie back to blackstream://app renderer; jar owns them cleanly
      respHeaders.delete('set-cookie');

      const authErrorCode = extractSafeErrorCodeFromBody(upstream.status, bodyText);
      onDiagnostic('api-proxy', 'request-completed', {
        apiHost: target.host,
        method,
        pathname: target.pathname,
        status: upstream.status,
        ok: Boolean(upstream.ok),
        durationMs: Math.max(0, Date.now() - startedAt),
        hasAuthHeader: meta.hasAuthHeader,
        hasHostSecretHeader: meta.hasHostSecretHeader,
        hasGuestSessionHeader: meta.hasGuestSessionHeader,
        cookieNamesSent: meta.cookieNamesSent,
        cookieNamesReceived,
        authErrorCode,
      });

      return {
        ok: upstream.ok,
        status: upstream.status,
        statusText: upstream.statusText || '',
        headers: Array.from(respHeaders.entries()),
        bodyText,
      };
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const isTimeout = timedOut || (err && err.name === 'AbortError');
      const status = isTimeout ? 504 : 502;
      const errorCode = isTimeout ? 'desktop-api-timeout' : 'desktop-api-network-error';
      onDiagnostic('api-proxy', isTimeout ? 'request-timeout' : 'request-network-error', {
        apiHost: target.host,
        method,
        pathname: target.pathname,
        status,
        ok: false,
        durationMs: Math.max(0, Date.now() - startedAt),
        hasAuthHeader: meta.hasAuthHeader,
        cookieNamesSent: meta.cookieNamesSent,
        authErrorCode: isTimeout ? 'gateway-timeout' : 'network-error',
        networkError: errorMessage,
      });
      return {
        ok: false,
        status,
        statusText: isTimeout ? 'Gateway Timeout' : 'Bad Gateway',
        headers: [['content-type', 'application/json; charset=utf-8']],
        bodyText: JSON.stringify({
          error: isTimeout
            ? 'Tempo limite excedido ao conectar ao backend do BLACK STREAM.'
            : 'Falha ao conectar ao backend remoto do BLACK STREAM.',
          code: errorCode,
          detail: errorMessage,
        }),
      };
    } finally {
      clearTimeout(timeoutTimer);
    }
  }

  /**
   * Streams an `/api/*` request through `protocol.handle('blackstream')`
   * (essential for SSE `/api/streams/events` with Desktop cookies).
   */
  async function handleProtocolApiRequest(apiBaseUrl, request, parsedUrl) {
    const startedAt = Date.now();
    const apiPath = `${parsedUrl.pathname}${parsedUrl.search}`;
    const target = resolveTarget(apiBaseUrl, apiPath);
    if (!target) {
      const isDeprecatedRender = isDeprecatedApiHost(apiBaseUrl);
      const rejectCode = isDeprecatedRender
        ? 'desktop-api-deprecated-render'
        : 'desktop-api-unconfigured';
      onDiagnostic('api-protocol', 'request-rejected', {
        apiHost: extractSafeHostname(apiBaseUrl),
        method: request.method || 'GET',
        pathname: stripQueryAndHash(parsedUrl.pathname),
        status: 503,
        ok: false,
        durationMs: Math.max(0, Date.now() - startedAt),
        authErrorCode: rejectCode,
      });
      return new Response(
        JSON.stringify({
          error: isDeprecatedRender
            ? 'O backend legado Render foi descontinuado. Utilize https://black-stream.ai.studio.'
            : 'Backend HTTP não configurado no modo desktop local.',
          code: rejectCode,
          standaloneDesktop: !isDeprecatedRender,
        }),
        {
          status: 503,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
      );
    }

    const { headers: forwardedHeaders, meta } = buildForwardHeaders(
      request.headers,
      target,
    );

    try {
      const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
      const bodyBuffer = hasBody ? Buffer.from(await request.arrayBuffer()) : undefined;
      const upstream = await fetchImpl(target.url, {
        method: request.method,
        headers: forwardedHeaders,
        body: bodyBuffer,
        redirect: 'manual',
        signal: request.signal,
      });

      if (upstream.status >= 300 && upstream.status < 400) {
        onDiagnostic('api-protocol', 'request-redirect-blocked', {
          apiHost: target.host,
          method: String(request.method || 'GET').toUpperCase(),
          pathname: target.pathname,
          status: upstream.status,
          ok: false,
          durationMs: Math.max(0, Date.now() - startedAt),
          authErrorCode: 'unexpected-redirect',
        });
        return new Response(
          JSON.stringify({
            error: 'Redirecionamento inesperado bloqueado ao abrir conexão com o backend.',
            code: 'desktop-api-unexpected-redirect',
          }),
          {
            status: 502,
            headers: { 'content-type': 'application/json; charset=utf-8' },
          },
        );
      }

      const cookieNamesReceived = cookieJar.ingestResponseHeaders(
        target.origin,
        upstream.headers,
      );

      if (shouldClearJarAfterResponse(String(request.method || 'GET').toUpperCase(), target.pathname)) {
        cookieJar.clear(target.origin);
      }

      const respHeaders = buildProxyResponseHeaders(upstream.headers);
      respHeaders.delete('set-cookie');
      const isSse = (upstream.headers.get('content-type') || '')
        .toLowerCase()
        .includes('text/event-stream');
      if (isSse) {
        respHeaders.set('cache-control', 'no-cache, no-transform');
      }

      onDiagnostic('api-protocol', 'request-completed', {
        apiHost: target.host,
        method: String(request.method || 'GET').toUpperCase(),
        pathname: target.pathname,
        status: upstream.status,
        ok: Boolean(upstream.ok),
        isSse,
        durationMs: Math.max(0, Date.now() - startedAt),
        hasAuthHeader: meta.hasAuthHeader,
        cookieNamesSent: meta.cookieNamesSent,
        cookieNamesReceived,
        authErrorCode: upstream.ok ? null : extractSafeErrorCodeFromBody(upstream.status, ''),
      });

      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: respHeaders,
      });
    } catch (err) {
      const isAborted =
        Boolean(request.signal && request.signal.aborted) ||
        Boolean(err && err.name === 'AbortError');
      if (isAborted) {
        onDiagnostic('api-protocol', 'request-aborted', {
          apiHost: target.host,
          method: String(request.method || 'GET').toUpperCase(),
          pathname: target.pathname,
          status: 499,
          ok: false,
          durationMs: Math.max(0, Date.now() - startedAt),
          authErrorCode: 'aborted',
        });
        return new Response(null, { status: 499, statusText: 'Client Closed Request' });
      }
      const errorMessage = err instanceof Error ? err.message : String(err);
      onDiagnostic('api-protocol', 'request-network-error', {
        apiHost: target.host,
        method: String(request.method || 'GET').toUpperCase(),
        pathname: target.pathname,
        status: 502,
        ok: false,
        durationMs: Math.max(0, Date.now() - startedAt),
        hasAuthHeader: meta.hasAuthHeader,
        cookieNamesSent: meta.cookieNamesSent,
        authErrorCode: 'network-error',
        networkError: errorMessage,
      });
      return new Response(
        JSON.stringify({
          error: 'Falha ao conectar ao backend remoto do BLACK STREAM.',
          code: 'desktop-api-network-error',
          detail: errorMessage,
        }),
        {
          status: 502,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
      );
    }
  }

  function getActiveCookieNames(apiBaseUrl) {
    if (typeof apiBaseUrl === 'string' && apiBaseUrl.trim()) {
      try {
        const origin = new URL(apiBaseUrl.trim()).origin;
        return cookieJar.getCookieNames(origin, '/api');
      } catch {
        return [];
      }
    }
    return cookieJar.getCookieNames(null, '/api');
  }

  return {
    cookieJar,
    getActiveCookieNames,
    invokeApiFetch,
    handleProtocolApiRequest,
    resolveTarget,
  };
}

module.exports = {
  createDesktopApiProxy,
  createDesktopCookieJar,
  extractSafeErrorCodeFromBody,
  extractSetCookieHeaders,
  matchesCookiePath,
  normalizeApiPath,
  parseSetCookieLine,
};
