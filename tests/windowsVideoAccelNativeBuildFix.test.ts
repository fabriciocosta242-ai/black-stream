import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  sanitizeMsvcBuildDir,
  sanitizeMsvcVcxprojContent,
} from '../scripts/buildWindowsVideoAddon.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('1. native/windows-video-accel/src/addon.cpp replaces undeclared MFVideoFormat_VP9 with exact MFVideoFormat_VP90 FOURCC GUID and preserves all codecs & vendors', () => {
  const cpp = readRepoFile('native/windows-video-accel/src/addon.cpp');

  // Strip comments so explanatory doc comments mentioning MFVideoFormat_VP9 do not false-positive
  const codeWithoutComments = cpp
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  assert.equal(
    /\bMFVideoFormat_VP9\b/.test(codeWithoutComments),
    false,
    'addon.cpp must NOT reference undeclared MFVideoFormat_VP9 identifier',
  );

  // Exact official Media Foundation VP90 GUID (FOURCC 'VP90' = 0x30395056)
  assert.ok(cpp.includes('kBlackStreamMFVideoFormatVP90'));
  assert.match(
    cpp,
    /kBlackStreamMFVideoFormatVP90\s*=\s*\{\s*0x30395056,\s*0x0000,\s*0x0010,\s*\{0x80,\s*0x00,\s*0x00,\s*0xAA,\s*0x00,\s*0x38,\s*0x9B,\s*0x71\}/,
    'kBlackStreamMFVideoFormatVP90 must match official Media Foundation VP90 FOURCC GUID',
  );

  // VP9 probing preserved for BOTH encoders and decoders (never removed)
  assert.ok(
    cpp.includes(
      'encodersObj.Set("vp9", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_ENCODER, kBlackStreamMFVideoFormatVP90, true)));',
    ),
  );
  assert.ok(
    cpp.includes(
      'decodersObj.Set("vp9", MftProbeToJs(env, ProbeHardwareMfts(MFT_CATEGORY_VIDEO_DECODER, kBlackStreamMFVideoFormatVP90, false)));',
    ),
  );

  // H.264, HEVC, AV1, NVENC, AMD AMF, Intel Quick Sync preserved intact
  assert.ok(cpp.includes('MFVideoFormat_H264'));
  assert.ok(cpp.includes('MFVideoFormat_HEVC'));
  assert.ok(cpp.includes('kBlackStreamMFVideoFormatAV1'));
  assert.ok(cpp.includes('nvenc'));
  assert.ok(cpp.includes('amf'));
  assert.ok(cpp.includes('quicksync'));
});

test('2. native/windows-video-accel/binding.gyp preserves C++17 via MSBuild LanguageStandard and separates GCC/Clang cflags from MSVC', () => {
  const gypRaw = readRepoFile('native/windows-video-accel/binding.gyp');
  const gyp = JSON.parse(gypRaw) as {
    targets: Array<{
      target_name: string;
      cflags?: string[];
      'cflags!'?: string[];
      'cflags_cc!'?: string[];
      conditions: Array<[string, Record<string, unknown>, Record<string, unknown>]>;
    }>;
  };

  const target = gyp.targets[0];
  assert.equal(target.target_name, 'blackstream_video_accel');

  // GCC/Clang cflags must NOT be placed unconditionally at root for MSVC
  assert.equal(target['cflags!'], undefined);
  assert.equal(target['cflags_cc!'], undefined);

  const winCond = target.conditions.find((c) => c[0] === "OS=='win'");
  assert.ok(winCond);

  const winBranch = winCond[1] as {
    msvs_settings: {
      VCCLCompilerTool: {
        ExceptionHandling: number;
        LanguageStandard: string;
        'AdditionalOptions!': string[];
        AdditionalOptions: string[];
      };
    };
  };
  const nonWinBranch = winCond[2] as {
    'cflags!': string[];
    'cflags_cc!': string[];
    cflags_cc: string[];
  };

  const cl = winBranch.msvs_settings.VCCLCompilerTool;
  assert.equal(cl.ExceptionHandling, 1);
  assert.equal(cl.LanguageStandard, 'stdcpp17');
  assert.ok(cl['AdditionalOptions!'].includes('-flto=thin'));
  assert.ok(cl['AdditionalOptions!'].includes('-fprofile-use'));
  assert.ok(cl['AdditionalOptions!'].includes('/std:c++20'));
  assert.ok(cl['AdditionalOptions!'].includes('/EHsc'));
  assert.deepEqual(cl.AdditionalOptions, ['/utf-8']);

  // Non-Windows branch retains C++17 and GCC/Clang exception settings cleanly
  assert.ok(nonWinBranch['cflags!'].includes('-fno-exceptions'));
  assert.ok(nonWinBranch['cflags_cc!'].includes('-fno-exceptions'));
  assert.ok(nonWinBranch.cflags_cc.includes('-std=c++17'));
});

