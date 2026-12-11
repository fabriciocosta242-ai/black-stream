export type StreamQuality = '480p' | '720p' | '1080p' | '1440p' | '2160p';
export type StreamFps = 30 | 60 | 90 | 120;
export type HardwareAccelerationMode = 'auto' | 'enabled' | 'disabled';
export type SupportedVideoCodec = 'h264' | 'h265' | 'vp8' | 'vp9' | 'av1';
export type DesktopCaptureEngine = 'wgc' | 'dxgi';
export type DesktopPerformanceMode = 'auto' | 'manual';
export type DesktopCodecPreference = 'auto' | 'h264' | 'h265' | 'vp9' | 'av1';

export interface DesktopPerformanceProfile {
  mode: DesktopPerformanceMode;
  captureEngine: DesktopCaptureEngine;
  preferredCodec: DesktopCodecPreference;
  quality: StreamQuality;
  fps: StreamFps;
  bitrateMode: 'auto' | 'manual';
  manualBitrateMbps: number;
  hardwareAcceleration: HardwareAccelerationMode;
}

export interface QualityPresetConfig {
  label: StreamQuality;
  width: number;
  height: number;
  bitrate30: number;
  bitrate60: number;
  bitrate90: number;
  bitrate120: number;
}

export const MIN_MANUAL_BITRATE_MBPS = 3;
export const MAX_MANUAL_BITRATE_MBPS = 40;
export const MAX_DESKTOP_MANUAL_BITRATE_MBPS = 80;

export const QUALITY_PRESETS: Record<StreamQuality, QualityPresetConfig> = {
  '480p': {
    label: '480p',
    width: 854,
    height: 480,
    bitrate30: 900_000,
    bitrate60: 1_400_000,
    bitrate90: 1_900_000,
    bitrate120: 2_300_000,
  },
  '720p': {
    label: '720p',
    width: 1280,
    height: 720,
    bitrate30: 2_000_000,
    bitrate60: 5_000_000,
    bitrate90: 6_500_000,
    bitrate120: 8_000_000,
  },
  '1080p': {
    label: '1080p',
    width: 1920,
    height: 1080,
    bitrate30: 4_000_000,
    bitrate60: 9_000_000,
    bitrate90: 12_000_000,
    bitrate120: 15_000_000,
  },
  '1440p': {
    label: '1440p',
    width: 2560,
    height: 1440,
    bitrate30: 8_000_000,
    bitrate60: 14_000_000,
    bitrate90: 18_500_000,
    bitrate120: 24_000_000,
  },
  '2160p': {
    label: '2160p',
    width: 3840,
    height: 2160,
    bitrate30: 16_000_000,
    bitrate60: 28_000_000,
    bitrate90: 38_000_000,
    bitrate120: 50_000_000,
  },
};

export function formatStreamQualityLabel(quality: StreamQuality): string {
  if (quality === '2160p') return '4K';
  if (quality === '1440p') return '2K';
  return quality;
}

export type BlackBoostMode = 'economic' | 'balanced' | 'high' | 'custom';

export interface BlackBoostConfig {
  mode: BlackBoostMode;
  customMaxMbps: number;
}

export interface BlackBoostTelemetry {
  mode: BlackBoostMode;
  enabled: boolean;
  baseTargetBitrateBps: number;
  effectiveTargetBitrateBps: number;
  actualSendBitrateBps: number | null;
  estimatedUploadCapacityBps: number | null;
  safeHeadroomBps: number | null;
  boostScale: number;
  cappedBy:
    | 'none'
    | 'visual-ceiling'
    | 'upload-capacity'
    | 'custom-cap'
    | 'encoder-load'
    | 'congestion';
  bottleneck: OriginBottleneck;
  statusLabel: string;
}

export interface VideoRecoveryEvent {
  id: string;
  timestamp: number;
  target: 'viewer' | 'preview';
  cause: string;
  action: 'play' | 'reattach' | 're-enable' | 'resubscribe' | 'track-unmute';
  status: 'recovered' | 'retrying' | 'waiting-host';
  recoveredAt: number | null;
  durationMs: number | null;
}

