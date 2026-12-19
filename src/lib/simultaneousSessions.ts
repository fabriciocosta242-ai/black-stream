import type { JoinStreamResponse, StreamMode } from '../shared/types';

export type SimultaneousVisibleSurface =
  | 'shell'
  | 'broadcast'
  | 'watch'
  | 'simultaneous';

export type SimultaneousLayoutMode = 'split' | 'focus-broadcast' | 'focus-watch';

export interface PublishSessionState {
  mounted: boolean;
  isLive: boolean;
  roomName: string | null;
  title: string | null;
  streamMode: StreamMode;
  accountUserId: string | null;
}

export interface WatchSessionState {
  sessionId: string;
  roomName: string;
  title: string | null;
  hostName: string | null;
  streamMode: StreamMode;
  prejoined?: JoinStreamResponse;
  startedAt: number;
  accountUserId: string | null;
}

export interface SimultaneousSessionsState {
  publish: PublishSessionState;
  watch: WatchSessionState | null;
  visibleSurface: SimultaneousVisibleSurface;
  layoutMode: SimultaneousLayoutMode;
}

export interface OpenWatchSessionParams {
  roomName: string;
  streamMode?: StreamMode;
  prejoined?: JoinStreamResponse;
  title?: string | null;
  hostName?: string | null;
  accountUserId: string | null;
  sessionId: string;
  now?: number;
  forceReplace?: boolean;
  preserveVisibleSurface?: boolean;
}

export interface OpenWatchSessionResult {
  state: SimultaneousSessionsState;
  blockedReason?: 'self-broadcast';
  reusedExisting?: boolean;
}

export interface AccountTransitionResult {
  state: SimultaneousSessionsState;
  terminatedPublish: boolean;
  terminatedWatch: boolean;
}

export function createInitialSimultaneousState(
  defaultStreamMode: StreamMode = 'friends',
): SimultaneousSessionsState {
  return {
    publish: {
      mounted: false,
      isLive: false,
      roomName: null,
      title: null,
      streamMode: defaultStreamMode,
      accountUserId: null,
    },
    watch: null,
    visibleSurface: 'shell',
    layoutMode: 'split',
  };
}

/**
 * Opens or focuses the broadcast workspace WITHOUT touching or interrupting
 * any active watch session.
 */
export function openPublishWorkspace(
  state: SimultaneousSessionsState,
  accountUserId: string | null,
  streamMode?: StreamMode,
): SimultaneousSessionsState {
  const nextPublish: PublishSessionState = {
    ...state.publish,
    mounted: true,
    streamMode: streamMode ?? state.publish.streamMode,
    accountUserId: state.publish.isLive
      ? state.publish.accountUserId
      : accountUserId,
  };

  if (state.watch) {
    return {
      ...state,
      publish: nextPublish,
      visibleSurface: 'simultaneous',
      layoutMode: state.publish.isLive ? state.layoutMode : 'split',
    };
  }

  return {
    ...state,
    publish: nextPublish,
    visibleSurface: 'broadcast',
  };
}

/**
 * Updates live metadata for the active publish session without affecting
 * any active watch session.
 */
export function updatePublishSessionMeta(
  state: SimultaneousSessionsState,
  meta: {
    isLive: boolean;
    roomName: string | null;
    title: string | null;
    streamMode: StreamMode;
    accountUserId?: string | null;
  },
): SimultaneousSessionsState {
  const nextPublish: PublishSessionState = {
    ...state.publish,
    mounted: state.publish.mounted || meta.isLive,
    isLive: meta.isLive,
    roomName: meta.roomName,
    title: meta.title,
    streamMode: meta.streamMode,
    accountUserId:
      meta.accountUserId !== undefined
        ? meta.accountUserId
        : state.publish.accountUserId,
  };

  let nextSurface = state.visibleSurface;
  let nextLayout = state.layoutMode;
  if (meta.isLive && state.watch && state.visibleSurface === 'broadcast') {
    nextSurface = 'simultaneous';
    nextLayout = 'split';
  }

  return {
    ...state,
    publish: nextPublish,
    visibleSurface: nextSurface,
    layoutMode: nextLayout,
  };
}

