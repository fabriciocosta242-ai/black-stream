import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_USER_PREFERENCES,
  migrateUserPreferences,
  sanitizePlayerSettingsPayload,
  sanitizeUserPreferences,
} from '../lib/preferences.ts';
import {
  DEFAULT_CHAT_CUSTOMIZATION,
  DEFAULT_PROFILE_CUSTOMIZATION,
  DEFAULT_PROFILE_PRIVACY,
  migrateChatCustomization,
  migrateProfileCustomization,
  sanitizeBio,
  sanitizeChatCustomization,
  sanitizeMediaUrl,
  sanitizeProfileCustomization,
  sanitizeProfilePrivacy,
  sanitizeUsername,
} from '../lib/profilePresets.ts';
import {
  getNotificationAutoCleanMs,
  type AnnouncementStatus,
  type ChatCustomizationConfig,
  type DirectMessage,
  type FriendRequestRecord,
  type FriendsSnapshot,
  type FriendSummary,
  type NotificationActionType,
  type NotificationAutoCleanInterval,
  type NotificationSettings,
  type NotificationType,
  type OfficialAnnouncement,
  type PlayerSettingsConfig,
  type PresenceStatus,
  type ProfileCustomizationConfig,
  type ProfilePrivacyConfig,
  type PublicSessionInfo,
  type PublicUser,
  type UserNotification,
  type UserPreferences,
  type UserRole,
  type VisiblePresenceStatus,
} from '../shared/types.ts';

interface StoredUserRecord {
  id: string;
  name: string;
  username: string;
  email: string;
  bio: string;
  avatarUrl: string | null;
  bannerUrl: string | null;
  role: UserRole;
  presenceStatus: PresenceStatus;
  notificationSettings: NotificationSettings;
  passwordSalt: string;
  passwordHash: string;
  createdAt: number;
  lastSeenAt: number;
  preferences: UserPreferences;
  profileCustomization: ProfileCustomizationConfig;
  chatCustomization: ChatCustomizationConfig;
  privacy: ProfilePrivacyConfig;
  playerSettings?: PlayerSettingsConfig;
  friends: string[];
}

interface StoredFriendRequest {
  id: string;
  fromUserId: string;
  toUserId: string;
  createdAt: number;
}

interface StoreFileShape {
  version: number;
  users: StoredUserRecord[];
  friendRequests?: StoredFriendRequest[];
}

interface MessagesFileShape {
  version: number;
  messages: DirectMessage[];
}

interface NotificationsFileShape {
  version: number;
  byUser: Record<string, UserNotification[]>;
}

interface AnnouncementsFileShape {
  version: number;
  announcements: OfficialAnnouncement[];
}

interface AdminClaimFileShape {
  version: number;
  claimSalt: string;
  claimHash: string;
  claimedByUserId: string;
  claimedAt: number;
}

interface StoredSessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  persistent: boolean;
  deviceLabel: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
}

interface SessionsFileShape {
  version: number;
  sessions: StoredSessionRecord[];
}

export class AccountConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountConflictError';
  }
}

export class AccountAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountAuthError';
  }
}

export class AccountValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountValidationError';
  }
}

export class AccountPermissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountPermissionError';
  }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|avif);base64,([A-Za-z0-9+/=]+)$/i;
const SAFE_MEDIA_FILENAME_RE = /^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|avif)$/i;
const MAX_MEDIA_BYTES = 22_000_000;
const ONLINE_WINDOW_MS = 120_000;

function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase().slice(0, 120);
}

function normalizeDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\s+/g, ' ').slice(0, 40);
}

function hashPassword(password: string, saltHex: string): Buffer {
  return crypto.scryptSync(password, saltHex, 64);
}

function detectImageExtension(
  buf: Buffer,
  declaredMime: string,
): 'png' | 'jpg' | 'webp' | 'avif' | null {
  if (buf.length < 12) return null;
  // PNG: 89 50 4E 47
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg';
  }
  // WEBP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  // AVIF: ISO BMFF ftyp box with avif/avis/mif1 major brand
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1') {
      return 'avif';
    }
  }
  void declaredMime;
  return null;
}

const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enableMessages: true,
  mutedPeerIds: [],
  muteAllUntil: null,
  autoCleanInterval: 'manual',
};

function sanitizeAutoCleanInterval(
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

function sanitizeNotificationSettings(
  raw: unknown,
  base: NotificationSettings = DEFAULT_NOTIFICATION_SETTINGS,
): NotificationSettings {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const mutedPeerIds = Array.isArray(src.mutedPeerIds)
    ? Array.from(
        new Set(
          src.mutedPeerIds.filter(
            (id): id is string =>
              typeof id === 'string' && /^[a-zA-Z0-9_-]{3,64}$/.test(id),
          ),
        ),
      ).slice(0, 200)
    : base.mutedPeerIds;
  const muteAllUntil =
    src.muteAllUntil === null
      ? null
      : typeof src.muteAllUntil === 'number' &&
          Number.isFinite(src.muteAllUntil) &&
          src.muteAllUntil > 0
        ? Math.round(src.muteAllUntil)
        : base.muteAllUntil;

  return {
    enableMessages:
      typeof src.enableMessages === 'boolean'
        ? src.enableMessages
        : base.enableMessages,
    mutedPeerIds,
    muteAllUntil,
    autoCleanInterval: sanitizeAutoCleanInterval(
      src.autoCleanInterval,
      base.autoCleanInterval ?? 'manual',
    ),
  };
}

function sanitizePresenceStatus(
  raw: unknown,
  fallback: PresenceStatus = 'online',
): PresenceStatus {
  if (raw === 'online' || raw === 'away' || raw === 'busy' || raw === 'invisible') {
    return raw;
  }
  return fallback;
}

function getEnvAdminEmails(): Set<string> {
  const emails = new Set<string>();
  const primary = (process.env.BLACK_STREAM_OWNER_EMAIL || '').trim().toLowerCase();
  if (primary) emails.add(primary);
  const raw = (process.env.BLACK_STREAM_ADMIN_EMAILS || '').trim();
  if (raw) {
    for (const part of raw.split(',')) {
      const clean = part.trim().toLowerCase();
      if (clean) emails.add(clean);
    }
  }
  return emails;
}

function getEnvOwnerUserId(): string | null {
  const raw = (process.env.BLACK_STREAM_OWNER_USER_ID || '').trim();
  return raw || null;
}

const BASELINE_V2_LEGACY_TS = Date.UTC(2026, 0, 1, 12, 0, 0);
const BASELINE_V2_PUBLISHED_TS = Date.UTC(2026, 10, 26, 12, 0, 0);

function createBaselineV2Announcement(): OfficialAnnouncement {
  const baselineTs = BASELINE_V2_PUBLISHED_TS;
  return {
    id: 'ann-bs-2-0',
    version: '2.0',
    title: 'BLACK STREAM 2.0 — Base estável',
    summary:
      'Versão base com transmissões em 2K (1440p), Mini Black, Black Boost adaptativo, atalhos personalizáveis e perfis sociais.',
    features: [
      'Suporte à resolução 2K (2560 × 1440) com codificação adaptativa',
      'Mini Black compacto e sistema completo de atalhos personalizáveis',
      'Perfis personalizados em alta resolução até 4K, amigos e chat privado',
    ],
    improvements: [
      'Black Boost inteligente com proteção automática de áudio',
      'Estabilidade aprimorada contra telas pretas durante a transmissão',
    ],
    fixes: [
      'Correção na lista de seleção de janelas e estabilização do plano de fundo',
    ],
    status: 'published',
    createdAt: baselineTs,
    updatedAt: baselineTs,
    publishedAt: baselineTs,
    createdByUserId: 'system',
    createdByName: 'BLACK STREAM',
  };
}

function summarizeUserAgent(rawUa: string | null | undefined): string {
  if (!rawUa || typeof rawUa !== 'string') return 'Navegador Web';
  const ua = rawUa.slice(0, 300);
  let browser = 'Navegador';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) browser = 'Safari';
  else if (/Electron\//i.test(ua)) browser = 'BLACK STREAM Desktop';

  let os = '';
  if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iOS/i.test(ua)) os = 'iOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return os ? `${browser} · ${os}` : browser;
}

const CURRENT_STORE_FILE_VERSION = 4;
const PERSISTENT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const EPHEMERAL_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_SESSIONS_PER_USER = 25;

export class AccountStore {
  private readonly baseDir: string;
  private readonly storePath: string;
  private readonly messagesPath: string;
  private readonly notificationsPath: string;
  private readonly announcementsPath: string;
  private readonly adminPath: string;
  private readonly sessionsPath: string;
  private readonly mediaDir: string;
  private readonly sessionSecret: Buffer;
  private usersById = new Map<string, StoredUserRecord>();
  private userIdByEmail = new Map<string, string>();
  private userIdByUsername = new Map<string, string>();
  private friendRequests: StoredFriendRequest[] = [];
  private messages: DirectMessage[] = [];
  private notificationsByUser = new Map<string, UserNotification[]>();
  private announcements: OfficialAnnouncement[] = [];
  private adminClaim: AdminClaimFileShape | null = null;
  private sessionsByHash = new Map<string, StoredSessionRecord>();
  private sessionsById = new Map<string, StoredSessionRecord>();
  private activeConnectionIdsByUser = new Map<string, Set<string>>();
  private explicitlyOfflineUsers = new Set<string>();

  constructor(options?: { dataDir?: string; sessionSecret?: string }) {
    const resolvedBase = path.resolve(
      options?.dataDir ||
        process.env.BLACK_STREAM_DATA_DIR ||
        path.join(process.cwd(), '.blackstream-data'),
    );
    this.baseDir = resolvedBase;

    const candidateStore = path.resolve(resolvedBase, 'accounts.json');
    const candidateMsgs = path.resolve(resolvedBase, 'messages.json');
    const candidateNotifs = path.resolve(resolvedBase, 'notifications.json');
    const candidateAnn = path.resolve(resolvedBase, 'announcements.json');
    const candidateAdmin = path.resolve(resolvedBase, 'admin.json');
    const candidateSessions = path.resolve(resolvedBase, 'sessions.json');
    const candidateMedia = path.resolve(resolvedBase, 'media');
    if (
      !candidateStore.startsWith(resolvedBase + path.sep) ||
      !candidateMsgs.startsWith(resolvedBase + path.sep) ||
      !candidateNotifs.startsWith(resolvedBase + path.sep) ||
      !candidateAnn.startsWith(resolvedBase + path.sep) ||
      !candidateAdmin.startsWith(resolvedBase + path.sep) ||
      !candidateSessions.startsWith(resolvedBase + path.sep) ||
      !candidateMedia.startsWith(resolvedBase + path.sep)
    ) {
      throw new Error('Invalid accounts store path.');
    }
    this.storePath = candidateStore;
    this.messagesPath = candidateMsgs;
    this.notificationsPath = candidateNotifs;
    this.announcementsPath = candidateAnn;
    this.adminPath = candidateAdmin;
    this.sessionsPath = candidateSessions;
    this.mediaDir = candidateMedia;

    const envSecret = (
      options?.sessionSecret ||
      process.env.SESSION_SECRET ||
      ''
    ).trim();
    this.sessionSecret = envSecret
      ? crypto.createHash('sha256').update(envSecret).digest()
      : crypto.randomBytes(32);

    this.loadFromDisk();
    this.loadMessagesFromDisk();
    this.loadNotificationsFromDisk();
    this.loadAnnouncementsFromDisk();
    this.loadAdminClaimFromDisk();
    this.loadSessionsFromDisk();
  }

