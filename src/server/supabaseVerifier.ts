import {
  createHash,
  createHmac,
  createPublicKey,
  timingSafeEqual,
  verify as cryptoVerify,
  type JsonWebKey,
} from 'crypto';
import { validateSupabaseProjectUrl } from '../shared/supabaseUrl.ts';

export interface VerifiedSupabaseIdentity {
  id: string;
  email: string;
  name: string;
  username?: string;
  emailConfirmed: boolean;
  expiresAtSeconds?: number;
}

interface CachedVerifiedToken {
  identity: VerifiedSupabaseIdentity;
  expiresAt: number;
}

interface JwkDocument {
  keys?: Array<JsonWebKey & { kid?: string; alg?: string; use?: string }>;
}

const VERIFIED_TOKEN_TTL_MS = 30_000;
const JWKS_CACHE_TTL_MS = 10 * 60_000;
const JWKS_MIN_REFRESH_INTERVAL_MS = 15_000;
const tokenCache = new Map<string, CachedVerifiedToken>();

type TokenVerifierOverride = (
  token: string,
) => Promise<VerifiedSupabaseIdentity | null>;

type JwksFetcherOverride = (
  jwksUrl: string,
) => Promise<JwkDocument | null>;

let verifierOverride: TokenVerifierOverride | null = null;
let secondaryVerifier: TokenVerifierOverride | null = null;
let jwksFetcherOverride: JwksFetcherOverride | null = null;

interface CachedJwks {
  url: string;
  keys: Array<JsonWebKey & { kid?: string; alg?: string; use?: string }>;
  fetchedAt: number;
  expiresAt: number;
}

let cachedJwks: CachedJwks | null = null;

export function setSupabaseVerifierOverride(
  fn: TokenVerifierOverride | null,
): void {
  verifierOverride = fn;
  tokenCache.clear();
}

export function setSupabaseSecondaryVerifier(
  fn: TokenVerifierOverride | null,
): void {
  secondaryVerifier = fn;
}

export function setSupabaseJwksFetcherOverride(
  fn: JwksFetcherOverride | null,
): void {
  jwksFetcherOverride = fn;
  cachedJwks = null;
  tokenCache.clear();
}

export function clearSupabaseVerifierCaches(): void {
  tokenCache.clear();
  cachedJwks = null;
}

function stripWrappingQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function getServerSupabaseConfig(): {
  url: string;
  publishableKey: string;
  urlError: string | null;
} {
  const rawUrl = stripWrappingQuotes(
    String(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || ''),
  );
  const publishableKey = stripWrappingQuotes(
    String(
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
        process.env.SUPABASE_PUBLISHABLE_KEY ||
        process.env.VITE_SUPABASE_ANON_KEY ||
        process.env.SUPABASE_ANON_KEY ||
        '',
    ),
  );
  const check = validateSupabaseProjectUrl(rawUrl);
  return {
    url: check.ok ? check.normalizedUrl : '',
    publishableKey,
    urlError: rawUrl && !check.ok ? (check.error ?? 'VITE_SUPABASE_URL inválida.') : null,
  };
}

export function isServerSupabaseConfigured(): boolean {
  const { url, publishableKey } = getServerSupabaseConfig();
  return Boolean(url && publishableKey);
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4;
    const padded = pad ? normalized + '='.repeat(4 - pad) : normalized;
    const text = Buffer.from(padded, 'base64').toString('utf8');
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function decodeBase64UrlBuffer(segment: string): Buffer | null {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalized.length % 4;
    const padded = pad ? normalized + '='.repeat(4 - pad) : normalized;
    return Buffer.from(padded, 'base64');
  } catch {
    return null;
  }
}

/**
 * Extracts the `exp` claim (Unix seconds) from a JWT payload for TTL capping only.
 * Never trusts or authenticates a token based on decoded claims alone.
 */
export function readJwtExpSeconds(token: string): number | null {
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;
  const payload = decodeBase64UrlJson<{ exp?: unknown }>(parts[1]);
  if (
    payload &&
    typeof payload.exp === 'number' &&
    Number.isFinite(payload.exp) &&
    payload.exp > 0
  ) {
    return Math.floor(payload.exp);
  }
  return null;
}

