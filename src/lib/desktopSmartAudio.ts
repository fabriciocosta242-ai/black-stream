/**
 * BLACK STREAM — Desktop Windows Smart Audio Renderer Bridge (Etapa 6)
 *
 * Strictly exclusive to Desktop Windows (Electron).
 * Converts mixed 48 kHz stereo Float32 PCM frames coming from the isolated
 * Electron UtilityProcess (`electron/windowsAudioWorker.cjs`) into a single
 * WebRTC-compatible `MediaStreamTrack` that plugs directly into the existing
 * LiveKit `ScreenShareAudio` publication (and P2P fallback) without creating
 * a second connection or broadcast.
 *
 * NEVER captures microphone (`getUserMedia`) and NEVER falls back silently to
 * system-wide loopback audio.
 */

import { getDesktopBridge, getPlatformCapabilities } from './platform';
import type {
  DesktopWindowsAudioAppSession,
  DesktopWindowsAudioCapabilities,
  DesktopWindowsAudioMixerSelection,
  DesktopWindowsAudioMode,
  DesktopWindowsAudioPcmPacket,
  DesktopWindowsAudioState,
} from './overlayHotkey';

export const SMART_AUDIO_SAMPLE_RATE = 48000;
export const SMART_AUDIO_CHANNELS = 2;

const WORKLET_PROCESSOR_NAME = 'blackstream-wasapi-pcm-player';

const PCM_RING_WORKLET_SOURCE = `
class BlackStreamWasapiPcmPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    // ~240 ms stereo ring buffer at 48 kHz (11520 stereo frames * 2 channels)
    this.capacity = 23040;
    this.buffer = new Float32Array(this.capacity);
    this.readIndex = 0;
    this.writeIndex = 0;
    this.available = 0;

    this.port.onmessage = (event) => {
      const data = event.data;
      if (!data) return;
      const samples = data instanceof Float32Array
        ? data
        : data instanceof ArrayBuffer
          ? new Float32Array(data)
          : ArrayBuffer.isView(data)
            ? new Float32Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 4))
            : null;
      if (!samples || samples.length === 0) return;

      // Drop oldest samples if writer outruns reader (prevents latency buildup)
      if (this.available + samples.length > this.capacity) {
        const overflow = this.available + samples.length - this.capacity;
        this.readIndex = (this.readIndex + overflow) % this.capacity;
        this.available = Math.max(0, this.available - overflow);
      }

      for (let i = 0; i < samples.length; i += 1) {
        this.buffer[this.writeIndex] = samples[i];
        this.writeIndex = (this.writeIndex + 1) % this.capacity;
      }
      this.available += samples.length;
    };
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const left = output[0];
    const right = output[1] || output[0];
    const frames = left.length;

    for (let i = 0; i < frames; i += 1) {
      if (this.available >= 2) {
        left[i] = this.buffer[this.readIndex];
        this.readIndex = (this.readIndex + 1) % this.capacity;
        right[i] = this.buffer[this.readIndex];
        this.readIndex = (this.readIndex + 1) % this.capacity;
        this.available -= 2;
      } else {
        left[i] = 0;
        right[i] = 0;
      }
    }
    return true;
  }
}

registerProcessor('${WORKLET_PROCESSOR_NAME}', BlackStreamWasapiPcmPlayer);
`;

export function isWindowsSmartAudioEnvironment(): boolean {
  const caps = getPlatformCapabilities();
  if (!caps.isWindowsDesktop) return false;
  const bridge = getDesktopBridge();
  return Boolean(
    bridge &&
      bridge.isWindowsDesktop &&
      typeof bridge.startWindowsAudioSession === 'function' &&
      typeof bridge.onWindowsAudioPcm === 'function',
  );
}

