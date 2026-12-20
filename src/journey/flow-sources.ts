import {childSlots} from './control.js';
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import {devNull,homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {gunzipSync} from 'node:zlib';
import {parse,stringify} from 'yaml';
import {z} from 'zod';
import {importAIEditorLines} from './import-ai.js';
import {runtimeVerb} from './twin.js';
import {parseProject} from './project.js';

// Explicit acquisition of external flow sources. This is the only module that
// uses the network; planning and replay read snapshots, review reads the cache.
const FILE='flow-sources.yaml';
const limit=1_048_576;
const source=z.union([
  z.strictObject({git:z.string().max(2048)}),
  z.strictObject({npm:z.string().regex(/^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/),registry:z.string().max(2048).optional(),
    tokenEnv:z.string().regex(/^[A-Za-z_]\w*$/).optional(),integrity:z.record(z.string(),z.string())}),
  z.strictObject({maxoperf:z.string().max(2048),account:z.string().regex(/^[\w-]{1,80}$/),
    workspace:z.string().regex(/^[\w-]{1,80}$/),tokenEnv:z.string().regex(/^[A-Za-z_]\w*$/)}),
]);
const declarations=z.strictObject({version:z.literal(1),sources:z.record(z.string().regex(/^[\w.-]+$/),source)});
type Source=z.infer<typeof source>;

const digest=(text:string|Buffer,algorithm='sha256')=>createHash(algorithm).update(text).digest('hex');
const cacheRoot=()=>resolve(process.env.MINIPERF_FLOW_CACHE||join(homedir(),'.cache','miniperf','flow-sources'));

/** Parse an external key and bind it to its declaration and immutable identity. */
function locate(root:string,key:string){
  const match=/^(git|package|maxoperf):\/\/([\w.-]+)@([^/@]+)\/(.+)$/.exec(key);
  if(!match)throw Error('Use git://, package:// or maxoperf://NAME@REVISION/PATH for '+key);
  const [,scheme,name,revision,path]=match;
  if(path.includes('\\')||/[\x00-\x1f]/.test(path)||path.split('/').some(part=>!part||part==='.'||part==='..'))
    throw Error('Invalid source path in '+key);
  const file=join(root,FILE);
  if(!existsSync(file))throw Error('Declare '+name+' in '+FILE+' beside the project');
  const all=declarations.safeParse(parse(readFileSync(file,'utf8'),{maxAliasCount:0}));
  if(!all.success)throw Error('Invalid '+FILE);
  const declared:Source|undefined=Object.hasOwn(all.data.sources,name)?all.data.sources[name]:undefined;
  if(!declared||!({git:'git',package:'npm',maxoperf:'maxoperf'}[scheme]!in declared))
    throw Error('Declare a '+scheme+' source named '+name+' in '+FILE);
  let identity:unknown[];
  if('git' in declared){
    if(!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(revision))throw Error('Pin git sources by a full 40 or 64 character commit id: '+key);
    identity=['git',declared.git];
  }else if('npm' in declared){
    if(!/^\d+\.\d+\.\d+(-[\w.-]+)?(\+[\w.-]+)?$/.test(revision))throw Error('Pin packages by an exact version: '+key);
    const integrity=declared.integrity[revision];
    if(!integrity||!/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity))throw Error('Record the sha512 integrity of '+declared.npm+'@'+revision+' in '+FILE);
    identity=['npm',declared.npm,integrity];
  }else{
    if(!/^[1-9]\d{0,8}$/.test(revision))throw Error('Pin workspace flows by version number: '+key);
    // Child URIs in the cached document include this project's source alias.
    identity=['maxoperf',declared.maxoperf,declared.account,declared.workspace,name];
  }
  return {name,revision,path,declared,cache:join(cacheRoot(),'files',digest(JSON.stringify([...identity,revision,path])))};
}

// Keep server IDs in the acquisition cache, outside the portable snapshot format.
// A deleted flow can be replaced by another with the same name and version number.
const identity=z.object({flowId:z.string().min(1),flowVersionId:z.string().min(1).optional()});
const workspaceEntry=identity.extend({children:z.record(z.string(),identity)});