/**
 * Ends/unmounts ONLY the publish session (Scenario D).
 * Any active watch session remains completely intact and stays visible.
 */
export function closePublishSession(
  state: SimultaneousSessionsState,
): SimultaneousSessionsState {
  const nextPublish: PublishSessionState = {
    mounted: false,
    isLive: false,
    roomName: null,
    title: null,
    streamMode: state.publish.streamMode,
    accountUserId: null,
  };

  if (state.watch) {
    return {
      ...state,
      publish: nextPublish,
      visibleSurface:
        state.visibleSurface === 'shell' ? 'shell' : 'watch',
      layoutMode: 'split',
    };
  }

  return {
    ...state,
    publish: nextPublish,
    visibleSurface: 'shell',
    layoutMode: 'split',
  };
}

/**
 * Handles returning from BroadcastView to the main menu / shell:
 * - While a broadcast is live, switches visibleSurface to 'shell' WITHOUT
 *   unmounting BroadcastView or interrupting the active stream.
 * - When idle (setup or ended), unmounts the publish workspace cleanly.
 */
export function leavePublishWorkspace(
  state: SimultaneousSessionsState,
  isBroadcastLive = state.publish.isLive,
): SimultaneousSessionsState {
  if (isBroadcastLive || state.publish.isLive) {
    return showShellSurface(state);
  }
  return closePublishSession(state);
}

/**
 * Starts or focuses a watch session WITHOUT touching or interrupting
 * any active publish session (Scenarios A & B).
 */
export function openWatchSession(
  state: SimultaneousSessionsState,
  params: OpenWatchSessionParams,
): OpenWatchSessionResult {
  const normalizedRoom = params.roomName.trim();

  // Prevent accidentally watching own active broadcast room (audio echo / self-loop)
  if (
    state.publish.isLive &&
    state.publish.roomName &&
    state.publish.roomName === normalizedRoom
  ) {
    return {
      state,
      blockedReason: 'self-broadcast',
    };
  }

  // If already watching the exact same room and not forcing replacement,
  // focus the existing watch session without creating a duplicate connection.
  if (
    state.watch &&
    state.watch.roomName === normalizedRoom &&
    !params.forceReplace
  ) {
    return {
      state: {
        ...state,
        visibleSurface: params.preserveVisibleSurface
          ? state.visibleSurface
          : state.publish.isLive
            ? 'simultaneous'
            : 'watch',
        layoutMode: params.preserveVisibleSurface
          ? state.layoutMode
          : state.publish.isLive
            ? state.layoutMode
            : 'split',
      },
      reusedExisting: true,
    };
  }

  const resolvedMode: StreamMode =
    params.streamMode ??
    params.prejoined?.stream.streamMode ??
    (normalizedRoom.startsWith('bsg-') ? 'guest-private' : 'friends');

  const nextWatch: WatchSessionState = {
    sessionId: params.sessionId,
    roomName: normalizedRoom,
    title: params.title ?? params.prejoined?.stream.title ?? null,
    hostName: params.hostName ?? params.prejoined?.stream.hostName ?? null,
    streamMode: resolvedMode,
    prejoined: params.prejoined,
    startedAt: params.now ?? Date.now(),
    accountUserId: params.accountUserId,
  };

  return {
    state: {
      ...state,
      watch: nextWatch,
      visibleSurface: params.preserveVisibleSurface
        ? state.visibleSurface
        : state.publish.isLive
          ? 'simultaneous'
          : 'watch',
      layoutMode: params.preserveVisibleSurface ? state.layoutMode : 'split',
    },
  };
}

