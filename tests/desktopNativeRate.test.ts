import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DesktopNativeRate,nativeBaseMbps} from '../src/lib/desktopNativeRate';
import {getBitrateForPreset} from '../src/shared/types';

const config={mode:'balanced',customMaxMbps:20} as const;
function simulation(mode:'high'|'balanced'='balanced'){
  const control=new DesktopNativeRate();
  let t=0, rate=12;
  const sums=[0,0];
  return (loss:number,other?:number,manual:number|null=null,age=100,ready=true)=>{
    t+=2000;
    const peers=(other===undefined?[loss]:[loss,other]).map((units,i)=>({
      peerId:String(i),state:'connected',videoReports:t/2000,
      videoLossUnits:sums[i]+=units,videoReportAgeMs:age
    }));
    const result=control.sample(peers,t,12,rate,{...config,mode},manual,peers.length,ready);
    if(result.write)rate=result.effectiveTargetMbps;
    return result;
  };
}
test('native 1080p60 starts at 12 and preserves the Web preset and custom cap',()=>{
  assert.equal(nativeBaseMbps('1080p',60),12);
  assert.equal(getBitrateForPreset('1080p',60),9e6);
  assert.equal(nativeBaseMbps('1080p',60,{mode:'custom',customMaxMbps:8}),8);
  assert.equal(nativeBaseMbps('720p',60),6);
  assert.equal(nativeBaseMbps('1440p',60),22);
});
test('one lossy receiver reduces shared rate, no instantaneous rebound',()=>{
  const step=simulation();
  step(0,0);
  assert.equal(step(0,32).effectiveTargetMbps,9);
  for(let i=0;i<5;i++)assert.equal(step(0,0).effectiveTargetMbps,9);
  assert.equal(step(0,0).effectiveTargetMbps,9.5);
});
test('moderate isolated loss and stale reports do not trigger backoff',()=>{
  const step=simulation();
  step(0);step(12);step(0);
  assert.equal(step(12).write,false);
  assert.equal(step(80,undefined,null,5000).worst,null);
  step(12);step(12);
  assert.equal(step(12).effectiveTargetMbps,10);
});
test('manual rate stays fixed under pressure',()=>{
  const step=simulation();
  for(let i=0;i<12;i++){
    const out=step(70,20,30);
    assert.equal(out.effectiveTargetMbps,30);
    assert.equal(out.write,false);
  }
});
test('sustained losses reach floor and no feedback cannot raise it',()=>{
  const step=simulation();
  for(let i=0;i<12;i++)step(50);
  for(let i=0;i<10;i++)assert.equal(step(0,undefined,null,9000).effectiveTargetMbps,6);
});
test('high mode requires healthy delivery and retreats to base on second viewer',()=>{
  const step=simulation('high');
  for(let i=0;i<15;i++)assert.equal(step(0,undefined,null,100,false).effectiveTargetMbps,12);
  for(let i=0;i<10;i++)step(0);
  assert.equal(step(0).effectiveTargetMbps,12.5);
  assert.equal(step(0,0).effectiveTargetMbps,12);
});
test('identical feedback cannot be counted twice',()=>{
  const c=new DesktopNativeRate();
  const poll=(n:number,t:number)=>c.sample([{peerId:'a',state:'connected',videoReports:n,videoLossUnits:10*n,videoReportAgeMs:1}],t,12,12,config,null,1,true);
  poll(1,0);poll(2,2000);
  assert.equal(poll(2,4000).worst,null);
  assert.equal(poll(2,6000).write,false);
});
