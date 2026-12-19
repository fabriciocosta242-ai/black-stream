import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { evaluateDesktopLiveComparison } from '../src/lib/desktopPerformanceEngine.ts';
import { P2PRoomSession } from '../src/lib/p2pStreamEngine.ts';

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const desktopSettings = require('../electron/desktopSettings.cjs');
const performanceTelemetry = require('../electron/performanceTelemetry.cjs');
const updaterMod = require('../electron/updater.cjs');

describe('1.1 — Área de arraste exclusiva na barra superior (Mini Black F10 e Mini Tela F9)', () => {
  it('Mini Black e Mini Tela restringem .bs-window-drag à barra superior até antes do X e protegem containers/botões com .bs-no-drag', () => {
    const overlaysSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'components', 'ElectronOverlays.tsx'),
      'utf8',
    );
    const cssSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'index.css'),
      'utf8',
    );

    // Neither window root may use whole-window drag
    assert.doesNotMatch(overlaysSrc, /<aside\s+className="bs-window-drag/);
    assert.match(overlaysSrc, /<aside\s+className="bs-no-drag/);

    // Mini Black: dedicated top-bar drag handle + separate close region immediately after
    assert.match(overlaysSrc, /data-testid="mini-black-drag-handle"/);
    assert.match(overlaysSrc, /data-testid="mini-black-close-region"/);
    const mbHandleIdx = overlaysSrc.indexOf('data-testid="mini-black-drag-handle"');
    const mbCloseIdx = overlaysSrc.indexOf('data-testid="mini-black-close-region"');
    assert.ok(mbHandleIdx > 0 && mbCloseIdx > mbHandleIdx, 'Mini Black drag handle must precede close button region');

    // Mini Tela: dedicated top-bar drag handle + separate close region immediately after
    assert.match(overlaysSrc, /data-testid="mini-tela-drag-handle"/);
    assert.match(overlaysSrc, /data-testid="mini-tela-close-region"/);
    const mtHandleIdx = overlaysSrc.indexOf('data-testid="mini-tela-drag-handle"');
    const mtCloseIdx = overlaysSrc.indexOf('data-testid="mini-tela-close-region"');
    assert.ok(mtHandleIdx > 0 && mtCloseIdx > mtHandleIdx, 'Mini Tela drag handle must precede close button region');

    // CSS enforces !important on .bs-no-drag and interactive descendants inside .bs-window-drag
    assert.match(cssSrc, /\.bs-no-drag[\s\S]*-webkit-app-region:\s*no-drag\s*!important/);
    assert.match(cssSrc, /\.bs-window-drag\s+button[\s\S]*-webkit-app-region:\s*no-drag\s*!important/);
    assert.match(cssSrc, /\.bs-window-drag\s+\[role="tab"\]/);
  });
});

