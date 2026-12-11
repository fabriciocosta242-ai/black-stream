import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Clock,
  Eye,
  Lock,
  MessageSquare,
  Play,
  Radio,
  Search,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  fetchFriendsSnapshot,
  removeFriend,
  respondFriendRequest,
  searchUsersForFriends,
  sendFriendRequest,
} from '../lib/authClient';
import { mapActiveFriendStreamsByHost } from '../lib/friendStreams';
import { evaluateFriendPresence } from '../lib/presenceHeartbeat';
import type {
  FriendsSnapshot,
  FriendSummary,
  JoinStreamResponse,
  PublicStream,
  StreamMode,
  VisiblePresenceStatus,
} from '../shared/types';
import { PresenceBadge } from './PresenceBadge';
import { ResolvedBannerDiv, ResolvedMediaImg } from './ResolvedMedia';

export type PresenceUpdateMap = Record<
  string,
  {
    presenceStatus: VisiblePresenceStatus;
    isOnline: boolean;
    lastSeenAt?: number | null;
  }
>;

interface ProfileFriendsPanelProps {
  onOpenChatWithFriend: (friend: FriendSummary) => void;
  presenceUpdates?: PresenceUpdateMap;
  refreshKey?: number;
  streams?: PublicStream[];
  onWatchStream?: (
    roomName: string,
    prejoined?: JoinStreamResponse,
    streamMode?: StreamMode,
  ) => void;
  onFriendsChanged?: () => void;
}

