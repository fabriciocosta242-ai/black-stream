import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  AdaptiveAudioBitrateController,
  applyDesktopAudioBitrateToP2PSender,
  buildDisplayAudioPublishOptions,
  DEFAULT_DESKTOP_AUDIO_BITRATE_KBPS,
  DESKTOP_AUDIO_BITRATE_OPTIONS,
  DISPLAY_AUDIO_STEREO_BITRATE_BPS,
  isDesktopWindowsAudioEnhancedRuntime,
  sanitizeDesktopAudioBitrateKbps,
  tuneOpusSdpForDesktopAudio,
  type DesktopAudioBitrateKbps,
} from '../src/lib/audioOptimization';

const require = createRequire(import.meta.url);
const updaterMod = require('../electron/updater.cjs') as {
  OFFICIAL_GITHUB_UPDATE_REPO: {
    owner: string;
    repo: string;
    releaseType: string;
    vPrefixedTagName: boolean;
  };
  compareSemver: (a: string, b: string) => number;
  createDesktopUpdaterController: (options: Record<string, unknown>) => {
    init: () => Record<string, unknown>;
    getState: () => Record<string, unknown>;
    checkForUpdates: (opts?: { manual?: boolean }) => Promise<{
      ok: boolean;
      state: Record<string, unknown>;
      error?: string;
    }>;
  };
  formatUpdaterError: (err: unknown) => string;
  inspectGithubReleaseUpdateArtifacts: (
    releasePayload: Record<string, unknown>,
    expectedVersion?: string,
  ) => {
    ready: boolean;
    issues: string[];
    hasLatestYml: boolean;
    hasInstallerExe: boolean;
    hasBlockmap: boolean;
  };
};

const releaseArtifactsMod = require('../scripts/verifyDesktopReleaseArtifacts.cjs') as {
  OFFICIAL_OWNER: string;
  OFFICIAL_REPO: string;
  computeSha512Base64: (filePath: string) => string;
  validateReleaseOutputDir: (
    releaseDir: string,
    expectedVersion: string,
    options?: { checkAppUpdateYml?: boolean },
  ) => {
    ok: boolean;
    errors: string[];
    warnings: string[];
    parsedLatest: {
      version: string | null;
      installerPath: string | null;
      sha512: string | null;
    } | null;
  };
  validateGithubReleaseAssetsPayload: (
    payload: Record<string, unknown>,
    expectedVersion?: string,
  ) => { ok: boolean; errors: string[]; assets: string[] };
};

class MockAutoUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = false;
  autoRunAppAfterInstall = false;
  allowDowngrade = true;
  allowPrerelease = true;
  channel = '';
  requestHeaders: Record<string, string> = {};
  logger: unknown = null;
  feedConfig: unknown = null;
  nextResult: unknown = undefined;
  nextCheckHandler: (() => Promise<void>) | null = null;

  setFeedURL(cfg: unknown) {
    this.feedConfig = cfg;
  }

  async checkForUpdates() {
    this.emit('checking-for-update');
    if (this.nextCheckHandler) {
      await this.nextCheckHandler();
    }
    return this.nextResult;
  }
}

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

