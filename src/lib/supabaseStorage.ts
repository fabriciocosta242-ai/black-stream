import { useEffect, useState } from 'react';
import type { MediaAssetKind, MediaVariantRole } from './image4k';
import { buildMediaVariantUrl } from './image4k';
import {
  getStoredSupabaseUserIdSync,
  getSupabaseClient,
  isSupabaseKeepSignedIn,
} from './supabaseClient';

export const SUPABASE_MEDIA_BUCKET = 'blackstream-media';
export const SIGNED_MEDIA_CACHE_STORAGE_KEY = 'black_stream_signed_media_cache_v1';
const SUPABASE_MEDIA_PREFIX = `sb://${SUPABASE_MEDIA_BUCKET}/`;
const SIGNED_URL_TTL_SECONDS = 3600;
const SIGNED_URL_CACHE_MS = 45 * 60 * 1000;
const MAX_PERSISTED_SIGNED_URLS = 32;
const SAFE_SUPABASE_SIGNED_URL_RE =
  /^https:\/\/[a-zA-Z0-9.-]+\/storage\/v1\/object\/(?:sign|public)\/blackstream-media\/[^"'<>\s]+$/;

interface CachedSignedUrl {
  signedUrl: string;
  expiresAt: number;
}

const signedUrlCache = new Map<string, CachedSignedUrl>();
let lastCacheUserId: string | null = null;

function readPersistedSignedUrlMap(): Record<string, CachedSignedUrl> {
  if (typeof window === 'undefined') return {};
  const storages: Storage[] = [];
  try {
    storages.push(window.sessionStorage);
  } catch {
    // ignore
  }
  try {
    storages.push(window.localStorage);
  } catch {
    // ignore
  }
  const now = Date.now();
  const merged: Record<string, CachedSignedUrl> = {};
  for (const storage of storages) {
    try {
      const raw = storage.getItem(SIGNED_MEDIA_CACHE_STORAGE_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      for (const [k, entry] of Object.entries(parsed as Record<string, unknown>)) {
        if (merged[k]) continue;
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as Partial<CachedSignedUrl>;
        if (
          typeof rec.signedUrl === 'string' &&
          SAFE_SUPABASE_SIGNED_URL_RE.test(rec.signedUrl) &&
          typeof rec.expiresAt === 'number' &&
          rec.expiresAt > now
        ) {
          merged[k] = {
            signedUrl: rec.signedUrl,
            expiresAt: rec.expiresAt,
          };
        }
      }
    } catch {
      // Ignore corrupt cache storage
    }
  }
  return merged;
}

function writePersistedSignedUrlEntry(
  cacheKey: string,
  entry: CachedSignedUrl,
): void {
  if (typeof window === 'undefined') return;
  if (!SAFE_SUPABASE_SIGNED_URL_RE.test(entry.signedUrl)) return;
  const persistent = isSupabaseKeepSignedIn();
  const primary = persistent ? window.localStorage : window.sessionStorage;
  const secondary = persistent ? window.sessionStorage : window.localStorage;
  try {
    secondary.removeItem(SIGNED_MEDIA_CACHE_STORAGE_KEY);
  } catch {
    // ignore
  }
  try {
    const existing = readPersistedSignedUrlMap();
    existing[cacheKey] = entry;
    const now = Date.now();
    const validEntries = Object.entries(existing)
      .filter(([, v]) => v.expiresAt > now)
      .sort((a, b) => b[1].expiresAt - a[1].expiresAt)
      .slice(0, MAX_PERSISTED_SIGNED_URLS);
    primary.setItem(
      SIGNED_MEDIA_CACHE_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(validEntries)),
    );
  } catch {
    // Ignore storage quota failure
  }
}

function clearPersistedSignedUrlStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(SIGNED_MEDIA_CACHE_STORAGE_KEY);
  } catch {
    // ignore
  }
  try {
    window.sessionStorage.removeItem(SIGNED_MEDIA_CACHE_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function removePersistedSignedUrlKeys(keysToRemove: string[]): void {
  if (typeof window === 'undefined' || keysToRemove.length === 0) return;
  const removeSet = new Set(keysToRemove);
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
      const raw = storage.getItem(SIGNED_MEDIA_CACHE_STORAGE_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Record<string, CachedSignedUrl>;
      if (!parsed || typeof parsed !== 'object') continue;
      let changed = false;
      for (const k of Object.keys(parsed)) {
        if (removeSet.has(k)) {
          delete parsed[k];
          changed = true;
        }
      }
      if (changed) {
        storage.setItem(SIGNED_MEDIA_CACHE_STORAGE_KEY, JSON.stringify(parsed));
      }
    } catch {
      // ignore
    }
  }
}

function syncCacheOwner(userId: string | null): void {
  if (lastCacheUserId !== userId) {
    signedUrlCache.clear();
    if (lastCacheUserId !== null || userId === null) {
      clearPersistedSignedUrlStorage();
    }
    lastCacheUserId = userId;
  }
}

export function isSupabaseMediaRef(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(SUPABASE_MEDIA_PREFIX);
}

export function extractSupabaseObjectPath(
  refOrPath: string | null | undefined,
): string | null {
  if (!refOrPath || typeof refOrPath !== 'string') return null;
  if (refOrPath.startsWith(SUPABASE_MEDIA_PREFIX)) {
    const path = refOrPath.slice(SUPABASE_MEDIA_PREFIX.length).trim();
    return isSafeUserObjectPath(path) ? path : null;
  }
  return null;
}

export function isSafeUserObjectPath(objectPath: string): boolean {
  if (!objectPath || objectPath.includes('..') || objectPath.startsWith('/')) {
    return false;
  }
  return /^[a-zA-Z0-9_-]+\/(avatar|banner|background|chatbg)\/[a-zA-Z0-9_.-]+\.(png|jpg|jpeg|webp|avif)$/i.test(
    objectPath,
  );
}

export function assertUserOwnsStoragePath(
  userId: string,
  objectPath: string,
): void {
  if (!userId || !isSafeUserObjectPath(objectPath)) {
    throw new Error('Caminho de arquivo inválido para armazenamento.');
  }
  if (!objectPath.startsWith(`${userId}/`)) {
    throw new Error(
      'Permissão negada: não é permitido gravar ou remover arquivos na pasta de outro usuário.',
    );
  }
}

function mimeToExt(mime: string): 'png' | 'jpg' | 'webp' | 'avif' {
  const lower = mime.toLowerCase();
  if (lower.includes('png')) return 'png';
  if (lower.includes('avif')) return 'avif';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  return 'webp';
}

export function buildSupabaseMediaRef(objectPath: string): string {
  return `${SUPABASE_MEDIA_PREFIX}${objectPath}`;
}

export function buildUserMediaObjectPath(params: {
  userId: string;
  kind: MediaAssetKind | 'chatbg';
  assetId: string;
  variant: MediaVariantRole;
  ext: string;
}): string {
  const safeUid = params.userId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safeAssetId = params.assetId.replace(/[^a-zA-Z0-9_-]/g, '');
  const safeExt = params.ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'webp';
  const suffix =
    params.variant === 'full'
      ? ''
      : params.variant === 'medium'
        ? '_m'
        : params.variant === 'thumb'
          ? '_t'
          : '_orig';
  return `${safeUid}/${params.kind}/${safeAssetId}${suffix}.${safeExt}`;
}

function getRandomAssetId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function uploadMediaVariantsToSupabase(params: {
  userId: string;
  kind: MediaAssetKind | 'chatbg';
  fullBlob: Blob;
  originalBlob?: Blob | null;
  mediumBlob?: Blob | null;
  thumbBlob?: Blob | null;
  previousRef?: string | null;
}): Promise<{ ref: string; uploadedPaths: string[] }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    throw new Error('Supabase não está configurado neste ambiente.');
  }
  const { userId, kind, fullBlob, originalBlob, mediumBlob, thumbBlob } = params;
  const assetId = `${kind}_${getRandomAssetId()}`;
  const fullExt = mimeToExt(fullBlob.type || 'image/webp');
  const fullPath = buildUserMediaObjectPath({
    userId,
    kind,
    assetId,
    variant: 'full',
    ext: fullExt,
  });
  assertUserOwnsStoragePath(userId, fullPath);

  const storage = supabase.storage.from(SUPABASE_MEDIA_BUCKET);

  const { error: fullErr } = await storage.upload(fullPath, fullBlob, {
    contentType: fullBlob.type || 'image/webp',
    upsert: true,
    cacheControl: '31536000',
  });
  if (fullErr) {
    throw new Error(`Falha ao enviar mídia para o Supabase: ${fullErr.message}`);
  }

  const uploadedPaths = [fullPath];

  const secondaryTasks: Array<{ variant: MediaVariantRole; blob: Blob }> = [];
  if (originalBlob) {
    secondaryTasks.push({ variant: 'original', blob: originalBlob });
  }
  if (mediumBlob) {
    secondaryTasks.push({ variant: 'medium', blob: mediumBlob });
  }
  if (thumbBlob) {
    secondaryTasks.push({ variant: 'thumb', blob: thumbBlob });
  }

  await Promise.all(
    secondaryTasks.map(async (item) => {
      const itemPath = buildUserMediaObjectPath({
        userId,
        kind,
        assetId,
        variant: item.variant,
        ext: mimeToExt(item.blob.type || fullBlob.type || 'image/webp'),
      });
      assertUserOwnsStoragePath(userId, itemPath);
      const { error } = await storage.upload(itemPath, item.blob, {
        contentType: item.blob.type || 'image/webp',
        upsert: true,
        cacheControl: '31536000',
      });
      if (!error) {
        uploadedPaths.push(itemPath);
      }
    }),
  );

  // Best-effort cleanup of previous file variants in the same user's folder
  if (params.previousRef && isSupabaseMediaRef(params.previousRef)) {
    void deleteSupabaseMediaRef(userId, params.previousRef).catch(() => null);
  }

  return {
    ref: buildSupabaseMediaRef(fullPath),
    uploadedPaths,
  };
}

