import {browserControlSteps} from './playwright-control-export.js';
import {nodeControlPlugin} from './playwright-runtime-plugin.js';
import {seleniumRuntimePlugin} from './selenium-runtime-plugin.js';

/** Export a standalone native WebDriver program with no embedded credentials. */
export function seleniumControlExport(steps:unknown[],options:{
  origin:string;runtimeModule:string;trustTools?:boolean;hostCapture?:boolean;user?:number;iteration?:number;
}):string {
  const program=browserControlSteps(steps,options.origin,'full',{trustTools:options.trustTools});
  return seleniumRuntimePlugin(program,options,nodeControlPlugin(options.hostCapture));
}
