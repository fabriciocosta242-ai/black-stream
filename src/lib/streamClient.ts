import {
  type AdminStreamDiagnosticsResponse,
  type ConnectedStreamViewer,
  type GuestInviteActionResponse,
  type JoinStreamResponse,
  type OriginEncoderTelemetry,
  type P2PConnectionPath,
  type PublicStream,
  type RejoinStreamResponse,
  type StartStreamRequest,
  type StartStreamResponse,
  QUALITY_PRESETS,
  type StreamFps,
  type StreamMode,
  type StreamQuality,
} from '../shared/types';
import { isBackendApiAvailable, resolveApiUrl } from './apiBase';
import { isElectronDesktopEnvironment } from './platform';
import { getPlatformRuntimeTerm } from './streamStabilityTracker';
import {
  applyRawDisplayAudioConstraints,
  buildRawDisplayAudioConstraints,
} from './audioOptimization';
import {
  fetchWithAuthRetry,
  fetchConfigStatus,
  getStoredGuestStreamSessionToken,
  JoinStreamError,
  joinGuestStreamByInvite,
  joinStreamByCode,
  setStoredGuestStreamSessionToken,
  subscribeStreamEvents,
  useLiveStreams,
  type StreamEventSubscription,
} from './streamDirectory';

export {
  fetchConfigStatus,
  JoinStreamError,
  joinGuestStreamByInvite,
  joinStreamByCode,
  subscribeStreamEvents,
  useLiveStreams,
  type StreamEventSubscription,
};

const HOST_ID_STORAGE_KEY = 'black_stream_host_name_v1';

function streamBasePath(streamMode: StreamMode = 'friends'): string {
  return streamMode === 'guest-private' ? '/api/guest/streams' : '/api/streams';
}

export function getOrCreateAutoHostName(): string {
  try {
    const existing = localStorage.getItem(HOST_ID_STORAGE_KEY);
    if (existing && existing.trim().length > 0) {
      return existing.trim();
    }
    const randomTag = Math.floor(1000 + Math.random() * 9000);
    const created = `Amigo #${randomTag}`;
    localStorage.setItem(HOST_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return `Amigo #${Math.floor(1000 + Math.random() * 9000)}`;
  }
}

export async function fetchAdminStreamDiagnostics(): Promise<AdminStreamDiagnosticsResponse> {
  const res = await fetchWithAuthRetry('/api/admin/streams/diagnostics');
  const data = (await res.json()) as AdminStreamDiagnosticsResponse & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Falha ao carregar diagnósticos de transmissão.');
  }
  return data;
}

export class StartStreamError extends Error {
  status: number;
  code: string | null;
  canFallbackToP2p: boolean;
  requiresAuth: boolean;

  constructor(
    message: string,
    status: number,
    code: string | null = null,
    canFallbackToP2p = false,
    requiresAuth = false,
  ) {
    super(message);
    this.name = 'StartStreamError';
    this.status = status;
    this.code = code;
    this.canFallbackToP2p = canFallbackToP2p;
    this.requiresAuth = requiresAuth;
  }
}

export async function startStreamSession(
  payload: StartStreamRequest,
  streamMode: StreamMode = 'friends',
): Promise<StartStreamResponse> {
  const endpoint =
    streamMode === 'guest-private'
      ? '/api/guest/streams/start'
      : '/api/streams/start';
  const res = await fetchWithAuthRetry(endpoint, {
    method: 'POST',
    extraHeaders: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    retryOn401: streamMode !== 'guest-private',
  });
  const data = (await res.json()) as StartStreamResponse & {
    error?: string;
    code?: string;
    canFallbackToP2p?: boolean;
    requiresAuth?: boolean;
  };
  if (!res.ok) {
    throw new StartStreamError(
      data.error || 'Não foi possível iniciar a transmissão.',
      res.status,
      typeof data.code === 'string' ? data.code : null,
      Boolean(data.canFallbackToP2p),
      Boolean(data.requiresAuth) || res.status === 401,
    );
  }
  if (streamMode === 'guest-private' && data.guestSessionToken) {
    setStoredGuestStreamSessionToken(data.guestSessionToken);
  }
  return data;
}

export async function confirmStreamLive(
  roomName: string,
  hostSecret: string,
  metadata: Partial<StartStreamRequest>,
  streamMode: StreamMode = 'friends',
): Promise<PublicStream> {
  const extraHeaders = {
    'Content-Type': 'application/json',
    'X-Host-Secret': hostSecret,
  };
  const endpoint = `${streamBasePath(streamMode)}/${encodeURIComponent(roomName)}/confirm`;
  const maxAttempts = isElectronDesktopEnvironment() ? 2 : 1;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetchWithAuthRetry(endpoint, {
        method: 'POST',
        extraHeaders,
        body: JSON.stringify(metadata),
      });
      const data = (await res.json()) as { stream?: PublicStream; error?: string };
      if (res.ok && data.stream) {
        return data.stream;
      }
      lastError = new Error(data.error || 'Erro ao publicar transmissão.');
      if (attempt < maxAttempts && (res.status >= 500 || res.status === 401)) {
        await new Promise((resolve) => setTimeout(resolve, 450));
        continue;
      }
      throw lastError;
    } catch (err) {
      lastError =
        err instanceof Error
          ? err
          : new Error('Erro ao publicar transmissão.');
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 450));
        continue;
      }
      throw lastError;
    }
  }

  throw lastError ?? new Error('Erro ao publicar transmissão.');
}

