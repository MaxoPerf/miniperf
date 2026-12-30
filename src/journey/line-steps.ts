// Steps that a line compiles to besides the ones of the page look: pointer kinds, scrolling, windows, variables, output and checks of the
// page as a whole. A model only names a parameter. The scripts below are written here, from fixed templates, with every value escaped,
// so a script that this file wrote is no text of a model and needs no review (`ownScript` tells them apart from any other script).
import {reservedVariable} from './variables.js';
type Fields=Record<string,unknown>;
type Row=Fields;

const literal=(text:string)=>JSON.stringify(text).replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
const WORD=/^[A-Za-z_]\w{0,63}$/;
const JSON_TEXT='("(?:[^"\\\\]|\\\\.)*")';
// Text that holds ${NAME} is code that reads vars.NAME (a value is never written into a script): "a" + vars.NAME + "b".
const TEXT_CODE=String.raw`("(?:[^"\\]|\\.)*"(?: \+ vars\.[A-Za-z_]\w* \+ "(?:[^"\\]|\\.)*")*)`;
const TOKENS=/"(?:[^"\\]|\\.)*"|vars\.([A-Za-z_]\w*)/g;
const REF=/\$\$\{|\$\{([^{}]*)\}/g;
const decode=(text:string)=>{try{const value=JSON.parse(text);return typeof value==='string'?value:undefined;}catch{return undefined;}};
const amount=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=100000&&value!==0?value:undefined;
const selectorText=(css:unknown)=>{
  if(typeof css!=='string'||!css.trim()||css.length>300||/[\u0000-\u001f]/.test(css))throw Error('css is one selector of at most 300 characters');
  return css;
};

// --- scripts ---------------------------------------------------------------------------------------------------------------------

/** Every script that this file can write, as a pattern for its code and the function that writes it back. A code is ours only when the
 *  function writes exactly the same text from what the pattern read: nothing else goes through, whatever it looks like. */
// The page knows only plain CSS. A selector of the engine that ends in the words of an element, such as h2:text-is("Reviews"), is written as a
// search by those words; any other selector that only the engine reads is refused, so that the model names the element in another way.
const engineOnly=/:(?:text|text-is|text-matches|has-text|visible|nth-match|near|left-of|right-of|above|below)(?![\w-])|>>|^\s*(?:text|xpath|css|role|id|internal:[\w-]+)=/i;
const unquoted=(css:string)=>css.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g,'""');
const plainCss=(css:string)=>{
  if(engineOnly.test(unquoted(css)))throw Error('this needs a plain css selector, such as "h1", "#total" or ".cart .total", without :has-text, :text, :visible or >>');
  return css;
};
const byWords=/^(.*?):(text-is|has-text)\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\s*\)$/;
const withWords=(css:string,exact:boolean,words:string)=>'Array.from(document.querySelectorAll('+literal(css)+')).find((el) => el.textContent.replace(/\\s+/g, " ").trim()'+
  (exact?' === '+literal(words):'.toLowerCase().includes('+literal(words)+')')+')';
