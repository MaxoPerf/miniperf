import {open,realpath} from 'node:fs/promises';
import {basename,extname,isAbsolute,relative,resolve,sep} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {stringify} from 'yaml';
import {isObject,mapping,type RunPlan} from '../plan.js';
import {resolveCloudTarget} from './cloud-discovery.js';

type Row=Record<string,unknown>;
export type CloudWorkload={config:Row;plan:RunPlan;projectDir:string};
type Api={read:(path:string)=>Promise<Row>;write:(path:string,method:string,body?:unknown)=>Promise<Row>};
const list=(v:unknown)=>Array.isArray(v)?v:v===undefined?[]:[v];

const mediaTypes:Record<string,string>={
  '.js':'text/javascript','.mjs':'text/javascript','.csv':'text/csv','.txt':'text/plain',
  '.json':'application/json','.xml':'application/xml','.yaml':'application/yaml','.yml':'application/yaml',
  '.zip':'application/zip','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.pdf':'application/pdf',
};

function resourcePaths(plan:RunPlan,config:Row):Set<string> {
  const paths=new Set<string>(), catalog=mapping(config.scenarios,'scenarios'), visited=new Set<string>();
  function add(value:unknown) {
    if(typeof value!=='string' || !value || value.includes('\0') || /\$\{/.test(value)) throw Error('Cloud resources require literal local file paths');
    paths.add(value);
  }
  function visit(value:unknown,ancestors=new Set<string>()) {
    if(Array.isArray(value)) {for(const item of value) visit(item,ancestors);return;}
    if(!isObject(value)) return;
    if(value.protocol!==undefined && value.protocol!=='http') throw Error('Cloud generated JMeter upload supports the HTTP protocol');
    if(value['body-file']!==undefined) add(value['body-file']);
    for(const field of ['upload-files','data-sources']) for(const item of list(value[field])) add(isObject(item)?item.path:item);
    for(const jsr of list(value.jsr223)) if(isObject(jsr) && jsr['script-file']!==undefined) add(jsr['script-file']);
    if(value['include-scenario']!==undefined) {
      const name=value['include-scenario'];
      if(typeof name!=='string' || !isObject(catalog[name])) throw Error('Missing included cloud scenario');
      if(ancestors.has(name)) throw Error('Recursive cloud scenario inclusion');
      if(!visited.has(name)) {visit(catalog[name],new Set([...ancestors,name]));visited.add(name);}
    }
    for(const key of ['requests','do','then','else']) visit(value[key],ancestors);
  }
  for(const entry of plan.executions) {
    if(entry.settings.executor!==undefined && entry.settings.executor!==entry.executor) throw Error('Cloud workload upload requires canonical executor names');
    if(!['k6','jmeter'].includes(entry.executor)) throw Error('Cloud workload upload supports k6 scripts and generated JMeter scenarios');
    if(entry.executor==='k6') add(entry.scenario.script);
    else {
      if(entry.scenario.script!==undefined || !Array.isArray(entry.scenario.requests)) throw Error('Cloud JMeter upload requires a generated requests scenario');
      visit(entry.scenario,new Set(typeof entry.settings.scenario==='string' ? [entry.settings.scenario] : []));
    }
    if(entry.settings.files!==undefined && !Array.isArray(entry.settings.files)) throw Error('Cloud execution.files must list file paths');
    for(const item of list(entry.settings.files)) add(item);
  }
  return paths;
}
async function collect(work:CloudWorkload) {
  const root=await realpath(work.projectDir), filenames=new Map<string,string>(), replacements=new Map<string,string>(), parts=new Map<string,Blob>();
  let total=0;
  for(const path of resourcePaths(work.plan,work.config)) {
    const real=await realpath(resolve(root,path)),rel=relative(root,real),name=basename(resolve(root,path));
    if(isAbsolute(rel) || rel==='..' || rel.startsWith('..'+sep)) throw Error('Cloud resource is outside the project directory');
    if(name==='taurus.yml' || /[\x00-\x1f\x7f"\\]/.test(name) || filenames.has(name) && filenames.get(name)!==real) throw Error('Reserved or conflicting cloud resource basename');
    replacements.set(path,name);filenames.set(name,real);
    if(parts.has(name)) continue;
    const file=await open(real,'r');
    try {
      const info=await file.stat();
      if(!info.isFile() || info.size>64*1024*1024 || (total+=info.size)>128*1024*1024 || parts.size>=10000) throw Error('Cloud resource must be a regular file within the upload limits');
      const data=Buffer.alloc(info.size);
      let offset=0;
      while(offset<data.length) {const {bytesRead}=await file.read(data,offset,data.length-offset,offset);if(!bytesRead) throw Error('Cloud resource changed during preparation');offset+=bytesRead;}
      const after=await file.stat();
      if(after.size!==info.size || after.mtimeMs!==info.mtimeMs) throw Error('Cloud resource changed during preparation');
      parts.set(name,new Blob([data],{type:mediaTypes[extname(name).toLowerCase()] ?? 'application/octet-stream'}));
    } finally {await file.close();}
  }
  return {parts,replacements};
}
function replacePaths(value:unknown,paths:Map<string,string>):unknown {
  if(typeof value==='string') return paths.get(value) ?? value;
  if(Array.isArray(value)) return value.map(item=>replacePaths(item,paths));
  if(isObject(value)) return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,replacePaths(v,paths)]));
  return value;
}
function makeDocument(work:CloudWorkload,target:Awaited<ReturnType<typeof resolveCloudTarget>>,paths:Map<string,string>,provider:Row) {
  const config=structuredClone(work.config), provision=String(config.provisioning),settings=mapping(config.settings,'settings');
  for(const key of ['artifacts-dir','aggregator','proxy','check-updates','plugins']) delete settings[key];
  const env=mapping(settings.env,'settings.env');
  delete env.TAURUS_ARTIFACTS_DIR;
  for(const [key,value] of Object.entries(env)) if(value===provider.token) delete env[key];
  if(!Object.keys(env).length) delete settings.env;
  const moduleList=(v:unknown)=>list(v).map(x=>typeof x==='string'?{module:x}:mapping(x,'module'));
  const services=moduleList(config.services);
  const report=moduleList(config.reporting).filter(x=>x.module!=='blazemeter');
  const used=new Set([provision,'blazemeter',String(mapping(work.config.settings,'settings').aggregator ?? ''),...work.plan.executions.map(x=>x.executor),
    ...[...services,...report].map(x=>String(x.module))]);
  const modules:Row={};
  for(const [name,value] of Object.entries(mapping(config.modules,'modules'))) {
    const mod={...mapping(value,'module')};
    if(!used.has(name) && !mod['send-to-blazemeter']) continue;
    if(!mod['send-to-blazemeter']) delete mod.class;
    if(['jmeter','ab','gatling','junit','molotov','siege','testng','tsung'].includes(name)) delete mod.path;
    if(name==='jmeter') delete mod['protocol-handlers'];
    if(name==='console') delete mod.disable;
    if([provision,'cloud','blazemeter'].includes(name)) for(const key of ['address','data-address','token','happysocks-address']) delete mod[key];
    if(Object.keys(mod).length) modules[name]=mod;
  }
  const checkLocations=(v:unknown)=>{
    if(!isObject(v) || !Object.keys(v).length || Object.entries(v).some(([k,n])=>!target.available.has(k) || typeof n!=='number' || !Number.isFinite(n) || n<=0))
      throw Error('Invalid or unavailable cloud workload location');
  };
  if(config.locations!==undefined) checkLocations(config.locations);
  const execution=work.plan.executions.map(item=>{
    const row={...item.settings,executor:item.executor};
    const out:Row={...row};
    if(out.locations===undefined && config.locations===undefined) out.locations={[target.defaultLocation]:1};
    else if(out.locations!==undefined) checkLocations(out.locations);
    for(const k of ['concurrency','throughput']) {const v=out[k];if(isObject(v)) {if(v[provision]===undefined || v[provision]===null) delete out[k];else out[k]=v[provision];}}
    if(Array.isArray(out.files) && !out.files.length) delete out.files;
    return out;
  });
  const doc:Row={execution,'local-bzt-version':'N/A'};
  for(const k of ['scenarios','locations','locations-weighted']) if(config[k]!==undefined && (!Array.isArray(config[k]) || config[k].length)) doc[k]=config[k];
  if(provider['dedicated-ips']) doc['dedicated-ips']=true;
  if(Object.keys(settings).length) doc.settings=settings;
  if(services.length) doc.services=services;
  if(report.length) doc.reporting=report;
  if(Object.keys(modules).length) doc.modules=modules;
  const yaml='---\n'+stringify(replacePaths(doc,paths));
  if(typeof provider.token==='string' && provider.token.length>=8 && yaml.includes(provider.token)) throw Error('Cloud provider credential occurs in the workload configuration');
  return yaml;
}
function acknowledge(response:Row) {
  const value=response.result;
  if(response.success===false || value===undefined || value===null || value===false || isObject(value) && value.success===false)
    throw Error('Cloud provider did not acknowledge the workload update');
}
export async function uploadCloudWorkload(work:CloudWorkload,provider:Row,api:Api,signal?:AbortSignal):Promise<string> {
  if(provider['launch-existing-test']===true || provider['test-type']!==undefined && provider['test-type']!=='taurus' ||
     mapping(work.config.settings,'settings').aggregator==='functional-consolidator') throw Error('Cloud upload requires a Taurus performance workload');
  for(const key of ['delete-test-files','dedicated-ips','send-report-email']) if(provider[key]!==undefined && typeof provider[key]!=='boolean') throw Error(`Invalid cloud setting ${key}`);
  const {parts,replacements}=await collect(work);
  const target=await resolveCloudTarget(api.read,provider,true);
  const document=makeDocument(work,target,replacements,provider);
  let test=target.saved;
  if(!test) {
    const created=await api.write('/api/v4/tests','POST',{name:target.name,projectId:target.project.id,configuration:{type:'taurus',plugins:{taurus:{filename:''}}}});
    if(!isObject(created.result) || created.result.projectId!==undefined && String(created.result.projectId)!==String(target.project.id)) throw Error('Cloud test creation result is unknown');
    test=created.result;
  }
  const id=String(test.id ?? '');if(!/^[a-zA-Z0-9_-]+$/.test(id)) throw Error('Cloud test identity unavailable');
  const path='/api/v4/tests/'+id;
  if(provider['delete-test-files']!==false) {
    const previous=(await api.read(path+'/files')).result;
    if(!Array.isArray(previous) || !previous.every(x=>isObject(x)&&typeof x.name==='string' && x.name)) throw Error('Invalid provider file inventory');
    if(previous.length) {
      const query=new URLSearchParams(previous.map(x=>['fileName',x.name]));
      acknowledge(await api.write(path+'/delete-file?'+query,'POST'));
    }
  }
  const files=[...parts];
  for(let offset=0;offset<Math.max(1,files.length);offset+=50) {
    const form=new FormData();
    if(!offset) form.append('script',new Blob([document],{type:'application/yaml'}),'taurus.yml');
    for(const [i,[name,bytes]] of files.slice(offset,offset+50).entries()) form.append('files['+i+']',bytes,name);
    acknowledge(await api.write(path+'/files','POST',form));
  }
  for(const body of [{configuration:{executionType:provider['cloud-mode'] ?? null}},{shouldSendReportEmail:provider['send-report-email'] ?? false},
    {overrideExecutions:[]},{configuration:{scriptType:'taurus'}}]) acknowledge(await api.write(path,'PATCH',body));
  const validation=(await api.write(path+'/validate','POST',{files:[{fileName:'taurus.yml'}],performDataMerge:false})).result;
  if(!isObject(validation) || validation.success!==true) throw Error('Cloud workload validation was rejected');
  for(let poll=0;poll<100;poll++) {
    const checks=(await api.read(path+'/validations')).result;
    if(!Array.isArray(checks)) throw Error('Invalid cloud validation response');
    if(checks.some(x=>isObject(x)&&x.fileName==='taurus.yml'&&x.status===100)) return id;
    if(poll<99) await delay(1000,undefined,{signal});
  }
  throw Error('Cloud workload validation did not complete');
}
