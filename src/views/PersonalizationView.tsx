import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type ChangeEvent } from 'react';
import {
  Check,
  Cloud,
  Eye,
  HardDrive,
  Image as ImageIcon,
  Layers,
  Lock,
  Monitor,
  Palette,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { AnimeBrandLogo } from '../components/AnimeBrandLogo';
import {
  ANIME_CHARACTER_SLOTS,
  ANIME_SIDEBAR_BACKGROUNDS,
  AnimeSidebarBackdrop,
  AnimeSidebarItemStage,
} from '../components/AnimeThemeEngine';
import type { SidebarTab } from '../components/Sidebar';
import { ImageCropModal } from '../components/ImageCropModal';
import { uploadMediaVariants } from '../lib/authClient';
import {
  deleteGuestBackgroundMedia,
  isIndexedDbMediaRef,
  resolveGuestMediaObjectUrl,
  saveGuestBackgroundMedia,
} from '../lib/guestMediaStore';
import {
  blobToDataUrl,
  buildMediaVariantUrl,
  validateImageFileFor4k,
  type Prepared4kMediaBundle,
} from '../lib/image4k';
import {
  isSupabaseMediaRef,
  resolveSupabaseMediaUrl,
} from '../lib/supabaseStorage';
import { getPlatformCapabilities } from '../lib/platform';
import {
  ACCENT_PRESETS,
  BACKGROUND_PRESETS,
  SECTION_DEFAULT_COLORS,
  hexToRgbTuple,
} from '../lib/preferences';
import {
  ANIME_VISUAL_STYLES,
  APP_VISUAL_ELEMENT_TARGETS,
  DEFAULT_VISUAL_CONTROLS,
  DEFAULT_VISUAL_THEME,
  STANDARD_VISUAL_STYLES,
  VISUAL_EFFECT_STYLES,
  buildVisualThemeCssVars,
  getVisualStyleLabel,
  isAnimeCategoryStyle,
  isAnimeThemeId,
  resolveEffectiveElementStyle,
  visualThemeUsesAnimeCategory,
} from '../lib/visualEffects';
import type {
  AccentPreset,
  BackgroundPreset,
  MotionLevel,
  PublicUser,
  SidebarCustomColors,
  SidebarThemeMode,
  UserPreferences,
  VisualEffectStyleId,
  VisualElementTarget,
  VisualThemeConfig,
  VisualThemeControls,
} from '../shared/types';

interface PersonalizationViewProps {
  preferences: UserPreferences;
  user: PublicUser | null;
  syncStatus: 'idle' | 'saving' | 'saved' | 'error';
  syncError: string | null;
  canImportGuestPreferences: boolean;
  onUpdatePreferences: (
    patch: Partial<UserPreferences>,
    options?: { immediate?: boolean },
  ) => Promise<boolean> | boolean | void;
  onResetPreferences: () => Promise<boolean> | boolean | void;
  onRetrySyncPreferences?: () => Promise<boolean> | boolean | void;
  onImportGuestPreferences: () => void;
  onGoToAccount: () => void;
}

const ACCENT_KEYS: Exclude<AccentPreset, 'custom'>[] = [
  'red',
  'blue',
  'purple',
  'green',
  'orange',
  'pink',
];

const BG_KEYS: Exclude<BackgroundPreset, 'image'>[] = [
  'black',
  'graphite',
  'darkgray',
];

const SIDEBAR_SECTION_LABELS: {
  key: keyof SidebarCustomColors;
  label: string;
}[] = [
  { key: 'home', label: 'Início' },
  { key: 'streams', label: 'Transmissões' },
  { key: 'personalization', label: 'Personalização' },
  { key: 'account', label: 'Perfil / Criar conta' },
  { key: 'settings', label: 'Configurações' },
];

const MOTION_LEVEL_OPTIONS: {
  id: MotionLevel;
  label: string;
  desc: string;
}[] = [
  {
    id: 'off',
    label: 'Desativado',
    desc: 'Sem movimento contínuo; visual 100% estático.',
  },
  {
    id: 'soft',
    label: 'Suave',
    desc: 'Brilhos e transições discretas sem distrair.',
  },
  {
    id: 'dynamic',
    label: 'Dinâmico',
    desc: 'Efeitos luminosos mais vivos e responsivos.',
  },
];

const PREVIEW_SIDEBAR_ITEMS: {
  id: SidebarTab;
  label: string;
  color: string;
  rgb: string;
  active: boolean;
}[] = [
  { id: 'home', label: 'Início', color: '#EF4444', rgb: '239, 68, 68', active: false },
  { id: 'streams', label: 'Transmissões', color: '#3B82F6', rgb: '59, 130, 246', active: false },
  { id: 'personalization', label: 'Personalização', color: '#A855F7', rgb: '168, 85, 247', active: true },
  { id: 'account', label: 'Perfil', color: '#22C55E', rgb: '34, 197, 94', active: false },
  { id: 'settings', label: 'Configurações', color: '#71717A', rgb: '113, 113, 122', active: false },
];

const STYLE_CARD_PRESETS = VISUAL_EFFECT_STYLES.map((style) => {
  const [pr, pg, pb] = hexToRgbTuple(style.defaultPrimary);
  const [sr, sg, sb] = hexToRgbTuple(style.defaultSecondary);
  const cardVars = {
    '--bs-fx-primary': style.defaultPrimary,
    '--bs-fx-primary-rgb': `${pr}, ${pg}, ${pb}`,
    '--bs-fx-secondary': style.defaultSecondary,
    '--bs-fx-secondary-rgb': `${sr}, ${sg}, ${sb}`,
    '--bs-fx-glow': '0.75',
    '--bs-fx-shadow': '0.68',
    '--bs-fx-depth': '0.68',
    '--bs-fx-depth-px': '4px',
    '--bs-fx-panel-alpha': '0.84',
    '--bs-fx-blur': '12px',
    '--bs-fx-anim-duration': '4.8s',
    '--bs-fx-motion-scale': '0.65',
    '--bs-fx-border-w': '1px',
    '--bs-fx-radius': '12px',
  } as CSSProperties;
  return {
    style,
    cardVars,
    badgeBg:
      style.id === 'cyberpunk'
        ? 'rgba(252, 238, 10, 0.92)'
        : style.id === 'black-smoke'
          ? 'rgba(255, 255, 255, 0.12)'
          : `rgba(${pr}, ${pg}, ${pb}, 0.55)`,
    badgeTextColor: style.id === 'cyberpunk' ? '#09090B' : '#FFFFFF',
  };
});

const STANDARD_CARD_PRESETS = STYLE_CARD_PRESETS.filter(
  (preset) => preset.style.category === 'standard',
);
const ANIME_CARD_PRESETS = STYLE_CARD_PRESETS.filter(
  (preset) => preset.style.category === 'anime',
);

const PENDING_ANIME_STYLE_STORAGE_KEY = 'black_stream_pending_anime_style_v1';

function cloneVisualTheme(theme: VisualThemeConfig): VisualThemeConfig {
  return {
    ...theme,
    elementStyles: { ...theme.elementStyles },
    controls: { ...theme.controls },
  };
}

export const PersonalizationView = memo(function PersonalizationView({
  preferences,
  user,
  syncStatus,
  syncError,
  canImportGuestPreferences,
  onUpdatePreferences,
  onResetPreferences,
  onRetrySyncPreferences,
  onImportGuestPreferences,
  onGoToAccount,
}: PersonalizationViewProps) {
  const [imageError, setImageError] = useState<string | null>(null);
  const [bgCropSrc, setBgCropSrc] = useState<string | null>(null);
  const [bgCropFile, setBgCropFile] = useState<File | null>(null);
  const [savingBgImage, setSavingBgImage] = useState(false);
  const [bgThumbPreviewUrl, setBgThumbPreviewUrl] = useState<string | null>(null);

  const [overlayOpacityDraft, setOverlayOpacityDraft] = useState<number>(
    preferences.backgroundOverlayOpacity,
  );
  const isDraggingOverlayRef = useRef(false);

  const [draftTheme, setDraftTheme] = useState<VisualThemeConfig>(() =>
    cloneVisualTheme(preferences.visualTheme),
  );
  const [activeTarget, setActiveTarget] =
    useState<VisualElementTarget>('panels');
  const [applyStylePalette, setApplyStylePalette] = useState(true);
  const [previewOverrideStyleId, setPreviewOverrideStyleId] =
    useState<VisualEffectStyleId | null>(null);
  const [authPromptStyleId, setAuthPromptStyleId] =
    useState<VisualEffectStyleId | null>(null);
  const [actionFeedback, setActionFeedback] = useState<
    'applied' | 'saved' | 'reset' | 'error' | 'auth-required' | null
  >(null);

  const visualThemeJson = useMemo(
    () => JSON.stringify(preferences.visualTheme),
    [preferences.visualTheme],
  );
  const lastSyncedThemeJsonRef = useRef<string>(visualThemeJson);

  useEffect(() => {
    if (visualThemeJson === lastSyncedThemeJsonRef.current) return;
    lastSyncedThemeJsonRef.current = visualThemeJson;
    setDraftTheme(cloneVisualTheme(preferences.visualTheme));
    setPreviewOverrideStyleId(null);
  }, [visualThemeJson, preferences.visualTheme]);

  useEffect(() => {
    if (!user) return;
    setAuthPromptStyleId(null);
    try {
      const pending = window.sessionStorage.getItem(
        PENDING_ANIME_STYLE_STORAGE_KEY,
      ) as VisualEffectStyleId | null;
      if (pending && isAnimeCategoryStyle(pending)) {
        window.sessionStorage.removeItem(PENDING_ANIME_STYLE_STORAGE_KEY);
        const spec = VISUAL_EFFECT_STYLES.find((s) => s.id === pending);
        setPreviewOverrideStyleId(null);
        setDraftTheme((prev) => ({
          ...prev,
          globalStyle: pending,
          controls:
            spec
              ? {
                  ...prev.controls,
                  primaryColor: spec.defaultPrimary,
                  secondaryColor: spec.defaultSecondary,
                }
              : prev.controls,
        }));
      }
    } catch {
      // Ignore storage access failures in private/restricted browsers
    }
  }, [user]);

  useEffect(() => {
    if (!isDraggingOverlayRef.current) {
      setOverlayOpacityDraft(preferences.backgroundOverlayOpacity);
    }
  }, [preferences.backgroundOverlayOpacity]);

  useEffect(() => {
    return () => {
      if (bgCropSrc && bgCropSrc.startsWith('blob:')) {
        URL.revokeObjectURL(bgCropSrc);
      }
    };
  }, [bgCropSrc]);

  useEffect(() => {
    const raw = preferences.backgroundImageDataUrl;
    if (!raw) {
      setBgThumbPreviewUrl(null);
      return undefined;
    }
    let active = true;
    if (isIndexedDbMediaRef(raw)) {
      void resolveGuestMediaObjectUrl(raw, 'thumb').then((url) => {
        if (active) setBgThumbPreviewUrl(url);
      });
      return () => {
        active = false;
      };
    }
    if (isSupabaseMediaRef(raw)) {
      void resolveSupabaseMediaUrl(raw, 'thumb').then((url) => {
        if (active) setBgThumbPreviewUrl(url);
      });
      return () => {
        active = false;
      };
    }
    setBgThumbPreviewUrl(buildMediaVariantUrl(raw, 'thumb'));
    return undefined;
  }, [preferences.backgroundImageDataUrl]);

  useEffect(() => {
    if (!actionFeedback) return undefined;
    const t = window.setTimeout(() => setActionFeedback(null), 2600);
    return () => window.clearTimeout(t);
  }, [actionFeedback]);

  const hasPendingVisualChanges = useMemo(
    () => JSON.stringify(draftTheme) !== visualThemeJson,
    [draftTheme, visualThemeJson],
  );

  function handleImageUpload(e: ChangeEvent<HTMLInputElement>) {
    setImageError(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const validationErr = validateImageFileFor4k(file);
    if (validationErr) {
      setImageError(validationErr);
      return;
    }

    const nextUrl = URL.createObjectURL(file);
    setBgCropFile(file);
    setBgCropSrc((prev) => {
      if (prev && prev.startsWith('blob:')) {
        URL.revokeObjectURL(prev);
      }
      return nextUrl;
    });
  }

  async function handleSaveBackgroundBundle(bundle: Prepared4kMediaBundle) {
    setSavingBgImage(true);
    setImageError(null);
    const prevRef = preferences.backgroundImageDataUrl;
    try {
      if (user) {
        const uploaded = await uploadMediaVariants({
          kind: 'background',
          fullBlob: bundle.fullBlob,
          originalBlob: bundle.originalBlob,
          mediumBlob: bundle.mediumBlob,
          thumbBlob: bundle.thumbBlob,
        });
        onUpdatePreferences({
          backgroundPreset: 'image',
          backgroundImageDataUrl: uploaded.url,
        });
      } else {
        const idbRef = await saveGuestBackgroundMedia({
          originalBlob: bundle.originalBlob,
          fullBlob: bundle.fullBlob,
          mediumBlob: bundle.mediumBlob,
          thumbBlob: bundle.thumbBlob,
        });
        if (idbRef) {
          if (isIndexedDbMediaRef(prevRef)) {
            await deleteGuestBackgroundMedia(prevRef);
          }
          onUpdatePreferences({
            backgroundPreset: 'image',
            backgroundImageDataUrl: idbRef,
          });
        } else {
          const fallbackUrl = await blobToDataUrl(bundle.fullBlob);
          onUpdatePreferences({
            backgroundPreset: 'image',
            backgroundImageDataUrl: fallbackUrl,
          });
        }
      }
      setBgCropFile(null);
      setBgCropSrc(null);
    } catch (err) {
      setImageError(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar a imagem de fundo.',
      );
    } finally {
      setSavingBgImage(false);
    }
  }

  function updateDraftControl<K extends keyof VisualThemeControls>(
    key: K,
    value: VisualThemeControls[K],
  ) {
    setDraftTheme((prev) => ({
      ...prev,
      controls: {
        ...prev.controls,
        [key]: value,
      },
    }));
  }

  function openAnimeAuthPrompt(styleId: VisualEffectStyleId) {
    setPreviewOverrideStyleId(styleId);
    setAuthPromptStyleId(styleId);
    setActionFeedback('auth-required');
  }

  function handleProceedToAccountForAnime(styleId?: VisualEffectStyleId | null) {
    if (styleId && isAnimeCategoryStyle(styleId)) {
      try {
        window.sessionStorage.setItem(PENDING_ANIME_STYLE_STORAGE_KEY, styleId);
      } catch {
        // Ignore storage errors
      }
    }
    setAuthPromptStyleId(null);
    onGoToAccount();
  }

  function loadStyleIntoDraft(
    styleId: VisualEffectStyleId,
    options?: { forceTarget?: VisualElementTarget },
  ) {
    if (!user && isAnimeCategoryStyle(styleId)) {
      openAnimeAuthPrompt(styleId);
      return;
    }
    const spec = VISUAL_EFFECT_STYLES.find((s) => s.id === styleId);
    setPreviewOverrideStyleId(null);
    setDraftTheme((prev) => {
      const targetToUpdate = options?.forceTarget ?? activeTarget;
      const nextControls =
        applyStylePalette && spec
          ? {
              ...prev.controls,
              primaryColor: spec.defaultPrimary,
              secondaryColor: spec.defaultSecondary,
            }
          : styleId === 'default' && applyStylePalette
            ? {
                ...prev.controls,
                primaryColor: DEFAULT_VISUAL_CONTROLS.primaryColor,
                secondaryColor: DEFAULT_VISUAL_CONTROLS.secondaryColor,
              }
            : prev.controls;

      if (prev.mode === 'unified' && !options?.forceTarget) {
        return {
          ...prev,
          globalStyle: styleId,
          controls: nextControls,
        };
      }

      return {
        ...prev,
        mode: 'per-element',
        elementStyles: {
          ...prev.elementStyles,
          [targetToUpdate]: styleId,
        },
        controls: nextControls,
      };
    });
  }

  function getBlockedGuestAnimeStyleId(): VisualEffectStyleId | null {
    if (user) return null;
    if (previewOverrideStyleId && isAnimeCategoryStyle(previewOverrideStyleId)) {
      return previewOverrideStyleId;
    }
    if (visualThemeUsesAnimeCategory(draftTheme)) {
      if (isAnimeCategoryStyle(draftTheme.globalStyle)) {
        return draftTheme.globalStyle;
      }
      const elementHit = Object.values(draftTheme.elementStyles).find((s) =>
        isAnimeCategoryStyle(s),
      );
      return elementHit ?? 'one-piece';
    }
    return null;
  }

  async function handleApplyDraftTheme() {
    const blockedAnimeStyle = getBlockedGuestAnimeStyleId();
    if (blockedAnimeStyle || (!user && visualThemeUsesAnimeCategory(draftTheme))) {
      openAnimeAuthPrompt(blockedAnimeStyle ?? 'one-piece');
      return;
    }
    setPreviewOverrideStyleId(null);
    const result = await onUpdatePreferences(
      { visualTheme: cloneVisualTheme(draftTheme) },
      { immediate: true },
    );
    setActionFeedback(result === false ? 'error' : 'applied');
  }

  async function handleSaveDraftTheme() {
    const blockedAnimeStyle = getBlockedGuestAnimeStyleId();
    if (blockedAnimeStyle || (!user && visualThemeUsesAnimeCategory(draftTheme))) {
      openAnimeAuthPrompt(blockedAnimeStyle ?? 'one-piece');
      return;
    }
    setPreviewOverrideStyleId(null);
    const result = await onUpdatePreferences(
      { visualTheme: cloneVisualTheme(draftTheme) },
      { immediate: true },
    );
    setActionFeedback(result === false ? 'error' : 'saved');
  }

  async function handleResetAllVisual() {
    const clean = cloneVisualTheme(DEFAULT_VISUAL_THEME);
    setPreviewOverrideStyleId(null);
    setAuthPromptStyleId(null);
    setDraftTheme(clean);
    const result = await onResetPreferences();
    setActionFeedback(result === false ? 'error' : 'reset');
  }

  const effectivePreviewTheme = useMemo<VisualThemeConfig>(() => {
    if (!previewOverrideStyleId) return draftTheme;
    const spec = VISUAL_EFFECT_STYLES.find(
      (s) => s.id === previewOverrideStyleId,
    );
    const nextControls =
      applyStylePalette && spec
        ? {
            ...draftTheme.controls,
            primaryColor: spec.defaultPrimary,
            secondaryColor: spec.defaultSecondary,
          }
        : draftTheme.controls;
    if (draftTheme.mode === 'unified') {
      return {
        ...draftTheme,
        globalStyle: previewOverrideStyleId,
        controls: nextControls,
      };
    }
    return {
      ...draftTheme,
      elementStyles: {
        ...draftTheme.elementStyles,
        [activeTarget]: previewOverrideStyleId,
      },
      controls: nextControls,
    };
  }, [previewOverrideStyleId, draftTheme, applyStylePalette, activeTarget]);

  const previewCssVars = useMemo(
    () =>
      buildVisualThemeCssVars(
        effectivePreviewTheme,
        hexToRgbTuple,
      ) as CSSProperties,
    [effectivePreviewTheme],
  );
  const previewAnimationsAttr =
    effectivePreviewTheme.animationsEnabled &&
    effectivePreviewTheme.motionLevel !== 'off'
      ? 'on'
      : 'off';

  const currentHighlightedStyleId =
    draftTheme.mode === 'unified'
      ? draftTheme.globalStyle
      : draftTheme.elementStyles[activeTarget];

  const platformCaps = getPlatformCapabilities();
  const showDesktopMiniPanelOptions = platformCaps.supportsGlobalF10MiniPanel;
  const showDesktopMiniBlackOptions = platformCaps.supportsMiniBlack;
  const visibleVisualTargets = useMemo(
    () =>
      APP_VISUAL_ELEMENT_TARGETS.filter((t) => {
        if (t.id === 'floatingPanel' && !showDesktopMiniPanelOptions) return false;
        if (t.id === 'miniPlayer' && !showDesktopMiniBlackOptions) return false;
        return true;
      }),
    [showDesktopMiniPanelOptions, showDesktopMiniBlackOptions],
  );
  const activeTargetDescriptor = visibleVisualTargets.find(
    (t) => t.id === activeTarget,
  );

  return (
    <main className="flex-1 px-4 sm:px-8 lg:px-10 py-8 sm:py-10 max-w-6xl w-full mx-auto space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Editor Visual e Personalização
          </h1>
          <p className="mt-1.5 text-sm text-[#A1A1AA]">
            Combine {VISUAL_EFFECT_STYLES.length} estilos visuais reais, personalize cada elemento separadamente e ajuste brilho, 3D, bordas e animações em tempo real.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleApplyDraftTheme}
            className="bs-fx-btn min-h-[40px] px-4 py-2 rounded-xl border border-purple-400/50 bg-purple-950/60 hover:bg-purple-900/70 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Wand2 className="w-3.5 h-3.5 text-[#D8B4FE]" />
            Aplicar estilo
          </button>

          <button
            type="button"
            onClick={handleSaveDraftTheme}
            className="bs-fx-btn min-h-[40px] px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            Salvar personalização
          </button>

          <button
            type="button"
            onClick={handleResetAllVisual}
            className="bs-fx-btn min-h-[40px] px-4 py-2 rounded-xl border border-white/[0.12] bg-[#110D14] hover:bg-white/[0.06] text-xs font-semibold text-[#E4E4E7] hover:text-white inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5 text-[#D8B4FE]" />
            Restaurar padrão
          </button>
        </div>
      </header>

      {(actionFeedback || hasPendingVisualChanges || syncStatus === 'error') && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs ${
            actionFeedback === 'error' || syncStatus === 'error'
              ? 'border-red-500/45 bg-red-950/45 text-[#FCA5A5]'
              : actionFeedback === 'auth-required'
                ? 'border-amber-400/50 bg-amber-950/45 text-amber-100'
                : actionFeedback
                  ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
                  : 'border-purple-500/40 bg-purple-950/35 text-[#E9D5FF]'
          }`}
        >
          <span className="inline-flex items-center gap-2 font-medium">
            {actionFeedback === 'error' || syncStatus === 'error' ? (
              <>
                {syncError ||
                  'Não foi possível salvar suas alterações no servidor. Seus ajustes continuam na tela para nova tentativa.'}
              </>
            ) : actionFeedback === 'auth-required' ? (
              <>
                <Lock className="w-4 h-4 text-amber-300 shrink-0" />
                Visitantes podem pré-visualizar todas as personalizações de Anime. Entre ou crie uma conta para aplicar e salvar.
              </>
            ) : actionFeedback === 'applied' ? (
              <>
                <Check className="w-4 h-4 text-emerald-400" />
                Estilo aplicado em todo o BLACK STREAM!
              </>
            ) : actionFeedback === 'saved' ? (
              <>
                <Check className="w-4 h-4 text-emerald-400" />
                {user
                  ? 'Personalização salva e sincronizada na sua conta!'
                  : 'Personalização salva localmente neste dispositivo!'}
              </>
            ) : actionFeedback === 'reset' ? (
              <>
                <RotateCcw className="w-4 h-4 text-emerald-400" />
                Visual padrão do BLACK STREAM restaurado.
              </>
            ) : (
              <>
                <Eye className="w-4 h-4 text-[#D8B4FE]" />
                Você está pré-visualizando alterações no painel abaixo. Clique em Aplicar estilo ou Salvar personalização para efetivar no app inteiro.
              </>
            )}
          </span>

          <div className="flex items-center gap-2">
            {actionFeedback === 'auth-required' && !user && (
              <button
                type="button"
                onClick={() =>
                  handleProceedToAccountForAnime(
                    authPromptStyleId ?? previewOverrideStyleId,
                  )
                }
                className="px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#09090B] font-semibold cursor-pointer"
              >
                Entrar ou criar conta
              </button>
            )}
            {(actionFeedback === 'error' || syncStatus === 'error') &&
              onRetrySyncPreferences && (
                <button
                  type="button"
                  onClick={() => void onRetrySyncPreferences()}
                  className="px-3 py-1 rounded-lg bg-[#DC2626] hover:bg-[#B91C1C] text-white font-semibold cursor-pointer"
                >
                  Tentar novamente
                </button>
              )}
            {hasPendingVisualChanges && actionFeedback !== 'auth-required' && (
              <button
                type="button"
                onClick={() => void handleApplyDraftTheme()}
                className="px-3 py-1 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-semibold cursor-pointer"
              >
                Aplicar agora
              </button>
            )}
          </div>
        </div>
      )}

      {/* Persistence status banner */}
      <section className="bs-fx-panel bs-fx-border rounded-2xl border border-purple-500/25 bg-[#120B1C]/85 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {user ? (
            <Cloud className="w-4 h-4 text-[#D8B4FE] shrink-0" />
          ) : (
            <HardDrive className="w-4 h-4 text-[#D8B4FE] shrink-0" />
          )}
          <div className="min-w-0">
            <p className="text-xs font-semibold text-white">
              {user
                ? syncStatus === 'saving'
                  ? `Salvando na conta (${user.email})...`
                  : syncStatus === 'error'
                    ? `Falha ao sincronizar na conta (${user.email})`
                    : `Sincronizado na conta (${user.email})`
                : 'Salvo localmente neste dispositivo (visitante)'}
            </p>
            <p className="text-[11px] text-[#A1A1AA]">
              {user
                ? syncStatus === 'saving'
                  ? 'Aguardando confirmação do servidor...'
                  : syncError
                    ? syncError
                    : 'Suas preferências visuais e combinações por elemento são restauradas ao entrar em qualquer dispositivo.'
                : 'Não é necessário cadastro para personalizar. Crie uma conta quando quiser sincronizar entre dispositivos.'}
            </p>
          </div>
        </div>

        {!user ? (
          <button
            type="button"
            onClick={onGoToAccount}
            className="bs-fx-btn min-h-[36px] px-3.5 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/60 hover:bg-emerald-900/60 text-xs font-semibold text-emerald-200 transition-colors cursor-pointer whitespace-nowrap"
          >
            Criar conta ou entrar
          </button>
        ) : syncStatus === 'error' && onRetrySyncPreferences ? (
          <button
            type="button"
            onClick={() => void onRetrySyncPreferences()}
            className="bs-fx-btn min-h-[36px] px-3.5 py-1.5 rounded-lg border border-red-500/45 bg-red-950/60 hover:bg-red-900/70 text-xs font-semibold text-[#FCA5A5] transition-colors cursor-pointer whitespace-nowrap"
          >
            Tentar sincronizar novamente
          </button>
        ) : null}
      </section>

      {user && canImportGuestPreferences && (
        <section className="bs-fx-panel bs-fx-border rounded-2xl border border-emerald-500/35 bg-emerald-950/35 p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold text-white">
              Personalizações locais encontradas neste dispositivo
            </p>
            <p className="text-[11px] text-[#A1A1AA]">
              Você ajustou o visual antes de entrar na conta. Deseja importar essas escolhas locais para o seu perfil?
            </p>
          </div>
          <button
            type="button"
            onClick={onImportGuestPreferences}
            className="bs-fx-btn min-h-[36px] px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
          >
            Importar para minha conta
          </button>
        </section>
      )}

      {/* LIVE REAL-TIME INTERACTIVE PREVIEW */}
      <section className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0F]/90 p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
          <div className="flex items-center gap-2.5">
            <Eye className="w-4 h-4 text-[#D8B4FE]" />
            <div>
              <h2 className="font-display text-base font-semibold text-white">
                Pré-visualização em Tempo Real
              </h2>
              <p className="text-[11px] text-[#A1A1AA]">
                {previewOverrideStyleId
                  ? `Pré-visualizando: ${getVisualStyleLabel(previewOverrideStyleId)}`
                  : effectivePreviewTheme.mode === 'unified'
                    ? `Modo unificado ativo: ${getVisualStyleLabel(effectivePreviewTheme.globalStyle)}`
                    : 'Modo por elemento ativo: cada área exibe seu próprio estilo escolhido.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono-tabular text-[#D4D4D8]">
            {previewOverrideStyleId && (
              <>
                {!user && isAnimeCategoryStyle(previewOverrideStyleId) ? (
                  <button
                    type="button"
                    onClick={() => openAnimeAuthPrompt(previewOverrideStyleId)}
                    className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-[#09090B] font-sans font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Lock className="w-3 h-3" />
                    Entrar para aplicar
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => loadStyleIntoDraft(previewOverrideStyleId)}
                    className="px-2.5 py-1 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-sans font-semibold cursor-pointer"
                  >
                    Confirmar seleção
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setPreviewOverrideStyleId(null)}
                  className="px-2.5 py-1 rounded-lg border border-white/[0.12] bg-[#110D14] hover:bg-white/[0.08] text-[#E4E4E7] font-sans cursor-pointer"
                >
                  Sair da prévia
                </button>
              </>
            )}
            <span className="px-2.5 py-1 rounded-lg border border-white/[0.1] bg-[#070609]">
              Movimento:{' '}
              {!effectivePreviewTheme.animationsEnabled ||
              effectivePreviewTheme.motionLevel === 'off'
                ? 'Desativado'
                : effectivePreviewTheme.motionLevel === 'dynamic'
                  ? 'Dinâmico'
                  : 'Suave'}
            </span>
            <span className="px-2.5 py-1 rounded-lg border border-white/[0.1] bg-[#070609]">
              Borda {effectivePreviewTheme.controls.borderThickness}px · Raio{' '}
              {effectivePreviewTheme.controls.borderRadius}px
            </span>
          </div>
        </div>

        {/* Scoped Live Sandbox Container */}
        {(() => {
          const previewSidebarStyle = resolveEffectiveElementStyle(
            effectivePreviewTheme,
            'sidebar',
          );
          const previewPanelsStyle = resolveEffectiveElementStyle(
            effectivePreviewTheme,
            'panels',
          );
          const previewHasBlackSmokeBg =
            previewPanelsStyle === 'black-smoke' ||
            previewSidebarStyle === 'black-smoke';
          const previewHasBlackSmokeSidebar =
            previewSidebarStyle === 'black-smoke';
          const previewAnimeSidebar = isAnimeThemeId(previewSidebarStyle)
            ? previewSidebarStyle
            : null;
          const previewAnimeBg = isAnimeThemeId(previewPanelsStyle)
            ? previewPanelsStyle
            : previewAnimeSidebar;

          return (
        <div
          style={{
            ...previewCssVars,
            backgroundImage:
              previewHasBlackSmokeBg || previewAnimeBg
                ? undefined
                : 'radial-gradient(50% 60% at 15% 15%, rgba(var(--bs-fx-primary-rgb), 0.16) 0%, transparent 65%), radial-gradient(45% 60% at 88% 82%, rgba(var(--bs-fx-secondary-rgb), 0.16) 0%, transparent 65%)',
          }}
          data-bs-preview-animations={previewAnimationsAttr}
          className="relative rounded-2xl border border-white/[0.08] bg-[#050507] p-4 sm:p-5 overflow-hidden"
        >
          {previewHasBlackSmokeBg && (
            <div
              aria-hidden="true"
              className="bs-black-smoke-stage absolute inset-0 pointer-events-none select-none z-0 overflow-hidden"
            >
              <div className="bs-black-smoke-wave bs-black-smoke-wave-far pointer-events-none" />
              <div className="bs-black-smoke-wave bs-black-smoke-wave-near pointer-events-none" />
            </div>
          )}
          {!previewHasBlackSmokeBg && previewAnimeBg && (
            <div
              aria-hidden="true"
              className={`bs-anime-main-stage bs-anime-main-${previewAnimeBg} absolute inset-0 pointer-events-none select-none z-0 overflow-hidden`}
            >
              <div className="bs-anime-main-layer-far pointer-events-none" />
              <div className="bs-anime-main-layer-near pointer-events-none" />
            </div>
          )}
          <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Simulated Sidebar preserving 5 section colors with real 3D boxes */}
            <div
              data-bs-fx={previewSidebarStyle}
              style={{
                borderWidth: `${effectivePreviewTheme.controls.borderThickness}px`,
                borderRadius: `${effectivePreviewTheme.controls.borderRadius}px`,
              }}
              className="relative overflow-hidden lg:col-span-4 border border-white/[0.1] bg-[#09070B] p-3 flex flex-col justify-between gap-3"
            >
              {previewHasBlackSmokeSidebar && (
                <div aria-hidden="true" className="bs-smoke-sidebar-stage">
                  <div className="bs-smoke-sidebar-wave bs-smoke-sidebar-wave-far" />
                  <div className="bs-smoke-sidebar-wave bs-smoke-sidebar-wave-near" />
                </div>
              )}
              {previewAnimeSidebar && (
                <AnimeSidebarBackdrop theme={previewAnimeSidebar} />
              )}
              <div className={`relative z-10 ${previewAnimeSidebar ? 'space-y-3' : 'space-y-1.5'}`}>
                <div className="text-[11px] font-display font-bold tracking-tight text-white pb-1.5 border-b border-white/[0.08] flex items-center justify-between gap-2">
                  {previewAnimeSidebar ? (
                    <AnimeBrandLogo theme={previewAnimeSidebar} size="compact" />
                  ) : (
                    <span className="bs-brand-wordmark">
                      <span className="bs-brand-black">BLACK</span>{' '}
                      <span className="bs-brand-stream text-[var(--bs-accent-bright)]">STREAM</span>
                    </span>
                  )}
                  <span className="text-[9px] font-normal text-[#A1A1AA] shrink-0">
                    Menu
                  </span>
                </div>
                {PREVIEW_SIDEBAR_ITEMS.map((item, idx) => (
                  <div
                    key={item.id}
                    data-active={item.active ? 'true' : 'false'}
                    style={
                      {
                        '--bs-item-rgb': item.rgb,
                        '--bs-item-glow': '0.75',
                      } as CSSProperties
                    }
                    className={`bs-sidebar-item relative px-2.5 py-1.5 rounded-lg border flex items-center justify-between text-[11px] font-medium text-white ${
                      previewAnimeSidebar
                        ? 'overflow-hidden min-h-[50px]'
                        : 'overflow-hidden min-h-[42px]'
                    }`}
                  >
                    {previewHasBlackSmokeSidebar && (
                      <span aria-hidden="true" className="bs-smoke-item-stage">
                        <span
                          className="bs-smoke-item-wave"
                          style={
                            {
                              '--bs-breeze-delay': `${-(idx * 2.1)}s`,
                              '--bs-breeze-speed': `${(2.15 + (idx % 3) * 0.35).toFixed(2)}`,
                            } as CSSProperties
                          }
                        />
                      </span>
                    )}
                    {previewAnimeSidebar && (
                      <AnimeSidebarItemStage
                        theme={previewAnimeSidebar}
                        tabId={item.id}
                      />
                    )}
                    <span className="relative z-10 flex items-center gap-2 shrink-0">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{
                          backgroundColor:
                            previewAnimeSidebar === 'one-piece' &&
                            item.id === 'personalization'
                              ? '#FACC15'
                              : item.color,
                        }}
                      />
                      <span className="whitespace-nowrap">{item.label}</span>
                    </span>
                  </div>
                ))}
              </div>

              <button
                type="button"
                data-bs-fx={resolveEffectiveElementStyle(
                  effectivePreviewTheme,
                  'buttons',
                )}
                style={{
                  borderWidth: `${effectivePreviewTheme.controls.borderThickness}px`,
                  borderRadius: `${effectivePreviewTheme.controls.borderRadius}px`,
                }}
                className="relative z-10 bs-fx-btn w-full py-1.5 px-2.5 border border-white/15 bg-[#DC2626] text-[11px] font-semibold text-white cursor-pointer"
              >
                <span className="relative z-10">TRANSMITIR</span>
              </button>
            </div>

            {/* Simulated Center Player + Panels + Buttons */}
            <div className="lg:col-span-5 space-y-3">
              {/* Player Stage */}
              <div
                data-bs-fx={resolveEffectiveElementStyle(
                  effectivePreviewTheme,
                  'player',
                )}
                style={{
                  borderWidth: `${effectivePreviewTheme.controls.borderThickness}px`,
                  borderRadius: `${effectivePreviewTheme.controls.borderRadius}px`,
                }}
                className="border border-white/[0.12] bg-[#070609] p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-white">
                    <span className="w-2 h-2 rounded-full bg-[#EF4444]" />
                    Player ao vivo
                  </span>
                  <span className="font-mono-tabular text-[#D4D4D8]">
                    1080p · 60 FPS
                  </span>
                </div>
                <div className="aspect-video rounded-lg bg-gradient-to-br from-black via-[#120A10] to-[#08090E] border border-white/[0.06] flex flex-col items-center justify-center p-3 text-center">
                  <span className="text-xs font-display font-semibold text-white">
                    Palco da Transmissão
                  </span>
                  <span className="text-[10px] text-[#A1A1AA] mt-0.5">
                    Estilo:{' '}
                    {getVisualStyleLabel(
                      resolveEffectiveElementStyle(
                        effectivePreviewTheme,
                        'player',
                      ),
                    )}
                  </span>
                </div>
              </div>

              {/* Card / Panel + Buttons */}
              <div
                data-bs-fx={resolveEffectiveElementStyle(
                  effectivePreviewTheme,
                  'panels',
                )}
                style={{
                  borderWidth: `${effectivePreviewTheme.controls.borderThickness}px`,
                  borderRadius: `${effectivePreviewTheme.controls.borderRadius}px`,
                }}
                className="border border-white/[0.12] bg-[#0B090E] p-3 flex flex-wrap items-center justify-between gap-2.5"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white">
                    Painel e Cartão
                  </p>
                  <p className="text-[10px] text-[#A1A1AA] truncate">
                    {getVisualStyleLabel(
                      resolveEffectiveElementStyle(
                        effectivePreviewTheme,
                        'panels',
                      ),
                    )}{' '}
                    · Borda:{' '}
                    {getVisualStyleLabel(
                      resolveEffectiveElementStyle(
                        effectivePreviewTheme,
                        'borders',
                      ),
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-bs-fx={resolveEffectiveElementStyle(
                      effectivePreviewTheme,
                      'buttons',
                    )}
                    style={{
                      borderWidth: `${effectivePreviewTheme.controls.borderThickness}px`,
                      borderRadius: `${effectivePreviewTheme.controls.borderRadius}px`,
                    }}
                    className="px-3 py-1.5 border border-white/20 bg-[#DC2626] text-[11px] font-semibold text-white cursor-pointer"
                  >
                    Botão Principal
                  </button>
                  <button
                    type="button"
                    data-bs-fx={resolveEffectiveElementStyle(
                      effectivePreviewTheme,
                      'buttons',
                    )}
                    style={{
                      borderWidth: `${effectivePreviewTheme.controls.borderThickness}px`,
                      borderRadius: `${effectivePreviewTheme.controls.borderRadius}px`,
                    }}
                    className="px-2.5 py-1.5 border border-white/15 bg-white/[0.06] text-[11px] font-medium text-[#E4E4E7] cursor-pointer"
                  >
                    Secundário
                  </button>
                </div>
              </div>
            </div>

            {/* Simulated Floating Panel (Desktop only) + Mini Player + Dialog */}
            <div className="lg:col-span-3 flex flex-col justify-between gap-3">
              {showDesktopMiniPanelOptions && (
                <div
                  data-bs-fx={resolveEffectiveElementStyle(
                    effectivePreviewTheme,
                    'floatingPanel',
                  )}
                  style={{
                    borderWidth: `${effectivePreviewTheme.controls.borderThickness}px`,
                    borderRadius: `${effectivePreviewTheme.controls.borderRadius}px`,
                  }}
                  className="border border-white/[0.12] bg-[#0B080D] p-3 space-y-1.5"
                >
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="font-semibold uppercase tracking-wider text-white">
                      Mini Black
                    </span>
                    <span className="font-mono-tabular text-[#FCA5A5]">F10</span>
                  </div>
                  <p className="text-[10px] text-[#A1A1AA]">
                    {getVisualStyleLabel(
                      resolveEffectiveElementStyle(
                        effectivePreviewTheme,
                        'floatingPanel',
                      ),
                    )}
                  </p>
                </div>
              )}

              {/* Mini Tela (Desktop only) */}
              {showDesktopMiniBlackOptions && (
                <div
                  data-bs-fx={resolveEffectiveElementStyle(
                    effectivePreviewTheme,
                    'miniPlayer',
                  )}
                  style={{
                    borderWidth: `${effectivePreviewTheme.controls.borderThickness}px`,
                    borderRadius: `${effectivePreviewTheme.controls.borderRadius}px`,
                  }}
                  className="border border-white/[0.12] bg-[#0A080C] p-3 space-y-1.5"
                >
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="font-semibold text-white">Mini Tela</span>
                    <span className="font-mono-tabular text-[#A1A1AA]">F9</span>
                  </div>
                  <p className="text-[10px] text-[#A1A1AA]">
                    {getVisualStyleLabel(
                      resolveEffectiveElementStyle(
                        effectivePreviewTheme,
                        'miniPlayer',
                      ),
                    )}
                  </p>
                </div>
              )}

              {/* Dialog Chip */}
              <div
                data-bs-fx={resolveEffectiveElementStyle(
                  effectivePreviewTheme,
                  'dialogs',
                )}
                style={{
                  borderWidth: `${effectivePreviewTheme.controls.borderThickness}px`,
                  borderRadius: `${effectivePreviewTheme.controls.borderRadius}px`,
                }}
                className="border border-white/[0.12] bg-[#0A080D] p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between text-[10px]">
                  <span className="font-semibold text-white">Janelas e Diálogos</span>
                </div>
                <p className="text-[10px] text-[#A1A1AA] truncate">
                  {getVisualStyleLabel(
                    resolveEffectiveElementStyle(
                      effectivePreviewTheme,
                      'dialogs',
                    ),
                  )}
                </p>
              </div>
            </div>
          </div>
        </div>
          );
        })()}
      </section>

      {/* GALLERY OF CURATED VISUAL STYLES */}
      <section className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0F]/90 p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
          <div className="flex items-center gap-2.5">
            <Sparkles className="w-4 h-4 text-[#D8B4FE]" />
            <div>
              <h2 className="font-display text-base font-semibold text-white">
                Galeria com {VISUAL_EFFECT_STYLES.length} Estilos Visuais
              </h2>
              <p className="text-xs text-[#A1A1AA]">
                {draftTheme.mode === 'unified'
                  ? 'Clique em Pré-visualizar para testar ou Selecionar para aplicar no app inteiro.'
                  : `Editando elemento: ${activeTargetDescriptor?.label ?? activeTarget}. Escolha o estilo desejado abaixo.`}
              </p>
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-[#D4D4D8] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={applyStylePalette}
              onChange={(e) => setApplyStylePalette(e.target.checked)}
              className="accent-purple-500 w-4 h-4 rounded cursor-pointer"
            />
            Aplicar paleta sugerida do estilo
          </label>
        </div>

        {/* Default BLACK STREAM reset option */}
        <div
          className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-3 ${
            currentHighlightedStyleId === 'default'
              ? 'border-purple-400/60 bg-purple-950/25'
              : 'border-white/[0.08] bg-[#070609]'
          }`}
        >
          <div>
            <span className="text-xs font-semibold text-white">
              Padrão BLACK STREAM (Clássico Preto & Vermelho)
            </span>
            <p className="text-[11px] text-[#A1A1AA]">
              Visual original discreto sem camada extra de efeitos.
            </p>
          </div>
          <button
            type="button"
            onClick={() => loadStyleIntoDraft('default')}
            className={`min-h-[34px] px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
              currentHighlightedStyleId === 'default'
                ? 'bg-purple-600 text-white'
                : 'border border-white/[0.12] bg-[#120F16] hover:bg-white/[0.08] text-[#E4E4E7]'
            }`}
          >
            {currentHighlightedStyleId === 'default'
              ? 'Selecionado'
              : 'Selecionar padrão'}
          </button>
        </div>

        {/* Visual Style Cards organized in two distinct sections: Standard (#01–#03) and Anime (#04–#11) */}
        {(() => {
          const renderStyleCard = ({
            style,
            cardVars,
            badgeBg,
            badgeTextColor,
          }: (typeof STYLE_CARD_PRESETS)[number]) => {
            const isSelected = currentHighlightedStyleId === style.id;
            const isBlackSmoke = style.id === 'black-smoke';
            const animeStyleId = isAnimeThemeId(style.id) ? style.id : null;
            const animeRoster = animeStyleId
              ? Object.values(ANIME_CHARACTER_SLOTS[animeStyleId])
              : null;
            const isLockedForGuest = !user && style.category === 'anime';
            const orderTag = `#${String(style.order).padStart(2, '0')}`;

            return (
              <article
                key={style.id}
                data-selected={isSelected ? 'true' : 'false'}
                data-style-category={style.category}
                data-style-order={style.order}
                className={`bs-gallery-card rounded-2xl border p-4 flex flex-col justify-between gap-3.5 transition-colors ${
                  isSelected
                    ? 'border-purple-400/75 bg-purple-950/25 shadow-[0_0_24px_rgba(168,85,247,0.18)]'
                    : 'border-white/[0.08] bg-[#070609] hover:border-white/[0.2]'
                }`}
              >
                <div className="space-y-3">
                  {/* Live CSS Miniature Demonstration matching the real applied theme */}
                  <div
                    style={cardVars}
                    data-bs-preview-animations={previewAnimationsAttr}
                    className="rounded-xl bg-[#040406] p-2.5 border border-white/[0.05]"
                  >
                    <div
                      data-bs-fx={style.id}
                      className="relative overflow-hidden rounded-xl border p-3 space-y-2.5 min-h-[100px] flex flex-col justify-between"
                    >
                      {isBlackSmoke && (
                        <span aria-hidden="true" className="bs-smoke-item-stage">
                          <span className="bs-smoke-item-wave" />
                        </span>
                      )}
                      {animeStyleId && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
                        >
                          <img
                            src={ANIME_SIDEBAR_BACKGROUNDS[animeStyleId]}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            draggable={false}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover object-center opacity-50"
                          />
                          <span
                            className="absolute inset-0"
                            style={{
                              background:
                                'linear-gradient(180deg, rgba(5,7,14,0.45) 0%, rgba(5,7,14,0.82) 100%)',
                            }}
                          />
                        </span>
                      )}

                      <div className="relative z-10 flex items-center justify-between gap-2">
                        {isBlackSmoke ? (
                          <div className="flex flex-col gap-0.5 min-w-0">
                            <span className="bs-brand-wordmark font-display text-xs font-bold tracking-tight">
                              <span className="bs-brand-black">BLACK</span>{' '}
                              <span className="bs-brand-stream">STREAM</span>
                            </span>
                            <span className="text-[9px] font-display uppercase tracking-wider text-white/75 truncate">
                              {orderTag} · {style.name}
                            </span>
                          </div>
                        ) : animeStyleId ? (
                          <div className="flex flex-col gap-0.5 min-w-0">
                            <AnimeBrandLogo theme={animeStyleId} size="compact" />
                            <span className="text-[9px] font-display uppercase tracking-wider text-white/75 truncate">
                              {orderTag} · {style.name}
                            </span>
                          </div>
                        ) : (
                          <h4 className="text-[11px] font-display uppercase tracking-wider text-white/95 font-bold truncate">
                            {orderTag} · {style.name}
                          </h4>
                        )}
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: style.defaultPrimary }}
                        />
                      </div>

                      {animeRoster ? (
                        <div className="relative z-10 flex items-center justify-between gap-2">
                          <div className="flex items-center -space-x-1.5">
                            {animeRoster.map((char) => (
                              <img
                                key={char.id}
                                src={char.avatarSrc}
                                alt={char.name}
                                title={char.name}
                                loading="lazy"
                                decoding="async"
                                draggable={false}
                                referrerPolicy="no-referrer"
                                className="w-7 h-7 rounded-md object-cover object-top border shadow-sm"
                                style={{ borderColor: char.accentColor }}
                              />
                            ))}
                          </div>
                          <span
                            className="px-2 py-0.5 rounded-md text-[10px] font-semibold border border-white/25 shrink-0"
                            style={{
                              backgroundColor: badgeBg,
                              color: badgeTextColor,
                            }}
                          >
                            AO VIVO
                          </span>
                        </div>
                      ) : (
                        <div className="relative z-10 flex items-center justify-between gap-2">
                          <div className="space-y-1 flex-1">
                            <div className="h-1.5 w-3/4 rounded-full bg-white/30" />
                            <div className="h-1.5 w-1/2 rounded-full bg-white/15" />
                          </div>
                          <span
                            className="px-2 py-0.5 rounded-md text-[10px] font-semibold border border-white/25 shrink-0"
                            style={{
                              backgroundColor: badgeBg,
                              color: badgeTextColor,
                            }}
                          >
                            AO VIVO
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-display text-sm font-semibold text-white">
                        <span className="font-mono-tabular text-[#A1A1AA] mr-1.5">
                          {orderTag}
                        </span>
                        {style.name}
                      </h3>
                      {isSelected ? (
                        <span className="text-[10px] font-semibold text-[#D8B4FE] inline-flex items-center gap-1 shrink-0">
                          <Check className="w-3 h-3" />
                          Ativo
                        </span>
                      ) : isLockedForGuest ? (
                        <span className="text-[10px] font-semibold text-amber-300 inline-flex items-center gap-1 shrink-0">
                          <Lock className="w-3 h-3" />
                          Requer login
                        </span>
                      ) : null}
                    </div>
                    <p className="mt-1 text-xs text-[#A1A1AA] leading-relaxed">
                      {style.description}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setPreviewOverrideStyleId(style.id)}
                    className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                      previewOverrideStyleId === style.id
                        ? 'border-purple-400 bg-purple-950/60 text-white'
                        : 'border-white/[0.12] bg-[#120F16] hover:bg-white/[0.08] text-[#E4E4E7] hover:text-white'
                    }`}
                  >
                    <Eye className="w-3.5 h-3.5 text-[#D8B4FE]" />
                    Pré-visualizar
                  </button>
                  {isLockedForGuest ? (
                    <button
                      type="button"
                      onClick={() => openAnimeAuthPrompt(style.id)}
                      className="min-h-[36px] px-2.5 rounded-lg border border-amber-400/45 bg-amber-950/40 hover:bg-amber-900/55 text-xs font-semibold text-amber-200 inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <Lock className="w-3.5 h-3.5" />
                      Entrar para aplicar
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        loadStyleIntoDraft(style.id);
                      }}
                      className={`min-h-[36px] px-2.5 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-purple-600 text-white'
                          : 'bg-[#221233] hover:bg-purple-600 border border-purple-500/40 text-white'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5" />
                      {isSelected ? 'Selecionado' : 'Selecionar'}
                    </button>
                  )}
                </div>
              </article>
            );
          };

          return (
            <div className="space-y-7">
              {/* Section 1: Personalizações Padrão (#01 – #03) */}
              <div
                data-testid="gallery-section-standard"
                className="space-y-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/[0.07]">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-white uppercase tracking-wide">
                      Personalizações Padrão
                    </h3>
                    <p className="text-[11px] text-[#A1A1AA]">
                      #01 a #03 · Estilos visuais originais liberados para visitantes e contas logadas.
                    </p>
                  </div>
                  <span className="text-[11px] font-mono-tabular text-[#A1A1AA]">
                    {STANDARD_CARD_PRESETS.length} estilos
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {STANDARD_CARD_PRESETS.map(renderStyleCard)}
                </div>
              </div>

              {/* Section 2: Personalizações de Anime (#04 – #11) */}
              <div
                data-testid="gallery-section-anime"
                className="space-y-3.5 pt-2 border-t border-purple-500/20"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-white/[0.07]">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-white uppercase tracking-wide flex items-center gap-2">
                      <span>Personalizações de Anime</span>
                      {!user && (
                        <span className="text-[10px] font-medium normal-case tracking-normal text-amber-300 inline-flex items-center gap-1">
                          <Lock className="w-3 h-3" />
                          Pré-visualização livre · Login para aplicar
                        </span>
                      )}
                    </h3>
                    <p className="text-[11px] text-[#A1A1AA]">
                      #04 a #11 · Temas temáticos de anime com identidades visuais dedicadas.
                    </p>
                  </div>
                  <div className="flex items-center gap-2.5">
                    {!user && (
                      <button
                        type="button"
                        onClick={onGoToAccount}
                        className="px-2.5 py-1 rounded-lg border border-amber-400/45 bg-amber-950/40 hover:bg-amber-900/55 text-[11px] font-semibold text-amber-200 cursor-pointer transition-colors"
                      >
                        Entrar para liberar
                      </button>
                    )}
                    <span className="text-[11px] font-mono-tabular text-[#A1A1AA]">
                      {ANIME_CARD_PRESETS.length} estilos
                    </span>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {ANIME_CARD_PRESETS.map(renderStyleCard)}
                </div>
              </div>
            </div>
          );
        })()}
      </section>

      {/* PER-ELEMENT CUSTOMIZATION */}
      <section className="bs-cv-section bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0F]/90 p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
          <div className="flex items-center gap-2.5">
            <Layers className="w-4 h-4 text-[#D8B4FE]" />
            <div>
              <h2 className="font-display text-base font-semibold text-white">
                Personalização Individual por Elemento
              </h2>
              <p className="text-xs text-[#A1A1AA]">
                Use um estilo único no app inteiro ou misture estilos diferentes em cada parte do BLACK STREAM.
              </p>
            </div>
          </div>

          <div className="inline-flex rounded-xl border border-white/[0.1] p-1 bg-[#070609]">
            <button
              type="button"
              onClick={() =>
                setDraftTheme((prev) => ({ ...prev, mode: 'unified' }))
              }
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                draftTheme.mode === 'unified'
                  ? 'bg-purple-600 text-white'
                  : 'text-[#A1A1AA] hover:text-white'
              }`}
            >
              Estilo único no app
            </button>
            <button
              type="button"
              onClick={() =>
                setDraftTheme((prev) => ({ ...prev, mode: 'per-element' }))
              }
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                draftTheme.mode === 'per-element'
                  ? 'bg-purple-600 text-white'
                  : 'text-[#A1A1AA] hover:text-white'
              }`}
            >
              Combinar por elemento
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {visibleVisualTargets.map((target) => {
            const effectiveStyle = resolveEffectiveElementStyle(
              draftTheme,
              target.id,
            );
            const isEditing =
              draftTheme.mode === 'per-element' && activeTarget === target.id;
            return (
              <div
                key={target.id}
                onClick={() => {
                  setActiveTarget(target.id);
                  if (draftTheme.mode === 'unified') {
                    setDraftTheme((prev) => ({ ...prev, mode: 'per-element' }));
                  }
                }}
                className={`rounded-xl border p-3.5 space-y-2.5 cursor-pointer transition-all ${
                  isEditing
                    ? 'border-purple-400/70 bg-purple-950/30'
                    : 'border-white/[0.08] bg-[#070609] hover:border-white/[0.2]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="block text-xs font-semibold text-white">
                      {target.label}
                    </span>
                    <span className="block text-[11px] text-[#A1A1AA]">
                      {target.hint}
                    </span>
                  </div>
                </div>

                <select
                  aria-label={`Estilo para ${target.label}`}
                  value={effectiveStyle}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const nextStyle = e.target.value as VisualEffectStyleId;
                    if (!user && isAnimeCategoryStyle(nextStyle)) {
                      openAnimeAuthPrompt(nextStyle);
                      return;
                    }
                    setActiveTarget(target.id);
                    setDraftTheme((prev) => ({
                      ...prev,
                      mode: 'per-element',
                      elementStyles: {
                        ...prev.elementStyles,
                        [target.id]: nextStyle,
                      },
                    }));
                  }}
                  className="w-full min-h-[36px] px-2.5 rounded-lg border border-white/[0.12] bg-[#110D14] text-xs font-medium text-white focus:outline-none focus:border-purple-400 cursor-pointer"
                >
                  <option value="default">Padrão BLACK STREAM</option>
                  <optgroup label="Personalizações Padrão (#01–#03)">
                    {STANDARD_VISUAL_STYLES.map((s) => (
                      <option key={s.id} value={s.id}>
                        #{String(s.order).padStart(2, '0')} · {s.name}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Personalizações de Anime (#04–#11)">
                    {ANIME_VISUAL_STYLES.map((s) => (
                      <option key={s.id} value={s.id} disabled={!user}>
                        #{String(s.order).padStart(2, '0')} · {s.name}
                        {!user ? ' (Requer login)' : ''}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </div>
            );
          })}
        </div>
      </section>

      {/* ADVANCED CONTROLS (10 CONTROLS + 3 MOTION LEVELS) */}
      <section className="bs-cv-section bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0F]/90 p-5 sm:p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-3.5">
          <div className="flex items-center gap-2.5">
            <Sliders className="w-4 h-4 text-[#D8B4FE]" />
            <div>
              <h2 className="font-display text-base font-semibold text-white">
                Controles Avançados e Movimentos
              </h2>
              <p className="text-xs text-[#A1A1AA]">
                Ajuste fino de cores, brilho, sombra, 3D, transparência, bordas, velocidade e nível de animação.
              </p>
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={draftTheme.animationsEnabled}
            onClick={() =>
              setDraftTheme((prev) => ({
                ...prev,
                animationsEnabled: !prev.animationsEnabled,
              }))
            }
            className={`min-h-[36px] px-3.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
              draftTheme.animationsEnabled
                ? 'border-purple-400/50 bg-purple-600 text-white'
                : 'border-white/[0.12] bg-[#070609] text-[#A1A1AA]'
            }`}
          >
            {draftTheme.animationsEnabled
              ? 'Efeitos animados: Ativados'
              : 'Efeitos animados: Desativados'}
          </button>
        </div>

        {/* 3 Motion Levels */}
        <div className="space-y-2.5">
          <span className="block text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
            Intensidade de movimento dos efeitos
          </span>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {MOTION_LEVEL_OPTIONS.map((opt) => {
              const selected = draftTheme.motionLevel === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    setDraftTheme((prev) => ({
                      ...prev,
                      motionLevel: opt.id,
                      animationsEnabled: opt.id === 'off' ? false : true,
                    }))
                  }
                  className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                    selected
                      ? 'border-purple-400/70 bg-purple-950/35 text-white'
                      : 'border-white/[0.08] bg-[#070609] hover:border-white/[0.2] text-[#D4D4D8]'
                  }`}
                >
                  <span className="block text-xs font-semibold text-white">
                    {opt.label}
                  </span>
                  <span className="mt-1 block text-[11px] text-[#A1A1AA]">
                    {opt.desc}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Primary & Secondary Color Pickers + 8 numeric sliders = 10 Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-2 gap-4">
          <label className="rounded-xl border border-white/[0.08] bg-[#070609] p-4 flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <span className="block text-xs font-semibold text-white">
                Cor principal
              </span>
              <span className="text-[11px] text-[#A1A1AA]">
                Luminosidade, bordas de destaque e brilho primário.
              </span>
            </div>
            <span className="inline-flex items-center gap-2.5 shrink-0">
              <span className="text-xs font-mono-tabular text-[#D4D4D8]">
                {draftTheme.controls.primaryColor}
              </span>
              <input
                type="color"
                value={draftTheme.controls.primaryColor}
                onChange={(e) =>
                  updateDraftControl(
                    'primaryColor',
                    e.target.value.toUpperCase(),
                  )
                }
                aria-label="Cor principal do efeito visual"
                className="w-7 h-7 rounded border-0 bg-transparent cursor-pointer p-0"
              />
            </span>
          </label>

          <label className="rounded-xl border border-white/[0.08] bg-[#070609] p-4 flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <span className="block text-xs font-semibold text-white">
                Cor secundária
              </span>
              <span className="text-[11px] text-[#A1A1AA]">
                Reflexos duplos, gradientes plasma, aurora e holograma.
              </span>
            </div>
            <span className="inline-flex items-center gap-2.5 shrink-0">
              <span className="text-xs font-mono-tabular text-[#D4D4D8]">
                {draftTheme.controls.secondaryColor}
              </span>
              <input
                type="color"
                value={draftTheme.controls.secondaryColor}
                onChange={(e) =>
                  updateDraftControl(
                    'secondaryColor',
                    e.target.value.toUpperCase(),
                  )
                }
                aria-label="Cor secundária do efeito visual"
                className="w-7 h-7 rounded border-0 bg-transparent cursor-pointer p-0"
              />
            </span>
          </label>

          {(
            [
              {
                key: 'glowIntensity',
                label: 'Intensidade do brilho',
                min: 0,
                max: 100,
                step: 5,
                unit: '%',
              },
              {
                key: 'shadowIntensity',
                label: 'Intensidade da sombra',
                min: 0,
                max: 100,
                step: 5,
                unit: '%',
              },
              {
                key: 'depth3d',
                label: 'Profundidade 3D',
                min: 0,
                max: 100,
                step: 5,
                unit: '%',
              },
              {
                key: 'transparency',
                label: 'Transparência',
                min: 0,
                max: 100,
                step: 2,
                unit: '%',
              },
              {
                key: 'animationSpeed',
                label: 'Velocidade das animações',
                min: 25,
                max: 200,
                step: 5,
                unit: '%',
              },
              {
                key: 'motionIntensity',
                label: 'Intensidade dos movimentos',
                min: 0,
                max: 100,
                step: 5,
                unit: '%',
              },
              {
                key: 'borderThickness',
                label: 'Espessura das bordas',
                min: 1,
                max: 4,
                step: 1,
                unit: 'px',
              },
              {
                key: 'borderRadius',
                label: 'Arredondamento dos cantos',
                min: 4,
                max: 24,
                step: 1,
                unit: 'px',
              },
            ] as const
          ).map((slider) => (
            <div
              key={slider.key}
              className="rounded-xl border border-white/[0.08] bg-[#070609] p-4 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-white">
                  {slider.label}
                </span>
                <span className="text-xs font-mono-tabular text-[#D8B4FE]">
                  {draftTheme.controls[slider.key]}
                  {slider.unit}
                </span>
              </div>
              <input
                type="range"
                min={slider.min}
                max={slider.max}
                step={slider.step}
                value={draftTheme.controls[slider.key]}
                aria-label={slider.label}
                onChange={(e) =>
                  updateDraftControl(slider.key, Number(e.target.value))
                }
                className="w-full accent-purple-500 cursor-pointer"
              />
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-white/[0.07]">
          <button
            type="button"
            onClick={handleApplyDraftTheme}
            className="bs-fx-btn min-h-[40px] px-4 py-2 rounded-xl border border-purple-400/50 bg-purple-950/60 hover:bg-purple-900/70 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors cursor-pointer"
          >
            <Wand2 className="w-3.5 h-3.5 text-[#D8B4FE]" />
            Aplicar estilo
          </button>
          <button
            type="button"
            onClick={handleSaveDraftTheme}
            className="bs-fx-btn min-h-[40px] px-5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            Salvar personalização
          </button>
        </div>
      </section>

      {/* A. APARÊNCIA GERAL */}
      <section className="bs-cv-section bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0F]/90 p-5 sm:p-6 space-y-6">
        <div className="flex items-center gap-2.5 border-b border-white/[0.07] pb-3.5">
          <Palette className="w-4 h-4 text-[#D8B4FE]" />
          <h2 className="font-display text-base font-semibold text-white">
            A. Aparência Geral
          </h2>
        </div>

        {/* Accent color presets */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-white">
              Cores e temas de destaque
            </span>
            <span className="text-xs text-[#A1A1AA]">
              Destaque principal de botões e controles ativos
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
            {ACCENT_KEYS.map((key) => {
              const preset = ACCENT_PRESETS[key];
              const selected = preferences.accentPreset === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onUpdatePreferences({ accentPreset: key })}
                  className={`min-h-[44px] px-3.5 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2 transition-all cursor-pointer ${
                    selected
                      ? 'border-white/40 bg-white/[0.08] text-white'
                      : 'border-white/[0.08] bg-[#070609] hover:border-white/[0.2] text-[#D4D4D8]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-4 h-4 rounded-full shrink-0 border border-white/20"
                      style={{ backgroundColor: preset.hex }}
                    />
                    <span className="text-xs font-medium truncate">
                      {preset.label}
                    </span>
                  </span>
                  {selected && <Check className="w-3.5 h-3.5 text-white shrink-0" />}
                </button>
              );
            })}

            <label
              className={`min-h-[44px] px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-2 transition-all cursor-pointer ${
                preferences.accentPreset === 'custom'
                  ? 'border-white/40 bg-white/[0.08] text-white'
                  : 'border-white/[0.08] bg-[#070609] hover:border-white/[0.2] text-[#D4D4D8]'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <input
                  type="color"
                  value={preferences.customAccentHex}
                  onChange={(e) =>
                    onUpdatePreferences({
                      accentPreset: 'custom',
                      customAccentHex: e.target.value.toUpperCase(),
                    })
                  }
                  aria-label="Escolher cor personalizada"
                  className="w-5 h-5 rounded bg-transparent border-0 cursor-pointer p-0"
                />
                <span className="text-xs font-medium truncate">
                  Personalizada
                </span>
              </span>
              <span className="text-[11px] font-mono-tabular text-[#A1A1AA]">
                {preferences.customAccentHex}
              </span>
            </label>
          </div>
        </div>

        {/* Background presets */}
        <div className="space-y-3 pt-4 border-t border-white/[0.07]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-white">
              Plano de fundo
            </span>
            <span className="text-xs text-[#A1A1AA]">
              Tons escuros para leitura confortável durante transmissões
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {BG_KEYS.map((key) => {
              const bg = BACKGROUND_PRESETS[key];
              const selected = preferences.backgroundPreset === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onUpdatePreferences({ backgroundPreset: key })}
                  className={`min-h-[48px] px-3.5 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2 transition-all cursor-pointer ${
                    selected
                      ? 'border-purple-400/60 bg-purple-950/30 text-white'
                      : 'border-white/[0.08] bg-[#070609] hover:border-white/[0.2] text-[#D4D4D8]'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <span
                      className="w-5 h-5 rounded-md border border-white/20 shrink-0"
                      style={{ backgroundColor: bg.bg }}
                    />
                    <span className="text-xs font-medium">{bg.label}</span>
                  </span>
                  {selected && <Check className="w-3.5 h-3.5 text-[#D8B4FE]" />}
                </button>
              );
            })}

            <label
              className={`min-h-[48px] px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-2 transition-all cursor-pointer ${
                preferences.backgroundPreset === 'image'
                  ? 'border-purple-400/60 bg-purple-950/30 text-white'
                  : 'border-white/[0.08] bg-[#070609] hover:border-white/[0.2] text-[#D4D4D8]'
              }`}
            >
              <span className="flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-[#D8B4FE] shrink-0" />
                <span className="text-xs font-medium">Imagem personalizada (até 4K)</span>
              </span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/avif"
                onChange={handleImageUpload}
                className="sr-only"
              />
            </label>
          </div>

          {imageError && <p className="text-xs text-[#FCA5A5]">{imageError}</p>}

          {preferences.backgroundImageDataUrl && (
            <div className="rounded-xl border border-white/[0.08] bg-[#070609] p-3.5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                {bgThumbPreviewUrl && (
                  <img
                    src={bgThumbPreviewUrl}
                    alt="Prévia do plano de fundo"
                    className="w-16 h-10 object-cover rounded-lg border border-white/15 shrink-0"
                  />
                )}
                <div className="space-y-1 min-w-[200px]">
                  <label
                    htmlFor="bg-overlay-opacity-slider"
                    className="block text-xs text-[#E4E4E7]"
                  >
                    Escurecimento sobre a imagem ({overlayOpacityDraft}%)
                  </label>
                  <input
                    id="bg-overlay-opacity-slider"
                    type="range"
                    min={10}
                    max={92}
                    step={1}
                    value={overlayOpacityDraft}
                    onPointerDown={() => {
                      isDraggingOverlayRef.current = true;
                    }}
                    onPointerUp={() => {
                      isDraggingOverlayRef.current = false;
                    }}
                    onPointerCancel={() => {
                      isDraggingOverlayRef.current = false;
                    }}
                    onBlur={() => {
                      isDraggingOverlayRef.current = false;
                    }}
                    onChange={(e) => {
                      const nextVal = Number(e.target.value);
                      setOverlayOpacityDraft(nextVal);
                      onUpdatePreferences({
                        backgroundOverlayOpacity: nextVal,
                      });
                    }}
                    className="w-48 accent-purple-500 cursor-pointer"
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  const currentRef = preferences.backgroundImageDataUrl;
                  if (isIndexedDbMediaRef(currentRef)) {
                    void deleteGuestBackgroundMedia(currentRef);
                  }
                  onUpdatePreferences({
                    backgroundPreset: 'black',
                    backgroundImageDataUrl: null,
                  });
                }}
                className="min-h-[36px] px-3 rounded-lg border border-white/[0.1] hover:border-red-500/40 text-xs text-[#FCA5A5] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Remover imagem
              </button>
            </div>
          )}
        </div>
      </section>

      <ImageCropModal
        open={Boolean(bgCropSrc)}
        title="Ajustar imagem de fundo (até 4K)"
        subtitle="Enquadre sua imagem sem distorção. A resolução original é preservada (sem ampliação artificial)."
        imageSrc={bgCropSrc}
        sourceFile={bgCropFile}
        aspect="background"
        canRemove={Boolean(preferences.backgroundImageDataUrl)}
        saving={savingBgImage}
        onCancel={() => {
          setBgCropFile(null);
          setBgCropSrc(null);
        }}
        onRemove={() => {
          const currentRef = preferences.backgroundImageDataUrl;
          if (isIndexedDbMediaRef(currentRef)) {
            void deleteGuestBackgroundMedia(currentRef);
          }
          onUpdatePreferences({
            backgroundPreset: 'black',
            backgroundImageDataUrl: null,
          });
          setBgCropFile(null);
          setBgCropSrc(null);
        }}
        onSaveBundle={(bundle) => handleSaveBackgroundBundle(bundle)}
      />

      {/* B. PERSONALIZAÇÃO DO MENU LATERAL */}
      <section className="bs-cv-section bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0F]/90 p-5 sm:p-6 space-y-6">
        <div className="flex items-center gap-2.5 border-b border-white/[0.07] pb-3.5">
          <Sparkles className="w-4 h-4 text-[#D8B4FE]" />
          <h2 className="font-display text-base font-semibold text-white">
            B. Menu Lateral e Efeitos Luminosos
          </h2>
        </div>

        <div className="space-y-3">
          <span className="block text-sm font-semibold text-white">
            Estilo de cores do menu
          </span>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            {(
              [
                {
                  mode: 'per-section',
                  title: 'Cores padrão por seção',
                  desc: 'Vermelho, Azul, Roxo, Verde e Grafite com identidade individual.',
                },
                {
                  mode: 'unified',
                  title: 'Tema geral unificado',
                  desc: 'Aplica uma única cor escolhida aos botões principais do menu.',
                },
                {
                  mode: 'custom',
                  title: 'Cores personalizadas',
                  desc: 'Escolha manualmente a cor luminosa de cada seção do menu.',
                },
              ] as { mode: SidebarThemeMode; title: string; desc: string }[]
            ).map((opt) => {
              const selected = preferences.sidebarThemeMode === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => onUpdatePreferences({ sidebarThemeMode: opt.mode })}
                  className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                    selected
                      ? 'border-purple-400/60 bg-purple-950/35 text-white'
                      : 'border-white/[0.08] bg-[#070609] hover:border-white/[0.2] text-[#D4D4D8]'
                  }`}
                >
                  <span className="block text-xs font-semibold text-white">
                    {opt.title}
                  </span>
                  <span className="mt-1 block text-[11px] text-[#A1A1AA] leading-relaxed">
                    {opt.desc}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {preferences.sidebarThemeMode === 'unified' && (
          <div className="rounded-xl border border-white/[0.08] bg-[#070609] p-4 flex flex-wrap items-center justify-between gap-4">
            <div>
              <span className="block text-xs font-semibold text-white">
                Cor do tema geral do menu
              </span>
              <span className="text-[11px] text-[#A1A1AA]">
                Aplicada aos botões de navegação mantendo fundo escuro.
              </span>
            </div>
            <label className="inline-flex items-center gap-2.5 px-3 py-2 rounded-lg border border-white/[0.12] bg-[#121016] cursor-pointer">
              <input
                type="color"
                value={preferences.sidebarUnifiedColor}
                onChange={(e) =>
                  onUpdatePreferences({
                    sidebarUnifiedColor: e.target.value.toUpperCase(),
                  })
                }
                className="w-6 h-6 rounded border-0 bg-transparent cursor-pointer p-0"
              />
              <span className="text-xs font-mono-tabular text-white">
                {preferences.sidebarUnifiedColor}
              </span>
            </label>
          </div>
        )}

        {preferences.sidebarThemeMode === 'custom' && (
          <div className="rounded-xl border border-white/[0.08] bg-[#070609] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white">
                Cor personalizada por seção
              </span>
              <button
                type="button"
                onClick={() =>
                  onUpdatePreferences({
                    sidebarCustomColors: { ...SECTION_DEFAULT_COLORS },
                  })
                }
                className="text-[11px] text-[#D8B4FE] hover:underline cursor-pointer"
              >
                Restaurar cores padrão
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {SIDEBAR_SECTION_LABELS.map((sec) => (
                <label
                  key={sec.key}
                  className="px-3 py-2 rounded-lg border border-white/[0.08] bg-[#0D0A0F] flex items-center justify-between gap-2 cursor-pointer"
                >
                  <span className="text-xs text-[#E4E4E7]">{sec.label}</span>
                  <span className="inline-flex items-center gap-2">
                    <span className="text-[11px] font-mono-tabular text-[#A1A1AA]">
                      {preferences.sidebarCustomColors[sec.key]}
                    </span>
                    <input
                      type="color"
                      value={preferences.sidebarCustomColors[sec.key]}
                      onChange={(e) =>
                        onUpdatePreferences({
                          sidebarCustomColors: {
                            ...preferences.sidebarCustomColors,
                            [sec.key]: e.target.value.toUpperCase(),
                          },
                        })
                      }
                      className="w-5 h-5 rounded border-0 bg-transparent cursor-pointer p-0"
                    />
                  </span>
                </label>
              ))}
            </div>
          </div>
        )}

        {/* Glow Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-white/[0.07]">
          <div className="rounded-xl border border-white/[0.08] bg-[#070609] p-4 flex items-center justify-between gap-3">
            <div>
              <span className="block text-xs font-semibold text-white">
                Efeitos de brilho no menu
              </span>
              <span className="text-[11px] text-[#A1A1AA]">
                Ativa ou desativa a iluminação suave nos itens selecionados.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={preferences.sidebarGlowEnabled}
              onClick={() =>
                onUpdatePreferences({
                  sidebarGlowEnabled: !preferences.sidebarGlowEnabled,
                })
              }
              className={`min-w-[68px] min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                preferences.sidebarGlowEnabled
                  ? 'bg-purple-600 text-white'
                  : 'bg-white/[0.08] text-[#A1A1AA]'
              }`}
            >
              {preferences.sidebarGlowEnabled ? 'Ativo' : 'Deslig.'}
            </button>
          </div>

          <div className="rounded-xl border border-white/[0.08] bg-[#070609] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white">
                Intensidade luminosa
              </span>
              <span className="text-xs font-mono-tabular text-[#D8B4FE]">
                {preferences.sidebarGlowEnabled
                  ? `${preferences.sidebarGlowIntensity}%`
                  : 'Desativado'}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              disabled={!preferences.sidebarGlowEnabled}
              value={preferences.sidebarGlowIntensity}
              onChange={(e) =>
                onUpdatePreferences({
                  sidebarGlowIntensity: Number(e.target.value),
                })
              }
              className="w-full accent-purple-500 cursor-pointer disabled:opacity-45"
            />
          </div>
        </div>
      </section>

      {/* C. TRANSMISSÃO E VISUALIZAÇÃO */}
      <section className="bs-cv-section bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0F]/90 p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-2.5 border-b border-white/[0.07] pb-3.5">
          <Monitor className="w-4 h-4 text-[#D8B4FE]" />
          <h2 className="font-display text-base font-semibold text-white">
            C. Experiência ao Transmitir e Assistir
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border border-white/[0.08] bg-[#070609] p-4 flex items-center justify-between gap-3">
            <div>
              <span className="block text-xs font-semibold text-white">
                Pré-visualização antes de entrar ao vivo
              </span>
              <span className="text-[11px] text-[#A1A1AA]">
                Exibe o monitor da captura antes de publicar a live.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={preferences.showPreLivePreview}
              onClick={() =>
                onUpdatePreferences({
                  showPreLivePreview: !preferences.showPreLivePreview,
                })
              }
              className={`min-w-[68px] min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                preferences.showPreLivePreview
                  ? 'bg-purple-600 text-white'
                  : 'bg-white/[0.08] text-[#A1A1AA]'
              }`}
            >
              {preferences.showPreLivePreview ? 'Ativo' : 'Oculto'}
            </button>
          </div>

          {showDesktopMiniPanelOptions && (
            <div className="rounded-xl border border-white/[0.08] bg-[#070609] p-4 flex items-center justify-between gap-3">
              <div>
                <span className="block text-xs font-semibold text-white">
                  Abrir Mini Black (F10) ao iniciar live
                </span>
                <span className="text-[11px] text-[#A1A1AA]">
                  Mostra o Mini Black flutuante automaticamente ao entrar ao vivo no aplicativo Windows.
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={preferences.autoOpenFloatingPanel}
                onClick={() =>
                  onUpdatePreferences({
                    autoOpenFloatingPanel: !preferences.autoOpenFloatingPanel,
                  })
                }
                className={`min-w-[68px] min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  preferences.autoOpenFloatingPanel
                    ? 'bg-purple-600 text-white'
                    : 'bg-white/[0.08] text-[#A1A1AA]'
                }`}
              >
                {preferences.autoOpenFloatingPanel ? 'Sim' : 'Não'}
              </button>
            </div>
          )}

          <div className="rounded-xl border border-white/[0.08] bg-[#070609] p-4 flex items-center justify-between gap-3">
            <div>
              <span className="block text-xs font-semibold text-white">
                Iniciar lives assistidas no mudo
              </span>
              <span className="text-[11px] text-[#A1A1AA]">
                Útil para abrir transmissões sem som repentino.
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={preferences.viewerStartMuted}
              onClick={() =>
                onUpdatePreferences({
                  viewerStartMuted: !preferences.viewerStartMuted,
                })
              }
              className={`min-w-[68px] min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                preferences.viewerStartMuted
                  ? 'bg-purple-600 text-white'
                  : 'bg-white/[0.08] text-[#A1A1AA]'
              }`}
            >
              {preferences.viewerStartMuted ? 'Mudo' : 'Com som'}
            </button>
          </div>

          <div className="rounded-xl border border-white/[0.08] bg-[#070609] p-4 flex items-center justify-between gap-3">
            <div>
              <span className="block text-xs font-semibold text-white">
                Densidade da interface
              </span>
              <span className="text-[11px] text-[#A1A1AA]">
                Alterna entre espaçamento confortável ou compacto.
              </span>
            </div>
            <div className="inline-flex rounded-lg border border-white/[0.1] p-0.5 bg-[#0D0A0F]">
              <button
                type="button"
                onClick={() => onUpdatePreferences({ uiDensity: 'comfortable' })}
                className={`px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
                  preferences.uiDensity === 'comfortable'
                    ? 'bg-purple-600 text-white'
                    : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                Confortável
              </button>
              <button
                type="button"
                onClick={() => onUpdatePreferences({ uiDensity: 'compact' })}
                className={`px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer ${
                  preferences.uiDensity === 'compact'
                    ? 'bg-purple-600 text-white'
                    : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                Compacta
              </button>
            </div>
          </div>
        </div>

        <p className="text-[11px] text-[#71717A]">
          Todas as personalizações respeitam o foco no conteúdo escuro e preservam integralmente o desempenho de codificação e reprodução WebRTC.
        </p>
      </section>

      {!user && authPromptStyleId && (
        <div
          data-testid="anime-auth-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="anime-auth-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          onClick={() => setAuthPromptStyleId(null)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-amber-400/45 bg-[#0D0A10] p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl border border-amber-400/40 bg-amber-950/50 flex items-center justify-center shrink-0">
                  <Lock className="w-5 h-5 text-amber-300" />
                </div>
                <div>
                  <h3
                    id="anime-auth-modal-title"
                    className="font-display text-base font-bold text-white"
                  >
                    Personalização exclusiva para contas cadastradas
                  </h3>
                  <p className="text-xs text-amber-200/90 mt-0.5">
                    Tema selecionado: {getVisualStyleLabel(authPromptStyleId)}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Fechar aviso"
                onClick={() => setAuthPromptStyleId(null)}
                className="p-1.5 rounded-lg text-[#A1A1AA] hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs leading-relaxed text-[#D4D4D8]">
              Visitantes podem visualizar e pré-visualizar livremente todas as personalizações da seção{' '}
              <strong className="text-white">Personalizações de Anime</strong> (incluindo Cyberpunk), mas aplicar e salvar esses temas no BLACK STREAM é exclusivo para usuários autenticados.
            </p>
            <p className="text-[11px] leading-relaxed text-[#A1A1AA]">
              Entre ou crie sua conta gratuita para aplicar{' '}
              <span className="text-white font-medium">
                {getVisualStyleLabel(authPromptStyleId)}
              </span>{' '}
              e manter sua escolha sincronizada sempre que entrar novamente.
            </p>

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-white/[0.08]">
              <button
                type="button"
                onClick={() => setAuthPromptStyleId(null)}
                className="min-h-[38px] px-3.5 py-2 rounded-xl border border-white/[0.12] bg-[#141019] hover:bg-white/[0.08] text-xs font-medium text-[#E4E4E7] transition-colors cursor-pointer"
              >
                Continuar pré-visualizando
              </button>
              <button
                type="button"
                onClick={() => handleProceedToAccountForAnime(authPromptStyleId)}
                className="min-h-[38px] px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-[#09090B] transition-colors cursor-pointer"
              >
                Entrar ou criar conta
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
});
