import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { allowUnsignedEnv, pluginTrustEnv } from './plugin-trust.js';
export function createExtensionWorker(module:URL,request:unknown) {
  const worker = new Worker(module, {
    workerData:request,stdout:true,stderr:true,env:Object.fromEntries([allowUnsignedEnv,pluginTrustEnv].flatMap(name=>process.env[name]===undefined?[]:[[name,process.env[name]]])),execArgv:[],resourceLimits:{maxOldGenerationSizeMb:64},
  });
  worker.stdout.resume();
  worker.stderr.resume();
  return worker;
}
export async function callExtensionWorker(module:URL, request:unknown, signal:AbortSignal):Promise<unknown> {
  signal.throwIfAborted();
  const worker=createExtensionWorker(module,request);
  let abort!:()=>void;
  try {
    const raw = await new Promise<string>((resolve,reject) => {
      abort = () => {worker.postMessage('abort'); reject(signal.reason);};
      signal.addEventListener('abort',abort,{once:true});
      worker.once('message',reply => {
        if (typeof reply?.result === 'string' && Buffer.byteLength(reply.result) <= 64*1024) resolve(reply.result);
        else reject(new Error(typeof reply?.error === 'string' ? reply.error.slice(0,512) : 'Invalid plugin reply'));
      });
      worker.once('error',reject);
      worker.once('exit',code => reject(new Error(`Extension exited before replying (status ${code})`)));
      if (signal.aborted) abort();
    });
    return JSON.parse(raw);
  } finally {
    signal.removeEventListener('abort',abort);
    if (signal.aborted) await delay(50); // Let cooperative handlers observe cancellation before terminating.
    await worker.terminate();
  }
}
