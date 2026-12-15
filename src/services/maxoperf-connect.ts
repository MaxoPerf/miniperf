/** Register a `miniperf connect` session with MaxoPerf and follow its remote revocation. */
import {z} from 'zod';
import type {ConnectRegistration} from '../connect.js';
import {maxoperfClient} from './maxoperf-library.js';

const created=z.object({connectSessionId:z.string().regex(/^[\w-]{1,64}$/)});
const current=z.object({state:z.enum(['active','revoked','run_finished'])});
/** An unconfirmed session is closed: revocation must not depend on a reachable service. */
const maxFailures=6;

export async function registerConnect(info:ConnectRegistration,{runId,env=process.env,intervalMs=5000}:
  {runId?:string;env?:NodeJS.ProcessEnv;intervalMs?:number}={}){
  const client=maxoperfClient(env);
  const request=(path:string,method='GET',body?:unknown)=>client.request(path,{method,signal:AbortSignal.timeout(10000),
    ...body!==undefined&&{body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}});
  const {session:sessionId,...rest}=info;
  const reply=created.safeParse(await request('/v1/connect-sessions','POST',
    {sessionId,...rest,runId,workspaceId:env.MAXOPERF_WORKSPACE_ID}));
  if(!reply.success)throw Error('MaxoPerf returned an invalid connect session');
  const path='/v1/connect-sessions/'+reply.data.connectSessionId;
  let timer:NodeJS.Timeout|undefined,ended=false,failures=0;
  const revoked=new Promise<string>(done=>{
    const poll=async()=>{
      let state:string|undefined;
      try{state=current.parse(await request(path)).state;failures=0;}
      catch{failures++;}
      if(ended)return;
      if(state==='revoked')done('revoked_remotely');
      else if(state==='run_finished')done('run_finished');
      else if(failures>=maxFailures)done('registration_lost');
      else timer=setTimeout(()=>void poll(),intervalMs);
    };
    timer=setTimeout(()=>void poll(),intervalMs);
  });
  return {revoked,async end(){
    ended=true;
    clearTimeout(timer);
    await request(path,'DELETE');
  }};
}