export function buildDesktopSmartAudioNotice(
  state: DesktopWindowsAudioState | null,
): string | null {
  if (!state) return null;
  if (state.mode === 'muted') {
    return 'Transmissão configurada sem áudio (nenhum aplicativo selecionado).';
  }
  if (state.status === 'unsupported' || state.status === 'error') {
    return (
      state.notice ||
      'Captura WASAPI por aplicativo indisponível nesta sessão. A transmissão continua sem áudio (nenhum fallback para áudio geral do sistema).'
    );
  }
  if (state.status === 'process-exited') {
    return (
      state.notice ||
      'O aplicativo selecionado foi encerrado. O áudio será reconectado automaticamente se ele for reaberto.'
    );
  }
  if (state.sharedProcessWarning) {
    return state.sharedProcessWarning;
  }
  if (state.mode === 'app-exclusive' && state.targetApp) {
    return `Áudio exclusivo WASAPI ativo para ${state.targetApp.displayName} (${state.targetApp.processName}). Discord, microfone e outros aplicativos ficam fora da transmissão.`;
  }
  if (state.mode === 'screen-mixer') {
    const activeNames = state.selectedApps
      .filter((a) => a.enabled && !a.muted)
      .map((a) => a.displayName);
    if (activeNames.length === 0) {
      return (
        state.notice ||
        'Mixer de aplicativos ativo: selecione um ou mais aplicativos no painel para transmitir seus áudios.'
      );
    }
    return `Mixer de aplicativos ativo (${activeNames.join(' + ')}). Somente os aplicativos marcados estão sendo transmitidos (microfone e demais apps ficam fora).`;
  }
  return state.notice || null;
}

export function mergeDetectedAppsWithMixerSelection(
  availableApps: DesktopWindowsAudioAppSession[],
  currentSelection: DesktopWindowsAudioMixerSelection[],
): DesktopWindowsAudioMixerSelection[] {
  const byKey = new Map<string, DesktopWindowsAudioMixerSelection>();

  for (const existing of currentSelection) {
    byKey.set(existing.appKey, { ...existing });
  }

  for (const detected of availableApps) {
    const existing = byKey.get(detected.appKey);
    if (existing) {
      byKey.set(detected.appKey, {
        ...existing,
        pid: detected.pid,
        pids: [...detected.pids],
        processName: detected.processName,
        displayName: detected.displayName || existing.displayName,
        peakLevel: detected.peakLevel,
        isSharedProcess: detected.isSharedProcess,
      });
    } else {
      byKey.set(detected.appKey, {
        appKey: detected.appKey,
        pid: detected.pid,
        pids: [...detected.pids],
        processName: detected.processName,
        displayName: detected.displayName,
        enabled: false,
        muted: false,
        volume: 1,
        status: 'excluded',
        peakLevel: detected.peakLevel,
        isSharedProcess: detected.isSharedProcess,
      });
    }
  }

  return Array.from(byKey.values()).sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    const peakDiff = (b.peakLevel ?? 0) - (a.peakLevel ?? 0);
    if (Math.abs(peakDiff) > 0.02) return peakDiff;
    return a.displayName.localeCompare(b.displayName, 'pt-BR');
  });
}

export function extractFloat32FromPacket(
  packet: DesktopWindowsAudioPcmPacket,
): Float32Array | null {
  const raw = packet?.pcmBuffer;
  if (!raw) return null;
  if (raw instanceof Float32Array) return raw;
  if (raw instanceof ArrayBuffer) return new Float32Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Float32Array(
      raw.buffer,
      raw.byteOffset,
      Math.floor(raw.byteLength / 4),
    );
  }
  return null;
}

export interface SmartAudioStartResult {
  ok: boolean;
  audioTrack: MediaStreamTrack | null;
  state: DesktopWindowsAudioState | null;
  notice: string | null;
  error?: string;
}

export class DesktopSmartAudioTrackBridge {
  private audioContext: AudioContext | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private scriptNode: ScriptProcessorNode | null = null;
  private workletBlobUrl: string | null = null;
  private fallbackRing: number[] = [];
  private unsubPcm: (() => void) | null = null;
  private unsubState: (() => void) | null = null;
  private disposed = false;
  private onStateChangeCb: ((state: DesktopWindowsAudioState) => void) | null;
  private lastState: DesktopWindowsAudioState | null = null;
  private lastResumeAttemptAt = 0;
  private onAudioContextStateChange: (() => void) | null = null;

  constructor(options?: {
    onStateChange?: (state: DesktopWindowsAudioState) => void;
  }) {
    this.onStateChangeCb = options?.onStateChange ?? null;
  }

  getState(): DesktopWindowsAudioState | null {
    return this.lastState;
  }

  getAudioTrack(): MediaStreamTrack | null {
    if (!this.destination) return null;
    const tracks = this.destination.stream.getAudioTracks();
    const live = tracks.find((t) => t.readyState === 'live') ?? null;
    if (live) {
      try {
        live.contentHint = 'music';
      } catch {
        // Ignore unsupported contentHint on older runtimes
      }
    }
    return live;
  }

