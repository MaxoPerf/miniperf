// What MiniPerf shows an AI provider of an open page: a list of what can be used and read, the DOM in
// parts and a masked screenshot. Attributes come from an allow list and field values are never sent: MiniPerf only
// compares them here with the sentence, and says when a field holds a text that the sentence itself names. Every string passes the redaction below before it is returned.
import type {ElementHandle,Frame,Page} from 'playwright-core';
import {redactEvidenceText} from '../evidence.js';
import {capture,mask,snapshot} from './runtime.js';

/** Serialized sizes. One provider request is limited to 64 KiB. */
export const viewBytes=24*1024,domBytes=48*1024;
const imageBytes=2*1024*1024,imageHeight=4096;

const squash=(text:string)=>text.replace(/\s+/g,' ').trim();
const cut=(text:string,length:number)=>text.length>length?text.slice(0,length).replace(/[\uD800-\uDBFF]$/,'')+'…':text;

// Stands for a known secret until the patterns ran. A word, so an address or a token that holds the secret is still recognized.
const hidden='XHIDDENX';
/** Removes one literal in any letter case. The regex engine cannot compile a very long one, so it is matched in pieces. */
function remover(secret:string){
  const [head,...rest]=secret.match(/[\s\S]{1,1000}/g)!.map((piece,at)=>new RegExp(piece.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),at?'iy':'gi'));
  return (text:string)=>{
    let out='',copied=0;
    head!.lastIndex=0;
    for(let hit=head!.exec(text);hit;hit=head!.exec(text)){
      let end=head!.lastIndex;
      if(rest.every(piece=>{piece.lastIndex=end;const found=piece.test(text);end=piece.lastIndex;return found;})){
        out+=text.slice(copied,hit.index)+hidden;
        copied=head!.lastIndex=end;
      }else head!.lastIndex=hit.index+1;
    }
    return out+text.slice(copied);
  };
}

/** Redacts whole strings, before any truncation, so no part of a secret is left behind. */
export function redactor(secrets:readonly string[]){
  // Characters that nobody sees are taken out of the text, so also out of the secrets.
  const visible=(text:string)=>squash(text).replace(/[\p{Cc}\p{Cf}]/gu,'');
  const found=secrets.flatMap(secret=>[secret,encodeURIComponent(secret)]).map(visible).filter(Boolean)
    .sort((a,b)=>b.length-a.length).map(remover);
  // The known secrets go first: a pattern that hides a part of one would leave the rest of it.
  return (text:string)=>redactEvidenceText(found.reduce((out,remove)=>remove(out),visible(text))).replaceAll(hidden,'[redacted]');
}

/** Whether a text is, or holds, something that the redaction hides. */
export const holdsSecret=(text:string,secrets:readonly string[])=>
  redactor(secrets)(text)!==squash(text).replace(/[\p{Cc}\p{Cf}]/gu,'');

export function secretSegment(segment:string,secrets:readonly string[]){
  let text=segment;
  try{text=decodeURIComponent(segment);}catch{}
  return secrets.some(s=>s&&text.includes(s))||redactEvidenceText(text)!==text||/[^@]@[^@]+\.[^@]/.test(text)||
    /^eyJ[\w-]+\.[\w-]+\./.test(text)||text.length>=16&&/\d/.test(text);
}

/** No query, fragment or user name, and no secret-looking path segment. A same-origin URL is shown as its path. */
export function redactUrl(href:string,base:string,secrets:readonly string[]){
  const url=URL.parse(href,base);
  if(!url||!['http:','https:'].includes(url.protocol))return (url?.protocol??'')+':redacted';
  const path=url.pathname.split('/').map(part=>secretSegment(part,secrets)?':redacted':part).join('/');
  return url.origin===URL.parse(base)?.origin?path:redactor(secrets)(url.origin)+path;
}

interface Row {role:string;name:string;context:string;state:string[];options?:string[];held?:string;silent?:boolean;ref:number;frame:boolean;shown:boolean;usable:boolean}
type Tree=string|{t:string;a:Record<string,string>;c:Tree[]};

// The one ancestor test, run in the page: an element or text node matches when it or anything around it
// does, also through a slot, out of a shadow root and out of a frame of the same origin.
export function ancestorTest(){
  return (node:globalThis.Node|null,selector:string)=>{
    for(;node;node=(node as Element).assignedSlot??node.parentElement??(node.getRootNode() as ShadowRoot).host??
        node.ownerDocument?.defaultView?.frameElement??null)
      if(node.nodeType===1&&(node as Element).matches(selector))return true;
    return false;
  };
}
type Within=ReturnType<typeof ancestorTest>;

