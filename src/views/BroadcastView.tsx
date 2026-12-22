import { DesktopNativeRate, nativeBaseMbps } from '../lib/desktopNativeRate';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ConnectionQuality,
  ConnectionState,
  DefaultReconnectPolicy,
  ParticipantEvent,
  Room,
  RoomEvent,
  Track,
  VideoPreset,
  type LocalAudioTrack,
  type LocalVideoTrack,
  type VideoCodec,
} from 'livekit-client';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Cpu,
  ExternalLink,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Link2,
  Lock,
  Minus,
  Monitor,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Settings,
  Share2,
  ShieldOff,
  SlidersHorizontal,
  Square,
  Tv,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  X,
} from 'lucide-react';
import { DesktopSourcePickerModal } from '../components/DesktopSourcePickerModal';
import { DesktopAudioMixerPanel } from '../components/DesktopAudioMixerPanel';
import {
  DesktopSmartAudioTrackBridge,
  isWindowsSmartAudioEnvironment,
} from '../lib/desktopSmartAudio';
import {
  FloatingControlPanel,
  type FloatingControlPanelHandle,
} from '../components/FloatingControlPanel';
import { InfoTipPopover } from '../components/InfoTipPopover';
import { getDocumentPiPApi } from '../lib/browserCapabilities';
import { syncSupabaseBackendSession } from '../lib/authClient';
import {
  getSupabaseAccessToken,
  isSupabaseConfigured,
} from '../lib/supabaseClient';
import { StableVideoStage } from '../components/StableVideoStage';
import {
  buildWindowUnavailableGuidance,
  type StableDesktopSource,
} from '../lib/windowSourceStability';
import {
  classifyEncoderImplementation,
  classifyOriginBottleneck,
  detectHardwareCapabilities,
  evaluateHardwareEncoderVerification,
  getHardwareModeLabel,
  readLiveEncoderDiagnostics,
  type HardwareCapabilitiesReport,
  type LiveEncoderDiagnostics,
  type PublishCodecPlan,
  type StatsPrevSnapshot,
} from '../lib/hardwareAcceleration';
import { identifyPipelineBottleneck } from '../lib/desktopSmartQualityEngine';
import {
  evaluateDesktopAdaptiveNetworkPlan,
  resolveDesktopSimulcastLayerCap,
} from '../lib/desktopVideoPipeline';
import {
  resolveWebSimulcastLayerCap,
  WebBroadcastPerformanceGuard,
} from '../lib/webStreamOptimization';
import {
  NativeP2PBroadcastSession,
  resolveNativeCaptureTargetFromDesktopSource,
} from '../lib/nativeP2pBroadcastSession';
import {
  BlackNetworkEngine,
  buildBlackHardwareProfileFromReport,
  buildBroadcasterUniversalSnapshot,
  buildTargetedNvencStreamPolicy,
  detectBlackHardwareProfile,
  estimateSceneComplexity,
  isMixedSimulcastImplementation,
  selectUniversalEncoderPlan,
  shouldDeferPerformanceScaleDuringCodecProbe,
  verifyActiveEncoderFromStats,
  type BlackHardwareProfile,
} from '../lib/blackEngine';
import {
  AdaptiveEncoderSessionManager,
  applyPublisherCodecPreferences,
  BroadcasterBitrateController,
  BroadcasterPerformanceProtectionController,
  buildAdaptiveCodecQueue,
  buildScreenShareLayerPlan,
  enforceSenderEncodingPreset,
  evaluateResolutionPreservationStatus,
  optimizePublishCodecPlan,
  resolveBroadcastDegradationPreference,
  resolveLayerQualityForEncoding,
  stopMediaTrackSafely,
  switchActiveScreenShareSource,
  switchLiveKitPublishCodecSafely,
  type AdaptiveCodecCandidate,
  type PerformanceProtectionState,
} from '../lib/streamOptimization';
import type { TrackPublishOptions } from 'livekit-client';
import {
  AdaptiveAudioBitrateController,
  buildDisplayAudioPublishOptions,
  DESKTOP_AUDIO_BITRATE_OPTIONS,
  enforceAudioSenderEncoding,
  loadDesktopAudioBitrateKbps,
  readLiveAudioDiagnostics,
  sanitizeDesktopAudioBitrateKbps,
  saveDesktopAudioBitrateKbps,
  toOriginAudioTelemetry,
  type AudioStatsPrevSnapshot,
  type DesktopAudioBitrateKbps,
  type LiveAudioDiagnostics,
} from '../lib/audioOptimization';
import {
  BROADCASTER_DIAGNOSTIC_HISTORY_CAPACITY,
  BroadcasterDiagnosticHistoryBuffer,
  createBroadcasterDiagnosticSample,
  recordRouteTransition,
  recordStreamLifecycleEvent,
  recordWindowSelectionResolution,
  resolveStreamLifecycleEvents,
  updateBroadcasterDiagnostics,
  type BroadcasterPerformanceProtectionHistoryEvent,
} from '../lib/diagnosticsRegistry';
import {
  ISOLATED_CAPTURE_VARIANTS,
  isUserActivationRequiredError,
  runIsolatedCaptureVariant,
  type CaptureTestVariantProgress,
  type CaptureTestVariantResult,
} from '../lib/captureDiagnosticTest';
import { OutgoingAudioController } from '../lib/outgoingAudioController';
import type {
  DesktopSelectionResolutionPayload,
  DesktopSystemTelemetryPayload,
  DesktopWindowsAudioMixerSelection,
  DesktopWindowsAudioMode,
  DesktopWindowsAudioState,
  ElectronOverlaySyncState,
} from '../lib/overlayHotkey';
import { readConfiguredApiBaseUrl } from '../lib/apiBase';
import {
  getDesktopBridge,
  getPlatformCapabilities,
  isElectronDesktopEnvironment,
} from '../lib/platform';
import { notifyPresenceHeartbeat } from '../lib/presenceHeartbeat';
import type { ShortcutActionId, ShortcutMap } from '../lib/shortcuts';
import {
  applyVideoCaptureConstraints,
  captureExclusiveTabScreen,
  checkDisplayCaptureSupport,
  confirmStreamLive,
  endStreamSession,
  getOrCreateAutoHostName,
  JoinStreamError,
  joinGuestStreamByInvite,
  joinStreamByCode,
  refreshStreamIceCredentials,
  regenerateGuestStreamInvite,
  rejoinStreamSession,
  revokeGuestStreamInvite,
  ScreenCaptureError,
  sendEndStreamBeacon,
  sendStreamHeartbeat,
  StartStreamError,
  startStreamSession,
  type ScreenCaptureResult,
} from '../lib/streamClient';
import {
  computePerPeerBitrateBps,
  P2PRoomSession,
  type P2PSessionTelemetry,
} from '../lib/p2pStreamEngine';
import {
  classifyGameCaptureDiagnosis,
  createBackgroundSafeInterval,
  getPlatformRuntimeTerm,
  StreamStabilityTracker,
  type GameCaptureDiagnosis,
  type StreamStabilitySummary,
} from '../lib/streamStabilityTracker';
import { DEFAULT_BLACK_BOOST_CONFIG } from '../lib/preferences';
import { DesktopLiveDiagnosticsCard } from '../components/DesktopLiveDiagnosticsCard';
import { DesktopPerformancePanel } from '../components/DesktopPerformancePanel';
import {
  buildCodecAccelerationTransparency,
  DEFAULT_DESKTOP_PERFORMANCE_PROFILE,
  loadDesktopPerformanceProfile,
  resolveDesktopCodecForActiveGpu,
  resolveDesktopEffectiveGpuInfo,
  resolveEffectiveDesktopHardwareMode,
  saveDesktopPerformanceProfile,
} from '../lib/desktopPerformanceEngine';
import {
  ChromiumPipelineBenchmarkRecorder,
  chromiumBenchmarkReportToCsv,
  type ChromiumBenchmarkReport,
} from '../lib/chromiumPipelineBenchmark';
import { getStoredGuestStreamSessionToken } from '../lib/streamDirectory';
import {
  formatStreamQualityLabel,
  getBitrateForPreset,
  MAX_DESKTOP_MANUAL_BITRATE_MBPS,
  MAX_MANUAL_BITRATE_MBPS,
  MIN_MANUAL_BITRATE_MBPS,
  QUALITY_PRESETS,
  resolveTargetBitrateBps,
  type AdaptiveEncoderObservability,
  type BlackBoostConfig,
  type BlackBoostTelemetry,
  type ConnectedStreamViewer,
  type DesktopCodecPreference,
  type DesktopPerformanceProfile,
  type HardwareAccelerationMode,
  type JoinStreamResponse,
  type OriginEncoderTelemetry,
  type P2PConnectionPath,
  type P2PSignalingBootstrap,
  type PublicStream,
  type StreamFps,
  type StreamMode,
  type StreamQuality,
  type StreamTransportReason,
} from '../shared/types';

interface BroadcastViewProps {
  hwMode?: HardwareAccelerationMode;
  hwCapabilities?: HardwareCapabilitiesReport | null;
  shortcutMap?: ShortcutMap;
  blackBoostConfig?: BlackBoostConfig;
  autoOpenFloatingPanel?: boolean;
  showPreLivePreview?: boolean;
  isAuthenticated?: boolean;
  authLoading?: boolean;
  userName?: string;
  initialBroadcastMode?: StreamMode;
  externalStartRequest?: {
    mode: StreamMode;
    autoStart: boolean;
    nonce: number;
    silentDesktopStart?: boolean;
    sourceId?: string | null;
    sourceName?: string | null;
    sourceKind?: 'window' | 'screen' | null;
    processHint?: string | null;
    shareAudio?: boolean;
  } | null;
  onExternalStartRequestConsumed?: (nonce: number) => void;
  compactMode?: boolean;
  hasActiveWatchSession?: boolean;
  activeWatchRoomName?: string | null;
  liveAvailableStreams?: PublicStream[];
  onBroadcastModeChange?: (mode: StreamMode) => void;
  onPublishMetaChange?: (info: {
    isLive: boolean;
    roomName: string | null;
    title: string | null;
    streamMode: StreamMode;
  }) => void;
  onBrowseStreams?: () => void;
  onWatchStream?: (
    roomName: string,
    prejoined?: JoinStreamResponse,
    streamMode?: StreamMode,
  ) => void;
  onOpenAccount?: () => void;
  onGuestStreamCreated?: () => void;
  onRefreshCapabilities?: () => Promise<HardwareCapabilitiesReport>;
  onChangeHardwareMode?: (mode: HardwareAccelerationMode) => void;
  onOpenSettings?: () => void;
  onRegisterShortcutHandlers?: (
    handlers: Partial<Record<ShortcutActionId, () => void>>,
  ) => void;
  onLiveStatusChange?: (isLive: boolean) => void;
  onBroadcastSnapshotChange?: (snapshot: ElectronOverlaySyncState) => void;
  onBackHome: () => void;
}

type BroadcastPhase = 'setup' | 'connecting' | 'live' | 'ended';

const QUALITIES: StreamQuality[] = ['480p', '720p', '1080p', '1440p'];
// 120 FPS internal pipeline support is preserved for future work; Desktop max selectable FPS is 90.
const FPS_OPTIONS: StreamFps[] = [30, 60, 90];

const EMPTY_DIAGNOSTICS: LiveEncoderDiagnostics = {
  encoderMode: 'unknown',
  codec: null,
  sourceWidth: null,
  sourceHeight: null,
  captureFps: null,
  trackSettingsFps: null,
  trackCapabilitiesMinFps: null,
  trackCapabilitiesMaxFps: null,
  trackConstraintsMaxFps: null,
  mediaSourceFps: null,
  encodeFps: null,
  sentFps: null,
  txWidth: null,
  txHeight: null,
  bitrateBps: null,
  senderMaxBitrateBps: null,
  framesDropped: null,
  framesEncoded: null,
  packetLossRate: null,
  jitterMs: null,
  rttMs: null,
  availableOutgoingBitrate: null,
  encoderImplementation: null,
  qualityLimitationReason: null,
  qualityLimitationDurations: null,
  qualityLimitationDurationsDelta: null,
  bottleneck: 'unknown',
  activeLayersCount: null,
  activeLayerRids: [],
  encodeTimeMs: null,
};

const EMPTY_AUDIO_DIAGNOSTICS: LiveAudioDiagnostics = {
  codec: null,
  bitrateBps: null,
  targetBitrateBps: null,
  sampleRate: null,
  channelCount: null,
  sdpFmtpLine: null,
  stereoSignaled: null,
  trackState: 'unknown',
  echoCancellation: null,
  noiseSuppression: null,
  autoGainControl: null,
  voiceIsolation: null,
  audioLevel: null,
  clippingDetected: null,
  packetLossRate: null,
  jitterMs: null,
  displaySurface: 'unknown',
};

function buildOriginDiagnostics(
  diag: LiveEncoderDiagnostics,
  cap: ScreenCaptureResult | null,
  audioDiag: LiveAudioDiagnostics | null = null,
  adaptiveEncoder: AdaptiveEncoderObservability | null = null,
  blackBoost: BlackBoostTelemetry | null = null,
  nativeMeta: {
    width: number;
    height: number;
    fps: number;
    hasAudio: boolean;
    displaySurface: string;
  } | null = null,
): OriginEncoderTelemetry {
  const effectiveHasAudio = cap ? cap.hasTabAudio : Boolean(nativeMeta?.hasAudio);
  return {
    sourceWidth: diag.sourceWidth ?? cap?.actualWidth ?? nativeMeta?.width ?? null,
    sourceHeight: diag.sourceHeight ?? cap?.actualHeight ?? nativeMeta?.height ?? null,
    captureFps: diag.captureFps ?? cap?.actualFps ?? nativeMeta?.fps ?? null,
    trackSettingsFps: diag.trackSettingsFps ?? cap?.actualFps ?? nativeMeta?.fps ?? null,
    trackCapabilitiesMaxFps:
      diag.trackCapabilitiesMaxFps ?? cap?.capabilityMaxFps ?? nativeMeta?.fps ?? null,
    trackConstraintsMaxFps:
      diag.trackConstraintsMaxFps ?? cap?.constraintsMaxFps ?? nativeMeta?.fps ?? null,
    mediaSourceFps: diag.mediaSourceFps,
    encodedWidth: diag.txWidth ?? nativeMeta?.width ?? null,
    encodedHeight: diag.txHeight ?? nativeMeta?.height ?? null,
    encodeFps: diag.encodeFps,
    sentFps: diag.sentFps,
    bitrateBps: diag.bitrateBps,
    framesDropped: diag.framesDropped,
    encodeTimeMs: diag.encodeTimeMs,
    codec: diag.codec,
    encoderMode: diag.encoderMode,
    encoderImplementation: diag.encoderImplementation,
    qualityLimitationReason: diag.qualityLimitationReason,
    qualityLimitationDurations: diag.qualityLimitationDurations,
    bottleneck: diag.bottleneck,
    audio:
      audioDiag && effectiveHasAudio ? toOriginAudioTelemetry(audioDiag) : null,
    adaptiveEncoder,
    blackBoost,
  };
}

function formatSurfaceLabel(
  surface: 'browser' | 'window' | 'monitor' | 'unknown',
): string {
  if (surface === 'browser') return 'Guia do Chrome';
  if (surface === 'window') return 'Janela';
  if (surface === 'monitor') return 'Tela inteira';
  return 'Indisponível';
}

function formatSampleRateAndChannels(
  sampleRate: number | null,
  channelCount: number | null,
  stereoSignaled: boolean | null,
): string {
  const srText =
    sampleRate !== null && sampleRate > 0
      ? `${(sampleRate / 1000).toFixed(sampleRate % 1000 === 0 ? 0 : 1)} kHz`
      : null;
  const chText =
    channelCount === 2
      ? 'Estéreo (2 ch)'
      : channelCount === 1
        ? 'Mono (1 ch)'
        : channelCount !== null && channelCount > 0
          ? `${channelCount} ch`
          : stereoSignaled === true
            ? 'Estéreo (SDP)'
            : null;
  if (srText && chText) return `${srText} · ${chText}`;
  return srText || chText || 'Indisponível';
}

function formatApmStatus(audio: LiveAudioDiagnostics): string {
  const parts: string[] = [];
  if (audio.echoCancellation !== null) {
    parts.push(`AEC ${audio.echoCancellation ? 'Ativo' : 'Off'}`);
  }
  if (audio.noiseSuppression !== null) {
    parts.push(`NS ${audio.noiseSuppression ? 'Ativo' : 'Off'}`);
  }
  if (audio.autoGainControl !== null) {
    parts.push(`AGC ${audio.autoGainControl ? 'Ativo' : 'Off'}`);
  }
  if (audio.voiceIsolation !== null) {
    parts.push(`Voz ${audio.voiceIsolation ? 'Ativo' : 'Off'}`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'Indisponível';
}

function formatBitrate(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps) || bps <= 0) {
    return 'Indisponível';
  }
  if (bps >= 1_000_000) {
    return `${(bps / 1_000_000).toFixed(2).replace('.', ',')} Mbps`;
  }
  return `${Math.round(bps / 1000)} kbps`;
}

function formatEncoderModeLabel(mode: LiveEncoderDiagnostics['encoderMode']): string {
  if (mode === 'hardware') return 'Hardware (GPU)';
  if (mode === 'software') return 'Software (CPU)';
  return 'Indisponível';
}

function formatLimitationReasonLabel(reason: string | null): string {
  if (!reason || reason === 'none') return 'Nenhuma';
  if (reason === 'cpu') return 'CPU';
  if (reason === 'bandwidth') return 'Rede / Banda';
  if (reason === 'other') return 'Sistema / Encoder';
  return reason;
}

function formatOriginBottleneckLabel(
  bottleneck: LiveEncoderDiagnostics['bottleneck'],
): string {
  if (bottleneck === 'none') return 'Sem gargalo';
  if (bottleneck === 'capture') {
    return isElectronDesktopEnvironment()
      ? 'Captura (aplicativo Desktop / tela)'
      : 'Captura (navegador / tela)';
  }
  if (bottleneck === 'cpu-encode') return 'Codificação CPU';
  if (bottleneck === 'gpu-encode') return 'Codificação GPU';
  if (bottleneck === 'network') return 'Rede / Banda';
  return 'Indisponível';
}

function hasLiveSummaryChanged(
  prev: LiveEncoderDiagnostics,
  next: LiveEncoderDiagnostics,
): boolean {
  return (
    prev.sourceWidth !== next.sourceWidth ||
    prev.sourceHeight !== next.sourceHeight ||
    prev.captureFps !== next.captureFps ||
    prev.txWidth !== next.txWidth ||
    prev.txHeight !== next.txHeight ||
    prev.encodeFps !== next.encodeFps ||
    prev.encodeTimeMs !== next.encodeTimeMs ||
    prev.encoderMode !== next.encoderMode ||
    prev.qualityLimitationReason !== next.qualityLimitationReason ||
    prev.encoderImplementation !== next.encoderImplementation ||
    prev.senderMaxBitrateBps !== next.senderMaxBitrateBps
  );
}

function hasAudioAlertChanged(
  prev: LiveAudioDiagnostics,
  next: LiveAudioDiagnostics,
): boolean {
  return (
    prev.clippingDetected !== next.clippingDetected ||
    prev.echoCancellation !== next.echoCancellation ||
    prev.noiseSuppression !== next.noiseSuppression ||
    prev.autoGainControl !== next.autoGainControl
  );
}

function BitrateOptions({desktop,manual,children}: {
  desktop:boolean; manual:number|null; children:React.ReactNode;
}) {
  if (!desktop) return <>{children}</>;
  return <details open={manual !== null}>
    <summary className="cursor-pointer text-xs text-zinc-300 mb-2">
      {manual === null ? 'Ajuste manual' : 'Manual · ' + manual + ' Mbps'}
    </summary>
    {children}
  </details>;
}

export function BroadcastView({
  hwMode = 'auto',
  hwCapabilities = null,
  shortcutMap,
  blackBoostConfig = DEFAULT_BLACK_BOOST_CONFIG,
  autoOpenFloatingPanel = false,
  isAuthenticated = false,
  authLoading = false,
  userName,
  initialBroadcastMode,
  externalStartRequest = null,
  onExternalStartRequestConsumed,
  compactMode = false,
  hasActiveWatchSession = false,
  activeWatchRoomName = null,
  liveAvailableStreams = [],
  onBroadcastModeChange,
  onPublishMetaChange,
  onBrowseStreams,
  onWatchStream,
  onOpenAccount,
  onGuestStreamCreated,
  onRefreshCapabilities,
  onChangeHardwareMode,
  onOpenSettings,
  onRegisterShortcutHandlers,
  onLiveStatusChange,
  onBroadcastSnapshotChange,
  onBackHome,
}: BroadcastViewProps) {
  const [nativeDelivery, setNativeDelivery] = useState('');
  const desktopPerfSupported = getPlatformCapabilities().supportsDesktopPerformanceEngine;
  const effectiveMaxManualBitrateMbps = desktopPerfSupported
    ? MAX_DESKTOP_MANUAL_BITRATE_MBPS
    : MAX_MANUAL_BITRATE_MBPS;
  const [desktopPerfProfile, setDesktopPerfProfile] =
    useState<DesktopPerformanceProfile>(() =>
      desktopPerfSupported
        ? loadDesktopPerformanceProfile()
        : DEFAULT_DESKTOP_PERFORMANCE_PROFILE,
    );
  const [desktopSysTelemetry, setDesktopSysTelemetry] =
    useState<DesktopSystemTelemetryPayload | null>(null);
  const desktopSysTelemetryRef = useRef<DesktopSystemTelemetryPayload | null>(null);
  desktopSysTelemetryRef.current = desktopSysTelemetry;
  const desktopGpuPreferenceRef = useRef<'auto' | 'dedicated' | 'integrated' | 'cpu'>(
    desktopPerfSupported ? (desktopPerfProfile.gpuPreference ?? 'auto') : 'auto',
  );
  desktopGpuPreferenceRef.current = desktopPerfSupported
    ? (desktopPerfProfile.gpuPreference ?? 'auto')
    : 'auto';
  const desktopPreferredCodecRef = useRef<DesktopCodecPreference>(
    desktopPerfSupported ? desktopPerfProfile.preferredCodec : 'auto',
  );
  desktopPreferredCodecRef.current = desktopPerfSupported
    ? desktopPerfProfile.preferredCodec
    : 'auto';
  const desktopManualLockRef = useRef<boolean>(
    desktopPerfSupported && desktopPerfProfile.mode === 'manual',
  );
  desktopManualLockRef.current =
    desktopPerfSupported && desktopPerfProfile.mode === 'manual';
  const endedRoomNamesRef = useRef<Set<string>>(new Set());
  const requestedCodecRef = useRef<string>('auto');
  const requestedHwModeRef = useRef<HardwareAccelerationMode>('auto');
  const chromiumBenchRecorderRef = useRef<ChromiumPipelineBenchmarkRecorder>(
    new ChromiumPipelineBenchmarkRecorder(),
  );
  const lastChromiumBenchReportRef = useRef<ChromiumBenchmarkReport | null>(null);

  const [title, setTitle] = useState('');
  const [quality, setQuality] = useState<StreamQuality>(() =>
    desktopPerfSupported ? desktopPerfProfile.quality : '1080p',
  );
  const [fps, setFps] = useState<StreamFps>(() =>
    desktopPerfSupported ? desktopPerfProfile.fps : 60,
  );
  const [manualBitrateMbps, setManualBitrateMbps] = useState<number | null>(() =>
    desktopPerfSupported && desktopPerfProfile.bitrateMode === 'manual'
      ? desktopPerfProfile.manualBitrateMbps
      : null,
  );
  const [desktopAudioBitrateKbps, setDesktopAudioBitrateKbps] =
    useState<DesktopAudioBitrateKbps>(() => loadDesktopAudioBitrateKbps());
  const desktopAudioBitrateKbpsRef = useRef<DesktopAudioBitrateKbps>(
    desktopAudioBitrateKbps,
  );
  desktopAudioBitrateKbpsRef.current = desktopAudioBitrateKbps;
  const [selectedDesktopSource, setSelectedDesktopSource] = useState<{
    id: string;
    name: string;
    kind: 'window' | 'screen';
    processHint?: string | null;
  } | null>(null);
  const selectedDesktopSourceRef = useRef(selectedDesktopSource);
  selectedDesktopSourceRef.current = selectedDesktopSource;
  const [desktopShareAudio, setDesktopShareAudio] = useState<boolean>(true);
  const desktopShareAudioRef = useRef<boolean>(desktopShareAudio);
  desktopShareAudioRef.current = desktopShareAudio;
  const [selectedBroadcastMode, setSelectedBroadcastMode] =
    useState<StreamMode>(() => initialBroadcastMode ?? (isAuthenticated ? 'friends' : 'guest-private'));
  const [activeStreamMode, setActiveStreamMode] =
    useState<StreamMode>(() => initialBroadcastMode ?? (isAuthenticated ? 'friends' : 'guest-private'));
  const userTouchedModeWhileAuthRef = useRef<boolean>(false);
  const lastHandledExternalStartNonceRef = useRef<number>(0);
  const [inviteExpiresInMinutes, setInviteExpiresInMinutes] = useState<
    number | null
  >(null);
  const [privateAccessCode, setPrivateAccessCode] = useState<string | null>(
    null,
  );
  const [guestInviteExpiresAt, setGuestInviteExpiresAt] = useState<
    number | null
  >(null);
  const [guestInviteRevoked, setGuestInviteRevoked] = useState(false);
  const [inviteActionBusy, setInviteActionBusy] = useState<
    'revoke' | 'regenerate' | null
  >(null);
  const [inviteActionNotice, setInviteActionNotice] = useState<string | null>(
    null,
  );
  const [codeCopyStatus, setCodeCopyStatus] = useState<'idle' | 'copied'>(
    'idle',
  );
  const [linkCopyStatus, setLinkCopyStatus] = useState<'idle' | 'copied'>(
    'idle',
  );
  const [shareInviteStatus, setShareInviteStatus] = useState<
    'idle' | 'shared' | 'copied'
  >('idle');
  const [connectedViewers, setConnectedViewers] = useState<
    ConnectedStreamViewer[]
  >([]);
  const [viewersListExpanded, setViewersListExpanded] = useState(false);
  const [preferredSurface, setPreferredSurface] = useState<
    'monitor' | 'window' | 'browser'
  >('monitor');
  const [outgoingAudioMuted, setOutgoingAudioMuted] = useState(false);
  const [outgoingAudioVolume, setOutgoingAudioVolume] = useState(1);
  const [floatingPanelOpen, setFloatingPanelOpen] = useState(false);
  const [liveControlsVisible, setLiveControlsVisible] = useState(true);
  const [confirmStopModalOpen, setConfirmStopModalOpen] = useState(false);
  const [pendingNativeVideoSettings, setPendingNativeVideoSettings] = useState<{
    quality: StreamQuality;
    fps: StreamFps;
  } | null>(null);
  const [shortcutConflictNotice, setShortcutConflictNotice] = useState<
    string | null
  >(null);
  const [isNetworkReconnecting, setIsNetworkReconnecting] = useState(false);
  const [reconnectAttempt, setReconnectAttempt] = useState(0);

  const [phase, setPhase] = useState<BroadcastPhase>('setup');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [needsNewTab, setNeedsNewTab] = useState(false);
  const [captureSupport] = useState(() => checkDisplayCaptureSupport());
  const [captureResult, setCaptureResult] =
    useState<ScreenCaptureResult | null>(null);
  const [activeStream, setActiveStream] = useState<PublicStream | null>(null);
  const [viewerCount, setViewerCount] = useState(0);
  const [connectionState, setConnectionState] = useState<ConnectionState>(
    ConnectionState.Disconnected,
  );
  const [liveDiag, setLiveDiag] =
    useState<LiveEncoderDiagnostics>(EMPTY_DIAGNOSTICS);
  const [liveAudioDiag, setLiveAudioDiag] = useState<LiveAudioDiagnostics>(
    EMPTY_AUDIO_DIAGNOSTICS,
  );
  const [hardwareNotice, setHardwareNotice] = useState<string | null>(null);
  const [activeCaps, setActiveCaps] =
    useState<HardwareCapabilitiesReport | null>(hwCapabilities);
  const [isUpdatingSettings, setIsUpdatingSettings] = useState(false);
  const [isSwitchingSource, setIsSwitchingSource] = useState(false);
  const [isShareInterrupted, setIsShareInterrupted] = useState(false);
  const [switchSourceNotice, setSwitchSourceNotice] = useState<string | null>(
    null,
  );
  const [desktopPickerPurpose, setDesktopPickerPurpose] = useState<
    'start' | 'switch' | null
  >(null);
  const [desktopSmartAudioState, setDesktopSmartAudioState] =
    useState<DesktopWindowsAudioState | null>(null);
  const [desktopAudioAppsRefreshing, setDesktopAudioAppsRefreshing] =
    useState(false);
  const [previewDisabled, setPreviewDisabled] = useState(true);
  const [previewRecoveryTrigger, setPreviewRecoveryTrigger] = useState(0);
  const [blackBoostTelemetry, setBlackBoostTelemetry] =
    useState<BlackBoostTelemetry | null>(null);
  const [diagnosticsExpanded, setDiagnosticsExpanded] = useState(false);
  const [historyCopyStatus, setHistoryCopyStatus] = useState<
    'idle' | 'copied' | 'error'
  >('idle');
  const [perfProtectionState, setPerfProtectionState] =
    useState<PerformanceProtectionState>({
      enabled: true,
      scaleStep: 1,
      extraLayersDisabled: false,
      sentWidth: 1920,
      sentHeight: 1080,
      lastReason: 'Monitorando em espera (condições saudáveis)',
      lastEvent: 'initial',
      lastChangeAt: 0,
      stressStreak: 0,
      healthyStreak: 0,
    });
  const [captureTestPhase, setCaptureTestPhase] = useState<
    'idle' | 'running' | 'awaiting-variant-2' | 'done' | 'error'
  >('idle');
  const [captureTestProgress, setCaptureTestProgress] =
    useState<CaptureTestVariantProgress | null>(null);
  const [captureTestResults, setCaptureTestResults] = useState<
    CaptureTestVariantResult[]
  >([]);
  const [captureTestError, setCaptureTestError] = useState<string | null>(null);
  const [isTabHidden, setIsTabHidden] = useState(() =>
    typeof document !== 'undefined'
      ? document.visibilityState === 'hidden'
      : false,
  );

  const roomRef = useRef<Room | null>(null);
  const captureRef = useRef<ScreenCaptureResult | null>(null);
  const preferredSurfaceRef = useRef<'monitor' | 'window' | 'browser'>(
    preferredSurface,
  );
  const localVideoTrackRef = useRef<LocalVideoTrack | null>(null);
  const localAudioTrackRef = useRef<LocalAudioTrack | null>(null);
  const outgoingAudioControllerRef = useRef<OutgoingAudioController>(
    new OutgoingAudioController(),
  );
  const smartAudioBridgeRef = useRef<DesktopSmartAudioTrackBridge | null>(null);
  const outgoingAudioMutedRef = useRef<boolean>(outgoingAudioMuted);
  const outgoingAudioVolumeRef = useRef<number>(outgoingAudioVolume);
  const statsSnapshotRef = useRef<StatsPrevSnapshot | null>(null);
  const audioStatsSnapshotRef = useRef<AudioStatsPrevSnapshot | null>(null);
  const bitrateControllerRef = useRef<BroadcasterBitrateController | null>(null);
  const perfProtectionControllerRef =
    useRef<BroadcasterPerformanceProtectionController>(
      new BroadcasterPerformanceProtectionController(),
    );
  const audioBitrateControllerRef =
    useRef<AdaptiveAudioBitrateController | null>(null);
  const connectionQualityRef = useRef<ConnectionQuality>(
    ConnectionQuality.Unknown,
  );
  const publishPlanRef = useRef<PublishCodecPlan | null>(null);
  const publishConfigRef = useRef<{
    simulcastLayers: VideoPreset[];
    maxBitrate: number;
    quality: StreamQuality;
    fps: StreamFps;
  } | null>(null);
  const qualityRef = useRef<StreamQuality>(quality);
  const fpsRef = useRef<StreamFps>(fps);
  const manualBitrateMbpsRef = useRef<number | null>(manualBitrateMbps);
  const reconfiguringRef = useRef(false);
  const isSwitchingSourceRef = useRef(false);
  const isShareInterruptedRef = useRef(false);
  const isUserEndingRef = useRef(false);
  const reconnectingLoopActiveRef = useRef(false);
  const encoderSessionRef = useRef<AdaptiveEncoderSessionManager | null>(null);
  const activePublishTargetRef = useRef<AdaptiveCodecCandidate | null>(null);
  const activeCapsRef = useRef<HardwareCapabilitiesReport | null>(hwCapabilities);
  const blackHardwareProfileRef = useRef<BlackHardwareProfile | null>(null);
  const blackNetworkEngineRef = useRef<BlackNetworkEngine>(
    new BlackNetworkEngine(),
  );
  const blackBoostConfigRef = useRef<BlackBoostConfig>(blackBoostConfig);
  const blackBoostTelemetryRef = useRef<BlackBoostTelemetry | null>(null);
  const demotedCodecsRef = useRef<Set<VideoCodec>>(new Set());
  const observedNvencOverloadOrMixedRef = useRef<boolean>(false);
  const liveDiagRef = useRef<LiveEncoderDiagnostics>(EMPTY_DIAGNOSTICS);
  const liveAudioDiagRef = useRef<LiveAudioDiagnostics>(
    EMPTY_AUDIO_DIAGNOSTICS,
  );
  const lastTelemetrySyncAtRef = useRef<number>(0);
  const lastSyncedOriginKeyRef = useRef<string>('');
  const sessionRef = useRef<{
    roomName: string;
    hostSecret: string;
  } | null>(null);
  const endingRef = useRef(false);
  const captureTestAbortRef = useRef<AbortController | null>(null);
  const diagnosticsExpandedRef = useRef(diagnosticsExpanded);
  const diagnosticHistoryRef = useRef<BroadcasterDiagnosticHistoryBuffer>(
    new BroadcasterDiagnosticHistoryBuffer(
      BROADCASTER_DIAGNOSTIC_HISTORY_CAPACITY,
    ),
  );
  const historyCopyTimerRef = useRef<number | null>(null);
  const codeCopyTimerRef = useRef<number | null>(null);
  const linkCopyTimerRef = useRef<number | null>(null);
  const shareInviteTimerRef = useRef<number | null>(null);
  const floatingPanelRef = useRef<FloatingControlPanelHandle | null>(null);
  const [isFloatingPanelExternal, setIsFloatingPanelExternal] = useState(false);
  const isFloatingPanelExternalRef = useRef(false);
  isFloatingPanelExternalRef.current = isFloatingPanelExternal;
  const p2pSessionRef = useRef<P2PRoomSession | null>(null);
  const nativeP2pSessionRef = useRef<NativeP2PBroadcastSession | null>(null);
  const nativeWasapiAudioActiveRef = useRef<boolean>(false);
  const nativeWasapiStateUnsubRef = useRef<(() => void) | null>(null);
  const [nativeBroadcastMeta, setNativeBroadcastMeta] = useState<{
    width: number;
    height: number;
    fps: number;
    hasAudio: boolean;
    displaySurface: 'browser' | 'monitor' | 'window' | 'unknown';
    captureApi?: 'dxgi' | 'wgc-window';
    sourceName?: string | null;
  } | null>(null);
  const nativeRateRef = useRef(new DesktopNativeRate());
  const displayAutoBitrateBps = desktopPerfSupported && (phase !== 'live' || nativeBroadcastMeta)
    ? (nativeBroadcastMeta && phase === 'live' && liveDiag.senderMaxBitrateBps
        ? liveDiag.senderMaxBitrateBps : nativeBaseMbps(quality, fps, blackBoostConfig)*1e6)
    : getBitrateForPreset(quality, fps);
  const nativeBroadcastMetaRef = useRef<{
    width: number;
    height: number;
    fps: number;
    hasAudio: boolean;
    displaySurface: 'browser' | 'monitor' | 'window' | 'unknown';
    captureApi?: 'dxgi' | 'wgc-window';
    sourceName?: string | null;
  } | null>(null);
  const nativePrevStatsRef = useRef<{
    tsMs: number;
    encodedFrames: number;
    encodedBytesTotal: number;
    framesSent: number;
    wgcFramesCaptured: number;
    dxgiFramesCaptured: number;
  } | null>(null);
  const p2pAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  const p2pTelemetryRef = useRef<P2PSessionTelemetry | null>(null);
  const [p2pLiveTelemetry, setP2pLiveTelemetry] =
    useState<P2PSessionTelemetry | null>(null);
  const stabilityTrackerRef = useRef<StreamStabilityTracker>(
    new StreamStabilityTracker(),
  );
  const [stabilitySummary, setStabilitySummary] =
    useState<StreamStabilitySummary | null>(null);
  const [gameCaptureDiagnosis, setGameCaptureDiagnosis] =
    useState<GameCaptureDiagnosis | null>(null);
  const webPerfGuardRef = useRef<WebBroadcastPerformanceGuard>(
    new WebBroadcastPerformanceGuard(),
  );
  const previewDisabledRef = useRef<boolean>(previewDisabled);
  const lastGameDiagnosisKeyRef = useRef<string | null>(null);
  const heartbeat404RecoveryCountRef = useRef<number>(0);
  const selectedBroadcastModeRef = useRef<StreamMode>(selectedBroadcastMode);
  const activeStreamModeRef = useRef<StreamMode>(activeStreamMode);
  const titleRef = useRef<string>(title);
  const privateAccessCodeRef = useRef<string | null>(privateAccessCode);
  const isAuthenticatedRef = useRef<boolean>(isAuthenticated);
  const authLoadingRef = useRef<boolean>(authLoading);

  qualityRef.current = quality;
  fpsRef.current = fps;
  manualBitrateMbpsRef.current = manualBitrateMbps;
  preferredSurfaceRef.current = preferredSurface;
  outgoingAudioMutedRef.current = outgoingAudioMuted;
  outgoingAudioVolumeRef.current = outgoingAudioVolume;
  diagnosticsExpandedRef.current = diagnosticsExpanded;
  previewDisabledRef.current = previewDisabled;
  activeCapsRef.current = activeCaps;
  blackBoostConfigRef.current = blackBoostConfig;
  selectedBroadcastModeRef.current = selectedBroadcastMode;
  activeStreamModeRef.current = activeStreamMode;
  titleRef.current = title;
  privateAccessCodeRef.current = privateAccessCode;
  isAuthenticatedRef.current = isAuthenticated;
  authLoadingRef.current = authLoading;

  // Poll real Electron OS/GPU/CPU/Display telemetry strictly on Windows Desktop,
  // adapting cadence to the Desktop resource policy (zero background polling when idle/hidden).
  useEffect(() => {
    if (!desktopPerfSupported) return;
    const bridge = getDesktopBridge();
    if (!bridge?.getDesktopPerformanceTelemetry) return;
    let active = true;
    let timerId: number | null = null;

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearInterval(timerId);
        timerId = null;
      }
    };

    const poll = async () => {
      try {
        const snapshot = await bridge.getDesktopPerformanceTelemetry?.();
        if (active && snapshot) {
          setDesktopSysTelemetry(snapshot);
        }
      } catch {
        // Ignore transient IPC telemetry errors
      }
    };

    const scheduleWithInterval = (intervalMs: number) => {
      clearTimer();
      if (!active || intervalMs <= 0) return;
      timerId = window.setInterval(() => {
        void poll();
      }, intervalMs);
    };

    const defaultInterval = phase === 'live' ? (diagnosticsExpanded ? 2500 : 6000) : 15000;
    void poll();
    scheduleWithInterval(defaultInterval);

    bridge.setDesktopActivityState?.({
      diagnosticsExpanded: Boolean(diagnosticsExpanded),
    });

    const disposePower = bridge.onDesktopPowerState?.((policy) => {
      if (!active || !policy) return;
      if (typeof policy.telemetryIntervalMs === 'number') {
        scheduleWithInterval(policy.telemetryIntervalMs);
      }
    });

    return () => {
      active = false;
      clearTimer();
      disposePower?.();
    };
  }, [desktopPerfSupported, phase, diagnosticsExpanded]);

  function getTargetedNvencPolicy(
    targetQuality: StreamQuality,
    targetFps: StreamFps,
    transport: 'livekit' | 'p2p' = 'livekit',
    capsOverride?: HardwareCapabilitiesReport | null,
    diagOverride?: LiveEncoderDiagnostics | null,
  ) {
    const diag = diagOverride ?? liveDiagRef.current;
    const baseGpu = (capsOverride ?? activeCapsRef.current)?.gpu ?? null;
    const gpu = desktopPerfSupported
      ? resolveDesktopEffectiveGpuInfo(
          baseGpu,
          desktopSysTelemetryRef.current,
          desktopGpuPreferenceRef.current,
        )
      : baseGpu;
    const hasLiveSample =
      diag.encodeFps !== null ||
      diag.encodeTimeMs !== null ||
      Boolean(diag.encoderImplementation);
    const nvencConfirmed = Boolean(
      gpu?.vendor === 'NVIDIA' &&
        !gpu.isSoftwareRenderer &&
        diag.encoderMode === 'hardware' &&
        !isMixedSimulcastImplementation(diag.encoderImplementation),
    );
    return buildTargetedNvencStreamPolicy({
      gpu,
      hardwareProfile: blackHardwareProfileRef.current,
      quality: targetQuality,
      fps: targetFps,
      transport,
      liveTelemetry:
        hasLiveSample || observedNvencOverloadOrMixedRef.current
          ? {
              encoderImplementation: diag.encoderImplementation,
              encoderMode: diag.encoderMode,
              encodeFps: diag.encodeFps,
              captureFps: diag.mediaSourceFps ?? diag.captureFps,
              encodeTimeMs: diag.encodeTimeMs,
              qualityLimitationReason: diag.qualityLimitationReason,
              framesDropped: diag.framesDropped,
              activeLayersCount: diag.activeLayersCount,
              nvencConfirmed,
              observedSessionOverloadOrMixed:
                observedNvencOverloadOrMixedRef.current,
              networkBandwidthConstrained:
                diag.qualityLimitationReason === 'bandwidth',
            }
          : null,
    });
  }

  function resolveEffectiveMaxExtraSimulcastLayers(
    targetQuality: StreamQuality,
    targetFps: StreamFps,
    nvencPolicy: ReturnType<typeof getTargetedNvencPolicy>,
    capsOverride?: HardwareCapabilitiesReport | null,
  ): number | undefined {
    const caps = capsOverride ?? activeCapsRef.current;
    const gpu = caps?.gpu ?? null;
    if (desktopPerfSupported) {
      const effectiveGpu = resolveDesktopEffectiveGpuInfo(
        gpu,
        desktopSysTelemetryRef.current,
        desktopGpuPreferenceRef.current,
      );
      const desktopCap = resolveDesktopSimulcastLayerCap({
        gpuVendor: effectiveGpu?.vendor ?? gpu?.vendor ?? null,
        isSoftwareRenderer: effectiveGpu?.isSoftwareRenderer ?? gpu?.isSoftwareRenderer,
        hasHardwareEncode: caps?.encodeHardwareSupported ?? null,
        hardwareMode: resolveEffectiveDesktopHardwareMode(
          desktopGpuPreferenceRef.current,
          hwMode,
        ),
        fps: targetFps,
        quality: targetQuality,
      });
      return typeof nvencPolicy.maxExtraSimulcastLayers === 'number'
        ? Math.min(nvencPolicy.maxExtraSimulcastLayers, desktopCap)
        : desktopCap;
    }
    const webCap = resolveWebSimulcastLayerCap({
      gpuVendor: gpu?.vendor ?? null,
      isSoftwareRenderer: gpu?.isSoftwareRenderer,
      hasHardwareEncode: caps?.encodeHardwareSupported ?? null,
      fps: targetFps,
      quality: targetQuality,
    });
    return typeof nvencPolicy.maxExtraSimulcastLayers === 'number'
      ? Math.min(nvencPolicy.maxExtraSimulcastLayers, webCap)
      : webCap;
  }

  function resolveCurrentP2pConnectionPath(): P2PConnectionPath {
    const telemetry = p2pTelemetryRef.current;
    if (!telemetry) return 'unknown';
    if (
      telemetry.usingRelayFallback ||
      telemetry.dominantCandidateType === 'relay'
    ) {
      return 'turn-relay';
    }
    if (
      telemetry.dominantCandidateType === 'host' ||
      telemetry.dominantCandidateType === 'srflx' ||
      telemetry.dominantCandidateType === 'prflx' ||
      telemetry.connectedPeers > 0
    ) {
      return 'direct-stun';
    }
    return 'unknown';
  }

  useEffect(() => {
    if (bitrateControllerRef.current) {
      bitrateControllerRef.current.setBlackBoostConfig(blackBoostConfig);
      const nextTelemetry = bitrateControllerRef.current.getBlackBoostTelemetry();
      blackBoostTelemetryRef.current = nextTelemetry;
      setBlackBoostTelemetry(nextTelemetry);
    }
  }, [blackBoostConfig]);

  useEffect(() => {
    if (hwCapabilities) {
      setActiveCaps(hwCapabilities);
    }
  }, [hwCapabilities]);

  const latestShortcutActionsRef = useRef<{
    toggleFloatingPanel: () => void;
    toggleLiveControlsPanel: () => void;
    startBroadcast: () => void;
    startSilentDesktopBroadcast: (req?: {
      mode?: StreamMode;
      sourceId?: string | null;
      sourceName?: string | null;
      sourceKind?: 'window' | 'screen' | null;
      processHint?: string | null;
      shareAudio?: boolean;
    }) => void;
    requestStopBroadcast: () => void;
    selectSource: () => void;
    switchSource: () => void;
    setDesktopSource: (src: {
      id: string;
      name: string;
      kind: 'window' | 'screen';
      processHint?: string | null;
    }) => void;
    toggleAudio: () => void;
    setShareAudio: (enabled: boolean) => void;
    applyQuality: (q: StreamQuality) => void;
    applyFps: (nextFps: StreamFps) => void;
    applyBitrate: (nextManualMbps: number | null) => void;
    applyAudioBitrate: (kbps: DesktopAudioBitrateKbps) => void;
    setBroadcastMode: (mode: StreamMode) => void;
    setOutgoingVolume: (v: number) => void;
    confirmStop: () => void;
  }>({
    toggleFloatingPanel: () => {},
    toggleLiveControlsPanel: () => {},
    startBroadcast: () => {},
    startSilentDesktopBroadcast: () => {},
    requestStopBroadcast: () => {},
    selectSource: () => {},
    switchSource: () => {},
    setDesktopSource: () => {},
    toggleAudio: () => {},
    setShareAudio: () => {},
    applyQuality: () => {},
    applyFps: () => {},
    applyBitrate: () => {},
    applyAudioBitrate: () => {},
    setBroadcastMode: () => {},
    setOutgoingVolume: () => {},
    confirmStop: () => {},
  });

  const [simultaneousWatchPickerOpen, setSimultaneousWatchPickerOpen] =
    useState(false);
  const [simultaneousInviteInput, setSimultaneousInviteInput] = useState('');
  const [simultaneousInviteLoading, setSimultaneousInviteLoading] =
    useState(false);
  const [simultaneousInviteError, setSimultaneousInviteError] = useState<
    string | null
  >(null);

  useEffect(() => {
    const liveNow = phase === 'live' || phase === 'connecting';
    onLiveStatusChange?.(liveNow);
    onPublishMetaChange?.({
      isLive: liveNow,
      roomName: liveNow ? (activeStream?.roomName ?? sessionRef.current?.roomName ?? null) : null,
      title: liveNow ? (activeStream?.title ?? (title.trim() || 'Transmissão ao vivo')) : null,
      streamMode: activeStreamMode,
    });
  }, [
    phase,
    activeStream?.roomName,
    activeStream?.title,
    activeStreamMode,
    title,
    onLiveStatusChange,
    onPublishMetaChange,
  ]);

  useEffect(() => {
    if (phase === 'setup' && initialBroadcastMode) {
      setSelectedBroadcastMode(initialBroadcastMode);
      selectedBroadcastModeRef.current = initialBroadcastMode;
    }
  }, [initialBroadcastMode, phase]);

  useEffect(() => {
    if (!isAuthenticated) {
      userTouchedModeWhileAuthRef.current = false;
      return;
    }
    if (phase === 'setup' && !userTouchedModeWhileAuthRef.current && !initialBroadcastMode) {
      setSelectedBroadcastMode('friends');
      selectedBroadcastModeRef.current = 'friends';
    }
  }, [isAuthenticated, phase, initialBroadcastMode]);

  const handleSelectBroadcastMode = useCallback(
    (nextMode: StreamMode) => {
      if (isAuthenticatedRef.current) {
        userTouchedModeWhileAuthRef.current = true;
      }
      setSelectedBroadcastMode(nextMode);
      selectedBroadcastModeRef.current = nextMode;
      onBroadcastModeChange?.(nextMode);
    },
    [onBroadcastModeChange],
  );

  useEffect(() => {
    if (
      !externalStartRequest ||
      externalStartRequest.nonce <= lastHandledExternalStartNonceRef.current
    ) {
      return;
    }
    // Do not acknowledge an auto-start while its setup prerequisites are blocked.
    if (
      externalStartRequest.autoStart &&
      phase === 'setup' &&
      (captureTestPhase === 'running' || (!isAuthenticated && authLoading))
    ) {
      return;
    }
    lastHandledExternalStartNonceRef.current = externalStartRequest.nonce;
    onExternalStartRequestConsumed?.(externalStartRequest.nonce);
    setSelectedBroadcastMode(externalStartRequest.mode);
    selectedBroadcastModeRef.current = externalStartRequest.mode;
    if (externalStartRequest.sourceId && externalStartRequest.sourceName) {
      const nextSrc = {
        id: externalStartRequest.sourceId,
        name: externalStartRequest.sourceName,
        kind: (externalStartRequest.sourceKind === 'window'
          ? 'window'
          : 'screen') as 'window' | 'screen',
        processHint: externalStartRequest.processHint ?? null,
      };
      setSelectedDesktopSource(nextSrc);
      selectedDesktopSourceRef.current = nextSrc;
    }
    if (typeof externalStartRequest.shareAudio === 'boolean') {
      setDesktopShareAudio(externalStartRequest.shareAudio);
      desktopShareAudioRef.current = externalStartRequest.shareAudio;
    }
    if (externalStartRequest.autoStart && phase === 'setup') {
      // All source, mode and audio refs above are already updated synchronously.
      if (externalStartRequest.silentDesktopStart) {
        latestShortcutActionsRef.current.startSilentDesktopBroadcast(
          externalStartRequest,
        );
      } else {
        latestShortcutActionsRef.current.startBroadcast();
      }
    }
  }, [
    externalStartRequest,
    phase,
    captureTestPhase,
    isAuthenticated,
    authLoading,
    onExternalStartRequestConsumed,
  ]);

  // Listen to Electron Mini Black (F10) AND Mini Tela (F9) broadcast commands across ALL phases (setup, connecting, live)
  useEffect(() => {
    const bridge = window.blackStreamDesktop;
    if (!bridge) return undefined;

    const disposeVisibility = bridge.onOverlayVisibilityChanged?.((visible) => {
      setFloatingPanelOpen(visible);
    });

    const parseSourcePayload = (
      raw: unknown,
    ): {
      id: string;
      name: string;
      kind: 'window' | 'screen';
      processHint?: string | null;
    } | null => {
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

    const parseFpsPayload = (raw: unknown): StreamFps | null => {
      const n = Number(raw);
      if (n === 30 || n === 60 || n === 90) return n;
      if (n === 120) return 90;
      return null;
    };

    const disposeOverlayCmd = bridge.onElectronOverlayCommand?.((cmd) => {
      if (!cmd || typeof cmd.type !== 'string') return;
      if (cmd.type === 'set-broadcast-mode') {
        const nextMode: StreamMode =
          cmd.payload === 'friends' ? 'friends' : 'guest-private';
        latestShortcutActionsRef.current.setBroadcastMode(nextMode);
      } else if (cmd.type === 'set-quality' && cmd.payload) {
        const q = cmd.payload as StreamQuality;
        if (
          q === '480p' ||
          q === '720p' ||
          q === '1080p' ||
          q === '1440p' ||
          q === '2160p'
        ) {
          latestShortcutActionsRef.current.applyQuality(q);
        }
      } else if (cmd.type === 'set-fps') {
        const nextFps = parseFpsPayload(cmd.payload);
        if (nextFps) {
          latestShortcutActionsRef.current.applyFps(nextFps);
        }
      } else if (cmd.type === 'set-bitrate') {
        const nextManual =
          cmd.payload === null || cmd.payload === undefined
            ? null
            : typeof cmd.payload === 'number' && Number.isFinite(cmd.payload)
              ? cmd.payload
              : null;
        latestShortcutActionsRef.current.applyBitrate(nextManual);
      } else if (cmd.type === 'set-audio-bitrate') {
        latestShortcutActionsRef.current.applyAudioBitrate(
          sanitizeDesktopAudioBitrateKbps(cmd.payload),
        );
      } else if (cmd.type === 'set-share-audio') {
        latestShortcutActionsRef.current.setShareAudio(Boolean(cmd.payload));
      } else if (cmd.type === 'set-source') {
        const src = parseSourcePayload(cmd.payload);
        if (src) {
          latestShortcutActionsRef.current.setDesktopSource(src);
        }
      } else if (cmd.type === 'toggle-mute') {
        latestShortcutActionsRef.current.toggleAudio();
      } else if (cmd.type === 'set-volume') {
        latestShortcutActionsRef.current.setOutgoingVolume(
          Number(cmd.payload ?? 1),
        );
      } else if (cmd.type === 'switch-source') {
        const src = parseSourcePayload(cmd.payload);
        if (src) {
          latestShortcutActionsRef.current.setDesktopSource(src);
        } else {
          latestShortcutActionsRef.current.switchSource();
        }
      } else if (cmd.type === 'request-stop') {
        latestShortcutActionsRef.current.requestStopBroadcast();
      } else if (cmd.type === 'cancel-stop') {
        setConfirmStopModalOpen(false);
      } else if (cmd.type === 'confirm-stop') {
        setConfirmStopModalOpen(false);
        latestShortcutActionsRef.current.confirmStop();
      } else if (cmd.type === 'close-overlay') {
        setFloatingPanelOpen(false);
      }
    });

    const disposeMiniBlackCmd = bridge.onElectronMiniBlackCommand?.((cmd) => {
      if (!cmd || typeof cmd.type !== 'string') return;
      if (cmd.type === 'broadcast-set-mode') {
        const nextMode: StreamMode =
          cmd.payload === 'friends' ? 'friends' : 'guest-private';
        latestShortcutActionsRef.current.setBroadcastMode(nextMode);
      } else if (cmd.type === 'broadcast-set-quality' && cmd.payload) {
        const q = cmd.payload as StreamQuality;
        if (
          q === '480p' ||
          q === '720p' ||
          q === '1080p' ||
          q === '1440p' ||
          q === '2160p'
        ) {
          latestShortcutActionsRef.current.applyQuality(q);
        }
      } else if (cmd.type === 'broadcast-set-fps') {
        const nextFps = parseFpsPayload(cmd.payload);
        if (nextFps) {
          latestShortcutActionsRef.current.applyFps(nextFps);
        }
      } else if (cmd.type === 'broadcast-set-bitrate') {
        const nextManual =
          cmd.payload === null || cmd.payload === undefined
            ? null
            : typeof cmd.payload === 'number' && Number.isFinite(cmd.payload)
              ? cmd.payload
              : null;
        latestShortcutActionsRef.current.applyBitrate(nextManual);
      } else if (cmd.type === 'broadcast-set-audio-bitrate') {
        latestShortcutActionsRef.current.applyAudioBitrate(
          sanitizeDesktopAudioBitrateKbps(cmd.payload),
        );
      } else if (cmd.type === 'broadcast-set-share-audio') {
        latestShortcutActionsRef.current.setShareAudio(Boolean(cmd.payload));
      } else if (cmd.type === 'broadcast-set-source') {
        const src = parseSourcePayload(cmd.payload);
        if (src) {
          latestShortcutActionsRef.current.setDesktopSource(src);
        }
      } else if (cmd.type === 'broadcast-toggle-mute') {
        latestShortcutActionsRef.current.toggleAudio();
      } else if (cmd.type === 'broadcast-set-volume') {
        latestShortcutActionsRef.current.setOutgoingVolume(
          Number(cmd.payload ?? 1),
        );
      } else if (cmd.type === 'broadcast-request-stop') {
        latestShortcutActionsRef.current.requestStopBroadcast();
      } else if (cmd.type === 'broadcast-cancel-stop') {
        setConfirmStopModalOpen(false);
      } else if (cmd.type === 'broadcast-confirm-stop') {
        setConfirmStopModalOpen(false);
        latestShortcutActionsRef.current.confirmStop();
      }
    });

    return () => {
      disposeVisibility?.();
      disposeOverlayCmd?.();
      disposeMiniBlackCmd?.();
    };
  }, []);

  // Sync Electron Mini Black (F10) AND shared Mini Tela (F9) state while idle / setup / connecting
  useEffect(() => {
    if (phase !== 'live') {
      floatingPanelRef.current?.closeExternalPiP();
      setFloatingPanelOpen(false);
      setIsFloatingPanelExternal(false);
      setConfirmStopModalOpen(false);
      setShortcutConflictNotice(null);
      const setupQualities: StreamQuality[] = desktopPerfSupported
        ? ['480p', '720p', '1080p', '1440p', '2160p']
        : QUALITIES;
      const supportedFps: StreamFps[] = desktopPerfSupported
        ? [30, 60, 90]
        : [30, 60];
      const overlayHotkeyLabel =
        shortcutMap?.floatingPanelToggle?.enabled
          ? shortcutMap.floatingPanelToggle.label
          : '';
      const overlayPayload: ElectronOverlaySyncState = {
        live: false,
        connecting: phase === 'connecting',
        isAuthenticated,
        userName: userName ?? null,
        selectedMode: selectedBroadcastMode,
        activeMode: activeStreamMode,
        quality,
        supportedQualities: setupQualities,
        fps,
        supportedFps,
        manualBitrateMbps,
        autoBitrateBps: displayAutoBitrateBps,
        minManualBitrateMbps: MIN_MANUAL_BITRATE_MBPS,
        maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
        currentBitrateBps: null,
        audioBitrateKbps: desktopAudioBitrateKbps,
        selectedSourceId: selectedDesktopSource?.id ?? null,
        selectedSourceName: selectedDesktopSource?.name ?? null,
        selectedSourceKind: selectedDesktopSource?.kind ?? null,
        shareAudio: desktopShareAudio,
        isUpdatingSettings,
        inviteCode: null,
        viewerCount: 0,
        hotkeyLabel: overlayHotkeyLabel,
        statusMessage: errorMessage,
      };
      // Do NOT force-hide the Electron Mini Black window when idle/setup so global F10
      // can open and configure mode, quality, bitrate, and start broadcast before going live.
      window.blackStreamDesktop?.updateElectronOverlayState?.(overlayPayload);
      onBroadcastSnapshotChange?.(overlayPayload);
      return undefined;
    }

    if (
      autoOpenFloatingPanel &&
      getPlatformCapabilities().supportsGlobalF10MiniPanel
    ) {
      if (window.blackStreamDesktop?.toggleAlwaysOnTopOverlay) {
        window.blackStreamDesktop.toggleAlwaysOnTopOverlay(true);
      } else {
        setFloatingPanelOpen(true);
      }
    }
    return undefined;
  }, [
    phase,
    autoOpenFloatingPanel,
    desktopPerfSupported,
    effectiveMaxManualBitrateMbps,
    isAuthenticated,
    userName,
    selectedBroadcastMode,
    activeStreamMode,
    quality,
    fps,
    manualBitrateMbps,
    desktopAudioBitrateKbps,
    selectedDesktopSource,
    desktopShareAudio,
    isUpdatingSettings,
    shortcutMap?.floatingPanelToggle?.enabled,
    shortcutMap?.floatingPanelToggle?.label,
    errorMessage,
    onBroadcastSnapshotChange,
  ]);

  // Note: In Electron Desktop, overlayWindow visibility is owned strictly by Electron main
  // via toggleAlwaysOnTopOverlay + onOverlayVisibilityChanged (never mirrored to in-app modal).

  // Keep Electron Mini Black (F10) & Mini Tela (F9) HUD state in sync whenever live telemetry or settings change
  useEffect(() => {
    if (phase !== 'live' || (!captureResult && !nativeBroadcastMeta)) return;
    const bridge = window.blackStreamDesktop;

    const capturedH =
      captureResult?.actualHeight ?? nativeBroadcastMeta?.height ?? null;
    const effectiveHasAudio = captureResult
      ? captureResult.hasTabAudio
      : Boolean(nativeBroadcastMeta?.hasAudio);
    const fallbackFps =
      captureResult?.actualFps ?? nativeBroadcastMeta?.fps ?? null;
    const baseQualities: StreamQuality[] = desktopPerfSupported
      ? ['480p', '720p', '1080p', '1440p', '2160p']
      : QUALITIES;
    const supportedQualities: StreamQuality[] = baseQualities.filter((q) => {
      if (q === quality || (desktopPerfSupported && q === '1440p')) return true;
      if (!capturedH) return true;
      if (q === '2160p') return capturedH >= 2000;
      if (q === '1440p') return capturedH >= 1260;
      if (q === '1080p') return capturedH >= 940;
      if (q === '720p') return capturedH >= 640;
      return true;
    });
    const supportedFps: StreamFps[] = desktopPerfSupported
      ? [30, 60, 90]
      : [30, 60];

    const compactRes =
      liveDiag.txWidth && liveDiag.txHeight
        ? `${liveDiag.txHeight}p`
        : formatStreamQualityLabel(quality);
    const compactFpsVal =
      liveDiag.encodeFps && liveDiag.encodeFps > 0
        ? liveDiag.encodeFps
        : liveDiag.captureFps ?? fallbackFps;
    const overlayHotkeyLabel =
      shortcutMap?.floatingPanelToggle?.enabled
        ? shortcutMap.floatingPanelToggle.label
        : '';

    const overlayPayload: ElectronOverlaySyncState = {
      live: true,
      connecting: false,
      title: activeStream?.title || title.trim() || 'Transmissão ao vivo',
      quality,
      supportedQualities,
      fps,
      supportedFps,
      manualBitrateMbps,
      autoBitrateBps: displayAutoBitrateBps,
      minManualBitrateMbps: MIN_MANUAL_BITRATE_MBPS,
      maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
      currentBitrateBps: liveDiag.bitrateBps,
      audioBitrateKbps: desktopAudioBitrateKbps,
      selectedSourceId: selectedDesktopSource?.id ?? null,
      selectedSourceName: selectedDesktopSource?.name ?? null,
      selectedSourceKind: selectedDesktopSource?.kind ?? null,
      shareAudio: desktopShareAudio,
      isUpdatingSettings,
      currentFps: compactFpsVal,
      currentResolution: compactRes,
      hasAudioTrack: effectiveHasAudio,
      outgoingAudioMuted,
      outgoingAudioVolume,
      hotkeyLabel: overlayHotkeyLabel,
      confirmingStop: confirmStopModalOpen,
      isAuthenticated,
      userName: userName ?? null,
      selectedMode: selectedBroadcastMode,
      activeMode: activeStreamMode,
      inviteCode: privateAccessCode,
      viewerCount: activeStream?.viewerCount ?? connectedViewers.length,
      audioNotice: captureResult?.audioNotice ?? null,
      statusMessage: null,
    };

    bridge?.updateElectronOverlayState?.(overlayPayload);
    onBroadcastSnapshotChange?.(overlayPayload);
  }, [
    phase,
    captureResult,
    nativeBroadcastMeta,
    desktopPerfSupported,
    effectiveMaxManualBitrateMbps,
    quality,
    fps,
    manualBitrateMbps,
    desktopAudioBitrateKbps,
    selectedDesktopSource,
    desktopShareAudio,
    isUpdatingSettings,
    liveDiag.txWidth,
    liveDiag.txHeight,
    liveDiag.encodeFps,
    liveDiag.captureFps,
    liveDiag.bitrateBps,
    activeStream?.title,
    activeStream?.viewerCount,
    connectedViewers.length,
    title,
    outgoingAudioMuted,
    outgoingAudioVolume,
    confirmStopModalOpen,
    isAuthenticated,
    userName,
    selectedBroadcastMode,
    activeStreamMode,
    privateAccessCode,
    shortcutMap?.floatingPanelToggle?.enabled,
    shortcutMap?.floatingPanelToggle?.label,
    onBroadcastSnapshotChange,
  ]);

  const handleToggleFloatingPanel = () => {
    if (!getPlatformCapabilities().supportsGlobalF10MiniPanel) return;
    if (phase !== 'live') return;
    const isElectron = Boolean(window.blackStreamDesktop?.toggleAlwaysOnTopOverlay);
    if (isElectron) {
      window.blackStreamDesktop?.toggleAlwaysOnTopOverlay?.(!floatingPanelOpen);
      return;
    }
    if (getDocumentPiPApi() && floatingPanelRef.current) {
      if (isFloatingPanelExternalRef.current) {
        floatingPanelRef.current.closeExternalPiP();
        setFloatingPanelOpen(false);
        return;
      }
      void floatingPanelRef.current.openExternalPiPFromGesture().then((opened) => {
        if (opened) {
          setFloatingPanelOpen(false);
        } else {
          setFloatingPanelOpen((prev) => !prev);
        }
      });
      return;
    }
    setFloatingPanelOpen((prev) => !prev);
  };

  // Populate always-fresh shortcut handlers for App-level dispatcher
  latestShortcutActionsRef.current = {
    toggleFloatingPanel: () => {
      if (!getPlatformCapabilities().supportsGlobalF10MiniPanel) return;
      if (phase === 'live') {
        handleToggleFloatingPanel();
      } else if (phase === 'setup') {
        setShortcutConflictNotice(
          'Inicie a transmissão para abrir o painel rápido sobre jogos.',
        );
        window.setTimeout(() => setShortcutConflictNotice(null), 2600);
      }
    },
    toggleLiveControlsPanel: () => {
      if (phase === 'live') {
        setLiveControlsVisible((prev) => !prev);
      }
    },
    startBroadcast: () => {
      if (
        phase === 'setup' &&
        captureTestPhase !== 'running' &&
        !(!isAuthenticatedRef.current && authLoadingRef.current)
      ) {
        void handleStartBroadcast();
      }
    },
    startSilentDesktopBroadcast: (req) => {
      if (
        phase === 'setup' &&
        captureTestPhase !== 'running' &&
        !(!isAuthenticatedRef.current && authLoadingRef.current)
      ) {
        void startOrSwitchDesktopSourceDirectly('start', req);
      }
    },
    requestStopBroadcast: () => {
      if (phase === 'live') {
        setConfirmStopModalOpen(true);
      }
    },
    selectSource: () => {
      if (
        phase === 'setup' &&
        captureTestPhase !== 'running' &&
        !(!isAuthenticatedRef.current && authLoadingRef.current)
      ) {
        void handleStartBroadcast();
      } else if (
        phase === 'live' &&
        !isSwitchingSource &&
        !isUpdatingSettings &&
        !isNetworkReconnecting
      ) {
        void handleSwitchShareSource();
      }
    },
    switchSource: () => {
      if (
        phase === 'live' &&
        !isSwitchingSource &&
        !isUpdatingSettings &&
        !isNetworkReconnecting
      ) {
        void handleSwitchShareSource();
      }
    },
    setDesktopSource: (src) => {
      setSelectedDesktopSource(src);
      selectedDesktopSourceRef.current = src;
      if (
        phase === 'live' &&
        !isSwitchingSource &&
        !isUpdatingSettings &&
        !isNetworkReconnecting
      ) {
        void startOrSwitchDesktopSourceDirectly('switch', {
          sourceId: src.id,
          sourceName: src.name,
          sourceKind: src.kind,
          processHint: src.processHint ?? null,
          shareAudio: desktopShareAudioRef.current,
        });
      }
    },
    toggleAudio: () => {
      if (
        phase === 'live' &&
        !captureRef.current?.hasTabAudio &&
        !nativeBroadcastMetaRef.current?.hasAudio
      ) {
        setShortcutConflictNotice(
          'Nenhuma faixa de áudio foi capturada nesta transmissão.',
        );
        window.setTimeout(() => setShortcutConflictNotice(null), 2600);
        return;
      }
      void applyOutgoingAudioState(
        outgoingAudioVolumeRef.current,
        !outgoingAudioMutedRef.current,
      );
    },
    setShareAudio: (enabled: boolean) => {
      setDesktopShareAudio(enabled);
      desktopShareAudioRef.current = enabled;
    },
    applyQuality: (q: StreamQuality) => {
      if (phase === 'live') {
        void applyLiveStreamSettings(q, fpsRef.current);
      } else {
        setQuality(q);
        qualityRef.current = q;
        if (desktopPerfSupported) {
          setDesktopPerfProfile((prev) =>
            saveDesktopPerformanceProfile({
              ...prev,
              quality: q,
            }),
          );
        }
      }
    },
    applyFps: (nextFps: StreamFps) => {
      if (phase === 'live') {
        void applyLiveStreamSettings(qualityRef.current, nextFps);
      } else {
        setFps(nextFps);
        fpsRef.current = nextFps;
        if (desktopPerfSupported) {
          setDesktopPerfProfile((prev) =>
            saveDesktopPerformanceProfile({
              ...prev,
              fps: nextFps,
            }),
          );
        }
      }
    },
    applyBitrate: (nextManualMbps: number | null) => {
      void applyLiveBitrateSetting(nextManualMbps);
    },
    applyAudioBitrate: (kbps: DesktopAudioBitrateKbps) => {
      void applyDesktopAudioBitrateSetting(kbps);
    },
    setBroadcastMode: (mode: StreamMode) => {
      if (phase !== 'setup') return;
      const effectiveMode: StreamMode =
        mode === 'friends' && isAuthenticatedRef.current
          ? 'friends'
          : 'guest-private';
      userTouchedModeWhileAuthRef.current = true;
      setSelectedBroadcastMode(effectiveMode);
      selectedBroadcastModeRef.current = effectiveMode;
      onBroadcastModeChange?.(effectiveMode);
    },
    setOutgoingVolume: (v: number) => {
      void applyOutgoingAudioState(v, false);
    },
    confirmStop: () => {
      void handleStopBroadcast();
    },
  };

  useEffect(() => {
    if (!onRegisterShortcutHandlers) return;
    onRegisterShortcutHandlers({
      broadcastStart: () =>
        latestShortcutActionsRef.current.startBroadcast(),
      broadcastStopRequest: () =>
        latestShortcutActionsRef.current.requestStopBroadcast(),
    });
    return () => {
      onRegisterShortcutHandlers({});
    };
  }, [onRegisterShortcutHandlers]);

  function stopCaptureResultTracks(
    target: ScreenCaptureResult | null | undefined,
    excludeTracks?: Set<MediaStreamTrack>,
  ) {
    if (!target) return;
    const tracks = new Set<MediaStreamTrack>();
    tracks.add(target.videoTrack);
    if (target.audioTrack) {
      tracks.add(target.audioTrack);
    }
    try {
      for (const t of target.mediaStream?.getTracks?.() ?? []) {
        tracks.add(t);
      }
    } catch {
      // ignore
    }
    for (const track of tracks) {
      if (excludeTracks?.has(track)) continue;
      if (
        captureRef.current?.videoTrack === track ||
        captureRef.current?.audioTrack === track
      ) {
        continue;
      }
      try {
        track.onended = null;
        if (track.readyState !== 'ended') {
          track.stop();
        }
      } catch {
        // ignore
      }
    }
  }

  async function cleanupBroadcast(notifyServer: boolean) {
    if (endingRef.current) return;
    endingRef.current = true;
    setPendingNativeVideoSettings(null);
    reconnectingLoopActiveRef.current = false;
    setIsNetworkReconnecting(false);
    setReconnectAttempt(0);

    const currentSession = sessionRef.current;
    const currentCapture = captureRef.current;
    const currentRoom = roomRef.current;
    const currentP2p = p2pSessionRef.current;
    const currentNativeP2p = nativeP2pSessionRef.current;
    const currentMode = activeStreamModeRef.current;

    // Immediately tombstone and clear sessionRef BEFORE async media teardown so
    // no late heartbeat or 404 auto-rejoin can fire for an intentionally ended live.
    if (notifyServer && currentSession) {
      endedRoomNamesRef.current.add(currentSession.roomName);
    }
    sessionRef.current = null;

    // Prioritize authenticated server notification in parallel with WebRTC teardown
    const serverEndPromise =
      notifyServer && currentSession
        ? endStreamSession(
            currentSession.roomName,
            currentSession.hostSecret,
            currentMode,
          )
        : null;
    if (!notifyServer) {
      window.blackStreamDesktop?.setActiveDesktopBroadcastSession?.(null);
    }

    outgoingAudioControllerRef.current.dispose();
    if (smartAudioBridgeRef.current) {
      const bridgeToDispose = smartAudioBridgeRef.current;
      smartAudioBridgeRef.current = null;
      void bridgeToDispose.dispose();
    }
    if (nativeWasapiStateUnsubRef.current) {
      try {
        nativeWasapiStateUnsubRef.current();
      } catch {
        // ignore
      }
      nativeWasapiStateUnsubRef.current = null;
    }
    if (nativeWasapiAudioActiveRef.current) {
      nativeWasapiAudioActiveRef.current = false;
      void window.blackStreamDesktop?.stopWindowsAudioSession?.().catch(() => {});
    }
    nativeBroadcastMetaRef.current = null;
    nativePrevStatsRef.current = null;
    setNativeBroadcastMeta(null);
    setDesktopSmartAudioState(null);

    if (currentCapture) {
      try {
        currentCapture.videoTrack.onended = null;
        currentCapture.videoTrack.stop();
      } catch {
        // ignore
      }
      if (currentCapture.audioTrack) {
        try {
          currentCapture.audioTrack.onended = null;
          currentCapture.audioTrack.stop();
        } catch {
          // ignore
        }
      }
      captureRef.current = null;
    }

    localVideoTrackRef.current = null;
    localAudioTrackRef.current = null;
    p2pAudioTrackRef.current = null;
    isSwitchingSourceRef.current = false;
    isShareInterruptedRef.current = false;
    setIsSwitchingSource(false);
    setIsShareInterrupted(false);
    setSwitchSourceNotice(null);
    setFloatingPanelOpen(false);
    statsSnapshotRef.current = null;
    audioStatsSnapshotRef.current = null;
    liveAudioDiagRef.current = EMPTY_AUDIO_DIAGNOSTICS;
    bitrateControllerRef.current = null;
    blackBoostTelemetryRef.current = null;
    setBlackBoostTelemetry(null);
    p2pTelemetryRef.current = null;
    audioBitrateControllerRef.current = null;
    connectionQualityRef.current = ConnectionQuality.Unknown;
    publishPlanRef.current = null;
    publishConfigRef.current = null;
    encoderSessionRef.current = null;
    activePublishTargetRef.current = null;
    demotedCodecsRef.current.clear();
    observedNvencOverloadOrMixedRef.current = false;
    lastSyncedOriginKeyRef.current = '';
    lastTelemetrySyncAtRef.current = 0;
    diagnosticHistoryRef.current.clear();
    if (historyCopyTimerRef.current !== null) {
      window.clearTimeout(historyCopyTimerRef.current);
      historyCopyTimerRef.current = null;
    }
    if (codeCopyTimerRef.current !== null) {
      window.clearTimeout(codeCopyTimerRef.current);
      codeCopyTimerRef.current = null;
    }
    if (linkCopyTimerRef.current !== null) {
      window.clearTimeout(linkCopyTimerRef.current);
      linkCopyTimerRef.current = null;
    }
    if (shareInviteTimerRef.current !== null) {
      window.clearTimeout(shareInviteTimerRef.current);
      shareInviteTimerRef.current = null;
    }
    setConnectedViewers([]);
    setViewersListExpanded(false);
    setShareInviteStatus('idle');
    updateBroadcasterDiagnostics(null);

    if (currentNativeP2p) {
      try {
        await currentNativeP2p.disconnect(notifyServer);
      } catch {
        // ignore
      }
      nativeP2pSessionRef.current = null;
    } else if (window.blackStreamDesktop?.stopExperimentalNativeEngineSession) {
      try {
        await window.blackStreamDesktop.stopExperimentalNativeEngineSession();
      } catch {
        // ignore
      }
    }

    if (currentP2p) {
      try {
        await currentP2p.disconnect(notifyServer);
      } catch {
        // ignore
      }
      p2pSessionRef.current = null;
    }

    if (currentRoom) {
      try {
        await currentRoom.disconnect(true);
      } catch {
        // ignore
      }
      roomRef.current = null;
    }

    if (serverEndPromise) {
      const endRes = await serverEndPromise;
      window.blackStreamDesktop?.setActiveDesktopBroadcastSession?.(null);
      if (!endRes.ok) {
        recordStreamLifecycleEvent({
          role: 'broadcaster',
          roomName: currentSession?.roomName ?? null,
          transport: currentP2p && !currentRoom ? 'p2p' : 'livekit',
          category: 'interruption',
          event: 'manual-end-confirmation-failed',
          reason: endRes.error ?? `HTTP ${endRes.status}`,
        });
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('blackstream:streams-refresh-requested'));
      }
    }
    sessionRef.current = null;
  }

  // Ensure tab close / navigation cleans up room & avoids ghost streams
  useEffect(() => {
    function handlePageLeave() {
      const session = sessionRef.current;
      if (session) {
        sendEndStreamBeacon(
          session.roomName,
          session.hostSecret,
          activeStreamModeRef.current,
        );
      }
    }

    window.addEventListener('pagehide', handlePageLeave);
    window.addEventListener('beforeunload', handlePageLeave);

    return () => {
      window.removeEventListener('pagehide', handlePageLeave);
      window.removeEventListener('beforeunload', handlePageLeave);
      captureTestAbortRef.current?.abort();
      isUserEndingRef.current = true;
      void cleanupBroadcast(true);
    };
  }, []);

  const lastDesktopResolutionRef =
    useRef<DesktopSelectionResolutionPayload | null>(null);

  // Forward Electron desktop source resolution telemetry (including retries, match kind, and zero silent screen fallback)
  useEffect(() => {
    const unsub = window.blackStreamDesktop?.onDesktopSelectionResolved?.((ev) => {
      lastDesktopResolutionRef.current = ev;
      recordWindowSelectionResolution({
        mode: 'electron',
        requestedSourceId: ev.requestedSourceId,
        requestedKind: ev.requestedKind,
        requestedName: ev.requestedName,
        processHint: ev.processHint,
        matchedSourceId: ev.matchedSourceId,
        matchedKind: ev.matchedKind,
        matchedBy: ev.matchedBy,
        matchAttempts: ev.matchAttempts,
        durationMs: ev.durationMs,
        fallbackToScreenOccurred: ev.fallbackToScreenOccurred,
        error: ev.error,
        timestamp: ev.timestamp,
      });
    });
    return () => {
      unsub?.();
    };
  }, []);

  // Automatically pause local <video> preview rendering when browser tab is backgrounded
  // OR (on Desktop Windows v1.0.6) when the main Electron window is unfocused/occluded
  // behind a fullscreen/borderless game — freeing GPU decode/compositor cycles without
  // interrupting WebRTC capture or publishing.
  useEffect(() => {
    if (phase !== 'live') {
      setIsTabHidden(false);
      return undefined;
    }

    let desktopPauseRequested = false;
    const recomputeHidden = () => {
      const hidden = document.visibilityState === 'hidden' || desktopPauseRequested;
      setIsTabHidden(hidden);
      if (!hidden) {
        setPreviewRecoveryTrigger((v) => v + 1);
      }
    };

    recomputeHidden();
    document.addEventListener('visibilitychange', recomputeHidden);

    const bridge = desktopPerfSupported ? getDesktopBridge() : null;
    const disposePower = bridge?.onDesktopPowerState?.((policy) => {
      desktopPauseRequested = Boolean(policy?.pauseLocalPreview);
      recomputeHidden();
    });
    void bridge?.getDesktopResourceState?.().then((policy) => {
      if (policy) {
        desktopPauseRequested = Boolean(policy.pauseLocalPreview);
        recomputeHidden();
      }
    });

    return () => {
      document.removeEventListener('visibilitychange', recomputeHidden);
      disposePower?.();
    };
  }, [phase, desktopPerfSupported]);

  // Periodic heartbeat while live with real measured WebRTC resolution & capture cadence.
  // Uses a background-safe Web Worker interval + visibility/online triggers so Chromium
  // tab throttling behind fullscreen games never starves the server TTL.
  useEffect(() => {
    if (phase !== 'live') {
      heartbeat404RecoveryCountRef.current = 0;
      return undefined;
    }

    let cancelled = false;
    let recovering404 = false;

    const runHeartbeat = () => {
      if (cancelled || endingRef.current || isUserEndingRef.current) return;
      const session = sessionRef.current;
      const room = roomRef.current;
      const p2p = p2pSessionRef.current;
      const nativeP2p = nativeP2pSessionRef.current;
      const cap = captureRef.current;
      const nativeMeta = nativeBroadcastMetaRef.current;
      const diag = liveDiagRef.current;
      if (!session || (!room && !p2p && !nativeP2p)) return;
      if (endedRoomNamesRef.current.has(session.roomName)) return;

      const count = room
        ? room.remoteParticipants.size
        : nativeP2p
          ? nativeP2p.getConnectedPeerCount()
          : p2p
            ? p2p.getConnectedPeerCount()
            : 0;
      setViewerCount(count);

      const curQuality = qualityRef.current;
      const curFps = fpsRef.current;
      const preset = QUALITY_PRESETS[curQuality];
      const maxSourceWidth = cap?.actualWidth
        ? Math.min(cap.actualWidth, preset.width)
        : (nativeMeta?.width ?? preset.width);
      const maxSourceHeight = cap?.actualHeight
        ? Math.min(cap.actualHeight, preset.height)
        : (nativeMeta?.height ?? preset.height);
      const maxSourceFps =
        cap?.actualFps && cap.actualFps > 0
          ? Math.min(cap.actualFps, curFps)
          : (nativeMeta?.fps ?? curFps);

      // Always report the real maximum capability of the captured/configured source
      // so transient encoder/BWE dips or static frames never disable 1080p/60fps for viewers,
      // while also sharing measured originDiagnostics separately.
      void sendStreamHeartbeat(
        session.roomName,
        session.hostSecret,
        {
          viewerCount: count,
          quality: curQuality,
          fps: curFps,
          actualWidth: maxSourceWidth,
          actualHeight: maxSourceHeight,
          actualFps: maxSourceFps,
          hasTabAudio: nativeMeta ? nativeMeta.hasAudio : (cap?.hasTabAudio ?? false),
          p2pConnectionPath:
            (p2p || nativeP2p) && !room ? resolveCurrentP2pConnectionPath() : undefined,
          originDiagnostics: buildOriginDiagnostics(
            diag,
            cap,
            liveAudioDiagRef.current,
            encoderSessionRef.current?.getObservabilitySnapshot() ?? null,
            blackBoostTelemetryRef.current,
            nativeMeta,
          ),
        },
        activeStreamModeRef.current,
        (viewers) => {
          heartbeat404RecoveryCountRef.current = 0;
          setConnectedViewers(viewers);
        },
        {
          onEnded: () => {
            endedRoomNamesRef.current.add(session.roomName);
            window.blackStreamDesktop?.setActiveDesktopBroadcastSession?.(null);
          },
          onNotFound: () => {
            if (
              cancelled ||
              recovering404 ||
              endingRef.current ||
              isUserEndingRef.current ||
              endedRoomNamesRef.current.has(session.roomName)
            ) {
              return;
            }
            if (heartbeat404RecoveryCountRef.current >= 2) {
              setHardwareNotice(
                'O servidor não encontrou mais o registro desta sala ativa (possível reinício do servidor). Se os espectadores não estiverem vendo a live, reinicie a transmissão.',
              );
              return;
            }
            recovering404 = true;
            heartbeat404RecoveryCountRef.current += 1;
            const currentSession = sessionRef.current;
            if (!currentSession || endedRoomNamesRef.current.has(currentSession.roomName)) {
              recovering404 = false;
              return;
            }
            void rejoinStreamSession(
              currentSession.roomName,
              currentSession.hostSecret,
              activeStreamModeRef.current,
              {
                restoreIfMissing: true,
                title: titleRef.current || undefined,
                quality: curQuality,
                fps: curFps,
                actualWidth: maxSourceWidth,
                actualHeight: maxSourceHeight,
                actualFps: maxSourceFps,
                hasTabAudio: cap?.hasTabAudio ?? false,
                displaySurface: cap?.displaySurface ?? 'unknown',
                isPrivate: activeStreamModeRef.current === 'guest-private',
                inviteCode: privateAccessCodeRef.current,
              },
            )
              .then((rejoined) => {
                if (cancelled || endingRef.current || isUserEndingRef.current) return;
                heartbeat404RecoveryCountRef.current = 0;
                if (rejoined.stream?.roomName) {
                  const nextSession = {
                    roomName: rejoined.stream.roomName,
                    hostSecret: rejoined.hostSecret || currentSession.hostSecret,
                  };
                  sessionRef.current = nextSession;
                  window.blackStreamDesktop?.setActiveDesktopBroadcastSession?.({
                    ...nextSession,
                    streamMode: activeStreamModeRef.current,
                    guestSessionToken:
                      activeStreamModeRef.current === 'guest-private'
                        ? getStoredGuestStreamSessionToken()
                        : null,
                  });
                  setActiveStream(rejoined.stream);
                }
                if (rejoined.inviteCode) {
                  setPrivateAccessCode(rejoined.inviteCode);
                }
                if (rejoined.p2p && p2pSessionRef.current) {
                  p2pSessionRef.current.refreshIceServers(
                    rejoined.p2p.iceServers as RTCIceServer[],
                    rejoined.p2p.signalingToken,
                  );
                }
                if (rejoined.p2p && nativeP2pSessionRef.current) {
                  nativeP2pSessionRef.current.refreshIceServers(
                    rejoined.p2p.iceServers as RTCIceServer[],
                    rejoined.p2p.signalingToken,
                  );
                }
              })
              .catch(() => {
                if (!cancelled) {
                  setHardwareNotice(
                    'A conexão de registro com o servidor foi perdida temporariamente; monitorando reconexão.',
                  );
                }
              })
              .finally(() => {
                recovering404 = false;
              });
          },
        },
      );
    };

    const stopHeartbeatInterval = createBackgroundSafeInterval(runHeartbeat, 6000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        runHeartbeat();
      }
    };
    const onOnline = () => {
      runHeartbeat();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);

    return () => {
      cancelled = true;
      stopHeartbeatInterval();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [phase]);

  // Proactive 2.5-hour TURN & P2P signaling credential refresh so 2h–4h+ broadcasts never drop
  useEffect(() => {
    if (phase !== 'live') return undefined;
    const TWO_AND_HALF_HOURS_MS = 2.5 * 60 * 60 * 1000;
    let cancelled = false;

    const stopRefresh = createBackgroundSafeInterval(() => {
      if (cancelled) return;
      const session = sessionRef.current;
      const p2p = p2pSessionRef.current;
      const nativeP2p = nativeP2pSessionRef.current;
      if (!session || (!p2p && !nativeP2p) || roomRef.current) return;
      void refreshStreamIceCredentials({
        roomName: session.roomName,
        streamMode: activeStreamModeRef.current,
        hostSecret: session.hostSecret,
      })
        .then((res) => {
          if (cancelled || !res) return;
          if (p2pSessionRef.current) {
            p2pSessionRef.current.refreshIceServers(
              res.iceServers as RTCIceServer[],
              res.signalingToken,
            );
          }
          if (nativeP2pSessionRef.current) {
            nativeP2pSessionRef.current.refreshIceServers(
              res.iceServers as RTCIceServer[],
              res.signalingToken,
            );
          }
        })
        .catch(() => {
          // Non-fatal: active media stays alive and next cycle/ICE restart will retry
        });
    }, TWO_AND_HALF_HOURS_MS);

    return () => {
      cancelled = true;
      stopRefresh();
    };
  }, [phase]);

  // Measure real WebRTC capture, encoder, codec, bitrate & dropped frames via RTCRtpSender.getStats()
  useEffect(() => {
    if (phase !== 'live') {
      setLiveDiag(EMPTY_DIAGNOSTICS);
      setLiveAudioDiag(EMPTY_AUDIO_DIAGNOSTICS);
      liveAudioDiagRef.current = EMPTY_AUDIO_DIAGNOSTICS;
      statsSnapshotRef.current = null;
      audioStatsSnapshotRef.current = null;
      stabilityTrackerRef.current.reset();
      webPerfGuardRef.current.reset();
      lastGameDiagnosisKeyRef.current = null;
      setStabilitySummary(null);
      setGameCaptureDiagnosis(null);
      setP2pLiveTelemetry(null);
      return undefined;
    }

    let cancelled = false;

    async function executeAdaptiveCodecSwitch(
      nextCandidate: AdaptiveCodecCandidate,
      switchReason:
        | 'stall'
        | 'slow-software'
        | 'encoder-bottleneck'
        | 'rollback-best-measured',
      measuredDiag: LiveEncoderDiagnostics,
    ) {
      const room = roomRef.current;
      const cap = captureRef.current;
      const pubCfg = publishConfigRef.current;
      const currentPlan = publishPlanRef.current;
      const sessionMgr = encoderSessionRef.current;
      if (
        !room ||
        !cap ||
        !pubCfg ||
        !currentPlan ||
        !sessionMgr ||
        cancelled ||
        endingRef.current ||
        reconfiguringRef.current ||
        isSwitchingSourceRef.current ||
        room.state !== ConnectionState.Connected ||
        cap.videoTrack.readyState !== 'live'
      ) {
        return;
      }

      reconfiguringRef.current = true;

      const previousCandidate: AdaptiveCodecCandidate = {
        codec: currentPlan.primaryCodec,
        scalabilityMode: currentPlan.scalabilityMode,
        expectedHardware: currentPlan.expectedHardware,
        reason: currentPlan.fallbackToSoftware ? 'software-safe' : 'probe-hw',
      };

      const buildPublishOptions = (
        candidate: AdaptiveCodecCandidate,
      ): TrackPublishOptions => {
        activePublishTargetRef.current = candidate;
        const nvencPolicy = getTargetedNvencPolicy(
          pubCfg.quality,
          pubCfg.fps,
          'livekit',
        );
        return {
          name: 'screen-video',
          stream: 'black-stream-av',
          source: Track.Source.ScreenShare,
          videoCodec: candidate.codec,
          scalabilityMode: candidate.scalabilityMode,
          simulcast: pubCfg.simulcastLayers.length > 0,
          screenShareSimulcastLayers:
            pubCfg.simulcastLayers.length > 0
              ? pubCfg.simulcastLayers
              : undefined,
          backupCodec: false,
          screenShareEncoding: {
            maxBitrate: pubCfg.maxBitrate,
            maxFramerate: pubCfg.fps,
            priority: 'high',
          },
          degradationPreference: resolveBroadcastDegradationPreference(
            pubCfg.quality,
            pubCfg.fps,
            {
              preserveResolutionAt60Fps: nvencPolicy.preserveResolutionAt60Fps,
              manualResolutionLock: desktopManualLockRef.current,
              networkConstrained:
                liveDiagRef.current.qualityLimitationReason === 'bandwidth',
              singleLayerConfirmedHardware:
                nvencPolicy.singleLayerRecommended &&
                liveDiagRef.current.encoderMode === 'hardware',
            },
          ),
        };
      };

      try {
        const swapRes = await switchLiveKitPublishCodecSafely({
          room,
          rawVideoTrack: cap.videoTrack,
          targetCandidate: nextCandidate,
          previousCandidate,
          buildPublishOptions,
        });

        if (swapRes.videoTrack) {
          localVideoTrackRef.current = swapRes.videoTrack;
        }

        const effectiveCandidate =
          swapRes.appliedCandidate ?? previousCandidate;

        if (!swapRes.ok) {
          recordStreamLifecycleEvent({
            role: 'broadcaster',
            roomName: sessionRef.current?.roomName ?? null,
            transport: 'livekit',
            category: 'codec-switch',
            event: swapRes.recoveredToFallback
              ? 'adaptive-codec-switch-recovered'
              : 'adaptive-codec-switch-failed',
            reason: `${previousCandidate.codec} -> ${nextCandidate.codec} (${switchReason})`,
            detail: swapRes.error ?? null,
          });
          demotedCodecsRef.current.add(nextCandidate.codec);
          demotedCodecsRef.current.delete(effectiveCandidate.codec);
          sessionMgr.revertFailedSwitch(nextCandidate.codec, effectiveCandidate);
          sessionMgr.recordPublishResult({
            action:
              switchReason === 'rollback-best-measured' ? 'rollback' : 'switch',
            fromCodec: previousCandidate.codec,
            toCodec: nextCandidate.codec,
            reason: switchReason,
            outcome: swapRes.recoveredToFallback ? 'recovered' : 'failed',
            error: swapRes.error ?? null,
          });
          if (swapRes.appliedCandidate && swapRes.recoveredToFallback) {
            sessionMgr.recordPublishResult({
              action: 'recovery',
              fromCodec: nextCandidate.codec,
              toCodec: swapRes.appliedCandidate.codec,
              reason: `recovered-after-${nextCandidate.codec}-publish-error`,
              outcome: 'published',
              error: swapRes.error ?? null,
            });
          }
          publishPlanRef.current = {
            primaryCodec: effectiveCandidate.codec,
            backupCodec: false,
            scalabilityMode: effectiveCandidate.scalabilityMode,
            expectedHardware: effectiveCandidate.expectedHardware,
            fallbackToSoftware: !effectiveCandidate.expectedHardware,
            notice: null,
          };
          setHardwareNotice(
            swapRes.recoveredToFallback
              ? `Não foi possível publicar em ${nextCandidate.codec.toUpperCase()}; transmissão mantida em ${effectiveCandidate.codec.toUpperCase()}.`
              : `Não foi possível concluir a troca segura de codec ao vivo (${swapRes.error ?? 'erro desconhecido'}).`,
          );
          return;
        }

        if (switchReason !== 'rollback-best-measured') {
          demotedCodecsRef.current.add(previousCandidate.codec);
        }
        recordStreamLifecycleEvent({
          role: 'broadcaster',
          roomName: sessionRef.current?.roomName ?? null,
          transport: 'livekit',
          category: 'codec-switch',
          event:
            switchReason === 'rollback-best-measured'
              ? 'adaptive-codec-rollback-published'
              : 'adaptive-codec-switch-published',
          reason: `${previousCandidate.codec} -> ${nextCandidate.codec} (${switchReason})`,
          detail: null,
          resolvedAt: Date.now(),
        });
        sessionMgr.confirmSwitchPublished(
          nextCandidate.codec,
          switchReason !== 'rollback-best-measured',
        );
        sessionMgr.recordPublishResult({
          action:
            switchReason === 'rollback-best-measured' ? 'rollback' : 'switch',
          fromCodec: previousCandidate.codec,
          toCodec: nextCandidate.codec,
          reason: switchReason,
          outcome: 'published',
          error: null,
        });

        publishPlanRef.current = {
          primaryCodec: nextCandidate.codec,
          backupCodec: false,
          scalabilityMode: nextCandidate.scalabilityMode,
          expectedHardware: nextCandidate.expectedHardware,
          fallbackToSoftware: !nextCandidate.expectedHardware,
          notice: null,
        };

        const perfCtrl = perfProtectionControllerRef.current;
        const swapNvencPolicy = getTargetedNvencPolicy(
          pubCfg.quality,
          pubCfg.fps,
          'livekit',
        );
        const fallbackPresetRes = await enforceSenderEncodingPreset(
          localVideoTrackRef.current,
          {
            quality: pubCfg.quality,
            fps: pubCfg.fps,
            nativeWidth: cap.actualWidth,
            nativeHeight: cap.actualHeight,
            manualBitrateMbps: manualBitrateMbpsRef.current,
            scalabilityMode: nextCandidate.scalabilityMode,
            performanceScaleStep: perfCtrl.getScaleStep(),
            disableExtraSimulcastLayers: perfCtrl.areExtraLayersDisabled(),
            preserveResolutionAt60Fps: swapNvencPolicy.preserveResolutionAt60Fps,
            manualResolutionLock: desktopManualLockRef.current,
          },
        );
        sessionMgr.recordNegotiationStatus({
          scalabilityModeRejected:
            fallbackPresetRes.scalabilityModeRejected ?? false,
        });
        bitrateControllerRef.current = new BroadcasterBitrateController(
          pubCfg.maxBitrate,
          {
            quality: pubCfg.quality,
            fps: pubCfg.fps,
            manualBitrateMbps: manualBitrateMbpsRef.current,
            blackBoostConfig: blackBoostConfigRef.current,
          },
        );
        const initialBoost = bitrateControllerRef.current.getBlackBoostTelemetry();
        blackBoostTelemetryRef.current = initialBoost;
        setBlackBoostTelemetry(initialBoost);
        statsSnapshotRef.current = null;

        const prevCodecLabel = (
          measuredDiag.codec || currentPlan.primaryCodec
        ).toUpperCase();
        const prevImpl = measuredDiag.encoderImplementation
          ? ` (${measuredDiag.encoderImplementation})`
          : '';
        const detailMetric =
          switchReason === 'stall'
            ? '0 frames codificados'
            : switchReason === 'rollback-best-measured'
              ? 'melhor desempenho medido na sessão'
              : `${measuredDiag.encodeTimeMs?.toFixed(1).replace('.', ',') ?? '?'} ms/frame · ${measuredDiag.encodeFps ?? 0} FPS`;

        if (!fallbackPresetRes.ok) {
          setHardwareNotice(
            `Alternado para ${nextCandidate.codec.toUpperCase()} após gargalo em ${prevCodecLabel}${prevImpl} (${detailMetric}), mas parte dos parâmetros de envio não foi aceita (${fallbackPresetRes.error ?? 'erro desconhecido'}).`,
          );
        } else if (switchReason === 'rollback-best-measured') {
          setHardwareNotice(
            `Retornado para ${nextCandidate.codec.toUpperCase()} (${detailMetric}) sem interromper a sala ou o áudio.`,
          );
        } else {
          setHardwareNotice(
            `Codificação em ${prevCodecLabel}${prevImpl} apresentou gargalo sustentado (${detailMetric}); alternado para ${nextCandidate.codec.toUpperCase()} sem interromper a sala.`,
          );
        }
      } catch {
        setHardwareNotice(
          'Não foi possível concluir a troca segura de codec ao vivo; mantendo transmissão atual.',
        );
      } finally {
        reconfiguringRef.current = false;
      }
    }

    async function pollDiagnostics() {
      const p2p = p2pSessionRef.current;
      const nativeP2p = nativeP2pSessionRef.current;
      const track = localVideoTrackRef.current;
      const rawTrack = captureRef.current?.videoTrack ?? null;
      if (cancelled) return;

      if (nativeP2p && !roomRef.current && !p2p) {
        try {
          const stats = await nativeP2p.getStats();
          if (cancelled || !stats || nativeP2pSessionRef.current !== nativeP2p) return;
          const now = Date.now();
          const meta = nativeBroadcastMetaRef.current;
          const peers = Array.isArray(stats.peers)
            ? (stats.peers as Array<Record<string, unknown>>)
            : [];
          setNativeDelivery(peers.slice(0, 4).map((p, i) =>
            `#${i+1} · ${p.state ?? '—'} · ICE ${p.iceState ?? '—'} · Quadros enviados ${p.framesSent ?? '—'} · Descartes na fila de áudio ${p.audioQueueDroppedFrames ?? '—'}`
          ).join(' | '));
          const connectedPeers = nativeP2p.getConnectedPeerCount();
          setViewerCount(connectedPeers);

          const encodedFrames =
            typeof stats.encodedFrames === 'number' ? stats.encodedFrames : 0;
          const encodedBytesTotal =
            typeof stats.encodedBytesTotal === 'number' ? stats.encodedBytesTotal : 0;
          const wgcFramesCaptured =
            typeof stats.wgcFramesCaptured === 'number' ? stats.wgcFramesCaptured : 0;
          const dxgiFramesCaptured =
            typeof stats.dxgiFramesCaptured === 'number' ? stats.dxgiFramesCaptured : 0;
          const realAvgEncodeMs =
            typeof stats.avgEncodeMs === 'number' &&
            Number.isFinite(stats.avgEncodeMs) &&
            stats.avgEncodeMs > 0
              ? Number(stats.avgEncodeMs.toFixed(1))
              : null;
          const poolDrops =
            typeof stats.poolBackpressureDrops === 'number'
              ? stats.poolBackpressureDrops
              : 0;
          let maxPeerFramesSent = 0;
          let totalPeerDrops = 0;
          let totalKeyFramesSent = 0;
          for (const p of peers) {
            if (typeof p.framesSent === 'number' && p.framesSent > maxPeerFramesSent) {
              maxPeerFramesSent = p.framesSent;
            }
            if (typeof p.queueDroppedFrames === 'number') {
              totalPeerDrops += p.queueDroppedFrames;
            }
            if (typeof p.pSliceDroppedAwaitingIdr === 'number') {
              totalPeerDrops += p.pSliceDroppedAwaitingIdr;
            }
            if (typeof p.keyFramesSent === 'number') {
              totalKeyFramesSent += p.keyFramesSent;
            }
          }

          const prev = nativePrevStatsRef.current;
          const dtSec = prev ? Math.max(0.1, (now - prev.tsMs) / 1000) : 0;
          let instantEncodeFps =
            typeof stats.encodedFps === 'number' && stats.encodedFps > 0
              ? Math.round(stats.encodedFps)
              : null;
          let instantSentFps: number | null = connectedPeers > 0 ? null : 0;
          let instantBitrateBps =
            typeof stats.encodedBitrateMbps === 'number' && stats.encodedBitrateMbps > 0
              ? Math.round(stats.encodedBitrateMbps * 1_000_000)
              : null;
          let instantCaptureFps: number | null = null;

          if (prev && dtSec >= 0.4) {
            const dEnc = encodedFrames - prev.encodedFrames;
            if (dEnc >= 0) {
              instantEncodeFps = Math.round(dEnc / dtSec);
            }
            const dSent = maxPeerFramesSent - prev.framesSent;
            if (connectedPeers > 0 && dSent >= 0) {
              instantSentFps = Math.round(dSent / dtSec);
            }
            const dBytes = encodedBytesTotal - prev.encodedBytesTotal;
            if (encodedBytesTotal > 0 && dBytes >= 0) {
              instantBitrateBps = Math.round((dBytes * 8) / dtSec);
            }
            const dWgc = wgcFramesCaptured - prev.wgcFramesCaptured;
            const dDxgi = dxgiFramesCaptured - prev.dxgiFramesCaptured;
            if (wgcFramesCaptured > 0 && dWgc >= 0) {
              instantCaptureFps = Math.round(dWgc / dtSec);
            } else if (dxgiFramesCaptured > 0 && dDxgi >= 0) {
              instantCaptureFps = Math.round(dDxgi / dtSec);
            } else {
              instantCaptureFps = 0;
            }
          }

          nativePrevStatsRef.current = {
            tsMs: now,
            encodedFrames,
            encodedBytesTotal,
            framesSent: maxPeerFramesSent,
            wgcFramesCaptured,
            dxgiFramesCaptured,
          };

          const capW =
            typeof stats.captureWidth === 'number' && stats.captureWidth > 0
              ? stats.captureWidth
              : (meta?.width ?? null);
          const capH =
            typeof stats.captureHeight === 'number' && stats.captureHeight > 0
              ? stats.captureHeight
              : (meta?.height ?? null);
          const outW =
            typeof stats.width === 'number' && stats.width > 0
              ? stats.width
              : (meta?.width ?? null);
          const outH =
            typeof stats.height === 'number' && stats.height > 0
              ? stats.height
              : (meta?.height ?? null);
          const encoderImpl =
            typeof stats.encoder === 'string' && stats.encoder.trim()
              ? `BLACK ENGINE NATIVE · ${stats.encoder.trim()}`
              : 'BLACK ENGINE NATIVE (H.264 MFT)';
          const targetMbps =
            typeof stats.targetBitrateMbps === 'number' && stats.targetBitrateMbps > 0
              ? stats.targetBitrateMbps
              : null;
          const config = blackBoostConfigRef.current;
          const manual = manualBitrateMbpsRef.current;
          const base = nativeBaseMbps(qualityRef.current, fpsRef.current, config);
          const nativeTargetBps = Math.round((targetMbps ?? manual ?? base)*1e6);
          const nativeBoostEval = nativeRateRef.current.sample(
            peers, now, base, targetMbps, config, manual, connectedPeers,
            (instantEncodeFps ?? 0) >= fpsRef.current * 0.95 &&
            (instantSentFps ?? 0) >= fpsRef.current * 0.95 &&
            (instantBitrateBps ?? 0) >= nativeTargetBps*0.8);
          const networkLoss = nativeBoostEval.worst;
          const nativeBottleneck = !prev ? 'unknown' :
            instantCaptureFps === 0 && instantEncodeFps === 0 ? 'capture' :
            instantEncodeFps === 0 && (instantCaptureFps ?? 0) > 0 ? 'gpu-encode' :
            classifyOriginBottleneck({
            targetFps: fpsRef.current,
            trackSettingsFps: fpsRef.current,
            mediaSourceFps: instantCaptureFps == null ? null : Math.min(fpsRef.current, instantCaptureFps),
            encodeFps: instantEncodeFps,
            sentFps: connectedPeers > 0 ? instantSentFps : null,
            framesEncoded: encodedFrames,
            encodeTimeMs: realAvgEncodeMs,
            encoderMode: encodedFrames > 0 ? 'hardware' : 'unknown',
            qualityLimitationReason: (networkLoss ?? 0) >= 0.03 ? 'bandwidth' : 'none',
            qualityLimitationDurationsDelta: null,
            packetLossRate: networkLoss,
            sourceHeight: capH,
            txHeight: outH,
          });

          const nativeDiag: LiveEncoderDiagnostics = {
            ...EMPTY_DIAGNOSTICS,
            encoderMode: encodedFrames > 0 ? 'hardware' : 'unknown',
            codec: 'H.264',
            sourceWidth: capW,
            sourceHeight: capH,
            captureFps: instantCaptureFps,
            trackSettingsFps: fpsRef.current,
            mediaSourceFps: instantCaptureFps,
            encodeFps: instantEncodeFps,
            sentFps: connectedPeers > 0 ? instantSentFps : 0,
            txWidth: outW,
            txHeight: outH,
            bitrateBps: instantBitrateBps,
            senderMaxBitrateBps: nativeTargetBps,
            packetLossRate: networkLoss,
            framesEncoded: encodedFrames,
            encodeTimeMs: realAvgEncodeMs,
            encoderImplementation: encoderImpl,
            powerEfficientEncoder: encodedFrames > 0,
            qualityLimitationReason: (networkLoss ?? 0) >= 0.03 ? 'bandwidth' : 'none',
            framesDropped: poolDrops + totalPeerDrops,
            keyFramesEncoded: totalKeyFramesSent,
            activeLayersCount: 1,
            activeLayerRids: ['native-h264'],
            bottleneck: nativeBottleneck,
          };

          liveDiagRef.current = nativeDiag;
          setLiveDiag(nativeDiag);

          // Show the encoder's acknowledged target, never a pending write as applied.
          const applied = nativeTargetBps/1e6;
          const rrLabel = networkLoss === null ? 'Aguardando dados de rede'
            : 'Maior perda média por espectador: ' + (networkLoss*100).toFixed(1) + '%';
          const feedbackLabel = nativeBoostEval.viewers
            ? rrLabel + ' · ' + nativeBoostEval.reporting + '/' + nativeBoostEval.viewers + ' com dados recentes'
            : 'Aguardando espectador';
          const telemetry: BlackBoostTelemetry = {
            transport: 'native', mode: config.mode, enabled: manual === null,
            baseTargetBitrateBps: (manual ?? base)*1e6, effectiveTargetBitrateBps: nativeTargetBps,
            actualSendBitrateBps: null, // Encoded bytes are not measured per-peer wire bytes.
            estimatedUploadCapacityBps: null, safeHeadroomBps: null,
            boostScale: applied/(manual ?? base),
            cappedBy: manual !== null ? 'custom-cap' : applied < base ? 'congestion' : 'none',
            bottleneck: nativeBottleneck,
            statusLabel: (manual !== null ? 'Manual' : 'Automático') + ' · ' + feedbackLabel +
              (Math.abs(applied-nativeBoostEval.effectiveTargetMbps)>=0.25
                ? ' · Alvo solicitado: ' + nativeBoostEval.effectiveTargetMbps + ' Mbps' : ''),
          };
          blackBoostTelemetryRef.current = telemetry;
          setBlackBoostTelemetry(telemetry);
          if (manual === null && nativeBoostEval.write && !reconfiguringRef.current)
            void nativeP2p.setBitrateMbps(nativeBoostEval.effectiveTargetMbps);

          if (meta?.hasAudio && stats.audioActive === true) {
            const audioDiag: LiveAudioDiagnostics = {
              codec: 'OPUS',
              bitrateBps: desktopAudioBitrateKbpsRef.current * 1000,
              targetBitrateBps: desktopAudioBitrateKbpsRef.current * 1000,
              sampleRate: 48_000,
              channelCount: 2,
              stereoSignaled: true,
              sdpFmtpLine: 'stereo=1;sprop-stereo=1;useinbandfec=1',
              trackState: 'live',
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
              voiceIsolation: false,
              audioLevel: null,
              clippingDetected: false,
              packetLossRate: null,
              jitterMs: null,
              displaySurface:
                meta.displaySurface === 'monitor' || meta.displaySurface === 'window'
                  ? meta.displaySurface
                  : 'unknown',
            };
            liveAudioDiagRef.current = audioDiag;
            setLiveAudioDiag(audioDiag);
          }
        } catch {
          // Ignore transient IPC stats timeout
        }
        return;
      }

      if (p2p && !roomRef.current) {
        try {
          const telemetry = await p2p.collectTelemetry();
          if (cancelled) return;
          p2pTelemetryRef.current = telemetry;
          setViewerCount(telemetry.connectedPeers);

          const now = Date.now();
          const rawSettings = rawTrack?.getSettings?.();
          const trackSrcW =
            typeof rawSettings?.width === 'number'
              ? rawSettings.width
              : captureRef.current?.actualWidth ?? null;
          const trackSrcH =
            typeof rawSettings?.height === 'number'
              ? rawSettings.height
              : captureRef.current?.actualHeight ?? null;
          const srcW = telemetry.mediaSourceWidth ?? trackSrcW;
          const srcH = telemetry.mediaSourceHeight ?? trackSrcH;
          const trackSettingsFps =
            typeof rawSettings?.frameRate === 'number'
              ? Math.round(rawSettings.frameRate)
              : captureRef.current?.actualFps ?? null;
          const realMediaSourceFps = telemetry.mediaSourceFps ?? null;
          const realEncodeFps = telemetry.encodeFps ?? null;
          const realSentFps = telemetry.sentFps ?? null;
          const txW = telemetry.outboundWidth ?? null;
          const txH = telemetry.outboundHeight ?? null;
          const p2pEncoderMode = classifyEncoderImplementation(
            telemetry.encoderImplementation ?? null,
            telemetry.powerEfficientEncoder ?? undefined,
          );
          const p2pBottleneck = classifyOriginBottleneck({
            targetFps: fpsRef.current,
            trackSettingsFps,
            mediaSourceFps: realMediaSourceFps,
            encodeFps: realEncodeFps,
            sentFps: realSentFps,
            framesEncoded: telemetry.framesEncodedDelta ?? null,
            encodeTimeMs: telemetry.encodeTimeMs ?? null,
            encoderMode: p2pEncoderMode,
            qualityLimitationReason: telemetry.qualityLimitationReason ?? null,
            qualityLimitationDurationsDelta:
              telemetry.qualityLimitationDurationsDelta ?? null,
            packetLossRate: telemetry.packetLossRate,
            sourceHeight: srcH,
            txHeight: txH,
          });
          const perPeerTargetBps = computePerPeerBitrateBps(
            {
              quality: qualityRef.current,
              fps: fpsRef.current,
              manualBitrateMbps: manualBitrateMbpsRef.current,
              maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
            },
            Math.max(1, telemetry.connectedPeers),
          );
          const p2pDiag: LiveEncoderDiagnostics = {
            ...EMPTY_DIAGNOSTICS,
            encoderMode: p2pEncoderMode,
            codec: telemetry.codec,
            sourceWidth: srcW,
            sourceHeight: srcH,
            captureFps: realMediaSourceFps,
            trackSettingsFps,
            mediaSourceFps: realMediaSourceFps,
            encodeFps: realEncodeFps,
            sentFps: realSentFps,
            txWidth: txW,
            txHeight: txH,
            bitrateBps:
              telemetry.perPeerOutboundBitrateBps ??
              telemetry.aggregateOutboundBitrateBps,
            senderMaxBitrateBps:
              telemetry.appliedSenderMaxBitrateBps ?? perPeerTargetBps,
            framesEncoded: telemetry.framesEncoded ?? null,
            framesDropped: telemetry.framesDropped ?? null,
            encodeTimeMs: telemetry.encodeTimeMs ?? null,
            encoderImplementation: telemetry.encoderImplementation ?? null,
            qualityLimitationReason: telemetry.qualityLimitationReason ?? null,
            qualityLimitationDurations:
              telemetry.qualityLimitationDurations ?? null,
            qualityLimitationDurationsDelta:
              telemetry.qualityLimitationDurationsDelta ?? null,
            availableOutgoingBitrate: telemetry.availableOutgoingBitrateBps ?? null,
            packetLossRate: telemetry.packetLossRate,
            jitterMs: telemetry.jitterMs,
            rttMs: telemetry.rttMs,
            bottleneck: p2pBottleneck,
            activeLayersCount: telemetry.connectedPeers > 0 ? 1 : 0,
            qpDelta: telemetry.qpDelta ?? null,
            framesEncodedDelta: telemetry.framesEncodedDelta ?? null,
            packetSendDelayMs: telemetry.packetSendDelayMs ?? null,
            keyFramesEncoded: telemetry.keyFramesEncoded ?? null,
            powerEfficientEncoder: telemetry.powerEfficientEncoder ?? null,
          };
          liveDiagRef.current = p2pDiag;
          setLiveDiag(p2pDiag);
          setP2pLiveTelemetry(telemetry);
          const nextP2pStability = stabilityTrackerRef.current.record({
            timestamp: now,
            targetFps: fpsRef.current,
            capturedFps: p2pDiag.captureFps,
            encodedFps: p2pDiag.encodeFps,
            sentFps: p2pDiag.sentFps,
            bitrateBps: p2pDiag.bitrateBps,
            rttMs: p2pDiag.rttMs,
            jitterMs: p2pDiag.jitterMs,
            packetLossRate: p2pDiag.packetLossRate,
            encodeTimeMs: p2pDiag.encodeTimeMs,
          });
          const nextP2pGameDiag = classifyGameCaptureDiagnosis({
            targetFps: fpsRef.current,
            capturedFps: p2pDiag.captureFps,
            encodedFps: p2pDiag.encodeFps,
            encodeTimeMs: p2pDiag.encodeTimeMs,
            encoderMode: p2pDiag.encoderMode,
            displaySurface: captureRef.current?.displaySurface ?? 'unknown',
            sourceWidth: p2pDiag.sourceWidth,
            sourceHeight: p2pDiag.sourceHeight,
            encodedWidth: p2pDiag.txWidth,
            encodedHeight: p2pDiag.txHeight,
            crossAdapterCopyLikely:
              (desktopSysTelemetryRef.current?.gpu?.gpuCount ?? 0) > 1 &&
              desktopGpuPreferenceRef.current !== 'auto',
            isDesktop: desktopPerfSupported,
          });
          const nextP2pDiagKey = `${nextP2pGameDiag.category}|${nextP2pGameDiag.title}`;
          if (
            diagnosticsExpandedRef.current ||
            lastGameDiagnosisKeyRef.current !== nextP2pDiagKey
          ) {
            lastGameDiagnosisKeyRef.current = nextP2pDiagKey;
            setStabilitySummary(nextP2pStability);
            setGameCaptureDiagnosis(nextP2pGameDiag);
          }
          diagnosticHistoryRef.current.push(
            createBroadcasterDiagnosticSample(p2pDiag, now),
          );
          if (chromiumBenchRecorderRef.current.isActive()) {
            const rawTrackSettings = captureRef.current?.videoTrack?.getSettings?.() as
              | (MediaTrackSettings & { displaySurface?: string; resizeMode?: string })
              | undefined;
            chromiumBenchRecorderRef.current.record({
              timestampMs: now,
              trackSettings: {
                width: typeof rawTrackSettings?.width === 'number' ? rawTrackSettings.width : null,
                height: typeof rawTrackSettings?.height === 'number' ? rawTrackSettings.height : null,
                frameRate:
                  typeof rawTrackSettings?.frameRate === 'number'
                    ? rawTrackSettings.frameRate
                    : null,
                displaySurface:
                  rawTrackSettings?.displaySurface ?? captureRef.current?.displaySurface ?? null,
                resizeMode: rawTrackSettings?.resizeMode ?? null,
              },
              mediaSourceFps: telemetry.mediaSourceFps ?? null,
              framesEncoded: telemetry.framesEncoded ?? null,
              framesSent: telemetry.framesSent ?? null,
              framesDropped: telemetry.framesDropped ?? null,
              totalEncodeTimeSec: telemetry.totalEncodeTimeSec ?? null,
              encodeFps: realEncodeFps,
              sentFps: realSentFps,
              encodeTimeMs: telemetry.encodeTimeMs ?? null,
              qualityLimitationReason: telemetry.qualityLimitationReason ?? null,
              qualityLimitationDurations: telemetry.qualityLimitationDurations ?? null,
              encoderImplementation: telemetry.encoderImplementation ?? null,
              powerEfficientEncoder: telemetry.powerEfficientEncoder ?? null,
              codec: telemetry.codec ?? null,
              hugeFramesSent: telemetry.hugeFramesSent ?? null,
              nackCount: telemetry.nackCount ?? null,
              pliCount: telemetry.pliCount ?? null,
              bitrateBps: telemetry.aggregateOutboundBitrateBps,
              outboundWidth: telemetry.outboundWidth ?? null,
              outboundHeight: telemetry.outboundHeight ?? null,
              rttMs: telemetry.rttMs,
              packetLossRate: telemetry.packetLossRate,
            });
          }

          const targetP2pBitrateBps = resolveTargetBitrateBps(
            qualityRef.current,
            fpsRef.current,
            manualBitrateMbpsRef.current,
            effectiveMaxManualBitrateMbps,
          );
          const p2pNetEval = blackNetworkEngineRef.current.evaluate({
            rttMs: telemetry.rttMs,
            jitterMs: telemetry.jitterMs,
            packetLossRate: telemetry.packetLossRate,
            availableOutgoingBitrateBps: telemetry.availableOutgoingBitrateBps ?? null,
            targetBitrateBps: targetP2pBitrateBps,
            bandwidthLimited: telemetry.qualityLimitationReason === 'bandwidth',
            candidateType: telemetry.dominantCandidateType,
            transport: 'p2p',
            now,
          });
          const desktopNetPlan = evaluateDesktopAdaptiveNetworkPlan({
            availableOutgoingBitrateBps: telemetry.availableOutgoingBitrateBps ?? null,
            targetBitrateBps: targetP2pBitrateBps,
            actualBitrateBps: telemetry.aggregateOutboundBitrateBps,
            rttMs: telemetry.rttMs,
            jitterMs: telemetry.jitterMs,
            packetLossRate: telemetry.packetLossRate,
            configuredQuality: qualityRef.current,
            configuredFps: fpsRef.current,
            realEncodeFps,
            realSentFps,
            bandwidthLimited: telemetry.qualityLimitationReason === 'bandwidth',
            manualBitrateMbps: manualBitrateMbpsRef.current,
            manualQualityLocked: desktopManualLockRef.current,
            manualFpsLocked: desktopManualLockRef.current,
            previousBitrateScale: p2pNetEval.recommendedBitrateScale,
          });
          if (!bitrateControllerRef.current) {
            bitrateControllerRef.current = new BroadcasterBitrateController(
              targetP2pBitrateBps,
              {
                quality: qualityRef.current,
                fps: fpsRef.current,
                manualBitrateMbps: manualBitrateMbpsRef.current,
                blackBoostConfig: blackBoostConfigRef.current,
                maxCustomBitrateMbps: effectiveMaxManualBitrateMbps,
              },
            );
          }
          const p2pBoostEval = bitrateControllerRef.current.evaluateExternalTransport({
            transport: 'p2p',
            actualBitrateBps:
              telemetry.perPeerOutboundBitrateBps ??
              telemetry.aggregateOutboundBitrateBps,
            availableOutgoingBitrateBps: telemetry.availableOutgoingBitrateBps ?? null,
            rttMs: telemetry.rttMs,
            jitterMs: telemetry.jitterMs,
            lossRate: telemetry.packetLossRate,
            bandwidthLimited: telemetry.qualityLimitationReason === 'bandwidth',
            encodeTimeMs: telemetry.encodeTimeMs ?? null,
            targetFps: fpsRef.current,
            bottleneck: p2pBottleneck,
            now,
          });
          blackBoostTelemetryRef.current = p2pBoostEval.telemetry;
          setBlackBoostTelemetry(p2pBoostEval.telemetry);

          if (
            manualBitrateMbpsRef.current === null &&
            !reconfiguringRef.current &&
            telemetry.connectedPeers > 0
          ) {
            const networkCapScale = Math.min(
              p2pNetEval.recommendedBitrateScale,
              desktopNetPlan.effectiveBitrateScale,
            );
            // When network is under pressure (< 1.0), honor congestion cap immediately to protect FPS;
            // when network is clean (=== 1.0), allow Black Boost scale (balanced/high/custom) to apply.
            const effectiveScale =
              networkCapScale < 0.99
                ? Math.min(networkCapScale, p2pBoostEval.scale)
                : p2pBoostEval.scale;
            void p2p.applyAdaptiveBitrateScale(effectiveScale);
          }

          // Adaptive CPU/GPU freeze guard for P2P broadcasts (critical on Site/Web
          // browsers & non-locked hosts where unguarded software/iGPU encode freezes the PC).
          if (
            !reconfiguringRef.current &&
            telemetry.connectedPeers > 0 &&
            (!desktopPerfSupported ||
              (!desktopManualLockRef.current &&
                p2pDiag.qualityLimitationReason === 'cpu'))
          ) {
            const guardEval = webPerfGuardRef.current.evaluate({
              targetFps: fpsRef.current,
              encodeFps: p2pDiag.encodeFps,
              captureFps: p2pDiag.captureFps,
              encodeTimeMs: p2pDiag.encodeTimeMs,
              encoderMode: p2pDiag.encoderMode,
              qualityLimitationReason: p2pDiag.qualityLimitationReason,
              now,
            });
            if (guardEval.changed) {
              if (guardEval.state.disableLocalPreview && !previewDisabledRef.current) {
                setPreviewDisabled(true);
              }
              void p2p.applyAdaptivePerformanceGuard({
                scaleStep: guardEval.state.scaleStep,
                maxFpsCap: guardEval.state.maxFpsCap,
              });
              setHardwareNotice(guardEval.state.notice);
            }
          }

          const hwProfile =
            blackHardwareProfileRef.current ??
            buildBlackHardwareProfileFromReport(activeCapsRef.current);
          const p2pVerification = verifyActiveEncoderFromStats(
            activeCapsRef.current?.gpu ?? null,
            {
              encoderMode: p2pDiag.encoderMode,
              encoderImplementation: p2pDiag.encoderImplementation,
              codec: p2pDiag.codec,
              encodeTimeMs: p2pDiag.encodeTimeMs,
              encodeFps: p2pDiag.encodeFps,
              powerEfficientEncoder: p2pDiag.powerEfficientEncoder,
            },
          );
          const p2pComplexity = estimateSceneComplexity({
            qpDelta: p2pDiag.qpDelta,
            framesEncodedDelta: p2pDiag.framesEncodedDelta,
            actualBitrateBps: p2pDiag.bitrateBps,
            targetBitrateBps: resolveTargetBitrateBps(
              qualityRef.current,
              fpsRef.current,
              manualBitrateMbpsRef.current,
              effectiveMaxManualBitrateMbps,
            ),
            codec: p2pDiag.codec,
          });
          const p2pEngineSnap = buildBroadcasterUniversalSnapshot({
            updatedAt: now,
            transport: 'p2p',
            roomName: sessionRef.current?.roomName ?? null,
            targetQuality: qualityRef.current,
            targetFps: fpsRef.current,
            hardware: hwProfile,
            diagnostics: p2pDiag,
            verification: p2pVerification,
            complexity: p2pComplexity,
            network: p2pNetEval,
            manualBitrateMbps: manualBitrateMbpsRef.current,
            performanceProtection: perfProtectionState,
          });
          updateBroadcasterDiagnostics({
            updatedAt: now,
            roomName: sessionRef.current?.roomName ?? null,
            targetQuality: qualityRef.current,
            targetFps: fpsRef.current,
            diagnostics: p2pDiag,
            history: diagnosticHistoryRef.current.toArray(),
            audioDiagnostics: captureRef.current?.hasTabAudio
              ? liveAudioDiagRef.current
              : null,
            originDiagnostics: buildOriginDiagnostics(
              p2pDiag,
              captureRef.current,
              liveAudioDiagRef.current,
              null,
              null,
            ),
            blackEngine: p2pEngineSnap,
          });
        } catch {
          // ignore transient WebRTC P2P stats error
        }
        return;
      }

      if (!track) return;

      try {
        const audioTrack = localAudioTrackRef.current;
        const rawAudioTrack = captureRef.current?.audioTrack ?? null;
        const displaySurface = captureRef.current?.displaySurface ?? 'unknown';

        const [videoRes, audioRes] = await Promise.all([
          readLiveEncoderDiagnostics(
            track,
            rawTrack,
            statsSnapshotRef.current,
            fpsRef.current,
          ),
          rawAudioTrack
            ? readLiveAudioDiagnostics(
                audioTrack,
                rawAudioTrack,
                displaySurface,
                audioStatsSnapshotRef.current,
              )
            : Promise.resolve({
                diagnostics: {
                  ...EMPTY_AUDIO_DIAGNOSTICS,
                  displaySurface,
                },
                nextSnapshot: null,
              }),
        ]);
        if (cancelled) return;

        const { diagnostics, nextSnapshot } = videoRes;
        statsSnapshotRef.current = nextSnapshot;
        const prevLiveDiag = liveDiagRef.current;
        liveDiagRef.current = diagnostics;
        if (
          diagnosticsExpandedRef.current ||
          hasLiveSummaryChanged(prevLiveDiag, diagnostics)
        ) {
          setLiveDiag(diagnostics);
        }
        const nextLkStability = stabilityTrackerRef.current.record({
          timestamp: Date.now(),
          targetFps: fpsRef.current,
          capturedFps: diagnostics.captureFps,
          encodedFps: diagnostics.encodeFps,
          sentFps: diagnostics.sentFps,
          bitrateBps: diagnostics.bitrateBps,
          rttMs: diagnostics.rttMs,
          jitterMs: diagnostics.jitterMs,
          packetLossRate: diagnostics.packetLossRate,
          encodeTimeMs: diagnostics.encodeTimeMs,
        });
        const nextLkGameDiag = classifyGameCaptureDiagnosis({
          targetFps: fpsRef.current,
          capturedFps: diagnostics.captureFps,
          encodedFps: diagnostics.encodeFps,
          encodeTimeMs: diagnostics.encodeTimeMs,
          encoderMode: diagnostics.encoderMode,
          displaySurface: captureRef.current?.displaySurface ?? 'unknown',
          sourceWidth: diagnostics.sourceWidth,
          sourceHeight: diagnostics.sourceHeight,
          encodedWidth: diagnostics.txWidth,
          encodedHeight: diagnostics.txHeight,
          crossAdapterCopyLikely:
            (desktopSysTelemetryRef.current?.gpu?.gpuCount ?? 0) > 1 &&
            desktopGpuPreferenceRef.current !== 'auto',
          isDesktop: desktopPerfSupported,
        });
        const nextLkDiagKey = `${nextLkGameDiag.category}|${nextLkGameDiag.title}`;
        if (
          diagnosticsExpandedRef.current ||
          lastGameDiagnosisKeyRef.current !== nextLkDiagKey
        ) {
          lastGameDiagnosisKeyRef.current = nextLkDiagKey;
          setStabilitySummary(nextLkStability);
          setGameCaptureDiagnosis(nextLkGameDiag);
        }

        audioStatsSnapshotRef.current = audioRes.nextSnapshot;
        const prevAudioDiag = liveAudioDiagRef.current;
        liveAudioDiagRef.current = audioRes.diagnostics;
        if (
          diagnosticsExpandedRef.current ||
          hasAudioAlertChanged(prevAudioDiag, audioRes.diagnostics)
        ) {
          setLiveAudioDiag(audioRes.diagnostics);
        }

        const now = Date.now();
        if (chromiumBenchRecorderRef.current.isActive()) {
          const rawTrackSettings = captureRef.current?.videoTrack?.getSettings?.() as
            | (MediaTrackSettings & { displaySurface?: string; resizeMode?: string })
            | undefined;
          chromiumBenchRecorderRef.current.record({
            timestampMs: now,
            trackSettings: {
              width: typeof rawTrackSettings?.width === 'number' ? rawTrackSettings.width : null,
              height: typeof rawTrackSettings?.height === 'number' ? rawTrackSettings.height : null,
              frameRate:
                typeof rawTrackSettings?.frameRate === 'number'
                  ? rawTrackSettings.frameRate
                  : null,
              displaySurface:
                rawTrackSettings?.displaySurface ?? captureRef.current?.displaySurface ?? null,
              resizeMode: rawTrackSettings?.resizeMode ?? null,
            },
            mediaSourceFps: diagnostics.captureFps ?? null,
            framesEncoded: nextSnapshot?.framesEncoded ?? null,
            framesSent: nextSnapshot?.framesSent ?? null,
            framesDropped: diagnostics.framesDropped ?? null,
            totalEncodeTimeSec: nextSnapshot?.totalEncodeTime ?? null,
            encodeFps: diagnostics.encodeFps ?? null,
            sentFps: diagnostics.sentFps ?? null,
            encodeTimeMs: diagnostics.encodeTimeMs ?? null,
            qualityLimitationReason: diagnostics.qualityLimitationReason ?? null,
            qualityLimitationDurations: diagnostics.qualityLimitationDurations ?? null,
            encoderImplementation: diagnostics.encoderImplementation ?? null,
            powerEfficientEncoder: diagnostics.powerEfficientEncoder ?? null,
            codec: diagnostics.codec ?? null,
            hugeFramesSent: null,
            nackCount: null,
            pliCount: null,
            bitrateBps: diagnostics.bitrateBps ?? null,
            outboundWidth: diagnostics.txWidth ?? null,
            outboundHeight: diagnostics.txHeight ?? null,
            rttMs: diagnostics.rttMs ?? null,
            packetLossRate: diagnostics.packetLossRate ?? null,
          });
        }
        const plan = publishPlanRef.current;
        const sessionMgr = encoderSessionRef.current;
        const activeViewers = roomRef.current?.remoteParticipants.size ?? 0;

        const perfCtrl = perfProtectionControllerRef.current;
        let senderEncodings: RTCRtpEncodingParameters[] = [];
        try {
          senderEncodings = track.sender?.getParameters?.()?.encodings ?? [];
        } catch {
          senderEncodings = [];
        }
        const hasSimulcastLayers = senderEncodings.length > 1;
        const hasActiveExtraLayers =
          hasSimulcastLayers &&
          senderEncodings.some((enc, idx) => {
            const layerQ = resolveLayerQualityForEncoding({
              rid: enc.rid,
              index: idx,
              total: senderEncodings.length,
              topQuality: qualityRef.current,
            });
            return layerQ !== qualityRef.current && enc.active !== false;
          });

        const liveMixedSimulcast = isMixedSimulcastImplementation(
          diagnostics.encoderImplementation,
        );
        if (liveMixedSimulcast) {
          observedNvencOverloadOrMixedRef.current = true;
        }

        // Evaluate sustained measured encoding performance with hysteresis, cooldown,
        // attempt budget, and automatic rollback to best measured encoder.
        // Passes hasActiveExtraSimulcastLayers so mixed HW+SW simulcast sheds extra
        // layers to single-layer hardware FIRST instead of demoting H.264 GPU to CPU VP8.
        let pendingSwitch:
          | {
              target: AdaptiveCodecCandidate;
              reason:
                | 'stall'
                | 'slow-software'
                | 'encoder-bottleneck'
                | 'rollback-best-measured';
            }
          | null = null;

        if (
          plan &&
          sessionMgr &&
          !reconfiguringRef.current &&
          !isSwitchingSourceRef.current &&
          !endingRef.current &&
          roomRef.current?.state === ConnectionState.Connected
        ) {
          const decision = sessionMgr.ingestAndDecide({
            diagnostics,
            targetFps: fpsRef.current,
            activeViewers,
            hasActiveExtraSimulcastLayers: hasActiveExtraLayers,
            now,
          });

          if (
            (decision.action === 'switch' || decision.action === 'rollback') &&
            decision.target &&
            decision.reason
          ) {
            pendingSwitch = {
              target: decision.target,
              reason: decision.reason,
            };
          }
        }

        const probeCoordination = shouldDeferPerformanceScaleDuringCodecProbe({
          encoderSettled: sessionMgr ? sessionMgr.isSettled() : null,
          encoderSwitchInFlight: Boolean(pendingSwitch),
          hasAlternativeCodecCandidate: sessionMgr
            ? !sessionMgr.isLockedToBest()
            : false,
          encoderMode: diagnostics.encoderMode,
          isMixedSimulcast: liveMixedSimulcast,
          hasActiveExtraLayers,
        });

        const liveNvencPolicy = getTargetedNvencPolicy(
          qualityRef.current,
          fpsRef.current,
          'livekit',
          undefined,
          diagnostics,
        );
        const perfEval = perfCtrl.evaluate({
          diagnostics,
          targetQuality: qualityRef.current,
          targetFps: fpsRef.current,
          nativeWidth: captureRef.current?.actualWidth ?? null,
          nativeHeight: captureRef.current?.actualHeight ?? null,
          hasSimulcastLayers,
          hasActiveExtraLayers,
          deferDuringCodecProbe: probeCoordination.defer,
          isMixedSimulcast: liveMixedSimulcast,
          fastShedExtraLayersOnContention:
            liveNvencPolicy.fastShedExtraLayersOnContention,
          now,
        });

        if (perfEval.state.extraLayersDisabled) {
          observedNvencOverloadOrMixedRef.current = true;
        }

        const shouldReassertExtraLayerDisable =
          !perfEval.needsSenderUpdate &&
          perfCtrl.isEnabled() &&
          perfCtrl.areExtraLayersDisabled() &&
          hasActiveExtraLayers;

        const effectiveSingleLayerHw =
          diagnostics.encoderMode === 'hardware' &&
          !liveMixedSimulcast &&
          (!hasSimulcastLayers ||
            perfEval.state.extraLayersDisabled ||
            !hasActiveExtraLayers);

        // On Site/Web LiveKit broadcasts, also protect the host PC from CPU freeze
        // by pausing local preview and capping excessive FPS under sustained overload.
        if (!desktopPerfSupported && !reconfiguringRef.current) {
          const webGuardEval = webPerfGuardRef.current.evaluate({
            targetFps: fpsRef.current,
            encodeFps: diagnostics.encodeFps,
            captureFps: diagnostics.captureFps,
            encodeTimeMs: diagnostics.encodeTimeMs,
            encoderMode: diagnostics.encoderMode,
            qualityLimitationReason: diagnostics.qualityLimitationReason,
            now,
          });
          if (webGuardEval.changed) {
            if (webGuardEval.state.disableLocalPreview && !previewDisabledRef.current) {
              setPreviewDisabled(true);
            }
            if (webGuardEval.state.notice) {
              setHardwareNotice(webGuardEval.state.notice);
            }
          }
        }

        if (
          (perfEval.needsSenderUpdate || shouldReassertExtraLayerDisable) &&
          !reconfiguringRef.current
        ) {
          await enforceSenderEncodingPreset(track, {
            quality: qualityRef.current,
            fps: fpsRef.current,
            nativeWidth: captureRef.current?.actualWidth ?? null,
            nativeHeight: captureRef.current?.actualHeight ?? null,
            bitrateScale: bitrateControllerRef.current?.getCurrentScale() ?? 1,
            manualBitrateMbps: manualBitrateMbpsRef.current,
            scalabilityMode: publishPlanRef.current?.scalabilityMode,
            performanceScaleStep: perfEval.state.scaleStep,
            disableExtraSimulcastLayers: perfEval.state.extraLayersDisabled,
            restoreExtraSimulcastLayers: perfEval.restoreExtraLayers,
            preserveResolutionAt60Fps: liveNvencPolicy.preserveResolutionAt60Fps,
            manualResolutionLock: desktopManualLockRef.current,
            networkConstrained: diagnostics.qualityLimitationReason === 'bandwidth',
            singleLayerConfirmedHardware: effectiveSingleLayerHw,
          });
          if (perfEval.restoreExtraLayers) {
            const trackWithDynacast = track as unknown as {
              refreshSubscribedCodecs?: () => Promise<void>;
            };
            await trackWithDynacast.refreshSubscribedCodecs?.();
          }
        }

        if (perfEval.changed || diagnosticsExpandedRef.current) {
          setPerfProtectionState((prev) => {
            const next = perfEval.state;
            if (
              prev.enabled === next.enabled &&
              prev.scaleStep === next.scaleStep &&
              prev.extraLayersDisabled === next.extraLayersDisabled &&
              prev.sentWidth === next.sentWidth &&
              prev.sentHeight === next.sentHeight &&
              prev.lastReason === next.lastReason &&
              prev.lastEvent === next.lastEvent
            ) {
              return prev;
            }
            return next;
          });
        }

        const perfHistoryEvent:
          | BroadcasterPerformanceProtectionHistoryEvent
          | undefined = perfEval.changed
          ? {
              ativa: perfEval.state.enabled,
              degrau: perfEval.state.scaleStep,
              resolucaoEnviada: `${perfEval.state.sentWidth}×${perfEval.state.sentHeight}`,
              camadasExtrasDesligadas: perfEval.state.extraLayersDisabled,
              evento: perfEval.state.lastEvent,
              motivo: perfEval.state.lastReason,
            }
          : undefined;

        const historySample = createBroadcasterDiagnosticSample(
          diagnostics,
          now,
          perfHistoryEvent,
        );
        diagnosticHistoryRef.current.push(historySample);
        const historySnapshot = diagnosticHistoryRef.current.toArray();

        // Silent intelligent bitrate & BLACK BOOST adjustment based on real WebRTC RTT, jitter, loss & BWE
        await bitrateControllerRef.current?.step(
          track,
          connectionQualityRef.current,
          () => reconfiguringRef.current,
          {
            targetFps: fpsRef.current,
            bottleneck: diagnostics.bottleneck,
            encodeFps: diagnostics.encodeFps,
          },
        );

        const nextBlackBoost =
          bitrateControllerRef.current?.getBlackBoostTelemetry() ?? null;
        const prevBoost = blackBoostTelemetryRef.current;
        blackBoostTelemetryRef.current = nextBlackBoost;
        if (
          diagnosticsExpandedRef.current ||
          prevBoost?.mode !== nextBlackBoost?.mode ||
          prevBoost?.cappedBy !== nextBlackBoost?.cappedBy ||
          Math.abs((prevBoost?.boostScale ?? 1) - (nextBlackBoost?.boostScale ?? 1)) >= 0.03
        ) {
          setBlackBoostTelemetry(nextBlackBoost);
        }

        const adaptiveObs = sessionMgr?.getObservabilitySnapshot(now) ?? null;
        const originSnapshot = buildOriginDiagnostics(
          diagnostics,
          captureRef.current,
          audioRes.diagnostics,
          adaptiveObs,
          nextBlackBoost,
        );

        const lkNetEval = blackNetworkEngineRef.current.evaluate({
          rttMs: diagnostics.rttMs,
          jitterMs: diagnostics.jitterMs,
          packetLossRate: diagnostics.packetLossRate,
          availableOutgoingBitrateBps: diagnostics.availableOutgoingBitrate,
          targetBitrateBps: diagnostics.senderMaxBitrateBps,
          bandwidthLimited: diagnostics.qualityLimitationReason === 'bandwidth',
          transport: 'livekit',
          now,
        });
        const lkHwProfile =
          blackHardwareProfileRef.current ??
          buildBlackHardwareProfileFromReport(activeCapsRef.current);
        const lkVerification = verifyActiveEncoderFromStats(
          activeCapsRef.current?.gpu ?? null,
          {
            encoderMode: diagnostics.encoderMode,
            encoderImplementation: diagnostics.encoderImplementation,
            codec: diagnostics.codec,
            encodeTimeMs: diagnostics.encodeTimeMs,
            encodeFps: diagnostics.encodeFps,
            powerEfficientEncoder: diagnostics.powerEfficientEncoder,
          },
        );
        const lkComplexity = estimateSceneComplexity({
          qpDelta: diagnostics.qpDelta,
          framesEncodedDelta: diagnostics.framesEncodedDelta,
          actualBitrateBps: diagnostics.bitrateBps,
          targetBitrateBps: diagnostics.senderMaxBitrateBps,
          codec: diagnostics.codec,
        });
        const lkEngineSnap = buildBroadcasterUniversalSnapshot({
          updatedAt: now,
          transport: 'livekit',
          roomName: sessionRef.current?.roomName ?? null,
          targetQuality: qualityRef.current,
          targetFps: fpsRef.current,
          hardware: lkHwProfile,
          diagnostics,
          verification: lkVerification,
          complexity: lkComplexity,
          network: lkNetEval,
          manualBitrateMbps: manualBitrateMbpsRef.current,
          blackBoost: nextBlackBoost,
          performanceProtection: perfEval.state,
          encoderSettled: sessionMgr ? sessionMgr.isSettled() : null,
          coordinationNote: probeCoordination.note,
        });

        updateBroadcasterDiagnostics({
          updatedAt: now,
          roomName: sessionRef.current?.roomName ?? null,
          targetQuality: quality,
          targetFps: fps,
          diagnostics,
          history: historySnapshot,
          audioDiagnostics: rawAudioTrack ? audioRes.diagnostics : null,
          adaptiveEncoder: adaptiveObs,
          originDiagnostics: originSnapshot,
          performanceProtection: perfEval.state,
          blackBoost: nextBlackBoost,
          blackEngine: lkEngineSnap,
        });

        if (
          audioTrack &&
          audioBitrateControllerRef.current &&
          !reconfiguringRef.current
        ) {
          await audioBitrateControllerRef.current.step(
            audioTrack,
            audioRes.diagnostics,
            connectionQualityRef.current,
          );
        }

        // Promptly sync originDiagnostics to server when codec/resolution/limitation/audio/adaptive changes
        const session = sessionRef.current;
        const cap = captureRef.current;
        const aDiag = audioRes.diagnostics;
        const originSyncKey = `${diagnostics.codec ?? ''}|${diagnostics.encoderMode}|${diagnostics.encoderImplementation ?? ''}|${diagnostics.txWidth ?? ''}x${diagnostics.txHeight ?? ''}|${diagnostics.qualityLimitationReason ?? ''}|${diagnostics.bottleneck}|${aDiag.codec ?? ''}|${aDiag.channelCount ?? ''}|${aDiag.clippingDetected ? 1 : 0}|${aDiag.echoCancellation ? 1 : 0}${aDiag.noiseSuppression ? 1 : 0}${aDiag.autoGainControl ? 1 : 0}|${adaptiveObs?.currentCodec ?? ''}|${adaptiveObs?.attemptsUsed ?? 0}|${adaptiveObs?.switchHistory.length ?? 0}|${adaptiveObs?.lastDecisionReason ?? ''}|${nextBlackBoost?.mode ?? ''}:${nextBlackBoost?.boostScale.toFixed(2) ?? ''}`;
        if (
          session &&
          roomRef.current &&
          originSyncKey !== lastSyncedOriginKeyRef.current &&
          now - lastTelemetrySyncAtRef.current >= 2500
        ) {
          lastSyncedOriginKeyRef.current = originSyncKey;
          lastTelemetrySyncAtRef.current = now;
          const curQ = qualityRef.current;
          const curF = fpsRef.current;
          const presetCap = QUALITY_PRESETS[curQ];
          void sendStreamHeartbeat(
            session.roomName,
            session.hostSecret,
            {
              viewerCount: roomRef.current.remoteParticipants.size,
              quality: curQ,
              fps: curF,
              actualWidth: cap?.actualWidth
                ? Math.min(cap.actualWidth, presetCap.width)
                : presetCap.width,
              actualHeight: cap?.actualHeight
                ? Math.min(cap.actualHeight, presetCap.height)
                : presetCap.height,
              actualFps:
                cap?.actualFps && cap.actualFps > 0
                  ? Math.min(cap.actualFps, curF)
                  : curF,
              hasTabAudio: cap?.hasTabAudio ?? false,
              originDiagnostics: originSnapshot,
            },
            activeStreamModeRef.current,
          );
        }

        if (pendingSwitch) {
          void executeAdaptiveCodecSwitch(
            pendingSwitch.target,
            pendingSwitch.reason,
            diagnostics,
          );
          return;
        }

        // Inform honestly when browser runs in software encoder implementation
        if (
          hwMode !== 'disabled' &&
          plan?.expectedHardware &&
          diagnostics.encoderMode === 'software' &&
          (encoderSessionRef.current?.getAttemptedCodecs().size ?? 0) <= 1
        ) {
          const encName =
            diagnostics.encoderImplementation || diagnostics.codec || 'CPU';
          setHardwareNotice(
            `${isElectronDesktopEnvironment() ? 'O aplicativo Desktop' : 'O navegador'} está utilizando codificação por software (${encName}) neste momento; monitorando desempenho real.`,
          );
        }
      } catch {
        // Ignore transient stats read failures
      }
    }

    let timeoutId: number | null = null;

    const scheduleNextPoll = () => {
      if (cancelled) return;
      const sessionMgr = encoderSessionRef.current;
      const delayMs = nativeP2pSessionRef.current || (sessionMgr && !sessionMgr.isSettled()) ? 2000 : 5000;
      timeoutId = window.setTimeout(() => {
        void runPollCycle();
      }, delayMs);
    };

    const runPollCycle = async () => {
      if (cancelled) return;
      await pollDiagnostics();
      scheduleNextPoll();
    };

    void runPollCycle();

    return () => {
      cancelled = true;
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [phase, hwMode, quality, fps]);

  // Opt-in on-demand Chromium/WebRTC diagnostic benchmark controller (0 overhead when inactive).
  // Used in Etapa 2 physical comparison tests against native/black-engine-bench without adding UI clutter.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const triggerDownload = (filename: string, content: string, mime: string) => {
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    };

    const controller = {
      start: (opts?: {
        sceneLabel?: string | null;
        gameFpsBefore?: number | null;
        gameFpsDuring?: number | null;
        maxSamples?: number;
      }) => {
        const activeTransport: 'p2p' | 'livekit' = p2pSessionRef.current ? 'p2p' : 'livekit';
        chromiumBenchRecorderRef.current.start({
          appVersion: '1.0.6',
          transport: activeTransport,
          requestedQuality: qualityRef.current,
          requestedFps: fpsRef.current,
          manualBitrateMbps: manualBitrateMbpsRef.current,
          manualResolutionLock: desktopManualLockRef.current,
          requestedCodec: requestedCodecRef.current,
          requestedHardwareAcceleration: requestedHwModeRef.current,
          sceneLabel: opts?.sceneLabel ?? null,
          gameFpsBefore: opts?.gameFpsBefore ?? null,
          gameFpsDuring: opts?.gameFpsDuring ?? null,
          maxSamples: opts?.maxSamples,
        });
        return { started: true, transport: activeTransport };
      },
      stop: (opts?: { gameFpsBefore?: number | null; gameFpsDuring?: number | null }) => {
        const report = chromiumBenchRecorderRef.current.stop(opts);
        lastChromiumBenchReportRef.current = report;
        return report;
      },
      isActive: () => chromiumBenchRecorderRef.current.isActive(),
      getSampleCount: () => chromiumBenchRecorderRef.current.getSampleCount(),
      getLastReport: () => lastChromiumBenchReportRef.current,
      getCodecTransparency: () =>
        buildCodecAccelerationTransparency({
          requestedCodec: requestedCodecRef.current,
          negotiatedCodec: liveDiagRef.current.codec,
          encoderImplementation: liveDiagRef.current.encoderImplementation,
          requestedHardwareMode: requestedHwModeRef.current,
          effectiveEncoderMode: liveDiagRef.current.encoderMode,
        }),
      getResolutionStatus: () =>
        evaluateResolutionPreservationStatus({
          quality: qualityRef.current,
          manualResolutionLock: desktopManualLockRef.current,
          deliveredWidth: liveDiagRef.current.txWidth,
          deliveredHeight: liveDiagRef.current.txHeight,
          qualityLimitationReason: liveDiagRef.current.qualityLimitationReason,
        }),
      downloadJson: () => {
        const report = lastChromiumBenchReportRef.current;
        if (!report) return false;
        triggerDownload(
          `black-stream-chromium-bench-${report.runId}.json`,
          JSON.stringify(report, null, 2),
          'application/json;charset=utf-8',
        );
        return true;
      },
      downloadCsv: () => {
        const report = lastChromiumBenchReportRef.current;
        if (!report) return false;
        triggerDownload(
          `black-stream-chromium-bench-${report.runId}.csv`,
          chromiumBenchmarkReportToCsv(report),
          'text/csv;charset=utf-8',
        );
        return true;
      },
    };

    const win = window as unknown as {
      __blackStreamChromiumBench?: typeof controller;
    };
    win.__blackStreamChromiumBench = controller;
    return () => {
      if (win.__blackStreamChromiumBench === controller) {
        delete win.__blackStreamChromiumBench;
      }
    };
  }, []);

  async function publishScreenVideoTrack(
    room: Room,
    capture: ScreenCaptureResult,
    targetQuality: StreamQuality,
    targetFps: StreamFps,
    resolvedCaps: HardwareCapabilitiesReport | null,
  ) {
    const nvencPolicy = getTargetedNvencPolicy(
      targetQuality,
      targetFps,
      'livekit',
      resolvedCaps,
    );
    const layerPlan = buildScreenShareLayerPlan({
      quality: targetQuality,
      fps: targetFps,
      nativeWidth: capture.actualWidth,
      nativeHeight: capture.actualHeight,
      manualBitrateMbps: manualBitrateMbpsRef.current,
      maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
      maxExtraSimulcastLayers: resolveEffectiveMaxExtraSimulcastLayers(
        targetQuality,
        targetFps,
        nvencPolicy,
        resolvedCaps,
      ),
    });

    const serverVersion = (
      room.engine as { serverVersion?: string } | undefined
    )?.serverVersion;

    const effectiveHwMode = desktopPerfSupported
      ? resolveEffectiveDesktopHardwareMode(desktopGpuPreferenceRef.current, hwMode)
      : hwMode;
    requestedHwModeRef.current = effectiveHwMode;
    const desktopCodecDecision = desktopPerfSupported
      ? resolveDesktopCodecForActiveGpu({
          preferredCodec: desktopPreferredCodecRef.current,
          gpuPreference: desktopGpuPreferenceRef.current,
          hardwareMode: effectiveHwMode,
          sysTelemetry: desktopSysTelemetryRef.current,
          hwReport: resolvedCaps,
          transport: 'livekit',
        })
      : null;
    const preferredCodec = desktopPerfSupported
      ? (desktopCodecDecision?.effectiveCodec ?? desktopPreferredCodecRef.current)
      : 'auto';
    requestedCodecRef.current = preferredCodec;
    const effectiveDesktopGpu = desktopPerfSupported
      ? resolveDesktopEffectiveGpuInfo(
          resolvedCaps?.gpu ?? null,
          desktopSysTelemetryRef.current,
          desktopGpuPreferenceRef.current,
        )
      : null;
    const effectiveCaps: HardwareCapabilitiesReport | null =
      desktopPerfSupported && resolvedCaps && effectiveDesktopGpu
        ? { ...resolvedCaps, gpu: effectiveDesktopGpu }
        : resolvedCaps;

    const queue = buildAdaptiveCodecQueue({
      hwMode: effectiveHwMode,
      caps: effectiveCaps,
      roomEnabledCodecs: room.localParticipant.enabledPublishVideoCodecs,
      avoidCodecs: demotedCodecsRef.current,
      preferredCodec,
    });
    const plan = optimizePublishCodecPlan({
      hwMode: effectiveHwMode,
      caps: effectiveCaps,
      roomEnabledCodecs: room.localParticipant.enabledPublishVideoCodecs,
      usingSimulcast: layerPlan.simulcastLayers.length > 0,
      quality: targetQuality,
      fps: targetFps,
      serverVersion,
      avoidCodecs: demotedCodecsRef.current,
      preferredCodec,
      enableViewerBackupCodec: desktopPerfSupported,
    });
    const initialCandidate: AdaptiveCodecCandidate =
      queue.find((c) => c.codec === plan.primaryCodec) ?? {
        codec: plan.primaryCodec,
        scalabilityMode: plan.scalabilityMode,
        expectedHardware: plan.expectedHardware,
        reason: plan.fallbackToSoftware ? 'software-safe' : 'probe-hw',
      };
    const availableCandidateCodecs = queue.map((c) => c.codec);
    const sessionManager = new AdaptiveEncoderSessionManager({
      queue,
      initialCandidate,
      availableCandidateCodecs,
      maxSwitchAttempts: 3,
      cooldownMs: 8000,
      hysteresisSamples: 3,
    });
    encoderSessionRef.current = sessionManager;
    activePublishTargetRef.current = initialCandidate;
    publishPlanRef.current = plan;
    publishConfigRef.current = {
      simulcastLayers: layerPlan.simulcastLayers,
      maxBitrate: layerPlan.maxBitrate,
      quality: targetQuality,
      fps: targetFps,
    };
    bitrateControllerRef.current = new BroadcasterBitrateController(
      layerPlan.maxBitrate,
      {
        quality: targetQuality,
        fps: targetFps,
        manualBitrateMbps: manualBitrateMbpsRef.current,
        blackBoostConfig: blackBoostConfigRef.current,
        maxCustomBitrateMbps: effectiveMaxManualBitrateMbps,
      },
    );
    const pubBoost = bitrateControllerRef.current.getBlackBoostTelemetry();
    blackBoostTelemetryRef.current = pubBoost;
    setBlackBoostTelemetry(pubBoost);
    setHardwareNotice(plan.notice ?? null);

    let videoPublication;
    try {
      videoPublication = await room.localParticipant.publishTrack(
        capture.videoTrack,
        {
          name: 'screen-video',
          stream: 'black-stream-av',
          source: Track.Source.ScreenShare,
          videoCodec: plan.primaryCodec,
          scalabilityMode: plan.scalabilityMode,
          simulcast: layerPlan.simulcastLayers.length > 0,
          screenShareSimulcastLayers:
            layerPlan.simulcastLayers.length > 0
              ? layerPlan.simulcastLayers
              : undefined,
          backupCodec: desktopPerfSupported ? plan.backupCodec : false,
          screenShareEncoding: {
            maxBitrate: layerPlan.maxBitrate,
            maxFramerate: targetFps,
            priority: 'high',
          },
          degradationPreference: resolveBroadcastDegradationPreference(
            targetQuality,
            targetFps,
            {
              preserveResolutionAt60Fps: nvencPolicy.preserveResolutionAt60Fps,
              manualResolutionLock: desktopManualLockRef.current,
            },
          ),
        },
      );
      sessionManager.recordPublishResult({
        action: 'initial-publish',
        fromCodec: null,
        toCodec: plan.primaryCodec,
        reason: initialCandidate.reason,
        outcome: 'published',
        error: null,
      });
    } catch (publishErr) {
      const errMsg =
        publishErr instanceof Error ? publishErr.message : 'publishTrack failed';
      sessionManager.recordPublishResult({
        action: 'initial-publish',
        fromCodec: null,
        toCodec: plan.primaryCodec,
        reason: initialCandidate.reason,
        outcome: 'failed',
        error: errMsg,
      });
      if (plan.primaryCodec !== 'vp8') {
        const fallbackNotice =
          'Falha ao iniciar com codec prioritário; usando VP8 como alternativa segura.';
        const vp8FallbackCandidate: AdaptiveCodecCandidate = {
          codec: 'vp8',
          expectedHardware: false,
          reason: 'software-safe',
        };
        activePublishTargetRef.current = vp8FallbackCandidate;
        sessionManager.markCandidateFailedToPublish(plan.primaryCodec);
        sessionManager.recordExternalSwitch(vp8FallbackCandidate, true);
        publishPlanRef.current = {
          primaryCodec: 'vp8',
          backupCodec: false,
          expectedHardware: false,
          fallbackToSoftware: true,
          notice: fallbackNotice,
        };
        setHardwareNotice(fallbackNotice);
        videoPublication = await room.localParticipant.publishTrack(
          capture.videoTrack,
          {
            name: 'screen-video',
            stream: 'black-stream-av',
            source: Track.Source.ScreenShare,
            videoCodec: 'vp8',
            simulcast: layerPlan.simulcastLayers.length > 0,
            screenShareSimulcastLayers:
              layerPlan.simulcastLayers.length > 0
                ? layerPlan.simulcastLayers
                : undefined,
            backupCodec: false,
            screenShareEncoding: {
              maxBitrate: layerPlan.maxBitrate,
              maxFramerate: targetFps,
              priority: 'high',
            },
            degradationPreference: resolveBroadcastDegradationPreference(
              targetQuality,
              targetFps,
              {
                preserveResolutionAt60Fps: nvencPolicy.preserveResolutionAt60Fps,
                manualResolutionLock: desktopManualLockRef.current,
              },
            ),
          },
        );
        sessionManager.recordPublishResult({
          action: 'recovery',
          fromCodec: plan.primaryCodec,
          toCodec: 'vp8',
          reason: 'initial-publish-fallback-vp8',
          outcome: 'published',
          error: errMsg,
        });
      } else {
        throw publishErr;
      }
    }

    const publishedVideoTrack = videoPublication.videoTrack ?? null;
    localVideoTrackRef.current = publishedVideoTrack;

    // Enforce selected resolution ceiling (scaleResolutionDownBy), maxFramerate & bitrate
    // inside serialized senderLock after LiveKit's senderCreated hook finishes.
    const presetResult = await enforceSenderEncodingPreset(publishedVideoTrack, {
      quality: targetQuality,
      fps: targetFps,
      nativeWidth: capture.actualWidth,
      nativeHeight: capture.actualHeight,
      manualBitrateMbps: manualBitrateMbpsRef.current,
      scalabilityMode: publishPlanRef.current?.scalabilityMode,
      preserveResolutionAt60Fps: nvencPolicy.preserveResolutionAt60Fps,
      manualResolutionLock: desktopManualLockRef.current,
      networkConstrained:
        liveDiagRef.current.qualityLimitationReason === 'bandwidth',
      singleLayerConfirmedHardware:
        layerPlan.simulcastLayers.length === 0 &&
        liveDiagRef.current.encoderMode === 'hardware',
    });
    sessionManager.recordNegotiationStatus({
      scalabilityModeRejected: presetResult.scalabilityModeRejected ?? false,
    });
    if (!presetResult.ok) {
      setHardwareNotice(
        `Transmissão iniciada, mas ${getPlatformRuntimeTerm('definite')} não confirmou todos os parâmetros do sender (${presetResult.error ?? 'setParameters falhou'}).`,
      );
    }

    return { videoPublication, layerPlan, sessionManager };
  }

  async function applyOutgoingAudioState(
    nextVolume: number,
    nextMuted: boolean,
  ) {
    const clampedVol = Math.max(0, Math.min(1, Number(nextVolume.toFixed(2))));
    setOutgoingAudioVolume(clampedVol);
    setOutgoingAudioMuted(nextMuted);
    outgoingAudioVolumeRef.current = clampedVol;
    outgoingAudioMutedRef.current = nextMuted;

    const smartBridge = smartAudioBridgeRef.current;
    const isAppExclusiveWasapi =
      Boolean(smartBridge) &&
      smartBridge?.getState()?.mode === 'app-exclusive';

    if (isAppExclusiveWasapi && smartBridge) {
      const nextState = await smartBridge.updateMixer({
        muted: nextMuted,
        volume: clampedVol,
      });
      if (nextState) {
        setDesktopSmartAudioState(nextState);
      }
    }

    if (nativeP2pSessionRef.current) {
      await nativeP2pSessionRef.current.setAudioControl({
        volume: clampedVol,
        muted: nextMuted,
      });
      if (
        nativeWasapiAudioActiveRef.current &&
        window.blackStreamDesktop?.updateWindowsAudioMixer
      ) {
        const res = await window.blackStreamDesktop
          .updateWindowsAudioMixer({
            muted: nextMuted,
            volume: clampedVol,
          })
          .catch(() => null);
        if (res?.state) {
          setDesktopSmartAudioState(res.state);
        }
      }
    }

    if (localAudioTrackRef.current) {
      await outgoingAudioControllerRef.current.applyToLocalAudioTrack({
        localAudioTrack: localAudioTrackRef.current,
        rawAudioTrack: captureRef.current?.audioTrack ?? null,
        volume: isAppExclusiveWasapi ? 1 : clampedVol,
        muted: nextMuted,
      });
    }
  }

  async function copyTextToClipboard(value: string): Promise<boolean> {
    let copied = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied && typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = value;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.left = '-9999px';
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        copied = false;
      }
    }
    return copied;
  }

  function getGuestInviteLink(): string | null {
    if (!privateAccessCode || typeof window === 'undefined') return null;
    const baseOrigin = isElectronDesktopEnvironment()
      ? readConfiguredApiBaseUrl() || 'https://black-stream.ai.studio'
      : window.location.origin;
    return `${baseOrigin}/?invite=${encodeURIComponent(privateAccessCode)}`;
  }

  async function handleCopyPrivateCode() {
    if (!privateAccessCode) return;
    const copied = await copyTextToClipboard(privateAccessCode);
    if (copied) {
      setCodeCopyStatus('copied');
      if (codeCopyTimerRef.current !== null) {
        window.clearTimeout(codeCopyTimerRef.current);
      }
      codeCopyTimerRef.current = window.setTimeout(() => {
        setCodeCopyStatus('idle');
        codeCopyTimerRef.current = null;
      }, 2400);
    }
  }

  async function handleCopyPrivateLink() {
    const link = getGuestInviteLink();
    if (!link) return;
    const copied = await copyTextToClipboard(link);
    if (copied) {
      setLinkCopyStatus('copied');
      if (linkCopyTimerRef.current !== null) {
        window.clearTimeout(linkCopyTimerRef.current);
      }
      linkCopyTimerRef.current = window.setTimeout(() => {
        setLinkCopyStatus('idle');
        linkCopyTimerRef.current = null;
      }, 2400);
    }
  }

  async function handleSharePrivateInvite() {
    const link = getGuestInviteLink();
    if (!privateAccessCode || !link) return;
    const streamLabel =
      activeStream?.title || title.trim() || 'Live privada no BLACK STREAM';
    const shareText = `Assista à minha Live privada "${streamLabel}" no BLACK STREAM.\nCódigo: ${privateAccessCode}\nLink: ${link}`;

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `${streamLabel} — BLACK STREAM`,
          text: `Entre na minha Live privada usando o código ${privateAccessCode}`,
          url: link,
        });
        setShareInviteStatus('shared');
        if (shareInviteTimerRef.current !== null) {
          window.clearTimeout(shareInviteTimerRef.current);
        }
        shareInviteTimerRef.current = window.setTimeout(() => {
          setShareInviteStatus('idle');
          shareInviteTimerRef.current = null;
        }, 2400);
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
      }
    }

    const copied = await copyTextToClipboard(shareText);
    if (copied) {
      setShareInviteStatus('copied');
      if (shareInviteTimerRef.current !== null) {
        window.clearTimeout(shareInviteTimerRef.current);
      }
      shareInviteTimerRef.current = window.setTimeout(() => {
        setShareInviteStatus('idle');
        shareInviteTimerRef.current = null;
      }, 2400);
    }
  }

  function syncLiveKitConnectedViewers(room: Room) {
    const list: ConnectedStreamViewer[] = [];
    for (const participant of room.remoteParticipants.values()) {
      const identity = participant.identity || 'viewer';
      const isGuest = identity.startsWith('guest-');
      list.push({
        viewerIdentity: identity,
        displayName:
          participant.name?.trim() || (isGuest ? 'Convidado' : 'Espectador'),
        principalType: isGuest ? 'guest' : 'user',
        joinedAt: participant.joinedAt
          ? participant.joinedAt.getTime()
          : Date.now(),
      });
    }
    setConnectedViewers(list);
  }

  async function handleRevokeGuestInvite() {
    const session = sessionRef.current;
    if (!session || activeStreamModeRef.current !== 'guest-private') return;
    setInviteActionBusy('revoke');
    setInviteActionNotice(null);
    try {
      await revokeGuestStreamInvite(session.roomName, session.hostSecret);
      setGuestInviteRevoked(true);
      setPrivateAccessCode(null);
      setGuestInviteExpiresAt(null);
      setViewerCount(0);
      setConnectedViewers([]);
      setInviteActionNotice(
        'Convite revogado. Espectadores conectados foram desconectados e o código anterior não funciona mais.',
      );
    } catch (err) {
      setInviteActionNotice(
        err instanceof Error
          ? err.message
          : 'Não foi possível revogar o convite agora.',
      );
    } finally {
      setInviteActionBusy(null);
    }
  }

  async function handleRegenerateGuestInvite() {
    const session = sessionRef.current;
    if (!session || activeStreamModeRef.current !== 'guest-private') return;
    setInviteActionBusy('regenerate');
    setInviteActionNotice(null);
    try {
      const res = await regenerateGuestStreamInvite(
        session.roomName,
        session.hostSecret,
        inviteExpiresInMinutes,
      );
      setPrivateAccessCode(res.inviteCode);
      setGuestInviteExpiresAt(res.inviteExpiresAt);
      setGuestInviteRevoked(false);
      setViewerCount(0);
      setConnectedViewers([]);
      setInviteActionNotice(
        'Novo código e link exclusivos gerados. O convite anterior foi invalidado.',
      );
    } catch (err) {
      setInviteActionNotice(
        err instanceof Error
          ? err.message
          : 'Não foi possível gerar um novo convite agora.',
      );
    } finally {
      setInviteActionBusy(null);
    }
  }

  function attachLiveCaptureLifecycleHandlers(capture: ScreenCaptureResult) {
    const trackedAudio = capture.audioTrack;
    if (trackedAudio && (localAudioTrackRef.current || capture.hasTabAudio)) {
      trackedAudio.onended = () => {
        if (
          endingRef.current ||
          captureRef.current?.audioTrack !== trackedAudio
        ) {
          return;
        }
        outgoingAudioControllerRef.current.rebindReset();
        localAudioTrackRef.current = null;
        audioBitrateControllerRef.current = null;
        audioStatsSnapshotRef.current = null;
        liveAudioDiagRef.current = EMPTY_AUDIO_DIAGNOSTICS;
        setLiveAudioDiag(EMPTY_AUDIO_DIAGNOSTICS);
        const current = captureRef.current;
        if (!current) return;
        const updatedCapture: ScreenCaptureResult = {
          ...current,
          audioTrack: null,
          hasTabAudio: false,
          audioNotice:
            current.audioNotice ??
            `A faixa de áudio da captura foi encerrada ${isElectronDesktopEnvironment() ? 'pelo aplicativo Desktop ou sistema' : 'pelo navegador'}.`,
        };
        captureRef.current = updatedCapture;
        setCaptureResult(updatedCapture);
      };
    }

    // Never terminate the room when Chrome's native "Stop sharing" ends the track.
    // Keep the room and spectators open so the broadcaster can pick a new source.
    const trackedVideo = capture.videoTrack;
    trackedVideo.onunmute = () => {
      if (captureRef.current?.videoTrack === trackedVideo) {
        setPreviewRecoveryTrigger((v) => v + 1);
      }
    };
    trackedVideo.onended = () => {
      if (
        endingRef.current ||
        isSwitchingSourceRef.current ||
        captureRef.current?.videoTrack !== trackedVideo
      ) {
        return;
      }

      localVideoTrackRef.current = null;
      statsSnapshotRef.current = null;
      liveDiagRef.current = EMPTY_DIAGNOSTICS;
      setLiveDiag(EMPTY_DIAGNOSTICS);
      isShareInterruptedRef.current = true;
      setIsShareInterrupted(true);
      recordStreamLifecycleEvent({
        role: 'broadcaster',
        roomName: sessionRef.current?.roomName ?? null,
        transport: p2pSessionRef.current && !roomRef.current ? 'p2p' : 'livekit',
        category: 'interruption',
        event: 'capture-track-ended',
        reason: 'display-video-track-ended',
        detail: captureRef.current?.displaySurface ?? null,
      });
      setSwitchSourceNotice(
        isElectronDesktopEnvironment()
          ? 'O compartilhamento anterior foi interrompido ou a janela foi fechada. A transmissão continua aberta — clique em "Trocar compartilhamento" para escolher outra tela ou janela.'
          : 'O compartilhamento anterior foi interrompido pelo navegador ou a janela foi fechada. A transmissão continua aberta — clique em "Trocar compartilhamento" para escolher outra tela, janela ou guia.',
      );

      const current = captureRef.current;
      if (current?.audioTrack && current.audioTrack.readyState !== 'live') {
        const endedAudio = localAudioTrackRef.current;
        if (
          endedAudio &&
          roomRef.current?.state === ConnectionState.Connected
        ) {
          void roomRef.current.localParticipant
            .unpublishTrack(endedAudio, false)
            .catch(() => undefined);
        }
        outgoingAudioControllerRef.current.rebindReset();
        localAudioTrackRef.current = null;
        audioBitrateControllerRef.current = null;
        audioStatsSnapshotRef.current = null;
        liveAudioDiagRef.current = EMPTY_AUDIO_DIAGNOSTICS;
        setLiveAudioDiag(EMPTY_AUDIO_DIAGNOSTICS);
        const updatedCapture: ScreenCaptureResult = {
          ...current,
          audioTrack: null,
          hasTabAudio: false,
        };
        captureRef.current = updatedCapture;
        setCaptureResult(updatedCapture);
      }
    };
  }

  async function connectAndPublishToRoom(params: {
    wsUrl: string;
    token: string;
    roomName: string;
    hostSecret: string;
    capture: ScreenCaptureResult;
    targetQuality: StreamQuality;
    targetFps: StreamFps;
    resolvedCaps: HardwareCapabilitiesReport | null;
  }): Promise<PublicStream> {
    const {
      wsUrl,
      token,
      roomName,
      hostSecret,
      targetQuality,
      targetFps,
      resolvedCaps,
    } = params;
    let capture = params.capture;

    const targetPreset = QUALITY_PRESETS[targetQuality];
    const fallbackCaptureWidth = capture.actualWidth
      ? Math.min(capture.actualWidth, targetPreset.width)
      : targetPreset.width;
    const fallbackCaptureHeight = capture.actualHeight
      ? Math.min(capture.actualHeight, targetPreset.height)
      : targetPreset.height;

    const room = new Room({
      adaptiveStream: false,
      dynacast: false,
      stopLocalTrackOnUnpublish: false,
      disconnectOnPageLeave: true,
      videoCaptureDefaults: {
        resolution: {
          width: fallbackCaptureWidth,
          height: fallbackCaptureHeight,
          frameRate: targetFps,
        },
      },
      reconnectPolicy: new DefaultReconnectPolicy([
        150, 500, 1200, 2500, 4000, 6000, 7000,
      ]),
    });
    roomRef.current = room;

    room.localParticipant.on(
      ParticipantEvent.LocalSenderCreated,
      (sender, track) => {
        const isVideo =
          track?.kind === Track.Kind.Video || sender?.track?.kind === 'video';
        if (!isVideo) return;

        const target = activePublishTargetRef.current;
        const sessionMgr = encoderSessionRef.current;
        if (!target) return;

        // Apply publisher transceiver codec & H.264 sdpFmtpLine preferences synchronously
        // right after addTransceiver and before RTCPeerConnection.createOffer() runs.
        const senderNvencPolicy = getTargetedNvencPolicy(
          publishConfigRef.current?.quality ?? qualityRef.current,
          publishConfigRef.current?.fps ?? fpsRef.current,
          'livekit',
        );
        const prefResult = applyPublisherCodecPreferences({
          room,
          sender,
          targetCodec: target.codec,
          caps: activeCapsRef.current,
          preferBaselineH264ForNvenc:
            senderNvencPolicy.preferBaselineH264ForNvenc,
        });
        sessionMgr?.recordNegotiationStatus({
          preferredFmtpLines: prefResult.preferredFmtpLinesByCodec,
          codecPreferencesApplied: prefResult.applied,
          codecPreferencesError: prefResult.error ?? null,
        });

        // Align VP9/AV1 scalabilityMode (L1T1 vs L1T3) after LocalParticipant's synchronous
        // setDegradationPreference call and before debounced createOffer() negotiates.
        if (target.scalabilityMode && track) {
          queueMicrotask(() => {
            const pubCfg = publishConfigRef.current;
            const cap = captureRef.current;
            if (!pubCfg) return;
            const microNvencPolicy = getTargetedNvencPolicy(
              pubCfg.quality,
              pubCfg.fps,
              'livekit',
            );
            void enforceSenderEncodingPreset(track as LocalVideoTrack, {
              quality: pubCfg.quality,
              fps: pubCfg.fps,
              nativeWidth: cap?.actualWidth ?? null,
              nativeHeight: cap?.actualHeight ?? null,
              manualBitrateMbps: manualBitrateMbpsRef.current,
              maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
              scalabilityMode: target.scalabilityMode,
              preserveResolutionAt60Fps:
                microNvencPolicy.preserveResolutionAt60Fps,
            }).then((presetRes) => {
              sessionMgr?.recordNegotiationStatus({
                scalabilityModeRejected:
                  presetRes.scalabilityModeRejected ?? false,
              });
            });
          });
        }
      },
    );

    room.on(RoomEvent.ConnectionStateChanged, (state) => {
      if (roomRef.current !== room) return;
      setConnectionState(state);
      if (state === ConnectionState.Reconnecting) {
        recordStreamLifecycleEvent({
          role: 'broadcaster',
          roomName,
          transport: 'livekit',
          category: 'reconnect',
          event: 'livekit-reconnecting',
          reason: 'connection-state-reconnecting',
        });
      }
    });

    room.on(RoomEvent.LocalTrackUnpublished, (publication) => {
      if (roomRef.current !== room || endingRef.current) return;
      if (
        publication.source === Track.Source.ScreenShare &&
        (!localVideoTrackRef.current ||
          publication.track === localVideoTrackRef.current)
      ) {
        localVideoTrackRef.current = null;
      }
      if (
        publication.source === Track.Source.ScreenShareAudio &&
        (!localAudioTrackRef.current ||
          publication.track === localAudioTrackRef.current)
      ) {
        localAudioTrackRef.current = null;
        audioBitrateControllerRef.current = null;
      }
    });

    room.on(RoomEvent.Reconnected, () => {
      if (roomRef.current !== room) return;
      resolveStreamLifecycleEvents({
        role: 'broadcaster',
        roomName,
        categories: ['reconnect', 'interruption'],
      });
      recordStreamLifecycleEvent({
        role: 'broadcaster',
        roomName,
        transport: 'livekit',
        category: 'recovery',
        event: 'livekit-reconnected',
        reason: 'room-reconnected',
        resolvedAt: Date.now(),
      });
      statsSnapshotRef.current = null;
      audioStatsSnapshotRef.current = null;
      setIsNetworkReconnecting(false);
      setReconnectAttempt(0);
      const cap = captureRef.current;
      if (localVideoTrackRef.current && cap) {
        const reconnectNvencPolicy = getTargetedNvencPolicy(
          qualityRef.current,
          fpsRef.current,
          'livekit',
        );
        void enforceSenderEncodingPreset(localVideoTrackRef.current, {
          quality: qualityRef.current,
          fps: fpsRef.current,
          nativeWidth: cap.actualWidth,
          nativeHeight: cap.actualHeight,
          manualBitrateMbps: manualBitrateMbpsRef.current,
          maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
          preserveResolutionAt60Fps:
            reconnectNvencPolicy.preserveResolutionAt60Fps,
        });
      }
      if (localAudioTrackRef.current && audioBitrateControllerRef.current) {
        void enforceAudioSenderEncoding(
          localAudioTrackRef.current,
          audioBitrateControllerRef.current.getCurrentTargetBitrateBps(),
        );
      }
      const session = sessionRef.current;
      if (session && cap) {
        const curQ = qualityRef.current;
        const curF = fpsRef.current;
        const presetCap = QUALITY_PRESETS[curQ];
        void sendStreamHeartbeat(
          session.roomName,
          session.hostSecret,
          {
            viewerCount: room.remoteParticipants.size,
            quality: curQ,
            fps: curF,
            actualWidth: cap.actualWidth
              ? Math.min(cap.actualWidth, presetCap.width)
              : presetCap.width,
            actualHeight: cap.actualHeight
              ? Math.min(cap.actualHeight, presetCap.height)
              : presetCap.height,
            actualFps:
              cap.actualFps && cap.actualFps > 0
                ? Math.min(cap.actualFps, curF)
                : curF,
            hasTabAudio: cap.hasTabAudio,
            originDiagnostics: buildOriginDiagnostics(
              liveDiagRef.current,
              cap,
              liveAudioDiagRef.current,
              encoderSessionRef.current?.getObservabilitySnapshot() ?? null,
              blackBoostTelemetryRef.current,
            ),
          },
          activeStreamModeRef.current,
        );
      }
    });

    room.on(RoomEvent.ConnectionQualityChanged, (q, participant) => {
      if (roomRef.current !== room) return;
      if (participant.isLocal) {
        connectionQualityRef.current = q;
      }
    });

    room.on(RoomEvent.ParticipantConnected, () => {
      if (roomRef.current !== room) return;
      setViewerCount(room.remoteParticipants.size);
      syncLiveKitConnectedViewers(room);
    });

    room.on(RoomEvent.ParticipantDisconnected, () => {
      if (roomRef.current !== room) return;
      setViewerCount(room.remoteParticipants.size);
      syncLiveKitConnectedViewers(room);
    });

    room.on(RoomEvent.Disconnected, () => {
      if (roomRef.current !== room) return;
      if (isUserEndingRef.current || endingRef.current) return;
      recordStreamLifecycleEvent({
        role: 'broadcaster',
        roomName,
        transport: 'livekit',
        category: 'interruption',
        event: 'livekit-disconnected',
        reason: 'room-disconnected-unexpectedly',
      });
      void attemptReconnectToSameRoom();
    });

    await room.connect(wsUrl, token, {
      autoSubscribe: false,
    });
    recordRouteTransition({
      role: 'broadcaster',
      roomName,
      fromTransport: 'none',
      toTransport: 'livekit',
      reason: 'livekit-connected',
    });

    const initialNvencPolicy = getTargetedNvencPolicy(
      targetQuality,
      targetFps,
      'livekit',
    );
    let effectiveLayerPlan = buildScreenShareLayerPlan({
      quality: targetQuality,
      fps: targetFps,
      nativeWidth: capture.actualWidth,
      nativeHeight: capture.actualHeight,
      manualBitrateMbps: manualBitrateMbpsRef.current,
      maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
      maxExtraSimulcastLayers: resolveEffectiveMaxExtraSimulcastLayers(
        targetQuality,
        targetFps,
        initialNvencPolicy,
        resolvedCaps,
      ),
    });
    let sessionManager: AdaptiveEncoderSessionManager | null =
      encoderSessionRef.current;

    if (capture.videoTrack.readyState === 'live') {
      const pubRes = await publishScreenVideoTrack(
        room,
        capture,
        targetQuality,
        targetFps,
        resolvedCaps,
      );
      effectiveLayerPlan = pubRes.layerPlan;
      sessionManager = pubRes.sessionManager;
    } else {
      isShareInterruptedRef.current = true;
      setIsShareInterrupted(true);
    }

    let audioTrackPublished = false;
    if (capture.audioTrack && capture.audioTrack.readyState === 'live') {
      try {
        const audioPlan = buildDisplayAudioPublishOptions(
          capture.audioTrack,
          capture.displaySurface,
          desktopPerfSupported
            ? { desktopAudioBitrateKbps: desktopAudioBitrateKbpsRef.current }
            : undefined,
        );
        audioBitrateControllerRef.current = new AdaptiveAudioBitrateController(
          audioPlan.forceStereo,
          audioPlan.targetBitrateBps,
        );
        const audioPub = await room.localParticipant.publishTrack(
          capture.audioTrack,
          audioPlan.publishOptions,
        );
        const publishedAudioTrack = audioPub?.audioTrack ?? null;
        localAudioTrackRef.current = publishedAudioTrack;
        audioTrackPublished = Boolean(audioPub?.track);
        if (publishedAudioTrack) {
          await enforceAudioSenderEncoding(
            publishedAudioTrack,
            audioPlan.targetBitrateBps,
          );
          const isAppExclusiveWasapi =
            smartAudioBridgeRef.current?.getState()?.mode === 'app-exclusive';
          if (
            outgoingAudioMutedRef.current ||
            (!isAppExclusiveWasapi && outgoingAudioVolumeRef.current < 0.99)
          ) {
            await outgoingAudioControllerRef.current.applyToLocalAudioTrack({
              localAudioTrack: publishedAudioTrack,
              rawAudioTrack: capture.audioTrack,
              volume: isAppExclusiveWasapi
                ? 1
                : outgoingAudioVolumeRef.current,
              muted: outgoingAudioMutedRef.current,
            });
          }
        }
      } catch {
        localAudioTrackRef.current = null;
        audioBitrateControllerRef.current = null;
        audioTrackPublished = false;
      }
    }

    if (capture.hasTabAudio && !audioTrackPublished) {
      capture = {
        ...capture,
        hasTabAudio: false,
        audioNotice:
          capture.audioNotice ??
          `${isElectronDesktopEnvironment() ? 'O aplicativo Desktop' : 'O navegador'} retornou uma faixa de áudio, mas não foi possível publicá-la no LiveKit.`,
      };
      captureRef.current = capture;
      setCaptureResult(capture);
    }

    attachLiveCaptureLifecycleHandlers(capture);

    const initialAdaptive = sessionManager?.getObservabilitySnapshot() ?? null;
    const initialOriginDiag = buildOriginDiagnostics(
      liveDiagRef.current,
      capture,
      liveAudioDiagRef.current,
      initialAdaptive,
      blackBoostTelemetryRef.current,
    );
    const confirmed = await confirmStreamLive(
      roomName,
      hostSecret,
      {
        actualWidth: effectiveLayerPlan.effectiveWidth,
        actualHeight: effectiveLayerPlan.effectiveHeight,
        actualFps:
          capture.actualFps && capture.actualFps > 0
            ? Math.min(capture.actualFps, targetFps)
            : targetFps,
        hasTabAudio: capture.hasTabAudio,
        displaySurface: capture.displaySurface,
        originDiagnostics: initialOriginDiag,
      },
      activeStreamModeRef.current,
    );

    setActiveStream(confirmed);
    notifyPresenceHeartbeat('stream-confirmed', { force: true });
    setViewerCount(room.remoteParticipants.size);
    syncLiveKitConnectedViewers(room);
    setConnectionState(room.state);
    return confirmed;
  }

  function createP2PLocalAudioTrackShim(
    initialTrack: MediaStreamTrack,
  ): LocalAudioTrack {
    let activeTrack = initialTrack;
    let muted = !initialTrack.enabled;
    p2pAudioTrackRef.current = initialTrack;

    const shim = {
      get isMuted() {
        return muted;
      },
      async mute() {
        muted = true;
        activeTrack.enabled = false;
      },
      async unmute() {
        muted = false;
        activeTrack.enabled = true;
      },
      async replaceTrack(nextTrack: MediaStreamTrack) {
        activeTrack = nextTrack;
        activeTrack.enabled = !muted;
        p2pAudioTrackRef.current = nextTrack;
        const p2p = p2pSessionRef.current;
        const videoTrack = captureRef.current?.videoTrack ?? null;
        if (p2p) {
          await p2p.replaceTracks(videoTrack, nextTrack);
        }
      },
    };
    return shim as unknown as LocalAudioTrack;
  }

  async function connectAndPublishP2P(params: {
    roomName: string;
    hostSecret: string;
    bootstrap: P2PSignalingBootstrap;
    reason: StreamTransportReason;
    capture: ScreenCaptureResult;
    targetQuality: StreamQuality;
    targetFps: StreamFps;
  }) {
    const {
      roomName,
      hostSecret,
      bootstrap,
      capture,
      targetQuality,
      targetFps,
    } = params;

    p2pTelemetryRef.current = null;
    blackNetworkEngineRef.current.reset();
    const effectiveP2pHwMode = desktopPerfSupported
      ? resolveEffectiveDesktopHardwareMode(desktopGpuPreferenceRef.current, hwMode)
      : hwMode;
    const effectiveP2pGpu = desktopPerfSupported
      ? resolveDesktopEffectiveGpuInfo(
          activeCapsRef.current?.gpu ?? null,
          desktopSysTelemetryRef.current,
          desktopGpuPreferenceRef.current,
        )
      : null;
    const effectiveP2pCaps: HardwareCapabilitiesReport | null =
      desktopPerfSupported && activeCapsRef.current && effectiveP2pGpu
        ? { ...activeCapsRef.current, gpu: effectiveP2pGpu }
        : activeCapsRef.current;
    const p2pCodecPlan = selectUniversalEncoderPlan({
      hardwareProfile: blackHardwareProfileRef.current,
      caps: effectiveP2pCaps,
      hardwareMode: effectiveP2pHwMode,
      targetQuality,
      targetFps,
      transport: 'p2p',
    });
    const desktopP2pCodecDecision = desktopPerfSupported
      ? resolveDesktopCodecForActiveGpu({
          preferredCodec: desktopPreferredCodecRef.current,
          gpuPreference: desktopGpuPreferenceRef.current,
          hardwareMode: effectiveP2pHwMode,
          sysTelemetry: desktopSysTelemetryRef.current,
          hwReport: effectiveP2pCaps,
          transport: 'p2p',
        })
      : null;
    const resolvedP2pPrimaryCodec = desktopPerfSupported
      ? (desktopP2pCodecDecision?.p2pPrimaryCodec ?? p2pCodecPlan.primaryCodec)
      : p2pCodecPlan.primaryCodec;
    requestedCodecRef.current = resolvedP2pPrimaryCodec;
    requestedHwModeRef.current = effectiveP2pHwMode;

    // BLACK BOOST only applies to LiveKit adaptive automatic bitrate sessions;
    // clear any previous LiveKit controller/telemetry when starting P2P.
    bitrateControllerRef.current = null;
    blackBoostTelemetryRef.current = null;
    setBlackBoostTelemetry(null);

    const p2p = new P2PRoomSession({
      roomName,
      bootstrap,
      encoding: {
        quality: targetQuality,
        fps: targetFps,
        manualBitrateMbps: manualBitrateMbpsRef.current,
        maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
        manualResolutionLock: desktopManualLockRef.current,
        nativeWidth: capture.actualWidth,
        nativeHeight: capture.actualHeight,
        preferredCodec: resolvedP2pPrimaryCodec,
        hardwareCaps: effectiveP2pCaps,
      },
      callbacks: {
        onPeerCountChange: (connectedCount) => {
          setViewerCount(connectedCount);
          if (connectedCount === 0) {
            setConnectedViewers([]);
          }
          const activeSession = sessionRef.current;
          if (activeSession) {
            void sendStreamHeartbeat(
              activeSession.roomName,
              activeSession.hostSecret,
              {
                viewerCount: connectedCount,
                p2pConnectionPath: resolveCurrentP2pConnectionPath(),
              },
              activeStreamModeRef.current,
              (viewers) => {
                setConnectedViewers(viewers);
              },
            );
          }
        },
        onConnectionStateChange: (state) => {
          if (state === 'connected') {
            setConnectionState(ConnectionState.Connected);
            resolveStreamLifecycleEvents({
              role: 'broadcaster',
              roomName,
              categories: ['reconnect', 'interruption'],
            });
          } else if (state === 'reconnecting') {
            setConnectionState(ConnectionState.Reconnecting);
            recordStreamLifecycleEvent({
              role: 'broadcaster',
              roomName,
              transport: 'p2p',
              category: 'reconnect',
              event: 'p2p-reconnecting',
              reason: 'p2p-connection-reconnecting',
            });
          } else if (state === 'connecting') {
            setConnectionState(ConnectionState.Connecting);
          } else {
            setConnectionState(ConnectionState.Disconnected);
            if (state === 'failed') {
              recordStreamLifecycleEvent({
                role: 'broadcaster',
                roomName,
                transport: 'p2p',
                category: 'interruption',
                event: 'p2p-connection-failed',
                reason: 'p2p-state-failed',
              });
            }
          }
        },
        onRouteTransition: (ev) => {
          recordRouteTransition({
            role: 'broadcaster',
            roomName,
            peerId: ev.remotePeerId,
            fromTransport: ev.fromTransport,
            toTransport: ev.toTransport,
            fromCandidateType: ev.fromCandidateType,
            toCandidateType: ev.toCandidateType,
            iceState: ev.iceState,
            usingRelayFallback: ev.usingRelayFallback,
            reason: ev.reason,
          });
        },
        onError: (msg) => {
          setHardwareNotice(msg);
          recordStreamLifecycleEvent({
            role: 'broadcaster',
            roomName,
            transport: 'p2p',
            category: 'interruption',
            event: 'p2p-error',
            reason: 'p2p-session-error',
            detail: msg,
          });
        },
      },
    });
    p2pSessionRef.current = p2p;

    await p2p.connect();
    recordRouteTransition({
      role: 'broadcaster',
      roomName,
      fromTransport: 'none',
      toTransport: 'p2p',
      usingRelayFallback: false,
      reason: `p2p-connected:${params.reason}`,
    });
    await p2p.setLocalTracks(capture.videoTrack, capture.audioTrack ?? null, {
      quality: targetQuality,
      fps: targetFps,
      manualBitrateMbps: manualBitrateMbpsRef.current,
      maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
      manualResolutionLock: desktopManualLockRef.current,
      nativeWidth: capture.actualWidth,
      nativeHeight: capture.actualHeight,
      preferredCodec: resolvedP2pPrimaryCodec,
      hardwareCaps: effectiveP2pCaps,
    });
    if (desktopPerfSupported && capture.audioTrack) {
      await p2p.applyDesktopAudioBitrate(desktopAudioBitrateKbpsRef.current);
    }

    if (capture.audioTrack) {
      const audioShim = createP2PLocalAudioTrackShim(capture.audioTrack);
      localAudioTrackRef.current = audioShim;
      const isAppExclusiveWasapi =
        smartAudioBridgeRef.current?.getState()?.mode === 'app-exclusive';
      if (
        outgoingAudioMutedRef.current ||
        (!isAppExclusiveWasapi && outgoingAudioVolumeRef.current < 0.99)
      ) {
        await outgoingAudioControllerRef.current.applyToLocalAudioTrack({
          localAudioTrack: audioShim,
          rawAudioTrack: capture.audioTrack,
          volume: isAppExclusiveWasapi ? 1 : outgoingAudioVolumeRef.current,
          muted: outgoingAudioMutedRef.current,
        });
      }
    } else {
      localAudioTrackRef.current = null;
      p2pAudioTrackRef.current = null;
    }

    attachLiveCaptureLifecycleHandlers(capture);

    const preset = QUALITY_PRESETS[targetQuality];
    const reportedWidth = capture.actualWidth
      ? Math.min(capture.actualWidth, preset.width)
      : preset.width;
    const reportedHeight = capture.actualHeight
      ? Math.min(capture.actualHeight, preset.height)
      : preset.height;

    const confirmed = await confirmStreamLive(
      roomName,
      hostSecret,
      {
        actualWidth: reportedWidth,
        actualHeight: reportedHeight,
        actualFps:
          capture.actualFps && capture.actualFps > 0
            ? Math.min(capture.actualFps, targetFps)
            : targetFps,
        hasTabAudio: capture.hasTabAudio,
        displaySurface: capture.displaySurface,
        originDiagnostics: buildOriginDiagnostics(
          liveDiagRef.current,
          capture,
          liveAudioDiagRef.current,
          null,
          null,
        ),
      },
      activeStreamModeRef.current,
    );

    setActiveStream(confirmed);
    notifyPresenceHeartbeat('stream-confirmed', { force: true });
    setViewerCount(p2p.getConnectedPeerCount());
    setConnectionState(ConnectionState.Connected);
    return confirmed;
  }

  async function attemptReconnectToSameRoom() {
    const session = sessionRef.current;
    const cap = captureRef.current;
    if (
      !session ||
      !cap ||
      isUserEndingRef.current ||
      endingRef.current ||
      reconnectingLoopActiveRef.current
    ) {
      return;
    }

    reconnectingLoopActiveRef.current = true;
    setIsNetworkReconnecting(true);
    setReconnectAttempt(1);
    recordStreamLifecycleEvent({
      role: 'broadcaster',
      roomName: session.roomName,
      transport: p2pSessionRef.current && !roomRef.current ? 'p2p' : 'livekit',
      category: 'reconnect',
      event: 'broadcaster-room-reconnect-started',
      reason: 'attempt-reconnect-to-same-room',
    });
    setHardwareNotice(
      'Conexão com a rede perdida. Reconectando automaticamente à mesma sala sem desconectar os espectadores...',
    );

    const previousRoom = roomRef.current;
    const previousP2p = p2pSessionRef.current;
    roomRef.current = null;
    p2pSessionRef.current = null;
    localVideoTrackRef.current = null;
    localAudioTrackRef.current = null;
    p2pAudioTrackRef.current = null;
    audioBitrateControllerRef.current = null;
    outgoingAudioControllerRef.current.rebindReset();
    if (previousP2p) {
      try {
        await previousP2p.disconnect(false);
      } catch {
        // ignore
      }
    }
    if (previousRoom) {
      try {
        await previousRoom.disconnect(true);
      } catch {
        // ignore
      }
    }

    try {
      const maxAttempts = 14;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (
          isUserEndingRef.current ||
          endingRef.current ||
          !sessionRef.current ||
          !captureRef.current
        ) {
          return;
        }
        setReconnectAttempt(attempt);

        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          await new Promise<void>((resolve) => {
            const onOnline = () => {
              window.removeEventListener('online', onOnline);
              window.clearTimeout(waitTimer);
              resolve();
            };
            const waitTimer = window.setTimeout(() => {
              window.removeEventListener('online', onOnline);
              resolve();
            }, 3500);
            window.addEventListener('online', onOnline, { once: true });
          });
          if (isUserEndingRef.current || endingRef.current) return;
        }

        try {
          const rejoinRes = await rejoinStreamSession(
            session.roomName,
            session.hostSecret,
            activeStreamModeRef.current,
          );
          const reconfirmedCode =
            rejoinRes.inviteCode ?? rejoinRes.accessCode ?? null;

          if (rejoinRes.transport === 'p2p' && rejoinRes.p2p) {
            await connectAndPublishP2P({
              roomName: rejoinRes.stream.roomName,
              hostSecret: session.hostSecret,
              bootstrap: rejoinRes.p2p,
              reason: rejoinRes.transportReason ?? 'livekit-unavailable',
              capture: captureRef.current,
              targetQuality: qualityRef.current,
              targetFps: fpsRef.current,
            });
          } else {
            await connectAndPublishToRoom({
              wsUrl: rejoinRes.wsUrl,
              token: rejoinRes.token,
              roomName: rejoinRes.stream.roomName,
              hostSecret: session.hostSecret,
              capture: captureRef.current,
              targetQuality: qualityRef.current,
              targetFps: fpsRef.current,
              resolvedCaps: activeCapsRef.current,
            });
          }

          if (reconfirmedCode) {
            setPrivateAccessCode(reconfirmedCode);
          }
          if (rejoinRes.inviteExpiresAt !== undefined) {
            setGuestInviteExpiresAt(rejoinRes.inviteExpiresAt ?? null);
          }

          setIsNetworkReconnecting(false);
          setReconnectAttempt(0);
          resolveStreamLifecycleEvents({
            role: 'broadcaster',
            roomName: session.roomName,
            categories: ['reconnect', 'interruption'],
          });
          recordStreamLifecycleEvent({
            role: 'broadcaster',
            roomName: session.roomName,
            transport: rejoinRes.transport === 'p2p' ? 'p2p' : 'livekit',
            category: 'recovery',
            event: 'broadcaster-room-reconnected',
            reason: `reconnected-on-attempt-${attempt}`,
            resolvedAt: Date.now(),
          });
          setHardwareNotice(
            'Conexão restabelecida automaticamente na mesma sala sem encerrar a live.',
          );
          setPhase('live');
          return;
        } catch (err) {
          const status = (err as { status?: number } | undefined)?.status;
          if (status === 404 || status === 403) {
            setErrorMessage(
              'A janela de tolerância de reconexão expirou e a sala foi fechada no servidor.',
            );
            await cleanupBroadcast(false);
            setPhase('ended');
            return;
          }
          if (attempt < maxAttempts) {
            await new Promise((r) => window.setTimeout(r, 3000));
          }
        }
      }

      setErrorMessage(
        'Não foi possível restabelecer a conexão com o servidor após várias tentativas.',
      );
      await cleanupBroadcast(true);
      setPhase('ended');
    } finally {
      reconnectingLoopActiveRef.current = false;
    }
  }

  const syncDesktopActiveSession = (
    roomName: string,
    hostSecret: string,
    mode: StreamMode,
    guestToken?: string | null,
  ) => {
    window.blackStreamDesktop?.setActiveDesktopBroadcastSession?.({
      roomName,
      hostSecret,
      streamMode: mode,
      guestSessionToken:
        mode === 'guest-private'
          ? (guestToken ?? getStoredGuestStreamSessionToken())
          : null,
    });
  };

  async function startBroadcastWithCapture(
    initialCapture: ScreenCaptureResult | null,
  ) {
    captureTestAbortRef.current?.abort();
    setPreviewDisabled(true);
    setDiagnosticsExpanded(false);
    setErrorMessage(null);
    setErrorDetail(null);
    setHardwareNotice(null);
    setSwitchSourceNotice(null);
    setNeedsNewTab(false);
    setActiveStream(null);
    setPrivateAccessCode(null);
    setGuestInviteExpiresAt(null);
    setGuestInviteRevoked(false);
    setInviteActionNotice(null);
    setConnectedViewers([]);
    setViewersListExpanded(false);
    setIsNetworkReconnecting(false);
    setReconnectAttempt(0);
    endingRef.current = false;
    isUserEndingRef.current = false;
    reconnectingLoopActiveRef.current = false;
    isSwitchingSourceRef.current = false;
    isShareInterruptedRef.current = false;
    setIsSwitchingSource(false);
    setIsShareInterrupted(false);
    encoderSessionRef.current = null;
    demotedCodecsRef.current.clear();
    observedNvencOverloadOrMixedRef.current = false;
    diagnosticHistoryRef.current.clear();
    setHistoryCopyStatus('idle');
    setPhase('connecting');

    // Initial optimistic mode; re-verified against live auth session right before /start
    const initialMode: StreamMode = isAuthenticatedRef.current
      ? selectedBroadcastModeRef.current
      : 'guest-private';
    activeStreamModeRef.current = initialMode;
    setActiveStreamMode(initialMode);

    let capture: ScreenCaptureResult | null = initialCapture;

    try {
      const capsPromise = (
        onRefreshCapabilities
          ? onRefreshCapabilities()
          : detectHardwareCapabilities()
      ).catch(() => activeCaps);

      if (capture) {
        const appliedMeta = await applyVideoCaptureConstraints(
          capture.videoTrack,
          quality,
          fps,
        );
        capture = {
          ...capture,
          displaySurface: appliedMeta.displaySurface,
          actualWidth: appliedMeta.actualWidth,
          actualHeight: appliedMeta.actualHeight,
          actualFps: appliedMeta.actualFps,
          capabilityMaxFps: appliedMeta.capabilityMaxFps,
          constraintsMaxFps: appliedMeta.constraintsMaxFps,
          qualityNotice: appliedMeta.qualityNotice,
        };
      } else {
        // Trigger native browser picker immediately inside user click activation
        const requestedKind =
          preferredSurfaceRef.current === 'window'
            ? 'window'
            : preferredSurfaceRef.current === 'monitor'
              ? 'screen'
              : 'browser';
        try {
          capture = await captureExclusiveTabScreen(
            quality,
            fps,
            preferredSurfaceRef.current,
          );
          const matchedKind =
            capture.displaySurface === 'window'
              ? 'window'
              : capture.displaySurface === 'monitor'
                ? 'screen'
                : capture.displaySurface === 'browser'
                  ? 'browser'
                  : 'unknown';
          recordWindowSelectionResolution({
            mode: 'browser',
            requestedKind,
            matchedKind,
            matchedBy: 'browser-picker',
            fallbackToScreenOccurred:
              requestedKind === 'window' && matchedKind === 'screen',
          });
        } catch (capErr) {
          recordWindowSelectionResolution({
            mode: 'browser',
            requestedKind,
            matchedKind: null,
            matchedBy: 'unmatched',
            fallbackToScreenOccurred: false,
            error: capErr instanceof Error ? capErr.message : String(capErr),
          });
          throw capErr;
        }
      }

      // Authoritatively determine broadcast modality after capture selection:
      // - Authenticated account -> respects chosen modality ('friends' or 'guest-private')
      // - Visitor without account -> always 'guest-private' with high-entropy invite code
      const isDesktopApp = Boolean(getDesktopBridge());
      let resolvedAuthenticated = isAuthenticatedRef.current;
      let liveToken: string | null = null;
      if (isSupabaseConfigured()) {
        liveToken = await getSupabaseAccessToken().catch(() => null);
        if (!liveToken && resolvedAuthenticated) {
          liveToken = await getSupabaseAccessToken({ forceRefresh: true }).catch(
            () => null,
          );
        }
        if (liveToken) {
          resolvedAuthenticated = true;
        }
      }
      const targetMode: StreamMode = resolvedAuthenticated
        ? selectedBroadcastModeRef.current
        : 'guest-private';
      activeStreamModeRef.current = targetMode;
      setActiveStreamMode(targetMode);

      if (resolvedAuthenticated && isSupabaseConfigured() && liveToken) {
        // Ensure verified HttpOnly auth-bridge cookie is in sync before starting
        // either a friends live or an authenticated private-by-code live
        const synced = await syncSupabaseBackendSession(liveToken).catch(
          () => false,
        );
        if (isDesktopApp && !synced) {
          const refreshedToken = await getSupabaseAccessToken({
            forceRefresh: true,
          }).catch(() => null);
          if (refreshedToken) {
            liveToken = refreshedToken;
            await syncSupabaseBackendSession(refreshedToken, {
              forceRefresh: true,
            }).catch(() => false);
          }
        }
      }

      const resolvedCaps = (await capsPromise) ?? activeCaps;
      if (resolvedCaps) {
        setActiveCaps(resolvedCaps);
        void detectBlackHardwareProfile(resolvedCaps)
          .then((profile) => {
            blackHardwareProfileRef.current = profile;
          })
          .catch(() => {});
      }
      blackNetworkEngineRef.current.reset();
      captureRef.current = capture;
      setCaptureResult(capture);

      // Automatic connection selection: LiveKit primary -> WebRTC P2P -> STUN -> Cloudflare TURN
      const preset = QUALITY_PRESETS[quality];
      const hostName = userName?.trim() || getOrCreateAutoHostName();
      const startRequestPayload = {
        title: title.trim() || undefined,
        hostName,
        quality,
        fps,
        isPrivate: false,
        preferredTransport: 'auto' as const,
        inviteExpiresInMinutes:
          targetMode === 'guest-private' ? inviteExpiresInMinutes : null,
        actualWidth: capture.actualWidth
          ? Math.min(capture.actualWidth, preset.width)
          : preset.width,
        actualHeight: capture.actualHeight
          ? Math.min(capture.actualHeight, preset.height)
          : preset.height,
        actualFps: capture.actualFps ?? fps,
        hasTabAudio: capture.hasTabAudio,
        displaySurface: capture.displaySurface,
      };

      let startRes;
      try {
        startRes = await startStreamSession(startRequestPayload, targetMode);
      } catch (startErr) {
        if (
          isDesktopApp &&
          resolvedAuthenticated &&
          targetMode === 'friends' &&
          isSupabaseConfigured() &&
          startErr instanceof StartStreamError &&
          startErr.status === 401
        ) {
          const refreshedToken = await getSupabaseAccessToken({
            forceRefresh: true,
          }).catch(() => null);
          if (refreshedToken) {
            await syncSupabaseBackendSession(refreshedToken, {
              forceRefresh: true,
            }).catch(() => false);
            startRes = await startStreamSession(startRequestPayload, targetMode);
          } else {
            throw startErr;
          }
        } else {
          throw startErr;
        }
      }

      endedRoomNamesRef.current.delete(startRes.stream.roomName);
      sessionRef.current = {
        roomName: startRes.stream.roomName,
        hostSecret: startRes.hostSecret,
      };
      syncDesktopActiveSession(
        startRes.stream.roomName,
        startRes.hostSecret,
        targetMode,
        startRes.guestSessionToken,
      );
      const resolvedPrivateCode =
        targetMode === 'guest-private'
          ? (startRes.inviteCode ?? startRes.accessCode ?? null)
          : null;
      const resolvedPrivateExpiresAt =
        targetMode === 'guest-private'
          ? (startRes.inviteExpiresAt ?? null)
          : null;

      // Withhold invite code on BOTH Web and Desktop until confirmStreamLive()
      // succeeds so viewers can never receive a code before the room is active.
      setPrivateAccessCode(null);
      setGuestInviteExpiresAt(null);
      setGuestInviteRevoked(false);

      const perfReset =
        perfProtectionControllerRef.current.resetForNewStreamConfig({
          targetQuality: quality,
          nativeWidth: capture.actualWidth,
          nativeHeight: capture.actualHeight,
        });
      setPerfProtectionState(perfReset);

      if (startRes.transport === 'p2p' && startRes.p2p) {
        await connectAndPublishP2P({
          roomName: startRes.stream.roomName,
          hostSecret: startRes.hostSecret,
          bootstrap: startRes.p2p,
          reason: startRes.transportReason ?? 'livekit-unavailable',
          capture,
          targetQuality: quality,
          targetFps: fps,
        });
      } else {
        p2pTelemetryRef.current = null;
        await connectAndPublishToRoom({
          wsUrl: startRes.wsUrl,
          token: startRes.token,
          roomName: startRes.stream.roomName,
          hostSecret: startRes.hostSecret,
          capture,
          targetQuality: quality,
          targetFps: fps,
          resolvedCaps,
        });
      }

      // Reveal private invite code strictly AFTER confirmStreamLive succeeds
      // on both Web and Desktop.
      if (targetMode === 'guest-private') {
        setPrivateAccessCode(resolvedPrivateCode);
        setGuestInviteExpiresAt(resolvedPrivateExpiresAt);
        setGuestInviteRevoked(false);
        onGuestStreamCreated?.();
      }

      setPhase('live');
    } catch (err) {
      if (capture) {
        stopCaptureResultTracks(capture);
      }
      if (
        capture ||
        sessionRef.current ||
        roomRef.current ||
        p2pSessionRef.current
      ) {
        await cleanupBroadcast(true);
      }
      setCaptureResult(null);
      setPrivateAccessCode(null);
      setGuestInviteExpiresAt(null);
      setPhase('setup');

      if (err instanceof ScreenCaptureError) {
        setErrorMessage(err.message);
        setErrorDetail(err.rawDetail || null);
        setNeedsNewTab(
          err.reason === 'iframe-policy' ||
            (err.reason === 'user-cancelled' && captureSupport.inIframe),
        );
      } else if (err instanceof StartStreamError) {
        setErrorMessage(err.message);
        setErrorDetail(err.code ? `Código: ${err.code}` : null);
      } else if (
        typeof navigator !== 'undefined' &&
        navigator.onLine === false
      ) {
        setErrorMessage(
          'Sua conexão local com a internet parece estar offline. Restabeleça a rede e tente novamente.',
        );
        setErrorDetail(err instanceof Error ? err.message : null);
      } else if (err instanceof Error) {
        setErrorMessage(err.message);
        setErrorDetail(`${err.name}: ${err.message}`);
      } else {
        setErrorMessage('Não foi possível iniciar a transmissão.');
      }
    }
  }

  async function handleStartBroadcast() {
    if (phase === 'connecting' || captureTestPhase === 'running') {
      return;
    }
    if (!isAuthenticatedRef.current && authLoadingRef.current) {
      return;
    }

    if (
      window.blackStreamDesktop?.listDesktopSources &&
      window.blackStreamDesktop?.selectDesktopSource &&
      preferredSurfaceRef.current !== 'browser'
    ) {
      setDesktopPickerPurpose('start');
      return;
    }

    await startBroadcastWithCapture(null);
  }

  async function applyLiveSwitchCapture(newCapture: ScreenCaptureResult) {
    const currentRoom = roomRef.current;
    const currentP2p = p2pSessionRef.current;
    const currentSession = sessionRef.current;
    const isLiveKitReady =
      Boolean(currentRoom) && currentRoom?.state === ConnectionState.Connected;
    const isP2pReady = Boolean(currentP2p);

    if (
      endingRef.current ||
      !currentSession ||
      (!isLiveKitReady && !isP2pReady)
    ) {
      stopMediaTrackSafely(newCapture.videoTrack);
      stopMediaTrackSafely(newCapture.audioTrack);
      isSwitchingSourceRef.current = false;
      setIsSwitchingSource(false);
      setSwitchSourceNotice(
        'A transmissão foi encerrada ou desconectada durante a seleção da nova fonte.',
      );
      return;
    }

    if (!newCapture.videoTrack || newCapture.videoTrack.readyState !== 'live') {
      stopMediaTrackSafely(newCapture.videoTrack);
      stopMediaTrackSafely(newCapture.audioTrack);
      isSwitchingSourceRef.current = false;
      setIsSwitchingSource(false);
      setSwitchSourceNotice(
        isShareInterruptedRef.current
          ? 'A fonte selecionada não forneceu vídeo ativo. Tente novamente.'
          : 'A nova fonte selecionada não forneceu vídeo ativo; a transmissão atual foi mantida.',
      );
      return;
    }

    if (currentP2p && !currentRoom) {
      reconfiguringRef.current = true;
      try {
        const curQuality = qualityRef.current;
        const curFps = fpsRef.current;
        const oldCapture = captureRef.current;

        outgoingAudioControllerRef.current.rebindReset();
        await currentP2p.replaceTracks(
          newCapture.videoTrack,
          newCapture.audioTrack ?? null,
          {
            quality: curQuality,
            fps: curFps,
            manualBitrateMbps: manualBitrateMbpsRef.current,
            maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
            manualResolutionLock: desktopManualLockRef.current,
            nativeWidth: newCapture.actualWidth,
            nativeHeight: newCapture.actualHeight,
          },
        );

        if (oldCapture) {
          stopMediaTrackSafely(oldCapture.videoTrack);
          stopMediaTrackSafely(oldCapture.audioTrack);
        }

        captureRef.current = newCapture;
        setCaptureResult(newCapture);

        if (newCapture.audioTrack) {
          const audioShim = createP2PLocalAudioTrackShim(newCapture.audioTrack);
          localAudioTrackRef.current = audioShim;
          const isAppExclusiveWasapi =
            smartAudioBridgeRef.current?.getState()?.mode === 'app-exclusive';
          if (
            outgoingAudioMutedRef.current ||
            (!isAppExclusiveWasapi && outgoingAudioVolumeRef.current < 0.99)
          ) {
            await outgoingAudioControllerRef.current.applyToLocalAudioTrack({
              localAudioTrack: audioShim,
              rawAudioTrack: newCapture.audioTrack,
              volume: isAppExclusiveWasapi ? 1 : outgoingAudioVolumeRef.current,
              muted: outgoingAudioMutedRef.current,
            });
          }
        } else {
          localAudioTrackRef.current = null;
          p2pAudioTrackRef.current = null;
        }

        isShareInterruptedRef.current = false;
        setIsShareInterrupted(false);
        setPreviewRecoveryTrigger((v) => v + 1);
        attachLiveCaptureLifecycleHandlers(newCapture);
        setSwitchSourceNotice(
          `Fonte alterada para ${formatSurfaceLabel(newCapture.displaySurface)} sem encerrar a transmissão.`,
        );

        const preset = QUALITY_PRESETS[curQuality];
        const updated = await sendStreamHeartbeat(
          currentSession.roomName,
          currentSession.hostSecret,
          {
            viewerCount: currentP2p.getConnectedPeerCount(),
            quality: curQuality,
            fps: curFps,
            actualWidth: newCapture.actualWidth
              ? Math.min(newCapture.actualWidth, preset.width)
              : preset.width,
            actualHeight: newCapture.actualHeight
              ? Math.min(newCapture.actualHeight, preset.height)
              : preset.height,
            actualFps:
              newCapture.actualFps && newCapture.actualFps > 0
                ? Math.min(newCapture.actualFps, curFps)
                : curFps,
            hasTabAudio: newCapture.hasTabAudio,
            displaySurface: newCapture.displaySurface,
            p2pConnectionPath: resolveCurrentP2pConnectionPath(),
            originDiagnostics: buildOriginDiagnostics(
              liveDiagRef.current,
              newCapture,
              liveAudioDiagRef.current,
              null,
              null,
            ),
          },
          activeStreamModeRef.current,
        );
        if (updated) {
          setActiveStream(updated);
        }
      } catch (err) {
        stopMediaTrackSafely(newCapture.videoTrack);
        stopMediaTrackSafely(newCapture.audioTrack);
        const detail =
          err instanceof Error ? err.message : 'erro inesperado ao trocar fonte';
        setSwitchSourceNotice(
          `Não foi possível concluir a troca de compartilhamento (${detail}).`,
        );
      } finally {
        reconfiguringRef.current = false;
        isSwitchingSourceRef.current = false;
        setIsSwitchingSource(false);
      }
      return;
    }

    if (!currentRoom) return;

    reconfiguringRef.current = true;
    try {
      const curQuality = qualityRef.current;
      const curFps = fpsRef.current;
      const perfCtrl = perfProtectionControllerRef.current;
      const prevExtraDisabled = perfCtrl.areExtraLayersDisabled();

      const switchResult = await switchActiveScreenShareSource({
        room: currentRoom,
        oldCapture: captureRef.current,
        newCapture,
        currentLocalVideoTrack: localVideoTrackRef.current,
        currentLocalAudioTrack: localAudioTrackRef.current,
        currentAudioBitrateController: audioBitrateControllerRef.current,
        quality: curQuality,
        fps: curFps,
        manualBitrateMbps: manualBitrateMbpsRef.current,
        maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
        scalabilityMode: publishPlanRef.current?.scalabilityMode,
        performanceScaleStep: 1,
        disableExtraSimulcastLayers: false,
        republishVideoTrack: async (capToPublish) => {
          encoderSessionRef.current = null;
          const pubRes = await publishScreenVideoTrack(
            currentRoom,
            capToPublish,
            curQuality,
            curFps,
            activeCapsRef.current,
          );
          return {
            localVideoTrack: pubRes.videoPublication.videoTrack ?? null,
            layerPlan: pubRes.layerPlan,
          };
        },
      });

      if (!switchResult.ok) {
        stopMediaTrackSafely(newCapture.videoTrack);
        stopMediaTrackSafely(newCapture.audioTrack);
        setSwitchSourceNotice(
          switchResult.error ??
            'Não foi possível trocar a fonte de compartilhamento neste momento.',
        );
        return;
      }

      const finalCapture = switchResult.finalCapture;
      captureRef.current = finalCapture;
      setCaptureResult(finalCapture);
      localVideoTrackRef.current = switchResult.localVideoTrack;
      localAudioTrackRef.current = switchResult.localAudioTrack;
      audioBitrateControllerRef.current = switchResult.audioBitrateController;

      if (switchResult.audioMode !== 'unchanged') {
        outgoingAudioControllerRef.current.rebindReset();
      }
      const isAppExclusiveWasapi =
        smartAudioBridgeRef.current?.getState()?.mode === 'app-exclusive';
      if (
        switchResult.localAudioTrack &&
        finalCapture.audioTrack &&
        (outgoingAudioMutedRef.current ||
          (!isAppExclusiveWasapi && outgoingAudioVolumeRef.current < 0.99))
      ) {
        await outgoingAudioControllerRef.current.applyToLocalAudioTrack({
          localAudioTrack: switchResult.localAudioTrack,
          rawAudioTrack: finalCapture.audioTrack,
          volume: isAppExclusiveWasapi ? 1 : outgoingAudioVolumeRef.current,
          muted: outgoingAudioMutedRef.current,
        });
      }

      if (
        switchResult.videoMode === 'replaced' &&
        prevExtraDisabled &&
        switchResult.localVideoTrack
      ) {
        const trackWithDynacast = switchResult.localVideoTrack as unknown as {
          refreshSubscribedCodecs?: () => Promise<void>;
        };
        await trackWithDynacast.refreshSubscribedCodecs?.();
      }

      const perfReset = perfCtrl.resetForNewStreamConfig({
        targetQuality: curQuality,
        nativeWidth: finalCapture.actualWidth,
        nativeHeight: finalCapture.actualHeight,
      });
      setPerfProtectionState(perfReset);

      statsSnapshotRef.current = null;
      audioStatsSnapshotRef.current = null;
      if (!switchResult.localAudioTrack) {
        liveAudioDiagRef.current = {
          ...EMPTY_AUDIO_DIAGNOSTICS,
          displaySurface: finalCapture.displaySurface,
        };
        setLiveAudioDiag(liveAudioDiagRef.current);
      }

      if (switchResult.layerPlan && switchResult.videoMode === 'replaced') {
        publishConfigRef.current = {
          simulcastLayers: switchResult.layerPlan.simulcastLayers,
          maxBitrate: switchResult.layerPlan.maxBitrate,
          quality: curQuality,
          fps: curFps,
        };
        bitrateControllerRef.current?.resetBaseBitrates(
          switchResult.layerPlan.maxBitrate,
          {
            quality: curQuality,
            fps: curFps,
            manualBitrateMbps: manualBitrateMbpsRef.current,
          },
        );
      }

      isShareInterruptedRef.current = false;
      setIsShareInterrupted(false);
      setPreviewRecoveryTrigger((v) => v + 1);
      attachLiveCaptureLifecycleHandlers(finalCapture);

      if (isShareInterruptedRef.current) {
        resolveStreamLifecycleEvents({
          role: 'broadcaster',
          roomName: currentSession.roomName,
          categories: ['interruption'],
        });
        recordStreamLifecycleEvent({
          role: 'broadcaster',
          roomName: currentSession.roomName,
          transport: 'livekit',
          category: 'recovery',
          event: 'capture-source-recovered',
          reason: `switched-to-${finalCapture.displaySurface}`,
          resolvedAt: Date.now(),
        });
      }
      if (switchResult.audioWarning) {
        setSwitchSourceNotice(switchResult.audioWarning);
      } else {
        setSwitchSourceNotice(
          `Fonte alterada para ${formatSurfaceLabel(finalCapture.displaySurface)} sem encerrar a transmissão.`,
        );
      }

      const preset = QUALITY_PRESETS[curQuality];
      const reportedWidth = finalCapture.actualWidth
        ? Math.min(finalCapture.actualWidth, preset.width)
        : preset.width;
      const reportedHeight = finalCapture.actualHeight
        ? Math.min(finalCapture.actualHeight, preset.height)
        : preset.height;
      const reportedFps =
        finalCapture.actualFps && finalCapture.actualFps > 0
          ? Math.min(finalCapture.actualFps, curFps)
          : curFps;

      const updated = await sendStreamHeartbeat(
        currentSession.roomName,
        currentSession.hostSecret,
        {
          viewerCount: currentRoom.remoteParticipants.size,
          quality: curQuality,
          fps: curFps,
          actualWidth: reportedWidth,
          actualHeight: reportedHeight,
          actualFps: reportedFps,
          hasTabAudio: finalCapture.hasTabAudio,
          displaySurface: finalCapture.displaySurface,
          originDiagnostics: buildOriginDiagnostics(
            liveDiagRef.current,
            finalCapture,
            liveAudioDiagRef.current,
            encoderSessionRef.current?.getObservabilitySnapshot() ?? null,
            blackBoostTelemetryRef.current,
          ),
        },
        activeStreamModeRef.current,
      );
      if (updated) {
        setActiveStream(updated);
      }
    } catch (err) {
      stopMediaTrackSafely(newCapture.videoTrack);
      stopMediaTrackSafely(newCapture.audioTrack);
      const detail =
        err instanceof Error ? err.message : 'erro inesperado ao trocar fonte';
      setSwitchSourceNotice(
        `Não foi possível concluir a troca de compartilhamento (${detail}).`,
      );
    } finally {
      reconfiguringRef.current = false;
      isSwitchingSourceRef.current = false;
      setIsSwitchingSource(false);
    }
  }

  async function handleSwitchShareSource() {
    if (
      phase !== 'live' ||
      endingRef.current ||
      isSwitchingSourceRef.current ||
      reconfiguringRef.current
    ) {
      return;
    }

    const room = roomRef.current;
    const p2p = p2pSessionRef.current;
    const nativeP2p = nativeP2pSessionRef.current;
    const session = sessionRef.current;
    const liveKitConnected =
      Boolean(room) && room?.state === ConnectionState.Connected;
    if (nativeP2p) {
      setSwitchSourceNotice(
        'No BLACK ENGINE NATIVE, trocar a fonte de captura exige encerrar e iniciar uma nova transmissão.',
      );
      return;
    }
    if (!session || (!liveKitConnected && !p2p)) {
      setSwitchSourceNotice(
        'Não foi possível trocar a fonte porque a sala está desconectada.',
      );
      return;
    }

    if (
      window.blackStreamDesktop?.listDesktopSources &&
      window.blackStreamDesktop?.selectDesktopSource &&
      preferredSurfaceRef.current !== 'browser'
    ) {
      setDesktopPickerPurpose('switch');
      return;
    }

    isSwitchingSourceRef.current = true;
    setIsSwitchingSource(true);
    setSwitchSourceNotice(null);

    let newCapture: ScreenCaptureResult | null = null;
    try {
      // Invoke getDisplayMedia() as the very first await inside the click handler
      // so Chrome preserves user activation without rejection.
      newCapture = await captureExclusiveTabScreen(
        qualityRef.current,
        fpsRef.current,
        preferredSurfaceRef.current,
      );
    } catch (err) {
      isSwitchingSourceRef.current = false;
      setIsSwitchingSource(false);
      if (
        err instanceof ScreenCaptureError &&
        err.reason === 'user-cancelled'
      ) {
        setSwitchSourceNotice(
          isShareInterruptedRef.current
            ? 'Seleção cancelada. O compartilhamento anterior continua interrompido — clique em "Trocar compartilhamento" para escolher outra fonte.'
            : 'Troca cancelada. A transmissão atual continua normalmente.',
        );
        return;
      }
      const detail =
        err instanceof Error
          ? err.message
          : 'Não foi possível capturar a nova fonte.';
      setSwitchSourceNotice(
        isShareInterruptedRef.current
          ? `Não foi possível iniciar o novo compartilhamento (${detail}).`
          : `Não foi possível trocar o compartilhamento (${detail}). A transmissão atual continua funcionando.`,
      );
      return;
    }

    await applyLiveSwitchCapture(newCapture);
  }

  async function disposeDesktopSmartAudio() {
    if (smartAudioBridgeRef.current) {
      const current = smartAudioBridgeRef.current;
      smartAudioBridgeRef.current = null;
      await current.dispose();
    }
    setDesktopSmartAudioState(null);
  }

  async function attachDesktopSmartAudioToCapture(
    capture: ScreenCaptureResult,
    payload: {
      source: StableDesktopSource;
      audioMode: DesktopWindowsAudioMode;
      initialMixerApps?: DesktopWindowsAudioMixerSelection[];
    },
  ): Promise<ScreenCaptureResult> {
    await disposeDesktopSmartAudio();

    if (payload.audioMode === 'muted') {
      return {
        ...capture,
        audioTrack: null,
        hasTabAudio: false,
        audioNotice:
          'Transmissão configurada sem áudio (nenhum aplicativo selecionado).',
      };
    }

    const smartBridge = new DesktopSmartAudioTrackBridge({
      onStateChange: (nextState) => {
        setDesktopSmartAudioState(nextState);
      },
    });
    smartAudioBridgeRef.current = smartBridge;

    const smartResult = await smartBridge.start(
      payload.audioMode === 'app-exclusive'
        ? {
            mode: 'app-exclusive',
            sourceId: payload.source.id,
            sourceName: payload.source.name,
            processHint: payload.source.processHint,
            muted: outgoingAudioMutedRef.current,
            volume: outgoingAudioVolumeRef.current,
          }
        : {
            mode: 'screen-mixer',
            selectedApps: payload.initialMixerApps ?? [],
          },
    );

    if (smartResult.state) {
      setDesktopSmartAudioState(smartResult.state);
    }

    if (smartResult.ok && smartResult.audioTrack) {
      // Stop any stray browser audio track (none should exist when includeAudio=false)
      if (capture.audioTrack && capture.audioTrack !== smartResult.audioTrack) {
        try {
          capture.audioTrack.stop();
        } catch {
          // ignore
        }
      }
      return {
        ...capture,
        audioTrack: smartResult.audioTrack,
        hasTabAudio: true,
        audioNotice: smartResult.notice,
      };
    }

    // Strict zero-fallback policy: keep audioTrack=null and show explicit WASAPI status
    if (smartAudioBridgeRef.current === smartBridge) {
      smartAudioBridgeRef.current = null;
    }
    await smartBridge.dispose();
    if (smartResult.state) {
      setDesktopSmartAudioState(smartResult.state);
    }
    return {
      ...capture,
      audioTrack: null,
      hasTabAudio: false,
      audioNotice:
        smartResult.notice ||
        'Captura WASAPI por aplicativo indisponível nesta sessão. A transmissão continua sem áudio (sem fallback para áudio geral do sistema).',
    };
  }

  async function handleRefreshDesktopAudioApps() {
    const bridge = getDesktopBridge();
    if (!isWindowsSmartAudioEnvironment() || !bridge?.listWindowsAudioApps) {
      return;
    }
    setDesktopAudioAppsRefreshing(true);
    try {
      const res = await bridge.listWindowsAudioApps();
      if (res && Array.isArray(res.apps)) {
        setDesktopSmartAudioState((prev) =>
          prev
            ? {
                ...prev,
                capabilities: res.capabilities ?? prev.capabilities,
                availableApps: res.apps,
              }
            : prev,
        );
      }
    } finally {
      setDesktopAudioAppsRefreshing(false);
    }
  }

  async function handleUpdateDesktopMixerApps(
    apps: DesktopWindowsAudioMixerSelection[],
  ) {
    if (smartAudioBridgeRef.current) {
      const nextState = await smartAudioBridgeRef.current.updateMixer({ apps });
      if (nextState) {
        setDesktopSmartAudioState(nextState);
      }
      return;
    }
    if (
      nativeWasapiAudioActiveRef.current &&
      window.blackStreamDesktop?.updateWindowsAudioMixer
    ) {
      const res = await window.blackStreamDesktop
        .updateWindowsAudioMixer({ apps })
        .catch(() => null);
      if (res?.state) {
        setDesktopSmartAudioState(res.state);
      }
    }
  }

  async function handleUpdateDesktopExclusiveAudio(patch: {
    muted?: boolean;
    volume?: number;
  }) {
    if (smartAudioBridgeRef.current) {
      const nextState = await smartAudioBridgeRef.current.updateMixer(patch);
      if (nextState) {
        setDesktopSmartAudioState(nextState);
      }
      return;
    }
    if (nativeP2pSessionRef.current) {
      await nativeP2pSessionRef.current.setAudioControl(patch);
    }
    if (
      nativeWasapiAudioActiveRef.current &&
      window.blackStreamDesktop?.updateWindowsAudioMixer
    ) {
      const res = await window.blackStreamDesktop
        .updateWindowsAudioMixer(patch)
        .catch(() => null);
      if (res?.state) {
        setDesktopSmartAudioState(res.state);
      }
    }
  }

  async function applyDesktopAudioBitrateSetting(
    nextKbps: DesktopAudioBitrateKbps,
  ) {
    const clean = saveDesktopAudioBitrateKbps(nextKbps);
    setDesktopAudioBitrateKbps(clean);
    desktopAudioBitrateKbpsRef.current = clean;
    const targetBps = clean * 1000;
    if (localAudioTrackRef.current && roomRef.current) {
      audioBitrateControllerRef.current = new AdaptiveAudioBitrateController(
        true,
        targetBps,
      );
      await enforceAudioSenderEncoding(localAudioTrackRef.current, targetBps);
    }
    if (p2pSessionRef.current) {
      await p2pSessionRef.current.applyDesktopAudioBitrate(clean);
    }
  }

  async function executeDesktopSourceSelection(
    purpose: 'start' | 'switch',
    payload: {
      source: StableDesktopSource;
      includeAudio: boolean;
      audioMode?: DesktopWindowsAudioMode;
      initialMixerApps?: DesktopWindowsAudioMixerSelection[];
    },
  ) {
    const selectedSummary = {
      id: payload.source.id,
      name: payload.source.name,
      kind: payload.source.kind,
      processHint: payload.source.processHint ?? null,
    };
    setSelectedDesktopSource(selectedSummary);
    selectedDesktopSourceRef.current = selectedSummary;
    setDesktopShareAudio(payload.includeAudio);
    desktopShareAudioRef.current = payload.includeAudio;

    const surface: 'monitor' | 'window' =
      payload.source.kind === 'screen' ? 'monitor' : 'window';
    setPreferredSurface(surface);

    const bridge = window.blackStreamDesktop;
    if (!bridge?.selectDesktopSource) return;

    const useWindowsSmartAudio =
      isWindowsSmartAudioEnvironment() && Boolean(payload.audioMode);
    const resolvedAudioMode: DesktopWindowsAudioMode =
      payload.audioMode ??
      (payload.source.kind === 'window'
        ? 'app-exclusive'
        : payload.includeAudio
          ? 'screen-mixer'
          : 'muted');

    lastDesktopResolutionRef.current = null;
    await bridge.selectDesktopSource({
      sourceId: payload.source.id,
      sourceName: payload.source.name,
      sourceKind: payload.source.kind,
      processHint: payload.source.processHint,
      includeAudio: useWindowsSmartAudio ? false : payload.includeAudio,
      audioMode: useWindowsSmartAudio ? resolvedAudioMode : null,
    });

    const getUnavailableWindowResolution =
      (): DesktopSelectionResolutionPayload | null => {
        if (payload.source.kind !== 'window') return null;
        const lastRes = lastDesktopResolutionRef.current;
        if (!lastRes) return null;
        if (lastRes.requestedSourceId !== payload.source.id) return null;
        if (
          lastRes.error === 'requested-window-unavailable' ||
          lastRes.matchedBy === 'unmatched'
        ) {
          return lastRes;
        }
        return null;
      };

    async function tryStartNativeDesktopBroadcast(): Promise<{
      handled: boolean;
      fallbackReason: string | null;
    }> {
      setNativeDelivery('');
      if (
        !bridge?.getExperimentalNativeEngineStatus ||
        !bridge?.startExperimentalNativeEngineSession ||
        !bridge?.sendExperimentalNativeEngineSignal ||
        !bridge?.onExperimentalNativeEngineEvent
      ) {
        return { handled: false, fallbackReason: null };
      }

      const nativeStatus = await bridge
        .getExperimentalNativeEngineStatus()
        .catch(() => null);
      if (!nativeStatus?.ok || !nativeStatus.enabled) {
        return { handled: false, fallbackReason: null };
      }
      if (!nativeStatus.probe?.available) {
        return {
          handled: false,
          fallbackReason: `Binário nativo indisponível (${nativeStatus.probe?.reason || 'não compilado'}). Usando Chromium/WebRTC.`,
        };
      }
      if (
        desktopGpuPreferenceRef.current === 'cpu' ||
        hwMode === 'disabled'
      ) {
        return {
          handled: false,
          fallbackReason:
            'Modo CPU (SW) selecionado — BLACK ENGINE NATIVE exige codificador H.264 em GPU. Usando Chromium/WebRTC em CPU.',
        };
      }

      // Resolve exact capture target without ever silently falling back from a window to a full monitor
      let screenSourceIds: string[] = [];
      if (payload.source.kind === 'screen' && bridge.listDesktopSources) {
        const listed = await bridge.listDesktopSources().catch(() => []);
        screenSourceIds = listed
          .filter((item) => item.kind === 'screen')
          .map((item) => item.id);
      }
      const captureTarget = resolveNativeCaptureTargetFromDesktopSource(
        {
          id: payload.source.id,
          name: payload.source.name,
          kind: payload.source.kind,
          processHint: payload.source.processHint,
        },
        nativeStatus.preferredCaptureApi,
        screenSourceIds,
      );
      if (!captureTarget.ok) {
        return {
          handled: false,
          fallbackReason:
            captureTarget.error ||
            'Alvo de captura incompatível com o motor nativo. Usando Chromium/WebRTC.',
        };
      }

      captureTestAbortRef.current?.abort();
      setPreviewDisabled(true);
      setDiagnosticsExpanded(false);
      setErrorMessage(null);
      setErrorDetail(null);
      setHardwareNotice(null);
      setSwitchSourceNotice(null);
      setNeedsNewTab(false);
      setActiveStream(null);
      setPrivateAccessCode(null);
      setGuestInviteExpiresAt(null);
      setGuestInviteRevoked(false);
      setInviteActionNotice(null);
      setConnectedViewers([]);
      setViewersListExpanded(false);
      setIsNetworkReconnecting(false);
      setReconnectAttempt(0);
      endingRef.current = false;
      isUserEndingRef.current = false;
      reconnectingLoopActiveRef.current = false;
      isSwitchingSourceRef.current = false;
      isShareInterruptedRef.current = false;
      setIsSwitchingSource(false);
      setIsShareInterrupted(false);
      setPhase('connecting');

      let startedRoom: { roomName: string; hostSecret: string; mode: StreamMode } | null = null;
      let startedNativeSession: NativeP2PBroadcastSession | null = null;
      let startedDirectWasapi = false;

      const rollbackNativeAttempt = async (reason: string) => {
        if (startedNativeSession) {
          await startedNativeSession.disconnect(false).catch(() => {});
          if (nativeP2pSessionRef.current === startedNativeSession) {
            nativeP2pSessionRef.current = null;
          }
          startedNativeSession = null;
        }
        await bridge.stopExperimentalNativeEngineSession?.().catch(() => {});
        if (nativeWasapiStateUnsubRef.current) {
          try {
            nativeWasapiStateUnsubRef.current();
          } catch {
            // ignore
          }
          nativeWasapiStateUnsubRef.current = null;
        }
        if (startedDirectWasapi) {
          nativeWasapiAudioActiveRef.current = false;
          await bridge.stopWindowsAudioSession?.().catch(() => {});
          setDesktopSmartAudioState(null);
        }
        nativeBroadcastMetaRef.current = null;
        setNativeBroadcastMeta(null);
        if (startedRoom) {
          endedRoomNamesRef.current.add(startedRoom.roomName);
          await endStreamSession(
            startedRoom.roomName,
            startedRoom.hostSecret,
            startedRoom.mode,
          ).catch(() => {});
          window.blackStreamDesktop?.setActiveDesktopBroadcastSession?.(null);
          if (sessionRef.current?.roomName === startedRoom.roomName) {
            sessionRef.current = null;
          }
          startedRoom = null;
        }
        setPhase('setup');
        return { handled: false, fallbackReason: reason };
      };

      try {
        // 1) Start existing Windows WASAPI audio capture (zero changes to WASAPI modules;
        //    electron/main.cjs taps onPcmFrame directly into black_engine_webrtc.exe Opus pipe)
        let hasNativeAudio = false;
        if (
          useWindowsSmartAudio &&
          resolvedAudioMode !== 'muted' &&
          bridge.startWindowsAudioSession
        ) {
          if (nativeWasapiStateUnsubRef.current) {
            try {
              nativeWasapiStateUnsubRef.current();
            } catch {
              // ignore
            }
            nativeWasapiStateUnsubRef.current = null;
          }
          if (bridge.onWindowsAudioState) {
            nativeWasapiStateUnsubRef.current = bridge.onWindowsAudioState((state) => {
              setDesktopSmartAudioState(state);
            });
          }
          const audioRes = await bridge
            .startWindowsAudioSession(
              resolvedAudioMode === 'app-exclusive'
                ? {
                    mode: 'app-exclusive',
                    sourceId: payload.source.id,
                    sourceName: payload.source.name,
                    processHint: payload.source.processHint,
                    muted: outgoingAudioMutedRef.current,
                    volume: outgoingAudioVolumeRef.current,
                  }
                : {
                    mode: 'screen-mixer',
                    selectedApps: payload.initialMixerApps ?? [],
                  },
            )
            .catch(() => null);
          if (audioRes?.state) {
            setDesktopSmartAudioState(audioRes.state);
          }
          if (
            audioRes?.ok &&
            audioRes.state &&
            audioRes.state.status !== 'unsupported' &&
            audioRes.state.status !== 'error'
          ) {
            startedDirectWasapi = true;
            nativeWasapiAudioActiveRef.current = true;
            hasNativeAudio = true;
          } else {
            // Strict zero-fallback policy for audio: keep video-only if WASAPI app capture fails
            if (nativeWasapiStateUnsubRef.current) {
              try {
                nativeWasapiStateUnsubRef.current();
              } catch {
                // ignore
              }
              nativeWasapiStateUnsubRef.current = null;
            }
          }
        }

        // 2) Authenticate and create room requesting P2P signaling bootstrap
        let resolvedAuthenticated = isAuthenticatedRef.current;
        let liveToken: string | null = null;
        if (isSupabaseConfigured()) {
          liveToken = await getSupabaseAccessToken().catch(() => null);
          if (!liveToken && resolvedAuthenticated) {
            liveToken = await getSupabaseAccessToken({ forceRefresh: true }).catch(() => null);
          }
          if (liveToken) {
            resolvedAuthenticated = true;
          }
        }
        const targetMode: StreamMode = resolvedAuthenticated
          ? selectedBroadcastModeRef.current
          : 'guest-private';
        activeStreamModeRef.current = targetMode;
        setActiveStreamMode(targetMode);

        if (resolvedAuthenticated && isSupabaseConfigured() && liveToken) {
          const synced = await syncSupabaseBackendSession(liveToken).catch(() => false);
          if (!synced) {
            const refreshedToken = await getSupabaseAccessToken({ forceRefresh: true }).catch(
              () => null,
            );
            if (refreshedToken) {
              liveToken = refreshedToken;
              await syncSupabaseBackendSession(refreshedToken, { forceRefresh: true }).catch(
                () => false,
              );
            }
          }
        }

        const curQuality = qualityRef.current;
        const curFps = fpsRef.current;
        const preset = QUALITY_PRESETS[curQuality];
        const hostName = userName?.trim() || getOrCreateAutoHostName();
        nativeRateRef.current = new DesktopNativeRate();
        const targetBitrateMbps = manualBitrateMbpsRef.current ??
          nativeBaseMbps(curQuality,curFps,blackBoostConfigRef.current);
        const displaySurface: 'monitor' | 'window' =
          payload.source.kind === 'screen' ? 'monitor' : 'window';
        const startRequestPayload = {
          title: title.trim() || undefined,
          hostName,
          quality: curQuality,
          fps: curFps,
          isPrivate: false,
          preferredTransport: 'p2p' as const,
          inviteExpiresInMinutes:
            targetMode === 'guest-private' ? inviteExpiresInMinutes : null,
          actualWidth: preset.width,
          actualHeight: preset.height,
          actualFps: curFps,
          hasTabAudio: hasNativeAudio,
          displaySurface,
        };

        let startRes;
        try {
          startRes = await startStreamSession(startRequestPayload, targetMode);
        } catch (startErr) {
          if (
            resolvedAuthenticated &&
            targetMode === 'friends' &&
            isSupabaseConfigured() &&
            startErr instanceof StartStreamError &&
            startErr.status === 401
          ) {
            const refreshedToken = await getSupabaseAccessToken({ forceRefresh: true }).catch(
              () => null,
            );
            if (refreshedToken) {
              await syncSupabaseBackendSession(refreshedToken, { forceRefresh: true }).catch(
                () => false,
              );
              startRes = await startStreamSession(startRequestPayload, targetMode);
            } else {
              throw startErr;
            }
          } else {
            throw startErr;
          }
        }

        startedRoom = {
          roomName: startRes.stream.roomName,
          hostSecret: startRes.hostSecret,
          mode: targetMode,
        };

        if (startRes.transport !== 'p2p' || !startRes.p2p) {
          return await rollbackNativeAttempt(
            'Servidor não liberou transporte WebRTC P2P para o motor nativo. Revertendo automaticamente para Chromium/WebRTC.',
          );
        }

        endedRoomNamesRef.current.delete(startRes.stream.roomName);
        sessionRef.current = {
          roomName: startRes.stream.roomName,
          hostSecret: startRes.hostSecret,
        };
        syncDesktopActiveSession(
          startRes.stream.roomName,
          startRes.hostSecret,
          targetMode,
          startRes.guestSessionToken,
        );

        const resolvedPrivateCode =
          targetMode === 'guest-private'
            ? (startRes.inviteCode ?? startRes.accessCode ?? null)
            : null;
        const resolvedPrivateExpiresAt =
          targetMode === 'guest-private' ? (startRes.inviteExpiresAt ?? null) : null;

        // 3) Connect NativeP2PBroadcastSession (black_engine_webrtc.exe + P2PSignalingTransport)
        const nativeSession = new NativeP2PBroadcastSession({
          roomName: startRes.stream.roomName,
          bootstrap: startRes.p2p,
          captureTarget,
          width: preset.width,
          height: preset.height,
          fps: curFps,
          bitrateMbps: targetBitrateMbps,
          gpuPreference: desktopGpuPreferenceRef.current,
          enableAudio: hasNativeAudio && nativeStatus.opusEnabled !== false,
          audioBitrateKbps: desktopAudioBitrateKbpsRef.current,
          audioVolume: outgoingAudioVolumeRef.current,
          audioMuted: outgoingAudioMutedRef.current,
          callbacks: {
            onPeerCountChange: (connectedCount) => {
              setViewerCount(connectedCount);
              if (connectedCount === 0) {
                setConnectedViewers([]);
              }
              const activeSession = sessionRef.current;
              if (activeSession) {
                void sendStreamHeartbeat(
                  activeSession.roomName,
                  activeSession.hostSecret,
                  {
                    viewerCount: connectedCount,
                    p2pConnectionPath: 'direct-stun',
                  },
                  activeStreamModeRef.current,
                  (viewers) => {
                    setConnectedViewers(viewers);
                  },
                );
              }
            },
            onConnectionStateChange: (state) => {
              if (state === 'connected') {
                setConnectionState(ConnectionState.Connected);
              } else if (state === 'reconnecting') {
                setConnectionState(ConnectionState.Reconnecting);
              } else if (state === 'connecting') {
                setConnectionState(ConnectionState.Connecting);
              } else {
                setConnectionState(ConnectionState.Disconnected);
              }
            },
            onHelperError: (msg, fatal) => {
              setHardwareNotice(
                fatal
                  ? `BLACK ENGINE NATIVE interrompido: ${msg}. Reinicie a transmissão.`
                  : `BLACK ENGINE NATIVE: ${msg}`,
              );
            },
            onHelperStopped: (reason) => {
              if (!endingRef.current && !isUserEndingRef.current) {
                setHardwareNotice(
                  `BLACK ENGINE NATIVE encerrado inesperadamente (${reason}). Reinicie a transmissão.`,
                );
              }
            },
          },
        });
        startedNativeSession = nativeSession;
        nativeP2pSessionRef.current = nativeSession;

        const connectRes = await nativeSession.connect();
        if (endingRef.current || isUserEndingRef.current || nativeP2pSessionRef.current !== nativeSession) {
          // Cleanup already owns the session. Never open another capture after Stop.
          return { handled: true, fallbackReason: null };
        }
        if (!connectRes.ok) {
          return await rollbackNativeAttempt(
            `BLACK ENGINE NATIVE falhou ao iniciar (${connectRes.error || 'erro desconhecido'}). Revertendo automaticamente para Chromium/WebRTC.`,
          );
        }

        const nextNativeMeta = {
          width: preset.width,
          height: preset.height,
          fps: curFps,
          hasAudio: connectRes.audioActive,
          displaySurface,
          captureApi: captureTarget.captureApi,
          sourceName: payload.source.name ?? null,
        };
        nativeBroadcastMetaRef.current = nextNativeMeta;
        setNativeBroadcastMeta(nextNativeMeta);

        const confirmed = await confirmStreamLive(
          startRes.stream.roomName,
          startRes.hostSecret,
          {
            actualWidth: preset.width,
            actualHeight: preset.height,
            actualFps: curFps,
            hasTabAudio: connectRes.audioActive,
            displaySurface,
          },
          targetMode,
        );

        setActiveStream(confirmed);
        notifyPresenceHeartbeat('stream-confirmed', { force: true });
        setViewerCount(nativeSession.getConnectedPeerCount());
        setConnectionState(ConnectionState.Connected);

        const tlsLabel =
          connectRes.tlsBackend === 'mbedtls' ? 'MbedTLS' : 'OpenSSL';
        const audioLabel = connectRes.audioActive
          ? 'áudio WASAPI Opus sincronizado'
          : 'somente vídeo H.264';
        setHardwareNotice(
          `BLACK ENGINE NATIVE ativo (${captureTarget.captureApi.toUpperCase()} · ${preset.width}×${preset.height} @ ${curFps} FPS · ${targetBitrateMbps} Mbps · TLS ${tlsLabel} · ${audioLabel}).`,
        );

        if (targetMode === 'guest-private') {
          setPrivateAccessCode(resolvedPrivateCode);
          setGuestInviteExpiresAt(resolvedPrivateExpiresAt);
          setGuestInviteRevoked(false);
          onGuestStreamCreated?.();
        }

        setPhase('live');
        return { handled: true, fallbackReason: null };
      } catch (nativeErr) {
        const msg =
          nativeErr instanceof Error ? nativeErr.message : String(nativeErr);
        return await rollbackNativeAttempt(
          `BLACK ENGINE NATIVE falhou (${msg}). Revertendo automaticamente para Chromium/WebRTC.`,
        );
      }
    }

    if (purpose === 'start') {
      const nativeAttempt = await tryStartNativeDesktopBroadcast();
      if (nativeAttempt.handled) {
        return;
      }

      try {
        let chosenCapture = await captureExclusiveTabScreen(
          qualityRef.current,
          fpsRef.current,
          surface,
          {
            allowSystemAudioOnWindow:
              !useWindowsSmartAudio &&
              payload.source.kind === 'window' &&
              payload.includeAudio,
          },
        );
        if (useWindowsSmartAudio) {
          chosenCapture = await attachDesktopSmartAudioToCapture(
            chosenCapture,
            {
              source: payload.source,
              audioMode: resolvedAudioMode,
              initialMixerApps: payload.initialMixerApps,
            },
          );
        }
        await startBroadcastWithCapture(chosenCapture);
        if (nativeAttempt.fallbackReason) {
          setHardwareNotice(nativeAttempt.fallbackReason);
        }
      } catch (err) {
        const unavailableRes = getUnavailableWindowResolution();
        if (unavailableRes) {
          setErrorMessage(buildWindowUnavailableGuidance(payload.source.name));
          setErrorDetail(
            `Etapa 4: janela solicitada indisponível após ${unavailableRes.matchAttempts ?? 1} tentativa(s) (${unavailableRes.error ?? 'unmatched'}). Fallback silencioso para tela inteira bloqueado.`,
          );
        } else if (err instanceof ScreenCaptureError) {
          setErrorMessage(err.message);
          setErrorDetail(err.rawDetail || null);
        } else if (err instanceof Error) {
          setErrorMessage(err.message);
        }
      }
      return;
    }

    if (purpose === 'switch') {
      if (nativeP2pSessionRef.current) {
        setSwitchSourceNotice(
          'Troca de fonte a quente no BLACK ENGINE NATIVE requer encerrar e iniciar a transmissão novamente com a nova fonte.',
        );
        return;
      }
      isSwitchingSourceRef.current = true;
      setIsSwitchingSource(true);
      setSwitchSourceNotice(null);
      try {
        let newCapture = await captureExclusiveTabScreen(
          qualityRef.current,
          fpsRef.current,
          surface,
          {
            allowSystemAudioOnWindow:
              !useWindowsSmartAudio &&
              payload.source.kind === 'window' &&
              payload.includeAudio,
          },
        );
        if (useWindowsSmartAudio) {
          newCapture = await attachDesktopSmartAudioToCapture(newCapture, {
            source: payload.source,
            audioMode: resolvedAudioMode,
            initialMixerApps: payload.initialMixerApps,
          });
        }
        await applyLiveSwitchCapture(newCapture);
      } catch (err) {
        isSwitchingSourceRef.current = false;
        setIsSwitchingSource(false);
        const unavailableRes = getUnavailableWindowResolution();
        if (unavailableRes) {
          setSwitchSourceNotice(
            `${buildWindowUnavailableGuidance(payload.source.name)} A transmissão atual continua funcionando.`,
          );
        } else {
          const detail =
            err instanceof Error
              ? err.message
              : 'Não foi possível capturar a nova fonte.';
          setSwitchSourceNotice(
            `Não foi possível trocar o compartilhamento (${detail}). A transmissão atual continua funcionando.`,
          );
        }
      }
    }
  }

  async function startOrSwitchDesktopSourceDirectly(
    purpose: 'start' | 'switch',
    target?: {
      sourceId?: string | null;
      sourceName?: string | null;
      sourceKind?: 'window' | 'screen' | null;
      processHint?: string | null;
      shareAudio?: boolean;
    },
  ) {
    const bridge = window.blackStreamDesktop;
    if (!bridge?.selectDesktopSource) {
      if (purpose === 'start') {
        await handleStartBroadcast();
      } else {
        await handleSwitchShareSource();
      }
      return;
    }

    const includeAudio =
      typeof target?.shareAudio === 'boolean'
        ? target.shareAudio
        : desktopShareAudioRef.current;

    let resolvedId =
      target?.sourceId?.trim() || selectedDesktopSourceRef.current?.id || '';
    let resolvedName =
      target?.sourceName?.trim() ||
      selectedDesktopSourceRef.current?.name ||
      '';
    let resolvedKind: 'window' | 'screen' =
      target?.sourceKind === 'window'
        ? 'window'
        : target?.sourceKind === 'screen'
          ? 'screen'
          : selectedDesktopSourceRef.current?.kind ?? 'screen';
    let resolvedProcessHint: string | null =
      target?.processHint ??
      selectedDesktopSourceRef.current?.processHint ??
      null;

    if (!resolvedId && bridge.listDesktopSources) {
      try {
        const listed = await bridge.listDesktopSources({
          includeThumbnails: false,
          includeIcons: false,
          timeoutMs: 3500,
        });
        const items = Array.isArray(listed) ? listed : [];
        const primaryScreen =
          items.find((s) => s.kind === 'screen') ?? items[0] ?? null;
        if (primaryScreen) {
          resolvedId = primaryScreen.id;
          resolvedName = primaryScreen.name;
          resolvedKind =
            primaryScreen.kind === 'window' ? 'window' : 'screen';
          resolvedProcessHint = primaryScreen.processHint ?? null;
        }
      } catch {
        // Fallback below if desktop source enumeration fails
      }
    }

    if (!resolvedId) {
      setErrorMessage(
        'Nenhuma tela ou janela foi encontrada para captura. Escolha uma fonte em Mais configurações.',
      );
      return;
    }

    const now = Date.now();
    const stableSource: StableDesktopSource = {
      canonicalKey: resolvedId,
      id: resolvedId,
      name: resolvedName || (resolvedKind === 'screen' ? 'Tela principal' : 'Janela'),
      kind: resolvedKind,
      processHint: resolvedProcessHint,
      thumbnailDataUrl: null,
      appIconDataUrl: null,
      isMissingTemporarily: false,
      missedCount: 0,
      firstSeenAt: now,
      lastSeenAt: now,
    };

    const audioMode: DesktopWindowsAudioMode | undefined =
      isWindowsSmartAudioEnvironment()
        ? !includeAudio
          ? 'muted'
          : stableSource.kind === 'window'
            ? 'app-exclusive'
            : 'screen-mixer'
        : undefined;

    await executeDesktopSourceSelection(purpose, {
      source: stableSource,
      includeAudio,
      audioMode,
    });
  }

  async function handleDesktopPickerConfirm(payload: {
    source: StableDesktopSource;
    includeAudio: boolean;
    audioMode?: DesktopWindowsAudioMode;
    initialMixerApps?: DesktopWindowsAudioMixerSelection[];
  }) {
    const purpose = desktopPickerPurpose;
    setDesktopPickerPurpose(null);
    if (!purpose) return;
    await executeDesktopSourceSelection(purpose, payload);
  }

  async function applyLiveStreamSettings(
    nextQuality: StreamQuality,
    nextFps: StreamFps,
  ) {
    const room = roomRef.current;
    const p2p = p2pSessionRef.current;
    const nativeP2p = nativeP2pSessionRef.current;
    const cap = captureRef.current;
    const session = sessionRef.current;
    if (nativeP2p && !cap) {
      if (!session || endingRef.current || reconfiguringRef.current || isSwitchingSourceRef.current) return;
      if (nextQuality !== qualityRef.current || nextFps !== fpsRef.current) {
        setConfirmStopModalOpen(false);
        setPendingNativeVideoSettings({ quality: nextQuality, fps: nextFps });
        setSwitchSourceNotice(null);
      }
      return;
    }
    if ((!room && !p2p) || !cap || !session || reconfiguringRef.current) return;

    const qualityChanged = nextQuality !== qualityRef.current;
    const fpsChanged = nextFps !== fpsRef.current;
    if (!qualityChanged && !fpsChanged) return;

    if (
      isShareInterruptedRef.current ||
      cap.videoTrack.readyState !== 'live'
    ) {
      setQuality(nextQuality);
      setFps(nextFps);
      qualityRef.current = nextQuality;
      fpsRef.current = nextFps;
      return;
    }

    reconfiguringRef.current = true;
    setIsUpdatingSettings(true);
    setQuality(nextQuality);
    setFps(nextFps);
    qualityRef.current = nextQuality;
    fpsRef.current = nextFps;

    try {
      const updatedCaptureMeta = await applyVideoCaptureConstraints(
        cap.videoTrack,
        nextQuality,
        nextFps,
      );

      const nextCapture: ScreenCaptureResult = {
        ...cap,
        displaySurface: updatedCaptureMeta.displaySurface,
        actualWidth: updatedCaptureMeta.actualWidth,
        actualHeight: updatedCaptureMeta.actualHeight,
        actualFps: updatedCaptureMeta.actualFps,
        capabilityMaxFps: updatedCaptureMeta.capabilityMaxFps,
        constraintsMaxFps: updatedCaptureMeta.constraintsMaxFps,
        qualityNotice: updatedCaptureMeta.qualityNotice,
      };
      captureRef.current = nextCapture;
      setCaptureResult(nextCapture);

      const preset = QUALITY_PRESETS[nextQuality];
      const nextMaxBitrate = resolveTargetBitrateBps(
        nextQuality,
        nextFps,
        manualBitrateMbpsRef.current,
        effectiveMaxManualBitrateMbps,
      );

      if (p2p && !room) {
        await p2p.updateEncodingConfig({
          quality: nextQuality,
          fps: nextFps,
          manualBitrateMbps: manualBitrateMbpsRef.current,
          maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
          manualResolutionLock: desktopManualLockRef.current,
          nativeWidth: nextCapture.actualWidth,
          nativeHeight: nextCapture.actualHeight,
        });
      } else if (room) {
        const nextNvencPolicy = getTargetedNvencPolicy(
          nextQuality,
          nextFps,
          'livekit',
        );
        const nextLayerPlan = buildScreenShareLayerPlan({
          quality: nextQuality,
          fps: nextFps,
          nativeWidth: nextCapture.actualWidth,
          nativeHeight: nextCapture.actualHeight,
          manualBitrateMbps: manualBitrateMbpsRef.current,
          maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
          maxExtraSimulcastLayers: resolveEffectiveMaxExtraSimulcastLayers(
            nextQuality,
            nextFps,
            nextNvencPolicy,
          ),
        });
        const currentExtraLayerCount =
          publishConfigRef.current?.simulcastLayers.length ?? -1;
        const layerCountChanged =
          currentExtraLayerCount !== nextLayerPlan.simulcastLayers.length;
        const canUpdateInPlace =
          !layerCountChanged &&
          Boolean(localVideoTrackRef.current) &&
          cap.videoTrack.readyState === 'live';

        if (qualityChanged && !canUpdateInPlace) {
          // Simulcast layer count changed (1 vs 2 vs 3 layers): WebRTC setParameters
          // cannot resize encodings[], so swap only the video track while keeping audio live.
          recordStreamLifecycleEvent({
            role: 'broadcaster',
            roomName: session.roomName,
            transport: 'livekit',
            category: 'quality-change',
            event: 'livekit-quality-tier-republish',
            reason: `quality-changed-to-${nextQuality}@${nextFps}fps`,
            classification: 'normal-transition',
            resolvedAt: Date.now(),
          });
          const perfReset =
            perfProtectionControllerRef.current.resetForNewStreamConfig({
              targetQuality: nextQuality,
              nativeWidth: nextCapture.actualWidth,
              nativeHeight: nextCapture.actualHeight,
            });
          setPerfProtectionState(perfReset);
          encoderSessionRef.current = null;
          await room.localParticipant.unpublishTrack(cap.videoTrack, false);
          await publishScreenVideoTrack(
            room,
            nextCapture,
            nextQuality,
            nextFps,
            activeCaps,
          );
        } else {
          // Non-destructive in-place update (zero TrackUnsubscribed / zero viewer blackout)
          if (qualityChanged) {
            recordStreamLifecycleEvent({
              role: 'broadcaster',
              roomName: session.roomName,
              transport: 'livekit',
              category: 'quality-change',
              event: 'livekit-quality-tier-inplace',
              reason: `inplace-quality-changed-to-${nextQuality}@${nextFps}fps`,
              classification: 'normal-transition',
              recoverySucceeded: true,
              resolvedAt: Date.now(),
            });
            const perfReset =
              perfProtectionControllerRef.current.resetForNewStreamConfig({
                targetQuality: nextQuality,
                nativeWidth: nextCapture.actualWidth,
                nativeHeight: nextCapture.actualHeight,
              });
            setPerfProtectionState(perfReset);
          }
          publishConfigRef.current = {
            simulcastLayers: nextLayerPlan.simulcastLayers,
            maxBitrate: nextMaxBitrate,
            quality: nextQuality,
            fps: nextFps,
          };
          bitrateControllerRef.current?.resetBaseBitrates(nextMaxBitrate, {
            quality: nextQuality,
            fps: nextFps,
            manualBitrateMbps: manualBitrateMbpsRef.current,
          });
          const perfCtrl = perfProtectionControllerRef.current;
          const presetResult = await enforceSenderEncodingPreset(
            localVideoTrackRef.current,
            {
              quality: nextQuality,
              fps: nextFps,
              nativeWidth: nextCapture.actualWidth,
              nativeHeight: nextCapture.actualHeight,
              manualBitrateMbps: manualBitrateMbpsRef.current,
              maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
              scalabilityMode: publishPlanRef.current?.scalabilityMode,
              performanceScaleStep: perfCtrl.getScaleStep(),
              disableExtraSimulcastLayers: perfCtrl.areExtraLayersDisabled(),
              preserveResolutionAt60Fps: nextNvencPolicy.preserveResolutionAt60Fps,
            },
          );
          if (!presetResult.ok) {
            setHardwareNotice(
              `Não foi possível confirmar a nova taxa no sender (${presetResult.error ?? 'setParameters recusado'}).`,
            );
          }
        }
      }

      statsSnapshotRef.current = null;
      const reportedWidth = nextCapture.actualWidth
        ? Math.min(nextCapture.actualWidth, preset.width)
        : preset.width;
      const reportedHeight = nextCapture.actualHeight
        ? Math.min(nextCapture.actualHeight, preset.height)
        : preset.height;
      const reportedFps =
        nextCapture.actualFps && nextCapture.actualFps > 0
          ? Math.min(nextCapture.actualFps, nextFps)
          : nextFps;

      const updated = await sendStreamHeartbeat(
        session.roomName,
        session.hostSecret,
        {
          viewerCount: room
            ? room.remoteParticipants.size
            : p2p
              ? p2p.getConnectedPeerCount()
              : 0,
          quality: nextQuality,
          fps: nextFps,
          actualWidth: reportedWidth,
          actualHeight: reportedHeight,
          actualFps: reportedFps,
          hasTabAudio: nextCapture.hasTabAudio,
          p2pConnectionPath:
            p2p && !room ? resolveCurrentP2pConnectionPath() : undefined,
          originDiagnostics: buildOriginDiagnostics(
            liveDiagRef.current,
            nextCapture,
            liveAudioDiagRef.current,
            (
              encoderSessionRef.current as AdaptiveEncoderSessionManager | null
            )?.getObservabilitySnapshot() ?? null,
            blackBoostTelemetryRef.current,
          ),
        },
        activeStreamModeRef.current,
      );
      if (updated) {
        setActiveStream(updated);
      }
    } catch {
      setHardwareNotice(
        'Não foi possível aplicar a nova configuração de vídeo neste momento.',
      );
    } finally {
      reconfiguringRef.current = false;
      setIsUpdatingSettings(false);
    }
  }

  async function applyLiveBitrateSetting(nextManualMbps: number | null) {
    const normalizedManual =
      typeof nextManualMbps === 'number' && Number.isFinite(nextManualMbps)
        ? Math.min(
            effectiveMaxManualBitrateMbps,
            Math.max(MIN_MANUAL_BITRATE_MBPS, Math.round(nextManualMbps)),
          )
        : null;

    setManualBitrateMbps(normalizedManual);
    manualBitrateMbpsRef.current = normalizedManual;

    if (desktopPerfSupported) {
      setDesktopPerfProfile((prev) =>
        saveDesktopPerformanceProfile({
          ...prev,
          bitrateMode: normalizedManual === null ? 'auto' : 'manual',
          manualBitrateMbps:
            normalizedManual !== null ? normalizedManual : prev.manualBitrateMbps,
        }),
      );
    }

    if (phase !== 'live') return;

    const nativeP2p = nativeP2pSessionRef.current;
    if (nativeP2p) {
      nativeRateRef.current = new DesktopNativeRate();
      const targetMbps = normalizedManual ??
        nativeBaseMbps(qualityRef.current,fpsRef.current,blackBoostConfigRef.current);
      await nativeP2p.setBitrateMbps(targetMbps);
      return;
    }

    const p2p = p2pSessionRef.current;
    const track = localVideoTrackRef.current;
    const cap = captureRef.current;
    if (!cap || reconfiguringRef.current) return;

    if (p2p && !roomRef.current) {
      await p2p.updateEncodingConfig({
        quality: qualityRef.current,
        fps: fpsRef.current,
        manualBitrateMbps: normalizedManual,
        maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
        manualResolutionLock: desktopManualLockRef.current,
        nativeWidth: cap.actualWidth,
        nativeHeight: cap.actualHeight,
      });
      return;
    }

    if (!track) return;

    const curQuality = qualityRef.current;
    const curFps = fpsRef.current;
    const nextMaxBitrate = resolveTargetBitrateBps(
      curQuality,
      curFps,
      normalizedManual,
      effectiveMaxManualBitrateMbps,
    );

    const bitrateNvencPolicy = getTargetedNvencPolicy(
      curQuality,
      curFps,
      'livekit',
    );
    const layerPlan = buildScreenShareLayerPlan({
      quality: curQuality,
      fps: curFps,
      nativeWidth: cap.actualWidth,
      nativeHeight: cap.actualHeight,
      manualBitrateMbps: normalizedManual,
      maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
      maxExtraSimulcastLayers: resolveEffectiveMaxExtraSimulcastLayers(
        curQuality,
        curFps,
        bitrateNvencPolicy,
      ),
    });

    if (publishConfigRef.current) {
      publishConfigRef.current = {
        ...publishConfigRef.current,
        simulcastLayers: layerPlan.simulcastLayers,
        maxBitrate: nextMaxBitrate,
      };
    }

    bitrateControllerRef.current?.resetBaseBitrates(nextMaxBitrate, {
      quality: curQuality,
      fps: curFps,
      manualBitrateMbps: normalizedManual,
    });
    if (bitrateControllerRef.current) {
      const nextBoost = bitrateControllerRef.current.getBlackBoostTelemetry();
      blackBoostTelemetryRef.current = nextBoost;
      setBlackBoostTelemetry(nextBoost);
    }

    const perfCtrl = perfProtectionControllerRef.current;
    const presetResult = await enforceSenderEncodingPreset(track, {
      quality: curQuality,
      fps: curFps,
      nativeWidth: cap.actualWidth,
      nativeHeight: cap.actualHeight,
      manualBitrateMbps: normalizedManual,
      maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
      scalabilityMode: publishPlanRef.current?.scalabilityMode,
      performanceScaleStep: perfCtrl.getScaleStep(),
      disableExtraSimulcastLayers: perfCtrl.areExtraLayersDisabled(),
      preserveResolutionAt60Fps: bitrateNvencPolicy.preserveResolutionAt60Fps,
    });

    if (manualBitrateMbpsRef.current !== normalizedManual) {
      return;
    }

    if (!presetResult.ok) {
      setHardwareNotice(
        `Não foi possível aplicar o bitrate no sender (${presetResult.error ?? 'setParameters recusado'}).`,
      );
      return;
    }

    try {
      const encodings = track.sender?.getParameters?.()?.encodings;
      const topEnc =
        encodings && encodings.length > 0
          ? (encodings.find((e) => e.rid === 'f') ?? encodings[encodings.length - 1])
          : undefined;
      if (
        topEnc &&
        typeof topEnc.maxBitrate === 'number' &&
        Number.isFinite(topEnc.maxBitrate) &&
        topEnc.maxBitrate > 0
      ) {
        const appliedSenderMaxBitrate = Math.round(topEnc.maxBitrate);
        const nextDiag: LiveEncoderDiagnostics = {
          ...liveDiagRef.current,
          senderMaxBitrateBps: appliedSenderMaxBitrate,
        };
        liveDiagRef.current = nextDiag;
        setLiveDiag(nextDiag);
      }
    } catch {
      // Ignore getParameters readback error
    }
  }

  async function handleTogglePerformanceProtection() {
    const perfCtrl = perfProtectionControllerRef.current;
    const cap = captureRef.current;
    const curQuality = qualityRef.current;
    const curFps = fpsRef.current;
    const now = Date.now();
    const evalRes = perfCtrl.setEnabled(!perfCtrl.isEnabled(), {
      targetQuality: curQuality,
      nativeWidth: cap?.actualWidth ?? null,
      nativeHeight: cap?.actualHeight ?? null,
      now,
    });
    setPerfProtectionState(evalRes.state);

    if (evalRes.changed) {
      const historySample = createBroadcasterDiagnosticSample(
        liveDiagRef.current,
        now,
        {
          ativa: evalRes.state.enabled,
          degrau: evalRes.state.scaleStep,
          resolucaoEnviada: `${evalRes.state.sentWidth}×${evalRes.state.sentHeight}`,
          camadasExtrasDesligadas: evalRes.state.extraLayersDisabled,
          evento: evalRes.state.lastEvent,
          motivo: evalRes.state.lastReason,
        },
      );
      diagnosticHistoryRef.current.push(historySample);
      updateBroadcasterDiagnostics({
        updatedAt: now,
        roomName: sessionRef.current?.roomName ?? null,
        targetQuality: curQuality,
        targetFps: curFps,
        diagnostics: liveDiagRef.current,
        history: diagnosticHistoryRef.current.toArray(),
        audioDiagnostics: cap?.hasTabAudio ? liveAudioDiagRef.current : null,
        adaptiveEncoder:
          encoderSessionRef.current?.getObservabilitySnapshot(now) ?? null,
        originDiagnostics: buildOriginDiagnostics(
          liveDiagRef.current,
          cap,
          liveAudioDiagRef.current,
          encoderSessionRef.current?.getObservabilitySnapshot(now) ?? null,
          blackBoostTelemetryRef.current,
        ),
        performanceProtection: evalRes.state,
        blackBoost: blackBoostTelemetryRef.current,
      });
    }

    const track = localVideoTrackRef.current;
    if (
      evalRes.needsSenderUpdate &&
      track &&
      cap &&
      !reconfiguringRef.current
    ) {
      const toggleNvencPolicy = getTargetedNvencPolicy(
        curQuality,
        curFps,
        'livekit',
      );
      await enforceSenderEncodingPreset(track, {
        quality: curQuality,
        fps: curFps,
        nativeWidth: cap.actualWidth,
        nativeHeight: cap.actualHeight,
        bitrateScale: bitrateControllerRef.current?.getCurrentScale() ?? 1,
        manualBitrateMbps: manualBitrateMbpsRef.current,
        maxManualBitrateMbps: effectiveMaxManualBitrateMbps,
        scalabilityMode: publishPlanRef.current?.scalabilityMode,
        performanceScaleStep: evalRes.state.scaleStep,
        disableExtraSimulcastLayers: evalRes.state.extraLayersDisabled,
        restoreExtraSimulcastLayers: evalRes.restoreExtraLayers,
        preserveResolutionAt60Fps: toggleNvencPolicy.preserveResolutionAt60Fps,
      });
      if (evalRes.restoreExtraLayers) {
        const trackWithDynacast = track as unknown as {
          refreshSubscribedCodecs?: () => Promise<void>;
        };
        await trackWithDynacast.refreshSubscribedCodecs?.();
      }
    }
  }

  async function handleCopyDiagnosticHistory() {
    const historyJson = JSON.stringify(
      diagnosticHistoryRef.current.toArray(),
      null,
      2,
    );
    let copied = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(historyJson);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied && typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = historyJson;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.left = '-9999px';
        document.body.appendChild(textarea);
        textarea.select();
        copied = document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch {
        copied = false;
      }
    }

    setHistoryCopyStatus(copied ? 'copied' : 'error');
    if (historyCopyTimerRef.current !== null) {
      window.clearTimeout(historyCopyTimerRef.current);
    }
    historyCopyTimerRef.current = window.setTimeout(() => {
      setHistoryCopyStatus('idle');
      historyCopyTimerRef.current = null;
    }, 2500);
  }

  async function confirmNativeVideoSettings() {
    const requested = pendingNativeVideoSettings;
    if (!requested || !nativeP2pSessionRef.current || !sessionRef.current ||
        endingRef.current || reconfiguringRef.current || isSwitchingSourceRef.current) return;
    setPendingNativeVideoSettings(null);
    setConfirmStopModalOpen(false);
    setDesktopPickerPurpose(null);
    setSimultaneousWatchPickerOpen(false);
    isUserEndingRef.current = true;
    reconfiguringRef.current = true;
    setIsUpdatingSettings(true);
    try {
      await cleanupBroadcast(true);
      setPreviewDisabled(true);
      setDiagnosticsExpanded(false);
      setCaptureResult(null);
      setActiveStream(null);
      setPrivateAccessCode(null);
      setGuestInviteExpiresAt(null);
      setGuestInviteRevoked(false);
      setErrorMessage(null);
      setErrorDetail(null);
      setQuality(requested.quality);
      setFps(requested.fps);
      qualityRef.current = requested.quality;
      fpsRef.current = requested.fps;
      if (desktopPerfSupported) {
        desktopManualLockRef.current = true;
        setDesktopPerfProfile((prev) =>
          saveDesktopPerformanceProfile({
            ...prev,
            mode: 'manual',
            quality: requested.quality,
            fps: requested.fps,
          }),
        );
      }
      setPhase('setup');
    } catch {
      // The local session is already invalidated by cleanupBroadcast; do not auto-start.
      setErrorMessage('Não foi possível confirmar o encerramento da sala. Verifique a conexão e tente novamente.');
      setPhase('ended');
    } finally {
      reconfiguringRef.current = false;
      setIsUpdatingSettings(false);
    }
  }

  async function handleStopBroadcast() {
    if (endingRef.current) return;
    setPendingNativeVideoSettings(null);
    isUserEndingRef.current = true;
    reconnectingLoopActiveRef.current = false;
    setIsNetworkReconnecting(false);
    setSimultaneousWatchPickerOpen(false);
    await cleanupBroadcast(true);
    setPhase('ended');
  }

  async function handleJoinSimultaneousInvite(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = simultaneousInviteInput.trim();
    if (!cleaned || !onWatchStream) {
      setSimultaneousInviteError('Informe o código ou link da live privada.');
      return;
    }
    setSimultaneousInviteLoading(true);
    setSimultaneousInviteError(null);
    try {
      let joined;
      try {
        joined = await joinGuestStreamByInvite(cleaned);
      } catch (guestErr) {
        if (
          isElectronDesktopEnvironment() &&
          isAuthenticated &&
          guestErr instanceof JoinStreamError &&
          guestErr.status === 404
        ) {
          joined = await joinStreamByCode(cleaned);
        } else {
          throw guestErr;
        }
      }
      if (
        sessionRef.current?.roomName &&
        joined.stream.roomName === sessionRef.current.roomName
      ) {
        setSimultaneousInviteError(
          'Esse código pertence à sua própria transmissão atual.',
        );
        return;
      }
      setSimultaneousInviteInput('');
      setSimultaneousWatchPickerOpen(false);
      onGuestStreamCreated?.();
      onWatchStream(joined.stream.roomName, joined, joined.stream.streamMode);
    } catch (err) {
      setSimultaneousInviteError(
        err instanceof Error
          ? err.message
          : 'Não foi possível entrar com este código.',
      );
    } finally {
      setSimultaneousInviteLoading(false);
    }
  }

  function handleCancelCaptureTest() {
    captureTestAbortRef.current?.abort();
    captureTestAbortRef.current = null;
    setCaptureTestProgress(null);
    setCaptureTestPhase((prev) =>
      prev === 'running' ? (captureTestResults.length > 0 ? 'done' : 'idle') : prev,
    );
  }

  async function handleRunVariant2Only() {
    captureTestAbortRef.current?.abort();
    const controller = new AbortController();
    captureTestAbortRef.current = controller;
    setCaptureTestError(null);
    setCaptureTestPhase('running');
    setCaptureTestProgress(null);

    try {
      const res2 = await runIsolatedCaptureVariant({
        spec: ISOLATED_CAPTURE_VARIANTS[1],
        durationMs: 15_000,
        signal: controller.signal,
        onProgress: (p) => setCaptureTestProgress(p),
      });
      setCaptureTestResults((prev) => [
        ...prev.filter((r) => r.variantId !== res2.variantId),
        res2,
      ]);
      setCaptureTestProgress(null);
      setCaptureTestPhase('done');
    } catch (err) {
      setCaptureTestProgress(null);
      if (err instanceof DOMException && err.name === 'AbortError') {
        setCaptureTestPhase('awaiting-variant-2');
        return;
      }
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir a Variante 2 do teste de captura.';
      setCaptureTestError(msg);
      setCaptureTestPhase('error');
    } finally {
      if (captureTestAbortRef.current === controller) {
        captureTestAbortRef.current = null;
      }
    }
  }

  async function handleRunCaptureTest() {
    captureTestAbortRef.current?.abort();
    const controller = new AbortController();
    captureTestAbortRef.current = controller;

    setCaptureTestResults([]);
    setCaptureTestError(null);
    setCaptureTestProgress(null);
    setCaptureTestPhase('running');

    try {
      const res1 = await runIsolatedCaptureVariant({
        spec: ISOLATED_CAPTURE_VARIANTS[0],
        durationMs: 15_000,
        signal: controller.signal,
        onProgress: (p) => setCaptureTestProgress(p),
      });
      setCaptureTestResults([res1]);
      setCaptureTestProgress(null);

      try {
        const res2 = await runIsolatedCaptureVariant({
          spec: ISOLATED_CAPTURE_VARIANTS[1],
          durationMs: 15_000,
          signal: controller.signal,
          onProgress: (p) => setCaptureTestProgress(p),
        });
        setCaptureTestResults([res1, res2]);
        setCaptureTestProgress(null);
        setCaptureTestPhase('done');
      } catch (err2) {
        setCaptureTestProgress(null);
        if (err2 instanceof DOMException && err2.name === 'AbortError') {
          setCaptureTestPhase('done');
          return;
        }
        if (isUserActivationRequiredError(err2)) {
          setCaptureTestPhase('awaiting-variant-2');
          return;
        }
        const msg2 =
          err2 instanceof Error
            ? err2.message
            : 'Não foi possível iniciar a Variante 2 do teste de captura.';
        setCaptureTestError(msg2);
        setCaptureTestPhase('error');
      }
    } catch (err1) {
      setCaptureTestProgress(null);
      if (err1 instanceof DOMException && err1.name === 'AbortError') {
        setCaptureTestPhase('idle');
        return;
      }
      const msg1 =
        err1 instanceof Error
          ? err1.message
          : 'Não foi possível iniciar o teste de captura.';
      setCaptureTestError(msg1);
      setCaptureTestPhase('error');
    } finally {
      if (captureTestAbortRef.current === controller) {
        captureTestAbortRef.current = null;
      }
    }
  }

  if (phase === 'ended') {
    return (
      <div
        className={`${
          compactMode ? 'min-h-0 h-full' : 'min-h-screen'
        } bg-[#060608] text-[#F7F7F8] flex flex-col`}
      >
        <main className="flex-1 flex items-center justify-center px-4 py-12">
          <div className="bs-fx-panel bs-fx-border w-full max-w-md rounded-2xl border border-[#DC2626]/25 bs-panel-surface p-8 text-center">
            <div className="w-12 h-12 rounded-2xl bg-[#260B11] border border-[#DC2626]/40 flex items-center justify-center mx-auto mb-4">
              <Radio className="w-5 h-5 text-[#EF4444]" />
            </div>
            <h1 className="font-display text-2xl font-semibold text-white">
              Transmissão encerrada
            </h1>
            <p className="mt-2 text-sm text-[#A1A1AA]">
              {hasActiveWatchSession
                ? 'Sua sala foi fechada com segurança. A transmissão que você está assistindo continua ativa.'
                : 'Sua sala foi fechada com segurança e removida das listagens.'}
            </p>
            {errorMessage && (
              <p className="mt-3 text-xs text-[#FCA5A5] rounded-lg border border-[#EF4444]/30 bg-[#EF4444]/10 p-2.5">
                {errorMessage}
              </p>
            )}
            <div className="mt-6 flex flex-col sm:flex-row gap-3">
              <button
                type="button"
                onClick={() => {
                  setPreviewDisabled(true);
                  setDiagnosticsExpanded(false);
                  setCaptureResult(null);
                  setActiveStream(null);
                  setPrivateAccessCode(null);
                  setErrorMessage(null);
                  setPhase('setup');
                }}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold text-sm transition-colors cursor-pointer"
              >
                Nova transmissão
              </button>
              <button
                type="button"
                onClick={onBackHome}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl border border-white/[0.12] bg-[#140E10] hover:bg-white/[0.08] text-white font-medium text-sm transition-colors cursor-pointer"
              >
                {hasActiveWatchSession ? 'Continuar assistindo' : 'Voltar ao início'}
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (phase === 'live' && (captureResult || nativeBroadcastMeta)) {
    const isNativeEngineLive = !captureResult && Boolean(nativeBroadcastMeta);
    const effectiveHasAudio = captureResult
      ? captureResult.hasTabAudio
      : Boolean(nativeBroadcastMeta?.hasAudio);
    const effectiveDisplaySurface =
      captureResult?.displaySurface ??
      nativeBroadcastMeta?.displaySurface ??
      'unknown';
    const effectiveAudioNotice = captureResult?.audioNotice ?? null;
    const effectiveQualityNotice = captureResult?.qualityNotice ?? null;
    const preset = QUALITY_PRESETS[quality];
    const sourceW =
      liveDiag.sourceWidth ??
      captureResult?.actualWidth ??
      nativeBroadcastMeta?.width ??
      null;
    const sourceH =
      liveDiag.sourceHeight ??
      captureResult?.actualHeight ??
      nativeBroadcastMeta?.height ??
      null;
    const sourceResLabel =
      sourceW && sourceH ? `${sourceW}×${sourceH}` : 'Indisponível';
    const txResLabel =
      liveDiag.txWidth && liveDiag.txHeight
        ? `${liveDiag.txWidth}×${liveDiag.txHeight}`
        : 'Indisponível';
    const captureFpsVal =
      liveDiag.captureFps ??
      captureResult?.actualFps ??
      nativeBroadcastMeta?.fps ??
      null;
    const captureFpsText =
      captureFpsVal !== null ? `${captureFpsVal} FPS` : 'Indisponível';

    const txFpsText =
      liveDiag.encodeFps !== null && liveDiag.encodeFps > 0
        ? `Codificação: ${txResLabel} · ${liveDiag.encodeFps} FPS`
        : viewerCount === 0
          ? 'Aguardando espectador'
          : `Codificação: ${txResLabel} · Indisponível`;

    const capturedHeight =
      captureResult?.actualHeight ?? nativeBroadcastMeta?.height ?? null;
    const baseLiveQualities: StreamQuality[] = desktopPerfSupported
      ? [...QUALITIES, '2160p']
      : QUALITIES;
    const supportedQualities: StreamQuality[] = baseLiveQualities.filter((q) => {
      if (q === quality) return true;
      if (!capturedHeight) return true;
      if (q === '2160p') return capturedHeight >= 2000;
      if (q === '1440p') return capturedHeight >= 1260;
      if (q === '1080p') return capturedHeight >= 940;
      if (q === '720p') return capturedHeight >= 640;
      return true;
    });

    const compactResolution =
      liveDiag.txWidth && liveDiag.txHeight
        ? `${liveDiag.txHeight}p`
        : formatStreamQualityLabel(quality);

    const compactFps =
      liveDiag.encodeFps && liveDiag.encodeFps > 0
        ? liveDiag.encodeFps
        : captureFpsVal;

    let encoderNotice: string | null = null;
    if (
      viewerCount > 0 &&
      liveDiag.txHeight !== null &&
      liveDiag.txHeight > 0 &&
      liveDiag.txHeight < preset.height - 60 &&
      (sourceH === null || sourceH >= preset.height - 60)
    ) {
      encoderNotice = `A codificação está reduzida para ${liveDiag.txWidth ?? '?'}×${liveDiag.txHeight} (abaixo de ${formatStreamQualityLabel(quality)})${liveDiag.qualityLimitationReason ? ` · Limitação: ${formatLimitationReasonLabel(liveDiag.qualityLimitationReason)}` : ''}.`;
    } else if (
      viewerCount > 0 &&
      captureFpsVal !== null &&
      captureFpsVal > 0 &&
      captureFpsVal < fps * 0.85
    ) {
      encoderNotice = `A captura ${isElectronDesktopEnvironment() ? 'da tela/janela' : 'do navegador/monitor'} está entregando ${captureFpsVal} FPS reais (abaixo dos ${fps} FPS escolhidos — limite do monitor, janela ou taxa real da origem).`;
    } else if (
      viewerCount > 0 &&
      liveDiag.encodeTimeMs !== null &&
      fps >= 55 &&
      liveDiag.encodeTimeMs > 16.7 &&
      liveDiag.encodeFps !== null &&
      liveDiag.encodeFps < fps * 0.92
    ) {
      encoderNotice = `O codificador (${formatEncoderModeLabel(liveDiag.encoderMode)}) está levando ${liveDiag.encodeTimeMs.toFixed(1).replace('.', ',')} ms/frame (limite de 16,7 ms para 60 FPS), entregando ${liveDiag.encodeFps} FPS reais.`;
    } else if (
      viewerCount > 0 &&
      liveDiag.encodeFps !== null &&
      liveDiag.encodeFps > 0 &&
      liveDiag.encodeFps < fps * 0.85
    ) {
      if (liveDiag.qualityLimitationReason === 'cpu') {
        encoderNotice = `O codificador (CPU/GPU) está entregando ${liveDiag.encodeFps} FPS no momento (abaixo dos ${fps} FPS escolhidos).`;
      } else if (liveDiag.qualityLimitationReason === 'bandwidth') {
        encoderNotice = `A rede está limitando o envio real para ${liveDiag.encodeFps} FPS (abaixo dos ${fps} FPS escolhidos).`;
      } else {
        encoderNotice = `Taxa de codificação atual em ${liveDiag.encodeFps} FPS (abaixo dos ${fps} FPS escolhidos — pode ocorrer em telas estáticas ou por limite ${isElectronDesktopEnvironment() ? 'do sistema/GPU' : 'do navegador/dispositivo'}).`;
      }
    }

    const hwVerification = evaluateHardwareEncoderVerification(
      activeCaps?.gpu,
      liveDiag,
    );
    if (!encoderNotice && viewerCount > 0 && hwVerification.notice) {
      encoderNotice = hwVerification.notice;
    }

    const gpuVendorText = activeCaps?.gpu.vendor
      ? activeCaps.gpu.renderer
        ? `${activeCaps.gpu.vendor} (${activeCaps.gpu.renderer})`
        : activeCaps.gpu.vendor
      : activeCaps?.gpu.renderer || null;

    const encoderDetailText = liveDiag.encoderImplementation
      ? hwVerification.verifiedNvidiaNvenc && gpuVendorText
        ? `${liveDiag.encoderImplementation} · NVENC verificado (${gpuVendorText})`
        : gpuVendorText && liveDiag.encoderMode === 'hardware'
          ? `${liveDiag.encoderImplementation} · ${gpuVendorText}`
          : liveDiag.encoderImplementation
      : hwVerification.label;

    const activeLayersText =
      liveDiag.activeLayersCount !== null
        ? liveDiag.activeLayerRids.length > 0
          ? `${liveDiag.activeLayersCount} (${liveDiag.activeLayerRids.join(', ')})`
          : `${liveDiag.activeLayersCount} camada(s)`
        : 'Indisponível';

    const outgoingAudioPercent = Math.round(
      (outgoingAudioMuted ? 0 : outgoingAudioVolume) * 100,
    );

    const watchableFriendStreams = liveAvailableStreams.filter(
      (s) => s.roomName !== (activeStream?.roomName ?? sessionRef.current?.roomName),
    );

    return (
      <div
        className={`${
          compactMode ? 'min-h-0 h-full' : 'min-h-screen'
        } bg-[#060608] text-[#F7F7F8] flex flex-col`}
      >
        {/* Top bar */}
        <header className="border-b border-white/[0.08] bg-[#080607]/95 backdrop-blur-md">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 min-h-16 py-2 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {onBrowseStreams && (
                <button
                  type="button"
                  onClick={onBrowseStreams}
                  title="Voltar ao menu principal mantendo sua transmissão ao vivo ativa"
                  className="min-h-[34px] px-2.5 rounded-lg border border-white/[0.12] bg-[#140E10] hover:bg-white/[0.08] text-xs font-medium text-[#D4D4D8] hover:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Menu</span>
                </button>
              )}
              <span className="inline-flex items-center gap-2 text-xs font-semibold tracking-wide text-[#EF4444] shrink-0">
                <span className="w-2 h-2 rounded-full bg-[#EF4444]" />
                AO VIVO
              </span>
              <span className="text-sm font-medium text-white truncate">
                {activeStream?.title || title.trim() || 'Transmissão ao vivo'}
              </span>
              {isNativeEngineLive && (
                <span className="inline-flex items-center gap-1 rounded-md border border-[#EF4444]/45 bg-[#2A0A10] px-2 py-0.5 text-[11px] font-semibold text-[#FCA5A5] shrink-0">
                  BLACK ENGINE NATIVE
                </span>
              )}
              {activeStreamMode === 'guest-private' ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-[#DC2626]/40 bg-[#260B11] px-2 py-0.5 text-[11px] font-semibold text-[#FCA5A5] shrink-0">
                  <Lock className="w-3 h-3" />
                  Live privada
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-md border border-white/[0.12] bg-[#140E10] px-2 py-0.5 text-[11px] font-semibold text-[#E4E4E7] shrink-0">
                  <Users className="w-3 h-3 text-[#EF4444]" />
                  Amigos
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 sm:gap-3 shrink-0">
              {(onWatchStream || onBrowseStreams) && (
                <button
                  type="button"
                  onClick={() =>
                    setSimultaneousWatchPickerOpen((prev) => !prev)
                  }
                  aria-expanded={simultaneousWatchPickerOpen}
                  title="Assistir a outra transmissão ao mesmo tempo sem interromper a sua"
                  className={`bs-fx-btn min-h-[38px] px-3 py-1.5 rounded-lg border text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    simultaneousWatchPickerOpen || hasActiveWatchSession
                      ? 'border-[#DC2626]/60 bg-[#260B11] text-white'
                      : 'border-white/[0.12] bg-[#140E10] hover:bg-white/[0.08] text-[#E4E4E7]'
                  }`}
                >
                  <Tv className="w-4 h-4 text-[#EF4444]" />
                  <span>
                    {hasActiveWatchSession ? 'Trocar live' : 'Assistir amigo'}
                  </span>
                  {watchableFriendStreams.length > 0 && (
                    <span className="text-[11px] font-mono-tabular text-[#FCA5A5]">
                      ({watchableFriendStreams.length})
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => setViewersListExpanded((prev) => !prev)}
                aria-expanded={viewersListExpanded}
                title="Ver espectadores conectados"
                className={`min-h-[38px] px-3 py-1.5 rounded-lg border text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 tabular-nums transition-colors cursor-pointer whitespace-nowrap mr-0.5 ${
                  viewersListExpanded
                    ? 'border-[#DC2626]/60 bg-[#260B11] text-white'
                    : 'border-white/[0.1] bg-[#140E10] hover:bg-white/[0.08] text-[#E4E4E7]'
                }`}
              >
                <Users className="w-4 h-4 text-[#EF4444]" />
                <span>
                  {viewerCount}{' '}
                  {viewerCount === 1 ? 'espectador' : 'espectadores'}
                </span>
                {viewersListExpanded ? (
                  <ChevronUp className="w-3.5 h-3.5 text-[#A1A1AA]" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5 text-[#A1A1AA]" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setLiveControlsVisible((prev) => !prev)}
                title="Mostrar ou ocultar painel de transmissão"
                className={`bs-fx-btn min-h-[42px] px-3 py-2 rounded-lg border text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap ${
                  liveControlsVisible
                    ? 'border-white/[0.12] bg-[#140E10] hover:bg-white/[0.08] text-[#E4E4E7]'
                    : 'border-[#DC2626] bg-[#260B11] text-white'
                }`}
              >
                {liveControlsVisible ? (
                  <EyeOff className="w-3.5 h-3.5 text-[#A1A1AA]" />
                ) : (
                  <Eye className="w-3.5 h-3.5 text-[#EF4444]" />
                )}
                <span className="hidden lg:inline">Controles</span>
              </button>

              {getPlatformCapabilities().supportsGlobalF10MiniPanel && (
                <button
                  type="button"
                  onClick={handleToggleFloatingPanel}
                  title={`Mini Black${shortcutMap?.floatingPanelToggle?.enabled && shortcutMap.floatingPanelToggle.label ? ` (${shortcutMap.floatingPanelToggle.label})` : ''}`}
                  className={`bs-fx-btn min-h-[42px] px-3 py-2 rounded-lg border text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap ${
                    floatingPanelOpen || isFloatingPanelExternal
                      ? 'border-[#DC2626] bg-[#260B11] text-white'
                      : 'border-white/[0.12] bg-[#140E10] hover:bg-white/[0.08] text-[#E4E4E7]'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-[#EF4444]" />
                  <span>Mini Black</span>
                  {shortcutMap?.floatingPanelToggle?.enabled &&
                    shortcutMap.floatingPanelToggle.label && (
                      <span className="hidden xl:inline text-[10px] font-mono-tabular px-1.5 py-0.5 rounded bg-white/[0.08] text-[#D4D4D8]">
                        {shortcutMap.floatingPanelToggle.label}
                      </span>
                    )}
                </button>
              )}

              <button
                type="button"
                disabled={isSwitchingSource || isUpdatingSettings || isNetworkReconnecting}
                onClick={() => void handleSwitchShareSource()}
                className="bs-fx-btn min-h-[42px] px-3.5 py-2 rounded-lg border border-white/[0.14] bg-[#140E10] hover:bg-white/[0.08] active:scale-[0.98] text-white font-medium text-xs sm:text-sm inline-flex items-center gap-2 transition-all cursor-pointer whitespace-nowrap disabled:opacity-60"
              >
                <RefreshCw
                  className={`w-4 h-4 text-[#EF4444] ${isSwitchingSource ? 'animate-spin' : ''}`}
                />
                {isSwitchingSource
                  ? 'Trocando fonte...'
                  : 'Trocar compartilhamento'}
              </button>

              <button
                type="button"
                onClick={() => void handleStopBroadcast()}
                className="bs-fx-btn min-h-[42px] px-4 py-2 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] active:scale-[0.98] text-white font-semibold text-xs sm:text-sm inline-flex items-center gap-2 transition-all cursor-pointer whitespace-nowrap"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                ENCERRAR
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 flex flex-col gap-5">
          {simultaneousWatchPickerOpen && (onWatchStream || onBrowseStreams) && (
            <section
              aria-label="Assistir transmissão simultânea"
              className="rounded-xl border border-white/[0.12] bs-panel-surface p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    Assistir simultaneamente
                  </h2>
                  <p className="text-xs text-[#A1A1AA]">
                    Sua transmissão continua ao vivo normalmente enquanto você assiste a outra live.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {onBrowseStreams && (
                    <button
                      type="button"
                      onClick={() => {
                        setSimultaneousWatchPickerOpen(false);
                        onBrowseStreams();
                      }}
                      className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.09] text-xs font-medium text-white cursor-pointer whitespace-nowrap"
                    >
                      Abrir aba Transmissões
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSimultaneousWatchPickerOpen(false)}
                    aria-label="Fechar seletor de live simultânea"
                    className="w-8 h-8 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.1] text-[#A1A1AA] hover:text-white inline-flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {watchableFriendStreams.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {watchableFriendStreams.map((stream) => {
                    const isWatchingThis = activeWatchRoomName === stream.roomName;
                    return (
                      <div
                        key={stream.roomName}
                        className="rounded-lg border border-white/[0.1] bg-[#0B080A] px-3 py-2.5 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-white truncate">
                            {stream.title}
                          </p>
                          <p className="text-[11px] text-[#A1A1AA] truncate">
                            {stream.hostName} · {stream.viewerCount}{' '}
                            {stream.viewerCount === 1 ? 'espectador' : 'espectadores'}
                          </p>
                        </div>
                        {onWatchStream && (
                          <button
                            type="button"
                            onClick={() => {
                              setSimultaneousWatchPickerOpen(false);
                              onWatchStream(
                                stream.roomName,
                                undefined,
                                stream.streamMode,
                              );
                            }}
                            className="min-h-[34px] px-3 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                            {isWatchingThis ? 'Focar' : 'Assistir'}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-[#A1A1AA]">
                  Nenhuma transmissão de amigo disponível agora. Você pode entrar em uma live privada por código abaixo.
                </p>
              )}

              {onWatchStream && (
                <form
                  onSubmit={(e) => void handleJoinSimultaneousInvite(e)}
                  className="flex flex-col sm:flex-row gap-2 pt-1 border-t border-white/[0.08]"
                >
                  <input
                    type="text"
                    value={simultaneousInviteInput}
                    onChange={(e) => {
                      setSimultaneousInviteInput(e.target.value);
                      if (simultaneousInviteError) setSimultaneousInviteError(null);
                    }}
                    placeholder="Código ou link de live privada (ex: AB12-CD34)"
                    className="flex-1 min-h-[38px] px-3 rounded-lg border border-white/[0.12] bg-[#060608] text-xs text-white placeholder-[#71717A] focus:outline-none focus:border-[#EF4444]"
                  />
                  <button
                    type="submit"
                    disabled={simultaneousInviteLoading}
                    className="min-h-[38px] px-4 rounded-lg border border-[#DC2626]/50 bg-[#260B11] hover:bg-[#3A111B] text-xs font-semibold text-white cursor-pointer disabled:opacity-60 whitespace-nowrap"
                  >
                    {simultaneousInviteLoading ? 'Entrando...' : 'Assistir por código'}
                  </button>
                </form>
              )}
              {simultaneousInviteError && (
                <p className="text-xs text-[#FCA5A5]">{simultaneousInviteError}</p>
              )}
            </section>
          )}
          {/* Network Reconnect Banner */}
          {(isNetworkReconnecting ||
            connectionState === ConnectionState.Reconnecting) && (
            <div className="rounded-xl border border-[#DC2626]/50 bg-[#260B11] px-4 py-3 flex items-center justify-between gap-3 text-sm text-[#FCA5A5]">
              <div className="flex items-center gap-2.5">
                <Wifi className="w-4 h-4 text-[#EF4444] animate-pulse shrink-0" />
                <span>
                  Conexão oscilou — reconectando automaticamente à mesma sala sem desconectar os espectadores
                  {reconnectAttempt > 0 ? ` (tentativa ${reconnectAttempt})` : '...'}
                </span>
              </div>
            </div>
          )}

          {/* Private Live by Code Invite Controls (for both authenticated hosts choosing private mode and unauthenticated visitors) */}
          {activeStreamMode === 'guest-private' && (
            <div className="rounded-xl border border-[#DC2626]/40 bs-panel-surface px-4 py-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-[#260B11] border border-[#DC2626]/40 flex items-center justify-center shrink-0">
                    <KeyRound className="w-4 h-4 text-[#EF4444]" />
                  </div>
                  <div className="min-w-0">
                    <span className="block text-xs font-medium text-[#FCA5A5]">
                      {guestInviteRevoked
                        ? 'Convite revogado — novas entradas bloqueadas'
                        : 'Live privada por código — Convite exclusivo'}
                    </span>
                    {!guestInviteRevoked && privateAccessCode ? (
                      <span className="block font-mono-tabular text-lg font-bold tracking-[0.16em] text-white">
                        {privateAccessCode}
                      </span>
                    ) : !guestInviteRevoked && !activeStream ? (
                      <span className="block text-xs text-[#FCA5A5]">
                        Preparando sala e confirmando transmissão... O código será exibido em instantes.
                      </span>
                    ) : (
                      <span className="block text-xs text-[#A1A1AA]">
                        Gere um novo convite caso queira liberar acesso novamente.
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!guestInviteRevoked && privateAccessCode && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleCopyPrivateCode()}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        {codeCopyStatus === 'copied' ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            Código copiado
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copiar código
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleCopyPrivateLink()}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-white/[0.14] bg-[#140E10] hover:bg-white/[0.08] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        {linkCopyStatus === 'copied' ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            Link copiado
                          </>
                        ) : (
                          <>
                            <Link2 className="w-3.5 h-3.5 text-[#EF4444]" />
                            Copiar link
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleSharePrivateInvite()}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-white/[0.14] bg-[#140E10] hover:bg-white/[0.08] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        {shareInviteStatus !== 'idle' ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            {shareInviteStatus === 'shared'
                              ? 'Convite compartilhado'
                              : 'Convite copiado'}
                          </>
                        ) : (
                          <>
                            <Share2 className="w-3.5 h-3.5 text-[#EF4444]" />
                            Compartilhar convite
                          </>
                        )}
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    disabled={inviteActionBusy !== null}
                    onClick={() => void handleRegenerateGuestInvite()}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg border border-white/[0.14] bg-[#140E10] hover:bg-white/[0.08] text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 text-[#EF4444] ${inviteActionBusy === 'regenerate' ? 'animate-spin' : ''}`}
                    />
                    Gerar novo convite
                  </button>

                  {!guestInviteRevoked && privateAccessCode && (
                    <button
                      type="button"
                      disabled={inviteActionBusy !== null}
                      onClick={() => void handleRevokeGuestInvite()}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#EF4444]/40 bg-[#260B11] hover:bg-[#3B0D14] text-[#FCA5A5] text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <ShieldOff className="w-3.5 h-3.5" />
                      Revogar convite
                    </button>
                  )}
                </div>
              </div>

              {!guestInviteRevoked && privateAccessCode && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06] text-[11px] text-[#A1A1AA]">
                  <span className="truncate font-mono-tabular">
                    Link privado: {getGuestInviteLink()}
                  </span>
                  <div className="flex items-center gap-3 shrink-0">
                    <button
                      type="button"
                      onClick={() => setViewersListExpanded((prev) => !prev)}
                      className="inline-flex items-center gap-1 text-[#FCA5A5] hover:text-white transition-colors cursor-pointer"
                    >
                      <Users className="w-3 h-3 text-[#EF4444]" />
                      {viewersListExpanded
                        ? 'Ocultar espectadores'
                        : `Ver espectadores (${viewerCount})`}
                    </button>
                    <span className="inline-flex items-center gap-1 text-[#D4D4D8]">
                      <Clock className="w-3 h-3 text-[#EF4444]" />
                      {guestInviteExpiresAt
                        ? `Expira às ${new Date(guestInviteExpiresAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
                        : 'Válido enquanto ao vivo'}
                    </span>
                  </div>
                </div>
              )}

              {inviteActionNotice && (
                <p className="text-xs text-[#FCA5A5] bg-[#260B11]/70 border border-[#DC2626]/30 rounded-lg px-3 py-2">
                  {inviteActionNotice}
                </p>
              )}
            </div>
          )}

          {/* Connected Viewers Panel (Host-only, live updated for both Friends and Private-by-Code lives) */}
          {viewersListExpanded && (
            <div className="rounded-xl border border-white/[0.1] bs-panel-surface px-4 py-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-white">
                  <Users className="w-3.5 h-3.5 text-[#EF4444]" />
                  <span>
                    Espectadores conectados ({Math.max(viewerCount, connectedViewers.length)})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setViewersListExpanded(false)}
                  className="text-[11px] text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  Fechar
                </button>
              </div>
              {connectedViewers.length === 0 ? (
                <p className="text-xs text-[#A1A1AA]">
                  {viewerCount > 0
                    ? `${viewerCount} ${viewerCount === 1 ? 'espectador conectado' : 'espectadores conectados'} — atualizando lista...`
                    : 'Nenhum espectador conectado no momento.'}
                </p>
              ) : (
                <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {connectedViewers.map((viewer) => (
                    <li
                      key={viewer.viewerIdentity}
                      className="rounded-lg border border-white/[0.08] bg-[#070506] px-3 py-2 flex items-center justify-between gap-2"
                    >
                      <span className="text-xs font-medium text-white truncate">
                        {viewer.displayName}
                      </span>
                      <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-white/[0.06] text-[#A1A1AA] shrink-0">
                        {viewer.principalType === 'guest' ? 'Convidado' : 'Conta'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Screen Preview */}
          <div className="bs-fx-player bs-fx-border relative w-full aspect-video rounded-2xl border border-white/[0.08] bg-black overflow-hidden">
            {isShareInterrupted ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#090708] text-center px-6 gap-3">
                <Monitor className="w-7 h-7 text-[#EF4444]" />
                <div className="space-y-1 max-w-md">
                  <p className="text-sm font-semibold text-white">
                    Compartilhamento interrompido
                  </p>
                  <p className="text-xs text-[#A1A1AA]">
                    Sua sala e seus espectadores continuam conectados. Escolha uma nova tela, janela ou guia para retomar o vídeo.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isSwitchingSource}
                  onClick={() => void handleSwitchShareSource()}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-sm font-semibold text-white inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <RefreshCw
                    className={`w-4 h-4 ${isSwitchingSource ? 'animate-spin' : ''}`}
                  />
                  {isSwitchingSource
                    ? 'Selecionando nova fonte...'
                    : 'Trocar compartilhamento'}
                </button>
              </div>
            ) : isNativeEngineLive ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#090708] text-center px-6 gap-3">
                <span className="inline-flex items-center gap-2 rounded-md border border-[#EF4444]/40 bg-[#24090F] px-3 py-1 text-xs font-semibold text-[#FCA5A5]">
                  <span className="w-2 h-2 rounded-full bg-[#EF4444]" />
                  BLACK ENGINE NATIVE ATIVO
                </span>
                <div className="space-y-1.5 max-w-lg">
                  <p className="text-sm font-semibold text-white">
                    Captura direta nativa ({nativeBroadcastMeta?.captureApi === 'wgc-window' ? 'WGC Janela' : 'DXGI Desktop Duplication'}) · {sourceResLabel} · {fps} FPS
                  </p>
                  <p className="text-xs text-[#A1A1AA]">
                    A captura D3D11 e a codificação H.264 em GPU acontecem fora do Chromium para reduzir impacto no jogo. A prévia local no host fica desativada nesse modo; os espectadores recebem o vídeo normalmente.
                  </p>
                  {nativeDelivery && <p className="text-xs text-white/80">{nativeDelivery}</p>}
                  {nativeBroadcastMeta?.sourceName && (
                    <p className="text-xs font-mono-tabular text-[#D4D4D8]">
                      Fonte: {nativeBroadcastMeta.sourceName}
                    </p>
                  )}
                </div>
              </div>
            ) : !previewDisabled && captureResult ? (
              <StableVideoStage
                rawVideoTrack={
                  isShareInterrupted ? null : captureResult.videoTrack
                }
                paused={isTabHidden}
                recoveryTrigger={previewRecoveryTrigger}
              />
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#090708] text-center px-6 gap-3">
                <EyeOff className="w-7 h-7 text-[#A1A1AA]" />
                <div className="space-y-1 max-w-md">
                  <p className="text-sm font-semibold text-white">
                    Prévia local desativada
                  </p>
                  <p className="text-xs text-[#A1A1AA]">
                    A captura e a publicação ao vivo continuam ativas, reduzindo carga local de GPU e {isElectronDesktopEnvironment() ? 'do aplicativo Desktop' : 'navegador'} durante jogos pesados.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewDisabled(false)}
                  className="min-h-[40px] px-4 py-2 rounded-lg border border-white/[0.12] bg-[#140E10] hover:bg-white/[0.08] text-xs font-medium text-white inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Eye className="w-3.5 h-3.5 text-[#EF4444]" />
                  Ativar prévia local
                </button>
              </div>
            )}
          </div>

          {/* Live status strip */}
          <div className="flex flex-wrap items-center justify-between gap-4 px-1 text-sm text-[#A1A1AA]">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {isShareInterrupted ? (
                <span className="font-medium text-[#EF4444]">
                  Compartilhamento interrompido · Sala ativa
                </span>
              ) : (
                <>
                  <span className="font-mono-tabular text-white">
                    Captura: {sourceResLabel} · {captureFpsText}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular text-[#D4D4D8]">
                    {txFpsText}
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1.5">
                {effectiveHasAudio ? (
                  <>
                    <Volume2 className="w-4 h-4 text-[#EF4444]" />
                    <span className="text-white">
                      {effectiveDisplaySurface === 'monitor'
                        ? 'Áudio da tela ativo'
                        : effectiveDisplaySurface === 'window'
                          ? 'Áudio da janela ativo'
                          : 'Áudio da guia ativo'}
                    </span>
                  </>
                ) : (
                  <>
                    <VolumeX className="w-4 h-4 text-[#71717A]" />
                    <span>Sem áudio capturado</span>
                  </>
                )}
              </span>
            </div>

            <div className="flex items-center gap-3 text-xs text-[#71717A]">
              {isNativeEngineLive ? (
                <span>Pipeline direto GPU (sem prévia local)</span>
              ) : (
                <>
                  <span>Prévia silenciada para evitar eco</span>
                  <button
                    type="button"
                    onClick={() => setPreviewDisabled((prev) => !prev)}
                    className="min-h-[32px] px-2.5 py-1 rounded-lg border border-white/[0.1] bg-[#120D0F] hover:bg-white/[0.06] text-xs font-medium text-[#E4E4E7] inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {previewDisabled ? (
                      <>
                        <Eye className="w-3.5 h-3.5 text-[#EF4444]" />
                        Ativar prévia
                      </>
                    ) : (
                      <>
                        <EyeOff className="w-3.5 h-3.5" />
                        Desativar prévia
                      </>
                    )}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Live Quality, FPS, Bitrate & Outgoing Audio Switcher */}
          {!liveControlsVisible ? (
            <div className="rounded-xl border border-white/[0.08] bg-[#0D0A0B] px-4 py-3 flex items-center justify-between gap-3">
              <span className="text-xs text-[#A1A1AA]">
                Controles de qualidade, FPS e áudio ocultos para foco na visualização.
              </span>
              <button
                type="button"
                onClick={() => setLiveControlsVisible(true)}
                className="min-h-[34px] px-3 rounded-lg bg-[#260B11] border border-[#DC2626]/40 hover:bg-[#DC2626] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                Mostrar painel
              </button>
            </div>
          ) : (
          <section
            aria-label="Controles de transmissão ao vivo"
            className="bs-fx-panel bs-fx-border rounded-xl border border-white/[0.08] bs-panel-surface p-4 grid grid-cols-1 lg:grid-cols-4 gap-4"
          >
            <div>
              <span className="block text-xs font-medium text-[#A1A1AA] mb-2">
                Qualidade da transmissão
              </span>
              <div className="grid grid-cols-4 gap-1.5 p-1 rounded-xl bg-[#070506] border border-white/[0.08]">
                {QUALITIES.map((q) => {
                  const selected = quality === q;
                  return (
                    <button
                      key={q}
                      type="button"
                      disabled={isUpdatingSettings}
                      onClick={() => void applyLiveStreamSettings(q, fps)}
                      className={`min-h-[40px] px-2 rounded-lg text-xs sm:text-sm font-semibold font-mono-tabular transition-colors cursor-pointer disabled:opacity-60 ${
                        selected
                          ? 'bg-[#DC2626] text-white'
                          : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.05]'
                      }`}
                    >
                      {formatStreamQualityLabel(q)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <span className="block text-xs font-medium text-[#A1A1AA] mb-2">
                FPS da transmissão
              </span>
              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#070506] border border-white/[0.08]">
                {FPS_OPTIONS.map((f) => {
                  const selected = fps === f;
                  return (
                    <button
                      key={f}
                      type="button"
                      disabled={isUpdatingSettings}
                      onClick={() => void applyLiveStreamSettings(quality, f)}
                      className={`min-h-[40px] px-2 rounded-lg text-xs sm:text-sm font-semibold font-mono-tabular transition-colors cursor-pointer disabled:opacity-60 ${
                        selected
                          ? 'bg-[#DC2626] text-white'
                          : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.05]'
                      }`}
                    >
                      {f}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-2">
                <label
                  htmlFor="live-bitrate-slider"
                  className="text-xs font-medium text-[#A1A1AA]"
                >
                  Bitrate
                </label>
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold font-mono-tabular text-white">
                    {manualBitrateMbps !== null
                      ? `${manualBitrateMbps} Mbps`
                      : `Auto (${formatBitrate(displayAutoBitrateBps)})`}
                  </span>
                  <button
                    type="button"
                    aria-pressed={manualBitrateMbps === null}
                    disabled={isUpdatingSettings}
                    onClick={() => void applyLiveBitrateSetting(null)}
                    className={`min-h-[24px] px-2 py-0.5 rounded-md text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                      manualBitrateMbps === null
                        ? 'bg-[#DC2626] text-white'
                        : 'border border-white/[0.12] bg-[#070506] text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    Auto
                  </button>
                </div>
              </div>
              <div className="rounded-xl bg-[#070506] border border-white/[0.08] px-3 py-2">
                <input
                  id="live-bitrate-slider"
                  type="range"
                  min={MIN_MANUAL_BITRATE_MBPS}
                  max={effectiveMaxManualBitrateMbps}
                  step={1}
                  disabled={isUpdatingSettings}
                  value={
                    manualBitrateMbps ??
                    Math.min(
                      effectiveMaxManualBitrateMbps,
                      Math.max(
                        MIN_MANUAL_BITRATE_MBPS,
                        Math.round(
                          displayAutoBitrateBps / 1_000_000,
                        ),
                      ),
                    )
                  }
                  onChange={(e) =>
                    void applyLiveBitrateSetting(Number(e.target.value))
                  }
                  className="w-full accent-[#DC2626] cursor-pointer disabled:opacity-60"
                />
                <div className="flex items-center justify-between text-[10px] font-mono-tabular text-[#71717A] mt-0.5">
                  <span>{MIN_MANUAL_BITRATE_MBPS} Mbps</span>
                  <span>{effectiveMaxManualBitrateMbps} Mbps</span>
                </div>
              </div>
              <p className="mt-1 text-[11px] text-[#71717A]">
                Máx 70% do upload (speedtest.net).
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="text-xs font-medium text-[#A1A1AA]">
                  Áudio enviado na live
                </span>
                <span className="text-xs font-semibold font-mono-tabular text-white">
                  {effectiveHasAudio
                    ? `${outgoingAudioPercent}%`
                    : 'Sem faixa'}
                </span>
              </div>
              <div className="rounded-xl bg-[#070506] border border-white/[0.08] p-2.5 space-y-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!effectiveHasAudio}
                    onClick={() =>
                      void applyOutgoingAudioState(
                        outgoingAudioVolume,
                        !outgoingAudioMuted,
                      )
                    }
                    className={`flex-1 min-h-[32px] px-2 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45 ${
                      outgoingAudioMuted
                        ? 'bg-[#3B0D14] text-[#FCA5A5] border border-[#EF4444]/50'
                        : 'bg-[#140E10] text-white border border-white/[0.1] hover:bg-white/[0.08]'
                    }`}
                  >
                    {outgoingAudioMuted ? (
                      <>
                        <VolumeX className="w-3.5 h-3.5 text-[#EF4444]" />
                        Mudo
                      </>
                    ) : (
                      <>
                        <Volume2 className="w-3.5 h-3.5 text-[#EF4444]" />
                        Ativo
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={!effectiveHasAudio}
                    onClick={() =>
                      void applyOutgoingAudioState(
                        Math.max(0, outgoingAudioVolume - 0.1),
                        false,
                      )
                    }
                    aria-label="Diminuir volume enviado"
                    className="w-8 h-[32px] rounded-lg border border-white/[0.1] bg-[#140E10] hover:bg-white/[0.08] text-white inline-flex items-center justify-center cursor-pointer disabled:opacity-45"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={!effectiveHasAudio}
                    onClick={() =>
                      void applyOutgoingAudioState(
                        Math.min(1, outgoingAudioVolume + 0.1),
                        false,
                      )
                    }
                    aria-label="Aumentar volume enviado"
                    className="w-8 h-[32px] rounded-lg border border-white/[0.1] bg-[#140E10] hover:bg-white/[0.08] text-white inline-flex items-center justify-center cursor-pointer disabled:opacity-45"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  disabled={!effectiveHasAudio}
                  value={outgoingAudioMuted ? 0 : outgoingAudioVolume}
                  onChange={(e) =>
                    void applyOutgoingAudioState(Number(e.target.value), false)
                  }
                  aria-label="Volume do áudio enviado aos espectadores"
                  className="w-full accent-[#DC2626] cursor-pointer disabled:opacity-45"
                />
                {getPlatformCapabilities().isWindowsDesktop && (
                  <div className="pt-1.5 border-t border-white/[0.06] space-y-1">
                    <div className="flex items-center justify-between text-[10px] text-[#71717A]">
                      <span>Qualidade Opus (Desktop)</span>
                      <span className="font-mono-tabular text-[#D4D4D8]">
                        {desktopAudioBitrateKbps} kbps
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {DESKTOP_AUDIO_BITRATE_OPTIONS.map((kbps) => (
                        <button
                          key={kbps}
                          type="button"
                          onClick={() => void applyDesktopAudioBitrateSetting(kbps)}
                          className={`min-h-[26px] rounded-md text-[10px] font-mono-tabular font-semibold transition-colors cursor-pointer ${
                            desktopAudioBitrateKbps === kbps
                              ? 'bg-[#DC2626] text-white'
                              : 'bg-[#140E10] text-[#A1A1AA] hover:text-white border border-white/[0.08]'
                          }`}
                        >
                          {kbps}k
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>
          )}

          {getPlatformCapabilities().isWindowsDesktop && desktopSmartAudioState && (
            <DesktopAudioMixerPanel
              state={desktopSmartAudioState}
              refreshing={desktopAudioAppsRefreshing}
              onRefreshApps={() => void handleRefreshDesktopAudioApps()}
              onUpdateApps={(apps) => void handleUpdateDesktopMixerApps(apps)}
              onUpdateExclusiveAudio={(patch) =>
                void handleUpdateDesktopExclusiveAudio(patch)
              }
            />
          )}

          {(switchSourceNotice ||
            effectiveAudioNotice ||
            effectiveQualityNotice ||
            encoderNotice ||
            hardwareNotice ||
            (effectiveHasAudio &&
              (liveAudioDiag.clippingDetected === true ||
                liveAudioDiag.echoCancellation === true ||
                liveAudioDiag.noiseSuppression === true ||
                liveAudioDiag.autoGainControl === true))) && (
            <div className="rounded-xl border border-white/[0.1] bs-panel-surface p-4 flex flex-col gap-2 text-sm text-[#D4D4D8]">
              {switchSourceNotice && (
                <div className="flex items-start gap-2.5">
                  <RefreshCw className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                  <span>{switchSourceNotice}</span>
                </div>
              )}
              {hardwareNotice && (
                <div className="flex items-start gap-2.5">
                  <Info className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                  <span>{hardwareNotice}</span>
                </div>
              )}
              {effectiveAudioNotice && (
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                  <span>{effectiveAudioNotice}</span>
                </div>
              )}
              {effectiveHasAudio &&
                (liveAudioDiag.echoCancellation === true ||
                  liveAudioDiag.noiseSuppression === true ||
                  liveAudioDiag.autoGainControl === true) && (
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                    <span>
                      {isElectronDesktopEnvironment() ? 'O aplicativo Desktop ou o Windows' : 'O navegador ou sistema operacional'} manteve processamento de áudio ativo na captura ({formatApmStatus(liveAudioDiag)}), o que pode abafar ou comprimir o som original.
                    </span>
                  </div>
                )}
              {effectiveHasAudio &&
                liveAudioDiag.clippingDetected === true && (
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                    <span>
                      Saturação detectada na entrada de áudio capturada (nível no limite máximo). Reduza ligeiramente o volume do jogo, aplicativo ou guia de origem para evitar distorção.
                    </span>
                  </div>
                )}
              {effectiveQualityNotice && (
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                  <span>{effectiveQualityNotice}</span>
                </div>
              )}
              {encoderNotice && (
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                  <span>{encoderNotice}</span>
                </div>
              )}
            </div>
          )}

          {desktopPerfSupported && (
            <DesktopLiveDiagnosticsCard
              configuredQuality={quality}
              configuredFps={fps}
              configuredBitrateBps={nativeBroadcastMeta && manualBitrateMbps === null ? displayAutoBitrateBps : resolveTargetBitrateBps(
                quality,
                fps,
                manualBitrateMbps,
                effectiveMaxManualBitrateMbps,
              )}
              configuredCodec={desktopPerfProfile.preferredCodec}
              hardwareMode={hwMode}
              gpuPreference={desktopPerfProfile.gpuPreference ?? 'auto'}
              diagnostics={liveDiag}
              sysTelemetry={desktopSysTelemetry}
              connectionStateLabel={
                connectionState === ConnectionState.Reconnecting
                  ? 'Reconectando...'
                  : phase === 'live'
                    ? 'Conectado'
                    : 'Preparando'
              }
              stabilitySummary={stabilitySummary}
              gameCaptureDiagnosis={gameCaptureDiagnosis}
              connectionPathLabel={p2pLiveTelemetry?.connectionPathLabel ?? null}
              signalingConnected={p2pLiveTelemetry?.signalingConnected ?? null}
              dtlsState={p2pLiveTelemetry?.dtlsState ?? null}
              selectedCandidatePairLabel={
                p2pLiveTelemetry?.selectedCandidatePair
                  ? `${p2pLiveTelemetry.selectedCandidatePair.localCandidateType ?? '?'}→${p2pLiveTelemetry.selectedCandidatePair.remoteCandidateType ?? '?'}${p2pLiveTelemetry.selectedCandidatePair.protocol ? ` (${p2pLiveTelemetry.selectedCandidatePair.protocol})` : ''}`
                  : null
              }
              recoveryAttempts={p2pLiveTelemetry?.recoveryAttempts ?? null}
              lastDisconnectReason={p2pLiveTelemetry?.lastDisconnectReason ?? null}
            />
          )}

          {/* Real WebRTC Hardware & Encoder Diagnostics */}
          <section
            aria-label="Diagnóstico de transmissão"
            className="bs-fx-panel bs-fx-border rounded-xl border border-white/[0.08] bs-panel-surface p-4 sm:p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4 text-[#EF4444]" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  Diagnóstico de transmissão (WebRTC real)
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                <span className="text-xs text-[#71717A]">
                  Preferência: {getHardwareModeLabel(hwMode)}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyDiagnosticHistory()}
                  className="min-h-[32px] px-2.5 py-1 rounded-lg border border-white/[0.1] bg-[#070506] hover:bg-white/[0.06] text-xs font-medium text-[#E4E4E7] inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {historyCopyStatus === 'copied' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-[#22C55E]" />
                      Histórico copiado
                    </>
                  ) : historyCopyStatus === 'error' ? (
                    <>
                      <AlertTriangle className="w-3.5 h-3.5 text-[#EF4444]" />
                      Falha ao copiar
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-[#EF4444]" />
                      Copiar histórico
                    </>
                  )}
                </button>
                <button
                  type="button"
                  aria-expanded={diagnosticsExpanded}
                  onClick={() => {
                    setDiagnosticsExpanded((prev) => {
                      const next = !prev;
                      if (next) {
                        setLiveDiag(liveDiagRef.current);
                        setLiveAudioDiag(liveAudioDiagRef.current);
                        setPerfProtectionState(
                          perfProtectionControllerRef.current.getState({
                            targetQuality: qualityRef.current,
                            nativeWidth: captureRef.current?.actualWidth ?? null,
                            nativeHeight: captureRef.current?.actualHeight ?? null,
                          }),
                        );
                      }
                      return next;
                    });
                  }}
                  className="min-h-[32px] px-2.5 py-1 rounded-lg border border-white/[0.1] bg-[#070506] hover:bg-white/[0.06] text-xs font-medium text-[#E4E4E7] inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {diagnosticsExpanded ? (
                    <>
                      <ChevronUp className="w-3.5 h-3.5" />
                      Recolher diagnóstico
                    </>
                  ) : (
                    <>
                      <ChevronDown className="w-3.5 h-3.5" />
                      Mostrar diagnóstico
                    </>
                  )}
                </button>
              </div>
            </div>

            {diagnosticsExpanded && (
              <>
            <div className="rounded-lg border border-white/[0.08] bg-[#070506] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[#71717A]">Conexão da transmissão:</span>
                <span className="font-semibold text-white">
                  Seleção automática ativa
                </span>
              </div>
              <span className="font-mono-tabular text-[11px] text-[#A1A1AA]">
                Espectadores conectados: {viewerCount}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div>
                <span className="block text-[#71717A]">Codificação</span>
                <span
                  className={`mt-0.5 block font-mono-tabular text-sm font-medium ${
                    liveDiag.encoderMode === 'hardware'
                      ? 'text-[#EF4444]'
                      : 'text-white'
                  }`}
                >
                  {formatEncoderModeLabel(liveDiag.encoderMode)}
                </span>
              </div>

              <div>
                <span className="block text-[#71717A]">Codec real</span>
                <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                  {liveDiag.codec ?? 'Indisponível'}
                </span>
              </div>

              <div>
                <span className="block text-[#71717A]">
                  Resolução real (captura)
                </span>
                <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                  {sourceResLabel}
                </span>
                {sourceW &&
                  sourceH &&
                  sourceH === preset.height &&
                  sourceW !== preset.width && (
                    <span className="mt-0.5 block text-[11px] text-[#71717A]">
                      Proporção da origem preservada
                    </span>
                  )}
              </div>

              <div>
                <span className="block text-[#71717A]">
                  Resolução real (codificada)
                </span>
                <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                  {txResLabel}
                </span>
              </div>

              <div>
                <span className="block text-[#71717A]">FPS real (captura)</span>
                <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                  {captureFpsVal !== null
                    ? `${captureFpsVal} FPS`
                    : 'Indisponível'}
                </span>
                <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                  Track:{' '}
                  {liveDiag.trackSettingsFps !== null
                    ? `${liveDiag.trackSettingsFps}`
                    : 'Indisp.'}{' '}
                  · Src:{' '}
                  {liveDiag.mediaSourceFps !== null
                    ? `${liveDiag.mediaSourceFps}`
                    : 'Indisp.'}
                  {liveDiag.trackCapabilitiesMaxFps !== null
                    ? ` · Máx ${liveDiag.trackCapabilitiesMaxFps}`
                    : ''}
                </span>
              </div>

              <div>
                <span className="block text-[#71717A]">
                  FPS real (codificação)
                </span>
                <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                  {liveDiag.encodeFps !== null
                    ? `${liveDiag.encodeFps} FPS`
                    : 'Indisponível'}
                </span>
                <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                  Tempo de codificação:{' '}
                  {liveDiag.encodeTimeMs !== null
                    ? `${liveDiag.encodeTimeMs.toFixed(1).replace('.', ',')} ms/fr`
                    : 'Indisponível'}
                </span>
              </div>

              <div>
                <span className="block text-[#71717A]">FPS real (enviado)</span>
                <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                  {liveDiag.sentFps !== null
                    ? `${liveDiag.sentFps} FPS`
                    : 'Indisponível'}
                </span>
              </div>

              <div className="col-span-2 grid grid-cols-2 gap-4">
                <div>
                  <span className="block text-[#71717A]">
                    Bitrate solicitado / sender
                  </span>
                  <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                    {formatBitrate(liveDiag.senderMaxBitrateBps)}
                  </span>
                  <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                    Solicitado:{' '}
                    {manualBitrateMbps !== null
                      ? `${manualBitrateMbps} Mbps (manual)`
                      : `${formatBitrate(displayAutoBitrateBps)} (auto)`}
                  </span>
                </div>

                <div>
                  <span className="block text-[#71717A]">
                    Bitrate real (enviado)
                  </span>
                  <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                    {formatBitrate(liveDiag.bitrateBps)}
                  </span>
                  {p2pLiveTelemetry &&
                    p2pLiveTelemetry.connectedPeers > 1 &&
                    p2pLiveTelemetry.aggregateOutboundBitrateBps !== null && (
                      <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                        Upload total ({p2pLiveTelemetry.connectedPeers} peers):{' '}
                        {formatBitrate(p2pLiveTelemetry.aggregateOutboundBitrateBps)}
                      </span>
                    )}
                </div>
              </div>

              <div>
                <span className="block text-[#71717A]">Frames descartados</span>
                <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                  {liveDiag.framesDropped !== null
                    ? String(liveDiag.framesDropped)
                    : 'Indisponível'}
                </span>
              </div>

              <div>
                <span className="block text-[#71717A]">Perda de pacotes</span>
                <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                  {liveDiag.packetLossRate !== null
                    ? `${(liveDiag.packetLossRate * 100).toFixed(1).replace('.', ',')}%`
                    : 'Indisponível'}
                </span>
              </div>

              <div>
                <span className="block text-[#71717A]">Camadas simulcast</span>
                <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                  {activeLayersText}
                </span>
              </div>

              <div>
                <span className="block text-[#71717A]">
                  Limitação atual (WebRTC)
                </span>
                <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                  {formatLimitationReasonLabel(liveDiag.qualityLimitationReason)}
                </span>
                <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                  Gargalo: {formatOriginBottleneckLabel(liveDiag.bottleneck)}
                </span>
              </div>

              <div className="col-span-2 sm:col-span-4 pt-2 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="block text-[#71717A]">
                    Codificador utilizado
                  </span>
                  <span className="mt-0.5 block font-mono-tabular text-xs text-[#E4E4E7] break-all">
                    {encoderDetailText}
                  </span>
                </div>
                <span className="text-[11px] font-mono-tabular text-[#71717A]">
                  Jitter:{' '}
                  {liveDiag.jitterMs !== null
                    ? `${liveDiag.jitterMs} ms`
                    : 'Indisponível'}
                  {liveDiag.rttMs !== null ? ` · RTT: ${Math.round(liveDiag.rttMs)} ms` : ''}{' '}
                  · Alvo: {formatStreamQualityLabel(quality)} · {fps} FPS
                </span>
              </div>

              {desktopPerfSupported && (() => {
                const txBottleneck = identifyPipelineBottleneck({
                  configuredQuality: quality,
                  configuredFps: fps,
                  sourceHeight: liveDiag.sourceHeight,
                  captureFps: liveDiag.captureFps,
                  sentHeight: liveDiag.txHeight,
                  sentFps: liveDiag.sentFps ?? liveDiag.encodeFps,
                  encodeTimeMs: liveDiag.encodeTimeMs,
                  qualityLimitationReason: liveDiag.qualityLimitationReason,
                  packetLossRate: liveDiag.packetLossRate,
                  rttMs: liveDiag.rttMs,
                  jitterMs: liveDiag.jitterMs,
                });
                const nativeProbe = desktopSysTelemetry?.gpu?.nativeVideoProbe;
                const nativeHwEncoders = nativeProbe?.hwEncoders
                  ? [
                      nativeProbe.hwEncoders.h264 ? 'H.264' : null,
                      nativeProbe.hwEncoders.hevc ? 'HEVC' : null,
                      nativeProbe.hwEncoders.av1 ? 'AV1' : null,
                    ].filter(Boolean)
                  : [];
                return (
                  <div className="col-span-2 sm:col-span-4 pt-2 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-tabular text-[#A1A1AA]">
                    <span>
                      Análise Desktop:{' '}
                      <strong
                        className={
                          txBottleneck.stage === 'none'
                            ? 'text-emerald-400'
                            : 'text-[#FCA5A5]'
                        }
                      >
                        {txBottleneck.label}
                      </strong>
                      {desktopSysTelemetry?.cpu
                        ? ` · CPU App ${desktopSysTelemetry.cpu.appCpuPercent.toFixed(1)}% · GPU Proc ${desktopSysTelemetry.cpu.gpuProcessCpuPercent.toFixed(1)}%`
                        : ''}
                    </span>
                    {nativeProbe?.nativeModuleLoaded && (
                      <span className="text-[#D4D4D8]">
                        DXGI/D3D11:{' '}
                        {desktopSysTelemetry?.gpu?.d3d11FeatureLevel ?? 'Ativo'}
                        {typeof desktopSysTelemetry?.gpu?.vramMb === 'number'
                          ? ` · ${desktopSysTelemetry.gpu.vramMb} MB VRAM`
                          : ''}
                        {nativeHwEncoders.length > 0
                          ? ` · MFT HW: ${nativeHwEncoders.join('/')}`
                          : ''}
                      </span>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* BLACK BOOST Upload Utilization Status */}
            {blackBoostTelemetry && (
              <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <span className="text-xs font-semibold text-white">
                      BLACK BOOST ({
                        blackBoostTelemetry.mode === 'economic'
                          ? 'Econômico'
                          : blackBoostTelemetry.mode === 'balanced'
                            ? 'Equilibrado'
                            : blackBoostTelemetry.mode === 'high'
                              ? 'Alto aproveitamento'
                              : 'Personalizado'
                      })
                    </span>
                    <span className="block text-[11px] text-[#71717A]">
                      {blackBoostTelemetry.statusLabel}
                    </span>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-lg text-xs font-mono-tabular font-semibold ${
                      blackBoostTelemetry.boostScale > 1.03
                        ? 'bg-[#DC2626]/20 border border-[#EF4444]/40 text-[#FCA5A5]'
                        : 'border border-white/[0.1] bg-[#140E10] text-[#E4E4E7]'
                    }`}
                  >
                    {blackBoostTelemetry.boostScale > 1.01
                      ? `+${Math.round((blackBoostTelemetry.boostScale - 1) * 100)}%`
                      : blackBoostTelemetry.boostScale < 0.99
                        ? `${Math.round((blackBoostTelemetry.boostScale - 1) * 100)}%`
                        : '100% base'}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono-tabular">
                  <div>
                    <span className="block text-[11px] font-sans text-[#71717A]">
                      Alvo efetivo
                    </span>
                    <span className="text-white font-medium">
                      {formatBitrate(blackBoostTelemetry.effectiveTargetBitrateBps)}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] font-sans text-[#71717A]">
                      Upload estimado (BWE)
                    </span>
                    <span className="text-white font-medium">
                      {blackBoostTelemetry.estimatedUploadCapacityBps !== null
                        ? formatBitrate(blackBoostTelemetry.estimatedUploadCapacityBps)
                        : 'Medindo...'}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] font-sans text-[#71717A]">
                      Margem segura
                    </span>
                    <span className="text-white font-medium">
                      {blackBoostTelemetry.safeHeadroomBps !== null
                        ? formatBitrate(blackBoostTelemetry.safeHeadroomBps)
                        : 'Preset base'}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[11px] font-sans text-[#71717A]">
                      Limitador atual
                    </span>
                    <span className="text-[#E4E4E7]">
                      {blackBoostTelemetry.cappedBy === 'visual-ceiling'
                        ? 'Teto visual útil'
                        : blackBoostTelemetry.cappedBy === 'upload-capacity'
                          ? 'Upload livre'
                          : blackBoostTelemetry.cappedBy === 'custom-cap'
                            ? 'Limite personalizado'
                            : blackBoostTelemetry.cappedBy === 'encoder-load'
                              ? 'Codificador'
                              : blackBoostTelemetry.cappedBy === 'congestion'
                                ? 'Rede / Congestion.'
                                : 'Preset padrão'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Performance Protection Status & Toggle */}
            <div className="rounded-xl border border-white/[0.08] bg-[#070506] p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <span className="text-xs font-semibold text-white">
                    Proteção de desempenho
                  </span>
                  <span className="block text-[11px] text-[#71717A]">
                    Só atua sob estresse sustentado de codificação (sem alterar captura)
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={perfProtectionState.enabled}
                  onClick={() => void handleTogglePerformanceProtection()}
                  className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    perfProtectionState.enabled
                      ? 'bg-[#DC2626] text-white hover:bg-[#EF4444]'
                      : 'border border-white/[0.12] bg-[#140E10] text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  {perfProtectionState.enabled ? 'Ativa' : 'Desligada'}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <span className="block text-[#71717A]">Degrau atual</span>
                  <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                    {perfProtectionState.scaleStep.toFixed(1).replace('.', ',')}x
                    {perfProtectionState.extraLayersDisabled
                      ? ' · extras off'
                      : ''}
                  </span>
                </div>

                <div>
                  <span className="block text-[#71717A]">
                    Resolução enviada
                  </span>
                  <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                    {liveDiag.txWidth && liveDiag.txHeight
                      ? `${liveDiag.txWidth}×${liveDiag.txHeight}`
                      : `${perfProtectionState.sentWidth}×${perfProtectionState.sentHeight}`}
                  </span>
                </div>

                <div>
                  <span className="block text-[#71717A]">
                    Motivo da última mudança
                  </span>
                  <span className="mt-0.5 block text-xs text-[#E4E4E7] leading-snug">
                    {perfProtectionState.lastReason}
                  </span>
                </div>
              </div>
            </div>

            {/* Real WebRTC Audio Diagnostics */}
            <div className="pt-4 border-t border-white/[0.08] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-[#A1A1AA]">
                  Diagnóstico de áudio (WebRTC real)
                </span>
                <span className="text-xs text-[#71717A]">
                  Origem: {formatSurfaceLabel(effectiveDisplaySurface)}
                </span>
              </div>

              {!effectiveHasAudio ? (
                <p className="text-xs text-[#71717A]">
                  Nenhuma faixa de áudio capturada nesta transmissão.
                </p>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                  <div>
                    <span className="block text-[#71717A]">
                      Codec / Bitrate enviado
                    </span>
                    <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                      {liveAudioDiag.codec ?? 'Indisponível'} ·{' '}
                      {formatBitrate(liveAudioDiag.bitrateBps)}
                    </span>
                    <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                      Teto sender:{' '}
                      {liveAudioDiag.targetBitrateBps
                        ? formatBitrate(liveAudioDiag.targetBitrateBps)
                        : 'Indisponível'}
                    </span>
                  </div>

                  <div>
                    <span className="block text-[#71717A]">
                      Amostragem / Canais
                    </span>
                    <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                      {formatSampleRateAndChannels(
                        liveAudioDiag.sampleRate,
                        liveAudioDiag.channelCount,
                        liveAudioDiag.stereoSignaled,
                      )}
                    </span>
                    <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                      Faixa:{' '}
                      {liveAudioDiag.trackState === 'live'
                        ? 'Ativa'
                        : liveAudioDiag.trackState === 'ended'
                          ? 'Encerrada'
                          : 'Indisponível'}
                    </span>
                  </div>

                  <div>
                    <span className="block text-[#71717A]">
                      Processamento (AEC / NS / AGC)
                    </span>
                    <span className="mt-0.5 block font-mono-tabular text-xs font-medium text-white">
                      {formatApmStatus(liveAudioDiag)}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-[#71717A]">
                      Modo: Música / Estéreo puro
                    </span>
                  </div>

                  <div>
                    <span className="block text-[#71717A]">
                      Saturação / Rede de áudio
                    </span>
                    <span
                      className={`mt-0.5 block font-mono-tabular text-sm font-medium ${
                        liveAudioDiag.clippingDetected === true
                          ? 'text-[#EF4444]'
                          : 'text-white'
                      }`}
                    >
                      {liveAudioDiag.clippingDetected === true
                        ? 'Clipping detectado'
                        : liveAudioDiag.audioLevel !== null
                          ? `Limpo (${Math.round(liveAudioDiag.audioLevel * 100)}%)`
                          : 'Indisponível'}
                    </span>
                    <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                      Jitter:{' '}
                      {liveAudioDiag.jitterMs !== null
                        ? `${liveAudioDiag.jitterMs} ms`
                        : 'Indisp.'}{' '}
                      · Perda:{' '}
                      {liveAudioDiag.packetLossRate !== null
                        ? `${(liveAudioDiag.packetLossRate * 100).toFixed(1).replace('.', ',')}%`
                        : 'Indisp.'}
                    </span>
                  </div>
                </div>
              )}
            </div>
              </>
            )}
          </section>
        </main>

        {shortcutConflictNotice && (
          <div className="fixed bottom-4 right-4 z-40 max-w-sm rounded-xl border border-[#EF4444]/50 bg-[#24090F] px-4 py-3 text-xs text-[#FCA5A5] shadow-lg">
            {shortcutConflictNotice}
          </div>
        )}

        {getPlatformCapabilities().supportsGlobalF10MiniPanel &&
          !window.blackStreamDesktop?.toggleAlwaysOnTopOverlay && (
          <FloatingControlPanel
            ref={floatingPanelRef}
            open={floatingPanelOpen}
            hotkeyLabel={
              shortcutMap?.floatingPanelToggle?.enabled
                ? shortcutMap.floatingPanelToggle.label
                : ''
            }
            hasAudioTrack={effectiveHasAudio}
            outgoingAudioMuted={outgoingAudioMuted}
            outgoingAudioVolume={outgoingAudioVolume}
            quality={quality}
            supportedQualities={supportedQualities}
            isUpdatingQuality={isUpdatingSettings}
            currentFps={compactFps}
            currentResolution={compactResolution}
            connectionState={connectionState}
            isReconnectingNetwork={isNetworkReconnecting}
            previewVideoTrack={captureResult?.videoTrack ?? null}
            onSwitchSource={() => void handleSwitchShareSource()}
            onExternalPiPStateChange={setIsFloatingPanelExternal}
            onClose={() => setFloatingPanelOpen(false)}
            onToggleOpen={() => setFloatingPanelOpen((prev) => !prev)}
            onToggleOutgoingMute={() =>
              void applyOutgoingAudioState(
                outgoingAudioVolume,
                !outgoingAudioMuted,
              )
            }
            onChangeOutgoingVolume={(vol) =>
              void applyOutgoingAudioState(vol, false)
            }
            onSelectQuality={(q) => void applyLiveStreamSettings(q, fps)}
            onStopBroadcast={() => void handleStopBroadcast()}
          />
        )}

        {pendingNativeVideoSettings && !confirmStopModalOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="bs-confirm-native-video-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          >
            <div className="bs-fx-panel bs-fx-border w-full max-w-sm rounded-2xl border border-[#DC2626]/45 bg-[#0B080A] p-6 space-y-4 shadow-2xl">
              <h2 id="bs-confirm-native-video-title" className="font-display text-lg font-bold text-white">
                Alterar qualidade ou FPS?
              </h2>
              <p className="text-xs text-[#A1A1AA] leading-relaxed">
                Para usar {formatStreamQualityLabel(pendingNativeVideoSettings.quality)} a {pendingNativeVideoSettings.fps} FPS,
                a transmissão atual será encerrada e os espectadores serão desconectados.
                Você voltará às configurações, sem iniciar outra transmissão automaticamente.
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setPendingNativeVideoSettings(null)}
                  className="min-h-[42px] px-4 rounded-xl border border-white/[0.12] bg-[#150E11] hover:bg-white/[0.08] text-xs font-semibold text-[#E4E4E7] cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => void confirmNativeVideoSettings()}
                  className="min-h-[42px] px-4 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white cursor-pointer"
                >
                  Confirmar alteração
                </button>
              </div>
            </div>
          </div>
        )}

        {confirmStopModalOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="bs-confirm-stop-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          >
            <div className="bs-fx-panel bs-fx-border w-full max-w-sm rounded-2xl border border-[#DC2626]/45 bg-[#0B080A] p-6 space-y-4 shadow-2xl">
              <div className="space-y-1.5">
                <h2
                  id="bs-confirm-stop-title"
                  className="font-display text-lg font-bold text-white"
                >
                  Encerrar transmissão?
                </h2>
                <p className="text-xs text-[#A1A1AA] leading-relaxed">
                  Todos os espectadores conectados serão desconectados da sala atual ao confirmar o encerramento.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setConfirmStopModalOpen(false)}
                  className="min-h-[42px] px-4 rounded-xl border border-white/[0.12] bg-[#150E11] hover:bg-white/[0.08] text-xs font-semibold text-[#E4E4E7] cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmStopModalOpen(false);
                    void handleStopBroadcast();
                  }}
                  className="min-h-[42px] px-4 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white cursor-pointer"
                >
                  Confirmar encerramento
                </button>
              </div>
            </div>
          </div>
        )}

        <DesktopSourcePickerModal
          open={desktopPickerPurpose === 'switch'}
          initialKind={preferredSurface === 'monitor' ? 'screen' : 'window'}
          onClose={() => setDesktopPickerPurpose(null)}
          onConfirmSource={(payload) => void handleDesktopPickerConfirm(payload)}
        />
      </div>
    );
  }

  if (phase === 'connecting') {
    return (
      <div
        className={`${
          compactMode ? 'min-h-0 h-full' : 'min-h-screen'
        } bg-[#060608] text-[#F7F7F8] flex flex-col`}
      >
        <main className="flex-1 flex items-center justify-center px-4 py-12">
          <div className="w-full max-w-md rounded-2xl border border-[#DC2626]/30 bs-panel-surface p-8 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-[#260B11] border border-[#DC2626]/40 flex items-center justify-center mx-auto">
              <Radio className="w-5 h-5 text-[#EF4444] animate-pulse" />
            </div>
            <div className="space-y-1.5">
              <h1 className="font-display text-xl font-semibold text-white">
                {activeStreamMode === 'guest-private'
                  ? 'Preparando sala privada...'
                  : 'Iniciando transmissão...'}
              </h1>
              <p className="text-xs text-[#A1A1AA]">
                {activeStreamMode === 'guest-private'
                  ? `Conectando à sala e confirmando transmissão (${getHardwareModeLabel(hwMode)}). O código de convite será exibido assim que a sala estiver ativa.`
                  : `Conectando à sala, ajustando codificador (${getHardwareModeLabel(hwMode)}) e preparando envio.`}
              </p>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // Central de Início de Transmissão (Painel ampliado e centralizado, sem prévia e sem seção de fontes)
  const previewOutgoingPercent = Math.round(
    (outgoingAudioMuted ? 0 : outgoingAudioVolume) * 100,
  );
  const setupBitrateSummary =
    manualBitrateMbps !== null
      ? `${manualBitrateMbps} Mbps`
      : `Auto (${formatBitrate(displayAutoBitrateBps)})`;

  return (
    <div
      className={`${
        compactMode ? 'min-h-0 h-full' : 'min-h-screen'
      } bg-[#060608] text-[#F7F7F8] flex flex-col`}
    >
      <header className="border-b border-white/[0.08] bg-[#080607]/90">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={onBackHome}
            className="min-h-[40px] px-3 -ml-2 rounded-lg text-sm text-[#A1A1AA] hover:text-white inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            Voltar
          </button>

          <span className="text-xs font-semibold uppercase tracking-widest text-[#FCA5A5] truncate">
            Central de Início de Transmissão
          </span>
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 flex flex-col justify-center space-y-6">
        {/* Main Expanded & Centered Broadcast Configuration Panel */}
        <section
          aria-label="Configurações da transmissão"
          className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bs-panel-surface p-5 sm:p-7 lg:p-9 space-y-7"
        >
          {/* Panel Header */}
          <div className="space-y-1.5 pb-5 border-b border-white/[0.08]">
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight text-balance">
              Configurar transmissão
            </h1>
            <p className="text-sm text-[#A1A1AA] leading-relaxed">
              {desktopPerfSupported
                ? 'Ajuste nome, privacidade, qualidade, FPS, bitrate e áudio. Ao iniciar, o seletor de captura do aplicativo Desktop abrirá para escolher a tela inteira ou janela.'
                : 'Ajuste nome, privacidade, qualidade, FPS, bitrate e áudio. Ao iniciar, o seletor nativo do navegador abrirá para escolher a guia, janela ou tela inteira.'}
            </p>
          </div>

          {/* Row 1: Title & Automatic Privacy Mode */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 lg:gap-8 items-start">
            {/* Title */}
            <div className="min-w-0 space-y-2">
              <label
                htmlFor="stream-title"
                className="block text-sm font-medium text-[#E4E4E7]"
              >
                Nome da transmissão{' '}
                <span className="text-[#71717A] font-normal">(opcional)</span>
              </label>
              <input
                id="stream-title"
                type="text"
                maxLength={80}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Transmissão ao vivo"
                className="w-full min-h-[46px] px-4 py-2.5 rounded-xl border border-white/[0.1] bg-[#070506] text-white placeholder-[#52525B] text-sm focus:outline-none focus:border-[#DC2626] transition-colors"
              />
              <p className="text-xs text-[#71717A] leading-relaxed">
                Deixe em branco para usar o título padrão da transmissão.
              </p>
            </div>

            {/* Broadcast Modality Selector (Authenticated: Friends vs Private by Code; Visitor: Private by Code) */}
            <div className="min-w-0">
              <span className="block text-sm font-medium text-[#E4E4E7] mb-2">
                {isAuthenticated
                  ? 'Modalidade da transmissão'
                  : authLoading
                    ? 'Verificando sessão da conta'
                    : 'Live privada por código (Visitante)'}
              </span>
              {isAuthenticated ? (
                <div className="space-y-3">
                  <div
                    role="radiogroup"
                    aria-label="Modalidade da transmissão"
                    className="grid grid-cols-1 sm:grid-cols-2 gap-2.5"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={selectedBroadcastMode === 'friends'}
                      onClick={() => handleSelectBroadcastMode('friends')}
                      className={`text-left rounded-xl border px-3.5 py-3 transition-all cursor-pointer flex items-start gap-2.5 ${
                        selectedBroadcastMode === 'friends'
                          ? 'border-[#DC2626] bg-[#24090F] text-white'
                          : 'border-white/[0.08] bg-[#070506] text-[#A1A1AA] hover:border-white/[0.2] hover:text-white'
                      }`}
                    >
                      <div
                        className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 mt-0.5 ${
                          selectedBroadcastMode === 'friends'
                            ? 'bg-[#DC2626]/20 border-[#DC2626]/50 text-[#EF4444]'
                            : 'bg-white/[0.04] border-white/[0.08] text-[#A1A1AA]'
                        }`}
                      >
                        <Users className="w-3.5 h-3.5" />
                      </div>
                      <div className="min-w-0 space-y-0.5">
                        <span className="block text-xs font-semibold text-white">
                          Live para amigos
                        </span>
                        <span className="block text-[11px] leading-snug text-[#A1A1AA]">
                          Visível na lista dos seus amigos aceitos, sem código.
                        </span>
                      </div>
                    </button>

                    <button
                      type="button"
                      role="radio"
                      aria-checked={selectedBroadcastMode === 'guest-private'}
                      onClick={() => handleSelectBroadcastMode('guest-private')}
                      className={`text-left rounded-xl border px-3.5 py-3 transition-all cursor-pointer flex items-start gap-2.5 ${
                        selectedBroadcastMode === 'guest-private'
                          ? 'border-[#DC2626] bg-[#24090F] text-white'
                          : 'border-white/[0.08] bg-[#070506] text-[#A1A1AA] hover:border-white/[0.2] hover:text-white'
                      }`}
                    >
                      <div
                        className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 mt-0.5 ${
                          selectedBroadcastMode === 'guest-private'
                            ? 'bg-[#DC2626]/20 border-[#DC2626]/50 text-[#EF4444]'
                            : 'bg-white/[0.04] border-white/[0.08] text-[#A1A1AA]'
                        }`}
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                      </div>
                      <div className="min-w-0 space-y-0.5">
                        <span className="block text-xs font-semibold text-white">
                          Live privada por código
                        </span>
                        <span className="block text-[11px] leading-snug text-[#A1A1AA]">
                          Código e link únicos para convidar até quem não tem conta.
                        </span>
                      </div>
                    </button>
                  </div>

                  {selectedBroadcastMode === 'guest-private' ? (
                    <div className="space-y-2.5">
                      <div className="rounded-xl border border-[#DC2626]/30 bg-[#17090C] px-3.5 py-2.5 flex items-start gap-2">
                        <Lock className="w-3.5 h-3.5 text-[#EF4444] shrink-0 mt-0.5" />
                        <p className="text-[11px] text-[#FCA5A5]/90 leading-relaxed">
                          Oculta da lista pública e da lista de amigos. Apenas quem receber o código poderá assistir — convidados não acessam seu perfil, amigos ou outras transmissões.
                        </p>
                      </div>
                      <div>
                        <span className="block text-xs font-medium text-[#A1A1AA] mb-1.5">
                          Validade do convite privado
                        </span>
                        <div className="grid grid-cols-4 gap-1.5 p-1 rounded-xl bg-[#070506] border border-white/[0.08]">
                          {(
                            [
                              { value: 30, label: '30 min' },
                              { value: 60, label: '1 hora' },
                              { value: 180, label: '3 horas' },
                              { value: null, label: 'Ao vivo' },
                            ] as const
                          ).map((opt) => {
                            const selected = inviteExpiresInMinutes === opt.value;
                            return (
                              <button
                                key={opt.label}
                                type="button"
                                onClick={() => setInviteExpiresInMinutes(opt.value)}
                                className={`min-h-[36px] rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                                  selected
                                    ? 'bg-[#DC2626] text-white'
                                    : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.04]'
                                }`}
                              >
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className="text-xs text-[#71717A] leading-relaxed">
                      Exclusiva para seus amigos com amizade aceita. Aparece automaticamente na lista ao vivo deles e nenhum código de convite é gerado.
                    </p>
                  )}
                </div>
              ) : authLoading ? (
                <div className="rounded-xl border border-white/[0.08] bg-[#070506] px-4 py-3.5 flex items-start gap-3">
                  <div className="w-8 h-8 rounded-lg bg-white/[0.05] border border-white/[0.08] flex items-center justify-center shrink-0 mt-0.5">
                    <Users className="w-4 h-4 text-[#A1A1AA]" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <p className="text-xs font-semibold text-white">
                      Sincronizando sua sessão autenticada...
                    </p>
                    <p className="text-xs text-[#71717A] leading-relaxed">
                      Aguarde um instante enquanto confirmamos sua conta para liberar as opções de transmissão.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="rounded-xl border border-[#DC2626]/35 bg-[#24090F] px-4 py-3.5 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <Lock className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
                        <div className="min-w-0 space-y-1">
                          <p className="text-xs font-semibold text-white">
                            Live privada sem necessidade de conta
                          </p>
                          <p className="text-xs text-[#FCA5A5]/90 leading-relaxed">
                            Um código único e um link privado serão gerados automaticamente ao iniciar. Apenas quem receber seu convite poderá assistir.
                          </p>
                        </div>
                      </div>
                      {onOpenAccount && (
                        <button
                          type="button"
                          onClick={onOpenAccount}
                          className="px-2.5 py-1.5 rounded-lg border border-white/[0.14] bg-[#140E10] hover:bg-white/[0.08] text-white text-[11px] font-semibold cursor-pointer shrink-0 whitespace-nowrap"
                        >
                          Entrar na conta
                        </button>
                      )}
                    </div>
                  </div>

                  <div>
                    <span className="block text-xs font-medium text-[#A1A1AA] mb-1.5">
                      Validade do convite privado
                    </span>
                    <div className="grid grid-cols-4 gap-1.5 p-1 rounded-xl bg-[#070506] border border-white/[0.08]">
                      {(
                        [
                          { value: 30, label: '30 min' },
                          { value: 60, label: '1 hora' },
                          { value: 180, label: '3 horas' },
                          { value: null, label: 'Ao vivo' },
                        ] as const
                      ).map((opt) => {
                        const selected = inviteExpiresInMinutes === opt.value;
                        return (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() => setInviteExpiresInMinutes(opt.value)}
                            className={`min-h-[38px] rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                              selected
                                ? 'bg-[#DC2626] text-white'
                                : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.04]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="border-t border-white/[0.08]" />

          {/* Row 2: Video Quality / Resolution & FPS */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 lg:gap-8 items-start">
            {/* Quality / Resolution selector */}
            <div className="min-w-0">
              <span className="block text-sm font-medium text-[#E4E4E7] mb-2.5">
                Qualidade e resolução
              </span>
              <div className="grid grid-cols-4 gap-2 p-1.5 rounded-xl bg-[#070506] border border-white/[0.08]">
                {QUALITIES.map((q) => {
                  const selected = quality === q;
                  return (
                    <button
                      key={q}
                      type="button"
                      onClick={() => {
                        setQuality(q);
                        if (desktopPerfSupported) {
                          setDesktopPerfProfile((prev) =>
                            saveDesktopPerformanceProfile({
                              ...prev,
                              mode: 'manual',
                              quality: q,
                            }),
                          );
                        }
                      }}
                      className={`min-h-[44px] rounded-lg text-xs sm:text-sm font-semibold font-mono-tabular transition-all cursor-pointer whitespace-nowrap ${
                        selected
                          ? 'bg-[#DC2626] text-white'
                          : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.04]'
                      }`}
                    >
                      {formatStreamQualityLabel(q)}
                    </button>
                  );
                })}
              </div>
              {quality === '1440p' && (
                <p className="mt-2 text-xs text-[#A1A1AA] leading-relaxed">
                  {activeCaps?.encode1440pSupported === false
                    ? `Aviso: ${isElectronDesktopEnvironment() ? 'este dispositivo' : 'este navegador'} reportou limitação na codificação 2K por hardware; se necessário, a proteção automática ajustará para manter FPS estável.`
                    : 'Modo 2K (2560×1440): aproveita monitores QHD/4K e maior upload disponível, com fallback automático para espectadores em 1080p.'}
                </p>
              )}
            </div>

            {/* FPS selector */}
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 mb-2.5">
                <span className="text-sm font-medium text-[#E4E4E7]">
                  FPS
                </span>
                <InfoTipPopover
                  title="O que é FPS (Quadros por Segundo)?"
                  ariaLabel="Saiba o que significa FPS"
                  body={[
                    'FPS indica quantas imagens por segundo são enviadas na transmissão. Quanto maior o valor, mais suave e fluido fica o movimento do jogo.',
                    '• 30 FPS: leve e econômico, ideal para telas estáticas ou internet mais limitada.',
                    '• 60 FPS: padrão recomendado para jogos — excelente fluidez com bom equilíbrio de desempenho.',
                    '• 90 FPS: movimento mais fluido para monitores de alta taxa de atualização, exigindo PC e upload mais fortes.',
                  ]}
                />
              </div>
              <div className="grid grid-cols-3 gap-2 p-1.5 rounded-xl bg-[#070506] border border-white/[0.08]">
                {FPS_OPTIONS.map((f) => {
                  const selected = fps === f;
                  return (
                    <button
                      key={f}
                      type="button"
                      onClick={() => {
                        setFps(f);
                        if (desktopPerfSupported) {
                          setDesktopPerfProfile((prev) =>
                            saveDesktopPerformanceProfile({
                              ...prev,
                              mode: 'manual',
                              fps: f,
                            }),
                          );
                        }
                      }}
                      className={`min-h-[44px] rounded-lg text-xs sm:text-sm font-semibold font-mono-tabular transition-all cursor-pointer whitespace-nowrap ${
                        selected
                          ? 'bg-[#DC2626] text-white'
                          : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.04]'
                      }`}
                    >
                      {f}
                    </button>
                  );
                })}
              </div>
              {fps >= 90 && (
                <p className="mt-2 text-xs text-[#71717A] leading-relaxed">
                  {isElectronDesktopEnvironment()
                    ? '90 FPS depende da taxa do monitor, da GPU e da API de captura do sistema.'
                    : '90 FPS no navegador depende da taxa real do monitor, da captura getDisplayMedia e do codificador — se o navegador limitar a 60 FPS, a telemetria mostrará a taxa real entregue.'}
                </p>
              )}
            </div>
          </div>

          {/* Row 3: Bitrate & Audio + Hardware Acceleration */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 lg:gap-8 items-start">
            {/* Bitrate slider */}
            <div className="min-w-0">
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <div className="flex items-center gap-1.5">
                  <label
                    htmlFor="setup-bitrate-slider"
                    className="text-sm font-medium text-[#E4E4E7]"
                  >
                    Bitrate da transmissão
                  </label>
                  <InfoTipPopover
                    title="O que é Bitrate da transmissão?"
                    ariaLabel="Saiba o que significa Bitrate da transmissão"
                    align="center"
                    body={[
                      'Bitrate é a quantidade de dados de vídeo enviados por segundo (em Mbps). Quanto maior o bitrate, mais nítida fica a imagem em cenas rápidas — mas também exige mais da sua velocidade de upload.',
                      'Se o valor ficar alto demais para a sua internet, a live pode travar ou perder quadros. Se ficar muito baixo, a imagem pode ficar borrada.',
                      'Dica: na dúvida, deixe em Automático para o BLACK STREAM ajustar automaticamente, ou use no máximo 70% do seu upload.',
                    ]}
                  />
                </div>
                <button
                  type="button"
                  aria-pressed={manualBitrateMbps === null}
                  onClick={() => void applyLiveBitrateSetting(null)}
                  className={`min-h-[28px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    manualBitrateMbps === null
                      ? 'bg-[#DC2626] text-white'
                      : 'border border-white/[0.12] bg-[#070506] text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  Automático
                </button>
              </div>

              {desktopPerfSupported && manualBitrateMbps === null && (
                <p className="mb-2 text-xs text-zinc-400">
                  O motor nativo começa com {formatBitrate(displayAutoBitrateBps)} e ajusta a taxa conforme a conexão.
                </p>
              )}
              <BitrateOptions desktop={desktopPerfSupported} manual={manualBitrateMbps}>
              <div className="rounded-xl bg-[#070506] border border-white/[0.08] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-[#A1A1AA]">
                    {manualBitrateMbps === null ? 'Modo padrão' : 'Limite manual'}
                  </span>
                  <span className="text-xs font-semibold font-mono-tabular text-white">
                    {manualBitrateMbps !== null
                      ? `${manualBitrateMbps} Mbps`
                      : `Automático (${formatBitrate(displayAutoBitrateBps)})`}
                  </span>
                </div>

                <input
                  id="setup-bitrate-slider"
                  type="range"
                  min={MIN_MANUAL_BITRATE_MBPS}
                  max={effectiveMaxManualBitrateMbps}
                  step={1}
                  value={
                    manualBitrateMbps ??
                    Math.min(
                      effectiveMaxManualBitrateMbps,
                      Math.max(
                        MIN_MANUAL_BITRATE_MBPS,
                        Math.round(
                          displayAutoBitrateBps / 1_000_000,
                        ),
                      ),
                    )
                  }
                  onChange={(e) =>
                    void applyLiveBitrateSetting(Number(e.target.value))
                  }
                  className="w-full accent-[#DC2626] cursor-pointer"
                />

                <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[#71717A]">
                  <span>{MIN_MANUAL_BITRATE_MBPS} Mbps</span>
                  <span>{effectiveMaxManualBitrateMbps} Mbps</span>
                </div>
              </div>

              <p className="mt-2 text-xs text-[#71717A]">
                {desktopPerfSupported ? 'O ajuste manual desativa a adaptação do motor nativo.' : 'Use no máximo 70% do seu upload. Teste em speedtest.net.'}
              </p>
              </BitrateOptions>
            </div>

            {/* Outgoing Audio Control + Hardware Acceleration */}
            <div className="min-w-0 space-y-4">
              <div>
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <span className="text-sm font-medium text-[#E4E4E7]">
                    Volume do áudio transmitido
                  </span>
                  <span className="text-xs font-mono-tabular font-semibold text-white">
                    {previewOutgoingPercent}%
                  </span>
                </div>
                <div className="rounded-xl bg-[#070506] border border-white/[0.08] p-3.5 flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      void applyOutgoingAudioState(
                        outgoingAudioVolume,
                        !outgoingAudioMuted,
                      )
                    }
                    className={`min-h-[38px] px-3 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap ${
                      outgoingAudioMuted
                        ? 'border-[#EF4444]/60 bg-[#3B0D14] text-[#FCA5A5]'
                        : 'border-white/[0.1] bg-[#140E10] text-white hover:bg-white/[0.08]'
                    }`}
                  >
                    {outgoingAudioMuted ? (
                      <>
                        <VolumeX className="w-3.5 h-3.5 text-[#EF4444]" />
                        Mudo
                      </>
                    ) : (
                      <>
                        <Volume2 className="w-3.5 h-3.5 text-[#EF4444]" />
                        Ativo
                      </>
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={outgoingAudioMuted ? 0 : outgoingAudioVolume}
                    onChange={(e) =>
                      void applyOutgoingAudioState(Number(e.target.value), false)
                    }
                    aria-label="Volume inicial do áudio transmitido"
                    className="w-full accent-[#DC2626] cursor-pointer"
                  />
                </div>
              </div>

              {/* Desktop already exposes the hardware controls in the performance panel. */}
              {!desktopPerfSupported && (
              <div className="rounded-xl border border-white/[0.08] bg-[#070506] px-4 py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="block text-[11px] text-[#71717A]">
                    Aceleração de hardware
                  </span>
                  <span className="block text-xs font-medium text-[#E4E4E7] truncate">
                    {getHardwareModeLabel(hwMode)}
                    {activeCaps?.gpu.vendor
                      ? ` · GPU ${activeCaps.gpu.vendor}`
                      : ''}
                  </span>
                </div>
                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="min-h-[38px] px-3.5 rounded-lg border border-white/[0.1] bg-[#140E10] hover:bg-white/[0.08] text-xs font-medium text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    Configurar
                  </button>
                )}
              </div>
              )}
            </div>
          </div>

          {desktopPerfSupported && (
            <DesktopPerformancePanel
              hwCapabilities={activeCaps}
              hwMode={hwMode}
              profile={desktopPerfProfile}
              sysTelemetry={desktopSysTelemetry}
              compact
              onChangeHardwareMode={onChangeHardwareMode}
              onChangeProfile={(next) => {
                setDesktopPerfProfile(next);
                setQuality(next.quality);
                setFps(next.fps);
                const nextManual =
                  next.bitrateMode === 'manual' ? next.manualBitrateMbps : null;
                setManualBitrateMbps(nextManual);
                manualBitrateMbpsRef.current = nextManual;
              }}
            />
          )}

          {captureSupport.inIframe && !captureSupport.policyAllowed && (
            <div className="rounded-xl border border-[#DC2626]/40 bg-[#260B11] p-4 text-xs sm:text-sm text-[#F7F7F8] space-y-3">
              <p className="leading-relaxed">
                O Chrome bloqueia o compartilhamento de tela dentro do preview incorporado. Abra o BLACK STREAM em uma nova guia do Chrome.
              </p>
              <a
                href={
                  typeof window !== 'undefined'
                    ? window.location.href
                    : '/?broadcast=1'
                }
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[40px] px-4 py-2 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold text-xs sm:text-sm inline-flex items-center gap-2 transition-colors"
              >
                <ExternalLink className="w-4 h-4" />
                Abrir em nova guia do Chrome
              </a>
            </div>
          )}

          {errorMessage && (
            <div className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-4 text-sm text-[#FCA5A5] space-y-2.5">
              <p>{errorMessage}</p>
              {needsNewTab && (
                <a
                  href={
                    typeof window !== 'undefined'
                      ? window.location.href
                      : '/?broadcast=1'
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[38px] px-3.5 py-2 rounded-lg bg-white text-[#060608] hover:bg-[#DC2626] hover:text-white font-semibold text-xs inline-flex items-center gap-2 transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Abrir em nova guia do Chrome
                </a>
              )}
              {errorDetail && (
                <p className="text-xs font-mono-tabular text-[#F87171]/80 break-all">
                  {errorDetail}
                </p>
              )}
            </div>
          )}

          {/* Action Footer: Configuration Summary + Primary Start CTA */}
          <div className="pt-5 border-t border-white/[0.08] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-mono-tabular text-[#A1A1AA]">
              <span className="text-[#FCA5A5] font-semibold">
                {!isAuthenticated || selectedBroadcastMode === 'guest-private'
                  ? 'Privada por código'
                  : 'Live para amigos'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="text-[#E4E4E7] font-semibold">
                {formatStreamQualityLabel(quality)}
              </span>
              <span aria-hidden="true">·</span>
              <span>{fps} FPS</span>
              <span aria-hidden="true">·</span>
              <span>{setupBitrateSummary}</span>
              <span aria-hidden="true">·</span>
              <span>
                {outgoingAudioMuted
                  ? 'Áudio mudo'
                  : `Áudio ${previewOutgoingPercent}%`}
              </span>
            </div>

            <button
              type="button"
              onClick={() => void handleStartBroadcast()}
              disabled={
                captureTestPhase === 'running' ||
                (!isAuthenticated && authLoading)
              }
              className="bs-fx-btn w-full sm:w-auto sm:min-w-[280px] min-h-[52px] px-8 py-3.5 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] active:scale-[0.99] text-white font-semibold text-base tracking-wide inline-flex items-center justify-center gap-2.5 bs-red-glow transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
            >
              <Radio className="w-4 h-4" />
              {!isAuthenticated && authLoading
                ? 'VERIFICANDO SESSÃO...'
                : 'INICIAR TRANSMISSÃO'}
            </button>
          </div>
        </section>

        {/* Capture Test Section (preserved verbatim functionality) */}
        <div className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bs-panel-surface p-5 sm:p-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <span className="block text-sm font-semibold text-white">
                Teste de captura isolado
              </span>
              <span className="block text-xs text-[#71717A] mt-0.5">
                Mede FPS real de captura do navegador sem publicar no servidor.
              </span>
            </div>
            <button
              type="button"
              onClick={handleRunCaptureTest}
              disabled={captureTestPhase === 'running'}
              className="min-h-[40px] px-4 py-2 rounded-xl border border-white/[0.12] bg-[#140E10] hover:bg-white/[0.08] text-white font-medium text-xs sm:text-sm inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <Activity className="w-4 h-4 text-[#EF4444]" />
              {captureTestPhase === 'running'
                ? 'Testando captura...'
                : 'Teste de captura'}
            </button>
          </div>

          {(captureTestPhase !== 'idle' ||
            captureTestResults.length > 0) && (
            <section
              aria-label="Resultado do teste de captura isolado"
              className="rounded-xl border border-white/[0.08] bg-[#070506] p-3.5 space-y-3 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#E4E4E7]">
                  Resultado (sem LiveKit / sem encoder)
                </span>
                {captureTestPhase === 'running' && (
                  <button
                    type="button"
                    onClick={handleCancelCaptureTest}
                    className="px-2.5 py-1 rounded-lg border border-white/[0.12] bg-[#140E10] hover:bg-white/[0.08] text-[11px] font-medium text-white cursor-pointer"
                  >
                    Cancelar
                  </button>
                )}
              </div>

              {captureTestPhase === 'running' && (
                <div className="rounded-lg border border-white/[0.06] bg-[#10090B] p-3 space-y-1.5">
                  {captureTestProgress ? (
                    <>
                      <div className="flex items-center justify-between gap-2 text-[#E4E4E7]">
                        <span className="font-medium">
                          {captureTestProgress.label}
                        </span>
                        <span className="font-mono-tabular text-[#EF4444]">
                          {Math.min(
                            15,
                            Math.round(
                              captureTestProgress.elapsedMs / 1000,
                            ),
                          )}
                          s /{' '}
                          {Math.round(
                            captureTestProgress.durationMs / 1000,
                          )}
                          s
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[#A1A1AA] font-mono-tabular">
                        <span>
                          FPS atual:{' '}
                          {captureTestProgress.currentFps !== null
                            ? captureTestProgress.currentFps
                                .toFixed(1)
                                .replace('.', ',')
                            : 'Medindo...'}
                        </span>
                        <span>
                          Resolução:{' '}
                          {captureTestProgress.deliveredWidth &&
                          captureTestProgress.deliveredHeight
                            ? `${captureTestProgress.deliveredWidth}×${captureTestProgress.deliveredHeight}`
                            : 'Indisp.'}
                        </span>
                        <span>
                          displaySurface:{' '}
                          {captureTestProgress.displaySurface}
                        </span>
                      </div>
                    </>
                  ) : (
                    <p className="text-[#A1A1AA]">
                      Aguardando seleção de tela no navegador...
                    </p>
                  )}
                </div>
              )}

              {captureTestPhase === 'awaiting-variant-2' && (
                <div className="rounded-lg border border-[#DC2626]/40 bg-[#260B11] p-3 space-y-2.5 text-[#F7F7F8]">
                  <p className="leading-relaxed">
                    Variante 1 concluída. Clique abaixo para abrir o seletor do navegador para a Variante 2 (apenas{' '}
                    <span className="font-mono-tabular">
                      frameRate {'{ ideal: 60 }'}
                    </span>
                    , sem width/height).
                  </p>
                  <button
                    type="button"
                    onClick={handleRunVariant2Only}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold text-xs inline-flex items-center gap-2 transition-colors cursor-pointer"
                  >
                    <Activity className="w-3.5 h-3.5" />
                    Executar Variante 2 (apenas frameRate 60)
                  </button>
                </div>
              )}

              {captureTestError && (
                <div className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-[#FCA5A5]">
                  {captureTestError}
                </div>
              )}

              {captureTestResults.length > 0 && (
                <div className="space-y-2.5">
                  {captureTestResults.map((res) => (
                    <div
                      key={res.variantId}
                      className="rounded-lg border border-white/[0.06] bg-[#10090B] p-3 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-white">
                          {res.label}
                        </span>
                        <span className="text-[11px] font-mono-tabular text-[#71717A]">
                          {res.constraintsSummary}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 font-mono-tabular">
                        <div>
                          <span className="block text-[11px] text-[#71717A]">
                            FPS médio
                          </span>
                          <span className="text-sm font-semibold text-[#EF4444]">
                            {res.avgFps.toFixed(1).replace('.', ',')} FPS
                          </span>
                        </div>
                        <div>
                          <span className="block text-[11px] text-[#71717A]">
                            FPS mínimo
                          </span>
                          <span className="text-sm font-semibold text-white">
                            {res.minFps.toFixed(1).replace('.', ',')} FPS
                          </span>
                        </div>
                        <div>
                          <span className="block text-[11px] text-[#71717A]">
                            FPS máximo
                          </span>
                          <span className="text-sm font-semibold text-white">
                            {res.maxFps.toFixed(1).replace('.', ',')} FPS
                          </span>
                        </div>
                        <div>
                          <span className="block text-[11px] text-[#71717A]">
                            Resolução entregue
                          </span>
                          <span className="text-white font-medium">
                            {res.deliveredWidth && res.deliveredHeight
                              ? `${res.deliveredWidth}×${res.deliveredHeight}`
                              : 'Indisponível'}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[11px] text-[#71717A]">
                            displaySurface
                          </span>
                          <span className="text-white font-medium">
                            {res.displaySurface}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[11px] text-[#71717A]">
                            Frames / Duração
                          </span>
                          <span className="text-[#D4D4D8]">
                            {res.frameCount} ·{' '}
                            {(res.durationMs / 1000)
                              .toFixed(1)
                              .replace('.', ',')}
                            s{res.endedEarly ? ' (encerrado)' : ''}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      </main>

      <DesktopSourcePickerModal
        open={desktopPickerPurpose === 'start'}
        initialKind={preferredSurface === 'monitor' ? 'screen' : 'window'}
        onClose={() => setDesktopPickerPurpose(null)}
        onConfirmSource={(payload) => void handleDesktopPickerConfirm(payload)}
      />
    </div>
  );
}