  private allocateUniqueUsername(baseCandidate: string, excludeUserId?: string): string {
    const base = sanitizeUsername(baseCandidate, 'streamer');
    const isTaken = (candidate: string) => {
      const owner = this.userIdByUsername.get(candidate);
      return Boolean(owner && owner !== excludeUserId);
    };

    if (!isTaken(base)) return base;
    for (let i = 1; i < 9999; i += 1) {
      const suffix = `_${i}`;
      const candidate = `${base.slice(0, 24 - suffix.length)}${suffix}`;
      if (!isTaken(candidate)) return candidate;
    }
    return `${base.slice(0, 17)}_${crypto.randomBytes(3).toString('hex')}`;
  }

  private isUserConnected(userId: string): boolean {
    const sockets = this.activeConnectionIdsByUser.get(userId);
    if (sockets && sockets.size > 0) return true;
    if (this.explicitlyOfflineUsers.has(userId)) return false;
    const record = this.usersById.get(userId);
    if (!record) return false;
    return Date.now() - record.lastSeenAt <= ONLINE_WINDOW_MS;
  }

  computeEffectivePresence(
    record: StoredUserRecord,
    viewerId: string,
  ): VisiblePresenceStatus {
    const isSelf = viewerId === record.id;
    if (!isSelf && !record.privacy.showActivityStatus) {
      return 'offline';
    }
    if (record.presenceStatus === 'invisible') {
      return 'offline';
    }
    if (!this.isUserConnected(record.id)) {
      return 'offline';
    }
    if (record.presenceStatus === 'busy') return 'busy';
    if (record.presenceStatus === 'away') return 'away';
    return 'online';
  }

  private toPublicUser(record: StoredUserRecord): PublicUser {
    return {
      id: record.id,
      name: record.name,
      username: record.username,
      email: record.email,
      bio: record.bio,
      avatarUrl: record.avatarUrl,
      bannerUrl: record.bannerUrl,
      role: record.role,
      presenceStatus: record.presenceStatus,
      effectivePresence: this.computeEffectivePresence(record, record.id),
      notificationSettings: record.notificationSettings,
      createdAt: record.createdAt,
      preferences: record.preferences,
      profileCustomization: record.profileCustomization,
      chatCustomization: record.chatCustomization,
      privacy: record.privacy,
      playerSettings: record.playerSettings,
    };
  }

  private readJsonWithBackupFallback<T>(filePath: string): {
    data: T | null;
    raw: string | null;
    fromBackup: boolean;
  } {
    const candidates = [
      { path: filePath, fromBackup: false },
      { path: `${filePath}.bak`, fromBackup: true },
    ];
    for (const candidate of candidates) {
      try {
        if (!fs.existsSync(candidate.path)) continue;
        const raw = fs.readFileSync(candidate.path, 'utf8');
        if (!raw.trim()) continue;
        const data = JSON.parse(raw) as T;
        return { data, raw, fromBackup: candidate.fromBackup };
      } catch (err) {
        console.error(
          `[AccountStore] Falha ao ler ${path.basename(candidate.path)}:`,
          err,
        );
      }
    }
    return { data: null, raw: null, fromBackup: false };
  }

  private loadFromDisk(): void {
    try {
      const { data: parsed, raw, fromBackup } =
        this.readJsonWithBackupFallback<Partial<StoreFileShape>>(this.storePath);
      if (!parsed || !Array.isArray(parsed.users)) return;

      const sourceVersion =
        typeof parsed.version === 'number' && Number.isFinite(parsed.version)
          ? parsed.version
          : 0;
      if (sourceVersion < CURRENT_STORE_FILE_VERSION && raw) {
        const preMigrationBackup = `${this.storePath}.v${sourceVersion}.bak`;
        try {
          if (!fs.existsSync(preMigrationBackup)) {
            fs.writeFileSync(preMigrationBackup, raw, 'utf8');
          }
        } catch {
          // Best-effort pre-migration backup
        }
      }

      const envAdmins = getEnvAdminEmails();

      for (const u of parsed.users) {
        if (
          !u ||
          typeof u.id !== 'string' ||
          typeof u.email !== 'string' ||
          typeof u.passwordSalt !== 'string' ||
          typeof u.passwordHash !== 'string'
        ) {
          continue;
        }
        const displayName = normalizeDisplayName(u.name) || 'Usuário';
        const fallbackHandle = u.email.split('@')[0] || displayName || 'streamer';
        const username = this.allocateUniqueUsername(
          typeof u.username === 'string' && u.username.trim()
            ? u.username
            : fallbackHandle,
          u.id,
        );
        const normalizedEmail = normalizeEmail(u.email);
        const role: UserRole =
          u.role === 'admin' || envAdmins.has(normalizedEmail)
            ? 'admin'
            : 'user';

        const record: StoredUserRecord = {
          id: u.id,
          name: displayName,
          username,
          email: normalizedEmail,
          bio: sanitizeBio(u.bio, ''),
          avatarUrl: sanitizeMediaUrl(u.avatarUrl, { allowPreset: false }),
          bannerUrl: sanitizeMediaUrl(u.bannerUrl, { allowPreset: true }),
          role,
          presenceStatus: sanitizePresenceStatus(u.presenceStatus, 'online'),
          notificationSettings: sanitizeNotificationSettings(
            u.notificationSettings,
            DEFAULT_NOTIFICATION_SETTINGS,
          ),
          passwordSalt: u.passwordSalt,
          passwordHash: u.passwordHash,
          createdAt:
            typeof u.createdAt === 'number' && Number.isFinite(u.createdAt)
              ? u.createdAt
              : Date.now(),
          lastSeenAt:
            typeof u.lastSeenAt === 'number' && Number.isFinite(u.lastSeenAt)
              ? u.lastSeenAt
              : Date.now(),
          preferences: migrateUserPreferences(
            u.preferences,
            DEFAULT_USER_PREFERENCES,
          ),
          profileCustomization: migrateProfileCustomization(
            u.profileCustomization,
            DEFAULT_PROFILE_CUSTOMIZATION,
          ),
          chatCustomization: migrateChatCustomization(
            u.chatCustomization,
            DEFAULT_CHAT_CUSTOMIZATION,
          ),
          privacy: sanitizeProfilePrivacy(u.privacy, DEFAULT_PROFILE_PRIVACY),
          playerSettings: u.playerSettings
            ? sanitizePlayerSettingsPayload(u.playerSettings)
            : undefined,
          friends: Array.isArray(u.friends)
            ? Array.from(
                new Set(
                  u.friends.filter(
                    (id): id is string => typeof id === 'string' && id !== u.id,
                  ),
                ),
              )
            : [],
        };
        this.usersById.set(record.id, record);
        this.userIdByEmail.set(record.email, record.id);
        this.userIdByUsername.set(record.username, record.id);
      }

      if (Array.isArray(parsed.friendRequests)) {
        this.friendRequests = parsed.friendRequests.filter(
          (req): req is StoredFriendRequest =>
            Boolean(
              req &&
                typeof req.id === 'string' &&
                typeof req.fromUserId === 'string' &&
                typeof req.toUserId === 'string' &&
                this.usersById.has(req.fromUserId) &&
                this.usersById.has(req.toUserId) &&
                req.fromUserId !== req.toUserId,
            ),
        );
      }

      // Safely migrate older schema versions or restore from backup non-destructively
      if (
        this.usersById.size > 0 &&
        (fromBackup || sourceVersion < CURRENT_STORE_FILE_VERSION)
      ) {
        this.persistToDisk();
      }
    } catch (err) {
      console.error('[AccountStore] Erro inesperado ao carregar accounts.json:', err);
    }
  }

