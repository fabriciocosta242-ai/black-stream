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

export function readConfiguredApiBaseUrl(): string | null {
  const win =
    typeof window !== 'undefined' ? (window as unknown as DesktopApiWindow) : null;

  let resolved: string | null = null;
  if (apiBaseOverrideForTests !== undefined) {
    resolved = normalizeApiBaseUrl(apiBaseOverrideForTests);
  } else {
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
      if (normalized) {
        resolved = normalized;
        break;
      }
    }
  }

  if (!resolved) return null;

  // Preserve relative same-origin requests on Web when configured URL matches current origin
  const currentOrigin = win?.location?.origin;
  const isHttpWebOrigin =
    typeof currentOrigin === 'string' &&
    (currentOrigin.startsWith('http://') || currentOrigin.startsWith('https://'));
  if (isHttpWebOrigin) {
    try {
      const parsedResolved = new URL(resolved);
      if (
        parsedResolved.origin === currentOrigin &&
        (parsedResolved.pathname === '' || parsedResolved.pathname === '/')
      ) {
        return null;
      }
    } catch {
      // keep resolved
    }
  }

  return resolved;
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
  if (pathOrUrl !== '/api' && !pathOrUrl.startsWith('/api/')) {
    return pathOrUrl;
  }
  const base = readConfiguredApiBaseUrl();
  if (!base) return pathOrUrl;
  return `${base}${pathOrUrl}`;
}

export function apiFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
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
    return `${wsProto}//${window.location.host}${normalizedPath}`;
  }

  // Packaged desktop on custom scheme (blackstream://app) without backend URL configured
  return null;
}
