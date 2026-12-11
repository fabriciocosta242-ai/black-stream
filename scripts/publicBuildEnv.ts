/**
 * BLACK STREAM — Public Build-Time Env Resolver (Web + Windows Electron)
 *
 * Reads ONLY explicitly whitelisted public frontend variables from Vite env files
 * (.env, .env.local, .env.<mode>, .env.<mode>.local) and process.env.
 *
 * Specifically hardens Windows builds against two silent pitfalls:
 *  1. UTF-8 BOM (\uFEFF) and UTF-16LE/BE files created by Windows Notepad or PowerShell,
 *     which cause Vite's built-in loadEnv() to drop the first or all VITE_* variables.
 *  2. Empty string env placeholders (e.g. VITE_BLACK_STREAM_API_URL="" in .env or shell)
 *     overriding a real URL configured in .env.production.local.
 *
 * SECURITY: Never reads or emits server-only secrets (SUPABASE_SERVICE_ROLE_KEY,
 * LiveKit secrets, TURN tokens, Pix keys, etc.).
 */
import fs from 'node:fs';
import path from 'node:path';

export interface PublicBuildEnv {
  apiBaseUrl: string | null;
  updateFeedUrl: string | null;
  supabaseUrl: string | null;
  supabasePublishableKey: string | null;
  supabaseAnonKey: string | null;
  loadedFromFiles: string[];
}

const ALLOWED_PUBLIC_KEYS = new Set([
  'VITE_BLACK_STREAM_API_URL',
  'VITE_BLACK_STREAM_UPDATE_URL',
  'VITE_SUPABASE_URL',
  'VITE_SUPABASE_PUBLISHABLE_KEY',
  'VITE_SUPABASE_ANON_KEY',
  'SUPABASE_URL',
  'SUPABASE_PUBLISHABLE_KEY',
  'SUPABASE_ANON_KEY',
]);

export function decodeEnvFileBuffer(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le').replace(/^\uFEFF/, '');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString('utf16le').replace(/^\uFEFF/, '');
  }
  // Heuristic: UTF-16LE without BOM (alternating NUL bytes)
  if (buf.length >= 4 && buf[1] === 0x00 && buf[3] === 0x00) {
    return buf.toString('utf16le').replace(/^\uFEFF/, '');
  }
  return buf.toString('utf8').replace(/^\uFEFF/, '');
}

export function parsePublicEnvContent(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const line = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trim()
      : trimmed;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = line.slice(0, eqIdx).trim().replace(/^\uFEFF/, '');
    if (!ALLOWED_PUBLIC_KEYS.has(key)) continue;

    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1).trim();
    } else {
      const commentIdx = value.search(/\s+#/);
      if (commentIdx !== -1) {
        value = value.slice(0, commentIdx).trim();
      }
    }

    if (value) {
      result[key] = value;
    }
  }

  return result;
}

export const OFFICIAL_PRODUCTION_API_URL = 'https://black-stream.ai.studio';

const DEPRECATED_PUBLIC_API_HOSTS = new Set(['black-stream.onrender.com']);

export function isDeprecatedPublicApiUrl(rawValue: unknown): boolean {
  if (typeof rawValue !== 'string') return false;
  const trimmed = rawValue.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return DEPRECATED_PUBLIC_API_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function normalizePublicHttpBaseUrl(rawValue: unknown): string | null {
  if (typeof rawValue !== 'string') return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (DEPRECATED_PUBLIC_API_HOSTS.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return null;
  }
}

export function normalizePublicHttpsUpdateUrl(rawValue: unknown): string | null {
  if (typeof rawValue !== 'string') return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.localhost')
    ) {
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return null;
  }
}

export function resolvePublicBuildEnv(
  mode: string,
  envDir: string,
  processEnv: Record<string, string | undefined> = process.env,
): PublicBuildEnv {
  const safeMode = String(mode || 'production').trim() || 'production';
  const fileOrder = [
    '.env',
    '.env.local',
    `.env.${safeMode}`,
    `.env.${safeMode}.local`,
  ];

  const merged: Record<string, string> = {};
  const loadedFromFiles: string[] = [];

  for (const fileName of fileOrder) {
    const fullPath = path.join(envDir, fileName);
    if (!fs.existsSync(fullPath)) continue;
    try {
      const buf = fs.readFileSync(fullPath);
      const parsed = parsePublicEnvContent(decodeEnvFileBuffer(buf));
      const keys = Object.keys(parsed);
      if (keys.length > 0) {
        loadedFromFiles.push(fileName);
        for (const key of keys) {
          if (parsed[key]) {
            merged[key] = parsed[key];
          }
        }
      }
    } catch {
      // Ignore unreadable env file
    }
  }

  // Non-empty process.env values take precedence over files (empty placeholders never override)
  for (const key of ALLOWED_PUBLIC_KEYS) {
    const envVal = typeof processEnv[key] === 'string' ? processEnv[key]!.trim() : '';
    if (envVal) {
      merged[key] = envVal;
    }
  }

  return {
    apiBaseUrl: normalizePublicHttpBaseUrl(merged.VITE_BLACK_STREAM_API_URL),
    updateFeedUrl: normalizePublicHttpsUpdateUrl(merged.VITE_BLACK_STREAM_UPDATE_URL),
    supabaseUrl: merged.VITE_SUPABASE_URL || merged.SUPABASE_URL || null,
    supabasePublishableKey:
      merged.VITE_SUPABASE_PUBLISHABLE_KEY ||
      merged.SUPABASE_PUBLISHABLE_KEY ||
      null,
    supabaseAnonKey:
      merged.VITE_SUPABASE_ANON_KEY || merged.SUPABASE_ANON_KEY || null,
    loadedFromFiles,
  };
}