// Runs in the page, so it stands alone. No field value leaves it, see `said` below: the one `value` attribute used is the
// caption of a button input. Frames of the same origin and open shadow roots are walked like the page.
export function readPage({secrets,css,dom,within,off,said=''}:{secrets:string[];css?:string;dom:boolean;within:Within;off?:boolean;said?:string}){
  const norm=(text:string|null|undefined)=>(text??'').replace(/\s+/g,' ').trim();
  const hidden=secrets.map(s=>norm(s).toLowerCase()).filter(Boolean);
  const holds=(text:string)=>hidden.some(s=>norm(text).toLowerCase().includes(s));
  // The text of the sentence that a short field holds: its whole value, or a capitalized name among its words. Never for a password
  // field or one that looks like it, also when a password is shown as text, and never for a text that has to do with a secret.
  // A field that looks secret is `silent`: the AI learns nothing, but its row is not mistaken for one without a name.
  const named=(el:Element):{held:string;silent:boolean}|undefined=>{
    if(!el.matches('input:not([type]),input[type=text i],input[type=search i],input[type=email i],input[type=tel i],input[type=url i],textarea'))return;
    // Everything that names the field: its attributes and every label that a user reads.
    // A style may mask a text field like a password field.
    let silent=el.localName==='textarea'||(getComputedStyle(el).getPropertyValue('-webkit-text-security')||'none')!=='none';
    const by=(el.getAttribute('aria-labelledby')??'').split(/\s+/).map(id=>(el.getRootNode() as Document).getElementById?.(id)?.textContent);
    // A caption may stand beside the field without being its label: in its row, its box or above its group.
    const box=el.closest('li,tr,[role=row]')??(el.parentElement?.matches('body,form')?null:el.parentElement);
    const about=[...['autocomplete','name','id','class','aria-label','placeholder','title','data-testid','data-test-id','data-test','data-qa','data-cy'].map(name=>el.getAttribute(name)),...by,
      ...[...(el as HTMLInputElement).labels??[]].map(label=>label.textContent),box?.textContent,el.previousElementSibling?.textContent,
      el.closest('fieldset')?.querySelector('legend')?.textContent].join(' ').replace(/([a-z])([A-Z])/g,'$1 $2');
    if(/(?<![a-z])(?:[a-z]*(?<!com|by|over|under|tres|sur|en))?pass(?![a-z])|pass.?(?:w|code|phrase|key)|pwd|secret|token|(?<![a-z])(?:otp|pin|pw|iban|nip|keys?|seed)(?![a-z])|(?:api|access|private|app|client|auth|master|signing|licen[cs]e|encryption|ssh).?key|pin.?code|\d[- ]?(?:digit|stellig)|cvc|cvv|cc-|recovery|mnemonic|credential|(?:security|memorable|secret).?(?:code|answer|question|number|phrase|word)|seed.?phrase|key.?phrase|psw|totp|one.?time|(?:sms|security|access|confirmation|reset|login|verify|auth\p{L}*|verification|backup) ?code|c[oó]d(?:e|igo) de v[eé]rif|验证码|驗證碼|認証コード|인증번호|[2m]fa|kennwort|geheim|schlüssel|contraseña|clave|clé|chiave|senha|has[lł]o|heslo|wachtwoord|lösenord|adgangskode|parool|parol(?!e)|sifre|şifre|(?<![a-z])sandi(?![a-z])|mật ?khẩu|jelszó|salasana|lozinka|geslo|slapta|κωδικ|συνθημ|סיסמ|مرور|السر|पासवर्ड|รหัส|пароль|密码|密碼|密钥|口令|パスワード|暗証|비밀번호|암호/iu.test(about))silent=true;
    const value=norm((el as HTMLInputElement).value).toLowerCase(),line=norm(said),low=line.toLowerCase();
    if(!/\p{L}.*\p{L}|\p{L}{2}/u.test(value)||hidden.some(s=>s.includes(value)||value.includes(s)))return;
    if(value.length>60)silent=true;
    for(let at=low.indexOf(value);at>=0;at=low.indexOf(value,at+1))
      if(!/[\p{L}\p{N}]/u.test(low[at-1]??'')&&!/[\p{L}\p{N}]/u.test(low[at+value.length]??''))return {held:line.slice(at,at+value.length),silent};
    // "the co-host called Tom" for a field that holds "Tom Reyes".
    // Only the first word of the value, and never a word that says what to do.
    const first=/^\p{L}+/u.exec(value)?.[0];
    const word=line.match(/(?<![\p{L}\p{N}])\p{Lu}\p{Ll}{2,}(?![\p{L}\p{N}])/gu)?.find(word=>word.toLowerCase()===first&&
      !/^(?:add|cancel|change|check|choose|clear|click|confirm|delete|disable|drop|edit|enable|enter|invite|kick|make|open|please|remove|rename|save|select|set|take|the|type|update|verify)$/i.test(word));
    return word===undefined?undefined:{held:word,silent};
  };
  const dropped='script,style,noscript,template,meta,link,head,base,input[type=hidden i],[data-runtime-ai-redact]';
  const editable='[contenteditable]:not([contenteditable=false i])';
  const sealed='textarea,'+editable;
  const unseen=(node:globalThis.Node)=>within(node,dropped+','+sealed);
  const controls='input,select,textarea';
  const roles='button link tab checkbox radio switch menuitem menuitemcheckbox menuitemradio option combobox textbox searchbox slider spinbutton treeitem gridcell'.split(' ');
  const usableCss='a[href],button,input,select,textarea,summary,[onclick],[contenteditable]:not([contenteditable=false i]),[tabindex]:not([tabindex="-1"]),'+
    roles.filter(r=>r!=='gridcell').map(r=>'[role='+r+']').join(',');
  const frameBody=(el:Element)=>{try{return (el as HTMLIFrameElement).contentDocument?.body;}catch{return null;}};
  const children=(el:Element):ChildNode[]=>{
    if(el.matches(sealed))return [];
    if(el.tagName==='IFRAME'||el.tagName==='FRAME'){const body=frameBody(el);return body?[body]:[];}
    return [...el.shadowRoot?.childNodes??[],...el.childNodes];
  };
  const textOf=(el:Element):string=>{
    if(unseen(el))return '';
    // innerText would also read light children that a shadow root slots into a hidden region.
    if(!el.shadowRoot&&!el.matches('select,iframe,frame')&&!el.querySelector(dropped+','+sealed+',select')&&
        ![...el.querySelectorAll('*')].some(child=>child.shadowRoot)&&'innerText' in el)
      return norm((el as HTMLElement).innerText);
    if(el.tagName==='SELECT')return '';
    return norm(children(el).map(node=>node.nodeType===3?unseen(node)?'':node.textContent:node.nodeType===1?' '+textOf(node as Element)+' ':'').join(''));
  };
  const shown=(el:Element)=>{
    const box=el.getBoundingClientRect();
    return el.checkVisibility({visibilityProperty:true})&&box.width>1&&box.height>1;
  };
  const labelOf=(el:Element)=>{
    const root=el.getRootNode() as Document;
    const by=el.getAttribute('aria-labelledby');
    return norm(el.getAttribute('aria-label'))||
      norm(by?.split(/\s+/).map(id=>{const node=root.getElementById?.(id);return node?textOf(node):'';}).join(' '))||
      norm([...(el as HTMLInputElement).labels??[]].map(textOf).join(' '));
  };
  // A secret split over several nodes hides the whole element that holds it.
  const split=(el:Element)=>holds(textOf(el))&&
    !children(el).some(node=>holds(node.nodeType===1?textOf(node as Element):node.textContent??''));
  const elements:Element[]=[];
  const rows:{el:Element;frame:boolean;row:{role:string;name:string;context:string;state:string[];options?:string[];held?:string;silent?:boolean;ref:number;frame:boolean;shown:boolean;usable:boolean}}[]=[];
  function describe(el:Element,frame:boolean,usable:boolean,unseen_=false){
    const tag=el.tagName.toLowerCase(),type=(el.getAttribute('type')??'').toLowerCase();
    // A label of a hidden control stands for it, such as a drawn checkbox or switch.
    const control=tag==='label'?(el as HTMLLabelElement).control:null;
    const subject=control??el;
    const kind=(subject.getAttribute('type')??'').toLowerCase();
    let role=el.getAttribute('role')||
      (subject.tagName==='INPUT'?({checkbox:'checkbox',radio:'radio',button:'button',submit:'button',reset:'button',image:'button',range:'slider',file:'file input'} as Record<string,string>)[kind]??'textbox'+(kind&&kind!=='text'?' ('+kind+')':''):
      ({a:'link',button:'button',summary:'button',select:'select',textarea:'textbox',iframe:'frame',frame:'frame'} as Record<string,string>)[tag]);
    if(!role&&/^h[1-6]$/.test(tag))role='heading';
    role||=usable?'clickable':'text';
    const field=el.matches(controls+','+sealed);
    let name=labelOf(el);
    if(!name&&el.matches('input[type=button i],input[type=submit i],input[type=reset i]'))name=norm(el.getAttribute('value'));
    const isFrame=tag==='iframe'||tag==='frame';
    // A frame is named by its title, name or id, never by the text that it holds.
    if(!name&&!field&&!isFrame)name=textOf(el);
    name||=norm(field&&!el.getAttribute('placeholder')&&!el.getAttribute('name')?el.id:'');
    if(isFrame)name||=norm(el.getAttribute('title')||el.getAttribute('name')||el.id);
    name||=norm(el.getAttribute('alt')||[...el.querySelectorAll('img[alt]')].find(img=>!unseen(img))?.getAttribute('alt')||el.getAttribute('title')||
      el.getAttribute('placeholder')||el.getAttribute('name'));
    // A control that is not shown is listed only with a name, and says so.
    if(unseen_&&!name)return;
    const state:string[]=[];
    if(unseen_)state.push('hidden');
    // A frame is told apart by its id and its name, which a line may write.
    if(isFrame)for(const attribute of ['id','name'])if(el.getAttribute(attribute))state.push(attribute+' '+el.getAttribute(attribute));
    const checked=subject.getAttribute('aria-checked');
    if(subject.matches('input[type=checkbox i],input[type=radio i]'))state.push((subject as HTMLInputElement).checked?'checked':'unchecked');
    else if(checked)state.push(checked==='true'?'checked':'unchecked');
    if(subject.matches(':disabled')||el.closest('[aria-disabled=true]'))state.push('disabled');
    if(el.getAttribute('aria-selected')==='true')state.push('selected');
    if((el.getAttribute('aria-current')??'false')!=='false')state.push('current');
    if(el.getAttribute('aria-pressed'))state.push(el.getAttribute('aria-pressed')==='true'?'pressed':'not pressed');
    const open=el.getAttribute('aria-expanded')??(tag==='summary'?String((el.parentElement as HTMLDetailsElement).open):null);
    if(open)state.push(open==='true'?'expanded':'collapsed');
    const held=said&&named(subject);
    if(held&&!held.silent)state.push('holds "'+held.held+'"');
    const options=tag==='select'?[...(el as HTMLSelectElement).options].slice(0,60).map(option=>
      norm(option.label)+(option.hasAttribute('selected')?' (default)':'')+(option.disabled?' (disabled)':'')):undefined;
    const box=el.getBoundingClientRect();
    elements.push(el);
    rows.push({el,frame,row:{role,name,context:'',state,...(options&&{options}),...(held&&held),ref:elements.length,frame,
      shown:!unseen_&&box.bottom>0&&box.top<innerHeight,usable}});
  }
  function walk(el:Element,frame:boolean,inside:boolean){
    if(within(el,dropped))return;
    const tag=el.tagName;
    const style=el.ownerDocument.defaultView!.getComputedStyle(el);
    const control=tag==='LABEL'?(el as HTMLLabelElement).control:null;
    let usable=el.matches(usableCss)||control!==null&&!shown(control)||
      style.cursor==='pointer'&&!inside&&tag!=='LABEL'&&!el.querySelector(usableCss+',label');
    const own=[...el.childNodes,...el.shadowRoot?.childNodes??[]].some(node=>node.nodeType===3&&norm(node.textContent));
    if(usable&&shown(el))describe(el,frame,true);
    // A branch that does not run now may name a control that is hidden now: it may be shown when the branch runs.
    else if(off&&usable&&!shown(el)&&el.matches(usableCss))describe(el,frame,false,true);
    // A frame is listed by its name and its id, so that a line can switch to it. What it holds is read as before.
    else if((tag==='IFRAME'||tag==='FRAME')&&shown(el))describe(el,frame,false);
    else if(!inside&&own&&tag!=='OPTION'&&!control&&!el.matches(sealed)&&shown(el))describe(el,frame,false);
    if(tag==='SELECT'||split(el))return;
    const framed=frame||tag==='IFRAME'||tag==='FRAME';
    for(const child of children(el))if(child.nodeType===1)walk(child as Element,framed,inside||usable&&!el.querySelector(usableCss));
  }
  if(!dom&&document.body)walk(document.body,false,false);
  // Tell equal ones apart by the text of the largest part of the page that holds only one of them.
  const groups=new Map<string,typeof rows>();
  for(const item of rows){
    const key=item.row.role+'\0'+item.row.name;
    groups.set(key,[...groups.get(key)??[],item]);
  }
  for(const group of groups.values()){
    if(group.length<2)continue;
    for(const item of group){
      let scope:Element=item.el;
      while(scope.parentElement&&scope.parentElement!==document.body&&
          !group.some(other=>other!==item&&scope.parentElement!.contains(other.el)))scope=scope.parentElement;
      let context=norm(textOf(scope).replace(item.row.name,' '));
      for(let node:globalThis.Node|null=item.el;!context&&node;node=node.previousSibling??(node===item.el?item.el.parentElement:null))
        if(node!==item.el)context=norm(node.nodeType===1?textOf(node as Element):
          node.nodeType===3&&!unseen(node)?node.textContent:'').slice(-60);
      item.row.context=context;
    }
  }
  // The DOM is returned as a tree, so each text and attribute is redacted before it is written as markup.
  const allowed=/^(?:id|class|name|type|role|aria-(?!value).*|for|placeholder|title|alt|href|action|checked|selected|disabled)$/;
  function tree(el:Element):Tree|undefined{
    if(within(el,dropped))return;
    const a:Record<string,string>={};
    for(const {name,value} of el.attributes)if(allowed.test(name))a[name]=value;
    if(el.matches('input[type=checkbox i],input[type=radio i]')){
      delete a.checked;
      if((el as HTMLInputElement).checked)a.checked='';
    }
    const t=el.tagName.toLowerCase();
    if(t==='svg')return {t,a,c:[]};
    if(split(el))return {t,a,c:['[redacted]']};
    const c:Tree[]=[];
    for(const node of children(el)){
      if(node.nodeType===3){if(!within(node,dropped)&&norm(node.textContent))c.push(norm(node.textContent));}
      else if(node.nodeType===1){const child=tree(node as Element);if(child)c.push(child);}
    }
    return {t,a,c};
  }
  let nodes:Tree[]=[];
  if(dom){
    const roots:(Document|ShadowRoot)[]=[document];
    for(const root of roots)for(const el of root.querySelectorAll('*'))if(el.shadowRoot)roots.push(el.shadowRoot);
    const found=css===undefined?[document.body].filter(Boolean):roots.flatMap(root=>[...root.querySelectorAll(css)]);
    nodes=found.filter(el=>!found.some(other=>other!==el&&other.contains(el))&&!within(el,dropped+','+editable))
      .flatMap(el=>tree(el)??[]);
  }
  return {elements,rows:rows.map(item=>item.row),nodes,title:document.title};
}

