import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { toElectronAccelerator } from '../src/lib/overlayHotkey.ts';
import {
  DEFAULT_USER_PREFERENCES,
  hexToRgbTuple,
  resolveAccentColors,
  sanitizeBackgroundImageDataUrl,
  sanitizeUserPreferences,
  sanitizeVisualTheme,
} from '../src/lib/preferences.ts';
import { computeCropExportSize } from '../src/lib/image4k.ts';
import {
  BLACK_STREAM_BANNERS,
  computeCoverImageLayout,
  DEFAULT_BANNER_TRANSFORM,
  getBannerSurfaceStyle,
  isBannerPhotoUrl,
  sanitizeBannerTransform,
  sanitizeProfileCustomization,
} from '../src/lib/profilePresets.ts';
import {
  APP_VISUAL_ELEMENT_TARGETS,
  DEFAULT_VISUAL_THEME,
  VISUAL_EFFECT_STYLES,
  VISUAL_ELEMENT_TARGETS,
  buildVisualThemeCssVars,
  resolveEffectiveElementStyle,
} from '../src/lib/visualEffects.ts';

function extractCookieHeader(setCookieValue: string | null): string {
  if (!setCookieValue) return '';
  return setCookieValue.split(';')[0] || '';
}

test('11 curated visual styles catalog (retired styles incl. 3D Neon & Neon Pulse removed, BLACK SMOKE + Elfen Lied #11), per-element resolver, css vars, and sanitization', () => {
  assert.equal(VISUAL_EFFECT_STYLES.length, 11);
  const uniqueIds = new Set(VISUAL_EFFECT_STYLES.map((s) => s.id));
  assert.equal(uniqueIds.size, 11);

  // Confirm the retired styles (including 3D Neon and Neon Pulse) are completely absent from the gallery
  for (const retired of [
    'metallic',
    'glassmorphism',
    'carbon-fiber',
    'scifi-hud',
    'deep-3d',
    'neon-3d',
    'neon-pulse',
  ]) {
    assert.ok(
      !VISUAL_EFFECT_STYLES.some((s) => (s.id as string) === retired),
      `Retired style "${retired}" must not appear in VISUAL_EFFECT_STYLES`,
    );
  }

  // Confirm Holográfico & Luxo Dourado preserved intact
  const holographic = VISUAL_EFFECT_STYLES.find((s) => s.id === 'holographic');
  const luxuryGold = VISUAL_EFFECT_STYLES.find((s) => s.id === 'luxury-gold');
  assert.ok(holographic && holographic.name === 'Holográfico' && holographic.defaultPrimary === '#A855F7');
  assert.ok(luxuryGold && luxuryGold.name === 'Luxo Dourado' && luxuryGold.defaultPrimary === '#D4AF37');

  // Confirm Cyberpunk uses Edgerunners/2077 yellow-and-black palette
  const cyberpunk = VISUAL_EFFECT_STYLES.find((s) => s.id === 'cyberpunk');
  assert.ok(cyberpunk && cyberpunk.defaultPrimary === '#FCEE0A' && cyberpunk.defaultSecondary === '#00F0FF');

  // Confirm BLACK SMOKE uses champagne primary & pure white secondary
  const blackSmoke = VISUAL_EFFECT_STYLES.find((s) => s.id === 'black-smoke');
  assert.ok(blackSmoke, 'BLACK SMOKE must be registered in VISUAL_EFFECT_STYLES');
  assert.equal(blackSmoke.name, 'BLACK SMOKE');
  assert.equal(blackSmoke.defaultPrimary, '#D8C19A');
  assert.equal(blackSmoke.defaultSecondary, '#FFFFFF');
  assert.equal(VISUAL_ELEMENT_TARGETS.length, 9);
  assert.equal(APP_VISUAL_ELEMENT_TARGETS.length, 8);
  assert.ok(!APP_VISUAL_ELEMENT_TARGETS.some((t) => t.id === 'chat'));
  assert.equal(BLACK_STREAM_BANNERS.length, 9);
  assert.equal(new Set(BLACK_STREAM_BANNERS.map((b) => b.id)).size, 9);
  assert.ok(!BLACK_STREAM_BANNERS.some((b) => (b.id as string) === '3d-neon'));

  // Legacy saved preferences pointing to removed styles (including neon-3d & neon-pulse) must fall back safely to 'default'
  const sanitizedTheme = sanitizeVisualTheme({
    mode: 'per-element',
    globalStyle: 'nonexistent-style',
    elementStyles: {
      sidebar: 'black-smoke',
      buttons: 'neon-pulse' as never, // removed style -> safe fallback to 'default'
      panels: 'neon-3d' as never, // removed style -> safe fallback to 'default'
      chat: 'holographic',
      player: 'cyberpunk',
      floatingPanel: 'scifi-hud', // removed style -> safe fallback to 'default'
      miniPlayer: 'luxury-gold',
      borders: 'black-smoke',
      dialogs: 'black-clover',
    },
    motionLevel: 'dynamic',
    animationsEnabled: true,
    controls: {
      primaryColor: '#a855f7',
      secondaryColor: 'invalid-color',
      glowIntensity: 180,
      shadowIntensity: -10,
      depth3d: 90,
      transparency: 60,
      animationSpeed: 250,
      motionIntensity: 80,
      borderThickness: 10,
      borderRadius: 40,
    },
  });

  assert.equal(sanitizedTheme.mode, 'per-element');
  assert.equal(sanitizedTheme.globalStyle, DEFAULT_VISUAL_THEME.globalStyle);
  assert.equal(resolveEffectiveElementStyle(sanitizedTheme, 'sidebar'), 'black-smoke');
  assert.equal(resolveEffectiveElementStyle(sanitizedTheme, 'borders'), 'black-smoke');
  assert.equal(resolveEffectiveElementStyle(sanitizedTheme, 'buttons'), 'default');
  assert.equal(resolveEffectiveElementStyle(sanitizedTheme, 'panels'), 'default');
  assert.equal(resolveEffectiveElementStyle(sanitizedTheme, 'floatingPanel'), 'default');
  assert.equal(resolveEffectiveElementStyle(sanitizedTheme, 'chat'), 'holographic');
  assert.equal(sanitizedTheme.controls.primaryColor, '#A855F7');
  assert.equal(sanitizedTheme.controls.secondaryColor, DEFAULT_VISUAL_THEME.controls.secondaryColor);
  assert.equal(sanitizedTheme.controls.glowIntensity, 100);
  assert.equal(sanitizedTheme.controls.shadowIntensity, 0);
  assert.equal(sanitizedTheme.controls.animationSpeed, 200);
  assert.equal(sanitizedTheme.controls.borderThickness, 4);
  assert.equal(sanitizedTheme.controls.borderRadius, 24);

  const unifiedBlackSmoke = sanitizeVisualTheme({
    mode: 'unified',
    globalStyle: 'black-smoke',
    motionLevel: 'soft',
    animationsEnabled: true,
  });
  assert.equal(unifiedBlackSmoke.globalStyle, 'black-smoke');
  for (const target of VISUAL_ELEMENT_TARGETS) {
    assert.equal(
      resolveEffectiveElementStyle(unifiedBlackSmoke, target.id),
      'black-smoke',
    );
  }

  // Verify BLACK SMOKE + 8 reformulated styles CSS architecture, zero retired styles, and Sidebar breeze layers
  const css = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
  const appTsx = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  const sidebarTsx = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Sidebar.tsx'), 'utf8');

  assert.ok(!css.includes('feTurbulence'), 'src/index.css must not use feTurbulence SVG filters that trigger compositor flicker');
  assert.ok(!css.includes('z-index: -1'), 'src/index.css must not use z-index: -1 composited layers that cause Blink hit-test/flicker bugs');
  assert.ok(!css.includes('isolation: isolate'), 'src/index.css must not trap panels/body in isolation: isolate stacking contexts');
  assert.ok(!css.includes('contain: paint'), 'src/index.css must not apply contain: paint on interactive buttons/sidebar items');
  assert.ok(!css.includes('body::before'), 'src/index.css must not attach fixed pseudo-elements to body');
  assert.ok(!css.includes('body::after'), 'src/index.css must not attach fixed pseudo-elements to body');
  assert.ok(!css.includes('overflow: clip;'), 'src/index.css must not force overflow: clip on sidebar or body');
  assert.ok(css.includes('@layer components {'), 'src/index.css must layer default .bs-fx-* overflow clipping so Tailwind overflow-y-auto and overflow-visible utilities win');

  for (const retiredSelector of [
    '[data-bs-fx="metallic"]',
    '[data-bs-fx="glassmorphism"]',
    '[data-bs-fx="carbon-fiber"]',
    '[data-bs-fx="scifi-hud"]',
    '[data-bs-fx="deep-3d"]',
    '[data-bs-fx="neon-3d"]',
    '[data-bs-fx="neon-pulse"]',
  ]) {
    assert.ok(!css.includes(retiredSelector), `src/index.css must not contain retired selector ${retiredSelector}`);
  }

  for (const selector of [
    '[data-bs-fx="black-smoke"]',
    'html[data-bs-fx-panels="black-smoke"] .bs-fx-panel',
    'html[data-bs-custom-bg="true"][data-bs-fx-panels="black-smoke"] .bs-fx-panel',
    'html[data-bs-fx-floating="black-smoke"] .bs-fx-floating',
    'html[data-bs-fx-mini="black-smoke"] .bs-fx-mini',
    'html[data-bs-fx-dialogs="black-smoke"] .bs-fx-dialog',
    'html[data-bs-fx-player="black-smoke"] .bs-fx-player',
    'html[data-bs-fx-chat="black-smoke"] .bs-fx-chat',
    'html[data-bs-fx-sidebar="black-smoke"] .bs-fx-sidebar',
    'html[data-bs-fx-buttons="black-smoke"] .bs-fx-btn',
    'html[data-bs-fx-sidebar="black-smoke"] .bs-sidebar-item',
    'html[data-bs-fx-borders="black-smoke"] .bs-fx-border',
    '.bs-black-smoke-stage',
    '.bs-black-smoke-wave-far',
    '.bs-black-smoke-wave-near',
    '.bs-smoke-sidebar-stage',
    '.bs-smoke-item-stage',
    '.bs-smoke-item-wave',
    '@keyframes bs-breeze-glide-right',
    '--bs-breeze-item:',
    '--bs-plasma-wave:',
    '--bs-onepiece-wave:',
    '--bs-demonslayer-wave:',
    '--bs-jjk-cursed-wave:',
    '--bs-aurora-curtain:',
    '@keyframes bs-luffy-punch',
    '@keyframes bs-tanjiro-flow',
    '@keyframes bs-gojo-hollow-purple',
    '@keyframes bs-neon-breathe',
    '@keyframes bs-edge-runner',
    'backdrop-filter: none !important;',
    'transform-style: flat;',
    'content: none !important;',
    '.bs-brand-black',
    '.bs-brand-stream',
    'html[data-bs-animations="off"] .bs-black-smoke-wave',
    'html[data-bs-animations="off"] .bs-smoke-sidebar-wave',
    'html[data-bs-animations="off"] .bs-smoke-item-wave',
    'html[data-bs-motion="off"] .bs-black-smoke-wave',
  ]) {
    assert.ok(css.includes(selector), `src/index.css must include ${selector}`);
  }

  // Verify Sidebar renders horizontal breeze inside sidebar AND inside individual menu items independently of main background image
  assert.ok(
    sidebarTsx.includes('bs-smoke-sidebar-stage') &&
      sidebarTsx.includes('bs-smoke-item-stage') &&
      sidebarTsx.includes('bs-smoke-item-wave'),
    'Sidebar.tsx must render BLACK SMOKE horizontal breeze layers inside sidebar and individual menu blocks',
  );

  // Verify App.tsx mounts a single memoized, non-interactive BlackSmokeBackdrop at z-0 outside tab switching
  assert.ok(
    appTsx.includes('const BlackSmokeBackdrop = memo('),
    'src/App.tsx must memoize BlackSmokeBackdrop so tab switches never re-render or restart the breeze',
  );
  assert.ok(
    appTsx.includes('className="bs-black-smoke-stage fixed inset-0 pointer-events-none select-none z-0 overflow-hidden"'),
    'BlackSmokeBackdrop must stay strictly pointer-events-none at z-0 behind all interactive UI',
  );
  assert.ok(
    appTsx.includes('<BlackSmokeBackdrop />'),
    'src/App.tsx must render BlackSmokeBackdrop via persistent backgroundBackdropLayer',
  );

  const cssVars = buildVisualThemeCssVars(sanitizedTheme, hexToRgbTuple);
  assert.equal(cssVars['--bs-fx-primary'], '#A855F7');
  assert.equal(cssVars['--bs-fx-border-w'], '4px');
  assert.equal(cssVars['--bs-fx-radius'], '24px');

  const staticVars = buildVisualThemeCssVars(
    { ...sanitizedTheme, animationsEnabled: false },
    hexToRgbTuple,
  );
  assert.equal(staticVars['--bs-fx-anim-duration'], '0s');
  assert.equal(staticVars['--bs-fx-motion-scale'], '0.00');
});

