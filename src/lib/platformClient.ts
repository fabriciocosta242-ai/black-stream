import type {
  FeedbackCategory,
  FeedbackListResponse,
  FeedbackReportPublic,
  FeedbackStatus,
  NotificationSettings,
  OfficialAnnouncement,
  PixAdminHistoryResponse,
  PixChargePublic,
  PixConfigPublic,
  PixConfigUpdateInput,
  PresenceStatus,
  PublicUser,
  UserNotification,
  VisiblePresenceStatus,
} from '../shared/types';
import { apiFetch, isBackendApiAvailable, resolveApiUrl } from './apiBase';
import { buildAuthHeaders } from './authClient';
import { isSupabaseConfigured } from './supabaseClient';
import {
  supabaseClearNotifications,
  supabaseFetchAnnouncements,
  supabaseFetchNotifications,
  supabaseMarkAllNotificationsRead,
  supabaseMarkNotificationRead,
  supabaseSendPresenceHeartbeat,
  supabaseUpdateNotificationSettings,
  supabaseUpdatePresence,
} from './supabaseData';

const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'BlackStream',
};

async function parseErrorMessage(
  res: Response,
  fallback: string,
): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    if (typeof data?.error === 'string' && data.error.trim()) {
      return data.error;
    }
  } catch {
    // ignore
  }
  return fallback;
}

// --- Presence ---

export interface PresenceUpdateResult {
  presenceStatus: PresenceStatus;
  effectivePresence: VisiblePresenceStatus;
  user?: PublicUser;
}

export async function updatePresenceStatus(
  status: PresenceStatus,
): Promise<PresenceUpdateResult> {
  if (isSupabaseConfigured()) {
    return supabaseUpdatePresence(status);
  }
  const res = await apiFetch('/api/presence/status', {
    method: 'PUT',
    credentials: 'include',
    headers: await buildAuthHeaders(JSON_HEADERS),
    body: JSON.stringify({ status }),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível alterar seu status.'),
    );
  }
  const data = (await res.json()) as { user: PublicUser };
  return {
    presenceStatus: data.user.presenceStatus,
    effectivePresence: data.user.effectivePresence,
    user: data.user,
  };
}

