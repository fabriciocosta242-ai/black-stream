import { useEffect, useRef, useState } from 'react';
import {
  type ConfigStatus,
  type JoinStreamResponse,
  type PublicStream,
  type StreamServerEvent,
} from '../shared/types';
import { apiFetch } from './apiBase';
import { buildAuthHeaders, syncSupabaseBackendSession } from './authClient';
import { isElectronDesktopEnvironment } from './platform';
import { isSupabaseConfigured } from './supabaseClient';

const GUEST_STREAM_TOKEN_STORAGE_KEY = 'bs_guest_stream_token_v1';
let inMemoryGuestStreamToken: string | null = null;

function extractCaseInsensitiveQueryParam(
  params: URLSearchParams,
  names: readonly string[],
): string {
  for (const [key, value] of params.entries()) {
    if (names.includes(key.toLowerCase()) && value.trim()) {
      return value.trim();
    }
  }
  return '';
}

/**
 * Extracts and normalizes an invite/access code from raw mobile/desktop input,
 * including pasted full invite URLs (/?invite=XXXX-XXXX-XXXX), lowercase,
 * spaces, Unicode dashes, and zero-width copy-paste characters.
 */
export function normalizeStreamAccessCodeInput(raw: string): string {
  if (typeof raw !== 'string') return '';
  let candidate = raw
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/\u00A0/g, ' ')
    .trim();

  const isDesktop = isElectronDesktopEnvironment();
  const urlMatch = candidate.match(
    isDesktop
      ? /(?:https?|blackstream):\/\/[^\s"'<>]+/i
      : /https?:\/\/[^\s"'<>]+/i,
  );
  if (urlMatch) {
    try {
      const parsed = new URL(urlMatch[0]);
      const fromUrl = isDesktop
        ? extractCaseInsensitiveQueryParam(parsed.searchParams, ['invite', 'code'])
        : parsed.searchParams.get('invite') ||
          parsed.searchParams.get('code') ||
          '';
      if (fromUrl.trim()) {
        candidate = fromUrl.trim();
      }
    } catch {
      // Ignore malformed URL and fall back to pattern extraction
    }
  } else {
    const queryMatch = candidate.match(
      /(?:^|[?&])(?:invite|code)=([A-Za-z0-9\-\s]{4,40})/i,
    );
    if (queryMatch?.[1]) {
      candidate = queryMatch[1];
    }
  }

  return candidate
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s+/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '');
}

export function getStoredGuestStreamSessionToken(): string | null {
  if (inMemoryGuestStreamToken) return inMemoryGuestStreamToken;
  if (typeof window === 'undefined') return null;
  for (const storageKind of ['sessionStorage', 'localStorage'] as const) {
    try {
      const raw = window[storageKind].getItem(GUEST_STREAM_TOKEN_STORAGE_KEY);
      if (raw && raw.trim()) {
        inMemoryGuestStreamToken = raw.trim();
        return inMemoryGuestStreamToken;
      }
    } catch {
      // Ignore restricted storage on mobile in-app browsers
    }
  }
  return null;
}

export function setStoredGuestStreamSessionToken(token: string | null | undefined): void {
  const clean = typeof token === 'string' && token.trim() ? token.trim() : null;
  inMemoryGuestStreamToken = clean;
  if (typeof window === 'undefined') return;
  for (const storageKind of ['sessionStorage', 'localStorage'] as const) {
    try {
      if (clean) {
        window[storageKind].setItem(GUEST_STREAM_TOKEN_STORAGE_KEY, clean);
      } else {
        window[storageKind].removeItem(GUEST_STREAM_TOKEN_STORAGE_KEY);
      }
    } catch {
      // Ignore restricted storage on mobile in-app browsers
    }
  }
}

function attachGuestSessionHeader(
  headers: Record<string, string>,
): Record<string, string> {
  const guestToken = getStoredGuestStreamSessionToken();
  if (guestToken && !headers['X-Guest-Stream-Session']) {
    return {
      ...headers,
      'X-Guest-Stream-Session': guestToken,
    };
  }
  return headers;
}

function extractTokenFromHeaders(headers: Record<string, string>): string | null {
  const direct = headers['X-BlackStream-Auth'];
  if (typeof direct === 'string' && direct.trim()) {
    return direct.trim();
  }
  const auth = headers.Authorization;
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match?.[1]?.trim()) return match[1].trim();
  }
  return null;
}

