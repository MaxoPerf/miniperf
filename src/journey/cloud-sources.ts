import {cloudSourceList} from '../schemas/mcp-cloud.js';
import {cloudProjectDestination,readSourceRevisions,type CloudScope} from './cloud.js';

type ProjectScope=Omit<CloudScope,'name'>;

/** A restore creates a new sequence for the same digest. Keep every occurrence in server order. */
export async function cloudSources(scope:ProjectScope,signal?:AbortSignal){
  const result=cloudSourceList.safeParse(await readSourceRevisions(scope,signal));
  if(!result.success)throw Error('Invalid cloud source history. Check the destination and MaxoPerf API version.');
  return result.data;
}

export async function showSources(scope:ProjectScope,json:boolean){
  const destination=cloudProjectDestination(scope);
  const {sources}=await cloudSources(scope);
  if(json)console.log(JSON.stringify({schemaVersion:'1.0.0',action:'sources',startsTest:false,destination,sources}));
  else {
    console.log(destination.origin+' · '+destination.account+'/'+destination.project);
    if(!sources.length)console.log('No source revisions found.');
    for(const {name,sequence,revision,createdAt} of sources)
      console.log(createdAt+' · '+name+' · sequence '+sequence+' · '+revision);
  }
  return 0;
}
