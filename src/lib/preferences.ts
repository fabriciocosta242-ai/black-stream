import {
  MAX_MANUAL_BITRATE_MBPS,
  MIN_MANUAL_BITRATE_MBPS,
} from '../shared/types.ts';
import type {
  AccentPreset,
  BackgroundPreset,
  BlackBoostConfig,
  BlackBoostMode,
  MotionLevel,
  SidebarCustomColors,
  SidebarThemeMode,
  UiDensity,
  UserPreferences,
  VisualEffectStyleId,
  VisualElementTarget,
  VisualThemeConfig,
  VisualThemeControls,
} from '../shared/types.ts';
import {
  buildVisualThemeCssVars,
  DEFAULT_VISUAL_CONTROLS,
  DEFAULT_VISUAL_THEME,
  resolveEffectiveElementStyle,
  stripAnimeCategoryFromVisualTheme,
  VALID_VISUAL_STYLE_IDS,
  VISUAL_ELEMENT_TARGETS,
} from './visualEffects.ts';

export const GUEST_PREFERENCES_STORAGE_KEY = 'black_stream_guest_preferences_v1';
export const LEGACY_GUEST_PREFERENCES_KEYS = [
  GUEST_PREFERENCES_STORAGE_KEY,
  'black_stream_guest_preferences',
  'black_stream_preferences',
  'blackstream_preferences',
] as const;

export const CURRENT_PREFERENCES_SCHEMA_VERSION = 2;

const KNOWN_PREFERENCES_KEYS = new Set([
  'schemaVersion',
  'accentPreset',
  'customAccentHex',
  'backgroundPreset',
  'backgroundImageDataUrl',
  'backgroundOverlayOpacity',
  'sidebarThemeMode',
  'sidebarUnifiedColor',
  'sidebarCustomColors',
  'sidebarGlowEnabled',
  'sidebarGlowIntensity',
  'uiDensity',
  'autoOpenFloatingPanel',
  'showPreLivePreview',
  'viewerStartMuted',
  'liveBadgeStyle',
  'visualTheme',
  'updatedAt',
  '_legacyFields',
]);

const FORBIDDEN_EXTRA_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'password',
  'passwordHash',
  'passwordSalt',
  'token',
  'sessionToken',
  'secret',
]);

export const ACCENT_PRESETS: Record<
  Exclude<AccentPreset, 'custom'>,
  { label: string; hex: string; brightHex: string }
> = {
  red: { label: 'Vermelho (Padrão)', hex: '#DC2626', brightHex: '#EF4444' },
  blue: { label: 'Azul', hex: '#2563EB', brightHex: '#3B82F6' },
  purple: { label: 'Roxo', hex: '#9333EA', brightHex: '#A855F7' },
  green: { label: 'Verde', hex: '#16A34A', brightHex: '#22C55E' },
  orange: { label: 'Laranja', hex: '#EA580C', brightHex: '#F97316' },
  pink: { label: 'Rosa', hex: '#DB2777', brightHex: '#EC4899' },
};

export const BACKGROUND_PRESETS: Record<
  Exclude<BackgroundPreset, 'image'>,
  { label: string; bg: string; surface: string; surface2: string }
> = {
  black: {
    label: 'Preto',
    bg: '#060608',
    surface: '#0E090B',
    surface2: '#160C10',
  },
  graphite: {
    label: 'Grafite',
    bg: '#0D0E12',
    surface: '#14151B',
    surface2: '#1B1D24',
  },
  darkgray: {
    label: 'Cinza escuro',
    bg: '#131418',
    surface: '#1B1C22',
    surface2: '#23252C',
  },
};