export async function fetchWithAuthRetry(
  url: string,
  options: {
    method?: string;
    extraHeaders?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    retryOn401?: boolean;
  } = {},
): Promise<Response> {
  const {
    method = 'GET',
    extraHeaders = {},
    body,
    signal,
    retryOn401 = true,
  } = options;
  const headers = attachGuestSessionHeader(await buildAuthHeaders(extraHeaders));
  let res = await apiFetch(url, {
    method,
    credentials: 'include',
    headers,
    body,
    signal,
  });

  if (
    res.status === 401 &&
    retryOn401 &&
    isSupabaseConfigured() &&
    !signal?.aborted
  ) {
    const refreshedHeaders = attachGuestSessionHeader(
      await buildAuthHeaders(extraHeaders, {
        forceRefresh: true,
      }),
    );
    const freshToken = extractTokenFromHeaders(refreshedHeaders);
    if (freshToken) {
      await syncSupabaseBackendSession(freshToken, { forceRefresh: true }).catch(
        () => false,
      );
      res = await apiFetch(url, {
        method,
        credentials: 'include',
        headers: refreshedHeaders,
        body,
        signal,
      });
    }
  }

  return res;
}

export async function fetchConfigStatus(): Promise<ConfigStatus> {
  const res = await apiFetch('/api/config/status');
  if (!res.ok) {
    throw new Error('Falha ao verificar configuração do servidor.');
  }
  return (await res.json()) as ConfigStatus;
}

export class JoinStreamError extends Error {
  status: number;
  requiresAccessCode: boolean;
  requiresAuth: boolean;
  accessDenied: boolean;

  constructor(
    message: string,
    status: number,
    requiresAccessCode = false,
    options?: { requiresAuth?: boolean; accessDenied?: boolean },
  ) {
    super(message);
    this.name = 'JoinStreamError';
    this.status = status;
    this.requiresAccessCode = requiresAccessCode;
    this.requiresAuth = Boolean(options?.requiresAuth) || status === 401;
    this.accessDenied = Boolean(options?.accessDenied);
  }
}

export async function joinGuestStreamByInvite(
  inviteCode: string,
): Promise<JoinStreamResponse> {
  const normalizedInput = normalizeStreamAccessCodeInput(inviteCode);
  const headers = attachGuestSessionHeader(
    await buildAuthHeaders({ 'Content-Type': 'application/json' }),
  );
  let res: Response;
  try {
    res = await apiFetch('/api/guest/streams/join-by-invite', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ inviteCode: normalizedInput || inviteCode.trim() }),
    });
  } catch {
    throw new JoinStreamError(
      'Sem conexão com o servidor. Verifique sua internet e tente novamente.',
      0,
      false,
    );
  }
  const data = (await res.json().catch(() => ({}))) as JoinStreamResponse & {
    error?: string;
    accessDenied?: boolean;
  };
  if (!res.ok) {
    throw new JoinStreamError(
      data.error || 'Convite inválido, revogado ou Live privada encerrada.',
      res.status,
      res.status === 404 || res.status === 400,
      {
        requiresAuth: false,
        accessDenied: Boolean(data.accessDenied) || res.status === 403,
      },
    );
  }
  if (data.guestSessionToken) {
    setStoredGuestStreamSessionToken(data.guestSessionToken);
  }
  return data;
}

export async function joinStreamByCode(
  accessCode: string,
): Promise<JoinStreamResponse> {
  const normalizedInput = normalizeStreamAccessCodeInput(accessCode).replace(/-/g, '');
  let res: Response;
  try {
    res = await fetchWithAuthRetry('/api/streams/join-by-code', {
      method: 'POST',
      extraHeaders: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessCode: normalizedInput || accessCode.trim() }),
    });
  } catch {
    throw new JoinStreamError(
      'Sem conexão com o servidor. Verifique sua internet e tente novamente.',
      0,
      false,
    );
  }
  const data = (await res.json().catch(() => ({}))) as JoinStreamResponse & {
    error?: string;
    requiresAuth?: boolean;
    accessDenied?: boolean;
  };
  if (!res.ok) {
    throw new JoinStreamError(
      data.error || 'Código inválido ou transmissão encerrada.',
      res.status,
      res.status === 404 || res.status === 400,
      {
        requiresAuth: Boolean(data.requiresAuth) || res.status === 401,
        accessDenied: Boolean(data.accessDenied) || res.status === 403,
      },
    );
  }
  return data;
}

export interface StreamEventSubscription {
  close: () => void;
}

/**
 * Authenticated or guest-session SSE stream subscription backed by fetch() + ReadableStream
 * so session cookies, guest stream cookies, AND Supabase Bearer JWTs are sent reliably.
 */
