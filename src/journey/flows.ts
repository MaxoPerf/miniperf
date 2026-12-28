import {runtimeSequence} from './runtime-sequence.js';
import {certainFlowCall,normalizePromptStep,runtimeVerb} from './prompt-source.js';
import {runtimeTools} from './runtime-tools.js';
import {apiAllow,apiDestinations} from './api-destinations.js';
import {expandShortForms,normalizeFlowKeys,YamlKeyConflict} from './yaml-keys.js';
import {InvalidGuidance,ActionConflict,checkSourceActions} from './source-actions.js';
import {actionSequence,compiledTwin,twinTarget,runtimeAction,InvalidRuntimeAction,InvalidActionSequence} from './twin.js';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, posix, relative, resolve, sep } from 'node:path';
import {LineCounter,parseDocument,visit,isScalar} from 'yaml';

type Fields = Record<string, unknown>;
export interface FlowPin { sha256: string; content: string }
type Scope='workspace'|'project'|'scenario'|'flow'|'call'|'step'|'ai'|'temporary';
type Guidance={scope:Scope;text:string;file?:string;index:number};
export type HealConfig={maxAttempts:number;confidence:number;reviewDiff:boolean};
export const healDefaults:HealConfig={maxAttempts:1,confidence:0.8,reviewDiff:true};
type Mode={mode:string;modeSource:Scope|'default'|'lock';aiFallback?:boolean;heal?:HealConfig|'forbidden'};
// ai_fallback and heal ride the same override chain as mode: the nearest scope that sets one wins.
function healOf(value:unknown,scope:Scope):HealConfig|'forbidden'{
  if(value==='forbidden')return value;
  const h=value as Record<string,unknown>;
  const keys=['max_attempts','confidence','review_diff'];
  if(h&&typeof h==='object'&&!Array.isArray(h)&&Object.keys(h).every(k=>keys.includes(k))
    &&(h.max_attempts===undefined||Number.isInteger(h.max_attempts)&&(h.max_attempts as number)>=1)
    &&(h.confidence===undefined||typeof h.confidence==='number'&&h.confidence>=0&&h.confidence<=1)
    &&(h.review_diff===undefined||typeof h.review_diff==='boolean'))
    return {maxAttempts:(h.max_attempts as number)??healDefaults.maxAttempts,confidence:(h.confidence as number)??healDefaults.confidence,
      reviewDiff:(h.review_diff as boolean)??healDefaults.reviewDiff};
  throw Error('Invalid heal in '+scope+": use 'forbidden' or {max_attempts>=1, confidence 0..1, review_diff}");
}
// Only a well-formed list is shown. Execution rejects anything else.
function reviewedDestinations(value:unknown){
  const allow=apiDestinations.extend({calls:apiAllow.shape.calls.optional()}).safeParse(value);
  return allow.success?{allow:allow.data}:{};
}
export type Resolution={allow?:ReturnType<typeof reviewedDestinations>['allow'];compiled?:'active'|'inactive';path:string;source:FlowSource;id?:string;guidance:Guidance[]}&Mode;
export type Directive=string|{file:string};
type Layer={instructions?:string[];directives?:Directive[];mode?:string};
export interface FlowOptions {
  nativeApi?: boolean;
  nativeRuntimeRequests?: boolean;
  workspace?:Layer;
  scenario?:Layer;
  /** External Git, package and workspace references must already be pinned or cached (see flow-sources.ts). */
  pins?: Record<string, FlowPin>;
  /** Offline source consulted before disk while reviewing. Never used with a snapshot. */
  read?: (key:string)=>string|undefined;
  frozen?: boolean;
  pages?: Record<string,string>;
  instructions?: string[];
  directives?: Directive[];
  temporary?: string[];
  mode?: string;
}
export interface FlowSource { file: string; path: string; calls: string[] }
// Retain the call site for each expansion without adding private bookkeeping to explanations.
const callSites=new WeakMap<string[],{parent:string[];path:string}>();
export function flowCallSite(stack:string[]){return callSites.get(stack);}
export function frozenReference(root:string){return dependencyReader(root,{}).reference;}

const record = (value:unknown):value is Fields => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (obj:Fields,key:string) => Object.hasOwn(obj,key) ? obj[key] : undefined;
const identifier = /^[A-Za-z_]\w*$/;
const limit = 1024 * 1024;

function strings(value:unknown, label:string):string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(s => typeof s === 'string' && s.trim())) {
    throw Error(`${label} must be a list of non-empty strings`);
  }
  return value;
}

function splitUse(text:string){
  const match=/^\s*use\s+(.+?)\s*$/i.exec(text);
  if(!match)return;
  // "with" can be part of a name or an argument. Split immediately before
  // the first assignment and never normalize the author's argument bytes.
  const body=match[1];
  const delimiter=/\swith\s+(?=[A-Za-z_]\w*\s*=)/i.exec(body);
  return delimiter?{use:body.slice(0,delimiter.index).trim(),input:body.slice(delimiter.index+delimiter[0].length)}:{use:body};
}

