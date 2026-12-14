import { useCallback, useEffect, useState } from 'react';
import { AppWindow, Check, Power, ShieldCheck } from 'lucide-react';
import { getDesktopBridge, getPlatformCapabilities } from '../lib/platform';
import type { DesktopAppSettings } from '../shared/types';

const DEFAULT_SETTINGS: DesktopAppSettings = {
  launchAtLogin: false,
  startMinimized: false,
  closeToTray: true,
  minimizeToTray: false,
};

export function DesktopWindowsSettingsCard() {
  const caps = getPlatformCapabilities();
  const bridge = getDesktopBridge();
  const supported = Boolean(
    caps.isWindowsDesktop &&
      (caps.supportsSystemTray || caps.supportsLaunchAtLogin) &&
      bridge?.getDesktopSettings &&
      bridge?.updateDesktopSettings,
  );

  const [settings, setSettings] = useState<DesktopAppSettings>(DEFAULT_SETTINGS);
  const [supportsLoginItem, setSupportsLoginItem] = useState(true);
  const [isPackaged, setIsPackaged] = useState(true);
  const [disabledByWindows, setDisabledByWindows] = useState(false);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<keyof DesktopAppSettings | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!supported || !bridge?.getDesktopSettings) {
      setLoading(false);
      return;
    }
    let active = true;
    void bridge
      .getDesktopSettings()
      .then((res) => {
        if (!active || !res?.settings) return;
        setSettings(res.settings);
        setSupportsLoginItem(Boolean(res.supportsLoginItem));
        setIsPackaged(Boolean(res.isPackaged));
        setDisabledByWindows(Boolean(res.startupStatus?.disabledByWindows));
      })
      .catch(() => {
        if (active) {
          setErrorMessage('Não foi possível carregar as preferências do aplicativo Windows.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [supported, bridge]);

  const handleToggle = useCallback(
    async (key: keyof DesktopAppSettings) => {
      if (!bridge?.updateDesktopSettings || savingKey) return;
      const nextValue = !settings[key];
      const optimistic: DesktopAppSettings = { ...settings, [key]: nextValue };
      setSettings(optimistic);
      setSavingKey(key);
      setStatusMessage(null);
      setErrorMessage(null);

      try {
        const res = await bridge.updateDesktopSettings({ [key]: nextValue });
        if (res?.settings) {
          setSettings(res.settings);
        }
        setDisabledByWindows(Boolean(res?.disabledByWindows));
        if (res?.error) {
          setErrorMessage(res.error);
        } else if (key === 'launchAtLogin' && nextValue && res?.loginItemVerified) {
          setStatusMessage('Inicialização automática registrada e verificada no Windows.');
        } else if (key === 'launchAtLogin' && !nextValue) {
          setStatusMessage('Inicialização automática removida do Windows.');
        } else {
          setStatusMessage('Preferência salva no aplicativo Windows.');
        }
      } catch (err) {
        setSettings(settings);
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Falha ao salvar configuração do aplicativo Windows.',
        );
      } finally {
        setSavingKey(null);
      }
    },
    [bridge, savingKey, settings],
  );

  if (!supported) {
    return null;
  }

  return (
    <section
      aria-label="Aplicativo Windows e bandeja do sistema"
      className="rounded-2xl border border-white/[0.08] bs-panel-surface p-5 sm:p-6 space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-red-600/15 border border-red-500/30 flex items-center justify-center">
            <AppWindow className="w-4 h-4 text-red-400" />
          </div>
          <div>
            <h2 className="font-display text-base font-semibold text-white">
              Aplicativo Windows e Bandeja do Sistema
            </h2>
            <p className="text-xs text-[#A1A1AA]">
              Controle inicialização com o Windows e execução em segundo plano na bandeja.
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-300 bg-emerald-500/10 border border-emerald-400/25 rounded-lg px-2.5 py-1">
          <ShieldCheck className="w-3.5 h-3.5" />
          Proteção de live ativa
        </span>
      </div>

      {loading ? (
        <p className="text-xs text-[#A1A1AA]">Carregando configurações do desktop...</p>
      ) : (
        <div className="space-y-3">
          {/* Launch at Windows Login */}
          <label className="flex items-start justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#080607] p-3.5 cursor-pointer">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Power className="w-3.5 h-3.5 text-red-400" />
                <span className="text-xs font-semibold text-white">
                  Iniciar com o Windows
                </span>
              </div>
              <p className="text-[11px] text-[#A1A1AA] leading-relaxed">
                Abre o BLACK STREAM automaticamente na bandeja ao entrar no Windows (com baixo consumo de GPU), enquanto abrir pelo ícone manualmente sempre abre a janela principal normalmente.
                {!supportsLoginItem && ' (Disponível no aplicativo instalado para Windows.)'}
                {supportsLoginItem && !isPackaged && ' (Aplicado automaticamente no aplicativo instalado.)'}
              </p>
              {settings.launchAtLogin && disabledByWindows && (
                <p className="text-[11px] text-amber-300 leading-relaxed">
                  Aviso: o Windows marcou o BLACK STREAM como desativado em &ldquo;Aplicativos de Inicialização&rdquo; (Gerenciador de Tarefas). Desmarque e marque novamente esta opção ou reative pelo Windows.
                </p>
              )}
            </div>
            <input
              type="checkbox"
              checked={settings.launchAtLogin}
              disabled={!supportsLoginItem || savingKey !== null}
              onChange={() => void handleToggle('launchAtLogin')}
              className="mt-1 accent-[#DC2626] w-4 h-4 rounded cursor-pointer shrink-0 disabled:opacity-50"
            />
          </label>

          {/* Start minimized to tray */}
          <label className="flex items-start justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#080607] p-3.5 cursor-pointer">
            <div className="space-y-1">
              <span className="text-xs font-semibold text-white block">
                Iniciar minimizado na bandeja com o Windows
              </span>
              <p className="text-[11px] text-[#A1A1AA] leading-relaxed">
                Na inicialização automática com o Windows, inicia discretamente nos ícones ocultos sem abrir a janela. Abrir o BLACK STREAM manualmente pelo atalho, Menu Iniciar ou barra de tarefas sempre abre a janela principal.
              </p>
            </div>
            <input
              type="checkbox"
              checked={settings.startMinimized}
              disabled={savingKey !== null}
              onChange={() => void handleToggle('startMinimized')}
              className="mt-1 accent-[#DC2626] w-4 h-4 rounded cursor-pointer shrink-0 disabled:opacity-50"
            />
          </label>

          {/* Close to tray */}
          <label className="flex items-start justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#080607] p-3.5 cursor-pointer">
            <div className="space-y-1">
              <span className="text-xs font-semibold text-white block">
                Manter na bandeja do sistema ao fechar a janela
              </span>
              <p className="text-[11px] text-[#A1A1AA] leading-relaxed">
                Clicar no X envia o BLACK STREAM para a bandeja do Windows sem encerrar transmissões ativas nem desativar o atalho global F10. Para encerrar completamente, use &ldquo;Sair do aplicativo&rdquo; na bandeja.
              </p>
            </div>
            <input
              type="checkbox"
              checked={settings.closeToTray}
              disabled={savingKey !== null}
              onChange={() => void handleToggle('closeToTray')}
              className="mt-1 accent-[#DC2626] w-4 h-4 rounded cursor-pointer shrink-0 disabled:opacity-50"
            />
          </label>
        </div>
      )}

      {statusMessage && (
        <p className="inline-flex items-center gap-1.5 text-xs text-emerald-300">
          <Check className="w-3.5 h-3.5" />
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p className="text-xs text-[#FCA5A5] bg-red-950/40 border border-red-500/30 rounded-xl px-3.5 py-2">
          {errorMessage}
        </p>
      )}
    </section>
  );
}
