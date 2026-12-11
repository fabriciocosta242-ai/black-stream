import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  ACTIVE_THEME_CACHE_STORAGE_KEY,
  applyPreferencesToDocument,
  DEFAULT_USER_PREFERENCES,
  GUEST_PREFERENCES_STORAGE_KEY,
  hasActiveVisualPersonalization,
  loadInitialPreferences,
  saveAccountThemeCache,
} from '../src/lib/preferences.ts';
import {
  VISUAL_EFFECT_STYLES,
  VISUAL_ELEMENT_TARGETS,
} from '../src/lib/visualEffects.ts';
import { HomeView } from '../src/views/HomeView.tsx';
import type { UserPreferences, VisualEffectStyleId } from '../src/shared/types.ts';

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

function createMockDom(initialAttrs?: Record<string, string>) {
  const cssVars = new Map<string, string>();
  const attrs = new Map<string, string>(Object.entries(initialAttrs ?? {}));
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

  const document = {
    documentElement,
    head: { appendChild() {} },
    createElement(tag: string) {
      return { tagName: tag.toLowerCase(), rel: '', as: '', href: '' };
    },
    querySelector() {
      return null;
    },
  };

  return {
    document,
    getAttr(name: string): string | null {
      return attrs.get(name) ?? null;
    },
    resetMutations() {
      mutations = 0;
    },
    getMutations() {
      return mutations;
    },
  };
}

