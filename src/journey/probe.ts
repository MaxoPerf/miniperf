import {randomBytes,randomInt} from 'node:crypto';
import {parseArgs} from '../cli-options.js';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import {crc32,deflateSync} from 'node:zlib';
import {InferenceFailure} from '@maxoperf/miniperf-sdk';
import {agentCommands,createProvider,maxAgents,maxReplyBytes,type JourneyProviderOptions} from './provider.js';

// Only generated pixels. Probing a provider never needs the current browser or project.
function tile(red:boolean){
  const int=(n:number)=>{const bytes=Buffer.alloc(4);bytes.writeUInt32BE(n);return bytes;};
  function chunk(name:string,data:Buffer){
    const body=Buffer.concat([Buffer.from(name),data]);
    return Buffer.concat([int(data.length),body,int(crc32(body))]);
  }
  const size=256;
  const row=Buffer.alloc(1+size*3);
  for(let i=0;i<size;i++)row[1+i*3+(red?0:2)]=255;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([int(size),int(size),Buffer.from([8,2,0,0,0])])),
    chunk('IDAT',deflateSync(Buffer.concat(Array(size).fill(row)))),chunk('IEND',Buffer.alloc(0))
  ]).toString('base64');
}

const checks={
  streaming:{maxTurns:1,data:'Synthetic button selector over a Chat Completions event stream'},
  compile:{maxTurns:1,data:'Synthetic button selector'},
  vision:{maxTurns:2,data:'Two generated red and blue tiles and synthetic observation IDs'},
  'runtime-tools':{maxTurns:4,data:'Two generated red tiles and two reference colors returned by a synthetic host tool'},
  tools:{maxTurns:2,data:'Synthetic tool name and a generated selector returned by the host'},
  parallel:{maxTurns:2,data:'Two simultaneous synthetic button selector requests'},
  auth:{maxTurns:2,data:'Synthetic button selector, repeated with a random invalid credential when one is bound'},
  cancel:{maxTurns:1,data:'Synthetic button selector, cancelled shortly after dispatch'}
};
type Check=keyof typeof checks;
// Long enough to dispatch a request or start an agent, shorter than a model reply.
const cancelAfterMs=500;
const selector=()=>'#probe-'+randomBytes(4).toString('hex');
function verify(result:unknown[],css:string){
  if(!isDeepStrictEqual(result,[{click:{css}}]))throw new InferenceFailure('invalid_response');
}

/** Upper bounds for one check. Prices vary by account, so the caller supplies them. */
export function requestCost(requests:number|null,costPerRequest?:number){
  return costPerRequest===undefined||requests===null?null:Math.round(requests*costPerRequest*1e6)/1e6;
}
export function parseCost(value:string|undefined){
  if(value===undefined)return undefined;
  const cost=Number(value);
  if(!value.trim()||!Number.isFinite(cost)||cost<0)throw Error('Set --cost-per-request to a nonnegative USD amount');
  return cost;
}

