import {readFileSync,statSync} from 'node:fs';
import {parseAllDocuments,parseDocument} from 'yaml';
import {k6References} from '../executors/load/k6-modules.js';

type Row = Record<string,unknown>;
const mapping=(v:unknown):v is Row=>!!v&&typeof v==='object'&&!Array.isArray(v);

/** Inspect explicit files only. A workload's numeric execution.steps is a pacing option. */
export function isJourneyFile(path:string):boolean{
  if(!/\.(?:ya?ml|json)$/i.test(path)||/^https?:/i.test(path))return false;
  try {
    if(!statSync(path).isFile())return false;
    return parseAllDocuments(readFileSync(path,'utf8'),{prettyErrors:false}).some(doc=>{
      const root:unknown=doc.toJS({maxAliasCount:50});
      return isJourneyDocument(root)||selectsMiniPerf(root);
    });
  } catch {
    // The configuration reader owns file and syntax diagnostics.
    return false;
  }
}

export function isJourneyDocument(root:unknown):boolean{
  return mapping(root)&&Object.hasOwn(root,'version')&&mapping(root.scenarios)&&
    Object.values(root.scenarios).some(s=>mapping(s)&&Object.hasOwn(s,'steps'));
}

/** A request list that the executor `miniperf` runs: the engine reads it as steps. A list without an executor stays
 * on the default executor of the command. */
export function selectsMiniPerf(root:unknown):boolean {
  if(!mapping(root)||root.version!==undefined||!mapping(root.scenarios))return false;
  if(!Object.values(root.scenarios).some(scenario=>mapping(scenario)&&Object.hasOwn(scenario,'requests')))return false;
  const settings=mapping(root.settings)?root.settings:{};
  const fallback=settings['default-executor']??settings.defaultExecutor;
  const rows=Array.isArray(root.execution)?root.execution:root.execution===undefined?[]:[root.execution];
  return rows.some(row=>mapping(row)&&(row.executor??fallback)==='miniperf');
}

/** What a project file is, for `run`, `check` and `ci`. A scenario with steps is a journey. Without `version`,
 * `execution` or a scripted scenario is a workload. Undefined: another file, or one the reader has to report. */
export function projectKind(source:string):'journey'|'workload'|undefined{
  try{
    const doc=parseDocument(source,{prettyErrors:false});
    if(doc.errors.length)return;
    const root:unknown=doc.toJS({maxAliasCount:50});
    if(!mapping(root))return;
    if(selectsMiniPerf(root))return 'journey';
    const scenarios=mapping(root.scenarios)?Object.values(root.scenarios):[];
    const has=(key:string)=>scenarios.some(row=>mapping(row)&&Object.hasOwn(row,key));
    if(has('steps'))return 'journey';
    if(root.version===undefined&&(root.execution!==undefined||has('requests')||has('script')))return 'workload';
  }catch{/* the reader of the file reports it */}
}

/** Journey options that a workload file has no use for, with the key that does the same there. */
const journeyOptions:Record<string,string|undefined>={users:'execution.concurrency',duration:'execution.hold-for',
  scenario:'execution.scenario',executor:'execution.executor',output:'settings.artifacts-dir',env:'settings.env',
  ...Object.fromEntries(['frozen','sample','json','plain','progress','profile','browsers','directive','secret','allow-generated',
    'trust-tools','strict-replay','deterministic','baseline','update-baseline','break','tunnel','tunnel-token','expose',
    'browser-endpoint','browser-cdp','worker-partition','project-revision','runtime-budget','runtime-concurrency','runtime-queue-limit','provider','model','endpoint',
    'api-key-env','api-key-header','stream','compile-provider','compile-model','compile-endpoint','compile-api-key-env',
    'compile-api-key-header','compile-stream','runtime-provider','runtime-model','runtime-endpoint','runtime-api-key-env',
    'runtime-api-key-header','runtime-stream','judge-provider','judge-model','judge-endpoint','judge-api-key-env',
    'no-share-page','share-page'].map(name=>[name,undefined]))};

/** The engine of a file that runs without YAML. Undefined for any other file and for a missing one. A .js file that
 * does not import or require k6 is refused. */
export function scriptEngine(path:string):'jmeter'|'k6'|undefined{
  if(!/\.(?:jmx|js)$/i.test(path)||!statSync(path,{throwIfNoEntry:false})?.isFile())return;
  if(/\.jmx$/i.test(path))return 'jmeter';
  const text=readFileSync(path,'utf8');
  let k6:boolean;
  // A script that does not parse is k6's to report.
  try{k6=k6References(text,true).imports.some(name=>name==='k6'||name.startsWith('k6/'));}
  catch{k6=/['"`]k6(?:\/[^'"`]*)?['"`]/.test(text);}
  if(!k6)throw Error(path+' is not a k6 script. Name it and its executor in a YAML file: https://miniperf.io/library/ref-executors.html');
  return 'k6';
}

const optionFlags=new Set(['frozen','sample','json','plain','progress','allow-generated','trust-tools','strict-replay','deterministic',
  'update-baseline','stream','compile-stream','runtime-stream','no-share-page','share-page']);
/** True for `--name` without `=`: a journey option that takes the next argument as its value. */
export const takesValue=(arg:string|undefined)=>{
  const name=/^--([a-z-]+)$/.exec(arg??'')?.[1];
  return name!==undefined&&Object.hasOwn(journeyOptions,name)&&!optionFlags.has(name);
};

/** Refused before anything starts: the workload reader would take such an option for a configuration alias. */
export function refuseJourneyOptions(args:readonly string[],file:string){
  for(const arg of args){
    if(arg==='--')return;
    const name=/^--([a-z-]+)(?:=|$)/.exec(arg)?.[1];
    if(name===undefined||!Object.hasOwn(journeyOptions,name))continue;
    const key=journeyOptions[name];
    const script=/\.(?:jmx|js)$/i.test(file);
    throw Error('--'+name+' works only with journeys. '+(key&&script?'Set the load in '+file+', or name the file in a YAML file.':
      file+' is a workload file: '+(key?'set '+key+' in it.':'remove --'+name+'.')));
  }
}
