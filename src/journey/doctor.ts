import {constants, existsSync} from 'node:fs';
import {access, stat} from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';
import {parseArgs} from '../cli-options.js';
import {cliLauncher,downloadsDisabled} from '../native-tools.js';
import {BrowserSelectionError,playwrightExecutable,playwrightInstallCommand} from './browser.js';
import {browserConfiguration, countSteps, requiresBrowser, fields, readProject} from './project.js';
import {reviewOfflinePlan} from './api.js';
import {agentCommands,createProvider,maxAgents,pluginProvider} from './provider.js';
import {resolvePluginPackage} from '../plugins.js';
import {controlNode} from './control.js';
import {billableControl,estimateRequests,runtimeDemand} from './decision-budget.js';
import {parseCost,requestCost} from './probe.js';
import {createVariables,DatasetExhausted,PluginDatasetUnavailable,prepareDatasets} from './variables.js';
import {lookupSecret} from './secret-defaults.js';
import {miniperf} from '../command.js';

const agents = [
  ['codex','codex'], ['claude','claude'],
  ['agy','agy'], ['cursor','cursor-agent']
] as const;
function requiresAcp(name:string) {
  return name==='agy'||name==='cursor';
}
const acpRequirement='Visual runtime requires the agent to advertise ACP image input support. MiniPerf checks this when the agent starts.';
const services = [
  ['local','Set --model and --endpoint to a loopback server.'],
  ['byo','Set --model and --endpoint to your HTTPS API.'],
  ['openai','Set --model and --api-key-env OPENAI_API_KEY.'],
  ['anthropic','Set --model and --api-key-env ANTHROPIC_API_KEY.']
] as const;
const flag={type:'boolean'} as const, str={type:'string'} as const;
const common={json:flag,help:{...flag,short:'h'}} as const;

async function providers() {
  const local=await Promise.all(agents.map(async ([name,command])=>{
    const installed=!!process.env.PATH && !!await cliLauncher(command,process.env.PATH);
    const detail=installed?'Found '+command+' on PATH.':'Install '+command+' and add it to PATH.';
    return {name,command,installed,visual:true,detail:requiresAcp(name)?detail+' '+acpRequirement:detail};
  }));
  return [...local,...services.map(([name,detail])=>({name,installed:null,visual:true,detail}))];
}

function providerHelp(items:Awaited<ReturnType<typeof providers>>) {
  console.log('AI providers (offline discovery, login and model capabilities unverified)');
  for (const p of items) {
    const support=requiresAcp(p.name)?'compile and conditional visual runtime':'compile and visual runtime';
    console.log('  --provider '+p.name+' ('+support+')  '+p.detail);
  }
  console.log('Save one for every compile and run: '+miniperf+' ai use NAME. Check it with: '+miniperf+' ai use --show');
  console.log('Or let MiniPerf check which answer and choose, with one small request each: '+miniperf+' ai use');
}

export async function discoverCommand(args:string[]):Promise<number> {
  const {values}=parseArgs({args,options:common});
  if (values.help) {console.log('miniperf ai discover [--json]');return 0;}
  const items=await providers();
  if (values.json) console.log(JSON.stringify((await import('../schemas/index.js')).published('ai-discovery',{providers:items})));
  else providerHelp(items);
  return 0;
}

const browserNames=['chrome','chromium','firefox','webkit','msedge'];
async function installed(path:string|undefined) {
  if (!path) return false;
  try {
    await access(path,constants.X_OK);
    return (await stat(path)).isFile();
  } catch {return false;}
}

// Use the same channel locations and revision-specific binaries as Playwright.
// A registry without this lookup must not trigger installation or a test launch.
async function browserInstalled(name:string,headless=true) {
  const id=name==='chromium' && headless?'chromium-headless-shell':name;
  return installed(playwrightExecutable(id));
}

function requirements(steps:unknown[],http:boolean) {
  let browser=false, runtime=false,liveControls=false;
  countSteps(steps,(row,kind,path)=>{
    const control=controlNode(row,path);
    if(control)liveControls ||= billableControl(row,control,http?'http':'browser');
    if(kind==='ai'){
      const ai=typeof row.ai==='string'?{}:fields(row.ai,'ai');
      const live=(ai.mode??row.mode)==='runtime';
      runtime ||= live;
      if(http&&live)return;
    }
    browser ||= requiresBrowser(row,kind);
  });
  return {browser,runtime,liveControls};
}

