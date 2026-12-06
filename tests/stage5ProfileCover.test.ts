import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  buildProfileBannerOverlayStyle,
  computeCoverImageLayout,
  DEFAULT_BANNER_TRANSFORM,
  getBannerSurfaceStyle,
  MAX_BANNER_ZOOM,
  MIN_BANNER_ZOOM,
  migrateProfileCustomization,
  sanitizeBannerTransform,
} from '../src/lib/profilePresets';
import type { ProfileBannerAppearance } from '../src/shared/types';

describe('Etapa 5 — Preenchimento 100% da capa de perfil (todos os 4 cantos, zero faixa preta)', () => {
  it('garante cobertura total (100% largura e altura + 4 cantos cobertos) sem deformação em 10 proporções e 4 viewports', () => {
    const viewports = [
      { label: 'Desktop full hero card', w: 944, h: 356 },
      { label: 'Tablet hero card', w: 700, h: 340 },
      { label: 'Mobile hero card', w: 358, h: 360 },
      { label: 'Friend profile modal', w: 512, h: 128 },
    ];

    const images = [
      { label: 'Vertical 9:16', w: 1080, h: 1920 },
      { label: 'Portrait 2:3', w: 1200, h: 1800 },
      { label: 'Portrait 3:4', w: 1500, h: 2000 },
      { label: 'Square 1:1', w: 1600, h: 1600 },
      { label: 'Classic 4:3', w: 1600, h: 1200 },
      { label: 'HD 16:9', w: 1920, h: 1080 },
      { label: '4K 16:9', w: 3840, h: 2160 },
      { label: 'Cinema 21:9', w: 2560, h: 1080 },
      { label: 'Ultrawide 32:9', w: 3840, h: 1080 },
      { label: 'Small 320x240', w: 320, h: 240 },
    ];

    const zooms = [0.5, 1.0, 1.45, 2.3, 3.5];
    const offsets = [
      { x: 0, y: 0 },
      { x: -50, y: -50 },
      { x: 50, y: 50 },
      { x: -35, y: 42 },
      { x: 999, y: -999 },
    ];

    for (const vp of viewports) {
      for (const img of images) {
        const origRatio = img.w / img.h;
        for (const zoom of zooms) {
          for (const off of offsets) {
            const layout = computeCoverImageLayout({
              frameWidth: vp.w,
              frameHeight: vp.h,
              naturalWidth: img.w,
              naturalHeight: img.h,
              transform: {
                offsetX: off.x,
                offsetY: off.y,
                zoom,
                fitMode: 'cover',
              },
            });

            // 1. Exact original aspect ratio preserved (zero stretching)
            const renderedRatio = layout.renderedWidth / layout.renderedHeight;
            assert.ok(
              Math.abs(origRatio - renderedRatio) < 0.005,
              `Aspect mismatch for ${img.label} on ${vp.label} @ ${zoom}x`,
            );

            // 2. Must cover >= 100% of width and height
            assert.ok(
              layout.renderedWidth >= vp.w - 0.01 &&
                layout.renderedHeight >= vp.h - 0.01,
              `Image smaller than frame for ${img.label} on ${vp.label} @ ${zoom}x`,
            );

            // 3. Exact four-corner bounding box verification:
            // left <= 0, right >= vp.w, top <= 0, bottom >= vp.h
            const leftEdge =
              vp.w / 2 -
              layout.renderedWidth / 2 +
              (layout.clampedOffsetX / 100) * layout.renderedWidth;
            const rightEdge = leftEdge + layout.renderedWidth;
            const topEdge =
              vp.h / 2 -
              layout.renderedHeight / 2 +
              (layout.clampedOffsetY / 100) * layout.renderedHeight;
            const bottomEdge = topEdge + layout.renderedHeight;

            assert.ok(
              leftEdge <= 0.15 &&
                rightEdge >= vp.w - 0.15 &&
                topEdge <= 0.15 &&
                bottomEdge >= vp.h - 0.15,
              `Exposed corner gap detected for ${img.label} on ${vp.label} @ ${zoom}x (off=${off.x},${off.y}): ` +
                `left=${leftEdge.toFixed(2)}, right=${rightEdge.toFixed(2)}/${vp.w}, top=${topEdge.toFixed(2)}, bottom=${bottomEdge.toFixed(2)}/${vp.h}`,
            );
          }
        }
      }
    }
  });

  it('normaliza automaticamente registros legados do Supabase (fitMode: contain / zoom < 1) para preenchimento total', () => {
    assert.equal(MIN_BANNER_ZOOM, 1);
    assert.equal(MAX_BANNER_ZOOM, 3.5);
    assert.deepEqual(DEFAULT_BANNER_TRANSFORM, {
      offsetX: 0,
      offsetY: 0,
      zoom: 1,
      fitMode: 'cover',
    });

    const healed = sanitizeBannerTransform({
      offsetX: -18.5,
      offsetY: 14.25,
      zoom: 0.55,
      fitMode: 'contain',
    });
    assert.deepEqual(healed, {
      offsetX: -18.5,
      offsetY: 14.25,
      zoom: 1,
      fitMode: 'cover',
    });

    const migratedCustom = migrateProfileCustomization({
      accentColor: '#22C55E',
      bannerTransform: {
        offsetX: 12.4,
        offsetY: -9.8,
        zoom: 0.7,
        fitMode: 'contain',
      },
    });
    assert.deepEqual(migratedCustom.bannerTransform, {
      offsetX: 12.4,
      offsetY: -9.8,
      zoom: 1,
      fitMode: 'cover',
    });

    const photoSurface = getBannerSurfaceStyle('/api/media/banner_sample.webp');
    assert.equal(photoSurface.backgroundSize, 'cover');
  });

  it('calibra o overlay da capa para nunca gerar faixa preta opaca na metade inferior', () => {
    const appearances: ProfileBannerAppearance[] = [
      'sharp',
      'vignette',
      'ambient-glow',
      'luminous-frame',
      'soft-blur',
    ];
    for (const app of appearances) {
      for (const opacity of [0, 35, 80]) {
        const style = buildProfileBannerOverlayStyle(app, opacity, '#22C55E');
        assert.equal(typeof style.background, 'string');
        const alphas = Array.from(
          String(style.background).matchAll(/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/g),
        ).map((m) => Number(m[1]));
        assert.ok(alphas.length > 0);
        for (const alpha of alphas) {
          assert.ok(
            alpha <= 0.65,
            `Overlay ${app} @ ${opacity}% exceeded safe readability alpha ceiling: ${alpha}`,
          );
        }
      }
    }
  });
});

