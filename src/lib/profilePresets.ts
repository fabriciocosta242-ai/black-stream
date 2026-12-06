import type { CSSProperties } from 'react';
import type {
  ChatBackgroundPreset,
  ChatBubbleShape,
  ChatConversationTheme,
  ChatCustomizationConfig,
  ChatSubtleEffect,
  PrivacyAudience,
  ProfileBannerAppearance,
  ProfileBannerFitMode,
  ProfileBannerPresetId,
  ProfileBannerTransform,
  ProfileCustomizationConfig,
  ProfileElementStyle,
  ProfilePrivacyConfig,
  ProfileVisualThemeId,
} from '../shared/types.ts';

export interface BlackStreamBannerPreset {
  id: ProfileBannerPresetId;
  name: string;
  subtitle: string;
  accent: string;
  style: CSSProperties;
}

export const BLACK_STREAM_BANNERS: BlackStreamBannerPreset[] = [
  {
    id: 'gamer-red-black',
    name: 'Vermelho e preto gamer',
    subtitle: 'Contraste agressivo com feixes diagonais carmesim',
    accent: '#EF4444',
    style: {
      backgroundColor: '#070507',
      backgroundImage:
        'radial-gradient(80% 110% at 15% 15%, rgba(220, 38, 38, 0.52) 0%, transparent 62%), radial-gradient(60% 85% at 88% 85%, rgba(153, 27, 27, 0.44) 0%, transparent 60%), repeating-linear-gradient(-45deg, rgba(239, 68, 68, 0.08) 0px, rgba(239, 68, 68, 0.08) 2px, transparent 2px, transparent 16px)',
    },
  },
  {
    id: 'neon-blue',
    name: 'Azul neon',
    subtitle: 'Energia elétrica azulada com horizonte luminoso',
    accent: '#3B82F6',
    style: {
      backgroundColor: '#050914',
      backgroundImage:
        'radial-gradient(75% 100% at 80% 20%, rgba(59, 130, 246, 0.55) 0%, transparent 65%), radial-gradient(60% 90% at 20% 85%, rgba(14, 165, 233, 0.4) 0%, transparent 62%), linear-gradient(125deg, rgba(37, 99, 235, 0.28) 0%, rgba(6, 10, 24, 0.96) 60%, rgba(56, 189, 248, 0.28) 100%)',
    },
  },
  {
    id: 'holo-purple',
    name: 'Roxo holográfico',
    subtitle: 'Camadas violeta e magenta com brilho prismático',
    accent: '#A855F7',
    style: {
      backgroundColor: '#0A0614',
      backgroundImage:
        'radial-gradient(75% 100% at 25% 20%, rgba(168, 85, 247, 0.55) 0%, transparent 62%), radial-gradient(70% 90% at 85% 75%, rgba(236, 72, 153, 0.42) 0%, transparent 60%), linear-gradient(135deg, rgba(147, 51, 234, 0.3) 0%, rgba(12, 8, 22, 0.94) 55%, rgba(56, 189, 248, 0.22) 100%)',
    },
  },
  {
    id: 'futuristic-green',
    name: 'Verde futurista',
    subtitle: 'Matriz esmeralda tática com grade de precisão',
    accent: '#10B981',
    style: {
      backgroundColor: '#04100C',
      backgroundImage:
        'linear-gradient(rgba(16, 185, 129, 0.09) 1px, transparent 1px), linear-gradient(90deg, rgba(16, 185, 129, 0.09) 1px, transparent 1px), radial-gradient(70% 95% at 75% 25%, rgba(16, 185, 129, 0.48) 0%, transparent 65%)',
      backgroundSize: '26px 26px, 26px 26px, 100% 100%',
    },
  },
  {
    id: 'cyberpunk',
    name: 'Cyberpunk',
    subtitle: 'Duplo neon ciano e magenta sobre varredura noturna',
    accent: '#EC4899',
    style: {
      backgroundColor: '#080612',
      backgroundImage:
        'repeating-linear-gradient(0deg, rgba(255, 255, 255, 0.035) 0px, rgba(255, 255, 255, 0.035) 1px, transparent 1px, transparent 4px), radial-gradient(70% 100% at 15% 20%, rgba(6, 182, 212, 0.48) 0%, transparent 60%), radial-gradient(70% 100% at 85% 80%, rgba(236, 72, 153, 0.5) 0%, transparent 60%)',
    },
  },
  {
    id: 'galaxy',
    name: 'Galáxia',
    subtitle: 'Nebulosa profunda com poeira estelar luminosa',
    accent: '#818CF8',
    style: {
      backgroundColor: '#050510',
      backgroundImage:
        'radial-gradient(2px 2px at 18% 28%, rgba(255,255,255,0.85), transparent), radial-gradient(1.5px 1.5px at 42% 68%, rgba(255,255,255,0.7), transparent), radial-gradient(2px 2px at 74% 34%, rgba(196,181,253,0.9), transparent), radial-gradient(1.5px 1.5px at 88% 74%, rgba(255,255,255,0.65), transparent), radial-gradient(75% 110% at 30% 45%, rgba(99, 102, 241, 0.42) 0%, transparent 65%), radial-gradient(65% 95% at 78% 60%, rgba(168, 85, 247, 0.38) 0%, transparent 60%)',
    },
  },
  {
    id: 'tech',
    name: 'Tecnologia',
    subtitle: 'Circuito HUD técnico em azul ciano de alta precisão',
    accent: '#0EA5E9',
    style: {
      backgroundColor: '#050B12',
      backgroundImage:
        'linear-gradient(rgba(14, 165, 233, 0.11) 1px, transparent 1px), linear-gradient(90deg, rgba(14, 165, 233, 0.11) 1px, transparent 1px), radial-gradient(85% 100% at 50% 0%, rgba(14, 165, 233, 0.36) 0%, transparent 70%)',
      backgroundSize: '20px 20px, 20px 20px, 100% 100%',
    },
  },
  {
    id: 'carbon-fiber',
    name: 'Fibra de carbono',
    subtitle: 'Malha trançada automotiva com faixa carmesim',
    accent: '#DC2626',
    style: {
      backgroundColor: '#0B0C10',
      backgroundImage:
        'linear-gradient(45deg, rgba(255, 255, 255, 0.055) 25%, transparent 25%), linear-gradient(-45deg, rgba(255, 255, 255, 0.055) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(0, 0, 0, 0.55) 75%), linear-gradient(-45deg, transparent 75%, rgba(0, 0, 0, 0.55) 75%), radial-gradient(75% 90% at 85% 15%, rgba(220, 38, 38, 0.34) 0%, transparent 65%)',
      backgroundSize: '14px 14px, 14px 14px, 14px 14px, 14px 14px, 100% 100%',
      backgroundPosition: '0 0, 0 7px, 7px -7px, -7px 0, 0 0',
    },
  },
  {
    id: 'holographic',
    name: 'Holográfico',
    subtitle: 'Superfície prismática iridescente com reflexos contínuos',
    accent: '#22D3EE',
    style: {
      backgroundColor: '#090A12',
      backgroundImage:
        'linear-gradient(125deg, rgba(34, 211, 238, 0.38) 0%, rgba(168, 85, 247, 0.34) 35%, rgba(236, 72, 153, 0.34) 68%, rgba(250, 204, 21, 0.24) 100%)',
    },
  },
];

