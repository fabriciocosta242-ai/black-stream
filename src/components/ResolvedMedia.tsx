import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { buildMediaVariantUrl, type MediaVariantRole } from '../lib/image4k';
import {
  computeCoverImageLayout,
  DEFAULT_BANNER_TRANSFORM,
  getBannerSurfaceStyle,
  isBannerPhotoUrl,
  sanitizeBannerTransform,
} from '../lib/profilePresets';
import {
  isSupabaseMediaRef,
  useResolvedMediaUrl,
} from '../lib/supabaseStorage';
import type { ProfileBannerTransform } from '../shared/types';

interface ResolvedMediaImgProps {
  rawUrl: string | null | undefined;
  variant?: MediaVariantRole;
  fullSizeSrcSet?: boolean;
  sizes?: string;
  alt: string;
  className?: string;
  style?: CSSProperties;
  draggable?: boolean;
  decoding?: 'async' | 'auto' | 'sync';
  referrerPolicy?: React.HTMLAttributeReferrerPolicy;
  fallback?: ReactNode;
}

export function ResolvedMediaImg({
  rawUrl,
  variant = 'full',
  fullSizeSrcSet = false,
  sizes,
  alt,
  className,
  style,
  draggable,
  decoding = 'async',
  referrerPolicy = 'no-referrer',
  fallback = null,
}: ResolvedMediaImgProps) {
  const isSb = isSupabaseMediaRef(rawUrl);
  const resolved = useResolvedMediaUrl(rawUrl, variant);
  const resolvedFull = useResolvedMediaUrl(
    fullSizeSrcSet ? rawUrl : null,
    'full',
  );

  if (!rawUrl || !resolved) {
    return <>{fallback}</>;
  }

  let srcSet: string | undefined;
  if (fullSizeSrcSet) {
    if (!isSb) {
      srcSet = `${buildMediaVariantUrl(rawUrl, variant)} 512w, ${rawUrl} 2160w`;
    } else if (resolvedFull && resolvedFull !== resolved) {
      srcSet = `${resolved} 512w, ${resolvedFull} 2160w`;
    }
  }

  return (
    <img
      src={resolved}
      srcSet={srcSet}
      sizes={srcSet ? sizes : undefined}
      alt={alt}
      className={className}
      style={style}
      draggable={draggable}
      decoding={decoding}
      referrerPolicy={referrerPolicy}
    />
  );
}

interface ResolvedBannerDivProps {
  rawUrl: string | null | undefined;
  fallbackAccent: string;
  bannerTransform?: ProfileBannerTransform | null;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

export function ResolvedBannerDiv({
  rawUrl,
  fallbackAccent,
  bannerTransform,
  className,
  style,
  children,
}: ResolvedBannerDivProps) {
  const isSb = isSupabaseMediaRef(rawUrl);
  const resolved = useResolvedMediaUrl(isSb ? rawUrl : null, 'full');
  const effectiveUrl = isSb ? resolved : rawUrl;
  const photoUrl = isBannerPhotoUrl(effectiveUrl) ? effectiveUrl : null;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [frameSize, setFrameSize] = useState<{ w: number; h: number } | null>(
    null,
  );
  const [naturalSize, setNaturalSize] = useState<{
    w: number;
    h: number;
  } | null>(null);

  useEffect(() => {
    const el = imgRef.current;
    if (
      photoUrl &&
      el &&
      el.complete &&
      el.naturalWidth > 0 &&
      el.naturalHeight > 0
    ) {
      setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
    } else {
      setNaturalSize(null);
    }
  }, [photoUrl]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node || !photoUrl) return;

    const measure = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setFrameSize((prev) =>
          prev &&
          Math.abs(prev.w - rect.width) < 0.5 &&
          Math.abs(prev.h - rect.height) < 0.5
            ? prev
            : { w: rect.width, h: rect.height },
        );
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
  }, [photoUrl]);

  const safeTransform = sanitizeBannerTransform(
    bannerTransform,
    DEFAULT_BANNER_TRANSFORM,
  );

  const layout =
    photoUrl && frameSize && naturalSize
      ? computeCoverImageLayout({
          frameWidth: frameSize.w,
          frameHeight: frameSize.h,
          naturalWidth: naturalSize.w,
          naturalHeight: naturalSize.h,
          transform: safeTransform,
        })
      : null;

  const surfaceStyle: CSSProperties =
    isSb && !resolved
      ? { backgroundColor: '#090A0D' }
      : photoUrl
        ? { backgroundColor: '#07080B' }
        : getBannerSurfaceStyle(effectiveUrl, fallbackAccent);

  const containerClassName = photoUrl
    ? `${className ?? ''} overflow-hidden`.trim()
    : className;

  return (
    <div
      ref={containerRef}
      style={{ ...surfaceStyle, ...style }}
      className={containerClassName}
      data-banner-mode={photoUrl ? 'interactive-cover' : 'surface'}
      data-banner-fit={photoUrl ? 'cover' : undefined}
    >
      {photoUrl && (
        <img
          ref={imgRef}
          src={photoUrl}
          alt="Foto de capa do perfil"
          draggable={false}
          decoding="async"
          referrerPolicy="no-referrer"
          data-banner-layer="cover-image"
          onLoad={(e) => {
            const el = e.currentTarget;
            if (el.naturalWidth > 0 && el.naturalHeight > 0) {
              setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight });
            }
          }}
          style={layout ? layout.style : undefined}
          className={
            layout
              ? 'pointer-events-none select-none'
              : 'absolute inset-0 w-full h-full object-cover object-center pointer-events-none select-none'
          }
        />
      )}
      {children}
    </div>
  );
}

