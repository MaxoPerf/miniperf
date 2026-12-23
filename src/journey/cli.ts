import {canPackageApi,nativeApiExecutorList} from '../portable-executors.js';
import {parse as parseYaml} from 'yaml';
import {isDeepStrictEqual} from 'node:util';
import {expandNativeApi} from './api-native-flows.js';
import {closeSync,existsSync,mkdirSync,openSync,readFileSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {correlationCommand,readApiFile} from './api-correlation-cli.js';
import {parseCorrelationJson} from './api-correlation.js';
import {freeRuntimeAllowance,freeExhaustedAdvice} from './free-runtime.js';
import {runtimeAiMessage,runtimeAiWarning,runtimeDemand,sharedBudget,type estimateRuntime} from './decision-budget.js';
import {runNativeApi} from './api-native-run.js';
import {apiExecutionCount,apiNativeGroups,previewApiGroups,runNativeApiGroups} from './api-native-groups.js';
import {apiSourceMap,compileNativeApi,compileNativeShard,compilePortableApi} from './api-native-export.js';
import {cliTunnels} from './tunnels.js';
import {terminalQuestions} from './questions.js';
import {takeControlOptions} from '../controls/environment.js';
import {serveControlIpc} from '../controls/ipc.js';
import {ActiveControlRegistry,FileRevisionStore} from '../controls/registry.js';
import {attachTerminal} from '../terminal/index.js';
import {describeReceipt} from '../terminal/report.js';
import {attachPlainTerminal} from '../terminal/plain.js';
import {closingLines,criteriaTable,failureBlocks,shellQuote,writeLastRun} from './failures.js';
import {liveWindowMs,ResultAggregator} from '../results.js';
import {parseArgs} from '../cli-options.js';
import {resolve,dirname,join,basename} from 'node:path';
import {randomUUID} from 'node:crypto';
import {takeBroker} from './broker.js';
import {assignmentFromEnv,readManagedSecrets,takePublicEnv,takeResourceGrant,takeTunnelOrigins} from './managed.js';
import {describeAction,describeControl,loadProfile,stepTree} from '../terminal/plan.js';
import {detectLook,safe,transliterate} from '../terminal/chart.js';
import {pausable} from './breakpoints.js';
import {countSteps,fields,isBrowserDriver,readProject,summarizeControls} from './project.js';
import {resolveSecrets} from './secret-defaults.js';
import {nativeControlExport} from './native-control-export.js';
import {planJourney,compileJourney,runJourney,frozenControlProject,requireControlDriver} from './api.js';
import {finishRun,loadRecordedResponses,newDeterministicRun,seedFor} from './deterministic-replay.js';
import {describeDrift,fileStore} from './baseline-diff.js';
import {readFile} from 'node:fs/promises';
import {checkProject} from './engine.js';
import {redactRecordings} from './api-autolink.js';
import {createProvider} from './provider.js';
import {resolveJudgeSettings} from './judge.js';
import {applyAiDefaults,expandProfile,resolveAi} from './provider-defaults.js';
import {deterministic} from './deterministic.js';

// Expansion may re-serialise an unchanged project. Only a different project is a reviewed one.
function sameProject(a:string,b:string){
  try{return a===b||isDeepStrictEqual(parseYaml(a),parseYaml(b));}catch{return false;}
}

const help = `miniperf plan|compile|run [project.yaml]
  --executor NAME       Plan, compile or run k6, jmeter, locust, gatling, playwright, selenium or k6-browser
                        For AI control journeys, match execution.driver. Compile and review the lock first
                        Export with compile --frozen --executor NAME --output DIR
                        Start the reviewed export with runtime serve --frozen project.yaml --export DIR
                        --runtime-provider NAME --allow-generated
  --portable            Package deterministic HTTP steps for a compatible load worker
  --correlate           With compile: probe the target twice and link a value an earlier response returns to the request that needs it
                        Ordinary compilation does not probe the target
  --save-recordings FILE  With compile --correlate: keep the recordings it made
  --correlate FILE      With compile: link from these recordings instead of probing. With plan or compile --approve-correlation: compare JSON, public headers, redirects, form and text fields across recordings
  --approve-correlation REVIEW  Use a saved review.json or input digest
  --accept-correlation ID  Choose a review number or candidate ID (repeatable)
  --repair              With plan --correlate FILE: compare one fresh run of an approved project with its bindings and print drift plus reviewable repair diffs (exit 1 on drift; nothing is changed)
  --accept-ambiguous    Also allow candidates the review marks ambiguous (several producers match the same value)
  --runtime-budget N    Authorize N runtime decisions for driverless HTTP projects with run --executor (free maximum 30)
  --explain             Show modes, guidance sources and estimated runtime decisions
  --check-free          Check MaxoPerf allowance with plan, without sending the project
                        (journey plans ask your saved or env maxoperf endpoint; --executor plans do not read them. --runtime-provider maxoperf or a maxoperf profile selects it)
  --show-guidance       Include raw guidance text with --explain
  --directive TEXT      Append a temporary AI directive (repeatable)
  --preview             Compile offline without writing a lock
  --step ID             Compile one AI leaf by ID, path or ordinal
  --until ID            Compile through a leaf in one scenario
  --changed             Recompile changed steps
  --only ID             With compile --executor: recompile only this request intent (repeatable). Others keep their lock entry
  --ask                 Resolve ambiguous clicks locally via stdin during a browser pass
  --live                Always run each scenario once in a browser during compile. Without it, compile runs a browser only for lines that need page evidence, and only with --allow-generated --share-page
  --evaluate-runtime    Allow runtime AI decisions with masked screenshots during a browser pass
  --suggest-pages       Preview local page maps with --live --json
  --share-page          Send the page URL path, heading selectors, form labels and button and link names to the compile provider
  --progress            Stream compilation decisions, runtime receipts or journey outcomes on stderr
  Journey budgets       Set reporting with passfail criteria for cumulative transaction p100, hits or fail on one worker. For exactly five hits, use {subject: hits, condition: "!=", threshold: 5, stop: false}
  HTTP ramps            Set rampWorkers with rampUp for independent starts on each worker
  Live users            Set initialConcurrency and a timed duration, then enter a target under c
  Interactive run       c controls · t next target · p pause · r resume · s stop · y confirm
  --scenario NAME       Select one scenario
  --browsers LIST       Comma-separated browser matrix
  --tunnel NAME=ENV     Bind a ready tunnel origin from an environment variable
  --tunnel-token NAME=ENV  Send the connect session credential to that tunnel's MCP server
  --browser-endpoint ENV  Run browser steps on the Playwright browser server URL in this variable
  --browser-cdp ENV     Run Chromium steps on the CDP endpoint URL in this variable
  --expose NAME=PORT    Publish a loopback port through a temporary public tunnel
  --profile NAME        Select configuration profile
  --worker-partition I/N  Managed frozen run with zero-based worker I of N
  --frozen              Require reviewed AI actions without recompiling
  --strict-replay       Reject runtime AI evaluation (requires --frozen)
  --deterministic       Browser run: serve recordedResponses instead of the network, freeze Date and
                        randomness, wait out aria-busy markers. Without recordedResponses the network is live
  --baseline NAME       With --deterministic: compare a screenshot per step with .miniperf/baselines/NAME
                        (written on first use). Drift exits 3
  --update-baseline     With --deterministic: rewrite the baseline (name defaults to "default")
  --project-revision SHA256  Check a local frozen project and pin its results for upload
  --provider NAME       Kind or AI profile for both phases (miniperf ai use --help). Without flags, MINIPERF_AI_PROVIDER, "miniperf ai use" or an installed codex, claude, cursor-agent or agy applies when a step needs AI
  --compile-provider NAME  Kind or AI profile for the compiler
  --runtime-provider NAME  Kind or AI profile for the evaluator
  --judge-provider NAME    Default judge for judge: steps, with --judge-model, --judge-endpoint, --judge-api-key-env (or MINIPERF_JUDGE_PROVIDER, _MODEL, _ENDPOINT, _API_KEY_ENV)
  --runtime-provider maxoperf  Use free accountless visual or API evaluation for assertions
  --model NAME          Override for one run; per role --compile-model, --runtime-model
  --endpoint URL        Override for one run; per role --compile-endpoint, --runtime-endpoint
  --api-key-env NAME    Override for one run; per role --compile-api-key-env, --runtime-api-key-env
  --api-key-header NAME Override for one run; per role --compile-api-key-header, --runtime-api-key-header
  AI rules              Use a configured compiler or --compile-provider for rules that cannot be translated locally. Installed agents are never selected automatically for rules.
  AI controls           Pass --runtime-provider or --provider explicitly for live decisions. Saved defaults do not grant access.
  AI modes              compiled reuses a reviewed rule, compile-on-run prepares one per run
                        runtime asks on each visit, auto prefers a rule and requires approval for live use
  --stream              Receive HTTP model replies as SSE for a shared provider
  --compile-stream      Stream only the compiler provider
  --runtime-stream      Stream only the evaluator provider
  --secret NAME         Read this secret from the environment (repeatable). Names in \${secret.NAME} are found
                        automatically; set values with 'miniperf secret set NAME'
  --env NAME            Expose one named environment variable (repeatable)
  --allow-generated      Authorize native programs or model-generated actions
  --trust-tools         Allow the project's tools, hooks and plugins to execute
  --plugin NAME|FILE    Run with an engine plugin, besides the plugins of the project (repeatable)
  --cores N|auto        Run the users of a local HTTP journey on N worker threads, 1 to 64 (default: auto)
  --break STEP          Pause a local run before a step number or id (repeatable, one user)
  --allow-monitor KIND  Allow command, ssh, credential-bound or plugin monitors
  --output DIR          Save run samples or write a new native export directory
  --plain               Stream outcomes instead of opening the terminal dashboard
  --json                Write machine-readable output (versioned for plan and compile)

HTTP reads run once by default. For bodyless GET or HEAD requests only,
request.retry can set attempts, delayMs and statuses. See examples/api/journey/retry.yaml.
For built-in HTTP steps, saved request KPIs show mean time to headers (Latency in ms)
across all hops. Elapsed time also includes retry delays and response body reads.`;

function runtimeDecisionCount(count:number){
  return count+' runtime decision'+(count===1?'':'s');
}

function bindings(names:string[]=[]){
  return Object.fromEntries(names.map(name=>{
    if(!/^[a-zA-Z_]\w*$/.test(name)||process.env[name]===undefined) throw Error('Missing environment binding: '+name);
    return [name,process.env[name]!];
  }));
}

function writeNativeFiles(directory:string,files:Record<string,string>){
  mkdirSync(directory,{mode:0o700});
  for(const [name,text] of Object.entries(files))
    writeFileSync(join(directory,name),text,{mode:0o600,flag:'wx'});
}

export async function journeyCommand(command:string,args:string[]) {
  const secretFd=process.env.MAXOPERF_SECRET_FD;
  delete process.env.MAXOPERF_SECRET_FD;
  if(secretFd!==undefined&&secretFd!=='3')throw Error('Invalid managed secret descriptor');
  const resourceGrant=takeResourceGrant();
  const tunnelOrigins=takeTunnelOrigins();
  const publicEnv=takePublicEnv();
  const str={type:'string'} as const, flag={type:'boolean'} as const;
  if(args.slice(0,args.indexOf('--')>>>0).some(arg=>arg==='-o'||/^-o[\w-]+\./.test(arg)))
    throw Error("Unknown option '-o'. Native projects do not take configuration overrides. Edit the project file, or use the options in miniperf run --help.");
  // A bare --correlate on compile means: produce the recordings yourself.
  const {values:v,positionals}=parseArgs({args:args.map((a,i)=>a==='--correlate'&&command==='compile'&&(i===args.length-1||args[i+1].startsWith('-'))?'--correlate=':a),allowPositionals:true,options:{
    'no-correlate':flag,'save-recordings':str,correlate:str,'approve-correlation':str,'accept-correlation':{...str,multiple:true},'accept-ambiguous':flag,repair:flag,'runtime-budget':str,executor:str,portable:flag,explain:flag,'check-free':flag,'show-guidance':flag,directive:{...str,multiple:true},
    'project-revision':str,'worker-partition':str,'suggest-pages':flag,ask:flag,help:{...flag,short:'h'},json:flag,plain:flag,progress:flag,live:flag,'evaluate-runtime':flag,'share-page':flag,preview:flag,step:str,until:str,only:{...str,multiple:true},changed:flag,scenario:str,browsers:str,profile:str,frozen:flag,'strict-replay':flag,
    'compile-provider':str,'compile-model':str,'compile-endpoint':str,'compile-api-key-env':str,
    'compile-api-key-header':str,'runtime-api-key-header':str,'api-key-header':str,
    'judge-provider':str,'judge-model':str,'judge-endpoint':str,'judge-api-key-env':str,
    'runtime-provider':str,'runtime-model':str,'runtime-endpoint':str,'runtime-api-key-env':str,
    stream:flag,'compile-stream':flag,'runtime-stream':flag,provider:str,endpoint:str,model:str,'api-key-env':str,'allow-generated':flag,'trust-tools':flag,'break':{type:'string',multiple:true},output:str,
    'allow-monitor':{...str,multiple:true},tunnel:{...str,multiple:true},expose:{...str,multiple:true},'tunnel-token':{...str,multiple:true},'browser-endpoint':str,'browser-cdp':str,deterministic:flag,baseline:str,'update-baseline':flag,secret:{...str,multiple:true},env:{...str,multiple:true},plugin:{...str,multiple:true},cores:str
  }});
  if(v['strict-replay']&&command!=='run')throw Error('--strict-replay requires journey run --frozen');
  if(v['check-free']&&(command!=='plan'||assignmentFromEnv()||
      Object.keys(v).some(name=>!['check-free','executor','runtime-endpoint','runtime-provider','scenario','browsers','profile','directive','explain','show-guidance','json','plain','help'].includes(name))))
    throw Error('Use --check-free with a local journey plan and optional --runtime-endpoint or --runtime-provider maxoperf');
  /** The MaxoPerf host `run` would use. A host of any other provider is never contacted. */
  function freeCheckOrigin(){
    const named=v['runtime-provider'];
    if(named!==undefined){
      const settings=expandProfile({provider:named});
      if(settings.provider!=='maxoperf')throw Error('--check-free needs a maxoperf runtime provider');
      return v['runtime-endpoint']??settings.endpoint;
    }
    if(v['runtime-endpoint']!==undefined||v.executor!==undefined)return v['runtime-endpoint'];
    const found=resolveAi({role:'runtime',needed:true,managed:false,detect:false,flags:{}});
    const settings=found&&expandProfile(found.settings);
    return settings?.provider==='maxoperf'?settings.endpoint:undefined;
  }
  if(v.only&&(command!=='compile'||v.executor===undefined)) throw Error('Use --only with compile --executor');
  // Same rule as the SDK: --live forces a browser pass; consent flags allow one when a line needs evidence.
  const browserPass=command==='compile'&&!v.preview&&!v.frozen&&(!!v.live||!!v['allow-generated']&&!!v['share-page']&&!(tunnelOrigins||v.tunnel||v.expose||v['tunnel-token']));
  if(v['evaluate-runtime']&&!browserPass) throw Error('Use --evaluate-runtime with compile --live, or with --allow-generated --share-page');
  if(v['suggest-pages']&&(command!=='compile'||!v.live||!v.json)) throw Error('Use --suggest-pages with compile --live --json');
  if(v.ask&&!browserPass) throw Error('Use --ask with compile --live, or with --allow-generated --share-page');
  if(v['allow-monitor']&&(command!=='run'||v.executor!==undefined)) throw Error('Use --allow-monitor with a journey run');
  if(v.plugin&&(command!=='run'||v.executor!==undefined)) throw Error('Use --plugin with a journey run');
  if(v.cores!==undefined&&(command!=='run'||v.executor!==undefined)) throw Error('Use --cores with a journey run');
  if((v.deterministic||v.baseline!==undefined||v['update-baseline'])&&(command!=='run'||v.executor!==undefined||!v.deterministic))
    throw Error('Use --deterministic with a journey run, and --baseline or --update-baseline only with --deterministic');
  if(v.help&&!secretFd&&!tunnelOrigins&&!resourceGrant){console.log(help);return 0;}
  if(positionals.length>1) throw Error('Expected one project file');
  const file=resolve(positionals[0]??'miniperf.yaml');
  const broker=takeBroker();
  const assignment=command==='run'?assignmentFromEnv():undefined;
  if(secretFd&&broker)throw Error('Managed secret bindings cannot be used with a runtime broker');
  if(assignment?.captureErrorBodies||resourceGrant||assignment?.shared||publicEnv||broker||secretFd||tunnelOrigins||(assignment&&(v.tunnel||v['tunnel-token']))){
    // Public bindings and broker grants are reviewed together. Permit output
    // and worker controls, never a local override of the reviewed inputs.
    const allowed=['frozen','json','plain','progress','output','worker-partition'];
    if(!assignment||!v.frozen||Object.keys(v).some(name=>!allowed.includes(name)))
      throw Error('Managed capture, public environment, secret bindings, tunnel origins or runtime broker require an isolated frozen assignment');
    if(resourceGrant){
      if(broker||!tunnelOrigins)throw Error('Incompatible managed MCP resource grant');
      assignment.resourceGrant=resourceGrant;
    }
    if(broker)assignment.broker=broker;
  }
  const compileCorrelation=command==='compile'&&v['approve-correlation']===undefined&&!v['accept-correlation'];
  if(compileCorrelation&&(v['no-correlate']&&(v.correlate!==undefined||v['save-recordings']!==undefined)||v['save-recordings']!==undefined&&v.correlate!==''))
    throw Error('Use --save-recordings with a bare --correlate, and not with --no-correlate or a recordings file');
  if(!compileCorrelation&&(v['no-correlate']||v['save-recordings']!==undefined))throw Error('Use --no-correlate and --save-recordings with compile');
  if(v.repair&&(command!=='plan'||!v.correlate?.trim()))throw Error('Use --repair with plan FILE --correlate FRESH.json');
  if(!compileCorrelation&&(v.correlate!==undefined||v['approve-correlation']!==undefined||v['accept-correlation'])){
    const plan=command==='plan';
    const allowed=['json','correlate','output',...(plan?['repair','compile-provider','compile-model','compile-endpoint',
      'compile-api-key-env','compile-api-key-header','compile-stream']:['approve-correlation','accept-correlation','accept-ambiguous'])];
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
      if(plan&&!v.repair)applyAiDefaults(v,{role:'compile',needed:true,managed:!!assignmentFromEnv()});
      const config=plan&&!v.repair?role('compile-'):undefined;
      const key=config?.key;
      const apiKey=key?bindings([key])[key]:undefined;
      if(key&&!apiKey)throw Error('Empty provider key binding');
      return await correlationCommand({file,recordings:v.correlate,json:v.json,signal,repair:v.repair,reviewFile:plan?v.output:undefined,
        provider:config?createProvider({...config,apiKey,signal,inheritAgentKey:false}):undefined,
        approval:plan?undefined:{digest:digest!,ids:ids!,output:v.output!,acceptAmbiguous:v['accept-ambiguous']}});
    }finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
  }
  if(command==='run'&&!assignment&&v.executor===undefined){
    // Defaults for repeated local runs. A flag always wins.
    v.frozen??=process.env.MINIPERF_FROZEN==='1'||undefined;
  }
  if(v.executor!==undefined&&!canPackageApi(v.executor)&&!isBrowserDriver(v.executor))
    throw Error('Choose --executor '+nativeApiExecutorList+', playwright, selenium or k6-browser');
  // An explicit journey driver uses the reviewed lock. Keep driverless API
  // projects on the independent intent, groups and portable export paths.
  let expectedDriver:string|undefined;
  let nativeSource:string|undefined;
  if(v.executor!==undefined){
    if(assignmentFromEnv())throw Error('Use --executor only with a local project');
    nativeSource=await readApiFile(file,16*1024*1024);
    const {parseDocument}=await import('yaml');
    const doc=parseDocument(nativeSource,{prettyErrors:false});
    if(isBrowserDriver(v.executor)||doc.hasIn(['execution',0,'driver'])){
      expectedDriver=v.executor;
      if(v.portable)throw Error('Do not use --portable with a native journey driver');
      if(command==='compile'){
        if(!v.frozen||!v.output?.trim()||Object.keys(v).some(k=>!['executor','output','frozen','json','plain'].includes(k)))
          throw Error('Export a reviewed journey with compile --frozen --executor NAME --output DIR');
        const bundle=await frozenControlProject(file,AbortSignal.timeout(30000),expectedDriver);
        const {summary,files}=nativeControlExport(bundle);
        writeNativeFiles(resolve(v.output),files);
        console.log(v.json?JSON.stringify({schemaVersion:isBrowserDriver(summary.executor)?'1.1.0':'1.0.0',...summary}):
          summary.executor+' · '+safe(summary.scenario)+' · up to '+(summary.runtimeCalls===null?'an unknown number of runtime decisions':runtimeDecisionCount(summary.runtimeCalls))+'\nWrote '+summary.files.join(', '));
        return 0;
      }
      if(v['runtime-budget']!==undefined)throw Error('Use --runtime-budget with driverless API projects. Reviewed native journeys use their frozen decision limit.');
      if(v['check-free'])throw Error('Free evaluation does not support AI control journeys.');
      if(command==='plan')requireControlDriver(readProject(file),expectedDriver);
      if(command==='run'&&!v.frozen)throw Error('Review the native journey first and use run --executor with --frozen');
      v.executor=undefined;
    }
  }
  if(v['strict-replay']&&(!v.frozen||command!=='run'||v.live||v['evaluate-runtime']||v.executor!==undefined))throw Error('--strict-replay requires journey run --frozen and cannot evaluate live');
  if(v.portable&&(!canPackageApi(v.executor)||!['plan','compile'].includes(command)))
    throw Error('Use --portable with plan or compile --executor '+nativeApiExecutorList);
  if(v['runtime-budget']!==undefined&&(command!=='run'||v.executor===undefined))
    throw Error('Use --runtime-budget with run --executor');
  const onUsage=(usage:{remaining:number;freeRemaining:number;resetAt:string})=>
    console.error(v.json?JSON.stringify({runtimeAI:usage}):'Free decisions remaining '+usage.freeRemaining+' · run remaining '+usage.remaining+' · reset '+usage.resetAt);
  function printAllowance(freeRuntime:Awaited<ReturnType<typeof freeRuntimeAllowance>>&ReturnType<typeof runtimeDemand>){
    const {code,remaining,freeRemaining,resetAt,initialDecisions,peakDemand}=freeRuntime;
    console.log('Free decisions remaining '+freeRemaining+' · per-run limit '+remaining+' · reset '+resetAt+' · no reservation');
    const available=Math.min(remaining,freeRemaining);
    if(code==='exhausted') console.log(freeExhaustedAdvice(resetAt));
    else if(initialDecisions!==null&&initialDecisions>available) console.log('Initial demand exceeds the available decisions. Reduce the workload or compile repeated checks.');
    else if(peakDemand===null) console.log('Decision demand is unknown. Check the duration and loop bounds.');
    else if(peakDemand>available) console.log('Follow-up decisions may exceed the available allowance.');
  }
  let external=false;
  function expandDriverlessApi(source:string){
    const {yaml,hasControls,pins,sources}=expandNativeApi(source,dirname(file));
    // Reading flows or instructions from other files makes a different project. Normalising a prompt does not.
    external=Object.keys(pins).length>0||Object.values(sources).some(row=>row.file!==''||row.calls.length>0);
    if(hasControls){
      if(v['check-free'])throw Error('Free evaluation does not support AI control journeys.');
      if(command!=='plan')throw Error('AI control journeys require one matching execution.driver. Review and compile the journey before using --frozen with --executor.');
    }
    return yaml;
  }
  if(v.executor!==undefined&&command==='run'){
    const allowed=['executor','allow-generated','runtime-budget','runtime-provider','runtime-model',
      'runtime-endpoint','runtime-api-key-env','runtime-api-key-header','runtime-stream','json','trust-tools',
      'compile-provider','compile-model','compile-endpoint','compile-api-key-env','compile-api-key-header','compile-stream'];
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
      const source=nativeSource!;
      const compiler=role('compile-');
      const compileKey=compiler?.key?bindings([compiler.key])[compiler.key]:undefined;
      if(compiler?.key&&!compileKey)throw Error('Empty compile provider key binding');
      const compileProvider=compiler?createProvider({...compiler,apiKey:compileKey,signal,inheritAgentKey:false}):undefined;
      const runOptions={signal,allowGenerated:true,runtime,freeRuntime,compileProvider,onWarning:(message:string)=>console.error(message),
        ...(v['trust-tools']&&{trustTools:{root:dirname(file)}})};
      if(apiExecutionCount(source)>1){
        const grouped=await runNativeApiGroups(source,v.executor,runOptions,expandDriverlessApi);
        console.log(v.json?JSON.stringify(grouped):[
          grouped.ok?'PASS':'FAIL',v.executor,grouped.summary.groups+' groups',grouped.observed.requests+' requests',
          grouped.observed.failed+' failed samples',grouped.runtime.passed+'/'+grouped.summary.runtimeCalls+' runtime checks passed',
          ...grouped.groups.map(g=>'\n  '+(g.ok?'PASS ':'FAIL ')+safe(g.name)+' · '+g.observed.requests+' requests')
        ].join(' · '));
        return grouped.ok?0:3;
      }
      const result=await runNativeApi(expandDriverlessApi(source),v.executor,runOptions);
      console.log(v.json?JSON.stringify(result):[
        result.ok?'PASS':'FAIL',v.executor,result.observed.requests+' requests',
        result.observed.failed+' failed samples',result.runtime.passed+'/'+result.summary.runtimeCalls+' runtime checks passed'
      ].join(' · '));
      return result.ok?0:3;
    }finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
  }
  if(v.executor!==undefined){
    if(!['plan','compile'].includes(command)||assignmentFromEnv()||
       Object.keys(v).some(k=>!['executor','json','portable',...(v['check-free']?['check-free','runtime-endpoint','runtime-provider']:[]),...(command==='compile'?['output','only','frozen','compile-provider','compile-model','compile-endpoint','compile-api-key-env','compile-api-key-header','compile-stream']:[])].includes(k)))
      throw Error('Use --executor with local plan or compile, optional --json and compile --output DIR');
    if(command==='compile'&&!v.output?.trim())throw Error('Use --output DIR for a new native project directory');
    if(v.output){
      const {lstat}=await import('node:fs/promises');
      const existing=await lstat(v.output).catch(error=>{if(error.code!=='ENOENT')throw error;});
      if(existing)throw Error('Use --output with a new directory');
    }
    const source=nativeSource!;
    // Written native files run outside MiniPerf, where nothing checks the pin. Refuse before any provider call.
    if(command==='compile'&&!v.portable){
      const {parse}=await import('yaml');
      const top=parse(source,{maxAliasCount:50,logLevel:'error'}) as Record<string,unknown>|null;
      if(top?.driverVersion!==undefined||top?.['driver-version']!==undefined)
        throw Error('driverVersion cannot be enforced by written native files. Remove it or run with MiniPerf.');
    }
    function checkFreeRequest(hasGrants:boolean){
      if(v['check-free']&&hasGrants)
        throw Error('Free evaluation does not support runtime requests. Use --runtime-provider and --runtime-budget with a local run.');
    }
    if(apiExecutionCount(source)>1){
      if(v.portable||v.only||v.frozen)throw Error('Several executions compile one native project per group. Remove --portable, --only and --frozen');
      const groups=apiNativeGroups(source,expandDriverlessApi);
      checkFreeRequest(groups.some(group=>group.plan.requestGrants!==undefined));
      const preview=previewApiGroups(groups);
      const compiled:Array<{group:typeof groups[number]} & ReturnType<typeof compileNativeApi>>=[];
      if(command==='compile'){
        const {previewApiIntent,recompileApiIntent}=await import('./api-intent.js');
        // Refuse an unsupported export in any group before contacting a provider.
        for(const group of groups)compileNativeApi(previewApiIntent(group.yaml).yaml,v.executor!);
        const needed=groups.some(group=>previewApiIntent(group.yaml).compileCalls>0);
        applyAiDefaults(v,{role:'compile',needed,managed:false,detect:true});
        const config=role('compile-');
        const apiKey=config?.key?bindings([config.key])[config.key]:undefined;
        if(config?.key&&!apiKey)throw Error('Empty provider key binding');
        const controller=new AbortController();
        const stop=()=>controller.abort();
        process.on('SIGINT',stop);process.on('SIGTERM',stop);
        try{
          const provider=config?createProvider({...config,apiKey,signal:controller.signal,inheritAgentKey:false}):undefined;
          for(const group of groups){
            const projected=previewApiIntent(group.yaml);
            const yaml=projected.yaml===group.yaml?group.yaml:
              (await recompileApiIntent(group.yaml,provider,{signal:controller.signal,executor:v.executor})).yaml;
            compiled.push({group,...compileNativeApi(yaml,v.executor!)});
          }
        }finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
      }
      if(v.output){
        const directory=resolve(v.output);
        mkdirSync(directory,{mode:0o700});
        for(const {group,files} of compiled){
          const folder=join(directory,group.name.replace(/[^A-Za-z0-9_.-]/g,'_'));
          writeNativeFiles(folder,files);
        }
      }
      if(command==='plan'){const warning=runtimeAiMessage(preview.totals.users,Math.max(0,...preview.groups.map(g=>g.runtimeCalls/(g.users*g.iterations))));if(warning)console.error(warning);}
      console.log(v.json?JSON.stringify((await import('../schemas/index.js')).published('journey-native-groups',{schemaVersion:'1.0.0',executor:v.executor,...preview})):[
        v.executor+' · '+preview.totals.groups+' groups started together · '+preview.totals.users+' users · '+
          preview.totals.requests+' planned requests · up to '+runtimeDecisionCount(preview.totals.runtimeCalls),
        ...preview.groups.map(g=>'  '+safe(g.name)+' · '+g.users+' users × '+g.iterations+' iterations'+
          (g.rampUpMs?' · ramp '+g.rampUpMs+' ms':'')+' · '+g.requests+' requests'),
        command==='compile'?(v.output?'Wrote one folder per group':'Would write one folder per group'):'Plan only. No request is sent.'
      ].join('\n'));
      return 0;
    }
    // The expanded form of the authored file is the baseline; only a compile or recompile makes a reviewed project.
    const expanded=expandDriverlessApi(source);
    let yaml=expanded;
    if(command==='compile'){
      let needed=false;
      try{needed=(await import('./api-intent.js')).previewApiIntent(yaml).compileCalls>0;}catch{/* the compile below reports an invalid project */}
      applyAiDefaults(v,{role:'compile',needed:needed&&!v.frozen,managed:false,detect:true});
    }
    const config=role('compile-');
    let compileCalls=0;
    if(command==='plan'){
      const {previewApiIntent}=await import('./api-intent.js');
      ({yaml,compileCalls}=previewApiIntent(yaml));
    }
    // The lock sits beside the project. A step's hash covers its instruction, so editing one invalidates only that step.
    const lockPath=file.replace(/\.ya?ml$/i,'')+'.intent-lock.json';
    let intentLock:import('./api-intent.js').IntentLock|undefined;
    const {previewApiIntent}=await import('./api-intent.js');
    const locallyResolved=command==='compile'&&!config&&!v.frozen&&previewApiIntent(yaml).yaml!==yaml;
    if(config||v.frozen||locallyResolved){
      const controller=new AbortController();
      const stop=()=>controller.abort();
      process.on('SIGINT',stop);
      process.on('SIGTERM',stop);
      try{
        const {signal}=controller;
        const apiKey=config?.key?bindings([config.key])[config.key]:undefined;
        if(config?.key&&!apiKey)throw Error('Empty provider key binding');
        const {recompileApiIntent,parseIntentLock}=await import('./api-intent.js');
        const result=await recompileApiIntent(yaml,config?createProvider({...config,apiKey,signal,inheritAgentKey:false}):undefined,
          {signal,portable:v.portable,executor:v.executor,only:v.only,frozen:v.frozen,
           lock:existsSync(lockPath)?parseIntentLock(readFileSync(lockPath,'utf8')):undefined});
        ({yaml,lock:intentLock}=result);
        signal.throwIfAborted();
      }finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
    }
    const {summary,files,plan}=v.portable?await compilePortableApi(yaml,v.executor):command==='plan'?compileNativeShard(yaml,v.executor,10000):compileNativeApi(yaml,v.executor);
    if(!v.portable){
      files['source-map.json']=apiSourceMap(v.executor,plan);
      summary.files.push('source-map.json');
    }
    if(config||v.frozen||external||!sameProject(yaml,expanded)){
      Object.assign(files,{'reviewed.yaml':yaml});
      summary.files.push('reviewed.yaml');
    }
    if(v.output){
      writeNativeFiles(resolve(v.output),files);
      if(intentLock&&!v.frozen)writeFileSync(lockPath,JSON.stringify(intentLock,null,2)+'\n',{mode:0o600});
    }
    if(command==='plan'){const warning=runtimeAiMessage(summary.users,summary.runtimeCalls/(summary.users*summary.iterations));if(warning)console.error(warning);}
    checkFreeRequest(plan.requestGrants!==undefined);
    const freeRuntime=v['check-free']?{...await freeRuntimeAllowance({origin:freeCheckOrigin()}),
      initialDecisions:summary.runtimeCalls,peakDemand:summary.runtimeCalls}:undefined;
    console.log(v.json?JSON.stringify({schemaVersion:'1.0.0',...summary,...(compileCalls?{compileCalls}:{}),...(freeRuntime?{freeRuntime}:{})}):[
      ...(compileCalls?[compileCalls+' planned compile calls · no provider contacted']:[]),
      summary.executor+' · '+safe(summary.scenario)+' · '+summary.users+' users × '+summary.iterations+' iterations',
      summary.requests+' planned requests · up to '+runtimeDecisionCount(summary.runtimeCalls),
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
  const [remote,cdp]=[v['browser-endpoint'],v['browser-cdp']];
  if(remote!==undefined||cdp!==undefined){
    if(command!=='run'||assignmentFromEnv())throw Error('Use browser endpoint bindings with run on your machine');
    if(remote!==undefined&&cdp!==undefined)throw Error('Choose one remote browser transport');
  }
  if((v.tunnel||v.expose)&&command!=='run'&&!v.live&&!(command==='compile'&&v.tunnel&&!v.expose&&v['trust-tools']))throw Error('Use tunnel bindings with run or compile --live');
  const selection={profile:v.profile,directives:v.directive,scenario:v.scenario,browsers:v.browsers?.split(',')};
  const selected=v.step!==undefined||v.until!==undefined;
  if(command!=='run'&&v.break) throw Error('Use --break with run');
  if(command==='plan'&&v.progress)throw Error('Use --progress with compile or run');
  if(command!=='compile'&&(selected||v.changed||v.preview||v.live||v['share-page'])) throw Error('Use compile for partial selection or preview');
  if(command!=='plan'&&(v.explain||v['show-guidance'])) throw Error('Use plan for --explain and --show-guidance');
  function role(prefix:''|'compile-'|'runtime-'){
    if(prefix==='runtime-'&&v['check-free'])return;
    let provider=v[`${prefix}provider`],model=v[`${prefix}model`],endpoint=v[`${prefix}endpoint`],key=v[`${prefix}api-key-env`];
    let apiKeyHeader=v[`${prefix}api-key-header`];
    const fields=[provider,model,endpoint,key,apiKeyHeader];
    let stream=v[`${prefix}stream`];
    if(!stream&&fields.every(value=>value===undefined)) return;
    if((command==='plan'&&!(v.correlate&&prefix==='compile-'))||(prefix==='runtime-'&&command!=='run'&&!v['evaluate-runtime'])) throw Error('Provider options do not apply to '+command);
    // A saved AI profile name stands for its settings. Managed assignments use reviewed settings only.
    if(!assignment&&provider?.trim())({provider,model,endpoint,apiKeyEnv:key,apiKeyHeader,stream}=
      expandProfile({provider,model,endpoint,apiKeyEnv:key,apiKeyHeader,stream}));
    if(!provider||fields.some(value=>value!==undefined&&!value.trim())) throw Error('Supply --'+prefix+'provider and nonempty settings');
    if(key&&!/^[a-zA-Z_]\w*$/.test(key)) throw Error('Invalid provider key binding');
    return {provider,model,endpoint,key,apiKeyHeader,stream};
  }
  let detectedCompiler=false;
  if(command!=='plan'&&!assignment){
    // Settings from the environment, `miniperf ai use` or an installed agent apply only when a step needs them.
    let compile=false,rule=false,runtimeAi=false;
    try{
      const plans=readProject(resolve(file),selection.scenario,selection.browsers,selection.directives).plans;
      const modes=plans.flatMap(plan=>plan.resolution.map(row=>row.mode));
      let ambiguous=false;
      for(const plan of plans)countSteps(plan.steps,step=>{
        if(step.ai===undefined)return;
        const ai=typeof step.ai==='string'?{instruction:step.ai}:fields(step.ai,'ai');
        if(ai.compiled===undefined&&(typeof ai.instruction!=='string'||!deterministic(ai.instruction.trim())))ambiguous=true;
      });
      compile=!v.frozen&&modes.includes('compile-on-run')||command==='compile'&&!v.frozen&&ambiguous&&modes.some(m=>m!=='runtime');
      rule=!v.frozen&&plans.some(plan=>summarizeControls(plan).some(control=>
        control.resolution==='unresolved'&&(command==='compile'||control.executionMode==='compile-on-run')));
      // A legacy assertion must not silently authorize a decision in the same project.
      runtimeAi=!plans.some(plan=>plan.controls?.length)&&modes.includes('runtime')&&(command==='run'||!!v['evaluate-runtime']);
    }catch{/* the command reports an invalid project */}
    if(!v['check-free']){
      applyAiDefaults(v,{role:'compile',needed:!v.preview&&(compile||rule),managed:false,
        detect:compile,onDetected:()=>{detectedCompiler=true;}});
      applyAiDefaults(v,{role:'runtime',needed:runtimeAi,managed:false,detect:true});
    }
  }
  const shared=role(''),compiler=role('compile-'),runtime=role('runtime-');
  if(shared&&(compiler||runtime)) throw Error('Choose a shared provider or separate providers');
  if(command==='plan'){
    const engines:string[]=[],estimates:ReturnType<typeof estimateRuntime>[]=[];
    const summary=planJourney(file,{...selection,explain:v.explain,showGuidance:v['show-guidance'],
      onPlan:(executor,estimate)=>{engines.push(executor);estimates.push(estimate);},onWarning:message=>console.error(v.json&&v.progress?JSON.stringify({warning:message}):message)});
    const hasControls=summary.some(s=>s.controls?.length);
    const modes=summary.some(s=>s.controls?.some(c=>c.executionMode)||
      s.runtimeAI?.controls?.some(c=>c.guidance));
    if(v['check-free']&&estimates.some(row=>row.hasControls))throw Error('Free evaluation does not support AI control journeys.');
    const freeRuntime=v['check-free']
      ?{...await freeRuntimeAllowance({origin:freeCheckOrigin()}),...runtimeDemand(estimates)}
      :undefined;
    const look=detectLook(process.stdout),columns=Math.max(60,Math.min(process.stdout.columns||100,120));
    if(!v.json&&!look.unicode){ // plan prose carries middle dots, multiplication signs and arrows; keep ASCII terminals ASCII
      const write=console.log.bind(console);
      console.log=(...parts:unknown[])=>write(...parts.map(part=>typeof part==='string'?transliterate(part,look):part));
    }
    if(!v.json){
      console.log('Plan only. No request is sent to the target.');
      process.stdout.write(loadProfile(summary.map((s,index)=>({...s,http:engines[index]==='http'})),look,columns));
      console.log('\nScenarios');
    }
    if(v.json) console.log(JSON.stringify({schemaVersion:modes?'1.2.0':hasControls?'1.1.0':'1.0.0',scenarios:summary,...(freeRuntime?{freeRuntime}:{})}));
    else for(const [index,s] of summary.entries()) {
      const http=engines[index]==='http';
      const quantity=(n:number|null,noun:string)=>(n??'unknown')+' '+noun+(n===1?'':'s');
      console.log(safe(s.name)+' · '+quantity(s.steps,'step')+' · '+quantity(s.concurrency,'user')+(http?'':' per browser')+
      (s.initialConcurrency===undefined?'':' · starting '+s.initialConcurrency+' per browser')+
      (s.iterations===null?'':' × '+quantity(s.iterations,'iteration'))+
      (s.rampMs?' · ramp '+s.rampMs+' ms':'')+
      (s.rampWorkers?' across '+quantity(s.rampWorkers,'worker')+' independently':'')+
      (s.durationMs?' · duration '+s.durationMs+' ms':'')+
      (s.arrivalRate?' · '+s.arrivalRate+' starts/s':'')+' · '+(http?'HTTP journey'+(s.driver?' · '+s.driver:''):s.browsers.join(', ')));
      if(s.coordination) console.log('  Shared state · use one managed worker or an explicit SDK coordinator across partitions');
      if(s.tunnels?.length) console.log('  Required tunnels · '+s.tunnels.join(', '));
      for(const [key,from] of Object.entries(s.config??{})) console.log('  config.'+key+' · from '+from);
      const estimate=s.runtimeAI??estimates[index];
      if(s.runtimeAI||estimate.perIteration!==0){
        const {initialDecisions,peakDemand,perIteration}=estimate;
        console.log('  Runtime AI · '+quantity(perIteration,'step')+' per user iteration · '+
          quantity(initialDecisions,'initial decision')+' · '+quantity(peakDemand,'decision')+' at peak demand');
        if('sampledDecisions' in estimate)console.log('  Sampled runtime AI · '+quantity(estimate.sampledDecisions as number|null,'sampled decision')+' of '+quantity(initialDecisions,'initial decision'));
      }
      for(const control of s.runtimeAI?.controls??s.controls??[])
        console.log('  '+describeControl(control));
      for(const use of s.pageUses??[])
        console.log('  '+use.path+' · '+JSON.stringify(use.target)+' · '+JSON.stringify(use.file)+' · '+use.stamp.slice(0,12));
      for(const item of s.resolution??[]){
        const {source}=item;
        const chain=source.calls.map(f=>JSON.stringify(f)).join(' → ')||'project';
        console.log('  '+describeAction(item)+' · '+chain+' '+source.path);
        if(item.allow)console.log('    allows · '+item.allow.methods.join(', ')+' · '+item.allow.origins.join(', ')+
          (item.allow.calls===undefined?'':' · up to '+quantity(item.allow.calls,'call')+' per user'));
        for(const entry of item.guidance){
          const origin=entry.file?JSON.stringify(entry.file):'directive '+(entry.index+1);
          console.log('    '+entry.scope+' · '+origin+('text' in entry?' · '+JSON.stringify(entry.text):''));
        }
      }
    }
    if(!v.json){
      console.log('\nSteps');
      const seen=new Set<string>();
      for(const plan of readProject(resolve(file),selection.scenario,selection.browsers,selection.directives).plans)
        if(!seen.has(plan.name)){seen.add(plan.name);process.stdout.write(stepTree(plan.name,pausable(plan.steps),look));}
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
  let stoppedByUser=false;
  // A managed supervisor escalates from graceful SIGINT to cancellation via SIGTERM.
  const drain=assignment?new AbortController():undefined;
  const interrupt=()=>{
    // On your own machine Ctrl+C is you stopping the run, not a failure of it.
    if(!assignment&&!v.json)stoppedByUser=true;
    return drain&&!drain.signal.aborted?drain.abort():stop();
  };
  process.on('SIGINT',interrupt);
  process.on('SIGTERM',stop);
  try {
    const configure=(config:ReturnType<typeof role>)=>{
      if(!config) return;
      const {key,...options}=config;
      const apiKey=key?(v.preview?'preview':bindings([key])[key]):undefined;
      if(key&&!apiKey) throw Error('Empty provider key binding');
      const client=createProvider({...options,signal,apiKey,inheritAgentKey:config===shared});
      // A discovered action compiler has no authority to translate questions.
      if(!v.preview)return config===compiler&&detectedCompiler?{...client,compilePredicate:undefined}:client;
    };
    const free=runtime?.provider==='maxoperf';
    if(free&&(runtime.key||runtime.model||runtime.stream)) throw Error('Free runtime does not accept a model or API key, or streaming');
    const source=shared??compiler;
    // Validate before the run so a bad value never reaches an error message or a log.
    let browserEndpoint:{wsEndpoint:string}|{cdp:string}|undefined;
    const variable=remote??cdp;
    if(variable!==undefined){
      const value=bindings([variable])[variable];
      const protocol=URL.parse(value)?.protocol??'';
      if(!(remote!==undefined?/^wss?:$/:/^(?:https?|wss?):$/).test(protocol))
        throw Error(variable+' needs '+(remote!==undefined?'a WebSocket browser server URL':'an HTTP or WebSocket CDP URL'));
      browserEndpoint=remote!==undefined?{wsEndpoint:value}:{cdp:value};
    }
    const settings={...selection,browserEndpoint,tunnels:tunnelOrigins??(v.tunnel||v.expose||v['tunnel-token']?cliTunnels(v.tunnel,v.expose,v['tunnel-token']):undefined),signal,trustTools:v['trust-tools'],judge:resolveJudgeSettings({provider:v['judge-provider'],model:v['judge-model'],endpoint:v['judge-endpoint'],apiKeyEnv:v['judge-api-key-env']}),secrets:secretFd?await readManagedSecrets(signal):v.preview?{}:(command==='run'||v.live)&&!assignment?await resolveSecrets(file,v.secret):bindings(v.secret),
      secretSource:browserPass&&!v.live&&!assignment&&!secretFd&&!v.preview?()=>resolveSecrets(file,v.secret):undefined,
      env:v.preview?{}:publicEnv??bindings(v.env),
      frozen:v.frozen,strictReplay:v['strict-replay'],provider:configure(shared),compileProvider:configure(compiler),runtimeProvider:free?undefined:configure(runtime),
      freeRuntime:free?{origin:runtime.endpoint,onUsage}:undefined,
      providerId:source?[source.provider,source.model].filter(Boolean).join('/'):undefined};
    if(command==='compile'){
      // Claim the target before probing, so a bad path never costs the recordings.
      let saveFd:number|undefined;
      if(v['save-recordings']!==undefined){
        try{saveFd=openSync(v['save-recordings'],'wx',0o600);}
        catch(error){throw Error('Cannot save recordings to '+v['save-recordings']+': '+((error as NodeJS.ErrnoException).code==='EEXIST'?'the file already exists':(error as Error).message));}
      }
      try{
      const recordings=v.correlate?parseCorrelationJson(await readApiFile(v.correlate,8*1024*1024)):undefined;
      const {steps,scenarios,suggestions,linked}=await compileJourney(file,{
        ...settings,correlation:{off:v['no-correlate'],recordings,force:v.correlate!==undefined},evaluateRuntime:v['evaluate-runtime'],
        onRuntimeReceipt:v.progress?receipt=>console.error(v.json?JSON.stringify({runtimeReceipt:receipt}):
          receipt.path+' · '+receipt.outcome+' · '+receipt.decisions+' decisions · '+receipt.reasonCode):undefined,
        suggestPages:v['suggest-pages'],onQuestion:v.ask?terminalQuestions(!!v.json):undefined,live:v.live?true:undefined,onWarning:message=>console.error(v.json&&v.progress?JSON.stringify({warning:message}):message),sharePage:v['share-page'],allowGenerated:v['allow-generated'],profile:v.profile,
        preview:v.preview,step:v.step,until:v.until,changed:v.changed,
        onProgress:v.progress?event=>console.error(v.json?JSON.stringify(event):
          JSON.stringify(event.scenario)+' · '+event.path+' · '+event.mode+' · '+event.decision):undefined
      });
      const modes=scenarios.some(s=>s.controls?.some(c=>c.executionMode));
      console.log(v.json?JSON.stringify({schemaVersion:modes?'1.1.0':'1.0.0',steps,scenarios,suggestions}):'Compiled '+steps+' steps');
      if(linked){
        // Probing sends real requests, so say so. JSON output keeps its published shape.
        const say=v.json?console.error:console.log;
        say('Sent '+linked.probes+' probe requests to the origins your sentences name to link responses');
        if(v['save-recordings']!==undefined){
          if(linked.recordings===undefined)throw Error('Nothing to save: no recordings were made. Use --save-recordings with compile --correlate.');
          writeFileSync(saveFd!,JSON.stringify(redactRecordings(linked.recordings),null,1)+'\n');
          say('Saved recordings to '+v['save-recordings']);
        }
        for(const line of [...linked.summary,...linked.warnings.map(w=>'Warning: '+w)])say(line);
      }else if(saveFd!==undefined)throw Error('Nothing to save: no recordings were made. Use --save-recordings with compile --correlate.');
      return 0;
      }finally{
        if(saveFd!==undefined){closeSync(saveFd);if(statSync(v['save-recordings']!).size===0)unlinkSync(v['save-recordings']!);}
      }
    }
    let deterministic:import('./deterministic-replay.js').DeterministicRun|undefined;
    if(v.deterministic){
      if(!checkProject(readProject(file,selection.scenario,selection.browsers,selection.directives),{trustTools:true,evaluator:true,apiEvaluator:true,workers:1}).browserUsers.size)
        throw Error('--deterministic needs a browser scenario. This project only sends HTTP requests.');
      const text=await readFile(file,'utf8');
      const recorded=await loadRecordedResponses(file,text);
      if(!recorded)console.error('No recorded responses in this project; the network is live. Clock, randomness and settling are still controlled.');
      const name=v.baseline??(v['update-baseline']?'default':undefined);
      deterministic=newDeterministicRun(seedFor(text),recorded,name===undefined?undefined:{name,store:fileStore(dirname(file),name),update:!!v['update-baseline']});
    }
    const directory=resolve(v.output??join(dirname(file),'.miniperf','results',randomUUID()));
    const interactive=!v.break&&!v.progress&&!v.json&&!v.plain&&process.stdin.isTTY&&process.stdout.isTTY;
    const controls=ipcOptions?new ActiveControlRegistry({runId:ipcOptions.runId,sessionId:ipcOptions.sessionId??randomUUID(),
      store:new FileRevisionStore(join(directory,'control-'+ipcOptions.runId))}):
      interactive&&!assignment?new ActiveControlRegistry({runId:randomUUID(),sessionId:randomUUID()}):undefined;
    const aggregator=new ResultAggregator();
    aggregator.liveWindowMs=liveWindowMs;
    let users={active:0,stopped:0};
    let meta:{title:string;users?:number;durationMs?:number}={title:basename(file)};
    if(!v.json)try {
      const plans=planJourney(file,{...selection,lenient:true});
      meta={title:basename(file),users:plans.reduce((n,p)=>n+p.concurrency*p.browsers.length,0),
        ...(plans.every(p=>p.durationMs!==null)&&{durationMs:Math.max(...plans.map(p=>p.durationMs!))})};
    }catch{/* The run itself reports an invalid project. */}
    const terminal=interactive?attachTerminal({handoff:{project:file,results:directory},aggregator,meta,users:()=>users,onStop:()=>{stoppedByUser=true;stop();},controls:assignment?undefined:controls}):undefined;
    // No dashboard: the same rows and summary a piped project run prints. The closing line below names the results.
    const stream=!terminal&&!v.json?attachPlainTerminal(aggregator,process.stdout,'all',{title:meta.title,meta,users:()=>users.active}):undefined;
    const decisions:string[]=[];
    // What a local run explains about itself. A managed run's output is a saved log and stays as it was.
    let outcome:import('./api.js').JourneyRunSummary|undefined,pointer:{previous:boolean}|undefined;
    const explains=!assignment&&!v.json;
    const inspect=()=>pointer&&v.output===undefined?'miniperf inspect':'miniperf inspect '+shellQuote(directory);
    const details=()=>{
      if(!explains||!outcome?.samples)return '';
      return failureBlocks(outcome.failures,{values:!process.env.CI,inspect:inspect(),unicode:detectLook(process.stdout).unicode})+
        (stoppedByUser?'':criteriaTable(outcome.criteria));
    };
    const closing=(end:'passed'|'failed'|'stopped')=>closingLines({directory,end,inspect:inspect(),
      startedAt:outcome!.summary.startedAt,samples:outcome!.samples,compare:!!pointer?.previous&&v.output===undefined});
    const debug=v.break?(await import('./breakpoints.js')).breakpoints(v.break,{json:!!v.json,signal,abort:stop}):undefined;
    const result=await (async()=>{
      let ipc:Awaited<ReturnType<typeof serveControlIpc>>|undefined,failure:string|undefined;
      try {
        if(controls&&ipcOptions) ipc=await serveControlIpc(controls,ipcOptions);
        const report=await runJourney(file,{...settings,
          // A managed worker keeps one core and its output unchanged.
          cores:v.cores===undefined?assignment?undefined:'auto':v.cores==='auto'?'auto':Number(v.cores),...(v.plugin&&{plugins:v.plugin}),onSummary:run=>{outcome=run;},expectedDriver,deterministic,debug,monitorPermissions:v['allow-monitor'],onMonitorWarning:message=>console.error(message),onWarning:message=>console.error(v.json&&v.progress?JSON.stringify({warning:message}):message),projectRevision:v['project-revision'],assignment,controls,drainSignal:drain?.signal,directory,profile:v.profile,allowGenerated:v['allow-generated'],
          onRuntimeReceipt:receipt=>{
            if(v.progress)console.error(v.json?JSON.stringify({runtimeReceipt:receipt}):describeReceipt(receipt));
            else if(!v.json&&receipt.mode==='decide')decisions.push(describeReceipt(receipt));
          },
          onJourneyOutcome:v.progress?event=>console.error(v.json?JSON.stringify({journeyOutcome:event}):
            event.sampleKind+' '+event.position+' · user '+event.userId+' · '+event.outcome):
            !v.json&&!terminal?event=>{
              if(event.outcome==='skipped')console.log(event.sampleKind+' '+event.position+' · skipped');
            }:undefined,
          onExecutionStart:terminal?.refresh,
          onUsers:(active,stopped)=>{users={active,stopped};},
          sample:v.json&&!debug?undefined:s=>{
            debug?.sample(s);
            if(v.json)return;
            aggregator.add(s);(terminal??stream)?.refresh();
          }});
        const stopped=stoppedByUser?{label:'STOPPED',notice:'Stopped before the run finished.'}:undefined;
        // The pointer is needed to name the next command, so write it before any line that does.
        if(!assignment&&outcome?.samples)pointer=await writeLastRun(process.cwd(),directory);
        terminal?.finish('completed',stopped);
        stream?.finish('completed',stopped,details());
        await terminal?.hold();
        return report;
      } catch(error) {
        failure=error instanceof Error?error.message:String(error);
        const ending=stoppedByUser?{label:'STOPPED',notice:'Stopped before the run finished.'}
          :{notice:error instanceof Error?error.message:String(error),failed:true};
        terminal?.finish(stoppedByUser?'completed':'failed',ending);
        if(!assignment&&outcome?.samples)pointer=await writeLastRun(process.cwd(),directory);
        // A run refused before its first sample has nothing to report.
        if(stream&&aggregator.transactionIndex('all').latestMs!==undefined)stream.finish(stoppedByUser?'completed':'failed',ending,details());
        await terminal?.hold();
        if(!stoppedByUser) throw error;
      } finally {
        debug?.close();
        try {
          terminal?.dispose();
          // The dashboard is gone: leave the figures in the scrollback.
          if(terminal&&aggregator.transactionIndex('all').latestMs!==undefined){
            attachPlainTerminal(aggregator,process.stdout,'all',{title:meta.title,meta})
              .finish(failure?'failed':'completed',stoppedByUser?{label:'STOPPED'}:failure?{failed:true,notice:failure}:undefined,details());
          }
          for(const row of decisions)console.log(row);
          // A stopped run prints its closing lines below.
          if(failure&&!stoppedByUser&&explains&&outcome?.samples)process.stdout.write(closing('failed'));
        } finally {await ipc?.close();}
      }
    })();
    if(!result) {
      // Without a sample no result was printed above, so say here that the run stopped.
      if(explains&&outcome?.samples)process.stdout.write(closing('stopped'));
      else console.log('Run stopped before it finished. Results: '+directory);
      return 1;
    }
    if(deterministic){
      await finishRun(deterministic);
      for(const entry of deterministic.report)console.error(describeDrift(entry));
      if(v.json)console.error(JSON.stringify({deterministic:{report:deterministic.report,failures:deterministic.failures}}));
      for(const failure of deterministic.failures)console.error(failure);
      if(deterministic.report.length||deterministic.failures.length){
        const bad=deterministic.report.length+deterministic.failures.length;
        console.error('Run failed: '+bad+' deterministic check'+(bad===1?'':'s')+' failed'+(v.baseline?' against baseline "'+v.baseline+'"':'')+'. Results: '+directory);
        return 3;
      }
    }
    if(!v.json&&'cores' in result)console.log('Cores: '+result.cores+('coresReason' in result?' ('+result.coresReason+')':''));
    const loaded='plugins' in result?'Plugins: '+(result.plugins as string[]).join(', ')+'\n':'';
    const completed=loaded+'Completed '+result.completed+' iteration'+(result.completed===1?'':'s')+'.';
    if(v.json)console.log(JSON.stringify((await import('../schemas/index.js')).published('journey-run-result',result)));
    else if(explains&&outcome)process.stdout.write(completed+'\n'+closing(stoppedByUser?'stopped':'passed'));
    else console.log(completed+' Results: '+directory);
    return 0;
  } finally {process.off('SIGINT',interrupt);process.off('SIGTERM',stop);}
}