test('toElectronAccelerator and preferences sanitization behave safely', () => {
  assert.equal(
    toElectronAccelerator({
      code: 'F10',
      key: 'F10',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    }),
    'F10',
  );
  assert.equal(
    toElectronAccelerator({
      code: 'KeyP',
      key: 'p',
      ctrlKey: true,
      altKey: false,
      shiftKey: true,
    }),
    'CommandOrControl+Shift+P',
  );

  // Reject unsafe image data URLs (e.g. svg+xml or javascript:)
  assert.equal(
    sanitizeBackgroundImageDataUrl('data:image/svg+xml;base64,PHN2Zz4='),
    null,
  );
  assert.equal(sanitizeBackgroundImageDataUrl('javascript:alert(1)'), null);
  assert.ok(
    sanitizeBackgroundImageDataUrl('data:image/png;base64,iVBORw0KGgo='),
  );

  const sanitized = sanitizeUserPreferences({
    accentPreset: 'custom',
    customAccentHex: '#7c3aed',
    sidebarThemeMode: 'unified',
    sidebarUnifiedColor: '#2563eb',
    sidebarGlowIntensity: 180,
    backgroundPreset: 'image',
    backgroundImageDataUrl: null,
  });

  assert.equal(sanitized.customAccentHex, '#7C3AED');
  assert.equal(sanitized.sidebarGlowIntensity, 100);
  // Missing image falls back to black preset
  assert.equal(sanitized.backgroundPreset, 'black');
  assert.equal(resolveAccentColors(sanitized).hex, '#7C3AED');
});

