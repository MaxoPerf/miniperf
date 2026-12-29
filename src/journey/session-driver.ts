// The compile driver for a page that answers by messages (see `PageSession`): the Chrome of a customer, for example.
// It has the methods of `liveDriver`, so the compiler does not see a difference. What a message cannot give (a
// screenshot, the DOM, the messages of the browser, a frame switch by element) answers "not available".
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {redactEvidenceText} from '../evidence.js';
import {foundByWords,stateWait,wordsOf} from './check-lines.js';
import {condition} from './conditions.js';
import type {LiveDriver} from './compile.js';
import {uploadFiles} from './dependencies.js';
import {formMasks} from './form-masks.js';
import {LiveUnsupported,noValueSelector,type LiveEvidence} from './live-compile.js';
import type {FramePath,Locator,PageSession,PageSnapshot,SnapshotElement} from './page-session.js';
import {redactor,redactUrl,secretSegment} from './page-look.js';
import {browserConfiguration,checkStepAction,fields,list,type Fields,type Project} from './project.js';
import {chooseTarget,type QuestionHandler} from './questions.js';
import {runsScript,scriptAccess} from './script-vars.js';
import {assign,createVariables,interpolate,resetNames,resetVariables} from './variables.js';
import {projectBaseURL,withBaseURL} from './yaml-keys.js';
import {inventedField,secretField,secretFits,takesInvented} from './secret-field.js';
import {asksMadeUp} from './form-fixture.js';

type Settings={
  session:PageSession;signal:AbortSignal;checkSource:()=>void;
  trustTools?:boolean;allowGenerated?:boolean;sharePage?:boolean;onQuestion?:QuestionHandler;looking?:boolean;forced?:boolean;
  tunnel?:Record<string,string>;profile?:string;env?:Record<string,string>;secrets?:Record<string,string>;
  mask?:readonly string[];origins?:readonly string[];data?:Readonly<Record<string,string>>;holdScripts?:boolean;
  onMark?:(value:string)=>void;variables?:Readonly<Record<string,string>>;
  onScope?:(scope:Readonly<Record<string,unknown>>)=>void;
  /** The steps of the project are the caller's own saved steps: they add no origin. */
  owned?:boolean;
};
const na=(what:string)=>Error(what+' is not available on this page');
const ID=/^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const cut=(text:string,length:number)=>text.length>length?text.slice(0,length)+'…':text;
const FIELDS=new Set(['textarea','text','email','search','tel','url','number']);
const nameOf=(item:SnapshotElement)=>item.element.accessibleName||item.text;

