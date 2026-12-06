import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import type {
  NotificationSettings,
  OfficialAnnouncement,
  PixAdminHistoryResponse,
  PixChargePublic,
  PixConfigPublic,
  PublicUser,
  RealtimeServerEvent,
  UserNotification,
} from '../src/shared/types.ts';

interface NotificationsSnapshot {
  notifications: UserNotification[];
  unreadCount: number;
  settings: NotificationSettings;
}

function extractCookieHeader(setCookieValue: string | null): string {
  if (!setCookieValue) return '';
  return setCookieValue.split(';')[0] || '';
}

async function createAccount(
  baseUrl: string,
  name: string,
  email: string,
  password: string,
): Promise<{ user: PublicUser; cookie: string }> {
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'BlackStream',
    },
    body: JSON.stringify({ name, email, password }),
  });
  assert.equal(res.status, 201);
  const cookie = extractCookieHeader(res.headers.get('set-cookie'));
  const data = (await res.json()) as { user: PublicUser };
  return { user: data.user, cookie };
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

    ws.on('open', () => {
      resolve({ ws, events, waitFor });
    });
    ws.on('error', (err) => {
      reject(err);
    });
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

test('BLACK STREAM 2.1: presence, notifications, 4K chat customization, Pix security & announcements', async () => {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  const { createAppServer } = await import('../server.ts');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-21-test-'));

  // Intercept outbound Mercado Pago API calls while keeping local HTTP traffic untouched
  const originalFetch = globalThis.fetch;
  let simulatedMpStatus = 'pending';
  let lastMpPaymentId = '9988776655';

  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    if (urlStr === 'https://api.mercadopago.com/v1/payments') {
      const reqBody = JSON.parse(String(init?.body || '{}')) as {
        transaction_amount?: number;
      };
      const emvCode = `00020126580014BR.GOV.BCB.PIX0136blackstream@pix.test5204000053039865405${Number(
        reqBody.transaction_amount || 10,
      ).toFixed(2)}5802BR5912BLACK STREAM6009SAO PAULO62070503***6304ABCD`;
      return new Response(
        JSON.stringify({
          id: lastMpPaymentId,
          status: simulatedMpStatus,
          date_of_expiration: new Date(Date.now() + 15 * 60_000).toISOString(),
          point_of_interaction: {
            transaction_data: {
              qr_code: emvCode,
            },
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (
      urlStr.startsWith('https://api.mercadopago.com/v1/payments/') &&
      (!init?.method || init.method === 'GET')
    ) {
      return new Response(
        JSON.stringify({
          id: lastMpPaymentId,
          status: simulatedMpStatus,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    return originalFetch(input, init);
  }) as typeof fetch;

  const prevOwnerEmail = process.env.BLACK_STREAM_OWNER_EMAIL;
  const prevOwnerUserId = process.env.BLACK_STREAM_OWNER_USER_ID;
  process.env.BLACK_STREAM_OWNER_EMAIL = 'alice@example.com';
  delete process.env.BLACK_STREAM_OWNER_USER_ID;

  let server1 = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
  });

  const openSockets: WebSocket[] = [];

  try {
    const addr1 = server1.httpServer.address();
    if (!addr1 || typeof addr1 === 'string') {
      throw new Error('Failed to get server1 port');
    }
    const baseUrl1 = `http://127.0.0.1:${addr1.port}`;

    // 1. Register User A (will become admin) and User B (regular member)
    const userA = await createAccount(
      baseUrl1,
      'Alice Streamer',
      'alice@example.com',
      'passwordA123',
    );
    const userB = await createAccount(
      baseUrl1,
      'Bruno Viewer',
      'bruno@example.com',
      'passwordB123',
    );

    // 2. Establish friendship + test friend request & acceptance notifications
    const reqFriendRes = await fetch(`${baseUrl1}/api/friends/request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userA.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ targetUserId: userB.user.id }),
    });
    assert.equal(reqFriendRes.status, 200);

    const bNotifsAfterReq = (await fetch(`${baseUrl1}/api/notifications`, {
      headers: { Cookie: userB.cookie },
    }).then((r) => r.json())) as NotificationsSnapshot;
    assert.equal(bNotifsAfterReq.unreadCount, 1);
    assert.equal(bNotifsAfterReq.notifications[0].type, 'friend_request');

    const bFriendsSnap = (await fetch(`${baseUrl1}/api/friends`, {
      headers: { Cookie: userB.cookie },
    }).then((r) => r.json())) as {
      incomingRequests: Array<{ id: string }>;
    };
    const requestId = bFriendsSnap.incomingRequests[0]?.id;
    assert.ok(requestId);

    const acceptRes = await fetch(`${baseUrl1}/api/friends/respond`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userB.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ requestId, action: 'accept' }),
    });
    assert.equal(acceptRes.status, 200);

    const aNotifsAfterAccept = (await fetch(`${baseUrl1}/api/notifications`, {
      headers: { Cookie: userA.cookie },
    }).then((r) => r.json())) as NotificationsSnapshot;
    assert.ok(
      aNotifsAfterAccept.notifications.some((n) => n.type === 'friend_accepted'),
    );

    // 3. Real-Time Presence via WebSocket + Discord-like Invisible Privacy
    const wsA = await connectUserWs(baseUrl1, userA.cookie);
    const wsB = await connectUserWs(baseUrl1, userB.cookie);
    openSockets.push(wsA.ws, wsB.ws);

    await wsA.waitFor((e) => e.type === 'connected');
    await wsB.waitFor((e) => e.type === 'connected');

    // Switch User A to 'busy' -> User B receives live presence:update 'busy'
    const busyWaiter = wsB.waitFor(
      (e) =>
        e.type === 'presence:update' &&
        e.userId === userA.user.id &&
        e.presenceStatus === 'busy',
    );
    const setBusyRes = await fetch(`${baseUrl1}/api/presence/status`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userA.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ status: 'busy' }),
    });
    assert.equal(setBusyRes.status, 200);
    const busyEvt = await busyWaiter;
    assert.equal(busyEvt.type, 'presence:update');

    // Switch User A to 'invisible' -> User B MUST see 'offline' (NEVER 'invisible')
    const invisWaiter = wsB.waitFor(
      (e) =>
        e.type === 'presence:update' &&
        e.userId === userA.user.id &&
        e.presenceStatus === 'offline',
    );
    const setInvisRes = await fetch(`${baseUrl1}/api/presence/status`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userA.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ status: 'invisible' }),
    });
    assert.equal(setInvisRes.status, 200);
    const invisBody = (await setInvisRes.json()) as { user: PublicUser };
    assert.equal(invisBody.user.presenceStatus, 'invisible');
    await invisWaiter;

    const friendsSeenByB = (await fetch(`${baseUrl1}/api/friends`, {
      headers: { Cookie: userB.cookie },
    }).then((r) => r.json())) as {
      friends: Array<{ id: string; presenceStatus: string; isOnline: boolean }>;
    };
    const aliceAsSeenByB = friendsSeenByB.friends.find(
      (f) => f.id === userA.user.id,
    );
    assert.ok(aliceAsSeenByB);
    assert.equal(aliceAsSeenByB.presenceStatus, 'offline');
    assert.equal(aliceAsSeenByB.isOnline, false);

    // Restore User A to 'online', then close WS -> instant disconnect goes 'offline'
    const backOnlineWaiter = wsB.waitFor(
      (e) =>
        e.type === 'presence:update' &&
        e.userId === userA.user.id &&
        e.presenceStatus === 'online',
    );
    await fetch(`${baseUrl1}/api/presence/status`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userA.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ status: 'online' }),
    });
    await backOnlineWaiter;

    wsB.events.length = 0;
    const offlineDisconnectWaiter = wsB.waitFor(
      (e) =>
        e.type === 'presence:update' &&
        e.userId === userA.user.id &&
        e.presenceStatus === 'offline',
    );
    wsA.ws.close();
    await offlineDisconnectWaiter;

    // 4. Notifications & Silencing (messages deliver normally even when silenced)
    const msg1Res = await fetch(`${baseUrl1}/api/chat/${userB.user.id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userA.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ text: 'Oi Bruno, live começando!' }),
    });
    assert.equal(msg1Res.status, 201);

    const bNotifsWithMsg = (await fetch(`${baseUrl1}/api/notifications`, {
      headers: { Cookie: userB.cookie },
    }).then((r) => r.json())) as NotificationsSnapshot;
    const msgNotif = bNotifsWithMsg.notifications.find(
      (n) => n.type === 'message' && n.actionTargetId === userA.user.id,
    );
    assert.ok(msgNotif);

    // Mark single read & verify unreadCount drops
    const markOneRes = await fetch(
      `${baseUrl1}/api/notifications/${msgNotif.id}/read`,
      {
        method: 'POST',
        headers: {
          Cookie: userB.cookie,
          'X-Requested-With': 'BlackStream',
        },
      },
    );
    assert.equal(markOneRes.status, 200);

    // Mark all read
    await fetch(`${baseUrl1}/api/notifications/read-all`, {
      method: 'POST',
      headers: {
        Cookie: userB.cookie,
        'X-Requested-With': 'BlackStream',
      },
    });
    const bAfterReadAll = (await fetch(`${baseUrl1}/api/notifications`, {
      headers: { Cookie: userB.cookie },
    }).then((r) => r.json())) as NotificationsSnapshot;
    assert.equal(bAfterReadAll.unreadCount, 0);

    // Silence User A in notifications for User B
    const silenceRes = await fetch(`${baseUrl1}/api/notifications/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userB.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        enableMessages: true,
        mutedPeerIds: [userA.user.id],
      }),
    });
    assert.equal(silenceRes.status, 200);

    // Clear User B's notifications, then User A sends a new chat message
    await fetch(`${baseUrl1}/api/notifications`, {
      method: 'DELETE',
      headers: {
        Cookie: userB.cookie,
        'X-Requested-With': 'BlackStream',
      },
    });
    const silencedMsgRes = await fetch(
      `${baseUrl1}/api/chat/${userB.user.id}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: userA.cookie,
          'X-Requested-With': 'BlackStream',
        },
        body: JSON.stringify({ text: 'Mensagem silenciosa porém entregue' }),
      },
    );
    assert.equal(silencedMsgRes.status, 201);

    // Notification list stays empty while message IS present in chat history
    const bNotifsSilenced = (await fetch(`${baseUrl1}/api/notifications`, {
      headers: { Cookie: userB.cookie },
    }).then((r) => r.json())) as NotificationsSnapshot;
    assert.equal(bNotifsSilenced.notifications.length, 0);

    const bChatHistory = (await fetch(
      `${baseUrl1}/api/chat/${userA.user.id}`,
      {
        headers: { Cookie: userB.cookie },
      },
    ).then((r) => r.json())) as { messages: Array<{ text: string }> };
    assert.ok(
      bChatHistory.messages.some(
        (m) => m.text === 'Mensagem silenciosa porém entregue',
      ),
    );

    // 5. Chat Background Upload (4K kind=chatbg) + Per-Friend Override + Global Isolation
    const tinyPngBytes = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082',
      'hex',
    );
    const uploadChatBg1 = await fetch(
      `${baseUrl1}/api/media/upload?kind=chatbg&role=full`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          Cookie: userA.cookie,
          'X-Requested-With': 'BlackStream',
        },
        body: tinyPngBytes,
      },
    );
    assert.equal(uploadChatBg1.status, 200);
    const uploadedBg1 = (await uploadChatBg1.json()) as {
      url: string;
      filename: string;
    };
    assert.ok(uploadedBg1.url.includes('/api/media/chatbg_'));

    const updateChatThemeRes = await fetch(`${baseUrl1}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userA.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        chatCustomization: {
          backgroundPreset: 'image',
          backgroundImageUrl: uploadedBg1.url,
          backgroundPositionX: 25,
          backgroundPositionY: 75,
          backgroundOverlayOpacity: 60,
          perFriendOverrides: {
            [userB.user.id]: {
              backgroundPreset: 'preset-image',
              backgroundPresetImageId: 'cyber-matrix',
              backgroundPositionX: 60,
              backgroundPositionY: 30,
              backgroundOverlayOpacity: 40,
            },
          },
        },
      }),
    });
    assert.equal(updateChatThemeRes.status, 200);
    const updatedUserAData = (await updateChatThemeRes.json()) as {
      user: PublicUser;
    };
    assert.equal(
      updatedUserAData.user.chatCustomization.backgroundImageUrl,
      uploadedBg1.url,
    );
    assert.equal(
      updatedUserAData.user.chatCustomization.backgroundPositionX,
      25,
    );
    assert.equal(
      updatedUserAData.user.chatCustomization.perFriendOverrides?.[userB.user.id]
        ?.backgroundPresetImageId,
      'cyber-matrix',
    );
    // Global app preferences remain completely untouched
    assert.equal(updatedUserAData.user.preferences.backgroundPreset, 'black');
    assert.equal(
      updatedUserAData.user.preferences.backgroundImageDataUrl,
      null,
    );

    // Replace custom chatbg with a second upload -> orphan file 1 gets cleaned up
    const uploadChatBg2 = await fetch(
      `${baseUrl1}/api/media/upload?kind=chatbg&role=full`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'image/png',
          Cookie: userA.cookie,
          'X-Requested-With': 'BlackStream',
        },
        body: tinyPngBytes,
      },
    );
    assert.equal(uploadChatBg2.status, 200);
    const uploadedBg2 = (await uploadChatBg2.json()) as {
      url: string;
      filename: string;
    };

    await fetch(`${baseUrl1}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userA.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        chatCustomization: {
          backgroundPreset: 'image',
          backgroundImageUrl: uploadedBg2.url,
        },
      }),
    });
    const oldBgMediaCheck = await fetch(`${baseUrl1}${uploadedBg1.url}`);
    assert.equal(oldBgMediaCheck.status, 404);
    const newBgMediaCheck = await fetch(`${baseUrl1}${uploadedBg2.url}`);
    assert.equal(newBgMediaCheck.status, 200);

    // 6. Admin RBAC & Pix Integration Security + HMAC Webhook + Idempotency
    const unauthAdminPix = await fetch(`${baseUrl1}/api/admin/pix/config`, {
      headers: { Cookie: userB.cookie },
    });
    assert.equal(unauthAdminPix.status, 403);

    // POST /api/admin/claim is permanently disabled (403) for ALL users — no self-claim allowed
    const claimARes = await fetch(`${baseUrl1}/api/admin/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userA.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ passcode: 'master-admin-21' }),
    });
    assert.equal(claimARes.status, 403);
    assert.equal(userA.user.role, 'admin');

    // Second unauthorized claim by User B is also blocked 403
    const claimBRes = await fetch(`${baseUrl1}/api/admin/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userB.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ passcode: 'master-admin-21' }),
    });
    assert.equal(claimBRes.status, 403);

    // Configure Mercado Pago Pix credentials as Admin
    const rawAccessToken = 'APP_USR_REAL_SECRET_TOKEN_987654';
    const rawWebhookSecret = 'whsec_mercadopago_test_secret_12345';
    const savePixCfgRes = await fetch(`${baseUrl1}/api/admin/pix/config`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userA.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        enabled: true,
        provider: 'mercadopago',
        environment: 'production',
        projectName: 'BLACK STREAM',
        recipientLabel: 'Projeto BLACK STREAM',
        minAmountBrl: 2,
        maxAmountBrl: 500,
        accessToken: rawAccessToken,
        webhookSecret: rawWebhookSecret,
      }),
    });
    assert.equal(savePixCfgRes.status, 200);
    const savedPixCfgBody = (await savePixCfgRes.json()) as {
      config: PixConfigPublic;
    };
    assert.equal(savedPixCfgBody.config.hasAccessToken, true);
    assert.equal(savedPixCfgBody.config.hasWebhookSecret, true);
    assert.ok(!JSON.stringify(savedPixCfgBody).includes(rawAccessToken));
    assert.ok(!JSON.stringify(savedPixCfgBody).includes(rawWebhookSecret));

    // User B initiates a R$ 20 Pix donation
    const createChargeRes = await fetch(`${baseUrl1}/api/pix/charges`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userB.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ amountBrl: 20 }),
    });
    assert.equal(createChargeRes.status, 201);
    const chargeData = (await createChargeRes.json()) as {
      charge: PixChargePublic;
    };
    assert.equal(chargeData.charge.amountBrl, 20);
    assert.equal(chargeData.charge.status, 'pending');
    assert.ok(chargeData.charge.qrCodeText.includes('20.00'));
    assert.ok(
      typeof chargeData.charge.qrCodeBase64 === 'string' &&
        chargeData.charge.qrCodeBase64.startsWith('data:image/png;base64,'),
    );

    // Subscribe User B WS to watch this charge
    wsB.events.length = 0;
    wsB.ws.send(
      JSON.stringify({ type: 'pix:watch', pixChargeId: chargeData.charge.id }),
    );

    // Invalid HMAC webhook is strictly rejected with 401
    const badWebhookRes = await fetch(
      `${baseUrl1}/api/pix/webhook/mercadopago`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-signature': 'ts=1700000000,v1=deadbeef',
          'x-request-id': 'req-bad-1',
        },
        body: JSON.stringify({
          id: 'evt-1',
          action: 'payment.updated',
          data: { id: lastMpPaymentId },
        }),
      },
    );
    assert.equal(badWebhookRes.status, 401);

    // Valid HMAC webhook + verified MP status 'approved' -> transitions charge to 'paid'
    simulatedMpStatus = 'approved';
    const ts = String(Math.floor(Date.now() / 1000));
    const reqId = 'req-valid-1';
    const manifest = `id:${lastMpPaymentId.toLowerCase()};request-id:${reqId};ts:${ts};`;
    const validHmac = crypto
      .createHmac('sha256', rawWebhookSecret)
      .update(manifest)
      .digest('hex');

    const pixPaidWaiter = wsB.waitFor(
      (e) =>
        e.type === 'pix:charge-updated' &&
        e.charge.id === chargeData.charge.id &&
        e.charge.status === 'paid',
    );

    const goodWebhookRes = await fetch(
      `${baseUrl1}/api/pix/webhook/mercadopago`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-signature': `ts=${ts},v1=${validHmac}`,
          'x-request-id': reqId,
        },
        body: JSON.stringify({
          id: 'evt-paid-1',
          action: 'payment.updated',
          data: { id: lastMpPaymentId },
        }),
      },
    );
    assert.equal(goodWebhookRes.status, 200);
    const goodWebhookBody = (await goodWebhookRes.json()) as {
      ok: boolean;
      status: string;
      duplicate: boolean;
    };
    assert.equal(goodWebhookBody.status, 'paid');
    assert.equal(goodWebhookBody.duplicate, false);

    await pixPaidWaiter;

    // Duplicate webhook is ignored idempotently without double-counting
    const dupWebhookRes = await fetch(
      `${baseUrl1}/api/pix/webhook/mercadopago`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-signature': `ts=${ts},v1=${validHmac}`,
          'x-request-id': reqId,
        },
        body: JSON.stringify({
          id: 'evt-paid-1',
          action: 'payment.updated',
          data: { id: lastMpPaymentId },
        }),
      },
    );
    assert.equal(dupWebhookRes.status, 200);
    const dupBody = (await dupWebhookRes.json()) as { duplicate: boolean };
    assert.equal(dupBody.duplicate, true);

    // User B received "Contribuição recebida!" notification
    const bNotifsAfterPix = (await fetch(`${baseUrl1}/api/notifications`, {
      headers: { Cookie: userB.cookie },
    }).then((r) => r.json())) as NotificationsSnapshot;
    assert.ok(
      bNotifsAfterPix.notifications.some((n) =>
        n.title.includes('Contribuição recebida'),
      ),
    );

    // Admin donations history reflects R$ 20 confirmed with zero donor PII
    const adminHistoryRes = await fetch(`${baseUrl1}/api/admin/pix/history`, {
      headers: { Cookie: userA.cookie },
    });
    assert.equal(adminHistoryRes.status, 200);
    const adminHistory =
      (await adminHistoryRes.json()) as PixAdminHistoryResponse;
    assert.equal(adminHistory.confirmedCount, 1);
    assert.equal(adminHistory.totalConfirmedBrl, 20);
    assert.ok(!JSON.stringify(adminHistory).includes('bruno@example.com'));

    // Expired/cancelled webhook handling on a second charge
    lastMpPaymentId = '5544332211';
    simulatedMpStatus = 'pending';
    const charge2Res = await fetch(`${baseUrl1}/api/pix/charges`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userB.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ amountBrl: 10 }),
    });
    assert.equal(charge2Res.status, 201);

    simulatedMpStatus = 'cancelled';
    const manifestCancel = `id:${lastMpPaymentId.toLowerCase()};request-id:req-cancel;ts:${ts};`;
    const cancelHmac = crypto
      .createHmac('sha256', rawWebhookSecret)
      .update(manifestCancel)
      .digest('hex');
    const cancelWebhookRes = await fetch(
      `${baseUrl1}/api/pix/webhook/mercadopago`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-signature': `ts=${ts},v1=${cancelHmac}`,
          'x-request-id': 'req-cancel',
        },
        body: JSON.stringify({
          id: 'evt-cancel-1',
          action: 'payment.updated',
          data: { id: lastMpPaymentId },
        }),
      },
    );
    assert.equal(cancelWebhookRes.status, 200);
    const cancelBody = (await cancelWebhookRes.json()) as { status: string };
    assert.equal(cancelBody.status, 'cancelled');

    // 7. Official Updates & Announcements System
    // Non-admin blocked 403
    const nonAdminAnnRes = await fetch(`${baseUrl1}/api/admin/announcements`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userB.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        version: '2.1',
        title: 'Unauthorized',
        summary: 'Nope',
        features: ['Test'],
        improvements: [],
        fixes: [],
      }),
    });
    assert.equal(nonAdminAnnRes.status, 403);

    // Admin creates draft, edits it, then publishes 2.1
    const draftRes = await fetch(`${baseUrl1}/api/admin/announcements`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: userA.cookie,
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        version: '2.1',
        title: 'BLACK STREAM 2.1 Rascunho',
        summary: 'Rascunho inicial',
        features: ['Sistema de notificações em tempo real'],
        improvements: ['Presença Discord'],
        fixes: ['Correção geral'],
        publishImmediately: false,
      }),
    });
    assert.equal(draftRes.status, 201);
    const draftBody = (await draftRes.json()) as {
      announcement: OfficialAnnouncement;
    };
    assert.equal(draftBody.announcement.status, 'draft');

    // Draft is NOT visible publicly yet (only seeded baseline may appear)
    const publicBeforePublish = (await fetch(
      `${baseUrl1}/api/announcements`,
    ).then((r) => r.json())) as { announcements: OfficialAnnouncement[] };
    assert.ok(
      !publicBeforePublish.announcements.some(
        (a) => a.id === draftBody.announcement.id,
      ),
    );
    const baselineCount = publicBeforePublish.announcements.length;

    // Edit draft
    const editRes = await fetch(
      `${baseUrl1}/api/admin/announcements/${draftBody.announcement.id}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: userA.cookie,
          'X-Requested-With': 'BlackStream',
        },
        body: JSON.stringify({
          title: 'BLACK STREAM 2.1 — Comunidade, Pix e Presença',
          summary:
            'Atualização oficial com notificações, presença Discord, chat 4K e apoio via Pix.',
          features: [
            'Central de notificações com silenciamento',
            'Apoio financeiro via Pix',
          ],
          improvements: ['Personalização individual de chat 4K'],
          fixes: ['Sincronização instantânea de presença offline'],
        }),
      },
    );
    assert.equal(editRes.status, 200);

    // Publish announcement -> User A & User B notified once via WS & persisted store
    const annWsWaiter = wsB.waitFor(
      (e) =>
        e.type === 'announcement:published' &&
        e.announcement.id === draftBody.announcement.id,
    );
    const publishRes = await fetch(
      `${baseUrl1}/api/admin/announcements/${draftBody.announcement.id}/publish`,
      {
        method: 'POST',
        headers: {
          Cookie: userA.cookie,
          'X-Requested-With': 'BlackStream',
        },
      },
    );
    assert.equal(publishRes.status, 200);
    await annWsWaiter;

    const bNotifsAfterRelease = (await fetch(`${baseUrl1}/api/notifications`, {
      headers: { Cookie: userB.cookie },
    }).then((r) => r.json())) as NotificationsSnapshot;
    const releaseNotifsB = bNotifsAfterRelease.notifications.filter(
      (n) =>
        (n.type === 'app_update' || n.type === 'official_announcement') &&
        n.actionTargetId === draftBody.announcement.id,
    );
    assert.equal(releaseNotifsB.length, 1);

    // Future newly created account does NOT receive retroactive notification spam,
    // yet can still view full official changelog at /api/announcements
    const userC = await createAccount(
      baseUrl1,
      'Carlos Novo',
      'carlos@example.com',
      'passwordC123',
    );
    const cNotifs = (await fetch(`${baseUrl1}/api/notifications`, {
      headers: { Cookie: userC.cookie },
    }).then((r) => r.json())) as NotificationsSnapshot;
    assert.equal(cNotifs.notifications.length, 0);

    const publicChangelog = (await fetch(`${baseUrl1}/api/announcements`).then(
      (r) => r.json(),
    )) as { announcements: OfficialAnnouncement[] };
    assert.equal(publicChangelog.announcements.length, baselineCount + 1);
    assert.equal(publicChangelog.announcements[0].version, '2.1');
    assert.equal(
      publicChangelog.announcements[0].title,
      'BLACK STREAM 2.1 — Comunidade, Pix e Presença',
    );

    // 8. Verify cross-restart persistence of notifications, Pix config, 4K chat customization & announcements
    for (const sock of openSockets) {
      try {
        sock.terminate();
      } catch {
        // ignore
      }
    }
    await server1.close();

    server1 = await createAppServer({
      port: 0,
      skipVite: true,
      disableReconcileTimer: true,
      dataDir: tempDir,
    });
    const addr2 = server1.httpServer.address();
    if (!addr2 || typeof addr2 === 'string') {
      throw new Error('Failed to get server2 port');
    }
    const baseUrl2 = `http://127.0.0.1:${addr2.port}`;

    const loginARestart = await fetch(`${baseUrl2}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({
        email: 'alice@example.com',
        password: 'passwordA123',
      }),
    });
    assert.equal(loginARestart.status, 200);
    const restartCookieA = extractCookieHeader(
      loginARestart.headers.get('set-cookie'),
    );
    const restartLoginBody = (await loginARestart.json()) as {
      user: PublicUser;
    };
    assert.equal(restartLoginBody.user.role, 'admin');
    assert.equal(
      restartLoginBody.user.chatCustomization.backgroundImageUrl,
      uploadedBg2.url,
    );

    const restartChangelog = (await fetch(
      `${baseUrl2}/api/announcements`,
    ).then((r) => r.json())) as { announcements: OfficialAnnouncement[] };
    assert.equal(restartChangelog.announcements.length, baselineCount + 1);

    const restartHistory = (await fetch(
      `${baseUrl2}/api/admin/pix/history`,
      {
        headers: { Cookie: restartCookieA },
      },
    ).then((r) => r.json())) as PixAdminHistoryResponse;
    assert.equal(restartHistory.confirmedCount, 1);
    assert.equal(restartHistory.totalConfirmedBrl, 20);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevOwnerEmail === undefined) delete process.env.BLACK_STREAM_OWNER_EMAIL;
    else process.env.BLACK_STREAM_OWNER_EMAIL = prevOwnerEmail;
    if (prevOwnerUserId === undefined) delete process.env.BLACK_STREAM_OWNER_USER_ID;
    else process.env.BLACK_STREAM_OWNER_USER_ID = prevOwnerUserId;
    for (const sock of openSockets) {
      try {
        sock.terminate();
      } catch {
        // ignore
      }
    }
    await server1.close().catch(() => undefined);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
