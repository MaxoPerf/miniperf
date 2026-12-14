import {randomUUID} from 'node:crypto';
import {setImmediate as tick} from 'node:timers/promises';
import {parseStrictJson} from '../journey/strict-json.js';
import {isObject} from '../plan.js';
import {inferVersion,validate} from '../schemas/index.js';
import {LocustWorkers} from './load/locust-workers.js';

export const workerLimits=Object.freeze({
  maxBytes:64*1024*1024, maxLineBytes:8*1024*1024, maxRows:100000,
});

/** A master writes deltas, including late updates to already reported seconds.
 * Validate the complete input before making any row available to the caller. */
export async function readLocustWorkers(
  data:Buffer,scenarioId:string,scenarioRef?:string,signal:AbortSignal=new AbortController().signal,
){
  signal.throwIfAborted();
  if(!Buffer.isBuffer(data)||!data.length||data.length>workerLimits.maxBytes||!scenarioId)
    throw Error('Expected completed Locust worker statistics of at most 64 MiB and a scenario ID');
  const workers=new LocustWorkers(randomUUID());
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let line=0, count=0, checkpoint=0;
  for(let offset=0;offset<data.length;){
    const lf=data.indexOf(10,offset);
    const bytes=data.subarray(offset,lf<0?data.length:lf);
    offset+=bytes.length+1;
    line++;
    if(line%256===0||offset-checkpoint>=256*1024){
      await tick(undefined,{signal});
      checkpoint=offset;
    }
    if(bytes.length>workerLimits.maxLineBytes)throw Error('Locust worker record exceeds 8 MiB on line '+line);
    try{
      const text=decoder.decode(bytes);
      if(!text.trim())continue;
      const report=parseStrictJson(text);
      if(!isObject(report))throw Error();
      count+=workers.add(report);
      if(!Number.isSafeInteger(count))throw Error();
    }catch{
      throw Error('Invalid Locust worker statistics on line '+line);
    }
  }
  if(!count)throw Error('Locust worker report contains no requests');
  const rows=[];
  let size=0;
  for(const event of workers.finish(scenarioId,scenarioRef??scenarioId)){
    if(rows.length%256===0)await tick(undefined,{signal});
    size+=Buffer.byteLength(JSON.stringify(event.row));
    if(size>workerLimits.maxBytes||rows.length>=workerLimits.maxRows)
      throw Error('Locust worker results exceed 100000 rows or 64 MiB');
    const schema=event.kind==='replay-aggregate'?'scenario-kpi':'scenario-error';
    if(validate(schema,inferVersion(schema,event.row),event.row).length)throw Error('Invalid aggregate Locust result');
    rows.push({...event,executor:'external-results-loader',sourceExecutor:'locust',evidenceAvailability:'unavailable'});
  }
  return rows;
}
