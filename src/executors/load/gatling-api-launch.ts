import {lstat,mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {basename,delimiter,dirname,isAbsolute,join} from 'node:path';
import {gatlingPom} from '../classic/gatling-generated.js';
import {parseGatlingBinary} from '../classic/gatling-log.js';
import type {NativeApiHost,NativeApiCounts} from './api-host.js';

async function readOutput(path:string,limit:number,signal:AbortSignal){
  const info=await lstat(path);
  if(!info.isFile()||!info.size||info.size>limit)throw Error('Invalid Gatling output');
  return readFile(path,{signal});
}

async function counts(results:string,host:NativeApiHost,exit:number):Promise<NativeApiCounts>{
  const {signal,summary,sample,requestIds}=host;
  const entries=await readdir(results,{withFileTypes:true});
  if(entries.length!==1||!entries[0].isDirectory())throw Error('Missing or ambiguous Gatling results');
  const log=await readOutput(join(results,entries[0].name,'simulation.log'),64*1024*1024,signal);
  const rows=parseGatlingBinary(log);
  const requests=rows.length,failed=rows.reduce((n,row)=>n+Number(!row.passed),0);
  if(!requests||requests>summary.requests||(!failed&&exit===0&&requests!==summary.requests))throw Error();
  if(sample){
    // Validate the entire log before publishing. The exporter names HTTP
    // actions by their authored IDs. Neither failure messages nor group names
    // are trusted, and the binary format has no independent status-code field.
    const perStep=summary.users*summary.iterations;
    if(!requestIds||requestIds.length*perStep!==summary.requests)throw Error();
    const totals=new Map(requestIds.map(id=>[id,{seen:0,failed:0}]));
    if(totals.size!==requestIds.length)throw Error();
    for(const {label,timestampMs,elapsedMs,passed} of rows){
      const step=totals.get(label);
      if(!step||step.seen>=perStep||!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(label)||
         !Number.isSafeInteger(timestampMs)||timestampMs<=0||
         !Number.isSafeInteger(elapsedMs)||elapsedMs<0)throw Error();
      step.seen++;
      if(!passed)step.failed++;
    }
    // exitBlockOnFail skips only the remaining requests in the iteration.
    // A runtime error may also terminate the whole simulation immediately.
    if(!summary.runtimeCalls||exit===0){
      let expected=perStep;
      for(const {seen,failed} of totals.values()){
        if(seen!==expected)throw Error();
        expected-=failed;
      }
    }
    for(const {label,timestampMs,elapsedMs,passed} of rows)sample({label,timestampMs,elapsedMs,passed});
  }
  // Runtime failures may terminate a simulation after successful HTTP requests.
  // Keep the measurements, but never turn the process failure into success.
  if(!failed&&exit!==0)throw Error();
  return {requests,failed};
}

/** Run only the fresh Java export. Keep the bridge grant off Maven and javac. */
export async function gatlingApiLaunch(host:NativeApiHost):Promise<NativeApiCounts>{
  const {cwd,summary,signal}=host;
  const live=summary.runtimeCalls>0;
  const sources=['MiniPerfSimulation.java',...(live?['MiniPerfRuntime.java']:[])];
  const correlate=summary.files.includes('MiniPerfCorrelation.java');
  if(correlate)sources.push('MiniPerfCorrelation.java');
  const quiet=correlate||summary.files.includes('logback.xml');
  const files=quiet?[...sources,'logback.xml']:sources;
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
  try {
    signal.throwIfAborted();
    for(const source of files)if(!(await lstat(join(cwd,source))).isFile())throw Error();
    await mkdir(classes,{mode:0o700});
    await mkdir(results,{mode:0o700});
    const pom=join(cwd,'pom.xml'),file=join(cwd,'classpath.txt');
    await writeFile(pom,gatlingPom,{signal,flag:'wx',mode:0o600});
    phase='offline Maven dependency resolution';
    const prepared=await host.run(maven,['-o','-B','-q','-f',pom,'-Dmaven.repo.local='+repo,
      'dependency:build-classpath','-Dmdep.outputFile='+file],{
      cwd:basename(maven)==='mvnw'?dirname(maven):cwd,env:{...env,MAVEN_SKIP_RC:'true'},
    });
    if(prepared!==0)throw Error();
    const dependencies=(await readOutput(file,1024*1024,signal)).toString('utf8').trim();
    if(!dependencies.split(delimiter).every(path=>isAbsolute(path)&&path.endsWith('.jar')))throw Error();
    phase='Java compilation';
    signal.throwIfAborted();
    if(await host.run(java('javac'),['--release','11','-encoding','UTF-8','-proc:none','-cp',dependencies,
      '-d',classes,...sources],{env})!==0)throw Error();
    phase='simulation';
    signal.throwIfAborted();
    const exit=await host.run(java('java'),['-Djava.io.tmpdir='+cwd,'-Dgatling.data.enableAnalytics=false',
      ...(quiet?['-Dlogback.configurationFile=logback.xml']:[]),
      '--add-opens=java.base/java.lang=ALL-UNNAMED','-cp',classes+delimiter+dependencies,
      'io.gatling.app.Gatling','-s','MiniPerfSimulation','-nr','-rf',results],{env,grant:live});
    signal.throwIfAborted();
    phase='result validation';
    return await counts(results,host,exit);
  }catch{
    if(signal.aborted)throw new DOMException('Gatling launch cancelled','AbortError');
    throw Error('Gatling '+phase+' failed');
  }
}
