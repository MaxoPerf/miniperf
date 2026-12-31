import {runtimeRequestGrant} from './api-request-intent.js';
import {NeedsPage,ProviderRequired,type OpenLine} from './gate.js';
import {asksMadeUp,sensitiveField,publicFixture} from './form-fixture.js';
import {locateFailure} from './failures.js';
import {childSlots,controlMode,controlNode,replyStep,type ReplyStep,isControlDestination,bindPreparedControl,bindHttpAssertion,preparedHttpAssertion,projectControl,type ControlMode,type PreparedControl} from './control.js';
import {isPromptQuestion} from './prompt-source.js';
import type {PredicateReply} from './provider.js';
import {buildEvidence,markedSample,writtenLater,type QuestionEvidence,type TapeEntry} from './question-evidence.js';
import {LookRefused,maxLooks,questionLooks} from './question-look.js';
import {answerOn,choosable,liveTypes,localHttpAssertion,localPredicate,ruleHolds,ruleNamed,validatePredicate,validatePredicateRequest,type LiveType,type PredicateRequest,type PredicateSample,type Predicate} from './predicate.js';
import {readCondition,simplest,unknownElement} from './page-condition.js';
import {deterministic,spokenDurations,durationMs} from './deterministic.js';
export {deterministic};
import {authScheme,keyFormat,literalCredential,secretMarker} from './public-literal.js';
export {literalCredential};
import {InferenceFailure} from '@maxoperf/miniperf-sdk';
import {compilationInputs,namedFiles,unnamedFile} from './dependencies.js';
import {fields as actionFields,type Project} from './project.js';
import {runtimeTools} from './runtime-tools.js';
import {redactor} from './page-look.js';
import {actions,compiledActions,scriptActions,readActions,httpAssertionActions,deferredAssertion,lockedActions,entry,hashes,lockSchema,requestActions,answeredActions,scheduled} from './artifacts.js';
import {apiDestinations,apiMethods,readingSentence,ordersRepeat,sentenceAllow,sentenceMethods,sentenceStatus} from './api-destinations.js';
import {askAnswer,type QuestionHandler} from './questions.js';
import {apiIntentRequest} from './api-intent.js';
import {redactEvidenceText} from '../evidence.js';
import type {SelectionAnswer} from './questions.js';
import {aiJson,toolSchema} from './tools.js';
import {actionSequence,compiledTwin,maxCompiledActions,runtimeAction} from './twin.js';
import {runtimeVerb} from './prompt-source.js';
import {ownStep,ownScript,ownActing,localStep,writtenAddress,readTextCheck} from './line-steps.js';
import {foundByWords,waitsFor,waitsToAppear,actsAndClaims,mayClaim,claimPart,claimsSomething,gone,isCheckLine,onlyAsks,orders,proves,negated,provesClaims,saysGone,saysMessage,content,namesThanks,asksForThanks,saysCount,saysTime,twoReadings,sameWord,saysHealthy,saysFinished,waitsOnJob,namedState,goodNews,showsEntered,tells,spelled,wordsOf} from './check-lines.js';
import type {LiveEvidence} from './live-compile.js';
import type {JourneyToolAccess} from './provider.js';
import {createHash, randomUUID} from 'node:crypto';
import {constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join, parse as parsePath} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {parse} from 'yaml';
import {renderLock} from './lock-writer.js';
import {z} from 'zod';
import {scriptRefusal} from './script-guard.js';
import {miniperf} from '../command.js';

const operationOrigins = new WeakMap<object,{path:string;index:number;total:number}>();
/** Source owner and zero-based effect position for a materialized compiled operation. */
export function compiledOperation(row:object) { return operationOrigins.get(row); }

const compiler = '1.0.0';
const modes = ['auto','compiled','compile-on-run','runtime'] as const;
export interface CompileProgress {
  scenario:string;
  path:string;
  mode:typeof modes[number];
  decision:'answered'|'pinned'|'live'|'native'|'cached'|'inferring'|'generated'|'runtime';
  /** What MiniPerf does for the provider right now, such as "Taking a screenshot". */
  activity?:string;
}
/** What the compiler uses of a page: the driver of an open Playwright page (`liveDriver`) or of a page that answers by messages (`sessionDriver`). */
export interface LiveDriver{
  forced:boolean;
  /** What the question at the current step is asked about. Only a driver that opens the page itself has it. */
  sample?():Promise<QuestionView|undefined>;
  /** Every step that the visit ran so far, masked, in order. Only a driver that runs the steps itself keeps one, and only with page sharing on. */
  tape?():readonly TapeEntry[];
  looks:{
    hide(values:readonly string[]):void;
    view(maxBytes:number,hidden?:boolean,said?:string):Promise<{url:string;title:string;elements:string[];truncated?:true;gone?:string[]}>;
    gone():Promise<string[]>;
    dom(css?:string,part?:number):Promise<{dom:string;part:number;parts:number}>;
    image(full:boolean):Promise<string>;
    /** One scroll, hover, open or GET in a second tab that cannot change the visit. Only a driver with a real page has it. */
    probe?(probe:{kind:'scroll'|'hover'|'open'|'get';target?:string}):Promise<{dom?:string;part?:number;parts?:number;text?:string}>;
    frame:string[]|undefined;
    disarm():Promise<number>;
    onlyKnown(only:boolean):Promise<void>;
    asked():Promise<string[]>;
    target(action:Record<string,unknown>,sentence:string,checking:boolean,order?:boolean):Promise<Record<string,unknown>>;
    /** The [n] of the view that the picked element has, or undefined when it is not on the page. */
    pinned?(locators:readonly {by:string;value:string}[]):Promise<number|undefined>;
    /** Whether [n] of the view is the header of a column. */
    header?(ref:number):Promise<boolean>;
  };
  forget():Promise<void>;
  /** Names of the variables that the caller declared. */
  declared?():string[];
  traverse(dispatch:(path:string,step:Record<string,unknown>)=>Promise<void>,target?:string,range?:ReadonlySet<string>,
    untaken?:(path:string,step:Record<string,unknown>)=>Promise<void>):Promise<void>;
  resolveClick(instruction:string,path:string):Promise<{actions:Entry['actions'];answer?:SelectionAnswer}|undefined>;
  /** Waits, within limits, until a visible control with one of these words is on the page. A control may render after the page settled. */
  awaitControl?(words:string[]):Promise<void>;
  evidence(done?:object[]):Promise<LiveEvidence>;
  execute(step:Record<string,unknown>,path:string,generated?:boolean,suggest?:boolean,guarded?:boolean):Promise<void>;
  finish():Promise<void>;
  close():Promise<void>;
}
const NAMES_A_CONTROL=/^\s*(click|tap|press|hit|choose|pick|open|wait\b.*\b(appear|visible|clickable|present|show))/i;
const NOT_A_CONTROL_NAME=new Set(['the','and','for','with','into','onto','from','that','this','click','tap','press','hit','choose','pick','open','then','wait','until','appear','appears','visible','clickable','present','show','shows','button','link','field','input','element','page','seconds','second']);
/**
 * The words of the control that a line names ("click the Action button" names `action`), to wait for before the page is read.
 * A line that names its control through a variable has no page words to wait for.
 */
