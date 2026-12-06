import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type WheelEvent,
} from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  Crosshair,
  Eye,
  Image as ImageIcon,
  Minus,
  Move,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  describeResolutionTier,
  prepare4kMediaBundle,
  validateImageFileFor4k,
  type Prepared4kMediaBundle,
} from '../lib/image4k';
import {
  BLACK_STREAM_BANNERS,
  buildProfileBannerOverlayStyle,
  computeCoverImageLayout,
  DEFAULT_BANNER_TRANSFORM,
  getBannerSurfaceStyle,
  isBannerPhotoUrl,
  MAX_BANNER_ZOOM,
  MIN_BANNER_ZOOM,
  parseBannerPresetId,
  sanitizeBannerTransform,
} from '../lib/profilePresets';
import {
  isSupabaseMediaRef,
  useResolvedMediaUrl,
} from '../lib/supabaseStorage';
import type {
  ProfileBannerAppearance,
  ProfileBannerPresetId,
  ProfileBannerTransform,
} from '../shared/types';
import { ResolvedMediaImg } from './ResolvedMedia';

export interface BannerEditorPreviewUser {
  name: string;
  username?: string;
  avatarUrl?: string | null;
  accentColor?: string;
  bannerAppearance?: ProfileBannerAppearance;
  bannerOverlayOpacity?: number;
}

interface BannerEditorModalProps {
  open: boolean;
  currentBannerUrl: string | null;
  currentBannerTransform?: ProfileBannerTransform | null;
  previewUser?: BannerEditorPreviewUser;
  saving: boolean;
  onCancel: () => void;
  onSavePreset: (presetId: ProfileBannerPresetId) => Promise<void>;
  onSaveUploadedBundle: (
    bundle: Prepared4kMediaBundle,
    transform: ProfileBannerTransform,
  ) => Promise<void>;
  onSaveTransformOnly: (transform: ProfileBannerTransform) => Promise<void>;
  onRemoveBanner: () => Promise<void>;
}

const MIN_ZOOM = MIN_BANNER_ZOOM;
const MAX_ZOOM = MAX_BANNER_ZOOM;

function clampTransformToFrame(
  candidate: ProfileBannerTransform,
  frameW: number,
  frameH: number,
  natW: number,
  natH: number,
): ProfileBannerTransform {
  const safe = sanitizeBannerTransform(candidate, DEFAULT_BANNER_TRANSFORM);
  const layout = computeCoverImageLayout({
    frameWidth: frameW,
    frameHeight: frameH,
    naturalWidth: natW,
    naturalHeight: natH,
    transform: safe,
  });
  return {
    offsetX: Number(layout.clampedOffsetX.toFixed(2)),
    offsetY: Number(layout.clampedOffsetY.toFixed(2)),
    zoom: safe.zoom,
    fitMode: safe.fitMode,
  };
}

function describeOrientation(w: number, h: number): string {
  const ratio = w / Math.max(1, h);
  if (ratio > 1.12) return 'Horizontal';
  if (ratio < 0.88) return 'Vertical';
  return 'Quadrada';
}

