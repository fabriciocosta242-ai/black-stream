/**
 * BLACK STREAM — Desktop Global Shortcut Safety Guard
 *
 * Prevents Electron's OS-level `globalShortcut.register` (Windows RegisterHotKey)
 * from ever stealing plain typing keys (e.g., I, P, M, A-Z, 0-9) or
 * Shift+<printable> combinations system-wide across other Windows apps.
 *
 * Allowed OS-level global accelerators:
 *  - Function keys F1-F24 (excluding bare F5/F12 and Alt+F4)
 *  - Combinations that include CommandOrControl/Ctrl or Alt (excluding critical OS combos)
 */

const MODIFIER_ALIASES = new Set([
  'commandorcontrol',
  'cmdorctrl',
  'control',
  'ctrl',
  'alt',
  'option',
  'altgr',
  'shift',
  'super',
  'meta',
  'command',
  'cmd',
]);

const PRIMARY_SAFE_MODIFIERS = new Set([
  'commandorcontrol',
  'cmdorctrl',
  'control',
  'ctrl',
  'alt',
  'option',
  'altgr',
]);

const RESERVED_BARE_CTRL_KEYS = new Set([
  'c',
  'v',
  'x',
  'a',
  'z',
  'y',
  'w',
  'q',
  't',
  'n',
  'r',
  's',
  'f',
  'p',
  'l',
  'o',
  'tab',
  'escape',
  'esc',
]);

function isFunctionKeyToken(token) {
  return /^f([1-9]|1[0-9]|2[0-4])$/i.test(token);
}

/**
 * Validates whether an Electron accelerator string is safe to register globally
 * at the operating system level without breaking typing in other apps.
 *
 * @param {string} rawAccelerator
 * @returns {{ safe: boolean, accelerator: string, reason?: string }}
 */
function validateDesktopGlobalAccelerator(rawAccelerator) {
  const accelerator =
    typeof rawAccelerator === 'string' ? rawAccelerator.trim() : '';

  if (!accelerator) {
    return {
      safe: false,
      accelerator: '',
      reason: 'Atalho global vazio.',
    };
  }

  const rawParts = accelerator
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean);

  if (rawParts.length === 0) {
    return {
      safe: false,
      accelerator,
      reason: 'Formato de atalho global inválido.',
    };
  }

  const modifiers = [];
  const mainKeys = [];

  for (const part of rawParts) {
    const lower = part.toLowerCase();
    if (MODIFIER_ALIASES.has(lower)) {
      modifiers.push(lower);
    } else {
      mainKeys.push(part);
    }
  }

  if (mainKeys.length !== 1) {
    return {
      safe: false,
      accelerator,
      reason: `Atalho global "${accelerator}" precisa ter exatamente uma tecla principal.`,
    };
  }

  const mainKey = mainKeys[0];
  const mainKeyLower = mainKey.toLowerCase();
  const hasCtrl = modifiers.some(
    (m) =>
      m === 'commandorcontrol' ||
      m === 'cmdorctrl' ||
      m === 'control' ||
      m === 'ctrl',
  );
  const hasAlt = modifiers.some(
    (m) => m === 'alt' || m === 'option' || m === 'altgr',
  );
  const hasShift = modifiers.includes('shift');
  const hasMeta = modifiers.some(
    (m) => m === 'super' || m === 'meta' || m === 'command' || m === 'cmd',
  );
  const hasPrimaryModifier = modifiers.some((m) =>
    PRIMARY_SAFE_MODIFIERS.has(m),
  );
  const isFnKey = isFunctionKeyToken(mainKeyLower);

  // Never allow Meta/Win key global hooks on Windows
  if (hasMeta) {
    return {
      safe: false,
      accelerator,
      reason: `Atalho global "${accelerator}" usa tecla do sistema (Win/Meta) e foi bloqueado.`,
    };
  }

  // Block critical OS shortcuts
  if (hasAlt && !hasCtrl && (mainKeyLower === 'f4' || mainKeyLower === 'tab' || mainKeyLower === 'escape' || mainKeyLower === 'esc' || mainKeyLower === 'space')) {
    return {
      safe: false,
      accelerator,
      reason: `Atalho global "${accelerator}" é reservado pelo Windows.`,
    };
  }

  if (hasCtrl && hasAlt && (mainKeyLower === 'delete' || mainKeyLower === 'del')) {
    return {
      safe: false,
      accelerator,
      reason: `Atalho global "${accelerator}" é reservado pelo Windows.`,
    };
  }

  if (hasCtrl && hasShift && (mainKeyLower === 'escape' || mainKeyLower === 'esc')) {
    return {
      safe: false,
      accelerator,
      reason: `Atalho global "${accelerator}" é reservado pelo Gerenciador de Tarefas.`,
    };
  }

  if (isFnKey && !hasCtrl && !hasAlt && !hasShift && (mainKeyLower === 'f5' || mainKeyLower === 'f12')) {
    return {
      safe: false,
      accelerator,
      reason: `Tecla "${mainKey.toUpperCase()}" sem modificador é reservada para atualização/ferramentas.`,
    };
  }

  // Block bare Ctrl+<editing/browser key> globally so Copy/Paste/Undo/Find never break in other apps
  if (hasCtrl && !hasAlt && !hasShift && RESERVED_BARE_CTRL_KEYS.has(mainKeyLower)) {
    return {
      safe: false,
      accelerator,
      reason: `Atalho global "${accelerator}" conflita com comandos essenciais de edição do Windows.`,
    };
  }

  // CRITICAL PROTECTION:
  // Never register a bare key (I, P, M, A-Z, 0-9, Space, etc.) or Shift+<non-F-key>
  // (Shift+I, Shift+P, Shift+M) globally at the OS level, because Windows RegisterHotKey
  // steals those keys from every other application on the computer.
  if (!isFnKey && !hasPrimaryModifier) {
    return {
      safe: false,
      accelerator,
      reason: `Atalho "${accelerator}" permanece apenas local no BLACK STREAM para não bloquear a digitação no Windows. Para torná-lo global, use Ctrl/Alt ou teclas F1–F11.`,
    };
  }

  return {
    safe: true,
    accelerator,
  };
}

function isSafeDesktopGlobalAccelerator(rawAccelerator) {
  return validateDesktopGlobalAccelerator(rawAccelerator).safe;
}

function filterSafeDesktopGlobalShortcuts(items) {
  const list = Array.isArray(items) ? items : [];
  const allowed = [];
  const rejected = [];

  for (const item of list) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    const accelerator =
      typeof item?.accelerator === 'string' ? item.accelerator.trim() : '';
    if (!id || !accelerator) continue;

    const check = validateDesktopGlobalAccelerator(accelerator);
    if (check.safe) {
      allowed.push({ id, accelerator: check.accelerator });
    } else {
      rejected.push({
        id,
        accelerator: check.accelerator,
        reason: check.reason || 'Atalho global bloqueado por segurança.',
      });
    }
  }

  return { allowed, rejected };
}

module.exports = {
  filterSafeDesktopGlobalShortcuts,
  isSafeDesktopGlobalAccelerator,
  validateDesktopGlobalAccelerator,
};
