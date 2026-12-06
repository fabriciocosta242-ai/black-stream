import type { LocalAudioTrack } from 'livekit-client';
import { readDisplayAudioTrackSettings } from './audioOptimization';

/**
 * Controls the transmitted broadcast audio volume (0..1) and mute state
 * without affecting local preview playback (which is always muted to avoid echo).
 *
 * When volume is 1.0 and no gain pipeline has been instantiated yet, the raw
 * display MediaStreamTrack is sent directly to WebRTC with zero extra processing.
 * Once adjusted below 100%, a low-latency Web Audio GainNode routes the raw
 * track cleanly while preserving stereo/mono channel count.
 */
export class OutgoingAudioController {
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private gainNode: GainNode | null = null;
  private destinationNode: MediaStreamAudioDestinationNode | null = null;
  private boundRawTrackId: string | null = null;
  private processedTrack: MediaStreamTrack | null = null;
  private usingProcessedTrack = false;
  private volume = 1;
  private muted = false;

  getVolume(): number {
    return this.volume;
  }

  isMuted(): boolean {
    return this.muted;
  }

  async applyToLocalAudioTrack(params: {
    localAudioTrack: LocalAudioTrack | null;
    rawAudioTrack: MediaStreamTrack | null;
    volume: number;
    muted: boolean;
  }): Promise<void> {
    const { localAudioTrack, rawAudioTrack } = params;
    const clampedVol = Math.max(0, Math.min(1, Number(params.volume.toFixed(2))));
    this.volume = clampedVol;
    this.muted = Boolean(params.muted);

    if (!localAudioTrack || !rawAudioTrack || rawAudioTrack.readyState !== 'live') {
      return;
    }

    if (this.muted) {
      if (!localAudioTrack.isMuted) {
        try {
          await localAudioTrack.mute();
        } catch {
          // Fallback to track enabled flag
        }
      }
      if (this.gainNode && this.audioContext) {
        this.gainNode.gain.setValueAtTime(0, this.audioContext.currentTime);
      }
      return;
    }

    if (localAudioTrack.isMuted) {
      try {
        await localAudioTrack.unmute();
      } catch {
        // Ignore unmute error
      }
    }

    // At 100% unmuted, keep raw track direct if GainNode is not active
    if (clampedVol >= 0.99 && !this.usingProcessedTrack) {
      return;
    }

    // Returning to 100% after attenuation: restore Gain = 1.0 seamlessly (or raw track)
    if (
      this.usingProcessedTrack &&
      this.boundRawTrackId === rawAudioTrack.id &&
      this.gainNode &&
      this.audioContext
    ) {
      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume().catch(() => undefined);
      }
      this.gainNode.gain.setValueAtTime(clampedVol, this.audioContext.currentTime);
      return;
    }

    if (clampedVol >= 0.99) {
      return;
    }

    // Lazily create Web Audio GainNode pipeline only when broadcaster lowers outgoing volume
    if (typeof AudioContext === 'undefined') {
      return;
    }

    try {
      this.teardownNodesOnly();

      const ctx = new AudioContext({ latencyHint: 'interactive' });
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => undefined);
      }

      const rawSettings = readDisplayAudioTrackSettings(rawAudioTrack);
      const channels = rawSettings.channelCount === 1 ? 1 : 2;

      const sourceStream = new MediaStream([rawAudioTrack]);
      const source = ctx.createMediaStreamSource(sourceStream);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(clampedVol, ctx.currentTime);

      const destination = ctx.createMediaStreamDestination();
      destination.channelCount = channels;
      destination.channelCountMode = 'explicit';

      source.connect(gain);
      gain.connect(destination);

      const nextTrack = destination.stream.getAudioTracks()[0] ?? null;
      if (!nextTrack) {
        await ctx.close().catch(() => undefined);
        return;
      }

      await localAudioTrack.replaceTrack(nextTrack, { userProvidedTrack: true });

      this.audioContext = ctx;
      this.sourceNode = source;
      this.gainNode = gain;
      this.destinationNode = destination;
      this.processedTrack = nextTrack;
      this.boundRawTrackId = rawAudioTrack.id;
      this.usingProcessedTrack = true;
    } catch {
      this.teardownNodesOnly();
    }
  }

  rebindReset(): void {
    this.teardownNodesOnly();
  }

  private teardownNodesOnly(): void {
    try {
      this.sourceNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.gainNode?.disconnect();
    } catch {
      // ignore
    }
    if (this.processedTrack) {
      try {
        this.processedTrack.stop();
      } catch {
        // ignore
      }
    }
    if (this.audioContext) {
      void this.audioContext.close().catch(() => undefined);
    }
    this.audioContext = null;
    this.sourceNode = null;
    this.gainNode = null;
    this.destinationNode = null;
    this.processedTrack = null;
    this.boundRawTrackId = null;
    this.usingProcessedTrack = false;
  }

  dispose(): void {
    this.teardownNodesOnly();
    this.volume = 1;
    this.muted = false;
  }
}
