import {cpus} from 'node:os';
import {isObject} from '../../plan.js';

/** The controller owns the fixed worker ceiling, including for bridge runs.
 * Let xdist discover the execution host's capacity for auto. */
export function pytestArgs(concurrency:unknown,additional:unknown,capacity=cpus().length){
  const raw=isObject(concurrency)?concurrency.local:concurrency??1;
  const count=typeof raw==='string' && /^\d+$/.test(raw)?Number(raw):raw;
  const args:string[]=[];
  if(typeof count==='string' && count.toLowerCase()==='auto'){
    args.push('-n','auto','--dist=loadscope');
  }else{
    if(typeof count!=='number'||!Number.isSafeInteger(count)||count<1)
      throw Error('pytest unsupported execution setting concurrency. Expected a positive count or auto');
    if(count>1)args.push('-n',String(Math.min(count,Math.max(1,capacity))),'--dist=loadscope');
  }
  if(additional===undefined)return args;
  const invalid=()=>Error('pytest additional-args supports -k and -m with one expression each');
  if(typeof additional!=='string'||/[\r\n\0]/.test(additional))throw invalid();
  // Parse only selection options. Worker flags, report destinations and plugins
  // belong to the runner. Never interpolate an expression into a shell command.
  const seen=new Set<string>();
  let rest=additional.trim();
  while(rest){
    const match=/^(-[km])\s+(?:"([^"\\]+)"|'([^'\\]+)'|([^\s'"\\]+))(?=\s|$)/.exec(rest);
    if(!match||seen.has(match[1]))throw invalid();
    const expression=match[2]??match[3]??match[4];
    if(!expression.trim()||/^\s*[-@]/.test(expression))throw invalid();
    seen.add(match[1]);
    args.push(match[1],expression);
    rest=rest.slice(match[0].length).trimStart();
  }
  return args;
}