export function getBitrateForPreset(
  quality: StreamQuality,
  fps: StreamFps,
): number {
  const preset = QUALITY_PRESETS[quality];
  if (fps === 120) return preset.bitrate120;
  if (fps === 90) return preset.bitrate90;
  if (fps === 60) return preset.bitrate60;
  return preset.bitrate30;
}

export function resolveTargetBitrateBps(
  quality: StreamQuality,
  fps: StreamFps,
  manualBitrateMbps?: number | null,
  maxManualBitrateMbps: number = MAX_MANUAL_BITRATE_MBPS,
): number {
  if (
    typeof manualBitrateMbps === 'number' &&
    Number.isFinite(manualBitrateMbps)
  ) {
    const safeCap = Math.max(MIN_MANUAL_BITRATE_MBPS, Math.round(maxManualBitrateMbps));
    const clampedMbps = Math.min(
      safeCap,
      Math.max(MIN_MANUAL_BITRATE_MBPS, Math.round(manualBitrateMbps)),
    );
    return clampedMbps * 1_000_000;
  }
  return getBitrateForPreset(quality, fps);
}

export interface OriginAudioTelemetry {
  codec: string | null;
  bitrateBps: number | null;
  sampleRate: number | null;
  channelCount: number | null;
  trackState: 'live' | 'ended' | 'unknown';
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  voiceIsolation: boolean | null;
  audioLevel: number | null;
  clippingDetected: boolean | null;
  packetLossRate: number | null;
  jitterMs: number | null;
  displaySurface: 'browser' | 'window' | 'monitor' | 'unknown';
}

export type OriginBottleneck =
  | 'none'
  | 'capture'
  | 'cpu-encode'
  | 'gpu-encode'
  | 'network'
  | 'unknown';

export interface QualityLimitationDurations {
  none: number;
  cpu: number;
  bandwidth: number;
  other: number;
}

export interface AdaptiveEncoderQueueItem {
  codec: string;
  scalabilityMode?: string;
  expectedHardware: boolean;
  reason: 'confirmed-hw' | 'probe-hw' | 'software-safe';
}

export interface AdaptiveEncoderCandidateScore {
  codec: string;
  scalabilityMode?: string;
  samples: number;
  avgEncodeFps: number;
  avgEncodeTimeMs: number;
  avgMediaSourceFps: number;
  hwSamples: number;
  swSamples: number;
  unknownSamples: number;
  cpuLimitationSamples: number;
  stallSamples: number;
  score: number;
}

export interface AdaptiveEncoderSwitchEvent {
  timestamp: number;
  action: 'initial-publish' | 'switch' | 'rollback' | 'recovery';
  fromCodec: string | null;
  toCodec: string;
  reason: string;
  outcome: 'published' | 'recovered' | 'failed';
  error?: string | null;
}

export interface AdaptiveEncoderObservability {
  availableCandidateCodecs: string[];
  codecQueue: AdaptiveEncoderQueueItem[];
  initialCodec: string | null;
  currentCodec: string | null;
  bestMeasuredCodec: string | null;
  bestMeasuredScore: number | null;
  attemptsUsed: number;
  maxSwitchAttempts: number;
  cooldownMs: number;
  cooldownRemainingMs: number;
  lockedToBest: boolean;
  lastDecisionAction: 'keep' | 'switch' | 'rollback' | null;
  lastDecisionReason: string | null;
  candidateScores: AdaptiveEncoderCandidateScore[];
  switchHistory: AdaptiveEncoderSwitchEvent[];
  preferredFmtpLines?: Record<string, string[]>;
  codecPreferencesApplied?: boolean | null;
  codecPreferencesError?: string | null;
  scalabilityModeRejected?: boolean | null;
}

export interface OriginEncoderTelemetry {
  sourceWidth: number | null;
  sourceHeight: number | null;
  captureFps: number | null;
  trackSettingsFps?: number | null;
  trackCapabilitiesMaxFps?: number | null;
  trackConstraintsMaxFps?: number | null;
  mediaSourceFps?: number | null;
  encodedWidth: number | null;
  encodedHeight: number | null;
  encodeFps: number | null;
  sentFps: number | null;
  bitrateBps: number | null;
  framesDropped: number | null;
  encodeTimeMs?: number | null;
  codec: string | null;
  encoderMode: 'hardware' | 'software' | 'unknown';
  encoderImplementation?: string | null;
  qualityLimitationReason: string | null;
  qualityLimitationDurations?: QualityLimitationDurations | null;
  bottleneck?: OriginBottleneck;
  audio?: OriginAudioTelemetry | null;
  adaptiveEncoder?: AdaptiveEncoderObservability | null;
  blackBoost?: BlackBoostTelemetry | null;
}

