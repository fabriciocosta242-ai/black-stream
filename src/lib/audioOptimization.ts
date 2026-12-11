import {
  ConnectionQuality,
  Track,
  type LocalAudioTrack,
  type RemoteAudioTrack,
  type TrackPublishOptions,
} from 'livekit-client';
import type { OriginAudioTelemetry } from '../shared/types';

export const DISPLAY_AUDIO_STEREO_BITRATE_BPS = 192_000;
export const DISPLAY_AUDIO_STEREO_MEDIUM_BITRATE_BPS = 160_000;
export const DISPLAY_AUDIO_STEREO_FLOOR_BITRATE_BPS = 128_000;

export const DISPLAY_AUDIO_MONO_BITRATE_BPS = 128_000;
export const DISPLAY_AUDIO_MONO_MEDIUM_BITRATE_BPS = 96_000;
export const DISPLAY_AUDIO_MONO_FLOOR_BITRATE_BPS = 64_000;

export type DesktopAudioBitrateKbps = 64 | 96 | 128 | 192;
export const DESKTOP_AUDIO_BITRATE_OPTIONS: readonly DesktopAudioBitrateKbps[] = [
  64,
  96,
  128,
  192,
] as const;
export const DEFAULT_DESKTOP_AUDIO_BITRATE_KBPS: DesktopAudioBitrateKbps = 128;
export const DESKTOP_AUDIO_BITRATE_STORAGE_KEY =
  'blackstream:desktop-audio-bitrate-kbps:v1';

export const CLIPPING_AUDIO_LEVEL_THRESHOLD = 0.99;

export function sanitizeDesktopAudioBitrateKbps(
  raw: unknown,
): DesktopAudioBitrateKbps {
  const n = Number(raw);
  if (n === 64 || n === 96 || n === 128 || n === 192) {
    return n;
  }
  return DEFAULT_DESKTOP_AUDIO_BITRATE_KBPS;
}

export function loadDesktopAudioBitrateKbps(): DesktopAudioBitrateKbps {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return DEFAULT_DESKTOP_AUDIO_BITRATE_KBPS;
    }
    const raw = window.localStorage.getItem(DESKTOP_AUDIO_BITRATE_STORAGE_KEY);
    if (!raw) return DEFAULT_DESKTOP_AUDIO_BITRATE_KBPS;
    return sanitizeDesktopAudioBitrateKbps(Number(raw));
  } catch {
    return DEFAULT_DESKTOP_AUDIO_BITRATE_KBPS;
  }
}

export function saveDesktopAudioBitrateKbps(
  kbps: DesktopAudioBitrateKbps,
): DesktopAudioBitrateKbps {
  const clean = sanitizeDesktopAudioBitrateKbps(kbps);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        DESKTOP_AUDIO_BITRATE_STORAGE_KEY,
        String(clean),
      );
    }
  } catch {
    // Ignore storage quota / private mode failures
  }
  return clean;
}

/**
 * Strictly scopes the Desktop Opus bitrate/SDP enhancement to the Electron Desktop
 * Windows runtime so the Web/Site and Mobile Web audio pipeline remains 100% untouched.
 */
export function isDesktopWindowsAudioEnhancedRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = (
    window as unknown as {
      blackStreamDesktop?: {
        isElectronDesktop?: boolean;
        isElectron?: boolean;
        platform?: string;
      };
    }
  ).blackStreamDesktop;
  if (!bridge?.isElectronDesktop && !bridge?.isElectron) return false;
  return !bridge.platform || bridge.platform === 'win32';
}

/**
 * Rewrites Opus `a=fmtp` lines in WebRTC SDP to guarantee high-fidelity Desktop
 * Windows audio (48 kHz, stereo when applicable, target maxaveragebitrate, in-band FEC,
 * and DTX disabled so ambient/game audio never clips or drops to ~32-36 kbps speech mode).
 */
