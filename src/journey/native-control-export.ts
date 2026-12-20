import {closeSync,constants,fstatSync,lstatSync,openSync,readdirSync,readSync} from 'node:fs';
import {join} from 'node:path';
import {apiSourceLocations,compileNativeShard,controlLocation} from './api-native-export.js';
import {browserControlFile,browserControlProgram} from './browser-control-host.js';
import {estimateBillable} from './decision-budget.js';
import {nativeProjection} from './native-projection.js';
import type {Project} from './project.js';
import {pluginRevision} from '../executors/runtime-plugins-revision.js';

type Reviewed=Project & {revision:string};

/** Keep host-only instructions, credentials and evidence out of executable files. */
export function nativeControlExport(bundle:Reviewed){
  const [plan]=bundle.plans;
  const {name:scenario,concurrency:users,controls}=plan;
  const executor=plan.driver??plan.browserDriver;
  const iterations=plan.pacing.iterations;
  if(!executor||!iterations||!controls?.length)throw Error('Missing reviewed native control journey');
  let files:Record<string,string>,map:object,requests:number|null;
  if(plan.driver){
    const assertions=new Map<string,import('./predicate.js').Predicate>();
    const compiled=compileNativeShard(nativeProjection(bundle,assertions)!,plan.driver,20000,undefined,undefined,assertions);
    files=compiled.files;
    requests=compiled.summary.requests;
    map=apiSourceLocations(executor,compiled.plan);
  }else{
    const program=browserControlProgram(plan);
    files={};
    for(let user=1;user<=users;user++)for(let iteration=1;iteration<=iterations;iteration++)
      files[browserControlFile(executor,user,iteration)]=program.generate(user,iteration);
    // Browser subrequests are only known after navigation.
    requests=null;
    map={version:1,executor,scenario,requests:[],controls:controls.map(node=>controlLocation(scenario,node))};
  }
  files['source-map.json']=JSON.stringify({...map,capability:'aiControlV1',revision:bundle.revision,pluginRevision},null,2)+'\n';
  const summary={executor,scenario,users,iterations,requests,runtimeCalls:estimateBillable(plan).peakDemand,files:Object.keys(files)};
  return {executor,files,summary};
}

/** Run only the bytes read and checked here. A later write in the author's
 * directory cannot change the approved program or add a module to its path. */
export function verifyControlExport(bundle:Reviewed,directory:string){
  const {executor,files}=nativeControlExport(bundle);
  const stale=()=>Error('Native export differs from the frozen journey. Recompile into a new directory.');
  if(!lstatSync(directory).isDirectory()||readdirSync(directory).length!==Object.keys(files).length)throw stale();
  for(const [name,source] of Object.entries(files)){
    const fd=openSync(join(directory,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const stat=fstatSync(fd);
      if(!stat.isFile()||stat.nlink!==1||stat.size!==Buffer.byteLength(source))throw stale();
      const bytes=Buffer.alloc(stat.size);
      for(let offset=0;offset<bytes.length;){
        const size=readSync(fd,bytes,offset,bytes.length-offset,null);
        if(!size)throw stale();
        offset+=size;
      }
      if(fstatSync(fd).ctimeMs!==stat.ctimeMs||!bytes.equals(Buffer.from(source)))throw stale();
      files[name]=bytes.toString('utf8');
    }finally{closeSync(fd);}
  }
  return {executor,files};
}
