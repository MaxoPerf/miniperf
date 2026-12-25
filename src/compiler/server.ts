// The compiler for a server: sentences in, steps out, on a page that the caller has already opened.
// Node only. The browser-safe line reader stays in `./index.js`.
import {createHash} from 'node:crypto';
import {copyFile,mkdir,mkdtemp,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readFileSync} from 'node:fs';
import {parse,stringify} from 'yaml';
import type {Page} from 'playwright-core';
import {compileJourney} from '../journey/api.js';
import {childSlots} from '../journey/control.js';
import {importAIEditorLines,type AIEditorLine} from '../journey/import-ai.js';
import {checkedSession,type PageSession} from '../journey/page-session.js';
import type {CompileQuestion,QuestionHandler} from '../journey/questions.js';
import {redactor} from '../journey/page-look.js';

type Row=Record<string,unknown>;
type Provider={compile?:(...args:never[])=>Promise<unknown[]>;compilePredicate?:unknown;includeOwner?:boolean;replies?:2;supportsVision?:boolean;
  /** Tokens used so far. Needed only for `budget.tokens`. */
  tokens?:()=>number};
/** The AI provider contract of `compileJourney`, plus the optional token counter. */
export type CompileProvider=Provider;

export interface CompileLine{lineId:string;text:string;depth?:number;mode?:'auto'|'compiled'|'compile-on-run'|'runtime';guidance?:string[];pin?:AIEditorLine['pin'];skip?:boolean}
export interface LineResult{lineId:string;status:'compiled'|'reused'|'runtime'|'question'|'failed'|'skipped';steps:Row[];
  question?:{id:string;text:string;choices?:{id:string;label:string}[]};reason?:string;error?:string;
  /** The steps hold a page script that the provider wrote. It was not run. Send the line back in `base` to run it. */
  needsReview?:boolean;
  /** Elements of `pages` (as `page.element`) that a step of the line uses. Only on a Playwright page. */
  pageElements?:string[]}
export interface CompileLinesInput{
  lines:CompileLine[];
  /** Saved steps of earlier lines. They are reused without the provider, and run on the page again unless the line is in `applied`. */
  base?:{lineId:string;steps:Row[]}[];
  /** Lines that already ran on the open page. They are not run again. */
  applied?:string[];
  only?:string;upTo?:string;
  /**
   * An open Playwright page, or a `PageSession`: a page that answers JSON messages, such as the Chrome of a customer.
   * Over messages there is no screenshot, no DOM and no messages of the browser, and no frames, scripts, files, header rules,
   * requests or controls.
   */
  page:Page|PageSession;
  /** Origins that the page may visit, beside those the lines name and the origin the page is on. */
  origins?:string[];
  directive?:string;notes?:string[];
  runtime:{allowed:boolean;reason?:string};
  provider:CompileProvider;
  /** Typed by name. A value is only masked and used on the page. */
  secrets:{name:string;value:string}[];
  references:{kind:'secret'|'config'|'data'|'tunnel'|'vs';name:string;value?:string}[];
  flows:{name:string;lines:CompileLine[]}[];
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
  /** Awaited before each action on the page and before each call of the provider. A rejection ends the compile with that error. */
  beforeStep?():Promise<void>;
  signal:AbortSignal;
}
export interface CompileLinesOutput{lines:LineResult[];usage:{calls:number;tokens?:number};engineVersion:string}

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
}
/** "Type the password using the secret CODE" is the line that already compiles: the secret by name, into the field. */
const bySecret=(text:string)=>{
  const match=/^(?:type|enter) (?:the )?(.+?) (?:using|with) (?:the )?secret ([A-Za-z_]\w*)$/i.exec(text.trim().replace(/[.!]+$/,''));
  return match?{field:match[1],name:match[2]}:undefined;
};

function rows(lines:CompileLine[]):AIEditorLine[]{
  return lines.map(line=>({lineId:line.lineId,text:directiveStep(line.text)?'Wait 1s':line.text,transaction:'Main',...(line.depth?{depth:line.depth}:{}),
    ...(line.mode?{executionMode:line.mode}:{}),...(line.guidance?.length?{guidance:line.guidance}:{}),...(line.pin?{pin:line.pin}:{})}));
}

