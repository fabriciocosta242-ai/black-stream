import { createClient, type Session, type SupabaseClient, type User } from '@supabase/supabase-js';
import { validateSupabaseProjectUrl } from '../shared/supabaseUrl';

const KEEP_SIGNED_IN_KEY = 'bs_supabase_keep_signed_in';
const SESSION_REFRESH_BUFFER_SECONDS = 300;
const SESSION_KEEPALIVE_INTERVAL_MS = 4 * 60_000;

export interface SupabaseEnvConfig {
  url: string;
  publishableKey: string;
}

interface RuntimePublicConfig {
  apiBaseUrl?: string;
  supabaseUrl?: string;
  supabasePublishableKey?: string;
}

interface DesktopPublicConfigWindow {
  __BLACK_STREAM_PUBLIC_CONFIG__?: RuntimePublicConfig;
  blackStreamDesktop?: {
    isElectronDesktop?: boolean;
    publicConfig?: {
      apiBaseUrl?: string | null;
      supabaseUrl?: string;
      supabasePublishableKey?: string;
    } | null;
    refreshDesktopPublicConfig?: () => Promise<{
      apiBaseUrl?: string | null;
      supabaseUrl?: string;
      supabasePublishableKey?: string;
      supabaseConfigured?: boolean;
    }>;
  };
}

function readRuntimeWindowConfig(): RuntimePublicConfig {
  if (typeof window === 'undefined') return {};
  const win = window as unknown as DesktopPublicConfigWindow;
  const injected = win.__BLACK_STREAM_PUBLIC_CONFIG__ ?? {};
  const desktopPublic = win.blackStreamDesktop?.publicConfig;
  if (!desktopPublic) {
    return injected;
  }
  return {
    apiBaseUrl: injected.apiBaseUrl || desktopPublic.apiBaseUrl || undefined,
    supabaseUrl: injected.supabaseUrl || desktopPublic.supabaseUrl || undefined,
    supabasePublishableKey:
      injected.supabasePublishableKey ||
      desktopPublic.supabasePublishableKey ||
      undefined,
  };
}

let inFlightDesktopConfigHydration: Promise<boolean> | null = null;

/**
 * Desktop-only safety net: if packaged Electron launched before reaching the
 * official backend (e.g., briefly offline on first boot without cache), asks
 * Electron main to fetch public Supabase config from https://black-stream.ai.studio
 * and hydrates window.__BLACK_STREAM_PUBLIC_CONFIG__. Strict no-op on Web/Mobile Web.
 */
export async function hydrateDesktopPublicSupabaseConfig(): Promise<boolean> {
  if (isSupabaseConfigured()) return true;
  if (typeof window === 'undefined') return false;
  const win = window as unknown as DesktopPublicConfigWindow;
  const refreshFn = win.blackStreamDesktop?.refreshDesktopPublicConfig;
  if (typeof refreshFn !== 'function') {
    return false;
  }
  if (inFlightDesktopConfigHydration) {
    return inFlightDesktopConfigHydration;
  }
  inFlightDesktopConfigHydration = (async () => {
    try {
      const refreshed = await refreshFn();
      if (!refreshed || typeof refreshed !== 'object') {
        return isSupabaseConfigured();
      }
      const url =
        typeof refreshed.supabaseUrl === 'string'
          ? refreshed.supabaseUrl.trim()
          : '';
      const publishableKey =
        typeof refreshed.supabasePublishableKey === 'string'
          ? refreshed.supabasePublishableKey.trim()
          : '';
      if (url && publishableKey && validateSupabaseProjectUrl(url).ok) {
        win.__BLACK_STREAM_PUBLIC_CONFIG__ = {
          ...(win.__BLACK_STREAM_PUBLIC_CONFIG__ ?? {}),
          ...(typeof refreshed.apiBaseUrl === 'string' && refreshed.apiBaseUrl
            ? { apiBaseUrl: refreshed.apiBaseUrl }
            : {}),
          supabaseUrl: url,
          supabasePublishableKey: publishableKey,
        };
      }
    } catch {
      // Fall through and let caller handle unconfigured state safely
    } finally {
      inFlightDesktopConfigHydration = null;
    }
    return isSupabaseConfigured();
  })();
  return inFlightDesktopConfigHydration;
}

