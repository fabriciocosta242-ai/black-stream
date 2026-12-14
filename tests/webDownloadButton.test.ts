import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BLACK_STREAM_WINDOWS_DOWNLOAD_URL,
  BLACK_STREAM_WINDOWS_INSTALLER_FILENAME,
  BLACK_STREAM_WINDOWS_RELEASE_INFO,
  Sidebar,
} from '../src/components/Sidebar.tsx';
import {
  DEFAULT_USER_PREFERENCES,
  resolveAccentColors,
} from '../src/lib/preferences.ts';
import type { PlatformWindowLike } from '../src/lib/platform.ts';
import type { UserPreferences, VisualEffectStyleId } from '../src/shared/types.ts';

function withSimulatedWindow<T>(win: PlatformWindowLike | undefined, fn: () => T): T {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  if (win === undefined) {
    delete (globalThis as Record<string, unknown>).window;
  } else {
    (globalThis as Record<string, unknown>).window = win;
  }
  try {
    return fn();
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }
}

function buildTestPreferences(styleOverride?: VisualEffectStyleId): UserPreferences {
  const preferences: UserPreferences = {
    ...DEFAULT_USER_PREFERENCES,
    sidebarCustomColors: { ...DEFAULT_USER_PREFERENCES.sidebarCustomColors },
    visualTheme: {
      ...DEFAULT_USER_PREFERENCES.visualTheme,
      elementStyles: { ...DEFAULT_USER_PREFERENCES.visualTheme.elementStyles },
      controls: { ...DEFAULT_USER_PREFERENCES.visualTheme.controls },
    },
  };
  if (styleOverride) {
    preferences.visualTheme.globalStyle = styleOverride;
    preferences.visualTheme.elementStyles.sidebar = styleOverride;
    preferences.visualTheme.elementStyles.buttons = styleOverride;
  }
  return preferences;
}

function renderSidebarHtml(
  win: PlatformWindowLike,
  styleOverride?: VisualEffectStyleId,
): string {
  const preferences = buildTestPreferences(styleOverride);
  return withSimulatedWindow(win, () =>
    renderToStaticMarkup(
      React.createElement(Sidebar, {
        activeTab: 'home',
        activeStreamsCount: 0,
        user: null,
        preferences,
        onSelectTab: () => {},
        onStartBroadcast: () => {},
      }),
    ),
  );
}

const WEB_BROWSER_WINDOW: PlatformWindowLike = {
  navigator: {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/134.0.0.0 Safari/537.36',
    platform: 'Win32',
  },
};

const ELECTRON_DESKTOP_WINDOW: PlatformWindowLike = {
  navigator: {
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/45.0.0',
    platform: 'Win32',
  },
  blackStreamDesktop: {
    isElectronDesktop: true,
    platform: 'win32',
    isWindowsDesktop: true,
    listDesktopSources: async () => [],
    selectDesktopSource: async () => ({ ok: true }),
  },
};

test('Web main menu renders BAIXAR BLACK STREAM button with exact direct v1.0.5 installer download link', () => {
  const html = renderSidebarHtml(WEB_BROWSER_WINDOW);

  // Split desktop <aside> and mobile <header>
  const asideMatch = html.match(/<aside[\s\S]*?<\/aside>/);
  const headerMatch = html.match(/<header[\s\S]*?<\/header>/);
  assert.ok(asideMatch, 'Desktop Web sidebar <aside> must render');
  assert.ok(headerMatch, 'Mobile <header> must remain intact');

  const asideHtml = asideMatch[0];
  const headerHtml = headerMatch[0];

  // Exact button text and direct installer download attributes in desktop Web menu
  assert.ok(asideHtml.includes('BAIXAR BLACK STREAM'), 'Must display exact text BAIXAR BLACK STREAM');
  assert.ok(
    asideHtml.includes(`href="${BLACK_STREAM_WINDOWS_DOWNLOAD_URL}"`),
    'Must link directly to the v1.0.5 Windows .exe installer URL',
  );
  assert.ok(
    asideHtml.includes(`download="${BLACK_STREAM_WINDOWS_INSTALLER_FILENAME}"`),
    'Must include download attribute with exact installer filename',
  );
  assert.equal(
    BLACK_STREAM_WINDOWS_DOWNLOAD_URL,
    'https://github.com/fabriciocosta242-ai/black-stream/releases/download/v1.0.5/BLACK-STREAM-Setup-1.0.5-x64.exe',
  );
  assert.equal(
    BLACK_STREAM_WINDOWS_INSTALLER_FILENAME,
    'BLACK-STREAM-Setup-1.0.5-x64.exe',
  );
  assert.deepEqual(BLACK_STREAM_WINDOWS_RELEASE_INFO, {
    appName: 'BLACK STREAM',
    version: '1.0.5',
    platform: 'Windows 64 bits (x64)',
    approximateSize: '137,64 MB',
    status: 'Versão estável oficial',
  });
  assert.ok(
    asideHtml.includes('v1.0.5') &&
      asideHtml.includes('Windows 64 bits (x64)') &&
      asideHtml.includes('137,64 MB') &&
      asideHtml.includes('Versão estável oficial'),
    'Must expose updated v1.0.5 release metadata on the download control',
  );

  // Must NOT open GitHub Releases page or use target="_blank"
  assert.ok(!asideHtml.includes('/releases/tag/'), 'Must not point to GitHub Releases HTML page');
  const downloadAnchorMatch = asideHtml.match(/<a[^>]*data-web-desktop-download="true"[^>]*>/);
  assert.ok(downloadAnchorMatch, 'Download anchor must render with data-web-desktop-download="true"');
  assert.ok(
    !downloadAnchorMatch[0].includes('target='),
    'Download anchor must not force opening a new browser tab/page',
  );

  // Preserves all existing main menu items and TRANSMITIR button
  assert.ok(asideHtml.includes('TRANSMITIR'), 'TRANSMITIR button must be preserved');
  assert.ok(asideHtml.includes('Início'));
  assert.ok(asideHtml.includes('Transmissões'));
  assert.ok(asideHtml.includes('Personalização'));
  assert.ok(asideHtml.includes('Criar conta'));
  assert.ok(asideHtml.includes('Configurações'));

  // Mobile header must NOT be altered
  assert.ok(
    !headerHtml.includes('BAIXAR BLACK STREAM'),
    'Mobile header must remain untouched',
  );
});

