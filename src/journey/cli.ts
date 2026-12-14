import {canPackageApi} from '../portable-executors.js';
import {expandNativeApi} from './api-native-flows.js';
import {mkdirSync,writeFileSync} from 'node:fs';
import {correlationCommand,readApiFile} from './api-correlation-cli.js';
import {freeRuntimeAllowance} from './free-runtime.js';
import {runtimeDemand,sharedBudget,type estimateRuntime} from './decision-budget.js';
import {runNativeApi} from './api-native-run.js';
import {compileNativeApi,compilePortableApi} from './api-native-export.js';
import {cliTunnels} from './tunnels.js';
import {terminalQuestions} from './questions.js';
import {takeControlOptions} from '../controls/environment.js';
import {serveControlIpc} from '../controls/ipc.js';
import {ActiveControlRegistry,FileRevisionStore} from '../controls/registry.js';
import {attachTerminal} from '../terminal/index.js';
import {ResultAggregator} from '../results.js';
import {parseArgs} from '../cli-options.js';
import {resolve,dirname,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {takeBroker} from './broker.js';
import {assignmentFromEnv,readManagedSecrets,takePublicEnv,takeResourceGrant,takeTunnelOrigins} from './managed.js';
import {planJourney,compileJourney,runJourney} from './api.js';
import {createProvider} from './provider.js';

const help = `miniperf plan|compile|run [project.yaml]
  --executor NAME       Plan, compile or run native API tests for k6, jmeter, locust or gatling
  --portable            Package deterministic HTTP steps for a compatible load worker
  --correlate FILE      Compare JSON, public headers, redirects, form and text fields across recordings
  --approve-correlation REVIEW  Use a saved review.json or input digest
  --accept-correlation ID  Choose a review number or candidate ID (repeatable)
  --runtime-budget N    Authorize N API decisions with run --executor (free maximum 30)
  --explain             Show modes, guidance sources and estimated runtime decisions
  --check-free          Check MaxoPerf allowance with plan, without sending the project
  --show-guidance       Include raw guidance text with --explain
  --directive TEXT      Append a temporary AI directive (repeatable)
  --preview             Compile offline without writing a lock
  --step ID             Compile one AI leaf by ID, path or ordinal
  --until ID            Compile through a leaf in one scenario
  --changed             Recompile changed steps
  --ask                 Resolve ambiguous live clicks locally via stdin
  --live                Execute one browser scenario once during compilation
  --evaluate-runtime    Allow runtime AI decisions with masked screenshots during --live compilation
  --suggest-pages       Preview local page maps with --live --json
  --share-page          Send accessible button and link names to the compile provider
  --progress            Stream compilation decisions or runtime receipts on stderr
  HTTP ramps            Set rampWorkers with rampUp for independent starts on each worker
  Live users            Set initialConcurrency and a timed duration, then enter a target under c
  Interactive run       c controls · t next target · p pause · r resume · s stop · y confirm
  --scenario NAME       Select one scenario
  --browsers LIST       Comma-separated browser matrix
  --tunnel NAME=ENV     Bind a ready tunnel origin from an environment variable
  --expose NAME=PORT    Publish a loopback port through a temporary public tunnel
  --profile NAME        Select configuration profile
  --worker-partition I/N  Managed frozen run with zero-based worker I of N
  --frozen              Require reviewed AI actions without recompiling
  --project-revision SHA256  Check a local frozen project and pin its results for upload
  --provider NAME       Use the same provider for both phases
  --compile-provider NAME  Compiler only, with --compile-model, --compile-endpoint, --compile-api-key-env
  --runtime-provider NAME  Evaluator only, with --runtime-model, --runtime-endpoint, --runtime-api-key-env
  --runtime-provider maxoperf  Use free accountless visual or API evaluation
  --stream              Receive HTTP model replies as SSE for a shared provider
  --compile-stream      Stream only the compiler provider
  --runtime-stream      Stream only the evaluator provider
  --endpoint URL        Inference API base URL
  --model NAME          Inference model
  --api-key-env NAME    Read provider key from this environment variable
  --secret NAME         Bind one named secret from the environment (repeatable)
  --env NAME            Expose one named environment variable (repeatable)
  --allow-generated      Execute model-generated actions without frozen replay
  --trust-tools         Allow the project's tools and hooks to execute
  --output DIR          Save measured samples to this directory
  --plain               Stream outcomes instead of opening the terminal dashboard
  --json                Write machine-readable output (versioned for plan and compile)

HTTP reads run once by default. For bodyless GET or HEAD requests only,
request.retry can set attempts, delayMs and statuses. See examples/journey/retry.yaml.`;

function bindings(names:string[]=[]){
  return Object.fromEntries(names.map(name=>{
    if(!/^[a-zA-Z_]\w*$/.test(name)||process.env[name]===undefined) throw Error('Missing environment binding: '+name);
    return [name,process.env[name]!];
  }));
}

export async function journeyCommand(command:string,args:string[]) {
  const secretFd=process.env.MAXOPERF_SECRET_FD;
  delete process.env.MAXOPERF_SECRET_FD;
  if(secretFd!==undefined&&secretFd!=='3')throw Error('Invalid managed secret descriptor');
  const resourceGrant=takeResourceGrant();
  const tunnelOrigins=takeTunnelOrigins();
  const publicEnv=takePublicEnv();
  const str={type:'string'} as const, flag={type:'boolean'} as const;
  const {values:v,positionals}=parseArgs({args,allowPositionals:true,options:{
    correlate:str,'approve-correlation':str,'accept-correlation':{...str,multiple:true},'runtime-budget':str,executor:str,portable:flag,explain:flag,'check-free':flag,'show-guidance':flag,directive:{...str,multiple:true},
    'project-revision':str,'worker-partition':str,'suggest-pages':flag,ask:flag,help:{...flag,short:'h'},json:flag,plain:flag,progress:flag,live:flag,'evaluate-runtime':flag,'share-page':flag,preview:flag,step:str,until:str,changed:flag,scenario:str,browsers:str,profile:str,frozen:flag,
    'compile-provider':str,'compile-model':str,'compile-endpoint':str,'compile-api-key-env':str,
    'runtime-provider':str,'runtime-model':str,'runtime-endpoint':str,'runtime-api-key-env':str,
    stream:flag,'compile-stream':flag,'runtime-stream':flag,provider:str,endpoint:str,model:str,'api-key-env':str,'allow-generated':flag,'trust-tools':flag,output:str,
    tunnel:{...str,multiple:true},expose:{...str,multiple:true},secret:{...str,multiple:true},env:{...str,multiple:true}
  }});
  if(v['check-free']&&(command!=='plan'||assignmentFromEnv()||
      Object.keys(v).some(name=>!['check-free','executor','runtime-endpoint','scenario','browsers','profile','directive','explain','show-guidance','json','plain','help'].includes(name))))
    throw Error('Use --check-free with a local journey plan and optional --runtime-endpoint');
  if(v['evaluate-runtime']&&(command!=='compile'||!v.live)) throw Error('Use --evaluate-runtime with compile --live');
  if(v['suggest-pages']&&(command!=='compile'||!v.live||!v.json)) throw Error('Use --suggest-pages with compile --live --json');
  if(v.ask&&(command!=='compile'||!v.live)) throw Error('Use --ask with compile --live');
  if(v.help&&!secretFd&&!tunnelOrigins&&!resourceGrant){console.log(help);return 0;}
  if(positionals.length>1) throw Error('Expected one project file');
  const file=resolve(positionals[0]??'miniperf.yaml');
  const broker=takeBroker();
  const assignment=command==='run'?assignmentFromEnv():undefined;
  if(secretFd&&broker)throw Error('Managed secret bindings cannot be used with a runtime broker');
  if(assignment?.captureErrorBodies||resourceGrant||assignment?.shared||publicEnv||broker||secretFd||tunnelOrigins||(assignment&&v.tunnel)){
    // Public bindings and broker grants are reviewed together. Permit output
    // and worker controls, never a local override of the reviewed inputs.
    const allowed=['frozen','json','plain','progress','output','worker-partition'];
    if(!assignment||!v.frozen||Object.keys(v).some(name=>!allowed.includes(name)))
      throw Error('Managed capture, public environment, secret bindings, tunnel origins or runtime broker require an isolated frozen assignment');
    if(resourceGrant){
      if(secretFd||broker||!tunnelOrigins)throw Error('Incompatible managed MCP resource grant');
      assignment.resourceGrant=resourceGrant;
    }
    if(broker)assignment.broker=broker;
  }
  if(v.correlate!==undefined||v['approve-correlation']!==undefined||v['accept-correlation']){
    const plan=command==='plan';
    const allowed=['json','correlate','output',...(plan?['compile-provider','compile-model','compile-endpoint',
      'compile-api-key-env','compile-stream']:['approve-correlation','accept-correlation'])];
    const digest=v['approve-correlation'],ids=v['accept-correlation'];
    if(plan&&v.output!==undefined&&!v.output.endsWith('.json'))throw Error('Save the correlation review to a new .json file');
    if(assignmentFromEnv()||!v.correlate?.trim()||Object.keys(v).some(k=>!allowed.includes(k))||
       !plan&&(command!=='compile'||!digest||!ids?.length||!v.output?.trim()))
      throw Error('Use plan --correlate FILE or compile --correlate FILE --approve-correlation HASH --accept-correlation ID --output DIR');
    const controller=new AbortController();
    const stop=()=>controller.abort();
    process.on('SIGINT',stop);
    process.on('SIGTERM',stop);
    try{
      const {signal}=controller;
      const config=plan?role('compile-'):undefined;
      const key=config?.key;
      const apiKey=key?bindings([key])[key]:undefined;
      if(key&&!apiKey)throw Error('Empty provider key binding');
      return await correlationCommand({file,recordings:v.correlate,json:v.json,signal,reviewFile:plan?v.output:undefined,
        provider:config?createProvider({...config,apiKey,signal,inheritAgentKey:false}):undefined,
        approval:plan?undefined:{digest:digest!,ids:ids!,output:v.output!}});
    }finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
  }
  if(v.executor!==undefined&&!['k6','jmeter','locust','gatling'].includes(v.executor))
    throw Error('Choose --executor k6, jmeter, locust or gatling');
  if(v.portable&&(!canPackageApi(v.executor)||!['plan','compile'].includes(command)))
    throw Error('Use --portable with plan or compile --executor k6, jmeter, locust or gatling');
  if(v['runtime-budget']!==undefined&&(command!=='run'||v.executor===undefined))
    throw Error('Use --runtime-budget with run --executor');
  const onUsage=(usage:{remaining:number;freeRemaining:number;resetAt:string})=>
    console.error(v.json?JSON.stringify({runtimeAI:usage}):'Free decisions remaining '+usage.freeRemaining+' · run remaining '+usage.remaining+' · reset '+usage.resetAt);
  function printAllowance(freeRuntime:Awaited<ReturnType<typeof freeRuntimeAllowance>>&ReturnType<typeof runtimeDemand>){
    const {code,remaining,freeRemaining,resetAt,initialDecisions,peakDemand}=freeRuntime;
    console.log('Free decisions remaining '+freeRemaining+' · per-run limit '+remaining+' · reset '+resetAt+' · no reservation');
    const available=Math.min(remaining,freeRemaining);
    if(code==='exhausted') console.log('Free runtime allowance exhausted. Choose another runtime provider or retry after reset.');
    else if(initialDecisions!==null&&initialDecisions>available) console.log('Initial demand exceeds the available decisions. Reduce the workload or compile repeated checks.');
    else if(peakDemand===null) console.log('Decision demand is unknown. Check the duration and loop bounds.');
    else if(peakDemand>available) console.log('Follow-up decisions may exceed the available allowance.');
  }
  if(v.executor!==undefined&&command==='run'){
    const allowed=['executor','allow-generated','runtime-budget','runtime-provider','runtime-model',
      'runtime-endpoint','runtime-api-key-env','runtime-stream','json'];
    const unsupported=Object.keys(v).find(k=>k!=='plain'&&!allowed.includes(k));
    if(unsupported)throw Error('Unsupported --'+unsupported+' with run --executor.'+
      (unsupported==='provider'?' Use --runtime-provider and --runtime-budget after reviewing the plan.':''));
    if(assignmentFromEnv()||!v['allow-generated'])
      throw Error('Use local run --executor with --allow-generated after reviewing the plan');
    const config=role('runtime-');
    const free=config?.provider==='maxoperf';
    if(free&&(config.key||config.model||config.stream))throw Error('Free runtime does not accept a model or API key, or streaming');
    const budget=v['runtime-budget'];
    if(config?!budget||!/^([1-9]\d{0,4}|100000)$/.test(budget):budget!==undefined)
      throw Error('Set --runtime-provider and --runtime-budget (1–100000) together');
    const controller=new AbortController();
    const stop=()=>controller.abort();
    process.on('SIGINT',stop);
    process.on('SIGTERM',stop);
    try{
      const {signal}=controller;
      const key=config?.key;
      const apiKey=key?bindings([key])[key]:undefined;
      if(key&&!apiKey)throw Error('Empty provider key binding');
      const freeRuntime=free?{origin:config.endpoint,maxCalls:Number(budget),onUsage}:undefined;
      const runtime=config&&!free?{allowRuntime:true,maxCalls:Number(budget),secrets:apiKey?[apiKey]:[],
        provider:createProvider({...config,apiKey,signal,inheritAgentKey:false})}:undefined;
      const result=await runNativeApi(expandNativeApi(await readApiFile(file,16*1024*1024),dirname(file)).yaml,v.executor,{signal,allowGenerated:true,runtime,freeRuntime});
      console.log(v.json?JSON.stringify(result):[
        result.ok?'PASS':'FAIL',v.executor,result.observed.requests+' requests',
        result.observed.failed+' failed samples',result.runtime.passed+'/'+result.summary.runtimeCalls+' runtime checks passed'
      ].join(' · '));
      return result.ok?0:3;
    }finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
  }
  if(v.executor!==undefined){
    if(!['plan','compile'].includes(command)||assignmentFromEnv()||
       Object.keys(v).some(k=>!['executor','json','portable',...(v['check-free']?['check-free','runtime-endpoint']:[]),...(command==='compile'?['output','compile-provider','compile-model','compile-endpoint','compile-api-key-env','compile-stream']:[])].includes(k)))
      throw Error('Use --executor with local plan or compile, optional --json and compile --output DIR');
    if(command==='compile'&&!v.output?.trim())throw Error('Use --output DIR for a new native project directory');
    if(v.output){
      const {lstat}=await import('node:fs/promises');
      const existing=await lstat(v.output).catch(error=>{if(error.code!=='ENOENT')throw error;});
      if(existing)throw Error('Use --output with a new directory');
    }
    const config=role('compile-');
    const source=await readApiFile(file,16*1024*1024);
    let {yaml}=expandNativeApi(source,dirname(file));
    let compileCalls=0;
    if(command==='plan'){
      const {previewApiIntent}=await import('./api-intent.js');
      ({yaml,compileCalls}=previewApiIntent(yaml));
    }
    if(config){
      const controller=new AbortController();
      const stop=()=>controller.abort();
      process.on('SIGINT',stop);
      process.on('SIGTERM',stop);
      try{
        const {signal}=controller;
        const apiKey=config.key?bindings([config.key])[config.key]:undefined;
        if(config.key&&!apiKey)throw Error('Empty provider key binding');
        const {materializeApiIntent}=await import('./api-intent.js');
        yaml=await materializeApiIntent(yaml,createProvider({...config,apiKey,signal,inheritAgentKey:false}),signal,{portable:v.portable,executor:v.executor});
        signal.throwIfAborted();
      }finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
    }
    const {summary,files}=v.portable?await compilePortableApi(yaml,v.executor):compileNativeApi(yaml,v.executor);
    if(config||yaml!==source){
      Object.assign(files,{'reviewed.yaml':yaml});
      summary.files.push('reviewed.yaml');
    }
    if(v.output){
      const directory=resolve(v.output);
      mkdirSync(directory,{mode:0o700});
      for(const [name,source] of Object.entries(files))
        writeFileSync(join(directory,name),source,{mode:0o600,flag:'wx'});
    }
    const freeRuntime=v['check-free']?{...await freeRuntimeAllowance({origin:v['runtime-endpoint']}),
      initialDecisions:summary.runtimeCalls,peakDemand:summary.runtimeCalls}:undefined;
    console.log(v.json?JSON.stringify({schemaVersion:'1.0.0',...summary,...(compileCalls?{compileCalls}:{}),...(freeRuntime?{freeRuntime}:{})}):[
      ...(compileCalls?[compileCalls+' planned compile calls · no provider contacted']:[]),
      summary.executor+' · '+summary.scenario+' · '+summary.users+' users × '+summary.iterations+' iterations',
      summary.requests+' planned requests · up to '+summary.runtimeCalls+' runtime decisions',
      (v.output?'Wrote ':'Would write ')+summary.files.join(', ')
    ].join('\n'));
    if(!v.json&&freeRuntime)printAllowance(freeRuntime);
    return 0;
  }
  if(v.output!==undefined&&command!=='run')
    throw Error('To export native files use compile --executor k6 --output scripts. Journey compilation writes its lock beside the project.');
  if(v['worker-partition']!==undefined){
    const match=/^(0|[1-9]\d*)\/([1-9]\d*)$/.exec(v['worker-partition']);
    if(!assignment||!match) throw Error('Expected managed worker partition INDEX/COUNT');
    assignment.partition={index:Number(match[1]),count:Number(match[2])};
  }
  if(v['project-revision']!==undefined&&command!=='run')throw Error('Use --project-revision with run --frozen');
  if(v.expose&&assignmentFromEnv())throw Error('Managed assignments cannot expose local ports');
  if(v.live&&(v.preview||v.frozen))throw Error('Live compilation cannot use preview or frozen mode');
  if((v.tunnel||v.expose)&&command!=='run'&&!v.live&&!(command==='compile'&&v.tunnel&&!v.expose&&v['trust-tools']))throw Error('Use tunnel bindings with run or compile --live');
  const selection={profile:v.profile,directives:v.directive,scenario:v.scenario,browsers:v.browsers?.split(',')};
  const selected=v.step!==undefined||v.until!==undefined;
  if(command==='plan'&&v.progress)throw Error('Use --progress with compile or run');
  if(command!=='compile'&&(selected||v.changed||v.preview||v.live||v['share-page'])) throw Error('Use compile for partial selection or preview');
  if(command!=='plan'&&(v.explain||v['show-guidance'])) throw Error('Use plan for --explain and --show-guidance');
  function role(prefix:''|'compile-'|'runtime-'){
    if(prefix==='runtime-'&&v['check-free'])return;
    const provider=v[`${prefix}provider`],model=v[`${prefix}model`],endpoint=v[`${prefix}endpoint`],key=v[`${prefix}api-key-env`];
    const fields=[provider,model,endpoint,key];
    const stream=v[`${prefix}stream`];
    if(!stream&&fields.every(value=>value===undefined)) return;
    if((command==='plan'&&!(v.correlate&&prefix==='compile-'))||(prefix==='runtime-'&&command!=='run'&&!v['evaluate-runtime'])) throw Error('Provider options do not apply to '+command);
    if(!provider||fields.some(value=>value!==undefined&&!value.trim())) throw Error('Supply --'+prefix+'provider and nonempty settings');
    if(key&&!/^[a-zA-Z_]\w*$/.test(key)) throw Error('Invalid provider key binding');
    return {provider,model,endpoint,key,stream};
  }
  const shared=role(''),compiler=role('compile-'),runtime=role('runtime-');
  if(shared&&(compiler||runtime)) throw Error('Choose a shared provider or separate providers');
  if(command==='plan'){
    const engines:string[]=[],estimates:ReturnType<typeof estimateRuntime>[]=[];
    const summary=planJourney(file,{...selection,explain:v.explain,showGuidance:v['show-guidance'],
      onPlan:v.json&&!v['check-free']?undefined:(executor,estimate)=>{engines.push(executor);estimates.push(estimate);}});
    const freeRuntime=v['check-free']
      ?{...await freeRuntimeAllowance({origin:v['runtime-endpoint']}),...runtimeDemand(estimates)}
      :undefined;
    if(v.json) console.log(JSON.stringify({schemaVersion:'1.0.0',scenarios:summary,...(freeRuntime?{freeRuntime}:{})}));
    else for(const [index,s] of summary.entries()) {
      const http=engines[index]==='http';
      const quantity=(n:number|null,noun:string)=>(n??'unknown')+' '+noun+(n===1?'':'s');
      console.log(s.name+' · '+quantity(s.steps,'step')+' · '+quantity(s.concurrency,'user')+(http?'':' per browser')+
      (s.initialConcurrency===undefined?'':' · starting '+s.initialConcurrency+' per browser')+
      (s.iterations===null?'':' × '+quantity(s.iterations,'iteration'))+
      (s.rampMs?' · ramp '+s.rampMs+' ms':'')+
      (s.rampWorkers?' across '+quantity(s.rampWorkers,'worker')+' independently':'')+
      (s.durationMs?' · duration '+s.durationMs+' ms':'')+
      (s.arrivalRate?' · '+s.arrivalRate+' starts/s':'')+' · '+(http?'HTTP journey'+(s.driver?' · '+s.driver:''):s.browsers.join(', ')));
      if(s.coordination) console.log('  Shared state · use one managed worker or an explicit SDK coordinator across partitions');
      if(s.tunnels?.length) console.log('  Required tunnels · '+s.tunnels.join(', '));
      const estimate=s.runtimeAI??estimates[index];
      if(s.runtimeAI||estimate.perIteration!==0){
        const {initialDecisions,peakDemand,perIteration}=estimate;
        console.log('  Runtime AI · '+quantity(perIteration,'step')+' per user iteration · '+
          quantity(initialDecisions,'initial decision')+' · '+quantity(peakDemand,'decision')+' at peak demand');
      }
      for(const use of s.pageUses??[])
        console.log('  '+use.path+' · '+JSON.stringify(use.target)+' · '+JSON.stringify(use.file)+' · '+use.stamp.slice(0,12));
      for(const item of s.resolution??[]){
        const {source}=item;
        const chain=source.calls.map(f=>JSON.stringify(f)).join(' → ')||'project';
        console.log('  '+item.path+' · '+item.mode+' ('+item.modeSource+')'+(item.compiled?' · compiled action '+item.compiled:'')+' · '+chain+' '+source.path);
        for(const entry of item.guidance){
          const origin=entry.file?JSON.stringify(entry.file):'directive '+(entry.index+1);
          console.log('    '+entry.scope+' · '+origin+('text' in entry?' · '+JSON.stringify(entry.text):''));
        }
      }
    }
    const budget=summary[0]?.runtimeAI?.runBudget??(estimates.some(e=>e.perIteration!==0)?sharedBudget(estimates):undefined);
    if(!v.json&&budget) console.log('Shared runtime AI limit · '+budget.decisionsPerRun+' decisions per run · '+budget.status);
    if(!v.json&&freeRuntime)printAllowance(freeRuntime);
    return 0;
  }
  const ipcOptions=takeControlOptions(command==='run'&&!assignment);
  if(ipcOptions&&command!=='run') throw Error('Journey controls require run');
  const controller=new AbortController();
  const {signal}=controller;
  const stop=()=>controller.abort();
  // A managed supervisor escalates from graceful SIGINT to cancellation via SIGTERM.
  const drain=assignment?new AbortController():undefined;
  const interrupt=()=>drain&&!drain.signal.aborted?drain.abort():stop();
  process.on('SIGINT',interrupt);
  process.on('SIGTERM',stop);
  try {
    const configure=(config:ReturnType<typeof role>)=>{
      if(!config) return;
      const {key,...options}=config;
      const apiKey=key?(v.preview?'preview':bindings([key])[key]):undefined;
      if(key&&!apiKey) throw Error('Empty provider key binding');
      const client=createProvider({...options,signal,apiKey,inheritAgentKey:config===shared});
      if(!v.preview) return client;
    };
    const free=runtime?.provider==='maxoperf';
    if(free&&(runtime.key||runtime.model||runtime.stream)) throw Error('Free runtime does not accept a model or API key, or streaming');
    const source=shared??compiler;
    const settings={...selection,tunnels:tunnelOrigins??(v.tunnel||v.expose?cliTunnels(v.tunnel,v.expose):undefined),signal,trustTools:v['trust-tools'],secrets:secretFd?await readManagedSecrets(signal):v.preview?{}:bindings(v.secret),
      env:v.preview?{}:publicEnv??bindings(v.env),
      frozen:v.frozen,provider:configure(shared),compileProvider:configure(compiler),runtimeProvider:free?undefined:configure(runtime),
      freeRuntime:free?{origin:runtime.endpoint,onUsage}:undefined,
      providerId:source?[source.provider,source.model].filter(Boolean).join('/'):undefined};
    if(command==='compile'){
      const {steps,scenarios,suggestions}=await compileJourney(file,{
        ...settings,evaluateRuntime:v['evaluate-runtime'],
        onRuntimeReceipt:v.progress?receipt=>console.error(v.json?JSON.stringify({runtimeReceipt:receipt}):
          receipt.path+' · '+receipt.outcome+' · '+receipt.decisions+' decisions · '+receipt.reasonCode):undefined,
        suggestPages:v['suggest-pages'],onQuestion:v.ask?terminalQuestions(!!v.json):undefined,live:v.live,sharePage:v['share-page'],allowGenerated:v['allow-generated'],profile:v.profile,
        preview:v.preview,step:v.step,until:v.until,changed:v.changed,
        onProgress:v.progress?event=>console.error(v.json?JSON.stringify(event):
          JSON.stringify(event.scenario)+' · '+event.path+' · '+event.mode+' · '+event.decision):undefined
      });
      console.log(v.json?JSON.stringify({schemaVersion:'1.0.0',steps,scenarios,suggestions}):'Compiled '+steps+' steps');
      return 0;
    }
    const directory=resolve(v.output??join(dirname(file),'.miniperf','results',randomUUID()));
    const interactive=!v.progress&&!v.json&&!v.plain&&process.stdin.isTTY&&process.stdout.isTTY;
    const controls=ipcOptions?new ActiveControlRegistry({runId:ipcOptions.runId,sessionId:ipcOptions.sessionId??randomUUID(),
      store:new FileRevisionStore(join(directory,'control-'+ipcOptions.runId))}):
      interactive&&!assignment?new ActiveControlRegistry({runId:randomUUID(),sessionId:randomUUID()}):undefined;
    const aggregator=new ResultAggregator();
    const terminal=interactive?attachTerminal({aggregator,onStop:stop,controls:assignment?undefined:controls}):undefined;
    const result=await (async()=>{
      let ipc:Awaited<ReturnType<typeof serveControlIpc>>|undefined;
      try {
        if(controls&&ipcOptions) ipc=await serveControlIpc(controls,ipcOptions);
        const report=await runJourney(file,{...settings,projectRevision:v['project-revision'],assignment,controls,drainSignal:drain?.signal,directory,profile:v.profile,allowGenerated:v['allow-generated'],
          onRuntimeReceipt:v.progress?receipt=>console.error(v.json?JSON.stringify({runtimeReceipt:receipt}):
            receipt.path+' · user '+receipt.userId+' · '+receipt.outcome+' · '+receipt.decisions+' decisions · '+receipt.reasonCode):undefined,
          onExecutionStart:terminal?.refresh,
          sample:v.json?undefined:s=>{
            if(terminal) {aggregator.add(s);terminal.refresh();}
            else console.log(s.scenarioRef+' · '+(s.stepLabel??s.label)+' · '+s.outcome+' · '+s.elapsedMs+' ms');
          }});
        terminal?.finish('completed');
        return report;
      } catch(error) {
        terminal?.finish('failed');
        throw error;
      } finally {try {terminal?.dispose();} finally {await ipc?.close();}}
    })();
    console.log(v.json?JSON.stringify(result):'Completed '+result.completed+' iterations. Results: '+directory);
    return 0;
  } finally {process.off('SIGINT',interrupt);process.off('SIGTERM',stop);}
}
