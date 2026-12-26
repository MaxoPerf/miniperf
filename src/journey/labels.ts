// Labels of requests and transactions may hold references such as "Order ${data.items.row_id}". Each sample then carries
// the label with the value of its iteration. This file holds the rules for such a label: what it may refer to, how it is
// written as one short line, and how many different values one written label may produce in a run.

const reference=/\$\$\{|\$\{([^{}]*)\}/g;
/** Most characters of a label that is rendered from references. */
export const labelLength=200;
/** Most different values of one written label in a run. Later values go under the label as written. */
export const labelValues=1000;

/** The names in `${name}` of a label. `$${` is a literal `${` and names nothing. */
export const labelReferences=(label:string):string[]=>
  label.includes('${')?[...label.matchAll(reference)].flatMap(match=>match[1]===undefined?[]:[match[1].trim()]):[];

/** One line without control characters, cut at the limit. */
export function oneLine(text:string):string {
  const line=text.replace(/[\r\n\u2028\u2029]+/g,' ').replace(/\p{Cc}/gu,'');
  const chars=Array.from(line);
  return chars.length>labelLength?chars.slice(0,labelLength).join(''):line;
}

/** The label with each reference filled in by `value`. A reference without a value stays as written. */
export function renderLabel(template:string,value:(name:string)=>string|undefined):string {
  return template.replace(reference,(all,name:string|undefined)=>{
    if(name===undefined)return '${';
    const found=value(name.trim());
    return found===undefined?all:found;
  });
}

const escaped=(text:string)=>text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

/** A pattern that every rendering of the template matches. */
export function labelPattern(template:string) {
  let source='',last=0;
  for(const match of template.matchAll(reference)){
    source+=escaped(template.slice(last,match.index))+(match[1]===undefined?escaped('${'):'[^]*');
    last=match.index+match[0].length;
  }
  return new RegExp('^'+source+escaped(template.slice(last))+'$');
}

const builtin=new Set(['step','config','data','env','flow','iteration','run','scenario','shared','tunnel','user','loop']);

/**
 * What is wrong with the references of one label, as texts. `known` holds the names that the project mentions as keys or
 * values (saved variables, loop names, parameters) and `datasets` its dataset names. Both are read before any traffic.
 */
export function labelProblems(label:unknown,known:ReadonlySet<string>,datasets:ReadonlySet<string>):string[] {
  if(typeof label!=='string')return [];
  const problems:string[]=[];
  for(const name of new Set(labelReferences(label))){
    const [root,second]=name.split('.');
    if(root==='secret')problems.push('A label cannot hold ${'+name+'}: a label is written to results and logs, and a secret must never be. Use a data or step variable instead.');
    else if(!root||!/^[\w.-]+$/.test(name)||name.split('.').some(part=>!part))problems.push('The label reference ${'+name+'} is not a variable name.');
    else if(root==='data'&&(!second||!datasets.has(second)))problems.push('The label reference ${'+name+'} names a dataset that the project does not declare.');
    else if(!builtin.has(root)&&!known.has(root))problems.push('The label reference ${'+name+'} is not set anywhere in this project.');
  }
  return problems;
}

/** Every key, and the first part of every text, in the project. A name that never occurs here cannot be set. */
export function mentionedNames(value:unknown,found=new Set<string>(),depth=0):Set<string> {
  if(depth>64||value===null||typeof value!=='object'){
    if(typeof value==='string'&&!value.includes('${')&&value.length<=128)found.add(value.split('.')[0]);
    return found;
  }
  for(const [key,item] of Object.entries(value)){
    if(!Array.isArray(value))found.add(key);
    mentionedNames(item,found,depth+1);
  }
  return found;
}

/**
 * The values of every written label in one process. A value is new the first time it is seen. After `limit` values of
 * one written label, later new values are written under the label as written, and `warn` is told once.
 */
export function labelBook(limit:number,warn:(message:string)=>void) {
  const values=new Map<string,Set<string>>(),written=new Map<string,string>();
  let warned=false;
  return {
    /** The label that the sample carries. */
    admit(template:string,label:string):string {
      let seen=values.get(template);
      if(!seen)values.set(template,seen=new Set());
      if(seen.has(label))return label;
      if(seen.size<limit){
        seen.add(label);
        if(label!==template&&!written.has(label))written.set(label,template);
        return label;
      }
      if(!warned){
        warned=true;
        warn('A label with references reached '+labelValues+' different values in this run. Later values are counted under the label as written.');
      }
      return template;
    },
    /** The label as written, for a label that was rendered from it. */
    written:(label:string)=>written.get(label),
  };
}