export function normalizeSupabaseUserPayload(payload: {
  id?: string;
  email?: string | null;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
  app_metadata?: { provider?: string } | null;
  user_metadata?: Record<string, unknown> | null;
} | null | undefined): VerifiedSupabaseIdentity | null {
  if (!payload?.id || typeof payload.id !== 'string') {
    return null;
  }

  const meta = payload.user_metadata ?? {};
  const email = typeof payload.email === 'string' ? payload.email : '';
  const rawName =
    typeof meta.name === 'string' && meta.name.trim()
      ? meta.name.trim()
      : typeof meta.full_name === 'string' && meta.full_name.trim()
        ? meta.full_name.trim()
        : email.split('@')[0] || 'Usuário';
  const rawUsername =
    typeof meta.username === 'string' && meta.username.trim()
      ? meta.username.trim()
      : undefined;
  const emailConfirmed = Boolean(
    payload.email_confirmed_at ||
      payload.confirmed_at ||
      payload.app_metadata?.provider === 'google',
  );

  return {
    id: payload.id,
    email,
    name: rawName,
    username: rawUsername,
    emailConfirmed,
  };
}

const REVOKED_AUTH_ERROR_CODES = new Set([
  'session_not_found',
  'session_expired',
  'user_banned',
  'user_not_found',
]);

