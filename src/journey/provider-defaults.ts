import {accessSync,constants,existsSync,mkdirSync,readFileSync,statSync,writeFileSync,chmodSync,renameSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter,dirname,isAbsolute,join} from 'node:path';
import {parseArgs} from 'node:util';
import {agentCommands} from './provider.js';

export type AiRole='compile'|'runtime';
export interface AiSettings{provider:string;model?:string;endpoint?:string;apiKeyEnv?:string;apiKeyHeader?:string;stream?:boolean}
type Config=Partial<Record<AiRole,AiSettings>>;

/** Appended to "no provider" errors so the fix is one copy-paste away. */
export const providerHint=' Run `miniperf ai use codex` (or claude, cursor, agy; see `miniperf ai discover`) once, or pass --provider NAME.';

// Probe order for installed agent CLIs. `cursor` is the provider name of cursor-agent.
const detectOrder=['codex','claude','cursor','agy'];
const names=['provider','model','endpoint','api-key-env','api-key-header','stream'] as const;
const cannotUseEnv=/^[a-zA-Z_]\w*$/;

/** XDG_CONFIG_HOME when it is a non-empty absolute path, else ~/.config. */
export function configHome(env:NodeJS.ProcessEnv=process.env){
  const base=env.XDG_CONFIG_HOME?.trim();
  return base&&isAbsolute(base)?base:join(homedir(),'.config');
}

export function configPath(env:NodeJS.ProcessEnv=process.env){
  return join(configHome(env),'miniperf','config.json');
}

function readConfig(env:NodeJS.ProcessEnv):Config{
  const file=configPath(env);
  if(!existsSync(file))return {};
  let parsed:unknown;
  try{parsed=JSON.parse(readFileSync(file,'utf8'));}
  catch{throw Error('Cannot read '+file+'. Fix it or run miniperf ai use --reset.');}
  const out:Config={};
  for(const role of ['compile','runtime'] as const){
    const row=(parsed as Record<string,unknown>|null)?.[role];
    if(row===undefined)continue;
    if(!row||typeof row!=='object'||typeof (row as AiSettings).provider!=='string'||!(row as AiSettings).provider.trim())
      throw Error(file+': "'+role+'" needs a provider. Run miniperf ai use --reset.');
    out[role]=row as AiSettings;
  }
  return out;
}

function writeConfig(env:NodeJS.ProcessEnv,config:Config){
  const file=configPath(env);
  mkdirSync(dirname(file),{recursive:true,mode:0o700});
  const temp=file+'.'+process.pid+'.tmp';
  writeFileSync(temp,JSON.stringify(config,null,2)+'\n',{mode:0o600});
  chmodSync(temp,0o600);
  renameSync(temp,file);
}

function envLayer(role:AiRole,env:NodeJS.ProcessEnv):AiSettings|undefined{
  const read=(prefix:string,field:string)=>env[`MINIPERF_${prefix}_${field}`]?.trim()||undefined;
  const pick=(field:string)=>read(role.toUpperCase(),field)??read('AI',field);
  const provider=pick('PROVIDER');
  if(!provider)return;
  return {provider,model:pick('MODEL'),endpoint:pick('ENDPOINT'),apiKeyEnv:pick('API_KEY_ENV')};
}

export function onPath(command:string,env:NodeJS.ProcessEnv=process.env){
  for(const dir of (env.PATH??'').split(delimiter)){
    if(!dir)continue;
    try{
      const file=join(dir,command);
      accessSync(file,constants.X_OK);
      if(statSync(file).isFile())return true;
    }catch{/* keep looking */}
  }
  return false;
}

export function detectAgent(env:NodeJS.ProcessEnv=process.env){
  return detectOrder.find(name=>onPath(agentCommands.get(name)!,env));
}

export interface ResolveInput{
  role:AiRole;
  /** The role's own flags, already parsed (keys: provider, model, endpoint, api-key-env, api-key-header, stream). */
  flags:Partial<Record<typeof names[number],string|boolean|undefined>>;
  /** True when the project has AI steps that need this role's provider. Defaults only apply then. */
  needed:boolean;
  /** Managed assignments always use reviewed settings. */
  managed:boolean;
  /** Probe PATH when nothing else is set (agent CLIs only). */
  detect?:boolean;
  env?:NodeJS.ProcessEnv;
}

/**
 * Settings for one AI role when no flag names it. Order: flags (left to the caller),
 * environment, the user's config file, then an installed agent CLI.
 * Returns the flag-shaped values to fill in, or undefined to change nothing.
 */
export function resolveAi(input:ResolveInput):{settings:AiSettings;source:'env'|'config'|'detected'}|undefined{
  const env=input.env??process.env;
  if(input.managed||!input.needed||names.some(n=>input.flags[n]!==undefined))return;
  const fromEnv=envLayer(input.role,env);
  if(fromEnv)return {settings:fromEnv,source:'env'};
  const saved=readConfig(env)[input.role];
  if(saved)return {settings:saved,source:'config'};
  if(!input.detect)return;
  const name=detectAgent(env);
  return name?{settings:{provider:name},source:'detected'}:undefined;
}