describe('1.2 — Inicialização com o Windows + Iniciar minimizado na bandeja', () => {
  it('buildWindowsRunCommand aplica aspas no caminho com espaços e anexa --start-minimized quando habilitado', () => {
    const exePath = 'C:\\Users\\DemoUser\\AppData\\Local\\Programs\\BLACK STREAM\\BLACK STREAM.exe';

    const cmdMinimized = desktopSettings.buildWindowsRunCommand(exePath, {
      launchAtLogin: true,
      startMinimized: true,
    });
    assert.equal(cmdMinimized, `"${exePath}" --startup --start-minimized`);

    const cmdNormal = desktopSettings.buildWindowsRunCommand(exePath, {
      launchAtLogin: true,
      startMinimized: false,
    });
    assert.equal(cmdNormal, `"${exePath}" --startup`);

    const cmdEmpty = desktopSettings.buildWindowsRunCommand('', {
      launchAtLogin: true,
      startMinimized: true,
    });
    assert.equal(cmdEmpty, '');
  });

  it('syncWindowsStartupRegistry registra chave canônica, remove duplicatas legadas, limpa override StartupApproved e desativa sem sobras', () => {
    const exePath = 'C:\\Program Files\\BLACK STREAM\\BLACK STREAM.exe';
    const regStore = new Map<string, Map<string, string>>();
    const getKey = (keyPath: string) => {
      let map = regStore.get(keyPath);
      if (!map) {
        map = new Map();
        regStore.set(keyPath, map);
      }
      return map;
    };

    // Pre-populate legacy duplicate Electron key and a Windows Task Manager disabled override
    getKey(desktopSettings.WINDOWS_RUN_REGISTRY_KEY).set(
      'electron.app.BLACK STREAM',
      'C:\\OldPath\\BLACK STREAM.exe',
    );
    getKey(desktopSettings.WINDOWS_STARTUP_APPROVED_KEY).set(
      desktopSettings.WINDOWS_RUN_VALUE_NAME,
      '03000000AABBCCDD00000000',
    );

    const mockRunReg = (args: string[]) => {
      const [op, keyPath] = args;
      const vIdx = args.indexOf('/v');
      const valueName = vIdx >= 0 ? args[vIdx + 1] : '';
      const keyMap = getKey(keyPath);

      if (op === 'add') {
        const dIdx = args.indexOf('/d');
        const data = dIdx >= 0 ? args[dIdx + 1] : '';
        keyMap.set(valueName, data);
        return 'The operation completed successfully.';
      }
      if (op === 'delete') {
        keyMap.delete(valueName);
        return 'The operation completed successfully.';
      }
      if (op === 'query') {
        if (!keyMap.has(valueName)) {
          throw new Error('ERROR: The system was unable to find the specified registry key or value.');
        }
        const val = keyMap.get(valueName)!;
        const regType = keyPath === desktopSettings.WINDOWS_STARTUP_APPROVED_KEY ? 'REG_BINARY' : 'REG_SZ';
        return `\n${keyPath}\n    ${valueName}    ${regType}    ${val}\n`;
      }
      return '';
    };

    // Enable with explicit user toggle -> writes canonical entry, deletes legacy duplicate, clears StartupApproved block
    const enabledResult = desktopSettings.syncWindowsStartupRegistry(
      { launchAtLogin: true, startMinimized: true, closeToTray: true },
      { execPath: exePath, runRegCommand: mockRunReg, explicitUserToggle: true },
    );
    assert.equal(enabledResult.synced, true);
    assert.equal(enabledResult.verified, true);
    assert.equal(enabledResult.disabledByWindows, false);
    assert.equal(enabledResult.registryCommand, `"${exePath}" --startup --start-minimized`);
    assert.equal(
      getKey(desktopSettings.WINDOWS_RUN_REGISTRY_KEY).has('electron.app.BLACK STREAM'),
      false,
      'Legacy duplicate registry entry must be removed',
    );

    // Simulate Windows Task Manager disabling the entry later -> inspect detects disabledByWindows = true
    getKey(desktopSettings.WINDOWS_STARTUP_APPROVED_KEY).set(
      desktopSettings.WINDOWS_RUN_VALUE_NAME,
      '030000001122334400000000',
    );
    const inspectedDisabled = desktopSettings.inspectWindowsStartupStatus(
      { launchAtLogin: true, startMinimized: true },
      {
        platform: 'win32',
        isPackaged: true,
        execPath: exePath,
        runRegCommand: mockRunReg,
      },
    );
    assert.equal(inspectedDisabled.registered, true);
    assert.equal(inspectedDisabled.matchesExpected, true);
    assert.equal(inspectedDisabled.disabledByWindows, true);

    // Disable startup -> removes canonical entry cleanly
    const disabledResult = desktopSettings.syncWindowsStartupRegistry(
      { launchAtLogin: false, startMinimized: true, closeToTray: true },
      { execPath: exePath, runRegCommand: mockRunReg, explicitUserToggle: true },
    );
    assert.equal(disabledResult.synced, true);
    assert.equal(disabledResult.verified, true);
    assert.equal(disabledResult.registryCommand, null);
    assert.equal(
      getKey(desktopSettings.WINDOWS_RUN_REGISTRY_KEY).has(desktopSettings.WINDOWS_RUN_VALUE_NAME),
      false,
    );
  });

  it('parseWindowsStartupApprovedBinary diferencia desativado (03) de ativado (02) e detecta argv --start-minimized', () => {
    const disabledOut = '    BLACK STREAM    REG_BINARY    030000000000000000000000';
    assert.equal(desktopSettings.parseWindowsStartupApprovedBinary(disabledOut).disabled, true);

    const enabledOut = '    BLACK STREAM    REG_BINARY    020000000000000000000000';
    assert.equal(desktopSettings.parseWindowsStartupApprovedBinary(enabledOut).disabled, false);

    assert.equal(
      desktopSettings.shouldLaunchHiddenToTray(
        ['BLACK STREAM.exe', '--start-minimized'],
        { launchAtLogin: true, startMinimized: false },
      ),
      true,
    );
    assert.equal(
      desktopSettings.isMinimizedSecondInstanceArgv(['BLACK STREAM.exe', '--start-minimized']),
      true,
    );
    assert.equal(
      desktopSettings.isMinimizedSecondInstanceArgv(['BLACK STREAM.exe']),
      false,
    );
  });

  it('installer.nsh preserva e atualiza entrada HKCU\\...\\Run em atualizações e remove somente na desinstalação completa', () => {
    const nsh = fs.readFileSync(
      path.join(REPO_ROOT, 'electron', 'nsis', 'installer.nsh'),
      'utf8',
    );
    assert.match(nsh, /!macro customInstall/);
    assert.match(nsh, /Software\\Microsoft\\Windows\\CurrentVersion\\Run/);
    assert.match(nsh, /--start-minimized/);
    assert.match(nsh, /!macro customUnInstall/);
    assert.match(nsh, /\$\{ifNot\} \$\{isUpdated\}/);
  });
});

