import { isElectronDesktopEnvironment } from './platform';

export interface DocumentPiPWindowLike extends Window {
  document: Document;
  closed: boolean;
  close: () => void;
}

export interface BrowserOverlayCapabilities {
  isElectronDesktop: boolean;
  hasDocumentPiP: boolean;
  hasVideoPiP: boolean;
  preferredMiniBlackTier:
    | 'electron'
    | 'document-pip'
    | 'video-pip'
    | 'in-app';
  supportsFloatingControlsOutsideTab: boolean;
  capabilitySummary: string;
  unavailableDetails: string | null;
}

export function getDocumentPiPApi(): {
  requestWindow: (opts?: {
    width?: number;
    height?: number;
    disallowReturnToOpener?: boolean;
  }) => Promise<DocumentPiPWindowLike>;
} | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    documentPictureInPicture?: {
      requestWindow?: (opts?: {
        width?: number;
        height?: number;
        disallowReturnToOpener?: boolean;
      }) => Promise<DocumentPiPWindowLike>;
    };
  };
  if (typeof w.documentPictureInPicture?.requestWindow === 'function') {
    return {
      requestWindow: w.documentPictureInPicture.requestWindow.bind(
        w.documentPictureInPicture,
      ),
    };
  }
  return null;
}

export function detectBrowserOverlayCapabilities(): BrowserOverlayCapabilities {
  const isElectronDesktop =
    isElectronDesktopEnvironment() &&
    typeof window !== 'undefined' &&
    Boolean(window.blackStreamDesktop?.toggleElectronMiniBlack);

  const hasDocumentPiP = Boolean(getDocumentPiPApi());

  const hasVideoPiP =
    typeof document !== 'undefined' &&
    document.pictureInPictureEnabled !== false &&
    typeof HTMLVideoElement !== 'undefined' &&
    typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function';

  if (isElectronDesktop) {
    return {
      isElectronDesktop: true,
      hasDocumentPiP,
      hasVideoPiP,
      preferredMiniBlackTier: 'electron',
      supportsFloatingControlsOutsideTab: true,
      capabilitySummary:
        'Modo Desktop ativo: sobreposição externa com atalhos globais disponível.',
      unavailableDetails: null,
    };
  }

  if (hasDocumentPiP) {
    return {
      isElectronDesktop: false,
      hasDocumentPiP: true,
      hasVideoPiP,
      preferredMiniBlackTier: 'document-pip',
      supportsFloatingControlsOutsideTab: true,
      capabilitySummary:
        'Chrome Document Picture-in-Picture ativo: janela compacta do player com controles personalizados enquanto você navega em outras abas.',
      unavailableDetails: null,
    };
  }

  if (hasVideoPiP) {
    return {
      isElectronDesktop: false,
      hasDocumentPiP: false,
      hasVideoPiP: true,
      preferredMiniBlackTier: 'video-pip',
      supportsFloatingControlsOutsideTab: false,
      capabilitySummary:
        'Este navegador não possui Document Picture-in-Picture; usando Picture-in-Picture padrão de vídeo ou Mini Black na página.',
      unavailableDetails:
        'Controles personalizados dentro da janela flutuante externa (botão de voltar, qualidade e ocultar controles) exigem Google Chrome/Edge com Document Picture-in-Picture.',
    };
  }

  return {
    isElectronDesktop: false,
    hasDocumentPiP: false,
    hasVideoPiP: false,
    preferredMiniBlackTier: 'in-app',
    supportsFloatingControlsOutsideTab: false,
    capabilitySummary:
      'Picture-in-Picture externo indisponível neste navegador; usando Mini Black flutuante dentro da página.',
    unavailableDetails:
      'A janela flutuante fora da aba do navegador não é suportada neste navegador. O player e a transmissão continuam funcionando normalmente.',
  };
}

export function copyStylesIntoPiPWindow(targetDoc: Document): void {
  if (typeof document === 'undefined') return;
  try {
    const srcRoot = document.documentElement;
    const dstRoot = targetDoc.documentElement;
    dstRoot.className = srcRoot.className || 'dark';
    for (const attr of Array.from(srcRoot.attributes)) {
      if (attr.name.startsWith('data-bs-') || attr.name === 'data-density') {
        dstRoot.setAttribute(attr.name, attr.value);
      }
    }
    dstRoot.style.cssText = srcRoot.style.cssText;

    for (const styleSheet of Array.from(document.styleSheets)) {
      try {
        if (styleSheet.cssRules) {
          const styleEl = targetDoc.createElement('style');
          styleEl.textContent = Array.from(styleSheet.cssRules)
            .map((rule) => rule.cssText)
            .join('\n');
          targetDoc.head.appendChild(styleEl);
        }
      } catch {
        if (styleSheet.href) {
          const link = targetDoc.createElement('link');
          link.rel = 'stylesheet';
          link.href = styleSheet.href;
          targetDoc.head.appendChild(link);
        }
      }
    }
  } catch {
    // Ignore cross-origin stylesheet restrictions
  }
}
