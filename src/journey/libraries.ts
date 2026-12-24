/** Vendor a reviewed code library into libraries/NAME so ordinary tool pins and bundles cover it. */
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,rm,rename,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {parseArgs} from '../cli-options.js';

export interface LibraryFile {path:string; bytes:Buffer}

const help=`miniperf project add-library NAME [project.yaml] --git URL --commit SHA [--path DIR] [--apply --revision SHA256] [--json]
miniperf project add-library NAME [project.yaml] --library NAME[@VERSION] [--apply --revision SHA256] [--json]`;
const maxFiles=256,maxBytes=8*1024*1024;
const sha=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const segment=/^[\p{L}\p{N}_@-][\p{L}\p{N}_.@ -]{0,199}$/u;
const reserved=/^(?:node_modules|library\.json|__proto__|constructor|prototype|.*\.(?:pem|key|p12|pfx|jks|keystore)|(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?)$/i;
/** Hidden files, installed packages and key material never enter a project. */
function wanted(path:string){
  const parts=path.split('/');
  if(parts.some(part=>part.startsWith('.')||reserved.test(part)))return false;
  if(path.length>400||parts.some(part=>!segment.test(part)||/[ .]$/.test(part)))throw Error('Unsafe library path');
  return true;
}
export function librarySet(files:LibraryFile[]){
  const seen=new Set<string>();
  let size=0;
  const kept=files.filter(file=>wanted(file.path)).sort((a,b)=>a.path<b.path?-1:1);
  for(const file of kept){
    if(seen.has(file.path.toLowerCase()))throw Error('Duplicate library path');
    seen.add(file.path.toLowerCase());
    size+=file.bytes.length;
  }
  if(!kept.length||kept.length>maxFiles||size>maxBytes)throw Error('A library needs 1 to 256 files within 8 MiB. Narrow it with --path.');
  return kept;
}

/** The checked Git source of a library, as library.json records it. */
export function gitSource({git:url,commit,path}:{git:string;commit:string;path?:string}){
  const sub=(path??'').replace(/\/+$/,'');
  // Only network and file transports. Remote helpers such as ext:: can run commands.
  // The URL is printed and committed in library.json, so it must not be able to hold a secret.
  const parsed=URL.parse(url);
  if(!/^(?:(?:https|ssh|file):\/\/|[\w.-]+@[\w.-]+:)[^\s\\]+$/.test(url)||url.includes('://')&&!parsed||
      parsed&&(parsed.password||parsed.search||parsed.hash||parsed.username&&parsed.protocol!=='ssh:'))
    throw Error('Use an https, ssh or file Git URL without credentials, query or fragment. Configure credentials in Git.');
  if(!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit))throw Error('--commit needs a full commit SHA, not a branch or tag');
  if(sub&&sub.split('/').some(part=>!segment.test(part)))throw Error('--path must be a directory inside the repository');
  return {git:url,commit,...sub&&{path:sub}};
}

async function gitFiles({git:url,commit,path:sub=''}:ReturnType<typeof gitSource>){
  const repo=await mkdtemp(join(tmpdir(),'miniperf-library-'));
  const git=async(...args:string[])=>(await promisify(execFile)('git',['-C',repo,...args],
    {encoding:'buffer',timeout:120000,maxBuffer:maxBytes+1024*1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}})).stdout;
  try{
    try{
      await git('init','-q','--bare');
      await git('fetch','-q','--depth','1','--no-tags','--',url,commit);
    }catch{throw Error('Cannot fetch that commit. Check the URL, your Git access and the SHA.');}
    // Read blobs directly. No checkout means no hooks, filters or symlinks on disk.
    let listing:Buffer;
    try{listing=await git('ls-tree','-r','-z','-l','--full-tree',commit+':'+sub);}
    catch{throw Error('--path must be a directory inside the repository');}
    const entries=listing.toString('utf8').split('\0').filter(Boolean).map(line=>{
      const [info,path]=line.split('\t');
      const [mode,,object,size]=info.split(/ +/);
      return {mode,object,size:Number(size),path};
    }).filter(entry=>wanted(entry.path));
    if(entries.some(entry=>entry.mode!=='100644'&&entry.mode!=='100755'))throw Error('Library contains a link or submodule. Narrow it with --path.');
    if(entries.length>maxFiles||entries.reduce((sum,entry)=>sum+entry.size,0)>maxBytes)
      throw Error('A library needs 1 to 256 files within 8 MiB. Narrow it with --path.');
    const files:LibraryFile[]=[];
    for(const entry of entries)files.push({path:entry.path,bytes:await git('cat-file','blob',entry.object)});
    return files;
  }finally{await rm(repo,{recursive:true,force:true});}
}

export async function addLibrary(args:string[]){
  const str={type:'string'} as const,flag={type:'boolean'} as const;
  const {values:v,positionals:[name,project='miniperf.yaml',...extra]}=parseArgs({args,allowPositionals:true,options:{
    git:str,commit:str,path:str,library:str,revision:str,apply:flag,json:flag,help:{...flag,short:'h'},
  }});
  if(v.help){console.log(help);return 0;}
  if(!name||extra.length||!/^[a-zA-Z0-9_][\w-]{0,62}$/.test(name)||reserved.test(name)||!!v.git===!!v.library||
      !v.git!==!v.commit||v.path!==undefined&&!v.git||!!v.apply!==(v.revision!==undefined))
    throw Error(help);
  const root=dirname(resolve(project));
  await stat(resolve(project)).catch(()=>{throw Error('Project file not found');});
  let source:Record<string,unknown>,files:LibraryFile[];
  if(v.git){
    const checked=gitSource({git:v.git,commit:v.commit!,path:v.path});
    files=librarySet(await gitFiles(checked));
    source=checked;
  }else{
    const {workspaceLibrary}=await import('../services/maxoperf-library.js');
    const found=await workspaceLibrary(v.library!);
    files=librarySet(found.files);
    source={library:found.name,version:found.version};
  }
  const listed=files.map(file=>({path:file.path,sha256:sha(file.bytes)}));
  const revision=sha(JSON.stringify([name,source,listed]));
  const target=join(root,'libraries',name);
  if(v.apply){
    if(revision!==v.revision)throw Error('Library or selection changed. Review it again.');
    if(await stat(target).then(()=>true,()=>false))throw Error('libraries/'+name+' already exists. Review and remove it first.');
    await mkdir(dirname(target),{recursive:true});
    const staged=await mkdtemp(join(dirname(target),'.'+name+'-'));
    try{
      for(const file of files){
        await mkdir(dirname(join(staged,file.path)),{recursive:true});
        await writeFile(join(staged,file.path),file.bytes,{flag:'wx'});
      }
      await writeFile(join(staged,'library.json'),JSON.stringify({...source,files:listed},null,2)+'\n',{flag:'wx'});
      await rename(staged,target);
    }finally{await rm(staged,{recursive:true,force:true});}
  }
  const result={name,...source,directory:'libraries/'+name,files:listed,revision,applied:!!v.apply};
  if(v.json)console.log(JSON.stringify((await import('../schemas/index.js')).published('library-add',result)));
  else console.log([(v.apply?'Added':'Preview')+' libraries/'+name,...listed.map(file=>'  '+file.path),'Revision '+revision,
    'Declare a tool such as: tools: {'+name+': libraries/'+name+'/FILE}'].join('\n'));
  return 0;
}
