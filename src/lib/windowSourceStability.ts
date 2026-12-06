export type DesktopSourceKind = 'screen' | 'window';

export interface RawDesktopSource {
  id: string;
  name: string;
  kind: DesktopSourceKind;
  processHint?: string | null;
  thumbnailDataUrl?: string | null;
  appIconDataUrl?: string | null;
}

export interface StableDesktopSource {
  canonicalKey: string;
  id: string;
  name: string;
  kind: DesktopSourceKind;
  processHint: string | null;
  thumbnailDataUrl: string | null;
  appIconDataUrl: string | null;
  isMissingTemporarily: boolean;
  missedCount: number;
  firstSeenAt: number;
  lastSeenAt: number;
}

export interface DesktopSourceReconcilerOptions {
  /** Minimum elapsed ms a previously visible source must remain absent before removal */
  gracePeriodMs?: number;
  /** Minimum consecutive missing polls before removal */
  minMissesToRemove?: number;
}

/**
 * Normalizes Electron/Chromium desktopCapturer source IDs so transient
 * Windows HWND sub-index changes (e.g. `window:12345:0` <-> `window:12345:1`)
 * preserve the exact same stable row key and never cause UI unmount/flicker.
 */
export function normalizeDesktopSourceKey(
  id: string,
  kind?: DesktopSourceKind,
): string {
  const trimmed = (id || '').trim();
  if (!trimmed) return '';

  const parts = trimmed.split(':');
  if (parts.length >= 2) {
    const prefix = parts[0].toLowerCase();
    const handle = parts[1];
    if (prefix === 'window' || prefix === 'screen') {
      return handle && handle !== '0' ? `${prefix}:${handle}` : trimmed;
    }
  }

  return kind ? `${kind}:${trimmed}` : trimmed;
}

function isUsableImageUrl(url: string | null | undefined): url is string {
  return typeof url === 'string' && url.length > 24;
}

function sanitizeSourceName(name: string | null | undefined, fallback: string): string {
  const cleaned = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  return cleaned.length > 0 ? cleaned : fallback;
}

const GENERIC_PROCESS_SEGMENTS = new Set([
  'window',
  'janela',
  'game',
  'jogo',
  'directx',
  'direct3d',
  'direct3d 11',
  'direct3d 12',
  'dx11',
  'dx12',
  'vulkan',
  'opengl',
  '64 bit',
  '32 bit',
  'x64',
  'x86',
  'shipping',
  'release',
  'client',
]);

export function normalizeWindowTitle(name: string | null | undefined): string {
  if (typeof name !== 'string') return '';
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\[(]\s*\d+\s*fps\s*[\])]/gi, ' ')
    .replace(/\b\d+\s*fps\b/gi, ' ')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();
}

export function extractProcessHint(
  name: string | null | undefined,
  explicitProcessName?: string | null,
): string | null {
  if (typeof explicitProcessName === 'string' && explicitProcessName.trim()) {
    const cleanProc = normalizeWindowTitle(
      explicitProcessName.replace(/\.exe$/i, ''),
    );
    if (cleanProc.length >= 2) return cleanProc;
  }
  if (typeof name !== 'string' || !name.trim()) return null;

  const rawSegments = name
    .split(/\s+(?:[-—–|:]|::)\s+/)
    .map((seg) => normalizeWindowTitle(seg))
    .filter((seg) => seg.length >= 2 && !GENERIC_PROCESS_SEGMENTS.has(seg));

  if (rawSegments.length === 0) {
    const whole = normalizeWindowTitle(name);
    return whole.length >= 2 ? whole : null;
  }
  if (rawSegments.length === 1) return rawSegments[0];

  const firstRaw = name.split(/\s+(?:[-—–|:]|::)\s+/)[0] ?? '';
  if (/\.[a-z0-9]{1,5}$/i.test(firstRaw.trim())) {
    return rawSegments[rawSegments.length - 1];
  }
  return rawSegments[0];
}

export function buildWindowUnavailableGuidance(windowName?: string | null): string {
  const label = windowName && windowName.trim() ? `"${windowName.trim()}"` : 'selecionada';
  return (
    `A janela ${label} não foi encontrada para captura (a tela inteira não foi substituída automaticamente por segurança). ` +
    'Possíveis causas: (1) o jogo está em tela cheia exclusiva (DirectX/Vulkan) — altere para "Janela sem bordas"; ' +
    '(2) o aplicativo está executando como Administrador — abra o BLACK STREAM como Administrador ou use Tela inteira; ' +
    '(3) a janela foi minimizada ou fechada — restaure a janela e selecione novamente.'
  );
}

