import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const updaterMod = require('../electron/updater.cjs') as {
  compareSemver: (a: string, b: string) => number;
  createDesktopUpdaterController: (options: Record<string, unknown>) => {
    init: () => Record<string, unknown>;
    getState: () => Record<string, unknown>;
    checkForUpdates: (opts?: { manual?: boolean }) => Promise<{
      ok: boolean;
      state: Record<string, unknown>;
      error?: string;
    }>;
    downloadUpdate: () => Promise<{
      ok: boolean;
      state: Record<string, unknown>;
      error?: string;
    }>;
    deferUpdate: () => { ok: boolean; state: Record<string, unknown> };
    installAndRestart: () => {
      ok: boolean;
      state: Record<string, unknown>;
      error?: string;
    };
    stopAutoCheckSchedule: () => void;
  };
  formatUpdaterError: (err: unknown) => string;
  normalizeSecureUpdateFeedUrl: (rawUrl: string) => string | null;
  sanitizeReleaseNotes: (rawNotes: unknown) => string | null;
};

class MockAutoUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = false;
  autoRunAppAfterInstall = false;
  allowDowngrade = true;
  allowPrerelease = true;
  logger: unknown = null;
  feedConfig: unknown = null;
  checkCalls = 0;
  downloadCalls = 0;
  quitAndInstallCalls: Array<[boolean, boolean]> = [];
  nextCheckHandler: (() => Promise<void>) | null = null;
  nextDownloadHandler: (() => Promise<void>) | null = null;

  setFeedURL(cfg: unknown) {
    this.feedConfig = cfg;
  }

  async checkForUpdates() {
    this.checkCalls += 1;
    this.emit('checking-for-update');
    if (this.nextCheckHandler) {
      await this.nextCheckHandler();
    }
  }

  async downloadUpdate() {
    this.downloadCalls += 1;
    if (this.nextDownloadHandler) {
      await this.nextDownloadHandler();
    }
  }

  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean) {
    this.quitAndInstallCalls.push([isSilent, isForceRunAfter]);
  }
}

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

