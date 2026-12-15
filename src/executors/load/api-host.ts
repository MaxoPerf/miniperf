import type {compileNativeApi} from '../../journey/api-native-export.js';

export interface NativeApiSample {
  timestampMs:number;
  elapsedMs:number;
  label:string;
  passed:boolean;
  responseCode?:string;
}

export interface NativeApiHost {
  requestIds?:readonly string[];
  sample?:(row:NativeApiSample)=>void;
  cwd:string;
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
    stop?:()=>Promise<unknown>}):Promise<number>;
}

export class NativeResultsLost extends Error {
  constructor(){super('Native program did not stop in time. Results it had not written are lost.');}
}

export interface NativeApiCounts {
  requests:number;
  failed:number;
}
