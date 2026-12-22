import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopDecodeGuard, MiniTabSelection } from '../src/lib/desktopVideoRecovery';

test('no refresh on silence, missing telemetry, counter reset or normal decoding',()=>{
  const guard = new DesktopDecodeGuard();
  for (const [i,n] of [1,1,20,21,0,0,null,10].entries())
    assert.equal(guard.sample(n,n,i*4000),false);
});
test('decode stall requests two keyframes at most until progress resumes',()=>{
  const guard = new DesktopDecodeGuard();
  const result = [0,1,3,4,6,10,11,14].map(t=>guard.sample(t*60,t>=11?10:0,t*1000));
  assert.deepEqual(result,[false,false,true,false,true,false,false,true]);
});
test('cached Watch response cannot undo Player click, later commands still apply',()=>{
  const tabs = new MiniTabSelection();
  tabs.select('player',0);
  assert.equal(tabs.accept('watch',10),false);
  assert.equal(tabs.accept('player',40),true);
  assert.equal(tabs.accept('watch',70),true);
  tabs.select('broadcast',100);
  tabs.select('player',200);
  assert.equal(tabs.accept('broadcast',300),false);
  assert.equal(tabs.accept('watch',1800),true);
});
test('refresh stays on current enabled desktop track, no ICE restart',async()=>{
  const {P2PRoomSession}=await import('../src/lib/p2pStreamEngine');
  const track={enabled:true,muted:false,readyState:'live'};
  const sent:Array<Record<string,unknown>>=[];
  const viewer=Object.assign(Object.create(P2PRoomSession.prototype),{
    localPlatform:'desktop-windows', bootstrap:{peerRole:'viewer',peerId:'v'},
    peers:new Map([['h',{remotePeerId:'h',remoteVideoTrack:track,pc:{connectionState:'connected'}}]]),
    transport:{send:async(e:Record<string,unknown>)=>sent.push(e)}
  });
  await viewer.requestDesktopVideoRefresh({...track},'decode-stall');
  await viewer.requestDesktopVideoRefresh(track,'decode-stall');
  track.enabled=false;
  await viewer.requestDesktopVideoRefresh(track,'decode-stall');
  viewer.localPlatform='web';
  track.enabled=true;
  await viewer.requestDesktopVideoRefresh(track,'decode-stall');
  assert.deepEqual(sent.map(e=>[e.reason,e.toPeerId,e.forceRestart]),[['video-refresh','h',undefined]]);
});
