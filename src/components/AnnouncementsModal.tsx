import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Edit3,
  Loader2,
  Megaphone,
  Save,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type { OfficialAnnouncement } from '../shared/types';
import {
  deleteAdminAnnouncement,
  updateAdminAnnouncement,
} from '../lib/platformClient';

interface AnnouncementsModalProps {
  open: boolean;
  announcements: OfficialAnnouncement[];
  selectedAnnouncementId?: string | null;
  isAdmin?: boolean;
  onAnnouncementsChanged?: () => Promise<void> | void;
  onClose: () => void;
}

function formatDate(ts: number | null): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}

function linesToArray(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export function AnnouncementsModal({
  open,
  announcements,
  selectedAnnouncementId = null,
  isAdmin = false,
  onAnnouncementsChanged,
  onClose,
}: AnnouncementsModalProps) {
  const [activeId, setActiveId] = useState<string | null>(selectedAnnouncementId);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [adminNotice, setAdminNotice] = useState<string | null>(null);

  const [editVersion, setEditVersion] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editFeatures, setEditFeatures] = useState('');
  const [editImprovements, setEditImprovements] = useState('');
  const [editFixes, setEditFixes] = useState('');

  useEffect(() => {
    if (!open) return;
    if (
      selectedAnnouncementId &&
      announcements.some((a) => a.id === selectedAnnouncementId)
    ) {
      setActiveId(selectedAnnouncementId);
    } else if (
      activeId &&
      announcements.some((a) => a.id === activeId)
    ) {
      // Keep current selection when list refreshes after an edit
    } else if (announcements[0]) {
      setActiveId(announcements[0].id);
    } else {
      setActiveId(null);
    }
  }, [open, selectedAnnouncementId, announcements, activeId]);

  useEffect(() => {
    setEditing(false);
    setConfirmDelete(false);
    setAdminError(null);
    setAdminNotice(null);
  }, [activeId, open]);

  if (!open) return null;

  const current =
    announcements.find((a) => a.id === activeId) ?? announcements[0] ?? null;

  function startEdit(ann: OfficialAnnouncement) {
    setEditVersion(ann.version);
    setEditTitle(ann.title);
    setEditSummary(ann.summary);
    setEditFeatures(ann.features.join('\n'));
    setEditImprovements(ann.improvements.join('\n'));
    setEditFixes(ann.fixes.join('\n'));
    setEditing(true);
    setConfirmDelete(false);
    setAdminError(null);
    setAdminNotice(null);
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin || !current || saving) return;
    setSaving(true);
    setAdminError(null);
    setAdminNotice(null);
    try {
      await updateAdminAnnouncement(current.id, {
        version: editVersion.trim(),
        title: editTitle.trim(),
        summary: editSummary.trim(),
        features: linesToArray(editFeatures),
        improvements: linesToArray(editImprovements),
        fixes: linesToArray(editFixes),
      });
      setEditing(false);
      setAdminNotice('Comunicado atualizado com sucesso.');
      await onAnnouncementsChanged?.();
    } catch (err) {
      setAdminError(
        err instanceof Error ? err.message : 'Erro ao atualizar comunicado.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!isAdmin || !current || deleting) return;
    setDeleting(true);
    setAdminError(null);
    setAdminNotice(null);
    try {
      await deleteAdminAnnouncement(current.id);
      setConfirmDelete(false);
      setEditing(false);
      setActiveId(null);
      await onAnnouncementsChanged?.();
    } catch (err) {
      setAdminError(
        err instanceof Error ? err.message : 'Erro ao excluir comunicado.',
      );
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Comunicados oficiais e histórico de atualizações"
    >
      <div className="bs-fx-dialog bs-fx-border w-full max-w-2xl rounded-2xl border border-white/[0.14] bg-[#0B090D] p-5 sm:p-6 space-y-5 shadow-2xl my-auto max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-400/35 flex items-center justify-center shrink-0">
              <Megaphone className="w-4 h-4 text-amber-400" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-white">
                Novidades e Comunicados Oficiais
              </h2>
              <p className="text-[11px] text-[#A1A1AA]">
                Histórico transparente de versões, recursos e melhorias do BLACK STREAM
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar novidades"
            className="w-8 h-8 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-[#D4D4D8] inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {adminNotice && (
          <p className="text-xs text-emerald-300 bg-emerald-950/35 border border-emerald-500/30 rounded-xl px-3.5 py-2">
            {adminNotice}
          </p>
        )}
        {adminError && (
          <p className="text-xs text-[#FCA5A5] bg-red-950/40 border border-red-500/30 rounded-xl px-3.5 py-2">
            {adminError}
          </p>
        )}

        {announcements.length === 0 ? (
          <div className="rounded-xl border border-white/[0.08] bg-[#070609] p-6 text-center text-xs text-[#A1A1AA]">
            Nenhum comunicado oficial publicado ainda.
          </div>
        ) : (
          <div className="space-y-4">
            {announcements.length > 1 && (
              <div className="flex flex-wrap gap-2">
                {announcements.map((item) => {
                  const selected = current?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveId(item.id)}
                      className={`px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer transition-colors ${
                        selected
                          ? 'border-amber-400 bg-amber-500/20 text-white'
                          : 'border-white/[0.1] bg-[#070609] text-[#A1A1AA] hover:text-white'
                      }`}
                    >
                      v{item.version}
                    </button>
                  );
                })}
              </div>
            )}

            {current && !editing && (
              <article className="rounded-2xl border border-white/[0.1] bg-[#08070B] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-white/[0.07] pb-3">
                  <div className="space-y-1">
                    <span className="inline-block px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/35 text-[11px] font-mono-tabular font-semibold text-amber-300">
                      BLACK STREAM {current.version}
                    </span>
                    <h3 className="font-display text-base sm:text-lg font-bold text-white">
                      {current.title}
                    </h3>
                  </div>

                  <div className="flex flex-col items-end gap-1.5">
                    <span className="text-[11px] text-[#71717A]">
                      Publicado em {formatDate(current.publishedAt || current.createdAt)}
                    </span>

                    {isAdmin && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => startEdit(current)}
                          className="min-h-[28px] px-2.5 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-[11px] font-medium text-white inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          Editar
                        </button>

                        {confirmDelete ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={deleting}
                              onClick={() => void handleConfirmDelete()}
                              className="min-h-[28px] px-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-60"
                            >
                              {deleting ? 'Excluindo...' : 'Confirmar'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDelete(false)}
                              className="min-h-[28px] px-2 rounded-lg border border-white/[0.1] text-[11px] text-[#A1A1AA] hover:text-white cursor-pointer"
                            >
                              Cancelar
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDelete(true)}
                            aria-label="Excluir comunicado"
                            title="Excluir comunicado"
                            className="min-h-[28px] px-2 rounded-lg border border-red-500/30 text-[#FCA5A5] hover:bg-red-950/40 inline-flex items-center gap-1 text-[11px] cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                            Excluir
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <p className="text-xs sm:text-sm text-[#D4D4D8] leading-relaxed">
                  {current.summary}
                </p>

                {current.features.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5" />
                      Novidades
                    </h4>
                    <ul className="space-y-1.5 text-xs text-[#E4E4E7] list-disc pl-5">
                      {current.features.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {current.improvements.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-sky-300 flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Melhorias
                    </h4>
                    <ul className="space-y-1.5 text-xs text-[#E4E4E7] list-disc pl-5">
                      {current.improvements.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {current.fixes.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                      <Wrench className="w-3.5 h-3.5" />
                      Correções
                    </h4>
                    <ul className="space-y-1.5 text-xs text-[#E4E4E7] list-disc pl-5">
                      {current.fixes.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </article>
            )}

            {current && editing && isAdmin && (
              <form
                onSubmit={(e) => void handleSaveEdit(e)}
                className="rounded-2xl border border-amber-500/35 bg-[#08070B] p-5 space-y-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/[0.07]">
                  <span className="font-semibold text-amber-300">
                    Editando comunicado publicado (v{current.version})
                  </span>
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="text-[#A1A1AA] hover:text-white cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">
                      Versão
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={24}
                      value={editVersion}
                      onChange={(e) => setEditVersion(e.target.value)}
                      className="w-full min-h-[36px] px-3 py-1.5 rounded-xl border border-white/[0.12] bg-[#060508] text-white"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-[#A1A1AA] mb-1">
                      Título
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={140}
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full min-h-[36px] px-3 py-1.5 rounded-xl border border-white/[0.12] bg-[#060508] text-white"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-[#A1A1AA] mb-1">
                    Resumo
                  </label>
                  <textarea
                    rows={2}
                    maxLength={500}
                    value={editSummary}
                    onChange={(e) => setEditSummary(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-white/[0.12] bg-[#060508] text-white resize-y"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] text-emerald-300 mb-1">
                      Novidades (1 por linha)
                    </label>
                    <textarea
                      rows={4}
                      value={editFeatures}
                      onChange={(e) => setEditFeatures(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-xl border border-white/[0.12] bg-[#060508] text-white resize-y"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-sky-300 mb-1">
                      Melhorias (1 por linha)
                    </label>
                    <textarea
                      rows={4}
                      value={editImprovements}
                      onChange={(e) => setEditImprovements(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-xl border border-white/[0.12] bg-[#060508] text-white resize-y"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-amber-300 mb-1">
                      Correções (1 por linha)
                    </label>
                    <textarea
                      rows={4}
                      value={editFixes}
                      onChange={(e) => setEditFixes(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-xl border border-white/[0.12] bg-[#060508] text-white resize-y"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="min-h-[34px] px-3 rounded-lg border border-white/[0.1] text-[#A1A1AA] hover:text-white cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={saving || !editVersion.trim() || !editTitle.trim()}
                    className="min-h-[34px] px-4 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {saving ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    Salvar alterações
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
