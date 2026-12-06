/**
 * BLACK STREAM — Etapa 4: Robust Desktop Window/Screen Matcher & Fast Retry Engine
 *
 * Pure CommonJS helper shared by Electron main process and automated Node tests.
 * Guarantees:
 * - Accurate matching by exact ID -> HWND handle prefix -> normalized title -> process hint
 * - Up to 2 fast retries when a DirectX/Vulkan window momentarily disappears during Alt+Tab
 * - ZERO silent fallback to full-screen capture when a specific window was requested
 */

function normalizeSourceHandlePrefix(id) {
  if (typeof id !== 'string') return '';
  const parts = id.trim().split(':');
  if (
    parts.length >= 2 &&
    (parts[0] === 'window' || parts[0] === 'screen') &&
    parts[1] &&
    parts[1] !== '0'
  ) {
    return `${parts[0]}:${parts[1]}`;
  }
  return id.trim();
}

function getSourceKind(source) {
  if (!source || typeof source.id !== 'string') return 'unknown';
  if (source.kind === 'screen' || source.id.startsWith('screen:')) return 'screen';
  if (source.kind === 'window' || source.id.startsWith('window:')) return 'window';
  return 'unknown';
}

function normalizeWindowTitle(name) {
  if (typeof name !== 'string') return '';
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    // Strip volatile FPS/telemetry suffixes often injected into game titles
    .replace(/[\[(]\s*\d+\s*fps\s*[\])]/gi, ' ')
    .replace(/\b\d+\s*fps\b/gi, ' ')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();
}

