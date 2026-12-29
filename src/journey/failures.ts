// Why a step failed, for the person who ran it. Two parts are kept apart on purpose: `StepFailure` holds
// authored text and fixed reasons and may be saved; `LocalFailure` adds what a server answered and is
// only ever printed to the terminal of a local run. No writer takes the second part.
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {isAbsolute,join,relative} from 'node:path';
import {redactCutText,redactEvidenceText} from '../evidence.js';
import {redactResultText} from '../ldjson.js';
import {published} from '../schemas/index.js';
import {num,pad,safe,width} from '../terminal/chart.js';
import {preparedHttpAssertion} from './control.js';
import {privateField} from './api-native-payload.js';
import {interruption,networkCode} from './outcomes.js';
import {browserActions} from './declarations.js';
import {MissingVariable} from './variables.js';
import {secretForms} from './http-evidence.js';
import {redactor} from './page-look.js';
import {miniperf} from '../command.js';

export interface StepFailure {
  step:string; path:string; file:string; line?:number; scenario:string; action:string;
  status?:number; elapsedMs:number; subject?:string; reason:string; expected?:string; count:number;
}
export interface LocalFailure {
  failure:StepFailure;
  /** Masked and cut. Terminal of a local run only. */
  actual?:string; resolvedAction?:string; resolvedExpected?:string;
  /** The subject names a credential, so both sides are hidden. */
  sensitive?:boolean;
}
export type CriterionStatus='ok'|'failed'|'notice'|'no data'|'not checked';
export interface SummaryCriterion {
  rule:string; position:{rule:number;execution?:number}; status:CriterionStatus;
  actual:number|null; unit:'s'|'%'|'bytes'|'count';
  /** A monitor rule that had data. It has no value of its own to show. */
  monitor?:true;
}
export interface RunSummary {
  schemaVersion:'1.0.0'; project:string; target?:string; users?:number; startedAt:string; durationMs:number;
  criteria:SummaryCriterion[]; failures?:StepFailure[];
}

/** What a check knew when it failed. Carried on the error, never in its message. */
export interface Detail {
  reason?:string; field?:'status'|'body'|'headers'|'jsonpath'|'extraction'|'browser';
  /** Position of the check in the authored step. */
  check?:number; part?:number; name?:string;
  /** Resolved values: they can hold text from a server. */
  expected?:unknown; actual?:unknown; method?:string; url?:string;
  sensitive?:boolean; secrets?:string[];
  /** What a page script threw. Unmasked. */
  thrown?:string;
}
// Not enumerable: inspecting, spreading or serializing the error never shows it.
export function failureOf(error:unknown):Detail|undefined {
  return error&&typeof error==='object'?(error as {failure?:Detail}).failure:undefined;
}
export function noteFailure<E>(error:E,detail:Detail|undefined):E {
  if(!detail||!error||typeof error!=='object')return error;
  const existing=failureOf(error);
  if(existing)Object.assign(existing,detail);
  else Object.defineProperty(error,'failure',{value:{...detail},configurable:true});
  return error;
}

export function networkReason(text:string){
  if(/ECONNREFUSED|CONNECTION_REFUSED/.test(text))return 'connection refused';
  if(/ENOTFOUND|EAI_AGAIN|NAME_NOT_RESOLVED|UNKNOWN_HOST/.test(text))return 'host name not found';
  if(/NETWORK_CHANGED|INTERNET_DISCONNECTED/.test(text))return 'network connection changed';
  if(/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|ERR_SSL|SSL_ERROR/.test(text))return 'TLS certificate or handshake error';
  // Every other network error of a browser: its code is a fixed word that holds nothing of the page.
  const code=/\bnet::(ERR_[A-Z0-9_]{1,60})|\b(NS_ERROR_[A-Z0-9_]{1,60})/.exec(text);
  if(code)return 'network error '+(code[1]??code[2]);
}
// Only fixed texts of our own: an error message can hold a model's or a server's words.
function reasonOf(error:unknown,detail:Detail|undefined){
  if(detail?.reason)return detail.reason;
  const value=error as {safeMessage?:boolean;message?:string;cause?:{code?:unknown}};
  if(value.safeMessage===true)return String(value.message);
  const network=networkReason(String(value.cause?.code??''));
  if(network)return network;
  const interrupted=interruption(error);
  return interrupted==='timed_out'?'timed out':interrupted==='uncertain'?'outcome uncertain. Check effects before retrying.':'step failed';
}

