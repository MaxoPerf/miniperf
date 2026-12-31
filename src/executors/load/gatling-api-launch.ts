import {lstat,mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {basename,delimiter,dirname,isAbsolute,join} from 'node:path';
import {validNativeLabel} from '../../journey/api-native-plan.js';
import {gatlingApiPom} from './gatling-api-pom.js';
import {gatlingBinaryReader,parseGatlingBinary} from '../classic/gatling-log.js';
import {NativeResultsLost,type NativeApiHost,type NativeApiCounts} from './api-host.js';
import {completeRequests,labelLimit,mostRequests} from './api-host.js';
import {whileRunning} from './native-tail.js';
import {redactResultText} from '../../ldjson.js';

async function readOutput(path:string,limit:number,signal:AbortSignal){
  const info=await lstat(path);
  if(!info.isFile()||!info.size||info.size>limit)throw Error('Invalid Gatling output');
  return readFile(path,{signal});
}

// Publish complete records while Gatling runs, so an interrupted run keeps them.
function liveSamples(results:string,host:NativeApiHost){
  const {signal,summary,sample,requestIds}=host;
  const parse=gatlingBinaryReader();
  const totals={requests:0,failed:0};
  const remaining=new Map(requestIds?.map(id=>[id,labelLimit(host,id)]));
  // The final read follows a clean stop, so a half-written record is an error.
  async function next(final=false){
    const entries=await readdir(results,{withFileTypes:true});
    if(entries.length!==1||!entries[0].isDirectory())return;
    const path=join(results,entries[0].name,'simulation.log');
    const info=await lstat(path).catch(()=>undefined);
    if(!info?.isFile()||info.size>64*1024*1024)return;
    for(const {label,timestampMs,elapsedMs,passed} of parse(await readFile(path,{signal}),!final)){
      const left=remaining.get(label);
      if(!left||!Number.isSafeInteger(timestampMs)||timestampMs<=0||
         !Number.isSafeInteger(elapsedMs)||elapsedMs<0)throw Error();
      remaining.set(label,left-1);
      sample!({label,timestampMs,elapsedMs,passed});
      totals.requests++;
      if(!passed)totals.failed++;
    }
  }
  return {totals,next};
}

async function counts(results:string,host:NativeApiHost,exit:number,published:number):Promise<NativeApiCounts>{
  const {signal,summary,sample,requestIds}=host;
  const entries=await readdir(results,{withFileTypes:true});
  if(entries.length!==1||!entries[0].isDirectory())throw Error('Missing or ambiguous Gatling results');
  const log=await readOutput(join(results,entries[0].name,'simulation.log'),64*1024*1024,signal);
  const rows=parseGatlingBinary(log);
  const requests=rows.length,failed=rows.reduce((n,row)=>n+Number(!row.passed),0);
  if(!requests||requests>mostRequests(host)||(!failed&&exit===0&&!completeRequests(host,requests)))throw Error();
  if(sample){
    // Validate the entire log before publishing. The exporter names HTTP
    // actions by their authored IDs. Neither failure messages nor group names
    // are trusted, and the binary format has no independent status-code field.
    const perStep=summary.users*summary.iterations;
    // Control plans reserve the largest path. Each refresh uses its reviewed
    // control ID (an authored ID or the structural path of the question).
    const control=!!host.variable&&(summary.runtimeCalls>0||host.controlBridge===true);
    if(!requestIds||!control&&requestIds.length*perStep!==summary.requests)throw Error();
    const totals=new Map(requestIds.map(id=>[id,{seen:0,failed:0}]));
    if(totals.size!==requestIds.length)throw Error();
    for(const {label,timestampMs,elapsedMs,passed} of rows){
      const step=totals.get(label);
      const valid=control?validNativeLabel(label):/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(label);
      if(!step||step.seen>=labelLimit(host,label)||!valid||
         !Number.isSafeInteger(timestampMs)||timestampMs<=0||
         !Number.isSafeInteger(elapsedMs)||elapsedMs<0)throw Error();
      step.seen++;
      if(!passed)step.failed++;
    }
    // exitBlockOnFail skips only the remaining requests in the iteration.
    // A runtime error may also terminate the whole simulation immediately.
    // A branch or retry has no exact per-label count. The totals above still bound it.
    if(!host.variable&&(!summary.runtimeCalls||exit===0)){
      let expected=perStep;
      for(const {seen,failed} of totals.values()){
        if(seen!==expected)throw Error();
        expected-=failed;
      }
    }
    for(const {label,timestampMs,elapsedMs,passed} of rows.slice(published))sample({label,timestampMs,elapsedMs,passed});
  }
  // Runtime failures may terminate a simulation after successful HTTP requests.
  // Keep the measurements, but never turn the process failure into success.
  if(!failed&&exit!==0)throw Error();
  return {requests,failed};
}

/** Run only the fresh Java export. Keep the bridge grant off Maven and javac. */
export async function gatlingApiLaunch(host:NativeApiHost):Promise<NativeApiCounts>{
  const {cwd,summary,signal}=host;
  const bridged=summary.runtimeCalls>0||host.controlBridge===true;
  const sources=['MiniPerfSimulation.java',...(bridged?['MiniPerfRuntime.java']:[])];
  const correlate=summary.files.includes('MiniPerfCorrelation.java');
  if(correlate)sources.push('MiniPerfCorrelation.java');
  const quiet=correlate||summary.files.includes('logback.xml');
  const files=[...sources,...(quiet?['logback.xml']:[]),
    ...(summary.files.includes('datasets.json')?['datasets.json']:[])];
  if(summary.executor!=='gatling'||summary.files.length!==files.length||files.some(name=>!summary.files.includes(name)))
    throw Error('Invalid Gatling export');
  const project=process.env.MINIPERF_GATLING_PROJECT;
  const home=process.env.MINIPERF_GATLING_JAVA_HOME??process.env.JAVA_HOME;
  const maven=process.env.MINIPERF_GATLING_PATH??(project&&join(project,'mvnw'));
  const repo=process.env.MINIPERF_GATLING_MAVEN_REPOSITORY??(project&&join(project,'.m2','repository'));
  if(!maven||!repo||![maven,repo].every(isAbsolute)||home!==undefined&&!isAbsolute(home))
    throw Error('Set MINIPERF_GATLING_PROJECT to a trusted offline Gatling bundle or supply absolute Maven and repository paths');
  const java=(command:string)=>home?join(home,'bin',command):command;
  const env=home?{JAVA_HOME:home}:undefined;
  const classes=join(cwd,'classes'),results=join(cwd,'results');
  let phase='export preparation';
  const stopped=()=>!!host.stopping?.aborted;
  try {
    signal.throwIfAborted();
    for(const source of files)if(!(await lstat(join(cwd,source))).isFile())throw Error();
    await mkdir(classes,{mode:0o700});
    await mkdir(results,{mode:0o700});
    const pom=join(cwd,'pom.xml'),file=join(cwd,'classpath.txt');
    await writeFile(pom,gatlingApiPom(host.gatlingVersion),{signal,flag:'wx',mode:0o600});
    phase='offline Maven dependency resolution';
    let printed='';
    const prepared=await host.run(maven,['-o','-B','-q','-f',pom,'-Dmaven.repo.local='+repo,
      'dependency:build-classpath','-Dmdep.outputFile='+file],{
      cwd:basename(maven)==='mvnw'?dirname(maven):cwd,env:{...env,MAVEN_SKIP_RC:'true'},tail:output=>{printed=output;},
    });
    if(stopped())return {requests:0,failed:0};
    // Secrets are masked before the text is cut, so that no half of one stays.
    if(prepared!==0)throw Error('Maven exit code '+prepared+'\n'+redactResultText(printed).slice(-4096));
    const dependencies=(await readOutput(file,1024*1024,signal)).toString('utf8').trim();
    if(!dependencies.split(delimiter).every(path=>isAbsolute(path)&&path.endsWith('.jar')))throw Error();
    phase='Java compilation';
    signal.throwIfAborted();
    const compiled=await host.run(java('javac'),['--release','11','-encoding','UTF-8','-proc:none','-cp',dependencies,
      '-d',classes,...sources],{env});
    if(stopped())return {requests:0,failed:0};
    if(compiled!==0)throw Error();
    phase='simulation';
    signal.throwIfAborted();
    const live=liveSamples(results,host);
    const run=await whileRunning(host.run(java('java'),['-Djava.io.tmpdir='+cwd,'-Dgatling.data.enableAnalytics=false',
      ...(quiet?['-Dlogback.configurationFile=logback.xml']:[]),
      '--add-opens=java.base/java.lang=ALL-UNNAMED','-cp',classes+delimiter+dependencies,
      'io.gatling.app.Gatling','-s','MiniPerfSimulation','-nr','-rf',results],
      {env,grant:bridged,stop:()=>writeFile(join(cwd,'miniperf.stop'),'')}),
      async()=>{if(host.sample)await live.next();});
    const interrupted=stopped();
    signal.throwIfAborted();
    phase='result validation';
    if(run.error)throw run.error;
    if(interrupted){
      if(host.sample)await live.next(true);
      return live.totals;
    }
    return await counts(results,host,run.code,live.totals.requests);
  }catch(error){
    if(signal.aborted)throw new DOMException('Gatling launch cancelled','AbortError');
    if(error instanceof NativeResultsLost)throw error;
    throw Error('Gatling '+phase+' failed',{cause:error});
  }
}