interface TrackedSourceEntry {
  canonicalKey: string;
  id: string;
  name: string;
  kind: DesktopSourceKind;
  processHint: string | null;
  thumbnailDataUrl: string | null;
  appIconDataUrl: string | null;
  missedCount: number;
  firstMissedAt: number | null;
  firstSeenAt: number;
  lastSeenAt: number;
}

/**
 * Stateful, hysteresis-backed window/screen source reconciler.
 * Prevents flickering when DirectX/Vulkan/borderless game windows momentarily
 * drop out of OS desktopCapturer polls, preserves stable row ordering, keeps
 * last valid thumbnails across blank frames, and freezes deletions while the
 * user hovers or interacts with the picker.
 */
export class DesktopSourceReconciler {
  private readonly gracePeriodMs: number;
  private readonly minMissesToRemove: number;
  private entries: TrackedSourceEntry[] = [];
  private snapshot: StableDesktopSource[] = [];
  private interactionFrozen = false;

  constructor(options: DesktopSourceReconcilerOptions = {}) {
    this.gracePeriodMs = Math.max(0, options.gracePeriodMs ?? 4000);
    this.minMissesToRemove = Math.max(1, options.minMissesToRemove ?? 3);
  }

  setInteracting(active: boolean): void {
    this.interactionFrozen = Boolean(active);
  }

  isInteracting(): boolean {
    return this.interactionFrozen;
  }

  reset(): void {
    this.entries = [];
    this.snapshot = [];
    this.interactionFrozen = false;
  }

  getSources(): StableDesktopSource[] {
    return this.snapshot;
  }

  reconcile(
    incomingRaw: RawDesktopSource[],
    now = Date.now(),
  ): StableDesktopSource[] {
    // Deduplicate incoming poll by canonicalKey, preferring entries with thumbnails/names
    const incomingByKey = new Map<string, RawDesktopSource>();
    for (const item of incomingRaw) {
      if (!item || !item.id) continue;
      const key = normalizeDesktopSourceKey(item.id, item.kind);
      if (!key) continue;
      const existing = incomingByKey.get(key);
      if (!existing) {
        incomingByKey.set(key, item);
      } else {
        const existingHasThumb = isUsableImageUrl(existing.thumbnailDataUrl);
        const nextHasThumb = isUsableImageUrl(item.thumbnailDataUrl);
        if (!existingHasThumb && nextHasThumb) {
          incomingByKey.set(key, item);
        }
      }
    }

    const seenKeys = new Set<string>();
    const nextEntries: TrackedSourceEntry[] = [];

    // 1. Reconcile existing entries in their established order (never shuffle rows under cursor)
    for (const prev of this.entries) {
      const match = incomingByKey.get(prev.canonicalKey);
      if (match) {
        seenKeys.add(prev.canonicalKey);
        const cleanName = sanitizeSourceName(match.name, prev.name);
        nextEntries.push({
          canonicalKey: prev.canonicalKey,
          id: match.id,
          name: cleanName,
          kind: match.kind,
          processHint:
            match.processHint ??
            extractProcessHint(cleanName) ??
            prev.processHint,
          thumbnailDataUrl: isUsableImageUrl(match.thumbnailDataUrl)
            ? match.thumbnailDataUrl
            : prev.thumbnailDataUrl,
          appIconDataUrl: isUsableImageUrl(match.appIconDataUrl)
            ? match.appIconDataUrl
            : prev.appIconDataUrl,
          missedCount: 0,
          firstMissedAt: null,
          firstSeenAt: prev.firstSeenAt,
          lastSeenAt: now,
        });
      } else {
        // Missing in this poll: freeze deletions while user hovers/interacts,
        // otherwise require both minMissesToRemove AND gracePeriodMs before removal.
        if (this.interactionFrozen) {
          nextEntries.push({
            ...prev,
            missedCount: Math.max(1, prev.missedCount),
            firstMissedAt: prev.firstMissedAt ?? now,
          });
          continue;
        }

        const nextMissCount = prev.missedCount + 1;
        const firstMissedAt = prev.firstMissedAt ?? now;
        const elapsedMissingMs = now - firstMissedAt;

        if (
          nextMissCount >= this.minMissesToRemove &&
          elapsedMissingMs >= this.gracePeriodMs
        ) {
          continue;
        }

        nextEntries.push({
          ...prev,
          missedCount: nextMissCount,
          firstMissedAt,
        });
      }
    }

    // 2. Append brand-new sources cleanly (sort cleanly only on initial empty populate)
    const brandNew: TrackedSourceEntry[] = [];
    for (const [key, item] of incomingByKey.entries()) {
      if (seenKeys.has(key)) continue;
      const cleanName = sanitizeSourceName(
        item.name,
        item.kind === 'screen' ? 'Tela' : 'Janela sem título',
      );
      brandNew.push({
        canonicalKey: key,
        id: item.id,
        name: cleanName,
        kind: item.kind,
        processHint: item.processHint ?? extractProcessHint(cleanName),
        thumbnailDataUrl: isUsableImageUrl(item.thumbnailDataUrl)
          ? item.thumbnailDataUrl
          : null,
        appIconDataUrl: isUsableImageUrl(item.appIconDataUrl)
          ? item.appIconDataUrl
          : null,
        missedCount: 0,
        firstMissedAt: null,
        firstSeenAt: now,
        lastSeenAt: now,
      });
    }

    if (this.entries.length === 0 && brandNew.length > 1) {
      brandNew.sort((a, b) => {
        if (a.kind !== b.kind) {
          return a.kind === 'screen' ? -1 : 1;
        }
        return a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' });
      });
    }

    this.entries = [...nextEntries, ...brandNew];

    const nextSnapshot: StableDesktopSource[] = this.entries.map((entry) => ({
      canonicalKey: entry.canonicalKey,
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      processHint: entry.processHint,
      thumbnailDataUrl: entry.thumbnailDataUrl,
      appIconDataUrl: entry.appIconDataUrl,
      isMissingTemporarily: entry.missedCount > 0,
      missedCount: entry.missedCount,
      firstSeenAt: entry.firstSeenAt,
      lastSeenAt: entry.lastSeenAt,
    }));

    if (areStableSourceListsEquivalent(this.snapshot, nextSnapshot)) {
      return this.snapshot;
    }

    this.snapshot = nextSnapshot;
    return this.snapshot;
  }

