import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildMediaVariantUrl,
  computeCropExportSize,
  computeTargetDimensions,
  describeResolutionTier,
  MAX_4K_HEIGHT,
  MAX_4K_WIDTH,
} from '../src/lib/image4k.ts';
import {
  DEFAULT_USER_PREFERENCES,
  sanitizeBackgroundImageDataUrl,
  sanitizeUserPreferences,
} from '../src/lib/preferences.ts';
import { detectBrowserOverlayCapabilities } from '../src/lib/browserCapabilities.ts';
import { AccountStore, AccountValidationError } from '../src/server/accountStore.ts';

test('4K image dimension math preserves aspect ratio and never upscales smaller images', () => {
  // 4K 16:9 stays 3840x2160
  const native4k = computeTargetDimensions(3840, 2160, MAX_4K_WIDTH, MAX_4K_HEIGHT);
  assert.deepEqual(native4k, {
    width: 3840,
    height: 2160,
    upscaled: false,
    downscaled: false,
  });

  // 8K downscales proportionally to 4K without stretching
  const down8k = computeTargetDimensions(7680, 4320, MAX_4K_WIDTH, MAX_4K_HEIGHT);
  assert.deepEqual(down8k, {
    width: 3840,
    height: 2160,
    upscaled: false,
    downscaled: true,
  });

  // 720p is NEVER upscaled into 4K
  const smallHd = computeTargetDimensions(1280, 720, MAX_4K_WIDTH, MAX_4K_HEIGHT);
  assert.deepEqual(smallHd, {
    width: 1280,
    height: 720,
    upscaled: false,
    downscaled: false,
  });

  // Cropping an HD source into 16:9 never upscales past actual cropped pixels
  const cropHd = computeCropExportSize({
    cropSrcWidth: 960,
    cropSrcHeight: 540,
    targetAspectRatio: 16 / 9,
    maxExportWidth: MAX_4K_WIDTH,
    maxExportHeight: MAX_4K_HEIGHT,
  });
  assert.equal(cropHd.width, 960);
  assert.equal(cropHd.height, 540);

  // Cropping a 4K image at full 16:9 retains full 3840x2160
  const crop4k = computeCropExportSize({
    cropSrcWidth: 3840,
    cropSrcHeight: 2160,
    targetAspectRatio: 16 / 9,
    maxExportWidth: MAX_4K_WIDTH,
    maxExportHeight: MAX_4K_HEIGHT,
  });
  assert.equal(crop4k.width, 3840);
  assert.equal(crop4k.height, 2160);

  // Banner export keeps 3840x1200 ceiling cleanly
  const cropBanner4k = computeCropExportSize({
    cropSrcWidth: 3840,
    cropSrcHeight: 1200,
    targetAspectRatio: 16 / 5,
    maxExportWidth: 3840,
    maxExportHeight: 1200,
  });
  assert.equal(cropBanner4k.width, 3840);
  assert.equal(cropBanner4k.height, 1200);

  assert.equal(describeResolutionTier(3840, 2160), '4K Ultra HD');
  assert.equal(describeResolutionTier(2560, 1440), '2K QHD');
  assert.equal(describeResolutionTier(1920, 1080), 'Full HD');
  assert.equal(describeResolutionTier(1280, 720), 'HD');
});

test('media variant URL builder and background dimming preferences stay stable', () => {
  assert.equal(
    buildMediaVariantUrl('/api/media/background_u1_abc.webp', 'full'),
    '/api/media/background_u1_abc.webp',
  );
  assert.equal(
    buildMediaVariantUrl('/api/media/background_u1_abc.webp', 'medium'),
    '/api/media/background_u1_abc.webp?w=medium',
  );
  assert.equal(
    buildMediaVariantUrl('/api/media/avatar_u1_abc.webp', 'thumb'),
    '/api/media/avatar_u1_abc.webp?w=thumb',
  );
  assert.equal(
    buildMediaVariantUrl('idb:bg-12345', 'thumb'),
    'idb:bg-12345',
  );

  // Supports server URLs, IndexedDB guest refs, and AVIF data URLs
  assert.equal(
    sanitizeBackgroundImageDataUrl('/api/media/background_u1_abc.avif'),
    '/api/media/background_u1_abc.avif',
  );
  assert.equal(
    sanitizeBackgroundImageDataUrl('idb:bg-abc123'),
    'idb:bg-abc123',
  );
  assert.equal(
    sanitizeBackgroundImageDataUrl('data:image/avif;base64,AAAA'),
    'data:image/avif;base64,AAAA',
  );

  // Dimming slider bounds (10..92) clamp cleanly without oscillating across repeated sanitizations
  for (const val of [10, 42, 78, 92]) {
    const first = sanitizeUserPreferences(
      {
        backgroundPreset: 'image',
        backgroundImageDataUrl: 'idb:bg-test1',
        backgroundOverlayOpacity: val,
      },
      DEFAULT_USER_PREFERENCES,
    );
    const second = sanitizeUserPreferences(first, first);
    assert.equal(first.backgroundOverlayOpacity, val);
    assert.equal(second.backgroundOverlayOpacity, val);
  }

  const clampedLow = sanitizeUserPreferences(
    { backgroundOverlayOpacity: 2 },
    DEFAULT_USER_PREFERENCES,
  );
  const clampedHigh = sanitizeUserPreferences(
    { backgroundOverlayOpacity: 100 },
    DEFAULT_USER_PREFERENCES,
  );
  assert.equal(clampedLow.backgroundOverlayOpacity, 10);
  assert.equal(clampedHigh.backgroundOverlayOpacity, 92);
});

