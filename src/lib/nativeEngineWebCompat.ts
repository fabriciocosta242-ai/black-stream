/**
 * BLACK STREAM 1.0.6 — Site / Web & Mobile Web Compatibility Layer for BLACK ENGINE NATIVE
 *
 * Pure browser-safe TypeScript helpers (zero Node.js / Electron imports) that ensure
 * standard Desktop browsers (Edge, Chrome, Firefox, Safari) and Mobile Web browsers
 * cleanly receive and play standard H.264 WebRTC streams originated from the experimental
 * Windows native libdatachannel engine, while preserving conventional WebRTC broadcasts.
 */

export const NATIVE_WEB_TEST_MODE_STORAGE_KEY = 'blackstream:experimental-native-web-test-mode';

export interface WebNativePlaybackCapabilities {
  isMobileViewport: boolean;
  supportsWebRtc: boolean;
  supportsH264Receive: boolean;
  supportsRequestVideoFrameCallback: boolean;
  testModeEnabled: boolean;
  recommendedNotes: string[];
}

export function isNativeWebTestModeEnabled(
  searchStr?: string,
  storage?: Pick<Storage, 'getItem'> | null,
): boolean {
  const query = typeof searchStr === 'string'
    ? searchStr
    : (typeof window !== 'undefined' ? window.location.search : '');
  if (query) {
    try {
      const params = new URLSearchParams(query);
      const qVal = params.get('blackEngineTest') || params.get('nativeTest');
      if (qVal === '1' || qVal === 'true') return true;
      if (qVal === '0' || qVal === 'false') return false;
    } catch {
      // Ignore malformed query string
    }
  }
  const store = storage !== undefined
    ? storage
    : (typeof window !== 'undefined' ? window.localStorage : null);
  try {
    return store?.getItem(NATIVE_WEB_TEST_MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setNativeWebTestModeEnabled(
  enabled: boolean,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): boolean {
  const store = storage !== undefined
    ? storage
    : (typeof window !== 'undefined' ? window.localStorage : null);
  try {
    if (!store) return enabled;
    if (enabled) {
      store.setItem(NATIVE_WEB_TEST_MODE_STORAGE_KEY, '1');
    } else {
      store.removeItem(NATIVE_WEB_TEST_MODE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota errors
  }
  return enabled;
}

/**
 * Normalizes an incoming ICE candidate init payload so standard browsers (Chrome/Edge/Safari/Mobile)
 * reliably accept candidates emitted by libdatachannel (which may include a leading "a=" prefix).
 */
export function normalizeNativeIceCandidateForBrowser(
  raw: RTCIceCandidateInit | null | undefined,
): RTCIceCandidateInit | null {
  if (!raw || typeof raw !== 'object') return null;
  const candStr = typeof raw.candidate === 'string' ? raw.candidate.trim() : '';
  const cleaned = candStr.startsWith('a=') ? candStr.slice(2).trim() : candStr;
  if (!cleaned) return null;

  const hasExplicitMid = typeof raw.sdpMid === 'string' && raw.sdpMid.trim().length > 0;
  const hasExplicitMLine =
    typeof raw.sdpMLineIndex === 'number' &&
    Number.isInteger(raw.sdpMLineIndex) &&
    raw.sdpMLineIndex >= 0;

  let resolvedMid: string | undefined = hasExplicitMid ? raw.sdpMid!.trim() : undefined;
  let resolvedMLine: number | undefined = hasExplicitMLine ? raw.sdpMLineIndex! : undefined;

  if (resolvedMid !== undefined && resolvedMLine === undefined) {
    if (/^\d+$/.test(resolvedMid)) {
      resolvedMLine = Number.parseInt(resolvedMid, 10);
    }
  } else if (resolvedMid === undefined && resolvedMLine === undefined) {
    resolvedMid = '0';
    resolvedMLine = 0;
  }

  const out: RTCIceCandidateInit = {
    candidate: cleaned,
  };
  if (resolvedMid !== undefined) {
    out.sdpMid = resolvedMid;
  }
  if (resolvedMLine !== undefined) {
    out.sdpMLineIndex = resolvedMLine;
  }
  if (raw.usernameFragment !== undefined) {
    out.usernameFragment = raw.usernameFragment;
  }
  return out;
}

/**
 * Inspects standard browser WebRTC & H.264 playback readiness without requiring any plugin.
 */
export function probeWebNativePlaybackCapabilities(): WebNativePlaybackCapabilities {
  const hasWindow = typeof window !== 'undefined';
  const isMobileViewport = hasWindow
    ? (window.innerWidth <= 768 || /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || ''))
    : false;
  const supportsWebRtc = hasWindow && typeof window.RTCPeerConnection === 'function';

  let supportsH264Receive = supportsWebRtc;
  if (hasWindow && typeof RTCRtpReceiver !== 'undefined' && typeof RTCRtpReceiver.getCapabilities === 'function') {
    try {
      const caps = RTCRtpReceiver.getCapabilities('video');
      if (caps && Array.isArray(caps.codecs) && caps.codecs.length > 0) {
        supportsH264Receive = caps.codecs.some((c) => /video\/h264/i.test(String(c.mimeType || '')));
      }
    } catch {
      // Preserve optimistic fallback when RTCRtpReceiver.getCapabilities is restricted
    }
  }

  let supportsRequestVideoFrameCallback = false;
  if (typeof HTMLVideoElement !== 'undefined' && HTMLVideoElement.prototype) {
    supportsRequestVideoFrameCallback =
      typeof (HTMLVideoElement.prototype as unknown as { requestVideoFrameCallback?: unknown })
        .requestVideoFrameCallback === 'function';
  }

  const recommendedNotes: string[] = [];
  if (!supportsH264Receive) {
    recommendedNotes.push('Codec H.264 não anunciado em RTCRtpReceiver; use navegador moderno com decodificação H.264.');
  }
  if (!supportsRequestVideoFrameCallback) {
    recommendedNotes.push('requestVideoFrameCallback indisponível; telemetria de FPS apresentado usará estimativa alternativa.');
  }
  if (isMobileViewport) {
    recommendedNotes.push('Mobile Web detectado: vídeo nativo usa H.264 padrão (playsinline/autoplay muted inicial).');
  }

  return {
    isMobileViewport,
    supportsWebRtc,
    supportsH264Receive,
    supportsRequestVideoFrameCallback,
    testModeEnabled: isNativeWebTestModeEnabled(),
    recommendedNotes,
  };
}
