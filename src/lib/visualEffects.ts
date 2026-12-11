import type {
  MotionLevel,
  UserPreferences,
  VisualEffectStyleId,
  VisualElementTarget,
  VisualThemeConfig,
  VisualThemeControls,
} from '../shared/types.ts';

export type VisualStyleCategory = 'standard' | 'anime';

export interface VisualStyleDefinition {
  id: Exclude<VisualEffectStyleId, 'default'>;
  order: number;
  category: VisualStyleCategory;
  name: string;
  description: string;
  defaultPrimary: string;
  defaultSecondary: string;
}

export const VISUAL_EFFECT_STYLES: VisualStyleDefinition[] = [
  /* ===== Personalizações Padrão (#01 – #03) ===== */
  {
    id: 'holographic',
    order: 1,
    category: 'standard',
    name: 'Holográfico',
    description: 'Reflexos iridescentes que mudam de cor suavemente sobre base escura.',
    defaultPrimary: '#A855F7',
    defaultSecondary: '#38BDF8',
  },
  {
    id: 'luxury-gold',
    order: 2,
    category: 'standard',
    name: 'Luxo Dourado',
    description: 'Veludo negro profundo com ouro metálico refinado, reflexos de joalheria e profundidade 3D.',
    defaultPrimary: '#D4AF37',
    defaultSecondary: '#F3D98B',
  },
  {
    id: 'black-smoke',
    order: 3,
    category: 'standard',
    name: 'BLACK SMOKE',
    description: 'Preto profundo, brisa branca horizontal 3D em ondas naturais, bordas brancas finas e tipografia metálica.',
    defaultPrimary: '#D8C19A',
    defaultSecondary: '#FFFFFF',
  },

  /* ===== Personalizações de Anime (#04 – #11) ===== */
  {
    id: 'one-piece',
    order: 4,
    category: 'anime',
    name: 'One Piece',
    description: 'Aventura nos mares com a tripulação dos Chapéus de Palha, quadradinhos animados de Luffy, Zoro, Sanji, Usopp e Chopper e paleta oceânica.',
    defaultPrimary: '#0EA5E9',
    defaultSecondary: '#FACC15',
  },
  {
    id: 'jujutsu-kaisen',
    order: 5,
    category: 'anime',
    name: 'Jujutsu Kaisen',
    description: 'Energia amaldiçoada em tons escuros, roxo e carmesim com Yuji, Megumi, Nobara, Vazio Roxo do Gojo e Sukuna animados.',
    defaultPrimary: '#9333EA',
    defaultSecondary: '#EF4444',
  },
  {
    id: 'demon-slayer',
    order: 6,
    category: 'anime',
    name: 'Kimetsu no Yaiba',
    description: 'Respirações cinematográficas, fundo sob glicínias ao luar e animações exclusivas de Tanjiro, Zenitsu, Shinobu, Nezuko e Inosuke.',
    defaultPrimary: '#06B6D4',
    defaultSecondary: '#F43F5E',
  },
  {
    id: 'black-clover',
    order: 7,
    category: 'anime',
    name: 'BLACK CLOVER',
    description: 'Grimórios e magia dos Touros Negros com Asta, Yuno, Noelle, Yami e Mimosa em 3D animado, escudo Black Bull e acabamento preto e dourado.',
    defaultPrimary: '#DEC78D',
    defaultSecondary: '#816E4F',
  },
  {
    id: 'chainsaw-man',
    order: 8,
    category: 'anime',
    name: 'Chainsaw Man',
    description: 'Atmosfera sombria em preto e vermelho sangue com Denji, Power, Aki, Makima e Kishibe em 3D animado e tipografia inspirada no anime.',
    defaultPrimary: '#DC2626',
    defaultSecondary: '#F97316',
  },
  {
    id: 'vinland-saga',
    order: 9,
    category: 'anime',
    name: 'Vinland Saga',
    description: 'Atmosfera histórica e nórdica em preto, aço forjado, madeira escura e bronze envelhecido com Thorfinn, Askeladd, Canute, Thors e Thorkell em 3D animado.',
    defaultPrimary: '#C89B54',
    defaultSecondary: '#64748B',
  },
  {
    id: 'cyberpunk',
    order: 10,
    category: 'anime',
    name: 'Cyberpunk',
    description: 'Identidade Cyberpunk: Edgerunners em preto intenso, neon amarelo cyber e ciano tático com David, Lucy, Rebecca, Maine e Kiwi, fundos de Night City e efeito 3D.',
    defaultPrimary: '#FCEE0A',
    defaultSecondary: '#00F0FF',
  },
  {
    id: 'elfen-lied',
    order: 11,
    category: 'anime',
    name: 'Elfen Lied',
    description: 'Estética sombria e elegante inspirada em Elfen Lied em preto obsidiana, carmim profundo, branco porcelana e rosa suave com Lucy, Nana, Mayu, Kouta e Mariko.',
    defaultPrimary: '#BE123C',
    defaultSecondary: '#F472B6',
  },
];

export const STANDARD_VISUAL_STYLES: VisualStyleDefinition[] =
  VISUAL_EFFECT_STYLES.filter((s) => s.category === 'standard');

