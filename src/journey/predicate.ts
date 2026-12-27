import {z} from 'zod';
import {apiCorrelationPath} from './control-correlation-path.js';
import {validControlLabels} from './control.js';
import {parseStrictJson} from './strict-json.js';
import {markedSample,validEvidence,type QuestionEvidence} from './question-evidence.js';
import type {LookResult} from './question-look.js';

const scalar=z.union([z.string().max(512),z.number().finite(),z.boolean()]);
export const httpTest=z.union([
  z.strictObject({kind:z.literal('json'),path:z.string().refine(p=>!!apiCorrelationPath(p)),equals:scalar}),
  z.strictObject({kind:z.literal('status'),equals:z.number().int().min(100).max(599)}),
  z.strictObject({kind:z.literal('text'),contains:z.string().min(1).max(512)}),
]);
const test=z.union([
  ...httpTest.options,
  z.strictObject({kind:z.literal('element'),role:z.string().min(1).max(64),name:z.string().min(1).max(128)}),
]);
const value=z.union([z.boolean(),z.string().max(64)]);
export const predicateSchema=z.strictObject({
  version:z.literal(1),domain:z.enum(['http','browser']),
  cases:z.array(z.strictObject({test,value})).min(1).max(100),
});
// Version 2 is a page rule with more tests. Older readers refuse it by its version, they never read it as another rule.
const negated=z.literal(true).optional();
const element={role:z.string().min(1).max(64),name:z.string().min(1).max(128)};
const compare=z.enum(['contains','equals','startsWith','endsWith']);
export const pageTest=z.union([
  z.strictObject({kind:z.literal('text'),contains:z.string().min(1).max(512),not:negated}),
  z.strictObject({kind:z.literal('element'),...element,is:z.enum(['visible','present','enabled','checked']).optional(),not:negated}),
  z.strictObject({kind:z.literal('says'),...element,contains:z.string().min(1).max(512),not:negated}),
  z.strictObject({kind:z.literal('value'),...element,op:compare,text:z.string().max(512),not:negated}),
  z.strictObject({kind:z.literal('page'),field:z.enum(['url','title']),op:compare,text:z.string().min(1).max(512),not:negated}),
  z.strictObject({kind:z.literal('count'),role:element.role,name:element.name.optional(),op:z.enum(['==','!=','>','>=','<','<=']),n:z.int().min(0).max(10000)}),
]);
export const pagePredicateSchema=z.strictObject({
  version:z.literal(2),domain:z.literal('browser'),
  cases:z.array(z.strictObject({test:pageTest,value})).min(1).max(100),
});
// Version 3 is a rule over a WebSocket or gRPC reply: its messages, the close code or the status. Domain stays http, and an older reader refuses the version.
const at={message:z.int().min(0).max(10000).optional()};
export const protocolTest=z.union([
  z.strictObject({kind:z.literal('closeCode'),equals:z.int().min(1000).max(4999)}),
  z.strictObject({kind:z.literal('grpcStatus'),equals:z.int().min(0).max(16)}),
  z.strictObject({kind:z.literal('json'),path:z.string().refine(p=>!!apiCorrelationPath(p)),equals:scalar,...at}),
  z.strictObject({kind:z.literal('text'),contains:z.string().min(1).max(512),...at}),
  z.strictObject({kind:z.literal('trailer'),name:z.string().min(1).max(128),equals:z.string().max(512)}),
]);
export const protocolPredicateSchema=z.strictObject({
  version:z.literal(3),domain:z.literal('http'),protocol:z.enum(['websocket','grpc']),
  cases:z.array(z.strictObject({test:protocolTest,value})).min(1).max(100),
});
export const anyPredicateSchema=z.union([predicateSchema,pagePredicateSchema,protocolPredicateSchema]);
export type Predicate=z.infer<typeof anyPredicateSchema>;
export type PageView={url:string;title:string;elements:readonly string[];truncated?:true};
export type ProtocolKind='websocket'|'grpc';
/** The reply of a WebSocket or gRPC step as a rule reads it: each message as text, the close code or status, the trailers when there are any. */
export type ProtocolReply={kind:ProtocolKind;messages:readonly string[];closeCode?:number;status?:number;trailers?:Readonly<Record<string,string>>};
export type PredicateRequest={domain:'http'|'browser';
  /** The kind of the step before the question, when it is a WebSocket or gRPC step. Only a version 3 rule of that kind fits. */
  protocol?:ProtocolKind;question:string;guidance:readonly string[];labels?:readonly string[];mode:'auto'|'compiled'|'compile-on-run';signal:AbortSignal;
  /** The page as the compile sees it, with the same masking as a line gets. It is untrusted data and never changes the question. */
  page?:PageView;
  /** The lines inside the block, so that the rule can name what they act on. Untrusted like the page. */
  body?:readonly string[];
  /** The response or page of a question whose mode the AI may choose. */
  sample?:PredicateSample;
  /** The whole visit up to the question, masked and bounded, with the entry that the question is about marked. A provider that reads it prefers it to `sample`, which still holds the same entry for one that does not. */
  evidence?:QuestionEvidence;
  /** What the looks that the compiler asked for brought, oldest first, and how many looks are left. Masked like the page. */
  looked?:readonly LookResult[];looksLeft?:number};