/** Synchronous offline read used while reviewing a snapshot. */
export function cachedSources(root:string){
  // Undefined means a parent did not specify a version ID. Null means the
  // child response omitted it and cannot satisfy an explicit parent pin.
  const identities=new Map<string,{flowId:string;versionId?:string|null}>();
  function bind(key:string,flowId:string,versionId?:string|null){
    const previous=identities.get(key);
    if(previous&&(previous.flowId!==flowId||
      previous.versionId!==undefined&&versionId!==undefined&&previous.versionId!==versionId))
      throw Error('Workspace flow identity changed for '+key+'. Check the parent pin and fetch into a fresh cache.');
    if(previous?.versionId===undefined)identities.set(key,{flowId,versionId});
  }
  return (key:string,currentId?:string)=>{
    if(!/^(git|package|maxoperf):\/\//.test(key))return;
    let entry;
    try {entry=JSON.parse(readFileSync(locate(root,key).cache,'utf8'));}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
    if(typeof entry.content!=='string'||digest(entry.content)!==entry.sha256)throw Error('Damaged flow cache entry for '+key+'. Delete the cache and fetch again.');
    if(key.startsWith('maxoperf://')){
      const data=workspaceEntry.safeParse(entry.workspace);
      if(!data.success)throw Error('Missing workspace flow identity for '+key+'. Fetch into a fresh cache before pinning.');
      if(currentId)bind(key,currentId);
      bind(key,data.data.flowId,data.data.flowVersionId??null);
      for(const [child,pin] of Object.entries(data.data.children))bind(child,pin.flowId,pin.flowVersionId);
    }
    return entry.content as string;
  };
}

function address(value:string,label:string){
  const url=URL.parse(value);
  const loopback=url&&['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  if(!url||!(url.protocol==='https:'||url.protocol==='http:'&&loopback))throw Error(label+' requires HTTPS (HTTP only on loopback)');
  if(url.username||url.password||url.search||url.hash)throw Error('Remove credentials, queries and fragments from the '+label+' URL');
  return url;
}

// A project file names the variable, so the operator must bind it to one origin.
type Grants=Record<string,string>;
function token(name:string,origin:string,grants:Grants){
  if(!Object.hasOwn(grants,name)||URL.parse(grants[name])?.origin!==origin)
    throw Error('Allow '+name+' for this source with --allow-token '+name+'='+origin);
  const value=process.env[name];
  if(!value||!/^[\x21-\x7e]+$/.test(value))throw Error('Set the bearer token in '+name);
  return value;
}

// No redirects (they could carry credentials elsewhere) and no remote bodies in errors.
async function download(url:URL,max:number,headers:Record<string,string>,signal?:AbortSignal){
  let response;
  try {response=await fetch(url,{redirect:'error',headers,signal:AbortSignal.any([AbortSignal.timeout(30000),...(signal?[signal]:[])])});}
  catch {throw Error('Could not reach '+url.origin+'. Redirects are disabled.');}
  if(!response.ok){await response.body?.cancel();throw Error(url.origin+' returned HTTP '+response.status);}
  const chunks:Buffer[]=[];
  let bytes=0;
  for await(const chunk of response.body!){
    bytes+=chunk.byteLength;
    if(bytes>max)throw Error('Response from '+url.origin+' is too large');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

// Objects only: no checkout, so no hooks, filters or symlinks reach the disk.
async function gitFile(url:string,commit:string,path:string,offline:boolean,signal?:AbortSignal){
  const parsed=URL.parse(url);
  if(!parsed||!['https:','ssh:','file:'].includes(parsed.protocol)||!url.startsWith(parsed.protocol+'//'))
    throw Error('Git sources require an https, ssh or file URL');
  if(parsed.password||parsed.username&&parsed.protocol!=='ssh:'||parsed.search||parsed.hash)
    throw Error('Remove credentials from the git URL. Use a credential helper or SSH agent.');
  const repo=join(cacheRoot(),'git',digest(url));
  const env:NodeJS.ProcessEnv={...process.env,GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'https:ssh:file',GIT_NO_REPLACE_OBJECTS:'1'};
  for(const name of ['GIT_DIR','GIT_WORK_TREE','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_INDEX_FILE','GIT_NAMESPACE'])delete env[name];
  const git=async(...args:string[])=>(await promisify(execFile)('git',['-c','core.hooksPath='+devNull,'-c','http.followRedirects=false',
    '-c','transfer.fsckObjects=true','--git-dir='+repo,...args],{env,signal,timeout:60000,encoding:'buffer',maxBuffer:4*limit})).stdout;
  const has=()=>git('cat-file','-e',commit+'^{commit}').then(()=>true,()=>false);
  if(!await has()){
    if(offline)throw Error('Offline and commit '+commit+' is not cached');
    try {
      await mkdir(repo,{recursive:true,mode:0o700});
      await git('init','--quiet','--bare');
      await git('fetch','--quiet','--depth=1','--no-tags','--no-recurse-submodules','--',url,commit);
    } catch {throw Error('Could not fetch commit '+commit+' from the declared git source. Check access and the commit id.');}
    if(!await has())throw Error('The git source did not return commit '+commit);
  }
  const listing=(await git('ls-tree','-z',commit,'--',':(literal)'+path)).toString('utf8');
  const entry=/^100(?:644|755) blob ([0-9a-f]+)\t/.exec(listing);
  if(!entry)throw Error(path+' is not a regular file at commit '+commit);
  if(Number((await git('cat-file','-s',entry[1])).toString())>limit)throw Error('Oversized dependency '+path);
  return git('cat-file','blob',entry[1]);
}

// The tarball is read in memory. npm never runs, so no lifecycle script can.
function tarFile(archive:Buffer,wanted:string){
  let long:string|undefined;
  for(let offset=0;offset+512<=archive.length&&archive[offset];){
    const field=(start:number,length:number)=>archive.subarray(offset+start,offset+start+length).toString('utf8').split('\0')[0];
    const size=parseInt(field(124,12).trim()||'0',8);
    const type=field(156,1);
    if(!Number.isSafeInteger(size)||size<0||offset+512+size>archive.length)break;
    const body=archive.subarray(offset+512,offset+512+size);
    const prefix=field(345,155),short=field(0,100);
    offset+=512+Math.ceil(size/512)*512;
    if(type==='x'){long=/(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))?.[1];continue;}
    if(type==='L'){long=body.toString('utf8').split('\0')[0];continue;}
    const name=long??(prefix?prefix+'/':'')+short;
    long=undefined;
    if(name.slice(name.indexOf('/')+1)!==wanted)continue;
    if(type!=='0'&&type!=='')break;
    return body;
  }
  throw Error(wanted+' is not a regular file in the package');
}

async function packageFile(declared:Extract<Source,{npm:string}>,version:string,path:string,offline:boolean,grants:Grants,signal?:AbortSignal){
  const integrity=declared.integrity[version];
  const cached=join(cacheRoot(),'npm',digest(integrity)+'.tgz');
  const verified=(bytes:Buffer)=>'sha512-'+createHash('sha512').update(bytes).digest('base64')===integrity;
  let tarball=await readFile(cached).catch(()=>undefined);
  if(!tarball||!verified(tarball)){
    if(offline)throw Error('Offline and '+declared.npm+'@'+version+' is not cached');
    const registry=address((declared.registry??'https://registry.npmjs.org').replace(/\/?$/,'/'),'registry');
    const auth:Record<string,string>=declared.tokenEnv?{Authorization:'Bearer '+token(declared.tokenEnv,registry.origin,grants)}:{};
    const metadata=JSON.parse((await download(new URL(declared.npm.replace('/','%2f')+'/'+version,registry),8*limit,auth,signal)).toString('utf8'));
    const location=address(String(metadata?.dist?.tarball),'tarball');
    tarball=await download(location,10*limit,location.origin===registry.origin?auth:{},signal);
    if(!verified(tarball))throw Error('Package integrity mismatch for '+declared.npm+'@'+version);
    await store(cached,tarball);
  }
  return tarFile(gunzipSync(tarball,{maxOutputLength:32*limit}),path);
}

const flowName=/^[\w -]+$/;
// MaxoPerf's default for a Use line, as the mode of the generated flow.
const flowModes={compiled:'compiled',onrun:'compile-on-run',runtime:'runtime',auto:'auto'} as const;
const summary=z.object({id:z.string().regex(/^[\w-]+$/),name:z.string(),compileMode:z.string().optional(),latestVersion:z.number().int().positive().optional()});
const pageSize=200;
const workspacePage=z.object({items:z.array(summary).max(pageSize),total:z.number().int().nonnegative().optional()});
const workspacePin=identity.extend({name:z.string(),version:z.number().int().positive()});
const marker=identity.extend({flowVersionId:z.string().min(1),version:z.number().int().positive(),depth:z.number().int().nonnegative()});
const version=z.object({
  id:z.string().min(1).optional(),flowId:z.string().optional(),version:z.number().int().positive().optional(),
  compileMode:z.string().optional(),
  source:z.array(z.record(z.string(),z.unknown())).min(1),
  params:z.array(z.object({name:z.string(),kind:z.enum(['literal','secret']),
    default:z.object({kind:z.enum(['literal','secret']),text:z.string().optional(),secretName:z.string().regex(/^[^{}\s]+$/).optional()}).optional()})),
  flowPins:z.array(workspacePin),
  steps:z.array(z.record(z.string(),z.unknown())).optional(),
});

// Compiled actions share their caller's source.lineId. The marker's own
// lineId is inside the child. Descendants belong to that child's pin graph.
function workspaceCalls(flow:z.infer<typeof version>){
  const calls=new Map<string,z.infer<typeof marker>>();
  const pending=flow.steps?.slice()??[];
  function enqueue(body:unknown){
    if(Array.isArray(body))for(const child of body)pending.push(child);
  }
  for(const step of pending){
    if(!step||typeof step!=='object'||Array.isArray(step))throw Error('Invalid workspace flow step');
    // Compiled workspace containers identify their action separately from the
    // child lists. Authored controls use the action itself as the YAML key.
    if(step.action==='if'){enqueue(step.then);enqueue(step.else);}
    else if(step.action==='loop'||step.action==='foreach'||step.action==='loopOverData'||step.action==='repeat')enqueue(step.do);
    else if(step.action===undefined)for(const slot of childSlots(step))enqueue(slot.steps);
    const source=step.source as {lineId?:unknown;flow?:unknown}|undefined;
    if(source?.flow==null||step.action==='drag')continue;
    const parsed=marker.safeParse(source.flow);
    if(!parsed.success||typeof source.lineId!=='string')throw Error('Invalid workspace flow pin marker');
    const pin=parsed.data;
    if(pin.depth!==0)continue;
    const prior=calls.get(source.lineId);
    if(prior&&(prior.flowId!==pin.flowId||prior.flowVersionId!==pin.flowVersionId||prior.version!==pin.version))
      throw Error('Ambiguous workspace flow pin for a Use line');
    calls.set(source.lineId,pin);
  }
  return (lineId:string,use:string)=>{
    const call=calls.get(lineId);
    // Older versions may only supply the pin list. Names alone must be unique.
    const matches=flow.flowPins.filter(pin=>call?
      pin.flowVersionId===call.flowVersionId&&pin.flowId===call.flowId&&pin.version===call.version:
      pin.name.toLowerCase()===use.toLowerCase());
    if(matches.length>1)throw Error('Ambiguous workspace flow pin for '+use);
    if(call&&!matches.length)
      throw Error('Invalid workspace flow pin for '+use);
    return matches[0];
  };
}

// A Runtime AI flow needs a line it can decide. Expansion picks each line's mode.
function decidable(list:Record<string,unknown>[]):boolean {
  return list.some(step=>{
    const ai=step.ai as {instruction:string;action?:unknown;mode?:string}|undefined;
    return ai&&(ai.mode==='runtime'||ai.mode===undefined&&!Array.isArray(ai.action)&&!!runtimeVerb(ai.instruction))||
      childSlots(step).some(slot=>decidable(slot.steps as Record<string,unknown>[]));
  });
}

async function workspaceList(declared:Extract<Source,{maxoperf:string}>,wanted:string,grants:Grants,signal?:AbortSignal){
  const origin=address(declared.maxoperf,'MaxoPerf');
  const headers={Authorization:'Bearer '+token(declared.tokenEnv,origin.origin,grants),'X-Account-Id':declared.account,Accept:'application/json'};
  const get=async(route:string,abort=signal)=>JSON.parse((await download(new URL('/v1/workspaces/'+declared.workspace+'/flows'+route,origin),2*limit,headers,abort)).toString('utf8'));
  // The API searches by substring, so earlier names can fill entire pages.
  const listSignal=AbortSignal.any([AbortSignal.timeout(30000),...(signal?[signal]:[])]);
  const query='?q='+encodeURIComponent(wanted)+'&pageSize='+pageSize;
  const seen=new Set<string>();
  let total:number|undefined;
  for(let page=1;;page++){
    const result=workspacePage.safeParse(await get(query+(page===1?'':'&page='+page),listSignal));
    if(!result.success)throw Error('Unexpected workspace flow list. Check the MaxoPerf API version.');
    const {items}=result.data;
    const count=result.data.total??items.length;
    const remaining=count-(page-1)*pageSize;
    for(const item of items)seen.add(item.id);
    // A short legacy page is terminal. A full page without a total cannot prove deletion.
    if((result.data.total===undefined&&items.length===pageSize)||(total!==undefined&&count!==total)||
      items.length!==Math.min(pageSize,remaining)||seen.size!==(page-1)*pageSize+items.length)
      throw Error('Incomplete workspace flow list. Fetch again after workspace changes finish.');
    const found=items.find(item=>item.name.toLowerCase()===wanted.toLowerCase());
    if(found||remaining<=pageSize)return {get,found};
    total=count;
  }
}

// A workspace version becomes an ordinary flow file built from its authored
// lines. Nested calls are rewritten to the exact child version it pinned.
async function workspaceFlow(declared:Extract<Source,{maxoperf:string}>,name:string,revision:string,path:string,grants:Grants,signal?:AbortSignal){
  const wanted=/^flows\/([\w -]+)\.yaml$/.exec(path)?.[1];
  if(!wanted)throw Error('Reference workspace flows as maxoperf://'+name+'@VERSION/flows/NAME.yaml');
  const {get,found}=await workspaceList(declared,wanted,grants,signal);
  if(!found)throw Error('Workspace flow '+wanted+' was not found');
  const result=version.safeParse(await get('/'+found.id+'/versions/'+revision));
  if(!result.success)throw Error('Unexpected flow version response. Check the MaxoPerf API version.');
  const flow=result.data;
  if((flow.flowId!==undefined&&flow.flowId!==found.id)||(flow.version!==undefined&&flow.version!==Number(revision)))
    throw Error('Workspace flow identity does not match the requested version of '+wanted);
  if(flow.compileMode===undefined&&found.compileMode!==undefined)
    throw Error('Workspace flow '+wanted+' has an unversioned default mode. Re-save or upgrade the flow before fetching.');
  const mode=flow.compileMode===undefined?undefined:
    Object.hasOwn(flowModes,flow.compileMode)?flowModes[flow.compileMode as keyof typeof flowModes]:null;
  if(mode===null)throw Error('Workspace flow '+wanted+' uses a mode this MiniPerf version does not know. Update MiniPerf.');
  const childFor=workspaceCalls(flow);
  const children:z.infer<typeof workspaceEntry>['children']={};
  // A "Check" line marked @runtime stays compiled, or ticking a box would become a text check.
  // MaxoPerf omits a line stored with skip: true, so a local copy must too.
  const active=flow.source.filter(line=>line.skip!==true);
  if(!active.length)throw Error('Workspace flow '+wanted+' has no active lines');
  const rows=active.map(line=>line.executionMode==='runtime'&&/^check\s/i.test(String(line.text).trim())?{...line,executionMode:'compiled'}:line);
  // importAIEditorLines rejects unknown metadata, so nothing is silently dropped.
  const document=parse(importAIEditorLines(rows as never).yaml);
  let steps=document.scenarios.main.steps;
  if(active.every(line=>line.transaction===undefined))steps=steps[0].steps;
  const rewrite=(list:Record<string,unknown>[])=>{
    for(const step of list){
      if(typeof step.use==='string'){
        const child=childFor(String(step.id),step.use);
        if(!child||!flowName.test(child.name))throw Error('Workspace flow '+wanted+' has no pinned version for '+step.use);
        const key='maxoperf://'+name+'@'+child.version+'/flows/'+child.name+'.yaml';
        const previous=children[key];
        if(previous&&(previous.flowId!==child.flowId||previous.flowVersionId!==child.flowVersionId))
          throw Error('Ambiguous workspace flow pin for '+child.name);
        children[key]={flowId:child.flowId,flowVersionId:child.flowVersionId};
        step.use=key;
      }
      for(const slot of childSlots(step))rewrite(slot.steps as Record<string,unknown>[]);
    }
  };
  rewrite(steps);
  if(mode==='runtime'&&!decidable(steps))
    throw Error('Workspace flow '+wanted+' defaults to Runtime AI and has no step it can decide');
  const parameters=Object.fromEntries(flow.params.map(param=>{
    const fallback=param.default?.kind==='secret'?'${secret.'+param.default.secretName+'}':param.default?.text;
    return [param.name,{type:param.kind==='secret'?'secret':'string',...(fallback===undefined?{}:{default:fallback})}];
  }));
  return {bytes:Buffer.from(stringify({parameters,...(mode&&{mode}),steps},{lineWidth:0})),
    workspace:{flowId:found.id,flowVersionId:flow.id,children}};
}

async function store(path:string,content:string|Buffer){
  await mkdir(dirname(path),{recursive:true,mode:0o700});
  const temp=path+'.'+randomUUID()+'.tmp';
  await writeFile(temp,content,{flag:'wx',mode:0o600});
  await rename(temp,path);
}

async function acquire(root:string,key:string,offline:boolean,grants:Grants,signal?:AbortSignal){
  const at=locate(root,key);
  const {declared}=at;
  if(offline&&'maxoperf' in declared)throw Error('Offline and '+key+' is not cached');
  let bytes:Buffer,workspace:z.infer<typeof workspaceEntry>|undefined;
  if('git' in declared)bytes=await gitFile(declared.git,at.revision,at.path,offline,signal);
  else if('npm' in declared)bytes=await packageFile(declared,at.revision,at.path,offline,grants,signal);
  else ({bytes,workspace}=await workspaceFlow(declared,at.name,at.revision,at.path,grants,signal));
  if(bytes.length>limit)throw Error('Oversized dependency '+key);
  const content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  await store(at.cache,JSON.stringify({sha256:digest(content),content,workspace}));
}

/** Fill the local cache with every external file one scenario references. Writes nothing to the project. */
export async function fetchFlowSources(input:string,scenario:string,options:{offline?:boolean;tokens?:Record<string,string>;signal?:AbortSignal;checkUpdates?:boolean}={}){
  if(options.offline&&options.checkUpdates)throw Error('Checking for flow updates needs the workspace. Remove --offline.');
  const file=resolve(input),root=dirname(file);
  const text=readFileSync(file,'utf8');
  const cached=cachedSources(root);
  const tried=new Set<string>();
  let acquired=0;
  for(;;){
    const missing=new Set<string>();
    let plan,failure:unknown;
    try {
      [plan]=parseProject(text,file,scenario,undefined,undefined,key=>{
        const content=cached(key);
        if(content===undefined&&/^(git|package|maxoperf):\/\//.test(key)&&!tried.has(key))missing.add(key);
        return content;
      }).plans;
    } catch(error){failure=error;}
    for(const key of missing){
      tried.add(key);
      try {await acquire(root,key,!!options.offline,options.tokens??{},options.signal);acquired++;}
      // "ai: Use words" may be literal text. Only a required file is fatal.
      catch(error){if(failure)throw error;}
    }
    if(missing.size)continue;
    if(!plan)throw failure;
    const files=Object.entries(plan.flowPins).filter(([path])=>path.includes('://'))
      .map(([path,pin])=>({path,sha256:pin.sha256})).sort((a,b)=>a.path<b.path?-1:1);
    return {scenario,acquired,files,
      ...(options.checkUpdates&&{updates:await updates(root,files.map(entry=>entry.path),cached,options.tokens??{},options.signal)})};
  }
}

// Compare pinned workspace flows with the workspace. Nothing is changed or cached.
async function updates(root:string,keys:string[],cached:ReturnType<typeof cachedSources>,grants:Grants,signal?:AbortSignal){
  const found=[];
  for(const key of keys){
    if(!key.startsWith('maxoperf://'))continue;
    const {declared,path,revision}=locate(root,key);
    const wanted=/^flows\/([\w -]+)\.yaml$/.exec(path)?.[1];
    if(!('maxoperf' in declared)||!wanted)continue;
    const {found:current}=await workspaceList(declared,wanted,grants,signal);
    if(!current){found.push({path:key,pinned:Number(revision),deleted:true});continue;}
    const mode=parse(cached(key,current.id)??'')?.mode;
    const latest=current.latestVersion??Number(revision);
    const changed=current.compileMode!==undefined&&mode!==undefined&&
      flowModes[current.compileMode as keyof typeof flowModes]!==mode;
    if(latest>Number(revision)||changed)found.push({path:key,pinned:Number(revision),latest,...(changed&&{mode:current.compileMode})});
  }
  return found;
}
