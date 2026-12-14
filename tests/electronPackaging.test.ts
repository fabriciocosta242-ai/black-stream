import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const runtimeConfig = require('../electron/runtimeConfig.cjs') as {
  APP_NAME: string;
  APP_USER_MODEL_ID: string;
  DEFAULT_DEV_URL: string;
  LOCAL_APP_SCHEME: string;
  LOCAL_APP_ORIGIN: string;
  LOCAL_APP_URL: string;
  buildWindowUrl: (baseUrl: string, queryKey?: string, queryValue?: string) => string;
  getMimeType: (filePath: string) => string;
  isAllowedNavigationUrl: (rawUrl: string, appOrigin: string) => boolean;
  isSafeExternalUrl: (rawUrl: string) => boolean;
  parseOptionalApiBaseUrl: (rawUrl: string) => string | null;
  resolveDesktopRuntimeConfig: (options?: {
    isPackaged?: boolean;
    env?: Record<string, string | undefined>;
    baseDir?: string;
  }) => {
    mode: 'dev-server' | 'local-dist' | 'remote-url';
    appUrl: string;
    origin: string;
    distDir: string;
    useLocalProtocol: boolean;
    apiBaseUrl: string | null;
  };
  resolveLocalDistFile: (
    distDir: string,
    rawPathname: string,
    io?: {
      existsSync?: (p: string) => boolean;
      statSync?: (p: string) => { isFile: () => boolean };
    },
  ) => {
    kind: 'file' | 'api' | 'missing-dist' | 'not-found' | 'invalid';
    filePath?: string;
    contentType?: string;
    cacheControl?: string;
    pathname?: string;
    status?: number;
  };
  resolveWindowIconPath: (
    baseDir: string,
    platform?: string,
    existsSync?: (p: string) => boolean,
  ) => string | undefined;
  resolveMainWindowIconPath: (
    baseDir: string,
    platform?: string,
    existsSync?: (p: string) => boolean,
  ) => string | undefined;
  resolveTrayIconPath: (
    baseDir: string,
    platform?: string,
    existsSync?: (p: string) => boolean,
  ) => string | undefined;
};

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const ELECTRON_DIR = path.join(REPO_ROOT, 'electron');

