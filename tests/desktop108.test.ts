import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { formatIceServersForHelper } = require('../native/black-engine-webrtc/index.cjs');
const { NativeEngineDesktopController } = require('../electron/nativeEngineDesktopController.cjs');
const { LibDataChannelHelperBackend } = require('../electron/libdatachannelBackend.cjs');

test('ICE canonicalizes lists, ports, IPv6, credentials and transports', () => {
  assert.deepEqual(formatIceServersForHelper([
    ' STUN://Example.org:3478 ', {url:'stun:example.org:3478'},
    {urls:['turns:[::1]?transport=tcp','turn:relay:3478?transport=udp'], username:'a:b',credential:'p@/+%'},
    'turns:relay?transport=udp', 'stun:bad:65536','stun:host:0','http://host', 'stun:[::g]',
  ]), ['stun:example.org:3478','turns:a%3Ab:p%40%2F%2B%25@[::1]?transport=tcp','turn:a%3Ab:p%40%2F%2B%25@relay:3478?transport=udp']);
});
test('invalid-only ICE configuration fails before creating a process', async () => {
  const host = new LibDataChannelHelperBackend({spawnImpl:()=>assert.fail()});
  host.getProbe = () => ({available:true});
  await assert.rejects(host.start({iceServers:['invalid']}), /ICE/);
});
const base = {allowCustomBackendForTest:true, captureApi:'wgc-window', hwnd:42, fps:60, requestedBitrateMbps:12};
function setup(failures:number) {
  const actions:string[] = [];
  const controller = new NativeEngineDesktopController({backendFactory:()=>({
    async start(config:Record<string,unknown>) {
      actions.push([config.gpuPreference,config.captureApi,config.hwnd,config.fps,config.requestedBitrateMbps].join('/'));
      if (failures-- > 0) throw Object.assign(new Error('no video'), {retryGpu:'dedicated'});
      return {ok:true};
    },
    async stop(){ actions.push('stop'); },
    isRunning(){return true;}
  })});
  return {controller,actions};
}
test('one clean hardware retry with the identical window, FPS and bitrate',async()=>{
  const {controller,actions} = setup(1);
  assert.equal((await controller.startSession(base)).ok,true);
  assert.deepEqual(actions,['auto/wgc-window/42/60/12','stop','dedicated/wgc-window/42/60/12']);
  await controller.stopSession();
});
test('two failed GPUs trigger Chromium fallback without a retry loop',async()=>{
  const {controller,actions} = setup(3);
  assert.equal((await controller.startSession(base)).fallbackToChromium,true);
  assert.equal(actions.length,4);
});
test('monitor capture is never redirected to another GPU by the window retry',async()=>{
  const {controller,actions} = setup(2);
  assert.equal((await controller.startSession({...base,captureApi:'dxgi'})).fallbackToChromium,true);
  assert.equal(actions.length,2);
});
test('stop during startup cancels a pending attempt',async()=>{
  const {controller,actions} = setup(1);
  const started = controller.startSession(base);
  await controller.stopSession();
  assert.equal((await started).ok,false);
  assert.deepEqual(actions,[]);
});

test('muted Desktop viewer requests a targeted refresh only for its current track',async()=>{
  const {P2PRoomSession}=await import('../src/lib/p2pStreamEngine');
  const track={muted:true,readyState:'live'};
  const sent:Array<Record<string,unknown>>=[];
  const viewer=Object.assign(Object.create(P2PRoomSession.prototype),{
    localPlatform:'desktop-windows', bootstrap:{peerRole:'viewer',peerId:'v'},
    peers:new Map([['h',{remotePeerId:'h',remoteVideoTrack:track,pc:{connectionState:'connected'}}]]),
    transport:{send:async(e:Record<string,unknown>)=>sent.push(e)}
  });
  await viewer.requestDesktopVideoRefresh({...track});
  await viewer.requestDesktopVideoRefresh(track);
  track.muted=false;
  await viewer.requestDesktopVideoRefresh(track);
  assert.equal(sent.length,1);
  assert.equal(sent[0].reason,'video-refresh');
  assert.equal(sent[0].toPeerId,'h');
  assert.equal(sent[0].forceRestart,undefined);
});
test('connected viewers share a rate-limited keyframe without restarting audio',async()=>{
  const host=new LibDataChannelHelperBackend();
  const commands:string[]=[];
  host.isRunning=()=>true;
  host._sendCommand=(c:{cmd:string})=>{commands.push(c.cmd);return true;};
  const refresh=(fromPeerId:string)=>host.handleSignal({kind:'peer-hello',reason:'video-refresh',fromPeerId});
  await refresh('unknown');
  for(const fromPeerId of ['one','two']){
    await host.handleSignal({kind:'peer-hello',fromPeerId});
    host.peerSignaling.get(fromPeerId).peerState='connected';
    await refresh(fromPeerId);
  }
  assert.deepEqual(commands,['add_peer','request_keyframe','add_peer']);
});
