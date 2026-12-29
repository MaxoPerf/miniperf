import {fetch} from './fetch.js';
import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {mkdir,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer,request as httpRequest,type IncomingMessage,type Server,type ServerResponse,type OutgoingHttpHeaders} from 'node:http';
import {connect as tcpConnect,type Socket} from 'node:net';
import {dirname,join,resolve} from 'node:path';
import {pipeline} from 'node:stream';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport,getDefaultEnvironment} from '@modelcontextprotocol/sdk/client/stdio.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {Server as McpServer} from '@modelcontextprotocol/sdk/server/index.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {CallToolRequestSchema,ErrorCode,ListResourcesRequestSchema,ListToolsRequestSchema,McpError,ReadResourceRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {parse} from 'yaml';
import {z} from 'zod';
import {parseArgs} from './cli-options.js';
import {CliArgumentError} from './arguments.js';
import {publicTunnel,tunnelNames,type JourneyTunnel,type TunnelLoader} from './journey/tunnels.js';
import {validate} from './schemas/index.js';
import {readProject} from './journey/project.js';
import {askAgent} from './journey/provider.js';
import type {Duplex} from 'node:stream';

export const connectUsage=`miniperf connect [connect.yaml] [--allow NAME ...]
  Without --allow, preview what the file declares. Nothing is started or exposed.
  --allow NAME              Expose this declared capability (repeatable, deny by default)
  --publish NAME            Also publish this allowed capability through a MaxoPerf tunnel
  --publish-token NAME=ENV  Use a named tunnel token from this environment variable
  --ttl DURATION            Session lifetime such as 10m or 1h (default 30m, maximum 8h)
  --token-dir DIR           Parent directory for session credential files (default .miniperf/connect)
  --register                Register the session with MaxoPerf so it can be revoked there
  --run RUN_ID              Bind a registered session to a run and close it when the run ends
  --project FILE            In a preview, list what this journey needs from a live connection
  --json                    Write machine-readable preview and audit events

Each capability gets its own loopback listener and session credential.
Press Ctrl+C to revoke every credential and close the session.`;

const name=z.string().regex(/^(?!(?:__proto__|prototype|constructor)$)[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/);
const loopback=new Set(['127.0.0.1','[::1]','localhost']);
const local=(value:string,protocol='http:')=>{
  const url=URL.parse(value);
  return !!url&&url.protocol===protocol&&loopback.has(url.hostname)&&!url.username&&!url.password&&!url.hash;
};
const appSchema=z.strictObject({
  app:z.string().refine(v=>local(v)&&URL.parse(v)!.origin===v,'must be a loopback HTTP origin such as http://127.0.0.1:3000'),
  paths:z.array(z.string().regex(/^\/(?:[a-zA-Z0-9._~-]+\/)*(?:\*|[a-zA-Z0-9._~-]*)$/)).min(1).max(64),
  methods:z.array(z.enum(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'])).min(1).default(['GET','HEAD']),
  websocket:z.boolean().default(false),
});
const browserSchema=z.strictObject({
  browser:z.string().refine(v=>local(v,'ws:'),'must be a loopback WebSocket URL such as ws://127.0.0.1:9222/devtools/browser/ID'),
});
const agentSchema=z.strictObject({
  // The session holder writes the whole prompt, so only an agent whose file and shell tools are verifiably off.
  agent:z.string().refine(value=>value==='claude','only claude can be shared. The file and shell tools of codex, cursor and agy cannot be verifiably disabled'),
  model:z.string().regex(/^[\w.:\/-]{1,128}$/).optional(),
  calls:z.number().int().min(1).max(10000).default(100),
});
const mcpSchema=z.strictObject({
  mcp:z.union([
    z.strictObject({command:z.string().min(1),args:z.array(z.string()).default([]),env:z.array(z.string().regex(/^[a-zA-Z_]\w*$/)).default([])}),
    z.strictObject({url:z.string().refine(v=>local(v),'must be a loopback HTTP URL')}),
  ]),
  tools:z.array(z.string().min(1).max(128)).max(128).default([]),
  resources:z.array(z.string().min(1).max(2048)).max(64).default([]),
}).refine(c=>c.tools.length+c.resources.length>0,'list at least one tool or resource');
const manifestSchema=z.strictObject({version:z.literal(1),capabilities:z.record(name,z.union([appSchema,mcpSchema,browserSchema,agentSchema]))});
type Capability=z.infer<typeof manifestSchema>['capabilities'][string];

/** The subset of Chat Completions that MiniPerf sends: text parts and at most one picture. */
function chatRequest(body:unknown){
  const part=z.union([z.object({type:z.literal('text'),text:z.string()}),
    z.object({type:z.literal('image_url'),image_url:z.object({url:z.string().regex(/^data:image\/(?:png|jpeg);base64,/)})})]);
  const parsed=z.object({stream:z.literal(false).optional(),
    messages:z.array(z.object({role:z.enum(['system','user']),content:z.union([z.string(),z.array(part)])})).min(1).max(8)}).safeParse(body);
  if(!parsed.success)return;
  const parts=parsed.data.messages.flatMap(m=>typeof m.content==='string'?[{type:'text' as const,text:m.content}]:m.content);
  const images=parts.flatMap(p=>p.type==='image_url'?[p.image_url.url.slice(p.image_url.url.indexOf(',')+1)]:[]);
  const text=parts.flatMap(p=>p.type==='text'?[p.text]:[]).join('\n');
  if(images.length>1||!text||Buffer.byteLength(text)>131072)return;
  return {text,image:images[0]};
}

export async function readManifest(file:string){
  const raw=parse(await readFile(file,'utf8'));
  const parsed=manifestSchema.safeParse(raw);
  if(!parsed.success)throw Error('Invalid connect file: '+parsed.error.issues.slice(0,3)
    .map(i=>(i.path.join('.')||'file')+' '+i.message).join('; '));
  // The published schema is the contract. Refuse anything it would not accept.
  const violations=validate('connect-manifest','1.0.0',raw);
  if(violations.length)throw Error('Invalid connect file: '+violations.slice(0,3).join('; '));
  return parsed.data;
}

const kindOf=(capability:Capability)=>'app' in capability?'app':'browser' in capability?'browser':'agent' in capability?'agent':'mcp';

function describe(capability:Capability){
  if('browser' in capability)return {kind:'browser',target:new URL(capability.browser).host};
  if('agent' in capability)return {kind:'agent',agent:capability.agent,model:capability.model,calls:capability.calls};
  return 'app' in capability?
    {kind:'app',target:capability.app,paths:capability.paths,methods:capability.methods,websocket:capability.websocket}:
    {kind:'mcp',...'command' in capability.mcp?
      {command:[capability.mcp.command,...capability.mcp.args],env:capability.mcp.env}:{target:new URL(capability.mcp.url).origin},
      tools:capability.tools,resources:capability.resources};
}

/** Classify journey resources without contacting anything. */
export function projectNeeds(file:string){
  const bundle=readProject(resolve(file));
  const {project,plans}=bundle;
  const needs:{resource:string;requires:'live-connection'|'bundled'|'remote'}[]=[];
  const map=(value:unknown)=>Object.entries((value??{}) as Record<string,Record<string,unknown>>);
  const where=(url:unknown)=>{
    const parsed=URL.parse(String(url));
    return parsed&&loopback.has(parsed.hostname)?'live-connection':'remote';
  };
  for(const [alias,server] of map((project.mcp as {servers?:unknown}|undefined)?.servers))
    needs.push({resource:'mcp.servers.'+alias,requires:server.tunnel!==undefined?'live-connection':server.command!==undefined?'bundled':where(server.url)});
  for(const [tool,spec] of map(project.tools))
    if(spec.mcp===undefined)needs.push({resource:'tools.'+tool,requires:spec.http===undefined?'bundled':where(spec.http)});
  // Addresses the journey itself names. A cloud worker cannot reach this machine's loopback.
  const origins=new Set<string>(),seen=new Set<object>();
  const visit=(value:unknown)=>{
    if(typeof value==='string'){
      const origin=/^(?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?(?=$|[\/?#]|:?\$\{)/i.exec(value)?.[0];
      if(origin)origins.add(origin.toLowerCase());
    }else if(value&&typeof value==='object'&&!seen.has(value)){
      seen.add(value);
      Object.values(value).forEach(visit);
    }
  };
  visit([project.config,project.variables,project.profiles,project.datasets,project.headers,
    project.hooks,project.browser,project.monitors,plans.map(plan=>[plan.scenario,plan.steps])]);
  for(const origin of [...origins].sort())needs.push({resource:origin,requires:'live-connection'});
  const aliases=new Set(plans.flatMap(plan=>tunnelNames(bundle,plan)));
  for(const alias of [...aliases].sort())needs.push({resource:'tunnel.'+alias,requires:'live-connection'});
  return needs;
}

export type AuditEvent={time:string;session:string;capability?:string;event:string;operation?:string;status?:number;outcome?:string};
export interface BridgeOptions {
  file:string;
  allow:string[];
  publish?:string[];
  publishTokens?:Record<string,string>;
  ttlMs:number;
  tokenDir:string;
  signal:AbortSignal;
  audit:(event:AuditEvent)=>void;
  tunnelLoader?:TunnelLoader;
  /** Bind the session to a remote registry. It resolves `revoked` to end the session. */
  /** The session is bound to a managed run. Managed workers reach only app tunnels. */
  managedRun?:boolean;
  register?:(info:ConnectRegistration)=>Promise<{revoked:Promise<string>;end():Promise<void>}>;
}
/** What a registry learns: never credentials, local addresses, paths or commands. */
export interface ConnectRegistration {
  session:string;expiresAt:string;capabilities:{name:string;kind:string;publicOrigin?:string}[];
}

const maxInflight=32;
const hopByHop=['connection','keep-alive','proxy-authenticate','proxy-authorization','te','trailer','transfer-encoding','upgrade','host'];
const digest=(value:string)=>createHash('sha256').update(value).digest();

function reply(res:ServerResponse,status:number,message:string){
  if(res.headersSent){res.destroy();return;}
  res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'}).end(JSON.stringify({error:message}));
}

function cookies(header:string|undefined){
  return (header??'').split(';').map(part=>part.trim()).filter(Boolean);
}

function presented(req:IncomingMessage,capability:string){
  const bearer=/^Bearer (.+)$/.exec(req.headers.authorization??'')?.[1];
  const cookie=cookies(req.headers.cookie).find(c=>c.startsWith('miniperf_session_'+capability+'='));
  return [req.headers['miniperf-session'],bearer,cookie?.slice(cookie.indexOf('=')+1)].filter((v):v is string=>typeof v==='string');
}

function allowedPath(raw:string,paths:string[]){
  const path=raw.split('?',1)[0];
  // Match the raw path and refuse every spelling an upstream could normalize differently.
  if(!path.startsWith('/')||path.startsWith('//')||/\\|\.\.|%2e|%2f|%5c|%00|\/\.(?:\/|$)/i.test(path))return;
  return paths.find(p=>p.endsWith('*')?path.startsWith(p.slice(0,-1)):path===p);
}

async function reachable(origin:string){
  const url=new URL(origin);
  await new Promise<void>((done,fail)=>{
    const socket=tcpConnect({host:url.hostname.replace(/^\[|\]$/g,''),port:Number(url.port||80),timeout:5000});
    socket.once('connect',()=>{socket.destroy();done();});
    socket.once('timeout',()=>socket.destroy(Error('timeout')));
    socket.once('error',fail);
  });
}

async function mcpUpstream(label:string,capability:z.infer<typeof mcpSchema>,cwd:string,signal:AbortSignal){
  const spec=capability.mcp;
  let env:Record<string,string>|undefined;
  if('command' in spec){
    env=getDefaultEnvironment();
    for(const key of spec.env){
      if(process.env[key]===undefined)throw Error('Capability '+label+' needs environment variable '+key);
      env[key]=process.env[key]!;
    }
  }
  const client=new Client({name:'miniperf-connect',version:'1'});
  try{
    await client.connect('command' in spec?
      new StdioClientTransport({command:spec.command,args:spec.args,env,cwd,stderr:'ignore'}):
      new StreamableHTTPClientTransport(new URL(spec.url),{fetch,requestInit:{redirect:'error'}}),{signal,timeout:15000});
    const found=new Set<string>();
    if(capability.tools.length){
      let cursor:string|undefined;
      for(let page=0;page<16;page++){
        const list=await client.listTools({cursor},{signal,timeout:15000});
        for(const tool of list.tools)found.add(tool.name);
        if((cursor=list.nextCursor)===undefined)break;
      }
      const missing=capability.tools.find(tool=>!found.has(tool));
      if(missing)throw Error('missing tool '+missing);
    }
    return client;
  }catch(error){
    await client.close().catch(()=>{});
    const reason=error instanceof Error&&error.message.startsWith('missing tool ')?': '+error.message:'';
    throw Error('Capability '+label+' is not ready'+reason+'. Check the MCP server, then retry.');
  }
}

/** Serve only the allowed capabilities until the signal aborts, the lifetime ends or a tunnel is lost. */
/** A killed process cannot revoke its session. The next start removes credential directories whose owner is gone. */
async function sweepStale(parent:string,current:string){
  for(const entry of await readdir(parent,{withFileTypes:true}).catch(()=>[])){
    if(!entry.isDirectory()||entry.name===current)continue;
    const pid=Number(await readFile(join(parent,entry.name,'owner.pid'),'utf8').catch(()=>''));
    if(!Number.isInteger(pid)||pid<=0)continue;
    try{process.kill(pid,0);continue;}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')continue;}
    await rm(join(parent,entry.name),{recursive:true,force:true});
  }
}

export async function startBridge(options:BridgeOptions){
  const manifest=await readManifest(options.file);
  const allow=[...new Set(options.allow)],publish=new Set(options.publish??[]);
  if(!allow.length)throw Error('Nothing is allowed. Consent to each capability with --allow NAME.');
  for(const label of allow)if(!Object.hasOwn(manifest.capabilities,label))throw Error('Undeclared capability '+label);
  for(const label of publish)if(!allow.includes(label))throw Error('--publish requires --allow '+label);
  if(options.managedRun){
    // A cloud worker reaches an app, or reads MCP resources with a reviewed token secret. It calls no tools
    // and has no path to a browser endpoint or agent. Refuse before anything is exposed.
    const refused=allow.filter(label=>{
      const capability=manifest.capabilities[label];
      return !('app' in capability||'mcp' in capability&&capability.resources?.length);
    });
    if(refused.length)throw Error('Managed workers cannot use '+refused.map(label=>label+' ('+kindOf(manifest.capabilities[label])+')').join(', ')+
      ' yet. A run-bound session serves only app capabilities and MCP resources; allow just those, or run the journey on this machine.');
  }
  for(const label of Object.keys(options.publishTokens??{}))
    if(!publish.has(label))throw Error('--publish-token requires --publish '+label);

  const session=randomUUID(),expiresAt=Date.now()+options.ttlMs;
  const directory=resolve(options.tokenDir,session);
  const lifetime=new AbortController();
  const signal=AbortSignal.any([options.signal,lifetime.signal]);
  const tokens:Buffer[]=[];
  const servers:Server[]=[],clients:Client[]=[],tunnels:JourneyTunnel[]=[];
  // closeAllConnections does not cover upgraded sockets.
  const sockets=new Set<Duplex>();
  let registration:{end():Promise<void>}|undefined;
  const audit=(event:string,rest:Omit<AuditEvent,'time'|'session'|'event'>={})=>
    options.audit({time:new Date().toISOString(),session,event,...rest});
  let ended:string|undefined,closing=false;
  let resolveStopped!:(reason:string)=>void,rejectStopped!:(error:Error)=>void;
  const stopped=new Promise<string>((done,fail)=>{resolveStopped=done;rejectStopped=fail;});
  stopped.catch(()=>{});
  let timer:NodeJS.Timeout|undefined;

  function release(){
    for(const server of servers){server.close();server.closeAllConnections();}
    for(const socket of sockets)socket.destroy();
    return [
      ...clients.map(client=>client.close()),
      ...tunnels.map(tunnel=>Promise.race([tunnel.close(),new Promise((_,fail)=>setTimeout(()=>fail(Error()),5000).unref())])),
      rm(directory,{recursive:true,force:true}),
    ];
  }

  async function close(reason:string,capability?:string){
    if(closing)return;
    closing=true;
    ended=reason;
    clearTimeout(timer);
    lifetime.abort();
    const results=await Promise.allSettled([registration?.end(),...release()]);
    const clean=results.every(r=>r.status==='fulfilled');
    audit(reason,{...(capability?{capability}:{}),outcome:clean?'closed':'cleanup_unconfirmed'});
    if(clean)resolveStopped(reason);else rejectStopped(Error('Connect cleanup could not be confirmed'));
  }

  function listener(label:string,capability:Capability,upstream:Client|undefined,expected:Buffer){
    let inflight=0,calls=0;
    const valid=(value:string)=>timingSafeEqual(digest(value),expected);
    const serve=async(req:IncomingMessage,res:ServerResponse)=>{
      const deny=(status:number,why:string)=>{
        audit('request',{capability:label,outcome:'denied_'+why,status});
        req.resume();
        reply(res,status,why);
      };
      if(Date.now()>=expiresAt||signal.aborted)return deny(401,'expired');
      if(!presented(req,label).some(valid))return deny(401,'credential');
      if(inflight>=maxInflight)return deny(429,'busy');
      if('browser' in capability)return deny(405,'method');
      const limit='mcp' in capability?1<<20:10<<20;
      if(Number(req.headers['content-length']??0)>limit)return deny(413,'body_too_large');
      inflight++;
      res.once('close',()=>{inflight--;});
      if('app' in capability){
        const method=req.method??'GET';
        if(!(capability.methods as string[]).includes(method))return deny(405,'method');
        const pattern=allowedPath(req.url??'',capability.paths);
        if(!pattern)return deny(403,'path');
        forward(req,res,capability.app,label,method+' '+pattern,limit);
      }else{
        if(req.url!==('agent' in capability?'/v1/chat/completions':'/mcp'))return deny(403,'path');
        // Stateless: no server-initiated stream, so nothing to resume or replay.
        if(req.method!=='POST')return deny(405,'method');
        const chunks:Buffer[]=[];
        let size=0;
        for await(const chunk of req){
          if((size+=chunk.length)>limit)return deny(413,'body_too_large');
          chunks.push(chunk);
        }
        let body:unknown;
        try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return deny(400,'json');}
        if('agent' in capability){
          const request=chatRequest(body);
          if(!request)return deny(400,'request');
          // Count before the call: a failed or cut off request may still have used the subscription.
          if(calls>=capability.calls)return deny(429,'call_limit');
          calls++;
          return await complete(res,label,capability,request);
        }
        const server=facade(label,capability,upstream!);
        const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
        res.once('close',()=>{void server.close();});
        await server.connect(transport);
        await transport.handleRequest(req,res,body);
      }
    };
    const server=createServer((req,res)=>{serve(req,res).catch(()=>reply(res,502,'bridge_error'));});
    server.on('upgrade',(req,socket,head)=>{
      socket.on('error',()=>socket.destroy());
      const deny=(status:number,why:string)=>{
        audit('request',{capability:label,outcome:'denied_'+why,status});
        socket.end('HTTP/1.1 '+status+' Denied\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      };
      if(Date.now()>=expiresAt||signal.aborted)return deny(401,'expired');
      let target:URL,path:string,operation:string;
      if('browser' in capability){
        // Playwright and CDP clients often cannot send headers, so the credential may be the whole path.
        const inPath=valid((req.url??'').slice(1));
        if(!inPath&&!presented(req,label).some(valid))return deny(401,'credential');
        target=new URL(capability.browser);
        path=target.pathname+target.search;
        operation='browser session';
      }else{
        if(!presented(req,label).some(valid))return deny(401,'credential');
        const pattern='app' in capability&&capability.websocket?allowedPath(req.url??'',capability.paths):undefined;
        if(!('app' in capability)||!pattern)return deny(403,'upgrade');
        target=new URL(capability.app);
        path=req.url!;
        operation='websocket '+pattern;
      }
      if(req.method!=='GET')return deny(405,'method');
      if(req.headers.upgrade?.toLowerCase()!=='websocket')return deny(403,'upgrade');
      if(inflight>=maxInflight)return deny(429,'busy');
      inflight++;
      socket.once('close',()=>{inflight--;});
      tunnelSocket(req,socket,head,target,path,label,operation,deny);
    });
    return server;
  }

  /** Pipe raw bytes only after the target itself switched to WebSocket. Anything else would bypass every check. */
  function tunnelSocket(req:IncomingMessage,socket:Duplex,head:Buffer,target:URL,path:string,label:string,operation:string,
    deny:(status:number,why:string)=>void){
    const headers=upstreamHeaders(req,target);
    delete headers['content-length'];
    headers.connection='Upgrade';
    headers.upgrade='websocket';
    const handshake=httpRequest({host:target.hostname.replace(/^\[|\]$/g,''),port:target.port||80,path,headers,agent:false});
    let upstream:Socket|undefined,settled=false;
    const refuse=(why:string)=>{
      if(settled)return;
      settled=true;
      deny(502,why);
      handshake.destroy();
    };
    const timer=setTimeout(()=>refuse('target_unavailable'),30000);
    sockets.add(socket);
    socket.once('close',()=>{
      settled=true;
      clearTimeout(timer);
      sockets.delete(socket);
      handshake.destroy();
      upstream?.destroy();
      if(upstream)audit('request',{capability:label,operation,outcome:'closed'});
    });
    // Close our end too, so a refused client cannot keep the connection.
    socket.once('finish',()=>{if(!upstream)socket.destroy();});
    handshake.on('error',()=>refuse('target_unavailable'));
    handshake.once('response',answer=>{answer.destroy();refuse('upgrade_refused');});
    handshake.once('upgrade',(answer,peer,first)=>{
      clearTimeout(timer);
      if(settled||answer.headers.upgrade?.toLowerCase()!=='websocket'){peer.destroy();return refuse('upgrade_refused');}
      settled=true;
      upstream=peer;
      sockets.add(peer);
      peer.on('error',()=>peer.destroy());
      peer.once('close',()=>{sockets.delete(peer);socket.destroy();});
      const lines=answer.rawHeaders.flatMap((value,index)=>index%2?[]:[value+': '+answer.rawHeaders[index+1]+'\r\n']);
      socket.write('HTTP/1.1 101 Switching Protocols\r\n'+lines.join('')+'\r\n');
      socket.write(first);
      peer.write(head);
      peer.pipe(socket);
      socket.pipe(peer);
      audit('request',{capability:label,operation,outcome:'open'});
    });
    handshake.end();
  }

  function upstreamHeaders(req:IncomingMessage,url:URL){
    const headers:OutgoingHttpHeaders={...req.headers};
    for(const key of [...hopByHop,'miniperf-session',...String(req.headers.connection??'').toLowerCase().split(',').map(v=>v.trim())])delete headers[key];
    // Session credentials stop here. An app's own Authorization and cookies pass through.
    const bearer=/^Bearer (.+)$/.exec(req.headers.authorization??'')?.[1];
    if(bearer&&tokens.some(t=>timingSafeEqual(t,digest(bearer))))delete headers.authorization;
    const kept=cookies(req.headers.cookie).filter(c=>!c.startsWith('miniperf_session_'));
    if(kept.length)headers.cookie=kept.join('; ');else delete headers.cookie;
    headers.host=url.host;
    // The body is piped on, so its framing must be restated: methods without a default chunked encoding would send it unframed.
    if(req.headers['transfer-encoding']){delete headers['content-length'];headers['transfer-encoding']='chunked';}
    if(req.headers.origin&&URL.parse(req.headers.origin)?.host===req.headers.host)headers.origin='http://'+url.host;
    return headers;
  }

  function forward(req:IncomingMessage,res:ServerResponse,target:string,label:string,operation:string,limit:number){
    const url=new URL(target);
    const headers=upstreamHeaders(req,url);
    const upstream=httpRequest({host:url.hostname.replace(/^\[|\]$/g,''),port:url.port||80,method:req.method,path:req.url,headers});
    let status:number|undefined,done=false;
    const finish=(outcome:string)=>{
      if(done)return;
      done=true;
      audit('request',{capability:label,operation,outcome,status});
    };
    // A lost write may have reached the app. Never retry it.
    const lost=()=>req.method==='GET'||req.method==='HEAD'?'error':'uncertain';
    upstream.setTimeout(60000,()=>upstream.destroy(Error('timeout')));
    upstream.once('error',()=>{finish(lost());reply(res,502,'target_unavailable');});
    upstream.once('response',answer=>{
      status=answer.statusCode??502;
      const outgoing:OutgoingHttpHeaders={...answer.headers};
      for(const key of hopByHop)delete outgoing[key];
      if(typeof outgoing.location==='string'&&outgoing.location.startsWith(target+'/'))
        outgoing.location=outgoing.location.slice(target.length);
      res.writeHead(status,outgoing);
      pipeline(answer,res,error=>finish(error?lost():'ok'));
    });
    res.once('close',()=>{if(!res.writableFinished){finish(lost());upstream.destroy();}});
    let size=0;
    req.on('data',chunk=>{if((size+=chunk.length)>limit){finish('denied_body_too_large');reply(res,413,'body_too_large');upstream.destroy();}});
    req.pipe(upstream);
  }

  async function complete(res:ServerResponse,label:string,capability:z.infer<typeof agentSchema>,request:{text:string;image?:string}){
    const gone=new AbortController();
    res.once('close',()=>gone.abort());
    const operation='agent '+capability.agent;
    try{
      const result=await askAgent(capability.agent,{model:capability.model,
        signal:AbortSignal.any([signal,gone.signal,AbortSignal.timeout(120000)])},request.text,request.image);
      audit('call',{capability:label,operation,outcome:'ok'});
      res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'}).end(JSON.stringify(
        {object:'chat.completion',choices:[{index:0,message:{role:'assistant',content:JSON.stringify(result)},finish_reason:'stop'}]}));
    }catch(error){
      const limited=(error as {code?:unknown}).code==='rate_limited';
      audit('call',{capability:label,operation,outcome:'error'});
      reply(res,limited?429:502,'agent_failed');
    }
  }

  function facade(label:string,capability:z.infer<typeof mcpSchema>,upstream:Client){
    const {tools,resources}=capability;
    const server=new McpServer({name:'miniperf-connect',version:upstream.getServerVersion()?.version??'0'},
      {capabilities:{...tools.length?{tools:{}}:{},...resources.length?{resources:{}}:{}}});
    const call=async<T>(operation:string,write:boolean,work:(options:{signal:AbortSignal;timeout:number})=>Promise<T>)=>{
      try{
        const result=await work({signal,timeout:60000});
        audit('call',{capability:label,operation,outcome:(result as {isError?:boolean}).isError?'error':'ok'});
        return result;
      }catch(error){
        // A peer that answered with an invalid-params or unknown-method error never ran the call. The client
        // also throws InvalidParams after the tool ran, when its structured result misses the declared schema.
        const refused=error instanceof McpError&&(error.code===ErrorCode.MethodNotFound||
          error.code===ErrorCode.InvalidParams&&!/Structured content does not match|Failed to validate structured content/.test(error.message));
        audit('call',{capability:label,operation,outcome:write&&!refused?'uncertain':'error'});
        throw Error('Local capability call failed. Verify the outcome before retrying.');
      }
    };
    const denied=(operation:string)=>{
      audit('call',{capability:label,operation,outcome:'denied_not_allowed'});
      return Error('Not allowed by this connection');
    };
    if(tools.length){
      server.setRequestHandler(ListToolsRequestSchema,async()=>{
        const found=[];
        let cursor:string|undefined;
        for(let page=0;page<16;page++){
          const list=await upstream.listTools({cursor},{signal,timeout:15000});
          found.push(...list.tools.filter(tool=>tools.includes(tool.name)));
          if((cursor=list.nextCursor)===undefined)break;
        }
        return {tools:found};
      });
      server.setRequestHandler(CallToolRequestSchema,async({params})=>{
        if(!tools.includes(params.name))throw denied('tool');
        return call('tool '+params.name,true,o=>upstream.callTool({name:params.name,arguments:params.arguments},undefined,o));
      });
    }
    if(resources.length){
      // Echo only reviewed URIs, never the peer's inventory.
      server.setRequestHandler(ListResourcesRequestSchema,async()=>({resources:resources.map(uri=>({uri,name:uri}))}));
      server.setRequestHandler(ReadResourceRequestSchema,async({params})=>{
        if(!resources.includes(params.uri))throw denied('resource');
        return call('resource '+params.uri,false,o=>upstream.readResource({uri:params.uri},o));
      });
    }
    return server;
  }

  const ready:(Record<string,unknown>&{name:string;publicOrigin?:string})[]=[];
  try{
    await mkdir(directory,{recursive:true,mode:0o700});
    await writeFile(join(directory,'owner.pid'),String(process.pid),{mode:0o600});
    await sweepStale(resolve(options.tokenDir),session);
    for(const label of allow){
      signal.throwIfAborted();
      const capability=manifest.capabilities[label];
      let upstream:Client|undefined;
      if('app' in capability){
        try{await reachable(capability.app);}
        catch{throw Error('Capability '+label+' is not ready. Start the app at '+capability.app+', then retry.');}
      }else if('browser' in capability){
        const {host}=new URL(capability.browser);
        try{await reachable('http://'+host);}
        catch{throw Error('Capability '+label+' is not ready. Start the browser server at '+host+', then retry.');}
      }else if('mcp' in capability){
        upstream=await mcpUpstream(label,capability,dirname(resolve(options.file)),signal);
        clients.push(upstream);
        upstream.onclose=()=>{if(!closing)audit('unavailable',{capability:label,outcome:'lost'});};
      }
      const token=randomBytes(32).toString('base64url'),expected=digest(token);
      tokens.push(expected);
      const server=listener(label,capability,upstream,expected);
      servers.push(server);
      await new Promise<void>((done,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',done);});
      const port=(server.address() as {port:number}).port;
      const tokenFile=join(directory,label+'.token');
      await writeFile(tokenFile,token,{mode:0o600,flag:'wx'});
      let publicOrigin:string|undefined;
      if(publish.has(label)){
        const handle=publicTunnel(port,{token:options.publishTokens?.[label],loader:options.tunnelLoader,
          onEvent:event=>{if(event.type==='reconnecting'||event.type==='online'&&event.reconnected)
            audit(event.type==='online'?'reconnected':'reconnecting',{capability:label});}});
        tunnels.push(handle);
        handle.done.then(()=>{void close('tunnel_lost',label).catch(()=>{});},()=>{void close('tunnel_lost',label).catch(()=>{});});
        const waited=AbortSignal.any([signal,AbortSignal.timeout(20000)]);
        publicOrigin=await new Promise<string>((done,fail)=>{
          waited.addEventListener('abort',()=>fail(Error('Tunnel did not become ready: '+label)),{once:true});
          handle.url.then(value=>done(new URL(value).origin),()=>fail(Error('Tunnel did not become ready: '+label)));
        });
      }
      ready.push({name:label,...describe(capability),origin:'http://127.0.0.1:'+port,publicOrigin,
        path:'mcp' in capability?'/mcp':'agent' in capability?'/v1':undefined,tokenFile});
    }
    signal.throwIfAborted();
    if(options.register){
      const registered=await options.register({session,expiresAt:new Date(expiresAt).toISOString(),
        capabilities:ready.map(({name:label,publicOrigin})=>({name:label,kind:kindOf(manifest.capabilities[label]),publicOrigin}))});
      // Ctrl+C or a lost tunnel may have closed the session while the registry answered.
      if(closing)await registered.end();else registration=registered;
      signal.throwIfAborted();
      void registered.revoked.then(reason=>close(reason)).catch(()=>{});
    }
  }catch(error){
    await close(options.signal.aborted?'revoked':'failed').catch(()=>{});
    // A step that was in flight during close may have added a listener or file afterwards.
    await Promise.allSettled(release());
    throw error;
  }
  timer=setTimeout(()=>{void close('expired').catch(()=>{});},Math.max(0,expiresAt-Date.now()));
  options.signal.addEventListener('abort',()=>{void close('revoked').catch(()=>{});},{once:true});
  return {session,expiresAt:new Date(expiresAt).toISOString(),capabilities:ready,stopped,
    get ended(){return ended;},close:()=>close('revoked')};
}

function duration(value:string){
  const match=/^([1-9]\d{0,5})(s|m|h)$/.exec(value);
  const ms=match?Number(match[1])*{s:1000,m:60000,h:3600000}[match[2] as 's'|'m'|'h']:0;
  if(!ms||ms>8*3600000)throw new CliArgumentError('--ttl must be between 1s and 8h, such as 10m');
  return ms;
}

/** The checked command line. Undefined asks for the help, and without `bridge` it is a preview. */
export function parseConnectOptions(args:string[]){
  let parsed;
  try{
    parsed=parseArgs({args,allowPositionals:true,options:{allow:{type:'string',multiple:true},publish:{type:'string',multiple:true},
      'publish-token':{type:'string',multiple:true},register:{type:'boolean'},run:{type:'string'},ttl:{type:'string'},'token-dir':{type:'string'},project:{type:'string'},
      json:{type:'boolean'},help:{type:'boolean',short:'h'}}});
  }catch{throw new CliArgumentError('Unknown or incomplete option.\n'+connectUsage);}
  const {values:v,positionals}=parsed;
  if(v.help)return;
  if(positionals.length>1)throw new CliArgumentError(connectUsage);
  const file=resolve(positionals[0]??'connect.yaml');
  if(!v.allow){
    if(v.publish||v['publish-token']||v.ttl||v['token-dir']||v.register||v.run)throw new CliArgumentError('Consent to each capability with --allow NAME.');
    return {v,file};
  }
  if(v.project)throw new CliArgumentError('--project applies to a preview, without --allow');
  if(v.run!==undefined&&!v.register)throw new CliArgumentError('--run requires --register');
  if(v.run!==undefined&&!/^run-[a-f0-9]{10}$/.test(v.run))throw new CliArgumentError('--run needs a run ID such as run-0123456789');
  const publishTokens:Record<string,string>={};
  for(const entry of v['publish-token']??[]){
    const [label,variable,...extra]=entry.split('=');
    if(!variable||extra.length||!process.env[variable]||Object.hasOwn(publishTokens,label))
      throw new CliArgumentError('--publish-token requires one NAME=ENV with a set environment variable per capability');
    publishTokens[label]=process.env[variable]!;
  }
  return {v,file,bridge:{file,allow:v.allow,publish:v.publish,publishTokens,ttlMs:duration(v.ttl??'30m'),
    tokenDir:v['token-dir']??'.miniperf/connect',managedRun:v.run!==undefined}};
}

export async function connectCommand(args:string[]){
  const options=parseConnectOptions(args);
  if(!options){console.log(connectUsage);return 0;}
  const {v,file}=options;
  if(!options.bridge){
    const {capabilities}=await readManifest(file);
    const preview={started:false,capabilities:Object.entries(capabilities).map(([label,c])=>({name:label,requires:'live-connection',...describe(c)})),
      project:v.project?projectNeeds(v.project):undefined};
    if(v.json)console.log(JSON.stringify(preview));
    else{
      console.log('Preview only. Nothing is exposed.');
      for(const {name:label,kind,requires,...detail} of preview.capabilities)
        console.log(label+' · '+kind+' · '+requires+' · '+JSON.stringify(detail));
      for(const need of preview.project??[])console.log(need.resource+' · '+need.requires);
      console.log('Expose a capability with --allow NAME.');
    }
    return 0;
  }
  const registry=v.register?(await import('./services/maxoperf-connect.js')).registerConnect:undefined;
  const controller=new AbortController();
  const stop=()=>controller.abort();
  process.on('SIGINT',stop);
  process.on('SIGTERM',stop);
  process.on('SIGHUP',stop);
  try{
    const bridge=await startBridge({...options.bridge,signal:controller.signal,
      register:registry&&(info=>registry(info,{runId:v.run})),
      audit:event=>console.log(v.json?JSON.stringify(event):
        [event.time,event.event,event.capability,event.operation,event.status,event.outcome].filter(x=>x!==undefined).join(' · '))});
    if(v.json)console.log(JSON.stringify({event:'ready',session:bridge.session,expiresAt:bridge.expiresAt,capabilities:bridge.capabilities}));
    else{
      console.log('Connected until '+bridge.expiresAt+'. Press Ctrl+C to revoke.');
      for(const c of bridge.capabilities)
        console.log(c.name+' · '+(c.publicOrigin??c.origin)+(c.path??'')+' · credential file '+c.tokenFile);
    }
    return ['tunnel_lost','registration_lost'].includes(await bridge.stopped)?1:0;
  }finally{
    process.off('SIGINT',stop);
    process.off('SIGTERM',stop);
    process.off('SIGHUP',stop);
  }
}