export function readSupabaseEnvConfig(): SupabaseEnvConfig {
  const runtimeCfg = readRuntimeWindowConfig();
  const viteSupabaseUrl =
    typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_SUPABASE_URL
      : undefined;
  const viteSupabasePublishableKey =
    typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
      : undefined;
  const viteSupabaseAnonKey =
    typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_SUPABASE_ANON_KEY
      : undefined;
  const nodeEnv =
    typeof process !== 'undefined' && process.env
      ? (process.env as Record<string, string | undefined>)
      : {};

  const url = String(
    runtimeCfg.supabaseUrl ||
      viteSupabaseUrl ||
      nodeEnv.VITE_SUPABASE_URL ||
      '',
  ).trim();
  const publishableKey = String(
    runtimeCfg.supabasePublishableKey ||
      viteSupabasePublishableKey ||
      viteSupabaseAnonKey ||
      nodeEnv.VITE_SUPABASE_PUBLISHABLE_KEY ||
      nodeEnv.VITE_SUPABASE_ANON_KEY ||
      '',
  ).trim();

  return { url, publishableKey };
}

function readClientJwtExpSeconds(accessToken: string | null | undefined): number {
  if (!accessToken || typeof accessToken !== 'string') return 0;
  const parts = accessToken.split('.');
  if (parts.length !== 3 || !parts[1]) return 0;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const json =
      typeof atob === 'function'
        ? atob(padded)
        : typeof Buffer !== 'undefined'
          ? Buffer.from(padded, 'base64').toString('utf8')
          : '';
    if (!json) return 0;
    const payload = JSON.parse(json) as { exp?: unknown };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp)
      ? Math.floor(payload.exp)
      : 0;
  } catch {
    return 0;
  }
}

export function getSupabaseConfigError(): string | null {
  const { url, publishableKey } = readSupabaseEnvConfig();
  if (!url && !publishableKey) {
    return null;
  }
  const urlCheck = validateSupabaseProjectUrl(url);
  if (!urlCheck.ok) {
    return (
      urlCheck.error ||
      'VITE_SUPABASE_URL inválida. Informe a Project URL raiz no formato https://<project-ref>.supabase.co.'
    );
  }
  if (!publishableKey) {
    return 'VITE_SUPABASE_PUBLISHABLE_KEY não configurada no ambiente.';
  }
  return null;
}

export function isSupabaseConfigured(): boolean {
  const { url, publishableKey } = readSupabaseEnvConfig();
  if (!publishableKey) return false;
  return validateSupabaseProjectUrl(url).ok;
}

function hasSupabaseAuthTokenIn(storage: Storage): boolean {
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) {
      return true;
    }
  }
  return false;
}

export function hasStoredSupabaseSessionHint(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (hasSupabaseAuthTokenIn(window.sessionStorage)) return true;
  } catch {
    // Ignore restricted sessionStorage
  }
  try {
    if (hasSupabaseAuthTokenIn(window.localStorage)) return true;
  } catch {
    // Ignore restricted localStorage
  }
  return false;
}

function readUserIdFromAuthStorage(storage: Storage): string | null {
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (!key || !key.startsWith('sb-') || !key.endsWith('-auth-token')) continue;
    try {
      const raw = storage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as {
        user?: { id?: unknown };
        currentSession?: { user?: { id?: unknown } };
      };
      const id = parsed?.user?.id ?? parsed?.currentSession?.user?.id;
      if (typeof id === 'string' && id.trim()) {
        return id.trim();
      }
    } catch {
      // Ignore malformed token entry
    }
  }
  return null;
}

export function getStoredSupabaseUserIdSync(): string | null {
  if (typeof window === 'undefined') return null;
  const preferLocal = isSupabaseKeepSignedIn();
  const storages: Storage[] = [];
  try {
    storages.push(preferLocal ? window.localStorage : window.sessionStorage);
  } catch {
    // Ignore storage access failure
  }
  try {
    storages.push(preferLocal ? window.sessionStorage : window.localStorage);
  } catch {
    // Ignore storage access failure
  }
  for (const storage of storages) {
    try {
      const uid = readUserIdFromAuthStorage(storage);
      if (uid) return uid;
    } catch {
      // Ignore storage error
    }
  }
  return null;
}

export function isSupabaseKeepSignedIn(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(KEEP_SIGNED_IN_KEY);
    if (raw === '0') return false;
    if (raw === '1') return true;
    if (hasSupabaseAuthTokenIn(window.localStorage)) return true;
    if (hasSupabaseAuthTokenIn(window.sessionStorage)) return false;
    return true;
  } catch {
    return true;
  }
}

export function isSupabasePkceStorageKey(key: string): boolean {
  if (!key || !key.startsWith('sb-')) return false;
  return (
    key.endsWith('-code-verifier') ||
    key.includes('-code-verifier-')
  );
}

