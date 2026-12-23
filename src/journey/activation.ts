import {createHash} from 'node:crypto';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {beginCompilation,lockPath,publishCompilation} from './compile.js';
import {compileJourney} from './api.js';
import {journeyBundle,loadJourneyArchive,restoreJourney} from './exchange.js';
import {publish} from './starter.js';

type Selection={scenario?:string;signal?:AbortSignal};
type Apply=Selection & {revision:string;backup:string};
type Scenario=ReturnType<typeof beginCompilation>['before']['scenarios'][string];
type Item={state:'active'|'inactive';step:Scenario['steps'][number]};

function index(record:Scenario|undefined){
  const active=record?.steps??[];
  const steps=[...active,...record?.inactive??[]];
  return new Map<string,Item>(steps.map((step,i)=>[step.id,{state:i<active.length?'active':'inactive',step}]));
}

function describe(item:Item|undefined,show:boolean){
  if(!item)return null;
  const {state,step}=item;
  return {state,sourceHash:step.sourceHash,outputHash:step.outputHash,
    ...(show?{provider:step.provider,actions:step.actions,answer:step.answer}:{})};
}

async function prepare(file:string,path:string,options:Selection,show:boolean){
  const {scenario,signal=AbortSignal.timeout(30000)}=options;
  signal.throwIfAborted();
  if(scenario!==undefined&&!scenario.trim())throw Error('Select a named scenario.');
  file=resolve(file);
  const local=journeyBundle(file);
  const batch=beginCompilation(file);
  const archive=await loadJourneyArchive(path);
  const root=await mkdtemp(join(await realpath(tmpdir()),'mp-activate-'));
  try{
    // Verify the archived compilation in isolation, then replay its lock against
    // a private copy of the current source, flows, tools and data. No inference.
    const from=join(root,'from'), to=join(root,'to');
    await restoreJourney(archive,from,archive.summary.revision);
    await restoreJourney(local,to,local.summary.revision);
    const candidate=join(from,archive.summary.entry), copy=join(to,local.summary.entry);
    const selected=await compileJourney(candidate,{signal,scenario,frozen:true,lenient:true});
    const next=beginCompilation(candidate).before;
    const trial=beginCompilation(copy);
    if(!isDeepStrictEqual(trial.before,batch.before))throw Error('Local compilation changed during review.');
    const changes:Array<{scenario:string;id:string;before:unknown;after:unknown}>=[];
    const scenarios=[];
    for(const {name} of selected.scenarios){
      const old=batch.before.scenarios[name],record=next.scenarios[name];
      if(!record&&!old)continue;
      if(!record||record.sourceHash.startsWith('partial:'))throw Error('Missing or partial compilation for '+name);
      const before=index(old),after=index(record);
      for(const id of new Set([...before.keys(),...after.keys()])){
        const a=before.get(id),b=after.get(id);
        if(!isDeepStrictEqual(a,b))changes.push({scenario:name,id,before:describe(a,show),after:describe(b,show)});
      }
      // Controls are reviewed artifacts too. Include them in the comparison so
      // a predicate-only change cannot be activated without appearing in review.
      type Control={id:string;path:string;sourceHash:string;outputHash:string;provider:string;mode:string;predicate?:unknown};
      type ControlItem={state:'active'|'inactive';control:Control};
      const controls=(value:Scenario|undefined)=>{
        const record=value as (Scenario & {controls?:Control[];inactiveControls?:Control[]})|undefined;
        return new Map<string,ControlItem>([
          ...(record?.controls??[]).map(control=>[control.path,{state:'active',control}] as [string,ControlItem]),
          ...(record?.inactiveControls??[]).map(control=>[control.path+'\0inactive',{state:'inactive',control}] as [string,ControlItem])
        ]);
      };
      const oldControls=controls(old),newControls=controls(record);
      const controlDescription=(item:ControlItem|undefined)=>item?{
        state:item.state,path:item.control.path,mode:item.control.mode,sourceHash:item.control.sourceHash,outputHash:item.control.outputHash,
        ...(show?{provider:item.control.provider,predicate:item.control.predicate}:{})
      }:null;
      for(const path of new Set([...oldControls.keys(),...newControls.keys()])){
        const a=oldControls.get(path),b=newControls.get(path);
        if(!isDeepStrictEqual(a,b))changes.push({scenario:name,id:(b??a)!.control.id,
          before:controlDescription(a),after:controlDescription(b)});
      }
      scenarios.push(name);
      trial.stage(name,record);
    }
    if(!scenarios.length)throw Error('No compiled scenarios in the selected version.');
    trial.commit();
    // A whole-version rollback can restore the original lock bytes, even when
    // parsing and serializing its fields would produce an equivalent new digest.
    if(!scenario&&isDeepStrictEqual(beginCompilation(copy).before,next))
      publishCompilation(lockPath(copy),readFileSync(lockPath(candidate),'utf8'));
    const replacement=readFileSync(lockPath(copy),'utf8');
    const verified=await compileJourney(copy,{signal,scenario,frozen:true,lenient:true});
    if(scenarios.some(name=>!verified.scenarios.some(row=>row.name===name)))
      throw Error('Incompatible scenario selection.');
    const active=journeyBundle(copy).summary.revision;
    const identity={local:local.summary.revision,bundle:archive.summary.revision,scenario:scenario??null,active};
    const revision=createHash('sha256').update(JSON.stringify(['activation-v1',identity])).digest('hex');
    const review={...identity,revision,scenarios,changes};
    const recheck=()=>{
      signal.throwIfAborted();
      if(journeyBundle(file).summary.revision!==identity.local)throw Error('Local revision changed. Review again.');
    };
    recheck();
    return {review,async apply(backup:string){
      recheck();
      await publish(resolve(backup),JSON.stringify({...local.payload,revision:identity.local})+'\n');
      recheck();
      if(active!==identity.local)publishCompilation(lockPath(file),replacement);
      return review;
    }};
  } finally {await rm(root,{recursive:true,force:true});}
}

export async function compareJourneyCompilation(file:string,path:string,options:Selection & {showSource?:boolean}={}){
  return (await prepare(file,path,options,options.showSource===true)).review;
}

export async function activateJourneyCompilation(file:string,path:string,options:Apply){
  if(!options.backup||!options.backup.toLowerCase().endsWith('.json'))throw Error('Choose a new .json backup file.');
  const result=await prepare(file,path,options,false);
  if(options.revision!==result.review.revision)throw Error('Activation revision mismatch. Review the current comparison.');
  return result.apply(options.backup);
}
