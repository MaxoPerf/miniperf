// `validateProject` and the lock of a compile for a caller that has the files of a project in memory and no folder. Node only.
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,posix,relative,resolve,sep} from 'node:path';
import {parse} from 'yaml';
import {writeSignedLock} from './compile.js';
import {protoFiles,uploadFiles} from './dependencies.js';
import {sentenceUploads} from '../steps/files.js';
import {blocking,describeProblem,validateProject,type Problem} from './validate.js';
import {InvalidJourney,parseProject} from './project.js';
import {isPluginFile} from './tool-pins.js';

/** A row of `steps` or `inactive` in the lock. Only an inactive row has hashes. */
export interface LockRow{id:string;provider:string;actions:Record<string,unknown>[];answer?:unknown;sourceHash?:string;outputHash?:string}
/** A row of `controls` or `inactiveControls`: the rule of the question of an If, While or the like. */
export interface ControlRow{id:string;path:string;provider:string;mode:'compiled'|'runtime';predicate?:unknown;sourceHash?:string;outputHash?:string}
/** The results of one scenario: the four lists of its record in the lock file. */
export interface ScenarioLock{steps:LockRow[];controls?:ControlRow[];inactive?:LockRow[];inactiveControls?:ControlRow[]}

/** `code` says why there is no lock: `file_missing` or `not_hosted`. */
export class LockError extends Error{
  readonly code:string;
  constructor({code,detail}:{code:'file_missing'|'not_hosted';detail:string}){super(code+': '+detail);this.code=code;}
}

type Row=Record<string,unknown>;
const record=(value:unknown):value is Row=>!!value&&typeof value==='object'&&!Array.isArray(value);
const attempt=(read:()=>string[]|undefined)=>{try{return read()??[];}catch{return [];}};

// What a request sends is data. A name in it is no file of the project.
const payload=['json','body','form','params','headers'];
/** The files that the steps of a YAML text name: uploads, proto files, CSV loops and data sets, with `sentences` also files that a sentence gives to the page. */
function named(value:unknown,found:Set<string>,sentences:boolean){
  const add=(names:unknown[])=>{for(const name of names)if(typeof name==='string'&&name&&!name.includes('${'))found.add(posix.normalize(name));};
  if(Array.isArray(value)){
    for(const item of value){if(sentences)add(sentenceUploads(item));named(item,found,sentences);}
    return;
  }
  if(!record(value))return;
  if(record(value.upload)||value.action==='upload')add(attempt(()=>uploadFiles(value)));
  if(record(value.grpc))add(attempt(()=>protoFiles(value)));
  const loop=value['for-each']??value.forEach;
  if(record(loop))add([loop.file]);
  if(record(value.datasets))add(Object.values(value.datasets).map(set=>record(set)?set.file:undefined));
  if(sentences)add(sentenceUploads(record(value.ai)?value.ai.instruction:value.ai));
  for(const [key,item] of Object.entries(value))
    named(key==='request'&&record(item)?Object.fromEntries(Object.entries(item).filter(([name])=>!payload.includes(name))):item,found,sentences);
}
const documents=(files:Record<string,string>)=>Object.entries(files).flatMap(([name,text])=>{
  if(!/\.ya?ml$/i.test(name)||/\.lock\.ya?ml$/i.test(name))return [];
  // A file with broken YAML is reported by the check that reads it.
  try{return [parse(text) as unknown];}catch{return [];}
});

function put(dir:string,name:string,content:string|Uint8Array){
  const file=resolve(dir,name);
  if(!file.startsWith(dir+sep))throw Error('A file of the project has a path below the project: '+name);
  mkdirSync(dirname(file),{recursive:true,mode:0o700});
  writeFileSync(file,content,{mode:0o600});
}
/** Runs `work` on the files in a folder of its own, which is gone afterwards, also after an error. */
function inFolder<T>(files:Record<string,string>,inputs:Record<string,Uint8Array>,entry:string,work:(dir:string,file:string)=>T):T{
  if(!Object.hasOwn(files,entry))throw Error('The entry is not among the files: '+entry);
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'miniperf-files-')));
  try{
    for(const [name,content] of [...Object.entries(inputs),...Object.entries(files)])put(dir,name,content);
    return work(dir,resolve(dir,entry));
  }catch(error){
    // The folder is internal: a message names the file as the caller does.
    if(error instanceof Error)error.message=error.message.replaceAll(dir+sep,'');
    throw error;
  }finally{rmSync(dir,{recursive:true,force:true});}
}
const has=(files:object,name:string)=>Object.keys(files).some(key=>posix.normalize(key)===name);