export function clearLocalSupabaseAuthTokens(options?: {
  includePkceVerifiers?: boolean;
}): void {
  if (typeof window === 'undefined') return;
  const includePkce = Boolean(options?.includePkceVerifiers);
  const storages: Storage[] = [];
  try {
    storages.push(window.localStorage);
  } catch {
    // ignore
  }
  try {
    storages.push(window.sessionStorage);
  } catch {
    // ignore
  }
  for (const storage of storages) {
    try {
      for (let i = storage.length - 1; i >= 0; i -= 1) {
        const key = storage.key(i);
        if (!key || !key.startsWith('sb-')) continue;
        const isAuthToken = key.endsWith('-auth-token');
        const isPkce = isSupabasePkceStorageKey(key);
        if (isAuthToken || (includePkce && isPkce)) {
          storage.removeItem(key);
        }
      }
    } catch {
      // ignore storage errors
    }
  }
}

export function setSupabaseSessionPersistence(keepSignedIn: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(KEEP_SIGNED_IN_KEY, keepSignedIn ? '1' : '0');

    // Migrate existing sb-* auth token between sessionStorage and localStorage cleanly.
    // PKCE verifier keys ALWAYS stay in localStorage so OAuth redirects / Electron deep links
    // never lose their verifier when keepSignedIn is toggled.
    const source = keepSignedIn ? window.sessionStorage : window.localStorage;
    const target = keepSignedIn ? window.localStorage : window.sessionStorage;
    for (let i = source.length - 1; i >= 0; i -= 1) {
      const key = source.key(i);
      if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) {
        const val = source.getItem(key);
        if (val !== null) {
          target.setItem(key, val);
        }
        source.removeItem(key);
      }
    }
  } catch {
    // Ignore storage unavailability
  }
}

function createDynamicAuthStorage() {
  return {
    getItem(key: string): string | null {
      if (typeof window === 'undefined') return null;
      try {
        if (isSupabasePkceStorageKey(key)) {
          return (
            window.localStorage.getItem(key) ??
            window.sessionStorage.getItem(key)
          );
        }
        const preferLocal = isSupabaseKeepSignedIn();
        const primary = preferLocal ? window.localStorage : window.sessionStorage;
        const secondary = preferLocal ? window.sessionStorage : window.localStorage;
        return primary.getItem(key) ?? secondary.getItem(key);
      } catch {
        return null;
      }
    },
    setItem(key: string, value: string): void {
      if (typeof window === 'undefined') return;
      try {
        if (isSupabasePkceStorageKey(key)) {
          window.localStorage.setItem(key, value);
          window.sessionStorage.removeItem(key);
          return;
        }
        const preferLocal = isSupabaseKeepSignedIn();
        const primary = preferLocal ? window.localStorage : window.sessionStorage;
        const secondary = preferLocal ? window.sessionStorage : window.localStorage;
        primary.setItem(key, value);
        secondary.removeItem(key);
      } catch {
        // Ignore storage quota error
      }
    },
    removeItem(key: string): void {
      if (typeof window === 'undefined') return;
      try {
        window.localStorage.removeItem(key);
        window.sessionStorage.removeItem(key);
      } catch {
        // Ignore storage error
      }
    },
  };
}

function hasPendingOAuthCodeInCurrentUrl(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const parsed = new URL(window.location.href);
    const code = (parsed.searchParams.get('code') || '').trim();
    const isRecovery =
      parsed.searchParams.get('recovery') === '1' ||
      new URLSearchParams((parsed.hash || '').replace(/^#/, '')).get('type') ===
        'recovery';
    return Boolean(code && !isRecovery);
  } catch {
    return false;
  }
}

let cachedClient: SupabaseClient | null = null;
let cachedEnvSignature = '';
let overrideTestClient: SupabaseClient | null = null;
let inFlightRefresh: Promise<Session | null> | null = null;

export function setSupabaseClientOverride(client: SupabaseClient | null): void {
  overrideTestClient = client;
  inFlightRefresh = null;
}

export function getSupabaseClient(): SupabaseClient | null {
  if (overrideTestClient) {
    return overrideTestClient;
  }
  const { url, publishableKey } = readSupabaseEnvConfig();
  if (!publishableKey) {
    return null;
  }
  const urlCheck = validateSupabaseProjectUrl(url);
  if (!urlCheck.ok) {
    return null;
  }
  const normalizedUrl = urlCheck.normalizedUrl;
  const sig = `${normalizedUrl}|${publishableKey}`;
  if (cachedClient && cachedEnvSignature === sig) {
    return cachedClient;
  }
  cachedEnvSignature = sig;
  cachedClient = createClient(normalizedUrl, publishableKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      // Avoid racing GoTrueClient.initialize() against supabaseCompleteOAuthCallbackFromUrl()
      // on PKCE ?code= redirects (which previously burned the verifier or kept an older ADM session).
      // Keep detectSessionInUrl enabled for recovery hash links (#type=recovery).
      detectSessionInUrl: !hasPendingOAuthCodeInCurrentUrl(),
      flowType: 'pkce',
      storage: createDynamicAuthStorage(),
    },
  });
  return cachedClient;
}

