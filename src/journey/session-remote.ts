import {fetch} from '../fetch.js';
import {z} from 'zod';
import {SessionError} from './session-provider.js';
import {parseStrictJson} from './strict-json.js';

export type RemoteSessionProvider='fleet'|'third-party';
export interface RemoteSessionOptions {url:string;runId:string;token:string;accountId?:string}

export const sessionId=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const operation=z.enum(['pause','takeover','resume','close']);
type Operation=z.infer<typeof operation>;
const expected={pause:'paused',takeover:'takenOver',resume:'running',close:'closed'} as const;
// Select public fields explicitly. Providers may also return connection details and cookies.
const row=z.object({
  id:sessionId,runId:sessionId,browser:z.enum(['chrome','chromium','firefox','webkit','edge','msedge','safari']),
  protocols:z.object({playwright:z.boolean(),cdp:z.boolean(),webdriver:z.boolean()}),
  viewport:z.object({width:z.int().positive(),height:z.int().positive()}).optional(),
  state:z.enum(['running','paused','takenOver','closed']),
  leaseExpiresAt:z.int().positive().optional(),version:z.int().nonnegative().optional(),
  actions:z.array(z.union([operation,z.literal('click')])).max(5).optional()
});
export type RemoteSession=z.infer<typeof row>;
const inventory=z.object({sessions:z.array(row).max(1000)});
const denied=()=>new SessionError('unknown-session','Session unavailable for this run. Check the owner, run ID and provider permissions.');
const leaseElapsed=(expiry?:number)=>expiry!==undefined&&expiry<=Date.now();
const expired=()=>new SessionError('lease-expired','Browser session lease expired. Discover a new session.');
const unconfirmed=()=>new SessionError('unavailable','Browser session change unconfirmed. Inspect the provider state before another command.');
const invalid=()=>new SessionError('unavailable','Invalid browser session discovery response. Check the provider.');

async function readResponse(response:Response){
  const limit=512*1024;
  if(!response.body||Number(response.headers.get('content-length'))>limit||
    !/^application\/json\b/i.test(response.headers.get('content-type')??'')){
    await response.body?.cancel();
    throw invalid();
  }
  const chunks:Buffer[]=[];
  let bytes=0;
  for await(const chunk of response.body){
    bytes+=chunk.byteLength;
    if(bytes>limit)throw invalid();
    chunks.push(Buffer.from(chunk));
  }
  return parseStrictJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
}