// The MaxoPerf rule for its own lines: a quoted value is literal text, with no escapes.
function literalArguments(input:string):Fields {
  const parts=[''];
  let quoted=false;
  for(const c of input){
    if(c==='"')quoted=!quoted;
    if(c===','&&!quoted)parts.push('');
    else parts[parts.length-1]+=c;
  }
  if(quoted)throw Error('Invalid quoted Use argument');
  const args:Fields=Object.create(null);
  for(const part of parts){
    const m=/^\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/s.exec(part);
    if(!m||Object.hasOwn(args,m[1]))throw Error('Invalid or duplicate Use argument');
    const [,name,raw]=m;
    const ref=/^(secret|var):([^\s,"]+)$/.exec(raw);
    const literal=/^"(.*)"$/s.exec(raw);
    if(literal)args[name]=literal[1];
    else if(ref)args[name]='${'+(ref[1]==='secret'?'secret.':'')+ref[2]+'}';
    else if(raw&&!raw.includes('"'))args[name]=raw;
    else throw Error('Invalid quoted Use argument');
  }
  return args;
}

/** `literal` reads an imported MaxoPerf line. MiniPerf YAML keeps JSON escapes in quotes. */
export function readUse(text:string,literal=false):Fields | undefined {
  const call=splitUse(text);
  if(!call)return;
  const {use,input}=call;
  if(input===undefined)return {use};
  if(literal)return {use,with:literalArguments(input)};
  const args:Fields = Object.create(null);
  const arg = /\s*([A-Za-z_]\w*)\s*=\s*("(?:[^"\\]|\\.)*"|[^",]+?)\s*(,|$)/gy;
  do {
    const m = arg.exec(input);
    if (!m || Object.hasOwn(args,m[1])) throw Error('Invalid or duplicate Use argument');
    const raw = m[2];
    const ref = /^(secret|var):([^\s,]+)$/.exec(raw);
    if (!raw.trim()) throw Error('Empty Use argument');
    try {args[m[1]] = ref ? '${'+(ref[1]==='secret'?'secret.':'')+ref[2]+'}' : raw.startsWith('"') ? JSON.parse(raw) : raw;}
    catch {throw Error('Invalid quoted Use argument');}
    if (!m[3]) break;
  } while (true);
  return {use,with:args};
}

export function aliases(flow:Fields, save:unknown):Record<string,string> {
  const outputs = strings(flow.outputs,'outputs');
  if (save===undefined) return {};
  if (!outputs.length) throw Error('Cannot save a flow without declared outputs');
  const mapping = typeof save==='string' && outputs.length===1 ? {[outputs[0]]:save} : save;
  if (!record(mapping)) throw Error('Expected save mapping for flow outputs');
  for (const [name,value] of Object.entries(mapping)) {
    if (!outputs.includes(name)) throw Error('Unknown output '+name);
    if (!identifier.test(name) || typeof value!=='string' || !identifier.test(value)) throw Error('Invalid output alias');
  }
  const names=outputs.map(name=>Object.hasOwn(mapping,name)?mapping[name]:name);
  if (new Set(names).size!==names.length) throw Error('Duplicate output alias');
  return mapping as Record<string,string>;
}

// Visit authored destinations only. A payload or tool argument named "save"
// or "extract" is ordinary data and must never rename a flow variable.
function destinations(steps:unknown, outputs?:Record<string,string>) {
  const writes=new Set<string>();
  function rename(name:string) {
    writes.add(name);
    return outputs&&Object.hasOwn(outputs,name)?outputs[name]:name;
  }
  function visit(list:unknown) {
    if (!Array.isArray(list)) return;
    for (const step of list) {
      if (!record(step)) continue;
      if (typeof step.save==='string') {
        const name=rename(step.save);
        if(outputs) step.save=name;
      } else if ('use' in step && record(step.save)) {
        for(const [key,value] of Object.entries(step.save)) if(typeof value==='string') {
          const name=rename(value);
          if(outputs) step.save[key]=name;
        }
      }
      for(const request of [step.request,step.websocket,step.grpc]) if(record(request)) {
        const assigned=new Set<string>();
        for(const field of ['extract','extract-jsonpath','extract-regexp','extract-xpath','extract-css-jquery']) {
          const selectors=request[field];
          if (!record(selectors)) continue;
          const entries=Object.entries(selectors).map(([name,value])=>{
            const target=rename(name);
            if(assigned.has(target)) throw Error('Duplicate HTTP extraction name');
            assigned.add(target);
            return [target,value];
          });
          if(outputs) request[field]=Object.fromEntries(entries);
        }
      }
      for(const field of ['steps','then','else','do']) visit(step[field]);
      if(record(step.cases)) for(const body of Object.values(step.cases)) visit(body);
    }
  }
  visit(steps);
  return writes;
}

// `flow.` names belong to one call. Rename the authored source before binding, so
// a caller's argument keeps pointing at the caller. A loop repeats the same call.
type Scoped=()=>string;
const scopedText=(text:string,scope:Scoped)=>text.replace(/(?<!\$)\$\{flow\./g,()=>'${'+scope());
function templates(value:unknown,scope:Scoped):unknown{
  if(typeof value==='string')return scopedText(value,scope);
  if(Array.isArray(value))return value.map(item=>templates(item,scope));
  return record(value)?Object.fromEntries(Object.entries(value).map(([key,item])=>[key,templates(item,scope)])):value;
}

function localizeFlow(steps:unknown,scope:Scoped):unknown {
  const own=(name:string)=>name.startsWith('flow.')?scope()+name.slice(5):name;
  // Conditions also name variables without ${}. Quoted text stays literal, and
  // ${} references were already renamed with the rest of the templates.
  const condition=(value:unknown):unknown=>{
    if(record(value)&&typeof value.expression==='string')return {...value,expression:condition(value.expression)};
    if(typeof value!=='string')return value;
    return value.replace(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\$\{[^{}]*\})|(?<![\w.])flow\./g,(_,kept)=>kept??scope());
  };
  const saved=(spec:unknown)=>record(spec)&&typeof spec.save==='string'?{...spec,save:own(spec.save)}:spec;
  const visit=(list:unknown):unknown=>Array.isArray(list)?list.map(item=>{
    if(!record(item))return item;
    const step:Fields={...item};
    if(typeof step.save==='string')step.save=own(step.save);
    if(record(step.hooks))step.hooks=Object.fromEntries(Object.entries(step.hooks)
      .map(([event,calls])=>[event,Array.isArray(calls)?calls.map(saved):calls]));
    for(const key of ['if','assert'])if(Object.hasOwn(step,key))step[key]=condition(step[key]);
    for(const key of ['request','websocket','grpc']){
      const request=step[key];
      if(!record(request))continue;
      step[key]=Object.fromEntries(Object.entries(request).map(([field,selectors])=>[field,
        /^extract/.test(field)&&record(selectors)
          ?Object.fromEntries(Object.entries(selectors).map(([name,selector])=>[own(name),selector]))
          :selectors]));
    }
    for(const key of ['steps','then','else','do'])if(Array.isArray(step[key]))step[key]=visit(step[key]);
    if(record(step.cases)) step.cases=Object.fromEntries(Object.entries(step.cases).map(([key,body])=>[key,visit(body)]));
    return step;
  }):list;
  return visit(templates(steps,scope));
}

