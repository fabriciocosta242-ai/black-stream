#!/usr/bin/env node
/**
 * BLACK STREAM — Verificador de Artefatos de Release Windows (electron-updater)
 *
 * Valida localmente a pasta `release/` gerada pelo electron-builder para garantir que:
 *  1. `latest.yml` existe, contém `version`, `path`, `sha512`, `files` e corresponde à versão de package.json.
 *  2. O instalador `.exe` referenciado em `latest.yml` existe e seu hash SHA-512 base64 bate 100% com `latest.yml`.
 *  3. O arquivo `.blockmap` correspondente existe (necessário para atualização diferencial).
 *  4. `win-unpacked/resources/app-update.yml` (quando presente) aponta para o repositório oficial GitHub
 *     `fabriciocosta242-ai/black-stream`.
 *
 * Também suporta `--verify-github-tag vX.Y.Z` para validar remotamente os assets publicados
 * em uma Release do GitHub (`latest.yml`, `.exe` e `.blockmap`).
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const OFFICIAL_OWNER = 'fabriciocosta242-ai';
const OFFICIAL_REPO = 'black-stream';

function computeSha512Base64(filePath) {
  const hash = crypto.createHash('sha512');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('base64');
}

function parseLatestYmlBasic(content) {
  const text = String(content || '');
  const versionMatch = /^version:\s*['"]?([^'"\r\n]+)['"]?\s*$/m.exec(text);
  const pathMatch = /^path:\s*['"]?([^'"\r\n]+)['"]?\s*$/m.exec(text);
  const shaMatch = /^sha512:\s*['"]?([^'"\r\n]+)['"]?\s*$/m.exec(text);
  const urlMatch = /^\s*-\s*url:\s*['"]?([^'"\r\n]+)['"]?\s*$/m.exec(text);
  return {
    version: versionMatch ? versionMatch[1].trim() : null,
    installerPath: (pathMatch ? pathMatch[1] : urlMatch ? urlMatch[1] : '').trim() || null,
    sha512: shaMatch ? shaMatch[1].trim() : null,
  };
}

function validateReleaseOutputDir(releaseDir, expectedVersion, options = {}) {
  const errors = [];
  const warnings = [];
  const checkAppUpdateYml = options.checkAppUpdateYml !== false;

  if (!fs.existsSync(releaseDir)) {
    errors.push(`Diretório de saída não encontrado: ${releaseDir}`);
    return { ok: false, errors, warnings, parsedLatest: null };
  }

  const latestYmlPath = path.join(releaseDir, 'latest.yml');
  if (!fs.existsSync(latestYmlPath)) {
    errors.push(
      'Arquivo latest.yml ausente na pasta release/. Sem latest.yml, o electron-updater não consegue detectar atualizações.',
    );
    return { ok: false, errors, warnings, parsedLatest: null };
  }

  const latestRaw = fs.readFileSync(latestYmlPath, 'utf8');
  const parsed = parseLatestYmlBasic(latestRaw);

  if (!parsed.version) {
    errors.push('latest.yml não contém o campo version.');
  } else if (expectedVersion && parsed.version !== String(expectedVersion).replace(/^v/i, '')) {
    errors.push(
      `Versão em latest.yml (${parsed.version}) difere da versão esperada (${expectedVersion}).`,
    );
  }

  if (!parsed.installerPath) {
    errors.push('latest.yml não referencia nenhum instalador .exe (campo path/url ausente).');
  } else {
    const exePath = path.join(releaseDir, parsed.installerPath);
    if (!fs.existsSync(exePath)) {
      errors.push(`Instalador referenciado em latest.yml não encontrado: ${parsed.installerPath}`);
    } else if (parsed.sha512) {
      const actualSha = computeSha512Base64(exePath);
      if (actualSha !== parsed.sha512) {
        errors.push(
          `SHA-512 de ${parsed.installerPath} não confere com latest.yml (esperado ${parsed.sha512.slice(0, 16)}..., obtido ${actualSha.slice(0, 16)}...).`,
        );
      }
    } else {
      errors.push('latest.yml não contém hash sha512 para validação de integridade.');
    }

    const blockmapName = `${parsed.installerPath}.blockmap`;
    const blockmapPath = path.join(releaseDir, blockmapName);
    if (!fs.existsSync(blockmapPath)) {
      errors.push(
        `Arquivo .blockmap ausente: ${blockmapName}. Ele é obrigatório para atualizações diferenciais confiáveis do electron-updater.`,
      );
    }
  }

  if (checkAppUpdateYml) {
    const appUpdatePath = path.join(releaseDir, 'win-unpacked', 'resources', 'app-update.yml');
    if (fs.existsSync(appUpdatePath)) {
      const appUpdateRaw = fs.readFileSync(appUpdatePath, 'utf8');
      if (!/provider:\s*github/i.test(appUpdateRaw)) {
        errors.push('resources/app-update.yml não declara provider: github.');
      }
      if (!new RegExp(`owner:\\s*['"]?${OFFICIAL_OWNER}['"]?`, 'i').test(appUpdateRaw)) {
        errors.push(`resources/app-update.yml não aponta para owner: ${OFFICIAL_OWNER}.`);
      }
      if (!new RegExp(`repo:\\s*['"]?${OFFICIAL_REPO}['"]?`, 'i').test(appUpdateRaw)) {
        errors.push(`resources/app-update.yml não aponta para repo: ${OFFICIAL_REPO}.`);
      }
    } else {
      warnings.push(
        'win-unpacked/resources/app-update.yml não encontrado para inspeção local (verifique se o build NSIS gerou o diretório win-unpacked).',
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    parsedLatest: parsed,
  };
}

function validateGithubReleaseAssetsPayload(releasePayload, expectedVersion) {
  const errors = [];
  if (!releasePayload || typeof releasePayload !== 'object') {
    return { ok: false, errors: ['Payload de Release do GitHub inválido.'], assets: [] };
  }
  const assets = Array.isArray(releasePayload.assets)
    ? releasePayload.assets.map((a) => String(a?.name || '')).filter(Boolean)
    : [];

  if (releasePayload.draft) {
    errors.push('Release está marcada como draft; o electron-updater ignora releases em rascunho.');
  }
  if (releasePayload.prerelease) {
    errors.push('Release está marcada como prerelease; o canal estável (allowPrerelease=false) ignora prereleases.');
  }

  const hasLatestYml = assets.some((name) => name.toLowerCase() === 'latest.yml');
  const hasExe = assets.some((name) => name.toLowerCase().endsWith('.exe'));
  const hasBlockmap = assets.some((name) => name.toLowerCase().endsWith('.exe.blockmap'));

  if (!hasLatestYml) {
    errors.push('Asset obrigatório latest.yml ausente na GitHub Release.');
  }
  if (!hasExe) {
    errors.push('Instalador .exe ausente na GitHub Release.');
  }
  if (!hasBlockmap) {
    errors.push('Asset .exe.blockmap ausente na GitHub Release.');
  }
  if (expectedVersion) {
    const clean = String(expectedVersion).replace(/^v/i, '');
    const tagClean = String(releasePayload.tag_name || '').replace(/^v/i, '');
    if (tagClean && tagClean !== clean) {
      errors.push(`Tag da Release (${releasePayload.tag_name}) difere da versão esperada (v${clean}).`);
    }
  }

  return { ok: errors.length === 0, errors, assets };
}

async function verifyGithubReleaseTag(tagName) {
  const normalizedTag = tagName.startsWith('v') ? tagName : `v${tagName}`;
  const url = `https://api.github.com/repos/${OFFICIAL_OWNER}/${OFFICIAL_REPO}/releases/tags/${encodeURIComponent(normalizedTag)}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'black-stream-release-verifier',
  };
  if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GH_TOKEN || process.env.GITHUB_TOKEN}`;
  }
  const res = await fetch(url, { headers });
  if (!res.ok) {
    throw new Error(`GitHub API retornou HTTP ${res.status} ao consultar release ${normalizedTag}.`);
  }
  const payload = await res.json();
  return validateGithubReleaseAssetsPayload(payload, normalizedTag.replace(/^v/i, ''));
}

async function main() {
  const args = process.argv.slice(2);
  const tagIdx = args.indexOf('--verify-github-tag');
  if (tagIdx !== -1) {
    const tag = args[tagIdx + 1];
    if (!tag) {
      console.error('❌ Informe a tag após --verify-github-tag (ex: --verify-github-tag v1.0.4).');
      process.exit(1);
    }
    const result = await verifyGithubReleaseTag(tag);
    if (!result.ok) {
      console.error(`❌ Release GitHub ${tag} incompleta para auto-update:`);
      for (const err of result.errors) console.error(`  - ${err}`);
      process.exit(1);
    }
    console.log(`✅ Release GitHub ${tag} validada (${result.assets.join(', ')}).`);
    return;
  }

  const rootDir = path.resolve(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
  const releaseDir = path.join(rootDir, 'release');
  const result = validateReleaseOutputDir(releaseDir, pkg.version);

  for (const warn of result.warnings) {
    console.warn(`⚠️  ${warn}`);
  }
  if (!result.ok) {
    console.error('❌ Validação de artefatos de atualização Windows falhou:');
    for (const err of result.errors) console.error(`  - ${err}`);
    process.exit(1);
  }
  console.log(
    `✅ Artefatos de atualização Windows validados (v${result.parsedLatest.version}, ${result.parsedLatest.installerPath}, .blockmap e SHA-512 íntegros).`,
  );
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ Erro ao validar artefatos de release:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

module.exports = {
  OFFICIAL_OWNER,
  OFFICIAL_REPO,
  computeSha512Base64,
  parseLatestYmlBasic,
  validateReleaseOutputDir,
  validateGithubReleaseAssetsPayload,
  verifyGithubReleaseTag,
};
