/**
 * BLACK STREAM — Electron Desktop Auto-Updater Engine
 *
 * Wraps `electron-updater` (NSIS on Windows) with:
 *  - Strict HTTPS-only validation for optional custom update feed URLs & official GitHub URLs
 *  - Primary native `electron-updater` channel (`latest.yml` + `.blockmap` + SHA-512 + Authenticode)
 *  - Resilient Official GitHub Releases HTTPS API fallback when a published stable Release on
 *    `fabriciocosta242-ai/black-stream` is missing `latest.yml` (such as manually uploaded `.exe`
 *    releases): detects newer semver releases, downloads the official `.exe` with live progress,
 *    verifies SHA-256 digest when provided by GitHub, launches the installer cleanly, and always
 *    exposes a verified manual download link.
 *  - Deduplicated check/download state machine (no repeated downloads when already up to date
 *    or already downloaded)
 *  - Safe plain-text release notes sanitization (no raw HTML passed to UI)
 *  - User-controlled flow: check -> notify -> download with live progress ->
 *    install & restart OR defer without losing local data/session
 *  - Clean shutdown hook so hidden overlay / Mini Black windows never block NSIS installation
 */
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const INITIAL_STARTUP_CHECK_DELAY_MS = 12_000;
const PERIODIC_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours
const MAX_RELEASE_NOTES_LENGTH = 2000;
const OFFICIAL_GITHUB_UPDATE_REPO = Object.freeze({
  owner: 'fabriciocosta242-ai',
  repo: 'black-stream',
  releaseType: 'release',
  vPrefixedTagName: true,
});
const OFFICIAL_GITHUB_RELEASES_PAGE_URL = `https://github.com/${OFFICIAL_GITHUB_UPDATE_REPO.owner}/${OFFICIAL_GITHUB_UPDATE_REPO.repo}/releases/latest`;
const OFFICIAL_GITHUB_LATEST_RELEASE_API_URL = `https://api.github.com/repos/${OFFICIAL_GITHUB_UPDATE_REPO.owner}/${OFFICIAL_GITHUB_UPDATE_REPO.repo}/releases/latest`;

function isBlockedPrivateHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local')
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

/**
 * Validates an optional custom HTTPS update feed URL (generic provider).
 * Strictly requires HTTPS and rejects local/private/metadata addresses.
 */
function normalizeSecureUpdateFeedUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    if (isBlockedPrivateHost(parsed.hostname)) return null;
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return null;
  }
}

/**
 * Validates that a manual/fallback release download URL belongs strictly to the
 * official BLACK STREAM GitHub Releases repository over HTTPS.
 */
function isOfficialGithubReleaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    const expectedPrefix = `/${OFFICIAL_GITHUB_UPDATE_REPO.owner}/${OFFICIAL_GITHUB_UPDATE_REPO.repo}/releases`.toLowerCase();
    if (host === 'github.com') {
      return parsed.pathname.toLowerCase().startsWith(expectedPrefix);
    }
    if (host === 'objects.githubusercontent.com' || host.endsWith('.githubusercontent.com')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Parses a semantic version string (e.g. "v1.2.3" or "1.2.3-beta.1") into numeric tuple.
 */
function parseSemverTuple(rawVersion) {
  const cleaned = String(rawVersion || '')
    .trim()
    .replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(cleaned);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || '',
  };
}

/**
 * Returns >0 if a > b, <0 if a < b, 0 if equal.
 */
function compareSemver(a, b) {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  if (!pa || !pb) {
    return String(a || '').localeCompare(String(b || ''));
  }
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease === pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;
  return pa.prerelease.localeCompare(pb.prerelease);
}

/**
 * Converts release notes (string or array of release-note objects) to safe plain text.
 * Strips HTML tags so the renderer never handles untrusted markup.
 */
function sanitizeReleaseNotes(rawNotes) {
  if (!rawNotes) return null;
  let combined = '';
  if (typeof rawNotes === 'string') {
    combined = rawNotes;
  } else if (Array.isArray(rawNotes)) {
    combined = rawNotes
      .map((entry) => {
        if (typeof entry === 'string') return entry;
        if (entry && typeof entry === 'object') {
          const ver =
            typeof entry.version === 'string' ? `v${entry.version.replace(/^v/i, '')}: ` : '';
          const note = typeof entry.note === 'string' ? entry.note : '';
          return `${ver}${note}`.trim();
        }
        return '';
      })
      .filter(Boolean)
      .join('\n\n');
  }

  const stripped = combined
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!stripped) return null;
  if (stripped.length > MAX_RELEASE_NOTES_LENGTH) {
    return `${stripped.slice(0, MAX_RELEASE_NOTES_LENGTH - 3).trim()}...`;
  }
  return stripped;
}

/**
 * Translates raw electron-updater / network / integrity / signature errors into
 * clear Portuguese messages for end users without exposing internal stack traces.
 */
