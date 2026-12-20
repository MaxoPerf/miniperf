import {browserControlSteps} from '../functional/playwright-control-export.js';
import {snapshot} from '../../journey/runtime.js';
import {k6BrowserRuntimePlugin} from './k6-browser-runtime-plugin.js';

/** Export reviewed browser controls to a native k6 browser script. */
export function k6BrowserControlExport(steps:unknown[],options:{origin:string;browser?:'chrome'|'chromium';user?:number;iteration?:number;captureMode?:'host'|'page'}):string {
  return k6BrowserRuntimePlugin(browserControlSteps(steps,options.origin,'values'),options.origin,snapshot.toString(),{user:options.user,iteration:options.iteration,browser:options.browser},options.captureMode);
}
