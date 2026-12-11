/**
 * BLACK STREAM — Windows Per-App Smart Audio Mixer Engine (Etapa 6)
 *
 * Pure CommonJS module used by the Electron UtilityProcess worker
 * (`electron/windowsAudioWorker.cjs`) and directly unit-tested in Node.
 *
 * Architectural guarantees:
 * - Exclusive to Desktop Windows WASAPI Process Loopback (`VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK`).
 * - NEVER captures microphone (`eCapture`).
 * - NEVER silently falls back to system-wide loopback when per-process capture is unavailable.
 * - Normalizes every source stream to 48 kHz stereo Float32 PCM before mixing.
 * - Applies smooth soft-clipping prevention (`softLimitSample`) when combining multiple apps.
 * - Deduplicates PIDs/sessions so no application is captured twice.
 * - Supports live Mode A (exclusive window/app) and Mode B (full-screen per-app mixer).
 */

const TARGET_SAMPLE_RATE = 48000;
const TARGET_CHANNELS = 2;
const FRAME_SAMPLES_20MS = 960; // 48000 * 0.02
const FRAME_FLOATS_20MS = FRAME_SAMPLES_20MS * TARGET_CHANNELS;
const MAX_SOURCE_QUEUE_FLOATS = FRAME_FLOATS_20MS * 6; // ~120 ms anti-drift cap

const SHARED_PROCESS_EXECUTABLES = new Set([
  'chrome.exe',
  'msedge.exe',
  'firefox.exe',
  'brave.exe',
  'opera.exe',
  'opera_gx.exe',
  'vivaldi.exe',
  'arc.exe',
  'electron.exe',
  'discord.exe',
  'code.exe',
  'ms-teams.exe',
  'slack.exe',
  'steamwebhelper.exe',
  'applicationframehost.exe',
]);

function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function parseHwndFromSourceId(sourceId) {
  if (typeof sourceId !== 'string') return null;
  const trimmed = sourceId.trim();
  // Electron desktopCapturer window IDs on Windows follow: "window:<HWND>:<ordinal>"
  const match = /^window:(\d+|0x[0-9a-f]+):/i.exec(trimmed);
  if (!match) return null;
  const raw = match[1];
  const parsed = raw.toLowerCase().startsWith('0x')
    ? Number.parseInt(raw, 16)
    : Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

function cleanExecutableName(rawName) {
  if (typeof rawName !== 'string') return '';
  const trimmed = rawName.trim();
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]/);
  return (parts[parts.length - 1] || '').trim().toLowerCase();
}

function formatFriendlyAppName(processName, displayName) {
  const cleanDisplay = typeof displayName === 'string' ? displayName.trim() : '';
  if (cleanDisplay && !/^[a-z0-9_.-]+\.exe$/i.test(cleanDisplay)) {
    return cleanDisplay;
  }
  const exe = cleanExecutableName(processName || cleanDisplay);
  if (!exe) return 'Aplicativo';
  const base = exe.replace(/\.exe$/i, '').replace(/[_-]+/g, ' ').trim();
  if (!base) return exe;
  return base.charAt(0).toUpperCase() + base.slice(1);
}

function normalizeProcessKey(processName, pid) {
  const exe = cleanExecutableName(processName);
  if (exe) return exe;
  const numericPid = Number(pid);
  if (Number.isInteger(numericPid) && numericPid > 0) {
    return `pid:${numericPid}`;
  }
  return 'unknown';
}

function isSharedProcessExecutable(processName) {
  const exe = cleanExecutableName(processName);
  return Boolean(exe && SHARED_PROCESS_EXECUTABLES.has(exe));
}

function buildSharedProcessWarning(processName, displayName) {
  if (!isSharedProcessExecutable(processName)) return null;
  const label = formatFriendlyAppName(processName, displayName);
  return `${label} utiliza processo compartilhado entre múltiplas janelas/abas no Windows. A captura WASAPI isola o processo principal (${cleanExecutableName(processName)}), podendo incluir outras abas do mesmo aplicativo, mas mantendo outros programas (como Discord/jogos) fora do áudio.`;
}

function softLimitSample(sample) {
  if (!Number.isFinite(sample)) return 0;
  const abs = Math.abs(sample);
  if (abs <= 0.85) return sample;
  // Smooth hyperbolic tangent soft-knee above 0.85, ceiling at 0.995
  const sign = sample < 0 ? -1 : 1;
  const excess = (abs - 0.85) / 0.145;
  const limited = 0.85 + 0.145 * Math.tanh(excess);
  return sign * Math.min(0.995, limited);
}

