import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { AccountStore } from '../src/server/accountStore.ts';
import type {
  DirectMessage,
  FeedbackListResponse,
  FeedbackReportPublic,
  NotificationSettings,
  OfficialAnnouncement,
  PublicUser,
  RealtimeServerEvent,
  UserNotification,
} from '../src/shared/types.ts';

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
    const ws = new WebSocket(wsUrl, { headers: { Cookie: cookie } });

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
        // ignore
      }
    });
  });
}

test('Notification auto-cleanup: enforces 1h/2h/24h/30d/manual, persists across reload, NEVER deletes chat messages', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-autoclean-'));
  try {
    const store = new AccountStore({ dataDir });
    const alice = store.registerUser({
      name: 'Alice',
      email: 'alice.autoclean@example.com',
      password: 'Password123!',
    });
    const bob = store.registerUser({
      name: 'Bob',
      email: 'bob.autoclean@example.com',
      password: 'Password123!',
    });

    // Make Alice & Bob friends and send a chat message so we can verify chat is NEVER touched
    store.sendFriendRequest(alice.id, bob.id);
    const bobFriends = store.getFriendsSnapshot(bob.id);
    const reqId = bobFriends.incomingRequests[0]?.id;
    assert.ok(reqId);
    store.respondFriendRequest(bob.id, reqId, 'accept');
    const chatMsg = store.sendChatMessage(bob.id, alice.id, 'Mensagem importante no chat');
    assert.ok(chatMsg.id);

    // Default autoCleanInterval is 'manual'
    const initialSnap = store.getNotificationsSnapshot(alice.id);
    assert.equal(initialSnap.settings.autoCleanInterval, 'manual');

    // Create 3 notifications with controlled timestamps
    const now = Date.now();
    const nRecent = store.createNotification({
      userId: alice.id,
      type: 'account_notice',
      title: 'Recente (30m)',
      description: 'Deve ser mantida para 1h',
    });
    const nOld90m = store.createNotification({
      userId: alice.id,
      type: 'account_notice',
      title: 'Antiga (90m)',
      description: 'Deve expirar com 1h mas permanecer com 2h',
    });
    const nOld3h = store.createNotification({
      userId: alice.id,
      type: 'account_notice',
      title: 'Muito antiga (3h)',
      description: 'Deve expirar com 2h',
    });
    assert.ok(nRecent && nOld90m && nOld3h);

    // Adjust persisted notification timestamps directly on disk to simulate real elapsed time
    const notifFile = path.join(dataDir, 'notifications.json');
    const rawNotifs = JSON.parse(fs.readFileSync(notifFile, 'utf8')) as {
      byUser: Record<string, UserNotification[]>;
    };
    for (const item of rawNotifs.byUser[alice.id]) {
      if (item.id === nRecent.id) item.createdAt = now - 30 * 60_000;
      if (item.id === nOld90m.id) item.createdAt = now - 90 * 60_000;
      if (item.id === nOld3h.id) item.createdAt = now - 3 * 60 * 60_000;
    }
    fs.writeFileSync(notifFile, JSON.stringify(rawNotifs, null, 2));

    // Reload store from disk: in 'manual' mode, NOTHING is deleted
    const reloadedManual = new AccountStore({ dataDir });
    const manualSnap = reloadedManual.getNotificationsSnapshot(alice.id);
    assert.ok(manualSnap.notifications.some((n) => n.id === nRecent.id));
    assert.ok(manualSnap.notifications.some((n) => n.id === nOld90m.id));
    assert.ok(manualSnap.notifications.some((n) => n.id === nOld3h.id));

    // Switch to '2h': only 3h notification expires; 90m and 30m stay
    const updated2h = reloadedManual.updateNotificationSettings(alice.id, {
      autoCleanInterval: '2h',
    });
    assert.equal(updated2h.autoCleanInterval, '2h');
    const snap2h = reloadedManual.getNotificationsSnapshot(alice.id);
    assert.ok(snap2h.notifications.some((n) => n.id === nRecent.id));
    assert.ok(snap2h.notifications.some((n) => n.id === nOld90m.id));
    assert.ok(!snap2h.notifications.some((n) => n.id === nOld3h.id));

    // Persist check across full store reload (simulating logout/login or server restart)
    const reloaded2h = new AccountStore({ dataDir });
    assert.equal(
      reloaded2h.getNotificationsSnapshot(alice.id).settings.autoCleanInterval,
      '2h',
    );

    // Switch to '1h': 90m notification expires; 30m notification remains!
    reloaded2h.updateNotificationSettings(alice.id, {
      autoCleanInterval: '1h',
    });
    const snap1h = reloaded2h.getNotificationsSnapshot(alice.id);
    assert.ok(snap1h.notifications.some((n) => n.id === nRecent.id));
    assert.ok(!snap1h.notifications.some((n) => n.id === nOld90m.id));

    // Also test 24h and 30d intervals accurately
    const n25h = reloaded2h.createNotification({
      userId: alice.id,
      type: 'account_notice',
      title: 'Antiga (25h)',
      description: 'Deve expirar com 24h mas permanecer com 30d',
    });
    const n31d = reloaded2h.createNotification({
      userId: alice.id,
      type: 'account_notice',
      title: 'Antiga (31d)',
      description: 'Deve expirar com 30d',
    });
    assert.ok(n25h && n31d);
    const rawNotifs2 = JSON.parse(fs.readFileSync(notifFile, 'utf8')) as {
      byUser: Record<string, UserNotification[]>;
    };
    for (const item of rawNotifs2.byUser[alice.id]) {
      if (item.id === n25h.id) item.createdAt = now - 25 * 60 * 60_000;
      if (item.id === n31d.id) item.createdAt = now - 31 * 24 * 60 * 60_000;
    }
    fs.writeFileSync(notifFile, JSON.stringify(rawNotifs2, null, 2));

    const reloaded30d = new AccountStore({ dataDir });
    reloaded30d.updateNotificationSettings(alice.id, { autoCleanInterval: '30d' });
    const snap30d = reloaded30d.getNotificationsSnapshot(alice.id);
    assert.ok(snap30d.notifications.some((n) => n.id === n25h.id));
    assert.ok(!snap30d.notifications.some((n) => n.id === n31d.id));

    reloaded30d.updateNotificationSettings(alice.id, { autoCleanInterval: '24h' });
    const snap24h = reloaded30d.getNotificationsSnapshot(alice.id);
    assert.ok(!snap24h.notifications.some((n) => n.id === n25h.id));
    assert.ok(snap24h.notifications.some((n) => n.id === nRecent.id));

    // CRITICAL: Verify chat messages were NEVER deleted!
    const chatAfter = reloaded30d.getChatMessages(alice.id, bob.id);
    assert.equal(chatAfter.messages.length, 1);
    assert.equal(chatAfter.messages[0].text, 'Mensagem importante no chat');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Feedback center, away presence status, chat realtime, and admin edit/delete of published announcements', async () => {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  const prevOwnerEmail = process.env.BLACK_STREAM_OWNER_EMAIL;
  const prevAdminEmails = process.env.BLACK_STREAM_ADMIN_EMAILS;
  const prevSupaUrl = process.env.VITE_SUPABASE_URL;
  const prevSupaKey = process.env.VITE_SUPABASE_ANON_KEY;

  process.env.BLACK_STREAM_OWNER_EMAIL = 'owner.v22@example.com';
  delete process.env.BLACK_STREAM_ADMIN_EMAILS;
  delete process.env.VITE_SUPABASE_URL;
  delete process.env.VITE_SUPABASE_ANON_KEY;

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-update22-'));
  const { createAppServer } = await import('../server.ts');

  const srv = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir,
  });

  const addr = srv.httpServer.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const owner = await createAccount(
      baseUrl,
      'Dono Black',
      'owner.v22@example.com',
      'OwnerPass123!',
    );
    const alice = await createAccount(
      baseUrl,
      'Alice Gamer',
      'alice.v22@example.com',
      'AlicePass123!',
    );
    const bob = await createAccount(
      baseUrl,
      'Bob Streamer',
      'bob.v22@example.com',
      'BobPass123!',
    );

    // Connect Alice & Bob via WebSocket
    const aliceWs = await connectUserWs(baseUrl, alice.cookie);
    const bobWs = await connectUserWs(baseUrl, bob.cookie);
    await aliceWs.waitFor((e) => e.type === 'connected');
    await bobWs.waitFor((e) => e.type === 'connected');

    try {
      // Make Alice and Bob friends
      const frRes = await fetch(`${baseUrl}/api/friends/request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ targetUserId: bob.user.id }),
      });
      assert.equal(frRes.status, 200);

      const bobFriendsRes = await fetch(`${baseUrl}/api/friends`, {
        headers: { Cookie: bob.cookie },
      });
      const bobFriendsSnap = (await bobFriendsRes.json()) as {
        incomingRequests: Array<{ id: string }>;
      };
      const requestId = bobFriendsSnap.incomingRequests[0]?.id;
      assert.ok(requestId);

      const acceptRes = await fetch(`${baseUrl}/api/friends/respond`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: bob.cookie,
        },
        body: JSON.stringify({ requestId, action: 'accept' }),
      });
      assert.equal(acceptRes.status, 200);

      // --- 1. Presence Status Switching including 'away' ("Ausente") ---
      const awayRes = await fetch(`${baseUrl}/api/presence/status`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ status: 'away' }),
      });
      assert.equal(awayRes.status, 200);
      const awayBody = (await awayRes.json()) as { user: PublicUser };
      assert.equal(awayBody.user.presenceStatus, 'away');
      assert.equal(awayBody.user.effectivePresence, 'away');

      // Bob receives real-time presence:update with 'away'
      const awayEvt = await bobWs.waitFor(
        (e) =>
          e.type === 'presence:update' &&
          e.userId === alice.user.id &&
          e.presenceStatus === 'away',
      );
      assert.equal(awayEvt.type, 'presence:update');

      // Invisible still appears as offline to friends
      const invRes = await fetch(`${baseUrl}/api/presence/status`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ status: 'invisible' }),
      });
      assert.equal(invRes.status, 200);
      const invEvt = await bobWs.waitFor(
        (e) =>
          e.type === 'presence:update' &&
          e.userId === alice.user.id &&
          e.presenceStatus === 'offline',
      );
      assert.equal(invEvt.type, 'presence:update');

      // --- 2. Chat Realtime Send/Receive & History Integrity ---
      const chatSendRes = await fetch(`${baseUrl}/api/chat/${bob.user.id}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: alice.cookie,
        },
        body: JSON.stringify({ text: 'Oi Bob, mensagem instantânea!' }),
      });
      assert.equal(chatSendRes.status, 201);
      const sentBody = (await chatSendRes.json()) as { message: DirectMessage };
      assert.equal(sentBody.message.text, 'Oi Bob, mensagem instantânea!');

      const bobMsgEvt = await bobWs.waitFor(
        (e) =>
          e.type === 'chat:message' && e.message.id === sentBody.message.id,
      );
      assert.equal(bobMsgEvt.type, 'chat:message');

      // --- 3. Feedback / Complaints Center Permissions & Anti-Abuse ---
      // Visitor CANNOT publish (must return 401)
      const visitorCreateRes = await fetch(`${baseUrl}/api/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
        },
        body: JSON.stringify({
          category: 'bug',
          title: 'Bug de visitante',
          description: 'Visitante não deve conseguir publicar relato.',
        }),
      });
      assert.equal(visitorCreateRes.status, 401);

      // Authenticated user CAN publish
      const aliceCreateRes = await fetch(`${baseUrl}/api/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: alice.cookie,
        },
        body: JSON.stringify({
          category: 'bug',
          title: 'Ajuste no volume do chat',
          description: 'Quando troco de aba o volume volta para 100%.',
        }),
      });
      assert.equal(aliceCreateRes.status, 201);
      const createdFeedback = (await aliceCreateRes.json()) as {
        report: FeedbackReportPublic;
      };
      assert.equal(createdFeedback.report.status, 'pending');
      assert.equal(createdFeedback.report.likesCount, 0);

      // Visitor CAN view reports
      const visitorListRes = await fetch(`${baseUrl}/api/feedback`);
      assert.equal(visitorListRes.status, 200);
      const visitorList = (await visitorListRes.json()) as FeedbackListResponse;
      assert.equal(visitorList.reports.length, 1);
      assert.equal(visitorList.counts.pending, 1);
      assert.equal(visitorList.counts.resolved, 0);

      // Visitor CAN like once, and repeating without cookie does NOT inflate likes (anti-abuse IP+UA hash toggles instead of adding 2)
      const vLike1 = await fetch(
        `${baseUrl}/api/feedback/${createdFeedback.report.id}/like`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'BlackStream',
            'User-Agent': 'TestVisitorBrowser/1.0',
          },
          body: '{}',
        },
      );
      assert.equal(vLike1.status, 200);
      const vLike1Body = (await vLike1.json()) as { report: FeedbackReportPublic };
      assert.equal(vLike1Body.report.likesCount, 1);
      assert.equal(vLike1Body.report.viewerHasLiked, true);

      // Same visitor clears cookies and tries liking again -> toggles off instead of inflating to 2!
      const vLike2NoCookie = await fetch(
        `${baseUrl}/api/feedback/${createdFeedback.report.id}/like`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'BlackStream',
            'User-Agent': 'TestVisitorBrowser/1.0',
          },
          body: '{}',
        },
      );
      assert.equal(vLike2NoCookie.status, 200);
      const vLike2Body = (await vLike2NoCookie.json()) as {
        report: FeedbackReportPublic;
      };
      assert.equal(vLike2Body.report.likesCount, 0);
      assert.equal(vLike2Body.report.viewerHasLiked, false);

      // Authenticated user (Bob) can like
      const bobLikeRes = await fetch(
        `${baseUrl}/api/feedback/${createdFeedback.report.id}/like`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'BlackStream',
            Cookie: bob.cookie,
          },
          body: '{}',
        },
      );
      assert.equal(bobLikeRes.status, 200);
      const bobLikeBody = (await bobLikeRes.json()) as {
        report: FeedbackReportPublic;
      };
      assert.equal(bobLikeBody.report.likesCount, 1);

      // Regular user CANNOT resolve or delete (must return 403)
      const aliceResolveRes = await fetch(
        `${baseUrl}/api/feedback/${createdFeedback.report.id}/status`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'BlackStream',
            Cookie: alice.cookie,
          },
          body: JSON.stringify({ status: 'resolved' }),
        },
      );
      assert.equal(aliceResolveRes.status, 403);

      const aliceDeleteFbRes = await fetch(
        `${baseUrl}/api/feedback/${createdFeedback.report.id}`,
        {
          method: 'DELETE',
          headers: {
            'X-Requested-With': 'BlackStream',
            Cookie: alice.cookie,
          },
        },
      );
      assert.equal(aliceDeleteFbRes.status, 403);

      // Verified Owner CAN toggle status (pending -> resolved -> pending) and filter
      const ownerResolveRes = await fetch(
        `${baseUrl}/api/feedback/${createdFeedback.report.id}/status`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'BlackStream',
            Cookie: owner.cookie,
          },
          body: JSON.stringify({ status: 'resolved' }),
        },
      );
      assert.equal(ownerResolveRes.status, 200);
      const ownerResolveBody = (await ownerResolveRes.json()) as {
        report: FeedbackReportPublic;
      };
      assert.equal(ownerResolveBody.report.status, 'resolved');

      const resolvedOnlyRes = await fetch(`${baseUrl}/api/feedback?status=resolved`);
      const resolvedOnly = (await resolvedOnlyRes.json()) as FeedbackListResponse;
      assert.equal(resolvedOnly.reports.length, 1);
      assert.equal(resolvedOnly.counts.resolved, 1);
      assert.equal(resolvedOnly.counts.pending, 0);

      // Verified Owner CAN delete report
      const ownerDeleteFbRes = await fetch(
        `${baseUrl}/api/feedback/${createdFeedback.report.id}`,
        {
          method: 'DELETE',
          headers: {
            'X-Requested-With': 'BlackStream',
            Cookie: owner.cookie,
          },
        },
      );
      assert.equal(ownerDeleteFbRes.status, 200);
      const afterDeleteList = (await (
        await fetch(`${baseUrl}/api/feedback`)
      ).json()) as FeedbackListResponse;
      assert.equal(afterDeleteList.reports.length, 0);

      // --- 4. Admin Edit & Delete Published Announcements ---
      const createAnnRes = await fetch(`${baseUrl}/api/admin/announcements`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: owner.cookie,
        },
        body: JSON.stringify({
          version: '2.2',
          title: 'BLACK STREAM 2.2 — Atualização Geral',
          summary: 'Resumo inicial da atualização.',
          features: ['Central de Reclamações'],
          improvements: ['Chat estilo WhatsApp'],
          fixes: ['Carregamento do chat corrigido'],
          publishNow: true,
        }),
      });
      assert.equal(createAnnRes.status, 201);
      const { announcement: pubAnn } = (await createAnnRes.json()) as {
        announcement: OfficialAnnouncement;
      };
      assert.equal(pubAnn.status, 'published');
      assert.ok(pubAnn.publishedAt && pubAnn.publishedAt > 0);

      // Non-admin CANNOT edit or delete published announcement (403)
      const nonAdminEditRes = await fetch(
        `${baseUrl}/api/admin/announcements/${pubAnn.id}`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'BlackStream',
            Cookie: alice.cookie,
          },
          body: JSON.stringify({ title: 'Tentativa não autorizada' }),
        },
      );
      assert.equal(nonAdminEditRes.status, 403);

      const nonAdminDeleteRes = await fetch(
        `${baseUrl}/api/admin/announcements/${pubAnn.id}`,
        {
          method: 'DELETE',
          headers: {
            'X-Requested-With': 'BlackStream',
            Cookie: alice.cookie,
          },
        },
      );
      assert.equal(nonAdminDeleteRes.status, 403);

      // Verified Owner CAN edit published announcement and WS broadcasts announcement:updated
      const editAnnRes = await fetch(
        `${baseUrl}/api/admin/announcements/${pubAnn.id}`,
        {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'BlackStream',
            Cookie: owner.cookie,
          },
          body: JSON.stringify({
            title: 'BLACK STREAM 2.2 — Título Editado',
            summary: 'Resumo revisado pelo administrador.',
          }),
        },
      );
      assert.equal(editAnnRes.status, 200);
      const { announcement: editedAnn } = (await editAnnRes.json()) as {
        announcement: OfficialAnnouncement;
      };
      assert.equal(editedAnn.title, 'BLACK STREAM 2.2 — Título Editado');
      assert.equal(editedAnn.status, 'published');

      const updatedEvt = await aliceWs.waitFor(
        (e) =>
          e.type === 'announcement:updated' &&
          e.announcement.id === pubAnn.id &&
          e.announcement.title === 'BLACK STREAM 2.2 — Título Editado',
      );
      assert.equal(updatedEvt.type, 'announcement:updated');

      // Verified Owner CAN delete published announcement and WS broadcasts announcement:deleted
      const deleteAnnRes = await fetch(
        `${baseUrl}/api/admin/announcements/${pubAnn.id}`,
        {
          method: 'DELETE',
          headers: {
            'X-Requested-With': 'BlackStream',
            Cookie: owner.cookie,
          },
        },
      );
      assert.equal(deleteAnnRes.status, 200);

      const deletedEvt = await aliceWs.waitFor(
        (e) => e.type === 'announcement:deleted' && e.announcementId === pubAnn.id,
      );
      assert.equal(deletedEvt.type, 'announcement:deleted');

      // Verify deleted announcement no longer appears in public GET /api/announcements
      const pubList = (await (
        await fetch(`${baseUrl}/api/announcements`)
      ).json()) as { announcements: OfficialAnnouncement[] };
      assert.ok(!pubList.announcements.some((a) => a.id === pubAnn.id));
    } finally {
      aliceWs.ws.close();
      bobWs.ws.close();
    }
  } finally {
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (prevOwnerEmail === undefined) delete process.env.BLACK_STREAM_OWNER_EMAIL;
    else process.env.BLACK_STREAM_OWNER_EMAIL = prevOwnerEmail;
    if (prevAdminEmails === undefined) delete process.env.BLACK_STREAM_ADMIN_EMAILS;
    else process.env.BLACK_STREAM_ADMIN_EMAILS = prevAdminEmails;
    if (prevSupaUrl === undefined) delete process.env.VITE_SUPABASE_URL;
    else process.env.VITE_SUPABASE_URL = prevSupaUrl;
    if (prevSupaKey === undefined) delete process.env.VITE_SUPABASE_ANON_KEY;
    else process.env.VITE_SUPABASE_ANON_KEY = prevSupaKey;
  }
});