describe('#11 — Correção crítica do Auto-Updater Desktop + GitHub Releases', () => {
  it('detecta corretamente transições 1.0.2 -> 1.0.3, 1.0.3 -> 1.0.4 e mantém 1.0.4 -> 1.0.4 como atualizado', async () => {
    // 1.0.2 -> 1.0.3
    const mock1 = new MockAutoUpdater();
    const ctrl102 = updaterMod.createDesktopUpdaterController({
      isPackaged: true,
      platform: 'win32',
      currentVersion: '1.0.2',
      resourcesPath: 'C:\\Program Files\\BLACK STREAM\\resources',
      existsSync: (p: string) => String(p).endsWith('app-update.yml'),
      autoUpdater: mock1,
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    });
    ctrl102.init();
    assert.equal(mock1.channel, 'latest');
    assert.match(String(mock1.requestHeaders['Cache-Control'] || ''), /no-cache/i);
    mock1.nextCheckHandler = async () => {
      mock1.emit('update-available', { version: '1.0.3' });
    };
    const r1 = await ctrl102.checkForUpdates({ manual: true });
    assert.equal(r1.ok, true);
    assert.equal(r1.state.status, 'available');
    assert.equal(r1.state.availableVersion, '1.0.3');

    // 1.0.3 -> 1.0.4 (via deterministic checkForUpdates return value reconciliation)
    const mock2 = new MockAutoUpdater();
    const ctrl103 = updaterMod.createDesktopUpdaterController({
      isPackaged: true,
      platform: 'win32',
      currentVersion: '1.0.3',
      resourcesPath: 'C:\\Program Files\\BLACK STREAM\\resources',
      existsSync: (p: string) => String(p).endsWith('app-update.yml'),
      autoUpdater: mock2,
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    });
    ctrl103.init();
    mock2.nextResult = { updateInfo: { version: '1.0.4' } };
    const r2 = await ctrl103.checkForUpdates({ manual: true });
    assert.equal(r2.ok, true);
    assert.equal(r2.state.status, 'available');
    assert.equal(r2.state.availableVersion, '1.0.4');

    // 1.0.4 -> 1.0.4 (already up to date)
    const mock3 = new MockAutoUpdater();
    const ctrl104 = updaterMod.createDesktopUpdaterController({
      isPackaged: true,
      platform: 'win32',
      currentVersion: '1.0.4',
      resourcesPath: 'C:\\Program Files\\BLACK STREAM\\resources',
      existsSync: (p: string) => String(p).endsWith('app-update.yml'),
      autoUpdater: mock3,
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    });
    ctrl104.init();
    mock3.nextResult = { updateInfo: { version: '1.0.4' } };
    const r3 = await ctrl104.checkForUpdates({ manual: true });
    assert.equal(r3.ok, true);
    assert.equal(r3.state.status, 'not-available');
    assert.equal(r3.state.availableVersion, null);
  });

  it('ativa fallback oficial fabriciocosta242-ai/black-stream quando app-update.yml não existe no pacote Windows', () => {
    const mock = new MockAutoUpdater();
    const ctrl = updaterMod.createDesktopUpdaterController({
      isPackaged: true,
      platform: 'win32',
      currentVersion: '1.0.3',
      resourcesPath: 'C:\\App\\resources',
      existsSync: () => false,
      autoUpdater: mock,
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    });
    const st = ctrl.init();
    assert.equal(st.supported, true);
    assert.equal(st.status, 'idle');
    assert.deepEqual(mock.feedConfig, {
      provider: 'github',
      owner: 'fabriciocosta242-ai',
      repo: 'black-stream',
      releaseType: 'release',
      vPrefixedTagName: true,
    });
    assert.match(
      updaterMod.formatUpdaterError(new Error('HttpError: 404 Cannot find latest.yml in release')),
      /latest\.yml/i,
    );
  });

  it('detecta Release incompleta (como v1.0.3 sem latest.yml/.blockmap) e valida Release completa (v1.0.4)', () => {
    const incompleteV103 = updaterMod.inspectGithubReleaseUpdateArtifacts(
      {
        tag_name: 'v1.0.3',
        draft: false,
        prerelease: false,
        assets: [{ name: 'BLACK-STREAM-Setup-1.0.3-x64.exe' }],
      },
      '1.0.3',
    );
    assert.equal(incompleteV103.ready, false);
    assert.equal(incompleteV103.hasInstallerExe, true);
    assert.equal(incompleteV103.hasLatestYml, false);
    assert.equal(incompleteV103.hasBlockmap, false);
    assert.ok(incompleteV103.issues.includes('missing-latest-yml'));
    assert.ok(incompleteV103.issues.includes('missing-blockmap'));

    const completeV104 = updaterMod.inspectGithubReleaseUpdateArtifacts(
      {
        tag_name: 'v1.0.4',
        draft: false,
        prerelease: false,
        assets: [
          { name: 'BLACK-STREAM-Setup-1.0.4-x64.exe' },
          { name: 'BLACK-STREAM-Setup-1.0.4-x64.exe.blockmap' },
          { name: 'latest.yml' },
        ],
      },
      '1.0.4',
    );
    assert.equal(completeV104.ready, true);
    assert.deepEqual(completeV104.issues, []);
  });

  it('valida integridade local de latest.yml, .exe, .blockmap, SHA-512 e app-update.yml', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-release-check-'));
    try {
      const exeName = 'BLACK-STREAM-Setup-1.0.3-x64.exe';
      const exePath = path.join(tmpDir, exeName);
      fs.writeFileSync(exePath, Buffer.from('mock-nsis-installer-payload-1.0.3'));
      fs.writeFileSync(path.join(tmpDir, `${exeName}.blockmap`), Buffer.from('mock-blockmap'));
      const realSha = releaseArtifactsMod.computeSha512Base64(exePath);

      const appUpdateDir = path.join(tmpDir, 'win-unpacked', 'resources');
      fs.mkdirSync(appUpdateDir, { recursive: true });
      fs.writeFileSync(
        path.join(appUpdateDir, 'app-update.yml'),
        'provider: github\nowner: fabriciocosta242-ai\nrepo: black-stream\nupdaterCacheDirName: black-stream-updater\n',
      );

      // Missing latest.yml fails
      const missingRes = releaseArtifactsMod.validateReleaseOutputDir(tmpDir, '1.0.3');
      assert.equal(missingRes.ok, false);

      // Valid latest.yml passes
      fs.writeFileSync(
        path.join(tmpDir, 'latest.yml'),
        `version: 1.0.3\nfiles:\n  - url: ${exeName}\n    sha512: ${realSha}\n    size: 33\npath: ${exeName}\nsha512: ${realSha}\nreleaseDate: '2026-12-10T00:00:00.000Z'\n`,
      );
      const okRes = releaseArtifactsMod.validateReleaseOutputDir(tmpDir, '1.0.3');
      assert.equal(okRes.ok, true, okRes.errors.join('; '));

      // Corrupted SHA-512 fails
      fs.writeFileSync(
        path.join(tmpDir, 'latest.yml'),
        `version: 1.0.3\npath: ${exeName}\nsha512: INVALIDHASH==\n`,
      );
      const badShaRes = releaseArtifactsMod.validateReleaseOutputDir(tmpDir, '1.0.3');
      assert.equal(badShaRes.ok, false);
      assert.ok(badShaRes.errors.some((e) => /SHA-512/i.test(e)));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // Confirm electron-builder.yml & package.json pin fabriciocosta242-ai/black-stream & preserve 1.0.3
    const builderYml = fs.readFileSync(path.join(REPO_ROOT, 'electron-builder.yml'), 'utf8');
    assert.match(builderYml, /owner:\s*fabriciocosta242-ai/);
    assert.match(builderYml, /repo:\s*black-stream/);
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
      version: string;
      repository?: { url?: string };
    };
    assert.equal(pkg.version, '1.0.3');
    assert.match(String(pkg.repository?.url || ''), /fabriciocosta242-ai\/black-stream/);
  });
});

