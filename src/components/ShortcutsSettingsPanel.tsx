import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Globe,
  Keyboard,
  Monitor,
  Power,
  RotateCcw,
} from 'lucide-react';
import {
  SHORTCUT_CATEGORIES,
  SHORTCUT_DEFINITION_BY_ID,
  buildShortcutBindingFromEvent,
  getDefaultBindingForAction,
  getVisibleShortcutDefinitions,
  isShortcutBindingAssigned,
  resetSingleShortcutInMap,
  setShortcutEnabledInMap,
  updateShortcutInMap,
  type ShortcutActionId,
  type ShortcutBinding,
  type ShortcutCategoryId,
  type ShortcutMap,
  type ShortcutRegistrationStatus,
} from '../lib/shortcuts';
import { getPlatformCapabilities } from '../lib/platform';

interface ShortcutsSettingsPanelProps {
  shortcutMap: ShortcutMap;
  onChangeShortcutMap: (next: ShortcutMap) => void;
  onResetAllShortcuts: () => void;
  desktopRegistrationStatuses?: Record<string, ShortcutRegistrationStatus>;
  compactMode?: boolean;
}

const COMPACT_RELEVANT_CATEGORIES: ShortcutCategoryId[] = [
  'transmissao',
  'player',
];

export function ShortcutsSettingsPanel({
  shortcutMap,
  onChangeShortcutMap,
  onResetAllShortcuts,
  desktopRegistrationStatuses,
  compactMode = false,
}: ShortcutsSettingsPanelProps) {
  const [selectedCategory, setSelectedCategory] = useState<
    'all' | ShortcutCategoryId
  >(compactMode ? 'transmissao' : 'all');
  const [capturingId, setCapturingId] = useState<ShortcutActionId | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: 'ok' | 'err';
    message: string;
  } | null>(null);

  const platformCaps = getPlatformCapabilities();
  const isElectronDesktop = platformCaps.supportsGlobalF10MiniPanel;

  useEffect(() => {
    if (!capturingId) return undefined;

    function handleCaptureKeyDown(e: KeyboardEvent) {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        setCapturingId(null);
        setFeedback(null);
        return;
      }

      const def = SHORTCUT_DEFINITION_BY_ID[capturingId!];
      const built = buildShortcutBindingFromEvent(e);
      if (!built.ok) {
        setFeedback({
          tone: 'err',
          message: built.error,
        });
        return;
      }

      const outcome = updateShortcutInMap(
        shortcutMap,
        capturingId!,
        built.binding,
        { includeDesktopOnly: isElectronDesktop },
      );
      if (!outcome.ok) {
        setFeedback({
          tone: 'err',
          message:
            outcome.error ||
            'Não foi possível salvar este atalho por conflito ou segurança.',
        });
        return;
      }

      onChangeShortcutMap(outcome.map);
      setCapturingId(null);
      setFeedback({
        tone: 'ok',
        message: `Atalho de "${def.label}" atualizado para ${built.binding.label}.`,
      });
    }

    window.addEventListener('keydown', handleCaptureKeyDown, true);
    return () => window.removeEventListener('keydown', handleCaptureKeyDown, true);
  }, [capturingId, shortcutMap, onChangeShortcutMap, isElectronDesktop]);

  const visibleCategories = useMemo(() => {
    const base = compactMode
      ? SHORTCUT_CATEGORIES.filter((c) =>
          COMPACT_RELEVANT_CATEGORIES.includes(c.id),
        )
      : SHORTCUT_CATEGORIES;
    if (selectedCategory === 'all') return base;
    return base.filter((c) => c.id === selectedCategory);
  }, [compactMode, selectedCategory]);

  function handleToggleEnabled(actionId: ShortcutActionId) {
    setCapturingId(null);
    const current = shortcutMap[actionId];
    const outcome = setShortcutEnabledInMap(
      shortcutMap,
      actionId,
      !current?.enabled,
      { includeDesktopOnly: isElectronDesktop },
    );
    if (!outcome.ok) {
      setFeedback({
        tone: 'err',
        message: outcome.error || 'Não foi possível alterar este atalho.',
      });
      return;
    }
    onChangeShortcutMap(outcome.map);
    const def = SHORTCUT_DEFINITION_BY_ID[actionId];
    setFeedback({
      tone: 'ok',
      message: !current?.enabled
        ? `Atalho "${def.label}" ativado (${current?.label ?? ''}).`
        : `Atalho "${def.label}" desativado.`,
    });
  }

  function handleResetSingle(actionId: ShortcutActionId) {
    setCapturingId(null);
    const outcome = resetSingleShortcutInMap(shortcutMap, actionId, {
      includeDesktopOnly: isElectronDesktop,
      isDesktop: isElectronDesktop,
    });
    if (!outcome.ok) {
      setFeedback({
        tone: 'err',
        message:
          outcome.error || 'Não foi possível restaurar o atalho padrão.',
      });
      return;
    }
    onChangeShortcutMap(outcome.map);
    const def = SHORTCUT_DEFINITION_BY_ID[actionId];
    const defaultBinding = getDefaultBindingForAction(actionId, {
      isDesktop: isElectronDesktop,
    });
    setFeedback({
      tone: 'ok',
      message: isShortcutBindingAssigned(defaultBinding)
        ? `Atalho "${def.label}" restaurado para ${defaultBinding.label}.`
        : `Atalho "${def.label}" restaurado para o padrão (sem tecla atribuída).`,
    });
  }

  function handleResetAll() {
    setCapturingId(null);
    onResetAllShortcuts();
    setFeedback({
      tone: 'ok',
      message: 'Todos os atalhos foram restaurados para o padrão.',
    });
  }

  const desktopRegistrationErrors = useMemo(() => {
    if (!desktopRegistrationStatuses) return [];
    return Object.values(desktopRegistrationStatuses).filter((s) => !s.ok);
  }, [desktopRegistrationStatuses]);

  return (
    <section className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Keyboard className="w-4 h-4 text-[#EF4444]" />
            <span>Atalhos de teclado</span>
          </div>
          <p className="text-xs text-[#A1A1AA]">
            Clique em qualquer atalho para editar, desativar ou restaurar. Combinações críticas do sistema e duplicidades são bloqueadas automaticamente.
          </p>
        </div>

        <button
          type="button"
          onClick={handleResetAll}
          className="bs-fx-btn min-h-[38px] px-3.5 py-2 rounded-xl border border-white/[0.12] bg-[#140E10] hover:bg-white/[0.07] text-xs font-semibold text-[#E4E4E7] hover:text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
        >
          <RotateCcw className="w-3.5 h-3.5 text-[#EF4444]" />
          Restaurar todos os padrões
        </button>
      </div>

      {/* Honest Environment Scope Explanation */}
      <div className="rounded-xl border border-white/[0.08] bg-[#080607] px-4 py-3 flex items-start gap-3 text-xs">
        {isElectronDesktop ? (
          <>
            <Monitor className="w-4 h-4 text-[#22C55E] shrink-0 mt-0.5" />
            <div className="space-y-0.5 text-[#D4D4D8]">
              <p className="font-semibold text-white">
                Modo Desktop ativo (atalhos globais sobre jogos habilitados)
              </p>
              <p className="text-[11px] text-[#A1A1AA]">
                Os atalhos marcados como <strong className="text-white">Global no Desktop</strong> respondem mesmo com jogos em primeiro plano ou o BLACK STREAM minimizado, sem roubar o foco. Atalhos de navegação e tela cheia funcionam com a janela do app aberta/em foco.
              </p>
            </div>
          </>
        ) : (
          <>
            <Globe className="w-4 h-4 text-[#EF4444] shrink-0 mt-0.5" />
            <div className="space-y-0.5 text-[#D4D4D8]">
              <p className="font-semibold text-white">
                Atalhos do navegador (ativos com a aba em foco)
              </p>
              <p className="text-[11px] text-[#A1A1AA]">
                Os atalhos abaixo funcionam enquanto a aba do BLACK STREAM ou o player estiver em foco no navegador.
              </p>
            </div>
          </>
        )}
      </div>

      {/* Category Filter */}
      <div className="flex flex-wrap gap-1.5 p-1 rounded-xl bg-[#070506] border border-white/[0.08]">
        {!compactMode && (
          <button
            type="button"
            onClick={() => setSelectedCategory('all')}
            className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              selectedCategory === 'all'
                ? 'bg-[#DC2626] text-white'
                : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.04]'
            }`}
          >
            Todos
          </button>
        )}
        {(compactMode
          ? SHORTCUT_CATEGORIES.filter((c) =>
              COMPACT_RELEVANT_CATEGORIES.includes(c.id),
            )
          : SHORTCUT_CATEGORIES
        ).map((cat) => (
          <button
            key={cat.id}
            type="button"
            onClick={() => setSelectedCategory(cat.id)}
            className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              selectedCategory === cat.id
                ? 'bg-[#DC2626] text-white'
                : 'text-[#A1A1AA] hover:text-white hover:bg-white/[0.04]'
            }`}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {/* Interactive Feedback / Conflict Banner */}
      {feedback && (
        <div
          role={feedback.tone === 'err' ? 'alert' : 'status'}
          className={`rounded-xl border px-3.5 py-2.5 flex items-center gap-2 text-xs ${
            feedback.tone === 'err'
              ? 'border-[#EF4444]/50 bg-[#2D0B12] text-[#FCA5A5]'
              : 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200'
          }`}
        >
          {feedback.tone === 'err' ? (
            <AlertTriangle className="w-4 h-4 shrink-0 text-[#EF4444]" />
          ) : (
            <Check className="w-4 h-4 shrink-0 text-emerald-400" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {isElectronDesktop && desktopRegistrationErrors.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200 space-y-1">
          <p className="font-semibold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
            Alguns atalhos globais não puderam ser registrados no sistema operacional:
          </p>
          {desktopRegistrationErrors.map((errItem) => (
            <p key={errItem.id} className="text-[11px] pl-5">
              {SHORTCUT_DEFINITION_BY_ID[errItem.id]?.label ?? errItem.id}:{' '}
              {errItem.error || `Conflito com "${errItem.accelerator}".`}
            </p>
          ))}
        </div>
      )}

      {/* Categories List */}
      <div className="space-y-5">
        {visibleCategories.map((cat) => {
          const items = getVisibleShortcutDefinitions(cat.id, {
            isDesktop: isElectronDesktop,
          });
          if (items.length === 0) return null;
          return (
            <div key={cat.id} className="space-y-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-white/[0.06] pb-1.5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-white">
                  {cat.label}
                </h3>
                <span className="text-[11px] text-[#71717A]">
                  {isElectronDesktop && cat.desktopDescription
                    ? cat.desktopDescription
                    : cat.description}
                </span>
              </div>

              <div className="space-y-2">
                {items.map((def) => {
                  const defaultBinding = getDefaultBindingForAction(def.id, {
                    isDesktop: isElectronDesktop,
                  });
                  const binding: ShortcutBinding =
                    shortcutMap[def.id] ?? defaultBinding;
                  const hasKey = isShortcutBindingAssigned(binding);
                  const isCapturing = capturingId === def.id;
                  const desktopReg = desktopRegistrationStatuses?.[def.id];
                  const isCustom =
                    binding.enabled !== defaultBinding.enabled ||
                    binding.label !== defaultBinding.label ||
                    binding.code !== defaultBinding.code;

                  return (
                    <div
                      key={def.id}
                      className={`rounded-xl border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                        isCapturing
                          ? 'border-[#EF4444]/70 bg-[#1B090D]'
                          : binding.enabled && hasKey
                            ? 'border-white/[0.08] bg-[#080607]'
                            : 'border-white/[0.05] bg-[#060506] opacity-75'
                      }`}
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-white">
                            {def.label}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-md text-[10px] font-medium border ${
                              isElectronDesktop && def.supportsGlobalDesktop
                                ? 'border-emerald-500/35 bg-emerald-950/35 text-emerald-300'
                                : 'border-white/[0.1] bg-white/[0.04] text-[#A1A1AA]'
                            }`}
                          >
                            {isElectronDesktop
                              ? def.supportsGlobalDesktop
                                ? 'Global no Desktop'
                                : 'No app em foco'
                              : 'Navegador: em foco'}
                          </span>
                          {!hasKey ? (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-medium border border-white/[0.08] bg-white/[0.03] text-[#71717A]">
                              Sem tecla · Desativado
                            </span>
                          ) : !binding.enabled ? (
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-medium border border-white/[0.08] bg-white/[0.03] text-[#71717A]">
                              Desativado
                            </span>
                          ) : null}
                        </div>
                        <p className="text-xs text-[#A1A1AA] leading-relaxed">
                          {def.description}
                        </p>
                        {isElectronDesktop &&
                          desktopReg &&
                          !desktopReg.ok &&
                          binding.enabled &&
                          hasKey && (
                            <p className="text-[11px] text-amber-300">
                              {desktopReg.error}
                            </p>
                          )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setFeedback(null);
                            setCapturingId((prev) =>
                              prev === def.id ? null : def.id,
                            );
                          }}
                          className={`min-h-[36px] min-w-[116px] px-3 py-1.5 rounded-lg border text-xs font-semibold font-mono-tabular transition-all cursor-pointer ${
                            isCapturing
                              ? 'border-[#EF4444] bg-[#2D0B12] text-white bs-red-glow'
                              : binding.enabled && hasKey
                                ? 'border-white/[0.15] bg-[#140E10] hover:border-[#DC2626]/60 text-white'
                                : 'border-white/[0.08] bg-[#0B090A] hover:border-[#DC2626]/40 text-[#71717A] hover:text-[#D4D4D8]'
                          }`}
                        >
                          {isCapturing
                            ? 'Pressione a tecla... (Esc)'
                            : !hasKey
                              ? 'Sem atalho'
                              : binding.enabled
                                ? binding.label
                                : `(${binding.label})`}
                        </button>

                        <button
                          type="button"
                          disabled={!hasKey && !binding.enabled}
                          onClick={() => handleToggleEnabled(def.id)}
                          title={
                            !hasKey
                              ? 'Clique em "Sem atalho" para atribuir uma tecla primeiro'
                              : binding.enabled
                                ? 'Desativar atalho'
                                : 'Ativar atalho'
                          }
                          aria-label={
                            binding.enabled
                              ? `Desativar ${def.label}`
                              : `Ativar ${def.label}`
                          }
                          className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1 cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                            binding.enabled
                              ? 'border-white/[0.1] bg-[#120D0F] hover:bg-white/[0.06] text-[#E4E4E7]'
                              : 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200 hover:bg-emerald-900/40'
                          }`}
                        >
                          <Power className="w-3.5 h-3.5" />
                          <span>
                            {binding.enabled ? 'Desativar' : 'Ativar'}
                          </span>
                        </button>

                        <button
                          type="button"
                          disabled={!isCustom}
                          onClick={() => handleResetSingle(def.id)}
                          title={
                            isShortcutBindingAssigned(defaultBinding)
                              ? `Restaurar padrão (${defaultBinding.label})`
                              : 'Restaurar padrão (sem tecla)'
                          }
                          className="min-h-[36px] px-2.5 rounded-lg border border-white/[0.1] bg-[#120D0F] hover:bg-white/[0.06] text-xs font-medium text-[#A1A1AA] hover:text-white inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Padrão</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
