import {maskImage} from './browser-control-pixels.js';
import {z} from 'zod';
import {evaluatePage,type Predicate} from './predicate.js';
import {isDeepStrictEqual} from 'node:util';
import {controlDecision,decisionFailure} from './runtime.js';
import type {ApiRuntimeProvider,ApiRuntimeReceipt} from './api-runtime.js';

const dimension=z.int().min(1).max(2048),coordinate=z.int().min(0).max(2048);
export const pageEvidence=z.strictObject({
  schemaVersion:z.literal(2),observationId:z.string().min(1).max(64),mode:z.literal('decide'),
  viewport:z.strictObject({width:dimension,height:dimension}),
  elements:z.array(z.strictObject({ref:z.string().regex(/^e-[1-9][0-9]?$/),role:z.enum([
    'button','link','img','heading','text','listitem','article','region','generic','textbox','combobox'
  ]),name:z.string().max(128),
    bounds:z.tuple([coordinate,coordinate,dimension,dimension]),clickable:z.boolean(),editable:z.boolean()})).max(96)
    .refine(rows=>Buffer.byteLength(JSON.stringify(rows))<=10240),
  maskBounds:z.array(z.tuple([z.number(),z.number(),z.number().nonnegative(),z.number().nonnegative()])).max(128).optional(),
  predicateComplete:z.boolean().optional(),predicateText:z.string().max(65536).optional(),
  predicateElements:z.array(z.strictObject({role:z.string().max(64),name:z.string().max(128)})).max(10000).optional(),
  predicateNodes:z.array(z.strictObject({role:z.string().max(64),name:z.string().max(128),shown:z.boolean(),text:z.string().max(512).optional(),
    disabled:z.literal(true).optional(),checked:z.boolean().optional(),value:z.string().max(512).optional()})).max(10000).optional(),
  predicateUrl:z.string().max(2000).optional(),predicateTitle:z.string().max(400).optional(),pngBase64:z.string().max(2796204),labels:z.array(z.string().max(64)).optional()
});

// Native adapters capture and mask pixels in the browser. Reject unexpected
// metadata, changed labels and dimension mismatches before model dispatch.
export async function evaluatePageControl(node:{question:string;labels?:string[]},
    evidence:z.infer<typeof pageEvidence>,observationId:string,
    decide:NonNullable<ApiRuntimeProvider['decideControl']>,options:{
      budget:{remaining:number};secrets:readonly string[];timeoutMs:number;signal:AbortSignal
    }):Promise<ApiRuntimeReceipt>{
  const {viewport,elements,pngBase64}=evidence;
  const labels=node.labels?.slice();
  const png=Buffer.from(pngBase64,'base64');
  if(png.length<33||png.length>2097152||png.toString('base64')!==pngBase64||
    png.readUInt32BE(16)!==viewport.width||png.readUInt32BE(20)!==viewport.height||
    evidence.observationId!==observationId||!isDeepStrictEqual(labels,evidence.labels)||
    options.secrets.some(value=>value&&(node.question.includes(value)||labels?.some(label=>label.includes(value))||elements.some(el=>el.name.includes(value))))||
    elements.some(({ref,bounds:[x,y,w,h]},i)=>ref!=='e-'+(i+1)||x+w>viewport.width||y+h>viewport.height))
    throw Error('Invalid browser evidence');
  const {maskBounds,predicateComplete:_,predicateText:__,predicateElements:___,predicateNodes:____,predicateUrl:_____,predicateTitle:______,...observation}=structuredClone(evidence);
  observation.pngBase64=maskImage(pngBase64,{viewport,masks:maskBounds??[]}).toString('base64');
  if(options.budget.remaining<1||options.timeoutMs<1)throw Error('Decision unavailable');
  const signal=AbortSignal.any([options.signal,AbortSignal.timeout(options.timeoutMs)]);
  signal.throwIfAborted();
  const began=performance.now();
  let cancel!:()=>void;
  const interrupted=new Promise<never>((_,reject)=>{cancel=()=>reject(signal.reason);});
  signal.addEventListener('abort',cancel,{once:true});
  options.budget.remaining--;
  const timing=()=>({decisions:1 as const,observationId,aiMs:Math.round(performance.now()-began)});
  try{
    const reply=controlDecision.safeParse(await Promise.race([decide(node.question,observation,signal),interrupted]));
    signal.throwIfAborted();
    if(!reply.success||reply.data.observationId!==observationId||
      (labels?typeof reply.data.value!=='string'||!labels.includes(reply.data.value):typeof reply.data.value!=='boolean'))
      return {...timing(),outcome:'operational_failure',reasonCode:'RUNTIME_AI_DECISION_INVALID'};
    return {...timing(),outcome:'passed',reasonCode:'decided',value:reply.data.value};
  }catch(error){
    return {...timing(),outcome:'operational_failure',reasonCode:options.signal.aborted?'RUNTIME_AI_CANCELLED':
      signal.aborted?'RUNTIME_AI_TIMEOUT':
      decisionFailure(error).message};
  }finally{signal.removeEventListener('abort',cancel);}
}

// The page content is read in the isolated browser world and stays on this machine.
// The adapter verifies the same snapshot again on ack.
export async function evaluateCompiledPageControl(node:{question:string;labels?:string[]},
    evidence:z.infer<typeof pageEvidence>,observationId:string,predicate:Predicate,options:{
      budget:{remaining:number};secrets:readonly string[];timeoutMs:number;signal:AbortSignal
    }):Promise<ApiRuntimeReceipt>{
  try {
    options.signal.throwIfAborted();
    const {viewport,elements,pngBase64,predicateComplete:complete,predicateText:text,predicateElements:named,predicateNodes:nodes,predicateUrl:url,predicateTitle:title}=evidence, png=Buffer.from(pngBase64,'base64');
    if(options.timeoutMs<1 || complete===undefined || text===undefined || !named || evidence.observationId!==observationId ||
      !isDeepStrictEqual(node.labels,evidence.labels) || evidence.maskBounds?.length ||
      png.length<33 || png.length>2097152 || png.toString('base64')!==pngBase64 ||
      png.readUInt32BE(16)!==viewport.width || png.readUInt32BE(20)!==viewport.height ||
      options.secrets.some(value=>value&&(node.question.includes(value)||node.labels?.some(label=>label.includes(value)))) ||
      elements.some(({ref,bounds:[x,y,w,h]},i)=>ref!=='e-'+(i+1)||x+w>viewport.width||y+h>viewport.height)) throw Error('Incomplete browser evidence');
    const value=evaluatePage(predicate,{complete,text,elements:named,...nodes&&{nodes},...url!==undefined&&{url},...title!==undefined&&{title}},observationId,node.labels);
    return {decisions:0,aiMs:0,observationId,outcome:'passed',reasonCode:'decided',value};
  } catch {
    return {decisions:0,aiMs:0,observationId,outcome:'operational_failure',reasonCode:options.signal.aborted?'RUNTIME_AI_CANCELLED':'RUNTIME_AI_EVIDENCE_UNAVAILABLE'};
  }
}