function bind(value:unknown, read:(name:string)=>unknown, outputs:Record<string,string>, charge?:(value:string)=>void):unknown {
  if (typeof value === 'string') {
    const whole = /^\$\{([A-Za-z_]\w*)\}$/.exec(value);
    const bound=whole ? read(whole[1]) : undefined;
    if (bound!==undefined) {
      charge?.(typeof bound==='string'?bound:JSON.stringify(bound));
      return bound;
    }
    charge?.(value);
    return value.replace(/(?<!\$)\$\{([A-Za-z_]\w*)(\.[^{}]+)?\}/g,(match,key,suffix)=>{
      const arg=suffix ? undefined : read(key);
      if (arg===undefined) return Object.hasOwn(outputs,key) ? '${'+outputs[key]+(suffix??'')+'}' : match;
      if (typeof arg==='object') throw Error(`Cannot interpolate structured parameter ${key}`);
      charge?.(String(arg));
      return String(arg);
    });
  }
  if (Array.isArray(value)) return value.map(v=>bind(v,read,outputs,charge));
  if (record(value)) return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,bind(v,read,outputs,charge)]));
  return value;
}

// Bind inline text normally, but never let a caller turn a parameter into
// a local file read. Only visit step scopes, leaving HTTP/tool data alone.
function checkDirectivePaths(authored:unknown,bound:unknown){
  if(!Array.isArray(bound))return;
  for(const [i,step] of bound.entries()){
    const source=Array.isArray(authored)?authored[i]:undefined;
    const call=(value:unknown)=>typeof value==='string'?splitUse(value)?.use:undefined;
    if(typeof step==='string'&&call(step)!==call(source)){
      if(certainFlowCall(step)||certainFlowCall(String(source)))throw Error('Flow paths must be literal');
      // A sentence that a parameter completed stays text. As a mapping it never becomes a call.
      bound[i]={ai:{instruction:step}};
    }
    if(!record(step))continue;
    if(step.decide!==undefined&&typeof step.save==='string'&&/^flow\._\d+(?:\.|$)/.test(step.save)&&step.save!==source?.save)
      throw Error('Generated flow destinations cannot be supplied as parameters');
    if(step.use!==source?.use||call(step.ai)!==call(source?.ai))throw Error('Flow paths must be literal');
    for(const [before,after] of [[source,step],[source?.ai,step.ai]]){
      if(!record(after))continue;
      if(Array.isArray(after.instructions)&&after.instructions.some((item,j)=>item!==before?.instructions?.[j]))
        throw Error('Instruction file paths must be literal');
      if(!Array.isArray(after.directives))continue;
      for(const [j,item] of after.directives.entries()){
        if(record(item)&&typeof item.file==='string'&&before?.directives?.[j]?.file!==item.file)
          throw Error('Directive file paths must be literal');
      }
    }
    for(const key of ['steps','then','else','do'])checkDirectivePaths(source?.[key],step[key]);
    if(record(step.cases)) for(const [key,body] of Object.entries(step.cases)) checkDirectivePaths(source?.cases?.[key],body);
  }
}

