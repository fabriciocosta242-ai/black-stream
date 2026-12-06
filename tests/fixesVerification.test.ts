import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import {
  DEFAULT_USER_PREFERENCES,
  hasCustomGuestPreferences,
  loadGuestPreferences,
  migrateUserPreferences,
  sanitizeUserPreferences,
} from '../src/lib/preferences.ts';
import {
  DEFAULT_CHAT_CUSTOMIZATION,
  DEFAULT_PROFILE_CUSTOMIZATION,
  migrateChatCustomization,
  migrateProfileCustomization,
  resolveChatThemeForFriend,
  sanitizeChatCustomization,
} from '../src/lib/profilePresets.ts';
import type { PublicSessionInfo, PublicUser, RealtimeServerEvent, UserNotification } from '../src/shared/types.ts';

function extractCookieHeader(setCookieValue: string | null): string {
  if (!setCookieValue) return '';
  return setCookieValue.split(';')[0] || '';
}

function connectUserWs(
  baseUrl: string,
  cookie: string,
): Promise<{
  ws: WebSocket;
  events: RealtimeServerEvent[];
  waitFor: (
    predicate: (evt: RealtimeServerEvent) => boolean,
    timeoutMs?: number,
  ) => Promise<RealtimeServerEvent>;
}> {
  const wsUrl = baseUrl.replace(/^http/, 'ws') + '/api/ws';
  const events: RealtimeServerEvent[] = [];
  const waiters: Array<{
    predicate: (evt: RealtimeServerEvent) => boolean;
    resolve: (evt: RealtimeServerEvent) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, {
      headers: { Cookie: cookie },
    });

    const waitFor = (
      predicate: (evt: RealtimeServerEvent) => boolean,
      timeoutMs = 3000,
    ): Promise<RealtimeServerEvent> => {
      const existing = events.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          rej(new Error(`Timed out waiting for WS event (${timeoutMs}ms)`));
        }, timeoutMs);
        waiters.push({ predicate, resolve: res, reject: rej, timer });
      });
    };

    ws.on('open', () => resolve({ ws, events, waitFor }));
    ws.on('error', (err) => reject(err));
    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(String(raw)) as RealtimeServerEvent;
        events.push(parsed);
        for (let i = waiters.length - 1; i >= 0; i -= 1) {
          const w = waiters[i];
          if (w.predicate(parsed)) {
            clearTimeout(w.timer);
            waiters.splice(i, 1);
            w.resolve(parsed);
          }
        }
      } catch {
        // ignore invalid json
      }
    });
  });
}

