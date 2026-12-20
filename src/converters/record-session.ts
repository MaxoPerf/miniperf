import {z} from 'zod';

const text=z.string().min(1).max(2048);
export const target=z.union([z.strictObject({css:text}),z.strictObject({testId:text})]);
const value=z.string().max(65536);
const point=z.strictObject({x:z.number().int(),y:z.number().int()});
/** Advisory step metadata: what the step is for, in the source's own words. Never read by compile, freeze or replay. */
export const intent=z.strictObject({summary:z.string().min(1).max(400),role:z.string().min(1).max(64).optional(),
  label:z.string().min(1).max(200).optional()});
export const recorded=z.union([
  z.strictObject({kind:z.enum(['click','doubleClick','contextClick']),target}),
  z.strictObject({kind:z.literal('press'),target,key:z.string().min(1).max(64)}),
  z.strictObject({kind:z.literal('drag'),source:target,target,sourcePosition:point.optional(),targetPosition:point.optional(),
    points:z.array(point).min(2).max(2002).optional()}),
  z.strictObject({kind:z.literal('select'),target,values:z.array(value).max(1000)}),
  z.strictObject({kind:z.literal('upload'),target,count:z.number().int().min(0).max(100),chooser:z.literal(true).optional()}),
  z.strictObject({kind:z.literal('dialog'),target,mode:z.enum(['accept','dismiss']),value:value.optional(),
    secret:z.literal('PRIVATE_INPUT').optional()}),
  z.strictObject({kind:z.enum(['type','editContent','select']),target,value}),
  z.strictObject({kind:z.enum(['type','editContent']),target,secret:z.enum(['PASSWORD','PRIVATE_INPUT'])})
]);
const session=z.strictObject({url:z.string().min(1).max(8192),
  events:z.array(z.record(z.string(),z.unknown()).transform(({intent:meta,...event},context)=>{
    const body=recorded.safeParse(event), tagged=intent.optional().safeParse(meta);
    if (body.success && tagged.success) return {...body.data,intent:tagged.data};
    context.addIssue({code:'custom',message:(body.error??tagged.error)!.issues[0].message});
    return z.NEVER;
  })).min(1).max(10000)});

// Treat page-controlled dollar expressions as literal text on replay.
export const literal=(s:string)=>s.replaceAll('${',()=> '$${');
export function literalSelector(selector:z.infer<typeof target>):Record<string,string> {
  return 'css' in selector ? {css:literal(selector.css)} : {testId:literal(selector.testId)};
}

/** A saved single-document event log -> the steps a live `miniperf record` of the same events saves.
 *  Frames and extra tabs are not in the file format; a file never carries a credential, only placeholders. */
export function convertSessionToSteps(source:string) {
  let parsed:unknown;
  try {parsed=JSON.parse(source);} catch {throw Error('Not a session file: invalid JSON');}
  const input=session.safeParse(parsed);
  if (!input.success) throw Error('Not a session file: expected {url, events[]} of recorded events ('+input.error.issues[0]?.message+')');
  const start=URL.parse(input.data.url);
  if (!start || !['http:','https:'].includes(start.protocol)) throw Error('Session url must be an http(s) URL');
  const steps:Record<string,unknown>[]=[{go:literal(start.href)}];
  let secrets=0, previous='';
  const secret=(kind:string)=>'${secret.'+kind+'_'+(++secrets)+'}';
  const tag=(step:Record<string,unknown>,meta?:z.infer<typeof intent>)=>meta?{...step,intent:meta}:step;
  for (const {intent:meta,...event} of input.data.events as (z.infer<typeof recorded>&{intent?:z.infer<typeof intent>})[]) {
    if (event.kind==='dialog') {
      const prompt=event.secret ? secret(event.secret) : event.value===undefined ? undefined : literal(event.value);
      // The answer is armed before the action that raises the prompt.
      steps.splice(steps.length-1,0,tag({dialog:{mode:event.mode,...(prompt===undefined?{}:{prompt})}},meta));
      continue;
    }
    if (event.kind==='upload' && event.chooser) {
      const trigger=steps[steps.length-1].click as Record<string,string>|undefined;
      if (!trigger) throw Error('Only a file picker opened by a click can be recorded.');
      previous='';
      steps[steps.length-1]=tag({upload:{...trigger,chooser:true,files:Array.from({length:event.count},()=>secret('UPLOAD_FILE'))}},meta);
      continue;
    }
    if (event.kind==='doubleClick') {
      const click=JSON.stringify({click:literalSelector(event.target)});
      if (steps.slice(-2).every(step=>JSON.stringify(step)===click)) {
        steps[steps.length-1]=tag({doubleClick:literalSelector(event.target)},meta);
        steps.splice(steps.length-2,1);
        previous='';
      }
      continue;
    }
    const selector=literalSelector(event.target);
    const typed=event.kind==='type' || event.kind==='editContent';
    // Each extra pick in a list reports the whole selection, so only the last one is kept.
    const key=typed||'values' in event?JSON.stringify([selector,'secret' in event ? event.secret : null]):'';
    const replace=key!=='' && previous===key;
    previous=key;
    const fields:Record<string,string>={...selector};
    let step:unknown=fields;
    if (event.kind==='upload') step={...selector,files:Array.from({length:event.count},()=>secret('UPLOAD_FILE'))};
    else if (event.kind==='drag') step={source:literalSelector(event.source),target:selector,
      ...(event.sourcePosition?{sourcePosition:event.sourcePosition,targetPosition:event.targetPosition}:{}),
      ...(event.points?{points:event.points}:{})};
    else if ('values' in event) step={...selector,value:event.values.map(literal)};
    else if ('secret' in event && event.secret) {
      if (replace) continue;
      fields.value=secret(event.secret);
    } else if ('value' in event && event.value!==undefined) fields.value=literal(event.value);
    else if (event.kind==='press') fields.key=event.key;
    const next=tag({[event.kind]:step},meta);
    if (replace) steps[steps.length-1]=next; else steps.push(next);
  }
  return {steps};
}
