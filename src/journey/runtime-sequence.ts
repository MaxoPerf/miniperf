import {z} from 'zod';
import {InvalidActionSequence, maxCompiledActions} from './twin.js';

const destination=z.string().refine(value=>{
  const url=URL.parse(value);
  return !!url&&['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!url.search&&!url.hash;
});
const timeout=z.string().regex(/^[1-9][0-9]{0,4}(ms|s)$/).refine(
  value=>Number.parseInt(value,10)*(value.endsWith('ms')?1:1000)<=20000
);
export const runtimeSequenceSchema=z.array(z.union([
  z.enum(['click','type','assertText','assert-text']),
  z.strictObject({go:z.strictObject({url:destination})}),
  z.strictObject({press:z.strictObject({key:z.string().regex(/^[A-Za-z0-9+_-]{1,128}$/)})}),
  z.strictObject({wait:z.strictObject({timeout})}),
])).min(1).max(maxCompiledActions);

/** Lower a live sequence before planning, so each operation has its own identity and budget. */
export function runtimeSequence(step:Record<string,unknown>, mode:unknown, where:string, generatedId:string) {
  const ai=step.ai;
  if(mode!=='runtime'||!ai||typeof ai!=='object'||Array.isArray(ai))return;
  const fields=ai as Record<string,unknown>;
  if(!Array.isArray(fields.action))return;

  const parsed=runtimeSequenceSchema.safeParse(fields.action);
  const {action,input,instruction,...rest}=fields;
  if(!parsed.success || typeof instruction!=='string' || !instruction.trim() ||
      Object.keys(rest).some(key=>!['mode','directives','instructions'].includes(key)) ||
      step.save!==undefined || step.hooks!==undefined ||
      (step.id!==undefined && (typeof step.id!=='string' || !step.id.trim())))
    throw new InvalidActionSequence(where);

  const types=parsed.data.filter(operation=>operation==='type').length;
  if(types>1 || (types===1?typeof input!=='string':input!==undefined))
    throw new InvalidActionSequence(where);
  const base=step.id??generatedId;
  return parsed.data.map((operation,index)=>{
    const [kind,args]=typeof operation==='string'
      ?[operation==='assert-text'?'assertText':operation,undefined]
      :Object.entries(operation)[0];
    const prompt=`Perform only operation ${index+1} of ${parsed.data.length} (${kind}) in this instruction: ${instruction}`;
    return {...step,id:base+'-'+(index+1),ai:{
      ...rest,instruction:prompt,action:kind==='assertText'?'assert':kind==='type'?'type':'act',
      runtimeOperation:kind,...(args?{runtimeArguments:args}:{}),...(kind==='type'?{input}:{}),
    }};
  });
}
