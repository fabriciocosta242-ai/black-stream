import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Columns2, LayoutGrid, Radio, Square, Tv, X } from 'lucide-react';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import type { PresenceUpdateMap } from './components/ProfileFriendsPanel';
import { Sidebar, type SidebarTab } from './components/Sidebar';
import { TopActionBar } from './components/TopActionBar';
import {
  clearSupabaseBackendSession,
  completeDesktopOAuthPayload,
  completeOAuthCallbackFromUrl,
  fetchCurrentUser,
  fetchFriendsSnapshot,
  flushAccountPreferencesKeepalive,
  loginAccount,
  loginWithGoogle,
  logoutAccount,
  registerAccount,
  saveAccountPlayerSettings,
  saveAccountPreferences,
  syncSupabaseBackendSession,
} from './lib/authClient';
import {
  getCachedGuestMediaObjectUrlSync,
  isIndexedDbMediaRef,
  resolveGuestMediaObjectUrl,
} from './lib/guestMediaStore';
import type { HardwareCapabilitiesReport } from './lib/hardwareAcceleration';
import {
  loadDesktopPerformanceProfile,
  saveDesktopPerformanceProfile,
} from './lib/desktopPerformanceEngine';
import {
  loadDesktopAudioBitrateKbps,
  saveDesktopAudioBitrateKbps,
  sanitizeDesktopAudioBitrateKbps,
  type DesktopAudioBitrateKbps,
} from './lib/audioOptimization';
import {
  buildMiniBlackWatchDirectory,
  type MiniBlackActiveTab,
  type MiniBlackPlaybackSnapshot,
  type MiniBlackWindowMode,
} from './lib/miniBlackState';
import {
  isEditableKeyboardTarget,
  type ElectronOverlaySyncState,
} from './lib/overlayHotkey';
import {
  getPlatformCapabilities,
  isElectronDesktopEnvironment,
} from './lib/platform';
import {
  clearNotifications,
  fetchAdminStatus,
  fetchNotifications,
  fetchPublishedAnnouncements,
  markAllNotificationsRead,
  markNotificationRead,
  sendPresenceHeartbeat,
  updateNotificationSettings,
  updatePresenceStatus,
} from './lib/platformClient';
import {
  createPresenceHeartbeatController,
  registerPresenceHeartbeatListener,
} from './lib/presenceHeartbeat';
import {
  applyPreferencesToDocument,
  clearAccountThemeCache,
  DEFAULT_USER_PREFERENCES,
  getPreferencesDocumentSignature,
  getStoredBlackBoostConfig,
  hasAccountThemeCache,
  hasActiveVisualPersonalization,
  hasCustomGuestPreferences,
  loadGuestPreferences,
  loadInitialPreferences,
  migrateUserPreferences,
  sanitizeBlackBoostConfig,
  sanitizeUserPreferences,
  saveAccountThemeCache,
  saveGuestPreferences,
  setStoredBlackBoostConfig,
} from './lib/preferences';
import { useRealtimeConnection } from './lib/realtimeClient';
import {
  createDefaultShortcutMap,
  findMatchingShortcutsInMap,
  getEnabledDesktopGlobalShortcuts,
  loadShortcutMap,
  sanitizeShortcutMap,
  saveShortcutMap,
  SHORTCUT_DEFINITION_BY_ID,
  SHORTCUT_DESKTOP_STORAGE_KEY,
  type ShortcutActionId,
  type ShortcutMap,
  type ShortcutRegistrationStatus,
} from './lib/shortcuts';
import {
  closePublishSession,
  closeWatchSession,
  consumeBroadcastStartRequest,
  createInitialSimultaneousState,
  leavePublishWorkspace,
  openPublishWorkspace,
  openWatchSession,
  resolveAuthSignedOutAction,
  setSimultaneousLayoutMode,
  shouldKeepLiveStreamsSubscriptionActive,
  showShellSurface,
  transitionAccountSessions,
  updatePublishSessionMeta,
  updateWatchSessionMeta,
  type SimultaneousLayoutMode,
  type SimultaneousSessionsState,
} from './lib/simultaneousSessions';
import {
  fetchConfigStatus,
  joinGuestStreamByInvite,
  useLiveStreams,
} from './lib/streamDirectory';
import {
  ensureFreshSupabaseSession,
  getSupabaseClient,
  hasStoredSupabaseSessionHint,
  isSupabaseKeepSignedIn,
  startSupabaseSessionKeepAlive,
} from './lib/supabaseClient';
import {
  isSupabaseOAuthFinalizationInFlight,
  subscribeSupabaseAuthEvents,
} from './lib/supabaseData';
import {
  clearSignedUrlCache,
  getCachedSupabaseMediaUrlSync,
  isSupabaseMediaRef,
  resolveSupabaseMediaUrl,
} from './lib/supabaseStorage';
import {
  isAnimeThemeId,
  resolveEffectiveElementStyle,
  visualThemeUsesAnimeCategory,
  type AnimeThemeId,
} from './lib/visualEffects';
import { AnimeBrandLogo } from './components/AnimeBrandLogo';
import { AnimeMainBackdrop } from './components/AnimeThemeEngine';
import type { ProfileSectionTab } from './views/AccountView';
import { HomeView } from './views/HomeView';

async function retryDynamicImport<T>(loader: () => Promise<T>): Promise<T> {
  try {
    return await loader();
  } catch (firstErr) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    try {
      return await loader();
    } catch {
      throw firstErr;
    }
  }
}

const loadAccountView = () => retryDynamicImport(() => import('./views/AccountView'));
const loadBroadcastView = () => retryDynamicImport(() => import('./views/BroadcastView'));
const loadPersonalizationView = () =>
  retryDynamicImport(() => import('./views/PersonalizationView'));
const loadSettingsView = () => retryDynamicImport(() => import('./views/SettingsView'));
const loadStreamsView = () => retryDynamicImport(() => import('./views/StreamsView'));
const loadWatchView = () => retryDynamicImport(() => import('./views/WatchView'));

const AccountView = lazy(() =>
  loadAccountView().then((m) => ({ default: m.AccountView })),
);
const BroadcastView = lazy(() =>
  loadBroadcastView().then((m) => ({ default: m.BroadcastView })),
);
const PersonalizationView = lazy(() =>
  loadPersonalizationView().then((m) => ({ default: m.PersonalizationView })),
);
const SettingsView = lazy(() =>
  loadSettingsView().then((m) => ({ default: m.SettingsView })),
);
const StreamsView = lazy(() =>
  loadStreamsView().then((m) => ({ default: m.StreamsView })),
);
const WatchView = lazy(() =>
  loadWatchView().then((m) => ({ default: m.WatchView })),
);

const ElectronOverlayHud = lazy(() =>
  retryDynamicImport(() => import('./components/ElectronOverlays')).then((m) => ({
    default: m.ElectronOverlayHud,
  })),
);
const ElectronMiniBlackHud = lazy(() =>
  retryDynamicImport(() => import('./components/ElectronOverlays')).then((m) => ({
    default: m.ElectronMiniBlackHud,
  })),
);
const AnnouncementsModal = lazy(() =>
  retryDynamicImport(() => import('./components/AnnouncementsModal')).then((m) => ({
    default: m.AnnouncementsModal,
  })),
);
const FeedbackCenterModal = lazy(() =>
  retryDynamicImport(() => import('./components/FeedbackCenterModal')).then((m) => ({
    default: m.FeedbackCenterModal,
  })),
);
const NotificationsCenterModal = lazy(() =>
  retryDynamicImport(() => import('./components/NotificationsCenterModal')).then((m) => ({
    default: m.NotificationsCenterModal,
  })),
);
const PixSupportModal = lazy(() =>
  retryDynamicImport(() => import('./components/PixSupportModal')).then((m) => ({
    default: m.PixSupportModal,
  })),
);
const SettingsModal = lazy(() =>
  retryDynamicImport(() => import('./components/SettingsModal')).then((m) => ({
    default: m.SettingsModal,
  })),
);
const DesktopUpdateBanner = lazy(() =>
  retryDynamicImport(() => import('./components/DesktopUpdateBanner')).then((m) => ({
    default: m.DesktopUpdateBanner,
  })),
);

const prefetchedRouteChunks = new Set<string>();

function safePrefetch(key: string, loader: () => Promise<unknown>): void {
  if (prefetchedRouteChunks.has(key)) return;
  prefetchedRouteChunks.add(key);
  void loader().catch(() => {
    prefetchedRouteChunks.delete(key);
  });
}

function prefetchTabChunk(tab: SidebarTab): void {
  if (tab === 'streams') {
    safePrefetch('streams', loadStreamsView);
  } else if (tab === 'personalization') {
    safePrefetch('personalization', loadPersonalizationView);
  } else if (tab === 'account') {
    safePrefetch('account', loadAccountView);
  } else if (tab === 'settings') {
    safePrefetch('settings', loadSettingsView);
  }
}

function prefetchBroadcastChunk(): void {
  safePrefetch('broadcast', loadBroadcastView);
}

const ViewLoadingFallback = memo(function ViewLoadingFallback() {
  return (
    <div
      className="flex-1 min-h-[320px] flex flex-col items-center justify-center gap-3 px-6 py-16 text-xs text-[#A1A1AA]"
      aria-busy="true"
    >
      <img
        src="/assets/black-stream-icon-01.png"
        alt="BLACK STREAM"
        width={64}
        height={64}
        decoding="async"
        draggable={false}
        className="w-16 h-16 object-contain select-none"
      />
      <span>Carregando...</span>
    </div>
  );
});
import {
  getBitrateForPreset,
  getNotificationAutoCleanMs,
  MAX_DESKTOP_MANUAL_BITRATE_MBPS,
  MIN_MANUAL_BITRATE_MBPS,
  type BlackBoostConfig,
  type ConfigStatus,
  type FriendSummary,
  type HardwareAccelerationMode,
  type JoinStreamResponse,
  type NotificationSettings,
  type OfficialAnnouncement,
  type PresenceStatus,
  type PublicUser,
  type RealtimeServerEvent,
  type StreamFps,
  type StreamMode,
  type StreamQuality,
  type UserNotification,
  type UserPreferences,
} from './shared/types';

type ActiveRoute =
  | { view: 'home' }
  | { view: 'streams' }
  | { view: 'personalization' }
  | { view: 'account' }
  | { view: 'settings' }
  | { view: 'broadcast' }
  | {
      view: 'watch';
      roomName: string;
      prejoined?: JoinStreamResponse;
      streamMode?: StreamMode;
    };

const PENDING_PREFS_STORAGE_PREFIX = 'bs_pending_prefs_';
const HW_MODE_STORAGE_KEY = 'black_stream_hw_accel_v1';

function getStoredHardwareModeLocal(): HardwareAccelerationMode {
  try {
    const raw = localStorage.getItem(HW_MODE_STORAGE_KEY);
    if (raw === 'auto' || raw === 'enabled' || raw === 'disabled') {
      return raw;
    }
  } catch {
    // Ignore storage unavailability
  }
  return 'auto';
}

function setStoredHardwareModeLocal(mode: HardwareAccelerationMode): void {
  try {
    localStorage.setItem(HW_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage unavailability
  }
}

function savePendingPrefsSessionBackup(
  userId: string,
  prefs: UserPreferences | null,
): void {
  try {
    const key = `${PENDING_PREFS_STORAGE_PREFIX}${userId}`;
    if (!prefs) {
      window.sessionStorage.removeItem(key);
    } else {
      window.sessionStorage.setItem(key, JSON.stringify(prefs));
    }
  } catch {
    // ignore storage quota/availability errors
  }
}

function loadPendingPrefsSessionBackup(userId: string): UserPreferences | null {
  try {
    const raw = window.sessionStorage.getItem(
      `${PENDING_PREFS_STORAGE_PREFIX}${userId}`,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    return migrateUserPreferences(parsed, DEFAULT_USER_PREFERENCES);
  } catch {
    return null;
  }
}

function getElectronHudMode(): 'overlay' | 'mini-black' | null {
  if (!isElectronDesktopEnvironment()) return null;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('electronOverlay') === '1') return 'overlay';
    if (params.get('electronMiniBlack') === '1') return 'mini-black';
  } catch {
    // ignore
  }
  return null;
}

function detectPasswordRecoveryUrl(): boolean {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('recovery') === '1') return true;
    if (window.location.hash && window.location.hash.includes('type=recovery')) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function getInitialRoute(): ActiveRoute {
  try {
    if (detectPasswordRecoveryUrl()) {
      return { view: 'account' };
    }
    const params = new URLSearchParams(window.location.search);
    if (
      params.has('code') ||
      params.has('error') ||
      window.location.pathname === '/auth/callback'
    ) {
      return { view: 'account' };
    }
    const watchRoom = params.get('watch');
    if (watchRoom && /^bsg?-[a-zA-Z0-9-]+$/.test(watchRoom)) {
      return {
        view: 'watch',
        roomName: watchRoom,
        streamMode: watchRoom.startsWith('bsg-') ? 'guest-private' : 'friends',
      };
    }
    if (params.get('broadcast') === '1') {
      return { view: 'broadcast' };
    }
    const pathnameLower = window.location.pathname.toLowerCase();
    const tab = params.get('tab');
    const hashLower = (window.location.hash || '').toLowerCase();
    const isLegacyPrivateChatUrl =
      pathnameLower === '/chat' ||
      pathnameLower.startsWith('/chat/') ||
      pathnameLower === '/account/chat' ||
      pathnameLower.startsWith('/account/chat/') ||
      pathnameLower === '/profile/chat' ||
      pathnameLower.startsWith('/profile/chat/') ||
      tab === 'chat' ||
      params.get('section') === 'chat' ||
      hashLower === '#chat' ||
      hashLower === '#account/chat';
    if (isLegacyPrivateChatUrl) {
      try {
        window.history.replaceState({}, '', '/');
      } catch {
        // Ignore history restrictions in Electron custom protocol
      }
      return { view: 'home' };
    }
    if (tab === 'streams') return { view: 'streams' };
    if (tab === 'personalization') return { view: 'personalization' };
    if (tab === 'account') return { view: 'account' };
    if (tab === 'settings') return { view: 'settings' };
  } catch {
    // ignore
  }
  return { view: 'home' };
}

const BackgroundImageImg = memo(function BackgroundImageImg({
  imageRef,
}: {
  imageRef: string;
}) {
  const getInitialResolvedUrl = (ref: string): string | null => {
    if (isIndexedDbMediaRef(ref)) {
      return getCachedGuestMediaObjectUrlSync(ref, 'full');
    }
    if (isSupabaseMediaRef(ref)) {
      return getCachedSupabaseMediaUrlSync(ref, 'full');
    }
    return ref;
  };

  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() =>
    getInitialResolvedUrl(imageRef),
  );
  const retriedRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    retriedRef.current = null;
    if (isIndexedDbMediaRef(imageRef)) {
      const cached = getCachedGuestMediaObjectUrlSync(imageRef, 'full');
      if (cached) {
        setResolvedUrl(cached);
        return undefined;
      }
      void resolveGuestMediaObjectUrl(imageRef, 'full').then((url) => {
        if (active) setResolvedUrl(url);
      });
      return () => {
        active = false;
      };
    }
    if (isSupabaseMediaRef(imageRef)) {
      const cached = getCachedSupabaseMediaUrlSync(imageRef, 'full');
      if (cached) {
        setResolvedUrl(cached);
        return undefined;
      }
      void resolveSupabaseMediaUrl(imageRef, 'full').then((url) => {
        if (active) setResolvedUrl(url);
      });
      return () => {
        active = false;
      };
    }
    setResolvedUrl(imageRef);
    return undefined;
  }, [imageRef]);

  const handleImageError = useCallback(() => {
    if (!isSupabaseMediaRef(imageRef) || retriedRef.current === imageRef) {
      return;
    }
    retriedRef.current = imageRef;
    clearSignedUrlCache();
    void resolveSupabaseMediaUrl(imageRef, 'full').then((freshUrl) => {
      if (freshUrl) {
        setResolvedUrl(freshUrl);
      }
    });
  }, [imageRef]);

  if (!resolvedUrl) return null;
  return (
    <img
      src={resolvedUrl}
      alt=""
      loading="eager"
      decoding="sync"
      draggable={false}
      onError={handleImageError}
      className="absolute inset-0 w-full h-full object-cover object-center select-none pointer-events-none"
    />
  );
});

const BackgroundBackdrop = memo(function BackgroundBackdrop({
  imageRef,
  overlayOpacity,
}: {
  imageRef: string;
  overlayOpacity: number;
}) {
  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 pointer-events-none z-0 overflow-hidden bg-[#060608]"
    >
      <BackgroundImageImg imageRef={imageRef} />
      <div
        className="absolute inset-0 bg-[#060608] pointer-events-none"
        style={{ opacity: Math.min(0.95, Math.max(0.05, overlayOpacity / 100)) }}
      />
    </div>
  );
});

const BlackSmokeBackdrop = memo(function BlackSmokeBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="bs-black-smoke-stage fixed inset-0 pointer-events-none select-none z-0 overflow-hidden"
    >
      <div className="bs-black-smoke-wave bs-black-smoke-wave-far pointer-events-none" />
      <div className="bs-black-smoke-wave bs-black-smoke-wave-near pointer-events-none" />
    </div>
  );
});

export default function App() {
  const electronHudMode = useMemo(() => getElectronHudMode(), []);
  if (electronHudMode === 'overlay') {
    return (
      <Suspense fallback={null}>
        <ElectronOverlayHud />
      </Suspense>
    );
  }
  if (electronHudMode === 'mini-black') {
    return (
      <Suspense fallback={null}>
        <ElectronMiniBlackHud />
      </Suspense>
    );
  }

  return <MainBlackStreamApp />;
}