export type StreamTransport = 'livekit' | 'p2p';
export type PreferredStreamTransport = 'auto' | 'livekit' | 'p2p';
export type StreamTransportReason =
  | 'primary'
  | 'livekit-bandwidth-exceeded'
  | 'livekit-unavailable'
  | 'livekit-unconfigured'
  | 'manual-p2p-test';

export interface P2PIceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type TurnConfigSource = 'none' | 'static' | 'hmac' | 'rest';

export interface P2PSignalingBootstrap {
  channelId: string;
  signalingProvider: 'supabase-realtime' | 'backend-ws' | 'hybrid-dual';
  peerId: string;
  peerRole: 'host' | 'viewer';
  signalingToken: string;
  iceServers: P2PIceServerConfig[];
  hasTurn: boolean;
  hasTurnTls443?: boolean;
  turnSource?: TurnConfigSource;
  turnNotice: string | null;
}

export type StreamMode = 'friends' | 'guest-private';
export type P2PConnectionPath = 'direct-stun' | 'turn-relay' | 'unknown';

export interface PublicStream {
  roomName: string;
  title: string;
  hostName: string;
  hostUserId?: string | null;
  quality: StreamQuality;
  fps: StreamFps;
  actualWidth: number | null;
  actualHeight: number | null;
  actualFps: number | null;
  hasTabAudio: boolean;
  displaySurface: 'browser' | 'window' | 'monitor' | 'unknown';
  viewerCount: number;
  startedAt: number;
  streamMode?: StreamMode;
  isOwnStream?: boolean;
  isPrivate?: boolean;
  inviteExpiresAt?: number | null;
  inviteRevoked?: boolean;
  transport?: StreamTransport;
  transportReason?: StreamTransportReason;
  originDiagnostics?: OriginEncoderTelemetry | null;
}

export interface ConfigStatus {
  configured: boolean;
  missing: string[];
  p2pAvailable?: boolean;
  hasTurn?: boolean;
  hasTurnTls443?: boolean;
  turnSource?: TurnConfigSource;
  livekitStatus?: 'ok' | 'bandwidth-exceeded' | 'unavailable' | 'unconfigured' | 'unknown';
  hasSupabaseAuthConfig?: boolean;
}

export interface DesktopAppSettings {
  launchAtLogin: boolean;
  startMinimized: boolean;
  closeToTray: boolean;
  minimizeToTray: boolean;
}

export interface StartStreamRequest {
  title?: string;
  hostName?: string;
  quality: StreamQuality;
  fps: StreamFps;
  isPrivate?: boolean;
  preferredTransport?: PreferredStreamTransport;
  inviteExpiresInMinutes?: number | null;
  actualWidth?: number | null;
  actualHeight?: number | null;
  actualFps?: number | null;
  hasTabAudio?: boolean;
  displaySurface?: 'browser' | 'window' | 'monitor' | 'unknown';
  originDiagnostics?: OriginEncoderTelemetry | null;
}

export interface StartStreamResponse {
  wsUrl: string;
  token: string;
  hostSecret: string;
  hostIdentity: string;
  streamMode?: StreamMode;
  accessCode?: string;
  inviteCode?: string;
  inviteExpiresAt?: number | null;
  guestSessionToken?: string;
  transport?: StreamTransport;
  transportReason?: StreamTransportReason;
  p2p?: P2PSignalingBootstrap;
  stream: PublicStream;
}

export interface RejoinStreamResponse {
  wsUrl: string;
  token: string;
  hostIdentity: string;
  streamMode?: StreamMode;
  accessCode?: string;
  inviteCode?: string;
  inviteExpiresAt?: number | null;
  transport?: StreamTransport;
  transportReason?: StreamTransportReason;
  p2p?: P2PSignalingBootstrap;
  stream: PublicStream;
}

