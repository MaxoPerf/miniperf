import vm from 'node:vm';
import {DOMParser,type Node as XmlNode} from '@xmldom/xmldom';
import {compile as compileSelector,selectAll} from 'css-select';
import {textContent} from 'domutils';
import {parse} from 'parse5';
import {adapter} from 'parse5-htmlparser2-tree-adapter';
import xpath from 'xpath';
import {z} from 'zod';

// Response selectors beyond JSONPath. The `extract-*` request keys follow the
// JMeter defaults. The `extract` forms fail on a miss without a default.
export const markupByteLimit=1024*1024;
const matchLimit=4096;

function valid(work:()=>unknown) {
  try {work(); return true;} catch {return false;}
}

function regex(source:string) {
  // Java-style leading flags. Other Java-only escapes would silently match letters here.
  const flags=/^\(\?([ims]+)\)/.exec(source);
  const body=flags?source.slice(flags[0].length):source;
  if(/(?<!\\)(?:\\\\)*\\[AZzGQEpP]/.test(body))throw Error('Unsupported regex escape');
  return new RegExp(body,'g'+(flags?[...new Set(flags[1])].join(''):''));
}
const groups=(source:string)=>new RegExp(regex(source).source+'|').exec('')!.length-1;

const text=z.string().min(1).max(4096);
const regexText=text.refine(source=>valid(()=>regex(source)),'Invalid regex');
const xpathText=text.refine(source=>valid(()=>(xpath as unknown as {parse(source:string):unknown}).parse(source)),'Invalid XPath');
const cssText=text.refine(source=>valid(()=>compileSelector(source)),'Invalid CSS selector');
const subject=z.enum(['body','headers','http-code','url']).optional();
const template=z.union([z.number().int().min(0),z.string()]).optional();
const common=(minimum:number)=>({
  'match-no':z.number().int().min(minimum).max(matchLimit).optional(),
  default:z.string().optional(),sensitive:z.boolean().optional(),
});

type Find=
  |{kind:'regex';source:string;template:string;subject:'body'|'headers'|'http-code'|'url'}
  |{kind:'xpath';source:string;namespaces:boolean}
  |{kind:'css';source:string;attribute:string};
export type MarkupSelector={find:Find;matchNo:number;lenient:boolean;default?:string;sensitive?:boolean};

type Options={'match-no'?:number;default?:string;sensitive?:boolean};
function selector(find:Find,options:Options,matchNo:number,lenient:boolean):MarkupSelector {
  const fallback=options.default??(lenient?'NOT_FOUND':undefined);
  return {find,lenient,matchNo:options['match-no']??matchNo,sensitive:options.sensitive,
    ...(fallback!==undefined&&{default:fallback})};
}
function regexFind(source:string,wanted:number|string,from:Extract<Find,{kind:'regex'}>['subject']):Find {
  return {kind:'regex',source,subject:from,template:typeof wanted==='number'?'$'+wanted+'$':wanted};
}
const inRange=(row:{source:string;template?:number|string}) => {
  if(!valid(()=>regex(row.source)))return true; // reported by the field itself
  const wanted=typeof row.template==='number'?[row.template]:
    [...(row.template??'').matchAll(/\$(\d+)\$/g)].map(match=>Number(match[1]));
  return wanted.every(n=>n<=groups(row.source));
};

export const nativeMarkup=[
  z.strictObject({regex:regexText,template,subject,...common(0)})
    .refine(row=>inRange({source:row.regex,template:row.template}),'Regex template names a missing group')
    .transform(row=>selector(regexFind(row.regex,row.template??Math.min(groups(row.regex),1),row.subject??'body'),row,1,false)),
  z.strictObject({xpath:xpathText,'use-namespaces':z.boolean().optional(),...common(0)})
    .transform(row=>selector({kind:'xpath',source:row.xpath,namespaces:!!row['use-namespaces']},row,1,false)),
  z.strictObject({css:cssText,attribute:z.string().optional(),...common(0)})
    .transform(row=>selector({kind:'css',source:row.css,attribute:row.attribute??''},row,1,false)),
] as const;

const shorthand=<T extends z.ZodType>(key:string,schema:T)=>
  z.preprocess(row=>typeof row==='string'?{[key]:row}:row,schema);
const names=<T extends z.ZodType>(schema:T)=>z.record(z.string().regex(/^(?:user\.)?[A-Za-z_]\w*$/),schema);