describe('Etapa 5 — Arquitetura full-card do perfil, editor sem reset espontâneo e persistência', () => {
  it('verifica AccountView, BannerEditorModal e ResolvedMedia quanto ao preenchimento integral e preservação de recursos', () => {
    const accountView = fs.readFileSync(
      path.join(process.cwd(), 'src/views/AccountView.tsx'),
      'utf8',
    );
    const editorModal = fs.readFileSync(
      path.join(process.cwd(), 'src/components/BannerEditorModal.tsx'),
      'utf8',
    );
    const resolvedMedia = fs.readFileSync(
      path.join(process.cwd(), 'src/components/ResolvedMedia.tsx'),
      'utf8',
    );

    // 1. AccountView renders the cover across 100% of the Profile Hero Card (all 4 corners)
    assert.ok(
      accountView.includes('data-profile-cover-container="full-card"') &&
        accountView.includes('absolute inset-0 z-0 rounded-[inherit] overflow-hidden pointer-events-none'),
      'AccountView must mount the cover background across 100% of the hero card rectangle',
    );
    // Preserves dropdown overflow-visible and avatar/camera controls
    assert.ok(accountView.includes('overflow-visible'));
    assert.ok(accountView.includes('Alterar foto de perfil'));
    assert.ok(accountView.includes('PresenceStatusSelector'));
    // Saving profile appearance must preserve bannerTransform
    assert.ok(
      accountView.includes('user?.profileCustomization?.bannerTransform'),
      'AccountView appearance save must preserve persisted bannerTransform',
    );

    // 2. BannerEditorModal protects active edits against parent re-renders and offers all required controls
    assert.ok(
      editorModal.includes('wasOpenRef'),
      'BannerEditorModal must guard initialization with wasOpenRef to prevent mid-edit resets',
    );
    assert.ok(
      editorModal.includes("aspectRatio: '16 / 6'") &&
        editorModal.includes('data-banner-preview-mode="full-card"'),
      'BannerEditorModal must align editor canvas and preview 1:1 with the full-card hero layout',
    );
    for (const control of [
      'Centralizar',
      'Restaurar ajuste',
      'Visualizar',
      'Cancelar',
      'Salvar capa',
      'onPointerDown',
      'handleWheelZoom',
    ]) {
      assert.ok(editorModal.includes(control), `Missing control: ${control}`);
    }

    // 3. ResolvedMedia never falls back to object-contain
    assert.equal(resolvedMedia.includes('object-contain'), false);
    assert.ok(resolvedMedia.includes('object-cover object-center'));
  });
});