function normalizePcmToStereo48k(
  inputFloat32,
  inputSampleRate = TARGET_SAMPLE_RATE,
  inputChannels = TARGET_CHANNELS,
) {
  if (!inputFloat32 || inputFloat32.length === 0) {
    return new Float32Array(0);
  }
  const srcRate =
    Number.isFinite(inputSampleRate) && inputSampleRate >= 8000
      ? Math.round(inputSampleRate)
      : TARGET_SAMPLE_RATE;
  const srcCh =
    Number.isFinite(inputChannels) && inputChannels >= 1
      ? Math.round(inputChannels)
      : TARGET_CHANNELS;

  const srcFrames = Math.floor(inputFloat32.length / srcCh);
  if (srcFrames <= 0) return new Float32Array(0);

  // Step 1: Channel conversion to interleaved stereo Float32
  let stereo;
  if (srcCh === 2) {
    stereo =
      inputFloat32.length === srcFrames * 2
        ? inputFloat32
        : inputFloat32.subarray(0, srcFrames * 2);
  } else if (srcCh === 1) {
    stereo = new Float32Array(srcFrames * 2);
    for (let i = 0; i < srcFrames; i += 1) {
      const s = inputFloat32[i];
      stereo[i * 2] = s;
      stereo[i * 2 + 1] = s;
    }
  } else {
    // Multichannel downmix (e.g., 5.1 / 7.1 -> stereo)
    stereo = new Float32Array(srcFrames * 2);
    for (let i = 0; i < srcFrames; i += 1) {
      const base = i * srcCh;
      let left = inputFloat32[base] || 0;
      let right = inputFloat32[base + 1] || 0;
      if (srcCh >= 3) {
        const center = (inputFloat32[base + 2] || 0) * 0.7071;
        left += center;
        right += center;
      }
      if (srcCh >= 6) {
        // Rear / surround channels (skipping LFE at index 3)
        left += (inputFloat32[base + 4] || 0) * 0.5;
        right += (inputFloat32[base + 5] || 0) * 0.5;
      }
      if (srcCh >= 8) {
        left += (inputFloat32[base + 6] || 0) * 0.5;
        right += (inputFloat32[base + 7] || 0) * 0.5;
      }
      stereo[i * 2] = softLimitSample(left);
      stereo[i * 2 + 1] = softLimitSample(right);
    }
  }

  // Step 2: Sample-rate conversion to 48 kHz via linear interpolation
  if (srcRate === TARGET_SAMPLE_RATE) {
    return stereo instanceof Float32Array ? new Float32Array(stereo) : Float32Array.from(stereo);
  }

  const ratio = srcRate / TARGET_SAMPLE_RATE;
  const outFrames = Math.max(1, Math.round(srcFrames / ratio));
  const output = new Float32Array(outFrames * 2);
  const maxSrcIdx = srcFrames - 1;

  for (let i = 0; i < outFrames; i += 1) {
    const srcPos = i * ratio;
    const idx0 = Math.min(maxSrcIdx, Math.floor(srcPos));
    const idx1 = Math.min(maxSrcIdx, idx0 + 1);
    const frac = srcPos - idx0;
    const inv = 1 - frac;

    output[i * 2] = stereo[idx0 * 2] * inv + stereo[idx1 * 2] * frac;
    output[i * 2 + 1] = stereo[idx0 * 2 + 1] * inv + stereo[idx1 * 2 + 1] * frac;
  }

  return output;
}

function deduplicateAudioSessions(rawSessions, selfPid = 0) {
  if (!Array.isArray(rawSessions)) return [];
  const byAppKey = new Map();

  for (const item of rawSessions) {
    if (!item || typeof item !== 'object') continue;
    const pid = Number(item.pid);
    if (!Number.isInteger(pid) || pid <= 4) continue;
    if (selfPid && pid === selfPid) continue;
    if (item.isSystemSounds) continue;

    const processName = cleanExecutableName(item.processName || '');
    const appKey = normalizeProcessKey(processName, pid);
    const displayName = formatFriendlyAppName(processName, item.displayName);
    const peakLevel = clampNumber(item.peakLevel, 0, 1, 0);
    const isPlaying = Boolean(item.state === 'active' || peakLevel > 0.002);
    const sharedProcess = isSharedProcessExecutable(processName);

    const existing = byAppKey.get(appKey);
    if (!existing) {
      byAppKey.set(appKey, {
        appKey,
        pid,
        pids: [pid],
        processName: processName || `pid-${pid}`,
        displayName,
        isPlaying,
        peakLevel,
        state: item.state || (isPlaying ? 'active' : 'inactive'),
        isSharedProcess: sharedProcess,
        sharedProcessWarning: buildSharedProcessWarning(processName, displayName),
      });
    } else {
      if (!existing.pids.includes(pid)) {
        existing.pids.push(pid);
      }
      if (peakLevel > existing.peakLevel) {
        existing.peakLevel = peakLevel;
        existing.pid = pid;
      }
      if (isPlaying) {
        existing.isPlaying = true;
        existing.state = 'active';
      }
      if (
        existing.displayName.toLowerCase() === existing.processName.toLowerCase() &&
        displayName.toLowerCase() !== processName.toLowerCase()
      ) {
        existing.displayName = displayName;
      }
    }
  }

  return Array.from(byAppKey.values()).sort((a, b) => {
    if (a.isPlaying !== b.isPlaying) return a.isPlaying ? -1 : 1;
    if (Math.abs(b.peakLevel - a.peakLevel) > 0.02) {
      return b.peakLevel - a.peakLevel;
    }
    return a.displayName.localeCompare(b.displayName, 'pt-BR');
  });
}

