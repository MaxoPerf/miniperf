import {isObject} from '../plan.js';
import {hasPortableSteps} from '../portable-executors.js';
import {queryRows,querySource,queryTarget,type Engine as QueryEngine} from '../executors/load/query-csv.js';
import {requestLeaves} from '../executors/load/transaction-requests.js';
import {workloadKeys} from '../workload-keys.js';
import {CriteriaEvaluator} from '../criteria.js';
import {isScalar,parseDocument,visit} from 'yaml';
import {isDeepStrictEqual} from 'node:util';
import {yamlOptions} from '../config.js';
import {portableGatlingFiles,portableJmeterFiles,portableLocustFiles} from './api-portable-jmeter.js';
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {basename,dirname,resolve,posix} from 'node:path';
import {k6References} from '../executors/load/k6-modules.js';
import {condition} from './conditions.js';
import {childSlots} from './control.js';
import {lockPath} from './compile.js';
import {dependencyHashes,localFile} from './dependencies.js';
import {fields,parseProject} from './project.js';
import {validateRteScenario} from './portable-rte.js';

const excluded=/^(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|\.npmrc|\.netrc|node_modules|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|key|p12|pfx|jks|keystore)|__proto__|prototype|constructor)$/i;
const fieldPattern=String.raw`(?:\b|_)(?:authorization|(?:access|refresh|auth)?token|password|passwd|passcode|(?:client)?secret|api[-_ ]?key|cookie|private[-_ ]?key)`;
const privateField=new RegExp(fieldPattern+'$','i');
const credential=new RegExp(fieldPattern+String.raw`["']?[ \t]*[:=][ \t]*["']?(?:(?:bearer|basic|token)[ \t]+)?([^\s"',{}]+)`,'gi');
const sensitive=/-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:bearer|basic)[ \t]+(?!\$\{)[a-z0-9._~+/-]{8,}|https?:\/\/[^\s/]*@|\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_\w{30,}|sk-[\w-]{25,})/i;

function reject(name:string):never {throw Error('Possible private material in '+name+'. Use a named binding.');}

// A step that remembers a cookie holds its name and nothing else, and a name is no credential. A cookie
// that is set carries a value: only a reference or a short plain word for an ordinary cookie is let through.
const sessionName = /(?:sess|sid$|auth|jwt|login|user)/i;
const cookieName = (name: string) =>
  /^[\w.$-]{1,64}$/.test(name) && !name.split(/[._-]/).some((part) => part.length >= 12 && (part.match(/\d/g)?.length ?? 0) >= 2);
const openCookie = (name: string, value: string) =>
  cookieName(name) &&
  (/^\$\{[^{}]+\}$/.test(value) ||
    (!privateField.test(name) && !sessionName.test(name) && /^(?:[a-z]{1,12}(?:-[a-z]{1,4})?|\d{1,3})$/i.test(value)));
