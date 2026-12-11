import type { SupabaseClient } from '@supabase/supabase-js';
import {
  getNotificationAutoCleanMs,
  type ChatCustomizationConfig,
  type DirectMessage,
  type FriendRequestRecord,
  type FriendsSnapshot,
  type FriendSummary,
  type LoginRequest,
  type NotificationAutoCleanInterval,
  type NotificationSettings,
  type OfficialAnnouncement,
  type PlayerSettingsConfig,
  type PresenceStatus,
  type ProfileCustomizationConfig,
  type ProfilePrivacyConfig,
  type PublicUser,
  type RealtimeServerEvent,
  type RegisterRequest,
  type UpdateProfileRequest,
  type UserNotification,
  type UserPreferences,
  type VisiblePresenceStatus,
} from '../shared/types';
import { apiFetch, isBackendApiAvailable } from './apiBase';
import {
  DEFAULT_USER_PREFERENCES,
  migrateUserPreferences,
  sanitizePlayerSettingsPayload,
} from './preferences';
import { payloadUsesAnimeCategoryTheme } from './visualEffects';
import {
  PRESENCE_EXPIRATION_MS,
  isPresenceOnline,
  parsePresenceTimestampMs,
  resolveEffectivePresenceFromTimestamp,
} from './presenceHeartbeat';
import {
  DEFAULT_CHAT_CUSTOMIZATION,
  DEFAULT_PROFILE_CUSTOMIZATION,
  DEFAULT_PROFILE_PRIVACY,
  migrateChatCustomization,
  migrateProfileCustomization,
  sanitizeMediaUrl,
  sanitizeProfilePrivacy,
} from './profilePresets';
import {
  clearLocalSupabaseAuthTokens,
  ensureFreshSupabaseSession,
  getAuthenticatedSupabaseUser,
  getSupabaseClient,
  getSupabaseConfigError,
  isSupabaseKeepSignedIn,
  setSupabaseSessionPersistence,
} from './supabaseClient';
import {
  clearSignedUrlCache,
  deleteSupabaseMediaRef,
  isSupabaseMediaRef,
  uploadMediaVariantsToSupabase,
} from './supabaseStorage';

interface ProfileRow {
  id: string;
  legacy_user_id?: string | null;
  name: string;
  username: string;
  email: string;
  bio: string | null;
  avatar_url: string | null;
  banner_url: string | null;
  role: string;
  presence_status: string;
  privacy: unknown;
  notification_settings: unknown;
  created_at: string;
  updated_at?: string;
  last_seen_at: string;
}

interface PublicProfileRow {
  id: string;
  name: string;
  username: string;
  bio?: string | null;
  avatar_url?: string | null;
  banner_url?: string | null;
  presence_status?: string;
  privacy?: unknown;
  profile_customization?: unknown;
  last_seen_at?: string;
}

interface CustomizationsRow {
  user_id: string;
  schema_version: number;
  preferences: unknown;
  profile_customization: unknown;
  chat_customization: unknown;
  player_settings: unknown;
  updated_at?: string;
}

interface DirectMessageRow {
  id: string;
  from_user_id: string;
  to_user_id: string;
  text: string;
  created_at: string;
}

interface NotificationRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  description: string;
  read: boolean;
  dedup_key: string | null;
  action_type: string | null;
  action_target_id: string | null;
  created_at: string;
}

interface LegacyExportMediaBlob {
  mime: string;
  base64: string;
}

interface LegacyMigrationPayload {
  user: {
    legacyUserId: string;
    name: string;
    username: string;
    email: string;
    bio: string;
    avatarUrl: string | null;
    bannerUrl: string | null;
    role: 'user' | 'admin';
    presenceStatus: PresenceStatus;
    createdAt: number;
    preferences: UserPreferences;
    profileCustomization: ProfileCustomizationConfig;
    chatCustomization: ChatCustomizationConfig;
    privacy: ProfilePrivacyConfig;
    notificationSettings: NotificationSettings;
    playerSettings?: PlayerSettingsConfig;
  };
  mediaBlobs: {
    avatar?: LegacyExportMediaBlob | null;
    banner?: LegacyExportMediaBlob | null;
    background?: LegacyExportMediaBlob | null;
    chatBackground?: LegacyExportMediaBlob | null;
    perFriendChatBackgrounds?: Record<string, LegacyExportMediaBlob>;
  };
}

function requireClient(): SupabaseClient {
  const client = getSupabaseClient();
  if (!client) {
    const configErr = getSupabaseConfigError();
    throw new Error(
      configErr ||
        'Supabase não configurado. Defina VITE_SUPABASE_URL (https://<project-ref>.supabase.co) e VITE_SUPABASE_PUBLISHABLE_KEY no ambiente.',
    );
  }
  return client;
}

function isNonEmptyObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val) && Object.keys(val).length > 0);
}

function sanitizeAutoCleanIntervalClient(
  raw: unknown,
  fallback: NotificationAutoCleanInterval = 'manual',
): NotificationAutoCleanInterval {
  if (
    raw === 'manual' ||
    raw === '1h' ||
    raw === '2h' ||
    raw === '24h' ||
    raw === '30d'
  ) {
    return raw;
  }
  return fallback;
}

function sanitizeNotificationSettingsClient(
  raw: unknown,
  fallback?: NotificationSettings,
): NotificationSettings {
  const base: NotificationSettings = fallback ?? {
    enableMessages: true,
    mutedPeerIds: [],
    muteAllUntil: null,
    autoCleanInterval: 'manual',
  };
  const src =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawMuted = Array.isArray(src.mutedPeerIds)
    ? src.mutedPeerIds
        .filter(
          (id): id is string =>
            typeof id === 'string' && /^[a-zA-Z0-9_-]{3,64}$/.test(id),
        )
        .slice(0, 200)
    : base.mutedPeerIds;
  const rawMuteUntil = src.muteAllUntil;
  const muteAllUntil =
    typeof rawMuteUntil === 'number' &&
    Number.isFinite(rawMuteUntil) &&
    rawMuteUntil > Date.now()
      ? rawMuteUntil
      : rawMuteUntil === null
        ? null
        : base.muteAllUntil;

  return {
    enableMessages:
      typeof src.enableMessages === 'boolean'
        ? src.enableMessages
        : base.enableMessages,
    mutedPeerIds: Array.from(new Set(rawMuted)),
    muteAllUntil,
    autoCleanInterval: sanitizeAutoCleanIntervalClient(
      src.autoCleanInterval,
      base.autoCleanInterval ?? 'manual',
    ),
  };
}

export function resolveEffectivePresenceFromRow(
  presenceStatus: PresenceStatus,
  privacy: ProfilePrivacyConfig,
  lastSeenAtMs: number | null | undefined,
  nowMs: number = Date.now(),
): VisiblePresenceStatus {
  return resolveEffectivePresenceFromTimestamp(
    presenceStatus,
    privacy.showActivityStatus,
    lastSeenAtMs,
    nowMs,
  );
}

function normalizePresence(val: unknown): PresenceStatus {
  return val === 'away' || val === 'busy' || val === 'invisible'
    ? val
    : 'online';
}

function buildPublicUser(
  profile: ProfileRow,
  customizations: CustomizationsRow | null,
): PublicUser {
  const privacy = sanitizeProfilePrivacy(
    profile.privacy,
    DEFAULT_PROFILE_PRIVACY,
  );
  const presenceStatus = normalizePresence(profile.presence_status);
  const lastSeenMs = parsePresenceTimestampMs(profile.last_seen_at);
  const createdMs = Date.parse(profile.created_at) || Date.now();

  const rawPrefs = customizations?.preferences;
  const preferences = isNonEmptyObject(rawPrefs)
    ? migrateUserPreferences(rawPrefs, DEFAULT_USER_PREFERENCES)
    : { ...DEFAULT_USER_PREFERENCES };

  const rawProfileCustom = customizations?.profile_customization;
  const profileCustomization = isNonEmptyObject(rawProfileCustom)
    ? migrateProfileCustomization(rawProfileCustom, DEFAULT_PROFILE_CUSTOMIZATION)
    : { ...DEFAULT_PROFILE_CUSTOMIZATION };

  const rawChatCustom = customizations?.chat_customization;
  const chatCustomization = isNonEmptyObject(rawChatCustom)
    ? migrateChatCustomization(rawChatCustom, DEFAULT_CHAT_CUSTOMIZATION)
    : { ...DEFAULT_CHAT_CUSTOMIZATION };

  const rawPlayer = customizations?.player_settings;
  const playerSettings = isNonEmptyObject(rawPlayer)
    ? sanitizePlayerSettingsPayload(rawPlayer)
    : undefined;

  return {
    id: profile.id,
    name: profile.name || 'Usuário',
    username: profile.username || 'usuario',
    email: profile.email || '',
    bio: profile.bio || '',
    avatarUrl: sanitizeMediaUrl(profile.avatar_url, {
      allowPreset: false,
      allowOAuthAvatar: true,
    }),
    bannerUrl:
      sanitizeMediaUrl(profile.banner_url, { allowPreset: true }) ??
      'preset:gamer-red-black',
    role: profile.role === 'admin' ? 'admin' : 'user',
    presenceStatus,
    effectivePresence: resolveEffectivePresenceFromRow(
      presenceStatus,
      privacy,
      lastSeenMs,
    ),
    notificationSettings: sanitizeNotificationSettingsClient(
      profile.notification_settings,
    ),
    createdAt: createdMs,
    preferences,
    profileCustomization,
    chatCustomization,
    privacy,
    playerSettings,
  };
}

async function ensureUserProfileAndCustomizations(
  supabase: SupabaseClient,
  authUser: {
    id: string;
    email?: string | null;
    user_metadata?: Record<string, unknown>;
  },
): Promise<{ profile: ProfileRow; customizations: CustomizationsRow }> {
  const { data: existingProfile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', authUser.id)
    .maybeSingle();

  let profile = existingProfile as ProfileRow | null;
  if (!profile) {
    const email = (authUser.email || '').trim().toLowerCase();
    const meta = authUser.user_metadata ?? {};
    const fallbackName =
      (typeof meta.name === 'string' && meta.name.trim()
        ? meta.name.trim()
        : typeof meta.full_name === 'string' && meta.full_name.trim()
          ? meta.full_name.trim()
          : email.split('@')[0] || 'Usuário'
      ).slice(0, 40);
    const rawAvatarCandidate =
      typeof meta.avatar_url === 'string' && meta.avatar_url.trim()
        ? meta.avatar_url.trim()
        : typeof meta.picture === 'string' && meta.picture.trim()
          ? meta.picture.trim()
          : null;
    const safeInitialAvatar =
      rawAvatarCandidate && /^https:\/\//i.test(rawAvatarCandidate)
        ? rawAvatarCandidate
        : null;
    const rawUser =
      typeof meta.username === 'string' && meta.username.trim()
        ? meta.username.trim()
        : email.split('@')[0] || `user_${authUser.id.slice(0, 6)}`;
    const cleanUsername =
      rawUser
        .toLowerCase()
        .replace(/[^a-z0-9_.]/g, '_')
        .slice(0, 20) || `user_${authUser.id.slice(0, 6)}`;

    const { data: inserted, error: insertErr } = await supabase
      .from('profiles')
      .upsert(
        {
          id: authUser.id,
          name: fallbackName,
          username: cleanUsername,
          email,
          ...(safeInitialAvatar ? { avatar_url: safeInitialAvatar } : {}),
        },
        { onConflict: 'id', ignoreDuplicates: true },
      )
      .select('*')
      .maybeSingle();

    if (insertErr && !inserted) {
      // Retry with unique suffix on username collision (strictly ignoreDuplicates so existing profiles are NEVER overwritten)
      const altUsername = `${cleanUsername.slice(0, 14)}_${authUser.id.slice(0, 5)}`;
      const { data: retryData, error: retryErr } = await supabase
        .from('profiles')
        .upsert(
          {
            id: authUser.id,
            name: fallbackName,
            username: altUsername,
            email,
            ...(safeInitialAvatar ? { avatar_url: safeInitialAvatar } : {}),
          },
          { onConflict: 'id', ignoreDuplicates: true },
        )
        .select('*')
        .maybeSingle();
      if (retryErr && !retryData) {
        throw new Error(mapSupabaseAuthErrorMessage(retryErr.message));
      }
      if (retryData) {
        profile = retryData as ProfileRow;
      } else {
        const { data: refetchedAfterRetry, error: refetchAfterRetryErr } =
          await supabase
            .from('profiles')
            .select('*')
            .eq('id', authUser.id)
            .single();
        if (refetchAfterRetryErr) {
          throw new Error(mapSupabaseAuthErrorMessage(refetchAfterRetryErr.message));
        }
        profile = refetchedAfterRetry as ProfileRow;
      }
    } else if (inserted) {
      profile = inserted as ProfileRow;
    } else {
      const { data: refetched, error: refetchErr } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', authUser.id)
        .single();
      if (refetchErr) {
        throw new Error(mapSupabaseAuthErrorMessage(refetchErr.message));
      }
      profile = refetched as ProfileRow;
    }
  }

  const { data: existingCustom } = await supabase
    .from('user_customizations')
    .select('*')
    .eq('user_id', authUser.id)
    .maybeSingle();

  let customizations = existingCustom as CustomizationsRow | null;
  if (!customizations) {
    const { data: createdCustom, error: customErr } = await supabase
      .from('user_customizations')
      .upsert(
        {
          user_id: authUser.id,
          schema_version: 2,
        },
        { onConflict: 'user_id', ignoreDuplicates: true },
      )
      .select('*')
      .maybeSingle();
    if (customErr && !createdCustom) {
      throw new Error(mapSupabaseAuthErrorMessage(customErr.message));
    }
    if (createdCustom) {
      customizations = createdCustom as CustomizationsRow;
    } else {
      const { data: refetchedCustom, error: refetchCustomErr } = await supabase
        .from('user_customizations')
        .select('*')
        .eq('user_id', authUser.id)
        .single();
      if (refetchCustomErr) throw new Error(refetchCustomErr.message);
      customizations = refetchedCustom as CustomizationsRow;
    }
  }

  return { profile, customizations };
}

function base64ToBlob(mime: string, base64: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime || 'image/webp' });
}