export async function sendStreamHeartbeat(
  roomName: string,
  hostSecret: string,
  payload: {
    viewerCount?: number;
    quality?: StreamQuality;
    fps?: StreamFps;
    actualWidth?: number | null;
    actualHeight?: number | null;
    actualFps?: number | null;
    hasTabAudio?: boolean;
    displaySurface?: 'browser' | 'window' | 'monitor' | 'unknown';
    originDiagnostics?: OriginEncoderTelemetry | null;
    p2pConnectionPath?: P2PConnectionPath;
  },
  streamMode: StreamMode = 'friends',
  onConnectedViewers?: (viewers: ConnectedStreamViewer[]) => void,
  options?: {
    onNotFound?: () => void;
    onEnded?: () => void;
  },
): Promise<PublicStream | null> {
  try {
    const url = `${streamBasePath(streamMode)}/${encodeURIComponent(roomName)}/heartbeat`;
    const body = JSON.stringify(payload);
    const res = await fetchWithAuthRetry(url, {
      method: 'POST',
      extraHeaders: {
        'Content-Type': 'application/json',
        'X-Host-Secret': hostSecret,
      },
      body,
    });
    if (res.status === 410) {
      options?.onEnded?.();
      return null;
    }
    if (res.status === 404) {
      options?.onNotFound?.();
      return null;
    }
    if (!res.ok) return null;
    const data = (await res.json()) as {
      stream?: PublicStream;
      connectedViewers?: ConnectedStreamViewer[];
    };
    if (onConnectedViewers && Array.isArray(data.connectedViewers)) {
      onConnectedViewers(data.connectedViewers);
    }
    return data.stream ?? null;
  } catch {
    return null;
  }
}

export async function refreshStreamIceCredentials(params: {
  roomName: string;
  streamMode?: StreamMode;
  hostSecret?: string | null;
  peerId?: string | null;
}): Promise<import('../shared/types').P2PSignalingBootstrap | null> {
  const { roomName, streamMode = 'friends', hostSecret = null, peerId = null } = params;
  try {
    const url = `${streamBasePath(streamMode)}/${encodeURIComponent(roomName)}/refresh-ice`;
    const extraHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (hostSecret) {
      extraHeaders['X-Host-Secret'] = hostSecret;
    }
    const res = await fetchWithAuthRetry(url, {
      method: 'POST',
      extraHeaders,
      body: JSON.stringify(peerId ? { peerId } : {}),
      retryOn401: streamMode !== 'guest-private',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      p2p?: import('../shared/types').P2PSignalingBootstrap;
    };
    return data.p2p ?? null;
  } catch {
    return null;
  }
}

export interface EndStreamSessionResult {
  ok: boolean;
  status: number;
  error: string | null;
}

export async function endStreamSession(
  roomName: string,
  hostSecret: string,
  streamMode: StreamMode = 'friends',
): Promise<EndStreamSessionResult> {
  // Prefer Electron main-process authenticated proxy teardown on Desktop so the
  // request cannot be cancelled if the user closes the window immediately after stopping.
  const desktopBridge =
    typeof window !== 'undefined' ? window.blackStreamDesktop : undefined;
  if (typeof desktopBridge?.endDesktopBroadcastSession === 'function') {
    try {
      const guestSessionToken =
        streamMode === 'guest-private' ? getStoredGuestStreamSessionToken() : null;
      const mainRes = await desktopBridge.endDesktopBroadcastSession({
        roomName,
        hostSecret,
        streamMode,
        guestSessionToken,
      });
      if (mainRes?.ok) {
        return {
          ok: true,
          status: typeof mainRes.status === 'number' ? mainRes.status : 200,
          error: null,
        };
      }
    } catch {
      // Fall through to standard authenticated HTTP teardown below
    }
  }

  const url = `${streamBasePath(streamMode)}/${encodeURIComponent(roomName)}/end`;
  const body = JSON.stringify({ hostSecret });
  let lastStatus = 0;
  let lastError: string | null = null;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const res = await fetchWithAuthRetry(url, {
        method: 'POST',
        extraHeaders: {
          'Content-Type': 'application/json',
          'X-Host-Secret': hostSecret,
        },
        body,
        retryOn401: streamMode !== 'guest-private',
      });
      lastStatus = res.status;
      if (res.ok || res.status === 404 || res.status === 410) {
        return { ok: true, status: res.status, error: null };
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Falha de rede ao encerrar transmissão.';
    }
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  return {
    ok: false,
    status: lastStatus,
    error: lastError ?? 'Não foi possível confirmar o encerramento no servidor.',
  };
}

export function sendEndStreamBeacon(
  roomName: string,
  hostSecret: string,
  streamMode: StreamMode = 'friends',
): void {
  if (!isBackendApiAvailable()) return;
  try {
    const url = resolveApiUrl(
      `${streamBasePath(streamMode)}/${encodeURIComponent(roomName)}/end`,
    );
    const body = JSON.stringify({ hostSecret });
    const guestToken =
      streamMode === 'guest-private' ? getStoredGuestStreamSessionToken() : null;
    const isCrossOrigin = /^https?:\/\//i.test(url);
    if (isCrossOrigin || !navigator.sendBeacon) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        'X-Host-Secret': hostSecret,
      };
      if (guestToken) {
        headers['X-Guest-Stream-Session'] = guestToken;
      }
      void fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers,
        body,
        keepalive: true,
      });
    } else {
      navigator.sendBeacon(url, new Blob([body], { type: 'text/plain' }));
    }
  } catch {
    // Ignore errors during unload
  }
}