// A caller supplies reads until a step writes that name. After only a possible
// write, the fallback must be the same runtime variable so either path works.
type Writes=Map<string,'definite'|'possible'>;
export function bindFlow(flow:Fields, inputs:unknown, outputs:Record<string,string>, charge?:(value:string)=>void) {
  if (!record(inputs)) throw Error('with must be a parameter mapping');
  const declarations = flow.parameters ?? {};
  if (!record(declarations)) throw Error('parameters must be a mapping');
  const args:Fields=Object.create(null);
  const parameter=(name:string,spec:unknown)=>{
    const type = record(spec) ? spec.type : spec;
    if (!identifier.test(name) || !['inferred','string','number','boolean','secret'].includes(String(type))) {
      throw Error(`Invalid parameter declaration ${name}`);
    }
    const value = Object.hasOwn(inputs,name) ? inputs[name] : record(spec) ? spec.default : undefined;
    if (value === undefined) throw Error(`Missing parameter ${name}`);
    const secret = typeof value==='string' && /^\$\{secret\.[^{}\s]+\}$/.test(value);
    const ref = typeof value==='string' && /^\$\{[^{}\s]+\}$/.test(value);
    if (type !== 'inferred' && (type==='secret' ? !secret : secret || (!ref && typeof value!==type))) {
      throw Error(`Invalid parameter ${name}, expected ${type}`);
    }
    args[name]=value;
  }
  for(const [name,spec] of Object.entries(declarations)) parameter(name,spec);

  function sequence(items:unknown[],writes:Writes):unknown[] {
    function read(name:string) {
      if(writes.get(name)==='definite') return undefined;
      if(!Object.hasOwn(args,name)) parameter(name,'inferred');
      if(writes.has(name)){
        const ref='${'+(own(outputs,name)??name)+'}';
        if(args[name]!==ref) throw Error(`Conditional write to ${name}: initialize and pass ${ref} as the fallback`);
      }
      return args[name];
    }
    return items.map(item=>{
      if(!record(item)) return bind(item,read,outputs,charge);
      const head={...item};
      for(const field of ['steps','do','then','else']) if(Array.isArray(item[field])) head[field]=undefined;
      if(record(item.cases))head.cases=undefined;
      const saved=destinations([head],outputs);
      const result=bind(head,read,outputs,charge) as Fields;
      for(const name of saved) writes.set(name,'definite');
      if(Array.isArray(item.then)||Array.isArray(item.else)){
        const yes=new Map(writes),no=new Map(writes);
        if(Array.isArray(item.then)) result.then=sequence(item.then,yes);
        if(Array.isArray(item.else)) result.else=sequence(item.else,no);
        for(const name of new Set([...yes.keys(),...no.keys()]))
          writes.set(name,yes.get(name)==='definite'&&no.get(name)==='definite'?'definite':'possible');
      }
      if(record(item.cases)){
        const arms=Object.entries(item.cases).map(([key,body])=>{
          const arm=new Map(writes);
          return {key,body:Array.isArray(body)?sequence(body,arm):body,arm};
        });
        result.cases=Object.fromEntries(arms.map(({key,body})=>[key,body]));
        for(const name of new Set(arms.flatMap(({arm})=>[...arm.keys()])))
          writes.set(name,arms.every(({arm})=>arm.get(name)==='definite')?'definite':'possible');
      }
      for(const field of ['steps','do']){
        const body=item[field];
        if(!Array.isArray(body)) continue;
        if(item.repeat===undefined && item['for-each']===undefined && item.while===undefined){
          result[field]=sequence(body,writes);
          continue;
        }
        const each=result['for-each'];
        const count=Array.isArray(each)?each.length:typeof result.repeat==='number'?result.repeat:undefined;
        const inner=new Map(writes);
        // Later iterations can read an earlier iteration's result.
        if(count===undefined||count>1)
          for(const name of destinations(body)) if(!inner.has(name)) inner.set(name,'possible');
        const temporary=[result.index,each!==undefined?result.as??'item':undefined];
        for(const name of temporary) if(typeof name==='string') inner.set(name,'definite');
        if(record(result.counter)&&typeof result.counter.name==='string') inner.set(result.counter.name,'definite');
        result[field]=sequence(body,inner);
        if(count!==0) for(const [name,status] of inner){
          if(!temporary.includes(name)&&writes.get(name)!=='definite')
            writes.set(name,count===undefined?'possible':status);
        }
      }
      return result;
    });
  }
  const steps=sequence(structuredClone(flow.steps) as unknown[],new Map());
  for(const name of Object.keys(inputs)) if(!Object.hasOwn(args,name)) throw Error(`Unknown parameter ${name}`);
  return steps;
}