describe('#12 — Upgrade de qualidade de áudio Opus no Desktop Windows (sem afetar Web/WASAPI)', () => {
  const SAMPLE_CHROMIUM_SDP = [
    'v=0',
    'o=- 123 2 IN IP4 127.0.0.1',
    's=-',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111 103',
    'a=rtpmap:111 opus/48000/2',
    'a=fmtp:111 minptime=10;useinbandfec=1',
    'a=rtpmap:103 ISAC/16000',
  ].join('\r\n');

  it('reescreve SDP Opus para estéreo 48 kHz em 64/96/128/192 kbps com FEC ativo e DTX desativado', () => {
    assert.deepEqual([...DESKTOP_AUDIO_BITRATE_OPTIONS], [64, 96, 128, 192]);
    assert.equal(DEFAULT_DESKTOP_AUDIO_BITRATE_KBPS, 128);
    assert.equal(sanitizeDesktopAudioBitrateKbps(999), 128);

    for (const kbps of DESKTOP_AUDIO_BITRATE_OPTIONS) {
      const tuned = tuneOpusSdpForDesktopAudio(SAMPLE_CHROMIUM_SDP, {
        targetBitrateKbps: kbps,
        stereo: true,
      });
      assert.match(tuned, new RegExp(`a=fmtp:111 .*maxaveragebitrate=${kbps * 1000}`));
      assert.match(tuned, /a=fmtp:111 .*stereo=1/);
      assert.match(tuned, /a=fmtp:111 .*sprop-stereo=1/);
      assert.match(tuned, /a=fmtp:111 .*maxplaybackrate=48000/);
      assert.match(tuned, /a=fmtp:111 .*useinbandfec=1/);
      assert.match(tuned, /a=fmtp:111 .*usedtx=0/);
    }

    // Preserves mono when explicitly requested
    const monoTuned = tuneOpusSdpForDesktopAudio(SAMPLE_CHROMIUM_SDP, {
      targetBitrateKbps: 96,
      stereo: false,
    });
    assert.match(monoTuned, /a=fmtp:111 .*stereo=0/);
    assert.match(monoTuned, /a=fmtp:111 .*sprop-stereo=0/);
  });

  it('eleva maxBitrate diretamente no RTCRtpSender de áudio P2P e mantém escopo estritamente Desktop', async () => {
    let savedParams: RTCRtpSendParameters = {
      transactionId: 'tx-1',
      codecs: [],
      headerExtensions: [],
      rtcp: {},
      encodings: [{}],
    };
    const fakeSender = {
      getParameters: () => savedParams,
      setParameters: async (p: RTCRtpSendParameters) => {
        savedParams = p;
      },
    } as unknown as RTCRtpSender;

    for (const kbps of [64, 96, 128, 192] as DesktopAudioBitrateKbps[]) {
      const res = await applyDesktopAudioBitrateToP2PSender(fakeSender, kbps);
      assert.equal(res.ok, true);
      assert.equal(res.appliedBitrateBps, kbps * 1000);
    }

    // On Web (no window.blackStreamDesktop), enhanced Desktop runtime is strictly false
    assert.equal(isDesktopWindowsAudioEnhancedRuntime(), false);
    const fakeTrack = {
      readyState: 'live',
      getSettings: () => ({ sampleRate: 48000, channelCount: 2 }),
    } as unknown as MediaStreamTrack;
    const webPlan = buildDisplayAudioPublishOptions(fakeTrack, 'browser', {
      desktopAudioBitrateKbps: 64,
    });
    // Web ignores desktopAudioBitrateKbps and keeps its original default untouched
    assert.equal(webPlan.targetBitrateBps, DISPLAY_AUDIO_STEREO_BITRATE_BPS);

    // AdaptiveAudioBitrateController honors custom Desktop target while never dropping below 64 kbps
    const adaptive = new AdaptiveAudioBitrateController(true, 128_000);
    assert.equal(adaptive.getCurrentTargetBitrateBps(), 128_000);
  });

  it('preserva módulo nativo WASAPI da Etapa 6 intacto e marca contentHint="music" no bridge de áudio inteligente', () => {
    const smartAudioSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'lib', 'desktopSmartAudio.ts'),
      'utf8',
    );
    assert.match(smartAudioSrc, /live\.contentHint\s*=\s*'music'/);

    const wasapiAddon = fs.readFileSync(
      path.join(REPO_ROOT, 'native', 'windows-wasapi-loopback', 'src', 'addon.cpp'),
      'utf8',
    );
    assert.match(wasapiAddon, /PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE/);
    assert.match(wasapiAddon, /PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE/);
    assert.equal(
      wasapiAddon.includes('AUDIOCLIENT_PROCESS_LOOPBACK_MODE_'),
      false,
    );
  });
});

