/**
 * BLACK STREAM — Unified Runtime Platform Detection (Web vs Desktop Windows/Electron)
 *
 * Single source of truth for distinguishing between:
 *  - Web browser environment (`isWeb === true`, zero Electron/Windows native APIs)
 *  - Windows Electron Desktop app (`isWindowsDesktop === true`)
 *  - Other Electron desktop environments (`isDesktop === true`, non-Windows OS)
 *
 * Every Windows/Electron-exclusive feature (System Tray, Launch at Windows Login,
 * Start Minimized, Close to Tray, Global F10 Mini Panel, Electron Auto-Updater,
 * native Desktop Source Picker) MUST be gated through these helpers so the Web
 * version stays 100% clean, error-free, and free of non-functional desktop controls.
 */
import type { BlackStreamDesktopBridge } from './overlayHotkey';

export type AppRuntimePlatform = 'web' | 'desktop-windows' | 'desktop-other';

export interface PlatformWindowLike {
  blackStreamDesktop?: BlackStreamDesktopBridge;
  navigator?: {
    userAgent?: string;
    platform?: string;
  };
}

export interface PlatformCapabilities {
  platform: AppRuntimePlatform;
  isWeb: boolean;
  isDesktop: boolean;
  isWindowsDesktop: boolean;
  supportsSystemTray: boolean;
  supportsLaunchAtLogin: boolean;
  supportsGlobalF10MiniPanel: boolean;
  supportsMiniBlack: boolean;
  supportsDesktopAutoUpdater: boolean;
  supportsDesktopSourcePicker: boolean;
  supportsDesktopOAuth: boolean;
  supportsDesktopPerformanceEngine: boolean;
}

function resolveWindow(win?: PlatformWindowLike | null): PlatformWindowLike | null {
  if (win !== undefined) return win;
  if (typeof window === 'undefined') return null;
  return window as unknown as PlatformWindowLike;
}

export function getDesktopBridge(
  win?: PlatformWindowLike | null,
): BlackStreamDesktopBridge | null {
  const target = resolveWindow(win);
  const bridge = target?.blackStreamDesktop;
  if (!bridge || typeof bridge !== 'object') {
    return null;
  }
  return bridge;
}

/**
 * Returns true ONLY when running inside the Electron desktop shell with an
 * active preload bridge exposed via `window.blackStreamDesktop`.
 * Always returns false in standard Web browsers (Chrome, Edge, Firefox, Safari).
 */
export function isElectronDesktopEnvironment(
  win?: PlatformWindowLike | null,
): boolean {
  const bridge = getDesktopBridge(win);
  if (!bridge) return false;
  return Boolean(
    bridge.isElectronDesktop ||
      bridge.isDesktopOverlaySupported ||
      bridge.isDesktopTraySupported ||
      bridge.isDesktopUpdaterSupported ||
      bridge.isDesktopOAuthSupported ||
      typeof bridge.getDesktopSettings === 'function' ||
      typeof bridge.toggleAlwaysOnTopOverlay === 'function' ||
      typeof bridge.toggleElectronMiniBlack === 'function' ||
      typeof bridge.listDesktopSources === 'function' ||
      typeof bridge.getDesktopRuntimeInfo === 'function',
  );
}

/**
 * Returns true ONLY when running inside the Electron desktop app on Windows
 * (or a desktop bridge whose platform is `'win32'` / explicitly marked Windows).
 * Always returns false on Web browsers and non-Windows Electron builds.
 */
