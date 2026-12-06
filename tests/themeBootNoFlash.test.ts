import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {
  ACTIVE_THEME_CACHE_STORAGE_KEY,
  applyPreferencesToDocument,
  clearAccountThemeCache,
  DEFAULT_USER_PREFERENCES,
  getPreferencesDocumentSignature,
  GUEST_PREFERENCES_STORAGE_KEY,
  hasAccountThemeCache,
  hasCustomBackgroundActive,
  hasCustomGuestPreferences,
  loadInitialPreferences,
  saveAccountThemeCache,
  saveGuestPreferences,
} from '../src/lib/preferences.ts';
import {
  clearSignedUrlCache,
  getCachedSupabaseMediaUrlSync,
  SIGNED_MEDIA_CACHE_STORAGE_KEY,
} from '../src/lib/supabaseStorage.ts';
import type { UserPreferences } from '../src/shared/types.ts';

class MemoryStorage implements Storage {
  private store = new Map<string, string>();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

interface MockPreloadLink {
  tagName: string;
  rel: string;
  as: string;
  href: string;
}

interface MockDomSnapshot {
  cssVars: Record<string, string>;
  attrs: Record<string, string>;
  themeColor: string | null;
  preloadLinks: MockPreloadLink[];
  mutations: number;
}

function createMockDom() {
  const cssVars = new Map<string, string>();
  const attrs = new Map<string, string>();
  const preloadLinks: MockPreloadLink[] = [];
  let themeColor: string | null = '#060608';
  let mutations = 0;

  const style = {
    setProperty(name: string, value: string) {
      cssVars.set(name, value);
      mutations += 1;
    },
    getPropertyValue(name: string) {
      return cssVars.get(name) ?? '';
    },
  };

  const documentElement = {
    style,
    dataset: new Proxy(
      {},
      {
        set(_target, prop, value) {
          const attrName = `data-${String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
          attrs.set(attrName, String(value));
          mutations += 1;
          return true;
        },
      },
    ),
    setAttribute(name: string, value: string) {
      attrs.set(name, String(value));
      mutations += 1;
    },
    getAttribute(name: string) {
      return attrs.get(name) ?? null;
    },
    removeAttribute(name: string) {
      if (attrs.delete(name)) {
        mutations += 1;
      }
    },
  };

  const themeMeta = {
    getAttribute(name: string) {
      return name === 'content' ? themeColor : null;
    },
    setAttribute(name: string, value: string) {
      if (name === 'content') {
        themeColor = String(value);
        mutations += 1;
      }
    },
  };

  const head = {
    appendChild(el: MockPreloadLink) {
      preloadLinks.push(el);
      return el;
    },
  };

  const document = {
    documentElement,
    head,
    createElement(tag: string): MockPreloadLink {
      return { tagName: tag.toLowerCase(), rel: '', as: '', href: '' };
    },
    querySelector(selector: string) {
      if (selector === 'meta[name="theme-color"]') {
        return themeMeta;
      }
      return null;
    },
  };

  return {
    document,
    resetMutationCount() {
      mutations = 0;
    },
    snapshot(): MockDomSnapshot {
      return {
        cssVars: Object.fromEntries(
          Array.from(cssVars.entries()).sort(([a], [b]) => a.localeCompare(b)),
        ),
        attrs: Object.fromEntries(
          Array.from(attrs.entries()).sort(([a], [b]) => a.localeCompare(b)),
        ),
        themeColor,
        preloadLinks: [...preloadLinks],
        mutations,
      };
    },
  };
}

function readIndexHtml(): string {
  return fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
}

function extractBootScriptFromIndexHtml(html: string): string {
  const match = html.match(
    /<script\s+id="bs-theme-boot">([\s\S]*?)<\/script>/i,
  );
  assert.ok(match && match[1], 'index.html must contain <script id="bs-theme-boot">');
  return match[1];
}

function runBootScriptInSandbox(
  scriptCode: string,
  localStorage: Storage,
  sessionStorage: Storage,
) {
  const mock = createMockDom();
  const sandboxWindow = {
    localStorage,
    sessionStorage,
  };
  const context = vm.createContext({
    window: sandboxWindow,
    document: mock.document,
    Number,
    Math,
    Object,
    JSON,
    Date,
    parseInt,
    RegExp,
  });
  vm.runInContext(scriptCode, context);
  return mock;
}

function withGlobalBrowserEnv<T>(
  env: {
    localStorage: Storage;
    sessionStorage: Storage;
    document: unknown;
  },
  fn: () => T,
): T {
  const g = globalThis as unknown as {
    window?: unknown;
    document?: unknown;
  };
  const prevWindow = g.window;
  const prevDocument = g.document;
  g.window = {
    localStorage: env.localStorage,
    sessionStorage: env.sessionStorage,
  };
  g.document = env.document;
  try {
    return fn();
  } finally {
    if (prevWindow === undefined) {
      delete g.window;
    } else {
      g.window = prevWindow;
    }
    if (prevDocument === undefined) {
      delete g.document;
    } else {
      g.document = prevDocument;
    }
  }
}

const TEST_THEMES: { name: string; prefs: UserPreferences }[] = [
  {
    name: 'Default BLACK STREAM red/black',
    prefs: { ...DEFAULT_USER_PREFERENCES },
  },
  {
    name: 'Custom cyan + graphite + cyberpunk unified',
    prefs: {
      ...DEFAULT_USER_PREFERENCES,
      accentPreset: 'custom',
      customAccentHex: '#06B6D4',
      backgroundPreset: 'graphite',
      uiDensity: 'compact',
      sidebarThemeMode: 'unified',
      sidebarUnifiedColor: '#06B6D4',
      visualTheme: {
        ...DEFAULT_USER_PREFERENCES.visualTheme,
        mode: 'unified',
        globalStyle: 'cyberpunk',
        motionLevel: 'dynamic',
        animationsEnabled: true,
        controls: {
          primaryColor: '#EC4899',
          secondaryColor: '#06B6D4',
          glowIntensity: 88,
          shadowIntensity: 74,
          depth3d: 82,
          transparency: 42,
          animationSpeed: 140,
          motionIntensity: 90,
          borderThickness: 2,
          borderRadius: 18,
        },
      },
    },
  },
  {
    name: 'Purple + darkgray + demon-slayer + animations disabled',
    prefs: {
      ...DEFAULT_USER_PREFERENCES,
      accentPreset: 'purple',
      backgroundPreset: 'darkgray',
      uiDensity: 'comfortable',
      visualTheme: {
        ...DEFAULT_USER_PREFERENCES.visualTheme,
        mode: 'unified',
        globalStyle: 'demon-slayer',
        motionLevel: 'soft',
        animationsEnabled: false,
        controls: {
          primaryColor: '#A855F7',
          secondaryColor: '#38BDF8',
          glowIntensity: 45,
          shadowIntensity: 35,
          depth3d: 20,
          transparency: 76,
          animationSpeed: 80,
          motionIntensity: 30,
          borderThickness: 1,
          borderRadius: 22,
        },
      },
    },
  },
  {
    name: 'Green + luxury-gold / black-smoke per-element mixed',
    prefs: {
      ...DEFAULT_USER_PREFERENCES,
      accentPreset: 'green',
      backgroundPreset: 'graphite',
      uiDensity: 'compact',
      sidebarThemeMode: 'custom',
      sidebarCustomColors: {
        home: '#10B981',
        streams: '#D4AF37',
        personalization: '#22D3EE',
        account: '#F59E0B',
        settings: '#64748B',
      },
      visualTheme: {
        mode: 'per-element',
        globalStyle: 'black-clover',
        elementStyles: {
          sidebar: 'luxury-gold',
          buttons: 'black-smoke',
          panels: 'cyberpunk',
          borders: 'jujutsu-kaisen',
          player: 'chainsaw-man',
          floatingPanel: 'demon-slayer',
          miniPlayer: 'elfen-lied',
          chat: 'one-piece',
          dialogs: 'holographic',
        },
        motionLevel: 'soft',
        animationsEnabled: true,
        controls: {
          primaryColor: '#D4AF37',
          secondaryColor: '#10B981',
          glowIntensity: 70,
          shadowIntensity: 85,
          depth3d: 95,
          transparency: 15,
          animationSpeed: 65,
          motionIntensity: 45,
          borderThickness: 3,
          borderRadius: 10,
        },
      },
    },
  },
  {
    name: 'Orange + image backdrop + chainsaw-man + motion off',
    prefs: {
      ...DEFAULT_USER_PREFERENCES,
      accentPreset: 'orange',
      backgroundPreset: 'image',
      backgroundImageDataUrl: 'sb://blackstream-media/user123/background/bg.webp',
      backgroundOverlayOpacity: 62,
      visualTheme: {
        ...DEFAULT_USER_PREFERENCES.visualTheme,
        mode: 'unified',
        globalStyle: 'chainsaw-man',
        motionLevel: 'off',
        animationsEnabled: true,
        controls: {
          primaryColor: '#F97316',
          secondaryColor: '#8B5CF6',
          glowIntensity: 100,
          shadowIntensity: 0,
          depth3d: 0,
          transparency: 100,
          animationSpeed: 200,
          motionIntensity: 100,
          borderThickness: 4,
          borderRadius: 4,
        },
      },
    },
  },
  {
    name: 'BLACK SMOKE unified champagne metallic & wavy white breeze',
    prefs: {
      ...DEFAULT_USER_PREFERENCES,
      accentPreset: 'custom',
      customAccentHex: '#D8C19A',
      backgroundPreset: 'black',
      visualTheme: {
        ...DEFAULT_USER_PREFERENCES.visualTheme,
        mode: 'unified',
        globalStyle: 'black-smoke',
        motionLevel: 'soft',
        animationsEnabled: true,
        controls: {
          primaryColor: '#D8C19A',
          secondaryColor: '#F4F6F9',
          glowIntensity: 70,
          shadowIntensity: 68,
          depth3d: 62,
          transparency: 24,
          animationSpeed: 100,
          motionIntensity: 60,
          borderThickness: 1,
          borderRadius: 14,
        },
      },
    },
  },
];

test('index.html uses CSS variables on body and contains pre-paint theme boot script', () => {
  const html = readIndexHtml();
  assert.ok(
    html.includes('<script id="bs-theme-boot">'),
    'index.html should contain synchronous pre-paint theme script',
  );
  assert.ok(
    html.includes('background-color: var(--bs-bg, #060608);'),
    'index.html should include critical background style using --bs-bg',
  );
  assert.ok(
    !html.includes('<body class="bg-[#060608]'),
    'body must not hardcode bg-[#060608] which overrides var(--bs-bg)',
  );
  assert.ok(
    html.includes('bg-[var(--bs-bg)]'),
    'body should use bg-[var(--bs-bg)]',
  );
});

test('pre-paint boot script has 100% parity with applyPreferencesToDocument and causes 0 hydration mutations across multiple saved themes', () => {
  const html = readIndexHtml();
  const bootScript = extractBootScriptFromIndexHtml(html);

  for (const themeCase of TEST_THEMES) {
    const localStorage = new MemoryStorage();
    const sessionStorage = new MemoryStorage();

    // 1. Test guest persistence flow
    localStorage.setItem(
      GUEST_PREFERENCES_STORAGE_KEY,
      JSON.stringify(themeCase.prefs),
    );

    const prePaintDom = runBootScriptInSandbox(
      bootScript,
      localStorage,
      sessionStorage,
    );
    const prePaintSnap = prePaintDom.snapshot();

    // Now run React-side applyPreferencesToDocument on the SAME document -> must cause 0 DOM mutations!
    prePaintDom.resetMutationCount();
    const loadedPrefs = withGlobalBrowserEnv(
      { localStorage, sessionStorage, document: prePaintDom.document },
      () => {
        const initial = loadInitialPreferences();
        applyPreferencesToDocument(initial);
        return initial;
      },
    );
    const afterHydrationSnap = prePaintDom.snapshot();

    assert.equal(
      afterHydrationSnap.mutations,
      0,
      `Expected 0 DOM mutations during React hydration for theme "${themeCase.name}"`,
    );
    assert.deepEqual(
      afterHydrationSnap.cssVars,
      prePaintSnap.cssVars,
      `CSS variables mismatch for theme "${themeCase.name}"`,
    );
    assert.deepEqual(
      afterHydrationSnap.attrs,
      prePaintSnap.attrs,
      `HTML attributes mismatch for theme "${themeCase.name}"`,
    );
    assert.equal(
      afterHydrationSnap.themeColor,
      prePaintSnap.themeColor,
      `meta[name="theme-color"] mismatch for theme "${themeCase.name}"`,
    );

    // Verify data-bs-booting is active before first paint and data-bs-custom-bg matches preset
    assert.equal(
      prePaintSnap.attrs['data-bs-booting'],
      '1',
      `Expected data-bs-booting="1" before first paint for theme "${themeCase.name}"`,
    );
    const expectedCustomBg =
      themeCase.prefs.backgroundPreset === 'image' &&
      Boolean(themeCase.prefs.backgroundImageDataUrl)
        ? 'true'
        : 'false';
    assert.equal(
      prePaintSnap.attrs['data-bs-custom-bg'],
      expectedCustomBg,
      `Expected data-bs-custom-bg="${expectedCustomBg}" for theme "${themeCase.name}"`,
    );

    // Also verify fresh applyPreferencesToDocument produces the exact same values (excluding transient data-bs-booting)
    const freshDom = createMockDom();
    withGlobalBrowserEnv(
      { localStorage, sessionStorage, document: freshDom.document },
      () => applyPreferencesToDocument(loadedPrefs),
    );
    const freshSnap = freshDom.snapshot();
    const { ['data-bs-booting']: _booting, ...prePaintPersistentAttrs } =
      prePaintSnap.attrs;
    assert.deepEqual(prePaintSnap.cssVars, freshSnap.cssVars);
    assert.deepEqual(prePaintPersistentAttrs, freshSnap.attrs);
    assert.equal(prePaintSnap.themeColor, freshSnap.themeColor);
  }
});

test('authenticated account theme cache takes precedence on reload without polluting guest preferences, and clears cleanly on logout', () => {
  const html = readIndexHtml();
  const bootScript = extractBootScriptFromIndexHtml(html);
  const localStorage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  const dom = createMockDom();

  const accountTheme = TEST_THEMES[1].prefs; // Custom cyan + graphite + cyberpunk
  const guestTheme = TEST_THEMES[2].prefs; // Purple + darkgray + glassmorphism

  withGlobalBrowserEnv({ localStorage, sessionStorage, document: dom.document }, () => {
    // Initially no guest customizations
    assert.equal(hasCustomGuestPreferences(), false);
    assert.equal(hasAccountThemeCache(), false);

    // User logs in (keepSignedIn=true) and saves account theme -> must NOT trigger hasCustomGuestPreferences()
    saveAccountThemeCache('user-abc', accountTheme, true);
    assert.equal(hasAccountThemeCache(), true);
    assert.equal(hasCustomGuestPreferences(), false);
    assert.ok(localStorage.getItem(ACTIVE_THEME_CACHE_STORAGE_KEY));
    assert.equal(sessionStorage.getItem(ACTIVE_THEME_CACHE_STORAGE_KEY), null);

    // On page reload: pre-paint boot script & loadInitialPreferences both get accountTheme immediately!
    const prePaint = runBootScriptInSandbox(bootScript, localStorage, sessionStorage);
    assert.equal(prePaint.snapshot().cssVars['--bs-accent'], '#06B6D4');
    assert.equal(prePaint.snapshot().cssVars['--bs-bg'], '#0D0E12');
    assert.equal(prePaint.snapshot().attrs['data-bs-fx-panels'], 'cyberpunk');
    assert.equal(
      getPreferencesDocumentSignature(loadInitialPreferences()),
      getPreferencesDocumentSignature(accountTheme),
    );

    // Non-persistent session (keepSignedIn=false) stores in sessionStorage and removes from localStorage
    saveAccountThemeCache('user-abc', TEST_THEMES[3].prefs, false);
    assert.equal(localStorage.getItem(ACTIVE_THEME_CACHE_STORAGE_KEY), null);
    assert.ok(sessionStorage.getItem(ACTIVE_THEME_CACHE_STORAGE_KEY));
    const prePaintSession = runBootScriptInSandbox(
      bootScript,
      localStorage,
      sessionStorage,
    );
    assert.equal(prePaintSession.snapshot().cssVars['--bs-accent'], '#16A34A');
    assert.equal(prePaintSession.snapshot().attrs['data-bs-fx-sidebar'], 'luxury-gold');

    // Guest preferences saved separately
    saveGuestPreferences(guestTheme);
    assert.equal(hasCustomGuestPreferences(), true);

    // While logged in, account theme still wins on reload
    assert.equal(loadInitialPreferences().accentPreset, 'green');

    // On logout, clearing account cache restores guest theme cleanly on next reload
    clearAccountThemeCache();
    assert.equal(hasAccountThemeCache(), false);
    assert.equal(loadInitialPreferences().accentPreset, 'purple');
    const prePaintAfterLogout = runBootScriptInSandbox(
      bootScript,
      localStorage,
      sessionStorage,
    );
    assert.equal(prePaintAfterLogout.snapshot().cssVars['--bs-accent'], '#9333EA');
    assert.equal(prePaintAfterLogout.snapshot().cssVars['--bs-bg'], '#131418');
    assert.equal(prePaintAfterLogout.snapshot().attrs['data-bs-animations'], 'off');
  });
});

test('pre-paint boot script and cache safely sanitize corrupt or hostile storage values without throwing', () => {
  const html = readIndexHtml();
  const bootScript = extractBootScriptFromIndexHtml(html);

  // Case 1: invalid JSON in account cache + valid guest theme fallback
  const local1 = new MemoryStorage();
  const session1 = new MemoryStorage();
  session1.setItem(ACTIVE_THEME_CACHE_STORAGE_KEY, '{broken-json');
  local1.setItem(
    GUEST_PREFERENCES_STORAGE_KEY,
    JSON.stringify({ accentPreset: 'blue', backgroundPreset: 'graphite' }),
  );
  const dom1 = runBootScriptInSandbox(bootScript, local1, session1);
  assert.equal(dom1.snapshot().cssVars['--bs-accent'], '#2563EB');
  assert.equal(dom1.snapshot().cssVars['--bs-bg'], '#0D0E12');

  // Case 2: hostile CSS injection / invalid enums / NaN values
  const local2 = new MemoryStorage();
  const session2 = new MemoryStorage();
  local2.setItem(
    GUEST_PREFERENCES_STORAGE_KEY,
    JSON.stringify({
      accentPreset: 'custom',
      customAccentHex: '#112233; background:url(javascript:alert(1))',
      backgroundPreset: 'evil-bg',
      uiDensity: 'huge',
      visualTheme: {
        mode: 'invalid-mode',
        globalStyle: '"><script>alert(1)</script>',
        motionLevel: 'turbo',
        animationsEnabled: 'yes',
        controls: {
          primaryColor: 'red; color: blue',
          secondaryColor: 'expression(alert(1))',
          glowIntensity: 99999,
          shadowIntensity: -500,
          depth3d: 'NaN',
          transparency: 250,
          animationSpeed: 1,
          borderThickness: 99,
          borderRadius: -10,
        },
      },
    }),
  );
  const dom2 = runBootScriptInSandbox(bootScript, local2, session2);
  const snap2 = dom2.snapshot();
  assert.equal(snap2.cssVars['--bs-accent'], '#DC2626');
  assert.equal(snap2.cssVars['--bs-bg'], '#060608');
  assert.equal(snap2.cssVars['--bs-fx-primary'], '#DC2626');
  assert.equal(snap2.cssVars['--bs-fx-secondary'], '#9333EA');
  assert.equal(snap2.cssVars['--bs-fx-glow'], '1.00');
  assert.equal(snap2.cssVars['--bs-fx-shadow'], '0.00');
  assert.equal(snap2.cssVars['--bs-fx-border-w'], '4px');
  assert.equal(snap2.cssVars['--bs-fx-radius'], '4px');
  assert.equal(snap2.attrs['data-density'], 'comfortable');
  assert.equal(snap2.attrs['data-bs-fx-panels'], 'default');

  // Case 3: oversized inline data:image background is omitted from fast account cache while colors stay intact
  const local3 = new MemoryStorage();
  const session3 = new MemoryStorage();
  const hugeDataUrl = `data:image/png;base64,${'A'.repeat(80_000)}`;
  withGlobalBrowserEnv(
    { localStorage: local3, sessionStorage: session3, document: createMockDom().document },
    () => {
      saveAccountThemeCache(
        'user-big-bg',
        {
          ...TEST_THEMES[1].prefs,
          backgroundPreset: 'image',
          backgroundImageDataUrl: hugeDataUrl,
        },
        true,
      );
      const raw = local3.getItem(ACTIVE_THEME_CACHE_STORAGE_KEY);
      assert.ok(raw);
      assert.ok(raw.length < 4096, 'Account theme cache should stay compact');
      const loaded = loadInitialPreferences();
      assert.equal(loaded.accentPreset, 'custom');
      assert.equal(loaded.customAccentHex, '#06B6D4');
      assert.equal(loaded.visualTheme.globalStyle, 'cyberpunk');
      assert.equal(
        hasCustomBackgroundActive(loaded),
        true,
        'Omitted oversized inline image must still report hasCustomBackgroundActive=true during boot',
      );
      const prePaintBigBg = runBootScriptInSandbox(bootScript, local3, session3);
      assert.equal(prePaintBigBg.snapshot().attrs['data-bs-custom-bg'], 'true');
      prePaintBigBg.resetMutationCount();
      withGlobalBrowserEnv(
        { localStorage: local3, sessionStorage: session3, document: prePaintBigBg.document },
        () => applyPreferencesToDocument(loaded),
      );
      assert.equal(
        prePaintBigBg.snapshot().mutations,
        0,
        'Omitted oversized inline image should still cause 0 DOM mutations during hydration',
      );
    },
  );
});

test('custom background image suppresses red hero/glassmorphism overlays and preloads cached background before first paint', () => {
  const html = readIndexHtml();
  const bootScript = extractBootScriptFromIndexHtml(html);
  const indexCss = fs.readFileSync(
    path.resolve(process.cwd(), 'src/index.css'),
    'utf8',
  );
  const homeViewTsx = fs.readFileSync(
    path.resolve(process.cwd(), 'src/views/HomeView.tsx'),
    'utf8',
  );

  // HomeView must not apply an unconditional inline red radial-gradient over custom backgrounds
  assert.ok(
    !homeViewTsx.includes('rgba(185, 28, 28, 0.16)'),
    'HomeView.tsx must not hardcode the inline red radial-gradient overlay',
  );
  assert.ok(
    homeViewTsx.includes('bs-home-hero'),
    'HomeView.tsx should use conditional .bs-home-hero class',
  );

  // CSS must suppress .bs-home-hero red glow over custom backgrounds while preserving BLACK SMOKE 3D cards
  assert.ok(
    indexCss.includes('html[data-bs-custom-bg="true"] .bs-home-hero'),
    'src/index.css must suppress .bs-home-hero when data-bs-custom-bg="true"',
  );
  assert.ok(
    indexCss.includes('html[data-bs-custom-bg="true"][data-bs-fx-panels="black-smoke"] .bs-fx-panel'),
    'src/index.css must keep BLACK SMOKE 3D panel styling crisp over custom background images',
  );
  assert.ok(
    indexCss.includes('html[data-bs-booting="1"] *'),
    'src/index.css must disable startup transitions while data-bs-booting="1"',
  );

  // Case A: Authenticated user with sb:// custom background + valid cached signed URL -> preloads image immediately
  const localStorage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  const signedBgUrl =
    'https://demo-project.supabase.co/storage/v1/object/sign/blackstream-media/user123/background/bg.webp?token=valid-token';
  const sbRef = 'sb://blackstream-media/user123/background/bg.webp';

  withGlobalBrowserEnv(
    { localStorage, sessionStorage, document: createMockDom().document },
    () => {
      saveAccountThemeCache(
        'user123',
        {
          ...TEST_THEMES[4].prefs,
          backgroundPreset: 'image',
          backgroundImageDataUrl: sbRef,
        },
        true,
      );
      localStorage.setItem(
        SIGNED_MEDIA_CACHE_STORAGE_KEY,
        JSON.stringify({
          'user123:user123/background/bg.webp': {
            signedUrl: signedBgUrl,
            expiresAt: Date.now() + 60_000,
          },
        }),
      );
      localStorage.setItem(
        'sb-demo-auth-token',
        JSON.stringify({ user: { id: 'user123' } }),
      );

      // Boot script sets data-bs-custom-bg="true" and injects <link rel="preload" as="image">
      const dom = runBootScriptInSandbox(bootScript, localStorage, sessionStorage);
      const snap = dom.snapshot();
      assert.equal(snap.attrs['data-bs-custom-bg'], 'true');
      assert.equal(snap.preloadLinks.length, 1);
      assert.equal(snap.preloadLinks[0].rel, 'preload');
      assert.equal(snap.preloadLinks[0].as, 'image');
      assert.equal(snap.preloadLinks[0].href, signedBgUrl);

      // React-side sync lookup resolves the exact same signed URL on frame 1 (no blank frame)
      assert.equal(getCachedSupabaseMediaUrlSync(sbRef, 'full'), signedBgUrl);

      // Clearing signed URL cache wipes both memory and persistent storage
      clearSignedUrlCache();
      assert.equal(getCachedSupabaseMediaUrlSync(sbRef, 'full'), null);
      assert.equal(localStorage.getItem(SIGNED_MEDIA_CACHE_STORAGE_KEY), null);
    },
  );

  // Case B: Expired or unsafe URLs in signed cache are ignored by both boot script and sync cache
  const local2 = new MemoryStorage();
  const session2 = new MemoryStorage();
  withGlobalBrowserEnv(
    { localStorage: local2, sessionStorage: session2, document: createMockDom().document },
    () => {
      saveAccountThemeCache('user123', TEST_THEMES[4].prefs, true);
      local2.setItem(
        SIGNED_MEDIA_CACHE_STORAGE_KEY,
        JSON.stringify({
          'user123:user123/background/bg.webp': {
            signedUrl: 'https://evil.example/javascript:alert(1)',
            expiresAt: Date.now() + 60_000,
          },
        }),
      );
      local2.setItem(
        'sb-demo-auth-token',
        JSON.stringify({ user: { id: 'user123' } }),
      );
      const dom2 = runBootScriptInSandbox(bootScript, local2, session2);
      assert.equal(dom2.snapshot().preloadLinks.length, 0);
      assert.equal(getCachedSupabaseMediaUrlSync(sbRef, 'full'), null);
    },
  );

  // Case C: Without custom background image (solid black/graphite), data-bs-custom-bg is "false" so default hero glow stays intact
  const local3 = new MemoryStorage();
  const session3 = new MemoryStorage();
  local3.setItem(
    GUEST_PREFERENCES_STORAGE_KEY,
    JSON.stringify({ ...DEFAULT_USER_PREFERENCES, backgroundPreset: 'black' }),
  );
  const dom3 = runBootScriptInSandbox(bootScript, local3, session3);
  assert.equal(dom3.snapshot().attrs['data-bs-custom-bg'], 'false');
  assert.equal(dom3.snapshot().preloadLinks.length, 0);
});

test('switching repeatedly across all 11 curated styles and default cleanly replaces every target attribute with zero residual styles', () => {
  const localStorage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  const dom = createMockDom();

  const fxAttrs = [
    'data-bs-fx-sidebar',
    'data-bs-fx-buttons',
    'data-bs-fx-panels',
    'data-bs-fx-borders',
    'data-bs-fx-player',
    'data-bs-fx-floating',
    'data-bs-fx-mini',
    'data-bs-fx-chat',
    'data-bs-fx-dialogs',
  ];

  const cycleStyles = [
    'black-smoke',
    'cyberpunk',
    'one-piece',
    'chainsaw-man',
    'demon-slayer',
    'jujutsu-kaisen',
    'luxury-gold',
    'black-clover',
    'holographic',
    'vinland-saga',
    'elfen-lied',
    'black-smoke',
    'default',
  ] as const;

  withGlobalBrowserEnv({ localStorage, sessionStorage, document: dom.document }, () => {
    for (const styleId of cycleStyles) {
      const nextPrefs: UserPreferences = {
        ...DEFAULT_USER_PREFERENCES,
        visualTheme: {
          ...DEFAULT_USER_PREFERENCES.visualTheme,
          mode: 'unified',
          globalStyle: styleId,
        },
      };
      applyPreferencesToDocument(nextPrefs);
      const snap = dom.snapshot();
      for (const attr of fxAttrs) {
        assert.equal(
          snap.attrs[attr],
          styleId,
          `Expected ${attr}="${styleId}" with zero residual style from previous theme`,
        );
      }
    }
  });
});
