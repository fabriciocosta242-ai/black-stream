/**
 * BLACK STREAM — Independent Desktop Mini Black Window State Controller
 *
 * Pure CommonJS helper used by `electron/main.cjs` to manage independent Mini Black
 * window geometry, dragging/resizing persistence, expand/collapse transitions, and
 * fullscreen enter/exit restoration without spawning a second app instance.
 */

const MINI_BLACK_DEFAULT_WIDTH = 460;
const MINI_BLACK_DEFAULT_HEIGHT = 330;
const MINI_BLACK_MIN_WIDTH = 320;
const MINI_BLACK_MIN_HEIGHT = 220;
const MINI_BLACK_EXPANDED_MAX_WIDTH = 960;
const MINI_BLACK_EXPANDED_MAX_HEIGHT = 600;
const MINI_BLACK_MARGIN = 20;

function sanitizeWorkArea(workArea) {
  const src = workArea && typeof workArea === 'object' ? workArea : {};
  const width =
    typeof src.width === 'number' && Number.isFinite(src.width) && src.width >= 320
      ? Math.round(src.width)
      : 1280;
  const height =
    typeof src.height === 'number' && Number.isFinite(src.height) && src.height >= 240
      ? Math.round(src.height)
      : 720;
  const x = typeof src.x === 'number' && Number.isFinite(src.x) ? Math.round(src.x) : 0;
  const y = typeof src.y === 'number' && Number.isFinite(src.y) ? Math.round(src.y) : 0;
  return { x, y, width, height };
}

function clampBoundsToWorkArea(bounds, workArea) {
  const wa = sanitizeWorkArea(workArea);
  const b = bounds && typeof bounds === 'object' ? bounds : {};
  const maxWidth = Math.max(MINI_BLACK_MIN_WIDTH, wa.width);
  const maxHeight = Math.max(MINI_BLACK_MIN_HEIGHT, wa.height);

  const rawWidth =
    typeof b.width === 'number' && Number.isFinite(b.width)
      ? Math.round(b.width)
      : MINI_BLACK_DEFAULT_WIDTH;
  const rawHeight =
    typeof b.height === 'number' && Number.isFinite(b.height)
      ? Math.round(b.height)
      : MINI_BLACK_DEFAULT_HEIGHT;

  const width = Math.max(MINI_BLACK_MIN_WIDTH, Math.min(maxWidth, rawWidth));
  const height = Math.max(MINI_BLACK_MIN_HEIGHT, Math.min(maxHeight, rawHeight));

  const maxX = wa.x + Math.max(0, wa.width - width);
  const maxY = wa.y + Math.max(0, wa.height - height);
  const rawX =
    typeof b.x === 'number' && Number.isFinite(b.x)
      ? Math.round(b.x)
      : wa.x + wa.width - width - MINI_BLACK_MARGIN;
  const rawY =
    typeof b.y === 'number' && Number.isFinite(b.y)
      ? Math.round(b.y)
      : wa.y + wa.height - height - MINI_BLACK_MARGIN;

  return {
    x: Math.max(wa.x, Math.min(maxX, rawX)),
    y: Math.max(wa.y, Math.min(maxY, rawY)),
    width,
    height,
  };
}

function computeInitialMiniBlackBounds(workArea, savedBounds = null) {
  const wa = sanitizeWorkArea(workArea);
  if (
    savedBounds &&
    typeof savedBounds.width === 'number' &&
    typeof savedBounds.height === 'number' &&
    savedBounds.width >= MINI_BLACK_MIN_WIDTH &&
    savedBounds.height >= MINI_BLACK_MIN_HEIGHT
  ) {
    return clampBoundsToWorkArea(savedBounds, wa);
  }
  const width = Math.min(MINI_BLACK_DEFAULT_WIDTH, wa.width - MINI_BLACK_MARGIN * 2);
  const height = Math.min(MINI_BLACK_DEFAULT_HEIGHT, wa.height - MINI_BLACK_MARGIN * 2);
  return clampBoundsToWorkArea(
    {
      x: wa.x + wa.width - Math.max(MINI_BLACK_MIN_WIDTH, width) - MINI_BLACK_MARGIN,
      y: wa.y + wa.height - Math.max(MINI_BLACK_MIN_HEIGHT, height) - MINI_BLACK_MARGIN,
      width: Math.max(MINI_BLACK_MIN_WIDTH, width),
      height: Math.max(MINI_BLACK_MIN_HEIGHT, height),
    },
    wa,
  );
}

function computeExpandedMiniBlackBounds(workArea, savedExpandedBounds = null) {
  const wa = sanitizeWorkArea(workArea);
  if (
    savedExpandedBounds &&
    typeof savedExpandedBounds.width === 'number' &&
    typeof savedExpandedBounds.height === 'number' &&
    savedExpandedBounds.width >= 560 &&
    savedExpandedBounds.height >= 360
  ) {
    return clampBoundsToWorkArea(savedExpandedBounds, wa);
  }
  const width = Math.max(
    MINI_BLACK_DEFAULT_WIDTH + 160,
    Math.min(MINI_BLACK_EXPANDED_MAX_WIDTH, Math.round(wa.width * 0.66)),
  );
  const height = Math.max(
    MINI_BLACK_DEFAULT_HEIGHT + 120,
    Math.min(MINI_BLACK_EXPANDED_MAX_HEIGHT, Math.round(wa.height * 0.7)),
  );
  return clampBoundsToWorkArea(
    {
      x: wa.x + Math.round((wa.width - width) / 2),
      y: wa.y + Math.round((wa.height - height) / 2),
      width,
      height,
    },
    wa,
  );
}

