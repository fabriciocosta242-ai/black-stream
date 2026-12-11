import type {
  AuthResponse,
  DirectMessage,
  FriendsSnapshot,
  FriendSummary,
  LoginRequest,
  PlayerSettingsConfig,
  PublicSessionInfo,
  PublicUser,
  RegisterRequest,
  UpdateProfileRequest,
  UserPreferences,
} from '../shared/types';
import { apiFetch, isBackendApiAvailable } from './apiBase';
import {
  getAuthenticatedSupabaseUser,
  getSupabaseAccessToken,
  getSupabaseClient,
  getSupabaseConfigError,
  hydrateDesktopPublicSupabaseConfig,
  isSupabaseConfigured,
  isSupabaseKeepSignedIn,
} from './supabaseClient';
import {
  isDesktopInteractiveOAuthInFlight,
  supabaseCompleteDesktopOAuthPayload,
  supabaseCompleteOAuthCallbackFromUrl,
  supabaseDeleteProfileMedia,
  supabaseFetchChatMessages,
  supabaseFetchCurrentUser,
  supabaseFetchFriendsSnapshot,
  supabaseFetchPeerSummaryFast,
  supabaseFetchUserPublicProfile,
  supabaseLoginAccount,
  supabaseLogoutAccount,
  supabaseRegisterAccount,
  supabaseRemoveFriend,
  supabaseRequestPasswordReset,
  supabaseRespondFriendRequest,
  supabaseSavePlayerSettings,
  supabaseSavePreferences,
  supabaseSaveProfileBannerPreset,
  supabaseSaveUploadedMediaRef,
  supabaseSearchUsers,
  supabaseSendChatMessage,
  supabaseSendFriendRequest,
  supabaseSignInWithGoogle,
  supabaseUpdatePassword,
  supabaseUpdateProfile,
  type GoogleSignInResult,
} from './supabaseData';
import { uploadMediaVariantsToSupabase } from './supabaseStorage';

const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'BlackStream',
};

export async function buildAuthHeaders(
  extra: Record<string, string> = {},
  options?: { forceRefresh?: boolean },
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'BlackStream',
    ...extra,
  };
  if (isSupabaseConfigured()) {
    const token = await getSupabaseAccessToken(options);
    if (token) {
      headers.Authorization = `Bearer ${token}`;
      headers['X-BlackStream-Auth'] = token;
    }
  }
  return headers;
}

let lastSyncedSupabaseToken: string | null = null;
let inFlightBridgeSync: { token: string; promise: Promise<boolean> } | null = null;

/**
 * Syncs the active Supabase JWT with the backend's verified HttpOnly cookie
 * (`bs_auth_bridge`) so authenticated broadcasts and friends APIs stay valid
 * even behind reverse proxies that strip Authorization headers.
 */
export async function syncSupabaseBackendSession(
  explicitToken?: string | null,
  options?: { forceRefresh?: boolean },
): Promise<boolean> {
  if (!isSupabaseConfigured() || !isBackendApiAvailable()) return false;
  try {
    const token =
      typeof explicitToken === 'string' && explicitToken.trim()
        ? explicitToken.trim()
        : await getSupabaseAccessToken(options);
    if (!token) return false;

    if (!options?.forceRefresh && lastSyncedSupabaseToken === token) {
      return true;
    }
    if (
      !options?.forceRefresh &&
      inFlightBridgeSync &&
      inFlightBridgeSync.token === token
    ) {
      return await inFlightBridgeSync.promise;
    }

    const promise = (async () => {
      try {
        const res = await apiFetch('/api/auth/session-sync', {
          method: 'POST',
          credentials: 'include',
          headers: {
            ...JSON_HEADERS,
            Authorization: `Bearer ${token}`,
            'X-BlackStream-Auth': token,
          },
          body: JSON.stringify({ accessToken: token }),
        });
        if (res.ok) {
          lastSyncedSupabaseToken = token;
          return true;
        }
        if (lastSyncedSupabaseToken === token) {
          lastSyncedSupabaseToken = null;
        }
        return false;
      } catch {
        return false;
      } finally {
        if (inFlightBridgeSync?.token === token) {
          inFlightBridgeSync = null;
        }
      }
    })();

    inFlightBridgeSync = { token, promise };
    return await promise;
  } catch {
    return false;
  }
}