  private async ensureAudioPipeline(): Promise<MediaStreamTrack | null> {
    if (this.disposed || typeof window === 'undefined') return null;
    if (this.destination) {
      return this.getAudioTrack();
    }

    const AudioCtxCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtxCtor) return null;

    const ctx = new AudioCtxCtor({
      sampleRate: SMART_AUDIO_SAMPLE_RATE,
      latencyHint: 'interactive',
    });
    const handleCtxStateChange = () => {
      if (this.disposed) return;
      const st = ctx.state as string;
      if (st === 'suspended' || st === 'interrupted') {
        void ctx.resume().catch(() => {});
      }
    };
    this.onAudioContextStateChange = handleCtxStateChange;
    if (typeof ctx.addEventListener === 'function') {
      ctx.addEventListener('statechange', handleCtxStateChange);
    }
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Ignore autoplay resume error inside desktop renderer
      }
    }

    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = SMART_AUDIO_CHANNELS;
    dest.channelCountMode = 'explicit';

    let workletReady = false;
    if (
      ctx.audioWorklet &&
      typeof AudioWorkletNode !== 'undefined' &&
      typeof Blob !== 'undefined' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      try {
        const blob = new Blob([PCM_RING_WORKLET_SOURCE], {
          type: 'application/javascript',
        });
        const blobUrl = URL.createObjectURL(blob);
        this.workletBlobUrl = blobUrl;
        await ctx.audioWorklet.addModule(blobUrl);
        const node = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME, {
          numberOfInputs: 0,
          numberOfOutputs: 1,
          outputChannelCount: [SMART_AUDIO_CHANNELS],
        });
        node.connect(dest);
        this.workletNode = node;
        workletReady = true;
      } catch {
        workletReady = false;
      }
    }

    if (!workletReady && typeof ctx.createScriptProcessor === 'function') {
      // Safe fallback when Blob AudioWorklet is restricted by CSP/test environment
      const scriptNode = ctx.createScriptProcessor(1024, 0, SMART_AUDIO_CHANNELS);
      scriptNode.onaudioprocess = (evt) => {
        const outL = evt.outputBuffer.getChannelData(0);
        const outR =
          evt.outputBuffer.numberOfChannels > 1
            ? evt.outputBuffer.getChannelData(1)
            : outL;
        for (let i = 0; i < outL.length; i += 1) {
          if (this.fallbackRing.length >= 2) {
            outL[i] = this.fallbackRing.shift() ?? 0;
            outR[i] = this.fallbackRing.shift() ?? 0;
          } else {
            outL[i] = 0;
            outR[i] = 0;
          }
        }
      };
      scriptNode.connect(dest);
      this.scriptNode = scriptNode;
    }

    this.audioContext = ctx;
    this.destination = dest;
    return this.getAudioTrack();
  }

  private pushPcmPacket(packet: DesktopWindowsAudioPcmPacket) {
    if (this.disposed) return;
    if (this.audioContext) {
      const st = this.audioContext.state as string;
      if (st === 'suspended' || st === 'interrupted') {
        const now = Date.now();
        if (now - this.lastResumeAttemptAt >= 500) {
          this.lastResumeAttemptAt = now;
          void this.audioContext.resume().catch(() => {});
        }
      }
    }
    const samples = extractFloat32FromPacket(packet);
    if (!samples || samples.length === 0) return;

    if (this.workletNode) {
      const copy = new Float32Array(samples);
      this.workletNode.port.postMessage(copy.buffer, [copy.buffer]);
      return;
    }

    if (this.scriptNode) {
      for (let i = 0; i < samples.length; i += 1) {
        this.fallbackRing.push(samples[i]);
      }
      if (this.fallbackRing.length > 23040) {
        this.fallbackRing.splice(0, this.fallbackRing.length - 23040);
      }
    }
  }

  async start(config: {
    mode: DesktopWindowsAudioMode;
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
  }): Promise<SmartAudioStartResult> {
    if (!isWindowsSmartAudioEnvironment()) {
      return {
        ok: false,
        audioTrack: null,
        state: null,
        notice:
          'Captura de áudio por aplicativo disponível apenas no Desktop Windows.',
        error: 'non-windows-environment',
      };
    }

    const bridge = getDesktopBridge();
    if (!bridge?.startWindowsAudioSession || !bridge.onWindowsAudioPcm) {
      return {
        ok: false,
        audioTrack: null,
        state: null,
        notice: 'Bridge de áudio inteligente do Desktop indisponível.',
        error: 'bridge-unavailable',
      };
    }

    // Subscribe to PCM and state BEFORE starting so zero initial frames are lost
    this.unsubscribeListeners();
    this.unsubPcm = bridge.onWindowsAudioPcm((packet) => {
      this.pushPcmPacket(packet);
    });
    if (bridge.onWindowsAudioState) {
      this.unsubState = bridge.onWindowsAudioState((state) => {
        this.lastState = state;
        this.onStateChangeCb?.(state);
      });
    }

    const res = await bridge.startWindowsAudioSession(config);
    const nextState = res?.state ?? null;
    this.lastState = nextState;
    if (nextState) {
      this.onStateChangeCb?.(nextState);
    }

    // Strict zero-fallback policy: never produce an audio track on unsupported/error/muted
    if (
      config.mode === 'muted' ||
      !nextState ||
      nextState.status === 'unsupported' ||
      nextState.status === 'error'
    ) {
      this.unsubscribeListeners();
      return {
        ok: false,
        audioTrack: null,
        state: nextState,
        notice: buildDesktopSmartAudioNotice(nextState),
        error: res?.error || nextState?.errorCode || 'smart-audio-unavailable',
      };
    }

    const track = await this.ensureAudioPipeline();
    if (!track) {
      await this.dispose();
      return {
        ok: false,
        audioTrack: null,
        state: nextState,
        notice:
          'Não foi possível inicializar a faixa de áudio WebAudio no Desktop. A transmissão seguirá sem áudio.',
        error: 'audio-track-init-failed',
      };
    }

    return {
      ok: true,
      audioTrack: track,
      state: nextState,
      notice: buildDesktopSmartAudioNotice(nextState),
    };
  }

  async updateMixer(update: {
    muted?: boolean;
    volume?: number;
    apps?: DesktopWindowsAudioMixerSelection[];
  }): Promise<DesktopWindowsAudioState | null> {
    const bridge = getDesktopBridge();
    if (!bridge?.updateWindowsAudioMixer) return this.lastState;
    const res = await bridge.updateWindowsAudioMixer(update);
    if (res?.state) {
      this.lastState = res.state;
      this.onStateChangeCb?.(res.state);
    }
    return this.lastState;
  }

  private unsubscribeListeners() {
    try {
      this.unsubPcm?.();
    } catch {
      // ignore
    }
    this.unsubPcm = null;
    try {
      this.unsubState?.();
    } catch {
      // ignore
    }
    this.unsubState = null;
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeListeners();
    this.fallbackRing = [];

    try {
      const bridge = getDesktopBridge();
      if (bridge?.stopWindowsAudioSession) {
        await bridge.stopWindowsAudioSession();
      }
    } catch {
      // ignore
    }

    try {
      this.workletNode?.disconnect();
    } catch {
      // ignore
    }
    this.workletNode = null;

    try {
      this.scriptNode?.disconnect();
    } catch {
      // ignore
    }
    this.scriptNode = null;

    if (this.destination) {
      for (const track of this.destination.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
    }
    this.destination = null;

    if (this.audioContext) {
      if (
        this.onAudioContextStateChange &&
        typeof this.audioContext.removeEventListener === 'function'
      ) {
        try {
          this.audioContext.removeEventListener(
            'statechange',
            this.onAudioContextStateChange,
          );
        } catch {
          // ignore
        }
      }
      this.onAudioContextStateChange = null;
      try {
        await this.audioContext.close();
      } catch {
        // ignore
      }
    }
    this.audioContext = null;

    if (this.workletBlobUrl) {
      try {
        URL.revokeObjectURL(this.workletBlobUrl);
      } catch {
        // ignore
      }
      this.workletBlobUrl = null;
    }
  }
}

export async function fetchDesktopWindowsAudioCapabilities(): Promise<DesktopWindowsAudioCapabilities | null> {
  const caps = getPlatformCapabilities();
  if (!caps.isWindowsDesktop) return null;
  const bridge = getDesktopBridge();
  if (!bridge?.getWindowsAudioCapabilities) return null;
  try {
    return await bridge.getWindowsAudioCapabilities();
  } catch {
    return null;
  }
}