export async function deleteSupabaseMediaRef(
  userId: string,
  ref: string | null | undefined,
): Promise<void> {
  if (!ref || !isSupabaseMediaRef(ref)) return;
  const supabase = getSupabaseClient();
  if (!supabase) return;

  const basePath = extractSupabaseObjectPath(ref);
  if (!basePath) return;
  assertUserOwnsStoragePath(userId, basePath);

  const stem = basePath.replace(/\.[^.]+$/, '');
  const ext = basePath.split('.').pop() || 'webp';
  const candidates = Array.from(
    new Set([
      basePath,
      `${stem}_m.${ext}`,
      `${stem}_t.${ext}`,
      `${stem}_orig.${ext}`,
      `${stem}_m.webp`,
      `${stem}_t.webp`,
      `${stem}_orig.png`,
      `${stem}_orig.jpg`,
    ]),
  ).filter((p) => p.startsWith(`${userId}/`));

  const removedCacheKeys: string[] = [];
  for (const c of candidates) {
    signedUrlCache.delete(c);
    signedUrlCache.delete(`${userId}:${c}`);
    removedCacheKeys.push(`${userId}:${c}`);
  }
  removePersistedSignedUrlKeys(removedCacheKeys);

  if (candidates.length > 0) {
    await supabase.storage.from(SUPABASE_MEDIA_BUCKET).remove(candidates);
  }
}

