import { memo } from 'react';
import {
  Bell,
  Heart,
  MessageSquareWarning,
  PanelLeftOpen,
  PictureInPicture2,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { getPlatformCapabilities } from '../lib/platform';
import { BrandMascot } from './BrandMascot';

interface TopActionBarProps {
  unreadNotificationsCount: number;
  pulseBell?: boolean;
  hasAnnouncementsBadge?: boolean;
  sidebarCollapsed?: boolean;
  isBlackSmokeActive?: boolean;
  expandSidebarTitle?: string;
  onExpandSidebar?: () => void;
  onOpenFeedback: () => void;
  onOpenNotifications: () => void;
  onOpenPixSupport: () => void;
  onOpenAnnouncements: () => void;
  miniBlackOpen?: boolean;
  miniBlackShortcutLabel?: string;
  miniBlackLiveCount?: number;
  onToggleMiniBlack?: () => void;
  miniBlackControlOpen?: boolean;
  miniBlackControlShortcutLabel?: string;
  onToggleMiniBlackControl?: () => void;
}

export const TopActionBar = memo(function TopActionBar({
  unreadNotificationsCount,
  pulseBell = false,
  hasAnnouncementsBadge = false,
  sidebarCollapsed = false,
  expandSidebarTitle = 'Mostrar menu lateral',
  onExpandSidebar,
  onOpenFeedback,
  onOpenNotifications,
  onOpenPixSupport,
  onOpenAnnouncements,
  miniBlackOpen = false,
  miniBlackShortcutLabel = 'F9',
  miniBlackLiveCount = 0,
  onToggleMiniBlack,
  miniBlackControlOpen = false,
  miniBlackControlShortcutLabel = 'F10',
  onToggleMiniBlackControl,
}: TopActionBarProps) {
  const platformCaps = getPlatformCapabilities();
  const showDesktopMiniTelaButton =
    platformCaps.supportsMiniBlack && Boolean(onToggleMiniBlack);
  const showDesktopMiniBlackControlButton =
    platformCaps.supportsGlobalF10MiniPanel && Boolean(onToggleMiniBlackControl);

  return (
    <div
      className="relative z-20 overflow-visible flex items-center justify-between gap-2 px-4 sm:px-8 lg:px-10 pt-4 pb-1"
      aria-label="Ações rápidas do aplicativo"
    >
      {/* Top-left: Dedicated slot for collapsed sidebar expand button + Complaints ("Reclamações") with guaranteed spacing */}
      <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
        {sidebarCollapsed && onExpandSidebar && (
          <button
            type="button"
            onClick={onExpandSidebar}
            title={expandSidebarTitle}
            aria-label="Mostrar menu lateral"
            data-testid="expand-sidebar-button"
            className="hidden md:inline-flex min-h-[36px] px-3 rounded-xl border border-white/[0.12] bg-[#0B080A]/95 hover:bg-white/[0.08] text-xs font-medium text-white items-center gap-2 shadow-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <PanelLeftOpen className="w-4 h-4 text-[#EF4444] shrink-0" />
            <span>Menu</span>
          </button>
        )}
        <button
          type="button"
          onClick={onOpenFeedback}
          title="Central de reclamações, bugs e sugestões do BLACK STREAM"
          aria-label="Abrir central de reclamações, bugs e sugestões"
          className="bs-fx-btn min-h-[36px] px-3 rounded-xl border border-white/[0.1] bg-[#0B090D]/90 hover:bg-white/[0.07] text-xs font-medium text-[#E4E4E7] hover:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <MessageSquareWarning className="w-3.5 h-3.5 text-orange-400 shrink-0" />
          <span>Reclamações</span>
        </button>
      </div>

      {/* Top-right: Mini Tela & Mini Black (Desktop-only), Novidades, Apoiar via Pix, Notificações + Mascote Oficial à direita */}
      <div className="flex items-center justify-end gap-2 overflow-visible">
        {showDesktopMiniTelaButton && (
          <button
            type="button"
            onClick={onToggleMiniBlack}
            data-testid="desktop-mini-black-trigger"
            title={
              miniBlackShortcutLabel
                ? `Abrir ou fechar Mini Tela (${miniBlackShortcutLabel})`
                : 'Abrir ou fechar Mini Tela'
            }
            aria-label={
              miniBlackOpen ? 'Fechar Mini Tela' : 'Abrir Mini Tela'
            }
            className={`bs-fx-btn relative min-h-[36px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
              miniBlackOpen
                ? 'border-[#DC2626] bg-[#DC2626] text-white shadow-[0_4px_14px_rgba(220,38,38,0.32)]'
                : 'border-white/[0.12] bg-[#0B090D]/90 hover:bg-white/[0.08] text-[#E4E4E7] hover:text-white'
            }`}
          >
            <PictureInPicture2 className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
            <span className="hidden sm:inline">Mini Tela</span>
            {miniBlackLiveCount > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-[#DC2626]/25 border border-[#EF4444]/40 text-[10px] font-mono-tabular text-[#FCA5A5]">
                {miniBlackLiveCount}
              </span>
            )}
            {miniBlackShortcutLabel && (
              <span className="hidden lg:inline px-1 py-0.5 rounded bg-black/30 text-[10px] font-mono-tabular text-[#D4D4D8]">
                {miniBlackShortcutLabel}
              </span>
            )}
          </button>
        )}

        {showDesktopMiniBlackControlButton && (
          <button
            type="button"
            onClick={onToggleMiniBlackControl}
            data-testid="desktop-mini-black-control-trigger"
            title={
              miniBlackControlShortcutLabel
                ? `Abrir ou fechar Mini Black (${miniBlackControlShortcutLabel})`
                : 'Abrir ou fechar Mini Black'
            }
            aria-label={
              miniBlackControlOpen ? 'Fechar Mini Black' : 'Abrir Mini Black'
            }
            className={`bs-fx-btn relative min-h-[36px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
              miniBlackControlOpen
                ? 'border-[#DC2626] bg-[#DC2626] text-white shadow-[0_4px_14px_rgba(220,38,38,0.32)]'
                : 'border-white/[0.12] bg-[#0B090D]/90 hover:bg-white/[0.08] text-[#E4E4E7] hover:text-white'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#EF4444] shrink-0" />
            <span className="hidden sm:inline">Mini Black</span>
            {miniBlackControlShortcutLabel && (
              <span className="hidden lg:inline px-1 py-0.5 rounded bg-black/30 text-[10px] font-mono-tabular text-[#D4D4D8]">
                {miniBlackControlShortcutLabel}
              </span>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onOpenAnnouncements}
          title="Novidades e comunicados oficiais do BLACK STREAM"
          aria-label="Ver novidades e atualizações"
          className="bs-fx-btn relative min-h-[36px] px-3 rounded-xl border border-white/[0.1] bg-[#0B090D]/90 hover:bg-white/[0.07] text-xs font-medium text-[#E4E4E7] hover:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span className="hidden sm:inline">Novidades</span>
          {hasAnnouncementsBadge && (
            <span
              aria-hidden="true"
              className="w-2 h-2 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.85)]"
            />
          )}
        </button>

        <button
          type="button"
          onClick={onOpenPixSupport}
          title="Apoie o BLACK STREAM via Pix"
          aria-label="Apoiar o BLACK STREAM via Pix"
          className="bs-fx-btn min-h-[36px] px-3 rounded-xl border border-red-500/35 bg-[#1B090D]/90 hover:bg-[#2A0D13] text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shadow-[0_4px_14px_rgba(220,38,38,0.18)]"
        >
          <Heart className="w-3.5 h-3.5 text-[#EF4444] fill-[#EF4444]/30 shrink-0" />
          <span>Apoiar via Pix</span>
        </button>

        <div
          data-testid="notifications-mascot-anchor"
          className="relative isolate inline-flex items-center gap-2 sm:gap-3 shrink-0 overflow-visible pr-1 sm:pr-1.5"
        >
          <div className="relative inline-flex items-center shrink-0">
            <button
              type="button"
              onClick={onOpenNotifications}
              title="Central de notificações"
              aria-label={
                unreadNotificationsCount > 0
                  ? `Notificações (${unreadNotificationsCount} não lidas)`
                  : 'Notificações'
              }
              className={`bs-fx-btn relative z-10 w-9 h-9 rounded-xl border border-white/[0.12] bg-[#0B090D]/90 hover:bg-white/[0.08] text-[#E4E4E7] hover:text-white inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                pulseBell ? 'ring-2 ring-[#EF4444]/70 animate-pulse' : ''
              }`}
            >
              <Bell className="w-4 h-4" />
            </button>
            {unreadNotificationsCount > 0 && (
              <span
                data-testid="unread-notifications-badge"
                aria-hidden="true"
                className="pointer-events-none absolute -top-1.5 -right-1.5 z-30 min-w-[20px] h-[20px] px-1.5 rounded-full bg-[#DC2626] border-2 border-[#060608] text-[10px] leading-none font-bold font-mono-tabular text-white inline-flex items-center justify-center whitespace-nowrap shadow-[0_2px_8px_rgba(220,38,38,0.5)]"
              >
                {unreadNotificationsCount > 99 ? '99+' : unreadNotificationsCount}
              </span>
            )}
          </div>
          <BrandMascot unreadNotificationsCount={unreadNotificationsCount} />
        </div>
      </div>
    </div>
  );
});
