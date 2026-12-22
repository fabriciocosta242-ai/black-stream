import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { connectP2PSignalingTransport, type P2PSignalEnvelope } from '../src/lib/p2pSignaling';

const require = createRequire(import.meta.url);
const { LibDataChannelHelperBackend } = require('../electron/libdatachannelBackend.cjs');

function mockBackend() {
  const stdin = Object.assign(new EventEmitter(), {
    writable: true,
    destroyed: false,
    write: (_data: string) => true,
    end: () => { child.emit('exit', 0, null); },
  });
  const child = Object.assign(new EventEmitter(), {
    stdin, stdout: new EventEmitter(), stderr: new EventEmitter(),
    killed: false, exitCode: null, signalCode: null,
    kill: () => { child.emit('exit', 0, 'SIGTERM'); },
  });
  const backend = new LibDataChannelHelperBackend({ spawnImpl: () => child });
  backend.getProbe = () => ({ available: true, binaryPath: 'mock.exe' });
  const start = backend.start({ captureApi: 'synthetic' });
  child.stdout.emit('data', '{"event":"ready","version":"1.0.8"}\n{"event":"started","ok":true}\n');
  return { stdin, child, backend, start };
}

test('ECONNRESET before exit still emits one unexpected exit and preserves native exit code', async () => {
  const { stdin, child, backend, start } = mockBackend();
  await start;
  const exits: unknown[] = [];
  backend.on('exit', (event: unknown) => exits.push(event));
  await backend.handleSignal({ kind: 'peer-hello', fromPeerId: 'viewer-test' });
  stdin.emit('error', Object.assign(new Error('pipe reset'), { code: 'ECONNRESET' }));
  assert.equal(backend.isRunning(), false);
  const code = 3221225477; // example Windows exit value, not a measured physical code
  child.emit('exit', code, null);
  child.emit('exit', code, null);
  assert.deepEqual(exits, [{ code, signal: null }]);
  const diag = backend.getDiagnostics();
  assert.equal(diag.lastExit.code, code);
  assert.equal(diag.lastExit.unexpected, true);
  assert.deepEqual(diag.signalingTrace.map((e: { dir: string }) => e.dir), ['viewer->helper', 'pipe-error', 'helper-exit']);
});

test('normal stop is not classified as an unexpected helper exit', async () => {
  const { backend, start } = mockBackend();
  await start;
  let exitCount = 0;
  backend.on('exit', () => { exitCount++; });
  await backend.stop();
  assert.equal(exitCount, 0);
  assert.equal(backend.getDiagnostics().lastExit.unexpected, false);
});

test('unwritable native pipe cannot acknowledge adding a viewer', async () => {
  const { backend, start, stdin } = mockBackend();
  await start;
  stdin.writable = false;
  await assert.rejects(backend.handleSignal({ kind: 'peer-hello', fromPeerId: 'viewer-test' }), /Pipe nativo/);
  assert.equal(backend.getDiagnostics().activePeerCount, 0);
  await backend.stop();
});

test('generated x64 Release CRT verification rejects mixed libraries', async () => {
  const { verifyGeneratedWebRtcRuntime, buildWebRtcCmakeConfigureArgs } = await import('../scripts/buildBlackEngineWebRtc.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blackstream-crt-'));
  const xml = (runtime: string) => `<Project><ItemDefinitionGroup Condition="'$(Configuration)|$(Platform)'=='Release|x64'"><ClCompile><RuntimeLibrary>${runtime}</RuntimeLibrary></ClCompile></ItemDefinitionGroup></Project>`;
  try {
    fs.writeFileSync(path.join(dir, 'black_engine_webrtc.vcxproj'), xml('MultiThreaded'));
    fs.writeFileSync(path.join(dir, 'opus.vcxproj'), xml('MultiThreadedDLL'));
    assert.throws(() => verifyGeneratedWebRtcRuntime(dir, true), /CRT inconsistente/);
    fs.writeFileSync(path.join(dir, 'opus.vcxproj'), xml('MultiThreaded'));
    assert.equal(verifyGeneratedWebRtcRuntime(dir, true).length, 2);
    assert.ok(buildWebRtcCmakeConfigureArgs({ msvcStaticRuntime: true }).includes('-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded$<$<CONFIG:Debug>:Debug>'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('native early WS listener receives first hello at join and still rejects wrong room', async () => {
  const savedWs = globalThis.WebSocket;
  const hello: P2PSignalEnvelope = {
    kind: 'peer-hello', roomName: 'test-room', channelId: 'test-channel', fromPeerId: 'viewer-test',
    fromRole: 'viewer', fromPublishing: false, sentAt: 1,
  };
  class MockWS {
    static OPEN = 1; static CONNECTING = 0; static CLOSING = 2; static CLOSED = 3;
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: ((e: { code: number; reason: string }) => void) | null = null;
    constructor() {
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
        this.onmessage?.({ data: JSON.stringify({ type: 'p2p:joined' }) });
        this.onmessage?.({ data: JSON.stringify({ type: 'p2p:signal', envelope: hello }) });
        this.onmessage?.({ data: JSON.stringify({ type: 'p2p:signal', envelope: { ...hello, roomName: 'wrong-room' } }) });
      });
    }
    send() {}
    close() { this.readyState = 3; this.onclose?.({ code: 1000, reason: '' }); }
  }
  globalThis.WebSocket = MockWS as unknown as typeof WebSocket;
  const received: P2PSignalEnvelope[] = [];
  const reasons: string[] = [];
  let transport: Awaited<ReturnType<typeof connectP2PSignalingTransport>> | undefined;
  try {
    transport = await connectP2PSignalingTransport({
      roomName: 'test-room', wsEndpointUrl: 'wss://example.invalid/ws',
      bootstrap: { channelId: 'test-channel', peerId: 'host-test', peerRole: 'host',
        signalingToken: 'mock-token', signalingProvider: 'backend-ws', iceServers: [], hasTurn: false, turnNotice: null },
      onIncoming: (env) => received.push(env),
      onIngress: (_kind, reason) => reasons.push(reason),
    });
    assert.deepEqual(received, [hello]);
    assert.deepEqual(reasons, ['accepted', 'room-or-channel-mismatch']);
  } finally {
    await transport?.disconnect();
    globalThis.WebSocket = savedWs;
  }
});