function withBrowserEnv<T>(
  env: {
    localStorage: Storage;
    sessionStorage: Storage;
    document: unknown;
    extraWindow?: Record<string, unknown>;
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
    ...(env.extraWindow ?? {}),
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

function extractBootScript(): string {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
  const match = html.match(/<script\s+id="bs-theme-boot">([\s\S]*?)<\/script>/i);
  assert.ok(match && match[1], 'index.html must contain bs-theme-boot script');
  return match[1];
}

function runBootScript(
  localStorage: Storage,
  sessionStorage: Storage,
  initialAttrs?: Record<string, string>,
) {
  const dom = createMockDom(initialAttrs);
  const context = vm.createContext({
    window: { localStorage, sessionStorage },
    document: dom.document,
    Number,
    Math,
    Object,
    JSON,
    Date,
    parseInt,
    RegExp,
  });
  vm.runInContext(extractBootScript(), context);
  return dom;
}

function renderHomeMarkup(prefs: UserPreferences): string {
  const hasCustomBackground =
    prefs.backgroundPreset === 'image' && Boolean(prefs.backgroundImageDataUrl);
  const hasPersonalization = hasActiveVisualPersonalization(prefs);
  return renderToStaticMarkup(
    React.createElement(HomeView, {
      streams: [],
      loading: false,
      configStatus: null,
      hasCustomBackground,
      hasPersonalization,
      animeTheme: null,
      isAuthenticated: true,
      onStartBroadcast: () => {},
      onOpenStreams: () => {},
      onWatchStream: () => {},
    }),
  );
}

function makeStylePrefs(styleId: VisualEffectStyleId): UserPreferences {
  return {
    ...DEFAULT_USER_PREFERENCES,
    visualTheme: {
      ...DEFAULT_USER_PREFERENCES.visualTheme,
      mode: 'unified',
      globalStyle: styleId,
    },
  };
}

test('1. Original BLACK STREAM (sem personalização) preserva a faixa vermelha original (.bs-home-hero)', () => {
  const localStorage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  const dom = createMockDom();

  withBrowserEnv({ localStorage, sessionStorage, document: dom.document }, () => {
    assert.equal(hasActiveVisualPersonalization(DEFAULT_USER_PREFERENCES), false);

    applyPreferencesToDocument(DEFAULT_USER_PREFERENCES);
    assert.equal(dom.getAttr('data-bs-theme-personalized'), 'false');
    assert.equal(dom.getAttr('data-bs-custom-bg'), 'false');
    assert.equal(dom.getAttr('data-bs-fx-panels'), 'default');

    const html = renderHomeMarkup(DEFAULT_USER_PREFERENCES);
    assert.ok(
      html.includes('data-bs-hero-band="original"'),
      'Original BLACK STREAM must mark hero band as original',
    );
    assert.ok(
      html.includes('bs-home-hero'),
      'Original BLACK STREAM must keep the .bs-home-hero red stripe class',
    );

    // Non-visual behavior preferences must NOT suppress the original BLACK STREAM theme
    const nonVisualPrefs: UserPreferences = {
      ...DEFAULT_USER_PREFERENCES,
      viewerStartMuted: true,
      autoOpenFloatingPanel: true,
      showPreLivePreview: false,
      uiDensity: 'compact',
    };
    assert.equal(
      hasActiveVisualPersonalization(nonVisualPrefs),
      false,
      'Changing only non-visual settings must preserve original BLACK STREAM look',
    );
    assert.ok(renderHomeMarkup(nonVisualPrefs).includes('bs-home-hero'));
  });
});

test('2. Todas as personalizações existentes (Padrão, Anime, por elemento, fundo e cor de destaque) removem a faixa vermelha', () => {
  const localStorage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  const dom = createMockDom();

  withBrowserEnv({ localStorage, sessionStorage, document: dom.document }, () => {
    // A. Every single curated visual style (#01..#11 — Standard & Anime)
    assert.ok(
      VISUAL_EFFECT_STYLES.length >= 11,
      'Expected all 11 curated styles to be tested',
    );
    for (const style of VISUAL_EFFECT_STYLES) {
      const prefs = makeStylePrefs(style.id);
      assert.equal(
        hasActiveVisualPersonalization(prefs),
        true,
        `Style "${style.id}" must be detected as an active personalization`,
      );
      applyPreferencesToDocument(prefs);
      assert.equal(
        dom.getAttr('data-bs-theme-personalized'),
        'true',
        `Style "${style.id}" must set data-bs-theme-personalized="true"`,
      );

      const html = renderHomeMarkup(prefs);
      assert.ok(
        html.includes('data-bs-hero-band="none"'),
        `Style "${style.id}" must suppress the hero band`,
      );
      assert.ok(
        !html.includes('bs-home-hero'),
        `Style "${style.id}" must NOT include .bs-home-hero red stripe class`,
      );
    }

    // B. Per-element visual personalization on any single element target
    for (const target of VISUAL_ELEMENT_TARGETS) {
      const perElementPrefs: UserPreferences = {
        ...DEFAULT_USER_PREFERENCES,
        visualTheme: {
          ...DEFAULT_USER_PREFERENCES.visualTheme,
          mode: 'per-element',
          globalStyle: 'default',
          elementStyles: {
            ...DEFAULT_USER_PREFERENCES.visualTheme.elementStyles,
            [target.id]: 'luxury-gold',
          },
        },
      };
      assert.equal(
        hasActiveVisualPersonalization(perElementPrefs),
        true,
        `Per-element personalization on "${target.id}" must suppress original red stripe`,
      );
      assert.ok(
        !renderHomeMarkup(perElementPrefs).includes('bs-home-hero'),
        `Per-element personalization on "${target.id}" must omit .bs-home-hero`,
      );
    }

    // C. Background presets (graphite, darkgray) and custom image
    const bgVariants: UserPreferences[] = [
      { ...DEFAULT_USER_PREFERENCES, backgroundPreset: 'graphite' },
      { ...DEFAULT_USER_PREFERENCES, backgroundPreset: 'darkgray' },
      {
        ...DEFAULT_USER_PREFERENCES,
        backgroundPreset: 'image',
        backgroundImageDataUrl: '/api/media/bg_custom.webp',
      },
    ];
    for (const bgPrefs of bgVariants) {
      assert.equal(
        hasActiveVisualPersonalization(bgPrefs),
        true,
        `Background preset "${bgPrefs.backgroundPreset}" must suppress original red stripe`,
      );
      assert.ok(!renderHomeMarkup(bgPrefs).includes('bs-home-hero'));
    }

    // D. Non-default accent colors (presets + custom)
    const accentVariants: UserPreferences[] = [
      { ...DEFAULT_USER_PREFERENCES, accentPreset: 'blue' },
      { ...DEFAULT_USER_PREFERENCES, accentPreset: 'purple' },
      { ...DEFAULT_USER_PREFERENCES, accentPreset: 'green' },
      { ...DEFAULT_USER_PREFERENCES, accentPreset: 'orange' },
      { ...DEFAULT_USER_PREFERENCES, accentPreset: 'pink' },
      {
        ...DEFAULT_USER_PREFERENCES,
        accentPreset: 'custom',
        customAccentHex: '#00F0FF',
      },
    ];
    for (const accentPrefs of accentVariants) {
      assert.equal(
        hasActiveVisualPersonalization(accentPrefs),
        true,
        `Accent preset "${accentPrefs.accentPreset}" must suppress original red stripe`,
      );
      assert.ok(!renderHomeMarkup(accentPrefs).includes('bs-home-hero'));
    }

    // E. Future personalization guarantee: any future non-'default' visual style works automatically
    const futureStylePrefs = makeStylePrefs(
      'future-aurora-theme' as VisualEffectStyleId,
    );
    assert.equal(
      hasActiveVisualPersonalization(futureStylePrefs),
      true,
      'Any future non-default style ID must automatically suppress the original red stripe',
    );
    assert.ok(!renderHomeMarkup(futureStylePrefs).includes('bs-home-hero'));
  });
});

test('3, 4 & 5. Alternância Original -> Personalização -> Original -> Entre Personalizações funciona sem vazamento', () => {
  const localStorage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  const dom = createMockDom();

  withBrowserEnv({ localStorage, sessionStorage, document: dom.document }, () => {
    // Start in Original
    applyPreferencesToDocument(DEFAULT_USER_PREFERENCES);
    assert.equal(dom.getAttr('data-bs-theme-personalized'), 'false');
    assert.ok(renderHomeMarkup(DEFAULT_USER_PREFERENCES).includes('bs-home-hero'));

    // Switch Original -> Personalization (Cyberpunk)
    const cyberpunkPrefs = makeStylePrefs('cyberpunk');
    applyPreferencesToDocument(cyberpunkPrefs);
    assert.equal(dom.getAttr('data-bs-theme-personalized'), 'true');
    assert.ok(!renderHomeMarkup(cyberpunkPrefs).includes('bs-home-hero'));

    // Switch Personalization -> Original
    applyPreferencesToDocument(DEFAULT_USER_PREFERENCES);
    assert.equal(dom.getAttr('data-bs-theme-personalized'), 'false');
    assert.ok(renderHomeMarkup(DEFAULT_USER_PREFERENCES).includes('bs-home-hero'));

    // Switch across multiple personalizations consecutively (Standard + Anime + Bg)
    const sequence: UserPreferences[] = [
      makeStylePrefs('holographic'),
      makeStylePrefs('luxury-gold'),
      makeStylePrefs('black-smoke'),
      makeStylePrefs('one-piece'),
      makeStylePrefs('black-clover'),
      makeStylePrefs('chainsaw-man'),
      makeStylePrefs('vinland-saga'),
      makeStylePrefs('cyberpunk'),
      makeStylePrefs('elfen-lied'),
      { ...DEFAULT_USER_PREFERENCES, backgroundPreset: 'graphite' },
      { ...DEFAULT_USER_PREFERENCES, accentPreset: 'purple' },
    ];
    for (const stepPrefs of sequence) {
      applyPreferencesToDocument(stepPrefs);
      assert.equal(dom.getAttr('data-bs-theme-personalized'), 'true');
      assert.ok(
        !renderHomeMarkup(stepPrefs).includes('bs-home-hero'),
        'Red stripe must never reappear while switching between personalizations',
      );
    }

    // Finally return to Original -> red stripe must cleanly reappear
    applyPreferencesToDocument(DEFAULT_USER_PREFERENCES);
    assert.equal(dom.getAttr('data-bs-theme-personalized'), 'false');
    assert.ok(renderHomeMarkup(DEFAULT_USER_PREFERENCES).includes('bs-home-hero'));
  });
});

test('6. Comportamento idêntico no Site / Web, Mobile Web e Desktop Windows (boot script + hidratação com 0 mutações)', () => {
  const platforms: {
    name: string;
    initialAttrs: Record<string, string>;
    extraWindow: Record<string, unknown>;
  }[] = [
    {
      name: 'Site / Web',
      initialAttrs: {},
      extraWindow: { innerWidth: 1440 },
    },
    {
      name: 'Mobile Web',
      initialAttrs: {},
      extraWindow: { innerWidth: 390 },
    },
    {
      name: 'Desktop Windows',
      initialAttrs: { 'data-bs-platform': 'desktop' },
      extraWindow: {
        innerWidth: 1280,
        blackStreamDesktop: { isElectron: true, platform: 'win32' },
      },
    },
  ];

  const cases: {
    label: string;
    prefs: UserPreferences;
    isAccount: boolean;
    expectedPersonalized: 'true' | 'false';
    expectHeroBand: boolean;
  }[] = [
    {
      label: 'Original BLACK STREAM',
      prefs: DEFAULT_USER_PREFERENCES,
      isAccount: false,
      expectedPersonalized: 'false',
      expectHeroBand: true,
    },
    {
      label: 'Holográfico (Standard)',
      prefs: makeStylePrefs('holographic'),
      isAccount: false,
      expectedPersonalized: 'true',
      expectHeroBand: false,
    },
    {
      label: 'Luxo Dourado (Standard)',
      prefs: makeStylePrefs('luxury-gold'),
      isAccount: false,
      expectedPersonalized: 'true',
      expectHeroBand: false,
    },
    {
      label: 'BLACK SMOKE (Standard)',
      prefs: makeStylePrefs('black-smoke'),
      isAccount: false,
      expectedPersonalized: 'true',
      expectHeroBand: false,
    },
    {
      label: 'BLACK CLOVER (Anime account)',
      prefs: makeStylePrefs('black-clover'),
      isAccount: true,
      expectedPersonalized: 'true',
      expectHeroBand: false,
    },
    {
      label: 'Chainsaw Man (Anime account)',
      prefs: makeStylePrefs('chainsaw-man'),
      isAccount: true,
      expectedPersonalized: 'true',
      expectHeroBand: false,
    },
    {
      label: 'Vinland Saga (Anime account)',
      prefs: makeStylePrefs('vinland-saga'),
      isAccount: true,
      expectedPersonalized: 'true',
      expectHeroBand: false,
    },
    {
      label: 'Cyberpunk (Anime account)',
      prefs: makeStylePrefs('cyberpunk'),
      isAccount: true,
      expectedPersonalized: 'true',
      expectHeroBand: false,
    },
    {
      label: 'Elfen Lied (Anime account)',
      prefs: makeStylePrefs('elfen-lied'),
      isAccount: true,
      expectedPersonalized: 'true',
      expectHeroBand: false,
    },
  ];

  for (const platform of platforms) {
    for (const tc of cases) {
      const localStorage = new MemoryStorage();
      const sessionStorage = new MemoryStorage();

      if (tc.isAccount) {
        withBrowserEnv(
          {
            localStorage,
            sessionStorage,
            document: createMockDom().document,
            extraWindow: platform.extraWindow,
          },
          () => saveAccountThemeCache('user-test', tc.prefs, true),
        );
      } else {
        localStorage.setItem(
          GUEST_PREFERENCES_STORAGE_KEY,
          JSON.stringify(tc.prefs),
        );
      }

      // 1. Pre-paint boot script runs before React mounts
      const dom = runBootScript(
        localStorage,
        sessionStorage,
        platform.initialAttrs,
      );
      assert.equal(
        dom.getAttr('data-bs-theme-personalized'),
        tc.expectedPersonalized,
        `[${platform.name}] Pre-paint data-bs-theme-personalized mismatch for ${tc.label}`,
      );

      // 2. React hydration applies preferences with 0 mutations (zero flash!)
      dom.resetMutations();
      const loaded = withBrowserEnv(
        {
          localStorage,
          sessionStorage,
          document: dom.document,
          extraWindow: platform.extraWindow,
        },
        () => {
          const initial = loadInitialPreferences();
          applyPreferencesToDocument(initial);
          return initial;
        },
      );
      assert.equal(
        dom.getMutations(),
        0,
        `[${platform.name}] Expected 0 DOM hydration mutations for ${tc.label}`,
      );
      assert.equal(
        dom.getAttr('data-bs-theme-personalized'),
        tc.expectedPersonalized,
      );

      // 3. HomeView renders matching hero band state
      const html = renderHomeMarkup(loaded);
      assert.equal(
        html.includes('bs-home-hero'),
        tc.expectHeroBand,
        `[${platform.name}] HomeView .bs-home-hero mismatch for ${tc.label}`,
      );

      // Keep cache key cleanly isolated per test case
      assert.equal(
        Boolean(localStorage.getItem(ACTIVE_THEME_CACHE_STORAGE_KEY)),
        tc.isAccount,
      );
    }
  }
});

test('7. CSS raiz suprime .bs-home-hero universalmente para personalizações sem afetar tema original nem efeitos próprios', () => {
  const indexCss = fs.readFileSync(
    path.resolve(process.cwd(), 'src/index.css'),
    'utf8',
  );

  // Original red radial gradient remains intact for the uncustomized theme
  assert.ok(
    indexCss.includes(
      'background: radial-gradient(65% 80% at 15% 0%, rgba(185, 28, 28, 0.16) 0%, rgba(6, 6, 8, 0) 70%);',
    ),
    'Original .bs-home-hero red radial-gradient must stay intact',
  );

  // Universal personalization suppression selectors exist (no hardcoded 4-theme allowlist)
  assert.ok(
    indexCss.includes('html[data-bs-custom-bg="true"] .bs-home-hero,'),
    'Custom background suppression selector must remain intact',
  );
  assert.ok(
    indexCss.includes('html[data-bs-theme-personalized="true"] .bs-home-hero,'),
    'Universal data-bs-theme-personalized suppression selector must be present',
  );
  assert.ok(
    indexCss.includes(
      'html[data-bs-fx-panels]:not([data-bs-fx-panels="default"]) .bs-home-hero,',
    ),
    'Universal non-default panels fallback suppression selector must be present',
  );
  assert.ok(
    indexCss.includes(
      'html[data-bs-fx-sidebar]:not([data-bs-fx-sidebar="default"]) .bs-home-hero,',
    ),
    'Universal non-default sidebar fallback suppression selector must be present',
  );

  // Personalization effects (BLACK SMOKE waves + Anime backdrops) remain completely preserved
  assert.ok(indexCss.includes('.bs-black-smoke-stage'));
  assert.ok(indexCss.includes('.bs-anime-main-stage'));
  assert.ok(indexCss.includes('.bs-anime-main-black-clover'));
  assert.ok(indexCss.includes('.bs-anime-main-chainsaw-man'));
  assert.ok(indexCss.includes('.bs-anime-main-vinland-saga'));
  assert.ok(indexCss.includes('.bs-anime-main-cyberpunk'));
  assert.ok(indexCss.includes('.bs-anime-main-elfen-lied'));
});
