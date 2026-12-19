import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { consumeBroadcastStartRequest } from '../src/lib/simultaneousSessions';

const read = (name: string) => fs.readFileSync(fileURLToPath(new URL('../' + name, import.meta.url)), 'utf8');

test('External overlay start is consumed at the persistent parent; old acknowledgement preserves newer command', () => {
  const first = { nonce: 1, autoStart: true };
  const next = { nonce: 2, autoStart: true };
  assert.equal(consumeBroadcastStartRequest(first, 1), null);
  assert.equal(consumeBroadcastStartRequest(null, 1), null);
  assert.equal(consumeBroadcastStartRequest(next, 1), next);
  assert.equal(consumeBroadcastStartRequest(next, 2), null);
  const app = read('src/App.tsx');
  const view = read('src/views/BroadcastView.tsx');
  assert.match(app, /onExternalStartRequestConsumed=\{handleExternalBroadcastStartConsumed\}/);
  assert.match(app, /const handleOpenBroadcast = useCallback\(\s*\(\) => \{[\s\S]*?setPendingBroadcastRequest\(null\);\s*navigateTo\(\{ view: 'broadcast' \}\)/);
  assert.match(view, /onExternalStartRequestConsumed\?\.\(externalStartRequest.nonce\)/);
  const requestEffect = view.slice(view.indexOf('lastHandledExternalStartNonceRef.current = externalStartRequest.nonce'), view.indexOf('// Listen to Electron Mini Black'));
  assert.doesNotMatch(requestEffect, /setTimeout/);
});

test('Native live resolution/FPS change requires explicit confirmation and returns to setup without auto-start', () => {
  const view = read('src/views/BroadcastView.tsx');
  const branch = view.slice(view.indexOf('async function applyLiveStreamSettings'), view.indexOf('if ((!room && !p2p)', view.indexOf('async function applyLiveStreamSettings')));
  assert.match(branch, /setPendingNativeVideoSettings\(\{ quality: nextQuality, fps: nextFps \}\)/);
  assert.doesNotMatch(branch, /cleanupBroadcast\(/);
  const confirm = view.slice(view.indexOf('async function confirmNativeVideoSettings'), view.indexOf('async function handleStopBroadcast'));
  assert.match(confirm, /await cleanupBroadcast\(true\)/);
  assert.match(confirm, /qualityRef.current = requested.quality/);
  assert.match(confirm, /fpsRef.current = requested.fps/);
  assert.match(confirm, /mode: 'manual'/);
  assert.match(confirm, /setPhase\('setup'\)/);
  assert.doesNotMatch(confirm, /handleStartBroadcast\(|startOrSwitchDesktopSourceDirectly\(/);
  assert.match(view, /onClick=\{\(\) => setPendingNativeVideoSettings\(null\)\}/);
});