export async function revokeGuestStreamInvite(
  roomName: string,
  hostSecret: string,
): Promise<GuestInviteActionResponse> {
  const res = await fetchWithAuthRetry(
    `/api/guest/streams/${encodeURIComponent(roomName)}/invite/revoke`,
    {
      method: 'POST',
      extraHeaders: {
        'Content-Type': 'application/json',
        'X-Host-Secret': hostSecret,
      },
      body: JSON.stringify({}),
    },
  );
  const data = (await res.json()) as GuestInviteActionResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || 'Não foi possível revogar o convite.');
  }
  return data;
}

export async function regenerateGuestStreamInvite(
  roomName: string,
  hostSecret: string,
  inviteExpiresInMinutes?: number | null,
): Promise<GuestInviteActionResponse> {
  const res = await fetchWithAuthRetry(
    `/api/guest/streams/${encodeURIComponent(roomName)}/invite/regenerate`,
    {
      method: 'POST',
      extraHeaders: {
        'Content-Type': 'application/json',
        'X-Host-Secret': hostSecret,
      },
      body: JSON.stringify(
        inviteExpiresInMinutes !== undefined ? { inviteExpiresInMinutes } : {},
      ),
    },
  );
  const data = (await res.json()) as GuestInviteActionResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || 'Não foi possível gerar um novo convite.');
  }
  return data;
}

export interface RejoinRestoreMetadata {
  restoreIfMissing: true;
  title?: string;
  quality?: StreamQuality;
  fps?: StreamFps;
  actualWidth?: number | null;
  actualHeight?: number | null;
  actualFps?: number | null;
  hasTabAudio?: boolean;
  displaySurface?: StartStreamRequest['displaySurface'];
  isPrivate?: boolean;
  inviteCode?: string | null;
  p2pChannelId?: string | null;
}

