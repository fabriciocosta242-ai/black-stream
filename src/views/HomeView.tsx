import { memo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  KeyRound,
  Radio,
  Tv,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  joinGuestStreamByInvite,
  joinStreamByCode,
  JoinStreamError,
} from '../lib/streamDirectory';
import { isElectronDesktopEnvironment } from '../lib/platform';
import {
  hasStoredSupabaseSessionHint,
  isSupabaseConfigured,
} from '../lib/supabaseClient';
import { AnimeBrandLogo } from '../components/AnimeBrandLogo';
import type { AnimeThemeId } from '../lib/visualEffects';
import {
  formatStreamQualityLabel,
  type ConfigStatus,
  type JoinStreamResponse,
  type PublicStream,
  type StreamMode,
} from '../shared/types';

interface HomeViewProps {
  streams: PublicStream[];
  loading: boolean;
  configStatus: ConfigStatus | null;
  hasCustomBackground?: boolean;
  hasPersonalization?: boolean;
  animeTheme?: AnimeThemeId | null;
  isAuthenticated?: boolean;
  onOpenAccount?: () => void;
  onStartBroadcast: () => void;
  onOpenStreams: () => void;
  onGuestAuthorized?: () => void;
  onWatchStream: (
    roomName: string,
    prejoined?: JoinStreamResponse,
    streamMode?: StreamMode,
  ) => void;
}

function formatStartedAgo(startedAt: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  if (diffSec < 60) return 'agora';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `há ${mins} min`;
  const hours = Math.floor(mins / 60);
  return `há ${hours}h`;
}