function mapSupabaseAuthErrorMessage(msg: string): string {
  const lower = msg.toLowerCase();
  if (
    lower.includes('invalid path specified in the request url') ||
    lower.includes('caminho inválido especificado na url')
  ) {
    return 'A variável VITE_SUPABASE_URL está incorreta. Configure apenas a Project URL raiz do projeto (https://<project-ref>.supabase.co), sem caminhos extras como /auth/v1 ou /dashboard.';
  }
  if (lower.includes('invalid login credentials')) {
    return 'E-mail ou senha incorretos.';
  }
  if (lower.includes('user already registered') || lower.includes('already exists')) {
    return 'Já existe uma conta cadastrada com este e-mail.';
  }
  if (lower.includes('password should be at least')) {
    return 'A senha deve ter pelo menos 6 caracteres.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Confirme seu e-mail para concluir o acesso à conta.';
  }
  if (
    lower.includes('could not find the table') ||
    lower.includes('pgrst205') ||
    (lower.includes('relation') && lower.includes('does not exist'))
  ) {
    return 'As tabelas do BLACK STREAM ainda não foram criadas no Supabase. Execute as migrações 001_black_stream_schema.sql e 003_owner_and_pix_schema.sql no SQL Editor do Supabase.';
  }
  if (lower.includes('rate limit') || lower.includes('too many requests')) {
    return 'Muitas tentativas em sequência. Aguarde alguns segundos e tente novamente.';
  }
  if (
    lower.includes('provider is not enabled') ||
    lower.includes('unsupported provider')
  ) {
    return 'O login com Google ainda não está ativado no painel do Supabase (Authentication → Providers → Google).';
  }
  if (
    lower.includes('access_denied') ||
    lower.includes('user cancelled') ||
    lower.includes('user canceled')
  ) {
    return 'O login com Google foi cancelado.';
  }
  if (
    lower.includes('code verifier') ||
    lower.includes('invalid flow state') ||
    lower.includes('both auth code and code verifier')
  ) {
    return 'Não foi possível concluir a verificação de segurança do login com Google. Tente novamente.';
  }
  return msg || 'Não foi possível concluir a autenticação no Supabase.';
}

async function applyLegacyDataToSupabaseAccount(
  supabase: SupabaseClient,
  authUserId: string,
  legacy: LegacyMigrationPayload,
  profile: ProfileRow,
  customizations: CustomizationsRow,
): Promise<PublicUser> {
  // Migrate binary assets to per-user Supabase Storage folders
  let migratedAvatar = legacy.user.avatarUrl;
  if (legacy.mediaBlobs.avatar) {
    const uploaded = await uploadMediaVariantsToSupabase({
      userId: authUserId,
      kind: 'avatar',
      fullBlob: base64ToBlob(
        legacy.mediaBlobs.avatar.mime,
        legacy.mediaBlobs.avatar.base64,
      ),
    });
    migratedAvatar = uploaded.ref;
  }

  let migratedBanner = legacy.user.bannerUrl;
  if (legacy.mediaBlobs.banner) {
    const uploaded = await uploadMediaVariantsToSupabase({
      userId: authUserId,
      kind: 'banner',
      fullBlob: base64ToBlob(
        legacy.mediaBlobs.banner.mime,
        legacy.mediaBlobs.banner.base64,
      ),
    });
    migratedBanner = uploaded.ref;
  }

  const migratedPreferences = { ...legacy.user.preferences };
  if (legacy.mediaBlobs.background) {
    const uploaded = await uploadMediaVariantsToSupabase({
      userId: authUserId,
      kind: 'background',
      fullBlob: base64ToBlob(
        legacy.mediaBlobs.background.mime,
        legacy.mediaBlobs.background.base64,
      ),
    });
    migratedPreferences.backgroundImageDataUrl = uploaded.ref;
  }

  const migratedChat = {
    ...legacy.user.chatCustomization,
    perFriendOverrides: {
      ...(legacy.user.chatCustomization.perFriendOverrides ?? {}),
    },
  };
  if (legacy.mediaBlobs.chatBackground) {
    const uploaded = await uploadMediaVariantsToSupabase({
      userId: authUserId,
      kind: 'chatbg',
      fullBlob: base64ToBlob(
        legacy.mediaBlobs.chatBackground.mime,
        legacy.mediaBlobs.chatBackground.base64,
      ),
    });
    migratedChat.backgroundImageUrl = uploaded.ref;
  }
  if (legacy.mediaBlobs.perFriendChatBackgrounds) {
    for (const [peerId, blobInfo] of Object.entries(
      legacy.mediaBlobs.perFriendChatBackgrounds,
    )) {
      if (!migratedChat.perFriendOverrides[peerId]) continue;
      const uploaded = await uploadMediaVariantsToSupabase({
        userId: authUserId,
        kind: 'chatbg',
        fullBlob: base64ToBlob(blobInfo.mime, blobInfo.base64),
      });
      migratedChat.perFriendOverrides[peerId] = {
        ...migratedChat.perFriendOverrides[peerId],
        backgroundImageUrl: uploaded.ref,
      };
    }
  }

  // Preserve legacy profile & customizations without overwriting with defaults
  const profilePatch: Record<string, unknown> = {
    legacy_user_id: legacy.user.legacyUserId,
    name: legacy.user.name,
    bio: legacy.user.bio,
    avatar_url: migratedAvatar,
    banner_url: migratedBanner,
    presence_status: legacy.user.presenceStatus,
    privacy: legacy.user.privacy,
    notification_settings: legacy.user.notificationSettings,
    last_seen_at: new Date().toISOString(),
  };

  let { data: updatedProfile } = await supabase
    .from('profiles')
    .update({
      ...profilePatch,
      ...(legacy.user.username ? { username: legacy.user.username } : {}),
    })
    .eq('id', authUserId)
    .select('*')
    .single();

  if (!updatedProfile && legacy.user.username) {
    // Fallback without changing username if colliding with an existing Supabase username
    const retryRes = await supabase
      .from('profiles')
      .update(profilePatch)
      .eq('id', authUserId)
      .select('*')
      .single();
    updatedProfile = retryRes.data;
  }

  const { data: updatedCustom } = await supabase
    .from('user_customizations')
    .upsert(
      {
        user_id: authUserId,
        schema_version: 2,
        preferences: isNonEmptyObject(customizations.preferences)
          ? customizations.preferences
          : migratedPreferences,
        profile_customization: isNonEmptyObject(
          customizations.profile_customization,
        )
          ? customizations.profile_customization
          : legacy.user.profileCustomization,
        chat_customization: isNonEmptyObject(customizations.chat_customization)
          ? customizations.chat_customization
          : migratedChat,
        player_settings: isNonEmptyObject(customizations.player_settings)
          ? customizations.player_settings
          : legacy.user.playerSettings ?? {},
      },
      { onConflict: 'user_id' },
    )
    .select('*')
    .single();

  return buildPublicUser(
    (updatedProfile as ProfileRow | null) ?? profile,
    (updatedCustom as CustomizationsRow | null) ?? customizations,
  );
}

async function fetchLegacyMigrationPayload(
  email: string,
  password: string,
): Promise<LegacyMigrationPayload | null> {
  if (!isBackendApiAvailable()) return null;
  const res = await apiFetch('/api/auth/legacy-migrate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'BlackStream',
    },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) return null;
  const legacy = (await res.json()) as LegacyMigrationPayload;
  if (!legacy?.user) return null;
  return legacy;
}

async function tryLegacyMigrationLogin(
  supabase: SupabaseClient,
  email: string,
  password: string,
): Promise<PublicUser | null> {
  try {
    const legacy = await fetchLegacyMigrationPayload(email, password);
    if (!legacy) return null;

    // Register user in Supabase Auth (or sign in if partially created earlier)
    let authUserId: string | null = null;
    let authEmail = legacy.user.email;
    let authMeta: Record<string, unknown> = {
      name: legacy.user.name,
      username: legacy.user.username,
    };

    const { data: signUpData, error: signUpErr } = await supabase.auth.signUp({
      email: legacy.user.email,
      password,
      options: {
        data: authMeta,
      },
    });

    if (!signUpErr && signUpData.user && signUpData.session) {
      authUserId = signUpData.user.id;
      authEmail = signUpData.user.email ?? legacy.user.email;
      authMeta = signUpData.user.user_metadata ?? authMeta;
    } else if (signUpErr && !signUpData.session) {
      throw new Error(mapSupabaseAuthErrorMessage(signUpErr.message));
    } else if (!signUpData.session) {
      // Email confirmation enabled on Supabase project
      throw new Error(
        'Conta migrada! Verifique sua caixa de entrada para confirmar o e-mail antes de entrar.',
      );
    }

    if (!authUserId) return null;

    const { profile, customizations } =
      await ensureUserProfileAndCustomizations(supabase, {
        id: authUserId,
        email: authEmail,
        user_metadata: authMeta,
      });

    return applyLegacyDataToSupabaseAccount(
      supabase,
      authUserId,
      legacy,
      profile,
      customizations,
    );
  } catch (err) {
    if (err instanceof Error && err.message.includes('confirmar o e-mail')) {
      throw err;
    }
    return null;
  }
}

async function fetchVerifiedOAuthLegacyMigrationPayload(
  accessToken: string,
): Promise<LegacyMigrationPayload | null> {
  if (!accessToken || typeof fetch !== 'function' || !isBackendApiAvailable()) {
    return null;
  }
  try {
    const res = await apiFetch('/api/auth/legacy-migrate-verified', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Authorization: `Bearer ${accessToken}`,
      },
      body: '{}',
    });
    if (!res.ok) return null;
    const legacy = (await res.json()) as LegacyMigrationPayload;
    if (!legacy?.user) return null;
    return legacy;
  } catch {
    return null;
  }
}

