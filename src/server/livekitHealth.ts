import crypto from 'node:crypto';
import type { P2PIceServerConfig, TurnConfigSource } from '../shared/types.ts';

export type LiveKitProbeOutcome =
  | 'ok'
  | 'bandwidth-exceeded'
  | 'auth-error'
  | 'unavailable';

export interface LiveKitProbeResult {
  outcome: LiveKitProbeOutcome;
  httpStatus: number | null;
  detail: string;
  checkedAt: number;
}

export interface ResolvedP2PIceResult {
  iceServers: P2PIceServerConfig[];
  hasTurn: boolean;
  hasTurnTls443: boolean;
  turnSource: TurnConfigSource;
  turnNotice: string | null;
}

const DEFAULT_PUBLIC_STUN_SERVERS: P2PIceServerConfig[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export const TURN_CONTINGENCY_NOTICE =
  'Conexão direta via STUN ativa (nenhum servidor TURN configurado no ambiente). Em redes móveis (4G/5G com CGNAT), NAT simétrico ou firewall restrito, configure credenciais reais de um servidor TURN (preferencialmente turns: na porta 443) nas variáveis de ambiente do servidor.';

/**
 * Classifies an HTTP status + body returned by LiveKit Cloud (/rtc/validate or RoomService)
 * without misclassifying client-side network/device failures as quota exhaustion.
 */
export function classifyLiveKitHttpFailure(
  status: number | null,
  rawBody: string,
): LiveKitProbeOutcome {
  const lower = (rawBody || '').toLowerCase();

  if (
    status === 429 ||
    lower.includes('bandwidth usage exceeded') ||
    lower.includes('bandwidth exceeded') ||
    lower.includes('quota exceeded') ||
    lower.includes('usage exceeded') ||
    lower.includes('limit exceeded') ||
    lower.includes('too many requests')
  ) {
    return 'bandwidth-exceeded';
  }

  if (status === 401 || status === 403) {
    return 'auth-error';
  }

  if (status !== null && status >= 200 && status < 300) {
    return 'ok';
  }

  return 'unavailable';
}

/**
 * Pre-flight backend probe against LiveKit's `/rtc/validate` endpoint.
 * Because browsers hide the real HTTP status code on WebSocket handshake failures,
 * the backend validates the signal endpoint directly and classifies 429 quota
 * exhaustion vs 5xx/timeout transient outages vs 401/403 credential errors.
 */
export async function probeLiveKitRtcValidate(params: {
  httpUrl: string;
  token: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<LiveKitProbeResult> {
  const { httpUrl, token, timeoutMs = 3500 } = params;
  const fetchFn = params.fetchImpl ?? fetch;
  const cleanBase = httpUrl.replace(/\/+$/, '');
  const validateUrl = `${cleanBase}/rtc/validate?access_token=${encodeURIComponent(
    token,
  )}&auto_subscribe=0&sdk=js&version=2.24.1&protocol=16`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchFn(validateUrl, {
        method: 'GET',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const bodyText = (await res.text().catch(() => '')).trim().slice(0, 300);
    const outcome = classifyLiveKitHttpFailure(res.status, bodyText);
    return {
      outcome,
      httpStatus: res.status,
      detail: bodyText || res.statusText || `HTTP ${res.status}`,
      checkedAt: Date.now(),
    };
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.name === 'AbortError'
          ? 'Tempo limite esgotado ao validar sinalização do LiveKit.'
          : err.message
        : 'Falha de rede ao contactar LiveKit.';
    return {
      outcome: 'unavailable',
      httpStatus: null,
      detail: msg,
      checkedAt: Date.now(),
    };
  }
}

function isTurnTls443Url(url: string): boolean {
  const lower = url.toLowerCase();
  return lower.startsWith('turns:') && /:443(\b|\?|$)/.test(lower);
}

/**
 * Assigns priority rank to ICE TURN URLs so TURN over TLS on port 443 is always
 * preferred first for maximum penetration across CGNAT, mobile carriers, and
 * restrictive corporate firewalls.
 */
function turnUrlPriorityRank(url: string): number {
  const lower = url.toLowerCase();
  if (isTurnTls443Url(lower) && lower.includes('transport=tcp')) return 0;
  if (isTurnTls443Url(lower)) return 1;
  if (lower.startsWith('turns:')) return 2;
  if (lower.startsWith('turn:') && /:443(\b|\?|$)/.test(lower)) return 3;
  if (lower.startsWith('turn:') && lower.includes('transport=tcp')) return 4;
  return 5;
}

export function sortTurnUrlsByPriority(urls: string[]): string[] {
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const raw of urls) {
    const trimmed = raw.trim();
    if (!trimmed || !/^turns?:/i.test(trimmed)) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    valid.push(trimmed);
  }
  return valid.sort((a, b) => turnUrlPriorityRank(a) - turnUrlPriorityRank(b));
}

/**
 * Generates standard RFC / coturn `use-auth-secret` ephemeral TURN credentials
 * (`username = "<expiry>:<peerId>"`, `credential = base64(HMAC-SHA1(secret, username))`).
 */
export function generateEphemeralTurnHmacCredentials(params: {
  sharedSecret: string;
  peerId?: string;
  ttlSeconds?: number;
  nowSec?: number;
}): { username: string; credential: string } {
  const ttl = Math.min(86_400, Math.max(300, Math.round(params.ttlSeconds ?? 3600)));
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const safePeer = (params.peerId || 'peer').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'peer';
  const username = `${nowSec + ttl}:${safePeer}`;
  const credential = crypto
    .createHmac('sha1', params.sharedSecret)
    .update(username)
    .digest('base64');
  return { username, credential };
}

function isSafeHttpsRestEndpoint(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^(fc|fd|fe80)/i.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function sanitizeRestIceServers(rawList: unknown): {
  turnEntries: P2PIceServerConfig[];
  hasTurnTls443: boolean;
} {
  if (!Array.isArray(rawList)) {
    return { turnEntries: [], hasTurnTls443: false };
  }
  const turnEntries: P2PIceServerConfig[] = [];
  let hasTurnTls443 = false;

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawUrls =
      typeof rec.urls === 'string'
        ? [rec.urls]
        : Array.isArray(rec.urls)
          ? rec.urls.filter((u): u is string => typeof u === 'string')
          : [];

    const sortedTurnUrls = sortTurnUrlsByPriority(rawUrls);
    if (sortedTurnUrls.length === 0) continue;

    if (sortedTurnUrls.some((u) => isTurnTls443Url(u))) {
      hasTurnTls443 = true;
    }

    const entry: P2PIceServerConfig = {
      urls: sortedTurnUrls.length === 1 ? sortedTurnUrls[0] : sortedTurnUrls,
    };
    if (typeof rec.username === 'string' && rec.username.trim()) {
      entry.username = rec.username.trim();
    }
    if (typeof rec.credential === 'string' && rec.credential.trim()) {
      entry.credential = rec.credential.trim();
    }
    turnEntries.push(entry);
  }

  // Sort entries so TLS 443 TURN servers appear first among TURN entries
  turnEntries.sort((a, b) => {
    const aFirst = Array.isArray(a.urls) ? a.urls[0] : a.urls;
    const bFirst = Array.isArray(b.urls) ? b.urls[0] : b.urls;
    return turnUrlPriorityRank(aFirst) - turnUrlPriorityRank(bFirst);
  });

  return { turnEntries, hasTurnTls443 };
}

/**
 * Inspects non-secret TURN availability from server environment variables.
 * Never fabricates TURN URLs or credentials.
 */
export function getConfiguredTurnStatus(
  env: NodeJS.ProcessEnv = process.env,
): {
  hasTurn: boolean;
  hasTurnTls443: boolean;
  turnSource: TurnConfigSource;
} {
  const cfKeyId = (env.CLOUDFLARE_TURN_KEY_ID || '').trim();
  const cfToken = (env.CLOUDFLARE_TURN_API_TOKEN || '').trim();
  if (cfKeyId && cfToken) {
    return { hasTurn: true, hasTurnTls443: true, turnSource: 'rest' };
  }

  const restUrl = (env.TURN_REST_API_URL || '').trim();
  if (restUrl && isSafeHttpsRestEndpoint(restUrl)) {
    return { hasTurn: true, hasTurnTls443: false, turnSource: 'rest' };
  }

  const syncRes = buildP2PIceServers(env);
  return {
    hasTurn: syncRes.hasTurn,
    hasTurnTls443: syncRes.hasTurnTls443,
    turnSource: syncRes.turnSource,
  };
}

/**
 * Synchronous ICE server builder (STUN first + optional static or HMAC coturn TURN).
 * Always places public STUN first so direct connections are attempted before relay,
 * and prioritizes TURN over TLS (port 443) when TURN URLs are configured.
 */
export function buildP2PIceServers(
  env: NodeJS.ProcessEnv = process.env,
  options?: { peerId?: string },
): ResolvedP2PIceResult {
  const servers: P2PIceServerConfig[] = DEFAULT_PUBLIC_STUN_SERVERS.map((s) => ({
    ...s,
  }));

  const rawTurnUrls = (env.TURN_URLS || env.LIVEKIT_TURN_URLS || '').trim();
  const turnSharedSecret = (env.TURN_SHARED_SECRET || '').trim();
  const turnUsername = (env.TURN_USERNAME || '').trim();
  const turnCredential = (env.TURN_CREDENTIAL || '').trim();
  const rawTtl = Number.parseInt((env.TURN_TTL_SECONDS || '').trim(), 10);
  const ttlSeconds = Number.isFinite(rawTtl) && rawTtl >= 300 ? rawTtl : 3600;

  let hasTurn = false;
  let hasTurnTls443 = false;
  let turnSource: TurnConfigSource = 'none';

  if (rawTurnUrls) {
    const sortedUrls = sortTurnUrlsByPriority(rawTurnUrls.split(','));
    if (sortedUrls.length > 0) {
      const turnEntry: P2PIceServerConfig = {
        urls: sortedUrls.length === 1 ? sortedUrls[0] : sortedUrls,
      };
      if (turnSharedSecret) {
        const creds = generateEphemeralTurnHmacCredentials({
          sharedSecret: turnSharedSecret,
          peerId: options?.peerId,
          ttlSeconds,
        });
        turnEntry.username = creds.username;
        turnEntry.credential = creds.credential;
        turnSource = 'hmac';
      } else {
        if (turnUsername) turnEntry.username = turnUsername;
        if (turnCredential) turnEntry.credential = turnCredential;
        turnSource = 'static';
      }
      servers.push(turnEntry);
      hasTurn = true;
      hasTurnTls443 = sortedUrls.some((u) => isTurnTls443Url(u));
    }
  }

  return {
    iceServers: servers,
    hasTurn,
    hasTurnTls443,
    turnSource,
    turnNotice: hasTurn ? null : TURN_CONTINGENCY_NOTICE,
  };
}

/**
 * Full async ICE server resolver supporting:
 * 1. Public STUN servers (always first — direct P2P attempted before TURN).
 * 2. Optional Cloudflare Calls TURN REST API (`CLOUDFLARE_TURN_KEY_ID` + `CLOUDFLARE_TURN_API_TOKEN`).
 * 3. Optional generic HTTPS TURN REST endpoint (`TURN_REST_API_URL` + optional `TURN_REST_API_KEY`).
 * 4. Optional `coturn` ephemeral HMAC (`TURN_URLS` + `TURN_SHARED_SECRET`) or static (`TURN_URLS` + `TURN_USERNAME` + `TURN_CREDENTIAL`).
 * Never invents fake TURN servers or credentials.
 */
export async function resolveP2PIceServers(params?: {
  env?: NodeJS.ProcessEnv;
  peerId?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<ResolvedP2PIceResult> {
  const env = params?.env ?? process.env;
  const fetchFn = params?.fetchImpl ?? fetch;
  const timeoutMs = params?.timeoutMs ?? 4000;
  const baseStun: P2PIceServerConfig[] = DEFAULT_PUBLIC_STUN_SERVERS.map((s) => ({
    ...s,
  }));

  const rawTtl = Number.parseInt((env.TURN_TTL_SECONDS || '').trim(), 10);
  const ttlSeconds =
    Number.isFinite(rawTtl) && rawTtl >= 300 ? Math.min(86_400, rawTtl) : 14_400;
  const leanStunWhenTurn: P2PIceServerConfig[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];

  // 1. Optional Cloudflare Calls / Realtime TURN REST API (server-side only)
  const cfKeyId = (env.CLOUDFLARE_TURN_KEY_ID || '').trim();
  const cfToken = (env.CLOUDFLARE_TURN_API_TOKEN || '').trim();
  if (cfKeyId && cfToken && /^[a-zA-Z0-9_-]{8,128}$/.test(cfKeyId)) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res: Response;
      try {
        res = await fetchFn(
          `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(cfKeyId)}/credentials/generate-ice-servers`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${cfToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ ttl: ttlSeconds }),
            signal: controller.signal,
          },
        );
      } finally {
        clearTimeout(timer);
      }
      if (res.ok) {
        const body = (await res.json()) as { iceServers?: unknown };
        const list = Array.isArray(body?.iceServers)
          ? body.iceServers
          : body?.iceServers && typeof body.iceServers === 'object'
            ? [body.iceServers]
            : [];
        const { turnEntries, hasTurnTls443 } = sanitizeRestIceServers(list);
        if (turnEntries.length > 0) {
          return {
            iceServers: [...leanStunWhenTurn, ...turnEntries],
            hasTurn: true,
            hasTurnTls443,
            turnSource: 'rest',
            turnNotice: null,
          };
        }
      } else {
        console.warn(
          `[BLACK STREAM] Cloudflare TURN API returned HTTP ${res.status}; falling back to STUN/alternate TURN.`,
        );
      }
    } catch {
      // Fall through cleanly to static/HMAC or STUN-only without logging secrets
    }
  }

  // 2. Optional Generic HTTPS TURN REST endpoint (e.g. Metered or custom provider)
  const restUrl = (env.TURN_REST_API_URL || '').trim();
  const restApiKey = (env.TURN_REST_API_KEY || '').trim();
  if (restUrl && isSafeHttpsRestEndpoint(restUrl)) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const headers: Record<string, string> = {
        Accept: 'application/json',
      };
      if (restApiKey) {
        headers.Authorization = `Bearer ${restApiKey}`;
      }
      let res: Response;
      try {
        res = await fetchFn(restUrl, {
          method: 'GET',
          headers,
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (res.ok) {
        const body = (await res.json()) as unknown;
        const list = Array.isArray(body)
          ? body
          : body && typeof body === 'object' && Array.isArray((body as { iceServers?: unknown }).iceServers)
            ? (body as { iceServers: unknown[] }).iceServers
            : [];
        const { turnEntries, hasTurnTls443 } = sanitizeRestIceServers(list);
        if (turnEntries.length > 0) {
          return {
            iceServers: [...baseStun, ...turnEntries],
            hasTurn: true,
            hasTurnTls443,
            turnSource: 'rest',
            turnNotice: null,
          };
        }
      }
    } catch {
      // Fall through cleanly to static/HMAC or STUN-only
    }
  }

  // 3. Static or ephemeral HMAC coturn TURN (or STUN-only if unconfigured)
  return buildP2PIceServers(env, { peerId: params?.peerId });
}

export interface P2PSignalingTicketPayload {
  roomName: string;
  channelId: string;
  peerId: string;
  role: 'host' | 'viewer';
  userId?: string;
  principalType?: 'user' | 'guest';
  inviteVersion?: number;
  exp: number;
}

const EPHEMERAL_FALLBACK_SIGNING_KEY = crypto.randomBytes(32);

function resolveSigningKey(overrideSecret?: string): Buffer {
  const raw = (
    overrideSecret ||
    process.env.SESSION_SECRET ||
    process.env.BLACK_STREAM_P2P_SECRET ||
    ''
  ).trim();
  if (raw) {
    return crypto.createHash('sha256').update(`bs-p2p:${raw}`).digest();
  }
  return EPHEMERAL_FALLBACK_SIGNING_KEY;
}

export function signP2PSignalingToken(
  payload: Omit<P2PSignalingTicketPayload, 'exp'>,
  options?: { ttlMs?: number; secret?: string },
): string {
  const ttlMs = options?.ttlMs ?? 4 * 60 * 60 * 1000;
  const full: P2PSignalingTicketPayload = {
    ...payload,
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', resolveSigningKey(options?.secret))
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyP2PSignalingToken(
  token: string | null | undefined,
  options?: { secret?: string },
): P2PSignalingTicketPayload | null {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (sig.includes('.')) return null;

  const expected = crypto
    .createHmac('sha256', resolveSigningKey(options?.secret))
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as Partial<P2PSignalingTicketPayload>;
    if (
      typeof parsed.roomName !== 'string' ||
      typeof parsed.channelId !== 'string' ||
      typeof parsed.peerId !== 'string' ||
      (parsed.role !== 'host' && parsed.role !== 'viewer') ||
      (parsed.userId !== undefined && typeof parsed.userId !== 'string') ||
      (parsed.principalType !== undefined &&
        parsed.principalType !== 'user' &&
        parsed.principalType !== 'guest') ||
      (parsed.inviteVersion !== undefined &&
        (typeof parsed.inviteVersion !== 'number' ||
          !Number.isFinite(parsed.inviteVersion) ||
          parsed.inviteVersion < 0)) ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp)
    ) {
      return null;
    }
    if (Date.now() > parsed.exp) {
      return null;
    }
    return parsed as P2PSignalingTicketPayload;
  } catch {
    return null;
  }
}