  private loadMessagesFromDisk(): void {
    try {
      if (!fs.existsSync(this.messagesPath)) return;
      const raw = fs.readFileSync(this.messagesPath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Partial<MessagesFileShape>;
      if (!Array.isArray(parsed.messages)) return;
      this.messages = parsed.messages.filter(
        (m): m is DirectMessage =>
          Boolean(
            m &&
              typeof m.id === 'string' &&
              typeof m.fromUserId === 'string' &&
              typeof m.toUserId === 'string' &&
              typeof m.text === 'string' &&
              typeof m.createdAt === 'number',
          ),
      );
    } catch {
      this.messages = [];
    }
  }

  private loadNotificationsFromDisk(): void {
    try {
      if (!fs.existsSync(this.notificationsPath)) return;
      const raw = fs.readFileSync(this.notificationsPath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Partial<NotificationsFileShape>;
      if (!parsed.byUser || typeof parsed.byUser !== 'object') return;
      for (const [uid, list] of Object.entries(parsed.byUser)) {
        if (!Array.isArray(list)) continue;
        this.notificationsByUser.set(
          uid,
          list.filter(
            (n): n is UserNotification =>
              Boolean(n && typeof n.id === 'string' && typeof n.title === 'string'),
          ),
        );
      }
    } catch {
      this.notificationsByUser.clear();
    }
  }

  private loadAnnouncementsFromDisk(): void {
    try {
      if (!fs.existsSync(this.announcementsPath)) {
        this.announcements = [createBaselineV2Announcement()];
        return;
      }
      const raw = fs.readFileSync(this.announcementsPath, 'utf8');
      if (!raw.trim()) {
        this.announcements = [createBaselineV2Announcement()];
        return;
      }
      const parsed = JSON.parse(raw) as Partial<AnnouncementsFileShape>;
      if (Array.isArray(parsed.announcements)) {
        let migratedLegacyV2Date = false;
        this.announcements = parsed.announcements
          .filter(
            (a): a is OfficialAnnouncement =>
              Boolean(a && typeof a.id === 'string' && typeof a.title === 'string'),
          )
          .map((a) => {
            if (a.id === 'ann-bs-2-0' && a.publishedAt === BASELINE_V2_LEGACY_TS) {
              migratedLegacyV2Date = true;
              return {
                ...a,
                createdAt:
                  a.createdAt === BASELINE_V2_LEGACY_TS
                    ? BASELINE_V2_PUBLISHED_TS
                    : a.createdAt,
                updatedAt:
                  a.updatedAt === BASELINE_V2_LEGACY_TS
                    ? BASELINE_V2_PUBLISHED_TS
                    : a.updatedAt,
                publishedAt: BASELINE_V2_PUBLISHED_TS,
              };
            }
            return a;
          });
        if (migratedLegacyV2Date) {
          this.persistAnnouncementsToDisk();
        }
      }
    } catch {
      this.announcements = [createBaselineV2Announcement()];
    }
  }

  private loadAdminClaimFromDisk(): void {
    try {
      if (!fs.existsSync(this.adminPath)) return;
      const raw = fs.readFileSync(this.adminPath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Partial<AdminClaimFileShape>;
      if (
        parsed &&
        typeof parsed.claimSalt === 'string' &&
        typeof parsed.claimHash === 'string' &&
        typeof parsed.claimedByUserId === 'string'
      ) {
        this.adminClaim = {
          version: 1,
          claimSalt: parsed.claimSalt,
          claimHash: parsed.claimHash,
          claimedByUserId: parsed.claimedByUserId,
          claimedAt:
            typeof parsed.claimedAt === 'number' ? parsed.claimedAt : Date.now(),
        };
      }
    } catch {
      this.adminClaim = null;
    }
  }

  private loadSessionsFromDisk(): void {
    try {
      const { data: parsed } =
        this.readJsonWithBackupFallback<Partial<SessionsFileShape>>(
          this.sessionsPath,
        );
      if (!parsed || !Array.isArray(parsed.sessions)) return;
      const now = Date.now();
      for (const s of parsed.sessions) {
        if (
          !s ||
          typeof s.id !== 'string' ||
          typeof s.userId !== 'string' ||
          typeof s.tokenHash !== 'string' ||
          typeof s.expiresAt !== 'number' ||
          s.expiresAt <= now ||
          !this.usersById.has(s.userId)
        ) {
          continue;
        }
        const record: StoredSessionRecord = {
          id: s.id,
          userId: s.userId,
          tokenHash: s.tokenHash,
          persistent: Boolean(s.persistent),
          deviceLabel:
            typeof s.deviceLabel === 'string' && s.deviceLabel.trim()
              ? s.deviceLabel.slice(0, 80)
              : 'Navegador Web',
          createdAt:
            typeof s.createdAt === 'number' && Number.isFinite(s.createdAt)
              ? s.createdAt
              : now,
          lastUsedAt:
            typeof s.lastUsedAt === 'number' && Number.isFinite(s.lastUsedAt)
              ? s.lastUsedAt
              : now,
          expiresAt: s.expiresAt,
        };
        this.sessionsByHash.set(record.tokenHash, record);
        this.sessionsById.set(record.id, record);
      }
    } catch (err) {
      console.error('[AccountStore] Erro ao carregar sessões:', err);
    }
  }

  private persistSessionsToDisk(): void {
    fs.mkdirSync(this.baseDir, { recursive: true });
    const now = Date.now();
    const active: StoredSessionRecord[] = [];
    for (const s of this.sessionsByHash.values()) {
      if (s.expiresAt > now && this.usersById.has(s.userId)) {
        active.push(s);
      } else {
        this.sessionsByHash.delete(s.tokenHash);
        this.sessionsById.delete(s.id);
      }
    }
    const payload: SessionsFileShape = {
      version: 1,
      sessions: active,
    };
    const tempPath = `${this.sessionsPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tempPath, this.sessionsPath);
  }

  private persistToDisk(): void {
    fs.mkdirSync(this.baseDir, { recursive: true });
    try {
      if (fs.existsSync(this.storePath)) {
        const bakTemp = `${this.storePath}.${process.pid}.${Date.now()}.bak.tmp`;
        fs.copyFileSync(this.storePath, bakTemp);
        fs.renameSync(bakTemp, `${this.storePath}.bak`);
      }
    } catch {
      // Best-effort rolling backup
    }
    const payload: StoreFileShape = {
      version: CURRENT_STORE_FILE_VERSION,
      users: Array.from(this.usersById.values()),
      friendRequests: this.friendRequests,
    };
    const tempPath = `${this.storePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tempPath, this.storePath);
  }

  private persistMessagesToDisk(): void {
    fs.mkdirSync(this.baseDir, { recursive: true });
    const payload: MessagesFileShape = {
      version: 1,
      messages: this.messages.slice(-5000),
    };
    const tempPath = `${this.messagesPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tempPath, this.messagesPath);
  }

  private persistNotificationsToDisk(): void {
    fs.mkdirSync(this.baseDir, { recursive: true });
    const byUser: Record<string, UserNotification[]> = {};
    for (const [uid, items] of this.notificationsByUser.entries()) {
      byUser[uid] = items.slice(0, 200);
    }
    const payload: NotificationsFileShape = {
      version: 1,
      byUser,
    };
    const tempPath = `${this.notificationsPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tempPath, this.notificationsPath);
  }

  private persistAnnouncementsToDisk(): void {
    fs.mkdirSync(this.baseDir, { recursive: true });
    const payload: AnnouncementsFileShape = {
      version: 1,
      announcements: this.announcements.slice(0, 200),
    };
    const tempPath = `${this.announcementsPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tempPath, this.announcementsPath);
  }

  private persistAdminClaimToDisk(): void {
    if (!this.adminClaim) return;
    fs.mkdirSync(this.baseDir, { recursive: true });
    const tempPath = `${this.adminPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(
      tempPath,
      JSON.stringify(this.adminClaim, null, 2),
      'utf8',
    );
    fs.renameSync(tempPath, this.adminPath);
  }

  touchUserActivity(userId: string): void {
    const record = this.usersById.get(userId);
    if (record) {
      record.lastSeenAt = Date.now();
      this.explicitlyOfflineUsers.delete(userId);
    }
  }

  registerSocketConnection(
    userId: string,
    connId: string,
  ): { friendIds: string[]; visiblePresence: VisiblePresenceStatus } | null {
    const record = this.usersById.get(userId);
    if (!record) return null;
    this.explicitlyOfflineUsers.delete(userId);
    record.lastSeenAt = Date.now();
    let set = this.activeConnectionIdsByUser.get(userId);
    if (!set) {
      set = new Set();
      this.activeConnectionIdsByUser.set(userId, set);
    }
    set.add(connId);
    return {
      friendIds: [...record.friends],
      visiblePresence: this.computeEffectivePresence(record, 'public-viewer'),
    };
  }

  unregisterSocketConnection(
    userId: string,
    connId: string,
  ): { friendIds: string[]; visiblePresence: VisiblePresenceStatus; remainingSockets: number } | null {
    const set = this.activeConnectionIdsByUser.get(userId);
    if (set) {
      set.delete(connId);
      if (set.size === 0) {
        this.activeConnectionIdsByUser.delete(userId);
        this.explicitlyOfflineUsers.add(userId);
      }
    }
    const record = this.usersById.get(userId);
    if (!record) return null;
    const remainingSockets = this.activeConnectionIdsByUser.get(userId)?.size ?? 0;
    return {
      friendIds: [...record.friends],
      visiblePresence: this.computeEffectivePresence(record, 'public-viewer'),
      remainingSockets,
    };
  }

  markUserOfflineExplicitly(
    userId: string,
  ): { friendIds: string[]; visiblePresence: VisiblePresenceStatus } | null {
    this.explicitlyOfflineUsers.add(userId);
    const record = this.usersById.get(userId);
    if (!record) return null;
    return {
      friendIds: [...record.friends],
      visiblePresence: this.computeEffectivePresence(record, 'public-viewer'),
    };
  }

  getFriendIds(userId: string): string[] {
    return [...(this.usersById.get(userId)?.friends ?? [])];
  }

  getVisiblePresenceForViewer(
    targetUserId: string,
    viewerId: string,
  ): VisiblePresenceStatus {
    const record = this.usersById.get(targetUserId);
    if (!record) return 'offline';
    return this.computeEffectivePresence(record, viewerId);
  }

  registerUser(input: {
    name: unknown;
    email: unknown;
    password: unknown;
    username?: unknown;
    importPreferences?: unknown;
  }): PublicUser {
    const name = normalizeDisplayName(input.name);
    const email = normalizeEmail(input.email);
    const password = typeof input.password === 'string' ? input.password : '';

    if (name.length < 2) {
      throw new AccountValidationError(
        'Informe um nome com pelo menos 2 caracteres.',
      );
    }
    if (!EMAIL_RE.test(email)) {
      throw new AccountValidationError('Informe um e-mail válido.');
    }
    if (password.length < 6 || password.length > 128) {
      throw new AccountValidationError(
        'A senha precisa ter entre 6 e 128 caracteres.',
      );
    }
    if (this.userIdByEmail.has(email)) {
      throw new AccountConflictError(
        'Já existe uma conta cadastrada com este e-mail.',
      );
    }

    let desiredUsername = '';
    if (typeof input.username === 'string' && input.username.trim()) {
      desiredUsername = sanitizeUsername(input.username, '');
      if (desiredUsername.length < 3) {
        throw new AccountValidationError(
          'O nome de usuário deve ter pelo menos 3 caracteres (letras, números, _ ou .).',
        );
      }
      if (this.userIdByUsername.has(desiredUsername)) {
        throw new AccountConflictError('Este nome de usuário já está em uso.');
      }
    } else {
      desiredUsername = this.allocateUniqueUsername(email.split('@')[0] || name);
    }

    const saltHex = crypto.randomBytes(16).toString('hex');
    const hashHex = hashPassword(password, saltHex).toString('hex');
    const id = `usr-${crypto.randomUUID()}`;
    const preferences = input.importPreferences
      ? sanitizeUserPreferences(input.importPreferences, DEFAULT_USER_PREFERENCES)
      : { ...DEFAULT_USER_PREFERENCES, updatedAt: Date.now() };

    const now = Date.now();
    const envAdmins = getEnvAdminEmails();
    const role: UserRole = envAdmins.has(email) ? 'admin' : 'user';

    const record: StoredUserRecord = {
      id,
      name,
      username: desiredUsername,
      email,
      bio: '',
      avatarUrl: null,
      bannerUrl: 'preset:gamer-red-black',
      role,
      presenceStatus: 'online',
      notificationSettings: { ...DEFAULT_NOTIFICATION_SETTINGS },
      passwordSalt: saltHex,
      passwordHash: hashHex,
      createdAt: now,
      lastSeenAt: now,
      preferences,
      profileCustomization: { ...DEFAULT_PROFILE_CUSTOMIZATION },
      chatCustomization: {
        ...DEFAULT_CHAT_CUSTOMIZATION,
        perFriendOverrides: {},
      },
      privacy: { ...DEFAULT_PROFILE_PRIVACY },
      friends: [],
    };

    this.usersById.set(id, record);
    this.userIdByEmail.set(email, id);
    this.userIdByUsername.set(record.username, id);
    this.explicitlyOfflineUsers.delete(id);
    this.persistToDisk();

    return this.toPublicUser(record);
  }

  authenticateUser(input: { email: unknown; password: unknown }): PublicUser {
    const email = normalizeEmail(input.email);
    const password = typeof input.password === 'string' ? input.password : '';

    if (!EMAIL_RE.test(email) || !password) {
      throw new AccountAuthError('E-mail ou senha inválidos.');
    }

    const userId = this.userIdByEmail.get(email);
    if (!userId) {
      throw new AccountAuthError('E-mail ou senha inválidos.');
    }
    const record = this.usersById.get(userId);
    if (!record) {
      throw new AccountAuthError('E-mail ou senha inválidos.');
    }

    const candidate = hashPassword(password, record.passwordSalt);
    const expected = Buffer.from(record.passwordHash, 'hex');
    if (
      candidate.length !== expected.length ||
      !crypto.timingSafeEqual(candidate, expected)
    ) {
      throw new AccountAuthError('E-mail ou senha inválidos.');
    }

    if (getEnvAdminEmails().has(email)) {
      record.role = 'admin';
    }
    record.lastSeenAt = Date.now();
    this.explicitlyOfflineUsers.delete(record.id);
    this.persistToDisk();
    return this.toPublicUser(record);
  }

  getUserById(userId: string): PublicUser | null {
    const record = this.usersById.get(userId);
    return record ? this.toPublicUser(record) : null;
  }

  isAdminUser(userId: string | null | undefined): boolean {
    if (!userId) return false;
    const ownerUid = getEnvOwnerUserId();
    if (ownerUid) {
      return userId === ownerUid;
    }
    const record = this.usersById.get(userId);
    if (!record) return false;
    return getEnvAdminEmails().has(record.email);
  }

  hasAnyAdmin(): boolean {
    if (getEnvOwnerUserId() || getEnvAdminEmails().size > 0) return true;
    return true;
  }

  getAdminStatus(userId: string | null): {
    isAdmin: boolean;
    hasAnyAdmin: boolean;
    requiresEnvSecret: boolean;
  } {
    return {
      isAdmin: this.isAdminUser(userId),
      hasAnyAdmin: true,
      requiresEnvSecret: false,
    };
  }

  claimAdminAccess(_userId: string, _passcodeRaw: unknown): PublicUser {
    throw new AccountPermissionError(
      'A reivindicação de privilégios administrativos foi desativada. Somente a conta proprietária registrada no Supabase possui acesso.',
    );
  }

  private collectChatBackgroundUrls(cfg: ChatCustomizationConfig): Set<string> {
    const urls = new Set<string>();
    if (cfg.backgroundImageUrl && cfg.backgroundImageUrl.startsWith('/api/media/')) {
      urls.add(cfg.backgroundImageUrl);
    }
    for (const override of Object.values(cfg.perFriendOverrides || {})) {
      if (
        override?.backgroundImageUrl &&
        override.backgroundImageUrl.startsWith('/api/media/')
      ) {
        urls.add(override.backgroundImageUrl);
      }
    }
    return urls;
  }

  updateProfile(
    userId: string,
    input: {
      name?: unknown;
      username?: unknown;
      bio?: unknown;
      bannerUrl?: unknown;
      presenceStatus?: unknown;
      profileCustomization?: unknown;
      chatCustomization?: unknown;
      privacy?: unknown;
    },
  ): PublicUser {
    const record = this.usersById.get(userId);
    if (!record) {
      throw new AccountAuthError('Usuário não encontrado.');
    }

    if (input.name !== undefined) {
      const name = normalizeDisplayName(input.name);
      if (name.length < 2) {
        throw new AccountValidationError(
          'O nome de exibição precisa ter pelo menos 2 caracteres.',
        );
      }
      record.name = name;
    }

    if (input.username !== undefined) {
      const cleaned = sanitizeUsername(input.username, '');
      if (cleaned.length < 3) {
        throw new AccountValidationError(
          'O nome de usuário deve ter entre 3 e 24 caracteres (letras minúsculas, números, _ ou .).',
        );
      }
      const existingOwner = this.userIdByUsername.get(cleaned);
      if (existingOwner && existingOwner !== record.id) {
        throw new AccountConflictError('Este nome de usuário já está em uso.');
      }
      if (record.username !== cleaned) {
        this.userIdByUsername.delete(record.username);
        record.username = cleaned;
        this.userIdByUsername.set(cleaned, record.id);
      }
    }

    if (input.bio !== undefined) {
      record.bio = sanitizeBio(input.bio, '');
    }

    if (input.presenceStatus !== undefined) {
      if (
        input.presenceStatus !== 'online' &&
        input.presenceStatus !== 'away' &&
        input.presenceStatus !== 'busy' &&
        input.presenceStatus !== 'invisible'
      ) {
        throw new AccountValidationError('Status de presença inválido.');
      }
      record.presenceStatus = input.presenceStatus;
    }

    if (input.bannerUrl !== undefined) {
      if (input.bannerUrl === null) {
        this.removeOwnedMediaFile(record.bannerUrl);
        record.bannerUrl = null;
      } else {
        const safeBanner = sanitizeMediaUrl(input.bannerUrl, { allowPreset: true });
        if (!safeBanner) {
          throw new AccountValidationError('Banner inválido.');
        }
        if (safeBanner.startsWith('preset:') && record.bannerUrl?.startsWith('/api/media/')) {
          this.removeOwnedMediaFile(record.bannerUrl);
        }
        record.bannerUrl = safeBanner;
      }
    }

    if (input.profileCustomization !== undefined) {
      record.profileCustomization = sanitizeProfileCustomization(
        input.profileCustomization,
        record.profileCustomization,
      );
    }

    if (input.chatCustomization !== undefined) {
      const prevUrls = this.collectChatBackgroundUrls(record.chatCustomization);
      record.chatCustomization = sanitizeChatCustomization(
        input.chatCustomization,
        record.chatCustomization,
      );
      const nextUrls = this.collectChatBackgroundUrls(record.chatCustomization);
      for (const oldUrl of prevUrls) {
        if (!nextUrls.has(oldUrl)) {
          this.removeOwnedMediaFile(oldUrl);
        }
      }
    }

    if (input.privacy !== undefined) {
      record.privacy = sanitizeProfilePrivacy(input.privacy, record.privacy);
    }

    record.lastSeenAt = Date.now();
    this.persistToDisk();
    return this.toPublicUser(record);
  }

  private removeOwnedMediaFile(url: string | null | undefined): void {
    if (!url || !url.startsWith('/api/media/')) return;
    const filename = url.slice('/api/media/'.length).split('?')[0] || '';
    const resolved = this.resolveMediaFilePath(filename);
    if (!resolved) return;
    const stem = filename.replace(/\.[^.]+$/, '');
    const suffixes = ['', '_m', '_t', '_orig'];
    const exts = ['png', 'jpg', 'jpeg', 'webp', 'avif'];
    try {
      if (fs.existsSync(resolved)) {
        fs.unlinkSync(resolved);
      }
      for (const s of suffixes) {
        if (!s) continue;
        for (const ext of exts) {
          const sibling = this.resolveMediaFilePath(`${stem}${s}.${ext}`);
          if (sibling && fs.existsSync(sibling)) {
            fs.unlinkSync(sibling);
          }
        }
      }
    } catch {
      // Ignore cleanup failure
    }
  }

  saveProfileMediaBuffer(
    userId: string,
    kind: 'avatar' | 'banner' | 'background' | 'chatbg',
    buf: Buffer,
    declaredMime: string,
    options?: {
      role?: 'full' | 'medium' | 'thumb' | 'original';
      baseFilename?: string;
    },
  ): { url: string; baseFilename: string; user: PublicUser } {
    const record = this.usersById.get(userId);
    if (!record) {
      throw new AccountAuthError('Usuário não encontrado.');
    }
    if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > MAX_MEDIA_BYTES) {
      throw new AccountValidationError(
        'A imagem deve ter no máximo 22 MB.',
      );
    }
    const ext = detectImageExtension(buf, declaredMime.toLowerCase());
    if (!ext) {
      throw new AccountValidationError(
        'Arquivo de imagem inválido ou formato não suportado. Use PNG, JPG, WEBP ou AVIF.',
      );
    }

    fs.mkdirSync(this.mediaDir, { recursive: true });
    const safeUserSlug = userId.replace(/[^a-zA-Z0-9_-]/g, '');
    const role = options?.role ?? 'full';

    let filename: string;
    let baseFilename: string;

    if (role === 'full') {
      filename = `${kind}_${safeUserSlug}_${crypto.randomUUID().slice(0, 12)}.${ext}`;
      baseFilename = filename;
    } else {
      const candidateBase = (options?.baseFilename || '').trim();
      if (
        !SAFE_MEDIA_FILENAME_RE.test(candidateBase) ||
        !candidateBase.startsWith(`${kind}_${safeUserSlug}_`)
      ) {
        throw new AccountValidationError('Identificador de mídia inválido.');
      }
      baseFilename = candidateBase;
      const stem = candidateBase.replace(/\.[^.]+$/, '');
      const roleSuffix =
        role === 'original' ? 'orig' : role === 'medium' ? 'm' : 't';
      filename = `${stem}_${roleSuffix}.${ext}`;
    }

    const destPath = path.resolve(this.mediaDir, filename);
    if (!destPath.startsWith(this.mediaDir + path.sep)) {
      throw new AccountValidationError('Caminho de arquivo inválido.');
    }

    const tempPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, buf);
    fs.renameSync(tempPath, destPath);

    const publicUrl = `/api/media/${filename}`;
    if (role === 'full') {
      if (kind === 'avatar') {
        this.removeOwnedMediaFile(record.avatarUrl);
        record.avatarUrl = publicUrl;
      } else if (kind === 'banner') {
        this.removeOwnedMediaFile(record.bannerUrl);
        record.bannerUrl = publicUrl;
      } else if (kind === 'background') {
        this.removeOwnedMediaFile(record.preferences.backgroundImageDataUrl);
        record.preferences.backgroundPreset = 'image';
        record.preferences.backgroundImageDataUrl = publicUrl;
        record.preferences.updatedAt = Date.now();
      }
      // For 'chatbg', return url without mutating avatar/banner/app-background;
      // caller persists it inside chatCustomization.
      record.lastSeenAt = Date.now();
      this.persistToDisk();
    }

    return {
      url: role === 'full' ? publicUrl : `/api/media/${baseFilename}`,
      baseFilename,
      user: this.toPublicUser(record),
    };
  }

  saveProfileMedia(
    userId: string,
    kind: 'avatar' | 'banner',
    imageDataUrl: unknown,
  ): { url: string; user: PublicUser } {
    const record = this.usersById.get(userId);
    if (!record) {
      throw new AccountAuthError('Usuário não encontrado.');
    }
    if (typeof imageDataUrl !== 'string') {
      throw new AccountValidationError('Imagem inválida.');
    }
    const match = DATA_IMAGE_RE.exec(imageDataUrl.trim());
    if (!match) {
      throw new AccountValidationError(
        'Envie uma imagem PNG, JPG, WEBP ou AVIF válida.',
      );
    }
    const buf = Buffer.from(match[2], 'base64');
    if (buf.length === 0 || buf.length > MAX_MEDIA_BYTES) {
      throw new AccountValidationError(
        'A imagem deve ter no máximo 22 MB.',
      );
    }
    const saved = this.saveProfileMediaBuffer(
      userId,
      kind,
      buf,
      `image/${match[1].toLowerCase()}`,
      { role: 'full' },
    );
    return { url: saved.url, user: saved.user };
  }

  deleteProfileMedia(userId: string, kind: 'avatar' | 'banner'): PublicUser {
    const record = this.usersById.get(userId);
    if (!record) {
      throw new AccountAuthError('Usuário não encontrado.');
    }
    if (kind === 'avatar') {
      this.removeOwnedMediaFile(record.avatarUrl);
      record.avatarUrl = null;
    } else {
      this.removeOwnedMediaFile(record.bannerUrl);
      record.bannerUrl = null;
    }
    this.persistToDisk();
    return this.toPublicUser(record);
  }

  resolveMediaFilePath(filename: string): string | null {
    if (!SAFE_MEDIA_FILENAME_RE.test(filename)) return null;
    const resolved = path.resolve(this.mediaDir, filename);
    if (!resolved.startsWith(this.mediaDir + path.sep)) return null;
    return resolved;
  }

  resolveMediaVariantPath(
    filename: string,
    variant?: string | null,
  ): string | null {
    const basePath = this.resolveMediaFilePath(filename);
    if (!basePath) return null;
    if (variant === 'medium' || variant === 'thumb' || variant === 'original') {
      const stem = filename.replace(/\.[^.]+$/, '');
      const suffix =
        variant === 'original' ? 'orig' : variant === 'medium' ? 'm' : 't';
      for (const ext of ['webp', 'avif', 'png', 'jpg', 'jpeg']) {
        const candidate = this.resolveMediaFilePath(`${stem}_${suffix}.${ext}`);
        if (candidate && fs.existsSync(candidate)) {
          return candidate;
        }
      }
    }
    return basePath;
  }

  updatePreferences(userId: string, rawPreferences: unknown): UserPreferences {
    const record = this.usersById.get(userId);
    if (!record) {
      throw new AccountAuthError('Usuário não encontrado.');
    }
    const prevBg = record.preferences.backgroundImageDataUrl;
    record.preferences = sanitizeUserPreferences(
      rawPreferences,
      record.preferences,
    );
    if (prevBg && prevBg !== record.preferences.backgroundImageDataUrl) {
      this.removeOwnedMediaFile(prevBg);
    }
    record.preferences.updatedAt = Date.now();
    this.persistToDisk();
    return record.preferences;
  }

  updatePlayerSettings(
    userId: string,
    rawPlayerSettings: unknown,
  ): PlayerSettingsConfig {
    const record = this.usersById.get(userId);
    if (!record) {
      throw new AccountAuthError('Usuário não encontrado.');
    }
    record.playerSettings = sanitizePlayerSettingsPayload(
      rawPlayerSettings,
      record.playerSettings,
    );
    record.playerSettings.updatedAt = Date.now();
    this.persistToDisk();
    return record.playerSettings;
  }

  upsertSupabaseShadowUser(identity: {
    id: string;
    email: string;
    name: string;
    username?: string;
  }): PublicUser {
    const existing = this.usersById.get(identity.id);
    const normalizedEmail = normalizeEmail(identity.email);
    const envAdmins = getEnvAdminEmails();

    if (existing) {
      existing.lastSeenAt = Date.now();
      if (normalizedEmail && envAdmins.has(normalizedEmail)) {
        existing.role = 'admin';
      }
      this.explicitlyOfflineUsers.delete(existing.id);
      return this.toPublicUser(existing);
    }

    const displayName = normalizeDisplayName(identity.name) || 'Usuário';
    const baseUsername =
      identity.username ||
      (normalizedEmail ? normalizedEmail.split('@')[0] : displayName) ||
      `user_${identity.id.slice(0, 6)}`;
    const username = this.allocateUniqueUsername(baseUsername, identity.id);

    const legacyMatchId = normalizedEmail
      ? this.userIdByEmail.get(normalizedEmail)
      : undefined;
    const legacyMatch = legacyMatchId
      ? this.usersById.get(legacyMatchId)
      : undefined;

    const role: UserRole =
      legacyMatch?.role === 'admin' ||
      (normalizedEmail && envAdmins.has(normalizedEmail))
        ? 'admin'
        : 'user';

    const now = Date.now();
    const record: StoredUserRecord = {
      id: identity.id,
      name: displayName,
      username,
      email: normalizedEmail,
      bio: legacyMatch?.bio ?? '',
      avatarUrl: legacyMatch?.avatarUrl ?? null,
      bannerUrl: legacyMatch?.bannerUrl ?? 'preset:gamer-red-black',
      role,
      presenceStatus: legacyMatch?.presenceStatus ?? 'online',
      notificationSettings: legacyMatch?.notificationSettings ?? {
        ...DEFAULT_NOTIFICATION_SETTINGS,
      },
      passwordSalt: '',
      passwordHash: '',
      createdAt: legacyMatch?.createdAt ?? now,
      lastSeenAt: now,
      preferences: legacyMatch?.preferences
        ? migrateUserPreferences(legacyMatch.preferences, DEFAULT_USER_PREFERENCES)
        : { ...DEFAULT_USER_PREFERENCES },
      profileCustomization: legacyMatch?.profileCustomization
        ? migrateProfileCustomization(
            legacyMatch.profileCustomization,
            DEFAULT_PROFILE_CUSTOMIZATION,
          )
        : { ...DEFAULT_PROFILE_CUSTOMIZATION },
      chatCustomization: legacyMatch?.chatCustomization
        ? migrateChatCustomization(
            legacyMatch.chatCustomization,
            DEFAULT_CHAT_CUSTOMIZATION,
          )
        : { ...DEFAULT_CHAT_CUSTOMIZATION, perFriendOverrides: {} },
      privacy: legacyMatch?.privacy ?? { ...DEFAULT_PROFILE_PRIVACY },
      playerSettings: legacyMatch?.playerSettings,
      friends: [],
    };

    this.usersById.set(record.id, record);
    if (normalizedEmail && !this.userIdByEmail.has(normalizedEmail)) {
      this.userIdByEmail.set(normalizedEmail, record.id);
    }
    this.userIdByUsername.set(record.username, record.id);
    this.explicitlyOfflineUsers.delete(record.id);
    return this.toPublicUser(record);
  }

  createPreSupabaseBackup(): string[] {
    const created: string[] = [];
    try {
      if (!fs.existsSync(this.baseDir)) return created;
      const entries = fs.readdirSync(this.baseDir);
      const alreadyHasBackup = entries.some((name) =>
        name.includes('.pre-supabase.bak'),
      );
      if (alreadyHasBackup) {
        return created;
      }
      const stamp = Date.now();
      const targetFiles = [
        this.storePath,
        this.messagesPath,
        this.notificationsPath,
        this.announcementsPath,
        this.adminPath,
        this.sessionsPath,
      ];
      for (const filePath of targetFiles) {
        if (fs.existsSync(filePath)) {
          const bakPath = `${filePath}.pre-supabase.bak.${stamp}`;
          fs.copyFileSync(filePath, bakPath);
          created.push(bakPath);
        }
      }
    } catch {
      // Best-effort backup before legacy migration
    }
    return created;
  }

  private readLocalMediaAsBase64(
    mediaUrl: string | null | undefined,
  ): { mime: string; base64: string } | null {
    if (!mediaUrl || !mediaUrl.startsWith('/api/media/')) return null;
    const filename = mediaUrl.slice('/api/media/'.length).split('?')[0] || '';
    const filePath = this.resolveMediaFilePath(filename);
    if (!filePath || !fs.existsSync(filePath)) return null;
    try {
      const buf = fs.readFileSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      const mime =
        ext === '.png'
          ? 'image/png'
          : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : ext === '.avif'
              ? 'image/avif'
              : 'image/webp';
      return { mime, base64: buf.toString('base64') };
    } catch {
      return null;
    }
  }

  private buildLegacyExportPayload(record: StoredUserRecord) {
    this.createPreSupabaseBackup();

    const perFriendChatBackgrounds: Record<
      string,
      { mime: string; base64: string }
    > = {};
    for (const [peerId, theme] of Object.entries(
      record.chatCustomization.perFriendOverrides ?? {},
    )) {
      const blob = this.readLocalMediaAsBase64(theme?.backgroundImageUrl);
      if (blob) {
        perFriendChatBackgrounds[peerId] = blob;
      }
    }

    return {
      user: {
        legacyUserId: record.id,
        name: record.name,
        username: record.username,
        email: record.email,
        bio: record.bio,
        avatarUrl: record.avatarUrl,
        bannerUrl: record.bannerUrl,
        role: 'user' as UserRole,
        presenceStatus: record.presenceStatus,
        createdAt: record.createdAt,
        preferences: migrateUserPreferences(
          record.preferences,
          DEFAULT_USER_PREFERENCES,
        ),
        profileCustomization: migrateProfileCustomization(
          record.profileCustomization,
          DEFAULT_PROFILE_CUSTOMIZATION,
        ),
        chatCustomization: migrateChatCustomization(
          record.chatCustomization,
          DEFAULT_CHAT_CUSTOMIZATION,
        ),
        privacy: sanitizeProfilePrivacy(
          record.privacy,
          DEFAULT_PROFILE_PRIVACY,
        ),
        notificationSettings: { ...record.notificationSettings },
        playerSettings: record.playerSettings,
      },
      mediaBlobs: {
        avatar: this.readLocalMediaAsBase64(record.avatarUrl),
        banner: this.readLocalMediaAsBase64(record.bannerUrl),
        background: this.readLocalMediaAsBase64(
          record.preferences.backgroundImageDataUrl,
        ),
        chatBackground: this.readLocalMediaAsBase64(
          record.chatCustomization.backgroundImageUrl,
        ),
        perFriendChatBackgrounds,
      },
    };
  }

  /**
   * Exports a legacy local account ONLY after the backend has verified an authentic
   * Supabase JWT with a confirmed e-mail (enables seamless future Google OAuth linking without duplicates).
   */
  exportLegacyAccountByVerifiedEmail(emailRaw: unknown) {
    const email = normalizeEmail(emailRaw);
    if (!EMAIL_RE.test(email)) {
      return null;
    }
    const userId = this.userIdByEmail.get(email);
    if (!userId) return null;
    const record = this.usersById.get(userId);
    if (!record || !record.passwordHash || !record.passwordSalt) {
      return null;
    }
    return this.buildLegacyExportPayload(record);
  }

  exportLegacyAccountForMigration(
    emailRaw: unknown,
    passwordRaw: unknown,
  ) {
    const email = normalizeEmail(emailRaw);
    const password = typeof passwordRaw === 'string' ? passwordRaw : '';
    if (!EMAIL_RE.test(email) || !password) {
      throw new AccountAuthError('Credenciais legadas inválidas.');
    }

    const userId = this.userIdByEmail.get(email);
    if (!userId) {
      throw new AccountAuthError('Conta legada não encontrada.');
    }
    const record = this.usersById.get(userId);
    if (!record || !record.passwordHash || !record.passwordSalt) {
      throw new AccountAuthError('Conta legada não encontrada.');
    }

    const candidate = hashPassword(password, record.passwordSalt);
    const expected = Buffer.from(record.passwordHash, 'hex');
    if (
      candidate.length !== expected.length ||
      !crypto.timingSafeEqual(candidate, expected)
    ) {
      throw new AccountAuthError('E-mail ou senha legados inválidos.');
    }

    return this.buildLegacyExportPayload(record);
  }

  private buildFriendSummary(
    viewerId: string,
    target: StoredUserRecord,
  ): FriendSummary {
    const viewer = this.usersById.get(viewerId);
    const isSelf = viewerId === target.id;
    const isFriend = Boolean(viewer && viewer.friends.includes(target.id));

    const canViewProfile =
      isSelf ||
      target.privacy.profileVisibility === 'everyone' ||
      (target.privacy.profileVisibility === 'friends' && isFriend);

    const canMessage =
      !isSelf &&
      (target.privacy.allowDirectMessages === 'everyone' ||
        (target.privacy.allowDirectMessages === 'friends' && isFriend));

    const pending = this.friendRequests.find(
      (r) =>
        (r.fromUserId === viewerId && r.toUserId === target.id) ||
        (r.fromUserId === target.id && r.toUserId === viewerId),
    );

    const thread = this.messages.filter(
      (m) =>
        (m.fromUserId === viewerId && m.toUserId === target.id) ||
        (m.fromUserId === target.id && m.toUserId === viewerId),
    );
    const lastMsg = thread.length > 0 ? thread[thread.length - 1] : null;

    const presenceStatus = this.computeEffectivePresence(target, viewerId);
    const isOnline = presenceStatus !== 'offline';
    const canExposeLastSeen =
      isSelf || (target.privacy.showActivityStatus && target.presenceStatus !== 'invisible');

    return {
      id: target.id,
      name: target.name,
      username: target.username,
      bio: canViewProfile ? target.bio : '',
      avatarUrl: target.avatarUrl,
      bannerUrl: canViewProfile ? target.bannerUrl : null,
      profileCustomization: target.profileCustomization,
      isOnline,
      presenceStatus,
      lastSeenAt: canExposeLastSeen ? target.lastSeenAt : null,
      isFriend,
      requestDirection: isFriend
        ? null
        : pending
          ? pending.fromUserId === viewerId
            ? 'outgoing'
            : 'incoming'
          : null,
      requestId: isFriend ? null : pending?.id ?? null,
      canViewProfile,
      canMessage,
      lastMessageAt: lastMsg?.createdAt ?? null,
      lastMessagePreview: lastMsg ? lastMsg.text.slice(0, 72) : null,
    };
  }

  getFriendRequestCounterpart(userId: string, requestId: string): string | null {
    const req = this.friendRequests.find((r) => r.id === requestId);
    if (!req) return null;
    if (req.fromUserId === userId) return req.toUserId;
    if (req.toUserId === userId) return req.fromUserId;
    return null;
  }

  getFriendsSnapshot(userId: string): FriendsSnapshot {
    const user = this.usersById.get(userId);
    if (!user) throw new AccountAuthError('Usuário não encontrado.');

    const friendIdSet = new Set(user.friends);
    const friends: FriendSummary[] = [];
    for (const fid of user.friends) {
      const f = this.usersById.get(fid);
      if (f) friends.push(this.buildFriendSummary(userId, f));
    }
    friends.sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0));

    const incomingRequests: FriendRequestRecord[] = [];
    const outgoingRequests: FriendRequestRecord[] = [];

    for (const req of this.friendRequests) {
      if (req.toUserId === userId && !friendIdSet.has(req.fromUserId)) {
        const sender = this.usersById.get(req.fromUserId);
        if (sender) {
          incomingRequests.push({
            ...req,
            user: this.buildFriendSummary(userId, sender),
          });
        }
      } else if (req.fromUserId === userId && !friendIdSet.has(req.toUserId)) {
        const recipient = this.usersById.get(req.toUserId);
        if (recipient) {
          outgoingRequests.push({
            ...req,
            user: this.buildFriendSummary(userId, recipient),
          });
        }
      }
    }

    return { friends, incomingRequests, outgoingRequests };
  }

