import {z} from 'zod';
import {cloudCompileSelection} from '../schemas/mcp-cloud.js';
import {cloudDestination,cloudTarget,type CloudScope} from './cloud.js';

const receipt=z.discriminatedUnion('state',[
  z.strictObject({state:z.literal('ready'),name:cloudCompileSelection.shape.output,revision:cloudCompileSelection.shape.revision}),
  z.strictObject({state:z.literal('pending')}),
  z.strictObject({state:z.literal('missing')}),
  z.strictObject({state:z.literal('failed'),reason:z.enum(['compile_failed','compile_timeout'])})
]);

/** Generation creates an inert copy. Only a separate registration and launch can start load. */
export async function cloudCompile(scope:CloudScope,selection:z.infer<typeof cloudCompileSelection>,
  mode:'preview'|'apply'|'status',signal?:AbortSignal) {
  const destination=cloudDestination(scope);
  const parsed=cloudCompileSelection.safeParse(selection);
  if(!parsed.success)throw Error('Supply --revision SHA256, --test tst-ID, --output NEW_NAME, --max-calls 0–100 and --key REQUEST_ID (8–128 letters, digits, underscores or dashes).');
  const {revision,testId,output,maxCalls,key}=parsed.data;
  if(output===destination.name)throw Error('Choose a separate --output name for the compiled project.');
  if(signal?.aborted)throw Error('Compilation request cancelled.');
  const apply=mode==='apply';
  const review={destination,sourceRevision:revision,testId,output,maxCalls,key,startsTest:false as const,apply};
  if(mode==='preview')return {...review,state:'preview' as const};
  if(!apply&&mode!=='status')throw Error('Invalid compilation operation.');
  const cloud=cloudTarget(scope,signal);
  const result=receipt.safeParse(await cloud.submit(apply?'compilations':'compilation-receipts',key,{
    name:destination.name,revision,testId,output,maxCalls,...(apply&&{authorizeGeneration:true})
  }));
  if(!result.success||apply&&result.data.state==='missing'||
    result.data.state==='ready'&&(result.data.name!==output||result.data.revision===revision))
    throw Error('Invalid compilation receipt. Check cloud compile-status with the same destination, inputs and key before retrying.');
  return {...review,...result.data};
}

export function showCompilation(action:'compile'|'compile-status',result:Awaited<ReturnType<typeof cloudCompile>>,json:boolean) {
  if(json)console.log(JSON.stringify({schemaVersion:'1.0.0',action,...result}));
  else {
    const {origin,account,project,name}=result.destination;
    console.log(origin+' · '+account+'/'+project+'/'+name+' · '+result.sourceRevision);
    console.log('Test '+result.testId+' · output '+result.output+' · up to '+result.maxCalls+' compiler calls · key '+result.key);
    switch(result.state){
      case 'preview':
        console.log('Offline preview. Generation can send instructions to AI and incur charges.');
        console.log('To create a separate copy, repeat with --apply --authorize-generation.');
        break;
      case 'ready':
        console.log('Ready · '+result.name+' · '+result.revision);
        break;
      case 'failed':
        console.log('Compilation failed · '+result.reason);
        break;
      case 'pending':
      case 'missing':
        console.log(result.state==='pending'?'Compilation pending.':'Compilation receipt missing.');
        console.log('Check cloud compile-status with the same destination, inputs and key.');
    }
    console.log('No test started.');
  }
  return result.state==='failed'?1:0;
}