function MainBlackStreamApp() {
  const initialRoute = useMemo(() => getInitialRoute(), []);
  const [route, setRoute] = useState<ActiveRoute>(initialRoute);
  const [activeShellTab, setActiveShellTab] = useState<SidebarTab>(() =>
    initialRoute.view === 'streams' ||
    initialRoute.view === 'personalization' ||
    initialRoute.view === 'account' ||
    initialRoute.view === 'settings'
      ? initialRoute.view
      : 'home',
  );
  const watchSessionSeqRef = useRef(0);
  const [simultaneousState, setSimultaneousState] =
    useState<SimultaneousSessionsState>(() => {
      let base = createInitialSimultaneousState('friends');
      if (initialRoute.view === 'broadcast') {
        base = openPublishWorkspace(base, null);
      } else if (initialRoute.view === 'watch') {
        base = openWatchSession(base, {
          roomName: initialRoute.roomName,
          streamMode: initialRoute.streamMode,
          prejoined: initialRoute.prejoined,
          accountUserId: null,
          sessionId: 'watch-initial',
        }).state;
      }
      return base;
    });
  const simultaneousStateRef = useRef<SimultaneousSessionsState>(simultaneousState);
  simultaneousStateRef.current = simultaneousState;
  const [configStatus, setConfigStatus] = useState<ConfigStatus | null>(null);
  const isShellTab = simultaneousState.visibleSurface === 'shell';

  const [user, setUser] = useState<PublicUser | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [preferences, setPreferences] = useState<UserPreferences>(() =>
    loadInitialPreferences(),
  );
  const [awaitingInitialAccountTheme, setAwaitingInitialAccountTheme] =
    useState<boolean>(
      () => !hasAccountThemeCache() && hasStoredSupabaseSessionHint(),
    );
  const [syncStatus, setSyncStatus] = useState<
    'idle' | 'saving' | 'saved' | 'error'
  >('idle');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [hasLocalGuestCustoms, setHasLocalGuestCustoms] = useState<boolean>(
    () => hasCustomGuestPreferences(),
  );

  const [hwMode, setHwMode] = useState<HardwareAccelerationMode>(() =>
    getStoredHardwareModeLocal(),
  );
  const [hwCapabilities, setHwCapabilities] =
    useState<HardwareCapabilitiesReport | null>(null);
  const [detectingHw, setDetectingHw] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutMap, setShortcutMap] = useState<ShortcutMap>(() =>
    loadShortcutMap(),
  );
  const [desktopRegistrationStatuses, setDesktopRegistrationStatuses] =
    useState<Record<string, ShortcutRegistrationStatus>>({});
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [isTypingInEditable, setIsTypingInEditable] = useState(false);
  const [shortcutToast, setShortcutToast] = useState<string | null>(null);
  const [blackBoostConfig, setBlackBoostConfig] = useState<BlackBoostConfig>(
    () => getStoredBlackBoostConfig(),
  );
  const [passwordRecoveryMode, setPasswordRecoveryMode] = useState<boolean>(
    () => detectPasswordRecoveryUrl(),
  );
  const [oauthAuthError, setOauthAuthError] = useState<string | null>(null);

  // BLACK STREAM: Notifications, Real-Time Presence, Feedback Center, Pix Donations & Announcements
  const [notifications, setNotifications] = useState<UserNotification[]>([]);
  const notificationsRef = useRef<UserNotification[]>(notifications);
  const [unreadNotificationsCount, setUnreadNotificationsCount] = useState(0);
  useEffect(() => {
    notificationsRef.current = notifications;
  }, [notifications]);
  const [notificationSettings, setNotificationSettings] =
    useState<NotificationSettings>({
      muteAllUntil: null,
      autoCleanInterval: 'manual',
    });
  const [friendsForNotifications, setFriendsForNotifications] = useState<
    FriendSummary[]
  >([]);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackRefreshToken, setFeedbackRefreshToken] = useState(0);
  const [pixSupportOpen, setPixSupportOpen] = useState(false);
  const [announcementsOpen, setAnnouncementsOpen] = useState(false);
  const [selectedAnnouncementId, setSelectedAnnouncementId] = useState<
    string | null
  >(null);
  const [announcements, setAnnouncements] = useState<OfficialAnnouncement[]>([]);
  const [isVerifiedAdmin, setIsVerifiedAdmin] = useState(false);
  const [pulseBell, setPulseBell] = useState(false);
  const [presenceUpdates, setPresenceUpdates] = useState<PresenceUpdateMap>({});
  const [friendsRefreshKey, setFriendsRefreshKey] = useState(0);
  const [guestSessionVersion, setGuestSessionVersion] = useState(0);
  const [streamsTabRefreshTrigger, setStreamsTabRefreshTrigger] = useState(0);
  useEffect(() => {
    if (isShellTab && activeShellTab === 'streams') {
      setStreamsTabRefreshTrigger((v) => v + 1);
    }
  }, [isShellTab, activeShellTab]);
  const [desktopMiniBlackOpen, setDesktopMiniBlackOpen] = useState(false);
  const desktopMiniBlackOpenRef = useRef(false);
  desktopMiniBlackOpenRef.current = desktopMiniBlackOpen;
  const miniBlackEverOpenedRef = useRef(false);
  const [desktopMiniBlackTab, setDesktopMiniBlackTab] =
    useState<MiniBlackActiveTab>('watch');
  const [desktopMiniBlackWindowMode, setDesktopMiniBlackWindowMode] =
    useState<MiniBlackWindowMode>('compact');
  const [desktopMiniBlackViewport, setDesktopMiniBlackViewport] = useState<{
    width: number;
    height: number;
    scaleFactor: number;
  } | null>(null);
  const lastDesktopWindowShortcutAtRef = useRef<Record<string, number>>({});
  const [desktopMiniBlackNotice, setDesktopMiniBlackNotice] = useState<
    string | null
  >(null);
  const [watchMiniBlackSnapshot, setWatchMiniBlackSnapshot] =
    useState<MiniBlackPlaybackSnapshot | null>(null);
  const liveStreamsAuthKey = user ? `${user.id}:${friendsRefreshKey}` : null;
  const keepLiveStreamsActive = shouldKeepLiveStreamsSubscriptionActive(
    simultaneousState,
    desktopMiniBlackOpen,
  );
  const { streams, loading } = useLiveStreams(
    keepLiveStreamsActive,
    liveStreamsAuthKey,
    guestSessionVersion,
    streamsTabRefreshTrigger,
  );
  const handleGuestStreamAuthorized = useCallback(() => {
    setGuestSessionVersion((v) => v + 1);
  }, []);
  const miniBlackDirectory = useMemo(
    () =>
      buildMiniBlackWatchDirectory({
        friends: friendsForNotifications,
        presenceUpdates,
        streams,
        ownPublishRoomName: simultaneousState.publish.isLive
          ? simultaneousState.publish.roomName
          : null,
        ownUserId: user?.id ?? null,
      }),
    [
      friendsForNotifications,
      presenceUpdates,
      streams,
      simultaneousState.publish.isLive,
      simultaneousState.publish.roomName,
      user?.id,
    ],
  );
  const miniBlackLiveCount =
    miniBlackDirectory.streamingFriends.length +
    miniBlackDirectory.extraLiveStreams.length;
  const refreshMiniBlackFriendsSnapshot = useCallback(() => {
    setStreamsTabRefreshTrigger((v) => v + 1);
    if (!userRef.current) return;
    void fetchFriendsSnapshot()
      .then((snap) => {
        setFriendsForNotifications(snap.friends);
      })
      .catch(() => null);
  }, []);
  const handleToggleDesktopMiniBlack = useCallback(() => {
    if (!getPlatformCapabilities().supportsMiniBlack) return;
    if (desktopMiniBlackOpenRef.current) {
      desktopMiniBlackOpenRef.current = false;
      setDesktopMiniBlackOpen(false);
      setDesktopMiniBlackNotice(null);
      return;
    }
    const hasWatch = Boolean(simultaneousStateRef.current.watch);
    miniBlackEverOpenedRef.current = true;
    setDesktopMiniBlackTab(hasWatch ? 'player' : 'watch');
    setDesktopMiniBlackNotice(null);
    desktopMiniBlackOpenRef.current = true;
    setDesktopMiniBlackOpen(true);
    refreshMiniBlackFriendsSnapshot();
  }, [refreshMiniBlackFriendsSnapshot]);
  const handleReturnFromDesktopMiniBlack = useCallback(() => {
    if (!getPlatformCapabilities().supportsMiniBlack) return;
    desktopMiniBlackOpenRef.current = false;
    setDesktopMiniBlackOpen(false);
    setDesktopMiniBlackNotice(null);
    window.blackStreamDesktop?.toggleElectronMiniBlack?.({
      active: false,
      title: '',
    });
    const current = simultaneousStateRef.current;
    if (current.watch) {
      const next = setSimultaneousLayoutMode(
        current,
        current.publish.mounted ? 'split' : 'focus-watch',
      );
      simultaneousStateRef.current = next;
      setSimultaneousState(next);
    } else if (!current.publish.mounted) {
      setActiveShellTab('streams');
    }
    try {
      window.focus();
    } catch {
      // ignore
    }
  }, []);
  const handleMiniBlackPlaybackStateChange = useCallback(
    (snapshot: MiniBlackPlaybackSnapshot) => {
      setWatchMiniBlackSnapshot(snapshot);
    },
    [],
  );
  useEffect(() => {
    if (!simultaneousState.watch) {
      setWatchMiniBlackSnapshot(null);
    }
  }, [simultaneousState.watch]);
  const [accountSectionRequest, setAccountSectionRequest] = useState<{
    section: ProfileSectionTab;
    nonce: number;
  } | null>(null);
  const bellPulseTimerRef = useRef<number | null>(null);
  const presenceSeqRef = useRef(0);

  const routeRef = useRef<ActiveRoute>(route);
  routeRef.current = route;
  const shortcutMapRef = useRef<ShortcutMap>(shortcutMap);
  shortcutMapRef.current = shortcutMap;
  const preferencesRef = useRef<UserPreferences>(preferences);
  preferencesRef.current = preferences;
  const desktopRegRef = useRef<Record<string, ShortcutRegistrationStatus>>(
    desktopRegistrationStatuses,
  );
  desktopRegRef.current = desktopRegistrationStatuses;
  const isBroadcastLiveRef = useRef(false);
  const [isBroadcastLive, setIsBroadcastLive] = useState(false);
  const [desktopOverlayOpen, setDesktopOverlayOpen] = useState(false);
  const desktopOverlayOpenRef = useRef(false);
  desktopOverlayOpenRef.current = desktopOverlayOpen;
  const [desktopOverlayMode, setDesktopOverlayMode] = useState<StreamMode>('friends');
  const desktopOverlayModeTouchedRef = useRef(false);
  const [desktopOverlayQuality, setDesktopOverlayQuality] = useState<StreamQuality>(
    () =>
      getPlatformCapabilities().supportsDesktopPerformanceEngine
        ? loadDesktopPerformanceProfile().quality
        : '1080p',
  );
  const [desktopOverlayFps, setDesktopOverlayFps] = useState<StreamFps>(() =>
    getPlatformCapabilities().supportsDesktopPerformanceEngine
      ? loadDesktopPerformanceProfile().fps
      : 60,
  );
  const [desktopOverlayManualBitrateMbps, setDesktopOverlayManualBitrateMbps] =
    useState<number | null>(() => {
      if (!getPlatformCapabilities().supportsDesktopPerformanceEngine) return null;
      const prof = loadDesktopPerformanceProfile();
      return prof.bitrateMode === 'manual' ? prof.manualBitrateMbps : null;
    });
  const [desktopOverlayAudioBitrateKbps, setDesktopOverlayAudioBitrateKbps] =
    useState<DesktopAudioBitrateKbps>(() => loadDesktopAudioBitrateKbps());
  const [desktopOverlaySelectedSource, setDesktopOverlaySelectedSource] =
    useState<{
      id: string;
      name: string;
      kind: 'window' | 'screen';
      processHint?: string | null;
    } | null>(null);
  const desktopOverlaySelectedSourceRef = useRef(desktopOverlaySelectedSource);
  desktopOverlaySelectedSourceRef.current = desktopOverlaySelectedSource;
  const [desktopOverlayShareAudio, setDesktopOverlayShareAudio] =
    useState<boolean>(true);
  const desktopOverlayShareAudioRef = useRef(desktopOverlayShareAudio);
  desktopOverlayShareAudioRef.current = desktopOverlayShareAudio;
  const [broadcastOverlaySnapshot, setBroadcastOverlaySnapshot] =
    useState<ElectronOverlaySyncState | null>(null);
  const handleToggleDesktopMiniBlackControl = useCallback(() => {
    if (!getPlatformCapabilities().supportsGlobalF10MiniPanel) return;
    const nextOpen = !desktopOverlayOpenRef.current;
    desktopOverlayOpenRef.current = nextOpen;
    setDesktopOverlayOpen(nextOpen);
    window.blackStreamDesktop?.toggleAlwaysOnTopOverlay?.(nextOpen);
  }, []);
  const [pendingBroadcastRequest, setPendingBroadcastRequest] = useState<{
    mode: StreamMode;
    autoStart: boolean;
    nonce: number;
    silentDesktopStart?: boolean;
    sourceId?: string | null;
    sourceName?: string | null;
    sourceKind?: 'window' | 'screen' | null;
    processHint?: string | null;
    shareAudio?: boolean;
  } | null>(null);
  // Acknowledge at the persistent parent; an old nonce must not clear a newer command.
  const handleExternalBroadcastStartConsumed = useCallback((nonce: number) => {
    setPendingBroadcastRequest((prev) =>
      consumeBroadcastStartRequest(prev, nonce) === null ? null : prev,
    );
  }, []);
  const broadcastRequestSeqRef = useRef(0);
  const watchHandlersRef = useRef<Partial<Record<ShortcutActionId, () => void>>>(
    {},
  );
  const toggleMiniTelaFromMenu = useCallback(() => {
    const toggle = watchHandlersRef.current.miniBlackToggle;
    if (simultaneousStateRef.current.watch && toggle) toggle();
    else handleToggleDesktopMiniBlack();
  }, [handleToggleDesktopMiniBlack]);
  const broadcastHandlersRef = useRef<
    Partial<Record<ShortcutActionId, () => void>>
  >({});
  const toastTimerRef = useRef<number | null>(null);
  const friendsRefreshTimerRef = useRef<number | null>(null);
  const hwProbeTriggeredRef = useRef(false);

  const syncSeqRef = useRef(0);
  const navSeqRef = useRef(0);
  const pendingSyncTimerRef = useRef<number | null>(null);
  const pendingSyncResolveRef = useRef<((ok: boolean) => void) | null>(null);
  const pendingPrefsPayloadRef = useRef<UserPreferences | null>(null);
  const userRef = useRef<PublicUser | null>(user);
  userRef.current = user;
  const explicitLogoutInFlightRef = useRef(false);
  const lastAppliedDocStyleSigRef = useRef<string>('');

  const showToast = useCallback((msg: string) => {
    setShortcutToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setShortcutToast(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  // Automatic redemption of private live invite links (/?invite=XXXX-XXXX-XXXX) without requiring login
  useEffect(() => {
    let inviteCode = '';
    try {
      const url = new URL(window.location.href);
      inviteCode = (url.searchParams.get('invite') || '').trim();
      if (!inviteCode) return;
      url.searchParams.delete('invite');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
      return;
    }

    let cancelled = false;
    void joinGuestStreamByInvite(inviteCode)
      .then((joined) => {
        if (cancelled) return;
        setGuestSessionVersion((v) => v + 1);
        const nextWatchSessionId = `watch-${++watchSessionSeqRef.current}`;
        setSimultaneousState((prev) => {
          const opened = openWatchSession(prev, {
            roomName: joined.stream.roomName,
            prejoined: joined,
            streamMode: 'guest-private',
            accountUserId: userRef.current?.id ?? null,
            sessionId: nextWatchSessionId,
          });
          simultaneousStateRef.current = opened.state;
          return opened.state;
        });
        setRoute({
          view: 'watch',
          roomName: joined.stream.roomName,
          prejoined: joined,
          streamMode: 'guest-private',
        });
      })
      .catch((err) => {
        if (cancelled) return;
        showToast(
          err instanceof Error
            ? err.message
            : 'Convite inválido, revogado ou Live privada já encerrada.',
        );
      });

    return () => {
      cancelled = true;
    };
  }, [showToast]);

  useLayoutEffect(() => {
    const isDesktop = isElectronDesktopEnvironment();
    document.documentElement.dataset.bsPlatform = isDesktop ? 'desktop' : 'web';
    if (!isDesktop) return undefined;

    let resizeTimer: number | null = null;
    const handleDesktopResize = () => {
      document.documentElement.dataset.bsResizing = '1';
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      resizeTimer = window.setTimeout(() => {
        delete document.documentElement.dataset.bsResizing;
        resizeTimer = null;
      }, 140);
    };

    window.addEventListener('resize', handleDesktopResize, { passive: true });
    return () => {
      window.removeEventListener('resize', handleDesktopResize);
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      delete document.documentElement.dataset.bsResizing;
    };
  }, []);

  useLayoutEffect(() => {
    const docSig = getPreferencesDocumentSignature(preferences);
    if (docSig === lastAppliedDocStyleSigRef.current) return;
    lastAppliedDocStyleSigRef.current = docSig;
    applyPreferencesToDocument(preferences);
  }, [preferences]);

  useEffect(() => {
    if (!awaitingInitialAccountTheme) return;
    const timer = window.setTimeout(() => {
      setAwaitingInitialAccountTheme(false);
    }, 1500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [awaitingInitialAccountTheme]);

  useEffect(() => {
    if (awaitingInitialAccountTheme) return;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        document.documentElement.removeAttribute('data-bs-booting');
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [awaitingInitialAccountTheme]);

  const applyAccountPlayerSettings = useCallback((me: PublicUser) => {
    const ps = me.playerSettings;
    if (!ps) return;
    if (ps.blackBoostConfig) {
      const sanitizedBoost = sanitizeBlackBoostConfig(ps.blackBoostConfig);
      setBlackBoostConfig(sanitizedBoost);
      setStoredBlackBoostConfig(sanitizedBoost);
    }
    if (ps.hwMode) {
      setHwMode(ps.hwMode);
      setStoredHardwareModeLocal(ps.hwMode);
    }
    if (ps.shortcutMap) {
      if (isElectronDesktopEnvironment()) {
        // Keep Desktop Player shortcuts (Mini Tela F9, Mini Black F10, and unassigned Player controls)
        // isolated from older Web account snapshots that still carry P/M/F defaults.
        let hasLocalDesktopShortcuts = false;
        try {
          hasLocalDesktopShortcuts = Boolean(
            localStorage.getItem(SHORTCUT_DESKTOP_STORAGE_KEY),
          );
        } catch {
          hasLocalDesktopShortcuts = false;
        }
        if (!hasLocalDesktopShortcuts) {
          const rawMap = ps.shortcutMap as Record<string, unknown>;
          const isNewDesktopSchema = Boolean(rawMap.floatingPanelToggle);
          if (isNewDesktopSchema) {
            const normalizedMap = sanitizeShortcutMap(ps.shortcutMap, {
              isDesktop: true,
            });
            setShortcutMap(normalizedMap);
            saveShortcutMap(normalizedMap, { isDesktop: true });
          } else {
            const desktopDefaults = createDefaultShortcutMap({ isDesktop: true });
            const parsedCloud = sanitizeShortcutMap(ps.shortcutMap, {
              isDesktop: true,
            });
            const merged: ShortcutMap = {
              ...parsedCloud,
              miniBlackToggle: desktopDefaults.miniBlackToggle,
              floatingPanelToggle: desktopDefaults.floatingPanelToggle,
              playerPlayPause: desktopDefaults.playerPlayPause,
              playerMuteToggle: desktopDefaults.playerMuteToggle,
              playerFullscreenToggle: desktopDefaults.playerFullscreenToggle,
            };
            setShortcutMap(merged);
            saveShortcutMap(merged, { isDesktop: true });
          }
        }
      } else {
        const normalizedMap = sanitizeShortcutMap(ps.shortcutMap, {
          isDesktop: false,
        });
        setShortcutMap(normalizedMap);
        saveShortcutMap(normalizedMap, { isDesktop: false });
      }
    }
  }, []);

  useEffect(() => {
    let active = true;

    const hydrateAuthenticatedUser = (me: PublicUser) => {
      if (!active) return;
      const previousUserId = userRef.current?.id ?? null;
      if (previousUserId && previousUserId !== me.id) {
        const transitioned = transitionAccountSessions(
          simultaneousStateRef.current,
          previousUserId,
          me.id,
        );
        if (transitioned.terminatedPublish) {
          isBroadcastLiveRef.current = false;
          setIsBroadcastLive(false);
          window.blackStreamDesktop?.setDesktopLiveState?.(false);
        }
        if (transitioned.terminatedPublish || transitioned.terminatedWatch) {
          simultaneousStateRef.current = transitioned.state;
          setSimultaneousState(transitioned.state);
        }
      }
      void syncSupabaseBackendSession();
      applyAccountPlayerSettings(me);
      const serverPrefs = migrateUserPreferences(
        me.preferences,
        DEFAULT_USER_PREFERENCES,
      );
      const persistent = isSupabaseKeepSignedIn();
      const pendingDraft = loadPendingPrefsSessionBackup(me.id);
      if (pendingDraft && pendingDraft.updatedAt > serverPrefs.updatedAt) {
        saveAccountThemeCache(me.id, pendingDraft, persistent);
        setUser(me);
        if (JSON.stringify(preferencesRef.current) !== JSON.stringify(pendingDraft)) {
          preferencesRef.current = pendingDraft;
          setPreferences(pendingDraft);
        }
        pendingPrefsPayloadRef.current = pendingDraft;
        setSyncStatus('saving');
        void saveAccountPreferences(pendingDraft)
          .then((saved) => {
            if (!active || userRef.current?.id !== me.id) return;
            pendingPrefsPayloadRef.current = null;
            savePendingPrefsSessionBackup(me.id, null);
            const normalizedSaved = migrateUserPreferences(
              saved,
              DEFAULT_USER_PREFERENCES,
            );
            saveAccountThemeCache(me.id, normalizedSaved, isSupabaseKeepSignedIn());
            setUser((prev) =>
              prev ? { ...prev, preferences: normalizedSaved } : prev,
            );
            if (
              JSON.stringify(preferencesRef.current) !==
              JSON.stringify(normalizedSaved)
            ) {
              preferencesRef.current = normalizedSaved;
              setPreferences(normalizedSaved);
            }
            setSyncStatus('saved');
            setSyncError(null);
          })
          .catch((err) => {
            if (!active) return;
            setSyncStatus('error');
            setSyncError(
              err instanceof Error
                ? err.message
                : 'Pendência ao sincronizar personalizações.',
            );
          });
        setAuthLoading(false);
        setAwaitingInitialAccountTheme(false);
        return;
      }
      savePendingPrefsSessionBackup(me.id, null);
      saveAccountThemeCache(me.id, serverPrefs, persistent);
      setUser(me);
      if (JSON.stringify(preferencesRef.current) !== JSON.stringify(serverPrefs)) {
        preferencesRef.current = serverPrefs;
        setPreferences(serverPrefs);
      }
      setSyncStatus('saved');
      setSyncError(null);
      setAuthLoading(false);
      setAwaitingInitialAccountTheme(false);
    };

    let startupHydrationInFlight = true;

    void (async () => {
      try {
        const oauthResult = await completeOAuthCallbackFromUrl();
        if (!active) return;
        if (oauthResult.handled) {
          if (oauthResult.error) {
            setOauthAuthError(oauthResult.error);
            setRoute({ view: 'account' });
            return;
          }
          if (oauthResult.user) {
            setOauthAuthError(null);
            hydrateAuthenticatedUser(oauthResult.user);
            return;
          }
        }
        const me = await fetchCurrentUser();
        if (!active) return;
        if (!me) {
          if (hasAccountThemeCache()) {
            clearAccountThemeCache();
            clearSignedUrlCache();
            const guestPrefs = loadGuestPreferences();
            if (
              JSON.stringify(preferencesRef.current) !==
              JSON.stringify(guestPrefs)
            ) {
              preferencesRef.current = guestPrefs;
              setPreferences(guestPrefs);
            }
          }
          return;
        }
        hydrateAuthenticatedUser(me);
      } catch {
        // Ignore session restore failure when server is starting
      } finally {
        startupHydrationInFlight = false;
        if (active) {
          setAuthLoading(false);
          setAwaitingInitialAccountTheme(false);
        }
      }
    })();

    const unsubscribeAuth = subscribeSupabaseAuthEvents({
      onPasswordRecovery: () => {
        if (!active) return;
        setPasswordRecoveryMode(true);
        setRoute({ view: 'account' });
      },
      onSignedIn: () => {
        if (
          !active ||
          startupHydrationInFlight ||
          isSupabaseOAuthFinalizationInFlight()
        ) {
          return;
        }
        void syncSupabaseBackendSession(undefined, { forceRefresh: true });
        void fetchCurrentUser()
          .then((signedInUser) => {
            if (
              !active ||
              !signedInUser ||
              isSupabaseOAuthFinalizationInFlight()
            ) {
              return;
            }
            setOauthAuthError(null);
            if (!userRef.current || userRef.current.id !== signedInUser.id) {
              hydrateAuthenticatedUser(signedInUser);
            } else {
              setUser(signedInUser);
            }
          })
          .catch(() => null);
      },
      onSignedOut: () => {
        if (!active) return;
        const previousId = userRef.current?.id ?? null;

        const finalizeSignedOut = () => {
          if (!active) return;
          if (previousId) {
            const transitioned = transitionAccountSessions(
              simultaneousStateRef.current,
              previousId,
              null,
            );
            if (transitioned.terminatedPublish) {
              isBroadcastLiveRef.current = false;
              setIsBroadcastLive(false);
              window.blackStreamDesktop?.setDesktopLiveState?.(false);
            }
            if (transitioned.terminatedPublish || transitioned.terminatedWatch) {
              simultaneousStateRef.current = transitioned.state;
              setSimultaneousState(transitioned.state);
              setRoute({ view: 'home' });
              setActiveShellTab('home');
            }
          }
          void clearSupabaseBackendSession();
          clearAccountThemeCache();
          clearSignedUrlCache();
          setIsVerifiedAdmin(false);
          setUser(null);
          setNotifications([]);
          setUnreadNotificationsCount(0);
          setFriendsForNotifications([]);
          setPresenceUpdates({});
          setAccountSectionRequest(null);
          const guestPrefs = loadGuestPreferences();
          preferencesRef.current = guestPrefs;
          setPreferences(guestPrefs);
          setSyncStatus('idle');
          setSyncError(null);
        };

        const hasActiveMediaSession =
          simultaneousStateRef.current.publish.isLive ||
          simultaneousStateRef.current.publish.mounted ||
          Boolean(simultaneousStateRef.current.watch);

        // Guard against spurious SIGNED_OUT emitted during focus/visibility/multi-window
        // token refresh races (e.g., clicking outside BLACK STREAM or Alt+Tab while watching).
        if (!explicitLogoutInFlightRef.current && previousId && hasActiveMediaSession) {
          void (async () => {
            let verifiedUserId: string | null = null;
            try {
              const client = getSupabaseClient();
              const sessionRes = await client?.auth.getSession();
              verifiedUserId = sessionRes?.data?.session?.user?.id ?? null;
              if (!verifiedUserId) {
                const refreshed = await ensureFreshSupabaseSession(client, {
                  forceRefresh: false,
                });
                verifiedUserId = refreshed?.user?.id ?? null;
              }
            } catch {
              verifiedUserId = null;
            }
            if (!active) return;
            const decision = resolveAuthSignedOutAction({
              state: simultaneousStateRef.current,
              previousUserId: previousId,
              explicitLogout: explicitLogoutInFlightRef.current,
              verifiedSessionUserId: verifiedUserId,
              hasStoredSessionHint: hasStoredSupabaseSessionHint(),
            });
            if (decision.action === 'preserve-active-session') {
              void syncSupabaseBackendSession(undefined, { forceRefresh: false }).catch(
                () => false,
              );
              return;
            }
            finalizeSignedOut();
          })();
          return;
        }

        finalizeSignedOut();
      },
      onTokenRefreshed: () => {
        if (!active) return;
        void syncSupabaseBackendSession(undefined, { forceRefresh: true });
        void fetchCurrentUser()
          .then((refreshed) => {
            if (active && refreshed) {
              setUser((prev) =>
                prev && prev.id === refreshed.id ? refreshed : prev ?? refreshed,
              );
            }
          })
          .catch(() => null);
      },
    });

    const stopKeepAlive = startSupabaseSessionKeepAlive();

    // Desktop-only: persistent listener for late/detached Google OAuth callbacks
    // (127.0.0.1 loopback or blackstream:// protocol) + silent session resync
    // when returning from system tray or background. Never active on Web/Site.
    let unsubscribeDesktopOAuth: (() => void) | undefined;
    let handleDesktopFocusResync: (() => void) | undefined;
    if (isElectronDesktopEnvironment()) {
      unsubscribeDesktopOAuth = window.blackStreamDesktop?.onDesktopOAuthCallback?.(
        (payload) => {
          if (!active) return;
          void completeDesktopOAuthPayload(payload)
            .then((result) => {
              if (!active || !result.handled) return;
              if (result.error) {
                setOauthAuthError(result.error);
                setRoute({ view: 'account' });
                return;
              }
              if (result.user) {
                setOauthAuthError(null);
                hydrateAuthenticatedUser(result.user);
              }
            })
            .catch(() => null);
        },
      );

      let lastDesktopResyncAt = 0;
      handleDesktopFocusResync = () => {
        if (!active || !userRef.current) return;
        const now = Date.now();
        if (now - lastDesktopResyncAt < 15_000) return;
        lastDesktopResyncAt = now;
        void syncSupabaseBackendSession(undefined, { forceRefresh: false }).catch(
          () => false,
        );
      };
      window.addEventListener('focus', handleDesktopFocusResync);
    }

    return () => {
      active = false;
      unsubscribeAuth();
      stopKeepAlive();
      unsubscribeDesktopOAuth?.();
      if (handleDesktopFocusResync) {
        window.removeEventListener('focus', handleDesktopFocusResync);
      }
    };
  }, [applyAccountPlayerSettings]);

  const refreshHardwareCapabilities = useCallback(async () => {
    hwProbeTriggeredRef.current = true;
    setDetectingHw(true);
    try {
      const { detectHardwareCapabilities } = await import(
        './lib/hardwareAcceleration'
      );
      const report = await detectHardwareCapabilities();
      setHwCapabilities(report);
      return report;
    } finally {
      setDetectingHw(false);
    }
  }, []);

  // Load hardwareAcceleration (+ livekit codec probes) strictly on demand when Broadcast or Settings is opened,
  // keeping the initial Home/Streams/Personalization/Profile bundle ~1.07 MB lighter and skipping startup WebGL/WebCodecs work.
  useEffect(() => {
    if (hwProbeTriggeredRef.current) return undefined;
    if (
      simultaneousState.publish.mounted ||
      route.view === 'broadcast' ||
      activeShellTab === 'settings' ||
      settingsOpen
    ) {
      void refreshHardwareCapabilities();
    }
    return undefined;
  }, [
    simultaneousState.publish.mounted,
    route.view,
    activeShellTab,
    settingsOpen,
    refreshHardwareCapabilities,
  ]);

  // Pause decorative background animations when the browser tab is hidden
  useEffect(() => {
    const syncVisibility = () => {
      document.documentElement.setAttribute(
        'data-bs-page-hidden',
        document.hidden ? 'true' : 'false',
      );
    };
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      document.documentElement.removeAttribute('data-bs-page-hidden');
    };
  }, []);

  // Give WebRTC video decode/encode full GPU headroom by pausing ambient waves during live video
  useEffect(() => {
    const videoActive =
      Boolean(simultaneousState.watch) || isBroadcastLive;
    document.documentElement.setAttribute(
      'data-bs-video-active',
      videoActive ? 'true' : 'false',
    );
    return () => {
      document.documentElement.removeAttribute('data-bs-video-active');
    };
  }, [simultaneousState.watch, isBroadcastLive]);

  // Desktop-only (v1.0.6): sync real app activity state (idle / broadcasting / watching)
  // to Electron's state-based resource manager so idle/unfocused windows drop GPU usage near 0%
  // while active streams and Mini Tela remain unthrottled and fluid.
  useEffect(() => {
    if (!getPlatformCapabilities().isDesktop) return undefined;
    const bridge = window.blackStreamDesktop;
    const nextState: 'idle' | 'broadcasting' | 'watching' = isBroadcastLive
      ? 'broadcasting'
      : simultaneousState.watch
        ? 'watching'
        : 'idle';
    const miniTelaPlaying = Boolean(
      desktopMiniBlackOpen &&
        simultaneousState.watch &&
        !watchMiniBlackSnapshot?.localPaused,
    );
    bridge?.setDesktopActivityState?.({
      state: nextState,
      miniTelaPlaying,
    });
    return undefined;
  }, [
    isBroadcastLive,
    simultaneousState.watch,
    desktopMiniBlackOpen,
    watchMiniBlackSnapshot?.localPaused,
  ]);

  // Desktop-only (v1.0.6): apply OS window power state (active / idle-unfocused / hidden)
  // strictly on Desktop so unfocused/occluded windows pause GPU animations when behind games.
  useEffect(() => {
    if (!getPlatformCapabilities().isDesktop) return undefined;
    const bridge = window.blackStreamDesktop;
    const applyPolicy = (policy: {
      effectiveState?: string;
      mainWindowPowerState?: string;
      pauseAnimations?: boolean;
    }) => {
      const powerAttr =
        policy.mainWindowPowerState === 'hidden'
          ? 'hidden'
          : policy.pauseAnimations
            ? 'idle-unfocused'
            : 'active';
      document.documentElement.setAttribute('data-bs-desktop-power', powerAttr);
      if (policy.effectiveState) {
        document.documentElement.setAttribute(
          'data-bs-desktop-activity',
          policy.effectiveState,
        );
      }
    };

    void bridge?.getDesktopResourceState?.().then((policy) => {
      if (policy) applyPolicy(policy);
    });
    const dispose = bridge?.onDesktopPowerState?.((policy) => {
      applyPolicy(policy);
    });
    return () => {
      dispose?.();
      document.documentElement.removeAttribute('data-bs-desktop-power');
      document.documentElement.removeAttribute('data-bs-desktop-activity');
    };
  }, []);

  useEffect(() => {
    return () => {
      if (friendsRefreshTimerRef.current !== null) {
        window.clearTimeout(friendsRefreshTimerRef.current);
        friendsRefreshTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    void fetchConfigStatus()
      .then(setConfigStatus)
      .catch(() => {
        // Ignore transient status fetch failure
      });
  }, []);

  const refreshAnnouncements = useCallback(async () => {
    try {
      const list = await fetchPublishedAnnouncements();
      setAnnouncements(list);
    } catch {
      // ignore transient announcements fetch failure
    }
  }, []);

  useEffect(() => {
    void refreshAnnouncements();
  }, [refreshAnnouncements]);

  const refreshNotificationsState = useCallback(async () => {
    try {
      const snap = await fetchNotifications();
      setNotifications(snap.notifications);
      setUnreadNotificationsCount(snap.unreadCount);
      setNotificationSettings(snap.settings);
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    if (!user?.id) {
      setNotifications([]);
      setUnreadNotificationsCount(0);
      setFriendsForNotifications([]);
      setPresenceUpdates({});
      return;
    }
    setNotificationSettings(
      user.notificationSettings ?? {
        muteAllUntil: null,
      },
    );
    void refreshNotificationsState();
    void fetchFriendsSnapshot()
      .then((snap) => setFriendsForNotifications(snap.friends))
      .catch(() => {
        // ignore
      });
  }, [user?.id, refreshNotificationsState]);

  const triggerBellPulse = useCallback(() => {
    setPulseBell(true);
    if (bellPulseTimerRef.current !== null) {
      window.clearTimeout(bellPulseTimerRef.current);
    }
    bellPulseTimerRef.current = window.setTimeout(() => {
      setPulseBell(false);
      bellPulseTimerRef.current = null;
    }, 3600);
  }, []);

  const handleRealtimeEvent = useCallback(
    (event: RealtimeServerEvent) => {
      switch (event.type) {
        case 'connected':
          setUser((prev) => {
            if (!prev || prev.effectivePresence === event.effectivePresence) {
              return prev;
            }
            return { ...prev, effectivePresence: event.effectivePresence };
          });
          break;
        case 'presence:update':
          setPresenceUpdates((prev) => {
            const existing = prev[event.userId];
            const nextLastSeen =
              event.lastSeenAt !== undefined
                ? event.lastSeenAt
                : event.isOnline
                  ? Date.now()
                  : null;
            if (
              existing &&
              existing.presenceStatus === event.presenceStatus &&
              existing.isOnline === event.isOnline &&
              existing.lastSeenAt === nextLastSeen
            ) {
              return prev;
            }
            return {
              ...prev,
              [event.userId]: {
                presenceStatus: event.presenceStatus,
                isOnline: event.isOnline,
                lastSeenAt: nextLastSeen,
              },
            };
          });
          setUser((prev) => {
            if (
              !prev ||
              prev.id !== event.userId ||
              prev.effectivePresence === event.presenceStatus
            ) {
              return prev;
            }
            return { ...prev, effectivePresence: event.presenceStatus };
          });
          break;
        case 'notification:new': {
          if (
            (event.notification.type as string) === 'message' ||
            (event.notification.actionType as string | undefined) === 'chat'
          ) {
            break;
          }
          const alreadyExists = notificationsRef.current.some(
            (n) => n.id === event.notification.id,
          );
          if (!alreadyExists) {
            const next = [event.notification, ...notificationsRef.current].slice(
              0,
              100,
            );
            notificationsRef.current = next;
            setNotifications(next);
            setUnreadNotificationsCount(next.filter((n) => !n.read).length);
          }
          triggerBellPulse();
          if (
            event.notification.type === 'official_announcement' ||
            event.notification.type === 'app_update'
          ) {
            void refreshAnnouncements();
          }
          break;
        }
        case 'notifications:sync':
          setUnreadNotificationsCount(event.unreadCount);
          void refreshNotificationsState();
          break;
        case 'friends:update':
          setFriendsRefreshKey((prev) => prev + 1);
          if (friendsRefreshTimerRef.current !== null) {
            window.clearTimeout(friendsRefreshTimerRef.current);
          }
          friendsRefreshTimerRef.current = window.setTimeout(() => {
            friendsRefreshTimerRef.current = null;
            void fetchFriendsSnapshot()
              .then((snap) => setFriendsForNotifications(snap.friends))
              .catch(() => {
                // ignore
              });
          }, 300);
          break;
        case 'pix:charge-updated':
          if (event.charge.status === 'paid') {
            showToast('Contribuição Pix recebida! Obrigado por apoiar o BLACK STREAM.');
          }
          break;
        case 'announcement:published':
          setAnnouncements((prev) =>
            prev.some((a) => a.id === event.announcement.id)
              ? prev
              : [event.announcement, ...prev],
          );
          break;
        case 'announcement:updated':
          setAnnouncements((prev) => {
            if (event.announcement.status !== 'published') {
              return prev.filter((a) => a.id !== event.announcement.id);
            }
            const exists = prev.some((a) => a.id === event.announcement.id);
            return exists
              ? prev.map((a) =>
                  a.id === event.announcement.id ? event.announcement : a,
                )
              : [event.announcement, ...prev];
          });
          break;
        case 'announcement:deleted':
          setAnnouncements((prev) =>
            prev.filter((a) => a.id !== event.announcementId),
          );
          break;
        case 'feedback:updated':
          setFeedbackRefreshToken((prev) => prev + 1);
          break;
      }
    },
    [refreshAnnouncements, refreshNotificationsState, showToast, triggerBellPulse],
  );

  useRealtimeConnection(user, handleRealtimeEvent);

  // Lightweight presence heartbeat (every 3.5 min + startup + stream confirmation +
  // resume/reconnect). Skips unnecessary writes when invisible or showActivityStatus=false,
  // and never marks the user offline on a single transient failure.
  const activeUserId = user?.id ?? null;
  useEffect(() => {
    if (!activeUserId) return undefined;

    const controller = createPresenceHeartbeatController({
      sendBeat: (ctx) =>
        sendPresenceHeartbeat({
          activityState: ctx.activityState,
          reason: ctx.reason,
        }),
      canSend: () => {
        const current = userRef.current;
        if (!current || current.id !== activeUserId) return false;
        if (current.presenceStatus === 'invisible') return false;
        if (current.privacy && current.privacy.showActivityStatus === false) {
          return false;
        }
        return true;
      },
      isNetworkOnline: () =>
        typeof navigator === 'undefined' ? true : navigator.onLine !== false,
      getActivityState: () => {
        if (isBroadcastLiveRef.current) return 'streaming';
        if (
          typeof document !== 'undefined' &&
          document.visibilityState === 'visible'
        ) {
          return 'active';
        }
        return 'background';
      },
    });

    controller.start();

    const unregisterExternal = registerPresenceHeartbeatListener(
      (reason, opts) => {
        void controller.trigger(reason, opts);
      },
    );

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void controller.trigger('resume');
      }
    };
    const handleFocus = () => {
      void controller.trigger('resume');
    };
    const handleOnline = () => {
      void controller.trigger('reconnect', { force: true });
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);

    return () => {
      unregisterExternal();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
      controller.stop();
    };
  }, [activeUserId]);

  // Verify exclusive owner/admin permission against backend whenever user changes
  useEffect(() => {
    let active = true;
    // Immediately revoke any prior account's admin UI privilege before checking the new account
    setIsVerifiedAdmin(false);
    if (!user?.id) {
      return () => {
        active = false;
      };
    }
    void fetchAdminStatus()
      .then((status) => {
        if (active) setIsVerifiedAdmin(Boolean(status.isAdmin));
      })
      .catch(() => {
        if (active) setIsVerifiedAdmin(false);
      });
    return () => {
      active = false;
    };
  }, [user?.id]);

  // Periodically prune expired notifications while authenticated if auto-clean is enabled
  useEffect(() => {
    if (!user?.id) return undefined;
    const maxAgeMs = getNotificationAutoCleanMs(
      notificationSettings.autoCleanInterval,
    );
    if (!maxAgeMs) return undefined;
    const timer = window.setInterval(() => {
      const cutoff = Date.now() - maxAgeMs;
      const current = notificationsRef.current;
      const hasExpired = current.some((n) => n.createdAt < cutoff);
      if (!hasExpired) return;
      const kept = current.filter((n) => n.createdAt >= cutoff);
      notificationsRef.current = kept;
      setNotifications(kept);
      setUnreadNotificationsCount(kept.filter((n) => !n.read).length);
      void refreshNotificationsState();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [
    user?.id,
    notificationSettings.autoCleanInterval,
    refreshNotificationsState,
  ]);

  useEffect(() => {
    function handlePopState() {
      const next = getInitialRoute();
      setRoute(next);
      if (next.view === 'broadcast') {
        setSimultaneousState((prev) => {
          const updated = openPublishWorkspace(prev, userRef.current?.id ?? null);
          simultaneousStateRef.current = updated;
          return updated;
        });
      } else if (next.view === 'watch') {
        const nextWatchSessionId = `watch-${++watchSessionSeqRef.current}`;
        setSimultaneousState((prev) => {
          const opened = openWatchSession(prev, {
            roomName: next.roomName,
            streamMode: next.streamMode,
            prejoined: next.prejoined,
            accountUserId: userRef.current?.id ?? null,
            sessionId: nextWatchSessionId,
          });
          simultaneousStateRef.current = opened.state;
          return opened.state;
        });
      } else {
        setActiveShellTab(next.view);
        setSimultaneousState((prev) => {
          const updated = showShellSurface(prev);
          simultaneousStateRef.current = updated;
          return updated;
        });
      }
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Track whether user is focused in an editable field inside BLACK STREAM
  // ONLY when running inside Electron desktop bridge (avoids full-app re-renders on every web input focus)
  useEffect(() => {
    if (!window.blackStreamDesktop?.syncGlobalShortcuts) return undefined;
    const syncEditableState = () => {
      const next = isEditableKeyboardTarget(document.activeElement);
      setIsTypingInEditable((prev) => (prev === next ? prev : next));
    };
    const handleBlur = () => setIsTypingInEditable(false);

    window.addEventListener('focusin', syncEditableState);
    window.addEventListener('focusout', syncEditableState);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('focusin', syncEditableState);
      window.removeEventListener('focusout', syncEditableState);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  // Sync enabled desktop-global shortcuts to Electron main process
  useEffect(() => {
    const bridge = window.blackStreamDesktop;
    if (!bridge?.syncGlobalShortcuts) return undefined;

    const allGlobals = getEnabledDesktopGlobalShortcuts(shortcutMap);
    const filteredGlobals = isTypingInEditable
      ? allGlobals.filter((item) => {
          const b = shortcutMap[item.id];
          const isFn = /^F\d{1,2}$/i.test(b.code);
          return b.ctrlKey || b.altKey || isFn;
        })
      : allGlobals;

    let cancelled = false;
    void bridge
      .syncGlobalShortcuts(
        filteredGlobals.map((item) => ({
          id: item.id,
          accelerator: item.accelerator,
        })),
      )
      .then((res) => {
        if (cancelled || !res) return;
        const normalized: Record<string, ShortcutRegistrationStatus> = {};
        for (const [id, entry] of Object.entries(res)) {
          normalized[id] = {
            id: id as ShortcutActionId,
            accelerator: entry.accelerator,
            ok: entry.ok,
            error: entry.error,
          };
        }
        setDesktopRegistrationStatuses(normalized);
      })
      .catch(() => {
        // Ignore bridge failure
      });

    return () => {
      cancelled = true;
    };
  }, [shortcutMap, isTypingInEditable]);

  const navigateTo = useCallback(
    (next: ActiveRoute) => {
      if (next.view === 'broadcast') {
        setSimultaneousState((prev) => {
          const updated = openPublishWorkspace(prev, userRef.current?.id ?? null);
          simultaneousStateRef.current = updated;
          return updated;
        });
      } else if (next.view === 'watch') {
        const nextWatchSessionId = `watch-${++watchSessionSeqRef.current}`;
        const opened = openWatchSession(simultaneousStateRef.current, {
          roomName: next.roomName,
          streamMode: next.streamMode,
          prejoined: next.prejoined,
          accountUserId: userRef.current?.id ?? null,
          sessionId: nextWatchSessionId,
        });
        if (opened.blockedReason === 'self-broadcast') {
          showToast('Você já está transmitindo esta sala.');
          return;
        }
        simultaneousStateRef.current = opened.state;
        setSimultaneousState(opened.state);
      } else {
        setActiveShellTab(next.view);
        setSimultaneousState((prev) => {
          const updated = showShellSurface(prev);
          simultaneousStateRef.current = updated;
          return updated;
        });
      }

      setRoute(next);
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete('watch');
        url.searchParams.delete('broadcast');
        url.searchParams.delete('tab');
        if (next.view === 'watch') {
          url.searchParams.set('watch', next.roomName);
        } else if (next.view === 'broadcast') {
          url.searchParams.set('broadcast', '1');
        } else if (
          next.view === 'streams' ||
          next.view === 'personalization' ||
          next.view === 'account' ||
          next.view === 'settings'
        ) {
          url.searchParams.set('tab', next.view);
        }
        window.history.pushState({}, '', url.toString());
      } catch {
        // ignore
      }
    },
    [showToast],
  );

  function handleChangeHwMode(nextMode: HardwareAccelerationMode) {
    setHwMode(nextMode);
    setStoredHardwareModeLocal(nextMode);
    if (userRef.current) {
      void saveAccountPlayerSettings({ hwMode: nextMode }).catch(() => null);
    }
  }

  function handleChangeShortcutMap(next: ShortcutMap) {
    const isDesktop = isElectronDesktopEnvironment();
    setShortcutMap(next);
    saveShortcutMap(next, { isDesktop });
    if (userRef.current && !isDesktop) {
      void saveAccountPlayerSettings({ shortcutMap: next }).catch(() => null);
    }
  }

  function handleResetAllShortcuts() {
    const isDesktop = isElectronDesktopEnvironment();
    const defaults = createDefaultShortcutMap({ isDesktop });
    handleChangeShortcutMap(defaults);
  }

  function handleChangeBlackBoostConfig(next: BlackBoostConfig) {
    const sanitized = sanitizeBlackBoostConfig(next);
    setBlackBoostConfig(sanitized);
    setStoredBlackBoostConfig(sanitized);
    if (userRef.current) {
      void saveAccountPlayerSettings({ blackBoostConfig: sanitized }).catch(
        () => null,
      );
    }
  }

  useEffect(() => {
    const flushPendingBeforeUnload = () => {
      if (userRef.current && pendingPrefsPayloadRef.current) {
        flushAccountPreferencesKeepalive(pendingPrefsPayloadRef.current);
      }
    };
    window.addEventListener('pagehide', flushPendingBeforeUnload);
    window.addEventListener('beforeunload', flushPendingBeforeUnload);
    return () => {
      window.removeEventListener('pagehide', flushPendingBeforeUnload);
      window.removeEventListener('beforeunload', flushPendingBeforeUnload);
      if (pendingSyncTimerRef.current !== null) {
        window.clearTimeout(pendingSyncTimerRef.current);
      }
      if (pendingSyncResolveRef.current) {
        pendingSyncResolveRef.current(false);
        pendingSyncResolveRef.current = null;
      }
    };
  }, []);

  const persistUpdatedPreferences = useCallback(
    async (
      nextPrefs: UserPreferences,
      options?: { immediate?: boolean },
    ): Promise<boolean> => {
      const currentUser = userRef.current;
      if (!currentUser && visualThemeUsesAnimeCategory(nextPrefs.visualTheme)) {
        return false;
      }
      preferencesRef.current = nextPrefs;
      setPreferences(nextPrefs);
      if (!currentUser) {
        saveGuestPreferences(nextPrefs);
        setHasLocalGuestCustoms(hasCustomGuestPreferences());
        setSyncStatus('saved');
        setSyncError(null);
        return true;
      }

      const targetUserId = currentUser.id;
      const seq = ++syncSeqRef.current;
      pendingPrefsPayloadRef.current = nextPrefs;
      savePendingPrefsSessionBackup(targetUserId, nextPrefs);
      saveAccountThemeCache(targetUserId, nextPrefs, isSupabaseKeepSignedIn());

      if (pendingSyncTimerRef.current !== null) {
        window.clearTimeout(pendingSyncTimerRef.current);
        pendingSyncTimerRef.current = null;
      }
      if (pendingSyncResolveRef.current) {
        pendingSyncResolveRef.current(true);
        pendingSyncResolveRef.current = null;
      }

      setSyncStatus('saving');
      setSyncError(null);

      const commitToServer = async (): Promise<boolean> => {
        try {
          const saved = await saveAccountPreferences(nextPrefs);
          if (seq !== syncSeqRef.current || userRef.current?.id !== targetUserId) {
            return true;
          }
          pendingPrefsPayloadRef.current = null;
          savePendingPrefsSessionBackup(targetUserId, null);
          const normalized = migrateUserPreferences(
            saved,
            DEFAULT_USER_PREFERENCES,
          );
          saveAccountThemeCache(
            targetUserId,
            normalized,
            isSupabaseKeepSignedIn(),
          );
          setUser((prev) =>
            prev && prev.id === targetUserId
              ? { ...prev, preferences: normalized }
              : prev,
          );
          preferencesRef.current = normalized;
          setPreferences(normalized);
          setSyncStatus('saved');
          setSyncError(null);
          return true;
        } catch (err) {
          if (seq !== syncSeqRef.current || userRef.current?.id !== targetUserId) {
            return false;
          }
          const msg =
            err instanceof Error
              ? err.message
              : 'Erro ao sincronizar personalizações.';
          console.error('[BLACK STREAM] Falha ao sincronizar personalizações:', err);
          setSyncStatus('error');
          setSyncError(msg);
          return false;
        }
      };

      if (options?.immediate) {
        return commitToServer();
      }

      return new Promise<boolean>((resolve) => {
        pendingSyncResolveRef.current = resolve;
        pendingSyncTimerRef.current = window.setTimeout(() => {
          pendingSyncTimerRef.current = null;
          const finish = pendingSyncResolveRef.current;
          pendingSyncResolveRef.current = null;
          void commitToServer().then((ok) => finish?.(ok));
        }, 240);
      });
    },
    [],
  );

  const handleUpdatePreferences = useCallback(
    (
      patch: Partial<UserPreferences>,
      options?: { immediate?: boolean },
    ): Promise<boolean> => {
      if (
        !userRef.current &&
        patch.visualTheme &&
        visualThemeUsesAnimeCategory(patch.visualTheme)
      ) {
        showToast(
          'Entre ou crie uma conta para aplicar e salvar personalizações de Anime.',
        );
        return Promise.resolve(false);
      }
      const current = preferencesRef.current;
      const nextPrefs = sanitizeUserPreferences(
        { ...current, ...patch, updatedAt: Date.now() },
        current,
      );
      return persistUpdatedPreferences(nextPrefs, options);
    },
    [persistUpdatedPreferences, showToast],
  );

  function handleResetPreferences(): Promise<boolean> {
    const resetPrefs: UserPreferences = {
      ...DEFAULT_USER_PREFERENCES,
      updatedAt: Date.now(),
    };
    return persistUpdatedPreferences(resetPrefs, { immediate: true });
  }

  function handleRetrySyncPreferences(): Promise<boolean> {
    const payload = pendingPrefsPayloadRef.current ?? preferencesRef.current;
    return persistUpdatedPreferences(
      { ...payload, updatedAt: Date.now() },
      { immediate: true },
    );
  }

  const dispatchShortcutAction = useCallback(
    (actionId: ShortcutActionId) => {
      const currentSim = simultaneousStateRef.current;

      // Navigation actions — allowed even while broadcasting or watching (sessions stay alive)
      if (
        actionId === 'navHome' ||
        actionId === 'navStreams' ||
        actionId === 'navPersonalization' ||
        actionId === 'navAccount' ||
        actionId === 'navSettings'
      ) {
        const tabMap: Record<
          'navHome' | 'navStreams' | 'navPersonalization' | 'navAccount' | 'navSettings',
          SidebarTab
        > = {
          navHome: 'home',
          navStreams: 'streams',
          navPersonalization: 'personalization',
          navAccount: 'account',
          navSettings: 'settings',
        };
        navigateTo({ view: tabMap[actionId] });
        return;
      }

      if (actionId === 'sidebarToggle') {
        setSidebarCollapsed((prev) => !prev);
        return;
      }

      // Broadcast actions
      if (actionId === 'broadcastStart' || actionId === 'broadcastStopRequest') {
        if (!currentSim.publish.mounted) {
          if (actionId === 'broadcastStart') {
            navigateTo({ view: 'broadcast' });
          }
          return;
        }
        broadcastHandlersRef.current[actionId]?.();
        return;
      }

      // Desktop-only: Mini Black (F10) broadcast control overlay window
      if (actionId === 'floatingPanelToggle') {
        if (!getPlatformCapabilities().supportsGlobalF10MiniPanel) {
          return;
        }
        const now = Date.now();
        if (now - (lastDesktopWindowShortcutAtRef.current.floatingPanelToggle ?? 0) < 160) {
          return;
        }
        lastDesktopWindowShortcutAtRef.current.floatingPanelToggle = now;
        handleToggleDesktopMiniBlackControl();
        return;
      }

      // Desktop-only: Mini Tela (F9) — prefers zero-re-encode Desktop PiP while watching a live stream,
      // and opens the Electron Mini Tela friends launcher when no watch session is active.
      if (actionId === 'miniBlackToggle') {
        if (!getPlatformCapabilities().supportsMiniBlack) {
          return;
        }
        const now = Date.now();
        if (now - (lastDesktopWindowShortcutAtRef.current.miniBlackToggle ?? 0) < 160) {
          return;
        }
        lastDesktopWindowShortcutAtRef.current.miniBlackToggle = now;
        if (currentSim.watch && watchHandlersRef.current.miniBlackToggle) {
          watchHandlersRef.current.miniBlackToggle();
        } else if (window.blackStreamDesktop?.toggleElectronMiniBlack) {
          handleToggleDesktopMiniBlack();
        }
        return;
      }

      if (currentSim.watch) {
        watchHandlersRef.current[actionId]?.();
      }
    },
    [
      navigateTo,
      handleToggleDesktopMiniBlack,
      handleToggleDesktopMiniBlackControl,
    ],
  );

  // Listen to Electron OS-global shortcut triggers
  useEffect(() => {
    const bridge = window.blackStreamDesktop;
    if (!bridge?.onGlobalShortcutTriggered) return undefined;
    return bridge.onGlobalShortcutTriggered((actionId) => {
      const def = SHORTCUT_DEFINITION_BY_ID[actionId as ShortcutActionId];
      if (!def) return;
      const binding = shortcutMapRef.current[def.id];
      if (!binding || !binding.enabled) return;
      dispatchShortcutAction(def.id);
    });
  }, [dispatchShortcutAction]);

  // Unified in-app keyboard shortcut listener
  useEffect(() => {
    const handleWindowKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const editing = isEditableKeyboardTarget(e.target);
      const desktopCaps = getPlatformCapabilities();
      const matches = findMatchingShortcutsInMap(
        e,
        shortcutMapRef.current,
        undefined,
        { includeDesktopOnly: desktopCaps.supportsMiniBlack },
      );
      if (matches.length === 0) return;

      const hasDesktopGlobalBridge = Boolean(
        desktopCaps.isDesktop && window.blackStreamDesktop?.syncGlobalShortcuts,
      );

      for (const actionId of matches) {
        const def = SHORTCUT_DEFINITION_BY_ID[actionId];
        const binding = shortcutMapRef.current[actionId];
        if (!def || !binding) continue;
        if (def.desktopOnly && !desktopCaps.supportsGlobalF10MiniPanel) {
          continue;
        }

        const isFnKey = /^F\d{1,2}$/i.test(binding.code);
        if (editing && !isFnKey) continue;

        // Avoid double-triggering when Electron's globalShortcut already registered this action
        const registeredInElectron =
          hasDesktopGlobalBridge &&
          def.supportsGlobalDesktop &&
          desktopRegRef.current[actionId]?.ok === true;
        if (registeredInElectron) {
          continue;
        }

        e.preventDefault();
        dispatchShortcutAction(actionId);
        break;
      }
    };

    window.addEventListener('keydown', handleWindowKeyDown);
    return () => window.removeEventListener('keydown', handleWindowKeyDown);
  }, [dispatchShortcutAction]);

  const registerWatchHandlers = useCallback(
    (handlers: Partial<Record<ShortcutActionId, () => void>>) => {
      watchHandlersRef.current = handlers;
    },
    [],
  );

  const registerBroadcastHandlers = useCallback(
    (handlers: Partial<Record<ShortcutActionId, () => void>>) => {
      broadcastHandlersRef.current = handlers;
    },
    [],
  );

  const handleBroadcastLiveStatusChange = useCallback((isLive: boolean) => {
    isBroadcastLiveRef.current = isLive;
    setIsBroadcastLive((prev) => (prev === isLive ? prev : isLive));
    window.blackStreamDesktop?.setDesktopLiveState?.(isLive);
  }, []);

  // Keep default broadcast mode aligned with authentication state on login/logout/account switch
  // so visiting BroadcastView while logged out never leaves an authenticated account stuck in guest-private.
  useEffect(() => {
    desktopOverlayModeTouchedRef.current = false;
    if (!user) {
      setDesktopOverlayMode('guest-private');
    } else {
      setDesktopOverlayMode('friends');
    }
  }, [user?.id]);

  // Keep Mini Black (F10) overlay visibility state synced with Electron main process
  useEffect(() => {
    const bridge = window.blackStreamDesktop;
    if (!bridge?.onOverlayVisibilityChanged) return undefined;
    return bridge.onOverlayVisibilityChanged((visible) => {
      desktopOverlayOpenRef.current = Boolean(visible);
      setDesktopOverlayOpen(Boolean(visible));
    });
  }, []);

  const triggerSilentDesktopBroadcastStart = useCallback(
    (rawPayload?: unknown) => {
      if (isBroadcastLiveRef.current) return;
      const payloadObj =
        rawPayload && typeof rawPayload === 'object'
          ? (rawPayload as {
              mode?: unknown;
              sourceId?: unknown;
              sourceName?: unknown;
              sourceKind?: unknown;
              processHint?: unknown;
              shareAudio?: unknown;
            })
          : {};
      const requestedMode: StreamMode =
        payloadObj.mode === 'friends' && userRef.current
          ? 'friends'
          : payloadObj.mode === 'guest-private'
            ? 'guest-private'
            : userRef.current
              ? desktopOverlayMode
              : 'guest-private';
      desktopOverlayModeTouchedRef.current = true;
      setDesktopOverlayMode(requestedMode);

      const explicitSourceId =
        typeof payloadObj.sourceId === 'string' && payloadObj.sourceId.trim()
          ? payloadObj.sourceId.trim()
          : desktopOverlaySelectedSourceRef.current?.id ?? null;
      const explicitSourceName =
        typeof payloadObj.sourceName === 'string' &&
        payloadObj.sourceName.trim()
          ? payloadObj.sourceName.trim()
          : desktopOverlaySelectedSourceRef.current?.name ?? null;
      const explicitSourceKind: 'window' | 'screen' | null =
        payloadObj.sourceKind === 'window'
          ? 'window'
          : payloadObj.sourceKind === 'screen'
            ? 'screen'
            : desktopOverlaySelectedSourceRef.current?.kind ?? null;
      const explicitProcessHint =
        typeof payloadObj.processHint === 'string'
          ? payloadObj.processHint
          : desktopOverlaySelectedSourceRef.current?.processHint ?? null;
      const shareAudio =
        typeof payloadObj.shareAudio === 'boolean'
          ? payloadObj.shareAudio
          : desktopOverlayShareAudioRef.current;

      if (explicitSourceId && explicitSourceName && explicitSourceKind) {
        const nextSrc = {
          id: explicitSourceId,
          name: explicitSourceName,
          kind: explicitSourceKind,
          processHint: explicitProcessHint,
        };
        setDesktopOverlaySelectedSource(nextSrc);
        desktopOverlaySelectedSourceRef.current = nextSrc;
      }
      setDesktopOverlayShareAudio(shareAudio);
      desktopOverlayShareAudioRef.current = shareAudio;

      const nextNonce = ++broadcastRequestSeqRef.current;
      setPendingBroadcastRequest({
        mode: requestedMode,
        autoStart: true,
        nonce: nextNonce,
        silentDesktopStart: true,
        sourceId: explicitSourceId,
        sourceName: explicitSourceName,
        sourceKind: explicitSourceKind,
        processHint: explicitProcessHint,
        shareAudio,
      });

      // Mount the single shared BroadcastView silently without switching visibleSurface
      // or forcing the main Electron window open/focused.
      setSimultaneousState((prev) => {
        if (prev.publish.mounted) return prev;
        const updated: SimultaneousSessionsState = {
          ...prev,
          publish: {
            ...prev.publish,
            mounted: true,
            streamMode: requestedMode,
            accountUserId: prev.publish.isLive
              ? prev.publish.accountUserId
              : (userRef.current?.id ?? null),
          },
        };
        simultaneousStateRef.current = updated;
        return updated;
      });
    },
    [desktopOverlayMode],
  );

  // Keep Electron Mini Black (F10) HUD synchronized even when BroadcastView is not mounted
  useEffect(() => {
    const bridge = window.blackStreamDesktop;
    if (!bridge?.updateElectronOverlayState) return;
    if (isBroadcastLive || simultaneousState.publish.mounted) return;
    const hotkeyLabel = shortcutMap.floatingPanelToggle.enabled
      ? shortcutMap.floatingPanelToggle.label
      : '';
    bridge.updateElectronOverlayState({
      live: false,
      connecting: false,
      isAuthenticated: Boolean(user),
      userName: user?.name ?? null,
      selectedMode: desktopOverlayMode,
      activeMode: desktopOverlayMode,
      quality: desktopOverlayQuality,
      supportedQualities: ['480p', '720p', '1080p', '1440p', '2160p'],
      fps: desktopOverlayFps,
      supportedFps: [30, 60, 90],
      manualBitrateMbps: desktopOverlayManualBitrateMbps,
      autoBitrateBps: getBitrateForPreset(
        desktopOverlayQuality,
        desktopOverlayFps,
      ),
      minManualBitrateMbps: MIN_MANUAL_BITRATE_MBPS,
      maxManualBitrateMbps: MAX_DESKTOP_MANUAL_BITRATE_MBPS,
      currentBitrateBps: null,
      audioBitrateKbps: desktopOverlayAudioBitrateKbps,
      selectedSourceId: desktopOverlaySelectedSource?.id ?? null,
      selectedSourceName: desktopOverlaySelectedSource?.name ?? null,
      selectedSourceKind: desktopOverlaySelectedSource?.kind ?? null,
      shareAudio: desktopOverlayShareAudio,
      inviteCode: null,
      viewerCount: 0,
      hotkeyLabel,
    });
  }, [
    isBroadcastLive,
    simultaneousState.publish.mounted,
    user?.id,
    user?.name,
    desktopOverlayMode,
    desktopOverlayQuality,
    desktopOverlayFps,
    desktopOverlayManualBitrateMbps,
    desktopOverlayAudioBitrateKbps,
    desktopOverlaySelectedSource,
    desktopOverlayShareAudio,
    shortcutMap.floatingPanelToggle.enabled,
    shortcutMap.floatingPanelToggle.label,
  ]);

  // Handle commands from Windows System Tray & Electron Mini Black (F10) even when BroadcastView is not mounted
  useEffect(() => {
    const bridge = window.blackStreamDesktop;
    const disposeShell = bridge?.onDesktopShellCommand?.((cmd) => {
      if (!cmd || typeof cmd.type !== 'string') return;
      if (cmd.type === 'navigate' && typeof cmd.view === 'string') {
        if (cmd.view === 'settings' && isBroadcastLiveRef.current) {
          setSettingsOpen(true);
          return;
        }
        if (
          cmd.view === 'home' ||
          cmd.view === 'streams' ||
          cmd.view === 'personalization' ||
          cmd.view === 'account' ||
          cmd.view === 'settings' ||
          cmd.view === 'broadcast'
        ) {
          navigateTo({ view: cmd.view });
        }
      } else if (cmd.type === 'start-stream') {
        if (isBroadcastLiveRef.current) return;
        const targetMode: StreamMode = userRef.current
          ? desktopOverlayMode
          : 'guest-private';
        const nextNonce = ++broadcastRequestSeqRef.current;
        setPendingBroadcastRequest({
          mode: targetMode,
          autoStart: true,
          nonce: nextNonce,
        });
        navigateTo({ view: 'broadcast' });
      } else if (cmd.type === 'stop-stream') {
        if (isBroadcastLiveRef.current) {
          broadcastHandlersRef.current.broadcastStopRequest?.();
        }
      }
    });

    const parseSourceCmd = (raw: unknown) => {
      if (!raw || typeof raw !== 'object') return null;
      const obj = raw as {
        sourceId?: unknown;
        id?: unknown;
        sourceName?: unknown;
        name?: unknown;
        sourceKind?: unknown;
        kind?: unknown;
        processHint?: unknown;
      };
      const id =
        typeof obj.sourceId === 'string' && obj.sourceId.trim()
          ? obj.sourceId.trim()
          : typeof obj.id === 'string' && obj.id.trim()
            ? obj.id.trim()
            : '';
      if (!id) return null;
      const name =
        typeof obj.sourceName === 'string' && obj.sourceName.trim()
          ? obj.sourceName.trim()
          : typeof obj.name === 'string' && obj.name.trim()
            ? obj.name.trim()
            : 'Tela principal';
      const kind: 'window' | 'screen' =
        obj.sourceKind === 'window' || obj.kind === 'window'
          ? 'window'
          : 'screen';
      const processHint =
        typeof obj.processHint === 'string' ? obj.processHint : null;
      return { id, name, kind, processHint };
    };

    const disposeOverlay = bridge?.onElectronOverlayCommand?.((cmd) => {
      if (!cmd || typeof cmd.type !== 'string') return;
      if (cmd.type === 'set-broadcast-mode') {
        const nextMode: StreamMode =
          cmd.payload === 'friends' ? 'friends' : 'guest-private';
        desktopOverlayModeTouchedRef.current = true;
        setDesktopOverlayMode(nextMode);
      } else if (cmd.type === 'set-quality') {
        const rawQuality = cmd.payload;
        if (
          rawQuality === '480p' ||
          rawQuality === '720p' ||
          rawQuality === '1080p' ||
          rawQuality === '1440p' ||
          rawQuality === '2160p'
        ) {
          setDesktopOverlayQuality(rawQuality);
          if (getPlatformCapabilities().supportsDesktopPerformanceEngine) {
            const currentProf = loadDesktopPerformanceProfile();
            saveDesktopPerformanceProfile({
              ...currentProf,
              quality: rawQuality,
            });
          }
        }
      } else if (cmd.type === 'set-fps') {
        const rawFps = Number(cmd.payload);
        const sanitizedFps: StreamFps | null =
          rawFps === 30 || rawFps === 60 || rawFps === 90
            ? rawFps
            : rawFps === 120
              ? 90
              : null;
        if (sanitizedFps) {
          setDesktopOverlayFps(sanitizedFps);
          if (getPlatformCapabilities().supportsDesktopPerformanceEngine) {
            const currentProf = loadDesktopPerformanceProfile();
            saveDesktopPerformanceProfile({
              ...currentProf,
              fps: sanitizedFps,
            });
          }
        }
      } else if (cmd.type === 'set-bitrate') {
        const nextManual =
          cmd.payload === null || cmd.payload === undefined
            ? null
            : typeof cmd.payload === 'number' && Number.isFinite(cmd.payload)
              ? Math.min(
                  MAX_DESKTOP_MANUAL_BITRATE_MBPS,
                  Math.max(MIN_MANUAL_BITRATE_MBPS, Math.round(cmd.payload)),
                )
              : null;
        setDesktopOverlayManualBitrateMbps(nextManual);
        if (getPlatformCapabilities().supportsDesktopPerformanceEngine) {
          const currentProf = loadDesktopPerformanceProfile();
          saveDesktopPerformanceProfile({
            ...currentProf,
            bitrateMode: nextManual === null ? 'auto' : 'manual',
            manualBitrateMbps:
              nextManual !== null ? nextManual : currentProf.manualBitrateMbps,
          });
        }
      } else if (cmd.type === 'set-audio-bitrate') {
        const cleanAudio = saveDesktopAudioBitrateKbps(
          sanitizeDesktopAudioBitrateKbps(cmd.payload),
        );
        setDesktopOverlayAudioBitrateKbps(cleanAudio);
      } else if (cmd.type === 'set-share-audio') {
        const nextShare = Boolean(cmd.payload);
        setDesktopOverlayShareAudio(nextShare);
        desktopOverlayShareAudioRef.current = nextShare;
      } else if (cmd.type === 'set-source') {
        const src = parseSourceCmd(cmd.payload);
        if (src) {
          setDesktopOverlaySelectedSource(src);
          desktopOverlaySelectedSourceRef.current = src;
        }
      } else if (cmd.type === 'start-stream') {
        triggerSilentDesktopBroadcastStart(cmd.payload);
      } else if (cmd.type === 'open-settings') {
        if (isBroadcastLiveRef.current) {
          setSettingsOpen(true);
        } else {
          navigateTo({ view: 'settings' });
        }
      } else if (cmd.type === 'open-account') {
        navigateTo({ view: 'account' });
      }
    });

    return () => {
      disposeShell?.();
      disposeOverlay?.();
    };
  }, [desktopOverlayMode, navigateTo, triggerSilentDesktopBroadcastStart]);

  // Desktop-only: independent Mini Tela (F9) window state & command channel
  useEffect(() => {
    if (!getPlatformCapabilities().supportsMiniBlack) return undefined;
    const bridge = window.blackStreamDesktop;
    const disposeWindowState = bridge?.onElectronMiniBlackWindowState?.(
      (winState) => {
        if (!winState) return;
        if (
          winState.windowMode === 'compact' ||
          winState.windowMode === 'expanded' ||
          winState.windowMode === 'fullscreen'
        ) {
          setDesktopMiniBlackWindowMode(winState.windowMode);
        }
        if (
          winState.bounds &&
          winState.bounds.width > 0 &&
          winState.bounds.height > 0
        ) {
          const nextScale =
            typeof winState.scaleFactor === 'number' &&
            Number.isFinite(winState.scaleFactor) &&
            winState.scaleFactor > 0
              ? winState.scaleFactor
              : 1;
          setDesktopMiniBlackViewport((prev) => {
            if (
              prev &&
              prev.width === winState.bounds!.width &&
              prev.height === winState.bounds!.height &&
              prev.scaleFactor === nextScale
            ) {
              return prev;
            }
            return {
              width: winState.bounds!.width,
              height: winState.bounds!.height,
              scaleFactor: nextScale,
            };
          });
        }
        if (winState.visible === false && desktopMiniBlackOpenRef.current) {
          desktopMiniBlackOpenRef.current = false;
          setDesktopMiniBlackOpen(false);
        }
      },
    );

    const disposeCommands = bridge?.onElectronMiniBlackCommand?.((cmd) => {
      if (!cmd || typeof cmd.type !== 'string') return;
      if (cmd.type === 'close') {
        desktopMiniBlackOpenRef.current = false;
        setDesktopMiniBlackOpen(false);
        setDesktopMiniBlackNotice(null);
      } else if (cmd.type === 'return-focus' || cmd.type === 'open-main-app') {
        handleReturnFromDesktopMiniBlack();
      } else if (cmd.type === 'open-account') {
        navigateTo({ view: 'account' });
      } else if (cmd.type === 'open-settings') {
        if (isBroadcastLiveRef.current) {
          setSettingsOpen(true);
        } else {
          navigateTo({ view: 'settings' });
        }
      } else if (cmd.type === 'set-tab') {
        const nextTab: MiniBlackActiveTab =
          cmd.payload === 'broadcast'
            ? 'broadcast'
            : cmd.payload === 'watch'
              ? 'watch'
              : 'player';
        setDesktopMiniBlackTab(nextTab);
        if (nextTab === 'watch') {
          refreshMiniBlackFriendsSnapshot();
        }
      } else if (cmd.type === 'refresh-directory') {
        refreshMiniBlackFriendsSnapshot();
      } else if (cmd.type === 'broadcast-set-mode') {
        const nextMode: StreamMode =
          cmd.payload === 'friends' ? 'friends' : 'guest-private';
        desktopOverlayModeTouchedRef.current = true;
        setDesktopOverlayMode(nextMode);
      } else if (cmd.type === 'broadcast-set-quality') {
        const rawQuality = cmd.payload;
        if (
          rawQuality === '480p' ||
          rawQuality === '720p' ||
          rawQuality === '1080p' ||
          rawQuality === '1440p' ||
          rawQuality === '2160p'
        ) {
          setDesktopOverlayQuality(rawQuality);
          if (getPlatformCapabilities().supportsDesktopPerformanceEngine) {
            const currentProf = loadDesktopPerformanceProfile();
            saveDesktopPerformanceProfile({
              ...currentProf,
              quality: rawQuality,
            });
          }
        }
      } else if (cmd.type === 'broadcast-set-fps') {
        const rawFps = Number(cmd.payload);
        const sanitizedFps: StreamFps | null =
          rawFps === 30 || rawFps === 60 || rawFps === 90
            ? rawFps
            : rawFps === 120
              ? 90
              : null;
        if (sanitizedFps) {
          setDesktopOverlayFps(sanitizedFps);
          if (getPlatformCapabilities().supportsDesktopPerformanceEngine) {
            const currentProf = loadDesktopPerformanceProfile();
            saveDesktopPerformanceProfile({
              ...currentProf,
              fps: sanitizedFps,
            });
          }
        }
      } else if (cmd.type === 'broadcast-set-bitrate') {
        const nextManual =
          cmd.payload === null || cmd.payload === undefined
            ? null
            : typeof cmd.payload === 'number' && Number.isFinite(cmd.payload)
              ? Math.min(
                  MAX_DESKTOP_MANUAL_BITRATE_MBPS,
                  Math.max(MIN_MANUAL_BITRATE_MBPS, Math.round(cmd.payload)),
                )
              : null;
        setDesktopOverlayManualBitrateMbps(nextManual);
        if (getPlatformCapabilities().supportsDesktopPerformanceEngine) {
          const currentProf = loadDesktopPerformanceProfile();
          saveDesktopPerformanceProfile({
            ...currentProf,
            bitrateMode: nextManual === null ? 'auto' : 'manual',
            manualBitrateMbps:
              nextManual !== null ? nextManual : currentProf.manualBitrateMbps,
          });
        }
      } else if (cmd.type === 'broadcast-set-audio-bitrate') {
        const cleanAudio = saveDesktopAudioBitrateKbps(
          sanitizeDesktopAudioBitrateKbps(cmd.payload),
        );
        setDesktopOverlayAudioBitrateKbps(cleanAudio);
      } else if (cmd.type === 'broadcast-set-share-audio') {
        const nextShare = Boolean(cmd.payload);
        setDesktopOverlayShareAudio(nextShare);
        desktopOverlayShareAudioRef.current = nextShare;
      } else if (cmd.type === 'broadcast-set-source') {
        if (cmd.payload && typeof cmd.payload === 'object') {
          const obj = cmd.payload as {
            sourceId?: unknown;
            id?: unknown;
            sourceName?: unknown;
            name?: unknown;
            sourceKind?: unknown;
            kind?: unknown;
            processHint?: unknown;
          };
          const id =
            typeof obj.sourceId === 'string' && obj.sourceId.trim()
              ? obj.sourceId.trim()
              : typeof obj.id === 'string' && obj.id.trim()
                ? obj.id.trim()
                : '';
          if (id) {
            const nextSrc = {
              id,
              name:
                typeof obj.sourceName === 'string' && obj.sourceName.trim()
                  ? obj.sourceName.trim()
                  : typeof obj.name === 'string' && obj.name.trim()
                    ? obj.name.trim()
                    : 'Tela principal',
              kind: (obj.sourceKind === 'window' || obj.kind === 'window'
                ? 'window'
                : 'screen') as 'window' | 'screen',
              processHint:
                typeof obj.processHint === 'string' ? obj.processHint : null,
            };
            setDesktopOverlaySelectedSource(nextSrc);
            desktopOverlaySelectedSourceRef.current = nextSrc;
          }
        }
      } else if (cmd.type === 'broadcast-start') {
        triggerSilentDesktopBroadcastStart(cmd.payload);
      } else if (cmd.type === 'watch-stream') {
        const payload =
          cmd.payload && typeof cmd.payload === 'object'
            ? (cmd.payload as { roomName?: unknown; streamMode?: unknown })
            : {};
        const targetRoom =
          typeof payload.roomName === 'string' ? payload.roomName.trim() : '';
        if (!targetRoom) return;
        const targetMode: StreamMode =
          payload.streamMode === 'guest-private' ? 'guest-private' : 'friends';
        const nextSessionId = `watch-${++watchSessionSeqRef.current}`;
        const opened = openWatchSession(simultaneousStateRef.current, {
          roomName: targetRoom,
          streamMode: targetMode,
          accountUserId: userRef.current?.id ?? null,
          sessionId: nextSessionId,
          preserveVisibleSurface: true,
        });
        if (opened.blockedReason === 'self-broadcast') {
          setDesktopMiniBlackNotice(
            'Você já está transmitindo esta sala — escolha a transmissão de um amigo.',
          );
          return;
        }
        simultaneousStateRef.current = opened.state;
        setSimultaneousState(opened.state);
        setDesktopMiniBlackNotice(null);
        setDesktopMiniBlackTab('player');
      } else if (cmd.type === 'stop-watching') {
        setWatchMiniBlackSnapshot(null);
        setDesktopMiniBlackNotice(null);
        setDesktopMiniBlackTab('watch');
        setSimultaneousState((prev) => {
          const updated = closeWatchSession(prev);
          simultaneousStateRef.current = updated;
          return updated;
        });
      }
    });

    return () => {
      disposeWindowState?.();
      disposeCommands?.();
    };
  }, [
    handleReturnFromDesktopMiniBlack,
    navigateTo,
    refreshMiniBlackFriendsSnapshot,
    triggerSilentDesktopBroadcastStart,
  ]);

  // Desktop-only: keep independent Mini Tela (F9) window synced with friends directory,
  // active watch playback state, simultaneous shared broadcast state, and custom shortcuts.
  useEffect(() => {
    if (!getPlatformCapabilities().supportsMiniBlack) return;
    const bridge = window.blackStreamDesktop;
    if (!bridge?.toggleElectronMiniBlack) return;

    if (!desktopMiniBlackOpen) {
      if (miniBlackEverOpenedRef.current) {
        bridge.toggleElectronMiniBlack({ active: false });
      }
      return;
    }

    miniBlackEverOpenedRef.current = true;
    const watchSession = simultaneousState.watch;
    const snapshotMatchesWatch =
      watchSession &&
      watchMiniBlackSnapshot &&
      watchMiniBlackSnapshot.roomName === watchSession.roomName
        ? watchMiniBlackSnapshot
        : null;

    const effectiveBroadcastSnapshot: ElectronOverlaySyncState =
      simultaneousState.publish.mounted && broadcastOverlaySnapshot
        ? broadcastOverlaySnapshot
        : {
            live: simultaneousState.publish.isLive,
            connecting: false,
            title: simultaneousState.publish.title ?? undefined,
            isAuthenticated: Boolean(user),
            userName: user?.name ?? null,
            selectedMode: desktopOverlayMode,
            activeMode: desktopOverlayMode,
            quality: desktopOverlayQuality,
            supportedQualities: ['480p', '720p', '1080p', '1440p', '2160p'],
            fps: desktopOverlayFps,
            supportedFps: [30, 60, 90],
            manualBitrateMbps: desktopOverlayManualBitrateMbps,
            autoBitrateBps: getBitrateForPreset(
              desktopOverlayQuality,
              desktopOverlayFps,
            ),
            minManualBitrateMbps: MIN_MANUAL_BITRATE_MBPS,
            maxManualBitrateMbps: MAX_DESKTOP_MANUAL_BITRATE_MBPS,
            currentBitrateBps: null,
            audioBitrateKbps: desktopOverlayAudioBitrateKbps,
            selectedSourceId: desktopOverlaySelectedSource?.id ?? null,
            selectedSourceName: desktopOverlaySelectedSource?.name ?? null,
            selectedSourceKind: desktopOverlaySelectedSource?.kind ?? null,
            shareAudio: desktopOverlayShareAudio,
            inviteCode: null,
            viewerCount: 0,
            hotkeyLabel: shortcutMap.floatingPanelToggle.enabled
              ? shortcutMap.floatingPanelToggle.label
              : '',
          };

    // Honor explicit user tab selection ('player' | 'watch' | 'broadcast') so clicking
    // Player without an active stream never flickers and snaps back to Assistir.
    const resolvedMiniTab: MiniBlackActiveTab = desktopMiniBlackTab;

    bridge.toggleElectronMiniBlack({
      active: true,
      windowMode: desktopMiniBlackWindowMode,
      activeTab: resolvedMiniTab,
      hasWatchSession: Boolean(watchSession),
      roomName: watchSession?.roomName ?? null,
      title: snapshotMatchesWatch?.title ?? watchSession?.title ?? 'Mini Tela',
      hostName:
        snapshotMatchesWatch?.hostName ?? watchSession?.hostName ?? null,
      hotkeyLabel: shortcutMap.miniBlackToggle.enabled
        ? shortcutMap.miniBlackToggle.label
        : '',
      miniBlackToggleRegisteredGlobally:
        desktopRegistrationStatuses.miniBlackToggle?.ok === true,
      shortcutBindings: {
        miniBlackToggle: shortcutMap.miniBlackToggle,
        playerPlayPause: shortcutMap.playerPlayPause,
        playerMuteToggle: shortcutMap.playerMuteToggle,
        playerFullscreen: shortcutMap.playerFullscreenToggle,
      },
      muted: snapshotMatchesWatch?.muted ?? preferences.viewerStartMuted,
      volume: snapshotMatchesWatch?.volume ?? 1,
      localPaused: snapshotMatchesWatch?.localPaused ?? false,
      canPlaybackAudio: snapshotMatchesWatch?.canPlaybackAudio ?? true,
      hasAudioTrack: snapshotMatchesWatch?.hasAudioTrack ?? false,
      selectedQuality: snapshotMatchesWatch?.selectedQuality ?? 'auto',
      availableQualities: snapshotMatchesWatch?.availableQualities ?? [
        { value: 'auto', label: 'Automático' },
      ],
      resolutionText: snapshotMatchesWatch?.resolutionText ?? '--',
      fpsText: snapshotMatchesWatch?.fpsText ?? '--',
      connectionState:
        snapshotMatchesWatch?.connectionState ??
        (watchSession ? 'connecting' : 'disconnected'),
      connectionLabel:
        snapshotMatchesWatch?.connectionLabel ??
        (watchSession ? 'Conectando...' : 'Nenhuma transmissão ativa'),
      isReconnecting: snapshotMatchesWatch?.isReconnecting ?? false,
      endedReason: snapshotMatchesWatch?.endedReason ?? null,
      isOwnBroadcastLive: simultaneousState.publish.isLive,
      ownBroadcastTitle: simultaneousState.publish.title,
      broadcast: effectiveBroadcastSnapshot,
      isAuthenticated: Boolean(user),
      streamsLoading: loading,
      friends: miniBlackDirectory.friends,
      extraLiveStreams: miniBlackDirectory.extraLiveStreams,
      liveStreamsCount: miniBlackLiveCount,
      statusNotice: desktopMiniBlackNotice,
    });
  }, [
    desktopMiniBlackOpen,
    desktopMiniBlackWindowMode,
    desktopMiniBlackTab,
    desktopMiniBlackNotice,
    simultaneousState.watch,
    simultaneousState.publish.mounted,
    simultaneousState.publish.isLive,
    simultaneousState.publish.title,
    watchMiniBlackSnapshot,
    broadcastOverlaySnapshot,
    desktopOverlayMode,
    desktopOverlayQuality,
    desktopOverlayFps,
    desktopOverlayManualBitrateMbps,
    desktopOverlayAudioBitrateKbps,
    desktopOverlaySelectedSource,
    desktopOverlayShareAudio,
    shortcutMap.miniBlackToggle,
    shortcutMap.floatingPanelToggle,
    shortcutMap.playerPlayPause,
    shortcutMap.playerMuteToggle,
    shortcutMap.playerFullscreenToggle,
    desktopRegistrationStatuses.miniBlackToggle?.ok,
    preferences.viewerStartMuted,
    user,
    loading,
    miniBlackDirectory.friends,
    miniBlackDirectory.extraLiveStreams,
    miniBlackLiveCount,
  ]);

  function clearPendingAccountSyncState(previousUserId?: string | null) {
    syncSeqRef.current += 1;
    if (pendingSyncTimerRef.current !== null) {
      window.clearTimeout(pendingSyncTimerRef.current);
      pendingSyncTimerRef.current = null;
    }
    if (pendingSyncResolveRef.current) {
      pendingSyncResolveRef.current(false);
      pendingSyncResolveRef.current = null;
    }
    pendingPrefsPayloadRef.current = null;
    if (previousUserId) {
      savePendingPrefsSessionBackup(previousUserId, null);
    }
  }

  function teardownSessionsForAccountChange(
    previousUserId: string | null,
    nextUserId: string | null,
  ) {
    const transitioned = transitionAccountSessions(
      simultaneousStateRef.current,
      previousUserId,
      nextUserId,
    );
    if (transitioned.terminatedPublish) {
      isBroadcastLiveRef.current = false;
      setIsBroadcastLive(false);
      window.blackStreamDesktop?.setDesktopLiveState?.(false);
    }
    if (transitioned.terminatedPublish || transitioned.terminatedWatch) {
      simultaneousStateRef.current = transitioned.state;
      setSimultaneousState(transitioned.state);
    }
  }

  function resetTransientAccountStateForSwitch(
    previousUserId?: string | null,
    nextUserId?: string | null,
  ) {
    if (previousUserId) {
      teardownSessionsForAccountChange(previousUserId, nextUserId ?? null);
    }
    clearSignedUrlCache();
    setIsVerifiedAdmin(false);
    setNotifications([]);
    setUnreadNotificationsCount(0);
    setFriendsForNotifications([]);
    setPresenceUpdates({});
    setAccountSectionRequest(null);
  }

  async function handleRegister(params: {
    name: string;
    email: string;
    password: string;
    keepSignedIn: boolean;
    importLocalPreferences: boolean;
  }) {
    setOauthAuthError(null);
    const prevUserId = userRef.current?.id;
    const guestPrefs = loadGuestPreferences();
    const created = await registerAccount({
      name: params.name,
      email: params.email,
      password: params.password,
      keepSignedIn: params.keepSignedIn,
      importPreferences: params.importLocalPreferences ? guestPrefs : undefined,
    });
    clearPendingAccountSyncState(prevUserId);
    if (prevUserId && prevUserId !== created.id) {
      resetTransientAccountStateForSwitch(prevUserId, created.id);
    }
    const nextPrefs = migrateUserPreferences(
      created.preferences,
      DEFAULT_USER_PREFERENCES,
    );
    saveAccountThemeCache(created.id, nextPrefs, params.keepSignedIn);
    setOauthAuthError(null);
    setAccountSectionRequest(null);
    setUser(created);
    preferencesRef.current = nextPrefs;
    setPreferences(nextPrefs);
    applyAccountPlayerSettings(created);
    setSyncStatus('saved');
    setSyncError(null);
  }

  async function handleLogin(params: {
    email: string;
    password: string;
    keepSignedIn: boolean;
    importLocalPreferences: boolean;
  }) {
    setOauthAuthError(null);
    const prevUserId = userRef.current?.id;
    const guestPrefs = loadGuestPreferences();
    const logged = await loginAccount({
      email: params.email,
      password: params.password,
      keepSignedIn: params.keepSignedIn,
      importPreferences: params.importLocalPreferences ? guestPrefs : undefined,
    });
    clearPendingAccountSyncState(prevUserId);
    if (prevUserId && prevUserId !== logged.id) {
      resetTransientAccountStateForSwitch(prevUserId, logged.id);
    }
    const nextPrefs = migrateUserPreferences(
      logged.preferences,
      DEFAULT_USER_PREFERENCES,
    );
    saveAccountThemeCache(logged.id, nextPrefs, params.keepSignedIn);
    setOauthAuthError(null);
    setAccountSectionRequest(null);
    setUser(logged);
    preferencesRef.current = nextPrefs;
    setPreferences(nextPrefs);
    applyAccountPlayerSettings(logged);
    setSyncStatus('saved');
    setSyncError(null);
  }

  async function handleGoogleAuth(params: {
    keepSignedIn: boolean;
    importLocalPreferences: boolean;
  }) {
    setOauthAuthError(null);
    const prevUserId = userRef.current?.id;
    const guestPrefs = loadGuestPreferences();
    const result = await loginWithGoogle({
      keepSignedIn: params.keepSignedIn,
      importPreferences: params.importLocalPreferences ? guestPrefs : undefined,
    });
    if (result.mode === 'popup') {
      clearPendingAccountSyncState(prevUserId);
      if (prevUserId && prevUserId !== result.user.id) {
        resetTransientAccountStateForSwitch(prevUserId, result.user.id);
      }
      const nextPrefs = migrateUserPreferences(
        result.user.preferences,
        DEFAULT_USER_PREFERENCES,
      );
      saveAccountThemeCache(result.user.id, nextPrefs, params.keepSignedIn);
      setAccountSectionRequest(null);
      setUser(result.user);
      preferencesRef.current = nextPrefs;
      setPreferences(nextPrefs);
      applyAccountPlayerSettings(result.user);
      setSyncStatus('saved');
      setSyncError(null);
      showToast('Conectado com Google.');
    }
  }

  async function handleLogout() {
    explicitLogoutInFlightRef.current = true;
    try {
      const prevUserId = userRef.current?.id ?? null;
      // Tear down active broadcast & watch sessions BEFORE revoking backend auth session
      // so /end and /leave cleanups execute cleanly for the outgoing account.
      if (prevUserId) {
        teardownSessionsForAccountChange(prevUserId, null);
      }
      setIsVerifiedAdmin(false);
      try {
        await logoutAccount();
      } catch (err) {
        console.error('[BLACK STREAM] Erro ao encerrar sessão no servidor:', err);
      }
      clearPendingAccountSyncState(prevUserId ?? undefined);
      clearAccountThemeCache();
      clearSignedUrlCache();
      setUser(null);
      setNotifications([]);
      setUnreadNotificationsCount(0);
      setFriendsForNotifications([]);
      setPresenceUpdates({});
      setAccountSectionRequest(null);
      setActiveShellTab('home');
      setRoute({ view: 'home' });
      const guestPrefs = loadGuestPreferences();
      preferencesRef.current = guestPrefs;
      setPreferences(guestPrefs);
      setSyncStatus('idle');
      setSyncError(null);
    } finally {
      explicitLogoutInFlightRef.current = false;
    }
  }

  function handleUserUpdated(updated: PublicUser) {
    setUser(updated);
    if (updated.notificationSettings) {
      setNotificationSettings(updated.notificationSettings);
    }
  }

  const handleChangePresenceStatus = useCallback(
    async (status: PresenceStatus) => {
      const current = userRef.current;
      if (!current) return;
      const seq = ++presenceSeqRef.current;
      const previousStatus = current.presenceStatus;
      const previousEffective = current.effectivePresence;

      const optimisticEffective =
        status === 'invisible' || !current.privacy.showActivityStatus
          ? 'offline'
          : status;

      // Instant 0ms optimistic update for responsive UX
      setUser((prev) =>
        prev
          ? {
              ...prev,
              presenceStatus: status,
              effectivePresence: optimisticEffective,
            }
          : prev,
      );

      try {
        const result = await updatePresenceStatus(status);
        if (seq !== presenceSeqRef.current) return;
        setUser((prev) => {
          if (!prev) return prev;
          if (result.user) return result.user;
          return {
            ...prev,
            presenceStatus: result.presenceStatus,
            effectivePresence: result.effectivePresence,
          };
        });
      } catch (err) {
        if (seq !== presenceSeqRef.current) return;
        // Roll back on failure
        setUser((prev) =>
          prev
            ? {
                ...prev,
                presenceStatus: previousStatus,
                effectivePresence: previousEffective,
              }
            : prev,
        );
        showToast(
          err instanceof Error
            ? err.message
            : 'Não foi possível alterar seu status.',
        );
      }
    },
    [showToast],
  );

  const handleUpdateNotificationSettings = useCallback(
    async (patch: Partial<NotificationSettings>) => {
      try {
        const updated = await updateNotificationSettings(patch);
        setNotificationSettings(updated);
        setUser((prev) =>
          prev ? { ...prev, notificationSettings: updated } : prev,
        );
        if (patch.autoCleanInterval !== undefined) {
          await refreshNotificationsState();
        }
      } catch (err) {
        showToast(
          err instanceof Error
            ? err.message
            : 'Erro ao atualizar preferências de notificação.',
        );
      }
    },
    [refreshNotificationsState, showToast],
  );

  const handleMarkNotificationRead = useCallback(async (id: string) => {
    setNotifications((prev) => {
      const next = prev.map((n) => (n.id === id ? { ...n, read: true } : n));
      setUnreadNotificationsCount(next.filter((n) => !n.read).length);
      return next;
    });
    try {
      const res = await markNotificationRead(id);
      setNotifications(res.notifications);
      setUnreadNotificationsCount(res.unreadCount);
    } catch {
      // ignore
    }
  }, []);

  const handleMarkAllNotificationsRead = useCallback(async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    setUnreadNotificationsCount(0);
    try {
      const res = await markAllNotificationsRead();
      setNotifications(res.notifications);
      setUnreadNotificationsCount(res.unreadCount);
    } catch {
      // ignore
    }
  }, []);

  const handleClearNotifications = useCallback(async () => {
    setNotifications([]);
    setUnreadNotificationsCount(0);
    try {
      const res = await clearNotifications();
      setNotifications(res.notifications);
      setUnreadNotificationsCount(res.unreadCount);
    } catch {
      // ignore
    }
  }, []);

  const handleOpenFeedback = useCallback(() => setFeedbackOpen(true), []);
  const handleOpenNotifications = useCallback(() => setNotificationsOpen(true), []);
  const handleOpenPixSupport = useCallback(() => setPixSupportOpen(true), []);
  const handleOpenAnnouncements = useCallback(() => {
    setSelectedAnnouncementId((prev) => prev ?? announcements[0]?.id ?? null);
    setAnnouncementsOpen(true);
  }, [announcements]);

  const handleToggleSidebar = useCallback(
    () => setSidebarCollapsed((prev) => !prev),
    [],
  );
  const handleSelectTab = useCallback(
    (tab: SidebarTab) => navigateTo({ view: tab }),
    [navigateTo],
  );
  const handleOpenBroadcast = useCallback(
    () => {
      setPendingBroadcastRequest(null);
      navigateTo({ view: 'broadcast' });
    },
    [navigateTo],
  );
  const handleOpenAccount = useCallback(
    () => navigateTo({ view: 'account' }),
    [navigateTo],
  );
  const handleOpenStreams = useCallback(
    () => navigateTo({ view: 'streams' }),
    [navigateTo],
  );
  const handleOpenPersonalization = useCallback(
    () => navigateTo({ view: 'personalization' }),
    [navigateTo],
  );
  const handleOpenSettingsTab = useCallback(
    () => navigateTo({ view: 'settings' }),
    [navigateTo],
  );
  const handleWatchStream = useCallback(
    (
      roomName: string,
      prejoined?: JoinStreamResponse,
      streamMode?: StreamMode,
    ) => navigateTo({ view: 'watch', roomName, prejoined, streamMode }),
    [navigateTo],
  );
  const handlePresenceStatusChange = useCallback(
    (status: PresenceStatus) => {
      void handleChangePresenceStatus(status);
    },
    [handleChangePresenceStatus],
  );
  const handlePublishMetaChange = useCallback(
    (info: {
      isLive: boolean;
      roomName: string | null;
      title: string | null;
      streamMode: StreamMode;
    }) => {
      setSimultaneousState((prev) => {
        const updated = updatePublishSessionMeta(prev, {
          ...info,
          accountUserId: userRef.current?.id ?? prev.publish.accountUserId,
        });
        simultaneousStateRef.current = updated;
        return updated;
      });
    },
    [],
  );
  const handleWatchMetaChange = useCallback(
    (info: {
      roomName: string;
      title: string | null;
      hostName: string | null;
      streamMode: StreamMode;
    }) => {
      setSimultaneousState((prev) => {
        const updated = updateWatchSessionMeta(prev, info);
        simultaneousStateRef.current = updated;
        return updated;
      });
    },
    [],
  );
  const handleClosePublishSessionOnly = useCallback(() => {
    if (
      isBroadcastLiveRef.current ||
      simultaneousStateRef.current.publish.isLive
    ) {
      navigateTo({ view: activeShellTab });
      return;
    }
    isBroadcastLiveRef.current = false;
    setIsBroadcastLive(false);
    setBroadcastOverlaySnapshot(null);
    window.blackStreamDesktop?.setDesktopLiveState?.(false);
    setSimultaneousState((prev) => {
      const updated = leavePublishWorkspace(prev, false);
      simultaneousStateRef.current = updated;
      return updated;
    });
    if (!simultaneousStateRef.current.watch) {
      setRoute({ view: activeShellTab });
    }
  }, [activeShellTab, navigateTo]);
  const handleCloseWatchSessionOnly = useCallback(() => {
    setSimultaneousState((prev) => {
      const updated = closeWatchSession(prev);
      simultaneousStateRef.current = updated;
      return updated;
    });
    if (
      !simultaneousStateRef.current.publish.mounted &&
      !simultaneousStateRef.current.publish.isLive
    ) {
      setActiveShellTab('streams');
      setRoute({ view: 'streams' });
    }
  }, []);
  const handleSetSimultaneousLayout = useCallback(
    (layout: SimultaneousLayoutMode) => {
      setSimultaneousState((prev) => {
        const updated = setSimultaneousLayoutMode(prev, layout);
        simultaneousStateRef.current = updated;
        return updated;
      });
    },
    [],
  );
  const handleBackToHome = useCallback(
    () => navigateTo({ view: 'home' }),
    [navigateTo],
  );
  const handleOpenSettingsModal = useCallback(() => setSettingsOpen(true), []);
  const handleCloseSettingsModal = useCallback(() => setSettingsOpen(false), []);
  const handleCloseNotifications = useCallback(
    () => setNotificationsOpen(false),
    [],
  );
  const handleCloseFeedback = useCallback(() => setFeedbackOpen(false), []);
  const handleClosePixSupport = useCallback(() => setPixSupportOpen(false), []);
  const handleCloseAnnouncements = useCallback(
    () => setAnnouncementsOpen(false),
    [],
  );

  const handleNavigateFromNotification = useCallback(
    (notification: UserNotification) => {
      setNotificationsOpen(false);
      const resolvedAction =
        notification.actionType ??
        (notification.type === 'friend_request' ||
          notification.type === 'friend_accepted'
          ? 'friends'
          : notification.type === 'official_announcement' ||
              notification.type === 'app_update'
            ? 'announcement'
            : 'profile');

      if (resolvedAction === 'announcement') {
        setSelectedAnnouncementId(notification.actionTargetId ?? null);
        setAnnouncementsOpen(true);
        return;
      }

      if (!userRef.current) {
        showToast('Entre na sua conta para acessar suas notificações.');
        navigateTo({ view: 'account' });
        return;
      }

      const nextNonce = ++navSeqRef.current;
      if (resolvedAction === 'friends') {
        setAccountSectionRequest({
          section: 'friends',
          nonce: nextNonce,
        });
        navigateTo({ view: 'account' });
        return;
      }
      setAccountSectionRequest({
        section: 'profile',
        nonce: nextNonce,
      });
      navigateTo({ view: 'account' });
    },
    [navigateTo, showToast],
  );

  async function handleImportLocalPreferences() {
    if (!user) return;
    const guestPrefs = loadGuestPreferences();
    const saved = await saveAccountPreferences({
      ...guestPrefs,
      updatedAt: Date.now(),
    });
    const normalized = migrateUserPreferences(saved, DEFAULT_USER_PREFERENCES);
    saveAccountThemeCache(user.id, normalized, isSupabaseKeepSignedIn());
    preferencesRef.current = normalized;
    setPreferences(normalized);
    setUser((prev) => (prev ? { ...prev, preferences: normalized } : prev));
    setSyncStatus('saved');
    setSyncError(null);
  }

  const customBgActive =
    preferences.backgroundPreset === 'image' &&
    Boolean(preferences.backgroundImageDataUrl);
  const hasVisualPersonalization = hasActiveVisualPersonalization(preferences);

  const panelsStyleId = resolveEffectiveElementStyle(
    preferences.visualTheme,
    'panels',
  );
  const sidebarStyleId = resolveEffectiveElementStyle(
    preferences.visualTheme,
    'sidebar',
  );

  const isBlackSmokeActive =
    panelsStyleId === 'black-smoke' || sidebarStyleId === 'black-smoke';

  const activeAnimeTheme: AnimeThemeId | null = isAnimeThemeId(panelsStyleId)
    ? panelsStyleId
    : isAnimeThemeId(sidebarStyleId)
      ? sidebarStyleId
      : null;

  const blackSmokeBackdropActive = !customBgActive && isBlackSmokeActive;
  const animeBackdropTheme =
    !customBgActive && !blackSmokeBackdropActive ? activeAnimeTheme : null;

  const backgroundBackdropLayer =
    customBgActive && preferences.backgroundImageDataUrl ? (
      <BackgroundBackdrop
        imageRef={preferences.backgroundImageDataUrl}
        overlayOpacity={preferences.backgroundOverlayOpacity}
      />
    ) : blackSmokeBackdropActive ? (
      <BlackSmokeBackdrop />
    ) : animeBackdropTheme ? (
      <AnimeMainBackdrop
        theme={animeBackdropTheme}
        sidebarOffset={isShellTab && !sidebarCollapsed}
      />
    ) : null;

  const toastBanner = shortcutToast ? (
    <div className="fixed bottom-4 left-4 z-50 rounded-xl border border-white/[0.14] bg-[#120A0D]/95 px-3.5 py-2 text-xs font-medium text-white shadow-xl backdrop-blur-md">
      {shortcutToast}
    </div>
  ) : null;

  if (awaitingInitialAccountTheme) {
    return (
      <div
        className="min-h-screen bg-[var(--bs-bg)] text-[#F7F7F8]"
        aria-busy="true"
      />
    );
  }

  const activeTab: SidebarTab = activeShellTab;
  const hasPublishMounted = simultaneousState.publish.mounted;
  const hasWatchActive = Boolean(simultaneousState.watch);
  const hasBothSimultaneous = hasPublishMounted && hasWatchActive;
  const visibleSurface = simultaneousState.visibleSurface;
  const layoutMode = simultaneousState.layoutMode;

  const isSplitViewVisible =
    visibleSurface === 'simultaneous' &&
    hasBothSimultaneous &&
    layoutMode === 'split';
  const showBroadcastPane =
    hasPublishMounted &&
    (visibleSurface === 'broadcast' ||
      (visibleSurface === 'simultaneous' &&
        (layoutMode === 'split' || layoutMode === 'focus-broadcast')));
  const showWatchPane =
    hasWatchActive &&
    (visibleSurface === 'watch' ||
      (visibleSurface === 'simultaneous' &&
        (layoutMode === 'split' || layoutMode === 'focus-watch')));
  const showShellSurfaceNow = visibleSurface === 'shell';
  const keepWatchOffscreenForMiniBlack =
    getPlatformCapabilities().supportsMiniBlack &&
    desktopMiniBlackOpen &&
    hasWatchActive &&
    !showWatchPane;

  return (
    <div
      className={`relative min-h-screen bg-[var(--bs-bg)] text-[#F7F7F8] flex flex-col ${
        preferences.uiDensity === 'compact' ? 'text-[14px]' : ''
      }`}
    >
      {backgroundBackdropLayer}

      {/* Minimal Simultaneous Session Bar when both Publish and Watch sessions are active */}
      {!showShellSurfaceNow && hasBothSimultaneous && (
        <div
          aria-label="Controle de sessões simultâneas"
          className="relative z-30 border-b border-white/[0.1] bg-[#0B080A]/95 backdrop-blur-md px-3 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2.5"
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-[#DC2626]/45 bg-[#260B11] px-2.5 py-1 text-xs font-semibold text-white">
              <Radio className="w-3.5 h-3.5 text-[#EF4444]" />
              <span className="truncate max-w-[160px] sm:max-w-[220px]">
                {simultaneousState.publish.isLive
                  ? `Transmitindo: ${simultaneousState.publish.title || 'Ao vivo'}`
                  : 'Preparando transmissão'}
              </span>
            </span>
            {simultaneousState.publish.isLive && (
              <button
                type="button"
                onClick={() =>
                  broadcastHandlersRef.current.broadcastStopRequest?.()
                }
                title="Encerrar somente sua transmissão — a visualização ativa continua aberta"
                className="min-h-[30px] px-2.5 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-[11px] font-semibold text-white inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Square className="w-3 h-3 fill-current" />
                Encerrar minha live
              </button>
            )}

            <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.14] bg-[#141013] px-2.5 py-1 text-xs font-medium text-[#E4E4E7]">
              <Tv className="w-3.5 h-3.5 text-[#EF4444]" />
              <span className="truncate max-w-[160px] sm:max-w-[220px]">
                Assistindo:{' '}
                {simultaneousState.watch?.hostName ||
                  simultaneousState.watch?.title ||
                  'Live'}
              </span>
            </span>
            <button
              type="button"
              onClick={handleCloseWatchSessionOnly}
              title="Fechar somente a visualização — sua transmissão continua ao vivo"
              className="min-h-[30px] px-2.5 rounded-lg border border-white/[0.14] bg-white/[0.05] hover:bg-white/[0.12] text-[11px] font-medium text-white inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <X className="w-3 h-3" />
              Fechar visualização
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleSetSimultaneousLayout('split')}
              className={`min-h-[30px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                layoutMode === 'split'
                  ? 'border-[#DC2626] bg-[#260B11] text-white'
                  : 'border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.09] text-[#D4D4D8]'
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              Lado a lado
            </button>
            <button
              type="button"
              onClick={() => handleSetSimultaneousLayout('focus-broadcast')}
              className={`min-h-[30px] px-2.5 rounded-lg border text-xs font-medium cursor-pointer ${
                layoutMode === 'focus-broadcast'
                  ? 'border-[#DC2626] bg-[#260B11] text-white'
                  : 'border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.09] text-[#D4D4D8]'
              }`}
            >
              Minha live
            </button>
            <button
              type="button"
              onClick={() => handleSetSimultaneousLayout('focus-watch')}
              className={`min-h-[30px] px-2.5 rounded-lg border text-xs font-medium cursor-pointer ${
                layoutMode === 'focus-watch'
                  ? 'border-[#DC2626] bg-[#260B11] text-white'
                  : 'border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.09] text-[#D4D4D8]'
              }`}
            >
              Live do amigo
            </button>
            {getPlatformCapabilities().supportsMiniBlack && (
              <button
                type="button"
                onClick={toggleMiniTelaFromMenu}
                title={`Mini Tela${shortcutMap.miniBlackToggle.enabled && shortcutMap.miniBlackToggle.label ? ` (${shortcutMap.miniBlackToggle.label})` : ''}`}
                className={`min-h-[30px] px-2.5 rounded-lg border text-xs font-medium cursor-pointer ${
                  desktopMiniBlackOpen
                    ? 'border-[#DC2626] bg-[#DC2626] text-white'
                    : 'border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.09] text-[#D4D4D8]'
                }`}
              >
                Mini Tela
              </button>
            )}
            {getPlatformCapabilities().supportsGlobalF10MiniPanel && (
              <button
                type="button"
                onClick={handleToggleDesktopMiniBlackControl}
                title={`Mini Black${shortcutMap.floatingPanelToggle.enabled && shortcutMap.floatingPanelToggle.label ? ` (${shortcutMap.floatingPanelToggle.label})` : ''}`}
                className={`min-h-[30px] px-2.5 rounded-lg border text-xs font-medium cursor-pointer ${
                  desktopOverlayOpen
                    ? 'border-[#DC2626] bg-[#DC2626] text-white'
                    : 'border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.09] text-[#D4D4D8]'
                }`}
              >
                Mini Black
              </button>
            )}
            <button
              type="button"
              onClick={handleOpenStreams}
              className="min-h-[30px] px-2.5 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.09] text-xs font-medium text-[#D4D4D8] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              Menu
            </button>
          </div>
        </div>
      )}

      {/* Persistent Independent Broadcast & Watch Session Layer (NEVER unmounted by switching tabs/sessions) */}
      {(hasPublishMounted || hasWatchActive) && (
        <div
          className={
            showShellSurfaceNow
              ? keepWatchOffscreenForMiniBlack
                ? 'fixed left-0 top-0 w-[320px] h-[180px] opacity-[0.004] pointer-events-none -z-50 overflow-hidden'
                : 'hidden'
              : `relative z-10 flex-1 ${
                  isSplitViewVisible
                    ? 'grid grid-cols-1 xl:grid-cols-2 divide-y xl:divide-y-0 xl:divide-x divide-white/[0.08] min-h-0'
                    : 'flex flex-col min-h-0'
                }`
          }
        >
          {hasPublishMounted && (
            <div
              data-session-pane="publish"
              className={
                showBroadcastPane
                  ? isSplitViewVisible
                    ? 'min-w-0 min-h-0 overflow-y-auto'
                    : 'flex-1 min-w-0'
                  : 'hidden'
              }
            >
              <Suspense fallback={<ViewLoadingFallback />}>
                <BroadcastView
                  hwMode={hwMode}
                  hwCapabilities={hwCapabilities}
                  shortcutMap={shortcutMap}
                  blackBoostConfig={blackBoostConfig}
                  autoOpenFloatingPanel={preferences.autoOpenFloatingPanel}
                  showPreLivePreview={preferences.showPreLivePreview}
                  isAuthenticated={Boolean(user)}
                  authLoading={authLoading}
                  userName={user?.name}
                  initialBroadcastMode={desktopOverlayMode}
                  externalStartRequest={pendingBroadcastRequest}
                  onExternalStartRequestConsumed={handleExternalBroadcastStartConsumed}
                  compactMode={isSplitViewVisible}
                  hasActiveWatchSession={hasWatchActive}
                  activeWatchRoomName={simultaneousState.watch?.roomName ?? null}
                  liveAvailableStreams={streams}
                  onBroadcastModeChange={(mode) => {
                    desktopOverlayModeTouchedRef.current = true;
                    setDesktopOverlayMode(mode);
                  }}
                  onPublishMetaChange={handlePublishMetaChange}
                  onBrowseStreams={handleOpenStreams}
                  onWatchStream={handleWatchStream}
                  onOpenAccount={handleOpenAccount}
                  onGuestStreamCreated={handleGuestStreamAuthorized}
                  onRefreshCapabilities={refreshHardwareCapabilities}
                  onChangeHardwareMode={handleChangeHwMode}
                  onOpenSettings={handleOpenSettingsModal}
                  onRegisterShortcutHandlers={registerBroadcastHandlers}
                  onLiveStatusChange={handleBroadcastLiveStatusChange}
                  onBroadcastSnapshotChange={setBroadcastOverlaySnapshot}
                  onBackHome={handleClosePublishSessionOnly}
                />
              </Suspense>
            </div>
          )}

          {simultaneousState.watch && (
            <div
              data-session-pane="watch"
              className={
                showWatchPane
                  ? isSplitViewVisible
                    ? 'min-w-0 min-h-0 overflow-y-auto'
                    : 'flex-1 min-w-0'
                  : keepWatchOffscreenForMiniBlack
                    ? 'fixed left-0 top-0 w-[320px] h-[180px] opacity-[0.004] pointer-events-none -z-50 overflow-hidden'
                    : 'hidden'
              }
            >
              <Suspense fallback={<ViewLoadingFallback />}>
                <WatchView
                  key={simultaneousState.watch.sessionId}
                  roomName={simultaneousState.watch.roomName}
                  initialJoinResponse={simultaneousState.watch.prejoined}
                  streamMode={simultaneousState.watch.streamMode}
                  authLoading={authLoading}
                  authUserId={user?.id ?? null}
                  defaultMuted={preferences.viewerStartMuted}
                  shortcutMap={shortcutMap}
                  compactMode={isSplitViewVisible}
                  isSimultaneousBroadcastActive={simultaneousState.publish.isLive}
                  externalMiniBlackActive={
                    getPlatformCapabilities().supportsMiniBlack
                      ? desktopMiniBlackOpen && desktopMiniBlackTab === 'player'
                      : undefined
                  }
                  externalMiniBlackWindowMode={desktopMiniBlackWindowMode}
                  externalMiniBlackViewport={desktopMiniBlackViewport}
                  onRequestToggleDesktopMiniBlack={
                    getPlatformCapabilities().supportsMiniBlack
                      ? handleToggleDesktopMiniBlack
                      : undefined
                  }
                  onRequestReturnFromDesktopMiniBlack={
                    getPlatformCapabilities().supportsMiniBlack
                      ? handleReturnFromDesktopMiniBlack
                      : undefined
                  }
                  onMiniBlackPlaybackStateChange={
                    getPlatformCapabilities().supportsMiniBlack
                      ? handleMiniBlackPlaybackStateChange
                      : undefined
                  }
                  onStreamMetadataChange={handleWatchMetaChange}
                  onRegisterShortcutHandlers={registerWatchHandlers}
                  onOpenAccount={handleOpenAccount}
                  onBackHome={handleCloseWatchSessionOnly}
                />
              </Suspense>
            </div>
          )}
        </div>
      )}

      {/* Main App Shell (kept mounted when browsing tabs; hidden while focused on Broadcast/Watch/Simultaneous) */}
      {showShellSurfaceNow && (
        <div className="relative z-10 flex-1 flex flex-col md:flex-row">
          <Sidebar
            activeTab={activeTab}
            activeStreamsCount={streams.length}
            user={user}
            preferences={preferences}
            collapsed={sidebarCollapsed}
            onToggleCollapse={handleToggleSidebar}
            onSelectTab={handleSelectTab}
            onPrefetchTab={prefetchTabChunk}
            onStartBroadcast={handleOpenBroadcast}
            onPrefetchBroadcast={prefetchBroadcastChunk}
            onChangePresenceStatus={handlePresenceStatusChange}
          />

          <div
            className={`relative z-10 flex-1 flex flex-col min-w-0 transition-[padding] duration-200 ${
              sidebarCollapsed ? 'md:pl-0' : 'md:pl-[284px]'
            }`}
          >
            <TopActionBar
              unreadNotificationsCount={unreadNotificationsCount}
              pulseBell={pulseBell}
              hasAnnouncementsBadge={announcements.length > 0 && unreadNotificationsCount > 0}
              sidebarCollapsed={sidebarCollapsed}
              isBlackSmokeActive={isBlackSmokeActive}
              expandSidebarTitle={`Mostrar menu lateral (${shortcutMap.sidebarToggle.label})`}
              onExpandSidebar={handleToggleSidebar}
              onOpenFeedback={handleOpenFeedback}
              onOpenNotifications={handleOpenNotifications}
              onOpenPixSupport={handleOpenPixSupport}
              onOpenAnnouncements={handleOpenAnnouncements}
              miniBlackOpen={desktopMiniBlackOpen}
              miniBlackShortcutLabel={
                shortcutMap.miniBlackToggle.enabled
                  ? shortcutMap.miniBlackToggle.label
                  : ''
              }
              miniBlackLiveCount={miniBlackLiveCount}
              onToggleMiniBlack={
                getPlatformCapabilities().supportsMiniBlack
                  ? toggleMiniTelaFromMenu
                  : undefined
              }
              miniBlackControlOpen={desktopOverlayOpen}
              miniBlackControlShortcutLabel={
                shortcutMap.floatingPanelToggle.enabled
                  ? shortcutMap.floatingPanelToggle.label
                  : ''
              }
              onToggleMiniBlackControl={
                getPlatformCapabilities().supportsGlobalF10MiniPanel
                  ? handleToggleDesktopMiniBlackControl
                  : undefined
              }
            />

            {/* Persistent compact active-sessions strip while browsing shell tabs */}
            {(simultaneousState.publish.isLive || hasWatchActive) && (
              <div
                aria-label="Sessões ativas em segundo plano"
                className="mx-4 sm:mx-8 lg:mx-10 mt-3 rounded-xl border border-[#DC2626]/35 bg-[#160A0E]/90 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
              >
                <div className="flex flex-wrap items-center gap-2 text-xs text-white">
                  {simultaneousState.publish.isLive && (
                    <span className="inline-flex items-center gap-1.5 font-semibold text-[#FCA5A5]">
                      <span className="w-2 h-2 rounded-full bg-[#EF4444]" />
                      Transmitindo: {simultaneousState.publish.title || 'Ao vivo'}
                    </span>
                  )}
                  {simultaneousState.publish.isLive && hasWatchActive && (
                    <span className="text-[#71717A]">·</span>
                  )}
                  {hasWatchActive && (
                    <span className="inline-flex items-center gap-1.5 text-[#E4E4E7]">
                      <Tv className="w-3.5 h-3.5 text-[#EF4444]" />
                      Assistindo:{' '}
                      {simultaneousState.watch?.hostName ||
                        simultaneousState.watch?.title ||
                        'Live'}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {simultaneousState.publish.isLive && hasWatchActive ? (
                    <button
                      type="button"
                      onClick={() => handleSetSimultaneousLayout('split')}
                      className="min-h-[30px] px-3 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white cursor-pointer"
                    >
                      Voltar às duas lives
                    </button>
                  ) : simultaneousState.publish.isLive ? (
                    <button
                      type="button"
                      onClick={handleOpenBroadcast}
                      className="min-h-[30px] px-3 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white cursor-pointer"
                    >
                      Voltar para minha live
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        if (simultaneousState.watch) {
                          handleSetSimultaneousLayout('focus-watch');
                        }
                      }}
                      className="min-h-[30px] px-3 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white cursor-pointer"
                    >
                      Voltar para visualização
                    </button>
                  )}
                  {hasWatchActive && (
                    <button
                      type="button"
                      onClick={handleCloseWatchSessionOnly}
                      className="min-h-[30px] px-2.5 rounded-lg border border-white/[0.14] bg-white/[0.05] hover:bg-white/[0.1] text-xs font-medium text-[#E4E4E7] cursor-pointer"
                    >
                      Fechar visualização
                    </button>
                  )}
                </div>
              </div>
            )}

        <AppErrorBoundary
          fallbackTitle="Não foi possível exibir esta seção"
          onResetToHome={handleBackToHome}
        >
          <Suspense fallback={<ViewLoadingFallback />}>
            {activeTab === 'streams' ? (
              <StreamsView
                streams={streams}
                loading={loading}
                isAuthenticated={Boolean(user)}
                onOpenAccount={handleOpenAccount}
                onStartBroadcast={handleOpenBroadcast}
                onGuestAuthorized={handleGuestStreamAuthorized}
                onWatchStream={handleWatchStream}
              />
            ) : activeTab === 'personalization' ? (
              <PersonalizationView
                preferences={preferences}
                user={user}
                syncStatus={syncStatus}
                syncError={syncError}
                canImportGuestPreferences={hasLocalGuestCustoms}
                onUpdatePreferences={handleUpdatePreferences}
                onResetPreferences={handleResetPreferences}
                onRetrySyncPreferences={handleRetrySyncPreferences}
                onImportGuestPreferences={() => void handleImportLocalPreferences()}
                onGoToAccount={handleOpenAccount}
              />
            ) : activeTab === 'account' ? (
              <AccountView
                user={user}
                hasLocalCustomizations={hasLocalGuestCustoms}
                passwordRecoveryMode={passwordRecoveryMode}
                requestedSection={accountSectionRequest}
                presenceUpdates={presenceUpdates}
                friendsRefreshKey={friendsRefreshKey}
                streams={streams}
                onWatchStream={handleWatchStream}
                onFriendsChanged={() => setFriendsRefreshKey((prev) => prev + 1)}
                onChangePresenceStatus={handlePresenceStatusChange}
                onPasswordResetCompleted={() => {
                  setPasswordRecoveryMode(false);
                  try {
                    const cleanUrl = new URL(window.location.href);
                    cleanUrl.searchParams.delete('recovery');
                    cleanUrl.hash = '';
                    window.history.replaceState({}, '', cleanUrl.toString());
                  } catch {
                    // ignore
                  }
                  showToast('Senha redefinida com sucesso.');
                }}
                onRegister={handleRegister}
                onLogin={handleLogin}
                onGoogleAuth={handleGoogleAuth}
                externalAuthError={oauthAuthError}
                onClearExternalAuthError={() => setOauthAuthError(null)}
                onLogout={handleLogout}
                onUserUpdated={handleUserUpdated}
                onImportLocalPreferences={handleImportLocalPreferences}
                onOpenPersonalization={handleOpenPersonalization}
              />
            ) : activeTab === 'settings' ? (
              <SettingsView
                mode={hwMode}
                capabilities={hwCapabilities}
                detecting={detectingHw}
                shortcutMap={shortcutMap}
                desktopRegistrationStatuses={desktopRegistrationStatuses}
                blackBoostConfig={blackBoostConfig}
                user={user}
                onUserUpdated={handleUserUpdated}
                onLogout={handleLogout}
                onAnnouncementsChanged={() => void refreshAnnouncements()}
                onChangeMode={handleChangeHwMode}
                onRefreshDetection={() => {
                  void refreshHardwareCapabilities();
                }}
                onChangeShortcutMap={handleChangeShortcutMap}
                onResetAllShortcuts={handleResetAllShortcuts}
                onChangeBlackBoostConfig={handleChangeBlackBoostConfig}
              />
            ) : (
              <HomeView
                streams={streams}
                loading={loading}
                configStatus={configStatus}
                hasCustomBackground={customBgActive}
                hasPersonalization={hasVisualPersonalization}
                animeTheme={activeAnimeTheme}
                isAuthenticated={Boolean(user)}
                onOpenAccount={handleOpenAccount}
                onStartBroadcast={handleOpenBroadcast}
                onOpenStreams={handleOpenStreams}
                onGuestAuthorized={handleGuestStreamAuthorized}
                onWatchStream={handleWatchStream}
              />
            )}
          </Suspense>
        </AppErrorBoundary>

        <footer className="border-t border-white/[0.06] py-5 px-4 sm:px-8 lg:px-10 mt-auto">
          <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-[#71717A]">
            <span className="bs-brand-wordmark font-display font-semibold tracking-tight text-white/90 inline-flex items-center gap-2">
              {activeAnimeTheme ? (
                <AnimeBrandLogo theme={activeAnimeTheme} size="footer" />
              ) : (
                <>
                  <img
                    src="/assets/black-stream-icon-01.png"
                    alt=""
                    width={24}
                    height={24}
                    decoding="async"
                    draggable={false}
                    className="w-6 h-6 object-contain shrink-0 select-none"
                  />
                  <span>
                    <span className="bs-brand-black">BLACK</span>{' '}
                    <span className="bs-brand-stream text-[var(--bs-accent-bright)]">STREAM</span>
                  </span>
                </>
              )}
            </span>
            <span>Transmissão de baixa latência via WebRTC</span>
          </div>
        </footer>
      </div>
      </div>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            open={settingsOpen}
            mode={hwMode}
            capabilities={hwCapabilities}
            detecting={detectingHw}
            shortcutMap={shortcutMap}
            desktopRegistrationStatuses={desktopRegistrationStatuses}
            blackBoostConfig={blackBoostConfig}
            onChangeMode={handleChangeHwMode}
            onRefreshDetection={() => {
              void refreshHardwareCapabilities();
            }}
            onChangeShortcutMap={handleChangeShortcutMap}
            onResetAllShortcuts={handleResetAllShortcuts}
            onChangeBlackBoostConfig={handleChangeBlackBoostConfig}
            onClose={handleCloseSettingsModal}
          />
        </Suspense>
      )}

      {notificationsOpen && (
        <Suspense fallback={null}>
          <NotificationsCenterModal
            open={notificationsOpen}
            isAuthenticated={Boolean(user)}
            notifications={notifications}
            unreadCount={unreadNotificationsCount}
            settings={notificationSettings}
            onClose={handleCloseNotifications}
            onMarkRead={handleMarkNotificationRead}
            onMarkAllRead={handleMarkAllNotificationsRead}
            onClearAll={handleClearNotifications}
            onUpdateSettings={handleUpdateNotificationSettings}
            onNavigateFromNotification={handleNavigateFromNotification}
            onOpenAnnouncementsHistory={() => {
              setNotificationsOpen(false);
              setSelectedAnnouncementId(announcements[0]?.id ?? null);
              setAnnouncementsOpen(true);
            }}
            onGoToAccount={handleOpenAccount}
          />
        </Suspense>
      )}

      {feedbackOpen && (
        <Suspense fallback={null}>
          <FeedbackCenterModal
            open={feedbackOpen}
            isAuthenticated={Boolean(user)}
            isAdmin={isVerifiedAdmin}
            refreshToken={feedbackRefreshToken}
            onClose={handleCloseFeedback}
            onGoToAccount={handleOpenAccount}
          />
        </Suspense>
      )}

      {pixSupportOpen && (
        <Suspense fallback={null}>
          <PixSupportModal
            open={pixSupportOpen}
            onClose={handleClosePixSupport}
            onOpenAdminSettings={handleOpenSettingsTab}
          />
        </Suspense>
      )}

      {announcementsOpen && (
        <Suspense fallback={null}>
          <AnnouncementsModal
            open={announcementsOpen}
            announcements={announcements}
            selectedAnnouncementId={selectedAnnouncementId}
            isAdmin={isVerifiedAdmin}
            onAnnouncementsChanged={() => void refreshAnnouncements()}
            onClose={handleCloseAnnouncements}
          />
        </Suspense>
      )}

      {getPlatformCapabilities().supportsDesktopAutoUpdater && (
        <Suspense fallback={null}>
          <DesktopUpdateBanner />
        </Suspense>
      )}

      {toastBanner}
    </div>
  );
}