export function tuneOpusSdpForDesktopAudio(
  sdp: string,
  options?: {
    targetBitrateKbps?: DesktopAudioBitrateKbps;
    stereo?: boolean;
  },
): string {
  if (!sdp || typeof sdp !== 'string') return sdp;
  const targetKbps = sanitizeDesktopAudioBitrateKbps(
    options?.targetBitrateKbps ?? DEFAULT_DESKTOP_AUDIO_BITRATE_KBPS,
  );
  const targetBps = targetKbps * 1000;
  const stereo = options?.stereo !== false;

  const lines = sdp.split(/\r\n|\n/);
  const lineBreak = sdp.includes('\r\n') ? '\r\n' : '\n';

  const opusPayloadTypes = new Set<string>();
  for (const line of lines) {
    const m = /^a=rtpmap:(\d+)\s+opus\/48000(?:\/2)?/i.exec(line.trim());
    if (m) {
      opusPayloadTypes.add(m[1]);
    }
  }
  if (opusPayloadTypes.size === 0) return sdp;

  const seenFmtpPts = new Set<string>();
  const upsertFmtpParams = (existing: string): string => {
    const kv = new Map<string, string>();
    const parts = existing
      .split(';')
      .map((p) => p.trim())
      .filter(Boolean);
    for (const part of parts) {
      const eq = part.indexOf('=');
      if (eq > 0) {
        kv.set(part.slice(0, eq).trim().toLowerCase(), part.slice(eq + 1).trim());
      }
    }
    kv.set('stereo', stereo ? '1' : '0');
    kv.set('sprop-stereo', stereo ? '1' : '0');
    kv.set('maxaveragebitrate', String(targetBps));
    kv.set('maxplaybackrate', '48000');
    kv.set('sprop-maxcapturerate', '48000');
    kv.set('useinbandfec', '1');
    kv.set('usedtx', '0');
    kv.set('cbr', '0');
    return Array.from(kv.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join(';');
  };

  const out: string[] = [];
  for (const line of lines) {
    const fmtpMatch = /^a=fmtp:(\d+)\s+(.*)$/i.exec(line.trim());
    if (fmtpMatch && opusPayloadTypes.has(fmtpMatch[1])) {
      seenFmtpPts.add(fmtpMatch[1]);
      out.push(`a=fmtp:${fmtpMatch[1]} ${upsertFmtpParams(fmtpMatch[2])}`);
      continue;
    }
    out.push(line);
  }

  // If an Opus rtpmap lacked an a=fmtp line entirely, inject one right after rtpmap
  const missingPts = Array.from(opusPayloadTypes).filter(
    (pt) => !seenFmtpPts.has(pt),
  );
  if (missingPts.length > 0) {
    const finalOut: string[] = [];
    for (const line of out) {
      finalOut.push(line);
      const rtpMatch = /^a=rtpmap:(\d+)\s+opus\/48000/i.exec(line.trim());
      if (rtpMatch && missingPts.includes(rtpMatch[1])) {
        finalOut.push(`a=fmtp:${rtpMatch[1]} ${upsertFmtpParams('')}`);
      }
    }
    return finalOut.join(lineBreak);
  }

  return out.join(lineBreak);
}

/**
 * Raises the WebRTC P2P audio RTCRtpSender maxBitrate ceiling directly so Chromium's
 * Opus encoder actually transmits at the configured Desktop bitrate (64-192 kbps)
 * instead of staying capped at the ~32-36 kbps default.
 */
export async function applyDesktopAudioBitrateToP2PSender(
  audioSender: RTCRtpSender | null | undefined,
  targetBitrateKbps: DesktopAudioBitrateKbps,
): Promise<{ ok: boolean; appliedBitrateBps: number | null }> {
  if (
    !audioSender ||
    typeof audioSender.getParameters !== 'function' ||
    typeof audioSender.setParameters !== 'function'
  ) {
    return { ok: false, appliedBitrateBps: null };
  }
  const cleanKbps = sanitizeDesktopAudioBitrateKbps(targetBitrateKbps);
  const targetBps = cleanKbps * 1000;
  try {
    const params = audioSender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{ maxBitrate: targetBps, priority: 'high' }];
    } else {
      params.encodings = params.encodings.map((enc) => ({
        ...enc,
        maxBitrate: targetBps,
        priority: 'high',
      }));
    }
    await audioSender.setParameters(params);
    const verified = audioSender.getParameters();
    const applied =
      typeof verified.encodings?.[0]?.maxBitrate === 'number'
        ? Math.round(verified.encodings[0].maxBitrate)
        : targetBps;
    return { ok: true, appliedBitrateBps: applied };
  } catch {
    return { ok: false, appliedBitrateBps: null };
  }
}

export const MINIMAL_RAW_DISPLAY_AUDIO_CONSTRAINTS: MediaTrackConstraints &
  Record<string, unknown> = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

/**
 * Builds browser-native raw display audio constraints that ONLY disable speech APM
 * without forcing sampleRate, sampleSize, or channelCount conversions.
 */
export function buildRawDisplayAudioConstraints(): MediaTrackConstraints &
  Record<string, unknown> {
  const constraints: MediaTrackConstraints & Record<string, unknown> = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
  };

  try {
    const supported = navigator?.mediaDevices?.getSupportedConstraints?.() as
      | (MediaTrackSupportedConstraints & { voiceIsolation?: boolean })
      | undefined;
    if (supported?.voiceIsolation) {
      constraints.voiceIsolation = false;
    }
  } catch {
    // Keep base non-APM constraints when getSupportedConstraints is unavailable
  }

  return constraints;
}

export interface DisplayAudioTrackSettingsInfo {
  sampleRate: number | null;
  channelCount: number | null;
  echoCancellation: boolean | null;
  noiseSuppression: boolean | null;
  autoGainControl: boolean | null;
  voiceIsolation: boolean | null;
  trackState: 'live' | 'ended' | 'unknown';
}