export const SECTION_DEFAULT_COLORS: SidebarCustomColors = {
  home: '#EF4444',
  streams: '#3B82F6',
  personalization: '#A855F7',
  account: '#22C55E',
  settings: '#71717A',
};

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  schemaVersion: CURRENT_PREFERENCES_SCHEMA_VERSION,
  accentPreset: 'red',
  customAccentHex: '#DC2626',
  backgroundPreset: 'black',
  backgroundImageDataUrl: null,
  backgroundOverlayOpacity: 78,
  sidebarThemeMode: 'per-section',
  sidebarUnifiedColor: '#DC2626',
  sidebarCustomColors: { ...SECTION_DEFAULT_COLORS },
  sidebarGlowEnabled: true,
  sidebarGlowIntensity: 65,
  uiDensity: 'comfortable',
  autoOpenFloatingPanel: false,
  showPreLivePreview: true,
  viewerStartMuted: false,
  liveBadgeStyle: 'prominent',
  visualTheme: {
    ...DEFAULT_VISUAL_THEME,
    elementStyles: { ...DEFAULT_VISUAL_THEME.elementStyles },
    controls: { ...DEFAULT_VISUAL_CONTROLS },
  },
  updatedAt: 0,
};

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|avif);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_SERVER_MEDIA_RE = /^\/api\/media\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|avif)$/i;
const SAFE_IDB_MEDIA_RE = /^idb:bg-[a-zA-Z0-9_-]+$/;
export const SAFE_SUPABASE_MEDIA_RE = /^sb:\/\/blackstream-media\/[a-zA-Z0-9_-]+\/(avatar|banner|background|chatbg)\/[a-zA-Z0-9_.-]+\.(png|jpg|jpeg|webp|avif)$/i;
const MAX_BG_IMAGE_CHARS = 16_000_000;

export function normalizeHexColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (HEX_COLOR_RE.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  return fallback;
}

export function sanitizeBackgroundImageDataUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (
    SAFE_SERVER_MEDIA_RE.test(trimmed) ||
    SAFE_IDB_MEDIA_RE.test(trimmed) ||
    SAFE_SUPABASE_MEDIA_RE.test(trimmed)
  ) {
    return trimmed;
  }
  if (trimmed.length > MAX_BG_IMAGE_CHARS) return null;
  if (!SAFE_DATA_IMAGE_RE.test(trimmed)) return null;
  return trimmed;
}