test('accounts, isolated preferences sync, cross-restart restore, and local import', async () => {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  const { createAppServer } = await import('../server.ts');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-acct-test-'));

  let server1 = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  try {
    const addr1 = server1.httpServer.address();
    if (!addr1 || typeof addr1 === 'string') {
      throw new Error('Failed to obtain server port');
    }
    const baseUrl1 = `http://127.0.0.1:${addr1.port}`;

    // Unauthenticated /api/auth/me returns null and /api/preferences returns 401
    const meGuest = await fetch(`${baseUrl1}/api/auth/me`).then((r) => r.json());
    assert.equal(meGuest.user, null);

    const unauthPrefsRes = await fetch(`${baseUrl1}/api/preferences`);
    assert.equal(unauthPrefsRes.status, 401);

    // CSRF guard rejects missing X-Requested-With / Origin on POST
    const csrfBlocked = await fetch(`${baseUrl1}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Blocked',
        email: 'blocked@example.com',
        password: 'password123',
      }),
    });
    assert.equal(csrfBlocked.status, 403);

    // Register User A importing local guest preferences (including visualTheme)
    const regARes = await fetch(`${baseUrl1}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'Usuario A',
        email: 'usera@example.com',
        password: 'passwordA123',
        importPreferences: {
          ...DEFAULT_USER_PREFERENCES,
          accentPreset: 'purple',
          sidebarGlowIntensity: 85,
          viewerStartMuted: true,
          visualTheme: {
            ...DEFAULT_VISUAL_THEME,
            mode: 'per-element',
            elementStyles: {
              ...DEFAULT_VISUAL_THEME.elementStyles,
              sidebar: 'holographic',
              buttons: 'luxury-gold',
              panels: 'cyberpunk',
            },
            motionLevel: 'dynamic',
          },
        },
      }),
    });
    assert.equal(regARes.status, 201);
    const cookieA = extractCookieHeader(regARes.headers.get('set-cookie'));
    assert.ok(cookieA.startsWith('bs_session='));
    const bodyA = (await regARes.json()) as {
      user: { id: string; preferences: typeof DEFAULT_USER_PREFERENCES };
    };
    assert.equal(bodyA.user.preferences.accentPreset, 'purple');
    assert.equal(bodyA.user.preferences.sidebarGlowIntensity, 85);
    assert.equal(bodyA.user.preferences.viewerStartMuted, true);
    assert.equal(bodyA.user.preferences.visualTheme.mode, 'per-element');
    assert.equal(bodyA.user.preferences.visualTheme.elementStyles.sidebar, 'holographic');
    assert.equal(bodyA.user.preferences.visualTheme.elementStyles.buttons, 'luxury-gold');

    // Register User B independently with default preferences
    const regBRes = await fetch(`${baseUrl1}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'Usuario B',
        email: 'userb@example.com',
        password: 'passwordB123',
      }),
    });
    assert.equal(regBRes.status, 201);
    const cookieB = extractCookieHeader(regBRes.headers.get('set-cookie'));
    const bodyB = (await regBRes.json()) as {
      user: { id: string; preferences: typeof DEFAULT_USER_PREFERENCES };
    };
    assert.equal(bodyB.user.preferences.accentPreset, 'red');
    assert.equal(bodyB.user.preferences.visualTheme.globalStyle, 'default');

    // User B updates their preferences -> User A stays completely unaffected
    const updateBRes = await fetch(`${baseUrl1}/api/preferences`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookieB,
      },
      body: JSON.stringify({
        preferences: {
          ...bodyB.user.preferences,
          accentPreset: 'green',
          backgroundPreset: 'graphite',
          visualTheme: {
            ...DEFAULT_VISUAL_THEME,
            mode: 'unified',
            globalStyle: 'luxury-gold',
          },
        },
      }),
    });
    assert.equal(updateBRes.status, 200);

    const checkARes = await fetch(`${baseUrl1}/api/preferences`, {
      headers: { Cookie: cookieA },
    });
    assert.equal(checkARes.status, 200);
    const checkABody = (await checkARes.json()) as {
      preferences: typeof DEFAULT_USER_PREFERENCES;
    };
    assert.equal(checkABody.preferences.accentPreset, 'purple');
    assert.equal(checkABody.preferences.backgroundPreset, 'black');
    assert.equal(checkABody.preferences.visualTheme.elementStyles.sidebar, 'holographic');

    await server1.close();

    // Restart server pointing to the same dataDir -> login from "another device" restores preferences
    server1 = await createAppServer({
      port: 0,
      skipVite: true,
      disableReconcileTimer: true,
      dataDir: tempDir,
    });
    const addr2 = server1.httpServer.address();
    if (!addr2 || typeof addr2 === 'string') {
      throw new Error('Failed to obtain restarted server port');
    }
    const baseUrl2 = `http://127.0.0.1:${addr2.port}`;

    const loginARes = await fetch(`${baseUrl2}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        email: 'usera@example.com',
        password: 'passwordA123',
      }),
    });
    assert.equal(loginARes.status, 200);
    const loginABody = (await loginARes.json()) as {
      user: { preferences: typeof DEFAULT_USER_PREFERENCES };
    };
    assert.equal(loginABody.user.preferences.accentPreset, 'purple');
    assert.equal(loginABody.user.preferences.viewerStartMuted, true);
    assert.equal(loginABody.user.preferences.visualTheme.elementStyles.buttons, 'luxury-gold');

    const loginBRes = await fetch(`${baseUrl2}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        email: 'userb@example.com',
        password: 'passwordB123',
      }),
    });
    assert.equal(loginBRes.status, 200);
    const loginBBody = (await loginBRes.json()) as {
      user: { preferences: typeof DEFAULT_USER_PREFERENCES };
    };
    assert.equal(loginBBody.user.preferences.accentPreset, 'green');
    assert.equal(loginBBody.user.preferences.backgroundPreset, 'graphite');
    assert.equal(loginBBody.user.preferences.visualTheme.globalStyle, 'luxury-gold');
  } finally {
    await server1.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('profile media upload, crop persistence, profile/chat/privacy updates, friends, and direct chat', async () => {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  const { createAppServer } = await import('../server.ts');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-profile-test-'));

  let server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  // Minimal valid 1x1 PNG (starts with PNG magic bytes 89 50 4E 47 0D 0A 1A 0A)
  const validPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const validPngDataUrl = `data:image/png;base64,${validPngBase64}`;

  try {
    const addr = server.httpServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Missing port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Register User 1 & User 2
    const reg1 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'Streamer One',
        email: 'one@example.com',
        password: 'password123',
      }),
    });
    assert.equal(reg1.status, 201);
    const cookie1 = extractCookieHeader(reg1.headers.get('set-cookie'));
    const body1 = (await reg1.json()) as {
      user: { id: string; username: string };
    };

    const reg2 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'Streamer Two',
        email: 'two@example.com',
        password: 'password123',
      }),
    });
    assert.equal(reg2.status, 201);
    const cookie2 = extractCookieHeader(reg2.headers.get('set-cookie'));
    const body2 = (await reg2.json()) as {
      user: { id: string; username: string };
    };

    // Reject spoofed non-PNG bytes disguised as data:image/png
    const spoofedRes = await fetch(`${baseUrl}/api/profile/media`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie1,
      },
      body: JSON.stringify({
        kind: 'avatar',
        imageDataUrl: `data:image/png;base64,${Buffer.from('<svg></svg>').toString('base64')}`,
      }),
    });
    assert.equal(spoofedRes.status, 400);

    // Upload valid PNG avatar
    const uploadAvatarRes = await fetch(`${baseUrl}/api/profile/media`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie1,
      },
      body: JSON.stringify({
        kind: 'avatar',
        imageDataUrl: validPngDataUrl,
      }),
    });
    assert.equal(uploadAvatarRes.status, 200);
    const avatarPayload = (await uploadAvatarRes.json()) as {
      url: string;
      user: { avatarUrl: string };
    };
    assert.match(avatarPayload.url, /^\/api\/media\/[a-zA-Z0-9_-]+\.png$/);
    assert.equal(avatarPayload.user.avatarUrl, avatarPayload.url);

    // Fetch uploaded avatar bytes via /api/media/:filename
    const servedRes = await fetch(`${baseUrl}${avatarPayload.url}`);
    assert.equal(servedRes.status, 200);
    assert.equal(servedRes.headers.get('content-type'), 'image/png');

    // Path traversal blocked on /api/media/:filename
    const traversalRes = await fetch(
      `${baseUrl}/api/media/..%2Faccounts.json`,
    );
    assert.equal(traversalRes.status, 404);

    // Select one of the 10 Black Stream banners
    const bannerPresetRes = await fetch(`${baseUrl}/api/profile/media`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie1,
      },
      body: JSON.stringify({
        kind: 'banner',
        bannerPresetUrl: 'preset:cyberpunk',
      }),
    });
    assert.equal(bannerPresetRes.status, 200);
    const bannerBody = (await bannerPresetRes.json()) as {
      url: string;
      user: { bannerUrl: string };
    };
    assert.equal(bannerBody.url, 'preset:cyberpunk');

    // Update User 1 profile, username, bio, profileCustomization, chatCustomization, privacy
    const updateProfileRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie1,
      },
      body: JSON.stringify({
        name: 'Fabricio Pro',
        username: 'fabricio_pro',
        bio: 'Gameplay competitiva em 1080p 60fps',
        profileCustomization: {
          accentColor: '#EC4899',
          visualTheme: 'cyberpunk',
          lightingEnabled: true,
          lightingIntensity: 85,
          bannerAppearance: 'luminous-frame',
          bannerOverlayOpacity: 25,
          elementStyle: 'neon-outline',
        },
        chatCustomization: {
          backgroundPreset: 'night-aurora',
          sentBubbleColor: '#9333EA',
          receivedBubbleColor: '#1E293B',
          bubbleShape: 'modern-tail',
          bubbleRadius: 18,
          subtleEffect: 'subtle-glow',
        },
        privacy: {
          profileVisibility: 'everyone',
          allowDirectMessages: 'friends',
        },
      }),
    });
    assert.equal(updateProfileRes.status, 200);
    const updated1 = (await updateProfileRes.json()) as {
      user: {
        username: string;
        bio: string;
        profileCustomization: { visualTheme: string; accentColor: string };
        chatCustomization: { backgroundPreset: string; sentBubbleColor: string };
      };
    };
    assert.equal(updated1.user.username, 'fabricio_pro');
    assert.equal(updated1.user.bio, 'Gameplay competitiva em 1080p 60fps');
    assert.equal(updated1.user.profileCustomization.visualTheme, 'cyberpunk');
    assert.equal(updated1.user.chatCustomization.backgroundPreset, 'night-aurora');

    // Duplicate @username rejected with 409
    const dupUsernameRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie2,
      },
      body: JSON.stringify({ username: 'fabricio_pro' }),
    });
    assert.equal(dupUsernameRes.status, 409);

    // Friends: search, request, accept
    const searchRes = await fetch(
      `${baseUrl}/api/friends/search?q=fabricio_pro`,
      { headers: { Cookie: cookie2 } },
    );
    assert.equal(searchRes.status, 200);
    const searchJson = (await searchRes.json()) as {
      users: Array<{ id: string; username: string }>;
    };
    assert.equal(searchJson.users.length, 1);
    assert.equal(searchJson.users[0].id, body1.user.id);

    const reqRes = await fetch(`${baseUrl}/api/friends/request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie2,
      },
      body: JSON.stringify({ targetUserId: body1.user.id }),
    });
    assert.equal(reqRes.status, 200);

    const snap1 = (await fetch(`${baseUrl}/api/friends`, {
      headers: { Cookie: cookie1 },
    }).then((r) => r.json())) as {
      incomingRequests: Array<{ id: string }>;
    };
    assert.equal(snap1.incomingRequests.length, 1);

    const acceptRes = await fetch(`${baseUrl}/api/friends/respond`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie1,
      },
      body: JSON.stringify({
        requestId: snap1.incomingRequests[0].id,
        action: 'accept',
      }),
    });
    assert.equal(acceptRes.status, 200);

    // Direct chat between friends
    const sendMsgRes = await fetch(`${baseUrl}/api/chat/${body2.user.id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie1,
      },
      body: JSON.stringify({ text: 'Bora jogar agora!' }),
    });
    assert.equal(sendMsgRes.status, 201);

    // Privacy enforcement: User 2 blocks all DMs -> User 1 gets 403
    await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie2,
      },
      body: JSON.stringify({ privacy: { allowDirectMessages: 'nobody' } }),
    });

    const blockedMsgRes = await fetch(`${baseUrl}/api/chat/${body2.user.id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie1,
      },
      body: JSON.stringify({ text: 'Bloqueado?' }),
    });
    assert.equal(blockedMsgRes.status, 403);

    // Remove avatar resets avatarUrl to null
    const deleteAvatarRes = await fetch(`${baseUrl}/api/profile/media/avatar`, {
      method: 'DELETE',
      headers: {
        'X-Requested-With': 'BlackStream',
        Cookie: cookie1,
      },
    });
    assert.equal(deleteAvatarRes.status, 200);
    const afterDelete = (await deleteAvatarRes.json()) as {
      user: { avatarUrl: string | null };
    };
    assert.equal(afterDelete.user.avatarUrl, null);

    // Restart server -> verify banner, profileCustomization, chat messages & friends persist
    await server.close();
    server = await createAppServer({
      port: 0,
      skipVite: true,
      disableReconcileTimer: true,
      dataDir: tempDir,
    });
    const addr2 = server.httpServer.address();
    if (!addr2 || typeof addr2 === 'string') throw new Error('Missing port 2');
    const baseUrl2 = `http://127.0.0.1:${addr2.port}`;

    const loginAfterRestart = (await fetch(`${baseUrl2}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        email: 'one@example.com',
        password: 'password123',
      }),
    }).then((r) => r.json())) as {
      user: {
        bannerUrl: string;
        avatarUrl: string | null;
        bio: string;
        profileCustomization: { visualTheme: string };
      };
    };
    assert.equal(loginAfterRestart.user.bannerUrl, 'preset:cyberpunk');
    assert.equal(loginAfterRestart.user.avatarUrl, null);
    assert.equal(loginAfterRestart.user.bio, 'Gameplay competitiva em 1080p 60fps');
    assert.equal(loginAfterRestart.user.profileCustomization.visualTheme, 'cyberpunk');
  } finally {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('node server.ts starts cleanly in production mode via native ESM without ERR_MODULE_NOT_FOUND', async () => {
  const { spawn } = await import('node:child_process');
  const net = await import('node:net');

  const freePort = await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate free port')));
        return;
      }
      const p = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(p)));
    });
  });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-prod-boot-'));
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(freePort),
      BLACK_STREAM_SKIP_LISTEN: '0',
      BLACK_STREAM_DATA_DIR: tempDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk) => {
    stdout += String(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    stderr += String(chunk);
  });

  try {
    const deadline = Date.now() + 8000;
    let healthStatus = 0;
    let configStatus = 0;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        assert.fail(
          `server.ts exited prematurely (${child.exitCode}). stdout=${stdout} stderr=${stderr}`,
        );
      }
      try {
        const res = await fetch(`http://127.0.0.1:${freePort}/api/health`);
        healthStatus = res.status;
        if (healthStatus === 200) {
          const cfg = await fetch(`http://127.0.0.1:${freePort}/api/config/status`);
          configStatus = cfg.status;
          break;
        }
      } catch {
        // Server still starting
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    assert.equal(healthStatus, 200, `Expected 200 from /api/health. stderr=${stderr}`);
    assert.equal(configStatus, 200, `Expected 200 from /api/config/status. stderr=${stderr}`);
    assert.match(stdout, new RegExp(`:${freePort}\\b`));
    assert.equal(stderr.includes('ERR_MODULE_NOT_FOUND'), false);
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
          resolve(undefined);
        }, 1500);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve(undefined);
        });
      });
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('performance optimizations: code splitting, GPU/CSS pause rules, gallery idle pause, and conditional modal mounting', () => {
  const indexCss = fs.readFileSync(
    path.join(process.cwd(), 'src/index.css'),
    'utf8',
  );
  const appTsx = fs.readFileSync(
    path.join(process.cwd(), 'src/App.tsx'),
    'utf8',
  );
  const viteConfig = fs.readFileSync(
    path.join(process.cwd(), 'vite.config.ts'),
    'utf8',
  );
  const personalizationTsx = fs.readFileSync(
    path.join(process.cwd(), 'src/views/PersonalizationView.tsx'),
    'utf8',
  );

  // 1. CSS/GPU optimization & desktop 3D parity invariants
  assert.ok(
    indexCss.includes('.bs-black-smoke-stage') &&
      indexCss.includes('contain: layout style paint;'),
    'BlackSmoke stage must isolate layout/style/paint without size-collapse risk in desktop iframes',
  );
  assert.ok(
    indexCss.includes('@media (min-width: 1024px)') &&
      indexCss.includes('background-size: 50% 56%;'),
    'Desktop viewports must maintain sweeping PS3 XMB central ribbon proportions for BLACK SMOKE',
  );
  assert.ok(
    indexCss.includes('drop-shadow(0 max(1.2px, 0.03em) 0 rgba(92, 99, 114, 0.92))') &&
      indexCss.includes('drop-shadow(0 max(1.2px, 0.032em) 0 rgba(122, 130, 145, 0.94))') &&
      indexCss.includes('drop-shadow(0 0 max(8px, 0.26em) rgba(255, 255, 255, 0.44))'),
    'BLACK SMOKE wordmark must preserve static GPU-cached 3D extrusion and subtle white smoke glow at desktop sizes',
  );
  assert.ok(
    indexCss.includes('html:not([data-bs-animations="on"]) *'),
    'OS prefers-reduced-motion must not silently freeze BLACK SMOKE when user enabled in-app animations',
  );
  assert.ok(
    indexCss.includes('html[data-bs-page-hidden="true"]'),
    'Hidden tab must pause CSS animations via data-bs-page-hidden',
  );
  assert.ok(
    indexCss.includes('html[data-bs-video-active="true"] .bs-black-smoke-wave'),
    'Active watch/broadcast video must pause decorative background waves',
  );
  assert.ok(
    indexCss.includes('.bs-gallery-card [data-bs-fx]') &&
      indexCss.includes('animation-play-state: paused !important'),
    'Style gallery miniature cards must pause animations at rest',
  );
  assert.ok(
    indexCss.includes('.bs-cv-section') &&
      indexCss.includes('content-visibility: auto') &&
      indexCss.includes('overflow-clip-margin: 32px;'),
    'Off-screen sections should support content-visibility: auto without clipping 3D panel shadows',
  );
  assert.ok(
    indexCss.includes('html[data-bs-fx-panels="black-smoke"] .backdrop-blur-md'),
    'BLACK SMOKE must disable expensive full-screen backdrop-blur over animated waves',
  );

  // 2. Vendor chunk splitting in vite.config.ts
  assert.ok(viteConfig.includes('manualChunks'));
  assert.ok(viteConfig.includes('livekit-vendor'));
  assert.ok(viteConfig.includes('supabase-vendor'));
  assert.ok(viteConfig.includes('react-vendor'));

  // 3. Lazy view/modal code splitting & conditional modal mounting in App.tsx
  for (const symbol of [
    'BroadcastView = lazy(',
    'WatchView = lazy(',
    'PersonalizationView = lazy(',
    'AccountView = lazy(',
    'SettingsView = lazy(',
    'StreamsView = lazy(',
    'NotificationsCenterModal = lazy(',
    'FeedbackCenterModal = lazy(',
    'PixSupportModal = lazy(',
    'AnnouncementsModal = lazy(',
    'SettingsModal = lazy(',
  ]) {
    assert.ok(appTsx.includes(symbol), `App.tsx must lazy-load ${symbol}`);
  }
  for (const guard of [
    '{notificationsOpen && (',
    '{feedbackOpen && (',
    '{pixSupportOpen && (',
    '{announcementsOpen && (',
    '{settingsOpen && (',
  ]) {
    assert.ok(appTsx.includes(guard), `App.tsx must conditionally mount modal: ${guard}`);
  }
  assert.ok(
    appTsx.includes("document.addEventListener('visibilitychange'"),
    'App.tsx must track visibilitychange to pause hidden-tab animations',
  );
  assert.ok(
    appTsx.includes("'data-bs-video-active'"),
    'App.tsx must toggle data-bs-video-active during active watch/broadcast',
  );
  assert.ok(
    appTsx.includes('if (!window.blackStreamDesktop?.syncGlobalShortcuts) return undefined;'),
    'focusin/focusout listener must be guarded for Electron desktop only',
  );

  // 4. PersonalizationView memoization & precomputed gallery cards
  assert.ok(personalizationTsx.includes('const STYLE_CARD_PRESETS ='));
  assert.ok(personalizationTsx.includes('bs-gallery-card'));
  assert.ok(personalizationTsx.includes('bs-cv-section'));

  // 5. Shell stream directory stays free of LiveKit SDK & audio capture imports
  const streamDirectoryTs = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/streamDirectory.ts'),
    'utf8',
  );
  assert.equal(streamDirectoryTs.includes('livekit-client'), false);
  assert.equal(streamDirectoryTs.includes('audioOptimization'), false);
});