type Status='ok'|'warning'|'error';
export async function doctorCommand(args:string[]):Promise<number> {
  const {values:v,positionals}=parseArgs({args,allowPositionals:true,options:{
    ...common,scenario:str,profile:str,browsers:str,provider:str,endpoint:str,model:str,
    'api-key-env':str,'api-key-header':str,'cost-per-request':str,secret:{...str,multiple:true},env:{...str,multiple:true}
  }});
  if (v.help) {
    console.log('miniperf doctor [project.yaml] [--json] [--scenario NAME] [--profile NAME] [--browsers LIST]\n'+
      '  [--secret NAME] [--env NAME] [--provider NAME] [--model NAME] [--endpoint URL] [--api-key-env NAME]\n'+
      '  [--api-key-header NAME] [--cost-per-request USD]\n'+
      'Check local prerequisites without connecting to endpoints or running project code.');
    return 0;
  }
  const [items,browsers]=await Promise.all([
    providers(),Promise.all(browserNames.map(async name=>({name,installed:await browserInstalled(name)})))
  ]);
  const checks:{name:string,status:Status,detail:string}[]=[];
  function check(name:string,status:Status,detail:string) {
    if (!checks.some(c=>c.name===name && c.detail===detail && c.status===status)) checks.push({name,status,detail});
  }
  function bind(kind:'env'|'secret') {
    const entries:[string,string][]=[];
    for (const key of v[kind]??[]) {
      if (!/^[a-zA-Z_]\w*$/.test(key)||process.env[key]===undefined) check(kind,'error','Set the environment variable named by --'+kind+'.');
      else entries.push([key,process.env[key]!]);
    }
    return Object.fromEntries(entries);
  }
  const price=parseCost(v['cost-per-request']);
  let estimate:{concurrentUsers:number,maxRequests:number|null,maxCostUsd:number|null}|undefined;
  const inputs={secret:bind('secret'),env:bind('env')};
  const file=resolve(positionals[0]??'miniperf.yaml');
  let needsVisual=false,needsRuntime=false;
  if (positionals.length>1) check('project','error','Specify a single YAML project.');
  else if (!positionals.length && !existsSync(file)) check('project','warning','Pass a project path or create miniperf.yaml for project checks.');
  else try {
    const bundle=readProject(file,v.scenario,v.browsers?.split(','));
    reviewOfflinePlan(bundle,true);
    const {project,root,plans}=bundle;
    if (plans.some(p=>!p.steps.length)) throw Error('Empty scenario');
    check('project','ok',plans.length+' execution plan(s) parsed.');
    const {peakDemand:maxRequests}=runtimeDemand(plans.map(estimateRequests));
    if(maxRequests!==0){
      const concurrentUsers=plans.reduce((sum,p)=>sum+p.concurrency*p.browsers.length,0);
      estimate={concurrentUsers,maxRequests,maxCostUsd:requestCost(maxRequests,price)};
      check('capacity','ok',(maxRequests===null?'Runtime request count has no fixed bound':'Up to '+maxRequests+' runtime provider requests')+
        ' from '+concurrentUsers+' concurrent users. Compilation is extra. '+(estimate.maxCostUsd===null?
          'Cost unknown.'+(price===undefined?' Pass --cost-per-request USD.':''):'At most USD '+estimate.maxCostUsd+'.'));
      if(agentCommands.has(v.provider??'')&&concurrentUsers>maxAgents)
        check('capacity','warning','MiniPerf runs at most '+maxAgents+' agent processes. Further simultaneous decisions fail as rate_limited.');
    }
    const {scenarios,profiles,...base}=project;
    const source=JSON.stringify([base,plans]);
    for (const [,kind,key] of source.matchAll(/(?<!\$)\$\{(secret|env)\.([a-zA-Z_]\w*)\}/g)) {
      if (kind==='secret'&&!Object.hasOwn(inputs.secret,key)){
        const {value,error}=lookupSecret(file,key);
        if (error) check(kind,'error',error);
        else if (value===undefined) check(kind,'error','Run: '+miniperf+' secret set '+key+' --for '+file);
        else inputs.secret[key]=value;
      } else if (kind==='env'&&!Object.hasOwn(inputs.env,key)) check(kind,'error','Set '+key+' and pass --env '+key+'.');
    }
    try {
      const variables=createVariables(project,root,{datasets:prepareDatasets(project,root,plans),profile:v.profile,run:{id:'doctor'},secrets:inputs.secret,env:inputs.env});
      let firstUser=1;
      for (const plan of plans) {
        variables.user(firstUser,plan.scenario,plan)(1);
        firstUser+=plan.concurrency*plan.browsers.length;
      }
      check('variables','ok','Profile, dataset and initial variable checks passed.');
    } catch(error) {
      if (error instanceof PluginDatasetUnavailable) check('variables','warning','A dataset comes from a plugin. Its rows and the variables that use them are checked only during a run.');
      else check('variables','error',error instanceof DatasetExhausted?error.diagnostic.message:
        'Check --profile, bindings, dataset paths and variable definitions.');
    }
    for (const plan of plans) {
      const needs=requirements(plan.steps,plan.executor==='http');
      const controls=!!plan.controls?.length;
      needsRuntime ||= needs.runtime||needs.liveControls;
      needsVisual ||= (needs.runtime||needs.liveControls)&&plan.executor!=='http';
      if(controls){
        const driver=plan.browserDriver??plan.driver;
        if(needs.liveControls)check('provider','warning','AI controls need explicit decide access. Review the evidence and pass --runtime-provider when running.');
        if(driver){
          check('driver','warning','Review the '+driver+' program and target before using --allow-generated. Versions are not verified offline.');
          const tool=driver==='k6-browser'?'k6':driver==='selenium'?'chromedriver':driver;
          if(tool==='gatling'){
            const project=process.env.MINIPERF_GATLING_PROJECT;
            const maven=process.env.MINIPERF_GATLING_PATH??(project&&join(project,'mvnw'));
            const repo=process.env.MINIPERF_GATLING_MAVEN_REPOSITORY??(project&&join(project,'.m2','repository'));
            if(!maven||!repo||!isAbsolute(maven)||!isAbsolute(repo)||!await installed(maven)||
               !await stat(repo).then(info=>info.isDirectory(),()=>false))
              check('driver','error','Set MINIPERF_GATLING_PROJECT or specify the offline Maven executable and repository.');
          }else if(tool!=='playwright'){
            const key=tool==='chromedriver'?undefined:'MINIPERF_'+tool.toUpperCase()+'_PATH';
            const path=key&&process.env[key];
            if(!(path?isAbsolute(path)&&await installed(path):await cliLauncher(tool,process.env.PATH??'')))
              check('driver','error','Install '+tool+' on PATH'+(key?' or set '+key+' to its absolute path.':'.'));
          }
          if(plan.browserDriver){
            const name=driver==='playwright'?'chromium':'chrome';
            const custom=process.env.MINIPERF_TEST_CHROME;
            if(!(custom?await installed(custom):await browserInstalled(name)))
              check('browser','error','Install '+name+' for '+driver+' or set MINIPERF_TEST_CHROME to its executable.');
            continue;
          }
        }
      }
      const config=browserConfiguration(project,plan.scenario).options;
      if (project.tools||project.mcp||['executablePath','wsEndpoint','cdp','trace','video','har','recording'].some(k=>k in config)) {
        check('trust','warning','Review project tools and browser settings before running with --trust-tools.');
      }
      if (!needs.browser&&!(controls&&plan.executor!=='http')) continue;
      const video=config.video || (config.recording as {video?:unknown}|undefined)?.video;
      if (video && !config.wsEndpoint && !await browserInstalled('ffmpeg'))
        if(downloadsDisabled(process.env)) check('browser','error','Install the video encoder with '+playwrightInstallCommand('ffmpeg')+'.');
        else check('browser','warning','The first run installs the video encoder. To install it now, run '+playwrightInstallCommand('ffmpeg')+'.');
      if (typeof config.provider==='string') {
        const ref=typeof config.credentialsRef==='string'?config.credentialsRef:undefined;
        const name=ref?.slice(4);
        const ok=!ref||(name!==undefined&&process.env[name]!==undefined&&process.env[name]!=='');
        check('provider:'+config.provider,ok?'ok':'error',ok?'Provider configured. Verify connectivity separately.':'Set the environment variable '+name+' named by browser.credentialsRef.');
      }
      for (const raw of plan.browsers) {
        const name=raw.toLowerCase()==='edge'?'msedge':raw.toLowerCase();
        if (config.provider) continue;
        if (config.cdp||config.wsEndpoint)
          check('browser','warning','Remote '+name+' session configured. Verify connectivity separately.');
        else if (config.executablePath!==undefined) {
          const found=typeof config.executablePath==='string' && await installed(config.executablePath);
          check('browser',found?'ok':'error',found?'Found custom '+name+' binary.':'Check browser.executablePath and execute permissions.');
        } else {
          const found=await browserInstalled(name,config.headless!==false);
          // MiniPerf cannot install Edge, and installs nothing while downloads are off.
          const later=name!=='msedge'&&!downloadsDisabled(process.env);
          check('browser',found?'ok':later?'warning':'error',found?'Found '+name+'.':later?
            'The first run installs '+name+'. To install it now, run '+playwrightInstallCommand(name)+'.':
            'Install '+name+' with '+playwrightInstallCommand(name)+' or select another --browsers value.');
        }
      }
    }
  } catch(error) {
    // Parser errors can contain arbitrary source text, including credentials.
    if(error instanceof BrowserSelectionError) check('browser','error',error.message);
    else check('project','error','Check file access, YAML structure, scenario selection, flow references, browser compatibility and nonempty steps.');
  }
  const selected=items.find(p=>p.name===v.provider);
  const key=v['api-key-env'];
  if (key!==undefined && (!/^[a-zA-Z_]\w*$/.test(key)||!process.env[key])) check('provider','error','Set the environment variable named by --api-key-env.');
  const plugin=pluginProvider(v.provider??'');
  if (plugin) {
    try {
      // Reads the package manifest only. Plugin code is never imported here.
      await resolvePluginPackage(process.cwd(),plugin.package);
    } catch {check('provider','error','Install '+plugin.package+' from the current directory.');}
    try {
      createProvider({provider:v.provider!,model:v.model,endpoint:v.endpoint,apiKey:key?'configured':undefined,
        apiKeyHeader:v['api-key-header'],signal:new AbortController().signal});
    } catch {check('provider','error','Set --model and a loopback HTTP or HTTPS --endpoint.');}
  } else if (!selected) {
    if (v.provider!==undefined||needsRuntime||key||v.model||v.endpoint) check('provider','error','Select --provider NAME from '+miniperf+' ai discover.');
  } else {
    if (selected.installed===false) check('provider','error',selected.detail);
    else if (needsVisual&&requiresAcp(selected.name)) check('provider','warning',acpRequirement);
    if ((selected.name==='openai'||selected.name==='anthropic')&&!key) check('provider','error',selected.detail);
    try {
      createProvider({provider:selected.name,model:v.model,endpoint:v.endpoint,apiKey:key?'configured':undefined,
        apiKeyHeader:v['api-key-header'],signal:new AbortController().signal});
    } catch {check('provider','error',selected.installed===null?selected.detail:'Check agent options. Omit --endpoint and use installed credentials.');}
  }
  const ok=!checks.some(c=>c.status==='error');
  if (v.json) console.log(JSON.stringify((await import('../schemas/index.js')).published('doctor-report',{ok,checks,providers:items,browsers,estimate})));
  else {
    for (const c of checks) console.log('['+c.status+'] '+c.name+'  '+c.detail);
    console.log('Installed browser defaults: '+(browsers.filter(b=>b.installed).map(b=>b.name).join(', ')||'none detected'));
    console.log(downloadsDisabled(process.env)?'Engines: downloads are off, so MiniPerf uses only what is installed or cached. Check with: '+miniperf+' --install-tools CONFIG':
      'Engines: MiniPerf installs what a test needs at its first run. Install before that with: '+miniperf+' --install-tools CONFIG');
    providerHelp(items);
  }
  return ok?0:1;
}
