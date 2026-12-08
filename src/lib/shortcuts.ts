export type ShortcutCategoryId =
  | 'player'
  | 'transmissao'
  | 'navegacao'
  | 'personalizacao'
  | 'acessibilidade';

export type ShortcutActionId =
  // Player
  | 'miniBlackToggle'
  | 'miniBlackReturn'
  | 'playerPlayPause'
  | 'playerMuteToggle'
  | 'playerTheaterToggle'
  | 'playerFullscreenToggle'
  | 'playerControlsToggle'
  | 'playerReconnect'
  // Transmissão
  | 'broadcastPanelToggle'
  | 'floatingPanelToggle'
  | 'broadcastStart'
  | 'broadcastStopRequest'
  | 'broadcastSelectSource'
  | 'broadcastSwitchSource'
  | 'broadcastAudioToggle'
  // Navegação
  | 'navHome'
  | 'navStreams'
  | 'navPersonalization'
  | 'navAccount'
  | 'navSettings'
  | 'sidebarToggle'
  // Personalização
  | 'playerScaleUp'
  | 'playerScaleDown'
  // Acessibilidade
  | 'playerViewReset'
  | 'uiDensityToggle'
  | 'reducedMotionToggle';

export interface ShortcutBinding {
  code: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  label: string;
  enabled: boolean;
}

export type ShortcutMap = Record<ShortcutActionId, ShortcutBinding>;

export interface ShortcutActionDefinition {
  id: ShortcutActionId;
  category: ShortcutCategoryId;
  label: string;
  description: string;
  defaultBinding: ShortcutBinding;
  supportsGlobalDesktop: boolean;
  desktopOnly?: boolean;
  desktopScopeNote: string;
  browserScopeNote: string;
}

export interface ShortcutCategoryMeta {
  id: ShortcutCategoryId;
  label: string;
  description: string;
}

export interface ShortcutRegistrationStatus {
  id: ShortcutActionId;
  accelerator: string;
  ok: boolean;
  error?: string;
}

export const SHORTCUT_CATEGORIES: ShortcutCategoryMeta[] = [
  {
    id: 'player',
    label: 'Player',
    description:
      'Controle o Mini Black, áudio, reprodução, tela cheia, modo teatro e reconexão segura.',
  },
  {
    id: 'transmissao',
    label: 'Transmissão',
    description:
      'Inicie, encerre com confirmação, troque fontes e silencie o áudio enviado durante a live.',
  },
  {
    id: 'navegacao',
    label: 'Navegação',
    description:
      'Alterne rapidamente entre Início, Transmissões, Personalização, Perfil, Configurações e menu lateral.',
  },
  {
    id: 'personalizacao',
    label: 'Personalização',
    description:
      'Ajuste rapidamente o tamanho do palco do player durante a exibição.',
  },
  {
    id: 'acessibilidade',
    label: 'Acessibilidade',
    description:
      'Restaure a visualização padrão do player, ajuste densidade visual e controle animações.',
  },
];

export const SHORTCUT_STORAGE_KEY = 'black_stream_shortcuts_v1';
const LEGACY_OVERLAY_KEY = 'black_stream_overlay_hotkey_v1';
const LEGACY_MINI_BLACK_KEY = 'black_stream_mini_black_hotkey_v1';

const MODIFIER_ONLY_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'ShiftLeft',
  'ShiftRight',
  'MetaLeft',
  'MetaRight',
]);

const ALWAYS_BLOCKED_KEYS = new Set([
  'Escape',
  'Tab',
  'Enter',
  ' ',
  'Spacebar',
  'Backspace',
  'Delete',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'ContextMenu',
  'PrintScreen',
  'Pause',
]);

const SPECIAL_KEY_LABELS: Record<string, string> = {
  ArrowUp: 'Seta Cima',
  ArrowDown: 'Seta Baixo',
  ArrowLeft: 'Seta Esquerda',
  ArrowRight: 'Seta Direita',
  Equal: '=',
  Minus: '-',
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Backslash: '\\',
};

const SPECIAL_ELECTRON_KEYS: Record<string, string> = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Equal: '=',
  Minus: '-',
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Backslash: '\\',
};

function createDefaultBinding(
  code: string,
  key: string,
  modifiers: { ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean } = {},
): ShortcutBinding {
  const binding: ShortcutBinding = {
    code,
    key,
    ctrlKey: Boolean(modifiers.ctrlKey),
    altKey: Boolean(modifiers.altKey),
    shiftKey: Boolean(modifiers.shiftKey),
    label: '',
    enabled: true,
  };
  binding.label = formatShortcutBindingLabel(binding);
  return binding;
}