/** Control an existing run-scoped session. The provider owns authorization and the browser lease. */
export function remoteBrowserSessions(provider:RemoteSessionProvider,{url,runId,token,accountId}:RemoteSessionOptions){
  const target=typeof url==='string'&&URL.canParse(url)?new URL(url):undefined;
  if(!target||!/^https?:\/\/[^@\\/?#\s]+(?:\/[A-Za-z0-9_.-]+)*\/?$/.test(url)||
    (target.protocol!=='https:'&&!['127.0.0.1','[::1]','localhost'].includes(target.hostname)))
    throw new SessionError('state','Set a sessions URL using HTTPS or loopback HTTP without credentials, query or fragment.');
  if((provider!=='fleet'&&provider!=='third-party')||!sessionId.safeParse(runId).success||
    (provider==='fleet'||accountId!==undefined)&&!sessionId.safeParse(accountId).success||
    typeof token!=='string'||!/^\S+$/.test(token))
    throw new SessionError('state','Check the session provider, run ID, token and fleet account ID.');
  const base=target.href.replace(/\/$/,'');
  async function request(signal?:AbortSignal,change?:{action:Operation;prior:RemoteSession}){
    const path=change?'/'+change.prior.id+'/'+change.action:'?runId='+runId;
    try {
      const response=await fetch(base+path,{
        method:change?'POST':'GET',redirect:'error',
        signal:AbortSignal.any([AbortSignal.timeout(15000),...(signal?[signal]:[])]),
        headers:{Authorization:'Bearer '+token,Accept:'application/json',...(accountId&&{'X-Account-Id':accountId}),
          ...(change&&{'Content-Type':'application/json'})},
        body:change?JSON.stringify({runId,version:change.prior.version}):undefined
      });
      if(response.status!==200){
        await response.body?.cancel();
        if([401,403,404].includes(response.status))throw denied();
        if(response.status===410)throw expired();
        if(response.status===409)throw new SessionError('state','Browser session state changed. Discover it again.');
        throw change?unconfirmed():invalid();
      }
      return await readResponse(response);
    } catch(error) {
      // Never pass through provider error bodies or transport diagnostics.
      if(change&&!(error instanceof SessionError&&error.code!=='unavailable'))throw unconfirmed();
      if(error instanceof SessionError)throw error;
      throw invalid();
    }
  }
  function valid(record:RemoteSession){
    if(provider==='fleet'&&(record.version===undefined||!record.viewport||record.leaseExpiresAt===undefined))return false;
    return !record.id.includes(token)&&!record.runId.includes(token);
  }
  async function discover(signal?:AbortSignal){
    const result=inventory.safeParse(await request(signal));
    if(!result.success)throw invalid();
    const rows=result.data.sessions;
    if(rows.some(r=>r.runId!==runId))throw denied();
    if(new Set(rows.map(r=>r.id)).size!==rows.length||rows.some(r=>r.state==='closed'||!valid(r)))throw invalid();
    if(rows.some(r=>leaseElapsed(r.leaseExpiresAt)))throw expired();
    return result.data;
  }
  async function inspect(id:string,signal?:AbortSignal){
    if(!sessionId.safeParse(id).success)throw denied();
    const prior=(await discover(signal)).sessions.find(r=>r.id===id);
    if(!prior)throw denied();
    if(leaseElapsed(prior.leaseExpiresAt))throw expired();
    return prior;
  }
  async function control(id:string,action:Operation,signal?:AbortSignal,approve?:(runId:string)=>Promise<boolean>){
    if(!operation.safeParse(action).success)throw new SessionError('unsupported','Unsupported browser session operation.');
    const prior=await inspect(id,signal);
    if(prior.actions&&!prior.actions.includes(action))throw new SessionError('unsupported','Session does not support this operation.');
    if(action==='pause'&&prior.state!=='running'||action==='takeover'&&prior.state==='takenOver'||action==='resume'&&prior.state==='running')
      throw new SessionError('state','Browser session is in the wrong state. Discover it again.');
    if(approve&&!(await approve(runId)))throw new SessionError('state','Session change needs approval.');
    if(leaseElapsed(prior.leaseExpiresAt))throw expired();
    const result=row.safeParse(await request(signal,{action,prior}));
    if(!result.success)throw unconfirmed();
    const updated=result.data;
    if(!valid(updated)||updated.id!==id||updated.runId!==runId||updated.browser!==prior.browser||
       updated.state!==expected[action]||
       (updated.state!=='closed'&&(leaseElapsed(prior.leaseExpiresAt)||leaseElapsed(updated.leaseExpiresAt)))||
       (prior.version!==undefined&&(updated.version===undefined||updated.version<=prior.version)))
      throw unconfirmed();
    return updated;
  }
  return {discover,inspect,control};
}

export function configuredSessions(provider:RemoteSessionProvider,mcp=false){
  const prefix=provider==='fleet'?'MINIPERF_FLEET_SESSIONS_':'MINIPERF_THIRD_PARTY_SESSIONS_';
  if(mcp&&process.env[prefix+'ALLOW_MCP']!=='1')throw new SessionError('unsupported','Remote browser sessions are not enabled for MCP.');
  return remoteBrowserSessions(provider,{url:process.env[prefix+'URL']??'',runId:process.env[prefix+'RUN_ID']??'',
    token:process.env[prefix+'TOKEN']??'',accountId:process.env[prefix+'ACCOUNT_ID']});
}