export async function rejoinStreamSession(
  roomName: string,
  hostSecret: string,
  streamMode: StreamMode = 'friends',
  restoreMetadata?: RejoinRestoreMetadata,
): Promise<RejoinStreamResponse> {
  const extraHeaders = {
    'Content-Type': 'application/json',
    'X-Host-Secret': hostSecret,
  };
  const res = await fetchWithAuthRetry(
    `${streamBasePath(streamMode)}/${encodeURIComponent(roomName)}/rejoin`,
    {
      method: 'POST',
      extraHeaders,
      ...(restoreMetadata ? { body: JSON.stringify(restoreMetadata) } : {}),
      retryOn401: streamMode !== 'guest-private',
    },
  );
  const data = (await res.json()) as RejoinStreamResponse & { error?: string };
  if (!res.ok) {
    const err = new Error(
      data.error || 'Não foi possível reconectar à sala.',
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function joinStreamSession(
  roomName: string,
  accessCode?: string,
  streamMode: StreamMode = 'friends',
): Promise<JoinStreamResponse> {
  const endpoint =
    streamMode === 'guest-private'
      ? `/api/guest/streams/${encodeURIComponent(roomName)}/join`
      : `/api/streams/${encodeURIComponent(roomName)}/join`;
  const body =
    streamMode === 'guest-private'
      ? accessCode
        ? { inviteCode: accessCode }
        : {}
      : accessCode
        ? { accessCode }
        : {};
  const res = await fetchWithAuthRetry(endpoint, {
    method: 'POST',
    extraHeaders: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    retryOn401: streamMode !== 'guest-private',
  });
  const data = (await res.json()) as JoinStreamResponse & {
    error?: string;
    requiresAccessCode?: boolean;
    requiresAuth?: boolean;
    accessDenied?: boolean;
  };
  if (!res.ok) {
    throw new JoinStreamError(
      data.error || 'Não foi possível entrar na transmissão.',
      res.status,
      Boolean(data.requiresAccessCode),
      {
        requiresAuth:
          streamMode === 'guest-private'
            ? false
            : Boolean(data.requiresAuth) || res.status === 401,
        accessDenied: Boolean(data.accessDenied) || res.status === 403,
      },
    );
  }
  if (streamMode === 'guest-private' && data.guestSessionToken) {
    setStoredGuestStreamSessionToken(data.guestSessionToken);
  }
  return data;
}

export function leaveStreamSession(
  roomName: string,
  viewerIdentity: string,
  streamMode: StreamMode = 'friends',
): void {
  if (!isBackendApiAvailable()) return;
  try {
    const url = resolveApiUrl(
      `${streamBasePath(streamMode)}/${encodeURIComponent(roomName)}/leave`,
    );
    const body = JSON.stringify({ viewerIdentity });
    if (navigator.sendBeacon) {
      navigator.sendBeacon(url, new Blob([body], { type: 'text/plain' }));
    } else {
      void fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
      });
    }
  } catch {
    // Ignore errors
  }
}

export type ScreenCaptureErrorReason =
  | 'iframe-policy'
  | 'system-denied'
  | 'user-cancelled'
  | 'unsupported'
  | 'unknown';

export class ScreenCaptureError extends Error {
  reason: ScreenCaptureErrorReason;
  rawDetail: string;

  constructor(
    reason: ScreenCaptureErrorReason,
    message: string,
    rawDetail = '',
  ) {
    super(message);
    this.name = 'ScreenCaptureError';
    this.reason = reason;
    this.rawDetail = rawDetail;
  }
}

export interface DisplayCaptureSupport {
  supported: boolean;
  inIframe: boolean;
  policyAllowed: boolean;
}

export function checkDisplayCaptureSupport(): DisplayCaptureSupport {
  const supported = Boolean(
    typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getDisplayMedia === 'function',
  );

  let inIframe = false;
  try {
    inIframe = window.self !== window.top;
  } catch {
    inIframe = true;
  }

  let policyAllowed = true;
  try {
    const doc = document as Document & {
      permissionsPolicy?: { allowsFeature?: (name: string) => boolean };
      featurePolicy?: { allowsFeature?: (name: string) => boolean };
    };
    const policyApi = doc.permissionsPolicy || doc.featurePolicy;
    if (policyApi && typeof policyApi.allowsFeature === 'function') {
      policyAllowed = policyApi.allowsFeature('display-capture');
    }
  } catch {
    // Ignore unsupported policy introspection
  }

  return { supported, inIframe, policyAllowed };
}

export interface VideoTrackCaptureMetadata {
  displaySurface: 'browser' | 'window' | 'monitor' | 'unknown';
  settingsWidth: number | null;
  settingsHeight: number | null;
  settingsFps: number | null;
  capabilitiesMinFps: number | null;
  capabilitiesMaxFps: number | null;
  constraintsIdealFps: number | null;
  constraintsMaxFps: number | null;
}

function readConstrainULongOrDouble(
  val: unknown,
  field: 'min' | 'max' | 'ideal' | 'exact',
): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return Math.round(val);
  }
  if (val && typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const candidate = obj[field] ?? obj.exact ?? obj.ideal;
    if (
      typeof candidate === 'number' &&
      Number.isFinite(candidate) &&
      candidate > 0
    ) {
      return Math.round(candidate);
    }
  }
  return null;
}

