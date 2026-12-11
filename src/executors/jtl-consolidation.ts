import {durationMs} from '../plan.js';
import {defaultPercentiles,histogramPercentiles} from '../consolidator-percentiles.js';
import {transactionHistogramBin} from '../hdr.js';

export const jtlReportSecond=Symbol('external CSV JTL report second');
export function reportSecond(sample:{timestampMs:number;[jtlReportSecond]?:number}):number {
  return sample[jtlReportSecond] ?? Math.floor(sample.timestampMs/1000);
}
type Histogram=Record<number,number>;

/** The native reader drains sorted seconds after reading each batch, then the listener drains its own buffer. */
export class JtlConsolidation {
  private floor=0;
  private readonly pending=new Map<number,Histogram>();
  private readonly released=new Set<number>();
  private readonly cumulative:Histogram={};
  private readonly minimum:number;
  private readonly maximum:number;
  private readonly percentile:number|undefined;
  private readonly multiplier:number;
  constructor(settings:Record<string,unknown>) {
    this.minimum=durationMs(settings['min-buffer-len']??2)/1000;
    this.maximum=settings['max-buffer-len']===undefined ? Infinity : durationMs(settings['max-buffer-len'])/1000;
    const levels=settings.percentiles ?? defaultPercentiles;
    const choice=settings['buffer-scale-choice']??0.5;
    const multiplier=settings['buffer-multiplier']??2;
    if(!Array.isArray(levels) || levels.some(x=>typeof x!=='number'||!Number.isFinite(x)||x<0||x>100) ||
       typeof choice!=='number'||!Number.isFinite(choice)||typeof multiplier!=='number'||!Number.isFinite(multiplier)||multiplier<0)
      throw Error('Invalid JTL consolidation buffer settings');
    this.multiplier=multiplier;
    const sorted=[...new Set<number>(levels)].sort((a,b)=>a-b);
    let nearest=Infinity;
    for(const [index,level] of sorted.entries()) {
      const distance=Math.abs(choice-index/Math.max(1,sorted.length-1));
      if(distance<nearest) {nearest=distance;this.percentile=level;}
    }
  }
  observe(ms:number,elapsed:number):number {
    const second=Math.max(this.floor,Math.floor(ms/1000));
    const histogram=this.pending.get(second)??{};
    const bin=transactionHistogramBin(elapsed);
    histogram[bin]=(histogram[bin]??0)+1;
    this.pending.set(second,histogram);
    return second;
  }
  get releasedBefore():number {return this.floor;}
  endBatch(final:boolean):number|undefined {
    let delay=2;
    if(this.percentile!==undefined && Object.keys(this.cumulative).length) {
      const current=histogramPercentiles(this.cumulative,[this.percentile])[this.percentile]!*this.multiplier;
      const nearest=current%1===0.5 ? Math.floor(current)+(Math.floor(current)%2) : Math.round(current);
      delay=Math.min(this.maximum,Math.max(this.minimum,nearest));
    }
    const seconds=[...this.pending.keys()].sort((a,b)=>a-b);
    for(const second of seconds) {
      if(!final && seconds.at(-1)!-second<delay) break;
      for(const [bin,count] of Object.entries(this.pending.get(second)!)) this.cumulative[+bin]=(this.cumulative[+bin]??0)+count;
      this.pending.delete(second);
      this.floor=second+1;
      this.released.add(second);
    }
    const ready=[...this.released].sort((a,b)=>a-b);
    let cutoff:number|undefined;
    for(const second of ready) {
      if(!final && ready.at(-1)!-second<2) break;
      this.released.delete(second);
      cutoff=(second+1)*1000;
    }
    return cutoff;
  }
}
