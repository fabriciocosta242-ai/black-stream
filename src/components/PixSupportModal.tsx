import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Heart,
  QrCode,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  createPixCharge,
  fetchPixChargeStatus,
  fetchPixSupportStatus,
  type PixPublicSupportStatus,
} from '../lib/platformClient';
import { buildRealtimeWsUrl } from '../lib/realtimeClient';
import type { PixChargePublic, RealtimeServerEvent } from '../shared/types';

interface PixSupportModalProps {
  open: boolean;
  onClose: () => void;
  onOpenAdminSettings?: () => void;
}

const SUGGESTED_AMOUNTS_BRL = [5, 10, 20, 50];

function formatBrl(value: number): string {
  return value.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

function formatCountdown(expiresAt: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((expiresAt - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function PixSupportModal({
  open,
  onClose,
  onOpenAdminSettings,
}: PixSupportModalProps) {
  const [status, setStatus] = useState<PixPublicSupportStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [selectedAmount, setSelectedAmount] = useState<number>(10);
  const [customAmountStr, setCustomAmountStr] = useState('');
  const [useCustomAmount, setUseCustomAmount] = useState(false);

  const [creatingCharge, setCreatingCharge] = useState(false);
  const [charge, setCharge] = useState<PixChargePublic | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [checkingPayment, setCheckingPayment] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    setLoadingStatus(true);
    setErrorMsg(null);
    void fetchPixSupportStatus()
      .then((res) => {
        if (active) setStatus(res);
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : 'Não foi possível verificar o sistema Pix.',
          );
        }
      })
      .finally(() => {
        if (active) setLoadingStatus(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  // Countdown tick while a charge is pending
  useEffect(() => {
    if (!open || !charge || charge.status !== 'pending') return undefined;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open, charge?.id, charge?.status]);

  // Real-time WebSocket + conservative status polling while awaiting real webhook confirmation
  useEffect(() => {
    if (!open || !charge || charge.status !== 'pending') return undefined;

    let active = true;
    let ws: WebSocket | null = null;

    try {
      const wsUrl = buildRealtimeWsUrl(charge.id);
      if (wsUrl) {
        ws = new WebSocket(wsUrl);
        ws.onmessage = (evt) => {
          if (!active) return;
          try {
            const parsed = JSON.parse(String(evt.data || '{}')) as RealtimeServerEvent;
            if (
              parsed.type === 'pix:charge-updated' &&
              parsed.charge.id === charge.id
            ) {
              setCharge(parsed.charge);
            }
          } catch {
            // ignore
          }
        };
      }
    } catch {
      // ignore websocket fallback to polling
    }

    const poll = window.setInterval(() => {
      void fetchPixChargeStatus(charge.id)
        .then((updated) => {
          if (active) setCharge(updated);
        })
        .catch(() => {
          // ignore transient poll failure
        });
    }, 4000);

    return () => {
      active = false;
      window.clearInterval(poll);
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
  }, [open, charge?.id, charge?.status]);

  if (!open) return null;

  const parsedCustomAmount = Number(customAmountStr.replace(',', '.'));
  const effectiveAmount = useCustomAmount ? parsedCustomAmount : selectedAmount;

  async function handleGeneratePix() {
    setErrorMsg(null);
    if (!Number.isFinite(effectiveAmount) || effectiveAmount <= 0) {
      setErrorMsg('Informe um valor válido em reais.');
      return;
    }
    setCreatingCharge(true);
    try {
      const created = await createPixCharge(effectiveAmount);
      setCharge(created);
      setNowMs(Date.now());
      setCopiedCode(false);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Não foi possível gerar o Pix.',
      );
    } finally {
      setCreatingCharge(false);
    }
  }

  async function handleCopyPixCode() {
    if (!charge?.qrCodeText) return;
    try {
      await navigator.clipboard.writeText(charge.qrCodeText);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      setErrorMsg('Não foi possível copiar automaticamente. Selecione o código abaixo.');
    }
  }

  async function handleManualRefreshStatus() {
    if (!charge) return;
    setCheckingPayment(true);
    try {
      const updated = await fetchPixChargeStatus(charge.id);
      setCharge(updated);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Erro ao consultar pagamento.',
      );
    } finally {
      setCheckingPayment(false);
    }
  }

  const isConfiguredAndEnabled = Boolean(status?.enabled && status?.configured);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="Apoie o BLACK STREAM via Pix"
    >
      <div className="bs-fx-dialog bs-fx-border w-full max-w-lg rounded-2xl border border-white/[0.14] bg-[#0B090D] p-5 sm:p-6 space-y-5 shadow-2xl my-auto max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#DC2626]/20 border border-[#EF4444]/40 flex items-center justify-center shrink-0">
              <Heart className="w-4 h-4 text-[#EF4444] fill-[#EF4444]/40" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold text-white">
                Apoie o BLACK STREAM ❤️
              </h2>
              <p className="text-[11px] text-[#A1A1AA]">
                Contribuição oficial via Pix com confirmação em tempo real
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela de apoio"
            className="w-8 h-8 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] text-[#D4D4D8] inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs sm:text-sm text-[#D4D4D8] leading-relaxed">
          Ajude a manter o BLACK STREAM em desenvolvimento! Sua contribuição nos ajuda a continuar melhorando o aplicativo e trazendo novos recursos para a comunidade.
        </p>

        {loadingStatus ? (
          <div className="rounded-xl border border-white/[0.08] bg-[#070609] p-6 text-center text-xs text-[#A1A1AA]">
            Verificando disponibilidade do Pix...
          </div>
        ) : !isConfiguredAndEnabled ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-950/25 p-4 space-y-2.5 text-xs">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold text-white">
                  Apoio via Pix ainda não ativado neste servidor
                </p>
                <p className="text-[#D4D4D8] leading-relaxed">
                  Um administrador precisa ativar o sistema de doações e conectar uma conta oficial (Mercado Pago ou Asaas) em{' '}
                  <strong>Configurações → Administração → Doações via Pix</strong>.
                </p>
              </div>
            </div>
            {onOpenAdminSettings && (
              <div className="pt-1 flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenAdminSettings();
                  }}
                  className="px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-950/50 text-amber-200 font-semibold cursor-pointer"
                >
                  Ir para Configurações
                </button>
              </div>
            )}
          </div>
        ) : charge && charge.status === 'paid' ? (
          /* Verified Real Payment Confirmation */
          <div className="rounded-2xl border border-emerald-500/40 bg-emerald-950/35 p-6 text-center space-y-3">
            <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto" />
            <h3 className="font-display text-lg font-bold text-white">
              Contribuição recebida!
            </h3>
            <p className="text-xs sm:text-sm text-emerald-100 leading-relaxed">
              Obrigado por apoiar o BLACK STREAM. Sua contribuição ajuda o projeto a continuar evoluindo!
            </p>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-lg border border-emerald-400/30 bg-black/30 text-xs font-mono-tabular text-emerald-200">
              <span>{formatBrl(charge.amountBrl)}</span>
              <span>·</span>
              <span>Confirmado</span>
            </div>
            <div className="pt-2 flex justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setCharge(null)}
                className="min-h-[38px] px-4 rounded-xl border border-white/[0.14] bg-white/[0.06] hover:bg-white/[0.1] text-xs font-semibold text-white cursor-pointer"
              >
                Fazer outro apoio
              </button>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[38px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
              >
                Concluir
              </button>
            </div>
          </div>
        ) : charge ? (
          /* Pending / Expired QR Code Display */
          <div className="space-y-4">
            <div className="rounded-xl border border-white/[0.1] bg-[#070609] p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-3">
                <div>
                  <span className="block text-[11px] text-[#A1A1AA]">
                    Recebedor: <strong className="text-white">{charge.recipientLabel}</strong>
                  </span>
                  <span className="font-display text-lg font-bold text-white">
                    {formatBrl(charge.amountBrl)}
                  </span>
                </div>

                {charge.status === 'pending' ? (
                  <span className="px-2.5 py-1 rounded-lg border border-amber-500/35 bg-amber-950/35 text-[11px] font-mono-tabular text-amber-200 inline-flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5" />
                    Expira em {formatCountdown(charge.expiresAt, nowMs)}
                  </span>
                ) : (
                  <span className="px-2.5 py-1 rounded-lg border border-red-500/40 bg-red-950/40 text-[11px] font-semibold text-[#FCA5A5]">
                    {charge.status === 'expired' ? 'QR Code expirado' : 'Cobrança cancelada'}
                  </span>
                )}
              </div>

              {charge.status === 'pending' ? (
                <>
                  <div className="flex flex-col items-center gap-3">
                    {charge.qrCodeBase64 ? (
                      <div className="p-3 rounded-2xl bg-white shadow-lg">
                        <img
                          src={charge.qrCodeBase64}
                          alt="QR Code Pix para apoio ao BLACK STREAM"
                          className="w-48 h-48 object-contain"
                        />
                      </div>
                    ) : (
                      <div className="w-48 h-48 rounded-2xl border border-white/[0.1] bg-black/40 flex items-center justify-center text-xs text-[#A1A1AA]">
                        QR Code indisponível — use o Copia e Cola
                      </div>
                    )}
                    <p className="text-[11px] text-[#A1A1AA] text-center">
                      Escaneie com o aplicativo do seu banco ou copie o código Pix abaixo.
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-[11px] font-medium text-[#D4D4D8]">
                      Pix Copia e Cola
                    </span>
                    <div className="flex items-stretch gap-2">
                      <input
                        type="text"
                        readOnly
                        value={charge.qrCodeText}
                        aria-label="Código Pix Copia e Cola"
                        onFocus={(e) => e.currentTarget.select()}
                        className="flex-1 min-h-[38px] px-3 rounded-xl border border-white/[0.12] bg-[#0B0D11] text-[11px] font-mono-tabular text-[#E4E4E7]"
                      />
                      <button
                        type="button"
                        onClick={() => void handleCopyPixCode()}
                        className="bs-fx-btn min-h-[38px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                      >
                        {copiedCode ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            Copiado
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copiar
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.07] text-[11px] text-[#A1A1AA]">
                    <span className="inline-flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                      Aguardando confirmação oficial do provedor...
                    </span>

                    <button
                      type="button"
                      disabled={checkingPayment}
                      onClick={() => void handleManualRefreshStatus()}
                      className="text-white hover:underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${checkingPayment ? 'animate-spin' : ''}`}
                      />
                      Atualizar status
                    </button>
                  </div>
                </>
              ) : (
                <div className="text-center py-3 space-y-3">
                  <p className="text-xs text-[#D4D4D8]">
                    O tempo desta cobrança terminou sem confirmação de pagamento.
                  </p>
                  <button
                    type="button"
                    onClick={() => setCharge(null)}
                    className="min-h-[38px] px-4 rounded-xl bs-accent-bg text-xs font-semibold text-white cursor-pointer"
                  >
                    Gerar novo Pix
                  </button>
                </div>
              )}
            </div>

            {charge.status === 'pending' && (
              <div className="flex justify-start">
                <button
                  type="button"
                  onClick={() => setCharge(null)}
                  className="text-xs text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  ← Alterar valor
                </button>
              </div>
            )}
          </div>
        ) : (
          /* Amount Picker */
          <div className="space-y-4">
            <div className="space-y-2">
              <span className="block text-xs font-semibold text-white">
                Escolha o valor do apoio
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {SUGGESTED_AMOUNTS_BRL.map((val) => {
                  const selected = !useCustomAmount && selectedAmount === val;
                  return (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        setUseCustomAmount(false);
                        setSelectedAmount(val);
                        setErrorMsg(null);
                      }}
                      className={`min-h-[44px] rounded-xl border text-sm font-bold font-mono-tabular cursor-pointer transition-all ${
                        selected
                          ? 'border-[#EF4444] bg-[#DC2626]/25 text-white shadow-[0_0_16px_rgba(220,38,38,0.28)]'
                          : 'border-white/[0.1] bg-[#070609] text-[#D4D4D8] hover:border-white/[0.22]'
                      }`}
                    >
                      {formatBrl(val)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="pix-custom-amount"
                className="block text-xs font-medium text-[#D4D4D8]"
              >
                Outro valor (entre {formatBrl(status?.minAmountBrl ?? 1)} e{' '}
                {formatBrl(status?.maxAmountBrl ?? 5000)})
              </label>
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono-tabular text-[#A1A1AA] pl-1">
                  R$
                </span>
                <input
                  id="pix-custom-amount"
                  type="text"
                  inputMode="decimal"
                  value={customAmountStr}
                  onFocus={() => setUseCustomAmount(true)}
                  onChange={(e) => {
                    setUseCustomAmount(true);
                    setCustomAmountStr(e.target.value);
                    setErrorMsg(null);
                  }}
                  placeholder="Ex.: 15,00"
                  className="flex-1 min-h-[42px] px-3.5 rounded-xl border border-white/[0.12] bg-[#070609] text-sm font-mono-tabular text-white placeholder-[#52525B] focus:outline-none focus:border-[#EF4444]"
                />
              </div>
            </div>

            {errorMsg && (
              <p className="text-xs text-[#FCA5A5] bg-red-950/40 border border-red-500/30 rounded-xl px-3 py-2">
                {errorMsg}
              </p>
            )}

            <div className="flex items-center justify-between gap-3 pt-2 border-t border-white/[0.08]">
              <span className="text-[11px] text-[#71717A]">
                Projeto: <strong className="text-[#D4D4D8]">{status?.projectName}</strong>
              </span>
              <button
                type="button"
                disabled={creatingCharge}
                onClick={() => void handleGeneratePix()}
                className="bs-fx-btn min-h-[42px] px-5 rounded-xl bs-accent-bg text-xs font-semibold text-white inline-flex items-center gap-2 cursor-pointer disabled:opacity-60 shadow-lg"
              >
                <QrCode className="w-4 h-4" />
                {creatingCharge ? 'Gerando Pix...' : 'Gerar Pix'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
