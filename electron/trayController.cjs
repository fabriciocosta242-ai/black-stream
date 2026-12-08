/**
 * BLACK STREAM — Windows System Tray Controller Helpers
 *
 * Pure, testable builders for the Electron Tray context menu and tooltip so
 * every tray action maps to a real command in both idle and live states.
 */

function getTrayTooltip(isLive) {
  return isLive
    ? 'BLACK STREAM — Transmitindo ao vivo'
    : 'BLACK STREAM';
}

function buildTrayMenuTemplate({
  isLive = false,
  overlayVisible = false,
  hotkeyLabel = 'F10',
  handlers = {},
} = {}) {
  const safeHotkey =
    typeof hotkeyLabel === 'string' && hotkeyLabel.trim()
      ? hotkeyLabel.trim()
      : 'F10';

  const items = [
    {
      id: 'open-app',
      label: 'Abrir BLACK STREAM',
      click: () => handlers.onOpenApp && handlers.onOpenApp(),
    },
    {
      id: 'toggle-overlay',
      label: overlayVisible
        ? `Ocultar Mini Painel (${safeHotkey})`
        : `Abrir Mini Painel (${safeHotkey})`,
      click: () => handlers.onToggleOverlay && handlers.onToggleOverlay(),
    },
    { type: 'separator' },
  ];

  if (isLive) {
    items.push({
      id: 'stop-stream',
      label: 'Encerrar transmissão',
      click: () => handlers.onStopStream && handlers.onStopStream(),
    });
  } else {
    items.push({
      id: 'start-stream',
      label: 'Iniciar transmissão',
      click: () => handlers.onStartStream && handlers.onStartStream(),
    });
  }

  items.push(
    {
      id: 'open-settings',
      label: 'Configurações',
      click: () => handlers.onOpenSettings && handlers.onOpenSettings(),
    },
    { type: 'separator' },
    {
      id: 'quit-app',
      label: 'Sair do aplicativo',
      click: () => handlers.onQuit && handlers.onQuit(),
    },
  );

  return items;
}

module.exports = {
  buildTrayMenuTemplate,
  getTrayTooltip,
};
