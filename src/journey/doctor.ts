import {constants, existsSync} from 'node:fs';
import {access, stat} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {parseArgs} from '../cli-options.js';
import {pathExecutable} from '../native-tools.js';
import {BrowserSelectionError} from './browser.js';
import {browserConfiguration, requiresBrowser, fields, readProject} from './project.js';
import {explainDeferred} from './compile.js';
import {createProvider} from './provider.js';
import {createVariables,DatasetExhausted,prepareDatasets} from './variables.js';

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
  ['openai','Set --model and --api-key-env OPENAI_API_KEY.']
] as const;
const flag={type:'boolean'} as const, str={type:'string'} as const;
const common={json:flag,help:{...flag,short:'h'}} as const;

async function providers() {
  const local=await Promise.all(agents.map(async ([name,command])=>{
    const installed=!!process.env.PATH && !!await pathExecutable(command,process.env.PATH);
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
}

export async function discoverCommand(args:string[]):Promise<number> {
  const {values}=parseArgs({args,options:common});
  if (values.help) {console.log('miniperf ai discover [--json]');return 0;}
  const items=await providers();
  if (values.json) console.log(JSON.stringify({providers:items}));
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
  try {
    const {registry}=createRequire(import.meta.url)('playwright-core/lib/server/registry/index');
    return await installed(registry.findExecutable(id)?.executablePath());
  } catch {return false;}
}

function requirements(steps:unknown[],http:boolean) {
  let browser=false, runtime=false;
  function walk(items:unknown[]) {
    for (const item of items) {
      const row=fields(item,'step');
      let apiAssertion=false;
      if (row.ai!==undefined) {
        const ai=typeof row.ai==='string'?{}:fields(row.ai,'ai');
        const live=(ai.mode??row.mode)==='runtime';
        runtime ||= live;
        apiAssertion=http&&live;
      }
      if(!apiAssertion)browser ||= requiresBrowser(row);
      for (const body of [row.steps,row.then,row.else,row.do]) if (Array.isArray(body)) walk(body);
    }
  }
  walk(steps);
  return {browser,runtime};
}

type Status='ok'|'warning'|'error';
export async function doctorCommand(args:string[]):Promise<number> {
  const {values:v,positionals}=parseArgs({args,allowPositionals:true,options:{
    ...common,scenario:str,profile:str,browsers:str,provider:str,endpoint:str,model:str,
    'api-key-env':str,secret:{...str,multiple:true},env:{...str,multiple:true}
  }});
  if (v.help) {
    console.log('miniperf doctor [project.yaml] [--json] [--scenario NAME] [--profile NAME] [--browsers LIST]\n'+
      '  [--secret NAME] [--env NAME] [--provider NAME] [--model NAME] [--endpoint URL] [--api-key-env NAME]\n'+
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
  const inputs={secret:bind('secret'),env:bind('env')};
  const file=resolve(positionals[0]??'miniperf.yaml');
  let needsVisual=false,needsRuntime=false;
  if (positionals.length>1) check('project','error','Specify a single YAML project.');
  else if (!positionals.length && !existsSync(file)) check('project','warning','Pass a project path or create miniperf.yaml for project checks.');
  else try {
    const bundle=readProject(file,v.scenario,v.browsers?.split(','));
    explainDeferred(bundle);
    const {project,root,plans}=bundle;
    if (plans.some(p=>!p.steps.length)) throw Error('Empty scenario');
    check('project','ok',plans.length+' execution plan(s) parsed.');
    const {scenarios,profiles,...base}=project;
    const source=JSON.stringify([base,plans]);
    for (const [,kind,key] of source.matchAll(/(?<!\$)\$\{(secret|env)\.([a-zA-Z_]\w*)\}/g)) {
      if (!Object.hasOwn(inputs[kind as 'secret'|'env'],key)) check(kind,'error','Set '+key+' and pass --'+kind+' '+key+'.');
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
      check('variables','error',error instanceof DatasetExhausted?error.diagnostic.message:
        'Check --profile, bindings, dataset paths and variable definitions.');
    }
    for (const plan of plans) {
      const needs=requirements(plan.steps,plan.executor==='http');
      needsRuntime ||= needs.runtime;
      needsVisual ||= needs.runtime&&plan.executor!=='http';
      const config=browserConfiguration(project,plan.scenario).options;
      if (project.tools||project.mcp||['executablePath','wsEndpoint','cdp','trace','video','har','recording'].some(k=>k in config)) {
        check('trust','warning','Review project tools and browser settings before running with --trust-tools.');
      }
      if (!needs.browser) continue;
      for (const raw of plan.browsers) {
        const name=raw.toLowerCase()==='edge'?'msedge':raw.toLowerCase();
        if (config.cdp||config.wsEndpoint)
          check('browser','warning','Remote '+name+' session configured. Verify connectivity separately.');
        else if (config.executablePath!==undefined) {
          const found=typeof config.executablePath==='string' && await installed(config.executablePath);
          check('browser',found?'ok':'error',found?'Found custom '+name+' binary.':'Check browser.executablePath and execute permissions.');
        } else {
          const found=await browserInstalled(name,config.headless!==false);
          check('browser',found?'ok':'error',found?'Found '+name+'.':'Install '+name+' with npx playwright-core install '+name+' or select another --browsers value.');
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
  if (!selected) {
    if (v.provider!==undefined||needsRuntime||key||v.model||v.endpoint) check('provider','error','Select --provider NAME from miniperf ai discover.');
  } else {
    if (selected.installed===false) check('provider','error',selected.detail);
    else if (needsVisual&&requiresAcp(selected.name)) check('provider','warning',acpRequirement);
    if (selected.name==='openai'&&!key) check('provider','error',selected.detail);
    try {
      createProvider({provider:selected.name,model:v.model,endpoint:v.endpoint,apiKey:key?'configured':undefined,signal:new AbortController().signal});
    } catch {check('provider','error',selected.installed===null?selected.detail:'Check agent options. Omit --endpoint and use installed credentials.');}
  }
  const ok=!checks.some(c=>c.status==='error');
  if (v.json) console.log(JSON.stringify({ok,checks,providers:items,browsers}));
  else {
    for (const c of checks) console.log('['+c.status+'] '+c.name+'  '+c.detail);
    console.log('Installed browser defaults: '+(browsers.filter(b=>b.installed).map(b=>b.name).join(', ')||'none detected'));
    providerHelp(items);
  }
  return ok?0:1;
}
