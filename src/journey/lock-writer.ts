import {isMap,isScalar,parseDocument,stringify} from 'yaml';
import type {z} from 'zod';
import type {lockSchema} from './artifacts.js';

type Lock=z.infer<typeof lockSchema>;

// YAML serialization loses comments, quoting, spacing and line endings. Replace
// only changed values in the latest document and leave other source spans alone.
export function renderLock(text:string|undefined,lock:Lock,changed:Set<string>){
  if(text===undefined)return stringify(lock,{lineWidth:0});
  const map=parseDocument(text).get('scenarios',true);
  if(!isMap(map)||!map.range)throw Error('Invalid compilation lock mapping');
  const newline=text.includes('\r\n')?'\r\n':'\n';
  const column=(at:number)=>at-text.lastIndexOf('\n',at-1)-1;
  function block(value:unknown,indent:number){
    return stringify(value,{lineWidth:0}).slice(0,-1).replaceAll('\n',newline+' '.repeat(indent));
  }
  const edits:{start:number;end:number;value:string}[]=[];
  const added=new Set(changed);
  for(const {key,value} of map.items){
    if(!isScalar(key)||!isMap(value)||!value.range)throw Error('Invalid compilation lock scenario');
    const name=String(key.value);
    if(!added.delete(name))continue;
    const [start,end]=value.range;
    const scenario=lock.scenarios[name];
    const replacement=value.flow?JSON.stringify(scenario):block(scenario,column(start));
    edits.push({start,end,value:replacement+(text[end-1]==='\n'?newline:'')});
  }
  if(added.size){
    const records=Object.fromEntries([...added].map(name=>[name,lock.scenarios[name]]));
    if(map.flow){
      // Insert before a possible trailing comma or comment.
      const last=map.items.at(-1)?.value;
      const start=isMap(last)&&last.range?last.range[1]:map.range[0]+1;
      const comma=map.items.length?', ':'';
      edits.push({start,end:start,value:comma+JSON.stringify(records).slice(1,-1)});
    }else{
      const start=map.range[1],indent=column(map.range[0]);
      const prefix=(text[start-1]==='\n'?'':newline)+' '.repeat(indent);
      edits.push({start,end:start,value:prefix+block(records,indent)+newline});
    }
  }
  let cursor=0,result='';
  for(const {start,end,value} of edits){
    result+=text.slice(cursor,start)+value;
    cursor=end;
  }
  return result+text.slice(cursor);
}
