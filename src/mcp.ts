import {nativeApiExecutors,nativeApiExecutorList} from './portable-executors.js';
import {configuredSessions,sessionId} from './journey/session-remote.js';
import {BrowserSessionManager} from './journey/session-provider.js';
import {hostPart} from './builtin-hosts.js';
import type {BrowserSessionProvider} from './journey/session-provider.js';
import {longOption} from './cli-options.js';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type {CloudScope} from './journey/cloud.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CliArgumentError } from './arguments.js';
import { registerPluginTools } from './mcp-plugins.js';
import { installedPluginPackages } from './plugin-registry.js';
import { AssistantService } from './assistant/service.js';
import { comparisonOptions, resultFilter as filter } from './assistant/result-filter.js';

const text = (value:unknown) => ({content:[{type:'text' as const,text:JSON.stringify(value)}]});
const wrap = async (fn:()=>Promise<unknown>) => { try { return text(await fn()); } catch (error) { return {isError:true,...text({error:error instanceof Error ? error.message : 'Operation failed'})}; } };
interface McpOptions {workspace:string; cloud?:CloudScope; allowFreeCheck?:string; allowCloudCancel?:boolean; allowCloudRun?:string; allowWrites?:boolean; allowEvidenceDetails?:boolean; allowLocalRun?:string; httpAi?:{origin:string;model:string}; allowBrowserDebug?:string; http?:{port:number;tokenEnv:string}; browserScripts?:readonly string[]; debugAI?:{origin:string;model:string}; plugins?:readonly string[]}
export const mcpUsage = 'Usage: miniperf mcp [--workspace DIR] [--plugin PACKAGE]... [--http-port PORT --http-token-env VARIABLE] [--allow-writes] [--allow-evidence-details] [--allow-local-run ORIGIN [--allow-http-ai ORIGIN MODEL]] [--allow-browser-debug ORIGIN [--allow-browser-ai ORIGIN MODEL] [--allow-browser-scripts [--debug-asset /PATH]...]] [--allow-free-check ORIGIN] [--allow-cloud [--allow-cloud-cancel] [--allow-cloud-run DIGEST] --origin URL --account ID --project ID --name NAME --token-env VARIABLE]';
function validDebugAsset(path:string){
  return path.length<=256&&/^\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:m?js|css|json)$/.test(path);
}
function validModel(model:string){
  return typeof model==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,127}$/.test(model);
}
export function parseMcpOptions(args: readonly string[]): McpOptions {
  let allowBrowserDebug:string|undefined, workspace: string | undefined, allowLocalRun: string | undefined;
  const plugins: string[] = [];
  const scope:Partial<CloudScope>={};
  let debugAI:McpOptions['debugAI'],httpAi:McpOptions['httpAi'];
  let scripts=false;
  const assets:string[]=[];
  let allowFreeCheck:string|undefined;
  let cloud=false,allowCloudCancel=false;
  let allowCloudRun:string|undefined;
  let allowWrites = false, allowEvidenceDetails = false;
  let httpPort:number|undefined,httpTokenEnv:string|undefined;
  for (let i=0; i<args.length; i++) {
    const flag = longOption(args[i]);
    if(flag==='--http-port'&&httpPort===undefined){
      const value=args[++i];
      if(!value||!/^\d{1,5}$/.test(value)||Number(value)>65535)throw new CliArgumentError(mcpUsage);
      httpPort=Number(value);continue;
    }
    if(flag==='--http-token-env'&&httpTokenEnv===undefined){
      const value=args[++i];
      if(!value||!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value))throw new CliArgumentError(mcpUsage);
      httpTokenEnv=value;continue;
    }
    if(flag==='--allow-cloud'&&!cloud) cloud=true;
    else if(flag==='--allow-free-check'&&allowFreeCheck===undefined){
      const value=args[++i];
      if(!value||value.startsWith('-'))throw new CliArgumentError(mcpUsage);
      allowFreeCheck=value;
    }
    else if(flag==='--allow-cloud-run'&&allowCloudRun===undefined){
      const digest=args[++i];
      if(!digest||!/^[a-f0-9]{64}$/.test(digest))throw new CliArgumentError(mcpUsage);
      allowCloudRun=digest;
    }
    else if(flag==='--allow-cloud-cancel'&&!allowCloudCancel)allowCloudCancel=true;
    else if(['--origin','--account','--project','--name','--token-env'].includes(flag)){
      const key=flag.slice(2) as keyof CloudScope;
      const value=args[++i];
      if(!value||value.startsWith('-')||scope[key]!==undefined) throw new CliArgumentError(mcpUsage);
      scope[key]=value;
    }
    else if (flag === '--allow-writes') allowWrites = true;
    else if (flag === '--allow-evidence-details') allowEvidenceDetails = true;
    else if(flag==='--allow-browser-scripts'&&!scripts) scripts=true;
    else if(flag==='--allow-http-ai'&&!httpAi){
      const origin=args[++i],model=args[++i];
      if(!origin||origin.startsWith('-')||!validModel(model))throw new CliArgumentError(mcpUsage);
      httpAi={origin,model};
    }
    else if(flag==='--allow-browser-ai'&&!debugAI){
      const origin=args[++i],model=args[++i];
      if(!origin||!model||!validModel(model))throw new CliArgumentError(mcpUsage);
      debugAI={origin,model};
    }
    else if(flag==='--debug-asset'){
      const path=args[++i];
      if(!path||assets.length>=16||assets.includes(path)||!validDebugAsset(path))throw new CliArgumentError(mcpUsage);
      assets.push(path);
    }
    else if(flag==='--allow-browser-debug'){
      const value=args[++i];
      if(!value||value.startsWith('-')||allowBrowserDebug) throw new CliArgumentError(mcpUsage);
      allowBrowserDebug=value;
    }
    else if (flag === '--workspace' || flag === '--plugin' || flag === '--allow-local-run') {
      const value = args[++i];
      if (!value || value.startsWith('-')) throw new CliArgumentError(mcpUsage);
      if (flag === '--plugin') plugins.push(value);
      else if (flag === '--allow-local-run') {
        if (allowLocalRun !== undefined) throw new CliArgumentError('Only one local run origin may be specified');
        allowLocalRun=value;
      } else if (workspace === undefined) workspace = value;
      else throw new CliArgumentError('Only one MCP workspace may be specified');
    } else throw new CliArgumentError(mcpUsage);
  }
  if(httpAi&&!allowLocalRun)throw new CliArgumentError(mcpUsage);
  if(((scripts||debugAI)&&!allowBrowserDebug)||(assets.length&&!scripts))throw new CliArgumentError(mcpUsage);
  if((allowBrowserDebug||allowLocalRun!==undefined) && workspace===undefined)throw new CliArgumentError('Local run access requires an explicit --workspace');
  if((allowCloudCancel||allowCloudRun)&&!cloud)throw new CliArgumentError(mcpUsage);
  if(cloud?(!workspace||Object.keys(scope).length!==5):Object.keys(scope).length>0)
    throw new CliArgumentError('Cloud access requires --allow-cloud, explicit --workspace and one complete cloud destination. '+mcpUsage);
  if((httpPort===undefined)!==(httpTokenEnv===undefined))throw new CliArgumentError(mcpUsage);
  return {...(httpPort!==undefined&&{http:{port:httpPort,tokenEnv:httpTokenEnv!}}),...(httpAi&&{httpAi}),...(allowFreeCheck&&{allowFreeCheck}),...(allowCloudCancel&&{allowCloudCancel}),...(allowCloudRun&&{allowCloudRun}),...(debugAI&&{debugAI}),...(scripts&&{browserScripts:assets}),...(allowBrowserDebug&&{allowBrowserDebug}),...(cloud?{cloud:scope as CloudScope}:{}),workspace:workspace ?? process.cwd(),...(plugins.length&&{plugins}),allowWrites,allowEvidenceDetails,...(allowLocalRun && {allowLocalRun})};
}
/** What a tool area needs to register its tools. Each area keeps the conditions of its own tools. */
export interface McpContext {server:McpServer;service:AssistantService;options:McpOptions;httpAi?:McpOptions['httpAi']}
/** The built-in MCP tool areas, taken from the registry by `createMcpServer`. An area registers in steps, so the tool list keeps its order. */
export const mcpAreas={
  compilation:{
    compare({server,service,options}:McpContext){
      const compilationInputs={path:z.string().min(1).max(512).regex(/\.ya?ml$/i),bundle:z.string().min(1).max(512).regex(/\.json$/i),scenario:z.string().min(1).max(256).optional()};
      server.registerTool('compilation_compare',{
        description:'Compare a saved project compilation to the current workspace offline. Returns revision hashes and change counts only.',
        inputSchema:compilationInputs
      },async ({path,bundle,scenario},extra)=>wrap(()=>service.compareCompilation(path,bundle,scenario,extra.signal)));
      if(options.allowWrites)server.registerTool('compilation_activate',{
        description:'After compilation_compare, back up this project to a new workspace JSON file and activate reviewed frozen actions. Requires client confirmation. No test execution.',
        inputSchema:{...compilationInputs,revision:z.string().regex(/^[a-f0-9]{64}$/),backup:z.string().min(1).max(106)}
      },async ({path,bundle,scenario,revision,backup},extra)=>wrap(()=>service.activateCompilation(path,bundle,scenario,revision,backup,async summary=>{
        const reply=await server.server.elicitInput({mode:'form',message:'Back up project files and replace the compilation lock? Review actions locally before approval. '+summary,
          requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Activate reviewed compilation'}},required:['confirm']}},{signal:extra.signal});
        return reply.action==='accept'&&reply.content?.confirm===true;
      },extra.signal)));
    },
    author({server,service}:McpContext){
      server.registerTool('journey_compile',{description:'Preview native compilation offline without writing, running tools or making provider calls. A preview cannot compile English: a step that is not compiled yet returns a message that it needs an AI provider. Use frozen to check a reviewed lock or executor to expand HTTP flows and estimate compile calls, requests and runtime decisions. Set portable with '+nativeApiExecutorList+' to check a standalone load project. Use correlate to compare recorded JSON, public ID headers, Location query fields, URL-encoded forms and key=value text locally. Returns candidate metadata without captured values.',inputSchema:{path:z.string().min(1),scenario:z.string().optional(),frozen:z.boolean().default(false),executor:z.enum(nativeApiExecutors).optional(),correlate:z.string().min(1).optional(),portable:z.boolean().optional()}},async ({path,scenario,frozen,executor,correlate,portable})=>wrap(()=>service.previewCompilation(path,frozen,scenario,executor,correlate,portable)));
    },
  },
  browser:{
    async session({server,options}:McpContext){
      if(options.allowBrowserDebug){
        const sessions=new BrowserSessionManager(await Promise.all(['installed','download'].map(async name=>
          (await hostPart<Promise<()=>BrowserSessionProvider>>('sessionProviders',name))())));
        const closed=server.server.onclose;
        server.server.onclose=()=>{closed?.();void sessions.closeAll().catch(()=>undefined);};
        server.registerTool('browser_session',{
          description:'Open, inspect, pause, take over, resume and close a local browser session on loopback. A journey connects to the returned endpoint with browser.wsEndpoint. Pause holds everything clients send until resume. Takeover does the same for a headed session so a person can use its window. Local sessions close with this server. Set provider for an explicitly enabled remote run. Remote sessions support list, inspect and approved lifecycle changes, never open.',
          inputSchema:{provider:z.enum(['fleet','third-party']).optional(),action:z.enum(['list','open','inspect','pause','takeover','resume','close']),browser:z.enum(['chrome','edge','chromium','firefox','webkit']).optional(),
            headed:z.boolean().optional(),cdp:z.boolean().optional().describe('Also return a cdpEndpoint for a Chromium-family session.'),webdriver:z.boolean().optional().describe('Also start chromedriver for a Chromium-family session and return how a WebDriver client attaches.'),leaseMs:z.number().int().positive().max(86400000).optional(),session:sessionId.optional()}
        },async ({provider,action,browser,headed,cdp,webdriver,leaseMs,session},extra)=>wrap(async()=>{
          if(provider){
            const remote=configuredSessions(provider,true);
            if(action==='open'||[browser,headed,cdp,webdriver,leaseMs].some(v=>v!==undefined))throw Error('Remote sessions cannot be launched here.');
            if(action==='list'){
              if(session)throw Error('List does not take a session.');
              return remote.discover(extra.signal);
            }
            if(!session)throw Error(action+' needs a session');
            if(action==='inspect')return remote.inspect(session,extra.signal);
            if(!options.allowWrites)throw Error('Changing remote sessions requires --allow-writes.');
            return remote.control(session,action,extra.signal,async runId=>{
              const reply=await server.server.elicitInput({mode:'form',message:'Approve '+action+' on '+provider+' session '+session+' for run '+runId+'?',
                requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Change remote browser session'}},required:['confirm']}},{signal:extra.signal});
              return reply.action==='accept'&&reply.content?.confirm===true;
            });
          }
          if(session&&!z.string().uuid().safeParse(session).success)throw Error('Local session ID must be a UUID.');
          if(action==='list') return {browsers:(await Promise.all(sessions.report().map(async({id})=>(await sessions.discover(id,extra.signal)).map(row=>({provider:id,...row}))))).flat()};
          if(action==='open'){
            if(!browser) throw Error('open needs a browser');
            return sessions.launch(browser==='chrome'||browser==='edge'?'installed':'downloaded',{browser,leaseMs,headless:!headed,cdp,webdriver},extra.signal);
          }
          if(!session) throw Error(action+' needs a session');
          if(action==='close'){await sessions.close(session);return {id:session,state:'closed'};}
          if(action!=='inspect') await sessions[action](session);
          return sessions.inspect(session);
        }));
      }
    },
  },
  flows:{
    edit({server,service,options}:McpContext){
      const flowInputs={element:z.string().min(1).optional().describe('Refresh one named page locator such as shop.buy. Omit only and restore.'),only:z.string().min(1).optional().describe('Refresh only this pinned path, keeping other dependencies frozen. Mutually exclusive with restore.'),path:z.string().min(1),scenario:z.string().min(1),restore:z.string().regex(/^[a-f0-9]{64}$/).optional()};
      server.registerTool('flow_compare',{
        description:'Preview one scenario against upstream flow, instruction and page map files or a local snapshot. Returns hashes and changed paths without file contents.',
        inputSchema:flowInputs
      },async ({path,scenario,restore,only,element})=>wrap(()=>service.compareFlows(path,scenario,restore,only,element)));
      if(options.allowWrites) server.registerTool('flow_pin',{
        description:'After flow_compare, save a reviewed snapshot and update one scenario with client confirmation. Does not compile or run.',
        inputSchema:{...flowInputs,revision:z.string().regex(/^[a-f0-9]{64}$/)}
      },async ({path,scenario,revision,restore,only,element},extra)=>wrap(()=>service.pinFlows(path,scenario,revision,restore,async review=>{
        const reply=await server.server.elicitInput({mode:'form',message:'Save flow snapshot and edit the selected scenario? '+review,
          requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Pin reviewed dependencies'}},required:['confirm']}},{signal:extra.signal});
        return reply.action==='accept'&&reply.content?.confirm===true;
      },extra.signal,only,element)));
      const rewriteInputs={path:z.string().min(1),scenario:z.string().min(1),detach:z.string().max(200).optional().describe('Step such as steps[0] to detach into editable steps. Omit for suggested flow matches.')};
      server.registerTool('flow_suggest',{
        description:'Suggest existing local flows that expand to exactly the authored steps, or preview detaching one flow call. Returns names, positions, parameter names and revisions without source text.',
        inputSchema:rewriteInputs
      },async ({path,scenario,detach})=>wrap(()=>service.suggestFlows(path,scenario,detach)));
      if(options.allowWrites) server.registerTool('flow_rewrite',{
        description:'After flow_suggest, apply one reviewed suggestion or detach with client confirmation. Does not compile or run.',
        inputSchema:{...rewriteInputs,revision:z.string().regex(/^[a-f0-9]{64}$/)}
      },async ({path,scenario,revision,detach},extra)=>wrap(()=>service.rewriteFlows(path,scenario,revision,detach,async review=>{
        const reply=await server.server.elicitInput({mode:'form',message:'Edit the scenario steps? '+review,
          requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Apply reviewed flow edit'}},required:['confirm']}},{signal:extra.signal});
        return reply.action==='accept'&&reply.content?.confirm===true;
      },extra.signal)));
    },
    resolve({server,service}:McpContext){
      server.registerTool('project_tools',{
        description:'List declared tool signatures, fixed MCP resource aliases, source types, transport effects, trust requirements, managed execution restrictions and eligible AI phases offline. Does not connect, execute or grant permission.',
        inputSchema:{path:z.string().min(1)}
      },async ({path})=>wrap(()=>service.projectTools(path)));
      server.registerTool('flow_resolve',{
        description:'Inspect expanded AI steps, nested flow paths, effective modes, control evidence requirements, bounded decision estimates and ordered guidance sources. Omits prompt and directive text. No execution or inference.',
        inputSchema:{path:z.string().min(1),scenario:z.string().optional()}
      },async ({path,scenario})=>wrap(()=>service.resolveFlows(path,scenario)));
    },
  },
  project:{
    manage({server,service,options,httpAi}:McpContext){
      const freezeInput={path:z.string().min(1).max(512).regex(/\.ya?ml$/i)};
      if(options.allowWrites)server.registerTool('project_compile',{
        description:'After project_manifest, compile a reviewed workspace project and write its compilation lock. Requires client confirmation and the current revision. With live set, unresolved page-target questions are put to the client as a form and never guessed. Only the separate local HTTP model, when configured, is called. No test runs.',
        inputSchema:{path:z.string().min(1).max(512).regex(/\.ya?ml$/i),revision:z.string().regex(/^[a-f0-9]{64}$/),scenario:z.string().min(1).max(256).optional(),live:z.boolean().default(false).describe('Compile against a live browser page. Only then can the compiler ask which control to use.')}
      },async ({path,revision,scenario,live},extra)=>wrap(async()=>service.compileProject(path,revision,async summary=>{
        const reply=await server.server.elicitInput({mode:'form',message:'Compile this project and write its lock? '+summary,
          requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Compile and write the lock'}},required:['confirm']}},{signal:extra.signal});
        return reply.action==='accept'&&reply.content?.confirm===true;
      },async(question,signal)=>{
        const reply=await server.server.elicitInput({mode:'form',message:question.path+' · '+question.prompt,
          requestedSchema:{type:'object',properties:{option:{type:'string',title:'Choice',oneOf:question.options.map(o=>({const:o.id,title:o.label}))}},required:['option']}},{signal});
        if(reply.action!=='accept'||typeof reply.content?.option!=='string')throw Error('Compilation cancelled');
        return {questionId:question.id,optionId:reply.content.option};
      },extra.signal,httpAi&&(await import('./journey/provider.js')).createProvider({provider:'local',model:httpAi.model,endpoint:httpAi.origin+'/v1',signal:extra.signal,timeoutMs:15000}),scenario,live)));
      if(httpAi)server.registerTool('project_write_preview',{
        description:'Turn words into requests, load or failure criteria for a workspace project with the separate local HTTP model. Returns the change as a masked diff and writes nothing. With write access it also returns the file text for project_apply. Secret values in the words are refused. No test runs.',
        inputSchema:{path:z.string().min(1).max(512).regex(/\.ya?ml$/i),words:z.string().min(1).max(4000),kind:z.enum(['requests','load','criteria']).default('requests')}
      },async ({path,words,kind},extra)=>wrap(async()=>{
        const {createProvider}=await import('./journey/provider.js');
        return service.previewWords(path,words,kind,createProvider({provider:'local',model:httpAi.model,endpoint:httpAi.origin+'/v1',signal:extra.signal,timeoutMs:60000}).ask);
      }));
      server.registerTool('project_freeze_preview',{
        description:'Check a compiled journey offline. Return source and frozen revisions, counts and any omission of compiler-only tools without exposing source or running AI.',
        inputSchema:freezeInput
      },async ({path})=>wrap(()=>service.previewFreeze(path)));
      if(options.allowWrites)server.registerTool('project_freeze',{
        description:'After project_freeze_preview, copy a reviewed project into a new workspace directory with generated actions pinned. Runtime AI stays active for future runs. Requires client confirmation.',
        inputSchema:{...freezeInput,output:z.string().min(1).max(100),revision:z.string().regex(/^[a-f0-9]{64}$/)}
      },async ({path,output,revision},extra)=>wrap(()=>service.freezeProject(path,output,revision,async summary=>{
        const reply=await server.server.elicitInput({mode:'form',message:'Write a separate project with generated actions pinned? Runtime AI steps are retained. '+summary,
          requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Create this frozen project'}},required:['confirm']}},{signal:extra.signal});
        return reply.action==='accept'&&reply.content?.confirm===true;
      },extra.signal)));
      server.registerTool('project_manifest',{description:'Review project revision, file size and binding counts locally. Returns no source or filenames.',inputSchema:{path:z.string().min(1)}},async ({path})=>wrap(()=>service.projectManifest(path)));
      const workerCount=z.number().int().min(1).max(10000);
      server.registerTool('project_inspect',{
        description:'Inspect a frozen load bundle in the workspace offline. Optionally verify revision and preview workers by count or ordered workerGroups of {count, weight}. Execution order follows the YAML. No scenario names, source, uploads or test runs.',
        annotations:{readOnlyHint:true,openWorldHint:false},
        inputSchema:z.object({
          path:z.string().min(1).max(512),revision:z.string().regex(/^[a-f0-9]{64}$/).optional(),
          workers:workerCount.optional(),
          workerGroups:z.array(z.object({count:workerCount,weight:z.number().positive().max(1000000)}).strict()).min(1).max(100).optional(),
        }).strict()
      },async ({path,revision,workers,workerGroups},extra)=>wrap(async()=>{
        if(workers!==undefined&&workerGroups!==undefined)throw Error('Choose either workers or workerGroups.');
        return service.inspectLoadBundle(path,revision,workers??workerGroups,extra.signal);
      }));
      server.registerTool('inspect_policy',{description:'Show the effective mode, ai_fallback and heal policy of every step in a workspace journey project with the scope that set it. Offline; no test execution.',annotations:{readOnlyHint:true,openWorldHint:false},inputSchema:{project:z.string().min(1)}},async ({project})=>wrap(async()=>{
        const {policyRows,confineToWorkspace}=await import('./inspect.js');
        return policyRows(confineToWorkspace(options.workspace,project));
      }));
      server.registerTool('inspect_heal',{description:'List the heal events a retained run recorded: what changed, the axis (deterministic or ai), attempt and confidence. Offline; no test execution.',annotations:{readOnlyHint:true,openWorldHint:false},inputSchema:{runId:z.string().min(1).describe('Workspace-relative run directory')}},async ({runId})=>wrap(async()=>{
        const {healRows,confineToWorkspace}=await import('./inspect.js');
        return healRows(confineToWorkspace(options.workspace,runId));
      }));
    },
    write({server,service,options}:McpContext){
      server.registerTool('project_validate',{description:'Validate a workspace configuration without running it.',inputSchema:{path:z.string().min(1)}}, async ({path})=>wrap(()=>service.validate(path)));
      server.registerTool('project_create',{description:'Create one new native YAML journey at the workspace root after explicit approval. Never overwrites an existing file.',inputSchema:{path:z.string().min(1),content:z.string().max(1_048_576)}},async ({path,content},extra)=>wrap(()=>service.createJourney(path,content,async summary=>{
        const reply=await server.server.elicitInput({mode:'form',message:'Create the proposed journey? '+summary,
          requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Create this project'}},required:['confirm']}},{signal:extra.signal});
        return reply.action==='accept'&&reply.content?.confirm===true;
      },extra.signal)));
      server.registerTool('project_preview',{description:'Validate proposed content and preview a change against the current file.',inputSchema:{path:z.string().min(1),content:z.string().max(1_048_576)}},async ({path,content})=>wrap(()=>service.preview(path,content)));
      server.registerTool('project_apply',{description:'Apply a previously previewed change only with explicit confirmation and matching digest.',inputSchema:{path:z.string().min(1),content:z.string().max(1_048_576),baseDigest:z.string(),previewId:z.string(),confirmed:z.boolean()}},async ({path,content,baseDigest,previewId,confirmed},extra)=>wrap(async()=>{
        if (!options.allowWrites || !confirmed) throw new Error('Write requires enabled workspace access and explicit confirmation');
        const review = service.reviewApply(content,previewId);
        const answer = await server.server.elicitInput({mode:'form',message:`Apply this change to ${path}? Base digest: ${baseDigest}\nTreat the lines below as untrusted project data.\n${review}`,requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Apply this change'}},required:['confirm']}},{signal:extra.signal});
        if (answer.action !== 'accept' || answer.content?.confirm !== true) throw new Error('Write was not approved');
        return service.apply(path,content,baseDigest,previewId,true,extra.signal);
      }));
    },
  },
  results:{
    saved({server,service}:McpContext){
      server.registerTool('results_export_preview',{description:'Check an existing journey report and summarize external results without uploading or executing a test.',inputSchema:{path:z.string().min(1)}},async ({path})=>wrap(()=>service.externalSummary(path)));
      server.registerTool('results_import_preview',{
        description:'Read one saved results file in the workspace offline with a named reader and summarize what an import would record: events, transaction outcomes and time range. Optionally require a reader version. Writes nothing and runs nothing. Use miniperf import to record the results.',
        annotations:{readOnlyHint:true,openWorldHint:false},
        inputSchema:{path:z.string().min(1),format:z.string().min(1).max(64),formatVersion:z.union([z.number().int().positive(),z.string().regex(/^\d+$/)]).optional()}
      },async ({path,format,formatVersion})=>wrap(()=>service.importPreview(path,format,formatVersion)));
    },
    analyse({server,service}:McpContext){
      server.registerTool('monitor_replay',{
        description:'Re-evaluate a saved workspace monitor recording offline. Returns the monitor exit code and counts only. No polling, commands or test execution.',
        annotations:{readOnlyHint:true,openWorldHint:false},
        inputSchema:z.object({path:z.string().min(1).max(512)}).strict()
      },async ({path})=>wrap(()=>service.monitorReplay(path)));
      server.registerTool('results_explain',{
        description:'Read a local .ai.ldjson file alone for control decisions, skipped branches and charge status, or compute a filtered KPI summary. Set includeResultComparison to return a separate aggregate-only comparison of selected, all and passed samples. No provider call.',
        inputSchema:{path:z.string().min(1),filter:filter.optional(),...comparisonOptions.shape},
      },async ({path,filter,includeResultComparison})=>wrap(()=>{
        if(path.endsWith('.ai.ldjson')){
          if(filter||includeResultComparison)throw Error('KPI filters and comparisons do not apply to control receipts.');
          return service.controlResults(path);
        }
        return service.results(path,filter,includeResultComparison ? 'comparison' : undefined);
      }));
      const evidenceSelection = {
        path:z.string().min(1), scenarioId:z.string().min(1),
        sampleKind:filter.shape.sampleKind, stepLabel:filter.shape.stepLabel
      };
      server.registerTool('evidence_list',{
        description:'List failed-exchange metadata without bodies. Omit both filters for all samples. With sampleKind, stepLabel selects an exact step and defaults to the root.',
        inputSchema:evidenceSelection
      },async ({path,scenarioId,...scope})=>wrap(()=>service.evidence(path,scenarioId,undefined,false,scope)));
      server.registerTool('evidence_detail',{
        description:'Use the scenario index returned by evidence_list and repeat its filters. Body snippets require explicit session access.',
        inputSchema:{...evidenceSelection,index:z.number().int().nonnegative(),includeBody:z.boolean().optional()}
      },async ({path,scenarioId,index,includeBody,...scope})=>wrap(()=>service.evidence(path,scenarioId,index,includeBody,scope)));
    },
  },
  debug:{
    journey({server,service,options,httpAi}:McpContext,close:()=>Promise<void>){
      const allowLocalRun=options.allowLocalRun!;
      const session=new AbortController();
      const origin=allowLocalRun;
      let debugging=false;
      const debugInput={schemaVersion:z.literal('1.0.0'),path:z.string().min(1)};
      const debug=(path:string,request:AbortSignal,ai?:McpOptions['httpAi'])=>wrap(async()=>{
        if(debugging)throw Error('A debug run is already pending');
        debugging=true;
        try {
          const signal=AbortSignal.any([session.signal,request]);
          const approve=async(message:string)=>{
            const reply=await server.server.elicitInput({mode:'form',message,
              requestedSchema:{type:'object',properties:{confirm:{type:'boolean',title:'Run reviewed plan'}},required:['confirm']}},{signal});
            return reply.action==='accept'&&reply.content?.confirm===true;
          };
          const result=ai?await service.debugHttpAi(path,origin,ai,signal,approve):
            await service.debugJourney(path,origin,signal,summary=>
              approve('Run this GET plan with the listed retry limits, without redirects or cookies? '+summary));
          return {schemaVersion:'1.0.0',...result};
        } finally {debugging=false;}
      });
      server.registerTool('journey_debug',{
        description:'Approve up to ten local GET attempts including retries. Return logical request timings and the first failing step. No redirects, cookies, browser, tools or inference.',
        inputSchema:debugInput
      },async ({path},extra)=>debug(path,extra.signal));
      if(httpAi)server.registerTool('journey_http_ai_debug',{
        description:'Review the optional generated native driver, local GET targets, runtime act, type and read follow-ups, instructions and decision budget before sending response status and masked bodies to a separate local model. Requires confirmation. Returns counts and pass status only.',
        inputSchema:z.strictObject(debugInput)
      },async ({path},extra)=>debug(path,extra.signal,httpAi));
      server.server.onclose=()=>{session.abort();void close().catch(()=>{process.exitCode=1;});};
    },
  },
};
export async function createMcpServer(options: McpOptions): Promise<McpServer> {
  const {allowLocalRun,allowCloudRun}=options;
  if(allowCloudRun!==undefined&&(!options.workspace||!options.cloud||
    typeof allowCloudRun!=='string'||!/^[a-f0-9]{64}$/.test(allowCloudRun)))throw new CliArgumentError(mcpUsage);
  let httpAi:McpOptions['httpAi'];
  if(options.httpAi!==undefined){
    const {origin,model}=options.httpAi??{};
    if(!options.workspace||!allowLocalRun||!origin||!validModel(model))throw new CliArgumentError(mcpUsage);
    const {checkedOrigin}=await import('./assistant/local-run.js');
    const endpoint=checkedOrigin(origin);
    if(endpoint===checkedOrigin(allowLocalRun))throw new CliArgumentError('Use a separate loopback HTTP model origin.');
    httpAi=Object.freeze({origin:endpoint,model});
  }
  if(options.debugAI&&(!options.workspace||!options.allowBrowserDebug||!validModel(options.debugAI.model)))
    throw new CliArgumentError(mcpUsage);
  if(options.browserScripts!==undefined&&(!options.workspace||!options.allowBrowserDebug||
    !Array.isArray(options.browserScripts)||options.browserScripts.length>16||
    new Set(options.browserScripts).size!==options.browserScripts.length||
    options.browserScripts.some(path=>typeof path!=='string'||!validDebugAsset(path))))throw new CliArgumentError(mcpUsage);
  const service = await AssistantService.create(options.workspace,{allowWrites:options.allowWrites,allowEvidenceDetails:options.allowEvidenceDetails});
  const server = new McpServer({name:'miniperf',version:'1.0.0'});
  const context:McpContext={server,service,options,httpAi};
  const area=<T>(name:string)=>hostPart<Promise<T>>('mcpTools',name);
  type Areas=typeof mcpAreas;
  const [compilation,browser,flows,project,results]=await Promise.all([area<Areas['compilation']>('compilation'),area<Areas['browser']>('browser'),
    area<Areas['flows']>('flows'),area<Areas['project']>('project'),area<Areas['results']>('results')]);
  compilation.compare(context);
  await browser.session(context);
  flows.edit(context);
  flows.resolve(context);
  compilation.author(context);
  project.manage(context);
  results.saved(context);
  project.write(context);
  results.analyse(context);
  // Read only the installed bundle. Never resolve guidance from the user's workspace.
  for (const [name, path, description] of [
    ['skill', 'agent-skill/SKILL.md', 'MiniPerf agent workflows and approvals'],
    ['tools', 'agent-skill/references/tools.md', 'Built-in MiniPerf tools by startup permission'],
    ['errors', 'docs/errors.md', 'Error codes and which actions are safe to retry'],
  ] as const) {
    const file = new URL('../' + path, import.meta.url);
    server.registerResource(name, 'miniperf://' + name, {mimeType:'text/markdown',description},
      async uri => ({contents:[{uri:uri.href,mimeType:'text/markdown',text:await readFile(file,'utf8')}]}));
  }
  // Offline contracts, the same bytes as `miniperf project schema`.
  const {journeyContracts}=await import('./schemas/journey.js');
  for(const kind of ['project','lock','bundle']){
    const {schema}=journeyContracts.find(item=>item.kind===kind)!;
    server.registerResource(kind+'-schema','miniperf://schema/'+kind,{mimeType:'application/schema+json',description:'JSON Schema for a journey '+kind},
      async uri=>({contents:[{uri:uri.href,mimeType:'application/schema+json',text:JSON.stringify(schema)}]}));
  }
  server.registerResource('capabilities','miniperf://capabilities',{description:'Local assistant capabilities and schema version',mimeType:'application/json'},async uri=>({contents:[{uri:uri.href,mimeType:'application/json',text:JSON.stringify({version:'1.0.0',workspaceScoped:true,replayFormats:(await import('./executors/import-snapshot.js')).replayFormats(),writesEnabled:options.allowWrites === true,trafficControl:allowLocalRun!==undefined,hosted:false,...(httpAi?{httpAiDebug:true}:{}),...(options.allowFreeCheck?{freeRuntimeAllowance:true}:{}),...(options.allowBrowserDebug?{browserDebug:true}:{}),...(options.browserScripts?{browserScripts:true}:{}),...(options.cloud?{cloudPreview:true,...(allowCloudRun&&{cloudRun:true}),cloudApply:options.allowWrites===true}:{}),evidenceDetailsEnabled:options.allowEvidenceDetails === true})}]}));
  server.registerPrompt('explain_results',{description:'Explain a selected result cohort using a local results summary.',argsSchema:{question:z.string()}},({question})=>({messages:[{role:'user',content:{type:'text',text:`Explain the results with precise units and state missing evidence. User question: ${question}`}}]}));
  await registerPluginTools(server,service,options.workspace,options.plugins ?? (await installedPluginPackages(options.workspace)).filter(p=>p.signed).map(p=>p.name),filter);
  const cloudArea=()=>hostPart<{freeAllowance:(server:McpServer,origin:string)=>Promise<unknown>;destination:(...args:Parameters<typeof import('./assistant/cloud.js').registerCloud>)=>Promise<unknown>}>('mcpTools','cloud');
  const debugArea=()=>area<{journey:Areas['debug']['journey'];browser:(...args:Parameters<typeof import('./assistant/browser-debug.js').registerBrowserDebug>)=>Promise<unknown>}>('debug');
  if(allowLocalRun!==undefined) {
    const registerOperator=await area<typeof import('./assistant/operator.js').registerLocalOperator>('operator');
    const close=await registerOperator(server,options.workspace,allowLocalRun);
    (await debugArea()).journey(context,close);
  }
  if(options.allowBrowserDebug)await (await debugArea()).browser(server,service,options.allowBrowserDebug,options.browserScripts,options.debugAI);
  if(options.allowFreeCheck!==undefined)await cloudArea().freeAllowance(server,options.allowFreeCheck);
  if(options.cloud)await cloudArea().destination(server,service,options.cloud,options.allowWrites===true,options.allowCloudCancel===true,allowCloudRun);
  return server;
}
/** Streamable HTTP on the loopback interface only. Every request needs the bearer token. */
export async function serveMcpHttp(options: McpOptions & {http:{port:number;tokenEnv:string}}, env:NodeJS.ProcessEnv=process.env) {
  const token=env[options.http.tokenEnv];
  if(!token||token.length<16)throw new Error('Set '+options.http.tokenEnv+' to a secret of at least 16 characters');
  const expected=Buffer.from('Bearer '+token);
  const sessions=new Map<string,StreamableHTTPServerTransport>();
  const http=createServer((request,response)=>{void (async()=>{
    const reply=(status:number)=>{response.writeHead(status).end();};
    const {port}=http.address() as {port:number};
    // A browser page sends Origin, and a rebound DNS name sends another Host.
    if(request.headers.origin!==undefined||![`127.0.0.1:${port}`,`localhost:${port}`].includes(request.headers.host??''))return reply(403);
    const given=Buffer.from(request.headers.authorization??'');
    if(given.length!==expected.length||!timingSafeEqual(given,expected))return reply(401);
    if(request.url!=='/mcp')return reply(404);
    const id=request.headers['mcp-session-id'];
    let transport=typeof id==='string'?sessions.get(id):undefined;
    if(!transport){
      if(id!==undefined)return reply(404);
      if(sessions.size>=16)return reply(503);
      const created:StreamableHTTPServerTransport=new StreamableHTTPServerTransport({sessionIdGenerator:randomUUID,
        onsessioninitialized:session=>{sessions.set(session,created);}});
      created.onclose=()=>{if(created.sessionId)sessions.delete(created.sessionId);};
      await (await createMcpServer(options)).connect(created);
      transport=created;
    }
    await transport.handleRequest(request,response);
  })().catch(()=>{if(!response.headersSent)response.writeHead(500);response.end();});});
  await new Promise<void>((resolve,reject)=>{http.once('error',reject);http.listen(options.http.port,'127.0.0.1',resolve);});
  const close=async()=>{
    await Promise.all([...sessions.values()].map(transport=>transport.close()));
    http.closeAllConnections();
    await new Promise<void>(resolve=>http.close(()=>resolve()));
  };
  return {url:`http://127.0.0.1:${(http.address() as {port:number}).port}/mcp`,close};
}

export async function runMcpServer(options: McpOptions): Promise<void> {
  if(options.http){
    const served=await serveMcpHttp({...options,http:options.http});
    console.error('MCP server listening on '+served.url);
    const stop=()=>{void served.close();};
    process.once('SIGINT',stop);process.once('SIGTERM',stop);
    return;
  }
  const server = await createMcpServer(options);
  await server.connect(new StdioServerTransport());
  if(options.allowLocalRun!==undefined||options.cloud||options.allowBrowserDebug||options.allowFreeCheck!==undefined) {
    const stop=()=>{void server.close().catch(()=>{process.exitCode=1;});};
    const cleanup=server.server.onclose;
    server.server.onclose=()=>{
      process.stdin.off('end',stop);process.off('SIGINT',stop);process.off('SIGTERM',stop);cleanup?.();
    };
    process.stdin.once('end',stop);process.once('SIGINT',stop);process.once('SIGTERM',stop);
    if(process.stdin.readableEnded)stop();
  }
}
