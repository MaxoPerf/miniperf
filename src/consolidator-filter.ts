import {omittedReplayConnect} from './executors/jtl-label-order.js';
import {replayGauge, type ReplayGauge} from './replay-concurrency.js';
import type {SampleEvent} from '@maxoperf/miniperf-sdk';
import {builtinClasses} from './builtin-modules.js';
import {durationMs, isObject, mapping} from './plan.js';

type Grams = {counts: Map<string,number>; norm: number};

function grams(value:string, size:number): Grams {
  const chars = Array.from('-' + value.replace(/[^\p{L}\p{N}_, ]/gu,'') + '-');
  while (chars.length < size) chars.push('-');
  const counts = new Map<string,number>();
  for (let i=0; i<=chars.length-size; i++) {
    const gram=chars.slice(i,i+size).join('');
    counts.set(gram,(counts.get(gram) ?? 0)+1);
  }
  return {counts,norm:Math.sqrt([...counts.values()].reduce((sum,n)=>sum+n*n,0))};
}

// The comparison uses Unicode characters, including astral characters, as single edit operations.
function similarity(left:string,right:string): number {
  const a=Array.from(left), b=Array.from(right);
  let prev=Array.from({length:b.length+1},(_,i)=>i);
  for (let i=0;i<a.length;i++) {
    const row=[i+1];
    for (let j=0;j<b.length;j++) row.push(Math.min(row[j]!+1,prev[j+1]!+1,prev[j]!+Number(a[i]!==b[j])));
    prev=row;
  }
  return 1-prev[b.length]!/Math.max(a.length,b.length,1);
}

class ReaderLabels {
  private readonly known = new Map<string,string>();
  private readonly indexes = new Map<number,Map<string,Map<string,number>>>();
  private readonly norms = new Map<number,Map<string,number>>();

  fold(label:string, limit:number):string {
    const key=label.toLowerCase(), size=this.known.size;
    if (!limit || this.known.has(key)) return label;
    const vectors=[3,2].map(n=>[n,grams(key,n)] as const);
    if (size >= limit/4) {
      const threshold=1-(size/limit)**2;
      for (const [n,vector] of vectors) {
        const scores=new Map<string,number>();
        for (const [gram,count] of vector.counts) {
          for (const [other,hits] of this.indexes.get(n)?.get(gram) ?? []) {
            scores.set(other,(scores.get(other) ?? 0)+count*hits);
          }
        }
        if (!scores.size) continue;
        const norms=this.norms.get(n)!;
        const nearest=[...scores].map(([other,score])=>({other,score:score/(vector.norm*norms.get(other)!)}))
          .sort((a,b)=>b.score-a.score).slice(0,50)
          .map(({other})=>({other,score:similarity(other,key)})).sort((a,b)=>b.score-a.score)[0]!;
        if(nearest.score>=threshold) return this.known.get(nearest.other)!;
        break;
      }
      if (size>=limit) return this.known.values().next().value!;
    }
    this.known.set(key,label);
    for(const [n,vector] of vectors) {
      const index=this.indexes.get(n) ?? new Map<string,Map<string,number>>();
      const norms=this.norms.get(n) ?? new Map<string,number>();
      this.indexes.set(n,index); this.norms.set(n,norms); norms.set(key,vector.norm);
      for(const [gram,count] of vector.counts) {
        const matches=index.get(gram) ?? new Map<string,number>();
        matches.set(key,count); index.set(gram,matches);
      }
    }
    return label;
  }
}

function activeModule(config:Record<string,unknown>) {
  const settings=mapping(config.settings,'settings'), name=settings.aggregator ?? 'consolidator';
  if(typeof name!=='string') return;
  const modules=mapping(config.modules,'modules'), spec=mapping(modules[name],name);
  const identity=spec.class ?? name;
  return typeof identity==='string' && (builtinClasses[identity] ?? identity)==='consolidator' ? spec : undefined;
}

export function rampDuration(config:Record<string,unknown>):number {
  if (!isObject(config.settings) || !config.settings['ramp-up-exclude'] || !activeModule(config)) return 0;
  const executions=Array.isArray(config.execution)?config.execution:[config.execution];
  return executions.reduce((max,e)=>isObject(e)?Math.max(max,durationMs(e['ramp-up'])):max,0);
}

function labelSettings(config:Record<string,unknown>) {
  const spec=activeModule(config);
  if (!spec) return;
  const configuredPrefixes=spec['ignore-labels'] === undefined ? ['ignore'] : spec['ignore-labels'];
  const prefixes=typeof configuredPrefixes==='string' ? Array.from(configuredPrefixes) : configuredPrefixes;
  if (!Array.isArray(prefixes) || prefixes.some(value=>typeof value!=='string')) throw new TypeError('ignore-labels requires a list of string prefixes');
  const configured=spec['generalize-labels'] === undefined ? 500 : spec['generalize-labels'];
  const limit=configured===null || typeof configured==='boolean' ? Number(configured) : configured;
  if (typeof limit!=='number' || !Number.isFinite(limit)) throw new TypeError('generalize-labels requires a numeric limit');
  return {limit,includes:(label:string)=>!prefixes.some(prefix=>label.startsWith(prefix))};
}

export function orderedJtlLabels(config:Record<string,unknown>) {
  const settings=labelSettings(config);
  return settings && settings.limit>0 ? settings.includes : undefined;
}

export function consolidatedLabels(config:Record<string,unknown>): (event:SampleEvent)=>SampleEvent|undefined {
  const settings=labelSettings(config);
  if(!settings) return event=>event;
  const {includes,limit}=settings;
  const readers=new Map<string,ReaderLabels>();
  return event=>{
    if ((event.kind!=='observation' && event.kind!=='replay-unclassified') || event.sampleKind!=='transaction' || typeof event.label!=='string') return event;
    const raw=event.label;
    if (!includes(raw)) return;
    const label=raw || '[empty]';
    if (limit<=0) return rename(event,label);
    const key=JSON.stringify([event.executor,event.scenarioId,(event as SampleEvent & {[replayGauge]?:ReplayGauge})[replayGauge]?.source]);
    let reader=readers.get(key);
    if(!reader) {reader=new ReaderLabels();readers.set(key,reader);}
    const folded=reader.fold(label,limit);
    return rename(event,folded);
  };
}

function rename(event:SampleEvent,label:string):SampleEvent {
  if(label===event.label) return event;
  const renamed={...event,label};
  if(omittedReplayConnect.has(event)) omittedReplayConnect.add(renamed);
  return renamed;
}
