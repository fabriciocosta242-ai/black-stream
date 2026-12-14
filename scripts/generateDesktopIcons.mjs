/**
 * Builds all official BLACK STREAM Desktop & Web icon assets directly from the
 * canonical official brand PNG files (preserving original artwork, proportions,
 * sRGB colors, and alpha transparency — never redrawing or substituting).
 *
 * Sources:
 *   - public/assets/black-stream-icon-01.png (Opção 1: Window, Taskbar, Web Logo, Login, Loading)
 *   - public/assets/black-stream-icon-05.png (Opção 5: .exe, NSIS Installer, Shortcuts, Tray, Favicon)
 *
 * Outputs:
 *   - electron/assets/icon.ico        (Opção 5 — 16, 24, 32, 48, 64, 128, 256)
 *   - electron/assets/icon.png        (Opção 5 — 512x512 RGBA PNG)
 *   - electron/assets/window-icon.ico (Opção 1 — 16, 24, 32, 48, 64, 128, 256)
 *   - electron/assets/window-icon.png (Opção 1 — 512x512 RGBA PNG)
 *   - electron/assets/tray-icon.ico   (Opção 5 — 16, 24, 32, 48)
 *   - electron/assets/tray-icon.png   (Opção 5 — 32x32 RGBA PNG)
 *   - public/favicon.ico              (Opção 5 — 16, 24, 32, 48, 64, 128, 256)
 *   - public/favicon-16x16.png        (Opção 5 — 16x16 RGBA PNG)
 *   - public/favicon-32x32.png        (Opção 5 — 32x32 RGBA PNG)
 *   - public/apple-touch-icon.png     (Opção 5 — 180x180 RGBA PNG)
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const ELECTRON_ASSETS_DIR = path.join(REPO_ROOT, 'electron', 'assets');

const OPTION_1_SOURCE = path.join(PUBLIC_DIR, 'assets', 'black-stream-icon-01.png');
const OPTION_5_SOURCE = path.join(PUBLIC_DIR, 'assets', 'black-stream-icon-05.png');

const FULL_ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const TRAY_ICO_SIZES = [16, 24, 32, 48];

function resolveImageMagickBin() {
  for (const bin of ['magick', 'convert']) {
    try {
      execFileSync(bin, ['-version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // try next binary
    }
  }
  throw new Error(
    'ImageMagick (magick ou convert) não encontrado no PATH para redimensionar os PNGs oficiais.',
  );
}

function resizePngHighQuality(bin, inputPath, outputPath, size, isTray = false) {
  const args = [
    inputPath,
    '-alpha',
    'on',
    '-background',
    'none',
    '-filter',
    'Lanczos',
    '-resize',
    `${size}x${size}`,
    '-gravity',
    'center',
    '-extent',
    `${size}x${size}`,
  ];
  if (isTray && size <= 32) {
    // Gentle micro-sharpen preserves crisp mascot silhouette at 16-32px without altering colors/art
    args.push('-unsharp', '0x0.5+0.4+0');
  }
  args.push('-strip', `PNG32:${outputPath}`);
  execFileSync(bin, args, { stdio: 'inherit' });
}

function encodeIco(pngEntries) {
  const count = pngEntries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;

  for (const entry of pngEntries) {
    const dir = Buffer.alloc(16);
    dir[0] = entry.size >= 256 ? 0 : entry.size;
    dir[1] = entry.size >= 256 ? 0 : entry.size;
    dir[2] = 0; // color palette
    dir[3] = 0; // reserved
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bits per pixel
    dir.writeUInt32LE(entry.png.length, 8);
    dir.writeUInt32LE(offset, 12);
    offset += entry.png.length;
    dirEntries.push(dir);
  }

  return Buffer.concat([
    header,
    ...dirEntries,
    ...pngEntries.map((entry) => entry.png),
  ]);
}

function buildMultiResIco(bin, sourcePath, outPath, sizes, isTray = false) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-ico-'));
  try {
    const entries = sizes.map((size) => {
      const framePath = path.join(tmpDir, `frame-${size}.png`);
      resizePngHighQuality(bin, sourcePath, framePath, size, isTray);
      return { size, png: fs.readFileSync(framePath) };
    });
    const icoBuf = encodeIco(entries);
    fs.writeFileSync(outPath, icoBuf);
    return icoBuf.length;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

for (const requiredSource of [OPTION_1_SOURCE, OPTION_5_SOURCE]) {
  if (!fs.existsSync(requiredSource)) {
    throw new Error(`Imagem oficial obrigatória ausente: ${requiredSource}`);
  }
}

const imBin = resolveImageMagickBin();
fs.mkdirSync(ELECTRON_ASSETS_DIR, { recursive: true });
fs.mkdirSync(PUBLIC_DIR, { recursive: true });

// 1. Desktop Executable, NSIS Installer, Desktop & Start Menu Shortcuts (Opção 5)
const exeIcoPath = path.join(ELECTRON_ASSETS_DIR, 'icon.ico');
const exePngPath = path.join(ELECTRON_ASSETS_DIR, 'icon.png');
const exeIcoBytes = buildMultiResIco(imBin, OPTION_5_SOURCE, exeIcoPath, FULL_ICO_SIZES);
resizePngHighQuality(imBin, OPTION_5_SOURCE, exePngPath, 512);

// 2. Desktop Main BrowserWindow & Taskbar Icon (Opção 1)
const winIcoPath = path.join(ELECTRON_ASSETS_DIR, 'window-icon.ico');
const winPngPath = path.join(ELECTRON_ASSETS_DIR, 'window-icon.png');
const winIcoBytes = buildMultiResIco(imBin, OPTION_1_SOURCE, winIcoPath, FULL_ICO_SIZES);
resizePngHighQuality(imBin, OPTION_1_SOURCE, winPngPath, 512);

// 3. Desktop Windows System Tray Icon (Opção 5 adapted for small DPI sizes)
const trayIcoPath = path.join(ELECTRON_ASSETS_DIR, 'tray-icon.ico');
const trayPngPath = path.join(ELECTRON_ASSETS_DIR, 'tray-icon.png');
const trayIcoBytes = buildMultiResIco(imBin, OPTION_5_SOURCE, trayIcoPath, TRAY_ICO_SIZES, true);
resizePngHighQuality(imBin, OPTION_5_SOURCE, trayPngPath, 32, true);

// 4. Web Favicon & Touch Icons (Opção 5)
const webFaviconIcoPath = path.join(PUBLIC_DIR, 'favicon.ico');
const webFavicon16Path = path.join(PUBLIC_DIR, 'favicon-16x16.png');
const webFavicon32Path = path.join(PUBLIC_DIR, 'favicon-32x32.png');
const webTouchIconPath = path.join(PUBLIC_DIR, 'apple-touch-icon.png');
const webFaviconBytes = buildMultiResIco(imBin, OPTION_5_SOURCE, webFaviconIcoPath, FULL_ICO_SIZES);
resizePngHighQuality(imBin, OPTION_5_SOURCE, webFavicon16Path, 16, true);
resizePngHighQuality(imBin, OPTION_5_SOURCE, webFavicon32Path, 32, true);
resizePngHighQuality(imBin, OPTION_5_SOURCE, webTouchIconPath, 180);

console.log(
  [
    '[BLACK STREAM] Official brand icons built from Option 1 & Option 5:',
    `  - ${exeIcoPath} (${exeIcoBytes} bytes, sizes: ${FULL_ICO_SIZES.join(',')}) [Opção 5]`,
    `  - ${exePngPath} (512x512 RGBA) [Opção 5]`,
    `  - ${winIcoPath} (${winIcoBytes} bytes, sizes: ${FULL_ICO_SIZES.join(',')}) [Opção 1]`,
    `  - ${winPngPath} (512x512 RGBA) [Opção 1]`,
    `  - ${trayIcoPath} (${trayIcoBytes} bytes, sizes: ${TRAY_ICO_SIZES.join(',')}) [Opção 5]`,
    `  - ${trayPngPath} (32x32 RGBA) [Opção 5]`,
    `  - ${webFaviconIcoPath} (${webFaviconBytes} bytes, sizes: ${FULL_ICO_SIZES.join(',')}) [Opção 5]`,
    `  - ${webFavicon16Path} (16x16 RGBA), ${webFavicon32Path} (32x32 RGBA), ${webTouchIconPath} (180x180 RGBA) [Opção 5]`,
  ].join('\n'),
);
