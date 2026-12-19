import type { RealtimeChannel } from '@supabase/supabase-js';
import type { P2PSignalingBootstrap } from '../shared/types';
import { resolveApiWsUrl } from './apiBase';
import { createBackgroundSafeInterval } from './streamStabilityTracker';
import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';

export type P2PSignalKind =
  | 'peer-hello'
  | 'peer-bye'
  | 'offer'
  | 'answer'
  | 'ice-candidate'
  | 'room-ended'
  | 'room-revoked';

export interface P2PSignalEnvelope {
  kind: P2PSignalKind;
  roomName: string;
  channelId: string;
  fromPeerId: string;
  fromRole: 'host' | 'viewer';
  fromPublishing?: boolean;
  /** Optional non-sensitive client platform identifier for structured diagnostics */
  fromPlatform?: 'desktop-windows' | 'web-desktop' | 'web-mobile' | 'unknown';
  /** Optional target peer ID; omitted for room-wide hello/bye */
  toPeerId?: string;
  /** Optional unique message ID used to deduplicate dual-bus signaling envelopes */
  msgId?: string;
  /** Optional flag requesting explicit ICE restart / fresh renegotiation */
  forceRestart?: boolean;
  /** Set when peer access was revoked (e.g., friendship removed) */
  revoked?: boolean;
  reason?: string;
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  signalingToken?: string;
  sentAt: number;
}

export interface P2PSignalingDiagnostics {
  connected: boolean;
  reconnectCount: number;
  lastDisconnectReason: string | null;
}

export interface P2PSignalingTransport {
  readonly provider: 'supabase-realtime' | 'backend-ws' | 'hybrid-dual' | 'in-memory';
  connect(): Promise<void>;
  send(envelope: P2PSignalEnvelope): Promise<void>;
  onMessage(handler: (envelope: P2PSignalEnvelope) => void): () => void;
  onStatusChange?(handler: (connected: boolean) => void): () => void;
  updateSignalingToken?(nextToken: string): void;
  getDiagnostics?(): P2PSignalingDiagnostics;
  disconnect(): Promise<void>;
}

const SUPABASE_SUBSCRIBE_TIMEOUT_MS = 5500;
const MAX_PENDING_OUTGOING = 60;
const MAX_SEEN_SIGNAL_KEYS = 500;

function computeSignalDedupKey(env: P2PSignalEnvelope): string {
  if (env.msgId && typeof env.msgId === 'string') {
    return `id:${env.msgId}`;
  }
  return [
    env.kind,
    env.fromPeerId,
    env.toPeerId ?? '',
    String(env.sentAt ?? 0),
    env.sdp?.type ?? '',
    env.candidate?.candidate ?? '',
    env.forceRestart ? '1' : '0',
  ].join('|');
}

/**
 * Primary signaling transport using Supabase Realtime Broadcast.
 * Requires zero database tables or migrations: peers exchange SDP/ICE/presence
 * directly over an isolated, high-entropy channel (`bs-p2p:<channelId>`).
 * Includes automatic exponential-backoff resubscribe and outgoing queue.
 */
export class SupabaseRealtimeSignalingTransport implements P2PSignalingTransport {
  readonly provider = 'supabase-realtime' as const;
  private readonly channelId: string;
  private readonly roomName: string;
  private readonly peerId: string;
  private channel: RealtimeChannel | null = null;
  private listeners = new Set<(env: P2PSignalEnvelope) => void>();
  private statusListeners = new Set<(connected: boolean) => void>();
  private pendingOutgoing: P2PSignalEnvelope[] = [];
  private connected = false;
  private closedByUser = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private onlineHandler: (() => void) | null = null;

  constructor(params: { roomName: string; channelId: string; peerId: string }) {
    this.roomName = params.roomName;
    this.channelId = params.channelId;
    this.peerId = params.peerId;
  }