/** Whether the mapping that starts after `gap` ends here: a closing brace, or a next line that is indented less. */
function mappingEnds(rest: string, flow: boolean, gap: string) {
  if (flow) return /^\s*\}/.test(rest);
  const [same, ...lines] = rest.split('\n');
  const next = lines.find((line) => line.trim() && !line.trim().startsWith('#'));
  return !same!.trim() && gap.includes('\n') && (next === undefined || next.search(/\S/) < gap.length - gap.lastIndexOf('\n') - 1);
}
function dropCookieNames(text: string) {
  return text
    .replace(/\bstore-cookie["']?:[ \t]*(?:true|false)(?=[ \t]*(?:[,}\r\n]|$))/g, 'option: true')
    .replace(
      /\bstoreCookie["']?:(\s*)(\{?)\s*(["']?)cookie\3:[ \t]*(["']?)([^\s"',{}]+)\4(?:[ \t]*(?:,|\r?\n)\s*(["']?)required\6:[ \t]*(?:true|false)\b)?/g,
      (all, gap: string, flow: string, _key, _open, name: string, _required, at: number, whole: string) =>
        cookieName(name) && mappingEnds(whole.slice(at + all.length), !!flow, gap) ? 'step:' : all,
    )
    .replace(
      /\bsetCookie["']?:\s*\{?\s*(["']?)cookie\1:[ \t]*(["']?)([^\s"',{}]+)\2[ \t]*(?:,|\r?\n)\s*(["']?)value\4:[ \t]*(["']?)(\$\{[^{}\n]+\}|[^\s"',{}$]+)\5(?=[ \t]*(?:[,}\r\n]|$))/g,
      (all, _key, _open, name: string, _valueKey, _valueOpen, value: string) => (openCookie(name, value) ? 'step:' : all),
    );
}

// Exempt only whole, unquoted secret references in YAML Use arguments.
// Keep the original text for high-confidence credential and digest checks.
function scanUseBindings(text:string,allowed:(name:string)=>boolean) {
  return text.replace(/^([ \t]*-[ \t]+(?:ai:[ \t]+)?)(["']?)(use[ \t]+[^\r\n]*)$/gim,
    (line,prefix:string,quote:string,body:string)=>{
      body=body.trimEnd();
      if(body.includes('#')||!body.endsWith(quote))return line;
      if(quote)body=body.slice(0,-1);
      const start=/[ \t]with[ \t]+(?=[A-Za-z_]\w*[ \t]*=)/i.exec(body);
      if(!start)return line;
      const at=start.index+start[0].length;
      const args=body.slice(at);
      const arg=/([ \t]*[A-Za-z_]\w*[ \t]*=[ \t]*)("(?:[^"\\]|\\.)*"|[^", \t]+)([ \t]*)(,|$)/gy;
      let result=prefix+quote+body.slice(0,at);
      for(;;){
        const m=arg.exec(args);
        if(!m)return line;
        const name=/^secret:([A-Za-z_]\w*)$/.exec(m[2]!)?.[1];
        result+=m[1]!+(name&&allowed(name)?'$':m[2]!)+m[3]!+m[4]!;
        if(!m[4])return result+quote;
      }
    });
}

export function checkContent(text:string,name:string,uses?:Set<string>) {
  if(sensitive.test(text)) reject(name);
  if(/\.(csv|tsv)$/i.test(name)) {
    const end=text.indexOf('\n');
    const header=end<0?text:text.slice(0,end);
    for(const [field] of header.matchAll(/[^,;\t]+/g)) {
      if(privateField.test(field.trim().replaceAll('"',''))) reject(name);
    }
  }
  const scan=/\.ya?ml$/i.test(name)||name.startsWith('flow-snapshots/')?scanUseBindings(dropCookieNames(text),ref=>{uses?.add(ref);return true;}):text;
  for(const match of scan.matchAll(credential)) {
    // A .proto field number such as `string password = 2;` is not a value.
    if(/\.proto$/.test(name)&&/^\d+;$/.test(match[1]))continue;
    // Flow declarations may type a parameter as secret. Its call site is checked below.
    if(!/^(?:[\w.-]+=)?\$$/.test(match[1])&&match[1]!=='secret'&&!match[1].startsWith('$.')) reject(name);
  }
}

export function readBundleFile(root:string,name:string,remaining:number,uses?:Set<string>) {
  if(name.includes('\\')||/[\0-\x1f:]/.test(name)||name.split('/').some(part=>
    !part||part==='.'||part==='..'||excluded.test(part))) throw Error('Disallowed project file: '+name);
  const path=localFile(root,name);
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.nlink!==1) throw Error('Expected regular project file without hard links: '+name);
    if(stat.size>remaining) throw Error('Journey bundle exceeds 16 MiB');
    const bytes=Buffer.alloc(stat.size);
    for(let offset=0;offset<bytes.length;) {
      const size=readSync(fd,bytes,offset,bytes.length-offset,null);
      if(!size) throw Error('Project file changed during export: '+name);
      offset+=size;
    }
    const after=fstatSync(fd);
    if(after.size!==stat.size||after.ctimeMs!==stat.ctimeMs) throw Error('Project file changed during export: '+name);
    checkContent(bytes.toString('utf8'),name,uses);
    return bytes;
  } finally {closeSync(fd);}
}

// Keep relative targets identical across URL resolution and Locust's host concatenation.
function portableOrigin(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^https?:\/\//.test(value) || !URL.canParse(value) ||
      new URL(value).origin !== value || value.includes('${')) throw Error('Use a canonical HTTP(S) origin without a trailing slash for default-address.');
  return value;
}