const OAUTH_PENDING_IMPORT_PREFS_KEY = 'bs_oauth_pending_import_prefs';
const OAUTH_CALLBACK_MESSAGE_TYPE = 'BLACK_STREAM_OAUTH_CALLBACK';
const OAUTH_POPUP_TIMEOUT_MS = 180_000;

function isRunningInsideIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function storePendingOAuthImportPreferences(prefs?: UserPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    if (prefs) {
      window.sessionStorage.setItem(
        OAUTH_PENDING_IMPORT_PREFS_KEY,
        JSON.stringify(prefs),
      );
    } else {
      window.sessionStorage.removeItem(OAUTH_PENDING_IMPORT_PREFS_KEY);
    }
  } catch {
    // Ignore storage unavailability
  }
}

function consumePendingOAuthImportPreferences(): UserPreferences | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(OAUTH_PENDING_IMPORT_PREFS_KEY);
    window.sessionStorage.removeItem(OAUTH_PENDING_IMPORT_PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return isNonEmptyObject(parsed)
      ? migrateUserPreferences(parsed, DEFAULT_USER_PREFERENCES)
      : null;
  } catch {
    return null;
  }
}

let oauthFinalizationInFlightCount = 0;
let activeOAuthFinalizationPromise: Promise<PublicUser | null> | null = null;
const inFlightCodeExchanges = new Map<string, Promise<void>>();
const completedOAuthCodes = new Map<string, number>();
const OAUTH_CODE_CACHE_TTL_MS = 2 * 60 * 1000;

export function isSupabaseOAuthFinalizationInFlight(): boolean {
  return oauthFinalizationInFlightCount > 0;
}

function pruneCompletedOAuthCodes(): void {
  const now = Date.now();
  for (const [seenCode, seenAt] of completedOAuthCodes.entries()) {
    if (now - seenAt > OAUTH_CODE_CACHE_TTL_MS) {
      completedOAuthCodes.delete(seenCode);
    }
  }
}

async function prepareCleanLocalSessionForNewAuth(
  supabase: SupabaseClient,
): Promise<void> {
  clearSignedUrlCache();
  try {
    const { data } = await supabase.auth.getSession();
    if (data?.session) {
      try {
        await supabase.auth.signOut({ scope: 'local' });
      } catch {
        // Fallback to direct storage token cleanup below
      }
    }
  } catch {
    // Ignore session inspection error
  }
  clearLocalSupabaseAuthTokens({ includePkceVerifiers: false });
}

async function exchangeOAuthCodeSafely(
  supabase: SupabaseClient,
  code: string,
  flowId?: string,
): Promise<void> {
  const cleanCode = code.trim();
  if (!cleanCode) {
    throw new Error('Código de autenticação OAuth ausente no retorno do Google.');
  }
  pruneCompletedOAuthCodes();
  if (completedOAuthCodes.has(cleanCode)) {
    return;
  }
  const existing = inFlightCodeExchanges.get(cleanCode);
  if (existing) {
    await existing;
    return;
  }

  const cleanFlowId = typeof flowId === 'string' ? flowId.trim() : '';
  const run = (async () => {
    const exchangeFn = supabase.auth.exchangeCodeForSession as unknown as (
      authCode: string,
      options?: { flowId?: string },
    ) => Promise<{ error: { message: string } | null }>;
    const { error: exchangeErr } = cleanFlowId
      ? await exchangeFn.call(supabase.auth, cleanCode, { flowId: cleanFlowId })
      : await supabase.auth.exchangeCodeForSession(cleanCode);
    if (exchangeErr) {
      throw new Error(mapSupabaseAuthErrorMessage(exchangeErr.message));
    }
    completedOAuthCodes.set(cleanCode, Date.now());
  })();

  inFlightCodeExchanges.set(cleanCode, run);
  try {
    await run;
  } finally {
    if (inFlightCodeExchanges.get(cleanCode) === run) {
      inFlightCodeExchanges.delete(cleanCode);
    }
  }
}

async function finalizeOAuthUserWithOptionalImport(
  supabase: SupabaseClient,
): Promise<PublicUser | null> {
  if (activeOAuthFinalizationPromise) {
    return activeOAuthFinalizationPromise;
  }

  const run = (async (): Promise<PublicUser | null> => {
    const user = await supabaseFetchCurrentUser();
    if (!user) return null;

    const pendingPrefs = consumePendingOAuthImportPreferences();
    if (pendingPrefs) {
      // Strictly non-destructive: import local guest prefs ONLY if the account has NO saved preferences yet
      const { data: existingCustom } = await supabase
        .from('user_customizations')
        .select('preferences')
        .eq('user_id', user.id)
        .maybeSingle();

      if (!isNonEmptyObject(existingCustom?.preferences)) {
        const updated = await supabaseSavePreferences(pendingPrefs);
        return updated;
      }
    }

    return user;
  })();

  activeOAuthFinalizationPromise = run;
  try {
    return await run;
  } finally {
    if (activeOAuthFinalizationPromise === run) {
      activeOAuthFinalizationPromise = null;
    }
  }
}

export type GoogleSignInResult =
  | { mode: 'redirect' }
  | { mode: 'popup'; user: PublicUser };

const OAUTH_COOP_DETACH_THRESHOLD_MS = 2_500;
const OAUTH_POPUP_CLOSE_GRACE_MS = 2_000;

function isElectronDesktopCustomProtocolOAuth(): boolean {
  if (typeof window === 'undefined' || !window.location) return false;
  const bridge = window.blackStreamDesktop;
  return (
    window.location.protocol === 'blackstream:' &&
    Boolean(bridge?.openExternalOAuthUrl && bridge?.onDesktopOAuthCallback)
  );
}

let desktopInteractiveOAuthInFlight = false;

export function isDesktopInteractiveOAuthInFlight(): boolean {
  return desktopInteractiveOAuthInFlight;
}

export async function supabaseCompleteDesktopOAuthPayload(payload: {
  code?: string;
  flowId?: string;
  error?: string;
  errorDescription?: string;
}): Promise<{
  handled: boolean;
  user: PublicUser | null;
  error: string | null;
}> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return { handled: false, user: null, error: null };
  }

  const code = typeof payload?.code === 'string' ? payload.code.trim() : '';
  const flowId = typeof payload?.flowId === 'string' ? payload.flowId.trim() : '';
  const oauthError = typeof payload?.error === 'string' ? payload.error.trim() : '';
  const oauthErrorDesc =
    typeof payload?.errorDescription === 'string'
      ? payload.errorDescription.trim()
      : '';

  if (!code && !oauthError) {
    return { handled: false, user: null, error: null };
  }

  try {
    await window.blackStreamDesktop?.ackDesktopOAuthCallback?.(code || undefined);
  } catch {
    // ignore ack failure
  }

  if (oauthError) {
    storePendingOAuthImportPreferences(undefined);
    return {
      handled: true,
      user: null,
      error: mapSupabaseAuthErrorMessage(oauthErrorDesc || oauthError),
    };
  }

  oauthFinalizationInFlightCount += 1;
  try {
    await exchangeOAuthCodeSafely(supabase, code, flowId);
    const user = await finalizeOAuthUserWithOptionalImport(supabase);
    if (!user) {
      return {
        handled: true,
        user: null,
        error: 'Sessão não iniciada após o login com Google.',
      };
    }
    return { handled: true, user, error: null };
  } catch (err) {
    storePendingOAuthImportPreferences(undefined);
    return {
      handled: true,
      user: null,
      error:
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir o login com Google no aplicativo Desktop.',
    };
  } finally {
    oauthFinalizationInFlightCount = Math.max(0, oauthFinalizationInFlightCount - 1);
  }
}

