import { useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Clock,
  Megaphone,
  MessageSquare,
  Settings,
  ShieldAlert,
  Sparkles,
  Trash2,
  UserCheck,
  UserPlus,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  FriendSummary,
  NotificationAutoCleanInterval,
  NotificationSettings,
  NotificationType,
  UserNotification,
} from '../shared/types';

const AUTO_CLEAN_OPTIONS: Array<{
  value: NotificationAutoCleanInterval;
  label: string;
}> = [
  { value: '1h', label: 'Limpar automaticamente a cada 1 hora' },
  { value: '2h', label: 'Limpar automaticamente a cada 2 horas' },
  { value: '24h', label: 'Limpar automaticamente a cada 24 horas' },
  { value: '30d', label: 'Limpar automaticamente a cada 30 dias' },
  { value: 'manual', label: 'Manual (padrão)' },
];

interface NotificationsCenterModalProps {
  open: boolean;
  isAuthenticated: boolean;
  notifications: UserNotification[];
  unreadCount: number;
  settings: NotificationSettings;
  friends: FriendSummary[];
  onClose: () => void;
  onMarkRead: (id: string) => Promise<void> | void;
  onMarkAllRead: () => Promise<void> | void;
  onClearAll: () => Promise<void> | void;
  onUpdateSettings: (patch: Partial<NotificationSettings>) => Promise<void> | void;
  onNavigateFromNotification: (notification: UserNotification) => void;
  onOpenAnnouncementsHistory: () => void;
  onGoToAccount: () => void;
}

function getNotificationIcon(type: NotificationType) {
  switch (type) {
    case 'message':
      return <MessageSquare className="w-4 h-4 text-emerald-400" />;
    case 'friend_request':
      return <UserPlus className="w-4 h-4 text-sky-400" />;
    case 'friend_accepted':
      return <UserCheck className="w-4 h-4 text-emerald-400" />;
    case 'official_announcement':
    case 'app_update':
      return <Megaphone className="w-4 h-4 text-amber-400" />;
    case 'account_notice':
    default:
      return <ShieldAlert className="w-4 h-4 text-[#EF4444]" />;
  }
}