export function subscribeStreamEvents(callbacks: {
  onEvent: (event: StreamServerEvent) => void;
  onStatusChange?: (connected: boolean) => void;
  onUnauthorized?: () => void;
}): StreamEventSubscription {
  let closed = false;
  let controller: AbortController | null = null;
  let retryTimer: number | null = null;
  let attempt = 0;

  const scheduleReconnect = () => {
    if (closed || retryTimer !== null) return;
    const delay = Math.min(10_000, 1200 * Math.pow(1.6, attempt));
    attempt += 1;
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      if (!closed) {
        void openStream();
      }
    }, delay);
  };

  async function openStream() {
    if (closed) return;
    controller = new AbortController();
    try {
      const res = await fetchWithAuthRetry('/api/streams/events', {
        method: 'GET',
        extraHeaders: { Accept: 'text/event-stream' },
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 403) {
        callbacks.onStatusChange?.(false);
        callbacks.onUnauthorized?.();
        return;
      }

      if (!res.ok || !res.body) {
        callbacks.onStatusChange?.(false);
        scheduleReconnect();
        return;
      }

      attempt = 0;
      callbacks.onStatusChange?.(true);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let splitIdx = buffer.indexOf('\n\n');
        while (splitIdx !== -1) {
          const chunk = buffer.slice(0, splitIdx);
          buffer = buffer.slice(splitIdx + 2);
          for (const line of chunk.split('\n')) {
            if (line.startsWith('data:')) {
              const rawJson = line.slice(5).trim();
              if (!rawJson) continue;
              try {
                const parsed = JSON.parse(rawJson) as StreamServerEvent;
                callbacks.onEvent(parsed);
              } catch {
                // Ignore malformed SSE payload
              }
            }
          }
          splitIdx = buffer.indexOf('\n\n');
        }
      }

      if (!closed) {
        callbacks.onStatusChange?.(false);
        scheduleReconnect();
      }
    } catch {
      if (!closed) {
        callbacks.onStatusChange?.(false);
        scheduleReconnect();
      }
    }
  }

  const handleOnline = () => {
    if (closed) return;
    attempt = 0;
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
      void openStream();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnline);
  }

  void openStream();

  return {
    close() {
      closed = true;
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnline);
      }
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      try {
        controller?.abort();
      } catch {
        // ignore
      }
      controller = null;
    },
  };
}

function areStreamListsEqual(
  prev: PublicStream[],
  next: PublicStream[],
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      a.roomName !== b.roomName ||
      a.hostUserId !== b.hostUserId ||
      a.viewerCount !== b.viewerCount ||
      a.title !== b.title ||
      a.quality !== b.quality ||
      a.fps !== b.fps ||
      a.actualWidth !== b.actualWidth ||
      a.actualHeight !== b.actualHeight ||
      a.actualFps !== b.actualFps ||
      a.hasTabAudio !== b.hasTabAudio ||
      a.streamMode !== b.streamMode
    ) {
      return false;
    }
  }
  return true;
}

