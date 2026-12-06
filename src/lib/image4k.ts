import { resolveApiUrl } from './apiBase';

export const MAX_4K_WIDTH = 3840;
export const MAX_4K_HEIGHT = 2160;
export const MAX_4K_FILE_BYTES = 20 * 1024 * 1024; // 20 MB raw upload ceiling

export const ACCEPTED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/avif',
]);

export type MediaAssetKind = 'avatar' | 'banner' | 'background';
export type MediaVariantRole = 'full' | 'medium' | 'thumb' | 'original';

export interface TargetImageDimensions {
  width: number;
  height: number;
  upscaled: false;
  downscaled: boolean;
}

/**
 * Computes proportional target dimensions bounded by maxWidth x maxHeight.
 * Never upscales images that are already smaller than the target ceiling.
 */
export function computeTargetDimensions(
  srcWidth: number,
  srcHeight: number,
  maxWidth = MAX_4K_WIDTH,
  maxHeight = MAX_4K_HEIGHT,
): TargetImageDimensions {
  const safeW = Math.max(1, Math.round(srcWidth));
  const safeH = Math.max(1, Math.round(srcHeight));
  const scale = Math.min(1, maxWidth / safeW, maxHeight / safeH);
  const downscaled = scale < 1;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
    upscaled: false,
    downscaled,
  };
}

/**
 * Computes exact aspect-preserving export dimensions for a crop region.
 * Never artificially upscales lower-resolution images into 4K.
 */
export function computeCropExportSize(params: {
  cropSrcWidth: number;
  cropSrcHeight: number;
  targetAspectRatio: number;
  maxExportWidth: number;
  maxExportHeight: number;
}): { width: number; height: number } {
  const safeSrcW = Math.max(1, params.cropSrcWidth);
  const safeSrcH = Math.max(1, params.cropSrcHeight);
  const ratio = Math.max(0.05, params.targetAspectRatio);

  // Never exceed the actual pixels available inside the cropped source rectangle
  let width = Math.min(params.maxExportWidth, safeSrcW);
  let height = width / ratio;

  if (height > params.maxExportHeight || height > safeSrcH) {
    height = Math.min(params.maxExportHeight, safeSrcH);
    width = height * ratio;
  }

  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  };
}

export function describeResolutionTier(width: number, height: number): string {
  const maxDim = Math.max(width, height);
  const minDim = Math.min(width, height);
  if (maxDim >= 3600 || minDim >= 2000) return '4K Ultra HD';
  if (maxDim >= 2400 || minDim >= 1350) return '2K QHD';
  if (maxDim >= 1800 || minDim >= 1000) return 'Full HD';
  if (maxDim >= 1200 || minDim >= 700) return 'HD';
  return 'Padrão';
}

export function validateImageFileFor4k(file: File): string | null {
  if (!ACCEPTED_IMAGE_MIME_TYPES.has(file.type)) {
    return 'Envie uma imagem PNG, JPG, WEBP ou AVIF.';
  }
  if (file.size <= 0) {
    return 'O arquivo de imagem selecionado está vazio.';
  }
  if (file.size > MAX_4K_FILE_BYTES) {
    return 'A imagem deve ter no máximo 20 MB.';
  }
  return null;
}

export function buildMediaVariantUrl(
  url: string | null | undefined,
  variant: MediaVariantRole,
): string {
  if (!url) return '';
  if (url.startsWith('sb://blackstream-media/')) {
    if (variant === 'full') return url;
    const suffix = variant === 'medium' ? '_m' : variant === 'thumb' ? '_t' : '_orig';
    return url.replace(/(\.[a-zA-Z0-9]+)$/, `${suffix}$1`);
  }
  if (!url.startsWith('/api/media/')) return url;
  const resolved = resolveApiUrl(url);
  if (variant === 'full') return resolved;
  const sep = resolved.includes('?') ? '&' : '?';
  return `${resolved}${sep}w=${variant}`;
}

