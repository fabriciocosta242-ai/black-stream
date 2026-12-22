import {getBitrateForPreset, type StreamFps, type StreamQuality, type BlackBoostConfig} from '../shared/types';

const starts = {'480p':[2,3], '720p':[4,6], '1080p':[7,12], '1440p':[14,22]};
export function nativeBaseMbps(q:StreamQuality, fps:StreamFps, config?:BlackBoostConfig) {
  const base = q !== '2160p' && (fps === 30 || fps === 60)
    ? starts[q][fps === 60 ? 1 : 0] : Math.max(2, Math.round(getBitrateForPreset(q,fps)/1e6));
  return config?.mode === 'custom' && Number.isFinite(config.customMaxMbps)
    ? Math.max(1.5,Math.min(base, config.customMaxMbps)) : base;
}

type Peer = Record<string,unknown>;
type Sample = {count:number;units:number};
const half = (n:number) => Math.round(n*2)/2;

// One hardware encode is shared. Use the worst recent interval across
// connected peers, never the sum of their loss or local frame drops.
export class DesktopNativeRate {
  private samples = new Map<string,Sample>();
  private healthySince:number|null = null;
  private bad = 0;
  private lastChange = -Infinity;
  private lastPoll = -Infinity;
  private membership = '';
  private ceiling = 0;
  private target = 0;
  private lastWrite = -Infinity;

  sample(peers:Peer[], now:number, base:number, applied:number|null, config:BlackBoostConfig,
         manual:number|null, viewerCount:number, canIncrease:boolean) {
    const active = peers.filter(p => p.state === 'connected' && typeof p.peerId === 'string');
    const ids = JSON.stringify(active.map(p=>p.peerId).sort());
    const changed = ids !== this.membership || now-this.lastPoll > 6500;
    this.membership = ids;
    this.lastPoll = now;
    const next = new Map<string,Sample>();
    let worst:number|null = null;
    let reporting = 0;
    for (const p of active) {
      const id = p.peerId as string;
      const {videoReports:count,videoLossUnits:units,videoReportAgeMs:age} = p;
      if (typeof count !== 'number' || typeof units !== 'number' || typeof age !== 'number' ||
          !Number.isSafeInteger(count) || count <= 0 || !Number.isSafeInteger(units) ||
          units < 0 || units > count*255 || !(age>=0 && age<=4000)) continue;
      next.set(id,{count,units});
      const old = this.samples.get(id);
      if (!old || count <= old.count || units < old.units || changed) continue;
      const loss = (units-old.units)/(256*(count-old.count));
      if (loss > 255/256) continue;
      reporting++;
      worst = Math.max(worst ?? 0,loss);
    }
    this.samples = next;
    const viewers = Math.max(viewerCount,active.length);
    const complete = viewers>0 && reporting===viewers;
    // Optional high-detail mode probes above base only for a single healthy peer.
    const ceiling = config.mode==='high' && viewers===1 ? half(base*4/3) : base;
    const floor = Math.max(1.5,half(base/2));
    if (!this.target || manual!==null || !viewers) this.target = base;
    if (changed || this.ceiling!==ceiling || manual!==null) {
      this.bad = 0;
      this.healthySince = null;
      this.target = Math.min(this.target,ceiling);
    }
    this.ceiling = ceiling;
    const lossAlarm = worst!==null && worst>=0.03;
    this.bad = lossAlarm ? this.bad+1 : 0;
    if (!complete || worst===null || worst>0.005 || !canIncrease || manual!==null) this.healthySince = null;
    else this.healthySince ??= now;
    if (manual===null && now-this.lastChange>=4000) {
      if (worst!==null && (worst>=0.08 || this.bad>=2)) {
        this.target = Math.max(floor,half(this.target*(worst>=0.08 ? 0.75 : 0.85)));
        this.bad=0;
        this.lastChange=now;
      } else if (this.healthySince!==null && this.target<ceiling &&
                 now-this.healthySince >= (this.target<base ? 10000 : 20000)) {
        this.target = Math.min(ceiling, this.target+0.5);
        this.healthySince=now;
        this.lastChange=now;
      }
    }
    const desired = manual ?? this.target;
    const write = manual===null && applied!==null && Math.abs(applied-desired)>=0.25 &&
                  now-this.lastWrite>=4000;
    if (write) this.lastWrite=now;
    return {effectiveTargetMbps:desired, write, worst, reporting, viewers, complete};
  }
}