  onMessage(handler: (envelope: P2PSignalEnvelope) => void): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }

  onStatusChange(handler: (connected: boolean) => void): () => void {
    this.statusListeners.add(handler);
    return () => {
      this.statusListeners.delete(handler);
    };
  }

  private emitStatus(next: boolean): void {
    if (this.connected === next) return;
    this.connected = next;
    for (const cb of this.statusListeners) {
      try {
        cb(next);
      } catch {
        // ignore listener error
      }
    }
  }

  private attachOnlineListener(): void {
    if (this.onlineHandler || typeof window === 'undefined') return;
    this.onlineHandler = () => {
      if (this.closedByUser || this.connected) return;
      if (this.reconnectTimer !== null) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.reconnectAttempt = 0;
      void this.subscribeChannel(false).catch(() => undefined);
    };
    window.addEventListener('online', this.onlineHandler);
  }

  private detachOnlineListener(): void {
    if (this.onlineHandler && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineHandler);
      this.onlineHandler = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.closedByUser || this.reconnectTimer !== null) return;
    const delay = Math.min(8000, 900 * Math.pow(1.6, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closedByUser && !this.connected) {
        void this.subscribeChannel(false).catch(() => {
          this.scheduleReconnect();
        });
      }
    }, delay);
  }

  private async cleanupCurrentChannel(): Promise<void> {
    const client = getSupabaseClient();
    const ch = this.channel;
    this.channel = null;
    if (ch && client) {
      try {
        await client.removeChannel(ch);
      } catch {
        try {
          await ch.unsubscribe();
        } catch {
          // ignore
        }
      }
    }
  }

  async connect(): Promise<void> {
    this.closedByUser = false;
    this.reconnectAttempt = 0;
    this.attachOnlineListener();
    await this.subscribeChannel(true);
  }

  private async subscribeChannel(isInitial: boolean): Promise<void> {
    const client = getSupabaseClient();
    if (!client) {
      throw new Error('Supabase Realtime não está configurado neste ambiente.');
    }

    await this.cleanupCurrentChannel();
    if (this.closedByUser) return;

    const topic = `bs-p2p:${this.channelId}`;
    const channel = client.channel(topic, {
      config: {
        broadcast: {
          self: false,
          ack: false,
        },
      },
    });
    this.channel = channel;

    channel.on('broadcast', { event: 'p2p-signal' }, (msg) => {
      const env = msg?.payload as P2PSignalEnvelope | undefined;
      if (!env || typeof env !== 'object') return;
      if (env.channelId !== this.channelId || env.roomName !== this.roomName) {
        return;
      }
      if (env.fromPeerId === this.peerId) return;
      if (env.toPeerId && env.toPeerId !== this.peerId) return;
      for (const cb of this.listeners) {
        try {
          cb(env);
        } catch {
          // ignore listener error
        }
      }
    });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Tempo limite ao conectar ao canal Supabase Realtime.'));
        }
      }, SUPABASE_SUBSCRIBE_TIMEOUT_MS);

      channel.subscribe((status) => {
        if (this.channel !== channel) return;
        if (status === 'SUBSCRIBED') {
          this.reconnectAttempt = 0;
          this.emitStatus(true);
          const queued = this.pendingOutgoing.splice(0);
          for (const env of queued) {
            void this.sendRaw(env);
          }
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve();
          }
        } else if (
          status === 'CHANNEL_ERROR' ||
          status === 'TIMED_OUT' ||
          status === 'CLOSED'
        ) {
          this.emitStatus(false);
          if (!settled && isInitial) {
            settled = true;
            clearTimeout(timer);
            reject(
              new Error(`Falha no canal Supabase Realtime (${status}).`),
            );
            return;
          }
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error(`Canal Supabase Realtime interrompido (${status}).`));
          }
          if (!this.closedByUser) {
            this.scheduleReconnect();
          }
        }
      });
    });
  }

  private async sendRaw(envelope: P2PSignalEnvelope): Promise<void> {
    if (!this.channel || !this.connected) {
      this.pendingOutgoing.push(envelope);
      if (this.pendingOutgoing.length > MAX_PENDING_OUTGOING) {
        this.pendingOutgoing.shift();
      }
      return;
    }
    try {
      await this.channel.send({
        type: 'broadcast',
        event: 'p2p-signal',
        payload: envelope,
      });
    } catch {
      this.pendingOutgoing.push(envelope);
      if (this.pendingOutgoing.length > MAX_PENDING_OUTGOING) {
        this.pendingOutgoing.shift();
      }
    }
  }

  async send(envelope: P2PSignalEnvelope): Promise<void> {
    await this.sendRaw(envelope);
  }

  async disconnect(): Promise<void> {
    this.closedByUser = true;
    this.detachOnlineListener();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.pendingOutgoing = [];
    this.emitStatus(false);
    await this.cleanupCurrentChannel();
    this.listeners.clear();
    this.statusListeners.clear();
  }
}