describe('ETAPA 1 — Empacotamento Windows Electron do BLACK STREAM', () => {
  it('resolve modo de desenvolvimento (localhost:3000) vs modo empacotado local (dist/)', () => {
    const devCfg = runtimeConfig.resolveDesktopRuntimeConfig({
      isPackaged: false,
      env: {},
      baseDir: ELECTRON_DIR,
    });
    assert.equal(devCfg.mode, 'dev-server');
    assert.equal(devCfg.appUrl, 'http://localhost:3000');
    assert.equal(devCfg.useLocalProtocol, false);

    const packagedCfg = runtimeConfig.resolveDesktopRuntimeConfig({
      isPackaged: true,
      env: {},
      baseDir: ELECTRON_DIR,
    });
    assert.equal(packagedCfg.mode, 'local-dist');
    assert.equal(packagedCfg.appUrl, 'blackstream://app/');
    assert.equal(packagedCfg.origin, 'blackstream://app');
    assert.equal(packagedCfg.useLocalProtocol, true);
    assert.equal(packagedCfg.distDir, path.join(REPO_ROOT, 'dist'));

    const localPreviewCfg = runtimeConfig.resolveDesktopRuntimeConfig({
      isPackaged: false,
      env: { BLACK_STREAM_USE_LOCAL_DIST: '1' },
      baseDir: ELECTRON_DIR,
    });
    assert.equal(localPreviewCfg.mode, 'local-dist');
    assert.equal(localPreviewCfg.useLocalProtocol, true);

    const explicitRemote = runtimeConfig.resolveDesktopRuntimeConfig({
      isPackaged: true,
      env: { BLACK_STREAM_DESKTOP_URL: 'https://stream.example.com' },
      baseDir: ELECTRON_DIR,
    });
    assert.equal(explicitRemote.mode, 'remote-url');
    assert.equal(explicitRemote.appUrl, 'https://stream.example.com/');
    assert.equal(explicitRemote.useLocalProtocol, false);

    // Non-http(s) URLs must be rejected and fall back safely to local-dist when packaged
    const badUrl = runtimeConfig.resolveDesktopRuntimeConfig({
      isPackaged: true,
      env: { BLACK_STREAM_DESKTOP_URL: 'file:///C:/Windows/win.ini' },
      baseDir: ELECTRON_DIR,
    });
    assert.equal(badUrl.mode, 'local-dist');
  });

  it('constrói URLs de overlay e Mini Black corretamente em dev e produção local', () => {
    assert.equal(
      runtimeConfig.buildWindowUrl('blackstream://app/', 'electronOverlay', '1'),
      'blackstream://app/?electronOverlay=1',
    );
    assert.equal(
      runtimeConfig.buildWindowUrl('blackstream://app/', 'electronMiniBlack', '1'),
      'blackstream://app/?electronMiniBlack=1',
    );
    assert.equal(
      runtimeConfig.buildWindowUrl('http://localhost:3000', 'electronOverlay', '1'),
      'http://localhost:3000/?electronOverlay=1',
    );
  });

  it('resolve arquivos locais em dist/ com proteção contra path traversal e fallback SPA', () => {
    const fakeDist = path.join(REPO_ROOT, 'dist');
    const existingFiles = new Set([
      path.join(fakeDist, 'index.html'),
      path.join(fakeDist, 'assets', 'app-abc123.js'),
      path.join(fakeDist, 'assets', 'black-stream-mascot.png'),
    ]);
    const io = {
      existsSync: (p: string) => existingFiles.has(path.resolve(p)),
      statSync: () => ({ isFile: () => true }),
    };

    const rootRes = runtimeConfig.resolveLocalDistFile(fakeDist, '/', io);
    assert.equal(rootRes.kind, 'file');
    assert.equal(rootRes.filePath, path.join(fakeDist, 'index.html'));
    assert.equal(rootRes.cacheControl, 'no-store');

    const assetRes = runtimeConfig.resolveLocalDistFile(
      fakeDist,
      '/assets/app-abc123.js',
      io,
    );
    assert.equal(assetRes.kind, 'file');
    assert.equal(assetRes.contentType, 'text/javascript; charset=utf-8');
    assert.match(String(assetRes.cacheControl), /immutable/);

    const spaRes = runtimeConfig.resolveLocalDistFile(fakeDist, '/live/sala-privada', io);
    assert.equal(spaRes.kind, 'file');
    assert.equal(spaRes.filePath, path.join(fakeDist, 'index.html'));

    const missingAsset = runtimeConfig.resolveLocalDistFile(
      fakeDist,
      '/assets/nao-existe.png',
      io,
    );
    assert.equal(missingAsset.kind, 'not-found');
    assert.equal(missingAsset.status, 404);

    const apiRes = runtimeConfig.resolveLocalDistFile(fakeDist, '/api/auth/me', io);
    assert.equal(apiRes.kind, 'api');
    assert.equal(apiRes.pathname, '/api/auth/me');

    // Path traversal attempts must be strictly blocked
    for (const attack of [
      '/../.env',
      '/%2e%2e/server.ts',
      '/assets/../../package.json',
      '/index.html%00.png',
      '/%E0%A4%A',
    ]) {
      const blocked = runtimeConfig.resolveLocalDistFile(fakeDist, attack, io);
      assert.equal(blocked.kind, 'invalid', `Expected ${attack} to be blocked`);
    }
  });

  it('valida URLs externas e navegação permitida com segurança', () => {
    assert.equal(runtimeConfig.isSafeExternalUrl('https://blackstream.app'), true);
    assert.equal(runtimeConfig.isSafeExternalUrl('file:///etc/passwd'), false);
    assert.equal(runtimeConfig.isSafeExternalUrl('javascript:alert(1)'), false);

    assert.equal(
      runtimeConfig.isAllowedNavigationUrl('blackstream://app/?invite=123', 'blackstream://app'),
      true,
    );
    assert.equal(
      runtimeConfig.isAllowedNavigationUrl('https://accounts.google.com/o/oauth2/v2/auth', 'blackstream://app'),
      true,
    );
    assert.equal(
      runtimeConfig.isAllowedNavigationUrl('https://evil.example.com/phish', 'blackstream://app'),
      false,
    );
  });

  it('possui ícones oficiais PNG (512x512) e Windows ICO válidos com múltiplas resoluções', () => {
    const pngPath = path.join(ELECTRON_DIR, 'assets', 'icon.png');
    const icoPath = path.join(ELECTRON_DIR, 'assets', 'icon.ico');
    assert.equal(fs.existsSync(pngPath), true, 'electron/assets/icon.png deve existir');
    assert.equal(fs.existsSync(icoPath), true, 'electron/assets/icon.ico deve existir');

    const pngBuf = fs.readFileSync(pngPath);
    assert.deepEqual(
      [...pngBuf.subarray(0, 8)],
      [137, 80, 78, 71, 13, 10, 26, 10],
      'icon.png deve ter assinatura PNG válida',
    );
    assert.equal(pngBuf.readUInt32BE(16), 512);
    assert.equal(pngBuf.readUInt32BE(20), 512);

    const icoBuf = fs.readFileSync(icoPath);
    assert.equal(icoBuf.readUInt16LE(0), 0, 'ICO reserved = 0');
    assert.equal(icoBuf.readUInt16LE(2), 1, 'ICO type = 1');
    const imageCount = icoBuf.readUInt16LE(4);
    assert.ok(imageCount >= 4, 'ICO deve conter múltiplas resoluções (incluindo 256x256)');

    // Check that a 256x256 entry (encoded as 0x00 width/height in ICO dir) is present
    let has256 = false;
    for (let i = 0; i < imageCount; i += 1) {
      const entryOffset = 6 + i * 16;
      if (icoBuf[entryOffset] === 0 && icoBuf[entryOffset + 1] === 0) {
        has256 = true;
      }
    }
    assert.equal(has256, true, 'icon.ico deve incluir camada 256x256 para instalador NSIS');

    assert.equal(
      runtimeConfig.resolveWindowIconPath(ELECTRON_DIR, 'win32'),
      icoPath,
    );
    assert.equal(
      runtimeConfig.resolveWindowIconPath(ELECTRON_DIR, 'linux'),
      pngPath,
    );
  });

  it('configura package.json e electron-builder.yml com requisitos do instalador Windows e sem exposição de segredos', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'),
    ) as {
      main?: string;
      version?: string;
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    assert.equal(pkg.main, 'electron/main.cjs');
    assert.notEqual(pkg.version, '0.0.0');
    assert.equal(pkg.scripts?.dev, 'tsx server.ts');
    assert.equal(pkg.scripts?.start, 'node server.ts');
    assert.equal(pkg.scripts?.build, 'vite build');
    assert.ok(pkg.scripts?.['desktop:dev']);
    assert.ok(pkg.scripts?.['desktop:preview']);
    assert.ok(pkg.scripts?.['dist:win']);
    assert.ok(pkg.scripts?.['dist:win:dir']);
    assert.ok(pkg.devDependencies?.electron);
    assert.ok(pkg.devDependencies?.['electron-builder']);

    const builderYml = fs.readFileSync(
      path.join(REPO_ROOT, 'electron-builder.yml'),
      'utf8',
    );
    assert.match(builderYml, /productName:\s*BLACK STREAM/);
    assert.match(builderYml, /target:\s*nsis/);
    assert.match(builderYml, /oneClick:\s*false/);
    assert.match(builderYml, /allowToChangeInstallationDirectory:\s*true/);
    assert.match(builderYml, /createDesktopShortcut:\s*true/);
    assert.match(builderYml, /createStartMenuShortcut:\s*true/);
    assert.match(builderYml, /uninstallDisplayName:\s*BLACK STREAM/);
    assert.match(builderYml, /!\*\*\/\.env\*/);
    assert.match(builderYml, /!server\.ts/);
    assert.match(builderYml, /!node_modules\/\*\*\/\*/);

    // Ensure no server-only secret env names or credentials exist inside electron/*.cjs
    const forbiddenTokens = [
      'SUPABASE_SERVICE_ROLE_KEY',
      'LIVEKIT_API_SECRET',
      'LIVEKIT_API_KEY',
      'CLOUDFLARE_TURN_API_TOKEN',
      'GOOGLE_CLIENT_SECRET',
      'PIX_WEBHOOK_SECRET',
    ];
    for (const fileName of ['main.cjs', 'preload.cjs', 'runtimeConfig.cjs', 'windowMatcher.cjs']) {
      const content = fs.readFileSync(path.join(ELECTRON_DIR, fileName), 'utf8');
      for (const token of forbiddenTokens) {
        assert.equal(
          content.includes(token),
          false,
          `Arquivo empacotado electron/${fileName} não deve referenciar segredo ${token}`,
        );
      }
    }
  });

  it('mantém identidade visual oficial (Opção 1 e Opção 5) em PNG e ICO multirresolução no Desktop e na Web', () => {
    const readIcoSizes = (icoPath: string): number[] => {
      const buf = fs.readFileSync(icoPath);
      assert.equal(buf.readUInt16LE(0), 0, `${icoPath}: ICO reserved = 0`);
      assert.equal(buf.readUInt16LE(2), 1, `${icoPath}: ICO type = 1`);
      const count = buf.readUInt16LE(4);
      const sizes: number[] = [];
      for (let i = 0; i < count; i += 1) {
        const offset = 6 + i * 16;
        const w = buf[offset] === 0 ? 256 : buf[offset];
        const h = buf[offset + 1] === 0 ? 256 : buf[offset + 1];
        assert.equal(w, h, `${icoPath}: camada #${i} deve ser quadrada (${w}x${h})`);
        sizes.push(w);
      }
      return sizes.sort((a, b) => a - b);
    };

    const assertPngDimensions = (pngPath: string, expectedWidth?: number, expectedHeight?: number) => {
      assert.equal(fs.existsSync(pngPath), true, `${pngPath} deve existir`);
      const buf = fs.readFileSync(pngPath);
      assert.deepEqual(
        [...buf.subarray(0, 8)],
        [137, 80, 78, 71, 13, 10, 26, 10],
        `${pngPath} deve ser um PNG válido`,
      );
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      if (expectedWidth !== undefined) assert.equal(width, expectedWidth, `${pngPath} width`);
      if (expectedHeight !== undefined) assert.equal(height, expectedHeight, `${pngPath} height`);
      return buf;
    };

    const opt1Png = assertPngDimensions(path.join(REPO_ROOT, 'public', 'assets', 'black-stream-icon-01.png'));
    const opt5Png = assertPngDimensions(path.join(REPO_ROOT, 'public', 'assets', 'black-stream-icon-05.png'));
    assert.equal(opt1Png.equals(opt5Png), false, 'Opção 1 e Opção 5 devem ser artes distintas');

    const expectedFullSizes = [16, 24, 32, 48, 64, 128, 256];
    const appIcoPath = path.join(ELECTRON_DIR, 'assets', 'icon.ico');
    const windowIcoPath = path.join(ELECTRON_DIR, 'assets', 'window-icon.ico');
    const trayIcoPath = path.join(ELECTRON_DIR, 'assets', 'tray-icon.ico');
    const webFaviconIcoPath = path.join(REPO_ROOT, 'public', 'favicon.ico');

    assert.deepEqual(readIcoSizes(appIcoPath), expectedFullSizes, 'icon.ico (Opção 5) deve conter 7 resoluções');
    assert.deepEqual(readIcoSizes(windowIcoPath), expectedFullSizes, 'window-icon.ico (Opção 1) deve conter 7 resoluções');
    assert.deepEqual(readIcoSizes(webFaviconIcoPath), expectedFullSizes, 'public/favicon.ico (Opção 5) deve conter 7 resoluções');
    assert.deepEqual(readIcoSizes(trayIcoPath), [16, 24, 32, 48], 'tray-icon.ico (Opção 5) deve conter camadas DPI da bandeja');

    // Opção 5 (.exe/instalador/atalhos) e Opção 1 (janela/barra de tarefas) devem ser distintos
    assert.equal(
      fs.readFileSync(appIcoPath).equals(fs.readFileSync(windowIcoPath)),
      false,
      'icon.ico (Opção 5) e window-icon.ico (Opção 1) devem ser diferentes',
    );
    // Favicon da aba (Opção 5) acompanha o ícone oficial Opção 5
    assert.equal(
      fs.readFileSync(appIcoPath).equals(fs.readFileSync(webFaviconIcoPath)),
      true,
      'public/favicon.ico deve usar a arte oficial Opção 5',
    );

    const appPng = assertPngDimensions(path.join(ELECTRON_DIR, 'assets', 'icon.png'), 512, 512);
    const windowPng = assertPngDimensions(path.join(ELECTRON_DIR, 'assets', 'window-icon.png'), 512, 512);
    assert.equal(appPng.equals(windowPng), false, 'icon.png e window-icon.png devem ser distintos');
    assertPngDimensions(path.join(ELECTRON_DIR, 'assets', 'tray-icon.png'), 32, 32);

    assertPngDimensions(path.join(REPO_ROOT, 'public', 'favicon-16x16.png'), 16, 16);
    assertPngDimensions(path.join(REPO_ROOT, 'public', 'favicon-32x32.png'), 32, 32);
    assertPngDimensions(path.join(REPO_ROOT, 'public', 'apple-touch-icon.png'), 180, 180);

    // Resolvers dedicados no Electron
    assert.equal(
      runtimeConfig.resolveMainWindowIconPath(ELECTRON_DIR, 'win32'),
      windowIcoPath,
    );
    assert.equal(
      runtimeConfig.resolveMainWindowIconPath(ELECTRON_DIR, 'linux'),
      path.join(ELECTRON_DIR, 'assets', 'window-icon.png'),
    );
    assert.equal(
      runtimeConfig.resolveTrayIconPath(ELECTRON_DIR, 'win32'),
      trayIcoPath,
    );
    assert.equal(
      runtimeConfig.resolveTrayIconPath(ELECTRON_DIR, 'linux'),
      path.join(ELECTRON_DIR, 'assets', 'tray-icon.png'),
    );
  });

  it('empacota ícones oficiais no electron-builder sem alterar appId e conecta logos estáticos na Web', () => {
    const builderYml = fs.readFileSync(path.join(REPO_ROOT, 'electron-builder.yml'), 'utf8');
    assert.match(builderYml, /appId:\s*com\.blackstream\.desktop/);
    assert.match(builderYml, /icon:\s*electron\/assets\/icon\.ico/);
    assert.match(builderYml, /installerIcon:\s*electron\/assets\/icon\.ico/);
    assert.match(builderYml, /uninstallerIcon:\s*electron\/assets\/icon\.ico/);
    assert.match(builderYml, /installerHeaderIcon:\s*electron\/assets\/icon\.ico/);
    assert.match(builderYml, /assets\/window-icon\.ico/);
    assert.match(builderYml, /assets\/window-icon\.png/);
    assert.match(builderYml, /assets\/tray-icon\.ico/);
    assert.match(builderYml, /assets\/tray-icon\.png/);

    const mainCjs = fs.readFileSync(path.join(ELECTRON_DIR, 'main.cjs'), 'utf8');
    assert.match(mainCjs, /resolveMainWindowIconPath/);
    assert.match(mainCjs, /resolveTrayIconPath/);

    const indexHtml = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
    assert.match(indexHtml, /href="\/favicon\.ico"/);
    assert.match(indexHtml, /href="\/favicon-32x32\.png"/);
    assert.match(indexHtml, /href="\/favicon-16x16\.png"/);
    assert.match(indexHtml, /href="\/apple-touch-icon\.png"/);
    assert.match(indexHtml, /og:image"\s+content="\/assets\/black-stream-icon-01\.png"/);

    for (const relPath of ['src/views/AccountView.tsx', 'src/App.tsx']) {
      const src = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
      assert.equal(
        src.includes('/assets/black-stream-icon-01.png'),
        true,
        `${relPath} deve manter a logo oficial Opção 1`,
      );
      assert.equal(
        /from\s+['"]electron['"]/.test(src),
        false,
        `${relPath} não deve importar módulo electron no código Web`,
      );
    }

    for (const relPath of ['src/components/Sidebar.tsx', 'src/views/HomeView.tsx']) {
      const src = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
      assert.equal(
        src.includes('/assets/black-stream-icon-01.png'),
        false,
        `${relPath} não deve renderizar o ícone Opção 1 ao lado do título BLACK STREAM`,
      );
      assert.equal(
        /from\s+['"]electron['"]/.test(src),
        false,
        `${relPath} não deve importar módulo electron no código Web`,
      );
    }
  });
});