export const SHORTCUT_DEFINITIONS: ShortcutActionDefinition[] = [
  // ================= PLAYER =================
  {
    id: 'miniBlackToggle',
    category: 'player',
    label: 'Abrir ou fechar o Mini Black',
    description:
      'Alterna o player compacto flutuante sem interromper áudio ou conexão WebRTC.',
    defaultBinding: createDefaultBinding('KeyI', 'i'),
    supportsGlobalDesktop: true,
    desktopScopeNote:
      'No app por padrão (combine com Alt/Ctrl ou F1–F11 para usar globalmente)',
    browserScopeNote: 'Somente com a aba/Mini Black em foco no navegador',
  },
  {
    id: 'miniBlackReturn',
    category: 'player',
    label: 'Voltar do Mini Black para o player normal',
    description:
      'Sai do Mini Black e restaura o player principal preservando a transmissão ao vivo.',
    defaultBinding: createDefaultBinding('KeyI', 'i', { shiftKey: true }),
    supportsGlobalDesktop: true,
    desktopScopeNote:
      'No app por padrão (combine com Alt/Ctrl ou F1–F11 para usar globalmente)',
    browserScopeNote: 'Somente com a aba/Mini Black em foco no navegador',
  },
  {
    id: 'playerPlayPause',
    category: 'player',
    label: 'Pausar ou continuar a reprodução',
    description:
      'Pausa ou retoma a reprodução local do player sem desconectar da sala.',
    defaultBinding: createDefaultBinding('KeyP', 'p'),
    supportsGlobalDesktop: true,
    desktopScopeNote:
      'No app por padrão (combine com Alt/Ctrl ou F1–F11 para usar globalmente)',
    browserScopeNote: 'Somente com a janela do navegador em foco',
  },
  {
    id: 'playerMuteToggle',
    category: 'player',
    label: 'Ativar ou desativar o áudio do player',
    description:
      'Silencia ou ativa o áudio local da transmissão assistida (e desbloqueia som se necessário).',
    defaultBinding: createDefaultBinding('KeyM', 'm'),
    supportsGlobalDesktop: true,
    desktopScopeNote:
      'No app por padrão (combine com Alt/Ctrl ou F1–F11 para usar globalmente)',
    browserScopeNote: 'Somente com a aba em foco no navegador',
  },
  {
    id: 'playerTheaterToggle',
    category: 'player',
    label: 'Ativar ou desativar o modo teatro',
    description:
      'Expande a área do player para largura ampla dentro da janela do BLACK STREAM.',
    defaultBinding: createDefaultBinding('KeyT', 't'),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo quando a janela do player está aberta',
    browserScopeNote: 'Somente com a aba do player em foco',
  },
  {
    id: 'playerFullscreenToggle',
    category: 'player',
    label: 'Ativar ou sair da tela cheia',
    description:
      'Alterna o player entre tela cheia e visualização padrão na página.',
    defaultBinding: createDefaultBinding('KeyF', 'f'),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo com a janela do player em foco',
    browserScopeNote: 'Somente com a aba do player em foco',
  },
  {
    id: 'playerControlsToggle',
    category: 'player',
    label: 'Mostrar ou ocultar os controles do player',
    description:
      'Oculta ou exibe barras extras e estatísticas ao redor do vídeo para visualização limpa.',
    defaultBinding: createDefaultBinding('KeyH', 'h'),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo quando a janela do player está aberta',
    browserScopeNote: 'Somente com a aba do player em foco',
  },
  {
    id: 'playerReconnect',
    category: 'player',
    label: 'Reconectar à transmissão',
    description:
      'Atualiza a conexão da sala e os fluxos de vídeo/áudio com segurança quando necessário.',
    defaultBinding: createDefaultBinding('KeyR', 'r', { altKey: true }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo na tela do player quando conectado',
    browserScopeNote: 'Somente na aba do player em foco',
  },

  // ================= TRANSMISSÃO =================
  {
    id: 'floatingPanelToggle',
    category: 'transmissao',
    label: 'Abrir ou fechar o Mini Painel flutuante (F10)',
    description:
      'Abre ou fecha o Mini Painel flutuante global sobre jogos e outros aplicativos no Windows.',
    defaultBinding: createDefaultBinding('F10', 'F10'),
    supportsGlobalDesktop: true,
    desktopOnly: true,
    desktopScopeNote: 'Global no Desktop Windows (sobre jogos sem roubar foco)',
    browserScopeNote: 'Exclusivo do aplicativo Windows',
  },
  {
    id: 'broadcastPanelToggle',
    category: 'transmissao',
    label: 'Abrir ou fechar o painel de transmissão',
    description:
      'Alterna a barra de controles ao vivo ou abre a central de transmissão.',
    defaultBinding: createDefaultBinding('F9', 'F9'),
    supportsGlobalDesktop: true,
    desktopScopeNote: 'Global no Desktop (funciona em segundo plano)',
    browserScopeNote: 'Somente com a aba em foco no navegador',
  },
  {
    id: 'broadcastStart',
    category: 'transmissao',
    label: 'Iniciar transmissão',
    description:
      'Abre a central de transmissão ou inicia a live com a prévia selecionada.',
    defaultBinding: createDefaultBinding('KeyB', 'b', {
      ctrlKey: true,
      shiftKey: true,
    }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo dentro do aplicativo',
    browserScopeNote: 'Somente com a aba em foco no navegador',
  },
  {
    id: 'broadcastStopRequest',
    category: 'transmissao',
    label: 'Encerrar transmissão (com confirmação)',
    description:
      'Abre a janela de confirmação para encerrar a transmissão com segurança, sem fechar por acidente.',
    defaultBinding: createDefaultBinding('KeyE', 'e', {
      ctrlKey: true,
      shiftKey: true,
    }),
    supportsGlobalDesktop: true,
    desktopScopeNote: 'Global no Desktop (solicita confirmação)',
    browserScopeNote: 'Somente com a aba em foco no navegador',
  },
  {
    id: 'broadcastSelectSource',
    category: 'transmissao',
    label: 'Abrir seleção de tela, janela ou aplicativo',
    description:
      'Abre o seletor de tela, janela ou guia para prévia ou transmissão.',
    defaultBinding: createDefaultBinding('KeyS', 's', {
      ctrlKey: true,
      shiftKey: true,
    }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo na tela de transmissão',
    browserScopeNote: 'Somente na aba de transmissão em foco',
  },
  {
    id: 'broadcastSwitchSource',
    category: 'transmissao',
    label: 'Alternar fonte de captura ao vivo',
    description:
      'Permite trocar a janela ou tela capturada sem desconectar os espectadores da sala.',
    defaultBinding: createDefaultBinding('KeyS', 's', { altKey: true }),
    supportsGlobalDesktop: true,
    desktopScopeNote: 'Global no Desktop durante transmissão ao vivo',
    browserScopeNote: 'Somente na aba de transmissão em foco',
  },
  {
    id: 'broadcastAudioToggle',
    category: 'transmissao',
    label: 'Ativar ou desativar áudio da transmissão',
    description:
      'Silencia ou ativa o áudio enviado aos espectadores (quando há faixa de áudio capturada).',
    defaultBinding: createDefaultBinding('KeyM', 'm', {
      ctrlKey: true,
      shiftKey: true,
    }),
    supportsGlobalDesktop: true,
    desktopScopeNote: 'Global no Desktop (funciona sobre jogos)',
    browserScopeNote: 'Somente com a aba em foco no navegador',
  },

  // ================= NAVEGAÇÃO =================
  {
    id: 'navHome',
    category: 'navegacao',
    label: 'Ir para Início',
    description: 'Abre a tela inicial do BLACK STREAM.',
    defaultBinding: createDefaultBinding('Digit1', '1', { altKey: true }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo dentro da janela do BLACK STREAM',
    browserScopeNote: 'Somente com a aba em foco no navegador',
  },
  {
    id: 'navStreams',
    category: 'navegacao',
    label: 'Abrir Transmissões',
    description: 'Exibe a lista de transmissões ao vivo disponíveis.',
    defaultBinding: createDefaultBinding('Digit2', '2', { altKey: true }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo dentro da janela do BLACK STREAM',
    browserScopeNote: 'Somente com a aba em foco no navegador',
  },
  {
    id: 'navPersonalization',
    category: 'navegacao',
    label: 'Abrir Personalização',
    description: 'Abre o editor visual de cores, estilos e efeitos do aplicativo.',
    defaultBinding: createDefaultBinding('Digit3', '3', { altKey: true }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo dentro da janela do BLACK STREAM',
    browserScopeNote: 'Somente com a aba em foco no navegador',
  },
  {
    id: 'navAccount',
    category: 'navegacao',
    label: 'Abrir Perfil',
    description: 'Abre seu perfil, amigos, chat ou criação de conta.',
    defaultBinding: createDefaultBinding('Digit4', '4', { altKey: true }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo dentro da janela do BLACK STREAM',
    browserScopeNote: 'Somente com a aba em foco no navegador',
  },
  {
    id: 'navSettings',
    category: 'navegacao',
    label: 'Abrir Configurações',
    description: 'Abre configurações de hardware, Black Boost e atalhos.',
    defaultBinding: createDefaultBinding('Digit5', '5', { altKey: true }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo dentro da janela do BLACK STREAM',
    browserScopeNote: 'Somente com a aba em foco no navegador',
  },
  {
    id: 'sidebarToggle',
    category: 'navegacao',
    label: 'Abrir ou fechar o painel lateral',
    description: 'Recolhe ou expande a barra lateral de navegação principal.',
    defaultBinding: createDefaultBinding('KeyB', 'b', { altKey: true }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo dentro da janela do BLACK STREAM',
    browserScopeNote: 'Somente com a aba em foco no navegador',
  },

  // ================= PERSONALIZAÇÃO =================
  {
    id: 'playerScaleUp',
    category: 'personalizacao',
    label: 'Aumentar o tamanho do player',
    description: 'Amplia a largura do palco do player em degraus suaves.',
    defaultBinding: createDefaultBinding('ArrowUp', 'ArrowUp', { altKey: true }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo durante a visualização da transmissão',
    browserScopeNote: 'Somente na aba do player em foco',
  },
  {
    id: 'playerScaleDown',
    category: 'personalizacao',
    label: 'Diminuir o tamanho do player',
    description: 'Reduz a largura do palco do player para visualização compacta.',
    defaultBinding: createDefaultBinding('ArrowDown', 'ArrowDown', {
      altKey: true,
    }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo durante a visualização da transmissão',
    browserScopeNote: 'Somente na aba do player em foco',
  },

  // ================= ACESSIBILIDADE =================
  {
    id: 'playerViewReset',
    category: 'acessibilidade',
    label: 'Restaurar visualização padrão do player',
    description:
      'Restaura tamanho 100%, exibe controles, sai do modo teatro, tela cheia e Mini Black.',
    defaultBinding: createDefaultBinding('Digit0', '0', { altKey: true }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo durante a visualização da transmissão',
    browserScopeNote: 'Somente na aba do player em foco',
  },
  {
    id: 'uiDensityToggle',
    category: 'acessibilidade',
    label: 'Alternar densidade da interface',
    description:
      'Alterna entre espaçamento confortável e compacto em todo o BLACK STREAM.',
    defaultBinding: createDefaultBinding('KeyD', 'd', { altKey: true }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo dentro da janela do BLACK STREAM',
    browserScopeNote: 'Somente com a aba em foco no navegador',
  },
  {
    id: 'reducedMotionToggle',
    category: 'acessibilidade',
    label: 'Ativar ou desativar animações visuais',
    description:
      'Liga ou desliga animações contínuas para maior conforto visual e acessibilidade.',
    defaultBinding: createDefaultBinding('KeyM', 'm', {
      altKey: true,
      shiftKey: true,
    }),
    supportsGlobalDesktop: false,
    desktopScopeNote: 'Ativo dentro da janela do BLACK STREAM',
    browserScopeNote: 'Somente com a aba em foco no navegador',
  },
];

export const SHORTCUT_DEFINITION_BY_ID: Record<
  ShortcutActionId,
  ShortcutActionDefinition
> = SHORTCUT_DEFINITIONS.reduce(
  (acc, def) => {
    acc[def.id] = def;
    return acc;
  },
  {} as Record<ShortcutActionId, ShortcutActionDefinition>,
);

export function formatShortcutBindingLabel(
  cfg: Pick<
    ShortcutBinding,
    'ctrlKey' | 'altKey' | 'shiftKey' | 'key' | 'code'
  >,
): string {
  const parts: string[] = [];
  if (cfg.ctrlKey) parts.push('Ctrl');
  if (cfg.altKey) parts.push('Alt');
  if (cfg.shiftKey) parts.push('Shift');

  let mainKey = cfg.key;
  if (/^F\d{1,2}$/i.test(cfg.code)) {
    mainKey = cfg.code.toUpperCase();
  } else if (cfg.code.startsWith('Key') && cfg.code.length === 4) {
    mainKey = cfg.code.slice(3).toUpperCase();
  } else if (cfg.code.startsWith('Digit') && cfg.code.length === 6) {
    mainKey = cfg.code.slice(5);
  } else if (cfg.code.startsWith('Numpad') && cfg.code.length === 7) {
    mainKey = `Num${cfg.code.slice(6)}`;
  } else if (SPECIAL_KEY_LABELS[cfg.code]) {
    mainKey = SPECIAL_KEY_LABELS[cfg.code];
  } else if (SPECIAL_KEY_LABELS[cfg.key]) {
    mainKey = SPECIAL_KEY_LABELS[cfg.key];
  } else if (mainKey === ' ') {
    mainKey = 'Espaço';
  } else if (mainKey.length === 1) {
    mainKey = mainKey.toUpperCase();
  }

  parts.push(mainKey);
  return parts.join('+');
}

export function toElectronAcceleratorFromBinding(
  cfg: Pick<
    ShortcutBinding,
    'ctrlKey' | 'altKey' | 'shiftKey' | 'key' | 'code'
  >,
): string {
  const parts: string[] = [];
  if (cfg.ctrlKey) parts.push('CommandOrControl');
  if (cfg.altKey) parts.push('Alt');
  if (cfg.shiftKey) parts.push('Shift');

  let mainKey = cfg.key;
  if (/^F\d{1,2}$/i.test(cfg.code)) {
    mainKey = cfg.code.toUpperCase();
  } else if (cfg.code.startsWith('Key') && cfg.code.length === 4) {
    mainKey = cfg.code.slice(3).toUpperCase();
  } else if (cfg.code.startsWith('Digit') && cfg.code.length === 6) {
    mainKey = cfg.code.slice(5);
  } else if (SPECIAL_ELECTRON_KEYS[cfg.code]) {
    mainKey = SPECIAL_ELECTRON_KEYS[cfg.code];
  } else if (SPECIAL_ELECTRON_KEYS[cfg.key]) {
    mainKey = SPECIAL_ELECTRON_KEYS[cfg.key];
  } else if (mainKey === ' ') {
    mainKey = 'Space';
  } else if (mainKey.length === 1) {
    mainKey = mainKey.toUpperCase();
  }

  parts.push(mainKey);
  return parts.join('+');
}

export function isDangerousSystemShortcut(
  binding: Pick<
    ShortcutBinding,
    'ctrlKey' | 'altKey' | 'shiftKey' | 'code' | 'key'
  >,
): { dangerous: boolean; reason?: string } {
  const code = binding.code.toUpperCase();
  const key = binding.key.toUpperCase();
  const ctrl = Boolean(binding.ctrlKey);
  const alt = Boolean(binding.altKey);
  const shift = Boolean(binding.shiftKey);

  // Critical OS / browser shortcuts that must never be overridden
  if (alt && !ctrl && (code === 'F4' || key === 'F4')) {
    return {
      dangerous: true,
      reason: 'Alt+F4 é reservado pelo sistema para fechar janelas.',
    };
  }
  if (alt && (code === 'TAB' || key === 'TAB')) {
    return {
      dangerous: true,
      reason: 'Alt+Tab é reservado pelo sistema operacional.',
    };
  }
  if (ctrl && !alt && (code === 'KEYW' || key === 'W')) {
    return {
      dangerous: true,
      reason:
        'Ctrl+W (ou Ctrl+Shift+W) é reservado pelo navegador para fechar a guia/janela.',
    };
  }
  if (ctrl && !alt && (code === 'KEYQ' || key === 'Q')) {
    return {
      dangerous: true,
      reason:
        'Ctrl+Q (ou Ctrl+Shift+Q) é reservado pelo sistema/navegador para encerrar o programa.',
    };
  }
  if (ctrl && !alt && (code === 'KEYT' || key === 'T')) {
    return {
      dangerous: true,
      reason: 'Ctrl+T é reservado pelo navegador para abrir uma nova guia.',
    };
  }
  if (ctrl && !alt && (code === 'KEYN' || key === 'N')) {
    return {
      dangerous: true,
      reason: 'Ctrl+N é reservado pelo navegador para abrir uma nova janela.',
    };
  }
  if (ctrl && !alt && (code === 'KEYR' || key === 'R')) {
    return {
      dangerous: true,
      reason:
        'Ctrl+R recarrega a página e derrubaria a transmissão/visualização ao vivo.',
    };
  }
  if (!ctrl && !alt && !shift && (code === 'F5' || key === 'F5')) {
    return {
      dangerous: true,
      reason:
        'F5 recarrega a página e pode interromper uma transmissão ao vivo.',
    };
  }
  if (ctrl && (code === 'F4' || key === 'F4')) {
    return {
      dangerous: true,
      reason: 'Ctrl+F4 é reservado para fechar guias do navegador.',
    };
  }
  if (!ctrl && !alt && !shift && (code === 'F12' || key === 'F12')) {
    return {
      dangerous: true,
      reason: 'F12 é reservado às ferramentas de desenvolvedor.',
    };
  }

  return { dangerous: false };
}

export interface ShortcutCaptureError {
  ok: false;
  error: string;
}

export interface ShortcutCaptureSuccess {
  ok: true;
  binding: ShortcutBinding;
}

export type ShortcutCaptureResult =
  | ShortcutCaptureSuccess
  | ShortcutCaptureError;

export function buildShortcutBindingFromEvent(
  e: KeyboardEvent,
  options?: { requireModifierOrFunctionKey?: boolean },
): ShortcutCaptureResult {
  if (MODIFIER_ONLY_CODES.has(e.code)) {
    return {
      ok: false,
      error: 'Pressione também uma tecla principal junto com o modificador.',
    };
  }
  if (e.metaKey) {
    return {
      ok: false,
      error:
        'Combinações com a tecla Windows/Command não são permitidas para evitar conflitos com o sistema.',
    };
  }
  if (ALWAYS_BLOCKED_KEYS.has(e.key) || ALWAYS_BLOCKED_KEYS.has(e.code)) {
    return {
      ok: false,
      error:
        'Esta tecla de sistema/edição não pode ser usada como atalho. Escolha letra, número, seta ou F1–F11.',
    };
  }

  const isFunctionKey = /^F([1-9]|1[0-2])$/i.test(e.code) || /^F([1-9]|1[0-2])$/i.test(e.key);
  const isArrowKey = /^Arrow(Up|Down|Left|Right)$/.test(e.code);
  const isSimpleAlphaNum =
    (e.code.startsWith('Key') && e.code.length === 4) ||
    (e.code.startsWith('Digit') && e.code.length === 6) ||
    /^[a-zA-Z0-9]$/.test(e.key);
  const isAllowedPunctuation = Boolean(SPECIAL_KEY_LABELS[e.code]);
  const hasPrimaryMod = Boolean(e.ctrlKey || e.altKey);

  if (options?.requireModifierOrFunctionKey && !isFunctionKey && !hasPrimaryMod) {
    return {
      ok: false,
      error:
        'Este atalho funciona melhor como tecla de função (F1–F11) ou combinação com Ctrl/Alt.',
    };
  }

  if (isArrowKey && !hasPrimaryMod) {
    return {
      ok: false,
      error:
        'Use Alt ou Ctrl junto com as setas para não interferir na rolagem da página.',
    };
  }

  if (
    !isFunctionKey &&
    !isSimpleAlphaNum &&
    !isArrowKey &&
    !isAllowedPunctuation
  ) {
    return {
      ok: false,
      error:
        'Tecla não suportada. Use letras, números, F1–F11 ou combinações com Ctrl, Alt e Shift.',
    };
  }

  const normalized: ShortcutBinding = {
    code: e.code || e.key,
    key: e.key.length === 1 ? e.key.toLowerCase() : e.key,
    ctrlKey: Boolean(e.ctrlKey),
    altKey: Boolean(e.altKey),
    shiftKey: Boolean(e.shiftKey),
    label: '',
    enabled: true,
  };
  normalized.label = formatShortcutBindingLabel(normalized);

  const danger = isDangerousSystemShortcut(normalized);
  if (danger.dangerous) {
    return {
      ok: false,
      error: danger.reason || 'Combinação reservada pelo sistema operacional.',
    };
  }

  return { ok: true, binding: normalized };
}

export function bindingsEqual(
  a: Pick<
    ShortcutBinding,
    'ctrlKey' | 'altKey' | 'shiftKey' | 'code' | 'key'
  >,
  b: Pick<
    ShortcutBinding,
    'ctrlKey' | 'altKey' | 'shiftKey' | 'code' | 'key'
  >,
): boolean {
  if (
    Boolean(a.ctrlKey) !== Boolean(b.ctrlKey) ||
    Boolean(a.altKey) !== Boolean(b.altKey) ||
    Boolean(a.shiftKey) !== Boolean(b.shiftKey)
  ) {
    return false;
  }
  if (a.code && b.code && a.code.toLowerCase() === b.code.toLowerCase()) {
    return true;
  }
  return Boolean(a.key && b.key && a.key.toLowerCase() === b.key.toLowerCase());
}

export function bindingsConflict(
  a: Pick<
    ShortcutBinding,
    'ctrlKey' | 'altKey' | 'shiftKey' | 'code' | 'key' | 'enabled'
  >,
  b: Pick<
    ShortcutBinding,
    'ctrlKey' | 'altKey' | 'shiftKey' | 'code' | 'key' | 'enabled'
  >,
): boolean {
  if (!a.enabled || !b.enabled) return false;
  return bindingsEqual(a, b);
}

export function findShortcutConflict(
  candidate: ShortcutBinding,
  map: ShortcutMap,
  excludeActionId?: ShortcutActionId,
): ShortcutActionDefinition | null {
  if (!candidate.enabled) return null;
  for (const def of SHORTCUT_DEFINITIONS) {
    if (def.id === excludeActionId) continue;
    const existing = map[def.id];
    if (existing && bindingsConflict(candidate, existing)) {
      return def;
    }
  }
  return null;
}

export function matchesShortcutBinding(
  e: KeyboardEvent,
  binding: ShortcutBinding | null | undefined,
): boolean {
  if (!binding || !binding.enabled) return false;
  if (e.repeat) return false;
  if (e.metaKey) return false;
  if (
    Boolean(e.ctrlKey) !== Boolean(binding.ctrlKey) ||
    Boolean(e.altKey) !== Boolean(binding.altKey) ||
    Boolean(e.shiftKey) !== Boolean(binding.shiftKey)
  ) {
    return false;
  }
  if (
    e.code &&
    binding.code &&
    e.code.toLowerCase() === binding.code.toLowerCase()
  ) {
    return true;
  }
  return Boolean(
    e.key &&
      binding.key &&
      e.key.toLowerCase() === binding.key.toLowerCase(),
  );
}

export function createDefaultShortcutMap(): ShortcutMap {
  const map = {} as ShortcutMap;
  for (const def of SHORTCUT_DEFINITIONS) {
    map[def.id] = { ...def.defaultBinding };
  }
  return map;
}

function parseBindingObject(raw: unknown): ShortcutBinding | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<ShortcutBinding>;
  if (
    typeof obj.code !== 'string' ||
    !obj.code.trim() ||
    typeof obj.key !== 'string' ||
    !obj.key.trim()
  ) {
    return null;
  }
  const binding: ShortcutBinding = {
    code: obj.code,
    key: obj.key,
    ctrlKey: Boolean(obj.ctrlKey),
    altKey: Boolean(obj.altKey),
    shiftKey: Boolean(obj.shiftKey),
    label: typeof obj.label === 'string' && obj.label ? obj.label : '',
    enabled: obj.enabled !== false,
  };
  if (!binding.label) {
    binding.label = formatShortcutBindingLabel(binding);
  }
  if (isDangerousSystemShortcut(binding).dangerous) {
    return null;
  }
  return binding;
}

export function sanitizeShortcutMap(raw: unknown): ShortcutMap {
  const defaults = createDefaultShortcutMap();
  if (!raw || typeof raw !== 'object') return defaults;
  const record = raw as Partial<Record<ShortcutActionId, unknown>>;
  const result: ShortcutMap = { ...defaults };

  for (const def of SHORTCUT_DEFINITIONS) {
    const parsed = parseBindingObject(record[def.id]);
    if (parsed) {
      result[def.id] = parsed;
    }
  }
  return result;
}

export function loadShortcutMap(): ShortcutMap {
  const defaults = createDefaultShortcutMap();
  try {
    const raw = localStorage.getItem(SHORTCUT_STORAGE_KEY);
    if (raw) {
      return sanitizeShortcutMap(JSON.parse(raw));
    }
    // Migrate legacy individual keys if unified store hasn't been created yet
    const migrated: ShortcutMap = { ...defaults };
    const legacyOverlay = localStorage.getItem(LEGACY_OVERLAY_KEY);
    if (legacyOverlay) {
      const parsedOverlay = parseBindingObject(JSON.parse(legacyOverlay));
      if (parsedOverlay) {
        migrated.floatingPanelToggle = parsedOverlay;
      }
    }
    const legacyMini = localStorage.getItem(LEGACY_MINI_BLACK_KEY);
    if (legacyMini) {
      const parsedMini = parseBindingObject(JSON.parse(legacyMini));
      if (parsedMini) {
        migrated.miniBlackToggle = parsedMini;
      }
    }
    return migrated;
  } catch {
    return defaults;
  }
}

export function saveShortcutMap(map: ShortcutMap): void {
  try {
    localStorage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify(map));
    // Keep legacy storage keys synchronized for full backwards compatibility
    const floating = map.floatingPanelToggle;
    if (floating) {
      localStorage.setItem(
        LEGACY_OVERLAY_KEY,
        JSON.stringify({
          code: floating.code,
          key: floating.key,
          ctrlKey: floating.ctrlKey,
          altKey: floating.altKey,
          shiftKey: floating.shiftKey,
          label: floating.label,
        }),
      );
    }
    const mini = map.miniBlackToggle;
    if (mini) {
      localStorage.setItem(
        LEGACY_MINI_BLACK_KEY,
        JSON.stringify({
          code: mini.code,
          key: mini.key,
          ctrlKey: mini.ctrlKey,
          altKey: mini.altKey,
          shiftKey: mini.shiftKey,
          label: mini.label,
        }),
      );
    }
  } catch {
    // Ignore storage failures
  }
}

export interface ShortcutUpdateOutcome {
  ok: boolean;
  map: ShortcutMap;
  error?: string;
  conflictWith?: ShortcutActionDefinition;
}

export function updateShortcutInMap(
  currentMap: ShortcutMap,
  actionId: ShortcutActionId,
  nextBinding: ShortcutBinding,
): ShortcutUpdateOutcome {
  const danger = isDangerousSystemShortcut(nextBinding);
  if (danger.dangerous) {
    return {
      ok: false,
      map: currentMap,
      error: danger.reason || 'Atalho bloqueado por segurança do sistema.',
    };
  }

  const normalized: ShortcutBinding = {
    ...nextBinding,
    label: nextBinding.label || formatShortcutBindingLabel(nextBinding),
    enabled: true,
  };

  const conflict = findShortcutConflict(normalized, currentMap, actionId);
  if (conflict) {
    return {
      ok: false,
      map: currentMap,
      conflictWith: conflict,
      error: `Conflito detectado: "${normalized.label}" já está em uso por "${conflict.label}". Escolha outra tecla ou desative o outro atalho.`,
    };
  }

  const nextMap: ShortcutMap = {
    ...currentMap,
    [actionId]: normalized,
  };
  return { ok: true, map: nextMap };
}

export function setShortcutEnabledInMap(
  currentMap: ShortcutMap,
  actionId: ShortcutActionId,
  enabled: boolean,
): ShortcutUpdateOutcome {
  const existing = currentMap[actionId];
  if (!existing) {
    return { ok: false, map: currentMap, error: 'Ação desconhecida.' };
  }

  if (enabled) {
    const candidate: ShortcutBinding = { ...existing, enabled: true };
    const conflict = findShortcutConflict(candidate, currentMap, actionId);
    if (conflict) {
      return {
        ok: false,
        map: currentMap,
        conflictWith: conflict,
        error: `Não foi possível reativar "${SHORTCUT_DEFINITION_BY_ID[actionId].label}": "${candidate.label}" já está em uso por "${conflict.label}".`,
      };
    }
  }

  return {
    ok: true,
    map: {
      ...currentMap,
      [actionId]: { ...existing, enabled },
    },
  };
}

export function resetSingleShortcutInMap(
  currentMap: ShortcutMap,
  actionId: ShortcutActionId,
): ShortcutUpdateOutcome {
  const def = SHORTCUT_DEFINITION_BY_ID[actionId];
  if (!def) {
    return { ok: false, map: currentMap, error: 'Ação desconhecida.' };
  }
  const defaultBinding = { ...def.defaultBinding, enabled: true };
  const conflict = findShortcutConflict(defaultBinding, currentMap, actionId);
  if (conflict) {
    return {
      ok: false,
      map: currentMap,
      conflictWith: conflict,
      error: `Não foi possível restaurar o padrão "${defaultBinding.label}" porque ele está em uso por "${conflict.label}".`,
    };
  }
  return {
    ok: true,
    map: {
      ...currentMap,
      [actionId]: defaultBinding,
    },
  };
}

export function isSafeDesktopGlobalBinding(binding: ShortcutBinding): boolean {
  if (!binding || !binding.enabled) return false;
  if (isDangerousSystemShortcut(binding).dangerous) return false;

  const isFnKey =
    /^F([1-9]|1[0-9]|2[0-4])$/i.test(binding.code) ||
    /^F([1-9]|1[0-9]|2[0-4])$/i.test(binding.key);
  const hasPrimaryModifier = Boolean(binding.ctrlKey || binding.altKey);

  // Never register bare printable keys (I, P, M, etc.) or Shift+<non-F-key>
  // globally on Windows so system-wide typing is never hijacked.
  if (!isFnKey && !hasPrimaryModifier) {
    return false;
  }

  return true;
}

export function getEnabledDesktopGlobalShortcuts(
  map: ShortcutMap,
): Array<{ id: ShortcutActionId; accelerator: string; label: string }> {
  const list: Array<{
    id: ShortcutActionId;
    accelerator: string;
    label: string;
  }> = [];
  for (const def of SHORTCUT_DEFINITIONS) {
    if (!def.supportsGlobalDesktop) continue;
    const binding = map[def.id];
    if (!binding || !binding.enabled) continue;
    if (!isSafeDesktopGlobalBinding(binding)) continue;
    list.push({
      id: def.id,
      accelerator: toElectronAcceleratorFromBinding(binding),
      label: binding.label,
    });
  }
  return list;
}

export function getVisibleShortcutDefinitions(
  categoryId?: ShortcutCategoryId,
  options?: { isDesktop?: boolean },
): ShortcutActionDefinition[] {
  const isDesktop = Boolean(options?.isDesktop);
  return SHORTCUT_DEFINITIONS.filter((def) => {
    if (categoryId && def.category !== categoryId) return false;
    if (def.desktopOnly && !isDesktop) return false;
    return true;
  });
}

export function findMatchingShortcutsInMap(
  e: KeyboardEvent,
  map: ShortcutMap,
  candidateIds?: ShortcutActionId[],
): ShortcutActionId[] {
  const ids = candidateIds ?? SHORTCUT_DEFINITIONS.map((d) => d.id);
  const matched: ShortcutActionId[] = [];
  for (const id of ids) {
    if (matchesShortcutBinding(e, map[id])) {
      matched.push(id);
    }
  }
  return matched;
}