export const selectorMarkup={
  'extract-regexp':names(shorthand('regexp',z.strictObject({regexp:regexText,template,subject,...common(-1)})
    .refine(row=>inRange({source:row.regexp,template:row.template??1}),'Regex template names a missing group')
    .transform(row=>selector(regexFind(row.regexp,row.template??1,row.subject??'body'),row,1,true)))).optional(),
  'extract-xpath':names(shorthand('xpath',z.strictObject({xpath:xpathText,'use-namespaces':z.boolean().optional(),
    'ignore-whitespace':z.boolean().optional(),'validate-xml':z.literal(false).optional(),
    'use-tolerant-parser':z.literal(false).optional(),...common(-1)})
    .transform(row=>selector({kind:'xpath',source:row.xpath,namespaces:!!row['use-namespaces']},row,-1,true)))).optional(),
  'extract-css-jquery':names(shorthand('expression',z.strictObject({expression:cssText,attribute:z.string().optional(),
    ...common(-1)})
    .transform(row=>selector({kind:'css',source:row.expression,attribute:row.attribute??''},row,0,true)))).optional(),
};

// A response or a backtracking pattern must not stall every user on this worker.
// V8 can interrupt regex execution, XPath and CSS only through a VM timeout.
const sandbox=vm.createContext({});
const script=new vm.Script('run()');
export function bounded<T>(work:()=>T,timeoutMs=1000):T {
  let result!:T;
  sandbox.run=()=>{result=work();};
  try {script.runInContext(sandbox,{timeout:timeoutMs});}
  catch(error) {
    if((error as {code?:string}).code==='ERR_SCRIPT_EXECUTION_TIMEOUT')throw Error('selector evaluation exceeded '+timeoutMs+' ms');
    throw error;
  } finally {sandbox.run=undefined;}
  return result;
}

export type Response={body:string;headers:Iterable<[string,string]>;status:number;url:string};

function capped<T>(items:T[]) {
  if(items.length>matchLimit)throw Error('selector exceeded '+matchLimit+' matches');
  return items;
}

function xml(body:string,namespaces:boolean) {
  // JMeter's default parser ignores namespaces, so unprefixed names must still match.
  const source=namespaces?body:body.replace(/\sxmlns\s*=\s*(?:"[^"]*"|'[^']*')/g,'');
  try {
    return new DOMParser({onError:(level:string)=>{if(level!=='warning')throw Error();}}).parseFromString(source,'text/xml');
  } catch {throw Error('expected an XML response');}
}

export function matches(find:Find,response:Response,lenient:boolean):string[] {
  return bounded(()=>{
    if(find.kind==='regex') {
      const input=find.subject==='http-code'?String(response.status):find.subject==='url'?response.url:
        find.subject==='headers'?Array.from(response.headers,([key,value])=>key+': '+value).join('\n'):response.body;
      const pattern=regex(find.source);
      // Header names arrive lower-cased from the transport.
      const all=find.subject==='headers'&&!pattern.ignoreCase?new RegExp(pattern,pattern.flags+'i'):pattern;
      const found:string[]=[];
      for(const match of input.matchAll(all)) {
        found.push(find.template.replace(/\$(\d+)\$/g,(_,n)=>match[Number(n)]??''));
        capped(found);
      }
      return found;
    }
    if(find.kind==='xpath') {
      const document=xml(response.body,find.namespaces);
      const prefixes:Record<string,string>={};
      for(const attribute of Array.from(document.documentElement?.attributes??[]))
        if(attribute.name.startsWith('xmlns:'))prefixes[attribute.name.slice(6)]=attribute.value;
      let result:unknown;
      try {result=xpath.useNamespaces(prefixes)(find.source,document as unknown as globalThis.Node);}
      catch {throw Error('XPath evaluation failed');}
      if(!Array.isArray(result))return result===false?[]:[String(result)];
      return capped(result).map(node=>(node as unknown as XmlNode).textContent??'');
    }
    const document=parse(response.body,{treeAdapter:adapter});
    return capped(selectAll(find.source,document.children)).flatMap(node=>{
      const element=node as Extract<typeof node,{attribs:unknown}>;
      if(!find.attribute)return [textContent(element).replace(/\s+/g,' ').trim()];
      const value=element.attribs[find.attribute.toLowerCase()];
      // JSoup reports an absent attribute as empty.
      return value!==undefined?[value]:lenient?['']:[];
    });
  });
}

/** Variables written by one selector, or undefined for a miss without a default. */
export function pick(name:string,selected:MarkupSelector,found:string[]):[string,string][]|undefined {
  const {matchNo}=selected;
  if(matchNo<0) {
    // JMeter "all matches": name_1..N and name_matchNr. XPath also keeps the first.
    const first=selected.find.kind==='xpath'?found[0]??selected.default:selected.default;
    return [[name,first!],...found.map((value,i):[string,string]=>[name+'_'+(i+1),value]),
      [name+'_matchNr',String(found.length)]];
  }
  const value=found[matchNo===0?Math.floor(Math.random()*found.length):matchNo-1]??selected.default;
  return value===undefined?undefined:[[name,value]];
}
