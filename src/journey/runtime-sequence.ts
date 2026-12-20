import {publicFixture} from './form-fixture.js';
import {literalCredential} from './public-literal.js';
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
  const hasForm=Object.hasOwn(fields,'formInputs');
  if(hasForm && fields.action!=='type')throw new InvalidActionSequence(where);
  if(!Array.isArray(fields.action)&&!(hasForm&&fields.action==='type'))return;

  const form=fields.formInputs;
  if(hasForm && (!form || typeof form!=='object' || Array.isArray(form)))throw new InvalidActionSequence(where);
  const entries=hasForm?Object.entries(form as Record<string,unknown>):[];
  if(hasForm && (!entries.length || entries.length>maxCompiledActions || entries.some(([css,value])=>!publicFixture(css,value)||value.length<4||literalCredential(value))))throw new InvalidActionSequence(where);
  if(entries.some(([css])=>entries.some(([,value])=>css.includes(value as string))))throw new InvalidActionSequence(where);
  const actions=hasForm&&fields.action==='type'?entries.map(()=> 'type'):fields.action;
  const parsed=runtimeSequenceSchema.safeParse(actions);
  const {action,input,instruction,formInputs,...rest}=fields;
  if(!parsed.success || typeof instruction!=='string' || !instruction.trim() ||
      Object.keys(rest).some(key=>!['mode','directives','instructions'].includes(key)) ||
      step.save!==undefined || step.hooks!==undefined ||
      (step.id!==undefined && (typeof step.id!=='string' || !step.id.trim())))
    throw new InvalidActionSequence(where);

  const types=parsed.data.filter(operation=>operation==='type').length;
  if(hasForm ? (input!==undefined || types!==entries.length) : (types>1 || (types===1?typeof input!=='string':input!==undefined)))
    throw new InvalidActionSequence(where);
  const base=step.id??generatedId;
  let fieldIndex=0;
  const redact=(value:string)=>entries.reduce((text,[,secret])=>text.split(secret as string).join('__MINIPERF_LOCAL_INPUT__'),value);
  const safeRest={...rest};
  for(const key of ['directives','instructions'])if(Array.isArray(safeRest[key]))safeRest[key]=(safeRest[key] as unknown[]).map(value=>typeof value==='string'?redact(value):value);
  return parsed.data.map((operation,index)=>{
    const [kind,args]=typeof operation==='string'
      ?[operation==='assert-text'?'assertText':operation,undefined]
      :Object.entries(operation)[0];
    const prompt=`Perform only operation ${index+1} of ${parsed.data.length} (${kind}) in this instruction: ${redact(instruction as string)}`;
    const field=kind==='type'&&hasForm?entries[fieldIndex++]:undefined;
    return {...step,id:base+'-'+(index+1),ai:{
      ...safeRest,instruction:prompt,action:kind==='assertText'?'assert':kind==='type'?'type':'act',
      runtimeOperation:kind,...(field?{runtimeArguments:{css:field[0]}}:args?{runtimeArguments:args}:{}),...(kind==='type'?{input:field?field[1]:input}:{}),
    }};
  });
}