export async function clearSupabaseBackendSession(): Promise<void> {
  lastSyncedSupabaseToken = null;
  inFlightBridgeSync = null;
  if (typeof window !== 'undefined' && window.blackStreamDesktop?.clearDesktopApiCookies) {
    try {
      await window.blackStreamDesktop.clearDesktopApiCookies();
    } catch {
      // Ignore bridge cleanup errors
    }
  }
  if (!isBackendApiAvailable()) return;
  try {
    await apiFetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      headers: JSON_HEADERS,
    });
  } catch {
    // Ignore transient network errors during logout cleanup
  }
}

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

export async function fetchCurrentUser(): Promise<PublicUser | null> {
  if (!isSupabaseConfigured()) {
    await hydrateDesktopPublicSupabaseConfig();
  }
  if (isSupabaseConfigured()) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const user = await supabaseFetchCurrentUser();
        if (user) {
          await syncSupabaseBackendSession().catch(() => false);
        }
        return user;
      } catch {
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 650));
          continue;
        }
        return null;
      }
    }
    return null;
  }
  const res = await apiFetch('/api/auth/me', {
    credentials: 'include',
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { user?: PublicUser | null };
  return data.user ?? null;
}

function assertSupabaseConfigHealthy(): void {
  const cfgError = getSupabaseConfigError();
  if (cfgError) {
    throw new Error(cfgError);
  }
}

export async function registerAccount(
  payload: RegisterRequest,
): Promise<PublicUser> {
  if (!isSupabaseConfigured()) {
    await hydrateDesktopPublicSupabaseConfig();
  }
  assertSupabaseConfigHealthy();
  if (isSupabaseConfigured()) {
    await clearSupabaseBackendSession();
    const user = await supabaseRegisterAccount(payload);
    await syncSupabaseBackendSession(undefined, { forceRefresh: true }).catch(
      () => false,
    );
    return user;
  }
  const res = await apiFetch('/api/auth/register', {
    method: 'POST',
    credentials: 'include',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível criar a conta.'),
    );
  }
  const data = (await res.json()) as AuthResponse;
  return data.user;
}

export async function loginAccount(payload: LoginRequest): Promise<PublicUser> {
  if (!isSupabaseConfigured()) {
    await hydrateDesktopPublicSupabaseConfig();
  }
  assertSupabaseConfigHealthy();
  if (isSupabaseConfigured()) {
    await clearSupabaseBackendSession();
    const user = await supabaseLoginAccount(payload);
    await syncSupabaseBackendSession(undefined, { forceRefresh: true }).catch(
      () => false,
    );
    return user;
  }
  const res = await apiFetch('/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível entrar na conta.'),
    );
  }
  const data = (await res.json()) as AuthResponse;
  return data.user;
}

export async function loginWithGoogle(options?: {
  keepSignedIn?: boolean;
  importPreferences?: UserPreferences;
}): Promise<GoogleSignInResult> {
  if (!isSupabaseConfigured()) {
    await hydrateDesktopPublicSupabaseConfig();
  }
  assertSupabaseConfigHealthy();
  if (!isSupabaseConfigured()) {
    throw new Error(
      'O login com Google requer a integração Supabase configurada.',
    );
  }
  void clearSupabaseBackendSession();
  const result = await supabaseSignInWithGoogle(options?.keepSignedIn ?? true, {
    importPreferences: options?.importPreferences,
  });
  if (result.mode === 'popup' && result.user) {
    await syncSupabaseBackendSession(undefined, { forceRefresh: true }).catch(
      () => false,
    );
  }
  return result;
}

export async function completeOAuthCallbackFromUrl(): Promise<{
  handled: boolean;
  user: PublicUser | null;
  error: string | null;
}> {
  if (!isSupabaseConfigured()) {
    return { handled: false, user: null, error: null };
  }
  const result = await supabaseCompleteOAuthCallbackFromUrl();
  if (result.user) {
    await syncSupabaseBackendSession(undefined, { forceRefresh: true }).catch(
      () => false,
    );
  }
  return result;
}

