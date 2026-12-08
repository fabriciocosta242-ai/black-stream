/**
 * BLACK STREAM — Safe Structured Diagnostics for Electron Desktop
 *
 * Records non-sensitive operational telemetry for Desktop OAuth, protocol focus,
 * and API proxy connectivity into an in-memory ring buffer and an optional
 * size-bounded local log file (`%APPDATA%/BLACK STREAM/logs/desktop-diagnostics.log`).
 *
 * SECURITY INVARIANT:
 * Never stores or writes passwords, JWT/access/refresh tokens, Cookie header
 * values, Set-Cookie values, host secrets, OAuth authorization codes, or
 * arbitrary query strings.
 */

const fs = require('node:fs');
const path = require('node:path');

const MAX_RECENT_EVENTS = 120;
const MAX_LOG_FILE_BYTES = 256 * 1024;

const SENSITIVE_KEY_PATTERN =
  /(token|secret|password|passwd|cookie|authorization|apikey|api_key|credential|private.?key|code_verifier|oauth.?code|^code$)/i;

const SAFE_COOKIE_NAME_KEYS = new Set([
  'activeCookieNames',
  'cookieNamesSent',
  'cookieNamesReceived',
]);

const JWT_LIKE_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const QUERY_SECRET_PATTERN =
  /([?&](?:code|token|access_token|refresh_token|p2pToken|secret|key|auth)=)[^&#\s]+/gi;

function sanitizeDiagnosticString(raw, maxLen = 220) {
  if (typeof raw !== 'string') return '';
  let clean = raw
    .replace(JWT_LIKE_PATTERN, '[REDACTED_JWT]')
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(QUERY_SECRET_PATTERN, '$1[REDACTED]')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
  if (clean.length > maxLen) {
    clean = `${clean.slice(0, maxLen)}…`;
  }
  return clean;
}

function sanitizeCookieNameList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const names = [];
  for (const item of rawList.slice(0, 24)) {
    if (typeof item !== 'string') continue;
    const nameOnly = item.split('=')[0].trim();
    if (/^[A-Za-z0-9._-]{1,64}$/.test(nameOnly)) {
      names.push(nameOnly);
    }
  }
  return names;
}

function sanitizeDiagnosticValue(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'boolean' || typeof value === 'number') {
    return Number.isFinite(value) || typeof value === 'boolean' ? value : null;
  }
  if (typeof value === 'string') {
    return sanitizeDiagnosticString(value);
  }
  if (depth >= 3) {
    return '[TRUNCATED]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, 24).map((item) => sanitizeDiagnosticValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (SAFE_COOKIE_NAME_KEYS.has(key)) {
        out[key] = sanitizeCookieNameList(val);
        continue;
      }
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        // Never persist raw values for sensitive-looking field names
        out[key] = typeof val === 'boolean' ? val : '[REDACTED]';
        continue;
      }
      out[key] = sanitizeDiagnosticValue(val, depth + 1);
    }
    return out;
  }
  return sanitizeDiagnosticString(String(value));
}

function extractSafeHostname(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.host.toLowerCase();
  } catch {
    return null;
  }
}