export interface LiveAudioDiagnostics {
  codec: string | null;
  bitrateBps: number | null;
  targetBitrateBps: number | null;
  sampleRate: number | null;
  channelCount: number | null;
  sdpFmtpLine: string | null;
  stereoSignaled: boolean | null;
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

export interface AudioStatsPrevSnapshot {
  bytesSent: number;
  packetsSent: number;
  packetsLost: number;
  hasRemoteInbound: boolean;
  timestamp: number;
}

export interface ViewerAudioTelemetry {
  codec: string | null;
  bitrateBps: number | null;
  sampleRate: number | null;
  channelCount: number | null;
  sdpFmtpLine: string | null;
  stereoSignaled: boolean | null;
  trackState: 'live' | 'ended' | 'unknown';
  appliedVolumePercent: number | null;
  isMuted: boolean | null;
  gainDbLabel: string;
  audioLevel: number | null;
  clippingDetected: boolean | null;
  packetLossRate: number | null;
  packetsLostTotal: number | null;
  packetsDiscardedTotal: number | null;
  jitterMs: number | null;
  jitterBufferMs: number | null;
  playoutDelayMs: number | null;
  concealedSamplesDelta: number | null;
  concealedRatio: number | null;
}

export interface ViewerAudioPrevSnapshot {
  timestamp: number;
  bytesReceived: number;
  packetsReceived: number;
  packetsLost: number;
  packetsDiscarded: number;
  jitterBufferDelay: number;
  jitterBufferEmittedCount: number;
  totalSamplesReceived: number;
  concealedSamples: number;
}

export function readDisplayAudioTrackSettings(
  track: MediaStreamTrack | null,
): DisplayAudioTrackSettingsInfo {
  if (!track) {
    return {
      sampleRate: null,
      channelCount: null,
      echoCancellation: null,
      noiseSuppression: null,
      autoGainControl: null,
      voiceIsolation: null,
      trackState: 'unknown',
    };
  }

  let settings: MediaTrackSettings & { voiceIsolation?: boolean } = {};
  try {
    settings = track.getSettings() as MediaTrackSettings & {
      voiceIsolation?: boolean;
    };
  } catch {
    settings = {};
  }

  return {
    sampleRate:
      typeof settings.sampleRate === 'number' && settings.sampleRate > 0
        ? Math.round(settings.sampleRate)
        : null,
    channelCount:
      typeof settings.channelCount === 'number' && settings.channelCount > 0
        ? Math.round(settings.channelCount)
        : null,
    echoCancellation:
      typeof settings.echoCancellation === 'boolean'
        ? settings.echoCancellation
        : null,
    noiseSuppression:
      typeof settings.noiseSuppression === 'boolean'
        ? settings.noiseSuppression
        : null,
    autoGainControl:
      typeof settings.autoGainControl === 'boolean'
        ? settings.autoGainControl
        : null,
    voiceIsolation:
      typeof settings.voiceIsolation === 'boolean'
        ? settings.voiceIsolation
        : null,
    trackState:
      track.readyState === 'live'
        ? 'live'
        : track.readyState === 'ended'
          ? 'ended'
          : 'unknown',
  };
}

/**
 * Ensures captured display/tab/window audio preserves original frequency & channels:
 * - Marks contentHint = 'music' so Opus selects OPUS_APPLICATION_AUDIO (fullband music/games/movies).
 * - Only invokes applyConstraints if any speech APM filter is still active or unknown,
 *   and never forces sampleRate, sampleSize, or channelCount conversions.
 */
export async function applyRawDisplayAudioConstraints(
  audioTrack: MediaStreamTrack,
): Promise<DisplayAudioTrackSettingsInfo> {
  try {
    audioTrack.contentHint = 'music';
  } catch {
    // Ignore unsupported contentHint on older browsers
  }

  const current = readDisplayAudioTrackSettings(audioTrack);
  const needsApmDisable =
    current.echoCancellation !== false ||
    current.noiseSuppression !== false ||
    current.autoGainControl !== false ||
    current.voiceIsolation === true;

  if (needsApmDisable && typeof audioTrack.applyConstraints === 'function') {
    const rawConstraints = buildRawDisplayAudioConstraints();
    const candidates: Array<MediaTrackConstraints & Record<string, unknown>> = [
      rawConstraints,
      MINIMAL_RAW_DISPLAY_AUDIO_CONSTRAINTS,
    ];

    for (const constraintSet of candidates) {
      try {
        await audioTrack.applyConstraints(constraintSet);
        break;
      } catch {
        // Try next less strict constraint set if browser locks a specific key
      }
    }
  }

  return readDisplayAudioTrackSettings(audioTrack);
}

/**
 * Builds high-fidelity LiveKit publish options for game, movie, and music audio:
 * - Preserves mono sources cleanly at 128 kbps without forced stereo upmix.
 * - Uses 192 kbps stereo (forceStereo: true) when source is stereo or channelCount is omitted
 *   by desktop capture loopback.
 * - Disables DTX so quiet reverb/music/ambient tails never cut out.
 * - Disables RED on stereo/high-bitrate streams to eliminate redundant frame overhead.
 * - Shares stream msid ('black-stream-av') with video for native WebRTC A/V sync.
 */
export function buildDisplayAudioPublishOptions(
  audioTrack: MediaStreamTrack,
  displaySurface: 'browser' | 'window' | 'monitor' | 'unknown',
  options?: { desktopAudioBitrateKbps?: DesktopAudioBitrateKbps },
): {
  publishOptions: TrackPublishOptions;
  targetBitrateBps: number;
  forceStereo: boolean;
} {
  const settings = readDisplayAudioTrackSettings(audioTrack);
  const isExplicitMono = settings.channelCount === 1;
  const forceStereo = !isExplicitMono;
  const desktopEnhanced = isDesktopWindowsAudioEnhancedRuntime();
  const targetBitrateBps =
    desktopEnhanced && options?.desktopAudioBitrateKbps != null
      ? sanitizeDesktopAudioBitrateKbps(options.desktopAudioBitrateKbps) * 1000
      : forceStereo
        ? DISPLAY_AUDIO_STEREO_BITRATE_BPS
        : DISPLAY_AUDIO_MONO_BITRATE_BPS;

  const trackName =
    displaySurface === 'monitor'
      ? 'screen-audio'
      : displaySurface === 'window'
        ? 'window-audio'
        : 'tab-audio';

  return {
    targetBitrateBps,
    forceStereo,
    publishOptions: {
      name: trackName,
      stream: 'black-stream-av',
      source: Track.Source.ScreenShareAudio,
      audioPreset: {
        maxBitrate: targetBitrateBps,
        priority: 'high',
      },
      dtx: false,
      red: false,
      forceStereo,
    },
  };
}

const audioSenderChains = new WeakMap<RTCRtpSender, Promise<unknown>>();

function isRetryableAudioParamError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = `${err.name} ${err.message}`.toLowerCase();
  return (
    err.name === 'InvalidModificationError' ||
    msg.includes('transaction') ||
    msg.includes('invalidmodification')
  );
}

