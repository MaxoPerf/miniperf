import {closeSync,openSync,readSync,readFileSync} from 'node:fs';
import {dirname,isAbsolute,relative,resolve,sep} from 'node:path';
import {parseDocument,stringify} from 'yaml';
import {parseCsvRows} from '../csv.js';
import {sniffCsvDelimiter} from '../executors/load/jmeter-csv.js';
import {durationMs} from '../plan.js';
import {workloadJmeterAssertion,workloadJmeterRequest,workloadKeys,workloadTransaction} from '../workload-keys.js';
import {selectsMiniPerf} from './dispatch.js';
import {checkRequest} from './http.js';

type Row=Record<string,unknown>;
const mapping=(value:unknown):value is Row=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** A field that only another engine can run. `path` locates it, `field` names it. */
export interface RequestListNeed {path:string;field:string}
/** Reads up to `max` bytes of a file that the list names, relative to the project folder. Undefined: no such file. */
export type ReadListFile=(path:string,max:number)=>Buffer|undefined;

const fileLimit=8*1024*1024;
const headerLimit=64*1024;
const label=/^[A-Za-z_]\w*$/;
// Literal text that stands for a JMeter expression is kept apart while the address is resolved.
const functionCall=/\$\{__/;

interface Context {
  needs:RequestListNeed[];
  read:ReadListFile|undefined;
  catalog:Row;
  datasets:Row;
  columns:string[];
  variables:Row;
  /** Headers of the selected scenario. Included scenarios use them too. */
  headers:Row;
  cookies:boolean;
  requests:number;
  flat:boolean;
}

/** The text of the whole file is searched for the JMeter expression language, which no step reads. */
function expressions(value:unknown,path:string,ctx:Context):void {
  if(typeof value==='string'){
    if(functionCall.test(value))need(ctx,path,'${__function()}');
  }else if(Array.isArray(value))value.forEach((item,i)=>expressions(item,path+'.'+i,ctx));
  else if(mapping(value))for(const [key,item] of Object.entries(value))expressions(item,path+'.'+key,ctx);
}

const need=(ctx:Context,path:string,field:string)=>{ctx.needs.push({path:path.replace(/^\./,''),field});};
/** Fields of `row` that are not in `allowed` go to `needs`. */
function only(row:Row,allowed:string[],path:string,ctx:Context):void {
  for(const key of Object.keys(row))if(!allowed.includes(key))need(ctx,path+'.'+key,key);
}
/** A flag that must not be on, because no step can do what it asks. */
function unsupportedOn(row:Row,key:string,path:string,ctx:Context):void {
  if(row[key]!==undefined&&row[key]!==false)need(ctx,path+'.'+key,key);
}
const bool=(value:unknown,fallback:boolean)=>typeof value==='boolean'?value:fallback;

function milliseconds(value:unknown,path:string,field:string,ctx:Context):string|undefined {
  if(value===undefined)return;
  try {return Math.floor(durationMs(value))+'ms';}
  catch {need(ctx,path,field);}
}

const escapeRegex=(text:string)=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

function assertion(rule:unknown,path:string,ctx:Context):{checks:Row[];status?:number} {
  const out:{checks:Row[];status?:number}={checks:[]};
  const row:Row=mapping(rule)?workloadJmeterAssertion(rule):{contains:rule};
  only(row,['subject','contains','regexp','whole','not','assume-success'],path,ctx);
  const subject=row.subject??'body';
  if(subject!=='body'&&subject!=='headers'&&subject!=='http-code'){need(ctx,path+'.subject','subject');return out;}
  const values=Array.isArray(row.contains)?row.contains:[row.contains];
  if(!values.length||!values.every(value=>typeof value==='string'&&value.length>0||typeof value==='number'&&Number.isFinite(value))){
    need(ctx,path+'.contains','contains');return out;
  }
  const patterns=values.map(String);
  if(row['assume-success']===true){
    // JMeter lets this check replace the verdict of the status. Only an expected status says the same.
    const code=subject==='http-code'&&patterns.length===1&&row.not!==true?/^\^?([1-5]\d\d)\$?$/.exec(patterns[0]!)?.[1]:undefined;
    if(code===undefined)need(ctx,path+'.assume-success','assume-success');
    else out.status=Number(code);
    return out;
  }
  if(row['assume-success']!==undefined&&typeof row['assume-success']!=='boolean')need(ctx,path+'.assume-success','assume-success');
  const regexp=bool(row.regexp,true),whole=bool(row.whole,false);
  const entry:Row={...(subject==='body'?{}:{subject}),...(row.not===true?{not:true}:{})};
  if(whole)entry.matches=patterns.map(text=>'^(?:'+(regexp?text:escapeRegex(text))+')$');
  else if(regexp)entry.matches=patterns;
  else entry.contains=patterns;
  out.checks.push(entry);
  return out;
}

const jsonPlain=/[\\^$.|?*+()[\]{}]/;
function jsonChecks(raw:unknown,path:string,ctx:Context):Row[] {
  if(raw===undefined)return [];
  if(!Array.isArray(raw)){need(ctx,path,'assert-jsonpath');return [];}
  return raw.map((item,i):Row=>{
    const at=path+'.'+i;
    if(!mapping(item)){need(ctx,at,'assert-jsonpath');return {};}
    only(item,['jsonpath','expected-value','validate','expect-null','invert','regexp'],at,ctx);
    unsupportedOn(item,'expect-null',at,ctx);unsupportedOn(item,'invert',at,ctx);
    const expected=item['expected-value'];
    // A pattern would be compared as text by a step.
    if(typeof expected==='string'&&item.regexp!==false&&jsonPlain.test(expected))need(ctx,at+'.expected-value','expected-value');
    return {jsonpath:item.jsonpath,...(item.validate===undefined?{}:{validate:item.validate}),
      ...(expected===undefined?{}:{'expected-value':expected})};
  });
}

const subjects:Record<string,string>={body:'body',headers:'headers','response-headers':'headers','http-code':'http-code',code:'http-code',url:'url'};
const extractionKeys={
  'extract-jsonpath':['jsonpath','match-no','default'],
  'extract-regexp':['regexp','subject','template','match-no','default'],
  'extract-xpath':['xpath','match-no','default','use-namespaces','ignore-whitespace','validate-xml','use-tolerant-parser'],
  'extract-css-jquery':['expression','attribute','match-no','default'],
} as const;
const shorthandKey={'extract-jsonpath':'jsonpath','extract-regexp':'regexp','extract-xpath':'xpath','extract-css-jquery':'expression'} as const;

function extraction(kind:keyof typeof extractionKeys,raw:unknown,path:string,ctx:Context):Row|undefined {
  if(raw===undefined)return;
  if(!mapping(raw)){need(ctx,path,kind);return;}
  const out:Row={};
  for(const [name,value] of Object.entries(raw)){
    const at=path+'.'+name;
    const cfg:Row=mapping(value)?{...value}:{[shorthandKey[kind]]:value};
    only(cfg,extractionKeys[kind] as unknown as string[],at,ctx);
    const entry:Row={};
    for(const key of extractionKeys[kind]){
      if(cfg[key]===undefined||key==='default')continue;
      if(key==='subject'){
        const subject=subjects[String(cfg.subject).toLowerCase()];
        if(subject===undefined)need(ctx,at+'.subject','subject');else entry.subject=subject;
      }else if(key==='match-no'){
        const wanted=cfg['match-no'];
        // The JSONPath of a step gives one value, which is the only match of a path without [*].
        if(kind==='extract-jsonpath'&&(wanted===0||wanted===1))continue;
        entry[key]=wanted;
      }else if(key==='xpath'||key==='expression'||key==='jsonpath'||key==='regexp')entry[key]=cfg[key];
      else if(key==='validate-xml'||key==='use-tolerant-parser'){if(cfg[key]!==false)need(ctx,at+'.'+key,key);}
      else entry[key]=cfg[key];
    }
    // JMeter writes NOT_FOUND when a path finds nothing. A step without a default fails instead.
    if(cfg.default!==undefined)entry.default=cfg.default;
    else if(kind==='extract-jsonpath')entry.default='NOT_FOUND';
    if(kind==='extract-jsonpath'&&typeof entry.jsonpath==='string'&&entry['match-no']!==undefined)need(ctx,at+'.match-no','match-no');
    out[name]=entry;
  }
  return out;
}

function resolveAddress(raw:string,address:string|undefined,path:string,ctx:Context):string|undefined {
  if(address===undefined){
    if(/^\$\{/.test(raw)||/^https?:\/\//i.test(raw))return raw;
    need(ctx,path+'.url','url');return;
  }
  let marker='miniperfvariable';
  while((raw+address).toLowerCase().includes(marker))marker+='x';
  const variables:string[]=[];
  const masked=raw.replace(/\$\{[^{}]+\}/g,value=>marker+(variables.push(value)-1)+'z');
  try {
    const url=new URL(masked,address);
    if(url.protocol!=='http:'&&url.protocol!=='https:'){need(ctx,path+'.url','url');return;}
    return url.href.replace(new RegExp(marker+'(\\d+)z','g'),(_,index:string)=>variables[Number(index)]!);
  } catch {need(ctx,path+'.url','url');return;}
}

interface Scope {
  scenario:Row;
  address:string|undefined;
  ancestry:string[];
  path:string;
}


/**
 * JMeter puts the text of a variable into the condition and evaluates the result, so both sides are text. The quotes stay in
 * both operands, which keeps a step from comparing a number with a text. Only one comparison, or one variable that holds true
 * or false, reads the same in both.
 */
function textCondition(value:unknown):Row|undefined {
  if(typeof value!=='string')return;
  const variable=String.raw`\$\{[a-zA-Z_][\w-]*(?:\.[\w-]+)*\}`,text=String.raw`"[^"\\]*"|'[^'\\]*'`;
  const side=(operand:string)=>'"'+operand.replace(/^(["'])(.*)\1$/s,'$2')+'"';
  const compared=new RegExp(`^\\s*(${text}|${variable})\\s*(===?|!==?)\\s*(${text}|${variable})\\s*$`).exec(value);
  if(compared)return {actual:side(compared[1]!),[compared[2]!.startsWith('!')?'notEquals':'equals']:side(compared[3]!)};
  if(new RegExp(`^\\s*${variable}\\s*$`).test(value))return {actual:side(value.trim()),equals:'"true"'};
  return;
}

function request(item:Row,scope:Scope,ctx:Context,path:string):Row[] {
  const input=workloadJmeterRequest(item);
  const {scenario}=scope;
  only(input,['url','method','label','headers','body','body-file','upload-files','content-encoding','follow-redirects','think-time',
    'timeout','keepalive','protocol','assert','assert-jsonpath','assert-xpath','extract-boundary','extract-jsonpath','extract-regexp',
    'extract-xpath','extract-css-jquery','jsr223'],path,ctx);
  for(const key of ['assert-xpath','extract-boundary','jsr223'])if(input[key]!==undefined)need(ctx,path+'.'+key,key);
  if(input.protocol!==undefined&&input.protocol!=='http'&&input.protocol!=='https')need(ctx,path+'.protocol','protocol');
  if(input.keepalive===false)need(ctx,path+'.keepalive','keepalive');
  const charset=input['content-encoding']??scenario['content-encoding'];
  if(charset!==undefined&&!(typeof charset==='string'&&/^utf-?8$/i.test(charset)))need(ctx,path+'.content-encoding','content-encoding');
  if(typeof input.url!=='string'||!input.url)return need(ctx,path+'.url','url'),[];
  const url=resolveAddress(input.url,scope.address,path,ctx);
  const method=String(input.method??'GET').toUpperCase();
  if(!/^[A-Z]+$/.test(method))need(ctx,path+'.method','method');
  const headers:Row={};
  const known=new Map<string,string>();
  for(const source of [ctx.headers,mapping(input.headers)?input.headers:{}])for(const [name,value] of Object.entries(source)){
    if(typeof value!=='string'){need(ctx,path+'.headers.'+name,'headers');continue;}
    const old=known.get(name.toLowerCase());
    if(old!==undefined)delete headers[old];
    known.set(name.toLowerCase(),name);headers[name]=value;
  }
  const spec:Row={url};
  if(method!=='GET')spec.method=method;
  if(Object.keys(headers).length)spec.headers=headers;
  const body=input.body;
  const entity=['POST','PUT','PATCH'].includes(method);
  const uploads=input['upload-files'];
  if(uploads!==undefined){
    if(!Array.isArray(uploads)||method!=='POST'||(body!==undefined&&!mapping(body)))need(ctx,path+'.upload-files','upload-files');
    else {
      const multipart:Row={...(mapping(body)?body:{})};
      for(const [i,file] of uploads.entries()){
        const at=path+'.upload-files.'+i;
        if(!mapping(file)||typeof file.param!=='string'||typeof file.path!=='string'){need(ctx,at,'upload-files');continue;}
        only(file,['param','path','mime-type'],at,ctx);
        const bytes=ctx.read?.(file.path,fileLimit);
        if(!bytes||bytes.length>=fileLimit){need(ctx,at+'.path','path');continue;}
        multipart[file.param]={filename:file.path.split(/[\\/]/).pop(),content:bytes.toString('base64'),encoding:'base64',
          ...(typeof file['mime-type']==='string'?{type:file['mime-type']}:{})};
      }
      spec.multipart=multipart;
    }
  }else if(input['body-file']!==undefined){
    const bytes=typeof input['body-file']==='string'?ctx.read?.(input['body-file'],fileLimit):undefined;
    const text=bytes&&bytes.length<fileLimit?bytes.toString('utf8'):undefined;
    // A body that is not text, or an inline body, which JMeter prefers, cannot be told apart from text here.
    if(text===undefined||text.includes('\uFFFD')||!['POST','PUT','PATCH','DELETE'].includes(method))need(ctx,path+'.body-file','body-file');
    else if(body===undefined)spec.body=text;
  }
  if(uploads===undefined&&body!==undefined){
    if(typeof body==='string'){if(method!=='GET')spec.body=body;else if(body)need(ctx,path+'.body','body');}
    else if(mapping(body)){
      const fields=Object.entries(body);
      if(!fields.every(([,value])=>['string','number','boolean'].includes(typeof value)))need(ctx,path+'.body','body');
      else if(entity)spec.form=body;
      else if(method==='GET'||method==='HEAD')spec.query=body;
      else need(ctx,path+'.body','body');
    }else need(ctx,path+'.body','body');
  }
  const timeout=milliseconds(input.timeout??scenario.timeout,path+'.timeout','timeout',ctx);
  if(timeout!==undefined)spec.timeout=timeout;
  const redirects=input['follow-redirects']??scenario['follow-redirects'];
  if(redirects!==undefined&&typeof redirects!=='boolean')need(ctx,path+'.follow-redirects','follow-redirects');
  spec.followRedirects=bool(redirects,true);
  if(!ctx.cookies)spec.cookies=false;
  const think=milliseconds(input['think-time']??scenario['think-time'],path+'.think-time','think-time',ctx);
  if(think!==undefined&&think!=='0ms')spec.thinkTime=think;
  let status:number|undefined;
  const asserts:Row[]=[];
  if(input.assert!==undefined){
    if(!Array.isArray(input.assert))need(ctx,path+'.assert','assert');
    else for(const [i,rule] of input.assert.entries()){
      const found=assertion(rule,path+'.assert.'+i,ctx);
      asserts.push(...found.checks);
      if(found.status!==undefined)status=found.status;
    }
  }
  if(status!==undefined)spec.status=status;
  if(asserts.length)spec.assert=asserts.length===1?asserts[0]:asserts;
  const checks=jsonChecks(input['assert-jsonpath'],path+'.assert-jsonpath',ctx);
  if(checks.length)spec['assert-jsonpath']=checks;
  for(const kind of Object.keys(extractionKeys) as (keyof typeof extractionKeys)[]){
    const found=extraction(kind,input[kind],path+'.'+kind,ctx);
    if(found)spec[kind]=found;
  }
  // The step checker finds selectors and patterns that a step cannot read.
  for(const issue of checkRequest(spec)){
    if(issue.unknown)continue;
    const at=issue.path.map(String);
    need(ctx,path+(at.length?'.'+at.join('.'):''),at.find(key=>!/^\d+$/.test(key))??'request');
  }
  const name=typeof input.label==='string'?input.label:input.url;
  return [{transaction:name,steps:[{label:name,request:spec}]}];
}

function steps(list:unknown,scope:Scope,ctx:Context,path:string):Row[] {
  if(!Array.isArray(list)){need(ctx,path,path.split('.').pop()!);return [];}
  return list.flatMap((entry,index):Row[]=>{
    const at=path+'.'+index;
    const item:Row=typeof entry==='string'?{url:entry}:mapping(entry)?entry:{};
    if(!mapping(entry)&&typeof entry!=='string'){need(ctx,at,'request');return [];}
    if('transaction' in item){
      const group=workloadTransaction(item);
      only(group,['transaction','do','include-timers','force-parent-sample'],at,ctx);
      unsupportedOn(group,'include-timers',at,ctx);unsupportedOn(group,'force-parent-sample',at,ctx);
      if(typeof group.transaction!=='string'||!group.transaction)need(ctx,at+'.transaction','transaction');
      return [{transaction:group.transaction,steps:steps(group.do,scope,ctx,at+'.do')}];
    }
    if('if' in item){
      only(item,['if','then','else'],at,ctx);
      ctx.flat=false;
      const condition=textCondition(item.if);
      if(!condition)need(ctx,at+'.if','if');
      const then=steps(item.then,scope,ctx,at+'.then');
      const otherwise=item.else===undefined?[]:steps(item.else,scope,ctx,at+'.else');
      return [{if:condition??false,then,...(otherwise.length?{else:otherwise}:{})}];
    }
    if('loop' in item){
      only(item,['loop','do'],at,ctx);
      ctx.flat=false;
      const count=item.loop;
      if(!(typeof count==='number'&&Number.isSafeInteger(count)&&count>=0||typeof count==='string'&&/^\$\{[^{}]+\}$/.test(count)))
        need(ctx,at+'.loop','loop');
      return [{repeat:count,steps:steps(item.do,scope,ctx,at+'.do')}];
    }
    if('include-scenario' in item){
      only(item,['include-scenario'],at,ctx);
      ctx.flat=false;
      const target=item['include-scenario'];
      if(typeof target!=='string'||!Object.hasOwn(ctx.catalog,target)||scope.ancestry.includes(target)||!mapping(ctx.catalog[target])){
        need(ctx,at+'.include-scenario','include-scenario');return [];
      }
      const child=ctx.catalog[target] as Row;
      return scenarioSteps(child,{...scope,scenario:child,ancestry:[...scope.ancestry,target],path:'scenarios.'+target},ctx,false);
    }
    for(const key of ['once','action','set-variables','while','foreach'])
      if(key in item){need(ctx,at+'.'+key,key);return [];}
    ctx.requests++;
    return request(item,scope,ctx,at);
  });
}

const scenarioKeys=['requests','default-address','headers','variables','think-time','follow-redirects','timeout','keepalive','content-encoding',
  'retrieve-resources','retrieve-resources-regex','concurrent-pool-size','store-cookie','store-cache','use-dns-cache-mgr','http-defaults',
  'data-sources','force-parent-sample','jsr223','protocol'];

function dataset(source:unknown,path:string,ctx:Context):void {
  const spec:Row=typeof source==='string'?{path:source}:mapping(source)?source:{};
  only(spec,['path','delimiter','variable-names','quoted','loop','random-order'],path,ctx);
  unsupportedOn(spec,'random-order',path,ctx);
  if(spec['variable-names']!==undefined&&spec['variable-names']!=='')need(ctx,path+'.variable-names','variable-names');
  const file=spec.path;
  if(typeof file!=='string'||!file||/\$\{/.test(file)||isAbsolute(file)||relative('.',resolve('.',file)).split(sep)[0]==='..'){
    need(ctx,path+'.path','path');return;
  }
  const bytes=ctx.read?.(file,headerLimit);
  if(!bytes){need(ctx,path+'.path','path');return;}
  const text=bytes.toString('utf8').replace(/^\uFEFF/,'');
  // A step always reads a quoted value as one value.
  if(spec.quoted===false&&text.includes('"'))need(ctx,path+'.quoted','quoted');
  const delimiter=typeof spec.delimiter==='string'&&spec.delimiter?spec.delimiter.replaceAll('\\t','\t').replace(/^tab$/i,'\t'):
    sniffCsvDelimiter(text.slice(0,4096).replace(/\r\n?/g,'\n'));
  // The names of the columns are the first line. A line that fills the whole prefix is not read.
  const line=/^[^\r\n]*/.exec(text)![0];
  let names:string[]|undefined;
  try {[names]=parseCsvRows(line,true,'dataset',{delimiter});}
  catch {names=undefined;}
  if(!names?.length||line.length===text.length&&bytes.length>=headerLimit||new Set(names).size!==names.length||
      !names.every(name=>label.test(name))||names.some(name=>ctx.columns.includes(name))){
    need(ctx,path,'data-sources');return;
  }
  ctx.columns.push(...names);
  const name='data'+ctx.columns.length;
  // Each pass of a user takes the next row, as the one cursor of JMeter does.
  ctx.datasets[name]={file,allocation:'unique-per-iteration',exhaustion:spec.loop===false?'stop':'reuse',
    ...(delimiter===','?{}:{delimiter:delimiter==='\t'?'tab':delimiter})};
  for(const column of names)ctx.variables[column]='${data.'+name+'.'+column+'}';
}

function scenarioSteps(scenario:Row,scope:Scope,ctx:Context,top:boolean):Row[] {
  const {path}=scope;
  only(scenario,scenarioKeys,path,ctx);
  if(scenario.protocol!==undefined&&scenario.protocol!=='http')need(ctx,path+'.protocol','protocol');
  for(const key of ['http-defaults','jsr223','store-cache','use-dns-cache-mgr','force-parent-sample'])
    if(scenario[key]!==undefined&&scenario[key]!==false)need(ctx,path+'.'+key,key);
  if(scenario['retrieve-resources']===true)need(ctx,path+'.retrieve-resources','retrieve-resources');
  if(scenario.keepalive===false)need(ctx,path+'.keepalive','keepalive');
  const address=scenario['default-address']??scope.address;
  if(top&&scenario['store-cookie']!==undefined&&typeof scenario['store-cookie']!=='boolean')need(ctx,path+'.store-cookie','store-cookie');
  if(scenario['data-sources']!==undefined){
    if(!Array.isArray(scenario['data-sources']))need(ctx,path+'.data-sources','data-sources');
    else scenario['data-sources'].forEach((source,i)=>dataset(source,path+'.data-sources.'+i,ctx));
  }
  const inner:Scope={...scope,address:typeof address==='string'?address:undefined};
  if(address!==undefined&&(typeof address!=='string'||!URL.canParse(address)||!/^https?:/i.test(address)))need(ctx,path+'.default-address','default-address');
  return steps(scenario.requests,inner,ctx,path+'.requests');
}

const rowKeys=['executor','scenario','concurrency','iterations','ramp-up','hold-for','throughput'];
const rootKeys=['execution','scenarios','settings','reporting','provisioning'];
const settingKeys=['default-executor','aggregator'];
const local=(value:unknown)=>mapping(value)?value.local:value;

/**
 * Turn a request list into a steps file. `needs` names each field that only another engine can run. A list with an
 * empty `needs` becomes `config`, which has the same load, data and criteria.
 */
export function requestListToSteps(config:unknown,read?:ReadListFile):{config:unknown;needs:RequestListNeed[]} {
  const ctx:Context={needs:[],read,catalog:{},datasets:{},columns:[],variables:{},headers:{},cookies:false,requests:0,flat:true};
  // Two spellings of one key stay an error, as they are for every other file.
  const root:Row=mapping(config)?workloadKeys(structuredClone(config)):{};
  if(!mapping(config)||root.version!==undefined||!mapping(root.scenarios)){
    return {config:undefined,needs:[{path:'',field:mapping(config)&&root.version!==undefined?'version':'scenarios'}]};
  }
  expressions(root,'',ctx);
  only(root,rootKeys,'',ctx);
  if(root.provisioning!==undefined&&root.provisioning!=='local')need(ctx,'provisioning','provisioning');
  const settings=mapping(root.settings)?root.settings:{};
  only(settings,settingKeys,'settings',ctx);
  if(settings.aggregator!==undefined&&settings.aggregator!=='consolidator')need(ctx,'settings.aggregator','aggregator');
  ctx.catalog=root.scenarios;
  const rows=(Array.isArray(root.execution)?root.execution:root.execution===undefined?[]:[root.execution]);
  if(!rows.length)need(ctx,'execution','execution');
  const scenarios:Row={};
  const execution:Row[]=[];
  for(const [index,raw] of rows.entries()){
    const at='execution.'+index;
    if(!mapping(raw)){need(ctx,at,'execution');continue;}
    const row=raw;
    only(row,rowKeys,at,ctx);
    const executor=row.executor??settings['default-executor'];
    if(executor!==undefined&&executor!=='miniperf')need(ctx,at+'.executor','executor');
    let name:string,scenario:unknown;
    if(typeof row.scenario==='string'){name=row.scenario;scenario=ctx.catalog[name];}
    else {name='execution-'+(index+1);scenario=row.scenario;}
    if(!mapping(scenario)){need(ctx,at+'.scenario','scenario');continue;}
    const scope=typeof row.scenario==='string'?'scenarios.'+name:at+'.scenario';
    ctx.requests=0;ctx.flat=true;
    ctx.headers=mapping(scenario.headers)?scenario.headers:{};
    ctx.cookies=scenario['store-cookie']===true;
    if(scenario.headers!==undefined&&!mapping(scenario.headers))need(ctx,scope+'.headers','headers');
    if(scenario.variables!==undefined){
      if(!mapping(scenario.variables))need(ctx,scope+'.variables','variables');
      else for(const [key,value] of Object.entries(scenario.variables)){
        if(!['string','number','boolean'].includes(typeof value))need(ctx,scope+'.variables.'+key,'variables');
        else ctx.variables[key]=typeof value==='boolean'?(value?'True':'False'):String(value);
      }
    }
    if(!Object.hasOwn(scenarios,name))
      scenarios[name]={steps:scenarioSteps(scenario,{scenario,address:undefined,ancestry:[name],path:scope},ctx,true)};
    const out:Row={scenario:name,executor:'http',onFailure:'next-transaction'};
    const users=local(row.concurrency);
    if(users!==undefined){
      if(!Number.isSafeInteger(users)||(users as number)<1)need(ctx,at+'.concurrency','concurrency');else out.concurrency=users;
    }
    if(row.iterations!==undefined){
      if(!Number.isSafeInteger(row.iterations)||(row.iterations as number)<1)need(ctx,at+'.iterations','iterations');else out.iterations=row.iterations;
    }
    const ramp=row['ramp-up'],hold=row['hold-for'];
    try {
      if(ramp!==undefined)durationMs(ramp);
      if(hold!==undefined)durationMs(hold);
    } catch {need(ctx,at+'.ramp-up','ramp-up');}
    if(ramp!==undefined)out.rampUp=ramp;
    if(hold!==undefined)out.holdFor=hold;
    // JMeter keeps looping until the ramp ends when there is a ramp and no iterations.
    else if(ramp!==undefined&&row.iterations===undefined&&durationMs(ramp)>0)out.duration=ramp;
    if(row.throughput!==undefined){
      const rate=Number(local(row.throughput));
      // A step starts whole passes. The rate of requests is the rate of passes times the requests in a pass.
      if(!(rate>0)||!ctx.flat||ctx.requests<1)need(ctx,at+'.throughput','throughput');
      else out.arrivalRate=rate/ctx.requests;
    }
    execution.push(out);
  }
  const reporting:Row[]=[];
  for(const [index,entry] of (Array.isArray(root.reporting)?root.reporting:[]).entries()){
    if(mapping(entry)&&entry.module==='passfail')reporting.push(entry);
    else if(entry!=='final-stats'&&entry!=='console')need(ctx,'reporting.'+index,'reporting');
  }
  const {datasets}=ctx;
  const result:Row={version:1,variablesLifetime:'virtualUser',
    ...(Object.keys(ctx.variables).length?{variables:ctx.variables}:{}),
    ...(Object.keys(datasets).length?{datasets}:{}),
    execution,scenarios,...(reporting.length?{reporting}:{})};
  // Each need is told once, in the order of the file.
  const seen=new Set<string>();
  const needs=ctx.needs.filter(item=>!seen.has(item.path+'\n'+item.field)&&seen.add(item.path+'\n'+item.field));
  return {config:needs.length?undefined:result,needs};
}

/** A prefix of a file inside the folder of the project. */
export function readInProject(root:string):ReadListFile {
  return (path,max)=>{
    const file=resolve(root,path);
    try {
      const fd=openSync(file,'r');
      try {
        const buffer=Buffer.alloc(max);
        const size=readSync(fd,buffer,0,max,0);
        return buffer.subarray(0,size);
      } finally {closeSync(fd);}
    } catch {return;}
  };
}

/** The text of a project file: a request list that selects the MiniPerf engine becomes a steps file. */
export function projectSource(file:string):string {
  const text=readFileSync(file,'utf8');
  if(!/miniperf/i.test(text)||!/requests/.test(text))return text;
  const doc=parseDocument(text,{prettyErrors:false});
  if(doc.errors.length)return text;
  const root:unknown=doc.toJS({maxAliasCount:50});
  if(!selectsMiniPerf(root))return text;
  const {config,needs}=requestListToSteps(root,readInProject(dirname(resolve(file))));
  if(needs.length)throw Error(file+': executor miniperf cannot run '+needs.map(item=>(item.path?item.path+' ':'')+'('+item.field+')').join(', ')+
    '. Remove them or use another executor.');
  return stringify(config);
}
