import {AsyncLocalStorage} from 'node:async_hooks';
import {subscribe} from 'node:diagnostics_channel';

// What a request adds to its sample besides time: the body it received and the time its connection took to open.
export interface Wire {bytes?:number;connectMs?:number}

const owner=new AsyncLocalStorage<Wire>();
const opening=new WeakMap<object,{wire:Wire;at:number}>();
let listening=false;

// The client publishes both events with its own connector function, so that function pairs them. A connection that
// a request finds open adds nothing. One opened for an earlier request counts for the request that asked for it.
function listen() {
  listening=true;
  subscribe('undici:client:beforeConnect',message=>{
    const wire=owner.getStore();
    if(wire)opening.set((message as {connector:object}).connector,{wire,at:performance.now()});
  });
  subscribe('undici:client:connected',message=>{
    const start=opening.get((message as {connector:object}).connector);
    if(!start)return;
    opening.delete((message as {connector:object}).connector);
    start.wire.connectMs=(start.wire.connectMs??0)+performance.now()-start.at;
  });
}

/** Runs one request, and adds the time its connection took to open to `wire`. */
export function timeConnect<T>(wire:Wire|undefined,send:()=>Promise<T>):Promise<T> {
  if(!wire)return send();
  if(!listening)listen();
  return owner.run(wire,send);
}