function formatNotificationTime(ts: number): string {
  try {
    const diffMs = Date.now() - ts;
    const mins = Math.floor(diffMs / 60_000);
    if (mins < 1) return 'Agora';
    if (mins < 60) return `${mins} min`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h`;
    return new Date(ts).toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function resolveNotificationActionType(
  notification: UserNotification,
): 'chat' | 'friends' | 'announcement' | 'profile' {
  if (notification.actionType) return notification.actionType;
  switch (notification.type) {
    case 'message':
      return 'chat';
    case 'friend_request':
    case 'friend_accepted':
      return 'friends';
    case 'official_announcement':
    case 'app_update':
      return 'announcement';
    default:
      return 'profile';
  }
}

function getActionLabel(notification: UserNotification): string | null {
  switch (resolveNotificationActionType(notification)) {
    case 'chat':
      return 'Abrir conversa';
    case 'friends':
      return 'Ver amigos';
    case 'announcement':
      return 'Ver novidades';
    case 'profile':
      return 'Abrir perfil';
    default:
      return null;
  }
}

export function NotificationsCenterModal({
  open,
  isAuthenticated,
  notifications,
  unreadCount,
  settings,
  friends,
  onClose,
  onMarkRead,
  onMarkAllRead,
  onClearAll,
  onUpdateSettings,
  onNavigateFromNotification,
  onOpenAnnouncementsHistory,
  onGoToAccount,
}: NotificationsCenterModalProps) {
  const [showSilenceSettings, setShowSilenceSettings] = useState(false);
  const [showAutoCleanSettings, setShowAutoCleanSettings] = useState(false);
  const [savingAutoClean, setSavingAutoClean] = useState(false);

  if (!open) return null;

  const currentAutoClean: NotificationAutoCleanInterval =
    settings.autoCleanInterval ?? 'manual';

  async function handleSelectAutoClean(interval: NotificationAutoCleanInterval) {
    if (interval === currentAutoClean || savingAutoClean) return;
    setSavingAutoClean(true);
    try {
      await onUpdateSettings({ autoCleanInterval: interval });
    } finally {
      setSavingAutoClean(false);
    }
  }

  const isTempMuted =
    typeof settings.muteAllUntil === 'number' &&
    settings.muteAllUntil > Date.now();

  const tempMuteRemainingText = isTempMuted
    ? (() => {
        const mins = Math.max(
          1,
          Math.ceil(((settings.muteAllUntil ?? 0) - Date.now()) / 60_000),
        );
        if (mins < 60) return `${mins} min restantes`;
        const hrs = Math.ceil(mins / 60);
        return `${hrs}h restantes`;
      })()
    : null;

  function handleTogglePeerMute(peerId: string) {
    const exists = settings.mutedPeerIds.includes(peerId);
    const nextMuted = exists
      ? settings.mutedPeerIds.filter((id) => id !== peerId)
      : [...settings.mutedPeerIds, peerId];
    void onUpdateSettings({ mutedPeerIds: nextMuted });
  }

  function handleActivateNotification(item: UserNotification) {
    if (!item.read) void onMarkRead(item.id);
    const actionType = resolveNotificationActionType(item);
    onNavigateFromNotification({
      ...item,
      actionType,
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-end p-3 sm:p-5 bg-black/70 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Central de notificações"
    >
      <div className="bs-fx-dialog bs-fx-border w-full max-w-md rounded-2xl border border-white/[0.14] bg-[#0B090E] shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-white/[0.08] bg-[#08060A] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Bell className="w-4 h-4 text-[#EF4444] shrink-0" />
            <h2 className="font-display text-base font-bold text-white truncate">
              Notificações
            </h2>
            {isAuthenticated && (
              <button
                type="button"
                onClick={() => {
                  setShowAutoCleanSettings((prev) => !prev);
                  setShowSilenceSettings(false);
                }}
                title="Configurar limpeza automática de notificações"
                aria-label="Configurações de limpeza automática de notificações"
                aria-expanded={showAutoCleanSettings}
                className={`w-7 h-7 rounded-lg border inline-flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                  showAutoCleanSettings || currentAutoClean !== 'manual'
                    ? 'border-[var(--bs-accent)]/60 bg-[var(--bs-accent)]/15 text-[var(--bs-accent-bright)]'
                    : 'border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-[#A1A1AA] hover:text-white'
                }`}
              >
                <Settings className="w-3.5 h-3.5" />
              </button>
            )}
            {unreadCount > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-[#DC2626]/25 border border-[#EF4444]/40 text-[11px] font-mono-tabular font-semibold text-[#FCA5A5]">
                {unreadCount} nova{unreadCount > 1 ? 's' : ''}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {isAuthenticated && (
              <button
                type="button"
                onClick={() => {
                  setShowSilenceSettings((prev) => !prev);
                  setShowAutoCleanSettings(false);
                }}
                title="Silenciar notificações"
                aria-label="Configurar silenciamento"
                className={`min-h-[32px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  showSilenceSettings || isTempMuted || !settings.enableMessages
                    ? 'border-amber-500/45 bg-amber-950/35 text-amber-200'
                    : 'border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-[#D4D4D8]'
                }`}
              >
                {isTempMuted || !settings.enableMessages ? (
                  <BellOff className="w-3.5 h-3.5" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5" />
                )}
                <span className="hidden sm:inline">Silenciar</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar notificações"
              className="w-8 h-8 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-[#D4D4D8] inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Auto-Cleanup Settings Panel */}
        {isAuthenticated && showAutoCleanSettings && (
          <div className="border-b border-white/[0.08] bg-[#0D0B12] p-4 space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold text-white flex items-center gap-1.5">
                <Settings className="w-3.5 h-3.5 text-[var(--bs-accent-bright)]" />
                Limpeza automática de notificações
              </p>
              <button
                type="button"
                onClick={() => setShowAutoCleanSettings(false)}
                aria-label="Fechar configuração de limpeza"
                className="text-[11px] text-[#A1A1AA] hover:text-white cursor-pointer"
              >
                Fechar
              </button>
            </div>
            <p className="text-[11px] text-[#A1A1AA] leading-relaxed">
              Escolha por quanto tempo manter notificações antes de removê-las automaticamente. Mensagens do chat nunca são apagadas.
            </p>
            <div className="space-y-1.5" role="radiogroup" aria-label="Intervalo de limpeza automática de notificações">
              {AUTO_CLEAN_OPTIONS.map((opt) => {
                const selected = currentAutoClean === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={savingAutoClean}
                    onClick={() => void handleSelectAutoClean(opt.value)}
                    className={`w-full rounded-xl border px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-60 ${
                      selected
                        ? 'border-[var(--bs-accent)]/60 bg-[var(--bs-accent)]/15 text-white font-semibold'
                        : 'border-white/[0.08] bg-white/[0.02] hover:bg-white/[0.06] text-[#D4D4D8]'
                    }`}
                  >
                    <span>{opt.label}</span>
                    {selected && (
                      <Check className="w-3.5 h-3.5 text-[var(--bs-accent-bright)] shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Silencing Panel */}
        {isAuthenticated && showSilenceSettings && (
          <div className="border-b border-white/[0.08] bg-[#0D0B12] p-4 space-y-3.5 text-xs overflow-y-auto max-h-64">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="font-semibold text-white">
                  Alertas de novas mensagens
                </p>
                <p className="text-[11px] text-[#A1A1AA]">
                  As mensagens continuam chegando normalmente no chat mesmo quando silenciadas.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.enableMessages}
                onClick={() =>
                  void onUpdateSettings({
                    enableMessages: !settings.enableMessages,
                  })
                }
                className={`w-10 h-5 rounded-full p-0.5 transition-colors cursor-pointer shrink-0 ${
                  settings.enableMessages ? 'bg-emerald-500' : 'bg-zinc-700'
                }`}
              >
                <span
                  className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                    settings.enableMessages ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <div className="space-y-1.5 pt-2 border-t border-white/[0.06]">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-400" />
                  Silenciamento temporário geral
                </span>
                {tempMuteRemainingText && (
                  <span className="text-[11px] text-amber-300 font-mono-tabular">
                    Ativo · {tempMuteRemainingText}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: '1 hora', ms: 60 * 60 * 1000 },
                  { label: '8 horas', ms: 8 * 60 * 60 * 1000 },
                  { label: '24 horas', ms: 24 * 60 * 60 * 1000 },
                ].map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() =>
                      void onUpdateSettings({
                        muteAllUntil: Date.now() + opt.ms,
                      })
                    }
                    className="px-2.5 py-1 rounded-lg border border-white/[0.1] bg-[#07060A] hover:border-amber-400/50 text-[#D4D4D8] cursor-pointer"
                  >
                    {opt.label}
                  </button>
                ))}
                {isTempMuted && (
                  <button
                    type="button"
                    onClick={() => void onUpdateSettings({ muteAllUntil: null })}
                    className="px-2.5 py-1 rounded-lg border border-emerald-500/40 bg-emerald-950/35 text-emerald-300 font-semibold cursor-pointer"
                  >
                    Reativar agora
                  </button>
                )}
              </div>
            </div>

            {friends.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-white/[0.06]">
                <span className="block font-semibold text-white">
                  Silenciar conversas específicas
                </span>
                <div className="space-y-1 max-h-28 overflow-y-auto">
                  {friends.map((friend) => {
                    const muted = settings.mutedPeerIds.includes(friend.id);
                    return (
                      <button
                        key={friend.id}
                        type="button"
                        onClick={() => handleTogglePeerMute(friend.id)}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-white/[0.07] bg-[#07060A] hover:bg-white/[0.04] flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span className="truncate text-[#E4E4E7]">
                          {friend.name}{' '}
                          <span className="text-[#71717A]">
                            @{friend.username}
                          </span>
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 text-[11px] font-medium shrink-0 ${
                            muted ? 'text-amber-300' : 'text-[#71717A]'
                          }`}
                        >
                          {muted ? (
                            <>
                              <VolumeX className="w-3.5 h-3.5" />
                              Silenciada
                            </>
                          ) : (
                            <>
                              <Volume2 className="w-3.5 h-3.5" />
                              Ativa
                            </>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Toolbar */}
        {isAuthenticated && (
          <div className="px-4 py-2 border-b border-white/[0.06] bg-[#08070B] flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <button
              type="button"
              onClick={onOpenAnnouncementsHistory}
              className="text-amber-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              <Sparkles className="w-3 h-3" />
              Histórico de novidades
            </button>

            <div className="flex items-center gap-3">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void onMarkAllRead()}
                  className="text-emerald-300 hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  Marcar todas como lidas
                </button>
              )}
              {notifications.length > 0 && (
                <button
                  type="button"
                  onClick={() => void onClearAll()}
                  className="text-[#A1A1AA] hover:text-[#FCA5A5] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  Limpar
                </button>
              )}
            </div>
          </div>
        )}

        {/* Notification Feed */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {!isAuthenticated ? (
            <div className="p-6 text-center space-y-3">
              <Bell className="w-8 h-8 text-[#52525B] mx-auto" />
              <p className="text-sm font-semibold text-white">
                Entre na sua conta para receber notificações
              </p>
              <p className="text-xs text-[#A1A1AA] leading-relaxed">
                Mensagens de amigos, pedidos de amizade e comunicados oficiais do BLACK STREAM ficam sincronizados na sua conta.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onGoToAccount();
                  }}
                  className="min-h-[36px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
                >
                  Entrar ou criar conta
                </button>
                <button
                  type="button"
                  onClick={onOpenAnnouncementsHistory}
                  className="min-h-[36px] px-3.5 rounded-xl border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-[#E4E4E7] cursor-pointer"
                >
                  Ver novidades do app
                </button>
              </div>
            </div>
          ) : notifications.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <Bell className="w-7 h-7 text-[#52525B] mx-auto" />
              <p className="text-sm font-medium text-white">
                Tudo tranquilo por aqui
              </p>
              <p className="text-xs text-[#A1A1AA]">
                Nenhuma notificação pendente no momento.
              </p>
            </div>
          ) : (
            notifications.map((item) => {
              const actionLabel = getActionLabel(item);
              return (
                <article
                  key={item.id}
                  onClick={() => handleActivateNotification(item)}
                  className={`rounded-xl border p-3 transition-colors cursor-pointer hover:border-emerald-400/40 ${
                    item.read
                      ? 'border-white/[0.06] bg-[#08070B]/70 text-[#A1A1AA]'
                      : 'border-white/[0.14] bg-[#130E15] text-white shadow-md'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-white/[0.05] border border-white/[0.08] flex items-center justify-center shrink-0 mt-0.5">
                      {getNotificationIcon(item.type)}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-white truncate">
                          {item.title}
                        </h3>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {!item.read && (
                            <span
                              aria-label="Não lida"
                              className="w-2 h-2 rounded-full bg-[#EF4444]"
                            />
                          )}
                          <span className="text-[10px] font-mono-tabular text-[#71717A]">
                            {formatNotificationTime(item.createdAt)}
                          </span>
                        </div>
                      </div>

                      <p className="text-xs text-[#D4D4D8] leading-relaxed">
                        {item.description}
                      </p>

                      {actionLabel && (
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleActivateNotification(item);
                            }}
                            className="text-[11px] font-semibold text-emerald-300 hover:underline cursor-pointer"
                          >
                            {actionLabel} →
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