/**
 * Serializes RTCRtpSender.setParameters() updates on the audio sender to prevent
 * transactionId collisions and verifies the actual applied maxBitrate ceiling.
 */
export async function enforceAudioSenderEncoding(
  localAudioTrack: LocalAudioTrack | null,
  targetBitrateBps: number,
): Promise<{ ok: boolean; appliedBitrateBps: number | null; error?: string }> {
  const sender = localAudioTrack?.sender;
  if (
    !sender ||
    typeof sender.getParameters !== 'function' ||
    typeof sender.setParameters !== 'function'
  ) {
    return {
      ok: false,
      appliedBitrateBps: null,
      error: 'RTCRtpSender de áudio indisponível.',
    };
  }

  const prev = audioSenderChains.get(sender) ?? Promise.resolve();

  const task = prev
    .catch(() => undefined)
    .then(async () => {
      let lastErr: unknown;
      for (let attempt = 0; attempt <= 2; attempt += 1) {
        try {
          const params = sender.getParameters();
          if (!params.encodings || params.encodings.length === 0) {
            params.encodings = [
              { maxBitrate: targetBitrateBps, priority: 'high' },
            ];
          } else {
            params.encodings = params.encodings.map((enc) => ({
              ...enc,
              maxBitrate: targetBitrateBps,
              priority: 'high',
            }));
          }
          await sender.setParameters(params);
          const verified = sender.getParameters();
          const applied =
            typeof verified.encodings?.[0]?.maxBitrate === 'number'
              ? Math.round(verified.encodings[0].maxBitrate)
              : null;
          return { ok: true, appliedBitrateBps: applied };
        } catch (err) {
          lastErr = err;
          if (!isRetryableAudioParamError(err) || attempt === 2) {
            break;
          }
          await new Promise((resolve) =>
            setTimeout(resolve, 35 * (attempt + 1)),
          );
        }
      }
      return {
        ok: false,
        appliedBitrateBps: null,
        error:
          lastErr instanceof Error
            ? `${lastErr.name}: ${lastErr.message}`
            : 'Falha ao aplicar parâmetros de áudio no sender.',
      };
    });

  audioSenderChains.set(sender, task);
  return task;
}

/**
 * Adaptive audio bitrate controller:
 * - Preserves full 192 kbps stereo (128 kbps mono) whenever connection is healthy.
 * - Steps down smoothly during sustained packet loss / jitter / poor connection so audio
 *   stays continuous without dropouts, and recovers back to full fidelity automatically.
 */
export class AdaptiveAudioBitrateController {
  private readonly tiersBps: readonly number[];
  private currentIndex = 0;
  private unhealthyStreak = 0;
  private healthyStreak = 0;
  private updating = false;

  constructor(forceStereo: boolean, initialTargetBitrateBps?: number) {
    if (
      typeof initialTargetBitrateBps === 'number' &&
      Number.isFinite(initialTargetBitrateBps) &&
      initialTargetBitrateBps >= 64_000
    ) {
      const top = Math.round(initialTargetBitrateBps);
      const mid = Math.max(64_000, Math.round(top * 0.8));
      const floor = Math.max(64_000, Math.round(top * 0.65));
      this.tiersBps = Array.from(new Set([top, mid, floor]));
    } else {
      this.tiersBps = forceStereo
        ? [
            DISPLAY_AUDIO_STEREO_BITRATE_BPS,
            DISPLAY_AUDIO_STEREO_MEDIUM_BITRATE_BPS,
            DISPLAY_AUDIO_STEREO_FLOOR_BITRATE_BPS,
          ]
        : [
            DISPLAY_AUDIO_MONO_BITRATE_BPS,
            DISPLAY_AUDIO_MONO_MEDIUM_BITRATE_BPS,
            DISPLAY_AUDIO_MONO_FLOOR_BITRATE_BPS,
          ];
    }
  }