export type PageNode={role:string;name:string;shown:boolean;text?:string;disabled?:true;checked?:boolean;value?:string};
export type PredicateEvidence={domain:'http'|'browser';observationId:string;fresh:boolean;complete:boolean;redacted:boolean;status?:number;body?:string;elements?:readonly {role:string;name:string}[];
  nodes?:readonly PageNode[];url?:string;title?:string;reply?:ProtocolReply};
/** A rule of the first version: the only one that the AI may choose over a live answer. */
export type FirstPredicate=z.infer<typeof predicateSchema>;
/**
 * May the AI keep this rule over a live answer? Without the tape only a first version rule. With it, a page rule for a browser question
 * and a protocol rule after a WebSocket or gRPC step, because only the tape can prove that they hold on the entry that the question is about.
 */
export function choosable(rule:Predicate,request:PredicateRequest):boolean {
  if(request.protocol)return rule.version===3&&!!request.evidence;
  return rule.version===1||rule.version===2&&request.domain==='browser'&&!!request.evidence;
}
/** The response or page of a question as it is while compiling, masked for the provider. */
export type PredicateSample={status?:number;body:string;elements?:readonly {role:string;name:string}[];url?:string;title?:string;reply?:ProtocolReply};
/** Why a question is answered live. A fixed list, so nothing from a page reaches a lock or a log. */
export const liveTypes=['no-rule-form','judgement','changing-text','unclear'] as const;
export type LiveType=typeof liveTypes[number];

export function validatePredicateRequest(request:PredicateRequest):void {
  const page=request?.page,body=request?.body;
  if(page!==undefined&&(request.domain!=='browser'||!page||typeof page.url!=='string'||typeof page.title!=='string'||!Array.isArray(page.elements)||page.elements.length>512||page.elements.some(x=>typeof x!=='string'||x.length>400)||page.url.length>2000||page.title.length>400)||
    body!==undefined&&(!Array.isArray(body)||body.length>32||body.some(x=>typeof x!=='string'||x.length>2000))||
    request?.evidence!==undefined&&!validEvidence(request.evidence))throw Error('Invalid predicate binding');
  if(request?.protocol!==undefined&&(request.domain!=='http'||!['websocket','grpc'].includes(request.protocol)))throw Error('Invalid predicate binding');
  if(!request || !['http','browser'].includes(request.domain) || !['auto','compiled','compile-on-run'].includes(request.mode) || typeof request.question!=='string' || !request.question.trim() || request.question.length>2000 || !Array.isArray(request.guidance) || request.guidance.length>32 || request.guidance.some(x=>typeof x!=='string'||x.length>2000) || (request.labels!==undefined&&!validControlLabels(request.labels))) throw Error('Invalid predicate binding');
}
export function validatePredicate(raw:unknown,request:PredicateRequest):Predicate {
  validatePredicateRequest(request);
  const result=anyPredicateSchema.parse(raw);
  if(result.domain!==request.domain||result.version===3&&result.protocol!==request.protocol) throw Error('Invalid predicate binding');
  if(result.version===3&&result.cases.some(c=>c.test.kind==='closeCode'&&result.protocol!=='websocket'||(c.test.kind==='grpcStatus'||c.test.kind==='trailer')&&result.protocol!=='grpc')) throw Error('Invalid predicate domain');
  if(result.cases.some(c=>request.domain==='browser' ? !['element','text','says','value','page','count'].includes(c.test.kind) : ['element','says','value','page','count'].includes(c.test.kind))) throw Error('Invalid predicate domain');
  if(request.labels ? result.cases.length!==request.labels.length || result.cases.some(c=>typeof c.value!=='string'||!request.labels!.includes(c.value)) || new Set(result.cases.map(c=>c.value)).size!==request.labels.length : result.cases.length!==1||result.cases[0].value!==true) throw Error('Invalid predicate output');
  return result;
}