/**
 * `validateProject` for a caller without a folder. A named file that is not in `files` is never a problem here: it is listed in `missing`.
 * It throws only where loading the project already fails without a position.
 */
export function checkFiles({files,entry}:{files:Record<string,string>;entry:string}):{problems:Problem[];missing:string[]}{
  const found=new Set<string>();
  for(const document of documents(files))named(document,found,true);
  const missing=new Set([...found].filter(name=>!has(files,name)));
  return inFolder(files,{},entry,(dir,file)=>{
    const stand=(name:string)=>{
      const target=resolve(dir,name);
      // A path outside the project stays a problem of the check.
      if(target.startsWith(dir+sep))put(dir,name,name.endsWith('.csv')?'value\n1\n':'steps:\n  - pauseFor: 1s\n');
    };
    // A CSV loop is read when the project is loaded. A stand-in with one row lets the check go on.
    for(const name of missing)if(name.endsWith('.csv'))stand(name);
    const tried=new Set<string>();
    for(;;){
      try{
        const problems=validateProject(files[entry],file).map(problem=>({...problem,message:problem.message.replaceAll(dir+sep,'')}));
        return {problems,missing:[...missing].sort()};
      }catch(error){
        const {code,path,message}=error as NodeJS.ErrnoException;
        const name=code==='ENOENT'&&path?.startsWith(dir+sep)?relative(dir,path).split(sep).join('/'):/Missing file (.+?)\. Create it/.exec(message)?.[1];
        if(!name||tried.has(name))throw error;
        tried.add(name);
        missing.add(name);
        stand(name);
      }
    }
  });
}

/** The files that the rows upload. A sentence may name a file in words that the text alone does not show. */
const uploaded=(results:Record<string,ScenarioLock>)=>Object.values(results).flatMap(scenario=>[...scenario.steps,...scenario.inactive??[]])
  .flatMap(row=>row.actions.flatMap(action=>attempt(()=>uploadFiles(action))));

/**
 * The lock file of a project whose results are known, as `miniperf compile` writes it. It compiles nothing and asks no AI.
 * `files` is the text of the project and `inputs` are the bytes of the other files that its steps name: the lock holds their hashes.
 * A scenario without results gets no record.
 */
export function lockFor({files,inputs={},entry,results}:{files:Record<string,string>;inputs?:Record<string,Uint8Array>;entry:string;results:Record<string,ScenarioLock>}):string{
  const found=new Set<string>();
  for(const document of documents(files)){
    // Tools and plugin files are read from the machine that runs the test.
    if(record(document)&&(document.tools!==undefined||Array.isArray(document.plugins)&&document.plugins.some(item=>typeof item==='string'&&isPluginFile(item))))
      throw new LockError({code:'not_hosted',detail:'A project with tools or plugin files cannot be locked without its machine'});
    // The command goes on without a file that only a sentence names. One that a result uploads is needed.
    named(document,found,false);
  }
  for(const name of uploaded(results))found.add(posix.normalize(name));
  const absent=[...found].find(name=>!has(files,name)&&!has(inputs,name));
  if(absent!==undefined)throw new LockError({code:'file_missing',detail:absent});
  return inFolder(files,inputs,entry,(_,file)=>{
    const bundle=parseProject(files[entry],file);
    const problems=bundle.problems.filter(blocking);
    if(problems.length)throw new InvalidJourney(problems.map(problem=>describeProblem(problem,entry)).join('\n'));
    return writeSignedLock(bundle,results as unknown as Parameters<typeof writeSignedLock>[1]);
  });
}
