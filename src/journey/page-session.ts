import type {Page} from 'playwright-core';

/** Ways to find one element of a page. Plain data: it crosses a network unchanged. */
export type Locator={css:string}|{role:string;name:string}|{text:string};
export interface SnapshotElement {
  idx:number;role:string;visible:boolean;text:string;
  element:{tag:string;attributes:Record<string,string>;accessibleName:string;textContent:string;locators:Locator[]};
}
export interface PageSnapshot {
  url:string;title:string;truncated:boolean;elements:SnapshotElement[];
  frames?:{url:string;name:string}[];screenshot?:string;
}
export type StepOutcome={ok:true;value?:unknown}|{ok:false;error:string};
/** What the compiler needs of a page. Every message is JSON, so the page can be a remote browser or the Chrome of a customer. */
export interface PageSession {
  snapshot(options?:{screenshot?:boolean}):Promise<PageSnapshot>;
  execute(step:Record<string,unknown>,options:{timeoutMs:number}):Promise<StepOutcome>;
  /** How many elements each locator finds. */
  count(locators:Locator[]):Promise<number[]>;
  findText(text:string):Promise<Locator[]>;
}

const MAX_ELEMENTS=500;
/** Attribute values never leave the page for fields: they could hold what a person typed. */
const HIDDEN_ATTRIBUTES=new Set(['value']);

const find=(page:Page,locator:Locator)=>'css' in locator?page.locator('css='+locator.css)
  :'role' in locator?page.getByRole(locator.role as Parameters<Page['getByRole']>[0],{name:locator.name,exact:true})
  :page.getByText(locator.text,{exact:true});

/** A page session over an open Playwright page. `run` executes one compiled browser step. */
export function playwrightPageSession(page:Page,run:(step:Record<string,unknown>)=>Promise<unknown>):PageSession {
  return {
    async snapshot(options){
      const found=await page.evaluate(({max,hidden})=>{
        const nodes=[...document.querySelectorAll('a[href],button,input,select,textarea,summary,[role],[onclick],h1,h2,h3')];
        const roleOf=(node:Element)=>node.getAttribute('role')||({A:'link',BUTTON:'button',SELECT:'combobox',TEXTAREA:'textbox',H1:'heading',H2:'heading',H3:'heading',SUMMARY:'button',
          INPUT:{checkbox:'checkbox',radio:'radio',submit:'button',button:'button'}[(node as HTMLInputElement).type]??'textbox'} as Record<string,string>)[node.tagName]||'generic';
        const rows=nodes.slice(0,max).map((node,idx)=>{
          const box=node.getBoundingClientRect(),style=getComputedStyle(node);
          const textContent=(node.textContent??'').trim().replace(/\s+/g,' ').slice(0,200);
          const accessibleName=(node.getAttribute('aria-label')||(node as HTMLInputElement).labels?.[0]?.textContent||textContent||node.getAttribute('placeholder')||'').trim().slice(0,200);
          const attributes:Record<string,string>={};
          for(const a of node.attributes)if(!hidden.includes(a.name))attributes[a.name]=a.value.slice(0,200);
          const role=roleOf(node);
          const locators:unknown[]=[];
          if(node.id)locators.push({css:'#'+CSS.escape(node.id)});
          if(accessibleName&&role!=='generic')locators.push({role,name:accessibleName});
          return {idx,role,visible:box.width>0&&box.height>0&&style.visibility!=='hidden'&&style.display!=='none',text:textContent,
            element:{tag:node.tagName.toLowerCase(),attributes,accessibleName,textContent,locators}};
        });
        return {rows,truncated:nodes.length>max};
      },{max:MAX_ELEMENTS,hidden:[...HIDDEN_ATTRIBUTES]});
      return {url:page.url(),title:await page.title(),truncated:found.truncated,elements:found.rows as SnapshotElement[],
        frames:page.frames().slice(1).map(frame=>({url:frame.url(),name:frame.name()})),
        ...(options?.screenshot&&{screenshot:(await page.screenshot()).toString('base64')})};
    },
    async execute(step,{timeoutMs}){
      let timer:NodeJS.Timeout|undefined;
      try{
        const value=await Promise.race([run(step),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('step timed out after '+timeoutMs+' ms')),timeoutMs);})]);
        return value===undefined?{ok:true}:{ok:true,value};
      }catch(error){return {ok:false,error:(error as Error).message};}
      finally{clearTimeout(timer);}
    },
    count:locators=>Promise.all(locators.map(locator=>find(page,locator).count().catch(()=>0))),
    async findText(text){
      const total=await find(page,{text}).count().catch(()=>0);
      return total?[{text}]:[];
    },
  };
}