export interface ConnectedStreamViewer {
  viewerIdentity: string;
  displayName: string;
  principalType: 'user' | 'guest';
  joinedAt: number;
}

export interface StreamHeartbeatResponse {
  stream: PublicStream;
  connectedViewers?: ConnectedStreamViewer[];
}

export interface GuestInviteActionResponse {
  ok: boolean;
  roomName: string;
  inviteCode: string | null;
  inviteRevoked: boolean;
  inviteExpiresAt: number | null;
  revokedViewerCount?: number;
}

export interface AdminStreamDiagnosticItem {
  roomName: string;
  title: string;
  hostName: string;
  streamMode: StreamMode;
  isLiveConfirmed: boolean;
  transport: StreamTransport;
  transportReason: StreamTransportReason;
  p2pConnectionPath: P2PConnectionPath;
  viewerCount: number;
  quality: StreamQuality;
  fps: StreamFps;
  hasTabAudio: boolean;
  displaySurface: 'browser' | 'window' | 'monitor' | 'unknown';
  inviteRevoked: boolean;
  inviteExpiresAt: number | null;
  startedAt: number;
}

export interface AdminStreamDiagnosticsResponse {
  livekitConfigured: boolean;
  livekitStatus: 'ok' | 'bandwidth-exceeded' | 'unavailable' | 'unconfigured' | 'unknown';
  livekitDetail: string | null;
  hasTurn: boolean;
  hasTurnTls443: boolean;
  turnSource: TurnConfigSource;
  turnProviderLabel: string;
  activeStreamsCount: number;
  streams: AdminStreamDiagnosticItem[];
}

export interface JoinStreamRequest {
  accessCode?: string;
  inviteCode?: string;
}

export interface JoinByCodeRequest {
  accessCode: string;
}

export interface JoinByInviteRequest {
  inviteCode: string;
}

export interface JoinStreamResponse {
  wsUrl: string;
  token: string;
  viewerIdentity: string;
  guestSessionToken?: string;
  transport?: StreamTransport;
  transportReason?: StreamTransportReason;
  p2p?: P2PSignalingBootstrap;
  stream: PublicStream;
}

export type StreamServerEvent =
  | { type: 'streams:snapshot'; streams: PublicStream[] }
  | { type: 'stream:started'; stream: PublicStream }
  | { type: 'stream:updated'; stream: PublicStream }
  | { type: 'stream:ended'; roomName: string }
  | { type: 'stream:revoked'; roomName: string; reason: string };

export type AccentPreset =
  | 'red'
  | 'blue'
  | 'purple'
  | 'green'
  | 'orange'
  | 'pink'
  | 'custom';

export type BackgroundPreset = 'black' | 'graphite' | 'darkgray' | 'image';

export type SidebarThemeMode = 'per-section' | 'unified' | 'custom';

export type UiDensity = 'comfortable' | 'compact';

export type VisualEffectStyleId =
  | 'default'
  | 'holographic'
  | 'cyberpunk'
  | 'one-piece'
  | 'chainsaw-man'
  | 'demon-slayer'
  | 'jujutsu-kaisen'
  | 'luxury-gold'
  | 'black-clover'
  | 'black-smoke'
  | 'vinland-saga'
  | 'elfen-lied';

export type VisualElementTarget =
  | 'sidebar'
  | 'buttons'
  | 'panels'
  | 'borders'
  | 'player'
  | 'floatingPanel'
  | 'miniPlayer'
  | 'chat'
  | 'dialogs';

export type MotionLevel = 'off' | 'soft' | 'dynamic';

export interface VisualThemeControls {
  primaryColor: string;
  secondaryColor: string;
  glowIntensity: number;
  shadowIntensity: number;
  depth3d: number;
  transparency: number;
  animationSpeed: number;
  motionIntensity: number;
  borderThickness: number;
  borderRadius: number;
}

export interface VisualThemeConfig {
  mode: 'unified' | 'per-element';
  globalStyle: VisualEffectStyleId;
  elementStyles: Record<VisualElementTarget, VisualEffectStyleId>;
  motionLevel: MotionLevel;
  animationsEnabled: boolean;
  controls: VisualThemeControls;
}

