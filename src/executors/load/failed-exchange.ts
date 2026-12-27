import type { LifecycleContext } from '@maxoperf/miniperf-sdk';
import type { SampleKind } from '../../results.js';
import { errorSignature, reasonPhrase, stableLabelCatalogId } from '../../error-identity.js';

export interface CapturedExchange {
  timestamp:number;
  duration:number|null;
  label:string;
  sampleKind?:SampleKind;
  stepLabel?:string;
  code:string;
  message:string;
  method:string;
  url:string|null;
  requestHeaders:Record<string,string>;
  responseHeaders:Record<string,string>;
  requestBody:string|Buffer|null;
  requestBodyBytes?:number;
  responseBody:string|Buffer|null;
  responseBodyBytes?:number;
  source:string;
  status:number|null;
}
export interface ExchangeScope { scenarioId:string; scenarioRef?:string; executor:string }

function side(headers:Record<string,string>, body:string|Buffer|null, bytes?:number) {
  const contentType=Object.entries(headers).find(([key])=>key.toLowerCase()==='content-type')?.[1];
  return {headers,body,original_bytes:bytes,body_content_type:contentType ?? null,
    body_availability:body===null ? 'unavailable' : body.length ? 'captured' : 'known_empty'};
}

export async function emitFailedExchange(context:LifecycleContext, scope:ExchangeScope, data:CapturedExchange):Promise<void> {
  const label=data.label.trim()==='ALL' ? 'COMBINED' : data.label.trim();
  await context.emit({kind:'failed-exchange',timestamp:data.timestamp,evidence:{
    scenario_id:scope.scenarioId,scenario_ref:scope.scenarioRef ?? scope.scenarioId,executor:scope.executor,
    label_id:stableLabelCatalogId(label || 'ERROR'),sample_label:label,timestamp:data.timestamp,duration_ms:data.duration,
    ...(data.sampleKind !== undefined && {sample_kind:data.sampleKind}),
    ...(data.stepLabel !== undefined && {step_label:data.stepLabel}),
    response_code:data.code,response_message:reasonPhrase(data.code,data.message),error_key:errorSignature(data.code,reasonPhrase(data.code,data.message)),capture_source:data.source,
    request:{method:data.method,url:data.url,...side(data.requestHeaders,data.requestBody,data.requestBodyBytes)},
    response:{status:data.status,...side(data.responseHeaders,data.responseBody,data.responseBodyBytes)},
  }});
}