type Fields=Record<string,unknown>;
const object=(value:unknown):Fields=>value&&typeof value==='object'&&!Array.isArray(value)?value as Fields:{};
const list=(value:unknown):unknown[]=>value===undefined?[]:Array.isArray(value)?value:[value];
const text=(value:unknown)=>typeof value==='string'?value:JSON.stringify(value);

// What the author wrote, with `${...}` as written. A value that was filled in never comes from here.
function authored(step:Fields,detail:Detail|undefined){
  const request=step.request??step.websocket??step.grpc;
  if(request!==undefined){
    const spec=object(request);
    const url=spec.url??spec.address??spec.target;
    const action=step.request!==undefined
      ?typeof url==='string'?String(spec.method??'GET').toUpperCase()+' '+url:'request'
      :(step.websocket!==undefined?'websocket':'grpc')+(typeof url==='string'?' '+url:'');
    let subject:string|undefined,expected:unknown;
    const check=object(list(spec.assert)[detail?.check??-1]);
    if(detail?.field==='status'){
      subject='status';
      expected=detail.check===undefined?spec.status:detail.part===undefined?check.status:list(check.contains)[detail.part];
    }else if(detail?.field==='body'||detail?.field==='headers'){
      subject=detail.field;
      expected=list(check.contains)[detail.part??0];
    }else if(detail?.field==='jsonpath'&&detail.check!==undefined){
      const row=list(spec['assert-jsonpath'])[detail.check];
      subject=typeof row==='string'?row:text(object(row).jsonpath);
      expected=object(row)['expected-value'];
    }else if(detail?.field==='extraction')subject=detail.name;
    return {action,subject,expected};
  }
  if(typeof step.assert==='string'||Object.hasOwn(step,'assert')&&!Object.hasOwn(object(step.assert),'css'))
    return {action:'assert',subject:undefined,expected:step.assert};
  // A compiled check of an HTTP answer.
  const test=step.ai===undefined?undefined:preparedHttpAssertion(step)?.predicate.cases[0].test;
  if(test?.kind==='json')return {action:'ai',subject:test.path,expected:test.equals};
  if(test?.kind==='status')return {action:'ai',subject:'status',expected:test.equals};
  if(test?.kind==='text')return {action:'ai',subject:'body',expected:test.contains};
  const name=typeof step.action==='string'?step.action:Object.keys(step).find(key=>browserActions.includes(key as never));
  if(name===undefined){
    if(typeof step.plugin==='string')return {action:step.plugin,subject:undefined,expected:undefined};
    const kind=['call','ai','assert'].find(key=>Object.hasOwn(step,key));
    return {action:kind??'step',subject:undefined,expected:undefined};
  }
  const raw=step.action===undefined?step[name]:step;
  const spec=object(raw);
  // These take what to expect, not an element.
  const pageCheck=name==='assertTitle'||name==='assertPageContains'||name==='assertEval';
  // A compiled step names its element as { css } or as { role, name }, and a wait may name a message.
  const target=pageCheck?undefined:spec.locators??spec.target??spec.selector??spec.css??spec.message??
    (typeof spec.role==='string'&&typeof spec.name==='string'?spec.role+' "'+spec.name+'"':undefined)??(typeof raw==='string'?raw:spec.url);
  // An address is already in the action, where it is masked.
  const address=name==='go'||name==='openWindow'||target!==undefined&&target===spec.url;
  const subject=target===undefined?undefined:text(target);
  const expected=spec.expected??(pageCheck&&typeof raw==='string'&&name!=='assertEval'?raw:spec.text&&pageCheck?spec.text:undefined);
  return {action:name+(subject===undefined?'':' '+subject),
    subject:address?undefined:subject??(name==='assertTitle'?'title':name==='assertPageContains'?'page':undefined),expected};
}

