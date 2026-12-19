export interface OverlayHotkeyConfig {
  code: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  label: string;
}

export interface ShortcutRegistrationResult {
  id?: string;
  ok: boolean;
  accelerator: string;
  error?: string;
}

export interface ElectronOverlaySyncState {
  live: boolean;
  connecting?: boolean;
  title?: string;
  quality?: string;
  supportedQualities?: string[];
  fps?: number;
  supportedFps?: number[];
  manualBitrateMbps?: number | null;
  autoBitrateBps?: number;
  minManualBitrateMbps?: number;
  maxManualBitrateMbps?: number;
  currentBitrateBps?: number | null;
  audioBitrateKbps?: number;
  selectedSourceId?: string | null;
  selectedSourceName?: string | null;
  selectedSourceKind?: 'window' | 'screen' | null;
  shareAudio?: boolean;
  isUpdatingSettings?: boolean;
  currentFps?: number | null;
  currentResolution?: string;
  hasAudioTrack?: boolean;
  outgoingAudioMuted?: boolean;
  outgoingAudioVolume?: number;
  hotkeyLabel?: string;
  confirmingStop?: boolean;
  isAuthenticated?: boolean;
  userName?: string | null;
  selectedMode?: 'friends' | 'guest-private';
  activeMode?: 'friends' | 'guest-private';
  inviteCode?: string | null;
  viewerCount?: number;
  audioNotice?: string | null;
  statusMessage?: string | null;
}

import type {
  MiniBlackActiveTab,
  MiniBlackAvailableStream,
  MiniBlackFriendEntry,
  MiniBlackWindowMode,
} from './miniBlackState';
import type { MiniBlackQualityValue } from '../components/MiniBlackDocumentPip';
import type { ShortcutBinding } from './shortcuts';

export interface ElectronMiniBlackWindowStatePayload {
  visible: boolean;
  windowMode: MiniBlackWindowMode;
  bounds?: {
    width: number;
    height: number;
  };
  scaleFactor?: number;
}

export interface MiniBlackBinaryFramePacket {
  bytes: Uint8Array;
  mimeType: 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  capturedAt: number;
  encodeMs: number;
  targetFps: number;
  sequence: number;
}

export interface MiniBlackPipelineTelemetry {
  sourceWidth: number;
  sourceHeight: number;
  deliveredWidth: number;
  deliveredHeight: number;
  deliveredFps: number;
  targetFps: number;
  encodeMs: number;
  format: string;
  transport: 'binary-canvas' | 'dataurl-img';
  droppedFrames: number;
}

export interface ElectronMiniBlackSyncState {
  active: boolean;
  focusWindow?: boolean;
  windowMode?: MiniBlackWindowMode;
  activeTab?: MiniBlackActiveTab;
  hasWatchSession?: boolean;
  roomName?: string | null;
  title?: string;
  hostName?: string | null;
  hotkeyLabel?: string;
  returnHotkeyLabel?: string;
  miniBlackToggleRegisteredGlobally?: boolean;
  shortcutBindings?: {
    miniBlackToggle?: ShortcutBinding;
    miniBlackReturn?: ShortcutBinding;
    playerPlayPause?: ShortcutBinding;
    playerMuteToggle?: ShortcutBinding;
    playerFullscreen?: ShortcutBinding;
  };
  muted?: boolean;
  volume?: number;
  localPaused?: boolean;
  canPlaybackAudio?: boolean;
  hasAudioTrack?: boolean;
  selectedQuality?: MiniBlackQualityValue;
  availableQualities?: Array<{ value: MiniBlackQualityValue; label: string }>;
  resolutionText?: string;
  fpsText?: string;
  pipelineStats?: MiniBlackPipelineTelemetry | null;
  connectionState?: 'connected' | 'connecting' | 'reconnecting' | 'disconnected' | 'ended';
  connectionLabel?: string;
  isReconnecting?: boolean;
  endedReason?: string | null;
  isOwnBroadcastLive?: boolean;
  ownBroadcastTitle?: string | null;
  broadcast?: ElectronOverlaySyncState | null;
  isAuthenticated?: boolean;
  streamsLoading?: boolean;
  friends?: MiniBlackFriendEntry[];
  extraLiveStreams?: MiniBlackAvailableStream[];
  liveStreamsCount?: number;
  statusNotice?: string | null;
}

import type { RawDesktopSource } from './windowSourceStability';
import type { WindowSelectionMatchKind } from './diagnosticsRegistry';

export interface DesktopSelectionResolutionPayload {
  timestamp: number;
  requestedSourceId: string | null;
  requestedKind: 'window' | 'screen' | 'browser' | 'unknown';
  requestedName: string | null;
  processHint?: string | null;
  matchedSourceId: string | null;
  matchedKind: 'window' | 'screen' | 'browser' | 'unknown' | null;
  matchedBy: WindowSelectionMatchKind;
  matchAttempts?: number | null;
  durationMs?: number | null;
  fallbackToScreenOccurred: boolean;
  error: string | null;
}

