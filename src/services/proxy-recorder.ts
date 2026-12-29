/** `proxy2jmx`: records the workload through a MaxoPerf proxy recorder and writes JMeter plans. */
import {fetch} from '../fetch.js';
import {createHash,X509Certificate} from 'node:crypto';
import {open,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {createServer,request as httpRequest,type IncomingMessage} from 'node:http';
import {connect as tcpConnect,type AddressInfo,type Socket} from 'node:net';
import {basename,dirname,join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import type {Duplex} from 'node:stream';
import type {LifecycleContext,LifecycleInstance} from '@maxoperf/miniperf-sdk';
import {jmeterRequestTree} from '../executors/jmeter-dsl.js';
import {element,prop} from '../executors/load/jmeter-elements.js';
import {durationMs,isObject} from '../plan.js';
import {connect,select,type Session} from './maxoperf-provider.js';
import type {ShellOptions} from './shell.js';

export const recordingProxy = Symbol('run recording proxy');
export const recordingSpki = Symbol('run recording proxy CA');
export interface RecorderScope { address?: string; spki?: string; label?: string; unsupported?: string[] }
type Recording = LifecycleContext & {[recordingProxy]?: string; [recordingSpki]?: string};

/** Applied only at the workload spawn, after prerequisite and control traffic. */
export function recordingEnvironment(context: LifecycleContext, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const address = (context as Recording)[recordingProxy];
  if (!address) return base;
  const env: NodeJS.ProcessEnv = {...base, http_proxy:address, https_proxy:address, HTTP_PROXY:address, HTTPS_PROXY:address,
    CHROMIUM_USER_FLAGS:`--proxy-server=${address}`};
  for (const key of ['XDG_CURRENT_DESKTOP','DESKTOP_SESSION','GNOME_DESKTOP_SESSION_ID','KDE_FULL_SESSION']) delete env[key];
  return env;
}

/** Keep Python-to-driver commands and Selenium Manager off the recording relay. */
export function seleniumEnvironment(context: LifecycleContext, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const {[recordingProxy]:address,[recordingSpki]:spki} = context as Recording;
  const env = {...base};
  for (const key of Object.keys(env)) {
    if (/^MINIPERF_SELENIUM_RECORDER(_SPKI)?$/i.test(key)) delete env[key];
  }
  if (address) {
    env.MINIPERF_SELENIUM_RECORDER=address;
    if (spki) env.MINIPERF_SELENIUM_RECORDER_SPKI=spki;
    const exclusions = new Set(['localhost','127.0.0.1','::1']);
    for (const key of Object.keys(env)) {
      if (key.toUpperCase()!=='NO_PROXY') continue;
      for (const host of env[key]?.split(',') ?? []) if (host.trim()) exclusions.add(host.trim());
      delete env[key];
    }
    env.no_proxy=env.NO_PROXY=[...exclusions].join(',');
  }
  return env;
}

/** Workload clients cannot all send proxy credentials, so a loopback relay adds them. */
export async function authenticatingRelay(host:string, port:number, username:string, password:string) {
  const authorization='Basic '+Buffer.from(username+':'+password).toString('base64');
  const sockets=new Set<Socket|Duplex>();
  const track=(socket:Socket|Duplex) => {sockets.add(socket);socket.once('close',()=>sockets.delete(socket));};
  const server=createServer((incoming,response) => {
    const upstream=httpRequest({host,port,method:incoming.method,path:incoming.url,
      headers:{...incoming.headers,'proxy-authorization':authorization}}, reply => {
      response.writeHead(reply.statusCode!,reply.rawHeaders);
      reply.pipe(response);
    });
    upstream.on('error',() => {if (response.headersSent) response.destroy(); else response.writeHead(502).end();});
    incoming.pipe(upstream);
  });
  const tunnel=(incoming:IncomingMessage, client:Duplex, head:Buffer) => {
    const upstream=tcpConnect(port,host,() => {
      const headers:string[]=[];
      for (let i=0;i<incoming.rawHeaders.length;i+=2)
        if (incoming.rawHeaders[i]!.toLowerCase()!=='proxy-authorization') headers.push(incoming.rawHeaders[i]+': '+incoming.rawHeaders[i+1]);
      upstream.write([`${incoming.method} ${incoming.url} HTTP/1.1`,...headers,'Proxy-Authorization: '+authorization,'',''].join('\r\n'));
      upstream.write(head);
      client.pipe(upstream).pipe(client);
    });
    track(upstream);
    upstream.on('error',() => client.destroy());
    client.on('error',() => upstream.destroy());
  };
  server.on('connect',tunnel).on('upgrade',tunnel).on('connection',track);
  await new Promise<void>((done,fail) => server.once('error',fail).listen(0,'127.0.0.1',done));
  return {
    address:`http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close:() => new Promise<void>(done => {server.close(() => done());for (const socket of sockets) socket.destroy();}),
  };
}

type Dict = Record<string, unknown>;
const records = (value:unknown):Dict[] => Array.isArray(value) ? value.filter(isObject) : [];
// JMeter evaluates ${...}; recorded traffic must replay as literal text.
const literal = (value:string) => value.replace(/\$\{/g,'\\${');
const asset = /\.(?:css|js|mjs|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|mp4|webm)$/i;
const assetType = /^(?:image|font|video|audio)\/|^text\/css|javascript/i;
const connectionHeaders = /^(?::|host$|content-length$|connection$|proxy-|transfer-encoding$|keep-alive$|upgrade$|te$|accept-encoding$)/i;

/** A HAR as one-thread JMeter plan. The smart plan drops page assets and replays cookies from a cookie manager. */
export function harToJmx(har:unknown, label:string, smart:boolean, warn:(message:string)=>void=()=>{}) {
  const log=isObject(har) && isObject(har.log) ? har.log : undefined;
  if (!log || !Array.isArray(log.entries)) throw new Error('Recorder returned an invalid HAR document');
  let masked=0, binary=0;
  const requests=records(log.entries).flatMap(entry => {
    const request=isObject(entry.request) ? entry.request : {}, response=isObject(entry.response) ? entry.response : {};
    const method=String(request.method), url=String(request.url);
    if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method) || !/^https?:\/\//i.test(url) || !URL.canParse(url) || response.status===101) return [];
    const target=new URL(url), mime=String(isObject(response.content) ? response.content.mimeType ?? '' : '');
    if (smart && method==='GET' && (asset.test(target.pathname) || assetType.test(mime))) return [];
    const headers:Record<string,string>={};
    for (const {name,value} of records(request.headers)) {
      if (typeof name!=='string' || typeof value!=='string' || connectionHeaders.test(name) || smart && name.toLowerCase()==='cookie') continue;
      if (value.startsWith('[REDACTED')) masked++;
      else headers[name]=literal(value);
    }
    const post=isObject(request.postData) ? request.postData : {};
    let body:string|undefined;
    if (typeof post.text==='string' && post.text) {
      if (post.encoding==='base64' || post._encoding==='base64') binary++;
      else {
        if (post.text.includes('[REDACTED')) masked++;
        body=literal(post.text);
      }
    }
    return [{label:literal(`${method} ${target.pathname}`),method,url:url.replace(/\$\{/g,'$%7B'),headers,...(body===undefined ? {} : {body})}];
  });
  if (masked) warn(`WARNING: ${masked} recorded values are masked by MaxoPerf and were left out or kept as [REDACTED]. Set reveal: true (workspace admin) to record them.`);
  if (binary) warn(`WARNING: ${binary} binary request bodies were left out of the plan`);
  const tree=requests.length ? jmeterRequestTree({requests,'follow-redirects':false,'store-cookie':smart}) : '';
  const loop='<elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController" testname="Loop Controller">' +
    '<boolProp name="LoopController.continue_forever">false</boolProp>' + prop('LoopController.loops',1) + '</elementProp>';
  const threads=element('ThreadGroup','ThreadGroupGui',label,loop+prop('ThreadGroup.num_threads',1)+prop('ThreadGroup.ramp_time',1),tree);
  const variables='<elementProp name="TestPlan.user_defined_variables" elementType="Arguments"><collectionProp name="Arguments.arguments"/></elementProp>';
  return {samplers:requests.length, text:'<?xml version="1.0" encoding="UTF-8"?>\n<jmeterTestPlan version="1.2" properties="5.0"><hashTree>' +
    element('TestPlan','TestPlanGui',label,variables,threads) + '</hashTree></jmeterTestPlan>\n'};
}

// Explicit outputs are published by rename. Compare parent directories,
// including aliases, without following a link in the final filename.
async function sameOutput(a:string, b:string) {
  const key=(value:string)=>process.platform==='win32' ? value.toLowerCase() : value;
  if (key(basename(a))!==key(basename(b))) return false;
  const [left,right]=await Promise.all([realpath(dirname(a)),realpath(dirname(b))]);
  return key(left)===key(right);
}

async function saveJmx(path:string|undefined, directory:string, label:string, suffix:string, text:string, reserved?:string) {
  if (path) {
    const temporary=join(dirname(path),`.${basename(path)}.${createHash('sha256').update(text).digest('hex').slice(0,12)}.tmp`);
    const file=await open(temporary,'wx',0o600);
    try {try {await file.writeFile(text);} finally {await file.close();} await rename(temporary,path);}
    finally {await rm(temporary,{force:true});}
    return path;
  }
  for (let index=0;;index++) {
    const name=join(directory,`${label}${index ? '-'+index : ''}.${suffix}.jmx`);
    if (reserved && await sameOutput(name,reserved)) continue;
    let file;
    try {file=await open(name,'wx',0o600);}
    catch (error) {if ((error as NodeJS.ErrnoException).code==='EEXIST') continue; throw error;}
    try {await file.writeFile(text);} catch (error) {await rm(name,{force:true});throw error;} finally {await file.close();}
    return name;
  }
}

/** Secrets in a recording stay masked unless `reveal` is on. */
export const harPath=(recording:string, settings:Dict) =>
  `/v1/traffic-recordings/${recording}/har${settings.reveal===true ? '?reveal=true' : ''}`;

const running=['deploying','ready','stopping'];
/** An existing recorder named by `recorder`, or one created on the only suitable private datacenter. */
async function findRecorder(session:Session, settings:Dict, label:string):Promise<Dict> {
  const selector=settings.recorder, name=String(selector ?? 'miniperf-'+label).slice(0,120);
  if (/^prc-[a-f0-9]{10}$/.test(name)) return session.call('/v1/proxy-recorders/'+name);
  const listed=records((await session.call('/v1/proxy-recorders?pageSize=200&q='+encodeURIComponent(name))).items).filter(row=>row.name===name);
  if (listed.length>1) throw new Error(`Ambiguous recorder "${name}". Set recorder to its ID.`);
  if (listed[0]) return listed[0];
  const capabilities=await session.call('/v1/proxy-recorders/capabilities');
  const usable=records(capabilities.pdcs).filter(row=>row.gateway===true || row.direct===true);
  if (!usable.length) throw new Error('No private datacenter supports proxy recorders. Enable the recorder on one in MaxoPerf.');
  const site=select(usable,settings['private-datacenter'],'private-datacenter');
  const exposure=settings.exposure ?? (site.gateway===true ? 'gateway' : 'direct');
  const workspace=settings.workspace===undefined ? undefined
    : select((await session.call('/v1/workspaces')).workspaces,settings.workspace,'workspace');
  return session.call('/v1/proxy-recorders','POST',{name,privateDatacenterId:site.id,exposure,
    ...(workspace && {workspaceId:workspace.id ?? workspace.workspaceId})});
}

export function createProxyRecorder(spec:Dict, options:ShellOptions & {provisioning?:string; recorder?:RecorderScope; keyboardInterrupt?:()=>boolean}):LifecycleInstance {
  const idle={check:()=>false};
  if (spec['run-at']!==undefined && spec['run-at']!==(options.provisioning??'local')) return idle;
  const settings:Dict={...options.moduleSettings,...spec};
  if (options.provisioning && options.provisioning!=='local') throw new Error('Recorder requires local provisioning');
  const scope=options.recorder;
  if (!scope) throw new Error('Recorder requires a run-owned workload scope');
  if (scope.unsupported?.length) throw new Error(`Recorder workload environment unavailable for ${scope.unsupported.join(', ')}`);
  const outputPath=(key:string) => {
    const value=settings[key];
    if (value==null || value==='') return undefined;
    if (typeof value!=='string') throw new Error(`Recorder ${key} must be a path`);
    return resolve(options.projectDir,value);
  };
  const simple=outputPath('simple-output'), smart=outputPath('smart-output');
  if (simple && simple===smart) throw new Error('Recorder simple and smart output paths must differ');
  const startTimeout=durationMs(settings['start-timeout'] ?? 300);
  const label=scope.label ? 'generated_'+scope.label.replace(/[^\w.-]/g,'_').slice(0,100) : 'generated';
  let session:Session, id='', recording='', relay:Awaited<ReturnType<typeof authenticatingRelay>>|undefined;
  let state:'idle'|'starting'|'active'|'recorded'='idle';
  const at=(path='')=>'/v1/proxy-recorders/'+id+path;
  async function settle(done:(row:Dict)=>boolean, signal:AbortSignal):Promise<Dict> {
    for (;;) {
      const row=await session.call(at(),'GET',undefined,undefined,signal);
      if (done(row)) return row;
      await sleep(1000,undefined,{signal});
    }
  }
  async function stop(signal:AbortSignal) {
    await session.call(at('/stop'),'POST',{},undefined,signal);
    await settle(row=>!running.includes(String(row.status)),signal);
  }
  async function download(smartMode:boolean) {
    const har=await session.call(harPath(recording,settings),'GET',undefined,undefined,AbortSignal.timeout(120000));
    const plan=harToJmx(har,label,smartMode,options.output);
    const path=await saveJmx(smartMode ? smart : simple, options.artifactsDir,label,smartMode ? 'smart' : 'simple',plan.text,smartMode ? undefined : smart);
    options.output(`Saved recorder ${smartMode ? 'smart' : 'simple'} JMX to ${path}`);
    if (!plan.samplers) options.output(`WARNING: Recorder ${smartMode ? 'smart' : 'simple'} JMX contains no HTTP samplers`);
  }
  return {
    ...idle,
    async prepare(context) {
      if (simple && smart && await sameOutput(simple,smart)) throw new Error('Recorder simple and smart output paths must differ');
      session=await connect(settings,options.output,context.signal);
      const row=await findRecorder(session,settings,label);
      id=String(row.id);
      if (!/^prc-[a-f0-9]{10}$/.test(id)) throw new Error('MaxoPerf recorder identity unavailable');
      // A previous run that did not finish may have left the recorder up.
      if (running.includes(String(row.status))) await stop(AbortSignal.any([context.signal,AbortSignal.timeout(startTimeout)]));
    },
    async startup(context) {
      const signal=AbortSignal.any([context.signal,AbortSignal.timeout(startTimeout)]);
      state='starting';
      const started=await session.call(at('/start'),'POST',{},undefined,signal);
      recording=String(isObject(started.recording) ? started.recording.id : '');
      const row=await settle(row=>row.status!=='deploying',signal);
      const proxy=isObject(row.connect) ? row.connect : {};
      if (row.status!=='ready' || typeof proxy.host!=='string' || !Number.isInteger(proxy.port))
        throw new Error(`MaxoPerf recorder did not start: ${String(row.errorMessage ?? row.status)}`);
      const credentials=await session.call(at('/credentials'),'GET',undefined,undefined,signal);
      // The recorder decrypts HTTPS with its own CA, which clients have to trust.
      const response=await fetch(session.api+at('/ca.pem'),{redirect:'error',signal,
        headers:{Authorization:'Bearer '+session.token,'X-Account-Id':session.client.accountId}});
      if (!response.ok) throw new Error(`MaxoPerf recorder CA download failed (${response.status})`);
      const pem=await response.text();
      const spki=createHash('sha256').update(new X509Certificate(pem).publicKey.export({type:'spki',format:'der'})).digest('base64');
      const ca=join(options.artifactsDir,'recorder-ca.pem');
      await writeFile(ca,pem);
      relay=await authenticatingRelay(proxy.host,proxy.port as number,String(credentials.username),String(credentials.secret));
      state='active';
      scope.address=relay.address;
      scope.spki=spki;
      options.output(`Recording through MaxoPerf recorder ${id}. Clients that verify HTTPS must trust ${ca}`);
    },
    async shutdown() {
      if (state!=='starting' && state!=='active') return;
      const confirmed=state==='active';
      state='idle';
      delete scope.address;
      delete scope.spki;
      await relay?.close();
      // Even an interrupted start may have reached the recorder.
      await stop(AbortSignal.timeout(120000));
      if (confirmed) state='recorded';
    },
    async postProcess() {
      if (state!=='recorded') return;
      state='idle';
      const reason=options.stopReason();
      if ((reason.exitCode===0 && reason.message===undefined) || options.keyboardInterrupt?.()) {
        await download(false); await download(true);
      }
    },
  };
}
