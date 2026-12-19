import { memo, useMemo, type CSSProperties } from 'react';
import {
  Download,
  Home,
  Palette,
  PanelLeftClose,
  Radio,
  Settings,
  Tv,
  User,
  UserPlus,
} from 'lucide-react';
import { isWebBrowserEnvironment } from '../lib/platform';
import {
  SECTION_DEFAULT_COLORS,
  hexToRgbTuple,
  lightenHex,
} from '../lib/preferences';
import {
  isAnimeThemeId,
  resolveEffectiveElementStyle,
} from '../lib/visualEffects';
import type {
  PresenceStatus,
  PublicUser,
  UserPreferences,
} from '../shared/types';
import { AnimeBrandLogo } from './AnimeBrandLogo';
import {
  AnimeSidebarBackdrop,
  AnimeSidebarItemStage,
} from './AnimeThemeEngine';
import { PresenceBadge, PresenceStatusSelector } from './PresenceBadge';
import { ResolvedMediaImg } from './ResolvedMedia';

export const BLACK_STREAM_WINDOWS_INSTALLER_FILENAME =
  'BLACK-STREAM-Setup-1.0.6-x64.exe';
export const BLACK_STREAM_WINDOWS_DOWNLOAD_URL =
  'https://github.com/fabriciocosta242-ai/black-stream/releases/download/v1.0.6/BLACK-STREAM-Setup-1.0.6-x64.exe';
export const BLACK_STREAM_WINDOWS_RELEASE_INFO = {
  appName: 'BLACK STREAM',
  version: '1.0.6',
  platform: 'Windows 64 bits (x64)',
  approximateSize: '137,64 MB',
  status: 'Versão estável oficial',
} as const;

export type SidebarTab =
  | 'home'
  | 'streams'
  | 'personalization'
  | 'account'
  | 'settings';

interface SidebarProps {
  activeTab: SidebarTab;
  activeStreamsCount: number;
  user: PublicUser | null;
  preferences: UserPreferences;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onSelectTab: (tab: SidebarTab) => void;
  onPrefetchTab?: (tab: SidebarTab) => void;
  onStartBroadcast: () => void;
  onPrefetchBroadcast?: () => void;
  onChangePresenceStatus?: (status: PresenceStatus) => void;
}

interface SidebarNavDescriptor {
  id: SidebarTab;
  label: string;
  icon: typeof Home;
  sectionKey: keyof UserPreferences['sidebarCustomColors'];
  subduedGlow?: boolean;
}

function resolveSectionColor(
  sectionKey: keyof UserPreferences['sidebarCustomColors'],
  preferences: UserPreferences,
): string {
  if (preferences.sidebarThemeMode === 'unified') {
    return sectionKey === 'settings'
      ? '#71717A'
      : preferences.sidebarUnifiedColor;
  }
  if (preferences.sidebarThemeMode === 'custom') {
    return preferences.sidebarCustomColors[sectionKey];
  }
  return SECTION_DEFAULT_COLORS[sectionKey];
}

function buildSectionVisualVars(
  hex: string,
  preferences: UserPreferences,
  subduedGlow = false,
): {
  style: CSSProperties;
  iconColor: string;
} {
  const [r, g, b] = hexToRgbTuple(hex);
  const lightIcon = lightenHex(hex, subduedGlow ? 0.5 : 0.45);
  const glowFactor = preferences.sidebarGlowEnabled
    ? (preferences.sidebarGlowIntensity / 100) * (subduedGlow ? 0.45 : 1)
    : 0;

  const style = {
    '--bs-item-hex': hex,
    '--bs-item-rgb': `${r}, ${g}, ${b}`,
    '--bs-item-light': lightIcon,
    '--bs-item-glow': glowFactor.toFixed(2),
  } as CSSProperties;

  return {
    style,
    iconColor: lightIcon,
  };
}

