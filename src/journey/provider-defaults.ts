import {accessSync,constants,existsSync,mkdirSync,readFileSync,statSync,writeFileSync,chmodSync,renameSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter,dirname,isAbsolute,join} from 'node:path';
import {parseArgs} from 'node:util';
import {createInterface} from 'node:readline/promises';
import {providerEndpoint} from '../assistant/provider.js';
import {freeOrigin} from './free-runtime.js';
import {keyUse,providerKinds} from './gate.js';
import {probeJourneyProvider} from './probe.js';
import {agentCommands,pluginProvider} from './provider.js';
import {miniperf} from '../command.js';
import {cliLauncher} from '../native-tools.js';

export type AiRole='compile'|'runtime';
export interface AiSettings{provider:string;model?:string;endpoint?:string;apiKeyEnv?:string;apiKeyHeader?:string;stream?:boolean}
type SavedDefault=AiSettings&{profile?:string};
type Config=Partial<Record<AiRole,SavedDefault>>&{profiles?:Record<string,AiSettings>};

const isKind=(value:string)=>providerKinds.includes(value)||value.startsWith('plugin:');

/** Appended to "no provider" errors so the fix is one copy-paste away. */
export const providerHint=` Run \`${miniperf} ai use codex\` (or claude, cursor, agy; see \`${miniperf} ai discover\`) once, or pass --provider NAME.`;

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
  catch{throw Error('Cannot read '+file+'. Fix it or run '+miniperf+' ai use --reset.');}
  const out:Config={};
  for(const role of ['compile','runtime'] as const){
    const row=(parsed as Record<string,unknown>|null)?.[role];
    if(row===undefined)continue;
    if(!row||typeof row!=='object'||typeof (row as AiSettings).provider!=='string'||!(row as AiSettings).provider.trim())
      throw Error(file+': "'+role+'" needs a provider. Run '+miniperf+' ai use --reset.');
    out[role]=row as AiSettings;
  }
  // Profile rows are validated only when selected, so a bad one cannot break unrelated runs.
  const profiles=(parsed as Config|null)?.profiles;
  if(profiles)out.profiles=profiles;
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

const profileNamed=(config:Config,name:string)=>config.profiles&&Object.hasOwn(config.profiles,name)?{row:config.profiles[name]}:undefined;

/** Strict rules for a saved or selected profile. The legacy `ai use KIND` save does not apply them. */
function checkProfile(row:AiSettings){
  const provider=row?.provider;
  if(typeof provider!=='string'||!(providerKinds.includes(provider)||pluginProvider(provider)))throw Error('--provider must be one of '+providerKinds.join(', ')+' or plugin:PKG#ID');
  const {model,endpoint,apiKeyEnv,apiKeyHeader,stream}=row;
  if([model,endpoint,apiKeyEnv,apiKeyHeader].some(v=>v!==undefined&&(typeof v!=='string'||!v.trim()))||stream!==undefined&&typeof stream!=='boolean')
    throw Error('invalid setting value');
  if(apiKeyEnv&&!cannotUseEnv.test(apiKeyEnv))throw Error('--api-key-env takes an environment variable name, not the key itself');
  if(agentCommands.has(provider)&&(endpoint||apiKeyHeader||stream))throw Error(provider+' uses its installed CLI and takes no endpoint, key header or streaming');
  if(provider==='agy'&&apiKeyEnv)throw Error('agy takes no key');
  if(provider==='maxoperf'&&(model||apiKeyEnv||apiKeyHeader||stream))throw Error('maxoperf free runtime takes no model, key or streaming');
  if(stream&&(provider==='anthropic'||pluginProvider(provider)))throw Error(provider+' does not support streaming');
  if(apiKeyHeader&&!apiKeyEnv)throw Error('--api-key-header needs --api-key-env');
  if(provider==='maxoperf'&&endpoint)freeOrigin(endpoint);
  if(endpoint){
    const local=provider==='local'||!['byo','openai'].includes(provider)&&endpoint.startsWith('http:');
    providerEndpoint({mode:local?'local':'byo',endpoint});
  }
}