export interface DesktopThumbnailsBatchResult {
  items: Array<{
    id: string;
    kind: 'window' | 'screen';
    thumbnailDataUrl: string | null;
    appIconDataUrl: string | null;
  }>;
  durationMs: number;
  timedOut: boolean;
  failedCount: number;
  error: string | null;
}

export interface BlackStreamDesktopBridge {
  isElectronDesktop?: boolean;
  platform?: string;
  isWindowsDesktop?: boolean;
  isDesktopOverlaySupported?: boolean;
  registerOverlayShortcut?: (
    accelerator: string,
    onTrigger: () => void,
  ) =>
    | Promise<ShortcutRegistrationResult>
    | ShortcutRegistrationResult
    | (() => void)
    | void;
  unregisterOverlayShortcut?: () => void;
  toggleAlwaysOnTopOverlay?: (visible: boolean) => void;
  onOverlayVisibilityChanged?: (cb: (visible: boolean) => void) => () => void;
  syncGlobalShortcuts?: (
    items: Array<{ id: string; accelerator: string }>,
  ) => Promise<Record<string, ShortcutRegistrationResult>>;
  unregisterAllGlobalShortcuts?: () => void;
  onGlobalShortcutTriggered?: (
    cb: (actionId: string) => void,
  ) => () => void;
  updateElectronOverlayState?: (state: ElectronOverlaySyncState) => void;
  onElectronOverlayCommand?: (
    cb: (cmd: { type: string; payload?: unknown }) => void,
  ) => () => void;
  sendElectronOverlayCommand?: (cmd: {
    type: string;
    payload?: unknown;
  }) => void;
  onElectronOverlayState?: (
    cb: (state: ElectronOverlaySyncState) => void,
  ) => () => void;
  toggleElectronMiniBlack?: (state: ElectronMiniBlackSyncState) => void;
  sendElectronMiniBlackFrame?: (dataUrl: string) => void;
  sendElectronMiniBlackFrameBinary?: (packet: MiniBlackBinaryFramePacket) => void;
  onElectronMiniBlackState?: (
    cb: (state: ElectronMiniBlackSyncState) => void,
  ) => () => void;
  onElectronMiniBlackFrame?: (cb: (dataUrl: string) => void) => () => void;
  onElectronMiniBlackFrameBinary?: (
    cb: (packet: MiniBlackBinaryFramePacket) => void,
  ) => () => void;
  sendElectronMiniBlackCommand?: (cmd: {
    type: string;
    payload?: unknown;
  }) => void;
  onElectronMiniBlackCommand?: (
    cb: (cmd: { type: string; payload?: unknown }) => void,
  ) => () => void;
  onElectronMiniBlackWindowState?: (
    cb: (state: ElectronMiniBlackWindowStatePayload) => void,
  ) => () => void;
  getMiniBlackState?: () => Promise<ElectronMiniBlackSyncState | null>;
  notifyMiniBlackReady?: () => void;
  onElectronMiniBlackReady?: (cb: () => void) => () => void;
  sendElectronMiniBlackFrameAck?: (sequence?: number) => void;
  onElectronMiniBlackFrameAck?: (cb: (sequence?: number) => void) => () => void;
  listDesktopSources?: (options?: {
    includeThumbnails?: boolean;
    includeIcons?: boolean;
    timeoutMs?: number;
  }) => Promise<RawDesktopSource[]>;
  fetchDesktopSourceThumbnails?: (options?: {
    sourceIds?: string[];
    timeoutMs?: number;
  }) => Promise<DesktopThumbnailsBatchResult>;
  selectDesktopSource?: (payload: {
    sourceId: string;
    sourceName?: string;
    sourceKind?: 'window' | 'screen';
    processHint?: string | null;
    includeAudio?: boolean;
    audioMode?: 'app-exclusive' | 'screen-mixer' | 'muted' | null;
  }) => Promise<{ ok: boolean }>;
  onDesktopSelectionResolved?: (
    cb: (payload: DesktopSelectionResolutionPayload) => void,
  ) => () => void;
  isDesktopSmartAudioSupported?: boolean;
  getWindowsAudioCapabilities?: () => Promise<DesktopWindowsAudioCapabilities>;
  listWindowsAudioApps?: () => Promise<{
    ok: boolean;
    capabilities: DesktopWindowsAudioCapabilities;
    apps: DesktopWindowsAudioAppSession[];
  }>;
  resolveWindowsWindowProcess?: (payload: {
    hwnd?: number;
    sourceId?: string;
    sourceName?: string;
    processHint?: string | null;
  }) => Promise<DesktopWindowsWindowProcessResolution>;
  startWindowsAudioSession?: (config: {
    mode: 'app-exclusive' | 'screen-mixer' | 'muted';
    hwnd?: number;
    pid?: number;
    sourceId?: string;
    sourceName?: string;
    processName?: string;
    processHint?: string | null;
    displayName?: string;
    muted?: boolean;
    volume?: number;
    selectedApps?: DesktopWindowsAudioMixerSelection[];
  }) => Promise<{
    ok: boolean;
    error?: string;
    state: DesktopWindowsAudioState;
  }>;
  updateWindowsAudioMixer?: (update: {
    muted?: boolean;
    volume?: number;
    apps?: DesktopWindowsAudioMixerSelection[];
  }) => Promise<{
    ok: boolean;
    error?: string;
    state: DesktopWindowsAudioState | null;
  }>;
  stopWindowsAudioSession?: () => Promise<{
    ok: boolean;
    state: DesktopWindowsAudioState | null;
  }>;
  onWindowsAudioPcm?: (
    cb: (packet: DesktopWindowsAudioPcmPacket) => void,
  ) => () => void;
  onWindowsAudioState?: (
    cb: (state: DesktopWindowsAudioState) => void,
  ) => () => void;
  isDesktopOAuthSupported?: boolean;
  isDesktopUpdaterSupported?: boolean;
  isDesktopTraySupported?: boolean;
  isDesktopPerformanceEngineSupported?: boolean;
  apiBaseUrl?: string | null;
  publicConfig?: {
    apiBaseUrl?: string | null;
    supabaseUrl?: string;
    supabasePublishableKey?: string;
  } | null;
  refreshDesktopPublicConfig?: () => Promise<{
    apiBaseUrl?: string | null;
    supabaseUrl?: string;
    supabasePublishableKey?: string;
    supabaseConfigured?: boolean;
  }>;
  getDesktopRuntimeInfo?: () => Promise<{
    appName: string;
    appVersion: string;
    isPackaged: boolean;
    mode: string;
    platform: string;
    apiBaseUrl: string | null;
    supabaseConfigured?: boolean;
    isUpdaterSupported?: boolean;
  }>;
  startDesktopOAuthSession?: () => Promise<{
    ok: boolean;
    redirectTo?: string;
    port?: number | null;
    mode?: 'loopback' | 'protocol';
    error?: string;
  }>;
  cancelDesktopOAuthSession?: () => Promise<{ ok: boolean }>;
  ackDesktopOAuthCallback?: (code?: string) => Promise<{ ok: boolean }>;
  proxyDesktopApiFetch?: (payload: {
    path: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }) => Promise<{
    ok: boolean;
    status: number;
    statusText: string;
    headers: Array<[string, string]>;
    bodyText: string;
  }>;
  clearDesktopApiCookies?: () => Promise<{ ok: boolean }>;
  openExternalOAuthUrl?: (
    url: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  onDesktopOAuthCallback?: (
    cb: (payload: {
      code?: string;
      flowId?: string;
      error?: string;
      errorDescription?: string;
      source?: string;
    }) => void,
  ) => () => void;
  consumePendingDesktopOAuthCallback?: () => Promise<{
    code?: string;
    flowId?: string;
    error?: string;
    errorDescription?: string;
    source?: string;
  } | null>;
  getUpdaterState?: () => Promise<DesktopUpdaterState>;
  checkForDesktopUpdates?: () => Promise<DesktopUpdaterActionResult>;
  downloadDesktopUpdate?: () => Promise<DesktopUpdaterActionResult>;
  deferDesktopUpdate?: () => Promise<DesktopUpdaterActionResult>;
  installDesktopUpdateAndRestart?: () => Promise<DesktopUpdaterActionResult>;
  openDesktopManualUpdateDownload?: () => Promise<DesktopUpdaterActionResult>;
  onDesktopUpdaterState?: (
    cb: (state: DesktopUpdaterState) => void,
  ) => () => void;
  getDesktopSettings?: () => Promise<{
    settings: {
      launchAtLogin: boolean;
      startMinimized: boolean;
      closeToTray: boolean;
      minimizeToTray: boolean;
    };
    supportsLoginItem: boolean;
    isPackaged: boolean;
    platform: string;
    startupStatus?: {
      registered: boolean;
      disabledByWindows: boolean;
      registryCommand: string | null;
      matchesExpected: boolean;
    } | null;
  }>;
  updateDesktopSettings?: (patch: {
    launchAtLogin?: boolean;
    startMinimized?: boolean;
    closeToTray?: boolean;
    minimizeToTray?: boolean;
  }) => Promise<{
    ok: boolean;
    settings: {
      launchAtLogin: boolean;
      startMinimized: boolean;
      closeToTray: boolean;
      minimizeToTray: boolean;
    };
    supportsLoginItem: boolean;
    isPackaged: boolean;
    loginItemApplied?: boolean;
    loginItemVerified?: boolean;
    disabledByWindows?: boolean;
    error?: string | null;
  }>;
  getDesktopPerformanceTelemetry?: () => Promise<DesktopSystemTelemetryPayload>;
  setDesktopCaptureEngine?: (captureEngine: 'wgc' | 'dxgi') => Promise<{
    ok: boolean;
    configured: 'wgc' | 'dxgi';
    activeAtLaunch: 'wgc' | 'dxgi';
    activeBackendLabel: string;
    requiresRestart: boolean;
  }>;
  setDesktopGpuPreference?: (
    gpuPreference: 'auto' | 'dedicated' | 'integrated' | 'cpu',
  ) => Promise<{
    ok: boolean;
    configured: 'auto' | 'dedicated' | 'integrated' | 'cpu';
    activeAtLaunch: 'auto' | 'dedicated' | 'integrated' | 'cpu';
    effectiveTargetMode: 'dedicated' | 'integrated' | 'cpu';
    launchSwitchesProjected?: string[];
    requiresRestart: boolean;
  }>;
  getExperimentalNativeEngineStatus?: () => Promise<{
    ok: boolean;
    enabled: boolean;
    defaultEnabled: boolean;
    running: boolean;
    fallbackEngine: string;
    audioMode: string;
    tlsBackend?: string;
    tlsStack?: string;
    opusEnabled?: boolean;
    libdatachannelVersion: string;
    preferredCaptureApi: 'dxgi' | 'wgc-window';
    probe: {
      supported: boolean;
      available: boolean;
      binaryPath: string;
      reason: string;
      tlsBackend?: string;
      tlsStack?: string;
      opusEnabled?: boolean;
      audioMode?: string;
      libdatachannelVersion?: string;
    };
    activeSession?: Record<string, unknown> | null;
    diagnostics?: Record<string, unknown> | null;
  }>;
  setExperimentalNativeEngineEnabled?: (payload: {
    enabled: boolean;
    preferredCaptureApi?: 'dxgi' | 'wgc-window';
  }) => Promise<{
    ok: boolean;
    enabled: boolean;
    running: boolean;
    fallbackEngine: string;
    audioMode: string;
    tlsBackend?: string;
    tlsStack?: string;
    opusEnabled?: boolean;
    libdatachannelVersion?: string;
    preferredCaptureApi: 'dxgi' | 'wgc-window';
    probe: {
      supported: boolean;
      available: boolean;
      binaryPath: string;
      reason: string;
      tlsBackend?: string;
      tlsStack?: string;
      opusEnabled?: boolean;
      audioMode?: string;
      libdatachannelVersion?: string;
    };
  }>;
  startExperimentalNativeEngineSession?: (config: Record<string, unknown>) => Promise<{
    ok: boolean;
    fallbackToChromium?: boolean;
    error?: string;
    runtimeInfo?: Record<string, unknown> | null;
    tlsBackend?: string;
    tlsLibraryVersion?: string | null;
    audioActive?: boolean;
    audioMode?: string;
    audioBitrateKbps?: number;
  }>;
  sendExperimentalNativeEngineSignal?: (envelope: Record<string, unknown>) => Promise<{
    ok: boolean;
    error?: string;
  }>;
  setExperimentalNativeEngineAudioControl?: (patch: {
    volume?: number;
    muted?: boolean;
  }) => Promise<{
    ok: boolean;
    volume?: number;
    muted?: boolean;
    error?: string;
  }>;
  setExperimentalNativeEngineBitrate?: (bitrateMbps: number) => Promise<{
    ok: boolean;
    bitrateMbps?: number;
    error?: string;
  }>;
  getExperimentalNativeEngineStats?: () => Promise<{
    ok: boolean;
    running: boolean;
    stats: Record<string, unknown> | null;
    diagnostics: Record<string, unknown> | null;
  }>;
  stopExperimentalNativeEngineSession?: () => Promise<{
    ok: boolean;
    running: boolean;
    fallbackEngine: string;
  }>;
  onExperimentalNativeEngineEvent?: (cb: (payload: Record<string, unknown>) => void) => () => void;
  relaunchDesktopApp?: () => Promise<{ ok: boolean; error?: string }>;
  openMainWindow?: (targetView?: string) => void;
  setDesktopLiveState?: (isLive: boolean) => void;
  setActiveDesktopBroadcastSession?: (
    payload: {
      roomName: string;
      hostSecret: string;
      streamMode: 'friends' | 'guest-private';
      guestSessionToken?: string | null;
      authToken?: string | null;
    } | null,
  ) => void;
  endDesktopBroadcastSession?: (payload?: {
    roomName: string;
    hostSecret: string;
    streamMode: 'friends' | 'guest-private';
    guestSessionToken?: string | null;
    authToken?: string | null;
  } | null) => Promise<{
    ok: boolean;
    alreadyEnded?: boolean;
    status?: number;
    error?: string | null;
  }>;
  setDesktopActivityState?: (payload: {
    state?: 'idle' | 'broadcasting' | 'watching' | 'minimized-tray';
    miniTelaPlaying?: boolean;
    diagnosticsExpanded?: boolean;
  }) => void;
  getDesktopResourceState?: () => Promise<DesktopResourcePolicyPayload>;
  onDesktopPowerState?: (
    cb: (state: DesktopResourcePolicyPayload) => void,
  ) => () => void;
  copyTextToClipboard?: (text: string) => Promise<{ ok: boolean }>;
  onDesktopShellCommand?: (
    cb: (cmd: { type: string; view?: string; payload?: unknown }) => void,
  ) => () => void;
}

export interface DesktopResourcePolicyPayload {
  effectiveState: 'idle' | 'broadcasting' | 'watching' | 'minimized-tray';
  activityState: 'idle' | 'broadcasting' | 'watching' | 'minimized-tray';
  mainWindowPowerState: 'active' | 'unfocused' | 'hidden';
  miniTelaVisible: boolean;
  miniTelaPlaying: boolean;
  overlayVisible: boolean;
  isStreamActive: boolean;
  mainWindowBackgroundThrottling: boolean;
  miniTelaBackgroundThrottling: boolean;
  overlayBackgroundThrottling: boolean;
  powerSaveBlockerActive: boolean;
  pauseAnimations: boolean;
  pauseLocalPreview: boolean;
  telemetryIntervalMs: number;
  lazyWindowsEnabled: boolean;
  updatedAt: number;
}

export type DesktopUpdaterStatus =
  | 'idle'
  | 'unsupported'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'error';

export interface DesktopUpdaterProgress {
  percent: number;
  bytesPerSecond: number;
  transferred: number;
  total: number;
}

export interface DesktopUpdaterState {
  supported: boolean;
  channelConfigured: boolean;
  providerLabel: string;
  deliveryMode?: 'electron-updater' | 'github-installer-fallback';
  status: DesktopUpdaterStatus;
  currentVersion: string;
  availableVersion: string | null;
  releaseDate: string | null;
  releaseNotes: string | null;
  manualDownloadUrl?: string | null;
  releasePageUrl?: string | null;
  progress: DesktopUpdaterProgress | null;
  deferred: boolean;
  lastCheckedAt: number | null;
  error: string | null;
  manualTrigger: boolean;
}

export interface DesktopUpdaterActionResult {
  ok: boolean;
  state: DesktopUpdaterState;
  error?: string;
}

export interface DesktopDetectedGpuAdapter {
  id: string;
  adapterIndex: number;
  name: string;
  vendor: 'amd' | 'nvidia' | 'intel' | 'apple' | 'unknown';
  vendorId: number | null;
  deviceId: number | null;
  kind: 'dedicated' | 'integrated' | 'software';
  driverVersion: string | null;
  vramMb: number | null;
  vramUsageMb: number | null;
  vramBudgetMb: number | null;
  vramUsagePercent: number | null;
  d3d11Ready: boolean;
  d3d11FeatureLevel: string | null;
  activeInElectron: boolean;
  attachedDisplayCount: number;
  attachedDisplays: Array<{
    deviceName: string;
    width: number;
    height: number;
    refreshRateHz: number;
    attachedToDesktop: boolean;
  }>;
  encoderFamily: string;
  encodeCapabilities: {
    h264: boolean;
    hevc: boolean;
    av1: boolean;
    vp9: boolean;
    supported: boolean;
    verifiedByMft: boolean;
    incompatibleReason: string | null;
  };
  decodeCapabilities: {
    h264: boolean;
    hevc: boolean;
    av1: boolean;
    vp9: boolean;
    supported: boolean;
  };
  priorityScore: number;
}

export interface DesktopGpuSelectionState {
  preference: 'auto' | 'dedicated' | 'integrated' | 'cpu';
  activePreferenceAtLaunch: 'auto' | 'dedicated' | 'integrated' | 'cpu';
  effectiveTargetMode: 'dedicated' | 'integrated' | 'cpu';
  recommendedGpuId: string | null;
  recommendedGpuName: string | null;
  selectedGpuId: string | null;
  selectedGpuName: string | null;
  selectedGpuKind: 'dedicated' | 'integrated' | 'software' | 'cpu';
  selectedEncoderFamily: string;
  activeElectronGpuId: string | null;
  activeElectronGpuName: string | null;
  activeElectronGpuKind: 'dedicated' | 'integrated' | 'software' | 'unknown';
  captureGpuId: string | null;
  captureGpuName: string | null;
  captureGpuKind: 'dedicated' | 'integrated' | 'software' | 'unknown';
  hasHybridMultiGpu: boolean;
  dedicatedGpuAvailable: boolean;
  dedicatedGpuCompatible: boolean;
  dedicatedGpuName: string | null;
  integratedGpuAvailable: boolean;
  integratedGpuCompatible: boolean;
  integratedGpuName: string | null;
  gpuMismatchDetected: boolean;
  crossAdapterCopyLikely?: boolean;
  vramContentionRisk?: 'high' | 'moderate' | 'low' | 'unknown';
  gpuEngineMetrics?: {
    threeDPercent: number | null;
    videoEncodePercent: number | null;
    copyPercent: number | null;
    status: 'unavailable' | 'measured';
    reason: string;
  } | null;
  hybridGuidance?: string | null;
  chromiumGpuControlDisclosure?: string | null;
  requiresRestart: boolean;
  launchSwitchesApplied: string[];
  fallbackReason: string | null;
}

export interface DesktopSystemTelemetryPayload {
  collectedAt: number;
  platform: string;
  isWindowsDesktop: boolean;
  electronVersion: string | null;
  chromiumVersion: string | null;
  captureEngine: {
    configured: 'wgc' | 'dxgi';
    activeAtLaunch: 'wgc' | 'dxgi';
    activeBackendLabel: string;
    requiresRestart: boolean;
  };
  gpu: {
    vendor: 'amd' | 'nvidia' | 'intel' | 'apple' | 'unknown';
    renderer: string;
    driverVersion: string | null;
    hardwareEncoderFamily: string;
    videoEncodeStatus: string;
    videoDecodeStatus: string;
    hardwareEncodeAvailable: boolean;
    supportsAv1HardwareHint: boolean;
    supportsHevcHardwareHint: boolean;
    gpuCount: number;
    glRenderer?: string | null;
    vramMb?: number | null;
    vramUsageMb?: number | null;
    vramBudgetMb?: number | null;
    vramUsagePercent?: number | null;
    d3d11FeatureLevel?: string | null;
    adapters?: DesktopDetectedGpuAdapter[];
    selection?: DesktopGpuSelectionState | null;
    nativeVideoProbe?: {
      nativeModuleLoaded: boolean;
      dxgiReady: boolean;
      d3d11Ready: boolean;
      mediaFoundationReady: boolean;
      hwEncoders: {
        h264: boolean;
        hevc: boolean;
        av1: boolean;
        vp9: boolean;
        names: string[];
      } | null;
      hwDecoders: {
        h264: boolean;
        hevc: boolean;
        av1: boolean;
        vp9: boolean;
      } | null;
      fallbackReason: string | null;
    };
  };
  displays: {
    count: number;
    maxWidth: number;
    maxHeight: number;
    maxRefreshRateHz: number;
    items: Array<{
      id: string;
      label: string;
      width: number;
      height: number;
      scaleFactor: number;
      refreshRateHz: number;
      internal: boolean;
    }>;
  };
  cpu: {
    model: string;
    cores: number;
    appCpuPercent: number;
    gpuProcessCpuPercent: number;
    browserProcessCpuPercent: number;
    rendererProcessCpuPercent: number;
    memoryWorkingSetMb: number;
    totalMemoryGb: number;
    freeMemoryGb: number;
  };
  resourcePolicy?: DesktopResourcePolicyPayload | null;
}

export type DesktopWindowsAudioMode = 'app-exclusive' | 'screen-mixer' | 'muted';

export interface DesktopWindowsAudioCapabilities {
  supported: boolean;
  platform: string;
  nativeModuleLoaded: boolean;
  processLoopbackSupported: boolean;
  microphoneCaptureAllowed: boolean;
  systemLoopbackFallbackAllowed: boolean;
  windowsBuild: number | null;
  reason: string | null;
}

export interface DesktopWindowsAudioAppSession {
  appKey: string;
  pid: number;
  pids: number[];
  processName: string;
  displayName: string;
  isPlaying: boolean;
  peakLevel: number;
  state: string;
  isSharedProcess: boolean;
  sharedProcessWarning: string | null;
}

export interface DesktopWindowsAudioMixerSelection {
  appKey: string;
  pid?: number | null;
  pids?: number[];
  processName: string;
  displayName: string;
  enabled: boolean;
  muted: boolean;
  volume: number;
  status?: string;
  peakLevel?: number;
  isSharedProcess?: boolean;
}

export interface DesktopWindowsWindowProcessResolution {
  ok: boolean;
  hwnd?: number | null;
  pid?: number | null;
  processName?: string | null;
  displayName?: string | null;
  appKey?: string | null;
  isSharedProcess?: boolean;
  sharedProcessWarning?: string | null;
  resolvedBy?: string;
  error?: string;
}

export interface DesktopWindowsAudioState {
  mode: DesktopWindowsAudioMode;
  status:
    | 'idle'
    | 'active'
    | 'waiting-audio'
    | 'process-exited'
    | 'unsupported'
    | 'error';
  capabilities: DesktopWindowsAudioCapabilities;
  notice: string | null;
  errorCode: string | null;
  sharedProcessWarning: string | null;
  targetApp: {
    appKey: string;
    pid: number;
    processName: string;
    displayName: string;
    isSharedProcess: boolean;
  } | null;
  selectedApps: DesktopWindowsAudioMixerSelection[];
  availableApps: DesktopWindowsAudioAppSession[];
  activeCapturePids: number[];
  sampleRate: number;
  channels: number;
  allowSystemLoopbackFallback: boolean;
  capturesMicrophone: boolean;
}

export interface DesktopWindowsAudioPcmPacket {
  sequence: number;
  sampleRate: number;
  channels: number;
  frames: number;
  peakLeft: number;
  peakRight: number;
  activeSourceCount: number;
  pcmBuffer: ArrayBuffer | Uint8Array | Float32Array;
}

declare global {
  interface Window {
    blackStreamDesktop?: BlackStreamDesktopBridge;
  }
}

export function toElectronAccelerator(
  cfg: Pick<OverlayHotkeyConfig, 'ctrlKey' | 'altKey' | 'shiftKey' | 'key' | 'code'>,
): string {
  const parts: string[] = [];
  if (cfg.ctrlKey) parts.push('CommandOrControl');
  if (cfg.altKey) parts.push('Alt');
  if (cfg.shiftKey) parts.push('Shift');

  let mainKey = cfg.key;
  if (/^F\d{1,2}$/i.test(cfg.code)) {
    mainKey = cfg.code.toUpperCase();
  } else if (cfg.code.startsWith('Key') && cfg.code.length === 4) {
    mainKey = cfg.code.slice(3).toUpperCase();
  } else if (cfg.code.startsWith('Digit') && cfg.code.length === 6) {
    mainKey = cfg.code.slice(5);
  } else if (mainKey === ' ') {
    mainKey = 'Space';
  } else if (mainKey.length === 1) {
    mainKey = mainKey.toUpperCase();
  }

  parts.push(mainKey);
  return parts.join('+');
}

const STORAGE_KEY = 'black_stream_overlay_hotkey_v1';

export const DEFAULT_OVERLAY_HOTKEY: OverlayHotkeyConfig = {
  code: 'F10',
  key: 'F10',
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  label: 'F10',
};

const MODIFIER_ONLY_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'ShiftLeft',
  'ShiftRight',
  'MetaLeft',
  'MetaRight',
]);