  searchUsers(viewerId: string, query: string): FriendSummary[] {
    const q = query.trim().toLowerCase().replace(/^@/, '');
    if (!q) return [];

    const results: FriendSummary[] = [];
    for (const candidate of this.usersById.values()) {
      if (candidate.id === viewerId) continue;
      if (
        candidate.username.toLowerCase().includes(q) ||
        candidate.name.toLowerCase().includes(q)
      ) {
        results.push(this.buildFriendSummary(viewerId, candidate));
        if (results.length >= 20) break;
      }
    }
    return results;
  }

  sendFriendRequest(fromUserId: string, targetUserId: string): FriendsSnapshot {
    const sender = this.usersById.get(fromUserId);
    const target = this.usersById.get(targetUserId);
    if (!sender || !target) {
      throw new AccountValidationError('Usuário não encontrado.');
    }
    if (sender.id === target.id) {
      throw new AccountValidationError('Você não pode adicionar a si mesmo.');
    }
    if (sender.friends.includes(target.id)) {
      throw new AccountConflictError('Vocês já são amigos.');
    }
    if (target.privacy.allowFriendRequests === 'nobody') {
      throw new AccountPermissionError(
        'Este usuário desativou novas solicitações de amizade.',
      );
    }

    const existing = this.friendRequests.find(
      (r) =>
        (r.fromUserId === sender.id && r.toUserId === target.id) ||
        (r.fromUserId === target.id && r.toUserId === sender.id),
    );
    if (existing) {
      if (existing.fromUserId === target.id) {
        // Mutual request automatically accepts
        return this.respondFriendRequest(sender.id, existing.id, 'accept');
      }
      return this.getFriendsSnapshot(sender.id);
    }

    this.friendRequests.push({
      id: `freq-${crypto.randomUUID().slice(0, 12)}`,
      fromUserId: sender.id,
      toUserId: target.id,
      createdAt: Date.now(),
    });
    this.persistToDisk();

    this.createNotification({
      userId: target.id,
      type: 'friend_request',
      title: `Novo pedido de amizade de ${sender.name}`,
      description: `@${sender.username} quer adicionar você aos amigos.`,
      actionType: 'friends',
      actionTargetId: sender.id,
    });

    return this.getFriendsSnapshot(sender.id);
  }

