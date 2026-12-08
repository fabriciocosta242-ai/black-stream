/**
 * BLACK STREAM — RFC 8252 Loopback HTTP Callback Server for Desktop OAuth
 *
 * Runs strictly on 127.0.0.1 inside the Electron main process while a Desktop
 * Google OAuth login is in progress. Receives the PKCE `code` (or OAuth error)
 * directly from the system browser, delivers the payload to Electron main,
 * triggers foreground restoration, provides both a local `/auth/focus` wake
 * endpoint and a `blackstream://app/auth/focus` protocol return button (never
 * relying solely on `window.close()`), and stays alive during a grace window
 * so the user can reliably return to the Desktop app.
 */

const http = require('node:http');
const { DESKTOP_OAUTH_FOCUS_URL } = require('./runtimeConfig.cjs');

const DEFAULT_LOOPBACK_HOST = '127.0.0.1';
const DEFAULT_CALLBACK_PATH = '/auth/callback';
const DEFAULT_FOCUS_PATH = '/auth/focus';
const DEFAULT_PREFERRED_PORTS = [43821, 43822, 43823, 43824, 43825, 0];
const DEFAULT_TIMEOUT_MS = 3 * 60 * 1000;
const DEFAULT_POST_CALLBACK_GRACE_MS = 30 * 1000;

