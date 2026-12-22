import { DesktopDecodeGuard } from '../lib/desktopVideoRecovery';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ConnectionQuality,
  ConnectionState,
  DefaultReconnectPolicy,
  DisconnectReason,
  Room,
  RoomEvent,
  Track,
  VideoQuality,
  type RemoteAudioTrack,
  type RemoteTrack,
  type RemoteTrackPublication,
} from 'livekit-client';
import {
  AlertCircle,
  ArrowLeft,
  CornerUpLeft,
  Eye,
  EyeOff,
  KeyRound,
  Maximize2,
  Minimize2,
  Monitor,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  RotateCcw,
  Volume2,
  VolumeX,
  Wifi,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { MiniBlackDocumentPip } from '../components/MiniBlackDocumentPip';
import { MiniPlayerOverlay } from '../components/MiniPlayerOverlay';
import {
  copyStylesIntoPiPWindow,
  getDocumentPiPApi,
  type DocumentPiPWindowLike,
} from '../lib/browserCapabilities';
import {
  isMediaStreamTrackAttachedToElement,
  StableVideoStage,
} from '../components/StableVideoStage';
import { isEditableKeyboardTarget } from '../lib/overlayHotkey';
import { getPlatformCapabilities } from '../lib/platform';
import {
  matchesShortcutBinding,
  type ShortcutActionId,
  type ShortcutMap,
} from '../lib/shortcuts';
import {
  createUnthrottledMiniTelaTicker,
  encodeCanvasToBinaryAsync,
  encodeCanvasToDataUrlAsync,
  MiniBlackFrameScheduler,
  type MiniBlackSchedulerStats,
  type MiniBlackViewportHint,
} from '../lib/miniBlackFrameScheduler';
import {
  computeMiniBlackFrameProfile,
  type MiniBlackPlaybackSnapshot,
  type MiniBlackWindowMode,
} from '../lib/miniBlackState';
import { identifyPipelineBottleneck } from '../lib/desktopSmartQualityEngine';
import {
  computeDesktopEndToEndVideoMetrics,
  computeDesktopReceiverTargetBufferMs,
  evaluatePipelineTrafficLight,
  PipelineHealthStabilizer,
  resolveWebRtcMediaPipelineStage,
} from '../lib/desktopVideoPipeline';
import {
  buildViewerPlaybackOptimizationPlan,
  tuneReceiverAndVideoForLowLatency60Fps,
} from '../lib/webStreamOptimization';
import {
  AdvancedViewerAdaptiveController,
  applyReceiverHardwareCodecPreference,
  applySyncPlayoutDelay,
  computeWatchdogCooldownMs,
  detectViewerDecodeCapabilities,
  diagnoseViewerPlaybackLimitation,
  diffPublicationPreferences,
  evaluateViewerActiveDeliveryState,
  evaluateViewerBlackScreenState,
  evaluateViewerQualityAvailability,
  getPublicationCapabilitiesSignature,
  inferActiveLayerLabel,
  inspectPublicationCapabilities,
  isVideoTrackInPictureInPicture,
  resolveLayerForQualityChoice,
  resolveViewportQualityCap,
  type FpsCapValue,
  type PublicationLayerCapabilities,
  type PublicationPreferenceSnapshot,
  type ViewerDecodeCapabilitiesReport,
  type ViewerInternalTelemetry,
} from '../lib/viewerOptimization';
import {
  collectViewerAudioTelemetry,
  isDesktopWindowsAudioEnhancedRuntime,
  type ViewerAudioPrevSnapshot,
  type ViewerAudioTelemetry,
} from '../lib/audioOptimization';
import { syncSupabaseBackendSession } from '../lib/authClient';
import {
  JoinStreamError,
  joinStreamSession,
  leaveStreamSession,
  refreshStreamIceCredentials,
  subscribeStreamEvents,
} from '../lib/streamClient';
import { createBackgroundSafeInterval } from '../lib/streamStabilityTracker';
import {
  recordRouteTransition,
  recordStreamLifecycleEvent,
  resolveStreamLifecycleEvents,
  updateViewerDiagnostics,
} from '../lib/diagnosticsRegistry';
import {
  BlackNetworkEngine,
  BlackViewerLayerRecoveryController,
  buildBlackHardwareProfileFromReport,
  buildViewerUniversalSnapshot,
  diagnoseUniversalViewerDelivery,
} from '../lib/blackEngine';
import {
  createP2PRemoteTrackAdapter,
  P2PRoomSession,
  type P2PSessionTelemetry,
} from '../lib/p2pStreamEngine';
import {
  computeP2pReconnectBackoffMs,
  VideoContinuityGuard,
  type InterruptionCause,
} from '../lib/streamContinuity';
import {
  PresentedFrameTimingTracker,
  type PresentedFrameTimingSnapshot,
} from '../lib/webStreamOptimization';
import {
  QUALITY_PRESETS,
  type JoinStreamResponse,
  type OriginAudioTelemetry,
  type PublicStream,
  type StreamMode,
  type StreamServerEvent,
  type StreamTransport,
  type VideoRecoveryEvent,
} from '../shared/types';

interface WatchViewProps {
  roomName: string;
  initialJoinResponse?: JoinStreamResponse;
  streamMode?: StreamMode;
  authLoading?: boolean;
  authUserId?: string | null;
  defaultMuted?: boolean;
  shortcutMap?: ShortcutMap;
  onRegisterShortcutHandlers?: (
    handlers: Partial<Record<ShortcutActionId, () => void>>,
  ) => void;
  compactMode?: boolean;
  isSimultaneousBroadcastActive?: boolean;
  onStreamMetadataChange?: (info: {
    roomName: string;
    title: string | null;
    hostName: string | null;
    streamMode: StreamMode;
  }) => void;
  onOpenAccount?: () => void;
  onBackHome: () => void;
  externalMiniBlackActive?: boolean;
  externalMiniBlackWindowMode?: MiniBlackWindowMode;
  externalMiniBlackViewport?: MiniBlackViewportHint | null;
  onRequestToggleDesktopMiniBlack?: () => void;
  onRequestReturnFromDesktopMiniBlack?: () => void;
  onMiniBlackPlaybackStateChange?: (snapshot: MiniBlackPlaybackSnapshot) => void;
}

type ViewerQualityChoice = 'auto' | '480p' | '720p' | '1080p' | '1440p' | '2160p';
type ViewerFpsChoice = 'auto' | 30 | 60 | 90 | 120;

interface ReceivedStats {
  width: number | null;
  height: number | null;
  fps: number | null;
  receivedFps: number | null;
  decodedFps: number | null;
  renderedFps: number | null;
  bitrateBps: number | null;
  availableIncomingBitrateBps: number | null;
  lossRate: number | null;
  framesDroppedTotal: number | null;
  packetsDiscardedTotal: number | null;
  codec: string | null;
  decoderMode: 'hardware' | 'software' | 'unknown';
  decoderImplementation: string | null;
  layerLabel: string | null;
  decodeTimeMs: number | null;
  jitterMs: number | null;
  jitterBufferMs: number | null;
  targetBufferMs: number | null;
}

const EMPTY_RECEIVED_STATS: ReceivedStats = {
  width: null,
  height: null,
  fps: null,
  receivedFps: null,
  decodedFps: null,
  renderedFps: null,
  bitrateBps: null,
  availableIncomingBitrateBps: null,
  lossRate: null,
  framesDroppedTotal: null,
  packetsDiscardedTotal: null,
  codec: null,
  decoderMode: 'unknown',
  decoderImplementation: null,
  layerLabel: null,
  decodeTimeMs: null,
  jitterMs: null,
  jitterBufferMs: null,
  targetBufferMs: null,
};

function formatBitrate(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps) || bps <= 0) return 'Indisponível';
  if (bps >= 1_000_000) {
    return `${(bps / 1_000_000).toFixed(2).replace('.', ',')} Mbps`;
  }
  return `${Math.round(bps / 1000)} kbps`;
}

function formatDecoderModeLabel(mode: 'hardware' | 'software' | 'unknown'): string {
  if (mode === 'hardware') return 'Hardware (GPU)';
  if (mode === 'software') return 'Software (CPU)';
  return 'Indisponível';
}

function formatOriginLimitationShort(reason: string | null | undefined): string | null {
  if (!reason || reason === 'none') return null;
  if (reason === 'cpu') return 'CPU';
  if (reason === 'bandwidth') return 'Rede / Banda';
  if (reason === 'other') return 'Sistema / Encoder';
  return reason;
}

function formatOriginBottleneckShort(
  bottleneck: string | null | undefined,
): string | null {
  if (!bottleneck || bottleneck === 'unknown') return null;
  if (bottleneck === 'none') return 'Sem gargalo';
  if (bottleneck === 'capture') return 'Captura';
  if (bottleneck === 'cpu-encode') return 'CPU Encode';
  if (bottleneck === 'gpu-encode') return 'GPU Encode';
  if (bottleneck === 'network') return 'Rede';
  return null;
}

function formatAudioSampleAndChannels(
  sampleRate: number | null,
  channelCount: number | null,
  stereoSignaled: boolean | null,
): string {
  const sr =
    sampleRate !== null && sampleRate > 0
      ? `${(sampleRate / 1000).toFixed(sampleRate % 1000 === 0 ? 0 : 1)} kHz`
      : null;
  const ch =
    channelCount === 2
      ? 'Estéreo (2 ch)'
      : channelCount === 1
        ? 'Mono (1 ch)'
        : channelCount !== null && channelCount > 0
          ? `${channelCount} ch`
          : stereoSignaled === true
            ? 'Estéreo (SDP)'
            : null;
  if (sr && ch) return `${sr} · ${ch}`;
  return sr || ch || 'Indisponível';
}

function formatOriginSurfaceAndApm(audio?: OriginAudioTelemetry | null): string {
  if (!audio) return 'Origem: Indisponível';
  const surface =
    audio.displaySurface === 'browser'
      ? 'Guia do Chrome'
      : audio.displaySurface === 'window'
        ? 'Janela'
        : audio.displaySurface === 'monitor'
          ? 'Tela inteira'
          : 'Origem indisp.';
  const apm: string[] = [];
  if (audio.echoCancellation !== null) {
    apm.push(`AEC ${audio.echoCancellation ? 'Ativo' : 'Off'}`);
  }
  if (audio.noiseSuppression !== null) {
    apm.push(`NS ${audio.noiseSuppression ? 'Ativo' : 'Off'}`);
  }
  if (audio.autoGainControl !== null) {
    apm.push(`AGC ${audio.autoGainControl ? 'Ativo' : 'Off'}`);
  }
  return apm.length > 0 ? `${surface} · ${apm.join(' · ')}` : surface;
}

const QUALITY_OPTIONS: { value: ViewerQualityChoice; label: string }[] = [
  { value: 'auto', label: 'Automático' },
  { value: '480p', label: '480p' },
  { value: '720p', label: '720p' },
  { value: '1080p', label: '1080p' },
  { value: '1440p', label: '2K' },
  { value: '2160p', label: '4K' },
];

// 120 FPS internal support is preserved for future work; Desktop max selectable FPS is 90.
const FPS_OPTIONS: { value: ViewerFpsChoice; label: string }[] = [
  { value: 'auto', label: 'Automático' },
  { value: 30, label: '30 FPS' },
  { value: 60, label: '60 FPS' },
  { value: 90, label: '90 FPS' },
];

function getConnectionLabel(
  state: ConnectionState,
  quality: ConnectionQuality,
): { label: string; tone: 'ok' | 'warn' | 'err' } {
  if (state === ConnectionState.Reconnecting) {
    return { label: 'Reconectando...', tone: 'warn' };
  }
  if (state === ConnectionState.Connecting) {
    return { label: 'Conectando...', tone: 'warn' };
  }
  if (state === ConnectionState.Disconnected) {
    return { label: 'Desconectado', tone: 'err' };
  }
  if (quality === ConnectionQuality.Poor) {
    return { label: 'Conexão instável', tone: 'warn' };
  }
  return { label: 'Conectado', tone: 'ok' };
}

function pubCapsSourceHeight(pub: RemoteTrackPublication | null): number {
  const caps = inspectPublicationCapabilities(pub);
  if (caps.sourceHeight && caps.sourceHeight > 0) return caps.sourceHeight;
  const maxLayer = caps.layers.reduce((m, l) => Math.max(m, l.height), 0);
  return maxLayer;
}

function getSourceMaxHeight(
  streamInfo: PublicStream | null,
  pub: RemoteTrackPublication | null,
): number {
  const presetCap = streamInfo?.quality
    ? QUALITY_PRESETS[streamInfo.quality].height
    : 0;
  const pubH = pubCapsSourceHeight(pub);
  const capHeight =
    streamInfo?.actualHeight && streamInfo.actualHeight > 0
      ? streamInfo.actualHeight
      : 0;
  const reported = Math.max(pubH, capHeight) || presetCap || 1080;

  if (presetCap > 0) {
    return Math.min(reported, presetCap);
  }
  return reported;
}

function getSourceMaxFps(streamInfo: PublicStream | null): number {
  if (!streamInfo) return 60;
  const configured = streamInfo.fps;
  const actual = streamInfo.actualFps;
  if (actual && actual > 0) {
    return Math.min(actual, configured);
  }
  return configured || 60;
}

const PLAYER_SCALE_STEPS = [70, 85, 100, 115, 130] as const;
type PlayerScalePercent = (typeof PLAYER_SCALE_STEPS)[number];