function classifyNativeCaptureError(rawError, appLabel) {
  const text = String(rawError || '').toLowerCase();
  const label = appLabel || 'o aplicativo selecionado';
  if (text.includes('access') || text.includes('denied') || text.includes('0x80070005')) {
    return {
      code: 'protected-process',
      notice: `Não foi possível capturar o áudio de ${label} (processo protegido, DRM ou executando como Administrador). O sistema NÃO aplicou fallback para o áudio geral do Windows.`,
    };
  }
  if (text.includes('not-supported') || text.includes('build') || text.includes('19041')) {
    return {
      code: 'unsupported-os',
      notice:
        'A captura de áudio exclusiva por aplicativo exige Windows 10 (build 19041 / 2004) ou Windows 11. O sistema NÃO aplicou fallback para o áudio geral.',
    };
  }
  if (text.includes('not-compiled') || text.includes('nao foi compilado') || text.includes('não foi compilado')) {
    return {
      code: 'native-module-missing',
      notice:
        'O módulo nativo WASAPI Process Loopback ainda não foi compilado nesta build do Windows. A transmissão segue sem áudio para evitar vazar Discord ou outros programas.',
    };
  }
  return {
    code: 'capture-failed',
    notice: `Falha ao isolar o áudio de ${label}: ${rawError || 'erro WASAPI desconhecido'}. Nenhum fallback de áudio global foi ativado.`,
  };
}

