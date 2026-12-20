import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dirname,join,basename} from 'node:path';
import {parse} from 'yaml';
import type {RecordedResponse} from '../converters/record-har.js';
import type {Page} from 'playwright-core';
import {captureStepScreenshot,compareToBaseline,type BaselineStore,type DiffReportEntry} from './baseline-diff.js';

export type {RecordedResponse} from '../converters/record-har.js';
/** Frozen wall clock for every deterministic run. */
export const FROZEN_TIME=Date.UTC(2026,0,1);

/** Shared by the CLI, the engine and the browser: one object per `run --deterministic`. */
export interface DeterministicRun {
  /** Stable per frozen project: a hash of the project file. */
  seed:string;
  /** Absent when the project has no recordedResponses block: the network stays live. */
  recordedResponses?:RecordedResponse[];
  baseline?:{name:string;store:BaselineStore;update:boolean};
  /** Screenshot and network drift, in step order. */
  report:DiffReportEntry[];
  /** Reasons the run must fail. */
  failures:string[];
  /** Responses served from the manifest, as method, url, status and body digest. */
  served:{method:string;url:string;status:number;sha256:string}[];
}

export function newDeterministicRun(seed:string,recordedResponses?:RecordedResponse[],baseline?:DeterministicRun['baseline']):DeterministicRun {
  return {seed,recordedResponses,baseline,report:[],failures:[],served:[]};
}

/** Reads every scenario's sidecar manifest, checking its digest. Undefined when no scenario has one. */
export async function loadRecordedResponses(file:string,text:string):Promise<RecordedResponse[]|undefined> {
  const project=parse(text) as {scenarios?:Record<string,{recordedResponses?:{sha256?:string}}>}|null;
  const blocks=Object.values(project?.scenarios??{}).map(s=>s?.recordedResponses).filter(Boolean);
  if(!blocks.length) return undefined;
  const sidecar=join(dirname(file),basename(file).replace(/\.ya?ml$/,'')+'.recordedResponses.json');
  let manifest:RecordedResponse[];
  try {manifest=JSON.parse(await readFile(sidecar,'utf8'));}
  catch {throw Error('Cannot read the recorded responses at '+sidecar+'. Record the project again.');}
  const sha256=createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  if(!blocks.some(block=>block!.sha256===sha256))
    throw Error('The recorded responses at '+sidecar+' do not match the project. Record the project again.');
  return manifest;
}

export const seedFor=(text:string)=>createHash('sha256').update(text).digest('hex');

/** Answers a browser request from the manifest. The first entry for a method and URL wins. */
export function recordedAnswer(run:DeterministicRun,method:string,url:string) {
  const key=method.toUpperCase()+' '+url;
  const hit=run.recordedResponses?.find(r=>r.method.toUpperCase()+' '+r.url===key);
  if(!hit){run.failures.push('No recorded response for '+key);return undefined;}
  const body=Buffer.from(hit.body,'base64');
  run.served.push({method:hit.method,url:hit.url,status:hit.status,sha256:createHash('sha256').update(body).digest('hex')});
  return {status:hit.status,headers:hit.headers,body};
}

/** Page script: a seeded Math.random, crypto.randomUUID and crypto.getRandomValues. */
export function randomScript(seed:string):string {
  return `(${(s:number)=>{
    let a=s>>>0;
    const next=()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};
    Math.random=next;
    const byte=()=>Math.floor(next()*256);
    if(typeof crypto==='object'&&crypto){
      Object.defineProperty(crypto,'getRandomValues',{configurable:true,value:(array:Uint8Array)=>{
        const view=new Uint8Array(array.buffer,array.byteOffset,array.byteLength);
        for(let i=0;i<view.length;i++)view[i]=byte();
        return array;
      }});
      Object.defineProperty(crypto,'randomUUID',{configurable:true,value:()=>{
        const b=Array.from({length:16},byte);
        b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
        const h=b.map(x=>x.toString(16).padStart(2,'0')).join('');
        return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
      }});
    }
  }})(${parseInt(seed.slice(0,8),16)})`;
}

/** Freezes the clock and seeds randomness for the whole context, open tabs included. */
export async function installDeterminism(context:import('playwright-core').BrowserContext,run:DeterministicRun) {
  await context.clock.setFixedTime(FROZEN_TIME);
  const script=randomScript(run.seed);
  await context.addInitScript(script);
  // addInitScript does not reach tabs that are already open (same split as blockServiceWorkers).
  await Promise.all(context.pages().map(tab=>tab.addInitScript(script)));
}

/** After a step: wait out busy markers, screenshot and compare or write the baseline. */
export async function afterStep(run:DeterministicRun,page:Page,scenario:string,step:number,limit:number,ignore:string[]=[]) {
  await settleMarkers(page,limit);
  const baseline=run.baseline;
  if(!baseline) return;
  const png=await captureStepScreenshot(page,ignore,limit);
  const id=scenario+'-'+step;
  const previous=baseline.update?undefined:await baseline.store.read(id);
  if(previous===undefined){await baseline.store.write(id,png);return;}
  const result=compareToBaseline(previous,png);
  if('failure' in result){run.failures.push(scenario+': step '+step+' '+result.failure);return;}
  if(result.changedRatio>0)run.report.push({scenario,step,...result});
}

const BUSY='[aria-busy="true"],[data-skeleton],.skeleton';
/** Bounded by the step timeout; a marker that never clears fails the run naming the selector. */
export async function settleMarkers(page:Page,limit:number) {
  try {await page.waitForSelector(BUSY,{state:'detached',timeout:Math.max(1,limit)});}
  catch(error) {
    if(error instanceof Error&&error.name==='TimeoutError')
      throw Error('Page did not settle: '+BUSY+' is still present after '+limit+' ms');
    throw error;
  }
}

/** After the run: compare or write the digests of the responses served, naming a changed request. */
export async function finishRun(run:DeterministicRun) {
  const baseline=run.baseline;
  if(!baseline||!run.recordedResponses) return;
  const current=Buffer.from(JSON.stringify(run.served));
  const previous=baseline.update?undefined:await baseline.store.read('network.json');
  if(previous===undefined){await baseline.store.write('network.json',current);return;}
  const before=new Map((JSON.parse(previous.toString()) as DeterministicRun['served']).map(r=>[r.method+' '+r.url,r.sha256]));
  for(const r of run.served){
    const was=before.get(r.method+' '+r.url);
    if(was!==undefined&&was!==r.sha256)run.failures.push('Recorded response changed: '+r.method+' '+r.url);
  }
}
