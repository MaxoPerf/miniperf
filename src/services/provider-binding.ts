import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { parseAllDocuments } from 'yaml';
import { yamlOptions } from '../config.js';
import { monitorInclude } from '../monitor-template.js';
import { workloadKeys } from '../workload-keys.js';
import { HostedClient, type HostedPreview } from './provider.js';

type Role='entrypoint'|'test_asset';
export interface BindingInput {projectDir:string; entrypoint:string; assets?:string[]; testId:string; expectedProjectId:string; expectedWorkspaceId:string}
export interface BindingFile {path:string; filename:string; role:Role; sha256:string; size:number; action:'unchanged'|'upload'|'replace'}
export interface BindingPreview {hosted:HostedPreview; files:BindingFile[]; untouchedRemote:string[]; digest:string}
type RemoteFile={fileId:string; filename:string; fileRole:string; uploadState:string; sha256Hex:string|null; contentType?:string};
const hash=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const types:Record<string,string>={'.yml':'application/x-yaml','.yaml':'application/x-yaml','.json':'application/json','.js':'application/javascript','.mjs':'application/javascript','.ts':'application/typescript','.jmx':'application/xml','.xml':'application/xml','.csv':'text/csv','.txt':'text/plain'};
interface FileReference {path:string; includedConfig:boolean; sha256?:string}
function configurationReferences(content:Buffer, filename:string):FileReference[] {
  const docs = parseAllDocuments(content.toString('utf8'),yamlOptions);
  if (docs.some(doc => doc.errors.length)) throw new Error(`Invalid YAML: ${filename}`);
  const refs:FileReference[] = [];
  function collect(value:unknown) {
    if (typeof value === 'string') refs.push({path:value,includedConfig:false});
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object' && 'path' in value && typeof value.path === 'string') {
      refs.push({path:value.path,includedConfig:false});
    }
  }
  function scenario(value:unknown) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const row = value as Record<string,unknown>;
    collect(row.script);
    collect(row['data-sources']);
  }
  for (const doc of docs) {
    const raw = doc.toJS();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const config = workloadKeys(raw);
    const includes = config['included-configs'];
    if (includes !== undefined) {
      if (!Array.isArray(includes)) throw new Error('included-configs must be a list');
      for (const entry of includes) {
        if (typeof entry === 'string') refs.push({path:entry,includedConfig:true});
        else {
          // Templates are leaf assets. Discovery never expands their bindings or reads the environment.
          const {path,sha256} = monitorInclude(entry);
          refs.push({path,includedConfig:false,sha256});
        }
      }
    }
    if (config.scenarios && typeof config.scenarios === 'object') Object.values(config.scenarios).forEach(scenario);
    const executions = Array.isArray(config.execution) ? config.execution : [config.execution];
    for (const entry of executions) if (entry && typeof entry === 'object') scenario(entry.scenario);
  }
  return refs;
}
async function readInputs(input:Pick<BindingInput,'projectDir'|'entrypoint'|'assets'>):Promise<{files:Omit<BindingFile,'action'>[]; bytes:Map<string,Buffer>}> {
  const root = await realpath(input.projectDir);
  const bytes = new Map<string,Buffer>(), digestByName = new Map<string,string>();
  const files:Omit<BindingFile,'action'>[] = [];
  const configs = new Set<string>();
  const discover = input.assets === undefined;

  async function localPath(path:string) {
    if (!path || isAbsolute(path)) throw new Error('Binding paths must be project-relative');
    const real = relative(root,await realpath(resolve(root,path)));
    if (!real || real === '..' || real.startsWith('..'+sep) || isAbsolute(real)) throw new Error('Binding path escapes project directory');
    return real;
  }
  async function add(path:string, role:Role) {
    const filename = basename(path);
    if (digestByName.has(filename)) throw new Error(`Duplicate uploaded filename: ${filename}`);
    const content = await readFile(resolve(root,path));
    const sha256 = hash(content);
    digestByName.set(filename,sha256);
    bytes.set(path,content);
    files.push({path, filename, role, sha256, size:content.length});
  }
  const entrypoint = await localPath(input.entrypoint);
  await add(entrypoint,'entrypoint');
  if (/\.(ya?ml|json)$/i.test(entrypoint)) configs.add(entrypoint);
  for (const asset of input.assets ?? []) {
    const path = await localPath(asset);
    await add(path,'test_asset');
    if (/\.ya?ml$/i.test(path)) configs.add(path);
  }
  // Set iteration visits newly discovered includes once, including a shared or cyclic include.
  for (const config of configs) {
    for (const ref of configurationReferences(bytes.get(config)!,config)) {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(ref.path)) continue;
      if (ref.path.includes('${') || /[*?{]/.test(ref.path)) throw new Error(`Dynamic file reference cannot be verified: ${config}`);
      if (isAbsolute(ref.path)) throw new Error('Binding paths must be project-relative');
      let path:string;
      try { path = await localPath(relative(root,resolve(root,dirname(config),ref.path))); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Referenced file is unavailable: ${ref.path}`);
        throw error;
      }
      if (discover && (dirname(ref.path) !== '.' || basename(ref.path) !== basename(path))) {
        throw new Error(`Hosted file names are flat; cannot preserve reference ${ref.path} from ${config}`);
      }
      if (!bytes.has(path)) {
        if (!discover) throw new Error(`Referenced file missing from binding: ${ref.path}`);
        await add(path,'test_asset');
      }
      // Check every pin, even when another include already added the file.
      if (ref.sha256 !== undefined && ref.sha256 !== digestByName.get(basename(path))) {
        throw new Error(`Monitor include SHA-256 mismatch: ${ref.path}`);
      }
      if (ref.includedConfig) configs.add(path);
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
  // Check all replacement preconditions before any write. The in-place API preserves id and role.
  for(const file of current.preview.files.filter(file=>file.action==='replace')) {
    const old=current.remote.find(row=>row.filename===file.filename)!;
    const bytes=current.bytes.get(file.path)!;
    const editable=/\.(jmx|ya?ml|json|js|ts|mjs|cjs|py|java|kt|csv|tsv|txt|md|xml|properties|conf|cfg|ini|toml|sh|env|html?|sql|k6|groovy|har)$/i.test(file.filename) || /^text\/|json|xml|yaml|javascript/i.test(old.contentType ?? '');
    let decoded:string; try {decoded=new TextDecoder('utf-8',{fatal:true}).decode(bytes);} catch {throw new Error(`Cannot safely replace binary file: ${file.filename}`);}
    if(old.fileRole!==file.role || old.uploadState!=='ready' || !editable || bytes.length===0 || bytes.length>512*1024 || !Buffer.from(decoded,'utf8').equals(bytes)) throw new Error(`Cannot safely replace file: ${file.filename}`);
  }
  for(const file of current.preview.files) {
    if(file.action==='unchanged') continue;
    const old=current.remote.find(row=>row.filename===file.filename);
    if(old) {
      const content=current.bytes.get(file.path)!.toString('utf8');
      const result=await client.request(`/v1/tests/${input.testId}/files/${encodeURIComponent(old.fileId)}/content`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({content})});
      if(!result || typeof result!=='object' || (result as Record<string,unknown>).fileId!==old.fileId || (result as Record<string,unknown>).sha256Hex!==file.sha256) throw new Error(`Atomic replacement could not be verified: ${file.filename}`);
      continue;
    }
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

export interface FreshBindingInput {
  projectDir:string; entrypoint:string; assets?:string[]; projectId:string; workspaceId:string;
  name:string; engineKind:string; loadProfile:Record<string,unknown>; locationPlan?:Record<string,unknown>; privateDatacenterId?:string;
}
export interface FreshPreview {
  accountId:string; projectId:string; workspaceId:string; name:string; workload:{engineKind:string; loadProfile:Record<string,unknown>; locationPlan?:Record<string,unknown>; privateDatacenterId?:string};
  files:Omit<BindingFile,'action'>[]; cost:'unavailable'; entitlement:'not-verified'; digest:string;
}
/** Test creation has no idempotency for uploaded tests: never retry an ambiguous create. */
export class FreshBinding {
  private creating?:Promise<string>;
  constructor(private readonly client:HostedClient,private readonly input:FreshBindingInput) {}
  private async inspect():Promise<FreshPreview> {
    const i=this.input;
    if (!/^prj-[a-f0-9]{10}$/.test(i.projectId) || !/^ws-[a-f0-9]{10}$/.test(i.workspaceId) || !i.name || !i.engineKind || !i.loadProfile || (!i.locationPlan && !i.privateDatacenterId)) throw new Error('Fresh test requires explicit name, project, workspace, engine, load profile and location');
    const project=await this.client.request(`/v1/projects/${i.projectId}`);
    if (!project || typeof project!=='object' || (project as Record<string,unknown>).workspaceId!==i.workspaceId) throw new Error('Project does not belong to the reviewed workspace');
    const files=(await readInputs(i)).files;
    const workload={engineKind:i.engineKind,loadProfile:i.loadProfile,...(i.locationPlan ? {locationPlan:i.locationPlan} : {}),...(i.privateDatacenterId ? {privateDatacenterId:i.privateDatacenterId} : {})};
    const visible={accountId:this.client.accountId,projectId:i.projectId,workspaceId:i.workspaceId,name:i.name,workload,files,cost:'unavailable' as const,entitlement:'not-verified' as const};
    return {...visible,digest:hash(JSON.stringify({visible,project}))};
  }
  preview():Promise<FreshPreview> {return this.inspect();}
  create(review:FreshPreview, confirmation:{approved:boolean; digest:string}):Promise<string> {
    if(this.creating) return this.creating;
    this.creating=(async()=>{
      if(!confirmation.approved || confirmation.digest!==review.digest) throw new Error('Explicit confirmation of test creation is required');
      const current=await this.inspect();
      if(current.digest!==review.digest) throw new Error('Local files, scope or workload changed after review');
      let result:unknown;
      try {result=await this.client.request('/v1/tests',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({projectId:current.projectId,name:current.name,type:'single',authoringMode:'upload',...current.workload})});}
      catch(error) {throw new Error('Test creation failed or its result is unknown; inspect the project before retrying', {cause:error});}
      if(!result || typeof result!=='object' || typeof (result as Record<string,unknown>).testId!=='string' || !/^tst-[a-f0-9]{10}$/.test((result as {testId:string}).testId)) throw new Error('Test creation result is unknown; inspect the project before retrying');
      return (result as {testId:string}).testId;
    })();
    return this.creating;
  }
}

export interface FreshProvisionerOptions extends BindingProvisionerOptions {
  confirmCreate:(preview:FreshPreview)=>Promise<{approved:boolean; digest:string}>;
  onTestCreated:(testId:string)=>void;
}
export function createFreshBindingProvisioner(name:string,input:FreshBindingInput,options:FreshProvisionerOptions) {
  if(name!=='maxoperf') return undefined;
  const fresh=new FreshBinding(options.client,input);
  let preview:FreshPreview|undefined, created:string|undefined, nested:ReturnType<typeof createBindingProvisioner>;
  return {
    async prepare() {preview=await fresh.preview();},
    async startup() {
      if(!preview) throw new Error('Fresh test preview is unavailable');
      created=await fresh.create(preview,await options.confirmCreate(preview));
      options.onTestCreated(created);
      const binding:BindingInput={projectDir:input.projectDir,entrypoint:input.entrypoint,assets:input.assets,testId:created,expectedProjectId:input.projectId,expectedWorkspaceId:input.workspaceId};
      const bindingPreview=await previewBinding(options.client,binding);
      const expected=JSON.stringify(preview.files), actual=JSON.stringify(bindingPreview.files.map(({action,...file})=>file));
      if(expected!==actual) throw new Error(`Local files changed after test creation; review saved test ${created} before resuming`);
      nested=createBindingProvisioner(name,binding,options);
      if(!nested) throw new Error('Hosted provisioner unavailable');
      await nested.prepare(); await nested.startup();
    },
    async check() {if(!nested) throw new Error('Hosted run has not started');return nested.check();},
    async shutdown() {await nested?.shutdown();},
  };
}
