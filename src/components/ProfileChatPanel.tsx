import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
} from 'react';
import {
  AlertTriangle,
  BellOff,
  Check,
  Image as ImageIcon,
  Lock,
  MessageSquare,
  Palette,
  RotateCcw,
  Send,
  Sliders,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import {
  fetchChatMessages,
  fetchFriendsSnapshot,
  sendChatMessage,
  uploadMediaVariants,
} from '../lib/authClient';
import {
  validateImageFileFor4k,
  type Prepared4kMediaBundle,
} from '../lib/image4k';
import {
  buildChatBackgroundStyle,
  CHAT_BACKGROUND_IMAGE_PRESETS,
  DEFAULT_CHAT_CONVERSATION_THEME,
  DEFAULT_CHAT_CUSTOMIZATION,
  resolveChatThemeForFriend,
  sanitizeChatCustomization,
} from '../lib/profilePresets';
import type {
  ChatBackgroundPreset,
  ChatBubbleShape,
  ChatConversationTheme,
  ChatCustomizationConfig,
  ChatSubtleEffect,
  DirectMessage,
  FriendSummary,
  PublicUser,
  VisiblePresenceStatus,
} from '../shared/types';
import { ImageCropModal } from './ImageCropModal';
import { PresenceBadge } from './PresenceBadge';
import type { PresenceUpdateMap } from './ProfileFriendsPanel';
import { ResolvedMediaImg } from './ResolvedMedia';

interface ProfileChatPanelProps {
  user: PublicUser;
  initialPeer: FriendSummary | null;
  requestedPeerId?: string | null;
  requestedNonce?: number;
  incomingRealtimeMessage?: DirectMessage | null;
  presenceUpdates?: PresenceUpdateMap;
  mutedPeerIds?: string[];
  onToggleMutePeer?: (peerId: string) => void;
  onSaveChatCustomization: (next: ChatCustomizationConfig) => Promise<void>;
}

const CHAT_BG_OPTIONS: { id: ChatBackgroundPreset; label: string }[] = [
  { id: 'deep-black', label: 'Preto profundo' },
  { id: 'dark-gradient', label: 'Gradiente escuro' },
  { id: 'scifi-grid', label: 'Grade Sci-Fi' },
  { id: 'night-aurora', label: 'Aurora noturna' },
  { id: 'frosted-dark', label: 'Vidro fosco' },
  { id: 'preset-image', label: 'Imagem tema padrão' },
  { id: 'image', label: 'Imagem personalizada (até 4K)' },
  { id: 'custom', label: 'Cor personalizada' },
];

const BUBBLE_SHAPE_OPTIONS: { id: ChatBubbleShape; label: string }[] = [
  { id: 'classic', label: 'Clássico' },
  { id: 'modern-tail', label: 'Moderno com ponta' },
  { id: 'compact', label: 'Compacto' },
  { id: 'outlined', label: 'Contornado' },
];

const SUBTLE_EFFECT_OPTIONS: { id: ChatSubtleEffect; label: string }[] = [
  { id: 'none', label: 'Discreto / Limpo' },
  { id: 'subtle-glow', label: 'Brilho sutil' },
  { id: 'frosted', label: 'Vidro translúcido' },
  { id: 'soft-3d', label: 'Relevo 3D suave' },
];

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function ProfileChatPanel({
  user,
  initialPeer,
  requestedPeerId = null,
  requestedNonce = 0,
  incomingRealtimeMessage = null,
  presenceUpdates,
  mutedPeerIds = [],
  onToggleMutePeer,
  onSaveChatCustomization,
}: ProfileChatPanelProps) {
  const safeChatCustomization = useMemo(
    () =>
      sanitizeChatCustomization(
        user?.chatCustomization,
        DEFAULT_CHAT_CUSTOMIZATION,
      ),
    [user?.chatCustomization],
  );

  const [friends, setFriends] = useState<FriendSummary[]>([]);
  const [selectedPeer, setSelectedPeer] = useState<FriendSummary | null>(
    initialPeer,
  );
  const [activePeerId, setActivePeerId] = useState<string | null>(
    () => requestedPeerId ?? initialPeer?.id ?? null,
  );
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [loadingFriends, setLoadingFriends] = useState(true);
  const [loadingThread, setLoadingThread] = useState(
    Boolean(requestedPeerId ?? initialPeer?.id),
  );
  const [threadError, setThreadError] = useState<string | null>(null);
  const [draftMessage, setDraftMessage] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Per-conversation / user-isolated chat customization drawer
  const [customizerOpen, setCustomizerOpen] = useState(false);
  const [applyScope, setApplyScope] = useState<'global' | 'this-friend'>(
    activePeerId && safeChatCustomization.perFriendOverrides[activePeerId]
      ? 'this-friend'
      : 'global',
  );
  const [draftTheme, setDraftTheme] = useState<ChatConversationTheme>(() =>
    resolveChatThemeForFriend(safeChatCustomization, activePeerId),
  );
  const [savingTheme, setSavingTheme] = useState(false);
  const [themeSavedNotice, setThemeSavedNotice] = useState(false);

  // 4K Chat Background Upload & Crop state
  const chatBgInputRef = useRef<HTMLInputElement | null>(null);
  const [chatBgCropSrc, setChatBgCropSrc] = useState<string | null>(null);
  const [chatBgCropFile, setChatBgCropFile] = useState<File | null>(null);
  const [uploadingChatBg, setUploadingChatBg] = useState(false);

  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const threadReqSeqRef = useRef(0);
  const activePeerIdRef = useRef<string | null>(activePeerId);
  activePeerIdRef.current = activePeerId;
  const friendsRef = useRef<FriendSummary[]>(friends);
  friendsRef.current = friends;
  const threadCacheRef = useRef<Map<string, DirectMessage[]>>(new Map());

  useEffect(() => {
    return () => {
      if (chatBgCropSrc && chatBgCropSrc.startsWith('blob:')) {
        URL.revokeObjectURL(chatBgCropSrc);
      }
    };
  }, [chatBgCropSrc]);

  useEffect(() => {
    if (initialPeer) {
      setSelectedPeer(initialPeer);
      setActivePeerId(initialPeer.id);
      setThreadError(null);
      setErrorMsg(null);
    }
  }, [initialPeer]);

  // Fixed: depend ONLY on requestedNonce/requestedPeerId (never on friends)
  // so incoming messages updating friend previews never reset or reload the active chat.
  useEffect(() => {
    if (!requestedNonce) return;
    if (requestedPeerId) {
      const cached = threadCacheRef.current.get(requestedPeerId);
      setActivePeerId(requestedPeerId);
      setThreadError(null);
      setErrorMsg(null);
      if (cached) {
        setMessages(cached);
        setLoadingThread(false);
      } else if (activePeerIdRef.current !== requestedPeerId) {
        setMessages([]);
        setLoadingThread(true);
      }
      setSelectedPeer((prev) => {
        if (prev?.id === requestedPeerId) return prev;
        return friendsRef.current.find((f) => f.id === requestedPeerId) ?? null;
      });
    } else {
      setThreadError(null);
    }
  }, [requestedNonce, requestedPeerId]);

  useEffect(() => {
    const targetPeerId = selectedPeer?.id ?? activePeerId;
    const hasOverride = Boolean(
      targetPeerId && safeChatCustomization.perFriendOverrides[targetPeerId],
    );
    setApplyScope(hasOverride ? 'this-friend' : 'global');
    setDraftTheme(
      resolveChatThemeForFriend(safeChatCustomization, targetPeerId),
    );
  }, [selectedPeer?.id, activePeerId, safeChatCustomization]);

  useEffect(() => {
    let mounted = true;
    setLoadingFriends(true);
    void fetchFriendsSnapshot()
      .then((snap) => {
        if (!mounted) return;
        const nextFriends = Array.isArray(snap?.friends) ? snap.friends : [];
        setFriends(nextFriends);
        setActivePeerId((prevId) => prevId ?? nextFriends[0]?.id ?? null);
        setSelectedPeer((prev) => {
          const targetId = activePeerIdRef.current ?? prev?.id;
          if (targetId) {
            return nextFriends.find((f) => f.id === targetId) ?? prev;
          }
          return nextFriends[0] ?? null;
        });
      })
      .catch((err) => {
        console.error('[BLACK STREAM] Falha ao carregar contatos do chat:', err);
      })
      .finally(() => {
        if (mounted) setLoadingFriends(false);
      });
    return () => {
      mounted = false;
    };
  }, [user.id]);

  const loadThread = useCallback(async (peerId: string, silent = false) => {
    const seq = ++threadReqSeqRef.current;
    const cached = threadCacheRef.current.get(peerId);
    if (!silent) {
      if (cached && cached.length > 0) {
        setMessages(cached);
        setLoadingThread(false);
      } else {
        setLoadingThread(true);
      }
      setThreadError(null);
    }
    try {
      const data = await fetchChatMessages(peerId, { skipPeer: silent });
      if (seq !== threadReqSeqRef.current || activePeerIdRef.current !== peerId) {
        return;
      }
      const fetched = Array.isArray(data?.messages) ? data.messages : [];
      setMessages((prev) => {
        // Keep any in-flight optimistic messages not yet confirmed by the server
        const pendingOptimistic = prev.filter(
          (m) =>
            m.id.startsWith('temp-') &&
            !fetched.some(
              (f) =>
                f.fromUserId === m.fromUserId &&
                f.toUserId === m.toUserId &&
                f.text === m.text &&
                Math.abs(f.createdAt - m.createdAt) < 15_000,
            ),
        );
        const merged =
          pendingOptimistic.length > 0
            ? [...fetched, ...pendingOptimistic]
            : fetched;
        threadCacheRef.current.set(peerId, merged);
        if (
          prev.length === merged.length &&
          prev.every(
            (m, i) =>
              m.id === merged[i]?.id && m.createdAt === merged[i]?.createdAt,
          )
        ) {
          return prev;
        }
        return merged;
      });
      if (data?.peer) {
        setSelectedPeer(data.peer);
      }
      setThreadError(null);
      setErrorMsg(null);
    } catch (err) {
      if (seq !== threadReqSeqRef.current || activePeerIdRef.current !== peerId) {
        return;
      }
      console.error('[BLACK STREAM] Erro ao carregar conversa:', peerId, err);
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar esta conversa.';
      if (!silent && !cached?.length) {
        setThreadError(msg);
      } else if (!silent) {
        setErrorMsg(msg);
      }
    } finally {
      if (!silent && seq === threadReqSeqRef.current) {
        setLoadingThread(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!activePeerId) {
      setMessages([]);
      setLoadingThread(false);
      setThreadError(null);
      return undefined;
    }
    const cached = threadCacheRef.current.get(activePeerId);
    if (cached) {
      setMessages(cached);
      setLoadingThread(false);
      void loadThread(activePeerId, true);
    } else {
      void loadThread(activePeerId, false);
    }
    // Lightweight fallback sync every 20s only while tab is visible (realtime pushes immediately)
    const interval = window.setInterval(() => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      void loadThread(activePeerId, true);
    }, 20_000);
    return () => window.clearInterval(interval);
  }, [activePeerId, loadThread]);

  // Append incoming WebSocket / Supabase real-time message cleanly without duplicate IDs or reload spinners
  useEffect(() => {
    if (!incomingRealtimeMessage) return;
    const msg = incomingRealtimeMessage;
    const peerId =
      msg.fromUserId === user.id ? msg.toUserId : msg.fromUserId;

    const reconcileList = (prev: DirectMessage[]): DirectMessage[] => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      // Replace matching optimistic temp message if present
      const tempIdx = prev.findIndex(
        (m) =>
          m.id.startsWith('temp-') &&
          m.fromUserId === msg.fromUserId &&
          m.toUserId === msg.toUserId &&
          m.text === msg.text &&
          Math.abs(m.createdAt - msg.createdAt) < 15_000,
      );
      if (tempIdx >= 0) {
        const next = [...prev];
        next[tempIdx] = msg;
        return next;
      }
      return [...prev, msg];
    };

    const cachedThread = threadCacheRef.current.get(peerId);
    if (cachedThread) {
      threadCacheRef.current.set(peerId, reconcileList(cachedThread));
    }

    if (activePeerId && peerId === activePeerId) {
      setMessages((prev) => {
        const next = reconcileList(prev);
        threadCacheRef.current.set(peerId, next);
        return next;
      });
    }

    setFriends((prev) =>
      prev.map((f) =>
        f.id === peerId
          ? {
              ...f,
              lastMessagePreview: msg.text,
              lastMessageAt: msg.createdAt,
            }
          : f,
      ),
    );
  }, [incomingRealtimeMessage, activePeerId, user.id]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  function resolveFriendPresence(friend: FriendSummary): VisiblePresenceStatus {
    const live = presenceUpdates?.[friend.id];
    if (live) return live.presenceStatus;
    return friend.presenceStatus ?? (friend.isOnline ? 'online' : 'offline');
  }

  function handleChatBgFileChosen(e: ChangeEvent<HTMLInputElement>) {
    setErrorMsg(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const validationErr = validateImageFileFor4k(file);
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }
    const nextUrl = URL.createObjectURL(file);
    setChatBgCropFile(file);
    setChatBgCropSrc((prev) => {
      if (prev && prev.startsWith('blob:')) {
        URL.revokeObjectURL(prev);
      }
      return nextUrl;
    });
  }

  async function handleSaveChatBgBundle(bundle: Prepared4kMediaBundle) {
    setUploadingChatBg(true);
    setErrorMsg(null);
    try {
      const result = await uploadMediaVariants({
        kind: 'chatbg',
        fullBlob: bundle.fullBlob,
        originalBlob: bundle.originalBlob,
        mediumBlob: bundle.mediumBlob,
        thumbBlob: bundle.thumbBlob,
      });
      setDraftTheme((prev) => ({
        ...prev,
        backgroundPreset: 'image',
        backgroundImageUrl: result.url,
      }));
      setChatBgCropFile(null);
      setChatBgCropSrc(null);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar a imagem de fundo do chat.',
      );
    } finally {
      setUploadingChatBg(false);
    }
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const targetPeerId = selectedPeer?.id ?? activePeerId;
    const cleanText = draftMessage.trim();
    if (!targetPeerId || !cleanText) return;

    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const optimisticMessage: DirectMessage = {
      id: tempId,
      fromUserId: user.id,
      toUserId: targetPeerId,
      text: cleanText,
      createdAt: Date.now(),
    };

    // Instant WhatsApp-like optimistic update without blocking or spinner
    setErrorMsg(null);
    setDraftMessage('');
    setMessages((prev) => {
      const next = [...prev, optimisticMessage];
      threadCacheRef.current.set(targetPeerId, next);
      return next;
    });
    setFriends((prev) =>
      prev.map((f) =>
        f.id === targetPeerId
          ? {
              ...f,
              lastMessagePreview: cleanText,
              lastMessageAt: optimisticMessage.createdAt,
            }
          : f,
      ),
    );
    setSending(true);

    try {
      const sent = await sendChatMessage(targetPeerId, cleanText);
      const replaceOptimistic = (prev: DirectMessage[]): DirectMessage[] => {
        const alreadyHasReal = prev.some((m) => m.id === sent.id);
        if (alreadyHasReal) {
          return prev.filter((m) => m.id !== tempId);
        }
        const idx = prev.findIndex((m) => m.id === tempId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = sent;
          return next;
        }
        return [...prev, sent];
      };

      const cached = threadCacheRef.current.get(targetPeerId);
      if (cached) {
        threadCacheRef.current.set(targetPeerId, replaceOptimistic(cached));
      }
      if (activePeerIdRef.current === targetPeerId) {
        setMessages((prev) => {
          const next = replaceOptimistic(prev);
          threadCacheRef.current.set(targetPeerId, next);
          return next;
        });
      }
    } catch (err) {
      // Roll back optimistic message and restore draft if send fails
      const removeOptimistic = (prev: DirectMessage[]) =>
        prev.filter((m) => m.id !== tempId);
      const cached = threadCacheRef.current.get(targetPeerId);
      if (cached) {
        threadCacheRef.current.set(targetPeerId, removeOptimistic(cached));
      }
      if (activePeerIdRef.current === targetPeerId) {
        setMessages((prev) => removeOptimistic(prev));
      }
      setDraftMessage((curr) => (curr.trim() ? curr : cleanText));
      setErrorMsg(
        err instanceof Error ? err.message : 'Não foi possível enviar.',
      );
    } finally {
      setSending(false);
    }
  }

  async function handleSaveTheme() {
    setSavingTheme(true);
    setThemeSavedNotice(false);
    setErrorMsg(null);
    try {
      const current = safeChatCustomization;
      let nextConfig: ChatCustomizationConfig;
      if (applyScope === 'this-friend' && selectedPeer) {
        nextConfig = {
          ...current,
          perFriendOverrides: {
            ...current.perFriendOverrides,
            [selectedPeer.id]: { ...draftTheme },
          },
        };
      } else {
        nextConfig = {
          ...draftTheme,
          perFriendOverrides: { ...current.perFriendOverrides },
        };
      }
      await onSaveChatCustomization(nextConfig);
      setThemeSavedNotice(true);
      window.setTimeout(() => setThemeSavedNotice(false), 2200);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Erro ao salvar aparência do chat.',
      );
    } finally {
      setSavingTheme(false);
    }
  }

  async function handleResetTheme() {
    setSavingTheme(true);
    setErrorMsg(null);
    try {
      const current = safeChatCustomization;
      if (applyScope === 'this-friend' && selectedPeer) {
        const nextOverrides = { ...current.perFriendOverrides };
        delete nextOverrides[selectedPeer.id];
        await onSaveChatCustomization({
          ...current,
          perFriendOverrides: nextOverrides,
        });
      } else {
        await onSaveChatCustomization({
          ...DEFAULT_CHAT_CONVERSATION_THEME,
          perFriendOverrides: current.perFriendOverrides,
        });
      }
      setDraftTheme({ ...DEFAULT_CHAT_CONVERSATION_THEME });
      setThemeSavedNotice(true);
      window.setTimeout(() => setThemeSavedNotice(false), 2200);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Erro ao restaurar aparência do chat.',
      );
    } finally {
      setSavingTheme(false);
    }
  }

  function buildBubbleStyle(isSelf: boolean): CSSProperties {
    const color = isSelf
      ? draftTheme.sentBubbleColor
      : draftTheme.receivedBubbleColor;
    const radius = draftTheme.bubbleRadius;
    const baseRadius =
      draftTheme.bubbleShape === 'modern-tail'
        ? isSelf
          ? `${radius}px ${radius}px 4px ${radius}px`
          : `${radius}px ${radius}px ${radius}px 4px`
        : `${radius}px`;

    const style: CSSProperties = {
      borderRadius: baseRadius,
      backgroundColor:
        draftTheme.bubbleShape === 'outlined' ? 'rgba(10,10,14,0.75)' : color,
      borderWidth: '1px',
      borderStyle: 'solid',
      borderColor:
        draftTheme.bubbleShape === 'outlined'
          ? color
          : 'rgba(255, 255, 255, 0.14)',
    };

    if (draftTheme.subtleEffect === 'subtle-glow') {
      style.boxShadow = `0 4px 16px ${color}33`;
    } else if (draftTheme.subtleEffect === 'frosted') {
      style.backdropFilter = 'blur(8px)';
      if (draftTheme.bubbleShape !== 'outlined') {
        style.backgroundColor = `${color}CC`;
      }
    } else if (draftTheme.subtleEffect === 'soft-3d') {
      style.boxShadow =
        '0 3px 0 rgba(0, 0, 0, 0.45), 0 8px 16px rgba(0, 0, 0, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.24)';
    }

    return style;
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Conversations List */}
        <aside className="bs-fx-panel bs-fx-border lg:col-span-4 rounded-2xl border border-white/[0.08] bg-[#0B0D0C]/90 p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between border-b border-white/[0.07] pb-2.5">
            <h3 className="font-display text-sm font-semibold text-white flex items-center gap-2">
              <MessageSquare className="w-4 h-4 text-emerald-400" />
              Conversas ({friends.length})
            </h3>
          </div>

          {loadingFriends ? (
            <p className="text-xs text-[#A1A1AA] py-4">Carregando contatos...</p>
          ) : friends.length === 0 ? (
            <p className="text-xs text-[#A1A1AA] leading-relaxed py-4">
              Adicione amigos na aba Amigos para iniciar conversas privadas com visual personalizado.
            </p>
          ) : (
            <div className="space-y-1.5 overflow-y-auto max-h-[420px]">
              {friends.map((friend) => {
                const active = (selectedPeer?.id ?? activePeerId) === friend.id;
                const displayName = friend.name || 'Usuário';
                return (
                  <button
                    key={friend.id}
                    type="button"
                    onClick={() => {
                      setSelectedPeer(friend);
                      setActivePeerId(friend.id);
                      setThreadError(null);
                      setErrorMsg(null);
                    }}
                    className={`w-full p-2.5 rounded-xl border text-left flex items-center gap-3 transition-colors cursor-pointer ${
                      active
                        ? 'border-emerald-400/60 bg-emerald-950/35 text-white'
                        : 'border-white/[0.06] bg-[#070908] hover:border-white/[0.16] text-[#D4D4D8]'
                    }`}
                  >
                    <ResolvedMediaImg
                      rawUrl={friend.avatarUrl}
                      variant="thumb"
                      alt={displayName}
                      className="w-9 h-9 rounded-full object-cover border border-white/15 shrink-0"
                      fallback={
                        <div className="w-9 h-9 rounded-full bg-emerald-500/20 border border-emerald-400/35 flex items-center justify-center text-xs font-bold text-emerald-300 shrink-0">
                          {displayName.slice(0, 1).toUpperCase()}
                        </div>
                      }
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <p className="text-xs font-semibold text-white truncate">
                          {displayName}
                        </p>
                        <PresenceBadge
                          status={resolveFriendPresence(friend)}
                          showLabel={false}
                        />
                      </div>
                      <p className="text-[11px] text-[#A1A1AA] truncate">
                        {friend.lastMessagePreview || `@${friend.username}`}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* Active Conversation Thread + Chat Customizer */}
        <section className="bs-fx-panel bs-fx-border lg:col-span-8 rounded-2xl border border-white/[0.08] bg-[#0B0D0C]/90 overflow-hidden flex flex-col min-h-[480px]">
          <input
            ref={chatBgInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/avif"
            onChange={handleChatBgFileChosen}
            className="sr-only"
            aria-label="Escolher imagem de fundo da conversa (até 4K)"
          />

          {/* Chat Header */}
          <div className="px-4 py-3 border-b border-white/[0.08] bg-[#070908] flex flex-wrap items-center justify-between gap-3">
            {selectedPeer ? (
              <div className="flex items-center gap-3 min-w-0">
                <ResolvedMediaImg
                  rawUrl={selectedPeer.avatarUrl}
                  variant="thumb"
                  alt={selectedPeer.name || 'Contato'}
                  className="w-9 h-9 rounded-full object-cover border border-white/15 shrink-0"
                  fallback={
                    <div className="w-9 h-9 rounded-full bg-emerald-500/20 border border-emerald-400/35 flex items-center justify-center text-xs font-bold text-emerald-300 shrink-0">
                      {(selectedPeer.name || 'U').slice(0, 1).toUpperCase()}
                    </div>
                  }
                />
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white truncate">
                    {selectedPeer.name || 'Usuário'}
                  </p>
                  <div className="flex items-center gap-2 text-[11px] text-[#A1A1AA]">
                    <span>@{selectedPeer.username}</span>
                    <span>·</span>
                    <PresenceBadge status={resolveFriendPresence(selectedPeer)} />
                  </div>
                </div>
              </div>
            ) : (
              <span className="text-xs font-medium text-[#A1A1AA]">
                Selecione uma conversa ou personalize o estilo do seu chat
              </span>
            )}

            <div className="flex items-center gap-2">
              {selectedPeer && onToggleMutePeer && (
                <button
                  type="button"
                  onClick={() => onToggleMutePeer(selectedPeer.id)}
                  title={
                    mutedPeerIds.includes(selectedPeer.id)
                      ? 'Reativar notificações desta conversa'
                      : 'Silenciar notificações desta conversa'
                  }
                  className={`min-h-[36px] px-2.5 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                    mutedPeerIds.includes(selectedPeer.id)
                      ? 'border-amber-500/45 bg-amber-950/35 text-amber-200'
                      : 'border-white/[0.1] bg-[#121016] hover:bg-white/[0.08] text-[#A1A1AA]'
                  }`}
                >
                  {mutedPeerIds.includes(selectedPeer.id) ? (
                    <>
                      <BellOff className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Silenciada</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Alertas</span>
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => setCustomizerOpen((prev) => !prev)}
                className={`min-h-[36px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  customizerOpen
                    ? 'border-emerald-400 bg-emerald-600 text-white'
                    : 'border-white/[0.12] bg-[#121016] hover:bg-white/[0.08] text-[#E4E4E7]'
                }`}
              >
                <Palette className="w-3.5 h-3.5" />
                Personalizar conversa
              </button>
            </div>
          </div>

          {/* Inline Individual Chat Customization Panel */}
          {customizerOpen && (
            <div className="border-b border-white/[0.08] bg-[#090B0E] p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-emerald-400" />
                  <span className="text-xs font-semibold text-white">
                    Personalização individual das conversas (somente sua conta)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setCustomizerOpen(false)}
                  aria-label="Fechar personalização do chat"
                  className="text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {selectedPeer && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-[#A1A1AA]">Aplicar em:</span>
                  <button
                    type="button"
                    onClick={() => setApplyScope('global')}
                    className={`px-3 py-1 rounded-lg border cursor-pointer ${
                      applyScope === 'global'
                        ? 'border-emerald-400 bg-emerald-600 text-white font-semibold'
                        : 'border-white/[0.1] bg-[#07080A] text-[#D4D4D8]'
                    }`}
                  >
                    Todas as minhas conversas
                  </button>
                  <button
                    type="button"
                    onClick={() => setApplyScope('this-friend')}
                    className={`px-3 py-1 rounded-lg border cursor-pointer ${
                      applyScope === 'this-friend'
                        ? 'border-emerald-400 bg-emerald-600 text-white font-semibold'
                        : 'border-white/[0.1] bg-[#07080A] text-[#D4D4D8]'
                    }`}
                  >
                    Somente com {selectedPeer.name}
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="block text-[#D4D4D8] font-medium">
                    Fundo da conversa
                  </span>
                  <select
                    value={draftTheme.backgroundPreset}
                    onChange={(e) =>
                      setDraftTheme((prev) => ({
                        ...prev,
                        backgroundPreset: e.target.value as ChatBackgroundPreset,
                      }))
                    }
                    className="w-full min-h-[36px] px-2.5 rounded-lg border border-white/[0.12] bg-[#06070A] text-white"
                  >
                    {CHAT_BG_OPTIONS.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>

                {draftTheme.backgroundPreset === 'custom' && (
                  <label className="space-y-1">
                    <span className="block text-[#D4D4D8] font-medium">
                      Cor do fundo
                    </span>
                    <div className="flex items-center gap-2 min-h-[36px] px-2.5 rounded-lg border border-white/[0.12] bg-[#06070A]">
                      <input
                        type="color"
                        value={draftTheme.customBackgroundColor}
                        onChange={(e) =>
                          setDraftTheme((prev) => ({
                            ...prev,
                            customBackgroundColor: e.target.value.toUpperCase(),
                          }))
                        }
                        className="w-6 h-6 bg-transparent border-0 cursor-pointer p-0"
                      />
                      <span className="font-mono-tabular text-[#D4D4D8]">
                        {draftTheme.customBackgroundColor}
                      </span>
                    </div>
                  </label>
                )}

                <label className="space-y-1">
                  <span className="block text-[#D4D4D8] font-medium">
                    Cor das mensagens enviadas
                  </span>
                  <div className="flex items-center gap-2 min-h-[36px] px-2.5 rounded-lg border border-white/[0.12] bg-[#06070A]">
                    <input
                      type="color"
                      value={draftTheme.sentBubbleColor}
                      onChange={(e) =>
                        setDraftTheme((prev) => ({
                          ...prev,
                          sentBubbleColor: e.target.value.toUpperCase(),
                        }))
                      }
                      className="w-6 h-6 bg-transparent border-0 cursor-pointer p-0"
                    />
                    <span className="font-mono-tabular text-[#D4D4D8]">
                      {draftTheme.sentBubbleColor}
                    </span>
                  </div>
                </label>

                <label className="space-y-1">
                  <span className="block text-[#D4D4D8] font-medium">
                    Cor das mensagens recebidas
                  </span>
                  <div className="flex items-center gap-2 min-h-[36px] px-2.5 rounded-lg border border-white/[0.12] bg-[#06070A]">
                    <input
                      type="color"
                      value={draftTheme.receivedBubbleColor}
                      onChange={(e) =>
                        setDraftTheme((prev) => ({
                          ...prev,
                          receivedBubbleColor: e.target.value.toUpperCase(),
                        }))
                      }
                      className="w-6 h-6 bg-transparent border-0 cursor-pointer p-0"
                    />
                    <span className="font-mono-tabular text-[#D4D4D8]">
                      {draftTheme.receivedBubbleColor}
                    </span>
                  </div>
                </label>

                <label className="space-y-1">
                  <span className="block text-[#D4D4D8] font-medium">
                    Formato dos balões
                  </span>
                  <select
                    value={draftTheme.bubbleShape}
                    onChange={(e) =>
                      setDraftTheme((prev) => ({
                        ...prev,
                        bubbleShape: e.target.value as ChatBubbleShape,
                      }))
                    }
                    className="w-full min-h-[36px] px-2.5 rounded-lg border border-white/[0.12] bg-[#06070A] text-white"
                  >
                    {BUBBLE_SHAPE_OPTIONS.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="block text-[#D4D4D8] font-medium">
                    Efeitos visuais discretos
                  </span>
                  <select
                    value={draftTheme.subtleEffect}
                    onChange={(e) =>
                      setDraftTheme((prev) => ({
                        ...prev,
                        subtleEffect: e.target.value as ChatSubtleEffect,
                      }))
                    }
                    className="w-full min-h-[36px] px-2.5 rounded-lg border border-white/[0.12] bg-[#06070A] text-white"
                  >
                    {SUBTLE_EFFECT_OPTIONS.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[#D4D4D8] font-medium">
                    <span>Arredondamento</span>
                    <span className="font-mono-tabular text-emerald-300">
                      {draftTheme.bubbleRadius}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={4}
                    max={24}
                    step={1}
                    value={draftTheme.bubbleRadius}
                    onChange={(e) =>
                      setDraftTheme((prev) => ({
                        ...prev,
                        bubbleRadius: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-emerald-500 cursor-pointer"
                  />
                </div>
              </div>

              {/* Preset Image Gallery */}
              {draftTheme.backgroundPreset === 'preset-image' && (
                <div className="space-y-2 pt-2 border-t border-white/[0.06] text-xs">
                  <span className="block font-medium text-[#D4D4D8]">
                    Temas visuais de fundo para conversa
                  </span>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {CHAT_BACKGROUND_IMAGE_PRESETS.map((preset) => {
                      const active =
                        (draftTheme.backgroundPresetImageId ?? 'crimson-horizon') ===
                        preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() =>
                            setDraftTheme((prev) => ({
                              ...prev,
                              backgroundPreset: 'preset-image',
                              backgroundPresetImageId: preset.id,
                            }))
                          }
                          className={`rounded-xl border overflow-hidden text-left cursor-pointer transition-all ${
                            active
                              ? 'border-emerald-400 ring-1 ring-emerald-400/50'
                              : 'border-white/[0.1] hover:border-white/[0.25]'
                          }`}
                        >
                          <div className="h-11 w-full" style={preset.style} />
                          <div className="px-2 py-1.5 bg-[#06070A]">
                            <span className="block text-[11px] font-semibold text-white truncate">
                              {preset.name}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 4K Custom Image Upload & Framing Controls */}
              {(draftTheme.backgroundPreset === 'image' ||
                draftTheme.backgroundPreset === 'preset-image') && (
                <div className="rounded-xl border border-white/[0.08] bg-[#06070A] p-3.5 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ImageIcon className="w-4 h-4 text-emerald-400" />
                      <div>
                        <span className="block font-semibold text-white">
                          Imagem de fundo personalizada (até 4K)
                        </span>
                        <span className="block text-[11px] text-[#A1A1AA]">
                          Envie PNG, JPG, WEBP ou AVIF com enquadramento e escurecimento sem afetar o resto do app.
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => chatBgInputRef.current?.click()}
                        className="min-h-[34px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        {draftTheme.backgroundImageUrl
                          ? 'Trocar imagem 4K'
                          : 'Enviar imagem (até 4K)'}
                      </button>
                      {draftTheme.backgroundImageUrl && (
                        <button
                          type="button"
                          onClick={() =>
                            setDraftTheme((prev) => ({
                              ...prev,
                              backgroundPreset: 'deep-black',
                              backgroundImageUrl: null,
                            }))
                          }
                          aria-label="Remover imagem personalizada do chat"
                          className="min-h-[34px] px-2.5 rounded-lg border border-red-500/35 bg-red-950/35 text-[#FCA5A5] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-[#D4D4D8]">
                        <span>Enquadramento horizontal</span>
                        <span className="font-mono-tabular text-emerald-300">
                          {draftTheme.backgroundPositionX ?? 50}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={draftTheme.backgroundPositionX ?? 50}
                        onChange={(e) =>
                          setDraftTheme((prev) => ({
                            ...prev,
                            backgroundPositionX: Number(e.target.value),
                          }))
                        }
                        className="w-full accent-emerald-500 cursor-pointer"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-[#D4D4D8]">
                        <span>Enquadramento vertical</span>
                        <span className="font-mono-tabular text-emerald-300">
                          {draftTheme.backgroundPositionY ?? 50}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={draftTheme.backgroundPositionY ?? 50}
                        onChange={(e) =>
                          setDraftTheme((prev) => ({
                            ...prev,
                            backgroundPositionY: Number(e.target.value),
                          }))
                        }
                        className="w-full accent-emerald-500 cursor-pointer"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-[#D4D4D8]">
                        <span>Escurecimento (contraste)</span>
                        <span className="font-mono-tabular text-emerald-300">
                          {draftTheme.backgroundOverlayOpacity ?? 50}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={90}
                        value={draftTheme.backgroundOverlayOpacity ?? 50}
                        onChange={(e) =>
                          setDraftTheme((prev) => ({
                            ...prev,
                            backgroundOverlayOpacity: Number(e.target.value),
                          }))
                        }
                        className="w-full accent-emerald-500 cursor-pointer"
                      />
                    </div>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
                <button
                  type="button"
                  disabled={savingTheme}
                  onClick={() => void handleResetTheme()}
                  className="text-xs text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  Restaurar padrão do chat
                </button>
                <div className="flex items-center gap-2.5">
                  {themeSavedNotice && (
                    <span className="text-xs text-emerald-300 inline-flex items-center gap-1">
                      <Check className="w-3.5 h-3.5" />
                      Salvo!
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={savingTheme}
                    onClick={() => void handleSaveTheme()}
                    className="bs-fx-btn min-h-[34px] px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                  >
                    {savingTheme ? 'Salvando...' : 'Salvar estilo do chat'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Messages Viewport (uses live draftTheme so user previews 4K background & bubbles instantly!) */}
          <div
            style={buildChatBackgroundStyle(draftTheme)}
            className="relative flex-1 overflow-hidden flex flex-col max-h-[400px]"
          >
            {draftTheme.backgroundPreset === 'image' &&
              draftTheme.backgroundImageUrl && (
                <ResolvedMediaImg
                  rawUrl={draftTheme.backgroundImageUrl}
                  variant="full"
                  alt=""
                  draggable={false}
                  style={{
                    objectPosition: `${draftTheme.backgroundPositionX ?? 50}% ${draftTheme.backgroundPositionY ?? 50}%`,
                  }}
                  className="absolute inset-0 w-full h-full object-cover pointer-events-none select-none z-0"
                />
              )}

            {(draftTheme.backgroundPreset === 'image' ||
              draftTheme.backgroundPreset === 'preset-image') && (
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-[#050608] pointer-events-none z-0"
                style={{
                  opacity: Math.min(
                    0.9,
                    Math.max(0, (draftTheme.backgroundOverlayOpacity ?? 50) / 100),
                  ),
                }}
              />
            )}

            <div className="relative z-10 flex-1 p-4 space-y-3 overflow-y-auto">
            {threadError && messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-10 px-4 space-y-3">
                <div className="w-10 h-10 rounded-xl bg-red-500/15 border border-red-500/35 flex items-center justify-center">
                  <AlertTriangle className="w-5 h-5 text-[#EF4444]" />
                </div>
                <div className="space-y-1 max-w-sm">
                  <p className="text-sm font-semibold text-white">
                    Não foi possível abrir esta conversa
                  </p>
                  <p className="text-xs text-[#FCA5A5]">{threadError}</p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  {activePeerId && (
                    <button
                      type="button"
                      onClick={() => void loadThread(activePeerId)}
                      className="min-h-[34px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Tentar novamente
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setThreadError(null);
                      setErrorMsg(null);
                      setSelectedPeer(null);
                      setActivePeerId(null);
                    }}
                    className="min-h-[34px] px-3.5 rounded-xl border border-white/[0.14] bg-white/[0.04] hover:bg-white/[0.08] text-xs font-medium text-[#E4E4E7] cursor-pointer"
                  >
                    Voltar para conversas
                  </button>
                </div>
              </div>
            ) : !activePeerId && !selectedPeer ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-10 space-y-3">
                <MessageSquare className="w-8 h-8 text-[#52525B]" />
                <p className="text-sm font-medium text-white">
                  Pré-visualização do estilo de conversa
                </p>
                <div className="w-full max-w-sm space-y-2.5 text-left">
                  <div className="flex justify-start">
                    <div
                      style={buildBubbleStyle(false)}
                      className={`max-w-[80%] text-xs text-white ${
                        draftTheme.bubbleShape === 'compact'
                          ? 'px-2.5 py-1.5'
                          : 'px-3.5 py-2.5'
                      }`}
                    >
                      E aí! Vai abrir a transmissão agora?
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <div
                      style={buildBubbleStyle(true)}
                      className={`max-w-[80%] text-xs text-white ${
                        draftTheme.bubbleShape === 'compact'
                          ? 'px-2.5 py-1.5'
                          : 'px-3.5 py-2.5'
                      }`}
                    >
                      Sim! Já estou entrando ao vivo em 1080p 60fps.
                    </div>
                  </div>
                </div>
              </div>
            ) : loadingThread && messages.length === 0 ? (
              <p className="text-xs text-[#A1A1AA] text-center py-8">
                Carregando conversa...
              </p>
            ) : !selectedPeer ? (
              <p className="text-xs text-[#A1A1AA] text-center py-8">
                Selecione uma conversa à esquerda para visualizar as mensagens.
              </p>
            ) : messages.length === 0 ? (
              <p className="text-xs text-[#A1A1AA] text-center py-8">
                Nenhuma mensagem ainda. Diga olá para {selectedPeer.name || 'seu amigo'}!
              </p>
            ) : (
              messages.map((msg) => {
                const isSelf = msg.fromUserId === user.id;
                return (
                  <div
                    key={msg.id}
                    className={`flex ${isSelf ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      style={buildBubbleStyle(isSelf)}
                      className={`max-w-[78%] text-white ${
                        draftTheme.bubbleShape === 'compact'
                          ? 'px-3 py-1.5 text-xs'
                          : 'px-4 py-2.5 text-sm'
                      }`}
                    >
                      <p className="whitespace-pre-wrap break-words leading-relaxed">
                        {msg.text}
                      </p>
                      <span className="block text-[10px] text-white/65 mt-1 text-right font-mono-tabular">
                        {formatTime(msg.createdAt)}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
            <div ref={threadEndRef} />
            </div>
          </div>

          {errorMsg && (
            <p className="px-4 py-2 text-xs text-[#FCA5A5] bg-red-950/40 border-t border-red-500/30">
              {errorMsg}
            </p>
          )}

          {/* Composer */}
          {selectedPeer && (
            <form
              onSubmit={handleSend}
              className="p-3 border-t border-white/[0.08] bg-[#070908] flex items-center gap-2.5"
            >
              {!selectedPeer.canMessage ? (
                <div className="w-full py-2 px-3 rounded-xl bg-white/[0.04] text-xs text-[#A1A1AA] flex items-center gap-2">
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    As configurações de privacidade deste usuário impedem o envio de mensagens no momento.
                  </span>
                </div>
              ) : (
                <>
                  <input
                    type="text"
                    maxLength={1000}
                    value={draftMessage}
                    onChange={(e) => setDraftMessage(e.target.value)}
                    placeholder={`Mensagem para ${selectedPeer.name}...`}
                    className="flex-1 min-h-[42px] px-3.5 rounded-xl border border-white/[0.12] bg-[#0B0D0C] text-sm text-white placeholder-[#52525B] focus:outline-none focus:border-emerald-400"
                  />
                  <button
                    type="submit"
                    disabled={sending || !draftMessage.trim()}
                    className="bs-fx-btn min-h-[42px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Enviar
                  </button>
                </>
              )}
            </form>
          )}
        </section>
      </div>

      {/* Interactive 4K Background Cropper for Chat Conversation */}
      <ImageCropModal
        open={Boolean(chatBgCropSrc)}
        title="Ajustar imagem de fundo da conversa (até 4K)"
        subtitle="Enquadre sua imagem para usar como fundo exclusivo deste chat."
        imageSrc={chatBgCropSrc}
        sourceFile={chatBgCropFile}
        aspect="background"
        saving={uploadingChatBg}
        onCancel={() => {
          setChatBgCropFile(null);
          setChatBgCropSrc(null);
        }}
        onSaveBundle={(bundle) => handleSaveChatBgBundle(bundle)}
      />
    </div>
  );
}
