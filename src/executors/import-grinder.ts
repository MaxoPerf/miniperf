import type {SampleEvent} from '@maxoperf/miniperf-sdk';
import {redactEvidenceText} from '../evidence.js';
import {redactResultText} from '../ldjson.js';

const start='Start time (ms since Epoch)';
const required=['Test',start,'Test time','Errors'];

// The Grinder writes one comma-separated statistics vector per measurement.
// Decode one bounded record at a time, never copy a full log into strings.
function* records(data:Buffer){
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  for(let offset=0;offset<data.length;){
    const end=data.indexOf(10,offset);
    if(end<0)throw Error('Incomplete Grinder data row');
    if(end-offset>65536)throw Error('Grinder data row exceeds 64 KiB');
    let line:string;
    try {line=decoder.decode(data.subarray(offset,end));}
    catch {throw Error('Invalid Grinder data encoding');}
    if(!offset)line=line.replace(/^\ufeff/,'');
    offset=end+1;
    line=line.replace(/\r$/,'');
    if(!line)continue;
    if(/[\x00-\x08\x0a-\x1f\x7f-\x9f\ufeff]/.test(line))throw Error('Invalid Grinder data row');
    yield line.split(',').map(field=>field.trim());
  }
}

function integer(field:string):number {
  if(!/^\d+$/.test(field)||!Number.isSafeInteger(Number(field)))throw Error('Invalid Grinder data value');
  return Number(field);
}

/** A live worker can have a header-only shard. Its sibling worker log,
 * when present, supplies display labels absent from the raw data. */
export function* grinderSamples(data:Buffer,scenarioId:string,scenarioRef?:string,
  names?:ReadonlyMap<number,string>):Iterable<SampleEvent>{
  const rows=records(data);
  const header=rows.next().value;
  if(!header||header.includes('')||new Set(header).size!==header.length||
     required.some(key=>!header.includes(key)))throw Error('Invalid Grinder data header');
  const columns=new Map(header.map((key,index)=>[key,index]));
  for(const fields of rows){
    if(fields.length!==header.length)throw Error('Invalid Grinder data row');
    const optional=(key:string)=>{
      const index=columns.get(key);
      return index===undefined?undefined:integer(fields[index]);
    };
    const number=optional('Test')!,timestamp=optional(start)!,errors=optional('Errors')!;
    const time=fields[columns.get('Test time')!],elapsedMs=Number(time);
    if(timestamp>8640000000000000||!/^\d+(?:\.\d+)?$/.test(time)||elapsedMs>Number.MAX_SAFE_INTEGER)
      throw Error('Invalid Grinder data timing');
    const thread=optional('Thread'),run=optional('Run');
    const status=optional('HTTP response code'),bytes=optional('HTTP response length');
    const httpErrors=optional('HTTP response errors');
    const latencyMs=optional('Time to first byte'),connectMs=optional('Time to establish connection');
    const connections=optional('New connections'),dnsMs=optional('Time to resolve host');
    if(status&&(status<100||status>599))throw Error('Invalid Grinder HTTP status');
    const name=names?.get(number);
    const label=name?redactEvidenceText(redactResultText(name)).replace(/[\x00-\x1f\x7f-\x9f]/g,' '):'Test '+number;
    // The HTTP plugin writes zeros for *all* its columns on unrelated Jython
    // tests. A zero status provides no evidence of an HTTP measurement.
    const base={
      timestamp,timestampMs:timestamp,scenarioId,...(scenarioRef!==undefined&&{scenarioRef}),
      executor:'grinder',label,labelAvailability:name?'available':'unavailable',sampleKind:'transaction',
      elapsedMs,evidenceAvailability:'unavailable',grinderTest:number,
      ...(thread!==undefined&&{grinderThread:thread}),...(run!==undefined&&{grinderRun:run}),
      ...(status?{responseCode:String(status),...(bytes!==undefined&&{bytes}),
        ...(latencyMs!==undefined&&{latencyMs}),
        ...(connections!==undefined&&{grinderNewConnections:connections}),
        ...(dnsMs!==undefined&&connections!==0&&{grinderDnsMs:dnsMs}),
        ...(connectMs!==undefined&&connections!==0&&{connectMs})}:{}),
    };
    // HTTP plugin counters are independent of instrumented test Errors.
    // A nonzero Errors count alone cannot identify an assertion or status.
    if(httpErrors&&status&&status>=400){
      yield {...base,kind:'observation',outcome:'failed_error_code',error:{code:String(status),message:'HTTP '+status}};
    }else if(errors||httpErrors){
      yield {...base,kind:'replay-unclassified',failureObserved:true,outcomeAvailability:'unavailable'};
    }else yield {...base,kind:'observation',outcome:'passed'};
  }
}

export function* importGrinder(data:Buffer,scenarioId:string,scenarioRef?:string):Iterable<SampleEvent>{
  let seen=false;
  for(const sample of grinderSamples(data,scenarioId,scenarioRef)){
    seen=true;
    yield sample;
  }
  if(!seen)throw Error('Grinder log contains no instrumented test data');
}