export function WatchView({
  roomName,
  initialJoinResponse,
  streamMode,
  authLoading = false,
  authUserId = null,
  defaultMuted = false,
  shortcutMap,
  onRegisterShortcutHandlers,
  compactMode = false,
  isSimultaneousBroadcastActive = false,
  onStreamMetadataChange,
  onOpenAccount,
  onBackHome,
  externalMiniBlackActive,
  externalMiniBlackWindowMode = 'compact',
  externalMiniBlackViewport = null,
  onRequestToggleDesktopMiniBlack,
  onRequestReturnFromDesktopMiniBlack,
  onMiniBlackPlaybackStateChange,
}: WatchViewProps) {
  const canUseMiniBlack = getPlatformCapabilities().supportsMiniBlack;
  const desktopOwnsMiniBlack =
    canUseMiniBlack && externalMiniBlackActive !== undefined;
  const externalMiniBlackActiveRef = useRef(Boolean(externalMiniBlackActive));
  externalMiniBlackActiveRef.current = Boolean(externalMiniBlackActive);
  const externalMiniBlackViewportRef = useRef<MiniBlackViewportHint | null>(
    externalMiniBlackViewport,
  );
  externalMiniBlackViewportRef.current = externalMiniBlackViewport;
  const [miniBlackPipelineStats, setMiniBlackPipelineStats] =
    useState<MiniBlackSchedulerStats | null>(null);
  const [miniBlackPresentedTiming, setMiniBlackPresentedTiming] =
    useState<PresentedFrameTimingSnapshot | null>(null);
  const resolvedStreamMode: StreamMode =
    streamMode ??
    initialJoinResponse?.stream.streamMode ??
    (roomName.startsWith('bsg-') ? 'guest-private' : 'friends');
  const [streamInfo, setStreamInfo] = useState<PublicStream | null>(
    initialJoinResponse?.stream ?? null,
  );
  useEffect(() => {
    if (!onStreamMetadataChange) return;
    onStreamMetadataChange({
      roomName,
      title: streamInfo?.title ?? null,
      hostName: streamInfo?.hostName ?? null,
      streamMode: streamInfo?.streamMode ?? resolvedStreamMode,
    });
  }, [
    onStreamMetadataChange,
    roomName,
    streamInfo?.title,
    streamInfo?.hostName,
    streamInfo?.streamMode,
    resolvedStreamMode,
  ]);
  const [videoTrack, setVideoTrack] = useState<RemoteTrack | null>(null);
  const [audioTrack, setAudioTrack] = useState<RemoteTrack | null>(null);
  const [videoPub, setVideoPub] = useState<RemoteTrackPublication | null>(null);
  const [pubCaps, setPubCaps] = useState<PublicationLayerCapabilities>(() =>
    inspectPublicationCapabilities(null),
  );

  const [selectedQuality, setSelectedQuality] =
    useState<ViewerQualityChoice>('auto');
  const [selectedFps, setSelectedFps] = useState<ViewerFpsChoice>('auto');

  const [connectionState, setConnectionState] = useState<ConnectionState>(
    ConnectionState.Connecting,
  );
  const [connectionQuality, setConnectionQuality] = useState<ConnectionQuality>(
    ConnectionQuality.Unknown,
  );
  const [canPlaybackAudio, setCanPlaybackAudio] = useState(true);
  const [audioUnlockTrigger, setAudioUnlockTrigger] = useState(0);
  const [videoRecoveryTrigger, setVideoRecoveryTrigger] = useState(0);
  const [isRecoveringVideo, setIsRecoveringVideo] = useState(false);
  const [videoRecoveryEvents, setVideoRecoveryEvents] = useState<VideoRecoveryEvent[]>([]);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(defaultMuted);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [theaterMode, setTheaterMode] = useState(false);
  const [controlsHidden, setControlsHidden] = useState(false);
  const [playerScalePercent, setPlayerScalePercent] =
    useState<PlayerScalePercent>(100);
  const [localPaused, setLocalPaused] = useState(false);
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [miniPlayerMode, setMiniPlayerMode] = useState<
    'none' | 'document-pip' | 'video-pip' | 'in-app' | 'electron-overlay'
  >('none');

  const [requiresCodePrompt, setRequiresCodePrompt] = useState(false);
  const [submittedAccessCode, setSubmittedAccessCode] = useState<string>('');
  const [accessCodeInput, setAccessCodeInput] = useState('');
  const [accessCodeError, setAccessCodeError] = useState<string | null>(null);
  const [hostTemporarilyOffline, setHostTemporarilyOffline] = useState(false);
  const [isSourceVideoPaused, setIsSourceVideoPaused] = useState(false);

  const [receivedStats, setReceivedStats] =
    useState<ReceivedStats>(EMPTY_RECEIVED_STATS);
  const [viewerAudioStats, setViewerAudioStats] =
    useState<ViewerAudioTelemetry | null>(null);
  const [limitationNotice, setLimitationNotice] = useState<string | null>(null);
  const [activeTransport, setActiveTransport] = useState<StreamTransport>(
    initialJoinResponse?.transport ??
      initialJoinResponse?.stream.transport ??
      'livekit',
  );
  const [p2pTelemetry, setP2pTelemetry] =
    useState<P2PSessionTelemetry | null>(null);
  const [p2pReconnectNotice, setP2pReconnectNotice] = useState<string | null>(
    null,
  );

  const [endedReason, setEndedReason] = useState<string | null>(null);
  const [requiresAuthNotice, setRequiresAuthNotice] = useState(false);

  const [docPipContainer, setDocPipContainer] = useState<HTMLElement | null>(null);
  const stageWrapperRef = useRef<HTMLDivElement | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const docPipWindowRef = useRef<DocumentPiPWindowLike | null>(null);
  const docPipVideoElRef = useRef<HTMLVideoElement | null>(null);
  const pipKeyActionsRef = useRef<{
    togglePlayPause: () => void;
    toggleMute: () => void;
  }>({
    togglePlayPause: () => {},
    toggleMute: () => {},
  });
  const initialJoinRef = useRef<JoinStreamResponse | undefined>(
    initialJoinResponse,
  );
  const miniPlayerModeRef = useRef(miniPlayerMode);
  miniPlayerModeRef.current = miniPlayerMode;
  const roomRef = useRef<Room | null>(null);
  const p2pSessionRef = useRef<P2PRoomSession | null>(null);
  const p2pReconnectAttemptsRef = useRef<number>(0);
  const p2pReconnectTimerRef = useRef<number | null>(null);
  const authUserIdRef = useRef<string | null>(authUserId);
  const prevAuthUserIdRef = useRef<string | null>(authUserId);
  authUserIdRef.current = authUserId;
  const [latchedAuthReadyRoom, setLatchedAuthReadyRoom] = useState<string | null>(null);
  const [watchAuthReconnectEpoch, setWatchAuthReconnectEpoch] = useState(0);
  const needsInitialFriendsAuthGate =
    resolvedStreamMode === 'friends' &&
    authLoading &&
    !(initialJoinRef.current && initialJoinRef.current.stream.roomName === roomName) &&
    latchedAuthReadyRoom !== roomName;

  useEffect(() => {
    const prev = prevAuthUserIdRef.current;
    prevAuthUserIdRef.current = authUserId;
    const switchedAccount = Boolean(prev && authUserId && prev !== authUserId);
    const loggedInAfterPrompt = Boolean(!prev && authUserId && requiresAuthNotice);
    if (switchedAccount || loggedInAfterPrompt) {
      setWatchAuthReconnectEpoch((n) => n + 1);
    }
  }, [authUserId, requiresAuthNotice]);
  const viewerIdentityRef = useRef<string | null>(null);
  const videoTrackRef = useRef<RemoteTrack | null>(null);
  const audioTrackRef = useRef<RemoteTrack | null>(null);
  const videoPubRef = useRef<RemoteTrackPublication | null>(null);
  const connectionQualityRef = useRef<ConnectionQuality>(
    ConnectionQuality.Unknown,
  );
  const adaptiveControllerRef = useRef<AdvancedViewerAdaptiveController>(
    new AdvancedViewerAdaptiveController(),
  );
  const blackNetworkEngineRef = useRef<BlackNetworkEngine>(
    new BlackNetworkEngine(),
  );
  const layerRecoveryControllerRef = useRef<BlackViewerLayerRecoveryController>(
    new BlackViewerLayerRecoveryController(),
  );
  const decodeCapsRef = useRef<ViewerDecodeCapabilitiesReport | null>(null);
  const internalTelemetryRef = useRef<ViewerInternalTelemetry | null>(null);
  const viewerAudioPrevRef = useRef<ViewerAudioPrevSnapshot | null>(null);
  const viewerAudioStatsRef = useRef<ViewerAudioTelemetry | null>(null);
  const desktopTargetBufferMsRef = useRef<number | null>(null);
  const rvfcFramesRef = useRef<number>(0);
  const stageSizeRef = useRef<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const isFullscreenRef = useRef<boolean>(false);
  const wasFullscreenBeforeMiniRef = useRef<boolean>(false);
  const streamInfoRef = useRef<PublicStream | null>(null);
  const selectedQualityRef = useRef<ViewerQualityChoice>(selectedQuality);
  const selectedFpsRef = useRef<ViewerFpsChoice>(selectedFps);
  const volumeRef = useRef<number>(volume);
  const mutedRef = useRef<boolean>(muted);
  const localPausedRef = useRef<boolean>(localPaused);
  const connectionStateRef = useRef<ConnectionState>(connectionState);
  const requiresCodePromptRef = useRef<boolean>(requiresCodePrompt);
  const endedReasonRef = useRef<string | null>(endedReason);
  const shortcutMapRef = useRef<ShortcutMap | undefined>(shortcutMap);
  const videoRecoveryEventsRef = useRef<VideoRecoveryEvent[]>([]);
  const stalledSinceRef = useRef<number | null>(null);
  const recoveryAttemptCountRef = useRef<number>(0);
  const lastRecoveryAtRef = useRef<number>(0);
  const consecutiveHealthyTicksRef = useRef<number>(0);
  const isSourceVideoPausedRef = useRef<boolean>(false);
  const continuityGuardRef = useRef<VideoContinuityGuard>(
    new VideoContinuityGuard(),
  );
  const watchHealthStabilizerRef = useRef<PipelineHealthStabilizer>(
    new PipelineHealthStabilizer({
      minConsecutiveHealthy: 3,
      minConsecutiveDegraded: 2,
      staleMs: 6500,
    }),
  );
  const watchHealthRoomRef = useRef<string>(roomName);
  if (watchHealthRoomRef.current !== roomName) {
    watchHealthRoomRef.current = roomName;
    watchHealthStabilizerRef.current.reset();
  }
  const sourcePauseGraceTimerRef = useRef<number | null>(null);
  const [, setContinuityTick] = useState(0);
  const lastSentPubPrefsRef = useRef<PublicationPreferenceSnapshot>({
    trackSid: null,
    quality: null,
    fpsCap: null,
  });

  streamInfoRef.current = streamInfo;
  selectedQualityRef.current = selectedQuality;
  selectedFpsRef.current = selectedFps;
  isFullscreenRef.current = isFullscreen;
  volumeRef.current = volume;
  mutedRef.current = muted;
  localPausedRef.current = localPaused;
  connectionStateRef.current = connectionState;
  requiresCodePromptRef.current = requiresCodePrompt;
  endedReasonRef.current = endedReason;
  shortcutMapRef.current = shortcutMap;
  isSourceVideoPausedRef.current = isSourceVideoPaused;

  const bumpContinuityUi = useCallback(() => {
    setContinuityTick((t) => t + 1);
  }, []);

  const clearSourcePauseGraceTimer = useCallback(() => {
    if (sourcePauseGraceTimerRef.current !== null) {
      window.clearTimeout(sourcePauseGraceTimerRef.current);
      sourcePauseGraceTimerRef.current = null;
    }
  }, []);

  const scheduleSourceVideoPaused = useCallback(
    (cause: InterruptionCause, detail?: string | null) => {
      continuityGuardRef.current.beginInterruption({
        cause,
        detail: detail ?? null,
      });
      bumpContinuityUi();
      if (isSourceVideoPausedRef.current || sourcePauseGraceTimerRef.current !== null) {
        return;
      }
      // Grace period (2.5s) prevents flashing "Vídeo pausado temporariamente" on brief WebRTC packet jitter
      sourcePauseGraceTimerRef.current = window.setTimeout(() => {
        sourcePauseGraceTimerRef.current = null;
        setIsSourceVideoPaused(true);
        bumpContinuityUi();
      }, 2_500);
    },
    [bumpContinuityUi],
  );

  const clearSourceVideoPaused = useCallback(() => {
    clearSourcePauseGraceTimer();
    setIsSourceVideoPaused(false);
  }, [clearSourcePauseGraceTimer]);

  const pushRecoveryEvent = useCallback((event: VideoRecoveryEvent) => {
    const next = [event, ...videoRecoveryEventsRef.current].slice(0, 12);
    videoRecoveryEventsRef.current = next;
    setVideoRecoveryEvents(next);
  }, []);

  const markPendingRecoveriesResolved = useCallback((now = Date.now()) => {
    let changed = false;
    const next = videoRecoveryEventsRef.current.map((ev) => {
      if (ev.status === 'retrying') {
        changed = true;
        return {
          ...ev,
          status: 'recovered' as const,
          recoveredAt: now,
          durationMs: Math.max(0, now - ev.timestamp),
        };
      }
      return ev;
    });
    if (changed) {
      videoRecoveryEventsRef.current = next;
      setVideoRecoveryEvents(next);
    }
    const activeBefore = continuityGuardRef.current.getActiveInterruption();
    resolveStreamLifecycleEvents({
      role: 'viewer',
      roomName,
      categories: ['black-screen', 'interruption'],
      resolvedAt: now,
      recoveryAttempts: activeBefore?.recoveryAttempts,
      classification: 'temporary-interruption',
      recoverySucceeded: true,
    });
    stalledSinceRef.current = null;
    recoveryAttemptCountRef.current = 0;
    setIsRecoveringVideo(false);
  }, [roomName]);

  const handleValidFrameRendered = useCallback(() => {
    const now = Date.now();
    const hadRenderedBefore = continuityGuardRef.current.hasRenderedValidFrame();
    const completed = continuityGuardRef.current.markValidFrameRendered(now);
    clearSourcePauseGraceTimer();
    if (isSourceVideoPausedRef.current) {
      setIsSourceVideoPaused(false);
    }
    if (completed) {
      resolveStreamLifecycleEvents({
        role: 'viewer',
        roomName,
        categories: ['interruption', 'black-screen', 'reconnect', 'track-lifecycle'],
        resolvedAt: now,
        recoveryAttempts: completed.recoveryAttempts,
        classification: 'temporary-interruption',
        recoverySucceeded: true,
      });
      recordStreamLifecycleEvent({
        role: 'viewer',
        roomName,
        transport: p2pSessionRef.current ? 'p2p' : 'livekit',
        category: 'recovery',
        event: 'video-frame-restored',
        reason: completed.cause,
        detail: completed.detail,
        startedAt: completed.startedAt,
        timestamp: now,
        resolvedAt: now,
        durationMs: completed.recoveryTimeMs,
        recoveryAttempts: completed.recoveryAttempts,
        classification: 'temporary-interruption',
        recoverySucceeded: true,
      });
      markPendingRecoveriesResolved(now);
      bumpContinuityUi();
    } else if (!hadRenderedBefore) {
      bumpContinuityUi();
    }
  }, [
    roomName,
    clearSourcePauseGraceTimer,
    markPendingRecoveriesResolved,
    bumpContinuityUi,
  ]);

  const handleVideoElement = useCallback((el: HTMLVideoElement | null) => {
    videoElRef.current = el;
  }, []);

  const handleAudioElement = useCallback((el: HTMLAudioElement | null) => {
    audioElRef.current = el;
  }, []);

  useEffect(() => {
    videoTrackRef.current = videoTrack;
    adaptiveControllerRef.current.resetTelemetryHistory();
  }, [videoTrack]);

  useEffect(() => {
    audioTrackRef.current = audioTrack;
    viewerAudioPrevRef.current = null;
    if (!audioTrack) {
      viewerAudioStatsRef.current = null;
      setViewerAudioStats(null);
    }
  }, [audioTrack]);

  useEffect(() => {
    videoPubRef.current = videoPub;
    setPubCaps(inspectPublicationCapabilities(videoPub));
  }, [videoPub]);

  const applyPreferencesToPublication = useCallback(
    (
      pub: RemoteTrackPublication | null,
      qualityChoice: ViewerQualityChoice,
      fpsChoice: ViewerFpsChoice,
      forceSend = false,
    ) => {
      if (!pub || !pub.isSubscribed) return;

      const controller = adaptiveControllerRef.current;
      const caps = inspectPublicationCapabilities(pub);
      const mapManualFpsCap = (choice: ViewerFpsChoice): FpsCapValue =>
        choice === 30 || choice === 60 || choice === 90 || choice === 120
          ? choice
          : 0;

      let targetQuality: VideoQuality;
      let appliedAutoQuality: VideoQuality | null = null;
      let appliedAutoFps: FpsCapValue | null = null;

      if (qualityChoice === 'auto') {
        if (caps.hasSimulcast) {
          const viewportCap = resolveViewportQualityCap({
            stageWidth: stageSizeRef.current.width,
            stageHeight: stageSizeRef.current.height,
            devicePixelRatio:
              typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
            isFullscreen: isFullscreenRef.current,
            availableQualities: caps.availableQualities,
          });
          targetQuality = Math.min(
            controller.getCurrentTier(),
            viewportCap,
          ) as VideoQuality;
          appliedAutoQuality = targetQuality;
        } else {
          targetQuality = VideoQuality.HIGH;
          appliedAutoQuality = VideoQuality.HIGH;
        }
      } else {
        const resolved = resolveLayerForQualityChoice(qualityChoice, caps, {
          sourceMaxHeight: getSourceMaxHeight(streamInfoRef.current, pub),
        });
        targetQuality = resolved.targetQuality;
        controller.resetManualOverride(
          resolved.targetQuality,
          fpsChoice === 'auto'
            ? controller.getCurrentFpsCap()
            : mapManualFpsCap(fpsChoice),
        );
      }

      const targetFpsCap: FpsCapValue =
        fpsChoice === 'auto' ? controller.getCurrentFpsCap() : fpsChoice;
      if (fpsChoice === 'auto') {
        appliedAutoFps = targetFpsCap;
      } else if (qualityChoice === 'auto') {
        controller.resetManualOverride(
          appliedAutoQuality ?? controller.getCurrentTier(),
          mapManualFpsCap(fpsChoice),
        );
      }

      const nextSnapshot: PublicationPreferenceSnapshot = {
        trackSid: pub.trackSid ?? null,
        quality: targetQuality,
        fpsCap: targetFpsCap,
      };
      const diff = diffPublicationPreferences(
        lastSentPubPrefsRef.current,
        nextSnapshot,
      );

      if (forceSend || diff.qualityChanged) {
        pub.setVideoQuality(targetQuality);
      }
      if (forceSend || diff.fpsChanged) {
        pub.setVideoFPS(targetFpsCap);
      }
      lastSentPubPrefsRef.current = nextSnapshot;

      if (qualityChoice === 'auto' || fpsChoice === 'auto') {
        controller.syncAppliedPreferences(
          qualityChoice === 'auto' ? appliedAutoQuality : null,
          fpsChoice === 'auto' ? appliedAutoFps : null,
        );
      }

      setLimitationNotice(
        diagnoseViewerPlaybackLimitation({
          selectedQuality: qualityChoice,
          selectedFps: fpsChoice,
          sourceMaxHeight: getSourceMaxHeight(streamInfoRef.current, pub),
          sourceMaxFps: getSourceMaxFps(streamInfoRef.current),
          pubCaps: caps,
          telemetry: internalTelemetryRef.current,
          originDiagnostics: streamInfoRef.current?.originDiagnostics ?? null,
        }),
      );
    },
    [],
  );

  const handleSelectQuality = useCallback(
    (next: ViewerQualityChoice) => {
      if (next === 'auto' && selectedQualityRef.current !== 'auto') {
        adaptiveControllerRef.current.resetToAuto(true, false);
      }
      selectedQualityRef.current = next;
      setSelectedQuality(next);
      if (videoPubRef.current) {
        applyPreferencesToPublication(
          videoPubRef.current,
          next,
          selectedFpsRef.current,
          true,
        );
      }
    },
    [applyPreferencesToPublication],
  );

  const handleSelectFps = useCallback(
    (next: ViewerFpsChoice) => {
      if (next === 'auto' && selectedFpsRef.current !== 'auto') {
        adaptiveControllerRef.current.resetToAuto(false, true);
      }
      selectedFpsRef.current = next;
      setSelectedFps(next);
      if (videoPubRef.current) {
        applyPreferencesToPublication(
          videoPubRef.current,
          selectedQualityRef.current,
          next,
          true,
        );
      }
    },
    [applyPreferencesToPublication],
  );

  const pubCapsSignature = `${pubCaps.hasSimulcast ? 1 : 0}:${pubCaps.sourceHeight ?? ''}:${pubCaps.layers.map((l) => `${l.quality}-${l.height}`).join(',')}`;

  useEffect(() => {
    applyPreferencesToPublication(videoPub, selectedQuality, selectedFps);
  }, [
    videoPub,
    videoTrack,
    pubCapsSignature,
    streamInfo?.quality,
    streamInfo?.fps,
    selectedQuality,
    selectedFps,
    applyPreferencesToPublication,
  ]);

  // Refresh limitation notice on origin telemetry updates without spamming SFU preferences
  useEffect(() => {
    const pub = videoPubRef.current;
    if (!pub || !pub.isSubscribed) return;
    setLimitationNotice(
      diagnoseViewerPlaybackLimitation({
        selectedQuality: selectedQualityRef.current,
        selectedFps: selectedFpsRef.current,
        sourceMaxHeight: getSourceMaxHeight(streamInfo, pub),
        sourceMaxFps: getSourceMaxFps(streamInfo),
        pubCaps: inspectPublicationCapabilities(pub),
        telemetry: internalTelemetryRef.current,
        originDiagnostics: streamInfo?.originDiagnostics ?? null,
      }),
    );
  }, [streamInfo]);

  // Keep origin metadata synced live and react immediately to stream end or unfriend revocation
  useEffect(() => {
    let active = true;
    const sub = subscribeStreamEvents({
      onEvent: (event: StreamServerEvent) => {
        if (!active) return;
        if (event.type === 'streams:snapshot') {
          const match = event.streams.find((s) => s.roomName === roomName);
          if (match) setStreamInfo(match);
        } else if (
          (event.type === 'stream:started' || event.type === 'stream:updated') &&
          event.stream.roomName === roomName
        ) {
          setStreamInfo(event.stream);
        } else if (
          event.type === 'stream:revoked' &&
          event.roomName === roomName
        ) {
          if (p2pReconnectTimerRef.current !== null) {
            window.clearTimeout(p2pReconnectTimerRef.current);
            p2pReconnectTimerRef.current = null;
          }
          setP2pReconnectNotice(null);
          videoTrackRef.current = null;
          audioTrackRef.current = null;
          setVideoTrack(null);
          setAudioTrack(null);
          if (p2pSessionRef.current) {
            void p2pSessionRef.current.disconnect(false);
            p2pSessionRef.current = null;
          }
          if (roomRef.current) {
            void roomRef.current.disconnect(true);
            roomRef.current = null;
          }
          setConnectionState(ConnectionState.Disconnected);
          const revokeMsg =
            event.reason ||
            'Seu acesso a esta transmissão foi encerrado porque a amizade foi removida.';
          const nowRevoke = Date.now();
          const lostRevoke = continuityGuardRef.current.markStreamPermanentlyEnded(
            revokeMsg,
            nowRevoke,
          );
          recordStreamLifecycleEvent({
            role: 'viewer',
            roomName,
            transport: p2pSessionRef.current ? 'p2p' : 'livekit',
            category: 'interruption',
            event: 'sse-stream-revoked',
            reason: revokeMsg,
            startedAt: lostRevoke.startedAt,
            timestamp: nowRevoke,
            resolvedAt: nowRevoke,
            durationMs: lostRevoke.recoveryTimeMs,
            recoveryAttempts: lostRevoke.recoveryAttempts,
            classification: 'permanent-loss',
            recoverySucceeded: false,
          });
          clearSourcePauseGraceTimer();
          bumpContinuityUi();
          setEndedReason(revokeMsg);
        } else if (
          event.type === 'stream:ended' &&
          event.roomName === roomName
        ) {
          const endMsg = 'O transmissor encerrou a transmissão.';
          const nowEnd = Date.now();
          const lostEnd = continuityGuardRef.current.markStreamPermanentlyEnded(
            'sse-stream-ended',
            nowEnd,
          );
          recordStreamLifecycleEvent({
            role: 'viewer',
            roomName,
            transport: p2pSessionRef.current ? 'p2p' : 'livekit',
            category: 'interruption',
            event: 'sse-stream-ended',
            reason: endMsg,
            startedAt: lostEnd.startedAt,
            timestamp: nowEnd,
            resolvedAt: nowEnd,
            durationMs: lostEnd.recoveryTimeMs,
            recoveryAttempts: lostEnd.recoveryAttempts,
            classification: 'permanent-loss',
            recoverySucceeded: false,
          });
          clearSourcePauseGraceTimer();
          bumpContinuityUi();
          setEndedReason((prev) => prev || endMsg);
        }
      },
    });

    return () => {
      active = false;
      sub.close();
    };
  }, [roomName, bumpContinuityUi, clearSourcePauseGraceTimer]);

  useEffect(() => {
    let cancelled = false;
    let room: Room | null = null;
    let hostGraceTimer: number | null = null;
    let onlineReconnectHandler: (() => void) | null = null;
    let onlineDebounceTimer: number | null = null;

    const markPermanentLossAndEnd = (
      reason: string,
      transport: 'livekit' | 'p2p',
      eventName: string,
      detail?: string | null,
    ) => {
      clearSourcePauseGraceTimer();
      const now = Date.now();
      const lost = continuityGuardRef.current.markStreamPermanentlyEnded(
        detail ?? reason,
        now,
      );
      resolveStreamLifecycleEvents({
        role: 'viewer',
        roomName,
        categories: ['interruption', 'black-screen', 'reconnect', 'track-lifecycle'],
        resolvedAt: now,
        recoveryAttempts: lost.recoveryAttempts,
        classification: 'permanent-loss',
        recoverySucceeded: false,
      });
      recordStreamLifecycleEvent({
        role: 'viewer',
        roomName,
        transport,
        category: 'interruption',
        event: eventName,
        reason,
        detail: detail ?? null,
        startedAt: lost.startedAt,
        timestamp: now,
        resolvedAt: now,
        durationMs: lost.recoveryTimeMs,
        recoveryAttempts: lost.recoveryAttempts,
        classification: 'permanent-loss',
        recoverySucceeded: false,
      });
      bumpContinuityUi();
      setEndedReason(reason);
    };

    async function connectViewer() {
      try {
        continuityGuardRef.current.resetForNewSession();
        clearSourcePauseGraceTimer();
        setEndedReason(null);
        setAccessCodeError(null);
        setConnectionState(ConnectionState.Connecting);
        bumpContinuityUi();

        const decodeCapsPromise = detectViewerDecodeCapabilities()
          .then((caps) => {
            decodeCapsRef.current = caps;
            return caps;
          })
          .catch(() => null);

        const prejoined = initialJoinRef.current;
        if (needsInitialFriendsAuthGate) {
          return;
        }
        setLatchedAuthReadyRoom(roomName);
        initialJoinRef.current = undefined;
        let joinRes: JoinStreamResponse;
        if (prejoined && prejoined.stream.roomName === roomName) {
          joinRes = prejoined;
        } else {
          try {
            joinRes = await joinStreamSession(
              roomName,
              submittedAccessCode || undefined,
              resolvedStreamMode,
            );
          } catch (firstErr) {
            if (
              resolvedStreamMode === 'friends' &&
              Boolean(authUserIdRef.current) &&
              firstErr instanceof JoinStreamError &&
              firstErr.requiresAuth
            ) {
              // User IS authenticated locally; force-sync Supabase JWT -> backend auth bridge and retry once.
              await syncSupabaseBackendSession(undefined, { forceRefresh: true }).catch(
                () => false,
              );
              joinRes = await joinStreamSession(
                roomName,
                submittedAccessCode || undefined,
                resolvedStreamMode,
              );
            } else {
              throw firstErr;
            }
          }
        }

        if (cancelled) {
          leaveStreamSession(roomName, joinRes.viewerIdentity, resolvedStreamMode);
          return;
        }

        setRequiresCodePrompt(false);
        viewerIdentityRef.current = joinRes.viewerIdentity;
        setStreamInfo(joinRes.stream);
        const resolvedTransport: StreamTransport =
          joinRes.transport ?? joinRes.stream.transport ?? 'livekit';
        setActiveTransport(resolvedTransport);
        setP2pTelemetry(null);

        if (resolvedTransport === 'p2p' && joinRes.p2p) {
          const MAX_P2P_AUTO_RECONNECTS = 5;

          const clearPendingAutoReconnect = () => {
            if (p2pReconnectTimerRef.current !== null) {
              window.clearTimeout(p2pReconnectTimerRef.current);
              p2pReconnectTimerRef.current = null;
            }
            if (onlineDebounceTimer !== null) {
              window.clearTimeout(onlineDebounceTimer);
              onlineDebounceTimer = null;
            }
            if (onlineReconnectHandler) {
              window.removeEventListener('online', onlineReconnectHandler);
              onlineReconnectHandler = null;
            }
          };

          const scheduleOrFailP2P = (msg: string) => {
            if (cancelled) return;
            // Do not tear down an active P2P session that already recovered a peer link
            if (
              p2pSessionRef.current &&
              p2pSessionRef.current.getConnectedPeerCount() > 0
            ) {
              return;
            }
            // Guard against overlapping error bursts cancelling/looping the reconnect backoff timer
            if (p2pReconnectTimerRef.current !== null) {
              return;
            }
            if (p2pReconnectAttemptsRef.current < MAX_P2P_AUTO_RECONNECTS) {
              p2pReconnectAttemptsRef.current += 1;
              const attempt = p2pReconnectAttemptsRef.current;
              const interruption = continuityGuardRef.current.beginInterruption({
                cause: 'ice-restart',
                detail: msg,
              });
              const attemptCount = continuityGuardRef.current.recordRecoveryAttempt();
              bumpContinuityUi();
              recordStreamLifecycleEvent({
                role: 'viewer',
                roomName,
                transport: 'p2p',
                category: 'reconnect',
                event: 'p2p-viewer-reconnect-scheduled',
                reason: `attempt-${attempt}-of-${MAX_P2P_AUTO_RECONNECTS}`,
                detail: msg,
                startedAt: interruption.startedAt,
                recoveryAttempts: attemptCount,
                classification: 'active-recovery',
              });
              setConnectionState(ConnectionState.Reconnecting);
              setP2pReconnectNotice(
                `Instabilidade na conexão WebRTC P2P — reconectando automaticamente (tentativa ${attempt}/${MAX_P2P_AUTO_RECONNECTS})...`,
              );
              clearPendingAutoReconnect();
              const triggerReconnectNow = () => {
                clearPendingAutoReconnect();
                if (cancelled) return;
                // Abort destructive reconnectNonce bump if in-place ICE restart already succeeded
                if (
                  p2pSessionRef.current &&
                  p2pSessionRef.current.getConnectedPeerCount() > 0
                ) {
                  p2pReconnectAttemptsRef.current = 0;
                  setP2pReconnectNotice(null);
                  setConnectionState(ConnectionState.Connected);
                  return;
                }
                // Clear stale dead tracks before rebuilding session so incoming remote tracks
                // always bind cleanly to <video>/<audio> and resume playout without black screen.
                videoTrackRef.current = null;
                audioTrackRef.current = null;
                setVideoTrack(null);
                setAudioTrack(null);
                setReconnectNonce((n) => n + 1);
              };
              onlineReconnectHandler = () => {
                if (onlineDebounceTimer !== null) {
                  window.clearTimeout(onlineDebounceTimer);
                }
                // Wait 1.5s after network 'online' event so in-place ICE restart gets priority first
                onlineDebounceTimer = window.setTimeout(() => {
                  onlineDebounceTimer = null;
                  triggerReconnectNow();
                }, 1_500);
              };
              window.addEventListener('online', onlineReconnectHandler, { once: true });
              p2pReconnectTimerRef.current = window.setTimeout(
                triggerReconnectNow,
                computeP2pReconnectBackoffMs(attempt),
              );
            } else {
              clearPendingAutoReconnect();
              setP2pReconnectNotice(null);
              setConnectionState(ConnectionState.Disconnected);
              markPermanentLossAndEnd(
                msg,
                'p2p',
                'p2p-viewer-reconnect-exhausted',
                'max-reconnect-attempts-reached',
              );
            }
          };

          const p2p = new P2PRoomSession({
            roomName,
            bootstrap: joinRes.p2p,
            callbacks: {
              onConnectionStateChange: (state) => {
                if (cancelled) return;
                if (state === 'connected') {
                  p2pReconnectAttemptsRef.current = 0;
                  clearPendingAutoReconnect();
                  setP2pReconnectNotice(null);
                  setConnectionState(ConnectionState.Connected);
                  const activeInt = continuityGuardRef.current.getActiveInterruption();
                  const now = Date.now();
                  resolveStreamLifecycleEvents({
                    role: 'viewer',
                    roomName,
                    categories: ['reconnect', 'interruption'],
                    resolvedAt: now,
                    recoveryAttempts: activeInt?.recoveryAttempts,
                    classification: 'temporary-interruption',
                    recoverySucceeded: true,
                  });
                  recordStreamLifecycleEvent({
                    role: 'viewer',
                    roomName,
                    transport: 'p2p',
                    category: 'recovery',
                    event: 'p2p-viewer-connected',
                    reason: 'p2p-state-connected',
                    startedAt: activeInt?.startedAt ?? now,
                    timestamp: now,
                    resolvedAt: now,
                    durationMs: activeInt ? Math.max(0, now - activeInt.startedAt) : 0,
                    recoveryAttempts: activeInt?.recoveryAttempts ?? 0,
                    classification: 'temporary-interruption',
                    recoverySucceeded: true,
                  });
                  const el = videoElRef.current;
                  if (el && el.videoWidth > 0 && el.videoHeight > 0 && el.readyState >= 2 && !el.paused) {
                    handleValidFrameRendered();
                  } else {
                    bumpContinuityUi();
                  }
                } else if (state === 'reconnecting') {
                  const intr = continuityGuardRef.current.beginInterruption({
                    cause: 'ice-disconnected',
                    detail: 'p2p-state-reconnecting',
                  });
                  bumpContinuityUi();
                  setConnectionState(ConnectionState.Reconnecting);
                  recordStreamLifecycleEvent({
                    role: 'viewer',
                    roomName,
                    transport: 'p2p',
                    category: 'reconnect',
                    event: 'p2p-viewer-reconnecting',
                    reason: 'p2p-state-reconnecting',
                    startedAt: intr.startedAt,
                    classification: 'active-recovery',
                  });
                } else if (state === 'connecting') {
                  setConnectionState(ConnectionState.Connecting);
                } else {
                  setConnectionState(ConnectionState.Disconnected);
                  if (state === 'failed') {
                    const intr = continuityGuardRef.current.beginInterruption({
                      cause: 'ice-restart',
                      detail: 'p2p-state-failed',
                    });
                    bumpContinuityUi();
                    recordStreamLifecycleEvent({
                      role: 'viewer',
                      roomName,
                      transport: 'p2p',
                      category: 'interruption',
                      event: 'p2p-viewer-failed',
                      reason: 'p2p-state-failed',
                      startedAt: intr.startedAt,
                      classification: 'active-recovery',
                    });
                  }
                }
              },
              onRouteTransition: (ev) => {
                if (cancelled) return;
                recordRouteTransition({
                  role: 'viewer',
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
              onRemoteTrack: ({ remotePeerId, kind, track, pc }) => {
                if (cancelled) return;
                p2pReconnectAttemptsRef.current = 0;
                clearPendingAutoReconnect();
                setP2pReconnectNotice(null);
                if (hostGraceTimer !== null) {
                  window.clearTimeout(hostGraceTimer);
                  hostGraceTimer = null;
                }
                setHostTemporarilyOffline(false);

                const adapted = createP2PRemoteTrackAdapter({
                  mediaStreamTrack: track,
                  sid: `p2p-${remotePeerId}-${kind}-${track.id}`,
                  kind,
                  getPeerConnection: () => pc,
                }) as unknown as RemoteTrack;

                if (kind === 'video') {
                  videoTrackRef.current = adapted;
                  if (track.muted) {
                    scheduleSourceVideoPaused('track-muted', `p2p-${track.id}`);
                  } else {
                    clearSourceVideoPaused();
                  }
                  setVideoTrack(adapted);
                  track.onmute = () => {
                    if (!cancelled && videoTrackRef.current === adapted) {
                      scheduleSourceVideoPaused('track-muted', `p2p-${track.id}`);
                    }
                  };
                  track.onunmute = () => {
                    if (!cancelled && videoTrackRef.current === adapted) {
                      clearSourceVideoPaused();
                      const el = videoElRef.current;
                      if (el && el.paused && !localPausedRef.current) {
                        el.play().catch(() => {});
                      }
                      if (
                        el &&
                        el.videoWidth > 0 &&
                        el.videoHeight > 0 &&
                        el.readyState >= 2 &&
                        !el.paused
                      ) {
                        handleValidFrameRendered();
                      }
                    }
                  };
                } else if (kind === 'audio') {
                  audioTrackRef.current = adapted;
                  setAudioTrack(adapted);
                  if (audioElRef.current && !mutedRef.current) {
                    void audioElRef.current.play().catch(() => {
                      setCanPlaybackAudio(false);
                    });
                  }
                }
              },
              onRemotePeerLeft: (remotePeerId) => {
                if (cancelled) return;
                const intr = continuityGuardRef.current.beginInterruption({
                  cause: 'p2p-peer-left',
                  detail: remotePeerId,
                });
                bumpContinuityUi();
                recordStreamLifecycleEvent({
                  role: 'viewer',
                  roomName,
                  transport: 'p2p',
                  category: 'interruption',
                  event: 'p2p-remote-peer-left',
                  reason: 'host-peer-disconnected',
                  detail: remotePeerId,
                  startedAt: intr.startedAt,
                  classification: 'active-recovery',
                });
                if (p2p.getConnectedPeerCount() === 0) {
                  videoTrackRef.current = null;
                  audioTrackRef.current = null;
                  setVideoTrack(null);
                  setAudioTrack(null);
                  setHostTemporarilyOffline(true);
                  // Never let a truly gone P2P host keep the viewer stuck forever
                  if (hostGraceTimer !== null) {
                    window.clearTimeout(hostGraceTimer);
                  }
                  hostGraceTimer = window.setTimeout(() => {
                    hostGraceTimer = null;
                    if (!cancelled && p2p.getConnectedPeerCount() === 0) {
                      markPermanentLossAndEnd(
                        'O transmissor desconectou e a transmissão foi encerrada.',
                        'p2p',
                        'p2p-host-grace-expired',
                        remotePeerId,
                      );
                    }
                  }, 48_000);
                }
              },
              onRoomEnded: () => {
                if (cancelled) return;
                if (hostGraceTimer !== null) {
                  window.clearTimeout(hostGraceTimer);
                  hostGraceTimer = null;
                }
                clearPendingAutoReconnect();
                setP2pReconnectNotice(null);
                videoTrackRef.current = null;
                audioTrackRef.current = null;
                setVideoTrack(null);
                setAudioTrack(null);
                setConnectionState(ConnectionState.Disconnected);
                markPermanentLossAndEnd(
                  'O transmissor encerrou a transmissão.',
                  'p2p',
                  'p2p-room-ended',
                  'host-ended-broadcast',
                );
              },
              onAccessRevoked: (reason) => {
                if (cancelled) return;
                if (hostGraceTimer !== null) {
                  window.clearTimeout(hostGraceTimer);
                  hostGraceTimer = null;
                }
                clearPendingAutoReconnect();
                setP2pReconnectNotice(null);
                videoTrackRef.current = null;
                audioTrackRef.current = null;
                setVideoTrack(null);
                setAudioTrack(null);
                setConnectionState(ConnectionState.Disconnected);
                markPermanentLossAndEnd(
                  reason,
                  'p2p',
                  'p2p-access-revoked',
                  reason,
                );
              },
              onError: (msg) => {
                scheduleOrFailP2P(msg);
              },
            },
          });
          p2pSessionRef.current = p2p;
          await decodeCapsPromise;
          try {
            await p2p.connect();
            recordRouteTransition({
              role: 'viewer',
              roomName,
              fromTransport: 'none',
              toTransport: 'p2p',
              usingRelayFallback: false,
              reason: `p2p-connected:${joinRes.transportReason ?? 'primary'}`,
            });
          } catch (p2pErr) {
            scheduleOrFailP2P(
              p2pErr instanceof Error
                ? p2pErr.message
                : 'Falha na sinalização WebRTC P2P.',
            );
          }
          return;
        }

        room = new Room({
          // Keep adaptiveStream disabled so mobile portrait viewport dimensions do not
          // override the viewer's manual quality choice; ViewerAdaptiveController handles 'Automático'.
          adaptiveStream: false,
          dynacast: true,
          webAudioMix: false,
          disconnectOnPageLeave: true,
          reconnectPolicy: new DefaultReconnectPolicy([
            150, 500, 1200, 2500, 4000, 6000, 7000,
          ]),
        });
        roomRef.current = room;

        const decodeCaps = await decodeCapsPromise;
        if (!cancelled && decodeCaps) {
          applyReceiverHardwareCodecPreference(room, decodeCaps);
        }

        room.on(RoomEvent.ConnectionStateChanged, (state) => {
          if (!cancelled) setConnectionState(state);
          if (!cancelled && state === ConnectionState.Reconnecting) {
            const intr = continuityGuardRef.current.beginInterruption({
              cause: 'room-reconnecting',
              detail: 'livekit-connection-reconnecting',
            });
            bumpContinuityUi();
            recordStreamLifecycleEvent({
              role: 'viewer',
              roomName,
              transport: 'livekit',
              category: 'reconnect',
              event: 'livekit-viewer-reconnecting',
              reason: 'connection-state-reconnecting',
              startedAt: intr.startedAt,
              classification: 'active-recovery',
            });
          }
        });

        room.on(RoomEvent.Reconnected, () => {
          if (cancelled) return;
          const activeInt = continuityGuardRef.current.getActiveInterruption();
          const now = Date.now();
          resolveStreamLifecycleEvents({
            role: 'viewer',
            roomName,
            categories: ['reconnect', 'interruption'],
            resolvedAt: now,
            recoveryAttempts: activeInt?.recoveryAttempts,
            classification: 'temporary-interruption',
            recoverySucceeded: true,
          });
          recordStreamLifecycleEvent({
            role: 'viewer',
            roomName,
            transport: 'livekit',
            category: 'recovery',
            event: 'livekit-viewer-reconnected',
            reason: 'room-reconnected',
            startedAt: activeInt?.startedAt ?? now,
            timestamp: now,
            resolvedAt: now,
            durationMs: activeInt ? Math.max(0, now - activeInt.startedAt) : 0,
            recoveryAttempts: activeInt?.recoveryAttempts ?? 0,
            classification: 'temporary-interruption',
            recoverySucceeded: true,
          });
          viewerAudioPrevRef.current = null;
          adaptiveControllerRef.current.resetTelemetryHistory();
          if (videoPubRef.current) {
            applyPreferencesToPublication(
              videoPubRef.current,
              selectedQualityRef.current,
              selectedFpsRef.current,
              true,
            );
          }
          applySyncPlayoutDelay(
            videoTrackRef.current,
            audioTrackRef.current,
            adaptiveControllerRef.current.getCurrentPlayoutDelay(),
          );
          if (audioElRef.current && audioTrackRef.current && !mutedRef.current) {
            void audioElRef.current.play().catch(() => {
              // Autoplay handled by user unlock button if needed
            });
          }
          const videoEl = videoElRef.current;
          if (videoEl && videoEl.paused && !localPausedRef.current) {
            videoEl.play().catch(() => {});
          }
          if (
            videoEl &&
            videoEl.videoWidth > 0 &&
            videoEl.videoHeight > 0 &&
            videoEl.readyState >= 2 &&
            !videoEl.paused
          ) {
            handleValidFrameRendered();
          } else {
            bumpContinuityUi();
          }
        });

        room.on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
          if (!cancelled && participant.isLocal) {
            connectionQualityRef.current = quality;
            setConnectionQuality(quality);
          }
        });

        room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
          if (!cancelled && room) {
            setCanPlaybackAudio(room.canPlaybackAudio);
          }
        });

        room.on(RoomEvent.TrackSubscribed, (track, publication) => {
          if (cancelled) return;
          if (hostGraceTimer !== null) {
            window.clearTimeout(hostGraceTimer);
            hostGraceTimer = null;
          }
          setHostTemporarilyOffline(false);

          if (track.kind === Track.Kind.Video) {
            videoTrackRef.current = track;
            const initiallyPaused = Boolean(
              publication.isMuted ||
                track.isMuted ||
                track.streamState === Track.StreamState.Paused,
            );
            if (initiallyPaused) {
              scheduleSourceVideoPaused('track-muted', track.sid ?? null);
            } else {
              clearSourceVideoPaused();
            }
            setVideoTrack((prev) => (prev?.sid === track.sid ? prev : track));
            setVideoPub(publication);
            applyPreferencesToPublication(
              publication,
              selectedQualityRef.current,
              selectedFpsRef.current,
              true,
            );
            applySyncPlayoutDelay(
              track,
              audioTrackRef.current,
              adaptiveControllerRef.current.getCurrentPlayoutDelay(),
            );
          } else if (track.kind === Track.Kind.Audio) {
            const prevAudio = audioTrackRef.current;
            if (prevAudio && prevAudio.sid !== track.sid) {
              try {
                prevAudio.detach();
              } catch {
                // ignore detach failure on replaced track
              }
            }
            audioTrackRef.current = track;
            setAudioTrack((prev) => (prev?.sid === track.sid ? prev : track));
            applySyncPlayoutDelay(
              videoTrackRef.current,
              track,
              adaptiveControllerRef.current.getCurrentPlayoutDelay(),
            );
          }
        });

        room.on(RoomEvent.TrackUnsubscribed, (track) => {
          if (cancelled) return;
          if (track.kind === Track.Kind.Video) {
            const intr = continuityGuardRef.current.beginInterruption({
              cause: 'track-unsubscribed',
              detail: track.sid ?? null,
            });
            bumpContinuityUi();
            recordStreamLifecycleEvent({
              role: 'viewer',
              roomName,
              transport: 'livekit',
              category: 'track-lifecycle',
              event: 'video-track-unsubscribed',
              reason: 'remote-video-track-unsubscribed',
              detail: track.sid ?? null,
              startedAt: intr.startedAt,
              classification: 'active-recovery',
            });
            if (videoTrackRef.current?.sid === track.sid) {
              videoTrackRef.current = null;
            }
            clearSourceVideoPaused();
            setVideoTrack((prev) => (prev?.sid === track.sid ? null : prev));
            setVideoPub((prev) =>
              prev?.trackSid === track.sid ? null : prev,
            );
          } else if (track.kind === Track.Kind.Audio) {
            if (audioTrackRef.current?.sid === track.sid) {
              try {
                track.detach();
              } catch {
                // ignore
              }
              audioTrackRef.current = null;
            }
            setAudioTrack((prev) => (prev?.sid === track.sid ? null : prev));
          }
        });

        room.on(RoomEvent.TrackMuted, (publication) => {
          if (cancelled) return;
          if (publication.kind === Track.Kind.Video) {
            scheduleSourceVideoPaused('track-muted', publication.trackSid ?? null);
            const activeInt = continuityGuardRef.current.getActiveInterruption();
            recordStreamLifecycleEvent({
              role: 'viewer',
              roomName,
              transport: 'livekit',
              category: 'interruption',
              event: 'video-track-muted',
              reason: 'remote-video-muted',
              detail: publication.trackSid ?? null,
              startedAt: activeInt?.startedAt,
              classification: 'active-recovery',
            });
            stalledSinceRef.current = null;
            setIsRecoveringVideo(false);
          }
        });

        room.on(RoomEvent.TrackStreamStateChanged, (publication, streamState) => {
          if (cancelled) return;
          if (publication.kind === Track.Kind.Video) {
            if (streamState === Track.StreamState.Paused) {
              scheduleSourceVideoPaused(
                'stream-state-paused',
                publication.trackSid ?? null,
              );
              const activeInt = continuityGuardRef.current.getActiveInterruption();
              recordStreamLifecycleEvent({
                role: 'viewer',
                roomName,
                transport: 'livekit',
                category: 'interruption',
                event: 'video-stream-paused',
                reason: 'livekit-stream-state-paused',
                detail: publication.trackSid ?? null,
                startedAt: activeInt?.startedAt,
                classification: 'active-recovery',
              });
              stalledSinceRef.current = null;
              setIsRecoveringVideo(false);
            } else if (streamState === Track.StreamState.Active) {
              clearSourceVideoPaused();
              const now = Date.now();
              const activeInt = continuityGuardRef.current.getActiveInterruption();
              resolveStreamLifecycleEvents({
                role: 'viewer',
                roomName,
                categories: ['interruption', 'track-lifecycle'],
                resolvedAt: now,
                recoveryAttempts: activeInt?.recoveryAttempts,
                classification: 'temporary-interruption',
                recoverySucceeded: true,
              });
              recordStreamLifecycleEvent({
                role: 'viewer',
                roomName,
                transport: 'livekit',
                category: 'recovery',
                event: 'video-stream-active',
                reason: 'livekit-stream-state-active',
                startedAt: activeInt?.startedAt ?? now,
                timestamp: now,
                resolvedAt: now,
                durationMs: activeInt ? Math.max(0, now - activeInt.startedAt) : 0,
                recoveryAttempts: activeInt?.recoveryAttempts ?? 0,
                classification: 'temporary-interruption',
                recoverySucceeded: true,
              });
              if (videoElRef.current && videoElRef.current.paused && !localPausedRef.current) {
                videoElRef.current.play().catch(() => {});
              }
              if (
                videoElRef.current &&
                videoElRef.current.videoWidth > 0 &&
                videoElRef.current.videoHeight > 0 &&
                videoElRef.current.readyState >= 2 &&
                !videoElRef.current.paused
              ) {
                handleValidFrameRendered();
              } else {
                bumpContinuityUi();
              }
            }
          }
        });

        room.on(RoomEvent.TrackUnmuted, (publication) => {
          if (cancelled) return;
          if (publication.kind === Track.Kind.Video) {
            stalledSinceRef.current = null;
            clearSourceVideoPaused();
            const remotePub = publication as RemoteTrackPublication;
            if (remotePub.isSubscribed && !remotePub.isEnabled) {
              remotePub.setEnabled(true);
            }
            const videoEl = videoElRef.current;
            const liveTrack = videoTrackRef.current?.mediaStreamTrack;
            const alreadyBound = isMediaStreamTrackAttachedToElement(
              videoEl,
              liveTrack,
            );
            if (!alreadyBound || (videoEl && videoEl.videoWidth === 0)) {
              setVideoRecoveryTrigger((n) => n + 1);
            }
            if (videoEl && videoEl.paused && !localPausedRef.current) {
              videoEl.play().catch(() => {});
            }
            const now = Date.now();
            const activeInt = continuityGuardRef.current.getActiveInterruption();
            resolveStreamLifecycleEvents({
              role: 'viewer',
              roomName,
              categories: ['interruption'],
              resolvedAt: now,
              recoveryAttempts: activeInt?.recoveryAttempts,
              classification: 'temporary-interruption',
              recoverySucceeded: true,
            });
            recordStreamLifecycleEvent({
              role: 'viewer',
              roomName,
              transport: 'livekit',
              category: 'recovery',
              event: 'video-track-unmuted',
              reason: 'remote-video-unmuted',
              startedAt: activeInt?.startedAt ?? now,
              timestamp: now,
              resolvedAt: now,
              durationMs: activeInt ? Math.max(0, now - activeInt.startedAt) : 0,
              recoveryAttempts: activeInt?.recoveryAttempts ?? 0,
              classification: 'temporary-interruption',
              recoverySucceeded: true,
            });
            pushRecoveryEvent({
              id: `unmute-${now}`,
              timestamp: now,
              target: 'viewer',
              cause: 'Faixa de vídeo retomada após pausa/troca na origem',
              action: 'track-unmute',
              status: 'recovered',
              recoveredAt: now,
              durationMs: activeInt ? Math.max(0, now - activeInt.startedAt) : 0,
            });
            if (
              videoEl &&
              videoEl.videoWidth > 0 &&
              videoEl.videoHeight > 0 &&
              videoEl.readyState >= 2 &&
              !videoEl.paused
            ) {
              handleValidFrameRendered();
            } else {
              bumpContinuityUi();
            }
          }
        });

        room.on(RoomEvent.ParticipantConnected, (participant) => {
          if (cancelled) return;
          if (
            participant.identity.startsWith('host-') ||
            participant.identity.startsWith('ghost-')
          ) {
            if (hostGraceTimer !== null) {
              window.clearTimeout(hostGraceTimer);
              hostGraceTimer = null;
            }
            setHostTemporarilyOffline(false);
            bumpContinuityUi();
          }
        });

        room.on(RoomEvent.ParticipantDisconnected, (participant) => {
          if (cancelled) return;
          if (
            participant.identity.startsWith('host-') ||
            participant.identity.startsWith('ghost-')
          ) {
            // Keep viewer connected and preserve last valid frame during host's temporary reconnect window
            // before concluding the broadcast ended.
            const intr = continuityGuardRef.current.beginInterruption({
              cause: 'host-temporarily-offline',
              detail: participant.identity,
            });
            bumpContinuityUi();
            recordStreamLifecycleEvent({
              role: 'viewer',
              roomName,
              transport: 'livekit',
              category: 'interruption',
              event: 'host-participant-disconnected',
              reason: 'host-temporarily-offline',
              detail: participant.identity,
              startedAt: intr.startedAt,
              classification: 'active-recovery',
            });
            setHostTemporarilyOffline(true);
            if (hostGraceTimer !== null) {
              window.clearTimeout(hostGraceTimer);
            }
            hostGraceTimer = window.setTimeout(() => {
              if (!cancelled) {
                markPermanentLossAndEnd(
                  'O transmissor encerrou a transmissão.',
                  'livekit',
                  'host-grace-expired',
                  participant.identity,
                );
              }
            }, 48_000);
          }
        });

        room.on(RoomEvent.Disconnected, (reason) => {
          if (cancelled) return;
          setConnectionState(ConnectionState.Disconnected);
          if (reason === DisconnectReason.PARTICIPANT_REMOVED) {
            markPermanentLossAndEnd(
              resolvedStreamMode === 'guest-private'
                ? 'Seu acesso a esta Live privada foi revogado pelo transmissor.'
                : 'Seu acesso a esta transmissão foi encerrado porque você não tem mais permissão (amizade removida).',
              'livekit',
              'livekit-viewer-removed',
              `disconnect-reason-${String(reason)}`,
            );
          } else if (reason === DisconnectReason.ROOM_DELETED) {
            markPermanentLossAndEnd(
              'Esta transmissão foi encerrada.',
              'livekit',
              'livekit-room-deleted',
              `disconnect-reason-${String(reason)}`,
            );
          } else if (reason !== DisconnectReason.CLIENT_INITIATED) {
            markPermanentLossAndEnd(
              endedReasonRef.current ||
                'A conexão com a transmissão foi encerrada ou interrompida.',
              'livekit',
              'livekit-viewer-disconnected',
              `disconnect-reason-${String(reason ?? 'unknown')}`,
            );
          }
        });

        await room.connect(joinRes.wsUrl, joinRes.token, {
          autoSubscribe: true,
        });
        recordRouteTransition({
          role: 'viewer',
          roomName,
          fromTransport: 'none',
          toTransport: 'livekit',
          reason: 'livekit-connected',
        });

        if (!cancelled) {
          setConnectionState(room.state);
          setCanPlaybackAudio(room.canPlaybackAudio);

          // Pick up tracks if already published before event listeners fired
          for (const participant of room.remoteParticipants.values()) {
            for (const pub of participant.trackPublications.values()) {
              if (pub.track && pub.isSubscribed) {
                if (pub.track.kind === Track.Kind.Video) {
                  videoTrackRef.current = pub.track;
                  setVideoTrack(pub.track);
                  setVideoPub(pub);
                  applyPreferencesToPublication(
                    pub,
                    selectedQualityRef.current,
                    selectedFpsRef.current,
                  );
                } else if (pub.track.kind === Track.Kind.Audio) {
                  if (
                    audioTrackRef.current &&
                    audioTrackRef.current.sid !== pub.track.sid
                  ) {
                    try {
                      audioTrackRef.current.detach();
                    } catch {
                      // ignore
                    }
                  }
                  audioTrackRef.current = pub.track;
                  setAudioTrack(pub.track);
                }
              }
            }
          }
          applySyncPlayoutDelay(
            videoTrackRef.current,
            audioTrackRef.current,
            adaptiveControllerRef.current.getCurrentPlayoutDelay(),
          );
        }
      } catch (err) {
        if (!cancelled) {
          setConnectionState(ConnectionState.Disconnected);
          if (err instanceof JoinStreamError && err.requiresAccessCode) {
            setRequiresAuthNotice(false);
            setRequiresCodePrompt(true);
            setAccessCodeError(submittedAccessCode ? err.message : null);
          } else {
            const isAuthRequired =
              err instanceof JoinStreamError && err.requiresAuth;
            // Never falsely ask an already-authenticated user to log in again;
            // non-friends are always rejected with HTTP 403 (accessDenied, requiresAuth=false).
            const shouldPromptLogin = isAuthRequired && !authUserId;
            setRequiresAuthNotice(shouldPromptLogin);
            setEndedReason(
              isAuthRequired && authUserId
                ? 'Não foi possível validar sua sessão no servidor para esta transmissão de amigos. Tente reconectar.'
                : err instanceof Error
                  ? err.message
                  : 'Não foi possível conectar à transmissão.',
            );
          }
        }
      }
    }

    void connectViewer();

    return () => {
      cancelled = true;
      clearSourcePauseGraceTimer();
      if (hostGraceTimer !== null) {
        window.clearTimeout(hostGraceTimer);
      }
      if (onlineDebounceTimer !== null) {
        window.clearTimeout(onlineDebounceTimer);
        onlineDebounceTimer = null;
      }
      if (p2pReconnectTimerRef.current !== null) {
        window.clearTimeout(p2pReconnectTimerRef.current);
        p2pReconnectTimerRef.current = null;
      }
      if (onlineReconnectHandler) {
        window.removeEventListener('online', onlineReconnectHandler);
        onlineReconnectHandler = null;
      }
      if (viewerIdentityRef.current) {
        leaveStreamSession(roomName, viewerIdentityRef.current, resolvedStreamMode);
        viewerIdentityRef.current = null;
      }
      if (videoTrackRef.current) {
        try {
          videoTrackRef.current.detach();
        } catch {
          // ignore detach failure on teardown
        }
        videoTrackRef.current = null;
      }
      if (audioTrackRef.current) {
        try {
          audioTrackRef.current.detach();
        } catch {
          // ignore detach failure on teardown
        }
        audioTrackRef.current = null;
      }
      if (p2pSessionRef.current) {
        void p2pSessionRef.current.disconnect(false);
        p2pSessionRef.current = null;
      }
      if (room) {
        void room.disconnect(true);
      }
      roomRef.current = null;
      updateViewerDiagnostics(null);
    };
  }, [
    roomName,
    resolvedStreamMode,
    needsInitialFriendsAuthGate,
    watchAuthReconnectEpoch,
    submittedAccessCode,
    reconnectNonce,
    applyPreferencesToPublication,
    bumpContinuityUi,
    clearSourcePauseGraceTimer,
    clearSourceVideoPaused,
    scheduleSourceVideoPaused,
    handleValidFrameRendered,
  ]);

  // Lightweight 500ms ticker ONLY while a temporary interruption is active (0 overhead when healthy)
  const hasActiveContinuityInterruption = Boolean(
    !endedReason && continuityGuardRef.current.getActiveInterruption(),
  );
  useEffect(() => {
    if (!hasActiveContinuityInterruption) return undefined;
    const timer = window.setInterval(() => {
      setContinuityTick((t) => t + 1);
    }, 500);
    return () => window.clearInterval(timer);
  }, [hasActiveContinuityInterruption]);

  // Track rendered video frames quietly via requestVideoFrameCallback (no React re-renders)
  useEffect(() => {
    const el = videoElRef.current as
      | (HTMLVideoElement & {
          requestVideoFrameCallback?: (cb: () => void) => number;
          cancelVideoFrameCallback?: (handle: number) => void;
        })
      | null;
    if (!el || typeof el.requestVideoFrameCallback !== 'function' || !videoTrack) {
      return undefined;
    }

    let active = true;
    let handle = 0;

    const onFrame = () => {
      if (!active) return;
      rvfcFramesRef.current += 1;
      if (
        continuityGuardRef.current.getActiveInterruption() &&
        el.videoWidth > 0 &&
        el.videoHeight > 0 &&
        el.readyState >= 2 &&
        !el.paused
      ) {
        handleValidFrameRendered();
      }
      handle = el.requestVideoFrameCallback!(onFrame);
    };

    handle = el.requestVideoFrameCallback(onFrame);

    return () => {
      active = false;
      if (handle && typeof el.cancelVideoFrameCallback === 'function') {
        el.cancelVideoFrameCallback(handle);
      }
    };
  }, [videoTrack, handleValidFrameRendered]);

  // Track stage size for 'Automático' viewport cap & immediate upgrade/downgrade
  useEffect(() => {
    const el = stageWrapperRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;

    const updateSize = (w: number, h: number) => {
      const prev = stageSizeRef.current;
      stageSizeRef.current = { width: w, height: h };
      if (
        selectedQualityRef.current === 'auto' &&
        videoPubRef.current &&
        (Math.abs(prev.width - w) >= 24 || prev.width === 0)
      ) {
        applyPreferencesToPublication(
          videoPubRef.current,
          selectedQualityRef.current,
          selectedFpsRef.current,
        );
      }
    };

    const rect = el.getBoundingClientRect();
    updateSize(rect.width, rect.height);

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateSize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(el);

    return () => observer.disconnect();
  }, [applyPreferencesToPublication]);

  // Re-evaluate viewport tier immediately when toggling fullscreen in 'Automático'
  useEffect(() => {
    if (selectedQualityRef.current === 'auto' && videoPubRef.current) {
      applyPreferencesToPublication(
        videoPubRef.current,
        selectedQualityRef.current,
        selectedFpsRef.current,
      );
    }
  }, [isFullscreen, applyPreferencesToPublication]);

  // Pause background video download/decode when tab is hidden (unless in Mini Black / PiP),
  // keeping audio playing seamlessly and restoring video immediately upon focus without black frames
  useEffect(() => {
    const syncVisibilitySubscription = () => {
      const pub = videoPubRef.current;
      if (!pub || !pub.isSubscribed) return;

      const inPiP = canUseMiniBlack
        ? isVideoTrackInPictureInPicture(videoElRef.current) ||
          miniPlayerModeRef.current !== 'none' ||
          externalMiniBlackActiveRef.current
        : false;
      const shouldEnableVideo =
        document.visibilityState !== 'hidden' || inPiP;

      if (pub.isEnabled !== shouldEnableVideo) {
        pub.setEnabled(shouldEnableVideo);
      }
      if (shouldEnableVideo) {
        applyPreferencesToPublication(
          pub,
          selectedQualityRef.current,
          selectedFpsRef.current,
        );
        const el = videoElRef.current;
        if (el) {
          if (el.paused) {
            el.play().catch(() => {});
          }
          const bound = isMediaStreamTrackAttachedToElement(
            el,
            videoTrackRef.current?.mediaStreamTrack,
          );
          if (!bound || el.videoWidth === 0 || el.readyState < 2) {
            setVideoRecoveryTrigger((n) => n + 1);
          }
        }
      }
    };

    const handleLeaveNativePiP = () => {
      if (miniPlayerModeRef.current === 'video-pip') {
        setMiniPlayerMode('none');
      }
      syncVisibilitySubscription();
    };

    const el = videoElRef.current;
    document.addEventListener('visibilitychange', syncVisibilitySubscription);
    if (canUseMiniBlack) {
      el?.addEventListener('enterpictureinpicture', syncVisibilitySubscription);
      el?.addEventListener('leavepictureinpicture', handleLeaveNativePiP);
    }

    return () => {
      document.removeEventListener('visibilitychange', syncVisibilitySubscription);
      if (canUseMiniBlack) {
        el?.removeEventListener(
          'enterpictureinpicture',
          syncVisibilitySubscription,
        );
        el?.removeEventListener(
          'leavepictureinpicture',
          handleLeaveNativePiP,
        );
      }
    };
  }, [
    videoPub,
    miniPlayerMode,
    externalMiniBlackActive,
    canUseMiniBlack,
    applyPreferencesToPublication,
  ]);

  // The regular watchdog deliberately skips source pauses. For a connected
  // Desktop P2P track, request at most two keyframes without renegotiation.
  useEffect(() => {
    if (!window.blackStreamDesktop || !isSourceVideoPaused || localPaused ||
        hostTemporarilyOffline || endedReason || !videoTrack) return;
    const session = p2pSessionRef.current;
    const track = videoTrack.mediaStreamTrack;
    if (!session || !track?.muted) return;
    const refresh = () => {
      if (session !== p2pSessionRef.current || videoTrackRef.current !== videoTrack ||
          !isSourceVideoPausedRef.current || localPausedRef.current || !track.muted) return;
      void session.requestDesktopVideoRefresh(track).catch(() => {});
    };
    const first = window.setTimeout(refresh, 200);
    const second = window.setTimeout(refresh, 3500);
    return () => {
      window.clearTimeout(first);
      window.clearTimeout(second);
    };
  }, [isSourceVideoPaused, localPaused, hostTemporarilyOffline, endedReason, videoTrack]);

  const decodeGuard = useRef(new DesktopDecodeGuard());
  useEffect(() => {
    decodeGuard.current = new DesktopDecodeGuard();
  }, [videoTrack, roomName, localPaused, hostTemporarilyOffline, endedReason, isSourceVideoPaused]);

  useEffect(() => {
    const session = p2pSessionRef.current;
    const track = videoTrack?.mediaStreamTrack;
    if (!window.blackStreamDesktop || !session || !track || !p2pTelemetry ||
        track.muted || !track.enabled || localPausedRef.current || isSourceVideoPausedRef.current ||
        hostTemporarilyOffline || endedReason || videoTrackRef.current !== videoTrack) return;
    if (decodeGuard.current.sample(p2pTelemetry.inboundFramesReceivedTotal,
        p2pTelemetry.inboundFramesDecodedTotal, performance.now())) {
      void session.requestDesktopVideoRefresh(track, 'decode-stall').catch(() => {});
    }
  }, [p2pTelemetry, videoTrack, hostTemporarilyOffline, endedReason]);

  // Automatic silent black-screen / stalled-video watchdog & recovery (keeps audio & room live)
  useEffect(() => {
    if (requiresCodePrompt || endedReason) return undefined;

    const watchdogTimer = window.setInterval(() => {
      const pub = videoPubRef.current;
      const track = videoTrackRef.current;
      const el =
        miniPlayerModeRef.current === 'document-pip' && docPipVideoElRef.current
          ? docPipVideoElRef.current
          : videoElRef.current;
      const now = Date.now();
      const hasPub = Boolean(pub || track);

      if (
        !hasPub ||
        hostTemporarilyOffline ||
        isSourceVideoPausedRef.current ||
        localPausedRef.current ||
        miniPlayerModeRef.current === 'in-app'
      ) {
        stalledSinceRef.current = null;
        consecutiveHealthyTicksRef.current = 0;
        return;
      }

      const isHiddenTab =
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden' &&
        miniPlayerModeRef.current !== 'document-pip' &&
        !externalMiniBlackActiveRef.current;
      const isTrackMuted = Boolean(
        pub?.isMuted ||
          track?.isMuted ||
          track?.streamState === Track.StreamState.Paused,
      );
      const isSubscribed = Boolean(pub?.isSubscribed ?? track);
      const isEnabled = Boolean(pub?.isEnabled ?? true);
      const videoWidth = el?.videoWidth ?? 0;
      const videoHeight = el?.videoHeight ?? 0;
      const readyState = el?.readyState ?? 0;
      const paused = el?.paused ?? false;

      const looksHealthy =
        isSubscribed &&
        isEnabled &&
        !isTrackMuted &&
        videoWidth > 0 &&
        videoHeight > 0 &&
        readyState >= 2 &&
        !paused;

      if (looksHealthy) {
        consecutiveHealthyTicksRef.current += 1;
        if (isSourceVideoPausedRef.current) {
          clearSourceVideoPaused();
        }
        if (continuityGuardRef.current.getActiveInterruption()) {
          handleValidFrameRendered();
        }
        if (
          consecutiveHealthyTicksRef.current >= 3 &&
          (stalledSinceRef.current !== null ||
            recoveryAttemptCountRef.current > 0 ||
            videoRecoveryEventsRef.current.some((e) => e.status === 'retrying'))
        ) {
          markPendingRecoveriesResolved(now);
        }
        return;
      }

      consecutiveHealthyTicksRef.current = 0;

      if (stalledSinceRef.current === null) {
        stalledSinceRef.current = now;
        return;
      }

      const stalledDurationMs = now - stalledSinceRef.current;
      const evalResult = evaluateViewerBlackScreenState({
        hasVideoPublication: hasPub,
        isSubscribed,
        isEnabled,
        isTrackMuted,
        hostTemporarilyOffline,
        isHiddenTab,
        isMiniBlackInApp: false,
        videoWidth,
        videoHeight,
        readyState,
        paused,
        stalledDurationMs,
        consecutiveAttemptCount: recoveryAttemptCountRef.current,
      });

      if (!evalResult.isBlackOrStalled || evalResult.action === 'none') {
        return;
      }

      const requiredCooldownMs = computeWatchdogCooldownMs(
        recoveryAttemptCountRef.current,
      );
      if (now - lastRecoveryAtRef.current < requiredCooldownMs) {
        return;
      }

      lastRecoveryAtRef.current = now;
      recoveryAttemptCountRef.current += 1;
      setIsRecoveringVideo(true);

      const rawAction = evalResult.action;
      const cause = evalResult.cause ?? 'Quadro de vídeo interrompido ou tela preta detectada';
      const intr = continuityGuardRef.current.beginInterruption({
        cause: 'video-stall',
        detail: cause,
        now,
      });
      const totalAttempts = continuityGuardRef.current.recordRecoveryAttempt();
      bumpContinuityUi();

      // Non-destructive gating: avoid calling pub.setSubscribed(false) (which fires TrackUnsubscribed)
      // unless frames have been completely absent for >= 8s and non-destructive attempts were exhausted.
      const receivedFpsNow = internalTelemetryRef.current?.receivedFps ?? 0;
      const action =
        rawAction === 'resubscribe' &&
        (receivedFpsNow > 0 ||
          stalledDurationMs < 8_000 ||
          recoveryAttemptCountRef.current < 4)
          ? 're-enable'
          : rawAction;

      recordStreamLifecycleEvent({
        role: 'viewer',
        roomName,
        transport: p2pSessionRef.current ? 'p2p' : 'livekit',
        category: 'black-screen',
        event: `watchdog-${action}`,
        reason: cause,
        detail: `stalledMs=${stalledDurationMs},attempt=${recoveryAttemptCountRef.current},w=${videoWidth},h=${videoHeight},readyState=${readyState}`,
        startedAt: intr.startedAt,
        timestamp: now,
        recoveryAttempts: totalAttempts,
        classification: 'active-recovery',
      });

      pushRecoveryEvent({
        id: `rec-${now}-${recoveryAttemptCountRef.current}`,
        timestamp: now,
        target: 'viewer',
        cause,
        action,
        status: 'retrying',
        recoveredAt: null,
        durationMs: null,
      });

      if (action === 'play') {
        el?.play().catch(() => {});
      } else if (action === 'reattach') {
        setVideoRecoveryTrigger((n) => n + 1);
      } else if (action === 're-enable' && pub) {
        try {
          pub.setEnabled(false);
          window.setTimeout(() => {
            if (pub.isSubscribed) {
              pub.setEnabled(true);
              setVideoRecoveryTrigger((n) => n + 1);
              applyPreferencesToPublication(
                pub,
                selectedQualityRef.current,
                selectedFpsRef.current,
                true,
              );
            }
          }, 160);
        } catch {
          setVideoRecoveryTrigger((n) => n + 1);
        }
      } else if (action === 'resubscribe' && pub) {
        try {
          pub.setSubscribed(false);
          window.setTimeout(() => {
            pub.setSubscribed(true);
            pub.setEnabled(true);
            setVideoRecoveryTrigger((n) => n + 1);
            applyPreferencesToPublication(
              pub,
              selectedQualityRef.current,
              selectedFpsRef.current,
              true,
            );
          }, 260);
        } catch {
          setVideoRecoveryTrigger((n) => n + 1);
        }
      }
    }, 1000);

    return () => window.clearInterval(watchdogTimer);
  }, [
    requiresCodePrompt,
    endedReason,
    hostTemporarilyOffline,
    applyPreferencesToPublication,
    pushRecoveryEvent,
    markPendingRecoveriesResolved,
    clearSourceVideoPaused,
    handleValidFrameRendered,
    bumpContinuityUi,
  ]);

  // Ensure Document PiP and Electron Mini Black close on unmount
  useEffect(() => {
    return () => {
      if (docPipWindowRef.current && !docPipWindowRef.current.closed) {
        try {
          docPipWindowRef.current.close();
        } catch {
          // ignore
        }
      }
      if (
        !desktopOwnsMiniBlack &&
        miniPlayerModeRef.current === 'electron-overlay'
      ) {
        window.blackStreamDesktop?.toggleElectronMiniBlack?.({ active: false });
      }
    };
  }, [desktopOwnsMiniBlack]);

  const isElectronMiniBlackActive =
    canUseMiniBlack &&
    (miniPlayerMode === 'electron-overlay' || Boolean(externalMiniBlackActive));
  const isAnyMiniBlackActive =
    canUseMiniBlack &&
    (miniPlayerMode !== 'none' || Boolean(externalMiniBlackActive));

  // Stream live high-resolution video frames to the independent Desktop Electron Mini Tela window.
  // Uses zero-Base64 binary JPEG SIMD encoding + requestVideoFrameCallback synchronization
  // + dynamic viewport-matched supersampling (960px compact / 1280px expanded / 1920px+ fullscreen)
  // so Mini Tela maintains crisp clarity and 45-60 FPS fluidity even when main window is hidden.
  const miniBlackSchedulerRef = useRef<MiniBlackFrameScheduler<Uint8Array | string> | null>(
    null,
  );

  useEffect(() => {
    const scheduler = miniBlackSchedulerRef.current;
    if (!scheduler) return;
    const updatedProfile = computeMiniBlackFrameProfile(
      externalMiniBlackWindowMode,
      externalMiniBlackViewport,
      { simultaneousBroadcastActive: isSimultaneousBroadcastActive },
    );
    scheduler.updateOptions({
      baseIntervalMs: updatedProfile.baseIntervalMs,
      maxIntervalMs: updatedProfile.maxIntervalMs,
      maxWidth: updatedProfile.maxWidth,
      minHeight: updatedProfile.minHeight,
      quality: updatedProfile.quality,
      mimeType: updatedProfile.mimeType,
    });
  }, [
    externalMiniBlackWindowMode,
    externalMiniBlackViewport?.width,
    externalMiniBlackViewport?.height,
    externalMiniBlackViewport?.scaleFactor,
    isSimultaneousBroadcastActive,
  ]);

  // Immediately clear stale delivery state when connection restores or room changes
  useEffect(() => {
    if (connectionState === ConnectionState.Connected) {
      miniBlackSchedulerRef.current?.resetDeliveryState();
    }
  }, [connectionState, roomName]);

  useEffect(() => {
    if (!isElectronMiniBlackActive) {
      miniBlackSchedulerRef.current = null;
      setMiniBlackPipelineStats(null);
      setMiniBlackPresentedTiming(null);
      return undefined;
    }
    const bridge = window.blackStreamDesktop;
    const useBinaryTransport = Boolean(bridge?.sendElectronMiniBlackFrameBinary);
    if (!useBinaryTransport && !bridge?.sendElectronMiniBlackFrame) {
      return undefined;
    }

    // Re-assert high-quality video subscription immediately when Mini Tela opens
    if (videoPubRef.current && videoPubRef.current.isSubscribed) {
      if (!videoPubRef.current.isEnabled) {
        videoPubRef.current.setEnabled(true);
      }
      applyPreferencesToPublication(
        videoPubRef.current,
        selectedQualityRef.current,
        selectedFpsRef.current,
        true,
      );
    }

    const useOffscreen =
      useBinaryTransport && typeof OffscreenCanvas === 'function';
    const offscreenCanvas = useOffscreen ? new OffscreenCanvas(2, 2) : null;
    const offscreenCtx = offscreenCanvas
      ? offscreenCanvas.getContext('2d', { alpha: false })
      : null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    if (!ctx && !offscreenCtx) return undefined;
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = externalMiniBlackWindowMode === 'compact' ? 'medium' : 'high';
    }
    if (offscreenCtx) {
      offscreenCtx.imageSmoothingEnabled = true;
      offscreenCtx.imageSmoothingQuality =
        externalMiniBlackWindowMode === 'compact' ? 'medium' : 'high';
    }

    const frameProfile = computeMiniBlackFrameProfile(
      externalMiniBlackWindowMode,
      externalMiniBlackViewportRef.current,
      { simultaneousBroadcastActive: isSimultaneousBroadcastActive },
    );

    const hasAckBridge = Boolean(useBinaryTransport && bridge?.onElectronMiniBlackFrameAck);
    const scheduler = new MiniBlackFrameScheduler<Uint8Array | string>({
      baseIntervalMs: frameProfile.baseIntervalMs,
      maxIntervalMs: frameProfile.maxIntervalMs,
      maxWidth: frameProfile.maxWidth,
      minHeight: frameProfile.minHeight,
      quality: frameProfile.quality,
      mimeType: frameProfile.mimeType,
      slowEncodeThresholdMs: 26,
      fastEncodeThresholdMs: 12,
      requireAck: hasAckBridge,
      maxInFlight: hasAckBridge ? 2 : 1,
      ackTimeoutMs: 600,
    });
    miniBlackSchedulerRef.current = scheduler;

    let active = true;
    let lastStatsPublishAt = 0;
    let lastRvfcAt = 0;
    let latestPresentedFrames: number | null = null;
    let pendingFrameWhileAwaitingAck = false;
    let rvfcHandle: number | null = null;
    const presentedTimingTracker = new PresentedFrameTimingTracker(180);
    let rvfcVideoRef: (HTMLVideoElement & {
      requestVideoFrameCallback?: (
        cb: (now: number, metadata: { presentedFrames?: number }) => void,
      ) => number;
      cancelVideoFrameCallback?: (handle: number) => void;
    }) | null = null;

    // WebCodecs MediaStreamTrackProcessor direct WebRTC decoder tap:
    // Bypasses Windows DWM / Blink <video> compositor suspension when mainWindow is minimized
    // (which otherwise drops HTMLVideoElement drawImage & rVFC to 1 FPS). Holds at most 1 latest
    // VideoFrame (closing replaced/drawn frames immediately for O(1) GPU memory).
    type CloseableVideoFrame = CanvasImageSource & {
      displayWidth?: number;
      displayHeight?: number;
      codedWidth?: number;
      codedHeight?: number;
      close: () => void;
    };
    let latestTrackFrame: CloseableVideoFrame | null = null;
    let trackFrameSeq = 0;
    let processorTrackId: string | null = null;
    let processorReader: ReadableStreamDefaultReader<CloseableVideoFrame> | null = null;

    const releaseLatestTrackFrame = () => {
      if (latestTrackFrame) {
        try {
          latestTrackFrame.close();
        } catch {
          // ignore
        }
        latestTrackFrame = null;
      }
    };

    const detachTrackProcessor = () => {
      const reader = processorReader;
      processorReader = null;
      processorTrackId = null;
      if (reader) {
        void reader.cancel().catch(() => {});
      }
      releaseLatestTrackFrame();
    };

    const ensureTrackProcessorAttached = (video: HTMLVideoElement | null) => {
      if (!active) return;
      const ProcessorCtor = (
        window as unknown as {
          MediaStreamTrackProcessor?: new (init: {
            maxBufferSize?: number;
            track: MediaStreamTrack;
          }) => { readable: ReadableStream<CloseableVideoFrame> };
        }
      ).MediaStreamTrackProcessor;
      if (typeof ProcessorCtor !== 'function') return;
      const direct = videoTrackRef.current?.mediaStreamTrack;
      const srcObj = video?.srcObject;
      const vTrack = direct?.readyState === 'live' ? direct :
        srcObj instanceof MediaStream ? srcObj.getVideoTracks().find(t => t.readyState === 'live') : null;
      if (!vTrack) return;
      if (processorTrackId === vTrack.id && processorReader) return;

      detachTrackProcessor();
      try {
        const processor = new ProcessorCtor({ track: vTrack, maxBufferSize: 1 });
        const reader = processor.readable.getReader();
        processorTrackId = vTrack.id;
        processorReader = reader;
        void (async () => {
          try {
            while (active && processorReader === reader) {
              const { value, done } = await reader.read();
              if (done || !active || processorReader !== reader) {
                if (value) {
                  try {
                    value.close();
                  } catch {
                    // ignore
                  }
                }
                break;
              }
              if (!value) continue;
              releaseLatestTrackFrame();
              latestTrackFrame = value;
              trackFrameSeq += 1;
              latestPresentedFrames = trackFrameSeq;
              lastRvfcAt = performance.now();
              presentedTimingTracker.recordPresentation(lastRvfcAt, trackFrameSeq);
              if (scheduler.isAwaitingAck() || scheduler.isInFlight()) {
                pendingFrameWhileAwaitingAck = true;
              } else {
                void pumpFrame(true);
              }
            }
          } catch {
            // Stream ended or track replaced; fallback to video element continues seamlessly
          } finally {
            if (processorReader === reader) {
              processorReader = null;
              processorTrackId = null;
            }
          }
        })();
      } catch {
        // Browser/Electron rejected processor for this track; standard rVFC + ticker remains active
      }
    };

    // Watchdog Web Worker ticker: yields while rVFC / MediaStreamTrackProcessor delivers smoothly
    // and immediately takes over at real target FPS whenever Chromium pauses rVFC.
    const ticker = createUnthrottledMiniTelaTicker(() => {
      if (!active) return;
      const rvfcIsHealthy =
        lastRvfcAt > 0 && performance.now() - lastRvfcAt < 120;
      if (rvfcIsHealthy) {
        ticker.scheduleNext(Math.max(24, scheduler.getCurrentIntervalMs()));
        return;
      }
      void pumpFrame(false);
    });

    const detachRvfc = () => {
      if (rvfcHandle !== null && rvfcVideoRef?.cancelVideoFrameCallback) {
        try {
          rvfcVideoRef.cancelVideoFrameCallback(rvfcHandle);
        } catch {
          // ignore
        }
      }
      rvfcHandle = null;
      rvfcVideoRef = null;
    };

    const ensureRvfcAttached = (video: HTMLVideoElement | null) => {
      if (!active || !video) return;
      const extVideo = video as HTMLVideoElement & {
        requestVideoFrameCallback?: (
          cb: (now: number, metadata: { presentedFrames?: number }) => void,
        ) => number;
        cancelVideoFrameCallback?: (handle: number) => void;
      };
      if (typeof extVideo.requestVideoFrameCallback !== 'function') return;
      if (rvfcVideoRef === extVideo && rvfcHandle !== null) return;
      detachRvfc();
      rvfcVideoRef = extVideo;
      const onVideoFrame = (
        now: number,
        metadata: { presentedFrames?: number },
      ) => {
        if (!active) return;
        rvfcHandle = null;
        // If MediaStreamTrackProcessor is actively pumping frames, let it drive delivery
        if (!processorReader) {
          lastRvfcAt = performance.now();
          if (typeof metadata?.presentedFrames === 'number') {
            latestPresentedFrames = metadata.presentedFrames;
          }
          presentedTimingTracker.recordPresentation(now, metadata?.presentedFrames);
          if (scheduler.isAwaitingAck() || scheduler.isInFlight()) {
            pendingFrameWhileAwaitingAck = true;
          } else {
            void pumpFrame(true);
          }
        }
        if (active && rvfcVideoRef === extVideo) {
          try {
            rvfcHandle = extVideo.requestVideoFrameCallback!(onVideoFrame);
          } catch {
            rvfcHandle = null;
          }
        }
      };
      try {
        rvfcHandle = extVideo.requestVideoFrameCallback(onVideoFrame);
      } catch {
        rvfcHandle = null;
      }
    };

    const pumpFrame = async (fromRvfc: boolean) => {
      if (!active) return;
      const video = videoElRef.current;
      if (video && video.paused && !localPausedRef.current && video.readyState >= 2) {
        void video.play().catch(() => {});
      }
      ensureTrackProcessorAttached(video);
      // Frozen-frame watchdog recovery for Mini Tela F9: if video is live & unpaused
      // but no frame has been sent for >= 1500ms, reset delivery state and re-attach cleanly.
      const lastSentAt = scheduler.getLastSentAt();
      if (
        video &&
        !localPausedRef.current &&
        video.readyState >= 2 &&
        lastSentAt > 0 &&
        performance.now() - lastSentAt >= 1500
      ) {
        pendingFrameWhileAwaitingAck = false;
        scheduler.resetDeliveryState();
        detachRvfc();
        if (video.paused) {
          void video.play().catch(() => {});
        }
      }
      ensureRvfcAttached(video);
      if (scheduler.isAwaitingAck()) {
        pendingFrameWhileAwaitingAck = true;
        if (!fromRvfc) {
          ticker.scheduleNext(Math.max(6, Math.round(scheduler.getCurrentIntervalMs() * 0.5)));
        }
        return;
      }
      pendingFrameWhileAwaitingAck = false;

      // Build lightweight source descriptor so scheduler still runs when video element
      // dimensions are momentarily stale while mainWindow is minimized
      const activeFrame = latestTrackFrame;
      const effectiveVideo =
        activeFrame &&
        ((activeFrame.displayWidth ?? activeFrame.codedWidth ?? 0) > 0)
          ? {
              readyState: 4,
              videoWidth:
                activeFrame.displayWidth ??
                activeFrame.codedWidth ??
                video?.videoWidth ??
                0,
              videoHeight:
                activeFrame.displayHeight ??
                activeFrame.codedHeight ??
                video?.videoHeight ??
                0,
              paused: localPausedRef.current,
              currentTime: trackFrameSeq * 0.016,
            }
          : video;

      await scheduler.tick({
        video: effectiveVideo,
        localPaused: localPausedRef.current,
        presentedFrames: latestPresentedFrames,
        liveStream: true,
        encodeFrame: async ({ width, height, quality, mimeType }) => {
          if (!active) return null;
          // Take ownership of the newest VideoFrame if available (avoids minimized <video> stall)
          const takenFrame = latestTrackFrame;
          if (takenFrame) {
            latestTrackFrame = null;
          }
          const drawSource: CanvasImageSource | null = takenFrame ?? video;
          if (!drawSource) return null;
          try {
            if (offscreenCanvas && offscreenCtx && useBinaryTransport) {
              if (offscreenCanvas.width !== width || offscreenCanvas.height !== height) {
                offscreenCanvas.width = width;
                offscreenCanvas.height = height;
                offscreenCtx.imageSmoothingEnabled = true;
                offscreenCtx.imageSmoothingQuality =
                  externalMiniBlackWindowMode === 'compact' ? 'medium' : 'high';
              }
              offscreenCtx.drawImage(drawSource, 0, 0, width, height);
              const blob = await offscreenCanvas.convertToBlob({
                type: mimeType,
                quality,
              });
              if (!blob) return null;
              const buf = await blob.arrayBuffer();
              return new Uint8Array(buf);
            }
            if (!ctx) return null;
            if (canvas.width !== width || canvas.height !== height) {
              canvas.width = width;
              canvas.height = height;
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality =
                externalMiniBlackWindowMode === 'compact' ? 'medium' : 'high';
            }
            ctx.drawImage(drawSource, 0, 0, width, height);
            if (useBinaryTransport) {
              return encodeCanvasToBinaryAsync(canvas, mimeType, quality);
            }
            return encodeCanvasToDataUrlAsync(canvas, mimeType, quality);
          } finally {
            if (takenFrame) {
              try {
                takenFrame.close();
              } catch {
                // ignore
              }
            }
          }
        },
        onFrame: (frame, meta) => {
          if (!active) return;
          if (useBinaryTransport && frame instanceof Uint8Array) {
            const currentInterval = Math.max(1, scheduler.getCurrentIntervalMs());
            bridge?.sendElectronMiniBlackFrameBinary?.({
              bytes: frame,
              mimeType: meta.mimeType,
              width: meta.width,
              height: meta.height,
              sourceWidth: meta.sourceWidth,
              sourceHeight: meta.sourceHeight,
              capturedAt: Date.now(),
              encodeMs: meta.encodeMs,
              targetFps: Math.round(1000 / currentInterval),
              sequence: meta.sequence,
            });
          } else if (typeof frame === 'string') {
            bridge?.sendElectronMiniBlackFrame?.(frame);
          }
          const now = Date.now();
          if (now - lastStatsPublishAt >= 1000) {
            lastStatsPublishAt = now;
            setMiniBlackPipelineStats(scheduler.getStats());
            const presentedSnap = presentedTimingTracker.getSnapshot();
            setMiniBlackPresentedTiming(presentedSnap.sampleCount > 0 ? presentedSnap : null);
          }
        },
      });
      if (!active) return;
      if (!fromRvfc) {
        // Subtract encode duration from target interval so ticker sustains full 45–60 FPS
        const remainingMs = Math.max(
          4,
          Math.round(scheduler.getCurrentIntervalMs() - scheduler.getLastEncodeMs()),
        );
        ticker.scheduleNext(remainingMs);
      }
    };

    const disposeAck = bridge?.onElectronMiniBlackFrameAck?.((seq) => {
      if (!active) return;
      scheduler.ackFrame(seq);
      // Immediately drain the newest decoded frame if one arrived while awaiting ACK,
      // eliminating timer-bubble stalls and sustaining full fluid 60 FPS with bounded safety.
      if (pendingFrameWhileAwaitingAck) {
        pendingFrameWhileAwaitingAck = false;
        void pumpFrame(true);
      }
    });
    const disposeReady = bridge?.onElectronMiniBlackReady?.(() => {
      if (!active) return;
      pendingFrameWhileAwaitingAck = false;
      scheduler.resetDeliveryState();
      void pumpFrame(false);
    });

    void pumpFrame(false);
    return () => {
      active = false;
      pendingFrameWhileAwaitingAck = false;
      detachTrackProcessor();
      disposeAck?.();
      disposeReady?.();
      detachRvfc();
      ticker.stop();
      scheduler.dispose();
      presentedTimingTracker.reset();
      if (miniBlackSchedulerRef.current === scheduler) {
        miniBlackSchedulerRef.current = null;
      }
    };
  }, [isElectronMiniBlackActive, applyPreferencesToPublication]);

  useEffect(() => {
    if (desktopOwnsMiniBlack) return;
    if (!canUseMiniBlack || miniPlayerMode !== 'electron-overlay') return;
    window.blackStreamDesktop?.toggleElectronMiniBlack?.({
      active: true,
      title: streamInfo?.title || 'BLACK STREAM',
      hotkeyLabel: shortcutMap?.miniBlackToggle?.label || 'F9',
      muted,
      volume,
    });
  }, [
    desktopOwnsMiniBlack,
    canUseMiniBlack,
    miniPlayerMode,
    streamInfo?.title,
    shortcutMap?.miniBlackToggle?.label,
    muted,
    volume,
  ]);

  // Proactive 50-minute Supabase auth + TURN & signaling token refresh while watching a P2P stream
  // (keeps 1-hour Supabase JWTs and 4-6h TURN/signaling credentials continuously fresh on 2h-4h+ streams)
  useEffect(() => {
    if (activeTransport !== 'p2p' || connectionState !== ConnectionState.Connected) {
      return undefined;
    }
    const FIFTY_MINUTES_MS = 50 * 60 * 1000;
    let cancelled = false;

    const stopRefresh = createBackgroundSafeInterval(() => {
      if (cancelled || !p2pSessionRef.current) return;
      void refreshStreamIceCredentials({
        roomName,
        streamMode,
        peerId: viewerIdentityRef.current ?? undefined,
      })
        .then((res) => {
          if (cancelled || !res || !p2pSessionRef.current) return;
          p2pSessionRef.current.refreshIceServers(
            res.iceServers as RTCIceServer[],
            res.signalingToken,
          );
        })
        .catch(() => {
          // Non-fatal: active media stays alive and reconnect path will retry if needed
        });
    }, FIFTY_MINUTES_MS);

    return () => {
      cancelled = true;
      stopRefresh();
    };
  }, [activeTransport, connectionState, roomName, streamMode]);

  // Read real WebRTC + playback telemetry in background and run independent per-viewer adaptation
  useEffect(() => {
    const timer = window.setInterval(async () => {
      const track = videoTrackRef.current;
      const aTrack = audioTrackRef.current;

      try {
        if (p2pSessionRef.current) {
          const session = p2pSessionRef.current;
          const p2pSnap = await session.collectTelemetry();
          if (session !== p2pSessionRef.current || track !== videoTrackRef.current) return;
          setP2pTelemetry(p2pSnap);
        }

        if (!track && !aTrack) return;

        let nextAudioTelemetry = viewerAudioStatsRef.current;
        if (aTrack) {
          const audioRes = await collectViewerAudioTelemetry({
            audioTrack: aTrack as RemoteAudioTrack,
            audioEl: audioElRef.current,
            volume: volumeRef.current,
            muted: mutedRef.current,
            prevSnapshot: viewerAudioPrevRef.current,
          });
          viewerAudioPrevRef.current = audioRes.nextSnapshot;
          nextAudioTelemetry = audioRes.telemetry;
          viewerAudioStatsRef.current = audioRes.telemetry;
          setViewerAudioStats(audioRes.telemetry);
        }

        if (!track) return;

        const stats = await track.getRTCStatsReport();
        if (!stats) return;

        const { telemetry } = adaptiveControllerRef.current.ingestTelemetry({
          report: stats,
          videoEl: videoElRef.current,
          rvfcFramesCount:
            typeof HTMLVideoElement !== 'undefined' &&
            typeof HTMLVideoElement.prototype.requestVideoFrameCallback ===
              'function'
              ? rvfcFramesRef.current
              : null,
          publication: videoPubRef.current,
          videoTrack: track,
          audioTrack: aTrack,
          autoQualityEnabled: selectedQualityRef.current === 'auto',
          autoFpsEnabled: selectedFpsRef.current === 'auto',
          connectionQuality: connectionQualityRef.current,
          stageWidth: stageSizeRef.current.width,
          stageHeight: stageSizeRef.current.height,
          devicePixelRatio:
            typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
          isFullscreen: isFullscreenRef.current,
          sourceMaxFps: getSourceMaxFps(streamInfoRef.current),
          decodeCaps: decodeCapsRef.current,
          audioJitterMs: nextAudioTelemetry?.jitterMs ?? null,
          audioLossRate: nextAudioTelemetry?.packetLossRate ?? null,
          audioConcealedRatio: nextAudioTelemetry?.concealedRatio ?? null,
        });

        if (telemetry) {
          internalTelemetryRef.current = telemetry;
          const now = Date.now();
          const latestCaps = inspectPublicationCapabilities(videoPubRef.current);
          setPubCaps((prev) => {
            if (
              getPublicationCapabilitiesSignature(prev) ===
              getPublicationCapabilitiesSignature(latestCaps)
            ) {
              return prev;
            }
            return latestCaps;
          });

          const effectiveFps =
            telemetry.renderedFps ??
            telemetry.decodedFps ??
            telemetry.receivedFps;

          // Synchronized A/V adaptive jitter buffer:
          // - Desktop Windows: ultra-low-latency (~18-26 ms on clean network)
          // - Desktop Web: low-latency (~28-45 ms)
          // - Mobile Web: smooth mobile floor (~55-85 ms) absorbing MediaCodec pipelined
          //   decode latency + Wi-Fi/cellular jitter without frame starvation or A/V drift.
          const isDesktopRuntime = isDesktopWindowsAudioEnhancedRuntime();
          const viewerPlaybackPlan = buildViewerPlaybackOptimizationPlan({
            userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
            isElectron: isDesktopRuntime,
          });
          const isMobileWebViewer = viewerPlaybackPlan.deviceClass === 'mobile-web';
          if (p2pSessionRef.current) {
            const bufferDecision = computeDesktopReceiverTargetBufferMs({
              jitterMs: telemetry.jitterMs,
              lossRate: telemetry.lossRate,
              freezeDelta: telemetry.freezeDelta,
              fps: effectiveFps ?? getSourceMaxFps(streamInfoRef.current),
              previousTargetMs: desktopTargetBufferMsRef.current,
              preferUltraLowLatency: isDesktopRuntime,
              isMobileWeb: isMobileWebViewer,
            });
            desktopTargetBufferMsRef.current = bufferDecision.targetMs;
            applySyncPlayoutDelay(
              track,
              aTrack,
              bufferDecision.playoutDelaySeconds,
            );
          } else if (isMobileWebViewer) {
            // Apply safe mobile <video> attributes & receiver playout hints on SFU playback too
            tuneReceiverAndVideoForLowLatency60Fps({
              videoEl: videoElRef.current,
              plan: viewerPlaybackPlan,
            });
          }

          const currentSourceMaxH = getSourceMaxHeight(
            streamInfoRef.current,
            videoPubRef.current,
          );
          const currentSourceMaxFps = Math.max(
            getSourceMaxFps(streamInfoRef.current),
            telemetry.receivedFps ?? 0,
            telemetry.decodedFps ?? 0,
            effectiveFps ?? 0,
          );

          // Black Viewer Layer Recovery: prevent getting stuck on 720p after startup BWE ramp-up
          // when viewer selected 1080p/2K (or Auto on large viewport) and network/decoder are healthy
          if (videoPubRef.current && videoPubRef.current.isSubscribed) {
            const effectiveCssW = externalMiniBlackActiveRef.current
              ? Math.max(stageSizeRef.current.width || 0, 1280)
              : stageSizeRef.current.width || null;
            const effectiveCssH = externalMiniBlackActiveRef.current
              ? Math.max(stageSizeRef.current.height || 0, 720)
              : stageSizeRef.current.height || null;
            const recoveryDecision = layerRecoveryControllerRef.current.evaluate({
              selectedQuality: selectedQualityRef.current,
              pubCaps: latestCaps,
              sourceMaxHeight: currentSourceMaxH,
              telemetry,
              playerCssWidth: effectiveCssW,
              playerCssHeight: effectiveCssH,
              now,
            });
            if (recoveryDecision.shouldReassert) {
              try {
                videoPubRef.current.setVideoQuality(recoveryDecision.targetQuality);
                if (
                  recoveryDecision.targetDimensions &&
                  typeof videoPubRef.current.setVideoDimensions === 'function'
                ) {
                  videoPubRef.current.setVideoDimensions(
                    recoveryDecision.targetDimensions,
                  );
                }
              } catch {
                // Ignore unsupported publication preference call
              }
            }
          }

          const viewerNetEval = blackNetworkEngineRef.current.evaluate({
            rttMs: null,
            jitterMs: telemetry.jitterMs,
            packetLossRate: telemetry.lossRate,
            availableIncomingBitrateBps: telemetry.availableIncomingBitrateBps,
            transport: p2pSessionRef.current ? 'p2p' : 'livekit',
            now,
          });
          const originDiag = streamInfoRef.current?.originDiagnostics ?? null;
          const universalDiagnosis = diagnoseUniversalViewerDelivery({
            selectedQuality: selectedQualityRef.current,
            selectedFps: selectedFpsRef.current,
            sourceMaxHeight: currentSourceMaxH,
            sourceMaxFps: (getSourceMaxFps(streamInfoRef.current) || 60) as
              | 30
              | 60
              | 90
              | 120,
            originEncodedHeight: originDiag?.encodedHeight ?? null,
            originCaptureHeight: originDiag?.sourceHeight ?? null,
            originEncodeFps: originDiag?.encodeFps ?? null,
            telemetry,
          });
          const requestedQualityTier =
            selectedQualityRef.current !== 'auto'
              ? selectedQualityRef.current
              : streamInfoRef.current?.quality ?? '1080p';
          const requestedFpsTier =
            selectedFpsRef.current !== 'auto'
              ? selectedFpsRef.current
              : streamInfoRef.current?.fps ?? 60;
          const viewerHwProfile = decodeCapsRef.current
            ? buildBlackHardwareProfileFromReport({
                detectedAt: decodeCapsRef.current.detectedAt,
                gpu: decodeCapsRef.current.gpu,
                availableSenderCodecs: [],
                availableReceiverCodecs: decodeCapsRef.current.availableReceiverCodecs,
                codecs: [],
                encodeHardwareSupported: null,
                decodeHardwareSupported: decodeCapsRef.current.decodeHardwareSupported,
                preferredHardwareCodec: null,
              })
            : null;
          const publishedTopLayer =
            latestCaps.layers.length > 0
              ? latestCaps.layers[latestCaps.layers.length - 1]
              : null;
          const renderedW =
            videoElRef.current && videoElRef.current.videoWidth > 0
              ? videoElRef.current.videoWidth
              : null;
          const renderedH =
            videoElRef.current && videoElRef.current.videoHeight > 0
              ? videoElRef.current.videoHeight
              : null;
          const viewerEngineSnap = buildViewerUniversalSnapshot({
            updatedAt: now,
            transport: p2pSessionRef.current ? 'p2p' : 'livekit',
            roomName,
            requestedQuality: requestedQualityTier,
            targetFps: requestedFpsTier,
            hardware: viewerHwProfile,
            telemetry,
            network: viewerNetEval,
            diagnosis: universalDiagnosis,
            originCaptured: {
              width: originDiag?.sourceWidth ?? null,
              height: originDiag?.sourceHeight ?? null,
            },
            originEncoded: {
              width: originDiag?.encodedWidth ?? null,
              height: originDiag?.encodedHeight ?? null,
            },
            publishedMax: {
              width: publishedTopLayer?.width ?? latestCaps.sourceWidth,
              height: publishedTopLayer?.height ?? latestCaps.sourceHeight,
            },
            rendered: {
              width: renderedW,
              height: renderedH,
            },
            originCaptureFps: originDiag?.mediaSourceFps ?? null,
            originTrackSettingsFps: originDiag?.trackSettingsFps ?? null,
            originEncodeFps: originDiag?.encodeFps ?? null,
            originSentFps: originDiag?.sentFps ?? null,
            originEncodeTimeMs: originDiag?.encodeTimeMs ?? null,
            originFramesDropped: originDiag?.framesDropped ?? null,
            originBitrateBps: originDiag?.bitrateBps ?? null,
            originCodec: originDiag?.codec ?? null,
            originEncoderImplementation: originDiag?.encoderImplementation ?? null,
            originEncoderMode: originDiag?.encoderMode ?? 'unknown',
            originQualityLimitationReason:
              originDiag?.qualityLimitationReason ?? null,
            continuity: continuityGuardRef.current.getTelemetrySummary(
              !endedReasonRef.current &&
                !requiresCodePromptRef.current &&
                !localPausedRef.current,
              now,
            ),
          });

          updateViewerDiagnostics({
            updatedAt: now,
            roomName,
            selectedQuality: selectedQualityRef.current,
            selectedFps: selectedFpsRef.current,
            decodeCapabilities: decodeCapsRef.current,
            telemetry,
            audioTelemetry: nextAudioTelemetry,
            videoRecoveryEvents: videoRecoveryEventsRef.current,
            blackEngine: viewerEngineSnap,
          });

          setLimitationNotice(
            diagnoseViewerPlaybackLimitation({
              selectedQuality: selectedQualityRef.current,
              selectedFps: selectedFpsRef.current,
              sourceMaxHeight: currentSourceMaxH,
              sourceMaxFps: currentSourceMaxFps,
              pubCaps: latestCaps,
              telemetry,
              originDiagnostics: streamInfoRef.current?.originDiagnostics ?? null,
            }),
          );

          const nextLayerLabel = inferActiveLayerLabel(
            telemetry.receivedHeight,
            latestCaps,
          );

          setReceivedStats((prev) => {
            if (
              prev.width === telemetry.receivedWidth &&
              prev.height === telemetry.receivedHeight &&
              prev.fps === effectiveFps &&
              prev.receivedFps === telemetry.receivedFps &&
              prev.decodedFps === telemetry.decodedFps &&
              prev.renderedFps === telemetry.renderedFps &&
              prev.bitrateBps === telemetry.receivedBitrateBps &&
              prev.availableIncomingBitrateBps ===
                telemetry.availableIncomingBitrateBps &&
              prev.lossRate === telemetry.lossRate &&
              prev.framesDroppedTotal === telemetry.framesDroppedTotal &&
              prev.packetsDiscardedTotal === telemetry.packetsDiscardedTotal &&
              prev.codec === telemetry.codec &&
              prev.decoderMode === telemetry.decoderMode &&
              prev.decoderImplementation === telemetry.decoderImplementation &&
              prev.layerLabel === nextLayerLabel &&
              prev.decodeTimeMs === telemetry.decodeTimeMs &&
              prev.jitterMs === telemetry.jitterMs &&
              prev.jitterBufferMs === telemetry.jitterBufferMs &&
              prev.targetBufferMs === desktopTargetBufferMsRef.current
            ) {
              return prev;
            }
            return {
              width: telemetry.receivedWidth,
              height: telemetry.receivedHeight,
              fps: effectiveFps,
              receivedFps: telemetry.receivedFps,
              decodedFps: telemetry.decodedFps,
              renderedFps: telemetry.renderedFps,
              bitrateBps: telemetry.receivedBitrateBps,
              availableIncomingBitrateBps:
                telemetry.availableIncomingBitrateBps,
              lossRate: telemetry.lossRate,
              framesDroppedTotal: telemetry.framesDroppedTotal,
              packetsDiscardedTotal: telemetry.packetsDiscardedTotal,
              codec: telemetry.codec,
              decoderMode: telemetry.decoderMode,
              decoderImplementation: telemetry.decoderImplementation,
              layerLabel: nextLayerLabel,
              decodeTimeMs: telemetry.decodeTimeMs,
              jitterMs: telemetry.jitterMs,
              jitterBufferMs: telemetry.jitterBufferMs,
              targetBufferMs: desktopTargetBufferMsRef.current,
            };
          });
        }
      } catch {
        // Ignore transient getStats error
      }
    }, 1500);

    return () => {
      window.clearInterval(timer);
      updateViewerDiagnostics(null);
    };
  }, [roomName]);

  // Sync fullscreen state
  useEffect(() => {
    function handleFsChange() {
      const fsEl =
        document.fullscreenElement ||
        (document as unknown as { webkitFullscreenElement?: Element })
          .webkitFullscreenElement;
      setIsFullscreen(Boolean(fsEl));
    }

    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('webkitfullscreenchange', handleFsChange);
    };
  }, []);

  const handleToggleFullscreen = useCallback(async () => {
    const el = stageWrapperRef.current as
      | (HTMLDivElement & {
          webkitRequestFullscreen?: () => Promise<void> | void;
        })
      | null;
    if (!el) return;

    const doc = document as Document & {
      webkitExitFullscreen?: () => Promise<void> | void;
    };

    try {
      if (!isFullscreenRef.current) {
        if (el.requestFullscreen) {
          await el.requestFullscreen();
        } else if (el.webkitRequestFullscreen) {
          el.webkitRequestFullscreen();
        }
      } else {
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        } else if (doc.webkitExitFullscreen) {
          doc.webkitExitFullscreen();
        }
      }
    } catch {
      // Ignore fullscreen denial
    }
  }, []);

  const handleCloseMiniPlayer = useCallback(async () => {
    if (miniPlayerModeRef.current === 'electron-overlay') {
      window.blackStreamDesktop?.toggleElectronMiniBlack?.({ active: false });
    }

    if (docPipWindowRef.current && !docPipWindowRef.current.closed) {
      try {
        docPipWindowRef.current.close();
      } catch {
        // ignore
      }
    }
    docPipWindowRef.current = null;
    docPipVideoElRef.current = null;
    setDocPipContainer(null);

    if (typeof document !== 'undefined' && document.pictureInPictureElement) {
      try {
        await document.exitPictureInPicture();
      } catch {
        // ignore
      }
    }
    setMiniPlayerMode('none');

    const pub = videoPubRef.current;
    if (pub && pub.isSubscribed) {
      if (!pub.isEnabled) {
        pub.setEnabled(true);
      }
      applyPreferencesToPublication(
        pub,
        selectedQualityRef.current,
        selectedFpsRef.current,
      );
    }
    const videoEl = videoElRef.current;
    if (
      !isMediaStreamTrackAttachedToElement(
        videoEl,
        videoTrackRef.current?.mediaStreamTrack,
      )
    ) {
      setVideoRecoveryTrigger((n) => n + 1);
    }
    if (videoEl && videoEl.paused && !localPausedRef.current) {
      videoEl.play().catch(() => {});
    }

    if (wasFullscreenBeforeMiniRef.current) {
      wasFullscreenBeforeMiniRef.current = false;
      const stageEl = stageWrapperRef.current as
        | (HTMLDivElement & {
            webkitRequestFullscreen?: () => Promise<void> | void;
          })
        | null;
      if (stageEl && !document.fullscreenElement) {
        try {
          if (stageEl.requestFullscreen) {
            await stageEl.requestFullscreen();
          } else if (stageEl.webkitRequestFullscreen) {
            stageEl.webkitRequestFullscreen();
          }
        } catch {
          // Browsers may restrict fullscreen without direct user gesture
        }
      }
    }
  }, [applyPreferencesToPublication]);

  const handleToggleMiniPlayer = useCallback(
    async (_options?: { preferElectronOverlay?: boolean }) => {
      // STRICT DESKTOP ISOLATION: Mini Tela (F9) is exclusively for Desktop Windows.
      if (!getPlatformCapabilities().supportsMiniBlack) {
        return;
      }

      if (miniPlayerModeRef.current !== 'none') {
        await handleCloseMiniPlayer();
        return;
      }

      // If legacy Electron Mini Tela window is currently open externally, close it via host callback.
      if (externalMiniBlackActiveRef.current && onRequestToggleDesktopMiniBlack) {
        onRequestToggleDesktopMiniBlack();
        return;
      }

      const track = videoTrackRef.current;
      const videoEl = videoElRef.current;
      if (!track && !videoEl) {
        // No active video track yet — fall back to Electron launcher/friends Mini Tela if available
        if (onRequestToggleDesktopMiniBlack) {
          onRequestToggleDesktopMiniBlack();
        }
        return;
      }

      const currentlyFullscreen = Boolean(
        document.fullscreenElement ||
          (document as unknown as { webkitFullscreenElement?: Element })
            .webkitFullscreenElement,
      );
      wasFullscreenBeforeMiniRef.current = currentlyFullscreen;

      const canElectronMiniBlack = Boolean(
        window.blackStreamDesktop?.toggleElectronMiniBlack,
      );
      const hasUserActivation =
        typeof navigator !== 'undefined' &&
        Boolean(
          (navigator as Navigator & { userActivation?: { isActive?: boolean } })
            .userActivation?.isActive,
        );

      // Helper to mount the zero-re-encode floating PiP React portal into either
      // Chrome Document Picture-in-Picture OR Electron's native frameless child window
      // (both share the exact same live WebRTC MediaStreamTrack with ZERO JPEG/IPC copying).
      const attachZeroCopyPipWindow = (pipWin: DocumentPiPWindowLike): boolean => {
        try {
          docPipWindowRef.current = pipWin;
          const doc = pipWin.document;
          doc.title = 'BLACK STREAM — Mini Tela';
          copyStylesIntoPiPWindow(doc);
          doc.body.className =
            'bg-[#060608] text-[#F7F7F8] antialiased m-0 overflow-hidden select-none';

          const mount = doc.createElement('div');
          mount.className = 'h-screen w-screen overflow-hidden';
          doc.body.innerHTML = '';
          doc.body.appendChild(mount);

          doc.addEventListener('keydown', (ev: KeyboardEvent) => {
            if (isEditableKeyboardTarget(ev.target)) return;
            const toggleBinding = shortcutMapRef.current?.miniBlackToggle;
            const playPauseBinding = shortcutMapRef.current?.playerPlayPause;
            const muteBinding = shortcutMapRef.current?.playerMuteToggle;

            const matchesReturnOrClose =
              toggleBinding ? matchesShortcutBinding(ev, toggleBinding) : ev.key === 'F9';

            if (matchesReturnOrClose) {
              ev.preventDefault();
              void handleCloseMiniPlayer();
              try {
                window.focus();
              } catch {
                // ignore
              }
              return;
            }

            if (playPauseBinding && matchesShortcutBinding(ev, playPauseBinding)) {
              ev.preventDefault();
              pipKeyActionsRef.current.togglePlayPause();
              return;
            }

            if (muteBinding && matchesShortcutBinding(ev, muteBinding)) {
              ev.preventDefault();
              pipKeyActionsRef.current.toggleMute();
            }
          });

          const onPipClosed = () => {
            if (docPipWindowRef.current !== pipWin) return;
            docPipWindowRef.current = null;
            docPipVideoElRef.current = null;
            setDocPipContainer(null);
            setMiniBlackPresentedTiming(null);
            setMiniPlayerMode('none');
          };
          pipWin.addEventListener('pagehide', onPipClosed);
          pipWin.addEventListener('beforeunload', onPipClosed);

          setDocPipContainer(mount);
          setMiniPlayerMode('document-pip');
          return true;
        } catch {
          try {
            if (!pipWin.closed) pipWin.close();
          } catch {
            // ignore
          }
          docPipWindowRef.current = null;
          docPipVideoElRef.current = null;
          setDocPipContainer(null);
          return false;
        }
      };

      // Tier 1 (Desktop Windows Real Zero-Re-Encode Picture-in-Picture):
      // 1a. Try Electron's native always-on-top zero-throttling child PiP window first when running
      //     in Electron Desktop (works both on button click AND global F9 hotkey while in-game!).
      // 1b. Try Chrome Document Picture-in-Picture API when available and user-activated.
      if (track) {
        if (currentlyFullscreen && document.exitFullscreen) {
          void document.exitFullscreen().catch(() => {});
        }

        if (canElectronMiniBlack && typeof window.open === 'function') {
          try {
            const electronPipWin = window.open(
              'about:blank',
              'blackstream-mini-tela',
              'width=480,height=310,resizable=yes',
            ) as unknown as DocumentPiPWindowLike | null;
            if (electronPipWin && !electronPipWin.closed && electronPipWin.document) {
              if (attachZeroCopyPipWindow(electronPipWin)) {
                return;
              }
            }
          } catch {
            // Fall through to Document PiP / Electron overlay fallback
          }
        }

        const docPipApi = hasUserActivation ? getDocumentPiPApi() : null;
        if (docPipApi) {
          let pipWin: DocumentPiPWindowLike | null = null;
          try {
            pipWin = await docPipApi.requestWindow({ width: 480, height: 310 });
            if (pipWin && attachZeroCopyPipWindow(pipWin)) {
              return;
            }
          } catch {
            if (pipWin && !pipWin.closed) {
              try {
                pipWin.close();
              } catch {
                // ignore
              }
            }
            docPipWindowRef.current = null;
            docPipVideoElRef.current = null;
            setDocPipContainer(null);
          }
        }
      }

      if (currentlyFullscreen && document.exitFullscreen) {
        try {
          await document.exitFullscreen();
        } catch {
          // Ignore fullscreen exit refusal
        }
      }

      // Tier 2 (Fallback ONLY if zero-copy PiP window could not be created): Electron IPC overlay
      if (onRequestToggleDesktopMiniBlack) {
        onRequestToggleDesktopMiniBlack();
        return;
      }
      if (canElectronMiniBlack) {
        window.blackStreamDesktop?.toggleElectronMiniBlack?.({
          active: true,
          title: streamInfoRef.current?.title || 'BLACK STREAM',
          hotkeyLabel: shortcutMapRef.current?.miniBlackToggle?.label || 'F9',
          muted: mutedRef.current,
          volume: volumeRef.current,
        });
        setMiniPlayerMode('electron-overlay');
        return;
      }

      // Tier 3: Native Video Picture-in-Picture
      if (
        videoEl &&
        typeof videoEl.requestPictureInPicture === 'function' &&
        document.pictureInPictureEnabled !== false
      ) {
        try {
          await videoEl.requestPictureInPicture();
          setMiniPlayerMode('video-pip');
          return;
        } catch {
          // Fall through to in-app floating Mini Black
        }
      }

      // Tier 4: In-app draggable & resizable Mini Black
      setMiniPlayerMode('in-app');
    },
    [handleCloseMiniPlayer, onRequestToggleDesktopMiniBlack],
  );

  const miniBlackCommandHandlersRef = useRef<{
    togglePlayPause: () => void;
    toggleMute: () => void;
    unlockAudio: () => void;
    selectQuality: (choice: ViewerQualityChoice) => void;
    isQualityAvailable: (choice: ViewerQualityChoice) => boolean;
    safeReconnect: () => void;
  }>({
    togglePlayPause: () => {},
    toggleMute: () => {},
    unlockAudio: () => {},
    selectQuality: () => {},
    isQualityAvailable: () => false,
    safeReconnect: () => {},
  });

  // Listen for real Electron Mini Black window playback control commands
  useEffect(() => {
    const bridge = window.blackStreamDesktop;
    if (!bridge?.onElectronMiniBlackCommand) return undefined;
    return bridge.onElectronMiniBlackCommand((cmd) => {
      if (!cmd || typeof cmd.type !== 'string') return;
      if (cmd.type === 'toggle-play-pause') {
        miniBlackCommandHandlersRef.current.togglePlayPause();
      } else if (cmd.type === 'toggle-mute') {
        miniBlackCommandHandlersRef.current.toggleMute();
      } else if (cmd.type === 'set-volume') {
        const nextVol = Math.max(0, Math.min(1, Number(cmd.payload ?? 1)));
        setVolume(nextVol);
        if (nextVol > 0) setMuted(false);
      } else if (cmd.type === 'unlock-audio') {
        miniBlackCommandHandlersRef.current.unlockAudio();
      } else if (cmd.type === 'set-quality') {
        const requested = String(cmd.payload ?? '') as ViewerQualityChoice;
        if (
          (requested === 'auto' ||
            requested === '480p' ||
            requested === '720p' ||
            requested === '1080p' ||
            requested === '1440p' ||
            requested === '2160p') &&
          miniBlackCommandHandlersRef.current.isQualityAvailable(requested)
        ) {
          miniBlackCommandHandlersRef.current.selectQuality(requested);
        }
      } else if (cmd.type === 'safe-reconnect') {
        miniBlackCommandHandlersRef.current.safeReconnect();
      } else if (
        !desktopOwnsMiniBlack &&
        (cmd.type === 'return-focus' || cmd.type === 'close')
      ) {
        void handleCloseMiniPlayer();
      }
    });
  }, [desktopOwnsMiniBlack, handleCloseMiniPlayer]);

  const handleUnlockAudio = useCallback(async () => {
    const room = roomRef.current;
    if (!room) {
      setCanPlaybackAudio(true);
      setMuted(false);
      setAudioUnlockTrigger((n) => n + 1);
      audioElRef.current?.play().catch(() => {});
      return;
    }
    try {
      await room.startAudio();
      setCanPlaybackAudio(room.canPlaybackAudio);
      setMuted(false);
      setAudioUnlockTrigger((n) => n + 1);
    } catch {
      setAudioUnlockTrigger((n) => n + 1);
    }
  }, []);

  const handleToggleLocalPlayPause = useCallback(() => {
    if (requiresCodePromptRef.current || endedReasonRef.current) return;
    const videoEl = videoElRef.current;
    const audioEl = audioElRef.current;
    const nextPaused = !localPausedRef.current;
    localPausedRef.current = nextPaused;
    setLocalPaused(nextPaused);

    if (nextPaused) {
      try {
        videoEl?.pause();
      } catch {
        // ignore
      }
      try {
        audioEl?.pause();
      } catch {
        // ignore
      }
    } else {
      videoEl?.play().catch(() => {});
      if (!mutedRef.current) {
        audioEl?.play().catch(() => {});
      }
    }
  }, []);

  const handleToggleMuteAction = useCallback(() => {
    if (requiresCodePromptRef.current || endedReasonRef.current) return;
    if (!canPlaybackAudio) {
      void handleUnlockAudio();
      return;
    }
    const willUnmute = mutedRef.current;
    setMuted((m) => !m);
    if (willUnmute) {
      const audioEl = audioElRef.current;
      if (audioEl) {
        audioEl.muted = false;
        audioEl.play().catch(() => {
          setCanPlaybackAudio(false);
        });
      }
      setAudioUnlockTrigger((n) => n + 1);
    }
  }, [canPlaybackAudio, handleUnlockAudio]);

  pipKeyActionsRef.current = {
    togglePlayPause: handleToggleLocalPlayPause,
    toggleMute: handleToggleMuteAction,
  };

  const handleToggleTheaterMode = useCallback(() => {
    if (requiresCodePromptRef.current || endedReasonRef.current) return;
    setTheaterMode((prev) => !prev);
  }, []);

  const handleToggleControlsVisibility = useCallback(() => {
    if (requiresCodePromptRef.current || endedReasonRef.current) return;
    setControlsHidden((prev) => !prev);
  }, []);

  const handleSafeReconnect = useCallback(() => {
    if (requiresCodePromptRef.current || endedReasonRef.current) return;
    if (connectionStateRef.current === ConnectionState.Connecting) return;
    localPausedRef.current = false;
    setLocalPaused(false);
    setHostTemporarilyOffline(false);
    p2pReconnectAttemptsRef.current = 0;
    if (p2pReconnectTimerRef.current !== null) {
      window.clearTimeout(p2pReconnectTimerRef.current);
      p2pReconnectTimerRef.current = null;
    }
    setP2pReconnectNotice(null);
    stalledSinceRef.current = null;
    recoveryAttemptCountRef.current = 0;
    setReconnectNonce((n) => n + 1);
  }, []);

  const handleAdjustPlayerScale = useCallback((direction: 'up' | 'down') => {
    if (requiresCodePromptRef.current || endedReasonRef.current) return;
    setPlayerScalePercent((prev) => {
      const idx = PLAYER_SCALE_STEPS.indexOf(prev);
      const safeIdx = idx === -1 ? 2 : idx;
      const nextIdx =
        direction === 'up'
          ? Math.min(PLAYER_SCALE_STEPS.length - 1, safeIdx + 1)
          : Math.max(0, safeIdx - 1);
      return PLAYER_SCALE_STEPS[nextIdx];
    });
  }, []);

  const handleResetPlayerView = useCallback(() => {
    setTheaterMode(false);
    setControlsHidden(false);
    setPlayerScalePercent(100);
    if (localPausedRef.current) {
      localPausedRef.current = false;
      setLocalPaused(false);
      videoElRef.current?.play().catch(() => {});
      if (!mutedRef.current) {
        audioElRef.current?.play().catch(() => {});
      }
    }
    if (miniPlayerModeRef.current !== 'none') {
      void handleCloseMiniPlayer();
    }
    if (document.fullscreenElement && document.exitFullscreen) {
      void document.exitFullscreen().catch(() => {});
    }
  }, [handleCloseMiniPlayer]);

  useEffect(() => {
    if (!onRegisterShortcutHandlers) return;
    onRegisterShortcutHandlers({
      ...(canUseMiniBlack
        ? {
            miniBlackToggle: () => {
              if (requiresCodePromptRef.current || endedReasonRef.current) return;
              if (!videoTrackRef.current && miniPlayerModeRef.current === 'none') return;
              const isDesktop = Boolean(
                window.blackStreamDesktop?.toggleElectronMiniBlack,
              );
              void handleToggleMiniPlayer({ preferElectronOverlay: isDesktop });
            },
          }
        : {}),
      playerPlayPause: handleToggleLocalPlayPause,
      playerMuteToggle: handleToggleMuteAction,
      playerFullscreenToggle: () => {
        if (requiresCodePromptRef.current || endedReasonRef.current) return;
        void handleToggleFullscreen();
      },
    });
    return () => {
      onRegisterShortcutHandlers({});
    };
  }, [
    canUseMiniBlack,
    onRegisterShortcutHandlers,
    handleToggleMiniPlayer,
    handleCloseMiniPlayer,
    handleToggleLocalPlayPause,
    handleToggleMuteAction,
    handleToggleFullscreen,
  ]);

  const sourceMaxHeight = getSourceMaxHeight(streamInfo, videoPub);
  const sourceMaxFps = getSourceMaxFps(streamInfo);

  const isQualityAvailable = (choice: ViewerQualityChoice): boolean =>
    evaluateViewerQualityAvailability({
      choice,
      pubCaps,
      sourceMaxHeight,
      hasVideoPub: Boolean(videoPub),
      receivedHeight: receivedStats.height,
      originEncodedHeight: streamInfo?.originDiagnostics?.encodedHeight ?? null,
    });

  const activeDeliveryState = evaluateViewerActiveDeliveryState({
    selectedQuality,
    selectedFps,
    receivedHeight: receivedStats.height,
    receivedFps: receivedStats.fps,
  });

  const isFpsAvailable = (choice: ViewerFpsChoice): boolean => {
    if (choice === 'auto' || choice === 30) return true;
    if (choice === 60) return sourceMaxFps >= 48;
    if (choice === 90) return sourceMaxFps >= 75;
    if (choice === 120) return sourceMaxFps >= 105;
    return true;
  };

  const unavailableQualities = QUALITY_OPTIONS.filter(
    (opt) => !isQualityAvailable(opt.value),
  ).map((opt) => opt.label);
  const hasUnavailableQuality = unavailableQualities.length > 0;
  const hasUnavailableFps =
    !isFpsAvailable(60) || !isFpsAvailable(90);

  const connStatus = getConnectionLabel(connectionState, connectionQuality);
  const selectedQualityLabel =
    selectedQuality === 'auto'
      ? 'Automático'
      : selectedQuality === '2160p'
        ? '4K'
        : selectedQuality === '1440p'
          ? '2K'
          : selectedQuality;
  const selectedFpsLabel =
    selectedFps === 'auto' ? 'Automático' : `${selectedFps} FPS`;

  const availablePiPQualities = QUALITY_OPTIONS.filter((opt) =>
    isQualityAvailable(opt.value),
  );

  miniBlackCommandHandlersRef.current = {
    togglePlayPause: handleToggleLocalPlayPause,
    toggleMute: handleToggleMuteAction,
    unlockAudio: () => {
      void handleUnlockAudio();
    },
    selectQuality: handleSelectQuality,
    isQualityAvailable,
    safeReconnect: handleSafeReconnect,
  };

  const availablePiPQualitiesSignature = availablePiPQualities
    .map((opt) => `${opt.value}:${opt.label}`)
    .join('|');
  const miniBlackResolutionText =
    receivedStats.width && receivedStats.height
      ? `${receivedStats.width}×${receivedStats.height}`
      : streamInfo?.actualHeight
        ? `${streamInfo.actualHeight}p`
        : '--';
  const miniBlackFpsText =
    miniBlackPresentedTiming?.presentedFps && miniBlackPresentedTiming.presentedFps > 0
      ? `${Math.round(miniBlackPresentedTiming.presentedFps)} FPS`
      : receivedStats.fps && receivedStats.fps > 0
        ? `${Math.round(receivedStats.fps)} FPS`
        : streamInfo?.actualFps
          ? `${Math.round(streamInfo.actualFps)} FPS`
          : '--';
  const miniBlackIsReconnecting =
    connectionState === ConnectionState.Reconnecting ||
    isRecoveringVideo ||
    hostTemporarilyOffline ||
    Boolean(p2pReconnectNotice);
  const miniBlackConnectionState: MiniBlackPlaybackSnapshot['connectionState'] =
    endedReason
      ? 'ended'
      : miniBlackIsReconnecting
        ? 'reconnecting'
        : connectionState === ConnectionState.Connected
          ? 'connected'
          : connectionState === ConnectionState.Connecting
            ? 'connecting'
            : 'disconnected';

  useEffect(() => {
    if (!onMiniBlackPlaybackStateChange) return;
    onMiniBlackPlaybackStateChange({
      roomName,
      title: streamInfo?.title || 'BLACK STREAM',
      hostName: streamInfo?.hostName || null,
      muted,
      volume,
      localPaused,
      canPlaybackAudio,
      hasAudioTrack: Boolean(audioTrack),
      selectedQuality,
      availableQualities: availablePiPQualities,
      resolutionText: miniBlackResolutionText,
      fpsText: miniBlackFpsText,
      connectionState: miniBlackConnectionState,
      connectionLabel: connStatus.label,
      isReconnecting: miniBlackIsReconnecting,
      endedReason,
    });
  }, [
    onMiniBlackPlaybackStateChange,
    roomName,
    streamInfo?.title,
    streamInfo?.hostName,
    muted,
    volume,
    localPaused,
    canPlaybackAudio,
    audioTrack,
    selectedQuality,
    availablePiPQualitiesSignature,
    miniBlackResolutionText,
    miniBlackFpsText,
    miniBlackConnectionState,
    connStatus.label,
    miniBlackIsReconnecting,
    endedReason,
  ]);
  const stageContainerStyle =
    !theaterMode && !isFullscreen && playerScalePercent !== 100
      ? {
          width: `${Math.round(1024 * (playerScalePercent / 100))}px`,
          maxWidth: '100%',
        }
      : undefined;

  const videoElNow = videoElRef.current;
  const videoRenderingHealthyNow = Boolean(
    videoTrack &&
      videoElNow &&
      videoElNow.videoWidth > 0 &&
      videoElNow.videoHeight > 0 &&
      videoElNow.readyState >= 2 &&
      !videoElNow.paused,
  );
  const continuityDisplay = continuityGuardRef.current.evaluateDisplayState({
    hasLiveVideoTrack: Boolean(videoTrack),
    videoRenderingHealthy: videoRenderingHealthyNow,
    isSourcePaused: isSourceVideoPaused,
    hostTemporarilyOffline,
    isReconnecting:
      connectionState === ConnectionState.Reconnecting ||
      Boolean(p2pReconnectNotice),
    isPermanentlyEnded: Boolean(endedReason),
  });
  const shouldPreserveLastFrame =
    !endedReason &&
    !requiresCodePrompt &&
    !localPaused &&
    miniPlayerMode !== 'in-app' &&
    (!hasActiveContinuityInterruption || continuityDisplay.keepFrozenFrameVisible);

  return (
    <div
      className={`${
        compactMode ? 'min-h-0 h-full' : 'min-h-screen'
      } bg-[#060608] text-[#F7F7F8] flex flex-col`}
    >
      {/* Top bar */}
      {!controlsHidden && (
        <header className="border-b border-white/[0.08] bg-[#080607]">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={onBackHome}
                title={
                  isSimultaneousBroadcastActive
                    ? 'Fechar apenas esta visualização — sua transmissão continua ao vivo'
                    : 'Voltar'
                }
                className="min-h-[44px] min-w-[44px] px-2 -ml-2 rounded-lg text-sm text-[#A1A1AA] hover:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-4 h-4" />
                <span className="hidden sm:inline">
                  {isSimultaneousBroadcastActive ? 'Fechar visualização' : 'Voltar'}
                </span>
              </button>

              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-[#EF4444] shrink-0" />
                  <h1 className="font-display text-base sm:text-lg font-semibold text-white truncate">
                    {streamInfo?.title || 'Transmissão ao vivo'}
                  </h1>
                </div>
                {streamInfo?.hostName && (
                  <p className="text-xs text-[#A1A1AA] truncate">
                    Transmitido por {streamInfo.hostName}
                    {streamInfo.isPrivate ? ' · Privada' : ''}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-3 text-xs shrink-0">
              <button
                type="button"
                disabled={connectionState === ConnectionState.Connecting || Boolean(endedReason) || requiresCodePrompt}
                onClick={handleSafeReconnect}
                title="Reconectar à transmissão com segurança"
                className="min-h-[34px] px-2.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.09] text-xs font-medium text-[#E4E4E7] inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-[#EF4444] ${
                    connectionState === ConnectionState.Connecting ||
                    connectionState === ConnectionState.Reconnecting
                      ? 'animate-spin'
                      : ''
                  }`}
                />
                <span className="hidden sm:inline">Reconectar</span>
              </button>

              <span
                className={`inline-flex items-center gap-1.5 font-medium ${
                  connStatus.tone === 'ok'
                    ? 'text-[#E4E4E7]'
                    : connStatus.tone === 'warn'
                      ? 'text-[#FCA5A5]'
                      : 'text-[#EF4444]'
                }`}
              >
                <Wifi className="w-3.5 h-3.5" />
                {hostTemporarilyOffline ? 'Transmissor reconectando...' : connStatus.label}
              </span>
            </div>
          </div>
        </header>
      )}

      {/* Player Stage */}
      <main
        className={`flex-1 w-full mx-auto flex flex-col gap-4 ${
          theaterMode
            ? 'max-w-none px-2 sm:px-4 py-2 sm:py-3'
            : playerScalePercent > 100
              ? 'max-w-[96vw] px-3 sm:px-6 py-4 sm:py-6'
              : 'max-w-6xl px-3 sm:px-6 py-4 sm:py-6'
        }`}
      >
        <div
          ref={stageWrapperRef}
          style={stageContainerStyle}
          className={`relative w-full mx-auto aspect-video bg-black overflow-hidden flex items-center justify-center ${
            theaterMode ? 'max-h-[84vh]' : ''
          } ${
            isFullscreen
              ? 'rounded-none border-0'
              : 'bs-fx-player bs-fx-border rounded-xl sm:rounded-2xl border border-white/[0.08]'
          }`}
        >
          {controlsHidden && !requiresCodePrompt && !endedReason && (
            <button
              type="button"
              onClick={handleToggleControlsVisibility}
              className="absolute top-3 right-3 z-30 min-h-[34px] px-3 rounded-lg border border-white/15 bg-black/75 hover:bg-black/90 text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer backdrop-blur-sm"
            >
              <Eye className="w-3.5 h-3.5 text-[#EF4444]" />
              Mostrar controles
            </button>
          )}
          {requiresCodePrompt ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const cleaned = accessCodeInput.trim().toUpperCase();
                if (!cleaned) {
                  setAccessCodeError('Informe o código de acesso.');
                  return;
                }
                setSubmittedAccessCode(cleaned);
              }}
              className="p-6 text-center max-w-sm w-full space-y-4"
            >
              <KeyRound className="w-8 h-8 text-[#EF4444] mx-auto" />
              <div>
                <p className="font-display text-xl font-semibold text-white">
                  Transmissão privada
                </p>
                <p className="mt-1 text-xs text-[#A1A1AA]">
                  Esta sala exige o código exclusivo enviado pelo transmissor.
                </p>
              </div>
              <input
                type="text"
                maxLength={16}
                value={accessCodeInput}
                onChange={(e) => {
                  setAccessCodeInput(e.target.value.toUpperCase());
                  if (accessCodeError) setAccessCodeError(null);
                }}
                placeholder="Digite o código"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-white/[0.12] bg-[#0D0A0B] text-white text-center font-mono-tabular tracking-widest uppercase focus:outline-none focus:border-[#EF4444]"
              />
              {accessCodeError && (
                <p className="text-xs text-[#FCA5A5]">{accessCodeError}</p>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={onBackHome}
                  className="flex-1 min-h-[44px] px-4 rounded-xl border border-white/[0.12] bg-[#120D0F] text-sm font-medium text-white cursor-pointer"
                >
                  Voltar
                </button>
                <button
                  type="submit"
                  className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-sm font-semibold text-white cursor-pointer"
                >
                  Entrar
                </button>
              </div>
            </form>
          ) : endedReason ? (
            <div className="p-6 text-center max-w-md">
              <AlertCircle className="w-8 h-8 text-[#EF4444] mx-auto" />
              <p className="mt-3 font-display text-xl font-semibold text-white">
                {endedReason}
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                {requiresAuthNotice && onOpenAccount && (
                  <button
                    type="button"
                    onClick={onOpenAccount}
                    className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold text-sm transition-colors cursor-pointer"
                  >
                    Entrar na conta
                  </button>
                )}
                <button
                  type="button"
                  onClick={onBackHome}
                  className={`min-h-[44px] px-5 py-2.5 rounded-xl font-semibold text-sm transition-colors cursor-pointer ${
                    requiresAuthNotice && onOpenAccount
                      ? 'border border-white/[0.14] bg-white/[0.06] hover:bg-white/[0.12] text-white'
                      : 'bg-[#DC2626] hover:bg-[#EF4444] text-white'
                  }`}
                >
                  {isSimultaneousBroadcastActive
                    ? 'Fechar visualização'
                    : 'Voltar para Transmissões'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <StableVideoStage
                videoTrack={
                  miniPlayerMode === 'in-app' || miniPlayerMode === 'document-pip'
                    ? null
                    : videoTrack
                }
                audioTrack={audioTrack}
                volume={volume}
                muted={muted || localPaused}
                onAudioBlocked={() => setCanPlaybackAudio(false)}
                audioUnlockTrigger={audioUnlockTrigger}
                recoveryTrigger={videoRecoveryTrigger}
                preserveLastFrame={shouldPreserveLastFrame}
                onValidFrameRendered={handleValidFrameRendered}
                onVideoElement={handleVideoElement}
                onAudioElement={handleAudioElement}
              />

              {localPaused && videoTrack && miniPlayerMode === 'none' && !hostTemporarilyOffline && (
                <div className="absolute inset-0 z-15 flex flex-col items-center justify-center bg-black/65 px-4 text-center gap-3">
                  <p className="text-sm font-semibold text-white">
                    Reprodução pausada localmente
                  </p>
                  <button
                    type="button"
                    onClick={handleToggleLocalPlayPause}
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Continuar ({shortcutMap?.playerPlayPause?.label || 'P'})
                  </button>
                </div>
              )}

              {isSourceVideoPaused &&
                videoTrack &&
                miniPlayerMode === 'none' &&
                !hostTemporarilyOffline &&
                !localPaused &&
                !continuityDisplay.keepFrozenFrameVisible && (
                <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/60 px-4 text-center">
                  <div className="rounded-xl border border-white/15 bg-[#0A0708]/95 px-4 py-2.5 text-xs text-[#E4E4E7]">
                    {window.blackStreamDesktop && p2pSessionRef.current
                      ? 'Aguardando vídeo da transmissão…'
                      : 'Vídeo pausado temporariamente na origem — aguardando retomada...'}
                  </div>
                </div>
              )}

              {miniPlayerMode === 'none' &&
                !localPaused &&
                (continuityDisplay.showDiscreetReconnectingBadge ||
                  (isRecoveringVideo && videoTrack && !hostTemporarilyOffline && !isSourceVideoPaused)) && (
                <div className="pointer-events-none absolute top-3 left-3 z-20 px-2.5 py-1 rounded-full bg-black/75 border border-white/15 text-[11px] font-medium text-[#FCA5A5] inline-flex items-center gap-1.5">
                  <RefreshCw className="w-3 h-3 animate-spin" />
                  {continuityDisplay.badgeLabel ?? 'Recuperando vídeo sem interromper o áudio...'}
                </div>
              )}

              {isAnyMiniBlackActive && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#090607]/92 text-center px-4 gap-3 z-10">
                  <PictureInPicture2 className="w-8 h-8 text-[#EF4444]" />
                  <p className="text-sm font-semibold text-white">
                    Reproduzindo no Mini Tela
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      if (onRequestReturnFromDesktopMiniBlack) {
                        onRequestReturnFromDesktopMiniBlack();
                      } else {
                        void handleCloseMiniPlayer();
                      }
                    }}
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <CornerUpLeft className="w-3.5 h-3.5" />
                    Voltar ao player
                  </button>
                </div>
              )}

              {hostTemporarilyOffline && continuityDisplay.showFullBlockingOverlay && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/85 text-center px-4 gap-2 z-15">
                  <Wifi className="w-7 h-7 text-[#EF4444]" />
                  <p className="text-sm font-semibold text-white">
                    Conexão do transmissor instável
                  </p>
                  <p className="text-xs text-[#A1A1AA]">
                    Aguardando reconexão automática sem encerrar a sala...
                  </p>
                </div>
              )}

              {!videoTrack && !hostTemporarilyOffline && continuityDisplay.showFullBlockingOverlay && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 text-center px-4 pointer-events-none gap-1.5">
                  <p className="text-sm font-medium text-white">
                    {p2pReconnectNotice
                      ? p2pReconnectNotice
                      : connectionState === ConnectionState.Connecting
                        ? 'Conectando à transmissão...'
                        : connectionState === ConnectionState.Reconnecting
                          ? 'Reconectando à transmissão...'
                          : 'Aguardando vídeo do transmissor...'}
                  </p>
                </div>
              )}

              {!canPlaybackAudio && audioTrack && (
                <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20">
                  <button
                    type="button"
                    onClick={handleUnlockAudio}
                    className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold text-sm inline-flex items-center gap-2 shadow-lg cursor-pointer whitespace-nowrap"
                  >
                    <Volume2 className="w-4 h-4" />
                    Ativar áudio
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Player Primary Controls: Play/Pause, Volume, Scale, Theater, Mini Black & Fullscreen */}
        {!controlsHidden && (
        <div className="bs-fx-panel bs-fx-border rounded-xl border border-white/[0.08] bg-[#0D0A0B] px-4 py-3 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              disabled={!videoTrack}
              onClick={handleToggleLocalPlayPause}
              aria-label={localPaused ? 'Continuar reprodução' : 'Pausar reprodução'}
              title={`${localPaused ? 'Continuar' : 'Pausar'} (${shortcutMap?.playerPlayPause?.label || 'P'})`}
              className="min-h-[44px] min-w-[44px] rounded-lg bg-white/[0.05] hover:bg-white/[0.1] flex items-center justify-center text-white transition-colors cursor-pointer disabled:opacity-45"
            >
              {localPaused ? (
                <Play className="w-4 h-4 text-[#EF4444] fill-current" />
              ) : (
                <Pause className="w-4 h-4 text-white" />
              )}
            </button>

            <button
              type="button"
              onClick={handleToggleMuteAction}
              aria-label={muted ? 'Ativar som' : 'Silenciar'}
              title={`${muted ? 'Ativar áudio' : 'Silenciar'} (${shortcutMap?.playerMuteToggle?.label || 'M'})`}
              className="min-h-[44px] min-w-[44px] rounded-lg bg-white/[0.05] hover:bg-white/[0.1] flex items-center justify-center text-white transition-colors cursor-pointer"
            >
              {muted || volume === 0 ? (
                <VolumeX className="w-5 h-5 text-[#A1A1AA]" />
              ) : (
                <Volume2 className="w-5 h-5 text-[#EF4444]" />
              )}
            </button>

            <div className="flex items-center gap-2.5">
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setVolume(next);
                  if (next > 0 && (muted || !canPlaybackAudio)) {
                    setMuted(false);
                    setCanPlaybackAudio(true);
                    const audioEl = audioElRef.current;
                    if (audioEl) {
                      audioEl.muted = false;
                      audioEl.play().catch(() => {
                        setCanPlaybackAudio(false);
                      });
                    }
                    setAudioUnlockTrigger((n) => n + 1);
                  }
                }}
                aria-label="Volume"
                className="w-24 sm:w-32 accent-[#DC2626] cursor-pointer"
              />
              <span className="text-xs font-mono-tabular text-[#A1A1AA] w-9">
                {Math.round((muted ? 0 : volume) * 100)}%
              </span>
            </div>

            {!audioTrack && videoTrack && (
              <span className="hidden lg:inline text-xs text-[#71717A]">
                Sem áudio compartilhado nesta transmissão
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 ml-auto">
            {/* Player scale controls */}
            {!theaterMode && !isFullscreen && (
              <div className="hidden sm:inline-flex items-center gap-1 rounded-lg bg-white/[0.04] border border-white/[0.08] px-1.5 py-1">
                <button
                  type="button"
                  disabled={playerScalePercent <= PLAYER_SCALE_STEPS[0]}
                  onClick={() => handleAdjustPlayerScale('down')}
                  title="Diminuir tamanho do player"
                  aria-label="Diminuir tamanho do player"
                  className="w-7 h-7 rounded text-[#D4D4D8] hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center cursor-pointer disabled:opacity-40"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="text-[11px] font-mono-tabular text-[#E4E4E7] px-1">
                  {playerScalePercent}%
                </span>
                <button
                  type="button"
                  disabled={
                    playerScalePercent >=
                    PLAYER_SCALE_STEPS[PLAYER_SCALE_STEPS.length - 1]
                  }
                  onClick={() => handleAdjustPlayerScale('up')}
                  title="Aumentar tamanho do player"
                  aria-label="Aumentar tamanho do player"
                  className="w-7 h-7 rounded text-[#D4D4D8] hover:text-white hover:bg-white/[0.08] inline-flex items-center justify-center cursor-pointer disabled:opacity-40"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={handleToggleControlsVisibility}
              title="Ocultar controles"
              aria-label="Ocultar controles do player"
              className="bs-fx-btn min-h-[44px] px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
            >
              <EyeOff className="w-4 h-4" />
              <span className="hidden xl:inline">Ocultar controles</span>
            </button>

            <button
              type="button"
              onClick={handleToggleTheaterMode}
              title="Modo teatro"
              aria-label={theaterMode ? 'Sair do modo teatro' : 'Ativar modo teatro'}
              className={`bs-fx-btn min-h-[44px] px-3 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
                theaterMode
                  ? 'bg-[#DC2626] text-white'
                  : 'bg-white/[0.05] hover:bg-white/[0.1] text-white'
              }`}
            >
              <Monitor className="w-4 h-4" />
              <span className="hidden lg:inline">Teatro</span>
            </button>

            {(theaterMode || playerScalePercent !== 100 || localPaused) && (
              <button
                type="button"
                onClick={handleResetPlayerView}
                title="Restaurar visualização"
                aria-label="Restaurar visualização padrão do player"
                className="bs-fx-btn min-h-[44px] px-2.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-[#D4D4D8] hover:text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}

            {canUseMiniBlack && (
              <button
                type="button"
                disabled={
                  !videoTrack &&
                  !isAnyMiniBlackActive &&
                  !onRequestToggleDesktopMiniBlack
                }
                onClick={() => void handleToggleMiniPlayer()}
                title={
                  shortcutMap?.miniBlackToggle?.enabled && shortcutMap?.miniBlackToggle?.label
                    ? `Mini Tela (${shortcutMap.miniBlackToggle.label})`
                    : 'Mini Tela'
                }
                aria-label={
                  isAnyMiniBlackActive
                    ? 'Voltar ao player normal'
                    : 'Abrir Mini Tela'
                }
                className={`bs-fx-btn min-h-[44px] px-3 rounded-lg text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed ${
                  isAnyMiniBlackActive
                    ? 'bg-[#DC2626] text-white'
                    : 'bg-white/[0.05] hover:bg-white/[0.1] text-white'
                }`}
              >
                <PictureInPicture2 className="w-4 h-4" />
                <span className="hidden sm:inline">
                  {isAnyMiniBlackActive ? 'Voltar ao player' : 'Mini Tela'}
                </span>
                {shortcutMap?.miniBlackToggle?.enabled && shortcutMap?.miniBlackToggle?.label && (
                  <span className="hidden md:inline px-1.5 py-0.5 rounded bg-black/30 text-[10px] font-mono-tabular text-[#D4D4D8]">
                    {shortcutMap.miniBlackToggle.label}
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleToggleFullscreen()}
              title={
                shortcutMap?.playerFullscreenToggle?.enabled &&
                shortcutMap?.playerFullscreenToggle?.label
                  ? `Tela cheia (${shortcutMap.playerFullscreenToggle.label})`
                  : 'Tela cheia'
              }
              aria-label={isFullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
              className="bs-fx-btn min-h-[44px] min-w-[44px] px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
            >
              {isFullscreen ? (
                <>
                  <Minimize2 className="w-4 h-4" />
                  <span className="hidden sm:inline">Sair</span>
                </>
              ) : (
                <>
                  <Maximize2 className="w-4 h-4" />
                  <span className="hidden sm:inline">Tela cheia</span>
                </>
              )}
            </button>
          </div>
        </div>
        )}

        {/* Viewer Independent Quality & FPS Selectors + Real WebRTC Measurement */}
        {!controlsHidden && (
        <div className="bs-fx-panel bs-fx-border rounded-xl border border-white/[0.08] bg-[#0D0A0B] p-4 flex flex-col gap-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Quality Selector */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="text-xs font-medium text-[#A1A1AA]">
                  Qualidade de recepção
                </span>
                {receivedStats.width && receivedStats.height && (
                  <span className="text-[11px] font-mono-tabular text-[#E4E4E7]">
                    Recebendo:{' '}
                    <span className="text-white font-semibold">
                      {receivedStats.width}×{receivedStats.height}
                    </span>
                    {activeDeliveryState.qualityMismatchLabel && (
                      <span className="ml-1.5 text-[#FDE68A]">
                        ({activeDeliveryState.qualityMismatchLabel})
                      </span>
                    )}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-5 gap-1.5 p-1 rounded-xl bg-[#070506] border border-white/[0.08]">
                {QUALITY_OPTIONS.map((opt) => {
                  const available = isQualityAvailable(opt.value);
                  const isRequested = selectedQuality === opt.value;
                  const isActiveDelivered =
                    isRequested && activeDeliveryState.isSelectedQualityDelivered;
                  const isPendingRequested =
                    isRequested && !activeDeliveryState.isSelectedQualityDelivered;
                  const isActuallyDeliveredTier =
                    !activeDeliveryState.isSelectedQualityDelivered &&
                    opt.value !== 'auto' &&
                    activeDeliveryState.deliveredQualityTier === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={!available}
                      aria-pressed={isActiveDelivered}
                      title={
                        !available
                          ? 'Indisponível nesta transmissão'
                          : isPendingRequested && activeDeliveryState.qualityMismatchLabel
                            ? activeDeliveryState.qualityMismatchLabel
                            : isActuallyDeliveredTier
                              ? `${opt.label} (entregue no momento)`
                              : opt.label
                      }
                      onClick={() => handleSelectQuality(opt.value)}
                      className={`min-h-[40px] px-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap ${
                        isActiveDelivered
                          ? 'bg-[#DC2626] text-white cursor-pointer'
                          : isPendingRequested
                            ? 'border border-[#F59E0B]/70 bg-[#F59E0B]/15 text-[#FDE68A] cursor-pointer'
                            : isActuallyDeliveredTier
                              ? 'border border-white/25 bg-white/[0.08] text-white cursor-pointer'
                              : available
                                ? 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.05] cursor-pointer'
                                : 'text-[#52525B] opacity-45 cursor-not-allowed'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              {hasUnavailableQuality && (
                <p className="mt-1.5 text-[11px] text-[#71717A]">
                  {unavailableQualities.join(', ')}: Indisponível nesta transmissão.
                </p>
              )}
            </div>

            {/* FPS Selector */}
            <div>
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="text-xs font-medium text-[#A1A1AA]">
                  FPS de recepção
                </span>
                {activeDeliveryState.fpsMismatchLabel && (
                  <span className="text-[11px] font-mono-tabular text-[#FDE68A]">
                    {activeDeliveryState.fpsMismatchLabel}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 rounded-xl bg-[#070506] border border-white/[0.08]">
                {FPS_OPTIONS.map((opt) => {
                  const available = isFpsAvailable(opt.value);
                  const isRequested = selectedFps === opt.value;
                  const isActiveDelivered =
                    isRequested && activeDeliveryState.isSelectedFpsDelivered;
                  const isPendingRequested =
                    isRequested && !activeDeliveryState.isSelectedFpsDelivered;
                  return (
                    <button
                      key={String(opt.value)}
                      type="button"
                      disabled={!available}
                      aria-pressed={isActiveDelivered}
                      title={
                        !available
                          ? 'Indisponível nesta transmissão'
                          : isPendingRequested && activeDeliveryState.fpsMismatchLabel
                            ? activeDeliveryState.fpsMismatchLabel
                            : opt.label
                      }
                      onClick={() => handleSelectFps(opt.value)}
                      className={`min-h-[40px] px-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap ${
                        isActiveDelivered
                          ? 'bg-[#DC2626] text-white cursor-pointer'
                          : isPendingRequested
                            ? 'border border-[#F59E0B]/70 bg-[#F59E0B]/15 text-[#FDE68A] cursor-pointer'
                            : available
                              ? 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.05] cursor-pointer'
                              : 'text-[#52525B] opacity-45 cursor-not-allowed'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {(hasUnavailableQuality || hasUnavailableFps || limitationNotice) && (
            <p className="text-xs text-[#A1A1AA]">
              {limitationNotice ? (
                limitationNotice
              ) : (
                <>
                  Opções desativadas: Indisponível nesta transmissão (origem em{' '}
                  <span className="font-mono-tabular text-white">
                    {sourceMaxHeight}p · {sourceMaxFps} FPS
                  </span>
                  ).
                </>
              )}
            </p>
          )}

          {(streamInfo?.originDiagnostics?.audio?.clippingDetected === true ||
            viewerAudioStats?.clippingDetected === true) && (
            <p className="text-xs text-[#FCA5A5]">
              Saturação de áudio detectada na origem/transmissão (nível no limite máximo). O volume do espectador é apenas atenuação local (máx. 0 dB); o transmissor deve reduzir ligeiramente o volume do aplicativo capturado.
            </p>
          )}

          {streamInfo?.originDiagnostics?.audio &&
            (streamInfo.originDiagnostics.audio.echoCancellation === true ||
              streamInfo.originDiagnostics.audio.noiseSuppression === true ||
              streamInfo.originDiagnostics.audio.autoGainControl === true) && (
              <p className="text-xs text-[#A1A1AA]">
                O navegador/sistema do transmissor manteve filtros de voz ativos na captura ({formatOriginSurfaceAndApm(streamInfo.originDiagnostics.audio)}), o que pode reduzir a naturalidade do áudio.
              </p>
            )}

          {viewerAudioStats?.concealedRatio !== null &&
            viewerAudioStats?.concealedRatio !== undefined &&
            viewerAudioStats.concealedRatio >= 0.05 && (
              <p className="text-xs text-[#A1A1AA]">
                Instabilidade de rede afetando o buffer de áudio ({Math.round(viewerAudioStats.concealedRatio * 100)}% de amostras compensadas por jitter/perda).
              </p>
            )}

          {/* Active Hybrid Transport Indicator */}
          <div className="pt-3 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[#71717A]">Transporte:</span>
              <span className="font-semibold text-white">
                {activeTransport === 'p2p' ? 'WebRTC P2P' : 'LiveKit Cloud'}
              </span>
              {activeTransport === 'p2p' && (
                <>
                  <span className="text-[#52525B]">·</span>
                  <span className="text-[#A1A1AA]">
                    {p2pTelemetry?.signalingProvider === 'hybrid-dual'
                      ? 'Supabase + WS'
                      : p2pTelemetry?.signalingProvider === 'supabase-realtime'
                        ? 'Supabase Realtime'
                        : 'WebSocket seguro'}
                  </span>
                </>
              )}
            </div>
            {activeTransport === 'p2p' && (
              <div className="flex flex-wrap items-center gap-2 font-mono-tabular text-[11px] text-[#A1A1AA]">
                <span>
                  Rota: {p2pTelemetry?.connectionPathLabel ?? 'Desconhecido'}
                </span>
                <span className="text-[#52525B]">·</span>
                <span>
                  ICE: {p2pTelemetry?.dominantCandidateType ?? 'aguardando'}
                  {p2pTelemetry?.iceState &&
                  p2pTelemetry.iceState !== 'none'
                    ? ` (${p2pTelemetry.iceState})`
                    : ''}
                </span>
                <span className="text-[#52525B]">·</span>
                <span>
                  DTLS: {p2pTelemetry?.dtlsState ?? 'aguardando'}
                </span>
                {p2pTelemetry?.selectedCandidatePair && (
                  <>
                    <span className="text-[#52525B]">·</span>
                    <span>
                      Par:{' '}
                      {p2pTelemetry.selectedCandidatePair.localCandidateType ?? '?'}→
                      {p2pTelemetry.selectedCandidatePair.remoteCandidateType ?? '?'}
                      {p2pTelemetry.selectedCandidatePair.protocol
                        ? ` (${p2pTelemetry.selectedCandidatePair.protocol})`
                        : ''}
                    </span>
                  </>
                )}
                <span className="text-[#52525B]">·</span>
                <span>
                  Sinalização:{' '}
                  {p2pTelemetry?.signalingConnected === false
                    ? 'Reconectando'
                    : p2pTelemetry?.signalingConnected === true
                      ? 'Ativa'
                      : 'Aguardando'}
                </span>
                <span className="text-[#52525B]">·</span>
                <span>
                  Faixas: V{p2pTelemetry?.videoTracksReceived ?? (videoTrack ? 1 : 0)}/A
                  {p2pTelemetry?.audioTracksReceived ?? (audioTrack ? 1 : 0)}
                </span>
                <span className="text-[#52525B]">·</span>
                <span>
                  {p2pTelemetry?.hasTurnTls443
                    ? `TURN TLS 443${p2pTelemetry.usingRelayFallback ? ' (relay)' : ''}`
                    : p2pTelemetry?.hasTurn
                      ? `TURN configurado${p2pTelemetry.usingRelayFallback ? ' (relay)' : ''}`
                      : 'STUN direto'}
                </span>
                {p2pTelemetry?.localCandidates && (
                  <>
                    <span className="text-[#52525B]">·</span>
                    <span>
                      Cand: h{p2pTelemetry.localCandidates.host}/s
                      {p2pTelemetry.localCandidates.srflx}/r
                      {p2pTelemetry.localCandidates.relay}
                    </span>
                  </>
                )}
                {p2pTelemetry?.rttMs !== null &&
                  p2pTelemetry?.rttMs !== undefined && (
                    <>
                      <span className="text-[#52525B]">·</span>
                      <span>RTT: {p2pTelemetry.rttMs} ms</span>
                    </>
                  )}
                {typeof p2pTelemetry?.cumulativePacketLossRate === 'number' &&
                  p2pTelemetry.cumulativePacketLossRate > 0 && (
                    <>
                      <span className="text-[#52525B]">·</span>
                      <span>
                        Perda acum.: {(p2pTelemetry.cumulativePacketLossRate * 100).toFixed(2)}%
                      </span>
                    </>
                  )}
                {typeof p2pTelemetry?.freezeCount === 'number' &&
                  p2pTelemetry.freezeCount > 0 && (
                    <>
                      <span className="text-[#52525B]">·</span>
                      <span>Freezes: {p2pTelemetry.freezeCount}</span>
                    </>
                  )}
                {typeof p2pTelemetry?.recoveryAttempts === 'number' &&
                  p2pTelemetry.recoveryAttempts > 0 && (
                    <>
                      <span className="text-[#52525B]">·</span>
                      <span>Recup.: {p2pTelemetry.recoveryAttempts}</span>
                    </>
                  )}
              </div>
            )}
          </div>

          {/* Real WebRTC getStats() Telemetry */}
          <div className="pt-3 border-t border-white/[0.06] grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <span className="block text-[#71717A]">
                Resolução recebida
              </span>
              <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                {receivedStats.width && receivedStats.height
                  ? `${receivedStats.width}×${receivedStats.height}`
                  : 'Indisponível'}
              </span>
              <span className="mt-0.5 block text-[11px] text-[#71717A]">
                {[receivedStats.layerLabel, receivedStats.codec]
                  .filter(Boolean)
                  .join(' · ') || 'Camada/codec indisponível'}
              </span>
            </div>

            <div>
              <span className="block text-[#71717A]">FPS recebido / exibido</span>
              <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                {(() => {
                  const recFps = receivedStats.receivedFps ?? receivedStats.decodedFps;
                  const exibFps = receivedStats.renderedFps ?? receivedStats.fps;
                  const vsyncLimited =
                    recFps !== null &&
                    exibFps !== null &&
                    recFps - exibFps >= 12;
                  if (vsyncLimited) {
                    return (
                      <>
                        {recFps} rec · {exibFps} exib
                      </>
                    );
                  }
                  const headlineFps = recFps ?? exibFps;
                  return headlineFps !== null ? `${headlineFps} FPS` : 'Indisponível';
                })()}
                <span className="text-xs font-normal text-[#A1A1AA]">
                  {' '}
                  / alvo {selectedFpsLabel === 'Auto' ? `${sourceMaxFps} FPS` : selectedFpsLabel}
                </span>
              </span>
              <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                Rec {receivedStats.receivedFps ?? '—'} · Dec{' '}
                {receivedStats.decodedFps ?? '—'} · Exib{' '}
                {receivedStats.renderedFps ?? '—'}
                {receivedStats.receivedFps !== null &&
                receivedStats.renderedFps !== null &&
                receivedStats.receivedFps - receivedStats.renderedFps >= 12
                  ? ' (VSync local)'
                  : ''}
                {streamInfo?.originDiagnostics?.captureFps !== null &&
                streamInfo?.originDiagnostics?.captureFps !== undefined
                  ? ` · Cap ${streamInfo.originDiagnostics.captureFps}`
                  : ''}
                {streamInfo?.originDiagnostics?.encodeFps !== null &&
                streamInfo?.originDiagnostics?.encodeFps !== undefined
                  ? ` · Enc ${streamInfo.originDiagnostics.encodeFps}`
                  : ''}
              </span>
            </div>

            <div>
              <span className="block text-[#71717A]">
                Bitrate / Perda / Descarte
              </span>
              <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                {formatBitrate(receivedStats.bitrateBps)}
                {receivedStats.lossRate !== null
                  ? ` · ${(receivedStats.lossRate * 100).toFixed(1).replace('.', ',')}%`
                  : ''}
              </span>
              <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                Descartados:{' '}
                {receivedStats.framesDroppedTotal !== null
                  ? `${receivedStats.framesDroppedTotal} fr`
                  : 'Indisp.'}
                {receivedStats.packetsDiscardedTotal !== null &&
                receivedStats.packetsDiscardedTotal > 0
                  ? ` · ${receivedStats.packetsDiscardedTotal} pkt`
                  : ''}{' '}
                · Alvo: {selectedQualityLabel} · {selectedFpsLabel}
              </span>
            </div>

            <div>
              <span className="block text-[#71717A]">
                Origem / Decodificação
              </span>
                <span
                  className={`mt-0.5 block text-sm font-medium ${
                    connStatus.tone === 'ok'
                      ? 'text-white'
                      : connStatus.tone === 'warn'
                        ? 'text-[#FCA5A5]'
                        : 'text-[#EF4444]'
                  }`}
                >
                {connStatus.label} · {formatDecoderModeLabel(receivedStats.decoderMode)}
              </span>
              <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                {streamInfo?.originDiagnostics?.sourceWidth &&
                streamInfo?.originDiagnostics?.sourceHeight
                  ? `Captura: ${streamInfo.originDiagnostics.sourceWidth}×${streamInfo.originDiagnostics.sourceHeight}${
                      streamInfo.originDiagnostics.captureFps !== null
                        ? ` · ${streamInfo.originDiagnostics.captureFps} FPS`
                        : ''
                    }`
                  : `Origem: ${sourceMaxHeight}p · ${sourceMaxFps} FPS`}
                {streamInfo?.originDiagnostics?.encodedWidth &&
                streamInfo?.originDiagnostics?.encodedHeight
                  ? ` · Cod.: ${streamInfo.originDiagnostics.encodedWidth}×${streamInfo.originDiagnostics.encodedHeight}${
                      streamInfo.originDiagnostics.encodeFps !== null
                        ? ` · ${streamInfo.originDiagnostics.encodeFps} FPS`
                        : ''
                    }${
                      streamInfo.originDiagnostics.codec
                        ? ` (${streamInfo.originDiagnostics.codec})`
                        : ''
                    }`
                  : ''}
                {pubCaps.layers.length > 0
                  ? ` · ${pubCaps.layers.length} cam.`
                  : ''}
              </span>
              {streamInfo?.originDiagnostics && (
                <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A] break-words">
                  Encoder origem:{' '}
                  {formatDecoderModeLabel(streamInfo.originDiagnostics.encoderMode)}
                  {streamInfo.originDiagnostics.encoderImplementation
                    ? ` (${streamInfo.originDiagnostics.encoderImplementation})`
                    : ''}
                  {formatOriginLimitationShort(
                    streamInfo.originDiagnostics.qualityLimitationReason,
                  )
                    ? ` · Limit.: ${formatOriginLimitationShort(streamInfo.originDiagnostics.qualityLimitationReason)}`
                    : ''}
                  {formatOriginBottleneckShort(
                    streamInfo.originDiagnostics.bottleneck,
                  )
                    ? ` · Gargalo: ${formatOriginBottleneckShort(streamInfo.originDiagnostics.bottleneck)}`
                    : ''}
                </span>
              )}
              <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                Tempo decod.:{' '}
                {receivedStats.decodeTimeMs !== null
                  ? `${receivedStats.decodeTimeMs.toFixed(1).replace('.', ',')} ms/fr`
                  : 'Indisponível'}
                {streamInfo?.originDiagnostics?.encodeTimeMs !== null &&
                streamInfo?.originDiagnostics?.encodeTimeMs !== undefined
                  ? ` · Cod.: ${streamInfo.originDiagnostics.encodeTimeMs.toFixed(1).replace('.', ',')} ms/fr`
                  : ''}
              </span>
            </div>
          </div>

          {/* Real pipeline bottleneck, 6-stage FPS & end-to-end latency telemetry (Web & Desktop) */}
          {(() => {
            const isDesktopClient = Boolean(window.blackStreamDesktop);
            const isMobileWebClient =
              !isDesktopClient &&
              typeof navigator !== 'undefined' &&
              /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent);
            const requestedFpsVal =
              typeof selectedFps === 'number' ? selectedFps : sourceMaxFps;
            const e2eMetrics = computeDesktopEndToEndVideoMetrics({
              requestedFps: requestedFpsVal,
              capturedFps: streamInfo?.originDiagnostics?.captureFps ?? null,
              encodedFps: streamInfo?.originDiagnostics?.encodeFps ?? null,
              sentFps: streamInfo?.originDiagnostics?.sentFps ?? null,
              receivedFps: receivedStats.receivedFps ?? null,
              decodedFps: receivedStats.decodedFps ?? null,
              displayedFps: receivedStats.renderedFps ?? receivedStats.fps ?? null,
              encodeTimeMs: streamInfo?.originDiagnostics?.encodeTimeMs ?? null,
              rttMs: p2pTelemetry?.rttMs ?? null,
              jitterMs: receivedStats.jitterMs ?? p2pTelemetry?.jitterMs ?? null,
              jitterBufferMs:
                receivedStats.jitterBufferMs ?? p2pTelemetry?.jitterBufferMs ?? null,
              decodeTimeMs:
                receivedStats.decodeTimeMs ?? p2pTelemetry?.decodeTimeMs ?? null,
              packetLossRate: receivedStats.lossRate ?? p2pTelemetry?.packetLossRate ?? null,
              qualityLimitationReason:
                streamInfo?.originDiagnostics?.qualityLimitationReason ?? null,
              encoderMode: streamInfo?.originDiagnostics?.encoderMode ?? 'unknown',
              decoderMode: receivedStats.decoderMode,
              droppedFrames: receivedStats.framesDroppedTotal ?? null,
              isMobileWeb: isMobileWebClient,
            });
            const isP2pActive = activeTransport === 'p2p';
            const iceStateValue = isP2pActive
              ? (p2pTelemetry?.iceState && p2pTelemetry.iceState !== 'none'
                  ? p2pTelemetry.iceState
                  : 'unknown')
              : connectionState === ConnectionState.Connected
                ? 'connected'
                : connectionState === ConnectionState.Reconnecting
                  ? 'disconnected'
                  : 'checking';
            const dtlsStateValue = isP2pActive
              ? (p2pTelemetry?.dtlsState ?? 'unknown')
              : connectionState === ConnectionState.Connected
                ? 'connected'
                : 'new';
            const iceConnectedNow =
              iceStateValue === 'connected' || iceStateValue === 'completed';
            const dtlsConnectedNow = dtlsStateValue === 'connected';
            const tracksReceivedNow = isP2pActive
              ? Math.max(
                  p2pTelemetry?.tracksReceivedCount ?? 0,
                  (videoTrack ? 1 : 0) + (audioTrack ? 1 : 0),
                )
              : (videoTrack ? 1 : 0) + (audioTrack ? 1 : 0);
            const presentedFramesNow = rvfcFramesRef.current;
            const isReconnectingNow =
              connectionState === ConnectionState.Reconnecting ||
              Boolean(p2pReconnectNotice) ||
              (isP2pActive && p2pTelemetry?.signalingConnected === false) ||
              iceStateValue === 'disconnected';
            const isFailedNow = Boolean(endedReason);

            const bottleneck = identifyPipelineBottleneck({
              configuredFps: requestedFpsVal,
              sourceHeight:
                streamInfo?.originDiagnostics?.sourceHeight ?? sourceMaxHeight,
              captureFps: streamInfo?.originDiagnostics?.captureFps ?? null,
              sentHeight:
                streamInfo?.originDiagnostics?.encodedHeight ?? null,
              sentFps: streamInfo?.originDiagnostics?.encodeFps ?? null,
              encodeTimeMs: streamInfo?.originDiagnostics?.encodeTimeMs ?? null,
              qualityLimitationReason:
                streamInfo?.originDiagnostics?.qualityLimitationReason ?? null,
              packetLossRate: receivedStats.lossRate ?? null,
              rttMs: p2pTelemetry?.rttMs ?? null,
              receivedHeight: receivedStats.height ?? null,
              receivedFps: receivedStats.receivedFps ?? null,
              decodedFps: receivedStats.decodedFps ?? null,
              renderedFps: receivedStats.renderedFps ?? null,
              decodeTimeMs: receivedStats.decodeTimeMs ?? null,
              miniBlackStats: isDesktopClient ? miniBlackPipelineStats : null,
              signalingConnected: isP2pActive
                ? (p2pTelemetry?.signalingConnected ?? null)
                : connectionState === ConnectionState.Connected,
              iceConnected: iceConnectedNow,
              dtlsConnected: dtlsConnectedNow,
              isReconnecting: isReconnectingNow,
              isFailed: isFailedNow,
            });
            const miniTelaCurrentlyActive =
              isDesktopClient &&
              (miniPlayerMode === 'document-pip' ||
                miniPlayerMode === 'electron-overlay' ||
                Boolean(externalMiniBlackActive));
            const miniTelaStalledNow =
              miniTelaCurrentlyActive &&
              miniBlackPresentedTiming !== null &&
              miniBlackPresentedTiming.presentedFps !== null &&
              miniBlackPresentedTiming.presentedFps === 0;
            const viewerTrafficLight = evaluatePipelineTrafficLight({
              role: 'viewer',
              requestedFps: requestedFpsVal,
              capturedFps: e2eMetrics.capturedFps,
              encodedFps: e2eMetrics.encodedFps,
              sentFps: e2eMetrics.sentFps,
              receivedFps: e2eMetrics.receivedFps,
              decodedFps: e2eMetrics.decodedFps,
              presentedFps: e2eMetrics.displayedFps,
              miniTelaActive: miniTelaCurrentlyActive,
              miniTelaPresentedFps: miniBlackPresentedTiming?.presentedFps ?? null,
              encodeTimeMs: e2eMetrics.encodeTimeMs,
              decodeTimeMs: e2eMetrics.decodeTimeMs,
              rttMs: p2pTelemetry?.rttMs ?? null,
              jitterMs: receivedStats.jitterMs ?? p2pTelemetry?.jitterMs ?? null,
              packetLossRate: receivedStats.lossRate ?? p2pTelemetry?.packetLossRate ?? null,
              droppedFramesDelta: receivedStats.framesDroppedTotal ?? null,
              isReconnecting: isReconnectingNow,
              isFailed: isFailedNow,
              isMobileWeb: isMobileWebClient,
            });
            const pipelineStage = resolveWebRtcMediaPipelineStage({
              signalingConnected: isP2pActive
                ? (p2pTelemetry?.signalingConnected ?? null)
                : connectionState === ConnectionState.Connected,
              signalingState: isReconnectingNow
                ? 'reconnecting'
                : p2pTelemetry?.signalingConnected
                  ? 'connected'
                  : 'connecting',
              iceConnectionState: iceStateValue,
              dtlsState: dtlsStateValue,
              connectionStateLabel: connStatus.label,
              isReconnecting: isReconnectingNow,
              isFailed: isFailedNow,
              tracksReceived: tracksReceivedNow,
              framesReceived: p2pTelemetry?.inboundFramesReceivedTotal ?? null,
              framesDecoded: p2pTelemetry?.inboundFramesDecodedTotal ?? null,
              framesPresented: presentedFramesNow,
              receivedFps: receivedStats.receivedFps ?? null,
              decodedFps: receivedStats.decodedFps ?? null,
              displayedFps: receivedStats.renderedFps ?? receivedStats.fps ?? null,
              targetFps: requestedFpsVal,
              bottleneckStage:
                e2eMetrics.bottleneckStage !== 'optimal'
                  ? e2eMetrics.bottleneckStage
                  : bottleneck.stage,
              overallStatus:
                e2eMetrics.bottleneckStage !== 'optimal'
                  ? 'degraded'
                  : bottleneck.stage !== 'none'
                    ? 'warning'
                    : 'optimal',
              miniTelaStalled: miniTelaStalledNow,
            });
            const structuredDiag = isP2pActive
              ? p2pSessionRef.current?.getStructuredDiagnostics(presentedFramesNow) ?? null
              : null;
            const hasMeasuredStage =
              pipelineStage.hasRealMedia &&
              ((typeof receivedStats.receivedFps === 'number' &&
                receivedStats.receivedFps > 0) ||
                (typeof receivedStats.decodedFps === 'number' &&
                  receivedStats.decodedFps > 0) ||
                (typeof receivedStats.renderedFps === 'number' &&
                  receivedStats.renderedFps > 0) ||
                presentedFramesNow > 0);
            const rawStageKey = !pipelineStage.allowGreen
              ? pipelineStage.stage
              : e2eMetrics.localVsyncLimited
                ? 'vsync'
                : e2eMetrics.bottleneckStage !== 'optimal'
                  ? e2eMetrics.bottleneckStage
                  : bottleneck.stage !== 'none'
                    ? bottleneck.stage
                    : 'optimal';
            const rawTone: 'healthy' | 'warning' | 'degraded' = !pipelineStage.allowGreen
              ? pipelineStage.tone === 'degraded'
                ? 'degraded'
                : 'warning'
              : e2eMetrics.localVsyncLimited
                ? 'warning'
                : e2eMetrics.bottleneckStage === 'optimal' &&
                    bottleneck.stage === 'none'
                  ? 'healthy'
                  : 'degraded';
            const rawLabel = !pipelineStage.allowGreen
              ? pipelineStage.label
              : e2eMetrics.bottleneckStage !== 'optimal'
                ? e2eMetrics.bottleneckLabel
                : bottleneck.label;
            const rawDetail = !pipelineStage.allowGreen
              ? pipelineStage.reason
              : e2eMetrics.bottleneckStage !== 'optimal'
                ? e2eMetrics.bottleneckDetail
                : bottleneck.detail;
            const stabilizedPipeline = watchHealthStabilizerRef.current.push({
              stageKey: rawStageKey,
              tone: rawTone,
              label: rawLabel,
              detail: rawDetail,
              hasMeasuredData: hasMeasuredStage,
            });
            const effectiveTone =
              !pipelineStage.allowGreen && stabilizedPipeline.tone === 'healthy'
                ? pipelineStage.tone
                : !pipelineStage.allowGreen && !hasMeasuredStage
                  ? pipelineStage.tone
                  : stabilizedPipeline.tone;
            const effectiveLabel = !pipelineStage.allowGreen
              ? pipelineStage.label
              : stabilizedPipeline.label;
            const effectiveDetail = !pipelineStage.allowGreen
              ? pipelineStage.reason
              : stabilizedPipeline.detail;
            return (
              <div className="pt-3 border-t border-white/[0.06] space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold uppercase tracking-wider text-[#A1A1AA]">
                    Diagnóstico de Pipeline & Latência ({isDesktopClient ? 'Desktop real' : 'Web real'}{isMobileWebClient ? ' · Mobile' : ''})
                  </span>
                  <span
                    className={`font-mono-tabular text-[11px] font-semibold ${
                      effectiveTone === 'warning'
                        ? 'text-amber-300'
                        : effectiveTone === 'warming'
                          ? 'text-[#A1A1AA]'
                          : effectiveTone === 'healthy'
                            ? 'text-emerald-400'
                            : 'text-[#FCA5A5]'
                    }`}
                  >
                    {effectiveLabel}
                  </span>
                </div>
                <p className="text-[11px] text-[#A1A1AA]">
                  {effectiveDetail}
                </p>
                {structuredDiag && (
                  <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[10px] text-[#A1A1AA]">
                    <span>
                      Sessão {structuredDiag.sessionId} · {structuredDiag.localPlatform} ← {structuredDiag.remotePlatform} · Estágio: {pipelineStage.label}
                    </span>
                    <span>
                      Quadros rec/dec/exib: {structuredDiag.framesReceived ?? 0}/{structuredDiag.framesDecoded ?? 0}/{structuredDiag.framesPresented ?? 0}
                      {structuredDiag.lastDisconnectReason
                        ? ` · Último evento: ${structuredDiag.lastDisconnectReason}`
                        : ''}
                    </span>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono-tabular text-[11px]">
                  <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-2.5 py-2 space-y-0.5">
                    <span className="text-[10px] text-[#71717A] block">
                      Cadeia de FPS (Alvo → Cap → Enc → Env → Rec → Dec → Exib)
                    </span>
                    <span className="text-[#E4E4E7] font-semibold">
                      {e2eMetrics.requestedFps} → {e2eMetrics.capturedFps ?? '—'} →{' '}
                      {e2eMetrics.encodedFps ?? '—'} → {e2eMetrics.sentFps ?? '—'} →{' '}
                      {e2eMetrics.receivedFps ?? '—'} → {e2eMetrics.decodedFps ?? '—'} →{' '}
                      {e2eMetrics.displayedFps ?? '—'}
                    </span>
                    <span
                      data-testid="viewer-diagnostics-traffic-light"
                      className={`text-[10px] font-semibold block truncate ${
                        viewerTrafficLight.color === 'green'
                          ? 'text-emerald-400'
                          : viewerTrafficLight.color === 'yellow'
                            ? 'text-amber-300'
                            : 'text-[#FCA5A5]'
                      }`}
                      title={viewerTrafficLight.explanation}
                    >
                      Semáforo {viewerTrafficLight.badgeLabel}: {viewerTrafficLight.headline}
                    </span>
                    {miniTelaCurrentlyActive && miniBlackPresentedTiming && (
                      <span className="text-[10px] text-[#A1A1AA] block truncate">
                        Mini Tela (F9) Exib:{' '}
                        {miniBlackPresentedTiming.presentedFps !== null
                          ? `${Math.round(miniBlackPresentedTiming.presentedFps)} FPS`
                          : '—'}
                        {miniBlackPresentedTiming.frameTimeP50Ms !== null
                          ? ` · p50/p95/p99: ${miniBlackPresentedTiming.frameTimeP50Ms.toFixed(1)}/${miniBlackPresentedTiming.frameTimeP95Ms?.toFixed(1) ?? '—'}/${miniBlackPresentedTiming.frameTimeP99Ms?.toFixed(1) ?? '—'} ms`
                          : ''}
                      </span>
                    )}
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-2.5 py-2 space-y-0.5">
                    <span className="text-[10px] text-[#71717A] block">
                      Tempos (Cap / Enc / JB / Dec)
                    </span>
                    <span className="text-[#E4E4E7] font-semibold">
                      {e2eMetrics.captureIntervalMs !== null
                        ? `${e2eMetrics.captureIntervalMs.toFixed(1).replace('.', ',')}ms`
                        : '—'}{' '}
                      /{' '}
                      {e2eMetrics.encodeTimeMs !== null
                        ? `${e2eMetrics.encodeTimeMs.toFixed(1).replace('.', ',')}ms`
                        : '—'}{' '}
                      /{' '}
                      {e2eMetrics.jitterBufferMs !== null
                        ? `${Math.round(e2eMetrics.jitterBufferMs)}ms`
                        : '—'}{' '}
                      /{' '}
                      {e2eMetrics.decodeTimeMs !== null
                        ? `${e2eMetrics.decodeTimeMs.toFixed(1).replace('.', ',')}ms`
                        : '—'}
                    </span>
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-2.5 py-2 space-y-0.5">
                    <span className="text-[10px] text-[#71717A] block">
                      Latência Est. Vídeo · RTT · Buffer Alvo
                    </span>
                    <span className="text-[#E4E4E7] font-semibold">
                      {e2eMetrics.totalVideoLatencyMs !== null
                        ? `~${Math.round(e2eMetrics.totalVideoLatencyMs)} ms`
                        : '—'}{' '}
                      · RTT {p2pTelemetry?.rttMs !== null && p2pTelemetry?.rttMs !== undefined ? `${p2pTelemetry.rttMs} ms` : '—'}
                      {receivedStats.targetBufferMs !== null
                        ? ` · Alvo ${receivedStats.targetBufferMs} ms`
                        : ''}
                    </span>
                  </div>
                </div>
                {miniBlackPipelineStats && (
                  <div className="rounded-lg border border-white/[0.06] bg-[#070506] px-3 py-2 flex flex-wrap items-center justify-between gap-2 font-mono-tabular text-[11px] text-[#D4D4D8]">
                    <span>
                      Mini Tela (Canvas binário):{' '}
                      {miniBlackPipelineStats.sourceWidth > 0 &&
                      miniBlackPipelineStats.sourceHeight > 0
                        ? `${miniBlackPipelineStats.sourceWidth}×${miniBlackPipelineStats.sourceHeight}`
                        : 'Origem'}{' '}
                      →{' '}
                      {miniBlackPipelineStats.lastWidth > 0 &&
                      miniBlackPipelineStats.lastHeight > 0
                        ? `${miniBlackPipelineStats.lastWidth}×${miniBlackPipelineStats.lastHeight}`
                        : 'Aguardando'}
                    </span>
                    <span>
                      {miniBlackPipelineStats.deliveredFps} /{' '}
                      {miniBlackPipelineStats.targetFps} FPS ·{' '}
                      {miniBlackPipelineStats.lastEncodeMs} ms/fr
                      {miniBlackPipelineStats.droppedOverload > 0
                        ? ` · ${miniBlackPipelineStats.droppedOverload} desc.`
                        : ''}
                    </span>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Real WebRTC Audio Telemetry */}
          <div className="pt-3 border-t border-white/[0.06] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold uppercase tracking-wider text-[#A1A1AA]">
                Diagnóstico de áudio (WebRTC real)
              </span>
              <span className="text-[11px] font-mono-tabular text-[#71717A]">
                {formatOriginSurfaceAndApm(streamInfo?.originDiagnostics?.audio)}
              </span>
            </div>

            {!audioTrack ? (
              <p className="text-xs text-[#71717A]">
                {streamInfo?.hasTabAudio === false
                  ? 'O transmissor não compartilhou faixa de áudio nesta transmissão.'
                  : 'Aguardando faixa de áudio do transmissor...'}
              </p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div>
                  <span className="block text-[#71717A]">
                    Codec / Amostragem / Canais
                  </span>
                  <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                    {viewerAudioStats?.codec ?? 'Indisponível'}
                  </span>
                  <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                    {formatAudioSampleAndChannels(
                      viewerAudioStats?.sampleRate ??
                        streamInfo?.originDiagnostics?.audio?.sampleRate ??
                        null,
                      viewerAudioStats?.channelCount ??
                        streamInfo?.originDiagnostics?.audio?.channelCount ??
                        null,
                      viewerAudioStats?.stereoSignaled ?? null,
                    )}
                  </span>
                </div>

                <div>
                  <span className="block text-[#71717A]">
                    Bitrate de áudio (Rec. / Env.)
                  </span>
                  <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                    {formatBitrate(viewerAudioStats?.bitrateBps ?? null)}
                  </span>
                  <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                    Env.:{' '}
                    {formatBitrate(
                      streamInfo?.originDiagnostics?.audio?.bitrateBps ?? null,
                    )}{' '}
                    · Faixa:{' '}
                    {viewerAudioStats?.trackState === 'live'
                      ? 'Ativa'
                      : viewerAudioStats?.trackState === 'ended'
                        ? 'Encerrada'
                        : 'Indisponível'}
                  </span>
                </div>

                <div>
                  <span className="block text-[#71717A]">
                    Volume / Ganho / Clipping
                  </span>
                  <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                    {viewerAudioStats?.isMuted
                      ? 'Mudo'
                      : `${viewerAudioStats?.appliedVolumePercent ?? Math.round(volume * 100)}%`}{' '}
                    · {viewerAudioStats?.gainDbLabel ?? '0 dB (Original)'}
                  </span>
                  <span
                    className={`mt-0.5 block text-[11px] font-mono-tabular ${
                      viewerAudioStats?.clippingDetected === true ||
                      streamInfo?.originDiagnostics?.audio?.clippingDetected ===
                        true
                        ? 'text-[#EF4444]'
                        : 'text-[#71717A]'
                    }`}
                  >
                    {viewerAudioStats?.clippingDetected === true ||
                    streamInfo?.originDiagnostics?.audio?.clippingDetected ===
                      true
                      ? 'Saturação/Clipping detectado'
                      : viewerAudioStats?.audioLevel !== null &&
                          viewerAudioStats?.audioLevel !== undefined
                        ? `Nível limpo (${Math.round(viewerAudioStats.audioLevel * 100)}%)`
                        : 'Nível: Indisponível'}
                  </span>
                </div>

                <div>
                  <span className="block text-[#71717A]">
                    Jitter / Jitter buffer / Perda
                  </span>
                  <span className="mt-0.5 block font-mono-tabular text-sm font-medium text-white">
                    Jitter:{' '}
                    {viewerAudioStats?.jitterMs !== null &&
                    viewerAudioStats?.jitterMs !== undefined
                      ? `${viewerAudioStats.jitterMs} ms`
                      : 'Indisponível'}
                    {viewerAudioStats?.packetLossRate !== null &&
                    viewerAudioStats?.packetLossRate !== undefined
                      ? ` · ${(viewerAudioStats.packetLossRate * 100).toFixed(1).replace('.', ',')}%`
                      : ''}
                  </span>
                  <span className="mt-0.5 block text-[11px] font-mono-tabular text-[#71717A]">
                    Buffer:{' '}
                    {viewerAudioStats?.jitterBufferMs !== null &&
                    viewerAudioStats?.jitterBufferMs !== undefined
                      ? `${viewerAudioStats.jitterBufferMs} ms`
                      : 'Indisponível'}
                    {viewerAudioStats?.playoutDelayMs !== null &&
                    viewerAudioStats?.playoutDelayMs !== undefined
                      ? ` · Playout ${viewerAudioStats.playoutDelayMs} ms`
                      : ''}
                    {viewerAudioStats?.concealedSamplesDelta !== null &&
                    viewerAudioStats?.concealedSamplesDelta !== undefined
                      ? ` · Ocult. ${viewerAudioStats.concealedSamplesDelta} smp`
                      : ''}
                  </span>
                </div>
              </div>
            )}
          </div>

          {videoRecoveryEvents.length > 0 && (
            <div className="pt-3 border-t border-white/[0.06] space-y-1.5">
              <span className="block text-[11px] font-semibold uppercase tracking-wider text-[#A1A1AA]">
                Recuperação automática de vídeo (últimos eventos)
              </span>
              <div className="space-y-1">
                {videoRecoveryEvents.slice(0, 3).map((ev) => (
                  <p
                    key={ev.id}
                    className="text-[11px] font-mono-tabular text-[#A1A1AA] flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="truncate">
                      {new Date(ev.timestamp).toLocaleTimeString('pt-BR')} · {ev.cause} ({ev.action})
                    </span>
                    <span
                      className={
                        ev.status === 'recovered' ? 'text-[#86EFAC]' : 'text-[#FCA5A5]'
                      }
                    >
                      {ev.status === 'recovered'
                        ? `Recuperado${ev.durationMs !== null ? ` em ${ev.durationMs} ms` : ''}`
                        : 'Recuperando...'}
                    </span>
                  </p>
                ))}
              </div>
            </div>
          )}
        </div>
        )}
      </main>

      {canUseMiniBlack &&
        !window.blackStreamDesktop?.toggleElectronMiniBlack &&
        miniPlayerMode === 'in-app' &&
        !endedReason &&
        !requiresCodePrompt && (
        <MiniPlayerOverlay
          videoTrack={videoTrack}
          title={streamInfo?.title || 'BLACK STREAM'}
          hotkeyLabel={shortcutMap?.miniBlackToggle?.label || 'F9'}
          volume={volume}
          muted={muted}
          localPaused={localPaused}
          onToggleMute={() => setMuted((m) => !m)}
          onChangeVolume={(next) => {
            setVolume(next);
            if (next > 0 && muted) setMuted(false);
          }}
          onTogglePlayPause={handleToggleLocalPlayPause}
          onReturnToNormal={() => void handleCloseMiniPlayer()}
          onCloseMiniPlayer={() => void handleCloseMiniPlayer()}
        />
      )}

      {canUseMiniBlack &&
        miniPlayerMode === 'document-pip' &&
        docPipContainer &&
        !endedReason &&
        !requiresCodePrompt &&
        createPortal(
          <MiniBlackDocumentPip
            videoTrack={videoTrack}
            title={streamInfo?.title || 'BLACK STREAM'}
            hotkeyLabel={shortcutMap?.miniBlackToggle?.label || 'F9'}
            muted={muted}
            volume={volume}
            localPaused={localPaused}
            canPlaybackAudio={canPlaybackAudio}
            hasAudioTrack={Boolean(audioTrack)}
            selectedQuality={selectedQuality}
            availableQualities={availablePiPQualities}
            resolutionText={
              receivedStats.width && receivedStats.height
                ? `${receivedStats.width}×${receivedStats.height}`
                : '--'
            }
            fpsText={
              receivedStats.fps !== null ? `${receivedStats.fps} FPS` : '--'
            }
            connectionLabel={connStatus.label}
            isReconnecting={
              connectionState === ConnectionState.Connecting ||
              connectionState === ConnectionState.Reconnecting
            }
            onToggleMute={() => setMuted((m) => !m)}
            onChangeVolume={(next) => {
              setVolume(next);
              if (next > 0 && muted) setMuted(false);
            }}
            onUnlockAudio={() => void handleUnlockAudio()}
            onTogglePlayPause={handleToggleLocalPlayPause}
            onSelectQuality={handleSelectQuality}
            onSafeReconnect={handleSafeReconnect}
            onReturnToNormal={() => {
              void handleCloseMiniPlayer();
              try {
                window.focus();
              } catch {
                // ignore
              }
            }}
            onClose={() => void handleCloseMiniPlayer()}
            onVideoElement={(pipEl) => {
              docPipVideoElRef.current = pipEl;
            }}
            onPresentedTiming={(snap) => {
              setMiniBlackPresentedTiming(snap);
            }}
          />,
          docPipContainer,
        )}
    </div>
  );
}