export function readVideoTrackCaptureMetadata(
  videoTrack: MediaStreamTrack | null | undefined,
): VideoTrackCaptureMetadata {
  const empty: VideoTrackCaptureMetadata = {
    displaySurface: 'unknown',
    settingsWidth: null,
    settingsHeight: null,
    settingsFps: null,
    capabilitiesMinFps: null,
    capabilitiesMaxFps: null,
    constraintsIdealFps: null,
    constraintsMaxFps: null,
  };
  if (!videoTrack) return empty;

  let displaySurface: VideoTrackCaptureMetadata['displaySurface'] = 'unknown';
  let settingsWidth: number | null = null;
  let settingsHeight: number | null = null;
  let settingsFps: number | null = null;

  try {
    const settings = videoTrack.getSettings() as MediaTrackSettings & {
      displaySurface?: string;
    };
    if (
      settings.displaySurface === 'browser' ||
      settings.displaySurface === 'window' ||
      settings.displaySurface === 'monitor'
    ) {
      displaySurface = settings.displaySurface;
    }
    if (typeof settings.width === 'number' && settings.width > 0) {
      settingsWidth = Math.round(settings.width);
    }
    if (typeof settings.height === 'number' && settings.height > 0) {
      settingsHeight = Math.round(settings.height);
    }
    if (typeof settings.frameRate === 'number' && settings.frameRate > 0) {
      settingsFps = Math.round(settings.frameRate);
    }
  } catch {
    // Ignore unsupported getSettings
  }

  let capabilitiesMinFps: number | null = null;
  let capabilitiesMaxFps: number | null = null;
  try {
    if (typeof videoTrack.getCapabilities === 'function') {
      const caps = videoTrack.getCapabilities() as MediaTrackCapabilities & {
        frameRate?: { min?: number; max?: number };
      };
      if (typeof caps.frameRate?.min === 'number' && caps.frameRate.min > 0) {
        capabilitiesMinFps = Math.round(caps.frameRate.min);
      }
      if (typeof caps.frameRate?.max === 'number' && caps.frameRate.max > 0) {
        capabilitiesMaxFps = Math.round(caps.frameRate.max);
      }
    }
  } catch {
    // Ignore unsupported getCapabilities
  }

  let constraintsIdealFps: number | null = null;
  let constraintsMaxFps: number | null = null;
  try {
    if (typeof videoTrack.getConstraints === 'function') {
      const c = videoTrack.getConstraints();
      constraintsIdealFps = readConstrainULongOrDouble(c?.frameRate, 'ideal');
      constraintsMaxFps = readConstrainULongOrDouble(c?.frameRate, 'max');
    }
  } catch {
    // Ignore unsupported getConstraints
  }

  return {
    displaySurface,
    settingsWidth,
    settingsHeight,
    settingsFps,
    capabilitiesMinFps,
    capabilitiesMaxFps,
    constraintsIdealFps,
    constraintsMaxFps,
  };
}

export interface ScreenCaptureResult {
  mediaStream?: MediaStream;
  videoTrack: MediaStreamTrack;
  audioTrack: MediaStreamTrack | null;
  displaySurface: 'browser' | 'window' | 'monitor' | 'unknown';
  actualWidth: number | null;
  actualHeight: number | null;
  actualFps: number | null;
  capabilityMaxFps: number | null;
  constraintsMaxFps: number | null;
  hasTabAudio: boolean;
  audioNotice: string | null;
  qualityNotice: string | null;
}

