import {parseArgs} from 'node:util';
import {resolve,dirname,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {fields,readProject} from './project.js';
import {compileSteps,lockPath} from './compile.js';
import {executeProject} from './engine.js';
import {createProvider} from './provider.js';

function countSteps(steps:unknown[]):number {
  return steps.reduce<number>((total,step)=>{
    const row=fields(step,'step');
    if(Array.isArray(row.steps)) return total+countSteps(row.steps);
    return total+1;
  },0);
}

const help = `miniperf plan|compile|run [project.yaml]
  --scenario NAME       Select one scenario
  --browsers LIST       Comma-separated browser matrix
  --profile NAME        Select configuration profile
  --frozen              Require reviewed AI actions without recompiling
  --provider NAME       Explicit provider for compilation or runtime
  --endpoint URL        Inference API base URL
  --model NAME          Inference model
  --api-key-env NAME    Read provider key from this environment variable
  --secret NAME         Bind one named secret from the environment (repeatable)
  --env NAME            Expose one named environment variable (repeatable)
  --allow-generated      Execute model-generated actions without frozen replay
  --trust-tools         Allow the project's tools and hooks to execute
  --output DIR          Save measured samples to this directory
  --json                Write machine-readable output`;

function bindings(names:string[]=[]){
  return Object.fromEntries(names.map(name=>{
    if(!/^[a-zA-Z_]\w*$/.test(name)||process.env[name]===undefined) throw Error('Missing environment binding: '+name);
    return [name,process.env[name]!];
  }));
}

export async function journeyCommand(command:string,args:string[]) {
  const str={type:'string'} as const, flag={type:'boolean'} as const;
  const {values:v,positionals}=parseArgs({args,allowPositionals:true,options:{
    help:{...flag,short:'h'},json:flag,scenario:str,browsers:str,profile:str,frozen:flag,
    provider:str,endpoint:str,model:str,'api-key-env':str,'allow-generated':flag,'trust-tools':flag,output:str,
    secret:{...str,multiple:true},env:{...str,multiple:true}
  }});
  if(v.help){console.log(help);return 0;}
  if(positionals.length>1) throw Error('Expected one project file');
  const file=resolve(positionals[0]??'miniperf.yaml');
  const bundle=readProject(file,v.scenario,v.browsers?.split(','));
  const summary=bundle.plans.map(({name,browsers,concurrency,iterations,steps})=>({name,browsers,concurrency,iterations,steps:countSteps(steps)}));
  if(command==='plan'){
    if(v.json) console.log(JSON.stringify({scenarios:summary}));
    else for(const s of summary) console.log(s.name+' · '+s.steps+' steps · '+s.concurrency+' users × '+s.iterations+' iterations per browser · '+s.browsers.join(', '));
    return 0;
  }
  const controller=new AbortController();
  const {signal}=controller;
  const stop=()=>controller.abort();
  process.on('SIGINT',stop);
  process.on('SIGTERM',stop);
  try {
    const key=v['api-key-env'];
    const provider=v.provider?createProvider({provider:v.provider,signal,model:v.model,endpoint:v.endpoint,apiKey:key?bindings([key])[key]:undefined}):undefined;
    const generated:string[]=[];
    for(const plan of bundle.plans) {
      plan.steps=await compileSteps(plan.steps,{file,scenario:plan.name,frozen:v.frozen??false,signal,
        onProviderActions:id=>generated.push(plan.name+'.'+id),
        provider:provider?.compile,providerId:v.provider?[v.provider,v.model].filter(Boolean).join('/'):undefined});
    }
    if (command==='run' && generated.length && !v.frozen && !v['allow-generated']) {
      throw Error('Review generated actions in '+lockPath(file)+' for '+generated.join(', ')+'. Run with --frozen after review, or explicitly opt into --allow-generated.');
    }
    if(command==='compile'){
      const steps=bundle.plans.reduce((sum,p)=>sum+countSteps(p.steps),0);
      console.log(v.json?JSON.stringify({steps,scenarios:bundle.plans.map((p,i)=>({...summary[i],steps:countSteps(p.steps)}))}):'Compiled '+steps+' steps');
      return 0;
    }
    const directory=resolve(v.output??join(dirname(file),'.miniperf','results',randomUUID()));
    const result=await executeProject(bundle,{signal,directory,profile:v.profile,provider,
      trustTools:v['trust-tools'],secrets:bindings(v.secret),env:bindings(v.env),
      sample:v.json?undefined:s=>console.log(s.scenarioRef+' · '+(s.stepLabel??s.label)+' · '+s.outcome+' · '+s.elapsedMs+' ms')});
    console.log(v.json?JSON.stringify(result):'Completed '+result.completed+' iterations. Results: '+directory);
    return 0;
  } finally {process.off('SIGINT',stop);process.off('SIGTERM',stop);}
}