export interface PageView {url:string;title:string;elements:string[];truncated?:true;gone?:string[]}
export interface Seen {
  view:PageView;
  /** The element behind a [n] of this view, its role and name as the browser read them. */
  element(ref:number):Promise<{handle:ElementHandle;role:string;name:string;context:string;hidden?:true}|undefined>;
  /** The fields that hold a text of the line, also those that the size limit left out of the view. */
  fields():Promise<{handle:ElementHandle;held:string;silent?:boolean}[]>;
  dispose():Promise<void>;
}

function line(row:Row,clean:(text:string)=>string){
  return '['+row.ref+'] '+(row.frame?'(in a frame) ':'')+row.role+' "'+cut(clean(row.name),row.usable?80:160)+'"'+
    (row.state.length?' '+row.state.join(' '):'')+
    (row.options?' options: '+row.options.map(option=>cut(clean(option),60)).join(' | '):'')+
    (row.context?' in "'+cut(clean(row.context),90)+'"':'');
}

/** Runs in the page: remembers short texts that appear, so that a message that is gone again can still be read. */
type Remembered=Record<symbol,{shown:Map<string,string[]>;before:Set<string>;turn:number;loaded:boolean;texts:()=>Set<string>}|undefined>;
export const rememberTexts=(acts?:boolean)=>{
  const key=Symbol.for('miniperf.shown'),page=globalThis as unknown as Remembered;
  // The whole text of each visible element. "Saved" is not on a page that only links to "Saved items".
  const squash=(text:string|null)=>(text??'').replace(/\s+/g,' ').trim();
  const texts=()=>new Set([...document.body?.querySelectorAll<HTMLElement>('*')??[]].filter(element=>element.checkVisibility?.({opacityProperty:true,visibilityProperty:true}))
    .flatMap(element=>[(element.textContent??'').length<=400?squash(element.innerText):'',...[...element.childNodes].filter(node=>node.nodeType===Node.TEXT_NODE).map(node=>squash(node.nodeValue))]));
  const old=page[key];
  if(old){if(acts){old.shown.clear();old.before=texts();old.turn++;old.loaded=false;}return;}
  // Without "acts" this is a page that the action opened. Nothing on it was there before.
  const shown=new Map<string,string[]>(),kept=page[key]={shown,before:acts?texts():new Set<string>(),turn:0,loaded:!acts,texts};
  const read=(element:Element|null)=>{
    // "Not <b>paid</b>" is one message, also when only its inner part changed.
    while(element?.parentElement&&element.parentElement!==document.body&&getComputedStyle(element).display.startsWith('inline'))element=element.parentElement;
    if(element===document.body||element===document.documentElement||!(element instanceof HTMLElement)||!element.isConnected||!element.checkVisibility({opacityProperty:true,visibilityProperty:true}))return;
    const text=element.innerText.replace(/\s+/g,' ').trim();
    // What the page said before the action is no message of it.
    if(text.length<2||text.length>200||kept.before.has(text))return;
    // Two texts next to each other may read as one word: "Error" and "Order paid". The second line keeps them apart.
    const parts:string[]=[],walk=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
    while(walk.nextNode())if(walk.currentNode.parentElement?.checkVisibility()){const part=squash(walk.currentNode.nodeValue);if(part)parts.push(part);}
    // The rest of a box that changed is no news: a heading "Paid plans" says nothing about a payment. A third line holds only what is new.
    const fresh=parts.filter(part=>!kept.before.has(part)).join(' ');
    if(!fresh)return;
    const apart=parts.join(' '),row=[text,...apart===text&&fresh===text?[]:[apart,fresh]].join('\n');
    shown.delete(row);
    shown.set(row,parts);
    if(shown.size>200)shown.delete(shown.keys().next().value!);
  };
  new MutationObserver(records=>{
    const changed=new Set(records.flatMap(({type,target,addedNodes})=>type==='childList'?[...addedNodes].map(node=>node instanceof Element?node:target as Element):
      [target instanceof Element?target:target.parentElement]));
    const turn=kept.turn,all=()=>{if(kept.turn===turn)changed.forEach(read);};
    // A page that is still being read shows half of its menus.
    if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',all,{once:true});
    else all();
    // A message that fades in is not visible at once.
    setTimeout(all,200);
  }).observe(document,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','style','hidden','open','aria-hidden']});
};
const remembered=(page:Page,gone:boolean)=>page.evaluate(gone=>{
  const kept=(globalThis as unknown as Remembered)[Symbol.for('miniperf.shown')];
  if(!kept)return [];
  // On a page that the action opened, everything is new. Only what goes away again is a message.
  const now=gone||kept.loaded?kept.texts():undefined;
  // A list that grew is not gone: each of its parts is still there.
  return [...kept.shown].filter(([row,parts])=>!now||!now.has(row.split('\n')[0])&&!parts.every(part=>now.has(part))).map(([row])=>row);
},gone).catch(():string[]=>[]);
/** The messages after the last action, whether the page still shows them or not. */
export const shownTexts=(page:Page)=>remembered(page,false);
/** The last texts that appeared after the last action and that the page does not show any more. */
export async function goneTexts(page:Page,secrets:readonly string[]){
  const texts=(await remembered(page,true)).slice(-5);
  const clean=redactor(secrets);
  return texts.map(text=>clean(text));
}

export async function pageView(page:Page,secrets:readonly string[],maxBytes=viewBytes,off=false,said=''):Promise<Seen>{
  const within=await page.evaluateHandle(ancestorTest);
  const handle=await page.evaluateHandle(readPage,{secrets:[...secrets],dom:false,within,off,said});
  const {rows,title}=await handle.evaluate(({rows,title})=>({rows,title}));
  const clean=redactor(secrets);
  const lines=rows.map(row=>line(row as Row,clean));
  const view:PageView={url:redactUrl(page.url(),page.url(),secrets),title:cut(clean(title),120),elements:[]};
  // What can be used matters more than text, and what is in view more than the rest.
  const rank=(row:Row)=>(row.usable?0:2)+(row.shown?0:1);
  const kept=new Set<number>();
  let size=Buffer.byteLength(JSON.stringify(view))+32;
  for(const at of rows.map((_,at)=>at).sort((a,b)=>rank(rows[a] as Row)-rank(rows[b] as Row)||a-b)){
    size+=Buffer.byteLength(JSON.stringify(lines[at]))+1;
    if(size>maxBytes){view.truncated=true;break;}
    kept.add(at);
  }
  view.elements=lines.filter((_,at)=>kept.has(at));
  return {
    view,
    async element(ref){
      const at=rows.findIndex(row=>row.ref===ref);
      if(at<0||!ref||!kept.has(at))return;
      const found=await handle.evaluateHandle(({elements},index)=>elements[index],ref-1);
      const {role,name,context,state}=rows[at];
      return {handle:found.asElement() as ElementHandle,role,name,context,...(state.includes('hidden')&&{hidden:true as const})};
    },
    fields:()=>Promise.all((rows as Row[]).flatMap(({ref,held,silent})=>held&&ref?[handle.evaluateHandle(({elements},index)=>elements[index],ref-1)
      .then(found=>({handle:found.asElement() as ElementHandle,held,silent}))]:[])),
    dispose:()=>handle.dispose()
  };
}

const escape=(text:string)=>text.replace(/[&<>"]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[char]!);

/** The DOM without scripts, styles, comments and values, cut at line ends into parts of at most domBytes. */
export async function pageDom(page:Page,secrets:readonly string[],{css,part=1}:{css?:string;part?:number}={}){
  const within=await page.evaluateHandle(ancestorTest);
  const handle=await page.evaluateHandle(readPage,{secrets:[...secrets],css,dom:true,within});
  const nodes=await handle.evaluate(result=>result.nodes).finally(()=>handle.dispose());
  const clean=redactor(secrets);
  const base=page.url();
  const write=(node:Tree):string=>{
    if(typeof node==='string')return escape(clean(node));
    const attributes=Object.entries(node.a).map(([name,value])=>' '+name+(value===''?'':'="'+escape(cut(
      name==='href'||name==='action'?redactUrl(value,base,secrets):clean(value),200))+'"')).join('');
    const inner=node.c.map(write).join('');
    return '<'+node.t+attributes+'>'+(/^(?:input|br|hr|img)$/.test(node.t)?'':inner+'</'+node.t+'>')+'\n';
  };
  const parts=[''];
  const bytes=(text:string)=>Buffer.byteLength(JSON.stringify(text));
  let size=0;
  for(let text of nodes.map(write).join('').split(/(?<=\n)/)){
    // One line that is larger than a part is cut.
    while(bytes(text)>domBytes-2)text=cut(text,Math.floor(text.length*.8));
    if(size+bytes(text)>domBytes-2){parts.push('');size=0;}
    parts[parts.length-1]+=text;
    size+=bytes(text)-2;
  }
  if(!Number.isInteger(part)||part<1||part>parts.length)throw Error('The DOM has parts 1 to '+parts.length);
  return {dom:parts[part-1],part,parts:parts.length};
}

/** A PNG with every field, frame and secret blacked out, by the masking runtime AI uses. */
export async function pageImage(page:Page,secrets:readonly string[],{full=false,signal}:{full?:boolean;signal:AbortSignal}):Promise<{png:Buffer;cut?:true}>{
  const deadline=Date.now()+15000;
  const viewport=async()=>{
    const {handle,png}=await capture(page,page.url(),deadline,signal,secrets);
    await handle.dispose();
    return png;
  };
  if(!full)return {png:await viewport().catch(viewport)};
  const paint=async()=>{
    const handle=await page.evaluateHandle(snapshot,{maskSelector:mask,secrets});
    return handle.evaluate(({metadata})=>metadata.secretPaintSelectors).finally(()=>handle.dispose());
  };
  const selectors=await paint();
  const size=await page.evaluate(()=>({width:innerWidth,height:Math.max(innerHeight,document.documentElement.scrollHeight)}));
  const png=await page.screenshot({fullPage:true,clip:{x:0,y:0,width:size.width,height:Math.min(size.height,imageHeight)},
    mask:[page.locator(mask)],maskColor:'#000',scale:'css',timeout:Math.max(1,deadline-Date.now()),
    style:[mask,...selectors].join(',')+'{transition:none!important;opacity:0!important;outline:none!important}'});
  signal.throwIfAborted();
  // Text that appeared during the capture was not covered.
  if(JSON.stringify(selectors)!==JSON.stringify(await paint()))throw Error('The page changed during the screenshot');
  if(png.length>imageBytes)return {png:await viewport(),cut:true};
  return {png,...(size.height>imageHeight&&{cut:true as const})};
}

/** The same element as the scripts of its own frame see it. The view was read by the page around it. */
export async function inFrame(handle:ElementHandle,frame:Frame):Promise<ElementHandle>{
  const path=await handle.evaluate(start=>{
    const steps:number[]=[];
    for(let node=start as globalThis.Node;node.nodeType!==9;){
      const parent=node.parentNode??(node as ShadowRoot).host;
      // -1 enters a shadow root.
      steps.unshift(node.parentNode?[...node.parentNode.childNodes].indexOf(node as ChildNode):-1);
      node=parent;
    }
    return steps;
  });
  const found=(await frame.evaluateHandle(steps=>steps.reduce<globalThis.Node>((node,step)=>step<0?(node as Element).shadowRoot!:node.childNodes[step],document),path)).asElement();
  if(!found)throw Error('the element of the frame is gone');
  return found as ElementHandle;
}

/** A selector for an element that has left the page, from what it still says of itself. Nothing on the page may match it. */
export async function goneSelector(page:Page|Frame,handle:ElementHandle,secrets:readonly string[]):Promise<string|undefined>{
  const candidates=await handle.evaluate(node=>{
    const el=node as Element,quote=(text:string)=>'"'+text.replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"',tag=el.localName;
    const named=['data-testid','data-test-id','data-test','data-qa','data-cy','name','aria-label'].flatMap(name=>{
      const value=el.getAttribute(name);
      return value&&value.length<=80?[tag+'['+name+'='+quote(value)+']']:[];
    });
    const closed='textarea,[contenteditable]:not([contenteditable=false i]),[data-runtime-ai-redact]';
    const text=el.matches(closed)||el.querySelector(closed)?'':(el.textContent??'').replace(/\s+/g,' ').trim();
    return [...el.id?['#'+CSS.escape(el.id)]:[],...named,...text&&text.length<=60?[tag+':text-is('+quote(text)+')']:[]];
  });
  const clean=redactor(secrets);
  for(const css of candidates)if(!css.includes('${')&&clean(css)===squash(css)&&await page.locator('css='+css).count()===0)return css;
}

/**
 * For an element in the row that the line names by the value of a field: a selector that finds the row by that value,
 * so a later run follows it or fails. Its name alone or its position would act on whoever stands there then.
 * Returns undefined when the value names no row of the element, and null when no selector can follow the value.
 */
export async function heldRowSelector(page:Page|Frame,target:ElementHandle,field:ElementHandle,held:string,
    secrets:readonly string[],silent=false):Promise<{css:string}|null|undefined>{
  const css=await target.evaluate((node,{field,held,silent})=>{
    const el=node as Element,input=((field as HTMLLabelElement).control??field) as HTMLInputElement;
    // The target is the field itself: its own selector stays, whatever it holds. What this run typed names no row.
    if(el===input||(el as HTMLLabelElement).control===input||(input as unknown as Record<symbol,boolean>)[Symbol.for('miniperf.typed')])return;
    let box:Element|null=el;
    while(box&&!box.contains(input))box=box.parentElement;
    if(!box)return;
    const rows='li,tr,[role=row]';
    // The row of the target, or the row of the value, is another one.
    const theirs=el.closest(rows),its=input.closest(rows);
    if(theirs?!theirs.contains(input):its&&!its.contains(el))return;
    const part=(inner:Element)=>[...box!.children].find(child=>child.contains(inner));
    const own=part(el),other=part(input);
    // Both have a field and a target of their own in equal parts: the field stands in another row.
    if(!theirs&&own&&other&&other.querySelector(el.localName)&&own!==other&&own.localName===other.localName&&own.querySelector('input:not([type]),input[type=text i],input[type=search i],input[type=email i],input[type=tel i],input[type=url i]'))return;
    const row=box.closest(rows)??box;
    if(row===document.body||row===document.documentElement)return;
    // A sign-in form is no row. In a row, a field that may be secret names it too, but no lock may say so.
    if(silent)return row.localName==='form'||row.querySelector('input[type=password i]')?undefined:null;
    const value=input.value,at=value.toLowerCase().indexOf(held.toLowerCase());
    // The page shows it with other spaces: no selector finds that value again.
    if(at<0)return null;
    // A selector reads the attribute. A value that only a script holds cannot be found again.
    if(input.getAttribute('value')!==value)return null;
    const quote=(text:string)=>'"'+text.replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';
    // Only what the line names goes into the selector, never the rest of the value.
    const word=value.slice(at,at+held.length),found='input[value'+(word===value?'=':'~=')+quote(word)+']';
    // The whole way from the row, so that a wrapper of equal rows does not match as well.
    const path=(inner:Element,leaf:string)=>{
      const steps=[leaf];
      for(let up=inner.parentElement;up&&up!==row;up=up.parentElement)steps.unshift(up.localName);
      return steps.join(' > ');
    };
    const holder=row.localName+(row.getAttribute('role')==='row'?'[role="row"]':'')+':has(> '+path(input,found)+')';
    if(row===el)return holder;
    const label=el.getAttribute('aria-label'),caption=el.matches('input[type=submit i],input[type=button i],input[type=reset i]')?el.getAttribute('value'):null,text=(el.textContent??'').replace(/\s+/g,' ').trim();
    return holder+' > '+path(el,el.localName+(label?'[aria-label='+quote(label)+']':caption?'[value='+quote(caption)+']':text&&text.length<=60?':text-is('+quote(text)+')':''));
  },{field,held,silent});
  if(typeof css!=='string')return css;
  const locator=page.locator('css='+css);
  return redactor(secrets)(css)===squash(css)&&await locator.count()===1&&
    await locator.evaluate((node,original)=>node===original,target,{timeout:2000}).catch(()=>false)?{css}:null;
}

/** A selector for this exact element that a later run can use. MiniPerf writes it, never the provider. */
export async function targetSelector(page:Page|Frame,target:{handle:ElementHandle;role:string;name:string;context:string},
    secrets:readonly string[]):Promise<{css:string}|{role:string;name:string}|undefined>{
  const clean=redactor(secrets);
  const same=async(locator:ReturnType<Page['locator']>)=>await locator.count()===1&&
    await locator.evaluate((node,original)=>node===original,target.handle,{timeout:2000}).catch(()=>false);
  const within=await page.evaluateHandle(ancestorTest);
  const candidates=await target.handle.evaluate((element,{context,within})=>{
    const el=element as Element;
    const closed='[data-runtime-ai-redact],textarea,[contenteditable]:not([contenteditable=false i])';
    // Text of a field or a hidden region never becomes part of a selector.
    const textOf=(node:Element)=>within(node,closed)||node.querySelector(closed)?'':(node.textContent??'').replace(/\s+/g,' ').trim();
    const quote=(text:string)=>'"'+text.replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';
    const tag=el.localName,first:string[]=[],later:string[]=[];
    if(el.id)first.push('#'+CSS.escape(el.id));
    for(const name of ['name','aria-label','placeholder','for','title','href']){
      const value=el.getAttribute(name);
      if(value&&value.length<=80&&!(name==='href'&&/[?#]/.test(value)))(name==='name'?first:later).push(tag+'['+name+'='+quote(value)+']');
    }
    // A test id is made to be stable: it is kept before the text, which changes with the data.
    for(const name of ['data-testid','data-test-id','data-test','data-qa','data-cy']){
      const value=el.getAttribute(name);
      if(value&&value.length<=80)later.push(tag+'['+name+'='+quote(value)+']');
    }
    const own=textOf(el);
    const self=own&&own.length<=60?tag+':text-is('+quote(own)+')':tag;
    later.push(self);
    // Anchor to the row, card or section by a text that names it.
    for(let box=el.parentElement;box&&box!==document.body;box=box.parentElement){
      const kind=box.localName+(box.id?'#'+CSS.escape(box.id):box.classList.length?'.'+CSS.escape(box.classList[0]):'');
      for(const label of box.querySelectorAll('h1,h2,h3,h4,h5,h6,th,td,legend,strong,b,dt,label,span,p,a,div')){
        const text=textOf(label);
        if(label!==el&&!el.contains(label)&&text.length>1&&text.length<=60&&context.includes(text)){
          later.push(kind+':has-text('+quote(text)+') '+self);
          break;
        }
      }
    }
    const path:string[]=[];
    for(let node:Element|null=el;node;){
      if(node.id){path.unshift('#'+CSS.escape(node.id));break;}
      let index=1;
      for(let prev=node.previousElementSibling;prev;prev=prev.previousElementSibling)if(prev.localName===node.localName)index++;
      path.unshift(node.localName+':nth-of-type('+index+')');
      const parent:Element|null=node.parentElement;
      // A CSS selector crosses a shadow root only as a descendant.
      if(parent){path.unshift('>');node=parent;}else node=(node.getRootNode() as ShadowRoot).host??null;
    }
    return {first,later,path:path.join(' ').replace(/^> /,'')};
  },{context:target.context,within});
  const usable=(css:string)=>!css.includes('${')&&clean(css)===squash(css);
  for(const css of candidates.first.filter(usable))if(await same(page.locator('css='+css)))return {css};
  const {role,name}=target;
  if((role==='button'||role==='link')&&name&&name.length<=80&&clean(name)===name&&
      await same(page.getByRole(role,{name,exact:true})))return {role,name};
  for(const css of [...candidates.later,candidates.path].filter(usable))if(await same(page.locator('css='+css)))return {css};
}