  getCurrentTargetBitrateBps(): number {
    return this.tiersBps[this.currentIndex];
  }

  async step(
    localAudioTrack: LocalAudioTrack | null,
    diag: LiveAudioDiagnostics,
    connectionQuality: ConnectionQuality,
  ): Promise<{ changed: boolean; appliedBitrateBps: number | null }> {
    if (!localAudioTrack || this.updating) {
      return { changed: false, appliedBitrateBps: null };
    }

    const loss = diag.packetLossRate ?? 0;
    const jitter = diag.jitterMs ?? 0;
    const severeCongestion =
      connectionQuality === ConnectionQuality.Poor ||
      loss >= 0.04 ||
      jitter >= 50;
    const mildCongestion = loss >= 0.015 || jitter >= 28;
    const healthy =
      connectionQuality !== ConnectionQuality.Poor &&
      loss < 0.008 &&
      jitter < 20;

    let nextIndex = this.currentIndex;

    if (severeCongestion) {
      this.healthyStreak = 0;
      this.unhealthyStreak = 0;
      nextIndex = Math.min(this.tiersBps.length - 1, this.currentIndex + 1);
    } else if (mildCongestion) {
      this.healthyStreak = 0;
      this.unhealthyStreak += 1;
      if (this.unhealthyStreak >= 2) {
        this.unhealthyStreak = 0;
        nextIndex = Math.min(this.tiersBps.length - 1, this.currentIndex + 1);
      }
    } else if (healthy) {
      this.unhealthyStreak = 0;
      if (this.currentIndex > 0) {
        this.healthyStreak += 1;
        if (this.healthyStreak >= 4) {
          this.healthyStreak = 0;
          nextIndex = Math.max(0, this.currentIndex - 1);
        }
      }
    } else {
      this.unhealthyStreak = 0;
      this.healthyStreak = 0;
    }

    if (nextIndex === this.currentIndex) {
      return { changed: false, appliedBitrateBps: null };
    }

    this.updating = true;
    try {
      const targetBps = this.tiersBps[nextIndex];
      const res = await enforceAudioSenderEncoding(localAudioTrack, targetBps);
      if (res.ok) {
        this.currentIndex = nextIndex;
        return {
          changed: true,
          appliedBitrateBps: res.appliedBitrateBps ?? targetBps,
        };
      }
      return { changed: false, appliedBitrateBps: null };
    } finally {
      this.updating = false;
    }
  }
}

function normalizeAudioCodecLabel(mimeType?: string): string | null {
  if (!mimeType) return null;
  const lower = mimeType.toLowerCase();
  if (lower.includes('opus')) return 'Opus';
  if (lower.includes('red')) return 'RED';
  if (lower.includes('pcmu')) return 'PCMU';
  if (lower.includes('pcma')) return 'PCMA';
  return mimeType;
}

function parseStereoFromFmtp(sdpFmtpLine?: string): boolean | null {
  if (!sdpFmtpLine) return null;
  const tokens = sdpFmtpLine.split(';').map((t) => t.trim().toLowerCase());
  if (tokens.includes('stereo=1') || tokens.includes('sprop-stereo=1')) {
    return true;
  }
  if (tokens.includes('stereo=0')) return false;
  return null;
}

