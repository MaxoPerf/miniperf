import {childSlots} from './control.js';
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,openSync,readFileSync,readSync,realpathSync,statSync} from 'node:fs';
import {createRequire} from 'node:module';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

type Fields=Record<string,unknown>;
const record=(v:unknown):v is Fields=>!!v&&typeof v==='object'&&!Array.isArray(v);
const own=(v:unknown,k:string)=>record(v)&&Object.hasOwn(v,k)?v[k]:undefined;
/** A `plugins` entry is a file when it is written as a path. Everything else is a package name. */
export const isPluginFile=(entry:string)=>entry.startsWith('.')||isAbsolute(entry);
/** An entry the caller passes (`--plugin`, SDK `plugins`) is also a file when it names one, as a shell completes it.
 *  Only a path or a module file name counts, so a package name stays a package. */
export const isCallerPluginFile=(entry:string)=>isPluginFile(entry)||
  /\/|\.(?:ts|mts|js|mjs|cjs)$/.test(entry)&&!!statSync(entry,{throwIfNoEntry:false})?.isFile();

function declaration(value:unknown) {
  const serialized=JSON.stringify(value,(_,v)=>record(v)?
    Object.fromEntries(Object.keys(v).sort().map(key=>[key,v[key]])):v);
  return createHash('sha256').update(serialized).digest('hex');
}

function fileHash(file:string,capture=false) {
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=fstatSync(fd);
    if(!stat.isFile()) throw Error('Expected regular file');
    if(capture&&stat.size>8*1024*1024) throw Error('Tool source too large');
    const source=capture?Buffer.allocUnsafe(stat.size):undefined;
    const hash=createHash('sha256');
    const buffer=Buffer.allocUnsafe(65536);
    let remaining=stat.size;
    while(remaining>0) {
      const read=readSync(fd,buffer,0,Math.min(remaining,buffer.length),null);
      if(!read) throw Error('Changed during planning');
      source?.set(buffer.subarray(0,read),stat.size-remaining);
      hash.update(buffer.subarray(0,read));
      remaining-=read;
    }
    const after=fstatSync(fd);
    if(after.size!==stat.size||after.ctimeMs!==stat.ctimeMs) throw Error('Changed during planning');
    return {digest:hash.digest('hex'),text:source?.toString('utf8')};
  } finally { closeSync(fd); }
}

const isScript=/\.(?:[mc]?[jt]s|[jt]sx)$/i;
const requireParser=createRequire(import.meta.url);

// Inspect syntax only. Never load a compiler configuration, plugin or project module.
function localImports(file:string,text:string) {
  const parser:typeof import('@babel/parser')=requireParser('@babel/parser');
  const source=parser.parse(text,{sourceType:'unambiguous',createImportExpressions:true,
    allowReturnOutsideFunction:true,plugins:/[jt]sx$/i.test(file)?['typescript','jsx']:['typescript']});
  const imports:{path:string;commonJS:boolean;directory:boolean}[]=[];
  function add(spec:unknown,commonJS=false) {
    const ref=record(spec)&&spec.type==='StringLiteral'?spec.value:
      record(spec)&&spec.type==='TemplateLiteral'&&Array.isArray(spec.quasis)&&spec.quasis.length===1?
        spec.quasis[0].value.cooked:undefined;
    if(typeof ref!=='string') throw Error('Use literal tool imports');
    if(ref.startsWith('node:')) return;
    if(!ref||ref.includes('\\')||isAbsolute(ref)||/^[\w+.-]+:/.test(ref)) throw Error('Unsafe import');
    // Bare npm and built-in specifiers are not workspace-relative paths.
    if(!/^\.\.?(?:\/|$)/.test(ref)) return;
    const path=commonJS?resolve(dirname(file),ref):fileURLToPath(new URL(ref,pathToFileURL(file)));
    imports.push({path,commonJS,directory:/(?:^|\/)\.{0,2}$/.test(ref)});
  }
  function visit(node:unknown) {
    if(Array.isArray(node)){node.forEach(visit);return;}
    if(!record(node)||!node.type) return;
    if(node.type==='ImportDeclaration'&&node.importKind!=='type') add(node.source);
    if((node.type==='ExportNamedDeclaration'||node.type==='ExportAllDeclaration')&&node.exportKind!=='type'&&node.source) add(node.source);
    if(node.type==='TSImportEqualsDeclaration'&&node.importKind!=='type'&&
        own(node.moduleReference,'type')==='TSExternalModuleReference') add(own(node.moduleReference,'expression'),true);
    if(node.type==='ImportExpression') add(node.source);
    if(node.type==='CallExpression'&&record(node.callee)&&Array.isArray(node.arguments)) {
      const callee=node.callee;
      const moduleRequire=callee.type==='MemberExpression'&&!callee.computed&&
        own(callee.object,'name')==='module'&&own(callee.property,'name')==='require';
      if(moduleRequire||(callee.type==='Identifier'&&callee.name==='require')) add(node.arguments[0],true);
    }
    for(const child of Object.values(node)) visit(child);
  }
  visit(source);
  return imports;
}