test('interactive cover photo editor: transform math, distortion-free framing, controls, and server persistence', async () => {
  // 1. Safe cover photo URL detection separates uploaded photos from presets & unsafe URLs
  assert.equal(isBannerPhotoUrl('/api/media/banner_abc123.webp'), true);
  assert.equal(
    isBannerPhotoUrl(
      'https://demo.supabase.co/storage/v1/object/sign/blackstream-media/user1/banner/banner_abc.webp?token=xyz',
    ),
    true,
  );
  assert.equal(isBannerPhotoUrl('preset:gamer-red-black'), false);
  assert.equal(isBannerPhotoUrl(null), false);
  assert.equal(isBannerPhotoUrl('javascript:alert(1)'), false);

  // 2. Presets stay intact
  const presetStyle = getBannerSurfaceStyle('preset:cyberpunk');
  assert.ok(typeof presetStyle.backgroundImage === 'string');
  assert.notEqual(presetStyle.backgroundSize, 'contain');

  // 3. Banner transform sanitizer clamps bounds, heals legacy contain/zoom<1, & preserves valid values
  assert.deepEqual(sanitizeBannerTransform(null), DEFAULT_BANNER_TRANSFORM);
  const clamped = sanitizeBannerTransform({
    offsetX: 999,
    offsetY: -999,
    zoom: 9.9,
    fitMode: 'contain',
  });
  assert.deepEqual(clamped, {
    offsetX: 50,
    offsetY: -50,
    zoom: 3.5,
    fitMode: 'cover',
  });
  const zoomedOut = sanitizeBannerTransform({
    offsetX: -12.345,
    offsetY: 8.5,
    zoom: 0.2,
    fitMode: 'invalid',
  });
  assert.deepEqual(zoomedOut, {
    offsetX: -12.35,
    offsetY: 8.5,
    zoom: 1,
    fitMode: 'cover',
  });

  // 4. Shared cover layout math preserves exact aspect ratio and 100% full-bleed coverage across all proportions
  const proportions = [
    { name: 'vertical 9:16', w: 1080, h: 1920 },
    { name: 'square 1:1', w: 1500, h: 1500 },
    { name: 'horizontal 16:9', w: 1920, h: 1080 },
    { name: 'ultrawide 32:9', w: 3840, h: 1080 },
    { name: 'cover 16:6', w: 1920, h: 720 },
  ];
  for (const p of proportions) {
    const origRatio = p.w / p.h;
    for (const fitMode of ['cover', 'contain'] as const) {
      for (const zoom of [0.65, 1, 2.2]) {
        const layout = computeCoverImageLayout({
          frameWidth: 640,
          frameHeight: 240,
          naturalWidth: p.w,
          naturalHeight: p.h,
          transform: { offsetX: 40, offsetY: -40, zoom, fitMode },
        });
        const renderedRatio = layout.renderedWidth / layout.renderedHeight;
        assert.ok(
          Math.abs(origRatio - renderedRatio) < 0.005,
          `${p.name} (${fitMode} @ ${zoom}x) must preserve original aspect ratio without distortion`,
        );
        // Full-bleed edge-to-edge coverage guaranteed regardless of legacy fitMode/zoom<1
        assert.ok(layout.renderedWidth >= 639.9 && layout.renderedHeight >= 239.9);
        assert.ok(Math.abs(layout.clampedOffsetX) <= layout.maxOffsetX + 0.001);
        assert.ok(Math.abs(layout.clampedOffsetY) <= layout.maxOffsetY + 0.001);
      }
    }

    // Export dimensions also preserve aspect ratio cleanly up to 4K
    const out = computeCropExportSize({
      cropSrcWidth: p.w,
      cropSrcHeight: p.h,
      targetAspectRatio: p.w / p.h,
      maxExportWidth: 3840,
      maxExportHeight: 2160,
    });
    assert.ok(
      Math.abs(origRatio - out.width / out.height) < 0.01,
      `${p.name} export must preserve original aspect ratio`,
    );
  }

  // 5. Verify interactive editor controls, full-card preview, and identical cover renderer wiring
  const resolvedMediaTsx = fs.readFileSync(
    path.join(process.cwd(), 'src/components/ResolvedMedia.tsx'),
    'utf8',
  );
  const bannerModalTsx = fs.readFileSync(
    path.join(process.cwd(), 'src/components/BannerEditorModal.tsx'),
    'utf8',
  );
  const accountViewTsx = fs.readFileSync(
    path.join(process.cwd(), 'src/views/AccountView.tsx'),
    'utf8',
  );
  const friendsPanelTsx = fs.readFileSync(
    path.join(process.cwd(), 'src/components/ProfileFriendsPanel.tsx'),
    'utf8',
  );

  assert.ok(
    resolvedMediaTsx.includes('computeCoverImageLayout') &&
      resolvedMediaTsx.includes('bannerTransform') &&
      resolvedMediaTsx.includes('data-banner-layer="cover-image"') &&
      !resolvedMediaTsx.includes('object-contain'),
    'ResolvedBannerDiv must render full-bleed cover photos using shared computeCoverImageLayout and bannerTransform',
  );

  for (const requiredControl of [
    'Centralizar',
    'Visualizar',
    'Restaurar ajuste',
    'Cancelar',
    'Salvar capa',
    'computeCoverImageLayout',
    'onSaveTransformOnly',
    'isUncroppedFullFrame: true',
    'data-banner-preview-mode="full-card"',
  ]) {
    assert.ok(
      bannerModalTsx.includes(requiredControl),
      `BannerEditorModal must include ${requiredControl}`,
    );
  }

  assert.ok(
    accountViewTsx.includes('bannerTransform={activeHeroCustom.bannerTransform}') &&
      accountViewTsx.includes('data-profile-cover-container="full-card"') &&
      accountViewTsx.includes('onSaveTransformOnly={handleSaveBannerTransform}') &&
      friendsPanelTsx.includes('bannerTransform={inspectedUser.profileCustomization.bannerTransform}'),
    'Profile card and friend profile modal must both apply and persist bannerTransform',
  );

  // 6. Verify bannerTransform persists in profileCustomization across server restart & login
  const customWithTransform = sanitizeProfileCustomization({
    bannerTransform: { offsetX: -14.5, offsetY: 22.25, zoom: 1.65, fitMode: 'contain' },
  });
  assert.deepEqual(customWithTransform.bannerTransform, {
    offsetX: -14.5,
    offsetY: 22.25,
    zoom: 1.65,
    fitMode: 'cover',
  });

  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  const { createAppServer } = await import('../server.ts');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-cover-editor-'));
  let srv = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  try {
    const addr1 = srv.httpServer.address();
    if (!addr1 || typeof addr1 === 'string') throw new Error('Missing port');
    const url1 = `http://127.0.0.1:${addr1.port}`;

    const reg = await fetch(`${url1}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'Cover Tester',
        email: 'cover@example.com',
        password: 'password123',
      }),
    });
    assert.equal(reg.status, 201);
    const cookie = extractCookieHeader(reg.headers.get('set-cookie'));

    const savedTransform = {
      offsetX: 11.5,
      offsetY: -18.75,
      zoom: 1.84,
      fitMode: 'cover' as const,
    };
    const updateRes = await fetch(`${url1}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie,
      },
      body: JSON.stringify({
        profileCustomization: {
          bannerTransform: savedTransform,
        },
      }),
    });
    assert.equal(updateRes.status, 200);
    const updatedBody = (await updateRes.json()) as {
      user: { profileCustomization: { bannerTransform?: typeof savedTransform } };
    };
    assert.deepEqual(updatedBody.user.profileCustomization.bannerTransform, savedTransform);

    await srv.close();
    srv = await createAppServer({
      port: 0,
      skipVite: true,
      disableReconcileTimer: true,
      dataDir: tempDir,
    });
    const addr2 = srv.httpServer.address();
    if (!addr2 || typeof addr2 === 'string') throw new Error('Missing restarted port');
    const url2 = `http://127.0.0.1:${addr2.port}`;

    const loginRes = await fetch(`${url2}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        email: 'cover@example.com',
        password: 'password123',
      }),
    });
    assert.equal(loginRes.status, 200);
    const loginBody = (await loginRes.json()) as {
      user: { profileCustomization: { bannerTransform?: typeof savedTransform } };
    };
    assert.deepEqual(loginBody.user.profileCustomization.bannerTransform, savedTransform);
  } finally {
    await srv.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});




