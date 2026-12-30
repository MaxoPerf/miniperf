import {canPackageApi,nativeApiExecutorList} from '../portable-executors.js';
import {describeTest} from './predicate.js';
import {parse as parseYaml} from 'yaml';
import {isDeepStrictEqual} from 'node:util';
import {expandNativeApi} from './api-native-flows.js';
import {closeSync,existsSync,mkdirSync,openSync,readFileSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {correlationCommand,readApiFile} from './api-correlation-cli.js';
import {parseCorrelationJson} from './api-correlation.js';
import {freeRuntimeAllowance,freeExhaustedAdvice} from './free-runtime.js';
import {runtimeAiMessage,runtimeAiWarning,runtimeDemand,sharedBudget,type estimateRuntime} from './decision-budget.js';
import {runNativeApi} from './api-native-run.js';
import type {NativeApiSample} from '../executors/load/api-host.js';
import {apiExecutionCount,apiNativeGroups,previewApiGroups,runNativeApiGroups} from './api-native-groups.js';
import {apiSourceMap,compileNativeApi,compileNativeShard,compilePortableApi} from './api-native-export.js';
import {cliTunnels} from './tunnels.js';
import {terminalQuestions} from './questions.js';
import {createInterface} from 'node:readline/promises';
import {lockPath as compiledLock,type CompiledLine} from './compile.js';
import {takeControlOptions} from '../controls/environment.js';
import {serveControlIpc} from '../controls/ipc.js';
import {ActiveControlRegistry,FileRevisionStore} from '../controls/registry.js';
import {attachTerminal} from '../terminal/index.js';
import {describeReceipt} from '../terminal/report.js';
import {attachPlainTerminal} from '../terminal/plain.js';
import {closingLines,criteriaTable,failureBlocks,shellQuote,writeLastRun} from './failures.js';
import {liveWindowMs,ResultAggregator} from '../results.js';
import {parseArgs} from '../cli-options.js';
import {resolve,relative,dirname,join,basename} from 'node:path';
import {randomUUID} from 'node:crypto';
import {takeBroker} from './broker.js';
import {assignmentFromEnv,readManagedSecrets,takePublicEnv,takeResourceGrant,takeTunnelOrigins} from './managed.js';
import {describeAction,describeControl,loadProfile,stepTree} from '../terminal/plan.js';
import {detectLook,safe,transliterate} from '../terminal/chart.js';
import {pausable} from './breakpoints.js';
import {profileValues} from './variables.js';
import {countSteps,fields,isBrowserDriver,readProject,stepSources,summarizeControls,browserConfiguration} from './project.js';
import {resolveSecrets} from './secret-defaults.js';
import {nativeControlExport} from './native-control-export.js';
import {planJourney,compileJourney,runJourney,frozenControlProject,requireControlDriver,openJourneyLines,visitOrigins} from './api.js';
import {finishRun,loadRecordedResponses,newDeterministicRun,seedFor} from './deterministic-replay.js';
import {describeDrift,fileStore} from './baseline-diff.js';
import {readFile} from 'node:fs/promises';
import {checkProject} from './engine.js';
import {redactRecordings} from './api-autolink.js';
import {createProvider} from './provider.js';
import {resolveJudgeSettings} from './judge.js';
import {applyAiDefaults,chooseProvider,expandProfile,onTerminal,resolveAi,withChoiceHint} from './provider-defaults.js';
import {gateMessage,NeedsPage,ProviderRequired,type GateRow,type OpenLine} from './gate.js';
import {deterministic} from './deterministic.js';
import {isAddress,missingProject,loadFlags,quickNotice,saveQuickFile} from './quick.js';
import {miniperf} from '../command.js';
import {noteRun,noteStopped} from '../usage.js';

// Expansion may re-serialise an unchanged project. Only a different project is a reviewed one.
function sameProject(a:string,b:string){
  try{return a===b||isDeepStrictEqual(parseYaml(a),parseYaml(b));}catch{return false;}
}

const help = `miniperf plan|compile|run [project.yaml]
       miniperf run URL... [--users N] [--duration D]
  --users N             With run: users at once, for a URL or a file with one execution row
  --duration D          With run: how long to run, for example 30s. A URL without either sends one request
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
  --runtime-concurrency N  With run --executor, how many runtime decisions may call the provider at once
  --runtime-queue-limit N  With --runtime-concurrency, how many decisions may wait for a free slot, at most --runtime-budget. A waiting decision spends its own deadline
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
  --live                Always run each scenario once in a browser during compile. Without it, compile runs a browser only for lines that need the page: after one question on a terminal, or with --allow-generated
  --evaluate-runtime    Allow runtime AI decisions with masked screenshots during a browser pass
  --suggest-pages       Preview local page maps with --live --json
  --no-share-page       Send nothing of your site to the compile provider. By default compile and run send what the page
                        shows, as text and if needed as a screenshot, and may read GET addresses for HTTP steps.
                        Passwords and field values are left out (--share-page is accepted)
  --progress            Stream compilation decisions, runtime receipts or journey outcomes on stderr
  Journey budgets       Set reporting with passfail criteria such as "p95 of Get order > 500ms" or "fail > 1%", checked at the end of the run, or while it goes on with a time window or stop, on one worker. With a fail rule, a user goes on after a failed step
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
  AI controls           Without a mode, AI picks a fixed rule or a live answer for each question. A terminal asks before live
                        answers; elsewhere pass --runtime-provider or --provider. Saved defaults do not grant access.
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
  --platform-run        A platform started this run: allow its secrets, config values, tunnels, error bodies and runtime broker without a review (not with --frozen)
  --step-events FILE    Write one JSON line when a step starts, passes, fails or is skipped, for a live view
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

/** `interactive:false` is for a command run on the user's behalf (`ci`): it never probes, asks or saves a provider. */
export async function journeyCommand(command:string,args:string[],call:{interactive?:boolean}={}) {
  try{return await journey(command,args,call);}
  catch(error){
    if(error instanceof Declined){console.error(error.message);return 1;}
    locateOpenLines(error,args);
    throw withChoiceHint(error,args);
  }
}

/** The user answered no. Nothing ran and no lock was written. */
class Declined extends Error{}

const localLoadOnly='--users and --duration work only with a local journey that uses the built-in engine. Change the file instead.';

/** --users and --duration change one execution row. Say what to do when a file has more. */
function requireOneRow(file:string,selected:string|undefined){
  const {project,criteria}=readProject(file,selected);
  const rows=(project.execution??Object.keys(project.scenarios as object).map(scenario=>({scenario}))) as {scenario:string;driver?:unknown}[];
  const chosen=rows.filter(row=>selected===undefined||row.scenario===selected);
  // Native API drivers are refused where the file is read.
  if(chosen.some(row=>isBrowserDriver(row.driver)))throw Error(localLoadOnly);
  if(chosen.length<2)return;
  const choose=!criteria&&new Set(chosen.map(row=>row.scenario)).size===chosen.length;
  throw Error(basename(file)+' has '+chosen.length+' execution rows'+(criteria?' and failure criteria':'')+'. '+
    (choose?'Choose one with --scenario NAME.':'Change concurrency and duration in the file.'));
}

/** File and line of compiled or open lines, when the project can be read. */
function located<T extends OpenLine>(file:string,lines:T[]):(T&GateRow)[]{
  let plans:ReturnType<typeof readProject>['plans']=[],source='';
  try{plans=readProject(file).plans;source=readFileSync(file,'utf8');}catch{/* the name of the file is enough */}
  return lines.map(line=>{
    const plan=plans.find(item=>item.name===line.scenario)??plans[0];
    const at=plan&&stepSources(plan,file,source)(line.path);
    return {...line,file:basename(at?.file||file),line:at?.line,text:line.instruction};
  });
}

/** The SDK and native export name steps. On the command line name the file line and the commands that set a provider up. */
function locateOpenLines(error:unknown,args:string[]){
  if(!(error instanceof Error)||error instanceof NeedsPage)return;
  const file=()=>resolve(args.find(arg=>/\.ya?ml$/i.test(arg)&&existsSync(arg))??'miniperf.yaml');
  if(error instanceof ProviderRequired){error.message=gateMessage(located(file(),error.lines));return;}
  const refused=/^(?:.*?\.)??(steps\[\d+\][^ "]*?)(?:\.ai)? "([\s\S]*)" cannot be compiled for --executor\. /.exec(error.message);
  if(!refused){
    // "login.steps[2]: ..." is a place in the plan. The reader has the file.
    const place=/^(?:([\w-]+)\.)?(steps\[\d+\][^\s:]*?)(?:\.ai)?: /.exec(error.message);
    const [row]=place?located(file(),[{scenario:place[1]??'',path:place[2],instruction:''}]):[];
    if(row?.line)error.message=row.file+':'+row.line+': '+error.message.slice(place![0].length);
    return;
  }
  const [row]=located(file(),[{scenario:'',path:refused[1],instruction:refused[2]}]);
  error.message=row.file+(row.line?':'+row.line:'')+' '+error.message.slice(error.message.indexOf('"'));
}

const target=(value:Record<string,unknown>)=>typeof value.css==='string'?value.css:
  typeof value.role==='string'?value.role+' "'+value.name+'"':JSON.stringify(value.locators??value);
/** One compiled action in words. Secrets stay references. */
function readable(action:Record<string,unknown>){
  const [kind,value]=Object.entries(action)[0] as [string,any];
  if(kind==='go')return 'go '+value;
  if(kind==='click')return 'click '+target(value);
  if(kind==='type')return 'type '+value.value+' into '+target(value);
  if(kind==='assertText')return 'expect text "'+value.expected+'" in '+target(value);
  if(kind==='assertValue')return 'expect value "'+value.expected+'" in '+target(value);
  if(kind==='select')return 'select '+JSON.stringify(value.option)+' in '+target(value);
  if(kind==='hover')return 'hover '+target(value);
  if(kind==='upload')return 'upload '+value.file+' to '+target(value);
  if(kind==='drag')return 'drag '+target(value.source)+' to '+target(value.target);
  if(kind==='request')return value.method+' '+value.url+(value.headers?' with '+JSON.stringify(value.headers):'')+(value.json?' '+JSON.stringify(value.json):'')+(value.status?', expect '+value.status:'');
  if(kind==='httpAssert')return 'expect '+value.cases.map(checkText).join(', ');
  return kind+' '+JSON.stringify(value);
}
function checkText({test,value}:NonNullable<CompiledLine['predicate']>['cases'][number]){
  const text=describeTest(test);
  return value===true?text:text+' means '+value;
}
/** What each new line will do, for review before it runs. */
function describeLines(rows:(CompiledLine&GateRow)[]){
  return rows.map(row=>'  '+(row.line??'?')+'  '+safe(row.text)+(row.actions?
    row.actions.map((action,i)=>'\n      '+safe(readable(action))+(row.explored?.includes(i)?'  (used to find the target)':'')+
      (row.unnamed&&/^(?:POST|PUT|PATCH|DELETE) /.test(readable(action))?'  (changes data, the sentence does not name this method or a value)':'')).join(''):
    '  →  '+(row.predicate?safe(row.predicate.cases.map(checkText).join(', ')):'decided by AI during the run'))).join('\n')+'\n';
}
function explainLines(rows:(CompiledLine&GateRow)[]){
  return rows.map(row=>'  '+(row.line??'?')+'  '+safe(row.text).padEnd(28)+' '+(row.result==='compiled'&&row.reason!=='new'?
    'compiled ('+(row.reason==='dependency'?'dependency changed: '+row.dependency:'this or an earlier step changed')+')':
    row.result==='compiled'?'compiled (new)':row.result)+(row.live?' · live: '+row.live:'')).join('\n');
}
/** No is false. Ctrl+C and end of input are no answer: undefined. */
async function yes(question:string){
  if(process.stdin.readableEnded||process.stdin.destroyed)return;
  const io=createInterface({input:process.stdin,output:process.stderr,terminal:true});
  const closed=new Promise<undefined>(done=>{io.once('close',()=>done(undefined));io.once('SIGINT',()=>done(undefined));});
  try{const answer=await Promise.race([io.question(question),closed]);return answer===undefined?answer:/^y(es)?$/i.test(answer.trim());}
  catch{return;}
  finally{io.close();}
}

async function journey(command:string,args:string[],call:{interactive?:boolean}) {
  const secretFd=process.env.MAXOPERF_SECRET_FD;
  delete process.env.MAXOPERF_SECRET_FD;
  if(secretFd!==undefined&&secretFd!=='3')throw Error('Invalid managed secret descriptor');
  // A run that a platform started. It is read before the bindings, because their limits differ.
  const platformRun=args.slice(0,args.indexOf('--')>>>0).includes('--platform-run');
  const resourceGrant=takeResourceGrant();
  const tunnelOrigins=takeTunnelOrigins(platformRun);
  const publicEnv=takePublicEnv(platformRun);
  const str={type:'string'} as const, flag={type:'boolean'} as const;
  if(args.slice(0,args.indexOf('--')>>>0).some(arg=>arg==='-o'||/^-o[\w-]+\./.test(arg)))
    throw Error("Unknown option '-o'. Native projects do not take configuration overrides. Edit the project file, or use the options in "+miniperf+" run --help.");
  // A bare --correlate on compile means: produce the recordings yourself.
  const {values:v,positionals}=parseArgs({args:args.map((a,i)=>a==='--correlate'&&command==='compile'&&(i===args.length-1||args[i+1].startsWith('-'))?'--correlate=':a),allowPositionals:true,options:{
    'save-recordings':str,correlate:str,'approve-correlation':str,'accept-correlation':{...str,multiple:true},'accept-ambiguous':flag,repair:flag,'runtime-budget':str,'runtime-concurrency':str,'runtime-queue-limit':str,executor:str,portable:flag,explain:flag,'check-free':flag,'show-guidance':flag,directive:{...str,multiple:true},
    'project-revision':str,'worker-partition':str,'suggest-pages':flag,ask:flag,help:{...flag,short:'h'},json:flag,plain:flag,progress:flag,live:flag,'evaluate-runtime':flag,'share-page':flag,'no-share-page':flag,preview:flag,step:str,until:str,only:{...str,multiple:true},changed:flag,scenario:str,browsers:str,profile:str,frozen:flag,'strict-replay':flag,
    'compile-provider':str,'compile-model':str,'compile-endpoint':str,'compile-api-key-env':str,
    'compile-api-key-header':str,'runtime-api-key-header':str,'api-key-header':str,
    'judge-provider':str,'judge-model':str,'judge-endpoint':str,'judge-api-key-env':str,
    'runtime-provider':str,'runtime-model':str,'runtime-endpoint':str,'runtime-api-key-env':str,
    stream:flag,'compile-stream':flag,'runtime-stream':flag,provider:str,endpoint:str,model:str,'api-key-env':str,'allow-generated':flag,'trust-tools':flag,'break':{type:'string',multiple:true},output:str,
    users:str,duration:str,'allow-monitor':{...str,multiple:true},tunnel:{...str,multiple:true},expose:{...str,multiple:true},'tunnel-token':{...str,multiple:true},'browser-endpoint':str,'browser-cdp':str,deterministic:flag,baseline:str,'update-baseline':flag,secret:{...str,multiple:true},env:{...str,multiple:true},plugin:{...str,multiple:true},cores:str,'step-events':str,'platform-run':flag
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
  const browserPass=command==='compile'&&!v.preview&&!v.frozen&&(!!v.live||!!v['allow-generated']&&!v['no-share-page']&&!(tunnelOrigins||v.tunnel||v.expose||v['tunnel-token']));
  if(v['evaluate-runtime']&&!browserPass) throw Error('Use --evaluate-runtime with compile --live, or with --allow-generated');
  if(v['suggest-pages']&&(command!=='compile'||!v.live||!v.json)) throw Error('Use --suggest-pages with compile --live --json');
  if(v.ask&&!browserPass) throw Error('Use --ask with compile --live, or with --allow-generated');
  if(v['allow-monitor']&&(command!=='run'||v.executor!==undefined)) throw Error('Use --allow-monitor with a journey run');
  if(v.plugin&&(command!=='run'||v.executor!==undefined)) throw Error('Use --plugin with a journey run');
  if(v.cores!==undefined&&(command!=='run'||v.executor!==undefined)) throw Error('Use --cores with a journey run');
  if(v['step-events']!==undefined&&(command!=='run'||v.executor!==undefined)) throw Error('Use --step-events with a journey run');
  if((v.deterministic||v.baseline!==undefined||v['update-baseline'])&&(command!=='run'||v.executor!==undefined||!v.deterministic))
    throw Error('Use --deterministic with a journey run, and --baseline or --update-baseline only with --deterministic');
  if(v.help&&!secretFd&&!tunnelOrigins&&!resourceGrant){console.log(help);return 0;}
  const flags=loadFlags(v.users,v.duration);
  if(flags&&command!=='run') throw Error('--users and --duration work only with run.');
  const urls=command==='run'&&positionals.some(isAddress)&&positionals.every(isAddress)?positionals:undefined;
  if(positionals.length>1&&!urls) throw Error('Expected one project file');
  let file=resolve(positionals[0]??'miniperf.yaml');
  const missing=!urls&&missingProject(positionals[0]);
  const broker=takeBroker();
  const assignment=command==='run'?assignmentFromEnv():undefined;
  if((flags||urls)&&(assignment||v['project-revision']!==undefined||v.executor!==undefined))throw Error(flags
    ?localLoadOnly
    :'A URL runs on your machine with the built-in engine. Remove --executor and --project-revision.');
  // Users and duration of a URL go into its file. For a file they replace the load while it is read.
  if(urls){
    const saved=await saveQuickFile(urls,flags??{},process.cwd());
    (v.json?console.error:console.log)(quickNotice(urls,flags??{},saved));
    file=resolve(saved);
  }else if(flags&&!missing)requireOneRow(file,v.scenario);
  if(v['platform-run']&&(command!=='run'||!assignment||v.frozen||v.executor!==undefined||resourceGrant))
    throw Error('Use --platform-run with run, for a run that a platform started with a complete assignment (MAXOPERF_RUN_ID, MAXOPERF_RUNNER_ID, MAXOPERF_SCENARIO_MANIFEST), without --frozen, --executor or a resource grant');
  if(secretFd&&broker&&!platformRun)throw Error('Managed secret bindings cannot be used with a runtime broker');
  if(platformRun){
    // No review is bound to this run. The bindings and the broker are used as they came, and nothing of a resource grant is unlocked.
    assignment!.platformRun=true;
    if(broker)assignment!.broker=broker;
  }else if(assignment?.captureErrorBodies||resourceGrant||assignment?.shared||publicEnv||broker||secretFd||tunnelOrigins||(assignment&&(v.tunnel||v['tunnel-token']))){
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
  if(missing)throw missing;
  const compileCorrelation=command==='compile'&&v['approve-correlation']===undefined&&!v['accept-correlation'];
  if(compileCorrelation&&v['save-recordings']!==undefined&&v.correlate!=='')
    throw Error('Use --save-recordings with a bare --correlate, and not with a recordings file');
  if(!compileCorrelation&&v['save-recordings']!==undefined)throw Error('Use --save-recordings with compile');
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
      if(v['runtime-budget']!==undefined||v['runtime-concurrency']!==undefined||v['runtime-queue-limit']!==undefined)throw Error('Use --runtime-budget, --runtime-concurrency and --runtime-queue-limit with driverless API projects. Reviewed native journeys use their frozen decision limit.');
      if(v['check-free'])throw Error('Free evaluation does not support AI control journeys.');
      if(command==='plan')requireControlDriver(readProject(file),expectedDriver);
      if(command==='run'&&!v.frozen)throw Error('Review the native journey first and use run --executor with --frozen');
      v.executor=undefined;
    }
  }
  if(v['strict-replay']&&(!v.frozen||command!=='run'||v.live||v['evaluate-runtime']||v.executor!==undefined))throw Error('--strict-replay requires journey run --frozen and cannot evaluate live');
  if(v.portable&&(!canPackageApi(v.executor)||!['plan','compile'].includes(command)))
    throw Error('Use --portable with plan or compile --executor '+nativeApiExecutorList);
  for(const name of ['runtime-budget','runtime-concurrency','runtime-queue-limit'] as const)
    if(v[name]!==undefined&&(command!=='run'||v.executor===undefined))throw Error('Use --'+name+' with run --executor');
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
    const allowed=['executor','allow-generated','runtime-budget','runtime-concurrency','runtime-queue-limit','runtime-provider','runtime-model',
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
    const concurrency=v['runtime-concurrency'],queueLimit=v['runtime-queue-limit'];
    if(concurrency!==undefined&&!/^[1-9]\d{0,5}$/.test(concurrency))throw Error('--runtime-concurrency must be a whole number of 1 or more');
    if(queueLimit!==undefined&&!/^(0|[1-9]\d{0,5})$/.test(queueLimit))throw Error('--runtime-queue-limit must be a whole number of 0 or more');
    if(queueLimit!==undefined&&concurrency===undefined)throw Error('Use --runtime-queue-limit with --runtime-concurrency');
    if(Number(queueLimit??0)>Number(budget))throw Error('--runtime-queue-limit must not be larger than --runtime-budget');
    if(concurrency!==undefined&&!config)throw Error('Use --runtime-concurrency and --runtime-queue-limit with --runtime-provider and --runtime-budget');
    if(concurrency!==undefined&&free)throw Error('--runtime-concurrency and --runtime-queue-limit do not apply to the free runtime');
    const controller=new AbortController();
    const stop=()=>{noteStopped();controller.abort();};
    process.on('SIGINT',stop);
    process.on('SIGTERM',stop);
    try{
      const {signal}=controller;
      const key=config?.key;
      const apiKey=key?bindings([key])[key]:undefined;
      if(key&&!apiKey)throw Error('Empty provider key binding');
      const freeRuntime=free?{origin:config.endpoint,maxCalls:Number(budget),onUsage}:undefined;
      // A refused decision stops the engine, which only says that it exited. The failed receipts name why.
      const reasons=new Set<string>();
      const runtime=config&&!free?{allowRuntime:true,onReceipt:(receipt:{outcome:string;reasonCode?:string})=>{if(receipt.outcome==='operational_failure'&&receipt.reasonCode)reasons.add(receipt.reasonCode);},maxCalls:Number(budget),concurrency:concurrency===undefined?undefined:Number(concurrency),queueLimit:queueLimit===undefined?undefined:Number(queueLimit),secrets:apiKey?[apiKey]:[],
        provider:createProvider({...config,apiKey,signal,inheritAgentKey:false})}:undefined;
      const source=nativeSource!;
      const yamls=apiExecutionCount(source)>1?apiNativeGroups(source,expandDriverlessApi):[{name:'',yaml:expandDriverlessApi(source)}];
      const {previewApiIntent,parseIntentLock}=await import('./api-intent.js');
      const {groupIntentLock}=await import('./api-native-groups.js');
      const intentFile=file.replace(/\.ya?ml$/i,'')+'.intent-lock.json';
      const intentLock=existsSync(intentFile)?parseIntentLock(readFileSync(intentFile,'utf8')):undefined;
      const open=yamls.flatMap(group=>previewApiIntent(group.yaml,group.name?groupIntentLock(intentLock,group.name):intentLock).open);
      applyAiDefaults(v,{role:'compile',needed:open.length>0,managed:false,detect:true});
      const compiler=role('compile-');
      noteRun({script:'journey',executors:[v.executor],ai:{compile:open.length>0&&!!compiler,runtime:!!config}});
      if(open.length&&compiler&&!v.json)console.error('Compiling '+open.length+' step'+(open.length===1?'':'s')+' with '+compiler.provider+'…');
      const compileKey=compiler?.key?bindings([compiler.key])[compiler.key]:undefined;
      if(compiler?.key&&!compileKey)throw Error('Empty compile provider key binding');
      const compileProvider=compiler?createProvider({...compiler,apiKey:compileKey,signal,inheritAgentKey:false}):undefined;
      // The dashboard of a script run. It opens with the first sample, so a refused run prints as before.
      const interactive=!v.json&&!v.plain&&process.stdin.isTTY&&process.stdout.isTTY;
      const aggregator=new ResultAggregator(),meta={title:basename(file)},warnings:string[]=[];
      let view:ReturnType<typeof attachTerminal>|undefined;
      const runOptions={signal,allowGenerated:true,runtime,freeRuntime,compileProvider,intentLock,
        onWarning:(message:string)=>{if(view)warnings.push(message);else console.error(message);},
        ...(interactive&&{sample:(row:NativeApiSample)=>{
          if(!view){process.stdin.resume();view=attachTerminal({handoff:{project:file},aggregator,meta,onStop:stop});}
          aggregator.add({scenarioId:meta.title,executor:v.executor!,label:row.label,sampleKind:'request',
            timestampMs:row.timestampMs,elapsedMs:row.elapsedMs,outcome:row.passed?'passed':'failed_error_code',
            ...(row.responseCode&&{responseCode:row.responseCode}),
            ...(!row.passed&&{error:{code:row.responseCode??'STEP_FAILED',message:'Native HTTP request failed'}})});
          view.refresh();
        }}),
        ...(v['trust-tools']&&{trustTools:{root:dirname(file)}})};
      // Keeps the finished dashboard open, then leaves its figures in the scrollback.
      async function watched<T>(running:Promise<T>){
        let ending:'completed'|'failed'='completed',notice:string|undefined;
        try{return await running;}
        catch(error){
          if(reasons.size&&error instanceof Error)error.message+=' ('+[...reasons].join(', ')+')';
          ending='failed';notice=error instanceof Error?error.message:String(error);throw error;
        }
        finally{
          if(view){
            const end=notice===undefined?undefined:{notice,failed:true};
            view.finish(ending,end);await view.hold();view.dispose();
            attachPlainTerminal(aggregator,process.stdout,'all',{title:meta.title}).finish(ending,end);
            for(const message of warnings)console.error(message);
          }
        }
      }
      if(apiExecutionCount(source)>1){
        const grouped=await watched(runNativeApiGroups(source,v.executor,runOptions,expandDriverlessApi));
        console.log(v.json?JSON.stringify(grouped):[
          grouped.ok?'PASS':'FAIL',v.executor,grouped.summary.groups+' groups',grouped.observed.requests+' requests',
          grouped.observed.failed+' failed samples',grouped.runtime.passed+'/'+grouped.summary.runtimeCalls+' runtime checks passed',
          ...grouped.groups.map(g=>'\n  '+(g.ok?'PASS ':'FAIL ')+safe(g.name)+' · '+g.observed.requests+' requests')
        ].join(' · '));
        return grouped.ok?0:3;
      }
      const result=await watched(runNativeApi(expandDriverlessApi(source),v.executor,runOptions));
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
        const {previewApiIntent,recompileApiIntent,parseIntentLock}=await import('./api-intent.js');
        const {groupIntentLock}=await import('./api-native-groups.js');
        const intentFile=file.replace(/\.ya?ml$/i,'')+'.intent-lock.json';
        const lock=existsSync(intentFile)?parseIntentLock(readFileSync(intentFile,'utf8')):undefined;
        // Refuse an unsupported export in any group before contacting a provider.
        for(const group of groups)compileNativeApi(previewApiIntent(group.yaml).yaml,v.executor!);
        const open=groups.flatMap(group=>previewApiIntent(group.yaml,groupIntentLock(lock,group.name)).open);
        const needed=open.length>0;
        applyAiDefaults(v,{role:'compile',needed,managed:false,detect:true});
        const config=role('compile-');
        // All groups at once, before the first provider call.
        if(needed&&!config)throw new ProviderRequired(open);
        const apiKey=config?.key?bindings([config.key])[config.key]:undefined;
        if(config?.key&&!apiKey)throw Error('Empty provider key binding');
        const controller=new AbortController();
        const stop=()=>controller.abort();
        process.on('SIGINT',stop);process.on('SIGTERM',stop);
        try{
          const provider=config?createProvider({...config,apiKey,signal:controller.signal,inheritAgentKey:false}):undefined;
          const next:import('./api-intent.js').IntentLock={version:1,steps:{}};
          for(const group of groups){
            const sub=groupIntentLock(lock,group.name);
            let yaml=group.yaml;
            if(previewApiIntent(yaml).yaml!==yaml){
              const result=await recompileApiIntent(yaml,provider,{signal:controller.signal,executor:v.executor,lock:sub});
              yaml=result.yaml;
              for(const [id,row] of Object.entries(result.lock.steps))next.steps[group.name+'/'+id]=row;
            }
            compiled.push({group,...compileNativeApi(yaml,v.executor!)});
          }
          if(v.output&&Object.keys(next.steps).length)writeFileSync(intentFile,JSON.stringify(next,null,2)+'\n',{mode:0o600});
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
      try{
        const {previewApiIntent,parseIntentLock}=await import('./api-intent.js');
        const intentFile=file.replace(/\.ya?ml$/i,'')+'.intent-lock.json';
        needed=previewApiIntent(yaml,existsSync(intentFile)?parseIntentLock(readFileSync(intentFile,'utf8')):undefined).compileCalls>0;
      }catch{/* the compile below reports an invalid project */}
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
    const intents=command==='compile'&&previewApiIntent(yaml).yaml!==yaml;
    if(config||v.frozen||intents){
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
  const selection={profile:v.profile,directives:v.directive,scenario:v.scenario,browsers:v.browsers?.split(','),load:urls?undefined:flags};
  const selected=v.step!==undefined||v.until!==undefined;
  if(command!=='run'&&v.break) throw Error('Use --break with run');
  if(command==='plan'&&v.progress)throw Error('Use --progress with compile or run');
  if(command!=='compile'&&(selected||v.changed||v.preview||v.live)) throw Error('Use compile for partial selection or preview');
  if(command==='plan'&&(v['share-page']||v['no-share-page'])) throw Error('Use --no-share-page with compile or run');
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
  // Questions are only for a person at this terminal: not for CI, JSON, a managed run or `ci`.
  const terminal=!assignment&&onTerminal({json:v.json,interactive:call.interactive});
  let openLines:(OpenLine&GateRow)[]=[],liveQuestions=false;
  if(command!=='plan'&&!assignment){
    // Settings from the environment, `miniperf ai use` or an installed agent apply only when a step needs them.
    let runtimeAi=false;
    try{
      const plans=readProject(resolve(file),selection.scenario,selection.browsers,selection.directives,selection.load).plans;
      const modes=plans.flatMap(plan=>plan.resolution.map(row=>row.mode));
      // A legacy assertion must not silently authorize a decision in the same project.
      runtimeAi=!plans.some(plan=>plan.controls?.length)&&modes.includes('runtime')&&(command==='run'||!!v['evaluate-runtime']);
    }catch{/* the command reports an invalid project */}
    if(!v['check-free']){
      const named=v.provider!==undefined||['provider','model','endpoint','api-key-env','api-key-header','stream'].some(name=>(v as Record<string,unknown>)['compile-'+name]!==undefined);
      liveQuestions=command==='run'&&!named&&v['runtime-provider']!==undefined;
      if(!v.frozen&&!v.preview){
        try{
          openLines=await openJourneyLines(file,{signal:AbortSignal.timeout(30000),...selection,step:v.step,until:v.until,changed:v.changed,trustTools:v['trust-tools'],env:publicEnv??bindings(v.env),
            liveQuestions});
        }catch{/* the command reports an invalid project */}
      }
      const compiles=openLines.length>0&&!named;
      // A saved or installed agent is not called for a run nobody watches unless its actions were allowed.
      if(compiles&&command==='run'&&!terminal&&!v['allow-generated']){
        const from=(path:string)=>shellQuote(relative(process.cwd(),path));
        throw Error(gateMessage(openLines,'Compile first: '+miniperf+' compile '+from(file)+', then commit '+from(compiledLock(file))));
      }
      if(terminal&&compiles&&!resolveAi({role:'compile',needed:true,managed:false,flags:{}})){
        try{await chooseProvider();}
        catch(error){throw Error((error as Error).message+'\n'+gateMessage(openLines));}
      }
      if(compiles)applyAiDefaults(v,{role:'compile',needed:true,managed:false,detect:true});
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
    const bundle=readProject(resolve(file),selection.scenario,selection.browsers,selection.directives);
    // A scenario without browser steps opens no browser, whatever its executor says.
    let browserless=new Set<string>();
    try{
      const {browserUsers}=checkProject(bundle,{trustTools:true,evaluator:true,apiEvaluator:true,controlEvaluator:true,workers:1});
      browserless=new Set(bundle.plans.filter(plan=>!browserUsers.has(plan)).map(plan=>plan.name));
    }catch{/* plan shows the configured browsers; run reports why it cannot start */}
    const isHttp=(index:number)=>engines[index]==='http'||browserless.has(summary[index]!.name);
    const look=detectLook(process.stdout),columns=Math.max(60,Math.min(process.stdout.columns||100,120));
    if(!v.json&&!look.unicode){ // plan prose carries middle dots, multiplication signs and arrows; keep ASCII terminals ASCII
      const write=console.log.bind(console);
      console.log=(...parts:unknown[])=>write(...parts.map(part=>typeof part==='string'?transliterate(part,look):part));
    }
    if(!v.json){
      console.log('Plan only. No request is sent to the target.');
      process.stdout.write(loadProfile(summary.map((s,index)=>({...s,http:isHttp(index)})),look,columns));
      console.log('\nScenarios');
    }
    if(v.json) console.log(JSON.stringify({schemaVersion:modes?'1.2.0':hasControls?'1.1.0':'1.0.0',scenarios:summary,...(freeRuntime?{freeRuntime}:{})}));
    else for(const [index,s] of summary.entries()) {
      const http=isHttp(index);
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
      // Addresses built from config read as they will be called. Secrets and other names stay references.
      const {raw}=profileValues(bundle.project,selection.profile);
      const fill=(text:string,depth=0):string=>depth>4?text:text.replace(/(?<!\$)\$\{config\.(\w+)\}/g,(all,name)=>
        ['string','number','boolean'].includes(typeof raw[name])?fill(String(raw[name]),depth+1):all);
      for(const plan of bundle.plans)
        if(!seen.has(plan.name)){seen.add(plan.name);process.stdout.write(stepTree(plan.name,pausable(plan.steps).map(step=>
          step.action.includes('${config.')?{...step,action:fill(step.action).replace(/\/\/[^\/@\s]*@/,'//').split('?')[0]!}:step),look));}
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
  const stop=()=>{noteStopped();controller.abort();};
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
      if(!v.preview)return client;
    };
    const free=runtime?.provider==='maxoperf';
    if(free&&(runtime.key||runtime.model||runtime.stream)) throw Error('Free runtime does not accept a model or API key, or streaming');
    const source=shared??compiler;
    // A question that no rule in the lock answers is shown the whole visit: its steps run once, then the AI chooses.
    // Without a terminal --allow-generated is the consent; on one the question names the visit and is asked once.
    let visitAsked=false;
    if((command==='compile'||command==='run')&&source&&!assignment&&!v.live&&!v.preview&&!v.frozen&&!v['no-share-page']&&v.executor===undefined&&
        !(tunnelOrigins||v.tunnel||v.expose||v['tunnel-token'])&&(v['allow-generated']||terminal)){
      const origins=openLines.length?visitOrigins(file,{...selection,env:publicEnv??bindings(v.env)},openLines):undefined;
      if(origins){
        if(!v['allow-generated']){
          visitAsked=true;
          if(!await yes('MiniPerf runs the steps of '+safe(relative(process.cwd(),file)||file)+' once against '+safe(origins.join(', '))+' and sends what it sees to '+source.provider+'. Continue? [y/N] '))
            throw new Declined('Nothing was run and the lock is unchanged. Write the question as one exact field, status or text, or run the command again and answer y.');
          v['allow-generated']=true;
        }
        v.live=true;
      }
    }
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
    // A run that may ask about the page asks that first and for secrets after it.
    const asksPage=command==='run'&&terminal&&openLines.length>0&&!v['allow-generated']&&!secretFd;
    const settings={...selection,browserEndpoint,tunnels:tunnelOrigins??(v.tunnel||v.expose||v['tunnel-token']?cliTunnels(v.tunnel,v.expose,v['tunnel-token']):undefined),signal,trustTools:v['trust-tools'],judge:resolveJudgeSettings({provider:v['judge-provider'],model:v['judge-model'],endpoint:v['judge-endpoint'],apiKeyEnv:v['judge-api-key-env']}),secrets:secretFd?await readManagedSecrets(signal,platformRun):v.preview?{}:asksPage?undefined:(command==='run'||v.live)&&!assignment?await resolveSecrets(file,v.secret):bindings(v.secret),
      secretSource:asksPage||command==='compile'&&!v.live&&!assignment&&!secretFd&&!v.preview&&(browserPass||terminal)?()=>resolveSecrets(file,v.secret):undefined,
      env:v.preview?{}:publicEnv??bindings(v.env),
      frozen:v.frozen,strictReplay:v['strict-replay'],provider:configure(shared),compileProvider:configure(compiler),runtimeProvider:free?undefined:configure(runtime),
      freeRuntime:free?{origin:runtime.endpoint,onUsage}:undefined,
      providerId:source?[source.provider,source.model].filter(Boolean).join('/'):undefined};
    const providerName=source?.provider??'the AI provider';
    // Before the first provider call, so the wait is explained and the user knows who receives the text.
    if(command==='run'&&openLines.length&&source&&!v.json)
      console.error('Compiling '+openLines.length+' step'+(openLines.length===1?'':'s')+' with '+providerName+'…');
    let pagesApproved=false,saved=false;
    // What the question about the page and, without a terminal, the line on stderr say.
    const sent='send what the page shows, as text and if needed as a screenshot, to '+providerName+'. Passwords and field values are left out.';
    const tries='It may also try menus and buttons to find a target; what it uses is saved and repeated on each run.';
    const reads=new Map<string,Promise<boolean>>();
    const warn=(message:string)=>console.error(v.json&&v.progress?JSON.stringify({warning:message}):message);
    const ask=async(from:string)=>{
      if(v['allow-generated']){
        if(!visitAsked)warn(providerName+' may read GET addresses of '+from+' and is sent the answers, without credentials. Turn this off with --no-share-page.');
        return true;
      }
      if(!terminal)return false;
      const answer=await yes('MiniPerf can read from '+from+' to find the path, and send what it reads to '+providerName+'. Continue? [y/N] ');
      if(answer===undefined)throw new Declined('Cancelled. Nothing was written.');
      return answer;
    };
    // A question that only AI can answer is never asked live without the user knowing it.
    const confirmLive=!terminal||free||shared||runtime?undefined:async(questions:(OpenLine&GateRow)[])=>{
      if(!applyAiDefaults(v,{role:'runtime',needed:true,managed:false,detect:true}))return;
      const chosen=role('runtime-')!;
      if(chosen.provider==='maxoperf')return;
      const one=questions.length===1;
      console.error(questions.map(row=>'  '+row.file+(row.line?':'+row.line:'')+'  '+safe(row.text)).join('\n')+'\n'+
        (one?'No fixed rule can answer this question.':'No fixed rule can answer these '+questions.length+' questions.')+' '+chosen.provider+
        ' answers '+(one?'it':'them')+' on every visit of every user, and is sent the masked response or page.');
      if(!await yes('Run with live answers? [y/N] '))throw new Declined('Stopped before the first request. To avoid live answers, ask for one exact field, status or text.');
      return configure(chosen);
    };
    const sharing={
      sharePage:v['no-share-page']?false:v['share-page']||undefined,
      onPageShare:()=>{
        if(!pagesApproved)warn('MiniPerf will '+sent+' '+tries+' Turn this off with --no-share-page.');
      },
      // A question about an unclear sentence needs no option on a terminal.
      askUser:terminal&&!v.frozen&&!v.preview?terminalQuestions(!!v.json):undefined,
      // Asked once for each origin of a command, before the first read from it.
      confirmHttpLook:async(origins:string[])=>{
        const fresh=origins.filter(origin=>!reads.has(origin)),answer=fresh.length?ask(safe(fresh.join(', '))):undefined;
        if(answer)for(const origin of fresh)reads.set(origin,answer);
        return (await Promise.all(origins.map(origin=>reads.get(origin)))).every(Boolean);
      },
      // On a terminal a line that needs the page is asked about once; --allow-generated answers in advance.
      confirmPage:!terminal||v.live||v.frozen||v.preview||command==='compile'&&v['allow-generated']?undefined:
        async(open:(OpenLine&GateRow)[],compiled:CompiledLine[])=>{
          if(v['allow-generated'])return;
          const before=located(file,compiled.filter(line=>line.result==='compiled'));
          let url:unknown;
          try{
            const bundle=readProject(file,selection.scenario,undefined,undefined,selection.load),[plan]=bundle.plans;
            url=browserConfiguration(bundle.project,plan.scenario).options.baseURL??(plan.steps as {go?:string}[]).find(step=>step.go)?.go;
          }catch{/* named below */}
          url??=before.flatMap(line=>(line.actions??[]) as {go?:string}[]).map(action=>action.go).find(Boolean);
          process.stderr.write(open.length+(open.length===1?' step needs':' steps need')+' to see the page:\n'+
            open.map(row=>'  '+row.file+':'+row.line+'  '+safe(row.text)).join('\n')+
            '\nMiniPerf can open '+safe(String(url??'the site'))+' in a browser, run the steps once, and '+sent+'\n'+
            tries+' The steps really happen there, for example an order.\n'+
            (before.length?'These run in the browser first:\n'+before.map(row=>'  '+row.file+':'+row.line+'  '+
              safe(row.actions?row.actions.map(readable).join(', '):row.text)).join('\n')+'\n':''));
          if(!await yes('Continue? [y/N] '))
            throw new Declined('Nothing was opened and the lock is unchanged. Write these steps with selectors, or run the command again and answer y.');
          pagesApproved=true;
        },
    };
    const confirmActions=command!=='run'||!terminal||v.frozen?undefined:async(lines:CompiledLine[])=>{
      process.stderr.write('New actions from AI:\n'+describeLines(located(file,lines)));
      // One user once: the page question already allowed the browser to do this. Any repetition is asked again.
      const once=pagesApproved&&planJourney(file,{...selection,lenient:true}).every(plan=>
        plan.concurrency*plan.browsers.length===1&&plan.iterations===1&&plan.durationMs===null);
      // Actions the AI chose to find a target are asked about even for one user.
      if(!v['allow-generated']&&(!once||lines.some(line=>line.explored||line.unnamed))&&!await yes('Run these actions? [y/N] '))
        throw new Declined('Nothing was run. The lock is unchanged. Change the step, or write it as an explicit step, and run again.');
      saved=true;
    };
    if(command==='compile'){
      // Claim the target before probing, so a bad path never costs the recordings.
      let saveFd:number|undefined;
      if(v['save-recordings']!==undefined){
        try{saveFd=openSync(v['save-recordings'],'wx',0o600);}
        catch(error){throw Error('Cannot save recordings to '+v['save-recordings']+': '+((error as NodeJS.ErrnoException).code==='EEXIST'?'the file already exists':(error as Error).message));}
      }
      try{
      const recordings=v.correlate?parseCorrelationJson(await readApiFile(v.correlate,8*1024*1024)):undefined;
      let compiledLines:CompiledLine[]=[];
      const {steps,scenarios,suggestions,linked}=await compileJourney(file,{
        ...settings,...sharing,onCompiledLines:lines=>{compiledLines=lines;},
        // Like run: what no fixed rule can answer is decided by the AI during the run. Compiling only writes that down; the run asks.
        authorizeRuntimeControl:(_,action)=>action!=='assert'||
          typeof (settings.runtimeProvider??settings.compileProvider??settings.provider)?.decideApi==='function',correlation:{recordings,force:v.correlate!==undefined},evaluateRuntime:v['evaluate-runtime'],
        onRuntimeReceipt:v.progress?receipt=>console.error(v.json?JSON.stringify({runtimeReceipt:receipt}):
          receipt.path+' · '+receipt.outcome+' · '+receipt.decisions+' decisions · '+receipt.reasonCode):undefined,
        suggestPages:v['suggest-pages'],onQuestion:v.ask?terminalQuestions(!!v.json):undefined,live:v.live?true:undefined,onWarning:message=>console.error(v.json&&v.progress?JSON.stringify({warning:message}):message),allowGenerated:v['allow-generated'],profile:v.profile,
        preview:v.preview,step:v.step,until:v.until,changed:v.changed,
        onProgress:event=>{
          if(v.progress)console.error(v.json?JSON.stringify(event):
            JSON.stringify(event.scenario)+' · '+event.path+' · '+event.mode+' · '+(event.activity??event.decision));
          else if(event.activity&&!v.json)console.error(safe(event.activity));
        }
      });
      const modes=scenarios.some(s=>s.controls?.some(c=>c.executionMode));
      const rows=located(file,compiledLines);
      if(!v.json&&rows.length)console.log(explainLines(rows));
      console.log(v.json?JSON.stringify({schemaVersion:rows.length?'1.2.0':modes?'1.1.0':'1.0.0',steps,scenarios,suggestions,
        ...(rows.length&&{lines:rows.map(({scenario,path,line,result,reason,dependency})=>({scenario,path,line,result,reason,dependency}))})}):'Compiled '+steps+' steps');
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
      if(!checkProject(readProject(file,selection.scenario,selection.browsers,selection.directives,selection.load),{trustTools:true,evaluator:true,apiEvaluator:true,workers:1}).browserUsers.size)
        throw Error('--deterministic needs a browser scenario. This project only sends HTTP requests.');
      const text=await readFile(file,'utf8');
      const recorded=await loadRecordedResponses(file,text);
      if(!recorded)console.error('No recorded responses in this project; the network is live. Clock, randomness and settling are still controlled.');
      const name=v.baseline??(v['update-baseline']?'default':undefined);
      deterministic=newDeterministicRun(seedFor(text),recorded,name===undefined?undefined:{name,store:fileStore(dirname(file),name),update:!!v['update-baseline']});
    }
    const directory=resolve(v.output??join(urls?process.cwd():dirname(file),'.miniperf','results',randomUUID()));
    const interactive=!v.break&&!v.progress&&!v.json&&!v.plain&&process.stdin.isTTY&&process.stdout.isTTY;
    const controls=ipcOptions?new ActiveControlRegistry({runId:ipcOptions.runId,sessionId:ipcOptions.sessionId??randomUUID(),
      store:new FileRevisionStore(join(directory,'control-'+ipcOptions.runId))}):
      interactive&&!assignment?new ActiveControlRegistry({runId:randomUUID(),sessionId:randomUUID()}):undefined;
    const aggregator=new ResultAggregator();
    aggregator.liveWindowMs=liveWindowMs;
    let users={active:0,stopped:0};
    let meta:{title:string;users?:number;durationMs?:number}={title:basename(file)};
    try {
      const kinds:string[]=[];
      const plans=planJourney(file,{...selection,lenient:true,onPlan:kind=>kinds.push(kind)});
      const users=plans.reduce((n,p)=>n+p.concurrency*p.browsers.length,0);
      noteRun({script:'journey',executors:plans.map((p,at)=>p.driver??p.browserDriver??(kinds[at]==='http'?'http':'journey')),
        browsers:plans.flatMap((p,at)=>p.driver||kinds[at]==='http'?[]:p.browsers),users,ai:{compile:!!(shared||compiler),runtime:!!(shared||runtime)}});
      if(!v.json)meta={title:basename(file),users,
        ...(plans.every(p=>p.durationMs!==null)&&{durationMs:Math.max(...plans.map(p=>p.durationMs!))})};
    }catch{/* The run itself reports an invalid project. */}
    // The live view takes the screen and keys, so it opens after preparation and its questions.
    let view:ReturnType<typeof attachTerminal>|undefined;
    const openView=()=>{if(interactive)process.stdin.resume();view=interactive?attachTerminal({handoff:{project:file,results:directory},aggregator,meta,users:()=>users,onStop:()=>{stoppedByUser=true;stop();},controls:assignment?undefined:controls}):undefined;};
    // No dashboard: the same rows and summary a piped project run prints. The closing line below names the results.
    const stream=!interactive&&!v.json?attachPlainTerminal(aggregator,process.stdout,'all',{title:meta.title,meta,users:()=>users.active}):undefined;
    const decisions:string[]=[];
    // What a local run explains about itself. A managed run's output is a saved log and stays as it was.
    let outcome:import('./api.js').JourneyRunSummary|undefined,pointer:{previous:boolean}|undefined;
    const explains=!assignment&&!v.json;
    const inspect=()=>pointer&&v.output===undefined?miniperf+' inspect':miniperf+' inspect '+shellQuote(directory);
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
        // The engine appends. Every run starts the file again.
        const stepEvents=v['step-events']===undefined?undefined:resolve(v['step-events']);
        if(stepEvents)writeFileSync(stepEvents,'',{mode:0o600});
        const report=await runJourney(file,{...settings,...sharing,
          ...(stepEvents&&{stepEvents}),
          confirmLive,liveQuestions,live:v.live?true:undefined,
          // A managed worker keeps one core and its output unchanged.
          cores:v.cores===undefined?assignment?undefined:'auto':v.cores==='auto'?'auto':Number(v.cores),...(v.plugin&&{plugins:v.plugin}),confirmActions,
          onProgress:event=>{
            if(!event.activity)return;
            if(v.progress&&v.json)console.error(JSON.stringify(event));
            else if(!v.json)console.error(safe(event.activity));
          },onPrepared:openView,onSummary:run=>{outcome=run;},expectedDriver,deterministic,debug,monitorPermissions:v['allow-monitor'],onMonitorWarning:message=>console.error(message),onWarning:message=>console.error(v.json&&v.progress?JSON.stringify({warning:message}):message),projectRevision:v['project-revision'],assignment,controls,drainSignal:drain?.signal,directory,profile:v.profile,allowGenerated:v['allow-generated'],
          onRuntimeReceipt:receipt=>{
            if(v.progress)console.error(v.json?JSON.stringify({runtimeReceipt:receipt}):describeReceipt(receipt));
            else if(!v.json&&receipt.mode==='decide')decisions.push(describeReceipt(receipt));
          },
          onJourneyOutcome:v.progress?event=>console.error(v.json?JSON.stringify({journeyOutcome:event}):
            event.sampleKind+' '+event.position+' · user '+event.userId+' · '+event.outcome):
            !v.json&&!view?event=>{
              if(event.outcome==='skipped')console.log(event.sampleKind+' '+event.position+' · skipped');
            }:undefined,
          onExecutionStart:()=>view?.refresh(),
          onUsers:(active,stopped)=>{users={active,stopped};},
          sample:v.json&&!debug?undefined:s=>{
            debug?.sample(s);
            if(v.json)return;
            aggregator.add(s);(view??stream)?.refresh();
          }});
        const stopped=stoppedByUser?{label:'STOPPED',notice:'Stopped before the run finished.'}:undefined;
        // The pointer is needed to name the next command, so write it before any line that does.
        if(!assignment&&outcome?.samples)pointer=await writeLastRun(process.cwd(),directory);
        view?.finish('completed',stopped);
        stream?.finish('completed',stopped,details());
        await view?.hold();
        return report;
      } catch(error) {
        failure=error instanceof Error?error.message:String(error);
        const ending=stoppedByUser?{label:'STOPPED',notice:'Stopped before the run finished.'}
          :{notice:error instanceof Error?error.message:String(error),failed:true};
        view?.finish(stoppedByUser?'completed':'failed',ending);
        if(!assignment&&outcome?.samples)pointer=await writeLastRun(process.cwd(),directory);
        // A run refused before its first sample has nothing to report.
        if(stream&&aggregator.transactionIndex('all').latestMs!==undefined)stream.finish(stoppedByUser?'completed':'failed',ending,details());
        await view?.hold();
        if(!stoppedByUser) throw error;
      } finally {
        debug?.close();
        try {
          view?.dispose();
          // The dashboard is gone: leave the figures in the scrollback.
          if(view&&aggregator.transactionIndex('all').latestMs!==undefined){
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
    const {failedIterations}=result as {failedIterations?:number};
    const loaded='plugins' in result?'Plugins: '+(result.plugins as string[]).join(', ')+'\n':'';
    const completed=loaded+'Completed '+result.completed+' iteration'+(result.completed===1?'':'s')+'.';
    if(saved&&!v.json)console.log('Actions saved in '+basename(compiledLock(file))+'. Commit it, and use --frozen in CI.');
    if(v.json)console.log(JSON.stringify((await import('../schemas/index.js')).published('journey-run-result',result)));
    // Iterations that failed within a `fail` rule are named here and nowhere else.
    else if(explains&&outcome)process.stdout.write((failedIterations?completed.slice(0,-1)+', '+failedIterations+
      ' failed within the limit: '+inspect():completed)+'\n'+closing(stoppedByUser?'stopped':'passed'));
    else console.log((failedIterations?completed.slice(0,-1)+', '+failedIterations+' failed within the limit.':completed)+' Results: '+directory);
    return 0;
  } finally {process.off('SIGINT',interrupt);process.off('SIGTERM',stop);}
}