export const controlWords=(text:string):string[]=>
  NAMES_A_CONTROL.test(text)&&!/@[A-Za-z_]|\$\{/.test(text)?(text.toLowerCase().match(/[a-z0-9]{3,}/g)??[]).filter(word=>!NOT_A_CONTROL_NAME.has(word)):[];
export type ApiDestinations=z.infer<typeof apiDestinations>;
export type MiniPerfTranslation = {kind:'actions';prompt:string}|{kind:'predicate';request:Omit<PredicateRequest,'signal'>};
/** One English line as this compilation resolved it. */
export type CompiledLine=OpenLine&{/** The id of the step, as the lock keeps it. */id?:string;result:'reused'|'compiled'|'healed';reason?:'new'|'changed'|'dependency';dependency?:string;
  provider:string;actions?:Entry['actions'];predicate?:Predicate;
  /** The choice of the person when two controls matched. The click names it as `elementId`. */
  answer?:SelectionAnswer;
  /** Why the AI answers this question during the run. */
  live?:LiveType;
  /** How many looks the compiler took at the visit before it chose, and how many of its probes were refused. */
  looks?:number;refusedProbes?:number;
  /** Positions of actions that were used to find the target. */
  explored?:number[];
  /** A write method the sentence does not name. A terminal always asks before it runs. */
  unnamed?:boolean;
  /** The line says that its target or value changes from run to run. A hint for the caller: the steps are the ones for the page as it is now. */
  runtimeHint?:{instruction:string;why:string}};
/** What a question is asked about: `shown` is the masked copy for the provider, `seen` is only read here. */
export type QuestionView={seen:PredicateSample&{complete?:boolean};shown:PredicateSample};
export interface CompileOptions {
  onLine?:(line:CompiledLine)=>void;
  /** A live compile is about to run the step at this path. Steps that need no provider are read, and reported to `onLine`, before that. */
  onStep?:(path:string)=>void;
  /** Asks the user what an unclear sentence means. */
  askUser?:QuestionHandler;
  /** "file:line" of a step, for messages. */
  locate?:(path:string)=>string|undefined;
  /** GET and HEAD reads for an HTTP sentence that names no URL. */
  httpLook?:{allowed:()=>Promise<boolean>;get:(method:'GET'|'HEAD',path:string,step:unknown)=>Promise<unknown>;
    /** A GET as a question sees it. */
    view:(url:string,step:unknown)=>Promise<QuestionView|undefined>};
  /** The origins that the project writes, and the written requests before a step with the values they save. */
  written?:{origins:string[];home?:string;earlier:(step:unknown)=>{method:string;url:string;saves:string[]}[]};
  /** `compile --live --ask`: an exact button or link name may be clicked without the provider. */
  askClicks?:boolean;
  /** Questions are compiled without a look at their page or response. */
  /** A provider was named for live answers and none to compile: questions without a mode are answered live. */
  liveQuestions?:boolean;
  blindQuestions?:boolean;
  /** Collects lines the sentence alone cannot compile, instead of failing on the first one. */
  needsPage?:(line:OpenLine)=>void;
  /** Provider replies of an earlier pass of this command, so a line is asked for once. */
  kept?:Map<string,{actions:Entry['actions'];provider:string}>;
  /**
   * The caller owns the browser page and the provider. A live compile then asks the provider for a condition at the control,
   * after the lines before it ran in the same call, and not only for a prefix that was reviewed before the call.
   */
  liveControls?:boolean;
  /**
   * A live compile calls this for each step in a branch or a loop body that does not run, in source order. It compiles the AI lines
   * among them against the page as it is and never runs them. With an error it asks whether the caller took the failure
   * (return true) or the compile ends with it (return false).
   */
  untaken?:(path:string,error?:unknown)=>boolean;
  /** A question without a mode that stays live, as in older versions. */
  onLegacy?:(path:string)=>void;
  localReview?:(path:string,steps:Record<string,unknown>[])=>void;
  preparation?: (path:string, translation:MiniPerfTranslation)=>void;
  /** HTTP scenarios compile steps with ai.allow into requests. */
  api?:boolean;
  /** A browser journey, whose questions after a request, WebSocket, gRPC or plugin step read that reply. */
  journey?:boolean;
  onRuntimeStep?:(step:object,path:string,mode:string)=>void;
  live?:LiveDriver;
  onProgress?:(event:CompileProgress)=>void;
  /** Plugin hooks around each compiled AI line. */
  pluginHooks?:import('../plugin-hooks.js').PluginHookRunner;
  file: string;
  scenario: string;
  frozen: boolean;
  /** Reviewed-action previews carry the same intent and policy stamp that a pinned replay carries. */
  stampPolicy?: boolean;
  signal: AbortSignal;
  /** Inspect only locally resolvable actions. Never contact an inference provider or write a lock. */
  preview?: boolean;
  /** Browser compilation only. */
  sharePage?: boolean;
  allowGenerated?: boolean;
  /** Page code that a model wrote runs in the look, after `modelScript` let it through. Without it the code is only returned. */
  runScripts?: boolean;
  evaluateRuntime?: boolean;
  /** Run the prime pass and the consent check only, and return the English lines that are not compiled yet. */
  precheck?: boolean;
  onWarning?: (message:string)=>void;
  /** The element that the user picked for the line at this path. */
  pinOf?:(path:string)=>readonly {by:string;value:string}[]|undefined;
  /** Tells a line's own directives apart from inherited guidance. */
  resolution?: readonly {path:string;guidance:readonly {scope:string;file?:string;text?:string}[]}[];
  /** An explicit compile records even self-contained deterministic scenarios. */
  explicit?: boolean;
  stepInputs?: Record<string,string>;
  step?: string;
  until?: string;
  changed?: boolean;
  authorizeRuntimeControl?: (request:PredicateRequest,action?:'assert')=>boolean|Promise<boolean>;
  includeOwner?: boolean;
  compilePredicate?: (request:PredicateRequest,owner?:{scenario:string;path:string})=>Promise<PredicateReply>;
  provider?: (instruction:string,tools?:JourneyToolAccess,page?:LiveEvidence,sequence?:readonly string[],api?:ApiDestinations,requiredLookups?:readonly {call:string,result:unknown}[],owner?:{scenario:string;path:string}) => Promise<unknown[]>;
  projectTools?: unknown;
  /** 2: the provider may look, ask and say no, and must name what it left out. */
  replies?: 2;
  /** false: the provider reads no images. */
  vision?: boolean;
  /** False when the test may not decide anything while it runs: AI never ends a line in a check of the run, and a line that needs it fails. */
  runtime?: boolean;
  /** Secret values, removed from text the provider wrote before it is shown. */
  hide?: readonly string[];
  trustTools?: boolean;
  toolAccess?: (names:string[])=>JourneyToolAccess;
  providerId?: string;
  onProviderActions?: (id:string,provider:string)=>void;
  mode?: typeof modes[number];
  /** Hash only. Includes resolved flow pins, page map and compiler settings. */
  dependencies?: unknown;
  /** Resolved project-relative dependency paths and their content digests. */
  dependencyHashes?: Record<string,string>;
  dependencyTrace?: ReturnType<typeof compilationInputs>['dependencyTrace'];
}

/** The lock row behind a line that `onLine` reports: the step of a sentence, or the identity of a question's rule. */
export const lockRows=new WeakMap<CompiledLine,Record<string,unknown>>();

export {actions};
type Lock = z.infer<typeof lockSchema>;
type Entry = z.infer<typeof entry>;
const hash = (value:unknown) => 'sha256:'+createHash('sha256').update(JSON.stringify(value)).digest('hex');
// A reviewed response link (extract, query) never changes the hash its later steps are chained to.
const outputDigest=(actions:unknown,answer?:unknown)=>hash(answer?[unlinked(actions),answer]:unlinked(actions));
function actionDigest({id,sourceHash,provider,actions,answer}:Omit<Entry,'outputHash'>){
  return 'httpAssert' in actions[0]?hash([id,sourceHash,provider,actions]):outputDigest(actions,answer);
}
function unlinked(actions:unknown){
  return Array.isArray(actions)?actions.map(action=>{
    if(!action||typeof action!=='object'||!('request' in action)||!action.request||typeof action.request!=='object')return action;
    const {extract:_,query:__,...request}=action.request as Record<string,unknown>;
    return {...action,request};
  }):actions;
}
const isMap = (v:unknown): v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function lockPath(file:string): string {
  const {dir,name} = parsePath(file);
  return join(dir,name+'.lock.yaml');
}

const invalidLock=()=>Error('Invalid compilation lock or unsafe action. Restore a reviewed version or remove it and recompile.');

function validateLock(text:string):Lock {
  try {
    const lock=lockSchema.parse(parse(text,{maxAliasCount:0}));
    for (const {steps:active,inactive=[],controls=[],inactiveControls=[]} of Object.values(lock.scenarios)) {
      for(const group of [controls,inactiveControls]){
        if(new Set(group.map(c=>c.path)).size!==group.length || group.some(c=>c.outputHash!==controlDigest(c)))throw invalidLock();
      }
      const steps=[...active,...inactive];
      if (new Set(steps.map(step=>step.id)).size !== steps.length ||
          steps.some(step=>step.actions.some(unsafeType)||
            step.outputHash !== actionDigest(step)||
            !!step.answer&&step.provider!=='live')) throw invalidLock();
    }
    return lock;
  } catch {
    throw invalidLock();
  }
}

function readLock(path:string):{lock:Lock;text?:string} {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 4_194_304) throw Error();
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(readFileSync(fd));
    return {text,lock:validateLock(text)};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {lock:{version:1,compiler,scenarios:{}}};
    throw invalidLock();
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// Keep all selected scenarios in memory until the project and its dependencies
// have been checked again. A failed provider must leave the reviewed lock intact.
export function beginCompilation(file:string) {
  const path=lockPath(file);
  const source=readFileSync(file);
  // Check for a competing activation or compilation before a live action, not
  // just at publication. Avoid parsing the lock on every visit to a loop body.
  function stamp(){
    const stat=lstatSync(path,{bigint:true,throwIfNoEntry:false});
    return stat&&[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
  }
  let revision=stamp();
  const {lock:before,text}=readLock(path);
  const selected=new Set<string>();
  let observed=before;
  function verify(name:string){
    if(observed.compiler!==before.compiler||!isDeepStrictEqual(observed.scenarios[name],before.scenarios[name]))
      throw Error('Compilation superseded by a newer lock');
  }
  const staged=new Map<string,Lock['scenarios'][string]>();
  // An automatic run stays lockless only if none of its scenarios needs a lock.
  let requiresLock=text!==undefined;
  function checkSource(){
    if(!source.equals(readFileSync(file))) throw Error('Project changed during compilation');
    const current=stamp();
    if(current!==revision){
      observed=readLock(path).lock;
      for(const name of selected) verify(name);
      revision=current;
    }
  }
  return {
    file,before,locked:text!==undefined,checkSource,sourceText:()=>source.toString('utf8'),
    select(name:string){
      selected.add(name);
      checkSource();
      // Another selected scenario may already have observed this revision.
      verify(name);
    },
    stage(name:string,next:Lock['scenarios'][string],required=true){
      staged.set(name,next);
      requiresLock ||= required;
    },
    commit(){
      checkSource();
      if(!staged.size||!requiresLock) return;
      const {lock:latest,text}=readLock(path);
      if(latest.compiler!==compiler) throw Error('Incompatible compilation lock version');
      const changed=new Set<string>();
      for(const [name,next] of staged){
        const old=latest.scenarios[name];
        if(isDeepStrictEqual(old,next)) continue;
        if(!isDeepStrictEqual(old,before.scenarios[name])) throw Error('Compilation superseded by a newer lock');
        latest.scenarios[name]=next;
        changed.add(name);
      }
      if(changed.size) publishCompilation(path,renderLock(text,latest,changed),latest);
    }
  };
}

/** Publish a frozen-verified replacement exactly as reviewed, including key order. */
export function publishCompilation(path:string,content:string,expected?:Lock) {
  if (Buffer.byteLength(content) > 4_194_304) throw Error('Compilation lock exceeds 4 MiB');
  const validated=validateLock(content);
  if(expected&&!isDeepStrictEqual(validated,expected))throw Error('Invalid compilation lock replacement');
  const temp = path+'.'+randomUUID()+'.tmp';
  try {
    writeFileSync(temp,content,{flag:'wx',mode:0o600});
    renameSync(temp,path);
  } finally { rmSync(temp,{force:true}); }
}

function scheduledCall(instruction:string, grants:unknown, definitions:unknown, where:string) {
  if(!/^call\s+[\w-]+\./i.test(instruction))return;
  const match=/^call\s+([\w-]+(?:\.[\w-]+)+)(?:\s+with\b([\s\S]*))?$/i.exec(instruction);
  if(!match)throw Error(where+': invalid scheduled tool arguments');
  const [,name,source]=match;
  const [namespace,...parts]=name.split('.');
  const method=parts.join('.');
  const denied=()=>Error(where+': expected an exact AI tool grant for the scheduled call');
  if(!Array.isArray(grants)||grants.length!==1||grants[0]!==name||
      !isMap(definitions)||!Object.hasOwn(definitions,namespace)||Object.hasOwn(Object.prototype,method)) throw denied();
  const result=toolSchema.safeParse(definitions[namespace]);
  if(!result.success||!result.data.functions||!Object.hasOwn(result.data.functions,method))throw denied();
  const grant=result.data.functions[method];
  if(grant.ai!==true)throw denied();
  try{
    if(instruction.length>8192)throw Error();
    const args=source===undefined?{}:JSON.parse(source);
    // Reject duplicate keys that JSON.parse would silently collapse.
    if(source!==undefined)parse(source,{maxAliasCount:0,uniqueKeys:true});
    if(!isMap(args)||Object.keys(args).some(key=>Object.hasOwn(Object.prototype,key)))throw Error();
    aiJson(args,new Set(),8192);
    const params=grant.resource?[]:grant.parameters;
    if(params&&(params.length!==Object.keys(args).length||new Set(params).size!==params.length||
      params.some(key=>!Object.hasOwn(args,key))))throw Error();
    return [scheduled.parse({call:name,with:args})] as const;
  }catch{throw Error(where+': use a JSON object with the declared scalar tool arguments');}
}


const secretReference=/\$\{secret\.[a-zA-Z_]\w*\}/;

function namedValue(value:string){
  return secretReference.exec(value)?.[0]===value;
}

export function unsafeInput(target:string,value:string){
  return sensitiveField.test(target)&&!namedValue(value);
}

const typeTargets=(type:{css:string}|{locators:{value:string}[]})=>'css' in type?[type.css]:type.locators.map(locator=>locator.value);
function unsafeType(step:Entry['actions'][number]){
  return 'type' in step&&typeTargets(step.type).some(target=>unsafeInput(target,step.type.value));
}

// Guidance that mentions a sensitive field is a closed language. Arbitrary
// English can pass a literal to a provider in too many ways to recognize them.
const selector=String.raw`(?:css )?[#.][\w-]+`;
// Label words carry no digits or symbols and never start another sentence.
const word=String.raw`(?!(?:and|then|type|enter|fill|click|assert|verify|wait|open|visit|go|navigate)\b)[a-z]+(?:-[a-z]+)*`;
// A quoted label is a click target, never a typed value. It may hold any text but a secret reference.
const label=String.raw`"(?:[^"\\\u0001]|\\[^\u0001])*"`;
const secretValue=`(?:${secretMarker}|"${secretMarker}"|'${secretMarker}')`;
const sensitiveSentence=new RegExp('(?:'+[
  `(?:type|enter) ${secretValue} (?:into|in) (?:${selector}|(?:(?:the|your) )?(?:${word} ){1,4}(?:field|input))`,
  `fill (?:${selector}|(?:(?:the|your) )?(?:${word} ){1,4}(?:field|input)) with ${secretValue}`,
  `click (?:the )?(?:${selector}|(?:button|link) ${label}|(?:${label} (?:button|link))|${label}|(?:${word} ){1,4}(?:button|link|field|input)|${word})`,
  String.raw`(?:assert|verify) (?:that )?(?:the )?text "[^"]*"(?: is (?:visible|present|shown))?`,
  `wait for ${selector}`+String.raw`(?: to (?:appear|disappear|be (?:visible|clickable|present|removed)))?(?: within [1-9]\d{0,4}(?:ms|s))?`,
  String.raw`(?:open|visit|go to|navigate to) https?://\S+?`,
  `(?:log in|sign in) (?:as|with) ${secretValue} (?:and|with password) ${secretValue}`,
  `(?:use|enter|type) ${secretValue} as (?:the )?(?:${word} ){0,3}${word}`,
  `fill in the (?:${word} ){1,4}field with ${secretValue}`,
].join('|')+String.raw`)(?=[.;,!]?(?: |$))[.;,!]?(?:(?: and then| and| then)? |$)`,'iy');

// A choice about cookies names no cookie to fill. Nothing that could be a value may stand beside it.
const cookieChoice=new RegExp([
  String.raw`cookies?[- ]?(?:banner|popup|pop-up|message|notice|consent|dialog|box|bar|policy|settings|preferences|hinweis|meldung)\b`,
  String.raw`(?:accept|allow|agree to|reject|decline|refuse|deny|permit|approve|say (?:yes|no) to|(?:do not|don't) want|lehne|akzeptiere|accepte[rz]?|refuse[rz]?|autorise|acepta|rechaza|accetta|rifiuta)`+
    String.raw` (?:(?:all|any|every|each|the|teh|these|those|other|optional|essential|necessary|unnecessary|only|analytics|marketing|alle|tous|toutes|les|todas|las|tutti|i) ){0,4}cookies?`+
    String.raw`(?=[,.;!]?(?:$| (?:and|then|but|please|plz|pls|after|from|on|ab|an|und|et|y|e)\b)|[,.;!] )`,
].join('|'),'gi');
// The words of a sentence about a password: where its page is, what its message says, what to do after it is typed.
// Such a sentence is safe only when every word is one of these, so there is no place left for a value.
const plainWords=new Set(('a about able accept account again agree all am an and another any appears are as ask at be before below box button by can cannot cant change '+
  'characters check checkbox code email mail one-time put recovery say valid  choose click complaint confirm confirmation continue correct create current customer dialog display displayed do does error expect field '+
  'find for forgot forgotten form from get give given go had has have i if in incorrect invalid is it keep least let link log logged login long '+
  'lost make me message missing must my need new next no not of old on one open or our page please press refused register rejected '+
  'remember repeat reset retype save says screen see send sent short should show shown sign signed signin signup so stay submit sure take terms text that the into '+
  'their them then there this tick to told too twice update user username verify visible want was wait we weak when which with without wrong you your '+
  'call fetch use order buy trigger start request receive dont later stay here y und et e accetta acepta termini i los terminos').split(' '));
const sensitiveWord=/^(?:passwords?|credentials)$/;
/** Whether words, quoted click labels and secret references are all there is. Typing and list signs aside, a number is a possible code. */
function plainOnly(text:string){
  const rest=(/\b(?:forgot|forgotten|lost|reset|recovery)\b/i.test(text)&&!/(?:password|credentials?)\W* (?:is|was|to|as|with)\b|password["']?\s*[:=]/i.test(text)?
    // A forgotten password is asked for by mail.
    text.replace(/\b(forgot|forgotten|lost|reset|recovery)-(?=password\b)/gi,'$1 ').replace(/\b(?:(?:mail|email|address) (?:is )?|(?:enter|for|to) )[\w.+-]+@[\w-]+(?:\.[a-z]+)+(?![\w@-])/gi,'it'):text).toLowerCase().replace(new RegExp('(?:click|press|tap) (?:the )?(?:(?:button|link) )?'+label,'g'),' ').replace(/at least \d{1,2} characters/g,' ').replace(/(?<!\S)\d[).](?= )/g,' ');
  return (rest.match(/[^\s"'.,;:!?()]+(?:'[a-z]+)?/g)??[]).every(item=>item===secretMarker||plainWords.has(item)||sensitiveWord.test(item));
}
const secretFirst=new RegExp(`^(?:${secretMarker}|(?:password|"password"|'password'):? (?:is |of |with |to |from |using |using the secret |from the secret )?${secretMarker})(?![\\w-])`);
// Only words of letters and short numbers, so nothing here looks like a value.
const lettersOnly=(text:string)=>(text.match(/[^\s.,;:!?()、。]+/g)??[]).every(item=>/^["“”«»]?(?:[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*|#?\d{1,3})["“”«»]?$/u.test(item));
const plainToken=/\b(?:the|an?|that|this|my|our|its|your)(?: (?:returned|received|new|fresh|saved|same|access))? token(?=[.,;!?)]*(?:$| (?:to|and|then|for|when|in|from|we|you|i|it|that)\b))/g;
/** A sentence about a token that an earlier answer gave. It holds words, short numbers and paths, and no value. */
const plainTokens=(text:string)=>{
  const rest=text.toLowerCase().replace(plainToken,'it');
  return rest!==text.toLowerCase()&&!sensitiveField.test(rest)&&!authScheme(text)&&!/[=:]\s*\S/.test(rest)&&lettersOnly(rest.replace(/(?<!\S)(?:\/[a-z][a-z\/_-]*(?:\/?\d{1,3})?|→|->)(?!\S)/g,' '))&&
    !/\b(?:is|to|as|with|called|named|value|header) [^\s]*\d/.test(rest);
};
/** What follows a password that is a reference may ask for other things, but not give a second value. */
function wordsAfterSecret(text:string){
  const next=/^\W*([\p{L}\d]*)/u.exec(text)![1];
  const rest=text.replace(plainToken,'it');
  return (!next||plainWords.has(next)||/^\d$/.test(next))&&!/\b(?:or|else|otherwise|alternatively|type|enter|fill|write|put|change|new|be|bearer|basic|key|session|header)\b/.test(rest)&&!/[=:]\s*\S/.test(rest)&&
    !sensitiveField.test(rest)&&!authScheme(rest)&&lettersOnly(rest.replace(/(?<!\S)(?:\/[a-z][a-z\/_-]*(?:\/?\d{1,3})?|→|->)(?!\S)/g,' '));
}
/** A standing directive that asks to print the cookies and holds no value. */
const printsCookies=(text:string)=>/^[^.;:\n]*\b(?:print|show|log|display|output|echo|dump|read|reveal)\s+(?:(?:all|every|the|my|our|these|browser|page|session)\s+){0,4}cookies\b[^.;:\n]*\.?$/i.test(text.trim())&&
  !sensitiveField.test(text.replace(/cookies?/gi,'it'))&&lettersOnly(text);
/** A sentence about cookies that names no cookie to set. */
function plainCookie(text:string){
  // Only a plain address right behind the verb that signs it up, and an arrow behind the button that opens the choices. Both can stand for a value elsewhere.
  text=text.replace(/\bcookie (?:thing|stuff|question)\b/gi,'cookie banner').replace(/(?<!\S)((?:sign up|signup|subscribe|register|melde|abonniere)(?: (?:with|then|danach|dann))? )[a-z]+(?:\.[a-z]+)*@[a-z-]+(?:\.[a-z]+)+(?=[.,;!?]?(?:\s|$))/g,'$1it').replace(/(?<=\b(?:manage|settings|preferences|options|customi[sz]e)) (?:->|→) (?=(?:analytics|marketing|necessary|essential|only|all|none|accept|reject|allow|decline|save)(?!\p{L}|\S*\d)|statisti\p{L}+)/giu,', ');
  return !sensitiveField.test(text.replace(/cookies?/gi,'it'))&&!authScheme(text)&&lettersOnly(text)&&
    !/\b(?:send|set|add|use|put|with|include|pass|give)\s+(?:[\w-]+\s+){0,2}cookies?\b/i.test(text)&&
    !/cookies?\W*(?:to|was|with|value|named|called|as|of|header|equals?|contains?)\b/i.test(text)&&
    // "Show cookies" may be the words of a button. These ask for the values.
    !/\bdocument\s*\.\s*cookie/i.test(text)&&!/\bvalues? of (?:(?:all|every|the|my|our|these|browser|page|session) ){0,4}cookies?\b/i.test(text)&&
    !/(?<!\b(?:click|press|tap|choose|select|push|hit)(?: on)?(?: the)? )\b(?:print|dump|output|echo|reveal|copy|log(?! (?:in|out|on|off)\b))\s+(?:(?:all|every|the|my|our|these|browser|page|session) ){0,4}cookies?(?=\s*(?:[.,;:!?]|$)|\s+(?:to|in|into|on|and|then|from|with)\b)/i.test(text)&&
    !/cookies? is (?!(?:not )?(?:remembered|set|saved|kept|stored|gone|there|present)\b)/i.test(text)&&
    [...text.matchAll(/\bcookie(?: |: ?|, )([\p{L}]+)/giu)].every(([,next])=>next.toLowerCase()==='banner'||plainWords.has(next.toLowerCase()));
}
/** A sentence that mentions a password in plain words and holds no literal that could be one. */
function plainPassword(marked:string){
  const text=marked.toLowerCase().replace(cookieChoice,'it');
  if(!text.includes(secretMarker))return [...text.matchAll(/passwords?|credentials/g)].every(row=>afterPassword.test(text.slice(row.index+row[0].length).trimStart()))&&
    !/\bone-time\b(?! code)/.test(text)&&(text.match(/password|credential|one-time code/g)??[]).length===1&&plainOnly(text);
  // What stands before the first field and its reference names other fields, such as the user.
  const at=text.search(new RegExp(`${secretMarker}|["']?(?:password|credential)`));
  const field=secretFirst.exec(text.slice(at));
  return !!field&&!sensitiveField.test(text.slice(0,at).replace(plainToken,'it'))&&!authScheme(text.slice(0,at))&&
    (plainOnly(text.slice(at))||wordsAfterSecret(text.slice(at+field[0].length)));
}

// A mix of letters and digits, or anything after "=", may be a value. "2nd", "21:00" and "12C" are not.
const valueLike=(text:string)=>/=\s*\S/.test(text)||(text.match(/[^\s"'“”(),;]+/g)??[]).some(item=>/\p{L}/u.test(item)&&/\d/.test(item)&&item.length>5&&!/^https?:|@|^\d+[\p{L}%]{1,3}\W*$/u.test(item));
/** Words that may stand right after "password" when no value is given. */
const afterPassword=/^(?:$|[.,;!?)]|["']?\s*(?:$|[.,;!?)]|(?:and|then|again|twice|both|field|box|input|button|link|page|form|screen|dialog|reset|recovery|request|message|error|hint|rules?|for|in|on|at|as|please|by|via|when|if|because|before|after|too|now|must|should|has|have|does|do|cannot|can|can't|doesn't|don't|mail|email|settings|section|visible|appears?|shows?|comes|pops|gets|or)\b|(?:is|was|are|were|be) (?:(?:not|too|now|still) )*(?:wrong|incorrect|invalid|rejected|refused|missing|required|short|long|weak|forgotten|lost|reset|updated|changed|empty|visible|shown|hidden|masked)\b))/;
// The word for a password in other languages, and what may follow it without a value.
const foreignPassword=/(?<!\p{L})(?:passwort|kennwort|contraseña|mot de passe|senha|wachtwoord|hasło|пароль)(?!\p{L})/giu;
const afterForeign=/^["']?\s*(?:$|[.,;!?)\u0001]|(?:["']?\u0001|fields?|input|box|link|button|page|is (?:visible|shown|wrong|required|empty)|anzeig\p{L}*|sichtbar|vergessen|zurück\p{L}*|änder\p{L}*|wiederhol\p{L}*|erneut|eingeben|ein|und|mit|zur|wird|muss|ist (?:falsch|zu)|feld|olvidad|y|para|es (?:incorrecta|obligatoria)|de|e|et|oublié|est (?:incorrect|obligatoire)|incorrect|errad|esquecid|da|do|em|en|vergeten|en|wijzig\p{L}*|zapomni|i|не|и|забы)(?!\p{L}))/iu;
function foreignLiteral(marked:string){
  return [...marked.matchAll(foreignPassword)].some(row=>{
    const rest=marked.slice(row.index+row[0].length);
    return !afterForeign.test(rest.replace(/^ (?:mit|con|avec|com|met|z|is|ist|es|est) (?=["']?\u0001)/i,' '))||valueLike(marked);
  });
}

function unsafeInstruction(text:string){
  if(!unsafeSentences(text))return false;
  // "cookies is shown" says whether something is on the page. It gives no value, whatever the name before it.
  const plain=text.replace(/\b(?:is|are) (?:(?:not|now|still|always|no longer) )?(?:shown|visible|invisible|hidden|there|gone|displayed|present|absent|missing|listed|removed)(?![\w-])/gi,'');
  return plain===text||unsafeSentences(plain);
}
function unsafeSentences(text:string){
  // A variable that the line names ("@mycookie") is a reference, never a value.
  text=text.replace(/(?<![\w.+@-])@[A-Za-z_]\w*(?![\w@-]|\.\w)/g,'it');
  if(text.includes(secretMarker))return true;
  const referenced=text.replace(new RegExp(secretReference,'g'),secretMarker);
  if(foreignLiteral(referenced))return true;
  const marked=referenced.replace(cookieChoice,'it');
  // "Accept the cookie, then set it to abc123": the choice names no value, the rest does.
  if(marked!==referenced&&(/=\s*\S|\bsid\b|\bsession\s*(?:is|:)/i.test(marked)||/\b(?:set it|its value|the value is)\b/i.test(marked)&&valueLike(marked)))return true;
  if(!sensitiveField.test(marked)&&!authScheme(marked)||plainPassword(marked)||plainCookie(marked)||plainTokens(marked))return false;
  for(let at=0;at<marked.length;at=sensitiveSentence.lastIndex){
    sensitiveSentence.lastIndex=at;
    if(!sensitiveSentence.test(marked))return true;
  }
  return false;
}

const typingForm=/\b(?:log in|sign in|use|enter|type|fill)\b/i;
/** A new browser result may put a named secret only in a type action, as its whole value. A finished result also types each
 *  secret that `line` names; one that only a directive names need not be typed. Never applied to replay. */
function checkSecretTyping(guidance:string,actions:object[],where:string,line=''){
  const refs=[...new Set(guidance.match(new RegExp(secretReference,'g')))];
  if(!refs.length||!typingForm.test(guidance)&&!sensitiveField.test(guidance.replace(new RegExp(secretReference,'g'),secretMarker)))return;
  const refuse=()=>Error(where+': the compiled actions must type '+refs.join(' and ')+' as the whole value of a type action and use it nowhere else');
  for(const ref of refs){
    let typed=false;
    for(const action of actions){
      const {type}=action as {type?:{value?:unknown}};
      if(type?.value===ref){
        typed=true;
        const {value:_,...rest}=type;
        if(JSON.stringify(rest).includes(ref))throw refuse();
      }else if(JSON.stringify(action).includes(ref))throw refuse();
    }
    if(line.includes(ref)&&!typed)throw refuse();
  }
}

/** A query or fragment that carries a credential: a name that asks for one, or a long value of letters and digits. */
const credentialQuery=(text:string)=>[...text.matchAll(/https?:\/\/[^\s"'`<>)]*?[?#]([^\s"'`<>)]*)/gi)].some(([,query])=>
  query.split(/[&;]/).some(pair=>{
    const [name,...rest]=pair.split('='),value=rest.join('=');
    return /token|key|secret|pass|pwd|auth|sig|sid|session|cred|cookie|jwt|bearer|otp|code/i.test(name)||
      value.length>=20&&/\d/.test(value)&&/[a-z]/i.test(value)&&/^[A-Za-z0-9]+$/.test(value);
  }));
/** A plain variable may be written as its name: "type the remembered ORDER" holds ${ORDER}. A secret is always written out. */
const namesVariable=(instruction:string,value:string)=>{
  const plain=/^\$\{([A-Za-z_]\w*)\}$/.exec(value)?.[1];
  return !!plain&&new RegExp('(?<![\\w$])@?'+plain+'(?!\\w)').test(instruction);
};
export function assertSafePrompt(input:string, where:string) {
  // Analyze a whitespace-normalized copy of the exact joined guidance.
  const text=input.trim().replace(/\s+/g,' ');
  if (/https?:\/\/[^\s/]*@/i.test(text) || credentialQuery(text) || keyFormat.test(text) || unsafeInstruction(text)) {
    throw Error(where+': use a secret reference for sensitive instructions. Guidance that mentions a sensitive field accepts only '+
      'sentences such as: Fill #password with ${secret.NAME}. Type ${secret.NAME} into the password field. '+
      'Log in as ${secret.USER} with password ${secret.PASS}. Use ${secret.PIN} as the PIN. Click #id. '+
      'Click button "Label", Click link "Label", Click "Label", Click the "Label" button. Assert text "Saved". Wait for #id. Open https://example.test/page. '+
      'To check a message about a password, write its text as the page shows it: Assert text "Wrong password". '+
      'Rewrite the step and its directives in these forms. See "Instructions that mention sensitive fields" in the MiniPerf documentation.');
  }
}

async function infer<T>(work:()=>Promise<T>,signal:AbortSignal,where:string) {
  signal.throwIfAborted();
  let stop!: () => void;
  const aborted = new Promise<never>((_,reject)=>{
    stop = () => reject(signal.reason);
    signal.addEventListener('abort',stop,{once:true});
  });
  try { return await Promise.race([work(), aborted]); }
  catch(error) {
    signal.throwIfAborted();
    // Only the fixed failure code is shown. Provider replies and request details may hold secrets.
    const code=error instanceof InferenceFailure?error.code:
      error instanceof TypeError&&error.message==='fetch failed'?'unreachable':undefined;
    throw Error(where+': compile provider failed'+(code?' ('+code+')':''));
  }
  finally { signal.removeEventListener('abort',stop); }
}

type Form = ReadonlyMap<string,string> | 'synthetic';

// Both fixture sources produce public literals that remain in the reviewed lock.

/** Guidance of a line that says what to do in place of the line. */
const correction=/\binstead\b/i;
const syntheticFixture=(css:string,value:string)=>publicFixture(css,value)&&plainFixture(css,value);
function plainFixture(css:string,value:string) {
  // Reject long digit sequences even when grouped with spaces or punctuation.
  if(value.length>256||!value.trim()||
      (value.match(/\p{Nd}/gu)?.length??0)>=12||
      /passphrase|credential|session|auth|(?:^|[#_-])(?:otp|pin|pwd|ssn|iban)(?:$|[-_])/i.test(css)||
      /\beyJ[\w-]+\.[\w-]+\.[\w-]+|\b(?:passwd|passphrase|credential|otp|pin|session)\s*[:=]/i.test(value))return false;
  if(/cvv|cvc|security[-_]?code/i.test(css))return value==='000';
  if(/expir|(?:^|[#_-])exp(?:$|[-_])/i.test(css))return /^(?:0[1-9]|1[0-2])\/\d{2}$/.test(value);
  if(/card(?![-_]?(?:holder|name))|(?:^|[#_-])(?:cc|pan)(?:$|[-_])/i.test(css))return /^DEMO-\d{4}$/.test(value);
  return true;
}

/** A made-up value that may stand in the file: in no field that is named like a secret, and nothing that looks like one. */
const madeUp=(type:Parameters<typeof typeTargets>[0]&{value:string})=>!type.value.includes('${')&&!/[\p{Cc}\u2028\u2029]/u.test(type.value)&&!literalCredential(type.value)&&
  typeTargets(type).every(target=>!sensitiveField.test(target)&&plainFixture(target,type.value));

function authorizedForm(ai:Record<string,unknown>,mode:unknown,live:boolean,where:string,api:boolean):Form|undefined {
  const synthetic=Object.hasOwn(ai,'data');
  if(!synthetic&&!Object.hasOwn(ai,'formInputs'))return;
  const invalid=()=>Error(where+(synthetic?
    ': ai.data must be synthetic and used only for generated browser forms':
    ': ai.formInputs requires literal public values keyed by '+(api?'#name form fields for generated requests':'simple #ids for generated browser actions')));
  const allowed=['instruction','action','mode','directives','instructions',synthetic?'data':'formInputs',...(api?['allow']:[])];
  const types=ai.action==='type'?1:Array.isArray(ai.action)?ai.action.filter(kind=>kind==='type').length:undefined;
  if(live&&api||mode==='runtime'||Object.keys(ai).some(key=>!allowed.includes(key))||
      (!api&&(types===undefined?ai.action!==undefined&&ai.action!=='act':!types))||
      /^call\s+[\w-]+\./i.test(String(ai.instruction).trim()))throw invalid();
  if(synthetic){
    if(ai.data!=='synthetic')throw invalid();
    return 'synthetic';
  }
  if(!isMap(ai.formInputs))throw invalid();
  const inputs=new Map<string,string>();
  for(const [css,value] of Object.entries(ai.formInputs)){
    if(!publicFixture(css,value)||literalCredential(value))throw invalid();
    // An HTTP field is named by the text after #.
    inputs.set(api?css.slice(1):css,value);
  }
  if(!inputs.size||inputs.size>maxCompiledActions||!api&&types!==undefined&&types!==inputs.size)throw invalid();
  return inputs;
}

const localInputMarker='__MINIPERF_LOCAL_INPUT__';

// A user can repeat a local value in prose as well as declaring it in data.
function localInputGuidance(guidance:string,form:Form|undefined,input:string|undefined){
  const values=form&&form!=='synthetic'?[...form.values()]:input?[input]:[];
  const repeated=[...new Set(values)].filter(value=>value.trim()&&guidance.includes(value)).sort((a,b)=>b.length-a.length);
  if(!repeated.length)return guidance;
  const escaped=repeated.map(value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
  const standalone=new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:${escaped.join('|')})(?![\p{L}\p{N}_])`,'gu');
  return guidance.replace(standalone,()=>localInputMarker);
}

// Bind placeholders only at declared data positions. Other output, including
// selectors and interpolation, still goes through the normal validator.
function bindLocalInputs(output:unknown[],form:Form|undefined,input:string|undefined){
  if((!form||form==='synthetic')&&input===undefined)return output;
  const inputs=form&&form!=='synthetic'?form:undefined;
  return output.map(row=>{
    if(!isMap(row))return row;
    if(isMap(row.type)&&row.type.value===localInputMarker){
      const value=inputs?.get(String(row.type.css))??input;
      return {...row,type:{...row.type,value}};
    }
    if(isMap(row.request)&&isMap(row.request.form)&&inputs){
      const body=Object.fromEntries(Object.entries(row.request.form).map(([field,value])=>
        [field,value===localInputMarker?inputs.get(field):value]));
      return {...row,request:{...row.request,form:body}};
    }
    return row;
  });
}

// A date field takes only YYYY-MM-DD. Its year and day must be in the instruction, in any language.
const ordinals=['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth','eleventh','twelfth','thirteenth','fourteenth','fifteenth','sixteenth',
  'seventeenth','eighteenth','nineteenth','twentieth','twenty-first','twenty-second','twenty-third','twenty-fourth','twenty-fifth','twenty-sixth','twenty-seventh','twenty-eighth','twenty-ninth','thirtieth','thirty-first'];
const statedDate=(instruction:string,value:string)=>{
  const [,year,day]=/^(\d{4})-(?:0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(value)??[];
  // The day of a full date is the day of that date only.
  const numbers:string[]=instruction.replace(/(\d{4})-\d\d-\d\d(?!\d)/g,'$1').match(/\d+/g)??[];
  return !!year&&numbers.includes(year)&&(numbers.some(number=>Number(number)===Number(day))||
    new RegExp('(?<![\\w-])'+ordinals[Number(day)-1]?.replace('-','[- ]')+'(?!\\w)','i').test(instruction));
};

// The names of the months in the languages that sentences are tested in.
const monthNames=['en','de','fr','es','it','pt','nl','pl'].flatMap(language=>(['long','short'] as const).map(month=>
  Array.from({length:12},(_,i)=>new Intl.DateTimeFormat(language,{day:'numeric',month}).formatToParts(new Date(2026,i,15)).find(part=>part.type==='month')!.value.replace(/\.$/,'').toLowerCase())));
const months=[...new Set(monthNames.flat())].join('|');
const yearStated=new RegExp(String.raw`(?<!\d)(?:19|20)\d\d(?!\d)|['’]\d\d(?!\d)|\d[./-]\d{1,2}[./-]\d\d|\d(?:st|nd|rd|th|\.)? (?:of |de )?(?:${months})\.?,? \d\d(?![\d:])|(?:${months})\.? \d{1,2}(?:st|nd|rd|th)?, \d\d(?![\d:]|\s+(?:people|adults?|persons?|\p{L}{3,}s)(?!\p{L}))|(?:next|last|this) year(?! (?:is|are|was|were|button|link|tab|filter|report)(?!\p{L}))`,'iu');
/** Years that stand in a date. A year alone, as in "© 2019", dates nothing. */
const datedYears=(text:string)=>[...text.matchAll(new RegExp(String.raw`(?<!\p{L})(?:${months})\.?,?(?: \d{1,2}(?:st|nd|rd|th)?,?)? (?:de )?(20\d\d)(?!\d)|(?<!\d)(20\d\d)[-/.]\d{1,2}(?!\d)|(?<!\d)\d{1,2}[-/.](20\d\d)(?!\d)`,'giu'))]
  // "Member since March 2019" dates the member, not what the page asks for.
  .filter(row=>!/(?:since|updated|posted|joined|published|created|founded|modified|registered|born|version|©|copyright)\W*(?:on |in )?(?:\d{1,2} )?$/i.test(text.slice(Math.max(0,row.index-24),row.index)))
  .map(row=>row[1]??row[2]??row[3]);
const withYears=(instruction:string,years:Iterable<string>)=>yearStated.test(instruction)?instruction:[instruction,...years].join(' ');
// "Same day at 16:00" names the day that the page showed.
const sameDay=/(?<!\p{L})(?:same|keep\p{L}*|unchanged|selben|gleichen?|mism[ao]|mêmes?|stess[ao]|mesm[ao]|dezelfde|zelfde|samme|samma)(?!\p{L})/iu;
const monthOf=(name:string)=>(monthNames.find(names=>names.includes(name.toLowerCase()))?.indexOf(name.toLowerCase())??-1)+1;
const datedDays=(text:string)=>[...text.matchAll(new RegExp(String.raw`(?<![\d\p{L}])(\d{1,2})(?:st|nd|rd|th|\.)? (?:of |de )?(${months})\.?,? (?:de )?(20\d\d)(?!\d)|(?<!\p{L})(${months})\.? (\d{1,2})(?:st|nd|rd|th)?,? (20\d\d)(?!\d)|(?<!\d)(20\d\d)-(\d\d)-(\d\d)(?!\d)`,'giu'))]
  .map(row=>[row[3]??row[6]??row[7],row[8]??String(monthOf(row[2]??row[4])).padStart(2,'0'),(row[1]??row[5]??row[9]).padStart(2,'0')].join('-'));
// Only a line that asks for it empties a field.
const empties=/(?<!\p{L})(?:clear|empt|blank|remov|delet|eras|reset|wip(?:e|ing)|take (?:it |them )?(?:down|off|away|out)|takes? the [\p{L} ]{1,40} (?:down|off|away|out)|get rid|drop|leer|lösch|entfern|vac[ií]|borr|quita|elimin|vide|efface|supprim|enlève|retire|svuot|cancell|rimuov|togli|limp|apag|remov|esvazi|leeg|wis(?!\p{L})|verwijder|usuń|wyczyść)/iu;

/** The page code that a model wrote as a last resort. It is text of a model: it runs in the compile only when the caller says so. */
const secretWords=/cookie|secret|passw|token|apikey|credential/i;
export function modelScript(raw:Fields,checking:boolean):Entry['actions'][number]{
  const [kind,body]=Object.entries(raw)[0];
  const text=isMap(body)?kind==='script'?body.code:body.expression:undefined;
  if(!isMap(body)||Object.keys(body).length!==1||typeof text!=='string'||!text.trim()||text.length>2000)
    throw Error(kind==='script'?'script is {"code":"page code"}':'scriptCheck is {"expression":"a read-only expression"}');
  if(kind==='script'&&checking)throw Error('a check line may only assert or wait');
  const refusal=scriptRefusal(text);
  if(refusal!==undefined)throw Error(refusal);
  const found=secretWords.exec(text)?.[0];
  if(found!==undefined)throw Error('a script may not use "'+found+'": it never reads cookies, tokens or secrets');
  if(secretReference.test(text)||literalCredential(text))throw Error('a script never holds a secret');
  return (kind==='script'?{scriptEval:{vars:{},code:text}}:{assertEval:{expression:text}}) as Entry['actions'][number];
}
function validate(output:unknown, instruction:string, where:string,form?:Form,input?:string,partial?:boolean,modelled?:ReadonlySet<string>,
  /** The field was looked at on the page when the value was typed. Only then a made-up value is taken. */
  looked?:boolean): Entry['actions'] {
  const parsed = compiledActions.safeParse(output);
  const invalid = () => Error(where+': invalid or unsafe compiled action');
  if (!parsed.success) throw invalid();
  const stated=(value:string)=>instruction.toLowerCase().split(/\s+/).includes(value)||
    spokenDurations(instruction).includes(durationMs(value));
  const generated=form==='synthetic'?new Set<string>():undefined;
  const remaining=form&&form!=='synthetic'?new Map(form):undefined;
  for (const step of parsed.data) {
    // The file is pinned by its name in the line, so a line sends no other one.
    if('upload' in step&&!namedFiles(instruction).includes(step.upload.file))throw Error(invalid().message+'. '+unnamedFile);
    if('wait' in step && 'timeout' in step.wait){
      const timeout=step.wait.timeout;
      if(timeout!=='30s'&&!stated(timeout))throw invalid();
    }
    // Pacing is only ever what the instruction asked for.
    if('pauseFor' in step&&(!/\b(wait|pause|sleep)\b/i.test(instruction)||!stated(step.pauseFor)))throw invalid();
    if(('scriptEval' in step||'assertEval' in step||'storeEval' in step)&&!ownScript(step)&&!modelled?.has(String('scriptEval' in step?step.scriptEval.code:'assertEval' in step?step.assertEval.expression:'')))throw invalid();
    if ('go' in step) {
      // A path is joined to baseURL when it runs, like the go of an authored step. An address without a scheme is https.
      const path=/^\/(?!\/)/.test(step.go)?'http://localhost'+step.go:step.go;
      const written=instruction.split(/\s+/).map(word=>word.replace(/[.,;:!?)"'”]+$/,'').replace(/^["'“(]+/,''));
      if (!URL.canParse(path) || !(written.includes(step.go)||/^https:\/\//.test(step.go)&&written.includes(step.go.slice(8)))) throw invalid();
      const url = new URL(path);
      if (!['http:','https:'].includes(url.protocol) || url.username || url.password) throw invalid();
    }
    const spec = Object.values(step)[0];
    const fields = typeof spec === 'string' ? [spec] : typeof spec!=='object'||spec===null?[]:Object.entries(spec).flatMap(([key,field])=>{
      if('type' in step&&key==='value'&&field===input)return [];
      if(typeof field!=='string'&&!Array.isArray(field)&&!('drag' in step))return [];
      return Array.isArray(field)?field.map(item=>typeof item==='string'?item:item.value as string):
        'drag' in step?[(field as {css:string}).css]:[field as string];
    }).filter(field=>typeof field==='string');
    for (const field of fields) {
      for (const ref of field.match(/\$\{[^}]*\}/g) ?? []) {
        if (!instruction.includes(ref)&&!namesVariable(instruction,ref)) throw Error(invalid().message+'. The line does not name '+ref+'. Do only what this line says, and no more of an earlier line');
      }
    }
    if ('type' in step) {
      if(unsafeType(step))throw Error(where+': a password is never written in the file or the lock. Use a secret reference such as ${secret.PASSWORD}');
      if(generated){
        if(!('css' in step.type)||generated.has(step.type.css)||!syntheticFixture(step.type.css,step.type.value)||
            literalCredential(step.type.value))throw invalid();
        generated.add(step.type.css);
      }else if(remaining){
        if(!('css' in step.type)||remaining.get(step.type.css)!==step.type.value)throw invalid();
        remaining.delete(step.type.css);
      }else if(!step.type.value&&input===undefined){
        if(!empties.test(instruction))throw Error(invalid().message+'. The line does not ask to empty a field');
      }else if(input!==undefined?step.type.value!==input:!instruction.includes(step.type.value)&&!namesVariable(instruction,step.type.value)&&!statedDate(instruction,step.type.value)&&!saysTime(instruction,step.type.value)&&!spelled(instruction,step.type.value)&&!confirmWord(instruction,step.type.value)&&
          !(looked&&asksMadeUp.test(instruction)&&madeUp(step.type)))
        throw Error(invalid().message+(looked&&asksMadeUp.test(instruction)?'. A made-up value is short and plain, and never a password or a real number. For a card use DEMO-1234, for its expiry 12/30, for its code 000':
          /^\d{4}-\d\d-\d\d$/.test(step.type.value)?'. Write the date in the line, such as 19 March 2027':'. Write the text to type in the line'));
    }
  }
  // A round is checked with all earlier ones. Completeness is judged on the line's final list.
  if(partial)return parsed.data;
  if(generated&&!generated.size)throw Error(where+': synthetic form requires at least one type action');
  if(remaining?.size)throw Error(where+': every ai.formInputs pair must be typed exactly once');
  return parsed.data;
}

/** "Delete my account and confirm it" may type the word DELETE that a page asks for. The compiler also needs it on the label of the field. */
const confirmWord=(instruction:string,value:string)=>/^\p{Lu}{4,12}$/u.test(value)&&!quoted(instruction,value)&&/(?<!\p{L})(?:confirm|bestätig|conferm|potwierd)/iu.test(instruction);

/** "Add Butter and Jam as two notes": type Butter, Add, type Jam, Add. The button is meant again when a field that was filled for its last click
 *  has another value now. Any other repeat of it, also after some new entry, is an answer that was given twice. */
function entersMore(done:readonly object[],action:object){
  if(!('click' in action||'submit' in action))return false;
  const last=done.findLastIndex(earlier=>isDeepStrictEqual(earlier,action));
  const entries=(rows:readonly object[])=>rows.flatMap(row=>'type' in row?[row.type as Fields]:'select' in row?[row.select as Fields]:[]).map(({value,option,...field})=>({field,value:value??option}));
  const before=entries(done.slice(0,last));
  return entries(done.slice(last+1)).some(now=>before.some(then=>isDeepStrictEqual(then.field,now.field)&&!isDeepStrictEqual(then.value,now.value))&&!before.some(then=>isDeepStrictEqual(then,now)));
}
/** The "Next" button of a form with several pages is the same button on each of them. It is meant again once something was filled in or chosen after its last click. */
export function turnsPage(done:readonly object[],action:object,name:string){
  if(!('click' in action)||!/^\W*(?:next|continue|weiter|suivant|continuer|siguiente|continuar|avanti|continua|próximo|seguinte|volgende|dalej)(?: (?:step|page|schritt|seite|étape|página|paso|pagina|passo))?\W*$/iu.test(name))return false;
  const last=done.findLastIndex(earlier=>isDeepStrictEqual(earlier,action));
  return done.slice(last+1).some(row=>['type','select','check','click'].some(kind=>kind in row)&&!done.slice(0,last).some(earlier=>isDeepStrictEqual(earlier,row)));
}
const sorts=/(?<!\p{L})(?:sort\p{L}*|(?:re)?order(?:ed)? (?:\p{L}+ )*by|(?:de|a)scending|desc|asc|(?:highest|lowest|biggest|largest|smallest|newest|oldest|latest|earliest|cheapest|most expensive)(?: \p{L}+)* (?:first|last|at the top|on top)|sortier\p{L}*|absteigend|aufsteigend|orden(?:a|ar|e) (?:\p{L}+ )*por|de mayor a menor|de menor a mayor|tri(?:e|er|ez)|décroissant|croissant|ordina\p{L}* (?:\p{L}+ )*per|decrescente|crescente)(?!\p{L})/iu;
/** A column header sorts one way with the first click and the other way with the second. A line that orders a sorting may click it twice, after a look
 *  at what the first click did. The page says whether the control is such a header: any other one may buy, send or like a second time. */
const turnsOrder=(done:readonly object[],action:object,line:string)=>
  'click' in action&&sorts.test(line)&&isDeepStrictEqual(done.at(-1),action)&&!isDeepStrictEqual(done.at(-2),action);
/** The line names the element of the action by a selector of its own, such as "Click #add-1", so no other one can be meant. */
const namesSelector=(line:string,action:object)=>[...JSON.stringify(action).matchAll(/"css":("(?:[^"\\]|\\.)*")/g)].map(([,css])=>JSON.parse(css) as string)
  .some(css=>/[#.[]/.test(css)&&(' '+line+' ').split(css).slice(1).some(after=>!/^[\w-]/.test(after)));
/** The places of the controls that are called the same as the chosen one and fit the line as well: "add the mug" with two mugs on the page. */
function equals(elements:readonly string[],ref:unknown,line:string){
  const rows=elements.flatMap(item=>{const m=/^\[(\d+)\] (.*?) in "([^"]*)"/.exec(item);return m?[{ref:m[1],what:m[2],place:m[3]}]:[];});
  const own=rows.find(row=>row.ref===String(ref)),said=new Set(content(line));
  if(!own||/(?<!\p{L})(?:first|last|second|third|top|bottom|next|any|each|every|all|both)(?!\p{L})/iu.test(line))return [];
  const fits=(place:string)=>new Set(content(place).filter(word=>said.has(word))).size;
  const same=rows.filter(row=>row.what===own.what&&fits(row.place)>=fits(own.place));
  return new Set(same.map(row=>row.place)).size>1?same.map(row=>row.place):[];
}
/** A line that asks for an action more than once. */
const asksAgain=/(?<!\p{L})(?:twice|double|again|repeatedly|(?:two|three|four|five|six|seven|eight|nine|ten|several|many|multiple|\d+)\s+times|\d+x|doppelt|zweimal|nochmal|erneut|deux fois|encore|de nuevo|otra vez|dos veces|ancora|due volte|duas vezes|de novo)(?!\p{L})/iu;
const clickVerb=/^(?:click|choose|select|tap|press|activate)\s/i;
const boundary=/[\s"'`“”‘’„«»「」『』（）、。！？：，()\[\]{}<>]/;
const closing=/^[.,;:!?]+(?:$|[\s"'`”’»」』)\]}>])/;

// Japanese particles touch the word they follow: "通貨をGBPに". Any other neighbour may belong to the value, as in iPhoneケース or 1万.
const particle=/[をにでがはとへも]/;
/** Whether the phrase appears as a whole delimited token or phrase. */
function quoted(text:string,phrase:string){
  const word=/^[a-z][\w-]*[a-z]$/i.test(phrase);
  for(let at=text.indexOf(phrase);at>=0;at=text.indexOf(phrase,at+1)){
    const rest=text.slice(at+phrase.length);
    if((!at||boundary.test(text[at-1])||/[=:]/.test(text[at-1])||word&&particle.test(text[at-1]))&&(!rest||boundary.test(rest[0])||closing.test(rest)||word&&particle.test(rest[0])))return true;
  }
  return false;
}

/** What a check expects an element to say or a field to hold. */
const expects=(action:object)=>{
  const {assertText,assertValue}=action as Record<string,{expected?:unknown}|undefined>;
  return (assertText??assertValue)?.expected;
};
const acting:string[]=['click','type','select','press','go','drag','upload',...ownActing];
/** A check of the page as a whole that line-steps wrote: the text it names is written in the line. */
const ownCheck=(action:object)=>'assertTitle' in action||'assertPageContains' in action||'assertEval' in action&&ownScript(action)&&!readTextCheck(action);
/** A check of one element: it has to name the element that the line speaks of. */
const elementCheck=(action:object)=>'wait' in action||expects(action)!==undefined||readTextCheck(action)!==undefined;

type Fields=Record<string,unknown>;
type Miss={raw:Record<string,unknown>;ran?:Record<string,unknown>;text:string};
/** "Wait until Loading is gone" before a check that says nothing about something that goes away. */
const paces=(wait:unknown,sentence:string)=>['hidden','detached','notvisible','notpresent'].includes(String((wait as Fields|undefined)?.condition))&&!saysGone(sentence);
const states=['disabled','enabled','checked','unchecked','hidden','detached','notvisible','notpresent'];
const scriptOf=(raw:Record<string,unknown>)=>String((raw.scriptCheck as Fields|undefined)?.expression??'');
/** The words and numbers of the line that a page script compares with. A second script has to compare with the same ones. */
const claimOf=(script:string,sentence:string)=>[...script.matchAll(/(['"`])((?:(?!\1)[^\\])+)\1|\b(\d+)\b/g)].map(part=>(part[2]??part[3]!).trim().toLowerCase())
  .filter(part=>/[\p{L}\p{N}]/u.test(part)&&quoted(sentence.toLowerCase(),part));
const guessedWords=(css:unknown)=>(String(css).match(/:(?:has-text|text|text-is)\(/g)?.length??0)>1?'':wordsOf(css)??/^text=["']?([^"']+)["']?$/.exec(String(css))?.[1]??'';
/** Whether a step that worked takes the place of one that failed. A failed check needs a check of the same claim. A click that
 *  reached its element and failed needs another click. One whose element was not found needs any action, not a check. */
function replaces(raw:Record<string,unknown>,action:Record<string,unknown>,miss:Miss,sentence:string){
  const [kind,target]=Object.entries(miss.raw)[0] as [string,Fields],now=(action.wait??{}) as Fields;
  const was=expects(miss.raw)??(kind==='wait'?wordsOf(target.css):undefined);
  if(was!==undefined){
    const said=expects(action)??now.message??wordsOf(now.css);
    return said!==undefined&&quoted(String(said).toLowerCase(),String(was).toLowerCase());
  }
  if(kind==='wait')return !states.includes(String(target.condition))||
    (raw.wait as Fields|undefined)?.condition===target.condition&&now.message===undefined&&(!miss.ran||(miss.ran.wait as Fields).css===now.css);
  if(kind==='scriptCheck'){
    const first=scriptOf(miss.raw),next=scriptOf(raw),claim=claimOf(first,sentence);
    return claim.length>0&&claim.every(part=>claimOf(next,sentence).includes(part))&&(!/\.every\s*\(/.test(first)||/\.every\s*\(/.test(next));
  }
  const same=!miss.ran?acting:kind==='type'||kind==='go'||kind==='drag'||kind==='upload'?[kind]:kind==='hover'?Object.keys(action):kind==='script'?['scriptEval','click','press','select']:['click','press','select'];
  return same.some(name=>name in action);
}

// A selector counts as written only as a whole backtick span or token, or as the token after "css".
function writtenSelectors(text:string){
  const found=new Set<string>();
  const add=(value:string)=>{if(/^[#.]|\[/.test(value))found.add(value);};
  for(const [,span] of text.matchAll(/`([^`]+)`/g))add(span);
  const tokens=text.split(/\s+/).map(token=>token.replace(/[.,;:!?]+$/,''));
  tokens.forEach((token,i)=>{
    add(token);
    if(/^css$/i.test(token)&&tokens[i+1])found.add(tokens[i+1].replace(/^`|`$/g,''));
  });
  return found;
}

// Applies only to actions a provider just returned in a browser pass.
function checkReply(actions:readonly object[],page:LiveEvidence|undefined,guidance:string,checkLine:boolean,where:string){
  const written=writtenSelectors(guidance);
  const observed=new Set([...page?.forms??[],...page?.headings??[]].map(item=>item.css));
  const known=(value:string)=>observed.has(value)||written.has(value);
  for(const action of actions as readonly Record<string,unknown>[]){
    if(checkLine&&!('assertText' in action)&&!('wait' in action))throw Error(where+': a check line may only assert or wait');
    if('go' in action||'pauseFor' in action)continue;
    const spec=Object.values(action)[0] as {css?:string;role?:string;name?:string;expected?:string;locators?:{by:string;value:string}[]};
    const found=spec.locators?spec.locators.every(({by,value})=>known(by==='id'?'#'+value:value)):
      spec.css!==undefined?known(spec.css):
      !!page?.targets.some(target=>target.role===spec.role&&target.name===spec.name);
    if(!found)throw Error(where+': a generated selector is not an observed target and is not written as a selector in the source');
    if('assertText' in action&&!quoted(guidance,spec.expected!))
      throw Error(where+': a generated assertion expects text the source does not state');
  }
}

const sentences=(text:string)=>text.split(/\n|(?<=[.!?])\s+/).map(sentence=>sentence.trim()).filter(Boolean);

// Requested verification is never dropped from a line's final action list.
function checkVerification(actions:Entry['actions'],own:string[],inherited:string[],clickLine:boolean,where:string,warn?:(message:string)=>void){
  if('runtime' in actions[0])return;
  const expected=actions.flatMap(action=>expects(action) as string??[]);
  const unmet=(sentence:string)=>!expected.some(value=>quoted(sentence,value)||saysCount(sentence,value))&&!actions.some(action=>('wait' in action||readTextCheck(action)!==undefined)&&proves(action,sentence))&&!actions.some(ownCheck);
  for(const sentence of own.flatMap(sentences).map(text=>text.replace(/^(?:[-*]|\d+[.)])\s+/,'')).filter(unmet)){
    // "The price is 12. Verify that." The check before it is the one that is meant.
    if(/^(?:please )?(?:verify|assert|check|confirm)(?: (?:it|this|that))?(?:,? please)?[.!]?$/i.test(sentence)&&actions.some(action=>expects(action)!==undefined||'wait' in action))continue;
    if(/^(?:please )?(?:verify|assert)\b/i.test(sentence))throw Error(where+': no assertion checks "'+sentence+'"'+
      (clickLine?'. A click instruction yields one action. Use action: [click, assertText]':''));
    if(/^(?:check|confirm)\b/i.test(sentence))warn?.(where+': no assertion for "'+sentence+'"');
  }
  for(const sentence of inherited.flatMap(sentences).filter(unmet))
    if(/^(?:verify|assert)\b/i.test(sentence))warn?.(where+': inherited guidance is not asserted on this line: "'+sentence+'"');
}

// A model-written script may only touch ordinary variables that the instruction names.
function validateScript(output:unknown,instruction:string,where:string):Entry['actions'] {
  const parsed=scriptActions.safeParse(output);
  const invalid=()=>Error(where+': invalid or unsafe compiled script');
  if(!parsed.success)throw invalid();
  const {read=[],write=[]}=parsed.data[0].scriptEval.vars;
  for(const name of [...read,...write])
    if(sensitiveField.test(name)||!new RegExp('(?<![\\w.])'+name+'(?!\\w)').test(instruction))throw invalid();
  return parsed.data;
}

// The reviewed destinations bound every generated request, on compile and on replay.
const inventedValue=(action:Record<string,unknown>,instruction:string)=>Object.values((action.request as {json?:object}|undefined)?.json??{})
  .some(value=>typeof value!=='string'&&!spelled(instruction,value)&&!quoted(instruction,String(value)));
/** A GraphQL query goes out as a POST and reads. */
const graphRead=(request:{url:string;json?:Record<string,unknown>}|undefined)=>!!request&&!request.url.includes('?')&&/\/graphql\/?$/i.test(URL.parse(request.url)?.pathname??'')&&
  typeof request.json?.query==='string'&&!/\b(?:mutation|subscription)\b/i.test(request.json.query);
const unnamedWrite=(action:Record<string,unknown>,instruction:string)=>{
  const method=(action.request as {method?:string}|undefined)?.method;
  return !!method&&method!=='HEAD'&&!graphRead(action.request as Parameters<typeof graphRead>[0])&&!(sentenceMethods(instruction) as string[]).includes(method);
};
/** Whether a path is written somewhere: in the sentence, in an earlier request or in what was read. A placeholder such as
 *  {id} fits any segment. One more segment may follow when it is an id that the sentence names. */
function knownPath(path:string,instruction:string,texts:readonly string[]){
  const parts=(value:string)=>value.replace(/\/+$/,'').split('/').slice(1);
  const wanted=parts(path),same=(a:string,b:string)=>a===b||/^(?::\w+|\$?\{\w+\})$/.test(a);
  return [instruction,...texts].some(text=>[...text.replace(/https?:\/\/[^/\s"']+/g,' ').matchAll(/\/[\w\-.~%:${}/]*/g)].some(([found])=>{
    const known=parts(found.replace(/[.:]+$/,'')),extra=wanted[known.length];
    return known.every((part,i)=>wanted[i]!==undefined&&same(part,wanted[i]))&&
      (extra===undefined||known.length>0&&wanted.length===known.length+1&&(/^\$\{\w+\}$/.test(extra)||/\d/.test(extra)&&instruction.includes(extra)));
  }));
}
/** Whether a line claims this true or false: it names the field, and says "not" exactly when the value is false. */
const meansBoolean=(instruction:string,path:string,value:boolean)=>{
  if(new RegExp('(?<![\\w])'+value+'(?!\\w)','i').test(instruction))return true;
  const words=(path.split('.').at(-1)??'').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().match(/[a-z]{3,}/g)??[],line=instruction.toLowerCase();
  // "The active user is banned" claims "banned". What stands before the verb only names who.
  const claim=line.split(/\b(?:is|are|was|were|be)\b/).at(-1)!;
  return words.some(word=>new RegExp('(?<!\\p{L})'+word+'(?!\\p{L})','u').test(claim))&&value!==negated.test(line);
};
/** What 204 says. */
const noContent=/(?<!\p{L})(?:no|without|empty|kein\p{L}*|leer\p{L}*|sans|vide|sin|senza) (?:content|body|inhalt|contenu|contenido|contenuto|response body|answer body)(?!\p{L})/iu;
const unreadable='Your last answer was not valid JSON of an allowed form. Answer with one JSON object and nothing around it, and write a quote inside a text as \\".';
// The line expects the page to say no.
const refused=/(?<!\p{L})(?:fail|refus|reject|invalid|denied|not allowed|error|warn|complain|abgelehnt|ungültig|fehler|warnung|erreur|avertiss|rechaz|advertenc|avis(?:o|a)|rifiut|errore|avvis|recus|erro(?!\p{L})|inválid|fout|geweigerd)/iu;
// "No error", "check for errors", "should not be refused", "the warning is gone": the line expects that there is none.
const wrong=String.raw`(?:errors?|warnings?|fail|refus|reject|invalid|denied|complain|abgelehnt|ungültig|fehler|warnung|erreur|avertiss|rechaz|advertenc|avis[oa]?|rifiut|errore|avvis|recus|erro|inválid|fout|geweigerd)`;
const expectsNone=new RegExp(String.raw`(?<!\p{L})(?:no|zero|0|without|any|free of|kein\p{L}*|ohne|sans|aucune?|sin|ning[uú]n\p{L}*|senza|nessun\p{L}*|sem|nenhum\p{L}*|geen|zonder|not|never|nicht|ne|nunca|jamais|n['’]t)\s+(?:\p{L}+\s+){0,2}${wrong}|(?<!\p{L})for (?:errors|warnings)(?!\p{L})|n['’]t\s+(?:\p{L}+\s+){0,2}${wrong}|${wrong}\p{L}*[- ](?:free|frei)|${wrong}\p{L}*\s+(?:\p{L}+\s+){0,3}(?:gone|disappear\p{L}*|hidden|vanish\p{L}*|goes|removed|weg|verschw\p{L}*|dispar\p{L}*|desapar\p{L}*|spar\p{L}*)(?!\p{L})`,'iu');
// "Save without a title and expect an error" does expect one: only what the line claims counts.
const noneOf=/(?<!\p{L})(?:nothing|none|neither|nobody|no one|nowhere|rather than|instead of|stays? away|absent|nichts|niemand|statt|rien|personne|nada|nadie|niente|nessuno|niets)(?!\p{L})/iu;
const expectsRefusal=(line:string)=>line.split(/[,;.!]|(?<!\p{L})(?:and|then|und|dann|et|puis|y|luego|e|poi|en)(?!\p{L})/iu).some(part=>refused.test(part)&&!noneOf.test(part))&&!expectsNone.test(line)&&![negated,gone,/(?<!\p{L})(?:nobody|no one|nowhere)(?!\p{L})/iu].some(none=>none.test(claimPart(line).replace(new RegExp(wrong+String.raw`\p{L}*\s+(?:message\s+)?(?:says|reads|states|tells)(?!\p{L}).*`,'iu'),'')));
const refusal=/(?<!\p{L})(?:fail|refus|reject|invalid|forbid|denied|deny|not allowed|must not|error|abgelehnt|ungültig|fehl|refusé|échou|rechaz|falla|rifiut|recus|inválid)/iu;
// What is not there is answered with a 404 on every API, so no description has to name it.
const absent=/not found|unknown|(?<!\p{L})(?:non|not|n['’]t|no|não|nicht|ne|n['’]|pas)[\s-]*(?:mehr |more |longer )?exist|exist\p{L}* (?:nicht|plus|pas|mehr)|inexist|nicht gefunden|introuvable|no encontrad|não encontrad|non trovat/iu;
// "Was not removed", "exists" and "is available" speak of something that is there, so a 404 is no proof.
const present=/(?<!\p{L})(?:not|n['’]t|never|nicht|pas|n[ãa]o|non|no)\s+(?:be |been |yet |longer |more )*(?:removed|deleted|gone|missing|hidden|absent|unknown|lost|gelöscht|entfernt|supprimée?|eliminad\p{L}*|eliminat\p{L}*)|(?<!(?:not|n['’]t|never|longer|no|nobody|none|n[ãa]o|nicht|non|ne|nie)\s(?:[\p{L}\p{N}]+\s){0,3})(?<!\p{L}|n['’])(?:(?:is|are|be|stays?|remains?)\s+(?:still\s+)?(?:visible|shown|listed|available|there|present|reachable|online|accessible)|exists?|loads?|opens|works|succeeds?|existiert|existe|esiste)(?!\p{L}|\s+(?:nicht|pas|plus|mehr)(?!\p{L}))|(?:is|are|came|comes) (?:back|visible|shown|listed)(?!\p{L})|(?<!\p{L}|(?:not|n['’]t|never) (?:be )?)(?:restored|recovered|reinstated)(?!\p{L})|(?<!not )(?<!\p{L})can (?:be |now |again )*(?:read|opened|seen|found|fetched|loaded)|(?:wieder|encore|de nuevo|di nuovo|de novo) (?:da|là|disponible|disponibile|disponível)/iu;
// "loads without an error" expects the opposite.
const unrefused=/(?<!\p{L})(?:(?:without|no|not an?|free of|ohne|keine?n?|sans|aucune?|sin|ning[uú]n|senza|nessun|sem|nenhum)\s+(?:an? |any |une? |eine?n? )?|(?:never|not|n['’]t|nicht|nunca|jamais)\s+(?:be |get |return |give |an? )*)(?:fail|error|refus|reject|invalid|forbid|denied|deny|fehl|erreur|errore|erro|falla)/iu;
const userName=/^(?:user(?:name|id)?|login|e?mail(?:address)?|account(?:id|name)?|clientid|identifier|phone)$/;
const secretName=/^(?:user|login|account|current|old|new|confirm|repeat|client|api|access|refresh)*(?:password|passwd|passwort|passcode|passphrase|pwd|pw|pass|pin|otp|code|token|secret|key|credential)(?:confirm(?:ation)?)?$/;
// A name such as SHOP_LOGIN_PASSWORD holds no user name.
const secretWord=/passw|passphrase|passcode|pwd|credential|token|(?:pw|pass|pin|otp|code|key|secret)$/;
const signInPath=/\/(?:(?:[\w-]*(?:log|sign)[-_]?(?:in|on|up)|o?auth2?|authenticat(?:e|ion)|authoriz(?:e|ation)|session|(?:[\w-]+[-_])?token|j_security_check|sso)(?:\.\w{2,5})?(?:\/|$)|(?:sessions|(?:[\w-]+[-_])?tokens|register|registration|accounts?|(?:[\w-]+[-_])?passwords?|credentials?|identity|users?)(?:\.\w{2,5})?\/?$)/i;
// After a sign-in, only what names a thing moves on from an answer to the next request.
const plainName=/^(?:id|number|no|ref|reference|slug|sku|name|title|status|count|total|price|version|date)$|(?:_id|_number|Id|Number)$/;
const letters=(name:string)=>name.toLowerCase().replace(/[^a-z]/g,'');
/** Whether a request field is the one for this secret: a password goes to a password field, a user name to a user field. */
const fieldFor=(field:string,secret:string)=>secretName.test(letters(field))||userName.test(letters(field))&&!secretWord.test(letters(secret))&&/user|login|mail|account|phone|name|client/i.test(secret);
// These say plainly that something is not there, whatever else the line says.
const isAbsent=/(?:not|n['’]t|no longer|never) (?:any ?more )?exists?(?!\p{L})|exists? no (?:longer|more)|nothing (?:(?:is|was) (?:there|here|found|left|stored)|exists)(?!\p{L})|(?<!\p{L})neither [^.]{0,80}?(?:exists?|(?:is|are) (?:there|found|available))(?!\p{L})|(?:is|are|be|was|were) (?:gone|missing|removed|deleted|absent|unknown|not (?:found|there|available))(?!\p{L})/giu;
// "Nothing is missing" says that all of it is there.
const nothingLost=/(?<!\p{L})(?:nothing|none|nobody|neither|no(?! longer| more)) [^.;,]{0,80}?(?:gone|missing|removed|deleted|absent|unknown|lost)(?!\p{L})/iu;
// "wait until it is done": the GET before a check is sent again until that check holds, 25 times a second apart. Only the
// run adds this, from the sentence and its lock, so the lock stays as it is.
function waiting(instruction:unknown,actions:readonly object[]):Record<string,unknown>[]{
  const rows=actions as readonly Record<string,unknown>[];
  if(typeof instruction!=="string"||!waitsOnJob(instruction))return [...rows];
  return rows.map((action,i)=>{
    const request=action.request as {method?:string}|undefined,until:unknown[]=[];
    // Every check that follows this read is awaited, whatever it reads.
    for(const next of rows.slice(i+1)){
      const check=next.httpAssert as {cases:{test:unknown}[]}|undefined;
      if(!check)break;
      until.push(check.cases[0].test);
    }
    return request?.method==='GET'&&until.length?{...action,request:{...request,retry:{attempts:25,delayMs:1000,until}}}:action;
  });
}
// found: what a sentence without a URL may use besides the reviewed destinations.
function validateRequests(output:unknown,instruction:string,where:string,allow:ApiDestinations,form?:Form,found?:{saved:Map<string,string[]>;previous:boolean;derived:boolean;known?:(path:string)=>boolean;
  home?:string;shown?:(text:string)=>boolean;named?:(value:string)=>boolean;means?:(value:string)=>boolean}):Entry['actions'] {
  const invalid=()=>Error(where+': invalid or unsafe compiled action');
  const parsed=answeredActions.safeParse(output);
  if(!parsed.success)throw invalid();
  if('httpAssert' in parsed.data[0]&&!found?.previous)throw Error(where+': HTTP assertions require a preceding request in the same step list');
  const urls=parsed.data.flatMap(action=>'request' in action?URL.parse(action.request.url)?.pathname.split('/')??[]:[]);
  const written=(value:unknown)=>typeof value==='boolean'||spelled(instruction,value)||quoted(instruction.toLowerCase(),String(value).toLowerCase());
  const requests=parsed.data.filter(action=>'request' in action).length;
  const remaining=form&&form!=='synthetic'?new Map(form):undefined;
  let fields=0;
  const kept=new Map<string,string>(),tokens=new Map<string,string>();
  // Words of an address claim nothing.
  const prose=instruction.replace(/https?:\/\/\S+|(?<!\S)\/\S+/g,' ');
  // What is left without the words that say it is not there must not say that it is there.
  const left=prose.replace(isAbsent,' ').replace(/,? (?:while|whereas|although|though) the (?:service|server|site|api|rest|others?)(?!\p{L})[^,.;]*/giu,' ');
  const sent=new Map<string,string>(),keyed=new Set<string>();
  const callOf=({method,url,headers,json,form:body}:{method:string;url:string;headers?:Record<string,string>;json?:object;form?:object})=>{
    const key=Object.entries(headers??{}).find(([name])=>name.toLowerCase()==='idempotency-key')?.[1];
    return key&&JSON.stringify([method,url,key,json,body]);
  };
  const calls=parsed.data.flatMap(action=>'request' in action?callOf(action.request)||[]:[]);
  const secrets=found?.derived?new Set(instruction.match(new RegExp(secretReference,'g'))):new Set<string>();
  const result=parsed.data.map((action,at)=>{
    if('httpAssert' in action){
      if(JSON.stringify(action).includes('${secret.'))throw Error(where+': an answer is never compared with a secret');
      // A wrong field fails the run, a value nobody wrote could pass it.
      const {test}=action.httpAssert.cases[0], expected=test.kind==='text'?test.contains:test.equals;
      const awaited=waitsOnJob(instruction)&&parsed.data.slice(0,at).some(before=>'request' in before&&before.request.method==='GET');
      const means=typeof expected==='string'&&(awaited&&saysFinished(instruction,expected)||!!found?.means?.(expected)||test.kind==='json'&&/^\$\.(?:status|health|state)$/i.test(test.path)&&saysHealthy(instruction,expected));
      if(!written(expected)&&!means||typeof expected==='boolean'&&!meansBoolean(instruction,test.kind==='json'?test.path:'',expected))throw Error(where+': the expected value must be written in the instruction: '+redactEvidenceText(String(expected)).slice(0,100));
      // "Check that order 7 is confirmed" claims nothing about its number.
      if(found?.derived&&urls.includes(String(expected))&&instruction.split(String(expected)).length===2)
        throw Error(where+': '+String(expected)+' only names what is requested. Check what the line claims about it');
      return action;
    }
    const {request}=action;
    const {method,url,form:body,json,headers}=request;
    const origin=URL.parse(url)?.origin;
    // A value saved from an earlier answer of this line goes only to the address it came from.
    const filled=(text:string)=>text.replace(/\$\{(\w+)\}/g,(whole,name)=>origin&&kept.get(name)===origin?'0':whole);
    if(json||headers){
      const saved=found?.saved.get(URL.parse(url)?.origin??'')??[];
      if(!found?.derived||json&&(body||method==='GET'||method==='HEAD'))throw invalid();
      for(const [name,value] of Object.entries(headers??{})){
        if(name.toLowerCase()==='authorization'){
          const saves=/^Bearer \$\{([A-Za-z_]\w*)\}$/.exec(value)?.[1];
          if(!saves||!saved.includes(saves)&&tokens.get(saves)!==URL.parse(url)?.origin)throw invalid();
        }else if(sensitiveField.test(name)||/^(?:host|connection|content-|transfer-|proxy-|sec-|x-forwarded|x-http|x-original|forwarded)|auth|override|rewrite/i.test(name)||
            value.includes('${')||/[^\x20-\x7e]/.test(value)||literalCredential(value)||!written(value))
          throw Error(where+': the value of the header '+name+' must be written in the instruction');
      }
      for(const [field,value] of Object.entries(json??{})){
        if(typeof value!=='string'||value.startsWith('${')&&filled(value)==='0')continue;
        // A secret goes to the field for one, and a secret user name to the field for that.
        if(namedValue(value)&&found?.derived&&instruction.includes(value)&&fieldFor(field,value.slice(9,-1))){
          const home=found.home;
          if(origin!==home&&!instruction.includes(origin??' '))throw Error(where+': a secret goes only to '+(home??'an address that the line names')+'. Write the address in the line to send it to another one');
          if(!signInPath.test(URL.parse(url)?.pathname??''))throw Error(where+': a secret is only sent to sign in, not to '+redactEvidenceText(URL.parse(url)?.pathname??'').slice(0,100)+'. Write this request yourself if it is meant');
          if((sent.get(value)??url)!==url)throw Error(where+': a secret is sent once, in the request that signs in');
          sent.set(value,url);
          secrets.delete(value);
          continue;
        }
        if(value.includes('${secret.'))throw Error(where+': a secret goes only into a field for one, not into '+redactEvidenceText(field).slice(0,60));
        if(sensitiveField.test(field)&&!namedValue(value))throw Error(where+': the value of '+field+' has to be a secret reference such as ${secret.PASSWORD}');
        if(value.includes('${')||literalCredential(value))throw invalid();
        // A GraphQL query is written by the AI. Its values still come from the sentence.
        const values=field==='query'&&/\/graphql\/?$/i.test(URL.parse(url)?.pathname??'')?
          [...value.matchAll(/"([^"]*)"|(?<![\w.])-?\d+(?:\.\d+)?/g)].map(row=>row[1]??row[0]):[value];
        if(!values.every(item=>written(item)||!!found?.named?.(String(item))||!!found?.means?.(String(item))))throw Error(where+': the value of '+field+' must be written in the instruction');
        assertSafePrompt(value,where);
      }
    }
    const queries=!!found?.derived&&method==='POST'&&graphRead(request);
    if(found?.derived&&!allow.methods.includes(method)&&!queries)
      throw Error(where+': this sentence only reads, so it may not send '+method+'. Name the method in the sentence if you mean it');
    // A sentence such as "expect 201" states the status even when the provider leaves it out.
    const status=request.status??(requests===1&&parsed.data.length===1?sentenceStatus(instruction):undefined);
    // The same request with the same idempotency key, sent twice: the statuses that the API names for new and repeated are its proof.
    const call=callOf(request),again=!!call&&calls.indexOf(call)!==calls.lastIndexOf(call)&&
      (status===201&&!keyed.has(call)||status===200&&keyed.has(call))&&!!found?.shown?.(String(status));
    if(call)keyed.add(call);
    const target=URL.parse(url);
    let decoded:string;
    try {decoded=decodeURIComponent(filled(url));} catch {throw invalid();}
    if(target&&found?.known&&!found.known(target.pathname.replace(/%7B/gi,'{').replace(/%7D/gi,'}')))
      throw Error(where+': nothing names the address '+redactEvidenceText(target.pathname).slice(0,200)+
        ': no sentence, no earlier request, no API description and no answer. Write the path in the line');
    if(!target||!allow.origins.includes(target.origin)||target.username||target.password||url.includes('#')||
        !allow.methods.includes(method)&&!queries||decoded.includes('${')||/[\x00-\x20\x7f]/.test(url)||redactEvidenceText(decoded)!==decoded||
        status!==undefined&&!again&&!instruction.split(/\D+/).includes(String(status))&&!(status===204&&noContent.test(instruction))&&!(status>=400&&status<500&&(refusal.test(instruction)&&found?.shown?.(String(status))||[404,410].includes(status)&&(left!==prose||gone.test(prose)||absent.test(prose))&&!present.test(left)&&!nothingLost.test(prose))&&!unrefused.test(instruction))||
        body&&(!form||method==='GET'||method==='HEAD'))throw invalid();
    if(found?.derived)for(const [name,path] of Object.entries(request.extract??{})){
      if([...found.saved.values()].some(names=>names.includes(name)))throw Error(where+': an earlier step saves '+name+' already. Save this value with another name');
      if(origin&&/^[A-Za-z_]\w*$/.test(name)&&typeof path==='string'&&/^\$(?:\.[A-Za-z_]\w*|\[\d+\])+$/.test(path))tokens.set(name,origin);
      if(origin&&/^[A-Za-z_]\w*$/.test(name)&&typeof path==='string'&&/^\$(?:\.[A-Za-z_]\w*|\[\d+\])+$/.test(path)&&!sensitiveField.test(path.split('.').at(-1)!)&&!Object.values(json??{}).some(value=>typeof value==='string'&&namedValue(value))&&
          (!sent.size&&!headers?.authorization&&!headers?.Authorization||plainName.test(path.split('.').at(-1)!.replace(/\[\d+\]$/,''))))
        kept.set(name,origin);
    }
    for(const [name,value] of Object.entries(body??{})){
      fields++;
      if(form==='synthetic'){
        if(!syntheticFixture('#'+name,value)||literalCredential(value))throw invalid();
        assertSafePrompt(value,where);
      }else{
        if(remaining!.get(name)!==value)throw invalid();
        remaining!.delete(name);
      }
    }
    return {request:{...request,...(status!==undefined&&{status}),followRedirects:false as const}};
  });
  if(secrets.size)throw Error(where+': the request has to send '+[...secrets].join(' and ')+' in a field for it');
  if(found?.derived&&claimsSomething(instruction)&&!result.some(action=>'httpAssert' in action||'request' in action&&action.request.status!==undefined))
    throw Error(where+': the line asks for a check and the answer has none. Add an expect for each claim');
  if(form==='synthetic'&&!fields)throw Error(where+': synthetic form requires at least one form field');
  if(remaining?.size)throw Error(where+': every ai.formInputs pair must be sent exactly once');
  // Schema key order, as reading the lock gives it, so its hash stays the same.
  return answeredActions.parse(result);
}

// A question about a response never grants a request, even if it mentions a URL.
export function isHttpAssertion(ai:Record<string,unknown>){
  if(ai.compiled!==undefined)return false;
  if(ai.action!==undefined)return ai.action==='assert';
  const text=typeof ai.instruction==='string'?ai.instruction.trim():'';
  return isPromptQuestion(text)||/^(?:assert|verify|expect (?:HTTP )?status)\s/i.test(text);
}

// Resolve destination grants independently of response assertions.
function compiledDestinations(ai:Record<string,unknown>,step:Record<string,unknown>,api:boolean,where:string):ApiDestinations|undefined {
  if(ai.allow===undefined){
    if(api && ai.action==='request'){
      if(!Object.keys(ai).every(key=>['instruction','action','mode','directives','instructions'].includes(key))||
          step.save!==undefined||step.hooks!==undefined) throw Error(where+': use a literal request instruction');
      const request=apiIntentRequest(String(ai.instruction));
      return {origins:[new URL(request.url).origin],methods:[request.method]};
    }
    // A plain sentence that names a URL grants that origin, GET and the write verbs it states.
    const plain=api&&Object.keys(ai).every(key=>['instruction','mode','directives','instructions'].includes(key))&&
      step.save===undefined&&step.hooks===undefined;
    return plain?sentenceAllow(String(ai.instruction)):undefined;
  }
  if(!api)throw Error(where+': allow applies only to HTTP act and type steps');
  const allow=apiDestinations.safeParse(ai.allow);
  if(!allow.success)throw Error(where+': HTTP compilation requires allow: {origins: [exact HTTP(S) origins], methods}');
  const sequence=Array.isArray(ai.action)?ai.action:[ai.action];
  if(Object.keys(ai).some(key=>!['instruction','action','mode','allow','formInputs','data','directives','instructions'].includes(key))||
      sequence.some(kind=>kind!==undefined&&kind!=='request')||step.save!==undefined||step.hooks!==undefined)
    throw Error(where+': a compiled HTTP step accepts an instruction, action: request, allow and form data');
  return allow.data;
}

const literalRequest=(instruction:string)=>{
  try {
    const request=apiIntentRequest(instruction);
    return [{request}];
  } catch {return undefined;}
};

const selectorKeys=['css','role','name','locators','id','xpath','linktext'];
// Kind and selector only: typed values and expected text never reach a later prompt.
const brief=(action:Record<string,unknown>)=>{
  const [kind,value]=Object.entries(action)[0];
  return {[kind]:isMap(value)?Object.fromEntries(selectorKeys.filter(key=>key in value).map(key=>[key,value[key]])):{}};
};
const pathParts=(path:string)=>[...path.matchAll(/(\w+)\[(\d+)\]/g)].map(m=>[m[1],+m[2]] as const);
// A step is earlier when it precedes this one, entering only plain `steps` groups; then/else/do branches are other paths.
const precedes=(earlier:string,path:string)=>{
  const a=pathParts(earlier),b=pathParts(path);
  let i=0;
  while(i<a.length-1&&i<b.length-1&&a[i][0]===b[i][0]&&a[i][1]===b[i][1])i++;
  return i<b.length&&a[i][0]===b[i][0]&&a[i][1]<b[i][1]&&a.slice(i+1).every(([key])=>key==='steps');
};
/** Match before inference so a typo cannot cause a full paid compile. */
function selection(steps:unknown[], options:CompileOptions) {
  const {step,until,changed,frozen} = options;
  if ([step!==undefined,until!==undefined,!!changed].filter(Boolean).length>1)
    throw Error('Select only one of --step, --until and --changed');
  const selector = step ?? until;
  if (selector === undefined) return;
  if (frozen) throw Error('Partial selectors cannot be used with frozen compilation');
  const matches:{path:string;position:number;ai:boolean;child?:number;count?:number}[] = [];
  let ordinal=0,position=0;
  function walk(list:unknown[], parent:string) {
    for (const [index,row] of list.entries()) {
      const path=parent+'['+index+']';
      if (!isMap(row)) throw Error(path+': expected a step mapping');
      position++;
      const control=controlNode(row,path);
      const children=childSlots(row);
      if (children.length) {
        if(control&&(selector===row.id||selector===path))matches.push({path,position,ai:true});
        for (const {key,steps} of children) walk(steps,path+'.'+key);
        continue;
      }
      ordinal++;
      if (selector === String(ordinal) || selector === row.id || selector === path)
        matches.push({path,position,ai:!!control||Object.hasOwn(row,'ai')});
      if(isMap(row.ai)&&Array.isArray(row.ai.compiled)){
        const count=row.ai.compiled.length;
        for(const [child,item] of row.ai.compiled.entries()){
          const suffix=isMap(item)?item.id:undefined;
          if(selector===path+'.ai.compiled['+child+']'||selector===(row.id??path)+'.'+(suffix??child+1))
            matches.push({path,position,ai:true,child,count});
        }
      }
    }
  }
  walk(steps,'steps');
  if (!selector.trim() || matches.length!==1 || (step!==undefined && !matches[0].ai))
    throw Error('Invalid or ambiguous step selector. Choose a unique leaf by id, path or number.');
  const match=matches[0];
  return {path:match.path,child:match.child,last:match.position===position&&
    (match.child===undefined||match.child+1===match.count)};
}

function dependencyDrift(before:Record<string,string>, after:Record<string,string>) {
  const changes = {
    added:Object.keys(after).filter(k=>!Object.hasOwn(before,k)),
    removed:Object.keys(before).filter(k=>!Object.hasOwn(after,k)),
    changed:Object.keys(after).filter(k=>Object.hasOwn(before,k) && before[k]!==after[k])
  };
  const message=Object.entries(changes).filter(([,paths])=>paths.length)
    .map(([kind,paths])=>kind+' '+paths.sort().join(', ')).join('; ');
  return {message,paths:Object.values(changes).flat()};
}

function sourceBase(name:string,mode:string|undefined,dependencies:unknown,hashes:Record<string,string>){
  return hash([compiler,name,mode??'auto',dependencies,...(Object.keys(hashes).length?[hashes]:[])]);
}

function scenarioHash(base:string,steps:unknown[],inputs?:Record<string,string>){
  return hash(inputs?[base,steps,inputs]:[base,steps]);
}

function authoredControlHeader(row:Record<string,unknown>,children:ReturnType<typeof childSlots>){
  const slots=new Set(children.map(child=>child.key.split('.')[0]));
  return Object.fromEntries(Object.entries(row).filter(([key])=>!slots.has(key)));
}

// These entries can inform offline diagnostics. Execution still validates each
// action and its source prefix independently before dispatch.
export function reviewedPlanEntries(bundle:Project,plan:Project['plans'][number],lock=readLock(lockPath(bundle.file)).lock){
  const previous=lock.scenarios[plan.name];
  if(!previous||lock.compiler!==compiler)return;
  const {dependencies,dependencyHashes,stepInputs}=compilationInputs(bundle,plan);
  const base=sourceBase(plan.name,undefined,dependencies,dependencyHashes);
  if(previous.sourceHash===scenarioHash(base,plan.steps,stepInputs))return previous.steps;
}

/**
 * Which rules a question can have, from the kind of the step before it and the executor. Nothing a visit saw takes part, so a frozen run and an uploaded lock agree.
 * A step list of a browser journey that has no reply before the question keeps the page rules, as an HTTP plan keeps the HTTP rules.
 */
function ruleSite(options:{api?:boolean;journey?:boolean},before:ReplyStep|undefined):{domain:'http'|'browser';protocol?:'websocket'|'grpc'} {
  const protocol=(options.api||options.journey)&&(before==='websocket'||before==='grpc')?before:undefined;
  return {domain:options.api||options.journey&&before?'http':'browser',...protocol&&{protocol}};
}

// Projection uses the same authored/output prefix as compilation. Never expose a
// projected rule to execution or to a new snapshot as a verified binding.
/** Walks the lock record over the plan, as `explain` reads it. False at the first hash that does not fit. */
export function projectReviewedControls(plan:Project['plans'][number],previous:Lock['scenarios'][string],
  inputs:ReturnType<typeof compilationInputs>){
  const actions=new Map(previous.steps.map(item=>[item.id,item]));
  const controls=new Map((previous.controls??[]).map(item=>[item.path,item]));
  let prefix=sourceBase(plan.name,undefined,inputs.dependencies,inputs.dependencyHashes);
  const append=(item:unknown)=>{prefix=hash([prefix,item]);};
  function visit(steps:unknown[],parent:string):boolean{
    for(const [index,row] of steps.entries()){
      const path=parent+'['+index+']';
      const input=inputs.stepInputs?.[path];
      if(input!==undefined)append(input);
      if(!isMap(row))continue;
      if(Object.hasOwn(row,'ai')){
        append(row);
        const ai=isMap(row.ai)?row.ai:{};
        const mode=ai.mode??row.mode;
        if(mode==='runtime'||(ai.compiled!==undefined&&mode!=='compile-on-run'))continue;
        const entry=actions.get(String(row.id??path));
        if(!entry||entry.sourceHash!==prefix)return false;
        append(entry.outputHash);
        continue;
      }
      const children=childSlots(row);
      append(authoredControlHeader(row,children));
      const control=controlNode(row,plan.name+'.'+path);
      // Without a mode and without an entry the question is live, as in older versions.
      if(control&&(control.mode?control.mode!=='runtime':controls.has(path))){
        const mode=controlMode(control.mode) as 'auto'|'compiled'|'compile-on-run',{question,labels,guidance=[]}=control;
        const item=controls.get(path);
        const {domain,protocol}=ruleSite({api:plan.executor==='http',journey:plan.executor==='journey'},replyStep(steps,index));
        if(!item||item.id!==control.id||item.sourceHash!==hash([prefix,path,control,mode,domain]))return false;
        const request={mode,question,labels,guidance,domain,...protocol&&{protocol},signal:new AbortController().signal} as const;
        if(item.mode==='runtime'){
          if(mode!=='auto')return false;
          projectControl(row,{mode:'runtime'});
        }else{
          const predicate=validatePredicate(item.predicate,request);
          const local=localPredicate(request);
          if(item.provider==='native'&&(!local||!isDeepStrictEqual(local,predicate)))return false;
          projectControl(row,{mode:'compiled',predicate});
        }
        append(item.outputHash);
      }
      for(const child of children){
        append(child.key);
        if(!visit(child.steps,path+'.'+child.key))return false;
      }
    }
    return true;
  }
  return visit(plan.steps,'steps');
}

type Unsigned<T>=T extends unknown?Omit<T,'sourceHash'|'outputHash'>&{sourceHash?:string;outputHash?:string}:never;
/** The four lists of a scenario in the lock file, as a caller keeps them. Only the two inactive lists have hashes. */
export interface ScenarioRows{steps:Unsigned<Entry>[];controls?:Unsigned<ControlEntry>[];inactive?:Unsigned<Entry>[];inactiveControls?:Unsigned<ControlEntry>[]}

/**
 * The lock record of a scenario whose results are known. It compiles nothing: it walks the steps in the order of the compiler and makes the hashes
 * with the same functions. A result is found by the id of its step. An inactive row is copied as it is, and one without hashes is left out.
 */
function signedScenario(bundle:Project,plan:Project['plans'][number],rows:ScenarioRows):Lock['scenarios'][string]{
  const {dependencies,dependencyHashes,stepInputs}=compilationInputs(bundle,plan);
  const base=sourceBase(plan.name,undefined,dependencies,dependencyHashes);
  const signed=(row:{sourceHash?:string;outputHash?:string})=>!!row.sourceHash&&!!row.outputHash;
  const byId=<T extends {id:string}>(list:T[]|undefined)=>new Map((list??[]).map(row=>[row.id,row]));
  const active=byId(rows.steps),kept=byId(rows.inactive?.filter(signed) as Entry[]|undefined);
  const rules=byId(rows.controls),parked=byId(rows.inactiveControls?.filter(signed) as Extract<ControlEntry,{mode:'compiled'}>[]|undefined);
  const entries:Entry[]=[],controls:ControlEntry[]=[],inactive:Entry[]=[],inactiveControls:Extract<ControlEntry,{mode:'compiled'}>[]=[];
  let prefix=base;
  const extend=(value:unknown)=>{prefix=hash([prefix,value]);};
  const missing=(path:string)=>Error(plan.name+'.'+path+': the results hold no row for this step');
  function visit(steps:unknown[],parent:string){
    for(const [index,step] of steps.entries()){
      const path=parent+'['+index+']';
      const input=stepInputs?.[path];
      if(input!==undefined)extend(input);
      if(!isMap(step))continue;
      if(!Object.hasOwn(step,'ai')){
        const control=controlNode(step,plan.name+'.'+path),children=childSlots(step);
        extend(authoredControlHeader(step,children));
        if(control){
          const row=rules.get(control.id);
          // Without a mode and without a row, a question is decided on each run.
          const mode=control.mode===undefined&&!row?'runtime':controlMode(control.mode);
          const {domain}=ruleSite({api:plan.executor==='http',journey:plan.executor==='journey'},replyStep(steps,index));
          if(mode==='runtime'){
            const rule=row?.mode==='compiled'&&signed(row)?row as Extract<ControlEntry,{mode:'compiled'}>:parked.get(control.id);
            if(rule)inactiveControls.push(rule);
          }else if(!row)throw missing(path);
          if(row&&(mode!=='runtime'||row.mode==='runtime'&&row.provider!=='native')){
            const output={id:control.id,path,sourceHash:hash([prefix,path,control,mode,domain]),provider:row.provider,
              ...(row.mode==='compiled'?{mode:row.mode,predicate:row.predicate}:{mode:row.mode})};
            const record={...output,outputHash:controlDigest(output)} as ControlEntry;
            controls.push(record);
            if(mode!=='runtime')extend(record.outputHash);
          }
        }
        for(const child of children){extend(child.key);visit(child.steps,path+'.'+child.key);}
        continue;
      }
      const ai=isMap(step.ai)?step.ai:{instruction:step.ai};
      const authored=ai.mode??step.mode??'auto',mode=authored==='frozen'?'compiled':authored;
      const id=String(step.id??path);
      extend(step);
      // A sentence on Runtime AI, or one that holds its result, has no row of its own. A result that was there before is kept beside the lock.
      if(mode==='runtime'||ai.compiled!==undefined&&mode!=='compile-on-run'){
        const before=active.get(id) as Entry|undefined,row=before&&signed(before)?before:kept.get(id);
        if(row&&!(plan.executor==='http'&&mode==='runtime'&&ai.action==='request'))inactive.push(row);
        continue;
      }
      const row=active.get(id);
      if(!row)throw missing(path);
      const {provider,actions,answer}=row,sourceHash=prefix;
      // The record of a check of a response is written in another key order than the one of a sentence.
      const check='httpAssert' in actions[0]||'runtime' in actions[0]&&plan.executor==='http'&&isHttpAssertion(ai);
      const output={id,sourceHash,provider,actions};
      const record:Entry=check?{...output,outputHash:actionDigest(output)}
        :{id,sourceHash,outputHash:actionDigest({...output,answer}),provider,actions,...(answer&&{answer})};
      entries.push(record);
      extend(record.outputHash);
    }
  }
  visit(plan.steps,'steps');
  return {sourceHash:scenarioHash(base,plan.steps,stepInputs),steps:entries,...(controls.length&&{controls}),...(inactiveControls.length&&{inactiveControls}),
    ...(inactive.length&&{inactive}),...(Object.keys(dependencyHashes).length&&{dependencyHashes})};
}

/** Writes the lock of a project from the results of its scenarios, and checks it as any lock that is read. */
export function writeSignedLock(bundle:Project,results:Record<string,ScenarioRows>):string{
  const path=lockPath(bundle.file);
  const scenarios:Lock['scenarios']={};
  for(const name of Object.keys(results))if(!bundle.plans.some(plan=>plan.name===name))throw Error(name+': the results name a scenario that does not run');
  for(const plan of bundle.plans)if(Object.hasOwn(results,plan.name)&&!scenarios[plan.name]){
    const record=scenarios[plan.name]=signedScenario(bundle,plan,results[plan.name]);
    // The walk above is a second one beside the compiler. A difference must stop here and not cost the caller another compile.
    if(!projectReviewedControls(structuredClone(plan),record,compilationInputs(bundle,plan)))
      throw Error(plan.name+': the hashes of the new lock do not fit the project. No lock was made');
  }
  const content=renderLock(undefined,{version:1,compiler,scenarios},new Set());
  publishCompilation(path,content);
  return content;
}

// Only annotate the disposable plan used by explain/doctor. Execution independently
// verifies each entry against its source prefix and validates the provider output.
export function explainDeferred(bundle:Project){
  const {lock}=readLock(lockPath(bundle.file));
  for(const plan of bundle.plans){
    const previous=lock.scenarios[plan.name];
    if(!previous?.controls?.length&&!previous?.steps.some(s=>'runtime' in s.actions[0]))continue;
    const entries=reviewedPlanEntries(bundle,plan,lock);
    if(!entries)continue;
    if(previous.controls?.length)projectReviewedControls(plan,previous,compilationInputs(bundle,plan));
    const ids=new Set(entries.filter(s=>'runtime' in s.actions[0]).map(s=>s.id));
    const paths=new Map(plan.resolution.map(item=>[item.path,item]));
    function visit(steps:unknown[],parent:string){
      steps.forEach((step,i)=>{
        if(!isMap(step))return;
        const path=parent+'['+i+']';
        const item=paths.get(path);
        if(item?.mode==='auto'&&ids.has(item.id??path)){
          item.mode='runtime';
          item.modeSource='lock';
          step.ai={...(typeof step.ai==='string'?{instruction:step.ai}:step.ai as object),mode:'runtime',action:'assert'};
        }
        for(const child of childSlots(step))visit(child.steps,path+'.'+child.key);
      });
    }
    visit(plan.steps,'steps');
  }
}

/** Compile before resolving any user, dataset or secret values. */

function preparationPrompt(sequence:readonly string[]|undefined,allow:ApiDestinations|undefined,form:Form|undefined,localInput:unknown,guidance:string){
  const required=sequence?['Return exactly this action sequence in order: '+sequence.join(', ')]:[];
  const fixture=allow&&form==='synthetic'?[
    'Generate synthetic public test data at compile time. Send it as a form object of field names and string values.',
    'Never use credentials, variable references or real payment details. Use DEMO-#### (four digits) for a mock card.'
  ]:allow&&form&&form!=='synthetic'?[
    'Send each field exactly once in a request form. For every value return '+localInputMarker+'. Fields:',
    JSON.stringify([...form.keys()])
  ]:form==='synthetic'?[
    'Infer the required form fields from the supplied context. Generate synthetic public test data at compile time.',
    'Use a type action with a simple CSS #id and a literal value of 1–256 characters for each field, once per ID.',
    'Never use credentials, variable references or real payment details. Use DEMO-#### (four digits) for a mock card, MM/YY for expiry and 000 for CVV.'
  ]:form?[
    'Use each selector exactly once in a type action. For every value return '+localInputMarker+'. Selectors:',
    JSON.stringify([...form.keys()])
  ]:(typeof localInput==='string'?['Return one type action. For its value return '+localInputMarker+'.']:[]);
  return [...required,localInputGuidance(guidance,form,typeof localInput==='string'?localInput:undefined),...fixture].join('\n');
}
export async function compileSteps(steps:unknown[], options:CompileOptions, batch?:ReturnType<typeof beginCompilation>): Promise<unknown[]> {
  return resolveCompilation(steps,options,batch);
}

// Materialize reviewed lock entries for a separate authoring snapshot only.
// Never pass this path through runtime options, including untyped SDK input.
export async function reviewedActions(steps:unknown[],options:Pick<CompileOptions,'file'|'scenario'|'signal'|'dependencyHashes'|'dependencies'|'stepInputs'|'projectTools'|'api'|'journey'|'written'>){
  const pins=new Map<object,Record<string,unknown>[]>();
  const {file,scenario,signal,dependencyHashes,dependencies,stepInputs,projectTools,api,journey,written}=options;
  const resolved=await resolveCompilation(steps,{file,scenario,signal,dependencyHashes,dependencies,stepInputs,projectTools,api,journey,written,frozen:true,stampPolicy:true},undefined,pins);
  return {pins,resolved};
}

type ControlEntry=NonNullable<Lock['scenarios'][string]['controls']>[number];
type ReviewedRule=PreparedControl & {provider:string};
type ReviewedControl={semantics:string;entry:ReviewedRule};
function controlDigest(record:Omit<ControlEntry,'outputHash'> & {predicate?:Predicate}){
  return hash([record.id,record.path,record.sourceHash,record.provider,record.mode,record.predicate??null]);
}
const verifiedControls=new WeakMap<object,ReviewedControl>();

/** Transfer only controls produced by verified replay to a rewritten snapshot. */
export async function compileReviewedSnapshot(steps:unknown[],options:Parameters<typeof reviewedActions>[1],reviewed:unknown[]){
  const seeds:ReviewedControl[]=[];
  function collect(list:unknown[]){
    for(const row of list){
      if(!isMap(row))continue;
      if(controlNode(row,'snapshot')||preparedHttpAssertion(row)){
        const proof=verifiedControls.get(row);
        if(!proof)throw Error('Missing reviewed control binding in snapshot');
        seeds.push(proof);
      }
      for(const child of childSlots(row))collect(child.steps);
    }
  }
  collect(reviewed);
  const {file,scenario,signal,dependencyHashes,dependencies,stepInputs,projectTools,api,journey,written}=options;
  return resolveCompilation(steps,{file,scenario,signal,dependencyHashes,dependencies,stepInputs,projectTools,api,journey,written,frozen:false,explicit:true},undefined,undefined,seeds);
}

async function resolveCompilation(steps:unknown[], options:CompileOptions, batch?:ReturnType<typeof beginCompilation>,pins?:Map<object,Record<string,unknown>[]>,seeds?:ReviewedControl[]): Promise<unknown[]> {
  // The open pass only asks what is not compiled yet: it never calls a provider.
  if(options.precheck)options={...options,onProgress:undefined,onProviderActions:undefined,onRuntimeStep:undefined,onWarning:undefined,
    onLine:undefined,provider:undefined,compilePredicate:undefined};
  const {file,scenario:name,frozen,signal,provider} = options;
  signal.throwIfAborted();
  if (!name || Object.hasOwn(Object.prototype,name)) throw Error('Invalid compile scenario name');
  const target=selection(steps,options);
  let stopped=false;
  const session=batch??beginCompilation(file);
  if(session.file!==file) throw Error('Compilation project mismatch');
  session.select(name);
  const lock=session.before;
  if (lock.compiler !== compiler) throw Error('Incompatible compilation lock version');
  const previous = lock.scenarios[name];
  const dependencies = Object.entries(options.dependencyHashes??{}).sort(([a],[b])=>a<b?-1:a>b?1:0);
  const dependencyHashes = Object.fromEntries(dependencies);

  if (!hashes.safeParse(dependencyHashes).success || Object.hasOwn(dependencyHashes,'__proto__')) {
    throw Error(name+': invalid dependency hashes');
  }
  const pinned = dependencies.length > 0;
  const oldHashes=previous?.dependencyHashes??{};
  const drift=dependencyDrift(oldHashes,dependencyHashes);
  const affected=new Set<string>();
  for(const key of drift.paths){
    const paths=options.dependencyTrace?.uses.get(key);
    if(!paths?.size)affected.add('');
    else for(const path of paths)affected.add(path);
  }
  if(frozen&&drift.message){
    const locations=options.dependencyTrace?.locate(affected,session.sourceText())??'';
    throw Error(name+': frozen compilation lock '+(previous?'dependency drift':'missing')+' ('+drift.message+').'+locations+' Recompile the project first.');
  }
  // Keep the original fingerprint for existing projects with no pinned dependencies.
  const base = sourceBase(name,options.mode,options.dependencies,dependencyHashes);
  const sourceHash = scenarioHash(base,steps,options.stepInputs),sameSource=previous?.sourceHash===sourceHash;
  const stale = (where:string) => Error(where+': frozen compilation lock is stale or missing. Recompile the project first.');
  if (frozen && session.locked && previous?.sourceHash !== sourceHash) throw stale(name);
  const entries: Entry[] = [];
  const trail:{path:string;id:string;instruction:string;provider?:string;actions:Entry['actions']}[]=[];
  const controls:NonNullable<Lock['scenarios'][string]['controls']>=[];
  const oldControls=new Map((previous?.controls??[]).map(c=>[c.path,c]));
  const oldAlternatives=new Map((previous?.inactiveControls??[]).map(c=>[c.path,c]));
  const inactiveControls:NonNullable<Lock['scenarios'][string]['inactiveControls']>=[];
  const inactive:Entry[]=[];
  const earlierSteps=(path:string)=>trail.filter(e=>precedes(e.path,path));
  const prior = new Map([...(previous?.steps??[]),...(previous?.inactive??[])].map(item => [item.id,item]));
  // Old entries of the sentence reader that a changed line elsewhere made stale. Each one is carried once.
  const spare=new Set([...(previous?.steps??[]),...(previous?.inactive??[])].filter(item=>item.provider==='native'));
  const spareControls=new Set([...(previous?.controls??[]),...(previous?.inactiveControls??[])].filter(item=>item.provider==='native'&&item.mode==='compiled'));
  function carry<T>(pool:Set<T>,own:T|undefined,match:(item:T)=>boolean,take=true){
    const found=own&&pool.has(own)&&match(own)?own:[...pool].find(match);
    if(found&&take)pool.delete(found);
    return found;
  }
  const open:OpenLine[]=[];
  const pageLines:OpenLine[]=[];
  // Why a line was compiled again, as far as a lock without its text can tell.
  const why=(path:string,before:boolean)=>!before?{reason:'new' as const}:
    drift.message&&(affected.has('')||affected.has(path))?{reason:'dependency' as const,dependency:drift.paths.join(', ')}:{reason:'changed' as const};
  async function probe(line:OpenLine,work:()=>Promise<unknown>){
    try{if(await work())return true;}
    catch(error){if(!options.precheck||!(error instanceof ProviderRequired))throw error;}
    if(options.precheck)open.push(line);
    return false;
  }
  const ids = new Set<string>();
  let prefix = base;
  // Replay the old fingerprint in parallel only up to the first changed
  // dependency. Every reused action still has to match the complete old
  // input and output chain. Write the new v1 hashes even for cached entries.
  let oldPrefix=previous&&affected.size&&!affected.has('')?
    sourceBase(name,options.mode,options.dependencies,oldHashes):undefined;
  // What the chain did, step by step, so the hashes can be made again offline when a rule is replaced (the final choice).
  const journal:Array<(before:string)=>string>=[];
  function extend(value:unknown,again?:(before:string)=>string){
    prefix=hash([prefix,value]);
    if(oldPrefix)oldPrefix=hash([oldPrefix,value]);
    journal.push(again??(before=>hash([before,value])));
  }
  let hasAi = false;

  // The lock hashes source order, even when the browser visits branches in another
  // order. Only advance past a step after its action digest becomes available.
  const chain:Array<()=>boolean>=[];
  let cursor=0;
  function advance(){
    while(cursor<chain.length && chain[cursor]()) cursor++;
  }
  function append(value:unknown){
    chain.push(()=>{extend(value);return true;});
  }
  type Action=Record<string,unknown>;
  const jobs=new Map<string,(execute:boolean)=>Promise<void>>();
  // A step in a branch that does not run is compiled against the page and never run. The paths that failed that way are not tried again.
  let drying=false;
  const untakenFailed=new Set<string>();
  const materialize:Array<()=>void>=[];
  const runtimeSteps=new Map<object,{path:string;mode:string}>();
  let expandedRequests=false;
  const known:Array<()=>Promise<boolean>>=[];
  const liveAdmission:Array<()=>void>=[];
  const unresolved:{where:string;done:()=>boolean;consent:()=>void}[]=[];
  const selectedPaths=new Set<string>();

  let seedIndex=0;
  const finals:Array<()=>Promise<boolean>>=[];
  // The line of a question whose final choice may still change its rule is held back, so that one question gives one line.
  const heldLines=new Map<string,CompiledLine>();
  // HTTP assertions and controls share deterministic translation, provider
  // validation, replay and the explicit Auto fallback policy.
  async function resolveRule(request:PredicateRequest,id:string,path:string,where:string,selected:boolean,
    candidate?:ReviewedRule,action?:'assert',view?:QuestionView,evidence?:QuestionEvidence){
    const {mode}=request;
    let binding:PreparedControl,provenance='native',live:LiveType|undefined,looked:{count:number;refusedProbes:number}|undefined;
    validatePredicateRequest(request);
    assertSafePrompt([...request.guidance,request.question].join('\n'),where);
    const local=action?localHttpAssertion(request):localPredicate(request);
    const line={scenario:name,path,instruction:request.question};
    if(candidate){
      provenance=candidate.provider;
      if(candidate.mode==='runtime'){
        if(mode!=='auto'||(!pins&&!options.precheck&&await options.authorizeRuntimeControl?.(request,action)!==true))
          throw Error(where+': runtime resolution requires explicit authorization');
        binding={mode:'runtime'};
      }else binding={mode:'compiled',predicate:validatePredicate(candidate.predicate,request)};
      if(provenance==='native'&&(!local||!isDeepStrictEqual(local,binding.predicate)))
        throw Error(where+': modified native predicate lock');
    }else{
      if(frozen)throw stale(where);
      if(options.step&&!selected)throw Error(where+': stale prerequisite. Compile through this step with --until first.');
      {
        if(options.preview||!options.compilePredicate){
          if(!options.preview&&options.provider)throw Error(where+': predicate requires a compile provider');
          throw new ProviderRequired([line]);
        }
        provenance=options.providerId??'provider';
        if(!provenance.trim()||['native','live'].includes(provenance))throw Error(where+': invalid compile provider identity');
        const compiler=options.compilePredicate;
        // A condition with one clear reading is a fixed rule without the provider.
        const read=!view&&!request.labels&&request.domain==='browser'?readCondition(request.question,request.page):undefined;
        // A provider that does not know the tape still gets the sample of the marked entry.
        let asked:PredicateRequest=view?{...request,sample:view.shown,...evidence&&{evidence},...evidence&&{looksLeft:maxLooks}}:request;
        const ask=()=>infer(()=>options.includeOwner?compiler(asked,{scenario:name,path}):compiler(asked),signal,where);
        let output:PredicateReply=read?{kind:'compiled',predicate:read}:await ask();
        // The compiler may ask for more of the visit before it answers. Each look is served from the driver, masked like the page, and counts.
        const looking=questionLooks({share:options.sharePage!==false,vision:options.vision!==false,clean:redactor(options.hide??[]),signal,driver:{
          dom:async(css,part)=>{if(options.api||!options.live)throw new LookRefused('This visit has no page.');return options.live.looks.dom(css,part);},
          image:async()=>{if(options.api||!options.live)throw new LookRefused('This visit has no page.');return options.live.looks.image(false);},
          probe:async probe=>{if(options.api||!options.live?.looks.probe)throw new LookRefused('This visit has no page.');return options.live.looks.probe(probe);},
          tape:()=>options.live?.tape?.()??[]}});
        while(output.kind==='look'){
          if(!looking.left){output={kind:'needs-runtime',type:'unclear'};break;}
          await looking.answer(output.look);
          asked={...asked,looked:[...looking.results],looksLeft:looking.left};
          output=await ask();
        }
        if(looking.count)looked={count:looking.count,refusedProbes:looking.refusedProbes};
        if(read)provenance='miniperf-reader';
        signal.throwIfAborted();
        session.checkSource();
        const has=(...keys:string[])=>Object.keys(output).every(key=>keys.includes(key));
        // AI chose a rule for this question. It has to answer what is there now, or to repeat what the user wrote.
        if(mode==='auto'&&!action&&!read&&!options.liveControls&&output?.kind==='compiled'&&has('kind','predicate','now')){
          const predicate=validatePredicate(output.predicate,request);
          // Without its own answer for the sample the compiler did not see it.
          if(!choosable(predicate,asked)||(!view||output.now===undefined)&&!ruleNamed(predicate,request)||view&&!ruleHolds(predicate,request,output.now,view.seen))output={kind:'needs-runtime',type:'unclear'};
        }
        if(output?.kind==='needs-runtime'&&has('kind','type')){
          live=liveTypes.find(type=>type===(output as {type?:unknown}).type);
          if(mode!=='auto'||await options.authorizeRuntimeControl?.(request,action)!==true){
            if(request.domain!=='browser'||mode!=='auto')throw Error(where+': predicate requires an explicitly authorized runtime resolution');
            throw Error(where+': this condition cannot be written as a fixed rule over the page, and deciding it while the test runs is not allowed here. '+
              'Write what to look at: the page contains "text", the URL contains /path, the title is "text", a named button or field is visible, enabled or checked, '+
              'a field holds a value, or the number of buttons is more than 3.');
          }
          binding={mode:'runtime'};
        }else if(output?.kind==='compiled'&&has('kind','predicate','now')&&output.predicate){
          const rule=validatePredicate(output.predicate,request),predicate=view?rule:simplest(rule);
          // A rule that names an element that neither the page nor the lines show is a guess.
          const missing=view?undefined:unknownElement(predicate,request.page,[request.question,...request.guidance,...request.body??[]]);
          if(missing)throw Error(where+': the condition "'+request.question+'" needs '+missing+', which the page does not show and the lines do not name. Name the element on the page that the condition is about.');
          binding={mode:'compiled',predicate};
        }else throw Error(where+': invalid compiler predicate response');
      }
    }
    if(provenance!=='native'&&binding.mode==='compiled')options.onProviderActions?.(id,provenance);
    signal.throwIfAborted();
    session.checkSource();
    return {binding,provenance,live,looked};
  }

  /** Questions before this one that leave the last response as it is. */
  const quiet=(step:unknown):boolean=>isMap(step)&&!!controlNode(step,name)&&step.refresh===undefined&&step.while===undefined&&step.waitFor===undefined&&step.repeat===undefined&&
    childSlots(step).every(slot=>slot.steps.every(quiet));
  /** The response a question is about: its refresh, or the GET right before it. After any other step the response is not known. */
  async function viewResponse(step:Record<string,unknown>,before:unknown[]):Promise<QuestionView|undefined>{
    const refresh=isMap(step.waitFor)?step.waitFor.refresh:step.refresh;
    const last=before.findLast(item=>!quiet(item)),request=isMap(last)&&isMap(last.request)?last.request:undefined;
    if(!isMap(refresh)&&!request)return;
    const {method='GET',url}=(isMap(refresh)?refresh:options.written?.earlier(step).at(-1)??{}) as {method?:string;url?:string};
    if(method!=='GET'||!url||url.includes('${')||!await options.httpLook?.allowed())return;
    const {headers}=isMap(refresh)?refresh:request!;
    try{return await options.httpLook!.view(url,{headers});}
    catch{signal.throwIfAborted();return;}
  }

  async function visit(list:unknown[], parent:string): Promise<unknown[]> {
    let precedingRequest=false;
    const result:unknown[] = [];
    for (const [index,step] of list.entries()) {
      if (stopped) break;
      signal.throwIfAborted();
      const pathId = parent+'['+index+']';
      if(affected.has(pathId))chain.push(()=>{oldPrefix=undefined;return true;});
      const input=options.stepInputs?.[pathId];
      if(input!==undefined)append(input);
      stopped = target?.path === pathId;
      const where = name+'.'+pathId;
      if(target&&options.live) selectedPaths.add(pathId);
      if (!isMap(step) || !Object.hasOwn(step,'ai')) {
        if (!isMap(step)) { materialize.push(()=>result.push(step)); continue; }
        if(step.decide===undefined)precedingRequest=step.request!==undefined;
        const copy = {...step};
        const control=controlNode(step,where);
        const children=childSlots(step);
        append(authoredControlHeader(step,children));
        if(control){
          hasAi=true;
          // A question without a mode and without an entry in the lock was live before AI could choose. It stays live while nobody
          // compiles it: in a frozen run, with the lock of an older version, without a compiler or when only a provider for live
          // answers was named. So older locks and commands stay valid.
          const legacy=control.mode===undefined&&options.mode===undefined&&target?.path!==pathId&&!oldControls.has(pathId)&&
            (frozen||sameSource||options.liveQuestions||!options.compilePredicate&&!options.precheck&&!options.preparation);
          if(legacy)options.onLegacy?.(pathId);
          const mode=legacy?'runtime':controlMode(control.mode,options.mode as ControlMode|undefined);
          const before=replyStep(list,index),{domain,protocol}=ruleSite(options,before);
          if(options.preparation&&mode!=='runtime'){
            const request:PredicateRequest={domain,...protocol&&{protocol},question:control.question,guidance:control.guidance??[],...(control.labels&&{labels:control.labels}),mode,signal};
            validatePredicateRequest(request);
            assertSafePrompt([...request.guidance,request.question].join('\n'),where);
            const rule=localPredicate(request),old=oldControls.get(pathId);
            if(rule&&old?.provider==='native'&&old.mode==='compiled'&&isDeepStrictEqual(old.predicate,rule))options.localReview?.(pathId,[{httpAssert:rule}]);else{const {signal:_,...publicRequest}=request;options.preparation(pathId,{kind:'predicate',request:publicRequest});}
          }
          const position=chain.length;
          let record:ControlEntry|undefined;
          // Compiled at its visit, before the lines in front of it. Its record waits for their hashes.
          let early:{binding:PreparedControl;provenance:string}|undefined;
          const identify=()=>hash([prefix,pathId,control,mode,domain]);
          const seal=({binding,provenance}:NonNullable<typeof early>)=>{
            const output={id:control.id,path:pathId,sourceHash:identify(),provider:provenance,...binding};
            return record={...output,outputHash:controlDigest(output)};
          };
          chain.push(()=>{
            if(!record&&early)seal(early);
            if(!record)return false;
            controls.push(record);
            const row=record;
            const again=(before:string)=>{row.sourceHash=hash([before,pathId,control,mode,domain]);row.outputHash=controlDigest(row);return mode==='runtime'?before:hash([before,row.outputHash]);};
            // Legacy runtime questions had no generated output in the source prefix.
            if(mode!=='runtime')extend(row.outputHash,again);
            else journal.push(again);
            return true;
          });
          const local=mode==='runtime'?undefined:localPredicate({domain,...protocol&&{protocol},question:control.question,
            guidance:control.guidance??[],...(control.labels&&{labels:control.labels}),mode,signal});
          const matches=(item:ControlEntry)=>item.mode==='compiled'&&isDeepStrictEqual(item.predicate,local);
          const carriable=()=>!frozen&&mode!=='compile-on-run'&&!!local&&!!carry(spareControls,oldControls.get(pathId),matches,false);
          // AI chooses between a rule and a live answer. It chooses better with the page or response in view.
          // A caller that owns the page asks for a rule with the page view, and decides itself about a live answer.
          const chooses=mode==='auto'&&!local&&!options.liveControls&&!options.blindQuestions&&options.sharePage!==false;
          const prepareControl=async(visit=false)=>{
            if(record||early)return;
            advance();
            const ahead=cursor!==position;
            if(ahead&&!(options.precheck&&carriable())&&!(visit&&mode==='auto'))throw Error(where+': unresolved action before control in compilation prefix');
            session.checkSource();
            const identity=ahead?undefined:identify();
            const semantics=hash([domain,control.kind,control.question,control.guidance??[],control.labels??[],control.maxAttempts,control.timeoutMs,control.intervalMs]);
            const seed=seeds?.[seedIndex++];
            if(seeds&&(!seed||seed.semantics!==semantics||seed.entry.mode!==mode&&mode!=='auto'&&mode!=='compile-on-run'))
              throw Error(where+': frozen snapshot control differs from reviewed source');
            const active=oldControls.get(pathId);
            const alternative=oldAlternatives.get(pathId);
            const cached=active??(!frozen?alternative:undefined);
            if(mode==='runtime'){
              const previousRule=active?.mode==='compiled'?active:alternative;
              if(previousRule)inactiveControls.push(previousRule);
            }
            const selected=options.step!==undefined&&target?.path===pathId;
            const reusable=!ahead&&!!cached&&cached.sourceHash===identity&&cached.id===control.id&&((!selected||options.preview)&&(mode!=='compile-on-run'||frozen));
            let candidate=seed?.entry??(reusable?cached:undefined);
            if(candidate&&candidate===cached)spareControls.delete(cached!);
            if(!candidate&&!seed&&!selected&&!frozen&&mode!=='compile-on-run'&&local)
              candidate=carry(spareControls,cached,matches);
            let binding:PreparedControl;
            let provenance='native',live:LiveType|undefined,lookedAt:{count:number;refusedProbes:number}|undefined;
            let holdLine=false;
            if(mode==='runtime'){
              binding={mode:'runtime'};
              if(candidate?.mode==='runtime')provenance=candidate.provider;
            }
            else {
              const request:PredicateRequest={domain,...protocol&&{protocol},question:control.question,
                guidance:control.guidance??[],...(control.labels&&{labels:control.labels}),mode,signal};
              // A new rule for a browser condition looks at the page, as a line does, and at the lines that the condition guards.
              if(domain==='browser'&&!candidate&&!frozen&&!chooses&&options.live&&options.compilePredicate&&!options.preview){
                const body=childSlots(step).flatMap(slot=>slot.steps.flatMap(row=>isMap(row)&&isMap(row.ai)&&typeof row.ai.instruction==='string'?[row.ai.instruction]:[])).slice(0,16);
                try{
                  const {url,title,elements}=await options.live.looks.view(16384,true);
                  request.page={url,title,elements:elements.slice(0,400)};
                }catch{/* No page to look at: the rule is made from the words alone. */}
                if(body.length)request.body=body;
                signal.throwIfAborted();
              }
              let view:QuestionView|undefined,evidence:QuestionEvidence|undefined,marked:TapeEntry|undefined;
              if(chooses&&!candidate&&!seed&&!frozen&&!options.preview&&!options.precheck&&options.compilePredicate){
                if(visit){
                  view=await options.live!.sample?.();
                  // The whole visit up to the question, when the driver kept one for the entry that the question is about.
                  // An HTTP plan reads the response of its last request. Any other reply is the marked entry of the visit.
                  const expected=protocol??(before==='call'?'plugin':domain==='browser'?'browser':'http'),own=expected!=='browser'&&!(options.api&&expected==='http'),tape=view||own?options.live!.tape?.():undefined,last=tape?.at(-1);
                  if(own&&tape?.length&&last?.protocol==='plugin'&&last.response?.body===undefined)
                    throw Error(where+': the plugin call at '+last.path+' returned neither text nor a JSON object, so there is nothing for this question to read');
                  if(tape?.length&&last?.protocol===expected){
                    evidence=buildEvidence(control.question,tape,writtenLater(list.slice(index+1),redactor(options.hide??[])));
                    marked=last;
                    // The sample of an earlier HTTP response is not the reply that the question reads.
                    const reply=own?markedSample(evidence):undefined;
                    if(reply)view={seen:reply,shown:reply};
                  }
                }
                else if(options.api)view=await viewResponse(step,list.slice(0,index));
                else if(!options.live&&options.needsPage){
                  options.needsPage({scenario:name,path:pathId,instruction:control.question});
                  pageLines.push({scenario:name,path:pathId,instruction:control.question,question:true});
                  return;
                }
              }
              let looked:Awaited<ReturnType<typeof resolveRule>>['looked'];
              ({binding,provenance,live,looked}=await resolveRule(request,control.id,pathId,where,selected,candidate,undefined,view,evidence));
              lookedAt=looked;
              if(marked&&evidence&&view&&binding.mode==='compiled'&&!candidate&&!pins&&!seeds){
                holdLine=true;
                const kept=evidence,seen=view,mark=marked,first=request;
                // The final choice: the same question once more with what ran after it. One call; the rule stays only if it answers as the first one on the marked entry.
                finals.push(async()=>{
                  const full=options.live!.tape?.()??[],at=full.indexOf(mark),row=record;
                  if(at<0||at===full.length-1||row?.mode!=='compiled')return false;
                  const again:PredicateRequest={...first,sample:seen.shown,evidence:buildEvidence(control.question,full.slice(0,at+1),kept.later,full.slice(at+1)),looksLeft:0};
                  let output:PredicateReply;
                  try{output=await infer(()=>options.includeOwner?options.compilePredicate!(again,{scenario:name,path:pathId}):options.compilePredicate!(again),signal,where);}
                  catch(error){signal.throwIfAborted();options.onWarning?.(where+': the final choice with the results of later steps was not made: '+(error as Error).message);return false;}
                  if(output?.kind!=='compiled'||!output.predicate){options.onWarning?.((options.locate?.(pathId)??where)+': the first rule was kept: the later results gave no rule');return false;}
                  const kept1=(why:string)=>options.onWarning?.((options.locate?.(pathId)??where)+': the first rule was kept: '+why);
                  let rule:ReturnType<typeof validatePredicate>;
                  try{rule=validatePredicate(output.predicate,first);}
                  catch(error){kept1('the later rule is not valid ('+String((error as Error).message).split('\n')[0]+')');return false;}
                  let answer:boolean|string,later:boolean|string;
                  try{answer=answerOn(row.predicate!,domain,seen.seen);later=answerOn(rule,domain,seen.seen);}catch{return false;}
                  // Two answers for one reply: one of the rules is wrong, and nothing here can tell which. Neither is stored.
                  if((output.now??later)!==answer){
                    const both=(options.locate?.(pathId)??where)+': the AI gave two rules for "'+control.question+'" that contradict each other on the same reply, so neither was kept';
                    if(await options.authorizeRuntimeControl?.(first)!==true)
                      throw Error(both+'. Deciding the question while the test runs is not allowed here. Write what to look at: a field and its value, the status, or the exact words in quotes.');
                    options.onWarning?.(both+'. It is answered while the test runs.');
                    delete (row as {predicate?:Predicate}).predicate;Object.assign(row,{mode:'runtime'});
                    bindPreparedControl(copy,{mode:'runtime'});bindPreparedControl(step,{mode:'runtime'});
                    const line=heldLines.get(pathId);
                    if(line){delete line.predicate;line.live='unclear';}
                    return true;
                  }
                  try{
                    if(isDeepStrictEqual(rule,row.predicate))return false;
                    if(!choosable(rule,again)||later!==answer||!ruleHolds(rule,first,answer,seen.seen)||
                      output.now===undefined&&!ruleNamed(rule,first)){kept1('the later rule does not give the same answer as the first one on the reply of the question');return false;}
                    row.predicate=rule;
                    const final:PreparedControl={mode:'compiled',predicate:rule};
                    bindPreparedControl(copy,final);bindPreparedControl(step,final);
                    const line=heldLines.get(pathId);
                    if(line)line.predicate=rule;
                    return true;
                  }catch{return false;}
                });
              }
            }
            bindPreparedControl(copy,binding);
            bindPreparedControl(step,binding);
            if(ahead)early={binding,provenance};
            else{
              const sealed=seal({binding,provenance});
              if(pins)verifiedControls.set(copy,{semantics,entry:structuredClone(sealed)});
            }
            if(mode!=='runtime'){
              const line:CompiledLine={scenario:name,path:pathId,instruction:control.question,provider:provenance,
                ...(candidate?{result:'reused' as const}:{result:'compiled' as const,...why(pathId,!!cached)}),
                ...(lookedAt&&{looks:lookedAt.count,refusedProbes:lookedAt.refusedProbes}),
                ...(binding.mode==='compiled'?{predicate:binding.predicate}:{live:live??'unclear'})};
              lockRows.set(line,{id:control.id,path:pathId,provider:provenance,mode:binding.mode});
              if(holdLine)heldLines.set(pathId,line);else options.onLine?.(line);
            }
            advance();
          };
          // Without an entry in the lock it waits for its visit.
          const waits=()=>chooses&&!!options.live&&!options.precheck&&!(cursor===position&&target?.path!==pathId&&
            [oldControls,oldAlternatives].some(entries=>entries.get(pathId)?.sourceHash===identify()));
          if(chooses&&!options.api)unresolved.push({where,done:()=>!!record,consent:()=>{}});
          jobs.set(pathId,prepareControl);
          if(options.live||options.precheck){
            known.push(async()=>mode==='runtime'&&options.precheck?true:
              probe({scenario:name,path:pathId,instruction:control.question},async()=>{
                if(untakenFailed.has(pathId))return true;
                advance();
                if(!waits()&&(cursor===position||options.precheck&&carriable()))await prepareControl();
                return (record??early)!==undefined;
              }));
            if(options.live&&!options.liveControls&&(mode==='auto'&&!chooses||mode==='compile-on-run'))liveAdmission.push(()=>{
              if(!record)throw Error(where+': live compilation requires a reviewed or pinned prefix before this control');
            });
          }
        }
        const cases:Record<string,unknown>={};
        if(control?.kind==='switch')copy.cases=cases;
        for(const child of children){
          append(child.key);
          const nested=await visit(child.steps,pathId+'.'+child.key);
          if(control?.kind==='switch')cases[child.key.slice('cases.'.length)]=nested;
          else copy[child.key]=nested;
        }
        materialize.push(()=>result.push(copy));
        continue;
      }

      hasAi = true;
      if (Object.keys(step).some(k=>!['ai','id','mode','label','save','sensitive','intent','visualIgnore','hooks','directives','instructions'].includes(k))) {
        throw Error(where+': unsupported field alongside AI instruction');
      }
      const ai = typeof step.ai === 'string' ? {instruction:step.ai} : step.ai;
      if (!isMap(ai) || typeof ai.instruction !== 'string' || !ai.instruction.trim()) throw Error(where+': missing AI instruction');
      const instruction = ai.instruction.trim();
      const authoredMode = ai.mode ?? step.mode ?? options.mode ?? 'auto';
      // frozen replays the compiled twin like compiled, and also tells the run never to escalate to AI heal.
      const frozenStep = authoredMode === 'frozen';
      const mode = frozenStep ? 'compiled' : authoredMode;
      if (!modes.some(value=>value === mode)) throw Error(where+': invalid AI mode');
      function progress(decision:CompileProgress['decision']){
        options.onProgress?.({scenario:name,path:pathId,mode:mode as CompileProgress['mode'],decision});
        signal.throwIfAborted();
      }
      const id = step.id ?? pathId;
      if (typeof id !== 'string' || !entry.shape.id.safeParse(id).success || ids.has(id)) throw Error(where+': invalid or duplicate AI step id');
      ids.add(id);
      let inputHash:string|undefined,oldInputHash:string|undefined;
      const held:{input?:string}={};
      // A step is signed with the chain in front of it and extends the chain with its output.
      const chained=(row:Entry)=>(before:string)=>{
        row.sourceHash=held.input!;row.outputHash=actionDigest(row);return hash([before,row.outputHash]);};
      chain.push(()=>{extend(step,before=>held.input=hash([before,step]));inputHash=prefix;oldInputHash=oldPrefix;return true;});
      if(options.preparation&&ai.tools!==undefined)throw Error(where+': preparation does not permit tools');
      const lookupSpec=runtimeTools(ai.tools,mode);
      const lookups=mode==='runtime'?[]:lookupSpec.required;
      if(lookups.length&&(lookupSpec.optional.length||options.api||options.live))
        throw Error(where+': required compile lookups require an offline browser compilation without optional tools');
      for(const item of lookups){
        const [namespace,...parts]=item.call.split('.'), method=parts.join('.');
        const definitions=options.projectTools;
        const declaration=isMap(definitions)&&Object.hasOwn(definitions,namespace)?toolSchema.safeParse(definitions[namespace]):undefined;
        const grant=declaration?.success&&declaration.data.functions&&Object.hasOwn(declaration.data.functions,method)?declaration.data.functions[method]:undefined;
        if(!grant||grant.ai!==true||grant.readOnly!==true||Object.hasOwn(Object.prototype,method))
          throw Error(where+': required compile lookup needs an explicitly approved read-only AI tool');
        const keys=Object.keys(item.with??{}), params=grant.resource?[]:grant.parameters;
        if(keys.some(key=>Object.hasOwn(Object.prototype,key))||params&&(params.length!==keys.length||params.some(key=>!keys.includes(key))))
          throw Error(where+': invalid required lookup arguments');
      }
      // A plain HTTP sentence without a URL: the provider may read the project's addresses to find the path.
      // Replay needs no look: the lock holds the request.
      const authored=mode==='runtime'?undefined:compiledDestinations(ai,step,!!options.api,where);
      const checks=!!options.api&&mode!=='runtime'&&isHttpAssertion(ai);
      let derived:ApiDestinations|undefined,looks=false;
      // A check that a fixed rule or an earlier compile already holds stays on the assertion path.
      const reviewed=prior.get(id)?.actions;
      const ruled=!!reviewed&&reviewed.length===1&&('httpAssert' in reviewed[0]||'runtime' in reviewed[0]);
      const claims=checks&&!/^(?:get|fetch|request|call)\s/i.test(instruction)&&
        // A replay has no provider, so a lock with a request decides by itself.
        // Without a request before it there is no answer that a line could be about.
        (reviewed?ruled:options.replies!==2&&precedingRequest||/^(?:expect (?:http )?status|compare the json field) /i.test(instruction));
      const sends=!!options.api&&mode!=='runtime'&&!authored&&!!options.written?.origins.length&&!deterministic(instruction)&&!claims&&
        [ai.allow,ai.action,ai.tools,ai.compiled,step.save,step.hooks].every(value=>value===undefined);
      if(sends){
        const replayed=!!reviewed&&reviewed.some(action=>'request' in action||'httpAssert' in action||'runtime' in action);
        looks=!replayed&&options.replies===2&&!options.preview&&!frozen&&!!await options.httpLook?.allowed();
        const asked=onlyAsks(instruction),reads=asked||readingSentence.test(instruction);
        // "Verify that I can delete order 9" and "Delete button of order 7 gone?" ask for no deletion. "Verify that DELETE /orders/9 answers 409" does.
        const checked=asked||isCheckLine(instruction)||/^\W*(?:verify|assert|check)\s/i.test(instruction);
        const named=sentenceMethods(instruction).filter(method=>!checked||method==='GET'||new RegExp('\\b'+method+'\\b').test(instruction)||method==='POST'&&ordersRepeat(instruction));
        if(looks||replayed)derived={origins:options.written!.origins,methods:reads?[...named,'HEAD']:[...apiMethods]};
      }
      const sent=derived?options.written!.earlier(step):[],written=sent.length;
      const readTexts:string[]=[];
      const saved=new Map<string,string[]>();
      // What the sentences before this one send is known once they are compiled.
      const learn=()=>{
        if(!derived)return;
        sent.splice(written,Infinity,...earlierSteps(pathId).flatMap(entry=>entry.actions.flatMap(action=>'request' in action?
          [{method:action.request.method,url:action.request.url,saves:Object.keys(action.request.extract??{})}]:[])));
        saved.clear();
        for(const request of sent){
          const origin=URL.parse(request.url)?.origin??'';
          saved.set(origin,[...saved.get(origin)??[],...request.saves]);
        }
      };
      const previous=precedingRequest;
      const assertion=checks&&!derived&&!(sends&&!precedingRequest);
      const allow=assertion?undefined:authored??derived;
      const form=authorizedForm(ai,mode,!!options.live,where,!!allow);
      const sequence=actionSequence(ai,mode,where);
      const script=sequence?.[0]==='scriptEval';
      if(lookups.length&&script)throw Error(where+': required compile lookups cannot be used with scripts');
      if(script&&Array.isArray(ai.tools)&&ai.tools.length)throw Error(where+': a page script cannot use AI tools');
      if(options.api && mode==='runtime' && ai.action==='request'){
        const active={...step,ai:{...ai,mode}};
        runtimeRequestGrant(active,pathId);
        runtimeSteps.set(active,{path:pathId,mode:'request'});
        materialize.push(()=>result.push(active));
        continue;
      }
      const runtimeKind=mode==='runtime'?runtimeAction(ai,where):undefined;

      const pinnedAction=compiledTwin(runtimeKind?{...ai,action:runtimeKind}:ai,step.save,mode,where);
      if(lookups.length&&pinnedAction)throw Error(where+': required compile lookups cannot use a pinned action');
      const cached=prior.get(id);
      const generatingBrowser=!options.api&&!runtimeKind&&!pinnedAction;
      if(generatingBrowser&&ai.action!==undefined&&!sequence&&!['act','assert','type','read'].some(action=>action===ai.action))
        throw Error(where+': unsupported generated browser action');
      // "Read the reviews and add the mug" has more to do than reading. Without a place to save to, it is a sentence like others.
      const reading=generatingBrowser&&(ai.action==='read'||ai.action===undefined&&/^(?:read|extract)\s/i.test(instruction)&&
        (step.save!==undefined||!/[,;]|\b(?:and|then)\b/i.test(instruction)));
      // Reading text is the default. Reading an input value must be requested explicitly.
      const readOp=reading?(/^(?:read|extract)\s+(?:the\s+)?(?:input\s+)?value\b/i.test(instruction)?'storeValue':'storeText'):undefined;
      if(reading&&(typeof step.save!=='string'||!isControlDestination(step.save)))
        throw Error(where+': a generated read requires a writable save destination');
      const localInput=generatingBrowser&&ai.action==='type'?ai.input:undefined;
      if(generatingBrowser&&ai.input!==undefined&&(typeof localInput!=='string'||!localInput||localInput.length>8192||literalCredential(localInput)))
        throw Error(where+': a generated type action requires a local input or a secret reference');
      const checkIntent=(output:Entry['actions'])=>{
        if(readOp&&(output.length!==1||!Object.hasOwn(output[0],readOp)))
          throw Error(where+': expected one '+readOp+' action');
        if(generatingBrowser&&ai.action==='type'&&(output.length!==1||!('type' in output[0])))
          throw Error(where+': expected one type action');
        if(sequence&&(sequence.length!==output.length||sequence.some((kind,i)=>!Object.hasOwn(output[i],kind))))
          throw Error(where+': expected action sequence ['+sequence.join(', ')+']');
        const plainAssertion=generatingBrowser&&ai.action===undefined&&/^(?:assert|verify)\s/i.test(instruction)&&
          !/(?:^|[\n.;]|\band(?: then)?|\bthen)\s*(?:click|tap|type|enter|fill|open|visit|navigate|go|wait|press)\s/im.test(guidance);
        // A wait may only lead up to the check that proves the sentence.
        const proof=(action:object)=>ownCheck(action)||proves(action,instruction);
        if((ai.action==='assert'||plainAssertion)&&output.some((action,i)=>!proof(action)&&
            !(generatingBrowser&&'wait' in action&&output.slice(i+1).some(proof))&&
            !(plainAssertion&&'runtime' in action)))
          throw Error(where+': expected only text assertions for this generated AI check');
      }
      // A mode switch must never dispatch the old action. Keep it only for exact
      // source, prefix and dependency matches when the author restores that mode.
      if(cached&&(mode==='runtime'||pinnedAction)) inactive.push(cached);
      const given = ai.directives ?? [];
      if (!Array.isArray(given) || given.some(d=>typeof d!=='string')) throw Error(where+': invalid directives');
      // A standing directive is no part of the line. One that asks for the cookies is not followed and never sent; a line that asks for them is refused below.
      const standing=options.resolution?.find(item=>item.path===pathId)?.guidance.filter(item=>item.scope!=='step'&&item.scope!=='ai'||item.file!==undefined).map(item=>item.text)??[];
      const directives=runtimeKind?given:given.filter(text=>!(standing.includes(text)&&printsCookies(text)));
      if(directives.length<given.length)options.onWarning?.(where+': a directive that asks for the cookies is not followed');
      const guidance=[...directives,instruction].join('\n');
      if(runtimeKind||!pinnedAction)assertSafePrompt(guidance,where);
      if (runtimeKind) {
        if(stopped&&target?.child!==undefined)throw Error(where+': compiled action is inactive in runtime mode');
        const {compiled:_,...runtime}=ai;
        const active={...step,ai:{...runtime,mode,action:runtimeKind}};
        runtimeSteps.set(active,{path:pathId,mode:runtimeKind});
        let announced=false;
        jobs.set(pathId,async execute=>{
          // Without the flag, compile neither shares page pixels nor checks the assertion.
          const skipped=runtimeKind==='assert'&&!options.evaluateRuntime;
          if(!announced){
            progress('runtime');
            if(skipped&&options.live)options.onWarning?.(where+': runtime assertion was not checked during compile');
            announced=true;
          }
          if(execute&&!skipped)await options.live!.execute(active,pathId);
        });
        materialize.push(()=>result.push(active));
        continue;
      }
      const {ai:_,mode:__,directives:___,instructions:____,...metadata}=step;
      const policy={...(typeof instruction==='string'&&{intent:instruction}),...(frozenStep&&{mode:'frozen'}),...(ai.ai_fallback!==undefined&&{ai_fallback:ai.ai_fallback}),...(ai.heal!==undefined&&{heal:ai.heal})};
      const group=(steps:Action[])=>({...metadata,transaction:metadata.label??id,steps});
      if(pinnedAction){
        precedingRequest=false;
        const grouped=pinnedAction.length>1||pinnedAction[0].id!==undefined;
        const selected=stopped&&target?.child!==undefined?pinnedAction.slice(0,target.child+1):pinnedAction;
        // Two results that a lock can hold are no step of their own: they are the sentence again, bound to the rule or decided at run time.
        const asStep=(built:Action,action:Action):Action=>{
          if(!('httpAssert' in action||'runtime' in action))return built;
          const {httpAssert,runtime,...rest}=built;
          const bound={...rest,ai:{instruction,mode:runtime?'runtime':mode,action:'assert'}};
          if(runtime)runtimeSteps.set(bound,{path:pathId,mode:'assert'});
          else bindHttpAssertion(bound,{path:pathId,predicate:httpAssert as Predicate});
          return bound;
        };
        const waits=waiting(instruction,selected.map(row=>row.action));
        const children=selected.map(({action,id:child},i)=>asStep(grouped
          ?{id:id+'.'+(child??i+1),...policy,...('storeText' in action||'storeValue' in action
              ?{save:step.save,...(step.sensitive!==undefined&&{sensitive:step.sensitive})}:{}),...waits[i]}
          :{...metadata,...policy,...waits[i]},waits[i]));
        if(!options.preview&&!options.preparation) children.forEach((child,index)=>
          operationOrigins.set(child,{path:pathId,index,total:pinnedAction.length}));
        const active=grouped?group(children):children[0];
        let announced=false;
        jobs.set(pathId,async execute=>{
          if(!announced){progress('pinned');announced=true;}
          if(execute)for(const child of children){
            signal.throwIfAborted();
            session.checkSource();
            await options.live!.execute(child,pathId,false);
          }
        });
        materialize.push(()=>result.push(active));
        continue;
      }
      if(assertion){
        if(!precedingRequest)throw Error(where+': HTTP assertions require a preceding request in the same step list'+
          (options.written?.origins.length?'':', or a baseURL that says where to send one'));
        if(step.save!==undefined||step.sensitive!==undefined||Object.keys(ai).some(key=>!['action','mode','instruction','directives','instructions'].includes(key)))
          throw Error(where+': a deterministic HTTP assertion must be read-only');
        if(guidance.includes('${')||guidance.length>2000)throw Error(where+': HTTP assertions require static public guidance of at most 2000 characters');
        const request:PredicateRequest={domain:'http',question:ai.instruction,guidance:directives,mode:mode as PredicateRequest['mode'],signal};
        if(options.preparation){validatePredicateRequest(request);assertSafePrompt([...request.guidance,request.question].join('\n'),where);const rule=localHttpAssertion(request);if(rule&&cached?.provider==='native'&&isDeepStrictEqual(cached.actions,[{httpAssert:rule}]))options.localReview?.(pathId,[{httpAssert:rule}]);else{const {signal:_,...publicRequest}=request;options.preparation(pathId,{kind:'predicate',request:publicRequest});}}
        const semantics=hash(['http','assert',request.question,directives]);
        const selected=options.step!==undefined&&target?.path===pathId;
        let record:Entry|undefined,active:Action|undefined;
        chain.push(()=>{
          if(!record)return false;
          entries.push(record);
          extend(record.outputHash,chained(record));
          return true;
        });
        const local=localHttpAssertion(request);
        const matches=(item:Entry)=>isDeepStrictEqual(item.actions,[{httpAssert:local}]);
        const carriable=()=>!frozen&&mode!=='compile-on-run'&&!!local&&!!carry(spare,cached,matches,false);
        const prepareAssertion=async(execute:boolean)=>{
          if(!record){
            advance();
            if(!inputHash&&!(options.precheck&&carriable()))throw Error(where+': unresolved action before HTTP assertion in compilation prefix');
            const seed=seeds?.[seedIndex++];
            if(seeds&&(!seed||seed.semantics!==semantics||seed.entry.mode!=='compiled'))
              throw Error(where+': frozen snapshot assertion differs from reviewed source');
            let candidate=seed?.entry;
            if(!candidate&&(!selected||options.preview)&&cached&&(mode!=='compile-on-run'||pins)&&
                (cached.sourceHash===inputHash||cached.sourceHash===oldInputHash)){
              const [action]=cached.actions;
              if(cached.answer||cached.provider==='live'||!('httpAssert' in action||'runtime' in action))throw invalidLock();
              candidate='httpAssert' in action?{mode:'compiled',predicate:action.httpAssert,provider:cached.provider}:
                {mode:'runtime',provider:cached.provider};
              spare.delete(cached);
            }
            if(!candidate&&!seed&&!selected&&!frozen&&mode!=='compile-on-run'&&local&&carry(spare,cached,matches))
              candidate={mode:'compiled',predicate:local,provider:'native'};
            if(!candidate&&options.compilePredicate)progress('inferring');
            const {binding,provenance}=await resolveRule(request,id,pathId,where,selected,candidate,'assert');
            const actions=binding.mode==='compiled'?httpAssertionActions.parse([{httpAssert:binding.predicate}]):deferredAssertion.parse([{runtime:'assert'}]);
            const output={id,sourceHash:inputHash??'',provider:provenance,actions};
            record={...output,outputHash:actionDigest(output)};
            options.onLine?.({scenario:name,path:pathId,instruction:request.question,provider:provenance,
              ...(candidate?{result:'reused' as const}:{result:'compiled' as const,...why(pathId,!!cached)}),
              ...(binding.mode==='compiled'?{predicate:binding.predicate}:{})});
            active={...(binding.mode==='runtime'?step:metadata),ai:{...ai,mode:binding.mode,action:'assert'}};
            if(binding.mode==='compiled'){
              bindHttpAssertion(active,{path:pathId,predicate:binding.predicate});
              if(pins)verifiedControls.set(active,{semantics,entry:{...structuredClone(binding),provider:provenance}});
              progress(candidate?'cached':provenance==='native'?'native':'generated');
            }else{
              if(options.live)throw Error(where+': use '+miniperf+' run for HTTP runtime assertions');
              runtimeSteps.set(active,{path:pathId,mode:'assert'});
              progress('runtime');
            }
            pins?.set(step,actions);
            advance();
          }
          if(execute)await options.live!.execute(active!,pathId,record!.provider!=='native');
        };
        jobs.set(pathId,prepareAssertion);
        if(options.live||options.precheck){
          known.push(async()=>probe({scenario:name,path:pathId,instruction:request.question},
            async()=>{advance();if(inputHash||options.precheck&&carriable())await prepareAssertion(false);return !!record;}));
          // A top-level check follows its request in order. A nested one needs its prefix before a branch runs.
          if(options.live&&pathId.includes('.'))liveAdmission.push(()=>{if(!record)throw Error(where+': live compilation requires a reviewed prefix before this assertion');});
        }
        materialize.push(()=>result.push(active!));
        continue;
      }
      precedingRequest=!!allow;
      const scheduledActions=allow?undefined:scheduledCall(instruction,ai.tools,options.projectTools,where);
      if(scheduledActions&&options.preparation)throw Error(where+': preparation does not permit tools');
      if(scheduledActions&&options.live&&!options.trustTools)
        throw Error(where+': review live tool calls before enabling --trust-tools');
      const literal=allow&&!form&&(sequence?.length??1)===1?literalRequest(instruction):undefined;
      const readSelector=readOp&&/^(?:read|extract) (?:the )?(?:(?:input )?(?:text|value) (?:from|of|in) )?(?:css )?([#.][\w-]+)$/i.exec(instruction);
      const typeSelector=typeof localInput==='string'&&/^(?:type into|fill) (?:css )?([#.][\w-]+)$/i.exec(instruction);
      // A sentence with one reading and no page needed is compiled here, without the provider.
      const local=!readOp&&!allow&&!script&&!form&&!scheduledActions&&!sequence&&typeof localInput!=='string'&&mode!=='runtime'&&ai.action===undefined?(()=>{
        // "Reset all variables": every one that the caller declared or that an earlier line saved.
        if(/^\W*(?:please\s+)?reset\s+(?:all|every|each)(?:\s+of)?(?:\s+(?:the|my|our))?\s+variables?\W*$/i.test(instruction)){
          const names=[...new Set([...options.live?.declared?.()??[],...earlierSteps(pathId).flatMap(e=>e.actions.flatMap(action=>typeof (action as {save?:unknown}).save==='string'?[(action as {save:string}).save]:[]))])].slice(0,32);
          if(!names.length)throw Error(where+': there is no variable to reset yet. Declare one, or save one in an earlier line');
          return {resetVariables:names};
        }
        const plain=deterministic(instruction);return plain?plain.length===1&&typeof plain[0]==='object'&&plain[0]!==null&&'pauseFor' in plain[0]?plain[0] as Record<string,unknown>:undefined:localStep(instruction);})():undefined;
      const native=readOp?(readSelector?[{[readOp]:{css:readSelector[1]}}]:undefined):
        typeSelector?[{type:{css:typeSelector[1],value:localInput}}]:allow?literal&&validateRequests(literal,instruction,where,allow):
        scheduledActions?[...scheduledActions]:script||sequence&&sequence.length>1?undefined:deterministic(instruction)??(local?[local]:undefined);
      const reviewedNative=!!native&&cached?.provider==='native'&&isDeepStrictEqual(cached.actions,native);
      if(options.preparation&&reviewedNative)options.localReview?.(pathId,native!.map(step=>actionFields(step,where)));
      if(options.preparation&&!reviewedNative)options.preparation(pathId,{kind:'actions',prompt:preparationPrompt(sequence,allow,form,localInput,guidance)});
      const selected=stopped;
      const activeSteps:Action[]=[];
      let resolvedEntry:Entry|undefined;
      let generatedAction=false;
      chain.push(()=>{
        if(!resolvedEntry)return false;
        const row={...resolvedEntry,sourceHash:inputHash!};
        entries.push(row);
        extend(row.outputHash,chained(row));
        return true;
      });
      // Rule 2: both flags, before any browser launches. An exact click is resolved without a provider.
      const consent=(exactClick:boolean)=>{
        if(allow||script)return;
        const assertOnly=ai.action==='assert'||!!sequence?.every(kind=>kind==='assertText');
        if(assertOnly||Array.isArray(ai.tools)&&ai.tools.length){
          if(!options.allowGenerated)throw Error(where+': Review generated checks before enabling --allow-generated.');
        }else if(!(exactClick&&options.askClicks&&!form&&(!sequence||sequence.length===1&&sequence[0]==='click')&&/^click\s/i.test(instruction))&&
            !(options.sharePage!==false&&options.allowGenerated))
          throw new NeedsPage([{scenario:name,path:pathId,instruction}]);
      };
      if(!scheduledActions&&!local)unresolved.push({where,done:()=>!!resolvedEntry,consent:()=>consent(true)});
      const validateResult=(output:unknown,locked=false)=>{
        if(readOp){
          const parsed=readActions.safeParse(output);
          if(!parsed.success||!Object.hasOwn(parsed.data[0],readOp))throw Error(where+': expected one '+readOp+' action');
          const target=parsed.data[0];
          const css='storeText' in target?target.storeText.css:target.storeValue.css;
          if(css.includes('${')||literalCredential(css))throw Error(where+': expected a static read selector');
          return parsed.data;
        }
        if(script)return validateScript(output,instruction,where);
        if(derived&&previous&&deferredAssertion.safeParse(output).success)return deferredAssertion.parse(output);
        if(allow){
          const checked=validateRequests(output,instruction,where,allow,form,{saved,previous,derived:!!derived,home:options.written?.home??(options.written?.origins.length===1?options.written.origins[0]:undefined),...(looks?{
            known:path=>knownPath(path,instruction,[...sent.map(row=>row.url),...readTexts]),
            shown:text=>readTexts.some(read=>/"paths\\*":/.test(read)&&new RegExp('"'+text+'\\\\*":').test(read)),
            // "confirm order 9" names the value confirmed, once a read showed it.
            named:value=>readTexts.some(read=>read.includes(value))&&(instruction.toLowerCase().match(/\p{L}{4,}/gu)??[])
              .some(word=>value.toLowerCase().startsWith(word)&&value.length<=word.length+4),
            means:value=>readTexts.some(read=>read.includes(value))&&sameWord(instruction,value,word=>readTexts.some(read=>read.toLowerCase().includes(word))),
          }:{shown:()=>true,named:()=>true,means:value=>sameWord(instruction,value,()=>false)})});
          if(ai.allow===undefined && ai.action==='request' && !isDeepStrictEqual(checked,literal))
            throw Error(where+': compiled HTTP request differs from the literal instruction');
          return checked;
        }
        if(mode==='auto'&&!native&&step.save===undefined&&
           Object.keys(ai).every(k=>['instruction','mode','directives','instructions'].includes(k))){
          const deferred=deferredAssertion.safeParse(output);
          if(deferred.success)return deferred.data;
        }
        // The page named the year of a day without one when this was compiled.
        const dates=!locked||!Array.isArray(output)?[]:output.flatMap(row=>datedDays(String((row as {type?:{value?:unknown}}).type?.value)));
        return validate(output,[withYears(instruction,dates.map(day=>day.slice(0,4))),...sameDay.test(instruction)?dates:[]].join(' '),where,form,typeof localInput==='string'?localInput:undefined,undefined,undefined,locked);
      };
      const reusable=()=>(pins!==undefined||mode !== 'compile-on-run') && inputHash!==undefined && cached &&
        (cached.sourceHash===inputHash||cached.sourceHash===oldInputHash);
      const sameActions=(item:Entry)=>!item.answer&&isDeepStrictEqual(item.actions,native);
      const carriable=()=>!frozen&&mode!=='compile-on-run'&&!!native&&!lookups.length&&!(options.step&&selected)&&
        !!carry(spare,cached,sameActions,false);
      // True when this visit already executed the line's actions, round by round.
      const explored:number[]=[];
      const prepare=async(execute:boolean)=>{
        let executed=false;
        let compiled:Entry;
        let hint:{instruction:string;why:string}|undefined;
        learn();
        const reuse = cached && reusable();
        if (reuse) {
          if(scheduledActions){
            if(cached.provider!=='native'||!isDeepStrictEqual(cached.actions,scheduledActions))
              throw Error(where+': modified scheduled tool call');
          }else{
            const checked=validateResult(cached.actions,true);
            // Replay runs the lock, so it must carry everything the check adds, such as followRedirects: false.
            if(allow&&!isDeepStrictEqual(checked,cached.actions))throw Error(where+': modified HTTP compilation lock');
          }
          if (cached.provider==='native' && !isDeepStrictEqual(cached.actions,native)) {
            throw Error(where+': modified native compilation lock');
          }
        }
        if (reuse) checkIntent(cached.actions);
        if (reuse && !(options.step && selected && !options.preview)) {
          compiled = cached;
          spare.delete(cached);
          progress('cached');
        } else {
          if (frozen) throw stale(where);
          if (options.step && !selected) throw Error(where+': stale prerequisite. Compile through this step with --until first.');
          const carried=carriable()?carry(spare,cached,sameActions):undefined;
          const key=name+'.'+pathId,kept=carried?undefined:options.kept?.get(key);
          let output:unknown = carried?.actions??kept?.actions??scheduledActions??(local?[local]:undefined);
          let provenance = kept?.provider??'native';
          let answer:SelectionAnswer|undefined;
          let resolved:Entry['actions']|undefined;
          // Auto compiles a line it never visited offline. Only --live requires the visit.
          const pass=options.live&&(execute||options.live.forced)?options.live:undefined;
          if(!output&&options.live?.forced&&!execute&&!drying)
            throw Error(where+': live compilation did not visit this AI step. Supply a pinned action or exercise this path.');
          // A step of a branch that does not run must not act. Its line is read against the page as it is now, with the controls that are hidden, and
          // nothing of the answer is carried out. A click on a control that the page shows needs no AI for that.
          if(!output&&drying&&options.replies===2&&options.live&&!allow&&!script&&!form&&ai.action!=='type'&&!directives.length){
            const clicked=await options.live.resolveClick(instruction,pathId).catch(()=>undefined);
            if(clicked?.actions&&!clicked.answer){output=clicked.actions;provenance='live';}
          }
          const dry=drying&&options.replies===2&&!allow&&!script&&!form&&options.sharePage!==false&&options.allowGenerated?options.live:undefined;
          if(!output&&drying&&options.replies===2&&!dry)
            throw Error(where+': this step is in a branch that does not run in this compile, and the AI cannot look at the page for it without acting');
          // A control may render after the page settled: the first look waits for the one that the line names.
          if(!output&&pass&&!drying&&!allow&&!script){
            const words=controlWords(instruction);
            if(words.length)await pass.awaitControl?.(words);
          }
          // The guidance of the line itself decides among equal controls. The click that needs no AI is kept for a line without it.
          const own=options.resolution?.find(item=>item.path===pathId)?.guidance.some(item=>(item.scope==='step'||item.scope==='ai')&&item.file===undefined)??directives.length>0;
          if(!output&&pass&&!own&&options.askClicks&&!allow&&!reading&&!form&&ai.action!=='type'&&(!sequence||sequence.length===1&&sequence[0]==='click')){
            const clicked=await pass.resolveClick(instruction,pathId);
            output=clicked?.actions;
            answer=clicked?.answer;
            if(output) provenance='live';
          }
          if (!output) {
            if (!provider || options.preview) throw new ProviderRequired([{scenario:name,path:pathId,instruction}]);
            // Browser steps only: an HTTP or script step has no page to continue from. Newest first until 4096 bytes. A native or live step's text never went to a provider, so only its id and brief actions are shown.
            let kind:unknown;
            const visible=allow||script?[]:earlierSteps(pathId).filter(e=>!('runtime' in e.actions[0])&&!('request' in e.actions[0]));
            const seen:string[]=[];
            for(let i=visible.length-1,size=-1;i>=0;i--){
              const e=visible[i];
              const line=e.id+(e.provider&&e.provider!=='native'&&e.provider!=='live'?' '+JSON.stringify(e.instruction):'')+' => '+JSON.stringify(e.actions.map(brief));
              size+=Buffer.byteLength(line)+1;
              if(size>4096)break;
              seen.push(line);
            }
            seen.reverse();
            const earlier=seen.length?['Earlier steps in this scenario. The browser is already on the page these steps left it on. Continue from there; do not repeat them.',...seen]:[];
            // Guidance stands before the line. Without a mark the model reads two equal sentences and does the last one, which is the line that the person corrected.
            const ownGuidance=options.resolution?.find(item=>item.path===pathId)?.guidance.filter(item=>(item.scope==='step'||item.scope==='ai')&&item.file===undefined).map(item=>item.text)??directives;
            const marked=options.replies===2&&!allow&&!form&&localInput===undefined?
              [...directives.map(text=>ownGuidance.includes(text)&&correction.test(text)?'Guidance that corrects the line below and takes its place: '+text:text),instruction].join('\n'):guidance;
            const prompt=[...earlier,preparationPrompt(sequence,allow,form,localInput,marked)].join('\n');
            const names=lookups.length?[]:ai.tools??[];
            if(!Array.isArray(names)||names.some(n=>typeof n!=='string')) throw Error(where+': expected a list of AI tools');
            if(names.length&&!options.toolAccess) throw Error(where+': review AI tools before enabling --trust-tools');
            // Every browser line compiled with a page, for a provider that looks at it.
            const looking=options.replies===2&&!allow&&!script&&!lookups.length&&!names.length&&
              options.sharePage!==false&&options.allowGenerated?dry??pass:undefined;
            const browser=looking??(allow||script||readOp||ai.action==='type'||lookups.length?undefined:pass);
            if(browser)consent(false);
            const access=names.length?options.toolAccess!(names):undefined;
            const expected=readOp?[readOp]:ai.action==='type'?['type']:sequence?.slice();
            const requiredResults:{call:string,result:unknown}[]=[];
            if(lookups.length){
              if(!options.trustTools||!options.toolAccess)throw Error(where+': review AI tools before enabling --trust-tools');
              const lookupAccess=options.toolAccess(lookups.map(item=>item.call));
              for(const item of lookups){
                signal.throwIfAborted();
                session.checkSource();
                const result=await lookupAccess.call(item.call,item.with??{});
                signal.throwIfAborted();
                session.checkSource();
                requiredResults.push({call:item.call,result:JSON.parse(aiJson(result,new Set(),16384))});
              }
            }
            const assertOnly=ai.action==='assert'||!!sequence?.every(kind=>kind==='assertText');
            // "... should say: TEXT" asks to change a text, it does not check one.
            const checkLine=assertOnly||runtimeVerb(instruction)==='assert'&&(options.replies!==2||onlyAsks(instruction)||/^(?:assert|verify)\s/i.test(instruction))&&!/\bshould\s+(?:say|read)\s*:/i.test(instruction);
            const clickLine=options.replies!==2&&!sequence&&clickVerb.test(instruction);
            // Tool results and page content never meet, and declared checks need no page.
            const withPage=browser&&!assertOnly&&!names.length&&!lookups.length?browser:undefined;
            // An image is sent beside the request, so it does not count against its size.
            const said:string[]=[];
            const ask=async(page?:LiveEvidence|Record<string,unknown>,bind=true)=>{
              const told=[...said,prompt].join('\n');
              if(page&&Buffer.byteLength(JSON.stringify({instruction:told,page:{...page,image:undefined}}))>65536)
                throw Error(where+': page evidence exceeds 65536 bytes. Supply explicit actions.');
              session.checkSource();
              const reply=await infer(async()=>{
                const args=[told,access,page as LiveEvidence|undefined,expected,allow,requiredResults.length?requiredResults:undefined] as const;
                const out=options.includeOwner?await provider(...args,{scenario:name,path:pathId}):await provider(...args);
                return bind?bindLocalInputs(out,form,typeof localInput==='string'?localInput:undefined):out;
              },signal,where);
              signal.throwIfAborted();
              session.checkSource();
              return reply;
            };
            const empty=()=>Error(where+(options.replies===2?': this step cannot be done. The AI found no action for it':
              ': compile provider returned no actions')+(withPage||options.api?'':
              '. Add explicit selectors to the line, or use --allow-generated so compile can read them from the page.'));
            provenance = options.providerId ?? 'provider';
            if (!provenance.trim() || ['native','live'].includes(provenance)) throw Error(where+': invalid compile provider identity');
            const entryFor=options.resolution?.find(item=>item.path===pathId);
            const ownDirectives=entryFor?entryFor.guidance.filter(item=>(item.scope==='step'||item.scope==='ai')&&item.file===undefined)
              .map(item=>item.text!):directives as string[];
            const verify=(list:Entry['actions'])=>checkVerification(list,[instruction,...ownDirectives],
              (directives as string[]).filter(text=>!ownDirectives.includes(text)),clickLine,where,options.onWarning);
            if(options.live&&!allow&&!script&&!assertOnly&&!names.length&&!withPage&&!looking&&options.sharePage!==false&&options.allowGenerated)options.onWarning?.(where+': compiled without page evidence');
            progress('inferring');
            // Text a provider wrote: cut, without control characters and secrets.
            const clean=(text:unknown)=>redactor(options.hide??[])(String(text??'')).slice(0,300);
            const invalid=()=>Error(where+': compile provider failed (invalid_response)');
            const single=(reply:unknown)=>Array.isArray(reply)&&reply.length===1&&isMap(reply[0])?reply[0]:undefined;
            // A standing directive that does not fit this line is no open part of it: the answer may echo it into "left".
            const wordsIn=(text:string)=>text.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
            const directiveWords=new Set([...(directives as string[]),...ownDirectives].flatMap(wordsIn));
            const lineWords=new Set(wordsIn(instruction));
            const replaced=ownDirectives.some(text=>correction.test(text));
            const open=(left:unknown[])=>left.filter(item=>{
              const words=wordsIn(String(item??''));
              // Guidance of the line that says what to do instead takes the place of the words of the line.
              if(replaced&&words.length&&words.every(word=>lineWords.has(word)))return false;
              return !words.length||!words.every(word=>directiveWords.has(word))||words.every(word=>lineWords.has(word));
            });
            const notDone=(left:unknown[])=>Error(where+': not done: '+left.slice(0,8).map(clean).join('; ')+'. Answer of the AI.');
            const show=(activity:string)=>{
              options.onProgress?.({scenario:name,path:pathId,mode:mode as CompileProgress['mode'],decision:'inferring',activity});
              signal.throwIfAborted();
            };
            // An answer that is no action fails the line with its own words. A user who is there is asked first.
            const refuse=async(reply:unknown)=>{
              const {ask:question,cannot}=single(reply)??{};
              if(options.replies!==2||question===undefined&&cannot===undefined)return false;
              const at=options.locate?.(pathId);
              if(isMap(question)){
                const choices=(Array.isArray(question.choices)?question.choices:[]).slice(0,4).map(clean).filter(Boolean);
                const words=clean(question.question);
                if(options.askUser&&said.length<3){
                  const answer=await askAnswer(pathId,'"'+instruction+'": '+words+' (question of the AI)',choices,options.askUser,signal);
                  assertSafePrompt(answer,where);
                  said.push('The user was asked "'+words+'" and answered: '+answer);
                  options.onWarning?.((at??where)+': to be clear without a question, write in the file: '+JSON.stringify(instruction+': '+answer));
                  return true;
                }
                throw Error((at?at+' ':where+': ')+'"'+instruction+'" can mean '+(choices.join(' or ')||'more than one thing')+
                  '. Say which one. Answer of the AI: '+words);
              }
              if(!isMap(cannot))throw invalid();
              throw Error((at??where)+': this step cannot be done. Answer of the AI: '+clean(cannot.reason)+
                (cannot.instead?(/[.!?…]$/.test(clean(cannot.reason))?'':'.')+' Instead: '+clean(cannot.instead):''));
            };
            if(looking){
              const done:Entry['actions'][number][]=[];
              const input=typeof localInput==='string'?localInput:undefined;
              const local=[...(input?[input]:[]),...(form&&form!=='synthetic'?form.values():[])];
              looking.looks.hide(local);
              const kinds=ai.action==='type'?['type']:sequence;
              const used:string[]=[];
              let forced=false;
              let note:string|undefined=dry?'This line belongs to a branch that is not taken now, so nothing of it is carried out. Answer the steps for the moment when it is taken: '+
                'an element marked "hidden" is shown then, so use its ref and do not say that it is hidden. Give all steps in one answer':undefined,look:unknown,image:string|undefined,noImages=options.vision===false;
              // The word list or the AI can make this a check. Neither can take that back.
              const pin=options.pinOf?.(pathId);
              let checking=checkLine||ai.action===undefined&&isCheckLine(instruction);
              // "Wait for ..." orders a wait. It ends with the wait that it names and is no claim that needs a proof of its own.
              const waiting=ai.action===undefined&&waitsFor(instruction);
              // The AI called it a check and acted in the same answer. It may decide again, but then a check needs its proof.
              let doubt=false;
              // A wait for a css of its own that nothing on the page matched was sent back once.
              let guessed=false;
              let failures=0,looks=0,malformed=0,insisted=false,judged=false,stated=false;
              // The years a page showed: "19 March" on such a page needs no year of its own.
              const years=new Set<string>();
              const days=new Set<string>();
              // The guidance of the line says values and addresses as the line does. It gets the same checks.
              const dated=()=>[withYears(instruction,years),...days,...directives as string[]].join(' ');
              // What the page said before this line acted, and the alerts that an action brought up.
              let first='';
              const alerts=new Set<object>();
              const framed=(action:object)=>'switchFrame' in action||'dialog' in action;
              // The name of the element that each check chose.
              let chosen='';
              const names=new Map<object,string>();
              // A check ran and its claim was false. No other form of the check takes that back.
              let refuted=false;
              // The answer to a dialog waits for the action that asks, and only after the page asked once.
              let questions=0,asker:object|undefined,answers:Entry['actions'][number][]=[],unsure=false,compared=false;
              for(const text of await looking.looks.asked())
                options.onWarning?.((options.locate?.(pathId)??where)+': an earlier step made the page ask "'+clean(text)+'" and MiniPerf answered no. To answer yes, write - dialog: accept before that step');
              // What was tried and failed. The line is not done before something took the place of each.
              let unmet:Miss[]=[];
              // Page code that a model wrote: run only when the caller asked for it, else returned for a review. And actions of the line that an answer asked for twice.
              const modelled=new Set<string>();
              let repeated=0;
              // Actions that ran before another one of the same answer failed. The page may not show that they did.
              let began=0,ran:object[]=[];
              const failed=(error:unknown,miss?:Omit<Miss,'text'>,hint?:string)=>{
                signal.throwIfAborted();
                const looked=expects(miss?.raw??{});
                refuted||=checking&&!!miss?.ran;
                const text=clean((looked===undefined?'':'check for "'+looked+'" failed: ')+
                  String((error as Error)?.message??error).replace(/\u001b\[[\d;]*m/g,''));
                // AI can judge on every run what no fixed check could prove. A check that ran and failed stays a failure.
                if(++failures>3&&options.runtime!==false&&checking&&!refuted&&done.every(action=>'wait' in action||expects(action)!==undefined)){
                  options.onWarning?.((options.locate?.(pathId)??where)+': no fixed check proves this line, so AI checks it on every run: '+(hint??text).slice(0,200));
                  unmet=[];
                  done.splice(0,Infinity,{runtime:'assert'});
                  explored.length=0;
                  judged=true;
                  return;
                }
                if(failures>3)throw (error as Error).message?.startsWith(where)?Error((error as Error).message+(hint?': '+hint:'')):Error(where+': '+text);
                if(miss)unmet.push({...miss,text});
                const kept=done.slice(began).filter(action=>acting.some(kind=>kind in action));
                if(kept.length)ran=kept;
                note=(kept.length?'Your answer was done up to '+JSON.stringify(kept.at(-1))+', also when the page does not show it. Do not repeat that. The next action':'The last action')+
                  ' was not done, nothing was sent to the page: '+(hint??text)+(!claimsSomething(instruction)&&/assertion did not match/.test(text)?'. The line asks for no check, so do its action without one':'');
              };
              const shape='answer with steps that end with {"continue":true} or {"done":true,"left":[]}';
              for(let round=1;!judged;){
                const view=await looking.looks.view(look?8192:16384,drying,instruction);
                let pinRef:number|undefined;
                if(pin){
                  pinRef=await looking.looks.pinned?.(pin);
                  if(pinRef===undefined)throw Error(where+': the element that was picked for this line is not on the page now');
                  const at=(view as {elements:string[]}).elements.findIndex(item=>item.startsWith('['+pinRef+'] '));
                  if(at>=0)(view as {elements:string[]}).elements[at]+=' (picked by the user)';
                }
                for(const year of datedYears((view as {elements:string[]}).elements.join('\n')))years.add(year);
                if(sameDay.test(instruction))for(const day of datedDays((view as {elements:string[]}).elements.join('\n')))days.add(day);
                if(!done.length)first=(view as {elements:string[]}).elements.join('\n');
                let reply:unknown[];
                try{
                  reply=await ask({v:2,view,...(pinRef!==undefined&&{pinned:pinRef}),done:done.map(action=>'type' in action&&local.includes(action.type.value)
                    ?{type:{...action.type,value:localInputMarker}}:action),...(note&&{note}),
                    ...(used.length&&{looksUsed:used}),...(look!==undefined&&{look}),...(image&&{image}),...(noImages&&{noImages})},false);
                }catch(error){
                  if((error as Error).message.endsWith('(invalid_response)')&&++malformed<3){note=unreadable;continue;}
                  // A picture that the AI did not ask for never fails the line.
                  if(!image||signal.aborted||!forced&&!(error as Error).message.endsWith('(unsupported_operation)'))throw error;
                  noImages=true;
                  image=undefined;
                  note='Screenshots are not available.';
                  continue;
                }
                malformed=0;
                note=image=look=undefined;
                forced=false;
                // Why the target or value changes from run to run. It is a hint for the caller and never makes the line a runtime line.
                if(isMap(reply[0])&&'varies' in reply[0]){
                  const {instruction:says,why}=isMap(reply[0].varies)?reply[0].varies:{} as Fields;
                  if(typeof says==='string'&&typeof why==='string'&&says.trim()&&why.trim()&&!literalCredential(says)&&!literalCredential(why))
                    hint={instruction:clean(says),why:clean(why)};
                  reply=reply.slice(1);
                }
                if(isMap(reply[0])&&reply[0].line==='check'){
                  reply=reply.slice(1);
                  // An order that is taken for a check would never be carried out. The AI has to say so twice.
                  if(!checking&&!insisted&&orders(instruction)){
                    insisted=true;
                    failed(Error('the line orders an action'),undefined,'you called this a line that only checks, but it begins with an action. '+
                      'When it asks for that action, answer "line":"do" and do it. Else give the same answer again');
                    continue;
                  }
                  if(!checking&&reply.some(raw=>isMap(raw)&&acting.some(kind=>kind in raw))){
                    doubt=true;
                    failed(Error('a check line may only assert or wait'),undefined,'you called this a line that only checks, but you act. '+
                      'When the instruction itself asks for the action, answer "line":"do". Else only check: a check line may only assert or wait');
                    continue;
                  }
                  // Keeping a value or printing text is no check, whatever the reply calls the line.
                  if(!reply.some(raw=>isMap(raw)&&['storeText','storeValue','storeAttribute','storeTitle','storeString','storeUrl','storeStorage','storeCookie','storeCount','echo'].some(kind=>kind in raw)))checking=true;
                }
                if(await refuse(reply))continue;
                // Elements of one kind without a name differ only in the picture. A choice among them without one is a guess, so the AI gets the picture first.
                const nameless=new Map((view as {elements:string[]}).elements.flatMap(item=>{const found=/^\[(\d+)\] (?:\(in a frame\) )?(\S+) ""/.exec(item);return found?[[Number(found[1]),found[2]] as const]:[];}));
                const blind=pinRef===undefined&&!noImages&&!used.some(item=>item.startsWith('screenshot'))&&reply.some(raw=>isMap(raw)&&Object.values(raw).some(body=>{
                  const role=isMap(body)&&typeof body.ref==='number'?nameless.get(body.ref):undefined;
                  return role!==undefined&&[...nameless.values()].filter(other=>other===role).length>1;
                }));
                if(blind){reply=[{look:'screenshot'}];forced=true;}
                const only=single(reply);
                if(only&&'look' in only){
                  const {look:kind,css,part,full}=only;
                  if(kind!=='dom'&&kind!=='screenshot'){failed(invalid(),undefined,'look is "dom" or "screenshot"');continue;}
                  if(!blind&&++looks>8)throw Error(where+': the line needs more than 8 looks');
                  used.push(kind+(typeof css==='string'?' '+clean(css):'')+(typeof part==='number'?' part '+part:'')+(full===true?' full':''));
                  if(kind==='screenshot'&&noImages){note='Screenshots are not available.';continue;}
                  show(kind==='screenshot'?'Taking a screenshot':'Looking at the page');
                  try{
                    if(kind==='screenshot'){
                      image=await looking.looks.image(full===true);
                      if(blind)note='You chose an element without a name, and the page has more of its kind. Nothing was done. Choose again by the picture';
                    }else look=await looking.looks.dom(typeof css==='string'?css:undefined,typeof part==='number'?part:undefined);
                  }catch(error){
                    signal.throwIfAborted();
                    note=(blind?'Your choice was not used, nothing was done. ':'')+'The look failed: '+clean((error as Error).message);
                  }
                  continue;
                }
                const last=reply.at(-1);
                const more=isDeepStrictEqual(last,{continue:true});
                const left=isMap(last)&&last.done===true&&Array.isArray(last.left)?open(last.left):undefined;
                let fresh=reply.slice(0,-1);
                if(!more&&!left||more&&!fresh.length){failed(invalid(),undefined,shape);continue;}
                // AI judges the whole line at the end, so waits and checks beside that add nothing.
                if(!more&&options.runtime!==false&&checking&&fresh.some(raw=>isMap(raw)&&raw.runtime==='assert')&&fresh.every(raw=>isMap(raw)&&!acting.some(kind=>kind in raw)&&!('hover' in raw)))fresh=[{runtime:'assert'}];
                // A judgement by AI on every run can answer "uncertain". A line that names its state is checked by that state, so ask once more.
                const state=!stated&&options.runtime!==false&&fresh.some(raw=>isMap(raw)&&raw.runtime==='assert')?namedState(instruction):undefined;
                if(state){stated=true;failed(Error('The line names the state it claims, "'+state+'". Check that state with assertValue, or with assertText on the element that says it. The states it denies need no check of their own, each other claim of the line needs its check. Answer runtime only when neither can prove it'));continue;}
                let broken=false,skipped=0;
                began=done.length;
                // A wait sends nothing, so a check that turns out to need the run replaces the waits before it.
                if(!more&&options.runtime!==false&&deferredAssertion.safeParse(fresh).success&&done.every(action=>'wait' in action)){
                  if(refuted)options.onWarning?.((options.locate?.(pathId)??where)+': a fixed check of this line ran and was false. AI checks the line on every run instead');
                  done.splice(0,Infinity,...validateResult(fresh) as typeof done);
                  explored.length=0;
                }else for(const given of fresh){
                  signal.throwIfAborted();
                  session.checkSource();
                  if(!isMap(given)||'continue' in given||'done' in given||'runtime' in given){
                    failed(invalid(),undefined,isMap(given)&&'runtime' in given?options.runtime===false?'Runtime AI is not available here. Answer with fixed steps, or {"cannot":"why"} when no fixed step proves the line':'{"runtime":"assert"} can only be the whole answer of a line that only checks. '+
                      'Here, end with an assertText, or with a wait for the element that shows the result':shape);
                    broken=true;break;
                  }
                  let raw:Fields=given;
                  // The element that the user picked is the one that every action of the line on an element acts on.
                  if(pinRef!==undefined&&Object.keys(raw).length===1){
                    const [kind,body]=Object.entries(raw)[0];
                    if(isMap(body)&&('ref' in body||'css' in body||'role' in body)&&!['drag','upload','go'].includes(kind)){
                      const {css:_c,role:_r,name:_n,...rest}=body;
                      raw={[kind]:{...rest,ref:pinRef}};
                    }
                  }
                  if(done.length>=maxCompiledActions)throw Error(where+': the line needs more than '+maxCompiledActions+' actions');
                  let action:Entry['actions'][number],missed=false,ref:unknown;
                  if('script' in raw||'scriptCheck' in raw){
                    try{action=modelScript(raw,checking);}catch(error){failed(error);broken=true;break;}
                    if(options.runScripts&&!dry){
                      // Run here, so that a check that is not true, or a script that breaks, goes back to the model like any other action.
                      try{await looking.execute({...metadata,...action},pathId,true,true,true);executed=true;}
                      catch(error){
                        failed(error,{raw,ran:action},'assertEval' in action?'the page check gave false on this page: '+clean(action.assertEval.expression).slice(0,600)+'. Look at the elements it reads ({"look":"dom","css":"..."}). '+
                          'When it reads others than the line names, such as a header row or a hidden copy, or searches joined text (textContent puts no space between two cells), correct that. Never make it weaker so that it passes: when the page does not do what the line says, answer cannot':undefined);
                        broken=true;break;
                      }
                    }
                    unmet=unmet.filter(miss=>!replaces(raw,action,miss,instruction));
                    const code=String('scriptEval' in action?action.scriptEval.code:(action as {assertEval:{expression:string}}).assertEval.expression);
                    modelled.add(code);
                    names.set(action,'');
                    done.push(action);
                    continue;
                  }
                  if('shown' in raw){
                    // The message was on the page and is gone, so it is not looked for again. A run waits for it right after the action.
                    let at=done.findLastIndex(item=>acting.some(kind=>kind in item))+1;
                    if(at&&isDeepStrictEqual(done[at],{switchFrame:'default'}))at++;
                    const said=typeof raw.shown==='string'?raw.shown.replace(/\s+/g,' ').trim():'',gone=await looking.looks.gone();
                    // A whole message for a line that names only its kind. A run compares sentence by sentence, so its longest one is kept.
                    const kind=asksForThanks(instruction),whole=!!said&&kind&&goodNews(said)&&gone.some(row=>row.replace(/\s+/g,' ').trim()===said);
                    const text=whole?said.split(/(?<=[.!?])\s+/).reduce((best,one)=>one.length>best.length?one:best):said;
                    if(!text||/["\\]/.test(text)||!whole&&!quoted(guidance.toLowerCase(),text.toLowerCase())||!gone.some(row=>saysMessage(row,text))){
                      failed(Error('"shown" takes words of the line that stand in "gone"'+(kind?', or the whole message as "gone" has it when it is the kind of message that the line names':'')));broken=true;break;
                    }
                    action=validate([...done,{wait:{message:text,timeout:'30s'}}],dated(),where,form,input,true,modelled).at(-1)!;
                    done.splice(at,0,action);
                    if(whole)alerts.add(action);
                    // A wait that was guessed before this message was seen: for its words, or only for the kind of the message, such as "confirmation".
                    unmet=unmet.filter(miss=>!replaces(raw,action,miss,instruction)&&!(whole&&'wait' in miss.raw&&namesThanks(guessedWords((miss.raw.wait as Fields).css))));
                    names.set(action,text);
                    continue;
                  }
                  // "Expect an error": the alert that the action brought up is the error, in whatever words. The lock holds them.
                  const alert=/^\[\d+\] alert "([^"]*[^"\u2026])"/.exec((view as {elements:string[]}).elements.find(item=>item.startsWith('['+String((Object.values(raw as Fields)[0] as Fields|undefined)?.ref)+']'))??'')?.[1];
                  const told=!!alert&&!checking&&('assertText' in raw||['visible','present',undefined].includes((raw.wait as Fields|undefined)?.condition as string|undefined)&&'wait' in raw)&&
                    expectsRefusal(instruction)&&!first.includes(alert)&&done.some(item=>acting.some(kind=>kind in item));
                  if(told)raw={assertText:{ref:(Object.values(raw as Fields)[0] as Fields).ref,expected:alert}};
                  try{
                    if(checking&&(acting.some(kind=>kind in raw)||'dialog' in raw))throw Error('a check line may only assert or wait');
                    if('dialog' in raw&&answers.length>=questions)throw Error(questions?'the browser asked '+questions+' time(s), so give no more answers':'the browser asked nothing yet. Do the action first. When the page asks, a note tells you');
                    if('dialog' in raw&&(raw.dialog as Fields|undefined)?.mode==='accept'&&/\bshould\b/i.test(instruction)&&!orders(instruction))
                      throw Error('the line says what should be possible, so MiniPerf does not say yes for it. When it is meant, write - dialog: accept as a step before it');
                    if(kinds&&!Object.hasOwn(raw,kinds[done.length]??''))throw Error('expected action sequence ['+kinds.join(', ')+']');
                    const word=(raw.type as Fields|undefined)?.value;
                    const readings=twoReadings(guidance);
                    if(typeof word==='string'&&readings?.includes(word))
                      throw Error('the date of the line can be '+readings.join(' or ')+'. Never choose for the user: answer "ask" with these two dates as choices, each with the name of its month');
                    ref=(Object.values(raw)[0] as Fields|undefined)?.ref;
                    chosen=/"([^"]*)"/.exec((view as {elements:string[]}).elements.find(item=>item.startsWith('['+String(ref)+']'))??'')?.[1]??'';
                    if(typeof word==='string'&&confirmWord(instruction,word)&&!(view as {elements:string[]}).elements.some(item=>
                      item.startsWith('['+String((raw.type as Fields).ref)+']')&&quoted(item,word)))throw Error('the page does not ask for this word on the field: '+word);
                    // The spinner that goes away says nothing about the results that have to come up.
                    if(waiting&&waitsToAppear(instruction)&&['hidden','notvisible','notpresent'].includes(String((raw.wait as Fields|undefined)?.condition)))
                      throw Error('the line waits for something to come up, so a wait for something else to go away does not do it. Wait for what the line names with the condition "visible": by its "ref", or by "css" with words of the line when the page does not show it yet');
                    missed=true;
                    const found=await ownStep(raw,instruction,item=>looking.looks.target(item,guidance,checking,waiting))??await looking.looks.target(raw,guidance,checking,waiting);
                    if(checking&&acting.some(kind=>kind in found))throw Error('a check line may only assert or wait');
                    missed=false;
                    const [bound]=bindLocalInputs([found],form,input);
                    action=validate([...done,bound],dated(),where,form,input,true,modelled,true).at(-1)!;
                    checkSecretTyping(guidance,[...done,action],where);
                    const expected=expects(action) as string|undefined;
                    if(told)alerts.add(action);
                    else if(expected!==undefined&&!quoted(guidance.toLowerCase(),expected.toLowerCase().replace(/(?<=\s.*\p{L})[.!]$/u,''))&&!(checking&&'assertText' in action&&saysCount(instruction,expected)))
                      throw Error('the expected text must be written in the instruction: '+expected);
                  }catch(error){
                    if((error as {final?:boolean}).final)throw Error((options.locate?.(pathId)??where)+': '+(error as Error).message);
                    // What the wait was for is gone already, and the line does not speak of it.
                    if(missed&&paces(raw.wait,instruction))continue;
                    // A wait only paces a line that claims nothing, so nothing has to take its place.
                    failed(error,missed&&('wait' in raw===false||checking||claimsSomething(instruction))?{raw}:undefined);broken=true;break;}
                  // One of several equal controls: asked back once, before anything is sent. The same answer again is taken.
                  const others=!compared&&pinRef===undefined&&!namesSelector(guidance,action)&&acting.some(kind=>kind in action)?equals((view as {elements:string[]}).elements,ref,guidance):[];
                  if(others.length){
                    compared=true;
                    // A question back is no failure of the answer.
                    failures--;
                    failed(Error('several controls fit'),undefined,others.length+' controls are called the same and fit the line as well: in '+others.slice(0,8).map(place=>JSON.stringify(clean(place))).join(', ')+
                      '. When a position, a value, a description or an earlier line settles which one is meant, give this action again. When nothing does, never choose for the user: answer "ask" with these names as choices');
                    broken=true;break;
                  }
                  // The same action on the same element twice: a page that does not change after a click invites it. Only a line that asks for it twice gets it.
                  if(['click','type','select','submit','doubleClick','contextClick'].some(kind=>kind in action)&&!asksAgain.test(instruction)&&done.some(earlier=>isDeepStrictEqual(earlier,action))&&!entersMore(done,action)&&!turnsPage(done,action,chosen)&&!(done.length===began&&turnsOrder(done,action,instruction)&&typeof ref==='number'&&await looking.looks.header?.(ref))){
                    skipped++;
                    continue;
                  }
                  if(ran.some(earlier=>isDeepStrictEqual(earlier,action))){
                    ran=[];
                    failed(Error('this action was already done, see "done". Go on with what is missing. Give it again only when the line asks for it twice'));broken=true;break;
                  }
                  if('dialog' in action){answers.push(action);continue;}
                  if(answers.length&&!isDeepStrictEqual(action,asker)){
                    answers=[];
                    failed(Error('an answer to a question belongs directly before the action that asked it: '+JSON.stringify(asker)),{raw});broken=true;break;
                  }
                  const [kind,target]=Object.entries(action)[0];
                  if(more&&(kind==='click'||kind==='hover')){
                    const ref=(raw[kind] as {ref?:unknown}|undefined)?.ref;
                    const line=(view as {elements:string[]}).elements.find(item=>item.startsWith('['+String(ref)+']'));
                    show('Opening "'+clean(/"([^"]*)"/.exec(line??'')?.[1]??(target as {name?:string;css?:string}).name??(target as {css?:string}).css)+'"');
                  }
                  if(dry){
                    // Nothing changed on the page, so an answer that counts on what its first action brings cannot be told right from wrong.
                    if(more){failed(Error('this line is in a branch that does not run now, so no action of it is carried out and the page stays as it is. '+
                      'Give every step of the line in one answer that ends with {"done":true,"left":[]}, or say why you cannot'));broken=true;break;}
                    done.push(...(looking.looks.frame??[]).map(css=>({switchFrame:{css}})),action,...(looking.looks.frame?[{switchFrame:'default' as const}]:[]));
                    names.set(action,chosen);
                    continue;
                  }
                  const frame=looking.looks.frame;
                  // One switch for each frame from the page down, so a frame inside a frame is entered from the one around it.
                  const enter=(frame??[]).map(css=>({switchFrame:{css}}));
                  if(frame&&kinds)throw Error(where+': action does not fit an element of a frame');
                  try{
                    // An answer is for the question that was shown, not for another one.
                    if(answers.length)await looking.looks.onlyKnown(isDeepStrictEqual(action,asker));
                    for(const answer of answers)await looking.execute({...metadata,...answer},pathId,true,true,true);
                    for(const step of enter)await looking.execute({...metadata,...step},pathId,true,true,true);
                    // A selector that the AI guessed may never match: the compile gives it some seconds, the run its whole time.
                    const wait=waiting&&ref===undefined&&'wait' in action?action.wait as {timeout?:string}:undefined;
                    const tried=wait&&durationMs(String(wait.timeout??'30s'))>8000?{wait:{...wait,timeout:'8s'}}:action;
                    try{await looking.execute({...metadata,...tried},pathId,true,true,true);}
                    finally{if(frame)await looking.execute({...metadata,switchFrame:'default'},pathId,true,true,true);}
                  }
                  catch(error){
                    // Reading sends nothing, and the browser says when it gave up before sending.
                    if(expects(action)===undefined&&!('wait' in action)&&readTextCheck(action)===undefined&&(error as {safeMessage?:boolean}).safeMessage!==true)throw error;
                    // The line orders a wait for what an earlier line brings: the page may not show it in this compile, and the run waits for it.
                    if(waiting&&'wait' in action&&['visible','present'].includes(String((action.wait as {condition?:string}).condition??'visible'))&&((error as {safeMessage?:boolean}).safeMessage===true||/^Browser wait: (?:failed|timed out)/.test(String((error as Error)?.message)))&&foundByWords(String((action.wait as {css?:string}).css),instruction))
                      // The page may show it by now under another name than the guess: one more look, and the same answer again is taken.
                      if(ref===undefined&&!guessed){
                        guessed=true;
                        failed(error,undefined,'nothing on the page matched '+String((action.wait as {css?:string}).css)+' while it waited. When the page shows now what the line names, give its "ref". '+
                          'When it does not show it, give the same answer again: the run waits for it');
                        broken=true;break;
                      }else options.onWarning?.((options.locate?.(pathId)??where)+': the page does not show this yet, so it was not verified here. The run waits for it');
                    else{failed(error,{raw,ran:action});broken=true;break;}
                  }
                  unmet=unmet.filter(miss=>!replaces(raw,action,miss,instruction));
                  // An answer that no question took must not wait for a later, different one.
                  const taken=answers.slice(0,answers.length-(answers.length?await looking.looks.disarm():0));
                  answers=[];
                  // The browser asked something and was told no, so nothing happened yet.
                  const asked=(await looking.looks.asked()).map(clean);
                  if(asked.length){
                    // The action ran each time, so it is not repeated without end.
                    if(++failures>3)throw Error(where+': the page asked "'+asked[0]+'" and got no answer');
                    if(!isDeepStrictEqual(action,asker))questions=0;
                    asker=action;
                    questions=Math.max(questions,taken.length)+1;
                    note='The page asked "'+asked.join('" and "')+'" in a dialog of the browser. MiniPerf answered no, so your last action did nothing. When the line wants it done, answer '+
                      '{"dialog":{"mode":"accept"}} directly before the same action'+(questions>1?', one for each of its '+questions+' questions':'')+'. When the line wants a no, answer {"dialog":{"mode":"dismiss"}} before it';
                    broken=true;break;
                  }
                  if(frame){
                    // Stay in the frame for the steps that follow in it.
                    // The frames that the last stretch in a frame entered, when the steps so far end by leaving it.
                    let inside:object[]=[],left:object[]=[];
                    for(const item of done){
                      if('switchFrame' in item)item.switchFrame==='default'?(left=inside,inside=[]):inside.push(item);
                    }
                    if(isDeepStrictEqual(done.at(-1),{switchFrame:'default'})&&isDeepStrictEqual(left,enter))done.pop();
                    else done.push(...enter);
                  }
                  if(taken.length){done.push(...taken);questions=0;asker=undefined;}
                  if(more)explored.push(done.length);
                  done.push(action);
                  names.set(action,chosen);
                  if(frame)done.push({switchFrame:'default'});
                  executed=true;
                }
                // Everything of this answer was done already: say so once, then the line goes on without it or fails.
                if(skipped&&!broken&&more&&done.length===began){
                  if(++repeated>1)throw Error((options.locate?.(pathId)??where)+': the answer goes on with an action that was done already, and the line does not ask for it twice');
                  note='That action was done already, see "done": the line asks for it once. When nothing else is left, answer {"steps":[{"done":true,"left":[]}]}';
                  broken=true;
                }
                // An answer that went on with something new has used up the note: the next repeat gets its own.
                if(done.length>began)repeated=0;
                if(broken){
                  answers=[];
                  if(++round>20)throw Error(where+': the line is not finished after 20 answers');
                  continue;
                }
                if(!more){
                  if(left!.length)throw notDone(left!);
                  const last=done.findLast(action=>!framed(action));
                  if(!last&&checking){failed(invalid(),undefined,shape);continue;}
                  if(waiting&&!done.some(action=>'wait' in action||'runtime' in action)){
                    failed(invalid(),undefined,'the line orders a wait. End with the wait for the state that it names ({"wait":...}), also when that state is reached already. Do not answer a check');
                    if(!judged)done.length=explored.length=0;
                    continue;
                  }
                  if(!waiting&&last&&!('runtime' in last)&&!modelled.size&&(checking||(expects(last)!==undefined||readTextCheck(last)!==undefined)&&done.every(elementCheck)||doubt&&!done.some(action=>acting.some(kind=>kind in action)))&&
                    !(done.some(ownCheck)&&!done.some(elementCheck))&&!provesClaims(done.filter(elementCheck).map(action=>({action,name:names.get(action)??''})),instruction)){
                    failed(invalid(),undefined,'the last step does not prove the claim, it also passes when the claim is false. End with an assertText or assertValue, '+
                      'a wait for a state that the line names, or a wait for :has-text("words of the line"). '+(options.runtime===false?'When no fixed check proves it, answer {"cannot":"why"}':'When the page says it in other words or in another language than the line, answer only [{"runtime":"assert"}]'));
                    if(!judged)done.length=explored.length=0;
                    continue;
                  }
                  if(unmet.length&&!done.some(action=>'runtime' in action))throw Error(where+': '+unmet[0].text);
                  if(!waiting&&!checking&&!unsure&&mayClaim(instruction)&&!done.some(action=>'runtime' in action||tells(action,instruction))){
                    unsure=true;
                    note='The steps so far were done. "check" in this line can mean to look at something or to tick a box. When it means to look, only add an assertText with words of the line. '+
                      'When it means to tick and that is done, answer {"steps":[{"done":true,"left":[]}]}';
                    continue;
                  }
                  if(!waiting&&!checking&&!modelled.size&&actsAndClaims(instruction)&&!done.some(action=>'runtime' in action||alerts.has(action)||ownCheck(action)||tells(action,instruction)||
                    showsEntered(action,instruction,done.flatMap(row=>[(row as {type?:{value?:string}}).type?.value??[],(row as {select?:{option:string|string[]}}).select?.option??[]].flat()).filter(Boolean),first,datedDays,names.get(action)))){
                    failed(invalid(),undefined,'the line also asks for a check, and no step checks it. The steps so far were done. Now only add an assertText with words of the line, or a wait for what shows the result. A number that stands inside a longer text, as in "Cart (1)", is a wait for the css a:has-text("(1)")');
                    continue;
                  }
                  break;
                }
                if(++round>10)throw Error(where+': the line is not finished after 10 rounds');
              }
              const late=(await looking.looks.asked()).map(clean);
              if(late.length)throw Error((options.locate?.(pathId)??where)+': the page asked "'+late[0]+'" some time after this step and MiniPerf answered no. Write - dialog: accept or - dialog: dismiss before it');
              await looking.forget?.();
              if(!done.length)throw empty();
              resolved='runtime' in done[0]?done as Entry['actions']:validate(done,dated(),where,form,input,undefined,modelled,true);
              checkSecretTyping(guidance,resolved,where,instruction);
              checkIntent(resolved);
              verify(resolved);
            }else if(withPage&&!sequence&&!clickLine){
              const done:Entry['actions'][number][]=[];
              for(let round=1;;round++){
                const page=await withPage.evidence(structuredClone(done));
                const reply=await ask(page);
                const last=Array.isArray(reply)?reply.at(-1):undefined;
                const more=isDeepStrictEqual(last,{continue:true});
                if(!more&&!isDeepStrictEqual(last,{done:true}))throw invalid();
                const fresh=reply.slice(0,-1);
                if(fresh.some(action=>isMap(action)&&('continue' in action||'done' in action))||more&&!fresh.length)throw invalid();
                if(!fresh.length){
                  if(round===1)throw empty();
                  break;
                }
                if(more&&round===10)throw Error(where+': the line is not finished after 10 rounds');
                if(done.length+fresh.length>maxCompiledActions)throw Error(where+': the line needs more than '+maxCompiledActions+' actions');
                if(round===1&&!more&&options.runtime!==false&&deferredAssertion.safeParse(fresh).success){
                  const deferred=validateResult(fresh) as typeof done;
                  checkSecretTyping(guidance,deferred,where,instruction);
                  done.push(...deferred);
                  break;
                }
                // The whole list so far is validated before any of this reply runs.
                const next=validate([...done,...fresh],instruction,where,form,undefined,true).slice(done.length);
                checkReply(next,page,guidance,checkLine,where);
                checkSecretTyping(guidance,[...done,...next],where);
                for(const action of next){
                  signal.throwIfAborted();
                  session.checkSource();
                  await withPage.execute({...metadata,...action},pathId,true,true,true);
                  done.push(action);
                  executed=true;
                }
                if(!more)break;
              }
              await withPage.forget?.();
              resolved='runtime' in done[0]?done as Entry['actions']:validate(done,instruction,where,form);
              checkSecretTyping(guidance,resolved,where,instruction);
              checkIntent(resolved);
              verify(resolved);
            }else{
              const page=await withPage?.evidence();
              // A browser line can still be compiled with its page, unless that is turned off.
              const pageLater=!allow&&!options.api&&options.sharePage!==false;
              const ending=options.replies===2&&!script&&!readOp&&!names.length&&!lookups.length&&!page;
              const looked:string[]=[],answers:unknown[]=[];
              // The first answers first: the API description is read before the rest.
              const seen=()=>answers.reduce<unknown[]>((list,item)=>JSON.stringify([...list,item,look]).length<48000?[...list,item]:list,[]);
              let look:unknown,note:string|undefined,again=0;
              for(;;){
                try{
                  output=await ask(page??(ending?{v:2,refuse:!pageLater,...(looks&&{get:true,looked,...(answers.length&&{seen:seen()}),look,previous,...(note&&{note}),
                    earlier:sent.map(r=>clean(r.method+' '+r.url)+(r.saves.length?' saves '+r.saves.join(', '):''))})}:undefined));
                }catch(error){
                  if(!looks||again++===2||!(error as Error).message.endsWith('(invalid_response)'))throw error;
                  note=unreadable;
                  continue;
                }
                if(!ending)break;
                // Without a page the page question comes first, so nobody is asked here yet.
                if(!pageLater&&await refuse(output))continue;
                const wanted=looks?single(output)?.look:undefined;
                if(!isMap(wanted)){
                  // Nothing was sent yet, so a wrong answer can be corrected.
                  const end=looks&&Array.isArray(output)?output.at(-1):undefined;
                  if(!isMap(end)||(output as unknown[]).length<2||again++===2)break;
                  try{validateResult((output as unknown[]).slice(0,-1));break;}
                  catch(error){
                    const said=(error as Error).message.replace(where+': ','');
                    note='The last answer was not taken: '+(/preceding request/.test(said)?'no request comes before this line, so the answer needs the request first, then the expect':clean(said));
                  }
                  continue;
                }
                const method=typeof wanted.head==='string'?'HEAD':'GET',path=wanted.head??wanted.get;
                if(typeof path!=='string')throw invalid();
                if(looked.length===4)throw Error(where+': the line needs more than 4 reads');
                looked.push(method+' '+clean(path));
                show('Reading '+method+' '+clean(path));
                if(look!==undefined)answers.push({read:looked.at(-2),answer:look});
                try{
                  look=await options.httpLook!.get(method,path,step);
                  if(![404,410].includes((look as {status?:number}).status??0))readTexts.push(path,JSON.stringify(look));
                }
                catch(error){signal.throwIfAborted();look={failed:clean((error as Error).message)};}
              }
              if(ending&&Array.isArray(output)){
                const only=single(output);
                if(only&&['ask','cannot','look'].some(key=>key in only)){
                  // The page question comes first: what looks impossible in words may be there.
                  if(pageLater)output=[];
                  else throw invalid();
                }else if(output.length){
                  const last:unknown=output.at(-1);
                  if(!isMap(last)||last.done!==true||!Array.isArray(last.left))throw invalid();
                  output=output.slice(0,-1);
                  kind=last.line;
                  const rest=open(last.left);
                  if(rest.length&&((output as unknown[]).length||!pageLater))throw notDone(rest);
                  // Which field a made-up value goes into is only known with the page.
                  if(pageLater&&asksMadeUp.test(instruction))output=[];
                }
              }
              if(!allow&&!script&&Array.isArray(output)&&!output.length){
                if(!options.needsPage||options.api||browser||names.length||lookups.length)throw empty();
                // Listed with the other such lines, then asked for once.
                options.needsPage({scenario:name,path:pathId,instruction});
                pageLines.push({scenario:name,path:pathId,instruction});
                return false;
              }
              resolved=validateResult(output);
              if(derived&&kind==='check'&&resolved.some(action=>unnamedWrite(action,instruction)))
                throw Error(where+': this line only checks, so it may not change anything. Name the method in the sentence if you mean it');
              if(!options.api&&!allow&&!script)checkSecretTyping(guidance,resolved,where,instruction);
              checkIntent(resolved);
              if(browser){
                if('runtime' in resolved[0])await withPage?.forget?.();
                else{
                  if(clickLine&&!(resolved.length===1&&('click' in resolved[0]||'press' in resolved[0])))
                    throw Error(where+': a click instruction yields exactly one click or press. Use action: [click, assertText] to add a check');
                  checkReply(resolved,page,guidance,checkLine,where);
                }
                verify(resolved);
              }
            }
          }
          resolved ??= scheduledActions?lockedActions.parse(scheduledActions):validateResult(output,!!carried);
          checkIntent(resolved);
          progress(answer?'answered':provenance==='native'?'native':provenance==='live'?'live':'generated');
          const output_={id,sourceHash:inputHash??'',provider:provenance,actions:resolved,...(answer?{answer}:{})};
          compiled = {id,sourceHash:output_.sourceHash,outputHash:actionDigest(output_),provider:provenance,actions:resolved,...(answer?{answer}:{})};
          if(!carried&&!scheduledActions&&!options.live)options.kept?.set(key,{actions:resolved,provider:provenance});
        }
        const generated=compiled.provider!=='native'&&compiled.provider!=='live';
        if(compiled.provider==='live'){
          const click=compiled.actions[0];
          const expected=/^click (?:the )?(.+)$/i.exec(instruction)?.[1].replace(/^"(.+)"$/,'$1');
          if(compiled.actions.length!==1||!('click' in click)||!('role' in click.click)||
            !['button','link'].includes(click.click.role)||click.click.name!==expected||
            compiled.answer&&compiled.answer.label!==click.click.role+' #'+compiled.answer.optionId)
            throw Error(where+': modified live compilation lock');
        }
        if(generated) options.onProviderActions?.(id,compiled.provider);
        // A read keeps its value in the variable that the line names: the caller gets the step with it.
        const kept=readOp&&typeof step.save==='string'?compiled.actions.map(action=>readOp in action&&!('save' in action)?{...action,save:step.save}:action) as Entry['actions']:compiled.actions;
        if(!scheduledActions){
          const line:CompiledLine={scenario:name,path:pathId,id,instruction,provider:compiled.provider,actions:kept,
            ...(explored.length&&{explored}),...(compiled.answer&&{answer:compiled.answer}),...(hint&&{runtimeHint:hint}),
            ...(derived&&compiled.actions.some(action=>unnamedWrite(action,instruction)||inventedValue(action,instruction))&&{unnamed:true}),
            ...(compiled===cached||compiled.provider==='native'?{result:'reused' as const}:{result:'compiled' as const,...why(pathId,!!cached)})};
          lockRows.set(line,{id,provider:compiled.provider,actions:compiled.actions,...(compiled.answer&&{answer:compiled.answer})});
          options.onLine?.(line);
        }
        if('runtime' in compiled.actions[0]){
          const active={...step,ai:{...ai,mode:'runtime',action:'assert'}};
          runtimeSteps.set(active,{path:pathId,mode:'assert'});
          progress('runtime');
          if(options.live)options.onWarning?.(where+': runtime assertion was not checked during compile');
          activeSteps.push(active);
          pins?.set(step,[{runtime:'assert'}]);
          resolvedEntry=compiled;
          return executed;
        }
        const before=earlierSteps(pathId).flatMap(e=>e.actions.map(action=>({id:e.id,action})));
        let run=0,ids:string[]=[];
        for(let at=0;at<before.length;at++){
          let n=0;
          while(n<compiled.actions.length&&at+n<before.length&&isDeepStrictEqual(before[at+n].action,compiled.actions[n]))n++;
          if(n>run){run=n;ids=[...new Set(before.slice(at,at+n).map(item=>item.id))];}
        }
        if(run>=2)options.onWarning?.(where+': compiled actions repeat earlier steps ('+ids.join(', ')+'). Review before running.');
        // Masked like this step's own prompt: a later prompt must not learn a local value repeated in prose.
        trail.push({path:pathId,id,instruction:localInputGuidance(instruction,form,typeof localInput==='string'?localInput:undefined),provider:compiled.provider,actions:compiled.actions});
        const reviewed=pins?[] as Record<string,unknown>[]:undefined;
        if(pins&&derived&&compiled.actions.some(action=>'httpAssert' in action))
          throw Error(where+': project freeze cannot pin a compiled check of an HTTP answer yet. Keep the project and its lock.');
        for (const [i,action] of compiled.actions.entries()) {
          const identity=compiled.actions.length>1?{...(allow&&metadata),id:id+'.'+(i+1)}:metadata;
          if('httpAssert' in action){
            const row={...identity,ai:{instruction:ai.instruction,action:'assert',mode:'compiled'}};
            bindHttpAssertion(row,{path:pathId,predicate:action.httpAssert});
            if(!options.preview&&!options.preparation) operationOrigins.set(row,{path:pathId,index:i,total:compiled.actions.length});
            activeSteps.push(row);
            continue;
          }
          const active=compiled.answer&&'click' in action?{click:{...action.click,elementId:compiled.answer.optionId}}:action;
          // A frozen copy replaces a compiled HTTP step with these request steps, so keep their identity.
          reviewed?.push(allow?{...identity,...active}:active);
          const awaited=waiting(ai.instruction,compiled.actions)[i];
          const row={...identity,...(options.stampPolicy&&!allow&&!('call' in action)&&policy),...'request' in awaited?awaited:active};
          if(!options.preview&&!options.preparation) operationOrigins.set(row,{path:pathId,index:i,total:compiled.actions.length});
          activeSteps.push(row);
        }
        if(allow&&activeSteps.length>1)expandedRequests=true;
        if(reviewed)pins!.set(step,reviewed);
        generatedAction=generated;
        resolvedEntry=compiled;
        return executed;
      };
      const dispatch=async(execute:boolean)=>{
        let executed=false;
        if(!resolvedEntry){
          advance();
          executed=await prepare(execute);
          advance();
        }
        if(execute&&!executed)for(const action of activeSteps){
          signal.throwIfAborted();
          session.checkSource();
          // A deferred runtime pin is never run during compile; a source runtime step has its own job.
          if('ai' in action)continue;
          await options.live!.execute(action,pathId,generatedAction,true,resolvedEntry!.provider!=='native');
        }
      };
      jobs.set(pathId,dispatch);
      if(options.live||options.precheck)known.push(async()=>probe({scenario:name,path:pathId,instruction,...(step.save!==undefined&&{saves:true as const})},async()=>{
        if(untakenFailed.has(pathId))return true;
        advance();
        if(inputHash!==undefined&&reusable()&&!(options.step&&selected)||scheduledActions||carriable())await dispatch(false);
        return resolvedEntry!==undefined;
      }));
      // Requests stay in the step list so a following runtime step can read the last response.
      // A step that did not compile in a branch that does not run has no actions and no place in the result.
      materialize.push(()=>{if(activeSteps.length)allow?result.push(...activeSteps):result.push(activeSteps.length>1?group(activeSteps):activeSteps[0]);});
    }
    return result;
  }

  const result = await visit(steps,'steps');
  if(options.preparation)return result;
  const live=options.live,lined=new Set<string>();
  // Live compilation visits a job twice. Plugins see each line once.
  async function line(path:string,work:()=>Promise<void>){
    if(!options.pluginHooks||lined.has(path))return work();
    lined.add(path);
    await options.pluginHooks.around('Line',signal,work);
  }
  let next=0;
  async function primeAvailable(){
    while(next<known.length){
      signal.throwIfAborted();
      if(!await known[next]()&&!options.precheck)break;
      next++;
    }
  }
  if(live||options.precheck){
    // Validate the reusable prefix in source order before a later branch runs first.
    // Validate the reusable prefix in source order before a later branch runs first.
    // Prepare eligible controls before live effects. Action jobs only prime local or cached outputs.
    // Never ask a provider or dispatch a browser action during this pass.
    await primeAvailable();
    // The open pass has no provider, so only the real pass can require what a provider compiles.
    if(live&&!options.precheck)for(const admit of liveAdmission)admit();
  }
  const unmet=unresolved.filter(line=>!line.done());
  if(live)for(const line of unmet)line.consent();
  if(options.precheck)return open;
  // Without --live the browser runs only for a line that still needs it.
  if(live&&(live.forced||unmet.length)){
    await live.traverse(async(path,step)=>{
      if(target&&!selectedPaths.has(path))throw Error('Live compilation did not reach '+target.path+' before leaving the selected range.');
      session.checkSource();
      options.onStep?.(path);
      // The caller can tell which step failed, whatever its message says.
      const at=(error:unknown)=>{
        if(error&&typeof error==='object'&&!('stepPath' in error))Object.defineProperty(error,'stepPath',{value:path,configurable:true});
        return error;
      };
      const job=jobs.get(path);
      if(job){
        await line(path,()=>job(true)).catch(error=>{throw at(error);});
        await primeAvailable();
      }
      else if(step.ai!==undefined)throw Error(path+': live prerequisite was outside the selected source range');
      else try{await live.execute(step,path);}catch(error){throw locateFailure(at(error),options.locate?.(path),step);}
    },target?.path,target?selectedPaths:undefined,options.untaken&&(async(path,step)=>{
      const job=jobs.get(path);
      if(!job)return void options.untaken!(path);
      options.untaken!(path);
      drying=true;
      try{await line(path,()=>job(false));await primeAvailable();}
      catch(error){
        signal.throwIfAborted();
        if(!options.untaken!(path,error))throw error;
        untakenFailed.add(path);
      }finally{drying=false;}
    }));
  }
  for(const [path,job] of jobs){
    signal.throwIfAborted();
    if(untakenFailed.has(path))continue;
    // After a line that needs the page, later controls have no prefix. The next pass reports their errors.
    try{await line(path,()=>job(false));}
    catch(error){if(!pageLines.length)throw error;}
  }
  if(pageLines.length)throw new NeedsPage(pageLines);
  advance();
  if(cursor!==chain.length&&!untakenFailed.size)throw Error('Incomplete compilation prefix');
  if(finals.length&&cursor===chain.length&&options.live&&!frozen&&!options.preview&&!options.precheck){
    let changed=false;
    for(const refine of finals)changed=await refine()||changed;
    signal.throwIfAborted();
    session.checkSource();
    // Same steps, final rules, recorded outputs: only the hashes are made again. Nothing is sent to the target and no step is asked again.
    if(changed){let at=base;for(const again of journal)at=again(at);}
  }
  for(const line of heldLines.values())options.onLine?.(line);
  heldLines.clear();
  for(const emit of materialize)emit();
  // One generated HTTP instruction may expand to several request rows. Keep
  // authored paths in the lock, but bind grants and receipts to the final tree.
  function reindex(rows:unknown[],base:string){
    for(const [index,row] of rows.entries()){
      if(!isMap(row))continue;
      const path=base+'['+index+']';
      const runtime=runtimeSteps.get(row);
      if(runtime)runtime.path=path;
      const assertion=preparedHttpAssertion(row);
      if(assertion)bindHttpAssertion(row,{...assertion,path});
      for(const slot of childSlots(row))reindex(slot.steps,path+'.'+slot.key);
    }
  }
  if(expandedRequests)reindex(result,'steps');
  for(const [row,{path,mode}] of runtimeSteps)options.onRuntimeStep?.(row,path,mode);
  signal.throwIfAborted();
  session.checkSource();
  if (frozen && (hasAi || previous) && previous?.steps.length !== entries.length) throw stale(name);
  // Source-only runtime controls remain readable by the original lock readers.
  const recorded=controls.filter(c=>c.mode!=='runtime'||c.provider!=='native');
  if(frozen&&!isDeepStrictEqual(previous?.controls??[],recorded))throw stale(name);
  if(frozen&&!isDeepStrictEqual(previous?.inactiveControls??[],inactiveControls))throw stale(name);
  if(seeds&&seeds.length!==seedIndex)throw Error('Frozen snapshot dropped a reviewed control');
  if (frozen && previous && !isDeepStrictEqual(previous.steps,entries)) throw stale(name);
  if (!frozen && !options.preview) {
    // Preserve the reviewed tail only if neither source nor compiled prefix changed.
    // A partial digest cannot satisfy a frozen full-run check.
    const partial = target && !target.last;
    const unchanged = partial && previous?.sourceHash===sourceHash &&
      isDeepStrictEqual(previous.dependencyHashes??{},dependencyHashes) &&
      entries.every((item,i)=>isDeepStrictEqual(previous.steps[i],item)) &&
      recorded.every((record,i)=>isDeepStrictEqual(previous.controls?.[i],record)) &&
      inactiveControls.every((record,i)=>isDeepStrictEqual(previous.inactiveControls?.[i],record));
    // A partial compile whose visited prefix is unchanged keeps the reviewed tail and its inactive twins.
    const keepTail=partial && !unchanged && previous!==undefined && entries.every((item,i)=>isDeepStrictEqual(previous.steps[i],item)) &&
      recorded.every((record,i)=>isDeepStrictEqual(previous.controls?.[i],record));
    const tail=keepTail?previous.steps.slice(entries.length):[];
    const visited=new Set(controls.map(c=>c.path));
    if(keepTail){
      recorded.push(...(previous.controls??[]).filter(c=>!visited.has(c.path)));
      inactiveControls.push(...(previous.inactiveControls??[]).filter(c=>!visited.has(c.path)));
    }
    const seen=new Set([...entries,...inactive].map(item=>item.id));
    const twins=[...inactive,...(keepTail?(previous.inactive??[]).filter(item=>!seen.has(item.id)):[])];
    if (!unchanged) session.stage(name,{
      sourceHash:partial?'partial:'+sourceHash:sourceHash,
      steps:[...entries,...tail],...(recorded.length?{controls:recorded}:{}),...(inactiveControls.length?{inactiveControls}:{}),...(twins.length?{inactive:twins}:{}),...(pinned?{dependencyHashes}:{})
    },!!options.explicit || hasAi || pinned);
  }
  if(!batch) session.commit();
  return result;
}

/** The ordered compiled HTTP requests of one scenario, each with its place in the lock. */
export function compiledRequests(file:string,scenario:string,authored:unknown[]){
  // A flat lock describes possible requests, but contains no selected execution path.
  function pathDependent(list:unknown[]):boolean{
    return list.some(row=>isMap(row)&&(
      ['if','switch','repeat','for-each','while','until','decide'].some(key=>Object.hasOwn(row,key))||
      isMap(row.waitFor)&&Object.hasOwn(row.waitFor,'ai')||
      childSlots(row).some(slot=>pathDependent(slot.steps))
    ));
  }
  if(pathDependent(authored))return [];
  const locked=readLock(lockPath(file)).lock.scenarios[scenario];
  if(!locked||locked.sourceHash.startsWith('partial:'))return [];
  const steps=locked.steps;
  return steps.flatMap((step,s)=>step.actions.flatMap((action,i)=>'request' in action
    ?[{id:step.actions.length>1?step.id+'.'+(i+1):step.id,s,i,request:action.request}]:[]));
}

/** Write reviewed response links into the lock entries they belong to and republish it. */
export function linkCompiledRequests(file:string,scenario:string,links:{s:number;i:number;extract?:Record<string,unknown>;query?:Record<string,string>}[]){
  const path=lockPath(file);
  const {lock,text}=readLock(path);
  const target=lock.scenarios[scenario];
  if(!target)throw Error(scenario+': no compiled steps to link');
  for(const {s,i,extract,query} of links){
    const step=target.steps[s];
    const action=step.actions[i];
    if(!('request' in action))throw Error(scenario+': cannot link a step that is not a request');
    step.actions=requestActions.parse(step.actions.map((a,j)=>j===i&&'request' in a?
      {request:{...a.request,...(extract&&Object.keys(extract).length>0&&{extract}),...(query&&Object.keys(query).length>0&&{query})}}:a));
  }
  publishCompilation(path,renderLock(text,lock,new Set([scenario])),lock);
}