/** The old sentence reader. It only verifies, carries and prepares `provider: native` lock entries. */
export function localPredicate(request:PredicateRequest):Predicate|undefined {
  if(request.domain!=='http'||request.protocol||request.labels||request.guidance.length!==1)return;
  const match=/^Compare the JSON field (\$[\w.\[\]]+) to the string ([\w -]+)\.?$/i.exec(request.guidance[0].trim());
  if(!match)return;
  return validatePredicate({version:1,domain:'http',cases:[{test:{kind:'json',path:match[1],equals:match[2]},value:true}]},request);
}

export function localHttpAssertion(request:PredicateRequest):Predicate|undefined {
  const status=!request.guidance.length&&/^Expect (?:HTTP )?status ([1-5]\d{2})\.?$/i.exec(request.question.trim());
  return status?validatePredicate({version:1,domain:'http',cases:[{test:{kind:'status',equals:Number(status[1])},value:true}]},request):localPredicate(request);
}

/** Reads a page rule. Labels and domain are checked again, because the rule comes from a lock file. */
export function evaluatePage(rule:Predicate,content:{text:string;elements:readonly {role:string;name:string}[];complete:boolean;nodes?:readonly PageNode[];url?:string;title?:string},
  observationId:string,labels?:readonly string[]):boolean|string {
  if(rule.version===1&&rule.cases.some(({test})=>test.kind!=='text'&&(test.kind!=='element'||['text','generic'].includes(test.role))))throw Error('Invalid page rule');
  const value=evaluatePredicate(rule,{domain:'browser',observationId,fresh:true,complete:content.complete,redacted:false,
    elements:content.elements,body:content.text,...content.nodes&&{nodes:content.nodes},...content.url!==undefined&&{url:content.url},...content.title!==undefined&&{title:content.title}},observationId);
  if(labels?typeof value!=='string'||!labels.includes(value):typeof value!=='boolean')throw Error('Invalid decision');
  return value;
}

const same=(op:string,have:string,want:string)=>op==='equals'?have===want:op==='startsWith'?have.startsWith(want):op==='endsWith'?have.endsWith(want):have.includes(want);
const squash=(text:string)=>text.replace(/\s+/g,' ').trim();
/** One test of a version 2 page rule. Never answers "not there" from evidence that is not complete. */
function pageTestHolds(test:z.infer<typeof pageTest>,evidence:PredicateEvidence):boolean {
  const known=(hit:boolean)=>{if(!hit&&!evidence.complete)throw Error('Incomplete evidence');return hit;};
  const nodes=()=>{if(!Array.isArray(evidence.nodes)||evidence.nodes.length>10000)throw Error('Missing elements');return evidence.nodes;};
  const named=(item:PageNode,rule:{role:string;name:string})=>item.role===rule.role&&item.name===rule.name;
  let hit:boolean;
  switch(test.kind){
    case 'text':
      if(typeof evidence.body!=='string'||Buffer.byteLength(evidence.body)>262144)throw Error('Missing body');
      hit=known(evidence.body.includes(squash(test.contains)));break;
    case 'element':{
      const is=test.is??'visible',all=Array.isArray(evidence.nodes)?evidence.nodes:undefined;
      if(!all){
        // Without the other states, only a visible element of the old rule can be read.
        if(is!=='visible'||!Array.isArray(evidence.elements))throw Error('Missing elements');
        hit=known(evidence.elements.some(item=>named({...item,shown:true},test)));break;
      }
      hit=known(nodes().some(item=>named(item,test)&&(is==='present'||is==='visible'&&item.shown||is==='enabled'&&!item.disabled||is==='checked'&&item.checked===true)));break;
    }
    case 'says':hit=known(nodes().some(item=>named(item,test)&&item.shown&&(item.text??item.name).includes(squash(test.contains))));break;
    case 'value':hit=known(nodes().some(item=>named(item,test)&&item.value!==undefined&&same(test.op,item.value,test.text)));break;
    case 'page':{
      const have=test.field==='url'?evidence.url:evidence.title;
      if(typeof have!=='string')throw Error('Missing page');
      hit=same(test.op,have,test.text);break;
    }
    case 'count':{
      if(!evidence.complete)throw Error('Incomplete evidence');
      const n=nodes().filter(item=>item.shown&&item.role===test.role&&(test.name===undefined||item.name===test.name)).length;
      hit=test.op==='=='?n===test.n:test.op==='!='?n!==test.n:test.op==='>'?n>test.n:test.op==='>='?n>=test.n:test.op==='<'?n<test.n:n<=test.n;
      return hit;
    }
  }
  return 'not' in test&&test.not===true?!hit:hit;
}