function portableTarget(url: string, origin: string): boolean {
  if (/[\s\p{Cc}#\\]/u.test(url) || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(url.split('?')[0]!)) return false;
  if (url.startsWith('/')) return !url.startsWith('//');
  return url === origin || url.startsWith(origin + '/') || url.startsWith(origin + '?');
}

function modifier(name:string) {
  return /^[~^$]/.test(name)||['__proto__','constructor','prototype'].includes(name);
}

function expression(value:string,engine:string) {
  return value.includes('${')||(engine==='Gatling'&&value.includes('#{'));
}

// Generated code must use only the destinations and headers in the reviewed file.
function literalRequest(request:Record<string,unknown>,engine:string,origin?:string) {
  const invalid=():never=>{throw Error('Invalid portable '+engine+' request. Use an absolute HTTP(S) URL or a same-origin path with default-address and literal request fields.');};
  const {url,method,label}=request;
  if(Object.values(request).some(value=>typeof value==='string'&&expression(value,engine))||
    typeof url!=='string'||(origin ? !portableTarget(url,origin) : !/^https?:\/\/[^/?#]/i.test(url)||/[\s\p{Cc}\\#]/u.test(url)||
    /^https?:\/\/[^/?#]*@/i.test(url)||!URL.canParse(url))||
    (method!==undefined&&(typeof method!=='string'||!/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/i.test(method)))||
    (label!==undefined&&(typeof label!=='string'||!label.trim())))invalid();
  if(request.headers!==undefined)literalHeaders(request.headers,engine);
}

function literalHeaders(headers:unknown,engine:string) {
  const names=new Set<string>();
  for(const [name,value] of Object.entries(headers as Record<string,unknown>)){
    const folded=name.toLowerCase();
    if(names.has(folded)||privateField.test(name)||(engine==='Gatling'&&modifier(name))||!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)||
       typeof value!=='string'||expression(value,engine)||/[^\t\x20-\x7e\x80-\xff]|^\s/.test(value))
      throw Error('Invalid portable '+engine+' header. Use unique names and literal public values.');
    names.add(folded);
  }
}

// Keep one interpretation of the flat request list for local generation and
// cloud review. The worker may add a shard offset after admission.
export function validateGatlingRequests(scenario:Record<string,unknown>,name:string,users:number,iterations:number|null) {
  const invalid=():never=>{throw Error('Use literal generated Gatling requests, unique labels, fixed concurrency and either iterations or a timed schedule.');};
  if(!name||name.trim()!==name||name.length>256||modifier(name)||expression(name,'Gatling')||/\p{Cc}/u.test(name)||
    !Number.isSafeInteger(users)||users<1||users>10000||
    (iterations!==null&&(!Number.isSafeInteger(iterations)||iterations<1||users*iterations>2147483647))||
    Object.keys(scenario).some(key=>!['requests','headers','default-address','data-sources','data-offset'].includes(key))||
    !Array.isArray(scenario.requests)||!scenario.requests.length)return invalid();
  const origin=portableOrigin(scenario['default-address']);
  const dataset=scenario['data-sources']===undefined?undefined:querySource(scenario['data-sources'],'Gatling');
  const offset=scenario['data-offset'];
  if(offset!==undefined&&(iterations===null||!dataset||typeof offset!=='number'||!Number.isSafeInteger(offset)||offset<0))invalid();
  const columns=new Set<string>(),labels=new Set<string>();
  if(scenario.headers!==undefined){
    if(!isObject(scenario.headers))return invalid();
    literalHeaders(scenario.headers,'Gatling');
  }
  for(const [index,value] of scenario.requests.entries()){
    const request=typeof value==='string'?{url:value}:value;
    if(!isObject(request)||typeof request.url!=='string')return invalid();
    for(const [key,field] of Object.entries(request)){
      if(key==='headers'?!isObject(field):!['url','label','method','body'].includes(key)||typeof field!=='string')invalid();
    }
    const label=request.label??'request-'+(index+1);
    if(typeof label!=='string'||label.trim()!==label||/\p{Cc}/u.test(label)||labels.has(label))return invalid();
    labels.add(label);
    const url=dataset?queryTarget(request.url,columns,'Gatling'):request.url;
    literalRequest({...request,url},'Gatling',origin);
  }
  if(dataset&&!columns.size)invalid();
  return {dataset,columns};
}

/** Walk the static imports and literal open() calls of a native k6 entry script. */
function k6Dependencies(script:string,read:(path:string)=>string,asset:(path:string)=>void) {
  const seen=new Set([script]);
  let browser=false;
  for(const file of seen) {
    const source=read(file);
    let references;
    try { references=k6References(source,file.endsWith('.ts')); }
    catch { throw Error('Cannot read the k6 script '+file+'. Fix its JavaScript or TypeScript syntax.'); }
    const {imports,opens}=references;
    browser||=imports.some(name=>/^k6\/(?:experimental\/)?browser$/.test(name));
    for(const [targets,module] of [[imports.filter(name=>/^(?:\.{1,2}\/|\/|file:|[a-z]:)/i.test(name)),true],[opens,false]] as const) {
      for(const target of targets) {
        if(/^(?:\/|file:|[a-z]:)/i.test(target)) throw Error('Use a relative path inside the project: '+target);
        const path=posix.join(posix.dirname(file),target);
        asset(path);
        if(module&&/\.[jt]s$/.test(path)) seen.add(path);
      }
    }
  }
  return browser;
}

export function loadTiming(row:Record<string,unknown>,engine:'jmeter'|'locust'|'gatling'|'k6') {
  const yaml=engine==='k6'||engine==='gatling';
  const fail=():never=>{throw Error(engine==='k6'
    ? 'Timed native k6 requires loadSource: yaml, holdFor: 1s–864000s, optional rampUp: 0s–86400s within holdFor and no iterations. '+
      'With loadSource: script set holdFor as the declared duration and omit rampUp and iterations.'
    : 'Timed '+engine+' requires HTTP requests, holdFor: 1s–864000s, optional rampUp: 0s–86400s and at most 864000s combined. Omit iterations. '+
      (yaml?'Set loadSource: yaml.':'Omit loadSource.'));};
  function seconds(input:unknown,max:number) {
    if(typeof input!=='string'||!/^(?:0|[1-9]\d{0,5})s$/.test(input))return fail();
    const value=Number(input.slice(0,-1));
    return value<=max?value:fail();
  }
  if(Object.hasOwn(row,'iterations')||
    (engine==='k6'&&row['load-source']==='script'?Object.hasOwn(row,'ramp-up'):
      yaml?row['load-source']!=='yaml':Object.hasOwn(row,'load-source')))fail();
  const hold=seconds(row['hold-for'],864000);
  const ramp=row['ramp-up']===undefined?0:seconds(row['ramp-up'],86400);
  // Generated requests ramp before the hold. Native k6 includes the ramp in the hold.
  const duration=engine==='k6'?hold:ramp+hold;
  if(!hold||duration>864000||ramp>duration)fail();
  return {durationMs:duration*1000,rampMs:ramp*1000};
}

// Standard load files share the portable manifest with journeys. Read only
// explicitly referenced scripts and datasets, never the surrounding directory or a module.
/** The only reporting that travels with a load plan: passfail rules the runner can parse. */
function passfailOnly(reporting:unknown){
  try {
    if(!Array.isArray(reporting)||!reporting.length)throw 0;
    for(const item of reporting){
      if(!isObject(item)||item.module!=='passfail'||Object.keys(item).some(k=>k!=='module'&&k!=='criteria')||
        !Array.isArray(item.criteria)||!item.criteria.length)throw 0;
      new CriteriaEvaluator(item.criteria);
    }
  }catch{
    throw Error('A load project accepts only reporting entries with module: passfail and a list of valid criteria.');
  }
}

export function loadProject(source:Buffer,entry:string,read?:(path:string)=>string){
  let config,doc;
  const text=source.toString('utf8');
  try {
    doc=parseDocument(text,{logLevel:'silent',prettyErrors:false});
    if(doc.errors.length)return;
    config=doc.toJS({maxAliasCount:100});
  }catch{return;}
  if(!config||typeof config!=='object'||'version' in config||!Array.isArray(config.execution)||
      !config.scenarios||typeof config.scenarios!=='object')return;
  const scenarios=Object.values(config.scenarios);
  // A versionless journey can also have steps. Only an explicit portable
  // execution opts that syntax into the generated load format.
  const generated=scenarios.some(v=>v&&typeof v==='object'&&'steps' in v)&&
    config.execution.some((row:unknown)=>row&&typeof row==='object'&&'executor' in row&&hasPortableSteps(row.executor));
  const jmeterRte=scenarios.some(v=>isObject(v)&&v.protocol==='rte');
  if(!generated&&!jmeterRte&&!scenarios.some(v=>v&&typeof v==='object'&&('requests' in v||'script' in v)))return;
  const sources:Record<string,unknown>=config.scenarios;
  const queryData=config.execution.some((row:unknown)=>isObject(row)&&(row.executor==='locust'||row.executor==='k6')&&
    typeof row.scenario==='string'&&isObject(sources[row.scenario])&&
    ('dataSources' in (sources[row.scenario] as object)||'data-sources' in (sources[row.scenario] as object)));
  const gatlingRequests=config.execution.some((row:unknown)=>isObject(row)&&row.executor==='gatling'&&
    typeof row.scenario==='string'&&isObject(sources[row.scenario])&&'requests' in (sources[row.scenario] as object));
  const timed=config.execution.some((row:unknown)=>isObject(row)&&
    ['holdFor','hold-for','rampUp','ramp-up'].some(key=>Object.hasOwn(row,key)));
  if(generated||queryData||jmeterRte||gatlingRequests||timed){
    const ambiguous=():never=>{throw Error('Use unambiguous portable step YAML with string keys, quoted literals and no aliases or tags.');};
    if(doc.warnings.length)ambiguous();
    visit(doc,{
      Alias(){ambiguous();},
      Node(_,node){if(node.tag||node.anchor)ambiguous();},
      Pair(_,pair){if(!isScalar(pair.key)||typeof pair.key.value!=='string')ambiguous();},
    });
    // The local load runner resolves YAML 1.1 scalars. Never approve a
    // different value here, e.g. a string body that turns into a boolean.
    const classic=parseDocument(text,{...yamlOptions,logLevel:'silent',prettyErrors:false});
    if(classic.errors.length||classic.warnings.length||!isDeepStrictEqual(config,classic.toJS({maxAliasCount:0})))ambiguous();
  }
  config=workloadKeys(config);
  // Only the built-in RTE handler travels with the plan. Arbitrary module
  // options could otherwise change the executable, plugins or JVM settings.
  if(jmeterRte!==Object.hasOwn(config,'modules')||
     (jmeterRte&&!isDeepStrictEqual(config.modules,{jmeter:{'protocol-handlers':{rte:'rte'}}})))
    throw Error('Register only modules.jmeter.protocolHandlers.rte: rte and only for portable JMeter RTE scenarios.');
  const assets=new Set<string>(),names=new Set<string>();
  const invalid=():never=>{throw Error('Use named JMeter or Locust requests, portable JMeter, Locust or Gatling steps, a local k6 .js file or generated k6 or Gatling requests with load-source: yaml. Set concurrency and iterations, or use holdFor for native k6 scripts or explicit JMeter, Locust or Gatling HTTP requests.');};
  const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
  const paths=new Map([[entry.toLowerCase(),entry]]);
  function asset(path:string){
    const folded=path.toLowerCase();
    if(folded===entry.toLowerCase()||(paths.has(folded)&&paths.get(folded)!==path))invalid();
    paths.set(folded,path);
    if(paths.size>101)invalid();
    assets.add(path);
  }
  function csv(list:unknown,jmeter:boolean){
    if(!Array.isArray(list)||!list.length||list.length>100)return invalid();
    const seen=new Set<string>();
    for(const item of list){
      const spec=typeof item==='string'?{path:item}:item;
      if(!record(spec)||(!jmeter&&typeof item!=='string'))return invalid();
      const path=spec.path;
      if(typeof path!=='string'||!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,180}\.csv$/.test(path)||seen.has(path))
        throw Error('Use unique adjacent .csv filenames for portable load data.');
      for(const [key,value] of Object.entries(spec)){
        if(key==='path')continue;
        if(['loop','quoted','random-order'].includes(key)){
          if(typeof value!=='boolean')invalid();
        }else if(['variable-names','delimiter'].includes(key)){
          if(typeof value!=='string'||value.includes('${'))return invalid();
          if(key==='variable-names'&&value.split(',').some(field=>privateField.test(field.trim())))reject(entry);
        }else invalid();
      }
      seen.add(path);
      asset(path);
    }
  }
  function strings(v:unknown,env=false){
    if(!record(v))return invalid();
    for(const [key,value] of Object.entries(v)){
      if(privateField.test(key))reject(entry);
      if(typeof value!=='string'||(env&&!/^(TARGET|TEST_[A-Z0-9_]+)$/.test(key)))invalid();
    }
  }
  const datasets=new Map<string,{columns:Set<string>,engine:QueryEngine}>();
  const csvEngines=new Set<QueryEngine>();
  function queryDataset(dataset:string,columns:Set<string>,engine:QueryEngine){
    if(!columns.size)invalid();
    asset(dataset);
    csvEngines.add(engine);
    const all=datasets.get(dataset)?.columns??new Set<string>();
    for(const column of columns)all.add(column);
    datasets.set(dataset,{columns:all,engine});
  }
  const criteria=Object.hasOwn(config,'reporting');
  if(criteria)passfailOnly(config.reporting);
  const timedScripts=new Set<string>();
  const executions=[];
  let users=0;
  if(!record(config.scenarios)||!Array.isArray(config.execution)||Object.keys(config).some(k=>!['execution','scenarios','modules','reporting'].includes(k))||
    !config.execution.length||config.execution.length>100)return invalid();
  for(const row of config.execution){
    const name=row?.scenario;
    if(typeof name!=='string'||!name||name.trim()!==name||name.length>256||
      Object.keys(row).some(k=>!['scenario','executor','iterations','concurrency','env','load-source','files','hold-for','ramp-up','k6-version'].includes(k))||names.has(name)||!Object.hasOwn(config.scenarios,name)||
      !Number.isSafeInteger(row.concurrency)||row.concurrency<1)invalid();
    const scenario=config.scenarios[name];
    if(!record(scenario))return invalid();
    const nativeK6=row.executor==='k6'&&Object.hasOwn(scenario,'script');
    // The script owns its schedule. concurrency and hold-for are the declared peak and duration.
    const scripted=nativeK6&&row['load-source']==='script';
    if(row['k6-version']!==undefined&&(row.executor!=='k6'||!['1','2'].includes(String(row['k6-version']))))
      throw Error('k6Version must be 1 or 2 on a k6 execution');
    let timing;
    if(scripted||Object.hasOwn(row,'hold-for')||Object.hasOwn(row,'ramp-up')){
      if(nativeK6)timing=loadTiming(row,'k6');
      else {
        const engine=row.executor;
        // The RTE capability covers every JMeter row, even HTTP siblings.
        if(!Object.hasOwn(scenario,'requests')||!(engine==='gatling'||engine==='locust'||(engine==='jmeter'&&!jmeterRte)))
          return invalid();
        timing=loadTiming(row,engine);
      }
    }
    if(!timing&&(!Number.isSafeInteger(row.iterations)||row.iterations<1||
      !Number.isSafeInteger(row.concurrency*row.iterations)))invalid();
    users+=row.concurrency;
    if(users>10000)invalid();
    executions.push({
      name:name as string, executor:(row.executor??'jmeter') as 'jmeter'|'k6'|'locust'|'gatling',
      users:row.concurrency as number, concurrency:row.concurrency as number, iterations:timing?null:row.iterations as number,
      browsers:[],browser:false,...(scripted&&{loadSource:'script' as const}),runtime:false,tunnels:[],durationMs:timing?.durationMs??null,rampMs:timing?.rampMs??0,arrivalRate:null,
    });
    names.add(name);
    // A sibling named ^terminal could delete the terminal scenario during
    // the local configuration merge, even if the sibling uses another engine.
    if((jmeterRte||gatlingRequests||timed)&&(modifier(name)||/\$\{|\p{Cc}/u.test(name)))
      throw Error('Portable '+(jmeterRte?'RTE':gatlingRequests?'Gatling':'timed load')+' requires literal scenario names without configuration modifiers.');
    if(scenario.protocol==='rte'){
      if((row.executor!==undefined&&row.executor!=='jmeter')||row.env!==undefined||
          row.files!==undefined||row['load-source']!==undefined)
        throw Error('Portable RTE requires JMeter execution without files, environment or load-source overrides.');
      validateRteScenario(scenario);
      continue;
    }
    if(Object.hasOwn(scenario,'steps')){
      const executor:unknown=row.executor;
      if(!hasPortableSteps(executor)||Object.keys(row).length!==4||Object.keys(scenario).length!==1||
          /^[~^$]/.test(name))return invalid();
      // Compile only in memory. Generated code is never trusted as an input
      // or added to the archive, including in a mixed-engine workload.
      const generators={jmeter:portableJmeterFiles,locust:portableLocustFiles,gatling:portableGatlingFiles};
      generators[executor](scenario,name,row.concurrency,row.iterations);
      continue;
    }
    if(row.executor==='gatling'){
      if(row['load-source']!=='yaml'||row.files!==undefined||row.env!==undefined||Object.hasOwn(scenario,'data-offset'))return invalid();
      const {dataset,columns}=validateGatlingRequests(scenario,name,row.concurrency,timing?null:row.iterations);
      if(dataset)queryDataset(dataset,columns,'Gatling');
      continue;
    }
    const generatedK6=row.executor==='k6'&&!nativeK6&&row['load-source']==='yaml';
    if(row.files!==undefined&&!nativeK6)invalid();
    if(row['load-source']!==undefined&&!scripted&&(row.executor!=='k6'||row['load-source']!=='yaml'))invalid();
    if(row.executor==='k6'&&!generatedK6){
      const path=scenario?.script;
      if(typeof path!=='string'||!/^(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,180}\/){0,8}[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,180}\.[jt]s$/.test(path)||
          Object.keys(scenario).length!==1)return invalid();
      if(row.env!==undefined)strings(row.env,true);
      asset(path);
      if(timing)timedScripts.add(path);
      if(row.files!==undefined){
        if(!Array.isArray(row.files)||!row.files.length||row.files.length>100||row.files.some((file:unknown)=>typeof file!=='string'||!/\.(?:csv|json|proto|js|ts|xml|graphql)$/.test(file))||new Set(row.files).size!==row.files.length)
          throw Error('List native k6 execution.files as unique relative .csv, .json, .proto, .js, .ts, .xml or .graphql paths.');
        for(const file of row.files)asset(file);
      }
      if(read){
        const browser=k6Dependencies(path,read,asset);
        executions.at(-1)!.browser=browser;
        if(browser&&!scripted)throw Error('A k6/browser script owns its load. Set loadSource: script with concurrency and holdFor.');
      }
    }else{
      const origin=portableOrigin(scenario?.['default-address']);
      const literal=generatedK6||row.executor==='locust'||origin!==undefined;
      const engine=generatedK6?'k6':row.executor==='locust'?'Locust':'JMeter';
      if((row.executor!==undefined&&!['jmeter','locust','k6'].includes(row.executor))||
        (literal&&name.includes('${'))||row.env!==undefined||
        !Array.isArray(scenario?.requests)||!scenario.requests.length||Object.keys(scenario).some(k=>k!=='requests'&&k!=='headers'&&k!=='default-address'&&k!=='data-sources'))return invalid();
      let dataset:string|undefined;
      const columns=new Set<string>();
      if(scenario['data-sources']!==undefined){
        if(engine==='Locust'||engine==='k6'){
          dataset=querySource(scenario['data-sources'],engine);
        }else if(engine==='JMeter')csv(scenario['data-sources'],true);
        else invalid();
      }
      if(scenario.headers!==undefined){
        strings(scenario.headers);
        literalHeaders(scenario.headers,engine);
      }
      for(const value of requestLeaves(scenario.requests,engine,true)){
        const request=typeof value==='string'?{url:value}:value;
        if(!record(request)||typeof request.url!=='string')return invalid();
        for(const [key,value] of Object.entries(request)){
          if(key==='headers')strings(value);
          else if(!['url','label','method','body'].includes(key)||typeof value!=='string')invalid();
        }
        if(dataset)literalRequest({...request,url:queryTarget(request.url,columns,generatedK6?'k6':'Locust')},engine,origin);
        else if(literal)literalRequest(request,engine,origin);
        else if(scenario.headers!==undefined&&request.headers!==undefined)literalHeaders(request.headers,engine);
      }
      if(dataset)queryDataset(dataset,columns,generatedK6?'k6':'Locust');
    }
  }
  if(names.size!==Object.keys(config.scenarios).length)invalid();
  // Failure criteria judge the whole load, so a plan with criteria stays on one worker.
  const maxWorkers=criteria?1:Math.min(...executions.map(e=>e.concurrency));
  return {assets,datasets,timedScripts,plan:{version:2 as const,...(jmeterRte?{jmeterRte:true as const}:{}),...(csvEngines.has('Locust')?{locustCsv:true as const}:{}),
    ...(csvEngines.has('k6')?{k6Csv:true as const}:{}),...(csvEngines.has('Gatling')?{gatlingCsv:true as const}:{}),users,maxWorkers,permissions:[],executions}};
}

/** Snapshot source bytes and static dependencies without resolving credentials or loading tools. */
export function bundleJourney(file:string) {
  file=resolve(file);
  const root=dirname(file);
  if(realpathSync(root)!==root) throw Error('Project directory must not be a symlink');
  const entry=basename(file);
  const uses=new Set<string>();
  const source=readBundleFile(root,entry,16*1024*1024,uses);
  let remaining=16*1024*1024-source.length;
  const load=loadProject(source,entry,name=>readBundleFile(root,name,16*1024*1024,uses).toString('utf8'));
  const assets=load?.assets;
  if(assets){
    const files=Object.fromEntries([entry,...assets].sort().map(name=>{
      const bytes=name===entry?source:readBundleFile(root,name,remaining,uses);
      if(bytes.includes(0)||!Buffer.from(bytes.toString('utf8')).equals(bytes))throw Error('Expected UTF-8 project file: '+name);
      if(uses.size||/\$\{(?:secret|env)\./.test(bytes.toString('utf8')))throw Error('Load archives do not support journey bindings.');
      if(load.timedScripts.has(name)&&/^\s*\/\/ MiniPerf portable k6 v[12]\s*(?:$|\n)/.test(bytes.toString('utf8')))
        throw Error('Generated portable k6 scripts require an iteration count instead of a timed schedule.');
      const data=load.datasets.get(name);
      if(data)queryRows(bytes.toString('utf8'),data.columns,data.engine);
      if(name!==entry)remaining-=bytes.length;
      return [name,bytes.toString('base64')];
    }));
    return {entry,files,bindings:{secret:[],env:[]}};
  }
  const bundle=parseProject(source.toString('utf8'),file);
  const {project,plans}=bundle;

  // Execution may select only part of a project. Include the other scenarios on pull too.
  const scheduled=new Set(plans.map(plan=>plan.name));
  const missing=Object.keys(fields(project.scenarios,'scenarios')).filter(name=>!scheduled.has(name));
  if(missing.length) {
    const execution=missing.map(scenario=>({scenario}));
    plans.push(...parseProject(JSON.stringify({...project,execution}),file).plans);
  }

  const pins=new Map<string,string>(bundle.monitors?.files);
  for(const plan of plans) {
    for(const [name,digest] of Object.entries(dependencyHashes(bundle,plan))) {
      if(name.startsWith('@tool/')) continue;
      if(pins.has(name)&&pins.get(name)!==digest) throw Error('Dependency changed during export: '+name);
      pins.set(name,digest);
    }
  }
  const names=new Set([entry,...pins.keys()]);
  const lock=lockPath(file);
  if(lstatSync(lock,{throwIfNoEntry:false})) names.add(basename(lock));
  const files=Object.fromEntries([...names].sort().map(name=>{
    const bytes=name===entry?source:readBundleFile(root,name,remaining,uses);
    if(name!==entry) remaining-=bytes.length;
    if(pins.has(name)&&pins.get(name)!==createHash('sha256').update(bytes).digest('hex'))
      throw Error('Dependency changed during export: '+name);
    return [name,bytes.toString('base64')];
  }));

  const secret=new Set<string>(),env=new Set<string>();
  const visited=new WeakSet<object>();
  function checkField(key:string,field:unknown) {
    if(privateField.test(key)&&field!=null&&typeof field!=='object'&&
       !/^(?:(?:bearer|basic|token)\s+|[\w.-]+=)?(?:\$\{[^{}]+\}|\$\.[\w.-]+)$/i.test(String(field))) reject(entry);
  }
  function collect(value:unknown) {
    if(value&&typeof value==='object'&&!visited.has(value)) {
      visited.add(value);
      for(const [key,field] of Object.entries(value)) {
        // As in dropCookieNames: the name of a cookie is no credential.
        if(key==='store-cookie'&&typeof field==='boolean') continue;
        if(key==='storeCookie') {
          const name=isObject(field)?Object.keys(field).every(item=>item==='cookie'||item==='required')?field.cookie:undefined:field;
          if(typeof name!=='string'||!cookieName(name)) reject(entry);
          continue;
        }
        if(key==='setCookie'&&isObject(field)) {
          if(!openCookie(String(field.cookie),String(field.value))) reject(entry);
          collect(Object.values(field));
          continue;
        }
        checkField(key,field);
        collect(field);
      }
    }
    if(typeof value==='string') {
      for(const match of value.matchAll(/\$\$\{|\$\{(secret|env)\.([\w.-]+)\}/g)) {
        if(match[1]) (match[1]==='secret'?secret:env).add(match[2]);
      }
    }
  }
  function inspectSteps(steps:unknown[]){
    for(const value of steps){
      const step=fields(value,'step');
      // Ordered query tuples carry the same credentials as mapping entries.
      // Inspect expanded requests only, never pair-shaped JSON or tool inputs.
      if(isObject(step.request)){
        for(const pairs of [step.request.params,step.request.query]){
          if(!Array.isArray(pairs))continue;
          for(const pair of pairs)if(Array.isArray(pair)&&typeof pair[0]==='string')
            checkField(pair[0].trim(),pair[1]);
        }
      }
      // Condition expressions also accept bare paths, e.g. env.SITE. Ask the
      // parser for operands so quoted strings and request fields stay literal.
      const predicate=step.if??step.assert;
      if(typeof predicate==='string'||(predicate&&typeof predicate==='object'&&Object.hasOwn(predicate,'expression'))){
        condition(predicate,path=>{
          const match=/^(env|secret)\.(.+)$/.exec(path);
          if(match)(match[1]==='secret'?secret:env).add(match[2]);
        });
      }
      for(const slot of childSlots(step))inspectSteps(slot.steps);
    }
  }
  collect(project);
  for(const plan of plans){
    collect(plan.steps);
    inspectSteps(plan.steps);
  }
  for(const name of uses)if(!secret.has(name))throw Error('Use calls must resolve every secret reference before export.');
  return {entry,files,bindings:{secret:[...secret].sort(),env:[...env].sort()}};
}
