import { useCallback, useEffect, useState } from 'react';
import type {
  DesktopUpdaterActionResult,
  DesktopUpdaterState,
} from '../lib/overlayHotkey';
import { getPlatformCapabilities } from '../lib/platform';

export function isDesktopUpdaterBridgeAvailable(): boolean {
  return getPlatformCapabilities().supportsDesktopAutoUpdater;
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const decimals = idx >= 2 ? 1 : 0;
  return `${value.toFixed(decimals)} ${units[idx]}`;
}

export function useDesktopUpdater() {
  const isAvailable = isDesktopUpdaterBridgeAvailable();
  const [state, setState] = useState<DesktopUpdaterState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isAvailable) return undefined;
    const bridge = window.blackStreamDesktop;
    if (!bridge) return undefined;

    let active = true;
    void bridge
      .getUpdaterState?.()
      .then((initial) => {
        if (active && initial) {
          setState(initial);
        }
      })
      .catch(() => {
        // Ignore bridge initialization error
      });

    const unsubscribe = bridge.onDesktopUpdaterState?.((nextState) => {
      if (active) {
        setState(nextState);
      }
    });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [isAvailable]);

  const runAction = useCallback(
    async (
      fn: (() => Promise<DesktopUpdaterActionResult>) | undefined,
    ): Promise<DesktopUpdaterActionResult | null> => {
      if (!fn) return null;
      setBusy(true);
      try {
        const result = await fn();
        if (result?.state) {
          setState(result.state);
        }
        return result;
      } catch {
        return null;
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  const checkForUpdates = useCallback(
    () => runAction(window.blackStreamDesktop?.checkForDesktopUpdates),
    [runAction],
  );

  const downloadUpdate = useCallback(
    () => runAction(window.blackStreamDesktop?.downloadDesktopUpdate),
    [runAction],
  );

  const deferUpdate = useCallback(
    () => runAction(window.blackStreamDesktop?.deferDesktopUpdate),
    [runAction],
  );

  const installAndRestart = useCallback(
    () => runAction(window.blackStreamDesktop?.installDesktopUpdateAndRestart),
    [runAction],
  );

  const openManualDownload = useCallback(
    () => runAction(window.blackStreamDesktop?.openDesktopManualUpdateDownload),
    [runAction],
  );

  return {
    isAvailable,
    state,
    busy,
    checkForUpdates,
    downloadUpdate,
    deferUpdate,
    installAndRestart,
    openManualDownload,
  };
}
