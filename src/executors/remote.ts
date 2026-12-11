import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { LifecycleContext, LifecycleInstance, LifecycleModule, SampleEvent } from '@maxoperf/miniperf-sdk';
import { createReplayReader } from './replay.js';
import { parseFunctionalReport } from './functional/readers.js';

type Obj = Record<string, unknown>;
const object=(value:unknown):Obj => value && typeof value==='object' && !Array.isArray(value)?value as Obj:{};
const quote=(s:string)=>`'${s.replace(/'/g, `'\\''`)}'`;
const MAX_FILE=16*1024*1024;
class Bridge {
  private readonly base: URL;
  constructor(url:string, private readonly token?:string) {
    this.base=new URL(url); if(!['http:','https:'].includes(this.base.protocol)||this.base.username||this.base.password||this.base.search||this.base.hash)throw new Error('Invalid bridge URL');
    if(this.base.protocol==='http:' && !['127.0.0.1','localhost','[::1]'].includes(this.base.hostname))throw new Error('Remote bridge requires HTTPS');
  }
  async call(path:string, options:{method?:string;body?:BodyInit;json?:boolean;query?:Record<string,string>;signal?:AbortSignal;allowMissing?:boolean}={}):Promise<Obj|null> {
    const u=new URL(this.base);u.pathname=u.pathname.replace(/\/$/,'')+path;for(const [k,v] of Object.entries(options.query??{}))u.searchParams.set(k,v);
    const headers:Record<string,string>={};if(this.token)headers.authorization=`Bearer ${this.token}`;if(options.json)headers['content-type']='application/json';
    const signal=options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000);
    const response=await fetch(u,{method:options.method??'GET',body:options.body,headers,signal,redirect:'error'});
    if(response.status===404 && options.allowMissing)return null;
    if(!response.ok)throw new Error(`Bridge ${path} failed with HTTP ${response.status}`);
    const reader=response.body?.getReader();const chunks:Uint8Array[]=[];let size=0;
    if(reader) try { while(true){const next=await reader.read();if(next.done)break;size+=next.value.length;if(size>2*1024*1024){await reader.cancel();throw new Error('Bridge response exceeds limit');}chunks.push(next.value);} } finally {reader.releaseLock();}
    const body=Buffer.concat(chunks).toString('utf8');
    let parsed:unknown;try{parsed=JSON.parse(body);}catch{throw new Error(`Invalid bridge ${path} response`);}
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error(`Invalid bridge ${path} response`);return parsed as Obj;
  }
  async command(command:string,waitForCompletion:boolean,cwd?:string,signal?:AbortSignal):Promise<Obj>{return (await this.call('/command',{method:'POST',json:true,body:JSON.stringify({command,waitForCompletion,useShell:true,workingDir:cwd??null}),signal}))!;}
  async upload(path:string,data:Uint8Array,signal:AbortSignal):Promise<void>{const form=new FormData();form.set('file',new Blob([new Uint8Array(data)]),'file');await this.call('/upload',{method:'POST',query:{path},body:form,signal});}
  async pull(path:string,signal:AbortSignal,allowMissing:boolean):Promise<Buffer|null>{
    const chunks:Buffer[]=[];let offset=0;
    while(true){let response:Obj|null= null;let error:unknown;
      for(let attempt=0;attempt<3;attempt++){try{response=await this.call('/file',{query:{path,offset:String(offset),limit:String(1024*1024)},signal,allowMissing});error=undefined;break;}catch(e){if(signal.aborted)throw signal.reason;error=e;if(attempt<2)await new Promise(r=>setTimeout(r,25*(attempt+1)));}}
      if(error)throw error;if(response===null)return null;if(typeof response.chunk!=='string'||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(response.chunk))throw new Error('Invalid bridge file chunk');
      const chunk=Buffer.from(response.chunk,'base64');if(!chunk.length)break;offset+=chunk.length;if(offset>MAX_FILE)throw new Error('Remote artifact exceeds limit');chunks.push(chunk);
    }return Buffer.concat(chunks);
  }
}
function executor(id:'remote-jmeter'|'remote-pytest'|'remote-playwright'|'remote-junit'|'remote-selenium'):LifecycleModule {return {create(value):LifecycleInstance {
  const config=object(value),scenario=object(config.scenario),settings=object(config.moduleSettings);
  const url=settings['bridge-url']??config['bridge-url'];if(typeof url!=='string'||!url)throw new Error(`${id} requires explicit bridge-url`);
  if(typeof scenario.script!=='string'||!scenario.script)throw new Error(`${id} requires scenario.script`);
  if(typeof config.scenarioId!=='string'||!config.scenarioId)throw new Error(`${id} requires scenarioId`);
  const extra=Object.keys(scenario).filter(k=>!['script','files',...(id==='remote-junit'?['console-jar']:[]),...(id==='remote-selenium'?['runner']:[])].includes(k));if(extra.length)throw new Error(`${id} unsupported scenario settings: ${extra.join(', ')}`);
  if(id==='remote-junit' && (typeof scenario['console-jar']!=='string' || !scenario['console-jar'] || !scenario.script.endsWith('.jar')))throw new Error('remote-junit requires a test JAR and console-jar');
  if(id==='remote-selenium' && scenario.runner!=='pytest')throw new Error('remote-selenium only supports explicit pytest runner; other runners require their native delegate');
  if(scenario.files!==undefined && (!Array.isArray(scenario.files)||scenario.files.some(file=>typeof file!=='string')))throw new Error('scenario.files must be a list of relative files');
  const files=[...((scenario.files ?? []) as string[]),...(id==='remote-junit'?[scenario['console-jar'] as string]:[])];
  for(const file of files)if(!file||isAbsolute(file)||file.split('/').includes('..')||normalize(file)!==file||/[\x00-\x1f\x7f]/.test(file)||file.includes('\\'))throw new Error('Remote resources must be relative paths inside the project');
  if(new Set(files).size!==files.length || files.some(file=>[basename(scenario.script as string),'run.sh','kpi.jtl','report.xml','report.json','TEST-junit-jupiter.xml','exit.status'].includes(file)))throw new Error('Duplicate or reserved remote resource path');
  for(const key of ['concurrency','iterations','ramp-up','hold-for','throughput','steps','distributed'])if(config[key]!==undefined)throw new Error(`${id} does not yet support execution ${key}`);
  for(const key of ['cmdline','properties','gui','system-properties'])if(settings[key]!==undefined)throw new Error(`${id} does not yet support ${key}`);
  if(settings['bridge-token']!==undefined && typeof settings['bridge-token']!=='string')throw new Error('bridge-token must be a string');
  const bridge=new Bridge(url,settings['bridge-token'] as string|undefined); const script=resolve(typeof config.projectDir==='string'?config.projectDir:process.cwd(),scenario.script);
  const scriptName=basename(script);if(/[\x00-\x1f\x7f]/.test(scriptName))throw new Error('Invalid script name');
  const reportName=id==='remote-jmeter'?'kpi.jtl':id==='remote-playwright'?'report.json':id==='remote-junit'?'TEST-junit-jupiter.xml':'report.xml';
  let dir='',remote='',pid:number|undefined,done=false,remoteExited=false,terminalError: Error|undefined;
  return {
    async prepare(context){
      const bytes=await readFile(script);if(bytes.length>MAX_FILE)throw new Error('Script exceeds upload limit');
      const info=await bridge.call('/info',{signal:context.signal});if(info?.os!=='linux'||typeof info.rootPath!=='string'||!/^\/[A-Za-z0-9_./-]*$/.test(info.rootPath)||info.rootPath.split('/').includes('..'))throw new Error('Bridge must provide a safe Linux rootPath');
      remote=`${info.rootPath.replace(/\/$/,'')}/miniperf-${randomUUID()}`;dir=await mkdtemp(join(tmpdir(),'miniperf-remote-'));
      await bridge.command(`mkdir -p ${quote(remote)}`,true,undefined,context.signal);
      await bridge.upload(`${remote}/${scriptName}`,bytes,context.signal);
      for(const file of files){
        const local=resolve(typeof config.projectDir==='string'?config.projectDir:process.cwd(),file), data=await readFile(local);if(data.length>MAX_FILE)throw new Error('Remote resource exceeds upload limit');
        const parent=dirname(file).replaceAll('\\','/');if(parent!=='.')await bridge.command(`mkdir -p ${quote(`${remote}/${parent}`)}`,true,remote,context.signal);
        await bridge.upload(`${remote}/${file}`,data,context.signal);
      }
      const nativeCommand=id==='remote-jmeter' ? `jmeter -n -t ${quote(`${remote}/${scriptName}`)} -l ${quote(`${remote}/${reportName}`)}` : id==='remote-pytest'||id==='remote-selenium' ? `python -m pytest ${quote(`${remote}/${scriptName}`)} --junitxml=${quote(`${remote}/${reportName}`)}` : id==='remote-junit' ? `java -jar ${quote(`${remote}/${scenario['console-jar']}`)} execute --class-path ${quote(`${remote}/${scriptName}`)} --scan-class-path --reports-dir ${quote(remote)} --disable-ansi-colors` : `env PLAYWRIGHT_JSON_OUTPUT_NAME=${quote(`${remote}/${reportName}`)} npx --no-install playwright test ${quote(`${remote}/${scriptName}`)} --reporter=json`;
      // Record the actual engine exit status for a separate, explicit final verdict.
      const wrapper=`#!/bin/sh\n${nativeCommand} &\nchild=$!\ntrap 'kill -TERM "$child" 2>/dev/null; wait "$child"; exit 143' TERM INT\nwait "$child"\ncode=$?\nprintf '%s' "$code" > ${quote(`${remote}/exit.status`)}\n`;
      await bridge.upload(`${remote}/run.sh`,Buffer.from(wrapper),context.signal);
    },
    async startup(context){const response=await bridge.command(`sh ${quote(`${remote}/run.sh`)}`,false,remote,context.signal);if(!Number.isSafeInteger(response.pid)||Number(response.pid)<1)throw new Error('Bridge did not return a valid process ID');pid=Number(response.pid);},
    async check(context){
      if(done){if(terminalError)throw terminalError;return true;}if(pid===undefined)throw new Error('Remote process was not started');
      const response=await bridge.command(`ps -p ${pid} -o pid=`,true,remote,context.signal);if(typeof response.output!=='string')throw new Error('Invalid bridge process status');
      if(response.output.trim().split(/\s+/).includes(String(pid)))return false;
      remoteExited=true;
      const status=await bridge.pull(`${remote}/exit.status`,context.signal,false);if(!status||!/^\d+$/.test(status.toString()))throw new Error('Remote process exit status unavailable');
      const data=await bridge.pull(`${remote}/${reportName}`,context.signal,false);if(!data?.length)throw new Error(`${id} result is missing`);
      if(id==='remote-jmeter') {
        const path=join(dir,reportName);await writeFile(path,data);
        const reader=createReplayReader({'data-file':path,scenarioId:config.scenarioId,scenarioName:config.scenarioName});
        const routed:LifecycleContext={...context,emit:async (event:SampleEvent)=>context.emit({...event,executor:id})};
        await reader.poll(routed,true);
      } else {
        const identity={scenarioId:config.scenarioId as string,...(typeof config.scenarioName==='string'?{scenarioRef:config.scenarioName}:{}),executor:id};
        const events=parseFunctionalReport(id==='remote-playwright'?'playwright-json':'junit-xml',data.toString('utf8'),identity);
        if(!events.length && Number(status.toString())===0)throw new Error(`${id} produced no test cases`);
        for(const event of events)await context.emit(event);
      }
      done=true;
      if(Number(status.toString())!==0){terminalError=new Error(`${id} exited ${status.toString()}`);throw terminalError;}return true;
    },
    async shutdown(){if(pid!==undefined&&!done&&!remoteExited){
      const identity=await bridge.command(`ps -p ${pid} -o args=`,true,remote);
      if(typeof identity.output!=='string')throw new Error('Remote process identity is unavailable');
      if(!identity.output.trim())return;
      if(![`sh ${remote}/run.sh`,`/bin/sh ${remote}/run.sh`].includes(identity.output.trim()))throw new Error('Remote process identity changed; refusing to signal it');
      await bridge.command(`kill -TERM ${pid}`,true,remote);
      const deadline=Date.now()+3000;
      while(Date.now()<deadline){const status=await bridge.command(`ps -p ${pid} -o pid=`,true,remote);if(typeof status.output!=='string')throw new Error('Invalid bridge process status');if(!status.output.trim().split(/\s+/).includes(String(pid)))return;await new Promise(r=>setTimeout(r,100));}
      throw new Error('Remote process did not stop before deadline');
    }},
    async postProcess(){if(dir)await rm(dir,{recursive:true,force:true});},
  };
}};}
export const remoteExecutors:Record<string,LifecycleModule>={'remote-jmeter':executor('remote-jmeter'),'remote-junit':executor('remote-junit'),'remote-pytest':executor('remote-pytest'),'remote-selenium':executor('remote-selenium'),'remote-playwright':executor('remote-playwright')};