export async function captureExclusiveTabScreen(
  quality: StreamQuality,
  fps: StreamFps,
  preferredSurface: 'monitor' | 'window' | 'browser' = 'monitor',
  options?: { allowSystemAudioOnWindow?: boolean },
): Promise<ScreenCaptureResult> {
  const allowSystemAudioOnWindow = Boolean(options?.allowSystemAudioOnWindow);
  const support = checkDisplayCaptureSupport();

  if (!support.supported) {
    throw new ScreenCaptureError(
      'unsupported',
      'Este navegador não suporta compartilhamento de tela (getDisplayMedia). Use o Google Chrome ou Edge no computador.',
    );
  }

  if (!support.policyAllowed) {
    throw new ScreenCaptureError(
      'iframe-policy',
      'O preview incorporado está bloqueando a permissão de captura de tela do Chrome (display-capture). Abra o BLACK STREAM em uma nova guia do Chrome.',
      'permissions-policy: display-capture disallowed',
    );
  }

  const rawAudioConstraints = buildRawDisplayAudioConstraints();
  const initialMaxFps = resolveCaptureConstraintMaxFps(fps);
  const baseVideoConstraints: MediaTrackConstraints = {
    frameRate: { ideal: fps, max: initialMaxFps },
  };
  const preferredVideoConstraints = {
    ...baseVideoConstraints,
    displaySurface: preferredSurface,
  } as MediaTrackConstraints;

  const constraints: DisplayMediaStreamOptions & Record<string, unknown> = {
    video: preferredVideoConstraints,
    audio: rawAudioConstraints,
    // Prefer Entire Screen (monitor) by default while allowing audio on monitor & per-window captures.
    monitorTypeSurfaces: 'include',
    systemAudio: 'include',
    windowAudio: 'window',
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
  };

  let mediaStream: MediaStream;
  try {
    mediaStream = await navigator.mediaDevices.getDisplayMedia(constraints);
  } catch (err) {
    if (err instanceof Error) {
      const msgLower = err.message.toLowerCase();

      if (err.name === 'OverconstrainedError' || err.name === 'TypeError') {
        try {
          // First fallback: keep video FPS and raw non-APM audio without optional surface/windowAudio/ideal dimension hints
          mediaStream = await navigator.mediaDevices.getDisplayMedia({
            video: baseVideoConstraints,
            audio: {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
            },
            systemAudio: 'include',
            selfBrowserSurface: 'exclude',
          } as DisplayMediaStreamOptions);
        } catch (fallbackErr) {
          if (
            fallbackErr instanceof Error &&
            (fallbackErr.name === 'TypeError' ||
              fallbackErr.name === 'OverconstrainedError')
          ) {
            mediaStream = await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: true,
            });
          } else {
            throw fallbackErr;
          }
        }
      } else if (
        err.name === 'NotAllowedError' ||
        err.name === 'SecurityError'
      ) {
        const isDesktop = isElectronDesktopEnvironment();
        const runtimeTerm = getPlatformRuntimeTerm('chrome-or-app');
        if (
          msgLower.includes('policy') ||
          msgLower.includes('disallowed') ||
          msgLower.includes('feature')
        ) {
          throw new ScreenCaptureError(
            'iframe-policy',
            isDesktop
              ? 'O aplicativo Desktop bloqueou a política de captura de tela. Reinicie o aplicativo.'
              : 'O navegador bloqueou a captura de tela dentro deste quadro (iframe). Abra o BLACK STREAM em uma nova guia do Chrome para compartilhar sua tela.',
            `${err.name}: ${err.message}`,
          );
        }
        if (msgLower.includes('system')) {
          throw new ScreenCaptureError(
            'system-denied',
            `O sistema operacional bloqueou a gravação de tela para ${runtimeTerm}. Ative a permissão de Gravação de Tela nas configurações de privacidade do sistema e reabra ${runtimeTerm}.`,
            `${err.name}: ${err.message}`,
          );
        }
        throw new ScreenCaptureError(
          'user-cancelled',
          isDesktop
            ? 'Compartilhamento cancelado no seletor de captura do aplicativo Desktop.'
            : support.inIframe
              ? 'Compartilhamento cancelado ou bloqueado pelo quadro incorporado. Se o seletor do Chrome não abriu, abra o BLACK STREAM em uma nova guia.'
              : 'Compartilhamento cancelado no seletor do Chrome.',
          `${err.name}: ${err.message}`,
        );
      } else {
        throw new ScreenCaptureError(
          'unknown',
          `Não foi possível iniciar a captura de tela: ${err.message}`,
          `${err.name}: ${err.message}`,
        );
      }
    } else {
      throw new ScreenCaptureError(
        'unknown',
        'Não foi possível iniciar a captura de tela.',
      );
    }
  }

  const videoTrack = mediaStream.getVideoTracks()[0];
  if (!videoTrack) {
    mediaStream.getTracks().forEach((t) => t.stop());
    throw new Error('Nenhuma faixa de vídeo foi capturada.');
  }

  const appliedCapture = await applyVideoCaptureConstraints(
    videoTrack,
    quality,
    fps,
  );
  const {
    displaySurface,
    actualWidth,
    actualHeight,
    actualFps,
    capabilityMaxFps,
    constraintsMaxFps,
    qualityNotice,
  } = appliedCapture;

  // Treat monitor, window, and browser surfaces independently without ever
  // falling back to microphone or leaking general system audio into a window share.
  const rawAudioTracks = mediaStream.getAudioTracks();
  let audioTrack: MediaStreamTrack | null = null;
  let audioNotice: string | null = null;

  const isSystemAudioLabel = (label: string) => {
    const l = label.toLowerCase();
    return (
      l.includes('system audio') ||
      l.includes('áudio do sistema') ||
      l.includes('entire screen') ||
      l.includes('desktop audio')
    );
  };

  const keepSingleLiveAudioTrack = async (
    chosen: MediaStreamTrack,
  ): Promise<MediaStreamTrack> => {
    for (const track of rawAudioTracks) {
      if (track !== chosen) {
        track.stop();
        mediaStream.removeTrack(track);
      }
    }
    await applyRawDisplayAudioConstraints(chosen);
    return chosen;
  };

  const stopAllAudioTracks = () => {
    for (const track of rawAudioTracks) {
      track.stop();
      mediaStream.removeTrack(track);
    }
  };

  const liveAudioCandidate =
    rawAudioTracks.find((t) => t.kind === 'audio' && t.readyState === 'live') ??
    null;

  if (displaySurface === 'monitor') {
    if (liveAudioCandidate) {
      audioTrack = await keepSingleLiveAudioTrack(liveAudioCandidate);
    } else {
      stopAllAudioTracks();
      audioNotice = isElectronDesktopEnvironment()
        ? 'Tela inteira compartilhada sem áudio. O Windows ou o aplicativo Desktop não disponibilizou faixa de áudio para esta tela (verifique a opção de captura de áudio).'
        : 'Tela inteira compartilhada sem áudio. O Chrome ou o sistema operacional não disponibilizou faixa de áudio para esta tela (ou a opção de compartilhar áudio não foi marcada no seletor).';
    }
  } else if (displaySurface === 'window') {
    // Preserve strict isolated window audio by default: only keep system loopback audio
    // when the user explicitly opted in via the desktop picker with full disclosure.
    if (
      liveAudioCandidate &&
      !isSystemAudioLabel(liveAudioCandidate.label || '')
    ) {
      audioTrack = await keepSingleLiveAudioTrack(liveAudioCandidate);
      if (allowSystemAudioOnWindow) {
        audioNotice =
          'Áudio geral do sistema ativo nesta janela (inclui todos os sons do Windows, como jogo, Discord e navegador — o Electron/Windows não isola o áudio apenas desta janela).';
      }
    } else if (liveAudioCandidate && allowSystemAudioOnWindow) {
      audioTrack = await keepSingleLiveAudioTrack(liveAudioCandidate);
      audioNotice =
        'Áudio geral do sistema ativo nesta janela (inclui todos os sons do Windows, como jogo, Discord e navegador — o Electron/Windows não isola o áudio apenas desta janela).';
    } else {
      stopAllAudioTracks();
      audioNotice = liveAudioCandidate
        ? 'Áudio geral do sistema bloqueado para esta janela para não vazar Discord/navegador. Para incluir som, ative explicitamente o áudio geral do sistema ou compartilhe uma Tela inteira / Guia do Chrome.'
        : 'Janela compartilhada sem áudio. O Windows/Electron não isola nativamente o áudio de uma única janela sem um módulo WASAPI dedicado.';
    }
  } else if (displaySurface === 'browser') {
    if (liveAudioCandidate) {
      audioTrack = await keepSingleLiveAudioTrack(liveAudioCandidate);
    } else {
      stopAllAudioTracks();
      audioNotice =
        'Guia do Chrome compartilhada sem áudio. O navegador não retornou faixa de áudio (marque "Compartilhar áudio da guia" no seletor do Chrome).';
    }
  } else {
    // Unknown displaySurface: keep isolated audio track if non-system, otherwise clear notice
    if (
      liveAudioCandidate &&
      !isSystemAudioLabel(liveAudioCandidate.label || '')
    ) {
      audioTrack = await keepSingleLiveAudioTrack(liveAudioCandidate);
    } else {
      stopAllAudioTracks();
      audioNotice = liveAudioCandidate
        ? 'Áudio geral do sistema foi descartado para superfície não identificada. Selecione Tela inteira (quando compatível) ou uma Guia do Chrome.'
        : 'Nenhuma faixa de áudio foi disponibilizada pelo navegador nesta seleção.';
    }
  }

  return {
    mediaStream,
    videoTrack,
    audioTrack,
    displaySurface,
    actualWidth,
    actualHeight,
    actualFps,
    capabilityMaxFps,
    constraintsMaxFps,
    hasTabAudio: audioTrack !== null,
    audioNotice,
    qualityNotice,
  };
}