function createWindowsAudioMixerEngine(options = {}) {
  const selfPid = Number.isInteger(options.selfPid) ? options.selfPid : process.pid;
  const nativeAdapter = options.nativeAdapter || null;
  const onMixedPcm = typeof options.onMixedPcm === 'function' ? options.onMixedPcm : () => {};
  const onStateChange =
    typeof options.onStateChange === 'function' ? options.onStateChange : () => {};

  let mode = 'muted'; // 'muted' | 'app-exclusive' | 'screen-mixer'
  let status = 'idle'; // 'idle' | 'active' | 'waiting-audio' | 'process-exited' | 'unsupported' | 'error'
  let notice = null;
  let errorCode = null;
  let sharedProcessWarning = null;
  let targetApp = null;
  let availableApps = [];
  let sequence = 0;
  let mixTimer = null;
  let lastIncomingPcmAt = 0;
  let lastPartialFlushAt = 0;
  let pendingDeviceReconnect = false;

  // Map<appKey, { appKey, pid, pids, processName, displayName, enabled, muted, volume, status, peakLevel }>
  const mixerApps = new Map();

  // Map<pid, { captureId, pid, appKey, queue: number[], sampleRate, channels, framesReceived, lastAudioAt, peakLevel }>
  const activeCaptures = new Map();

  function getCapabilities() {
    if (!nativeAdapter || typeof nativeAdapter.getCapabilities !== 'function') {
      return {
        supported: false,
        platform: process.platform,
        nativeModuleLoaded: false,
        processLoopbackSupported: false,
        microphoneCaptureAllowed: false,
        systemLoopbackFallbackAllowed: false,
        windowsBuild: null,
        reason:
          process.platform !== 'win32'
            ? 'Captura WASAPI por aplicativo disponível apenas no Desktop Windows.'
            : 'Módulo nativo WASAPI Process Loopback não carregado neste ambiente.',
      };
    }

    const raw = nativeAdapter.getCapabilities();
    const supported = Boolean(raw && raw.supported && raw.processLoopbackSupported);
    return {
      supported,
      platform: raw?.platform || process.platform,
      nativeModuleLoaded: Boolean(raw?.nativeModuleLoaded ?? true),
      processLoopbackSupported: Boolean(raw?.processLoopbackSupported),
      microphoneCaptureAllowed: false,
      systemLoopbackFallbackAllowed: false,
      windowsBuild: typeof raw?.windowsBuild === 'number' ? raw.windowsBuild : null,
      reason: raw?.reason || null,
    };
  }

  function buildSnapshot() {
    const caps = getCapabilities();
    const selectedApps = Array.from(mixerApps.values()).map((entry) => ({
      appKey: entry.appKey,
      pid: entry.pid,
      pids: [...entry.pids],
      processName: entry.processName,
      displayName: entry.displayName,
      enabled: Boolean(entry.enabled),
      muted: Boolean(entry.muted),
      volume: entry.volume,
      status: entry.status,
      peakLevel: entry.peakLevel,
      isSharedProcess: isSharedProcessExecutable(entry.processName),
    }));

    return {
      mode,
      status,
      capabilities: caps,
      notice,
      errorCode,
      sharedProcessWarning,
      targetApp: targetApp ? { ...targetApp } : null,
      selectedApps,
      availableApps: availableApps.map((a) => ({ ...a, pids: [...a.pids] })),
      activeCapturePids: Array.from(activeCaptures.keys()),
      sampleRate: TARGET_SAMPLE_RATE,
      channels: TARGET_CHANNELS,
      allowSystemLoopbackFallback: false,
      capturesMicrophone: false,
    };
  }

  function emitState() {
    onStateChange(buildSnapshot());
  }

  function stopCaptureByPid(pid) {
    const rec = activeCaptures.get(pid);
    if (!rec) return;
    activeCaptures.delete(pid);
    try {
      if (nativeAdapter && typeof nativeAdapter.stopProcessCapture === 'function') {
        nativeAdapter.stopProcessCapture(rec.captureId);
      }
    } catch {
      // Ignore native teardown error
    }
  }

  function stopAllCapturesInternal() {
    for (const pid of Array.from(activeCaptures.keys())) {
      stopCaptureByPid(pid);
    }
    try {
      if (nativeAdapter && typeof nativeAdapter.stopAllCaptures === 'function') {
        nativeAdapter.stopAllCaptures();
      }
    } catch {
      // Ignore native teardown error
    }
  }

  function stopMixLoop() {
    if (mixTimer) {
      clearInterval(mixTimer);
      mixTimer = null;
    }
  }

  function getMaxActiveQueueFloats() {
    let maxLen = 0;
    for (const rec of activeCaptures.values()) {
      if (rec.queue.length > maxLen) {
        maxLen = rec.queue.length;
      }
    }
    return maxLen;
  }

  function drainReadyMixFrames(nowMs = Date.now()) {
    if (mode === 'muted' || activeCaptures.size === 0) {
      return [];
    }

    // On Windows, default Node timer resolution (~15.6 ms) causes setInterval(20)
    // to fire every ~31.25 ms. Draining all complete 20 ms frames currently queued
    // keeps output locked 1:1 to the real 48 kHz WASAPI clock with zero drift,
    // zero queue overflow drops, and zero silence gaps.
    const MAX_FRAMES_PER_TICK = 4;
    const emitted = [];
    let drainedCount = 0;

    while (
      drainedCount < MAX_FRAMES_PER_TICK &&
      getMaxActiveQueueFloats() >= FRAME_FLOATS_20MS
    ) {
      const pkt = flushMixTick();
      drainedCount += 1;
      if (pkt) {
        emitted.push(pkt);
      }
    }

    // Flush trailing partial samples (<20 ms) when source stops producing audio
    // so short sound effects are never stranded in the queue.
    if (
      drainedCount === 0 &&
      getMaxActiveQueueFloats() > 0 &&
      nowMs - lastIncomingPcmAt >= 20 &&
      nowMs - lastPartialFlushAt >= 20
    ) {
      lastPartialFlushAt = nowMs;
      const pkt = flushMixTick();
      if (pkt) {
        emitted.push(pkt);
      }
    }

    return emitted;
  }

  function startMixLoop() {
    if (mixTimer) return;
    mixTimer = setInterval(() => {
      drainReadyMixFrames();
    }, 10);
    if (typeof mixTimer.unref === 'function') {
      mixTimer.unref();
    }
  }

  function handleIncomingPcm(pid, rawSamples, sampleRate, channels) {
    const rec = activeCaptures.get(pid);
    if (!rec) return;

    const floatView =
      rawSamples instanceof Float32Array
        ? rawSamples
        : rawSamples instanceof ArrayBuffer
          ? new Float32Array(rawSamples)
          : ArrayBuffer.isView(rawSamples)
            ? new Float32Array(
                rawSamples.buffer,
                rawSamples.byteOffset,
                Math.floor(rawSamples.byteLength / 4),
              )
            : null;
    if (!floatView || floatView.length === 0) return;

    const normalized = normalizePcmToStereo48k(
      floatView,
      sampleRate || TARGET_SAMPLE_RATE,
      channels || TARGET_CHANNELS,
    );
    if (normalized.length === 0) return;

    let peak = 0;
    for (let i = 0; i < normalized.length; i += 1) {
      const a = Math.abs(normalized[i]);
      if (a > peak) peak = a;
      rec.queue.push(normalized[i]);
    }
    if (rec.queue.length > MAX_SOURCE_QUEUE_FLOATS) {
      rec.queue.splice(0, rec.queue.length - MAX_SOURCE_QUEUE_FLOATS);
    }
    lastIncomingPcmAt = Date.now();
    rec.framesReceived += normalized.length / 2;
    rec.peakLevel = Math.min(1, peak);
    if (peak > 0.001) {
      rec.lastAudioAt = lastIncomingPcmAt;
    }

    const appEntry = mixerApps.get(rec.appKey);
    if (appEntry) {
      appEntry.peakLevel = Math.max(appEntry.peakLevel * 0.6, rec.peakLevel);
      if (appEntry.status === 'waiting-audio' && peak > 0.001) {
        appEntry.status = 'capturing';
      }
    }
  }

  function handleNativeCaptureEvent(pid, evt) {
    const rec = activeCaptures.get(pid);
    const appKey = rec ? rec.appKey : null;
    const eventType = evt && typeof evt.type === 'string' ? evt.type : 'error';

    if (eventType === 'process-exited') {
      stopCaptureByPid(pid);
      if (appKey && mixerApps.has(appKey)) {
        const entry = mixerApps.get(appKey);
        entry.status = 'exited';
        entry.peakLevel = 0;
      }
      if (mode === 'app-exclusive' && targetApp && targetApp.pid === pid) {
        status = 'process-exited';
        notice = `${targetApp.displayName} foi encerrado. Se ele abrir novamente, o BLACK STREAM tentará reconectar o áudio automaticamente.`;
      }
      emitState();
      return;
    }

    if (eventType === 'device-invalidated') {
      stopCaptureByPid(pid);
      pendingDeviceReconnect = true;
      if (appKey && mixerApps.has(appKey)) {
        const entry = mixerApps.get(appKey);
        entry.status = 'reconnecting';
      }
      notice = 'Dispositivo de áudio do Windows alterado. Reconectando captura por aplicativo...';
      emitState();
      return;
    }

    if (eventType === 'error') {
      stopCaptureByPid(pid);
      const entry = appKey ? mixerApps.get(appKey) : null;
      const classified = classifyNativeCaptureError(
        evt?.message || evt?.error,
        entry?.displayName || targetApp?.displayName,
      );
      if (entry) {
        entry.status = 'error';
      }
      if (mode === 'app-exclusive') {
        status = 'error';
        errorCode = classified.code;
        notice = classified.notice;
      }
      emitState();
    }
  }

  function ensureCaptureForPid(pid, appKey, displayName) {
    if (!Number.isInteger(pid) || pid <= 4 || pid === selfPid) {
      return { ok: false, error: 'invalid-pid' };
    }
    if (activeCaptures.has(pid)) {
      // Zero duplication: already capturing this PID
      return { ok: true, alreadyActive: true };
    }
    if (!nativeAdapter || typeof nativeAdapter.startProcessCapture !== 'function') {
      return { ok: false, error: 'native-module-missing' };
    }

    try {
      const started = nativeAdapter.startProcessCapture({
        pid,
        includeProcessTree: true,
        onPcm: (pcm, sampleRate, channels) => {
          handleIncomingPcm(pid, pcm, sampleRate, channels);
        },
        onEvent: (evt) => {
          handleNativeCaptureEvent(pid, evt);
        },
      });

      if (!started || !started.ok) {
        const classified = classifyNativeCaptureError(
          started?.error || 'start-capture-failed',
          displayName,
        );
        return { ok: false, error: classified.code, notice: classified.notice };
      }

      activeCaptures.set(pid, {
        captureId: started.captureId,
        pid,
        appKey,
        queue: [],
        sampleRate: started.sampleRate || TARGET_SAMPLE_RATE,
        channels: started.channels || TARGET_CHANNELS,
        framesReceived: 0,
        lastAudioAt: 0,
        peakLevel: 0,
      });
      return { ok: true, captureId: started.captureId };
    } catch (err) {
      const classified = classifyNativeCaptureError(
        err instanceof Error ? err.message : String(err),
        displayName,
      );
      return { ok: false, error: classified.code, notice: classified.notice };
    }
  }

  function flushMixTick() {
    if (mode === 'muted' || activeCaptures.size === 0) {
      return null;
    }

    const mixed = new Float32Array(FRAME_FLOATS_20MS);
    let activeSourceCount = 0;

    for (const rec of activeCaptures.values()) {
      const appEntry = mixerApps.get(rec.appKey);
      // Enforce strict exclusion: only mix if entry is explicitly enabled and not muted
      const isAllowed =
        mode === 'app-exclusive'
          ? Boolean(targetApp && rec.appKey === targetApp.appKey && (!appEntry || !appEntry.muted))
          : Boolean(appEntry && appEntry.enabled && !appEntry.muted);

      const available = Math.min(rec.queue.length, FRAME_FLOATS_20MS);
      if (available === 0) continue;

      // Always drain the source queue so muted sources never build latency backlog
      const slice = rec.queue.splice(0, available);
      if (!isAllowed) continue;

      const gain = appEntry ? clampNumber(appEntry.volume, 0, 1.5, 1) : 1;
      if (gain <= 0.0001) continue;

      activeSourceCount += 1;
      for (let i = 0; i < available; i += 1) {
        mixed[i] += slice[i] * gain;
      }
    }

    if (activeSourceCount === 0) {
      return null;
    }

    let peakLeft = 0;
    let peakRight = 0;
    for (let i = 0; i < FRAME_FLOATS_20MS; i += 2) {
      const l = softLimitSample(mixed[i]);
      const r = softLimitSample(mixed[i + 1]);
      mixed[i] = l;
      mixed[i + 1] = r;
      if (Math.abs(l) > peakLeft) peakLeft = Math.abs(l);
      if (Math.abs(r) > peakRight) peakRight = Math.abs(r);
    }

    sequence += 1;
    const packet = {
      sequence,
      sampleRate: TARGET_SAMPLE_RATE,
      channels: TARGET_CHANNELS,
      frames: FRAME_SAMPLES_20MS,
      pcm: mixed,
      peakLeft,
      peakRight,
      activeSourceCount,
    };
    onMixedPcm(packet);
    return packet;
  }

  function listAudioApps() {
    if (!nativeAdapter || typeof nativeAdapter.listAudioSessions !== 'function') {
      availableApps = [];
      return [];
    }
    try {
      const raw = nativeAdapter.listAudioSessions();
      availableApps = deduplicateAudioSessions(raw, selfPid);
      return availableApps;
    } catch {
      return availableApps;
    }
  }

  function resolveWindowProcess(payload = {}) {
    const hwnd =
      Number.isInteger(payload.hwnd) && payload.hwnd > 0
        ? payload.hwnd
        : parseHwndFromSourceId(payload.sourceId);
    const sourceName = typeof payload.sourceName === 'string' ? payload.sourceName.trim() : '';
    const processHint =
      typeof payload.processHint === 'string' ? payload.processHint.trim().toLowerCase() : '';

    if (hwnd && nativeAdapter && typeof nativeAdapter.resolveWindowProcess === 'function') {
      try {
        const resolved = nativeAdapter.resolveWindowProcess(hwnd);
        if (resolved && resolved.ok && Number.isInteger(resolved.pid) && resolved.pid > 4) {
          const processName = cleanExecutableName(resolved.processName || '');
          const displayName = formatFriendlyAppName(
            processName,
            resolved.displayName || sourceName,
          );
          const appKey = normalizeProcessKey(processName, resolved.pid);
          return {
            ok: true,
            hwnd,
            pid: resolved.pid,
            processName: processName || `pid-${resolved.pid}`,
            displayName,
            appKey,
            isSharedProcess: isSharedProcessExecutable(processName),
            sharedProcessWarning: buildSharedProcessWarning(processName, displayName),
            resolvedBy: 'hwnd',
          };
        }
      } catch {
        // Continue to session matching fallback
      }
    }

    // Fallback: match against active Windows audio sessions by processHint or sourceName
    const sessions = listAudioApps();
    const loweredName = sourceName.toLowerCase();
    const matched = sessions.find((item) => {
      const exeBase = item.processName.replace(/\.exe$/i, '').toLowerCase();
      if (processHint && (item.processName.includes(processHint) || exeBase === processHint)) {
        return true;
      }
      if (
        loweredName &&
        (loweredName.includes(exeBase) ||
          loweredName.includes(item.displayName.toLowerCase()) ||
          item.displayName.toLowerCase().includes(loweredName))
      ) {
        return true;
      }
      return false;
    });

    if (matched) {
      return {
        ok: true,
        hwnd: hwnd || null,
        pid: matched.pid,
        processName: matched.processName,
        displayName: matched.displayName,
        appKey: matched.appKey,
        isSharedProcess: matched.isSharedProcess,
        sharedProcessWarning: matched.sharedProcessWarning,
        resolvedBy: 'audio-session-match',
      };
    }

    return {
      ok: false,
      hwnd: hwnd || null,
      pid: null,
      processName: processHint || null,
      displayName: sourceName || null,
      appKey: null,
      isSharedProcess: false,
      sharedProcessWarning: null,
      error: 'window-process-not-found',
    };
  }

  function reconcileScreenMixerCaptures() {
    const desiredPids = new Map(); // pid -> { appKey, displayName }
    for (const entry of mixerApps.values()) {
      if (!entry.enabled) {
        entry.status = 'excluded';
        entry.peakLevel = 0;
        continue;
      }
      const candidatePids =
        Array.isArray(entry.pids) && entry.pids.length > 0
          ? entry.pids
          : entry.pid
            ? [entry.pid]
            : [];
      if (candidatePids.length === 0) {
        entry.status = 'waiting-process';
        continue;
      }
      // Capture only the primary PID (with includeProcessTree: true) per app to prevent duplicate audio
      const primaryPid = candidatePids[0];
      desiredPids.set(primaryPid, {
        appKey: entry.appKey,
        displayName: entry.displayName,
      });
    }

    // Stop captures for any PID no longer selected
    for (const pid of Array.from(activeCaptures.keys())) {
      if (!desiredPids.has(pid)) {
        stopCaptureByPid(pid);
      }
    }

    // Start captures for newly selected PIDs
    let failedCount = 0;
    let lastErrorNotice = null;
    for (const [pid, meta] of desiredPids.entries()) {
      const entry = mixerApps.get(meta.appKey);
      const res = ensureCaptureForPid(pid, meta.appKey, meta.displayName);
      if (res.ok) {
        if (entry) {
          entry.status = entry.muted ? 'muted' : 'capturing';
        }
      } else {
        failedCount += 1;
        lastErrorNotice = res.notice || null;
        if (entry) {
          entry.status = 'error';
        }
      }
    }

    if (desiredPids.size === 0) {
      status = 'waiting-audio';
      notice =
        'Nenhum aplicativo selecionado no Mixer. Marque os aplicativos desejados abaixo para transmitir seus áudios (microfone e apps desmarcados permanecem fora).';
    } else if (activeCaptures.size === 0 && failedCount > 0) {
      status = 'error';
      notice =
        lastErrorNotice ||
        'Não foi possível iniciar a captura WASAPI para os aplicativos selecionados. Nenhum fallback de áudio global foi ativado.';
    } else {
      status = 'active';
      notice = lastErrorNotice || null;
    }
  }

  function startSession(config = {}) {
    stopAllCapturesInternal();
    stopMixLoop();
    mixerApps.clear();
    targetApp = null;
    notice = null;
    errorCode = null;
    sharedProcessWarning = null;

    const requestedMode =
      config.mode === 'app-exclusive' || config.mode === 'screen-mixer'
        ? config.mode
        : 'muted';

    mode = requestedMode;

    if (requestedMode === 'muted') {
      status = 'idle';
      emitState();
      return { ok: true, state: buildSnapshot() };
    }

    const caps = getCapabilities();
    if (!caps.supported) {
      status = 'unsupported';
      errorCode = caps.nativeModuleLoaded ? 'unsupported-os' : 'native-module-missing';
      notice =
        caps.reason ||
        'Captura de áudio por aplicativo indisponível neste ambiente. Nenhum fallback para áudio geral do sistema foi ativado.';
      emitState();
      return { ok: false, error: errorCode, state: buildSnapshot() };
    }

    listAudioApps();

    if (requestedMode === 'app-exclusive') {
      let resolved = null;
      if (Number.isInteger(config.pid) && config.pid > 4) {
        const processName = cleanExecutableName(config.processName || '');
        const displayName = formatFriendlyAppName(
          processName,
          config.displayName || config.sourceName,
        );
        resolved = {
          ok: true,
          pid: config.pid,
          processName: processName || `pid-${config.pid}`,
          displayName,
          appKey: normalizeProcessKey(processName, config.pid),
          isSharedProcess: isSharedProcessExecutable(processName),
          sharedProcessWarning: buildSharedProcessWarning(processName, displayName),
        };
      } else {
        resolved = resolveWindowProcess({
          hwnd: config.hwnd,
          sourceId: config.sourceId,
          sourceName: config.sourceName,
          processHint: config.processHint,
        });
      }

      if (!resolved || !resolved.ok || !resolved.pid) {
        status = 'error';
        errorCode = 'window-process-not-found';
        notice =
          'Não foi possível identificar o processo da janela selecionada para isolar o áudio. A transmissão seguirá sem áudio (nenhum fallback para áudio global do sistema).';
        emitState();
        return { ok: false, error: errorCode, state: buildSnapshot() };
      }

      if (resolved.pid === selfPid) {
        status = 'error';
        errorCode = 'self-process-blocked';
        notice = 'Não é possível capturar o áudio do próprio BLACK STREAM para evitar eco.';
        emitState();
        return { ok: false, error: errorCode, state: buildSnapshot() };
      }

      targetApp = {
        appKey: resolved.appKey,
        pid: resolved.pid,
        processName: resolved.processName,
        displayName: resolved.displayName,
        isSharedProcess: Boolean(resolved.isSharedProcess),
      };
      sharedProcessWarning = resolved.sharedProcessWarning || null;

      mixerApps.set(resolved.appKey, {
        appKey: resolved.appKey,
        pid: resolved.pid,
        pids: [resolved.pid],
        processName: resolved.processName,
        displayName: resolved.displayName,
        enabled: true,
        muted: Boolean(config.muted),
        volume: clampNumber(config.volume, 0, 1.5, 1),
        status: 'capturing',
        peakLevel: 0,
      });

      const cap = ensureCaptureForPid(
        resolved.pid,
        resolved.appKey,
        resolved.displayName,
      );
      if (!cap.ok) {
        status = 'error';
        errorCode = cap.error || 'capture-failed';
        notice = cap.notice || 'Falha ao iniciar captura WASAPI exclusiva do aplicativo.';
        const entry = mixerApps.get(resolved.appKey);
        if (entry) entry.status = 'error';
        emitState();
        return { ok: false, error: errorCode, state: buildSnapshot() };
      }

      status = 'active';
      if (!config.disableTimer) {
        startMixLoop();
      }
      emitState();
      return { ok: true, state: buildSnapshot() };
    }

    // Mode B: screen-mixer
    const initialList = Array.isArray(config.selectedApps) ? config.selectedApps : [];
    for (const rawItem of initialList) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const processName = cleanExecutableName(rawItem.processName || '');
      const liveMatch = availableApps.find(
        (a) =>
          (rawItem.appKey && a.appKey === rawItem.appKey) ||
          (processName && a.processName === processName) ||
          (Number.isInteger(rawItem.pid) && a.pids.includes(rawItem.pid)),
      );
      const pid = liveMatch?.pid || (Number.isInteger(rawItem.pid) ? rawItem.pid : null);
      const pids = liveMatch?.pids || (pid ? [pid] : []);
      const appKey =
        rawItem.appKey ||
        liveMatch?.appKey ||
        normalizeProcessKey(processName, pid);
      const displayName = formatFriendlyAppName(
        processName || liveMatch?.processName,
        rawItem.displayName || liveMatch?.displayName,
      );

      mixerApps.set(appKey, {
        appKey,
        pid,
        pids,
        processName: processName || liveMatch?.processName || appKey,
        displayName,
        enabled: rawItem.enabled !== false,
        muted: Boolean(rawItem.muted),
        volume: clampNumber(rawItem.volume, 0, 1.5, 1),
        status: rawItem.enabled === false ? 'excluded' : 'waiting-process',
        peakLevel: liveMatch?.peakLevel || 0,
      });
    }

    reconcileScreenMixerCaptures();
    if (!config.disableTimer) {
      startMixLoop();
    }
    emitState();
    return { ok: status !== 'error', state: buildSnapshot() };
  }

  function updateMixer(update = {}) {
    if (mode === 'app-exclusive' && targetApp) {
      const entry = mixerApps.get(targetApp.appKey);
      if (entry) {
        if (typeof update.muted === 'boolean') entry.muted = update.muted;
        if (typeof update.volume === 'number') {
          entry.volume = clampNumber(update.volume, 0, 1.5, entry.volume);
        }
        entry.status = entry.muted ? 'muted' : activeCaptures.size > 0 ? 'capturing' : entry.status;
      }
      emitState();
      return { ok: true, state: buildSnapshot() };
    }

    if (mode !== 'screen-mixer') {
      return { ok: false, error: 'not-in-mixer-mode', state: buildSnapshot() };
    }

    const appsPatch = Array.isArray(update.apps) ? update.apps : [];
    for (const rawItem of appsPatch) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const processName = cleanExecutableName(rawItem.processName || '');
      const liveMatch = availableApps.find(
        (a) =>
          (rawItem.appKey && a.appKey === rawItem.appKey) ||
          (processName && a.processName === processName) ||
          (Number.isInteger(rawItem.pid) && a.pids.includes(rawItem.pid)),
      );
      const pid = liveMatch?.pid || (Number.isInteger(rawItem.pid) ? rawItem.pid : null);
      const pids = liveMatch?.pids || (pid ? [pid] : []);
      const appKey =
        rawItem.appKey ||
        liveMatch?.appKey ||
        normalizeProcessKey(processName, pid);
      const existing = mixerApps.get(appKey);

      if (existing) {
        if (typeof rawItem.enabled === 'boolean') existing.enabled = rawItem.enabled;
        if (typeof rawItem.muted === 'boolean') existing.muted = rawItem.muted;
        if (typeof rawItem.volume === 'number') {
          existing.volume = clampNumber(rawItem.volume, 0, 1.5, existing.volume);
        }
        if (pid) existing.pid = pid;
        if (pids.length > 0) existing.pids = pids;
      } else {
        mixerApps.set(appKey, {
          appKey,
          pid,
          pids,
          processName: processName || liveMatch?.processName || appKey,
          displayName: formatFriendlyAppName(
            processName || liveMatch?.processName,
            rawItem.displayName || liveMatch?.displayName,
          ),
          enabled: rawItem.enabled !== false,
          muted: Boolean(rawItem.muted),
          volume: clampNumber(rawItem.volume, 0, 1.5, 1),
          status: rawItem.enabled === false ? 'excluded' : 'waiting-process',
          peakLevel: liveMatch?.peakLevel || 0,
        });
      }
    }

    reconcileScreenMixerCaptures();
    emitState();
    return { ok: true, state: buildSnapshot() };
  }

  function refreshSessionsAndReconcile() {
    const current = listAudioApps();

    // Auto-reattach Mode A target if it restarted with a new PID or after a Windows audio device change
    if (mode === 'app-exclusive' && targetApp && activeCaptures.size === 0) {
      const respawned = current.find(
        (a) =>
          a.appKey === targetApp.appKey ||
          a.processName === targetApp.processName,
      );
      const retryPid =
        respawned && respawned.pid !== selfPid
          ? respawned.pid
          : pendingDeviceReconnect && targetApp.pid && targetApp.pid !== selfPid
            ? targetApp.pid
            : null;
      if (retryPid) {
        targetApp.pid = retryPid;
        const entry = mixerApps.get(targetApp.appKey);
        if (entry) {
          entry.pid = retryPid;
          entry.pids = respawned ? [...respawned.pids] : [retryPid];
        }
        const cap = ensureCaptureForPid(
          retryPid,
          targetApp.appKey,
          targetApp.displayName,
        );
        if (cap.ok) {
          pendingDeviceReconnect = false;
          status = 'active';
          errorCode = null;
          notice = null;
          if (entry) entry.status = entry.muted ? 'muted' : 'capturing';
        }
      }
    }

    // Auto-reattach Mode B enabled apps that restarted or opened after session start
    if (mode === 'screen-mixer') {
      for (const entry of mixerApps.values()) {
        const match = current.find(
          (a) => a.appKey === entry.appKey || a.processName === entry.processName,
        );
        if (match) {
          entry.pid = match.pid;
          entry.pids = [...match.pids];
          entry.peakLevel = match.peakLevel;
        } else if (entry.enabled && !activeCaptures.has(entry.pid)) {
          entry.status = 'exited';
          entry.peakLevel = 0;
        }
      }
      reconcileScreenMixerCaptures();
    }

    emitState();
    return current;
  }

  function stopSession() {
    stopMixLoop();
    stopAllCapturesInternal();
    mixerApps.clear();
    targetApp = null;
    mode = 'muted';
    status = 'idle';
    notice = null;
    errorCode = null;
    sharedProcessWarning = null;
    emitState();
    return { ok: true, state: buildSnapshot() };
  }

  return {
    getCapabilities,
    listAudioApps,
    resolveWindowProcess,
    startSession,
    updateMixer,
    refreshSessionsAndReconcile,
    stopSession,
    flushMixTick,
    drainReadyMixFrames,
    getState: buildSnapshot,
  };
}

module.exports = {
  TARGET_SAMPLE_RATE,
  TARGET_CHANNELS,
  FRAME_SAMPLES_20MS,
  FRAME_FLOATS_20MS,
  SHARED_PROCESS_EXECUTABLES,
  parseHwndFromSourceId,
  cleanExecutableName,
  formatFriendlyAppName,
  normalizeProcessKey,
  isSharedProcessExecutable,
  buildSharedProcessWarning,
  softLimitSample,
  normalizePcmToStereo48k,
  deduplicateAudioSessions,
  classifyNativeCaptureError,
  createWindowsAudioMixerEngine,
};
