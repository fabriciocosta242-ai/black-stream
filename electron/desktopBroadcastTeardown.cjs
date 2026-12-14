'use strict';

/**
 * BLACK STREAM — Desktop Main-Process Broadcast Teardown Controller (Etapa 2 de 7)
 *
 * Eliminates "ghost streams" when a Desktop Windows user manually ends a live or
 * intentionally exits the app, without ever blocking app quit indefinitely or
 * interfering with minimize/close-to-tray behavior or temporary network reconnects.
 *
 * Lifecycle separation:
 *  A. Manual live end -> renderer triggers authenticated POST /end via main process + clears session.
 *  B. Intentional app exit -> before-quit intercepts once, sends async bounded POST /end, then quits.
 *  C. Close/minimize to tray -> NEVER triggers quit teardown; active live continues untouched.
 *  D. Temporary network disconnect -> active session stays registered; server TTL / 404 recovery preserved.
 *  E. Unexpected crash -> server heartbeat TTL cleans up naturally.
 */

const DEFAULT_END_TIMEOUT_MS = 2200;

function normalizeActiveSession(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const roomName = typeof raw.roomName === 'string' ? raw.roomName.trim() : '';
  const hostSecret = typeof raw.hostSecret === 'string' ? raw.hostSecret.trim() : '';
  if (!roomName || !hostSecret) return null;
  const streamMode = raw.streamMode === 'guest-private' ? 'guest-private' : 'friends';
  const guestSessionToken =
    typeof raw.guestSessionToken === 'string' && raw.guestSessionToken.trim()
      ? raw.guestSessionToken.trim()
      : null;
  const authToken =
    typeof raw.authToken === 'string' && raw.authToken.trim()
      ? raw.authToken.trim()
      : null;
  const endpointPath =
    streamMode === 'guest-private'
      ? `/api/guest/streams/${encodeURIComponent(roomName)}/end`
      : `/api/streams/${encodeURIComponent(roomName)}/end`;

  return {
    roomName,
    hostSecret,
    streamMode,
    endpointPath,
    guestSessionToken,
    authToken,
    registeredAt: Date.now(),
  };
}

function createDesktopBroadcastTeardown(deps) {
  const invokeApiFetch = deps && typeof deps.invokeApiFetch === 'function' ? deps.invokeApiFetch : null;
  const getApiBaseUrl = deps && typeof deps.getApiBaseUrl === 'function' ? deps.getApiBaseUrl : () => '';
  const recordDiagnostic = deps && typeof deps.recordDiagnostic === 'function' ? deps.recordDiagnostic : () => {};
  const timeoutMs =
    deps && typeof deps.timeoutMs === 'number' && deps.timeoutMs >= 300
      ? Math.min(5000, deps.timeoutMs)
      : DEFAULT_END_TIMEOUT_MS;

  let activeSession = null;
  const endedRoomNames = new Set();
  let quitFlushInFlight = false;
  let quitFlushCompleted = false;

  function setActiveSession(raw) {
    const normalized = normalizeActiveSession(raw);
    if (!normalized) {
      activeSession = null;
      return null;
    }
    endedRoomNames.delete(normalized.roomName);
    activeSession = normalized;
    quitFlushCompleted = false;
    return activeSession;
  }

  function clearActiveSession(roomName) {
    if (!activeSession) return;
    if (!roomName || activeSession.roomName === roomName) {
      activeSession = null;
    }
  }

  function getActiveSession() {
    return activeSession ? { ...activeSession } : null;
  }

  function hasEndedRoom(roomName) {
    return typeof roomName === 'string' && endedRoomNames.has(roomName);
  }

  async function dispatchEndOnce(session) {
    const apiBaseUrl = getApiBaseUrl();
    if (!invokeApiFetch || !apiBaseUrl) {
      return {
        ok: false,
        status: 0,
        error: 'Proxy de API Desktop indisponível para encerramento da transmissão.',
      };
    }

    const headers = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'BlackStream',
      'X-Host-Secret': session.hostSecret,
    };
    if (session.guestSessionToken) {
      headers['X-Guest-Stream-Session'] = session.guestSessionToken;
    }
    if (session.authToken) {
      headers.Authorization = `Bearer ${session.authToken}`;
    }

    const payload = {
      path: session.endpointPath,
      method: 'POST',
      headers,
      body: JSON.stringify({ hostSecret: session.hostSecret }),
    };

    let timer = null;
    try {
      const response = await Promise.race([
        invokeApiFetch(apiBaseUrl, payload),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`Timeout (${timeoutMs} ms) ao confirmar encerramento no servidor.`));
          }, timeoutMs);
        }),
      ]);
      const status = typeof response?.status === 'number' ? response.status : 0;
      const ok = Boolean(response?.ok) || status === 200 || status === 204 || status === 404 || status === 410;
      return {
        ok,
        status,
        error: ok ? null : `Servidor retornou HTTP ${status} ao encerrar transmissão.`,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function endSession(rawOverride, reason) {
    const target = normalizeActiveSession(rawOverride) || activeSession;
    if (!target) {
      return { ok: true, alreadyEnded: true, status: 200, error: null };
    }

    endedRoomNames.add(target.roomName);
    clearActiveSession(target.roomName);

    let result = await dispatchEndOnce(target);
    if (!result.ok && reason !== 'app-quit') {
      // One fast retry on manual stop in case of brief transient glitch
      result = await dispatchEndOnce(target);
    }

    recordDiagnostic('broadcast', 'desktop-main-end-stream', {
      roomName: target.roomName,
      streamMode: target.streamMode,
      reason: reason || 'manual',
      ok: result.ok,
      status: result.status,
      error: result.error,
    });

    return {
      ok: result.ok,
      alreadyEnded: false,
      status: result.status,
      error: result.error,
    };
  }

  /**
   * Async bounded hook for Electron `app.on('before-quit')`.
   * Returns true if it intercepted the quit event to finish async teardown.
   */
  function handleBeforeQuit(event, appLike) {
    if (!activeSession || quitFlushCompleted) {
      return false;
    }
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    if (quitFlushInFlight) {
      return true;
    }
    quitFlushInFlight = true;
    const sessionToClose = { ...activeSession };

    void endSession(sessionToClose, 'app-quit').finally(() => {
      quitFlushInFlight = false;
      quitFlushCompleted = true;
      if (appLike && typeof appLike.quit === 'function') {
        appLike.quit();
      }
    });
    return true;
  }

  return {
    setActiveSession,
    clearActiveSession,
    getActiveSession,
    hasEndedRoom,
    endSession,
    handleBeforeQuit,
  };
}

module.exports = {
  DEFAULT_END_TIMEOUT_MS,
  createDesktopBroadcastTeardown,
};