  respondFriendRequest(
    userId: string,
    requestId: string,
    action: 'accept' | 'decline' | 'cancel',
  ): FriendsSnapshot {
    const idx = this.friendRequests.findIndex((r) => r.id === requestId);
    if (idx === -1) {
      throw new AccountValidationError('Solicitação não encontrada.');
    }
    const req = this.friendRequests[idx];
    if (action === 'cancel' && req.fromUserId !== userId) {
      throw new AccountPermissionError('Apenas quem enviou pode cancelar.');
    }
    if ((action === 'accept' || action === 'decline') && req.toUserId !== userId) {
      throw new AccountPermissionError(
        'Apenas o destinatário pode responder a esta solicitação.',
      );
    }

    this.friendRequests.splice(idx, 1);

    if (action === 'accept') {
      const fromUser = this.usersById.get(req.fromUserId);
      const toUser = this.usersById.get(req.toUserId);
      if (fromUser && toUser) {
        if (!fromUser.friends.includes(toUser.id)) {
          fromUser.friends.push(toUser.id);
        }
        if (!toUser.friends.includes(fromUser.id)) {
          toUser.friends.push(fromUser.id);
        }
        this.createNotification({
          userId: fromUser.id,
          type: 'friend_accepted',
          title: `${toUser.name} aceitou seu pedido`,
          description: `Vocês agora são amigos e já podem conversar pelo chat.`,
          actionType: 'friends',
          actionTargetId: toUser.id,
        });
      }
    }

    this.persistToDisk();
    return this.getFriendsSnapshot(userId);
  }