export const ANIME_VISUAL_STYLES: VisualStyleDefinition[] =
  VISUAL_EFFECT_STYLES.filter((s) => s.category === 'anime');

export const VISUAL_ELEMENT_TARGETS: {
  id: VisualElementTarget;
  label: string;
  hint: string;
}[] = [
  { id: 'sidebar', label: 'Menu lateral', hint: 'Preserva as cores de cada seção' },
  { id: 'buttons', label: 'Botões', hint: 'Ações principais e controles' },
  { id: 'panels', label: 'Painéis e cartões', hint: 'Blocos e seções de conteúdo' },
  { id: 'borders', label: 'Bordas e contornos', hint: 'Perímetros e divisórias' },
  { id: 'player', label: 'Player de transmissão', hint: 'Palco de vídeo ao vivo' },
  { id: 'floatingPanel', label: 'Painel flutuante', hint: 'Painel rápido sobreposto' },
  { id: 'miniPlayer', label: 'Mini Black', hint: 'Player compacto sobreposto' },
  { id: 'chat', label: 'Área de chat', hint: 'Mensagens e interações' },
  { id: 'dialogs', label: 'Janelas e diálogos', hint: 'Modais de configuração' },
];

export const APP_VISUAL_ELEMENT_TARGETS = VISUAL_ELEMENT_TARGETS.filter(
  (target) => target.id !== 'chat',
);

export const DEFAULT_VISUAL_CONTROLS: VisualThemeControls = {
  primaryColor: '#DC2626',
  secondaryColor: '#9333EA',
  glowIntensity: 65,
  shadowIntensity: 60,
  depth3d: 55,
  transparency: 24,
  animationSpeed: 100,
  motionIntensity: 55,
  borderThickness: 1,
  borderRadius: 14,
};

export const DEFAULT_VISUAL_THEME: VisualThemeConfig = {
  mode: 'unified',
  globalStyle: 'default',
  elementStyles: {
    sidebar: 'default',
    buttons: 'default',
    panels: 'default',
    borders: 'default',
    player: 'default',
    floatingPanel: 'default',
    miniPlayer: 'default',
    chat: 'default',
    dialogs: 'default',
  },
  motionLevel: 'soft',
  animationsEnabled: true,
  controls: { ...DEFAULT_VISUAL_CONTROLS },
};

export const VALID_VISUAL_STYLE_IDS = new Set<VisualEffectStyleId>([
  'default',
  ...VISUAL_EFFECT_STYLES.map((s) => s.id),
]);

export type AnimeThemeId =
  | 'one-piece'
  | 'chainsaw-man'
  | 'demon-slayer'
  | 'jujutsu-kaisen'
  | 'black-clover'
  | 'vinland-saga'
  | 'cyberpunk'
  | 'elfen-lied';

export function isAnimeThemeId(
  styleId: VisualEffectStyleId | string | null | undefined,
): styleId is AnimeThemeId {
  return (
    styleId === 'one-piece' ||
    styleId === 'chainsaw-man' ||
    styleId === 'demon-slayer' ||
    styleId === 'jujutsu-kaisen' ||
    styleId === 'black-clover' ||
    styleId === 'vinland-saga' ||
    styleId === 'cyberpunk' ||
    styleId === 'elfen-lied'
  );
}

/**
 * Returns true for any personalization listed in the Anime category (#04–#11),
 * including Cyberpunk (#10) and Elfen Lied (#11).
 */
export function isAnimeCategoryStyle(
  styleId: VisualEffectStyleId | string | null | undefined,
): boolean {
  if (!styleId || styleId === 'default') return false;
  return VISUAL_EFFECT_STYLES.some(
    (s) => s.id === styleId && s.category === 'anime',
  );
}

/**
 * Returns true if a VisualThemeConfig actively selects any Anime-category style
 * (either globally in unified mode or on any individual element in per-element mode,
 * including Cyberpunk #10 and Elfen Lied #11).
 */
export function visualThemeUsesAnimeCategory(
  theme: VisualThemeConfig | null | undefined,
): boolean {
  if (!theme) return false;
  if (theme.mode === 'unified') {
    return isAnimeCategoryStyle(theme.globalStyle);
  }
  return VISUAL_ELEMENT_TARGETS.some((target) =>
    isAnimeCategoryStyle(theme.elementStyles?.[target.id]),
  );
}

/**
 * Strips any Anime-category style (including Cyberpunk) from a VisualThemeConfig,
 * replacing locked styles with 'default' while keeping all standard styles intact.
 */
export function stripAnimeCategoryFromVisualTheme(
  theme: VisualThemeConfig,
): VisualThemeConfig {
  const nextGlobalStyle: VisualEffectStyleId = isAnimeCategoryStyle(theme.globalStyle)
    ? 'default'
    : theme.globalStyle;

  const nextElementStyles = { ...theme.elementStyles };
  let changed = nextGlobalStyle !== theme.globalStyle;
  for (const target of VISUAL_ELEMENT_TARGETS) {
    const val = nextElementStyles[target.id];
    if (isAnimeCategoryStyle(val)) {
      nextElementStyles[target.id] = 'default';
      changed = true;
    }
  }

  if (!changed) return theme;
  return {
    ...theme,
    globalStyle: nextGlobalStyle,
    elementStyles: nextElementStyles,
  };
}