describe('#13 — Arraste livre + Independência funcional do Mini Black (F10) e Mini Tela (F9)', () => {
  it('define regras CSS .bs-window-drag e .bs-no-drag protegendo controles interativos e seleção de texto', () => {
    const css = fs.readFileSync(path.join(REPO_ROOT, 'src', 'index.css'), 'utf8');
    assert.match(css, /\.bs-window-drag\s*\{[\s\S]*-webkit-app-region:\s*drag/);
    assert.match(css, /\.bs-window-drag\s+button/);
    assert.match(css, /\.bs-window-drag\s+input/);
    assert.match(css, /\.bs-window-drag\s+select/);
    assert.match(css, /\.bs-window-drag\s+\.select-text/);
    assert.match(css, /\.bs-no-drag[\s\S]*-webkit-app-region:\s*no-drag/);
  });

  it('Mini Black (F10) e Mini Tela (F9) possuem arraste restrito à barra superior até antes do X, borda de resize preservada, 1440p, Mais configurações e aba Transmitir compartilhada', () => {
    const overlaysSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src', 'components', 'ElectronOverlays.tsx'),
      'utf8',
    );
    // Top-bar-only dragging ending before the X close button; outer & body remain clickable (bs-no-drag)
    assert.match(overlaysSrc, /aside className="bs-no-drag/);
    assert.match(overlaysSrc, /data-testid="mini-black-drag-handle"/);
    assert.match(overlaysSrc, /data-testid="mini-black-close-region"/);
    assert.match(overlaysSrc, /isFullscreen \? '' : 'p-\[4px\] bs-no-drag'/);
    assert.match(overlaysSrc, /data-testid="mini-tela-drag-handle"/);
    assert.match(overlaysSrc, /data-testid="mini-tela-close-region"/);

    // Mini Black: 1440p + Mais configurações panel (FPS, Opus audio bitrate, source picker)
    assert.match(overlaysSrc, /data-testid="mini-black-more-settings"/);
    assert.match(overlaysSrc, /data-testid="mini-black-more-settings-panel"/);
    assert.match(overlaysSrc, /'1440p'/);
    assert.match(overlaysSrc, /mini-black-fps-/);
    assert.match(overlaysSrc, /mini-black-audio-bitrate-/);
    assert.match(overlaysSrc, /listDesktopSources/);

    // Mini Tela: Transmitir tab sharing global broadcast state
    assert.match(overlaysSrc, /data-testid="mini-tela-tab-broadcast"/);
    assert.match(overlaysSrc, /data-testid="mini-tela-broadcast-panel"/);
    assert.match(overlaysSrc, /data-testid="mini-tela-start-broadcast"/);
    assert.match(overlaysSrc, /sendCmd\('broadcast-set-quality'/);
    assert.match(overlaysSrc, /sendCmd\('broadcast-set-audio-bitrate'/);
    assert.match(overlaysSrc, /sendCmd\('broadcast-start'/);
  });

  it('electron/main.cjs lembra posição arrastada do Mini Black e NÃO força abertura da janela principal ao iniciar/configurar transmissão', () => {
    const mainCjs = fs.readFileSync(
      path.join(REPO_ROOT, 'electron', 'main.cjs'),
      'utf8',
    );
    assert.match(mainCjs, /let overlayCustomPosition = null;/);
    assert.match(mainCjs, /overlayWindow\.on\('move'/);

    // Overlay command handler MUST NOT call showAndFocusMainWindow('broadcast') on start-stream
    const overlayCmdBlockMatch = /ipcMain\.on\('blackstream:overlay-command'[\s\S]*?\n\}\);/.exec(
      mainCjs,
    );
    assert.ok(overlayCmdBlockMatch, 'handler blackstream:overlay-command deve existir');
    assert.equal(
      overlayCmdBlockMatch[0].includes("showAndFocusMainWindow('broadcast')"),
      false,
      'Mini Black start-stream não deve forçar abertura da janela principal',
    );

    // App.tsx mounts single shared BroadcastView silently with silentDesktopStart: true
    const appTsx = fs.readFileSync(path.join(REPO_ROOT, 'src', 'App.tsx'), 'utf8');
    assert.match(appTsx, /triggerSilentDesktopBroadcastStart/);
    assert.match(appTsx, /silentDesktopStart:\s*true/);
    assert.match(appTsx, /broadcast:\s*effectiveBroadcastSnapshot/);
    assert.match(appTsx, /onBroadcastSnapshotChange=\{setBroadcastOverlaySnapshot\}/);
  });
});
