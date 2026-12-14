#!/usr/bin/env node
/**
 * BLACK STREAM 1.0.6 — Official Release Check Runner (Windows + Linux, shell sempre desativado / ZERO DEP0190)
 *
 * Mirrors `package.json`'s official `release:check` script without requiring shell execution:
 *   1. Runs TypeScript type-check (`tsc --noEmit`) via Node direct invocation.
 *   2. Runs `node --check` on every official Electron, native wrapper, and release verification script
 *      (including the Etapa 5 `electron/libdatachannelBackend.cjs` and `native/black-engine-webrtc/index.cjs`).
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

const OFFICIAL_RELEASE_CHECK_FILES = Object.freeze([
  'electron/main.cjs',
  'electron/preload.cjs',
  'electron/runtimeConfig.cjs',
  'electron/desktopPublicConfig.cjs',
  'electron/desktopResourceManager.cjs',
  'electron/desktopBroadcastTeardown.cjs',
  'electron/updater.cjs',
  'electron/windowMatcher.cjs',
  'electron/globalShortcutGuard.cjs',
  'electron/desktopOAuthServer.cjs',
  'electron/desktopApiProxy.cjs',
  'electron/desktopDiagnostics.cjs',
  'electron/desktopWindowFocus.cjs',
  'electron/miniBlackWindowState.cjs',
  'electron/performanceTelemetry.cjs',
  'electron/windowsAudioMixer.cjs',
  'electron/windowsAudioWorker.cjs',
  'electron/windowsAudioService.cjs',
  'electron/libdatachannelBackend.cjs',
  'electron/nativeEngineDesktopController.cjs',
  'native/windows-wasapi-loopback/index.cjs',
  'native/windows-video-accel/index.cjs',
  'native/black-engine-bench/index.cjs',
  'native/black-engine-webrtc/index.cjs',
  'scripts/verifyDesktopBuildConfig.cjs',
  'scripts/verifyDesktopReleaseArtifacts.cjs',
]);

function runOfficialReleaseCheck(options = {}) {
  const repoRoot = options.repoRoot ? path.resolve(options.repoRoot) : REPO_ROOT;
  const skipTypecheck = Boolean(options.skipTypecheck);
  const silent = Boolean(options.silent);
  const results = [];

  if (!skipTypecheck) {
    const tscPath = path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
    if (!fs.existsSync(tscPath)) {
      return {
        ok: false,
        error: `TypeScript compiler não encontrado em ${tscPath}`,
        results,
      };
    }
    const tscRes = spawnSync(process.execPath, [tscPath, '--noEmit'], {
      cwd: repoRoot,
      stdio: silent ? 'pipe' : 'inherit',
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
    });
    results.push({
      step: 'tsc --noEmit',
      ok: tscRes.status === 0,
      status: tscRes.status,
      stderr: tscRes.stderr || '',
    });
    if (tscRes.status !== 0) {
      return {
        ok: false,
        error: `tsc --noEmit falhou com código ${tscRes.status}`,
        results,
      };
    }
  }

  for (const relPath of OFFICIAL_RELEASE_CHECK_FILES) {
    const absPath = path.join(repoRoot, relPath);
    if (!fs.existsSync(absPath)) {
      results.push({
        step: `node --check ${relPath}`,
        ok: false,
        status: 1,
        stderr: `Arquivo ausente: ${relPath}`,
      });
      return {
        ok: false,
        error: `Arquivo obrigatório do release:check ausente: ${relPath}`,
        results,
      };
    }
    const checkRes = spawnSync(process.execPath, ['--check', absPath], {
      cwd: repoRoot,
      stdio: silent ? 'pipe' : 'inherit',
      encoding: 'utf8',
      shell: false,
      windowsHide: true,
    });
    results.push({
      step: `node --check ${relPath}`,
      ok: checkRes.status === 0,
      status: checkRes.status,
      stderr: checkRes.stderr || '',
    });
    if (checkRes.status !== 0) {
      return {
        ok: false,
        error: `node --check falhou em ${relPath} (código ${checkRes.status})`,
        results,
      };
    }
  }

  return {
    ok: true,
    checkedFilesCount: OFFICIAL_RELEASE_CHECK_FILES.length,
    results,
  };
}

module.exports = {
  OFFICIAL_RELEASE_CHECK_FILES,
  runOfficialReleaseCheck,
};

if (require.main === module) {
  const skipTypecheck = process.argv.includes('--skip-tsc');
  const res = runOfficialReleaseCheck({ skipTypecheck });
  if (!res.ok) {
    console.error(`[release-check] FALHA: ${res.error}`);
    process.exit(1);
  }
  console.log(`[release-check] OK (${res.checkedFilesCount} arquivos verificados + tsc --noEmit, shell=false).`);
}