const VALID_BANNER_PRESET_IDS = new Set<ProfileBannerPresetId>(
  BLACK_STREAM_BANNERS.map((b) => b.id),
);

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SAFE_LOCAL_MEDIA_RE = /^\/api\/media\/[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|avif)$/i;
const SAFE_SUPABASE_MEDIA_RE = /^sb:\/\/blackstream-media\/[a-zA-Z0-9_-]+\/(avatar|banner|background|chatbg)\/[a-zA-Z0-9_.-]+\.(png|jpg|jpeg|webp|avif)$/i;
const SAFE_OAUTH_AVATAR_HTTPS_RE =
  /^https:\/\/(?:[a-z0-9-]+\.googleusercontent\.com|[a-z0-9-]+\.ggpht\.com)\/[^"'<>\s]{1,512}$/i;
const USERNAME_CLEAN_RE = /[^a-z0-9_.]/g;

export function normalizeHex(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

export function sanitizeUsername(raw: unknown, fallback = 'streamer'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(USERNAME_CLEAN_RE, '')
    .replace(/^[_.]+|[_.]+$/g, '')
    .slice(0, 24);
  return cleaned.length >= 3 ? cleaned : fallback;
}

export function sanitizeBio(raw: unknown, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  return raw.replace(/\r\n/g, '\n').trim().slice(0, 280);
}

export function sanitizeMediaUrl(
  raw: unknown,
  options?: { allowPreset?: boolean; allowOAuthAvatar?: boolean },
): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (SAFE_LOCAL_MEDIA_RE.test(trimmed) || SAFE_SUPABASE_MEDIA_RE.test(trimmed)) {
    return trimmed;
  }
  if (options?.allowOAuthAvatar && SAFE_OAUTH_AVATAR_HTTPS_RE.test(trimmed)) {
    return trimmed;
  }
  if (options?.allowPreset && trimmed.startsWith('preset:')) {
    const id = trimmed.slice('preset:'.length) as ProfileBannerPresetId;
    if (VALID_BANNER_PRESET_IDS.has(id)) {
      return `preset:${id}`;
    }
  }
  return null;
}

export function parseBannerPresetId(
  bannerUrl: string | null | undefined,
): ProfileBannerPresetId | null {
  if (!bannerUrl || !bannerUrl.startsWith('preset:')) return null;
  const id = bannerUrl.slice('preset:'.length) as ProfileBannerPresetId;
  return VALID_BANNER_PRESET_IDS.has(id) ? id : null;
}

export function getBannerPresetById(
  id: ProfileBannerPresetId,
): BlackStreamBannerPreset | undefined {
  return BLACK_STREAM_BANNERS.find((b) => b.id === id);
}

const SAFE_SUPABASE_SIGNED_URL_RE =
  /^https:\/\/[a-zA-Z0-9.-]+\/storage\/v1\/object\/(?:sign|public)\/blackstream-media\/[^"'<>\s]+$/;

export function isBannerPhotoUrl(
  bannerUrl: string | null | undefined,
): bannerUrl is string {
  if (!bannerUrl || typeof bannerUrl !== 'string') return false;
  return (
    SAFE_LOCAL_MEDIA_RE.test(bannerUrl) ||
    SAFE_SUPABASE_SIGNED_URL_RE.test(bannerUrl)
  );
}

export function getBannerSurfaceStyle(
  bannerUrl: string | null | undefined,
  fallbackAccent = '#22C55E',
): CSSProperties {
  const presetId = parseBannerPresetId(bannerUrl);
  if (presetId) {
    const preset = getBannerPresetById(presetId);
    if (preset) return preset.style;
  }
  if (isBannerPhotoUrl(bannerUrl)) {
    return {
      backgroundColor: '#07080B',
      backgroundImage: `url("${bannerUrl}")`,
      backgroundSize: 'cover',
      backgroundRepeat: 'no-repeat',
      backgroundPosition: 'center',
    };
  }
  return {
    backgroundColor: '#090D0B',
    backgroundImage: `radial-gradient(80% 100% at 20% 20%, ${fallbackAccent}33 0%, transparent 65%), linear-gradient(135deg, rgba(16, 22, 18, 0.96) 0%, rgba(6, 7, 9, 0.98) 100%)`,
  };
}

export const MIN_BANNER_ZOOM = 1;
export const MAX_BANNER_ZOOM = 3.5;

export const DEFAULT_BANNER_TRANSFORM: ProfileBannerTransform = {
  offsetX: 0,
  offsetY: 0,
  zoom: MIN_BANNER_ZOOM,
  fitMode: 'cover',
};

export function sanitizeBannerTransform(
  raw: unknown,
  base: ProfileBannerTransform = DEFAULT_BANNER_TRANSFORM,
): ProfileBannerTransform {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const clampFloat = (val: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Number(Math.max(min, Math.min(max, n)).toFixed(2));
  };
  const baseZoom = Math.max(
    MIN_BANNER_ZOOM,
    Math.min(MAX_BANNER_ZOOM, Number.isFinite(base.zoom) ? base.zoom : MIN_BANNER_ZOOM),
  );
  // Always normalize to full-bleed 'cover' with zoom >= 1 so legacy or new covers
  // fill 100% of width and height across all four corners with zero black strips.
  const fitMode: ProfileBannerFitMode = 'cover';
  return {
    offsetX: clampFloat(src.offsetX, -50, 50, base.offsetX),
    offsetY: clampFloat(src.offsetY, -50, 50, base.offsetY),
    zoom: clampFloat(src.zoom, MIN_BANNER_ZOOM, MAX_BANNER_ZOOM, baseZoom),
    fitMode,
  };
}

export function buildProfileBannerOverlayStyle(
  appearance: ProfileBannerAppearance,
  overlayOpacity: number,
  accentColor: string,
): CSSProperties {
  const clampedOpacity = Math.max(0, Math.min(80, Number.isFinite(overlayOpacity) ? overlayOpacity : 35));
  const ratio = clampedOpacity / 80; // 0..1

  // Calibrated soft readability scrim: keeps the cover image visible edge-to-edge
  // all the way to the bottom corners without ever creating an opaque black lower half.
  const topAlpha = (0.04 + ratio * 0.14).toFixed(2);
  const midAlpha = (0.08 + ratio * 0.16).toFixed(2);
  const bottomAlpha = (0.24 + ratio * 0.34).toFixed(2); // 0.24..0.58 max

  const background =
    appearance === 'vignette'
      ? `linear-gradient(180deg, rgba(0,0,0,${(0.08 + ratio * 0.18).toFixed(2)}) 0%, rgba(5,6,9,${(0.14 + ratio * 0.18).toFixed(2)}) 52%, rgba(5,6,9,${(0.32 + ratio * 0.32).toFixed(2)}) 100%)`
      : appearance === 'ambient-glow'
        ? `radial-gradient(80% 90% at 22% 85%, ${accentColor}4D 0%, transparent 65%), linear-gradient(180deg, rgba(0,0,0,${topAlpha}) 0%, rgba(5,6,9,${midAlpha}) 55%, rgba(5,6,9,${bottomAlpha}) 100%)`
        : appearance === 'sharp'
          ? `linear-gradient(180deg, rgba(0,0,0,${(ratio * 0.08).toFixed(2)}) 0%, rgba(5,6,9,${(0.05 + ratio * 0.12).toFixed(2)}) 58%, rgba(5,6,9,${(0.18 + ratio * 0.28).toFixed(2)}) 100%)`
          : `linear-gradient(180deg, rgba(0,0,0,${topAlpha}) 0%, rgba(5,6,9,${midAlpha}) 55%, rgba(5,6,9,${bottomAlpha}) 100%)`;

  return {
    background,
    boxShadow:
      appearance === 'luminous-frame'
        ? `inset 0 0 0 2px ${accentColor}AA, inset 0 0 28px ${accentColor}55`
        : undefined,
  };
}

export interface CoverImageLayoutResult {
  renderedWidth: number;
  renderedHeight: number;
  widthPct: number;
  heightPct: number;
  maxOffsetX: number;
  maxOffsetY: number;
  clampedOffsetX: number;
  clampedOffsetY: number;
  style: CSSProperties;
}

/**
 * Shared distortion-free full-bleed cover geometry helper for both the interactive
 * Cover Photo Editor and every rendered Profile Cover Banner.
 * Mathematically guarantees:
 * - 100% width and 100% height coverage across all four corners (renderedWidth >= frameW, renderedHeight >= frameH)
 * - Exact original aspect ratio preservation (zero stretching or deformation)
 * - Flush edge clamping so dragging/zooming can never expose black strips or empty corners
 */
export function computeCoverImageLayout(params: {
  frameWidth: number;
  frameHeight: number;
  naturalWidth: number;
  naturalHeight: number;
  transform?: ProfileBannerTransform | null;
}): CoverImageLayoutResult {
  const safeFrameW = Math.max(1, params.frameWidth);
  const safeFrameH = Math.max(1, params.frameHeight);
  const safeNatW = Math.max(1, params.naturalWidth);
  const safeNatH = Math.max(1, params.naturalHeight);
  const transform = sanitizeBannerTransform(params.transform, DEFAULT_BANNER_TRANSFORM);

  // Full-bleed proportional cover scale: Math.max ensures both dimensions >= frame
  const baseScale = Math.max(safeFrameW / safeNatW, safeFrameH / safeNatH);
  const scale = baseScale * Math.max(MIN_BANNER_ZOOM, transform.zoom);
  const renderedWidth = Math.max(safeFrameW, safeNatW * scale);
  const renderedHeight = Math.max(safeFrameH, safeNatH * scale);

  const widthPct = (renderedWidth / safeFrameW) * 100;
  const heightPct = (renderedHeight / safeFrameH) * 100;

  // Flush edge-to-edge bounds: guarantees left <= 0, right >= frameW, top <= 0, bottom >= frameH
  const maxOffsetX = Math.min(
    50,
    (Math.max(0, renderedWidth - safeFrameW) / 2 / renderedWidth) * 100,
  );
  const maxOffsetY = Math.min(
    50,
    (Math.max(0, renderedHeight - safeFrameH) / 2 / renderedHeight) * 100,
  );

  const clampedOffsetX = Number(
    Math.max(-maxOffsetX, Math.min(maxOffsetX, transform.offsetX)).toFixed(3),
  );
  const clampedOffsetY = Number(
    Math.max(-maxOffsetY, Math.min(maxOffsetY, transform.offsetY)).toFixed(3),
  );

  return {
    renderedWidth,
    renderedHeight,
    widthPct,
    heightPct,
    maxOffsetX: Number(maxOffsetX.toFixed(3)),
    maxOffsetY: Number(maxOffsetY.toFixed(3)),
    clampedOffsetX,
    clampedOffsetY,
    style: {
      position: 'absolute',
      left: '50%',
      top: '50%',
      width: `${widthPct.toFixed(4)}%`,
      height: `${heightPct.toFixed(4)}%`,
      maxWidth: 'none',
      maxHeight: 'none',
      transform: `translate3d(calc(-50% + ${clampedOffsetX}%), calc(-50% + ${clampedOffsetY}%), 0)`,
    },
  };
}

export const CURRENT_PROFILE_CUSTOMIZATION_SCHEMA_VERSION = 2;
export const CURRENT_CHAT_CUSTOMIZATION_SCHEMA_VERSION = 2;

export const DEFAULT_PROFILE_CUSTOMIZATION: ProfileCustomizationConfig = {
  schemaVersion: CURRENT_PROFILE_CUSTOMIZATION_SCHEMA_VERSION,
  accentColor: '#22C55E',
  visualTheme: 'default',
  lightingEnabled: true,
  lightingIntensity: 60,
  bannerAppearance: 'vignette',
  bannerOverlayOpacity: 35,
  elementStyle: 'elevated-3d',
  bannerTransform: { ...DEFAULT_BANNER_TRANSFORM },
};

export interface ChatBackgroundImagePreset {
  id: string;
  name: string;
  subtitle: string;
  style: CSSProperties;
}

export const CHAT_BACKGROUND_IMAGE_PRESETS: ChatBackgroundImagePreset[] = [
  {
    id: 'crimson-horizon',
    name: 'Horizonte Carmesim',
    subtitle: 'Brilho vermelho escuro estilo arena BLACK STREAM',
    style: {
      backgroundColor: '#070507',
      backgroundImage:
        'radial-gradient(85% 95% at 15% 15%, rgba(220, 38, 38, 0.34) 0%, transparent 62%), radial-gradient(70% 80% at 88% 82%, rgba(127, 29, 29, 0.32) 0%, transparent 65%), linear-gradient(155deg, #0D0609 0%, #050507 100%)',
    },
  },
  {
    id: 'cyber-matrix',
    name: 'Matriz Ciber',
    subtitle: 'Grade tática luminosa com profundidade em azul ciano',
    style: {
      backgroundColor: '#050A12',
      backgroundImage:
        'linear-gradient(rgba(34, 211, 238, 0.08) 1px, transparent 1px), linear-gradient(90deg, rgba(34, 211, 238, 0.08) 1px, transparent 1px), radial-gradient(80% 90% at 78% 18%, rgba(14, 165, 233, 0.28) 0%, transparent 65%)',
      backgroundSize: '28px 28px, 28px 28px, 100% 100%',
    },
  },
  {
    id: 'emerald-pulse',
    name: 'Pulso Esmeralda',
    subtitle: 'Atmosfera noturna verde escura com contraste limpo',
    style: {
      backgroundColor: '#040C09',
      backgroundImage:
        'radial-gradient(85% 85% at 22% 85%, rgba(16, 185, 129, 0.28) 0%, transparent 60%), radial-gradient(70% 70% at 85% 15%, rgba(5, 150, 105, 0.22) 0%, transparent 62%)',
    },
  },
  {
    id: 'nebula-violet',
    name: 'Nebulosa Violeta',
    subtitle: 'Galáxia roxa e magenta com pontos estelares sutis',
    style: {
      backgroundColor: '#070511',
      backgroundImage:
        'radial-gradient(2px 2px at 18% 26%, rgba(255,255,255,0.65), transparent), radial-gradient(1.5px 1.5px at 74% 38%, rgba(216,180,254,0.7), transparent), radial-gradient(1.5px 1.5px at 46% 74%, rgba(255,255,255,0.5), transparent), radial-gradient(80% 95% at 20% 20%, rgba(139, 92, 246, 0.3) 0%, transparent 62%), radial-gradient(70% 85% at 85% 80%, rgba(236, 72, 153, 0.24) 0%, transparent 60%)',
    },
  },
  {
    id: 'stealth-carbon',
    name: 'Carbono Tático',
    subtitle: 'Textura escura geométrica discreta para leitura confortável',
    style: {
      backgroundColor: '#08090C',
      backgroundImage:
        'linear-gradient(45deg, rgba(255,255,255,0.03) 25%, transparent 25%), linear-gradient(-45deg, rgba(255,255,255,0.03) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(0,0,0,0.4) 75%), linear-gradient(-45deg, transparent 75%, rgba(0,0,0,0.4) 75%)',
      backgroundSize: '18px 18px',
      backgroundPosition: '0 0, 0 9px, 9px -9px, -9px 0',
    },
  },
];

const VALID_CHAT_PRESET_IMAGE_IDS = new Set(
  CHAT_BACKGROUND_IMAGE_PRESETS.map((p) => p.id),
);

export const DEFAULT_CHAT_CONVERSATION_THEME: ChatConversationTheme = {
  backgroundPreset: 'deep-black',
  customBackgroundColor: '#08090D',
  backgroundImageUrl: null,
  backgroundPresetImageId: 'crimson-horizon',
  backgroundPositionX: 50,
  backgroundPositionY: 50,
  backgroundOverlayOpacity: 50,
  sentBubbleColor: '#DC2626',
  receivedBubbleColor: '#1B1D26',
  bubbleShape: 'modern-tail',
  bubbleRadius: 16,
  subtleEffect: 'subtle-glow',
};

export const DEFAULT_CHAT_CUSTOMIZATION: ChatCustomizationConfig = {
  schemaVersion: CURRENT_CHAT_CUSTOMIZATION_SCHEMA_VERSION,
  ...DEFAULT_CHAT_CONVERSATION_THEME,
  perFriendOverrides: {},
};

export const DEFAULT_PROFILE_PRIVACY: ProfilePrivacyConfig = {
  profileVisibility: 'everyone',
  friendsListVisibility: 'friends',
  allowFriendRequests: 'everyone',
  allowDirectMessages: 'friends',
  showActivityStatus: true,
};

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

const FORBIDDEN_CUSTOM_EXTRA_KEYS = new Set([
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

function collectUnknownObjectFields(
  src: Record<string, unknown>,
  knownKeys: Set<string>,
  baseExtras?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const merged: Record<string, unknown> = {};
  if (baseExtras && typeof baseExtras === 'object') {
    for (const [k, v] of Object.entries(baseExtras)) {
      if (!FORBIDDEN_CUSTOM_EXTRA_KEYS.has(k) && v !== undefined) {
        merged[k] = v;
      }
    }
  }
  if (src._legacyFields && typeof src._legacyFields === 'object' && !Array.isArray(src._legacyFields)) {
    for (const [k, v] of Object.entries(src._legacyFields as Record<string, unknown>)) {
      if (!FORBIDDEN_CUSTOM_EXTRA_KEYS.has(k) && v !== undefined) {
        merged[k] = v;
      }
    }
  }
  for (const [k, v] of Object.entries(src)) {
    if (knownKeys.has(k) || FORBIDDEN_CUSTOM_EXTRA_KEYS.has(k) || v === undefined) {
      continue;
    }
    if (Object.keys(merged).length >= 30) break;
    merged[k] = v;
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

const KNOWN_PROFILE_CUSTOM_KEYS = new Set([
  'schemaVersion',
  'accentColor',
  'visualTheme',
  'lightingEnabled',
  'lightingIntensity',
  'bannerAppearance',
  'bannerOverlayOpacity',
  'elementStyle',
  'bannerTransform',
  '_legacyFields',
]);

const KNOWN_CHAT_CUSTOM_KEYS = new Set([
  'schemaVersion',
  'backgroundPreset',
  'customBackgroundColor',
  'backgroundImageUrl',
  'backgroundPresetImageId',
  'backgroundPositionX',
  'backgroundPositionY',
  'backgroundOverlayOpacity',
  'sentBubbleColor',
  'receivedBubbleColor',
  'bubbleShape',
  'bubbleRadius',
  'subtleEffect',
  'perFriendOverrides',
  '_legacyFields',
]);

export function migrateProfileCustomization(
  raw: unknown,
  base: ProfileCustomizationConfig = DEFAULT_PROFILE_CUSTOMIZATION,
): ProfileCustomizationConfig {
  return sanitizeProfileCustomization(raw, base);
}

export function sanitizeProfileCustomization(
  raw: unknown,
  base: ProfileCustomizationConfig = DEFAULT_PROFILE_CUSTOMIZATION,
): ProfileCustomizationConfig {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const validThemes: ProfileVisualThemeId[] = [
    'default',
    'holographic',
    'glassmorphism',
    'cyberpunk',
    'luxury-gold',
    'aurora',
    'minimalist',
  ];
  const validAppearances: ProfileBannerAppearance[] = [
    'sharp',
    'vignette',
    'ambient-glow',
    'luminous-frame',
    'soft-blur',
  ];
  const validElements: ProfileElementStyle[] = [
    'elevated-3d',
    'frosted-glass',
    'neon-outline',
    'flat-minimal',
  ];

  const legacyFields = collectUnknownObjectFields(
    src,
    KNOWN_PROFILE_CUSTOM_KEYS,
    base._legacyFields,
  );

  const result: ProfileCustomizationConfig = {
    schemaVersion: CURRENT_PROFILE_CUSTOMIZATION_SCHEMA_VERSION,
    accentColor: normalizeHex(src.accentColor, base.accentColor),
    visualTheme: validThemes.includes(src.visualTheme as ProfileVisualThemeId)
      ? (src.visualTheme as ProfileVisualThemeId)
      : base.visualTheme,
    lightingEnabled:
      typeof src.lightingEnabled === 'boolean'
        ? src.lightingEnabled
        : base.lightingEnabled,
    lightingIntensity: clampInt(src.lightingIntensity, 0, 100, base.lightingIntensity),
    bannerAppearance: validAppearances.includes(
      src.bannerAppearance as ProfileBannerAppearance,
    )
      ? (src.bannerAppearance as ProfileBannerAppearance)
      : base.bannerAppearance,
    bannerOverlayOpacity: clampInt(
      src.bannerOverlayOpacity,
      0,
      80,
      base.bannerOverlayOpacity,
    ),
    elementStyle: validElements.includes(src.elementStyle as ProfileElementStyle)
      ? (src.elementStyle as ProfileElementStyle)
      : base.elementStyle,
    bannerTransform: sanitizeBannerTransform(
      src.bannerTransform,
      base.bannerTransform ?? DEFAULT_BANNER_TRANSFORM,
    ),
  };
  if (legacyFields) {
    result._legacyFields = legacyFields;
  }
  return result;
}

export function sanitizeChatConversationTheme(
  raw: unknown,
  base: ChatConversationTheme = DEFAULT_CHAT_CONVERSATION_THEME,
): ChatConversationTheme {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const validBg: ChatBackgroundPreset[] = [
    'deep-black',
    'dark-gradient',
    'scifi-grid',
    'night-aurora',
    'frosted-dark',
    'preset-image',
    'image',
    'custom',
  ];
  const validShapes: ChatBubbleShape[] = [
    'classic',
    'modern-tail',
    'compact',
    'outlined',
  ];
  const validEffects: ChatSubtleEffect[] = [
    'none',
    'subtle-glow',
    'frosted',
    'soft-3d',
  ];

  let backgroundPreset = validBg.includes(
    src.backgroundPreset as ChatBackgroundPreset,
  )
    ? (src.backgroundPreset as ChatBackgroundPreset)
    : base.backgroundPreset;

  const backgroundImageUrl =
    src.backgroundImageUrl === undefined
      ? base.backgroundImageUrl ?? null
      : sanitizeMediaUrl(src.backgroundImageUrl, { allowPreset: false });

  if (backgroundPreset === 'image' && !backgroundImageUrl) {
    backgroundPreset = 'deep-black';
  }

  const rawPresetId =
    typeof src.backgroundPresetImageId === 'string'
      ? src.backgroundPresetImageId
      : base.backgroundPresetImageId ?? 'crimson-horizon';
  const backgroundPresetImageId = VALID_CHAT_PRESET_IMAGE_IDS.has(rawPresetId)
    ? rawPresetId
    : 'crimson-horizon';

  return {
    backgroundPreset,
    customBackgroundColor: normalizeHex(
      src.customBackgroundColor,
      base.customBackgroundColor,
    ),
    backgroundImageUrl,
    backgroundPresetImageId,
    backgroundPositionX: clampInt(
      src.backgroundPositionX,
      0,
      100,
      base.backgroundPositionX ?? 50,
    ),
    backgroundPositionY: clampInt(
      src.backgroundPositionY,
      0,
      100,
      base.backgroundPositionY ?? 50,
    ),
    backgroundOverlayOpacity: clampInt(
      src.backgroundOverlayOpacity,
      0,
      90,
      base.backgroundOverlayOpacity ?? 50,
    ),
    sentBubbleColor: normalizeHex(src.sentBubbleColor, base.sentBubbleColor),
    receivedBubbleColor: normalizeHex(
      src.receivedBubbleColor,
      base.receivedBubbleColor,
    ),
    bubbleShape: validShapes.includes(src.bubbleShape as ChatBubbleShape)
      ? (src.bubbleShape as ChatBubbleShape)
      : base.bubbleShape,
    bubbleRadius: clampInt(src.bubbleRadius, 4, 24, base.bubbleRadius),
    subtleEffect: validEffects.includes(src.subtleEffect as ChatSubtleEffect)
      ? (src.subtleEffect as ChatSubtleEffect)
      : base.subtleEffect,
  };
}

export function migrateChatCustomization(
  raw: unknown,
  base: ChatCustomizationConfig = DEFAULT_CHAT_CUSTOMIZATION,
): ChatCustomizationConfig {
  return sanitizeChatCustomization(raw, base);
}

export function sanitizeChatCustomization(
  raw: unknown,
  base: ChatCustomizationConfig = DEFAULT_CHAT_CUSTOMIZATION,
): ChatCustomizationConfig {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const baseTheme = sanitizeChatConversationTheme(src, base);

  const perFriendOverrides: Record<string, ChatConversationTheme> = {};
  const rawMap =
    src.perFriendOverrides && typeof src.perFriendOverrides === 'object'
      ? (src.perFriendOverrides as Record<string, unknown>)
      : base.perFriendOverrides ?? {};

  let count = 0;
  for (const [friendId, override] of Object.entries(rawMap)) {
    if (!friendId || typeof friendId !== 'string' || count >= 100) continue;
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(friendId)) continue;
    perFriendOverrides[friendId] = sanitizeChatConversationTheme(
      override,
      base.perFriendOverrides?.[friendId] ?? DEFAULT_CHAT_CONVERSATION_THEME,
    );
    count += 1;
  }

  const legacyFields = collectUnknownObjectFields(
    src,
    KNOWN_CHAT_CUSTOM_KEYS,
    base._legacyFields,
  );

  const result: ChatCustomizationConfig = {
    schemaVersion: CURRENT_CHAT_CUSTOMIZATION_SCHEMA_VERSION,
    ...baseTheme,
    perFriendOverrides,
  };
  if (legacyFields) {
    result._legacyFields = legacyFields;
  }
  return result;
}

export function sanitizeProfilePrivacy(
  raw: unknown,
  base: ProfilePrivacyConfig = DEFAULT_PROFILE_PRIVACY,
): ProfilePrivacyConfig {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const validAudience = (v: unknown, fb: PrivacyAudience): PrivacyAudience =>
    v === 'everyone' || v === 'friends' || v === 'nobody' ? v : fb;

  return {
    profileVisibility: validAudience(src.profileVisibility, base.profileVisibility),
    friendsListVisibility: validAudience(
      src.friendsListVisibility,
      base.friendsListVisibility,
    ),
    allowFriendRequests:
      src.allowFriendRequests === 'everyone' ||
      src.allowFriendRequests === 'nobody'
        ? src.allowFriendRequests
        : base.allowFriendRequests,
    allowDirectMessages: validAudience(
      src.allowDirectMessages,
      base.allowDirectMessages,
    ),
    showActivityStatus:
      typeof src.showActivityStatus === 'boolean'
        ? src.showActivityStatus
        : base.showActivityStatus,
  };
}

export function resolveChatThemeForFriend(
  config: ChatCustomizationConfig | null | undefined,
  friendId: string | null | undefined,
): ChatConversationTheme {
  const safeConfig = sanitizeChatCustomization(config, DEFAULT_CHAT_CUSTOMIZATION);
  if (friendId && safeConfig.perFriendOverrides?.[friendId]) {
    return safeConfig.perFriendOverrides[friendId];
  }
  return safeConfig;
}

export function buildChatBackgroundStyle(theme: ChatConversationTheme): CSSProperties {
  const posX = theme.backgroundPositionX ?? 50;
  const posY = theme.backgroundPositionY ?? 50;

  switch (theme.backgroundPreset) {
    case 'dark-gradient':
      return {
        backgroundColor: '#07080D',
        backgroundImage:
          'linear-gradient(160deg, rgba(24, 24, 38, 0.92) 0%, rgba(7, 7, 11, 0.98) 65%, rgba(28, 12, 22, 0.9) 100%)',
      };
    case 'scifi-grid':
      return {
        backgroundColor: '#050A12',
        backgroundImage:
          'linear-gradient(rgba(56, 189, 248, 0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(56, 189, 248, 0.06) 1px, transparent 1px)',
        backgroundSize: '20px 20px',
      };
    case 'night-aurora':
      return {
        backgroundColor: '#060A0E',
        backgroundImage:
          'radial-gradient(80% 70% at 15% 15%, rgba(16, 185, 129, 0.14) 0%, transparent 65%), radial-gradient(70% 70% at 85% 85%, rgba(139, 92, 246, 0.16) 0%, transparent 65%)',
      };
    case 'frosted-dark':
      return {
        backgroundColor: 'rgba(14, 15, 22, 0.78)',
        backdropFilter: 'blur(12px)',
      };
    case 'preset-image': {
      const preset =
        CHAT_BACKGROUND_IMAGE_PRESETS.find(
          (p) => p.id === theme.backgroundPresetImageId,
        ) ?? CHAT_BACKGROUND_IMAGE_PRESETS[0];
      return {
        ...preset.style,
        backgroundPosition: preset.style.backgroundPosition ?? `${posX}% ${posY}%`,
      };
    }
    case 'image':
      return {
        backgroundColor: '#050608',
      };
    case 'custom':
      return {
        backgroundColor: theme.customBackgroundColor,
      };
    case 'deep-black':
    default:
      return {
        backgroundColor: '#06070A',
      };
  }
}