function fieldOf(body:string,path:string):unknown {
  let value:unknown=parseStrictJson(body);
  for(const key of apiCorrelationPath(path)!) {
    if(key==='length'&&Array.isArray(value)){value=value.length;continue;}
    if(!value||typeof value!=='object'||(typeof key==='number'?!Array.isArray(value):Array.isArray(value))||!Object.hasOwn(value,key))throw Error('Missing field');
    value=(value as Record<string|number,unknown>)[key];
  }
  return value;
}

/** The messages of a reply that a test reads: all of them, or the one at its index. */
function messagesOf(reply:ProtocolReply,index?:number):readonly string[] {
  if(!Array.isArray(reply.messages)||reply.messages.length>10000||reply.messages.some(m=>typeof m!=='string'||Buffer.byteLength(m)>32768))throw Error('Missing body');
  if(index===undefined)return reply.messages;
  if(index>=reply.messages.length)throw Error('Missing message');
  return [reply.messages[index]];
}
/** The values of a field in the messages of a reply that have it. The first one is what a person sees. */
export function replyFields(reply:ProtocolReply,test:{path:string;message?:number}):unknown[] {
  return messagesOf(reply,test.message).flatMap(message=>{try{return [fieldOf(message,test.path)];}catch{return [];}});
}
/** One test of a version 3 rule. Never answers "not there" from evidence that is not complete. */
function protocolTestHolds(test:z.infer<typeof protocolTest>,reply:ProtocolReply,complete:boolean):boolean {
  const known=(hit:boolean)=>{if(!hit&&!complete)throw Error('Incomplete evidence');return hit;};
  switch(test.kind){
    case 'closeCode':
      if(reply.kind!=='websocket'||!Number.isInteger(reply.closeCode))throw Error('Missing status');
      return reply.closeCode===test.equals;
    case 'grpcStatus':
      if(reply.kind!=='grpc'||!Number.isInteger(reply.status))throw Error('Missing status');
      return reply.status===test.equals;
    case 'text':return known(messagesOf(reply,test.message).some(message=>message.includes(test.contains)));
    case 'json':return known(replyFields(reply,test).some(value=>typeof value===typeof test.equals&&value===test.equals));
    case 'trailer':{
      if(reply.kind!=='grpc'||!reply.trailers||typeof reply.trailers!=='object')throw Error('Missing trailers');
      return known(reply.trailers[test.name.toLowerCase()]===test.equals);
    }
  }
}

/** The answer of the cases that hold: the one case of a yes or no rule, or the label of the one that holds. */
function classify(cases:readonly {value:boolean|string}[],holds:readonly {value:boolean|string}[]):boolean|string {
  if(cases.length===1&&cases[0].value===true)return holds.length===1;
  if(holds.length!==1)throw Error('Ambiguous classification');
  return holds[0].value;
}