export function formatOverlayHotkeyLabel(
  cfg: Pick<OverlayHotkeyConfig, 'ctrlKey' | 'altKey' | 'shiftKey' | 'key' | 'code'>,
): string {
  const parts: string[] = [];
  if (cfg.ctrlKey) parts.push('Ctrl');
  if (cfg.altKey) parts.push('Alt');
  if (cfg.shiftKey) parts.push('Shift');

  let mainKey = cfg.key;
  if (/^F\d{1,2}$/i.test(cfg.code)) {
    mainKey = cfg.code.toUpperCase();
  } else if (cfg.code.startsWith('Key') && cfg.code.length === 4) {
    mainKey = cfg.code.slice(3).toUpperCase();
  } else if (cfg.code.startsWith('Digit') && cfg.code.length === 6) {
    mainKey = cfg.code.slice(5);
  } else if (mainKey === ' ') {
    mainKey = 'Espaço';
  } else if (mainKey.length === 1) {
    mainKey = mainKey.toUpperCase();
  }

  parts.push(mainKey);
  return parts.join('+');
}

export function buildOverlayHotkeyFromEvent(
  e: KeyboardEvent,
): OverlayHotkeyConfig | null {
  if (MODIFIER_ONLY_CODES.has(e.code)) return null;
  if (e.key === 'Escape' || e.key === 'Tab' || e.key === 'Enter') return null;

  const isFunctionKey = /^F\d{1,2}$/i.test(e.code) || /^F\d{1,2}$/i.test(e.key);
  const hasModifier = e.ctrlKey || e.altKey;
  if (!isFunctionKey && !hasModifier) {
    return null;
  }

  const normalized: OverlayHotkeyConfig = {
    code: e.code || e.key,
    key: e.key,
    ctrlKey: Boolean(e.ctrlKey),
    altKey: Boolean(e.altKey),
    shiftKey: Boolean(e.shiftKey),
    label: '',
  };
  normalized.label = formatOverlayHotkeyLabel(normalized);
  return normalized;
}

