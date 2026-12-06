import crypto from 'node:crypto';

export const GUEST_STREAM_COOKIE_NAME = 'bs_guest_stream_session';

const GUEST_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const INVITE_CODE_LENGTH = 12; // 12 * 5 bits = 60 bits of entropy

export interface GuestStreamSession {
  guestSessionId: string;
  createdAt: number;
  lastSeenAt: number;
}

export interface GuestInviteGrant {
  principalKey: string; // 'g:<guestSessionId>' or 'u:<userId>'
  principalType: 'guest' | 'user';
  principalId: string;
  inviteVersion: number;
  grantedAt: number;
}

/**
 * Generates a high-entropy, cryptographically random invite code (60 bits of entropy)
 * using an unambiguous 32-character alphabet (no 0/O/1/I confusion).
 */
export function generateHighEntropyInviteCode(
  usedCodes: ReadonlySet<string> = new Set(),
): string {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const bytes = crypto.randomBytes(INVITE_CODE_LENGTH);
    let code = '';
    for (let i = 0; i < INVITE_CODE_LENGTH; i += 1) {
      code += INVITE_CODE_ALPHABET[bytes[i] % INVITE_CODE_ALPHABET.length];
    }
    if (!usedCodes.has(code)) {
      return code;
    }
  }
  return crypto.randomBytes(8).toString('hex').toUpperCase().slice(0, INVITE_CODE_LENGTH);
}

/**
 * Normalizes a user-supplied invite code (strips dashes, spaces, non-alphanumeric chars).
 */
export function normalizeInviteCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 24);
}

/**
 * Formats a normalized 12-char invite code as XXXX-XXXX-XXXX for readable display.
 */
export function formatInviteCode(code: string): string {
  const clean = normalizeInviteCode(code);
  if (clean.length === 12) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 12)}`;
  }
  return clean;
}

/**
 * Parses allowed invite expiration durations in minutes.
 * Returns null for "while live" (no fixed timeout), or clamped minutes [5..1440].
 */
export function normalizeInviteExpiresInMinutes(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '' || raw === 0) {
    return null;
  }
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(24 * 60, Math.max(5, Math.round(n)));
}

/**
 * Server-authoritative manager for unauthenticated guest streaming sessions.
 * Never trusts client-supplied identifiers: sessions are created on the server,
 * tracked in-memory with TTL, and authenticated via HMAC-SHA256 signed HttpOnly cookies.
 */
export class GuestStreamSessionManager {
  private readonly signingKey: Buffer;
  private readonly sessions = new Map<string, GuestStreamSession>();

  constructor(secretOverride?: string) {
    const envSecret = (
      secretOverride ||
      process.env.BLACK_STREAM_GUEST_SECRET ||
      process.env.SESSION_SECRET ||
      ''
    ).trim();
    this.signingKey = envSecret
      ? crypto.createHash('sha256').update(`bs-guest-stream:${envSecret}`).digest()
      : crypto.randomBytes(32);
  }

  private sign(guestSessionId: string): string {
    const sig = crypto
      .createHmac('sha256', this.signingKey)
      .update(guestSessionId)
      .digest('hex');
    return `${guestSessionId}.${sig}`;
  }

  issueSession(now = Date.now()): {
    session: GuestStreamSession;
    signedToken: string;
  } {
    this.pruneExpired(now);
    const guestSessionId = crypto.randomBytes(24).toString('hex');
    const session: GuestStreamSession = {
      guestSessionId,
      createdAt: now,
      lastSeenAt: now,
    };
    this.sessions.set(guestSessionId, session);
    return {
      session,
      signedToken: this.sign(guestSessionId),
    };
  }

  verifySignedToken(
    rawToken: string | null | undefined,
    now = Date.now(),
  ): GuestStreamSession | null {
    if (!rawToken || typeof rawToken !== 'string') return null;
    const dot = rawToken.indexOf('.');
    if (dot <= 0 || dot === rawToken.length - 1) return null;

    const guestSessionId = rawToken.slice(0, dot);
    const sig = rawToken.slice(dot + 1);
    if (!/^[a-f0-9]{48}$/.test(guestSessionId) || !/^[a-f0-9]{64}$/.test(sig)) {
      return null;
    }

    const expectedSig = crypto
      .createHmac('sha256', this.signingKey)
      .update(guestSessionId)
      .digest('hex');

    const sigBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (
      sigBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(sigBuf, expectedBuf)
    ) {
      return null;
    }

    const existing = this.sessions.get(guestSessionId);
    if (!existing) return null;

    if (now - existing.lastSeenAt > GUEST_SESSION_TTL_MS) {
      this.sessions.delete(guestSessionId);
      return null;
    }

    existing.lastSeenAt = now;
    return existing;
  }

  hasSession(guestSessionId: string): boolean {
    return this.sessions.has(guestSessionId);
  }

  buildSetCookieHeader(signedToken: string): string {
    return `${GUEST_STREAM_COOKIE_NAME}=${encodeURIComponent(
      signedToken,
    )}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${Math.floor(
      GUEST_SESSION_TTL_MS / 1000,
    )}`;
  }

  pruneExpired(now = Date.now()): void {
    for (const [id, sess] of this.sessions.entries()) {
      if (now - sess.lastSeenAt > GUEST_SESSION_TTL_MS) {
        this.sessions.delete(id);
      }
    }
  }

  clear(): void {
    this.sessions.clear();
  }
}

/**
 * Sliding-window rate limiter to protect guest invite redemption against brute-force guessing.
 */
export class InviteBruteForceLimiter {
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options?: { maxFailures?: number; windowMs?: number }) {
    this.maxFailures = options?.maxFailures ?? 8;
    this.windowMs = options?.windowMs ?? 5 * 60 * 1000;
  }

  check(
    clientKey: string,
    now = Date.now(),
  ): { allowed: boolean; retryAfterSeconds: number; remaining: number } {
    const cutoff = now - this.windowMs;
    const timestamps = (this.buckets.get(clientKey) || []).filter((t) => t > cutoff);
    if (timestamps.length === 0) {
      this.buckets.delete(clientKey);
      return { allowed: true, retryAfterSeconds: 0, remaining: this.maxFailures };
    }
    this.buckets.set(clientKey, timestamps);
    if (timestamps.length >= this.maxFailures) {
      const oldest = timestamps[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSeconds, remaining: 0 };
    }
    return {
      allowed: true,
      retryAfterSeconds: 0,
      remaining: Math.max(0, this.maxFailures - timestamps.length),
    };
  }

  recordFailure(clientKey: string, now = Date.now()): void {
    const cutoff = now - this.windowMs;
    const timestamps = (this.buckets.get(clientKey) || []).filter((t) => t > cutoff);
    timestamps.push(now);
    this.buckets.set(clientKey, timestamps);
    // Cap map growth under distributed scans
    if (this.buckets.size > 5000) {
      for (const [key, list] of this.buckets.entries()) {
        if (list.every((t) => t <= cutoff)) {
          this.buckets.delete(key);
        }
      }
    }
  }

  recordSuccess(clientKey: string): void {
    this.buckets.delete(clientKey);
  }

  clear(): void {
    this.buckets.clear();
  }
}
