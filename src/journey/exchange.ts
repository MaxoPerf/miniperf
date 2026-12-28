import type {BrokerNode} from './api.js';
import {createHash} from 'node:crypto';
import {constants,existsSync} from 'node:fs';
import {lockPath} from './compile.js';
import {tmpdir} from 'node:os';
import {mkdir,mkdtemp,realpath,open,rm,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {parseArgs} from '../cli-options.js';
import type {z} from 'zod';
import {source} from './artifacts.js';
import {parseStrictJson} from './strict-json.js';
import {partitionUsers,type WorkerGroup} from './worker-groups.js';
import {bundleJourney,loadProject} from './bundle.js';
import {workbenchUsage} from './tool-workbench.js';
import {externalReport} from './local-report.js';
import {publish} from './starter.js';

type Payload=z.infer<typeof source>;
const digest=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');

export function checked(data:unknown) {
  const parsed=source.safeParse(data);
  if(!parsed.success) throw Error('Invalid project bundle');
  const {version,entry,files,bindings}=parsed.data;
  if(Object.keys(files).length!==Object.keys((data as Payload).files).length) throw Error('Invalid bundle file key');
  const paths=Object.keys(files).sort();
  if(!Object.hasOwn(files,entry)||paths.length>512) throw Error('Missing entry or excessive bundle files');
  const seen=new Set<string>();
  let total=0;
  const assets=paths.map(path=>{
    const parts=path.split('/');
    const normalized=path.toLowerCase();
    if(path.length>512 || seen.has(normalized)||parts.some(part=>
      !/^[\p{L}\p{N}_@-][\p{L}\p{N}_.@ -]{0,199}$/u.test(part)||/[ .]$/.test(part)||
      /^(?:node_modules|package\.json|__proto__|constructor|prototype)$/i.test(part)||
      /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part))) throw Error('Unsafe or duplicate bundle path');
    seen.add(normalized);
    const bytes=Buffer.from(files[path],'base64');
    total+=bytes.length;
    if(total>16*1024*1024||bytes.toString('base64')!==files[path]) throw Error('Invalid or oversized bundle content');
    return {path,size:bytes.length,sha256:digest(bytes)};
  });
  const manifest={version,entry,bindings,assets};
  return {payload:parsed.data,summary:{...manifest,revision:digest(JSON.stringify(manifest))}};
}

export function journeyBundle(file:string){
  return checked({version:1,...bundleJourney(resolve(file))});
}

export function previewJourneyBundle(file:string){
  return journeyBundle(file).summary;
}

function verify(actual:string,expected:string|undefined){
  if(actual!==expected) throw Error('Project revision mismatch. Review the current manifest and pass --revision SHA256.');
}

export async function packJourney(file:string,output:string,revision:string){
  const {payload,summary}=journeyBundle(file);
  verify(summary.revision,revision);
  await publish(resolve(output),JSON.stringify({...payload,revision})+'\n');
  return summary;
}

export async function loadJourneyArchive(path:string){
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=await fd.stat();
    if(!stat.isFile()||stat.size>24*1024*1024) throw Error();
    const bytes=Buffer.alloc(stat.size);
    for(let offset=0;offset<bytes.length;){
      const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset);
      if(!bytesRead) throw Error();
      offset+=bytesRead;
    }
    const after=await fd.stat();
    if(after.size!==stat.size||after.ctimeMs!==stat.ctimeMs) throw Error();
    const raw=JSON.parse(bytes.toString('utf8'));
    const {revision,...content}=raw;
    const bundle=checked(content);
    verify(bundle.summary.revision,revision);
    return bundle;
  } catch {throw Error('Invalid project bundle or revision');}
  finally {await fd.close();}
}

export async function inspectJourneyBundle(path:string){
  return (await loadJourneyArchive(path)).summary;
}

export async function inspectFrozenJourneyBundle(path:string,revision?:string,signal=AbortSignal.timeout(30000)){
  return inspectArchive(path,revision,signal);
}

