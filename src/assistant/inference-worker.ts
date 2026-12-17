import {parentPort,workerData} from 'node:worker_threads';
import {InferenceFailure,type InferenceFailureCode,type InferenceRequest} from '@maxoperf/miniperf-sdk';
import {loadPlugins} from '../plugins.js';

const port=parentPort!;
const {workspace,selection,request}=workerData as {workspace:string;selection:{id:string;package:string;version:string};request:InferenceRequest};
const controller=new AbortController();
let pending:{resolve(value:unknown):void;reject(error:Error):void}|undefined;
port.on('message',message=>{
  if (message.type==='abort') controller.abort();
  if (message.type==='response' && pending) {
    if (message.error) pending.reject(new InferenceFailure(message.error));
    else pending.resolve(message.body);
    pending=undefined;
  }
});
const fail=(code:InferenceFailureCode):never=>{throw new InferenceFailure(code);};
let posted=false;
async function post(body:Record<string,unknown>) {
  controller.signal.throwIfAborted();
  if (posted || !body || typeof body!=='object' || Array.isArray(body)) fail('invalid_request');
  posted=true;
  const serialized=JSON.stringify(body);
  if (Buffer.byteLength(serialized)>(request.image?4<<20:65536)) fail('limit_exceeded');
  return new Promise<unknown>((resolve,reject)=>{pending={resolve,reject};port.postMessage({type:'post',body:serialized});});
}
async function run() {
  const loaded=await loadPlugins({projectDir:workspace,packages:[selection.package],capabilities:['assistant:inference']});
  const provider=loaded.registry.inferenceProviders.get(selection.id);
  if (!provider || loaded.resolved[0]?.version!==selection.version) throw new InferenceFailure('invalid_request');
  if (!provider.capabilities.operations.includes(request.operation)) fail('unsupported_operation');
  if (Buffer.byteLength(request.prompt)+Buffer.byteLength(request.context)>provider.capabilities.maxInputBytes) fail('limit_exceeded');
  if (request.image && !provider.capabilities.vision) fail('unsupported_operation');
  let events=0,bytes=0,proposals=0,complete=false;
  for await (const event of provider.stream(Object.freeze(request),{post,signal:controller.signal})) {
    controller.signal.throwIfAborted();
    if (complete || !event || typeof event!=='object') fail('invalid_response');
    if (++events>1024) fail('limit_exceeded');
    if (event.type==='complete') {complete=true;continue;}
    if (event.type==='text' && typeof event.text==='string') {
      bytes+=Buffer.byteLength(event.text);
      if (bytes>65536) fail('limit_exceeded');
      port.postMessage({type:'text',text:event.text});
    } else if (event.type==='tool-proposal' && provider.capabilities.toolProposals && typeof event.name==='string' &&
      /^[a-z][a-z0-9._:-]{0,127}$/.test(event.name) && event.arguments && typeof event.arguments==='object' && !Array.isArray(event.arguments)) {
      const args=JSON.stringify(event.arguments), size=Buffer.byteLength(args);
      bytes+=size+Buffer.byteLength(event.name);
      if (++proposals>8 || size>8192 || bytes>65536) fail('limit_exceeded');
      port.postMessage({type:'tool-proposal',name:event.name,args});
    } else fail('invalid_response');
  }
  if (!complete || pending) fail('invalid_response');
  port.postMessage({type:'complete'});
}
run().catch(error=>{
  // A package can link its own SDK copy; use the wire code instead of prototype identity.
  port.postMessage({type:'failure',code:typeof error?.code==='string' && error.code.length<32 ? error.code : 'unavailable'});
});