function clampRange(
  val: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function sanitizeStyleId(
  val: unknown,
  fallback: VisualEffectStyleId,
): VisualEffectStyleId {
  if (typeof val === 'string' && VALID_VISUAL_STYLE_IDS.has(val as VisualEffectStyleId)) {
    return val as VisualEffectStyleId;
  }
  return fallback;
}

export function sanitizeVisualTheme(
  input: unknown,
  base: VisualThemeConfig = DEFAULT_VISUAL_THEME,
): VisualThemeConfig {
  const src =
    input && typeof input === 'object' ? (input as Record<string, unknown>) : {};

  const mode: 'unified' | 'per-element' =
    src.mode === 'unified' || src.mode === 'per-element'
      ? src.mode
      : base.mode;

  const globalStyle = sanitizeStyleId(src.globalStyle, base.globalStyle);

  const rawEls =
    src.elementStyles && typeof src.elementStyles === 'object'
      ? (src.elementStyles as Record<string, unknown>)
      : {};

  const elementStyles = { ...base.elementStyles };
  for (const target of VISUAL_ELEMENT_TARGETS) {
    elementStyles[target.id] = sanitizeStyleId(
      rawEls[target.id],
      base.elementStyles[target.id] ?? 'default',
    );
  }

  const motionLevel: MotionLevel =
    src.motionLevel === 'off' ||
    src.motionLevel === 'soft' ||
    src.motionLevel === 'dynamic'
      ? src.motionLevel
      : base.motionLevel;

  const animationsEnabled =
    typeof src.animationsEnabled === 'boolean'
      ? src.animationsEnabled
      : base.animationsEnabled;

  const rawControls =
    src.controls && typeof src.controls === 'object'
      ? (src.controls as Record<string, unknown>)
      : {};

  const controls: VisualThemeControls = {
    primaryColor: normalizeHexColor(
      rawControls.primaryColor,
      base.controls.primaryColor,
    ),
    secondaryColor: normalizeHexColor(
      rawControls.secondaryColor,
      base.controls.secondaryColor,
    ),
    glowIntensity: clampRange(
      rawControls.glowIntensity,
      0,
      100,
      base.controls.glowIntensity,
    ),
    shadowIntensity: clampRange(
      rawControls.shadowIntensity,
      0,
      100,
      base.controls.shadowIntensity,
    ),
    depth3d: clampRange(rawControls.depth3d, 0, 100, base.controls.depth3d),
    transparency: clampRange(
      rawControls.transparency,
      0,
      100,
      base.controls.transparency,
    ),
    animationSpeed: clampRange(
      rawControls.animationSpeed,
      25,
      200,
      base.controls.animationSpeed,
    ),
    motionIntensity: clampRange(
      rawControls.motionIntensity,
      0,
      100,
      base.controls.motionIntensity,
    ),
    borderThickness: clampRange(
      rawControls.borderThickness,
      1,
      4,
      base.controls.borderThickness,
    ),
    borderRadius: clampRange(
      rawControls.borderRadius,
      4,
      24,
      base.controls.borderRadius,
    ),
  };

  return {
    mode,
    globalStyle,
    elementStyles,
    motionLevel,
    animationsEnabled,
    controls,
  };
}

function collectUnknownPreferenceFields(
  src: Record<string, unknown>,
  baseExtras?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const merged: Record<string, unknown> = {};
  if (baseExtras && typeof baseExtras === 'object') {
    for (const [k, v] of Object.entries(baseExtras)) {
      if (!FORBIDDEN_EXTRA_KEYS.has(k) && v !== undefined) {
        merged[k] = v;
      }
    }
  }
  if (src._legacyFields && typeof src._legacyFields === 'object' && !Array.isArray(src._legacyFields)) {
    for (const [k, v] of Object.entries(src._legacyFields as Record<string, unknown>)) {
      if (!FORBIDDEN_EXTRA_KEYS.has(k) && v !== undefined) {
        merged[k] = v;
      }
    }
  }
  for (const [k, v] of Object.entries(src)) {
    if (KNOWN_PREFERENCES_KEYS.has(k) || FORBIDDEN_EXTRA_KEYS.has(k) || v === undefined) {
      continue;
    }
    if (Object.keys(merged).length >= 30) break;
    merged[k] = v;
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

export function migrateUserPreferences(
  input: unknown,
  base: UserPreferences = DEFAULT_USER_PREFERENCES,
): UserPreferences {
  if (!input || typeof input !== 'object') {
    return sanitizeUserPreferences({}, base);
  }
  const raw = input as Record<string, unknown>;
  const mapped: Record<string, unknown> = { ...raw };

  // Non-destructive legacy field mappings (only fill when canonical key is absent)
  if (mapped.accentPreset === undefined) {
    if (typeof mapped.accent === 'string') {
      mapped.accentPreset = mapped.accent;
    } else if (typeof mapped.themePreset === 'string') {
      mapped.accentPreset = mapped.themePreset;
    }
  }
  if (mapped.customAccentHex === undefined && typeof mapped.accentColor === 'string') {
    mapped.customAccentHex = mapped.accentColor;
  }
  if (mapped.backgroundPreset === undefined && typeof mapped.background === 'string') {
    mapped.backgroundPreset = mapped.background;
  }
  if (mapped.backgroundImageDataUrl === undefined) {
    if (typeof mapped.backgroundImage === 'string' || mapped.backgroundImage === null) {
      mapped.backgroundImageDataUrl = mapped.backgroundImage;
    } else if (typeof mapped.backgroundImageUrl === 'string' || mapped.backgroundImageUrl === null) {
      mapped.backgroundImageDataUrl = mapped.backgroundImageUrl;
    }
  }
  if (mapped.sidebarUnifiedColor === undefined && typeof mapped.sidebarColor === 'string') {
    mapped.sidebarUnifiedColor = mapped.sidebarColor;
  }
  if (
    mapped.visualTheme === undefined &&
    typeof mapped.visualStyle === 'string' &&
    VALID_VISUAL_STYLE_IDS.has(mapped.visualStyle as VisualEffectStyleId)
  ) {
    mapped.visualTheme = {
      ...base.visualTheme,
      globalStyle: mapped.visualStyle,
    };
  }

  return sanitizeUserPreferences(mapped, base);
}

export function sanitizeUserPreferences(
  input: unknown,
  base: UserPreferences = DEFAULT_USER_PREFERENCES,
): UserPreferences {
  const src =
    input && typeof input === 'object' ? (input as Record<string, unknown>) : {};

  const accentPreset: AccentPreset =
    src.accentPreset === 'red' ||
    src.accentPreset === 'blue' ||
    src.accentPreset === 'purple' ||
    src.accentPreset === 'green' ||
    src.accentPreset === 'orange' ||
    src.accentPreset === 'pink' ||
    src.accentPreset === 'custom'
      ? src.accentPreset
      : base.accentPreset;

  const backgroundPreset: BackgroundPreset =
    src.backgroundPreset === 'black' ||
    src.backgroundPreset === 'graphite' ||
    src.backgroundPreset === 'darkgray' ||
    src.backgroundPreset === 'image'
      ? src.backgroundPreset
      : base.backgroundPreset;

  const backgroundImageDataUrl =
    src.backgroundImageDataUrl === null
      ? null
      : src.backgroundImageDataUrl !== undefined
        ? sanitizeBackgroundImageDataUrl(src.backgroundImageDataUrl)
        : base.backgroundImageDataUrl;

  const effectiveBgPreset: BackgroundPreset =
    backgroundPreset === 'image' && !backgroundImageDataUrl
      ? 'black'
      : backgroundPreset;

  const backgroundOverlayOpacity = clampRange(
    src.backgroundOverlayOpacity,
    10,
    92,
    base.backgroundOverlayOpacity,
  );

  const sidebarThemeMode: SidebarThemeMode =
    src.sidebarThemeMode === 'per-section' ||
    src.sidebarThemeMode === 'unified' ||
    src.sidebarThemeMode === 'custom'
      ? src.sidebarThemeMode
      : base.sidebarThemeMode;

  const rawCustom =
    src.sidebarCustomColors && typeof src.sidebarCustomColors === 'object'
      ? (src.sidebarCustomColors as Record<string, unknown>)
      : {};

  const sidebarCustomColors: SidebarCustomColors = {
    home: normalizeHexColor(rawCustom.home, base.sidebarCustomColors.home),
    streams: normalizeHexColor(
      rawCustom.streams,
      base.sidebarCustomColors.streams,
    ),
    personalization: normalizeHexColor(
      rawCustom.personalization,
      base.sidebarCustomColors.personalization,
    ),
    account: normalizeHexColor(
      rawCustom.account,
      base.sidebarCustomColors.account,
    ),
    settings: normalizeHexColor(
      rawCustom.settings,
      base.sidebarCustomColors.settings,
    ),
  };

  const sidebarGlowIntensity = clampRange(
    src.sidebarGlowIntensity,
    0,
    100,
    base.sidebarGlowIntensity,
  );

  const uiDensity: UiDensity =
    src.uiDensity === 'compact' || src.uiDensity === 'comfortable'
      ? src.uiDensity
      : base.uiDensity;

  const liveBadgeStyle: 'subtle' | 'prominent' =
    src.liveBadgeStyle === 'subtle' || src.liveBadgeStyle === 'prominent'
      ? src.liveBadgeStyle
      : base.liveBadgeStyle;

  const visualTheme = sanitizeVisualTheme(src.visualTheme, base.visualTheme);
  const legacyFields = collectUnknownPreferenceFields(src, base._legacyFields);

  const result: UserPreferences = {
    schemaVersion: CURRENT_PREFERENCES_SCHEMA_VERSION,
    accentPreset,
    customAccentHex: normalizeHexColor(
      src.customAccentHex,
      base.customAccentHex,
    ),
    backgroundPreset: effectiveBgPreset,
    backgroundImageDataUrl,
    backgroundOverlayOpacity,
    sidebarThemeMode,
    sidebarUnifiedColor: normalizeHexColor(
      src.sidebarUnifiedColor,
      base.sidebarUnifiedColor,
    ),
    sidebarCustomColors,
    sidebarGlowEnabled:
      typeof src.sidebarGlowEnabled === 'boolean'
        ? src.sidebarGlowEnabled
        : base.sidebarGlowEnabled,
    sidebarGlowIntensity,
    uiDensity,
    autoOpenFloatingPanel:
      typeof src.autoOpenFloatingPanel === 'boolean'
        ? src.autoOpenFloatingPanel
        : base.autoOpenFloatingPanel,
    showPreLivePreview:
      typeof src.showPreLivePreview === 'boolean'
        ? src.showPreLivePreview
        : base.showPreLivePreview,
    viewerStartMuted:
      typeof src.viewerStartMuted === 'boolean'
        ? src.viewerStartMuted
        : base.viewerStartMuted,
    liveBadgeStyle,
    visualTheme,
    updatedAt:
      typeof src.updatedAt === 'number' && Number.isFinite(src.updatedAt)
        ? src.updatedAt
        : Date.now(),
  };

  if (legacyFields) {
    result._legacyFields = legacyFields;
  }

  return result;
}

export function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex, '#DC2626').slice(1);
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [r, g, b];
}

export function lightenHex(hex: string, amount = 0.22): string {
  const [r, g, b] = hexToRgbTuple(hex);
  const mix = (c: number) =>
    Math.min(255, Math.round(c + (255 - c) * amount))
      .toString(16)
      .padStart(2, '0');
  return `#${mix(r)}${mix(g)}${mix(b)}`.toUpperCase();
}

export function resolveAccentColors(prefs: UserPreferences): {
  hex: string;
  brightHex: string;
  rgb: string;
} {
  if (prefs.accentPreset === 'custom') {
    const hex = normalizeHexColor(prefs.customAccentHex, '#DC2626');
    const [r, g, b] = hexToRgbTuple(hex);
    return {
      hex,
      brightHex: lightenHex(hex, 0.2),
      rgb: `${r}, ${g}, ${b}`,
    };
  }
  const preset = ACCENT_PRESETS[prefs.accentPreset];
  const [r, g, b] = hexToRgbTuple(preset.hex);
  return {
    hex: preset.hex,
    brightHex: preset.brightHex,
    rgb: `${r}, ${g}, ${b}`,
  };
}

export const ACTIVE_THEME_CACHE_STORAGE_KEY = 'black_stream_active_theme_cache_v1';
const MAX_CACHED_INLINE_BG_CHARS = 65_536;

interface ActiveThemeCachePayload {
  version: 1;
  scope: 'account';
  userId?: string;
  hasCustomBackgroundImage?: boolean;
  preferences: UserPreferences;
  cachedAt: number;
}

function preparePreferencesForThemeCache(
  prefs: UserPreferences,
  stripBackgroundImage = false,
): UserPreferences {
  const sanitized = migrateUserPreferences(prefs, DEFAULT_USER_PREFERENCES);
  const bg = sanitized.backgroundImageDataUrl;
  const shouldOmitInlineBg =
    stripBackgroundImage ||
    (typeof bg === 'string' &&
      bg.startsWith('data:') &&
      bg.length > MAX_CACHED_INLINE_BG_CHARS);

  if (!shouldOmitInlineBg) {
    return sanitized;
  }
  return {
    ...sanitized,
    backgroundImageDataUrl: null,
  };
}

export function saveAccountThemeCache(
  userId: string,
  prefs: UserPreferences,
  persistent = true,
): void {
  if (typeof window === 'undefined') return;
  const primary = persistent ? window.localStorage : window.sessionStorage;
  const secondary = persistent ? window.sessionStorage : window.localStorage;

  try {
    secondary.removeItem(ACTIVE_THEME_CACHE_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }

  const sanitizedFull = migrateUserPreferences(prefs, DEFAULT_USER_PREFERENCES);
  const hasCustomBackgroundImage =
    sanitizedFull.backgroundPreset === 'image' &&
    Boolean(sanitizedFull.backgroundImageDataUrl);

  const write = (stripBackgroundImage: boolean): boolean => {
    try {
      const payload: ActiveThemeCachePayload = {
        version: 1,
        scope: 'account',
        userId: typeof userId === 'string' && userId.trim() ? userId.trim() : undefined,
        hasCustomBackgroundImage,
        preferences: preparePreferencesForThemeCache(
          sanitizedFull,
          stripBackgroundImage,
        ),
        cachedAt: Date.now(),
      };
      primary.setItem(ACTIVE_THEME_CACHE_STORAGE_KEY, JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  };

  if (!write(false)) {
    write(true);
  }
}

export function clearAccountThemeCache(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(ACTIVE_THEME_CACHE_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
  try {
    window.sessionStorage.removeItem(ACTIVE_THEME_CACHE_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function loadAccountThemeCache(): {
  userId?: string;
  hasCustomBackgroundImage?: boolean;
  preferences: UserPreferences;
} | null {
  if (typeof window === 'undefined') return null;
  const storages: Storage[] = [];
  try {
    storages.push(window.sessionStorage);
  } catch {
    // Ignore restricted sessionStorage
  }
  try {
    storages.push(window.localStorage);
  } catch {
    // Ignore restricted localStorage
  }

  for (const storage of storages) {
    try {
      const raw = storage.getItem(ACTIVE_THEME_CACHE_STORAGE_KEY);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object') continue;
      const record = parsed as Partial<ActiveThemeCachePayload>;
      if (
        record.scope !== 'account' ||
        !record.preferences ||
        typeof record.preferences !== 'object'
      ) {
        continue;
      }
      return {
        userId: typeof record.userId === 'string' ? record.userId : undefined,
        hasCustomBackgroundImage: record.hasCustomBackgroundImage === true,
        preferences: migrateUserPreferences(
          record.preferences,
          DEFAULT_USER_PREFERENCES,
        ),
      };
    } catch {
      // Ignore corrupt cache entry and check next storage
    }
  }
  return null;
}

export function hasAccountThemeCache(): boolean {
  return loadAccountThemeCache() !== null;
}

export function loadInitialPreferences(): UserPreferences {
  const cachedAccount = loadAccountThemeCache();
  if (cachedAccount) {
    return cachedAccount.preferences;
  }
  return loadGuestPreferences();
}

export function hasCustomBackgroundActive(prefs: UserPreferences): boolean {
  if (prefs.backgroundPreset === 'image' && Boolean(prefs.backgroundImageDataUrl)) {
    return true;
  }
  if (!prefs.backgroundImageDataUrl && prefs.backgroundPreset === 'black') {
    const cached = loadAccountThemeCache();
    if (
      cached?.hasCustomBackgroundImage === true &&
      cached.preferences.backgroundImageDataUrl === null
    ) {
      return true;
    }
  }
  return false;
}

export function hasActiveVisualPersonalization(prefs: UserPreferences): boolean {
  if (hasCustomBackgroundActive(prefs)) {
    return true;
  }
  if (prefs.backgroundPreset !== DEFAULT_USER_PREFERENCES.backgroundPreset) {
    return true;
  }
  if (prefs.accentPreset !== DEFAULT_USER_PREFERENCES.accentPreset) {
    return true;
  }
  for (const target of VISUAL_ELEMENT_TARGETS) {
    if (resolveEffectiveElementStyle(prefs.visualTheme, target.id) !== 'default') {
      return true;
    }
  }
  return false;
}

export function getPreferencesDocumentSignature(prefs: UserPreferences): string {
  return JSON.stringify({
    accentPreset: prefs.accentPreset,
    customAccentHex: prefs.customAccentHex,
    backgroundPreset: prefs.backgroundPreset,
    hasCustomBackground: hasCustomBackgroundActive(prefs),
    hasVisualPersonalization: hasActiveVisualPersonalization(prefs),
    uiDensity: prefs.uiDensity,
    visualTheme: prefs.visualTheme,
  });
}

export function stripAnimeCategoryFromPreferences(
  prefs: UserPreferences,
): UserPreferences {
  const sanitizedVisualTheme = stripAnimeCategoryFromVisualTheme(prefs.visualTheme);
  if (sanitizedVisualTheme === prefs.visualTheme) {
    return prefs;
  }
  return {
    ...prefs,
    visualTheme: sanitizedVisualTheme,
  };
}

export function loadGuestPreferences(): UserPreferences {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_USER_PREFERENCES };
  }
  for (const key of LEGACY_GUEST_PREFERENCES_KEYS) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as unknown;
      const migrated = stripAnimeCategoryFromPreferences(
        migrateUserPreferences(parsed, DEFAULT_USER_PREFERENCES),
      );
      if (key !== GUEST_PREFERENCES_STORAGE_KEY) {
        // Non-destructive copy into current key while preserving old key
        saveGuestPreferences(migrated);
      }
      return migrated;
    } catch {
      // Try next fallback key if a key is malformed
    }
  }
  return { ...DEFAULT_USER_PREFERENCES };
}

export function saveGuestPreferences(prefs: UserPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    const guestSafe = stripAnimeCategoryFromPreferences(prefs);
    window.localStorage.setItem(
      GUEST_PREFERENCES_STORAGE_KEY,
      JSON.stringify(guestSafe),
    );
  } catch {
    // Ignore storage quota failure
  }
}

export function hasCustomGuestPreferences(): boolean {
  if (typeof window === 'undefined') return false;
  for (const key of LEGACY_GUEST_PREFERENCES_KEYS) {
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const guest = migrateUserPreferences(
        JSON.parse(raw),
        DEFAULT_USER_PREFERENCES,
      );
      const {
        updatedAt: _gUpd,
        schemaVersion: _gVer,
        _legacyFields: _gExtra,
        ...gRest
      } = guest;
      const {
        updatedAt: _dUpd,
        schemaVersion: _dVer,
        _legacyFields: _dExtra,
        ...dRest
      } = DEFAULT_USER_PREFERENCES;
      return JSON.stringify(gRest) !== JSON.stringify(dRest);
    } catch {
      // Ignore corrupt entry and check next key
    }
  }
  return false;
}

const TARGET_ATTR_MAP: Record<VisualElementTarget, string> = {
  sidebar: 'data-bs-fx-sidebar',
  buttons: 'data-bs-fx-buttons',
  panels: 'data-bs-fx-panels',
  borders: 'data-bs-fx-borders',
  player: 'data-bs-fx-player',
  floatingPanel: 'data-bs-fx-floating',
  miniPlayer: 'data-bs-fx-mini',
  chat: 'data-bs-fx-chat',
  dialogs: 'data-bs-fx-dialogs',
};

function setCssVarIfChanged(
  root: HTMLElement,
  name: string,
  value: string,
): void {
  if (root.style.getPropertyValue(name) !== value) {
    root.style.setProperty(name, value);
  }
}

function setAttrIfChanged(
  root: HTMLElement,
  name: string,
  value: string,
): void {
  if (root.getAttribute(name) !== value) {
    root.setAttribute(name, value);
  }
}

export function applyPreferencesToDocument(prefs: UserPreferences): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const accent = resolveAccentColors(prefs);
  const bgSpec =
    prefs.backgroundPreset === 'image'
      ? BACKGROUND_PRESETS.black
      : BACKGROUND_PRESETS[prefs.backgroundPreset];

  setCssVarIfChanged(root, '--bs-bg', bgSpec.bg);
  setCssVarIfChanged(root, '--bs-surface', bgSpec.surface);
  setCssVarIfChanged(root, '--bs-surface-2', bgSpec.surface2);
  setCssVarIfChanged(root, '--bs-accent', accent.hex);
  setCssVarIfChanged(root, '--bs-accent-bright', accent.brightHex);
  setCssVarIfChanged(root, '--bs-accent-rgb', accent.rgb);
  setAttrIfChanged(root, 'data-density', prefs.uiDensity);
  setAttrIfChanged(
    root,
    'data-bs-custom-bg',
    hasCustomBackgroundActive(prefs) ? 'true' : 'false',
  );
  setAttrIfChanged(
    root,
    'data-bs-theme-personalized',
    hasActiveVisualPersonalization(prefs) ? 'true' : 'false',
  );

  // Apply 15-style visual effect CSS variables & element attributes
  const fxVars = buildVisualThemeCssVars(prefs.visualTheme, hexToRgbTuple);
  for (const [key, val] of Object.entries(fxVars)) {
    setCssVarIfChanged(root, key, val);
  }
  setAttrIfChanged(
    root,
    'data-bs-motion',
    prefs.visualTheme.animationsEnabled ? prefs.visualTheme.motionLevel : 'off',
  );
  setAttrIfChanged(
    root,
    'data-bs-animations',
    prefs.visualTheme.animationsEnabled ? 'on' : 'off',
  );

  for (const target of VISUAL_ELEMENT_TARGETS) {
    const resolved = resolveEffectiveElementStyle(prefs.visualTheme, target.id);
    setAttrIfChanged(root, TARGET_ATTR_MAP[target.id], resolved);
  }

  const themeMeta = document.querySelector?.('meta[name="theme-color"]');
  if (themeMeta && themeMeta.getAttribute('content') !== bgSpec.bg) {
    themeMeta.setAttribute('content', bgSpec.bg);
  }
}

export const BLACK_BOOST_STORAGE_KEY = 'black_stream_black_boost_v1';

export const DEFAULT_BLACK_BOOST_CONFIG: BlackBoostConfig = {
  mode: 'balanced',
  customMaxMbps: 20,
};

const VALID_BLACK_BOOST_MODES = new Set<BlackBoostMode>([
  'economic',
  'balanced',
  'high',
  'custom',
]);

export function sanitizeBlackBoostConfig(raw: unknown): BlackBoostConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_BLACK_BOOST_CONFIG };
  }
  const src = raw as Partial<BlackBoostConfig>;
  const mode: BlackBoostMode =
    typeof src.mode === 'string' && VALID_BLACK_BOOST_MODES.has(src.mode as BlackBoostMode)
      ? (src.mode as BlackBoostMode)
      : DEFAULT_BLACK_BOOST_CONFIG.mode;
  const rawMbps =
    typeof src.customMaxMbps === 'number' && Number.isFinite(src.customMaxMbps)
      ? Math.round(src.customMaxMbps)
      : DEFAULT_BLACK_BOOST_CONFIG.customMaxMbps;
  const customMaxMbps = Math.min(
    MAX_MANUAL_BITRATE_MBPS,
    Math.max(MIN_MANUAL_BITRATE_MBPS, rawMbps),
  );
  return { mode, customMaxMbps };
}

