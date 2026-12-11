import type {
  FriendSummary,
  PublicStream,
  StreamMode,
  StreamQuality,
  VisiblePresenceStatus,
} from '../shared/types';
import type { PresenceUpdateMap } from '../components/ProfileFriendsPanel';
import type { MiniBlackQualityValue } from '../components/MiniBlackDocumentPip';

export type MiniBlackWindowMode = 'compact' | 'expanded' | 'fullscreen';
export type MiniBlackActiveTab = 'player' | 'watch' | 'broadcast';
export type MiniBlackFriendWatchStatus = 'streaming' | 'online' | 'offline';

export interface MiniBlackAvailableStream {
  roomName: string;
  title: string;
  hostName: string;
  hostUserId?: string | null;
  viewerCount: number;
  quality: StreamQuality;
  hasAudio: boolean;
  streamMode: StreamMode;
  startedAt: number;
}

export interface MiniBlackFriendEntry {
  id: string;
  name: string;
  username: string;
  avatarUrl: string | null;
  status: MiniBlackFriendWatchStatus;
  presenceStatus: VisiblePresenceStatus;
  stream: MiniBlackAvailableStream | null;
}

export interface MiniBlackWatchDirectory {
  friends: MiniBlackFriendEntry[];
  streamingFriends: MiniBlackFriendEntry[];
  onlineFriends: MiniBlackFriendEntry[];
  offlineFriends: MiniBlackFriendEntry[];
  extraLiveStreams: MiniBlackAvailableStream[];
  allLiveStreams: MiniBlackAvailableStream[];
}

export interface MiniBlackPlaybackSnapshot {
  roomName: string;
  title: string;
  hostName: string | null;
  muted: boolean;
  volume: number;
  localPaused: boolean;
  canPlaybackAudio: boolean;
  hasAudioTrack: boolean;
  selectedQuality: MiniBlackQualityValue;
  availableQualities: Array<{ value: MiniBlackQualityValue; label: string }>;
  resolutionText: string;
  fpsText: string;
  connectionState: 'connected' | 'connecting' | 'reconnecting' | 'disconnected' | 'ended';
  connectionLabel: string;
  isReconnecting: boolean;
  endedReason: string | null;
}

export {
  computeMiniBlackFrameProfile,
  type MiniBlackFrameProfile,
  type MiniBlackViewportHint,
} from './miniBlackFrameScheduler';

function toAvailableStream(stream: PublicStream): MiniBlackAvailableStream {
  return {
    roomName: stream.roomName,
    title: stream.title || 'Transmissão ao vivo',
    hostName: stream.hostName || 'Amigo',
    hostUserId: stream.hostUserId ?? null,
    viewerCount: typeof stream.viewerCount === 'number' ? stream.viewerCount : 0,
    quality: stream.quality,
    hasAudio: Boolean(stream.hasTabAudio),
    streamMode: stream.streamMode ?? 'friends',
    startedAt: stream.startedAt,
  };
}

function resolveEffectivePresence(
  friend: FriendSummary,
  presenceUpdates: PresenceUpdateMap,
): { isOnline: boolean; presenceStatus: VisiblePresenceStatus } {
  const live = presenceUpdates[friend.id];
  if (live) {
    const visibleOnline = live.isOnline && live.presenceStatus !== 'offline';
    return {
      isOnline: visibleOnline,
      presenceStatus: visibleOnline ? live.presenceStatus : 'offline',
    };
  }
  const fallbackOnline =
    Boolean(friend.isOnline) && friend.presenceStatus !== 'offline';
  return {
    isOnline: fallbackOnline,
    presenceStatus: fallbackOnline ? friend.presenceStatus || 'online' : 'offline',
  };
}

/**
 * Reuses the existing Stage 3 friends, real-time presence, and live streams
 * directory to build the Mini Black "Assistir" tab view — zero duplicate systems.
 * Automatically excludes the user's own active broadcast room to prevent self-loop.
 */
export function buildMiniBlackWatchDirectory(params: {
  friends: FriendSummary[];
  presenceUpdates: PresenceUpdateMap;
  streams: PublicStream[];
  ownPublishRoomName?: string | null;
  ownUserId?: string | null;
}): MiniBlackWatchDirectory {
  const {
    friends,
    presenceUpdates,
    streams,
    ownPublishRoomName = null,
    ownUserId = null,
  } = params;

  const watchableStreams = streams
    .filter((s) => {
      if (!s || !s.roomName) return false;
      if (ownPublishRoomName && s.roomName === ownPublishRoomName) return false;
      if (ownUserId && s.hostUserId && s.hostUserId === ownUserId) return false;
      return true;
    })
    .map(toAvailableStream);

  const streamByHostUserId = new Map<string, MiniBlackAvailableStream>();
  for (const stream of watchableStreams) {
    if (stream.hostUserId && !streamByHostUserId.has(stream.hostUserId)) {
      streamByHostUserId.set(stream.hostUserId, stream);
    }
  }

  const matchedRoomNames = new Set<string>();
  const friendEntries: MiniBlackFriendEntry[] = friends.map((friend) => {
    const activeStream = streamByHostUserId.get(friend.id) ?? null;
    if (activeStream) {
      matchedRoomNames.add(activeStream.roomName);
    }
    const presence = resolveEffectivePresence(friend, presenceUpdates);
    const status: MiniBlackFriendWatchStatus = activeStream
      ? 'streaming'
      : presence.isOnline
        ? 'online'
        : 'offline';

    return {
      id: friend.id,
      name: friend.name,
      username: friend.username,
      avatarUrl: friend.avatarUrl ?? null,
      status,
      presenceStatus: activeStream ? 'online' : presence.presenceStatus,
      stream: activeStream,
    };
  });

  const statusOrder: Record<MiniBlackFriendWatchStatus, number> = {
    streaming: 0,
    online: 1,
    offline: 2,
  };
  friendEntries.sort((a, b) => {
    const orderDiff = statusOrder[a.status] - statusOrder[b.status];
    if (orderDiff !== 0) return orderDiff;
    return a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' });
  });

  const streamingFriends = friendEntries.filter((f) => f.status === 'streaming');
  const onlineFriends = friendEntries.filter((f) => f.status === 'online');
  const offlineFriends = friendEntries.filter((f) => f.status === 'offline');
  const extraLiveStreams = watchableStreams.filter(
    (s) => !matchedRoomNames.has(s.roomName),
  );

  return {
    friends: friendEntries,
    streamingFriends,
    onlineFriends,
    offlineFriends,
    extraLiveStreams,
    allLiveStreams: watchableStreams,
  };
}
