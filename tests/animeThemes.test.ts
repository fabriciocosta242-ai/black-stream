import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ANIME_VISUAL_STYLES,
  DEFAULT_VISUAL_THEME,
  STANDARD_VISUAL_STYLES,
  VISUAL_EFFECT_STYLES,
  isAnimeCategoryStyle,
  isAnimeThemeId,
  payloadUsesAnimeCategoryTheme,
  stripAnimeCategoryFromVisualTheme,
  visualThemeUsesAnimeCategory,
} from '../src/lib/visualEffects';
import {
  DEFAULT_USER_PREFERENCES,
  GUEST_PREFERENCES_STORAGE_KEY,
  loadGuestPreferences,
  sanitizeVisualTheme,
  saveGuestPreferences,
  stripAnimeCategoryFromPreferences,
} from '../src/lib/preferences';
import {
  ANIME_SIDEBAR_BACKGROUNDS,
  ANIME_CHARACTER_SLOTS,
  ONE_PIECE_MAIN_BACKDROP_SRC,
  DEMON_SLAYER_MAIN_BACKDROP_SRC,
  JUJUTSU_KAISEN_MAIN_BACKDROP_SRC,
  BLACK_CLOVER_MAIN_BACKDROP_SRC,
  CHAINSAW_MAN_MAIN_BACKDROP_SRC,
  VINLAND_SAGA_MAIN_BACKDROP_SRC,
} from '../src/components/AnimeThemeEngine';

const ROOT = process.cwd();

function readJpegDimensions(buf: Buffer): { width: number; height: number } {
  assert.equal(buf[0], 0xff, 'JPEG must start with 0xFF');
  assert.equal(buf[1], 0xd8, 'JPEG must start with SOI 0xD8');
  let offset = 2;
  while (offset + 8 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1];
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = buf.readUInt16BE(offset + 5);
      const width = buf.readUInt16BE(offset + 7);
      return { width, height };
    }
    const segmentLength = buf.readUInt16BE(offset + 2);
    offset += 2 + segmentLength;
  }
  throw new Error('Could not locate SOF marker in JPEG');
}

test('personalization catalog organizes 3 Standard (#01-#03) and 8 Anime (#04-#11) styles sequentially with Elfen Lied in Anime #11', () => {
  const ids = VISUAL_EFFECT_STYLES.map((s) => s.id);
  assert.equal(ids.length, 11, 'Catalog must contain 11 visual styles');

  // Removed legacy styles stay removed (including 3D Neon and Neon Pulse)
  assert.ok(!ids.includes('minimalist' as never), 'minimalist must be removed from gallery');
  assert.ok(!ids.includes('plasma' as never), 'plasma must be removed from gallery');
  assert.ok(!ids.includes('hologram-3d' as never), 'hologram-3d must be removed from gallery');
  assert.ok(!ids.includes('electric' as never), 'electric must be removed from gallery');
  assert.ok(!ids.includes('aurora' as never), 'aurora must be removed from gallery');
  assert.ok(!ids.includes('neon-3d' as never), 'neon-3d must be removed from gallery');
  assert.ok(!ids.includes('neon-pulse' as never), 'neon-pulse must be removed from gallery');

  // Exact sequential order #01..#11: 3 standard styles first, 8 anime styles below
  assert.deepEqual(
    VISUAL_EFFECT_STYLES.map((s) => [s.order, s.category, s.id]),
    [
      [1, 'standard', 'holographic'],
      [2, 'standard', 'luxury-gold'],
      [3, 'standard', 'black-smoke'],
      [4, 'anime', 'one-piece'],
      [5, 'anime', 'jujutsu-kaisen'],
      [6, 'anime', 'demon-slayer'],
      [7, 'anime', 'black-clover'],
      [8, 'anime', 'chainsaw-man'],
      [9, 'anime', 'vinland-saga'],
      [10, 'anime', 'cyberpunk'],
      [11, 'anime', 'elfen-lied'],
    ],
    'Styles must be ordered sequentially #01-#03 Standard followed by #04-#11 Anime (ending with Elfen Lied #11)',
  );

  assert.equal(STANDARD_VISUAL_STYLES.length, 3);
  assert.equal(ANIME_VISUAL_STYLES.length, 8);

  // Retired IDs (including neon-3d and neon-pulse) sanitize safely to 'default'
  const legacySanitized = sanitizeVisualTheme({
    globalStyle: 'neon-3d' as never,
    elementStyles: {
      sidebar: 'minimalist' as never,
      panels: 'neon-pulse' as never,
      dialogs: 'hologram-3d' as never,
      borders: 'aurora' as never,
      buttons: 'plasma' as never,
    },
  });
  assert.equal(legacySanitized.globalStyle, 'default');
  assert.equal(legacySanitized.elementStyles.sidebar, 'default');
  assert.equal(legacySanitized.elementStyles.panels, 'default');
  assert.equal(legacySanitized.elementStyles.dialogs, 'default');
  assert.equal(legacySanitized.elementStyles.borders, 'default');
  assert.equal(legacySanitized.elementStyles.buttons, 'default');

  // Engine-backed AnimeThemeId guard covers all 8 Anime themes including Elfen Lied (#11)
  assert.equal(isAnimeThemeId('one-piece'), true);
  assert.equal(isAnimeThemeId('chainsaw-man'), true);
  assert.equal(isAnimeThemeId('demon-slayer'), true);
  assert.equal(isAnimeThemeId('jujutsu-kaisen'), true);
  assert.equal(isAnimeThemeId('black-clover'), true);
  assert.equal(isAnimeThemeId('vinland-saga'), true);
  assert.equal(isAnimeThemeId('cyberpunk'), true);
  assert.equal(isAnimeThemeId('elfen-lied'), true);
  assert.equal(isAnimeThemeId('black-smoke'), false);
  assert.equal(isAnimeThemeId('default'), false);

  // Anime category membership covers all 8 Anime section items including Elfen Lied #11
  for (const animeCatId of [
    'one-piece',
    'jujutsu-kaisen',
    'demon-slayer',
    'black-clover',
    'chainsaw-man',
    'vinland-saga',
    'cyberpunk',
    'elfen-lied',
  ] as const) {
    assert.equal(isAnimeCategoryStyle(animeCatId), true, `${animeCatId} must be in Anime category`);
  }
  for (const stdId of ['default', 'holographic', 'luxury-gold', 'black-smoke'] as const) {
    assert.equal(isAnimeCategoryStyle(stdId), false, `${stdId} must NOT be in Anime category`);
  }

  // Theme-level anime category detector for guest restriction enforcement
  assert.equal(visualThemeUsesAnimeCategory(DEFAULT_VISUAL_THEME), false);
  assert.equal(
    visualThemeUsesAnimeCategory({ ...DEFAULT_VISUAL_THEME, mode: 'unified', globalStyle: 'black-smoke' }),
    false,
  );
  assert.equal(
    visualThemeUsesAnimeCategory({ ...DEFAULT_VISUAL_THEME, mode: 'unified', globalStyle: 'cyberpunk' }),
    true,
  );
  assert.equal(
    visualThemeUsesAnimeCategory({ ...DEFAULT_VISUAL_THEME, mode: 'unified', globalStyle: 'elfen-lied' }),
    true,
  );
  assert.equal(
    visualThemeUsesAnimeCategory({
      ...DEFAULT_VISUAL_THEME,
      mode: 'per-element',
      elementStyles: { ...DEFAULT_VISUAL_THEME.elementStyles, sidebar: 'one-piece' },
    }),
    true,
  );
});

test('all 48 static anime artwork and character portrait files exist and are valid non-empty JPEGs', () => {
  const expectedFiles: string[] = [
    ...Object.values(ANIME_SIDEBAR_BACKGROUNDS),
    ...Object.values(ANIME_CHARACTER_SLOTS).flatMap((tabs) =>
      Object.values(tabs).map((slot) => slot.avatarSrc),
    ),
  ];

  assert.equal(expectedFiles.length, 48, 'Expected 8 sidebar backdrops + 40 character portraits');

  for (const relUrl of expectedFiles) {
    assert.ok(relUrl.startsWith('/assets/anime/'), `Asset path must be under /assets/anime/: ${relUrl}`);
    const fullPath = path.join(ROOT, 'public', relUrl.replace(/^\//, ''));
    assert.ok(fs.existsSync(fullPath), `Missing anime static asset: ${fullPath}`);
    const buf = fs.readFileSync(fullPath);
    assert.ok(buf.length > 1500, `Anime asset appears too small/corrupt: ${relUrl} (${buf.length} bytes)`);
    assert.equal(buf[0], 0xff, `Expected JPEG SOI byte 0xFF for ${relUrl}`);
    assert.equal(buf[1], 0xd8, `Expected JPEG SOI byte 0xD8 for ${relUrl}`);
  }
});

test('all 15 character slots map to the exact requested tabs and characters for each anime', () => {
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(ANIME_CHARACTER_SLOTS['one-piece']).map(([tab, s]) => [tab, s.name]),
    ),
    {
      home: 'Luffy',
      streams: 'Zoro',
      personalization: 'Sanji',
      account: 'Usopp',
      settings: 'Chopper',
    },
  );

  assert.deepEqual(
    Object.fromEntries(
      Object.entries(ANIME_CHARACTER_SLOTS['demon-slayer']).map(([tab, s]) => [tab, s.name]),
    ),
    {
      home: 'Tanjiro',
      streams: 'Zenitsu',
      personalization: 'Shinobu',
      account: 'Nezuko',
      settings: 'Inosuke',
    },
  );

  assert.deepEqual(
    Object.fromEntries(
      Object.entries(ANIME_CHARACTER_SLOTS['jujutsu-kaisen']).map(([tab, s]) => [tab, s.name]),
    ),
    {
      home: 'Yuji Itadori',
      streams: 'Satoru Gojo',
      personalization: 'Megumi Fushiguro',
      account: 'Nobara Kugisaki',
      settings: 'Sukuna',
    },
  );

  assert.deepEqual(
    Object.fromEntries(
      Object.entries(ANIME_CHARACTER_SLOTS['black-clover']).map(([tab, s]) => [tab, s.name]),
    ),
    {
      home: 'Asta',
      streams: 'Yuno',
      personalization: 'Noelle',
      account: 'Yami',
      settings: 'Mimosa',
    },
  );

  assert.deepEqual(
    Object.fromEntries(
      Object.entries(ANIME_CHARACTER_SLOTS['chainsaw-man']).map(([tab, s]) => [tab, s.name]),
    ),
    {
      home: 'Denji (Chainsaw Man)',
      streams: 'Power',
      personalization: 'Aki Hayakawa',
      account: 'Makima',
      settings: 'Kishibe',
    },
  );

  assert.deepEqual(
    Object.fromEntries(
      Object.entries(ANIME_CHARACTER_SLOTS['vinland-saga']).map(([tab, s]) => [tab, s.name]),
    ),
    {
      home: 'Thorfinn',
      streams: 'Askeladd',
      personalization: 'Canute',
      account: 'Thors',
      settings: 'Thorkell',
    },
  );

  assert.deepEqual(
    Object.fromEntries(
      Object.entries(ANIME_CHARACTER_SLOTS['cyberpunk']).map(([tab, s]) => [tab, s.name]),
    ),
    {
      home: 'David Martinez',
      streams: 'Lucy',
      personalization: 'Rebecca',
      account: 'Maine',
      settings: 'Kiwi',
    },
  );

  assert.deepEqual(
    Object.fromEntries(
      Object.entries(ANIME_CHARACTER_SLOTS['elfen-lied']).map(([tab, s]) => [tab, s.name]),
    ),
    {
      home: 'Lucy',
      streams: 'Nana',
      personalization: 'Mayu',
      account: 'Kouta',
      settings: 'Mariko',
    },
  );
});

