import {stripVTControlCharacters} from 'node:util';
import type {SampleEvent} from '@maxoperf/miniperf-sdk';
import {redactEvidenceText} from '../evidence.js';
import {redactResultText} from '../ldjson.js';
import {readNunitCases,readXunitCases} from './functional/dotnet-xml.js';
import {caseEvents,MissingReportTime,readJUnitCases,readPlaywrightCases,readTrxCases} from './functional/readers.js';

const safe=(text:string)=>redactResultText(redactEvidenceText(stripVTControlCharacters(text)))
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g,' ');

export function* importFunctional(data:Buffer,scenarioId:string,scenarioRef:string|undefined,
    format:'junit-xml'|'playwright-json'|'trx'|'nunit-xml'|'xunit-xml'):Iterable<SampleEvent>{
  const name={'junit-xml':'JUnit XML','playwright-json':'Playwright JSON',trx:'TRX','nunit-xml':'NUnit XML','xunit-xml':'xUnit XML'}[format];
  if(data.length>16*1024*1024)throw Error(name+' report exceeds 16 MiB');
  const identity={scenarioId,...(scenarioRef!==undefined&&{scenarioRef}),executor:format==='playwright-json'?'playwright':'external-results-loader'};
  let cases;
  try{
    const text=new TextDecoder('utf-8',{fatal:true}).decode(data);
    switch(format){
      case 'junit-xml': cases=readJUnitCases(text,undefined,true);break;
      case 'playwright-json': cases=readPlaywrightCases(text,undefined,true).cases;break;
      case 'trx': cases=readTrxCases(text,true);break;
      case 'nunit-xml': cases=readNunitCases(text);break;
      case 'xunit-xml': cases=readXunitCases(text);break;
      default: throw Error();
    }
    if(!cases.length)throw Error();
    // Sanitize before caseEvents copies fields into labels, assertions and errors.
    // Never open paths named by an imported attachment.
    for(const item of cases){
      item.label=safe(item.label);
      if(!item.label.trim())throw Error();
      if(item.caseName!==undefined)item.caseName=safe(item.caseName);
      if(item.stacktrace!==undefined)item.stacktrace=safe(item.stacktrace);
      if(item.message!==undefined)item.message=safe(item.message);
      for(const step of item.steps??[])step.label=safe(step.label);
    }
  }catch(error){
    if(error instanceof MissingReportTime)throw Error(name+' requires an ISO timestamp with a time zone'+(format==='junit-xml'||format==='xunit-xml'?' on each case or its enclosing suite':' on each result'));
    throw Error('Invalid or incomplete '+name+' report');
  }
  for(const item of cases)for(const event of caseEvents([item],identity))
    yield {...event,timestampSource:item.timestampSource,evidenceAvailability:'unavailable'};
}
