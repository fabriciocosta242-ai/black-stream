import { memo, useState } from 'react';
import { KeyRound, Radio, Tv, Users, Volume2, VolumeX } from 'lucide-react';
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
import {
  formatStreamQualityLabel,
  type JoinStreamResponse,
  type PublicStream,
  type StreamMode,
} from '../shared/types';

interface StreamsViewProps {
  streams: PublicStream[];
  loading: boolean;
  isAuthenticated?: boolean;
  onOpenAccount?: () => void;
  onStartBroadcast: () => void;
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

export const StreamsView = memo(function StreamsView({
  streams,
  loading,
  isAuthenticated = false,
  onOpenAccount,
  onStartBroadcast,
  onGuestAuthorized,
  onWatchStream,
}: StreamsViewProps) {
  const [accessCode, setAccessCode] = useState('');
  const [joining, setJoining] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function handleJoinByCode(e: React.FormEvent) {
    e.preventDefault();
    const isDesktop = isElectronDesktopEnvironment();
    const cleaned = isDesktop ? accessCode.trim() : accessCode.trim().toUpperCase();
    if (!cleaned) {
      setErrorMsg('Digite o código de convite da Live privada.');
      return;
    }

    setJoining(true);
    setErrorMsg(null);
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
      setAccessCode('');
      onWatchStream(joined.stream.roomName, joined, joined.stream.streamMode);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível entrar com este convite.',
      );
    } finally {
      setJoining(false);
    }
  }

  return (
    <main className="flex-1 px-4 sm:px-8 lg:px-10 py-8 sm:py-10 max-w-5xl w-full mx-auto space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Transmissões ao vivo
          </h1>
          <p className="mt-1.5 text-sm text-[#A1A1AA]">
            {isAuthenticated
              ? 'Apenas transmissões de amigos aceitos e Lives privadas que você recebeu convite aparecem aqui.'
              : 'Aqui aparecem sua Live privada ativa e Lives privadas que você acessou por convite.'}
          </p>
        </div>

        <button
          type="button"
          onClick={onStartBroadcast}
          className="bs-fx-btn min-h-[44px] px-5 py-2.5 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold text-sm inline-flex items-center gap-2 transition-colors cursor-pointer bs-red-glow"
        >
          <Radio className="w-4 h-4" />
          TRANSMITIR
        </button>
      </header>

      {/* Private live invite code entry */}
      <form
        onSubmit={handleJoinByCode}
        className="bs-fx-panel bs-fx-border rounded-2xl border border-[#DC2626]/30 bg-[#10080A] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
      >
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <KeyRound className="w-4 h-4 text-[#EF4444]" />
            <span>Entrar em Live privada com convite</span>
          </div>
          <p className="text-xs text-[#A1A1AA]">
            Cole o código de convite recebido para assistir imediatamente, sem precisar criar conta.
          </p>
          {errorMsg && <p className="text-xs text-[#FCA5A5] pt-1">{errorMsg}</p>}
        </div>

        <div className="flex items-center gap-2 sm:shrink-0">
          <input
            type="text"
            maxLength={24}
            value={accessCode}
            onChange={(e) => {
              setAccessCode(e.target.value);
              if (errorMsg) setErrorMsg(null);
            }}
            placeholder="Código de convite"
            className="w-full sm:w-48 min-h-[44px] px-3.5 rounded-xl border border-white/[0.12] bg-[#060608] text-white placeholder-[#52525B] font-mono-tabular text-sm tracking-wider uppercase focus:outline-none focus:border-[#EF4444]"
          />
          <button
            type="submit"
            disabled={joining}
            className="bs-fx-btn min-h-[44px] px-4 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-white font-semibold text-sm transition-colors cursor-pointer whitespace-nowrap disabled:opacity-60"
          >
            {joining ? 'Validando...' : 'Entrar'}
          </button>
        </div>
      </form>

      {/* Personalized live streams list */}
      <section className="space-y-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-lg font-semibold text-white">
            Ao vivo agora
          </h2>
          <span className="text-xs text-[#A1A1AA] font-mono-tabular">
            {streams.length} {streams.length === 1 ? 'sala ativa' : 'salas ativas'}
          </span>
        </div>

        {loading ? (
          <div className="py-12 text-center text-sm text-[#A1A1AA]">
            Carregando transmissões...
          </div>
        ) : streams.length === 0 ? (
          isAuthenticated ? (
            <div className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-10 text-center">
              <Tv className="w-8 h-8 text-[#52525B] mx-auto" />
              <p className="mt-4 text-base font-medium text-white">
                Nenhum amigo transmitindo no momento.
              </p>
              <p className="mt-1.5 text-sm text-[#A1A1AA]">
                Quando algum amigo aceito iniciar uma transmissão, ela aparecerá automaticamente aqui.
              </p>
            </div>
          ) : (
            <div className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-10 text-center">
              <Tv className="w-8 h-8 text-[#52525B] mx-auto" />
              <p className="mt-4 text-base font-medium text-white">
                Nenhuma Live privada disponível para você agora.
              </p>
              <p className="mt-1.5 text-sm text-[#A1A1AA] max-w-lg mx-auto">
                Clique em TRANSMITIR para abrir sua própria Live privada com convite exclusivo, informe um código acima ou entre na sua conta para ver transmissões de amigos.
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
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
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
                  className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0D0A0B] p-5 flex flex-col justify-between gap-5 hover:border-[#DC2626]/40 transition-colors"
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
                    className="bs-fx-btn w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#260B11] hover:bg-[#DC2626] border border-[#DC2626]/35 text-white font-semibold text-sm tracking-wide transition-colors cursor-pointer"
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
