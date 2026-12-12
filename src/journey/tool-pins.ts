import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {basename,isAbsolute,join,relative,resolve,sep} from 'node:path';

type Fields=Record<string,unknown>;
const record=(v:unknown):v is Fields=>!!v&&typeof v==='object'&&!Array.isArray(v);
const own=(v:unknown,k:string)=>record(v)&&Object.hasOwn(v,k)?v[k]:undefined;

function declaration(value:unknown) {
  const serialized=JSON.stringify(value,(_,v)=>record(v)?
    Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])):v);
  return createHash('sha256').update(serialized).digest('hex');
}

function fileHash(file:string) {
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=fstatSync(fd);
    if(!stat.isFile()) throw Error('Expected regular file');
    const hash=createHash('sha256');
    const buffer=Buffer.allocUnsafe(65536);
    let remaining=stat.size;
    while(remaining>0) {
      const read=readSync(fd,buffer,0,Math.min(remaining,buffer.length),null);
      if(!read) throw Error('Changed during planning');
      hash.update(buffer.subarray(0,read));
      remaining-=read;
    }
    const after=fstatSync(fd);
    if(after.size!==stat.size||after.ctimeMs!==stat.ctimeMs) throw Error('Changed during planning');
    return hash.digest('hex');
  } finally { closeSync(fd); }
}

function references(project:Fields,scenario:Fields,steps:unknown[]) {
  const names=new Set<string>();
  const visited=new WeakSet<object>();
  function add(name:unknown) {
    if(typeof name!=='string'||!name.includes('.')||name.startsWith('.')||name.endsWith('.')) throw Error('Expected namespace.method tool reference');
    const namespace=name.split('.')[0];
    if(namespace.includes('/')||namespace.includes('\\')) throw Error('Invalid tool namespace');
    names.add(namespace);
  }
  function hooks(value:unknown) {
    if(record(value)) for(const entries of Object.values(value)) visit(entries);
  }
  function visit(items:unknown) {
    if(!Array.isArray(items)||visited.has(items)) return;
    visited.add(items);
    for(const step of items) {
      if(!record(step)) continue;
      if(Object.hasOwn(step,'call')) add(step.call);
      if(record(step.ai)&&Array.isArray(step.ai.tools)) for(const tool of step.ai.tools) add(tool);
      hooks(step.hooks);
      for(const field of ['steps','do','then','else']) visit(step[field]);
    }
  }
  hooks(project.hooks);
  hooks(scenario.hooks);
  visit(steps);
  return names;
}

/** Snapshot only the expanded scenario. No imports, subprocesses or network discovery. */
export function toolPins(root:string,project:Fields,scenario:Fields,steps:unknown[]):Record<string,string> {
  const base=realpathSync(root);
  const pins=new Map<string,string>();
  function inside(file:string) {
    const path=relative(base,file);
    return path!=='..'&&!path.startsWith('..'+sep)&&!isAbsolute(path);
  }
  function pin(ref:string) {
    const file=resolve(base,ref);
    if(!inside(file)) throw Error('Outside workspace');
    const target=realpathSync(file);
    if(!inside(target)) throw Error('Outside workspace');
    const key=relative(base,file).split(sep).join('/');
    if(key.startsWith('@tool/')) throw Error('Reserved dependency path');
    if(!pins.has(key)) pins.set(key,fileHash(target));
  }
  function command(exe:unknown,args?:unknown) {
    if(typeof exe!=='string') return;
    // PATH programs and system interpreters belong to the environment, not the bundle.
    if(isAbsolute(exe)?inside(exe):exe.includes('/')||exe.includes(sep)) pin(exe);
    if(!Array.isArray(args)) return;
    let expectsScript=/^(?:node|python[\d.]*|sh|bash|zsh|ruby|perl|tsx)(?:\.exe)?$/i.test(basename(exe));
    for(const arg of args) {
      if(typeof arg!=='string') continue;
      if(['-e','--eval','-c','--command','-m'].includes(arg)) break;
      if(arg.startsWith('-')||/^[\w+.-]+:\/\//.test(arg)) continue;
      const script=expectsScript;
      expectsScript=false;
      if(!script&&!/[.](?:[mc]?[jt]s|py|sh|bash|ps1|rb|jar|exe|cmd|bat)$/i.test(arg)) continue;
      if(!isAbsolute(arg)||inside(arg)) pin(arg);
    }
  }
  for(const name of references(project,scenario,steps)) {
    const raw=own(project.tools,name);
    const tool=typeof raw==='string'?{module:raw}:raw;
    if(!record(tool)) throw Error('Missing tool declaration for '+name);
    const server=typeof tool.mcp==='string'?own(own(project.mcp,'servers'),tool.mcp):undefined;
    if(tool.mcp!==undefined&&!record(server)) throw Error('Missing MCP server for tool '+name);
    try {
      pins.set('@tool/'+name,declaration([tool,server]));
      if(typeof tool.module==='string') pin(tool.module);
      if(typeof tool.python==='string') pin(tool.python);
      if(typeof tool.interpreter==='string') command(tool.interpreter.trim());
      if(typeof tool.command==='string') command(tool.command.trim(),tool.args);
      if(record(server)) command(server.command,server.args);
      if(typeof tool.package==='string') {
        if(!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(tool.package)) throw Error('Invalid package');
        // Pin metadata before resolving the entry, even with restricted package exports.
        pin(join('node_modules',tool.package,'package.json'));
        const entry=createRequire(join(base,'package.json')).resolve(tool.package);
        if(!isAbsolute(entry)) throw Error('Expected installed package');
        pin(entry);
      }
    } catch {
      throw Error('Cannot pin tool '+name+'. Check workspace files and dependencies.');
    }
  }
  return Object.fromEntries([...pins.keys()].sort().map(key=>[key,pins.get(key)!]));
}