function element(css:string){
  const [,base,how,double,single]=byWords.exec(css)??[];
  if(how===undefined||unquoted(base).includes(','))return 'document.querySelector('+literal(plainCss(css))+')';
  const words=(double??single).replace(/\\(.)/g,'$1').replace(/\s+/g,' ').trim();
  return withWords(plainCss(/(?:^|[\s>+~])$/.test(base)?base+'*':base),how==='text-is',how==='text-is'?words:words.toLowerCase());
}
const ELEMENT=String.raw`(?:document\.querySelector\(${JSON_TEXT}\)|Array\.from\(document\.querySelectorAll\(${JSON_TEXT}\)\)\.find\(\(el\) => el\.textContent\.replace\(/\\s\+/g, " "\)\.trim\(\)(?: === ${JSON_TEXT}|\.toLowerCase\(\)\.includes\(${JSON_TEXT}\))\))`;
const written=(m:RegExpExecArray)=>m[1]!==undefined?element(decode(m[1])!):withWords(plainCss(decode(m[2])!),m[3]!==undefined,decode(m[3]??m[4])!);
type Template={re:RegExp;make:(match:RegExpExecArray)=>string|undefined};
const number=String.raw`(-?\d+(?:\.\d+)?)`;
// The text of one element: it starts with, ends with or matches a pattern.
const textEnds=new RegExp(String.raw`^document\.querySelector\(${JSON_TEXT}\)\.innerText\.trim\(\)\.(startsWith|endsWith)\(${TEXT_CODE}\)$`);
const textMatches=new RegExp(String.raw`^new RegExp\(${TEXT_CODE}\)\.test\(document\.querySelector\(${JSON_TEXT}\)\.innerText\.trim\(\)\)$`);
type TextHow='startsWith'|'endsWith'|'matches';
function textCheck(css:string|undefined,how:TextHow,text:string|undefined){
  if(css===undefined||!css.trim()||css.length>300||/[\u0000-\u001f]|\$\{/.test(css)||!text||text.length>2048)return;
  const read='document.querySelector('+literal(plainCss(css))+').innerText.trim()';
  if(how!=='matches')return read+'.'+how+'('+textCode(text)+')';
  try{new RegExp(text);}catch{return;}
  return 'new RegExp('+textCode(text)+').test('+read+')';
}
const scripts:Template[]=[
  {re:/^window\.scrollTo\(0, 0\);$/,make:()=>scrollWindow({to:'top'})},
  {re:/^window\.scrollTo\(0, document\.documentElement\.scrollHeight\);$/,make:()=>scrollWindow({to:'bottom'})},
  {re:/^window\.scrollTo\(0, window\.scrollY\);$/,make:()=>scrollWindow({to:'left'})},
  {re:/^window\.scrollTo\(document\.documentElement\.scrollWidth, window\.scrollY\);$/,make:()=>scrollWindow({to:'right'})},
  {re:new RegExp(String.raw`^window\.scrollBy\(0, window\.innerHeight \* ${number}\);$`),make:m=>scrollWindow({pages:Number(m[1])})},
  {re:new RegExp(String.raw`^window\.scrollBy\(window\.innerWidth \* ${number}, 0\);$`),make:m=>scrollWindow({pages:Number(m[1]),axis:'x'})},
  {re:new RegExp(String.raw`^window\.scrollBy\(0, ${number}\);$`),make:m=>scrollWindow({pixels:Number(m[1])})},
  {re:new RegExp(String.raw`^window\.scrollBy\(${number}, 0\);$`),make:m=>scrollWindow({pixels:Number(m[1]),axis:'x'})},
  {re:new RegExp('^'+ELEMENT+String.raw`\.scrollIntoView\(\{block: "center"\}\);$`),make:m=>scrollTo(written(m))},
  {re:new RegExp(String.raw`^\{const el = `+ELEMENT+String.raw`; el\.scrollTop = (0|el\.scrollHeight);\}$`),make:m=>scrollTo(written(m),m[5]==='0'?'top':'bottom')},
  {re:/^history\.back\(\);$/,make:()=>'history.back();'},
  {re:/^history\.forward\(\);$/,make:()=>'history.forward();'},
  {re:/^location\.reload\(\);$/,make:()=>'location.reload();'},
  // What the address has to say, and how many elements there are.
  {re:new RegExp(String.raw`^location\.href\.(includes|startsWith)\(${TEXT_CODE}\)$`),make:m=>address({[m[1]]:decodeText(m[2])})},
  {re:new RegExp(String.raw`^!location\.href\.includes\(${TEXT_CODE}\)$`),make:m=>address({excludes:decodeText(m[1])})},
  {re:new RegExp(String.raw`^location\.href === ${TEXT_CODE}$`),make:m=>address({equals:decodeText(m[1])})},
  {re:new RegExp(String.raw`^new RegExp\(${TEXT_CODE}\)\.test\(location\.href\)$`),make:m=>address({matches:decodeText(m[1])})},
  // What the browser says about itself.
  {re:new RegExp(String.raw`^navigator\.userAgent\.includes\(${TEXT_CODE}\)$`),make:m=>agent(decodeText(m[1]))},
  {re:new RegExp(String.raw`^!navigator\.userAgent\.includes\(${TEXT_CODE}\)$`),make:m=>agent(decodeText(m[1]),true)},
  {re:new RegExp(String.raw`^navigator\.userAgent\.includes\("Chrome/"\) && !navigator\.userAgent\.includes\("Edg/"\)$`),make:()=>chrome},
  {re:/^window\.scrollY > 0$/,make:()=>'window.scrollY > 0'},
  {re:/^window\.scrollY === 0$/,make:()=>'window.scrollY === 0'},
  {re:/^Math\.ceil\(window\.scrollY \+ window\.innerHeight\) >= document\.documentElement\.scrollHeight - 1$/,make:()=>scrolledTo.bottom},
  {re:new RegExp(String.raw`^document\.querySelectorAll\(${TEXT_CODE}\)\.length$`),make:m=>count(decodeText(m[1]))},
  {re:new RegExp(String.raw`^document\.querySelectorAll\(${TEXT_CODE}\)\.length === (\d+)$`),make:m=>count(decodeText(m[1]),Number(m[2]))},
  {re:textEnds,make:m=>textCheck(decode(m[1]),m[2] as TextHow,decodeText(m[3]))},
  {re:textMatches,make:m=>textCheck(decode(m[2]),'matches',decodeText(m[1]))},
];
/** The element, the way and the text of a check of an element's text that this file wrote, or undefined. */
export function readTextCheck(action:object):{css:string;how:TextHow;text:string}|undefined{
  const body=(action as {assertEval?:{expression?:unknown;vars?:object}}).assertEval;
  const code=body?.expression;
  if(typeof code!=='string'||!ownScript(action))return;
  const ends=textEnds.exec(code),matches=textMatches.exec(code);
  const [css,how,text]=ends?[decode(ends[1]),ends[2] as TextHow,decodeText(ends[3])]:matches?[decode(matches[2]),'matches' as TextHow,decodeText(matches[1])]:[];
  return css!==undefined&&text!==undefined&&how!==undefined?{css,how,text}:undefined;
}

/** Where the window has to be, as a check on the page. */
const scrolledTo={down:'window.scrollY > 0',top:'window.scrollY === 0',
  bottom:'Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1'};
function scrollWindow(how:{to?:'top'|'bottom'|'left'|'right';pages?:number;pixels?:number;axis?:'x'}){
  if(how.to==='top')return 'window.scrollTo(0, 0);';
  if(how.to==='bottom')return 'window.scrollTo(0, document.documentElement.scrollHeight);';
  if(how.to==='left')return 'window.scrollTo(0, window.scrollY);';
  if(how.to==='right')return 'window.scrollTo(document.documentElement.scrollWidth, window.scrollY);';
  const pages=how.pages!==undefined?amount(how.pages):undefined,pixels=how.pixels!==undefined?amount(how.pixels):undefined;
  if(pages!==undefined)return how.axis==='x'?'window.scrollBy(window.innerWidth * '+pages+', 0);':'window.scrollBy(0, window.innerHeight * '+pages+');';
  if(pixels!==undefined)return how.axis==='x'?'window.scrollBy('+pixels+', 0);':'window.scrollBy(0, '+pixels+');';
}
function scrollElement(css:string|undefined,to?:'top'|'bottom'){
  if(css===undefined||!css.trim()||css.length>300||/[\u0000-\u001f]|\$\{/.test(css))return;
  return scrollTo(element(css),to);
}
const scrollTo=(found:string,to?:'top'|'bottom')=>to?'{const el = '+found+'; el.scrollTop = '+(to==='top'?'0':'el.scrollHeight')+';}':found+'.scrollIntoView({block: "center"});';
/** The code of a text: a string, or, when the text holds ${NAME}, the reads of those variables joined to its strings. */
function textCode(text:string){
  const strings=[''],names:string[]=[];
  let last=0;
  for(const m of text.matchAll(REF)){
    if(m[1]===undefined)continue;
    if(!WORD.test(m[1])||reservedVariable(m[1])||['user','shared','scenario','iteration','step','flow'].includes(m[1]))
      throw Error('a check of the page cannot read ${'+m[1]+'}: store it in a variable first');
    strings[strings.length-1]+=text.slice(last,m.index);
    last=m.index+m[0].length;
    names.push(m[1]);strings.push('');
  }
  strings[strings.length-1]+=text.slice(last);
  // $${ stays in a string: the run turns it into the text ${ when it reads the step.
  return strings.map((part,i)=>(i?' + vars.'+names[i-1]+' + ':'')+literal(part)).join('');
}
function decodeText(code:string){
  const text=[...code.matchAll(TOKENS)].map(m=>m[1]!==undefined?'${'+m[1]+'}':decode(m[0]));
  return text.includes(undefined)?undefined:text.join('');
}
/** The variables that a script of this file reads. */
export const readsOf=(code:string)=>[...new Set([...code.matchAll(TOKENS)].flatMap(m=>m[1]?[m[1]]:[]))];
/** The body of a check or a read of the page: its code and the variables it reads. */
export const evalBody=(expression:string):{expression:string;vars?:{read:string[]}}=>{const read=readsOf(expression);return read.length?{expression,vars:{read}}:{expression};};
function address(how:{includes?:string;excludes?:string;startsWith?:string;equals?:string;matches?:string}){
  const [kind,text]=Object.entries(how).find(([,value])=>typeof value==='string'&&value.length>0&&value.length<=2048)??[];
  if(kind===undefined||typeof text!=='string')return;
  if(kind==='matches'){try{new RegExp(text);}catch{return;}return 'new RegExp('+textCode(text)+').test(location.href)';}
  if(kind==='excludes')return '!location.href.includes('+textCode(text)+')';
  return kind==='equals'?'location.href === '+textCode(text):'location.href.'+kind+'('+textCode(text)+')';
}
const chrome='navigator.userAgent.includes("Chrome/") && !navigator.userAgent.includes("Edg/")';
function agent(text:string|undefined,not=false){
  if(text===undefined||!text.trim()||text.length>200||/[\u0000-\u001f]/.test(text))return;
  return (not?'!':'')+'navigator.userAgent.includes('+textCode(text)+')';
}
function count(css:string|undefined,expected?:number){
  if(css===undefined||!css.trim()||css.length>300||/[\u0000-\u001f]/.test(css))return;
  const read='document.querySelectorAll('+textCode(plainCss(css))+').length';
  return expected===undefined?read:Number.isSafeInteger(expected)&&expected>=0?read+' === '+expected:undefined;
}
/** Whether a code is exactly one that this file writes. */
export function ownCode(code:unknown){
  return typeof code==='string'&&scripts.some(({re,make})=>{
    const match=re.exec(code);
    try{return !!match&&make(match)===code;}catch{return false;}
  });
}
/** Whether such a script may run without trust. A ${NAME} in its text becomes part of the code when the step is read, so the text that was checked
 *  is not the text that runs. A check of this file reads a variable as vars.NAME instead. */
export const harmlessScript=(step:object)=>ownScript(step)&&!JSON.stringify(step).includes('${');
/** Whether a step is a script that this file wrote. */
export function ownScript(step:object){
  const {scriptEval,assertEval,storeEval}=step as Record<string,{code?:unknown;expression?:unknown;vars?:object}|undefined>;
  if(scriptEval)return ownCode(scriptEval.code)&&Object.keys(scriptEval.vars??{}).length===0;
  const body=assertEval??storeEval;
  return !!body&&ownCode(body.expression)&&Object.keys(body).every(key=>key==='expression'||key==='vars')&&JSON.stringify(body.vars)===JSON.stringify(evalBody(body.expression as string).vars);
}
const script=(code:string|undefined):Row=>{
  if(code===undefined)throw Error('this scroll needs a number of pages or pixels, or one of to: top, bottom, left, right');
  return {scriptEval:{vars:{},code}};
};

// --- what a model may answer -----------------------------------------------------------------------------------------------------

const elementKinds=['checkText','doubleClick','contextClick','mouseDown','mouseUp','mouseOut','submit','editContent','storeText','storeValue','storeAttribute'] as const;
const pageKinds=['pause','scroll','back','forward','refresh','openWindow','switchWindow','closeWindow','resizeWindow','maximizeWindow','screenshot','echo','storeTitle',
  'storeString','storeUrl','storeStorage','storeCookie','setCookie','clearCookies','resetVariables','switchFrame','assertTitle','assertPage','assertUrl','storeCount','assertCount','assertScroll'] as const;
/** The kinds that need a place on the page (a ref or a css), and the ones that do not. */
export const ownKinds:readonly string[]=[...elementKinds,...pageKinds];
/** Kinds that change the page or send something to it. A line that only checks never does these. */
export const ownActing=['doubleClick','contextClick','mouseDown','mouseUp','submit','editContent','scriptEval','openWindow','switchWindow','closeWindow',
  'resizeWindow','maximizeWindow','setCookie','clearCookies','switchFrame'] as const;

const said=(instruction:string,text:string,fold=false)=>fold?instruction.toLowerCase().includes(text.toLowerCase()):instruction.includes(text);
const need=(instruction:string,text:unknown,what:string,fold=false)=>{
  if(typeof text!=='string'||!text||text.length>8192)throw Error(what+' is text');
  if(!said(instruction,text,fold)&&!said(instruction,text.replace(/\s+/g,' ').trim(),fold))throw Error(what+' has to be written in the instruction: '+JSON.stringify(text.slice(0,80)));
  return text;
};
const named=(instruction:string,name:unknown)=>{
  const text=typeof name==='string'?name.replace(/^@/,'').replace(/^\$\{(.*)\}$/,'$1'):'';
  if(!WORD.test(text))throw Error('"as" is the plain name of a variable, such as ORDER');
  if(!instruction.includes(text))throw Error('the name of the variable has to be written in the instruction: '+text);
  return text;
};
const map=(value:unknown):Fields=>value&&typeof value==='object'&&!Array.isArray(value)?value as Fields:{};
const https=(url:string)=>/^[a-z][a-z0-9+.-]*:/i.test(url)?url:'https://'+url;
/** A web address written in the line, with https when the line gives no scheme. */
export function writtenAddress(instruction:string,url:unknown){
  if(typeof url!=='string'||!url)throw Error('the address has to be written in the instruction');
  const full=https(url);
  const ok=instruction.includes(url)||instruction.includes(full)||(/^https:\/\//.test(full)&&instruction.includes(full.slice(8)));
  if(!ok||!/^https?:\/\/[^\s/?#@]+(?:[/?#]\S*)?$/.test(full)||!URL.canParse(full))throw Error('the address has to be written in the instruction: '+url.slice(0,100));
  return full;
}
const windowNumber=(value:unknown)=>{
  if(value===true||value===undefined)return undefined;
  const at=typeof value==='string'?Number(value):value;
  if(!Number.isInteger(at)||(at as number)<1||(at as number)>50)throw Error('a window is a number from 1 (the first window)');
  return String((at as number)-1);
};

/** The step for one answer of the model that is not a plain click, type or check of an element. `target` turns a ref into a selector. */
export async function ownStep(raw:Fields,instruction:string,target:(action:Fields)=>Promise<Fields>):Promise<Row|undefined>{
  const keys=Object.keys(raw);
  if(keys.length!==1||!ownKinds.includes(keys[0]))return;
  const kind=keys[0],value=raw[kind],body=map(value);
  const aim=async(name:string,rest:Fields)=>{
    const [,found]=Object.entries(await target({[name]:rest}))[0]??[];
    const {css}=map(found);
    if(typeof css!=='string')throw Error(kind+' needs an element: give "ref" or "css"');
    return css;
  };
  switch(kind){
    case 'doubleClick':case 'contextClick':case 'mouseDown':case 'mouseUp':case 'mouseOut':case 'submit':
      return {[kind]:{css:await aim('hover',body)}};
    case 'editContent':{
      const {value:text,...place}=body;
      if(typeof text!=='string'||!text)throw Error('editContent needs the "value" to write');
      return {editContent:{css:await aim('hover',place),value:text}};
    }
    case 'checkText':{
      // What an element says starts with, ends with or matches words of the line.
      const {startsWith,endsWith,matches,...place}=body;
      const given=Object.entries({startsWith,endsWith,matches}).filter(([,text])=>text!==undefined);
      if(given.length!==1)throw Error('checkText is one of startsWith, endsWith, matches, with text of the line');
      const [how,text]=given[0];
      const words=variableText(instruction,text,'the text');
      if(how==='matches'){try{new RegExp(words);}catch{throw Error('the text is no regular expression');}}
      const code=textCheck(await aim('hover',place),how as TextHow,words);
      if(code===undefined)throw Error('this text check is not valid');
      return {assertEval:evalBody(code)};
    }
    case 'storeText':case 'storeValue':{
      const {as,...place}=body;
      return {[kind]:{css:await aim('hover',place)},save:named(instruction,as)};
    }
    case 'storeAttribute':{
      const {as,attribute,...place}=body;
      if(typeof attribute!=='string'||!/^[A-Za-z_:][\w:.-]{0,63}$/.test(attribute))throw Error('storeAttribute needs the name of the "attribute"');
      return {storeAttribute:{css:await aim('hover',place),attribute},save:named(instruction,as)};
    }
    case 'pause':{
      const time=typeof value==='string'?pauseTime(value):undefined;
      if(!time)throw Error('pause is a time such as "5s" or "500ms"');
      return {pauseFor:time};
    }
    case 'scroll':{
      const {ref,css,to,pages,pixels,axis}=body;
      if(ref!==undefined||css!==undefined){
        const place=await aim('hover',ref!==undefined?{ref}:{css});
        if(to===undefined)return script(scrollElement(place));
        if(to!=='top'&&to!=='bottom')throw Error('an element scrolls to "top" or "bottom"');
        return script(scrollElement(place,to));
      }
      if(to!==undefined){
        if(!['top','bottom','left','right'].includes(String(to)))throw Error('scroll "to" is top, bottom, left or right');
        return script(scrollWindow({to:to as 'top'}));
      }
      if(axis!==undefined&&axis!=='x'&&axis!=='y')throw Error('"axis" is "x" for sideways, else leave it out');
      if(pages!==undefined)return script(scrollWindow({pages:pages as number,...(axis==='x'&&{axis:'x'})}));
      return script(scrollWindow({pixels:pixels as number,...(axis==='x'&&{axis:'x'})}));
    }
    case 'back':return script('history.back();');
    case 'forward':return script('history.forward();');
    case 'refresh':return script('location.reload();');
    case 'openWindow':return {openWindow:{target:writtenAddress(instruction,value)}};
    case 'switchWindow':{
      const target_=windowNumber(value);
      if(target_===undefined)throw Error('switchWindow is the number of the window, from 1');
      return {switchWindow:{target:target_}};
    }
    case 'closeWindow':{
      const target_=windowNumber(value);
      return target_===undefined?{closeWindow:true}:{closeWindow:{target:target_}};
    }
    case 'resizeWindow':{
      const {width,height}=body;
      if(!Number.isInteger(width)||!Number.isInteger(height)||(width as number)<100||(height as number)<100||(width as number)>10000||(height as number)>10000)
        throw Error('resizeWindow needs "width" and "height" in pixels');
      return {resizeWindow:{width,height}};
    }
    case 'switchFrame':{
      // Back to the page, a frame by the element that the view lists, by its name or by its place on the page (from 0).
      if(value==='default'||value==='page')return {switchFrame:'default'};
      const {name,index,...place}=body;
      if(name!==undefined)return {switchFrame:{target:'name='+need(instruction,name,'the name of the frame')}};
      if(index!==undefined){
        if(!Number.isInteger(index)||(index as number)<0||(index as number)>50)throw Error('the index of a frame is a number from 0');
        if(!/(?:^|\W)(?:index|number|no\.?|#)?\s*=?\s*(?:\d+|zero|first|second|third|fourth|fifth|sixth)(?!\p{L})/iu.test(instruction))throw Error('the place of the frame has to be written in the instruction');
        return {switchFrame:{target:'index='+index}};
      }
      return {switchFrame:{css:await aim('hover',place)}};
    }
    case 'maximizeWindow':return {maximizeWindow:true};
    case 'screenshot':return {screenshot:true};
    case 'echo':return {echoString:{text:echoText(instruction,value)}};
    case 'storeTitle':return {storeTitle:true,save:named(instruction,body.as)};
    case 'storeString':{
      const text=body.value;
      if(typeof text!=='string')throw Error('storeString needs the "value"');
      return {storeString:{value:variableText(instruction,text)},save:named(instruction,body.as)};
    }
    case 'storeUrl':{
      const {as,param}=body;
      if(param!==undefined&&(typeof param!=='string'||!param||!instruction.includes(param)))throw Error('the query parameter has to be written in the instruction');
      return {storeUrl:param===undefined?true:{queryParam:param},save:named(instruction,as)};
    }
    case 'storeStorage':{
      const {area,key,as}=body;
      if(area!=='local'&&area!=='session')throw Error('storeStorage "area" is local or session');
      return {storeStorage:{area,key:need(instruction,key,'the key')},save:named(instruction,as)};
    }
    case 'storeCookie':return {storeCookie:need(instruction,body.cookie,'the cookie'),save:named(instruction,body.as)};
    case 'setCookie':return {setCookie:{cookie:need(instruction,body.cookie,'the cookie'),value:variableText(instruction,body.value)}};
    case 'clearCookies':return {clearCookies:true};
    case 'resetVariables':{
      const list=Array.isArray(value)?value:[];
      if(!list.length||list.length>32)throw Error('resetVariables is the list of variable names that the line names');
      return {resetVariables:list.map(item=>named(instruction,item))};
    }
    case 'assertTitle':return {assertTitle:{expected:variableText(instruction,body.expected,'the expected title')}};
    case 'assertPage':{
      const {text,match,ignoreCase,negate}=body;
      if(match!==undefined&&match!=='contains'&&match!=='regex')throw Error('"match" is contains or regex');
      const words=variableText(instruction,text,'the text',ignoreCase===true);
      if(match==='regex'){try{new RegExp(words);}catch{throw Error('the text is no regular expression');}}
      return {assertPageContains:{text:words,...(match==='regex'&&{match}),...(ignoreCase===true&&{ignoreCase:true}),...(negate===true&&{negate:true})}};
    }
    case 'assertUrl':{
      const [how,text]=Object.entries(body).find(([name])=>['contains','notContains','startsWith','equals','matches'].includes(name))??[];
      if(how===undefined||Object.keys(body).length!==1)throw Error('assertUrl is one of contains, notContains, startsWith, equals, matches, with text of the line');
      const words=need(instruction,text,'the text of the address');
      const code=address({[how==='contains'?'includes':how==='notContains'?'excludes':how]:words});
      if(code===undefined)throw Error('this address check is not valid');
      return {assertEval:evalBody(code)};
    }
    case 'assertScroll':
      if(value!=='down'&&value!=='top'&&value!=='bottom')throw Error('assertScroll is "down" (the page has scrolled), "top" or "bottom"');
      return {assertEval:{expression:scrolledTo[value]}};
    case 'storeCount':{
      const code=count(selectorText(body.css));
      if(code===undefined)throw Error('storeCount needs "css"');
      return {storeEval:evalBody(code),save:named(instruction,body.as)};
    }
    case 'assertCount':{
      const code=count(selectorText(body.css),body.expected as number);
      if(code===undefined)throw Error('assertCount needs "css" and the whole number "expected"');
      return {assertEval:evalBody(code)};
    }
  }
}
/** Text that goes into a step: written in the line, and a reference such as ${NAME} only when the line writes it. */
function variableText(instruction:string,text:unknown,what='the text',fold=false){
  const words=need(instruction,text,what,fold);
  for(const ref of words.match(/\$\{[^}]*\}/g)??[])if(!instruction.includes(ref))throw Error('the reference '+ref+' is not in the instruction');
  return words;
}
function echoText(instruction:string,value:unknown){
  if(typeof value!=='string'||!value)throw Error('echo is the text to print');
  return variableText(instruction,value);
}

// --- sentences that need no model --------------------------------------------------------------------------------------------------

const numbers:Record<string,number>={a:1,an:1,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,half:0.5};
const unquote=(text:string)=>text.trim().replace(/^["“”«»]+|["“”«»]+$/g,'').trim();
const ordinal:Record<string,number>={first:1,second:2,third:3,fourth:4,fifth:5,sixth:6,seventh:7,eighth:8,ninth:9,tenth:10};
const after=String.raw`(?:please )?`;
/** One step for a sentence that has one reading and needs no page, or undefined. */
/** "5s", "500 milliseconds", "2 minutes" as a time that a pause takes: seconds, or milliseconds below one second. */
function pauseTime(text:string){
  const m=/^([1-9][0-9]{0,4}) ?(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?)$/i.exec(text.trim());
  if(!m)return;
  const unit=m[2].toLowerCase(),n=Number(m[1]);
  const ms=unit.startsWith('ms')||unit.startsWith('milli')?n:unit.startsWith('s')?n*1000:n*60000;
  const time=ms%1000===0?ms/1000+'s':ms+'ms';
  return /^[1-9][0-9]{0,4}(?:ms|s)$/.test(time)?time:undefined;
}
export function localStep(text:string):Row|undefined{
  const line=text.trim().replace(/\s+/g,' ').replace(/[.!]+$/,'');
  let m:RegExpExecArray|null;
  // Scrolling the whole page.
  if((m=/^(?:please )?(?:check|verify|assert|ensure|confirm|make sure)(?: that)? the (?:page|screen) (?:is |has been |has )?scrolled(?: (?:all the way )?to the (top|bottom)(?: of the (?:page|screen))?| down(?: from the top)?)?$/i.exec(line)))
    return {assertEval:{expression:scrolledTo[(m[1]?.toLowerCase()??'down') as 'top'|'bottom'|'down']}};
  if((m=/^(?:please )?(?:wait|pause|sleep)(?: for)? ((?:a )?[1-9][0-9]{0,4} ?[a-z]+)$/i.exec(line))){
    const time=pauseTime(m[1].replace(/^a /i,''));
    if(time)return {pauseFor:time};
  }
  // The footer is the end of the page.
  if(new RegExp('^'+after+'scroll (?:down )?(?:until|to) (?:the )?footer(?: (?:is visible|is in view|appears|comes into view|is shown))?$','i').test(line))return script(scrollWindow({to:'bottom'}));
  if((m=new RegExp('^'+after+'scroll (?:all the way |back |right )?(?:up |down )?to the (top|bottom|end|beginning|start)(?: of the (?:page|screen|window|document))?$','i').exec(line))){
    return script(scrollWindow({to:/top|beginning|start/i.test(m[1])?'top':'bottom'}));
  }
  if((m=new RegExp('^'+after+'scroll (?:back )?(up|down|left|right)(?: by)? (?:(\\d+(?:\\.\\d+)?|a|an|one|two|three|four|five|half) )?(?:of )?(pages?|screens?|pixels?|px)(?: of the page)?$','i').exec(line))){
    const size=m[2]===undefined?1:numbers[m[2].toLowerCase()]??Number(m[2]);
    const sign=/up|left/i.test(m[1])?-1:1,sideways=/left|right/i.test(m[1]);
    return /^pages?|screens?/i.test(m[3])?script(scrollWindow({pages:sign*size,...(sideways&&{axis:'x'})})):script(scrollWindow({pixels:sign*size,...(sideways&&{axis:'x'})}));
  }
  if((m=/^(?:please )?scroll (?:back )?(up|down|left|right)(?: a (?:little|bit)| a little bit| slightly)?$/i.exec(line))){
    const sideways=/left|right/i.test(m[1]);
    return script(scrollWindow({pixels:(/up|left/i.test(m[1])?-1:1)*300,...(sideways&&{axis:'x'})}));
  }
  if(/^(?:please )?(?:go|navigate|move|step) back(?: to the previous page| one page| a page)?$/i.test(line))return script('history.back();');
  if(/^(?:please )?(?:go|navigate|move) forward(?: to the next page| one page| a page)?$/i.test(line))return script('history.forward();');
  if(/^(?:please )?(?:refresh|reload)(?: the)?(?: current)?(?: page)?$/i.test(line))return script('location.reload();');
  if(/^(?:please )?(?:take|capture|make) (?:a )?(?:screenshot|screen shot)(?: of (?:the )?[\w ]{1,60})?$/i.test(line))return {screenshot:true};
  if(/^(?:please )?maximi[sz]e (?:the )?(?:browser |current )?(?:window|browser)$/i.test(line))return {maximizeWindow:true};
  if((m=/^(?:please )?resize (?:the )?(?:browser |current )?(?:window|viewport|browser)(?: to)? (\d{3,5}) ?(?:x|×|by) ?(\d{3,5})$/i.exec(line))){
    return {resizeWindow:{width:Number(m[1]),height:Number(m[2])}};
  }
  if((m=/^(?:please )?(echo|print|log) (the (?:message|text) )?(.+)$/i.exec(line))){
    const rest=unquote(m[3]);
    if(!rest||/\b(?:cookies?|secret|password|token|storage)\b/i.test(rest))return;
    // "Log in" and "Print receipt" may name a button: only echo, a quoted text, a message or a variable is an order to print.
    if(!/^echo$/i.test(m[1])&&!m[2]&&rest===m[3].trim()&&!/^@[A-Za-z_]\w*$/.test(rest)&&!/^(?:the )?(?:remembered|stored|saved) /i.test(rest))return;
    const variable=/^(?:the )?(?:remembered |stored |saved )(?:variable |value )?(?:of )?@?([A-Za-z_]\w*)$/i.exec(rest)??/^@([A-Za-z_]\w*)$/.exec(rest);
    return {echoString:{text:variable?'${'+variable[1]+'}':rest}};
  }
  if((m=/^(?:[Pp]lease )?[Rr]eset (?:the )?(?:variables? )?((?:@[A-Za-z_]\w*|[A-Z_][A-Z0-9_]*)(?:(?:,| and|, and) (?:@[A-Za-z_]\w*|[A-Z_][A-Z0-9_]*))*)$/.exec(line))&&/^(?:please )?reset (?:the )?variables? /i.test(line)||
    (m=/^(?:please )?reset ((?:@[A-Za-z_]\w*)(?:(?:,| and|, and) @[A-Za-z_]\w*)*)$/i.exec(line)))
    return {resetVariables:m[1].split(/,? and |, /).map(name=>name.replace(/^@/,''))};
  if((m=/^(?:please )?(?:remember|store|save) (?:the )?(?:current )?(?:page )?title as @?([A-Za-z_]\w*)$/i.exec(line)))return {storeTitle:true,save:m[1]};
  if((m=/^(?:[Pp]lease )?[Ss]et (?:the )?(?:variable )?@?([A-Z_][A-Z0-9_]*|@[A-Za-z_]\w*) to (.+)$/.exec(line))||
    (m=/^(?:please )?set (?:the )?variable @?([A-Za-z_]\w*) to (.+)$/i.exec(line))){
    const name=m[1].replace(/^@/,''),value=unquote(m[2]);
    if(WORD.test(name)&&value&&!/\b(?:password|token|secret)\b/i.test(name))return {storeString:{value},save:name};
  }
  if((m=/^(?:please )?(?:remember|store|save) (?:the )?(?:current )?(?:page )?(?:url|address) as @?([A-Za-z_]\w*)$/i.exec(line)))return {storeUrl:true,save:m[1]};
  if((m=/^(?:please )?(?:remember|store|save) (?:the )?(?:([A-Za-z_][\w-]*) query parameter|query parameter ([A-Za-z_][\w-]*)) as @?([A-Za-z_]\w*)$/i.exec(line)))
    return {storeUrl:{queryParam:m[1]??m[2]},save:m[3]};
  // Windows.
  if((m=new RegExp('^'+after+'open (?:a |the )?(?:new )?(?:window|tab)(?: with| at| to| for)?:? (\\S+)$','i').exec(line))||
    (m=/^(?:please )?open [^:]{1,80}? in a new (?:window|tab):? (\S+)$/i.exec(line))){
    if(/^(?:https?:\/\/|[a-z0-9.-]+\.[a-z]{2,}(?:[/:?#]|$))/i.test(m[1]))return {openWindow:{target:https(m[1])}};
  }
  if((m=/^(?:please )?switch (?:back )?to the (first|second|third|fourth|fifth|\d+(?:st|nd|rd|th)?) (?:window|tab)$/i.exec(line))){
    const at=ordinal[m[1].toLowerCase()]??parseInt(m[1],10);
    if(at>=1&&at<=50)return {switchWindow:{target:String(at-1)}};
  }
  if(/^(?:please )?close (?:the )?(?:current|this) (?:window|tab)$/i.test(line))return {closeWindow:true};
  if((m=/^(?:please )?close (?:the )?(first|second|third|fourth|fifth) (?:window|tab)$/i.exec(line)))return {closeWindow:{target:String(ordinal[m[1].toLowerCase()]-1)}};
  // Checks of the page as a whole.
  const check=String.raw`^(?:please )?(?:check|verify|ensure|assert|confirm|make sure)(?: that)? `;
  if((m=new RegExp(check+'(?:the )?(?:page |document |browser |window )?title (?:is|equals|should be|reads|says) (.+)$','i').exec(line))){
    const kept=/^(?:the )?(?:remembered|stored|saved) (?:variable |value )?(?:of )?(?:@|\$\{)?([A-Za-z_]\w*)\}?$/i.exec(m[1])??/^@([A-Za-z_]\w*)$/.exec(m[1]);
    if(kept)return {assertTitle:{expected:'${'+kept[1]+'}'}};
    const expected=unquote(m[1]);
    if(expected&&!/\b(?:not|contains?|starts?|ends?)\b/i.test(m[1].split('"')[0]))return {assertTitle:{expected}};
  }
  // Words without quotes are told, not copied: "the page says we can host 120 guests" also means "We can host 120 guests". Only the first letter
  // is free, and only from small to capital: a capital begins a word, so "paid" never finds "Unpaid" this way.
  const told=(text:string,given:string)=>text===given.trim()&&!/["“”„«»]/.test(text);
  if((m=new RegExp(check+'the (?:page|screen) (does not|doesn\'t|should not|shouldn\'t) (?:contain|say|show|display|include)(?: the text)? (.+)$','i').exec(line))){
    const rest=unquote(m[2]);
    if(rest)return {assertPageContains:{text:rest,...(told(rest,m[2])&&{ignoreCase:true}),negate:true}};
  }
  if((m=new RegExp(check+'the (?:page|screen) (?:matches|contains) the (?:regex|regular expression|pattern) (.+)$','i').exec(line))){
    const pattern=unquote(m[1]);
    try{new RegExp(pattern);return {assertPageContains:{text:pattern,match:'regex'}};}catch{return;}
  }
  if((m=new RegExp(check+'the (?:page|screen) (?:contains|says|shows|displays|includes|has)(?: the text)? (.+?)(,? (?:\\(?ignoring case\\)?|ignore case|case[- ]insensitive))?$','i').exec(line))){
    const rest=unquote(m[1]);
    if(rest&&!/\b(?:and|then)\b.*\b(?:click|type|press)\b/i.test(rest))return !m[2]&&told(rest,m[1])&&/^\p{Ll}/u.test(rest)&&!rest.includes('${')?
      {assertPageContains:{text:'['+rest[0]+rest[0].toUpperCase()+']'+rest.slice(1).replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),match:'regex'}}:{assertPageContains:{text:rest,...(m[2]&&{ignoreCase:true})}};
  }
  if((m=new RegExp(check+'the (?:current )?(?:url|address)(?: of the page)? (contains|(?:does not|doesn\'t|should not|shouldn\'t) contain|starts with|is|equals|should be|should contain|should start with) (.+)$','i').exec(line))){
    const text=unquote(m[2]),how=/n[o\']t contain/i.test(m[1])?'excludes':/contain/i.test(m[1])?'includes':/start/i.test(m[1])?'startsWith':'equals';
    const code=address({[how]:text});
    if(code!==undefined)return {assertEval:evalBody(code)};
  }
  // The browser by its user agent: Edge says "Edg/", Chrome "Chrome/" without "Edg/", Firefox "Firefox/".
  if((m=new RegExp(check+'the (?:browser(?:\'s)? )?user ?agent (contains|(?:does not|doesn\'t|should not|shouldn\'t) contain|should contain) (.+)$','i').exec(line))){
    const code=agent(unquote(m[2]),/n[o\']t contain/i.test(m[1]));
    if(code!==undefined)return {assertEval:evalBody(code)};
  }
  if((m=new RegExp(check+'the browser (is|should be|is not|isn\'t|should not be|shouldn\'t be) (?:(?:google|microsoft|mozilla) )?(chrome|edge|firefox)$','i').exec(line))){
    const name=m[2].toLowerCase(),token=name==='edge'?'Edg/':'Firefox/',not=/n[o\']t/i.test(m[1]);
    if(name==='chrome'&&!not)return {assertEval:evalBody(chrome)};
    if(name!=='chrome')return {assertEval:evalBody(agent(token,not)!)};
  }
  return undefined;
}

/** The addresses that a sentence names: written with a scheme, or without one right after a verb of going, which means https. */
export const addressesIn=(text:string)=>[...text.matchAll(/https?:\/\/[^\s"'`<>)\]]+|(?<=^(?:go to|visit|open|navigate to|browse to|head to) )(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s"'`<>)\]]*)?/gi)]
  .map(found=>(/^https?:/i.test(found[0])?'':'https://')+found[0].replace(/[.,;:!?]+$/,''));