/** Evaluate only unredacted, fresh evidence. Never infer a missing value: "not found" needs the complete evidence. */
export function evaluatePredicate(rule:Predicate,evidence:PredicateEvidence,observationId:string):boolean|string {
  if(!evidence||evidence.fresh!==true||typeof evidence.complete!=='boolean'||evidence.domain==='http'&&!evidence.complete||evidence.redacted!==false||typeof observationId!=='string'||!observationId||observationId.length>64||evidence.observationId!==observationId||rule.domain!==evidence.domain)throw Error('Predicate evidence unavailable');
  const parsed=anyPredicateSchema.parse(rule),page=rule.domain==='browser';
  if(parsed.version===2){
    if(evidence.domain!=='browser')throw Error('Predicate evidence unavailable');
    return classify(parsed.cases,parsed.cases.filter(({test})=>pageTestHolds(test,evidence)));
  }
  if(parsed.version===3){
    const reply=evidence.reply;
    if(evidence.domain!=='http'||!reply||reply.kind!==parsed.protocol)throw Error('Predicate evidence unavailable');
    return classify(parsed.cases,parsed.cases.filter(({test})=>protocolTestHolds(test,reply,evidence.complete)));
  }
  const found=(match:boolean)=>{if(!match&&!evidence.complete)throw Error('Incomplete evidence');return match;};
  const matches=parsed.cases.filter(({test})=>{
    if(test.kind==='status') {if(!Number.isInteger(evidence.status)||evidence.status!<100||evidence.status!>599)throw Error('Missing status');return evidence.status===test.equals;}
    if(test.kind==='element') {if(!Array.isArray(evidence.elements)||evidence.elements.length>10000||evidence.elements.some(e=>!e||typeof e.role!=='string'||e.role.length>64||typeof e.name!=='string'||e.name.length>128))throw Error('Missing elements');return found(evidence.elements.some(e=>e.role===test.role&&e.name===test.name));}
    if(typeof evidence.body!=='string'||Buffer.byteLength(evidence.body)>(page?262144:32768))throw Error('Missing body');
    if(test.kind==='text')return found(evidence.body.includes(page?test.contains.replace(/\s+/g,' '):test.contains));
    const value=fieldOf(evidence.body,test.path);
    if(typeof value!==typeof test.equals||value===null||typeof value==='object')throw Error('Invalid field type');
    return value===test.equals;
  });
  if(parsed.cases.length===1&&parsed.cases[0].value===true)return matches.length===1;
  if(matches.length!==1)throw Error('Ambiguous classification');
  return matches[0].value;
}

const verbs:Record<string,[string,string]>={contains:['contains','contain'],equals:['equals','equal'],startsWith:['starts with','start with'],endsWith:['ends with','end with']};
/** A test in plain words, for a person who reviews the rule. */
export function describeTest(test:Predicate['cases'][number]['test']):string {
  const no='not' in test&&test.not===true;
  switch(test.kind){
    case 'json':return test.path+' equals '+JSON.stringify(test.equals)+('message' in test&&test.message!==undefined?' in message '+test.message:'');
    case 'closeCode':return 'the close code equals '+test.equals;
    case 'grpcStatus':return 'the gRPC status equals '+test.equals;
    case 'trailer':return 'the trailer '+test.name+' equals '+JSON.stringify(test.equals);
    case 'status':return 'status equals '+test.equals;
    case 'text':return 'text '+(no?'does not contain ':'contains ')+JSON.stringify(test.contains)+('message' in test&&test.message!==undefined?' in message '+test.message:'');
    case 'element':return test.role+' "'+test.name+'" is '+(no?'not ':'')+(('is' in test&&test.is)||'visible');
    case 'says':return test.role+' "'+test.name+'" '+(no?'does not say ':'says ')+JSON.stringify(test.contains);
    case 'value':return test.role+' "'+test.name+'" '+(no?'does not have a value that '+verbs[test.op][1]:'has a value that '+verbs[test.op][0])+' '+JSON.stringify(test.text);
    case 'page':return 'the '+test.field+' '+(no?'does not '+verbs[test.op][1]:verbs[test.op][0])+' '+JSON.stringify(test.text);
    case 'count':return 'the number of '+test.role+'s'+(test.name===undefined?'':' named "'+test.name+'"')+' '+test.op+' '+test.n;
  }
}

const quoted=(text:string)=>[...text.matchAll(/"([^"]+)"|“([^”]+)”|„([^“”]+)[“”]|«([^»]+)»|「([^」]+)」|`([^`]+)`|(?<!\p{L})'([^']+)'(?!\p{L})/gu)].map(found=>found.slice(1).find(Boolean)!.trim());

/** Did the user write these exact words? In quotes, as a label, or as a name with a capital letter: the Pay now button. One word of plain text is not enough. */
function wrote(test:{kind:'text';contains:string}|{kind:'element';name:string},{question,guidance,labels}:PredicateRequest){
  const written=[question,...guidance],words=(test.kind==='text'?test.contains:test.name).trim();
  return labels?.includes(words)||written.flatMap(quoted).includes(words)||/\p{Lu}/u.test(words)&&(test.kind==='element'||/\s/.test(words))&&written.some(text=>text.includes(words));
}

