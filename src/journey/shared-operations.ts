import {types} from 'node:util';
import {z} from 'zod';
import {SharedState} from './variables.js';

const maxValue=64*1024, maxSnapshot=512*1024, maxQueueBytes=4*1024*1024;
const maxKeys=1024, maxItems=1024, maxWaiters=10000;
const name=z.string().min(1).max(256).refine(key=>
  !!key.trim() && Buffer.byteLength(key)<=256 && !/\p{Cc}/u.test(key) &&
  !['constructor','prototype','__proto__'].includes(key));
const timeoutMs=z.int().positive().max(2147483647);
const operation=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('snapshot')}),
  z.strictObject({action:z.enum(['publish','push']),name,value:z.unknown()}),
  z.strictObject({action:z.literal('increment'),name,by:z.int()}),
  z.strictObject({action:z.enum(['await','pop']),name,timeoutMs}),
  z.strictObject({action:z.literal('barrier'),name,count:z.int().positive().max(maxWaiters),timeoutMs}),
]);

function invalid():never {throw Error('Invalid shared operation or JSON value');}
function capacity():never {throw new RangeError('Shared state capacity exceeded');}

// Inspect data properties only. JSON.stringify alone drops undefined, invokes
// getters and serialization hooks, and silently replaces non-finite numbers.
function keys(value:unknown,array=false):string[] {
  if(!value||typeof value!=='object'||types.isProxy(value))return invalid();
  const proto=Object.getPrototypeOf(value);
  if(array?proto!==Array.prototype:proto!==Object.prototype&&proto!==null)return invalid();
  const names=Object.keys(value);
  if(Reflect.ownKeys(value).length!==names.length+Number(array)||
     names.some(key=>!Object.hasOwn(Object.getOwnPropertyDescriptor(value,key)!,'value')))return invalid();
  return names;
}

function valueBytes(value:unknown):number {
  let bytes=0;
  function add(n:number){
    bytes+=n;
    if(bytes>maxValue)capacity();
  }
  function visit(item:unknown,depth:number){
    if(depth>64)capacity();
    if(item===null||typeof item==='string'||typeof item==='boolean'||typeof item==='number'&&Number.isFinite(item)){
      if(typeof item==='string'&&item.length>maxValue)capacity();
      add(Buffer.byteLength(JSON.stringify(item)));
      return;
    }
    const array=Array.isArray(item);
    const names=keys(item,array);
    if(array&&names.length!==item.length)invalid();
    add(2+Math.max(0,names.length-1)); // Brackets and commas.
    for(const [index,key] of names.entries()){
      if(array){
        if(key!==String(index))invalid();
      }else{
        if(key.length>maxValue)capacity();
        add(Buffer.byteLength(JSON.stringify(key))+1);
      }
      visit((item as Record<string,unknown>)[key],depth+1);
    }
  }
  visit(value,0);
  return bytes;
}

function variable(raw:string){
  const key=raw.replace(/^shared\./,'');
  if(key.includes('.')||!name.safeParse(key).success)invalid();
  return key;
}

/** One operation service per run. SharedState owns all waiting and delivery. */
export class SharedOperations {
  private readonly state=new SharedState();
  private readonly sizes=new Map<string,number>();
  private snapshotBytes=2;
  private queuedBytes=0;
  private items=0;
  private waits=0;
  private changes=0;

  get revision(){return this.changes;}
  snapshot(){return structuredClone(this.state.values);}

  constructor(initial:Record<string,unknown>){
    for(const key of keys(initial)){
      if(variable(key)!==key)invalid();
      this.write(key,initial[key]);
    }
  }

  // Check the exact size after replacement before notifying any subscribers.
  private write(key:string,value:unknown,by?:number){
    const previous=this.sizes.get(key);
    const size=valueBytes(value);
    const total=this.snapshotBytes+size+(previous===undefined
      ?Buffer.byteLength(JSON.stringify(key))+1+Number(this.sizes.size>0):-previous);
    if(total>maxSnapshot||(previous===undefined&&this.sizes.size>=maxKeys))capacity();
    if(by===undefined)this.state.publish(key,value);
    else this.state.increment(key,by);
    this.sizes.set(key,size);
    this.snapshotBytes=total;
    this.changes++;
  }

  async apply(input:unknown,signal:AbortSignal):Promise<unknown>{
    signal.throwIfAborted();
    keys(input);
    const parsed=operation.safeParse(input);
    if(!parsed.success)return invalid();
    const op=parsed.data;
    switch(op.action){
      case 'snapshot':return this.snapshot();
      case 'publish':this.write(variable(op.name),op.value);return null;
      case 'increment':{
        const key=variable(op.name);
        const current=Object.hasOwn(this.state.values,key)?this.state.values[key]:0;
        if(typeof current!=='number'||!Number.isSafeInteger(current)||!Number.isSafeInteger(current+op.by))
          throw Error('Invalid shared counter');
        const next=current+op.by;
        this.write(key,next,op.by);
        return next;
      }
      case 'push':{
        const size=valueBytes(op.value);
        if(this.items>=maxItems||this.queuedBytes+size>maxQueueBytes)capacity();
        this.state.push(op.name,op.value);
        this.items++;
        this.queuedBytes+=size;
        return null;
      }
    }
    if(this.waits>=maxWaiters)capacity();
    this.waits++;
    try {
      if(op.action==='barrier'){
        await this.state.barrier(op.name,op.count,op.timeoutMs,signal);
        return null;
      }
      if(op.action==='await')return await this.state.wait(variable(op.name),op.timeoutMs,signal);
      // A direct handoff counts against the queue until delivery completes.
      const item=await this.state.pop(op.name,op.timeoutMs,signal);
      this.items--;
      this.queuedBytes-=valueBytes(item);
      return item;
    }finally{
      this.waits--;
    }
  }
}