export async function completeDesktopOAuthPayload(payload: {
  code?: string;
  flowId?: string;
  error?: string;
  errorDescription?: string;
}): Promise<{
  handled: boolean;
  user: PublicUser | null;
  error: string | null;
}> {
  if (!isSupabaseConfigured()) {
    await hydrateDesktopPublicSupabaseConfig();
  }
  if (!isSupabaseConfigured() || isDesktopInteractiveOAuthInFlight()) {
    return { handled: false, user: null, error: null };
  }
  const result = await supabaseCompleteDesktopOAuthPayload(payload);
  if (result.user) {
    await syncSupabaseBackendSession(undefined, { forceRefresh: true }).catch(
      () => false,
    );
  }
  return result;
}

export async function logoutAccount(): Promise<void> {
  if (isSupabaseConfigured()) {
    await Promise.allSettled([
      supabaseLogoutAccount(),
      clearSupabaseBackendSession(),
    ]);
    return;
  }
  await apiFetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'include',
    headers: JSON_HEADERS,
  });
}

export async function requestPasswordReset(email: string): Promise<void> {
  if (!isSupabaseConfigured()) {
    await hydrateDesktopPublicSupabaseConfig();
  }
  assertSupabaseConfigHealthy();
  if (!isSupabaseConfigured()) {
    throw new Error(
      'Recuperação de senha por e-mail requer a integração Supabase configurada.',
    );
  }
  await supabaseRequestPasswordReset(email);
}

export async function updateRecoveredPassword(
  newPassword: string,
): Promise<void> {
  if (!isSupabaseConfigured()) {
    await hydrateDesktopPublicSupabaseConfig();
  }
  assertSupabaseConfigHealthy();
  if (!isSupabaseConfigured()) {
    throw new Error(
      'Redefinição de senha requer a integração Supabase configurada.',
    );
  }
  await supabaseUpdatePassword(newPassword);
}

export async function updateAccountProfile(
  payload: UpdateProfileRequest,
): Promise<PublicUser> {
  if (isSupabaseConfigured()) {
    return supabaseUpdateProfile(payload);
  }
  const res = await apiFetch('/api/auth/profile', {
    method: 'PUT',
    credentials: 'include',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível atualizar o perfil.'),
    );
  }
  const data = (await res.json()) as AuthResponse;
  return data.user;
}

export async function uploadProfileMedia(payload: {
  kind: 'avatar' | 'banner';
  imageDataUrl?: string;
  bannerPresetUrl?: string;
}): Promise<{ url: string | null; user: PublicUser }> {
  if (isSupabaseConfigured()) {
    if (payload.kind === 'banner' && typeof payload.bannerPresetUrl === 'string') {
      const presetId = payload.bannerPresetUrl.replace(/^preset:/, '');
      const user = await supabaseSaveProfileBannerPreset(presetId);
      return { url: user.bannerUrl, user };
    }
    throw new Error('Envie imagens utilizando o envio em alta resolução.');
  }
  const res = await apiFetch('/api/profile/media', {
    method: 'POST',
    credentials: 'include',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível salvar a imagem.'),
    );
  }
  return (await res.json()) as { url: string | null; user: PublicUser };
}

async function uploadSingleMediaBlob(params: {
  kind: 'avatar' | 'banner' | 'background' | 'chatbg';
  role: 'full' | 'medium' | 'thumb' | 'original';
  blob: Blob;
  baseFilename?: string;
}): Promise<{ url: string; baseFilename: string; user: PublicUser }> {
  const qs = new URLSearchParams({
    kind: params.kind,
    role: params.role,
  });
  if (params.baseFilename) {
    qs.set('baseFilename', params.baseFilename);
  }
  const res = await apiFetch(`/api/media/upload?${qs.toString()}`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': params.blob.type || 'image/webp',
      'X-Requested-With': 'BlackStream',
    },
    body: params.blob,
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível enviar a imagem em alta resolução.'),
    );
  }
  return (await res.json()) as {
    url: string;
    baseFilename: string;
    user: PublicUser;
  };
}

