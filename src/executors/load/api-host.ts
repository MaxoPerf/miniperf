import type {compileNativeApi} from '../../journey/api-native-export.js';

export interface NativeApiHost {
  cwd:string;
  summary:ReturnType<typeof compileNativeApi>['summary'];
  signal:AbortSignal;
  // Only bridge-verified assertion failures can explain a shortened iteration.
  runtimeThreshold?():{requests:number;checks:Map<string,{passed:number;failed:number}>}|undefined;
  run(binary:string,args:string[],options?:{grant?:boolean,env?:Record<string,string>,cwd?:string}):Promise<number>;
}

export interface NativeApiCounts {
  requests:number;
  failed:number;
}