export function getStoredBlackBoostConfig(): BlackBoostConfig {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_BLACK_BOOST_CONFIG };
  }
  try {
    const raw = window.localStorage.getItem(BLACK_BOOST_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_BLACK_BOOST_CONFIG };
    return sanitizeBlackBoostConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_BLACK_BOOST_CONFIG };
  }
}

export function setStoredBlackBoostConfig(config: BlackBoostConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      BLACK_BOOST_STORAGE_KEY,
      JSON.stringify(sanitizeBlackBoostConfig(config)),
    );
  } catch {
    // Ignore storage failure
  }
}

export function sanitizePlayerSettingsPayload(
  raw: unknown,
  fallback?: {
    blackBoostConfig?: BlackBoostConfig;
    hwMode?: 'auto' | 'enabled' | 'disabled';
    shortcutMap?: Record<string, unknown>;
  },
): {
  schemaVersion: number;
  blackBoostConfig: BlackBoostConfig;
  hwMode: 'auto' | 'enabled' | 'disabled';
  shortcutMap: Record<string, unknown>;
  updatedAt: number;
} {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const hwRaw = src.hwMode ?? fallback?.hwMode;
  const hwMode: 'auto' | 'enabled' | 'disabled' =
    hwRaw === 'auto' || hwRaw === 'enabled' || hwRaw === 'disabled'
      ? hwRaw
      : 'auto';
  const rawShortcuts =
    src.shortcutMap && typeof src.shortcutMap === 'object' && !Array.isArray(src.shortcutMap)
      ? (src.shortcutMap as Record<string, unknown>)
      : fallback?.shortcutMap ?? {};
  return {
    schemaVersion: 1,
    blackBoostConfig: sanitizeBlackBoostConfig(
      src.blackBoostConfig ?? fallback?.blackBoostConfig,
    ),
    hwMode,
    shortcutMap: { ...rawShortcuts },
    updatedAt:
      typeof src.updatedAt === 'number' && Number.isFinite(src.updatedAt)
        ? src.updatedAt
        : Date.now(),
  };
}