test('AccountStore stores 4K binary variants, serves requested ?w= tier, rejects bad magic bytes, and cleans up siblings', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-4k-media-'));
  try {
    const store = new AccountStore({
      dataDir: tmpDir,
      sessionSecret: 'test-secret-4k',
    });

    const created = store.registerUser({
      name: 'Streamer 4K',
      email: 'streamer4k@example.com',
      password: 'Password123!',
    });

    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]);
    const validWebp = Buffer.concat([
      Buffer.from('RIFF', 'ascii'),
      Buffer.from([0x24, 0x00, 0x00, 0x00]),
      Buffer.from('WEBP', 'ascii'),
      Buffer.from([0x56, 0x50, 0x38, 0x20]),
    ]);
    const validAvif = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypavif', 'ascii'),
      Buffer.from([0x00, 0x00, 0x00, 0x00]),
    ]);

    // Upload background full + original + medium + thumb
    const fullSaved = store.saveProfileMediaBuffer(
      created.id,
      'background',
      validPng,
      'image/png',
      { role: 'full' },
    );
    assert.ok(fullSaved.url.startsWith('/api/media/background_'));
    assert.equal(fullSaved.user.preferences.backgroundPreset, 'image');
    assert.equal(fullSaved.user.preferences.backgroundImageDataUrl, fullSaved.url);

    store.saveProfileMediaBuffer(
      created.id,
      'background',
      validAvif,
      'image/avif',
      { role: 'original', baseFilename: fullSaved.baseFilename },
    );
    store.saveProfileMediaBuffer(
      created.id,
      'background',
      validWebp,
      'image/webp',
      { role: 'medium', baseFilename: fullSaved.baseFilename },
    );
    store.saveProfileMediaBuffer(
      created.id,
      'background',
      validWebp,
      'image/webp',
      { role: 'thumb', baseFilename: fullSaved.baseFilename },
    );

    const origPath = store.resolveMediaVariantPath(fullSaved.baseFilename, 'original');
    const medPath = store.resolveMediaVariantPath(fullSaved.baseFilename, 'medium');
    const thumbPath = store.resolveMediaVariantPath(fullSaved.baseFilename, 'thumb');
    const fullPath = store.resolveMediaVariantPath(fullSaved.baseFilename, null);

    assert.ok(origPath && origPath.endsWith('_orig.avif') && fs.existsSync(origPath));
    assert.ok(medPath && medPath.endsWith('_m.webp') && fs.existsSync(medPath));
    assert.ok(thumbPath && thumbPath.endsWith('_t.webp') && fs.existsSync(thumbPath));
    assert.ok(fullPath && fs.existsSync(fullPath));

    // Reject forged mime with invalid magic bytes
    assert.throws(
      () =>
        store.saveProfileMediaBuffer(
          created.id,
          'avatar',
          Buffer.from('not-an-image-at-all-123456'),
          'image/png',
          { role: 'full' },
        ),
      AccountValidationError,
    );

    // Replacing background cleans up previous full + _orig + _m + _t files
    const secondSaved = store.saveProfileMediaBuffer(
      created.id,
      'background',
      validWebp,
      'image/webp',
      { role: 'full' },
    );
    assert.notEqual(secondSaved.baseFilename, fullSaved.baseFilename);
    assert.equal(fs.existsSync(fullPath!), false);
    assert.equal(fs.existsSync(origPath!), false);
    assert.equal(fs.existsSync(medPath!), false);
    assert.equal(fs.existsSync(thumbPath!), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('detectBrowserOverlayCapabilities classifies Chrome Document PiP, Video PiP, Electron, and fallback honestly', () => {
  const g = globalThis as unknown as {
    window?: Record<string, unknown>;
    document?: Record<string, unknown>;
    HTMLVideoElement?: { prototype?: Record<string, unknown> };
  };
  const prevWindow = g.window;
  const prevDocument = g.document;
  const prevHtmlVideo = g.HTMLVideoElement;

  try {
    // 1. Chrome with Document Picture-in-Picture
    g.window = {
      documentPictureInPicture: {
        requestWindow: async () => ({}),
      },
    };
    g.document = { pictureInPictureEnabled: true };
    g.HTMLVideoElement = { prototype: { requestPictureInPicture: () => {} } };
    const chromeCaps = detectBrowserOverlayCapabilities();
    assert.equal(chromeCaps.preferredMiniBlackTier, 'document-pip');
    assert.equal(chromeCaps.hasDocumentPiP, true);
    assert.equal(chromeCaps.supportsFloatingControlsOutsideTab, true);

    // 2. Browser without Document PiP (only standard Video PiP)
    g.window = {};
    const videoOnlyCaps = detectBrowserOverlayCapabilities();
    assert.equal(videoOnlyCaps.preferredMiniBlackTier, 'video-pip');
    assert.equal(videoOnlyCaps.hasDocumentPiP, false);
    assert.equal(videoOnlyCaps.hasVideoPiP, true);
    assert.ok(videoOnlyCaps.unavailableDetails);

    // 3. Browser without any PiP -> in-app fallback
    g.document = { pictureInPictureEnabled: false };
    g.HTMLVideoElement = { prototype: {} };
    const fallbackCaps = detectBrowserOverlayCapabilities();
    assert.equal(fallbackCaps.preferredMiniBlackTier, 'in-app');
    assert.equal(fallbackCaps.supportsFloatingControlsOutsideTab, false);

    // 4. Electron desktop bridge active
    g.window = {
      blackStreamDesktop: {
        toggleElectronMiniBlack: () => {},
      },
    };
    const electronCaps = detectBrowserOverlayCapabilities();
    assert.equal(electronCaps.preferredMiniBlackTier, 'electron');
    assert.equal(electronCaps.isElectronDesktop, true);
  } finally {
    g.window = prevWindow;
    g.document = prevDocument;
    g.HTMLVideoElement = prevHtmlVideo;
  }
});