/**
 * Adds a small VSync jitter headroom to 30/60 FPS capture `max` constraints so
 * Windows WGC / Chromium DesktopCaptureDevice does not drop alternating frames
 * when DWM VSync intervals jitter slightly below 16.667 ms (~29-33 FPS collapse).
 */
export function resolveCaptureConstraintMaxFps(
  fps: number,
  capabilitiesMaxFps?: number | null,
): number {
  const safe = Math.max(15, Math.min(240, Math.round(fps || 60)));
  // Give a small +4 FPS DWM/VSync jitter headroom to standard targets (30/60/90/120)
  // so 59.94-60.05 Hz / 89.9-90.1 Hz / 119.88-120.1 Hz frame intervals are never dropped
  // to half-rate (~30-32 FPS) by Chromium's DesktopCaptureDevice frame rate limiter.
  const withHeadroom =
    safe === 120
      ? 124
      : safe === 90
        ? 94
        : safe === 60
          ? 64
          : safe === 30
            ? 34
            : safe;
  if (
    typeof capabilitiesMaxFps === 'number' &&
    Number.isFinite(capabilitiesMaxFps) &&
    capabilitiesMaxFps > 0
  ) {
    return Math.min(withHeadroom, Math.round(capabilitiesMaxFps));
  }
  return withHeadroom;
}

