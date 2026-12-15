import type {InferenceEvent, InferenceFailureCode, InferenceOperation, InferenceRequest} from '@maxoperf/miniperf-sdk';
import {providerEndpoint} from '../assistant/provider.js';

const string = {type:'string'};
const operations = {author:true, diagnose:true, explain:true, compile:true, runtime:true} satisfies Record<InferenceOperation,true>;
const initialOperations = ['author','diagnose','explain'];
const codes = {incompatible_version:true, invalid_request:true, unsupported_operation:true, unauthorized:true,
  refused:true, rate_limited:true, unavailable:true, timeout:true, cancelled:true, limit_exceeded:true,
  invalid_response:true} satisfies Record<InferenceFailureCode,true>;

function object(properties:Record<string,unknown>) {
  return {type:'object',properties,required:Object.keys(properties),additionalProperties:true};
}
const events = {
  text:object({type:{const:'text'},text:string}),
  'tool-proposal':object({type:{const:'tool-proposal'},name:{type:'string',pattern:'^[a-z][a-z0-9._:-]{0,127}$'},
    arguments:{type:'object',additionalProperties:true}}),
  complete:object({type:{const:'complete'}}),
} satisfies Record<InferenceEvent['type'],unknown>;

const request = (names:string[], extra:Record<string,unknown>={}) => {
  const shape = object({version:{const:'1.0'},operation:{enum:names},mode:{enum:['local','byo']},
    endpoint:{type:'string',minLength:1},model:{type:'string',minLength:1,maxLength:200},prompt:{type:'string',minLength:1},context:string});
  return {...shape, properties:{...shape.properties, ...extra}};
};

export const inferenceSchemas = [
  {id:'inference-request',producers:['assistant host'],consumers:['inference provider plugins'],
    changes:'Initial reviewed inference request. SDK version 1.0 uses a combined 64 KiB UTF-8 prompt and context budget.',
    shape:request(initialOperations)},
  {id:'inference-request',version:'1.1.0' as const,producers:['assistant host','journey host'],consumers:['inference provider plugins'],
    changes:'Add compile and runtime operations for journeys and an optional masked viewport image. Providers receive only declared operations.',
    shape:request(Object.keys(operations),{image:{type:'string','x-since':'1.1.0'}})},
  {id:'inference-event',producers:['inference provider plugins'],consumers:['assistant host'],
    changes:'Initial SDK text, tool proposal and completion events. The enclosing request selects the version.',
    shape:{oneOf:Object.values(events)}},
  {id:'inference-failure',producers:['inference provider plugins','assistant host'],consumers:['inference SDK callers'],
    changes:'Initial enumerable code of a serialized SDK InferenceFailure.',
    shape:object({code:{enum:Object.keys(codes)}})},
];

export function inferenceRequestErrors(request:InferenceRequest):string[] {
  try {providerEndpoint(request);} catch {return ['Invalid endpoint for inference mode'];}
  if (request.model.length>200 || Buffer.byteLength(request.prompt)+Buffer.byteLength(request.context)>65536) return ['Inference request exceeds SDK input limits'];
  return [];
}

export function inferenceEventErrors(event:InferenceEvent):string[] {
  if (event.type==='text' && Buffer.byteLength(event.text)>65536) return ['Inference text exceeds 64 KiB'];
  if (event.type==='tool-proposal' && Buffer.byteLength(JSON.stringify(event.arguments))>8192) return ['Inference proposal arguments exceed 8 KiB'];
  return [];
}