  removeFriend(userId: string, friendId: string): FriendsSnapshot {
    const user = this.usersById.get(userId);
    const friend = this.usersById.get(friendId);
    if (!user) throw new AccountAuthError('Usuário não encontrado.');

    user.friends = user.friends.filter((id) => id !== friendId);
    if (friend) {
      friend.friends = friend.friends.filter((id) => id !== userId);
    }
    this.persistToDisk();
    return this.getFriendsSnapshot(userId);
  }

  getPublicProfileByUsername(
    viewerId: string,
    username: string,
  ): FriendSummary {
    const clean = sanitizeUsername(username, '');
    const targetId = this.userIdByUsername.get(clean);
    const target = targetId ? this.usersById.get(targetId) : undefined;
    if (!target) {
      throw new AccountValidationError('Perfil não encontrado.');
    }
    return this.buildFriendSummary(viewerId, target);
  }

  getChatMessages(userId: string, peerId: string): {
    peer: FriendSummary;
    messages: DirectMessage[];
  } {
    if (!this.usersById.has(userId)) {
      throw new AccountAuthError('Sessão não autenticada.');
    }
    const peerRecord = this.usersById.get(peerId);
    if (!peerRecord) {
      throw new AccountValidationError('Conversa não encontrada.');
    }
    const peer = this.buildFriendSummary(userId, peerRecord);
    const thread = this.messages
      .filter(
        (m) =>
          (m.fromUserId === userId && m.toUserId === peerId) ||
          (m.fromUserId === peerId && m.toUserId === userId),
      )
      .slice(-200);
    return { peer, messages: thread };
  }