export function useLiveStreams(
  enabled = true,
  authKey: string | null = null,
  guestSessionVersion = 0,
  refreshTrigger = 0,
): {
  streams: PublicStream[];
  loading: boolean;
  connected: boolean;
} {
  const [streams, setStreams] = useState<PublicStream[]>([]);
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const resyncRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const commitStreams = (next: PublicStream[]) => {
      setStreams((prev) => (areStreamListsEqual(prev, next) ? prev : next));
    };

    if (!enabled) {
      commitStreams([]);
      setConnected(false);
      setLoading(false);
      return undefined;
    }

    let active = true;
    let sub: StreamEventSubscription | null = null;
    let sseAuthRecoveryAttempts = 0;
    setLoading(true);

    const openEvents = () => {
      if (!active || sub) return;
      sub = subscribeStreamEvents({
        onStatusChange: (isConnected) => {
          if (active) {
            if (isConnected) sseAuthRecoveryAttempts = 0;
            setConnected(isConnected);
          }
        },
        onUnauthorized: () => {
          if (!active) return;
          if (authKey && isSupabaseConfigured() && sseAuthRecoveryAttempts < 2) {
            sseAuthRecoveryAttempts += 1;
            sub?.close();
            sub = null;
            void syncSupabaseBackendSession(undefined, { forceRefresh: true })
              .catch(() => false)
              .then(() => {
                if (!active) return;
                openEvents();
                void loadStreamsSnapshot(false);
              });
            return;
          }
          commitStreams([]);
          setLoading(false);
        },
        onEvent: (event) => {
          if (!active) return;
          if (event.type === 'streams:snapshot') {
            commitStreams(event.streams);
            setLoading(false);
          } else if (event.type === 'stream:started') {
            setStreams((prev) => {
              const filtered = prev.filter(
                (s) => s.roomName !== event.stream.roomName,
              );
              return [event.stream, ...filtered];
            });
          } else if (event.type === 'stream:updated') {
            setStreams((prev) => {
              const idx = prev.findIndex(
                (s) => s.roomName === event.stream.roomName,
              );
              if (idx === -1) return [event.stream, ...prev];
              const next = [...prev];
              next[idx] = event.stream;
              return areStreamListsEqual(prev, next) ? prev : next;
            });
          } else if (
            event.type === 'stream:ended' ||
            event.type === 'stream:revoked'
          ) {
            setStreams((prev) => {
              const next = prev.filter((s) => s.roomName !== event.roomName);
              return next.length === prev.length ? prev : next;
            });
          }
        },
      });
    };

    async function loadStreamsSnapshot(isInitial = false) {
      try {
        let res = await fetchWithAuthRetry('/api/streams');
        if (res.ok && active) {
          let data = (await res.json()) as {
            streams: PublicStream[];
            authenticated?: boolean;
          };
          // If the user is authenticated locally on mobile/web, but the backend returned
          // `authenticated: false` (e.g., proxy stripped headers before bs_auth_bridge synced
          // or JWT needed refresh), force-sync the backend session and re-fetch immediately.
          if (
            authKey &&
            data.authenticated === false &&
            isSupabaseConfigured()
          ) {
            const synced = await syncSupabaseBackendSession(undefined, {
              forceRefresh: true,
            }).catch(() => false);
            if (synced && active) {
              res = await fetchWithAuthRetry('/api/streams');
              if (res.ok && active) {
                data = (await res.json()) as {
                  streams: PublicStream[];
                  authenticated?: boolean;
                };
              }
            }
          }
          const list = data.streams || [];
          commitStreams(list);
          // Open SSE immediately for authenticated users, or for guests who hold an active guest live/invite
          if (authKey || guestSessionVersion > 0 || list.length > 0) {
            openEvents();
          }
        } else if (active && res.status === 401) {
          commitStreams([]);
        }
      } catch {
        if (authKey || guestSessionVersion > 0) {
          openEvents();
        }
      } finally {
        if (active && isInitial) setLoading(false);
      }
    }

    if (authKey || guestSessionVersion > 0) {
      openEvents();
    }
    resyncRef.current = () => {
      if (!active) return;
      void loadStreamsSnapshot(false);
    };
    void loadStreamsSnapshot(true);

    // Keep Desktop <-> Site stream directory synchronized even across idle proxies,
    // backgrounded tabs, or JWT rotation windows (zero extra renders when unchanged).
    const handleFocusOrVisible = () => {
      if (!active) return;
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      void loadStreamsSnapshot(false);
    };

    const resyncTimer = window.setInterval(() => {
      if (!active) return;
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      if (authKey || guestSessionVersion > 0) {
        void loadStreamsSnapshot(false);
      }
    }, 15_000);

    // Rotate long-lived SSE connections before Supabase JWT 1h expiry so server-side
    // friendship authorization on SSE pushes always holds a fresh verified token.
    const sseRotateTimer = authKey
      ? window.setInterval(() => {
          if (!active) return;
          sub?.close();
          sub = null;
          openEvents();
        }, 40 * 60_000)
      : null;

    const handleOnline = () => {
      if (!active) return;
      if (authKey || guestSessionVersion > 0) {
        if (!sub) {
          openEvents();
        }
        void loadStreamsSnapshot(false);
      }
    };

    const handleExplicitRefresh = () => {
      if (!active) return;
      void loadStreamsSnapshot(false);
    };

    window.addEventListener('focus', handleFocusOrVisible);
    window.addEventListener('online', handleOnline);
    window.addEventListener(
      'blackstream:streams-refresh-requested',
      handleExplicitRefresh,
    );
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleFocusOrVisible);
    }

    return () => {
      active = false;
      window.clearInterval(resyncTimer);
      if (sseRotateTimer !== null) {
        window.clearInterval(sseRotateTimer);
      }
      window.removeEventListener('focus', handleFocusOrVisible);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener(
        'blackstream:streams-refresh-requested',
        handleExplicitRefresh,
      );
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleFocusOrVisible);
      }
      resyncRef.current = null;
      sub?.close();
    };
  }, [enabled, authKey, guestSessionVersion]);

  useEffect(() => {
    if (refreshTrigger > 0 && enabled) {
      resyncRef.current?.();
    }
  }, [refreshTrigger, enabled]);

  return { streams, loading, connected };
}