export function getStoredOverlayHotkey(): OverlayHotkeyConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_OVERLAY_HOTKEY;
    const parsed = JSON.parse(raw) as Partial<OverlayHotkeyConfig>;
    if (
      typeof parsed?.code === 'string' &&
      parsed.code.length > 0 &&
      typeof parsed?.key === 'string' &&
      parsed.key.length > 0
    ) {
      const cfg: OverlayHotkeyConfig = {
        code: parsed.code,
        key: parsed.key,
        ctrlKey: Boolean(parsed.ctrlKey),
        altKey: Boolean(parsed.altKey),
        shiftKey: Boolean(parsed.shiftKey),
        label:
          typeof parsed.label === 'string' && parsed.label
            ? parsed.label
            : '',
      };
      if (!cfg.label) {
        cfg.label = formatOverlayHotkeyLabel(cfg);
      }
      return cfg;
    }
  } catch {
    // Ignore storage failure
  }
  return DEFAULT_OVERLAY_HOTKEY;
}

export function setStoredOverlayHotkey(config: OverlayHotkeyConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage failure
  }
}

export function matchesOverlayHotkey(
  e: KeyboardEvent,
  config: OverlayHotkeyConfig,
): boolean {
  if (e.repeat) return false;
  if (
    Boolean(e.ctrlKey) !== Boolean(config.ctrlKey) ||
    Boolean(e.altKey) !== Boolean(config.altKey) ||
    Boolean(e.shiftKey) !== Boolean(config.shiftKey)
  ) {
    return false;
  }

  if (e.code && config.code && e.code.toLowerCase() === config.code.toLowerCase()) {
    return true;
  }
  return Boolean(e.key && config.key && e.key.toLowerCase() === config.key.toLowerCase());
}

