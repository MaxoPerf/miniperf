// Which sentences mean a saved flow. A match is only a proposal: the caller asks before a flow is used.
import {readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {parse} from 'yaml';

export interface FlowChoice{name:string;description?:string;params:string[]}
export interface FlowUse{name:string;with?:Record<string,string>}
type Ask=(prompt:string,data:string,signal?:AbortSignal)=>Promise<unknown>;

const flowPrompt=`You find the lines of a test that a saved flow does. Input: {"flows":[{"name","description","params"}],"lines":[{"lineId","text"}]}.
Return JSON only: {"matches":[{"lineId":"...","flows":[{"name":"...","with":{"param":"value"}}]}]}.
- A line matches a flow when it asks for the whole job of that flow, also in other words and also when it gives none of the values. A line that is one action on one control, a check, or words that only look like the name of a flow is no match.
- List every flow that does what the line asks. The user chooses between them, so when the line does not say which of two flows is meant, list both, never only the likelier one.
- "with" holds only params of that flow whose value the line writes out, copied as written without quotes. Words that only describe which one is meant ("the first", "my newest") are no value. Never a secret.
- Use only names of the input. Leave out a line that matches nothing. When nothing matches, return {"matches":[]}.`;

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const list=(value:unknown)=>Array.isArray(value)?value.filter(record):[];
const oneLine=(text:string)=>text.replace(/\s+/g,' ').trim();

/**
 * One call for all lines; no call without lines or flows. Only a flow and a parameter that exist are taken, and only a value that the line
 * itself says and that is no reference: a secret or a variable is never guessed.
 */
export async function matchFlows(lines:{lineId:string;text:string}[],flows:FlowChoice[],ask:Ask,signal?:AbortSignal):Promise<Map<string,FlowUse[]>>{
  const found=new Map<string,FlowUse[]>();
  if(!lines.length||!flows.length)return found;
  // The flows come first: the beginning of the request stays the same for every test of a project.
  const reply=await ask(flowPrompt,JSON.stringify({flows:flows.map(({name,description,params})=>({name,...(description&&{description}),params})),
    lines:lines.map(({lineId,text})=>({lineId,text}))}),signal);
  for(const match of list(record(reply)?reply.matches:undefined)){
    const line=lines.find(item=>item.lineId===match.lineId);
    if(!line||found.has(line.lineId))continue;
    const uses:FlowUse[]=[];
    for(const given of list(match.flows)){
      const flow=flows.find(item=>item.name===given.name);
      if(!flow||uses.some(use=>use.name===flow.name))continue;
      const values=Object.entries(record(given.with)?given.with:{}).flatMap(([name,value])=>{
        const text=typeof value==='string'||typeof value==='number'?String(value).trim():'';
        return flow.params.includes(name)&&text&&!/["\n]|\$\{|secret[:.]|\[REDACTED\]/i.test(text)&&line.text.toLowerCase().includes(text.toLowerCase())?[[name,text] as const]:[];
      });
      uses.push({name:flow.name,...(values.length&&{with:Object.fromEntries(values)})});
    }
    if(uses.length)found.set(line.lineId,uses);
  }
  return found;
}

/** The sentence that calls the flow. A value that is no plain word is quoted. */
export const useLine=({name,with:values}:FlowUse)=>{
  const given=Object.entries(values??{}).map(([key,value])=>key+'='+(/^[\w.@+-]+$/.test(value)?value:'"'+value+'"'));
  return 'Use '+name+(given.length?' with '+given.join(', '):'');
};

/** The question about one sentence. `no` compiles the sentence as it is. */
export function flowQuestion(uses:FlowUse[]){
  const named=uses.map(use=>'"'+use.name+'"'+(use.with?' with '+Object.entries(use.with).map(([key,value])=>key+' '+value).join(', '):''));
  return {text:'Use the flow '+named.join(' or ')+'?',choices:[
    ...uses.map(use=>({id:uses.length>1?'use:'+use.name:'use',label:'Use '+use.name,use:use.name,...(use.with&&{with:use.with})})),
    {id:'no',label:'No, compile the sentence'}]};
}

/** The flows that lie in `flows/` of a project. A file that cannot be read is no candidate; the compile that uses it says why. */
export function projectFlows(root:string):FlowChoice[]{
  let files:string[];
  try{files=readdirSync(join(root,'flows'));}catch{return [];}
  return files.sort().flatMap(file=>{
    const name=/^([\w -]+)\.yaml$/.exec(file)?.[1];
    if(!name)return [];
    try{
      const flow:unknown=parse(readFileSync(join(root,'flows',file),'utf8'),{maxAliasCount:0});
      if(!record(flow))return [];
      return [{name,...(typeof flow.description==='string'&&{description:oneLine(flow.description)}),params:record(flow.parameters)?Object.keys(flow.parameters):[]}];
    }catch{return [];}
  });
}