export async function supabaseSignInWithGoogle(
  keepSignedIn = true,
  options?: { importPreferences?: UserPreferences },
): Promise<GoogleSignInResult> {
  const supabase = requireClient();
  // Always tear down any prior local session BEFORE starting a new PKCE OAuth flow
  // so switching away from an ADM/existing account never leaves the old session active
  // and never clears the newly created PKCE verifier afterwards.
  setSupabaseSessionPersistence(keepSignedIn);
  storePendingOAuthImportPreferences(options?.importPreferences);

  // Packaged Electron desktop (blackstream://app/): open Google OAuth in the
  // user's system browser (avoids Google's 403 disallowed_useragent block in
  // embedded WebViews) and complete PKCE exchange via local loopback HTTP
  // callback (http://127.0.0.1:43821/auth/callback) with blackstream:// fallback.
  if (isElectronDesktopCustomProtocolOAuth()) {
    await prepareCleanLocalSessionForNewAuth(supabase);
    const bridge = window.blackStreamDesktop!;
    let desktopRedirectTo = 'blackstream://app/auth/callback';

    if (typeof bridge.startDesktopOAuthSession === 'function') {
      try {
        const oauthSession = await bridge.startDesktopOAuthSession();
        if (oauthSession?.ok && oauthSession.redirectTo) {
          desktopRedirectTo = oauthSession.redirectTo;
        }
      } catch {
        // Fall back safely to custom protocol redirect
      }
    }

    let authData: { url?: string | null } | null = null;
    try {
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: desktopRedirectTo,
          skipBrowserRedirect: true,
          queryParams: {
            prompt: 'select_account',
          },
        },
      });
      if (error) {
        void bridge.cancelDesktopOAuthSession?.().catch(() => {});
        storePendingOAuthImportPreferences(undefined);
        throw new Error(mapSupabaseAuthErrorMessage(error.message));
      }
      authData = data;
    } catch (err) {
      void bridge.cancelDesktopOAuthSession?.().catch(() => {});
      storePendingOAuthImportPreferences(undefined);
      throw err;
    }

    const authUrl = typeof authData?.url === 'string' ? authData.url.trim() : '';
    if (!authUrl || !/^https:\/\//i.test(authUrl)) {
      void bridge.cancelDesktopOAuthSession?.().catch(() => {});
      storePendingOAuthImportPreferences(undefined);
      throw new Error(
        'Não foi possível iniciar a URL de autenticação do Google no Supabase.',
      );
    }

    desktopInteractiveOAuthInFlight = true;
    let cancelDesktopCallback = () => {};
    const callbackPromise = new Promise<{
      code: string;
      flowId: string;
      error: string;
      errorDescription: string;
    }>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        window.clearTimeout(timer);
        unsub();
      };
      const unsub = bridge.onDesktopOAuthCallback!((payload) => {
        if (settled) return;
        settled = true;
        cleanup();
        const code = typeof payload?.code === 'string' ? payload.code.trim() : '';
        void bridge.ackDesktopOAuthCallback?.(code || undefined).catch(() => {});
        resolve({
          code,
          flowId: typeof payload?.flowId === 'string' ? payload.flowId.trim() : '',
          error: typeof payload?.error === 'string' ? payload.error.trim() : '',
          errorDescription:
            typeof payload?.errorDescription === 'string'
              ? payload.errorDescription.trim()
              : '',
        });
      });

      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        void bridge.cancelDesktopOAuthSession?.().catch(() => {});
        reject(
          new Error(
            `Tempo limite excedido ao aguardar o retorno do login com Google no navegador. Verifique se ${desktopRedirectTo} e blackstream://app/auth/callback estão autorizados nas Redirect URLs do Supabase Auth.`,
          ),
        );
      }, OAUTH_POPUP_TIMEOUT_MS);

      cancelDesktopCallback = () => {
        if (settled) return;
        settled = true;
        cleanup();
      };
    });

    try {
      let openRes: { ok: boolean; error?: string } | undefined;
      try {
        openRes = await bridge.openExternalOAuthUrl!(authUrl);
      } catch (err) {
        cancelDesktopCallback();
        void bridge.cancelDesktopOAuthSession?.().catch(() => {});
        storePendingOAuthImportPreferences(undefined);
        throw err;
      }
      if (!openRes?.ok) {
        cancelDesktopCallback();
        void bridge.cancelDesktopOAuthSession?.().catch(() => {});
        storePendingOAuthImportPreferences(undefined);
        throw new Error(
          openRes?.error ||
            'Não foi possível abrir o navegador do sistema para entrar com Google.',
        );
      }

      const desktopCallback = await callbackPromise;
      if (desktopCallback.error) {
        storePendingOAuthImportPreferences(undefined);
        throw new Error(
          mapSupabaseAuthErrorMessage(
            desktopCallback.errorDescription || desktopCallback.error,
          ),
        );
      }
      if (!desktopCallback.code) {
        storePendingOAuthImportPreferences(undefined);
        throw new Error(
          'Código de autenticação OAuth ausente no retorno do Google.',
        );
      }

      oauthFinalizationInFlightCount += 1;
      try {
        await exchangeOAuthCodeSafely(
          supabase,
          desktopCallback.code,
          desktopCallback.flowId,
        );
        const user = await finalizeOAuthUserWithOptionalImport(supabase);
        if (!user) {
          throw new Error('Sessão não iniciada após o login com Google.');
        }
        return { mode: 'popup', user };
      } catch (err) {
        storePendingOAuthImportPreferences(undefined);
        throw err;
      } finally {
        oauthFinalizationInFlightCount = Math.max(0, oauthFinalizationInFlightCount - 1);
      }
    } finally {
      desktopInteractiveOAuthInFlight = false;
    }
  }

  const origin =
    typeof window !== 'undefined' ? window.location.origin : '';
  const redirectTo = origin ? `${origin}/auth/callback` : undefined;
  const inIframe = isRunningInsideIframe();

  // Open the popup synchronously inside the click gesture BEFORE any await so strict browsers do not block it
  let popup: Window | null = null;
  if (inIframe) {
    popup = window.open(
      'about:blank',
      'black_stream_google_oauth',
      'popup=yes,width=520,height=680',
    );
    if (!popup) {
      storePendingOAuthImportPreferences(undefined);
      throw new Error(
        'O navegador bloqueou a janela de login do Google. Permita popups para este site ou abra o aplicativo em uma nova aba e tente novamente.',
      );
    }
    try {
      if (popup.document && typeof popup.document.write === 'function') {
        popup.document.write(
          '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"/><title>BLACK STREAM — Google</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#050706;color:#e4e4e7;font-family:system-ui,-apple-system,sans-serif;font-size:14px;}</style></head><body>Conectando ao Google...</body></html>',
        );
        popup.document.close();
      }
    } catch {
      // Ignore cross-window document restrictions
    }
  }

  const closePopupSafely = () => {
    if (!popup) return;
    try {
      popup.close();
    } catch {
      // ignore
    }
  };

  let authData: { url?: string | null } | null = null;
  try {
    // Clear any prior local account session AFTER opening the popup synchronously
    // and BEFORE signInWithOAuth creates the new PKCE verifier.
    await prepareCleanLocalSessionForNewAuth(supabase);
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo,
        skipBrowserRedirect: inIframe,
        queryParams: {
          prompt: 'select_account',
        },
      },
    });

    if (error) {
      closePopupSafely();
      storePendingOAuthImportPreferences(undefined);
      throw new Error(mapSupabaseAuthErrorMessage(error.message));
    }
    authData = data;
  } catch (err) {
    closePopupSafely();
    storePendingOAuthImportPreferences(undefined);
    throw err;
  }

  if (!inIframe) {
    return { mode: 'redirect' };
  }

  const authUrl = typeof authData?.url === 'string' ? authData.url.trim() : '';
  if (!authUrl || !/^https:\/\//i.test(authUrl)) {
    closePopupSafely();
    storePendingOAuthImportPreferences(undefined);
    throw new Error(
      'Não foi possível iniciar a URL de autenticação do Google no Supabase.',
    );
  }

  // Redirect the synchronously-opened popup to the Supabase/Google PKCE authorization URL
  try {
    if (popup && popup.location && typeof popup.location.replace === 'function') {
      popup.location.replace(authUrl);
    } else if (popup && popup.location) {
      popup.location.href = authUrl;
    }
  } catch {
    closePopupSafely();
    storePendingOAuthImportPreferences(undefined);
    throw new Error(
      'Não foi possível redirecionar a janela de login do Google. Tente novamente ou abra o aplicativo em uma nova aba.',
    );
  }

  const navigatedAt = Date.now();
  const activePopup = popup!;

  const callbackResult = await new Promise<{
    code: string;
    flowId: string;
    error: string;
    errorDescription: string;
  }>((resolve, reject) => {
    let settled = false;
    let closeGraceTimer: number | null = null;
    let closedDetectedAt: number | null = null;
    let likelyCoopDetachment = false;

    const isHostWindowFocused = (): boolean => {
      if (typeof document === 'undefined' || typeof document.hasFocus !== 'function') {
        return true;
      }
      try {
        return document.hasFocus();
      } catch {
        return true;
      }
    };

    const cleanup = () => {
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('focus', handleHostFocus);
      window.clearInterval(pollTimer);
      window.clearTimeout(timeoutTimer);
      if (closeGraceTimer !== null) {
        window.clearTimeout(closeGraceTimer);
      }
    };

    const finishResolve = (payload: {
      code: string;
      flowId: string;
      error: string;
      errorDescription: string;
    }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(payload);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const scheduleClosureFailure = () => {
      if (settled || closeGraceTimer !== null) return;
      closeGraceTimer = window.setTimeout(() => {
        if (settled) return;
        if (likelyCoopDetachment) {
          finishReject(
            new Error(
              'A comunicação com a janela de login do Google foi interrompida pelo navegador no modo preview. Abra o BLACK STREAM em uma nova aba para entrar com Google.',
            ),
          );
          return;
        }
        finishReject(new Error('O login com Google foi cancelado.'));
      }, OAUTH_POPUP_CLOSE_GRACE_MS);
    };

    const evaluatePopupClosure = (triggeredByFocus: boolean) => {
      if (settled) return;
      let isClosed = false;
      try {
        isClosed = Boolean(activePopup.closed);
      } catch {
        isClosed = false;
      }
      if (!isClosed) return;

      const now = Date.now();
      if (closedDetectedAt === null) {
        closedDetectedAt = now;
        // Immediate closed=true right after cross-origin navigation (or while popup still has focus)
        // indicates COOP/opener detachment during Google's intermediate pages, NOT user cancellation.
        if (
          now - navigatedAt < OAUTH_COOP_DETACH_THRESHOLD_MS ||
          (!triggeredByFocus && !isHostWindowFocused())
        ) {
          likelyCoopDetachment = true;
        }
      }

      // Avoid false cancellation while the user is still actively interacting with the popup window
      if (!triggeredByFocus && !isHostWindowFocused()) {
        return;
      }

      scheduleClosureFailure();
    };

    const handleHostFocus = () => {
      evaluatePopupClosure(true);
    };

    const handleMessage = (event: MessageEvent) => {
      // Strict same-origin check: accept OAuth callback messages ONLY from our own origin
      if (event.origin !== window.location.origin) return;
      const msg = event.data as {
        type?: unknown;
        code?: unknown;
        flowId?: unknown;
        error?: unknown;
        errorDescription?: unknown;
      } | null;
      if (!msg || msg.type !== OAUTH_CALLBACK_MESSAGE_TYPE) return;

      finishResolve({
        code: typeof msg.code === 'string' ? msg.code.trim() : '',
        flowId: typeof msg.flowId === 'string' ? msg.flowId.trim() : '',
        error: typeof msg.error === 'string' ? msg.error.trim() : '',
        errorDescription:
          typeof msg.errorDescription === 'string'
            ? msg.errorDescription.trim()
            : '',
      });
    };

    window.addEventListener('message', handleMessage);
    window.addEventListener('focus', handleHostFocus);

    const pollTimer = window.setInterval(() => {
      evaluatePopupClosure(false);
    }, 400);

    const timeoutTimer = window.setTimeout(() => {
      closePopupSafely();
      finishReject(
        new Error('Tempo limite excedido ao aguardar o login com Google.'),
      );
    }, OAUTH_POPUP_TIMEOUT_MS);
  });

  if (callbackResult.error) {
    storePendingOAuthImportPreferences(undefined);
    throw new Error(
      mapSupabaseAuthErrorMessage(
        callbackResult.errorDescription || callbackResult.error,
      ),
    );
  }

  if (!callbackResult.code) {
    storePendingOAuthImportPreferences(undefined);
    throw new Error(
      'Código de autenticação OAuth ausente no retorno do Google.',
    );
  }

  oauthFinalizationInFlightCount += 1;
  try {
    await exchangeOAuthCodeSafely(
      supabase,
      callbackResult.code,
      callbackResult.flowId,
    );

    const user = await finalizeOAuthUserWithOptionalImport(supabase);
    if (!user) {
      throw new Error('Sessão não iniciada após o login com Google.');
    }
    return { mode: 'popup', user };
  } catch (err) {
    storePendingOAuthImportPreferences(undefined);
    throw err;
  } finally {
    oauthFinalizationInFlightCount = Math.max(0, oauthFinalizationInFlightCount - 1);
  }
}

