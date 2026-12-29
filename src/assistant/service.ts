import type {WorkerGroup} from '../journey/worker-groups.js';
import type { WordsInput, WordsKind } from '../journey/from-words.js';
import {gateMessage,NeedsPage,ProviderRequired} from '../journey/gate.js';
import {shellQuote} from '../journey/failures.js';
import {canPackageApi,nativeApiExecutorList} from '../portable-executors.js';
import {expandNativeApi} from '../journey/api-native-flows.js';
import {InvalidActionSequence,InvalidRuntimeAction} from '../journey/twin.js';
import {DatasetExhausted,prepareDatasets} from '../journey/variables.js';
import {YamlKeyConflict} from '../journey/yaml-keys.js';
import {InvalidGuidance,ActionConflict} from '../journey/source-actions.js';
import {compilationInputs,dependencyHashes} from '../journey/dependencies.js';
import {isMap,isNode,isScalar,isSeq,parseDocument,visit} from 'yaml';
import {privateField} from '../journey/api-native-payload.js';
import {InvalidJourney,InvalidStepAction,explainProject,parseProject,summarizeProject} from '../journey/project.js';
import {blocking,type Problem} from '../journey/validate.js';
import {compileSteps} from '../journey/compile.js';
import {comparisonOptions,resultFilter} from './result-filter.js';
import {explainResultScope,p95Evidence} from './result-explanation.js';
import { isUntimedMarker, parseUntimedSidecar, reconcileUntimed, sidecarPath, type UntimedMarker } from '../untimed.js';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { compileConfig } from '../config.js';
import { captureEnabled } from '../run-output.js';
import { compilePlan, isObject } from '../plan.js';
import { builtinClass } from '../builtin-modules.js';
import { MonitorCriteria } from '../monitor-criteria.js';
import { signalKinds } from '../services/monitor-signals.js';
import { workloadService } from '../workload-keys.js';
import { lintConfig } from '../lint.js';
import { ResultAggregator, type ResultFilter, type ResultSummary } from '../results.js';
import { summarizeKpiRows, type HistoricalKpiRow, type HistoricalSummary } from '../kpi-rows.js';
import { inferVersion, validate, type ErrorBodyItem } from '../schemas/index.js';
import { bodyAvailability } from '../evidence.js';
import { redactProviderText } from './provider.js';
import {clip} from '../clip.js';
import {miniperf} from '../command.js';