test('CSS defines all 6 anime themes, central icon theming, GPU character animations, containment, and pause guards', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  const sidebarTsx = fs.readFileSync(path.join(ROOT, 'src/components/Sidebar.tsx'), 'utf8');
  const topBarTsx = fs.readFileSync(path.join(ROOT, 'src/components/TopActionBar.tsx'), 'utf8');

  // Pre-paint boot script supports all 6 anime styles
  assert.ok(html.includes("'one-piece': 1"), 'index.html boot script must allow one-piece');
  assert.ok(html.includes("'chainsaw-man': 1"), 'index.html boot script must allow chainsaw-man');
  assert.ok(html.includes("'demon-slayer': 1"), 'index.html boot script must allow demon-slayer');
  assert.ok(html.includes("'jujutsu-kaisen': 1"), 'index.html boot script must allow jujutsu-kaisen');
  assert.ok(html.includes("'black-clover': 1"), 'index.html boot script must allow black-clover');
  assert.ok(html.includes("'vinland-saga': 1"), 'index.html boot script must allow vinland-saga');
  assert.ok(!html.includes("'minimalist': 1"), 'index.html boot script must not retain retired minimalist');
  assert.ok(!html.includes('plasma: 1'), 'index.html boot script must not retain retired plasma');
  assert.ok(!html.includes("'hologram-3d': 1"), 'index.html boot script must not retain retired hologram-3d');
  assert.ok(!html.includes("'electric': 1"), 'index.html boot script must not retain retired electric');
  assert.ok(!html.includes('aurora: 1'), 'index.html boot script must not retain retired aurora');

  // All bespoke 3D articulated character animations + Hollow Purple highlight + cross-tab central icon theming
  for (const token of [
    '.bs-anime-main-one-piece',
    '.bs-anime-main-chainsaw-man',
    '.bs-anime-main-demon-slayer',
    '.bs-anime-main-jujutsu-kaisen',
    '.bs-anime-main-black-clover',
    '.bs-anime-main-vinland-saga',
    'html[data-bs-fx-panels="one-piece"] main .bs-fx-panel svg',
    'html[data-bs-fx-panels="chainsaw-man"] main .bs-fx-panel svg',
    'html[data-bs-fx-panels="demon-slayer"] main .bs-fx-panel svg',
    'html[data-bs-fx-panels="jujutsu-kaisen"] main .bs-fx-panel svg',
    'html[data-bs-fx-panels="black-clover"] main .bs-fx-panel svg',
    'html[data-bs-fx-panels="vinland-saga"] main .bs-fx-panel svg',
    '.bs-anime-popout-stage',
    '.bs-3d-body-luffy',
    '.bs-anim-luffy-arm',
    '.bs-3d-body-zoro',
    '.bs-anim-zoro-slash-1',
    '.bs-3d-body-sanji',
    '.bs-anim-sanji-fire-trail',
    '.bs-anim-sanji-kick-high',
    '.bs-anim-sanji-kick-mid',
    '.bs-anim-sanji-kick-low',
    '.bs-3d-body-usopp',
    '.bs-anim-usopp-ghost-move',
    '.bs-anim-usopp-ghost-bob',
    '.bs-anim-usopp-shock',
    '.bs-anim-usopp-fear',
    '.bs-anim-usopp-dread',
    '.bs-3d-body-chopper',
    '.bs-3d-body-tanjiro',
    '.bs-anim-tanjiro-water',
    '.bs-3d-body-nezuko',
    '.bs-3d-body-zenitsu',
    '.bs-anim-zenitsu-bolt',
    '.bs-3d-body-inosuke',
    '.bs-anim-inosuke-x1',
    '.bs-3d-body-muzan',
    '.bs-anim-muzan-ring-1',
    '.bs-3d-body-yuji',
    '.bs-anim-yuji-blackflash',
    '.bs-3d-body-megumi',
    '.bs-anim-megumi-wolf',
    '.bs-3d-body-nobara',
    '.bs-anim-nobara-nails',
    '.bs-3d-body-gojo',
    '.bs-anim-gojo-purple',
    '@keyframes bs-gojo-hollow-purple',
    '.bs-3d-body-sukuna',
    '[data-stage-visible="false"] .bs-anime-fx *',
    'aside[aria-hidden="true"] .bs-anime-fx *',
    'html[data-bs-page-hidden="true"] .bs-anime-fx *',
    'html[data-bs-video-active="true"] .bs-anime-fx *',
    'html[data-bs-animations="off"] .bs-anime-fx *',
    'html[data-bs-motion="off"] .bs-anime-fx *',
  ]) {
    assert.ok(css.includes(token), `src/index.css must include ${token}`);
  }

  // Retired selectors removed cleanly from index.css
  for (const retired of [
    '[data-bs-fx="minimalist"]',
    '[data-bs-fx="plasma"]',
    '[data-bs-fx="hologram-3d"]',
    '[data-bs-fx="electric"]',
    '[data-bs-fx="aurora"]',
  ]) {
    assert.ok(!css.includes(retired), `src/index.css must not contain retired style ${retired}`);
  }

  // Wiring checks: Anime backdrops sit at z-0, Sidebar mounts character squares, and official BrandMascot remains permanently intact
  assert.ok(appTsx.includes('<AnimeMainBackdrop') && appTsx.includes('theme={animeBackdropTheme}'), 'App.tsx must mount AnimeMainBackdrop');
  assert.ok(sidebarTsx.includes('<AnimeSidebarBackdrop theme={activeAnimeSidebar} />'), 'Sidebar.tsx must mount AnimeSidebarBackdrop');
  assert.ok(sidebarTsx.includes('<AnimeSidebarItemStage'), 'Sidebar.tsx must mount AnimeSidebarItemStage inside each square');
  assert.ok(topBarTsx.includes('<BrandMascot'), 'Official permanent BrandMascot must remain untouched in TopActionBar');
});

test('all 15 anime characters use 3D right-edge pop-out alignment, leftward animations, ~2s calm pauses, and preserve Sanji fire flurry + Usopp ghost scare', () => {
  const engineTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeThemeEngine.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');

  // All 15 characters across all 3 anime themes share consistent right-edge alignment & >= 3.9s cycle (action + ~2s rest pause)
  for (const [themeId, tabs] of Object.entries(ANIME_CHARACTER_SLOTS)) {
    for (const [tab, slot] of Object.entries(tabs)) {
      assert.equal(
        slot.portraitPosition,
        'right-edge',
        `${themeId} tab "${tab}" (${slot.name}) must use right-edge alignment`,
      );
      assert.ok(
        slot.cycleSeconds >= 3.9,
        `${themeId} tab "${tab}" (${slot.name}) cycleSeconds must include ~2s calm rest pause (got ${slot.cycleSeconds})`,
      );
    }
  }

  // All 15 character FX SVGs project strictly right-to-left
  const leftDirMatches = engineTsx.match(/^\s+data-anim-direction="left"$/gm) ?? [];
  assert.equal(leftDirMatches.length, 15, 'All 15 anime character FX SVGs must declare leftward animation direction');

  // 3D articulated pop-out figure & IntersectionObserver offscreen visibility guard exist
  assert.ok(engineTsx.includes('data-3d-popout="true"'), 'AnimeThemeEngine must render 3D pop-out character figures');
  assert.ok(engineTsx.includes('IntersectionObserver'), 'AnimeSidebarItemStage must pause offscreen animations via IntersectionObserver');
  assert.ok(engineTsx.includes('data-stage-visible'), 'AnimeSidebarItemStage must expose data-stage-visible attribute');

  // Luffy arm stretches from right edge toward left
  assert.ok(css.includes('.bs-anim-luffy-arm {\n  transform-origin: right center;'), 'Luffy arm must anchor on right and extend leftward');

  // Sanji rapid fire-kick flurry (high, mid, low + fire aura) + ~2s rest pause
  assert.ok(engineTsx.includes('bs-anim-sanji-fire-trail'), 'Sanji must include blazing fire aura trail');
  assert.ok(engineTsx.includes('bs-anim-sanji-kick-high'), 'Sanji must include rapid high fire kick');
  assert.ok(engineTsx.includes('bs-anim-sanji-kick-mid'), 'Sanji must include rapid mid fire kick');
  assert.ok(engineTsx.includes('bs-anim-sanji-kick-low'), 'Sanji must include rapid low fire kick');
  assert.ok(css.includes('bs-sanji-kick-high 3.9s'), 'Sanji flurry must run rapid multi-kick sequence followed by ~2s calm pause');

  // Usopp comedic ghost encounter + expressive scare, with ZERO slingshot remnants
  assert.ok(engineTsx.includes('bs-anim-usopp-ghost-move'), 'Usopp must include creeping ghost approaching from the left');
  assert.ok(engineTsx.includes('bs-anim-usopp-shock'), 'Usopp must include startle shock burst');
  assert.ok(engineTsx.includes('bs-anim-usopp-fear'), 'Usopp must include expressive panic/fear cues');
  assert.ok(engineTsx.includes('bs-anim-usopp-dread'), 'Usopp figure must include expressive dread reaction');
  for (const removed of [
    'bs-anim-usopp-sling',
    'bs-anim-usopp-band-rest',
    'bs-anim-usopp-band-pull',
    'bs-anim-usopp-muzzle',
    'bs-anim-usopp-shot',
    'bs-anim-usopp-pop',
  ]) {
    assert.ok(!engineTsx.includes(removed), `AnimeThemeEngine.tsx must not retain removed slingshot element ${removed}`);
    assert.ok(!css.includes(removed), `src/index.css must not retain removed slingshot CSS ${removed}`);
  }

  // One Piece sidebar backdrop framed lower in the sidebar so menu items do not obscure crew faces
  assert.ok(engineTsx.includes('top-[30%] bottom-0'), 'One Piece sidebar backdrop must be positioned lower in the sidebar');

  // All 8 anime sidebars support 3D pop-out overflow & strict left text reservation
  for (const themeId of ['one-piece', 'chainsaw-man', 'demon-slayer', 'jujutsu-kaisen', 'black-clover', 'vinland-saga', 'cyberpunk', 'elfen-lied'] as const) {
    assert.ok(
      css.includes(`html[data-bs-fx-sidebar="${themeId}"] aside.bs-fx-sidebar .bs-sidebar-item`),
      `${themeId} sidebar items must define expanded 3D animation room and label clearance`,
    );
  }
});

