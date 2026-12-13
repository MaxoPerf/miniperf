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

async function counts(results:string,signal:AbortSignal):Promise<NativeApiCounts>{
  const entries=await readdir(results,{withFileTypes:true});
  if(entries.length!==1||!entries[0].isDirectory())throw Error('Missing or ambiguous Gatling results');
  const log=await readOutput(join(results,entries[0].name,'simulation.log'),64*1024*1024,signal);
  const rows=parseGatlingBinary(log);
  return {requests:rows.length,failed:rows.reduce((n,row)=>n+Number(!row.passed),0)};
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
    const exit=await host.run(java('java'),['-Dgatling.data.enableAnalytics=false',
      ...(quiet?['-Dlogback.configurationFile=logback.xml']:[]),
      '--add-opens=java.base/java.lang=ALL-UNNAMED','-cp',classes+delimiter+dependencies,
      'io.gatling.app.Gatling','-s','MiniPerfSimulation','-nr','-rf',results],{env,grant:live});
    signal.throwIfAborted();
    phase='result validation';
    const observed=await counts(results,signal);
    // Gatling exits nonzero for both HTTP KOs and runtime failures. Report
    // observed KOs to the host but never infer success from a clean partial log.
    if(!observed.requests||observed.requests>summary.requests||
       (!observed.failed&&(exit!==0||observed.requests!==summary.requests)))throw Error();
    return observed;
  }catch{
    if(signal.aborted)throw new DOMException('Gatling launch cancelled','AbortError');
    throw Error('Gatling '+phase+' failed');
  }
}
