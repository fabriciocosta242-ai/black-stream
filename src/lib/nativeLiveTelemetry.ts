/** Statistics for Desktop BLACK ENGINE Native only. Never infer measured FPS
 * from the configured target, encoded FPS, or a different viewer's counters. */
type Counters = {
  acquired: number | null;
  fresh: number | null;
  submitted: number | null;
  encoded: number | null;
  bytes: number | null;
  drops: number | null;
};
type PeerCounters = { sent: number | null; bytes: number | null; drops: number | null };
export type NativeLiveSample = {
  source: string | null;
  elapsedSec: number | null;
  wallMs: number;
  counters: Counters;
  peers: Map<string, PeerCounters>;
};
const counter = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const difference = (next: number | null, prev: number | null): number | null =>
  next !== null && prev !== null && next >= prev ? next - prev : null;

export function readNativeLiveSample(stats: Record<string, unknown>, wallMs: number): NativeLiveSample {
  const peers = new Map<string, PeerCounters>();
  for (const item of Array.isArray(stats.peers) ? stats.peers : []) {
    if (!item || typeof item !== 'object' || typeof item.peerId !== 'string' ||
        item.state !== 'connected') continue;
    const dropped = counter(item.queueDroppedFrames);
    const awaitingIdr = counter(item.pSliceDroppedAwaitingIdr);
    peers.set(item.peerId, {
      sent: counter(item.framesSent),
      bytes: counter(item.bytesSent),
      drops: dropped === null || awaitingIdr === null ? null : dropped + awaitingIdr,
    });
  }
  // Updated helper: count only unique source images selected for output cadence.
  // Old helper: use its source acquisition counter if available, not encoder FPS.
  const acquired =
    stats.source === 'wgc-window' ? counter(stats.wgcFramesCaptured) :
      stats.source === 'dxgi' ? counter(stats.dxgiFramesCaptured) :
      stats.source === 'synthetic' ? counter(stats.freshFramesSubmitted) : null;
  const fresh = counter(stats.freshFramesSubmitted) ?? acquired;
  return {
    source: typeof stats.source === 'string' ? stats.source : null,
    elapsedSec: counter(stats.elapsedSec),
    wallMs,
    counters: {
      acquired,
      fresh,
      submitted: counter(stats.framesSubmitted),
      encoded: counter(stats.encodedFrames),
      bytes: counter(stats.encodedBytesTotal),
      drops: counter(stats.poolBackpressureDrops),
    },
    peers,
  };
}

export function measureNativeLiveInterval(current: NativeLiveSample, previous: NativeLiveSample | null) {
  const elapsed = previous ?
    (current.elapsedSec !== null && previous.elapsedSec !== null
      ? current.elapsedSec - previous.elapsedSec
      : (current.wallMs - previous.wallMs) / 1000) : 0;
  const valid = previous !== null && current.source === previous.source && elapsed >= 0.4;
  const delta = (field: keyof Counters) =>
    valid && previous ? difference(current.counters[field], previous.counters[field]) : null;
  const rate = (n: number | null) => n === null ? null : n / elapsed;
  const sentRates: number[] = [];
  const sentBitrates: number[] = [];
  let peerDrops = 0;
  if (valid && previous) {
    for (const [id, peer] of current.peers) {
      const old = previous.peers.get(id);
      if (!old) continue;
      const sent = rate(difference(peer.sent, old.sent));
      if (sent !== null) sentRates.push(sent);
      const bytes = rate(difference(peer.bytes, old.bytes));
      if (bytes !== null) sentBitrates.push(Math.round(bytes * 8));
      peerDrops += difference(peer.drops, old.drops) ?? 0;
    }
  }
  return {
    // Copied new images before output pacing, pool wait and encode. This is not
    // the monitor refresh rate, nor the number of frames displayed by the game.
    sourceAcquisitionFps: rate(delta('acquired')),
    captureFps: rate(delta('fresh')),
    submittedFps: rate(delta('submitted')),
    encodeFps: rate(delta('encoded')),
    sentFps: current.peers.size === 0 ? 0 : sentRates.length ? Math.max(...sentRates) : null,
    // Per-viewer H.264 payload, not aggregate uplink or encoded bytes before sending.
    sentBitrateBps: current.peers.size === 0 ? 0 : sentBitrates.length ? Math.max(...sentBitrates) : null,
    bitrateBps: delta('bytes') === null ? null : Math.round((delta('bytes') as number) * 8 / elapsed),
    poolDrops: delta('drops') ?? 0,
    peerDrops,
  };
}

/** Do not publish a room as live merely because MFT initialization succeeded. */
export async function waitForNativeVideo(
  readStats: () => Promise<Record<string, unknown> | null>,
  timeoutMs = 5000,
  wait: (ms: number) => Promise<void> = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
  now: () => number = () => performance.now(),
): Promise<boolean> {
  const start = now();
  do {
    const stats = await readStats().catch(() => null);
    if (stats && (counter(stats.encodedFrames) ?? 0) > 0 &&
        (counter(stats.encodedBytesTotal) ?? 0) > 0) return true;
    if (now() - start >= timeoutMs) return false;
    await wait(200);
  } while (now() - start < timeoutMs);
  return false;
}
