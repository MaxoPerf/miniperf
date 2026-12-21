import {readFileSync} from 'node:fs';

export interface Usage{promptTokens:number;completionTokens:number;provider:string;model:string}
/** Keys are "provider/model" or "provider/*"; prices are USD per million tokens. */
export type PricingTable=Record<string,{inputPerM:number;outputPerM:number}>;

export const defaultPricing:PricingTable={
  'local/*':{inputPerM:0,outputPerM:0},
  'openai/gpt-4o-mini':{inputPerM:0.15,outputPerM:0.6},
};

export function loadPricing(file?:string):PricingTable{
  if(!file)return defaultPricing;
  const rows=JSON.parse(readFileSync(file,'utf8')) as PricingTable;
  for(const [key,row] of Object.entries(rows))
    if(!Number.isFinite(row?.inputPerM)||!Number.isFinite(row?.outputPerM))throw new Error('Pricing entry "'+key+'" needs numeric inputPerM and outputPerM');
  return {...defaultPricing,...rows};
}

/** Cost of the captured usage. An unknown provider/model costs 0 and says so in notes; it never throws. */
export function costUsd(usage:readonly Usage[],table:PricingTable):{costUsd:number;notes:string[]}{
  let total=0;const notes=new Set<string>();
  for(const u of usage){
    const row=table[u.provider+'/'+u.model]??table[u.provider+'/*'];
    if(!row){notes.add('no pricing entry for '+u.provider+'/'+u.model);continue;}
    total+=(u.promptTokens*row.inputPerM+u.completionTokens*row.outputPerM)/1e6;
  }
  return {costUsd:total,notes:[...notes]};
}