type FrozenPlan=Awaited<ReturnType<typeof inspectFrozenJourneyBundle>>['plan'];

/** Project the assignment for every worker without materializing scripts or sending traffic. */
export function previewLoadWorkers(plan:FrozenPlan,countOrGroups:number|readonly WorkerGroup[]){
  if(plan.version!==2)throw Error('Use --workers with a frozen JMeter, Locust, Gatling or k6 load project.');
  const shares=typeof countOrGroups==='number'?undefined:
    plan.executions.map(row=>partitionUsers(row.concurrency,countOrGroups));
  const count=typeof countOrGroups==='number'?countOrGroups:shares![0]?.length;
  if(!Number.isSafeInteger(count)||count<1||count>10000||count>plan.maxWorkers||
    plan.executions.some(row=>row.concurrency<count))
    throw Error('Choose between 1 and '+plan.maxWorkers+' workers. Every scenario needs a user on every worker.');
  const groupIndices=typeof countOrGroups==='number'?undefined:
    countOrGroups.flatMap(({count},index)=>Array<number>(count).fill(index));
  return Array.from({length:count},(_,index)=>{
    const executions=plan.executions.map(({name,executor,concurrency,iterations,durationMs,rampMs},row)=>{
      const users=shares?shares[row][index]:Math.floor(concurrency/count)+Number(index<concurrency%count);
      const scripted=plan.executions[row]!.loadSource==='script';
      // Every worker keeps the declared concurrency in its configuration and runs one segment of the script schedule.
      return iterations===null ? {name,executor,users,totalIterations:null,durationMs,rampMs,...(scripted&&{loadSegment:(index+1)+'/'+count})}
        : {name,executor,users,totalIterations:users*iterations};
    });
    return {index,...(groupIndices&&{groupIndex:groupIndices[index]}),users:executions.reduce((sum,row)=>sum+row.users,0),executions};
  });
}

// Image-internal entry point. Keep this out of CLI, public SDK and MCP
// receipts because the broker catalog contains private instructions.
// With allowOpen, a source that has no lock and only open questions is reviewed with them listed as unresolved instead of refused.
export async function inspectForRuntimeBroker(path:string,revision:string,signal=AbortSignal.timeout(30000),options:{allowOpen?:boolean}={}){
  if(!/^[a-f0-9]{64}$/.test(revision))throw Error('Missing reviewed revision');
  const runtimeNodes:BrokerNode[]=[];
  const report=await inspectArchive(path,revision,signal,runtimeNodes,options.allowOpen);
  return {...report,...(runtimeNodes.length?{runtimeNodes}:{})};
}

async function inspectArchive(path:string,revision:string|undefined,signal:AbortSignal,brokerNodes?:BrokerNode[],allowOpen=false){
  signal.throwIfAborted();
  const bundle=await loadJourneyArchive(path);
  const {summary}=bundle;
  if(revision!==undefined) verify(summary.revision,revision);
  const load=loadProject(Buffer.from(bundle.payload.files[summary.entry],'base64'),summary.entry,path=>{
    const content=bundle.payload.files[path];
    if(content===undefined)throw Error('Missing project file: '+path);
    return Buffer.from(content,'base64').toString('utf8');
  });
  const root=await mkdtemp(join(await realpath(tmpdir()),'mp-inspect-'));
  try {
    const project=join(root,'source');
    await restoreJourney(bundle,project,summary.revision);
    signal.throwIfAborted();
    if(load)return {...summary,plan:load.plan};
    const {inspectFrozenPlan,reviewOpenQuestions}=await import('./api.js');
    const entry=join(project,summary.entry);
    // The restored copy is ours to write in. A source that has any lock is inspected as it is, so a lock that does not match still throws.
    const unresolved=allowOpen&&!existsSync(lockPath(entry))?await reviewOpenQuestions(entry,signal):[];
    const inspection:{journeyEvidenceEligible?:true}|undefined=
      unresolved.length||summary.bindings.env.length||summary.bindings.secret.length?undefined:{};
    const plan=await inspectFrozenPlan(entry,signal,brokerNodes,inspection);
    return {...summary,plan,...inspection,...unresolved.length&&{unresolved}};
  } finally {await rm(root,{recursive:true,force:true});}
}

