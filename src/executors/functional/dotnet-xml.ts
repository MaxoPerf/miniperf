import {XMLParser,XMLValidator} from 'fast-xml-parser';
import {z} from 'zod';
import {MissingReportTime,type FunctionalCase} from './readers.js';

const array=(x:any):any[]=>x===undefined?[]:Array.isArray(x)?x:[x];
const zoned=z.iso.datetime({offset:true});
const assertion=/(?:AssertionError|assertion|\bassert\b|\bassert\.|Xunit\.Sdk\.\w*Exception|NUnit\.Framework\.Assert)/i;

function observed(value:unknown){
  // NUnit writes "2026-12-11 01:00:59Z"; accept that spelling of an ISO time.
  const text=typeof value==='string'?value.trim().replace(/^(\d{4}-\d{2}-\d{2}) /,'$1T'):'';
  const parsed=zoned.safeParse(text);
  const time=parsed.success?Date.parse(parsed.data):NaN;
  if(!Number.isFinite(time)||time<0)throw new MissingReportTime();
  return time;
}
function seconds(value:unknown){
  if(value===undefined)return null;
  if(typeof value!=='string'||!/^\d+(?:\.\d+)?$/.test(value.trim()))throw Error('Invalid duration');
  const ms=Number(value)*1000;
  if(!Number.isFinite(ms)||ms>Number.MAX_SAFE_INTEGER)throw Error('Invalid duration');
  return ms;
}
function parse(text:string,root:string){
  if(/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text))throw Error('Unsupported XML declarations');
  if(XMLValidator.validate(text)!==true)throw Error('Invalid XML');
  const tree=new XMLParser({ignoreAttributes:false,htmlEntities:true,attributeNamePrefix:'@_',parseAttributeValue:false,parseTagValue:false,
    isArray:name=>['test-suite','test-case','assembly','collection','test'].includes(name)}).parse(text)?.[root];
  if(!tree)throw Error('Missing '+root);
  return tree;
}
const body=(value:unknown)=>typeof value==='string'?value:typeof value==='object'&&value!==null&&typeof (value as any)['#text']==='string'?(value as any)['#text']:undefined;

function* nunitCases(node:any):Iterable<any>{
  for(const item of array(node?.['test-case']))yield item;
  for(const suite of array(node?.['test-suite']))yield* nunitCases(suite);
}
/** NUnit 3 `test-run` XML. Every case needs a zoned start time. */
export function readNunitCases(text:string):FunctionalCase[]{
  const run=parse(text,'test-run');
  const rows=[...nunitCases(run)];
  if(!rows.length)throw Error('No NUnit cases');
  return rows.map(item=>{
    const label=item['@_fullname']??item['@_name'];
    if(typeof label!=='string'||!label.trim())throw Error('Invalid NUnit case');
    const raw=item['@_result'];
    const status=raw==='Passed'?'passed':raw==='Skipped'||raw==='Ignored'?'skipped':raw==='Failed'?'failed':'broken';
    const message=body(item.failure?.message)??body(item.reason?.message);
    const trace=body(item.failure?.['stack-trace']);
    return {label,status,timestampSource:'case' as const,timestampMs:observed(item['@_start-time']),elapsedMs:seconds(item['@_duration']),
      ...(message&&{message}),...(trace&&{stacktrace:trace}),
      ...(status==='failed'?{failureKind:assertion.test(JSON.stringify([message,trace]))?'assertion' as const:'unknown' as const}:status==='broken'?{failureKind:'unknown' as const}:{})};
  });
}
/** xUnit.net v2 `assemblies` XML. A case has no start time of its own, so it carries its assembly's. */
export function readXunitCases(text:string):FunctionalCase[]{
  const root=parse(text,'assemblies');
  const out:FunctionalCase[]=[];
  for(const assembly of array(root.assembly)){
    const date=assembly['@_run-date'],time=assembly['@_run-time'];
    const start=assembly['@_timestamp']!==undefined?observed(assembly['@_timestamp']):observed(typeof date==='string'&&typeof time==='string'?date+'T'+time:undefined);
    for(const collection of array(assembly.collection))for(const item of array(collection.test)){
      const label=item['@_name'];
      if(typeof label!=='string'||!label.trim())throw Error('Invalid xUnit case');
      const raw=item['@_result'];
      const status=raw==='Pass'?'passed':raw==='Skip'?'skipped':raw==='Fail'?'failed':'broken';
      const message=body(item.failure?.message)??body(item.reason);
      const trace=body(item.failure?.['stack-trace']);
      out.push({label,status,timestampSource:'suite' as const,timestampMs:start,elapsedMs:seconds(item['@_time']),
        ...(message&&{message}),...(trace&&{stacktrace:trace}),
        ...(status==='failed'?{failureKind:assertion.test(JSON.stringify([item.failure?.['@_exception-type'],message,trace]))?'assertion' as const:'unknown' as const}:status==='broken'?{failureKind:'unknown' as const}:{})});
    }
  }
  if(!out.length)throw Error('No xUnit cases');
  return out;
}
