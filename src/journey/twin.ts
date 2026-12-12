import {z} from 'zod';

const text=z.string().min(1).max(8192);
export const locators=z.array(z.strictObject({
  by:z.enum(['id','name','css','xpath','linktext']),value:text
})).min(1).max(100);
const target=z.union([
  z.strictObject({css:text}),z.strictObject({locators}),z.strictObject({role:text,name:text}),
  z.strictObject({label:text}),z.strictObject({testId:text}),z.strictObject({text})
]);
const expected=z.string().max(8192);
const check=z.union([z.strictObject({css:text,expected}),z.strictObject({locators,expected})]);
const twin=z.union([
  z.strictObject({click:target}),
  z.strictObject({type:z.union([
    z.strictObject({css:text,value:text}),z.strictObject({locators,text})
  ])}),
  z.strictObject({storeText:target}),z.strictObject({storeValue:target}),
  z.strictObject({assertText:check}),z.strictObject({assertValue:check}),
  z.strictObject({assertTitle:z.strictObject({expected})}),
  z.strictObject({assertPageContains:z.strictObject({
    text,match:z.enum(['contains','regex']).optional(),ignoreCase:z.boolean().optional(),negate:z.boolean().optional()
  })})
]);

/** One source-owned action. No nested executable steps, extra hooks or separate identity. */
export function compiledTwin(ai:Record<string,unknown>,save:unknown,mode:unknown,where:string){
  if(ai.compiled===undefined) return;
  if(mode==='compile-on-run') throw Error(where+': remove ai.compiled before selecting compile-on-run');
  const parsed=twin.safeParse(ai.compiled);
  if(!parsed.success) throw Error(where+': ai.compiled must be one supported browser action');
  const action=parsed.data;
  const kind='click' in action?'act':'type' in action?'type':
    'storeValue' in action||'storeText' in action?'read':'assert';
  if(kind!==ai.action) throw Error(where+': ai.compiled does not match the runtime action');
  if('type' in action){
    const value='text' in action.type?action.type.text:action.type.value;
    if(ai.input!==value) throw Error(where+': ai.compiled must type the same input');
  } else if(ai.input!==undefined) throw Error(where+': only a type action accepts input');
  if(kind==='read'&&(typeof save!=='string'||!save.trim())) throw Error(where+': read requires save');
  return action;
}