export async function resolveSupabaseMediaUrl(
  rawUrl: string | null | undefined,
  variant: MediaVariantRole = 'full',
): Promise<string | null> {
  if (!rawUrl) return null;
  if (!isSupabaseMediaRef(rawUrl)) {
    return variant === 'full' ? rawUrl : buildMediaVariantUrl(rawUrl, variant);
  }

  const supabase = getSupabaseClient();
  if (!supabase) return null;

  const { data: sessionData } = await supabase.auth.getSession();
  const activeUserId = sessionData.session?.user?.id ?? null;
  if (!activeUserId) {
    syncCacheOwner(null);
    return null;
  }
  syncCacheOwner(activeUserId);

  const variantRef = buildMediaVariantUrl(rawUrl, variant);
  const targetPath = extractSupabaseObjectPath(variantRef);
  const fallbackPath = extractSupabaseObjectPath(rawUrl);
  if (!fallbackPath) return null;

  const candidates =
    targetPath && targetPath !== fallbackPath
      ? [targetPath, fallbackPath]
      : [fallbackPath];

  const storage = supabase.storage.from(SUPABASE_MEDIA_BUCKET);
  const persistedMap = readPersistedSignedUrlMap();

  for (const objPath of candidates) {
    const cacheKey = `${activeUserId}:${objPath}`;
    const cached = signedUrlCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.signedUrl;
    }
    const persisted = persistedMap[cacheKey];
    if (persisted && persisted.expiresAt > Date.now()) {
      signedUrlCache.set(cacheKey, persisted);
      return persisted.signedUrl;
    }
    try {
      const { data, error } = await storage.createSignedUrl(
        objPath,
        SIGNED_URL_TTL_SECONDS,
      );
      if (!error && data?.signedUrl) {
        const entry: CachedSignedUrl = {
          signedUrl: data.signedUrl,
          expiresAt: Date.now() + SIGNED_URL_CACHE_MS,
        };
        signedUrlCache.set(cacheKey, entry);
        writePersistedSignedUrlEntry(cacheKey, entry);
        return data.signedUrl;
      }
    } catch {
      // Try base fallback path if variant does not exist
    }
  }

  return null;
}

