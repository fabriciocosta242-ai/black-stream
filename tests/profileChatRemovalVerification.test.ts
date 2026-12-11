import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const REPO_ROOT = process.cwd();

function readText(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

async function runTests() {
  console.log('=== BLACK STREAM — Profile Private Chat Removal Verification ===');

  // 1. Site/Web & Desktop/Windows UI: ProfileChatPanel deleted and zero Chat option/copy in Profile & Friends
  {
    assert.equal(
      fs.existsSync(path.join(REPO_ROOT, 'src', 'components', 'ProfileChatPanel.tsx')),
      false,
      'ProfileChatPanel.tsx must not exist',
    );

    const accountView = readText('src/views/AccountView.tsx');
    assert.match(accountView, /export type ProfileSectionTab =\s*\|\s*'profile'\s*\|\s*'appearance'\s*\|\s*'friends'\s*\|\s*'privacy';/);
    assert.doesNotMatch(accountView, /ProfileChatPanel|Chat Privado|allowDirectMessages|Mensagens privadas|chatCustomization/i);
    // Preserved Profile sections
    assert.match(accountView, /Meu Perfil/);
    assert.match(accountView, /Personalizar Perfil/);
    assert.match(accountView, /Amigos/);
    assert.match(accountView, /Privacidade/);

    const friendsPanel = readText('src/components/ProfileFriendsPanel.tsx');
    assert.doesNotMatch(friendsPanel, /onOpenChatWithFriend|Enviar mensagem|Conversar|ProfileChatPanel/i);
    // Preserved Friends features
    assert.match(friendsPanel, /fetchFriendsSnapshot/);
    assert.match(friendsPanel, /sendFriendRequest/);
    assert.match(friendsPanel, /removeFriend/);
    assert.match(friendsPanel, /evaluateFriendPresence/);

    const shortcuts = readText('src/lib/shortcuts.ts');
    assert.doesNotMatch(shortcuts, /perfil, amigos, chat/i);

    const adminPanel = readText('src/components/AdminPanelSection.tsx');
    assert.doesNotMatch(adminPanel, /Personalização 4K de chat/i);

    console.log('✓ 1. Profile, Friends, Shortcuts & Admin UI verified free of private Chat');
  }

  // 2. Desktop/Windows Electron-specific files: zero private chat menus, overlays, routes or IPC
  {
    const mainCjs = readText('electron/main.cjs');
    const preloadCjs = readText('electron/preload.cjs');
    const overlaysTsx = readText('src/components/ElectronOverlays.tsx');
    for (const [name, src] of [
      ['electron/main.cjs', mainCjs],
      ['electron/preload.cjs', preloadCjs],
      ['src/components/ElectronOverlays.tsx', overlaysTsx],
    ] as const) {
      assert.doesNotMatch(
        src,
        /ProfileChatPanel|chat:message|open-chat|private-chat|direct_messages/i,
        `${name} must not reference private chat`,
      );
    }
    console.log('✓ 2. Desktop/Windows Electron main, preload & overlays verified free of private Chat');
  }

  // 3. Frontend legacy routes & private-message notifications blocked in both fetch and Realtime
  {
    const appSrc = readText('src/App.tsx');
    assert.match(appSrc, /isLegacyPrivateChatUrl/);
    assert.match(appSrc, /pathnameLower === '\/chat'/);
    assert.match(appSrc, /pathnameLower === '\/account\/chat'/);
    assert.match(appSrc, /tab === 'chat'/);
    assert.doesNotMatch(appSrc, /ProfileChatPanel|chat:message|incomingRealtimeMessage/);

    const notifsModal = readText('src/components/NotificationsCenterModal.tsx');
    assert.match(notifsModal, /\(item\.type as string\) !== 'message'/);
    assert.match(notifsModal, /\(item\.actionType as string \| undefined\) !== 'chat'/);
    assert.match(notifsModal, /visibleUnreadCount/);

    const supabaseData = readText('src/lib/supabaseData.ts');
    assert.match(supabaseData, /row\.type !== 'message' && row\.action_type !== 'chat'/);
    assert.match(supabaseData, /if \(row\.type === 'message' \|\| row\.action_type === 'chat'\)/);
    assert.doesNotMatch(supabaseData, /table:\s*'direct_messages'/);

    const authClient = readText('src/lib/authClient.ts');
    assert.doesNotMatch(authClient, /\/api\/chat|chatbg|sendDirectMessage|fetchDirectMessages/i);

    console.log('✓ 3. Legacy chat URLs and Realtime/fetched DM notifications blocked');
  }

  // 4. Live Express server test: ALL /api/chat* return 410 Gone, chatbg upload rejected 400,
  //    while auth, profile, friends, and non-DM notifications continue working cleanly
  {
    process.env.BLACK_STREAM_SKIP_LISTEN = '1';
    const { createAppServer } = await import('../server.ts');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-chat-removal-'));
    const { httpServer, close } = await createAppServer({
      port: 0,
      skipVite: true,
      disableReconcileTimer: true,
      dataDir: tmpDir,
    });

    try {
      const { port } = httpServer.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${port}`;

      // All /api/chat endpoints must return 410 Gone
      for (const [method, endpoint] of [
        ['GET', '/api/chat'],
        ['POST', '/api/chat'],
        ['GET', '/api/chat/peer-123'],
        ['POST', '/api/chat/peer-123'],
        ['DELETE', '/api/chat/peer-123/read'],
      ] as const) {
        const res = await fetch(`${baseUrl}${endpoint}`, {
          method,
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream' },
          body: method === 'POST' ? JSON.stringify({ text: 'oi' }) : undefined,
        });
        assert.equal(
          res.status,
          410,
          `${method} ${endpoint} should return 410 Gone, got ${res.status}`,
        );
      }

      // Register two accounts to verify Profile, Friends, Non-DM Notifications & chatbg rejection
      const regA = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream' },
        body: JSON.stringify({
          name: 'Alice',
          email: 'alice.chatcheck@example.com',
          password: 'Password123!',
          keepSignedIn: true,
        }),
      });
      assert.equal(regA.status, 201);
      const cookieA = (regA.headers.get('set-cookie') || '').split(';')[0];
      const dataA = (await regA.json()) as { user: { id: string; username: string } };

      const regB = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BlackStream' },
        body: JSON.stringify({
          name: 'Bob',
          email: 'bob.chatcheck@example.com',
          password: 'Password123!',
          keepSignedIn: true,
        }),
      });
      assert.equal(regB.status, 201);
      const cookieB = (regB.headers.get('set-cookie') || '').split(';')[0];
      const dataB = (await regB.json()) as { user: { id: string; username: string } };

      // Upload kind=chatbg must be rejected (400) on both upload endpoints
      const chatBgRes = await fetch(`${baseUrl}/api/media/upload?kind=chatbg`, {
        method: 'POST',
        headers: {
          Cookie: cookieA,
          'Content-Type': 'image/png',
          'X-Requested-With': 'BlackStream',
        },
        body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      });
      assert.equal(chatBgRes.status, 400, '/api/media/upload?kind=chatbg must be rejected with 400');

      const profileMediaChatBgRes = await fetch(`${baseUrl}/api/profile/media`, {
        method: 'POST',
        headers: {
          Cookie: cookieA,
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
        },
        body: JSON.stringify({ kind: 'chatbg', imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=' }),
      });
      assert.equal(profileMediaChatBgRes.status, 400, '/api/profile/media kind=chatbg must be rejected with 400');

      // Profile update (bio) still works
      const bioRes = await fetch(`${baseUrl}/api/auth/profile`, {
        method: 'PUT',
        headers: {
          Cookie: cookieA,
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
        },
        body: JSON.stringify({ bio: 'Jogadora ativa no BLACK STREAM' }),
      });
      assert.equal(bioRes.status, 200);

      // Friend request + non-DM friend_request notification still works
      const reqFriendRes = await fetch(`${baseUrl}/api/friends/request`, {
        method: 'POST',
        headers: {
          Cookie: cookieA,
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
        },
        body: JSON.stringify({ targetUserId: dataB.user.id }),
      });
      assert.equal(reqFriendRes.status, 200);

      const notifsBRes = await fetch(`${baseUrl}/api/notifications`, {
        headers: { Cookie: cookieB },
      });
      assert.equal(notifsBRes.status, 200);
      const notifsB = (await notifsBRes.json()) as {
        notifications: Array<{ type: string }>;
        unreadCount: number;
      };
      assert.ok(
        notifsB.notifications.some((n) => n.type === 'friend_request'),
        'Friend request notification must remain active',
      );
      assert.ok(
        notifsB.notifications.every((n) => n.type !== 'message'),
        'No private message notification may exist',
      );

      // Verify version untouched (1.0.3) and non-destructive SQL migrations preserved
      const pkg = JSON.parse(readText('package.json'));
      assert.equal(pkg.version, '1.0.3');
      const sql001 = readText('supabase/migrations/001_black_stream_schema.sql');
      assert.match(sql001, /create table if not exists public\.direct_messages/i);

      console.log('✓ 4. Live backend verified: /api/chat* -> 410, chatbg -> 400, Profile/Friends/Notifications -> 200/201');
    } finally {
      await close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  console.log('ALL PROFILE PRIVATE CHAT REMOVAL VERIFICATION TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