export async function applyVideoCaptureConstraints(
  videoTrack: MediaStreamTrack,
  quality: StreamQuality,
  fps: StreamFps,
): Promise<{
  displaySurface: 'browser' | 'window' | 'monitor' | 'unknown';
  actualWidth: number | null;
  actualHeight: number | null;
  actualFps: number | null;
  capabilityMaxFps: number | null;
  constraintsMaxFps: number | null;
  qualityNotice: string | null;
}> {
  try {
    videoTrack.contentHint = fps >= 60 ? 'motion' : 'detail';
  } catch {
    // Ignore unsupported contentHint
  }

  const targetPreset = QUALITY_PRESETS[quality];
  const preMeta = readVideoTrackCaptureMetadata(videoTrack);
  const captureExceedsPreset =
    preMeta.settingsHeight !== null &&
    preMeta.settingsHeight > targetPreset.height;

  const isDesktop = isElectronDesktopEnvironment();
  // Respect reported capture device capability ceiling when known (e.g. a 60 Hz monitor or
  // WGC capturer reporting max 60 FPS when user asked for 90/120 FPS) so applyConstraints does
  // NOT throw OverconstrainedError and silently fall back to Chromium's 30 FPS default.
  const effectiveTargetFps =
    preMeta.capabilitiesMaxFps !== null &&
    preMeta.capabilitiesMaxFps >= 30 &&
    preMeta.capabilitiesMaxFps < fps
      ? Math.round(preMeta.capabilitiesMaxFps)
      : fps;
  // On 60 Hz / 30 Hz Windows displays (59.94–60.05 Hz with DWM VSync jitter), a razor-sharp
  // `max: 60` cap can cause Chromium's DesktopCaptureDevice / VideoCaptureImpl to discard
  // frames arriving slightly under 16.667 ms apart, collapsing capture to ~29–33 FPS while
  // requesting 90 FPS yields ~55–57 FPS. Providing a small VSync headroom (60 -> 64, 30 -> 34)
  // eliminates half-rate frame drops while keeping high-refresh monitors safely bounded.
  const effectiveMaxFps = resolveCaptureConstraintMaxFps(
    effectiveTargetFps,
    preMeta.capabilitiesMaxFps,
  );

  // Apply frameRate constraints cleanly on BOTH Web and Desktop:
  // - Avoid a restrictive `min: 30` constraint alongside `ideal: 90/120`: on Windows WGC /
  //   Chromium DesktopCaptureDevice, pairing `min` with a high `ideal`/`max` can fail constraint
  //   solving or allow the capturer to settle near the 30 FPS floor (~31-33 ms/frame).
  // - Keep `resizeMode: 'none'` whenever the source fits the preset to avoid extra capture scaling.
  const candidateConstraints: Array<
    MediaTrackConstraints & Record<string, unknown>
  > = [
    ...(captureExceedsPreset
      ? [
          {
            width: { max: targetPreset.width },
            height: { max: targetPreset.height },
            frameRate: { ideal: effectiveTargetFps, max: effectiveMaxFps },
          },
          {
            width: { max: targetPreset.width },
            height: { max: targetPreset.height },
            frameRate: { ideal: effectiveTargetFps },
          },
          {
            width: { max: targetPreset.width },
            height: { max: targetPreset.height },
            frameRate: { ideal: fps },
          },
        ]
      : [
          {
            frameRate: { ideal: effectiveTargetFps, max: effectiveMaxFps },
            resizeMode: 'none',
          },
          {
            frameRate: { ideal: effectiveTargetFps },
            resizeMode: 'none',
          },
        ]),
    {
      frameRate: { ideal: effectiveTargetFps, max: effectiveMaxFps },
    },
    {
      frameRate: { ideal: effectiveTargetFps },
    },
    {
      frameRate: { ideal: fps },
    },
  ];

  for (const constraintSet of candidateConstraints) {
    try {
      await videoTrack.applyConstraints(constraintSet);
      break;
    } catch {
      // Try next less strict constraint combination
    }
  }

  const meta = readVideoTrackCaptureMetadata(videoTrack);
  const {
    displaySurface,
    settingsWidth: actualWidth,
    settingsHeight: actualHeight,
    settingsFps: actualFps,
    capabilitiesMaxFps: capabilityMaxFps,
    constraintsMaxFps,
  } = meta;

  let qualityNotice: string | null = null;
  const fpsLimited =
    (actualFps !== null && actualFps < fps * 0.85) ||
    (capabilityMaxFps !== null && capabilityMaxFps < fps * 0.85);
  const heightLimited =
    actualHeight !== null &&
    actualHeight > 0 &&
    ((quality === '2160p' && actualHeight < 1800) ||
      (quality === '1440p' && actualHeight < 1260) ||
      (quality === '1080p' && actualHeight < 940) ||
      (quality === '720p' && actualHeight < 640));

  if (fpsLimited) {
    const effectiveCapFps = actualFps ?? capabilityMaxFps;
    const fpsLabel = effectiveCapFps
      ? `${effectiveCapFps} FPS`
      : 'taxa de quadros reduzida';
    const runtimeLabel = isDesktop ? 'O aplicativo Desktop' : 'Seu navegador';
    qualityNotice = `${runtimeLabel}, tela ou dispositivo entregou ${fpsLabel} na captura (abaixo de ${fps} FPS solicitados).`;
  } else if (heightLimited) {
    qualityNotice = `A fonte capturada entregou ${actualWidth ?? '?'}×${actualHeight} (abaixo de ${targetPreset.height}p — verifique escala DPI do sistema ou tamanho da janela).`;
  }

  return {
    displaySurface,
    actualWidth,
    actualHeight,
    actualFps,
    capabilityMaxFps,
    constraintsMaxFps,
    qualityNotice,
  };
}