export const MINI_BLACK_HOTKEY_STORAGE_KEY = 'black_stream_mini_black_hotkey_v1';

export const DEFAULT_MINI_BLACK_HOTKEY: OverlayHotkeyConfig = {
  code: 'KeyI',
  key: 'i',
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  label: 'I',
};

const BLOCKED_MINI_BLACK_KEYS = new Set([
  'Escape',
  'Tab',
  'Enter',
  ' ',
  'Spacebar',
  'Backspace',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'ContextMenu',
]);

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => unknown;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.closest === 'function') {
    return Boolean(el.closest('[contenteditable="true"], [role="textbox"]'));
  }
  return false;
}

export function buildMiniBlackHotkeyFromEvent(
  e: KeyboardEvent,
): OverlayHotkeyConfig | null {
  if (MODIFIER_ONLY_CODES.has(e.code)) return null;
  if (e.metaKey) return null;
  if (BLOCKED_MINI_BLACK_KEYS.has(e.key)) return null;

  const isFunctionKey = /^F\d{1,2}$/i.test(e.code) || /^F\d{1,2}$/i.test(e.key);
  const isSimpleAlphaNum =
    (e.code.startsWith('Key') && e.code.length === 4) ||
    (e.code.startsWith('Digit') && e.code.length === 6) ||
    /^[a-zA-Z0-9]$/.test(e.key);
  const hasModifier = e.ctrlKey || e.altKey;

  if (!isFunctionKey && !isSimpleAlphaNum && !hasModifier) {
    return null;
  }

  const normalized: OverlayHotkeyConfig = {
    code: e.code || e.key,
    key: e.key.length === 1 ? e.key.toLowerCase() : e.key,
    ctrlKey: Boolean(e.ctrlKey),
    altKey: Boolean(e.altKey),
    shiftKey: Boolean(e.shiftKey),
    label: '',
  };
  normalized.label = formatOverlayHotkeyLabel(normalized);
  return normalized;
}

