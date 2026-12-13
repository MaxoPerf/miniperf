import type {SampleEvent} from '@maxoperf/miniperf-sdk';
import {redactEvidenceText} from '../evidence.js';

const guide='Run siege -C to view the current settings in that file';
const plain=(line:string)=>line.replace(/^\x1b\[[0-9;]*m/,'').replace(/\x1b\[[0-9;]*m$/,'');

// The first run of the Siege configuration helper can write two lines before
// the CSV. Live runs know HOME. Archived files can come from another machine.
function notice(line:string,home:string|undefined|null){
  return home===null ? /^New configuration template added to \/[^\x00-\x1f]*\/\.siege$/.test(line)
    : !!home&&line==='New configuration template added to '+home+'/.siege';
}

export function siegeReportLines(output:string,home:string|undefined):string[]{
  const lines=output.split(/\r?\n/).map(plain);
  return notice(lines[0],home)&&lines[1]===guide?lines.slice(2):lines;
}

function* lines(data:Buffer,home:string|undefined|null){
  const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
  let pending=false;
  for(let offset=0;offset<data.length;){
    const lf=data.indexOf(10,offset),end=lf<0?data.length:lf;
    if(end-offset>65536)throw Error('Siege CSV record exceeds 64 KiB');
    let line:string;
    try {line=decoder.decode(data.subarray(offset,end)).replace(/\r$/,'');}
    catch {throw Error('Invalid Siege CSV encoding');}
    const first=!offset;
    offset=end+1;
    if(first)line=line.replace(/^\ufeff/,'');
    line=plain(line);
    if(/[\x00-\x1f\x7f-\x9f\ufeff]/.test(line))throw Error('Invalid Siege CSV control character');
    if(first&&notice(line,home)){
      pending=true;
      continue;
    }
    if(pending){
      if(line!==guide)throw Error('Invalid Siege configuration notice');
      pending=false;
      continue;
    }
    if(line.trim())yield line;
  }
  if(pending)throw Error('Incomplete Siege configuration notice');
}

function label(target:string){
  if(target.length>8192||/[\s\\]/.test(target))throw Error('Invalid Siege CSV URL');
  if(target.startsWith('/')&&!target.startsWith('//'))return redactEvidenceText(target.split(/[?#]/,1)[0]);
  if(!/^https?:\/\/[^/]/i.test(target)||!URL.canParse(target))throw Error('Invalid Siege CSV URL');
  const url=new URL(target);
  return redactEvidenceText(url.origin+url.pathname);
}

// Siege 4.1.6 does not quote commas in URLs. Match the fixed suffix from
// the right. The optional prefix and display ID do not supply concurrency.
const record=/^(?:\[[a-zA-Z]{3}, (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\] )? *(?:(\d+),)?HTTP\/1\.[01],([1-5]\d\d), *(\d+)\.(\d\d), *(\d+),(.+),(\d+),(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) *$/;

/** The native CSV has no time zone. MiniPerf runs Siege in UTC, and imports
 * require the same convention. Never substitute a file or wall-clock time. */
export function* siegeSamples(data:Buffer,scenarioId:string,scenarioRef:string|undefined,
  home:string|undefined|null):Iterable<SampleEvent>{
  for(const line of lines(data,home)){
    const match=record.exec(line);
    if(!match)throw Error('Expected timestamped Siege verbose CSV');
    const [,prefix,displayId,status,seconds,fraction,size,target,index,date]=match;
    const iso=date.replace(' ','T')+'.000Z';
    const timestamp=Date.parse(iso);
    if((prefix&&prefix!==date)||!Number.isFinite(timestamp)||timestamp<0||new Date(timestamp).toISOString()!==iso)
      throw Error('Invalid Siege UTC timestamp');
    const elapsedMs=Number(seconds)*1000+Number(fraction)*10,bytes=Number(size);
    if(!Number.isSafeInteger(elapsedMs)||!Number.isSafeInteger(bytes)||!Number.isSafeInteger(Number(index))||
       (displayId!==undefined&&!Number.isSafeInteger(Number(displayId))))throw Error('Invalid Siege CSV measurement');
    const failed=Number(status)>=400;
    yield {
      kind:'observation',timestamp,timestampMs:timestamp,scenarioId,...(scenarioRef!==undefined&&{scenarioRef}),
      executor:'siege',label:label(target),sampleKind:'transaction',responseCode:status,
      elapsedMs,bytes,timingResolutionMs:10,evidenceAvailability:'unavailable',
      outcome:failed?'failed_error_code':'passed',...(failed&&{error:{code:status,message:'HTTP '+status}}),
    };
  }
}

export function* importSiege(data:Buffer,scenarioId:string,scenarioRef?:string):Iterable<SampleEvent>{
  let seen=false;
  for(const sample of siegeSamples(data,scenarioId,scenarioRef,null)){
    seen=true;
    yield sample;
  }
  if(!seen)throw Error('Siege CSV contains no request measurements');
}