export async function probeJourneyProvider(options:JourneyProviderOptions,check:Check,send=false,costPerRequest?:number){
  if(!Object.hasOwn(checks,check))throw Error('Choose a check from '+Object.keys(checks).join(', '));
  const stop=new AbortController();
  const signal=AbortSignal.any([options.signal,stop.signal]);
  const {maxTurns}=checks[check];
  const scope={provider:options.provider,check,...checks[check],estimate:{maxRequests:maxTurns,
    concurrentRequests:check==='parallel'?2:1,maxReplyBytes,timeoutMs:options.timeoutMs??60000,
    maxCostUsd:requestCost(maxTurns,costPerRequest),
    ...(agentCommands.has(options.provider)?{agentProcessLimit:maxAgents}:{})}};
  const stream=check==='streaming'||options.stream;
  let provider:ReturnType<typeof createProvider>;
  try{
    provider=createProvider({...options,signal,stream});
  }catch(error){
    if(stream&&error instanceof InferenceFailure&&error.code==='unsupported_operation')
      return {...scope,status:error.code};
    throw error;
  }
  if((check==='vision'||check==='runtime-tools')&&!provider.supportsVision)
    return {...scope,status:'unsupported_operation' as const};
  if(send!==true)return {...scope,status:'preview' as const};
  const started=performance.now();
  let toolCalled=false;
  let credentialRequired:boolean|undefined;
  const compile=async(client=provider)=>{
    const css=selector();
    verify(await client.compile('Click the button with CSS selector '+css),css);
  };
  try{
    signal.throwIfAborted();
    if(check==='vision'){
      const first=Boolean(randomInt(2));
      for(const red of [first,!first]){
        const reply=await provider.decide('Assert that the image is red. Pass for red, fail for blue.',{
          observationId:randomBytes(4).toString('hex'),action:'assert',pngBase64:tile(red)
        }) as {kind:string;outcome?:string};
        if(reply.kind!=='assertion'||reply.outcome!==(red?'pass':'fail'))throw new InferenceFailure('invalid_response');
      }
    }else if(check==='runtime-tools'){
      // Identical pixels must produce opposite decisions based on the fresh lookup.
      const first=Boolean(randomInt(2));
      for(const match of [first,!first]){
        toolCalled=false;
        const reply=await provider.decide('Ask probe.expected with empty arguments for the expected color. Pass if the background matches the returned color. Otherwise fail.',{
          observationId:randomBytes(4).toString('hex'),mode:'assert',pngBase64:tile(true)
        },undefined,{
          names:['probe.expected'],
          async call(name,args){
            if(toolCalled||name!=='probe.expected'||Object.keys(args).length)throw new InferenceFailure('invalid_request');
            toolCalled=true;
            return {color:match?'red':'blue'};
          }
        }) as {kind:string;outcome?:string};
        if(!toolCalled||reply.kind!=='assertion'||reply.outcome!==(match?'pass':'fail'))
          throw new InferenceFailure('invalid_response');
      }
    }else if(check==='tools'){
      const css=selector();
      const steps=await provider.compile('Ask probe.button with empty arguments for its CSS selector, then click that selector.',{
        names:['probe.button'],
        async call(name,args){
          if(toolCalled||name!=='probe.button'||Object.keys(args).length)throw new InferenceFailure('invalid_request');
          toolCalled=true;
          return {css};
        }
      });
      if(!toolCalled)throw new InferenceFailure('invalid_response');
      verify(steps,css);
    }else if(check==='parallel'){
      // Wait for both dispatches to settle before reporting or returning.
      const results=await Promise.allSettled([compile(),compile()]);
      for(const result of results)if(result.status==='rejected')throw result.reason;
    }else if(check==='auth'){
      await compile();
      // Agent CLIs can use a saved sign-in, so only HTTP transports get the negative control.
      if(options.apiKey&&!agentCommands.has(options.provider)){
        const invalid=createProvider({...options,signal,stream,apiKey:'invalid-'+randomBytes(16).toString('hex')});
        try{await compile(invalid);credentialRequired=false;}
        catch(error){
          if(!(error instanceof InferenceFailure)||error.code!=='unauthorized')throw error;
          credentialRequired=true;
        }
      }
    }else if(check==='cancel'){
      const cancel=new AbortController();
      let settled=false;
      const pending=compile(createProvider({...options,stream,signal:AbortSignal.any([signal,cancel.signal])}))
        .then(()=>null,(error:unknown)=>error).finally(()=>{settled=true;});
      await delay(cancelAfterMs,null,{signal});
      const early=settled;
      cancel.abort();
      const error=await pending;
      signal.throwIfAborted();
      if(early){
        if(error)throw error;
        return {...scope,status:'not_observed' as const,elapsedMs:Math.round(performance.now()-started)};
      }
      if(!(error instanceof InferenceFailure)||error.code!=='cancelled')throw new InferenceFailure('invalid_response');
    }else await compile();
    signal.throwIfAborted();
    return {...scope,status:'passed' as const,...(credentialRequired===undefined?{}:{credentialRequired}),
      elapsedMs:Math.round(performance.now()-started)};
  }catch(error){
    const status=signal.aborted?'cancelled':error instanceof InferenceFailure?error.code:'unavailable';
    return {...scope,status,...(check==='tools'||check==='runtime-tools'?{toolCalled}:{}),elapsedMs:Math.round(performance.now()-started)};
  }finally{stop.abort();}
}

const help='miniperf ai probe --provider NAME --check '+Object.keys(checks).join('|')+' [--endpoint URL] [--model NAME] [--api-key-env NAME] [--api-key-header NAME] [--cost-per-request USD] [--json] [--send]';
export async function probeCommand(args:string[]){
  const flag={type:'boolean'} as const,str={type:'string'} as const;
  const {values:v}=parseArgs({args,options:{help:{...flag,short:'h'},json:flag,send:flag,provider:str,check:str,endpoint:str,model:str,'api-key-env':str,'api-key-header':str,'cost-per-request':str}});
  if(v.help){console.log(help+'\nPreview by default. --send permits provider requests that may incur charges.');return 0;}
  if(!v.provider||!v.check||!Object.hasOwn(checks,v.check))throw Error(help);
  if([v.model,v.endpoint].some(field=>field!==undefined&&!field.trim()))throw Error(help);
  const binding=v['api-key-env'];
  if(binding!==undefined&&(!/^[a-zA-Z_]\w*$/.test(binding)||!process.env[binding]))throw Error('Missing provider credential binding');
  const controller=new AbortController();
  const stop=()=>controller.abort();
  process.on('SIGINT',stop);
  process.on('SIGTERM',stop);
  try{
    const result=await probeJourneyProvider({signal:controller.signal,provider:v.provider,model:v.model,endpoint:v.endpoint,
      apiKey:binding?process.env[binding]:undefined,apiKeyHeader:v['api-key-header']},v.check as Check,v.send,parseCost(v['cost-per-request']));
    if(v.json)console.log(JSON.stringify((await import('../schemas/index.js')).published('ai-probe',result)));
    else{
      console.log(result.provider+' · '+result.check+' · '+result.status+' · up to '+result.maxTurns+' provider turns');
      console.log(result.data);
      if('estimate' in result){
        const {maxRequests,maxCostUsd}=result.estimate;
        console.log('At most '+maxRequests+' requests · '+(maxCostUsd===null?'cost unknown, pass --cost-per-request USD':'at most USD '+maxCostUsd));
      }
      if('credentialRequired' in result&&result.credentialRequired===false)console.log('The endpoint also accepted an invalid credential.');
      if(result.status==='not_observed')console.log('The reply arrived before cancellation. Cancellation was not verified.');
      if('toolCalled' in result&&result.toolCalled===false)console.log('No host tool was called. Check model support for JSON tool requests.');
      if(result.status==='preview')console.log('Repeat with --send to contact the provider. Charges may apply.');
    }
    return result.status==='preview'||result.status==='passed'?0:1;
  }finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
}