export const HomeView = memo(function HomeView({
  streams,
  loading,
  configStatus,
  hasCustomBackground = false,
  hasPersonalization = false,
  animeTheme = null,
  isAuthenticated = false,
  onOpenAccount,
  onStartBroadcast,
  onOpenStreams,
  onGuestAuthorized,
  onWatchStream,
}: HomeViewProps) {
  const [privateCode, setPrivateCode] = useState('');
  const [joiningPrivate, setJoiningPrivate] = useState(false);
  const [privateError, setPrivateError] = useState<string | null>(null);

  async function handleJoinByCode(e: React.FormEvent) {
    e.preventDefault();
    const isDesktop = isElectronDesktopEnvironment();
    const cleaned = isDesktop ? privateCode.trim() : privateCode.trim().toUpperCase();
    if (!cleaned) {
      setPrivateError('Informe o código de convite da Live privada.');
      return;
    }

    setJoiningPrivate(true);
    setPrivateError(null);
    try {
      let joined: JoinStreamResponse;
      const canTryFriendsCode =
        isAuthenticated ||
        (isDesktop && isSupabaseConfigured() && hasStoredSupabaseSessionHint());
      try {
        joined = await joinGuestStreamByInvite(cleaned);
        onGuestAuthorized?.();
      } catch (guestErr) {
        if (
          canTryFriendsCode &&
          guestErr instanceof JoinStreamError &&
          guestErr.status === 404
        ) {
          joined = await joinStreamByCode(cleaned);
        } else {
          throw guestErr;
        }
      }
      setPrivateCode('');
      onWatchStream(joined.stream.roomName, joined, joined.stream.streamMode);
    } catch (err) {
      setPrivateError(
        err instanceof Error
          ? err.message
          : 'Convite inválido, revogado ou transmissão encerrada.',
      );
    } finally {
      setJoiningPrivate(false);
    }
  }

  const showOriginalHeroBand = !hasCustomBackground && !hasPersonalization;

  return (
    <main className="flex-1">
      {/* Hero */}
      <section
        data-bs-hero-band={showOriginalHeroBand ? 'original' : 'none'}
        className={`border-b border-white/[0.08] ${
          showOriginalHeroBand ? 'bs-home-hero' : ''
        }`}
      >
        <div className="max-w-5xl mx-auto px-4 sm:px-8 lg:px-10 py-12 sm:py-16 lg:py-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-end">
            <div className="lg:col-span-7">
              <h1 className="bs-brand-wordmark font-display text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-white [text-wrap:balance]">
                {animeTheme ? (
                  <>
                    <span className="sr-only">BLACK STREAM</span>
                    <AnimeBrandLogo theme={animeTheme} size="hero" />
                  </>
                ) : (
                  <>
                    <span className="bs-brand-black">BLACK</span>{' '}
                    <span className="bs-brand-stream text-[var(--bs-accent-bright)]">STREAM</span>
                  </>
                )}
              </h1>
              <p className="mt-4 text-base sm:text-lg text-[#D4D4D8] bs-tagline-outline leading-relaxed max-w-xl">
                Viva a experiência de uma boa transmissão. Compartilhe sua gameplay e mostre pra eles quem é o melhor!
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3.5">
                <button
                  type="button"
                  onClick={onStartBroadcast}
                  className="bs-fx-btn min-h-[48px] px-7 py-3.5 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] active:scale-[0.98] text-white font-semibold text-base tracking-wide inline-flex items-center gap-2.5 transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0 bs-red-glow"
                >
                  <Radio className="w-4 h-4" />
                  TRANSMITIR
                </button>
                <button
                  type="button"
                  onClick={onOpenStreams}
                  className="bs-fx-btn min-h-[48px] px-5 py-3.5 rounded-xl border border-white/[0.12] hover:border-[#DC2626]/40 bg-[#0E090B] hover:bg-[#190D11] text-[#F7F7F8] font-medium text-sm inline-flex items-center gap-2 transition-colors duration-150 cursor-pointer whitespace-nowrap shrink-0"
                >
                  Ver transmissões
                  <ArrowRight className="w-4 h-4 text-[#EF4444]" />
                </button>
              </div>
            </div>

            {/* Private Live Invite Code Card */}
            <form
              onSubmit={handleJoinByCode}
              className="bs-fx-panel bs-fx-border lg:col-span-5 rounded-2xl border border-[#DC2626]/25 bg-[#0D080A] p-5 space-y-3"
            >
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#FCA5A5]">
                <KeyRound className="w-3.5 h-3.5 text-[#EF4444]" />
                <span>Entrar por código de convite</span>
              </div>
              <p className="text-xs text-[#A1A1AA]">
                Recebeu um convite de Live privada? Digite o código abaixo para assistir diretamente, sem precisar criar conta.
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  maxLength={20}
                  value={privateCode}
                  onChange={(e) => {
                    setPrivateCode(e.target.value.toUpperCase());
                    if (privateError) setPrivateError(null);
                  }}
                  placeholder="Ex.: K7M9-P4QX-8R2T"
                  className="flex-1 min-h-[44px] px-3.5 rounded-xl border border-white/[0.1] bg-[#060608] text-white placeholder-[#52525B] font-mono-tabular text-sm tracking-wider uppercase focus:outline-none focus:border-[#EF4444] transition-colors"
                />
                <button
                  type="submit"
                  disabled={joiningPrivate}
                  className="bs-fx-btn min-h-[44px] px-4 rounded-xl bg-[#260B11] hover:bg-[#DC2626] border border-[#DC2626]/40 text-white font-semibold text-sm transition-colors cursor-pointer whitespace-nowrap disabled:opacity-60"
                >
                  {joiningPrivate ? 'Entrando...' : 'Entrar'}
                </button>
              </div>
              {privateError && (
                <p className="text-xs text-[#FCA5A5]">{privateError}</p>
              )}
            </form>
          </div>

          {configStatus && !configStatus.configured && !configStatus.p2pAvailable && (
            <div className="mt-8 p-4 rounded-xl border border-[#DC2626]/35 bg-[#24090F] text-sm text-[#F7F7F8]">
              <div className="flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-[#EF4444] shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-white">
                    Servidor de transmissão aguardando configuração
                  </p>
                  <p className="mt-1 text-[#A1A1AA] leading-relaxed">
                    Configure as variáveis de ambiente no servidor:{' '}
                    <span className="font-mono-tabular text-white">
                      {configStatus.missing.join(', ')}
                    </span>
                    .
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Personalized Live Streams Panel */}
      <section className="max-w-5xl mx-auto px-4 sm:px-8 lg:px-10 py-10 sm:py-12">
        <div className="flex items-baseline justify-between gap-4 pb-5 border-b border-white/[0.08]">
          <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-white">
            Transmissões ao vivo
          </h2>
          <span className="text-sm text-[#A1A1AA] tabular-nums">
            {streams.length} ao vivo
          </span>
        </div>

        {loading ? (
          <div className="py-12 text-center text-sm text-[#A1A1AA]">
            Carregando transmissões ao vivo...
          </div>
        ) : streams.length === 0 ? (
          isAuthenticated ? (
            <div className="bs-fx-panel bs-fx-border mt-6 rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-8 sm:p-10 text-center">
              <Tv className="w-8 h-8 text-[#52525B] mx-auto" />
              <p className="mt-4 text-base font-medium text-white">
                Nenhum amigo transmitindo no momento.
              </p>
              <p className="mt-1.5 text-sm text-[#A1A1AA]">
                Clique em TRANSMITIR para abrir uma live para seus amigos ou criar uma live privada por código.
              </p>
            </div>
          ) : (
            <div className="bs-fx-panel bs-fx-border mt-6 rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-8 sm:p-10 text-center">
              <Tv className="w-8 h-8 text-[#52525B] mx-auto" />
              <p className="mt-4 text-base font-medium text-white">
                Nenhuma Live privada ativa no momento.
              </p>
              <p className="mt-1.5 text-sm text-[#A1A1AA] max-w-lg mx-auto">
                Clique em TRANSMITIR para criar uma Live privada com convite exclusivo, informe um código acima ou entre na sua conta para ver transmissões de amigos.
              </p>
              {onOpenAccount && (
                <button
                  type="button"
                  onClick={onOpenAccount}
                  className="bs-fx-btn mt-5 min-h-[42px] px-5 py-2.5 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold text-sm transition-colors cursor-pointer"
                >
                  Entrar na conta
                </button>
              )}
            </div>
          )
        ) : (
          <div className="mt-6 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {streams.map((stream) => {
              const displayRes =
                stream.actualHeight && stream.actualWidth
                  ? stream.actualHeight >= 1400
                    ? '2K'
                    : `${stream.actualHeight}p`
                  : formatStreamQualityLabel(stream.quality);
              const displayFps = stream.actualFps ?? stream.fps;
              const isGuestLive = stream.streamMode === 'guest-private';
              const statusCaption = isGuestLive
                ? stream.isOwnStream
                  ? 'Sua Live privada por convite'
                  : `${stream.hostName} convidou você para uma Live privada`
                : stream.isOwnStream
                  ? 'Sua transmissão para amigos'
                  : `${stream.hostName} abriu uma transmissão`;

              return (
                <article
                  key={stream.roomName}
                  className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-5 flex flex-col justify-between gap-5 hover:border-[#DC2626]/40 transition-colors duration-150"
                >
                  <div>
                    <div className="flex items-center justify-between gap-3 text-xs font-medium">
                      <span className="text-[#EF4444] font-semibold tracking-wide">
                        {isGuestLive ? 'LIVE PRIVADA' : 'AO VIVO'}
                      </span>
                      <span className="text-[#71717A] tabular-nums">
                        {formatStartedAgo(stream.startedAt)}
                      </span>
                    </div>

                    <p className="mt-2 text-xs font-medium text-[#FCA5A5]">
                      {statusCaption}
                    </p>

                    <h3 className="mt-1.5 font-display text-lg font-semibold text-white leading-snug line-clamp-2">
                      {stream.title}
                    </h3>

                    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[#A1A1AA]">
                      <span className="text-[#E4E4E7] font-medium">
                        {stream.hostName}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular text-xs">
                        {displayRes} / {displayFps} FPS
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#71717A]">
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <Users className="w-3.5 h-3.5" />
                        {stream.viewerCount}{' '}
                        {stream.viewerCount === 1 ? 'espectador' : 'espectadores'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1.5">
                        {stream.hasTabAudio ? (
                          <>
                            <Volume2 className="w-3.5 h-3.5 text-[#EF4444]" />
                            {stream.displaySurface === 'monitor'
                              ? 'Com áudio da tela'
                              : stream.displaySurface === 'window'
                                ? 'Com áudio da janela'
                                : 'Áudio da guia'}
                          </>
                        ) : (
                          <>
                            <VolumeX className="w-3.5 h-3.5" />
                            Somente vídeo
                          </>
                        )}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      onWatchStream(stream.roomName, undefined, stream.streamMode)
                    }
                    className="bs-fx-btn w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#260B11] hover:bg-[#DC2626] border border-[#DC2626]/35 text-white active:scale-[0.98] font-semibold text-sm tracking-wide transition-all duration-150 cursor-pointer whitespace-nowrap"
                  >
                    ASSISTIR
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
});
