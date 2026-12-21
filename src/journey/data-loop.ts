import {childSlots} from './control.js';
import {z} from 'zod';
import {createHash} from 'node:crypto';
import {readBundleFile} from './bundle.js';
import {fields,only,type Fields} from './project.js';
import {parseDatasetCsv} from './variables.js';

export type LoopFiles=Map<string,{rows:Fields[];digest:string}>;

const selectorText=z.string().refine(value=>!!value.trim());
const selectorKinds=['css','xpath','role','label','placeholder','testId','id','name','linktext','text'] as const;
const elementSelector=z.union([
  selectorText,
  z.strictObject({role:selectorText,name:selectorText.optional(),elementId:selectorText.optional()}),
  z.strictObject({by:z.enum(selectorKinds),value:selectorText}),
  ...selectorKinds.map(key=>z.strictObject({[key]:selectorText}))
]);

export function elementSelectors(value:unknown){
  if(!value||typeof value!=='object'||Array.isArray(value)||!Object.hasOwn(value,'elements'))return;
  const spec=fields(value,'element loop');
  only(spec,['elements'],'element loop');
  const choices=Array.isArray(spec.elements)?spec.elements:[spec.elements];
  if(!choices.length||choices.some(choice=>!elementSelector.safeParse(choice).success))
    throw Error('Expected element loop selectors');
  return choices;
}

export function loadLoopFiles(root:string,steps:unknown[],cache:{files:LoopFiles;remaining:number}){
  const files:LoopFiles=new Map();
  function visit(entries:unknown[]){
    for(const entry of entries){
      const step=fields(entry,'step'),value=step['for-each'];
      if(value && typeof value==='object'&&!Array.isArray(value)&&!elementSelectors(value)){
        const spec=fields(value,'CSV loop');
        only(spec,['file','from','to'],'CSV loop');
        const {file,from=0,to=Number.MAX_SAFE_INTEGER}=spec;
        if(typeof file!=='string'||!file.endsWith('.csv')||file.includes('${')) throw Error('Expected literal CSV loop file');
        if(![from,to].every(n=>Number.isSafeInteger(n)&&Number(n)>=0)||Number(from)>Number(to))
          throw Error('Expected ordered nonnegative CSV loop bounds');
        if(!cache.files.has(file)){
          const bytes=readBundleFile(root,file,cache.remaining);
          cache.remaining-=bytes.length;
          const rows=parseDatasetCsv(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
          cache.files.set(file,{rows,digest:createHash('sha256').update(bytes).digest('hex')});
        }
        files.set(file,cache.files.get(file)!);
      }
      for(const slot of childSlots(step)) visit(slot.steps);
    }
  }
  visit(steps);
  return files;
}

export function csvWindow(value:unknown,files?:LoopFiles){
  if(!value||typeof value!=='object'||Array.isArray(value)||elementSelectors(value))return;
  const {file,from=1,to=Number.MAX_SAFE_INTEGER}=fields(value,'CSV loop');
  const data=files?.get(String(file));
  if(!data)throw Error('Missing CSV loop snapshot');
  const start=Math.max(0,Number(from)-1);
  const end=Math.min(Number(to),data.rows.length);
  return {rows:data.rows,start,count:Math.max(0,end-start),end};
}