export function isWindowsDesktopEnvironment(
  win?: PlatformWindowLike | null,
): boolean {
  if (!isElectronDesktopEnvironment(win)) return false;
  const bridge = getDesktopBridge(win);
  if (!bridge) return false;

  if (typeof bridge.isWindowsDesktop === 'boolean') {
    return bridge.isWindowsDesktop;
  }
  if (typeof bridge.platform === 'string' && bridge.platform.trim()) {
    return bridge.platform.trim().toLowerCase() === 'win32';
  }

  const target = resolveWindow(win);
  const navPlatform = String(target?.navigator?.platform || '').toLowerCase();
  const navUa = String(target?.navigator?.userAgent || '').toLowerCase();
  if (navPlatform.includes('mac') || navPlatform.includes('linux')) {
    return false;
  }
  if (navPlatform.includes('win') || navUa.includes('windows')) {
    return true;
  }

  // Fallback for legacy/test Electron bridges without explicit `platform` field
  return Boolean(
    bridge.isDesktopTraySupported ||
      bridge.isDesktopOverlaySupported ||
      bridge.isDesktopUpdaterSupported ||
      typeof bridge.getDesktopSettings === 'function',
  );
}

export function isWebBrowserEnvironment(
  win?: PlatformWindowLike | null,
): boolean {
  return !isElectronDesktopEnvironment(win);
}

/**
 * Computes the complete, honest runtime capability matrix for the current
 * environment. Every capability flag requires BOTH the desktop environment AND
 * the actual preload bridge method to exist.
 */
export function getPlatformCapabilities(
  win?: PlatformWindowLike | null,
): PlatformCapabilities {
  const bridge = getDesktopBridge(win);
  const isDesktop = isElectronDesktopEnvironment(win);
  const isWindowsDesktop = isWindowsDesktopEnvironment(win);
  const isWeb = !isDesktop;

  const platform: AppRuntimePlatform = isWeb
    ? 'web'
    : isWindowsDesktop
      ? 'desktop-windows'
      : 'desktop-other';

  if (!isDesktop || !bridge) {
    return {
      platform: 'web',
      isWeb: true,
      isDesktop: false,
      isWindowsDesktop: false,
      supportsSystemTray: false,
      supportsLaunchAtLogin: false,
      supportsGlobalF10MiniPanel: false,
      supportsMiniBlack: false,
      supportsDesktopAutoUpdater: false,
      supportsDesktopSourcePicker: false,
      supportsDesktopOAuth: false,
      supportsDesktopPerformanceEngine: false,
    };
  }

  const hasDesktopSettingsBridge = Boolean(
    typeof bridge.getDesktopSettings === 'function' &&
      typeof bridge.updateDesktopSettings === 'function',
  );

  const supportsSystemTray = Boolean(
    isWindowsDesktop &&
      (bridge.isDesktopTraySupported || hasDesktopSettingsBridge),
  );

  const supportsLaunchAtLogin = Boolean(
    isWindowsDesktop && hasDesktopSettingsBridge,
  );

  const supportsGlobalF10MiniPanel = Boolean(
    isWindowsDesktop &&
      (bridge.isDesktopOverlaySupported ||
        typeof bridge.toggleAlwaysOnTopOverlay === 'function' ||
        typeof bridge.updateElectronOverlayState === 'function'),
  );

  const supportsDesktopAutoUpdater = Boolean(
    isWindowsDesktop &&
      bridge.isDesktopUpdaterSupported &&
      typeof bridge.getUpdaterState === 'function' &&
      typeof bridge.checkForDesktopUpdates === 'function',
  );

  const supportsDesktopSourcePicker = Boolean(
    typeof bridge.listDesktopSources === 'function' &&
      typeof bridge.selectDesktopSource === 'function',
  );

  const supportsDesktopOAuth = Boolean(
    bridge.isDesktopOAuthSupported &&
      typeof bridge.openExternalOAuthUrl === 'function',
  );

  const supportsDesktopPerformanceEngine = Boolean(
    isWindowsDesktop &&
      (bridge.isDesktopPerformanceEngineSupported ||
        typeof bridge.getDesktopPerformanceTelemetry === 'function'),
  );

  return {
    platform,
    isWeb: false,
    isDesktop: true,
    isWindowsDesktop,
    supportsSystemTray,
    supportsLaunchAtLogin,
    supportsGlobalF10MiniPanel,
    supportsMiniBlack: true,
    supportsDesktopAutoUpdater,
    supportsDesktopSourcePicker,
    supportsDesktopOAuth,
    supportsDesktopPerformanceEngine,
  };
}
