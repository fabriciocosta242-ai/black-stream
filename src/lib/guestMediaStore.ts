const DB_NAME = 'blackstream_guest_media_v1';
const STORE_NAME = 'media_blobs';

export interface GuestMediaRecord {
  id: string;
  originalBlob: Blob;
  fullBlob: Blob;
  mediumBlob: Blob | null;
  thumbBlob: Blob | null;
  createdAt: number;
}

const resolvedUrlCache = new Map<string, string>();

function openGuestMediaDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function isIndexedDbMediaRef(value: string | null | undefined): boolean {
  return typeof value === 'string' && /^idb:bg-[a-zA-Z0-9_-]+$/.test(value);
}

export function getCachedGuestMediaObjectUrlSync(
  mediaRef: string | null | undefined,
  variant: 'full' | 'medium' | 'thumb' = 'full',
): string | null {
  if (!mediaRef) return null;
  if (!isIndexedDbMediaRef(mediaRef)) {
    return mediaRef;
  }
  return resolvedUrlCache.get(`${mediaRef}:${variant}`) ?? null;
}

export async function saveGuestBackgroundMedia(params: {
  originalBlob: Blob;
  fullBlob: Blob;
  mediumBlob: Blob | null;
  thumbBlob: Blob | null;
}): Promise<string | null> {
  const db = await openGuestMediaDb();
  if (!db) return null;

  const id = `idb:bg-${crypto.randomUUID().slice(0, 12)}`;
  const record: GuestMediaRecord = {
    id,
    originalBlob: params.originalBlob,
    fullBlob: params.fullBlob,
    mediumBlob: params.mediumBlob,
    thumbBlob: params.thumbBlob,
    createdAt: Date.now(),
  };

  const ok = await new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });

  if (!ok) return null;

  const fullUrl = URL.createObjectURL(params.fullBlob);
  resolvedUrlCache.set(`${id}:full`, fullUrl);
  if (params.thumbBlob) {
    resolvedUrlCache.set(`${id}:thumb`, URL.createObjectURL(params.thumbBlob));
  }
  return id;
}

export async function resolveGuestMediaObjectUrl(
  mediaRef: string | null | undefined,
  variant: 'full' | 'medium' | 'thumb' = 'full',
): Promise<string | null> {
  if (!mediaRef) return null;
  if (!isIndexedDbMediaRef(mediaRef)) {
    return mediaRef;
  }

  const cacheKey = `${mediaRef}:${variant}`;
  const cached = resolvedUrlCache.get(cacheKey);
  if (cached) return cached;

  const db = await openGuestMediaDb();
  if (!db) return null;

  const record = await new Promise<GuestMediaRecord | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(mediaRef);
      req.onsuccess = () => resolve((req.result as GuestMediaRecord) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  if (!record) return null;

  const blob =
    variant === 'thumb'
      ? record.thumbBlob ?? record.mediumBlob ?? record.fullBlob
      : variant === 'medium'
        ? record.mediumBlob ?? record.fullBlob
        : record.fullBlob;

  const url = URL.createObjectURL(blob);
  resolvedUrlCache.set(cacheKey, url);
  return url;
}

export async function getGuestMediaRecord(
  mediaRef: string | null | undefined,
): Promise<GuestMediaRecord | null> {
  if (!mediaRef || !isIndexedDbMediaRef(mediaRef)) return null;
  const db = await openGuestMediaDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(mediaRef);
      req.onsuccess = () => resolve((req.result as GuestMediaRecord) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteGuestBackgroundMedia(
  mediaRef: string | null | undefined,
): Promise<void> {
  if (!mediaRef || !isIndexedDbMediaRef(mediaRef)) return;
  for (const variant of ['full', 'medium', 'thumb'] as const) {
    const key = `${mediaRef}:${variant}`;
    const existingUrl = resolvedUrlCache.get(key);
    if (existingUrl) {
      URL.revokeObjectURL(existingUrl);
      resolvedUrlCache.delete(key);
    }
  }
  const db = await openGuestMediaDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(mediaRef);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