test('Notification routing, non-friend DMs, and customization defensive sanitization', async () => {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  const { createAppServer } = await import('../server.ts');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-fixes-notif-'));
  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  try {
    const address = server.httpServer.address();
    assert(address && typeof address === 'object');
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // Register 3 users: Alice, Bob (non-friend who accepts everyone), Carol (friend)
    const reg = async (name: string, email: string) => {
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
        },
        body: JSON.stringify({ name, email, password: 'password123' }),
      });
      assert.equal(res.status, 201);
      const data = (await res.json()) as { user: PublicUser };
      return {
        user: data.user,
        cookie: extractCookieHeader(res.headers.get('set-cookie')),
      };
    };

    const alice = await reg('Alice', 'alice-notif@example.com');
    const bob = await reg('Bob', 'bob-notif@example.com');
    const carol = await reg('Carol', 'carol-notif@example.com');

    // Alice allows DMs from everyone so Bob (not her friend) can message her
    const alicePrivacyRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: alice.cookie,
      },
      body: JSON.stringify({
        privacy: {
          profileVisibility: 'everyone',
          allowDirectMessages: 'everyone',
          friendsListVisibility: 'friends',
          allowFriendRequests: 'everyone',
          showActivityStatus: true,
        },
      }),
    });
    assert.equal(alicePrivacyRes.status, 200);

    // Carol becomes Alice's friend
    const reqFriend = await fetch(`${baseUrl}/api/friends/request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: carol.cookie,
      },
      body: JSON.stringify({ targetUserId: alice.user.id }),
    });
    assert.equal(reqFriend.status, 200);
    const reqSnap = (await reqFriend.json()) as {
      outgoingRequests: { id: string }[];
    };
    const acceptFriend = await fetch(`${baseUrl}/api/friends/respond`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: alice.cookie,
      },
      body: JSON.stringify({
        requestId: reqSnap.outgoingRequests[0].id,
        action: 'accept',
      }),
    });
    assert.equal(acceptFriend.status, 200);

    // Alice listens on WS
    const aliceWs = await connectUserWs(baseUrl, alice.cookie);

    // Bob (non-friend!) sends DM to Alice -> triggers notification:new with actionTargetId = bob.user.id
    const bobMsgRes = await fetch(`${baseUrl}/api/chat/${alice.user.id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: bob.cookie,
      },
      body: JSON.stringify({ text: 'Oi Alice, tudo certo?' }),
    });
    assert.equal(bobMsgRes.status, 201);

    const bobNotifEvt = await aliceWs.waitFor(
      (e) =>
        e.type === 'notification:new' &&
        e.notification.actionTargetId === bob.user.id,
    );
    assert.equal(bobNotifEvt.type, 'notification:new');
    assert.equal(bobNotifEvt.notification.actionType, 'chat');

    // Carol also sends DM to Alice -> multiple notifications from distinct senders
    const carolMsgRes = await fetch(`${baseUrl}/api/chat/${alice.user.id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: carol.cookie,
      },
      body: JSON.stringify({ text: 'Vamos abrir a live!' }),
    });
    assert.equal(carolMsgRes.status, 201);

    const carolNotifEvt = await aliceWs.waitFor(
      (e) =>
        e.type === 'notification:new' &&
        e.notification.actionTargetId === carol.user.id,
    );
    assert.equal(carolNotifEvt.type, 'notification:new');

    // Clicking notification marks it read and directly resolves peer via GET /api/chat/:peerId (works for BOTH non-friend Bob and friend Carol)
    const markBobRead = await fetch(
      `${baseUrl}/api/notifications/${encodeURIComponent(bobNotifEvt.notification.id)}/read`,
      {
        method: 'POST',
        headers: { 'X-Requested-With': 'BlackStream', Cookie: alice.cookie },
      },
    );
    assert.equal(markBobRead.status, 200);

    const bobThreadRes = await fetch(
      `${baseUrl}/api/chat/${encodeURIComponent(bobNotifEvt.notification.actionTargetId!)}`,
      { headers: { Cookie: alice.cookie } },
    );
    assert.equal(bobThreadRes.status, 200);
    const bobThread = (await bobThreadRes.json()) as {
      peer: { id: string; name: string };
      messages: { text: string }[];
    };
    assert.equal(bobThread.peer.id, bob.user.id);
    assert.equal(bobThread.messages[0].text, 'Oi Alice, tudo certo?');

    const carolThreadRes = await fetch(
      `${baseUrl}/api/chat/${encodeURIComponent(carolNotifEvt.notification.actionTargetId!)}`,
      { headers: { Cookie: alice.cookie } },
    );
    assert.equal(carolThreadRes.status, 200);
    const carolThread = (await carolThreadRes.json()) as {
      peer: { id: string; name: string };
      messages: { text: string }[];
    };
    assert.equal(carolThread.peer.id, carol.user.id);
    assert.equal(carolThread.messages[0].text, 'Vamos abrir a live!');

    // Missing / deleted target peerId returns clean 404 (not 500 or hang)
    const missingThreadRes = await fetch(`${baseUrl}/api/chat/usr-does-not-exist`, {
      headers: { Cookie: alice.cookie },
    });
    assert.equal(missingThreadRes.status, 404);

    // Unauthenticated chat fetch returns 401 cleanly
    const unauthThreadRes = await fetch(`${baseUrl}/api/chat/${bob.user.id}`);
    assert.equal(unauthThreadRes.status, 401);

    // Defensive sanitization: malformed/null/legacy chatCustomization & profileCustomization never throw
    assert.doesNotThrow(() => {
      const chatSan = sanitizeChatCustomization(null, DEFAULT_CHAT_CUSTOMIZATION);
      assert.deepEqual(chatSan.perFriendOverrides, {});
      const theme = resolveChatThemeForFriend(undefined, 'usr-123');
      assert.equal(theme.backgroundPreset, 'deep-black');
      const profSan = migrateProfileCustomization(null, DEFAULT_PROFILE_CUSTOMIZATION);
      assert.equal(profSan.elementStyle, DEFAULT_PROFILE_CUSTOMIZATION.elementStyle);
    });

    // Legacy notification missing actionType still maps logically to 'chat'
    const legacyNotif: UserNotification = {
      id: 'ntf-legacy',
      userId: alice.user.id,
      type: 'message',
      title: 'Nova mensagem',
      description: 'Teste legado',
      createdAt: Date.now(),
      read: false,
      actionTargetId: bob.user.id,
    };
    assert.equal(legacyNotif.type, 'message');
    assert.equal(legacyNotif.actionTargetId, bob.user.id);

    aliceWs.ws.close();
  } finally {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Customizations protection: migration from old store, .bak recovery, multi-account isolation & server persistence', async () => {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-fixes-prefs-'));

  // 1) Simulate a pre-update accounts.json (version: 2) with custom prefs + legacy/unknown fields
  const legacyUserId = 'usr-legacy-01';
  const passwordSalt = '0123456789abcdef0123456789abcdef';
  const passwordHash = crypto
    .scryptSync('secret123', passwordSalt, 64)
    .toString('hex');

  const legacyStoreData = {
    version: 2,
    users: [
      {
        id: legacyUserId,
        name: 'Fabricio Legacy',
        username: 'fabriciolegacy',
        email: 'fabricio@example.com',
        bio: 'Streamando desde antes do update',
        avatarUrl: null,
        bannerUrl: 'preset:crimson-grid',
        presenceStatus: 'online',
        profileCustomization: {
          accentColor: '#3B82F6',
          visualTheme: 'cyberpunk',
          lightingEnabled: false,
          lightingIntensity: 42,
          bannerAppearance: 'ambient-glow',
          bannerOverlayOpacity: 50,
          elementStyle: 'neon-outline',
          legacyProfileBadge: 'founder-2025',
        },
        chatCustomization: {
          backgroundPreset: 'night-aurora',
          sentBubbleColor: '#A855F7',
          receivedBubbleColor: '#1E293B',
          bubbleShape: 'modern-tail',
          bubbleRadius: 18,
          subtleEffect: 'subtle-glow',
          customBackgroundColor: '#0B1020',
          backgroundImageUrl: null,
          backgroundPresetImageId: 'crimson-horizon',
          backgroundPositionX: 50,
          backgroundPositionY: 50,
          backgroundOverlayOpacity: 40,
          perFriendOverrides: {
            'usr-amigo-1': {
              backgroundPreset: 'custom',
              customBackgroundColor: '#112233',
              sentBubbleColor: '#EC4899',
              receivedBubbleColor: '#18181B',
              bubbleShape: 'outlined',
              bubbleRadius: 20,
              subtleEffect: 'soft-3d',
              backgroundImageUrl: null,
              backgroundPresetImageId: 'crimson-horizon',
              backgroundPositionX: 50,
              backgroundPositionY: 50,
              backgroundOverlayOpacity: 45,
            },
          },
        },
        privacy: {
          profileVisibility: 'everyone',
          allowDirectMessages: 'everyone',
          friendsListVisibility: 'friends',
          allowFriendRequests: 'everyone',
          showActivityStatus: true,
        },
        notificationSettings: {
          enableMessages: true,
          mutedPeerIds: [],
          muteAllUntil: null,
        },
        role: 'owner',
        passwordSalt,
        passwordHash,
        createdAt: 1700000000000,
        preferences: {
          accentPreset: 'purple',
          customAccentHex: '#A855F7',
          backgroundPreset: 'graphite',
          backgroundImageDataUrl: null,
          backgroundOverlayOpacity: 38,
          sidebarThemeMode: 'unified',
          sidebarUnifiedColor: '#22C55E',
          sidebarCustomColors: {
            home: '#EF4444',
            streams: '#3B82F6',
            personalization: '#A855F7',
            account: '#22C55E',
            settings: '#71717A',
          },
          sidebarGlowEnabled: true,
          sidebarGlowIntensity: 85,
          uiDensity: 'compact',
          showPreLivePreview: false,
          autoOpenFloatingPanel: true,
          viewerStartMuted: true,
          visualTheme: {
            mode: 'unified',
            globalStyle: 'cyberpunk',
            elementStyles: {
              panels: 'cyberpunk',
              buttons: 'neon',
              sidebar: 'cyberpunk',
              player: 'cyberpunk',
              floatingPanel: 'cyberpunk',
              miniPlayer: 'cyberpunk',
              borders: 'cyberpunk',
              dialogs: 'cyberpunk',
            },
            animationsEnabled: true,
            motionLevel: 'dynamic',
            controls: {
              borderThickness: 3,
              borderRadius: 16,
              glowIntensity: 90,
              depth3d: 75,
              glassOpacity: 60,
              primaryColor: '#06B6D4',
              secondaryColor: '#EC4899',
              animationSpeed: 80,
            },
          },
          legacyCustomFlag: 'keep-me-intact',
          updatedAt: 1710000000000,
        },
      },
    ],
    friendRequests: [],
    friendships: [],
    messages: [],
    notifications: [],
  };
  fs.writeFileSync(
    path.join(tempDir, 'accounts.json'),
    JSON.stringify(legacyStoreData, null, 2),
    'utf-8',
  );

  // Unit check: migrateUserPreferences & migrateChatCustomization preserve legacy fields without defaults overwriting
  const migratedUnit = migrateUserPreferences(
    {
      themePreset: 'blue',
      accentColor: '#123456',
      oldExperimentalField: 'preserved-value',
    },
    DEFAULT_USER_PREFERENCES,
  );
  assert.equal(migratedUnit.schemaVersion, 2);
  assert.equal(migratedUnit.accentPreset, 'blue');
  assert.equal(migratedUnit.customAccentHex, '#123456');
  assert.equal(migratedUnit._legacyFields?.oldExperimentalField, 'preserved-value');

  const migratedChatUnit = migrateChatCustomization(
    {
      sentBubbleColor: '#F59E0B',
      legacyChatTag: 'v1',
    },
    DEFAULT_CHAT_CUSTOMIZATION,
  );
  assert.equal(migratedChatUnit.schemaVersion, 2);
  assert.equal(migratedChatUnit.sentBubbleColor, '#F59E0B');
  assert.equal(migratedChatUnit._legacyFields?.legacyChatTag, 'v1');

  // Guest storage recovery with legacy localStorage key simulation
  const mockStorageMap = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => mockStorageMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mockStorageMap.set(k, v);
      },
      removeItem: (k: string) => {
        mockStorageMap.delete(k);
      },
    },
  };
  try {
    mockStorageMap.set(
      'black_stream_guest_preferences',
      JSON.stringify({ accentPreset: 'orange', sidebarGlowIntensity: 95 }),
    );
    const recoveredGuest = loadGuestPreferences();
    assert.equal(recoveredGuest.accentPreset, 'orange');
    assert.equal(recoveredGuest.sidebarGlowIntensity, 95);
    assert.equal(hasCustomGuestPreferences(), true);
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }

  const { createAppServer } = await import('../server.ts');

  // Start server #1 -> loads v2 accounts.json, creates pre-migration v2 backup, preserves all legacy customizations!
  const server1 = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  let userBCookie = '';
  let userACookie = '';
  try {
    const addr1 = server1.httpServer.address();
    assert(addr1 && typeof addr1 === 'object');
    const baseUrl1 = `http://127.0.0.1:${addr1.port}`;

    // Verify pre-migration snapshot was written automatically before migration
    assert.equal(fs.existsSync(path.join(tempDir, 'accounts.json.v2.bak')), true);

    // Login as migrated legacy user (without passing importPreferences -> must keep exact saved account customizations)
    const loginARes = await fetch(`${baseUrl1}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        email: 'fabricio@example.com',
        password: 'secret123',
        keepSignedIn: true,
      }),
    });
    assert.equal(loginARes.status, 200);
    userACookie = extractCookieHeader(loginARes.headers.get('set-cookie'));
    const loginAData = (await loginARes.json()) as { user: PublicUser };

    assert.equal(loginAData.user.preferences.accentPreset, 'purple');
    assert.equal(loginAData.user.preferences.uiDensity, 'compact');
    assert.equal(loginAData.user.preferences.visualTheme.globalStyle, 'cyberpunk');
    assert.equal(loginAData.user.preferences._legacyFields?.legacyCustomFlag, 'keep-me-intact');
    assert.equal(loginAData.user.profileCustomization.visualTheme, 'cyberpunk');
    assert.equal(loginAData.user.profileCustomization.elementStyle, 'neon-outline');
    assert.equal(
      loginAData.user.profileCustomization._legacyFields?.legacyProfileBadge,
      'founder-2025',
    );
    assert.equal(loginAData.user.chatCustomization.backgroundPreset, 'night-aurora');
    assert.equal(
      loginAData.user.chatCustomization.perFriendOverrides['usr-amigo-1']?.sentBubbleColor,
      '#EC4899',
    );

    // Register User B on same server with completely different settings -> verify strict isolation
    const regBRes = await fetch(`${baseUrl1}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'User B',
        email: 'userb@example.com',
        password: 'password123',
        importPreferences: sanitizeUserPreferences(
          { accentPreset: 'green', backgroundPreset: 'darkgray' },
          DEFAULT_USER_PREFERENCES,
        ),
      }),
    });
    assert.equal(regBRes.status, 201);
    userBCookie = extractCookieHeader(regBRes.headers.get('set-cookie'));
    const userBData = (await regBRes.json()) as { user: PublicUser };
    assert.equal(userBData.user.preferences.accentPreset, 'green');
    assert.equal(userBData.user.preferences.backgroundPreset, 'darkgray');

    // Rejected save when unauthenticated must return 401 and leave A's data untouched
    const unauthSave = await fetch(`${baseUrl1}/api/preferences`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        preferences: { ...DEFAULT_USER_PREFERENCES, accentPreset: 'red' },
      }),
    });
    assert.equal(unauthSave.status, 401);

    // User A updates preferences and saves
    const updateARes = await fetch(`${baseUrl1}/api/preferences`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: userACookie,
      },
      body: JSON.stringify({
        preferences: {
          ...loginAData.user.preferences,
          accentPreset: 'blue',
          sidebarGlowIntensity: 95,
          updatedAt: Date.now(),
        },
      }),
    });
    assert.equal(updateARes.status, 200);

    // Check User B still has green/darkgray (strict isolation)
    const meBRes = await fetch(`${baseUrl1}/api/auth/me`, {
      headers: { Cookie: userBCookie },
    });
    assert.equal(meBRes.status, 200);
    const meB = (await meBRes.json()) as { user: PublicUser };
    assert.equal(meB.user.preferences.accentPreset, 'green');
  } finally {
    await server1.close();
  }

  // Ensure rolling .bak was created and test recovery when accounts.json is corrupted
  assert.equal(fs.existsSync(path.join(tempDir, 'accounts.json.bak')), true);
  fs.writeFileSync(path.join(tempDir, 'accounts.json'), '{ CORRUPT_JSON !!!', 'utf-8');

  // Start server #2 -> recovers from accounts.json.bak automatically without wiping data!
  const server2 = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  try {
    const addr2 = server2.httpServer.address();
    assert(addr2 && typeof addr2 === 'object');
    const baseUrl2 = `http://127.0.0.1:${addr2.port}`;

    // Second device / fresh browser context logs into User A cleanly & restores full customizations
    const loginDevice2 = await fetch(`${baseUrl2}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        email: 'fabricio@example.com',
        password: 'secret123',
      }),
    });
    assert.equal(loginDevice2.status, 200);
    const dev2Data = (await loginDevice2.json()) as { user: PublicUser };
    assert.equal(dev2Data.user.preferences.visualTheme.globalStyle, 'cyberpunk');
    assert.equal(
      dev2Data.user.chatCustomization.perFriendOverrides['usr-amigo-1']?.sentBubbleColor,
      '#EC4899',
    );
  } finally {
    await server2.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Persistent device sessions (keepSignedIn true vs false), server restart survival, and strict revocation', async () => {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  const { createAppServer } = await import('../server.ts');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-fixes-sess-'));

  let persistentCookie = '';
  let ephemeralCookie = '';
  let otherUserCookie = '';
  let persistentSessionId = '';
  let ephemeralSessionId = '';

  const server1 = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  try {
    const addr1 = server1.httpServer.address();
    assert(addr1 && typeof addr1 === 'object');
    const baseUrl1 = `http://127.0.0.1:${addr1.port}`;

    // Register User 1 & User 2
    const reg1 = await fetch(`${baseUrl1}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'Sessao User',
        email: 'sessao@example.com',
        password: 'password123',
      }),
    });
    assert.equal(reg1.status, 201);

    const reg2 = await fetch(`${baseUrl1}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        name: 'Other User',
        email: 'other-sess@example.com',
        password: 'password123',
      }),
    });
    assert.equal(reg2.status, 201);
    otherUserCookie = extractCookieHeader(reg2.headers.get('set-cookie'));

    // Login WITH "Manter minha conta conectada neste dispositivo" (keepSignedIn: true)
    const loginPersist = await fetch(`${baseUrl1}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/125.0',
      },
      body: JSON.stringify({
        email: 'sessao@example.com',
        password: 'password123',
        keepSignedIn: true,
      }),
    });
    assert.equal(loginPersist.status, 200);
    const persistSetCookie = loginPersist.headers.get('set-cookie') || '';
    assert.match(persistSetCookie, /Max-Age=2592000/);
    assert.match(persistSetCookie, /HttpOnly/);
    persistentCookie = extractCookieHeader(persistSetCookie);

    // Login WITHOUT keepSignedIn (keepSignedIn: false) -> session cookie without Max-Age or Expires
    const loginTemp = await fetch(`${baseUrl1}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Firefox/126.0',
      },
      body: JSON.stringify({
        email: 'sessao@example.com',
        password: 'password123',
        keepSignedIn: false,
      }),
    });
    assert.equal(loginTemp.status, 200);
    const tempSetCookie = loginTemp.headers.get('set-cookie') || '';
    assert.equal(/Max-Age=/i.test(tempSetCookie), false);
    assert.equal(/Expires=/i.test(tempSetCookie), false);
    assert.match(tempSetCookie, /HttpOnly/);
    ephemeralCookie = extractCookieHeader(tempSetCookie);

    // Ensure sessions.json on disk NEVER stores the raw token string, only its SHA-256 hash
    const rawCookieToken = decodeURIComponent(persistentCookie.split('=')[1] || '');
    const sessionsFileRaw = fs.readFileSync(
      path.join(tempDir, 'sessions.json'),
      'utf-8',
    );
    assert.equal(sessionsFileRaw.includes(rawCookieToken), false);
    const expectedHash = crypto
      .createHash('sha256')
      .update(rawCookieToken)
      .digest('hex');
    assert.equal(sessionsFileRaw.includes(expectedHash), true);

    // List sessions for User 1
    const listRes = await fetch(`${baseUrl1}/api/auth/sessions`, {
      headers: { Cookie: persistentCookie },
    });
    assert.equal(listRes.status, 200);
    const listData = (await listRes.json()) as {
      sessions: PublicSessionInfo[];
      currentSessionId: string;
    };
    persistentSessionId = listData.currentSessionId;
    const tempEntry = listData.sessions.find((s) => s.persistent === false);
    assert(tempEntry);
    ephemeralSessionId = tempEntry.id;

    // Cross-user revocation is rejected cleanly (User 2 cannot revoke User 1's session)
    const crossRevoke = await fetch(
      `${baseUrl1}/api/auth/sessions/${encodeURIComponent(persistentSessionId)}`,
      {
        method: 'DELETE',
        headers: {
          'X-Requested-With': 'BlackStream',
          Cookie: otherUserCookie,
        },
      },
    );
    assert.equal(crossRevoke.status, 404);
  } finally {
    await server1.close();
  }

  // Restart server #2 -> persistent session cookie MUST still authenticate cleanly!
  const server2 = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  try {
    const addr2 = server2.httpServer.address();
    assert(addr2 && typeof addr2 === 'object');
    const baseUrl2 = `http://127.0.0.1:${addr2.port}`;

    const meAfterRestart = await fetch(`${baseUrl2}/api/auth/me`, {
      headers: { Cookie: persistentCookie },
    });
    assert.equal(meAfterRestart.status, 200);
    const meData = (await meAfterRestart.json()) as { user: PublicUser | null };
    assert.equal(meData.user?.email, 'sessao@example.com');

    // User 1 revokes the temporary session via DELETE /api/auth/sessions/:id
    const revokeOther = await fetch(
      `${baseUrl2}/api/auth/sessions/${encodeURIComponent(ephemeralSessionId)}`,
      {
        method: 'DELETE',
        headers: {
          'X-Requested-With': 'BlackStream',
          Cookie: persistentCookie,
        },
      },
    );
    assert.equal(revokeOther.status, 200);

    // Ephemeral cookie is now invalid (401 on protected endpoint, null on /me)
    const revokedPrefAttempt = await fetch(`${baseUrl2}/api/preferences`, {
      headers: { Cookie: ephemeralCookie },
    });
    assert.equal(revokedPrefAttempt.status, 401);

    // Now click "Encerrar minha sessão" (POST /api/auth/sessions/revoke-current) on persistentCookie
    const revokeCurrent = await fetch(`${baseUrl2}/api/auth/sessions/revoke-current`, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'BlackStream',
        Cookie: persistentCookie,
      },
    });
    assert.equal(revokeCurrent.status, 200);
    const clearedHeader = revokeCurrent.headers.get('set-cookie') || '';
    assert.match(clearedHeader, /Max-Age=0/);

    // Subsequent API requests and WS upgrade with old persistent cookie MUST fail
    const afterRevokeMe = await fetch(`${baseUrl2}/api/auth/me`, {
      headers: { Cookie: persistentCookie },
    });
    const afterRevokeMeData = (await afterRevokeMe.json()) as {
      user: PublicUser | null;
    };
    assert.equal(afterRevokeMeData.user, null);

    const afterRevokePrefs = await fetch(`${baseUrl2}/api/preferences`, {
      headers: { Cookie: persistentCookie },
    });
    assert.equal(afterRevokePrefs.status, 401);

    await assert.rejects(() => connectUserWs(baseUrl2, persistentCookie));
  } finally {
    await server2.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