function stripQueryAndHash(rawPath) {
  if (typeof rawPath !== 'string') return '';
  const cutIdx = rawPath.search(/[?#]/);
  return (cutIdx >= 0 ? rawPath.slice(0, cutIdx) : rawPath).trim().slice(0, 160);
}

function createDesktopDiagnosticsLogger(options = {}) {
  const maxEvents =
    typeof options.maxEvents === 'number' && options.maxEvents > 0
      ? options.maxEvents
      : MAX_RECENT_EVENTS;
  const maxFileBytes =
    typeof options.maxFileBytes === 'number' && options.maxFileBytes >= 4096
      ? options.maxFileBytes
      : MAX_LOG_FILE_BYTES;

  let logFilePath =
    typeof options.logFilePath === 'string' && options.logFilePath.trim()
      ? path.resolve(options.logFilePath.trim())
      : null;

  const recentEvents = [];
  const state = {
    apiHost: extractSafeHostname(options.apiBaseUrl),
    apiConfigured: Boolean(extractSafeHostname(options.apiBaseUrl)),
    protocolRegistered: null,
    lastSessionSync: {
      state: 'unknown', // 'unknown' | 'synced' | 'failed' | 'cleared'
      status: null,
      errorCode: null,
      at: null,
    },
    lastOAuthReturn: {
      source: null,
      hasCode: false,
      hasError: false,
      focusResult: null,
      at: null,
    },
    lastAuthFailure: null,
  };

  function setLogFilePath(nextPath) {
    if (typeof nextPath === 'string' && nextPath.trim()) {
      logFilePath = path.resolve(nextPath.trim());
    }
  }

  function setApiBaseUrl(apiBaseUrl) {
    const host = extractSafeHostname(apiBaseUrl);
    state.apiHost = host;
    state.apiConfigured = Boolean(host);
  }

  function setProtocolRegistered(registered) {
    state.protocolRegistered = Boolean(registered);
  }

  function appendLineToFile(line) {
    if (!logFilePath) return;
    try {
      const dir = path.dirname(logFilePath);
      fs.mkdirSync(dir, { recursive: true });
      try {
        const stat = fs.statSync(logFilePath);
        if (stat.size >= maxFileBytes) {
          const rotatedPath = `${logFilePath}.prev`;
          try {
            fs.renameSync(logFilePath, rotatedPath);
          } catch {
            fs.truncateSync(logFilePath, 0);
          }
        }
      } catch {
        // File does not exist yet
      }
      fs.appendFileSync(logFilePath, `${line}\n`, 'utf8');
    } catch {
      // Never fail Desktop operation because of diagnostics disk I/O
    }
  }

  function record(category, eventName, details = {}) {
    const entry = {
      at: new Date().toISOString(),
      category: sanitizeDiagnosticString(String(category || 'desktop'), 40),
      event: sanitizeDiagnosticString(String(eventName || 'event'), 64),
      details: sanitizeDiagnosticValue(details || {}),
    };

    recentEvents.push(entry);
    if (recentEvents.length > maxEvents) {
      recentEvents.splice(0, recentEvents.length - maxEvents);
    }

    // Track summary indicators for quick inspection
    if (entry.category === 'api-proxy' || entry.category === 'api-protocol') {
      const pathname = entry.details.pathname;
      const status = typeof entry.details.status === 'number' ? entry.details.status : null;
      const errCode =
        typeof entry.details.authErrorCode === 'string' ? entry.details.authErrorCode : null;

      if (pathname === '/api/auth/session-sync') {
        const method = entry.details.method;
        if (method === 'DELETE') {
          state.lastSessionSync = {
            state: 'cleared',
            status,
            errorCode: null,
            at: entry.at,
          };
        } else {
          state.lastSessionSync = {
            state: entry.details.ok ? 'synced' : 'failed',
            status,
            errorCode: entry.details.ok ? null : errCode,
            at: entry.at,
          };
        }
      } else if (pathname === '/api/auth/logout' && entry.details.ok) {
        state.lastSessionSync = {
          state: 'cleared',
          status,
          errorCode: null,
          at: entry.at,
        };
      }

      if (status === 401 || status === 403 || status === 502 || status === 503) {
        state.lastAuthFailure = {
          pathname,
          method: entry.details.method || null,
          status,
          errorCode: errCode || entry.details.networkError || null,
          apiHost: entry.details.apiHost || state.apiHost,
          at: entry.at,
        };
      }
    } else if (entry.category === 'oauth') {
      if (entry.event === 'callback-received') {
        state.lastOAuthReturn = {
          ...state.lastOAuthReturn,
          source: entry.details.source || null,
          hasCode: Boolean(entry.details.hasCode),
          hasError: Boolean(entry.details.hasError),
          at: entry.at,
        };
      } else if (entry.event === 'window-focus') {
        state.lastOAuthReturn = {
          ...state.lastOAuthReturn,
          focusResult: entry.details.result || null,
          at: entry.at,
        };
      }
    }

    appendLineToFile(JSON.stringify(entry));
    return entry;
  }

  function getSnapshot(extra = {}) {
    return {
      apiHost: state.apiHost,
      apiConfigured: state.apiConfigured,
      protocolRegistered: state.protocolRegistered,
      lastSessionSync: { ...state.lastSessionSync },
      lastOAuthReturn: { ...state.lastOAuthReturn },
      lastAuthFailure: state.lastAuthFailure ? { ...state.lastAuthFailure } : null,
      logFilePath,
      recentEvents: recentEvents.slice(-50),
      ...sanitizeDiagnosticValue(extra),
    };
  }

  return {
    record,
    getSnapshot,
    setLogFilePath,
    setApiBaseUrl,
    setProtocolRegistered,
  };
}

module.exports = {
  MAX_LOG_FILE_BYTES,
  MAX_RECENT_EVENTS,
  createDesktopDiagnosticsLogger,
  extractSafeHostname,
  sanitizeDiagnosticString,
  sanitizeDiagnosticValue,
  stripQueryAndHash,
};