describe('1.3 — Pipeline de FPS, captura WGC, preservação de codec de GPU no P2P e diagnóstico de gargalo', () => {
  it('P2PRoomSession.setLocalTracks preserva preferredCodec e hardwareCaps ao atualizar bitrate/FPS sem regredir para CPU VP8', () => {
    const session = new P2PRoomSession({
      roomName: 'room-rtx3050',
      bootstrap: {
        channelId: 'ch-rtx3050',
        signalingProvider: 'backend-ws',
        peerId: 'host-1',
        peerRole: 'host',
        signalingToken: 'test-token',
        iceServers: [],
        hasTurn: false,
        turnNotice: null,
      },
      encoding: {
        quality: '1080p',
        fps: 60,
        manualBitrateMbps: 10,
        preferredCodec: 'h264',
        hardwareCaps: {
          detectedAt: Date.now(),
          gpu: {
            vendor: 'NVIDIA',
            renderer: 'NVIDIA GeForce RTX 3050',
            rawVendor: 'NVIDIA Corporation',
            isSoftwareRenderer: false,
            source: 'webgl',
          },
          availableSenderCodecs: ['video/H264', 'video/VP9', 'video/VP8'],
          availableReceiverCodecs: ['video/H264', 'video/VP9', 'video/VP8'],
          codecs: [],
          encodeHardwareSupported: true,
          decodeHardwareSupported: true,
          preferredHardwareCodec: 'h264',
        },
      },
    });

    // Simulate BroadcastView calling setLocalTracks without re-specifying preferredCodec/hardwareCaps
    session.setLocalTracks(null, null, {
      quality: '1080p',
      fps: 60,
      manualBitrateMbps: 12,
    });

    const cfg = session.getEncodingConfig();
    assert.equal(cfg.preferredCodec, 'h264', 'preferredCodec MUST NOT be wiped by setLocalTracks');
    assert.equal(cfg.hardwareCaps?.gpu.renderer, 'NVIDIA GeForce RTX 3050');
    assert.equal(cfg.manualBitrateMbps, 12);
    assert.equal(cfg.fps, 60);
  });

  it('buildWindowsCaptureFeatureFlags desabilita WebRtcAllowWgcZeroHz para evitar throttle de ~17-18 FPS na captura WGC', () => {
    const wgcFlags = performanceTelemetry.buildWindowsCaptureFeatureFlags('wgc');
    assert.ok(
      wgcFlags.disableFeatures.includes('WebRtcAllowWgcZeroHz'),
      'WebRtcAllowWgcZeroHz must be disabled under WGC',
    );
    assert.ok(
      !wgcFlags.enableFeatures.includes('WebRtcAllowWgcZeroHz'),
      'WebRtcAllowWgcZeroHz must not be enabled under WGC',
    );
    assert.ok(wgcFlags.enableFeatures.includes('WebRtcAllowWgcDesktopCapturer'));
  });

  it('evaluateDesktopLiveComparison classifica gargalos reais (CPU software, captura limitada, rede) mantendo FPS pedido vs captura vs encode vs envio', () => {
    const baseDiag = {
      trackSettingsFps: 60,
      trackCapabilitiesMinFps: 1,
      trackCapabilitiesMaxFps: 60,
      trackConstraintsMaxFps: 60,
      senderMaxBitrateBps: 10_000_000,
      framesDropped: 0,
      framesEncoded: 1200,
      jitterMs: 2,
      availableOutgoingBitrate: 15_000_000,
      qualityLimitationDurations: null,
      qualityLimitationDurationsDelta: null,
      bottleneck: 'none' as const,
      activeLayersCount: 1,
      activeLayerRids: ['f'],
    };

    // Reproduces the exact user report: 1080p @ 60 FPS, Software (CPU) 25.2ms/frame, 17-18 FPS, 0% loss
    const cpuCase = evaluateDesktopLiveComparison({
      configuredQuality: '1080p',
      configuredFps: 60,
      configuredBitrateBps: 10_000_000,
      configuredCodec: 'h264',
      hardwareMode: 'enabled',
      gpuPreference: 'dedicated',
      sysTelemetry: null,
      connectionStateLabel: 'P2P Conectado',
      diagnostics: {
        ...baseDiag,
        codec: 'vp8',
        encoderImplementation: 'libvpx',
        encoderMode: 'software',
        sourceWidth: 1728,
        sourceHeight: 1080,
        txWidth: 1728,
        txHeight: 1080,
        captureFps: 17,
        mediaSourceFps: 17,
        encodeFps: 18,
        sentFps: 18,
        encodeTimeMs: 25.2,
        bitrateBps: 8_200_000,
        qualityLimitationReason: 'cpu',
        packetLossRate: 0,
        rttMs: 22,
      },
    });
    assert.equal(cpuCase.bottleneckCategory, 'cpu');
    assert.equal(cpuCase.configuredFps, 60);
    assert.equal(cpuCase.captureFps, 17);
    assert.equal(cpuCase.encodeFps, 18);
    assert.equal(cpuCase.sentFps, 18);
    assert.match(cpuCase.bottleneckLabel, /CPU/i);

    // Hardware encode healthy (4.1ms/frame) but WGC capture stuck at 18 FPS
    const captureCase = evaluateDesktopLiveComparison({
      configuredQuality: '1080p',
      configuredFps: 60,
      configuredBitrateBps: 10_000_000,
      configuredCodec: 'h264',
      hardwareMode: 'enabled',
      gpuPreference: 'dedicated',
      sysTelemetry: null,
      connectionStateLabel: 'P2P Conectado',
      diagnostics: {
        ...baseDiag,
        codec: 'h264',
        encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
        encoderMode: 'hardware',
        sourceWidth: 1920,
        sourceHeight: 1080,
        txWidth: 1920,
        txHeight: 1080,
        captureFps: 18,
        mediaSourceFps: 18,
        encodeFps: 18,
        sentFps: 18,
        encodeTimeMs: 4.1,
        bitrateBps: 9_000_000,
        qualityLimitationReason: 'none',
        packetLossRate: 0,
        rttMs: 18,
      },
    });
    assert.equal(captureCase.bottleneckCategory, 'capture');
    assert.match(captureCase.bottleneckLabel, /captura/i);

    // Network loss / bandwidth bottleneck
    const networkCase = evaluateDesktopLiveComparison({
      configuredQuality: '1080p',
      configuredFps: 60,
      configuredBitrateBps: 10_000_000,
      configuredCodec: 'h264',
      hardwareMode: 'enabled',
      gpuPreference: 'dedicated',
      sysTelemetry: null,
      connectionStateLabel: 'P2P Conectado',
      diagnostics: {
        ...baseDiag,
        codec: 'h264',
        encoderImplementation: 'MediaFoundationVideoEncodeAccelerator',
        encoderMode: 'hardware',
        sourceWidth: 1920,
        sourceHeight: 1080,
        txWidth: 1920,
        txHeight: 1080,
        captureFps: 60,
        mediaSourceFps: 60,
        encodeFps: 59,
        sentFps: 28,
        encodeTimeMs: 3.5,
        bitrateBps: 2_400_000,
        qualityLimitationReason: 'bandwidth',
        packetLossRate: 0.065,
        rttMs: 140,
      },
    });
    assert.equal(networkCase.bottleneckCategory, 'network');
  });
});