/** Kind or plugin: returned unchanged without reading config. Profile name: profile plus defined overrides. Unknown: throws. */
export function expandProfile(given:AiSettings,env:NodeJS.ProcessEnv=process.env):AiSettings{
  const name=given.provider;
  if(isKind(name))return given;
  const found=profileNamed(readConfig(env),name);
  if(!found)throw Error(`Unknown provider or profile "${name}". Run ${miniperf} ai use --show.`);
  try{checkProfile(found.row);}
  catch(error){throw Error(`AI profile "${name}": ${(error as Error).message}`);}
  const profile=found.row;
  const overrides=Object.fromEntries(Object.entries(given).filter(([key,value])=>key!=='provider'&&value!==undefined));
  const out:AiSettings={...profile};
  // A saved key is never sent to an endpoint it was not saved with.
  if(given.endpoint!==undefined&&given.endpoint!==profile.endpoint){
    if(profile.provider==='anthropic'&&given.apiKeyEnv===undefined)
      throw Error(`--endpoint differs from AI profile "${name}", so its key is not reused. Pass --api-key-env.`);
    delete out.apiKeyEnv;
    delete out.apiKeyHeader;
  }
  return Object.assign(out,overrides);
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
  console.error(json?JSON.stringify({aiProvider:provider,detected:command,saveWith:miniperf+' ai use '+provider}):
    'AI provider: '+provider+' (detected on PATH as '+command+'). Save it with: '+miniperf+' ai use '+provider);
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

/**
 * May MiniPerf probe, ask and save? `interactive:false` is a caller that runs a command for someone else (`ci`).
 * The assistant, MCP and SDK never ask this: they never choose.
 */
export function onTerminal(call:{json?:boolean;interactive?:boolean}={},env:NodeJS.ProcessEnv=process.env){
  return call.interactive!==false&&!call.json&&!env.CI&&!env.MAXOPERF_RUN_ID&&!!process.stdin.isTTY&&!!process.stdout.isTTY;
}

export const chooseAnother=` Choose another one: ${miniperf} ai use`;

const installed=(env:NodeJS.ProcessEnv)=>{
  const names=detectOrder.filter(name=>onPath(agentCommands.get(name)!,env));
  return names.length>1?' NAME (installed: '+names.join(', ')+')':'';
};
/** A saved or detected provider that cannot start, is not logged in or reached its limit is never replaced silently. Say how to change it. */
export function withChoiceHint(error:unknown,args:string[],env:NodeJS.ProcessEnv=process.env){
  const named=args.some(arg=>/^--(?:compile-|runtime-)?provider(?:=|$)/.test(arg))||
    ['AI','COMPILE','RUNTIME'].some(role=>env['MINIPERF_'+role+'_PROVIDER']?.trim());
  if(!named&&error instanceof Error&&/(?:compile provider failed \(|Inference provider: )(?:unauthorized|unavailable|rate_limited)\b/.test(error.message))
    error.message+='.'+chooseAnother+installed(env);
  return error;
}

const keyProviders=[['openai','OPENAI_API_KEY'],['anthropic','ANTHROPIC_API_KEY']] as const;
const noChoice='No AI provider was saved.';

function probeReason(status:string,timeoutMs:number){
  if(status==='unauthorized')return 'not logged in';
  if(status==='unavailable')return 'did not start or could not answer';
  if(status==='timeout')return 'no answer in '+Math.round(timeoutMs/1000)+' s';
  if(status==='rate_limited')return 'rate limited';
  return 'gave no usable answer';
}

/**
 * Checks what is installed with one small real request each, asks when there is a choice and saves it
 * for compile and run. Only call it on a terminal (`onTerminal()`): it sends requests and reads answers.
 * Throws, saving nothing, when nothing works or the user gives no answer.
 */
export async function chooseProvider({env=process.env,timeoutMs=30000,replace=false}:{env?:NodeJS.ProcessEnv;timeoutMs?:number;
    /** Bare `ai use` replaces both roles; otherwise a role with a saved default keeps it. */replace?:boolean}={}):Promise<AiSettings>{
  const agents=detectOrder.filter(name=>onPath(agentCommands.get(name)!,env));
  const keys=keyProviders.filter(([,variable])=>env[variable]?.trim());
  if(!agents.length&&!keys.length)throw Error('No AI agent found. Install codex, claude, cursor or agy, or use a key: '+keyUse);
  const stop=new AbortController();
  const abort=()=>stop.abort();
  process.on('SIGINT',abort);
  process.on('SIGTERM',abort);
  let io:ReturnType<typeof createInterface>|undefined;
  // One reader for both questions. Ctrl+C and end of input are no answer.
  const ask=async(question:string)=>{
    if(!io){
      io=createInterface({input:process.stdin,output:process.stdout,terminal:!!process.stdin.isTTY});
      io.on('SIGINT',abort);
      io.on('close',abort);
    }
    try{return (await io.question(question,{signal:stop.signal})).trim();}
    catch{throw Error('Cancelled. '+noChoice);}
  };
  // The fixed probe text only, with the credentials a saved choice will get.
  const probe=async(settings:AiSettings)=>{
    let status:string;
    try{
      status=(await probeJourneyProvider({provider:settings.provider,model:settings.model,signal:stop.signal,timeoutMs,inheritAgentKey:false,
        apiKey:settings.apiKeyEnv?env[settings.apiKeyEnv]:undefined},'compile',true)).status;
    }catch{status='invalid_request';}
    if(stop.signal.aborted)throw Error('Cancelled. '+noChoice);
    return status;
  };
  try{
    if(agents.length)console.log('No AI provider chosen yet. Checking '+agents.join(', ')+' (one small request each)…');
    const checked=await Promise.all(agents.map(async provider=>({provider,status:await probe({provider})})));
    const working=checked.filter(row=>row.status==='passed');
    const failed=checked.filter(row=>row.status!=='passed');
    if(!working.length&&!keys.length)
      throw Error([...failed.map(row=>row.provider+': '+probeReason(row.status,timeoutMs)),
        'Sign in to one of them and run the command again, or use a key: '+keyUse].join('\n'));
    let chosen:AiSettings;
    if(working.length===1&&!keys.length)chosen={provider:working[0].provider};
    else{
      const rows:{provider:string;note:string;apiKeyEnv?:string}[]=[...working.map(row=>({provider:row.provider,note:''})),
        ...keys.map(([provider,variable])=>({provider,apiKeyEnv:variable,note:'key found in '+variable+', asks for a model'}))];
      const line=(mark:string|number,name:string,note:string)=>('  '+mark+'  '+name.padEnd(11)+note).trimEnd();
      console.log(['',...rows.map((row,i)=>line(i+1,row.provider,row.note)),
        ...failed.map(row=>line('-',row.provider,probeReason(row.status,timeoutMs))),''].join('\n'));
      let row:typeof rows[number]|undefined;
      while(!row){
        const answer=await ask('Use which one? [1] ');
        row=rows[answer===''?0:Number(answer)-1];
      }
      chosen={provider:row.provider};
      if(row.apiKeyEnv){
        const model=await ask('Model name: ');
        if(!model)throw Error('No model name. '+noChoice);
        chosen={provider:row.provider,model,apiKeyEnv:row.apiKeyEnv};
        console.log('Checking '+row.provider+' (one small request)…');
        const status=await probe(chosen);
        if(status!=='passed')throw Error(row.provider+': '+(status==='unauthorized'?'the key was refused':probeReason(status,timeoutMs))+'. '+noChoice);
      }
    }
    const config=readConfig(env);
    const saved=roles.filter(role=>replace||!config[role]);
    for(const role of saved)config[role]={...chosen};
    writeConfig(env,config);
    console.log('AI provider: '+chosen.provider+' ('+(saved.length?'saved for '+saved.map(role=>role==='runtime'?'run':role).join(' and '):
      'not saved, compile and run already have a default')+'). Change it with: '+miniperf+' ai use');
    return chosen;
  }finally{
    process.off('SIGINT',abort);
    process.off('SIGTERM',abort);
    io?.close();
  }
}

const usage='Usage: miniperf ai use PROVIDER [--model NAME] [--endpoint URL] [--api-key-env NAME] [--api-key-header NAME] [--stream] [--compile-only|--runtime-only]\n'+
  '       miniperf ai use NAME --provider PROVIDER [settings] [--compile-only|--runtime-only]   Save an AI profile (and make it that default)\n'+
  '       miniperf ai use NAME [--compile-only|--runtime-only]   Make a saved AI profile the default\n'+
  '       miniperf ai use --show [NAME] | --reset [NAME]\n'+
  '       miniperf ai use   On a terminal: check which providers answer (one small request each) and save one\n'+
  'Saves the provider for compile and run in '+'$XDG_CONFIG_HOME/miniperf/config.json (names of environment variables, never key values).';

const describe=(s:SavedDefault)=>[s.provider,s.model&&'model '+s.model,s.endpoint&&'endpoint '+s.endpoint,s.apiKeyEnv&&'key in $'+s.apiKeyEnv,s.apiKeyHeader&&'header '+s.apiKeyHeader,s.stream&&'stream',s.profile&&'from AI profile '+s.profile].filter(Boolean).join(' · ');
const roles=['compile','runtime'] as const;

export async function useCommand(args:string[],env:NodeJS.ProcessEnv=process.env):Promise<number>{
  const {values,positionals}=parseArgs({args,allowPositionals:true,options:{
    provider:{type:'string'},model:{type:'string'},endpoint:{type:'string'},'api-key-env':{type:'string'},'api-key-header':{type:'string'},stream:{type:'boolean'},
    'compile-only':{type:'boolean'},'runtime-only':{type:'boolean'},show:{type:'boolean'},reset:{type:'boolean'},json:{type:'boolean'},help:{type:'boolean',short:'h'}}});
  if(values.help){console.log(usage);return 0;}
  if(!args.length&&onTerminal({},env)){await chooseProvider({env,replace:true});return 0;}
  const file=configPath(env);
  const print=async(result:object,text:string)=>console.log(values.json?JSON.stringify((await import('../schemas/index.js')).published('ai-settings',result)):text);
  const [name,...extra]=positionals;
  if(values.show||values.reset){
    if(extra.length||Object.keys(values).some(k=>!['show','reset','json'].includes(k))||values.show&&values.reset)throw Error(usage);
    if(values.reset&&name===undefined){
      const {rmSync}=await import('node:fs');
      rmSync(file,{force:true});
      await print({reset:true,file},'Removed '+file);
      return 0;
    }
    const config=readConfig(env);
    const found=name===undefined?undefined:profileNamed(config,name);
    if(name!==undefined&&!found)throw Error(`Unknown AI profile "${name}". Run ${miniperf} ai use --show.`);
    if(values.reset){
      delete config.profiles![name!];
      const cleared=roles.filter(role=>config[role]?.profile===name);
      for(const role of cleared)delete config[role];
      writeConfig(env,config);
      await print({reset:true,file,profile:name},'Removed AI profile '+name+(cleared.length?' and the '+cleared.join(' and ')+' default that used it':''));
    }else if(found)await print({file,profiles:{[name!]:found.row}},'profile '+name+': '+describe(found.row??{}));
    else{
      const lines=[...roles.flatMap(role=>config[role]?[role+': '+describe(config[role])]:[]),
        ...Object.entries(config.profiles??{}).map(([profile,row])=>'profile '+profile+': '+describe(row??{}))];
      await print({file,...config},lines.join('\n')||'No saved AI settings ('+file+'). Autodetect: '+(detectAgent(env)??'no agent command on PATH')+'. Run: '+miniperf+' ai use PROVIDER');
    }
    return 0;
  }
  if(!name?.trim()||extra.length||values['compile-only']&&values['runtime-only'])throw Error(usage);
  for(const [flag,value] of Object.entries({provider:values.provider,model:values.model,endpoint:values.endpoint,'api-key-env':values['api-key-env'],'api-key-header':values['api-key-header']}))
    if(value!==undefined&&!value.trim())throw Error('--'+flag+' must not be empty');
  if(values['api-key-env']&&!cannotUseEnv.test(values['api-key-env']))
    throw Error('--api-key-env takes an environment variable name, not the key itself');
  const settings:Omit<AiSettings,'provider'>={...(values.model&&{model:values.model}),...(values.endpoint&&{endpoint:values.endpoint}),
    ...(values['api-key-env']&&{apiKeyEnv:values['api-key-env']}),...(values['api-key-header']&&{apiKeyHeader:values['api-key-header']}),...(values.stream&&{stream:true})};
  const config=readConfig(env);
  const chosen=values['compile-only']?['compile'] as const:values['runtime-only']?['runtime'] as const:roles;
  const label=values['compile-only']?'compile':values['runtime-only']?'run':'compile and run';
  const found=values.provider===undefined&&!isKind(name)?profileNamed(config,name):undefined;
  let targets:readonly AiRole[]=chosen;
  let row:SavedDefault;
  let saved='Saved '+name+' for '+label+' in '+file;
  if(values.provider!==undefined){
    if(isKind(name)||!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(name))throw Error('An AI profile name is up to 64 of a-z, 0-9, _ and -, starts with a letter or digit and is not a provider');
    const profile={provider:values.provider,...settings};
    checkProfile(profile);
    config.profiles={...config.profiles,[name]:profile};
    const activate=values['compile-only']||values['runtime-only'];
    // Defaults copied from this profile follow its new definition.
    targets=roles.filter(role=>config[role]?.profile===name||activate&&chosen.some(c=>c===role));
    row={...profile,profile:name};
    saved='Saved AI profile '+name+' in '+file+(targets.length?' and set it as the '+targets.join(' and ')+' default':'');
  }else if(found){
    if(Object.keys(settings).length)throw Error(`"${name}" is a saved AI profile. Repeat --provider to redefine it.`);
    checkProfile(found.row);
    row={...found.row,profile:name};
  }else{
    if(name==='maxoperf'&&(values.model||values['api-key-env']||values.stream))throw Error('maxoperf free runtime takes no model, key or streaming');
    if(!isKind(name))console.error('unknown provider or profile "'+name+'" saved as a legacy provider');
    row={provider:name,...settings};
  }
  if(row.profile&&row.provider==='maxoperf'&&targets.includes('compile'))
    throw Error('maxoperf is a free runtime and cannot be the compile default. Use --runtime-only.');
  const command=agentCommands.get(row.provider);
  if(command&&!await cliLauncher(command,env.PATH??''))
    throw Error(command+' is not installed, so nothing was saved. Install it and run this again. Installed agents: '+miniperf+' ai discover');
  for(const role of targets)config[role]=row;
  writeConfig(env,config);
  await print({file,...config},saved);
  return 0;
}