export function getCachedSupabaseMediaUrlSync(
  rawUrl: string | null | undefined,
  variant: MediaVariantRole = 'full',
): string | null {
  if (!rawUrl) return null;
  if (!isSupabaseMediaRef(rawUrl)) {
    return variant === 'full' ? rawUrl : buildMediaVariantUrl(rawUrl, variant);
  }
  const activeUserId = lastCacheUserId ?? getStoredSupabaseUserIdSync();
  if (!activeUserId) return null;

  const variantRef = buildMediaVariantUrl(rawUrl, variant);
  const targetPath = extractSupabaseObjectPath(variantRef);
  const fallbackPath = extractSupabaseObjectPath(rawUrl);
  if (!fallbackPath) return null;

  const candidates =
    targetPath && targetPath !== fallbackPath
      ? [targetPath, fallbackPath]
      : [fallbackPath];

  const now = Date.now();
  for (const objPath of candidates) {
    const cacheKey = `${activeUserId}:${objPath}`;
    const mem = signedUrlCache.get(cacheKey);
    if (mem && mem.expiresAt > now) {
      return mem.signedUrl;
    }
  }

  const persistedMap = readPersistedSignedUrlMap();
  for (const objPath of candidates) {
    const cacheKey = `${activeUserId}:${objPath}`;
    const persisted = persistedMap[cacheKey];
    if (persisted && persisted.expiresAt > now) {
      signedUrlCache.set(cacheKey, persisted);
      return persisted.signedUrl;
    }
  }

  return null;
}

export function useResolvedMediaUrl(
  rawUrl: string | null | undefined,
  variant: MediaVariantRole = 'full',
): string | null {
  const [resolved, setResolved] = useState<string | null>(() => {
    if (!rawUrl) return null;
    if (isSupabaseMediaRef(rawUrl)) {
      return getCachedSupabaseMediaUrlSync(rawUrl, variant);
    }
    return variant === 'full' ? rawUrl : buildMediaVariantUrl(rawUrl, variant);
  });

  useEffect(() => {
    let active = true;
    if (!rawUrl) {
      setResolved(null);
      return undefined;
    }
    if (!isSupabaseMediaRef(rawUrl)) {
      setResolved(
        variant === 'full' ? rawUrl : buildMediaVariantUrl(rawUrl, variant),
      );
      return undefined;
    }
    const syncHit = getCachedSupabaseMediaUrlSync(rawUrl, variant);
    if (syncHit) {
      setResolved(syncHit);
      return undefined;
    }
    void resolveSupabaseMediaUrl(rawUrl, variant).then((url) => {
      if (active) setResolved(url);
    });
    return () => {
      active = false;
    };
  }, [rawUrl, variant]);

  return resolved;
}

export function clearSignedUrlCache(): void {
  signedUrlCache.clear();
  lastCacheUserId = null;
  clearPersistedSignedUrlStorage();
}