describe('Desktop Auto-Updater (Electron + Windows NSIS + CI/CD)', () => {
  it('valida estritamente URLs HTTPS de atualização e sanitiza release notes contra HTML/XSS', () => {
    assert.equal(
      updaterMod.normalizeSecureUpdateFeedUrl('https://updates.blackstream.app/win///'),
      'https://updates.blackstream.app/win',
    );
    assert.equal(updaterMod.normalizeSecureUpdateFeedUrl('http://updates.blackstream.app/win'), null);
    assert.equal(updaterMod.normalizeSecureUpdateFeedUrl('https://localhost/updates'), null);
    assert.equal(updaterMod.normalizeSecureUpdateFeedUrl('https://127.0.0.1/updates'), null);
    assert.equal(updaterMod.normalizeSecureUpdateFeedUrl('https://192.168.1.10/updates'), null);
    assert.equal(updaterMod.normalizeSecureUpdateFeedUrl('https://169.254.169.254/latest'), null);
    assert.equal(updaterMod.normalizeSecureUpdateFeedUrl('file:///C:/updates'), null);
    assert.equal(updaterMod.normalizeSecureUpdateFeedUrl('javascript:alert(1)'), null);

    assert.equal(updaterMod.compareSemver('1.0.1', '1.0.0') > 0, true);
    assert.equal(updaterMod.compareSemver('v1.2.0', '1.1.9') > 0, true);
    assert.equal(updaterMod.compareSemver('1.0.0', 'v1.0.0'), 0);
    assert.equal(updaterMod.compareSemver('0.9.9', '1.0.0') < 0, true);

    const sanitized = updaterMod.sanitizeReleaseNotes(
      '<p>Melhorias de captura</p><ul><li>1080p 60 FPS mais estável</li></ul><script>alert(1)</script><img src=x onerror=alert(2)>',
    );
    assert.ok(sanitized);
    assert.equal(sanitized.includes('<script>'), false);
    assert.equal(sanitized.includes('<img'), false);
    assert.equal(sanitized.includes('Melhorias de captura'), true);
    assert.equal(sanitized.includes('1080p 60 FPS mais estável'), true);
  });

  it('executa ciclo completo no Windows: verificar, adiar, baixar com progresso sem repetição e instalar encerrando overlays', async () => {
    const mockUpdater = new MockAutoUpdater();
    const events: Array<string> = [];
    let beforeQuitCalled = false;

    const controller = updaterMod.createDesktopUpdaterController({
      isPackaged: true,
      platform: 'win32',
      currentVersion: '1.0.0',
      resourcesPath: 'C:\\Program Files\\BLACK STREAM\\resources',
      existsSync: (p: string) => String(p).endsWith('app-update.yml'),
      autoUpdater: mockUpdater,
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      onStateChange: (s: Record<string, unknown>) => {
        events.push(String(s.status));
      },
      onBeforeInstallQuit: () => {
        beforeQuitCalled = true;
      },
    });

    const initial = controller.init();
    assert.equal(initial.supported, true);
    assert.equal(initial.status, 'idle');
    assert.equal(mockUpdater.autoDownload, false);
    assert.equal(mockUpdater.allowDowngrade, false);
    assert.equal(mockUpdater.allowPrerelease, false);
    assert.equal(mockUpdater.autoInstallOnAppQuit, true);

    // 1. Check finds v1.1.0
    mockUpdater.nextCheckHandler = async () => {
      mockUpdater.emit('update-available', {
        version: '1.1.0',
        releaseDate: '2026-12-06T12:00:00.000Z',
        releaseNotes: '<p>Correção de captura DirectX e melhoria de estabilidade.</p>',
      });
    };
    const checkRes = await controller.checkForUpdates({ manual: true });
    assert.equal(checkRes.ok, true);
    assert.equal(checkRes.state.status, 'available');
    assert.equal(checkRes.state.currentVersion, '1.0.0');
    assert.equal(checkRes.state.availableVersion, '1.1.0');
    assert.equal(checkRes.state.deferred, false);
    assert.equal(
      checkRes.state.releaseNotes,
      'Correção de captura DirectX e melhoria de estabilidade.',
    );

    // 2. User chooses "Atualizar depois" (defer without losing state)
    const deferRes = controller.deferUpdate();
    assert.equal(deferRes.ok, true);
    assert.equal(deferRes.state.deferred, true);
    assert.equal(deferRes.state.availableVersion, '1.1.0');

    // 3. User triggers download -> live progress -> downloaded
    mockUpdater.nextDownloadHandler = async () => {
      mockUpdater.emit('download-progress', {
        percent: 42.6,
        bytesPerSecond: 5_242_880,
        transferred: 25_000_000,
        total: 60_000_000,
      });
      mockUpdater.emit('update-downloaded', {
        version: '1.1.0',
      });
    };
    const dlRes = await controller.downloadUpdate();
    assert.equal(dlRes.ok, true);
    assert.equal(dlRes.state.status, 'downloaded');
    assert.equal(mockUpdater.downloadCalls, 1);

    // 4. Calling downloadUpdate again MUST NOT re-download the same already-downloaded version
    const dlAgain = await controller.downloadUpdate();
    assert.equal(dlAgain.ok, true);
    assert.equal(dlAgain.state.status, 'downloaded');
    assert.equal(mockUpdater.downloadCalls, 1);

    // 5. Install and restart triggers clean overlay teardown before quitAndInstall(false, true)
    const installRes = controller.installAndRestart();
    assert.equal(installRes.ok, true);
    assert.equal(beforeQuitCalled, true);
    assert.deepEqual(mockUpdater.quitAndInstallCalls, [[false, true]]);
    assert.ok(events.includes('downloading'));
    assert.ok(events.includes('downloaded'));
    assert.ok(events.includes('installing'));
  });

  it('evita downloads repetidos quando já está atualizado e trata erros de rede, integridade SHA-512 e assinatura digital', async () => {
    const mockUpdater = new MockAutoUpdater();
    const controller = updaterMod.createDesktopUpdaterController({
      isPackaged: true,
      platform: 'win32',
      currentVersion: '1.2.0',
      updateFeedUrl: 'https://updates.blackstream.app/win',
      autoUpdater: mockUpdater,
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    });

    controller.init();
    assert.deepEqual(mockUpdater.feedConfig, {
      provider: 'generic',
      url: 'https://updates.blackstream.app/win',
    });

    // Server reports same version -> treated as not-available, refuses download
    mockUpdater.nextCheckHandler = async () => {
      mockUpdater.emit('update-available', { version: '1.2.0' });
    };
    const sameRes = await controller.checkForUpdates({ manual: true });
    assert.equal(sameRes.state.status, 'not-available');
    const blockedDl = await controller.downloadUpdate();
    assert.equal(blockedDl.ok, false);
    assert.equal(mockUpdater.downloadCalls, 0);

    // Silent automatic startup offline error does NOT disrupt UI with error state
    mockUpdater.nextCheckHandler = async () => {
      throw new Error('net::ERR_INTERNET_DISCONNECTED');
    };
    const silentErr = await controller.checkForUpdates({ manual: false });
    assert.equal(silentErr.ok, false);
    assert.equal(silentErr.state.status, 'idle');
    assert.equal(silentErr.state.error, null);

    // Manual offline check shows clear Portuguese error
    const manualErr = await controller.checkForUpdates({ manual: true });
    assert.equal(manualErr.ok, false);
    assert.equal(manualErr.state.status, 'error');
    assert.match(String(manualErr.state.error), /conexão com a internet/i);

    // Integrity & Authenticode signature messages are clear and never bypassed
    assert.match(
      updaterMod.formatUpdaterError(new Error('sha512 checksum mismatch')),
      /SHA-512/i,
    );
    assert.match(
      updaterMod.formatUpdaterError(new Error('New version is not signed by the application owner publisher')),
      /assinatura digital/i,
    );
  });

  it('mantém modo dev seguro (unsupported) e garante electron-builder.yml + CI/CD com todas as dependências de electron-updater e zero segredos', () => {
    const devController = updaterMod.createDesktopUpdaterController({
      isPackaged: false,
      platform: 'win32',
      currentVersion: '1.0.0',
    });
    const devState = devController.init();
    assert.equal(devState.supported, false);
    assert.equal(devState.status, 'unsupported');

    // Verify electron-builder.yml includes EVERY transitive runtime dependency of electron-updater
    const builderYml = fs.readFileSync(
      path.join(REPO_ROOT, 'electron-builder.yml'),
      'utf8',
    );
    assert.match(builderYml, /provider:\s*github/);
    assert.match(builderYml, /verifyUpdateCodeSignature:\s*true/);
    assert.match(builderYml, /deleteAppDataOnUninstall:\s*false/);
    assert.match(builderYml, /"!node_modules\/\*\*\/\*"/);
    assert.equal(builderYml.includes('node_modules/express'), false);
    assert.equal(builderYml.includes('node_modules/livekit-server-sdk'), false);

    const seen = new Set<string>();
    const walk = (pkgName: string) => {
      if (seen.has(pkgName)) return;
      const pkgPath = path.join(REPO_ROOT, 'node_modules', pkgName, 'package.json');
      if (!fs.existsSync(pkgPath)) return;
      seen.add(pkgName);
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        dependencies?: Record<string, string>;
      };
      for (const dep of Object.keys(pkg.dependencies || {})) {
        walk(dep);
      }
    };
    walk('electron-updater');
    assert.ok(seen.size >= 1, 'electron-updater deve estar instalado');
    for (const dep of seen) {
      assert.equal(
        builderYml.includes(`"node_modules/${dep}/**/*"`),
        true,
        `electron-builder.yml deve incluir dependência de runtime do updater: ${dep}`,
      );
    }

    // Verify electron/updater.cjs never disables TLS or signature verification and never references secrets
    const updaterSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'electron', 'updater.cjs'),
      'utf8',
    );
    for (const forbidden of [
      'NODE_TLS_REJECT_UNAUTHORIZED',
      'rejectUnauthorized: false',
      'SUPABASE_SERVICE_ROLE_KEY',
      'LIVEKIT_API_SECRET',
      'CSC_KEY_PASSWORD',
    ]) {
      assert.equal(
        updaterSrc.includes(forbidden),
        false,
        `electron/updater.cjs não deve conter ${forbidden}`,
      );
    }

    // Verify GitHub Actions CI/CD release workflow exists and enforces version parity & secret safety
    const workflowPath = path.join(REPO_ROOT, '.github', 'workflows', 'release-windows.yml');
    assert.equal(fs.existsSync(workflowPath), true, 'Workflow CI/CD release-windows.yml deve existir');
    const workflow = fs.readFileSync(workflowPath, 'utf8');
    assert.match(workflow, /windows-latest/);
    assert.match(workflow, /dist:win:publish/);
    assert.match(workflow, /latest\.yml/);
    assert.match(workflow, /\.blockmap/);
    assert.match(workflow, /CSC_LINK/);
    assert.equal(workflow.includes('SUPABASE_SERVICE_ROLE_KEY'), false);
    assert.equal(workflow.includes('LIVEKIT_API_SECRET'), false);
  });
});
