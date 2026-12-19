import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  createInitialSimultaneousState,
  leavePublishWorkspace,
  openPublishWorkspace,
  updatePublishSessionMeta,
} from '../src/lib/simultaneousSessions.ts';
import { computeDesktopVideoSdpBitrateBounds } from '../src/lib/desktopVideoPipeline.ts';
import { computePerPeerBitrateBps } from '../src/lib/p2pStreamEngine.ts';
import { MAX_DESKTOP_MANUAL_BITRATE_MBPS } from '../src/shared/types.ts';

const require = createRequire(import.meta.url);
const REPO_ROOT = process.cwd();

test('Etapa 1 — Ciclo de vida da transmissão: leavePublishWorkspace preserva live ativa e desmonta apenas quando encerrada', () => {
  const initial = createInitialSimultaneousState('friends');
  const opened = openPublishWorkspace(initial, 'user-1', 'friends');
  const live = updatePublishSessionMeta(opened, {
    isLive: true,
    roomName: 'bs-native-room',
    title: 'Live nativa 1080p60',
    streamMode: 'friends',
    accountUserId: 'user-1',
  });

  // Returning to menu while live MUST keep publish.mounted=true and publish.isLive=true
  const backToMenuWhileLive = leavePublishWorkspace(live, true);
  assert.equal(backToMenuWhileLive.visibleSurface, 'shell');
  assert.equal(backToMenuWhileLive.publish.mounted, true);
  assert.equal(backToMenuWhileLive.publish.isLive, true);
  assert.equal(backToMenuWhileLive.publish.roomName, 'bs-native-room');

  // Returning to menu after ending MUST unmount publish cleanly
  const ended = updatePublishSessionMeta(live, {
    isLive: false,
    roomName: null,
    title: null,
    streamMode: 'friends',
  });
  const backToMenuAfterEnd = leavePublishWorkspace(ended, false);
  assert.equal(backToMenuAfterEnd.visibleSurface, 'shell');
  assert.equal(backToMenuAfterEnd.publish.mounted, false);
  assert.equal(backToMenuAfterEnd.publish.isLive, false);

  // Verify App.tsx and BroadcastView.tsx wiring for Native live UI, Mini Black (F10), and non-destructive back navigation
  const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/App.tsx'), 'utf8');
  const broadcastSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/views/BroadcastView.tsx'), 'utf8');
  assert.ok(appSrc.includes('leavePublishWorkspace'));
  assert.ok(broadcastSrc.includes("if (phase === 'live' && (captureResult || nativeBroadcastMeta))"));
  assert.ok(broadcastSrc.includes("if (phase !== 'live' || (!captureResult && !nativeBroadcastMeta)) return;"));
  assert.ok(broadcastSrc.includes('!nativeBroadcastMetaRef.current?.hasAudio'));
});

test('Etapa 2 — Bitrate e Black Boost: manual Desktop até 80 Mbps preservado em SDP, P2P, libdatachannelBackend, Controller e C++', () => {
  // Desktop SDP manual ceiling up to 80 Mbps while preserving Auto <=1080p GPU-friendly 18 Mbps ceiling
  const auto1080 = computeDesktopVideoSdpBitrateBounds({
    targetBitrateBps: 24_000_000,
    fps: 60,
    quality: '1080p',
    manualBitrateMbps: null,
  });
  assert.equal(auto1080.maxKbps, 18_000);

  const manual65 = computeDesktopVideoSdpBitrateBounds({
    targetBitrateBps: 65_000_000,
    fps: 120,
    quality: '2160p',
    manualBitrateMbps: 65,
    maxManualBitrateMbps: MAX_DESKTOP_MANUAL_BITRATE_MBPS,
  });
  assert.equal(manual65.maxKbps, 65_000);

  // P2P per-peer bitrate honors Desktop maxManualBitrateMbps up to 80 Mbps while Web default stays 40 Mbps
  const webClamped = computePerPeerBitrateBps(
    { quality: '2160p', fps: 120, manualBitrateMbps: 65 },
    1,
  );
  assert.equal(webClamped, 40_000_000);

  const desktopManual = computePerPeerBitrateBps(
    {
      quality: '2160p',
      fps: 120,
      manualBitrateMbps: 65,
      maxManualBitrateMbps: MAX_DESKTOP_MANUAL_BITRATE_MBPS,
    },
    1,
  );
  assert.equal(desktopManual, 65_000_000);

  // Electron libdatachannelBackend & NativeEngineDesktopController allow up to 80 Mbps (no 25 Mbps clamp)
  const { NativeEngineDesktopController } = require(
    path.join(REPO_ROOT, 'electron/nativeEngineDesktopController.cjs'),
  );
  let sentMbps = 0;
  const fakeBackend = {
    isRunning: () => true,
    updateBitrateMbps: (m: number) => {
      sentMbps = m;
      return true;
    },
  };
  const tmpConfigPath = path.join(os.tmpdir(), `bs-test-native-bitrate-${Date.now()}.json`);
  try {
    const ctrl = new NativeEngineDesktopController({
      configPath: tmpConfigPath,
    });
    ctrl.backend = fakeBackend;
    ctrl.activeSessionInfo = { requestedBitrateMbps: 12 };
    const res = ctrl.updateBitrateMbps(55);
    assert.equal(res.ok, true);
    assert.equal(res.appliedBitrateMbps, 55);
    assert.equal(sentMbps, 55);
    assert.equal(ctrl.activeSessionInfo.requestedBitrateMbps, 55);
  } finally {
    fs.rmSync(tmpConfigPath, { force: true });
  }

  // Backend file and C++ helper both clamp to 80 Mbps (not 25 Mbps)
  const backendSrc = fs.readFileSync(path.join(REPO_ROOT, 'electron/libdatachannelBackend.cjs'), 'utf8');
  assert.ok(backendSrc.includes('Math.max(1.5, Math.min(80, Number(bitrateMbps) || 12))'));
  const helperCpp = fs.readFileSync(
    path.join(REPO_ROOT, 'native/black-engine-webrtc/src/webrtc_helper_main.cpp'),
    'utf8',
  );
  assert.ok(helperCpp.includes('std::max(1.5, std::min(80.0, mbps))'));
  assert.ok(helperCpp.includes('bitrateUpdateFailures_'));

  // Black Boost honest copy in SettingsView and SettingsModal
  const settingsViewSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/views/SettingsView.tsx'), 'utf8');
  const settingsModalSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/components/SettingsModal.tsx'), 'utf8');
  assert.ok(settingsViewSrc.includes('BLACK ENGINE NATIVE'));
  assert.ok(settingsModalSrc.includes('Nativo CBR/Manual'));
});

