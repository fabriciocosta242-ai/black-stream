import { useEffect, useRef, useState } from 'react';
import { Check, Minus, Move, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import {
  blobToDataUrl,
  computeCropExportSize,
  describeResolutionTier,
  MAX_4K_HEIGHT,
  MAX_4K_WIDTH,
  prepare4kMediaBundle,
  type MediaAssetKind,
  type Prepared4kMediaBundle,
} from '../lib/image4k';

interface ImageCropModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  imageSrc: string | null;
  sourceFile?: File | null;
  aspect: 'square' | 'banner' | 'background';
  circularMask?: boolean;
  canRemove?: boolean;
  saving?: boolean;
  onCancel: () => void;
  onRemove?: () => void;
  onSave?: (croppedDataUrl: string) => void;
  onSaveBundle?: (bundle: Prepared4kMediaBundle) => Promise<void> | void;
}

export function ImageCropModal({
  open,
  title,
  subtitle,
  imageSrc,
  sourceFile = null,
  aspect,
  circularMask = false,
  canRemove = false,
  saving = false,
  onCancel,
  onRemove,
  onSave,
  onSaveBundle,
}: ImageCropModalProps) {
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(
    null,
  );
  const [backgroundAspectMode, setBackgroundAspectMode] = useState<
    'widescreen' | 'original'
  >('widescreen');
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    setNaturalSize(null);
    setBackgroundAspectMode('widescreen');
    setProcessing(false);
    setError(null);
  }, [imageSrc, open]);

  if (!open || !imageSrc) return null;

  const targetAspectRatio =
    aspect === 'banner'
      ? 16 / 5
      : aspect === 'square'
        ? 1
        : backgroundAspectMode === 'original' && naturalSize
          ? Math.max(0.5, Math.min(2.5, naturalSize.w / naturalSize.h))
          : 16 / 9;

  const frameWidth = aspect === 'square' ? 280 : 540;
  const frameHeight = Math.max(
    140,
    Math.round(frameWidth / targetAspectRatio),
  );

  // Base cover scale preserving natural aspect ratio (never stretches/distorts)
  const baseScale = naturalSize
    ? Math.max(frameWidth / naturalSize.w, frameHeight / naturalSize.h)
    : 1;
  const displayScale = baseScale * zoom;
  const renderedW = naturalSize ? naturalSize.w * displayScale : frameWidth;
  const renderedH = naturalSize ? naturalSize.h * displayScale : frameHeight;

  const imgLeftInFrame = (frameWidth - renderedW) / 2 + offset.x;
  const imgTopInFrame = (frameHeight - renderedH) / 2 + offset.y;
  const cropSrcX = naturalSize
    ? Math.max(0, -imgLeftInFrame / displayScale)
    : 0;
  const cropSrcY = naturalSize
    ? Math.max(0, -imgTopInFrame / displayScale)
    : 0;
  const cropSrcW = naturalSize
    ? Math.max(1, Math.min(naturalSize.w - cropSrcX, frameWidth / displayScale))
    : 1;
  const cropSrcH = naturalSize
    ? Math.max(1, Math.min(naturalSize.h - cropSrcY, frameHeight / displayScale))
    : 1;

  const maxExportWidth = aspect === 'square' ? 2160 : MAX_4K_WIDTH;
  const maxExportHeight =
    aspect === 'square'
      ? 2160
      : aspect === 'banner'
        ? 1200
        : MAX_4K_HEIGHT;

  const projectedExport = naturalSize
    ? computeCropExportSize({
        cropSrcWidth: cropSrcW,
        cropSrcHeight: cropSrcH,
        targetAspectRatio,
        maxExportWidth,
        maxExportHeight,
      })
    : null;

  function clampOffset(x: number, y: number, w: number, h: number) {
    const maxX = Math.max(0, (w - frameWidth) / 2);
    const maxY = Math.max(0, (h - frameHeight) / 2);
    return {
      x: Math.min(maxX, Math.max(-maxX, x)),
      y: Math.min(maxY, Math.max(-maxY, y)),
    };
  }

  function handleZoomChange(nextZoom: number) {
    const clampedZ = Math.min(3, Math.max(1, Number(nextZoom.toFixed(2))));
    setZoom(clampedZ);
    if (naturalSize) {
      const nextScale = baseScale * clampedZ;
      setOffset((prev) =>
        clampOffset(
          prev.x,
          prev.y,
          naturalSize.w * nextScale,
          naturalSize.h * nextScale,
        ),
      );
    }
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: offset.x,
      origY: offset.y,
    };
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    setOffset(
      clampOffset(
        dragRef.current.origX + dx,
        dragRef.current.origY + dy,
        renderedW,
        renderedH,
      ),
    );
  }

  function handlePointerUp() {
    dragRef.current = null;
  }

  async function handleConfirmCrop() {
    const img = imgRef.current;
    if (!img || !naturalSize) {
      setError('Aguarde o carregamento da imagem.');
      return;
    }

    setError(null);
    setProcessing(true);

    try {
      const kind: MediaAssetKind =
        aspect === 'square'
          ? 'avatar'
          : aspect === 'banner'
            ? 'banner'
            : 'background';

      const isUncroppedFullFrame =
        zoom <= 1.01 &&
        Math.abs(offset.x) < 2 &&
        Math.abs(offset.y) < 2 &&
        Math.abs(cropSrcW - naturalSize.w) < 4 &&
        Math.abs(cropSrcH - naturalSize.h) < 4;

      const bundle = await prepare4kMediaBundle({
        kind,
        sourceFile,
        imgElement: img,
        naturalWidth: naturalSize.w,
        naturalHeight: naturalSize.h,
        cropSrcX,
        cropSrcY,
        cropSrcW,
        cropSrcH,
        targetAspectRatio,
        isUncroppedFullFrame,
      });

      if (onSaveBundle) {
        await onSaveBundle(bundle);
      } else if (onSave) {
        const dataUrl = await blobToDataUrl(bundle.fullBlob);
        onSave(dataUrl);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível preparar a imagem.',
      );
    } finally {
      setProcessing(false);
    }
  }

  const busy = saving || processing;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="bs-fx-dialog bs-fx-border w-full max-w-2xl rounded-2xl border border-white/[0.14] bg-[#0D0B10] p-5 sm:p-6 space-y-4 shadow-2xl my-auto max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.08] pb-3.5">
          <div>
            <h2 className="font-display text-lg font-bold text-white">{title}</h2>
            {subtitle && (
              <p className="text-xs text-[#A1A1AA] mt-0.5">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Fechar editor"
            className="w-8 h-8 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.1] text-[#D4D4D8] inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Resolution Info + Aspect Mode for Background */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          {naturalSize ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2.5 py-1 rounded-lg border border-emerald-500/30 bg-emerald-950/35 text-emerald-200 font-mono-tabular">
                Original: {naturalSize.w}×{naturalSize.h} ·{' '}
                {describeResolutionTier(naturalSize.w, naturalSize.h)}
              </span>
              {projectedExport && (
                <span className="px-2.5 py-1 rounded-lg border border-white/[0.1] bg-[#070609] text-[#D4D4D8] font-mono-tabular">
                  Exportação: {projectedExport.width}×{projectedExport.height} (sem distorção)
                </span>
              )}
            </div>
          ) : (
            <span className="text-[#A1A1AA]">Carregando dimensões originais...</span>
          )}

          {aspect === 'background' && (
            <div className="inline-flex rounded-lg border border-white/[0.1] p-0.5 bg-[#070609]">
              <button
                type="button"
                onClick={() => {
                  setBackgroundAspectMode('widescreen');
                  setZoom(1);
                  setOffset({ x: 0, y: 0 });
                }}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer ${
                  backgroundAspectMode === 'widescreen'
                    ? 'bg-purple-600 text-white'
                    : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                Tela 16:9
              </button>
              <button
                type="button"
                onClick={() => {
                  setBackgroundAspectMode('original');
                  setZoom(1);
                  setOffset({ x: 0, y: 0 });
                }}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer ${
                  backgroundAspectMode === 'original'
                    ? 'bg-purple-600 text-white'
                    : 'text-[#A1A1AA] hover:text-white'
                }`}
              >
                Proporção original
              </button>
            </div>
          )}
        </div>

        {/* Interactive Crop Stage */}
        <div className="flex flex-col items-center gap-3">
          <div
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            style={{
              width: '100%',
              maxWidth: `${frameWidth}px`,
              aspectRatio: `${frameWidth} / ${frameHeight}`,
            }}
            className={`relative overflow-hidden border-2 border-emerald-400/70 bg-[#050507] select-none touch-none cursor-grab active:cursor-grabbing shadow-inner ${
              circularMask ? 'rounded-full' : 'rounded-xl'
            }`}
          >
            <img
              ref={imgRef}
              src={imageSrc}
              alt="Pré-visualização para recorte"
              draggable={false}
              onLoad={(e) => {
                const el = e.currentTarget;
                setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
              }}
              onError={() =>
                setError(
                  'Não foi possível abrir esta imagem. Tente PNG, JPG, WEBP ou AVIF.',
                )
              }
              style={{
                width: `${renderedW}px`,
                height: `${renderedH}px`,
                maxWidth: 'none',
                maxHeight: 'none',
                left: `calc(50% + ${offset.x}px)`,
                top: `calc(50% + ${offset.y}px)`,
                transform: 'translate(-50%, -50%)',
              }}
              className="absolute pointer-events-none select-none"
            />
          </div>

          <div className="inline-flex items-center gap-2 text-[11px] text-[#A1A1AA]">
            <Move className="w-3.5 h-3.5 text-emerald-400" />
            <span>
              Arraste para enquadrar · Resolução original preservada sem esticar ou reduzir além do necessário
            </span>
          </div>
        </div>

        {/* Zoom + Reset Controls */}
        <div className="rounded-xl border border-white/[0.08] bg-[#070609] p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 flex-1 min-w-[210px]">
            <button
              type="button"
              onClick={() => handleZoomChange(zoom - 0.15)}
              aria-label="Reduzir zoom"
              className="w-8 h-8 rounded-lg border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-white inline-flex items-center justify-center cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>

            <input
              type="range"
              min={1}
              max={3}
              step={0.05}
              value={zoom}
              aria-label="Ampliação"
              onChange={(e) => handleZoomChange(Number(e.target.value))}
              className="flex-1 accent-emerald-500 cursor-pointer"
            />

            <button
              type="button"
              onClick={() => handleZoomChange(zoom + 0.15)}
              aria-label="Ampliar zoom"
              className="w-8 h-8 rounded-lg border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-white inline-flex items-center justify-center cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>

            <span className="text-xs font-mono-tabular text-emerald-300 w-12 text-right">
              {zoom.toFixed(2)}x
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setOffset({ x: 0, y: 0 });
            }}
            className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-xs text-[#E4E4E7] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Centralizar
          </button>
        </div>

        {error && <p className="text-xs text-[#FCA5A5]">{error}</p>}

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/[0.08]">
          <div>
            {canRemove && onRemove && (
              <button
                type="button"
                disabled={busy}
                onClick={onRemove}
                className="min-h-[38px] px-3.5 rounded-xl border border-red-500/35 bg-red-950/35 hover:bg-red-950/60 text-xs font-semibold text-[#FCA5A5] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Remover imagem
              </button>
            )}
          </div>

          <div className="flex items-center gap-2.5">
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
              disabled={busy || !naturalSize}
              onClick={() => void handleConfirmCrop()}
              className="bs-fx-btn min-h-[40px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5" />
              {busy ? 'Salvando em alta resolução...' : 'Salvar'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