export async function uploadMediaVariants(params: {
  kind: 'avatar' | 'banner' | 'background' | 'chatbg';
  fullBlob: Blob;
  originalBlob?: Blob | null;
  mediumBlob?: Blob | null;
  thumbBlob?: Blob | null;
}): Promise<{ url: string; user: PublicUser }> {
  if (isSupabaseConfigured()) {
    const supabase = getSupabaseClient();
    const authUser = await getAuthenticatedSupabaseUser(supabase);
    if (!authUser) {
      throw new Error('Faça login para enviar imagens para sua conta.');
    }
    const current = await supabaseFetchCurrentUser();
    const previousRef =
      params.kind === 'avatar'
        ? current?.avatarUrl
        : params.kind === 'banner'
          ? current?.bannerUrl
          : params.kind === 'background'
            ? current?.preferences.backgroundImageDataUrl
            : null;

    const uploaded = await uploadMediaVariantsToSupabase({
      userId: authUser.id,
      kind: params.kind,
      fullBlob: params.fullBlob,
      originalBlob: params.originalBlob,
      mediumBlob: params.mediumBlob,
      thumbBlob: params.thumbBlob,
      previousRef,
    });
    const user = await supabaseSaveUploadedMediaRef({
      kind: params.kind,
      ref: uploaded.ref,
    });
    return { url: uploaded.ref, user };
  }

  const primary = await uploadSingleMediaBlob({
    kind: params.kind,
    role: 'full',
    blob: params.fullBlob,
  });

  const secondaryUploads: Promise<unknown>[] = [];
  if (params.originalBlob) {
    secondaryUploads.push(
      uploadSingleMediaBlob({
        kind: params.kind,
        role: 'original',
        blob: params.originalBlob,
        baseFilename: primary.baseFilename,
      }).catch(() => null),
    );
  }
  if (params.mediumBlob) {
    secondaryUploads.push(
      uploadSingleMediaBlob({
        kind: params.kind,
        role: 'medium',
        blob: params.mediumBlob,
        baseFilename: primary.baseFilename,
      }).catch(() => null),
    );
  }
  if (params.thumbBlob) {
    secondaryUploads.push(
      uploadSingleMediaBlob({
        kind: params.kind,
        role: 'thumb',
        blob: params.thumbBlob,
        baseFilename: primary.baseFilename,
      }).catch(() => null),
    );
  }

  if (secondaryUploads.length > 0) {
    await Promise.all(secondaryUploads);
  }

  return { url: primary.url, user: primary.user };
}

