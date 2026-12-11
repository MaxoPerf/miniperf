import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { parseAllDocuments } from 'yaml';
import { HostedClient, type HostedPreview } from './provider.js';

type Role='entrypoint'|'test_asset';
export interface BindingInput {projectDir:string; entrypoint:string; assets:string[]; testId:string; expectedProjectId:string; expectedWorkspaceId:string}
export interface BindingFile {path:string; filename:string; role:Role; sha256:string; size:number; action:'unchanged'|'upload'|'replace'}
export interface BindingPreview {hosted:HostedPreview; files:BindingFile[]; untouchedRemote:string[]; digest:string}
type RemoteFile={fileId:string; filename:string; fileRole:string; uploadState:string; sha256Hex:string|null};
const hash=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const types:Record<string,string>={'.yml':'application/x-yaml','.yaml':'application/x-yaml','.json':'application/json','.js':'application/javascript','.mjs':'application/javascript','.ts':'application/typescript','.jmx':'application/xml','.xml':'application/xml','.csv':'text/csv','.txt':'text/plain'};
async function readInputs(input:BindingInput):Promise<{files:Omit<BindingFile,'action'>[]; bytes:Map<string,Buffer>}> {
  const root=await realpath(input.projectDir), seen=new Set<string>(), bytes=new Map<string,Buffer>();
  const files:Omit<BindingFile,'action'>[]=[];
  for(const [path,role] of [[input.entrypoint,'entrypoint'],...input.assets.map(path=>[path,'test_asset'])] as [string,Role][]) {
    if(!path || isAbsolute(path)) throw new Error('Binding paths must be project-relative');
    const absolute=await realpath(resolve(root,path)); const rel=relative(root,absolute);
    if(!rel || rel==='..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Binding path escapes project directory');
    const filename=basename(absolute); if(seen.has(filename)) throw new Error(`Duplicate uploaded filename: ${filename}`); seen.add(filename);
    const content=await readFile(absolute); bytes.set(rel,content);
    files.push({path:rel,filename,role,sha256:hash(content),size:content.length});
  }
  // Require every statically referenced local include/script/data source in the reviewed manifest.
  const available=new Set(files.map(f=>f.path));
  for(const file of files.filter(f=>/\.ya?ml$/i.test(f.path))) {
    const docs=parseAllDocuments(bytes.get(file.path)!.toString('utf8'));
    if(docs.some(d=>d.errors.length)) throw new Error(`Invalid YAML: ${file.path}`);
    const refs:string[]=[];
    const paths=(value:unknown) => {if(typeof value==='string') refs.push(value); else if(Array.isArray(value)) value.forEach(paths); else if(value && typeof value==='object') {const row=value as Record<string,unknown>; if(typeof row.path==='string') refs.push(row.path);}};
    for(const doc of docs) {
      const config=doc.toJS() as Record<string,unknown>|null;
      if(!config || typeof config!=='object') continue;
      paths(config['included-configs']);
      const checkScenario=(value:unknown) => {if(value && typeof value==='object' && !Array.isArray(value)) {const scenario=value as Record<string,unknown>; paths(scenario.script); paths(scenario['data-sources']);}};
      if(config.scenarios && typeof config.scenarios==='object') Object.values(config.scenarios).forEach(checkScenario);
      const executions=Array.isArray(config.execution)?config.execution:[config.execution];
      executions.forEach(entry=>{if(entry && typeof entry==='object') checkScenario((entry as Record<string,unknown>).scenario);});
    }
    for(const ref of refs) {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(ref)) continue;
      if (ref.includes('${') || /[*?{]/.test(ref)) throw new Error(`Dynamic file reference cannot be verified: ${file.path}`);
      let real:string; try {real=await realpath(resolve(root,dirname(file.path),ref));} catch {throw new Error(`Referenced file is unavailable: ${ref}`);}
      if(!available.has(relative(root,real))) throw new Error(`Referenced file missing from binding: ${ref}`);
    }
  }
  return {files,bytes};
}
function remoteFiles(value:unknown):RemoteFile[] {
  if (!value || typeof value!=='object' || !Array.isArray((value as {files?:unknown}).files)) throw new Error('Platform file inventory is unavailable');
  return ((value as {files:unknown[]}).files).map(item=>{
    if(!item || typeof item!=='object') throw new Error('Invalid platform file inventory');
    const row=item as Record<string,unknown>;
    if(typeof row.fileId!=='string' || typeof row.filename!=='string' || typeof row.fileRole!=='string' || typeof row.uploadState!=='string' || (row.sha256Hex!==null && typeof row.sha256Hex!=='string')) throw new Error('Invalid platform file inventory');
    return row as RemoteFile;
  }).sort((a,b)=>a.fileId.localeCompare(b.fileId));
}
async function inspect(client:HostedClient,input:BindingInput) {
  const hosted=await client.preview(input.testId);
  if(hosted.projectId!==input.expectedProjectId || hosted.workspaceId!==input.expectedWorkspaceId) throw new Error('Saved test scope does not match the reviewed project and workspace');
  const remote=remoteFiles(await client.request(`/v1/tests/${input.testId}/files`));
  const local=await readInputs(input);
  const files:BindingFile[]=local.files.map(file=>{
    const matches=remote.filter(row=>row.filename===file.filename);
    if(matches.length>1) throw new Error(`Ambiguous platform filename: ${file.filename}`);
    const match=matches[0]; return {...file,action:!match?'upload':match.fileRole===file.role && match.uploadState==='ready' && match.sha256Hex===file.sha256?'unchanged':'replace'};
  });
  const names=new Set(files.map(x=>x.filename));
  const untouchedRemote=remote.filter(row=>!names.has(row.filename)).map(row=>row.filename).sort();
  const review={hosted,files,untouchedRemote,remote};
  return {preview:{hosted,files,untouchedRemote,digest:hash(JSON.stringify(review))},remote,bytes:local.bytes};
}
export async function previewBinding(client:HostedClient,input:BindingInput):Promise<BindingPreview> {return (await inspect(client,input)).preview;}
/** Caller confirms this exact digest; every local and remote input is checked again before the first write. */
export async function applyBinding(client:HostedClient,input:BindingInput,review:BindingPreview,confirmation:{approved:boolean; digest:string}):Promise<void> {
  if (!confirmation.approved || confirmation.digest!==review.digest) throw new Error('Explicit confirmation of the file binding is required');
  const current=await inspect(client,input);
  if(current.preview.digest!==review.digest) throw new Error('Local files or saved test changed after review');
  for(const file of current.preview.files) {
    if(file.action==='unchanged') continue;
    const old=current.remote.find(row=>row.filename===file.filename);
    if(old) await client.request(`/v1/tests/${input.testId}/files/${encodeURIComponent(old.fileId)}`,{method:'DELETE'});
    const contentType=types[extname(file.filename).toLowerCase()] ?? 'application/octet-stream';
    const init=await client.request(`/v1/tests/${input.testId}/files/initiate-upload`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({filename:file.filename,contentType,expectedSizeBytes:file.size,fileRole:file.role})});
    if(!init || typeof init!=='object' || typeof (init as Record<string,unknown>).fileId!=='string' || typeof (init as Record<string,unknown>).uploadUrl!=='string') throw new Error('Invalid upload initialization response');
    const {fileId,uploadUrl}=init as {fileId:string; uploadUrl:string};
    await client.putPresigned(uploadUrl,current.bytes.get(file.path)!,contentType);
    await client.request(`/v1/tests/${input.testId}/files/${encodeURIComponent(fileId)}/complete-upload`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sha256Hex:file.sha256})});
  }
}