/**
 * Inspects an untrusted/raw preferences payload (client or backend) and returns true
 * if it attempts to apply or save any Anime-category style (including legacy visualStyle).
 */
export function payloadUsesAnimeCategoryTheme(rawPreferences: unknown): boolean {
  if (!rawPreferences || typeof rawPreferences !== 'object') return false;
  const record = rawPreferences as Record<string, unknown>;

  if (typeof record.visualStyle === 'string' && isAnimeCategoryStyle(record.visualStyle)) {
    return true;
  }

  const vt = record.visualTheme;
  if (!vt || typeof vt !== 'object') return false;
  const vtRec = vt as Record<string, unknown>;
  if (typeof vtRec.globalStyle === 'string' && isAnimeCategoryStyle(vtRec.globalStyle)) {
    return true;
  }
  if (vtRec.elementStyles && typeof vtRec.elementStyles === 'object') {
    const els = vtRec.elementStyles as Record<string, unknown>;
    for (const target of VISUAL_ELEMENT_TARGETS) {
      if (typeof els[target.id] === 'string' && isAnimeCategoryStyle(els[target.id] as string)) {
        return true;
      }
    }
  }
  return false;
}

export function resolveEffectiveElementStyle(
  theme: VisualThemeConfig,
  target: VisualElementTarget,
): VisualEffectStyleId {
  if (theme.mode === 'unified') {
    return theme.globalStyle;
  }
  return theme.elementStyles[target] ?? 'default';
}

export function getVisualStyleLabel(styleId: VisualEffectStyleId): string {
  if (styleId === 'default') return 'Padrão BLACK STREAM';
  return (
    VISUAL_EFFECT_STYLES.find((s) => s.id === styleId)?.name ??
    'Padrão BLACK STREAM'
  );
}

export function resolveMotionDurations(
  motionLevel: MotionLevel,
  animationsEnabled: boolean,
  animationSpeed: number,
  motionIntensity: number,
): {
  effectiveMotion: MotionLevel;
  durationSec: string;
  motionScale: number;
} {
  if (!animationsEnabled || motionLevel === 'off') {
    return {
      effectiveMotion: 'off',
      durationSec: '0s',
      motionScale: 0,
    };
  }
  const speedRatio = Math.max(0.25, Math.min(2, animationSpeed / 100));
  const baseSec = motionLevel === 'dynamic' ? 3.2 : 5.6;
  const durationSec = `${(baseSec / speedRatio).toFixed(2)}s`;
  const motionScale =
    (motionLevel === 'dynamic' ? 1 : 0.48) *
    Math.max(0, Math.min(1, motionIntensity / 100));
  return {
    effectiveMotion: motionLevel,
    durationSec,
    motionScale,
  };
}

export function buildVisualThemeCssVars(
  theme: VisualThemeConfig,
  hexToRgb: (hex: string) => [number, number, number],
): Record<string, string> {
  const { controls, motionLevel, animationsEnabled } = theme;
  const [pr, pg, pb] = hexToRgb(controls.primaryColor);
  const [sr, sg, sb] = hexToRgb(controls.secondaryColor);
  const motion = resolveMotionDurations(
    motionLevel,
    animationsEnabled,
    controls.animationSpeed,
    controls.motionIntensity,
  );

  // Transparency 0..100 maps cleanly to panel opacity 0.96..0.52 so dark text stays high-contrast
  const panelAlpha = Math.max(
    0.52,
    Math.min(0.98, 0.96 - (controls.transparency / 100) * 0.44),
  );
  const blurPx = Math.round(6 + (controls.transparency / 100) * 16);

  return {
    '--bs-fx-primary': controls.primaryColor,
    '--bs-fx-primary-rgb': `${pr}, ${pg}, ${pb}`,
    '--bs-fx-secondary': controls.secondaryColor,
    '--bs-fx-secondary-rgb': `${sr}, ${sg}, ${sb}`,
    '--bs-fx-glow': (controls.glowIntensity / 100).toFixed(2),
    '--bs-fx-shadow': (controls.shadowIntensity / 100).toFixed(2),
    '--bs-fx-depth': (controls.depth3d / 100).toFixed(2),
    '--bs-fx-depth-px': `${Math.round((controls.depth3d / 100) * 6)}px`,
    '--bs-fx-panel-alpha': panelAlpha.toFixed(2),
    '--bs-fx-blur': `${blurPx}px`,
    '--bs-fx-anim-duration': motion.durationSec,
    '--bs-fx-motion-scale': motion.motionScale.toFixed(2),
    '--bs-fx-border-w': `${controls.borderThickness}px`,
    '--bs-fx-radius': `${controls.borderRadius}px`,
  };
}

export function getActiveVisualStyleSummary(
  prefs: UserPreferences,
  target: VisualElementTarget,
): VisualEffectStyleId {
  return resolveEffectiveElementStyle(prefs.visualTheme, target);
}
