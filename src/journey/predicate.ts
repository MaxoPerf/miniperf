import {z} from 'zod';
import {apiCorrelationPath} from './control-correlation-path.js';
import {validControlLabels} from './control.js';
import {parseStrictJson} from './strict-json.js';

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
export const predicateSchema=z.strictObject({
  version:z.literal(1),domain:z.enum(['http','browser']),
  cases:z.array(z.strictObject({test,value:z.union([z.boolean(),z.string().max(64)])})).min(1).max(100),
});
export type Predicate=z.infer<typeof predicateSchema>;
/** The response or page of a question as it is while compiling, masked for the provider. */
export type PredicateSample={status?:number;body:string;elements?:readonly {role:string;name:string}[]};
export type PredicateRequest={domain:'http'|'browser';question:string;guidance:readonly string[];labels?:readonly string[];mode:'auto'|'compiled'|'compile-on-run';signal:AbortSignal;sample?:PredicateSample};
/** Why a question is answered live. A fixed list, so nothing from a page reaches a lock or a log. */
export const liveTypes=['no-rule-form','judgement','changing-text','unclear'] as const;
export type LiveType=typeof liveTypes[number];
export type PredicateEvidence={domain:'http'|'browser';observationId:string;fresh:boolean;complete:boolean;redacted:boolean;status?:number;body?:string;elements?:readonly {role:string;name:string}[]};

export function validatePredicateRequest(request:PredicateRequest):void {
  if(!request || !['http','browser'].includes(request.domain) || !['auto','compiled','compile-on-run'].includes(request.mode) || typeof request.question!=='string' || !request.question.trim() || request.question.length>2000 || !Array.isArray(request.guidance) || request.guidance.length>32 || request.guidance.some(x=>typeof x!=='string'||x.length>2000) || (request.labels!==undefined&&!validControlLabels(request.labels))) throw Error('Invalid predicate binding');
}
export function validatePredicate(raw:unknown,request:PredicateRequest):Predicate {
  validatePredicateRequest(request);
  const result=predicateSchema.parse(raw);
  if(result.domain!==request.domain) throw Error('Invalid predicate binding');
  if(result.cases.some(c=>request.domain==='browser' ? !['element','text'].includes(c.test.kind) : c.test.kind==='element')) throw Error('Invalid predicate domain');
  if(request.labels ? result.cases.length!==request.labels.length || result.cases.some(c=>typeof c.value!=='string'||!request.labels!.includes(c.value)) || new Set(result.cases.map(c=>c.value)).size!==request.labels.length : result.cases.length!==1||result.cases[0].value!==true) throw Error('Invalid predicate output');
  return result;
}

/** The old sentence reader. It only verifies, carries and prepares `provider: native` lock entries. */
export function localPredicate(request:PredicateRequest):Predicate|undefined {
  if(request.domain!=='http'||request.labels||request.guidance.length!==1)return;
  const match=/^Compare the JSON field (\$[\w.\[\]]+) to the string ([\w -]+)\.?$/i.exec(request.guidance[0].trim());
  if(!match)return;
  return validatePredicate({version:1,domain:'http',cases:[{test:{kind:'json',path:match[1],equals:match[2]},value:true}]},request);
}

export function localHttpAssertion(request:PredicateRequest):Predicate|undefined {
  const status=!request.guidance.length&&/^Expect (?:HTTP )?status ([1-5]\d{2})\.?$/i.exec(request.question.trim());
  return status?validatePredicate({version:1,domain:'http',cases:[{test:{kind:'status',equals:Number(status[1])},value:true}]},request):localPredicate(request);
}

