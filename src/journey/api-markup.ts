import {locationKey} from './api-location.js';
import {xmlSelector} from './api-native-plan.js';

/** Markup bodies whose values may feed a correlation. Same media types the k6 runtime reads. */
export function markupFormat(contentType:string):'xml'|'html'|undefined {
  if(/[,\r\n]/.test(contentType))return;
  const type=contentType.split(';',1)[0].trim().toLowerCase();
  if(type==='application/xml'||type==='text/xml')return 'xml';
  if(type==='text/html')return 'html';
}

const entities:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
const bad=()=>{throw Error('markup');};
function decode(raw:string){
  if(/&(?![a-z]+;)/.test(raw))bad();
  return raw.replace(/&([a-z]+);/g,(_,name:string)=>Object.hasOwn(entities,name)?entities[name]:bad());
}
const name=/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
type Node={name:string;attrs:Map<string,string>;kids:Node[];text:string};

/** Strict subset the runtime accepts: no DOCTYPE, CDATA, prefixes, numeric references, duplicate attributes or other markup. */
function parseXml(body:string){
  const root:Node={name:'',attrs:new Map(),kids:[],text:''};
  const stack=[root];
  const pieces=/<!--[\s\S]*?-->|<(\/?)([^\s\/>]+)((?:\s+[^\s=\/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|[^<>]+/g;
  const rest=body.replace(/^<\?xml\s[^>]*\?>/,'');
  let at=0;
  while(at<rest.length){
    pieces.lastIndex=at;
    const match=pieces.exec(rest);
    if(!match)bad();
    at=pieces.lastIndex;
    const piece=match![0],top=stack[stack.length-1];
    if(piece.startsWith('<!--'))continue;
    if(piece[0]!=='<'){
      if(/\S/.test(piece)){if(top===root)bad();top.text+=decode(piece);}
      continue;
    }
    if(!name.test(match![2]))bad();
    if(match![1]){
      if(match![2]!==top.name||match![3]||match![4])bad();
      stack.pop();
      continue;
    }
    const node:Node={name:match![2],attrs:new Map(),kids:[],text:''};
    const attrs=/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    for(let attr=attrs.exec(match![3]);attr;attr=attrs.exec(match![3])){
      if(!name.test(attr[1])||node.attrs.has(attr[1]))bad();
      node.attrs.set(attr[1],decode(attr[2]??attr[3]));
    }
    top.kids.push(node);
    if(!match![4])stack.push(node);
  }
  if(stack.length!==1||root.kids.length!==1)bad();
  return root;
}

const printable=/^[\x20-\x7e]{1,4096}$/;
/**
 * Every value a selector could read, as `/a/b` or `/a/b/@id` paths, with the values to keep out of any candidate.
 * Returns undefined for a body the runtime would refuse.
 */
export function xmlFields(body:string):{found:Map<string,string>;hidden:string[]}|undefined {
  if(!body.length||body.length>32768)return;
  let root:Node;
  try {root=parseXml(body);} catch {return;}
  const found=new Map<string,string>(),hidden:string[]=[];
  const offer=(path:string,value:string)=>{
    if(printable.test(value)&&xmlSelector({xml:path}))found.set('xml:'+path,value);
    else hidden.push(value);
  };
  (function walk(node:Node,path:string,unique:boolean){
    for(const [attr,value] of node.attrs){if(unique)offer(path+'/@'+attr,value);else hidden.push(value);}
    if(node.kids.length)hidden.push(node.text);
    else if(unique&&node.text)offer(path,node.text);
    else if(node.text)hidden.push(node.text);
    for(const kid of node.kids)walk(kid,path+'/'+kid.name,unique&&node.kids.filter(k=>k.name===kid.name).length===1);
  })(root.kids[0],'/'+root.kids[0].name,true);
  return {found,hidden};
}

// Linear scans only, like the runtime: a hostile body must never trigger regex backtracking.
function stripComments(body:string){
  let out='',at=0;
  for(;;){
    const open=body.indexOf('<!--',at);
    if(open<0)return out+body.slice(at);
    const close=body.indexOf('-->',open+4);
    if(close<0)bad();
    out+=body.slice(at,open);
    at=close+3;
  }
}
function inputTags(html:string){
  const lower=html.toLowerCase(),tags:string[]=[];
  let at=0;
  while((at=lower.indexOf('<input',at))>=0){
    let i=at+6;
    if(i<html.length&&/[A-Za-z0-9_:.-]/.test(html[i])){at=i;continue;}
    let end=-1;
    for(;i<html.length;i++){
      const c=html[i];
      if(c==='>'){end=i;break;}
      if(c==='"'||c==="'"){i=html.indexOf(c,i+1);if(i<0)bad();}
    }
    if(end<0||end-at>4096)bad();
    tags.push(html.slice(at+6,end));
    at=end;
  }
  return tags;
}
function inputAttributes(text:string){
  const attrs=new Map<string,string>();
  let at=0;
  const skip=()=>{while(at<text.length&&/\s/.test(text[at]))at++;};
  while(at<text.length){
    skip();
    const start=at;
    if(!/[A-Za-z_:]/.test(text[at]||' ')){
      while(at<text.length&&!/\s/.test(text[at]))at++;
      if(at===start)at++;
      continue;
    }
    while(at<text.length&&/[A-Za-z0-9_:.-]/.test(text[at]))at++;
    const key=text.slice(start,at).toLowerCase();
    skip();
    if(text[at]!=='=')continue;
    at++;skip();
    const quote=text[at];
    if(quote!=='"'&&quote!=="'")continue;
    const close=text.indexOf(quote,at+1);
    if(close<0)continue;
    if(attrs.has(key))bad();
    attrs.set(key,text.slice(at+1,close));
    at=close+1;
  }
  return attrs;
}

/** `<input name value>` pairs that name exactly one public input, with the values to keep out of any candidate. */
export function htmlFields(body:string):{found:Map<string,string>;hidden:string[]}|undefined {
  if(!body.length||body.length>32768)return;
  let inputs:Map<string,string>[];
  try {inputs=inputTags(stripComments(body)).map(inputAttributes);} catch {return;}
  const found=new Map<string,string>(),hidden:string[]=[];
  for(const attrs of inputs){
    const field=attrs.get('name'),raw=attrs.get('value');
    if(raw===undefined)continue;
    let value:string;
    try {value=decode(raw);} catch {hidden.push(raw);continue;}
    const count=inputs.filter(other=>other.get('name')===field).length;
    if(field&&count===1&&attrs.get('type')?.toLowerCase()!=='password'&&locationKey(field)&&printable.test(value))found.set('html:'+field,value);
    else hidden.push(value,raw);
  }
  return {found,hidden};
}
