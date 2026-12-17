import {locators} from './twin.js';
import {isDeepStrictEqual} from 'node:util';
import {pageStamp,type reviewMaps} from './flows.js';
import type {Page} from 'playwright-core';
import {eligibleClick} from './runtime.js';

type Selector={role:'button'|'link';name:string;elementId?:string}|{css:string};
type Maps=ReturnType<typeof reviewMaps>;
type Match={target:string;by:'selector'|'overlap';stamp:string}|{target:string;by:'label'};
export type PageSuggestion={
  matches?:Match[];
  scenario:string;
  path:string;
  page:{match:{url:string;title:string};elements:Record<string,Selector>};
};

const identifier=/^(?:\d+|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|[\da-f]{16,}|(?=[\w-]*\d)[\w-]{16,})$/i;
const unsafe=/[\x00-\x1f\x7f]|\$\{|@|https?:|bearer |password|token[:=]|[\u202a-\u202e\u2066-\u2069]/i;

// MaxoPerf uses case-insensitive globs on individual URL segments and the
// whole title. Escaped stars and backslashes are literal title characters.
function glob(pattern:string,text:string){
  const tokens:(string|null)[]=[];
  const chars=Array.from(pattern.toLowerCase());
  for(let i=0;i<chars.length;i++){
    const c=chars[i];
    if(c==='\\'&&(chars[i+1]==='*'||chars[i+1]==='\\'))tokens.push(chars[++i]);
    else tokens.push(c==='*'?null:c);
  }
  const input=Array.from(text.toLowerCase());
  let token=0,pos=0,star=-1,retry=0;
  while(pos<input.length){
    if(tokens[token]===null){star=token++;retry=pos;}
    else if(tokens[token]===input[pos]){token++;pos++;}
    else if(star>=0){token=star+1;pos=++retry;}
    else return false;
  }
  return tokens.slice(token).every(value=>value===null);
}

export function matchElements(maps:Maps,url:URL,title:string,selector:Selector,safe:(value:string)=>boolean){
  const segments=url.pathname.split('/').filter(Boolean);
  const hits:Match[]=[],labels:Match[]=[],overlap:Match[]=[];
  const id='css' in selector?selector.css.slice(1):selector.elementId;
  const shared=({by,value}:{by:string;value:string})=>
    (id!==undefined&&((by==='id'&&value===id)||(by==='css'&&value==='#'+id)))||
    (by==='linktext'&&'role' in selector&&selector.role==='link'&&selector.name===value);
  for(const map of maps){
    const pattern=URL.parse(map.url);
    if(!pattern||pattern.origin!==url.origin||pattern.username||pattern.password)continue;
    const parts=pattern.pathname.split('/').filter(Boolean);
    if(parts.length!==segments.length||!parts.every((s,i)=>glob(s,segments[i])))continue;
    if(map.title&&!glob(map.title,title))continue;
    for(const [key,value] of Object.entries(map.elements)){
      if(!value||typeof value!=='object'||Array.isArray(value))continue;
      if(![map.name,key].every(n=>/^[\p{L}\p{N}_ -]+$/u.test(n)&&n===n.trim()&&safe(n)))continue;
      const target=map.name+'.'+key;
      if(!safe(target))continue;
      const locator=value as Record<string,unknown>;
      if(isDeepStrictEqual(locator,selector))hits.push({target,by:'selector',stamp:pageStamp(locator)});
      else if(Object.keys(locator).length===1&&'locators' in locator){
        const list=locators.safeParse(locator.locators);
        if(list.success&&list.data.some(shared))overlap.push({target,by:'overlap',stamp:pageStamp(locator)});
      }else if('role' in selector&&locator.role===selector.role&&locator.name===selector.name)
        labels.push({target,by:'label'});
    }
  }
  return hits.length?hits:overlap.length?overlap:labels;
}

// Suggestions are local review material only. Never put observed URLs or titles into a lock.
export async function pageSuggestion(page:Page,click:unknown,scenario:string,path:string,sensitive:string[],maps:Maps=[]):Promise<PageSuggestion|undefined>{
  if(!click||typeof click!=='object')return;
  const raw=page.url();
  const url=URL.parse(raw);
  if(!url||!['http:','https:'].includes(url.protocol)||url.username||url.password)return;
  const segments=url.pathname.split('/').filter(Boolean);
  if(segments.some(s=>!/^[\w.~-]+$/.test(s)))return;
  const pattern=[url.origin,...segments.map(s=>identifier.test(s)?'*':s)].join('/');
  if(pattern.length>2048||sensitive.some(s=>pattern.includes(s)))return;
  const safe=(s:string)=>!unsafe.test(s)&&!sensitive.some(secret=>s.includes(secret));
  const title=await page.title();
  if(!safe(title))return;
  const escaped=title.replace(/[\\*]/g,'\\$&');
  if(escaped.length>300)return;
  let selector:Selector;
  let label:string;
  let locator;
  if('role' in click&&(click.role==='button'||click.role==='link')&&'name' in click&&typeof click.name==='string'){
    label=click.name;
    if(!safe(label)||label.length>120)return;
    const role=click.role;
    selector={role,name:label};
    locator=page.getByRole(role,{name:label,exact:true});
    if('elementId' in click){
      const id=click.elementId;
      if(typeof id!=='string'||!/^[A-Za-z][\w-]{0,63}$/.test(id)||!safe(id))return;
      selector.elementId=id;
      label+='-'+id;
      locator=locator.and(page.locator('#'+id));
    }
  }else if('css' in click&&typeof click.css==='string'&&/^#[A-Za-z][\w-]{0,63}$/.test(click.css)&&safe(click.css)){
    selector={css:click.css};
    label=click.css.slice(1);
    locator=page.locator(click.css);
  }else return;
  const key=label.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  if(!key||key==='constructor'||key==='prototype')return;
  if(await locator.count()!==1)return;
  const el=await locator.elementHandle({timeout:1500});
  if(!el)return;
  try{
    if(!await eligibleClick(page,el)||page.url()!==raw)return;
    const matches=matchElements(maps,url,title,selector,safe);
    return {scenario,path,...(matches.length?{matches}:{}),page:{match:{url:pattern,title:escaped},elements:{[key]:selector}}};
  }finally{await el.dispose();}
}