function formatUpdaterError(err) {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : 'Erro desconhecido ao verificar atualizações.';
  const lower = raw.toLowerCase();

  if (
    lower.includes('enotfound') ||
    lower.includes('econnrefused') ||
    lower.includes('econnreset') ||
    lower.includes('err_internet_disconnected') ||
    lower.includes('err_name_not_resolved') ||
    lower.includes('network')
  ) {
    return 'Não foi possível conectar ao servidor de atualizações. Verifique sua conexão com a internet e tente novamente.';
  }
  if (lower.includes('etimedout') || lower.includes('timeout')) {
    return 'A verificação de atualizações demorou mais que o esperado. Tente novamente em instantes.';
  }
  if (
    lower.includes('sha512') ||
    lower.includes('sha-512') ||
    lower.includes('sha256') ||
    lower.includes('sha-256') ||
    lower.includes('checksum') ||
    lower.includes('integrity') ||
    lower.includes('integridade')
  ) {
    return 'A verificação de integridade (SHA-512/SHA-256) do pacote falhou. O arquivo foi descartado por segurança — tente baixar novamente.';
  }
  if (
    lower.includes('signature') ||
    lower.includes('authenticode') ||
    lower.includes('signed') ||
    lower.includes('publisher')
  ) {
    return 'A verificação da assinatura digital da atualização falhou. A instalação foi bloqueada por segurança.';
  }
  if (
    lower.includes('cannot find latest.yml') ||
    (lower.includes('latest.yml') && lower.includes('404'))
  ) {
    return 'A versão publicada no GitHub Releases ainda não possui o arquivo latest.yml (metadados de atualização automática). Aguarde a conclusão da publicação oficial ou baixe o instalador no GitHub.';
  }
  if (lower.includes('404') || lower.includes('no published versions')) {
    return 'Nenhuma versão publicada foi encontrada no canal de atualizações ainda.';
  }
  if (lower.includes('403') || lower.includes('401') || lower.includes('rate limit')) {
    return 'O servidor de atualizações recusou ou limitou temporariamente a consulta. Tente novamente mais tarde.';
  }
  if (
    lower.includes('interrompido') ||
    lower.includes('truncad') ||
    lower.includes('incompleto') ||
    lower.includes('aborted') ||
    lower.includes('abort')
  ) {
    return 'O download da atualização foi interrompido antes da conclusão. O arquivo parcial foi descartado — tente baixar novamente.';
  }
  if (
    lower.includes('arquivo inválido') ||
    lower.includes('vazio') ||
    lower.includes('html') ||
    lower.includes('fora do repositório oficial')
  ) {
    return 'O arquivo recebido não é um instalador oficial válido e foi descartado por segurança. Tente novamente.';
  }
  if (lower.includes('eacces') || lower.includes('eperm') || lower.includes('enospc')) {
    return 'Não foi possível gravar o arquivo de atualização no disco. Verifique o espaço disponível e as permissões do Windows.';
  }
  return 'Falha ao processar a atualização automática. Tente novamente mais tarde.';
}

function isMissingLatestMetadataError(err) {
  const raw =
    err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const lower = raw.toLowerCase();
  return (
    lower.includes('cannot find latest.yml') ||
    (lower.includes('latest.yml') && (lower.includes('404') || lower.includes('not found'))) ||
    lower.includes('no published versions') ||
    lower.includes('http status 404')
  );
}

function hasPackagedAppUpdateConfig(resourcesPath, existsSync = fs.existsSync) {
  if (!resourcesPath || typeof resourcesPath !== 'string') return false;
  try {
    return Boolean(existsSync(path.join(resourcesPath, 'app-update.yml')));
  } catch {
    return false;
  }
}

/**
 * Inspects a GitHub Release API payload to verify whether electron-updater
 * will be able to detect and download it (requires latest.yml, .exe, .blockmap,
 * and non-draft / non-prerelease flags on the stable channel).
 */
function inspectGithubReleaseUpdateArtifacts(releasePayload, expectedVersion) {
  const issues = [];
  if (!releasePayload || typeof releasePayload !== 'object') {
    return {
      ready: false,
      issues: ['Payload de release inválido'],
      hasLatestYml: false,
      hasInstallerExe: false,
      hasBlockmap: false,
    };
  }
  const names = Array.isArray(releasePayload.assets)
    ? releasePayload.assets.map((a) => String(a?.name || '')).filter(Boolean)
    : [];
  const hasLatestYml = names.some((n) => n.toLowerCase() === 'latest.yml');
  const hasInstallerExe = names.some((n) => n.toLowerCase().endsWith('.exe'));
  const hasBlockmap = names.some((n) => n.toLowerCase().endsWith('.exe.blockmap'));

  if (releasePayload.draft) issues.push('release-is-draft');
  if (releasePayload.prerelease) issues.push('release-is-prerelease');
  if (!hasLatestYml) issues.push('missing-latest-yml');
  if (!hasInstallerExe) issues.push('missing-installer-exe');
  if (!hasBlockmap) issues.push('missing-blockmap');
  if (expectedVersion) {
    const tagVer = String(releasePayload.tag_name || '').replace(/^v/i, '');
    const expVer = String(expectedVersion).replace(/^v/i, '');
    if (tagVer && tagVer !== expVer) issues.push('tag-version-mismatch');
  }

  return {
    ready: issues.length === 0,
    issues,
    hasLatestYml,
    hasInstallerExe,
    hasBlockmap,
  };
}

/**
 * Parses an official GitHub Release JSON payload for the resilient fallback channel
 * when `latest.yml` was not uploaded to the Release.
 */