export function BannerEditorModal({
  open,
  currentBannerUrl,
  currentBannerTransform,
  previewUser,
  saving,
  onCancel,
  onSavePreset,
  onSaveUploadedBundle,
  onSaveTransformOnly,
  onRemoveBanner,
}: BannerEditorModalProps) {
  const initialPreset = parseBannerPresetId(currentBannerUrl);
  const hasExistingPhoto = Boolean(currentBannerUrl && !initialPreset);

  const isExistingSb = isSupabaseMediaRef(
    hasExistingPhoto ? currentBannerUrl : null,
  );
  const resolvedExistingUrl = useResolvedMediaUrl(
    isExistingSb ? currentBannerUrl : null,
    'full',
  );
  const existingPhotoSrc = hasExistingPhoto
    ? isExistingSb
      ? resolvedExistingUrl
      : isBannerPhotoUrl(currentBannerUrl)
        ? currentBannerUrl
        : null
    : null;

  const [mode, setMode] = useState<'upload' | 'presets'>(
    hasExistingPhoto ? 'upload' : 'presets',
  );
  const [selectedPreset, setSelectedPreset] = useState<ProfileBannerPresetId>(
    initialPreset ?? 'gamer-red-black',
  );

  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadObjectUrl, setUploadObjectUrl] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(
    null,
  );
  const [transform, setTransform] = useState<ProfileBannerTransform>(() =>
    sanitizeBannerTransform(currentBannerTransform, DEFAULT_BANNER_TRANSFORM),
  );
  const [showProfilePreview, setShowProfilePreview] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [frameSize, setFrameSize] = useState<{ w: number; h: number }>({
    w: 640,
    h: 240,
  });
  const [previewFrameSize, setPreviewFrameSize] = useState<{
    w: number;
    h: number;
  }>({
    w: 640,
    h: 240,
  });
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const wasOpenRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const previewFrameRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origOffsetX: number;
    origOffsetY: number;
    renderedW: number;
    renderedH: number;
  } | null>(null);

  const activePhotoSrc = uploadObjectUrl ?? existingPhotoSrc;
  const isEditingNewFile = Boolean(uploadObjectUrl && uploadFile);

  useEffect(() => {
    return () => {
      if (uploadObjectUrl) {
        URL.revokeObjectURL(uploadObjectUrl);
      }
    };
  }, [uploadObjectUrl]);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;

    const preset = parseBannerPresetId(currentBannerUrl);
    const hasPhoto = Boolean(currentBannerUrl && !preset);
    setSelectedPreset(preset ?? 'gamer-red-black');
    setMode(hasPhoto ? 'upload' : 'presets');
    setUploadFile(null);
    setUploadObjectUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setNaturalSize(null);
    setTransform(
      sanitizeBannerTransform(currentBannerTransform, DEFAULT_BANNER_TRANSFORM),
    );
    setShowProfilePreview(false);
    setIsDragging(false);
    setProcessing(false);
    setError(null);
  }, [open, currentBannerUrl, currentBannerTransform]);

  useEffect(() => {
    if (!open || mode !== 'upload' || !activePhotoSrc) return;
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0 && el.naturalHeight > 0) {
      setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
    }
  }, [open, mode, activePhotoSrc, showProfilePreview]);

  useEffect(() => {
    if (!open || mode !== 'upload' || showProfilePreview) return;
    const node = frameRef.current;
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setFrameSize({ w: rect.width, h: rect.height });
      }
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, mode, showProfilePreview, activePhotoSrc]);

  useEffect(() => {
    if (!open || mode !== 'upload' || !showProfilePreview) return;
    const node = previewFrameRef.current;
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setPreviewFrameSize({ w: rect.width, h: rect.height });
      }
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure);
      observer.observe(node);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, mode, showProfilePreview, activePhotoSrc]);

  if (!open) return null;

  const editorLayout = naturalSize
    ? computeCoverImageLayout({
        frameWidth: frameSize.w,
        frameHeight: frameSize.h,
        naturalWidth: naturalSize.w,
        naturalHeight: naturalSize.h,
        transform,
      })
    : null;

  const previewLayout = naturalSize
    ? computeCoverImageLayout({
        frameWidth: previewFrameSize.w,
        frameHeight: previewFrameSize.h,
        naturalWidth: naturalSize.w,
        naturalHeight: naturalSize.h,
        transform,
      })
    : null;

  function updateTransform(
    updater: (prev: ProfileBannerTransform) => ProfileBannerTransform,
  ) {
    setTransform((prev) => {
      const next = updater(prev);
      if (!naturalSize) {
        return sanitizeBannerTransform(next, DEFAULT_BANNER_TRANSFORM);
      }
      return clampTransformToFrame(
        next,
        frameSize.w,
        frameSize.h,
        naturalSize.w,
        naturalSize.h,
      );
    });
  }

  function handleZoomChange(nextZoom: number) {
    const clampedZ = Number(
      Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom)).toFixed(2),
    );
    updateTransform((prev) => ({ ...prev, zoom: clampedZ, fitMode: 'cover' }));
  }

  function handleCenter() {
    updateTransform((prev) => ({
      ...prev,
      offsetX: 0,
      offsetY: 0,
      fitMode: 'cover',
    }));
  }

  function handleRestoreDefaults() {
    setTransform({ ...DEFAULT_BANNER_TRANSFORM });
  }

  function handleNudge(deltaX: number, deltaY: number) {
    updateTransform((prev) => ({
      ...prev,
      offsetX: prev.offsetX + deltaX,
      offsetY: prev.offsetY + deltaY,
    }));
  }

  function handleWheelZoom(e: WheelEvent<HTMLDivElement>) {
    if (!naturalSize) return;
    e.preventDefault();
    const step = e.deltaY < 0 ? 0.08 : -0.08;
    handleZoomChange(transform.zoom + step);
  }

  function handleFileSelected(e: ChangeEvent<HTMLInputElement>) {
    setError(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const validationError = validateImageFileFor4k(file);
    if (validationError) {
      setError(validationError);
      return;
    }

    const nextUrl = URL.createObjectURL(file);
    setUploadObjectUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return nextUrl;
    });
    setUploadFile(file);
    setNaturalSize(null);
    setTransform({ ...DEFAULT_BANNER_TRANSFORM });
    setShowProfilePreview(false);
    setMode('upload');
  }

  async function handleSave() {
    setError(null);
    if (mode === 'presets') {
      await onSavePreset(selectedPreset);
      return;
    }

    if (!activePhotoSrc || !naturalSize) {
      setError('Selecione uma imagem do seu dispositivo primeiro.');
      return;
    }

    const activeFrame = showProfilePreview ? previewFrameSize : frameSize;
    const finalTransform = clampTransformToFrame(
      transform,
      activeFrame.w,
      activeFrame.h,
      naturalSize.w,
      naturalSize.h,
    );

    if (!isEditingNewFile) {
      await onSaveTransformOnly(finalTransform);
      return;
    }

    if (!imgRef.current) {
      setError('Aguarde o carregamento da imagem antes de salvar.');
      return;
    }

    setProcessing(true);
    try {
      // Save the full uncropped photo (up to 4K) + the exact persisted transform
      // so the user can always reopen the editor later and readjust framing cleanly.
      const bundle = await prepare4kMediaBundle({
        kind: 'banner',
        sourceFile: uploadFile,
        imgElement: imgRef.current,
        naturalWidth: naturalSize.w,
        naturalHeight: naturalSize.h,
        cropSrcX: 0,
        cropSrcY: 0,
        cropSrcW: naturalSize.w,
        cropSrcH: naturalSize.h,
        targetAspectRatio: naturalSize.w / Math.max(1, naturalSize.h),
        isUncroppedFullFrame: true,
      });

      await onSaveUploadedBundle(bundle, finalTransform);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível preparar a foto de capa em alta resolução.',
      );
    } finally {
      setProcessing(false);
    }
  }

  const busy = saving || processing;
  const accentColor = previewUser?.accentColor ?? '#22C55E';
  const bannerAppearance: ProfileBannerAppearance =
    previewUser?.bannerAppearance ?? 'vignette';
  const bannerOverlayOpacity = previewUser?.bannerOverlayOpacity ?? 35;
  const displayName = previewUser?.name || 'Seu Perfil';
  const displayUsername = previewUser?.username || 'blackstream';

  const canMoveX = Boolean(editorLayout && editorLayout.maxOffsetX > 0.25);
  const canMoveY = Boolean(editorLayout && editorLayout.maxOffsetY > 0.25);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Editor de foto de capa do perfil"
    >
      <div className="bs-fx-dialog bs-fx-border w-full max-w-3xl rounded-2xl border border-white/[0.14] bg-[#0D0B10] p-5 sm:p-6 space-y-4 shadow-2xl my-auto max-h-[94vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.08] pb-3.5">
          <div>
            <h2 className="font-display text-lg font-bold text-white">
              Editor de Foto de Capa
            </h2>
            <p className="text-xs text-[#A1A1AA] mt-0.5">
              Arraste, ajuste o zoom e escolha exatamente como sua imagem aparecerá no retângulo da capa do perfil.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Fechar editor de capa"
            className="w-8 h-8 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.1] text-[#D4D4D8] inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-1 rounded-xl border border-white/[0.08] bg-[#070609]">
          <button
            type="button"
            onClick={() => setMode('upload')}
            className={`min-h-[40px] px-4 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
              mode === 'upload'
                ? 'bg-emerald-600 text-white'
                : 'text-[#A1A1AA] hover:text-white'
            }`}
          >
            <Upload className="w-4 h-4" />
            Foto personalizada (Editor Interativo)
          </button>

          <button
            type="button"
            onClick={() => setMode('presets')}
            className={`min-h-[40px] px-4 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
              mode === 'presets'
                ? 'bg-emerald-600 text-white'
                : 'text-[#A1A1AA] hover:text-white'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            Banners do BLACK STREAM
          </button>
        </div>

        {mode === 'presets' ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <span className="text-xs font-medium text-[#D4D4D8]">
                Pré-visualização do banner selecionado
              </span>
              <div
                style={getBannerSurfaceStyle(`preset:${selectedPreset}`)}
                className="w-full h-36 sm:h-44 rounded-xl border border-white/[0.14] relative overflow-hidden flex items-end p-4"
              >
                <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />
                <div className="relative z-10">
                  <span className="text-sm font-display font-bold text-white">
                    {BLACK_STREAM_BANNERS.find((b) => b.id === selectedPreset)?.name}
                  </span>
                  <p className="text-xs text-[#D4D4D8]">
                    {BLACK_STREAM_BANNERS.find((b) => b.id === selectedPreset)?.subtitle}
                  </p>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {BLACK_STREAM_BANNERS.map((banner) => {
                const active = selectedPreset === banner.id;
                return (
                  <button
                    key={banner.id}
                    type="button"
                    onClick={() => setSelectedPreset(banner.id)}
                    className={`rounded-xl border p-2.5 text-left transition-all cursor-pointer ${
                      active
                        ? 'border-emerald-400 bg-emerald-950/25 shadow-[0_0_18px_rgba(16,185,129,0.2)]'
                        : 'border-white/[0.08] bg-[#070609] hover:border-white/[0.22]'
                    }`}
                  >
                    <div
                      style={banner.style}
                      className="w-full h-20 rounded-lg border border-white/[0.1] mb-2 relative overflow-hidden"
                    >
                      {active && (
                        <span className="absolute top-2 right-2 w-6 h-6 rounded-full bg-emerald-500 text-white inline-flex items-center justify-center shadow">
                          <Check className="w-3.5 h-3.5" />
                        </span>
                      )}
                    </div>
                    <span className="block text-xs font-semibold text-white">
                      {banner.name}
                    </span>
                    <span className="block text-[11px] text-[#A1A1AA] truncate">
                      {banner.subtitle}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/avif"
              onChange={handleFileSelected}
              className="sr-only"
            />

            {!activePhotoSrc ? (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full h-52 rounded-2xl border-2 border-dashed border-white/[0.18] hover:border-emerald-400/60 bg-[#070609] flex flex-col items-center justify-center gap-2.5 cursor-pointer transition-colors px-4 text-center"
              >
                <ImageIcon className="w-9 h-9 text-emerald-400" />
                <span className="text-sm font-semibold text-white">
                  Selecionar foto de capa do computador ou celular
                </span>
                <span className="text-xs text-[#A1A1AA]">
                  Compatível com fotos horizontais, verticais e quadradas · PNG, JPG, WEBP ou AVIF até 4K (20 MB)
                </span>
              </button>
            ) : (
              <div className="space-y-3.5">
                {/* Top Info & View Mode Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="text-xs font-semibold text-[#E4E4E7]">
                      {showProfilePreview
                        ? 'Visualização exata no perfil'
                        : 'Área de enquadramento da capa'}
                    </span>
                    {naturalSize && (
                      <span className="px-2 py-0.5 rounded-md border border-emerald-500/30 bg-emerald-950/35 text-emerald-200 font-mono-tabular">
                        {naturalSize.w}×{naturalSize.h} ·{' '}
                        {describeOrientation(naturalSize.w, naturalSize.h)} ·{' '}
                        {describeResolutionTier(naturalSize.w, naturalSize.h)}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowProfilePreview((prev) => !prev)}
                      className={`min-h-[32px] px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                        showProfilePreview
                          ? 'border-emerald-400/70 bg-emerald-950/50 text-emerald-200'
                          : 'border-white/[0.14] bg-[#141219] hover:bg-white/[0.08] text-white'
                      }`}
                    >
                      {showProfilePreview ? (
                        <>
                          <SlidersHorizontal className="w-3.5 h-3.5" />
                          Voltar ao editor
                        </>
                      ) : (
                        <>
                          <Eye className="w-3.5 h-3.5" />
                          Visualizar
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[32px] px-3 rounded-lg border border-white/[0.12] bg-[#141219] hover:bg-white/[0.08] text-xs font-medium text-emerald-300 cursor-pointer"
                    >
                      Trocar imagem
                    </button>
                  </div>
                </div>

                {/* Hidden reference image keeps ref/naturalSize mounted when switching to preview */}
                {showProfilePreview ? (
                  /* LIVE FULL-CARD PROFILE PREVIEW (1:1 parity with AccountView hero card) */
                  <div
                    ref={previewFrameRef}
                    data-banner-preview-mode="full-card"
                    className="relative rounded-2xl border border-white/[0.14] bg-[#0B0D0C] overflow-hidden shadow-xl"
                  >
                    <div className="absolute inset-0 overflow-hidden pointer-events-none">
                      <img
                        ref={imgRef}
                        src={activePhotoSrc}
                        alt="Pré-visualização exata da capa no perfil"
                        draggable={false}
                        onLoad={(e) => {
                          const el = e.currentTarget;
                          if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                            setNaturalSize({
                              w: el.naturalWidth,
                              h: el.naturalHeight,
                            });
                          }
                        }}
                        style={previewLayout ? previewLayout.style : undefined}
                        className={
                          previewLayout
                            ? 'pointer-events-none select-none'
                            : 'absolute inset-0 w-full h-full object-cover object-center pointer-events-none select-none'
                        }
                      />
                      {/* Same calibrated profile banner appearance overlay */}
                      <div
                        className="absolute inset-0 pointer-events-none"
                        style={buildProfileBannerOverlayStyle(
                          bannerAppearance,
                          bannerOverlayOpacity,
                          accentColor,
                        )}
                      />
                    </div>

                    <div className="relative z-10 px-5 pt-24 sm:pt-28 pb-5 flex items-end gap-4">
                      <div className="w-20 h-20 rounded-full border-4 border-[#090B0A] bg-[#121614] overflow-hidden shadow-2xl shrink-0">
                        <ResolvedMediaImg
                          rawUrl={previewUser?.avatarUrl}
                          variant="medium"
                          alt={displayName}
                          className="w-full h-full object-cover"
                          fallback={
                            <div className="w-full h-full bg-emerald-500/20 flex items-center justify-center text-2xl font-bold text-emerald-300">
                              {displayName.slice(0, 1).toUpperCase()}
                            </div>
                          }
                        />
                      </div>
                      <div className="pb-1 min-w-0 drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]">
                        <p className="text-base font-display font-bold text-white truncate">
                          {displayName}
                        </p>
                        <p className="text-xs text-[#E4E4E7] truncate">
                          @{displayUsername}
                        </p>
                      </div>
                    </div>
                  </div>
                ) : (
                  /* INTERACTIVE FULL-BLEED FRAMING CANVAS (16:6 matching full hero card) */
                  <div className="space-y-2">
                    <div
                      ref={frameRef}
                      onWheel={handleWheelZoom}
                      onPointerDown={(e) => {
                        if (!editorLayout) return;
                        e.currentTarget.setPointerCapture(e.pointerId);
                        setIsDragging(true);
                        dragRef.current = {
                          startX: e.clientX,
                          startY: e.clientY,
                          origOffsetX: editorLayout.clampedOffsetX,
                          origOffsetY: editorLayout.clampedOffsetY,
                          renderedW: editorLayout.renderedWidth,
                          renderedH: editorLayout.renderedHeight,
                        };
                      }}
                      onPointerMove={(e) => {
                        if (!dragRef.current || !naturalSize) return;
                        const dx = e.clientX - dragRef.current.startX;
                        const dy = e.clientY - dragRef.current.startY;
                        const nextOffsetX =
                          dragRef.current.origOffsetX +
                          (dx / Math.max(1, dragRef.current.renderedW)) * 100;
                        const nextOffsetY =
                          dragRef.current.origOffsetY +
                          (dy / Math.max(1, dragRef.current.renderedH)) * 100;
                        setTransform((prev) =>
                          clampTransformToFrame(
                            {
                              ...prev,
                              offsetX: nextOffsetX,
                              offsetY: nextOffsetY,
                            },
                            frameSize.w,
                            frameSize.h,
                            naturalSize.w,
                            naturalSize.h,
                          ),
                        );
                      }}
                      onPointerUp={() => {
                        dragRef.current = null;
                        setIsDragging(false);
                      }}
                      onPointerCancel={() => {
                        dragRef.current = null;
                        setIsDragging(false);
                      }}
                      style={{ aspectRatio: '16 / 6' }}
                      className="relative w-full overflow-hidden rounded-xl border-2 border-emerald-400/80 bg-[#07080B] select-none touch-none cursor-grab active:cursor-grabbing shadow-[0_0_0_1px_rgba(16,185,129,0.28),0_12px_32px_rgba(0,0,0,0.65)]"
                    >
                      {/* Full-bleed adjustable foreground photo covering all 4 corners */}
                      <img
                        ref={imgRef}
                        src={activePhotoSrc}
                        alt="Área de enquadramento da foto de capa"
                        draggable={false}
                        onLoad={(e) => {
                          const el = e.currentTarget;
                          if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                            setNaturalSize({
                              w: el.naturalWidth,
                              h: el.naturalHeight,
                            });
                          }
                        }}
                        onError={() =>
                          setError('Não foi possível carregar esta imagem.')
                        }
                        style={editorLayout ? editorLayout.style : undefined}
                        className={
                          editorLayout
                            ? 'pointer-events-none select-none'
                            : 'absolute inset-0 w-full h-full object-cover object-center pointer-events-none select-none'
                        }
                      />

                      {/* Rule-of-thirds & framing guide overlay */}
                      <div
                        aria-hidden="true"
                        className={`absolute inset-0 pointer-events-none transition-opacity duration-150 ${
                          isDragging ? 'opacity-90' : 'opacity-30'
                        }`}
                      >
                        <div className="absolute inset-y-0 left-1/3 w-px bg-white/40" />
                        <div className="absolute inset-y-0 left-2/3 w-px bg-white/40" />
                        <div className="absolute inset-x-0 top-1/3 h-px bg-white/40" />
                        <div className="absolute inset-x-0 top-2/3 h-px bg-white/40" />
                      </div>

                      {/* Crisp rectangular corner limits */}
                      <span
                        aria-hidden="true"
                        className="absolute top-2 left-2 w-4 h-4 border-t-2 border-l-2 border-white/90 rounded-tl-sm pointer-events-none"
                      />
                      <span
                        aria-hidden="true"
                        className="absolute top-2 right-2 w-4 h-4 border-t-2 border-r-2 border-white/90 rounded-tr-sm pointer-events-none"
                      />
                      <span
                        aria-hidden="true"
                        className="absolute bottom-2 left-2 w-4 h-4 border-b-2 border-l-2 border-white/90 rounded-bl-sm pointer-events-none"
                      />
                      <span
                        aria-hidden="true"
                        className="absolute bottom-2 right-2 w-4 h-4 border-b-2 border-r-2 border-white/90 rounded-br-sm pointer-events-none"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#A1A1AA]">
                      <span className="inline-flex items-center gap-1.5">
                        <Move className="w-3.5 h-3.5 text-emerald-400" />
                        Arraste a imagem livremente ou use a roda do mouse para dar zoom (preenchimento total de ponta a ponta)
                      </span>
                      <span className="font-mono-tabular text-[#D4D4D8]">
                        Zoom {Math.round(transform.zoom * 100)}% · Posição{' '}
                        {Math.round(editorLayout?.clampedOffsetX ?? 0)}%,{' '}
                        {Math.round(editorLayout?.clampedOffsetY ?? 0)}%
                      </span>
                    </div>
                  </div>
                )}

                {/* Interactive Adjustment Controls Panel */}
                <div className="rounded-xl border border-white/[0.09] bg-[#070609] p-3.5 sm:p-4 space-y-3.5">
                  {/* Row 1: Full-Bleed Guarantee + Centralizar + Precision Nudge */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-[#A1A1AA]">
                        Enquadramento:
                      </span>
                      <span className="min-h-[30px] px-2.5 rounded-lg border border-emerald-400/50 bg-emerald-600/20 text-[11px] font-semibold text-emerald-200 inline-flex items-center">
                        Preenchimento total (100% sem faixas)
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {/* Precision 4-way nudge buttons */}
                      <div
                        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.1] bg-[#121016] p-0.5"
                        role="group"
                        aria-label="Mover imagem com precisão"
                      >
                        <button
                          type="button"
                          disabled={!canMoveX}
                          onClick={() => handleNudge(-4, 0)}
                          aria-label="Mover para esquerda"
                          title="Mover para esquerda"
                          className="w-7 h-7 rounded-md hover:bg-white/[0.1] text-[#E4E4E7] inline-flex items-center justify-center cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={!canMoveY}
                          onClick={() => handleNudge(0, -4)}
                          aria-label="Mover para cima"
                          title="Mover para cima"
                          className="w-7 h-7 rounded-md hover:bg-white/[0.1] text-[#E4E4E7] inline-flex items-center justify-center cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={!canMoveY}
                          onClick={() => handleNudge(0, 4)}
                          aria-label="Mover para baixo"
                          title="Mover para baixo"
                          className="w-7 h-7 rounded-md hover:bg-white/[0.1] text-[#E4E4E7] inline-flex items-center justify-center cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={!canMoveX}
                          onClick={() => handleNudge(4, 0)}
                          aria-label="Mover para direita"
                          title="Mover para direita"
                          className="w-7 h-7 rounded-md hover:bg-white/[0.1] text-[#E4E4E7] inline-flex items-center justify-center cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                        >
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={handleCenter}
                        className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-xs font-medium text-[#E4E4E7] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Crosshair className="w-3.5 h-3.5 text-emerald-400" />
                        Centralizar
                      </button>
                    </div>
                  </div>

                  {/* Row 2: Zoom Slider */}
                  <div className="flex items-center gap-2.5 pt-1 border-t border-white/[0.06]">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-[#A1A1AA] w-12 shrink-0">
                      Zoom
                    </span>
                    <button
                      type="button"
                      onClick={() => handleZoomChange(transform.zoom - 0.1)}
                      aria-label="Afastar zoom"
                      className="w-8 h-8 rounded-lg border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-white inline-flex items-center justify-center cursor-pointer shrink-0"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <input
                      type="range"
                      min={MIN_ZOOM}
                      max={MAX_ZOOM}
                      step={0.02}
                      value={transform.zoom}
                      aria-label="Controle de zoom da foto de capa"
                      onChange={(e) => handleZoomChange(Number(e.target.value))}
                      className="flex-1 accent-emerald-500 cursor-pointer"
                    />
                    <button
                      type="button"
                      onClick={() => handleZoomChange(transform.zoom + 0.1)}
                      aria-label="Aproximar zoom"
                      className="w-8 h-8 rounded-lg border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-white inline-flex items-center justify-center cursor-pointer shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                    <span className="text-xs font-mono-tabular text-emerald-300 w-14 text-right shrink-0">
                      {transform.zoom.toFixed(2)}x
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {error && <p className="text-xs text-[#FCA5A5]">{error}</p>}

        {/* Footer Actions: Remover banner | Cancelar | Restaurar ajuste | Salvar capa */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2.5 border-t border-white/[0.08]">
          <div>
            {currentBannerUrl && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onRemoveBanner()}
                className="min-h-[38px] px-3.5 rounded-xl border border-red-500/35 bg-red-950/35 hover:bg-red-950/60 text-xs font-semibold text-[#FCA5A5] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Remover banner
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {mode === 'upload' && activePhotoSrc && (
              <button
                type="button"
                disabled={busy}
                onClick={handleRestoreDefaults}
                className="min-h-[40px] px-3.5 rounded-xl border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-xs font-semibold text-[#E4E4E7] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Restaurar ajuste
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="min-h-[40px] px-4 rounded-xl border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-xs font-semibold text-[#E4E4E7] cursor-pointer disabled:opacity-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={busy || (mode === 'upload' && !naturalSize)}
              onClick={() => void handleSave()}
              className="bs-fx-btn min-h-[40px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5" />
              {busy ? 'Salvando capa...' : 'Salvar capa'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
