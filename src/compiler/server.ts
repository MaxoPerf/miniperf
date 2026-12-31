// The compiler for a server: sentences in, steps out, on a page that the caller has already opened.
// Node only. The browser-safe line reader stays in `./index.js`.
import {ownScript,addressesIn} from '../journey/line-steps.js';
import {certainFlowCall} from '../journey/prompt-source.js';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {flowQuestion,matchFlows,useLine,type FlowUse} from '../journey/flow-match.js';
import {copyFile,mkdir,mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {LineCounter,parse,parseDocument,stringify} from 'yaml';
import type {Page} from 'playwright-core';
import {compileJourney} from '../journey/api.js';
import {childSlots} from '../journey/control.js';
import {written} from '../journey/deterministic.js';
import {condition} from '../journey/conditions.js';
import {importAIEditorLines,type AIEditorLine} from '../journey/import-ai.js';
import {checkedSession,type PageSession} from '../journey/page-session.js';
import type {CompileQuestion,QuestionHandler} from '../journey/questions.js';
import {secretForms} from '../journey/http-evidence.js';
import {holdsSecret,redactor} from '../journey/page-look.js';
import {failureOf,rowMessage,thrownMasker} from '../journey/failures.js';
import {interruption} from '../journey/outcomes.js';
import type {Predicate} from '../journey/predicate.js';
import {lockRows} from '../journey/compile.js';
import type {ControlRow,LockRow,ScenarioLock} from '../journey/lock-for.js';
export {stepLines,type StepLine} from '../journey/step-lines.js';

type Row=Record<string,unknown>;
type Provider={compile?:(...args:never[])=>Promise<unknown[]>;
  /** One question to the AI. With it, a sentence that means a flow of `flows` is asked about before it is compiled. */
  ask?:(prompt:string,data:string,signal?:AbortSignal)=>Promise<unknown>;
  /** Turns the question of an If or While into a rule over the page, once. */
  compilePredicate?:(...args:never[])=>Promise<unknown>;
  /**
   * Decides the question of an If or While on the open page, when `compilePredicate` is absent or answers `needs-runtime`.
   * It gets the question and the evidence of the page, and answers `{schemaVersion:3,kind:'decision',observationId,value}`.
   */
  decideControl?:(...args:never[])=>Promise<unknown>;
  includeOwner?:boolean;replies?:2;
  /** false: no picture of the page is made or offered to this provider. */
  supportsVision?:boolean;
  /** The name that the lock rows keep for what this provider compiled. */
  providerId?:string;
  /** Tokens used so far. Needed only for `budget.tokens`. */
  tokens?:()=>number};
/** The AI provider contract of `compileJourney`, plus the optional token counter. */
export type CompileProvider=Provider;

export interface CompileLine{lineId:string;text:string;depth?:number;mode?:'auto'|'compiled'|'compile-on-run'|'runtime';guidance?:string[];pin?:AIEditorLine['pin'];skip?:boolean}
export type ParameterType='string'|'number'|'boolean'|'secret'|'inferred';
/** A flow that a `Use name` line calls: sentences to compile, or steps that are done. */
export interface CompileFlow{
  name:string;
  /** What the flow does, in a few words. It helps to recognise a sentence that means the flow. */
  description?:string;
  parameters?:Record<string,ParameterType|{type:ParameterType;default?:string|number|boolean}>;
  outputs?:string[];
  mode?:CompileLine['mode'];
  lines?:CompileLine[];
  /** Rows as a flow file holds them, also with `use`. Give these or `lines`. */
  steps?:Row[];
}
export interface LineResult{lineId:string;status:'compiled'|'reused'|'runtime'|'question'|'failed'|'skipped';steps:Row[];
  /**
   * `kind: 'flow'`: the sentence means a saved flow. A choice with `use` calls it, with these arguments: answer with its id, or send the line back
   * as that `Use` line. The choice `no` compiles the sentence.
   */
  question?:{id:string;kind?:'flow';text:string;choices?:{id:string;label:string;use?:string;with?:Record<string,string>}[]};
  /**
   * Why a failed line failed, in one word, beside its `error`: `timeout` (a time limit of the page ran out), `not-found` (no element, option or
   * target matches), `ambiguous` (several elements match, and nothing was clicked or typed), `assertion` (a check found something else),
   * `refused` (a rule of the compile forbids it: an origin, a secret, a line that uses a variable that only a later line sets), `budget`
   * (the budget of the caller is used up), `provider` (the provider of the AI failed), `flow_cycle` (the line calls a flow that uses itself) or `runtime-page` (the line needs a page that the compile
   * does not have, because a line of mode `runtime` before it does not run here). A failed line with none of these has no `reason`.
   */
  reason?:'timeout'|'not-found'|'ambiguous'|'assertion'|'refused'|'budget'|'provider'|'runtime-page'|'flow_cycle';
  /**
   * The rows of this line as `miniperf compile` writes them to the lock, without their hashes. `lockFor` of the package turns them into a lock file.
   * Absent for a line that nothing was compiled for, such as a line with saved steps.
   */
  lock?:ScenarioLock;
  /**
   * On the header of an If or While that the compile turned into a fixed rule over the page: the rule (`{version:1|2,domain:'browser',cases}`).
   * A run reads it without AI. It is absent when the condition is an expression of the step language or is decided while the test runs.
   */
  condition?:Predicate;
  /** On a line of status `runtime`: whether it checks (`assert`), acts (`act`, a click) or reads or types. It is the kind that the run uses. */
  kind?:'assert'|'act'|'read'|'type';
  error?:string;
  /** The steps hold a page script that the provider wrote. It was not run. Send the line back in `base` to run it. */
  needsReview?:boolean;
  /**
   * The sentence says that the target or the value changes from run to run ("whatever it is called today"). The steps are the ones for the page as it
   * is now; this is a hint for the caller, who may run the line with Runtime AI. It never makes the line a Runtime AI line.
   */
  runtimeHint?:{instruction:string;why:string};
  /** Elements of `pages` (as `page.element`) that a step of the line uses. Only on a Playwright page. */
  pageElements?:string[];
  /**
   * The line is in a branch or a loop body that did not run in this call. Its steps are the saved ones, or were compiled against the page
   * as it was and not run, so the page did not check them.
   */
  notRun?:true}
export interface CompileLinesInput{
  lines:CompileLine[];
  /**
   * Saved steps of earlier lines: the caller's own reviewed rows, one or more per line, of any kind that a steps file accepts, also blocks
   * (if, repeat, for-each) as rows. They are not sent to the provider and not compared with the sentence. They come back unchanged as `reused`,
   * and run on the page again unless the line is in `applied`. A saved step that fails on the page fails its line with its error. The destination
   * of a `go`, `openWindow` or `request` row has to be in `origins`, in the sentence of the line, or the value of a config, tunnel or vs reference.
   */
  base?:{lineId:string;steps:Row[];keep?:boolean}[];
  /**
   * The compile is the one at the start of a run. A line of mode `runtime` that has saved steps in `base` comes back as `runtime` with
   * these steps, and a saved step that failed on the page is tried once more from its sentence, as the provider would compile it. The new steps
   * are not tried again. A `base` entry with `keep: true` is never tried again: if its saved steps fail, the line fails.
   */
  onRun?:boolean;
  /** Lines that already ran on the open page. They are not run again. */
  applied?:string[];
  only?:string;upTo?:string;
  /**
   * An open Playwright page, or a `PageSession`: a page that answers JSON messages, such as the Chrome of a customer.
   * It covers its fields and secrets before it takes a screenshot. Over messages there is no DOM and no messages of the browser, and no frames, scripts, files, header rules,
   * requests or controls.
   */
  page:Page|PageSession;
  /**
   * Origins that the page may visit, beside those the lines name and the origin the page is on. The entry `"*"` lets links lead to any address of
   * http and https: a sign-in or a payment often lives on another site. A secret is still typed only on a page of an origin that is named.
   */
  origins?:string[];
  /** What happens to page code that the provider wrote as a last resort: `hold` (default) returns it and stops, `run` runs it and goes on. */
  scripts?:'hold'|'run';
  directive?:string;notes?:string[];
  runtime:{allowed:boolean;reason?:string};
  provider:CompileProvider;
  /** Typed by name. A value is only masked and used on the page. */
  secrets:{name:string;value:string}[];
  /**
   * Names that a line may use, with their values. `data` is a column as `set.column` with the value of the first row; `env` is a value that the platform
   * injects (`${env.NAME}`); `variable` is a variable that an earlier script forwarded (`${name}` or `@name`). The value of `secret`, `data` and
   * `env` is always hidden from the provider, events, results and errors, and is only typed on the page. `masked: true` hides the value of any
   * other kind in the same way (a `config`, `tunnel`, `vs` or `variable` value that must stay secret).
   */
  references:{kind:'secret'|'config'|'data'|'tunnel'|'vs'|'env'|'variable';name:string;value?:string;masked?:boolean}[];
  flows:CompileFlow[];
  pages:Record<string,unknown>;
  /**
   * Files that a line may upload, by the name the line writes (`Upload avatar.png to the file field`), each a path of a
   * regular file on this machine of at most 25 MB. They are copied into the private folder of the compile for its length.
   */
  files?:{name:string;path:string}[];
  /** Question id to answer. A choice id, its label or free text. */
  answers?:Record<string,string>;
  onEvent(event:{lineId:string;type:'started'|'activity'|'finished';activity?:string;result?:LineResult}):void;
  budget?:{tokens?:number;calls?:number};
  /**
   * How long to wait, in milliseconds, for a busy notice (`aria-busy`, a progress bar) that a line brought up and that is still there when the
   * next action is due. When it ends, the line gets a step that waits for that in a run. 30 seconds without it; 0 does not wait.
   */
  busyTimeout?:number;
  /** Awaited before each action on the page and before each call of the provider. A rejection ends the compile with that error. */
  beforeStep?():Promise<void>;
  signal:AbortSignal;
}
export interface CompileLinesOutput{lines:LineResult[];usage:{calls:number;tokens?:number};engineVersion:string;
  /** What the lines stored, as references for the next call. The `value` of a masked entry is not enumerable, so it is never serialized or logged. */
  stored?:CompileLinesInput['references']}

const version=(JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')) as {version:string}).version;
const NAME=/^[A-Za-z_][\w-]*$/;
const SCENARIO='main';

class Asked extends Error{constructor(readonly question:CompileQuestion,readonly lineId:string){super('The compile asks a question');}}
class OverBudget extends Error{}
/** A line holds a script that the provider wrote. The compile ends there, as it does at a question. */
class Held extends Error{}

const questionId=(lineId:string,question:{prompt:string;options:{id:string;label:string}[]})=>
  'q-'+createHash('sha256').update(JSON.stringify([lineId,question.prompt,question.options.map(o=>o.label)])).digest('hex').slice(0,16);

const isSession=(page:Partial<Page&PageSession>)=>typeof page?.context!=='function'&&typeof page?.snapshot==='function'&&typeof page.execute==='function'&&
  typeof page.count==='function'&&typeof page.findText==='function';

function check(input:CompileLinesInput){
  const page=input.page as Partial<Page&PageSession>;
  if(!isSession(page)){
    if(typeof page?.context!=='function'||typeof page.goto!=='function')throw Error('page must be an open Playwright page or a page session');
    if(page.isClosed?.())throw Error('The page is closed');
  }
  const ids=new Set<string>();
  for(const line of input.lines){
    if(ids.has(line.lineId))throw Error('Two lines have the id '+line.lineId);
    ids.add(line.lineId);
  }
  for(const id of [input.only,input.upTo,...input.applied??[],...(input.base??[]).map(row=>row.lineId)])
    if(id!==undefined&&!ids.has(id))throw Error('Unknown line '+id);
  if(input.only!==undefined&&input.upTo!==undefined)throw Error('Choose only or upTo, not both');
  for(const secret of input.secrets)if(!NAME.test(secret.name))throw Error('A secret name is a plain word: '+secret.name);
  for(const ref of input.references){
    if(ref.kind==='data')dataName(ref.name);
    else if(!NAME.test(ref.name))throw Error('A reference name is a plain word: '+ref.name);
    if(ref.kind==='data'&&typeof ref.value!=='string')throw Error('A data reference needs the value of the first row: '+ref.name);
    if((ref.kind==='env'||ref.kind==='variable')&&typeof ref.value!=='string')throw Error('A '+ref.kind+' reference needs its value: '+ref.name);
    if(ref.masked!==undefined&&typeof ref.masked!=='boolean')throw Error('masked is true or false: '+ref.name);
  }
}
/** A data reference is named `set.column`, as a steps file reads it: `${data.set.column}`. */
function dataName(name:string){
  const [set,column,...more]=name.split('.');
  if(!NAME.test(set??'')||!NAME.test(column??'')||more.length)throw Error('A data reference is a set and a column, as set.column: '+name);
  return [set,column] as const;
}

/** Walks steps like the compiler does, so a path of its events becomes the id of a line. */
function pathIds(steps:unknown[],parent:string,into:Map<string,string>){
  for(const [index,row] of steps.entries()){
    const step=row as Row,path=parent+'['+index+']';
    if(typeof step.id==='string')into.set(path,step.id);
    for(const slot of childSlots(step))pathIds(slot.steps,path+'.'+slot.key,into);
  }
}

const WORD='[A-Za-z_][\\w.-]*';
const value=(raw:string)=>{
  const text=raw.trim().replace(/^(["'])(.*)\1$/,'$2');
  return /^@[A-Za-z_]\w*$/.test(text)?'${'+text.slice(1)+'}':text;
};
/**
 * Sentences that are one step and need nothing from the page. A compiled line cannot hold them, so they become
 * the step of the same name in a MiniPerf file. They are never sent to the provider.
 */
export function directiveStep(text:string):Row|undefined{
  const line=text.trim().replace(/[.!]+$/,'');
  if(/^(?:please )?(?:clear|delete|remove) (?:all |the |all the )?(?:browser )?cookies$/i.test(line))return {clearCookies:true};
  let match=new RegExp('^set (?:the )?cookie ('+WORD+') to (.+)$','i').exec(line);
  if(match)return {setCookie:{cookie:match[1],value:value(match[2])}};
  match=new RegExp('^(?:remember|store|save) (?:the )?cookie ('+WORD+') as @([A-Za-z_]\\w*)$','i').exec(line);
  if(match)return {storeCookie:match[1],save:match[2]};
  match=new RegExp('^(?:remember|store|save) (?:the )?(local|session)Storage (?:value |item )?('+WORD+') as @([A-Za-z_]\\w*)$','i').exec(line);
  if(match)return {storeStorage:{area:match[1].toLowerCase(),key:match[2]},save:match[3]};
  // The reader of sentences refuses the signs of an expression, so it is read here.
  return written(text)?.[0] as Row|undefined;
}
/** "Type the password using the secret CODE" is the line that already compiles: the secret by name, into the field. */
const bySecret=(text:string)=>{
  const match=/^(?:type|enter) (?:the )?(.+?) (?:using|with) (?:the )?secret ([A-Za-z_]\w*)$/i.exec(text.trim().replace(/[.!]+$/,''));
  return match?{field:match[1],name:match[2]}:undefined;
};

/** "log in with secrets using ${secret.A}": the noun makes the sentence look like one that holds a value. The reference says all it does. */
const bareSecretNouns=(text:string)=>text.replace(/\b(?:secrets?|credentials?)\s+(?:(?:using|named|called|are|is)\s+)?(?=\$\{secret\.)/gi,'');
/** "Type the password" names no secret. Which one is meant is asked, never guessed. */
const unnamedSecret=(text:string)=>{
  const match=/^(?:please )?(?:type|enter|input|fill in) (?:the |my |our |a )?(password|passcode|passphrase|pin|one[- ]time code|(?:api |access )?(?:token|key)|secret)(?: (?:in|into) (?:the )?(.+?)(?: field)?)?$/i.exec(text.trim().replace(/[.!]+$/,''));
  return match?{noun:match[1],field:match[2]??match[1]}:undefined;
};
/** What a page shows while it works on something without any request: a run sees none of it unless a step waits for its end. */
const BUSY=['[aria-busy="true"]','[role="progressbar"]'];
/**
 * Finds the busy notice that a line brought up and that is still there when the next action is due, and waits for its end. A notice that was
 * there before, or that does not end in time, is not waited for in a run. `next` is awaited before each action and each call of the provider.
 */
function busyWatch(look:()=>Promise<boolean[]>,limit:number,signal:AbortSignal){
  const waits=new Map<string,string>();
  let last:{owner?:string;before:boolean[]}|undefined;
  return {waits,async next(owner:string|undefined){
    const was=last;
    last=undefined;
    try{
      let now=await look();
      const fresh=was?.owner&&was.owner!==owner?now.findIndex((shown,i)=>shown&&!was.before[i]):-1;
      if(fresh>=0){
        const end=Date.now()+limit;
        while(now[fresh]&&Date.now()<end&&!signal.aborted){await delay(Math.min(250,limit));now=await look();}
        if(!now[fresh])waits.set(was!.owner!,BUSY[fresh]);
      }
      // A line with several actions keeps the look from before its first one.
      last={owner,before:was&&was.owner===owner?was.before:now};
    }catch{/* The action that follows says in its own words what is wrong with the page. */}
  }};
}

/** The kind of a line that decides while the test runs, read by the code that imports it for a run. */
function runtimeKind(line:CompileLine):LineResult['kind']|{error:string}{
  try{
    const {yaml}=importAIEditorLines([{lineId:line.lineId,text:line.text,transaction:'Main',executionMode:'runtime',...(line.guidance?.length?{guidance:line.guidance}:{})}]);
    const found=(function look(value:unknown):unknown{
      if(Array.isArray(value))return value.map(look).find(Boolean);
      if(value&&typeof value==='object'){
        const row=value as Row;
        return row.ai??Object.values(row).map(look).find(Boolean);
      }
    })((parse(yaml) as {scenarios:Record<string,unknown>}).scenarios[SCENARIO]) as {action?:LineResult['kind']}|undefined;
    return found?.action??{error:'This line has no kind that a run can decide'};
  }catch(error){return {error:String((error as Error)?.message??error)};}
}
const names=(text:string)=>[...new Set([...text.matchAll(/(?<![\w@])@([A-Za-z_]\w*)|\$\{([A-Za-z_][\w-]*)\}/g)].map(found=>found[1]??found[2]))];
/** The variables that a line sets: its saved rows (also nested ones) and the words "as @name". */
function writes(line:CompileLine,rows:Row[]|undefined){
  const found=new Set<string>();
  const walk=(steps:unknown[])=>{
    for(const row of steps as Row[]){
      if(typeof row.save==='string')found.add(row.save);
      for(const slot of childSlots(row))walk(slot.steps);
    }
  };
  walk(rows??[]);
  for(const match of line.text.matchAll(/\bas @([A-Za-z_]\w*)/gi))found.add(match[1]);
  return found;
}
/** What a step needs no page for: the same list that the compiler of the platform keeps. */
const INDEPENDENT=new Set(['go','resizeWindow','pauseFor','storeString','echoString','resetVariables']);
const navigates=(text:string)=>/^(?:go to|open|navigate to|visit)\s+(?:the\s+)?(?:page\s+)?https?:\/\/\S+$/i.test(text.trim().replace(/[.!]+$/,''));
const independent=(text:string,rows:Row[]|undefined)=>rows?.length
  ?rows.every(row=>Object.keys(row).some(key=>INDEPENDENT.has(key)))
  :navigates(text)||/^wait\s+(?:for\s+)?\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|seconds?|minutes?)$/i.test(text.trim().replace(/[.!]+$/,''));

/** One word for why a line failed, from the error that stopped it and the text that it gave. */
function reasonOf(error:unknown,text:string,provider:string|undefined):LineResult['reason']{
  const state=(error as {targetState?:string}|undefined)?.targetState,name=(error as Error|undefined)?.name;
  if(provider&&text.includes(provider)||/compile provider failed/i.test(text))return 'provider';
  if(state==='several'||/\bmatches (?:[2-9]|\d\d+) elements\b|several elements|strict mode/i.test(text))return 'ambiguous';
  if(state==='not found'||failureOf(error)?.reason==='element not found'||
    /\bmatches 0 elements\b|not in the current view|no selector finds|nothing matches|no locator matches|is not an observed target|has no option|not found/i.test(text))return 'not-found';
  if(name==='AssertionError'||failureOf(error)?.field==='browser'||/assertion|check for ".*" failed/i.test(text))return 'assertion';
  if(name==='TimeoutError'||interruption(error)==='timed_out'||/timed out/i.test(text))return 'timeout';
  if(/\borigins?\b|\bReview\b|not allowed|refus|--trust-tools|may only|cannot set/i.test(text))return 'refused';
}

type Piece={lineId:string;text:string;depth?:number;mode?:CompileLine['mode'];guidance?:string[];pin?:CompileLine['pin'];sentence?:true};
function rows(lines:Piece[]):AIEditorLine[]{
  return lines.map(line=>({lineId:line.lineId,text:directiveStep(line.text)?'Wait 1s':line.text,transaction:'Main',...(line.depth?{depth:line.depth}:{}),
    ...(line.mode?{executionMode:line.mode}:{}),...(line.guidance?.length?{guidance:line.guidance}:{}),...(line.sentence?{sentence:true as const}:{})}));
}
const reasonText=(error:unknown)=>String((error as Error)?.message??error).replace(/^AI instructions line \d+: /,'');
/** Why the sentence of a line cannot be compiled, whatever the page shows: it holds a password, or it is no plain instruction. */
function refusal(line:Piece,body:Piece[]):string|undefined{
  if(/^(?:otherwise|else)\b/i.test(line.text.trim()))return;
  const script=body.length>0&&!/^(?:if|repeat|while|for)\b/i.test(line.text.trim()),depth=line.depth??0;
  const under=script?body.map(item=>({...item,depth:(item.depth??0)-depth})):body.length?[{lineId:'body',text:WAIT,depth:1}]:[];
  try{importAIEditorLines(rows([{...line,depth:0},...under]));}catch(error){
    // How the lines are indented is a matter of the whole text, and ends the call.
    const text=reasonText(error);
    return /^(?:Indent only|Expected an indented)/.test(text)?undefined:text;
  }
}
/** What a line that does not run in this call stands for in the project. It runs nothing and needs no page. */
const NOTHING:Row={assert:'1 == 1'};
const WAIT='Wait 1s';
/** An If or While whose question is not an expression of the step language. */
const aiControl=(text:string)=>{
  const head=/^(?:if|while)\s+(.*?):?$/i.exec(text.trim())?.[1];
  if(head===undefined)return false;
  try{condition(head);return false;}catch{return true;}
};
const TRUE='1 == 1',FALSE='1 == 2';

/** What the project holds for one line. */
interface Place{
  line:Piece;
  /** Steps of the caller that take the place of the sentence. */
  rows?:Row[];
  /** A header that does not run in this call: its branch is taken without asking, or none runs. */
  branch?:'taken'|'untaken'|'dormant';
}

/** The steps of the sentences of a flow. A sentence that is one step by itself is written as that step. */
function flowSteps(lines:CompileLine[]):unknown[]{
  const {yaml}=importAIEditorLines(rows(lines));
  const {steps}=(parse(yaml) as {scenarios:Record<string,{steps:unknown[]}>}).scenarios[SCENARIO];
  const directives=new Map(lines.flatMap(line=>{const step=directiveStep(line.text);return step?[[line.lineId,step] as const]:[];}));
  const place=(list:unknown[])=>{
    for(const [index,row] of list.entries()){
      const step=row as Row,own=directives.get(String(step.id));
      if(own)list[index]={...own,id:step.id};
      for(const slot of childSlots(step))place(slot.steps);
    }
  };
  place(steps);
  return steps;
}

/** The project the compile reads. Every secret appears by name only. */
function project(input:CompileLinesInput,places:Place[]){
  const {yaml}=importAIEditorLines(rows(places.map(place=>place.line)));
  const doc=parse(yaml) as {scenarios:Record<string,{steps:unknown[]}>};
  const own=new Map(places.map(place=>[place.line.lineId,place] as const));
  const place=(steps:unknown[])=>{
    for(let index=steps.length-1;index>=0;index--){
      const step=steps[index] as Row,mine=own.get(String(step.id));
      const slots=childSlots(step);
      for(const slot of slots)place(slot.steps);
      if(!mine)continue;
      if(slots.length&&!mine.rows){
        // A header that does not run: its condition is fixed here, and nobody is asked.
        if(mine.branch&&step.if!==undefined){
          delete step.directives;
          step.if=mine.branch==='taken'?TRUE:FALSE;
          if(mine.branch==='dormant')steps[index]={if:FALSE,then:[{...step,if:TRUE}]};
        }else if(mine.branch==='dormant')steps[index]={if:FALSE,then:[step]};
      }else if(mine.rows||mine.branch){
        // A header that has no block (a script) and does not run is nothing, like the lines around it.
        const id=String(step.id),list=mine.rows??[NOTHING];
        steps.splice(index,1,...list.map((row,at)=>({...row,id:at===list.length-1?id:id+'.'+(at+1)})));
      }
    }
  };
  place(doc.scenarios[SCENARIO].steps);
  const config:Record<string,string>={};
  const tunnel:Record<string,string>={};
  // A data reference gives the project the name of its column and nothing else: the value stays in memory.
  const datasets:Record<string,{rows:Row[];exhaustion:'reuse'}>={};
  for(const ref of input.references){
    if(ref.kind==='data'){
      const [set,column]=dataName(ref.name);
      (datasets[set]??={rows:[{}],exhaustion:'reuse'}).rows[0][column]='';
      continue;
    }
    if(ref.value===undefined)continue;
    // A masked value stays in memory: the file names it as an env value, and the compile gets it there.
    if(ref.kind==='config')config[ref.name]=ref.masked?'${env.'+hidden(ref)+'}':ref.value;
    else if(ref.kind==='vs')config['vs_'+ref.name]=ref.masked?'${env.'+hidden(ref)+'}':ref.value;
    else if(ref.kind==='tunnel')tunnel[ref.name]=ref.value;
  }
  const guidance=[input.directive,...input.notes??[]].filter((text):text is string=>!!text?.trim());
  return {doc:{version:1,...(Object.keys(config).length?{config}:{}),...(Object.keys(datasets).length?{datasets}:{}),...(guidance.length?{directives:guidance}:{}),
    scenarios:doc.scenarios,execution:[{scenario:SCENARIO,iterations:1}]},tunnel};
}

const hidden=(ref:{kind:string;name:string})=>'MASKED_'+ref.kind+'_'+ref.name.replace(/\W/g,'_');
/** `${vs.NAME}` is written to the project as a config value, and given back as it was written. */
const toConfig=(text:string)=>text.replace(/\$\{vs\.([A-Za-z_][\w-]*)\}/g,'${config.vs_$1}');
const viaConfig=(rows:Row[])=>JSON.parse(toConfig(JSON.stringify(rows))) as Row[];
const fromConfig=(rows:Row[])=>JSON.parse(JSON.stringify(rows).replace(/\$\{config\.vs_([A-Za-z_][\w-]*)\}/g,'${vs.$1}')) as Row[];
const urlsIn=(text:string)=>addressesIn(text).map(address=>URL.parse(address)?.origin).filter((origin):origin is string=>!!origin&&origin!=='null');
const hasControl=(steps:unknown[]):boolean=>steps.some(row=>{
  const step=row as Row;
  return !!step.if&&typeof step.if==='object'&&'ai' in (step.if as object)||childSlots(step).some(slot=>hasControl(slot.steps));
});

/**
 * Compiles lines on the page of the caller and returns the steps of each line.
 *
 * The page is used and never closed. Nothing waits in memory: a question ends the call at its line, and the next call
 * carries `answers`. What a restart of the caller loses is the state of the compiler: frames, extra tabs and variables
 * that earlier lines set. Pass `applied` (lines that already ran on the page) and `base` (their steps) to go on from the page as it is.
 * A line of mode `runtime` is not compiled: it is returned as `runtime` with its saved steps if it has any, or as `failed` when `runtime.allowed` is false.
 * Script lines that the provider wrote come back with `needsReview: true` and are not run; the call ends there. With `scripts: 'run'` they run in
 * the page like any step, the call goes on, and the line still says `needsReview`.
 * `budget.tokens` needs a provider that has `tokens()`.
 * An If or While that the AI decides is decided here, with `compilePredicate` or `decideControl` of the provider, at the page as the lines before it left it.
 * The lines of a branch or loop body that does not run come back with `notRun: true`.
 */
export async function compileLines(input:CompileLinesInput):Promise<CompileLinesOutput>{
  const stored:Record<string,{value:string;masked:boolean}>={};
  const first=await compileOnce(input,stored);
  const withStored=(out:CompileLinesOutput):CompileLinesOutput=>{
    const list=Object.entries(stored).map(([name,{value,masked}])=>
      Object.defineProperty({kind:'variable' as const,name,masked} as CompileLinesInput['references'][number],'value',{value,enumerable:!masked}));
    return list.length?{...out,stored:list}:out;
  };
  if(!input.onRun)return withStored(first);
  // Compile on run: a saved step that failed on the page is tried once more from its sentence. The lines before it are not run again.
  let result=first,base=input.base??[];
  const tried=new Set<string>();
  for(;;){
    const at=result.lines.findIndex(line=>line.status==='failed'&&!['budget','refused','provider','runtime-page'].includes(line.reason??'')&&!line.question&&!tried.has(line.lineId)&&
      base.some(row=>row.lineId===line.lineId&&row.steps.length&&!row.keep)&&!input.applied?.includes(line.lineId)&&
      input.lines.find(item=>item.lineId===line.lineId)?.mode!=='runtime');
    if(at<0)return withStored(result);
    const failed=result.lines[at];
    tried.add(failed.lineId);
    const before=result.lines.slice(0,at),done=new Set(before.map(line=>line.lineId));
    base=[...base.filter(row=>row.lineId!==failed.lineId&&!done.has(row.lineId)),...before.map(line=>({lineId:line.lineId,steps:line.steps}))];
    // The lines before the failed one are not run again, so what they stored goes back in as variables. One budget of calls covers all passes.
    const again=await compileOnce({...input,base,
      ...(input.budget?.calls!==undefined?{budget:{...input.budget,calls:Math.max(0,input.budget.calls-result.usage.calls)}}:{}),
      references:[...input.references.filter(ref=>ref.kind!=='variable'||!(ref.name in stored)),...Object.entries(stored).map(([name,row])=>({kind:'variable' as const,name,...row}))],
      applied:[...new Set([...input.applied??[],...done])],
      onEvent:event=>{if(!done.has(event.lineId))input.onEvent(event);}},stored);
    result={lines:[...before,...again.lines.filter(line=>!done.has(line.lineId))],
      usage:{calls:result.usage.calls+again.usage.calls,...(again.usage.tokens!==undefined||result.usage.tokens!==undefined?{tokens:again.usage.tokens??result.usage.tokens}:{})},
      engineVersion:version};
  }
}

async function compileOnce(input:CompileLinesInput,stored?:Record<string,{value:string;masked:boolean}>):Promise<CompileLinesOutput>{
  check(input);
  if(input.budget?.tokens!==undefined&&typeof input.provider.tokens!=='function')
    throw Error('budget.tokens needs a provider that reports its tokens');
  const refused=new AbortController();
  const signal=AbortSignal.any([input.signal,refused.signal]);
  // A refusal ends the whole compile, as a cancel does. Nothing may try again or turn it into a failed line.
  const beforeStep=input.beforeStep&&(async()=>{
    try{await input.beforeStep!();}catch(error){refused.abort(error);throw error;}
    signal.throwIfAborted();
  });
  const remote=isSession(input.page as Partial<Page&PageSession>)?checkedSession(input.page as PageSession,signal):undefined;
  const page=input.page as Page;
  signal.throwIfAborted();

  // The depth rules hold for the whole text, also when one line is compiled: only a block header keeps its words for this check.
  const deeper=(index:number)=>(input.lines[index+1]?.depth??0)>(input.lines[index].depth??0);
  const bodyOf=(index:number)=>{
    const next=input.lines.slice(index+1).findIndex(line=>(line.depth??0)<=(input.lines[index].depth??0));
    return input.lines.slice(index+1,next<0?undefined:index+1+next);
  };
  // A header with a sentence that is refused fails as a line, further down. Here it only has to be a header.
  importAIEditorLines(rows(input.lines.map((line,index)=>deeper(index)?refusal(line,bodyOf(index))===undefined?line:{lineId:line.lineId,text:'If '+TRUE+':',...(line.depth?{depth:line.depth}:{})}:{lineId:line.lineId,text:WAIT,...(line.depth?{depth:line.depth}:{})})));

  const applied=new Set(input.applied??[]);
  const base=new Map((input.base??[]).map(row=>[row.lineId,row.steps]));
  const results=new Map<string,LineResult>();
  const locks=new Map<string,ScenarioLock>();
  const emit=(found:LineResult)=>{
    const lock=found.status==='compiled'||found.status==='runtime'?locks.get(found.lineId):undefined;
    const result=lock?{...found,lock}:found;
    results.set(result.lineId,result);input.onEvent({lineId:result.lineId,type:'finished',result});
  };

  // The part of the lines that this call looks at.
  const target=input.only??input.upTo;
  const end=target===undefined?input.lines.length:input.lines.findIndex(line=>line.lineId===target)+1;
  const scope=input.lines.slice(0,end);
  const work=new Set<string>();
  for(const line of scope){
    if(line.skip){emit({lineId:line.lineId,status:'skipped',steps:[]});continue;}
    if(applied.has(line.lineId)){emit({lineId:line.lineId,status:'reused',steps:base.get(line.lineId)??[]});continue;}
    if(line.mode==='runtime'){
      // The kind comes from the code that imports the line for a run. A header decides its branch and has no kind of its own.
      const kind=input.runtime.allowed&&!deeper(input.lines.indexOf(line))?runtimeKind(line):undefined;
      emit(!input.runtime.allowed?{lineId:line.lineId,status:'failed',steps:[],reason:'refused',error:input.runtime.reason??'This line decides while the test runs, which is not allowed here'}
        :typeof kind==='object'?{lineId:line.lineId,status:'failed',steps:[],reason:'refused',error:kind.error}
        :{lineId:line.lineId,status:'runtime',steps:base.get(line.lineId)??[],...(kind?{kind}:{})});
      continue;
    }
    work.add(line.lineId);
  }
  if(input.only!==undefined)for(const line of scope)
    if(work.has(line.lineId)&&line.lineId!==input.only&&!base.has(line.lineId))
      throw Error('Line '+line.lineId+' comes before the line to compile and has no saved steps. Add it to base or to applied.');
  // A line that uses a variable that only a later line sets would see nothing. Nothing runs before the caller knows.
  if(target!==undefined){
    const known=new Set([...input.secrets.map(secret=>secret.name),...input.references.map(ref=>ref.kind==='data'?ref.name.split('.')[1]:ref.name)]);
    for(const [index,line] of scope.entries()){
      if(!work.has(line.lineId))continue;
      const before=new Set(input.lines.slice(0,index).flatMap(item=>[...writes(item,base.get(item.lineId)),...names([item.text,...item.guidance??[]].join('\n'))]));
      const own=writes(line,base.get(line.lineId));
      const name=names([line.text,...line.guidance??[],JSON.stringify(base.get(line.lineId)??[])].join('\n')).find(item=>!known.has(item)&&!before.has(item)&&!own.has(item)&&
        input.lines.slice(index+1).some(later=>writes(later,base.get(later.lineId)).has(item)));
      if(name===undefined)continue;
      const writer=input.lines.slice(index+1).find(later=>writes(later,base.get(later.lineId)).has(name))!;
      emit({lineId:line.lineId,status:'failed',steps:[],reason:'refused',
        error:'Line '+line.lineId+' uses @'+name+', which only line '+writer.lineId+' sets, and that line comes after it. Compile through line '+writer.lineId+', or put its steps in base and name it in applied.'});
      return {lines:[...results.values()],usage:{calls:0},engineVersion:version};
    }
  }
  // After a line of mode runtime that acts, the page is not known: the compile does not run it. A line that needs the page waits for a way back to it.
  let stale:string|undefined;
  for(const line of scope){
    const result=results.get(line.lineId);
    if(result?.status==='runtime'&&(result.kind==='act'||result.kind==='type')){stale=line.lineId;continue;}
    if(stale===undefined||!work.has(line.lineId))continue;
    const saved=base.get(line.lineId);
    // A line that goes to a web address at the top level brings the page back.
    if((line.depth??0)===0&&(saved?.length?saved.some(row=>'go' in row)&&independent(line.text,saved):navigates(line.text))){stale=undefined;continue;}
    if(independent(line.text,saved)||directiveStep(line.text))continue;
    work.delete(line.lineId);
    emit({lineId:line.lineId,status:'failed',steps:[],reason:'runtime-page',
      error:'This line needs the page, and the page is not known after line '+stale+', which decides while the test runs and does not run in this compile. Add a line that goes to a web address before it.'});
  }
  if(!work.size)return {lines:scope.map(line=>results.get(line.lineId)!),usage:{calls:0},engineVersion:version};
  const failed=[...results.values()].find(result=>result.status==='failed'&&result.reason!=='runtime-page');
  if(failed)return {lines:[...results.values()],usage:{calls:0},engineVersion:version};

  const secrets=Object.fromEntries(input.secrets.map(secret=>[secret.name,secret.value]));
  const data=Object.fromEntries(input.references.filter(ref=>ref.kind==='data').map(ref=>[ref.name,ref.value!]));
  const env=Object.fromEntries([...input.references.filter(ref=>ref.kind==='env').map(ref=>[ref.name,ref.value!]),
    ...input.references.filter(ref=>ref.masked&&ref.value!==undefined&&(ref.kind==='config'||ref.kind==='vs')).map(ref=>[hidden(ref),ref.value!])] as [string,string][]);
  const variables=Object.fromEntries(input.references.filter(ref=>ref.kind==='variable').map(ref=>[ref.name,ref.value!]));
  // The private values grow while the compile runs: whatever a step reads from a cookie, storage or a script joins them.
  const mask=[...input.secrets.map(secret=>secret.value),...input.references.filter(ref=>ref.kind==='secret'&&ref.value).map(ref=>ref.value!),...Object.values(data),
    ...Object.values(env),...input.references.filter(ref=>ref.masked&&ref.value).map(ref=>ref.value!)];
  const clean=(text:unknown)=>redactor(mask)(String(text??''));

  const dir=await mkdtemp(join(tmpdir(),'miniperf-lines-'));
  let calls=0,spent=false,providerFailed:string|undefined,scopeOf:Readonly<Record<string,unknown>>|undefined;
  try{
    const known=new Set([...input.secrets.map(secret=>secret.name),...input.references.filter(ref=>ref.kind==='secret').map(ref=>ref.name)]);
    // A column written alone, `${email}`, is the column of the one data set that has it.
    const columns=new Map<string,string|null>();
    for(const name of Object.keys(data)){const column=name.split('.')[1];columns.set(column,columns.has(column)?null:'${data.'+name+'}');}
    // A parameter of a flow keeps its name inside the flow.
    const named=(text:string,own?:Record<string,unknown>)=>text.replace(/\$\{([A-Za-z_][\w-]*)\}/g,(whole,name:string)=>
      own&&Object.hasOwn(own,name)?whole:columns.get(name)??whole);

    const flowLines=(flow:CompileFlow)=>(flow.lines??[]).map(item=>({...item,text:toConfig(named(item.text,flow.parameters))}));
    const countCall=()=>{
      const used=input.provider.tokens?.();
      if(input.budget?.calls!==undefined&&calls>=input.budget.calls||
        input.budget?.tokens!==undefined&&used!==undefined&&used>=input.budget.tokens){
        spent=true;
        throw new OverBudget('The budget of the caller is used up');
      }
      calls++;
    };

    // Which sentences mean a saved flow: asked once for all of them. A compile at the start of a run asks nobody.
    const flowId=(line:CompileLine)=>'q-'+createHash('sha256').update(JSON.stringify([line.lineId,'flow',line.text])).digest('hex').slice(0,16);
    const proposals=new Map<string,FlowUse[]>();
    let unmatched:{lineId:string;why:string}|undefined;
    let under:number|undefined;
    const sentences=scope.filter(line=>{
      const at=input.lines.indexOf(line),text=line.text.trim(),depth=line.depth??0;
      // The lines under a page script are words of the script.
      if(under!==undefined&&depth>under)return false;
      under=deeper(at)&&!/^(?:if|otherwise|else|repeat|while|for)\b/i.test(text)?depth:undefined;
      const answer=input.answers?.[flowId(line)];
      return work.has(line.lineId)&&!deeper(at)&&!base.get(line.lineId)?.length&&answer!=='no'&&answer!=='No, compile the sentence'&&
        !/^(?:use|if|otherwise|else|repeat|while|for)\b/i.test(text)&&!directiveStep(text)&&!independent(text,undefined)&&!bySecret(text)&&!unnamedSecret(text)&&
        refusal({lineId:line.lineId,text:toConfig(named(bareSecretNouns(line.text)))},[])===undefined;
    });
    if(input.flows.length&&input.provider.ask&&!input.onRun&&sentences.length){
      try{
        countCall();
        await beforeStep?.();
        const found=await matchFlows(sentences.map(line=>({lineId:line.lineId,text:clean(line.text)})),
          input.flows.map(flow=>({name:flow.name,description:flow.description,params:Object.keys(flow.parameters??{})})),
          (prompt,data,stop)=>input.provider.ask!(prompt,data,stop),signal);
        for(const [lineId,uses] of found)proposals.set(lineId,uses);
      }catch(error){
        if(signal.aborted)throw signal.reason??error;
        // The lines are compiled as they are written. The first of them says why no flow was offered.
        unmatched={lineId:sentences[0].lineId,why:'Not compared with the saved flows: '+clean(reasonText(error))};
      }
    }

    // Every line of the scope has its place in the project: the ones that run now by their sentence or their saved steps, the others as nothing.
    const places:Place[]=[];
    const savedRows=new Map<string,Row[]>();
    const sentenceOrigins:string[]=[];
    // The element that the user picked for a line. The compile shows it to the provider, and every action of the line on an element acts on it.
    const pins=new Map<string,readonly {by:string;value:string}[]>();
    const rowsOf=new Map<string,Row[]>();
    // The first line whose sentence is refused. The lines before it are compiled, and it fails with its own reason.
    let stopped:{lineId:string;error:string;question?:LineResult['question']}|undefined;
    const refusedFlows=new Map<string,string>();
    for(const flow of input.flows){
      if(flow.lines&&flow.steps)throw Error('A flow has lines or steps, not both: '+flow.name);
      if(flow.lines)try{importAIEditorLines(rows(flowLines(flow)));}catch(error){refusedFlows.set(flow.name,'The flow '+flow.name+' cannot be used. '+reasonText(error));}
    }
    const callsFlow=(text:string,name:string)=>new RegExp('^use\\s+'+name+'(?:\\s+with\\s.*)?[.]?$','i').test(text.trim());
    const stepsCall=(steps:unknown[],name:string):boolean=>steps.some(row=>{
      const step=row as Row;
      return typeof step.use==='string'&&step.use.toLowerCase()===name.toLowerCase()||childSlots(step).some(slot=>stepsCall(slot.steps,name));
    });
    const uses=(flow:CompileFlow)=>input.flows.filter(other=>flow.steps?stepsCall(flow.steps,other.name):flow.lines?.some(item=>callsFlow(item.text,other.name)));
    const sound=new Set<CompileFlow>();
    const cycle=(flow:CompileFlow,path:CompileFlow[]):CompileFlow[]|undefined=>{
      if(path.includes(flow))return [...path,flow];
      if(sound.has(flow))return;
      for(const other of uses(flow)){const found=cycle(other,[...path,flow]);if(found)return found;}
      sound.add(flow);
    };
    for(const flow of input.flows){
      const found=cycle(flow,[]);
      if(found)refusedFlows.set(flow.name,'The flow '+flow.name+' cannot be used. Flow cycle: '+found.map(item=>item.name).join(' -> '));
    }
    const usesRefused=(text:string)=>[...refusedFlows].find(([name])=>callsFlow(text,name))?.[1];
    // A flow that uses a refused flow is refused as well.
    for(let found=true;found;){
      found=false;
      for(const flow of input.flows){
        const why=refusedFlows.has(flow.name)?undefined:uses(flow).map(item=>refusedFlows.get(item.name)).find(Boolean);
        if(why){refusedFlows.set(flow.name,why);found=true;}
      }
    }
    // The depth of a page script whose saved rows stand for its block: the lines under it are part of it.
    let covered:number|undefined;
    // The depth of the header of a page script, and the lines under it: they are words of the script, not steps or conditions of their own.
    let block:number|undefined;
    const inBlock=new Set<string>();
    for(const line of scope){
      const header=deeper(input.lines.indexOf(line));
      if(covered!==undefined&&(line.depth??0)>covered){
        places.push({line:{lineId:line.lineId,text:WAIT,...(line.depth?{depth:line.depth}:{})},rows:[NOTHING]});
        if(work.has(line.lineId))savedRows.set(line.lineId,base.get(line.lineId)??[]);
        continue;
      }
      covered=undefined;
      const script=header&&!/^(?:if|otherwise|else|repeat|while|for)\b/i.test(line.text.trim());
      const inScript=block!==undefined&&(line.depth??0)>block;
      if(inScript)inBlock.add(line.lineId);else block=script?line.depth??0:undefined;
      if(!work.has(line.lineId)){
        if(!header){places.push({line:{lineId:line.lineId,text:WAIT,...(line.depth?{depth:line.depth}:{})},rows:[NOTHING]});continue;}
        // A header that did not run: the branch that holds a line of this call is taken, and none when it is skipped or decides at run time.
        const stop=input.lines.slice(input.lines.indexOf(line)+1).findIndex(item=>(item.depth??0)<=(line.depth??0)&&!/^(?:otherwise|else)\b/i.test(item.text.trim()));
        const body=input.lines.slice(input.lines.indexOf(line)+1,stop<0?undefined:input.lines.indexOf(line)+1+stop);
        const split=body.findIndex(item=>(item.depth??0)===(line.depth??0));
        const inThen=(split<0?body:body.slice(0,split)).some(item=>work.has(item.lineId)),inElse=split>=0&&body.slice(split).some(item=>work.has(item.lineId));
        const branch=applied.has(line.lineId)?(inThen||!inElse?'taken':'untaken'):'dormant';
        places.push({line:{lineId:line.lineId,text:line.text,...(line.depth?{depth:line.depth}:{}),...(line.mode?{mode:line.mode}:{}),...(line.guidance?.length?{guidance:line.guidance}:{})},branch});
        continue;
      }
      const typed=bySecret(line.text);
      if(typed&&!known.has(typed.name)){stopped={lineId:line.lineId,error:'This line names the secret '+typed.name+', which the caller did not give'};break;}
      let text=typed?'Type ${secret.'+typed.name+'} into the '+typed.field+' field':bareSecretNouns(line.text);
      const unnamed=!base.get(line.lineId)?.length&&known.size?unnamedSecret(line.text):undefined;
      if(unnamed){
        const prompt='Which secret is the '+unnamed.noun+'?',options=[...known].map(name=>({id:name,label:name}));
        const id=questionId(line.lineId,{prompt,options}),answer=input.answers?.[id];
        if(answer===undefined){stopped={lineId:line.lineId,error:'',question:{id,text:prompt,choices:options}};break;}
        if(!known.has(answer))throw Error('The answer to a question is one of its choices');
        text='Type ${secret.'+answer+'} into the '+unnamed.field+' field';
      }
      const uses=proposals.get(line.lineId);
      if(uses){
        const id=flowId(line),asked=flowQuestion(uses),answer=input.answers?.[id];
        if(answer===undefined){stopped={lineId:line.lineId,error:'',question:{id,kind:'flow',...asked}};break;}
        const chosen=asked.choices.find(choice=>choice.id===answer||choice.label===answer);
        if(!chosen||!('use' in chosen))throw Error('The answer to a question is one of its choices');
        text=useLine(uses.find(use=>use.name===chosen.use)!);
      }
      // "Use ORDER as the discount code" calls a flow only when a flow of that name is given.
      const call=/^use\s+(.+?)\s*$/i.exec(text.trim())?.[1];
      const sentence=call!==undefined&&!certainFlowCall(text)&&!input.flows.some(flow=>call.toLowerCase()===flow.name.toLowerCase()||call.toLowerCase().startsWith(flow.name.toLowerCase()+' with '));
      const prepared={lineId:line.lineId,text:toConfig(named(text)),...(sentence?{sentence:true as const}:{}),...(line.depth?{depth:line.depth}:{}),
        // The question of an If or While is turned into a rule by the provider, unless the line says it is decided on each run.
        ...(line.mode?{mode:line.mode}:header&&!inScript&&aiControl(line.text)?{mode:'auto' as const}:{}),
        ...(line.guidance?.length?{guidance:line.guidance.map(item=>toConfig(named(item)))}:{}),...(line.pin?{pin:line.pin}:{})};
      if(line.pin)pins.set(line.lineId,line.pin);
      const directive=directiveStep(prepared.text);
      const saved=base.get(line.lineId);
      const why=directive||saved?.length&&(!header||script)?undefined:usesRefused(prepared.text)??refusal(prepared,header?bodyOf(input.lines.indexOf(line)):[]);
      if(why!==undefined){stopped={lineId:line.lineId,error:why};break;}
      if(directive){places.push({line:prepared,rows:[directive]});rowsOf.set(line.lineId,[directive]);}
      else if(saved?.length&&(!header||script)){
        // Saved rows stand in the place of the sentence, and of the block under it when it is a page script.
        places.push({line:script?prepared:{lineId:line.lineId,text:WAIT,...(line.depth?{depth:line.depth}:{})},rows:viaConfig(saved)});
        savedRows.set(line.lineId,saved);
        sentenceOrigins.push(...urlsIn(line.text));
        if(script)covered=line.depth??0;
      }else places.push({line:prepared});
    }
    // A header that was cut off by `only`, `upTo` or a refused line still needs a body.
    const last=scope[places.length-1];
    // The lines that this call compiles or reuses, in the order of the text.
    const order=scope.slice(0,places.length).map(line=>line.lineId).filter(id=>work.has(id));
    const refuse=()=>{if(stopped){input.onEvent({lineId:stopped.lineId,type:'started'});
      emit(stopped.question?{lineId:stopped.lineId,status:'question',steps:[],question:stopped.question}:{lineId:stopped.lineId,status:'failed',steps:[],
        reason:stopped.error.includes('Flow cycle: ')?'flow_cycle':'refused',error:clean(stopped.error)});}};
    if(stopped&&!order.length){refuse();return {lines:scope.flatMap(line=>results.get(line.lineId)??[]),usage:{calls},engineVersion:version};}
    if(last&&deeper(input.lines.indexOf(last)))
      places.push({line:{lineId:'end-of-'+last.lineId,text:WAIT,depth:(last.depth??0)+1},rows:[NOTHING]});
    const {doc,tunnel}=project(input,places);
    if(input.flows.length){
      await mkdir(join(dir,'flows'));
      for(const flow of input.flows){
        if(!/^[\w -]+$/.test(flow.name))throw Error('A flow name is words, digits, spaces and dashes: '+flow.name);
        if(refusedFlows.has(flow.name))continue;
        const {name:_,description:__,lines,steps,...head}=flow;
        await writeFile(join(dir,'flows',flow.name+'.yaml'),stringify({...head,steps:steps?viaConfig(steps):flowSteps(flowLines(flow))},{lineWidth:0}),{mode:0o600});
      }
    }
    if(Object.keys(input.pages).length){
      await mkdir(join(dir,'pages'));
      const names:Record<string,string>={};
      for(const [name,map] of Object.entries(input.pages)){
        if(!NAME.test(name))throw Error('A page name is a plain word: '+name);
        names[name]='pages/'+name+'.yaml';
        await writeFile(join(dir,names[name]),stringify(map),{mode:0o600});
      }
      (doc as Row).pages=names;
    }
    for(const given of input.files??[]){
      if(!/^[\w][\w.-]{0,119}$/.test(given.name))throw Error('A file name is one plain name with its ending: '+given.name);
      if(['lines.yaml','flows','pages'].includes(given.name))throw Error('This file name is used by the compile: '+given.name);
      if(!(await stat(given.path)).isFile()||(await stat(given.path)).size>25*1024*1024)throw Error('A file to upload is a regular file of at most 25 MB: '+given.name);
      await copyFile(given.path,join(dir,given.name));
    }
    const file=join(dir,'lines.yaml');
    await writeFile(file,stringify(doc,{lineWidth:0}),{mode:0o600});

    const ids=new Map<string,string>();
    pathIds(doc.scenarios[SCENARIO].steps,'steps',ids);
    const started=new Set<string>();
    const begin=(lineId:string)=>{
      if(started.has(lineId))return;
      started.add(lineId);
      input.onEvent({lineId,type:'started'});
      if(unmatched?.lineId===lineId)input.onEvent({lineId,type:'activity',activity:unmatched.why});
    };
    const untakenLines=new Set<string>();
    const mark=(result:LineResult):LineResult=>untakenLines.has(result.lineId)&&result.status!=='failed'&&result.status!=='question'?{...result,notRun:true}:result;
    // A line that is one step has run once the compile has gone on to a later line, or ended.
    const flush=(before?:string)=>{
      for(const id of order){
        if(id===before)return;
        if(results.has(id))continue;
        const saved=savedRows.get(id),step=rowsOf.get(id),part=parts.get(id);
        if(!saved&&!step&&!part){
          // A block header has no steps of its own. It is over once the compile has gone on to a line in its block, or after it.
          if(!inBlock.has(id)&&!deeper(input.lines.findIndex(line=>line.lineId===id)))return;
          begin(id);
          const condition=conditions.get(id);
          emit(mark({lineId:id,status:'compiled',steps:[],...(condition&&{condition})}));
          continue;
        }
        begin(id);
        emit(mark({lineId:id,status:saved?'reused':'compiled',steps:saved?structuredClone(saved):fromConfig(step?step:part!.steps),...(!saved&&!step&&part!.needsReview?{needsReview:true}:{})}));
      }
    };
    const advance=()=>{const next=order.find(id=>!results.has(id));if(next!==undefined)begin(next);};
    advance();

    // The busy notice that a line brings up is waited out before the next action.
    const limit=input.busyTimeout??30_000;
    let running:string|undefined;
    const busy=busyWatch(async()=>remote?(await remote.count(BUSY.map(css=>({css})))).map(Boolean)
      :Promise.all(BUSY.map(async css=>await page.locator(css).filter({visible:true}).count()>0)),limit,signal);
    const beforeAction=limit>0?async()=>{await beforeStep?.();await busy.next(running);}:beforeStep;
    const parts=new Map<string,{steps:Row[];needsReview?:boolean}>();
    // The rule of each block header, known before the header is reached.
    const conditions=new Map<string,NonNullable<LineResult['condition']>>();
    const lineIds=new Set(scope.map(line=>line.lineId));
    /** The line of the caller that a step belongs to: itself, or the `Use` line whose flow it comes from. */
    const ownerOf=(id?:string)=>id===undefined?undefined:lineIds.has(id)?id:[...lineIds].filter(line=>id.startsWith(line+'.')).sort((a,b)=>b.length-a.length)[0];
    const lineAt=(path:string)=>[...ids].filter(([known])=>path===known||path.startsWith(known+'.')||path.startsWith(known+'[')).sort((a,b)=>b[0].length-a[0].length)[0]?.[1];
    const aborted=new Promise<never>((_,reject)=>{
      const stop=()=>reject(signal.reason);
      if(signal.aborted)stop();else signal.addEventListener('abort',stop,{once:true});
    });
    aborted.catch(()=>{});
    // Each call of the provider is counted, awaited at the check of the caller, and ends at a cancel.
    const guard=(name:'compile'|'compilePredicate'|'decideControl')=>{
      const method=input.provider[name] as ((...args:never[])=>Promise<unknown>)|undefined;
      return method&&(async(...args:never[])=>{
        countCall();
        await beforeAction?.();
        try{return await Promise.race([method.apply(input.provider,args),aborted]);}
        catch(error){if(!signal.aborted)providerFailed=String((error as Error)?.message??error);throw error;}
      });
    };
    const decideControl=guard('decideControl');
    // A provider that only decides on the page has no rule to compile: its conditions are decided at the control.
    const compile=guard('compile'),compilePredicate=guard('compilePredicate')??(decideControl&&(async()=>({kind:'needs-runtime'})));
    // The caller may hand over an object that inherits its fields, which a copy leaves out.
    const {replies}=input.provider;
    const provider=(compile||compilePredicate)&&{...input.provider,...replies&&{replies},...input.provider.supportsVision===false&&{supportsVision:false},
      ...compile&&{compile},...compilePredicate&&{compilePredicate}};
    const controls=hasControl(doc.scenarios[SCENARIO].steps);

    const onQuestion:QuestionHandler=async question=>{
      const lineId=lineAt(question.path)??'';
      if(untakenLines.has(lineId))throw Error('This line needs an answer, and it is in a branch that did not run in this compile');
      const id=questionId(lineId,question);
      const answer=input.answers?.[id];
      if(answer===undefined)throw new Asked({...question,id},lineId);
      const option=question.options.find(item=>item.id===answer||item.label===answer);
      if(option&&option.id!=='text')return {questionId:question.id,optionId:option.id};
      if(question.options.some(item=>item.id==='text'))return {questionId:question.id,optionId:'text',text:answer};
      throw Error('The answer to a question is one of its choices');
    };
    const wording=(text:string)=>{
      const out=clean(text).replace(/\bmain\.(steps\[\d+\](?:\.[\w-]+(?:\[\d+\])?)*)/g,(whole,path)=>{const id=lineAt(path);return id===undefined?whole:'line '+ownerOf(id);});
      // The file of the compile is internal: a line is named by its text or its id.
      return out.replace(/(?:[^\s'"]*[\\/])?\blines\.yaml(?::\d+)+:?\s*/g,'').replace(/\bjourneys?\b/gi,'test').replace(/in the project folder/g,'among the files of this compile');
    };
    const ended=(lineId:string,result:LineResult)=>{flush(lineId);begin(lineId);emit(mark(result));advance();};
    try{
      const origins=[...input.origins??[],...sentenceOrigins,...input.references.filter(ref=>ref.kind!=='secret'&&ref.kind!=='data'&&ref.value).flatMap(ref=>urlsIn(ref.value!)),
        ...remote?await sessionOrigin(remote):pageOrigin(page)];
      const settings:Parameters<typeof compileJourney>[1]={
        signal,live:true,trustTools:true,...(input.runtime.allowed?{}:{runtime:false}),allowGenerated:true,sharePage:true,holdScripts:input.scripts!=='run',owned:true,liveControls:true,mask,
        onMark:value=>{if(!mask.includes(value))mask.push(value);},
        onScope:found=>{scopeOf=found;},
        ...(Object.keys(env).length?{env}:{}),...(Object.keys(variables).length?{variables}:{}),...(beforeAction?{beforeStep:beforeAction}:{}),...(remote?{session:remote}:{page}),
        browsers:[remote?'chromium':browserOf(page)],origins,...(pins.size?{pinOf:(path:string)=>{const id=lineAt(path);return id===undefined?undefined:pins.get(ownerOf(id)??id);}}:{}),
        ...(Object.keys(secrets).length?{secrets}:{}),...(Object.keys(tunnel).length?{tunnel}:{}),...(Object.keys(data).length?{data}:{}),
        ...(input.provider.providerId?{providerId:input.provider.providerId}:{}),
        ...(provider?{compileProvider:provider as unknown as NonNullable<Parameters<typeof compileJourney>[1]['compileProvider']>}:{}),onQuestion,
        // A condition that the provider cannot turn into a rule is decided on the page.
        ...(controls?{evaluateRuntime:true,authorizeRuntimeControl:()=>input.runtime.allowed||!!input.provider.decideControl,runtimeProvider:{...input.provider.supportsVision===false?{supportsVision:false}:{},
          decideControl:decideControl??(async()=>{throw Error('This provider can neither turn the question of an If or While into a rule (compilePredicate) nor decide it (decideControl)');})} as never}:{}),
        ...(Object.keys(input.pages).length?{suggestPages:true}:{}),
        untaken:(path,error)=>{
          const lineId=ids.has(path)?ownerOf(ids.get(path)):undefined;
          if(error===undefined){if(lineId!==undefined)untakenLines.add(lineId);return true;}
          if(signal.aborted||error instanceof Asked||error instanceof OverBudget||error instanceof Held||lineId===undefined)return false;
          // A line that does not run in this call and cannot be compiled is left out with its reason. It does not fail the compile.
          flush(lineId);begin(lineId);
          emit({lineId,status:'skipped',steps:[],notRun:true,error:'not verified: '+wording(String((error as Error)?.message??error))});
          advance();
          return true;
        },
        onProgress:event=>{
          const lineId=lineAt(event.path);
          // What needs no provider is read ahead of the page: its turn comes with `onStep`.
          if(lineId===undefined||event.decision==='native')return;
          running=ownerOf(lineId);
          flush(lineId);
          begin(lineId);
          if(event.activity)input.onEvent({lineId,type:'activity',activity:clean(event.activity)});
        },
        onStep:path=>{
          const lineId=ownerOf(lineAt(path));
          // A skipped line and one that the caller applied already are no news.
          if(lineId===undefined||results.has(lineId)||!work.has(lineId)){running=undefined;return;}
          running=lineId;
          flush(lineId);
          begin(lineId);
        },
        onLine:line=>{
          const row=lockRows.get(line);
          if(row){
            const owner=ownerOf(line.id??lineAt(line.path));
            // A question that is decided on each run without the AI having chosen so has no row, as in the lock of the command.
            if(owner!==undefined&&!(row.mode==='runtime'&&row.provider==='native')){
              const lock=locks.get(owner)??{steps:[]};
              const [kept]=fromConfig([{...row,...(line.predicate&&{predicate:line.predicate})}]);
              if(row.actions)lock.steps.push(kept as unknown as LockRow);
              else (lock.controls??=[]).push(kept as unknown as ControlRow);
              locks.set(owner,lock);
            }
          }
          // The rule of an If or While belongs to its header. It has no step of its own.
          if(line.predicate&&!line.actions){
            const header=lineAt(line.path);
            if(header!==undefined&&!results.has(header))conditions.set(header,line.predicate);
            return;
          }
          const lineId=ownerOf(line.id);
          if(lineId===undefined)return;
          const actions=line.actions??[];
          if(actions[0]&&'runtime' in actions[0])return ended(lineId,input.runtime.allowed?{lineId,status:'runtime',steps:[]}:{lineId,status:'failed',steps:[],reason:'refused',error:input.runtime.reason??'This line decides while the test runs, which is not allowed here'});
          const chosen=line.answer?.optionId;
          const steps=fromConfig((chosen?actions.map(action=>'click' in action?{click:{...action.click,elementId:chosen}}:action):actions) as Row[]);
          // A page script that the provider wrote runs in the page of the person who owns it, so it was not run: the caller decides.
          const script=line.provider!=='native'&&steps.some(step=>['scriptEval','storeEval','assertEval'].some(key=>key in step)&&!ownScript(step));
          if(line.id!==lineId){
            // A line of a flow that a `Use` line called: its steps belong to that line.
            begin(lineId);
            const part:{steps:Row[];needsReview?:boolean}=parts.get(lineId)??{steps:[]};
            part.steps.push(...steps);
            parts.set(lineId,part);
            if(script&&input.scripts!=='run'){flush(lineId);emit({lineId,status:'compiled',steps:part.steps,needsReview:true});throw new Held();}
            if(script)part.needsReview=true;
            return;
          }
          const guess=line.unnamed;
          const id=guess?questionId(lineId,{prompt:'unnamed',options:[]}):'';
          if(guess&&input.answers?.[id]!=='yes')
            return ended(lineId,{lineId,status:'question',steps,question:{id,text:'This line changes data and the sentence does not name how. Run it?',
              choices:[{id:'yes',label:'Yes, use these steps'},{id:'no',label:'No'}]}});
          if(script&&input.scripts!=='run'){
            // Lines after it would be compiled on a page where the script did not run.
            flush(lineId);begin(lineId);emit({lineId,status:'compiled',steps,needsReview:true});
            throw new Held();
          }
          // A step that MiniPerf reads on its own runs after this: the line is over when the compile goes on (see `flush`).
          if(line.provider==='native'){parts.set(lineId,{steps});return;}
          ended(lineId,{lineId,status:'compiled',steps,...(script?{needsReview:true}:{}),...(line.runtimeHint?{runtimeHint:line.runtimeHint}:{})});
        },
      };
      const compiled=await compileJourney(file,settings);
      flush();
      for(const {path,matches} of (compiled as {suggestions?:{path:string;matches?:{target:string;by:string}[]}[]}).suggestions??[]){
        const result=results.get(ownerOf(lineAt(path.replace(/^main\./,'')))??'');
        const used=(matches??[]).filter(match=>match.by!=='label').map(match=>match.target);
        if(result&&used.length)result.pageElements=[...new Set([...result.pageElements??[],...used])];
      }
      // A line that calls a flow of done steps has nothing to compile, so the compile reports nothing for it.
      const done=(text:string):boolean=>input.flows.some(flow=>callsFlow(text,flow.name)&&(!!flow.steps||!!flow.lines?.every(item=>done(item.text))));
      // A block header has no steps of its own. Its lines carry them.
      for(const id of order){
        if(results.has(id))continue;
        const at=scope.findIndex(line=>line.lineId===id);
        const header=deeper(input.lines.indexOf(scope[at]));
        const condition=conditions.get(id);
        emit(header||done(scope[at].text)?{lineId:id,status:'compiled',steps:[],...(condition&&{condition})}:{lineId:id,status:'failed',steps:[],error:'This line was not reached'});
      }
      // A run waits where the compile had to wait. A line that only opened an address waits for its page on its own.
      for(const [lineId,css] of busy.waits){
        const result=results.get(lineId),step=result?.steps.at(-1);
        if(result?.status==='compiled'&&step&&!('go' in step))
          result.steps=[...result.steps,{wait:{css,condition:'notvisible',timeout:limit%1000?limit+'ms':limit/1000+'s'}}];
      }
      refuse();
    }catch(error){
      if(signal.aborted)throw signal.reason??error;
      if(error instanceof Held)return {lines:scope.flatMap(line=>results.get(line.lineId)??[]),usage:{calls},engineVersion:version};
      const raw=String((error as Error)?.message??error);
      // A refusal of the project file says a line and column of the file that the compile wrote: the step that holds it.
      const written=/\blines\.yaml:(\d+)/.exec(raw);
      const path=(error as {stepPath?:string}|undefined)?.stepPath??/\bmain\.(steps\[\d+\](?:\.[\w-]+(?:\[\d+\])?)*)/.exec(raw)?.[1]??
        (written?stepAtLine(await readFile(file,'utf8'),ids.keys(),Number(written[1])):undefined);
      const at=error instanceof Asked?error.lineId:path===undefined?undefined:ownerOf(lineAt(path));
      // A check that MiniPerf read on its own ran on the page and was not true there.
      const checked=raw==='browser assertion did not match'&&at!==undefined?parts.get(at)?.steps.at(-1):undefined;
      const text=wording(raw);
      // What a page script threw is not part of the message of the error: it is shown here, where it is masked.
      const message=checked||failureOf(error)?.thrown!==undefined?rowMessage(error,clean,checked,thrownMasker(mask)):text;
      flush(at);
      const lineId=at??order.find(id=>!results.has(id));
      if(lineId===undefined)throw error;
      begin(lineId);
      if(error instanceof Asked){
        const {question}=error;
        emit({lineId,status:'question',steps:[],question:{id:question.id,text:wording(question.prompt),
          choices:question.options.filter(option=>option.id!=='text').map(option=>({id:option.id,label:wording(option.label)}))}});
      }else{
        const reason=spent?'budget':checked?'assertion':reasonOf(error,checked?message:text,providerFailed===undefined?undefined:clean(providerFailed));
        emit({lineId,status:'failed',steps:[],...(reason?{reason}:{}),error:message});
      }
    }
    return {lines:scope.flatMap(line=>results.get(line.lineId)??[]),usage:{calls},engineVersion:version};
  }finally{
    // What the lines stored stays known for a second pass, which does not run them again.
    if(stored&&scopeOf)for(const line of input.lines)for(const name of writes(line,[...base.get(line.lineId)??[],...results.get(line.lineId)?.steps??[]] as Row[])){
      const value=scopeOf[name];
      // Masked also when the value only holds a secret or a masked value.
      if(typeof value==='string')stored[name]={value,masked:holdsSecret(value,secretForms(mask))};
    }
    await rm(dir,{recursive:true,force:true});
  }
}

/** The innermost step of the written file that holds a line of it. */
function stepAtLine(text:string,paths:Iterable<string>,line:number){
  const lines=new LineCounter(),doc=parseDocument(text,{lineCounter:lines});
  return [...paths].filter(path=>{
    const node=doc.getIn(['scenarios',SCENARIO,...path.match(/[^.[\]]+/g)!.map(key=>/^\d+$/.test(key)?Number(key):key)],true) as {range?:number[]}|undefined;
    return node?.range&&lines.linePos(node.range[0]).line<=line&&line<=lines.linePos(node.range[1]-1).line;
  }).sort((a,b)=>b.length-a.length)[0];
}

async function sessionOrigin(session:PageSession){
  const origin=URL.parse((await session.snapshot()).url)?.origin;
  return origin&&origin!=='null'?[origin]:[];
}
function browserOf(page:Page){return page.context().browser()?.browserType().name()??'chromium';}
function pageOrigin(page:Page){
  const origin=URL.parse(page.url())?.origin;
  return origin&&origin!=='null'?[origin]:[];
}