function createMiniBlackWindowController() {
  let mode = 'compact'; // 'compact' | 'expanded' | 'fullscreen'
  let modeBeforeFullscreen = 'compact';
  let savedCompactBounds = null;
  let savedExpandedBounds = null;
  let suppressBoundsCapture = false;

  return {
    getMode() {
      return mode;
    },
    getSnapshot() {
      return {
        mode,
        modeBeforeFullscreen,
        savedCompactBounds: savedCompactBounds ? { ...savedCompactBounds } : null,
        savedExpandedBounds: savedExpandedBounds ? { ...savedExpandedBounds } : null,
      };
    },
    setSuppressBoundsCapture(flag) {
      suppressBoundsCapture = Boolean(flag);
    },
    recordBounds(bounds, workArea) {
      if (suppressBoundsCapture || mode === 'fullscreen') return;
      if (!bounds || typeof bounds.width !== 'number' || typeof bounds.height !== 'number') {
        return;
      }
      const clamped = clampBoundsToWorkArea(bounds, workArea);
      if (mode === 'expanded') {
        savedExpandedBounds = clamped;
      } else {
        savedCompactBounds = clamped;
      }
    },
    resolveShowBounds(workArea) {
      if (mode === 'expanded') {
        return computeExpandedMiniBlackBounds(workArea, savedExpandedBounds);
      }
      return computeInitialMiniBlackBounds(workArea, savedCompactBounds);
    },
    toggleExpand(workArea, currentBounds) {
      const wa = sanitizeWorkArea(workArea);
      if (mode === 'fullscreen') {
        mode = 'expanded';
        modeBeforeFullscreen = 'expanded';
        const targetBounds = computeExpandedMiniBlackBounds(wa, savedExpandedBounds);
        savedExpandedBounds = targetBounds;
        return {
          nextMode: mode,
          exitFullscreen: true,
          targetBounds,
        };
      }

      if (mode === 'compact') {
        if (currentBounds) {
          savedCompactBounds = clampBoundsToWorkArea(currentBounds, wa);
        }
        mode = 'expanded';
        const targetBounds = computeExpandedMiniBlackBounds(wa, savedExpandedBounds);
        savedExpandedBounds = targetBounds;
        return {
          nextMode: mode,
          exitFullscreen: false,
          targetBounds,
        };
      }

      // expanded -> compact
      if (currentBounds) {
        savedExpandedBounds = clampBoundsToWorkArea(currentBounds, wa);
      }
      mode = 'compact';
      const targetBounds = computeInitialMiniBlackBounds(wa, savedCompactBounds);
      savedCompactBounds = targetBounds;
      return {
        nextMode: mode,
        exitFullscreen: false,
        targetBounds,
      };
    },
    toggleFullscreen(workArea, currentBounds, forceValue) {
      const wa = sanitizeWorkArea(workArea);
      const wantFullscreen =
        typeof forceValue === 'boolean' ? forceValue : mode !== 'fullscreen';

      if (wantFullscreen) {
        if (mode !== 'fullscreen') {
          modeBeforeFullscreen = mode;
          if (currentBounds) {
            const clamped = clampBoundsToWorkArea(currentBounds, wa);
            if (mode === 'expanded') {
              savedExpandedBounds = clamped;
            } else {
              savedCompactBounds = clamped;
            }
          }
        }
        mode = 'fullscreen';
        return {
          nextMode: mode,
          enterFullscreen: true,
          restoreBounds: null,
        };
      }

      // Exit fullscreen -> restore previous mode & bounds
      const targetMode = modeBeforeFullscreen === 'expanded' ? 'expanded' : 'compact';
      mode = targetMode;
      const restoreBounds =
        targetMode === 'expanded'
          ? computeExpandedMiniBlackBounds(wa, savedExpandedBounds)
          : computeInitialMiniBlackBounds(wa, savedCompactBounds);
      return {
        nextMode: mode,
        enterFullscreen: false,
        restoreBounds,
      };
    },
    syncExternalFullscreenChange(isFullScreen) {
      if (isFullScreen) {
        if (mode !== 'fullscreen') {
          modeBeforeFullscreen = mode;
        }
        mode = 'fullscreen';
      } else if (mode === 'fullscreen') {
        mode = modeBeforeFullscreen === 'expanded' ? 'expanded' : 'compact';
      }
      return mode;
    },
    prepareHide() {
      const wasFullscreen = mode === 'fullscreen';
      if (wasFullscreen) {
        mode = modeBeforeFullscreen === 'expanded' ? 'expanded' : 'compact';
      }
      return {
        wasFullscreen,
        nextMode: mode,
      };
    },
  };
}

module.exports = {
  MINI_BLACK_DEFAULT_WIDTH,
  MINI_BLACK_DEFAULT_HEIGHT,
  MINI_BLACK_MIN_WIDTH,
  MINI_BLACK_MIN_HEIGHT,
  MINI_BLACK_EXPANDED_MAX_WIDTH,
  MINI_BLACK_EXPANDED_MAX_HEIGHT,
  clampBoundsToWorkArea,
  computeInitialMiniBlackBounds,
  computeExpandedMiniBlackBounds,
  createMiniBlackWindowController,
};