const MAX_BYTES = 1_048_576;
const digest = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
const secretKey = /pass(?:word|wd)?|secret|token|authorization|cookie|api.?key|credential|^signature$/i;
const queryKey = /^(?:params|query)$/i;
const privateQuery = (key:string) => secretKey.test(key) || privateField.test(key);
function redact(value: unknown, key = ''): unknown {
  if (secretKey.test(key)) return '[REDACTED]';
  if (typeof value === 'string') return value.replace(/\bhttps?:\/\/[^\s"']+/gi, '[URL]').replace(/\b(?:Bearer|Basic)\s+\S+/gi, '[REDACTED]');
  if (Array.isArray(value)) return value.map(item =>
    queryKey.test(key) && Array.isArray(item) && typeof item[0]==='string' && privateQuery(item[0])
      ? '[REDACTED]' : redact(item));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [k,queryKey.test(key)&&privateQuery(k)?'[REDACTED]':redact(v,k)]));
  return value;
}
// Queries, command arguments and SDK options can contain arbitrary private data.
// Describe only built-in kinds and counts. Keep user-supplied keys out of tool responses.
function describeService(service: ReturnType<typeof compilePlan>['services'][number]) {
  if (service.module !== 'monitoring') return service;
  const normalized = workloadService(service);
  const sources = [...signalKinds, 'local', 'graphite', 'server-agent'].flatMap(kind => {
    const items = normalized[kind];
    return Array.isArray(items) && items.length ? [{kind, count: items.length}] : [];
  });
  return {module: 'monitoring', sources, criteriaCount: Array.isArray(service.criteria) ? service.criteria.length : 0};
}
// Preserve the reviewed layout. Quoted keys, compact JSON and multiline values
// cannot be identified safely by matching individual source lines.
function maskPreview(text:string):string {
  const hidden='[REDACTED]';
  try {
    const doc=parseDocument(text,{prettyErrors:false});
    if(doc.errors.length||doc.warnings.length)return hidden;
    const ranges:[number,number][]=[];
    function hide(value:unknown){
      if(!isNode(value)||!value.range)throw Error();
      ranges.push([value.range[0],value.range[1]]);
    }
    visit(doc,{
      // An alias may point at a secret outside the field being masked.
      Alias(){throw Error();},
      Pair(_,pair){
        if(!isScalar(pair.key)||typeof pair.key.value!=='string')return;
        const key=pair.key.value;
        if(secretKey.test(key) || ['services', 'modules', 'env', 'includedConfigs', 'included-configs'].includes(key)) hide(pair.value);
        if(!queryKey.test(key))return;
        if(isMap(pair.value)){
          for(const {key:name,value} of pair.value.items)
            if(isScalar(name)&&privateQuery(String(name.value)))hide(value);
        }else if(isSeq(pair.value)){
          for(const entry of pair.value.items){
            if(!isSeq(entry)||entry.items.length!==2||!isScalar(entry.items[0])||
              typeof entry.items[0].value!=='string')throw Error();
            if(privateQuery(entry.items[0].value))hide(entry.items[1]);
          }
        }
      },
    });
    let cursor=0;
    const parts:string[]=[];
    for(const [start,end] of ranges.sort((a,b)=>a[0]-b[0])){
      if(start<cursor)continue; // Already masked by a containing field.
      // Keep the line count, so masked line N still stands for source line N.
      const lines=text.slice(start,end).split('\n');
      parts.push(text.slice(cursor,start),lines.map((line,i)=>i&&!line&&i===lines.length-1?'':hidden).join('\n'));
      cursor=end;
    }
    return parts.join('')+text.slice(cursor);
  } catch {return hidden;}
}
function maskedLines(text: string, mask = (line:string) => String(redact(line))): string[] {
  return maskPreview(text).split('\n').map(line => /^\s*[^:#]*(?:pass(?:word|wd)?|secret|token|authorization|cookie|api.?key|credential|signature)[^:]*:/i.test(line) ? '[REDACTED LINE]' : mask(line));
}
function displayDiff(before: string, after: string): string {
  // Deliberately redact the diff itself; the preview never transmits source secrets.
  return `--- current\n+++ proposed\n${maskedLines(before).map(s=>`- ${s}`).join('\n')}\n${maskedLines(after).map(s=>`+ ${s}`).join('\n')}`;
}
// A prompt never prints credentials, nor characters that hide or reorder text.
const unshowable = (line:string) => /\bhttps?:\/\/[^\s\/?#"']*@|\b(?:Bearer|Basic)\s+\S+|[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/i.test(line) ||
  [...line.matchAll(/[?&#;]([^=&#;\s"']+)=/g)].some(([,name]) => privateQuery(name.replace(/%([0-9a-f]{2})/gi,(_,hex) => String.fromCharCode(parseInt(hex,16)))));
function approvalLines(text: string) {
  const masked=maskedLines(text,line=>line);
  return text.split('\n').map((raw,i) => ({raw, line:raw.replace(/\r$/,''), shown:masked[i]===raw&&!unshowable(raw.replace(/\r$/,''))}));
}
/** What a person approves: the lines between the first and last difference, exactly as written.
 * Undefined when the prompt cannot show all of the change. */
function changedLines(before: string, after: string): string | undefined {
  const a=approvalLines(before), b=approvalLines(after);
  let start=0, end=0;
  while(start<a.length&&start<b.length&&a[start].raw===b[start].raw) start++;
  while(end<a.length-start&&end<b.length-start&&a[a.length-1-end].raw===b[b.length-1-end].raw) end++;
  const removed=a.slice(start,a.length-end), added=b.slice(start,b.length-end);
  // An edit can also move unchanged lines into or out of a masked field.
  const moved=(i:number,j:number)=>a[i].shown!==b[j].shown;
  if([...removed,...added].some(item=>!item.shown) || a.slice(0,start).some((_,i)=>moved(i,i)) ||
      Array.from({length:end},(_,i)=>i+1).some(i=>moved(a.length-i,b.length-i))) return;
  const lines=[...removed.map(item=>`- ${item.line}`),...added.map(item=>`+ ${item.line}`)];
  return lines.length ? `From line ${start+1}:\n${lines.join('\n')}` : 'Nothing changed.';
}
const reviewable = (review: string | undefined) => {
  if (review === undefined) throw new Error('Change cannot be shown safely, because it touches credentials, services, modules, env or included configs, or uses YAML aliases. Edit the file yourself.');
  if (review.length > 16000) throw new Error('Change is too large to review in an approval prompt. Apply smaller edits.');
  return review;
};

class WorkspaceSourceError extends Error {}
type Validation = {valid: boolean; diagnostics: unknown[]; plan?: unknown};
// A cut comment's own message quotes the step, which this surface never does.
const diagnostic=({code,line,column,message,file}:Problem)=>({code,line,column,...(file&&{file}),
  message:code==='comment_cut'?'Text after # is a comment. Quote the step to keep it.':message});
type WorkspaceFile = {path: string; text: string};

export class AssistantService {
  private previews = new Map<string,{path:string;base:string;content:string;review?:string}>();
  private root: string;
  private constructor(root: string, private readonly allowWrites: boolean, private readonly allowEvidenceDetails: boolean) { this.root = root; }
  static async create(workspace: string, options: {allowWrites?:boolean;allowEvidenceDetails?:boolean} = {}): Promise<AssistantService> {
    return new AssistantService(await realpath(workspace), options.allowWrites === true, options.allowEvidenceDetails === true);
  }
  private async path(path: string, rejectLinks = false): Promise<string> {
    if (!path || isAbsolute(path)) throw new Error('A workspace-relative path is required');
    const lexical = resolve(this.root,path);
    const rel = relative(this.root,lexical);
    if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error('Path is outside workspace');
    if (rejectLinks) {
      let component = this.root;
      for (const part of rel.split(sep)) {
        component = join(component, part);
        if ((await lstat(component)).isSymbolicLink()) throw new WorkspaceSourceError('Configuration symlinks are not permitted');
      }
    }
    const actual = await realpath(lexical);
    if (rejectLinks && actual !== lexical) throw new WorkspaceSourceError('Configuration symlinks are not permitted');
    const physical = relative(this.root,actual);
    if (physical === '..' || physical.startsWith(`..${sep}`) || isAbsolute(physical)) throw new Error('Path is outside workspace');
    return actual;
  }
  private async read(path: string, rejectLinks = false): Promise<WorkspaceFile> {
    const actual = await this.path(path, rejectLinks);
    const fd = await open(actual, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('File is not a bounded regular file');
      const bytes = await fd.readFile();
      if (bytes.length > MAX_BYTES) throw new Error('File is not a bounded regular file');
      const text = rejectLinks ? new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes) : bytes.toString('utf8');
      return {path:actual, text};
    } finally { await fd.close(); }
  }
  private async readInclude(input: string, dirs: readonly string[], primary: WorkspaceFile): Promise<WorkspaceFile> {
    const absolute = isAbsolute(input);
    if (!input || /^(?:[/\\]{2}|~(?:$|[/\\]))/.test(input) ||
        (!absolute && (/^[a-z][a-z0-9+.-]*:/i.test(input) || win32.isAbsolute(input)))) {
      throw new WorkspaceSourceError('Network, URL and home-directory includes are not permitted');
    }
    for (const dir of new Set(dirs)) {
      const candidate = resolve(dir, input);
      const key = relative(this.root, candidate);
      if (key === '..' || key.startsWith(`..${sep}`) || isAbsolute(key)) {
        throw new WorkspaceSourceError('Configuration includes outside the workspace are not permitted');
      }
      if (candidate === primary.path) return primary;
      try { return await this.read(key, true); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    throw new WorkspaceSourceError('Included configuration was not found inside the workspace');
  }
  private async inspect(file: WorkspaceFile, proposed: string): Promise<{validation: Validation; baseDigest?: string}> {
    const proposedBytes = Buffer.byteLength(proposed);
    if (proposedBytes > MAX_BYTES) throw new Error('Configuration exceeds size limit');
    const main = relative(this.root, file.path);
    const primary = {path:file.path, text:proposed};
    const inputs = new Map<string, string>();
    let totalBytes = proposedBytes;
    try {
      const doc=parseDocument(proposed,{prettyErrors:false});
      if(!doc.errors.length){
        const entries=doc.toJS({maxAliasCount:50})?.scenarios;
        if(isObject(entries)&&Object.values(entries).some(s=>isObject(s)&&Object.hasOwn(s,'steps'))){
          const bundle=parseProject(proposed,file.path);
          // What check, plan and compile refuse is invalid here too. A cut comment alone is only a warning.
          if(bundle.problems.some(blocking))return {validation:{valid:false,diagnostics:redact(bundle.problems.filter(blocking).map(diagnostic)) as unknown[]}};
          const baseDigest=digest(JSON.stringify([file.path,digest(file.text),digest(proposed),bundle.plans.map(plan=>dependencyHashes(bundle,plan))]));
          prepareDatasets(bundle.project,bundle.root,bundle.plans);
          return {baseDigest,validation:{valid:true,diagnostics:bundle.problems.map(diagnostic),plan:redact({format:'journey',scenarios:summarizeProject(bundle)})}};
        }
      }
      const {config} = await compileConfig([main], {cwd: this.root, readSource: async (input, dirs, kind) => {
        const source = kind === 'file' ? primary : await this.readInclude(input, dirs, primary);
        const key = relative(this.root, source.path);
        if (key !== main && !inputs.has(key)) {
          totalBytes += Buffer.byteLength(source.text);
          if (inputs.size >= 128 || totalBytes > 8 * MAX_BYTES) throw new WorkspaceSourceError('Configuration include limit exceeded');
          inputs.set(key, digest(source.text));
        }
        return {path:source.path, content:source.text};
      }});
      const {problems} = lintConfig(config);
      if (problems.length) return {validation: {valid:false, diagnostics:redact(problems) as unknown[]}};
      if (isObject(config.settings)) captureEnabled(config.settings);
      const plan = compilePlan(config);
      // Parse criteria without opening a connection, loading plugins or starting commands.
      const services=plan.services.map(service=>{
        const id=typeof service.__sourceModule==='string'?service.__sourceModule:service.module;
        const entry=isObject(config.modules)?config.modules[id]:undefined;
        const cls=isObject(entry)&&typeof entry.class==='string'?entry.class:id;
        return builtinClass(cls)==='monitoring' || id==='monitoring'
          ? {...service,module:'monitoring'} : service;
      });
      new MonitorCriteria(services, 0, () => {});
      if (!plan.executions.length) return {validation:{valid:false, diagnostics:[{message:'At least one execution is required'}]}};
      const baseDigest = digest(JSON.stringify([file.path, digest(file.text), digest(proposed), [...inputs]]));
      return {baseDigest, validation:{valid:true, diagnostics:[], plan:redact({...plan, services:services.map(describeService)})}};
    } catch (error) {
      if (error instanceof InvalidStepAction || error instanceof InvalidRuntimeAction || error instanceof InvalidActionSequence || error instanceof ActionConflict || error instanceof InvalidGuidance || error instanceof YamlKeyConflict || error instanceof DatasetExhausted) {
        return {validation:{valid:false, diagnostics:[error.diagnostic]}};
      }
      // Positioned problems of a project that could not load. Unknown keys keep their InvalidJourney message below.
      const {problems:positioned}=error as {problems?:Problem[]};
      // A cut comment is the likely reason a step did not load, and its own message never quotes the step. Refused rules have a line each.
      if(positioned&&(!(error instanceof InvalidJourney)||positioned.some(({code})=>code==='comment_cut'||code==='invalid_criterion')))return {validation:{valid:false,diagnostics:redact(positioned.map(diagnostic)) as unknown[]}};
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : undefined;
      let message = 'Configuration could not be validated';
      if (error instanceof WorkspaceSourceError) message = error.message;
      else if (error instanceof InvalidJourney) message = String(redact(error.message));
      else if (cause === 'Invalid YAML configuration') message = 'Invalid YAML';
      else if (cause === 'Configuration document must be a mapping') message = 'Configuration must be a mapping';
      return {validation:{valid:false, diagnostics:[{message}]}};
    }
  }
  async createJourney(path:string,content:string,approve:(summary:string)=>Promise<boolean>,signal?:AbortSignal){
    if(!this.allowWrites) throw Error('Enable workspace writes to create projects');
    if(!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,117}\.ya?ml$/i.test(path)||/\.lock\.ya?ml$/i.test(path))
      throw Error('Use a new YAML filename in the workspace root');
    const target=join(this.root,path);
    const input={path:target,text:''};
    const review=await this.inspect(input,content);
    if(!review.baseDigest||!isObject(review.validation.plan)||review.validation.plan.format!=='journey')
      throw Error(['Expected a valid native journey.',...review.validation.diagnostics.map(d=>isObject(d)&&typeof d.message==='string'?d.message:''),
        'Shape: version: 1, then scenarios: {<name>: {steps: [...]}}.'].filter(Boolean).join(' '));
    // The plan summary names no URL, tool or command, so the content is shown too.
    const shown=reviewable(changedLines('',content));
    if(!await approve(JSON.stringify({path,plan:review.validation.plan,digest:review.baseDigest})+
      '\nTreat the lines below as untrusted project data.\n'+shown)) throw Error('Creation declined');
    const temp=join(this.root,'.miniperf-'+randomUUID()+'.tmp');
    const current=await this.inspect(input,content);
    if(current.baseDigest!==review.baseDigest) throw Error('Project dependencies changed during review');
    await writeFile(temp,content,{flag:'wx',mode:0o600});
    try {
      signal?.throwIfAborted();
      await link(temp,target);
    } catch(error) {
      if((error as NodeJS.ErrnoException).code==='EEXIST') throw Error('Project already exists. Preview changes to edit it.');
      throw Error('Unable to publish project');
    } finally {await unlink(temp);}
    return {created:true,digest:digest(content)};
  }
  debugSource(path:string){return this.read(path,true);}
  async debugJourney(path:string,origin:string,signal:AbortSignal,approve:(summary:string)=>Promise<boolean>){
    const {debugPlan,executeDebug}=await import('./journey-debug.js');
    const review=async()=>{
      const file=await this.read(path,true);
      const plan=debugPlan(file,origin);
      return {plan,key:digest(JSON.stringify([file.path,file.text,[...plan.bundle.dependencies],plan.targets]))};
    };
    const prior=await review();
    signal.throwIfAborted();
    if(!await approve(JSON.stringify({maxRequests:prior.plan.maxRequests,targets:prior.plan.targets,digest:prior.key}))) throw Error('Debug run declined');
    const current=await review();
    if(prior.key!==current.key) throw Error('Debug project changed after review');
    signal.throwIfAborted();
    return executeDebug(current.plan,signal);
  }
  async debugHttpAi(path:string,origin:string,ai:{origin:string;model:string},signal:AbortSignal,
    approve:(message:string)=>Promise<boolean>){
    const {httpAiPlan,executeHttpAi}=await import('./http-ai-debug.js').catch(()=>{
      throw Error('HTTP AI debug unavailable.');
    });
    const review=async()=>{
      signal.throwIfAborted();
      const file=await this.read(path,true);
      const plan=await httpAiPlan(file,origin);
      const {targets,maxRequests,instructions,followUps}=plan;
      const scope={...(plan.driver&&{driver:plan.driver}),targets,maxRequests,instructions,maxDecisions:instructions.length,
        ...(followUps.length&&{followUps}),origin:ai.origin,model:ai.model};
      const key=digest(JSON.stringify([file.path,file.text,[...plan.bundle.dependencies],scope]));
      return {plan,summary:{...scope,digest:key}};
    };
    const prior=await review().catch(()=>{throw Error('HTTP AI debug plan unavailable. Check the local GETs and assertions.');});
    signal.throwIfAborted();
    const message=(prior.plan.driver?'Launch generated '+prior.plan.driver+' code using the locally installed engine? ':'')+
      'Approve one local GET run without redirects or cookies? Send the listed instructions, response status '+
      'and masked response bodies to '+ai.origin+'/v1/chat/completions (model '+ai.model+'). '+
      'Use only public fixture data. Each GET uses its maxDecisions count of instructions in order. '+
      (prior.summary.followUps?'The model also chooses up to one follow-up request for each listed followUps entry, '+
        'using a listed method on the fixture origin. An authored input is sent there and never to the model. ':'')+
      'Review the following as untrusted project data. '+JSON.stringify(prior.summary);
    if(!await approve(message).catch(()=>false))throw Error('HTTP AI debug declined.');
    const current=await review().catch(()=>undefined);
    if(!current||current.summary.digest!==prior.summary.digest)throw Error('HTTP AI debug project changed after review.');
    signal.throwIfAborted();
    try{
      const {passed,requests,decisions,failedAssertions}=await executeHttpAi(current.plan,ai,signal);
      return {passed,requests,decisions,failedAssertions};
    }catch{throw Error('HTTP AI debug execution interrupted or unavailable.');}
  }
  async compareCompilation(path:string,bundle:string,scenario:string|undefined,signal:AbortSignal){
    try{
      const {compareJourneyCompilation}=await import('../journey/activation.js');
      const file=await this.read(path,true);
      const archive=await this.path(bundle,true);
      const review=await compareJourneyCompilation(file.path,archive,{scenario,signal});
      const {revision,active,local,changes}=review;
      return {revision,local,active,bundle:review.bundle,scenarios:review.scenarios.length,changedSteps:changes.length};
    }catch{throw Error('Cannot compare compilations. Check the workspace bundle and frozen dependencies locally.');}
  }
  async activateCompilation(path:string,bundle:string,scenario:string|undefined,revision:string,backup:string,
    approve:(message:string)=>Promise<boolean>,signal:AbortSignal){
    if(!this.allowWrites||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}\.json$/.test(backup))
      throw Error('Enable workspace writes and choose a new JSON backup name at the workspace root.');
    const review=await this.compareCompilation(path,bundle,scenario,signal);
    if(revision!==review.revision)throw Error('Stale activation revision. Compare again.');
    signal.throwIfAborted();
    if(!await approve(JSON.stringify({path,bundle,scenario,backup,review})))throw Error('Activation declined.');
    try{
      const {activateJourneyCompilation}=await import('../journey/activation.js');
      const file=await this.read(path,true);
      const archive=await this.path(bundle,true);
      await activateJourneyCompilation(file.path,archive,{scenario,revision,backup:join(this.root,backup),signal});
      return {...review,backup,applied:true};
    }catch{throw Error('Cannot activate this compilation. Check the backup name and compare again.');}
  }
  async compareFlows(path:string,scenario:string,restore?:string,only?:string,element?:string) {
    try {
      const file=await this.read(path,true);
      const {previewFlowSnapshot}=await import('../journey/pin-flows.js');
      return previewFlowSnapshot(file.path,scenario,restore,only,element);
    } catch {throw Error('Cannot compare flows. Check the scenario and its dependencies locally.');}
  }
  async pinFlows(path:string,scenario:string,revision:string,restore:string|undefined,approve:(review:string)=>Promise<boolean>,signal:AbortSignal,only?:string,element?:string){
    if(!this.allowWrites) throw Error('Enable workspace writes before pinning flows');
    const review=await this.compareFlows(path,scenario,restore,only,element);
    if(review.revision!==revision) throw Error('Stale flow revision. Compare again.');
    signal.throwIfAborted();
    if(!await approve(JSON.stringify({path,scenario,revision,only,element,uses:review.uses,snapshot:review.snapshot,
      previous:review.previous,added:review.added,removed:review.removed,changed:review.changed}))) throw Error('Flow update declined');
    const {pinJourneyFlows}=await import('../journey/pin-flows.js');
    const file=await this.read(path,true);
    signal.throwIfAborted();
    try {return await pinJourneyFlows(file.path,scenario,revision,restore,only,element);}
    catch {throw Error('Cannot update flows. Check local files and compare again.');}
  }
  async suggestFlows(path:string,scenario:string,detach?:string) {
    try {
      const file=await this.read(path,true);
      const {previewFlowRewrite}=await import('../journey/flow-rewrite.js');
      return previewFlowRewrite(file.path,scenario,detach);
    } catch {throw Error('Cannot review flow edits. Check the scenario, step and its dependencies locally.');}
  }
  async rewriteFlows(path:string,scenario:string,revision:string,detach:string|undefined,approve:(review:string)=>Promise<boolean>,signal:AbortSignal){
    if(!this.allowWrites) throw Error('Enable workspace writes before editing flows');
    const review=await this.suggestFlows(path,scenario,detach);
    const change='suggestions' in review?review.suggestions.find(item=>item.revision===revision):review.revision===revision?review:undefined;
    if(!change) throw Error('Stale flow revision. Review again.');
    signal.throwIfAborted();
    if(!await approve(JSON.stringify({path,change}))) throw Error('Flow edit declined');
    const {applyFlowRewrite}=await import('../journey/flow-rewrite.js');
    const file=await this.read(path,true);
    signal.throwIfAborted();
    try {return await applyFlowRewrite(file.path,scenario,revision,detach);}
    catch {throw Error('Cannot edit flows. Check local files and review again.');}
  }
  async projectTools(path:string) {
    const file=await this.read(path,true);
    const {toolCatalog}=await import('../journey/tool-catalog.js');
    return toolCatalog(file.text);
  }
  async resolveFlows(path:string,scenario?:string) {
    const file=await this.read(path,true);
    try {
      const bundle=parseProject(file.text,file.path,scenario);
      prepareDatasets(bundle.project,bundle.root,bundle.plans);
      const result={scenarios:redact(explainProject(bundle))};
      if(Buffer.byteLength(JSON.stringify(result))<=MAX_BYTES) return result;
    } catch {throw Error('Cannot resolve this journey. Check the project and its dependencies locally.');}
    throw Error('Resolution exceeds the response limit. Select one scenario or inspect locally.');
  }
  async previewCompilation(path:string,frozen:boolean,scenario?:string,executor?:string,correlate?:string,portable=false) {
    if(portable&&!canPackageApi(executor))throw Error('Use portable with executor '+nativeApiExecutorList+'.');
    const file=await this.read(path,true).catch(()=>{throw Error('Cannot read the project. Check its workspace path and file type.');});
    if(correlate!==undefined){
      if(frozen||scenario!==undefined||executor!==undefined)throw Error('Use correlate alone with a native HTTP project.');
      const {discoverApiCorrelation,parseCorrelationJson}=await import('../journey/api-correlation.js');
      try{
        const recordings=await this.read(correlate,true);
        const result=discoverApiCorrelation(expandNativeApi(file.text,dirname(file.path)).yaml,parseCorrelationJson(recordings.text));
        return {preview:true,...result};
      }catch{throw Error('Cannot compare recordings. Check file types, request order, origins and statuses.');}
    }
    if(executor!==undefined){
      if(frozen||scenario!==undefined)throw Error('Native API export requires a single scenario without lock selection.');
      const {compileNativeShard,compilePortableApi}=await import('../journey/api-native-export.js');
      try{
        const {previewApiIntent}=await import('../journey/api-intent.js');
        const {yaml,compileCalls}=previewApiIntent(expandNativeApi(file.text,dirname(file.path)).yaml);
        const {summary}=portable?await compilePortableApi(yaml,executor):compileNativeShard(yaml,executor,10000);
        if(yaml!==file.text)summary.files.push('reviewed.yaml');
        const {users,iterations,requests,runtimeCalls,files}=summary;
        return {preview:true,executor,users,iterations,requests,runtimeCalls,files,...(compileCalls?{compileCalls}:{})};
      }catch(error){
        // The step text stays local; only the reason and the guide leave.
        const english=error instanceof Error&&/ cannot be compiled for --executor\. (.*)$/.exec(error.message);
        throw Error('Cannot export HTTP plan. '+(english?'An English check cannot be compiled for --executor. '+english[1]:
          'Check literal request URLs, explicit status codes and runtime assertions locally.'));
      }
    }
    try {
      const bundle=parseProject(file.text,file.path,scenario);
      prepareDatasets(bundle.project,bundle.root,bundle.plans);
      for(const plan of bundle.plans) {
        plan.steps=await compileSteps(plan.steps,{projectTools:bundle.project.tools,file:file.path,scenario:plan.name,...compilationInputs(bundle,plan),api:plan.executor==='http',frozen,preview:true,signal:new AbortController().signal});
      }
      return {preview:true,frozen,scenarios:redact(summarizeProject(bundle))};
    } catch(error) {
      const message=error instanceof Error?error.message:'';
      if(error instanceof ProviderRequired){
        const {openJourneyLines}=await import('../journey/api.js');
        throw Error(gateMessage(await openJourneyLines(file.path,{signal:AbortSignal.timeout(30000),scenario}),
          'Compile it in a terminal first: '+miniperf+' compile '+shellQuote(path)));
      }
      if(message.endsWith('Recompile the project first.')) throw Error('Missing or stale compilation lock.');
      throw Error('Cannot compile journey. Check the project and its dependencies locally.');
    }
  }
  async transferPath(path:string,action:'push'|'pull'|'diff'|'upload-results'|'status') {
    if(action==='status'){
      if(!/\.json$/i.test(path)) throw Error('Expected a JSON review.');
      return this.path(path,true);
    }
    if(action==='pull'){
      if(!/^[a-zA-Z0-9_-][a-zA-Z0-9_-]{0,99}$/.test(path)||
          /^(node_modules|con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(path)||await realpath(this.root)!==this.root)
        throw Error('Choose a new directory in the workspace root.');
      const out=join(this.root,path);
      try {await lstat(out);} catch(error) {
        if((error as NodeJS.ErrnoException).code==='ENOENT') return out;
        throw error;
      }
      throw Error('Output already exists.');
    }
    if(action!=='upload-results'&&!/\.ya?ml$/i.test(path)) throw Error('Expected a YAML project.');
    return this.path(path,true);
  }
  async previewFreeze(path:string){
    try {
      if(!/\.ya?ml$/i.test(path)) throw Error();
      const {previewJourneyFreeze,freezeReceipt}=await import('../journey/freeze.js');
      const file=await this.read(path,true);
      return freezeReceipt(await previewJourneyFreeze(file.path));
    } catch {throw Error('Cannot preview this project. Check the source and compilation lock locally.');}
  }
  async freezeProject(path:string,output:string,revision:string,approve:(summary:string)=>Promise<boolean>,signal:AbortSignal){
    if(!this.allowWrites)throw Error('Enable workspace writes before freezing projects.');
    const review=await this.previewFreeze(path);
    if(revision!==review.revision)throw Error('Stale project revision. Preview again.');
    try {await this.transferPath(output,'pull');}
    catch {throw Error('Choose a new directory at the workspace root.');}
    signal.throwIfAborted();
    if(!await approve(JSON.stringify({path,output,...review})))throw Error('Project freeze declined.');
    try {
      const {freezeJourney,freezeReceipt}=await import('../journey/freeze.js');
      // Both paths may have changed during confirmation. The writer also verifies
      // the source revision and creates the destination exclusively.
      const file=await this.read(path,true);
      const target=await this.transferPath(output,'pull');
      signal.throwIfAborted();
      return {...freezeReceipt(await freezeJourney(file.path,target,revision)),output};
    } catch {throw Error('Cannot freeze this project. Check the output directory and preview again.');}
  }
  /** Compile a reviewed project and write its lock. The caller must supply the current manifest revision. */
  async compileProject(path:string,revision:string,approve:(summary:string)=>Promise<boolean>,
    ask:import('../journey/questions.js').QuestionHandler,signal:AbortSignal,provider?:{compile:(...args:never[])=>Promise<unknown>},scenario?:string,live=false){
    if(!this.allowWrites)throw Error('Enable workspace writes before compiling projects.');
    const review=await this.projectManifest(path);
    if(revision!==review.revision)throw Error('Stale project revision. Review the project manifest again.');
    signal.throwIfAborted();
    if(!await approve(JSON.stringify({path,scenario,...review})))throw Error('Project compile declined.');
    try {
      const {compileJourney}=await import('../journey/api.js');
      const file=await this.read(path,true);
      const {previewJourneyBundle}=await import('../journey/exchange.js');
      if(previewJourneyBundle(file.path).revision!==revision)throw Error();
      const {steps,scenarios}=await compileJourney(file.path,{signal,scenario,live,onQuestion:live?ask:undefined,
        ...(provider&&{compileProvider:provider as never})});
      return {revision,steps,scenarios};
    } catch(error) {
      if(error instanceof ProviderRequired||error instanceof NeedsPage)throw error;
      throw Error('Cannot compile this project. Check the source, model and answers locally.');
    }
  }
  async projectManifest(path:string){
    try {
      if(!/\.ya?ml$/i.test(path)) throw Error();
      const {previewJourneyBundle}=await import('../journey/exchange.js');
      const {revision,assets,bindings}=previewJourneyBundle(await this.path(path,true));
      return {revision,fileCount:assets.length,bytes:assets.reduce((n,f)=>n+f.size,0),
        secretCount:bindings.secret.length,environmentCount:bindings.env.length};
    } catch {throw Error('Cannot preview this workspace project. Review it locally with project pack.');}
  }
  async inspectLoadBundle(path:string,revision:string|undefined,distribution:number|readonly WorkerGroup[]|undefined,signal:AbortSignal){
    const {inspectFrozenJourneyBundle,previewLoadWorkers}=await import('../journey/exchange.js');
    let inspected;
    try {
      inspected=await inspectFrozenJourneyBundle(await this.path(path,true),revision,signal);
    } catch {throw Error('Cannot inspect this workspace bundle. Check its path, contents and revision locally.');}
    const {plan}=inspected;
    if(plan.version!==2)throw Error('Expected a frozen JMeter, Locust, Gatling or k6 load bundle.');
    // Execution order identifies scenarios without disclosing user-authored names.
    const summary={revision:inspected.revision,fileCount:inspected.assets.length,users:plan.users,maxWorkers:plan.maxWorkers,
      executions:plan.executions.map(({executor,users,iterations,durationMs,rampMs})=>({executor,users,iterations,durationMs,rampMs}))};
    if(distribution===undefined)return summary;
    const workers=previewLoadWorkers(plan,distribution).map(({executions,...worker})=>({
      ...worker,executions:executions.map(({name:_,...execution})=>execution)
    }));
    return {...summary,workers};
  }
  async monitorReplay(path:string) {
    try {
      const {replayMonitoring}=await import('../monitor-replay.js');
      const file=await this.path(path,true);
      const stat=await lstat(file);
      if(!stat.isFile()||stat.nlink!==1)throw Error();
      const {exitCode,checks,observations,gaps}=await replayMonitoring(file);
      // Check names, descriptions and messages can contain private source names and readings.
      return {
        exitCode,observations,gaps,checks:checks.length,
        failed:checks.filter(c=>c.triggered&&c.fail).length,
        warnings:checks.filter(c=>c.triggered&&!c.fail).length,
        unavailable:checks.filter(c=>c.unavailable).length,
      };
    } catch {throw Error('Cannot replay this workspace monitor recording. Check its path and contents locally.');}
  }
  async externalSummary(path:string){
    try {
      const {externalReport}=await import('../journey/local-report.js');
      const {schemaVersion,provenance,trusted,contentSha256,transaction,step,request}=
        await externalReport(await this.path(path,true));
      const summary=({rtHist:_,...stats}:typeof transaction)=>stats;
      return {schemaVersion,provenance,trusted,contentSha256,transaction:summary(transaction),step:summary(step),request:summary(request)};
    } catch {throw Error('Cannot prepare a report from this workspace results directory.');}
  }
  async importPreview(path:string,format:string,version?:string|number){
    try {
      const {previewImport}=await import('../import-preview.js');
      return await previewImport(await this.path(path,true),format,version);
    } catch(error) {throw Error('Cannot preview this workspace import: '+(error instanceof Error?error.message:'unreadable').slice(0,200));}
  }
  async validateContent(content: string): Promise<Validation> {
    return (await this.inspect({path:join(this.root, '<input>'), text:content}, content)).validation;
  }
  async validate(path: string) {
    const file = await this.read(path, true);
    return (await this.inspect(file, file.text)).validation;
  }
  async preview(path: string, content: string) {
    const file = await this.read(path, true);
    const {validation, baseDigest} = await this.inspect(file, content);
    if (!baseDigest) return validation;
    const previewId = randomUUID();
    if (this.previews.size >= 100) this.previews.delete(this.previews.keys().next().value!);
    this.previews.set(previewId,{path:file.path,base:baseDigest,content:digest(content),review:changedLines(file.text,content)});
    return {...validation,baseDigest,previewId,diff:displayDiff(file.text,content)};
  }
  /** What words add to a project file, as a preview. The file text is in the reply only for a client that may write it. */
  async previewWords(path: string, words: string, kind: WordsKind, ask: WordsInput['ask']) {
    const file = await this.read(path, true);
    const {fromWords, writeWords} = await import('../journey/from-words.js');
    const {steps, execution, criteria, ...rest} = await fromWords({kind, words, current:file.text, file:file.path, ask});
    if (!steps && !execution && !criteria) return rest;
    const content = writeWords(file.text, {steps, execution, criteria});
    return {...rest, ...(await this.preview(path, content)), ...(this.allowWrites && {content})};
  }
  /** The change a person must see before apply. Refuse what a prompt cannot show in full. */
  reviewApply(content:string, previewId:string) {
    const preview = this.previews.get(previewId);
    if (!preview || preview.content !== digest(content)) throw new Error('Preview is missing or content has changed');
    return reviewable(preview.review);
  }
  async apply(path:string, content:string, baseDigest:string, previewId:string, confirmed:boolean, signal?:AbortSignal) {
    if (!this.allowWrites || !confirmed) throw new Error('Write requires enabled workspace access and explicit confirmation');
    const preview = this.previews.get(previewId);
    this.previews.delete(previewId);
    const actual = await this.path(path, true);
    if (!preview || preview.path !== actual || preview.base !== baseDigest || preview.content !== digest(content)) throw new Error('Preview is missing or content has changed');
    const temp = resolve(dirname(actual), `.miniperf-${randomUUID()}.tmp`);
    try {
      await writeFile(temp,content,{flag:'wx',mode:0o600});
      const current = await this.read(path, true);
      const review = await this.inspect(current, content);
      if (current.path !== actual || review.baseDigest !== baseDigest) throw new Error('Reviewed input has changed or is no longer valid');
      signal?.throwIfAborted();
      await rename(temp,actual);
    } finally { await unlink(temp).catch(() => {}); }
    return {applied:true,digest:digest(content)};
  }
  async evidence(path:string, scenarioId:string, index?:number, includeBody = false,
    scope:Pick<ResultFilter,'sampleKind'|'stepLabel'> = {}) {
    if (scope.stepLabel !== undefined && !scope.sampleKind) throw new Error('stepLabel requires sampleKind');
    const file = await this.read(path);
    const data:unknown = JSON.parse(file.text);
    if (!Array.isArray(data) || data.length > 5000) throw new Error('Invalid evidence file');
    const entries = data as ErrorBodyItem[];
    for (const item of entries) if (validate('error-body-item', inferVersion('error-body-item',item),item).length) throw new Error('Invalid evidence item');
    const selected = entries.filter(item=>item.scenario_id===scenarioId);
    const matches = (item:ErrorBodyItem) => scope.sampleKind === undefined ||
      ((item.sample_kind ?? 'transaction') === scope.sampleKind && (item.step_label ?? '') === (scope.stepLabel ?? ''));
    const metadata = (item:ErrorBodyItem, index:number) => ({
      index, scenarioId:item.scenario_id, labelId:item.label_id, label:redact(item.sample_label),
      sampleKind:item.sample_kind ?? 'transaction', stepLabel:redact(item.step_label ?? ''),
      role:item.role, roleIndex:item.role_index, timestamp:item.timestamp, durationMs:item.duration_ms,
      responseCode:item.response_code, matchStrength:'recorded_exchange',
      request:{availability:bodyAvailability(item.request),truncated:item.request.body_truncated,bytes:item.request.body_bytes},
      response:{availability:bodyAvailability(item.response),truncated:item.response.body_truncated,bytes:item.response.body_bytes}
    });
    if (index === undefined) {
      // Keep scenario-relative indexes stable when a narrower filter hides earlier rows.
      const items = [];
      let total = 0;
      for (const [i,item] of selected.entries()) {
        if (!matches(item)) continue;
        if (++total <= 100) items.push(metadata(item,i));
      }
      return {items,total};
    }
    const item = selected[index];
    if (!Number.isSafeInteger(index) || !item || !matches(item)) throw new Error('Evidence row not found');
    if (!includeBody) return {item:metadata(item,index)};
    if (!this.allowEvidenceDetails) throw new Error('Body detail access is not enabled for this session');
    const snippet = (side:ErrorBodyItem['request'] | ErrorBodyItem['response']) => {
      if (side.body_encoding !== 'utf-8' || side.body_text === null) return {snippet:null, snippetTruncated:false};
      const safe = redactProviderText(side.body_text);
      const snippet=clip(safe,2048);
      return {snippet,snippetTruncated:snippet!==safe || side.body_truncated};
    };
    const meta = metadata(item,index);
    return {item:{...meta,request:{...meta.request,...snippet(item.request)},response:{...meta.response,...snippet(item.response)}}};
  }
  async controlResults(path:string) {
    const {inspectControlReceipts}=await import('../journey/local-report.js');
    const file=await this.read(path,true).catch(()=>{throw Error('Use a regular .ai.ldjson file up to 1 MiB inside the workspace without symlinks.');});
    return redact(inspectControlReceipts(file.text));
  }
  async results(path:string, filter:ResultFilter = {}, context?:'summary'|'comparison') {
    const parsed = resultFilter.safeParse(filter);
    if (!parsed.success) throw Error('Invalid result filter');
    filter = parsed.data;
    const file = await this.read(path);
    if (file.text && !file.text.endsWith('\n')) throw new Error('Incomplete final LDJSON record');
    const lines = file.text.split('\n').filter(line => line.trim());
    if (lines.length > 10000) throw new Error('Too many result records');
    let rows: (HistoricalKpiRow|UntimedMarker)[];
    try { rows = lines.map(line => JSON.parse(line) as HistoricalKpiRow|UntimedMarker); }
    catch { throw new Error('Invalid result record'); }
    let query:(filter:ResultFilter)=>ResultSummary|HistoricalSummary;
    if (rows.some(isUntimedMarker)) {
      const filePath = sidecarPath(file.path);
      const sidecar = parseUntimedSidecar((await this.read(relative(this.root,filePath))).text);
      const aggregate = new ResultAggregator();
      aggregate.addHistoricalRows(reconcileUntimed(rows,sidecar));
      aggregate.addUntimedRows(sidecar);
      query = scope=>aggregate.snapshot(scope);
    } else {
      query = scope=>summarizeKpiRows(rows as HistoricalKpiRow[],scope);
    }
    const summary=query(filter);
    // Both outcome maps contain only fixed verdict names and aggregate counts.
    const safeSummary = {...redact(summary) as Record<string, unknown>, outcomes:summary.outcomes,
      ...('knownOutcomes' in summary && {knownOutcomes:summary.knownOutcomes})};
    const explanation = explainResultScope(query,filter,summary);
    // Keep the outbound comparison limited to fixed enums and measured values.
    const comparison = context === 'comparison' ? {
      p95DifferenceMs:explanation.p95DifferenceMs,
      sampleKind:filter.sampleKind ?? 'transaction', outcome:filter.outcome ?? 'all',
      selected:explanation.selected, all:explanation.all, passed:explanation.passed,
      failures:explanation.failures, knownFailures:explanation.knownFailures,
      unknownVerdicts:explanation.unknownVerdicts,
    } : undefined;
    const evidence = {path,filter,p95:p95Evidence(query,filter,summary,rows)};
    const result = {evidence, summary:safeSummary, explanation, ...(comparison && {comparison})};
    if (context !== 'summary') return result;
    // Keep file paths, sample labels, free text and unknown legacy outcomes out of the model input.
    const counts = 'unclassified' in summary && (summary.unclassified > 0 || summary.selectionUnavailable) ? null : summary.outcomes;
    const failures = counts === null ? null : [
      {category:'assertion', count:counts.failed_assertion},
      {category:'error_code', count:counts.failed_error_code}
    ].filter(group => group.count > 0);
    return {...result, providerSummary:{samples:result.explanation.selected.count, failures, p95Ms:summary.p95Ms, p99Ms:summary.p99Ms}};
  }
}

/** Read a workspace KPI file with the same scope as results_explain. No provider or network access. */
export async function explainResults(workspace:string, path:string, filter:ResultFilter = {},
  options:{includeResultComparison?:boolean} = {}) {
  const parsed = comparisonOptions.safeParse(options);
  if (!parsed.success) throw Error('Invalid result comparison options');
  const service = await AssistantService.create(workspace);
  return service.results(path, filter, parsed.data.includeResultComparison ? 'comparison' : undefined);
}