  /**
   * Hydrates thumbnails/icons asynchronously onto already-listed sources
   * without touching row order, removing sources, or incrementing miss counts.
   */
  mergeThumbnails(
    items: Array<{
      id: string;
      kind?: DesktopSourceKind;
      thumbnailDataUrl?: string | null;
      appIconDataUrl?: string | null;
    }>,
  ): StableDesktopSource[] {
    if (!items || items.length === 0 || this.entries.length === 0) {
      return this.snapshot;
    }

    const byKey = new Map<
      string,
      { thumbnailDataUrl?: string | null; appIconDataUrl?: string | null }
    >();
    for (const item of items) {
      if (!item?.id) continue;
      const key = normalizeDesktopSourceKey(item.id, item.kind);
      if (!key) continue;
      byKey.set(key, item);
    }

    let changed = false;
    this.entries = this.entries.map((entry) => {
      const patch = byKey.get(entry.canonicalKey);
      if (!patch) return entry;
      const nextThumb = isUsableImageUrl(patch.thumbnailDataUrl)
        ? patch.thumbnailDataUrl
        : entry.thumbnailDataUrl;
      const nextIcon = isUsableImageUrl(patch.appIconDataUrl)
        ? patch.appIconDataUrl
        : entry.appIconDataUrl;
      if (
        nextThumb === entry.thumbnailDataUrl &&
        nextIcon === entry.appIconDataUrl
      ) {
        return entry;
      }
      changed = true;
      return {
        ...entry,
        thumbnailDataUrl: nextThumb,
        appIconDataUrl: nextIcon,
      };
    });

    if (!changed) return this.snapshot;

    const nextSnapshot: StableDesktopSource[] = this.entries.map((entry) => ({
      canonicalKey: entry.canonicalKey,
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      processHint: entry.processHint,
      thumbnailDataUrl: entry.thumbnailDataUrl,
      appIconDataUrl: entry.appIconDataUrl,
      isMissingTemporarily: entry.missedCount > 0,
      missedCount: entry.missedCount,
      firstSeenAt: entry.firstSeenAt,
      lastSeenAt: entry.lastSeenAt,
    }));
    this.snapshot = nextSnapshot;
    return this.snapshot;
  }
}

export function areStableSourceListsEquivalent(
  a: StableDesktopSource[],
  b: StableDesktopSource[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left.canonicalKey !== right.canonicalKey ||
      left.id !== right.id ||
      left.name !== right.name ||
      left.kind !== right.kind ||
      left.thumbnailDataUrl !== right.thumbnailDataUrl ||
      left.appIconDataUrl !== right.appIconDataUrl ||
      left.isMissingTemporarily !== right.isMissingTemporarily
    ) {
      return false;
    }
  }
  return true;
}