export async function ensureFreshSupabaseSession(
  clientArg?: SupabaseClient | null,
  options?: { forceRefresh?: boolean },
): Promise<Session | null> {
  const client = clientArg ?? getSupabaseClient();
  if (!client) return null;

  try {
    const { data, error } = await client.auth.getSession();
    const session = data?.session ?? null;
    if (error || !session) return null;

    const nowSeconds = Math.floor(Date.now() / 1000);
    const rawExpiresAt =
      typeof session.expires_at === 'number' && session.expires_at > 0
        ? session.expires_at
        : readClientJwtExpSeconds(session.access_token);
    const isNearExpiryOrExpired =
      rawExpiresAt > 0 && rawExpiresAt - nowSeconds <= SESSION_REFRESH_BUFFER_SECONDS;
    const needsRefresh =
      Boolean(session.refresh_token) &&
      (Boolean(options?.forceRefresh) || isNearExpiryOrExpired);

    if (!needsRefresh || typeof client.auth.refreshSession !== 'function') {
      return session;
    }

    const startRefreshAttempt = (baseSession: Session): Promise<Session | null> => {
      let promise: Promise<Session | null> | null = null;
      promise = (async () => {
        try {
          // Prefer parameterless refreshSession() so supabase-js uses its internal lock
          // and the latest refresh token from storage (prevents stale token errors across tabs).
          let refreshedResult = await client.auth.refreshSession();
          if (
            (refreshedResult.error || !refreshedResult.data?.session) &&
            baseSession.refresh_token
          ) {
            refreshedResult = await client.auth.refreshSession({
              refresh_token: baseSession.refresh_token,
            });
          }
          // One brief retry for Desktop cold-start transient network readiness when token is expired
          if (
            (refreshedResult.error || !refreshedResult.data?.session) &&
            baseSession.refresh_token &&
            rawExpiresAt > 0 &&
            rawExpiresAt <= nowSeconds
          ) {
            await new Promise((resolve) => setTimeout(resolve, 600));
            refreshedResult = await client.auth.refreshSession();
          }
          if (!refreshedResult.error && refreshedResult.data?.session) {
            return refreshedResult.data.session;
          }

          // Another tab or Supabase's autoRefreshToken may have already rotated the token in storage.
          // Re-read the latest session before falling back to the initial snapshot.
          const latest = await client.auth.getSession();
          if (!latest.error && latest.data?.session?.access_token) {
            return latest.data.session;
          }

          return baseSession;
        } catch {
          try {
            const latest = await client.auth.getSession();
            if (!latest.error && latest.data?.session?.access_token) {
              return latest.data.session;
            }
          } catch {
            // ignore
          }
          return baseSession;
        } finally {
          if (inFlightRefresh === promise) {
            inFlightRefresh = null;
          }
        }
      })();
      inFlightRefresh = promise;
      return promise;
    };

    if (inFlightRefresh) {
      const existingResult = await inFlightRefresh;
      if (
        options?.forceRefresh &&
        existingResult &&
        existingResult.access_token === session.access_token &&
        existingResult.refresh_token
      ) {
        return await startRefreshAttempt(existingResult);
      }
      return existingResult;
    }

    return await startRefreshAttempt(session);
  } catch {
    return null;
  }
}

export async function getAuthenticatedSupabaseUser(
  clientArg?: SupabaseClient | null,
): Promise<User | null> {
  const client = clientArg ?? getSupabaseClient();
  if (!client) return null;

  const session = await ensureFreshSupabaseSession(client);
  if (session?.user) {
    return session.user;
  }

  try {
    const { data } = await client.auth.getUser();
    return data?.user ?? null;
  } catch {
    return null;
  }
}

export function startSupabaseSessionKeepAlive(): () => void {
  if (typeof window === 'undefined') return () => {};

  const refreshIfNeeded = () => {
    const client = getSupabaseClient();
    if (!client) return;
    void ensureFreshSupabaseSession(client);
  };

  const handleVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      refreshIfNeeded();
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibility);
  }
  window.addEventListener('focus', refreshIfNeeded);
  window.addEventListener('online', refreshIfNeeded);
  const timer = window.setInterval(refreshIfNeeded, SESSION_KEEPALIVE_INTERVAL_MS);

  return () => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibility);
    }
    window.removeEventListener('focus', refreshIfNeeded);
    window.removeEventListener('online', refreshIfNeeded);
    window.clearInterval(timer);
  };
}

export async function getSupabaseAccessToken(options?: {
  forceRefresh?: boolean;
}): Promise<string | null> {
  const session = await ensureFreshSupabaseSession(undefined, options);
  return session?.access_token || null;
}
