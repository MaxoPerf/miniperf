import type {BenchRow} from './harness.js';

export interface Summary{rows:BenchRow[]}
export interface CompareRow{suite:string;caseId:string;reason:string}

/** Absolute floors: a previously-zero metric only regresses past them (no division by zero); p95OverheadMs also needs a rise larger than its floor. */
const zeroBaseFloor={costUsd:0.01,p95OverheadMs:50};

const key=(r:{suite:string;caseId:string})=>r.suite+'/'+r.caseId;

function worse(metric:'costUsd'|'p95OverheadMs',base:number,head:number,maxPct:number):string|undefined{
  if(!(head>base))return undefined;
  if(base===0)return head>zeroBaseFloor[metric]?metric+' 0 -> '+head+' (floor '+zeroBaseFloor[metric]+')':undefined;
  if(metric==='p95OverheadMs'&&head-base<=zeroBaseFloor.p95OverheadMs)return undefined; // sub-50 ms movement is scheduler jitter, not a regression
  const pct=(head-base)/base*100;
  return pct>maxPct?metric+' '+base+' -> '+head+' (+'+pct.toFixed(1)+'% > '+maxPct+'%)':undefined;
}

/**
 * Pure diff of two summary.json files. Regressions: case disappeared, `pass` got worse (true -> false or
 * true -> null; null -> null is unchanged), costUsd / p95OverheadMs grew past maxPct. New head cases never regress.
 */
export function compareSummaries(base:Summary,head:Summary,maxPct:number):{regressions:CompareRow[];newCases:CompareRow[]}{
  const heads=new Map(head.rows.map(r=>[key(r),r]));
  const bases=new Set(base.rows.map(key));
  const regressions:CompareRow[]=[];
  for(const b of base.rows){
    const h=heads.get(key(b));
    const add=(reason:string)=>regressions.push({suite:b.suite,caseId:b.caseId,reason});
    if(!h){add('case disappeared from head');continue;}
    if(b.pass===true&&h.pass!==true)add('pass true -> '+(h.pass===null?'null (untested)':'false'));
    for(const m of ['costUsd','p95OverheadMs'] as const){const w=worse(m,b[m],h[m],maxPct);if(w)add(w);}
  }
  const newCases=head.rows.filter(r=>!bases.has(key(r))).map(r=>({suite:r.suite,caseId:r.caseId,reason:'new case'}));
  return {regressions,newCases};
}