export async function deleteProfileMedia(
  kind: 'avatar' | 'banner',
): Promise<PublicUser> {
  if (isSupabaseConfigured()) {
    return supabaseDeleteProfileMedia(kind);
  }
  const res = await apiFetch(`/api/profile/media/${kind}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: JSON_HEADERS,
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível remover a imagem.'),
    );
  }
  const data = (await res.json()) as AuthResponse;
  return data.user;
}

export async function fetchFriendsSnapshot(): Promise<FriendsSnapshot> {
  if (isSupabaseConfigured()) {
    return supabaseFetchFriendsSnapshot();
  }
  const res = await apiFetch('/api/friends', {
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao carregar lista de amigos.'),
    );
  }
  return (await res.json()) as FriendsSnapshot;
}

export async function searchUsersForFriends(
  query: string,
): Promise<FriendSummary[]> {
  if (isSupabaseConfigured()) {
    return supabaseSearchUsers(query);
  }
  const res = await apiFetch(
    `/api/friends/search?q=${encodeURIComponent(query)}`,
    {
      credentials: 'include',
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao buscar usuários.'),
    );
  }
  const data = (await res.json()) as { users: FriendSummary[] };
  return data.users;
}

export async function sendFriendRequest(
  targetUserId: string,
): Promise<FriendsSnapshot> {
  if (isSupabaseConfigured()) {
    return supabaseSendFriendRequest(targetUserId);
  }
  const res = await apiFetch('/api/friends/request', {
    method: 'POST',
    credentials: 'include',
    headers: JSON_HEADERS,
    body: JSON.stringify({ targetUserId }),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível enviar solicitação.'),
    );
  }
  return (await res.json()) as FriendsSnapshot;
}

export async function respondFriendRequest(
  requestId: string,
  action: 'accept' | 'decline' | 'cancel',
): Promise<FriendsSnapshot> {
  if (isSupabaseConfigured()) {
    const snapshot = await supabaseRespondFriendRequest(
      requestId,
      action === 'decline' ? 'reject' : action,
    );
    if (action === 'accept' && isBackendApiAvailable()) {
      void buildAuthHeaders(JSON_HEADERS)
        .then((headers) =>
          apiFetch('/api/streams/sync-friendship', {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({}),
          }),
        )
        .catch(() => undefined);
    }
    return snapshot;
  }
  const res = await apiFetch('/api/friends/respond', {
    method: 'POST',
    credentials: 'include',
    headers: await buildAuthHeaders(JSON_HEADERS),
    body: JSON.stringify({ requestId, action }),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao processar solicitação.'),
    );
  }
  return (await res.json()) as FriendsSnapshot;
}

export async function removeFriend(friendId: string): Promise<FriendsSnapshot> {
  if (isSupabaseConfigured()) {
    const snapshot = await supabaseRemoveFriend(friendId);
    if (isBackendApiAvailable()) {
      void buildAuthHeaders(JSON_HEADERS)
        .then((headers) =>
          apiFetch('/api/streams/revoke-access', {
            method: 'POST',
            credentials: 'include',
            headers,
            body: JSON.stringify({ otherUserId: friendId }),
          }),
        )
        .catch(() => undefined);
    }
    return snapshot;
  }
  const res = await apiFetch(`/api/friends/${encodeURIComponent(friendId)}`, {
    method: 'DELETE',
    credentials: 'include',
    headers: await buildAuthHeaders(JSON_HEADERS),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível remover amigo.'),
    );
  }
  return (await res.json()) as FriendsSnapshot;
}

export async function fetchUserPublicProfile(
  usernameOrId: string,
): Promise<FriendSummary> {
  if (isSupabaseConfigured()) {
    return supabaseFetchUserPublicProfile(usernameOrId);
  }
  const res = await apiFetch(
    `/api/users/${encodeURIComponent(usernameOrId)}/profile`,
    {
      credentials: 'include',
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível carregar o perfil.'),
    );
  }
  const data = (await res.json()) as { profile: FriendSummary };
  return data.profile;
}

export async function fetchChatMessages(
  peerId: string,
  options?: { skipPeer?: boolean },
): Promise<{
  peer: FriendSummary | null;
  messages: DirectMessage[];
}> {
  if (isSupabaseConfigured()) {
    if (options?.skipPeer) {
      const messages = await supabaseFetchChatMessages(peerId);
      return { peer: null, messages };
    }
    const [peer, messages] = await Promise.all([
      supabaseFetchPeerSummaryFast(peerId),
      supabaseFetchChatMessages(peerId),
    ]);
    return { peer, messages };
  }
  const res = await apiFetch(`/api/chat/${encodeURIComponent(peerId)}`, {
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Erro ao carregar mensagens.'),
    );
  }
  return (await res.json()) as {
    peer: FriendSummary;
    messages: DirectMessage[];
  };
}

export async function sendChatMessage(
  peerId: string,
  text: string,
): Promise<DirectMessage> {
  if (isSupabaseConfigured()) {
    return supabaseSendChatMessage(peerId, text);
  }
  const res = await apiFetch(`/api/chat/${encodeURIComponent(peerId)}`, {
    method: 'POST',
    credentials: 'include',
    headers: JSON_HEADERS,
    body: JSON.stringify({ text }),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível enviar a mensagem.'),
    );
  }
  const data = (await res.json()) as { message: DirectMessage };
  return data.message;
}

export async function saveAccountPreferences(
  preferences: UserPreferences,
): Promise<UserPreferences> {
  if (isSupabaseConfigured()) {
    const updated = await supabaseSavePreferences(preferences);
    return updated.preferences;
  }
  const res = await apiFetch('/api/preferences', {
    method: 'PUT',
    credentials: 'include',
    headers: JSON_HEADERS,
    body: JSON.stringify({ preferences }),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(
        res,
        'Não foi possível sincronizar suas personalizações.',
      ),
    );
  }
  const data = (await res.json()) as { preferences: UserPreferences };
  return data.preferences;
}

export async function saveAccountPlayerSettings(
  playerSettings: Partial<PlayerSettingsConfig>,
): Promise<PlayerSettingsConfig | undefined> {
  if (isSupabaseConfigured()) {
    const updated = await supabaseSavePlayerSettings(playerSettings);
    return updated.playerSettings;
  }
  const res = await apiFetch('/api/preferences', {
    method: 'PUT',
    credentials: 'include',
    headers: JSON_HEADERS,
    body: JSON.stringify({ playerSettings }),
  });
  if (!res.ok) return undefined;
  const data = (await res.json()) as { playerSettings?: PlayerSettingsConfig };
  return data.playerSettings;
}

export function flushAccountPreferencesKeepalive(
  preferences: UserPreferences,
): void {
  if (isSupabaseConfigured()) {
    void supabaseSavePreferences(preferences).catch(() => null);
    return;
  }
  try {
    if (!isBackendApiAvailable()) return;
    void apiFetch('/api/preferences', {
      method: 'PUT',
      credentials: 'include',
      headers: JSON_HEADERS,
      body: JSON.stringify({ preferences }),
      keepalive: true,
    });
  } catch {
    // ignore unload flush transport error
  }
}

export async function fetchUserSessions(): Promise<{
  sessions: PublicSessionInfo[];
  currentSessionId: string | null;
}> {
  if (isSupabaseConfigured()) {
    const supabase = getSupabaseClient();
    const { data } = supabase ? await supabase.auth.getSession() : { data: { session: null } };
    if (!data.session) {
      return { sessions: [], currentSessionId: null };
    }
    const now = Date.now();
    const expiresAt = (data.session.expires_at ?? Math.floor(now / 1000) + 3600) * 1000;
    return {
      currentSessionId: 'supabase-current',
      sessions: [
        {
          id: 'supabase-current',
          persistent: isSupabaseKeepSignedIn(),
          deviceLabel: 'Sessão Supabase (renovação automática ativa)',
          createdAt: now,
          lastUsedAt: now,
          expiresAt,
          isCurrent: true,
        },
      ],
    };
  }
  const res = await apiFetch('/api/auth/sessions', {
    credentials: 'include',
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível carregar as sessões ativas.'),
    );
  }
  return (await res.json()) as {
    sessions: PublicSessionInfo[];
    currentSessionId: string | null;
  };
}

export async function revokeCurrentSession(): Promise<void> {
  if (isSupabaseConfigured()) {
    await Promise.allSettled([
      supabaseLogoutAccount(),
      clearSupabaseBackendSession(),
    ]);
    return;
  }
  const res = await apiFetch('/api/auth/sessions/revoke-current', {
    method: 'POST',
    credentials: 'include',
    headers: JSON_HEADERS,
  });
  if (!res.ok && res.status !== 401) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível encerrar a sessão atual.'),
    );
  }
}

export async function revokeOtherSessions(): Promise<{
  revokedCount: number;
  sessions: PublicSessionInfo[];
}> {
  if (isSupabaseConfigured()) {
    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut({ scope: 'others' });
    }
    const current = await fetchUserSessions();
    return { revokedCount: 0, sessions: current.sessions };
  }
  const res = await apiFetch('/api/auth/sessions/revoke-others', {
    method: 'POST',
    credentials: 'include',
    headers: JSON_HEADERS,
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível encerrar outras sessões.'),
    );
  }
  return (await res.json()) as {
    revokedCount: number;
    sessions: PublicSessionInfo[];
  };
}

export async function revokeSessionById(sessionId: string): Promise<{
  revokedCurrent: boolean;
  sessions: PublicSessionInfo[];
}> {
  if (isSupabaseConfigured()) {
    if (sessionId === 'supabase-current') {
      await Promise.allSettled([
        supabaseLogoutAccount(),
        clearSupabaseBackendSession(),
      ]);
      return { revokedCurrent: true, sessions: [] };
    }
    const current = await fetchUserSessions();
    return { revokedCurrent: false, sessions: current.sessions };
  }
  const res = await apiFetch(
    `/api/auth/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: 'DELETE',
      credentials: 'include',
      headers: JSON_HEADERS,
    },
  );
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, 'Não foi possível encerrar a sessão.'),
    );
  }
  return (await res.json()) as {
    revokedCurrent: boolean;
    sessions: PublicSessionInfo[];
  };
}