test('3. buildWindowsVideoAddon.mjs conditionally strips -flto=thin, -fprofile-use, and conflicting /std:c++20 under MSVC while preserving ClangCL', () => {
  const msvcVcxproj = `<?xml version="1.0" encoding="utf-8"?>
<Project DefaultTargets="Build">
  <PropertyGroup Label="Configuration">
    <PlatformToolset>v145</PlatformToolset>
  </PropertyGroup>
  <ItemDefinitionGroup>
    <ClCompile>
      <ExceptionHandling>Sync</ExceptionHandling>
      <LanguageStandard>stdcpp20</LanguageStandard>
      <AdditionalOptions>-flto=thin -fprofile-use="C:\\Users\\Dev\\AppData\\Local\\electron.profdata" /std:c++20 /std:c++17 /EHsc /utf-8 /bigobj %(AdditionalOptions)</AdditionalOptions>
    </ClCompile>
    <Link>
      <AdditionalOptions>-flto=thin /OPT:REF %(AdditionalOptions)</AdditionalOptions>
    </Link>
  </ItemDefinitionGroup>
</Project>`;

  const msvcRes = sanitizeMsvcVcxprojContent(msvcVcxproj);
  assert.equal(msvcRes.compiler, 'msvc');
  assert.equal(msvcRes.changed, true);
  assert.ok(msvcRes.content.includes('<LanguageStandard>stdcpp17</LanguageStandard>'));
  assert.equal(msvcRes.content.includes('-flto=thin'), false);
  assert.equal(msvcRes.content.includes('-fprofile-use'), false);
  assert.equal(msvcRes.content.includes('/std:c++20'), false);
  assert.equal(msvcRes.content.includes('/std:c++17'), false);
  assert.equal(msvcRes.content.includes('/EHsc'), false);
  // Valid MSVC options and MSBuild inheritance preserved
  assert.ok(msvcRes.content.includes('/utf-8'));
  assert.ok(msvcRes.content.includes('/bigobj'));
  assert.ok(msvcRes.content.includes('/OPT:REF'));
  assert.ok(msvcRes.content.includes('%(AdditionalOptions)'));

  // Under ClangCL toolset, Clang-compatible options are preserved conditionally
  const clangVcxproj = msvcVcxproj.replace('<PlatformToolset>v145</PlatformToolset>', '<PlatformToolset>ClangCL</PlatformToolset>');
  const clangRes = sanitizeMsvcVcxprojContent(clangVcxproj);
  assert.equal(clangRes.compiler, 'clang-cl');
  assert.equal(clangRes.changed, false);
  assert.ok(clangRes.content.includes('-flto=thin'));
  assert.ok(clangRes.content.includes('-fprofile-use='));

  // Directory helper updates .vcxproj files on disk cleanly
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-msvc-sanitize-'));
  try {
    const vcxprojPath = path.join(tmpDir, 'blackstream_video_accel.vcxproj');
    fs.writeFileSync(vcxprojPath, msvcVcxproj, 'utf8');
    const dirRes = sanitizeMsvcBuildDir(tmpDir);
    assert.equal(dirRes.filesScanned, 1);
    assert.equal(dirRes.filesUpdated, 1);
    assert.ok(dirRes.removedFlags.some((f) => f.includes('-flto=thin')));
    assert.ok(dirRes.removedFlags.some((f) => f.includes('-fprofile-use=')));
    const rewritten = fs.readFileSync(vcxprojPath, 'utf8');
    assert.equal(rewritten.includes('-flto=thin'), false);
    assert.ok(rewritten.includes('<LanguageStandard>stdcpp17</LanguageStandard>'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. Build script enforces strict order (npm install --ignore-scripts -> configure -> conditional MSVC sanitize -> build -> output check) and gypfile: false prevents premature rebuild', () => {
  const scriptSrc = readRepoFile('scripts/buildWindowsVideoAddon.mjs');
  const addonPkg = JSON.parse(
    readRepoFile('native/windows-video-accel/package.json'),
  ) as { gypfile?: boolean; dependencies?: Record<string, string> };

  // package.json must disable npm's implicit binding.gyp node-gyp rebuild while keeping node-addon-api
  assert.equal(addonPkg.gypfile, false);
  assert.ok(addonPkg.dependencies?.['node-addon-api']);

  // Build script must NOT run bare npm install without --ignore-scripts or opaque node-gyp rebuild
  assert.equal(scriptSrc.includes("execSync('npm install --no-audit --no-fund'"), false);
  assert.equal(scriptSrc.includes('node-gyp rebuild'), false);

  const mainStart = scriptSrc.indexOf('function main()');
  assert.ok(mainStart > 0);
  const mainBody = scriptSrc.slice(mainStart);

  const installIdx = mainBody.indexOf('npm install --ignore-scripts --no-audit --no-fund');
  const configureIdx = mainBody.indexOf('npx node-gyp configure');
  const sanitizeIdx = mainBody.indexOf('sanitizeMsvcBuildDir(');
  const buildIdx = mainBody.indexOf('npx node-gyp build');
  const verifyOutputIdx = mainBody.indexOf("'blackstream_video_accel.node'");

  assert.ok(installIdx > 0, 'Must run npm install --ignore-scripts --no-audit --no-fund');
  assert.ok(configureIdx > installIdx, 'node-gyp configure must run after npm install --ignore-scripts');
  assert.ok(sanitizeIdx > configureIdx, 'sanitizeMsvcBuildDir must run after node-gyp configure');
  assert.ok(buildIdx > sanitizeIdx, 'node-gyp build must run after sanitizeMsvcBuildDir');
  assert.ok(verifyOutputIdx > buildIdx, 'Output binary check must run after node-gyp build');

  // Version & WASAPI/Native Engine files remain untouched
  const pkg = JSON.parse(readRepoFile('package.json')) as { version: string };
  assert.equal(pkg.version, '1.0.7');
  assert.equal(fs.existsSync(path.join(ROOT, 'native/windows-wasapi-loopback/src/addon.cpp')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'native/black-engine-webrtc/src/webrtc_helper_main.cpp')), true);
});