export async function readLiveAudioDiagnostics(
  localAudioTrack: LocalAudioTrack | null,
  rawAudioTrack: MediaStreamTrack | null,
  displaySurface: 'browser' | 'window' | 'monitor' | 'unknown',
  prevSnapshot: AudioStatsPrevSnapshot | null,
): Promise<{
  diagnostics: LiveAudioDiagnostics;
  nextSnapshot: AudioStatsPrevSnapshot | null;
}> {
  const settings = readDisplayAudioTrackSettings(rawAudioTrack);

  const emptyDiag: LiveAudioDiagnostics = {
    codec: null,
    bitrateBps: null,
    targetBitrateBps: null,
    sampleRate: settings.sampleRate,
    channelCount: settings.channelCount,
    sdpFmtpLine: null,
    stereoSignaled: null,
    trackState: settings.trackState,
    echoCancellation: settings.echoCancellation,
    noiseSuppression: settings.noiseSuppression,
    autoGainControl: settings.autoGainControl,
    voiceIsolation: settings.voiceIsolation,
    audioLevel: null,
    clippingDetected: null,
    packetLossRate: null,
    jitterMs: null,
    displaySurface,
  };

  const sender = localAudioTrack?.sender;
  if (!sender || typeof sender.getStats !== 'function') {
    return { diagnostics: emptyDiag, nextSnapshot: prevSnapshot };
  }

  let targetBitrateFromSender: number | null = null;
  try {
    const enc0 = sender.getParameters?.().encodings?.[0];
    if (typeof enc0?.maxBitrate === 'number' && enc0.maxBitrate > 0) {
      targetBitrateFromSender = Math.round(enc0.maxBitrate);
    }
  } catch {
    // Ignore getParameters failure
  }

  const report = await sender.getStats();
  const codecsById = new Map<
    string,
    {
      mimeType?: string;
      clockRate?: number;
      channels?: number;
      sdpFmtpLine?: string;
    }
  >();
  const mediaSourcesById = new Map<
    string,
    { audioLevel?: number; kind?: string }
  >();
  const remoteInboundsById = new Map<
    string,
    { packetsLost?: number; jitter?: number }
  >();
  let outboundAudio:
    | (RTCOutboundRtpStreamStats & {
        kind?: string;
        mediaType?: string;
        bytesSent?: number;
        packetsSent?: number;
        codecId?: string;
        mediaSourceId?: string;
        remoteId?: string;
        targetBitrate?: number;
      })
    | null = null;

  report.forEach((stat) => {
    if (stat.type === 'codec') {
      const c = stat as unknown as {
        id: string;
        mimeType?: string;
        clockRate?: number;
        channels?: number;
        sdpFmtpLine?: string;
      };
      codecsById.set(c.id, c);
    } else if (stat.type === 'media-source') {
      const ms = stat as unknown as {
        id: string;
        kind?: string;
        audioLevel?: number;
      };
      if (ms.kind === 'audio') {
        mediaSourcesById.set(ms.id, ms);
      }
    } else if (stat.type === 'remote-inbound-rtp') {
      const ri = stat as unknown as {
        id: string;
        kind?: string;
        packetsLost?: number;
        jitter?: number;
      };
      if (!ri.kind || ri.kind === 'audio') {
        remoteInboundsById.set(ri.id, ri);
      }
    } else if (stat.type === 'outbound-rtp') {
      const ob = stat as unknown as RTCOutboundRtpStreamStats & {
        kind?: string;
        mediaType?: string;
        bytesSent?: number;
        packetsSent?: number;
        codecId?: string;
        mediaSourceId?: string;
        remoteId?: string;
        targetBitrate?: number;
      };
      if (ob.kind === 'audio' || ob.mediaType === 'audio') {
        outboundAudio = ob;
      }
    }
  });

  if (!outboundAudio) {
    return {
      diagnostics: {
        ...emptyDiag,
        targetBitrateBps: targetBitrateFromSender,
      },
      nextSnapshot: prevSnapshot,
    };
  }

  const ob = outboundAudio as RTCOutboundRtpStreamStats & {
    bytesSent?: number;
    packetsSent?: number;
    codecId?: string;
    mediaSourceId?: string;
    remoteId?: string;
    targetBitrate?: number;
  };

  const codecInfo = ob.codecId ? codecsById.get(ob.codecId) : undefined;
  const codec = normalizeAudioCodecLabel(codecInfo?.mimeType);
  const sdpFmtpLine = codecInfo?.sdpFmtpLine ?? null;
  const stereoSignaled = parseStereoFromFmtp(sdpFmtpLine ?? undefined);

  const msInfo = ob.mediaSourceId
    ? mediaSourcesById.get(ob.mediaSourceId)
    : mediaSourcesById.values().next().value;
  const audioLevel =
    typeof msInfo?.audioLevel === 'number' && Number.isFinite(msInfo.audioLevel)
      ? Number(msInfo.audioLevel.toFixed(4))
      : null;
  const clippingDetected =
    audioLevel !== null ? audioLevel >= CLIPPING_AUDIO_LEVEL_THRESHOLD : null;

  const ri = ob.remoteId ? remoteInboundsById.get(ob.remoteId) : undefined;
  const hasRemoteInbound = Boolean(ri);
  const packetsLost = Math.max(0, ri?.packetsLost ?? 0);
  const jitterMs =
    typeof ri?.jitter === 'number' ? Math.round(ri.jitter * 1000) : null;

  const bytesSent = ob.bytesSent ?? 0;
  const packetsSent = ob.packetsSent ?? 0;
  let bitrateBps: number | null = null;
  let packetLossRate: number | null = null;

  if (prevSnapshot && ob.timestamp > prevSnapshot.timestamp) {
    const dtSec = (ob.timestamp - prevSnapshot.timestamp) / 1000;
    if (dtSec > 0.2) {
      if (bytesSent >= prevSnapshot.bytesSent) {
        bitrateBps = Math.round(((bytesSent - prevSnapshot.bytesSent) * 8) / dtSec);
      }
      if (hasRemoteInbound && prevSnapshot.hasRemoteInbound) {
        const dSent = Math.max(0, packetsSent - prevSnapshot.packetsSent);
        const dLost = Math.max(0, packetsLost - prevSnapshot.packetsLost);
        if (dSent + dLost > 0) {
          packetLossRate = dLost / (dSent + dLost);
        }
      }
    }
  }

  const effectiveChannelCount =
    settings.channelCount ??
    (stereoSignaled === true ? 2 : stereoSignaled === false ? 1 : null);
  const effectiveSampleRate =
    settings.sampleRate ??
    (typeof codecInfo?.clockRate === 'number' && codecInfo.clockRate > 0
      ? codecInfo.clockRate
      : null);

  return {
    diagnostics: {
      codec,
      bitrateBps,
      targetBitrateBps:
        targetBitrateFromSender ??
        (typeof ob.targetBitrate === 'number' && ob.targetBitrate > 0
          ? Math.round(ob.targetBitrate)
          : null),
      sampleRate: effectiveSampleRate,
      channelCount: effectiveChannelCount,
      sdpFmtpLine,
      stereoSignaled,
      trackState: settings.trackState,
      echoCancellation: settings.echoCancellation,
      noiseSuppression: settings.noiseSuppression,
      autoGainControl: settings.autoGainControl,
      voiceIsolation: settings.voiceIsolation,
      audioLevel,
      clippingDetected,
      packetLossRate,
      jitterMs,
      displaySurface,
    },
    nextSnapshot: {
      bytesSent,
      packetsSent,
      packetsLost,
      hasRemoteInbound,
      timestamp: ob.timestamp,
    },
  };
}

