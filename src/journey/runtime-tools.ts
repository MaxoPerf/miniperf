import {aiJson} from './ai-json.js';

export function runtimeTools(value:unknown,mode:unknown='runtime'){
  const optional:string[]=[],names:string[]=[];
  const required:{call:string;with?:Record<string,unknown>}[]=[];
  if(value!==undefined){
    if(!Array.isArray(value))throw Error('Expected a list of AI tools');
    for(const entry of value){
      if(typeof entry==='string'){
        optional.push(entry);
        names.push(entry);
        continue;
      }
      if(mode!=='runtime')throw Error('A required runtime lookup needs runtime mode');
      const item=JSON.parse(aiJson(entry,new Set(),8448));
      if(!item||typeof item.call!=='string'||!/^[\w-]+(?:\.[\w-]+)+$/.test(item.call)||
        item.call.length>128||Object.keys(item).some(k=>k!=='call'&&k!=='with')||
        ('with' in item&&(!item.with||typeof item.with!=='object'||Array.isArray(item.with)))||
        required.length>=4)throw Error('Invalid runtime lookup. Use up to four {call, with} entries.');
      if(aiJson(item.with??{},new Set(),8192).includes('${'))throw Error('Runtime lookups require literal arguments');
      required.push(item);
      names.push(item.call);
    }
    if(required.length&&(new Set(names).size!==names.length||names.length>64))
      throw Error('Use distinct AI tool names for runtime lookups');
  }
  return {optional,required,names};
}