/**
 * Authenticated backend WebSocket signaling transport (`/api/ws`).
 * Runs over same-origin TLS (443 in production), enforcing server-verified
 * HMAC room tickets, automatic exponential backoff, and online recovery.
 */
const WS_CLIENT_PING_INTERVAL_MS = 20_000;
const WS_CLIENT_PONG_TIMEOUT_MS = 10_000;

export class BackendWebSocketSignalingTransport implements P2PSignalingTransport {
  readonly provider = 'backend-ws' as const;
  private readonly roomName: string;
  private readonly channelId: string;
  private readonly peerId: string;
  private signalingToken: string;
  private readonly wsEndpointUrl?: string;
  private ws: WebSocket | null = null;
  private listeners = new Set<(env: P2PSignalEnvelope) => void>();
  private statusListeners = new Set<(connected: boolean) => void>();
  private pendingOutgoing: P2PSignalEnvelope[] = [];
  private connected = false;
  private closedByUser = false;
  private revokedByServer = false;
  private awaitingTokenRefresh = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopPingInterval: (() => void) | null = null;
  private pongTimeout: ReturnType<typeof setTimeout> | null = null;
  private lastPingSentAt = 0;
  private reconnectAttempt = 0;
  private reconnectCount = 0;
  private hasConnectedOnce = false;
  private lastDisconnectReason: string | null = null;
  private onlineHandler: (() => void) | null = null;
  private readonly onIngress?: (kind: string, decision: string) => void;

  constructor(params: {
    roomName: string;
    channelId: string;
    peerId: string;
    signalingToken: string;
    wsEndpointUrl?: string;
    onIngress?: (kind: string, decision: string) => void;
  }) {
    this.roomName = params.roomName;
    this.channelId = params.channelId;
    this.peerId = params.peerId;
    this.signalingToken = params.signalingToken;
    this.wsEndpointUrl = params.wsEndpointUrl;
    this.onIngress = params.onIngress;
  }

  updateSignalingToken(nextToken: string): void {
    const trimmed = nextToken.trim();
    if (!trimmed) return;
    const changed = this.signalingToken !== trimmed;
    this.signalingToken = trimmed;
    if (this.closedByUser || this.revokedByServer) return;
    const wasBlockedOnToken = this.awaitingTokenRefresh;
    this.awaitingTokenRefresh = false;
    // Rotate the authenticated signaling ticket on the live open socket so 6h+ sessions
    // refresh server-side ticket expiration without closing the WebSocket.
    if (
      changed &&
      this.ws &&
      this.ws.readyState === WebSocket.OPEN
    ) {
      try {
        this.ws.send(
          JSON.stringify({
            type: 'p2p:join',
            roomName: this.roomName,
            channelId: this.channelId,
            peerId: this.peerId,
            token: trimmed,
          }),
        );
      } catch {
        // Reconnect path will automatically use the updated token
      }
      return;
    }
    // If socket was paused waiting for a fresh token (e.g. after 4003 or room rejoin)
    // or is currently disconnected, immediately reconnect using the new token.
    if (
      (wasBlockedOnToken || (changed && !this.connected)) &&
      (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING)
    ) {
      this.reconnectAttempt = 0;
      if (this.reconnectTimer !== null) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      void this.openSocket(false).catch(() => {
        this.scheduleReconnect();
      });
    }
  }

  getDiagnostics(): P2PSignalingDiagnostics {
    return {
      connected: this.connected,
      reconnectCount: this.reconnectCount,
      lastDisconnectReason: this.lastDisconnectReason,
    };
  }

