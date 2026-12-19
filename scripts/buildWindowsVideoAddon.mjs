#!/usr/bin/env node
/**
 * Reproducible build helper for BLACK STREAM Windows DXGI/D3D11/Media Foundation
 * hardware video acceleration probe N-API addon (optional native enhancement).
 *
 * Uses `node-gyp configure` + conditional MSVC `.vcxproj` sanitization + `node-gyp build`
 * so Clang-only flags injected by Electron's `common.gypi` (such as `-flto=thin` and
 * `-fprofile-use=...`) or conflicting `/std:c++20` switches never collide with MSVC's
 * C++17 build on Visual Studio 2022/2026 + MSBuild, while remaining untouched if the
 * active PlatformToolset is ClangCL/LLVM.
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const addonDir = path.join(rootDir, 'native', 'windows-video-accel');

/**
 * Splits an MSBuild AdditionalOptions string into tokens while preserving quoted paths
 * (e.g. `-fprofile-use="C:\Program Files\...\electron.profdata"`).
 */
export function tokenizeMsBuildOptions(raw) {
  const tokens = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (!inQuotes && /\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function isClangOnlyCompilerFlag(token) {
  const clean = token.replace(/^"+|"+$/g, '');
  return (
    /^-flto(?:=.*)?$/i.test(clean) ||
    /^-fprofile-(?:use|instr-use|sample-use|generate)(?:=.*)?$/i.test(clean) ||
    /^-fno-(?:exceptions|rtti)$/i.test(clean) ||
    /^-std=(?:c|gnu)\+\+\d+$/i.test(clean) ||
    /^\/clang:/i.test(clean)
  );
}

function isConflictingMsvcCppStdFlag(token) {
  const clean = token.replace(/^"+|"+$/g, '');
  return /^[/-]std:c\+\+(?:14|17|20|23|latest)$/i.test(clean);
}

function isDuplicateMsvcEhscFlag(token) {
  const clean = token.replace(/^"+|"+$/g, '');
  return /^[/-]EHsc$/i.test(clean);
}

/**
 * Conditionally sanitizes an MSBuild `.vcxproj` file when compiling with MSVC.
 * - If `<PlatformToolset>` uses ClangCL/LLVM, leaves Clang-compatible flags untouched.
 * - If `<PlatformToolset>` is MSVC (e.g. v143, v145, Visual Studio 2022/2026 default):
 *   1. Removes Clang-only options (`-flto=thin`, `-flto`, `-fprofile-use=...`, etc.)
 *      from `<ClCompile>` and `<Link>` `<AdditionalOptions>`.
 *   2. Preserves `<LanguageStandard>stdcpp17</LanguageStandard>` and removes conflicting
 *      `/std:c++20`, `/std:c++latest`, `/std:c++17` (and duplicate `/EHsc` when
 *      `<ExceptionHandling>Sync</ExceptionHandling>` is present) from `<AdditionalOptions>`.
 */
export function sanitizeMsvcVcxprojContent(xml) {
  const toolsetMatches = [...xml.matchAll(/<PlatformToolset>([^<]+)<\/PlatformToolset>/gi)];
  const isClangToolset =
    toolsetMatches.length > 0 &&
    toolsetMatches.every((m) => /clang|llvm/i.test(m[1]));

  if (isClangToolset) {
    return {
      content: xml,
      compiler: 'clang-cl',
      changed: false,
      removedFlags: [],
    };
  }

  const removedFlags = [];
  let updated = xml;

  // Sanitize <ClCompile> blocks
  updated = updated.replace(/<ClCompile\b[^>]*>[\s\S]*?<\/ClCompile>/gi, (block) => {
    let nextBlock = block;
    const hasSyncExceptionHandling = /<ExceptionHandling>\s*Sync\s*<\/ExceptionHandling>/i.test(
      nextBlock,
    );

    // Ensure LanguageStandard is stdcpp17 without conflicting with stdcpp20/stdcpplatest
    if (/<LanguageStandard>[^<]*<\/LanguageStandard>/i.test(nextBlock)) {
      nextBlock = nextBlock.replace(
        /<LanguageStandard>[^<]*<\/LanguageStandard>/gi,
        '<LanguageStandard>stdcpp17</LanguageStandard>',
      );
    } else if (/<AdditionalOptions>/i.test(nextBlock)) {
      nextBlock = nextBlock.replace(
        /(<AdditionalOptions>)/i,
        '<LanguageStandard>stdcpp17</LanguageStandard>\n      $1',
      );
    }

    const hasStdCpp17 = /<LanguageStandard>\s*stdcpp17\s*<\/LanguageStandard>/i.test(
      nextBlock,
    );

    nextBlock = nextBlock.replace(
      /<AdditionalOptions>([\s\S]*?)<\/AdditionalOptions>/gi,
      (_match, inner) => {
        const tokens = tokenizeMsBuildOptions(inner);
        const kept = [];
        for (const tok of tokens) {
          if (
            isClangOnlyCompilerFlag(tok) ||
            (hasStdCpp17 && isConflictingMsvcCppStdFlag(tok)) ||
            (hasSyncExceptionHandling && isDuplicateMsvcEhscFlag(tok))
          ) {
            removedFlags.push(tok);
            continue;
          }
          kept.push(tok);
        }
        return `<AdditionalOptions>${kept.join(' ')}</AdditionalOptions>`;
      },
    );

    return nextBlock;
  });

  // Sanitize <Link> blocks from leaked Clang-only LTO/PGO options
  updated = updated.replace(/<Link\b[^>]*>[\s\S]*?<\/Link>/gi, (block) =>
    block.replace(
      /<AdditionalOptions>([\s\S]*?)<\/AdditionalOptions>/gi,
      (_match, inner) => {
        const tokens = tokenizeMsBuildOptions(inner);
        const kept = [];
        for (const tok of tokens) {
          if (isClangOnlyCompilerFlag(tok)) {
            removedFlags.push(tok);
            continue;
          }
          kept.push(tok);
        }
        return `<AdditionalOptions>${kept.join(' ')}</AdditionalOptions>`;
      },
    ),
  );

  return {
    content: updated,
    compiler: 'msvc',
    changed: updated !== xml,
    removedFlags,
  };
}

export function sanitizeMsvcBuildDir(buildDir) {
  if (!fs.existsSync(buildDir)) {
    return { filesScanned: 0, filesUpdated: 0, removedFlags: [] };
  }
  const entries = fs.readdirSync(buildDir);
  let filesScanned = 0;
  let filesUpdated = 0;
  const allRemoved = [];

  for (const name of entries) {
    if (!name.toLowerCase().endsWith('.vcxproj')) continue;
    const filePath = path.join(buildDir, name);
    if (!fs.statSync(filePath).isFile()) continue;
    filesScanned += 1;
    const original = fs.readFileSync(filePath, 'utf8');
    const result = sanitizeMsvcVcxprojContent(original);
    if (result.changed) {
      fs.writeFileSync(filePath, result.content, 'utf8');
      filesUpdated += 1;
      allRemoved.push(...result.removedFlags);
    }
  }

  return { filesScanned, filesUpdated, removedFlags: allRemoved };
}

function main() {
  if (process.platform !== 'win32') {
    console.error(
      '[BLACK STREAM] O módulo nativo DXGI/D3D11/MediaFoundation deve ser compilado em Windows (win32) com Visual Studio Build Tools (C++17) e Windows 10/11 SDK.',
    );
    process.exit(1);
  }

  const rootPkg = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'),
  );
  const rawElectronVersion =
    rootPkg.devDependencies?.electron || rootPkg.dependencies?.electron || '';
  const electronVersion = String(rawElectronVersion).replace(/^[^0-9]*/, '');

  if (!electronVersion) {
    console.error(
      '[BLACK STREAM] Não foi possível determinar a versão do Electron em package.json.',
    );
    process.exit(1);
  }

  console.log(
    `[BLACK STREAM] Instalando dependências locais do módulo nativo de vídeo em ${addonDir} (sem compilação prematura)...`,
  );
  execSync('npm install --ignore-scripts --no-audit --no-fund', {
    cwd: addonDir,
    stdio: 'inherit',
  });

  const gypFlags = `--target=${electronVersion} --arch=x64 --dist-url=https://electronjs.org/headers --runtime=electron`;

  console.log(
    `[BLACK STREAM] Configurando projeto nativo blackstream_video_accel para Electron ${electronVersion} (x64)...`,
  );
  execSync(`npx node-gyp configure ${gypFlags}`, {
    cwd: addonDir,
    stdio: 'inherit',
  });

  const sanitizeReport = sanitizeMsvcBuildDir(path.join(addonDir, 'build'));
  if (sanitizeReport.filesUpdated > 0) {
    const uniqueRemoved = [...new Set(sanitizeReport.removedFlags)];
    console.log(
      `[BLACK STREAM] Ajuste condicional MSVC aplicado (${sanitizeReport.filesUpdated} .vcxproj · C++17 preservado${
        uniqueRemoved.length > 0
          ? ` · opções incompatíveis removidas: ${uniqueRemoved.join(', ')}`
          : ''
      }).`,
    );
  }

  console.log(
    `[BLACK STREAM] Compilando blackstream_video_accel.node para Electron ${electronVersion} (x64)...`,
  );
  execSync(`npx node-gyp build ${gypFlags}`, {
    cwd: addonDir,
    stdio: 'inherit',
  });

  const outputFile = path.join(
    addonDir,
    'build',
    'Release',
    'blackstream_video_accel.node',
  );
  if (!fs.existsSync(outputFile)) {
    console.error(
      `[BLACK STREAM] Compilação terminou sem gerar ${outputFile}.`,
    );
    process.exit(1);
  }

  console.log(
    `[BLACK STREAM] Módulo nativo DXGI/D3D11/MediaFoundation compilado com sucesso: ${outputFile}`,
  );
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === __filename;

if (isDirectExecution) {
  main();
}