/** Does the rule only hold what the user wrote: the field and value, the status or the exact words? Then nothing about it is a guess. */
export function ruleNamed(rule:Predicate,request:PredicateRequest):boolean {
  const written=[request.question,...request.guidance,...request.labels??[]].join('\n'),low=written.toLowerCase();
  return rule.cases.every(({test})=>test.kind==='status'||test.kind==='closeCode'||test.kind==='grpcStatus'?new RegExp('(?<!\\d)'+test.equals+'(?!\\d)').test(written):
    test.kind==='count'?written.includes(String(test.n)):
    test.kind==='says'||test.kind==='value'||test.kind==='page'||test.kind==='trailer'?
      wrote({kind:'text',contains:test.kind==='says'?test.contains:test.kind==='trailer'?test.equals:test.text},request):
    test.kind==='json'?test.path.split(/[.[\]]+/).every(part=>!part||part==='$'||/^\d+$/.test(part)||low.includes(part.toLowerCase()))&&
      (typeof test.equals==='boolean'||low.includes(String(test.equals).toLowerCase())):
    wrote(test,request));
}

/**
 * May a rule be kept? It has to answer the content it was made from as the model read it.
 * What is not there proves nothing: a wrong wording is not there either. Then the user has to have quoted it.
 * `seen` is the content before masking. It is read here and never sent.
 */
/** What a rule answers on the content a question was made from, before masking. */
export function answerOn(rule:Predicate,domain:PredicateRequest['domain'],seen:PredicateSample&{complete?:boolean}):boolean|string {
  const {complete=true,...sample}=seen;
  return evaluatePredicate(rule,{domain,observationId:'sample',fresh:true,complete,redacted:false,...sample},'sample');
}
export function ruleHolds(rule:Predicate,request:PredicateRequest,now?:boolean|string,seen:PredicateSample&{complete?:boolean}|undefined=request.sample??(request.evidence?markedSample(request.evidence):undefined)):boolean {
  const {domain,labels}=request;
  if(!seen)return true;
  const {complete=true,...sample}=seen;
  const written=[request.question,...request.guidance];
  const evaluate=(cases:Predicate['cases'])=>evaluatePredicate({...rule,cases} as Predicate,{domain,observationId:'sample',fresh:true,complete,redacted:false,...sample},'sample');
  let fields=false;
  if(domain==='http')try{const body=parseStrictJson(sample.body);fields=!!body&&typeof body==='object';}catch{}
  const reply=sample.reply;
  try {
    const value=evaluate(rule.cases);
    if(now!==undefined&&value!==now)return false;
    return rule.cases.every(({test})=>{
      if(test.kind==='status'||test.kind==='closeCode'||test.kind==='grpcStatus')return true;
      // An amount or a sentence that is there now is not a state. A state is a short word, true, false or a count of zero.
      if(test.kind==='json'){
        const value=reply?replyFields(reply,test)[0]:fieldOf(sample.body,test.path),short=(text:unknown)=>typeof text==='string'&&text.trim().split(/\s+/).length<=3;
        if(typeof test.equals==='number')return test.equals===0&&Number.isInteger(value)||written.some(text=>text.includes(String(test.equals)));
        return typeof test.equals==='boolean'||short(test.equals)&&short(value);
      }
      if(test.kind==='count')return written.some(text=>text.includes(String(test.n)));
      const words=test.kind==='says'?test.contains:test.kind==='value'||test.kind==='page'?test.text:test.kind==='trailer'?test.equals:undefined;
      // What a page, a field or a trailer says now is only a state when the user wrote it.
      if(words!==undefined)return wrote({kind:'text',contains:words},request);
      if(test.kind!=='text'&&test.kind!=='element')return false;
      if(wrote(test,request))return true;
      // A whole sentence is written anew. Only the user can say that it stays.
      if(test.kind==='text'&&test.contains.trim().split(/\s+/).length>4)return false;
      // JSON has fields. A search through its text also finds the word in a message or a name.
      return !fields&&evaluate([{test,value:true}] as Predicate['cases'])===true;
    });
  } catch {return false;}
}