export function sessionDriver(bundle:Project,options:Settings):LiveDriver{
  const {plans,project,root}=bundle;
  const {session}=options;
  if(plans.length!==1||plans[0].browsers.length!==1)throw Error('Live compilation requires one browser per scenario. Select --browsers.');
  const plan=plans[0];
  const config=browserConfiguration(project,plan.scenario).options,base=projectBaseURL(project.baseURL);
  const unsupported=(why='this kind of step')=>new LiveUnsupported('Compiling on a page that answers by messages does not support '+why+'.');
  if(project.hooks||plan.scenario.hooks||['recording','trace','video','har'].some(key=>key in config))throw unsupported('hooks, recordings or traces');
  if(project.headers||plan.scenario.headers||project.headerRules||plan.scenario.headerRules)throw unsupported('header rules');
  const predicates=new Map<string,ReturnType<typeof condition>>();
  const origins=new Set<string>();
  function allowOrigin(url:string,base?:string){const parsed=URL.parse(url,base);if(parsed&&parsed.origin!=='null')origins.add(parsed.origin);}
  for(const origin of options.origins??[])allowOrigin(origin);
  // "*" lets links lead to any address of http and https. A secret is still typed only on an origin that is named.
  const anywhere=options.origins?.includes('*')===true;
  const namedOrigin=(origin:string)=>origins.has(origin)||anywhere&&/^https?:\/\//.test(origin);
  function checkOrigin(url:string){
    if(url!=='about:blank'&&!namedOrigin(URL.parse(url)?.origin??''))
      throw Error('Live compilation left the origins this scenario names. Add the destination URL to a go step or instruction.');
  }

  function preflight(steps:unknown[],path:string){
    for(const [index,value] of steps.entries()){
      const step=fields(value,'live step'),key=path+'['+index+']';
      if(step.hooks!==undefined||step.headers!==undefined)throw unsupported('hooks or header rules');
      const kind=checkStepAction(step,plan.name);
      if(kind==='transaction'){preflight(list(step.steps,'transaction'),key+'.steps');continue;}
      if(kind==='assert'){
        const assertion=typeof step.assert==='object'&&step.assert&&Object.hasOwn(step.assert,'css')?fields(step.assert,'assert'):undefined;
        if(assertion){if(typeof assertion.css!=='string'||!Object.hasOwn(assertion,'text'))throw Error('Expected CSS selector and text');}
        else predicates.set(key,condition(step.assert));
        continue;
      }
      if(kind==='resetVariables'){resetNames(step.resetVariables);continue;}
      if(kind==='ai'){
        const ai=typeof step.ai==='string'?{}:fields(step.ai,'ai');
        if((ai.mode??step.mode)==='runtime'){
          if(ai.action!=='assert')throw new LiveUnsupported('Live compilation requires --evaluate-runtime to share masked runtime evidence and execute runtime steps.');
        }else if(ai.allow!==undefined||Array.isArray(ai.tools)&&ai.tools.length)throw unsupported('HTTP requests or tools');
        for(const text of [typeof step.ai==='string'?step.ai:ai.instruction,...(Array.isArray(ai.directives)?ai.directives:[])])
          for(const [url] of String(text??'').matchAll(/https?:\/\/[^\s"'`<>)\]]+/g))allowOrigin(url.replace(/[.,;:!?]+$/,''));
        continue;
      }
      if(kind!=='browser')throw unsupported('this kind of step: '+kind);
      if(scriptAccess(step)||uploadFiles(step)||['download','screenshot','switchFrame'].some(k=>step.action===k||Object.hasOwn(step,k)))throw unsupported('scripts, files or frames');
    }
  }
  preflight(plan.steps,'steps');

  const run={id:randomUUID()};
  const vars=createVariables(project,root,{tunnel:options.tunnel,profile:options.profile,env:options.env,secrets:options.secrets,run});
  const scope=vars.user(1,plan.scenario)(1);
  const resolve=(v:unknown)=>interpolate(v,scope);
  const sensitive=[...Object.values(options.tunnel??{}),...Object.values(options.env??{}),...Object.values(options.secrets??{}),...(options.mask??[]),...formMasks(plans)].filter(Boolean);
  function mark(value:unknown,explicit=true){
    vars.mark(value,explicit);
    for(const item of vars.marksIn(value).filter(item=>!sensitive.includes(item))){sensitive.push(item);options.onMark?.(item);}
  }
  for(const [name,value] of Object.entries(options.variables??{}))assign(scope,name,value);
  options.onScope?.(scope);
  for(const [name,value] of Object.entries(options.data??{})){
    const [set,column]=name.split('.');
    ((scope.data as Fields)[set] as Fields)[column]=value;
    if(value)mark(value);
  }
  const local:string[]=[];
  const secrets=()=>[...new Set([...sensitive,...vars.sensitive,...local])].filter(value=>value.length>=3||!!options.mask?.includes(value));
  const shareable=(text:string)=>text.length<=120&&!/[\x00-\x1f]|\$\{|https?:|@|bearer |password|token[:=]/i.test(text)&&
    !sensitive.some(s=>text.includes(s))&&redactEvidenceText(text)===text;
  const moved=()=>Error('Invalid or changed live target. Review the current page.');
  const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);

  /** One snapshot of the page, after its origin was checked. */
  async function look(){
    options.signal.throwIfAborted();
    const snap=await session.snapshot();
    checkOrigin(snap.url);
    return snap;
  }
  const count=async(locator:Locator,frame?:FramePath)=>(await session.count([locator],frame))[0];
  /** An element in a frame is used only when the frame, and every frame around it, is on an origin that the compile may use. */
  function inUsableFrame(snap:PageSnapshot,frame?:FramePath){
    for(let depth=1;depth<=(frame?.length??0);depth++){
      const found=snap.frames?.find(item=>item.frame?.length===depth&&item.frame.every((css,at)=>css===frame![at]));
      const url=found?.url??'';
      if(!found||!url.startsWith('about:')&&!namedOrigin(URL.parse(url)?.origin??''))return false;
    }
    return true;
  }
  const roleTargets=(snap:{elements:SnapshotElement[]})=>snap.elements.filter(item=>!item.frame&&item.visible&&(item.role==='button'||item.role==='link')&&nameOf(item));

  let seen:{snap:PageSnapshot;rows:SnapshotElement[];hidden:boolean}|undefined;
  const doubted=new Set<string>();
  let watched=false;
  let pending:LiveEvidence|undefined;
  let choice:{target:{role:'button'|'link';name:string};id:string;url:string}|undefined;
  let selectedPaths:ReadonlySet<string>|undefined;
  const held=new Set<string>();
  const halt=Symbol('live selector reached');

  async function walk(steps:unknown[],path:string,dispatch:(path:string,step:Fields)=>Promise<void>,target?:string){
    for(const [index,value] of steps.entries()){
      options.signal.throwIfAborted();
      scope.step={};
      const step=fields(value,'live step'),key=path+'['+index+']';
      if(selectedPaths&&!selectedPaths.has(key))throw Error('Live compilation did not reach '+target+' before leaving the selected range.');
      if(checkStepAction(step,plan.name)==='transaction')await walk(list(step.steps,'transaction'),key+'.steps',dispatch,target);
      else await dispatch(key,step);
      if(key===target)throw halt;
    }
  }

  /** The fields of a one-line form that a secret may be typed into: the words of the field decide, as on a live page. */
  function oneLine(item:SnapshotElement|undefined,sentence:string,text:string){
    const field=item?.element.tag==='input'?{hidden:item.element.attributes.type==='password',
      words:[item.element.attributes.name,item.element.attributes.id,item.element.attributes.autocomplete,item.element.attributes.placeholder,item.element.attributes['aria-label'],item.element.accessibleName].join(' ')}:undefined;
    if(!field||!secretFits(field,text,sentence))throw Error(secretField);
  }
  /** The same for a value that the line asked to make up. A field that the page did not list was never looked at. */
  function plain(item:SnapshotElement|undefined){
    const a=item?.element.attributes;
    if(!item||!takesInvented({type:a!.type,autocomplete:a!.autocomplete,words:[item.element.accessibleName,a!['aria-label'],a!.placeholder,a!.title,a!.name,a!.id]}))throw Error(inventedField);
  }
  const hasCss=(item:SnapshotElement,css:string)=>item.element.locators.some(locator=>'css' in locator&&locator.css===css);

  const looks:LiveDriver['looks']={
    hide(values){local.push(...values);},
    async view(maxBytes,hidden){
      const snap=await look();
      seen={snap,rows:snap.elements,hidden:hidden===true};
      const clean=redactor(secrets());
      // A condition, and a line of a branch that does not run now, also see the named elements that are hidden now: they may be shown when it runs.
      const rows=snap.elements.flatMap((item,at)=>(item.visible||hidden&&nameOf(item)&&item.role!=='generic')&&inUsableFrame(snap,item.frame)?[{ref:at+1,item}]:[]);
      const lines=rows.map(({ref,item})=>{
        const off='disabled' in item.element.attributes||item.element.attributes['aria-disabled']==='true';
        const usable=item.visible&&!off&&item.role!=='heading'&&item.role!=='generic'&&item.role!=='text';
        const state=[item.visible?'':'hidden',off?'disabled':'',item.element.attributes.type==='password'?'password':'','checked' in item.element.attributes?'checked':'',
          item.element.attributes.required!==undefined?'required':''].filter(Boolean);
        const options=item.element.options?.length?' options: '+item.element.options.map(option=>cut(clean(option),60)).join(' | '):'';
        const frameIds=item.role==='frame'?[item.element.attributes.id&&'id '+item.element.attributes.id,item.element.attributes.name&&'name '+item.element.attributes.name].filter(Boolean).map(text=>cut(clean(String(text)),80)):[];
        return {usable,text:'['+ref+'] '+(item.frame?'(in a frame) ':'')+(item.element.options?'select':item.role)+' "'+cut(clean(nameOf(item)),usable?80:160)+'"'+(frameIds.length?' ('+frameIds.join(', ')+')':'')+(state.length?' '+state.join(' '):'')+options};
      });
      const view:{url:string;title:string;elements:string[];truncated?:true}={url:redactUrl(snap.url,snap.url,secrets()),title:cut(clean(snap.title),120),elements:[]};
      const kept=new Set<number>();
      let size=Buffer.byteLength(JSON.stringify(view))+32;
      for(const at of lines.map((_,at)=>at).sort((a,b)=>Number(!lines[a].usable)-Number(!lines[b].usable)||a-b)){
        size+=Buffer.byteLength(JSON.stringify(lines[at].text))+1;
        if(size>maxBytes){view.truncated=true;break;}
        kept.add(at);
      }
      if(snap.truncated)view.truncated=true;
      view.elements=lines.filter((_,at)=>kept.has(at)).map(row=>row.text);
      return view;
    },
    async pinned(locators){
      const score=(item:SnapshotElement)=>locators.filter(locator=>{
        const {attributes,locators:own}=item.element;
        if(locator.by==='id')return attributes.id===locator.value;
        if(locator.by==='css')return own.some(found=>'css' in found&&found.css===locator.value)||/^#[\w-]+$/.test(locator.value)&&attributes.id===locator.value.slice(1);
        if(locator.by==='name')return attributes.name===locator.value;
        if(locator.by==='text'||locator.by==='linktext')return nameOf(item)===locator.value;
        return false;
      }).length;
      const rows=(seen?.rows??[]).map((item,at)=>({at,hits:item.visible?score(item):0})).filter(row=>row.hits>0).sort((a,b)=>b.hits-a.hits);
      return rows.length&&(rows.length===1||rows[0].hits>rows[1].hits)?rows[0].at+1:undefined;
    },
    async gone(){return [];},
    async dom(){throw na('The DOM');},
    async image(){
      // The page hides its fields and secrets before it takes the picture. One that cannot take pictures leaves the field out.
      const {screenshot}=await session.snapshot({screenshot:true});
      if(!screenshot)throw na('A screenshot');
      return screenshot;
    },
    frame:undefined as string[]|undefined,
    async disarm(){return 0;},
    async onlyKnown(){},
    async asked(){return [];},
    async target(action,sentence,checking,order){
      looks.frame=undefined;
      if('dialog' in action)return action;
      const [kind,value]=Object.entries(action)[0]??[];
      if(Object.keys(action).length!==1||!value||typeof value!=='object'||Array.isArray(value))return action;
      if(kind==='drag'){
        const {from,to,...more}=value as {from?:unknown;to?:unknown};
        if(!from||!to||Object.keys(more).length)throw Error('drag needs "from" and "to", each with a ref or a css selector');
        const end=async(item:unknown)=>({at:(await looks.target({hover:item} as Fields,sentence,checking)).hover,frame:looks.frame});
        const [source,target]=[await end(from),await end(to)];
        if(JSON.stringify(source.frame)!==JSON.stringify(target.frame))throw Error('both ends of a drag have to be in the same frame');
        return {drag:{source:source.at,target:target.at}};
      }
      if(kind==='upload')throw na('A file upload');
      const {ref,css,role,name,...rest}=value as Fields;
      noValueSelector(css);
      const absent=kind==='wait'&&['notvisible','notpresent','hidden','detached'].includes(String(rest.condition));
      const one=async(locator:Locator,what:string)=>{
        const total=await count(locator);
        if(absent&&!total){
          // A selector that never matched makes a wait that passes at once on every run. The AI has to say it a second time.
          if(order&&foundByWords(what,sentence)&&!doubted.has(sentence+'\n'+what)){
            doubted.add(sentence+'\n'+what);
            throw Error('nothing on the page matches '+what+' now. When the view lists the thing or a part of it, give its "ref". When it went away already, give the same answer again');
          }
          if(order?foundByWords(what,sentence):!checking)return;
          const words=wordsOf(what)?.toLowerCase(),at=words?sentence.toLowerCase().indexOf(words):-1;
          const around=what.replace(/:(?:has-text|text|text-is)\([^()]*\)$/,'');
          if(words&&at>=0&&!/[\p{L}\p{N}]/u.test((sentence[at-1]??' ')+(sentence[at+words.length]??' '))&&
            around&&!/[\s>+~]$/.test(around)&&await count({css:around}))return;
          throw Error('nothing matches '+what+' now, so this proves nothing. '+(order?'Give the "ref" of the element that goes away, or a css with the words of the line':'Leave the check to the run'));
        }
        if(!total&&kind==='wait'&&order&&foundByWords(what,sentence))return;
        if(total!==1)throw Error(what+' matches '+total+' elements, not one');
      };
      const secretTyping=kind==='type'&&String(rest.value).includes('${secret.');
      const invented=kind==='type'&&!String(rest.value).includes('${')&&asksMadeUp.test(sentence);
      if(secretTyping&&anywhere&&!origins.has(URL.parse((await look()).url)?.origin??''))
        throw Error('a secret is only typed on a page of an origin that a line or the caller names, not on any address');
      // The elements of the page now, for the checks that need to know what an element is.
      const rows=async()=>(await look()).elements;
      const {locators}=value as {locators?:{by:string;value:string}[]};
      if(Array.isArray(locators)){
        for(const item of locators){
          noValueSelector(item.value);
          if(!['id','css'].includes(item.by)&&!sentence.includes(item.value))throw Error('a locator by '+item.by+' has to be written in the sentence');
        }
        const named=locators.filter(item=>item.by==='id'||item.by==='css').map(item=>item.by==='id'?'[id="'+item.value+'"]':item.value);
        const counts=await Promise.all(named.map(css=>count({css})));
        if(named.length&&!counts.includes(1))throw Error('no locator matches exactly one element');
        if(secretTyping){
          if(named.length!==locators.length||counts.includes(0))throw Error(secretField);
          const all=await rows();
          for(const css of named)oneLine(all.find(item=>hasCss(item,css)),sentence,String(rest.value));
        }
        if(invented){
          if(named.length!==locators.length)throw Error('a made-up value needs a field that the page shows: name it by ref, id or css');
          const all=await rows();
          for(const css of named)plain(all.find(item=>hasCss(item,css)));
        }
        return action;
      }
      let found:Fields,element:SnapshotElement|undefined;
      if(ref!==undefined){
        element=seen?.rows[Number(ref)-1];
        if(!element||!inUsableFrame(seen!.snap,element.frame))throw Error('['+String(ref)+'] is not in the current view');
        // Only a condition and a branch that does not run now may name what is hidden now.
        if(!element.visible&&!seen!.hidden)throw Error('['+String(ref)+'] is hidden now, so no step acts on it here');
        // What the line waits for went away after the view was read: a wait for that is over, and a run needs the selector it had.
        if(absent){
          const own=element.element.locators.flatMap(locator=>'css' in locator?[locator.css]:[]),now=await Promise.all(own.map(css=>count({css},element!.frame)));
          const css=now.some(Boolean)?undefined:own.find(css=>/^#|\[/.test(css));
          if(css){looks.frame=element.frame;return {wait:{css,...rest,condition:rest.condition,timeout:rest.timeout??'30s',...stateWait(rest.condition,css)}};}
        }
        // A role and name form only fits a click, so other kinds get a CSS selector. Both are meant inside the frame of the element.
        const fit=async(locator:Locator)=>await count(locator,element!.frame)===1;
        const byCss=await (async()=>{for(const locator of element!.element.locators)if('css' in locator&&await fit(locator))return locator;})();
        const byRole=kind==='click'&&!byCss?await (async()=>{for(const locator of element!.element.locators)
          if('role' in locator&&(locator.role==='button'||locator.role==='link')&&await fit(locator))return locator;})():undefined;
        if(byCss)found={css:byCss.css};
        else if(byRole)found={role:byRole.role,name:byRole.name};
        else throw Error('no selector finds only ['+String(ref)+']');
        looks.frame=element.frame;
      }else if(typeof css==='string'){
        await one({css},css);
        found={css};
      }else if(kind==='click'&&(role==='button'||role==='link')&&typeof name==='string'){
        await one({role,name},role+' "'+name+'"');
        found={role,name};
      }else throw Error(String(kind)+' needs a ref or a css selector');
      if(kind==='select'&&element?.element.options){
        const missing=[rest.option].flat().map(String).find(option=>!element!.element.options!.includes(option));
        if(missing!==undefined)throw Error('the list has no option "'+missing+'"');
      }
      const at=async()=>element??(await rows()).find(item=>hasCss(item,String(found.css)));
      if(secretTyping)oneLine(await at(),sentence,String(rest.value));
      if(invented)plain(await at());
      if(kind==='assertValue'){
        const item=await at();
        if(!item||!['input','textarea','select'].includes(item.element.tag)||item.element.attributes.type==='password')
          throw Error('assertValue needs a field that is no password field; use assertText for text of the page');
      }
      const state=kind==='wait'?stateWait(rest.condition,String(found.css)):undefined;
      return {[kind]:{...found,...rest,...(kind==='wait'&&{condition:rest.condition??'visible',timeout:rest.timeout??'30s'}),...state}};
    },
  };

  /** What the provider may know of the page without looking: buttons and links, fields with an id, headings. */
  async function packet():Promise<LiveEvidence>{
    const snap=await look();
    const all=roleTargets(snap).map(item=>({role:item.role as 'button'|'link',name:nameOf(item)})).filter(item=>shareable(item.name));
    const targets=all.filter(item=>all.filter(other=>same(item,other)).length===1);
    const forms:LiveEvidence['forms']=[];
    for(const item of snap.elements){
      const {tag,attributes}=item.element,id=attributes.id??'';
      const type=tag==='textarea'?'textarea':(attributes.type??'text').toLowerCase();
      if(!['input','textarea'].includes(tag)||!FIELDS.has(type)||!ID.test(id)||!item.visible)continue;
      const label=item.element.accessibleName.replace(/\s+/g,' ').trim();
      if(shareable(id)&&shareable(label)&&await count({css:'#'+id})===1)forms.push({css:'#'+id,type,label});
    }
    const headings:LiveEvidence['headings']=[];
    for(const item of snap.elements){
      const tag=item.element.tag,id=item.element.attributes.id??'';
      if(!item.visible||tag!=='h1'&&tag!=='h2')continue;
      if(ID.test(id)&&shareable(id)&&await count({css:'#'+id})===1)headings.push({css:'#'+id});
      else if(await count({css:tag})===1)headings.push({css:tag});
    }
    const url=new URL(snap.url);
    return {url:url.origin+url.pathname.split('/').map(part=>secretSegment(part,secrets())?':redacted':part).join('/'),targets,forms,headings};
  }

  async function send(step:Fields,timeoutMs:number){
    const result=await session.execute(step,{timeoutMs});
    if(!result.ok)throw Error(result.error);
    return result.value;
  }

  return {
    looks,
    async awaitControl(words){
      // A control may render after the page settled. The page is asked again until one with a word of the name shows, for at most 10 seconds.
      const until=Date.now()+10_000;
      while(Date.now()<until){
        options.signal.throwIfAborted();
        const snap=await session.snapshot();
        if(snap.elements.some(item=>item.visible&&words.some(word=>new RegExp('\\b'+word+'\\b').test((item.text+' '+(item.element.accessibleName??'')).toLowerCase()))))return;
        await delay(250,undefined,{signal:options.signal});
      }
    },
    forced:!!options.forced,
    async forget(){pending=undefined;},
    declared:()=>Object.keys(options.variables??{}),
    async traverse(dispatch,target,range){
      selectedPaths=range;
      try{await walk(plan.steps,'steps',dispatch,target);}
      catch(error){if(error===halt)return;throw error;}
      if(target)throw Error('Live compilation did not reach '+target+'. Check loop bounds and branch conditions.');
    },
    async resolveClick(instruction,path){
      const match=/^click (?:the )?(.+)$/i.exec(instruction);
      if(!match)return;
      const name=match[1].replace(/^"(.+)"$/,'$1');
      const snap=await look();
      const matches=roleTargets(snap).filter(item=>nameOf(item)===name&&shareable(name));
      if(matches.length===1)return {actions:[{click:{role:matches[0].role,name}}]};
      if(matches.length<2)return;
      const ambiguous=()=>Error('Ambiguous live target. Supply an explicit selector or use --ask with uniquely identified controls.');
      if(!options.onQuestion||matches.length>10){if(options.looking)return;throw ambiguous();}
      const choices:{id:string;role:'button'|'link'}[]=[];
      for(const item of matches){
        const id=item.element.attributes.id??'';
        if(!ID.test(id)||sensitive.some(s=>id.includes(s))||await count({css:'#'+id})!==1){if(options.looking)return;throw ambiguous();}
        choices.push({id,role:item.role as 'button'|'link'});
      }
      const answer=await chooseTarget(path,choices,options.onQuestion,options.signal);
      const role=choices.find(item=>item.id===answer.optionId)!.role;
      choice={target:{role,name},id:answer.optionId,url:snap.url};
      return {actions:[{click:{role,name}}],answer};
    },
    async evidence(done){
      if(options.sharePage===false||!options.allowGenerated)
        throw Error('Review page sharing and generated actions before enabling --allow-generated, without --no-share-page.');
      pending=await packet();
      return structuredClone({...pending,...(done&&{done})});
    },
    async execute(step,path,generated=false,_suggest=false,guarded=generated){
      if(generated&&!options.allowGenerated)throw Error('Review cached generated actions before enabling --allow-generated.');
      if(generated&&base!==undefined)step=withBaseURL([step],base,config.baseURL)[0] as Fields;
      const kind=checkStepAction(step,plan.name);
      if(kind==='ai')throw Error('Unexpected live runtime step');
      if(kind==='assert'){
        const predicate=predicates.get(path);
        if(predicate){if(!predicate(scope))throw Error(path+': assertion failed');}
        else{const {css,text}=fields(resolve(step.assert),'assert');await send({assertText:{css,expected:text}},10_000);}
        return;
      }
      if(kind==='resetVariables'){resetVariables(scope,step.resetVariables);return;}
      if(kind!=='browser')throw unsupported();
      // A script is never run over messages, whatever the caller says of scripts. The rest of its line is not run either.
      if(generated&&options.holdScripts!==undefined&&(held.has(path)||runsScript(step))){held.add(path);return;}
      const {id,label,hooks,headers:_,save,sensitive:marked,directives,instructions,...action}=step;
      if(!generated){
        for(const named of [action.go,action.openWindow])if(typeof named==='string'){
          const url=String(resolve(named)),relative=typeof config.baseURL==='string'?config.baseURL:undefined;
          if(!options.owned)allowOrigin(url,relative);
          else{
            const parsed=URL.parse(url,(await session.snapshot()).url||relative);
            if(parsed&&parsed.origin!=='null'&&!namedOrigin(parsed.origin))
              throw Error('Live compilation left the origins this scenario names. Add the destination URL to the origins of the call.');
          }
        }
      }
      const checked=guarded||!!options.owned;
      watched||=checked;
      if(checked)checkOrigin((await session.snapshot()).url);
      let resolved:Fields;
      if(choice){
        // The person named one of equal buttons. It is used only while the page is the one that was shown.
        const {target,id:elementId,url}=choice;
        const snap=await look();
        const click=action.click as Fields|undefined;
        if(snap.url!==url||!click||click.role!==target.role||click.name!==target.name||click.elementId!==elementId&&click.elementId!==undefined||await count({css:'#'+elementId})!==1)throw moved();
        choice=undefined;
        resolved={click:{css:'#'+elementId}};
      }else{
        if(pending&&generated){
          const before=pending;
          pending=undefined;
          if(!same(await packet(),before))throw moved();
        }else pending=undefined;
        const access=scriptAccess(action);
        if(access&&(!options.trustTools||generated))throw unsupported('scripts');
        if(uploadFiles(action))throw na('A file upload');
        resolved=fields(resolve(action),'live browser action');
        const click=resolved.click as Fields|undefined;
        if(click&&typeof click.elementId==='string'){
          if(!ID.test(click.elementId)||await count({css:'#'+click.elementId})!==1)throw moved();
          resolved={...resolved,click:{css:'#'+click.elementId}};
        }
      }
      options.checkSource();
      options.signal.throwIfAborted();
      const result=await send(resolved,'wait' in resolved||'go' in resolved?30_000:10_000);
      if(marked===true)mark(result);
      // A value read from a cookie or from storage may be a token that the page shows. It is hidden from now on.
      else if(['storeCookie','storeStorage'].some(kind=>action.action===kind||Object.hasOwn(action,kind))&&typeof result==='string')mark(result,false);
      if(typeof save==='string')assign(scope,save,result);
      if(checked)checkOrigin((await session.snapshot()).url);
    },
    // A page that leaves after the last step is found before the lock is written, as on a page of this process.
    async finish(){if(watched){await delay(1500,undefined,{signal:options.signal});checkOrigin((await session.snapshot()).url);}},
    async close(){},
  };
}