async function fetchSupabaseUserOnce(
  url: string,
  publishableKey: string,
  trimmedToken: string,
): Promise<{
  identity: VerifiedSupabaseIdentity | null;
  retryable: boolean;
  explicitlyRevoked: boolean;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(`${url}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${trimmedToken}`,
      },
      signal: controller.signal,
    });
    if (res.ok) {
      const payload = (await res.json()) as {
        id?: string;
        email?: string;
        email_confirmed_at?: string | null;
        confirmed_at?: string | null;
        app_metadata?: { provider?: string };
        user_metadata?: Record<string, unknown>;
      };
      return {
        identity: normalizeSupabaseUserPayload(payload),
        retryable: false,
        explicitlyRevoked: false,
      };
    }

    let errorCode = '';
    try {
      const errBody = (await res.json()) as {
        error_code?: unknown;
        code?: unknown;
      };
      if (typeof errBody?.error_code === 'string') {
        errorCode = errBody.error_code.trim().toLowerCase();
      }
    } catch {
      // ignore non-JSON error body
    }

    const explicitlyRevoked =
      (res.status === 401 || res.status === 403) &&
      REVOKED_AUTH_ERROR_CODES.has(errorCode);
    const retryable = res.status >= 500 || res.status === 429;
    return { identity: null, retryable, explicitlyRevoked };
  } catch {
    return { identity: null, retryable: true, explicitlyRevoked: false };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSupabaseJwks(
  supabaseUrl: string,
  forceRefresh = false,
): Promise<Array<JsonWebKey & { kid?: string; alg?: string; use?: string }>> {
  const jwksUrl = `${supabaseUrl}/auth/v1/.well-known/jwks.json`;
  const now = Date.now();

  if (
    cachedJwks &&
    cachedJwks.url === jwksUrl &&
    (!forceRefresh || now - cachedJwks.fetchedAt < JWKS_MIN_REFRESH_INTERVAL_MS) &&
    cachedJwks.expiresAt > now
  ) {
    return cachedJwks.keys;
  }

  let doc: JwkDocument | null = null;
  if (jwksFetcherOverride) {
    try {
      doc = await jwksFetcherOverride(jwksUrl);
    } catch {
      doc = null;
    }
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch(jwksUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (res.ok) {
        doc = (await res.json()) as JwkDocument;
      }
    } catch {
      doc = null;
    } finally {
      clearTimeout(timer);
    }
  }

  const keys = Array.isArray(doc?.keys) ? doc.keys : [];
  if (keys.length > 0) {
    cachedJwks = {
      url: jwksUrl,
      keys,
      fetchedAt: now,
      expiresAt: now + JWKS_CACHE_TTL_MS,
    };
    return keys;
  }

  return cachedJwks && cachedJwks.url === jwksUrl ? cachedJwks.keys : [];
}

function verifySignatureWithJwk(
  alg: string,
  signingInput: Buffer,
  signature: Buffer,
  jwk: JsonWebKey & { kid?: string; alg?: string; use?: string },
): boolean {
  try {
    const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
    if (alg === 'ES256') {
      return cryptoVerify(
        'sha256',
        signingInput,
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        signature,
      );
    }
    if (alg === 'ES384') {
      return cryptoVerify(
        'sha384',
        signingInput,
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        signature,
      );
    }
    if (alg === 'ES512') {
      return cryptoVerify(
        'sha512',
        signingInput,
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        signature,
      );
    }
    if (alg === 'RS256') {
      return cryptoVerify('sha256', signingInput, publicKey, signature);
    }
    if (alg === 'RS384') {
      return cryptoVerify('sha384', signingInput, publicKey, signature);
    }
    if (alg === 'RS512') {
      return cryptoVerify('sha512', signingInput, publicKey, signature);
    }
    if (alg === 'EdDSA') {
      return cryptoVerify(null, signingInput, publicKey, signature);
    }
    return false;
  } catch {
    return false;
  }
}

const ALLOWED_ASYMMETRIC_JWT_ALGS = new Set([
  'ES256',
  'ES384',
  'ES512',
  'RS256',
  'RS384',
  'RS512',
  'EdDSA',
]);

/**
 * Authoritative asymmetric cryptographic verification against the configured
 * Supabase project's public JWKS (`${supabaseUrl}/auth/v1/.well-known/jwks.json`).
 * Requires zero API keys and works identically for all authenticated users
 * (owner/ADM and regular accounts) in both preview and published production.
 */
async function verifySupabaseJwtViaJwks(
  supabaseUrl: string,
  trimmedToken: string,
): Promise<VerifiedSupabaseIdentity | null> {
  const parts = trimmedToken.split('.');
  if (parts.length !== 3) return null;

  const header = decodeBase64UrlJson<{
    alg?: unknown;
    kid?: unknown;
    typ?: unknown;
  }>(parts[0]);
  const payload = decodeBase64UrlJson<{
    sub?: unknown;
    email?: unknown;
    iss?: unknown;
    aud?: unknown;
    role?: unknown;
    exp?: unknown;
    nbf?: unknown;
    app_metadata?: { provider?: string } | null;
    user_metadata?: Record<string, unknown> | null;
  }>(parts[1]);
  const signature = decodeBase64UrlBuffer(parts[2]);

  if (!header || !payload || !signature || signature.length === 0) {
    return null;
  }

  const alg = typeof header.alg === 'string' ? header.alg : '';
  if (!ALLOWED_ASYMMETRIC_JWT_ALGS.has(alg)) {
    return null;
  }

  const expectedIss = `${supabaseUrl}/auth/v1`;
  if (typeof payload.iss !== 'string' || payload.iss.replace(/\/+$/, '') !== expectedIss) {
    return null;
  }

  const audOk =
    payload.aud === 'authenticated' ||
    (Array.isArray(payload.aud) && payload.aud.includes('authenticated'));
  if (!audOk) {
    return null;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= nowSec - 5) {
    return null;
  }
  if (typeof payload.nbf === 'number' && Number.isFinite(payload.nbf) && payload.nbf > nowSec + 30) {
    return null;
  }
  if (typeof payload.sub !== 'string' || !payload.sub.trim()) {
    return null;
  }

  const kid = typeof header.kid === 'string' ? header.kid : null;
  let keys = await fetchSupabaseJwks(supabaseUrl, false);
  let matchingKeys = kid
    ? keys.filter((k) => k.kid === kid)
    : keys.filter((k) => !k.alg || k.alg === alg);

  if (matchingKeys.length === 0 && kid) {
    keys = await fetchSupabaseJwks(supabaseUrl, true);
    matchingKeys = keys.filter((k) => k.kid === kid);
  }
  if (matchingKeys.length === 0) {
    return null;
  }

  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
  const verified = matchingKeys.some((jwk) =>
    verifySignatureWithJwk(alg, signingInput, signature, jwk),
  );
  if (!verified) {
    return null;
  }

  const normalized = normalizeSupabaseUserPayload({
    id: payload.sub.trim(),
    email: typeof payload.email === 'string' ? payload.email : '',
    email_confirmed_at:
      payload.user_metadata?.email_verified === true ||
      payload.app_metadata?.provider === 'google' ||
      typeof payload.email === 'string'
        ? new Date().toISOString()
        : null,
    app_metadata: payload.app_metadata ?? null,
    user_metadata: payload.user_metadata ?? null,
  });
  if (!normalized) return null;

  return {
    ...normalized,
    expiresAtSeconds: Math.floor(payload.exp),
  };
}

function verifySupabaseJwtViaHmac(
  supabaseUrl: string,
  trimmedToken: string,
): VerifiedSupabaseIdentity | null {
  const jwtSecret = stripWrappingQuotes(String(process.env.SUPABASE_JWT_SECRET || ''));
  if (!jwtSecret || jwtSecret.length < 16) return null;

  const parts = trimmedToken.split('.');
  if (parts.length !== 3) return null;

  const header = decodeBase64UrlJson<{ alg?: unknown }>(parts[0]);
  const payload = decodeBase64UrlJson<{
    sub?: unknown;
    email?: unknown;
    iss?: unknown;
    aud?: unknown;
    exp?: unknown;
    nbf?: unknown;
    app_metadata?: { provider?: string } | null;
    user_metadata?: Record<string, unknown> | null;
  }>(parts[1]);
  const signature = decodeBase64UrlBuffer(parts[2]);
  if (!header || !payload || !signature || signature.length === 0) return null;
  if (header.alg !== 'HS256') return null;

  const expectedIss = `${supabaseUrl}/auth/v1`;
  if (typeof payload.iss !== 'string' || payload.iss.replace(/\/+$/, '') !== expectedIss) {
    return null;
  }

  const audOk =
    payload.aud === 'authenticated' ||
    (Array.isArray(payload.aud) && payload.aud.includes('authenticated'));
  if (!audOk) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= nowSec - 5) {
    return null;
  }
  if (typeof payload.nbf === 'number' && Number.isFinite(payload.nbf) && payload.nbf > nowSec + 30) {
    return null;
  }
  if (typeof payload.sub !== 'string' || !payload.sub.trim()) {
    return null;
  }

  const expectedSig = createHmac('sha256', jwtSecret)
    .update(`${parts[0]}.${parts[1]}`)
    .digest();
  if (
    signature.length !== expectedSig.length ||
    !timingSafeEqual(signature, expectedSig)
  ) {
    return null;
  }

  const normalized = normalizeSupabaseUserPayload({
    id: payload.sub.trim(),
    email: typeof payload.email === 'string' ? payload.email : '',
    email_confirmed_at:
      payload.user_metadata?.email_verified === true ||
      payload.app_metadata?.provider === 'google' ||
      typeof payload.email === 'string'
        ? new Date().toISOString()
        : null,
    app_metadata: payload.app_metadata ?? null,
    user_metadata: payload.user_metadata ?? null,
  });
  if (!normalized) return null;

  return {
    ...normalized,
    expiresAtSeconds: Math.floor(payload.exp),
  };
}