export interface BindingProvisionerOptions {
  client:HostedClient;
  confirmBinding:(preview:BindingPreview)=>Promise<{approved:boolean; digest:string}>;
  confirmRun:(preview:HostedPreview)=>Promise<{approved:boolean; digest:string; idempotencyKey:string}>;
  onStarted?:(run:{runId:string; status:string})=>void;
}
export function createBindingProvisioner(name:string,input:BindingInput,options:BindingProvisionerOptions) {
  if(name!=='maxoperf') return undefined;
  let preview:BindingPreview|undefined, runId:string|undefined, terminal=false;
  return {
    async prepare() {preview=await previewBinding(options.client,input);},
    async startup() {
      if(!preview) throw new Error('Binding preview is unavailable');
      await applyBinding(options.client,input,preview,await options.confirmBinding(preview));
      const runPreview=await options.client.preview(input.testId);
      if(runPreview.accountId!==preview.hosted.accountId || runPreview.projectId!==input.expectedProjectId || runPreview.workspaceId!==input.expectedWorkspaceId) throw new Error('Saved test scope changed during binding');
      const run=await options.client.submit(runPreview,await options.confirmRun(runPreview));
      runId=run.runId; options.onStarted?.(run);
    },
    async check() {
      if(!runId) throw new Error('Hosted run has not started');
      const state=await options.client.status(runId);
      if(state.status==='passed') {terminal=true;return true;}
      if(state.status==='failed'||state.status==='cancelled') {terminal=true;throw new Error(`Hosted run ${state.status}`);}
      if(typeof state.status!=='string' || !state.status) throw new Error('Hosted run status is unavailable');
      return false;
    },
    async shutdown() {if(runId && !terminal) await options.client.cancel(runId);},
  };
}