const missed:Record<string,string>={visible:'not visible',present:'not on the page',clickable:'not clickable',
  notvisible:'still visible',notpresent:'still on the page',notclickable:'still clickable'};
/** What a wait that ran out was waiting for. */
function lateReason(step:Fields,reason:string){
  if(reason==='step failed'&&step.ai!==undefined){
    const kind=preparedHttpAssertion(step)?.predicate.cases[0].test.kind;
    if(kind)return kind==='status'?'unexpected status':kind==='text'?'expected text not found':'JSON value differs';
  }
  if(reason!=='timed out')return reason;
  const wait=object(step.wait??step.waitFor);
  if(typeof wait.message==='string')return 'timed out: the page showed no such message';
  const state=(wait.css??wait.target??wait.locators??wait.selector)===undefined?undefined:missed[String(wait.condition??'visible')];
  return state?'timed out: '+state:reason;
}

export const credentialName=(name:string)=>name.split(/[.[\]'"]+/).some(part=>privateField.test(part));

/** A saved address keeps its parameter names. A value stays only when it is an unfilled reference. */
// `(` keeps a JSONPath filter such as `[?(@.id=1)]` as written.
const maskQuery=(value:string)=>value.replace(/([?&][^=&#\s(]*=)(?!\$\{[^}]*\}(?:[&#\s]|$))[^&#\s]+/g,'$1********');
const limit=200;
const cut=(value:string)=>value.length>limit?value.slice(0,limit)+'…':value;
/** Mask first: a secret cut in half would pass the mask. */
export function masker(secrets:readonly string[]){
  const ordered=[...new Set(secrets)].filter(Boolean).sort((a,b)=>b.length-a.length);
  return (value:string)=>redactEvidenceText(ordered.reduce((out,secret)=>out.replaceAll(secret,'[redacted]'),value))
    .replaceAll('[REDACTED]','[redacted]');
}
// A browser quotes a piece of the text that it could not parse. The mask does not know a piece of a secret.
const quoted=/(?:\.\.\.)?"[^]*"(?:\.\.\.)? (?=is not valid JSON)|(?<=Unexpected (?:identifier|token|string|number|private name) )["'][^]*["']/g;
/** Hides every spelling of the secrets in what a page script threw. Give it the text as the page gave it. */
export function thrownMasker(secrets:readonly string[]){
  const forms=secretForms(secrets),mask=redactor(forms),longest=Math.max(5000,...forms.map(form=>form.length));
  return (thrown:string)=>{
    // The page cuts at 10,000 characters. The mask does not know a secret that the cut split, so the end where one can be is dropped.
    const text=mask(thrown.replace(quoted,'… ')),shown=thrown.length<10_000?text:redactCutText(text).slice(0,-longest)+'…';
    return shown.replaceAll('[REDACTED]','[redacted]');
  };
}
/** Order: mask, remove terminal control, cut. */
const clean=(value:string,mask:(value:string)=>string)=>cut(safe(mask(value)));
function shown(value:unknown,mask:(value:string)=>string){
  if(value===undefined)return 'nothing';
  function deep(item:unknown,depth:number):unknown {
    if(typeof item==='string'){
      if(depth===0&&/^\s*[[{]/.test(item))try{return JSON.stringify(deep(JSON.parse(item),1));}catch{/* plain text */}
      return maskQuery(mask(item));
    }
    if(depth>32)return '…';
    if(Array.isArray(item))return item.slice(0,100).map(child=>deep(child,depth+1));
    if(item&&typeof item==='object')return Object.fromEntries(Object.entries(item).map(([key,child])=>
      [mask(key),privateField.test(key)?'[redacted]':deep(child,depth+1)]));
    return typeof item==='number'||typeof item==='boolean'?(mask(String(item))===String(item)?item:'[redacted]'):item;
  }
  return clean(JSON.stringify(deep(value,0)),mask);
}

const capital=(text:string)=>text.charAt(0).toUpperCase()+text.slice(1);
const opening=/^(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT)$/;
/**
 * The text of a failed sample, for the run page and the result files. It names the cause in fixed words and the
 * values the author wrote. It never holds a response body, a typed value or a secret: `mask` hides every known one.
 * The one text from elsewhere is what a page script of the author threw: `hide` masks it in every spelling, such as in an address.
 */
export function rowMessage(error:unknown,mask:(value:string)=>string,step?:Fields,hide=mask):string {
  const interrupted=interruption(error);
  const detail=failureOf(error);
  let message:string;
  // A missing variable is known by the name that the file gives it. It has no value to show.
  const own=error instanceof Error&&((error as {safeMessage?:boolean}).safeMessage===true||error instanceof MissingVariable)?error.message:undefined;
  // A page check may compare with a value that a step read from the page, so its text is the one in the file.
  const wantedText=detail?.field==='browser'?step&&authored(step,detail).expected:detail?.expected;
  if(interrupted==='uncertain')message='Result unknown. Check for side effects before you run it again.';
  else if(detail?.thrown!==undefined)message='The page script threw: '+hide(detail.thrown);
  else if(detail?.reason==='element not found'){
    const subject=step&&authored(step,detail).subject;
    message='Element not found'+(subject&&!credentialName(subject)?': '+maskQuery(subject):'');
  }else if(interrupted==='timed_out')message=own??'Step timed out';
  else if(detail&&!detail.sensitive&&detail.reason!==undefined&&(detail.field==='body'||detail.field==='browser'||detail.field==='headers'||detail.field==='status')
    &&typeof wantedText==='string'&&/^(?:expected|unwanted) (?:text|pattern)/.test(detail.reason)){
    const [,wanted,kind]=/^(expected|unwanted) (text|pattern)/.exec(detail.reason)!;
    message=(detail.field==='headers'?'Header ':detail.field==='status'?'Status ':'')+(detail.field==='body'||detail.field==='browser'?capital(kind):kind)+' "'+wantedText+'" '+(wanted==='expected'?'not found':'found');
  }else if(detail&&!detail.sensitive&&detail.field==='status'&&typeof detail.actual==='number'){
    message='Status '+detail.actual+(detail.reason==='status must differ'?' is not allowed':detail.expected===undefined?'':', expected '+String(detail.expected));
  }else if(step&&detail?.reason==='text differs'&&!detail.sensitive){
    // Which text, and what the author expected there. What the page shows instead is never said.
    const {subject,expected}=authored(step,detail);
    message=(subject==='title'?'Title':'Text')+' differs'+
      (typeof expected!=='string'||subject!==undefined&&credentialName(subject)?'':', expected "'+expected+'"');
  }else if(detail?.reason!==undefined)message=capital(step?lateReason(step,detail.reason):detail.reason);
  else{
    let code:string|undefined;
    for(let at:unknown=error,depth=0;!code&&depth<4&&at instanceof Error;depth++,at=at.cause){
      const value=(at as {code?:unknown}).code;
      if(typeof value==='string'&&networkCode.test(value))code=value;
    }
    message=code?(opening.test(code)?'connect ':'Network error ')+code:capital(own??reasonOf(error,undefined));
  }
  const text=safe(maskQuery(mask(message)));
  return text.length>500?text.slice(0,499)+'…':text;
}

/** Put the place in the file, and what the author expected there, before the message of a step that failed while compiling. */
export function locateFailure(error:unknown,at:string|undefined,step:Record<string,unknown>){
  if(!at||!(error instanceof Error)||!['AssertionError','TimeoutError'].includes(error.name)||error.message.startsWith(at))return error;
  const {action,subject,expected}=authored(step,failureOf(error));
  // A browser step that ran out of time says why itself (covered, disabled, nothing found), in words that hold no value of the page.
  const why=error.name==='TimeoutError'&&error.message.startsWith('Browser ')?'. '+error.message:'';
  // A timeout of an AbortSignal is a DOMException, whose message has no setter.
  Object.defineProperty(error,'message',{configurable:true,writable:true,
    value:at+': '+clean(action,maskQuery)+' failed'+(expected===undefined||subject!==undefined&&credentialName(subject)?'':', expected '+shown(expected,maskQuery))+why});
  return error;
}

export interface FailureEvent {
  error:unknown; scenario:string; step:Fields; label:string; elapsedMs:number; status?:number;
  /** Every value to hide, as known now or later in the run. */
  secrets:()=>string[];
}
/** `sentence`: the line as the author wrote it, when AI compiled it into the step that failed. */
export interface Where {path:string;file:string;line?:number;sentence?:string}

/** `at`: when the step first failed that way. */
export type KeyedFailure=[key:string,row:LocalFailure,at:number];

const maxGroups=1000,printed=10;
export function collectFailures(){
  const groups=new Map<string,Omit<FailureEvent,'error'>&{detail?:Detail;reason:string;parts:ReturnType<typeof authored>;count:number;since:number}>();
  // From the threads of a run on several cores. The step is still a path there.
  const merged=new Map<string,{row:LocalFailure;at:number}>();
  return {
    add(event:FailureEvent){
      const detail=failureOf(event.error);
      const reason=lateReason(event.step,reasonOf(event.error,detail)),parts=authored(event.step,detail);
      const key=JSON.stringify([event.scenario,event.label,JSON.stringify(event.step),parts.subject,reason]);
      const group=groups.get(key);
      if(group)group.count++;
      // Labels with changing values could name endless steps. Criteria count every one of them anyway.
      else if(groups.size<maxGroups){
        // The error is dropped, and a value that will not be printed with it: either can hold a whole page.
        const {error:_,...rest}=event;
        const kept=detail&&{...detail};
        if(groups.size>=printed)delete kept?.actual;
        groups.set(key,{...rest,detail:kept,reason,parts,count:1,since:Date.now()});
      }
    },
    /** Adds what another thread collected. The same failure in two threads is one row, as on one core. */
    merge(rows:readonly KeyedFailure[]){
      for(const [key,row,at] of rows){
        const known=merged.get(key);
        // Only the first rows of each thread keep the value that is printed.
        if(known)merged.set(key,{at:Math.min(known.at,at),
          row:{...row,...known.row,failure:{...known.row.failure,count:known.row.failure.count+row.failure.count}}});
        else if(merged.size<maxGroups)merged.set(key,{row,at});
      }
    },
    /** The first to fail comes first. `where` gets the authored step, or its path when a thread collected it. */
    list(where:(scenario:string,step:Fields|string)=>Where):LocalFailure[] {
      return [...[...merged.values()].sort((a,b)=>a.at-b.at).map(({row})=>({...row,failure:{...row.failure,...where(row.failure.scenario,row.failure.path)}})),
        ...this.keyed(where).map(([,row])=>row)];
    },
    /** For `merge` in another thread. The keys hold authored text, so they are never saved or shown. */
    keyed(where:(scenario:string,step:Fields)=>Where):KeyedFailure[] {
      return [...groups].map(([key,{scenario,step,label,elapsedMs,status,secrets,detail,reason,parts,count,since}])=>{
        const mask=masker([...secrets(),...detail?.secrets??[]]);
        const sensitive=!!detail?.sensitive||parts.subject!==undefined&&credentialName(parts.subject);
        const {sentence,...at}=where(scenario,step);
        const address=(value:string)=>maskQuery(mask(value));
        const failure:StepFailure={step:clean(label,address),...at,scenario,action:clean(sentence??parts.action,address),
          ...(status!==undefined&&{status}),elapsedMs,
          ...(parts.subject!==undefined&&{subject:clean(parts.subject,address)}),
          reason:detail?.thrown===undefined?reason:clean(detail.thrown,value=>'the page script threw: '+maskQuery(thrownMasker([...secrets(),...detail.secrets??[]])(value))),
          ...(parts.expected!==undefined&&!sensitive&&{expected:typeof parts.expected==='string'?clean(parts.expected,address):shown(parts.expected,mask)}),count};
        const hide=(value:unknown)=>sensitive?'[redacted]':shown(value,mask);
        const expected=detail?.expected??parts.expected;
        return [key,{failure,...(sensitive&&{sensitive}),
          ...(detail&&'actual' in detail&&{actual:hide(detail.actual)}),
          ...(detail?.url!==undefined&&{resolvedAction:clean((detail.method?detail.method+' ':'')+detail.url,address)}),
          ...(expected!==undefined&&{resolvedExpected:hide(expected)})},since];
      });
    },
  };
}

/** Quote one argument of a printed command so that it runs as printed. */
export const shellQuote=(value:string)=>/^[\w./:@%+=,-]+$/.test(value)?value:"'"+value.replace(/'/g,"'\\''")+"'";

export function formatMeasured(actual:number|null,unit:SummaryCriterion['unit']):string {
  if(actual===null)return 'no data';
  const short=(value:number)=>String(Math.round(value*100)/100);
  if(unit==='s')return actual<1?short(actual*1000)+' ms':short(actual)+' s';
  if(unit==='%')return short(actual)+' %';
  return num(Math.round(actual*100)/100)+(unit==='bytes'?' B':'');
}

/** The value of a row, the same on every surface. */
export const measuredText=(row:SummaryCriterion):string=>row.monitor||row.status==='not checked'?'—':formatMeasured(row.actual,row.unit);

interface Reported {
  rule:string; position?:{rule:number;execution?:number}; triggered:boolean; fail?:boolean; policy?:string;
  unavailable?:boolean; skipped?:boolean; missingLabel?:string; missingFails?:boolean; actual?:number|null; unit?:SummaryCriterion['unit'];
  written?:{timeframe?:string};
}
/** `journey`: a journey rule with no data fails the run, unless it has a time window and its label was seen. */
export function criterionLines(rows:readonly Reported[],{journey=false,stopped=false}={}):SummaryCriterion[] {
  return rows.map((row,index)=>{
    // Only monitor rows carry a policy. They have no measured value of their own.
    const monitor=row.policy!==undefined;
    const fail=row.fail??row.policy!=='warn';
    const unmeasured=!!row.unavailable&&(row.actual??null)===null;
    // A written `0s` is no window.
    const windowed=/[1-9]/.test(row.written?.timeframe??'');
    const status:CriterionStatus=stopped?'not checked':row.skipped?'no data':row.triggered?fail?'failed':'notice':
      row.missingFails||journey&&fail&&unmeasured&&(!windowed||row.missingLabel)?'failed':row.missingLabel?'no data':
      monitor?row.unavailable?'no data':'ok':unmeasured?'no data':'ok';
    return {rule:redactResultText(row.rule),position:row.position??{rule:index+1},status,
      actual:row.actual??null,unit:row.unit??'count',...(monitor&&!row.unavailable&&{monitor:true as const})};
  });
}

export function criteriaTable(rows:readonly SummaryCriterion[]):string {
  if(!rows.length)return '';
  const cells=[['Result','Fails when','Actual'],...rows.map(row=>[row.status==='failed'?'FAILED':row.status,safe(row.rule),
    measuredText(row)])];
  const [first,second]=[0,1].map(column=>Math.max(...cells.map(row=>width(row[column]!)))+2);
  return '\nFailure criteria\n'+cells.map(row=>'  '+pad(row[0]!,first!)+pad(row[1]!,second!)+row[2]!+'\n').join('');
}

const duration=(ms:number)=>ms<1000?ms+' ms':Math.round(ms/100)/10+' s';
// These reasons say nothing beyond "expected X, got Y".
const plain=new Set(['JSON value differs','unexpected status','text differs','expected text not found']);

export function failureBlocks(failures:readonly LocalFailure[],{values,inspect,unicode=true}:{values:boolean;inspect:string;unicode?:boolean}):string {
  let out='';
  for(const {failure:f,actual,resolvedAction,resolvedExpected,sensitive} of failures.slice(0,printed)){
    out+='\n'+(unicode?'✗ ':'x ')+safe(f.step)+'   '+safe(f.file)+(f.line===undefined?'':':'+f.line)+
      (f.count>1?'   '+num(f.count)+' times':'')+'\n';
    out+='  '+(values&&resolvedAction||f.action)+
      (f.status===undefined?' after ':' '+(unicode?'→':'->')+' '+f.status+' in ')+duration(f.elapsedMs)+'\n';
    const expected=sensitive?resolvedExpected&&'[redacted]':values?resolvedExpected:f.expected;
    const parts=[
      expected!==undefined&&'expected '+(values||sensitive?expected:JSON.stringify(expected)),
      actual!==undefined&&(values?'got '+actual:'value hidden in CI'),
    ].filter(Boolean).join(', ');
    const detail=!parts?f.reason:plain.has(f.reason)?parts:f.reason+', '+parts;
    out+='  '+(f.subject===undefined?'':f.subject+'  ')+detail+'\n';
  }
  if(failures.length>printed)out+='\n'+num(failures.length-printed)+' more failed step'+(failures.length===printed+1?'':'s')+': '+inspect+'\n';
  return out;
}

/** The lines after the verdict. `compare` only when `miniperf inspect` alone opens this run. */
export function closingLines({directory,startedAt,inspect,end,samples,compare}:
  {directory:string;startedAt:string;inspect:string;end:'passed'|'failed'|'stopped';samples:number;compare:boolean}):string {
  // Names this run, also after later ones.
  const near=relative(process.cwd(),directory);
  const name=createHash('sha256').update(directory+'\n'+startedAt).digest('hex').slice(0,8);
  return ['Results: '+directory,
    end==='failed'&&'Next: '+inspect,
    samples>0&&'Report: '+miniperf+' inspect '+shellQuote(near.startsWith('..')||isAbsolute(near)?directory:near)+' --html report-'+name+'.html',
    end==='failed'&&compare&&'Compare with the run before: '+miniperf+' inspect --compare',
  ].filter(Boolean).join('\n')+'\n';
}

async function replace(path:string,content:string){
  const next=path+'.'+randomUUID();
  try{
    await writeFile(next,content,{flag:'wx',mode:0o600});
    await rename(next,path);
  }finally{await rm(next,{force:true});}
}
export async function writeRunSummary(directory:string,summary:RunSummary){
  await replace(join(directory,'run-summary.json'),JSON.stringify(published('run-summary',summary))+'\n');
}
/** `.miniperf/last-run`: this run, then the run before. Undefined when it could not be written. */
export async function writeLastRun(cwd:string,directory:string):Promise<{previous:boolean}|undefined> {
  const file=join(cwd,'.miniperf','last-run');
  try{
    const earlier=(await readFile(file,'utf8').catch(()=>'')).split('\n').find(line=>line&&line!==directory);
    await mkdir(join(cwd,'.miniperf'),{recursive:true});
    await replace(file,directory+'\n'+(earlier?earlier+'\n':''));
    return {previous:!!earlier};
  }catch{return;}
}