export interface SidebarCustomColors {
  home: string;
  streams: string;
  personalization: string;
  account: string;
  settings: string;
}

export interface UserPreferences {
  schemaVersion?: number;
  accentPreset: AccentPreset;
  customAccentHex: string;
  backgroundPreset: BackgroundPreset;
  backgroundImageDataUrl: string | null;
  backgroundOverlayOpacity: number;
  sidebarThemeMode: SidebarThemeMode;
  sidebarUnifiedColor: string;
  sidebarCustomColors: SidebarCustomColors;
  sidebarGlowEnabled: boolean;
  sidebarGlowIntensity: number;
  uiDensity: UiDensity;
  autoOpenFloatingPanel: boolean;
  showPreLivePreview: boolean;
  viewerStartMuted: boolean;
  liveBadgeStyle: 'subtle' | 'prominent';
  visualTheme: VisualThemeConfig;
  updatedAt: number;
  _legacyFields?: Record<string, unknown>;
}

export type ProfileBannerPresetId =
  | 'gamer-red-black'
  | 'neon-blue'
  | 'holo-purple'
  | 'futuristic-green'
  | 'cyberpunk'
  | 'galaxy'
  | 'tech'
  | 'carbon-fiber'
  | 'holographic';

export type ProfileVisualThemeId =
  | 'default'
  | 'holographic'
  | 'glassmorphism'
  | 'cyberpunk'
  | 'luxury-gold'
  | 'aurora'
  | 'minimalist';

export type ProfileBannerAppearance =
  | 'sharp'
  | 'vignette'
  | 'ambient-glow'
  | 'luminous-frame'
  | 'soft-blur';

export type ProfileElementStyle =
  | 'elevated-3d'
  | 'frosted-glass'
  | 'neon-outline'
  | 'flat-minimal';

export type ProfileBannerFitMode = 'cover' | 'contain';

export interface ProfileBannerTransform {
  offsetX: number;
  offsetY: number;
  zoom: number;
  fitMode: ProfileBannerFitMode;
}

export interface ProfileCustomizationConfig {
  schemaVersion?: number;
  accentColor: string;
  visualTheme: ProfileVisualThemeId;
  lightingEnabled: boolean;
  lightingIntensity: number;
  bannerAppearance: ProfileBannerAppearance;
  bannerOverlayOpacity: number;
  elementStyle: ProfileElementStyle;
  bannerTransform?: ProfileBannerTransform;
  _legacyFields?: Record<string, unknown>;
}

export type ChatBackgroundPreset =
  | 'deep-black'
  | 'dark-gradient'
  | 'scifi-grid'
  | 'night-aurora'
  | 'frosted-dark'
  | 'preset-image'
  | 'image'
  | 'custom';

export type ChatBubbleShape =
  | 'classic'
  | 'modern-tail'
  | 'compact'
  | 'outlined';

export type ChatSubtleEffect =
  | 'none'
  | 'subtle-glow'
  | 'frosted'
  | 'soft-3d';

export interface ChatConversationTheme {
  backgroundPreset: ChatBackgroundPreset;
  customBackgroundColor: string;
  backgroundImageUrl?: string | null;
  backgroundPresetImageId?: string | null;
  backgroundPositionX?: number;
  backgroundPositionY?: number;
  backgroundOverlayOpacity?: number;
  sentBubbleColor: string;
  receivedBubbleColor: string;
  bubbleShape: ChatBubbleShape;
  bubbleRadius: number;
  subtleEffect: ChatSubtleEffect;
}

export interface ChatCustomizationConfig extends ChatConversationTheme {
  schemaVersion?: number;
  perFriendOverrides: Record<string, ChatConversationTheme>;
  _legacyFields?: Record<string, unknown>;
}

export type PrivacyAudience = 'everyone' | 'friends' | 'nobody';

export interface ProfilePrivacyConfig {
  profileVisibility: PrivacyAudience;
  friendsListVisibility: PrivacyAudience;
  allowFriendRequests: 'everyone' | 'nobody';
  allowDirectMessages: PrivacyAudience;
  showActivityStatus: boolean;
}