test('Etapa 3 — Separação dos motores: recusa CPU (SW) sem remapeamento silencioso e organiza controles Convencional vs Nativo', async () => {
  const { LibDataChannelHelperBackend } = require(
    path.join(REPO_ROOT, 'electron/libdatachannelBackend.cjs'),
  );
  const backend = new LibDataChannelHelperBackend();
  backend.getProbe = () => ({ available: true, binaryPath: '/fake/black_engine_webrtc.exe' });
  await assert.rejects(
    () =>
      backend.start({
        captureApi: 'dxgi',
        gpuPreference: 'cpu',
      }),
    /modo CPU \(SW\)/i,
  );

  const panelSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'src/components/DesktopPerformancePanel.tsx'),
    'utf8',
  );
  assert.ok(panelSrc.includes('BLACK ENGINE NATIVE (Oficial · Pronto)'));
  assert.ok(panelSrc.includes('Verificando BLACK ENGINE NATIVE...'));
  assert.ok(panelSrc.includes('escolhe automaticamente DXGI (tela) ou WGC (janela)'));
  assert.equal(
    panelSrc.includes('API preferida do motor nativo:'),
    false,
    'Decorative native API switcher must remain removed',
  );

  const broadcastSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/views/BroadcastView.tsx'), 'utf8');
  assert.ok(
    broadcastSrc.includes(
      'Modo CPU (SW) selecionado — BLACK ENGINE NATIVE exige codificador H.264 em GPU.',
    ),
  );
});

test('Etapa 4 — FPS, captura e telemetria: H.264 level 4.2/5.1/5.2, pacing stall resync, IDR imediato, telemetria nativa no host e Rec/Dec/Exib no site', () => {
  const helperCpp = fs.readFileSync(
    path.join(REPO_ROOT, 'native/black-engine-webrtc/src/webrtc_helper_main.cpp'),
    'utf8',
  );
  assert.ok(helperCpp.includes('eAVEncH264VLevel5_1'));
  assert.ok(helperCpp.includes('SelectH264ProfileLevelId'));
  assert.ok(helperCpp.includes('42e02a'));
  assert.ok(helperCpp.includes('42e033'));
  assert.ok(helperCpp.includes('pacingBaseMs'));
  assert.ok(helperCpp.includes('\\"targetBitrateMbps\\":'));
  assert.ok(helperCpp.includes('\\"encodedBytesTotal\\":'));

  const broadcastSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/views/BroadcastView.tsx'), 'utf8');
  assert.ok(broadcastSrc.includes('if (nativeP2p && !roomRef.current && !p2p)'));
  assert.ok(broadcastSrc.includes('nativePrevStatsRef'));

  const watchSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/views/WatchView.tsx'), 'utf8');
  assert.ok(watchSrc.includes('FPS recebido / exibido'));
  assert.ok(watchSrc.includes('(VSync local)'));
});