  sendChatMessage(
    fromUserId: string,
    toUserId: string,
    rawText: unknown,
  ): DirectMessage {
    const sender = this.usersById.get(fromUserId);
    const recipient = this.usersById.get(toUserId);
    if (!sender || !recipient) {
      throw new AccountValidationError('Destinatário não encontrado.');
    }
    if (sender.id === recipient.id) {
      throw new AccountValidationError('Não é possível enviar mensagem para si mesmo.');
    }
    const isFriend = recipient.friends.includes(sender.id);
    if (
      recipient.privacy.allowDirectMessages === 'nobody' ||
      (recipient.privacy.allowDirectMessages === 'friends' && !isFriend)
    ) {
      throw new AccountPermissionError(
        'As configurações de privacidade deste usuário permitem mensagens apenas de amigos.',
      );
    }

    const text =
      typeof rawText === 'string' ? rawText.trim().slice(0, 1000) : '';
    if (!text) {
      throw new AccountValidationError('Digite uma mensagem antes de enviar.');
    }

    const msg: DirectMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 12)}`,
      fromUserId,
      toUserId,
      text,
      createdAt: Date.now(),
    };
    this.messages.push(msg);
    this.persistMessagesToDisk();

    if (!this.isMessageNotificationSilenced(recipient.id, sender.id)) {
      this.createNotification({
        userId: recipient.id,
        type: 'message',
        title: `Mensagem de ${sender.name}`,
        description: text.slice(0, 120),
        actionType: 'chat',
        actionTargetId: sender.id,
      });
    }

    return msg;
  }

  // --- Notifications & Silencing ---

  isMessageNotificationSilenced(
    recipientId: string,
    senderId: string,
    now = Date.now(),
  ): boolean {
    const record = this.usersById.get(recipientId);
    if (!record) return true;
    const settings = record.notificationSettings;
    if (!settings.enableMessages) return true;
    if (settings.muteAllUntil !== null && settings.muteAllUntil > now) {
      return true;
    }
    if (settings.mutedPeerIds.includes(senderId)) return true;
    return false;
  }

  getLatestNotificationForUser(userId: string): UserNotification | null {
    const list = this.notificationsByUser.get(userId);
    return list && list.length > 0 ? list[0] : null;
  }

  createNotification(input: {
    userId: string;
    type: NotificationType;
    title: string;
    description: string;
    dedupKey?: string;
    actionType?: NotificationActionType;
    actionTargetId?: string | null;
  }): UserNotification | null {
    if (!this.usersById.has(input.userId)) return null;
    const list = this.notificationsByUser.get(input.userId) ?? [];
    if (
      input.dedupKey &&
      list.some((existing) => existing.dedupKey === input.dedupKey)
    ) {
      return null;
    }

    const notification: UserNotification = {
      id: `ntf-${crypto.randomUUID().slice(0, 12)}`,
      userId: input.userId,
      type: input.type,
      title: input.title.trim().slice(0, 120),
      description: input.description.trim().slice(0, 260),
      createdAt: Date.now(),
      read: false,
      ...(input.dedupKey ? { dedupKey: input.dedupKey } : {}),
      ...(input.actionType ? { actionType: input.actionType } : {}),
      ...(input.actionTargetId !== undefined
        ? { actionTargetId: input.actionTargetId }
        : {}),
    };

    const nextList = [notification, ...list].slice(0, 200);
    this.notificationsByUser.set(input.userId, nextList);
    this.persistNotificationsToDisk();
    return notification;
  }

  /**
   * Removes ONLY notifications older than the user's configured autoCleanInterval.
   * Never touches chat messages, friendships, or any other user data.
   */
  pruneExpiredNotificationsForUser(
    userId: string,
    now: number = Date.now(),
  ): { removedCount: number; unreadCount: number } {
    const record = this.usersById.get(userId);
    if (!record) {
      return { removedCount: 0, unreadCount: 0 };
    }
    const maxAgeMs = getNotificationAutoCleanMs(
      record.notificationSettings.autoCleanInterval,
    );
    const list = this.notificationsByUser.get(userId) ?? [];
    if (!maxAgeMs || list.length === 0) {
      return {
        removedCount: 0,
        unreadCount: list.filter((n) => !n.read).length,
      };
    }
    const cutoff = now - maxAgeMs;
    const kept = list.filter((n) => n.createdAt >= cutoff);
    const removedCount = list.length - kept.length;
    if (removedCount > 0) {
      this.notificationsByUser.set(userId, kept);
      this.persistNotificationsToDisk();
    }
    return {
      removedCount,
      unreadCount: kept.filter((n) => !n.read).length,
    };
  }

  pruneExpiredNotificationsAllUsers(
    now: number = Date.now(),
  ): Array<{ userId: string; removedCount: number; unreadCount: number }> {
    const affected: Array<{
      userId: string;
      removedCount: number;
      unreadCount: number;
    }> = [];
    let anyChanged = false;
    for (const [userId, record] of this.usersById.entries()) {
      const maxAgeMs = getNotificationAutoCleanMs(
        record.notificationSettings.autoCleanInterval,
      );
      if (!maxAgeMs) continue;
      const list = this.notificationsByUser.get(userId);
      if (!list || list.length === 0) continue;
      const cutoff = now - maxAgeMs;
      const kept = list.filter((n) => n.createdAt >= cutoff);
      const removedCount = list.length - kept.length;
      if (removedCount > 0) {
        this.notificationsByUser.set(userId, kept);
        anyChanged = true;
        affected.push({
          userId,
          removedCount,
          unreadCount: kept.filter((n) => !n.read).length,
        });
      }
    }
    if (anyChanged) {
      this.persistNotificationsToDisk();
    }
    return affected;
  }

  getNotificationsSnapshot(userId: string): {
    notifications: UserNotification[];
    unreadCount: number;
    settings: NotificationSettings;
  } {
    const record = this.usersById.get(userId);
    if (!record) {
      throw new AccountAuthError('Usuário não encontrado.');
    }
    this.pruneExpiredNotificationsForUser(userId);
    const list = this.notificationsByUser.get(userId) ?? [];
    const unreadCount = list.filter((n) => !n.read).length;
    return {
      notifications: list,
      unreadCount,
      settings: record.notificationSettings,
    };
  }

  updateNotificationSettings(
    userId: string,
    input: unknown,
  ): NotificationSettings {
    const record = this.usersById.get(userId);
    if (!record) {
      throw new AccountAuthError('Usuário não encontrado.');
    }
    record.notificationSettings = sanitizeNotificationSettings(
      input,
      record.notificationSettings,
    );
    this.persistToDisk();
    this.pruneExpiredNotificationsForUser(userId);
    return record.notificationSettings;
  }

  markNotificationRead(
    userId: string,
    notificationId: string,
  ): { unreadCount: number } {
    if (!this.usersById.has(userId)) {
      throw new AccountAuthError('Usuário não encontrado.');
    }
    const list = this.notificationsByUser.get(userId) ?? [];
    let changed = false;
    for (const item of list) {
      if (item.id === notificationId && !item.read) {
        item.read = true;
        changed = true;
      }
    }
    if (changed) {
      this.persistNotificationsToDisk();
    }
    return { unreadCount: list.filter((n) => !n.read).length };
  }

  markAllNotificationsRead(userId: string): { unreadCount: number } {
    if (!this.usersById.has(userId)) {
      throw new AccountAuthError('Usuário não encontrado.');
    }
    const list = this.notificationsByUser.get(userId) ?? [];
    let changed = false;
    for (const item of list) {
      if (!item.read) {
        item.read = true;
        changed = true;
      }
    }
    if (changed) {
      this.persistNotificationsToDisk();
    }
    return { unreadCount: 0 };
  }

  clearNotifications(userId: string): { unreadCount: number } {
    if (!this.usersById.has(userId)) {
      throw new AccountAuthError('Usuário não encontrado.');
    }
    this.notificationsByUser.set(userId, []);
    this.persistNotificationsToDisk();
    return { unreadCount: 0 };
  }

  // --- Official Announcements & Updates ---

  private sanitizeStringList(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    return raw
      .map((item) => (typeof item === 'string' ? item.trim().slice(0, 200) : ''))
      .filter(Boolean)
      .slice(0, 30);
  }

  getPublishedAnnouncements(): OfficialAnnouncement[] {
    return this.announcements
      .filter((a) => a.status === 'published')
      .sort((a, b) => (b.publishedAt ?? b.createdAt) - (a.publishedAt ?? a.createdAt));
  }

  getAllAnnouncementsForAdmin(): OfficialAnnouncement[] {
    return [...this.announcements].sort(
      (a, b) => (b.publishedAt ?? b.updatedAt) - (a.publishedAt ?? a.updatedAt),
    );
  }

  mergeExternalAnnouncements(list: OfficialAnnouncement[]): OfficialAnnouncement[] {
    const byId = new Map<string, OfficialAnnouncement>();
    for (const item of this.announcements) {
      byId.set(item.id, item);
    }
    for (const item of list) {
      byId.set(item.id, item);
    }
    this.announcements = Array.from(byId.values()).sort(
      (a, b) => (b.publishedAt ?? b.updatedAt) - (a.publishedAt ?? a.updatedAt),
    );
    return this.getAllAnnouncementsForAdmin();
  }

  createAnnouncement(
    adminUserId: string,
    input: {
      version?: unknown;
      title?: unknown;
      summary?: unknown;
      features?: unknown;
      improvements?: unknown;
      fixes?: unknown;
      status?: unknown;
      publishNow?: unknown;
    },
    options?: { verifiedOwner?: boolean },
  ): {
    announcement: OfficialAnnouncement;
    deliveredNotifications: UserNotification[];
  } {
    const admin = this.usersById.get(adminUserId);
    const authorized =
      Boolean(options?.verifiedOwner) || this.isAdminUser(adminUserId);
    if (!admin || !authorized) {
      throw new AccountPermissionError(
        'Apenas o proprietário autorizado pode gerenciar comunicados.',
      );
    }

    const version =
      typeof input.version === 'string' && input.version.trim()
        ? input.version.trim().slice(0, 24)
        : '';
    const title =
      typeof input.title === 'string' && input.title.trim()
        ? input.title.trim().slice(0, 140)
        : '';
    const summary =
      typeof input.summary === 'string' ? input.summary.trim().slice(0, 500) : '';

    if (!version || !title) {
      throw new AccountValidationError(
        'Informe a versão e o título da atualização.',
      );
    }

    const now = Date.now();
    const status: AnnouncementStatus =
      input.status === 'published' || input.publishNow === true
        ? 'published'
        : 'draft';

    const ann: OfficialAnnouncement = {
      id: `ann-${crypto.randomUUID().slice(0, 12)}`,
      version,
      title,
      summary,
      features: this.sanitizeStringList(input.features),
      improvements: this.sanitizeStringList(input.improvements),
      fixes: this.sanitizeStringList(input.fixes),
      status,
      createdAt: now,
      updatedAt: now,
      publishedAt: status === 'published' ? now : null,
      createdByUserId: admin.id,
      createdByName: admin.name,
    };

    this.announcements.unshift(ann);
    this.persistAnnouncementsToDisk();

    const deliveredNotifications =
      ann.status === 'published'
        ? this.deliverAnnouncementNotifications(ann)
        : [];

    return { announcement: ann, deliveredNotifications };
  }

  updateAnnouncement(
    adminUserId: string,
    announcementId: string,
    input: {
      version?: unknown;
      title?: unknown;
      summary?: unknown;
      features?: unknown;
      improvements?: unknown;
      fixes?: unknown;
    },
    options?: { verifiedOwner?: boolean },
  ): OfficialAnnouncement {
    const authorized =
      Boolean(options?.verifiedOwner) || this.isAdminUser(adminUserId);
    if (!authorized) {
      throw new AccountPermissionError(
        'Apenas o proprietário autorizado pode editar comunicados.',
      );
    }
    const ann = this.announcements.find((a) => a.id === announcementId);
    if (!ann) {
      throw new AccountValidationError('Comunicado não encontrado.');
    }

    if (typeof input.version === 'string' && input.version.trim()) {
      ann.version = input.version.trim().slice(0, 24);
    }
    if (typeof input.title === 'string' && input.title.trim()) {
      ann.title = input.title.trim().slice(0, 140);
    }
    if (typeof input.summary === 'string') {
      ann.summary = input.summary.trim().slice(0, 500);
    }
    if (input.features !== undefined) {
      ann.features = this.sanitizeStringList(input.features);
    }
    if (input.improvements !== undefined) {
      ann.improvements = this.sanitizeStringList(input.improvements);
    }
    if (input.fixes !== undefined) {
      ann.fixes = this.sanitizeStringList(input.fixes);
    }
    ann.updatedAt = Date.now();
    this.persistAnnouncementsToDisk();
    return ann;
  }

  publishAnnouncement(
    adminUserId: string,
    announcementId: string,
    options?: { verifiedOwner?: boolean },
  ): {
    announcement: OfficialAnnouncement;
    deliveredNotifications: UserNotification[];
  } {
    const authorized =
      Boolean(options?.verifiedOwner) || this.isAdminUser(adminUserId);
    if (!authorized) {
      throw new AccountPermissionError(
        'Apenas o proprietário autorizado pode publicar atualizações.',
      );
    }
    const ann = this.announcements.find((a) => a.id === announcementId);
    if (!ann) {
      throw new AccountValidationError('Comunicado não encontrado.');
    }

    const now = Date.now();
    ann.status = 'published';
    if (!ann.publishedAt) {
      ann.publishedAt = now;
    }
    ann.updatedAt = now;
    this.persistAnnouncementsToDisk();

    const deliveredNotifications = this.deliverAnnouncementNotifications(ann);
    return { announcement: ann, deliveredNotifications };
  }

  deleteAnnouncement(
    adminUserId: string,
    announcementId: string,
    options?: { verifiedOwner?: boolean },
  ): void {
    const authorized =
      Boolean(options?.verifiedOwner) || this.isAdminUser(adminUserId);
    if (!authorized) {
      throw new AccountPermissionError(
        'Apenas o proprietário autorizado pode excluir comunicados.',
      );
    }
    const idx = this.announcements.findIndex((a) => a.id === announcementId);
    if (idx === -1) {
      throw new AccountValidationError('Comunicado não encontrado.');
    }
    this.announcements.splice(idx, 1);
    this.persistAnnouncementsToDisk();
  }

  deleteAnnouncementDraft(
    adminUserId: string,
    announcementId: string,
    options?: { verifiedOwner?: boolean },
  ): void {
    this.deleteAnnouncement(adminUserId, announcementId, options);
  }

  private deliverAnnouncementNotifications(
    ann: OfficialAnnouncement,
  ): UserNotification[] {
    const delivered: UserNotification[] = [];
    const dedupKey = `announcement:${ann.id}`;
    const desc =
      ann.summary ||
      `Confira as novidades, melhorias e correções da versão ${ann.version}.`;

    for (const user of this.usersById.values()) {
      const created = this.createNotification({
        userId: user.id,
        type: 'app_update',
        title: ann.title,
        description: desc,
        dedupKey,
        actionType: 'announcement',
        actionTargetId: ann.id,
      });
      if (created) {
        delivered.push(created);
      }
    }
    return delivered;
  }

  private hashSessionToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  private toPublicSessionInfo(
    record: StoredSessionRecord,
    currentSessionId?: string | null,
  ): PublicSessionInfo {
    return {
      id: record.id,
      persistent: record.persistent,
      deviceLabel: record.deviceLabel,
      createdAt: record.createdAt,
      lastUsedAt: record.lastUsedAt,
      expiresAt: record.expiresAt,
      isCurrent: Boolean(currentSessionId && record.id === currentSessionId),
    };
  }

  createSession(
    userId: string,
    options?: {
      keepSignedIn?: boolean;
      userAgent?: string | null;
      ttlMs?: number;
    },
  ): { token: string; session: PublicSessionInfo } {
    if (!this.usersById.has(userId)) {
      throw new AccountAuthError('Usuário não encontrado.');
    }
    const persistent = Boolean(options?.keepSignedIn);
    const now = Date.now();
    const ttlMs =
      typeof options?.ttlMs === 'number' &&
      Number.isFinite(options.ttlMs) &&
      options.ttlMs > 0
        ? options.ttlMs
        : persistent
          ? PERSISTENT_SESSION_TTL_MS
          : EPHEMERAL_SESSION_TTL_MS;

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = this.hashSessionToken(rawToken);
    const record: StoredSessionRecord = {
      id: `ses-${crypto.randomUUID().slice(0, 12)}`,
      userId,
      tokenHash,
      persistent,
      deviceLabel: summarizeUserAgent(options?.userAgent),
      createdAt: now,
      lastUsedAt: now,
      expiresAt: now + ttlMs,
    };

    // Enforce bounded per-user session count by pruning oldest inactive sessions
    const existingForUser = Array.from(this.sessionsByHash.values())
      .filter((s) => s.userId === userId)
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    if (existingForUser.length >= MAX_SESSIONS_PER_USER) {
      for (const old of existingForUser.slice(MAX_SESSIONS_PER_USER - 1)) {
        this.sessionsByHash.delete(old.tokenHash);
        this.sessionsById.delete(old.id);
      }
    }

    this.sessionsByHash.set(tokenHash, record);
    this.sessionsById.set(record.id, record);
    this.persistSessionsToDisk();

    return {
      token: rawToken,
      session: this.toPublicSessionInfo(record, record.id),
    };
  }

  createSessionToken(userId: string, ttlMs = PERSISTENT_SESSION_TTL_MS): string {
    return this.createSession(userId, { keepSignedIn: true, ttlMs }).token;
  }

  verifySession(
    token: string | null | undefined,
  ): { userId: string; sessionId: string; persistent: boolean } | null {
    if (!token || typeof token !== 'string') return null;
    const trimmed = token.trim();
    if (!trimmed || trimmed.length > 256) return null;

    const tokenHash = this.hashSessionToken(trimmed);
    const record = this.sessionsByHash.get(tokenHash);
    if (!record) return null;

    const now = Date.now();
    if (record.expiresAt <= now || !this.usersById.has(record.userId)) {
      this.sessionsByHash.delete(tokenHash);
      this.sessionsById.delete(record.id);
      this.persistSessionsToDisk();
      return null;
    }

    const baseTtlMs = record.persistent
      ? PERSISTENT_SESSION_TTL_MS
      : EPHEMERAL_SESSION_TTL_MS;
    const remainingMs = record.expiresAt - now;
    const shouldRenewTtl = remainingMs < baseTtlMs * 0.5;
    const shouldPersistTouch = shouldRenewTtl || now - record.lastUsedAt > 5 * 60_000;
    record.lastUsedAt = now;
    if (shouldRenewTtl) {
      record.expiresAt = now + baseTtlMs;
    }
    if (shouldPersistTouch) {
      this.persistSessionsToDisk();
    }

    return {
      userId: record.userId,
      sessionId: record.id,
      persistent: record.persistent,
    };
  }

  verifySessionToken(token: string | null | undefined): string | null {
    return this.verifySession(token)?.userId ?? null;
  }

  listUserSessions(
    userId: string,
    currentSessionId?: string | null,
  ): PublicSessionInfo[] {
    const now = Date.now();
    return Array.from(this.sessionsByHash.values())
      .filter((s) => s.userId === userId && s.expiresAt > now)
      .sort((a, b) => {
        if (a.id === currentSessionId) return -1;
        if (b.id === currentSessionId) return 1;
        return b.lastUsedAt - a.lastUsedAt;
      })
      .map((s) => this.toPublicSessionInfo(s, currentSessionId));
  }

  revokeSessionByToken(
    token: string | null | undefined,
  ): { userId: string; sessionId: string; remainingSessions: number } | null {
    if (!token || typeof token !== 'string') return null;
    const tokenHash = this.hashSessionToken(token.trim());
    const existing = this.sessionsByHash.get(tokenHash);
    if (!existing) return null;

    this.sessionsByHash.delete(tokenHash);
    this.sessionsById.delete(existing.id);
    this.persistSessionsToDisk();

    const now = Date.now();
    const remainingSessions = Array.from(this.sessionsByHash.values()).filter(
      (s) => s.userId === existing.userId && s.expiresAt > now,
    ).length;

    return {
      userId: existing.userId,
      sessionId: existing.id,
      remainingSessions,
    };
  }

  revokeSessionById(
    userId: string,
    sessionId: string,
  ): { revoked: boolean; remainingSessions: number } {
    const target = this.sessionsById.get(sessionId);
    if (!target || target.userId !== userId) {
      return { revoked: false, remainingSessions: this.listUserSessions(userId).length };
    }
    this.sessionsByHash.delete(target.tokenHash);
    this.sessionsById.delete(target.id);
    this.persistSessionsToDisk();
    return {
      revoked: true,
      remainingSessions: this.listUserSessions(userId).length,
    };
  }

  revokeOtherSessions(userId: string, currentSessionId: string | null): number {
    let revokedCount = 0;
    for (const s of Array.from(this.sessionsByHash.values())) {
      if (s.userId === userId && s.id !== currentSessionId) {
        this.sessionsByHash.delete(s.tokenHash);
        this.sessionsById.delete(s.id);
        revokedCount += 1;
      }
    }
    if (revokedCount > 0) {
      this.persistSessionsToDisk();
    }
    return revokedCount;
  }
}