describe('1.4 — Auto-updater com fallback oficial GitHub Releases (ex.: v1.0.4 sem latest.yml)', () => {
  it('detecta v1.0.4 via API oficial do GitHub mesmo quando latest.yml retorna 404, baixa com progresso, valida SHA-256 e prepara instalação', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-updater-fallback-'));
    try {
      const fakeInstallerBytes = Buffer.from('MZ-FAKE-BLACK-STREAM-1.0.4-INSTALLER-PAYLOAD');
      const expectedSha256 = crypto
        .createHash('sha256')
        .update(fakeInstallerBytes)
        .digest('hex');

      class FakeAutoUpdater extends EventEmitter {
        autoDownload = false;
        autoInstallOnAppQuit = true;
        allowDowngrade = false;
        allowPrerelease = false;
        async checkForUpdates() {
          const err = new Error(
            'HttpError: 404 "Cannot find latest.yml in the latest release artifacts (https://github.com/fabriciocosta242-ai/black-stream/releases/download/v1.0.4/latest.yml)"',
          );
          this.emit('error', err);
          throw err;
        }
        async downloadUpdate() {
          throw new Error('Should not call native downloadUpdate in fallback mode');
        }
        quitAndInstall() {
          throw new Error('Should not call native quitAndInstall in fallback mode');
        }
      }

      const installerUrl =
        'https://github.com/fabriciocosta242-ai/black-stream/releases/download/v1.0.4/BLACK-STREAM-Setup-1.0.4-x64.exe';

      const mockFetch = async (url: string) => {
        if (url === updaterMod.OFFICIAL_GITHUB_LATEST_RELEASE_API_URL) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              tag_name: 'v1.0.4',
              name: 'BLACK STREAM 1.0.4',
              draft: false,
              prerelease: false,
              html_url: 'https://github.com/fabriciocosta242-ai/black-stream/releases/tag/v1.0.4',
              body: 'Correções do Desktop 1.0.4',
              published_at: '2026-12-10T18:00:00Z',
              assets: [
                {
                  name: 'BLACK-STREAM-Setup-1.0.4-x64.exe',
                  size: fakeInstallerBytes.length,
                  digest: `sha256:${expectedSha256}`,
                  browser_download_url: installerUrl,
                },
              ],
            }),
          };
        }
        if (url === installerUrl) {
          const chunk = new Uint8Array(fakeInstallerBytes);
          let sent = false;
          return {
            ok: true,
            status: 200,
            headers: {
              get: (name: string) =>
                name.toLowerCase() === 'content-length' ? String(chunk.length) : null,
            },
            body: {
              getReader: () => ({
                read: async () => {
                  if (sent) return { done: true, value: undefined };
                  sent = true;
                  return { done: false, value: chunk };
                },
              }),
            },
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };

      const launched: Array<{ cmd: string; args: string[] }> = [];
      let quitRequested = false;
      const openedUrls: string[] = [];

      const controller = updaterMod.createDesktopUpdaterController({
        currentVersion: '1.0.3',
        isPackaged: true,
        platform: 'win32',
        hasAppUpdateYml: true,
        enableGithubApiFallback: true,
        downloadDir: tmpDir,
        autoUpdater: new FakeAutoUpdater(),
        fetchFn: mockFetch,
        launchInstaller: (installerPath: string) => {
          launched.push({ cmd: installerPath, args: ['--updated'] });
        },
        onQuitAfterExternalInstaller: () => {
          quitRequested = true;
        },
        onOpenExternalUrl: (u: string) => {
          openedUrls.push(u);
          return true;
        },
      });

      controller.init();

      // Automatic background check (manual: false) MUST detect v1.0.4 via fallback!
      const checkRes = await controller.checkForUpdates({ manual: false });
      assert.equal(checkRes.ok, true);
      assert.equal(checkRes.state.status, 'available');
      assert.equal(checkRes.state.availableVersion, '1.0.4');
      assert.equal(checkRes.state.deliveryMode, 'github-installer-fallback');
      assert.equal(checkRes.state.manualDownloadUrl, installerUrl);

      // Manual fallback URL opens securely
      const manualOpen = controller.openManualDownload();
      assert.equal(manualOpen.ok, true);
      assert.equal(openedUrls[0], installerUrl);

      // Download verifies SHA-256 and transitions to 'downloaded'
      const downloadRes = await controller.downloadUpdate();
      assert.equal(downloadRes.ok, true);
      assert.equal(downloadRes.state.status, 'downloaded');
      assert.equal(downloadRes.state.progress?.percent, 100);

      // Install launches downloaded installer and requests clean app quit
      const installRes = controller.installAndRestart();
      assert.equal(installRes.ok, true);
      assert.equal(launched.length, 1);
      assert.ok(launched[0].cmd.endsWith('BLACK-STREAM-Setup-1.0.4-x64.exe'));
      assert.equal(quitRequested, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejeita instalador com SHA-256 divergente no fallback do GitHub e impede execução', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-updater-badsha-'));
    try {
      const tamperedBytes = Buffer.from('TAMPERED-BYTES');
      const installerUrl =
        'https://github.com/fabriciocosta242-ai/black-stream/releases/download/v1.0.4/BLACK-STREAM-Setup-1.0.4-x64.exe';

      class FakeAutoUpdater extends EventEmitter {
        autoDownload = false;
        autoInstallOnAppQuit = true;
        allowDowngrade = false;
        allowPrerelease = false;
        async checkForUpdates() {
          throw new Error('404 latest.yml not found');
        }
      }

      const controller = updaterMod.createDesktopUpdaterController({
        currentVersion: '1.0.3',
        isPackaged: true,
        platform: 'win32',
        hasAppUpdateYml: true,
        enableGithubApiFallback: true,
        downloadDir: tmpDir,
        autoUpdater: new FakeAutoUpdater(),
        fetchFn: async (url: string) => {
          if (url === updaterMod.OFFICIAL_GITHUB_LATEST_RELEASE_API_URL) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                tag_name: 'v1.0.4',
                draft: false,
                prerelease: false,
                html_url: 'https://github.com/fabriciocosta242-ai/black-stream/releases/tag/v1.0.4',
                assets: [
                  {
                    name: 'BLACK-STREAM-Setup-1.0.4-x64.exe',
                    size: tamperedBytes.length,
                    digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
                    browser_download_url: installerUrl,
                  },
                ],
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            headers: { get: () => String(tamperedBytes.length) },
            arrayBuffer: async () =>
              tamperedBytes.buffer.slice(
                tamperedBytes.byteOffset,
                tamperedBytes.byteOffset + tamperedBytes.byteLength,
              ),
          };
        },
      });

      controller.init();
      await controller.checkForUpdates({ manual: true });
      const dlRes = await controller.downloadUpdate();
      assert.equal(dlRes.ok, false);
      assert.equal(dlRes.state.status, 'error');
      assert.match(String(dlRes.state.error), /SHA-256|integridade/i);

      const installRes = controller.installAndRestart();
      assert.equal(installRes.ok, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('reconcilia update-not-available do electron-updater contra GitHub Releases e trata download interrompido, truncado, erro de rede e arquivo HTML inválido', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-updater-resilience-'));
    try {
      const installerUrl =
        'https://github.com/fabriciocosta242-ai/black-stream/releases/download/v1.0.4/BLACK-STREAM-Setup-1.0.4-x64.exe';
      const validBytes = Buffer.from('MZ-VALID-INSTALLER-PAYLOAD-104');
      const validSha = crypto.createHash('sha256').update(validBytes).digest('hex');

      class StaleNotAvailableUpdater extends EventEmitter {
        autoDownload = false;
        autoInstallOnAppQuit = true;
        allowDowngrade = false;
        allowPrerelease = false;
        async checkForUpdates() {
          this.emit('checking-for-update');
          this.emit('update-not-available', { version: '1.0.2' });
          return { updateInfo: { version: '1.0.2' } };
        }
      }

      let downloadAttempt = 0;
      const controller = updaterMod.createDesktopUpdaterController({
        currentVersion: '1.0.3',
        isPackaged: true,
        platform: 'win32',
        hasAppUpdateYml: true,
        enableGithubApiFallback: true,
        downloadDir: tmpDir,
        autoUpdater: new StaleNotAvailableUpdater(),
        fetchFn: async (url: string) => {
          if (url === updaterMod.OFFICIAL_GITHUB_LATEST_RELEASE_API_URL) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                tag_name: 'v1.0.4',
                draft: false,
                prerelease: false,
                html_url: 'https://github.com/fabriciocosta242-ai/black-stream/releases/tag/v1.0.4',
                assets: [
                  {
                    name: 'BLACK-STREAM-Setup-1.0.4-x64.exe',
                    size: validBytes.length,
                    digest: `sha256:${validSha}`,
                    browser_download_url: installerUrl,
                  },
                ],
              }),
            };
          }

          downloadAttempt += 1;
          if (downloadAttempt === 1) {
            // Attempt 1: truncated download (interrupted before expected length)
            const partial = validBytes.subarray(0, 8);
            return {
              ok: true,
              status: 200,
              url: 'https://objects.githubusercontent.com/release-asset',
              headers: {
                get: (h: string) =>
                  h.toLowerCase() === 'content-length'
                    ? String(validBytes.length)
                    : 'application/octet-stream',
              },
              arrayBuffer: async () =>
                partial.buffer.slice(partial.byteOffset, partial.byteOffset + partial.byteLength),
            };
          }
          if (downloadAttempt === 2) {
            // Attempt 2: network drop mid-stream
            let sent = false;
            return {
              ok: true,
              status: 200,
              url: 'https://objects.githubusercontent.com/release-asset',
              headers: { get: () => String(validBytes.length) },
              body: {
                getReader: () => ({
                  read: async () => {
                    if (!sent) {
                      sent = true;
                      return { done: false, value: new Uint8Array(validBytes.subarray(0, 4)) };
                    }
                    throw new Error('read ECONNRESET');
                  },
                }),
              },
            };
          }
          if (downloadAttempt === 3) {
            // Attempt 3: invalid HTML error response
            return {
              ok: true,
              status: 200,
              url: 'https://objects.githubusercontent.com/release-asset',
              headers: {
                get: (h: string) =>
                  h.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null,
              },
              arrayBuffer: async () => Buffer.from('<html>502 Bad Gateway</html>'),
            };
          }
          // Attempt 4: clean valid download succeeds after prior failures
          return {
            ok: true,
            status: 200,
            url: 'https://objects.githubusercontent.com/release-asset',
            headers: {
              get: (h: string) =>
                h.toLowerCase() === 'content-length'
                  ? String(validBytes.length)
                  : 'application/octet-stream',
            },
            arrayBuffer: async () =>
              validBytes.buffer.slice(
                validBytes.byteOffset,
                validBytes.byteOffset + validBytes.byteLength,
              ),
          };
        },
      });

      controller.init();
      // Even though electron-updater emitted update-not-available, GitHub Releases reconciliation detects v1.0.4!
      const checkRes = await controller.checkForUpdates({ manual: true });
      assert.equal(checkRes.ok, true);
      assert.equal(checkRes.state.status, 'available');
      assert.equal(checkRes.state.availableVersion, '1.0.4');

      // 1. Truncated download rejected & .part cleaned up
      const truncRes = await controller.downloadUpdate();
      assert.equal(truncRes.ok, false);
      assert.equal(truncRes.state.status, 'error');
      assert.match(String(truncRes.state.error), /interrompido/i);
      assert.equal(fs.readdirSync(tmpDir).length, 0, '.part file must be removed after truncated download');

      // 2. Network drop rejected & .part cleaned up
      const netRes = await controller.downloadUpdate();
      assert.equal(netRes.ok, false);
      assert.equal(netRes.state.status, 'error');
      assert.match(String(netRes.state.error), /conexão|internet/i);
      assert.equal(fs.readdirSync(tmpDir).length, 0, '.part file must be removed after network drop');

      // 3. Invalid HTML file rejected
      const htmlRes = await controller.downloadUpdate();
      assert.equal(htmlRes.ok, false);
      assert.equal(htmlRes.state.status, 'error');
      assert.match(String(htmlRes.state.error), /instalador oficial válido|descartado/i);

      // 4. Subsequent retry downloads cleanly and verifies SHA-256
      const okRes = await controller.downloadUpdate();
      assert.equal(okRes.ok, true);
      assert.equal(okRes.state.status, 'downloaded');
      assert.equal(okRes.state.progress?.percent, 100);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('2.1 — Remoção de mensagens privadas entre amigos (Site/Web e Desktop/Windows)', () => {
  it('remove ProfileChatPanel e todos os botões/abas/controles de DM preservando amigos, presença, convites e perfil', () => {
    assert.equal(
      fs.existsSync(path.join(REPO_ROOT, 'src', 'components', 'ProfileChatPanel.tsx')),
      false,
      'ProfileChatPanel.tsx must be deleted',
    );

    const accountView = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'views', 'AccountView.tsx'),
      'utf8',
    );
    const friendsPanel = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'components', 'ProfileFriendsPanel.tsx'),
      'utf8',
    );
    const notifModal = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'components', 'NotificationsCenterModal.tsx'),
      'utf8',
    );
    const appSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'App.tsx'),
      'utf8',
    );

    // No private DM UI anywhere
    assert.doesNotMatch(accountView, /ProfileChatPanel|allowDirectMessages|Mensagens privadas/);
    assert.doesNotMatch(friendsPanel, /onOpenChatWithFriend|Enviar mensagem|Conversar/);
    assert.doesNotMatch(notifModal, /enableMessages|mutedPeerIds|Mensagens diretas/);
    assert.doesNotMatch(appSrc, /chat:message|incomingRealtimeMessage|handleToggleMutePeer/);

    // Preserved features in AccountView & ProfileFriendsPanel
    assert.match(accountView, /Personalizar Perfil/);
    assert.match(accountView, /Amigos/);
    assert.match(friendsPanel, /Assistir/);
    assert.match(friendsPanel, /Ver perfil/);
    assert.match(friendsPanel, /Solicitações de amizade/);
  });
});
