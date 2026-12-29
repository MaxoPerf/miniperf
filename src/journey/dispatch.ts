import {readFileSync,statSync} from 'node:fs';
import {parseAllDocuments,parseDocument} from 'yaml';
import {builtinAliases} from '../cli-aliases.js';
import {longOption} from '../cli-options.js';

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

/** The options without a value, of the journey command and of the native command line. */
const optionFlags=new Set(['accept-ambiguous','repair','portable','explain','check-free','show-guidance','suggest-pages','ask','help',
  'json','plain','progress','live','evaluate-runtime','share-page','no-share-page','preview','changed','frozen','strict-replay','stream',
  'compile-stream','runtime-stream','allow-generated','trust-tools','deterministic','update-baseline','platform-run',
  'quiet','verbose','no-system-configs','version','exclude-failed-transactions','q','v','n','h',...Object.keys(builtinAliases)]);
/** True when the argument after this option cannot be its value. An unknown option may take one. */
export function takesNoValue(arg:string){
  const option=longOption(arg);
  return option==='--'||option.includes('=')||optionFlags.has(option.replace(/^--?/,''));
}

/** Refused before anything starts: the workload reader would take such an option for a configuration alias. */
export function refuseJourneyOptions(args:readonly string[],file:string){
  for(const arg of args){
    if(arg==='--')return;
    const name=/^--([a-z-]+)(?:=|$)/.exec(longOption(arg))?.[1];
    if(name===undefined||!Object.hasOwn(journeyOptions,name))continue;
    const key=journeyOptions[name];
    const script=/\.(?:jmx|js)$/i.test(file);
    throw Error('--'+name+' works only with journeys. '+(key&&script?'Name '+file+' in a YAML file and set '+key+' there.':
      file+' is a workload file: '+(key?'set '+key+' in it.':'remove --'+name+'.')));
  }
}
