/**
 * BLACK STREAM — Unified Backend API & WebSocket URL Resolver
 *
 * Preserves 100% same-origin relative URLs (`/api/*`, `ws(s)://<host>/api/ws`)
 * for the Web app and local dev server, while allowing the installed Electron
 * desktop app (`blackstream://app/`) to connect cleanly to a hosted HTTPS
 * backend via `VITE_BLACK_STREAM_API_URL` (build-time public env) or
 * `window.blackStreamDesktop.apiBaseUrl` (runtime `BLACK_STREAM_API_URL`).
 */

declare const __BLACK_STREAM_BUILD_API_URL__: string | undefined;

interface DesktopApiWindow extends Window {
  __BLACK_STREAM_PUBLIC_CONFIG__?: {
    apiBaseUrl?: string;
    supabaseUrl?: string;
    supabasePublishableKey?: string;
  };
  blackStreamDesktop?: {
    apiBaseUrl?: string | null;
  };
}

let apiBaseOverrideForTests: string | null | undefined = undefined;

export function setApiBaseUrlOverrideForTests(
  url: string | null | undefined,
): void {
  apiBaseOverrideForTests = url;
}

export function normalizeApiBaseUrl(rawValue: unknown): string | null {
  if (typeof rawValue !== 'string') return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return null;
  }
}

function isHttpWebLocation(win: DesktopApiWindow | null): boolean {
  const proto = String(win?.location?.protocol || '').toLowerCase();
  if (proto === 'http:' || proto === 'https:') {
    return true;
  }
  const origin = String(win?.location?.origin || '').toLowerCase();
  return origin.startsWith('http://') || origin.startsWith('https://');
}

function collapseSameOriginForWeb(
  candidate: string | null,
  win: DesktopApiWindow | null,
  isHttpWeb: boolean,
): string | null {
  if (!candidate) return null;
  if (!isHttpWeb) return candidate;
  const currentOrigin = win?.location?.origin;
  if (typeof currentOrigin !== 'string' || !currentOrigin) {
    return candidate;
  }
  try {
    const parsedResolved = new URL(candidate);
    if (
      parsedResolved.origin === currentOrigin &&
      (parsedResolved.pathname === '' || parsedResolved.pathname === '/')
    ) {
      return null;
    }
  } catch {
    // keep candidate
  }
  return candidate;
}

const DEPRECATED_DESKTOP_API_HOSTS = new Set(['black-stream.onrender.com']);

function isDeprecatedDesktopApiUrl(url: string): boolean {
  try {
    return DEPRECATED_DESKTOP_API_HOSTS.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function extractDesktopProxyApiPath(
  input: string,
  configuredBase: string | null,
): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (
    trimmed === '/api' ||
    trimmed.startsWith('/api/') ||
    trimmed.startsWith('/api?')
  ) {
    return trimmed;
  }
  if (!configuredBase) return null;
  try {
    const baseParsed = new URL(configuredBase);
    const inputParsed = new URL(trimmed);
    if (inputParsed.origin !== baseParsed.origin) return null;
    const basePath = baseParsed.pathname.replace(/\/+$/, '');
    const relativePath = basePath
      ? inputParsed.pathname.startsWith(basePath)
        ? inputParsed.pathname.slice(basePath.length)
        : null
      : inputParsed.pathname;
    if (
      relativePath &&
      (relativePath === '/api' || relativePath.startsWith('/api/'))
    ) {
      return `${relativePath}${inputParsed.search}`;
    }
  } catch {
    return null;
  }
  return null;
}

export function readConfiguredApiBaseUrl(): string | null {
  const win =
    typeof window !== 'undefined' ? (window as unknown as DesktopApiWindow) : null;
  const isHttpWeb = isHttpWebLocation(win);

  if (apiBaseOverrideForTests !== undefined) {
    return collapseSameOriginForWeb(
      normalizeApiBaseUrl(apiBaseOverrideForTests),
      win,
      isHttpWeb,
    );
  }

  // On Web clients (http: / https:, including Site PC, Mobile Web, and local dev),
  // default strictly to same-origin relative /api/* and ws(s)://<host>/api/ws so
  // build-time VITE_BLACK_STREAM_API_URL (intended for packaged Electron Desktop)
  // never redirects the Web app cross-origin (e.g. legacy Render).
  // Explicit server-injected runtime config (__BLACK_STREAM_PUBLIC_CONFIG__.apiBaseUrl)
  // is still respected if present and distinct from the current origin.
  if (isHttpWeb) {
    return collapseSameOriginForWeb(
      normalizeApiBaseUrl(win?.__BLACK_STREAM_PUBLIC_CONFIG__?.apiBaseUrl),
      win,
      true,
    );
  }

  // Packaged Electron Desktop (blackstream://app) or non-browser runtime:
  // Direct static accesses allow Vite's bundler & define plugin to inline
  // VITE_BLACK_STREAM_API_URL reliably in production builds.
  const staticViteApiUrl =
    typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_BLACK_STREAM_API_URL
      : undefined;
  const definedBuildApiUrl =
    typeof __BLACK_STREAM_BUILD_API_URL__ === 'string'
      ? __BLACK_STREAM_BUILD_API_URL__
      : undefined;
  const nodeEnv =
    typeof process !== 'undefined' && process.env
      ? (process.env as Record<string, string | undefined>)
      : {};

  const candidates: Array<unknown> = [
    win?.__BLACK_STREAM_PUBLIC_CONFIG__?.apiBaseUrl,
    win?.blackStreamDesktop?.apiBaseUrl,
    staticViteApiUrl,
    definedBuildApiUrl,
    nodeEnv.VITE_BLACK_STREAM_API_URL,
  ];

  for (const candidate of candidates) {
    const normalized = normalizeApiBaseUrl(candidate);
    if (normalized && !isDeprecatedDesktopApiUrl(normalized)) {
      return normalized;
    }
  }

  return null;
}

export function isBackendApiAvailable(): boolean {
  if (readConfiguredApiBaseUrl()) return true;
  if (typeof window === 'undefined' || !window.location) return true;
  const proto = String(window.location.protocol || '').toLowerCase();
  const origin = String(window.location.origin || '').toLowerCase();
  if (proto === 'blackstream:' || origin.startsWith('blackstream://')) {
    return false;
  }
  return true;
}

export function resolveApiUrl(pathOrUrl: string): string {
  if (typeof pathOrUrl !== 'string') return '';
  if (
    pathOrUrl !== '/api' &&
    !pathOrUrl.startsWith('/api/') &&
    !pathOrUrl.startsWith('/api?')
  ) {
    return pathOrUrl;
  }
  const base = readConfiguredApiBaseUrl();
  if (!base) return pathOrUrl;
  return `${base}${pathOrUrl}`;
}

function serializeFetchHeaders(
  headersInit?: HeadersInit,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headersInit) return out;
  if (headersInit instanceof Headers) {
    headersInit.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headersInit)) {
    for (const [key, value] of headersInit) {
      out[key] = value;
    }
    return out;
  }
  for (const [key, value] of Object.entries(headersInit)) {
    if (typeof value === 'string') {
      out[key] = value;
    }
  }
  return out;
}