export function getStoredMiniBlackHotkey(): OverlayHotkeyConfig {
  try {
    const raw = localStorage.getItem(MINI_BLACK_HOTKEY_STORAGE_KEY);
    if (!raw) return DEFAULT_MINI_BLACK_HOTKEY;
    const parsed = JSON.parse(raw) as Partial<OverlayHotkeyConfig>;
    if (
      typeof parsed?.code === 'string' &&
      parsed.code.length > 0 &&
      typeof parsed?.key === 'string' &&
      parsed.key.length > 0
    ) {
      const cfg: OverlayHotkeyConfig = {
        code: parsed.code,
        key: parsed.key,
        ctrlKey: Boolean(parsed.ctrlKey),
        altKey: Boolean(parsed.altKey),
        shiftKey: Boolean(parsed.shiftKey),
        label:
          typeof parsed.label === 'string' && parsed.label
            ? parsed.label
            : '',
      };
      if (!cfg.label) {
        cfg.label = formatOverlayHotkeyLabel(cfg);
      }
      return cfg;
    }
  } catch {
    // Ignore storage failure
  }
  return DEFAULT_MINI_BLACK_HOTKEY;
}

export function setStoredMiniBlackHotkey(config: OverlayHotkeyConfig): void {
  try {
    localStorage.setItem(MINI_BLACK_HOTKEY_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage failure
  }
}

export function hotkeysConflict(
  a: OverlayHotkeyConfig,
  b: OverlayHotkeyConfig,
): boolean {
  if (
    Boolean(a.ctrlKey) !== Boolean(b.ctrlKey) ||
    Boolean(a.altKey) !== Boolean(b.altKey) ||
    Boolean(a.shiftKey) !== Boolean(b.shiftKey)
  ) {
    return false;
  }
  if (a.code && b.code && a.code.toLowerCase() === b.code.toLowerCase()) {
    return true;
  }
  return Boolean(a.key && b.key && a.key.toLowerCase() === b.key.toLowerCase());
}