const announced=new Set<string>();
export function announceDetected(provider:string,json=false){
  if(announced.has(provider))return;
  announced.add(provider);
  const command=agentCommands.get(provider)??provider;
  // A machine-readable stderr stream (--json --progress) keeps one JSON object per line.
  console.error(json?JSON.stringify({aiProvider:provider,detected:command,saveWith:'miniperf ai use '+provider}):
    'AI provider: '+provider+' (detected on PATH as '+command+'). Save it with: miniperf ai use '+provider);
}

/** Fill the CLI's flag bag for one role. Returns true when a provider was set. */
export function applyAiDefaults(v:Record<string,any>,input:Omit<ResolveInput,'flags'>&{onDetected?:()=>void}):boolean{
  const json=!!(v.json&&v.progress);
  const prefix=input.role+'-';
  if(v.provider!==undefined)return false;
  const flags=Object.fromEntries(names.map(n=>[n,v[prefix+n]]));
  const found=resolveAi({...input,flags});
  if(!found)return false;
  const {settings,source}=found;
  v[prefix+'provider']=settings.provider;
  if(settings.model!==undefined)v[prefix+'model']=settings.model;
  if(settings.endpoint!==undefined)v[prefix+'endpoint']=settings.endpoint;
  if(settings.apiKeyEnv!==undefined)v[prefix+'api-key-env']=settings.apiKeyEnv;
  if(settings.apiKeyHeader!==undefined)v[prefix+'api-key-header']=settings.apiKeyHeader;
  if(settings.stream)v[prefix+'stream']=true;
  if(source==='detected'){input.onDetected?.();announceDetected(settings.provider,json);}
  return true;
}

const usage='Usage: miniperf ai use PROVIDER [--model NAME] [--endpoint URL] [--api-key-env NAME] [--api-key-header NAME] [--stream] [--compile-only|--runtime-only]\n'+
  '       miniperf ai use --show | --reset\n'+
  'Saves the provider for compile and run in '+'$XDG_CONFIG_HOME/miniperf/config.json (names of environment variables, never key values).';

export async function useCommand(args:string[],env:NodeJS.ProcessEnv=process.env):Promise<number>{
  const {values,positionals}=parseArgs({args,allowPositionals:true,options:{
    model:{type:'string'},endpoint:{type:'string'},'api-key-env':{type:'string'},'api-key-header':{type:'string'},stream:{type:'boolean'},
    'compile-only':{type:'boolean'},'runtime-only':{type:'boolean'},show:{type:'boolean'},reset:{type:'boolean'},json:{type:'boolean'},help:{type:'boolean',short:'h'}}});
  if(values.help){console.log(usage);return 0;}
  const file=configPath(env);
  if(values.show||values.reset){
    if(positionals.length||Object.keys(values).some(k=>!['show','reset','json'].includes(k))||values.show&&values.reset)throw Error(usage);
    if(values.reset){
      const {rmSync}=await import('node:fs');
      rmSync(file,{force:true});
      console.log(values.json?JSON.stringify((await import('../schemas/index.js')).published('ai-settings',{reset:true,file})):'Removed '+file);
      return 0;
    }
    const config=readConfig(env);
    if(values.json)console.log(JSON.stringify((await import('../schemas/index.js')).published('ai-settings',{file,...config})));
    else if(!Object.keys(config).length)console.log('No saved AI settings ('+file+'). Autodetect: '+(detectAgent(env)??'no agent command on PATH')+'. Run: miniperf ai use PROVIDER');
    else for(const role of ['compile','runtime'] as const){
      const s=config[role];
      if(s)console.log(role+': '+[s.provider,s.model&&'model '+s.model,s.endpoint&&'endpoint '+s.endpoint,s.apiKeyEnv&&'key in $'+s.apiKeyEnv,s.apiKeyHeader&&'header '+s.apiKeyHeader,s.stream&&'stream'].filter(Boolean).join(' · '));
    }
    return 0;
  }
  const [provider,...extra]=positionals;
  if(!provider?.trim()||extra.length||values['compile-only']&&values['runtime-only'])throw Error(usage);
  for(const [flag,value] of Object.entries({model:values.model,endpoint:values.endpoint,'api-key-env':values['api-key-env'],'api-key-header':values['api-key-header']}))
    if(value!==undefined&&!value.trim())throw Error('--'+flag+' must not be empty');
  if(values['api-key-env']&&!cannotUseEnv.test(values['api-key-env']))
    throw Error('--api-key-env takes an environment variable name, not the key itself');
  if(provider==='maxoperf'&&(values.model||values['api-key-env']||values.stream))throw Error('maxoperf free runtime takes no model, key or streaming');
  const row:AiSettings={provider,...(values.model&&{model:values.model}),...(values.endpoint&&{endpoint:values.endpoint}),
    ...(values['api-key-env']&&{apiKeyEnv:values['api-key-env']}),...(values['api-key-header']&&{apiKeyHeader:values['api-key-header']}),...(values.stream&&{stream:true})};
  const config=readConfig(env);
  if(!values['runtime-only'])config.compile=row;
  if(!values['compile-only'])config.runtime=row;
  writeConfig(env,config);
  console.log(values.json?JSON.stringify((await import('../schemas/index.js')).published('ai-settings',{file,...config})):'Saved '+provider+' for '+(values['compile-only']?'compile':values['runtime-only']?'run':'compile and run')+' in '+file);
  return 0;
}
