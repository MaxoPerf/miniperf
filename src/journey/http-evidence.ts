import { STATUS_CODES } from 'node:http';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createEvidenceStore,redactEvidenceText } from '../evidence.js';
import { stableLabelCatalogId,errorSignature,reasonPhrase } from '../error-identity.js';
import { redactResultText } from '../ldjson.js';
import type { SampleObservation } from '../results.js';
import { parseStrictJson } from './strict-json.js';

const omitted='[REDACTED: journey response body]';

// Never copy arbitrary wire strings, field names, URLs or header values to the
// publication queue. Even a public-looking value can echo an earlier request.
function responsePreview(status:number,type:string|null,text:string):string {
  if(!text)return '';
  if(text.length>32768||Buffer.byteLength(text)>32768)return omitted;
  const mime=type?.split(';',1)[0].trim().toLowerCase();
  const phrase=status>=400 ? STATUS_CODES[status] : undefined;
  if(mime==='text/plain'&&phrase&&text===phrase)return phrase;
  if(!mime||!/^application\/(?:[\w.-]+\+)?json$/.test(mime))return omitted;
  try {
    const data=parseStrictJson(text);
    if(!data||typeof data!=='object'||Array.isArray(data))return omitted;
    const values=data as Record<string,unknown>;
    const safe:Record<string,string|number|boolean>={};
    if(values.status===status)safe.status=status;
    if(typeof values.retryable==='boolean')safe.retryable=values.retryable;
    if(phrase&&values.error===phrase)safe.error=phrase;
    const kept=Object.keys(safe).length;
    if(!kept)return omitted;
    if(kept<Object.keys(values).length)safe.redacted=omitted;
    return JSON.stringify(safe);
  } catch {return omitted;}
}

export function failurePreview(method:string,hasRequestBody:boolean,status:number|null,type:string|null,text:string){
  return {
    method:/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method)?method:'OTHER',
    request:hasRequestBody?'[REDACTED: journey request body]':'',
    status,response:status===null?'':responsePreview(status,type,text),
  };
}
export type FailurePreview=ReturnType<typeof failurePreview>;

export function safeJourneyLabel(value:unknown){
  return typeof value==='string' && value!=='' && value.trim()===value && !/[\p{Cc}]/u.test(value) &&
    redactEvidenceText(value)===value && redactResultText(value)===value;
}

export function journeyEvidence(directory:string,runnerId:string) {
  const store=createEvidenceStore({path:join(directory,'maxoperf-error-bodies.'+randomUUID()+'.json'),
    runnerId,enabled:true,publishIntervalMs:10000});
  return {
    record(sample:SampleObservation,preview:FailurePreview){
      const noResponse=preview.status===null;
      if(sample.sampleKind!=='request'||!sample.error||(noResponse?sample.responseCode!==undefined:sample.responseCode!==String(preview.status)))return;
      const label=sample.label==='ALL'?'COMBINED':sample.label;
      const {code}=sample.error, message=reasonPhrase(code,sample.error.message);
      // Byte counts describe the retained redacted representation only.
      store.record({
        scenario_id:sample.scenarioId,scenario_ref:sample.scenarioRef!,executor:sample.executor,
        sample_kind:'request',step_label:sample.stepLabel,label_id:stableLabelCatalogId(label),sample_label:label,
        timestamp:sample.timestampMs,duration_ms:sample.elapsedMs,response_code:code,response_message:message,
        error_key:errorSignature(code,message),capture_source:'journey-http',
        request:{method:preview.method,url:null,body:preview.request},
        response:noResponse?{status:null,body:null,body_availability:'unavailable'}:{status:preview.status,body:preview.response},
      });
    },
    finish:()=>store.finish(),
  };
}
