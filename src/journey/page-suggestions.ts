import type {Page} from 'playwright-core';
import {eligibleClick} from './runtime.js';

type Selector={role:'button'|'link';name:string;elementId?:string}|{css:string};
export type PageSuggestion={
  scenario:string;
  path:string;
  page:{match:{url:string;title:string};elements:Record<string,Selector>};
};

const identifier=/^(?:\d+|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|[\da-f]{16,}|(?=[\w-]*\d)[\w-]{16,})$/i;
const unsafe=/[\x00-\x1f\x7f]|\$\{|@|https?:|bearer |password|token[:=]|[\u202a-\u202e\u2066-\u2069]/i;

// Suggestions are local review material only. Never put observed URLs or titles into a lock.
export async function pageSuggestion(page:Page,click:unknown,scenario:string,path:string,sensitive:string[]):Promise<PageSuggestion|undefined>{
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
    return {scenario,path,page:{match:{url:pattern,title:escaped},elements:{[key]:selector}}};
  }finally{await el.dispose();}
}