export function toOriginAudioTelemetry(
  diag: LiveAudioDiagnostics,
): OriginAudioTelemetry {
  return {
    codec: diag.codec,
    bitrateBps: diag.bitrateBps,
    sampleRate: diag.sampleRate,
    channelCount: diag.channelCount,
    trackState: diag.trackState,
    echoCancellation: diag.echoCancellation,
    noiseSuppression: diag.noiseSuppression,
    autoGainControl: diag.autoGainControl,
    voiceIsolation: diag.voiceIsolation,
    audioLevel: diag.audioLevel,
    clippingDetected: diag.clippingDetected,
    packetLossRate: diag.packetLossRate,
    jitterMs: diag.jitterMs,
    displaySurface: diag.displaySurface,
  };
}

export async function collectViewerAudioTelemetry(params: {
  audioTrack: RemoteAudioTrack | null;
  audioEl: HTMLAudioElement | null;
  volume: number;
  muted: boolean;
  prevSnapshot: ViewerAudioPrevSnapshot | null;
}): Promise<{
  telemetry: ViewerAudioTelemetry | null;
  nextSnapshot: ViewerAudioPrevSnapshot | null;
}> {
  const { audioTrack, audioEl, volume, muted, prevSnapshot } = params;
  if (!audioTrack) {
    return { telemetry: null, nextSnapshot: null };
  }

  const effectiveMuted = audioEl ? audioEl.muted : muted;
  const rawVolume = audioEl ? audioEl.volume : Math.max(0, Math.min(1, volume));
  const appliedVolumePercent = Math.round(
    Math.max(0, Math.min(1, rawVolume)) * 100,
  );
  const gainDbLabel =
    effectiveMuted || appliedVolumePercent === 0
      ? '-∞ dB (Mudo)'
      : appliedVolumePercent === 100
        ? '0 dB (Original)'
        : `${(20 * Math.log10(appliedVolumePercent / 100)).toFixed(1).replace('.', ',')} dB`;

  const mst = audioTrack.mediaStreamTrack;
  const trackState: 'live' | 'ended' | 'unknown' =
    mst?.readyState === 'live'
      ? 'live'
      : mst?.readyState === 'ended'
        ? 'ended'
        : 'unknown';

  const trackSettings = readDisplayAudioTrackSettings(mst ?? null);

  const baseTelemetry: ViewerAudioTelemetry = {
    codec: null,
    bitrateBps: null,
    sampleRate: trackSettings.sampleRate,
    channelCount: trackSettings.channelCount,
    sdpFmtpLine: null,
    stereoSignaled: null,
    trackState,
    appliedVolumePercent,
    isMuted: effectiveMuted,
    gainDbLabel,
    audioLevel: null,
    clippingDetected: null,
    packetLossRate: null,
    packetsLostTotal: null,
    packetsDiscardedTotal: null,
    jitterMs: null,
    jitterBufferMs: null,
    playoutDelayMs: null,
    concealedSamplesDelta: null,
    concealedRatio: null,
  };

  let report: RTCStatsReport | undefined;
  try {
    report = await audioTrack.getRTCStatsReport();
  } catch {
    report = undefined;
  }

  if (!report) {
    return {
      telemetry: baseTelemetry,
      nextSnapshot: prevSnapshot,
    };
  }

  const codecsById = new Map<
    string,
    {
      mimeType?: string;
      clockRate?: number;
      channels?: number;
      sdpFmtpLine?: string;
    }
  >();
  let inboundAudio:
    | (RTCInboundRtpStreamStats & {
        kind?: string;
        mediaType?: string;
        codecId?: string;
        bytesReceived?: number;
        packetsReceived?: number;
        packetsLost?: number;
        packetsDiscarded?: number;
        jitter?: number;
        jitterBufferDelay?: number;
        jitterBufferEmittedCount?: number;
        playoutDelay?: number;
        audioLevel?: number;
        totalSamplesReceived?: number;
        concealedSamples?: number;
      })
    | null = null;

  report.forEach((stat) => {
    if (stat.type === 'codec') {
      const c = stat as unknown as {
        id: string;
        mimeType?: string;
        clockRate?: number;
        channels?: number;
        sdpFmtpLine?: string;
      };
      codecsById.set(c.id, c);
    } else if (stat.type === 'inbound-rtp') {
      const ib = stat as unknown as RTCInboundRtpStreamStats & {
        kind?: string;
        mediaType?: string;
      };
      if (ib.kind === 'audio' || ib.mediaType === 'audio') {
        inboundAudio = ib;
      }
    }
  });

  if (!inboundAudio) {
    return {
      telemetry: baseTelemetry,
      nextSnapshot: prevSnapshot,
    };
  }

  const a = inboundAudio as RTCInboundRtpStreamStats & {
    codecId?: string;
    bytesReceived?: number;
    packetsReceived?: number;
    packetsLost?: number;
    packetsDiscarded?: number;
    jitter?: number;
    jitterBufferDelay?: number;
    jitterBufferEmittedCount?: number;
    playoutDelay?: number;
    audioLevel?: number;
    totalSamplesReceived?: number;
    concealedSamples?: number;
  };

  const codecInfo = a.codecId ? codecsById.get(a.codecId) : undefined;
  const codec = normalizeAudioCodecLabel(codecInfo?.mimeType);
  const sdpFmtpLine = codecInfo?.sdpFmtpLine ?? null;
  const stereoSignaled = parseStereoFromFmtp(sdpFmtpLine ?? undefined);

  const bytesReceived = a.bytesReceived ?? 0;
  const packetsReceived = a.packetsReceived ?? 0;
  const packetsLost = Math.max(0, a.packetsLost ?? 0);
  const packetsDiscarded = Math.max(0, a.packetsDiscarded ?? 0);
  const jbDelay = a.jitterBufferDelay ?? 0;
  const jbEmitted = a.jitterBufferEmittedCount ?? 0;
  const totalSamplesReceived = a.totalSamplesReceived ?? 0;
  const concealedSamples = a.concealedSamples ?? 0;

  let bitrateBps: number | null = null;
  let packetLossRate: number | null = null;
  let jitterBufferMs: number | null = null;
  let concealedSamplesDelta: number | null = null;
  let concealedRatio: number | null = null;

  if (prevSnapshot && a.timestamp > prevSnapshot.timestamp) {
    const dtSec = (a.timestamp - prevSnapshot.timestamp) / 1000;
    if (dtSec > 0.2) {
      if (bytesReceived >= prevSnapshot.bytesReceived) {
        bitrateBps = Math.round(
          ((bytesReceived - prevSnapshot.bytesReceived) * 8) / dtSec,
        );
      }
      const dRecv = Math.max(0, packetsReceived - prevSnapshot.packetsReceived);
      const dLost = Math.max(0, packetsLost - prevSnapshot.packetsLost);
      const dDiscarded = Math.max(
        0,
        packetsDiscarded - prevSnapshot.packetsDiscarded,
      );
      if (dRecv + dLost > 0) {
        packetLossRate = (dLost + dDiscarded) / (dRecv + dLost);
      }
      const dJbDelay = Math.max(0, jbDelay - prevSnapshot.jitterBufferDelay);
      const dJbEmitted = Math.max(
        0,
        jbEmitted - prevSnapshot.jitterBufferEmittedCount,
      );
      if (dJbEmitted > 0) {
        jitterBufferMs = Math.round((dJbDelay / dJbEmitted) * 1000);
      }
      const dSamples = Math.max(
        0,
        totalSamplesReceived - prevSnapshot.totalSamplesReceived,
      );
      const dConcealed = Math.max(
        0,
        concealedSamples - prevSnapshot.concealedSamples,
      );
      if (typeof a.concealedSamples === 'number') {
        concealedSamplesDelta = dConcealed;
        if (dSamples > 0) {
          concealedRatio = dConcealed / dSamples;
        }
      }
    }
  }

  const audioLevel =
    typeof a.audioLevel === 'number' && Number.isFinite(a.audioLevel)
      ? Number(a.audioLevel.toFixed(4))
      : null;
  const clippingDetected =
    audioLevel !== null ? audioLevel >= CLIPPING_AUDIO_LEVEL_THRESHOLD : null;

  const sampleRate =
    trackSettings.sampleRate ??
    (typeof codecInfo?.clockRate === 'number' && codecInfo.clockRate > 0
      ? codecInfo.clockRate
      : null);
  const channelCount =
    trackSettings.channelCount ??
    (stereoSignaled === true ? 2 : stereoSignaled === false ? 1 : null);

  return {
    telemetry: {
      codec,
      bitrateBps,
      sampleRate,
      channelCount,
      sdpFmtpLine,
      stereoSignaled,
      trackState,
      appliedVolumePercent,
      isMuted: effectiveMuted,
      gainDbLabel,
      audioLevel,
      clippingDetected,
      packetLossRate,
      packetsLostTotal:
        typeof a.packetsLost === 'number' ? Math.max(0, a.packetsLost) : null,
      packetsDiscardedTotal:
        typeof a.packetsDiscarded === 'number'
          ? Math.max(0, a.packetsDiscarded)
          : null,
      jitterMs:
        typeof a.jitter === 'number' ? Math.round(a.jitter * 1000) : null,
      jitterBufferMs,
      playoutDelayMs:
        typeof a.playoutDelay === 'number'
          ? Math.round(a.playoutDelay * 1000)
          : null,
      concealedSamplesDelta,
      concealedRatio,
    },
    nextSnapshot: {
      timestamp: a.timestamp,
      bytesReceived,
      packetsReceived,
      packetsLost,
      packetsDiscarded,
      jitterBufferDelay: jbDelay,
      jitterBufferEmittedCount: jbEmitted,
      totalSamplesReceived,
      concealedSamples,
    },
  };
}