function canvasToBlobAsync(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

async function encodeCanvasModern(
  canvas: HTMLCanvasElement,
  preferLossless: boolean,
): Promise<Blob> {
  if (preferLossless) {
    const pngBlob = await canvasToBlobAsync(canvas, 'image/png');
    if (pngBlob && pngBlob.size <= 12 * 1024 * 1024) {
      return pngBlob;
    }
  }

  const webpBlob = await canvasToBlobAsync(canvas, 'image/webp', 0.95);
  if (webpBlob && webpBlob.type === 'image/webp') {
    return webpBlob;
  }

  const jpegBlob = await canvasToBlobAsync(canvas, 'image/jpeg', 0.94);
  if (jpegBlob) return jpegBlob;

  const fallbackPng = await canvasToBlobAsync(canvas, 'image/png');
  if (!fallbackPng) {
    throw new Error('Falha ao codificar a imagem no navegador.');
  }
  return fallbackPng;
}

async function renderScaledCanvasBlob(
  sourceCanvas: HTMLCanvasElement,
  targetW: number,
  targetH: number,
  preferLossless: boolean,
): Promise<Blob> {
  const scaled = document.createElement('canvas');
  scaled.width = targetW;
  scaled.height = targetH;
  const ctx = scaled.getContext('2d');
  if (!ctx) {
    throw new Error('Não foi possível criar contexto de redimensionamento.');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, 0, 0, targetW, targetH);
  return encodeCanvasModern(scaled, preferLossless);
}

export interface Prepared4kMediaBundle {
  originalBlob: Blob;
  fullBlob: Blob;
  mediumBlob: Blob | null;
  thumbBlob: Blob | null;
  exportWidth: number;
  exportHeight: number;
  naturalWidth: number;
  naturalHeight: number;
  preservedOriginalBytes: boolean;
}

export async function prepare4kMediaBundle(params: {
  kind: MediaAssetKind;
  sourceFile: File | Blob | null;
  imgElement: HTMLImageElement;
  naturalWidth: number;
  naturalHeight: number;
  cropSrcX: number;
  cropSrcY: number;
  cropSrcW: number;
  cropSrcH: number;
  targetAspectRatio: number;
  isUncroppedFullFrame: boolean;
}): Promise<Prepared4kMediaBundle> {
  const {
    kind,
    sourceFile,
    imgElement,
    naturalWidth,
    naturalHeight,
    cropSrcX,
    cropSrcY,
    cropSrcW,
    cropSrcH,
    targetAspectRatio,
    isUncroppedFullFrame,
  } = params;

  const maxExportWidth =
    kind === 'avatar' ? 2160 : MAX_4K_WIDTH;
  const maxExportHeight =
    kind === 'avatar'
      ? 2160
      : kind === 'banner'
        ? isUncroppedFullFrame
          ? MAX_4K_HEIGHT
          : 1200
        : MAX_4K_HEIGHT;

  const mediumCeiling = kind === 'avatar' ? 512 : 1920;
  const thumbCeiling = kind === 'avatar' ? 160 : 640;

  const { width: exportWidth, height: exportHeight } = computeCropExportSize({
    cropSrcWidth: cropSrcW,
    cropSrcHeight: cropSrcH,
    targetAspectRatio,
    maxExportWidth,
    maxExportHeight,
  });

  const preferLossless = sourceFile?.type === 'image/png';

  // Build cropped high-resolution canvas (never upscales)
  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = exportWidth;
  cropCanvas.height = exportHeight;
  const cropCtx = cropCanvas.getContext('2d');
  if (!cropCtx) {
    throw new Error('Não foi possível inicializar o recorte da imagem.');
  }
  cropCtx.imageSmoothingEnabled = true;
  cropCtx.imageSmoothingQuality = 'high';
  cropCtx.drawImage(
    imgElement,
    cropSrcX,
    cropSrcY,
    cropSrcW,
    cropSrcH,
    0,
    0,
    exportWidth,
    exportHeight,
  );

  // Preserve exact original bytes when <= 4K and <= 20MB
  let originalBlob: Blob;
  let preservedOriginalBytes = false;
  if (
    sourceFile &&
    naturalWidth <= MAX_4K_WIDTH &&
    naturalHeight <= MAX_4K_HEIGHT &&
    sourceFile.size <= MAX_4K_FILE_BYTES &&
    ACCEPTED_IMAGE_MIME_TYPES.has(sourceFile.type)
  ) {
    originalBlob = sourceFile;
    preservedOriginalBytes = true;
  } else {
    const clampedOrig = computeTargetDimensions(
      naturalWidth,
      naturalHeight,
      MAX_4K_WIDTH,
      MAX_4K_HEIGHT,
    );
    const origCanvas = document.createElement('canvas');
    origCanvas.width = clampedOrig.width;
    origCanvas.height = clampedOrig.height;
    const origCtx = origCanvas.getContext('2d');
    if (!origCtx) {
      throw new Error('Não foi possível processar o arquivo original.');
    }
    origCtx.imageSmoothingEnabled = true;
    origCtx.imageSmoothingQuality = 'high';
    origCtx.drawImage(imgElement, 0, 0, clampedOrig.width, clampedOrig.height);
    originalBlob = await encodeCanvasModern(origCanvas, preferLossless);
  }

  // If user didn't crop or zoom and natural dimensions already fit target, reuse original bytes directly (zero recompression)
  let fullBlob: Blob;
  if (
    isUncroppedFullFrame &&
    preservedOriginalBytes &&
    naturalWidth <= maxExportWidth &&
    naturalHeight <= maxExportHeight
  ) {
    fullBlob = originalBlob;
  } else {
    fullBlob = await encodeCanvasModern(cropCanvas, preferLossless);
  }

  let mediumBlob: Blob | null = null;
  if (exportWidth > mediumCeiling) {
    const medDims = computeTargetDimensions(
      exportWidth,
      exportHeight,
      mediumCeiling,
      mediumCeiling,
    );
    mediumBlob = await renderScaledCanvasBlob(
      cropCanvas,
      medDims.width,
      medDims.height,
      false,
    );
  }

  let thumbBlob: Blob | null = null;
  if (exportWidth > thumbCeiling) {
    const thumbDims = computeTargetDimensions(
      exportWidth,
      exportHeight,
      thumbCeiling,
      thumbCeiling,
    );
    thumbBlob = await renderScaledCanvasBlob(
      cropCanvas,
      thumbDims.width,
      thumbDims.height,
      false,
    );
  }

  return {
    originalBlob,
    fullBlob,
    mediumBlob,
    thumbBlob,
    exportWidth,
    exportHeight,
    naturalWidth,
    naturalHeight,
    preservedOriginalBytes,
  };
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Falha ao ler imagem processada.'));
      }
    };
    reader.onerror = () => reject(new Error('Falha ao converter imagem.'));
    reader.readAsDataURL(blob);
  });
}
