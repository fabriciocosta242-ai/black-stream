import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import {
  buildOverlayHotkeyFromEvent,
  DEFAULT_OVERLAY_HOTKEY,
  formatOverlayHotkeyLabel,
  matchesOverlayHotkey,
} from '../src/lib/overlayHotkey';

test('overlayHotkey helpers match and build F-key and modifier hotkeys accurately', () => {
  const f10Event = {
    code: 'F10',
    key: 'F10',
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
  } as KeyboardEvent;

  assert.equal(matchesOverlayHotkey(f10Event, DEFAULT_OVERLAY_HOTKEY), true);
  assert.equal(
    matchesOverlayHotkey(
      { ...f10Event, ctrlKey: true } as KeyboardEvent,
      DEFAULT_OVERLAY_HOTKEY,
    ),
    false,
  );
  assert.equal(
    matchesOverlayHotkey(
      { ...f10Event, repeat: true } as KeyboardEvent,
      DEFAULT_OVERLAY_HOTKEY,
    ),
    false,
  );

  const builtCtrlShift = buildOverlayHotkeyFromEvent({
    code: 'KeyB',
    key: 'b',
    ctrlKey: true,
    altKey: false,
    shiftKey: true,
  } as KeyboardEvent);
  assert.ok(builtCtrlShift);
  assert.equal(builtCtrlShift.label, 'Ctrl+Shift+B');
  assert.equal(
    matchesOverlayHotkey(
      {
        code: 'KeyB',
        key: 'B',
        ctrlKey: true,
        altKey: false,
        shiftKey: true,
        repeat: false,
      } as KeyboardEvent,
      builtCtrlShift,
    ),
    true,
  );

  // Reject single unmodified printable letter keys and system keys
  assert.equal(
    buildOverlayHotkeyFromEvent({
      code: 'KeyK',
      key: 'k',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    } as KeyboardEvent),
    null,
  );
  assert.equal(
    formatOverlayHotkeyLabel({
      code: 'F9',
      key: 'F9',
      ctrlKey: false,
      altKey: true,
      shiftKey: false,
    }),
    'Alt+F9',
  );
});

