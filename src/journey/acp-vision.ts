import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {InferenceFailure} from '@maxoperf/miniperf-sdk';
import {stopChild} from '../stop-child.js';

const invalid=()=>new InferenceFailure('invalid_response');
const unavailable=()=>new InferenceFailure('unavailable');
const oversized=()=>new InferenceFailure('limit_exceeded');
/** An agent streams thoughts, commands and usage around its answer. Session traffic may be this
 * many times the answer limit, and a single protocol line an eighth of that. */
export const trafficFactor=64;

// Each visual turn gets its own session. The caller owns the private directory,
// credential allowlist, concurrency limit, deadline and final decision schema.
export async function acpVision(launch:{command:string;args:string[]}, command:string, cwd:string, env:NodeJS.ProcessEnv,
  signal:AbortSignal, text:string, image:string, model:string|undefined, maxReply:number):Promise<string> {
  signal.throwIfAborted();
  const flags=command==='agy'?['--sandbox']:['--sandbox','enabled','--mode','ask'];
  const child=spawn(launch.command,[...launch.args,'acp',...flags],{cwd,env,detached:process.platform!=='win32',stdio:['pipe','pipe','ignore']});
  const closed=new Promise<void>(resolve=>child.once('close',()=>resolve()));
  let sessionId:string|undefined;
  let answer='';
  let size=0;
  let pending:Buffer=Buffer.alloc(0);
  let stop:Promise<void>|undefined;
  const shutdown=()=>{
    // A rejected request can leave a second frame queued on the paused pipe.
    // Close our ends explicitly so child.close cannot wait on unread bytes.
    child.stdout.destroy();
    child.stdin.destroy();
    stop??=stopChild(child,closed,500);
  };
  const broken=()=>{child.stdout.destroy(unavailable());};
  child.on('error',broken);
  child.stdin.on('error',broken);
  signal.addEventListener('abort',shutdown,{once:true});

  async function* lines(){
    for await(const chunk of child.stdout){
      size+=chunk.length;
      if(size>maxReply*trafficFactor) throw oversized();
      pending=Buffer.concat([pending,chunk]);
      let end:number;
      while((end=pending.indexOf(10))>=0){
        const line=pending.subarray(0,end);
        pending=pending.subarray(end+1);
        if(line.length>maxReply*trafficFactor/8) throw oversized();
        try {yield JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(line));}
        catch {throw invalid();}
      }
      if(pending.length>maxReply*trafficFactor/8) throw oversized();
    }
    throw unavailable();
  }
  const messages=lines();
  async function call(method:string,params:object){
    signal.throwIfAborted();
    const id=randomUUID();
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    for(;;){
      const msg=(await messages.next()).value;
      signal.throwIfAborted();
      if(msg?.jsonrpc!=='2.0') throw invalid();
      if(msg.method!==undefined){
        // No client file, terminal, permission or other RPCs are supported.
        // Project tool requests go through the normal, validated JSON loop.
        if('id' in msg) throw new InferenceFailure('refused');
        if(msg.method!=='session/update') continue;
        if(!sessionId || msg.params?.sessionId!==sessionId) throw invalid();
        const update=msg.params.update;
        switch(update?.sessionUpdate){
          case 'agent_message_chunk':
            if(method!=='session/prompt'||update.content?.type!=='text'||typeof update.content.text!=='string') throw invalid();
            answer+=update.content.text;
            if(Buffer.byteLength(answer)>maxReply) throw oversized();
            break;
          case 'tool_call':
          case 'tool_call_update':
            throw new InferenceFailure('refused');
          case 'agent_thought_chunk': case 'available_commands_update': case 'current_mode_update':
          case 'config_option_update': case 'session_info_update': case 'usage_update': case 'plan':
            break;
          default: throw invalid();
        }
        continue;
      }
      if(msg.id!==id) throw invalid();
      if('error' in msg){
        // Some adapters forward the provider status. Never expose the diagnostic or its data.
        if('result' in msg||!Number.isInteger(msg.error?.code)||typeof msg.error.message!=='string') throw invalid();
        const {code}=msg.error;
        if(code===-32000||code===401||code===403) throw new InferenceFailure('unauthorized');
        if(code===429) throw new InferenceFailure('rate_limited');
        throw unavailable();
      }
      if(!msg.result || typeof msg.result!=='object' || Array.isArray(msg.result)) throw invalid();
      return msg.result;
    }
  }

  try {
    const init=await call('initialize',{protocolVersion:1,clientCapabilities:{}});
    if(init.protocolVersion!==1) throw new InferenceFailure('incompatible_version');
    if(init.agentCapabilities?.promptCapabilities?.image!==true) throw new InferenceFailure('unsupported_operation');
    const session=await call('session/new',{cwd,mcpServers:[]});
    if(typeof session.sessionId!=='string'||!session.sessionId.trim()) throw invalid();
    sessionId=session.sessionId;
    if(model){
      const config=session.configOptions?.find((item:any)=>item.category==='model' && item.type==='select');
      if(config){
        const available=config.options?.flatMap((item:any)=>item.options??[item]);
        if(!available?.some((item:any)=>item.value===model)) throw new InferenceFailure('unsupported_operation');
        if(config.currentValue!==model){
          const changed=await call('session/set_config_option',{sessionId,configId:config.id,value:model});
          if(!changed.configOptions?.some((item:any)=>item.id===config.id && item.currentValue===model)) throw invalid();
        }
      } else {
        if(!session.models?.availableModels?.some((item:any)=>item.modelId===model)) throw new InferenceFailure('unsupported_operation');
        if(session.models.currentModelId!==model) await call('session/set_model',{sessionId,modelId:model});
      }
    }
    const result=await call('session/prompt',{sessionId,prompt:[
      {type:'text',text},{type:'image',mimeType:image.startsWith('/9j/')?'image/jpeg':'image/png',data:image}
    ]});
    if(result.stopReason!=='end_turn'||!answer.trim()) throw invalid();
    return answer;
  } finally {
    signal.removeEventListener('abort',shutdown);
    shutdown();
    await stop;
  }
}