export function ProfileFriendsPanel({
  onOpenChatWithFriend,
  presenceUpdates,
  refreshKey = 0,
  streams = [],
  onWatchStream,
  onFriendsChanged,
}: ProfileFriendsPanelProps) {
  const [snapshot, setSnapshot] = useState<FriendsSnapshot>({
    friends: [],
    incomingRequests: [],
    outgoingRequests: [],
  });
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<FriendSummary[] | null>(
    null,
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [inspectedUser, setInspectedUser] = useState<FriendSummary | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());

  const loadSnapshot = useCallback(async () => {
    try {
      const data = await fetchFriendsSnapshot();
      setSnapshot(data);
      setClockNow(Date.now());
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Erro ao carregar amigos.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot, refreshKey]);

  // Periodically re-evaluate presence expiration locally (every 30s) and on
  // resume/reconnect so friends whose heartbeats have aged past the timeout
  // transition cleanly to offline without waiting for a push event.
  useEffect(() => {
    const tick = () => setClockNow(Date.now());
    const interval = window.setInterval(tick, 30_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        tick();
      }
    };
    const onOnline = () => {
      tick();
      void loadSnapshot();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [loadSnapshot]);

  const activeStreamsByHost = useMemo(
    () => mapActiveFriendStreamsByHost(streams),
    [streams],
  );

  const resolveFriendPresence = useCallback(
    (person: FriendSummary): VisiblePresenceStatus => {
      const live = presenceUpdates?.[person.id];
      const evaluated = evaluateFriendPresence(
        person,
        live
          ? {
              effectivePresence: live.presenceStatus,
              isOnline: live.isOnline,
              lastSeenAt: live.lastSeenAt ?? undefined,
            }
          : null,
        clockNow,
      );
      return evaluated.effectivePresence;
    },
    [presenceUpdates, clockNow],
  );

  const sortedFriends = useMemo(() => {
    return [...snapshot.friends].sort((a, b) => {
      const aLive = activeStreamsByHost.has(a.id) ? 1 : 0;
      const bLive = activeStreamsByHost.has(b.id) ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;

      const aOnline = resolveFriendPresence(a) !== 'offline' ? 1 : 0;
      const bOnline = resolveFriendPresence(b) !== 'offline' ? 1 : 0;
      if (aOnline !== bOnline) return bOnline - aOnline;

      return (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0);
    });
  }, [snapshot.friends, activeStreamsByHost, resolveFriendPresence]);

  const liveFriendsCount = useMemo(
    () =>
      snapshot.friends.reduce(
        (count, friend) => count + (activeStreamsByHost.has(friend.id) ? 1 : 0),
        0,
      ),
    [snapshot.friends, activeStreamsByHost],
  );

  async function refreshActiveSearch() {
    const q = searchQuery.trim();
    if (!q) return;
    try {
      setSearchResults(await searchUsersForFriends(q));
    } catch {
      // keep existing search view if refresh fails transiently
    }
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults(null);
      return;
    }
    setSearching(true);
    setErrorMsg(null);
    try {
      const users = await searchUsersForFriends(q);
      setSearchResults(users);
      setClockNow(Date.now());
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro na busca.');
    } finally {
      setSearching(false);
    }
  }

  async function handleSendRequest(targetUserId: string) {
    const key = `send:${targetUserId}`;
    if (busyKey === key) return;
    setBusyKey(key);
    setErrorMsg(null);
    try {
      const next = await sendFriendRequest(targetUserId);
      setSnapshot(next);
      setClockNow(Date.now());
      onFriendsChanged?.();
      await refreshActiveSearch();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Não foi possível enviar pedido.',
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRespond(
    requestId: string,
    action: 'accept' | 'decline' | 'cancel',
  ) {
    const key = `respond:${requestId}:${action}`;
    if (busyKey === key) return;
    setBusyKey(key);
    setErrorMsg(null);
    try {
      const next = await respondFriendRequest(requestId, action);
      setSnapshot(next);
      setClockNow(Date.now());
      onFriendsChanged?.();
      await refreshActiveSearch();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao responder.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRemoveFriend(friendId: string) {
    const key = `remove:${friendId}`;
    if (busyKey === key) return;
    setBusyKey(key);
    setErrorMsg(null);
    try {
      const next = await removeFriend(friendId);
      setSnapshot(next);
      setClockNow(Date.now());
      if (inspectedUser?.id === friendId) {
        setInspectedUser(null);
      }
      onFriendsChanged?.();
      await refreshActiveSearch();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Erro ao remover amigo.',
      );
    } finally {
      setBusyKey(null);
    }
  }

  const inspectedLiveStream = inspectedUser
    ? activeStreamsByHost.get(inspectedUser.id) ?? null
    : null;

  return (
    <div className="space-y-6">
      {/* Search Users */}
      <section className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0B0D0C]/90 p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Search className="w-4 h-4 text-emerald-400" />
          <div>
            <h3 className="font-display text-base font-semibold text-white">
              Encontrar amigos no BLACK STREAM
            </h3>
            <p className="text-xs text-[#A1A1AA]">
              Busque pelo nome de exibição ou @usuario para adicionar amigos e conversar.
            </p>
          </div>
        </div>

        <form onSubmit={handleSearch} className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              if (!e.target.value.trim()) setSearchResults(null);
            }}
            placeholder="Buscar por nome ou @usuario..."
            className="flex-1 min-h-[42px] px-3.5 rounded-xl border border-white/[0.12] bg-[#060807] text-sm text-white placeholder-[#52525B] focus:outline-none focus:border-emerald-400"
          />
          <button
            type="submit"
            disabled={searching}
            className="bs-fx-btn min-h-[42px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 whitespace-nowrap"
          >
            <Search className="w-3.5 h-3.5" />
            {searching ? 'Buscando...' : 'Buscar'}
          </button>
        </form>

        {errorMsg && (
          <p className="text-xs text-[#FCA5A5] bg-red-950/35 border border-red-500/30 rounded-xl px-3 py-2">
            {errorMsg}
          </p>
        )}

        {searchResults !== null && (
          <div className="space-y-2.5 pt-2 border-t border-white/[0.08]">
            <div className="flex items-center justify-between text-xs text-[#A1A1AA]">
              <span>
                {searchResults.length === 0
                  ? 'Nenhum usuário encontrado.'
                  : `${searchResults.length} resultado(s)`}
              </span>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSearchResults(null);
                }}
                className="text-emerald-300 hover:underline cursor-pointer"
              >
                Limpar busca
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {searchResults.map((candidate) => {
                const candidateStream = candidate.isFriend
                  ? activeStreamsByHost.get(candidate.id) ?? null
                  : null;
                return (
                  <div
                    key={candidate.id}
                    className="rounded-xl border border-white/[0.08] bg-[#070908] p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <ResolvedMediaImg
                        rawUrl={candidate.avatarUrl}
                        variant="thumb"
                        alt={candidate.name}
                        className="w-10 h-10 rounded-full object-cover border border-white/15 shrink-0"
                        fallback={
                          <div className="w-10 h-10 rounded-full bg-emerald-500/20 border border-emerald-400/35 flex items-center justify-center text-sm font-bold text-emerald-300 shrink-0">
                            {candidate.name.slice(0, 1).toUpperCase()}
                          </div>
                        }
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <p className="text-xs font-semibold text-white truncate">
                            {candidate.name}
                          </p>
                          {candidateStream && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-600/25 border border-red-500/45 text-[10px] font-semibold uppercase tracking-wide text-red-300 shrink-0">
                              <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                              Ao vivo
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-[#A1A1AA]">
                          <span className="truncate">@{candidate.username}</span>
                          <PresenceBadge status={resolveFriendPresence(candidate)} />
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setInspectedUser(candidate)}
                        title="Ver perfil"
                        className="min-h-[34px] px-2.5 rounded-lg border border-white/[0.12] bg-white/[0.04] hover:bg-white/[0.08] text-xs text-[#E4E4E7] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>

                      {candidate.isFriend ? (
                        candidateStream && onWatchStream ? (
                          <button
                            type="button"
                            onClick={() =>
                              onWatchStream(
                                candidateStream.roomName,
                                undefined,
                                candidateStream.streamMode,
                              )
                            }
                            className="min-h-[34px] px-3 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                            Assistir
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onOpenChatWithFriend(candidate)}
                            className="min-h-[34px] px-3 rounded-lg bg-emerald-600/25 border border-emerald-400/40 text-xs font-semibold text-emerald-200 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            Chat
                          </button>
                        )
                      ) : candidate.requestDirection === 'outgoing' ? (
                        <span className="px-2.5 py-1.5 rounded-lg bg-white/[0.05] text-[11px] text-[#A1A1AA] inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          Enviada
                        </span>
                      ) : candidate.requestDirection === 'incoming' &&
                        candidate.requestId ? (
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() =>
                            void handleRespond(candidate.requestId!, 'accept')
                          }
                          className="min-h-[34px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                        >
                          <Check className="w-3.5 h-3.5" />
                          {busyKey === `respond:${candidate.requestId}:accept`
                            ? 'Aceitando...'
                            : 'Aceitar'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyKey !== null}
                          onClick={() => void handleSendRequest(candidate.id)}
                          className="min-h-[34px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          {busyKey === `send:${candidate.id}`
                            ? 'Enviando...'
                            : 'Adicionar'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Pending Friend Requests */}
      {(snapshot.incomingRequests.length > 0 ||
        snapshot.outgoingRequests.length > 0) && (
        <section className="bs-fx-panel bs-fx-border rounded-2xl border border-emerald-500/25 bg-[#08130E]/85 p-5 space-y-4">
          <h3 className="font-display text-sm font-semibold text-white flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-emerald-400" />
            Solicitações de amizade
          </h3>

          <div className="space-y-2.5">
            {snapshot.incomingRequests.map((req) => (
              <div
                key={req.id}
                className="rounded-xl border border-white/[0.08] bg-[#070908] p-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <ResolvedMediaImg
                    rawUrl={req.user.avatarUrl}
                    variant="thumb"
                    alt={req.user.name}
                    className="w-9 h-9 rounded-full object-cover border border-white/15 shrink-0"
                    fallback={
                      <div className="w-9 h-9 rounded-full bg-emerald-500/20 border border-emerald-400/35 flex items-center justify-center text-xs font-bold text-emerald-300 shrink-0">
                        {req.user.name.slice(0, 1).toUpperCase()}
                      </div>
                    }
                  />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-white truncate">
                      {req.user.name}{' '}
                      <span className="font-normal text-[#A1A1AA]">
                        @{req.user.username}
                      </span>
                    </p>
                    <p className="text-[11px] text-emerald-300">
                      Quer ser seu amigo
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleRespond(req.id, 'accept')}
                    className="min-h-[34px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {busyKey === `respond:${req.id}:accept`
                      ? 'Aceitando...'
                      : 'Aceitar'}
                  </button>
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void handleRespond(req.id, 'decline')}
                    className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-xs text-[#D4D4D8] inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                  >
                    <X className="w-3.5 h-3.5" />
                    {busyKey === `respond:${req.id}:decline`
                      ? 'Recusando...'
                      : 'Recusar'}
                  </button>
                </div>
              </div>
            ))}

            {snapshot.outgoingRequests.map((req) => (
              <div
                key={req.id}
                className="rounded-xl border border-white/[0.08] bg-[#070908] p-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-full bg-white/[0.08] flex items-center justify-center text-xs font-bold text-white shrink-0">
                    {req.user.name.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-white truncate">
                      {req.user.name} (@{req.user.username})
                    </p>
                    <p className="text-[11px] text-[#A1A1AA]">
                      Solicitação enviada aguardando resposta
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleRespond(req.id, 'cancel')}
                  className="min-h-[34px] px-3 rounded-lg border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-xs text-[#D4D4D8] cursor-pointer disabled:opacity-60"
                >
                  {busyKey === `respond:${req.id}:cancel`
                    ? 'Cancelando...'
                    : 'Cancelar pedido'}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Friends List */}
      <section className="bs-fx-panel bs-fx-border rounded-2xl border border-white/[0.08] bg-[#0B0D0C]/90 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.07] pb-3">
          <h3 className="font-display text-base font-semibold text-white flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-400" />
            Meus Amigos ({snapshot.friends.length})
          </h3>
          {liveFriendsCount > 0 && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-red-600/20 border border-red-500/40 text-[11px] font-semibold text-red-200">
              <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
              {liveFriendsCount === 1
                ? '1 amigo ao vivo agora'
                : `${liveFriendsCount} amigos ao vivo agora`}
            </span>
          )}
        </div>

        {loading ? (
          <p className="text-xs text-[#A1A1AA] py-4">Carregando amigos...</p>
        ) : sortedFriends.length === 0 ? (
          <div className="rounded-xl border border-white/[0.06] bg-[#070908] p-6 text-center space-y-1.5">
            <Users className="w-7 h-7 text-[#52525B] mx-auto" />
            <p className="text-sm font-medium text-white">
              Sua lista de amigos ainda está vazia
            </p>
            <p className="text-xs text-[#A1A1AA]">
              Use a busca acima para adicionar amigos pelo @usuario e liberar o chat privado.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {sortedFriends.map((friend) => {
              const liveStream = activeStreamsByHost.get(friend.id) ?? null;
              const presence = resolveFriendPresence(friend);
              return (
                <article
                  key={friend.id}
                  data-friend-live={liveStream ? 'true' : 'false'}
                  className={`rounded-xl border p-4 flex flex-col justify-between gap-3.5 transition-colors ${
                    liveStream
                      ? 'border-red-500/45 bg-gradient-to-br from-[#1A090D] to-[#070908]'
                      : 'border-white/[0.08] bg-[#070908]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="relative shrink-0">
                        <ResolvedMediaImg
                          rawUrl={friend.avatarUrl}
                          variant="thumb"
                          alt={friend.name}
                          className={`w-11 h-11 rounded-full object-cover border shrink-0 ${
                            liveStream ? 'border-red-500/70' : 'border-white/15'
                          }`}
                          fallback={
                            <div
                              className={`w-11 h-11 rounded-full border flex items-center justify-center text-sm font-bold shrink-0 ${
                                liveStream
                                  ? 'bg-red-500/20 border-red-400/50 text-red-200'
                                  : 'bg-emerald-500/20 border-emerald-400/35 text-emerald-300'
                              }`}
                            >
                              {friend.name.slice(0, 1).toUpperCase()}
                            </div>
                          }
                        />
                        {liveStream && (
                          <span
                            aria-hidden="true"
                            className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-red-600 border-2 border-[#070908] flex items-center justify-center"
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                          </span>
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <p className="text-sm font-semibold text-white truncate">
                            {friend.name}
                          </p>
                          {liveStream && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-600 text-[10px] font-bold uppercase tracking-wider text-white shrink-0">
                              <Radio className="w-2.5 h-2.5 animate-pulse" />
                              Ao vivo
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
                          <span className="truncate">@{friend.username}</span>
                          <PresenceBadge status={presence} />
                        </div>
                      </div>
                    </div>
                  </div>

                  {liveStream && (
                    <div className="rounded-lg border border-red-500/30 bg-red-950/35 px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <p className="text-[11px] font-semibold text-red-200 truncate">
                          {liveStream.title || 'Transmissão ao vivo'}
                        </p>
                        <p className="text-[10px] text-red-300/80">
                          {liveStream.quality} · {liveStream.fps} FPS
                        </p>
                      </div>
                      {onWatchStream && (
                        <button
                          type="button"
                          onClick={() =>
                            onWatchStream(
                              liveStream.roomName,
                              undefined,
                              liveStream.streamMode,
                            )
                          }
                          className="min-h-[32px] px-3 rounded-lg bg-red-600 hover:bg-red-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                        >
                          <Play className="w-3 h-3 fill-current" />
                          Assistir
                        </button>
                      )}
                    </div>
                  )}

                  {!liveStream && friend.canViewProfile && friend.bio && (
                    <p className="text-xs text-[#D4D4D8] line-clamp-2">
                      {friend.bio}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onOpenChatWithFriend(friend)}
                      className="bs-fx-btn flex-1 min-h-[36px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Conversar
                    </button>
                    <button
                      type="button"
                      onClick={() => setInspectedUser(friend)}
                      className="min-h-[36px] px-3 rounded-lg border border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-xs text-[#E4E4E7] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      Perfil
                    </button>
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleRemoveFriend(friend.id)}
                      aria-label={`Remover ${friend.name}`}
                      className="min-h-[36px] px-2.5 rounded-lg border border-white/[0.1] hover:border-red-500/40 text-xs text-[#FCA5A5] inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
                    >
                      <UserMinus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Public Profile Card Modal respecting target privacy */}
      {inspectedUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={`Perfil de ${inspectedUser.name}`}
        >
          <div className="bs-fx-dialog bs-fx-border w-full max-w-lg rounded-2xl border border-white/[0.14] bg-[#0B0D0C] overflow-hidden shadow-2xl">
            <ResolvedBannerDiv
              rawUrl={
                inspectedUser.canViewProfile ? inspectedUser.bannerUrl : null
              }
              fallbackAccent={inspectedUser.profileCustomization.accentColor}
              bannerTransform={inspectedUser.profileCustomization.bannerTransform}
              className="h-32 relative"
            >
              <div className="absolute inset-0 bg-gradient-to-t from-[#0B0D0C] via-black/30 to-transparent" />
              <button
                type="button"
                onClick={() => setInspectedUser(null)}
                aria-label="Fechar perfil"
                className="absolute top-3 right-3 w-8 h-8 rounded-lg bg-black/60 border border-white/15 text-white inline-flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </ResolvedBannerDiv>

            <div className="px-6 pb-6 -mt-10 relative space-y-4">
              <div className="flex items-end justify-between gap-4">
                <ResolvedMediaImg
                  rawUrl={inspectedUser.avatarUrl}
                  variant="medium"
                  alt={inspectedUser.name}
                  className="w-20 h-20 rounded-2xl object-cover border-4 border-[#0B0D0C] bg-[#0B0D0C]"
                  fallback={
                    <div className="w-20 h-20 rounded-2xl border-4 border-[#0B0D0C] bg-emerald-500/20 flex items-center justify-center text-2xl font-bold text-emerald-300">
                      {inspectedUser.name.slice(0, 1).toUpperCase()}
                    </div>
                  }
                />

                <div className="flex items-center gap-2">
                  {inspectedLiveStream && onWatchStream && (
                    <button
                      type="button"
                      onClick={() => {
                        const room = inspectedLiveStream.roomName;
                        const mode = inspectedLiveStream.streamMode;
                        setInspectedUser(null);
                        onWatchStream(room, undefined, mode);
                      }}
                      className="min-h-[38px] px-4 rounded-xl bg-red-600 hover:bg-red-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      Assistir ao vivo
                    </button>
                  )}

                  {inspectedUser.canMessage && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = inspectedUser;
                        setInspectedUser(null);
                        onOpenChatWithFriend(target);
                      }}
                      className="bs-fx-btn min-h-[38px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Enviar mensagem
                    </button>
                  )}
                </div>
              </div>

              <div>
                <div className="flex items-center gap-2">
                  <h4 className="font-display text-lg font-bold text-white">
                    {inspectedUser.name}
                  </h4>
                  {inspectedLiveStream && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-600 text-[10px] font-bold uppercase tracking-wider text-white">
                      <Radio className="w-2.5 h-2.5 animate-pulse" />
                      Ao vivo
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-xs text-[#A1A1AA] mt-0.5">
                  <span>@{inspectedUser.username}</span>
                  <span>·</span>
                  <PresenceBadge
                    status={resolveFriendPresence(inspectedUser)}
                    size="md"
                  />
                </div>
              </div>

              {inspectedUser.canViewProfile ? (
                <p className="text-sm text-[#D4D4D8] leading-relaxed whitespace-pre-line">
                  {inspectedUser.bio || 'Sem biografia informada.'}
                </p>
              ) : (
                <div className="rounded-xl border border-white/[0.08] bg-[#070908] p-3.5 flex items-center gap-2.5 text-xs text-[#A1A1AA]">
                  <Lock className="w-4 h-4 shrink-0" />
                  <span>
                    As informações detalhadas deste perfil são restritas pelas configurações de privacidade do usuário.
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
