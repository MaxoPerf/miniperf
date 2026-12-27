// What a question of the database sees of a visit: the steps before it and the step it is about, as the compiler gets them.
import {dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=join(dirname(fileURLToPath(import.meta.url)),'..'),dist=path=>import(pathToFileURL(join(root,'dist/journey',path)));
const origin='https://shop.example';
export const stepKinds=['request','plugin','websocket','grpc','page'];
const verbs=['get','post','put','patch','delete'],earlierKinds=[...verbs,'websocket','grpc','call','page'];
export const lookKinds=['dom','call','probe'];

const bodyOf=item=>item.json!==undefined?JSON.stringify(item.json):item.text??'';
/** The kind of step right before the question: only the kind decides which rules fit. */
export const stepOf=record=>record.step??(record.on?.[0]?.html!==undefined?'page':'request');
/** The rule family of a WebSocket or gRPC step. The rule is then of version 3. */
export const family=record=>['websocket','grpc'].includes(stepOf(record))?stepOf(record):undefined;
/** rule/http, rule/browser, rule/protocol (WebSocket, gRPC, plugin) and live. */
export const category=record=>record.mode==='runtime'?'live':['websocket','grpc','plugin'].includes(stepOf(record))?'rule/protocol':
  stepOf(record)==='page'?'rule/browser':'rule/http';
/** How many calls the answer needs and whether it needs a look. */
export const needs=record=>[record.on.some(seen=>seen.before?.length)&&'calls',record.on.some(seen=>seen.look)&&'look'].filter(Boolean);

export const earlierKind=item=>earlierKinds.find(kind=>item?.[kind]!==undefined);
/** One earlier step of a visit, as written in a record. */
export function earlier(item,index){
  const kind=earlierKind(item),path='steps['+index+']';
  if(verbs.includes(kind))return {path,protocol:'http',request:{method:kind.toUpperCase(),url:origin+item[kind]},response:{status:item.status??200,body:bodyOf(item)}};
  if(kind==='websocket')return {path,protocol:'websocket',request:{url:item.websocket},response:{status:item.closeCode??1000,body:JSON.stringify(item.messages??[])}};
  if(kind==='grpc')return {path,protocol:'grpc',request:{url:item.grpc},response:{status:item.status??0,body:item.messages?JSON.stringify(item.messages):bodyOf(item)}};
  if(kind==='call')return {path,protocol:'plugin',request:{url:item.call},response:{body:bodyOf(item)}};
  return {path,protocol:'browser',page:{after:{url:origin+item.page,title:item.title??'',text:item.text??'',elements:item.elements??[]}}};
}

/** The content of an entry of `on` that the compiler sees: all of it, or the part before a look. */
export const visible=(seen,looked)=>!looked&&seen.shown?{...seen.shown,answer:seen.answer}:seen;

/** The reply of a WebSocket or gRPC entry as a rule reads it. */
export async function replyOf(record,seen){
  const {replyOf}=await dist('question-evidence.js'),kind=family(record);
  return replyOf(kind,kind==='websocket'?seen.closeCode??1000:seen.status??0,JSON.stringify(seen.messages??[]));
}

/** The entry that the question is about. `read` is the reader of the runner for a page. */
async function marked(record,seen,looked,read,index){
  const step=stepOf(record),content=visible(seen,looked),path='steps['+index+']',cut=content!==seen?{cut:true}:{};
  if(step==='page'){
    const {body,elements}=await read.sample(content);
    return {path,protocol:'browser',marked:true,...cut,page:{after:{url:origin+(seen.at??'/page'),title:seen.title??'',text:body,elements}}};
  }
  const protocol=step==='request'?'http':step,
    response=step==='websocket'?{status:content.closeCode??1000,body:JSON.stringify(content.messages??[])}:
      step==='grpc'?{status:content.status??0,body:JSON.stringify(content.messages??[])}:
      step==='plugin'?{body:bodyOf(content)}:{status:content.status??200,body:bodyOf(content)};
  return {path,protocol,marked:true,...cut,request:{...(step==='request'&&{method:'GET'}),url:step==='request'?origin+(seen.at??'/orders/7'):seen.at??'shop.order'},response};
}

/** The tape that the compiler gets for one wording of a question asked on one entry of `on`. */
export async function evidenceOf(record,at,text,read,looked=false){
  const {buildEvidence}=await dist('question-evidence.js'),seen=record.on[at],before=seen.before??[];
  const tape=[...before.map(earlier),await marked(record,seen,looked,read,before.length)];
  return buildEvidence(text,tape,record.later??[]);
}

/** The request that the compiler of a question gets: the same shape as `compile` builds. */
export const requestOf=(record,text,evidence,signal=new AbortController().signal)=>({
  domain:record.on[0].html===undefined?'http':'browser',...(family(record)&&{protocol:family(record)}),question:text,guidance:record.guidance??[],
  ...(record.labels&&{labels:record.labels}),mode:'auto',signal,evidence});
