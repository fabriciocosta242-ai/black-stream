import test from 'node:test';
import assert from 'node:assert/strict';
import { readNativeLiveSample, measureNativeLiveInterval, waitForNativeVideo } from '../src/lib/nativeLiveTelemetry.ts';

const makeStats = (patch: Record<string, unknown> = {}) => ({
  source: 'dxgi', elapsedSec: 5, freshFramesSubmitted: 300, framesSubmitted: 300,
  dxgiFramesCaptured: 600, encodedFrames: 300, encodedBytesTotal: 7_500_000,
  poolBackpressureDrops: 8,
  peers: [{ peerId: 'a', state: 'connected', framesSent: 290, bytesSent: 3_000_000, queueDroppedFrames: 2, pSliceDroppedAwaitingIdr: 0 }],
  ...patch,
});
test('Native measured stage FPS uses helper elapsed time, unique submitted frames, and per-peer deltas', () => {
  const a = readNativeLiveSample(makeStats(), 5000);
  const b = readNativeLiveSample(makeStats({
    elapsedSec: 6, freshFramesSubmitted: 360, framesSubmitted: 360, dxgiFramesCaptured: 720,
    encodedFrames: 360, encodedBytesTotal: 9_000_000,
    peers: [{ peerId: 'a', state: 'connected', framesSent: 350, bytesSent: 4_000_000, queueDroppedFrames: 2, pSliceDroppedAwaitingIdr: 0 },
      { peerId: 'b', state: 'connected', framesSent: 2, queueDroppedFrames: 30, pSliceDroppedAwaitingIdr: 0 }],
  }), 7500);
  const metrics = measureNativeLiveInterval(b, a);
  assert.equal(metrics.sourceAcquisitionFps, 120);
  assert.equal(metrics.captureFps, 60);
  assert.equal(metrics.encodeFps, 60);
  assert.equal(metrics.sentFps, 60);
  assert.equal(metrics.bitrateBps, 12_000_000);
  assert.equal(metrics.sentBitrateBps, 8_000_000);
  assert.equal(metrics.peerDrops, 0);
  assert.equal(metrics.poolDrops, 0); // historical drops aren't ongoing overload
});
test('Native static capture and repeated output are not conflated', () => {
  const a = readNativeLiveSample(makeStats(), 5000);
  const b = readNativeLiveSample(makeStats({ elapsedSec: 6, framesSubmitted: 302, encodedFrames: 302,
    encodedBytesTotal: 7_500_200, poolBackpressureDrops: 9, peers: [] }), 6000);
  const metrics = measureNativeLiveInterval(b, a);
  assert.equal(metrics.captureFps, 0);
  assert.equal(metrics.encodeFps, 2);
  assert.equal(metrics.sentFps, 0);
  assert.equal(metrics.sentBitrateBps, 0);
  assert.equal(metrics.poolDrops, 1);
});
test('Native diagnostics do not manufacture measured FPS before a sample or during reset', () => {
  const a = readNativeLiveSample(makeStats(), 5000);
  assert.equal(measureNativeLiveInterval(a, null).captureFps, null);
  assert.equal(measureNativeLiveInterval(a, null).sentFps, null);
  assert.equal(measureNativeLiveInterval(a, null).sentBitrateBps, null);
  const reset = readNativeLiveSample(makeStats({ elapsedSec: 1, encodedFrames: 2 }), 8000);
  assert.equal(measureNativeLiveInterval(reset, a).encodeFps, null);
  const legacy = readNativeLiveSample({ source: 'dxgi', encodedFrames: 50 }, 9000);
  assert.equal(legacy.counters.fresh, null);
});
test('Native peer change never borrows old peer counter as outbound FPS', () => {
  const a = readNativeLiveSample(makeStats(), 5000);
  const b = readNativeLiveSample(makeStats({ elapsedSec: 6, peers: [
    { peerId: 'b', state: 'connected', framesSent: 60 },
  ] }), 6000);
  assert.equal(measureNativeLiveInterval(b, a).sentFps, null);
});
test('Native startup gate requires actual encoded bytes and frames, not an initialized helper', async () => {
  let t = 0;
  const wait = async (ms: number) => { t += ms; };
  const now = () => t;
  assert.equal(await waitForNativeVideo(async () => ({ encodedFrames: 0, encodedBytesTotal: 0 }), 600, wait, now), false);
  t = 0;
  assert.equal(await waitForNativeVideo(async () => t < 400 ? null : ({ encodedFrames: 1, encodedBytesTotal: 30 }), 600, wait, now), true);
  t = 0;
  assert.equal(await waitForNativeVideo(async () => ({ encodedFrames: 1, encodedBytesTotal: 0 }), 600, wait, now), false);
});


test('Native capture rate uses the correct source counter, independent of encoder and cadence', () => {
  const a = readNativeLiveSample(makeStats({ source: 'wgc-window', wgcFramesCaptured: 300 }), 5000);
  const b = readNativeLiveSample(makeStats({ source: 'wgc-window', wgcFramesCaptured: 390,
    elapsedSec: 6, freshFramesSubmitted: 360, framesSubmitted: 360 }), 6000);
  const result = measureNativeLiveInterval(b, a);
  assert.equal(result.sourceAcquisitionFps, 90);
  assert.equal(result.captureFps, 60);
  assert.equal(result.submittedFps, 60);
  const switched = readNativeLiveSample(makeStats({ elapsedSec: 6, dxgiFramesCaptured: 720 }), 6000);
  assert.equal(measureNativeLiveInterval(switched, a).sourceAcquisitionFps, null);
  assert.equal(measureNativeLiveInterval(a, null).sourceAcquisitionFps, null);
});
