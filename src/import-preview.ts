import {lstat,readFile} from 'node:fs/promises';
import {validate} from './schemas/index.js';
import {nativeReportFormats,selectFormatVersion,type NativeReportFormat} from './executors/import-snapshot.js';
import {hostPart,type ReportReader} from './builtin-hosts.js';

/** Read one completed report offline and summarize what an import would record. Nothing is written or run. */
export async function previewImport(file:string,format:string,version?:string|number){
  if(!(nativeReportFormats as readonly string[]).includes(format))
    throw Error('Choose one of: '+nativeReportFormats.join(', '));
  selectFormatVersion(format,version);
  const stat=await lstat(file);
  if(!stat.isFile()||!stat.size||stat.size>16*1024*1024)throw Error('Expected a nonempty file of at most 16 MiB');
  const outcomes:Record<string,number>={};
  let events=0,first=Infinity,last=-Infinity,samples=0;
  const read=await hostPart<Promise<ReportReader>>('readers',format as NativeReportFormat);
  for(const event of read(await readFile(file),'preview')){
    events++;
    first=Math.min(first,event.timestamp);last=Math.max(last,event.timestamp);
    const row=(event as {row?:{count?:number;outcome?:string;sample_kind?:string}}).row;
    if(event.kind==='replay-aggregate'&&row&&typeof row.count==='number'&&typeof row.outcome==='string'){
      if(row.sample_kind==='transaction'||row.sample_kind===undefined){samples+=row.count;outcomes[row.outcome]=(outcomes[row.outcome]??0)+row.count;}
    }else if(event.kind==='observation'&&event.sampleKind==='transaction'&&typeof event.outcome==='string'){
      samples++;outcomes[event.outcome]=(outcomes[event.outcome]??0)+1;
    }
  }
  if(!events)throw Error('No measurements found');
  const summary={format,version:version===undefined?1:Number(version),events,transactions:samples,outcomes,
    ...(Number.isFinite(first)&&{firstMs:first,lastMs:last})};
  const errors=validate('import-preview','1.0.0',summary);
  if(errors.length)throw Error('Import summary violates the published schema: '+errors[0]);
  return summary;
}
