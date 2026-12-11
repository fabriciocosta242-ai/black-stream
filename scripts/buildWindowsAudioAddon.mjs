#!/usr/bin/env node
/**
 * Reproducible build helper for BLACK STREAM Windows WASAPI Process Loopback N-API addon.
 *
 * Compiles `native/windows-wasapi-loopback/src/addon.cpp` against the exact Electron
 * version installed in `package.json` using `node-gyp` + MSVC C++17 + Windows 10/11 SDK.
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const addonDir = path.join(rootDir, 'native', 'windows-wasapi-loopback');

if (process.platform !== 'win32') {
  console.error(
    '[BLACK STREAM] O módulo nativo WASAPI Process Loopback deve ser compilado em um ambiente Windows (win32) com Visual Studio Build Tools (C++17) e Windows 10/11 SDK (>= 10.0.19041.0).',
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
  `[BLACK STREAM] Instalando dependências locais do módulo nativo em ${addonDir}...`,
);
execSync('npm install --no-audit --no-fund', {
  cwd: addonDir,
  stdio: 'inherit',
});

console.log(
  `[BLACK STREAM] Compilando blackstream_wasapi_loopback.node para Electron ${electronVersion} (x64)...`,
);
execSync(
  `npx node-gyp rebuild --target=${electronVersion} --arch=x64 --dist-url=https://electronjs.org/headers --runtime=electron`,
  {
    cwd: addonDir,
    stdio: 'inherit',
  },
);

const outputFile = path.join(
  addonDir,
  'build',
  'Release',
  'blackstream_wasapi_loopback.node',
);
if (!fs.existsSync(outputFile)) {
  console.error(
    `[BLACK STREAM] Compilação terminou sem gerar ${outputFile}.`,
  );
  process.exit(1);
}

console.log(`[BLACK STREAM] Módulo nativo WASAPI compilado com sucesso: ${outputFile}`);
