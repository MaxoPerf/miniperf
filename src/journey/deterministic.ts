import {Script} from 'node:vm';

// "the cart shows 3 items" describes a check or a value: that sentence is for the AI. An expression looks like one and can be read as one.
const expressionLike=(text:string)=>{
  if(!(/[.()[\]=+*<>!?"'`]/.test(text)||/^(?:inner|outer|screen|page|scroll|device)[A-Z]\w*$/.test(text)))return false;
  try{new Script('('+text+'\n)');return true;}catch{return false;} // read, never run
};

/** A sentence that already is an expression: the author wrote it, so no AI reads it. One that names a reference is left to the engine. */
export function written(line:string):unknown[]|undefined{
  const check=/^(?:check|assert|verify|ensure|confirm)\s+(?:in|with|using)\s+javascript\s+that\s+(\S[\s\S]*?)\s*$/i.exec(line.trim())?.[1];
  if(check)return check.includes('${')||!expressionLike(check)?undefined:[{assertEval:{expression:check,vars:{}}}];
  const [,expression,save]=/^(?:please\s+)?(?:use|with|using|in|run)\s+javascript\s*(?:to\s+|,\s*)?(?:remember|store|save|keep)\s+(\S[\s\S]*?)\s+as\s+@?([A-Za-z_]\w{0,63})\s*\.?$/i.exec(line.trim())??[];
  if(!expression||expression.includes('${')||!expressionLike(expression))return;
  return [{storeEval:{expression,vars:{}},save}];
}

const units:Record<string,number>={ms:1,millisecond:1,s:1000,sec:1000,second:1000,m:60000,min:60000,minute:60000};
const words:Record<string,number>={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,
  eleven:11,twelve:12,fifteen:15,twenty:20,thirty:30,sixty:60};
// A compound such as "twenty one" must not read as its last word.
const amount='(?:[0-9]{1,5}(?:\\.[0-9]{1,3})?|(?<!(?:ty|hundred)[ -])(?:'+Object.keys(words).join('|')+')(?= ))';
const spoken=new RegExp('(?<![\\w.])('+amount+') ?(milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|m)(?![\\w])','gi');
/** Durations an instruction states, in milliseconds. */
export function spokenDurations(text:string){
  return [...text.matchAll(spoken)].map(([,count,unit])=>{
    const name=unit.toLowerCase();
    const ms=(words[count.toLowerCase()]??Number(count))*(units[name]??units[name.replace(/s$/,'')]);
    // Removes binary noise such as 1.1 s = 1100.0000000000002 ms. A fraction of a millisecond stays one.
    return Math.round(ms*1000)/1000;
  });
}
export const durationMs=(value:string)=>parseInt(value,10)*(value.endsWith('ms')?1:1000);

/** Only checks, carries and prepares locks that already say `provider: native`. It never writes a new entry. */
export function deterministic(line:string): unknown[] | undefined {
  const pause=new RegExp('^(?:please,? )?(?:wait|pause|sleep)(?: for)? ('+amount+' ?[a-z]+)[.!]*$','i').exec(line);
  if(pause){
    const [ms]=spokenDurations(pause[1]);
    const duration=ms===undefined?'':ms%1000?ms+'ms':ms/1000+'s';
    if(/^[1-9][0-9]{0,4}(ms|s)$/.test(duration))return [{pauseFor:duration}];
  }
  const navigation = /^(?:open|visit|go to|navigate to)\s+(https?:\/\/\S+)$/i.exec(line);
  if (navigation) return [{go:navigation[1]}];
  const waiting=/^wait for (?:css )?([#.][a-zA-Z0-9_-]+)(?: to (appear|disappear|be visible|be clickable|be present|be removed))?(?: within ([1-9][0-9]{0,4}(?:ms|s)))?$/i.exec(line);
  if(waiting){
    const conditions:Record<string,string>={appear:'visible',disappear:'notvisible','be visible':'visible','be clickable':'clickable','be present':'present','be removed':'notpresent'};
    return [{wait:{css:waiting[1],condition:conditions[waiting[2]?.toLowerCase()]??'visible',timeout:waiting[3]?.toLowerCase()??'30s'}}];
  }
  const click = /^click\s+(?:css\s+(.+)|([#.][\w-]+))$/i.exec(line);
  if (click) return [{click:{css:click[1] ?? click[2]}}];
  const button = /^click (?:the )?button "([^"]+)"$/i.exec(line);
  if (button) return [{click:{role:'button',name:button[1]}}];
  const type = /^type "([^"]+)" into (?:css )?([#.][\w-]+)$/i.exec(line);
  if (type) return [{type:{css:type[2],value:type[1]}}];
  return written(line);
}
