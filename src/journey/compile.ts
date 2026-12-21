import {deterministic,spokenDurations,durationMs} from './deterministic.js';
export {deterministic};
import {InferenceFailure} from '@maxoperf/miniperf-sdk';
import {compilationInputs} from './dependencies.js';
import type {Project} from './project.js';
import {runtimeTools} from './runtime-tools.js';
import {actions,compiledActions,scriptActions,deferredAssertion,lockedActions,entry,hashes,lockSchema,requestActions,scheduled} from './artifacts.js';
import {apiDestinations,sentenceAllow,sentenceStatus} from './api-destinations.js';
import {apiIntentRequest} from './api-intent.js';
import {redactEvidenceText} from '../evidence.js';
import type {SelectionAnswer} from './questions.js';
import {aiJson,toolSchema} from './tools.js';
import {actionSequence,compiledTwin,maxCompiledActions,runtimeAction,runtimeVerb} from './twin.js';
import type {liveDriver,LiveEvidence} from './live-compile.js';
import type {JourneyToolAccess} from './provider.js';
import {createHash, randomUUID} from 'node:crypto';
import {constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join, parse as parsePath} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {parse} from 'yaml';
import {renderLock} from './lock-writer.js';
import {z} from 'zod';

const compiler = '1.0.0';
const modes = ['auto','compiled','compile-on-run','runtime'] as const;
export interface CompileProgress {
  scenario:string;
  path:string;
  mode:typeof modes[number];
  decision:'answered'|'pinned'|'live'|'native'|'cached'|'inferring'|'generated'|'runtime';
}
export type ApiDestinations=z.infer<typeof apiDestinations>;
export interface CompileOptions {
  /** HTTP scenarios compile steps with ai.allow into requests. */
  api?:boolean;
  onRuntimeStep?:(step:object,path:string,mode:string)=>void;
  live?:ReturnType<typeof liveDriver>;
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
  evaluateRuntime?: boolean;
  /** Run the prime pass and the consent check only, and return the unresolved lines. */
  precheck?: boolean;
  onWarning?: (message:string)=>void;
  /** Tells a line's own directives apart from inherited guidance. */
  resolution?: readonly {path:string;guidance:readonly {scope:string;file?:string;text?:string}[]}[];
  /** An explicit compile records even self-contained deterministic scenarios. */
  explicit?: boolean;
  stepInputs?: Record<string,string>;
  step?: string;
  until?: string;
  changed?: boolean;
  provider?: (instruction:string,tools?:JourneyToolAccess,page?:LiveEvidence,sequence?:readonly string[],api?:ApiDestinations) => Promise<unknown[]>;
  projectTools?: unknown;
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

export {actions};
type Lock = z.infer<typeof lockSchema>;
type Entry = z.infer<typeof entry>;
const hash = (value:unknown) => 'sha256:'+createHash('sha256').update(JSON.stringify(value)).digest('hex');
// A reviewed response link (extract, query) never changes the hash its later steps are chained to.
const outputDigest=(actions:unknown,answer?:unknown)=>hash(answer?[unlinked(actions),answer]:unlinked(actions));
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
    for (const {steps:active,inactive=[]} of Object.values(lock.scenarios)) {
      const steps=[...active,...inactive];
      if (new Set(steps.map(step=>step.id)).size !== steps.length ||
          steps.some(step=>step.actions.some(unsafeType)||
            step.outputHash !== outputDigest(step.actions,step.answer)||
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

const sensitiveField=/password|passwd|passcode|passphrase|credential|secret|token|authorization|(?:api|private|access)[-_ ]?key|cookie|session[-_ ]?id|(?:^|[^a-z0-9])(?:pwd|otp|pin)(?:$|[^a-z0-9])/i;

const secretReference=/\$\{secret\.[a-zA-Z_]\w*\}/;

function namedValue(value:string){
  return secretReference.exec(value)?.[0]===value;
}

export function unsafeInput(target:string,value:string){
  return sensitiveField.test(target)&&!namedValue(value);
}

function unsafeType(step:Entry['actions'][number]){
  if(!('type' in step))return false;
  const targets='css' in step.type?[step.type.css]:step.type.locators.map(locator=>locator.value);
  return targets.some(target=>unsafeInput(target,step.type.value));
}

// Guidance that mentions a sensitive field is a closed language. Arbitrary
// English can pass a literal to a provider in too many ways to recognize them.
const secretMarker='\u0001';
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
].join('|')+String.raw`)(?=[.;,!]?(?: |$))[.;,!]?(?:(?: and then| and| then)? |$)`,'iy');

// "Basic shipping" is prose. Bearer or Basic is an auth scheme next to an auth
// or header word, or before a token that does not look like a word.
function authScheme(text:string){
  if(/\b(?:auth(?:entication|orization)?|headers?)\b\W+(?:\w+\W+){0,2}(?:bearer|basic)\b|\b(?:bearer|basic)\W+(?:\w+\W+){0,2}(?:auth(?:entication|orization)?|headers?)\b/i.test(text))return true;
  return [...text.matchAll(/\b(?:bearer|basic)\s+["']?([^\s"']+)/gi)].some(([,found])=>{
    const token=found.replace(/[.,;:!?)]+$/,'');
    return token.includes(secretMarker)||token.length>=6&&/[\d_+\/=]/.test(token)||token.length>=24||
      (token.match(/[a-z][A-Z]/g)?.length??0)>1||/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token);
  });
}

const keyFormat=/-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_\w{30,}|sk-[\w-]{25,})/i;
// Userinfo, query and fragment of absolute, network-path and relative URLs. A bare #id is a selector.
const credentialUrl=/:\/\/(?:[^\s/]*@|\S*[?#])|(?:^|[\s"'(=])(?:\/\/[^\s/]*@|[\w.~-]*\/[^\s"']*#\S)|[?#][\w.%\[\]-]+=/;
// A sensitive term inside any key, followed by a value. "secretary" is a word, not a key.
const assignment=/(?:(?:password|passwd|passcode|passphrase|pwd|credential|secret(?!ar)|token|authorization|(?:api|private|access)[-_ ]?key|cookie|session[-_ ]?id)[\w-]*|(?<![a-z0-9])(?:sid|otp|pin)(?:[_-][\w-]*)?)(?:["']?\s*[:=]|\s+is\s)[\s"']*[^\s"'\u0001]/i;

// Typed values and flow arguments are data, so the instruction grammar does not apply to them.
export function literalCredential(value:string){
  // A complete secret reference, with its auth scheme, is not a literal.
  const text=value.trim().replace(/\s+/g,' ')
    .replace(/(?:\b(?:bearer|basic) )?\$\{secret\.[a-z_]\w*\}(?![^\s"',;&])/gi,secretMarker);
  return keyFormat.test(text)||credentialUrl.test(text)||assignment.test(text)||
    /\bbearer\s+[^\s\u0001]/i.test(text)||authScheme(text.replaceAll(secretMarker,''));
}

function unsafeInstruction(text:string){
  const marked=text.replace(new RegExp(secretReference,'g'),secretMarker);
  if(!sensitiveField.test(marked)&&!authScheme(marked))return false;
  if(text.includes(secretMarker))return true;
  for(let at=0;at<marked.length;at=sensitiveSentence.lastIndex){
    sensitiveSentence.lastIndex=at;
    if(!sensitiveSentence.test(marked))return true;
  }
  return false;
}

export function assertSafePrompt(input:string, where:string) {
  // Analyze a whitespace-normalized copy of the exact joined guidance.
  const text=input.trim().replace(/\s+/g,' ');
  if (/https?:\/\/[^\s/]*@|https?:\/\/\S*[?#]/i.test(text) || unsafeInstruction(text)) {
    throw Error(where+': use a secret reference for sensitive instructions. Guidance that mentions a sensitive field accepts only '+
      'sentences such as: Fill #password with ${secret.NAME}. Type ${secret.NAME} into the password field. Click #id. '+
      'Click button "Label", Click link "Label", Click "Label", Click the "Label" button. Assert text "Saved". Wait for #id. Open https://example.test/page. '+
      'Rewrite the step and its directives in these forms. See "Instructions that mention sensitive fields" in docs/journeys.md.');
  }
}

async function infer(provider:NonNullable<CompileOptions['provider']>, input:string, signal:AbortSignal) {
  let stop!: () => void;
  const aborted = new Promise<never>((_,reject)=>{
    stop = () => reject(signal.reason);
    signal.addEventListener('abort',stop,{once:true});
  });
  try { return await Promise.race([provider(input), aborted]); }
  finally { signal.removeEventListener('abort',stop); }
}

type Form = ReadonlyMap<string,string> | 'synthetic';

// Both fixture sources produce public literals that remain in the reviewed lock.
function publicFixture(css:string,value:unknown):value is string {
  return /^#[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(css)&&
    !sensitiveField.test(css)&&
    typeof value==='string'&&value.length>0&&value.length<=8192&&!/[\p{Cc}\u2028\u2029]/u.test(value)&&
    !value.includes('${');
}

function syntheticFixture(css:string,value:string) {
  // Reject long digit sequences even when grouped with spaces or punctuation.
  if(!publicFixture(css,value)||value.length>256||!value.trim()||
      (value.match(/\p{Nd}/gu)?.length??0)>=12||
      /passphrase|credential|session|auth|(?:^|[#_-])(?:otp|pin|pwd|ssn|iban)(?:$|[-_])/i.test(css)||
      /\beyJ[\w-]+\.[\w-]+\.[\w-]+|\b(?:passwd|passphrase|credential|otp|pin|session)\s*[:=]/i.test(value))return false;
  if(/cvv|cvc|security[-_]?code/i.test(css))return value==='000';
  if(/expir|(?:^|[#_-])exp(?:$|[-_])/i.test(css))return /^(?:0[1-9]|1[0-2])\/\d{2}$/.test(value);
  if(/card(?![-_]?(?:holder|name))|(?:^|[#_-])(?:cc|pan)(?:$|[-_])/i.test(css))return /^DEMO-\d{4}$/.test(value);
  return true;
}

function authorizedForm(ai:Record<string,unknown>,mode:unknown,live:boolean,where:string,api:boolean):Form|undefined {
  const synthetic=Object.hasOwn(ai,'data');
  if(!synthetic&&!Object.hasOwn(ai,'formInputs'))return;
  const invalid=()=>Error(where+(synthetic?
    ': ai.data must be synthetic and used only for generated browser forms':
    ': ai.formInputs requires literal public values keyed by '+(api?'#name form fields for generated requests':'simple #ids for generated browser actions')));
  const allowed=['instruction','action','mode','directives','instructions',synthetic?'data':'formInputs',...(api?['allow']:[])];
  const types=Array.isArray(ai.action)?ai.action.filter(kind=>kind==='type').length:undefined;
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

function validate(output:unknown, instruction:string, where:string,form?:Form,partial?:boolean): Entry['actions'] {
  const parsed = compiledActions.safeParse(output);
  const invalid = () => Error(where+': invalid or unsafe compiled action');
  if (!parsed.success) throw invalid();
  const stated=(value:string)=>instruction.toLowerCase().split(/\s+/).includes(value)||
    spokenDurations(instruction).includes(durationMs(value));
  const generated=form==='synthetic'?new Set<string>():undefined;
  const remaining=form&&form!=='synthetic'?new Map(form):undefined;
  for (const step of parsed.data) {
    if('wait' in step && 'timeout' in step.wait){
      const timeout=step.wait.timeout;
      if(timeout!=='30s'&&!stated(timeout))throw invalid();
    }
    // Pacing is only ever what the instruction asked for.
    if('pauseFor' in step&&(!/\b(wait|pause|sleep)\b/i.test(instruction)||!stated(step.pauseFor)))throw invalid();
    if ('go' in step) {
      if (!URL.canParse(step.go) || !instruction.split(/\s+/).includes(step.go)) throw invalid();
      const url = new URL(step.go);
      if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw invalid();
    }
    const spec = Object.values(step)[0];
    const fields = typeof spec === 'string' ? [spec] : Object.values(spec).flatMap(
      field=>Array.isArray(field)?field.map(locator=>locator.value as string):[field as string]);
    for (const field of fields) {
      for (const ref of field.match(/\$\{[^}]*\}/g) ?? []) {
        if (!instruction.includes(ref)) throw invalid();
      }
    }
    if ('type' in step) {
      if(unsafeType(step))throw invalid();
      if(generated){
        if(!('css' in step.type)||generated.has(step.type.css)||!syntheticFixture(step.type.css,step.type.value)||
            literalCredential(step.type.value))throw invalid();
        generated.add(step.type.css);
      }else if(remaining){
        if(!('css' in step.type)||remaining.get(step.type.css)!==step.type.value)throw invalid();
        remaining.delete(step.type.css);
      }else if(!instruction.includes(step.type.value))throw invalid();
    }
  }
  // A round is checked with all earlier ones. Completeness is judged on the line's final list.
  if(partial)return parsed.data;
  if(generated&&!generated.size)throw Error(where+': synthetic form requires at least one type action');
  if(remaining?.size)throw Error(where+': every ai.formInputs pair must be typed exactly once');
  return parsed.data;
}

const clickVerb=/^(?:click|choose|select|tap|press|activate)\s/i;
const boundary=/[\s"'`“”‘’()\[\]{}<>]/;
const closing=/^[.,;:!?]+(?:$|[\s"'`”’)\]}>])/;

/** Whether the phrase appears as a whole delimited token or phrase. */
function quoted(text:string,phrase:string){
  for(let at=text.indexOf(phrase);at>=0;at=text.indexOf(phrase,at+1)){
    const rest=text.slice(at+phrase.length);
    if((!at||boundary.test(text[at-1]))&&(!rest||boundary.test(rest[0])||closing.test(rest)))return true;
  }
  return false;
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
  const expected=actions.flatMap(action=>'assertText' in action?[action.assertText.expected]:[]);
  const unmet=(sentence:string)=>!expected.some(value=>quoted(sentence,value));
  for(const sentence of own.flatMap(sentences).map(text=>text.replace(/^(?:[-*]|\d+[.)])\s+/,'')).filter(unmet)){
    if(/^(?:verify|assert)\b/i.test(sentence))throw Error(where+': no assertion checks "'+sentence+'"'+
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
function validateRequests(output:unknown,instruction:string,where:string,allow:ApiDestinations,form?:Form):Entry['actions'] {
  const invalid=()=>Error(where+': invalid or unsafe compiled action');
  const parsed=requestActions.safeParse(output);
  if(!parsed.success)throw invalid();
  const remaining=form&&form!=='synthetic'?new Map(form):undefined;
  let fields=0;
  const result=parsed.data.map(({request})=>{
    const {method,url,form:body}=request;
    // A sentence such as "expect 201" states the status even when the provider leaves it out.
    const status=request.status??(parsed.data.length===1?sentenceStatus(instruction):undefined);
    const target=URL.parse(url);
    let decoded:string;
    try {decoded=decodeURIComponent(url);} catch {throw invalid();}
    if(!target||!allow.origins.includes(target.origin)||target.username||target.password||url.includes('#')||
        !allow.methods.includes(method)||decoded.includes('${')||/[\x00-\x20\x7f]/.test(url)||redactEvidenceText(decoded)!==decoded||
        status!==undefined&&!instruction.split(/\D+/).includes(String(status))||
        body&&(!form||method==='GET'||method==='HEAD'))throw invalid();
    for(const [name,value] of Object.entries(body??{})){
      fields++;
      if(form==='synthetic'){
        if(!syntheticFixture('#'+name,value))throw invalid();
        assertSafePrompt(value,where);
      }else{
        if(remaining!.get(name)!==value)throw invalid();
        remaining!.delete(name);
      }
    }
    return {request:{...request,...(status!==undefined&&{status}),followRedirects:false as const}};
  });
  if(form==='synthetic'&&!fields)throw Error(where+': synthetic form requires at least one form field');
  if(remaining?.size)throw Error(where+': every ai.formInputs pair must be sent exactly once');
  return result;
}

// Only ai.allow opts an HTTP step into compilation.
function compiledDestinations(ai:Record<string,unknown>,step:Record<string,unknown>,api:boolean,where:string):ApiDestinations|undefined {
  if(ai.allow===undefined){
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

const branches = (step:Record<string,unknown>) =>
  ['steps','then','else','otherwise','do'].filter(k => Array.isArray(step[k]));

/** Match before inference so a typo cannot cause a full paid compile. */
function selection(steps:unknown[], options:CompileOptions) {
  const {step,until,changed,frozen} = options;
  if ([step!==undefined,until!==undefined,!!changed].filter(Boolean).length>1)
    throw Error('Select only one of --step, --until and --changed');
  const selector = step ?? until;
  if (selector === undefined) return;
  if (frozen) throw Error('Partial selectors cannot be used with frozen compilation');
  const matches:{path:string;ordinal:number;ai:boolean;child?:number;count?:number}[] = [];
  let ordinal=0;
  function walk(list:unknown[], parent:string) {
    for (const [index,row] of list.entries()) {
      const path=parent+'['+index+']';
      if (!isMap(row)) throw Error(path+': expected a step mapping');
      const children=branches(row);
      if (children.length) {
        for (const key of children) walk(row[key] as unknown[],path+'.'+key);
        continue;
      }
      ordinal++;
      if (selector === String(ordinal) || selector === row.id || selector === path)
        matches.push({path,ordinal,ai:Object.hasOwn(row,'ai')});
      if(isMap(row.ai)&&Array.isArray(row.ai.compiled)){
        const count=row.ai.compiled.length;
        for(const [child,item] of row.ai.compiled.entries()){
          const suffix=isMap(item)?item.id:undefined;
          if(selector===path+'.ai.compiled['+child+']'||selector===(row.id??path)+'.'+(suffix??child+1))
            matches.push({path,ordinal,ai:true,child,count});
        }
      }
    }
  }
  walk(steps,'steps');
  if (!selector.trim() || matches.length!==1 || (step!==undefined && !matches[0].ai))
    throw Error('Invalid or ambiguous step selector. Choose a unique leaf by id, path or number.');
  const match=matches[0];
  return {path:match.path,child:match.child,last:match.ordinal===ordinal&&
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

// Only annotate the disposable plan used by explain/doctor. Execution independently
// verifies each entry against its source prefix and validates the provider output.
export function explainDeferred(bundle:Project){
  const {lock}=readLock(lockPath(bundle.file));
  for(const plan of bundle.plans){
    const previous=lock.scenarios[plan.name];
    const ids=new Set(previous?.steps.filter(s=>'runtime' in s.actions[0]).map(s=>s.id));
    if(!ids.size||lock.compiler!==compiler)continue;
    const {dependencies,dependencyHashes,stepInputs}=compilationInputs(bundle,plan);
    if(previous.sourceHash!==scenarioHash(sourceBase(plan.name,undefined,dependencies,dependencyHashes),plan.steps,stepInputs))continue;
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
        for(const key of branches(step))visit(step[key] as unknown[],path+'.'+key);
      });
    }
    visit(plan.steps,'steps');
  }
}

/** Compile before resolving any user, dataset or secret values. */
export async function compileSteps(steps:unknown[], options:CompileOptions, batch?:ReturnType<typeof beginCompilation>): Promise<unknown[]> {
  return resolveCompilation(steps,options,batch);
}

// Materialize reviewed lock entries for a separate authoring snapshot only.
// Never pass this path through runtime options, including untyped SDK input.
export async function reviewedActions(steps:unknown[],options:Pick<CompileOptions,'file'|'scenario'|'signal'|'dependencyHashes'|'dependencies'|'stepInputs'|'projectTools'|'api'>){
  const pins=new Map<object,Record<string,unknown>[]>();
  const {file,scenario,signal,dependencyHashes,dependencies,stepInputs,projectTools,api}=options;
  const resolved=await resolveCompilation(steps,{file,scenario,signal,dependencyHashes,dependencies,stepInputs,projectTools,api,frozen:true,stampPolicy:true},undefined,pins);
  return {pins,resolved};
}

async function resolveCompilation(steps:unknown[], options:CompileOptions, batch?:ReturnType<typeof beginCompilation>,pins?:Map<object,Record<string,unknown>[]>): Promise<unknown[]> {
  if(options.precheck)options={...options,onProgress:undefined,onProviderActions:undefined,onRuntimeStep:undefined,onWarning:undefined};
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
  const sourceHash = scenarioHash(base,steps,options.stepInputs);
  const stale = (where:string) => Error(where+': frozen compilation lock is stale or missing. Recompile the project first.');
  if (frozen && session.locked && previous?.sourceHash !== sourceHash) throw stale(name);
  const entries: Entry[] = [];
  const trail:{path:string;id:string;instruction:string;provider?:string;actions:Entry['actions']}[]=[];
  const inactive:Entry[]=[];
  const earlierSteps=(path:string)=>trail.filter(e=>precedes(e.path,path));
  const prior = new Map([...(previous?.steps??[]),...(previous?.inactive??[])].map(item => [item.id,item]));
  const ids = new Set<string>();
  let prefix = base;
  // Replay the old fingerprint in parallel only up to the first changed
  // dependency. Every reused action still has to match the complete old
  // input and output chain. Write the new v1 hashes even for cached entries.
  let oldPrefix=previous&&affected.size&&!affected.has('')?
    sourceBase(name,options.mode,options.dependencies,oldHashes):undefined;
  function extend(value:unknown){
    prefix=hash([prefix,value]);
    if(oldPrefix)oldPrefix=hash([oldPrefix,value]);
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
  const materialize:Array<()=>void>=[];
  const known:Array<()=>Promise<void>>=[];
  const unresolved:{where:string;done:()=>boolean;consent:()=>void}[]=[];
  const selectedPaths=new Set<string>();

  async function visit(list:unknown[], parent:string): Promise<unknown[]> {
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
        const copy = {...step};
        const children = branches(step);
        append(Object.fromEntries(Object.entries(step).filter(([k])=>!children.includes(k))));
        for (const k of children) {
          append(k);
          copy[k] = await visit(step[k] as unknown[],pathId+'.'+k);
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
      chain.push(()=>{extend(step);inputHash=prefix;oldInputHash=oldPrefix;return true;});
      if(Array.isArray(ai.tools)&&ai.tools.some(t=>typeof t!=='string'))runtimeTools(ai.tools,mode);
      const allow=mode==='runtime'?undefined:compiledDestinations(ai,step,!!options.api,where);
      const form=authorizedForm(ai,mode,!!options.live,where,!!allow);
      const sequence=actionSequence(ai,mode,where);
      const script=sequence?.[0]==='scriptEval';
      if(script&&Array.isArray(ai.tools)&&ai.tools.length)throw Error(where+': a page script cannot use AI tools');
      if(allow&&options.live&&options.sharePage)
        throw Error(where+': HTTP compilation does not share response data. Remove --share-page.');
      const runtimeKind=mode==='runtime'?runtimeAction(ai,where):undefined;

      const pinnedAction=compiledTwin(runtimeKind?{...ai,action:runtimeKind}:ai,step.save,mode,where);
      const cached=prior.get(id);
      const checkIntent=(output:Entry['actions'])=>{
        if(sequence&&(sequence.length!==output.length||sequence.some((kind,i)=>!Object.hasOwn(output[i],kind))))
          throw Error(where+': expected action sequence ['+sequence.join(', ')+']');
        if(ai.action==='assert'&&output.some(action=>!('assertText' in action)))
          throw Error(where+': expected only text assertions for this generated AI check');
      }
      // A mode switch must never dispatch the old action. Keep it only for exact
      // source, prefix and dependency matches when the author restores that mode.
      if(cached&&(mode==='runtime'||pinnedAction)) inactive.push(cached);
      const directives = ai.directives ?? [];
      if (!Array.isArray(directives) || directives.some(d=>typeof d!=='string')) throw Error(where+': invalid directives');
      const guidance=[...directives,instruction].join('\n');
      if(runtimeKind||!pinnedAction)assertSafePrompt(guidance,where);
      if (runtimeKind) {
        if(stopped&&target?.child!==undefined)throw Error(where+': compiled action is inactive in runtime mode');
        const {compiled:_,...runtime}=ai;
        const active={...step,ai:{...runtime,mode,action:runtimeKind}};
        options.onRuntimeStep?.(active,pathId,runtimeKind);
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
        const grouped=pinnedAction.length>1||pinnedAction[0].id!==undefined;
        const selected=stopped&&target?.child!==undefined?pinnedAction.slice(0,target.child+1):pinnedAction;
        const children=selected.map(({action,id:child},i)=>grouped
          ?{id:id+'.'+(child??i+1),...policy,...('storeText' in action||'storeValue' in action
              ?{save:step.save,...(step.sensitive!==undefined&&{sensitive:step.sensitive})}:{}),...action}
          :{...metadata,...policy,...action});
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
      const scheduledActions=allow?undefined:scheduledCall(instruction,ai.tools,options.projectTools,where);
      if(scheduledActions&&options.live&&!options.trustTools)
        throw Error(where+': review live tool calls before enabling --trust-tools');
      const literal=allow&&!form&&(sequence?.length??1)===1?literalRequest(instruction):undefined;
      const native=allow?literal&&validateRequests(literal,instruction,where,allow):
        scheduledActions?[...scheduledActions]:script||sequence&&sequence.length>1?undefined:deterministic(instruction);
      const selected=stopped;
      const activeSteps:Action[]=[];
      let resolvedEntry:Entry|undefined;
      let generatedAction=false;
      chain.push(()=>{
        if(!resolvedEntry)return false;
        entries.push({...resolvedEntry,sourceHash:inputHash!});
        extend(resolvedEntry.outputHash);
        return true;
      });
      // Rule 2: both flags, before any browser launches. An exact click is resolved without a provider.
      const consent=(exactClick:boolean)=>{
        if(allow||script)return;
        const assertOnly=ai.action==='assert'||!!sequence?.every(kind=>kind==='assertText');
        if(assertOnly||Array.isArray(ai.tools)&&ai.tools.length){
          if(!options.allowGenerated)throw Error(where+': Review generated checks before enabling --allow-generated.');
        }else if(!(exactClick&&!form&&(!sequence||sequence.length===1&&sequence[0]==='click')&&/^click\s/i.test(instruction))&&
            !(options.sharePage&&options.allowGenerated))
          throw Error(where+': Review page sharing and generated actions before enabling --share-page and --allow-generated.');
      };
      if(!native)unresolved.push({where,done:()=>!!resolvedEntry,consent:()=>consent(true)});
      const validateResult=(output:unknown)=>{
        if(script)return validateScript(output,instruction,where);
        if(allow)return validateRequests(output,instruction,where,allow,form);
        if(mode==='auto'&&!native&&step.save===undefined&&
           Object.keys(ai).every(k=>['instruction','mode','directives','instructions'].includes(k))){
          const deferred=deferredAssertion.safeParse(output);
          if(deferred.success)return deferred.data;
        }
        return validate(output,instruction,where,form);
      };
      const reusable=()=>(pins!==undefined||mode !== 'compile-on-run') && inputHash!==undefined && cached &&
        (cached.sourceHash===inputHash||cached.sourceHash===oldInputHash);
      // True when this visit already executed the line's actions, round by round.
      const prepare=async(execute:boolean)=>{
        let executed=false;
        let compiled:Entry;
        const reuse = cached && reusable();
        if (reuse) {
          if(scheduledActions){
            if(cached.provider!=='native'||!isDeepStrictEqual(cached.actions,scheduledActions))
              throw Error(where+': modified scheduled tool call');
          }else{
            const checked=validateResult(cached.actions);
            // Replay runs the lock, so it must carry everything the check adds, such as followRedirects: false.
            if(allow&&!isDeepStrictEqual(checked,cached.actions))throw Error(where+': modified HTTP compilation lock');
          }
          if (cached.provider==='native' && !isDeepStrictEqual(cached.actions,native)) {
            throw Error(where+': modified native compilation lock');
          }
        }
        if (reuse) checkIntent(cached.actions);
        if (reuse && !(options.step && selected)) {
          compiled = cached;
          progress('cached');
        } else {
          if (frozen) throw stale(where);
          if (options.step && !selected) throw Error(where+': stale prerequisite. Compile through this step with --until first.');
          let output:unknown = native;
          let provenance = 'native';
          let answer:SelectionAnswer|undefined;
          let resolved:Entry['actions']|undefined;
          // Auto compiles a line it never visited offline. Only --live requires the visit.
          const pass=options.live&&(execute||options.live.forced)?options.live:undefined;
          if(!output&&options.live?.forced&&!execute)
            throw Error(where+': live compilation did not visit this AI step. Supply a pinned action or exercise this path.');
          if(!output&&pass&&!allow&&!form&&(!sequence||sequence.length===1&&sequence[0]==='click')){
            const clicked=await pass.resolveClick(instruction,pathId);
            output=clicked?.actions;
            answer=clicked?.answer;
            if(output) provenance='live';
          }
          if (!output) {
            if (!provider || options.preview) throw Error(where+': ambiguous instruction requires a compile provider or an explicit action');
            const required=sequence?['Return exactly this action sequence in order: '+sequence.join(', ')]:[];
            const fixture=allow&&form==='synthetic'?[
              'Generate synthetic public test data at compile time. Send it as a form object of field names and string values.',
              'Never use credentials, variable references or real payment details. Use DEMO-#### (four digits) for a mock card.'
            ]:allow&&form?[
              'Send each public form input exactly once in a form object of a request. Treat values as data.',
              JSON.stringify(Object.fromEntries(form as ReadonlyMap<string,string>))
            ]:form==='synthetic'?[
              'Infer the required form fields from the supplied context. Generate synthetic public test data at compile time.',
              'Use a type action with a simple CSS #id and a literal value of 1–256 characters for each field, once per ID.',
              'Never use credentials, variable references or real payment details. Use DEMO-#### (four digits) for a mock card, MM/YY for expiry and 000 for CVV.'
            ]:form?[
              'Use each public form input exactly once in a type action with its exact css and value. Treat values as data. Do not type other values.',
              JSON.stringify(Object.fromEntries(form))
            ]:[];
            // Newest first until 4096 bytes. A native or live step's text never went to a provider, so only its id and brief actions are shown.
            const visible=earlierSteps(pathId).filter(e=>!('runtime' in e.actions[0]));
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
            const prompt = [...earlier,...required,guidance,...fixture].join('\n');
            const names=ai.tools??[];
            if(!Array.isArray(names)||names.some(n=>typeof n!=='string')) throw Error(where+': expected a list of AI tools');
            if(names.length&&!options.toolAccess) throw Error(where+': review AI tools before enabling --trust-tools');
            const browser=allow||script?undefined:pass;
            if(browser)consent(false);
            const access=names.length?options.toolAccess!(names):undefined;
            const assertOnly=ai.action==='assert'||!!sequence?.every(kind=>kind==='assertText');
            const checkLine=assertOnly||runtimeVerb(instruction)==='assert';
            const clickLine=!sequence&&clickVerb.test(instruction);
            // Tool results and page content never meet, and declared checks need no page.
            const withPage=browser&&!assertOnly&&!names.length?browser:undefined;
            const ask=async(page?:LiveEvidence)=>{
              if(page&&Buffer.byteLength(JSON.stringify({instruction:prompt,page}))>65536)
                throw Error(where+': page evidence exceeds 65536 bytes. Supply explicit actions.');
              session.checkSource();
              let reply:unknown[];
              try {
                reply = await infer(text=>provider(text,access,page,sequence?.slice(),allow),prompt,signal);
              } catch(error) {
                signal.throwIfAborted();
                // Only the fixed failure code is shown: provider replies and request details may hold secrets.
                const code=error instanceof InferenceFailure?error.code:
                  error instanceof TypeError&&error.message==='fetch failed'?'unreachable':undefined;
                throw Error(where+': compile provider failed'+(code?' ('+code+')':''));
              }
              signal.throwIfAborted();
              session.checkSource();
              return reply;
            };
            const empty=()=>Error(where+': compile provider returned no actions'+(withPage?'':
              '. Add explicit selectors to the line, or use --allow-generated --share-page so compile can read them from the page.'));
            provenance = options.providerId ?? 'provider';
            if (!provenance.trim() || ['native','live'].includes(provenance)) throw Error(where+': invalid compile provider identity');
            const entryFor=options.resolution?.find(item=>item.path===pathId);
            const ownDirectives=entryFor?entryFor.guidance.filter(item=>(item.scope==='step'||item.scope==='ai')&&item.file===undefined)
              .map(item=>item.text!):directives as string[];
            const verify=(list:Entry['actions'])=>checkVerification(list,[instruction,...ownDirectives],
              (directives as string[]).filter(text=>!ownDirectives.includes(text)),clickLine,where,options.onWarning);
            if(options.live&&!allow&&!script&&!assertOnly&&!names.length&&!withPage&&options.sharePage&&options.allowGenerated)options.onWarning?.(where+': compiled without page evidence');
            progress('inferring');
            if(withPage&&!sequence&&!clickLine){
              const done:Entry['actions'][number][]=[];
              const invalid=()=>Error(where+': compile provider failed (invalid_response)');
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
                if(round===1&&!more&&deferredAssertion.safeParse(fresh).success){
                  done.push(...validateResult(fresh) as typeof done);
                  break;
                }
                // The whole list so far is validated before any of this reply runs.
                const next=validate([...done,...fresh],instruction,where,form,true).slice(done.length);
                checkReply(next,page,guidance,checkLine,where);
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
              checkIntent(resolved);
              verify(resolved);
            }else{
              const page=await withPage?.evidence();
              output=await ask(page);
              if(!allow&&!script&&Array.isArray(output)&&!output.length)throw empty();
              resolved=validateResult(output);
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
          resolved ??= scheduledActions?lockedActions.parse(scheduledActions):validateResult(output);
          checkIntent(resolved);
          progress(answer?'answered':provenance==='native'?'native':provenance==='live'?'live':'generated');
          compiled = {id,sourceHash:inputHash??'',outputHash:outputDigest(resolved,answer),provider:provenance,actions:resolved,...(answer?{answer}:{})};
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
        if('runtime' in compiled.actions[0]){
          const active={...step,ai:{...ai,mode:'runtime',action:'assert'}};
          options.onRuntimeStep?.(active,pathId,'assert');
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
        trail.push({path:pathId,id,instruction,provider:compiled.provider,actions:compiled.actions});
        const reviewed=pins?[] as Record<string,unknown>[]:undefined;
        for (const [i,action] of compiled.actions.entries()) {
          const identity=compiled.actions.length>1?{...(allow&&metadata),id:id+'.'+(i+1)}:metadata;
          const active=compiled.answer&&'click' in action?{click:{...action.click,elementId:compiled.answer.optionId}}:action;
          // A frozen copy replaces a compiled HTTP step with these request steps, so keep their identity.
          reviewed?.push(allow?{...identity,...active}:active);
          // Only browser pins replay as stamped actions: HTTP requests and scheduled calls replay without the stamp.
          activeSteps.push({...identity,...(options.stampPolicy&&!allow&&!('call' in action)&&policy),...active});
        }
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
      if(options.live||options.precheck)known.push(async()=>{
        advance();
        if((reusable()&&!(options.step&&selected))||native)await dispatch(false);
      });
      // Requests stay in the step list so a following runtime step can read the last response.
      materialize.push(()=>allow?result.push(...activeSteps):result.push(activeSteps.length>1?group(activeSteps):activeSteps[0]));
    }
    return result;
  }

  const result = await visit(steps,'steps');
  const live=options.live,lined=new Set<string>();
  // Live compilation visits a job twice. Plugins see each line once.
  async function line(path:string,work:()=>Promise<void>){
    if(!options.pluginHooks||lined.has(path))return work();
    lined.add(path);
    await options.pluginHooks.around('Line',signal,work);
  }
  if(live||options.precheck){
    // Validate the reusable prefix in source order before a later branch runs first.
    // Never ask a provider or dispatch a browser action during this pass.
    for(const prime of known){signal.throwIfAborted();await prime();}
  }
  const open=unresolved.filter(line=>!line.done());
  if(live)for(const line of open)line.consent();
  if(options.precheck)return open.map(line=>line.where);
  // Without --live the browser runs only for a line that still needs it.
  if(live&&(live.forced||open.length)){
    await live.traverse(async(path,step)=>{
      if(target&&!selectedPaths.has(path))throw Error('Live compilation did not reach '+target.path+' before leaving the selected range.');
      session.checkSource();
      const job=jobs.get(path);
      if(job)await line(path,()=>job(true));
      else if(step.ai!==undefined)throw Error(path+': live prerequisite was outside the selected source range');
      else await live.execute(step,path);
    },target?.path);
  }
  for(const [path,job] of jobs){
    signal.throwIfAborted();
    await line(path,()=>job(false));
  }
  advance();
  if(cursor!==chain.length)throw Error('Incomplete compilation prefix');
  for(const emit of materialize)emit();
  signal.throwIfAborted();
  session.checkSource();
  if (frozen && (hasAi || previous) && previous?.steps.length !== entries.length) throw stale(name);
  if (pins && previous && !isDeepStrictEqual(previous.steps,entries)) throw stale(name);
  if (!frozen && !options.preview) {
    // Preserve the reviewed tail only if neither source nor compiled prefix changed.
    // A partial digest cannot satisfy a frozen full-run check.
    const partial = target && !target.last;
    const unchanged = partial && previous?.sourceHash===sourceHash &&
      isDeepStrictEqual(previous.dependencyHashes??{},dependencyHashes) &&
      entries.every((item,i)=>isDeepStrictEqual(previous.steps[i],item));
    // A partial compile whose visited prefix is unchanged keeps the reviewed tail and its inactive twins.
    const keepTail=partial && !unchanged && previous!==undefined && entries.every((item,i)=>isDeepStrictEqual(previous.steps[i],item));
    const tail=keepTail?previous.steps.slice(entries.length):[];
    const seen=new Set([...entries,...inactive].map(item=>item.id));
    const twins=[...inactive,...(keepTail?(previous.inactive??[]).filter(item=>!seen.has(item.id)):[])];
    if (!unchanged) session.stage(name,{
      sourceHash:partial?'partial:'+sourceHash:sourceHash,
      steps:[...entries,...tail],...(twins.length?{inactive:twins}:{}),...(pinned?{dependencyHashes}:{})
    },!!options.explicit || hasAi || pinned);
  }
  if(!batch) session.commit();
  return result;
}

/** The ordered compiled HTTP requests of one scenario, each with its place in the lock. */
export function compiledRequests(file:string,scenario:string){
  const steps=readLock(lockPath(file)).lock.scenarios[scenario]?.steps??[];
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