  private clearKeepAliveTimers(): void {
    if (this.stopPingInterval !== null) {
      this.stopPingInterval();
      this.stopPingInterval = null;
    }
    if (this.pongTimeout !== null) {
      clearTimeout(this.pongTimeout);
      this.pongTimeout = null;
    }
  }

  private startKeepAlive(ws: WebSocket): void {
    this.clearKeepAliveTimers();
    const sendPingAndArmTimeout = () => {
      if (this.closedByUser || this.ws !== ws || ws.readyState !== WebSocket.OPEN) {
        return;
      }
      const pingSentAt = Date.now();
      this.lastPingSentAt = pingSentAt;
      try {
        ws.send(JSON.stringify({ type: 'ping' }));
      } catch {
        return;
      }
      if (this.pongTimeout !== null) {
        clearTimeout(this.pongTimeout);
      }
      this.pongTimeout = setTimeout(() => {
        this.pongTimeout = null;
        if (this.ws !== ws || this.closedByUser) return;
        // Guard against OS sleep or severe background-tab timer freeze: if the timeout
        // callback itself woke up far later than expected, issue one fresh ping probe
        // instead of prematurely tearing down a potentially healthy socket.
        const elapsed = Date.now() - pingSentAt;
        if (elapsed > WS_CLIENT_PONG_TIMEOUT_MS + 15_000 && this.lastPingSentAt === pingSentAt) {
          sendPingAndArmTimeout();
          return;
        }
        this.lastDisconnectReason = 'ws-pong-timeout';
        try {
          ws.close();
        } catch {
          // ignore
        }
      }, WS_CLIENT_PONG_TIMEOUT_MS);
    };
    this.stopPingInterval = createBackgroundSafeInterval(
      sendPingAndArmTimeout,
      WS_CLIENT_PING_INTERVAL_MS,
    );
  }