function parseGithubReleaseFallbackCandidate(releasePayload) {
  if (!releasePayload || typeof releasePayload !== 'object') return null;
  if (releasePayload.draft || releasePayload.prerelease) return null;

  const rawTag = String(releasePayload.tag_name || '').trim();
  const parsedSemver = parseSemverTuple(rawTag);
  if (!parsedSemver) return null;
  const version = `${parsedSemver.major}.${parsedSemver.minor}.${parsedSemver.patch}${parsedSemver.prerelease ? `-${parsedSemver.prerelease}` : ''}`;

  const assets = Array.isArray(releasePayload.assets) ? releasePayload.assets : [];
  const exeAssets = assets.filter((a) => {
    const name = String(a?.name || '').toLowerCase();
    const url = String(a?.browser_download_url || '');
    return name.endsWith('.exe') && isOfficialGithubReleaseUrl(url);
  });

  // Prefer official BLACK-STREAM-Setup-*-x64.exe asset
  const preferredExe =
    exeAssets.find((a) => /black-stream-setup-.*x64\.exe$/i.test(String(a?.name || ''))) ||
    exeAssets.find((a) => /black-stream.*\.exe$/i.test(String(a?.name || ''))) ||
    exeAssets[0] ||
    null;

  if (!preferredExe) return null;

  const rawDigest = typeof preferredExe.digest === 'string' ? preferredExe.digest.trim() : '';
  const sha256Match = /^sha256:([a-f0-9]{64})$/i.exec(rawDigest);
  const sha256Hex = sha256Match ? sha256Match[1].toLowerCase() : null;

  const releasePageUrl = isOfficialGithubReleaseUrl(releasePayload.html_url)
    ? String(releasePayload.html_url).trim()
    : OFFICIAL_GITHUB_RELEASES_PAGE_URL;

  return {
    version,
    tagName: rawTag,
    releaseDate:
      typeof releasePayload.published_at === 'string' ? releasePayload.published_at : null,
    releaseNotes: sanitizeReleaseNotes(releasePayload.body || releasePayload.name || null),
    installerFileName: path.basename(String(preferredExe.name)),
    installerDownloadUrl: String(preferredExe.browser_download_url).trim(),
    installerSize:
      typeof preferredExe.size === 'number' && Number.isFinite(preferredExe.size)
        ? Math.max(0, Math.round(preferredExe.size))
        : 0,
    sha256Hex,
    releasePageUrl,
    hasLatestYml: assets.some(
      (a) => String(a?.name || '').toLowerCase() === 'latest.yml',
    ),
  };
}

