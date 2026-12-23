// AI and browser session providers as entries of the built-in plugin. Journey code uses this module,
// so it must not lead to the Workload executors.
import {SDK_VERSION,type PluginContributions} from '@maxoperf/miniperf-sdk';
import {newLoadState,registerPlugin} from '../plugin-register.js';
import {cloudSessionProviders} from './session-providers-cloud.js';
import {appiumProvider} from './session-providers-appium.js';

/** How the host talks to a provider: an API protocol with its default endpoint, or an installed CLI.
 * The key and the endpoint of a run are bound by the host, so an entry never holds a credential. */
export type InferenceEntry={wire:'chat'|'messages';endpoint?:string;local?:true;command?:undefined}|{command:string;wire?:undefined};
const data=(value:InferenceEntry)=>({load:()=>value});

const inferenceProviders={
  openai:data({wire:'chat',endpoint:'https://api.openai.com/v1'}),
  anthropic:data({wire:'messages',endpoint:'https://api.anthropic.com/v1/messages'}),
  local:data({wire:'chat',local:true}),
  byo:data({wire:'chat'}),
  codex:data({command:'codex'}),
  claude:data({command:'claude'}),
  agy:data({command:'agy'}),
  cursor:data({command:'cursor-agent'}),
};
export const agentNames=Object.entries(inferenceProviders).filter(([,entry])=>entry.load().command).map(([name])=>name);

const local=()=>import('./session-providers-local.js');
const sessionProviders={
  installed:{load:async()=>(await local()).installedSessionProvider},
  download:{load:async()=>(await local()).downloadedSessionProvider},
  attach:{load:async()=>(await local()).attachedSessionProvider},
  ...Object.fromEntries([...cloudSessionProviders().map(provider=>provider.id),appiumProvider().id].map(id=>[id,{
    load:()=>(env?:NodeJS.ProcessEnv)=>id==='appium'?appiumProvider(env):cloudSessionProviders(env).find(provider=>provider.id===id)!,
  }])),
};
export const sessionProviderNames=Object.keys(sessionProviders);

export const providerContributions={inferenceProviders,sessionProviders};

/** Registers host parts through the loader every plugin uses, and returns their lookup. */
export function hostParts(contributions:object){
  const state=newLoadState();
  registerPlugin(state,{name:'miniperf',version:'0.0.0',host:true,loaded:{contributions:contributions as PluginContributions,
    manifest:{id:'miniperf',packageVersion:'0.0.0',sdkVersion:SDK_VERSION,configSchema:{},hooks:[],sampleKinds:[],controls:[],capabilities:[]}}});
  return <T>(kind:string,name:string)=>state.registry.host.get(`${kind}/miniperf:${name}`)?.load() as T;
}
export const providerPart=hostParts(providerContributions);
