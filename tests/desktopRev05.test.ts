import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { MiniBlackFrameScheduler } from '../src/lib/miniBlackFrameScheduler';
const { LibDataChannelHelperBackend } = createRequire(import.meta.url)('../electron/libdatachannelBackend.cjs');

async function setup(ids = ['viewer']) {
  const host = new LibDataChannelHelperBackend();
  const commands: Array<{cmd:string,peerId?:string}> = [];
  host.isRunning = () => true;
  host._sendCommand = (c: {cmd:string}) => { commands.push(c); return true; };
  const answer = (fromPeerId: string) =>
    host.handleSignal({kind:'answer', fromPeerId, sdp:{sdp:'mock'}});
  for (const fromPeerId of ids) {
    await host.handleSignal({kind:'peer-hello', fromPeerId});
    await answer(fromPeerId);
  }
  commands.length = 0;
  const start = host.peerSignaling.get(ids[0]).answerAt;
  return {host, commands, start, answer};
}
const stalled = {peerId:'viewer', state:'connecting', iceState:'checking',
  remoteDescriptionApplied:true, framesSent:0};
const connected = {...stalled, state:'connected', iceState:'completed'};

test('reoffers once for a stalled answer without replacing a healthy viewer', async () => {
  const {host, commands, start, answer} = await setup(['viewer','other']);
  const stats = {peers:[stalled,{...connected,peerId:'other',framesSent:7}]};
  host._checkNativeDelivery(stats,start+9999);
  assert.equal(commands.length,0);
  host._checkNativeDelivery(stats,start+10001);
  await answer('viewer');
  host._checkNativeDelivery(stats,start+30000);
  assert.deepEqual(commands.map(c=>[c.cmd,c.peerId]),[['remove_peer','viewer'],['add_peer','viewer'],['remote_sdp','viewer']]);
});
test('no restart for unconfirmed, removed, or established ICE peers', async () => {
  const {host,commands,start} = await setup();
  for (const p of [{...stalled,remoteDescriptionApplied:false}, {...stalled,iceState:'completed'}, stalled]) {
    host._checkNativeDelivery({peers:[p]}, start+12000);
  }
  assert.equal(commands.length,0);
  await host.removePeer('viewer');
  host._checkNativeDelivery({peers:[stalled]},start+40000);
  assert.deepEqual(commands.map(c=>c.cmd),['remove_peer']);
});
test('stalled video gets at most two shared keyframe requests per stall', async () => {
  const {host,commands,start} = await setup(['viewer','other']);
  for (let n=0;n<6;n++) {
    host._checkNativeDelivery({encodedFrames:n*100, peers:[connected,{...connected,peerId:'other'}]},start+n*5000);
  }
  assert.deepEqual(commands.map(c=>c.cmd),['request_keyframe','request_keyframe']);
});
test('idle encoder and advancing streams do not trigger requests', async () => {
  const {host,commands,start} = await setup();
  for(let i=0;i<5;i++) {
    const framesSent=Math.min(2,i);
    host._checkNativeDelivery({encodedFrames:framesSent, peers:[{...connected,framesSent}]},start+5000*i);
  }
  assert.equal(commands.length,0);
});
test('duplicate Mini Tela ACK leaves newer frames in flight', () => {
  const s = new MiniBlackFrameScheduler({requireAck:true,maxInFlight:1,now:()=>100});
  Object.assign(s,{inFlightAcks:[{seq:2,sentAt:99}]});
  s.ackFrame(1);
  assert.equal(s.isAwaitingAck(),true);
  s.ackFrame(2);
  assert.equal(s.isAwaitingAck(),false);
});
test('encoder recovery is shared, bounded, and skips idle or disconnected input',async()=>{
  const {host,commands,start} = await setup(['viewer','other']);
  const peers=[connected,{...connected,peerId:'other'}];
  const sample=(t:number,fresh:number,encoded=100,live=true)=>host._checkNativeDelivery({
    freshFramesSubmitted:fresh,encodedFrames:encoded,peers:live?peers:[]
  },start+t*1000);
  sample(0,10); sample(4,10); sample(5,11);
  assert.equal(commands.length,0);
  sample(7,30); sample(10,40); sample(13,60);
  assert.deepEqual(commands.map(c=>c.cmd),['request_keyframe','request_keyframe']);
  sample(14,80,110); sample(18,90,110,false); sample(22,100,110);
  assert.equal(commands.length,2);
  sample(26,120,110);
  assert.equal(commands.length,3);
});