export function referencedToolNamespaces(project:Fields,scenario:Fields,steps:unknown[],first?:Map<string,string>) {
  const names=new Set<string>();
  const visited=new WeakSet<object>();
  function add(name:unknown,path:string) {
    if(typeof name!=='string'||!name.includes('.')||name.startsWith('.')||name.endsWith('.')) throw Error('Expected namespace.method tool reference');
    const namespace=name.split('.')[0];
    if(namespace.includes('/')||namespace.includes('\\')) throw Error('Invalid tool namespace');
    if(!names.has(namespace))first?.set(namespace,path);
    names.add(namespace);
  }
  function hooks(value:unknown,path='') {
    if(record(value)) for(const entries of Object.values(value)) visit(entries,'',path);
  }
  function visit(items:unknown,parent:string,owner?:string) {
    if(!Array.isArray(items)||visited.has(items)) return;
    visited.add(items);
    for(const [index,step] of items.entries()) {
      const path=owner??parent+'['+index+']';
      if(!record(step)) continue;
      if(Object.hasOwn(step,'call')) add(step.call,path);
      if(record(step.ai)&&Array.isArray(step.ai.tools)) for(const tool of step.ai.tools) add(record(tool)?tool.call:tool,path);
      hooks(step.hooks,path);
      for(const slot of childSlots(step)) visit(slot.steps,path+'.'+slot.key,owner);
    }
  }
  hooks(project.hooks);
  hooks(scenario.hooks);
  visit(steps,'steps');
  return names;
}