export async function diffJourneyBundle(file:string,path:string){
  const remote=await inspectJourneyBundle(path);
  const local=previewJourneyBundle(file);
  const previous=new Map(remote.assets.map(asset=>[asset.path,asset.sha256]));
  const next=new Map(local.assets.map(asset=>[asset.path,asset.sha256]));
  return {
    local:local.revision,bundle:remote.revision,
    added:[...next.keys()].filter(key=>!previous.has(key)),
    removed:[...previous.keys()].filter(key=>!next.has(key)),
    changed:[...next.keys()].filter(key=>previous.has(key)&&previous.get(key)!==next.get(key)),
    bindings:local.bindings
  };
}

async function restore({entry,files}:Payload,root:string){
  for(const [path,content] of Object.entries(files)){
    const target=join(root,path);
    await mkdir(dirname(target),{recursive:true,mode:0o700});
    await writeFile(target,Buffer.from(content,'base64'),{flag:'wx',mode:0o600});
  }
  return previewJourneyBundle(join(root,entry));
}

export async function unpackJourney(path:string,destination:string,revision:string){
  return restoreJourney(await loadJourneyArchive(path),destination,revision);
}

export async function restoreJourney(bundle:ReturnType<typeof checked>,destination:string,revision:string){
  const {payload,summary}=checked(bundle.payload);
  verify(summary.revision,revision);
  const root=resolve(destination);
  // Reserve a new private directory. Never merge with an existing checkout.
  await mkdir(root,{mode:0o700}).catch(error=>{
    if(error.code==='EEXIST') throw Error('Output already exists. Choose a new directory.');
    throw error;
  });
  try {
    const rebuilt=await restore(payload,root);
    verify(rebuilt.revision,revision);
    return summary;
  } catch {
    await rm(root,{recursive:true,force:true});
    throw Error('Could not reconstruct project bundle. Check its referenced files and bindings.');
  }
}

const help=`miniperf project write "WORDS" [--into FILE] [--kind requests|load|criteria] [--provider NAME] [--model NAME]
miniperf project pin-flows [project.yaml] --scenario NAME [--restore SNAPSHOT | --only PINNED_PATH | --element PAGE.NAME] [--show-source] [--apply --revision SHA256]
miniperf project fetch-flows [project.yaml] --scenario NAME [--offline] [--check-updates] [--allow-token ENV_NAME=ORIGIN ...]
miniperf project flow-suggest [project.yaml] --scenario NAME [--show-source] [--apply --revision SHA256]
miniperf project flow-detach [project.yaml] --scenario NAME --step 'steps[0]' [--show-source] [--apply --revision SHA256]
miniperf project schema [project|lock|bundle]
miniperf project import-ai FILE --output NEW.yaml [--json]
miniperf project add-library NAME [project.yaml] (--git URL --commit SHA [--path DIR] | --library NAME[@VERSION]) [--apply --revision SHA256]
miniperf project import-mcp [project.yaml] [--from .mcp.json|config.toml] [--server NAME --method NAME]
miniperf project tools [project.yaml] [--connect NAMESPACE --trust-tools]
${workbenchUsage}
miniperf project freeze [project.yaml] [--output NEW_DIRECTORY --revision SHA256] [--json]
miniperf project pack [project.yaml] [--output FILE --revision SHA256]
miniperf project inspect BUNDLE [--frozen [--revision SHA256] [--workers N | --worker-groups JSON | --regions JSON|@FILE]]
  Group example: --worker-groups '[{"count":2,"weight":2},{"count":1,"weight":1}]'
miniperf project activate BUNDLE [project.yaml] [--scenario NAME] [--show-source] [--apply --revision SHA256 --backup NEW_FILE]
miniperf project report RESULTS_DIRECTORY [--output FILE]
miniperf project diff BUNDLE [project.yaml]
miniperf project unpack BUNDLE --output NEW_DIRECTORY --revision SHA256
For external flows, declare them in flow-sources.yaml and run fetch-flows, the only command that downloads sources.
project write asks your AI provider. Without --into it writes nothing.
Use --json for automation. No command starts a test.`;