test('bespoke original BLACK STREAM anime logos exist for all 8 themes and are wired across sidebar, hero, footer, and personalization gallery', () => {
  const logoTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeBrandLogo.tsx'), 'utf8');
  const sidebarTsx = fs.readFileSync(path.join(ROOT, 'src/components/Sidebar.tsx'), 'utf8');
  const homeTsx = fs.readFileSync(path.join(ROOT, 'src/views/HomeView.tsx'), 'utf8');
  const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  const personalizationTsx = fs.readFileSync(path.join(ROOT, 'src/views/PersonalizationView.tsx'), 'utf8');

  // Logo component defines all 8 bespoke anime styles keeping exact BLACK STREAM brand text
  assert.ok(logoTsx.includes("theme === 'one-piece'"), 'AnimeBrandLogo must define bespoke One Piece logo');
  assert.ok(logoTsx.includes("theme === 'chainsaw-man'"), 'AnimeBrandLogo must define bespoke Chainsaw Man logo');
  assert.ok(logoTsx.includes("theme === 'demon-slayer'"), 'AnimeBrandLogo must define bespoke Demon Slayer logo');
  assert.ok(logoTsx.includes("theme === 'black-clover'"), 'AnimeBrandLogo must define bespoke Black Clover logo');
  assert.ok(logoTsx.includes("theme === 'vinland-saga'"), 'AnimeBrandLogo must define bespoke Vinland Saga logo');
  assert.ok(logoTsx.includes("theme === 'cyberpunk'"), 'AnimeBrandLogo must define bespoke Cyberpunk: Edgerunners logo');
  assert.ok(logoTsx.includes("theme === 'elfen-lied'"), 'AnimeBrandLogo must define bespoke Elfen Lied logo');
  assert.ok(logoTsx.includes('bs-anime-brand-logo'), 'AnimeBrandLogo must include semantic logo class');
  assert.ok(logoTsx.includes('aria-label="BLACK STREAM"'), 'AnimeBrandLogo must preserve exact BLACK STREAM label');
  assert.equal(
    (logoTsx.match(/<title>BLACK STREAM<\/title>/g) ?? []).length,
    8,
    'All 8 anime themes must declare exact BLACK STREAM title',
  );
  assert.equal(
    (logoTsx.match(/data-custom-anime-lettering="true"/g) ?? []).length,
    8,
    'All 8 anime themes must render custom hand-drawn anime lettering',
  );
  assert.ok(!logoTsx.includes('<text'), 'AnimeBrandLogo must never fall back to plain SVG <text> fonts');

  // Wired cleanly into Sidebar, HomeView hero, App footer, and PersonalizationView preview/gallery
  assert.ok(sidebarTsx.includes('<AnimeBrandLogo theme={activeAnimeSidebar} size="sidebar" />'), 'Sidebar desktop header must render AnimeBrandLogo');
  assert.ok(sidebarTsx.includes('<AnimeBrandLogo theme={activeAnimeSidebar} size="mobile" />'), 'Sidebar mobile header must render AnimeBrandLogo');
  assert.ok(homeTsx.includes('<AnimeBrandLogo theme={animeTheme} size="hero" />'), 'HomeView hero must render AnimeBrandLogo');
  assert.ok(appTsx.includes('<AnimeBrandLogo theme={activeAnimeTheme} size="footer" />'), 'App footer must render AnimeBrandLogo');
  assert.ok(personalizationTsx.includes('<AnimeBrandLogo theme={previewAnimeSidebar} size="compact" />'), 'Personalization preview must render AnimeBrandLogo');
  assert.ok(personalizationTsx.includes('<AnimeBrandLogo theme={animeStyleId} size="compact" />'), 'Personalization gallery cards must render AnimeBrandLogo');
});

test('One Piece uses original Palette icon with distinct gold accent for Personalização (never gear) and zoomed-out uncropped crew backdrop framing', () => {
  const sidebarTsx = fs.readFileSync(path.join(ROOT, 'src/components/Sidebar.tsx'), 'utf8');
  const engineTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeThemeEngine.tsx'), 'utf8');

  // Personalização preserves original Palette icon and never reuses Settings gear; Settings remains intact
  assert.ok(
    sidebarTsx.includes("id: 'personalization'") && sidebarTsx.includes('icon: Palette'),
    'Personalização must keep the original Palette icon',
  );
  assert.ok(
    sidebarTsx.includes("id: 'settings'") && sidebarTsx.includes('icon: Settings'),
    'Configurações must keep its original Settings gear icon untouched',
  );
  assert.ok(
    sidebarTsx.includes("activeAnimeSidebar === 'one-piece' && item.id === 'personalization'"),
    'One Piece must apply a distinct color specifically to Personalização',
  );
  assert.ok(
    sidebarTsx.includes("'#FACC15'") && sidebarTsx.includes('palette-one-piece'),
    'One Piece Personalização icon must use Treasure Gold #FACC15 accent',
  );

  // One Piece sidebar backdrop uses zoomed-out object-contain framing so every crew member face is visible
  assert.ok(
    engineTsx.includes('data-framing="zoom-out-crew"'),
    'One Piece sidebar backdrop must declare zoom-out-crew framing',
  );
  assert.ok(
    engineTsx.includes('bs-anime-sidebar-img-one-piece max-w-full max-h-full w-auto h-auto object-contain object-center'),
    'One Piece sidebar crew image must use zoomed-out object-contain framing without cropping faces',
  );
});

test('sidebar labels never clip (Personalização/Configurações complete), collapsed expand button clears Reclamações at all desktop widths, and One Piece renders ONLY authentic reference characters', () => {
  const sidebarTsx = fs.readFileSync(path.join(ROOT, 'src/components/Sidebar.tsx'), 'utf8');
  const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  const topBarTsx = fs.readFileSync(path.join(ROOT, 'src/components/TopActionBar.tsx'), 'utf8');
  const engineTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeThemeEngine.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  const personalizationTsx = fs.readFileSync(path.join(ROOT, 'src/views/PersonalizationView.tsx'), 'utf8');

  // Expanded desktop sidebar provides generous width (284px) and zero label truncation
  assert.ok(sidebarTsx.includes('md:w-[284px]'), 'Desktop sidebar must use 284px width to accommodate full labels and character art');
  assert.ok(appTsx.includes("sidebarCollapsed ? 'md:pl-0' : 'md:pl-[284px]'"), 'App main container must align cleanly with 284px expanded sidebar');
  assert.ok(!css.includes('max-width: 112px'), 'src/index.css must NOT impose 112px max-width that cuts Personalização and Configurações');
  assert.ok(css.includes('max-width: none;'), 'Anime sidebar label containers must allow full unclipped menu text');
  assert.ok(
    sidebarTsx.includes('<span className="whitespace-nowrap">{item.label}</span>'),
    'Desktop sidebar menu item labels must not use truncate class',
  );
  assert.ok(
    !personalizationTsx.includes('max-w-[106px]'),
    'Personalization simulated sidebar preview must not clip labels at 106px',
  );

  // Collapsed sidebar "Menu" button occupies its own dedicated flex slot beside "Reclamações" (never fixed/overlapping)
  assert.ok(
    topBarTsx.includes('data-testid="expand-sidebar-button"') &&
      topBarTsx.includes('onExpandSidebar') &&
      topBarTsx.includes('gap-2.5 sm:gap-3'),
    'TopActionBar must render the collapsed Menu expand button in its own dedicated flex slot next to Reclamações',
  );
  assert.ok(
    appTsx.includes('onExpandSidebar={handleToggleSidebar}') &&
      !appTsx.includes('fixed top-4 left-4'),
    'App.tsx must wire onExpandSidebar to TopActionBar without a fixed floating overlay button',
  );

  // One Piece and Jujutsu Kaisen replace old drawn figures exclusively with user-reference artwork
  assert.ok(
    engineTsx.includes("const isRefArtTheme = theme === 'one-piece' || theme === 'jujutsu-kaisen';") &&
      engineTsx.includes('JUJUTSU_REF_OBJECT_POSITIONS') &&
      engineTsx.includes('data-reference-character="true"') &&
      engineTsx.includes('data-character-source="user-reference"') &&
      engineTsx.includes('bs-op-ref-char-img'),
    'One Piece and Jujutsu Kaisen menu items must render authentic user-reference character artwork cleanly on the right',
  );
  assert.ok(
    css.includes('.bs-op-ref-char-img'),
    'src/index.css must define non-distorting subtle breathing animation for reference characters',
  );
});

