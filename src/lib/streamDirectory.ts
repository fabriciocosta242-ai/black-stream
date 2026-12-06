import { useEffect, useState } from 'react';
import {
  type ConfigStatus,
  type JoinStreamResponse,
  type PublicStream,
  type StreamServerEvent,
} from '../shared/types';
import { apiFetch } from './apiBase';
import { buildAuthHeaders, syncSupabaseBackendSession } from './authClient';
import { isSupabaseConfigured } from './supabaseClient';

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
  const headers = await buildAuthHeaders(extraHeaders);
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
    const refreshedHeaders = await buildAuthHeaders(extraHeaders, {
      forceRefresh: true,
    });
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
  const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
  const res = await apiFetch('/api/guest/streams/join-by-invite', {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({ inviteCode }),
  });
  const data = (await res.json()) as JoinStreamResponse & {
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
  return data;
}

export async function joinStreamByCode(
  accessCode: string,
): Promise<JoinStreamResponse> {
  const res = await fetchWithAuthRetry('/api/streams/join-by-code', {
    method: 'POST',
    extraHeaders: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accessCode }),
  });
  const data = (await res.json()) as JoinStreamResponse & {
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

  void openStream();

  return {
    close() {
      closed = true;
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
): {
  streams: PublicStream[];
  loading: boolean;
  connected: boolean;
} {
  const [streams, setStreams] = useState<PublicStream[]>([]);
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);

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
    setLoading(true);

    const openEvents = () => {
      if (!active || sub) return;
      sub = subscribeStreamEvents({
        onStatusChange: (isConnected) => {
          if (active) setConnected(isConnected);
        },
        onUnauthorized: () => {
          if (active) {
            commitStreams([]);
            setLoading(false);
          }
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

    async function loadInitial() {
      try {
        const res = await fetchWithAuthRetry('/api/streams');
        if (res.ok && active) {
          const data = (await res.json()) as { streams: PublicStream[] };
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
        if (active) setLoading(false);
      }
    }

    if (authKey || guestSessionVersion > 0) {
      openEvents();
    }
    void loadInitial();

    return () => {
      active = false;
      sub?.close();
    };
  }, [enabled, authKey, guestSessionVersion]);

  return { streams, loading, connected };
}