export async function apiFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  const isPackagedDesktopScheme =
    typeof window !== 'undefined' &&
    window.location?.protocol === 'blackstream:';
  const desktopApiPath = isPackagedDesktopScheme
    ? extractDesktopProxyApiPath(input, readConfiguredApiBaseUrl())
    : null;

  if (isPackagedDesktopScheme && desktopApiPath) {
    if (init?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const serializedHeaders = serializeFetchHeaders(init?.headers);
    const acceptHeader = Object.entries(serializedHeaders).find(
      ([k]) => k.toLowerCase() === 'accept',
    )?.[1];
    const isSseStream =
      typeof acceptHeader === 'string' &&
      acceptHeader.toLowerCase().includes('text/event-stream');
    const isStringOrEmptyBody =
      init?.body === undefined ||
      init?.body === null ||
      typeof init.body === 'string';

    const desktopBridge = window.blackStreamDesktop;
    if (
      !isSseStream &&
      isStringOrEmptyBody &&
      typeof desktopBridge?.proxyDesktopApiFetch === 'function'
    ) {
      const proxied = await desktopBridge.proxyDesktopApiFetch({
        path: desktopApiPath,
        method: init?.method || 'GET',
        headers: serializedHeaders,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      if (init?.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const respHeaders = new Headers();
      if (Array.isArray(proxied.headers)) {
        for (const [k, v] of proxied.headers) {
          try {
            respHeaders.append(k, v);
          } catch {
            // ignore invalid header name
          }
        }
      }
      const status =
        typeof proxied.status === 'number' && proxied.status >= 200
          ? proxied.status
          : 502;
      const responseBody =
        status === 204 || status === 205 || status === 304
          ? null
          : proxied.bodyText ?? '';
      return new Response(responseBody, {
        status,
        statusText: proxied.statusText || '',
        headers: respHeaders,
      });
    }

    // For SSE streams (/api/streams/events) and binary uploads on blackstream://app,
    // use same-origin relative URL so Electron's streaming protocol.handle('blackstream')
    // forwards requests with the Electron Desktop cookie jar without CHIPS drops.
    return fetch(desktopApiPath, init);
  }

  return fetch(resolveApiUrl(input), init);
}

export function resolveApiWsUrl(pathAndQuery = '/api/ws'): string | null {
  const normalizedPath = pathAndQuery.startsWith('/')
    ? pathAndQuery
    : `/${pathAndQuery}`;

  const base = readConfiguredApiBaseUrl();
  if (base) {
    try {
      const parsed = new URL(base);
      const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      const basePath = parsed.pathname.replace(/\/+$/, '');
      return `${wsProto}//${parsed.host}${basePath}${normalizedPath}`;
    } catch {
      return null;
    }
  }

  if (typeof window === 'undefined' || !window.location) {
    return null;
  }

  if (
    window.location.protocol === 'https:' ||
    window.location.protocol === 'http:'
  ) {
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    let host = window.location.host;
    if (!host && window.location.origin) {
      try {
        host = new URL(window.location.origin).host;
      } catch {
        host = '';
      }
    }
    return host ? `${wsProto}//${host}${normalizedPath}` : null;
  }

  // Packaged desktop on custom scheme (blackstream://app) without backend URL configured
  return null;
}