export async function verifySupabaseAccessToken(
  token: string,
): Promise<VerifiedSupabaseIdentity | null> {
  const trimmed = token.trim();
  if (!trimmed || trimmed.length < 20 || trimmed.length > 8192) {
    return null;
  }

  if (verifierOverride) {
    return verifierOverride(trimmed);
  }

  const cacheKey = hashToken(trimmed);
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.identity;
  }
  tokenCache.delete(cacheKey);

  const { url, publishableKey } = getServerSupabaseConfig();
  let identity: VerifiedSupabaseIdentity | null = null;
  let explicitlyRevoked = false;

  if (url && publishableKey) {
    let attempt = await fetchSupabaseUserOnce(url, publishableKey, trimmed);
    if (!attempt.identity && attempt.retryable) {
      attempt = await fetchSupabaseUserOnce(url, publishableKey, trimmed);
    }
    identity = attempt.identity;
    explicitlyRevoked = attempt.explicitlyRevoked;
  }

  // Authoritative server-side fallback (e.g. service client auth.getUser(token))
  // when publishable-key verification is unavailable or hit a transient/key edge case.
  if (!identity && !explicitlyRevoked && secondaryVerifier) {
    try {
      identity = await secondaryVerifier(trimmed);
    } catch {
      identity = null;
    }
  }

  // Authoritative asymmetric JWKS cryptographic verification against the configured
  // Supabase project (works in production even if publishable/service keys are absent
  // from runtime process.env or GoTrue /auth/v1/user is temporarily unreachable).
  if (!identity && !explicitlyRevoked && url) {
    identity = await verifySupabaseJwtViaJwks(url, trimmed);
  }

  // Optional authoritative HS256 verification if SUPABASE_JWT_SECRET is configured on server
  // (covers legacy Supabase projects still signing access tokens with HS256).
  if (!identity && !explicitlyRevoked && url) {
    identity = verifySupabaseJwtViaHmac(url, trimmed);
  }

  if (!identity) {
    return null;
  }

  const expSec = identity.expiresAtSeconds ?? readJwtExpSeconds(trimmed);
  const maxCacheUntil = expSec
    ? Math.min(Date.now() + VERIFIED_TOKEN_TTL_MS, expSec * 1000)
    : Date.now() + VERIFIED_TOKEN_TTL_MS;

  if (maxCacheUntil <= Date.now()) {
    return null;
  }

  const resolvedIdentity: VerifiedSupabaseIdentity = {
    ...identity,
    expiresAtSeconds: expSec ?? undefined,
  };

  if (tokenCache.size > 500) {
    tokenCache.clear();
  }
  tokenCache.set(cacheKey, {
    identity: resolvedIdentity,
    expiresAt: maxCacheUntil,
  });

  return resolvedIdentity;
}
