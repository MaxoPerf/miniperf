import {countSteps,type Journey} from './project.js';

// Collect before execution so earlier observations cannot expose later inputs.
export function formMasks(plans:readonly Journey[]):string[]{
  const masks=new Set<string>();
  for(const plan of plans) countSteps(plan.steps,row=>{
    const ai=row.ai;
    if(!ai||typeof ai!=='object'||Array.isArray(ai))return;
    const spec=ai as Record<string,unknown>;
    const args=spec.runtimeArguments;
    if(spec.runtimeOperation!=='type'||!args||typeof args!=='object'||Array.isArray(args)||
       typeof (args as Record<string,unknown>).css!=='string')return;
    if(typeof spec.input!=='string'||spec.input.length<4)
      throw Error('Runtime form inputs must be literal strings of at least four characters');
    masks.add(spec.input);
  });
  return [...masks];
}
