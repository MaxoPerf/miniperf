import type {compileNativeApi} from '../../journey/api-native-export.js';

export interface NativeApiSample {
  timestampMs:number;
  elapsedMs:number;
  label:string;
  passed:boolean;
  responseCode?:string;
}

export interface NativeApiHost {
  /** A control bridge is required even if every decision is compiled locally. */
  controlBridge?:boolean;
  gatlingVersion?:import('./gatling-api-pom.js').GatlingVersion;
  requestIds?:readonly string[];
  sample?:(row:NativeApiSample)=>void;
  cwd:string;
  /** Present only when a plan branches or retries, so the request count is a range and a label may repeat. */
  variable?:{min:number;max:number;attempts:ReadonlyMap<string,number>};
  summary:ReturnType<typeof compileNativeApi>['summary'];
  signal:AbortSignal;
  /** A graceful stop or the run deadline. `run` ends the program and resolves,
   *  and a launcher then keeps what was measured. `signal` still cancels. */
  stopping?:AbortSignal;
  // Only bridge-verified assertion failures can explain a shortened iteration.
  runtimeThreshold?():{requests:number;checks:Map<string,{passed:number;failed:number}>}|undefined;
  /** `stop` asks a program that loses results on SIGTERM to end itself. `run`
   *  then rejects with NativeResultsLost if the program has to be killed. */
  run(binary:string,args:string[],options?:{grant?:boolean,env?:Record<string,string>,cwd?:string,
    stop?:()=>Promise<unknown>,
    /** Results are on disk as they finish, so a kill after `stop` loses none. */
    flushed?:boolean,
    /** Takes the end of what the program printed, when it ends. Without it the output is dropped. */
    tail?:(output:string)=>void}):Promise<number>;
}

export class NativeResultsLost extends Error {
  constructor(){super('Native program did not stop in time. Results it had not written are lost.');}
}

export interface NativeApiCounts {
  requests:number;
  failed:number;
}

/** Most samples one label can produce. */
export const labelLimit=(host:Pick<NativeApiHost,'summary'|'variable'>,label:string)=>
  host.summary.users*host.summary.iterations*(host.variable?.attempts.get(label)??1);
export const mostRequests=(host:Pick<NativeApiHost,'summary'|'variable'>)=>host.variable?.max??host.summary.requests;
/** A clean run sends every unconditional request, and never more than the plan allows. */
export const completeRequests=(host:Pick<NativeApiHost,'summary'|'variable'>,requests:number)=>
  requests>=(host.variable?.min??host.summary.requests)&&requests<=mostRequests(host);
