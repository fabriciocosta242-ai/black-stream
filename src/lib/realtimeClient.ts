import { useEffect, useRef } from 'react';
import type { PublicUser, RealtimeServerEvent } from '../shared/types';
import { resolveApiWsUrl } from './apiBase';
import { sendOfflineBeacon } from './platformClient';
import { getSupabaseAccessToken, isSupabaseConfigured } from './supabaseClient';
import { subscribeSupabaseRealtime } from './supabaseData';

export function buildRealtimeWsUrl(pixChargeId?: string | null): string {
  const pathWithQuery = pixChargeId
    ? `/api/ws?pixChargeId=${encodeURIComponent(pixChargeId)}`
    : '/api/ws';
  return resolveApiWsUrl(pathWithQuery) ?? '';
}

export function useRealtimeConnection(
  user: PublicUser | null,
  onEvent: (event: RealtimeServerEvent) => void,
): void {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const userId = user?.id ?? null;

  useEffect(() => {
    if (!userId) return undefined;

    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let retryMs = 1000;
    let hasConnectedOnce = false;

    const unsubscribeSupabase = isSupabaseConfigured()
      ? subscribeSupabaseRealtime(userId, (evt) => {
          onEventRef.current(evt);
        })
      : () => {};

    const cleanupTimers = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const connect = () => {
      if (closed) return;
      cleanupTimers();
      const wsUrl = buildRealtimeWsUrl();
      if (!wsUrl) {
        return;
      }
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        const isReconnect = hasConnectedOnce;
        hasConnectedOnce = true;
        retryMs = 1000;
        if (isSupabaseConfigured()) {
          void getSupabaseAccessToken().then((token) => {
            if (token && ws && ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({ type: 'auth', token }));
              } catch {
                // ignore
              }
            }
          });
        }
        if (isReconnect) {
          onEventRef.current({ type: 'friends:update' });
        }
        pingTimer = window.setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: 'ping' }));
            } catch {
              // ignore
            }
          }
        }, 20_000);
      };

      ws.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(String(evt.data || '{}')) as
            | RealtimeServerEvent
            | { type?: string };
          if (!parsed || typeof parsed.type !== 'string' || parsed.type === 'pong') {
            return;
          }
          onEventRef.current(parsed as RealtimeServerEvent);
        } catch {
          // ignore malformed payload
        }
      };

      ws.onclose = () => {
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!closed) {
          scheduleReconnect();
        }
      };

      ws.onerror = () => {
        try {
          ws?.close();
        } catch {
          // ignore
        }
      };
    };

    const scheduleReconnect = () => {
      if (closed || reconnectTimer !== null) return;
      const delay = retryMs;
      retryMs = Math.min(12_000, Math.round(retryMs * 1.6));
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    connect();

    const handleOnline = () => {
      if (closed) return;
      retryMs = 1000;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        connect();
      } else {
        onEventRef.current({ type: 'friends:update' });
      }
    };

    const handlePageHide = () => {
      sendOfflineBeacon();
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('beforeunload', handlePageHide);

    return () => {
      closed = true;
      unsubscribeSupabase();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handlePageHide);
      cleanupTimers();
      try {
        ws?.close();
      } catch {
        // ignore
      }
      ws = null;
    };
  }, [userId]);
}
