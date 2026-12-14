#!/usr/bin/env node
/**
 * BLACK STREAM — BLACK ENGINE NATIVE (Etapa 3 de 7)
 * Reproducible Windows MSVC C++17 build helper for `black_engine_bench.exe`.
 *
 * Preserves all physically validated Windows Etapa 2 build fixes:
 *  - Correct cmd.exe quoting around `call "...\vcvars64.bat" && cl.exe ...`
 *  - `windowsVerbatimArguments: true` to avoid Node escaping inner quotes
 *  - Explicit object file path (`/Fo"...\bench_main.obj"`) without trailing backslash
 *
 * Uses ONLY Visual Studio Build Tools (MSVC C++17) + Windows 10/11 SDK.
 * Zero paid SDKs, zero NuGet dependencies, zero game hooks.
 */

import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const benchDir = path.join(rootDir, 'native', 'black-engine-bench');
const srcFile = path.join(benchDir, 'src', 'bench_main.cpp');
const outDir = path.join(benchDir, 'build', 'Release');
const outObj = path.join(outDir, 'bench_main.obj');
const outExe = path.join(outDir, 'black_engine_bench.exe');

export function buildClCommandLine(paths = { srcFile, outObj, outExe }) {
  const clFlags = [
    '/nologo',
    '/std:c++17',
    '/O2',
    '/EHsc',
    '/utf-8',
    '/W3',
    '/DUNICODE',
    '/D_UNICODE',
    '/D_WIN32_WINNT=0x0A00',
    `"${paths.srcFile}"`,
    `/Fo"${paths.outObj}"`,
    `/Fe"${paths.outExe}"`,
    'd3d11.lib',
    'dxgi.lib',
    'dwmapi.lib',
    'psapi.lib',
    'mfplat.lib',
    'mfuuid.lib',
    'mf.lib',
    'ole32.lib',
    'user32.lib',
    'runtimeobject.lib',
    'ws2_32.lib',
  ];
  return `cl.exe ${clFlags.join(' ')}`;
}

export function buildWindowsCmdInvocation(vcvarsPath, clCmd) {
  const inner = vcvarsPath
    ? `call "${vcvarsPath}" && ${clCmd}`
    : clCmd;
  // cmd.exe /d /s /c strips the outermost pair of quotes when windowsVerbatimArguments is true
  return {
    file: 'cmd.exe',
    args: ['/d', '/s', '/c', `"${inner}"`],
    windowsVerbatimArguments: true,
  };
}

function findVsDevCmd() {
  const candidates = [
    path.join(
      process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      'Microsoft Visual Studio',
      'Installer',
      'vswhere.exe',
    ),
  ];
  for (const vswhere of candidates) {
    if (!fs.existsSync(vswhere)) continue;
    try {
      const installPath = execSync(
        `"${vswhere}" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`,
        { encoding: 'utf8' },
      ).trim();
      if (installPath) {
        const vcvars = path.join(installPath, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
        if (fs.existsSync(vcvars)) return vcvars;
      }
    } catch {
      // fall through
    }
  }
  return null;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  if (process.platform !== 'win32') {
    console.error(
      '[BLACK ENGINE BENCH] A compilação do benchmark nativo (WGC/DXGI/D3D11/MediaFoundation) deve ser executada no Windows (win32) com Visual Studio Build Tools (C++17) e Windows 10/11 SDK.',
    );
    process.exit(1);
  }

  fs.mkdirSync(outDir, { recursive: true });

  const clCmd = buildClCommandLine({ srcFile, outObj, outExe });
  const hasClInPath = spawnSync('where', ['cl.exe'], { encoding: 'utf8' }).status === 0;
  let vcvars = null;

  if (!hasClInPath) {
    vcvars = findVsDevCmd();
    if (!vcvars) {
      console.error(
        '[BLACK ENGINE BENCH] Visual Studio Build Tools (cl.exe / vcvars64.bat) não encontrado. Instale o workload "Desenvolvimento para desktop com C++" + Windows 10/11 SDK.',
      );
      process.exit(1);
    }
  }

  const invocation = buildWindowsCmdInvocation(vcvars, clCmd);
  console.log('[BLACK ENGINE BENCH] Compilando black_engine_bench.exe (C++17 / x64)...');
  const result = spawnSync(invocation.file, invocation.args, {
    cwd: benchDir,
    stdio: 'inherit',
    windowsVerbatimArguments: invocation.windowsVerbatimArguments,
  });

  if (result.status !== 0 || !fs.existsSync(outExe)) {
    console.error('[BLACK ENGINE BENCH] Falha na compilação do benchmark nativo.');
    process.exit(result.status || 1);
  }

  console.log(`[BLACK ENGINE BENCH] Binário compilado com sucesso: ${outExe}`);
}
