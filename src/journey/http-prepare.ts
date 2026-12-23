// Does the fixed part of a request step once. A step is parsed by the request schema on first use. Later uses
// only resolve its templates and copy the parsed result around them.
import {parseRequest,reuseParsed} from './http.js';
import {interpolate} from './variables.js';

type Path=(string|number)[];
type Resolved=Record<string,unknown>;
export interface PreparedRequest {
  /** The parsed request. When the step needs the full schema, the resolved input, so the send reports its errors. */
  resolve(scope:Record<string,unknown>):Resolved;
}

// Only values that no other check of the schema depends on may change without another parse.
function replaceable(path:Path,value:Resolved) {
  const [field,first,second]=path;
  switch(field) {
    case 'url': case 'body': return path.length===1;
    case 'headers': case 'form': case 'auth': return path.length===2;
    case 'json': return true;
    case 'params': case 'query': return Array.isArray(value[field])?path.length===3&&second===1:path.length===2;
    case 'multipart': return path.length===3&&typeof first==='string'&&second==='content';
    default: return false;
  }
}

/** Template strings with their places, in the order interpolation reads them. */
function templates(value:unknown,path:Path=[],found:{path:Path;text:string}[]=[]) {
  if(path.length>128)throw Error('Template nesting exceeds 128');
  if(typeof value==='string') {if(value.includes('${'))found.push({path,text:value});}
  else if(value&&typeof value==='object')
    for(const [key,item] of Object.entries(value))templates(item,[...path,Array.isArray(value)?Number(key):key],found);
  return found;
}

function prepare(template:unknown):PreparedRequest {
  const full=(scope:Record<string,unknown>)=>interpolate(template,scope) as Resolved;
  let found:ReturnType<typeof templates>;
  try {found=templates(template);}
  catch {return {resolve:full};}
  if(!found.every(({path})=>replaceable(path,template as Resolved)))return {resolve:full};
  let parsed:{spec:Resolved;types:string[]}|undefined;
  return {resolve(scope) {
    if(!parsed) {
      // Full resolution goes first, so a bad key or variable reports the same error as without preparation.
      const input=full(scope);
      const types=found.map(({text})=>typeof interpolate(text,scope));
      try {parsed={spec:parseRequest(input),types};}
      // The send parses again and reports the error inside the measured step.
      catch {return input;}
      return parsed.spec;
    }
    if(!found.length)return parsed.spec;
    const values:unknown[]=[];
    for(const [i,{text}] of found.entries()) {
      const value=interpolate(text,scope),type=typeof value;
      if(type!==parsed.types[i]||!(type==='string'?value!=='':type==='number'?Number.isFinite(value):type==='boolean'))
        return full(scope);
      values.push(value);
    }
    // Copy each container on the way to a template. The parsed result is never written to.
    const copies=new Map<object,any>();
    const copy=(source:any)=>{
      let target=copies.get(source);
      if(!target)copies.set(source,target=Array.isArray(source)?[...source]:{...source});
      return target;
    };
    const spec=copy(parsed.spec);
    for(const [i,{path}] of found.entries()) {
      let source:any=parsed.spec,target=spec;
      for(const key of path.slice(0,-1)) {
        source=source[key];
        target=target[key]=copy(source);
      }
      target[path.at(-1)!]=values[i];
    }
    return reuseParsed(spec);
  }};
}

const steps=new WeakMap<object,PreparedRequest>();
export function prepareRequest(template:unknown):PreparedRequest {
  if(!template||typeof template!=='object')return prepare(template);
  let prepared=steps.get(template);
  if(!prepared)steps.set(template,prepared=prepare(template));
  return prepared;
}