export const Sidebar = memo(function Sidebar({
  activeTab,
  activeStreamsCount,
  user,
  preferences,
  collapsed = false,
  onToggleCollapse,
  onSelectTab,
  onPrefetchTab,
  onStartBroadcast,
  onPrefetchBroadcast,
  onChangePresenceStatus,
}: SidebarProps) {
  const isAuthenticated = Boolean(user);
  const showWebDesktopDownload = isWebBrowserEnvironment();
  const sidebarStyleId = resolveEffectiveElementStyle(
    preferences.visualTheme,
    'sidebar',
  );
  const isBlackSmokeSidebar = sidebarStyleId === 'black-smoke';
  const activeAnimeSidebar = isAnimeThemeId(sidebarStyleId)
    ? sidebarStyleId
    : null;
  const navItems = useMemo<SidebarNavDescriptor[]>(
    () => [
      {
        id: 'home',
        label: 'Início',
        icon: Home,
        sectionKey: 'home',
      },
      {
        id: 'streams',
        label: 'Transmissões',
        icon: Tv,
        sectionKey: 'streams',
      },
      {
        id: 'personalization',
        label: 'Personalização',
        icon: Palette,
        sectionKey: 'personalization',
      },
      {
        id: 'account',
        label: isAuthenticated ? 'Perfil' : 'Criar conta',
        icon: isAuthenticated ? User : UserPlus,
        sectionKey: 'account',
      },
      {
        id: 'settings',
        label: 'Configurações',
        icon: Settings,
        sectionKey: 'settings',
        subduedGlow: true,
      },
    ],
    [isAuthenticated],
  );

  return (
    <>
      {/* Desktop Fixed Left Sidebar */}
      <aside
        aria-label="Navegação principal"
        aria-hidden={collapsed}
        className={`bs-fx-sidebar hidden md:flex md:w-[284px] md:shrink-0 md:flex-col md:fixed md:inset-y-0 md:left-0 z-30 overflow-hidden border-r border-white/[0.08] bg-[#080608]/95 backdrop-blur-md transition-transform duration-200 ${
          collapsed
            ? 'md:-translate-x-full md:pointer-events-none'
            : 'md:translate-x-0'
        }`}
      >
        {isBlackSmokeSidebar && (
          <div aria-hidden="true" className="bs-smoke-sidebar-stage">
            <div className="bs-smoke-sidebar-wave bs-smoke-sidebar-wave-far" />
            <div className="bs-smoke-sidebar-wave bs-smoke-sidebar-wave-near" />
          </div>
        )}
        {activeAnimeSidebar && (
          <AnimeSidebarBackdrop theme={activeAnimeSidebar} />
        )}

        <div
          className={`relative z-10 h-16 flex items-center justify-between border-b border-white/[0.07] ${
            activeAnimeSidebar ? 'px-4' : 'px-6'
          }`}
        >
          <button
            type="button"
            onClick={() => onSelectTab('home')}
            className="bs-brand-wordmark font-display text-lg font-bold tracking-tight text-white cursor-pointer text-left whitespace-nowrap shrink-0 flex items-center"
            aria-label="BLACK STREAM — Início"
          >
            {activeAnimeSidebar ? (
              <AnimeBrandLogo theme={activeAnimeSidebar} size="sidebar" />
            ) : (
              <>
                <span className="bs-brand-black">BLACK</span>{' '}
                <span className="bs-brand-stream text-[var(--bs-accent-bright)]">STREAM</span>
              </>
            )}
          </button>

          {onToggleCollapse && (
            <button
              type="button"
              onClick={onToggleCollapse}
              title="Recolher menu lateral"
              aria-label="Recolher menu lateral"
              className="w-8 h-8 rounded-lg text-[#A1A1AA] hover:text-white hover:bg-white/[0.06] inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}
        </div>

        <nav className="relative z-10 flex-1 px-3.5 py-5 space-y-2.5 overflow-y-auto" aria-label="Menu">
          {navItems.map((item, idx) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const hex = resolveSectionColor(item.sectionKey, preferences);
            const visual = buildSectionVisualVars(
              hex,
              preferences,
              Boolean(item.subduedGlow),
            );

            const isOnePiecePersonalization =
              activeAnimeSidebar === 'one-piece' && item.id === 'personalization';
            const isBlackCloverAccount =
              activeAnimeSidebar === 'black-clover' && item.id === 'account';
            const resolvedIconColor = isOnePiecePersonalization
              ? '#FACC15'
              : isBlackCloverAccount
                ? '#DEC78D'
                : visual.iconColor;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                onMouseEnter={() => onPrefetchTab?.(item.id)}
                onFocus={() => onPrefetchTab?.(item.id)}
                aria-current={active ? 'page' : undefined}
                data-active={active ? 'true' : 'false'}
                data-nav-tab={item.id}
                data-subdued={item.subduedGlow ? 'true' : 'false'}
                style={visual.style}
                className={`bs-sidebar-item w-full min-h-[46px] px-3.5 py-2.5 rounded-xl text-sm font-medium flex items-center justify-between gap-3 border cursor-pointer ${
                  active ? 'text-white font-semibold' : 'text-[#E4E4E7] hover:text-white'
                }`}
              >
                {isBlackSmokeSidebar && (
                  <span aria-hidden="true" className="bs-smoke-item-stage">
                    <span
                      className="bs-smoke-item-wave"
                      style={
                        {
                          '--bs-breeze-delay': `${-(idx * 2.1)}s`,
                          '--bs-breeze-speed': `${(2.15 + (idx % 3) * 0.35).toFixed(2)}`,
                        } as CSSProperties
                      }
                    />
                  </span>
                )}
                {activeAnimeSidebar && (
                  <AnimeSidebarItemStage
                    theme={activeAnimeSidebar}
                    tabId={item.id}
                  />
                )}

                <span className="relative z-10 flex items-center gap-2.5 shrink-0">
                  <Icon
                    data-icon-variant={
                      isOnePiecePersonalization ? 'palette-one-piece' : undefined
                    }
                    className="w-4 h-4 shrink-0 transition-transform duration-150"
                    style={{
                      color: resolvedIconColor,
                      filter: isOnePiecePersonalization
                        ? 'drop-shadow(0 0 6px rgba(250, 204, 21, 0.5))'
                        : undefined,
                    }}
                  />
                  <span className="whitespace-nowrap">{item.label}</span>
                </span>

                {item.id === 'streams' && activeStreamsCount > 0 && (
                  <span
                    className="relative z-10 text-xs font-mono-tabular shrink-0"
                    style={{ color: visual.iconColor }}
                  >
                    {activeStreamsCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="relative z-10 p-4 border-t border-white/[0.07] space-y-3">
          {user && (
            <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-2.5 space-y-2">
              <button
                type="button"
                onClick={() => onSelectTab('account')}
                className="w-full text-left hover:opacity-90 transition-opacity cursor-pointer flex items-center gap-2.5"
              >
                <div className="relative shrink-0">
                  <ResolvedMediaImg
                    rawUrl={user.avatarUrl}
                    variant="thumb"
                    alt={user.name}
                    className="w-8 h-8 rounded-lg object-cover border border-white/15"
                    fallback={
                      <div
                        className={`w-8 h-8 rounded-lg flex items-center justify-center text-xs font-bold border ${
                          activeAnimeSidebar === 'black-clover'
                            ? 'bg-[#18100C] border-[#D4B97C]/55 text-[#DEC78D]'
                            : activeAnimeSidebar === 'chainsaw-man'
                              ? 'bg-[#1A080A] border-[#DC2626]/65 text-[#FCA5A5]'
                              : activeAnimeSidebar === 'vinland-saga'
                                ? 'bg-[#15120F] border-[#C89B54]/60 text-[#E5C992]'
                                : activeAnimeSidebar === 'elfen-lied'
                                  ? 'bg-[#14070B] border-[#BE123C]/65 text-[#FECDD3]'
                                  : 'bg-emerald-500/20 border-emerald-400/35 text-emerald-300'
                        }`}
                      >
                        {user.name.slice(0, 1).toUpperCase()}
                      </div>
                    }
                  />
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[#080608]"
                    style={{
                      backgroundColor:
                        user.presenceStatus === 'online'
                          ? '#22C55E'
                          : user.presenceStatus === 'busy'
                            ? '#EF4444'
                            : '#71717A',
                    }}
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="block text-xs font-semibold text-white truncate">
                    {user.name}
                  </span>
                  <span className="block text-[11px] text-[#A1A1AA] truncate">
                    @{user.username}
                  </span>
                </div>
              </button>

              {onChangePresenceStatus ? (
                <PresenceStatusSelector
                  status={user.presenceStatus}
                  compact
                  onChange={onChangePresenceStatus}
                />
              ) : (
                <PresenceBadge status={user.presenceStatus} />
              )}
            </div>
          )}

          <button
            type="button"
            onClick={onStartBroadcast}
            onMouseEnter={onPrefetchBroadcast}
            onFocus={onPrefetchBroadcast}
            className="bs-fx-btn w-full min-h-[44px] px-4 py-2.5 rounded-xl bs-accent-bg active:scale-[0.98] text-white font-semibold text-sm tracking-wide inline-flex items-center justify-center gap-2 transition-all duration-150 cursor-pointer bs-red-glow whitespace-nowrap"
          >
            <Radio className="w-4 h-4" />
            TRANSMITIR
          </button>
          {showWebDesktopDownload && (
            <a
              href={BLACK_STREAM_WINDOWS_DOWNLOAD_URL}
              download={BLACK_STREAM_WINDOWS_INSTALLER_FILENAME}
              rel="noopener noreferrer"
              data-web-desktop-download="true"
              title={`${BLACK_STREAM_WINDOWS_RELEASE_INFO.appName} v${BLACK_STREAM_WINDOWS_RELEASE_INFO.version} · ${BLACK_STREAM_WINDOWS_RELEASE_INFO.platform} · ${BLACK_STREAM_WINDOWS_RELEASE_INFO.approximateSize} · ${BLACK_STREAM_WINDOWS_RELEASE_INFO.status}`}
              aria-label={`Baixar ${BLACK_STREAM_WINDOWS_RELEASE_INFO.appName} ${BLACK_STREAM_WINDOWS_RELEASE_INFO.version} para ${BLACK_STREAM_WINDOWS_RELEASE_INFO.platform} (${BLACK_STREAM_WINDOWS_RELEASE_INFO.approximateSize} — ${BLACK_STREAM_WINDOWS_RELEASE_INFO.status})`}
              className="bs-fx-btn w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bs-accent-bg active:scale-[0.98] text-white font-semibold text-[13px] tracking-wide inline-flex items-center justify-center gap-2 transition-all duration-150 cursor-pointer bs-red-glow whitespace-nowrap border border-white/15"
            >
              <Download className="w-4 h-4 shrink-0 relative z-10" aria-hidden="true" />
              <span className="relative z-10">BAIXAR BLACK STREAM</span>
            </a>
          )}
          <p className="text-[11px] text-[#71717A] text-center">
            Baixa latência via WebRTC
          </p>
        </div>
      </aside>

      {/* Mobile Compact Header + Nav */}
      <header className="bs-fx-sidebar md:hidden sticky top-0 z-30 overflow-hidden border-b border-white/[0.08] bg-[#080608]/95 backdrop-blur-md">
        {isBlackSmokeSidebar && (
          <div aria-hidden="true" className="bs-smoke-sidebar-stage">
            <div className="bs-smoke-sidebar-wave bs-smoke-sidebar-wave-far" />
            <div className="bs-smoke-sidebar-wave bs-smoke-sidebar-wave-near" />
          </div>
        )}
        {activeAnimeSidebar && (
          <AnimeSidebarBackdrop theme={activeAnimeSidebar} />
        )}
        <div className="relative z-10 px-3 h-14 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onSelectTab('home')}
            className="bs-brand-wordmark font-display text-sm font-bold tracking-tight text-white cursor-pointer whitespace-nowrap shrink-0 flex items-center"
            aria-label="BLACK STREAM — Início"
          >
            {activeAnimeSidebar ? (
              <AnimeBrandLogo theme={activeAnimeSidebar} size="mobile" />
            ) : (
              <>
                <span className="bs-brand-black">BLACK</span>{' '}
                <span className="bs-brand-stream text-[var(--bs-accent-bright)]">STREAM</span>
              </>
            )}
          </button>

          <nav
            className="flex items-center gap-1.5 overflow-x-auto no-scrollbar"
            aria-label="Menu móvel"
          >
            {navItems.map((item, idx) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              const hex = resolveSectionColor(item.sectionKey, preferences);
              const visual = buildSectionVisualVars(
                hex,
                preferences,
                Boolean(item.subduedGlow),
              );

              const isOnePiecePersonalization =
                activeAnimeSidebar === 'one-piece' && item.id === 'personalization';
              const isBlackCloverAccount =
                activeAnimeSidebar === 'black-clover' && item.id === 'account';
              const resolvedIconColor = isOnePiecePersonalization
                ? '#FACC15'
                : isBlackCloverAccount
                  ? '#DEC78D'
                  : visual.iconColor;

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  aria-label={item.label}
                  aria-current={active ? 'page' : undefined}
                  data-active={active ? 'true' : 'false'}
                  data-nav-tab={item.id}
                  data-subdued={item.subduedGlow ? 'true' : 'false'}
                  style={visual.style}
                  className={`bs-sidebar-item min-h-[36px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap ${
                    active ? 'text-white' : 'text-[#D4D4D8] hover:text-white'
                  }`}
                >
                  {isBlackSmokeSidebar && (
                    <span aria-hidden="true" className="bs-smoke-item-stage">
                      <span
                        className="bs-smoke-item-wave"
                        style={
                          {
                            '--bs-breeze-delay': `${-(idx * 2.1)}s`,
                            '--bs-breeze-speed': `${(2.15 + (idx % 3) * 0.35).toFixed(2)}`,
                          } as CSSProperties
                        }
                      />
                    </span>
                  )}
                  {activeAnimeSidebar && (
                    <AnimeSidebarItemStage
                      theme={activeAnimeSidebar}
                      tabId={item.id}
                      compact
                    />
                  )}
                  <span className="relative z-10 inline-flex items-center gap-1.5">
                    <Icon
                      data-icon-variant={
                        isOnePiecePersonalization ? 'palette-one-piece' : undefined
                      }
                      className="w-3.5 h-3.5 shrink-0"
                      style={{
                        color: resolvedIconColor,
                        filter: isOnePiecePersonalization
                          ? 'drop-shadow(0 0 5px rgba(250, 204, 21, 0.5))'
                          : undefined,
                      }}
                    />
                    <span className="hidden sm:inline">{item.label}</span>
                  </span>
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={onStartBroadcast}
            className="bs-fx-btn min-h-[36px] px-2.5 rounded-lg bs-accent-bg text-white font-semibold text-xs inline-flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap"
          >
            <Radio className="w-3.5 h-3.5" />
            <span>Live</span>
          </button>
        </div>
      </header>
    </>
  );
});