export async function exchangeCommand(args:string[]){
  if(args[0]==='schema'){
    const [kind='project',...extra]=args.slice(1,['--json','-json'].includes(args.at(-1)!)?-1:undefined);
    const {journeyContracts}=await import('../schemas/journey.js');
    const contract=journeyContracts.find(item=>item.kind===kind);
    if(extra.length||!contract) throw Error('miniperf project schema [project|lock|bundle]');
    console.log(JSON.stringify(contract.schema,null,2));
    return 0;
  }
  if(args[0]==='write') return (await import('./from-words-cli.js')).writeCommand(args.slice(1));
  if(args[0]==='import-ai') return (await import('./import-ai.js')).importAICommand(args.slice(1));
  if(args[0]==='import-mcp') return (await import('./import-mcp.js')).importMcp(args.slice(1));
  if(args[0]==='add-library') return (await import('./libraries.js')).addLibrary(args.slice(1));
  if(args[0]==='tools') return (await import('./tool-catalog.js')).toolCommand(args.slice(1));
  const {positionals:[action,path,local,...extra],values,tokens}=parseArgs({args,allowPositionals:true,tokens:true,options:{
    regions:{type:'string'},workers:{type:'string'},'worker-groups':{type:'string'},workerGroups:{type:'string'},
    backup:{type:'string'},frozen:{type:'boolean'},offline:{type:'boolean'},'check-updates':{type:'boolean'},'allow-token':{type:'string',multiple:true},step:{type:'string'},element:{type:'string'},only:{type:'string'},'show-source':{type:'boolean'},apply:{type:'boolean'},scenario:{type:'string'},restore:{type:'string'},
    json:{type:'boolean'},help:{type:'boolean',short:'h'},output:{type:'string',short:'o'},revision:{type:'string'}
  }});
  if(!action||values.help){console.log(help);return 0;}
  const {output,revision}=values;
  const entry='miniperf.yaml';
  if(extra.length||local!==undefined&&action!=='diff'&&action!=='activate'||output===''||revision==='') throw Error(help);
  if(values.frozen&&action!=='inspect') throw Error(help);
  if(values.workers!==undefined&&(!values.frozen||!path||output||!/^[1-9]\d*$/.test(values.workers)))throw Error(help);
  const groups=values['worker-groups']??values.workerGroups;
  const placement=tokens.filter(t=>t.kind==='option'&&['workers','worker-groups','workerGroups','regions'].includes(t.name));
  if(placement.length&&(!values.frozen||!path||output||placement.length!==1))
    throw Error('Use exactly one of --workers, --worker-groups or --regions with project inspect --frozen.');
  if(action==='activate'){
    const {apply,backup,scenario}=values;
    if(!path||output||values.element!==undefined||values.only!==undefined||values.restore!==undefined||
      (apply?(!revision||!backup||values['show-source']):revision!==undefined||backup!==undefined))throw Error(help);
    const {compareJourneyCompilation,activateJourneyCompilation}=await import('./activation.js');
    const result=apply?await activateJourneyCompilation(local??entry,path,{scenario,revision:revision!,backup:backup!}):
      await compareJourneyCompilation(local??entry,path,{scenario,showSource:values['show-source']});
    console.log(JSON.stringify((await import('../schemas/index.js')).published('journey-activate-review',result),null,values.json?0:2));
    return 0;
  }
  if(values.backup!==undefined)throw Error(help);
  if(((values.offline||values['allow-token']||values['check-updates'])&&action!=='fetch-flows')||(values.step!==undefined&&action!=='flow-detach'))throw Error(help);
  if(action==='fetch-flows'){
    const {scenario}=values;
    if(output||!scenario||values.apply||revision||values.restore!==undefined||values.only!==undefined||values.element!==undefined||values['show-source'])throw Error(help);
    const {fetchFlowSources}=await import('./flow-sources.js');
    const result=await fetchFlowSources(path??entry,scenario,{offline:values.offline,checkUpdates:values['check-updates'],tokens:Object.fromEntries((values['allow-token']??[]).map(grant=>{
      const [,name,origin]=/^([A-Za-z_]\w*)=(.+)$/.exec(grant)??[];
      if(!name)throw Error(help);
      return [name,origin];
    }))});
    if(values.json)console.log(JSON.stringify((await import('../schemas/index.js')).published('project-flow-fetch',result)));
    else{
      console.log('Fetched '+result.acquired+', '+result.files.length+' external files cached');
      for(const file of result.files)console.log(file.sha256+' '+JSON.stringify(file.path));
      for(const item of result.updates??[])console.log(('deleted' in item?'Deleted upstream ':'Update available ')+
        JSON.stringify(item.path)+('latest' in item?' · latest version '+item.latest:'')+('mode' in item?' · default mode now '+item.mode:''));
      if(result.updates&&!result.updates.length)console.log('Workspace flows are up to date.');
      console.log('Review and pin with project pin-flows.');
    }
    return 0;
  }
  if(action==='flow-suggest'||action==='flow-detach'){
    const {scenario,apply,step}=values;
    if(output||!scenario||Boolean(apply)!==Boolean(revision)||(action==='flow-detach')!==(step!==undefined)||
      values.restore!==undefined||values.only!==undefined||values.element!==undefined||apply&&values['show-source'])throw Error(help);
    const rewrite=await import('./flow-rewrite.js');
    const result=revision?await rewrite.applyFlowRewrite(path??entry,scenario,revision,step):
      (values['show-source']?rewrite.compareFlowRewrite:rewrite.previewFlowRewrite)(path??entry,scenario,step);
    const {published}=await import('../schemas/index.js');
    console.log(JSON.stringify(published(action==='flow-suggest'&&!revision?'project-flow-suggest':'project-flow-rewrite',result),null,values.json?0:2));
    return 0;
  }
  if(action==='pin-flows'){
    const {scenario,apply,restore,only,element}=values;
    if(output||!scenario||Boolean(apply)!==Boolean(revision)) throw Error(help);
    const {previewFlowSnapshot,compareFlowSources,pinJourneyFlows}=await import('./pin-flows.js');
    if(values['show-source']){
      if(apply) throw Error('Review source separately before applying.');
      const {published}=await import('../schemas/index.js');
      console.log(JSON.stringify(published('project-flow-pin',compareFlowSources(path??entry,scenario,restore,only,element)),null,values.json?0:2));
      return 0;
    }
    const result=revision?await pinJourneyFlows(path??entry,scenario,revision,restore,only,element):
      previewFlowSnapshot(path??entry,scenario,restore,only,element);
    if(values.json) console.log(JSON.stringify((await import('../schemas/index.js')).published('project-flow-pin',result)));
    else{
      console.log((apply?'Pinned ':'Preview ')+JSON.stringify(scenario)+' · '+result.snapshot);
      if(result.element){
        console.log(JSON.stringify(result.element)+' · '+result.uses+(result.uses===1?' reference':' references'));
        console.log('Selector '+result.previousStamp+' → '+result.stamp);
      }
      for(const field of ['added','changed','removed'] as const)
        for(const name of result[field]) console.log(field+' '+JSON.stringify(name));
      if(!apply) console.log('To apply, repeat with --apply --revision '+result.revision);
    }
    return 0;
  }
  if(values.element!==undefined||values.only!==undefined||values['show-source']||values.scenario!==undefined||values.apply||values.restore!==undefined) throw Error(help);
  if(action==='report'&&path&&!revision){
    const report=await externalReport(resolve(path));
    if(output) await publish(resolve(output),JSON.stringify(report)+'\n');
    if(values.json) console.log(JSON.stringify(report));
    else {
      console.log('External results · '+report.contentSha256);
      for(const key of ['transaction','step','request'] as const){
        const tier=report[key];
        console.log(key+' · '+tier.count+' samples · '+tier.passed+' passed · p95 '+(tier.p95Ms===null?'unavailable':tier.p95Ms+' ms'));
      }
      if(output) console.log('Saved '+output);
    }
    return 0;
  }
  if(values.frozen&&path&&!output){
    let selection:number|readonly WorkerGroup[]|undefined;
    if(values.regions!==undefined){
      const {readCloudRegions}=await import('./cloud-regions.js');
      // Keep region names out of the portable manifest and offline report.
      selection=(await readCloudRegions(values.regions)).map(({count,weight})=>({count,weight}));
    }else if(groups!==undefined){
      let parsed:unknown;
      try{parsed=parseStrictJson(groups);}catch{throw Error('Supply --worker-groups as a JSON array with unique keys.');}
      if(!Array.isArray(parsed))throw Error('Supply --worker-groups as a JSON array of count and weight objects.');
      selection=parsed;
    }else if(values.workers!==undefined)selection=Number(values.workers);
    const inspection=await inspectFrozenJourneyBundle(path,revision);
    const result=selection===undefined?inspection:
      {...inspection,workers:previewLoadWorkers(inspection.plan,selection)};
    console.log(JSON.stringify(result,null,values.json?0:2));
    return 0;
  }
  if(Boolean(output)!==Boolean(revision)) throw Error(help);
  if(action==='freeze'){
    const allowed=new Set(['--output','--revision','--json']);
    for(const token of tokens)
      if(token.kind==='option'&&!allowed.delete(token.rawName)) throw Error(help);
    if(path?.trim()===''||output?.trim()===''||revision&&!/^[a-f0-9]{64}$/.test(revision)) throw Error(help);
    const {previewJourneyFreeze,freezeJourney,freezeReceipt}=await import('./freeze.js');
    const result=output&&revision?await freezeJourney(path??entry,output,revision):
      await previewJourneyFreeze(path??entry);
    console.log(JSON.stringify((await import('../schemas/index.js')).published('journey-freeze-receipt',freezeReceipt(result)),null,values.json?0:2));
    return 0;
  }
  if(action==='diff'&&path&&!output){
    const changes=await diffJourneyBundle(local??entry,path);
    console.log(JSON.stringify((await import('../schemas/index.js')).published('project-bundle-diff',changes),null,values.json?0:2));
    return 0;
  }
  const summary=action==='pack'?
    output&&revision?await packJourney(path??entry,output,revision):previewJourneyBundle(path??entry)
    :action==='inspect'&&path&&!output?await inspectJourneyBundle(path)
    :action==='unpack'&&path&&output&&revision?await unpackJourney(path,output,revision):null;
  if(!summary&&action==='unpack'){
    const missing=[!path&&'BUNDLE',!output&&'--output NEW_DIRECTORY',!revision&&'--revision SHA256'].filter(Boolean);
    if(missing.length) throw Error('miniperf project unpack needs '+missing.join(' and ')+'. Usage: miniperf project unpack BUNDLE --output NEW_DIRECTORY --revision SHA256');
  }
  if(!summary) throw Error(help);
  if(values.json) console.log(JSON.stringify((await import('../schemas/index.js')).published('project-bundle-summary',summary)));
  else {
    console.log(summary.entry+' · '+summary.revision);
    for(const asset of summary.assets) console.log('  '+asset.path+' · '+asset.size+' bytes');
    for(const [key,names] of Object.entries(summary.bindings)) if(names.length) console.log(key+' bindings · '+names.join(', '));
    if(output) console.log('Saved '+output);
  }
  return 0;
}
