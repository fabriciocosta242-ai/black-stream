/**
 * BLACK STREAM — Strict CORS & Origin Validation Policy
 *
 * Allows same-origin Web requests, the packaged Electron desktop origin
 * (`blackstream://app`), configured `APP_URL`, and explicit `CORS_ALLOWED_ORIGINS`.
 * Never reflects arbitrary unknown origins and never emits wildcard `*`.
 */

export const DESKTOP_APP_ORIGIN = 'blackstream://app';

export function normalizeCorsOrigin(rawValue: unknown): string | null {
  if (typeof rawValue !== 'string') return null;
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'null') {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin.toLowerCase();
    }
    if (parsed.protocol === 'blackstream:' && parsed.host.toLowerCase() === 'app') {
      return DESKTOP_APP_ORIGIN;
    }
    return null;
  } catch {
    return null;
  }
}

export function buildAllowedCorsOrigins(
  env: Record<string, string | undefined> = process.env,
): Set<string> {
  const allowed = new Set<string>([DESKTOP_APP_ORIGIN]);

  const appUrlOrigin = normalizeCorsOrigin(env.APP_URL);
  if (appUrlOrigin) {
    allowed.add(appUrlOrigin);
  }

  const rawExtra = String(env.CORS_ALLOWED_ORIGINS || '').trim();
  if (rawExtra) {
    for (const part of rawExtra.split(',')) {
      const normalized = normalizeCorsOrigin(part);
      if (normalized) {
        allowed.add(normalized);
      }
    }
  }

  if (env.NODE_ENV !== 'production') {
    allowed.add('http://localhost:3000');
    allowed.add('http://127.0.0.1:3000');
  }

  return allowed;
}

export function isOriginAllowedForHost(
  originHeader: string | undefined,
  requestHostHeader: string | undefined,
  allowedOrigins: ReadonlySet<string>,
): { allowed: boolean; normalizedOrigin: string | null } {
  if (!originHeader || typeof originHeader !== 'string') {
    return { allowed: false, normalizedOrigin: null };
  }

  const normalized = normalizeCorsOrigin(originHeader);
  if (!normalized) {
    return { allowed: false, normalizedOrigin: null };
  }

  if (allowedOrigins.has(normalized)) {
    return { allowed: true, normalizedOrigin: normalized };
  }

  const host = String(requestHostHeader || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (host) {
    try {
      const parsed = new URL(normalized);
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        parsed.host.toLowerCase() === host
      ) {
        return { allowed: true, normalizedOrigin: normalized };
      }
    } catch {
      return { allowed: false, normalizedOrigin: null };
    }
  }

  return { allowed: false, normalizedOrigin: null };
}