/**
 * Updates watched stream display metadata without affecting publish session.
 */
export function updateWatchSessionMeta(
  state: SimultaneousSessionsState,
  meta: {
    roomName: string;
    title: string | null;
    hostName: string | null;
    streamMode: StreamMode;
  },
): SimultaneousSessionsState {
  if (!state.watch || state.watch.roomName !== meta.roomName) {
    return state;
  }
  return {
    ...state,
    watch: {
      ...state.watch,
      title: meta.title ?? state.watch.title,
      hostName: meta.hostName ?? state.watch.hostName,
      streamMode: meta.streamMode,
    },
  };
}

/**
 * Closes ONLY the watch session (Scenario C).
 * Any active publish session remains completely untouched and stays live.
 */
export function closeWatchSession(
  state: SimultaneousSessionsState,
): SimultaneousSessionsState {
  if (!state.watch) {
    return state;
  }

  const hasActivePublish = state.publish.mounted || state.publish.isLive;
  return {
    ...state,
    watch: null,
    visibleSurface:
      state.visibleSurface === 'shell'
        ? 'shell'
        : hasActivePublish
          ? 'broadcast'
          : 'shell',
    layoutMode: 'split',
  };
}

/**
 * Navigates to shell tabs (Home, Streams, Friends/Account, etc.)
 * WITHOUT unmounting or stopping active publish or watch sessions.
 */
export function showShellSurface(
  state: SimultaneousSessionsState,
): SimultaneousSessionsState {
  if (state.visibleSurface === 'shell') {
    return state;
  }
  return {
    ...state,
    visibleSurface: 'shell',
  };
}

/**
 * Changes the presentation layout when both publish and watch sessions are active.
 */
export function setSimultaneousLayoutMode(
  state: SimultaneousSessionsState,
  layoutMode: SimultaneousLayoutMode,
): SimultaneousSessionsState {
  const hasBoth = (state.publish.mounted || state.publish.isLive) && Boolean(state.watch);
  if (!hasBoth) {
    return {
      ...state,
      layoutMode,
      visibleSurface: state.watch
        ? 'watch'
        : state.publish.mounted || state.publish.isLive
          ? 'broadcast'
          : 'shell',
    };
  }
  return {
    ...state,
    visibleSurface: 'simultaneous',
    layoutMode,
  };
}

/**
 * Cleanly terminates sessions on logout or account switch so no private room,
 * media track, or authenticated watch session leaks across accounts (Test #10).
 */
export function transitionAccountSessions(
  state: SimultaneousSessionsState,
  previousUserId: string | null,
  nextUserId: string | null,
): AccountTransitionResult {
  const isLogout = Boolean(previousUserId) && !nextUserId;
  const isAccountSwitch =
    Boolean(previousUserId) &&
    Boolean(nextUserId) &&
    previousUserId !== nextUserId;

  if (!isLogout && !isAccountSwitch) {
    return {
      state,
      terminatedPublish: false,
      terminatedWatch: false,
    };
  }

  const shouldTerminatePublish =
    state.publish.mounted ||
    state.publish.isLive ||
    state.publish.accountUserId === previousUserId;

  const shouldTerminateWatch = Boolean(
    state.watch &&
      (state.watch.accountUserId === previousUserId ||
        state.watch.streamMode === 'friends' ||
        isLogout ||
        isAccountSwitch),
  );

  let nextState = state;
  if (shouldTerminatePublish) {
    nextState = closePublishSession(nextState);
  }
  if (shouldTerminateWatch) {
    nextState = closeWatchSession(nextState);
  }

  return {
    state: {
      ...nextState,
      visibleSurface:
        !nextState.publish.mounted && !nextState.watch
          ? 'shell'
          : nextState.visibleSurface,
    },
    terminatedPublish: shouldTerminatePublish,
    terminatedWatch: shouldTerminateWatch,
  };
}

