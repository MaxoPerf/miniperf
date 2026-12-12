import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {basename,dirname,resolve} from 'node:path';
import {lockPath} from './compile.js';
import {dependencyHashes,localFile} from './dependencies.js';
import {fields,parseProject} from './project.js';

const excluded=/^(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|\.npmrc|\.netrc|node_modules|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|key|p12|pfx|jks|keystore)|__proto__|prototype|constructor)$/i;
const fieldPattern=String.raw`(?:\b|_)(?:authorization|(?:access|refresh|auth)?token|password|passwd|passcode|(?:client)?secret|api[-_ ]?key|cookie|private[-_ ]?key)`;
const privateField=new RegExp(fieldPattern+'$','i');
const credential=new RegExp(fieldPattern+String.raw`["']?[ \t]*[:=][ \t]*["']?(?:(?:bearer|basic|token)[ \t]+)?([^\s"',{}]+)`,'gi');
const sensitive=/-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:bearer|basic)[ \t]+(?!\$\{)[a-z0-9._~+/-]{8,}|https?:\/\/[^\s/]*@|\b(?:AKIA[A-Z0-9]{16}|gh[pousr]_\w{30,}|sk-[\w-]{25,})/i;

function reject(name:string):never {throw Error('Possible private material in '+name+'. Use a named binding.');}

function checkContent(text:string,name:string) {
  if(sensitive.test(text)) reject(name);
  if(/\.(csv|tsv)$/i.test(name)) {
    const end=text.indexOf('\n');
    const header=end<0?text:text.slice(0,end);
    for(const [field] of header.matchAll(/[^,;\t]+/g)) {
      if(privateField.test(field.trim().replaceAll('"',''))) reject(name);
    }
  }
  for(const match of text.matchAll(credential)) {
    // Flow declarations may type a parameter as secret. Its call site is checked below.
    if(!/^(?:[\w.-]+=)?\$$/.test(match[1])&&match[1]!=='secret'&&!match[1].startsWith('$.')) reject(name);
  }
}

export function readBundleFile(root:string,name:string,remaining:number) {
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
    checkContent(bytes.toString('utf8'),name);
    return bytes;
  } finally {closeSync(fd);}
}

/** Snapshot source bytes and static dependencies without resolving credentials or loading tools. */
export function bundleJourney(file:string) {
  file=resolve(file);
  const root=dirname(file);
  if(realpathSync(root)!==root) throw Error('Project directory must not be a symlink');
  const entry=basename(file);
  const source=readBundleFile(root,entry,16*1024*1024);
  let remaining=16*1024*1024-source.length;
  const bundle=parseProject(source.toString('utf8'),file);
  const {project,plans}=bundle;

  // Execution may select only part of a project. Include the other scenarios on pull too.
  const scheduled=new Set(plans.map(plan=>plan.name));
  const missing=Object.keys(fields(project.scenarios,'scenarios')).filter(name=>!scheduled.has(name));
  if(missing.length) {
    const execution=missing.map(scenario=>({scenario}));
    plans.push(...parseProject(JSON.stringify({...project,execution}),file).plans);
  }

  const pins=new Map<string,string>();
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
    const bytes=name===entry?source:readBundleFile(root,name,remaining);
    if(name!==entry) remaining-=bytes.length;
    if(pins.has(name)&&pins.get(name)!==createHash('sha256').update(bytes).digest('hex'))
      throw Error('Dependency changed during export: '+name);
    return [name,bytes.toString('base64')];
  }));

  const secret=new Set<string>(),env=new Set<string>();
  const visited=new WeakSet<object>();
  function collect(value:unknown) {
    if(value&&typeof value==='object'&&!visited.has(value)) {
      visited.add(value);
      for(const [key,field] of Object.entries(value)) {
        if(privateField.test(key)&&field!=null&&typeof field!=='object'&&
           !/^(?:(?:bearer|basic|token)\s+|[\w.-]+=)?(?:\$\{[^{}]+\}|\$\.[\w.-]+)$/i.test(String(field))) reject(entry);
        collect(field);
      }
    }
    if(typeof value==='string') {
      for(const match of value.matchAll(/\$\$\{|\$\{(secret|env)\.([\w.-]+)\}/g)) {
        if(match[1]) (match[1]==='secret'?secret:env).add(match[2]);
      }
    }
  }
  collect(project);
  for(const plan of plans) collect(plan.steps);
  return {entry,files,bindings:{secret:[...secret].sort(),env:[...env].sort()}};
}