export async function supabaseCompleteOAuthCallbackFromUrl(): Promise<{
  handled: boolean;
  user: PublicUser | null;
  error: string | null;
}> {
  if (typeof window === 'undefined') {
    return { handled: false, user: null, error: null };
  }

  const supabase = getSupabaseClient();
  if (!supabase) {
    return { handled: false, user: null, error: null };
  }

  let currentUrl: URL;
  try {
    currentUrl = new URL(window.location.href);
  } catch {
    return { handled: false, user: null, error: null };
  }

  const hashParams = new URLSearchParams(
    currentUrl.hash ? currentUrl.hash.replace(/^#/, '') : '',
  );
  let code = (currentUrl.searchParams.get('code') || '').trim();
  let flowId = (currentUrl.searchParams.get('sb_flow_id') || '').trim();
  let oauthError = (
    currentUrl.searchParams.get('error') ||
    hashParams.get('error') ||
    ''
  ).trim();
  let oauthErrorDesc = (
    currentUrl.searchParams.get('error_description') ||
    hashParams.get('error_description') ||
    ''
  ).trim();
  const isRecoveryHash =
    hashParams.get('type') === 'recovery' ||
    currentUrl.searchParams.get('recovery') === '1';

  // On Electron Desktop cold-start deep links, pull any buffered OAuth callback payload.
  if (
    !code &&
    !oauthError &&
    !isRecoveryHash &&
    window.blackStreamDesktop?.consumePendingDesktopOAuthCallback
  ) {
    try {
      const pending =
        await window.blackStreamDesktop.consumePendingDesktopOAuthCallback();
      if (pending && (pending.code || pending.error)) {
        code = typeof pending.code === 'string' ? pending.code.trim() : '';
        flowId = typeof pending.flowId === 'string' ? pending.flowId.trim() : '';
        oauthError = typeof pending.error === 'string' ? pending.error.trim() : '';
        oauthErrorDesc =
          typeof pending.errorDescription === 'string'
            ? pending.errorDescription.trim()
            : '';
      }
    } catch {
      // ignore bridge error
    }
  }

  if (isRecoveryHash || (!code && !oauthError)) {
    return { handled: false, user: null, error: null };
  }

  const cleanOAuthParamsFromUrl = () => {
    try {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('code');
      cleanUrl.searchParams.delete('sb_flow_id');
      cleanUrl.searchParams.delete('state');
      cleanUrl.searchParams.delete('error');
      cleanUrl.searchParams.delete('error_code');
      cleanUrl.searchParams.delete('error_description');
      if (hashParams.has('error') || hashParams.has('error_description')) {
        cleanUrl.hash = '';
      }
      if (
        cleanUrl.pathname === '/auth/callback' ||
        cleanUrl.pathname === '/auth/callback/'
      ) {
        cleanUrl.pathname = '/';
      }
      window.history.replaceState({}, '', cleanUrl.toString());
    } catch {
      // ignore history error
    }
  };

  if (oauthError) {
    cleanOAuthParamsFromUrl();
    storePendingOAuthImportPreferences(undefined);
    return {
      handled: true,
      user: null,
      error: mapSupabaseAuthErrorMessage(oauthErrorDesc || oauthError),
    };
  }

  oauthFinalizationInFlightCount += 1;
  try {
    // Always exchange a fresh callback PKCE code even if an older session was still
    // present in storage (prevents account-switching from staying stuck on an ADM session).
    if (code) {
      await exchangeOAuthCodeSafely(supabase, code, flowId);
    }

    const user = await finalizeOAuthUserWithOptionalImport(supabase);
    return { handled: true, user, error: null };
  } catch (err) {
    storePendingOAuthImportPreferences(undefined);
    return {
      handled: true,
      user: null,
      error:
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir o login com Google.',
    };
  } finally {
    oauthFinalizationInFlightCount = Math.max(0, oauthFinalizationInFlightCount - 1);
    cleanOAuthParamsFromUrl();
  }
}

export async function supabaseFetchCurrentUser(): Promise<PublicUser | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;

  const session = await ensureFreshSupabaseSession(supabase);
  if (!session?.user) return null;

  const { profile, customizations } = await ensureUserProfileAndCustomizations(
    supabase,
    session.user,
  );

  // Non-destructive linking for future Google OAuth logins matching an unmigrated legacy account
  const hasVerifiedEmail = Boolean(
    (session.user as { email_confirmed_at?: string | null }).email_confirmed_at ||
      (session.user as { app_metadata?: { provider?: string } }).app_metadata
        ?.provider === 'google',
  );
  if (
    hasVerifiedEmail &&
    session.access_token &&
    !profile.legacy_user_id &&
    !isNonEmptyObject(customizations.preferences) &&
    !isNonEmptyObject(customizations.profile_customization)
  ) {
    const legacy = await fetchVerifiedOAuthLegacyMigrationPayload(
      session.access_token,
    );
    if (legacy) {
      return applyLegacyDataToSupabaseAccount(
        supabase,
        session.user.id,
        legacy,
        profile,
        customizations,
      );
    }
  }

  // Refresh last_seen_at on active app startup/session restore so friends see
  // an up-to-date online presence without overwriting the user's chosen status.
  const startupIso = new Date().toISOString();
  let effectiveProfile = profile;
  try {
    const { error: touchErr } = await supabase
      .from('profiles')
      .update({ last_seen_at: startupIso })
      .eq('id', session.user.id);
    if (!touchErr) {
      effectiveProfile = { ...profile, last_seen_at: startupIso };
    }
  } catch {
    // Non-fatal: periodic heartbeat will refresh presence on next cycle.
  }

  return buildPublicUser(effectiveProfile, customizations);
}

export async function supabaseRegisterAccount(
  input: RegisterRequest,
): Promise<PublicUser> {
  const supabase = requireClient();
  await prepareCleanLocalSessionForNewAuth(supabase);
  const persist =
    typeof input.keepSignedIn === 'boolean'
      ? input.keepSignedIn
      : isSupabaseKeepSignedIn();
  setSupabaseSessionPersistence(persist);

  const cleanEmail = input.email.trim().toLowerCase();
  const cleanName = input.name.trim().slice(0, 40) || 'Usuário';
  const cleanUsername = (input.username?.trim() || cleanEmail.split('@')[0] || 'streamer')
    .toLowerCase()
    .replace(/[^a-z0-9_.]/g, '_')
    .slice(0, 20);

  const { data, error } = await supabase.auth.signUp({
    email: cleanEmail,
    password: input.password,
    options: {
      data: {
        name: cleanName,
        username: cleanUsername,
      },
    },
  });

  if (error) {
    throw new Error(mapSupabaseAuthErrorMessage(error.message));
  }
  if (!data.user) {
    throw new Error('Não foi possível criar sua conta no Supabase.');
  }
  if (!data.session) {
    throw new Error(
      'Conta criada! Verifique sua caixa de entrada para confirmar o e-mail e fazer login.',
    );
  }

  const { profile, customizations } = await ensureUserProfileAndCustomizations(
    supabase,
    data.user,
  );

  // Only apply importPreferences on brand-new signup if explicitly requested
  if (input.importPreferences && !isNonEmptyObject(customizations.preferences)) {
    const mergedPrefs = migrateUserPreferences(
      input.importPreferences,
      DEFAULT_USER_PREFERENCES,
    );
    const { data: savedCustom } = await supabase
      .from('user_customizations')
      .update({
        preferences: mergedPrefs,
      })
      .eq('user_id', data.user.id)
      .select('*')
      .single();
    return buildPublicUser(
      profile,
      (savedCustom as CustomizationsRow | null) ?? customizations,
    );
  }

  return buildPublicUser(profile, customizations);
}

export async function supabaseLoginAccount(
  input: LoginRequest,
): Promise<PublicUser> {
  const supabase = requireClient();
  await prepareCleanLocalSessionForNewAuth(supabase);
  const persist =
    typeof input.keepSignedIn === 'boolean'
      ? input.keepSignedIn
      : isSupabaseKeepSignedIn();
  setSupabaseSessionPersistence(persist);

  const cleanEmail = input.email.trim().toLowerCase();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: cleanEmail,
    password: input.password,
  });

  if (error) {
    const msg = error.message.toLowerCase();
    if (msg.includes('invalid login credentials')) {
      const migrated = await tryLegacyMigrationLogin(
        supabase,
        cleanEmail,
        input.password,
      );
      if (migrated) return migrated;
    }
    throw new Error(mapSupabaseAuthErrorMessage(error.message));
  }

  if (!data.user || !data.session) {
    throw new Error('Sessão não iniciada após o login.');
  }

  const { profile, customizations } = await ensureUserProfileAndCustomizations(
    supabase,
    data.user,
  );

  // Complete legacy migration if user previously confirmed email after deferred migration
  if (
    !profile.legacy_user_id &&
    !isNonEmptyObject(customizations.preferences) &&
    !isNonEmptyObject(customizations.profile_customization)
  ) {
    try {
      const legacy = await fetchLegacyMigrationPayload(cleanEmail, input.password);
      if (legacy) {
        return await applyLegacyDataToSupabaseAccount(
          supabase,
          data.user.id,
          legacy,
          profile,
          customizations,
        );
      }
    } catch {
      // Proceed with standard login if legacy endpoint is unavailable
    }
  }

  // Update last_seen_at non-destructively
  await supabase
    .from('profiles')
    .update({ last_seen_at: new Date().toISOString() })
    .eq('id', data.user.id);

  // Non-destructive guard: only import guest preferences if user explicitly asked AND row has empty preferences
  if (input.importPreferences && !isNonEmptyObject(customizations.preferences)) {
    const mergedPrefs = migrateUserPreferences(
      input.importPreferences,
      DEFAULT_USER_PREFERENCES,
    );
    const { data: updatedCustom } = await supabase
      .from('user_customizations')
      .update({ preferences: mergedPrefs })
      .eq('user_id', data.user.id)
      .select('*')
      .single();
    return buildPublicUser(
      profile,
      (updatedCustom as CustomizationsRow | null) ?? customizations,
    );
  }

  return buildPublicUser(profile, customizations);
}

/**
 * Marks the authenticated user's presence as expired (`last_seen_at` past the
 * expiration window) right before signing out so friends immediately observe
 * `'offline'` via `public_profiles` realtime without clobbering the user's
 * saved `presence_status` preference for their next login.
 */
export async function supabaseMarkPresenceOffline(): Promise<boolean> {
  const supabase = getSupabaseClient();
  if (!supabase) return false;
  try {
    const me = await getAuthenticatedSupabaseUser(supabase);
    if (!me) return false;
    const expiredIso = new Date(
      Date.now() - PRESENCE_EXPIRATION_MS - 60_000,
    ).toISOString();
    const { error } = await supabase
      .from('profiles')
      .update({ last_seen_at: expiredIso })
      .eq('id', me.id);
    return !error;
  } catch {
    return false;
  }
}

export async function supabaseLogoutAccount(): Promise<void> {
  clearSignedUrlCache();
  const supabase = getSupabaseClient();
  if (supabase) {
    // Mark offline while still authenticated so friends receive immediate offline sync.
    await supabaseMarkPresenceOffline();
    let globalSucceeded = false;
    try {
      const { error } = await supabase.auth.signOut({ scope: 'global' });
      globalSucceeded = !error;
    } catch {
      globalSucceeded = false;
    }
    if (!globalSucceeded) {
      try {
        await supabase.auth.signOut({ scope: 'local' });
      } catch {
        // Ignore local signOut error; always clear storage tokens below
      }
    }
  }
  clearLocalSupabaseAuthTokens({ includePkceVerifiers: true });
}