test('server private stream isolation, access code validation, and broadcaster rejoin', async () => {
  process.env.BLACK_STREAM_SKIP_LISTEN = '1';
  process.env.LIVEKIT_URL = 'wss://test-livekit.example.com';
  process.env.LIVEKIT_API_KEY = 'APItestkey123456';
  process.env.LIVEKIT_API_SECRET = 'test_secret_key_for_unit_tests_32chars';

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-private-test-'));
  const { createAppServer } = await import('../server');
  const server = await createAppServer({
    port: 0,
    skipVite: true,
    disableReconcileTimer: true,
    dataDir: tempDir,
    onCreateRoom: async () => {},
  });

  const addr = server.httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function registerUser(name: string, username: string, email: string) {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
      },
      body: JSON.stringify({ name, username, email, password: 'Password123!' }),
    });
    assert.equal(res.status, 201);
    const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
    const body = (await res.json()) as { user: { id: string; isAdmin?: boolean } };
    assert.notEqual(body.user.isAdmin, true);
    return { id: body.user.id, cookie };
  }

  try {
    const hostUser = await registerUser('Host Privado', 'host_priv', 'host.priv@example.com');
    const friendUser = await registerUser('Amigo Aceito', 'amigo_priv', 'friend.priv@example.com');
    const strangerUser = await registerUser('Desconhecido', 'stranger_priv', 'stranger.priv@example.com');

    // Establish accepted friendship between hostUser and friendUser
    const reqRes = await fetch(`${baseUrl}/api/friends/request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: friendUser.cookie,
      },
      body: JSON.stringify({ targetUserId: hostUser.id }),
    });
    assert.equal(reqRes.status, 200);
    const snap = (await fetch(`${baseUrl}/api/friends`, {
      headers: { Cookie: hostUser.cookie },
    }).then((r) => r.json())) as { incomingRequests: Array<{ id: string }> };
    const accRes = await fetch(`${baseUrl}/api/friends/respond`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: hostUser.cookie,
      },
      body: JSON.stringify({ requestId: snap.incomingRequests[0].id, action: 'accept' }),
    });
    assert.equal(accRes.status, 200);

    // 1. Start & confirm a normal (friends-only by default) stream
    const pubStartRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: hostUser.cookie,
      },
      body: JSON.stringify({
        title: 'Live Amigos Teste',
        hostName: 'Host Publico',
        quality: '1080p',
        fps: 60,
        isPrivate: false,
      }),
    });
    assert.equal(pubStartRes.status, 201);
    const pubStart = (await pubStartRes.json()) as {
      stream: { roomName: string; isPrivate?: boolean };
      hostSecret: string;
      accessCode?: string;
    };
    assert.equal(pubStart.accessCode, undefined);

    const pubConfirmRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(pubStart.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Secret': pubStart.hostSecret,
          Cookie: hostUser.cookie,
        },
        body: JSON.stringify({ actualWidth: 1920, actualHeight: 1080, actualFps: 60 }),
      },
    );
    assert.equal(pubConfirmRes.status, 200);

    // 2. Start & confirm a private (code-protected) stream
    const privStartRes = await fetch(`${baseUrl}/api/streams/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: hostUser.cookie,
      },
      body: JSON.stringify({
        title: 'Live Privada Secreta',
        hostName: 'Host Privado',
        quality: '1080p',
        fps: 60,
        isPrivate: true,
      }),
    });
    assert.equal(privStartRes.status, 201);
    const privStart = (await privStartRes.json()) as {
      stream: { roomName: string; isPrivate?: boolean };
      hostSecret: string;
      accessCode?: string;
    };
    assert.ok(privStart.accessCode);
    assert.match(privStart.accessCode, /^[A-Z0-9]{8}$/);
    assert.equal(privStart.stream.isPrivate, true);

    const privConfirmRes = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(privStart.stream.roomName)}/confirm`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Secret': privStart.hostSecret,
          Cookie: hostUser.cookie,
        },
        body: JSON.stringify({ actualWidth: 1920, actualHeight: 1080, actualFps: 60 }),
      },
    );
    assert.equal(privConfirmRes.status, 200);

    // 3. Friend listing only shows non-code stream and never leaks private stream or accessCode
    const listRes = await fetch(`${baseUrl}/api/streams`, {
      headers: { Cookie: friendUser.cookie },
    });
    assert.equal(listRes.status, 200);
    const listData = (await listRes.json()) as {
      streams: Array<Record<string, unknown>>;
    };
    assert.equal(listData.streams.length, 1);
    assert.equal(listData.streams[0]?.roomName, pubStart.stream.roomName);
    assert.equal('accessCode' in listData.streams[0]!, false);

    // Non-friend sees 0 streams and is denied even with valid accessCode
    const strangerList = (await fetch(`${baseUrl}/api/streams`, {
      headers: { Cookie: strangerUser.cookie },
    }).then((r) => r.json())) as { streams: Array<Record<string, unknown>> };
    assert.equal(strangerList.streams.length, 0);

    const strangerJoinByCode = await fetch(`${baseUrl}/api/streams/join-by-code`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: strangerUser.cookie,
      },
      body: JSON.stringify({ accessCode: privStart.accessCode }),
    });
    assert.equal(strangerJoinByCode.status, 403);

    // 4. Friend direct join on private room without code or wrong code returns 403
    const missingCodeJoin = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(privStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: friendUser.cookie,
        },
        body: JSON.stringify({}),
      },
    );
    assert.equal(missingCodeJoin.status, 403);
    const missingPayload = (await missingCodeJoin.json()) as {
      requiresAccessCode?: boolean;
    };
    assert.equal(missingPayload.requiresAccessCode, true);

    const wrongCodeJoin = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(privStart.stream.roomName)}/join`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'BlackStream',
          Cookie: friendUser.cookie,
        },
        body: JSON.stringify({ accessCode: 'WRONG123' }),
      },
    );
    assert.equal(wrongCodeJoin.status, 403);

    // 5. Friend direct join & join-by-code succeed with valid normalized code
    const formattedCode = ` ${privStart.accessCode.slice(0, 4).toLowerCase()}-${privStart.accessCode.slice(4).toLowerCase()} `;
    const validJoinByCode = await fetch(`${baseUrl}/api/streams/join-by-code`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: friendUser.cookie,
      },
      body: JSON.stringify({ accessCode: formattedCode }),
    });
    assert.equal(validJoinByCode.status, 200);
    const joinedByCode = (await validJoinByCode.json()) as {
      token: string;
      stream: { roomName: string; isPrivate?: boolean };
    };
    assert.ok(joinedByCode.token.length > 10);
    assert.equal(joinedByCode.stream.roomName, privStart.stream.roomName);

    const invalidJoinByCode = await fetch(`${baseUrl}/api/streams/join-by-code`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: friendUser.cookie,
      },
      body: JSON.stringify({ accessCode: 'INVALID9' }),
    });
    assert.equal(invalidJoinByCode.status, 404);

    // 6. Broadcaster rejoin preserves room & returns fresh JWT + accessCode
    const badRejoin = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(privStart.stream.roomName)}/rejoin`,
      {
        method: 'POST',
        headers: {
          'X-Host-Secret': 'invalid-secret',
          Cookie: hostUser.cookie,
        },
      },
    );
    assert.equal(badRejoin.status, 403);

    const goodRejoin = await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(privStart.stream.roomName)}/rejoin`,
      {
        method: 'POST',
        headers: {
          'X-Host-Secret': privStart.hostSecret,
          Cookie: hostUser.cookie,
        },
      },
    );
    assert.equal(goodRejoin.status, 200);
    const rejoined = (await goodRejoin.json()) as {
      token: string;
      accessCode?: string;
      stream: { roomName: string };
    };
    assert.ok(rejoined.token.length > 10);
    assert.equal(rejoined.stream.roomName, privStart.stream.roomName);
    assert.equal(rejoined.accessCode, privStart.accessCode);

    // 7. Ending private stream invalidates code lookup
    await fetch(
      `${baseUrl}/api/streams/${encodeURIComponent(privStart.stream.roomName)}/end`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Secret': privStart.hostSecret,
          Cookie: hostUser.cookie,
        },
        body: JSON.stringify({}),
      },
    );
    const afterEndLookup = await fetch(`${baseUrl}/api/streams/join-by-code`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'BlackStream',
        Cookie: friendUser.cookie,
      },
      body: JSON.stringify({ accessCode: privStart.accessCode }),
    });
    assert.equal(afterEndLookup.status, 404);
  } finally {
    await server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