function dependencyReader(root:string,options:FlowOptions){
  const base = realpathSync(root);
  const pins:Record<string,FlowPin> = Object.create(null);
  const otherFiles=new Set<string>();
  const documents = new Map<string,Fields>();
  const local = (path:string) => {
    const key = relative(base,path);
    if (isAbsolute(key) || key==='..' || key.startsWith('..'+sep)) throw Error('Dependency outside project');
    return key.split(sep).join('/');
  };
  const scheme=/^[a-z][a-z0-9+.-]*:/i;
  let bytes=0;
  function reference(ref:string, parent:string, kind:'flow'|'page'|'instruction') {
    if (typeof ref!=='string' || !ref.trim() || ref.includes('${')) throw Error(`Invalid ${kind} reference`);
    const named = kind==='flow' && /^[\w -]+$/.test(ref);
    if(scheme.test(ref))return {key:ref,external:true};
    const path = named ? 'flows/'+ref+'.yaml' : ref;
    const rooted=path.startsWith('flows/');
    // An acquired source owns its nested paths. Keep the exact authority
    // (including revision and case) and never probe the host filesystem.
    if(scheme.test(parent)){
      const source=/^([a-z][a-z0-9+.-]*:\/\/[^/]+)\/(.*)$/i.exec(parent);
      if(!source)throw Error('Use an explicit pinned reference inside '+parent);
      const child=posix.join(rooted?'':posix.dirname(source[2]),path);
      if(path.startsWith('/')||path.includes('\\')||child==='..'||child.startsWith('../'))
        throw Error('Dependency outside pinned source');
      return {key:source[1]+'/'+child,external:true};
    }
    const directory = rooted ? base : resolve(base,dirname(parent));
    return {key:local(resolve(directory,path)),external:false};
  }
  function load(ref:string, parent:string, kind:'flow'|'page'|'instruction') {
    const {key,external}=reference(ref,parent,kind);
    if(kind!=='page')otherFiles.add(key);
    if (pins[key]) return key;
    const pinned = options.pins && Object.hasOwn(options.pins,key) ? options.pins[key] : undefined;
    const present=<T>(read:()=>T)=>{
      try{return read();}
      catch(error){throw (error as NodeJS.ErrnoException).code==='ENOENT'?Error(`Missing file ${key}. Create it or change the step that uses it`):error;}
    };
    let content=pinned?pinned.content:present(()=>options.read?.(key));
    if (content===undefined) {
      if (options.frozen || external) throw Error(`Missing immutable pin for ${key}`);
      const file = present(()=>realpathSync(resolve(base,key)));
      if(local(file)!==key) throw Error('Dependency symlinks are not permitted');
      const stats = statSync(file);
      if (!stats.isFile() || stats.size>limit) throw Error(`Invalid or oversized dependency ${key}`);
      content = readFileSync(file,'utf8');
    }
    if (typeof content!=='string' || Buffer.byteLength(content)>limit) throw Error(`Invalid dependency ${key}`);
    bytes+=Buffer.byteLength(content);
    if(bytes>8*limit||Object.keys(pins).length>=128) throw Error('Dependency limit exceeded');
    const sha256 = createHash('sha256').update(content).digest('hex');
    if (pinned && pinned.sha256!==sha256) throw Error(`Invalid digest for ${key}`);
    pins[key]={sha256,content};
    return key;
  }
  function document(key:string,kind:'flow'|'page') {
    const cacheKey=kind+':'+key;
    const cached=documents.get(cacheKey);
    if (cached) return cached;
    const lines=new LineCounter();
    const doc = parseDocument(pins[key].content,{prettyErrors:false,lineCounter:lines});
    const issue=doc.errors[0]??doc.warnings[0];
    if(issue){const {line,col}=lines.linePos(issue.pos[0]);throw Error(key+':'+line+':'+col+' Invalid YAML in '+key+' ('+issue.code+')');}
    if(options.nativeApi)visit(doc,{Pair(_,pair){
      if(!isScalar(pair.key)||typeof pair.key.value!=='string')throw Error('API plan requires string mapping keys');
    }});
    if(kind==='flow')checkSourceActions(doc,key,lines);
    const data:unknown = normalizeFlowKeys(doc.toJS({maxAliasCount:0}));
    expandShortForms(data);
    if (!record(data)) throw Error(`Expected mapping in ${key}`);
    if(options.nativeApi&&kind==='flow'){
      const supported=['description','steps','parameters','outputs','mode','directives','instructions'];
      if(Object.keys(data).some(field=>!supported.includes(field)))throw Error('Unsupported native API flow field in '+key);
    }
    documents.set(cacheKey,data);
    return data;
  }
  return {base,pins,otherFiles,load,document,reference};
}

export function pageStamp(locator:Fields){
  return createHash('sha256').update(JSON.stringify(Object.entries(locator).sort(([a],[b])=>a<b?-1:a>b?1:0))).digest('hex');
}

// Review only. Reading unused bindings here must not add them to the scenario's lock.
export function reviewMaps(root:string,pages:unknown,pins:Record<string,FlowPin>,frozen:boolean){
  if(pages===undefined)return [];
  if(!record(pages)||Object.keys(pages).length>128)throw Error('Expected at most 128 page maps for review');
  const {load,document,reference}=dependencyReader(root,{pins,frozen});
  const result=[];
  for(const [name,ref] of Object.entries(pages)){
    if(typeof ref!=='string')throw Error('Expected page map path');
    // A snapshot only contains the files the scenario actually used.
    const {key,external}=reference(ref,'','page');
    if((frozen||external)&&!Object.hasOwn(pins,key))continue;
    const map=document(load(ref,'','page'),'page');
    const {match,elements}=map;
    if(!record(match)||!record(elements)||typeof match.url!=='string'||match.url.length>2048)continue;
    const title=match.title??'';
    if(typeof title!=='string'||title.length>300)continue;
    result.push({name,url:match.url,title,elements});
  }
  return result;
}