function defaultLaunchDetachedInstaller(installerPath) {
  const child = spawn(installerPath, ['--updated'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  if (child && typeof child.on === 'function') {
    child.on('error', () => {
      // Prevent unhandled EventEmitter error if Windows blocks detached launch
    });
  }
  if (child && typeof child.unref === 'function') {
    child.unref();
  }
}

/**
 * Creates a state-managed desktop updater controller backed by electron-updater
 * with resilient official GitHub Releases HTTPS fallback.
 * All Electron, fetch, filesystem & installer hooks can be injected for deterministic testing.
 */
function createDesktopUpdaterController(options = {}) {
  const isPackaged = Boolean(options.isPackaged);
  const platform = typeof options.platform === 'string' ? options.platform : process.platform;
  const currentVersion =
    typeof options.currentVersion === 'string' && options.currentVersion.trim()
      ? options.currentVersion.trim()
      : '1.0.0';
  const resourcesPath =
    typeof options.resourcesPath === 'string'
      ? options.resourcesPath
      : process.resourcesPath || '';
  const customFeedUrl = normalizeSecureUpdateFeedUrl(options.updateFeedUrl || '');
  const existsSync =
    typeof options.existsSync === 'function' ? options.existsSync : fs.existsSync;
  const onStateChange =
    typeof options.onStateChange === 'function' ? options.onStateChange : () => {};
  const onBeforeInstallQuit =
    typeof options.onBeforeInstallQuit === 'function'
      ? options.onBeforeInstallQuit
      : () => {};
  const onQuitAfterExternalInstaller =
    typeof options.onQuitAfterExternalInstaller === 'function'
      ? options.onQuitAfterExternalInstaller
      : () => {};
  const onOpenExternalUrl =
    typeof options.onOpenExternalUrl === 'function' ? options.onOpenExternalUrl : null;
  const launchInstaller =
    typeof options.launchInstaller === 'function'
      ? options.launchInstaller
      : defaultLaunchDetachedInstaller;
  const downloadDir =
    typeof options.downloadDir === 'string' && options.downloadDir.trim()
      ? options.downloadDir.trim()
      : path.join(os.tmpdir(), 'black-stream-updates');
  const fetchFn =
    typeof options.fetchFn === 'function'
      ? options.fetchFn
      : options.enableGithubApiFallback === true && typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null;
  const downloadStallTimeoutMs =
    typeof options.downloadStallTimeoutMs === 'number' &&
    options.downloadStallTimeoutMs >= 100
      ? options.downloadStallTimeoutMs
      : 45_000;
  const enableGithubApiFallback = Boolean(
    !customFeedUrl &&
      options.disableGithubFallback !== true &&
      (typeof options.fetchFn === 'function' || options.enableGithubApiFallback === true) &&
      fetchFn,
  );
  const logger = options.logger || {
    info: (...args) => console.log('[BLACK STREAM Updater]', ...args),
    warn: (...args) => console.warn('[BLACK STREAM Updater]', ...args),
    error: (...args) => console.error('[BLACK STREAM Updater]', ...args),
    debug: () => {},
  };

  let autoUpdater = options.autoUpdater || null;
  const hasAppUpdateYml = hasPackagedAppUpdateConfig(resourcesPath, existsSync);
  const canCheckPlatform = platform === 'win32' || platform === 'darwin' || platform === 'linux';
  const useOfficialGithubFallback = Boolean(
    isPackaged && !customFeedUrl && !hasAppUpdateYml && options.disableGithubFallback !== true,
  );
  const hasConfiguredChannel = Boolean(
    customFeedUrl || hasAppUpdateYml || useOfficialGithubFallback,
  );

  let state = {
    supported: false,
    channelConfigured: hasConfiguredChannel,
    providerLabel: customFeedUrl
      ? 'Servidor HTTPS de atualizações'
      : hasAppUpdateYml || useOfficialGithubFallback
        ? `GitHub Releases (${OFFICIAL_GITHUB_UPDATE_REPO.owner}/${OFFICIAL_GITHUB_UPDATE_REPO.repo})`
        : 'Canal não configurado',
    deliveryMode: 'electron-updater',
    status: 'unsupported',
    currentVersion,
    availableVersion: null,
    releaseDate: null,
    releaseNotes: null,
    manualDownloadUrl: customFeedUrl ? null : OFFICIAL_GITHUB_RELEASES_PAGE_URL,
    releasePageUrl: customFeedUrl ? null : OFFICIAL_GITHUB_RELEASES_PAGE_URL,
    progress: null,
    deferred: false,
    lastCheckedAt: null,
    error: null,
    manualTrigger: false,
  };

  let checkInFlight = null;
  let downloadInFlight = null;
  let startupTimer = null;
  let periodicTimer = null;
  let initialized = false;
  let deferredVersion = null;
  let downloadedVersion = null;
  let currentCheckIsManual = false;
  let suppressingPrimaryErrorForFallback = false;
  let fallbackCandidate = null;
  let downloadedFallbackInstallerPath = null;

  function emitState(patch) {
    state = {
      ...state,
      ...patch,
    };
    try {
      onStateChange(getState());
    } catch {
      // Ignore broadcast errors when window is closed
    }
  }

  function getState() {
    return {
      ...state,
      progress: state.progress ? { ...state.progress } : null,
    };
  }

  function loadElectronUpdaterIfNeeded() {
    if (autoUpdater) return autoUpdater;
    try {
      const mod = require('electron-updater');
      autoUpdater = mod.autoUpdater || null;
      return autoUpdater;
    } catch (err) {
      logger.warn(
        'electron-updater não pôde ser carregado:',
        err instanceof Error ? err.message : String(err),
      );
      return null;
    }
  }

  async function queryOfficialGithubLatestRelease() {
    if (!enableGithubApiFallback || !fetchFn) return null;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 8000) : null;
    try {
      const res = await fetchFn(OFFICIAL_GITHUB_LATEST_RELEASE_API_URL, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `BLACK-STREAM-Desktop/${currentVersion}`,
          'Cache-Control': 'no-cache',
        },
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res || !res.ok) {
        return null;
      }
      const payload = await res.json();
      return parseGithubReleaseFallbackCandidate(payload);
    } catch (err) {
      logger.warn(
        'Consulta de fallback ao GitHub Releases falhou:',
        err instanceof Error ? err.message : String(err),
      );
      return null;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  function init() {
    if (initialized) return getState();
    initialized = true;

    if (!isPackaged) {
      emitState({
        supported: false,
        status: 'unsupported',
        error: null,
      });
      return getState();
    }

    if (!canCheckPlatform || !hasConfiguredChannel) {
      emitState({
        supported: false,
        status: 'unsupported',
        error: null,
      });
      return getState();
    }

    const updater = loadElectronUpdaterIfNeeded();
    if (!updater) {
      emitState({
        supported: false,
        status: 'unsupported',
        error: 'Módulo de atualização automática indisponível neste pacote.',
      });
      return getState();
    }

    // Security & UX defaults:
    // - Never auto-download silently without user consent (avoids bandwidth spikes during games)
    // - Never allow downgrades or prereleases on the stable channel
    // - Keep autoInstallOnAppQuit true ONLY once a verified download completes
    // - Never disable verifyUpdateCodeSignature or TLS verification
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = true;
    updater.autoRunAppAfterInstall = true;
    updater.allowDowngrade = false;
    updater.allowPrerelease = false;
    updater.channel = 'latest';
    updater.requestHeaders = {
      ...(updater.requestHeaders && typeof updater.requestHeaders === 'object'
        ? updater.requestHeaders
        : {}),
      'Cache-Control': 'no-cache, no-store, max-age=0',
    };
    updater.logger = logger;

    if (customFeedUrl && typeof updater.setFeedURL === 'function') {
      updater.setFeedURL({
        provider: 'generic',
        url: customFeedUrl,
      });
    } else if (useOfficialGithubFallback && typeof updater.setFeedURL === 'function') {
      updater.setFeedURL({
        provider: 'github',
        owner: OFFICIAL_GITHUB_UPDATE_REPO.owner,
        repo: OFFICIAL_GITHUB_UPDATE_REPO.repo,
        releaseType: OFFICIAL_GITHUB_UPDATE_REPO.releaseType,
        vPrefixedTagName: OFFICIAL_GITHUB_UPDATE_REPO.vPrefixedTagName,
      });
    }

    updater.on('checking-for-update', () => {
      emitState({
        status: 'checking',
        error: null,
      });
    });

    updater.on('update-available', (info) => {
      const nextVersion =
        info && typeof info.version === 'string' && info.version.trim()
          ? info.version.trim()
          : null;

      // Guard against re-downloading the currently installed or older version
      if (!nextVersion || compareSemver(nextVersion, currentVersion) <= 0) {
        emitState({
          status: 'not-available',
          deliveryMode: 'electron-updater',
          availableVersion: null,
          releaseDate: null,
          releaseNotes: null,
          progress: null,
          deferred: false,
          lastCheckedAt: Date.now(),
          error: null,
        });
        return;
      }

      fallbackCandidate = null;
      downloadedFallbackInstallerPath = null;

      // If this exact version was already downloaded in this session, keep ready-to-install state
      if (downloadedVersion && compareSemver(downloadedVersion, nextVersion) === 0) {
        emitState({
          status: 'downloaded',
          deliveryMode: 'electron-updater',
          availableVersion: nextVersion,
          releaseDate:
            info && typeof info.releaseDate === 'string' ? info.releaseDate : state.releaseDate,
          releaseNotes: sanitizeReleaseNotes(info?.releaseNotes) ?? state.releaseNotes,
          manualDownloadUrl: customFeedUrl
            ? null
            : `https://github.com/${OFFICIAL_GITHUB_UPDATE_REPO.owner}/${OFFICIAL_GITHUB_UPDATE_REPO.repo}/releases/tag/v${nextVersion.replace(/^v/i, '')}`,
          deferred: currentCheckIsManual ? false : deferredVersion === nextVersion,
          lastCheckedAt: Date.now(),
          error: null,
        });
        return;
      }

      emitState({
        status: 'available',
        deliveryMode: 'electron-updater',
        availableVersion: nextVersion,
        releaseDate:
          info && typeof info.releaseDate === 'string' ? info.releaseDate : null,
        releaseNotes: sanitizeReleaseNotes(info?.releaseNotes),
        manualDownloadUrl: customFeedUrl
          ? null
          : `https://github.com/${OFFICIAL_GITHUB_UPDATE_REPO.owner}/${OFFICIAL_GITHUB_UPDATE_REPO.repo}/releases/tag/v${nextVersion.replace(/^v/i, '')}`,
        progress: null,
        deferred: currentCheckIsManual ? false : deferredVersion === nextVersion,
        lastCheckedAt: Date.now(),
        error: null,
      });
    });

    updater.on('update-not-available', () => {
      fallbackCandidate = null;
      emitState({
        status: 'not-available',
        deliveryMode: 'electron-updater',
        availableVersion: null,
        releaseDate: null,
        releaseNotes: null,
        progress: null,
        deferred: false,
        lastCheckedAt: Date.now(),
        error: null,
      });
    });

    updater.on('download-progress', (progressObj) => {
      const percent =
        progressObj &&
        typeof progressObj.percent === 'number' &&
        Number.isFinite(progressObj.percent)
          ? Math.max(0, Math.min(100, Math.round(progressObj.percent * 10) / 10))
          : 0;
      const bytesPerSecond =
        progressObj &&
        typeof progressObj.bytesPerSecond === 'number' &&
        Number.isFinite(progressObj.bytesPerSecond)
          ? Math.max(0, Math.round(progressObj.bytesPerSecond))
          : 0;
      const transferred =
        progressObj &&
        typeof progressObj.transferred === 'number' &&
        Number.isFinite(progressObj.transferred)
          ? Math.max(0, Math.round(progressObj.transferred))
          : 0;
      const total =
        progressObj &&
        typeof progressObj.total === 'number' &&
        Number.isFinite(progressObj.total)
          ? Math.max(0, Math.round(progressObj.total))
          : 0;

      emitState({
        status: 'downloading',
        deferred: false,
        progress: {
          percent,
          bytesPerSecond,
          transferred,
          total,
        },
        error: null,
      });
    });

    updater.on('update-downloaded', (info) => {
      const readyVersion =
        info && typeof info.version === 'string' && info.version.trim()
          ? info.version.trim()
          : state.availableVersion;
      downloadedVersion = readyVersion;
      deferredVersion = null;
      emitState({
        status: 'downloaded',
        deliveryMode: 'electron-updater',
        availableVersion: readyVersion,
        releaseDate:
          info && typeof info.releaseDate === 'string' ? info.releaseDate : state.releaseDate,
        releaseNotes: sanitizeReleaseNotes(info?.releaseNotes) ?? state.releaseNotes,
        progress: {
          percent: 100,
          bytesPerSecond: 0,
          transferred: state.progress?.total || state.progress?.transferred || 0,
          total: state.progress?.total || state.progress?.transferred || 0,
        },
        deferred: false,
        error: null,
      });
    });

    updater.on('error', (err) => {
      if (suppressingPrimaryErrorForFallback) {
        return;
      }
      const friendly = formatUpdaterError(err);
      logger.warn('Erro no atualizador:', err instanceof Error ? err.message : String(err));
      // During silent automatic startup/periodic checks, avoid flashing disruptive errors
      // when offline — keep idle/previous status unless triggered manually or during download.
      if (!currentCheckIsManual && !downloadInFlight && state.status === 'checking') {
        emitState({
          status: 'idle',
          lastCheckedAt: Date.now(),
          error: null,
          manualTrigger: false,
        });
        return;
      }
      emitState({
        status: 'error',
        error: friendly,
        progress: null,
        deferred: false,
      });
    });

    emitState({
      supported: true,
      status: 'idle',
      error: null,
    });

    return getState();
  }

  function startAutoCheckSchedule() {
    if (!initialized) init();
    if (!state.supported) return;

    const initialDelay =
      typeof options.initialDelayMs === 'number' && options.initialDelayMs >= 0
        ? options.initialDelayMs
        : INITIAL_STARTUP_CHECK_DELAY_MS;
    const periodicInterval =
      typeof options.periodicIntervalMs === 'number' && options.periodicIntervalMs > 0
        ? options.periodicIntervalMs
        : PERIODIC_CHECK_INTERVAL_MS;

    if (startupTimer) clearTimeout(startupTimer);
    if (periodicTimer) clearInterval(periodicTimer);

    startupTimer = setTimeout(() => {
      startupTimer = null;
      void checkForUpdates({ manual: false });
    }, initialDelay);

    periodicTimer = setInterval(() => {
      if (
        state.status !== 'downloading' &&
        state.status !== 'downloaded' &&
        state.status !== 'installing'
      ) {
        void checkForUpdates({ manual: false });
      }
    }, periodicInterval);
  }

  function stopAutoCheckSchedule() {
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
    if (periodicTimer) {
      clearInterval(periodicTimer);
      periodicTimer = null;
    }
  }

  async function tryGithubApiReleaseFallback(manual) {
    if (!enableGithubApiFallback) return null;
    const candidate = await queryOfficialGithubLatestRelease();
    if (!candidate) return null;

    if (compareSemver(candidate.version, currentVersion) <= 0) {
      fallbackCandidate = null;
      emitState({
        status: 'not-available',
        deliveryMode: 'electron-updater',
        availableVersion: null,
        releaseDate: null,
        releaseNotes: null,
        manualDownloadUrl: candidate.releasePageUrl,
        releasePageUrl: candidate.releasePageUrl,
        progress: null,
        deferred: false,
        lastCheckedAt: Date.now(),
        error: null,
      });
      return { ok: true, state: getState() };
    }

    fallbackCandidate = candidate;
    const alreadyDownloaded = Boolean(
      downloadedVersion &&
        compareSemver(downloadedVersion, candidate.version) === 0 &&
        downloadedFallbackInstallerPath &&
        existsSync(downloadedFallbackInstallerPath),
    );

    emitState({
      status: alreadyDownloaded ? 'downloaded' : 'available',
      deliveryMode: 'github-installer-fallback',
      availableVersion: candidate.version,
      releaseDate: candidate.releaseDate,
      releaseNotes: candidate.releaseNotes,
      manualDownloadUrl: candidate.installerDownloadUrl,
      releasePageUrl: candidate.releasePageUrl,
      progress: alreadyDownloaded
        ? {
            percent: 100,
            bytesPerSecond: 0,
            transferred: candidate.installerSize,
            total: candidate.installerSize,
          }
        : null,
      deferred: manual ? false : deferredVersion === candidate.version,
      lastCheckedAt: Date.now(),
      error: null,
    });
    logger.info(
      `Atualização v${candidate.version} detectada via fallback oficial GitHub Releases (${candidate.installerFileName}).`,
    );
    return { ok: true, state: getState() };
  }

  async function checkForUpdates(opts = {}) {
    if (!initialized) init();
    const manual = Boolean(opts.manual);

    if (!state.supported || !autoUpdater) {
      return {
        ok: false,
        state: getState(),
        error: !isPackaged
          ? 'A verificação automática funciona no aplicativo Windows instalado.'
          : 'Canal de atualizações não configurado neste pacote.',
      };
    }

    if (state.status === 'downloading') {
      return { ok: true, state: getState() };
    }

    if (state.status === 'downloaded' && downloadedVersion) {
      if (manual) {
        emitState({ deferred: false, manualTrigger: true });
      }
      return { ok: true, state: getState() };
    }

    if (checkInFlight) {
      if (manual) {
        currentCheckIsManual = true;
        emitState({ manualTrigger: true });
      }
      return checkInFlight;
    }

    currentCheckIsManual = manual;
    emitState({
      status: 'checking',
      error: null,
      manualTrigger: manual,
    });

    checkInFlight = (async () => {
      try {
        suppressingPrimaryErrorForFallback = enableGithubApiFallback;
        const result = await autoUpdater.checkForUpdates();
        suppressingPrimaryErrorForFallback = false;

        // Deterministic semver reconciliation when checkForUpdates() resolves with updateInfo
        // without emitting a terminal event (or before async listeners settle).
        if (state.status === 'checking' && result && result.updateInfo) {
          const info = result.updateInfo;
          const nextVer =
            typeof info.version === 'string' && info.version.trim()
              ? info.version.trim()
              : null;
          if (nextVer && compareSemver(nextVer, currentVersion) > 0) {
            fallbackCandidate = null;
            emitState({
              status:
                downloadedVersion && compareSemver(downloadedVersion, nextVer) === 0
                  ? 'downloaded'
                  : 'available',
              deliveryMode: 'electron-updater',
              availableVersion: nextVer,
              releaseDate:
                typeof info.releaseDate === 'string' ? info.releaseDate : null,
              releaseNotes: sanitizeReleaseNotes(info.releaseNotes),
              manualDownloadUrl: customFeedUrl
                ? null
                : `https://github.com/${OFFICIAL_GITHUB_UPDATE_REPO.owner}/${OFFICIAL_GITHUB_UPDATE_REPO.repo}/releases/tag/v${nextVer.replace(/^v/i, '')}`,
              progress: null,
              deferred: currentCheckIsManual ? false : deferredVersion === nextVer,
              lastCheckedAt: Date.now(),
              error: null,
            });
          } else {
            emitState({
              status: 'not-available',
              deliveryMode: 'electron-updater',
              availableVersion: null,
              releaseDate: null,
              releaseNotes: null,
              progress: null,
              deferred: false,
              lastCheckedAt: Date.now(),
              error: null,
            });
          }
        }
        // Safety net: if electron-updater resolved with `not-available` (e.g., stale or
        // previous tag's latest.yml while the newest stable GitHub Release lacks latest.yml),
        // cross-check the official GitHub Releases API so newer releases are never missed.
        if (enableGithubApiFallback && state.status === 'not-available') {
          const fallbackResult = await tryGithubApiReleaseFallback(manual);
          if (fallbackResult) {
            return fallbackResult;
          }
        }
        return { ok: true, state: getState() };
      } catch (err) {
        suppressingPrimaryErrorForFallback = false;

        // If electron-updater failed because `latest.yml` is missing on GitHub Releases
        // (or 404 metadata), fall back to the official GitHub Releases HTTPS API so users
        // STILL receive newer stable versions automatically (e.g. v1.0.4).
        if (enableGithubApiFallback && isMissingLatestMetadataError(err)) {
          const fallbackResult = await tryGithubApiReleaseFallback(manual);
          if (fallbackResult) {
            return fallbackResult;
          }
        }

        const friendly = formatUpdaterError(err);
        if (manual) {
          emitState({
            status: 'error',
            error: friendly,
            lastCheckedAt: Date.now(),
            manualTrigger: true,
          });
        } else {
          emitState({
            status: 'idle',
            lastCheckedAt: Date.now(),
            error: null,
            manualTrigger: false,
          });
        }
        return { ok: false, state: getState(), error: friendly };
      } finally {
        suppressingPrimaryErrorForFallback = false;
        checkInFlight = null;
        currentCheckIsManual = false;
      }
    })();

    return checkInFlight;
  }

  async function downloadFallbackInstaller() {
    if (!fallbackCandidate || !fetchFn) {
      throw new Error('Instalador oficial de atualização indisponível.');
    }
    if (!isOfficialGithubReleaseUrl(fallbackCandidate.installerDownloadUrl)) {
      throw new Error('URL do instalador fora do repositório oficial GitHub Releases.');
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    let stallTimer = null;
    const armStallTimer = () => {
      if (!controller) return;
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        try {
          controller.abort();
        } catch {
          // ignore
        }
      }, downloadStallTimeoutMs);
    };
    const clearStallTimer = () => {
      if (stallTimer) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
    };

    armStallTimer();
    let res;
    try {
      res = await fetchFn(fallbackCandidate.installerDownloadUrl, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          Accept: 'application/octet-stream',
          'User-Agent': `BLACK-STREAM-Desktop/${currentVersion}`,
        },
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch (err) {
      clearStallTimer();
      throw err;
    }

    if (!res || !res.ok) {
      clearStallTimer();
      throw new Error(`Falha ao baixar instalador oficial (HTTP ${res ? res.status : 'erro'}).`);
    }
    if (res.url && !isOfficialGithubReleaseUrl(res.url)) {
      clearStallTimer();
      throw new Error('Redirecionamento fora do repositório oficial GitHub Releases.');
    }
    const contentType =
      res.headers && typeof res.headers.get === 'function'
        ? String(res.headers.get('content-type') || '').toLowerCase()
        : '';
    if (contentType.includes('text/html')) {
      clearStallTimer();
      throw new Error('Resposta HTML inesperada ao baixar instalador oficial (arquivo inválido).');
    }

    fs.mkdirSync(downloadDir, { recursive: true });
    const safeName = fallbackCandidate.installerFileName.replace(/[^A-Za-z0-9._-]/g, '_');
    const destPath = path.join(downloadDir, safeName);
    const partPath = `${destPath}.part`;

    const contentLengthHeader =
      res.headers && typeof res.headers.get === 'function'
        ? Number(res.headers.get('content-length'))
        : NaN;
    const expectedHeaderBytes =
      Number.isFinite(contentLengthHeader) && contentLengthHeader > 0
        ? Math.round(contentLengthHeader)
        : 0;
    const expectedAssetBytes =
      fallbackCandidate.installerSize > 0 ? fallbackCandidate.installerSize : 0;
    const total = expectedHeaderBytes || expectedAssetBytes || 0;

    const hash = crypto.createHash('sha256');
    const writer = fs.createWriteStream(partPath);
    let transferred = 0;
    const startedAt = Date.now();

    const writeChunk = (chunk) =>
      new Promise((resolve, reject) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (buf.length === 0) {
          resolve();
          return;
        }
        armStallTimer();
        hash.update(buf);
        transferred += buf.length;
        const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
        const bytesPerSecond = Math.round(transferred / elapsedSec);
        const percent =
          total > 0
            ? Math.max(0, Math.min(99.9, Math.round((transferred / total) * 1000) / 10))
            : 0;
        emitState({
          status: 'downloading',
          deferred: false,
          progress: {
            percent,
            bytesPerSecond,
            transferred,
            total: total || transferred,
          },
          error: null,
        });
        writer.write(buf, (err) => (err ? reject(err) : resolve()));
      });

    try {
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            await writeChunk(value);
          }
        }
      } else if (typeof res.arrayBuffer === 'function') {
        const ab = await res.arrayBuffer();
        await writeChunk(Buffer.from(ab));
      } else {
        throw new Error('Resposta de download sem corpo legível (arquivo inválido).');
      }

      clearStallTimer();
      await new Promise((resolve, reject) => {
        writer.end((err) => (err ? reject(err) : resolve()));
      });

      if (transferred <= 0) {
        throw new Error('Arquivo de atualização vazio (arquivo inválido).');
      }
      if (expectedHeaderBytes > 0 && transferred !== expectedHeaderBytes) {
        throw new Error(
          `Download truncado/interrompido (${transferred} de ${expectedHeaderBytes} bytes recebidos).`,
        );
      }
      if (expectedAssetBytes > 0 && transferred !== expectedAssetBytes) {
        throw new Error(
          `Download incompleto (${transferred} de ${expectedAssetBytes} bytes esperados).`,
        );
      }

      const actualSha256 = hash.digest('hex').toLowerCase();
      if (fallbackCandidate.sha256Hex && actualSha256 !== fallbackCandidate.sha256Hex) {
        throw new Error('Verificação de integridade SHA-256 falhou para o instalador oficial.');
      }

      if (fs.existsSync(destPath)) {
        try {
          fs.unlinkSync(destPath);
        } catch {
          // ignore old temp file
        }
      }
      fs.renameSync(partPath, destPath);

      downloadedFallbackInstallerPath = destPath;
      downloadedVersion = fallbackCandidate.version;
      deferredVersion = null;
      emitState({
        status: 'downloaded',
        deliveryMode: 'github-installer-fallback',
        availableVersion: fallbackCandidate.version,
        progress: {
          percent: 100,
          bytesPerSecond: 0,
          transferred: transferred || total,
          total: total || transferred,
        },
        deferred: false,
        error: null,
      });
      return destPath;
    } catch (err) {
      clearStallTimer();
      try {
        writer.destroy();
      } catch {
        // ignore
      }
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      } catch {
        // ignore
      }
      throw err;
    }
  }

  async function downloadUpdate() {
    if (!initialized) init();

    if (!state.supported || !autoUpdater) {
      return {
        ok: false,
        state: getState(),
        error: 'Atualização automática indisponível neste ambiente.',
      };
    }

    // Prevent duplicate download if already downloaded for this version
    if (
      state.status === 'downloaded' &&
      downloadedVersion &&
      (!state.availableVersion || compareSemver(downloadedVersion, state.availableVersion) === 0)
    ) {
      return { ok: true, state: getState() };
    }

    if (state.status !== 'available' && state.status !== 'error') {
      return {
        ok: false,
        state: getState(),
        error: 'Nenhuma atualização pendente para baixar.',
      };
    }

    if (!state.availableVersion || compareSemver(state.availableVersion, currentVersion) <= 0) {
      return {
        ok: false,
        state: getState(),
        error: 'O aplicativo já está na versão mais recente.',
      };
    }

    if (downloadInFlight) {
      return downloadInFlight;
    }

    emitState({
      status: 'downloading',
      deferred: false,
      manualTrigger: true,
      error: null,
      progress: {
        percent: 0,
        bytesPerSecond: 0,
        transferred: 0,
        total: fallbackCandidate ? fallbackCandidate.installerSize : 0,
      },
    });

    downloadInFlight = (async () => {
      try {
        if (state.deliveryMode === 'github-installer-fallback' && fallbackCandidate) {
          await downloadFallbackInstaller();
          return { ok: true, state: getState() };
        }
        await autoUpdater.downloadUpdate();
        return { ok: true, state: getState() };
      } catch (err) {
        const friendly = formatUpdaterError(err);
        emitState({
          status: 'error',
          error: friendly,
          progress: null,
          deferred: false,
        });
        return { ok: false, state: getState(), error: friendly };
      } finally {
        downloadInFlight = null;
      }
    })();

    return downloadInFlight;
  }

  function deferUpdate() {
    if (state.availableVersion) {
      deferredVersion = state.availableVersion;
    }
    emitState({
      deferred: true,
    });
    return { ok: true, state: getState() };
  }

  function openManualDownload() {
    const targetUrl =
      (state.manualDownloadUrl && isOfficialGithubReleaseUrl(state.manualDownloadUrl)
        ? state.manualDownloadUrl
        : null) ||
      (state.releasePageUrl && isOfficialGithubReleaseUrl(state.releasePageUrl)
        ? state.releasePageUrl
        : null) ||
      OFFICIAL_GITHUB_RELEASES_PAGE_URL;

    if (!onOpenExternalUrl) {
      return {
        ok: false,
        url: targetUrl,
        state: getState(),
        error: 'Abertura externa indisponível neste ambiente.',
      };
    }

    try {
      void onOpenExternalUrl(targetUrl);
      return { ok: true, url: targetUrl, state: getState() };
    } catch (err) {
      return {
        ok: false,
        url: targetUrl,
        state: getState(),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  function installAndRestart() {
    if (!state.supported || !autoUpdater) {
      return {
        ok: false,
        state: getState(),
        error: 'Atualização automática indisponível neste ambiente.',
      };
    }
    if (state.status !== 'downloaded' || !downloadedVersion) {
      return {
        ok: false,
        state: getState(),
        error: 'Aguarde a conclusão do download antes de instalar a atualização.',
      };
    }

    emitState({
      status: 'installing',
      error: null,
    });

    try {
      stopAutoCheckSchedule();
      // Allow main process to mark isQuitting=true and destroy hidden overlays
      // so NSIS installation is never blocked by close preventDefault().
      onBeforeInstallQuit();

      if (
        state.deliveryMode === 'github-installer-fallback' &&
        downloadedFallbackInstallerPath
      ) {
        if (!existsSync(downloadedFallbackInstallerPath)) {
          throw new Error('O arquivo do instalador baixado não foi encontrado no disco.');
        }
        launchInstaller(downloadedFallbackInstallerPath);
        onQuitAfterExternalInstaller();
        return { ok: true, state: getState() };
      }

      autoUpdater.quitAndInstall(false, true);
      return { ok: true, state: getState() };
    } catch (err) {
      const friendly = formatUpdaterError(err);
      emitState({
        status: 'error',
        error: friendly,
      });
      return { ok: false, state: getState(), error: friendly };
    }
  }

  return {
    init,
    getState,
    startAutoCheckSchedule,
    stopAutoCheckSchedule,
    checkForUpdates,
    downloadUpdate,
    deferUpdate,
    installAndRestart,
    openManualDownload,
  };
}

module.exports = {
  INITIAL_STARTUP_CHECK_DELAY_MS,
  OFFICIAL_GITHUB_LATEST_RELEASE_API_URL,
  OFFICIAL_GITHUB_RELEASES_PAGE_URL,
  OFFICIAL_GITHUB_UPDATE_REPO,
  PERIODIC_CHECK_INTERVAL_MS,
  compareSemver,
  createDesktopUpdaterController,
  formatUpdaterError,
  hasPackagedAppUpdateConfig,
  inspectGithubReleaseUpdateArtifacts,
  isMissingLatestMetadataError,
  isOfficialGithubReleaseUrl,
  normalizeSecureUpdateFeedUrl,
  parseGithubReleaseFallbackCandidate,
  sanitizeReleaseNotes,
};