test('One Piece uses bespoke hand-drawn BLACK STREAM anime title logo and replaces ONLY central panel 3D backdrop with the uncropped attached image', () => {
  const logoTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeBrandLogo.tsx'), 'utf8');
  const engineTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeThemeEngine.tsx'), 'utf8');
  const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');

  // 1. Bespoke hand-drawn One Piece BLACK STREAM anime logo (custom vector paths, zero generic font <text> in One Piece branch)
  const onePieceLogoSection = logoTsx.slice(
    logoTsx.indexOf("if (theme === 'one-piece')"),
    logoTsx.indexOf("if (theme === 'demon-slayer')"),
  );
  assert.ok(
    onePieceLogoSection.includes('data-custom-anime-lettering="true"'),
    'One Piece logo must declare custom hand-drawn anime lettering',
  );
  assert.ok(
    onePieceLogoSection.includes('aria-label="BLACK STREAM"') &&
      onePieceLogoSection.includes('<title>BLACK STREAM</title>'),
    'One Piece logo must preserve exact BLACK STREAM brand identity',
  );
  assert.ok(
    onePieceLogoSection.includes('blueLettersPath') && onePieceLogoSection.includes('heroTPath'),
    'One Piece logo must render custom-drawn vector letterforms and crimson hero centerpiece',
  );
  assert.ok(
    !onePieceLogoSection.includes('<text'),
    'One Piece logo must use bespoke drawn vector glyphs rather than plain SVG <text> fonts',
  );

  // 2. Reconstructed 16:9 widescreen central backdrop image exists as a valid JPEG and is mounted cleanly without blurred duplicates
  assert.equal(
    ONE_PIECE_MAIN_BACKDROP_SRC,
    '/assets/anime/one-piece/main-backdrop-wide.jpg',
  );
  const fullImgPath = path.join(ROOT, 'public', ONE_PIECE_MAIN_BACKDROP_SRC.replace(/^\//, ''));
  assert.ok(fs.existsSync(fullImgPath), `Missing widescreen One Piece central backdrop image: ${fullImgPath}`);
  const imgBuf = fs.readFileSync(fullImgPath);
  assert.ok(imgBuf.length > 50_000, 'Widescreen One Piece central backdrop image must be non-empty');
  assert.equal(imgBuf[0], 0xff);
  assert.equal(imgBuf[1], 0xd8);

  // Exclusively aligned to central panel (offsets 284px when sidebar expanded) as a single clean widescreen cover image
  assert.ok(
    engineTsx.includes('data-backdrop-mode="widescreen-cover"') &&
      engineTsx.includes('data-framing="widescreen-full"') &&
      engineTsx.includes('data-image-source="reconstructed-widescreen"') &&
      engineTsx.includes('absolute inset-0 w-full h-full object-cover object-center') &&
      !engineTsx.includes('data-layer="blurred-fill"'),
    'One Piece central panel backdrop must render the single reconstructed widescreen image edge-to-edge without blurred duplicates',
  );
  assert.ok(
    appTsx.includes('sidebarOffset={isShellTab && !sidebarCollapsed}') &&
      engineTsx.includes("sidebarOffset ? 'md:left-[284px]' : 'md:left-0'"),
    'One Piece central panel backdrop must align exclusively to the central panel area',
  );
  assert.ok(
    css.includes('.bs-anime-main-one-piece[data-backdrop-mode="widescreen-cover"]'),
    'src/index.css must prevent width:100% overflow when One Piece central backdrop uses left/right insets',
  );
});

test('Jujutsu Kaisen frames sidebar faces below menu items, removes overlaid 3D menu FX, mounts widescreen main backdrop, and uses bespoke hand-drawn BLACK STREAM logo', () => {
  const logoTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeBrandLogo.tsx'), 'utf8');
  const engineTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeThemeEngine.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');

  // 1. Sidebar backdrop keeps the exact original file and frames all 4 faces clearly below menu items
  assert.equal(
    ANIME_SIDEBAR_BACKGROUNDS['jujutsu-kaisen'],
    '/assets/anime/jujutsu-kaisen/sidebar.jpg',
  );
  assert.ok(
    engineTsx.includes('isJujutsu || isDemonSlayer') &&
      engineTsx.includes('data-framing="faces-below-menu"') &&
      engineTsx.includes('bs-anime-sidebar-img-${theme}') &&
      engineTsx.includes("top-[43%] ${isDemonSlayer ? 'bottom-[8%]' : 'bottom-[9%]'}"),
    'Jujutsu Kaisen sidebar backdrop must position faces cleanly below the 5 menu items without cropping',
  );

  // 2. Jujutsu Kaisen menu items use ONLY authentic reference artwork + subtle breathing (zero overlaid CharacterSignatureFx)
  const refArtBranch = engineTsx.slice(
    engineTsx.indexOf('if (isRefArtTheme)'),
    engineTsx.indexOf('/* Layer 1: Clipped interior backdrop'),
  );
  assert.ok(
    refArtBranch.includes('bs-op-ref-char-img') && !refArtBranch.includes('<CharacterSignatureFx'),
    'Jujutsu Kaisen menu items must NOT overlay heavy 3D CharacterSignatureFx over reference characters',
  );

  // 3. New widescreen 16:9 Jujutsu Kaisen main backdrop exists and fills the central panel cleanly
  assert.equal(
    JUJUTSU_KAISEN_MAIN_BACKDROP_SRC,
    '/assets/anime/jujutsu-kaisen/main-backdrop-wide.jpg',
  );
  const jjkMainPath = path.join(ROOT, 'public', JUJUTSU_KAISEN_MAIN_BACKDROP_SRC.replace(/^\//, ''));
  assert.ok(fs.existsSync(jjkMainPath), `Missing widescreen Jujutsu Kaisen main backdrop: ${jjkMainPath}`);
  const jjkBuf = fs.readFileSync(jjkMainPath);
  assert.ok(jjkBuf.length > 50_000, 'Widescreen Jujutsu Kaisen main backdrop must be non-empty');
  assert.equal(jjkBuf[0], 0xff);
  assert.equal(jjkBuf[1], 0xd8);
  assert.ok(
    engineTsx.includes('JUJUTSU_KAISEN_MAIN_BACKDROP_SRC') &&
      engineTsx.includes('data-backdrop-mode="widescreen-cover"') &&
      css.includes('.bs-anime-main-jujutsu-kaisen[data-backdrop-mode="widescreen-cover"]'),
    'Jujutsu Kaisen main panel backdrop must render full-bleed widescreen cover without horizontal overflow',
  );

  // 4. Bespoke hand-drawn Jujutsu Kaisen BLACK STREAM anime logo (zero generic <text> elements)
  const jjkLogoSection = logoTsx.slice(
    logoTsx.indexOf('/* ---- JUJUTSU KAISEN'),
  );
  assert.ok(
    jjkLogoSection.includes('data-custom-anime-lettering="true"') &&
      jjkLogoSection.includes('aria-label="BLACK STREAM"') &&
      jjkLogoSection.includes('<title>BLACK STREAM</title>') &&
      jjkLogoSection.includes('jjkBlackPath') &&
      jjkLogoSection.includes('jjkStreamPath') &&
      !jjkLogoSection.includes('<text'),
    'Jujutsu Kaisen logo must render bespoke hand-drawn BLACK STREAM anime lettering with zero generic <text>',
  );
});

test('Kimetsu no Yaiba frames sidebar characters below menu items, mounts 5 reference characters in 3D volumetric stage, uses 16:9 widescreen main backdrop, and renders bespoke hand-drawn BLACK STREAM logo', () => {
  const logoTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeBrandLogo.tsx'), 'utf8');
  const engineTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeThemeEngine.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');

  // 1. Sidebar backdrop keeps original file and frames all 4 faces clearly below menu items
  assert.equal(
    ANIME_SIDEBAR_BACKGROUNDS['demon-slayer'],
    '/assets/anime/demon-slayer/sidebar.jpg',
  );
  assert.ok(
    engineTsx.includes("const isDemonSlayer = theme === 'demon-slayer';") &&
      engineTsx.includes('isJujutsu || isDemonSlayer') &&
      engineTsx.includes('data-framing="faces-below-menu"') &&
      engineTsx.includes('bs-anime-sidebar-img-${theme}') &&
      engineTsx.includes("top-[43%] ${isDemonSlayer ? 'bottom-[8%]' : 'bottom-[9%]'}"),
    'Kimetsu no Yaiba sidebar backdrop must keep the original artwork and frame all 4 faces below menu items',
  );

  // 2. Five authentic reference characters with 3D volumetric perspective stage & perimeter elemental FX
  assert.ok(
    engineTsx.includes('data-3d-ref-stage="true"') &&
      engineTsx.includes('bs-ds-3d-stage') &&
      engineTsx.includes('bs-ds-3d-char-card') &&
      engineTsx.includes('DemonSlayer3DPerimeterFx') &&
      css.includes('.bs-ds-3d-stage') &&
      css.includes('.bs-ds-3d-char-card') &&
      css.includes('@keyframes bs-ds-3d-parallax'),
    'Kimetsu no Yaiba menu items must render authentic reference characters inside a 3D volumetric animated stage',
  );

  // 3. New 16:9 widescreen main backdrop exists and is styled cleanly
  assert.equal(
    DEMON_SLAYER_MAIN_BACKDROP_SRC,
    '/assets/anime/demon-slayer/main-backdrop-wide.jpg',
  );
  const dsMainPath = path.join(ROOT, 'public', DEMON_SLAYER_MAIN_BACKDROP_SRC.replace(/^\//, ''));
  assert.ok(fs.existsSync(dsMainPath), `Missing widescreen Kimetsu no Yaiba main backdrop: ${dsMainPath}`);
  const dsBuf = fs.readFileSync(dsMainPath);
  assert.ok(dsBuf.length > 50_000, 'Widescreen Kimetsu no Yaiba main backdrop must be non-empty');
  assert.equal(dsBuf[0], 0xff);
  assert.equal(dsBuf[1], 0xd8);
  assert.ok(
    engineTsx.includes('DEMON_SLAYER_MAIN_BACKDROP_SRC') &&
      css.includes('.bs-anime-main-demon-slayer[data-backdrop-mode="widescreen-cover"]'),
    'Kimetsu no Yaiba main panel backdrop must render full-bleed widescreen cover without horizontal overflow',
  );

  // 4. Bespoke authentic Kimetsu no Yaiba calligraphic BLACK STREAM logo (zero invented tsuba/waves/flames/petals, zero <text>)
  const dsLogoSection = logoTsx.slice(
    logoTsx.indexOf("if (theme === 'demon-slayer')"),
    logoTsx.indexOf('/* ---- CHAINSAW MAN'),
  );
  assert.ok(
    dsLogoSection.includes('data-custom-anime-lettering="true"') &&
      dsLogoSection.includes('aria-label="BLACK STREAM"') &&
      dsLogoSection.includes('<title>BLACK STREAM</title>') &&
      dsLogoSection.includes('dsBlackPath') &&
      dsLogoSection.includes('dsStreamPath') &&
      !dsLogoSection.includes('tsubaGrad') &&
      !dsLogoSection.includes('waterGrad') &&
      !dsLogoSection.includes('flameGrad') &&
      !dsLogoSection.includes('<text'),
    'Kimetsu no Yaiba logo must render pure calligraphic BLACK STREAM anime typography with zero invented emblems or <text>',
  );
});

test('Black Clover replaces Personalização 9 (Aurora), frames sidebar characters below menu items, mounts 5 reference characters in 3D volumetric stage, uses 16:9 widescreen Black Bull main backdrop, and renders bespoke gothic-fantasy BLACK STREAM logo', () => {
  const logoTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeBrandLogo.tsx'), 'utf8');
  const engineTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeThemeEngine.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');

  // 1. Sidebar backdrop restores original Black Clover portrait framing below the 5 menu items
  assert.equal(
    ANIME_SIDEBAR_BACKGROUNDS['black-clover'],
    '/assets/anime/black-clover/sidebar.jpg',
  );
  assert.ok(
    engineTsx.includes("const isBlackClover = theme === 'black-clover';") &&
      engineTsx.includes('isJujutsu || isDemonSlayer || isBlackClover') &&
      engineTsx.includes("top-[42%] bottom-[7%]") &&
      engineTsx.includes("-translate-y-[25%]"),
    'Black Clover sidebar backdrop must preserve its original non-miniature framing below the 5 menu items',
  );

  // 2. Five authentic reference characters (Asta, Yuno, Noelle, Yami, Mimosa) standardized to Asta scale inside 3D volumetric stage + Black Clover magic FX
  assert.ok(
    engineTsx.includes('BLACK_CLOVER_REF_OBJECT_POSITIONS') &&
      engineTsx.includes('const useFullFaceContain = isBlackClover;') &&
      engineTsx.includes("data-full-face-contain={useFullFaceContain ? 'true' : undefined}") &&
      engineTsx.includes("useFullFaceContain ? 'bs-bc-asta-3d-card' : 'bs-ds-3d-char-card'") &&
      engineTsx.includes("useFullFaceContain ? 'object-contain' : 'object-cover'") &&
      engineTsx.includes('BlackClover3DPerimeterFx') &&
      css.includes('.bs-bc-asta-3d-card') &&
      css.includes('@keyframes bs-bc-asta-3d-parallax') &&
      css.includes('.bs-bc-fx-antimagic') &&
      css.includes('.bs-bc-fx-wind') &&
      css.includes('.bs-bc-fx-water') &&
      css.includes('.bs-bc-fx-darkslash') &&
      css.includes('.bs-bc-fx-flora'),
    'All 5 Black Clover menu characters must preserve Asta-matched full-face contain scale, 3D animation, and character-matched magic FX',
  );

  // 2b. All 5 menu rectangles share standardized Black Bulls metallic gold borders (active & inactive identical, zero green border)
  const bcSidebarSection = css.slice(
    css.indexOf('/* 9. BLACK CLOVER — Standardized Black Bulls Metallic Gold Borders'),
    css.indexOf('/* 11. BLACK SMOKE'),
  );
  assert.ok(
    bcSidebarSection.includes('html[data-bs-fx-sidebar="black-clover"] .bs-sidebar-item,') &&
      bcSidebarSection.includes('html[data-bs-fx-sidebar="black-clover"] .bs-sidebar-item[data-active="true"],') &&
      bcSidebarSection.includes('border: 1.5px solid #d4b97c;') &&
      !bcSidebarSection.includes('rgba(52, 211, 153') &&
      !bcSidebarSection.includes('rgba(16, 185, 129'),
    'All 5 Black Clover menu rectangles must share the exact same metallic gold border with zero green active border',
  );

  // 2c. All Black Clover sidebar & main-tab buttons use Black Bulls obsidian black & metallic gold (zero green/emerald remnants)
  const bcPanelBtnSection = css.slice(
    css.indexOf('9. BLACK CLOVER — Black Bulls (Touros Negros) Obsidian Black & Metallic Gold'),
    css.indexOf('11. BLACK SMOKE — Deep Obsidian'),
  );
  assert.ok(
    bcPanelBtnSection.includes('html[data-bs-fx-buttons="black-clover"] .bs-fx-btn,') &&
      bcPanelBtnSection.includes('html[data-bs-fx-sidebar="black-clover"] aside.bs-fx-sidebar .bs-fx-btn,') &&
      bcPanelBtnSection.includes('border: 1.5px solid #d4b97c !important;') &&
      bcPanelBtnSection.includes('button[class*="bg-emerald-"]') &&
      !bcPanelBtnSection.includes('rgba(6, 95, 70') &&
      !bcPanelBtnSection.includes('rgba(16, 185, 129') &&
      !bcPanelBtnSection.includes('rgba(52, 211, 153') &&
      !bcPanelBtnSection.includes('#34d399'),
    'Black Clover buttons across sidebar and all main tabs must use Black Bulls black-and-gold with zero green',
  );
  const bcCatalogEntry = VISUAL_EFFECT_STYLES.find((s) => s.id === 'black-clover');
  assert.equal(bcCatalogEntry?.defaultPrimary, '#DEC78D', 'Black Clover defaultPrimary must be Black Bulls metallic gold');
  assert.equal(bcCatalogEntry?.defaultSecondary, '#816E4F', 'Black Clover defaultSecondary must be Black Bulls antique bronze');

  // 3. New 16:9 widescreen Black Bull main backdrop exists as a valid JPEG and is mounted cleanly
  assert.equal(
    BLACK_CLOVER_MAIN_BACKDROP_SRC,
    '/assets/anime/black-clover/main-backdrop-wide.jpg',
  );
  const bcMainPath = path.join(ROOT, 'public', BLACK_CLOVER_MAIN_BACKDROP_SRC.replace(/^\//, ''));
  assert.ok(fs.existsSync(bcMainPath), `Missing widescreen Black Clover main backdrop: ${bcMainPath}`);
  const bcBuf = fs.readFileSync(bcMainPath);
  assert.ok(bcBuf.length > 50_000, 'Widescreen Black Clover main backdrop must be non-empty');
  assert.equal(bcBuf[0], 0xff);
  assert.equal(bcBuf[1], 0xd8);
  assert.ok(
    engineTsx.includes('BLACK_CLOVER_MAIN_BACKDROP_SRC') &&
      css.includes('.bs-anime-main-black-clover[data-backdrop-mode="widescreen-cover"]'),
    'Black Clover main panel backdrop must render full-bleed widescreen cover without horizontal overflow',
  );

  // 4. Rebuilt Black Bulls BLACK STREAM logo: stylized black/gold bull-head emblem + custom black/gold typography, zero five-leaf clover, zero <text>
  const bcLogoSection = logoTsx.slice(
    logoTsx.indexOf("if (theme === 'black-clover')"),
    logoTsx.indexOf('/* ---- VINLAND SAGA'),
  );
  assert.ok(
    bcLogoSection.includes('data-anime-logo="black-clover"') &&
      bcLogoSection.includes('data-black-bulls-emblem="true"') &&
      bcLogoSection.includes('data-emblem="black-bulls-head"') &&
      bcLogoSection.includes('data-custom-anime-lettering="true"') &&
      bcLogoSection.includes('aria-label="BLACK STREAM"') &&
      bcLogoSection.includes('<title>BLACK STREAM</title>') &&
      bcLogoSection.includes('bcBlackPath') &&
      bcLogoSection.includes('bcStreamPath') &&
      bcLogoSection.includes('obsidianFaceGrad') &&
      bcLogoSection.includes('goldRimGrad') &&
      !bcLogoSection.includes('Five-Leaf Clover') &&
      !bcLogoSection.includes('#10B981') &&
      !bcLogoSection.includes('<text'),
    'Black Clover logo must render the rebuilt Black Bulls black/gold emblem and custom BLACK STREAM typography with zero five-leaf clover and zero <text>',
  );
});

test('Chainsaw Man replaces Personalização 5 (Plasma), mounts 5 authentic characters with 3D FX, unblurred sidebar backdrop, 16:9 Denji & Pochita main backdrop, dark crimson palette, and bespoke typographic BLACK STREAM logo', () => {
  const logoTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeBrandLogo.tsx'), 'utf8');
  const engineTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeThemeEngine.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');

  // 1. Sidebar backdrop uses unblurred Chainsaw Man artwork framed cleanly below the 5 menu items
  assert.equal(
    ANIME_SIDEBAR_BACKGROUNDS['chainsaw-man'],
    '/assets/anime/chainsaw-man/sidebar.jpg',
  );
  assert.ok(
    engineTsx.includes("const isChainsawMan = theme === 'chainsaw-man';") &&
      engineTsx.includes('data-no-blur="true"') &&
      engineTsx.includes('bs-anime-sidebar-img-${theme}') &&
      engineTsx.includes('md:top-[246px]'),
    'Chainsaw Man sidebar backdrop must render unblurred artwork positioned below the 5 menu items',
  );

  // 2. Five authentic reference characters (Denji, Power, Aki, Makima, Kishibe) in 3D stage + bespoke Chainsaw Man FX
  assert.ok(
    engineTsx.includes('ChainsawMan3DPerimeterFx') &&
      css.includes('.bs-csm-fx-chainsaw') &&
      css.includes('.bs-csm-fx-blood') &&
      css.includes('.bs-csm-fx-curse') &&
      css.includes('.bs-csm-fx-control') &&
      css.includes('.bs-csm-fx-hunter') &&
      css.includes('@keyframes bs-csm-control-pulse'),
    'Chainsaw Man menu items must mount all 5 reference characters with bespoke character-matched 3D FX',
  );

  // 3. Dark black + blood crimson red visual identity across menu rectangles, buttons, panels, and borders
  assert.ok(
    css.includes('html[data-bs-fx-sidebar="chainsaw-man"] .bs-sidebar-item,') &&
      css.includes('html[data-bs-fx-buttons="chainsaw-man"] .bs-fx-btn,') &&
      css.includes('html[data-bs-fx-borders="chainsaw-man"] .bs-fx-border') &&
      css.includes('.bs-anime-main-chainsaw-man[data-backdrop-mode="widescreen-cover"]'),
    'Chainsaw Man CSS must style sidebar rectangles, buttons, panels, borders, and widescreen backdrop in dark obsidian & crimson red',
  );
  const csmCatalogEntry = VISUAL_EFFECT_STYLES.find((s) => s.id === 'chainsaw-man');
  assert.equal(csmCatalogEntry?.order, 8, 'Chainsaw Man must occupy slot 8 inside the Anime section');
  assert.equal(csmCatalogEntry?.category, 'anime');
  assert.equal(csmCatalogEntry?.defaultPrimary, '#DC2626', 'Chainsaw Man defaultPrimary must be blood crimson #DC2626');

  // 4. 16:9 widescreen Denji & Pochita main backdrop exists as a valid JPEG and is mounted cleanly
  assert.equal(
    CHAINSAW_MAN_MAIN_BACKDROP_SRC,
    '/assets/anime/chainsaw-man/main-backdrop-wide.jpg',
  );
  const csmMainPath = path.join(ROOT, 'public', CHAINSAW_MAN_MAIN_BACKDROP_SRC.replace(/^\//, ''));
  assert.ok(fs.existsSync(csmMainPath), `Missing widescreen Chainsaw Man main backdrop: ${csmMainPath}`);
  const csmBuf = fs.readFileSync(csmMainPath);
  assert.ok(csmBuf.length > 50_000, 'Widescreen Chainsaw Man main backdrop must be non-empty');
  assert.equal(csmBuf[0], 0xff);
  assert.equal(csmBuf[1], 0xd8);
  assert.ok(
    engineTsx.includes('CHAINSAW_MAN_MAIN_BACKDROP_SRC'),
    'AnimeThemeEngine must mount CHAINSAW_MAN_MAIN_BACKDROP_SRC in widescreen cover mode',
  );

  // 5. Bespoke typographic Chainsaw Man BLACK STREAM logo (hand-cut jagged crimson/black manga paths, zero <text>, zero invented symbols)
  const csmLogoSection = logoTsx.slice(
    logoTsx.indexOf("if (theme === 'chainsaw-man')"),
    logoTsx.indexOf('/* ---- BLACK CLOVER'),
  );
  assert.ok(
    csmLogoSection.includes('data-anime-logo="chainsaw-man"') &&
      csmLogoSection.includes('data-custom-anime-lettering="true"') &&
      csmLogoSection.includes('aria-label="BLACK STREAM"') &&
      csmLogoSection.includes('<title>BLACK STREAM</title>') &&
      csmLogoSection.includes('csmBlackPath') &&
      csmLogoSection.includes('csmStreamPath') &&
      !csmLogoSection.includes('<text'),
    'Chainsaw Man logo must render bespoke typographic BLACK STREAM manga lettering with zero generic <text>',
  );
});

test('Vinland Saga is added as Personalização 12 without replacing any existing theme, with 5 authentic characters, 3D Nordic FX, unblurred sidebar artwork, 16:9 Thorfinn backdrop, and bespoke chiseled BLACK STREAM logo', () => {
  const logoTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeBrandLogo.tsx'), 'utf8');
  const engineTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeThemeEngine.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');

  // 1. Sidebar backdrop uses unblurred Vinland Saga artwork framed cleanly below the 5 menu items
  assert.equal(
    ANIME_SIDEBAR_BACKGROUNDS['vinland-saga'],
    '/assets/anime/vinland-saga/sidebar.jpg',
  );
  assert.ok(
    engineTsx.includes("const isVinlandSaga = theme === 'vinland-saga';") &&
      engineTsx.includes('data-no-blur="true"') &&
      engineTsx.includes('md:top-[262px]'),
    'Vinland Saga sidebar backdrop must render unblurred artwork framed cleanly below the 5 menu items',
  );

  // 2. Five authentic reference characters (Thorfinn, Askeladd, Canute, Thors, Thorkell) with bespoke 3D Nordic FX & razor-sharp HD rendering
  assert.ok(
    engineTsx.includes('VinlandSaga3DPerimeterFx') &&
      engineTsx.includes('const useHdSharpStage = isVinlandSaga || isChainsawMan || isCyberpunk || isElfenLied;') &&
      engineTsx.includes("data-hd-sharp={useHdSharpStage ? 'true' : undefined}") &&
      engineTsx.includes("useHdSharpStage ? 'bs-vs-hd-3d-stage' : 'bs-ds-3d-stage'") &&
      engineTsx.includes("useHdSharpStage\n              ? 'bs-vs-hd-3d-card'") &&
      engineTsx.includes('bs-vs-hd-portrait-img object-cover') &&
      css.includes('.bs-vs-hd-3d-stage') &&
      css.includes('.bs-vs-hd-3d-card') &&
      css.includes('.bs-vs-hd-portrait-img') &&
      css.includes('@keyframes bs-vs-hd-3d-parallax') &&
      css.includes('.bs-vs-fx-daggers') &&
      css.includes('.bs-vs-fx-ashen') &&
      css.includes('.bs-vs-fx-frost') &&
      css.includes('.bs-vs-fx-wind') &&
      css.includes('.bs-vs-fx-axe') &&
      css.includes('@keyframes bs-vs-nordic-drift'),
    'Vinland Saga and Chainsaw Man menu items must mount all 5 HD sharp characters with crisp HD object-cover stage and bespoke FX',
  );
  for (const vsPortrait of ['thorfinn.jpg', 'askeladd.jpg', 'canute.jpg', 'thors.jpg', 'thorkell.jpg']) {
    const pPath = path.join(ROOT, 'public/assets/anime/vinland-saga', vsPortrait);
    assert.ok(fs.existsSync(pPath), `Missing HD Vinland Saga portrait: ${pPath}`);
    const buf = fs.readFileSync(pPath);
    const dims = readJpegDimensions(buf);
    assert.ok(
      dims.width >= 550 && dims.height >= 240,
      `Vinland Saga portrait ${vsPortrait} must be crisp high-resolution (>=550x240), got ${dims.width}x${dims.height}`,
    );
    assert.ok(
      buf.length > 40_000,
      `Vinland Saga portrait ${vsPortrait} must be high-quality JPEG (>40KB), got ${buf.length} bytes`,
    );
  }

  // 3. Historical Nordic visual identity (charcoal black, forged steel, aged wood, antique bronze)
  assert.ok(
    css.includes('html[data-bs-fx-sidebar="vinland-saga"] .bs-sidebar-item,') &&
      css.includes('html[data-bs-fx-buttons="vinland-saga"] .bs-fx-btn,') &&
      css.includes('html[data-bs-fx-borders="vinland-saga"] .bs-fx-border') &&
      css.includes('.bs-anime-main-vinland-saga[data-backdrop-mode="widescreen-cover"]'),
    'Vinland Saga CSS must style sidebar rectangles, buttons, panels, borders, and widescreen backdrop in Nordic iron & antique bronze',
  );
  const vsCatalogEntry = VISUAL_EFFECT_STYLES.find((s) => s.id === 'vinland-saga');
  assert.equal(vsCatalogEntry?.order, 9, 'Vinland Saga must occupy slot 9 inside the Anime section');
  assert.equal(vsCatalogEntry?.category, 'anime');
  assert.equal(vsCatalogEntry?.name, 'Vinland Saga', 'Vinland Saga display name must be Vinland Saga');
  assert.equal(vsCatalogEntry?.defaultPrimary, '#C89B54', 'Vinland Saga defaultPrimary must be antique bronze #C89B54');

  // 4. 16:9 widescreen Thorfinn main backdrop exists as a valid JPEG and is mounted cleanly
  assert.equal(
    VINLAND_SAGA_MAIN_BACKDROP_SRC,
    '/assets/anime/vinland-saga/main-backdrop-wide.jpg',
  );
  const vsMainPath = path.join(ROOT, 'public', VINLAND_SAGA_MAIN_BACKDROP_SRC.replace(/^\//, ''));
  assert.ok(fs.existsSync(vsMainPath), `Missing widescreen Vinland Saga main backdrop: ${vsMainPath}`);
  const vsBuf = fs.readFileSync(vsMainPath);
  assert.ok(vsBuf.length > 50_000, 'Widescreen Vinland Saga main backdrop must be non-empty');
  assert.equal(vsBuf[0], 0xff);
  assert.equal(vsBuf[1], 0xd8);
  assert.ok(
    engineTsx.includes('VINLAND_SAGA_MAIN_BACKDROP_SRC'),
    'AnimeThemeEngine must mount VINLAND_SAGA_MAIN_BACKDROP_SRC in widescreen cover mode',
  );

  // 5. Bespoke typographic Vinland Saga BLACK STREAM logo (chiseled Nordic serif paths, zero <text>, zero invented symbols)
  const vsLogoSection = logoTsx.slice(
    logoTsx.indexOf("if (theme === 'vinland-saga')"),
    logoTsx.indexOf('/* ---- JUJUTSU KAISEN'),
  );
  assert.ok(
    vsLogoSection.includes('data-anime-logo="vinland-saga"') &&
      vsLogoSection.includes('data-custom-anime-lettering="true"') &&
      vsLogoSection.includes('aria-label="BLACK STREAM"') &&
      vsLogoSection.includes('<title>BLACK STREAM</title>') &&
      vsLogoSection.includes('vsBlackPath') &&
      vsLogoSection.includes('vsStreamPath') &&
      !vsLogoSection.includes('<text'),
    'Vinland Saga logo must render bespoke chiseled Nordic serif BLACK STREAM typography with zero generic <text>',
  );
});

test('PersonalizationView separates Standard (#01-#05) and Anime (#06-#12) sections and enforces guest preview-only / authenticated apply-save rules', () => {
  const viewTsx = fs.readFileSync(path.join(ROOT, 'src/views/PersonalizationView.tsx'), 'utf8');
  const appTsx = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  const serverTs = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
  const supabaseDataTs = fs.readFileSync(path.join(ROOT, 'src/lib/supabaseData.ts'), 'utf8');

  assert.ok(
    viewTsx.includes('data-testid="gallery-section-standard"') &&
      viewTsx.includes('data-testid="gallery-section-anime"') &&
      viewTsx.includes('Personalizações Padrão') &&
      viewTsx.includes('Personalizações de Anime') &&
      viewTsx.indexOf('data-testid="gallery-section-standard"') <
        viewTsx.indexOf('data-testid="gallery-section-anime"'),
    'PersonalizationView must display Personalizações Padrão above Personalizações de Anime',
  );

  assert.ok(
    viewTsx.includes('!user && isAnimeCategoryStyle(styleId)') &&
      viewTsx.includes('!user && visualThemeUsesAnimeCategory(draftTheme)') &&
      viewTsx.includes('getBlockedGuestAnimeStyleId') &&
      viewTsx.includes('data-testid="anime-auth-modal"') &&
      viewTsx.includes('PENDING_ANIME_STYLE_STORAGE_KEY') &&
      viewTsx.includes('Entrar para aplicar') &&
      viewTsx.includes('Entrar ou criar conta') &&
      viewTsx.includes('Continuar pré-visualizando') &&
      appTsx.includes('!userRef.current &&') &&
      appTsx.includes('visualThemeUsesAnimeCategory(patch.visualTheme)') &&
      appTsx.includes('!currentUser && visualThemeUsesAnimeCategory(nextPrefs.visualTheme)') &&
      serverTs.includes('AUTH_REQUIRED_FOR_ANIME_THEME') &&
      serverTs.includes('payloadUsesAnimeCategoryTheme') &&
      supabaseDataTs.includes('payloadUsesAnimeCategoryTheme'),
    'Frontend (PersonalizationView + App) and Backend (server.ts + supabaseData.ts) must allow guest preview while restricting apply/save of Anime-category themes (including Cyberpunk) to authenticated users with a clear login/register prompt',
  );
});

test('All 6 anime sidebar themes keep portrait images razor-sharp during 3D animations (zero mask-image, CSS filter, scale, or 3D perspective warp on portrait bitmaps)', () => {
  const engineTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeThemeEngine.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');

  // 1. AnimeSidebarItemStage must NOT apply CSS maskImage or drop-shadow filters to portrait images/stages
  const stageFn = engineTsx.slice(
    engineTsx.indexOf('export const AnimeSidebarItemStage'),
    engineTsx.indexOf('export const ONE_PIECE_MAIN_BACKDROP_SRC'),
  );
  assert.ok(
    !stageFn.includes('WebkitMaskImage') &&
      !stageFn.includes('maskImage') &&
      !stageFn.includes('drop-shadow'),
    'AnimeSidebarItemStage must avoid mask-image offscreen render surfaces and drop-shadow filters on portrait bitmaps',
  );
  assert.ok(
    stageFn.includes('bs-op-ref-rim-pulse') &&
      stageFn.includes('bs-ds-3d-depth-pulse') &&
      stageFn.includes('bs-bc-3d-depth-pulse') &&
      stageFn.includes('bs-vs-hd-3d-depth-pulse'),
    'Decoupled 3D volumetric rim/depth glow pulse layers must stay active across all anime themes',
  );

  // 2. will-change in .bs-anime-fx must be scoped strictly to SVG vector nodes, not HTML portrait <img>s
  assert.ok(
    css.includes('.bs-anime-fx svg {') || css.includes('.bs-anime-fx svg * {'),
    'will-change must be scoped to .bs-anime-fx svg * so HTML portrait <img>s stay unpromoted and crisp',
  );
  assert.ok(
    !css.includes('\n.bs-anime-fx * {\n'),
    'Global .bs-anime-fx * will-change rule must not promote HTML portrait <img> elements to blurry GPU layers',
  );

  // 3. All 8 anime themes must use transform-style: flat and disable ::before diagonal sheen on sidebar items
  const allAnimeThemes = [
    'one-piece',
    'chainsaw-man',
    'demon-slayer',
    'jujutsu-kaisen',
    'black-clover',
    'vinland-saga',
    'cyberpunk',
    'elfen-lied',
  ];
  const flatSection = css.slice(
    css.indexOf('/* Keep anime sidebar items flat'),
    css.indexOf('/* Pixel-locked razor-sharp portrait rendering'),
  );
  const noSheenSection = css.slice(
    css.indexOf('/* Keep all 7 anime sidebar squares free of generic diagonal sheen'),
    css.indexOf('/* 8. Luxo Dourado'),
  );
  for (const themeId of allAnimeThemes) {
    assert.ok(
      flatSection.includes(`html[data-bs-fx-sidebar="${themeId}"] .bs-sidebar-item`),
      `${themeId} sidebar items must set transform-style: flat to avoid overflow:hidden 3D flattening blur`,
    );
    assert.ok(
      noSheenSection.includes(`html[data-bs-fx-sidebar="${themeId}"] .bs-sidebar-item::before`),
      `${themeId} sidebar items must disable the generic ::before diagonal sheen overlay`,
    );
  }
  assert.ok(flatSection.includes('transform-style: flat;'));

  // 4. Portrait stage & card CSS must NOT apply perspective, preserve-3d, rotateY/rotateX, scale(), or filter: contrast on portrait bitmaps
  const portraitCssSection = css.slice(
    css.indexOf('/* Pixel-locked razor-sharp portrait rendering'),
    css.indexOf('.bs-ds-3d-gloss {'),
  );
  assert.ok(
    !portraitCssSection.includes('perspective:') &&
      !portraitCssSection.includes('preserve-3d') &&
      !portraitCssSection.includes('rotateY(') &&
      !portraitCssSection.includes('rotateX(') &&
      !portraitCssSection.includes('scale(') &&
      !portraitCssSection.includes('filter: contrast') &&
      !portraitCssSection.includes('will-change: transform'),
    'Portrait stage/card CSS must never apply perspective, rotateY/rotateX, scale(), contrast filters, or will-change: transform to portrait bitmaps',
  );

  // 5. All character-matched 3D SVG perimeter FX must reference valid keyframes
  assert.ok(
    !css.includes('bs-ds-water-flow') && !css.includes('bs-ds-blade-flash'),
    'All Chainsaw Man and Vinland Saga 3D SVG perimeter FX must reference valid existing @keyframes',
  );

  // 6. One Piece pixel-sharp rendering: lossless Lanczos3 @1x/@2x/@3x PNGs + isolated stage + zero backdrop-filter/hover-transform blur
  for (const opChar of ['luffy', 'zoro', 'sanji', 'usopp', 'chopper'] as const) {
    for (const tier of ['@1x.png', '@2x.png', '@3x.png'] as const) {
      const pngPath = path.join(ROOT, 'public/assets/anime/one-piece', `${opChar}${tier}`);
      assert.ok(fs.existsSync(pngPath), `Missing One Piece Lanczos3 variant: ${opChar}${tier}`);
      const buf = fs.readFileSync(pngPath);
      assert.ok(buf.length > 10_000, `One Piece variant too small: ${opChar}${tier}`);
      assert.equal(buf[0], 0x89, `Expected PNG signature for ${opChar}${tier}`);
      assert.equal(buf[1], 0x50, `Expected PNG signature for ${opChar}${tier}`);
    }
  }
  assert.ok(
    engineTsx.includes('bs-op-ref-stage') &&
      engineTsx.includes("srcSet={onePieceSrcSet}") &&
      engineTsx.includes("sizes={!isJujutsu ? '114px' : undefined}"),
    'One Piece portrait img must use pixel-matched lossless Lanczos3 srcSet inside bs-op-ref-stage',
  );
  assert.ok(
    css.includes('.bs-op-ref-stage {') &&
      css.includes('html[data-bs-fx-sidebar="one-piece"] .bs-fx-sidebar,') &&
      css.includes('html[data-bs-fx-sidebar="one-piece"] aside.bs-fx-sidebar[aria-hidden="false"]') &&
      css.includes('html[data-bs-fx-sidebar="one-piece"] .bs-sidebar-item:hover,'),
    'One Piece CSS must disable redundant backdrop-filter, fixed translateX(0), and hover/active subpixel transform blur while preserving 3D bevels',
  );
});

test('All expanded anime sidebar portraits (One Piece 5, JJK 5, Demon Slayer 5, Chainsaw Man 5, Cyberpunk 5, Black Clover 5, Vinland Saga 5) and Cyberpunk backdrops are crisp high-res JPEGs while preserving Cyberpunk CSS & logo', () => {
  const highResPortraits: { rel: string; minW: number; minH: number }[] = [
    { rel: 'public/assets/anime/demon-slayer/tanjiro.jpg', minW: 850, minH: 380 },
    { rel: 'public/assets/anime/demon-slayer/zenitsu.jpg', minW: 850, minH: 380 },
    { rel: 'public/assets/anime/demon-slayer/shinobu.jpg', minW: 850, minH: 380 },
    { rel: 'public/assets/anime/demon-slayer/nezuko.jpg', minW: 850, minH: 380 },
    { rel: 'public/assets/anime/demon-slayer/inosuke.jpg', minW: 850, minH: 380 },
    { rel: 'public/assets/anime/chainsaw-man/denji.jpg', minW: 850, minH: 380 },
    { rel: 'public/assets/anime/chainsaw-man/power.jpg', minW: 850, minH: 380 },
    { rel: 'public/assets/anime/chainsaw-man/aki.jpg', minW: 690, minH: 320 },
    { rel: 'public/assets/anime/chainsaw-man/makima.jpg', minW: 690, minH: 320 },
    { rel: 'public/assets/anime/chainsaw-man/kishibe.jpg', minW: 690, minH: 320 },
    { rel: 'public/assets/anime/one-piece/luffy.jpg', minW: 700, minH: 320 },
    { rel: 'public/assets/anime/one-piece/zoro.jpg', minW: 600, minH: 300 },
    { rel: 'public/assets/anime/one-piece/sanji.jpg', minW: 600, minH: 300 },
    { rel: 'public/assets/anime/one-piece/usopp.jpg', minW: 700, minH: 320 },
    { rel: 'public/assets/anime/one-piece/chopper.jpg', minW: 700, minH: 320 },
    { rel: 'public/assets/anime/jujutsu-kaisen/yuji.jpg', minW: 700, minH: 300 },
    { rel: 'public/assets/anime/jujutsu-kaisen/gojo.jpg', minW: 700, minH: 300 },
    { rel: 'public/assets/anime/jujutsu-kaisen/megumi.jpg', minW: 700, minH: 300 },
    { rel: 'public/assets/anime/jujutsu-kaisen/nobara.jpg', minW: 700, minH: 300 },
    { rel: 'public/assets/anime/jujutsu-kaisen/sukuna.jpg', minW: 550, minH: 240 },
    { rel: 'public/assets/anime/black-clover/asta.jpg', minW: 550, minH: 240 },
    { rel: 'public/assets/anime/black-clover/yuno.jpg', minW: 550, minH: 240 },
    { rel: 'public/assets/anime/black-clover/noelle.jpg', minW: 550, minH: 240 },
    { rel: 'public/assets/anime/black-clover/yami.jpg', minW: 550, minH: 240 },
    { rel: 'public/assets/anime/black-clover/mimosa.jpg', minW: 550, minH: 240 },
    { rel: 'public/assets/anime/vinland-saga/thorfinn.jpg', minW: 550, minH: 240 },
    { rel: 'public/assets/anime/vinland-saga/askeladd.jpg', minW: 550, minH: 240 },
    { rel: 'public/assets/anime/vinland-saga/canute.jpg', minW: 550, minH: 240 },
    { rel: 'public/assets/anime/vinland-saga/thors.jpg', minW: 550, minH: 240 },
    { rel: 'public/assets/anime/vinland-saga/thorkell.jpg', minW: 550, minH: 240 },
    { rel: 'public/assets/anime/cyberpunk/david.jpg', minW: 700, minH: 240 },
    { rel: 'public/assets/anime/cyberpunk/lucy.jpg', minW: 700, minH: 240 },
    { rel: 'public/assets/anime/cyberpunk/rebecca.jpg', minW: 700, minH: 240 },
    { rel: 'public/assets/anime/cyberpunk/maine.jpg', minW: 700, minH: 240 },
    { rel: 'public/assets/anime/cyberpunk/kiwi.jpg', minW: 700, minH: 240 },
    { rel: 'public/assets/anime/elfen-lied/lucy.jpg', minW: 700, minH: 240 },
    { rel: 'public/assets/anime/elfen-lied/nana.jpg', minW: 700, minH: 240 },
    { rel: 'public/assets/anime/elfen-lied/mayu.jpg', minW: 700, minH: 240 },
    { rel: 'public/assets/anime/elfen-lied/kouta.jpg', minW: 700, minH: 240 },
    { rel: 'public/assets/anime/elfen-lied/mariko.jpg', minW: 700, minH: 240 },
  ];

  for (const item of highResPortraits) {
    const abs = path.join(ROOT, item.rel);
    assert.ok(fs.existsSync(abs), `Missing portrait: ${item.rel}`);
    const buf = fs.readFileSync(abs);
    const dims = readJpegDimensions(buf);
    assert.ok(
      dims.width >= item.minW && dims.height >= item.minH,
      `${item.rel} must be >=${item.minW}x${item.minH}, got ${dims.width}x${dims.height}`,
    );
    assert.ok(
      buf.length > 40_000,
      `${item.rel} must be crisp high-quality JPEG (>40KB), got ${buf.length} bytes`,
    );
  }

  // Distinct Cyberpunk sidebar backdrop and widescreen main backdrop
  const cpSidebarBuf = fs.readFileSync(path.join(ROOT, 'public/assets/anime/cyberpunk/sidebar.jpg'));
  const cpWideBuf = fs.readFileSync(path.join(ROOT, 'public/assets/anime/cyberpunk/main-backdrop-wide.jpg'));
  const cpSidebarDims = readJpegDimensions(cpSidebarBuf);
  const cpWideDims = readJpegDimensions(cpWideBuf);
  assert.ok(cpSidebarDims.width >= 700 && cpSidebarDims.height >= 700, 'Cyberpunk sidebar backdrop must be high-res');
  assert.ok(cpWideDims.width >= 1200 && cpWideDims.height >= 700, 'Cyberpunk main backdrop must be widescreen HD');
  assert.ok(!cpSidebarBuf.equals(cpWideBuf), 'Cyberpunk sidebar backdrop and main panel backdrop must be two distinct images');

  // Verify Cyberpunk preserves its original colors (#FCEE0A, #00F0FF), 3D bevels, and bs-edge-runner animation
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  const logoTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeBrandLogo.tsx'), 'utf8');
  assert.ok(css.includes('html[data-bs-fx-panels="cyberpunk"] .bs-fx-panel'), 'Cyberpunk panel CSS must stay intact');
  assert.ok(css.includes('bs-edge-runner'), 'Cyberpunk bs-edge-runner animation must stay intact');
  assert.ok(css.includes('.bs-anime-main-cyberpunk[data-backdrop-mode="widescreen-cover"]'), 'Cyberpunk widescreen backdrop CSS must be defined');
  assert.ok(css.includes('.bs-cp-fx-sandevistan'), 'Cyberpunk character 3D SVG FX keyframes must be defined');

  const cpLogoIdx = logoTsx.indexOf("if (theme === 'cyberpunk')");
  assert.ok(cpLogoIdx > -1, 'AnimeBrandLogo must define bespoke Cyberpunk: Edgerunners logo');
  const cpLogoSection = logoTsx.slice(cpLogoIdx, logoTsx.indexOf("if (theme === 'elfen-lied')"));
  assert.ok(
    cpLogoSection.includes('data-anime-logo="cyberpunk"') &&
      cpLogoSection.includes('data-custom-anime-lettering="true"') &&
      cpLogoSection.includes('<title>BLACK STREAM</title>') &&
      cpLogoSection.includes('#FCEE0A') &&
      cpLogoSection.includes('#00F0FF') &&
      !cpLogoSection.includes('<text'),
    'Cyberpunk logo must render custom BLACK STREAM vector letterforms matching #FCEE0A / #00F0FF with zero <text>',
  );
});

test('Elfen Lied (#13) has independent backdrops, 5 right-aligned canon portraits, bespoke BLACK STREAM classical serif logo, obsidian-carmine CSS, and boot parity', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  const logoTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeBrandLogo.tsx'), 'utf8');
  const engineTsx = fs.readFileSync(path.join(ROOT, 'src/components/AnimeThemeEngine.tsx'), 'utf8');
  const sidebarTsx = fs.readFileSync(path.join(ROOT, 'src/components/Sidebar.tsx'), 'utf8');

  // 1. Independent sidebar backdrop & main panel backdrop (distinct non-identical HD JPEGs)
  assert.equal(ANIME_SIDEBAR_BACKGROUNDS['elfen-lied'], '/assets/anime/elfen-lied/sidebar.jpg');
  const elSidebarBuf = fs.readFileSync(path.join(ROOT, 'public/assets/anime/elfen-lied/sidebar.jpg'));
  const elWideBuf = fs.readFileSync(path.join(ROOT, 'public/assets/anime/elfen-lied/main-backdrop-wide.jpg'));
  const elSidebarDims = readJpegDimensions(elSidebarBuf);
  const elWideDims = readJpegDimensions(elWideBuf);
  assert.ok(elSidebarDims.width >= 700 && elSidebarDims.height >= 1200, `Elfen Lied sidebar backdrop must be high-res vertical, got ${elSidebarDims.width}x${elSidebarDims.height}`);
  assert.ok(elWideDims.width >= 1200 && elWideDims.height >= 700, `Elfen Lied main backdrop must be widescreen HD, got ${elWideDims.width}x${elWideDims.height}`);
  assert.ok(!elSidebarBuf.equals(elWideBuf), 'Elfen Lied sidebar backdrop and main panel backdrop must be two distinct images');

  // 2. All 5 canon characters positioned strictly on the right side with distinct portraits
  const elSlots = ANIME_CHARACTER_SLOTS['elfen-lied'];
  const elPortraitBuffers = new Set<string>();
  for (const [tab, expected] of [
    ['home', { name: 'Lucy', src: '/assets/anime/elfen-lied/lucy.jpg' }],
    ['streams', { name: 'Nana', src: '/assets/anime/elfen-lied/nana.jpg' }],
    ['personalization', { name: 'Mayu', src: '/assets/anime/elfen-lied/mayu.jpg' }],
    ['account', { name: 'Kouta', src: '/assets/anime/elfen-lied/kouta.jpg' }],
    ['settings', { name: 'Mariko', src: '/assets/anime/elfen-lied/mariko.jpg' }],
  ] as const) {
    const slot = elSlots[tab];
    assert.equal(slot.name, expected.name);
    assert.equal(slot.avatarSrc, expected.src);
    assert.equal(slot.portraitPosition, 'right-edge', `Elfen Lied ${slot.name} must align on the right side`);
    const buf = fs.readFileSync(path.join(ROOT, 'public', slot.avatarSrc.replace(/^\//, '')));
    assert.ok(!buf.equals(elSidebarBuf) && !buf.equals(elWideBuf), `${slot.name} portrait must be distinct from sidebar and main backdrops`);
    elPortraitBuffers.add(buf.toString('base64'));
  }
  assert.equal(elPortraitBuffers.size, 5, 'All 5 Elfen Lied character portraits must be distinct images');

  // 3. Bespoke BLACK STREAM classical European serif logo (no <text>, no generic emblems)
  const elLogoIdx = logoTsx.indexOf("if (theme === 'elfen-lied')");
  assert.ok(elLogoIdx > -1, 'AnimeBrandLogo must define bespoke Elfen Lied logo');
  const elLogoSection = logoTsx.slice(elLogoIdx, logoTsx.indexOf('/* ---- JUJUTSU KAISEN'));
  assert.ok(
    elLogoSection.includes('data-anime-logo="elfen-lied"') &&
      elLogoSection.includes('data-custom-anime-lettering="true"') &&
      elLogoSection.includes('<title>BLACK STREAM</title>') &&
      elLogoSection.includes('#BE123C') &&
      elLogoSection.includes('#FAF5F6') &&
      !elLogoSection.includes('<text'),
    'Elfen Lied logo must render custom BLACK STREAM vector letterforms in porcelain white & deep carmine with zero <text>',
  );

  // 4. Boot script, ThemeEngine, Sidebar, and CSS integration (matching Cyberpunk's 50% 22% centered portrait framing & 768x260 geometry)
  assert.ok(html.includes("'elfen-lied': 1"), 'index.html boot script must register elfen-lied in VALID_STYLES and ANIME_ONLY_STYLES');
  assert.ok(
    engineTsx.includes('ELFEN_LIED_MAIN_BACKDROP_SRC') &&
      engineTsx.includes('ElfenLied3DPerimeterFx') &&
      engineTsx.includes("lucy: '50% 22%'") &&
      engineTsx.includes("nana: '50% 22%'") &&
      engineTsx.includes("mayu: '50% 22%'") &&
      engineTsx.includes("kouta: '50% 22%'") &&
      engineTsx.includes("mariko: '50% 22%'"),
    'AnimeThemeEngine must wire Elfen Lied main backdrop, 3D perimeter FX, and Cyberpunk-matched 50% 22% centered portrait framing for all 5 characters',
  );
  assert.ok(sidebarTsx.includes("activeAnimeSidebar === 'elfen-lied'"), 'Sidebar must wire Elfen Lied avatar fallback styling');
  for (const selector of [
    '.bs-anime-main-elfen-lied[data-backdrop-mode="widescreen-cover"]',
    '.bs-anime-sidebar-aura-elfen-lied',
    'html[data-bs-fx-sidebar="elfen-lied"] .bs-sidebar-item',
    'html[data-bs-fx-panels="elfen-lied"] .bs-fx-panel',
    'html[data-bs-fx-borders="elfen-lied"] .bs-fx-border',
    'html[data-bs-fx-panels="elfen-lied"] main .bs-fx-panel svg',
  ]) {
    assert.ok(css.includes(selector), `src/index.css must include Elfen Lied selector ${selector}`);
  }
});

test('Guest localStorage sanitization & Backend PUT /api/preferences enforce Anime-category exclusivity (including Cyberpunk), account ownership, and logout/re-login persistence', async () => {
  // 1. Unit verification of category stripping & payload inspection (including Cyberpunk #12)
  assert.equal(isAnimeCategoryStyle('cyberpunk'), true);
  assert.equal(isAnimeCategoryStyle('one-piece'), true);
  assert.equal(isAnimeCategoryStyle('vinland-saga'), true);
  assert.equal(isAnimeCategoryStyle('black-smoke'), false);
  assert.equal(isAnimeCategoryStyle('holographic'), false);

  assert.equal(
    payloadUsesAnimeCategoryTheme({
      visualTheme: { ...DEFAULT_VISUAL_THEME, mode: 'unified', globalStyle: 'cyberpunk' },
    }),
    true,
  );
  assert.equal(
    payloadUsesAnimeCategoryTheme({
      visualTheme: {
        ...DEFAULT_VISUAL_THEME,
        mode: 'per-element',
        globalStyle: 'default',
        elementStyles: { ...DEFAULT_VISUAL_THEME.elementStyles, chat: 'one-piece' },
      },
    }),
    true,
  );
  assert.equal(
    payloadUsesAnimeCategoryTheme({
      visualTheme: { ...DEFAULT_VISUAL_THEME, mode: 'unified', globalStyle: 'black-smoke' },
    }),
    false,
  );

  const strippedAnime = stripAnimeCategoryFromVisualTheme({
    ...DEFAULT_VISUAL_THEME,
    mode: 'per-element',
    globalStyle: 'cyberpunk',
    elementStyles: {
      ...DEFAULT_VISUAL_THEME.elementStyles,
      sidebar: 'one-piece',
      buttons: 'holographic',
      panels: 'black-smoke',
      chat: 'vinland-saga',
    },
  });
  assert.equal(strippedAnime.globalStyle, 'default');
  assert.equal(strippedAnime.elementStyles.sidebar, 'default');
  assert.equal(strippedAnime.elementStyles.chat, 'default');
  assert.equal(strippedAnime.elementStyles.buttons, 'holographic');
  assert.equal(strippedAnime.elementStyles.panels, 'black-smoke');

  // 2. Guest storage enforcement: standard themes persist; tampered anime themes (One Piece / Cyberpunk) are stripped cleanly
  const store = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
  const g = globalThis as unknown as { window?: unknown };
  const prevWindow = g.window;
  g.window = { localStorage: mockLocalStorage };
  try {
    // Guest saves a standard theme -> preserved intact
    saveGuestPreferences({
      ...DEFAULT_USER_PREFERENCES,
      visualTheme: { ...DEFAULT_VISUAL_THEME, mode: 'unified', globalStyle: 'black-smoke' },
    });
    assert.equal(loadGuestPreferences().visualTheme.globalStyle, 'black-smoke');

    // Attempt to save or tamper with an Anime theme (One Piece / Cyberpunk) in guest storage -> stripped to 'default'
    saveGuestPreferences({
      ...DEFAULT_USER_PREFERENCES,
      visualTheme: { ...DEFAULT_VISUAL_THEME, mode: 'unified', globalStyle: 'one-piece' },
    });
    assert.equal(loadGuestPreferences().visualTheme.globalStyle, 'default');

    store.set(
      GUEST_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        ...DEFAULT_USER_PREFERENCES,
        visualTheme: { ...DEFAULT_VISUAL_THEME, mode: 'unified', globalStyle: 'cyberpunk' },
      }),
    );
    assert.equal(loadGuestPreferences().visualTheme.globalStyle, 'default');

    const cleanedPrefs = stripAnimeCategoryFromPreferences({
      ...DEFAULT_USER_PREFERENCES,
      visualTheme: { ...DEFAULT_VISUAL_THEME, mode: 'unified', globalStyle: 'vinland-saga' },
    });
    assert.equal(cleanedPrefs.visualTheme.globalStyle, 'default');
  } finally {
    if (prevWindow === undefined) {
      delete g.window;
    } else {
      g.window = prevWindow;
    }
  }

  // 3. Backend HTTP enforcement via real Express server (guest 401, cross-account 403, auth apply/switch/logout/re-login)
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  const { createAppServer } = await import('../server.ts');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-anime-acl-'));
  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  try {
    const addr = server.httpServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to obtain test server port');
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Scenario 4 & 9: Guest cannot directly save One Piece or Cyberpunk on backend -> 401 AUTH_REQUIRED_FOR_ANIME_THEME
    for (const styleId of ['one-piece', 'cyberpunk'] as const) {
      const guestAttempt = await fetch(`${baseUrl}/api/preferences`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
        },
        body: JSON.stringify({
          ...DEFAULT_USER_PREFERENCES,
          visualTheme: { ...DEFAULT_VISUAL_THEME, mode: 'unified', globalStyle: styleId },
        }),
      });
      assert.equal(guestAttempt.status, 401, `Guest PUT ${styleId} must be rejected with 401`);
      const body = (await guestAttempt.json()) as { code?: string; error?: string };
      assert.equal(body.code, 'AUTH_REQUIRED_FOR_ANIME_THEME');
    }

    // Register User 1 and User 2
    const reg1 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'Anime Fan 1',
        email: 'fan1@blackstream.test',
        password: 'password123',
      }),
    });
    assert.equal(reg1.status, 201);
    const cookie1 = (reg1.headers.get('set-cookie') || '').split(';')[0];
    const user1 = ((await reg1.json()) as { user: { id: string } }).user;

    const reg2 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'Anime Fan 2',
        email: 'fan2@blackstream.test',
        password: 'password456',
      }),
    });
    assert.equal(reg2.status, 201);
    const cookie2 = (reg2.headers.get('set-cookie') || '').split(';')[0];
    const user2 = ((await reg2.json()) as { user: { id: string } }).user;

    // Cross-account ownership check: User 1 attempting to pass User 2's userId must be rejected with 403
    const crossAccountRes = await fetch(`${baseUrl}/api/preferences`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie1,
      },
      body: JSON.stringify({
        ...DEFAULT_USER_PREFERENCES,
        userId: user2.id,
        visualTheme: { ...DEFAULT_VISUAL_THEME, mode: 'unified', globalStyle: 'one-piece' },
      }),
    });
    assert.equal(crossAccountRes.status, 403, 'Modifying another account preferences must be blocked with 403');

    // Scenario 6 & 7: Authenticated User 1 applies & saves One Piece, switches to Vinland Saga, then Cyberpunk
    for (const styleId of ['one-piece', 'vinland-saga', 'cyberpunk'] as const) {
      const putRes = await fetch(`${baseUrl}/api/preferences`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: cookie1,
        },
        body: JSON.stringify({
          ...DEFAULT_USER_PREFERENCES,
          visualTheme: { ...DEFAULT_VISUAL_THEME, mode: 'unified', globalStyle: styleId },
        }),
      });
      assert.equal(putRes.status, 200, `Authenticated User 1 should save ${styleId}`);
      const saved = (await putRes.json()) as { preferences: { visualTheme: { globalStyle: string } } };
      assert.equal(saved.preferences.visualTheme.globalStyle, styleId);
    }

    // Verify User 2 remained completely unaffected (still 'default')
    const user2PrefsRes = await fetch(`${baseUrl}/api/preferences`, {
      headers: { Cookie: cookie2 },
    });
    assert.equal(user2PrefsRes.status, 200);
    const user2Prefs = (await user2PrefsRes.json()) as { preferences: { visualTheme: { globalStyle: string } } };
    assert.equal(user2Prefs.preferences.visualTheme.globalStyle, 'default');

    // Scenario 8: User 1 logs out and logs back in -> saved Anime theme ('cyberpunk') persists on their account
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'BlackStream',
        Cookie: cookie1,
      },
    });
    assert.equal(logoutRes.status, 200);

    const loginAgainRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        email: 'fan1@blackstream.test',
        password: 'password123',
      }),
    });
    assert.equal(loginAgainRes.status, 200);
    const cookie1Reloaded = (loginAgainRes.headers.get('set-cookie') || '').split(';')[0];
    const loginPayload = (await loginAgainRes.json()) as {
      user: { id: string; preferences: { visualTheme: { globalStyle: string } } };
    };
    assert.equal(loginPayload.user.id, user1.id);
    assert.equal(loginPayload.user.preferences.visualTheme.globalStyle, 'cyberpunk');

    const getAgainRes = await fetch(`${baseUrl}/api/preferences`, {
      headers: { Cookie: cookie1Reloaded },
    });
    assert.equal(getAgainRes.status, 200);
    const getAgainPayload = (await getAgainRes.json()) as {
      preferences: { visualTheme: { globalStyle: string } };
    };
    assert.equal(getAgainPayload.preferences.visualTheme.globalStyle, 'cyberpunk');

    // Scenario 10: Standard theme ('black-smoke') also continues working cleanly for authenticated users
    const stdRes = await fetch(`${baseUrl}/api/preferences`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: cookie1Reloaded,
      },
      body: JSON.stringify({
        ...DEFAULT_USER_PREFERENCES,
        visualTheme: { ...DEFAULT_VISUAL_THEME, mode: 'unified', globalStyle: 'black-smoke' },
      }),
    });
    assert.equal(stdRes.status, 200);
    const stdPayload = (await stdRes.json()) as { preferences: { visualTheme: { globalStyle: string } } };
    assert.equal(stdPayload.preferences.visualTheme.globalStyle, 'black-smoke');
  } finally {
    await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