// Tool packages are loaded with import(), so an entry published only for "import" must resolve
// too. createRequire applies the "require" conditions and refuses such a package.
export function packageEntry(base:string,name:string):string {
  const require=createRequire(join(base,'package.json'));
  try { return require.resolve(name); }
  catch(error) {
    if((error as NodeJS.ErrnoException).code!=='ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
    for(const modules of require.resolve.paths(name)??[]) {
      const directory=join(modules,name);
      let manifest:unknown;
      try { manifest=JSON.parse(readFileSync(join(directory,'package.json'),'utf8')); }
      catch { continue; }
      const exported=own(manifest,'exports');
      const target=importTarget(own(exported,'.')??exported);
      if(target?.startsWith('./')&&!relative(directory,resolve(directory,target)).startsWith('..'))
        return realpathSync(resolve(directory,target));
      throw error;
    }
    throw error;
  }
}

function importTarget(value:unknown):string|undefined {
  if(typeof value==='string') return value;
  if(!record(value)) return;
  // Condition order in the manifest decides, as it does in Node.js.
  for(const [condition,next] of Object.entries(value)) {
    if(condition!=='node'&&condition!=='import'&&condition!=='default') continue;
    const target=importTarget(next);
    if(target) return target;
  }
}

/** Snapshot only the expanded scenario. No imports, subprocesses or network discovery. */
export function toolPins(root:string,project:Fields,scenario:Fields,steps:unknown[],use?:(key:string,path:string)=>void,plugins:string[]=[]):Record<string,string> {
  const base=realpathSync(root);
  const pins=new Map<string,string>();
  const first=new Map<string,string>();
  let owner='';
  function inside(file:string) {
    const path=relative(base,file);
    return path!=='..'&&!path.startsWith('..'+sep)&&!isAbsolute(path);
  }
  const pending:ReturnType<typeof localImports>=[];
  const inspected=new Set<string>();
  function pin(ref:string,kind:'auto'|'module'|'manifest'='auto') {
    const file=resolve(base,ref);
    if(!inside(file)) throw Error('Outside workspace');
    const target=realpathSync(file);
    if(!inside(target)) throw Error('Outside workspace');
    const key=relative(base,file).split(sep).join('/');
    if(key.startsWith('@tool/')) throw Error('Reserved dependency path');
    const manifest=kind==='manifest';
    const asModule=kind==='module'?!/\.(?:json|node|wasm)$/i.test(target):isScript.test(target);
    const inspect=!manifest&&asModule&&!inspected.has(target);
    use?.(key,owner);
    if(!inspect&&!manifest&&pins.has(key)) return;
    const {digest,text}=fileHash(target,inspect||manifest);
    if(pins.has(key)&&pins.get(key)!==digest) throw Error('Dependency changed');
    pins.set(key,digest);
    if(inspect) {
      inspected.add(target);
      for(const dependency of localImports(target,text!)) pending.push(dependency);
    }
    return text;
  }

  // Resolve only local CommonJS paths. Node's general resolver can read package
  // metadata beyond the workspace and reuse cached lookups after a file changes.
  function resolveRequire(path:string,directory:boolean) {
    if(!inside(path)) throw Error('Outside workspace');
    function asFile(base:string,index=false) {
      if(!inside(base)) throw Error('Outside workspace');
      for(const suffix of index?['.js','.json','.node']:['','.js','.json','.node']) {
        const candidate=base+suffix;
        if(!inside(candidate)) continue;
        const stat=statSync(candidate,{throwIfNoEntry:false});
        if(!stat) continue;
        if(!inside(realpathSync(candidate))) throw Error('Outside workspace');
        if(stat.isFile()) return candidate;
        if(!stat.isDirectory()) throw Error('Expected regular file');
      }
    }
    const exact=!directory&&asFile(path);
    if(exact) return exact;
    const manifest=join(path,'package.json');
    if(statSync(manifest,{throwIfNoEntry:false})?.isFile()) {
      const main=own(JSON.parse(pin(manifest,'manifest')!),'main');
      if(typeof main==='string'&&main) {
        const entry=resolve(path,main);
        const file=asFile(entry)??asFile(join(entry,'index'),true);
        if(file) return file;
      }
    }
    const index=asFile(join(path,'index'),true);
    if(!index) throw Error('Missing local dependency');
    return index;
  }
  function command(exe:unknown,args?:unknown) {
    if(typeof exe!=='string') return;
    // PATH programs and system interpreters belong to the environment, not the bundle.
    if(isAbsolute(exe)?inside(exe):exe.includes('/')||exe.includes(sep)) pin(exe);
    if(!Array.isArray(args)) return;
    const node=/^(?:node|tsx)(?:\.exe)?$/i.test(basename(exe));
    let expectsScript=/^(?:node|python[\d.]*|sh|bash|zsh|ruby|perl|tsx)(?:\.exe)?$/i.test(basename(exe));
    for(const arg of args) {
      if(typeof arg!=='string') continue;
      if(['-e','--eval','-c','--command','-m'].includes(arg)) break;
      if(arg.startsWith('-')||/^[\w+.-]+:\/\//.test(arg)) continue;
      const script=expectsScript;
      expectsScript=false;
      if(!script&&!/[.](?:[mc]?[jt]s|py|sh|bash|ps1|rb|jar|exe|cmd|bat)$/i.test(arg)) continue;
      if(!isAbsolute(arg)||inside(arg)) pin(arg,script&&node?'module':'auto');
    }
  }
  function follow() {
    while(pending.length) {
      const {path,commonJS,directory}=pending.pop()!;
      pin(commonJS?resolveRequire(path,directory):path,'module');
    }
  }
  // Project plugin files are part of the revision. They are parsed here, never imported.
  for(const file of plugins) {
    try { pin(file,'module'); follow(); }
    catch {
      throw Error('Cannot pin plugin file '+file+'. Check that it and its imports are files in the journey folder, with literal imports.');
    }
  }
  // Namespaces are visited in source order. The first importer also owns
  // dependencies shared through the transitive module cache.
  for(const name of referencedToolNamespaces(project,scenario,steps,first)) {
    owner=first.get(name)!;
    use?.('@tool/'+name,owner);
    const raw=own(project.tools,name);
    const tool=typeof raw==='string'?{module:raw}:raw;
    if(!record(tool)) throw Error('Missing tool declaration for '+name);
    const server=typeof tool.mcp==='string'?own(own(project.mcp,'servers'),tool.mcp):undefined;
    if(tool.mcp!==undefined&&!record(server)) throw Error('Missing MCP server for tool '+name);
    try {
      pins.set('@tool/'+name,declaration([tool,server]));
      if(typeof tool.module==='string') pin(tool.module,'module');
      if(typeof tool.python==='string') pin(tool.python);
      if(typeof tool.interpreter==='string') command(tool.interpreter.trim());
      if(typeof tool.command==='string') command(tool.command.trim(),tool.args);
      if(record(server)) command(server.command,server.args);
      if(typeof tool.package==='string') {
        if(!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(tool.package)) throw Error('Invalid package');
        // Pin metadata before resolving the entry, even with restricted package exports.
        pin(join('node_modules',tool.package,'package.json'));
        const entry=packageEntry(base,tool.package);
        if(!isAbsolute(entry)) throw Error('Expected installed package');
        pin(entry,'module');
      }
      follow();
    } catch {
      throw Error('Cannot pin tool '+name+'. Check workspace files and dependencies, use literal imports and keep tool source files within 8 MiB.');
    }
  }
  return Object.fromEntries([...pins.keys()].sort().map(key=>[key,pins.get(key)!]));
}
