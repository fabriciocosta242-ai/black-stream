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
  isEditableKeyboardTarget,
  type OverlayHotkeyConfig,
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
  updateNotificationSettings,
  updatePresenceStatus,
} from './lib/platformClient';
import {
  applyPreferencesToDocument,
  clearAccountThemeCache,
  DEFAULT_USER_PREFERENCES,
  getPreferencesDocumentSignature,
  getStoredBlackBoostConfig,
  hasAccountThemeCache,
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
  resetSingleShortcutInMap,
  sanitizeShortcutMap,
  saveShortcutMap,
  SHORTCUT_DEFINITION_BY_ID,
  updateShortcutInMap,
  type ShortcutActionId,
  type ShortcutBinding,
  type ShortcutMap,
  type ShortcutRegistrationStatus,
} from './lib/shortcuts';
import {
  fetchConfigStatus,
  joinGuestStreamByInvite,
  useLiveStreams,
} from './lib/streamDirectory';
import {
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
      className="flex-1 min-h-[320px] flex items-center justify-center px-6 py-16 text-xs text-[#A1A1AA]"
      aria-busy="true"
    >
      Carregando...
    </div>
  );
});
import {
  getNotificationAutoCleanMs,
  type BlackBoostConfig,
  type ConfigStatus,
  type DirectMessage,
  type FriendSummary,
  type HardwareAccelerationMode,
  type JoinStreamResponse,
  type NotificationSettings,
  type OfficialAnnouncement,
  type PresenceStatus,
  type PublicUser,
  type RealtimeServerEvent,
  type StreamMode,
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

function toLegacyOverlayHotkey(binding: ShortcutBinding): OverlayHotkeyConfig {
  return {
    code: binding.code,
    key: binding.key,
    ctrlKey: binding.ctrlKey,
    altKey: binding.altKey,
    shiftKey: binding.shiftKey,
    label: binding.label,
  };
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
    const tab = params.get('tab');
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
  const [route, setRoute] = useState<ActiveRoute>(getInitialRoute);
  const [configStatus, setConfigStatus] = useState<ConfigStatus | null>(null);
  const isShellTab =
    route.view === 'home' ||
    route.view === 'streams' ||
    route.view === 'personalization' ||
    route.view === 'account' ||
    route.view === 'settings';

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
      enableMessages: true,
      mutedPeerIds: [],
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
  const [incomingRealtimeMessage, setIncomingRealtimeMessage] =
    useState<DirectMessage | null>(null);
  const [friendsRefreshKey, setFriendsRefreshKey] = useState(0);
  const [guestSessionVersion, setGuestSessionVersion] = useState(0);
  const [streamsTabRefreshTrigger, setStreamsTabRefreshTrigger] = useState(0);
  useEffect(() => {
    if (route.view === 'streams') {
      setStreamsTabRefreshTrigger((v) => v + 1);
    }
  }, [route.view]);
  const liveStreamsAuthKey = user ? `${user.id}:${friendsRefreshKey}` : null;
  const { streams, loading } = useLiveStreams(
    isShellTab,
    liveStreamsAuthKey,
    guestSessionVersion,
    streamsTabRefreshTrigger,
  );
  const handleGuestStreamAuthorized = useCallback(() => {
    setGuestSessionVersion((v) => v + 1);
  }, []);
  const [accountSectionRequest, setAccountSectionRequest] = useState<{
    section: ProfileSectionTab;
    peerId?: string | null;
    nonce: number;
  } | null>(null);
  const bellPulseTimerRef = useRef<number | null>(null);
  const presenceSeqRef = useRef(0);

  const overlayHotkey = useMemo(
    () => toLegacyOverlayHotkey(shortcutMap.floatingPanelToggle),
    [shortcutMap.floatingPanelToggle],
  );
  const miniBlackHotkey = useMemo(
    () => toLegacyOverlayHotkey(shortcutMap.miniBlackToggle),
    [shortcutMap.miniBlackToggle],
  );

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
  const [desktopOverlayMode, setDesktopOverlayMode] = useState<StreamMode>('friends');
  const desktopOverlayModeTouchedRef = useRef(false);
  const [pendingBroadcastRequest, setPendingBroadcastRequest] = useState<{
    mode: StreamMode;
    autoStart: boolean;
    nonce: number;
  } | null>(null);
  const broadcastRequestSeqRef = useRef(0);
  const watchHandlersRef = useRef<Partial<Record<ShortcutActionId, () => void>>>(
    {},
  );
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
      const normalizedMap = sanitizeShortcutMap(ps.shortcutMap);
      setShortcutMap(normalizedMap);
      saveShortcutMap(normalizedMap);
    }
  }, []);

  useEffect(() => {
    let active = true;

    const hydrateAuthenticatedUser = (me: PublicUser) => {
      if (!active) return;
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
        void clearSupabaseBackendSession();
        clearAccountThemeCache();
        clearSignedUrlCache();
        setIsVerifiedAdmin(false);
        setUser(null);
        setNotifications([]);
        setUnreadNotificationsCount(0);
        setFriendsForNotifications([]);
        setPresenceUpdates({});
        setIncomingRealtimeMessage(null);
        setAccountSectionRequest(null);
        const guestPrefs = loadGuestPreferences();
        preferencesRef.current = guestPrefs;
        setPreferences(guestPrefs);
        setSyncStatus('idle');
        setSyncError(null);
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
    if (route.view === 'broadcast' || route.view === 'settings' || settingsOpen) {
      void refreshHardwareCapabilities();
    }
    return undefined;
  }, [route.view, settingsOpen, refreshHardwareCapabilities]);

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
      route.view === 'watch' || (route.view === 'broadcast' && isBroadcastLive);
    document.documentElement.setAttribute(
      'data-bs-video-active',
      videoActive ? 'true' : 'false',
    );
    return () => {
      document.documentElement.removeAttribute('data-bs-video-active');
    };
  }, [route.view, isBroadcastLive]);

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
        enableMessages: true,
        mutedPeerIds: [],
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
            if (
              existing &&
              existing.presenceStatus === event.presenceStatus &&
              existing.isOnline === event.isOnline
            ) {
              return prev;
            }
            return {
              ...prev,
              [event.userId]: {
                presenceStatus: event.presenceStatus,
                isOnline: event.isOnline,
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
        case 'chat:message':
          setIncomingRealtimeMessage(event.message);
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
      setRoute(getInitialRoute());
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

  const navigateTo = useCallback((next: ActiveRoute) => {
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
  }, []);

  function handleChangeHwMode(nextMode: HardwareAccelerationMode) {
    setHwMode(nextMode);
    setStoredHardwareModeLocal(nextMode);
    if (userRef.current) {
      void saveAccountPlayerSettings({ hwMode: nextMode }).catch(() => null);
    }
  }

  function handleChangeShortcutMap(next: ShortcutMap) {
    setShortcutMap(next);
    saveShortcutMap(next);
    if (userRef.current) {
      void saveAccountPlayerSettings({ shortcutMap: next }).catch(() => null);
    }
  }

  function handleResetAllShortcuts() {
    const defaults = createDefaultShortcutMap();
    handleChangeShortcutMap(defaults);
  }

  function handleChangeOverlayHotkey(next: OverlayHotkeyConfig) {
    const res = updateShortcutInMap(shortcutMap, 'floatingPanelToggle', {
      ...next,
      enabled: true,
    });
    if (res.ok) {
      handleChangeShortcutMap(res.map);
    }
  }

  function handleChangeMiniBlackHotkey(next: OverlayHotkeyConfig) {
    const res = updateShortcutInMap(shortcutMap, 'miniBlackToggle', {
      ...next,
      enabled: true,
    });
    if (res.ok) {
      handleChangeShortcutMap(res.map);
    }
  }

  function handleResetMiniBlackHotkey() {
    const res = resetSingleShortcutInMap(shortcutMap, 'miniBlackToggle');
    if (res.ok) {
      handleChangeShortcutMap(res.map);
    }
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
      const currentRoute = routeRef.current;

      // Navigation actions
      if (
        actionId === 'navHome' ||
        actionId === 'navStreams' ||
        actionId === 'navPersonalization' ||
        actionId === 'navAccount' ||
        actionId === 'navSettings'
      ) {
        if (currentRoute.view === 'broadcast' && isBroadcastLiveRef.current) {
          showToast(
            'Encerre a transmissão atual antes de sair desta tela.',
          );
          return;
        }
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

      // Accessibility actions
      if (actionId === 'uiDensityToggle') {
        const nextDensity =
          preferencesRef.current.uiDensity === 'compact'
            ? 'comfortable'
            : 'compact';
        handleUpdatePreferences({ uiDensity: nextDensity });
        showToast(
          `Densidade visual: ${nextDensity === 'compact' ? 'Compacta' : 'Confortável'}`,
        );
        return;
      }

      if (actionId === 'reducedMotionToggle') {
        const currentVisual = preferencesRef.current.visualTheme;
        const currentlyReduced =
          !currentVisual.animationsEnabled ||
          currentVisual.motionLevel === 'off';
        handleUpdatePreferences({
          visualTheme: {
            ...currentVisual,
            animationsEnabled: currentlyReduced,
            motionLevel: currentlyReduced ? 'dynamic' : 'off',
          },
        });
        showToast(
          currentlyReduced
            ? 'Animações visuais reativadas'
            : 'Movimento reduzido ativado',
        );
        return;
      }

      // Broadcast & Desktop F10 Mini Panel actions
      const desktopCaps = getPlatformCapabilities();
      if (actionId === 'floatingPanelToggle') {
        if (!desktopCaps.supportsGlobalF10MiniPanel) {
          return;
        }
        if (currentRoute.view === 'watch') {
          watchHandlersRef.current.miniBlackToggle?.();
          return;
        }
      }

      if (
        actionId === 'floatingPanelToggle' ||
        actionId === 'broadcastPanelToggle' ||
        actionId === 'broadcastStart' ||
        actionId === 'broadcastStopRequest' ||
        actionId === 'broadcastSelectSource' ||
        actionId === 'broadcastSwitchSource' ||
        actionId === 'broadcastAudioToggle'
      ) {
        if (currentRoute.view !== 'broadcast') {
          if (actionId === 'broadcastStart' || actionId === 'broadcastPanelToggle') {
            navigateTo({ view: 'broadcast' });
          }
          return;
        }
        broadcastHandlersRef.current[actionId]?.();
        return;
      }

      // Watch / Player & Scale actions
      if (currentRoute.view === 'watch') {
        watchHandlersRef.current[actionId]?.();
      }
    },
    [handleUpdatePreferences, navigateTo, showToast],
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
      const matches = findMatchingShortcutsInMap(e, shortcutMapRef.current);
      if (matches.length === 0) return;

      const desktopCaps = getPlatformCapabilities();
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

  // Keep Electron Overlay HUD synchronized even when idle or outside BroadcastView
  useEffect(() => {
    const bridge = window.blackStreamDesktop;
    if (!bridge?.updateElectronOverlayState) return;
    if (route.view === 'broadcast' && isBroadcastLive) return;
    bridge.updateElectronOverlayState({
      live: false,
      connecting: false,
      isAuthenticated: Boolean(user),
      userName: user?.name ?? null,
      selectedMode: desktopOverlayMode,
      activeMode: desktopOverlayMode,
      inviteCode: null,
      viewerCount: 0,
      hotkeyLabel: shortcutMap.floatingPanelToggle.label,
    });
  }, [
    route.view,
    isBroadcastLive,
    user?.id,
    user?.name,
    desktopOverlayMode,
    shortcutMap.floatingPanelToggle.label,
  ]);

  // Handle commands from Windows System Tray & Electron Overlay Mini Panel even when BroadcastView is not mounted
  useEffect(() => {
    const bridge = window.blackStreamDesktop;
    const disposeShell = bridge?.onDesktopShellCommand?.((cmd) => {
      if (!cmd || typeof cmd.type !== 'string') return;
      if (cmd.type === 'navigate' && typeof cmd.view === 'string') {
        if (isBroadcastLiveRef.current && cmd.view !== 'broadcast') {
          if (cmd.view === 'settings') {
            setSettingsOpen(true);
            return;
          }
          showToast('Transmissão ao vivo ativa. Encerre a live antes de mudar de tela.');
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

    const disposeOverlay = bridge?.onElectronOverlayCommand?.((cmd) => {
      if (!cmd || typeof cmd.type !== 'string') return;
      if (cmd.type === 'set-broadcast-mode') {
        const nextMode: StreamMode =
          cmd.payload === 'friends' ? 'friends' : 'guest-private';
        desktopOverlayModeTouchedRef.current = true;
        setDesktopOverlayMode(nextMode);
      } else if (cmd.type === 'start-stream') {
        if (isBroadcastLiveRef.current) return;
        const payloadObj =
          cmd.payload && typeof cmd.payload === 'object'
            ? (cmd.payload as { mode?: unknown })
            : {};
        const requestedMode: StreamMode =
          payloadObj.mode === 'friends' && userRef.current
            ? 'friends'
            : 'guest-private';
        desktopOverlayModeTouchedRef.current = true;
        setDesktopOverlayMode(requestedMode);
        const nextNonce = ++broadcastRequestSeqRef.current;
        setPendingBroadcastRequest({
          mode: requestedMode,
          autoStart: true,
          nonce: nextNonce,
        });
        navigateTo({ view: 'broadcast' });
      } else if (cmd.type === 'open-settings') {
        if (isBroadcastLiveRef.current) {
          setSettingsOpen(true);
        } else {
          navigateTo({ view: 'settings' });
        }
      } else if (cmd.type === 'open-account') {
        if (isBroadcastLiveRef.current) {
          showToast('Encerre a transmissão atual para gerenciar sua conta.');
        } else {
          navigateTo({ view: 'account' });
        }
      }
    });

    return () => {
      disposeShell?.();
      disposeOverlay?.();
    };
  }, [desktopOverlayMode, navigateTo, showToast]);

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

  function resetTransientAccountStateForSwitch() {
    clearSignedUrlCache();
    setIsVerifiedAdmin(false);
    setNotifications([]);
    setUnreadNotificationsCount(0);
    setFriendsForNotifications([]);
    setPresenceUpdates({});
    setIncomingRealtimeMessage(null);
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
      resetTransientAccountStateForSwitch();
    }
    const nextPrefs = migrateUserPreferences(
      created.preferences,
      DEFAULT_USER_PREFERENCES,
    );
    saveAccountThemeCache(created.id, nextPrefs, params.keepSignedIn);
    setOauthAuthError(null);
    setAccountSectionRequest(null);
    setIncomingRealtimeMessage(null);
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
      resetTransientAccountStateForSwitch();
    }
    const nextPrefs = migrateUserPreferences(
      logged.preferences,
      DEFAULT_USER_PREFERENCES,
    );
    saveAccountThemeCache(logged.id, nextPrefs, params.keepSignedIn);
    setOauthAuthError(null);
    setAccountSectionRequest(null);
    setIncomingRealtimeMessage(null);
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
        resetTransientAccountStateForSwitch();
      }
      const nextPrefs = migrateUserPreferences(
        result.user.preferences,
        DEFAULT_USER_PREFERENCES,
      );
      saveAccountThemeCache(result.user.id, nextPrefs, params.keepSignedIn);
      setAccountSectionRequest(null);
      setIncomingRealtimeMessage(null);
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
    const prevUserId = userRef.current?.id;
    setIsVerifiedAdmin(false);
    try {
      await logoutAccount();
    } catch (err) {
      console.error('[BLACK STREAM] Erro ao encerrar sessão no servidor:', err);
    }
    clearPendingAccountSyncState(prevUserId);
    clearAccountThemeCache();
    clearSignedUrlCache();
    setUser(null);
    setNotifications([]);
    setUnreadNotificationsCount(0);
    setFriendsForNotifications([]);
    setPresenceUpdates({});
    setIncomingRealtimeMessage(null);
    setAccountSectionRequest(null);
    const guestPrefs = loadGuestPreferences();
    preferencesRef.current = guestPrefs;
    setPreferences(guestPrefs);
    setSyncStatus('idle');
    setSyncError(null);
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

  const handleToggleMutePeer = useCallback(
    (peerId: string) => {
      const exists = notificationSettings.mutedPeerIds.includes(peerId);
      const nextMuted = exists
        ? notificationSettings.mutedPeerIds.filter((id) => id !== peerId)
        : [...notificationSettings.mutedPeerIds, peerId];
      void handleUpdateNotificationSettings({ mutedPeerIds: nextMuted });
      showToast(
        exists
          ? 'Notificações desta conversa reativadas.'
          : 'Notificações desta conversa silenciadas.',
      );
    },
    [handleUpdateNotificationSettings, notificationSettings.mutedPeerIds, showToast],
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
    () => navigateTo({ view: 'broadcast' }),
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
  const handleBackHomeFromBroadcast = useCallback(() => {
    isBroadcastLiveRef.current = false;
    setIsBroadcastLive(false);
    navigateTo({ view: 'home' });
  }, [navigateTo]);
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
        (notification.type === 'message'
          ? 'chat'
          : notification.type === 'friend_request' ||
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
      if (resolvedAction === 'chat') {
        const peerId =
          typeof notification.actionTargetId === 'string' &&
          notification.actionTargetId.trim()
            ? notification.actionTargetId.trim()
            : null;
        if (!peerId) {
          console.error(
            '[BLACK STREAM] Notificação de mensagem sem identificador de conversa:',
            notification,
          );
          showToast('Conversa não identificada; abrindo lista de conversas.');
        }
        setAccountSectionRequest({
          section: 'chat',
          peerId,
          nonce: nextNonce,
        });
        navigateTo({ view: 'account' });
        return;
      }
      if (resolvedAction === 'friends') {
        setAccountSectionRequest({
          section: 'friends',
          peerId: null,
          nonce: nextNonce,
        });
        navigateTo({ view: 'account' });
        return;
      }
      setAccountSectionRequest({
        section: 'profile',
        peerId: null,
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

  if (route.view === 'broadcast') {
    return (
      <div className="relative min-h-screen bg-[var(--bs-bg)] text-[#F7F7F8]">
        {backgroundBackdropLayer}
        <div className="relative z-10">
          <Suspense fallback={<ViewLoadingFallback />}>
            <BroadcastView
              hwMode={hwMode}
              hwCapabilities={hwCapabilities}
              overlayHotkey={overlayHotkey}
              shortcutMap={shortcutMap}
              blackBoostConfig={blackBoostConfig}
              autoOpenFloatingPanel={preferences.autoOpenFloatingPanel}
              showPreLivePreview={preferences.showPreLivePreview}
              isAuthenticated={Boolean(user)}
              authLoading={authLoading}
              userName={user?.name}
              initialBroadcastMode={desktopOverlayMode}
              externalStartRequest={pendingBroadcastRequest}
              onBroadcastModeChange={(mode) => {
                desktopOverlayModeTouchedRef.current = true;
                setDesktopOverlayMode(mode);
              }}
              onOpenAccount={handleOpenAccount}
              onGuestStreamCreated={handleGuestStreamAuthorized}
              onRefreshCapabilities={refreshHardwareCapabilities}
              onChangeHardwareMode={handleChangeHwMode}
              onOpenSettings={handleOpenSettingsModal}
              onRegisterShortcutHandlers={registerBroadcastHandlers}
              onLiveStatusChange={handleBroadcastLiveStatusChange}
              onBackHome={handleBackHomeFromBroadcast}
            />
          </Suspense>
          {settingsOpen && (
            <Suspense fallback={null}>
              <SettingsModal
                open={settingsOpen}
                mode={hwMode}
                capabilities={hwCapabilities}
                detecting={detectingHw}
                overlayHotkey={overlayHotkey}
                miniBlackHotkey={miniBlackHotkey}
                shortcutMap={shortcutMap}
                desktopRegistrationStatuses={desktopRegistrationStatuses}
                blackBoostConfig={blackBoostConfig}
                onChangeMode={handleChangeHwMode}
                onRefreshDetection={() => {
                  void refreshHardwareCapabilities();
                }}
                onChangeOverlayHotkey={handleChangeOverlayHotkey}
                onChangeMiniBlackHotkey={handleChangeMiniBlackHotkey}
                onResetMiniBlackHotkey={handleResetMiniBlackHotkey}
                onChangeShortcutMap={handleChangeShortcutMap}
                onResetAllShortcuts={handleResetAllShortcuts}
                onChangeBlackBoostConfig={handleChangeBlackBoostConfig}
                onClose={handleCloseSettingsModal}
              />
            </Suspense>
          )}
        </div>
        {toastBanner}
      </div>
    );
  }

  if (route.view === 'watch') {
    return (
      <div className="relative min-h-screen bg-[var(--bs-bg)] text-[#F7F7F8]">
        {backgroundBackdropLayer}
        <div className="relative z-10">
          <Suspense fallback={<ViewLoadingFallback />}>
            <WatchView
              roomName={route.roomName}
              initialJoinResponse={route.prejoined}
              streamMode={route.streamMode}
              authLoading={authLoading}
              authUserId={user?.id ?? null}
              defaultMuted={preferences.viewerStartMuted}
              miniBlackHotkey={miniBlackHotkey}
              shortcutMap={shortcutMap}
              onRegisterShortcutHandlers={registerWatchHandlers}
              onOpenAccount={handleOpenAccount}
              onBackHome={handleOpenStreams}
            />
          </Suspense>
        </div>
        {toastBanner}
      </div>
    );
  }

  const activeTab: SidebarTab =
    route.view === 'streams'
      ? 'streams'
      : route.view === 'personalization'
        ? 'personalization'
        : route.view === 'account'
          ? 'account'
          : route.view === 'settings'
            ? 'settings'
            : 'home';

  return (
    <div
      className={`relative min-h-screen bg-[var(--bs-bg)] text-[#F7F7F8] flex flex-col md:flex-row ${
        preferences.uiDensity === 'compact' ? 'text-[14px]' : ''
      }`}
    >
      {backgroundBackdropLayer}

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
        />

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
                incomingRealtimeMessage={incomingRealtimeMessage}
                presenceUpdates={presenceUpdates}
                friendsRefreshKey={friendsRefreshKey}
                onChangePresenceStatus={handlePresenceStatusChange}
                onToggleMutePeer={handleToggleMutePeer}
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
                overlayHotkey={overlayHotkey}
                miniBlackHotkey={miniBlackHotkey}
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
                onChangeOverlayHotkey={handleChangeOverlayHotkey}
                onChangeMiniBlackHotkey={handleChangeMiniBlackHotkey}
                onResetMiniBlackHotkey={handleResetMiniBlackHotkey}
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
            <span className="bs-brand-wordmark font-display font-semibold tracking-tight text-white/90 inline-flex items-center">
              {activeAnimeTheme ? (
                <AnimeBrandLogo theme={activeAnimeTheme} size="footer" />
              ) : (
                <>
                  <span className="bs-brand-black">BLACK</span>{' '}
                  <span className="bs-brand-stream text-[var(--bs-accent-bright)]">STREAM</span>
                </>
              )}
            </span>
            <span>Transmissão de baixa latência via WebRTC</span>
          </div>
        </footer>
      </div>

      {notificationsOpen && (
        <Suspense fallback={null}>
          <NotificationsCenterModal
            open={notificationsOpen}
            isAuthenticated={Boolean(user)}
            notifications={notifications}
            unreadCount={unreadNotificationsCount}
            settings={notificationSettings}
            friends={friendsForNotifications}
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
