// The journey parts that ship with MiniPerf, as entries of the built-in plugin. Each entry points to code that stays
// in its file, and imports it only when a run is prepared. Journey code registers only these, never the whole
// built-in plugin, so the engine reaches no Workload executor.
import {SDK_VERSION,type PluginContributions,type Transport} from '@maxoperf/miniperf-sdk';
import {newLoadState,registerPlugin,type PluginRegistry} from '../plugin-register.js';
import type {builtinResponseParts} from './http.js';
import type {builtinPacing} from './pacing.js';
import type {builtinDataSources} from './variables.js';
import type {ActionKind} from './project.js';

const entries=<T>(names:readonly string[],load:(name:string)=>T)=>Object.fromEntries(names.map(name=>[name,{load:()=>load(name)}]));
/** Leaf steps by entry name, and the engine handler each one selects. Containers stay in the engine. */
const steps={decide:'decision',call:'call',ai:'ai',request:'request',websocket:'websocket',grpc:'grpc',assert:'assert',
  'reset-variables':'resetVariables',shared:'shared',browser:'browser'} as const satisfies Record<string,ActionKind>;
type StepHandler=typeof steps[keyof typeof steps];
const extractors=['jsonpath','regex','xpath','css','header','cookie','location','form','text'] as const;
const checks=['status','http-code','body','headers','jsonpath'] as const;
const dataSources=['file','rows'] as const;

export const journeyContributions:Record<string,Record<string,{load:()=>unknown}>>={
  schedulers:entries(['pacing'],async()=>(await import('./pacing.js')).builtinPacing),
  transports:entries(['http'],async()=>(await import('./http-transport.js')).defaultTransport),
  steps:entries(Object.keys(steps),name=>steps[name as keyof typeof steps]),
  extractors:entries(extractors,async name=>(await import('./http.js')).builtinResponseParts.extractors[name as typeof extractors[number]]),
  checks:entries(checks,async name=>(await import('./http.js')).builtinResponseParts.checks[name as typeof checks[number]]),
  dataSources:entries(dataSources,async name=>(await import('./variables.js')).builtinDataSources[name as typeof dataSources[number]]),
};

/** The one part of each kind that a journey can also name. All others are selected by their short form. */
const defaults:Record<string,string>={schedulers:'miniperf:pacing',transports:'miniperf:http'};
export const isDefaultPart=(kind:string,value:unknown)=>
  defaults[kind]!==undefined&&(value as {plugin?:unknown}|null|undefined)?.plugin===defaults[kind];
export const isBuiltinPart=(kind:string,name:string)=>name.startsWith('miniperf:')&&
  Object.hasOwn(journeyContributions[kind]??{},name.slice('miniperf:'.length));

let registry:PluginRegistry|undefined;
export function journeyRegistry() {
  if(!registry){
    const state=newLoadState();
    registerPlugin(state,{name:'miniperf',version:'0.0.0',host:true,loaded:{
      manifest:{id:'miniperf',packageVersion:'0.0.0',sdkVersion:SDK_VERSION,configSchema:{},hooks:[],sampleKinds:[],controls:[],capabilities:[]},
      contributions:journeyContributions as unknown as PluginContributions}});
    registry=state.registry;
  }
  return registry;
}

export interface JourneyParts {
  pacing:typeof builtinPacing;
  transport:Transport;
  response:typeof builtinResponseParts;
  dataSources:typeof builtinDataSources;
  steps:Partial<Record<ActionKind,StepHandler>>;
}

/** Every built-in part of a run, taken from the registry once, while the run is prepared. */
export async function journeyParts():Promise<JourneyParts> {
  const {host}=journeyRegistry();
  const part=<T>(kind:string,name:string)=>host.get(kind+'/miniperf:'+name)!.load() as T|Promise<T>;
  const all=async<T>(kind:string,names:readonly string[])=>
    Object.fromEntries(await Promise.all(names.map(async name=>[name,await part<unknown>(kind,name)]))) as T;
  const handlers=await all<Record<string,StepHandler>>('steps',Object.keys(steps));
  return {
    pacing:await part<typeof builtinPacing>('schedulers','pacing'),
    transport:await part<Transport>('transports','http'),
    response:{extractors:await all<typeof builtinResponseParts.extractors>('extractors',extractors),
      checks:await all<typeof builtinResponseParts.checks>('checks',checks)},
    dataSources:await all<typeof builtinDataSources>('dataSources',dataSources),
    steps:Object.fromEntries(Object.values(handlers).map(handler=>[handler,handler])),
  };
}