function escapeHtml(raw) {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildLoopbackResultHtml({ ok, title, message, detail, focusUrl = DESKTOP_OAUTH_FOCUS_URL }) {
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  const safeDetail = detail ? `<p class="detail">${escapeHtml(detail)}</p>` : '';
  const safeFocusUrl = escapeHtml(focusUrl);
  const accent = ok ? '#22c55e' : '#ef4444';
  const badge = ok ? 'AUTENTICAÇÃO CONCLUÍDA' : 'ERRO NO LOGIN';

  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>BLACK STREAM — ${safeTitle}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: radial-gradient(circle at top, #18090c 0%, #060608 62%);
      color: #f4f4f5;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      padding: 24px;
    }
    main {
      width: 100%;
      max-width: 480px;
      padding: 28px 26px;
      border-radius: 16px;
      background: rgba(12, 12, 16, 0.94);
      border: 1px solid rgba(255, 255, 255, 0.1);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
      text-align: center;
    }
    .brand {
      font-size: 13px;
      font-weight: 800;
      letter-spacing: 0.22em;
      color: #ef4444;
      margin-bottom: 14px;
    }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 6px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: ${accent};
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid ${accent}55;
      margin-bottom: 14px;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 20px;
      line-height: 1.3;
      color: #ffffff;
    }
    p {
      margin: 0 0 14px;
      font-size: 14px;
      line-height: 1.55;
      color: #a1a1aa;
    }
    .detail {
      font-size: 12px;
      color: #d4d4d8;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-radius: 8px;
      padding: 10px 12px;
      word-break: break-word;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      justify-content: center;
      margin-top: 14px;
    }
    .btn-primary {
      display: inline-block;
      text-decoration: none;
      border: 1px solid rgba(239, 68, 68, 0.55);
      background: #dc2626;
      color: #ffffff;
      font-size: 13px;
      font-weight: 600;
      padding: 10px 18px;
      border-radius: 8px;
      cursor: pointer;
    }
    .btn-primary:hover { background: #b91c1c; }
    .btn-secondary {
      appearance: none;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(255, 255, 255, 0.06);
      color: #e4e4e7;
      font-size: 13px;
      font-weight: 600;
      padding: 10px 16px;
      border-radius: 8px;
      cursor: pointer;
    }
    .btn-secondary:hover { background: rgba(255, 255, 255, 0.12); }
    .hint {
      margin-top: 14px;
      margin-bottom: 0;
      font-size: 12px;
      color: #71717a;
    }
  </style>
</head>
<body>
  <main>
    <div class="brand">BLACK STREAM DESKTOP</div>
    <div class="badge">${badge}</div>
    <h1>${safeTitle}</h1>
    <p>${safeMessage}</p>
    ${safeDetail}
    <div class="actions">
      <a class="btn-primary" id="return-app-btn" href="${safeFocusUrl}">Voltar para o BLACK STREAM</a>
      <button class="btn-secondary" id="close-tab-btn" type="button">Fechar esta aba</button>
    </div>
    <p class="hint" id="return-hint">Se o navegador não fechar esta aba automaticamente, clique em "Voltar para o BLACK STREAM" ou feche a aba manualmente.</p>
  </main>
  <script>
    (function () {
      var returnBtn = document.getElementById('return-app-btn');
      var closeBtn = document.getElementById('close-tab-btn');
      var hintEl = document.getElementById('return-hint');
      function pingLocalFocus() {
        try {
          if (typeof fetch === 'function') {
            fetch('${DEFAULT_FOCUS_PATH}', { method: 'GET', cache: 'no-store', keepalive: true }).catch(function () {});
          }
        } catch (e) {}
      }
      if (returnBtn) {
        returnBtn.addEventListener('click', function () {
          pingLocalFocus();
        });
      }
      if (closeBtn) {
        closeBtn.addEventListener('click', function () {
          pingLocalFocus();
          try { window.close(); } catch (e) {}
          if (hintEl) {
            hintEl.textContent = 'O aplicativo BLACK STREAM já recebeu seu login. Caso o navegador bloqueie o fechamento automático, basta fechar esta aba.';
          }
        });
      }
      ${
        ok
          ? `pingLocalFocus();
      try {
        setTimeout(function () {
          try { window.close(); } catch (e) {}
        }, 1200);
      } catch (e) {}`
          : ''
      }
    })();
  </script>
</body>
</html>`;
}

function sendHtmlResponse(res, statusCode, html) {
  res.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    Pragma: 'no-cache',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
  });
  res.end(html);
}

function sendJsonResponse(res, statusCode, body) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    Pragma: 'no-cache',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

function listenOnPort(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      const addr = server.address();
      if (!addr || typeof addr !== 'object' || typeof addr.port !== 'number') {
        reject(new Error('Não foi possível obter a porta local de callback OAuth.'));
        return;
      }
      resolve(addr.port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, DEFAULT_LOOPBACK_HOST);
  });
}

function createDesktopOAuthLoopbackController(options = {}) {
  const onCallback =
    typeof options.onCallback === 'function' ? options.onCallback : () => {};
  const onFocusRequest =
    typeof options.onFocusRequest === 'function' ? options.onFocusRequest : () => {};
  const onDiagnostic =
    typeof options.onDiagnostic === 'function' ? options.onDiagnostic : () => {};
  const preferredPorts =
    Array.isArray(options.preferredPorts) && options.preferredPorts.length > 0
      ? options.preferredPorts
      : DEFAULT_PREFERRED_PORTS;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const postCallbackGraceMs =
    typeof options.postCallbackGraceMs === 'number' && options.postCallbackGraceMs >= 0
      ? options.postCallbackGraceMs
      : DEFAULT_POST_CALLBACK_GRACE_MS;

  let activeServer = null;
  let activePort = null;
  let activeTimer = null;
  let graceTimer = null;
  let callbackDelivered = false;

  function stopSession() {
    if (activeTimer) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    if (graceTimer) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
    const serverToClose = activeServer;
    activeServer = null;
    activePort = null;
    if (serverToClose) {
      try {
        serverToClose.close();
      } catch {
        // Ignore close failure during teardown
      }
    }
  }

  function schedulePostCallbackShutdown(server) {
    if (graceTimer) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
    graceTimer = setTimeout(() => {
      graceTimer = null;
      if (activeServer === server) {
        onDiagnostic('loopback-grace-expired', { port: activePort });
        stopSession();
      }
    }, postCallbackGraceMs);
    if (typeof graceTimer.unref === 'function') {
      graceTimer.unref();
    }
  }

  async function startSession() {
    stopSession();
    callbackDelivered = false;

    const server = http.createServer((req, res) => {
      const method = String(req.method || 'GET').toUpperCase();
      if (method !== 'GET') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      let parsedUrl;
      try {
        parsedUrl = new URL(
          req.url || '/',
          `http://${DEFAULT_LOOPBACK_HOST}:${activePort || 80}`,
        );
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      const cleanPath = parsedUrl.pathname.replace(/\/+$/, '') || '/';
      if (cleanPath === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (cleanPath === DEFAULT_FOCUS_PATH) {
        try {
          onFocusRequest({ source: 'loopback-focus' });
        } catch {
          // Never crash loopback focus endpoint
        }
        onDiagnostic('loopback-focus-hit', { port: activePort });
        sendJsonResponse(res, 200, { ok: true, focused: true });
        return;
      }

      if (cleanPath !== DEFAULT_CALLBACK_PATH && cleanPath !== '/') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const code = (parsedUrl.searchParams.get('code') || '').trim().slice(0, 2048);
      const flowId = (parsedUrl.searchParams.get('sb_flow_id') || '')
        .trim()
        .slice(0, 256);
      const error = (parsedUrl.searchParams.get('error') || '')
        .trim()
        .slice(0, 256);
      const errorDescription = (
        parsedUrl.searchParams.get('error_description') || ''
      )
        .trim()
        .slice(0, 512);

      if (!code && !error) {
        sendHtmlResponse(
          res,
          400,
          buildLoopbackResultHtml({
            ok: false,
            title: 'Retorno de autenticação incompleto',
            message:
              'Nenhum código de verificação foi recebido do navegador. Volte ao BLACK STREAM Desktop e tente entrar com Google novamente.',
          }),
        );
        return;
      }

      if (error) {
        sendHtmlResponse(
          res,
          200,
          buildLoopbackResultHtml({
            ok: false,
            title: 'Não foi possível concluir o login com Google',
            message:
              'Retorne ao aplicativo BLACK STREAM Desktop para visualizar os detalhes e tentar novamente.',
            detail: errorDescription || error,
          }),
        );
      } else {
        sendHtmlResponse(
          res,
          200,
          buildLoopbackResultHtml({
            ok: true,
            title: 'Login com Google concluído!',
            message:
              'O aplicativo BLACK STREAM Desktop recebeu sua autenticação com segurança. Clique em "Voltar para o BLACK STREAM" abaixo caso o aplicativo não apareça automaticamente em primeiro plano.',
          }),
        );
      }

      if (!callbackDelivered) {
        callbackDelivered = true;
        onDiagnostic('callback-received', {
          source: 'loopback',
          port: activePort,
          hasCode: Boolean(code),
          hasError: Boolean(error),
          errorCode: error || null,
        });
        try {
          onCallback({
            code,
            flowId,
            error,
            errorDescription,
            source: 'loopback',
          });
        } catch {
          // Never crash loopback HTTP handler
        }
        // Keep loopback server alive during grace window so /auth/focus and
        // browser return interactions remain responsive until flow finishes.
        schedulePostCallbackShutdown(server);
      } else {
        try {
          onFocusRequest({ source: 'loopback-callback-refresh' });
        } catch {
          // ignore
        }
      }
    });

    let boundPort = null;
    let lastError = null;
    for (const candidatePort of preferredPorts) {
      try {
        boundPort = await listenOnPort(server, candidatePort);
        break;
      } catch (err) {
        lastError = err;
      }
    }

    if (boundPort === null) {
      try {
        server.close();
      } catch {
        // ignore
      }
      onDiagnostic('loopback-bind-failed', {
        error: lastError instanceof Error ? lastError.message : 'bind-failed',
      });
      return {
        ok: false,
        redirectTo: null,
        port: null,
        error:
          lastError instanceof Error
            ? lastError.message
            : 'Não foi possível abrir a porta local de retorno OAuth.',
      };
    }

    activeServer = server;
    activePort = boundPort;
    activeTimer = setTimeout(() => {
      if (activeServer === server) {
        onDiagnostic('loopback-session-timeout', { port: activePort });
        stopSession();
      }
    }, timeoutMs);
    if (typeof activeTimer.unref === 'function') {
      activeTimer.unref();
    }

    onDiagnostic('loopback-started', { port: boundPort });
    return {
      ok: true,
      port: boundPort,
      redirectTo: `http://${DEFAULT_LOOPBACK_HOST}:${boundPort}${DEFAULT_CALLBACK_PATH}`,
    };
  }

  function getActiveRedirectTo() {
    if (!activeServer || !activePort) return null;
    return `http://${DEFAULT_LOOPBACK_HOST}:${activePort}${DEFAULT_CALLBACK_PATH}`;
  }

  return {
    startSession,
    stopSession,
    getActiveRedirectTo,
  };
}

module.exports = {
  DEFAULT_CALLBACK_PATH,
  DEFAULT_FOCUS_PATH,
  DEFAULT_LOOPBACK_HOST,
  DEFAULT_POST_CALLBACK_GRACE_MS,
  DEFAULT_PREFERRED_PORTS,
  buildLoopbackResultHtml,
  createDesktopOAuthLoopbackController,
};