/** Reads a page rule. Labels and domain are checked again, because the rule comes from a lock file. */
export function evaluatePage(rule:Predicate,content:{text:string;elements:readonly {role:string;name:string}[];complete:boolean},
  observationId:string,labels?:readonly string[]):boolean|string {
  if(rule.cases.some(({test})=>test.kind!=='text'&&(test.kind!=='element'||['text','generic'].includes(test.role))))throw Error('Invalid page rule');
  const value=evaluatePredicate(rule,{domain:'browser',observationId,fresh:true,complete:content.complete,redacted:false,
    elements:content.elements,body:content.text},observationId);
  if(labels?typeof value!=='string'||!labels.includes(value):typeof value!=='boolean')throw Error('Invalid decision');
  return value;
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

/** Evaluate only unredacted, fresh evidence. Never infer a missing value: "not found" needs the complete evidence. */
export function evaluatePredicate(rule:Predicate,evidence:PredicateEvidence,observationId:string):boolean|string {
  if(!evidence||evidence.fresh!==true||typeof evidence.complete!=='boolean'||evidence.domain==='http'&&!evidence.complete||evidence.redacted!==false||typeof observationId!=='string'||!observationId||observationId.length>64||evidence.observationId!==observationId||rule.domain!==evidence.domain)throw Error('Predicate evidence unavailable');
  const parsed=predicateSchema.parse(rule),page=rule.domain==='browser';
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

const quoted=(text:string)=>[...text.matchAll(/"([^"]+)"|“([^”]+)”|„([^“”]+)[“”]|«([^»]+)»|「([^」]+)」|`([^`]+)`|(?<!\p{L})'([^']+)'(?!\p{L})/gu)].map(found=>found.slice(1).find(Boolean)!.trim());

/** Did the user write these exact words? In quotes, as a label, or as a name with a capital letter: the Pay now button. One word of plain text is not enough. */
function wrote(test:{kind:'text';contains:string}|{kind:'element';name:string},{question,guidance,labels}:PredicateRequest){
  const written=[question,...guidance],words=(test.kind==='text'?test.contains:test.name).trim();
  return labels?.includes(words)||written.flatMap(quoted).includes(words)||/\p{Lu}/u.test(words)&&(test.kind==='element'||/\s/.test(words))&&written.some(text=>text.includes(words));
}

/** Does the rule only hold what the user wrote: the field and value, the status or the exact words? Then nothing about it is a guess. */
export function ruleNamed(rule:Predicate,request:PredicateRequest):boolean {
  const written=[request.question,...request.guidance,...request.labels??[]].join('\n'),low=written.toLowerCase();
  return rule.cases.every(({test})=>test.kind==='status'?new RegExp('(?<!\\d)'+test.equals+'(?!\\d)').test(written):
    test.kind==='json'?test.path.split(/[.[\]]+/).every(part=>!part||part==='$'||/^\d+$/.test(part)||low.includes(part.toLowerCase()))&&
      (typeof test.equals==='boolean'||low.includes(String(test.equals).toLowerCase())):
    wrote(test,request));
}

/**
 * May a rule be kept? It has to answer the content it was made from as the model read it.
 * What is not there proves nothing: a wrong wording is not there either. Then the user has to have quoted it.
 * `seen` is the content before masking. It is read here and never sent.
 */
export function ruleHolds(rule:Predicate,request:PredicateRequest,now?:boolean|string,seen:PredicateSample&{complete?:boolean}|undefined=request.sample):boolean {
  const {domain,labels}=request;
  if(!seen)return true;
  const {complete=true,...sample}=seen;
  const written=[request.question,...request.guidance];
  const evaluate=(cases:Predicate['cases'])=>evaluatePredicate({...rule,cases},{domain,observationId:'sample',fresh:true,complete,redacted:false,...sample},'sample');
  let fields=false;
  if(domain==='http')try{const body=parseStrictJson(sample.body);fields=!!body&&typeof body==='object';}catch{}
  try {
    const value=evaluate(rule.cases);
    if(now!==undefined&&value!==now)return false;
    return rule.cases.every(({test})=>{
      if(test.kind==='status')return true;
      // An amount or a sentence that is there now is not a state. A state is a short word, true, false or a count of zero.
      if(test.kind==='json'){
        const value=fieldOf(sample.body,test.path),short=(text:unknown)=>typeof text==='string'&&text.trim().split(/\s+/).length<=3;
        if(typeof test.equals==='number')return test.equals===0&&Number.isInteger(value)||written.some(text=>text.includes(String(test.equals)));
        return typeof test.equals==='boolean'||short(test.equals)&&short(value);
      }
      if(wrote(test,request))return true;
      // A whole sentence is written anew. Only the user can say that it stays.
      if(test.kind==='text'&&test.contains.trim().split(/\s+/).length>4)return false;
      // JSON has fields. A search through its text also finds the word in a message or a name.
      return !fields&&evaluate([{test,value:true}])===true;
    });
  } catch {return false;}
}