test('Electron Desktop app does NOT render the Web download button', () => {
  const html = renderSidebarHtml(ELECTRON_DESKTOP_WINDOW);
  assert.ok(
    !html.includes('BAIXAR BLACK STREAM'),
    'Electron Desktop sidebar must NOT show the Web download button',
  );
  assert.ok(
    !html.includes('data-web-desktop-download'),
    'Electron Desktop sidebar must NOT render the download anchor',
  );
  assert.ok(html.includes('TRANSMITIR'), 'Electron Desktop TRANSMITIR button must remain intact');
});

test('Download button inherits the existing personalization system across all themes without independent styles', () => {
  const css = fs.readFileSync(path.resolve('src/index.css'), 'utf8');
  const themes: VisualEffectStyleId[] = [
    'default',
    'holographic',
    'cyberpunk',
    'black-smoke',
    'luxury-gold',
    'one-piece',
    'chainsaw-man',
    'demon-slayer',
    'jujutsu-kaisen',
    'black-clover',
    'vinland-saga',
    'elfen-lied',
  ];

  // Accent color changes propagate via shared --bs-accent / --bs-accent-rgb CSS variables
  const defaultPrefs = buildTestPreferences('default');
  const customPurplePrefs: UserPreferences = {
    ...defaultPrefs,
    accentPreset: 'custom',
    customAccentHex: '#7C3AED',
  };
  assert.notEqual(
    resolveAccentColors(defaultPrefs).hex,
    resolveAccentColors(customPurplePrefs).hex,
    'Custom accent preference must resolve distinct accent hex consumed by .bs-accent-bg',
  );
  assert.notEqual(
    resolveAccentColors(defaultPrefs).rgb,
    resolveAccentColors(customPurplePrefs).rgb,
    'Custom accent preference must resolve distinct accent rgb consumed by .bs-red-glow',
  );

  for (const theme of themes) {
    const html = renderSidebarHtml(WEB_BROWSER_WINDOW, theme);
    const anchorMatch = html.match(/<a[^>]*data-web-desktop-download="true"[^>]*>/);
    assert.ok(anchorMatch, `Download button must render for theme ${theme}`);
    const anchorTag = anchorMatch[0];

    // Inherits existing button personalization classes (shared with TRANSMITIR)
    assert.ok(anchorTag.includes('bs-fx-btn'), `Must carry .bs-fx-btn on theme ${theme}`);
    assert.ok(anchorTag.includes('bs-accent-bg'), `Must carry .bs-accent-bg on theme ${theme}`);
    assert.ok(anchorTag.includes('bs-red-glow'), `Must carry .bs-red-glow on theme ${theme}`);

    // No hardcoded inline colors or independent theme styling
    assert.ok(!anchorTag.includes('style='), `Must not hardcode inline styles on theme ${theme}`);

    // Verify src/index.css styles .bs-fx-btn (tag-agnostic, so <a> inherits every rule automatically)
    if (theme !== 'default') {
      assert.ok(
        css.includes(`html[data-bs-fx-buttons="${theme}"] .bs-fx-btn`),
        `src/index.css must target .bs-fx-btn for theme ${theme}`,
      );
    }
  }
});