export type UserRole = 'user' | 'admin';

export type PresenceStatus = 'online' | 'away' | 'busy' | 'invisible';

export type VisiblePresenceStatus = 'online' | 'away' | 'busy' | 'offline';

export type NotificationAutoCleanInterval =
  | 'manual'
  | '1h'
  | '2h'
  | '24h'
  | '30d';

export const NOTIFICATION_AUTO_CLEAN_MS: Record<
  NotificationAutoCleanInterval,
  number | null
> = {
  manual: null,
  '1h': 60 * 60 * 1000,
  '2h': 2 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

export function getNotificationAutoCleanMs(
  interval?: NotificationAutoCleanInterval | null,
): number | null {
  if (!interval || !(interval in NOTIFICATION_AUTO_CLEAN_MS)) return null;
  return NOTIFICATION_AUTO_CLEAN_MS[interval];
}

export interface NotificationSettings {
  enableMessages: boolean;
  mutedPeerIds: string[];
  muteAllUntil: number | null;
  autoCleanInterval?: NotificationAutoCleanInterval;
}

export type NotificationType =
  | 'message'
  | 'friend_request'
  | 'friend_accepted'
  | 'account_notice'
  | 'official_announcement'
  | 'app_update';

export type NotificationActionType =
  | 'chat'
  | 'friends'
  | 'profile'
  | 'announcement';

export interface UserNotification {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  description: string;
  createdAt: number;
  read: boolean;
  dedupKey?: string;
  actionType?: NotificationActionType;
  actionTargetId?: string | null;
}

export interface PlayerSettingsConfig {
  schemaVersion?: number;
  blackBoostConfig: BlackBoostConfig;
  hwMode: HardwareAccelerationMode;
  shortcutMap: Record<string, unknown>;
  updatedAt?: number;
}

export interface PublicUser {
  id: string;
  name: string;
  username: string;
  email: string;
  bio: string;
  avatarUrl: string | null;
  bannerUrl: string | null;
  role: UserRole;
  presenceStatus: PresenceStatus;
  effectivePresence: VisiblePresenceStatus;
  notificationSettings: NotificationSettings;
  createdAt: number;
  preferences: UserPreferences;
  profileCustomization: ProfileCustomizationConfig;
  chatCustomization: ChatCustomizationConfig;
  privacy: ProfilePrivacyConfig;
  playerSettings?: PlayerSettingsConfig;
}

export interface FriendSummary {
  id: string;
  name: string;
  username: string;
  bio: string;
  avatarUrl: string | null;
  bannerUrl: string | null;
  profileCustomization: ProfileCustomizationConfig;
  isOnline: boolean;
  presenceStatus: VisiblePresenceStatus;
  lastSeenAt?: number | null;
  isFriend: boolean;
  requestDirection?: 'incoming' | 'outgoing' | null;
  requestId?: string | null;
  canViewProfile: boolean;
  canMessage: boolean;
  lastMessageAt?: number | null;
  lastMessagePreview?: string | null;
}

export interface FriendRequestRecord {
  id: string;
  fromUserId: string;
  toUserId: string;
  createdAt: number;
  user: FriendSummary;
}

export interface FriendsSnapshot {
  friends: FriendSummary[];
  incomingRequests: FriendRequestRecord[];
  outgoingRequests: FriendRequestRecord[];
}

export interface DirectMessage {
  id: string;
  fromUserId: string;
  toUserId: string;
  text: string;
  createdAt: number;
}

export interface PublicSessionInfo {
  id: string;
  persistent: boolean;
  deviceLabel: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  isCurrent: boolean;
}

export interface AuthResponse {
  user: PublicUser;
}

export interface RegisterRequest {
  name: string;
  email: string;
  password: string;
  username?: string;
  importPreferences?: Partial<UserPreferences>;
  keepSignedIn?: boolean;
}

export interface LoginRequest {
  email: string;
  password: string;
  keepSignedIn?: boolean;
  importPreferences?: Partial<UserPreferences>;
}

export interface UpdateProfileRequest {
  name?: string;
  username?: string;
  bio?: string;
  presenceStatus?: PresenceStatus;
  profileCustomization?: Partial<ProfileCustomizationConfig>;
  chatCustomization?: Partial<ChatCustomizationConfig>;
  privacy?: Partial<ProfilePrivacyConfig>;
}

export type PixProviderId = 'mercadopago' | 'asaas';

export type PixEnvironment = 'sandbox' | 'production';

export type PixChargeStatus = 'pending' | 'paid' | 'expired' | 'cancelled';

export interface PixConfigPublic {
  enabled: boolean;
  provider: PixProviderId;
  environment: PixEnvironment;
  projectName: string;
  recipientLabel: string;
  minAmountBrl: number;
  maxAmountBrl: number;
  hasAccessToken: boolean;
  accessTokenMasked: string | null;
  hasWebhookSecret: boolean;
  webhookSecretMasked: string | null;
  hasSandboxAccessToken?: boolean;
  hasProductionAccessToken?: boolean;
  hasSandboxWebhookSecret?: boolean;
  hasProductionWebhookSecret?: boolean;
  persistedInSupabase?: boolean;
  updatedAt: number | null;
}

export interface PixConfigUpdateInput {
  enabled?: boolean;
  provider?: PixProviderId;
  environment?: PixEnvironment;
  projectName?: string;
  recipientLabel?: string;
  minAmountBrl?: number;
  maxAmountBrl?: number;
  accessToken?: string;
  webhookSecret?: string;
  clearCredentials?: boolean;
}

export interface PixChargePublic {
  id: string;
  provider: PixProviderId;
  providerChargeId: string;
  amountBrl: number;
  status: PixChargeStatus;
  projectName: string;
  recipientLabel: string;
  qrCodeText: string;
  qrCodeBase64: string | null;
  expiresAt: number;
  createdAt: number;
  paidAt: number | null;
}

export interface PixAdminHistoryEntry {
  id: string;
  provider: PixProviderId;
  providerChargeId: string;
  amountBrl: number;
  status: PixChargeStatus;
  createdAt: number;
  paidAt: number | null;
  expiresAt: number;
}

export interface PixAdminHistoryResponse {
  totalConfirmedBrl: number;
  confirmedCount: number;
  pendingCount: number;
  charges: PixAdminHistoryEntry[];
}

export type AnnouncementStatus = 'draft' | 'published';

export interface OfficialAnnouncement {
  id: string;
  version: string;
  title: string;
  summary: string;
  features: string[];
  improvements: string[];
  fixes: string[];
  status: AnnouncementStatus;
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
  createdByUserId: string;
  createdByName: string;
}

export type FeedbackCategory = 'bug' | 'complaint' | 'suggestion';

export type FeedbackStatus = 'pending' | 'resolved';

export interface FeedbackReportPublic {
  id: string;
  authorUserId: string;
  authorName: string;
  authorUsername: string;
  authorAvatarUrl: string | null;
  category: FeedbackCategory;
  title: string;
  description: string;
  status: FeedbackStatus;
  likesCount: number;
  viewerHasLiked: boolean;
  createdAt: number;
  updatedAt: number;
  resolvedAt: number | null;
  resolvedByName: string | null;
}

export interface FeedbackListResponse {
  reports: FeedbackReportPublic[];
  counts: {
    total: number;
    pending: number;
    resolved: number;
  };
}

export type RealtimeServerEvent =
  | { type: 'connected'; userId: string; effectivePresence: VisiblePresenceStatus }
  | {
      type: 'presence:update';
      userId: string;
      presenceStatus: VisiblePresenceStatus;
      isOnline: boolean;
      lastSeenAt?: number | null;
    }
  | { type: 'notification:new'; notification: UserNotification }
  | { type: 'notifications:sync'; unreadCount: number }
  | { type: 'chat:message'; message: DirectMessage }
  | { type: 'friends:update' }
  | { type: 'pix:charge-updated'; charge: PixChargePublic }
  | { type: 'announcement:published'; announcement: OfficialAnnouncement }
  | { type: 'announcement:updated'; announcement: OfficialAnnouncement }
  | { type: 'announcement:deleted'; announcementId: string }
  | { type: 'feedback:updated' };


