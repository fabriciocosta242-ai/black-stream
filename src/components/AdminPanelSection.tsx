import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Edit3,
  HeartHandshake,
  Lock,
  Megaphone,
  Plus,
  RefreshCw,
  Save,
  Send,
  Shield,
  Trash2,
} from 'lucide-react';
import {
  createAdminAnnouncement,
  deleteAdminAnnouncement,
  fetchAdminAnnouncements,
  fetchAdminPixConfig,
  fetchAdminPixHistory,
  fetchAdminStatus,
  publishAdminAnnouncement,
  updateAdminAnnouncement,
  updateAdminPixConfig,
  type AdminStatusResponse,
} from '../lib/platformClient';
import { resolveApiUrl } from '../lib/apiBase';
import { fetchAdminStreamDiagnostics } from '../lib/streamClient';
import type {
  AdminStreamDiagnosticsResponse,
  OfficialAnnouncement,
  PixAdminHistoryResponse,
  PixConfigPublic,
  PixEnvironment,
  PixProviderId,
  PublicUser,
} from '../shared/types';

interface AdminPanelSectionProps {
  user: PublicUser | null;
  onUserUpdated?: (user: PublicUser) => void;
  onAnnouncementsChanged?: () => void;
}

function linesToArray(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function formatBrl(v: number): string {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function AdminPanelSection({
  user,
  onAnnouncementsChanged,
}: AdminPanelSectionProps) {
  const [adminStatus, setAdminStatus] = useState<AdminStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [subTab, setSubTab] = useState<'pix' | 'announcements' | 'streaming'>('pix');
  const [streamDiagnostics, setStreamDiagnostics] =
    useState<AdminStreamDiagnosticsResponse | null>(null);
  const [loadingStreamDiagnostics, setLoadingStreamDiagnostics] = useState(false);
  const [streamDiagnosticsError, setStreamDiagnosticsError] = useState<
    string | null
  >(null);

  // Pix config + history state
  const [pixConfig, setPixConfig] = useState<PixConfigPublic | null>(null);
  const [pixHistory, setPixHistory] = useState<PixAdminHistoryResponse | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [provider, setProvider] = useState<PixProviderId>('mercadopago');
  const [environment, setEnvironment] = useState<PixEnvironment>('production');
  const [projectName, setProjectName] = useState('BLACK STREAM');
  const [recipientLabel, setRecipientLabel] = useState('BLACK STREAM');
  const [minAmountBrl, setMinAmountBrl] = useState('1');
  const [maxAmountBrl, setMaxAmountBrl] = useState('5000');
  const [accessTokenInput, setAccessTokenInput] = useState('');
  const [webhookSecretInput, setWebhookSecretInput] = useState('');
  const [savingPix, setSavingPix] = useState(false);
  const [pixNotice, setPixNotice] = useState<string | null>(null);
  const [pixError, setPixError] = useState<string | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  // Announcements state
  const [announcements, setAnnouncements] = useState<OfficialAnnouncement[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [version, setVersion] = useState('');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [featuresText, setFeaturesText] = useState('');
  const [improvementsText, setImprovementsText] = useState('');
  const [fixesText, setFixesText] = useState('');
  const [savingAnnouncement, setSavingAnnouncement] = useState(false);
  const [announcementNotice, setAnnouncementNotice] = useState<string | null>(null);
  const [announcementError, setAnnouncementError] = useState<string | null>(null);

  const loadStreamDiagnostics = useCallback(async () => {
    setLoadingStreamDiagnostics(true);
    setStreamDiagnosticsError(null);
    try {
      const diag = await fetchAdminStreamDiagnostics();
      setStreamDiagnostics(diag);
    } catch (err) {
      setStreamDiagnosticsError(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar o diagnóstico de transmissão.',
      );
    } finally {
      setLoadingStreamDiagnostics(false);
    }
  }, []);

  const loadAdminData = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const status = await fetchAdminStatus();
      setAdminStatus(status);
      if (status.isAdmin) {
        const [cfg, hist, anns, diag] = await Promise.all([
          fetchAdminPixConfig(),
          fetchAdminPixHistory(),
          fetchAdminAnnouncements(),
          fetchAdminStreamDiagnostics().catch(() => null),
        ]);
        setPixConfig(cfg);
        setEnabled(cfg.enabled);
        setProvider(cfg.provider);
        setEnvironment(cfg.environment);
        setProjectName(cfg.projectName);
        setRecipientLabel(cfg.recipientLabel);
        setMinAmountBrl(String(cfg.minAmountBrl));
        setMaxAmountBrl(String(cfg.maxAmountBrl));
        setPixHistory(hist);
        setAnnouncements(anns);
        if (diag) {
          setStreamDiagnostics(diag);
        }
      }
    } catch {
      // ignore transient error
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData, user?.id, user?.role]);

  async function handleSavePixConfig(e: React.FormEvent) {
    e.preventDefault();
    setSavingPix(true);
    setPixNotice(null);
    setPixError(null);
    try {
      const updated = await updateAdminPixConfig({
        enabled,
        provider,
        environment,
        projectName,
        recipientLabel,
        minAmountBrl: Number(minAmountBrl) || 1,
        maxAmountBrl: Number(maxAmountBrl) || 5000,
        accessToken: accessTokenInput.trim() || undefined,
        webhookSecret: webhookSecretInput.trim() || undefined,
      });
      setPixConfig(updated);
      setAccessTokenInput('');
      setWebhookSecretInput('');
      setPixNotice('Configurações do Pix salvas com criptografia no servidor.');
      const hist = await fetchAdminPixHistory();
      setPixHistory(hist);
    } catch (err) {
      setPixError(
        err instanceof Error
          ? err.message
          : 'Não foi possível salvar a configuração Pix.',
      );
    } finally {
      setSavingPix(false);
    }
  }

  async function handleClearPixCredentials() {
    setSavingPix(true);
    setPixNotice(null);
    setPixError(null);
    try {
      const updated = await updateAdminPixConfig({ clearCredentials: true });
      setPixConfig(updated);
      setEnabled(updated.enabled);
      setAccessTokenInput('');
      setWebhookSecretInput('');
      setPixNotice('Credenciais do provedor Pix removidas.');
    } catch (err) {
      setPixError(
        err instanceof Error ? err.message : 'Erro ao limpar credenciais.',
      );
    } finally {
      setSavingPix(false);
    }
  }

  const [confirmDeleteAnnId, setConfirmDeleteAnnId] = useState<string | null>(
    null,
  );
  const editingAnnouncement = editingId
    ? announcements.find((a) => a.id === editingId) ?? null
    : null;

  function resetAnnouncementForm() {
    setEditingId(null);
    setVersion('');
    setTitle('');
    setSummary('');
    setFeaturesText('');
    setImprovementsText('');
    setFixesText('');
  }

  async function handleSubmitAnnouncement(publishNow: boolean) {
    setSavingAnnouncement(true);
    setAnnouncementNotice(null);
    setAnnouncementError(null);
    try {
      const payload = {
        version: version.trim(),
        title: title.trim(),
        summary: summary.trim(),
        features: linesToArray(featuresText),
        improvements: linesToArray(improvementsText),
        fixes: linesToArray(fixesText),
      };

      if (editingId) {
        const isAlreadyPublished = editingAnnouncement?.status === 'published';
        await updateAdminAnnouncement(editingId, payload);
        if (publishNow && !isAlreadyPublished) {
          await publishAdminAnnouncement(editingId);
          setAnnouncementNotice('Comunicado atualizado e publicado para a comunidade.');
        } else {
          setAnnouncementNotice(
            isAlreadyPublished
              ? 'Comunicado publicado atualizado com sucesso.'
              : 'Rascunho atualizado.',
          );
        }
      } else {
        await createAdminAnnouncement({ ...payload, publishNow });
        setAnnouncementNotice(
          publishNow
            ? 'Nova atualização publicada! Os usuários receberão uma notificação.'
            : 'Rascunho salvo com sucesso.',
        );
      }

      resetAnnouncementForm();
      setAnnouncements(await fetchAdminAnnouncements());
      onAnnouncementsChanged?.();
    } catch (err) {
      setAnnouncementError(
        err instanceof Error ? err.message : 'Erro ao salvar comunicado.',
      );
    } finally {
      setSavingAnnouncement(false);
    }
  }

  async function handlePublishExisting(id: string) {
    setAnnouncementError(null);
    try {
      await publishAdminAnnouncement(id);
      setAnnouncementNotice('Atualização publicada com sucesso!');
      setAnnouncements(await fetchAdminAnnouncements());
      onAnnouncementsChanged?.();
    } catch (err) {
      setAnnouncementError(
        err instanceof Error ? err.message : 'Erro ao publicar comunicado.',
      );
    }
  }

  async function handleDeleteAnnouncement(id: string) {
    setAnnouncementError(null);
    setAnnouncementNotice(null);
    try {
      await deleteAdminAnnouncement(id);
      setConfirmDeleteAnnId(null);
      if (editingId === id) resetAnnouncementForm();
      setAnnouncementNotice('Comunicado excluído com sucesso.');
      setAnnouncements(await fetchAdminAnnouncements());
      onAnnouncementsChanged?.();
    } catch (err) {
      setAnnouncementError(
        err instanceof Error ? err.message : 'Erro ao excluir comunicado.',
      );
    }
  }

  function handleStartEditDraft(item: OfficialAnnouncement) {
    setEditingId(item.id);
    setVersion(item.version);
    setTitle(item.title);
    setSummary(item.summary);
    setFeaturesText(item.features.join('\n'));
    setImprovementsText(item.improvements.join('\n'));
    setFixesText(item.fixes.join('\n'));
  }

  const resolvedWebhookPath = resolveApiUrl(`/api/pix/webhook/${provider}`);
  const webhookUrl = resolvedWebhookPath.startsWith('http://') || resolvedWebhookPath.startsWith('https://')
    ? resolvedWebhookPath
    : `${window.location.origin}${resolvedWebhookPath}`;

  return (
    <section className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-3.5">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Shield className="w-4 h-4 text-[#EF4444]" />
          <span>Administração</span>
        </div>
        {adminStatus?.isAdmin && (
          <span className="px-2.5 py-0.5 rounded-md border border-emerald-500/40 bg-emerald-950/35 text-[11px] font-semibold text-emerald-300">
            Administrador verificado
          </span>
        )}
      </div>

      {loadingStatus ? (
        <p className="text-xs text-[#A1A1AA]">Verificando permissões...</p>
      ) : !user ? (
        <div className="rounded-xl border border-white/[0.08] bg-[#080607] p-4 flex items-center gap-3 text-xs text-[#A1A1AA]">
          <Lock className="w-4 h-4 text-[#71717A] shrink-0" />
          <span>
            Faça login na sua conta na aba <strong>Perfil</strong> para acessar controles administrativos, quando autorizado.
          </span>
        </div>
      ) : !adminStatus?.isAdmin ? (
        <div className="rounded-xl border border-white/[0.08] bg-[#080607] p-4 flex items-center gap-3 text-xs text-[#A1A1AA]">
          <Lock className="w-4 h-4 text-[#71717A] shrink-0" />
          <span>
            Acesso restrito exclusivamente à conta proprietária do BLACK STREAM registrada no Supabase.
          </span>
        </div>
      ) : (
        /* Verified Admin Workspace */
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setSubTab('pix')}
              className={`min-h-[38px] px-4 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors ${
                subTab === 'pix'
                  ? 'border-[#EF4444] bg-[#24090F] text-white'
                  : 'border-white/[0.1] bg-[#080607] text-[#A1A1AA] hover:text-white'
              }`}
            >
              <HeartHandshake className="w-4 h-4 text-[#EF4444]" />
              Doações via Pix
            </button>

            <button
              type="button"
              onClick={() => setSubTab('announcements')}
              className={`min-h-[38px] px-4 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors ${
                subTab === 'announcements'
                  ? 'border-amber-400 bg-amber-950/35 text-white'
                  : 'border-white/[0.1] bg-[#080607] text-[#A1A1AA] hover:text-white'
              }`}
            >
              <Megaphone className="w-4 h-4 text-amber-400" />
              Atualizações e Comunicados
            </button>

            <button
              type="button"
              onClick={() => {
                setSubTab('streaming');
                void loadStreamDiagnostics();
              }}
              className={`min-h-[38px] px-4 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors ${
                subTab === 'streaming'
                  ? 'border-emerald-400 bg-emerald-950/35 text-white'
                  : 'border-white/[0.1] bg-[#080607] text-[#A1A1AA] hover:text-white'
              }`}
            >
              <Activity className="w-4 h-4 text-emerald-400" />
              Diagnóstico de Conexão
            </button>
          </div>

          {subTab === 'pix' ? (
            <div className="space-y-6">
              <form
                onSubmit={handleSavePixConfig}
                className="rounded-xl border border-white/[0.08] bg-[#080607] p-4 sm:p-5 space-y-4 text-xs"
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="font-semibold text-white text-sm">
                      Ativar apoio financeiro via Pix
                    </p>
                    <p className="text-[11px] text-[#A1A1AA]">
                      As credenciais são armazenadas criptografadas (AES-256-GCM) no servidor e nunca são enviadas ao navegador.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    onClick={() => setEnabled((prev) => !prev)}
                    className={`w-11 h-6 rounded-full p-0.5 transition-colors cursor-pointer shrink-0 ${
                      enabled ? 'bg-emerald-500' : 'bg-zinc-700'
                    }`}
                  >
                    <span
                      className={`block w-5 h-5 rounded-full bg-white transition-transform ${
                        enabled ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <label className="space-y-1">
                    <span className="block font-medium text-[#D4D4D8]">
                      Provedor oficial de pagamento
                    </span>
                    <select
                      value={provider}
                      onChange={(e) => setProvider(e.target.value as PixProviderId)}
                      className="w-full min-h-[38px] px-3 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white"
                    >
                      <option value="mercadopago">Mercado Pago (Pix API)</option>
                      <option value="asaas">Asaas (Pix API)</option>
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="block font-medium text-[#D4D4D8]">
                      Ambiente
                    </span>
                    <select
                      value={environment}
                      onChange={(e) => setEnvironment(e.target.value as PixEnvironment)}
                      className="w-full min-h-[38px] px-3 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white"
                    >
                      <option value="production">Produção</option>
                      <option value="sandbox">Sandbox (Testes)</option>
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="block font-medium text-[#D4D4D8]">
                      Nome do projeto
                    </span>
                    <input
                      type="text"
                      value={projectName}
                      onChange={(e) => setProjectName(e.target.value)}
                      className="w-full min-h-[38px] px-3 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="block font-medium text-[#D4D4D8]">
                      Identificação do recebedor
                    </span>
                    <input
                      type="text"
                      value={recipientLabel}
                      onChange={(e) => setRecipientLabel(e.target.value)}
                      className="w-full min-h-[38px] px-3 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="block font-medium text-[#D4D4D8]">
                      Valor mínimo (R$)
                    </span>
                    <input
                      type="number"
                      min={1}
                      step="0.5"
                      value={minAmountBrl}
                      onChange={(e) => setMinAmountBrl(e.target.value)}
                      className="w-full min-h-[38px] px-3 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white font-mono-tabular"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="block font-medium text-[#D4D4D8]">
                      Valor máximo (R$)
                    </span>
                    <input
                      type="number"
                      min={5}
                      step="1"
                      value={maxAmountBrl}
                      onChange={(e) => setMaxAmountBrl(e.target.value)}
                      className="w-full min-h-[38px] px-3 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white font-mono-tabular"
                    />
                  </label>
                </div>

                <div className="rounded-xl border border-white/[0.06] bg-[#060609] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#A1A1AA]">
                  <span>
                    Credenciais separadas por ambiente (alternar Sandbox ↔ Produção não sobrescreve o outro ambiente).
                  </span>
                  <div className="flex items-center gap-3 font-mono-tabular">
                    <span className={pixConfig?.hasSandboxAccessToken ? 'text-emerald-300' : 'text-[#71717A]'}>
                      Sandbox: {pixConfig?.hasSandboxAccessToken ? 'Configurado' : 'Pendente'}
                    </span>
                    <span className={pixConfig?.hasProductionAccessToken ? 'text-emerald-300' : 'text-[#71717A]'}>
                      Produção: {pixConfig?.hasProductionAccessToken ? 'Configurado' : 'Pendente'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-2 border-t border-white/[0.06]">
                  <label className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[#D4D4D8]">
                        Access Token ({environment === 'production' ? 'Produção' : 'Sandbox'})
                      </span>
                      {pixConfig?.hasAccessToken && (
                        <span className="text-[10px] font-mono-tabular text-emerald-300">
                          Configurado ({pixConfig.accessTokenMasked})
                        </span>
                      )}
                    </div>
                    <input
                      type="password"
                      value={accessTokenInput}
                      onChange={(e) => setAccessTokenInput(e.target.value)}
                      placeholder={
                        pixConfig?.hasAccessToken
                          ? 'Deixe em branco para manter o token deste ambiente'
                          : `Cole o Access Token de ${environment === 'production' ? 'Produção' : 'Sandbox'}`
                      }
                      className="w-full min-h-[38px] px-3 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white"
                    />
                  </label>

                  <label className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[#D4D4D8]">
                        Webhook Secret ({environment === 'production' ? 'Produção' : 'Sandbox'})
                      </span>
                      {pixConfig?.hasWebhookSecret && (
                        <span className="text-[10px] font-mono-tabular text-emerald-300">
                          Configurado ({pixConfig.webhookSecretMasked})
                        </span>
                      )}
                    </div>
                    <input
                      type="password"
                      value={webhookSecretInput}
                      onChange={(e) => setWebhookSecretInput(e.target.value)}
                      placeholder={
                        pixConfig?.hasWebhookSecret
                          ? 'Deixe em branco para manter o secret deste ambiente'
                          : `Segredo de webhook de ${environment === 'production' ? 'Produção' : 'Sandbox'}`
                      }
                      className="w-full min-h-[38px] px-3 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white"
                    />
                  </label>
                </div>

                {/* Webhook Endpoint Helper */}
                <div className="rounded-xl border border-white/[0.07] bg-[#050608] p-3 space-y-1">
                  <span className="block text-[11px] font-semibold text-[#D4D4D8]">
                    URL de Webhook oficial para configurar no painel do provedor:
                  </span>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 text-[11px] font-mono-tabular text-emerald-300 truncate">
                      {webhookUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(webhookUrl);
                        setCopiedWebhook(true);
                        window.setTimeout(() => setCopiedWebhook(false), 2000);
                      }}
                      className="px-2.5 py-1 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-[11px] text-white inline-flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      {copiedWebhook ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedWebhook ? 'Copiado' : 'Copiar URL'}
                    </button>
                  </div>
                </div>

                {pixNotice && (
                  <p className="text-emerald-300 bg-emerald-950/35 border border-emerald-500/30 rounded-xl px-3 py-2">
                    {pixNotice}
                  </p>
                )}
                {pixError && (
                  <p className="text-[#FCA5A5] bg-red-950/40 border border-red-500/30 rounded-xl px-3 py-2">
                    {pixError}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  {pixConfig?.hasAccessToken ? (
                    <button
                      type="button"
                      disabled={savingPix}
                      onClick={() => void handleClearPixCredentials()}
                      className="text-xs text-[#FCA5A5] hover:underline cursor-pointer"
                    >
                      Remover credenciais salvas
                    </button>
                  ) : (
                    <span />
                  )}

                  <button
                    type="submit"
                    disabled={savingPix}
                    className="bs-fx-btn min-h-[38px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
                  >
                    {savingPix ? 'Salvando...' : 'Salvar configuração Pix'}
                  </button>
                </div>
              </form>

              {/* Donations History (Aggregated, Zero Donor PII) */}
              <div className="rounded-xl border border-white/[0.08] bg-[#080607] p-4 sm:p-5 space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold text-white text-sm">
                    Histórico de Doações (somente resumo financeiro)
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="rounded-xl border border-white/[0.07] bg-[#0B0D10] p-3">
                    <span className="block text-[11px] text-[#A1A1AA]">
                      Total arrecadado
                    </span>
                    <span className="mt-1 block font-display text-lg font-bold text-emerald-300 font-mono-tabular">
                      {formatBrl(pixHistory?.totalConfirmedBrl ?? 0)}
                    </span>
                  </div>
                  <div className="rounded-xl border border-white/[0.07] bg-[#0B0D10] p-3">
                    <span className="block text-[11px] text-[#A1A1AA]">
                      Contribuições confirmadas
                    </span>
                    <span className="mt-1 block font-display text-lg font-bold text-white font-mono-tabular">
                      {pixHistory?.confirmedCount ?? 0}
                    </span>
                  </div>
                  <div className="rounded-xl border border-white/[0.07] bg-[#0B0D10] p-3">
                    <span className="block text-[11px] text-[#A1A1AA]">
                      Aguardando pagamento
                    </span>
                    <span className="mt-1 block font-display text-lg font-bold text-amber-300 font-mono-tabular">
                      {pixHistory?.pendingCount ?? 0}
                    </span>
                  </div>
                </div>

                {pixHistory && pixHistory.charges.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead>
                        <tr className="border-b border-white/[0.08] text-[#71717A]">
                          <th className="py-2 pr-3">ID Cobrança</th>
                          <th className="py-2 pr-3">Provedor</th>
                          <th className="py-2 pr-3">Valor</th>
                          <th className="py-2 pr-3">Status</th>
                          <th className="py-2">Data</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.05]">
                        {pixHistory.charges.slice(0, 20).map((c) => (
                          <tr key={c.id} className="text-[#D4D4D8]">
                            <td className="py-2 pr-3 font-mono-tabular">{c.id}</td>
                            <td className="py-2 pr-3 uppercase">{c.provider}</td>
                            <td className="py-2 pr-3 font-mono-tabular font-semibold text-white">
                              {formatBrl(c.amountBrl)}
                            </td>
                            <td className="py-2 pr-3">
                              <span
                                className={
                                  c.status === 'paid'
                                    ? 'text-emerald-300 font-semibold'
                                    : c.status === 'pending'
                                      ? 'text-amber-300'
                                      : 'text-[#71717A]'
                                }
                              >
                                {c.status === 'paid'
                                  ? 'Confirmado'
                                  : c.status === 'pending'
                                    ? 'Pendente'
                                    : c.status === 'expired'
                                      ? 'Expirado'
                                      : 'Cancelado'}
                              </span>
                            </td>
                            <td className="py-2 font-mono-tabular text-[#A1A1AA]">
                              {new Date(c.paidAt || c.createdAt).toLocaleString('pt-BR')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-[#71717A]">Nenhuma cobrança registrada até o momento.</p>
                )}
              </div>
            </div>
          ) : subTab === 'announcements' ? (
            /* Official Announcements Management */
            <div className="space-y-6 text-xs">
              <div className="rounded-xl border border-white/[0.08] bg-[#080607] p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-semibold text-white text-sm">
                    {editingId
                      ? 'Editar rascunho de atualização'
                      : 'Criar comunicado oficial de atualização'}
                  </h3>
                  {editingId && (
                    <button
                      type="button"
                      onClick={resetAnnouncementForm}
                      className="text-xs text-[#A1A1AA] hover:text-white cursor-pointer"
                    >
                      Cancelar edição
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="space-y-1">
                    <span className="block font-medium text-[#D4D4D8]">
                      Versão
                    </span>
                    <input
                      type="text"
                      value={version}
                      onChange={(e) => setVersion(e.target.value)}
                      placeholder="Ex.: 2.1"
                      className="w-full min-h-[38px] px-3 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white"
                    />
                  </label>

                  <label className="sm:col-span-2 space-y-1">
                    <span className="block font-medium text-[#D4D4D8]">
                      Título do comunicado
                    </span>
                    <input
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="Ex.: BLACK STREAM 2.1 — Nova atualização disponível!"
                      className="w-full min-h-[38px] px-3 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white"
                    />
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="block font-medium text-[#D4D4D8]">
                    Resumo
                  </span>
                  <textarea
                    rows={2}
                    value={summary}
                    onChange={(e) => setSummary(e.target.value)}
                    placeholder="Descreva os destaques desta versão para a comunidade..."
                    className="w-full px-3 py-2 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white resize-none"
                  />
                </label>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <label className="space-y-1">
                    <span className="block font-medium text-emerald-300">
                      Novidades (1 por linha)
                    </span>
                    <textarea
                      rows={4}
                      value={featuresText}
                      onChange={(e) => setFeaturesText(e.target.value)}
                      placeholder="Central de notificações&#10;Status de presença"
                      className="w-full px-3 py-2 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="block font-medium text-sky-300">
                      Melhorias (1 por linha)
                    </span>
                    <textarea
                      rows={4}
                      value={improvementsText}
                      onChange={(e) => setImprovementsText(e.target.value)}
                      placeholder="Otimização de vídeo em alta definição&#10;Sincronização em tempo real"
                      className="w-full px-3 py-2 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="block font-medium text-amber-300">
                      Correções (1 por linha)
                    </span>
                    <textarea
                      rows={4}
                      value={fixesText}
                      onChange={(e) => setFixesText(e.target.value)}
                      placeholder="Estabilidade WebRTC&#10;Ajustes visuais no perfil"
                      className="w-full px-3 py-2 rounded-xl border border-white/[0.12] bg-[#0B0D10] text-white"
                    />
                  </label>
                </div>

                {announcementNotice && (
                  <p className="text-emerald-300 bg-emerald-950/35 border border-emerald-500/30 rounded-xl px-3 py-2">
                    {announcementNotice}
                  </p>
                )}
                {announcementError && (
                  <p className="text-[#FCA5A5] bg-red-950/40 border border-red-500/30 rounded-xl px-3 py-2">
                    {announcementError}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
                  {editingAnnouncement?.status === 'published' ? (
                    <button
                      type="button"
                      disabled={savingAnnouncement}
                      onClick={() => void handleSubmitAnnouncement(false)}
                      className="bs-fx-btn min-h-[38px] px-5 rounded-xl bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      Salvar alterações
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={savingAnnouncement}
                        onClick={() => void handleSubmitAnnouncement(false)}
                        className="min-h-[38px] px-4 rounded-xl border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Salvar rascunho
                      </button>
                      <button
                        type="button"
                        disabled={savingAnnouncement}
                        onClick={() => void handleSubmitAnnouncement(true)}
                        className="bs-fx-btn min-h-[38px] px-5 rounded-xl bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Send className="w-3.5 h-3.5" />
                        {editingId ? 'Salvar e publicar' : 'Publicar atualização'}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Existing Announcements & Drafts */}
              <div className="space-y-2.5">
                <h3 className="font-semibold text-white text-sm">
                  Rascunhos e Comunicados Publicados ({announcements.length})
                </h3>
                {announcements.map((item) => (
                  <article
                    key={item.id}
                    className="rounded-xl border border-white/[0.08] bg-[#080607] p-4 flex flex-wrap items-start justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded-md bg-white/[0.06] text-[11px] font-mono-tabular font-semibold text-white">
                          v{item.version}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                            item.status === 'published'
                              ? 'bg-emerald-950/50 border border-emerald-500/35 text-emerald-300'
                              : 'bg-amber-950/40 border border-amber-500/35 text-amber-200'
                          }`}
                        >
                          {item.status === 'published' ? 'Publicado' : 'Rascunho'}
                        </span>
                      </div>
                      <h4 className="font-semibold text-white text-sm">
                        {item.title}
                      </h4>
                      <p className="text-[#A1A1AA] line-clamp-2">{item.summary}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleStartEditDraft(item)}
                        className="min-h-[32px] px-3 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-white inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" />
                        Editar
                      </button>
                      {item.status === 'draft' && (
                        <button
                          type="button"
                          onClick={() => void handlePublishExisting(item.id)}
                          className="min-h-[32px] px-3 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Send className="w-3 h-3" />
                          Publicar
                        </button>
                      )}
                      {confirmDeleteAnnId === item.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleDeleteAnnouncement(item.id)}
                            className="min-h-[32px] px-2.5 rounded-lg bg-red-600 hover:bg-red-500 text-white font-semibold cursor-pointer"
                          >
                            Confirmar
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteAnnId(null)}
                            className="min-h-[32px] px-2 rounded-lg border border-white/[0.1] text-[#A1A1AA] hover:text-white cursor-pointer"
                          >
                            Cancelar
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteAnnId(item.id)}
                          aria-label="Excluir comunicado"
                          title="Excluir comunicado"
                          className="min-h-[32px] px-2.5 rounded-lg border border-red-500/30 text-[#FCA5A5] hover:bg-red-950/40 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </div>
          ) : (
            /* Owner-Only Streaming & Connection Diagnostics (LiveKit / P2P / STUN / Cloudflare TURN) */
            <div className="space-y-5 text-xs">
              <div className="rounded-xl border border-white/[0.08] bg-[#080607] p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-semibold text-white text-sm">
                      Diagnóstico de Conexão e Transporte (Automático)
                    </h3>
                    <p className="text-[11px] text-[#A1A1AA]">
                      Visível apenas no painel administrativo. Os usuários não selecionam transporte manualmente: LiveKit (primário) → WebRTC P2P → STUN → Cloudflare TURN.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={loadingStreamDiagnostics}
                    onClick={() => void loadStreamDiagnostics()}
                    className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 text-emerald-400 ${loadingStreamDiagnostics ? 'animate-spin' : ''}`}
                    />
                    Atualizar
                  </button>
                </div>

                {streamDiagnosticsError && (
                  <p className="text-[#FCA5A5] bg-red-950/40 border border-red-500/30 rounded-xl px-3 py-2">
                    {streamDiagnosticsError}
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="rounded-xl border border-white/[0.07] bg-[#0B0D10] p-3 space-y-1">
                    <span className="block text-[11px] text-[#A1A1AA]">
                      LiveKit Cloud (Primário)
                    </span>
                    <span
                      className={`block font-semibold text-sm ${
                        streamDiagnostics?.livekitStatus === 'ok'
                          ? 'text-emerald-300'
                          : streamDiagnostics?.livekitStatus === 'bandwidth-exceeded'
                            ? 'text-amber-300'
                            : 'text-[#FCA5A5]'
                      }`}
                    >
                      {!streamDiagnostics
                        ? 'Carregando...'
                        : streamDiagnostics.livekitStatus === 'ok'
                          ? 'Ativo e operacional'
                          : streamDiagnostics.livekitStatus === 'bandwidth-exceeded'
                            ? 'Franquia excedida (fallback P2P)'
                            : streamDiagnostics.livekitStatus === 'unconfigured'
                              ? 'Não configurado (P2P automático)'
                              : streamDiagnostics.livekitStatus === 'unknown'
                                ? 'Pronto (aguardando primeira sala)'
                                : 'Indisponível (fallback P2P)'}
                    </span>
                    {streamDiagnostics?.livekitDetail && (
                      <span className="block text-[11px] text-[#71717A] truncate">
                        {streamDiagnostics.livekitDetail}
                      </span>
                    )}
                  </div>

                  <div className="rounded-xl border border-white/[0.07] bg-[#0B0D10] p-3 space-y-1">
                    <span className="block text-[11px] text-[#A1A1AA]">
                      Contingência TURN / STUN
                    </span>
                    <span
                      className={`block font-semibold text-sm ${
                        streamDiagnostics?.hasTurn
                          ? 'text-emerald-300'
                          : 'text-amber-300'
                      }`}
                    >
                      {!streamDiagnostics
                        ? 'Carregando...'
                        : streamDiagnostics.hasTurn
                          ? streamDiagnostics.turnProviderLabel
                          : 'Somente STUN (TURN ausente)'}
                    </span>
                    <span className="block text-[11px] text-[#71717A]">
                      {streamDiagnostics?.hasTurnTls443
                        ? 'TURN sobre TLS (porta 443) ativo'
                        : streamDiagnostics?.hasTurn
                          ? 'TURN configurado'
                          : 'Sem relay TURN configurado'}
                    </span>
                  </div>

                  <div className="rounded-xl border border-white/[0.07] bg-[#0B0D10] p-3 space-y-1">
                    <span className="block text-[11px] text-[#A1A1AA]">
                      Salas ativas agora
                    </span>
                    <span className="block font-display text-lg font-bold text-white font-mono-tabular">
                      {streamDiagnostics?.activeStreamsCount ?? 0}
                    </span>
                    <span className="block text-[11px] text-[#71717A]">
                      LiveKit primário + P2P automático
                    </span>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.08] bg-[#080607] p-4 sm:p-5 space-y-3">
                <h3 className="font-semibold text-white text-sm">
                  Transmissões Ativas em Tempo Real
                </h3>

                {streamDiagnostics && streamDiagnostics.streams.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead>
                        <tr className="border-b border-white/[0.08] text-[#71717A]">
                          <th className="py-2 pr-3">Sala / Host</th>
                          <th className="py-2 pr-3">Modo</th>
                          <th className="py-2 pr-3">Transporte</th>
                          <th className="py-2 pr-3">Rota P2P / ICE</th>
                          <th className="py-2 pr-3">Qualidade</th>
                          <th className="py-2">Espectadores</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.05]">
                        {streamDiagnostics.streams.map((item) => (
                          <tr key={item.roomName} className="text-[#D4D4D8]">
                            <td className="py-2 pr-3">
                              <span className="block font-semibold text-white">
                                {item.title}
                              </span>
                              <span className="block text-[10px] text-[#71717A] font-mono-tabular">
                                {item.hostName} · {item.roomName}
                              </span>
                            </td>
                            <td className="py-2 pr-3">
                              <span
                                className={`px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                                  item.streamMode === 'guest-private'
                                    ? 'bg-[#260B11] border border-[#DC2626]/40 text-[#FCA5A5]'
                                    : 'bg-white/[0.06] text-white'
                                }`}
                              >
                                {item.streamMode === 'guest-private'
                                  ? 'Live Privada (Visitante)'
                                  : 'Amigos'}
                              </span>
                            </td>
                            <td className="py-2 pr-3">
                              <span className="font-semibold text-white">
                                {item.transport === 'p2p'
                                  ? 'WebRTC P2P'
                                  : 'LiveKit SFU'}
                              </span>
                              <span className="block text-[10px] text-[#71717A]">
                                {item.transportReason}
                              </span>
                            </td>
                            <td className="py-2 pr-3 font-mono-tabular">
                              {item.transport === 'livekit'
                                ? 'LiveKit Cloud'
                                : item.p2pConnectionPath === 'turn-relay'
                                  ? 'Cloudflare TURN Relay'
                                  : item.p2pConnectionPath === 'direct-stun'
                                    ? 'STUN Direto'
                                    : 'Aguardando ICE'}
                            </td>
                            <td className="py-2 pr-3 font-mono-tabular">
                              {item.quality} · {item.fps} FPS
                              {item.hasTabAudio ? ' · Áudio' : ''}
                            </td>
                            <td className="py-2 font-mono-tabular font-semibold text-white">
                              {item.viewerCount}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-[#71717A]">
                    Nenhuma transmissão ativa no momento.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
