import {randomUUID} from 'node:crypto';
import {createConnection} from 'node:net';
import {z} from 'zod';
import type {ControlCommand} from '../control.js';

type Endpoint = {socketPath:string;token:string};
const identity = z.string().min(1);
const count = z.number().int().nonnegative();
const target = z.object({
  actorId:identity,registrationId:identity,runId:identity,sessionId:identity,runnerId:identity,scenarioId:identity,
  revision:count.optional(),capabilities:z.array(z.object({kind:z.string()})),observed:z.object({
    target:count,busy:count,assigned:count,completed:count,failed:count,draining:count,
  }),
});
const receipt = z.object({runId:identity,sessionId:identity,correlationId:identity,revision:count,
  status:z.enum(['applied','rejected','partial','timeout']),mechanism:z.literal('cohort')});

/** Exchange one bounded authenticated frame with the server in the run's private directory. */
async function exchange(endpoint:Endpoint,request:Record<string,unknown>,timeout:number,signal?:AbortSignal):Promise<unknown> {
  signal?.throwIfAborted();
  const id=randomUUID();
  return new Promise((resolve,reject)=>{
    const socket=createConnection({path:endpoint.socketPath,signal});
    let bytes=Buffer.alloc(0);
    const timer=setTimeout(()=>socket.destroy(new Error('Control response deadline exceeded')),timeout);
    socket.once('connect',()=>socket.write(JSON.stringify({...request,id,token:endpoint.token})+'\n'));
    socket.on('data',chunk=>{
      if(bytes.length+chunk.length>65536){socket.destroy(new Error('Control response exceeds size limit'));return;}
      bytes=Buffer.concat([bytes,chunk]);
    });
    socket.once('error',reject);
    socket.once('close',()=>{clearTimeout(timer);reject(new Error('Control connection closed'));});
    socket.once('end',()=>{
      try {
        if(bytes.indexOf(10)!==bytes.length-1)throw Error();
        const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
        if(value?.id!==id||value.error)throw Error();
        resolve(value);
      } catch {reject(new Error('Invalid control response'));}
    });
  });
}
export async function readControlTargets(endpoint:Endpoint,signal?:AbortSignal) {
  return z.object({targets:z.array(target)}).parse(await exchange(endpoint,{op:'targets'},2500,signal)).targets;
}
export async function sendControlCommand(endpoint:Endpoint,actorId:string,registrationId:string,command:ControlCommand,signal?:AbortSignal) {
  const result=z.object({receipt}).parse(await exchange(endpoint,{op:'command',actorId,registrationId,command},11000,signal)).receipt;
  if(result.runId!==command.runId || result.sessionId!==command.sessionId || result.revision!==command.revision || result.correlationId!==command.correlationId)throw new Error('Control receipt scope mismatch');
  return result;
}