export function resolveFlows(steps:unknown[], root:string, options:FlowOptions = {}) {
  const {base,pins,otherFiles,load,document,reference}=dependencyReader(root,options);
  const sources:Record<string,FlowSource> = Object.create(null);
  const resolution:Resolution[]=[];
  // Bound allocation before interpolation or repeated file guidance can grow
  // a small project into a large intermediate string.
  let remaining=16*1024*1024;
  const charge=options.nativeApi?(value:string)=>{
    remaining-=Buffer.byteLength(value);
    if(remaining<0)throw Error('Native API flow expansion exceeds 16 MiB');
  }:undefined;
  const pageUses:{file:string;target:string;path:string;stamp:string}[]=[];
  // Inline text inside a flow is already renamed. Guidance files are read here.
  function guidance(value:Layer|Fields,file:string,scope:Scope,local?:Scoped):Guidance[]{
    const files=strings(value.instructions,'instructions');
    const entries=value.directives===undefined?[]:value.directives;
    if(!Array.isArray(entries))throw Error('directives must be a list');
    function fromFile(ref:string,index:number){
      const path=load(ref,file,'instruction');
      const text=pins[path].content.trim();
      return {scope,file:path,index,text:local?scopedText(text,local):text};
    }
    return [...files.map(fromFile),...entries.map((item,index)=>{
      if(typeof item==='string' && item.trim())return {scope,index,text:item};
      if(record(item)&&Object.keys(item).length===1&&Object.hasOwn(item,'file')&&typeof item.file==='string')
        return fromFile(item.file,index);
      throw Error('directives must contain non-empty strings or {file: path}');
    })];
  }
  function choose(parent:Mode|undefined,mode:unknown,scope:Scope,policy?:Fields):Mode|undefined{
    let next=parent;
    if(mode!==undefined){
      if(typeof mode!=='string'||!['auto','runtime','compiled','compile-on-run',...(options.nativeApi?['compile']:['frozen'])].includes(mode))
        throw Error('Invalid AI mode in '+scope);
      next={...parent,mode,modeSource:scope};
    }
    if(policy?.ai_fallback!==undefined){
      if(typeof policy.ai_fallback!=='boolean')throw Error('Invalid ai_fallback in '+scope);
      next={mode:'auto',modeSource:'default',...next,aiFallback:policy.ai_fallback};
    }
    if(policy?.heal!==undefined)next={mode:'auto',modeSource:'default',...next,heal:healOf(policy.heal,scope)};
    return next;
  }
  function pageLocator(target:unknown,path:string) {
    if (typeof target!=='string') return;
    const [page,element,...extra]=target.split('.');
    if (!element || extra.length || !options.pages || !Object.hasOwn(options.pages,page)) return;
    const file=load(options.pages[page],'','page');
    const map=document(file,'page');
    const locator=record(map.elements) && own(map.elements,element);
    if (!record(locator)) throw Error(`Unknown page element ${target}`);
    const stamp=pageStamp(locator);
    pageUses.push({file,target,path,stamp});
    return locator;
  }
  // The page owns only the locator. The test owns the action and all values,
  // even when a runtime decision leaves the compiled alternative inactive.
  function bindAlternative(ai:Fields,path:string):Fields{
    const compiled=Array.isArray(ai.compiled)
      ? ai.compiled.map((item,index)=>bindCompiledAction(item,path+'.ai.compiled['+index+']'))
      : bindCompiledAction(ai.compiled,path);
    return compiled===ai.compiled?ai:{...ai,compiled};
  }

  function bindCompiledAction(item:unknown,path:string):unknown{
    if(!record(item))return item;
    const {id,...fields}=item;
    if(Object.keys(fields).length!==1)return item;
    const [action,field]=Object.entries(fields)[0];
    if(!['click','storeText','storeValue','type','assertText','assertValue','wait','press'].includes(action))return item;
    if((action==='wait'||action==='press')&&!record(field))return item;
    const target=record(field)?field.target:field;
    const locator=pageLocator(target,path);
    if(!locator)return item;
    const parsed=twinTarget.safeParse(locator);
    if(!parsed.success)throw Error('Invalid compiled page locator for '+target);
    const details=record(field)?{...field}:{};
    delete details.target;
    const value=parsed.data;
    let resolved:Fields=value;
    if(action==='wait'||action==='press'){
      const allowed=action==='wait'?['condition','timeout']:['key'];
      if(Object.keys(details).some(key=>!allowed.includes(key)))
        throw Error('Unexpected fields alongside compiled page target');
      resolved={...value,...details};
    }else if(action==='type'||action==='assertText'||action==='assertValue'){
      const key=action==='type'?'value':'expected';
      if(Object.keys(details).length!==1||!Object.hasOwn(details,key))
        throw Error('Expected only '+key+' alongside compiled page target');
      resolved='locators' in value
        ?{...value,[action==='type'?'text':'expected']:details[key]}
        :{target:value,[key]:details[key]};
    }else if(Object.keys(details).length)throw Error('Unexpected fields alongside compiled page target');
    return id===undefined?{[action]:resolved}:{id,[action]:resolved};
  }

  // Drag endpoints and loop elements take bare locator lists, without action fields.
  function bareLocator(choice:unknown,path:string){
    const locator=pageLocator(choice,path);
    if(!locator)return;
    if(!Object.hasOwn(locator,'locators'))return locator;
    if(Object.keys(locator).length!==1||!Array.isArray(locator.locators)||!locator.locators.length)
      throw Error('Expected page element locator list');
    return locator.locators;
  }

  function pageTarget(step:Fields,path:string) {
    const drag=step.drag;
    if(record(drag)){
      const source=bareLocator(drag.source,path);
      const target=bareLocator(drag.target,path);
      if(source||target)step.drag={...drag,...(source?{source}:{}),...(target?{target}:{})};
    }
    const each=step['for-each'];
    if(record(each)&&Object.hasOwn(each,'elements')){
      const choices=Array.isArray(each.elements)?each.elements:[each.elements];
      const elements=choices.flatMap(choice=>bareLocator(choice,path)??[choice]);
      step['for-each']={...each,elements};
    }
    for (const action of ['click','doubleClick','contextClick','mouseDown','mouseUp','mouseOver','mouseOut','submit',
      'type','typeSecret','keys','press','select','editContent','wait','waitFor','hover','assert','read',
      'assertText','assertValue','storeText','storeValue','storeAttribute','upload','download','check','uncheck','scroll']) {
      const field=step[action];
      const target=record(field)?field.target:field;
      const locator=pageLocator(target,path);
      if(!locator)continue;
      const details=record(field)?{...field}:{};
      delete details.target;
      if (Object.keys(details).some(key=>Object.hasOwn(locator,key))) throw Error(`Conflicting locator for ${target}`);
      step[action]={...locator,...details};
    }
  }

  let count=0,invocations=0;
  const temporary:Guidance[]=strings(options.temporary,'temporary').map((text,index)=>({scope:'temporary',text,index}));
  function walk(items:unknown[], file:string, stack:string[], directives:Guidance[], mode:Mode|undefined, src:string, dst:string, offset=0, prefix='', local?:Scoped, generatedSequence=false):unknown[] {
    const result:unknown[]=[];
    for (const [index,raw] of items.entries()) {
      if (++count>10000) throw Error('Flow expansion exceeds 10000 nodes');
      const path=`${src}[${index}]`;
      const output=`${dst}[${offset+result.length}]`;
      try {
        const normalized=normalizePromptStep(raw,path);
        const step = typeof normalized==='string' ? readUse(normalized) : record(normalized)?{...normalized}:undefined;
        if (!step) { result.push(raw); continue; }
        if (typeof step.ai==='string' && /^\s*use\s+/i.test(step.ai)) {
          const name = splitUse(step.ai)?.use??'';
          // A sentence may not be a possible path at all. Then it is no flow.
          let ref:ReturnType<typeof reference>|undefined;
          try{if(!name.includes('$'))ref=reference(name,file,'flow');}catch{}
          if (ref && (Object.hasOwn(options.pins??{},ref.key) || options.read?.(ref.key)!==undefined ||
            (!ref.external && !options.frozen && existsSync(resolve(base,ref.key))))) {
            const parsed=readUse(step.ai);
            delete step.ai;
            Object.assign(step,parsed);
          }else if(options.nativeApi&&certainFlowCall(step.ai))throw Error('Missing native API flow. For literal text use ai.instruction.');
        }
        if ('use' in step) {
          for (const key of Object.keys(step)) {
            if (!['use','with','mode','directives','instructions','id','sha256','save'].includes(key)) throw Error(`Unsupported use option ${key}`);
          }
          if (typeof step.use!=='string') throw Error('use expects a flow name');
          const key=load(step.use,file,'flow');
          if (step.sha256!==undefined && step.sha256!==pins[key].sha256) throw Error(`Flow digest mismatch for ${key}`);
          const calls=[...stack,key];
          callSites.set(calls,{parent:stack,path});
          if (stack.includes(key)) throw Error('Flow cycle: '+calls.join(' -> '));
          if (stack.length > 5) throw Error('Flow nesting exceeds 5 calls below the root: '+calls.join(' -> '));
          const flow=document(key,'flow');
          if (!Array.isArray(flow.steps) || !flow.steps.length) throw Error(`Empty steps in ${key}`);
          // Number only calls with flow names, so editing other calls keeps them stable.
          let invocation:number|undefined;
          const own=()=>'flow._'+(invocation??=++invocations)+'.';
          const authored=localizeFlow(flow.steps,own) as unknown[];
          let bound:unknown[];
          try { bound=bindFlow({...flow,steps:authored},step.with??{},aliases(flow,step.save),charge); }
          catch(error) { throw Error(`${key}: ${(error as Error).message}`); }
          const chosen=choose(choose(mode,flow.mode,'flow',flow),step.mode,'call',step);
          const inherited=[...directives,...guidance({...flow,directives:templates(flow.directives,own)},key,'flow',own),
            ...guidance(step,file,'call',local)];
          checkDirectivePaths(authored,bound);
          if(options.nativeApi&&step.id!==undefined&&(typeof step.id!=='string'||!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(step.id)))throw Error('Invalid flow call id');
          const generated=options.nativeApi?'call-'+(offset+result.length+1):output;
          const children=walk(bound,key,calls,inherited,chosen,'steps',dst,offset+result.length,prefix+(step.id??generated)+'.',own);
          result.push(...children);
          continue;
        }
        // Bind the same layers to control questions as to AI actions. Keep an
        // unannotated legacy question unannotated so its runtime default survives.
        for(const key of ['if','switch','decide','waitFor','while','until']) {
          const question=step[key];
          if(!record(question)||typeof question.ai!=='string')continue;
          if(Object.hasOwn(question,'modeSource')||Object.hasOwn(step,'modeSource'))
            throw Error('modeSource is generated and cannot be authored');
          const chosen=choose(choose(mode,step.mode,'step'),question.mode,'ai');
          const effective=[...directives,...guidance(step,file,'step',local),...guidance(question,file,'ai',local),...temporary];
          const {instructions: _instructions,...boundQuestion}=question;
          step[key]={...boundQuestion,...(chosen?{mode:chosen.mode==='compile'?'compiled':chosen.mode,modeSource:chosen.modeSource}:{}),
            ...(effective.length?{directives:effective.map(item=>item.text)}:{})};
          delete step.mode; delete step.directives; delete step.instructions;
        }
        if (record(step.ai)) {
          if (!generatedSequence && (Object.hasOwn(step.ai,'runtimeOperation') || Object.hasOwn(step.ai,'runtimeArguments'))) throw Error('Runtime operation metadata cannot be authored');
          const sequenceMode=choose(choose(mode,step.mode,'step'),step.ai.mode,'ai');
          if(sequenceMode?.mode==='runtime' && record(step.ai.formInputs)) {
            const values=Object.values(step.ai.formInputs).filter((value):value is string=>typeof value==='string' && value.length>0);
            const outer=[...directives,...guidance(step,file,'step',local),...temporary];
            if(outer.some(item=>values.some(value=>item.text.includes(value))))throw new InvalidActionSequence(output);
          }
          const lowered=runtimeSequence(step,sequenceMode?.mode,output,'sequence-'+createHash('sha256').update(file+'\0'+path).digest('hex').slice(0,16));
          if(lowered){
            const first=resolution.length;
            result.push(...walk(lowered,file,stack,directives,mode,path+'.sequence',dst,offset+result.length,prefix,local,true));
            for(const item of resolution.slice(first)) item.source.path=path;
            continue;
          }
        }
        sources[output]={file,path,calls:stack};
        if (typeof step.id==='string'&&step.id.trim()) step.id=prefix+step.id;
        if ('ai' in step) {
          const rawAI = typeof step.ai==='string'?{instruction:step.ai}:step.ai;
          if (!record(rawAI)) throw Error('Invalid AI instruction');
          let ai=bindAlternative(rawAI,output);
          if(ai!==rawAI)step.ai=ai;
          const effective=[...directives,...guidance(step,file,'step',local),...guidance(ai,file,'ai',local),...temporary];
          if(charge)for(const item of effective)charge(item.text);
          const chosen=choose(choose(mode,step.mode,'step',step),ai.mode,'ai',ai);
          let action=ai.action??(chosen?.mode==='runtime'?'assert':undefined);
          if(action==='assert'&&[ai.heal,step.heal].some(h=>h!==undefined&&h!=='forbidden'))
            throw Error(output+": assert steps cannot set heal; only 'forbidden' or omitted");
          if(file.startsWith('maxoperf://') && ai.mode===undefined){
            // Versioned workspace AI lines carry the hosted editor's legacy verb
            // contract. A new plain scalar and a local AI instruction do not.
            if(chosen?.mode==='runtime' && ai.action===undefined && typeof raw!=='string'){
              const verb=runtimeVerb(String(ai.instruction));
              if(!verb)throw new InvalidRuntimeAction(output,'Cannot infer a safe runtime action. Set ai.action or choose a compilation mode.');
              step.ai=ai={...ai,action:verb};
              action=verb;
            }
          }
          // Pins are alternatives. A test, a flow or a call that compiles afresh ignores
          // them after validating their structure and compatibility.
          if(chosen?.mode==='compile-on-run' && ai.mode===undefined && (step.mode===undefined||file.startsWith('maxoperf://')) && ai.compiled!==undefined){
            compiledTwin(ai,step.save,'compiled',output);
            const {compiled,...fresh}=ai;
            step.ai=ai=fresh;
          }
          actionSequence(ai,chosen?.mode,output);
          if(Array.isArray(ai.tools)&&ai.tools.some(t=>typeof t!=='string'))runtimeTools(ai.tools,chosen?.mode??'auto');
          if(chosen?.mode==='runtime'&&!((options.nativeApi||options.nativeRuntimeRequests)&&ai.action==='request')){
            ai={...ai,action:runtimeAction(ai,output)};
            step.ai=ai;
          }
          const pinned=compiledTwin(ai,step.save,chosen?.mode,output);
          resolution.push({
            ...(pinned?{compiled:chosen?.mode==='runtime'?'inactive' as const:'active' as const}:{}),
            path:output,source:sources[output],...(typeof step.id==='string'?{id:step.id}:{}),...reviewedDestinations(ai.allow),
            ...(chosen??{mode:'auto',modeSource:'default'}),aiFallback:chosen?.aiFallback??true,
            heal:action==='assert'?'forbidden' as const:chosen?.heal??healDefaults,guidance:effective
          });
          // Compiled actions run as browser steps that carry only the ai step's own policy fields, so the
          // inherited policy is written onto the ai step. The run and the explain output then agree.
          const policy:Fields={
            ...(chosen?.aiFallback!==undefined&&ai.ai_fallback===undefined&&step.ai_fallback===undefined&&{ai_fallback:chosen.aiFallback}),
            ...(chosen?.heal!==undefined&&action!=='assert'&&ai.heal===undefined&&step.heal===undefined&&
              {heal:chosen.heal==='forbidden'?chosen.heal:{max_attempts:chosen.heal.maxAttempts,confidence:chosen.heal.confidence,review_diff:chosen.heal.reviewDiff}})
          };
          // Preserve authored key order for existing lock fingerprints.
          const inheritedMode=mode!==undefined?step.mode??mode.mode:ai.mode===undefined?step.mode:undefined;
          if(inheritedMode!==undefined||effective.length||Object.keys(policy).length){
            step.ai={...(inheritedMode===undefined?{}:{mode:inheritedMode}),...ai,...policy,
              ...(effective.length?{directives:effective.map(item=>item.text)}:{})};
          }
        }
        pageTarget(step,output);
        for (const body of ['steps','then','else','do']) {
          if (Array.isArray(step[body])) step[body]=walk(step[body],file,stack,directives,mode,path+'.'+body,output+'.'+body,0,prefix,local);
        }
        if(record(step.cases)) {
          step.cases=Object.fromEntries(Object.entries(step.cases).map(([label,body])=>[
            label,Array.isArray(body)?walk(body,file,stack,directives,mode,path+'.cases.'+label,output+'.cases.'+label,0,prefix,local):body
          ]));
        }
        result.push(step);
      } catch(error) {
        if(error instanceof InvalidRuntimeAction || error instanceof InvalidActionSequence || error instanceof ActionConflict || error instanceof InvalidGuidance || error instanceof YamlKeyConflict) throw error;
        throw Error(`${file?file+':':''}${path}: ${(error as Error).message}`);
      }
    }
    return result;
  }
  const shared=options.workspace??{};
  const scenario=options.scenario??{};
  const common=[...guidance(shared,'','workspace'),...guidance(options,'','project'),...guidance(scenario,'','scenario')];
  const mode=choose(choose(choose(undefined,shared.mode,'workspace'),options.mode,'project'),scenario.mode,'scenario');
  return {steps:walk(steps,'',[],common,mode,'steps','steps'),pins,sources,resolution,pageUses,otherFiles};
}

export function expandFlows(steps:unknown[],root:string,options?:FlowOptions):unknown[] {
  return resolveFlows(steps,root,options).steps;
}