/** The project the compile reads. Every secret appears by name only. */
function project(input:CompileLinesInput,lines:CompileLine[]){
  const {yaml}=importAIEditorLines(rows(lines));
  const doc=parse(yaml) as {scenarios:Record<string,{steps:unknown[]}>};
  const own=new Map(lines.flatMap(line=>{const step=directiveStep(line.text);return step?[[line.lineId,step] as const]:[];}));
  const place=(steps:unknown[])=>{
    for(const [index,row] of steps.entries()){
      const step=row as Row,mine=own.get(String(step.id));
      if(mine)steps[index]={id:step.id,...mine};
      for(const slot of childSlots(step))place(slot.steps);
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
    if(ref.kind==='config')config[ref.name]=ref.value;
    else if(ref.kind==='vs')config['vs_'+ref.name]=ref.value;
    else if(ref.kind==='tunnel')tunnel[ref.name]=ref.value;
  }
  const guidance=[input.directive,...input.notes??[]].filter((text):text is string=>!!text?.trim());
  return {doc:{version:1,...(Object.keys(config).length?{config}:{}),...(Object.keys(datasets).length?{datasets}:{}),...(guidance.length?{directives:guidance}:{}),
    scenarios:doc.scenarios,execution:[{scenario:SCENARIO,iterations:1}]},tunnel};
}

/** `${vs.NAME}` is written to the project as a config value, and given back as it was written. */
const toConfig=(text:string)=>text.replace(/\$\{vs\.([A-Za-z_][\w-]*)\}/g,'${config.vs_$1}');

/**
 * Compiles lines on the page of the caller and returns the steps of each line.
 *
 * The page is used and never closed. Nothing waits in memory: a question ends the call at its line, and the next call
 * carries `answers`. What a restart of the caller loses is the state of the compiler: frames, extra tabs and variables
 * that earlier lines set. Pass `applied` (lines that already ran on the page) and `base` (their steps) to go on from the page as it is.
 * A line of mode `runtime` is not compiled: it is returned as `runtime` with no steps, or as `failed` when `runtime.allowed` is false.
 * Script lines that the provider wrote come back with `needsReview: true`.
 * `budget.tokens` needs a provider that has `tokens()`.
 */
export async function compileLines(input:CompileLinesInput):Promise<CompileLinesOutput>{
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

  const applied=new Set(input.applied??[]);
  const base=new Map((input.base??[]).map(row=>[row.lineId,row.steps]));
  const results=new Map<string,LineResult>();
  const emit=(result:LineResult)=>{results.set(result.lineId,result);input.onEvent({lineId:result.lineId,type:'finished',result});};

  // The part of the lines that this call looks at.
  const target=input.only??input.upTo;
  const end=target===undefined?input.lines.length:input.lines.findIndex(line=>line.lineId===target)+1;
  const scope=input.lines.slice(0,end);
  const work:CompileLine[]=[];
  for(const line of scope){
    if(line.skip){emit({lineId:line.lineId,status:'skipped',steps:[]});continue;}
    if(applied.has(line.lineId)){emit({lineId:line.lineId,status:'reused',steps:base.get(line.lineId)??[]});continue;}
    if(line.mode==='runtime'){
      emit(input.runtime.allowed?{lineId:line.lineId,status:'runtime',steps:[]}
        :{lineId:line.lineId,status:'failed',steps:[],error:input.runtime.reason??'This line decides while the test runs, which is not allowed here'});
      continue;
    }
    work.push(line);
  }
  if(input.only!==undefined)for(const line of work)
    if(line.lineId!==input.only&&!base.has(line.lineId))
      throw Error('Line '+line.lineId+' comes before the line to compile and has no saved steps. Add it to base or to applied.');
  if(!work.length)return {lines:scope.map(line=>results.get(line.lineId)!),usage:{calls:0},engineVersion:version};
  const failed=[...results.values()].find(result=>result.status==='failed');
  if(failed)return {lines:[...results.values()],usage:{calls:0},engineVersion:version};
  const reusing=new Set(work.filter(line=>base.has(line.lineId)).map(line=>line.lineId));

  const secrets=Object.fromEntries(input.secrets.map(secret=>[secret.name,secret.value]));
  const data=Object.fromEntries(input.references.filter(ref=>ref.kind==='data').map(ref=>[ref.name,ref.value!]));
  const mask=[...input.secrets.map(secret=>secret.value),...input.references.filter(ref=>ref.kind==='secret'&&ref.value).map(ref=>ref.value!),...Object.values(data)];
  const hide=redactor(mask);
  const clean=(text:unknown)=>hide(String(text??''));

  const dir=await mkdtemp(join(tmpdir(),'miniperf-lines-'));
  let calls=0,spent=false;
  try{
    const known=new Set([...input.secrets.map(secret=>secret.name),...input.references.filter(ref=>ref.kind==='secret').map(ref=>ref.name)]);
    // A column written alone, `${email}`, is the column of the one data set that has it.
    const columns=new Map<string,string|null>();
    for(const name of Object.keys(data)){const column=name.split('.')[1];columns.set(column,columns.has(column)?null:'${data.'+name+'}');}
    const named=(text:string)=>text.replace(/\$\{([A-Za-z_][\w-]*)\}/g,(whole,name:string)=>columns.get(name)??whole);
    const prepared=work.map(line=>{
      const typed=bySecret(line.text);
      if(typed&&!known.has(typed.name))throw Error('Line '+line.lineId+' names the secret '+typed.name+', which the caller did not give');
      const text=typed?'Type ${secret.'+typed.name+'} into the '+typed.field+' field':line.text;
      return {...line,text:toConfig(named(text)),guidance:line.guidance?.map(item=>toConfig(named(item)))};
    });
    const own=new Map(prepared.flatMap(line=>{const step=directiveStep(line.text);return step?[[line.lineId,step] as const]:[];}));
    const {doc,tunnel}=project(input,prepared);
    if(input.flows.length){
      await mkdir(join(dir,'flows'));
      for(const flow of input.flows){
        if(!/^[\w -]+$/.test(flow.name))throw Error('A flow name is words, digits, spaces and dashes: '+flow.name);
        const {yaml}=importAIEditorLines(rows(flow.lines.map(item=>({...item,text:toConfig(named(item.text))}))));
        const {scenarios}=parse(yaml) as {scenarios:Record<string,{steps:unknown[]}>};
        await writeFile(join(dir,'flows',flow.name+'.yaml'),stringify({steps:scenarios[SCENARIO].steps}),{mode:0o600});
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
    const kept:NonNullable<Parameters<typeof compileJourney>[1]['kept']>=new Map();
    for(const [path,id] of ids)if(reusing.has(id))kept.set(SCENARIO+'.'+path,{actions:viaConfig(base.get(id)!) as never,provider:'native'});

    const order=prepared.map(line=>line.lineId);
    const started=new Set<string>();
    const begin=(lineId:string)=>{if(!started.has(lineId)){started.add(lineId);input.onEvent({lineId,type:'started'});}};
    // A line that is one step has run once the compile has gone on to a later line, or ended.
    const flush=(before?:string)=>{
      for(const id of order){
        if(id===before)return;
        if(results.has(id))continue;
        const step=own.get(id),part=parts.get(id);
        if(!step&&!part)return;
        begin(id);
        emit({lineId:id,status:reusing.has(id)?'reused':'compiled',steps:fromConfig(step?[step]:part!.steps)});
      }
    };
    const advance=()=>{const next=order.find(id=>!results.has(id));if(next!==undefined)begin(next);};
    advance();

    const countCall=()=>{
      const used=input.provider.tokens?.();
      if(input.budget?.calls!==undefined&&calls>=input.budget.calls||
        input.budget?.tokens!==undefined&&used!==undefined&&used>=input.budget.tokens){
        spent=true;
        throw new OverBudget('The budget of the caller is used up');
      }
      calls++;
    };
    const parts=new Map<string,{steps:Row[]}>();
    const lineIds=new Set(order);
    /** The line of the caller that a step belongs to: itself, or the `Use` line whose flow it comes from. */
    const ownerOf=(id?:string)=>id===undefined?undefined:lineIds.has(id)?id:[...lineIds].filter(line=>id.startsWith(line+'.')).sort((a,b)=>b.length-a.length)[0];
    const lineAt=(path:string)=>[...ids].filter(([known])=>path===known||path.startsWith(known+'.')||path.startsWith(known+'[')).sort((a,b)=>b[0].length-a[0].length)[0]?.[1];
    const aborted=new Promise<never>((_,reject)=>{
      const stop=()=>reject(signal.reason);
      if(signal.aborted)stop();else signal.addEventListener('abort',stop,{once:true});
    });
    aborted.catch(()=>{});
    const ask=input.provider.compile as ((...args:never[])=>Promise<unknown[]>)|undefined;
    const provider=ask&&{...input.provider,compile:async(...args:never[])=>{countCall();await beforeStep?.();return Promise.race([ask.call(input.provider,...args),aborted]);}};

    const onQuestion:QuestionHandler=async question=>{
      const lineId=lineAt(question.path)??'';
      const id=questionId(lineId,question);
      const answer=input.answers?.[id];
      if(answer===undefined)throw new Asked({...question,id},lineId);
      const option=question.options.find(item=>item.id===answer||item.label===answer);
      if(option&&option.id!=='text')return {questionId:question.id,optionId:option.id};
      if(question.options.some(item=>item.id==='text'))return {questionId:question.id,optionId:'text',text:answer};
      throw Error('The answer to a question is one of its choices');
    };
    const wording=(text:string)=>{
      const out=clean(text).replace(/\bmain\.(steps\[\d+\](?:\.[\w-]+(?:\[\d+\])?)*)/g,(whole,path)=>{const id=lineAt(path);return id===undefined?whole:'line '+id;});
      return out.replace(/\bjourneys?\b/gi,'test').replace(/in the project folder/g,'among the files of this compile');
    };
    const ended=(lineId:string,result:LineResult)=>{flush(lineId);begin(lineId);emit(result);advance();};

    try{
      const settings:Parameters<typeof compileJourney>[1]={
        signal,live:true,trustTools:true,allowGenerated:true,sharePage:true,holdScripts:true,mask,...(beforeStep?{beforeStep}:{}),...(remote?{session:remote}:{page}),
        browsers:[remote?'chromium':browserOf(page)],origins:[...input.origins??[],...remote?await sessionOrigin(remote):pageOrigin(page)],
        ...(Object.keys(secrets).length?{secrets}:{}),...(Object.keys(tunnel).length?{tunnel}:{}),...(Object.keys(data).length?{data}:{}),
        compileProvider:provider as unknown as NonNullable<Parameters<typeof compileJourney>[1]['compileProvider']>,kept,onQuestion,
        ...(target!==undefined?{until:target}:{}),...(Object.keys(input.pages).length?{suggestPages:true}:{}),
        onProgress:event=>{
          const lineId=lineAt(event.path);
          if(lineId===undefined)return;
          flush(lineId);
          begin(lineId);
          if(event.activity)input.onEvent({lineId,type:'activity',activity:clean(event.activity)});
        },
        onLine:line=>{
          const lineId=ownerOf(line.id);
          if(lineId===undefined)return;
          const actions=line.actions??[];
          if(actions[0]&&'runtime' in actions[0])return ended(lineId,{lineId,status:'runtime',steps:[]});
          const chosen=line.answer?.optionId;
          const steps=fromConfig((chosen?actions.map(action=>'click' in action?{click:{...action.click,elementId:chosen}}:action):actions) as Row[]);
          // A page script that the provider wrote runs in the page of the person who owns it, so it was not run: the caller decides.
          const script=line.provider!=='native'&&steps.some(step=>['scriptEval','storeEval','assertEval'].some(key=>key in step));
          if(line.id!==lineId){
            // A line of a flow that a `Use` line called: its steps belong to that line.
            begin(lineId);
            const part=parts.get(lineId)??{steps:[]};
            part.steps.push(...steps);
            parts.set(lineId,part);
            if(script){flush(lineId);emit({lineId,status:'compiled',steps:part.steps,needsReview:true});throw new Held();}
            return;
          }
          const guess=line.unnamed;
          const id=guess?questionId(lineId,{prompt:'unnamed',options:[]}):'';
          if(guess&&input.answers?.[id]!=='yes')
            return ended(lineId,{lineId,status:'question',steps,question:{id,text:'This line changes data and the sentence does not name how. Run it?',
              choices:[{id:'yes',label:'Yes, use these steps'},{id:'no',label:'No'}]}});
          if(script){
            // Lines after it would be compiled on a page where the script did not run.
            flush(lineId);begin(lineId);emit({lineId,status:'compiled',steps,needsReview:true});
            throw new Held();
          }
          ended(lineId,{lineId,status:reusing.has(lineId)?'reused':'compiled',steps});
        },
      };
      const compiled=await compileJourney(file,settings);
      flush();
      for(const {path,matches} of (compiled as {suggestions?:{path:string;matches?:{target:string;by:string}[]}[]}).suggestions??[]){
        const result=results.get(ownerOf(lineAt(path.replace(/^main\./,'')))??'');
        const used=(matches??[]).filter(match=>match.by!=='label').map(match=>match.target);
        if(result&&used.length)result.pageElements=[...new Set([...result.pageElements??[],...used])];
      }
      // A block header has no steps of its own. Its lines carry them.
      for(const [index,id] of order.entries()){
        if(results.has(id))continue;
        const header=(prepared[index+1]?.depth??0)>(prepared[index].depth??0);
        emit(header?{lineId:id,status:'compiled',steps:[]}:{lineId:id,status:'failed',steps:[],error:'This line was not reached'});
      }
    }catch(error){
      if(signal.aborted)throw signal.reason??error;
      if(error instanceof Held)return {lines:scope.flatMap(line=>results.get(line.lineId)??[]),usage:{calls},engineVersion:version};
      const message=wording(String((error as Error)?.message??error));
      const path=/\bmain\.(steps\[\d+\](?:\.[\w-]+(?:\[\d+\])?)*)/.exec(String((error as Error)?.message))?.[1];
      const at=error instanceof Asked?error.lineId:path===undefined?undefined:lineAt(path);
      flush(at);
      const lineId=at??order.find(id=>!results.has(id));
      if(lineId===undefined)throw error;
      begin(lineId);
      if(error instanceof Asked){
        const {question}=error;
        emit({lineId,status:'question',steps:[],question:{id:question.id,text:wording(question.prompt),
          choices:question.options.filter(option=>option.id!=='text').map(option=>({id:option.id,label:wording(option.label)}))}});
      }else emit({lineId,status:'failed',steps:[],...(spent?{reason:'budget'}:{}),error:message});
    }
    return {lines:scope.flatMap(line=>results.get(line.lineId)??[]),usage:{calls},engineVersion:version};
  }finally{
    await rm(dir,{recursive:true,force:true});
  }
}

const viaConfig=(rows:Row[])=>JSON.parse(toConfig(JSON.stringify(rows))) as Row[];
const fromConfig=(rows:Row[])=>JSON.parse(JSON.stringify(rows).replace(/\$\{config\.vs_([A-Za-z_][\w-]*)\}/g,'${vs.$1}')) as Row[];
async function sessionOrigin(session:PageSession){
  const origin=URL.parse((await session.snapshot()).url)?.origin;
  return origin&&origin!=='null'?[origin]:[];
}
function browserOf(page:Page){return page.context().browser()?.browserType().name()??'chromium';}
function pageOrigin(page:Page){
  const origin=URL.parse(page.url())?.origin;
  return origin&&origin!=='null'?[origin]:[];
}
