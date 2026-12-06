import { useCallback, useEffect, useState } from 'react';
import {
  Bug,
  CheckCircle2,
  Clock,
  Lightbulb,
  Loader2,
  Lock,
  MessageSquareWarning,
  RotateCcw,
  Send,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';
import type {
  FeedbackCategory,
  FeedbackReportPublic,
  FeedbackStatus,
} from '../shared/types';
import {
  createFeedbackReport,
  deleteFeedbackReport,
  fetchFeedbackReports,
  toggleFeedbackLike,
  updateFeedbackStatus,
} from '../lib/platformClient';

interface FeedbackCenterModalProps {
  open: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  refreshToken?: number;
  onClose: () => void;
  onGoToAccount: () => void;
}

const CATEGORY_OPTIONS: Array<{
  value: FeedbackCategory;
  label: string;
  badgeClass: string;
}> = [
  {
    value: 'bug',
    label: 'Bug / Erro',
    badgeClass: 'bg-red-950/50 border-red-500/40 text-red-300',
  },
  {
    value: 'complaint',
    label: 'Reclamação',
    badgeClass: 'bg-orange-950/50 border-orange-500/40 text-orange-300',
  },
  {
    value: 'suggestion',
    label: 'Sugestão',
    badgeClass: 'bg-sky-950/50 border-sky-500/40 text-sky-300',
  },
];

function getCategoryMeta(category: FeedbackCategory) {
  return (
    CATEGORY_OPTIONS.find((opt) => opt.value === category) ??
    CATEGORY_OPTIONS[1]
  );
}

function getCategoryIcon(category: FeedbackCategory) {
  if (category === 'bug') return <Bug className="w-3 h-3" />;
  if (category === 'suggestion') return <Lightbulb className="w-3 h-3" />;
  return <MessageSquareWarning className="w-3 h-3" />;
}

function formatReportDate(ts: number): string {
  try {
    return new Date(ts).toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function FeedbackCenterModal({
  open,
  isAuthenticated,
  isAdmin,
  refreshToken = 0,
  onClose,
  onGoToAccount,
}: FeedbackCenterModalProps) {
  const [reports, setReports] = useState<FeedbackReportPublic[]>([]);
  const [counts, setCounts] = useState({ total: 0, pending: 0, resolved: 0 });
  const [statusFilter, setStatusFilter] = useState<'all' | FeedbackStatus>('all');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // New report form (authenticated users only)
  const [showComposer, setShowComposer] = useState(false);
  const [category, setCategory] = useState<FeedbackCategory>('bug');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Per-item action busy states
  const [likingId, setLikingId] = useState<string | null>(null);
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadReports = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setErrorMsg(null);
      try {
        const data = await fetchFeedbackReports(statusFilter);
        setReports(data.reports);
        setCounts(data.counts);
      } catch (err) {
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Erro ao carregar reclamações e sugestões.',
        );
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [statusFilter],
  );

  useEffect(() => {
    if (!open) return;
    void loadReports(false);
  }, [open, loadReports]);

  useEffect(() => {
    if (!open || !refreshToken) return;
    void loadReports(true);
  }, [open, refreshToken, loadReports]);

  if (!open) return null;

  async function handlePublish(e: React.FormEvent) {
    e.preventDefault();
    if (!isAuthenticated || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await createFeedbackReport({
        category,
        title: title.trim(),
        description: description.trim(),
      });
      setTitle('');
      setDescription('');
      setShowComposer(false);
      setNoticeMsg('Seu relato foi publicado com sucesso!');
      await loadReports(true);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Não foi possível publicar.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleLike(report: FeedbackReportPublic) {
    if (likingId) return;
    setLikingId(report.id);
    setErrorMsg(null);
    // Optimistic like update for snappy feedback
    setReports((prev) =>
      prev.map((item) =>
        item.id === report.id
          ? {
              ...item,
              viewerHasLiked: !item.viewerHasLiked,
              likesCount: Math.max(
                0,
                item.likesCount + (item.viewerHasLiked ? -1 : 1),
              ),
            }
          : item,
      ),
    );
    try {
      const updated = await toggleFeedbackLike(report.id);
      setReports((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
    } catch (err) {
      // Revert optimistic update on failure
      setReports((prev) =>
        prev.map((item) => (item.id === report.id ? report : item)),
      );
      setErrorMsg(
        err instanceof Error ? err.message : 'Erro ao atualizar curtida.',
      );
    } finally {
      setLikingId(null);
    }
  }

  async function handleToggleStatus(report: FeedbackReportPublic) {
    if (!isAdmin || updatingStatusId) return;
    const nextStatus: FeedbackStatus =
      report.status === 'resolved' ? 'pending' : 'resolved';
    setUpdatingStatusId(report.id);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await updateFeedbackStatus(report.id, nextStatus);
      setNoticeMsg(
        nextStatus === 'resolved'
          ? 'Relato marcado como Resolvido.'
          : 'Relato reaberto como Pendente.',
      );
      await loadReports(true);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Erro ao alterar status.',
      );
    } finally {
      setUpdatingStatusId(null);
    }
  }

  async function handleDelete(reportId: string) {
    if (!isAdmin || deletingId) return;
    setDeletingId(reportId);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await deleteFeedbackReport(reportId);
      setConfirmDeleteId(null);
      setNoticeMsg('Relato excluído com sucesso.');
      await loadReports(true);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Erro ao excluir relato.',
      );
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-black/80 backdrop-blur-sm overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Central de reclamações, bugs e sugestões"
    >
      <div className="bs-fx-dialog bs-fx-border w-full max-w-2xl rounded-2xl border border-white/[0.14] bg-[#0B090E] shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/[0.08] bg-[#08060A] flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-orange-500/15 border border-orange-400/35 flex items-center justify-center shrink-0">
              <MessageSquareWarning className="w-4 h-4 text-orange-400" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base sm:text-lg font-bold text-white truncate">
                Reclamações, Bugs e Sugestões
              </h2>
              <p className="text-[11px] text-[#A1A1AA]">
                Relate problemas ou sugira melhorias e apoie relatos da comunidade com curtidas
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar central de reclamações"
            className="w-8 h-8 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-[#D4D4D8] inline-flex items-center justify-center cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Filter bar & New report CTA */}
        <div className="px-5 py-3 border-b border-white/[0.08] bg-[#0D0A10] flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filtrar relatos por status">
            {(
              [
                { id: 'all', label: `Todos (${counts.total})` },
                { id: 'pending', label: `Pendentes (${counts.pending})` },
                { id: 'resolved', label: `Resolvidos (${counts.resolved})` },
              ] as const
            ).map((tab) => {
              const active = statusFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'border-[var(--bs-accent)]/60 bg-[var(--bs-accent)]/15 text-white'
                      : 'border-white/[0.08] bg-white/[0.03] hover:bg-white/[0.07] text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {isAuthenticated ? (
            <button
              type="button"
              onClick={() => {
                setShowComposer((prev) => !prev);
                setErrorMsg(null);
              }}
              className="bs-fx-btn min-h-[34px] px-3.5 rounded-xl bg-[var(--bs-accent)] hover:bg-[var(--bs-accent-bright)] text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              {showComposer ? 'Fechar formulário' : 'Novo relato'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                onClose();
                onGoToAccount();
              }}
              className="min-h-[34px] px-3 rounded-xl border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-[#E4E4E7] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5 text-orange-400" />
              Entrar para publicar
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {!isAuthenticated && (
            <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-2.5 text-xs text-[#D4D4D8] flex flex-wrap items-center justify-between gap-2">
              <span>
                Visitantes podem visualizar relatos e curtir para priorizá-los. Para publicar novos relatos, faça login na sua conta.
              </span>
            </div>
          )}

          {/* Composer for authenticated users */}
          {isAuthenticated && showComposer && (
            <form
              onSubmit={(e) => void handlePublish(e)}
              className="rounded-2xl border border-white/[0.12] bg-[#08060B] p-4 space-y-3 text-xs"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                {CATEGORY_OPTIONS.map((opt) => {
                  const selected = category === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setCategory(opt.value)}
                      className={`px-3 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                        selected
                          ? opt.badgeClass
                          : 'border-white/[0.1] bg-white/[0.03] text-[#A1A1AA] hover:text-white'
                      }`}
                    >
                      {getCategoryIcon(opt.value)}
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div>
                <label
                  htmlFor="feedback-title"
                  className="block text-[11px] font-medium text-[#D4D4D8] mb-1"
                >
                  Título do relato
                </label>
                <input
                  id="feedback-title"
                  type="text"
                  required
                  minLength={3}
                  maxLength={120}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Ex.: Áudio fica baixo ao compartilhar janela do jogo"
                  className="w-full min-h-[38px] px-3 py-2 rounded-xl border border-white/[0.12] bg-[#060508] text-white placeholder-[#52525B] text-xs focus:outline-none focus:border-[var(--bs-accent)]"
                />
              </div>

              <div>
                <label
                  htmlFor="feedback-description"
                  className="block text-[11px] font-medium text-[#D4D4D8] mb-1"
                >
                  Detalhes
                </label>
                <textarea
                  id="feedback-description"
                  required
                  minLength={6}
                  maxLength={1200}
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Explique o que aconteceu, como reproduzir ou qual melhoria gostaria de ver..."
                  className="w-full px-3 py-2 rounded-xl border border-white/[0.12] bg-[#060508] text-white placeholder-[#52525B] text-xs focus:outline-none focus:border-[var(--bs-accent)] resize-y"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowComposer(false)}
                  className="min-h-[34px] px-3 rounded-lg border border-white/[0.1] text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting || title.trim().length < 3 || description.trim().length < 6}
                  className="min-h-[34px] px-4 rounded-lg bg-[var(--bs-accent)] hover:bg-[var(--bs-accent-bright)] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {submitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  Publicar relato
                </button>
              </div>
            </form>
          )}

          {noticeMsg && (
            <p className="text-xs text-emerald-300 bg-emerald-950/35 border border-emerald-500/30 rounded-xl px-3.5 py-2">
              {noticeMsg}
            </p>
          )}

          {errorMsg && (
            <p className="text-xs text-[#FCA5A5] bg-red-950/40 border border-red-500/30 rounded-xl px-3.5 py-2">
              {errorMsg}
            </p>
          )}

          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-[#A1A1AA]">
              <Loader2 className="w-4 h-4 animate-spin" />
              Carregando relatos...
            </div>
          ) : reports.length === 0 ? (
            <div className="rounded-2xl border border-white/[0.08] bg-[#070609] p-8 text-center space-y-2">
              <MessageSquareWarning className="w-7 h-7 text-[#52525B] mx-auto" />
              <p className="text-sm font-semibold text-white">
                Nenhum relato nesta categoria ainda
              </p>
              <p className="text-xs text-[#A1A1AA] max-w-sm mx-auto">
                {statusFilter === 'resolved'
                  ? 'Nenhum item foi marcado como resolvido ainda.'
                  : 'Encontrou um bug ou tem uma ideia para o BLACK STREAM? Publique o primeiro relato!'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {reports.map((report) => {
                const catMeta = getCategoryMeta(report.category);
                const isResolved = report.status === 'resolved';
                return (
                  <article
                    key={report.id}
                    className={`rounded-2xl border p-4 space-y-2.5 transition-colors ${
                      isResolved
                        ? 'border-emerald-500/25 bg-[#070B09]'
                        : 'border-white/[0.1] bg-[#08070B]'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold inline-flex items-center gap-1 ${catMeta.badgeClass}`}
                        >
                          {getCategoryIcon(report.category)}
                          {catMeta.label}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold inline-flex items-center gap-1 ${
                            isResolved
                              ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-300'
                              : 'bg-amber-950/45 border-amber-500/40 text-amber-300'
                          }`}
                        >
                          {isResolved ? (
                            <CheckCircle2 className="w-3 h-3" />
                          ) : (
                            <Clock className="w-3 h-3" />
                          )}
                          {isResolved ? 'Resolvido' : 'Pendente'}
                        </span>
                      </div>

                      <span className="text-[11px] text-[#71717A]">
                        {formatReportDate(report.createdAt)}
                      </span>
                    </div>

                    <div className="space-y-1">
                      <h3 className="text-sm font-bold text-white leading-snug">
                        {report.title}
                      </h3>
                      <p className="text-xs text-[#D4D4D8] leading-relaxed whitespace-pre-line break-words">
                        {report.description}
                      </p>
                    </div>

                    <div className="pt-2 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-[11px] text-[#A1A1AA]">
                        <span className="font-medium text-[#E4E4E7]">
                          {report.authorName}
                        </span>
                        <span>@{report.authorUsername}</span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={likingId === report.id}
                          onClick={() => void handleToggleLike(report)}
                          aria-pressed={report.viewerHasLiked}
                          title={
                            report.viewerHasLiked
                              ? 'Remover curtida'
                              : 'Curtir este relato'
                          }
                          className={`min-h-[30px] px-2.5 rounded-lg border text-xs font-semibold font-mono-tabular inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60 ${
                            report.viewerHasLiked
                              ? 'border-[var(--bs-accent)]/60 bg-[var(--bs-accent)]/20 text-white'
                              : 'border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.09] text-[#D4D4D8]'
                          }`}
                        >
                          <ThumbsUp
                            className={`w-3.5 h-3.5 ${
                              report.viewerHasLiked
                                ? 'text-[var(--bs-accent-bright)]'
                                : ''
                            }`}
                          />
                          <span>{report.likesCount}</span>
                        </button>

                        {/* Admin moderation controls (verified owner only; enforced on backend) */}
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              disabled={updatingStatusId === report.id}
                              onClick={() => void handleToggleStatus(report)}
                              className={`min-h-[30px] px-2.5 rounded-lg border text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-60 ${
                                isResolved
                                  ? 'border-amber-500/35 bg-amber-950/30 hover:bg-amber-950/50 text-amber-200'
                                  : 'border-emerald-500/35 bg-emerald-950/30 hover:bg-emerald-950/50 text-emerald-200'
                              }`}
                            >
                              {isResolved ? (
                                <>
                                  <RotateCcw className="w-3 h-3" />
                                  Reabrir
                                </>
                              ) : (
                                <>
                                  <CheckCircle2 className="w-3 h-3" />
                                  Marcar resolvido
                                </>
                              )}
                            </button>

                            {confirmDeleteId === report.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={deletingId === report.id}
                                  onClick={() => void handleDelete(report.id)}
                                  className="min-h-[30px] px-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-60"
                                >
                                  Confirmar
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="min-h-[30px] px-2 rounded-lg border border-white/[0.1] text-[11px] text-[#A1A1AA] hover:text-white cursor-pointer"
                                >
                                  Cancelar
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(report.id)}
                                aria-label="Excluir relato"
                                title="Excluir relato"
                                className="min-h-[30px] px-2 rounded-lg border border-red-500/30 text-[#FCA5A5] hover:bg-red-950/40 inline-flex items-center justify-center cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