  onMessage(handler: (envelope: P2PSignalEnvelope) => void): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }

  onStatusChange(handler: (connected: boolean) => void): () => void {
    this.statusListeners.add(handler);
    return () => {
      this.statusListeners.delete(handler);
    };
  }

  private emitStatus(connected: boolean): void {
    if (this.connected === connected) return;
    this.connected = connected;
    for (const cb of this.statusListeners) {
      try {
        cb(connected);
      } catch {
        // ignore
      }
    }
  }

  private scheduleReconnect(): void {
    if (
      this.closedByUser ||
      this.revokedByServer ||
      this.awaitingTokenRefresh ||
      this.connected ||
      this.reconnectTimer !== null
    ) {
      return;
    }
    const delay = Math.min(5000, 750 * Math.pow(1.6, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closedByUser && !this.revokedByServer && !this.awaitingTokenRefresh && !this.connected) {
        void this.openSocket(false).catch(() => {
          this.scheduleReconnect();
        });
      }
    }, delay);
  }

  private attachOnlineListener(): void {
    if (this.onlineHandler || typeof window === 'undefined') return;
    this.onlineHandler = () => {
      if (this.closedByUser || this.revokedByServer || this.awaitingTokenRefresh || this.connected) return;
      if (this.ws && this.ws.readyState === WebSocket.OPEN) return;
      if (this.reconnectTimer !== null) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.reconnectAttempt = 0;
      void this.openSocket(false).catch(() => {
        this.scheduleReconnect();
      });
    };
    window.addEventListener('online', this.onlineHandler);
  }

  private detachOnlineListener(): void {
    if (this.onlineHandler && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineHandler);
      this.onlineHandler = null;
    }
  }

  private resolveWsUrl(): string {
    const qs = new URLSearchParams({
      p2pToken: this.signalingToken,
    });
    if (this.wsEndpointUrl) {
      try {
        const parsed = new URL(this.wsEndpointUrl);
        parsed.searchParams.set('p2pToken', this.signalingToken);
        return parsed.toString();
      } catch {
        const cleaned = this.wsEndpointUrl.replace(/([?&])p2pToken=[^&]*/g, '$1').replace(/[?&]$/, '');
        const sep = cleaned.includes('?') ? '&' : '?';
        return `${cleaned}${sep}${qs.toString()}`;
      }
    }
    const resolved = resolveApiWsUrl(`/api/ws?${qs.toString()}`);
    if (resolved) return resolved;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}/api/ws?${qs.toString()}`;
  }

  async connect(): Promise<void> {
    this.closedByUser = false;
    this.revokedByServer = false;
    this.awaitingTokenRefresh = false;
    this.reconnectAttempt = 0;
    this.attachOnlineListener();
    await this.openSocket(true);
  }

  private openSocket(isInitial: boolean): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      // Ensure zero duplicate reconnect timers or lingering sockets before opening a new one
      if (this.reconnectTimer !== null) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.clearKeepAliveTimers();
      if (this.ws) {
        const prev = this.ws;
        this.ws = null;
        try {
          prev.onopen = null;
          prev.onmessage = null;
          prev.onerror = null;
          prev.onclose = null;
          if (
            prev.readyState === WebSocket.OPEN ||
            prev.readyState === WebSocket.CONNECTING
          ) {
            prev.close();
          }
        } catch {
          // ignore cleanup errors on superseded socket
        }
      }

      let settled = false;
      const url = this.resolveWsUrl();
      const ws = new WebSocket(url);
      this.ws = ws;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {
            // ignore
          }
          reject(new Error('Tempo limite ao conectar à sinalização P2P.'));
        }
      }, 6000);

      ws.onopen = () => {
        this.reconnectAttempt = 0;
        ws.send(
          JSON.stringify({
            type: 'p2p:join',
            roomName: this.roomName,
            channelId: this.channelId,
            peerId: this.peerId,
            token: this.signalingToken,
          }),
        );
      };

      ws.onmessage = (event) => {
        try {
          const parsed = JSON.parse(String(event.data || '{}')) as {
            type?: string;
            error?: string;
            envelope?: P2PSignalEnvelope;
          };
          if (parsed.type === 'pong') {
            if (this.pongTimeout !== null) {
              clearTimeout(this.pongTimeout);
              this.pongTimeout = null;
            }
            return;
          }
          if (parsed.type === 'p2p:joined') {
            const wasDisconnected = !this.connected;
            if (this.hasConnectedOnce && wasDisconnected) {
              this.reconnectCount += 1;
            }
            this.hasConnectedOnce = true;
            if (wasDisconnected || !this.stopPingInterval) {
              this.startKeepAlive(ws);
            }
            this.emitStatus(true);
            const queued = this.pendingOutgoing.splice(0);
            for (const env of queued) {
              this.sendRaw(env);
            }
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve();
            }
            return;
          }
          if (parsed.type === 'p2p:revoked') {
            this.revokedByServer = true;
            this.closedByUser = true;
            this.emitStatus(false);
            const reason =
              parsed.error ||
              'Seu acesso a esta transmissão foi encerrado porque a amizade foi removida.';
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(new Error(reason));
            }
            const revokedEnv: P2PSignalEnvelope = {
              kind: 'room-revoked',
              roomName: this.roomName,
              channelId: this.channelId,
              fromPeerId: 'server',
              fromRole: 'host',
              revoked: true,
              reason,
              sentAt: Date.now(),
            };
            for (const cb of this.listeners) {
              try {
                cb(revokedEnv);
              } catch {
                // ignore
              }
            }
            return;
          }
          if (parsed.type === 'p2p:error') {
            this.awaitingTokenRefresh = true;
            this.lastDisconnectReason = 'ws-signaling-auth-error';
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(
                new Error(parsed.error || 'Sinalização P2P não autorizada.'),
              );
            }
            return;
          }
          if (parsed.type === 'p2p:signal' && parsed.envelope) {
            const env = parsed.envelope;
            if (env.channelId !== this.channelId || env.roomName !== this.roomName) {
              this.onIngress?.(env.kind, 'room-or-channel-mismatch');
              return;
            }
            if (env.fromPeerId === this.peerId) {
              this.onIngress?.(env.kind, 'own-signal');
              return;
            }
            if (env.toPeerId && env.toPeerId !== this.peerId) {
              this.onIngress?.(env.kind, 'other-target');
              return;
            }
            this.onIngress?.(env.kind, this.listeners.size ? 'accepted' : 'no-listener');
            for (const cb of this.listeners) {
              try {
                cb(env);
              } catch {
                // ignore
              }
            }
          }
        } catch {
          // ignore malformed payload
        }
      };

      ws.onerror = () => {
        if (!settled && isInitial) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('Erro na conexão WebSocket de sinalização P2P.'));
        }
      };

      ws.onclose = (closeEvent) => {
        if (this.ws === ws) {
          this.clearKeepAliveTimers();
          if (!this.closedByUser) {
            this.lastDisconnectReason = closeEvent.reason
              ? `ws-close-${closeEvent.code}:${closeEvent.reason}`
              : `ws-close-${closeEvent.code || 'unknown'}`;
          }
          this.emitStatus(false);
        }
        if (closeEvent.code === 4004) {
          this.revokedByServer = true;
          this.closedByUser = true;
        } else if (closeEvent.code === 4003) {
          // Transient ticket rejection / room restart: pause reconnect loop until a fresh token arrives
          // (never permanently brick the transport with closedByUser = true).
          this.awaitingTokenRefresh = true;
        }
        if (!settled && isInitial) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('Conexão de sinalização P2P encerrada.'));
          return;
        }
        if (!this.closedByUser && !this.revokedByServer && !this.awaitingTokenRefresh && this.ws === ws) {
          this.scheduleReconnect();
        }
      };
    });
  }

  private sendRaw(envelope: P2PSignalEnvelope): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(
        JSON.stringify({
          type: 'p2p:signal',
          roomName: this.roomName,
          channelId: this.channelId,
          envelope,
        }),
      );
    } else {
      this.pendingOutgoing.push(envelope);
      if (this.pendingOutgoing.length > MAX_PENDING_OUTGOING) {
        this.pendingOutgoing.shift();
      }
    }
  }

  async send(envelope: P2PSignalEnvelope): Promise<void> {
    this.sendRaw(envelope);
  }

  async disconnect(): Promise<void> {
    this.closedByUser = true;
    this.detachOnlineListener();
    this.clearKeepAliveTimers();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.pendingOutgoing = [];
    this.emitStatus(false);
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      try {
        if (sock.readyState === WebSocket.OPEN) {
          sock.send(
            JSON.stringify({
              type: 'p2p:leave',
              roomName: this.roomName,
              channelId: this.channelId,
              peerId: this.peerId,
            }),
          );
        }
        sock.close();
      } catch {
        // ignore
      }
    }
    this.listeners.clear();
    this.statusListeners.clear();
  }
}

/**
 * Dual-bus signaling bridge (`hybrid-dual`) that runs Supabase Realtime Broadcast
 * AND the authenticated backend `/api/ws` WebSocket concurrently.
 *
 * Eliminates signaling split-brain: if one participant can only reach `/api/ws`
 * (e.g. corporate/mobile network blocking Supabase Realtime) while the other
 * connects to both, every SDP/ICE/hello signal is delivered cleanly and
 * deduplicated exactly once via `msgId`.
 */
export class DualBridgeSignalingTransport implements P2PSignalingTransport {
  readonly provider = 'hybrid-dual' as const;
  private readonly transports: P2PSignalingTransport[];
  private readonly peerId: string;
  private listeners = new Set<(env: P2PSignalEnvelope) => void>();
  private statusListeners = new Set<(connected: boolean) => void>();
  private unsubs: Array<() => void> = [];
  private connectedIndices = new Set<number>();
  private pendingOutgoing: P2PSignalEnvelope[] = [];
  private seenKeys = new Set<string>();
  private seenOrder: string[] = [];
  private retryTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private retryAttempts = new Map<number, number>();
  private closedByUser = false;
  private aggregateConnected = false;
  private msgSeq = 0;

  constructor(params: { peerId: string; transports: P2PSignalingTransport[] }) {
    this.peerId = params.peerId;
    this.transports = params.transports;
  }

  getConnectedTransportCount(): number {
    return this.connectedIndices.size;
  }

  updateSignalingToken(nextToken: string): void {
    for (const transport of this.transports) {
      transport.updateSignalingToken?.(nextToken);
    }
  }

  getDiagnostics(): P2PSignalingDiagnostics {
    let reconnectCount = 0;
    let lastDisconnectReason: string | null = null;
    for (const transport of this.transports) {
      const diag = transport.getDiagnostics?.();
      if (diag) {
        reconnectCount += diag.reconnectCount;
        if (diag.lastDisconnectReason) {
          lastDisconnectReason = diag.lastDisconnectReason;
        }
      }
    }
    return {
      connected: this.aggregateConnected,
      reconnectCount,
      lastDisconnectReason,
    };
  }

  onMessage(handler: (envelope: P2PSignalEnvelope) => void): () => void {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }

  onStatusChange(handler: (connected: boolean) => void): () => void {
    this.statusListeners.add(handler);
    return () => {
      this.statusListeners.delete(handler);
    };
  }

  private emitAggregateStatus(): void {
    const next = this.connectedIndices.size > 0;
    if (this.aggregateConnected === next) return;
    this.aggregateConnected = next;
    for (const cb of this.statusListeners) {
      try {
        cb(next);
      } catch {
        // ignore
      }
    }
  }

  private recordAndCheckDuplicate(env: P2PSignalEnvelope): boolean {
    const key = computeSignalDedupKey(env);
    if (this.seenKeys.has(key)) {
      return true;
    }
    this.seenKeys.add(key);
    this.seenOrder.push(key);
    if (this.seenOrder.length > MAX_SEEN_SIGNAL_KEYS) {
      const oldest = this.seenOrder.shift();
      if (oldest) this.seenKeys.delete(oldest);
    }
    return false;
  }

  private flushPendingToConnected(): void {
    if (this.connectedIndices.size === 0 || this.pendingOutgoing.length === 0) {
      return;
    }
    const queued = this.pendingOutgoing.splice(0);
    for (const env of queued) {
      void this.sendToConnected(env);
    }
  }

  private scheduleChildRetry(index: number): void {
    if (this.closedByUser || this.connectedIndices.has(index)) return;
    if (this.retryTimers.has(index)) return;
    const attempt = this.retryAttempts.get(index) ?? 0;
    const delay = Math.min(12_000, 1500 * Math.pow(1.7, attempt));
    this.retryAttempts.set(index, attempt + 1);
    const timer = setTimeout(() => {
      this.retryTimers.delete(index);
      if (this.closedByUser || this.connectedIndices.has(index)) return;
      const transport = this.transports[index];
      if (!transport) return;
      void transport
        .connect()
        .then(() => {
          if (this.closedByUser) return;
          this.retryAttempts.set(index, 0);
          this.connectedIndices.add(index);
          this.emitAggregateStatus();
          this.flushPendingToConnected();
        })
        .catch(() => {
          this.scheduleChildRetry(index);
        });
    }, delay);
    this.retryTimers.set(index, timer);
  }

  async connect(): Promise<void> {
    if (this.transports.length === 0) {
      throw new Error('Nenhum transporte de sinalização P2P disponível.');
    }
    this.closedByUser = false;

    this.transports.forEach((transport, index) => {
      const unsubMsg = transport.onMessage((env) => {
        if (this.closedByUser) return;
        if (this.recordAndCheckDuplicate(env)) return;
        for (const cb of this.listeners) {
          try {
            cb(env);
          } catch {
            // ignore
          }
        }
      });
      this.unsubs.push(unsubMsg);

      if (transport.onStatusChange) {
        const unsubStatus = transport.onStatusChange((isConnected) => {
          if (this.closedByUser) return;
          if (isConnected) {
            this.retryAttempts.set(index, 0);
            const timer = this.retryTimers.get(index);
            if (timer) {
              clearTimeout(timer);
              this.retryTimers.delete(index);
            }
            this.connectedIndices.add(index);
            this.emitAggregateStatus();
            this.flushPendingToConnected();
          } else {
            this.connectedIndices.delete(index);
            this.emitAggregateStatus();
            if (!this.closedByUser && this.connectedIndices.size === 0) {
              this.scheduleChildRetry(index);
            }
          }
        });
        this.unsubs.push(unsubStatus);
      }
    });

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let failures = 0;
      const errors: string[] = [];

      this.transports.forEach((transport, index) => {
        void transport
          .connect()
          .then(() => {
            if (this.closedByUser) return;
            this.retryAttempts.set(index, 0);
            this.connectedIndices.add(index);
            this.emitAggregateStatus();
            this.flushPendingToConnected();
            if (!settled) {
              settled = true;
              resolve();
            }
          })
          .catch((err) => {
            failures += 1;
            errors.push(
              `${transport.provider}: ${err instanceof Error ? err.message : String(err)}`,
            );
            if (!this.closedByUser) {
              this.scheduleChildRetry(index);
            }
            if (failures >= this.transports.length && !settled) {
              settled = true;
              reject(
                new Error(
                  `Falha em todos os canais de sinalização P2P (${errors.join(' | ')}).`,
                ),
              );
            }
          });
      });
    });
  }

  private async sendToConnected(envelope: P2PSignalEnvelope): Promise<void> {
    const active = Array.from(this.connectedIndices)
      .map((i) => this.transports[i])
      .filter((t): t is P2PSignalingTransport => Boolean(t));
    if (active.length === 0) {
      this.pendingOutgoing.push(envelope);
      if (this.pendingOutgoing.length > MAX_PENDING_OUTGOING) {
        this.pendingOutgoing.shift();
      }
      return;
    }
    await Promise.allSettled(active.map((t) => t.send(envelope)));
  }

  async send(envelope: P2PSignalEnvelope): Promise<void> {
    const stamped: P2PSignalEnvelope = envelope.msgId
      ? envelope
      : {
          ...envelope,
          msgId: `${this.peerId}-${Date.now()}-${++this.msgSeq}`,
        };
    await this.sendToConnected(stamped);
  }

  async disconnect(): Promise<void> {
    this.closedByUser = true;
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
    this.retryAttempts.clear();
    for (const unsub of this.unsubs) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    this.unsubs = [];
    this.connectedIndices.clear();
    this.pendingOutgoing = [];
    this.seenKeys.clear();
    this.seenOrder = [];
    this.emitAggregateStatus();
    await Promise.allSettled(this.transports.map((t) => t.disconnect()));
    this.listeners.clear();
    this.statusListeners.clear();
  }
}

/**
 * Connects using the dual-bus signaling bridge (`Supabase Realtime + /api/ws`)
 * whenever Supabase is configured so peers never suffer split-brain signaling.
 * Falls back cleanly to `/api/ws` alone when Supabase is not configured.
 */
export async function connectP2PSignalingTransport(params: {
  roomName: string;
  bootstrap: P2PSignalingBootstrap;
  wsEndpointUrl?: string;
  onIncoming?: (envelope: P2PSignalEnvelope) => void;
  onIngress?: (kind: string, decision: string) => void;
}): Promise<P2PSignalingTransport> {
  const { roomName, bootstrap, wsEndpointUrl } = params;

  const wsTransport = new BackendWebSocketSignalingTransport({
    roomName,
    channelId: bootstrap.channelId,
    peerId: bootstrap.peerId,
    signalingToken: bootstrap.signalingToken,
    wsEndpointUrl,
    onIngress: params.onIngress,
  });

  if (
    (bootstrap.signalingProvider === 'hybrid-dual' ||
      bootstrap.signalingProvider === 'supabase-realtime') &&
    isSupabaseConfigured()
  ) {
    const supaTransport = new SupabaseRealtimeSignalingTransport({
      roomName,
      channelId: bootstrap.channelId,
      peerId: bootstrap.peerId,
    });
    const dual = new DualBridgeSignalingTransport({
      peerId: bootstrap.peerId,
      transports: [supaTransport, wsTransport],
    });
    if (params.onIncoming) dual.onMessage(params.onIncoming);
    try { await dual.connect(); } catch (err) { if (params.onIncoming) await dual.disconnect(); throw err; }
    return dual;
  }

  if (params.onIncoming) wsTransport.onMessage(params.onIncoming);
  try { await wsTransport.connect(); } catch (err) { if (params.onIncoming) await wsTransport.disconnect(); throw err; }
  return wsTransport;
}