export async function sendPresenceHeartbeat(options?: {
  activityState?: 'streaming' | 'active' | 'background';
  reason?: string;
}): Promise<boolean> {
  if (isSupabaseConfigured()) {
    return supabaseSendPresenceHeartbeat();
  }
  if (!isBackendApiAvailable()) return false;
  try {
    const res = await apiFetch('/api/presence/heartbeat', {
      method: 'POST',
      credentials: 'include',
      headers: await buildAuthHeaders(JSON_HEADERS),
      body: JSON.stringify({
        activityState: options?.activityState ?? 'active',
        reason: options?.reason ?? 'interval',
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function sendOfflineBeacon(): void {
  if (!isBackendApiAvailable()) return;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([JSON.stringify({ reason: 'unload' })], {
        type: 'text/plain;charset=UTF-8',
      });
      navigator.sendBeacon(resolveApiUrl('/api/presence/offline'), blob);
    }
  } catch {
    // ignore unload beacon error
  }
}

// --- Notifications & Silencing ---

export interface NotificationsSnapshotResponse {
  notifications: UserNotification[];
  unreadCount: number;
  settings: NotificationSettings;
}

export async function fetchNotifications(): Promise<NotificationsSnapshotResponse> {
  if (isSupabaseConfigured()) {
    return supabaseFetchNotifications();
  }
  const res = await apiFetch('/api/notifications', {
    credentials: 'include',
    headers: await buildAuthHeaders(),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao carregar notificações.'),
    );
  }
  return (await res.json()) as NotificationsSnapshotResponse;
}

export async function updateNotificationSettings(
  patch: Partial<NotificationSettings>,
): Promise<NotificationSettings> {
  if (isSupabaseConfigured()) {
    return supabaseUpdateNotificationSettings(patch);
  }
  const res = await apiFetch('/api/notifications/settings', {
    method: 'PUT',
    credentials: 'include',
    headers: await buildAuthHeaders(JSON_HEADERS),
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(
        res,
        'Erro ao salvar configurações de notificação.',
      ),
    );
  }
  const data = (await res.json()) as { settings: NotificationSettings };
  return data.settings;
}

export async function markNotificationRead(
  notificationId: string,
): Promise<{ notifications: UserNotification[]; unreadCount: number }> {
  if (isSupabaseConfigured()) {
    await supabaseMarkNotificationRead(notificationId);
    const snap = await supabaseFetchNotifications();
    return { notifications: snap.notifications, unreadCount: snap.unreadCount };
  }
  const res = await apiFetch(
    `/api/notifications/${encodeURIComponent(notificationId)}/read`,
    {
      method: 'POST',
      credentials: 'include',
      headers: await buildAuthHeaders(JSON_HEADERS),
      body: '{}',
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao marcar notificação como lida.'),
    );
  }
  return (await res.json()) as {
    notifications: UserNotification[];
    unreadCount: number;
  };
}

export async function markAllNotificationsRead(): Promise<{
  notifications: UserNotification[];
  unreadCount: number;
}> {
  if (isSupabaseConfigured()) {
    await supabaseMarkAllNotificationsRead();
    const snap = await supabaseFetchNotifications();
    return { notifications: snap.notifications, unreadCount: snap.unreadCount };
  }
  const res = await apiFetch('/api/notifications/read-all', {
    method: 'POST',
    credentials: 'include',
    headers: await buildAuthHeaders(JSON_HEADERS),
    body: '{}',
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao marcar todas como lidas.'),
    );
  }
  return (await res.json()) as {
    notifications: UserNotification[];
    unreadCount: number;
  };
}

export async function clearNotifications(): Promise<{
  notifications: UserNotification[];
  unreadCount: number;
}> {
  if (isSupabaseConfigured()) {
    await supabaseClearNotifications();
    return { notifications: [], unreadCount: 0 };
  }
  const res = await apiFetch('/api/notifications', {
    method: 'DELETE',
    credentials: 'include',
    headers: await buildAuthHeaders(JSON_HEADERS),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao limpar notificações.'),
    );
  }
  return (await res.json()) as {
    notifications: UserNotification[];
    unreadCount: number;
  };
}

// --- Admin RBAC ---

export interface AdminStatusResponse {
  hasAnyAdmin: boolean;
  requiresEnvSecret: boolean;
  isAdmin: boolean;
}

export async function fetchAdminStatus(): Promise<AdminStatusResponse> {
  const res = await apiFetch('/api/admin/status', {
    credentials: 'include',
    headers: await buildAuthHeaders(),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao verificar acesso administrativo.'),
    );
  }
  return (await res.json()) as AdminStatusResponse;
}

// --- Pix Donations ---

export interface PixPublicSupportStatus {
  enabled: boolean;
  configured: boolean;
  provider: 'mercadopago' | 'asaas';
  environment: 'sandbox' | 'production';
  projectName: string;
  recipientLabel: string;
  minAmountBrl: number;
  maxAmountBrl: number;
}

export async function fetchPixSupportStatus(): Promise<PixPublicSupportStatus> {
  const res = await apiFetch('/api/pix/status', {
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível consultar status do Pix.'),
    );
  }
  return (await res.json()) as PixPublicSupportStatus;
}

export async function createPixCharge(
  amountBrl: number,
): Promise<PixChargePublic> {
  const res = await apiFetch('/api/pix/charges', {
    method: 'POST',
    credentials: 'include',
    headers: await buildAuthHeaders(JSON_HEADERS),
    body: JSON.stringify({ amountBrl }),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível gerar o QR Code Pix.'),
    );
  }
  const data = (await res.json()) as { charge: PixChargePublic };
  return data.charge;
}

export async function fetchPixChargeStatus(
  chargeId: string,
): Promise<PixChargePublic> {
  const res = await apiFetch(`/api/pix/charges/${encodeURIComponent(chargeId)}`, {
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível consultar o pagamento Pix.'),
    );
  }
  const data = (await res.json()) as { charge: PixChargePublic };
  return data.charge;
}

export async function fetchAdminPixConfig(): Promise<PixConfigPublic> {
  const res = await apiFetch('/api/admin/pix/config', {
    credentials: 'include',
    headers: await buildAuthHeaders(),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao carregar configuração Pix.'),
    );
  }
  const data = (await res.json()) as { config: PixConfigPublic };
  return data.config;
}

export async function updateAdminPixConfig(
  input: PixConfigUpdateInput,
): Promise<PixConfigPublic> {
  const res = await apiFetch('/api/admin/pix/config', {
    method: 'PUT',
    credentials: 'include',
    headers: await buildAuthHeaders(JSON_HEADERS),
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao salvar configuração Pix.'),
    );
  }
  const data = (await res.json()) as { config: PixConfigPublic };
  return data.config;
}

export async function fetchAdminPixHistory(): Promise<PixAdminHistoryResponse> {
  const res = await apiFetch('/api/admin/pix/history', {
    credentials: 'include',
    headers: await buildAuthHeaders(),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao carregar histórico de doações.'),
    );
  }
  return (await res.json()) as PixAdminHistoryResponse;
}

// --- Official Announcements & Updates ---

export interface AnnouncementInput {
  version: string;
  title: string;
  summary: string;
  features: string[];
  improvements: string[];
  fixes: string[];
  publishNow?: boolean;
}

export async function fetchPublishedAnnouncements(): Promise<
  OfficialAnnouncement[]
> {
  if (isSupabaseConfigured()) {
    try {
      const supaList = await supabaseFetchAnnouncements();
      if (supaList.length > 0) return supaList;
    } catch {
      // Fallback to server announcements
    }
  }
  const res = await apiFetch('/api/announcements', {
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao carregar histórico de atualizações.'),
    );
  }
  const data = (await res.json()) as { announcements: OfficialAnnouncement[] };
  return data.announcements;
}

export async function fetchAdminAnnouncements(): Promise<
  OfficialAnnouncement[]
> {
  const res = await apiFetch('/api/admin/announcements', {
    credentials: 'include',
    headers: await buildAuthHeaders(),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao carregar comunicados administrativos.'),
    );
  }
  const data = (await res.json()) as { announcements: OfficialAnnouncement[] };
  return data.announcements;
}

export async function createAdminAnnouncement(
  input: AnnouncementInput,
): Promise<OfficialAnnouncement> {
  const res = await apiFetch('/api/admin/announcements', {
    method: 'POST',
    credentials: 'include',
    headers: await buildAuthHeaders(JSON_HEADERS),
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao criar comunicado.'),
    );
  }
  const data = (await res.json()) as { announcement: OfficialAnnouncement };
  return data.announcement;
}

export async function updateAdminAnnouncement(
  id: string,
  input: Partial<Omit<AnnouncementInput, 'publishNow'>>,
): Promise<OfficialAnnouncement> {
  const res = await apiFetch(`/api/admin/announcements/${encodeURIComponent(id)}`, {
    method: 'PUT',
    credentials: 'include',
    headers: await buildAuthHeaders(JSON_HEADERS),
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao editar comunicado.'),
    );
  }
  const data = (await res.json()) as { announcement: OfficialAnnouncement };
  return data.announcement;
}

export async function publishAdminAnnouncement(
  id: string,
): Promise<OfficialAnnouncement> {
  const res = await apiFetch(
    `/api/admin/announcements/${encodeURIComponent(id)}/publish`,
    {
      method: 'POST',
      credentials: 'include',
      headers: await buildAuthHeaders(JSON_HEADERS),
      body: '{}',
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao publicar atualização.'),
    );
  }
  const data = (await res.json()) as { announcement: OfficialAnnouncement };
  return data.announcement;
}

export async function deleteAdminAnnouncement(id: string): Promise<void> {
  const res = await apiFetch(`/api/admin/announcements/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: await buildAuthHeaders(JSON_HEADERS),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao excluir comunicado.'),
    );
  }
}

// --- Complaints / Bugs / Suggestions ("Reclamações") ---

export async function fetchFeedbackReports(
  status: 'all' | FeedbackStatus = 'all',
): Promise<FeedbackListResponse> {
  const qs = status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
  const res = await apiFetch(`/api/feedback${qs}`, {
    credentials: 'include',
    headers: await buildAuthHeaders(),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao carregar reclamações e sugestões.'),
    );
  }
  return (await res.json()) as FeedbackListResponse;
}

export async function createFeedbackReport(input: {
  category: FeedbackCategory;
  title: string;
  description: string;
}): Promise<FeedbackReportPublic> {
  const res = await apiFetch('/api/feedback', {
    method: 'POST',
    credentials: 'include',
    headers: await buildAuthHeaders(JSON_HEADERS),
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível publicar seu relato.'),
    );
  }
  const data = (await res.json()) as { report: FeedbackReportPublic };
  return data.report;
}

export async function toggleFeedbackLike(
  reportId: string,
): Promise<FeedbackReportPublic> {
  const res = await apiFetch(
    `/api/feedback/${encodeURIComponent(reportId)}/like`,
    {
      method: 'POST',
      credentials: 'include',
      headers: await buildAuthHeaders(JSON_HEADERS),
      body: '{}',
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível atualizar a curtida.'),
    );
  }
  const data = (await res.json()) as { report: FeedbackReportPublic };
  return data.report;
}

export async function updateFeedbackStatus(
  reportId: string,
  status: FeedbackStatus,
): Promise<FeedbackReportPublic> {
  const res = await apiFetch(
    `/api/feedback/${encodeURIComponent(reportId)}/status`,
    {
      method: 'PATCH',
      credentials: 'include',
      headers: await buildAuthHeaders(JSON_HEADERS),
      body: JSON.stringify({ status }),
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível atualizar o status.'),
    );
  }
  const data = (await res.json()) as { report: FeedbackReportPublic };
  return data.report;
}

export async function deleteFeedbackReport(reportId: string): Promise<void> {
  const res = await apiFetch(`/api/feedback/${encodeURIComponent(reportId)}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: await buildAuthHeaders(JSON_HEADERS),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível excluir o relato.'),
    );
  }
}