export async function supabaseRequestPasswordReset(
  email: string,
): Promise<void> {
  const supabase = requireClient();
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('Informe um e-mail válido para recuperar a senha.');
  }
  const redirectTo =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?recovery=1`
      : undefined;

  const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
    redirectTo,
  });
  if (error) {
    throw new Error(mapSupabaseAuthErrorMessage(error.message));
  }
}

export async function supabaseUpdatePassword(
  newPassword: string,
): Promise<void> {
  const supabase = requireClient();
  if (!newPassword || newPassword.length < 6) {
    throw new Error('A nova senha deve ter pelo menos 6 caracteres.');
  }
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) {
    throw new Error(mapSupabaseAuthErrorMessage(error.message));
  }
}

export function subscribeSupabaseAuthEvents(handlers: {
  onPasswordRecovery?: () => void;
  onSignedIn?: () => void;
  onSignedOut?: () => void;
  onTokenRefreshed?: () => void;
}): () => void {
  const supabase = getSupabaseClient();
  if (!supabase) return () => {};
  const { data } = supabase.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') {
      handlers.onPasswordRecovery?.();
    } else if (event === 'SIGNED_IN') {
      // Suppress concurrent SIGNED_IN hydration while active OAuth finalization (and optional pref import) is running
      if (oauthFinalizationInFlightCount > 0) return;
      handlers.onSignedIn?.();
    } else if (event === 'SIGNED_OUT') {
      handlers.onSignedOut?.();
    } else if (event === 'TOKEN_REFRESHED') {
      handlers.onTokenRefreshed?.();
    }
  });
  return () => {
    data.subscription.unsubscribe();
  };
}

export async function supabaseSavePreferences(
  prefs: Partial<UserPreferences>,
): Promise<PublicUser> {
  const supabase = requireClient();
  const user = await getAuthenticatedSupabaseUser(supabase);
  if (!user) {
    const wantsAnime = payloadUsesAnimeCategoryTheme(prefs);
    throw new Error(
      wantsAnime
        ? 'Entre ou crie uma conta para aplicar e salvar personalizações de Anime.'
        : 'Sessão não autenticada.',
    );
  }

  const { profile, customizations } = await ensureUserProfileAndCustomizations(
    supabase,
    user,
  );
  const currentPrefs = isNonEmptyObject(customizations.preferences)
    ? migrateUserPreferences(customizations.preferences, DEFAULT_USER_PREFERENCES)
    : { ...DEFAULT_USER_PREFERENCES };

  const mergedPrefs = migrateUserPreferences(
    { ...currentPrefs, ...prefs, updatedAt: Date.now() },
    currentPrefs,
  );

  const { data: savedCustom, error } = await supabase
    .from('user_customizations')
    .upsert(
      {
        user_id: user.id,
        schema_version: 2,
        preferences: mergedPrefs,
      },
      { onConflict: 'user_id' },
    )
    .select('*')
    .single();

  if (error) throw new Error(error.message);
  return buildPublicUser(profile, savedCustom as CustomizationsRow);
}

export async function supabaseSavePlayerSettings(
  playerSettings: Partial<PlayerSettingsConfig>,
): Promise<PublicUser> {
  const supabase = requireClient();
  const user = await getAuthenticatedSupabaseUser(supabase);
  if (!user) throw new Error('Sessão não autenticada.');

  const { profile, customizations } = await ensureUserProfileAndCustomizations(
    supabase,
    user,
  );
  const currentPlayer = isNonEmptyObject(customizations.player_settings)
    ? sanitizePlayerSettingsPayload(customizations.player_settings)
    : sanitizePlayerSettingsPayload(undefined);

  const mergedPlayer = sanitizePlayerSettingsPayload(
    { ...currentPlayer, ...playerSettings, updatedAt: Date.now() },
    currentPlayer,
  );

  const { data: savedCustom, error } = await supabase
    .from('user_customizations')
    .upsert(
      {
        user_id: user.id,
        schema_version: 2,
        player_settings: mergedPlayer,
      },
      { onConflict: 'user_id' },
    )
    .select('*')
    .single();

  if (error) throw new Error(error.message);
  return buildPublicUser(profile, savedCustom as CustomizationsRow);
}

export async function supabaseUpdateProfile(
  input: UpdateProfileRequest,
): Promise<PublicUser> {
  const supabase = requireClient();
  const user = await getAuthenticatedSupabaseUser(supabase);
  if (!user) throw new Error('Sessão não autenticada.');

  const { profile, customizations } = await ensureUserProfileAndCustomizations(
    supabase,
    user,
  );

  const profilePatch: Record<string, unknown> = {
    last_seen_at: new Date().toISOString(),
  };
  if (typeof input.name === 'string') {
    const trimmed = input.name.trim().slice(0, 40);
    if (trimmed.length < 2) {
      throw new Error('O nome deve ter pelo menos 2 caracteres.');
    }
    profilePatch.name = trimmed;
  }
  if (typeof input.username === 'string') {
    const clean = input.username
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.]/g, '');
    if (clean.length < 3 || clean.length > 20) {
      throw new Error('Nome de usuário inválido (3-20 caracteres: a-z, 0-9, _ ou .).');
    }
    profilePatch.username = clean;
  }
  if (typeof input.bio === 'string') {
    profilePatch.bio = input.bio.trim().slice(0, 240);
  }
  if (input.presenceStatus) {
    profilePatch.presence_status = normalizePresence(input.presenceStatus);
  }
  if (input.privacy) {
    const currentPrivacy = sanitizeProfilePrivacy(
      profile.privacy,
      DEFAULT_PROFILE_PRIVACY,
    );
    profilePatch.privacy = sanitizeProfilePrivacy(
      { ...currentPrivacy, ...input.privacy },
      currentPrivacy,
    );
  }

  let nextProfile = profile;
  if (Object.keys(profilePatch).length > 0) {
    const { data: updatedProfile, error: profErr } = await supabase
      .from('profiles')
      .update(profilePatch)
      .eq('id', user.id)
      .select('*')
      .single();
    if (profErr) {
      if (profErr.message.toLowerCase().includes('username')) {
        throw new Error('Este nome de usuário já está em uso.');
      }
      throw new Error(profErr.message);
    }
    nextProfile = updatedProfile as ProfileRow;
  }

  let nextCustom = customizations;
  const customPatch: Record<string, unknown> = {};

  if (input.profileCustomization) {
    const current = isNonEmptyObject(customizations.profile_customization)
      ? migrateProfileCustomization(
          customizations.profile_customization,
          DEFAULT_PROFILE_CUSTOMIZATION,
        )
      : { ...DEFAULT_PROFILE_CUSTOMIZATION };
    customPatch.profile_customization = migrateProfileCustomization(
      { ...current, ...input.profileCustomization },
      current,
    );
  }

  if (input.chatCustomization) {
    const current = isNonEmptyObject(customizations.chat_customization)
      ? migrateChatCustomization(
          customizations.chat_customization,
          DEFAULT_CHAT_CUSTOMIZATION,
        )
      : { ...DEFAULT_CHAT_CUSTOMIZATION };
    customPatch.chat_customization = migrateChatCustomization(
      { ...current, ...input.chatCustomization },
      current,
    );
  }

  if (Object.keys(customPatch).length > 0) {
    const { data: updatedCustom, error: customErr } = await supabase
      .from('user_customizations')
      .upsert(
        {
          user_id: user.id,
          schema_version: 2,
          ...customPatch,
        },
        { onConflict: 'user_id' },
      )
      .select('*')
      .single();
    if (customErr) throw new Error(customErr.message);
    nextCustom = updatedCustom as CustomizationsRow;
  }

  return buildPublicUser(nextProfile, nextCustom);
}

export async function supabaseSaveProfileBannerPreset(
  presetId: string,
): Promise<PublicUser> {
  const supabase = requireClient();
  const user = await getAuthenticatedSupabaseUser(supabase);
  if (!user) throw new Error('Sessão não autenticada.');

  const { profile, customizations } = await ensureUserProfileAndCustomizations(
    supabase,
    user,
  );
  const safeBanner = sanitizeMediaUrl(`preset:${presetId}`, {
    allowPreset: true,
  });
  if (!safeBanner) throw new Error('Banner predefinido inválido.');

  if (profile.banner_url && isSupabaseMediaRef(profile.banner_url)) {
    void deleteSupabaseMediaRef(user.id, profile.banner_url).catch(() => null);
  }

  const { data: updatedProfile, error } = await supabase
    .from('profiles')
    .update({ banner_url: safeBanner })
    .eq('id', user.id)
    .select('*')
    .single();
  if (error) throw new Error(error.message);

  return buildPublicUser(updatedProfile as ProfileRow, customizations);
}

export async function supabaseSaveUploadedMediaRef(params: {
  kind: 'avatar' | 'banner' | 'background' | 'chatbg';
  ref: string;
}): Promise<PublicUser> {
  const supabase = requireClient();
  const user = await getAuthenticatedSupabaseUser(supabase);
  if (!user) throw new Error('Sessão não autenticada.');

  const { profile, customizations } = await ensureUserProfileAndCustomizations(
    supabase,
    user,
  );

  if (params.kind === 'avatar' || params.kind === 'banner') {
    const col = params.kind === 'avatar' ? 'avatar_url' : 'banner_url';
    const { data: updatedProfile, error } = await supabase
      .from('profiles')
      .update({ [col]: params.ref })
      .eq('id', user.id)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    return buildPublicUser(updatedProfile as ProfileRow, customizations);
  }

  if (params.kind === 'background') {
    return supabaseSavePreferences({
      backgroundPreset: 'image',
      backgroundImageDataUrl: params.ref,
    });
  }

  return buildPublicUser(profile, customizations);
}

export async function supabaseDeleteProfileMedia(
  kind: 'avatar' | 'banner',
): Promise<PublicUser> {
  const supabase = requireClient();
  const user = await getAuthenticatedSupabaseUser(supabase);
  if (!user) throw new Error('Sessão não autenticada.');

  const { profile, customizations } = await ensureUserProfileAndCustomizations(
    supabase,
    user,
  );
  const currentRef = kind === 'avatar' ? profile.avatar_url : profile.banner_url;
  if (currentRef && isSupabaseMediaRef(currentRef)) {
    void deleteSupabaseMediaRef(user.id, currentRef).catch(() => null);
  }

  const nextVal = kind === 'avatar' ? null : 'preset:gamer-red-black';
  const col = kind === 'avatar' ? 'avatar_url' : 'banner_url';
  const { data: updatedProfile, error } = await supabase
    .from('profiles')
    .update({ [col]: nextVal })
    .eq('id', user.id)
    .select('*')
    .single();
  if (error) throw new Error(error.message);

  return buildPublicUser(updatedProfile as ProfileRow, customizations);
}

export async function supabaseUpdatePresence(
  status: PresenceStatus,
): Promise<{ presenceStatus: PresenceStatus; effectivePresence: VisiblePresenceStatus }> {
  const supabase = requireClient();
  const user = await getAuthenticatedSupabaseUser(supabase);
  if (!user) throw new Error('Sessão não autenticada.');

  const normalized = normalizePresence(status);
  const { data: updated, error } = await supabase
    .from('profiles')
    .update({
      presence_status: normalized,
      last_seen_at: new Date().toISOString(),
    })
    .eq('id', user.id)
    .select('presence_status, privacy')
    .single();
  if (error) {
    if (
      normalized === 'away' &&
      (error.code === '23514' ||
        /presence_status_check/i.test(error.message || ''))
    ) {
      throw new Error(
        'O status "Ausente" requer aplicar a migration 004_presence_away_and_feedback.sql no Supabase.',
      );
    }
    throw new Error(error.message);
  }

  const row = updated as { presence_status?: string; privacy?: unknown } | null;
  const privacy = sanitizeProfilePrivacy(row?.privacy, DEFAULT_PROFILE_PRIVACY);
  return {
    presenceStatus: normalized,
    effectivePresence: resolveEffectivePresenceFromRow(
      normalized,
      privacy,
      Date.now(),
    ),
  };
}

/**
 * Lightweight presence heartbeat for Supabase mode.
 * Only touches `profiles.last_seen_at` for the authenticated user without
 * overwriting their selected `presence_status`. Never throws on transient
 * failures so a single hiccup never marks an active user offline.
 */
export async function supabaseSendPresenceHeartbeat(): Promise<boolean> {
  const supabase = getSupabaseClient();
  if (!supabase) return false;
  try {
    const me = await getAuthenticatedSupabaseUser(supabase);
    if (!me) return false;
    const { error } = await supabase
      .from('profiles')
      .update({ last_seen_at: new Date().toISOString() })
      .eq('id', me.id);
    return !error;
  } catch {
    return false;
  }
}

function buildFriendSummary(
  row: PublicProfileRow,
  options: {
    isFriend: boolean;
    requestDirection?: 'incoming' | 'outgoing' | null;
    requestId?: string | null;
    lastMessageAt?: number | null;
    lastMessagePreview?: string | null;
  },
): FriendSummary {
  const privacy = sanitizeProfilePrivacy(row.privacy, DEFAULT_PROFILE_PRIVACY);
  const canViewProfile =
    privacy.profileVisibility === 'everyone' ||
    (privacy.profileVisibility === 'friends' && options.isFriend);
  const canMessage =
    privacy.allowDirectMessages === 'everyone' ||
    (privacy.allowDirectMessages === 'friends' && options.isFriend);

  const presenceStatus = normalizePresence(row.presence_status);
  const lastSeenMs = parsePresenceTimestampMs(row.last_seen_at);
  const effectivePresence = resolveEffectivePresenceFromRow(
    presenceStatus,
    privacy,
    lastSeenMs,
  );

  const rawProfileCustom = row.profile_customization;
  const profileCustomization =
    canViewProfile && isNonEmptyObject(rawProfileCustom)
      ? migrateProfileCustomization(
          rawProfileCustom,
          DEFAULT_PROFILE_CUSTOMIZATION,
        )
      : { ...DEFAULT_PROFILE_CUSTOMIZATION };

  return {
    id: row.id,
    name: row.name,
    username: row.username,
    bio: canViewProfile ? row.bio || '' : '',
    avatarUrl: sanitizeMediaUrl(row.avatar_url, {
      allowPreset: false,
      allowOAuthAvatar: true,
    }),
    bannerUrl: canViewProfile
      ? sanitizeMediaUrl(row.banner_url, { allowPreset: true })
      : null,
    profileCustomization,
    isOnline: isPresenceOnline(effectivePresence),
    presenceStatus: effectivePresence,
    lastSeenAt: lastSeenMs,
    isFriend: options.isFriend,
    requestDirection: options.requestDirection ?? null,
    requestId: options.requestId ?? null,
    canViewProfile,
    canMessage,
    lastMessageAt: options.lastMessageAt ?? null,
    lastMessagePreview: options.lastMessagePreview ?? null,
  };
}

async function fetchPublicProfileRowsByIds(
  supabase: SupabaseClient,
  ids: string[],
): Promise<PublicProfileRow[]> {
  if (ids.length === 0) return [];
  if (typeof supabase.rpc === 'function') {
    const { data: rpcData, error: rpcErr } = await supabase.rpc(
      'get_public_profiles_by_ids',
      { target_ids: ids },
    );
    if (!rpcErr && Array.isArray(rpcData)) {
      return rpcData as PublicProfileRow[];
    }
  }
  const { data: publicRows } = await supabase
    .from('public_profiles')
    .select(
      'id, name, username, bio, avatar_url, banner_url, presence_status, privacy, profile_customization, last_seen_at',
    )
    .in('id', ids);
  return (publicRows ?? []) as PublicProfileRow[];
}

export async function supabaseFetchFriendsSnapshot(): Promise<FriendsSnapshot> {
  const supabase = requireClient();
  const me = await getAuthenticatedSupabaseUser(supabase);
  if (!me) throw new Error('Sessão não autenticada.');

  const [friendshipsRes, requestsRes, messagesRes] = await Promise.all([
    supabase
      .from('friendships')
      .select('user_a, user_b, created_at')
      .or(`user_a.eq.${me.id},user_b.eq.${me.id}`),
    supabase
      .from('friend_requests')
      .select('id, from_user_id, to_user_id, created_at')
      .or(`from_user_id.eq.${me.id},to_user_id.eq.${me.id}`)
      .order('created_at', { ascending: false }),
    supabase
      .from('direct_messages')
      .select('id, from_user_id, to_user_id, text, created_at')
      .or(`from_user_id.eq.${me.id},to_user_id.eq.${me.id}`)
      .order('created_at', { ascending: false })
      .limit(250),
  ]);

  if (friendshipsRes.error) throw new Error(friendshipsRes.error.message);
  if (requestsRes.error) throw new Error(requestsRes.error.message);

  const friendIds = new Set<string>();
  for (const row of (friendshipsRes.data ?? []) as Array<{
    user_a: string;
    user_b: string;
  }>) {
    const peerId = row.user_a === me.id ? row.user_b : row.user_a;
    if (peerId && peerId !== me.id) {
      friendIds.add(peerId);
    }
  }

  // Strictly separate pending requests from already-accepted friendships.
  const reqRows = ((requestsRes.data ?? []) as Array<{
    id: string;
    from_user_id: string;
    to_user_id: string;
    created_at: string;
  }>).filter((r) => {
    const peerId = r.from_user_id === me.id ? r.to_user_id : r.from_user_id;
    return Boolean(peerId && peerId !== me.id && !friendIds.has(peerId));
  });

  const relatedIds = new Set<string>(friendIds);
  for (const r of reqRows) {
    relatedIds.add(r.from_user_id === me.id ? r.to_user_id : r.from_user_id);
  }

  const profileMap = new Map<string, PublicProfileRow>();
  if (relatedIds.size > 0) {
    const publicRows = await fetchPublicProfileRowsByIds(
      supabase,
      Array.from(relatedIds),
    );
    for (const p of publicRows) {
      profileMap.set(p.id, p);
    }
  }

  const lastMessageByPeer = new Map<string, { at: number; preview: string }>();
  for (const m of (messagesRes.data ?? []) as DirectMessageRow[]) {
    const peerId = m.from_user_id === me.id ? m.to_user_id : m.from_user_id;
    if (!lastMessageByPeer.has(peerId)) {
      lastMessageByPeer.set(peerId, {
        at: Date.parse(m.created_at) || Date.now(),
        preview: m.text.slice(0, 80),
      });
    }
  }

  const friends: FriendSummary[] = [];
  for (const fid of friendIds) {
    const prof = profileMap.get(fid);
    if (!prof) continue;
    const last = lastMessageByPeer.get(fid);
    friends.push(
      buildFriendSummary(prof, {
        isFriend: true,
        lastMessageAt: last?.at ?? null,
        lastMessagePreview: last?.preview ?? null,
      }),
    );
  }

  friends.sort((a, b) => {
    const onlineDiff = Number(b.isOnline) - Number(a.isOnline);
    if (onlineDiff !== 0) return onlineDiff;
    return (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0);
  });

  const incomingRequests: FriendRequestRecord[] = [];
  const outgoingRequests: FriendRequestRecord[] = [];

  for (const req of reqRows) {
    const isIncoming = req.to_user_id === me.id;
    const peerId = isIncoming ? req.from_user_id : req.to_user_id;
    const prof = profileMap.get(peerId);
    if (!prof) continue;
    const record: FriendRequestRecord = {
      id: req.id,
      fromUserId: req.from_user_id,
      toUserId: req.to_user_id,
      createdAt: Date.parse(req.created_at) || Date.now(),
      user: buildFriendSummary(prof, {
        isFriend: false,
        requestDirection: isIncoming ? 'incoming' : 'outgoing',
        requestId: req.id,
      }),
    };
    if (isIncoming) {
      incomingRequests.push(record);
    } else {
      outgoingRequests.push(record);
    }
  }

  return { friends, incomingRequests, outgoingRequests };
}

export async function supabaseSearchUsers(
  query: string,
): Promise<FriendSummary[]> {
  const supabase = requireClient();
  const me = await getAuthenticatedSupabaseUser(supabase);
  if (!me) throw new Error('Sessão não autenticada.');

  const snapshot = await supabaseFetchFriendsSnapshot();
  const friendIds = new Set(snapshot.friends.map((f) => f.id));
  const incomingByUser = new Map(
    snapshot.incomingRequests.map((r) => [r.fromUserId, r.id]),
  );
  const outgoingByUser = new Map(
    snapshot.outgoingRequests.map((r) => [r.toUserId, r.id]),
  );

  const { data, error } = await supabase.rpc('search_public_profiles', {
    search_query: query.trim(),
  });
  if (error) throw new Error(error.message);

  return ((data ?? []) as PublicProfileRow[]).map((row) => {
    const isFriend = friendIds.has(row.id);
    const inReq = isFriend ? undefined : incomingByUser.get(row.id);
    const outReq = isFriend ? undefined : outgoingByUser.get(row.id);
    return buildFriendSummary(row, {
      isFriend,
      requestDirection: inReq ? 'incoming' : outReq ? 'outgoing' : null,
      requestId: inReq ?? outReq ?? null,
    });
  });
}

export async function supabaseSendFriendRequest(
  targetUserId: string,
): Promise<FriendsSnapshot> {
  const supabase = requireClient();
  const me = await getAuthenticatedSupabaseUser(supabase);
  if (!me) throw new Error('Sessão não autenticada.');

  const cleanTargetId = typeof targetUserId === 'string' ? targetUserId.trim() : '';
  if (!cleanTargetId) {
    throw new Error('Usuário inválido.');
  }
  if (cleanTargetId === me.id) {
    throw new Error('Você não pode adicionar a si mesmo.');
  }

  // Prevent duplicate friendships or reverse-duplicate pending requests.
  const [ua, ub] =
    me.id < cleanTargetId ? [me.id, cleanTargetId] : [cleanTargetId, me.id];
  const [existingFriendshipRes, existingReqRes] = await Promise.all([
    supabase
      .from('friendships')
      .select('user_a')
      .eq('user_a', ua)
      .eq('user_b', ub)
      .maybeSingle(),
    supabase
      .from('friend_requests')
      .select('id, from_user_id, to_user_id')
      .or(
        `and(from_user_id.eq.${me.id},to_user_id.eq.${cleanTargetId}),and(from_user_id.eq.${cleanTargetId},to_user_id.eq.${me.id})`,
      ),
  ]);

  if (existingFriendshipRes.data) {
    throw new Error('Vocês já são amigos.');
  }

  const existingReqs = (existingReqRes.data ?? []) as Array<{
    id: string;
    from_user_id: string;
    to_user_id: string;
  }>;
  const reverseIncoming = existingReqs.find(
    (r) => r.from_user_id === cleanTargetId && r.to_user_id === me.id,
  );
  if (reverseIncoming) {
    // Mutual request: accept cleanly instead of creating bidirectional duplicates.
    const { error: acceptErr } = await supabase.rpc('accept_friend_request', {
      req_id: reverseIncoming.id,
    });
    if (acceptErr) {
      throw new Error(
        acceptErr.message || 'Não foi possível aceitar a solicitação existente.',
      );
    }
    return supabaseFetchFriendsSnapshot();
  }

  const alreadySent = existingReqs.find(
    (r) => r.from_user_id === me.id && r.to_user_id === cleanTargetId,
  );
  if (alreadySent) {
    return supabaseFetchFriendsSnapshot();
  }

  const { error } = await supabase.from('friend_requests').insert({
    from_user_id: me.id,
    to_user_id: cleanTargetId,
  });
  if (error) {
    const code = (error as { code?: string }).code ?? '';
    const msg = (error.message || '').toLowerCase();
    if (code === '23505' || msg.includes('duplicate')) {
      return supabaseFetchFriendsSnapshot();
    }
    if (code === '23503' || msg.includes('foreign key')) {
      throw new Error('Usuário não encontrado.');
    }
    if (code === '42501' || msg.includes('row-level security') || msg.includes('policy')) {
      throw new Error('Este usuário desativou novas solicitações de amizade.');
    }
    throw new Error('Não foi possível enviar a solicitação de amizade.');
  }
  return supabaseFetchFriendsSnapshot();
}

export async function supabaseRespondFriendRequest(
  requestId: string,
  action: 'accept' | 'reject' | 'cancel',
): Promise<FriendsSnapshot> {
  const supabase = requireClient();
  const me = await getAuthenticatedSupabaseUser(supabase);
  if (!me) throw new Error('Sessão não autenticada.');

  const cleanRequestId = typeof requestId === 'string' ? requestId.trim() : '';
  if (!cleanRequestId) {
    throw new Error('Solicitação inválida.');
  }

  if (action === 'accept') {
    const { error } = await supabase.rpc('accept_friend_request', {
      req_id: cleanRequestId,
    });
    if (error) {
      const msg = (error.message || '').toLowerCase();
      if (msg.includes('not found') || msg.includes('não encontrada')) {
        throw new Error('Esta solicitação não está mais disponível.');
      }
      throw new Error(error.message);
    }
  } else if (action === 'reject') {
    const { error } = await supabase
      .from('friend_requests')
      .delete()
      .eq('id', cleanRequestId)
      .eq('to_user_id', me.id);
    if (error) throw new Error(error.message);
  } else {
    const { error } = await supabase
      .from('friend_requests')
      .delete()
      .eq('id', cleanRequestId)
      .eq('from_user_id', me.id);
    if (error) throw new Error(error.message);
  }
  return supabaseFetchFriendsSnapshot();
}

export async function supabaseRemoveFriend(
  friendId: string,
): Promise<FriendsSnapshot> {
  const supabase = requireClient();
  const me = await getAuthenticatedSupabaseUser(supabase);
  if (!me) throw new Error('Sessão não autenticada.');

  const cleanFriendId = typeof friendId === 'string' ? friendId.trim() : '';
  if (!cleanFriendId || cleanFriendId === me.id) {
    throw new Error('Amigo inválido.');
  }

  const [ua, ub] =
    me.id < cleanFriendId ? [me.id, cleanFriendId] : [cleanFriendId, me.id];
  const { error } = await supabase
    .from('friendships')
    .delete()
    .eq('user_a', ua)
    .eq('user_b', ub);
  if (error) throw new Error(error.message);

  return supabaseFetchFriendsSnapshot();
}

export async function supabaseFetchPeerSummaryFast(
  targetUserId: string,
): Promise<FriendSummary> {
  const supabase = requireClient();
  const me = await getAuthenticatedSupabaseUser(supabase);
  if (!me) throw new Error('Sessão não autenticada.');

  const [userA, userB] =
    me.id < targetUserId ? [me.id, targetUserId] : [targetUserId, me.id];

  const [publicRows, friendshipRes] = await Promise.all([
    fetchPublicProfileRowsByIds(supabase, [targetUserId]),
    supabase
      .from('friendships')
      .select('user_a')
      .eq('user_a', userA)
      .eq('user_b', userB)
      .maybeSingle(),
  ]);

  const publicRow = publicRows[0];
  if (!publicRow) {
    throw new Error('Perfil indisponível ou privado.');
  }

  return buildFriendSummary(publicRow, {
    isFriend: Boolean(friendshipRes.data),
  });
}

export async function supabaseFetchUserPublicProfile(
  targetUserId: string,
): Promise<FriendSummary> {
  return supabaseFetchPeerSummaryFast(targetUserId);
}

export async function supabaseFetchChatMessages(
  friendId: string,
  limit = 100,
): Promise<DirectMessage[]> {
  const supabase = requireClient();
  const me = await getAuthenticatedSupabaseUser(supabase);
  if (!me) throw new Error('Sessão não autenticada.');

  const { data, error } = await supabase
    .from('direct_messages')
    .select('id, from_user_id, to_user_id, text, created_at')
    .or(
      `and(from_user_id.eq.${me.id},to_user_id.eq.${friendId}),and(from_user_id.eq.${friendId},to_user_id.eq.${me.id})`,
    )
    .order('created_at', { ascending: false })
    .limit(Math.min(200, Math.max(10, limit)));

  if (error) throw new Error(error.message);
  return ((data ?? []) as DirectMessageRow[])
    .map((m) => ({
      id: m.id,
      fromUserId: m.from_user_id,
      toUserId: m.to_user_id,
      text: m.text,
      createdAt: Date.parse(m.created_at) || Date.now(),
    }))
    .reverse();
}

export async function supabaseSendChatMessage(
  friendId: string,
  text: string,
): Promise<DirectMessage> {
  const supabase = requireClient();
  const me = await getAuthenticatedSupabaseUser(supabase);
  if (!me) throw new Error('Sessão não autenticada.');

  const cleanText = text.trim().slice(0, 1000);
  if (!cleanText) {
    throw new Error('Digite uma mensagem antes de enviar.');
  }

  const { data, error } = await supabase
    .from('direct_messages')
    .insert({
      from_user_id: me.id,
      to_user_id: friendId,
      text: cleanText,
    })
    .select('id, from_user_id, to_user_id, text, created_at')
    .single();

  if (error || !data) {
    throw new Error(
      'Não foi possível enviar a mensagem. Verifique as permissões de conversa.',
    );
  }
  const row = data as DirectMessageRow;
  return {
    id: row.id,
    fromUserId: row.from_user_id,
    toUserId: row.to_user_id,
    text: row.text,
    createdAt: Date.parse(row.created_at) || Date.now(),
  };
}

function mapNotificationRow(row: NotificationRow): UserNotification {
  return {
    id: row.id,
    userId: row.user_id,
    type: (row.type as UserNotification['type']) || 'account_notice',
    title: row.title,
    description: row.description,
    read: Boolean(row.read),
    dedupKey: row.dedup_key ?? undefined,
    actionType:
      (row.action_type as UserNotification['actionType']) ?? undefined,
    actionTargetId: row.action_target_id ?? null,
    createdAt: Date.parse(row.created_at) || Date.now(),
  };
}

async function pruneExpiredSupabaseNotifications(
  supabase: SupabaseClient,
  userId: string,
  settings: NotificationSettings,
): Promise<number | null> {
  const maxAgeMs = getNotificationAutoCleanMs(settings.autoCleanInterval);
  if (!maxAgeMs) return null;
  const cutoffMs = Date.now() - maxAgeMs;
  const cutoffIso = new Date(cutoffMs).toISOString();
  try {
    // Strictly deletes ONLY expired rows from user_notifications — never touches direct_messages.
    await supabase
      .from('user_notifications')
      .delete()
      .eq('user_id', userId)
      .lt('created_at', cutoffIso);
  } catch {
    // Non-fatal: still filter locally below so expired notifications do not linger.
  }
  return cutoffMs;
}

export async function supabaseFetchNotifications(): Promise<{
  notifications: UserNotification[];
  unreadCount: number;
  settings: NotificationSettings;
}> {
  const supabase = requireClient();
  const me = await getAuthenticatedSupabaseUser(supabase);
  if (!me) {
    return {
      notifications: [],
      unreadCount: 0,
      settings: {
        enableMessages: true,
        mutedPeerIds: [],
        muteAllUntil: null,
        autoCleanInterval: 'manual',
      },
    };
  }

  const [notifsRes, profileRes] = await Promise.all([
    supabase
      .from('user_notifications')
      .select('*')
      .eq('user_id', me.id)
      .order('created_at', { ascending: false })
      .limit(100),
    supabase
      .from('profiles')
      .select('notification_settings')
      .eq('id', me.id)
      .maybeSingle(),
  ]);

  if (notifsRes.error) throw new Error(notifsRes.error.message);

  const settings = sanitizeNotificationSettingsClient(
    profileRes.data?.notification_settings,
  );
  const cutoffMs = await pruneExpiredSupabaseNotifications(
    supabase,
    me.id,
    settings,
  );

  let notifications = ((notifsRes.data ?? []) as NotificationRow[]).map(
    mapNotificationRow,
  );
  if (cutoffMs !== null) {
    notifications = notifications.filter((n) => n.createdAt >= cutoffMs);
  }
  const unreadCount = notifications.filter((n) => !n.read).length;
  return { notifications, unreadCount, settings };
}

export async function supabaseUpdateNotificationSettings(
  patch: Partial<NotificationSettings>,
): Promise<NotificationSettings> {
  const supabase = requireClient();
  const me = await getAuthenticatedSupabaseUser(supabase);
  if (!me) throw new Error('Sessão não autenticada.');

  const { data: profile } = await supabase
    .from('profiles')
    .select('notification_settings')
    .eq('id', me.id)
    .maybeSingle();

  const current = sanitizeNotificationSettingsClient(
    profile?.notification_settings,
  );
  const next = sanitizeNotificationSettingsClient(
    { ...current, ...patch },
    current,
  );

  const { error } = await supabase
    .from('profiles')
    .update({ notification_settings: next })
    .eq('id', me.id);
  if (error) throw new Error(error.message);

  await pruneExpiredSupabaseNotifications(supabase, me.id, next);
  return next;
}

export async function supabaseMarkNotificationRead(
  notificationId: string,
): Promise<number> {
  const supabase = requireClient();
  const me = await getAuthenticatedSupabaseUser(supabase);
  if (!me) return 0;

  await supabase
    .from('user_notifications')
    .update({ read: true })
    .eq('id', notificationId)
    .eq('user_id', me.id);

  const { count } = await supabase
    .from('user_notifications')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', me.id)
    .eq('read', false);

  return count ?? 0;
}

export async function supabaseMarkAllNotificationsRead(): Promise<number> {
  const supabase = requireClient();
  const me = await getAuthenticatedSupabaseUser(supabase);
  if (!me) return 0;

  await supabase
    .from('user_notifications')
    .update({ read: true })
    .eq('user_id', me.id)
    .eq('read', false);
  return 0;
}

export async function supabaseClearNotifications(): Promise<void> {
  const supabase = requireClient();
  const me = await getAuthenticatedSupabaseUser(supabase);
  if (!me) return;

  await supabase.from('user_notifications').delete().eq('user_id', me.id);
}

export async function supabaseFetchAnnouncements(): Promise<
  OfficialAnnouncement[]
> {
  const supabase = requireClient();
  const { data, error } = await supabase
    .from('official_announcements')
    .select('*')
    .eq('status', 'published')
    .order('published_at', { ascending: false })
    .limit(50);
  if (error) return [];

  return ((data ?? []) as Array<{
    id: string;
    version: string;
    title: string;
    summary: string;
    features: string[];
    improvements: string[];
    fixes: string[];
    status: 'draft' | 'published';
    created_at: string;
    updated_at: string;
    published_at: string | null;
    created_by_user_id: string;
    created_by_name: string;
  }>).map((row) => ({
    id: row.id,
    version: row.version,
    title: row.title,
    summary: row.summary,
    features: Array.isArray(row.features) ? row.features : [],
    improvements: Array.isArray(row.improvements) ? row.improvements : [],
    fixes: Array.isArray(row.fixes) ? row.fixes : [],
    status: row.status,
    createdAt: Date.parse(row.created_at) || Date.now(),
    updatedAt: Date.parse(row.updated_at) || Date.now(),
    publishedAt: row.published_at ? Date.parse(row.published_at) : null,
    createdByUserId: row.created_by_user_id,
    createdByName: row.created_by_name,
  }));
}

export function subscribeSupabaseRealtime(
  userId: string,
  onEvent: (event: RealtimeServerEvent) => void,
): () => void {
  const supabase = getSupabaseClient();
  if (!supabase || !userId || typeof supabase.channel !== 'function') {
    return () => {};
  }

  const emitDirectMessage = (row: DirectMessageRow | undefined) => {
    if (!row) return;
    onEvent({
      type: 'chat:message',
      message: {
        id: row.id,
        fromUserId: row.from_user_id,
        toUserId: row.to_user_id,
        text: row.text,
        createdAt: Date.parse(row.created_at) || Date.now(),
      },
    });
  };

  const channel = supabase
    .channel(`bs-user-${userId}`)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'direct_messages',
        filter: `to_user_id=eq.${userId}`,
      },
      (payload) => {
        emitDirectMessage(payload.new as DirectMessageRow | undefined);
      },
    )
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'direct_messages',
        filter: `from_user_id=eq.${userId}`,
      },
      (payload) => {
        emitDirectMessage(payload.new as DirectMessageRow | undefined);
      },
    )
    .on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'public_profiles',
      },
      (payload) => {
        const row = payload.new as Partial<PublicProfileRow> | undefined;
        if (!row?.id) return;
        const privacy = sanitizeProfilePrivacy(
          row.privacy,
          DEFAULT_PROFILE_PRIVACY,
        );
        const rawStatus = normalizePresence(row.presence_status);
        const lastSeenMs = parsePresenceTimestampMs(row.last_seen_at);
        const effective = resolveEffectivePresenceFromRow(
          rawStatus,
          privacy,
          lastSeenMs,
        );
        onEvent({
          type: 'presence:update',
          userId: row.id,
          presenceStatus: effective,
          isOnline: isPresenceOnline(effective),
          lastSeenAt: lastSeenMs,
        });
      },
    )
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'user_notifications',
        filter: `user_id=eq.${userId}`,
      },
      (payload) => {
        const row = payload.new as NotificationRow | undefined;
        if (!row) return;
        onEvent({
          type: 'notification:new',
          notification: mapNotificationRow(row),
        });
      },
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'friend_requests',
      },
      (payload) => {
        const row = (payload.new || payload.old) as
          | { from_user_id?: string; to_user_id?: string }
          | undefined;
        if (
          row &&
          (row.from_user_id === userId || row.to_user_id === userId)
        ) {
          onEvent({ type: 'friends:update' });
        }
      },
    )
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'friendships',
      },
      (payload) => {
        const row = (payload.new || payload.old) as
          | { user_a?: string; user_b?: string }
          | undefined;
        if (row && (row.user_a === userId || row.user_b === userId)) {
          onEvent({ type: 'friends:update' });
        }
      },
    );

  let hasSubscribedOnce = false;
  channel.subscribe((status) => {
    if (status === 'SUBSCRIBED') {
      if (hasSubscribedOnce) {
        // Resync friends & presence after Realtime reconnection
        onEvent({ type: 'friends:update' });
      }
      hasSubscribedOnce = true;
    }
  });

  return () => {
    void supabase.removeChannel(channel);
  };
}
