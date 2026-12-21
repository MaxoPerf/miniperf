import {randomUUID} from 'node:crypto';
import {dirname,join,resolve} from 'node:path';
import {CliArgumentError} from '../arguments.js';
import {parseArgs} from '../cli-options.js';
import {takeControlOptions} from '../controls/environment.js';
import {published} from '../schemas/index.js';
import {describeReceipt} from '../terminal/report.js';
import {frozenControlProject,withJourneyVerdict} from './api.js';
import {takeBroker} from './broker.js';
import {executeBrowserControls} from './browser-control-host.js';
import {executeProject} from './engine.js';
import {estimateBillable} from './decision-budget.js';
import {assignmentFromEnv,takePublicEnv} from './managed.js';
import {verifyControlExport} from './native-control-export.js';
import {createProvider} from './provider.js';
import type {ReplayReceipt} from './runtime-step.js';

const usage=`miniperf runtime serve --frozen journey.yaml --export DIR [--runtime-provider NAME] --allow-generated [--trust-tools] [--json]

Review the frozen journey and exported files first. This command runs the exported
program once and closes the loopback host on exit, cancellation or after ten
minutes. Live decisions require a provider and send it masked evidence.
For reviewed local HTTP hook code, also pass --trust-tools.
The provider can charge for live decisions.
Use --runtime-model NAME, --runtime-endpoint URL, --runtime-api-key-env NAME,
--runtime-api-key-header NAME and --runtime-stream to configure the provider.`;

export async function runtimeCommand(args:string[]){
  if(!args.length||args.length===1&&['--help','-help','-h'].includes(args[0])){
    console.log(usage);
    return 0;
  }
  if(args[0]!=='serve')throw new CliArgumentError(usage);
  const flag={type:'boolean'} as const,str={type:'string'} as const;
  const {values:v,positionals}=parseArgs({args:args.slice(1),allowPositionals:true,options:{
    help:{...flag,short:'h'},json:flag,frozen:flag,export:str,'allow-generated':flag,'trust-tools':flag,
    'runtime-provider':str,'runtime-model':str,'runtime-endpoint':str,'runtime-api-key-env':str,
    'runtime-api-key-header':str,'runtime-stream':flag
  }});
  if(v.help){console.log(usage);return 0;}
  const provider=v['runtime-provider'],model=v['runtime-model'],endpoint=v['runtime-endpoint'];
  const key=v['runtime-api-key-env'],apiKeyHeader=v['runtime-api-key-header'];
  if(positionals.length!==1||!positionals[0].trim()||!v.frozen||!v.export?.trim()||!v['allow-generated']||
     (provider!==undefined&&!provider.trim())||[model,endpoint,key,apiKeyHeader].some(value=>value!==undefined&&!value.trim())||
     (!provider&&(model!==undefined||endpoint!==undefined||key!==undefined||apiKeyHeader!==undefined||v['runtime-stream'])))
    throw new CliArgumentError(usage);
  if(provider==='maxoperf')throw new CliArgumentError('Free runtime does not authorize AI decisions.');
  if(process.env.MAXOPERF_SECRET_FD!==undefined||assignmentFromEnv()||takeBroker()||takePublicEnv()||takeControlOptions(true))
    throw new CliArgumentError('Runtime serve requires a local journey without managed bindings.');
  if(['MINIPERF_RUNTIME_TOKEN','MINIPERF_RUNTIME_PORT','MINIPERF_RUNTIME_PROTOCOL'].some(name=>process.env[name]!==undefined))
    throw new CliArgumentError('Runtime serve issues its own session. Remove inherited runtime credentials.');
  if(key&&(!/^[a-zA-Z_]\w*$/.test(key)||!process.env[key]))
    throw new CliArgumentError('Missing or invalid --runtime-api-key-env binding.');

  const stop=new AbortController();
  const cancel=()=>stop.abort();
  process.on('SIGINT',cancel);
  process.on('SIGTERM',cancel);
  const signal=AbortSignal.any([stop.signal,AbortSignal.timeout(600000)]);
  try{
    const file=resolve(positionals[0]);
    const project=await frozenControlProject(file,signal);
    if(v['trust-tools']&&!project.plans[0].nativeHookBundle)throw new CliArgumentError('--trust-tools requires reviewed native HTTP hooks.');
    if(project.plans[0].nativeHookBundle&&!v['trust-tools'])throw new CliArgumentError('Review native hooks and pass --trust-tools.');
    const {executor,files}=verifyControlExport(project,resolve(v.export));
    const demand=estimateBillable(project.plans[0]).peakDemand;
    if(!provider&&demand!==0)throw new CliArgumentError('Live runtime decisions require an explicit --runtime-provider.');
    const client=provider?createProvider({provider,model,endpoint,apiKey:key?process.env[key]:undefined,
      apiKeyHeader,stream:v['runtime-stream'],inheritAgentKey:false,signal}):undefined;
    signal.throwIfAborted();
    const directory=join(dirname(file),'.miniperf','results',randomUUID());
    const receipts:ReplayReceipt[]=[];
    const result=await withJourneyVerdict(signal,onOutput=>executeProject(project,{trustTools:v['trust-tools'],signal,directory,onOutput,provider:client,onRuntimeReceipt:receipt=>{
      receipts.push(receipt);
      if(!v.json)console.log(describeReceipt(receipt));
    }},undefined,undefined,files,executeBrowserControls));
    console.log(v.json?JSON.stringify(published('journey-run-result',{
      schemaVersion:'1.0.0',...result,executor,receipts
    })):'Completed '+result.completed+' iteration'+(result.completed===1?'':'s')+' on '+executor+'. Results: '+directory);
    return 0;
  }finally{
    process.off('SIGINT',cancel);
    process.off('SIGTERM',cancel);
  }
}