/**
 * Live stream directory / SSE should remain active whenever the shell is visible
 * OR while a publish/watch session is active so a broadcaster can discover and
 * join friends' streams in real time without stopping their own broadcast.
 */
export function shouldKeepLiveStreamsSubscriptionActive(
  state: SimultaneousSessionsState,
  miniBlackOpen = false,
): boolean {
  return (
    miniBlackOpen ||
    state.visibleSurface === 'shell' ||
    state.publish.isLive ||
    state.publish.mounted ||
    Boolean(state.watch)
  );
}

export type WindowLifecycleEventKind =
  | 'blur'
  | 'focus'
  | 'visibility-hidden'
  | 'visibility-visible'
  | 'minimize'
  | 'restore'
  | 'alt-tab';

export interface WindowSessionPreservationDecision {
  preservePublish: boolean;
  preserveWatch: boolean;
  preserveVisibleSurface: boolean;
  shouldNavigateHome: boolean;
  event: WindowLifecycleEventKind;
}

/**
 * Window focus, blur, Alt+Tab, minimize, restore, or visibility changes must NEVER
 * terminate an active broadcast/watch session or force navigation back to the Home screen.
 */
export function shouldPreserveSessionOnWindowEvent(
  state: SimultaneousSessionsState,
  event: WindowLifecycleEventKind,
): WindowSessionPreservationDecision {
  const hasActivePublish = state.publish.isLive || state.publish.mounted;
  const hasActiveWatch = Boolean(state.watch);
  return {
    preservePublish: hasActivePublish,
    preserveWatch: hasActiveWatch,
    preserveVisibleSurface: hasActivePublish || hasActiveWatch || state.visibleSurface !== 'shell',
    shouldNavigateHome: false,
    event,
  };
}

export type AuthSignedOutResolution =
  | 'preserve-active-session'
  | 'account-switch'
  | 'teardown-and-home';

/**
 * Guards against spurious SIGNED_OUT events triggered by multi-window token refresh races
 * (e.g., main window + Mini Tela/Overlay or focus/visibility resync) so clicking outside
 * BLACK STREAM or pressing Alt+Tab never kicks an active Watch/Broadcast session to Home.
 */
export function resolveAuthSignedOutAction(params: {
  state: SimultaneousSessionsState;
  previousUserId: string | null;
  explicitLogout: boolean;
  verifiedSessionUserId: string | null;
  hasStoredSessionHint?: boolean;
}): {
  action: AuthSignedOutResolution;
  reason: string;
} {
  if (params.explicitLogout) {
    return {
      action: 'teardown-and-home',
      reason: 'explicit-user-logout',
    };
  }

  const hasActiveSession =
    params.state.publish.isLive ||
    params.state.publish.mounted ||
    Boolean(params.state.watch);

  if (
    params.previousUserId &&
    params.verifiedSessionUserId &&
    params.verifiedSessionUserId === params.previousUserId
  ) {
    return {
      action: 'preserve-active-session',
      reason: 'spurious-signed-out-valid-session-confirmed',
    };
  }

  if (
    params.previousUserId &&
    params.verifiedSessionUserId &&
    params.verifiedSessionUserId !== params.previousUserId
  ) {
    return {
      action: 'account-switch',
      reason: 'verified-different-account',
    };
  }

  if (hasActiveSession && params.hasStoredSessionHint && params.previousUserId) {
    return {
      action: 'preserve-active-session',
      reason: 'active-session-with-stored-auth-hint',
    };
  }

  return {
    action: 'teardown-and-home',
    reason: 'confirmed-no-valid-session',
  };
}



/** External start commands are one-shot; a late acknowledgement must not erase
 * a more recent deliberate start request. Keep ownership at the persistent parent. */
export function consumeBroadcastStartRequest<T extends { nonce: number }>(
  pending: T | null,
  consumedNonce: number,
): T | null {
  return pending?.nonce === consumedNonce ? null : pending;
}