const GENERIC_TITLE_SEGMENTS = new Set([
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

/**
 * Extracts a stable process/application hint from a window title or explicit process name.
 * Examples:
 * - "VALORANT  " -> "valorant"
 * - "main.ts - Visual Studio Code" -> "visual studio code"
 * - "Counter-Strike 2 - Direct3D 11" -> "counter strike 2"
 * - "Cyberpunk 2077 (C) 2020 by CD Projekt RED" -> "cyberpunk 2077"
 */
function extractProcessHint(name, explicitProcessName) {
  if (typeof explicitProcessName === 'string' && explicitProcessName.trim()) {
    const cleanProc = normalizeWindowTitle(
      explicitProcessName.replace(/\.exe$/i, ''),
    );
    if (cleanProc.length >= 2) return cleanProc;
  }
  if (typeof name !== 'string' || !name.trim()) return null;

  // Split by common title delimiters (` - `, ` — `, ` | `, ` :: `)
  const rawSegments = name
    .split(/\s+(?:[-—–|:]|::)\s+/)
    .map((seg) => normalizeWindowTitle(seg))
    .filter((seg) => seg.length >= 2 && !GENERIC_TITLE_SEGMENTS.has(seg));

  if (rawSegments.length === 0) {
    const whole = normalizeWindowTitle(name);
    return whole.length >= 2 ? whole : null;
  }

  if (rawSegments.length === 1) {
    return rawSegments[0];
  }

  // If the first segment looks like a file/document name (e.g. `foo.ts - VS Code`),
  // prefer the trailing application segment; otherwise prefer the primary game/app segment.
  const firstRaw = name.split(/\s+(?:[-—–|:]|::)\s+/)[0] || '';
  if (/\.[a-z0-9]{1,5}$/i.test(firstRaw.trim())) {
    return rawSegments[rawSegments.length - 1];
  }

  return rawSegments[0];
}

function matchDesktopSource(sources, target) {
  const list = Array.isArray(sources) ? sources : [];
  if (!target || typeof target !== 'object') {
    const fallbackScreen =
      list.find((s) => getSourceKind(s) === 'screen') || list[0] || null;
    return {
      chosen: fallbackScreen,
      matchedBy: fallbackScreen ? 'fallback-screen' : 'unmatched',
      fallbackToScreenOccurred: false,
    };
  }

  const requestedSourceId =
    typeof target.sourceId === 'string' ? target.sourceId.trim() : '';
  const requestedKind =
    target.sourceKind === 'window' || target.sourceKind === 'screen'
      ? target.sourceKind
      : requestedSourceId.startsWith('screen:')
        ? 'screen'
        : requestedSourceId.startsWith('window:')
          ? 'window'
          : 'unknown';
  const requestedName =
    typeof target.sourceName === 'string' ? target.sourceName.trim() : '';
  const requestedNormTitle = normalizeWindowTitle(requestedName);
  const requestedProcessHint = extractProcessHint(
    requestedName,
    target.processHint,
  );

  // Filter candidate pool strictly by kind when a specific kind was requested
  // so a requested 'window' can NEVER match a 'screen' source.
  const sameKindPool =
    requestedKind === 'window' || requestedKind === 'screen'
      ? list.filter((s) => getSourceKind(s) === requestedKind)
      : list;

  // 1. Exact ID match
  if (requestedSourceId) {
    const exact = sameKindPool.find((s) => s && s.id === requestedSourceId) || null;
    if (exact) {
      return {
        chosen: exact,
        matchedBy: 'exact-id',
        fallbackToScreenOccurred: false,
      };
    }
  }

  // 2. Normalized HWND / Screen handle prefix match (handles `:0` <-> `:1` sub-index shifts)
  if (requestedSourceId) {
    const wantedPrefix = normalizeSourceHandlePrefix(requestedSourceId);
    if (wantedPrefix && wantedPrefix !== requestedSourceId || wantedPrefix.includes(':')) {
      const byPrefix =
        sameKindPool.find(
          (s) => s && normalizeSourceHandlePrefix(s.id) === wantedPrefix,
        ) || null;
      if (byPrefix) {
        return {
          chosen: byPrefix,
          matchedBy: 'hwnd-prefix',
          fallbackToScreenOccurred: false,
        };
      }
    }
  }

  // 3. Normalized title match (exact normalized title first, then unique prefix/containment)
  if (requestedNormTitle && requestedNormTitle.length >= 2) {
    const exactTitleMatches = sameKindPool.filter(
      (s) => s && normalizeWindowTitle(s.name) === requestedNormTitle,
    );
    if (exactTitleMatches.length === 1) {
      return {
        chosen: exactTitleMatches[0],
        matchedBy: 'title-match',
        fallbackToScreenOccurred: false,
      };
    }
    if (exactTitleMatches.length > 1 && requestedSourceId) {
      // Deterministic tie-break: pick the first exact normalized title match
      return {
        chosen: exactTitleMatches[0],
        matchedBy: 'title-match',
        fallbackToScreenOccurred: false,
      };
    }

    if (requestedNormTitle.length >= 4) {
      const partialTitleMatches = sameKindPool.filter((s) => {
        const cand = normalizeWindowTitle(s && s.name);
        if (cand.length < 4) return false;
        return cand.includes(requestedNormTitle) || requestedNormTitle.includes(cand);
      });
      if (partialTitleMatches.length === 1) {
        return {
          chosen: partialTitleMatches[0],
          matchedBy: 'title-match',
          fallbackToScreenOccurred: false,
        };
      }
    }
  }

  // 4. Process/app hint match (e.g. game changed window title from Lobby to In-Game)
  if (requestedProcessHint && requestedProcessHint.length >= 3) {
    const processMatches = sameKindPool.filter((s) => {
      if (!s) return false;
      const candHint = extractProcessHint(s.name, s.processHint);
      if (!candHint) return false;
      return (
        candHint === requestedProcessHint ||
        (candHint.length >= 4 &&
          requestedProcessHint.length >= 4 &&
          (candHint.includes(requestedProcessHint) ||
            requestedProcessHint.includes(candHint)))
      );
    });
    if (processMatches.length === 1) {
      return {
        chosen: processMatches[0],
        matchedBy: 'process-match',
        fallbackToScreenOccurred: false,
      };
    }
  }

  // 5. CRITICAL RULE: NEVER silently substitute full screen when a specific window was requested!
  if (requestedKind === 'window') {
    return {
      chosen: null,
      matchedBy: 'unmatched',
      fallbackToScreenOccurred: false,
    };
  }

  // Only allow screen fallback when user asked for a screen (or legacy unspecified request)
  const fallbackScreen =
    list.find((s) => getSourceKind(s) === 'screen') ||
    (requestedKind === 'unknown' ? list[0] : null) ||
    null;

  return {
    chosen: fallbackScreen,
    matchedBy: fallbackScreen ? 'fallback-screen' : 'unmatched',
    fallbackToScreenOccurred: false,
  };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout(promise, timeoutMs, timeoutMessage) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(timeoutMessage || `Timeout after ${timeoutMs}ms`);
      err.code = 'ETIMEDOUT';
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

/**
 * Resolves a requested desktop source with up to 2 fast retry attempts when a
 * requested window is momentarily absent (DirectX/Vulkan Alt+Tab or mode swap).
 * NEVER falls back silently to a screen when a specific window was requested.
 */
async function resolveDesktopSourceWithRetries({
  fetchSources,
  target,
  maxRetries = 2,
  retryDelaysMs = [140, 240],
}) {
  const startedAt = Date.now();
  const maxAttempts = 1 + Math.max(0, Math.min(2, maxRetries));
  let attempts = 0;
  let lastResult = {
    chosen: null,
    matchedBy: 'unmatched',
    fallbackToScreenOccurred: false,
  };
  let lastError = null;

  for (let i = 0; i < maxAttempts; i += 1) {
    attempts += 1;
    try {
      const sources = await fetchSources(attempts);
      lastResult = matchDesktopSource(sources, target);
      if (lastResult.chosen) {
        return {
          ...lastResult,
          attempts,
          durationMs: Math.max(0, Date.now() - startedAt),
          error: null,
        };
      }
      // Only retry when a specific window/screen target was requested and not found yet
      if (!target || !target.sourceId) {
        break;
      }
    } catch (err) {
      lastError =
        err && err.message ? String(err.message) : 'desktop-source-fetch-error';
    }

    if (i < maxAttempts - 1) {
      const waitMs = retryDelaysMs[i] ?? 200;
      if (waitMs > 0) {
        await delay(waitMs);
      }
    }
  }

  const requestedKind =
    target && (target.sourceKind === 'window' || target.sourceKind === 'screen')
      ? target.sourceKind
      : 'unknown';

  return {
    chosen: null,
    matchedBy: 'unmatched',
    fallbackToScreenOccurred: false,
    attempts,
    durationMs: Math.max(0, Date.now() - startedAt),
    error:
      lastError ||
      (requestedKind === 'window'
        ? 'requested-window-unavailable'
        : 'no-desktop-sources-available'),
  };
}

module.exports = {
  normalizeSourceHandlePrefix,
  normalizeWindowTitle,
  extractProcessHint,
  matchDesktopSource,
  resolveDesktopSourceWithRetries,
  withTimeout,
};
