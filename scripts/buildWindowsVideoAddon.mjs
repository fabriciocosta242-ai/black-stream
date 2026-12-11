#!/usr/bin/env node
/**
 * Reproducible build helper for BLACK STREAM Windows DXGI/D3D11/Media Foundation
 * hardware video acceleration probe N-API addon (optional native enhancement).
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const addonDir = path.join(rootDir, 'native', 'windows-video-accel');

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
  `[BLACK STREAM] Instalando dependências locais do módulo nativo de vídeo em ${addonDir}...`,
);
execSync('npm install --no-audit --no-fund', {
  cwd: addonDir,
  stdio: 'inherit',
});

console.log(
  `[BLACK STREAM] Compilando blackstream_video_accel.node para Electron ${electronVersion} (x64)...`,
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
