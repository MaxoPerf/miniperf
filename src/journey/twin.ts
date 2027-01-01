import {z} from 'zod';
import {lockedActions} from './artifacts.js';
import {locators,twinTarget,single,expected,check,chosen,keyPress,timedWait,fallbackWait,fallbackPress,pauseAction,scriptAction,dragAction,uploadAction,frameSwitch,dialogAnswer,messageWait,maxCompiledActions} from './twin-parts.js';
export * from './twin-parts.js';

const text=z.string().min(1).max(8192);
const destination=text.refine(value=>{
  try {
    const url=new URL(value);
    return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!url.search&&!url.hash;
  } catch {return false;}
});
const twin=z.union([
  pauseAction,scriptAction,
  z.strictObject({go:destination}),keyPress(text),z.strictObject({press:fallbackPress}),
  z.strictObject({wait:z.union([twinTarget,timedWait(text),fallbackWait,messageWait])}),
  z.strictObject({click:twinTarget}),
  z.strictObject({select:z.strictObject({css:text,option:chosen})}),
  z.strictObject({hover:z.strictObject({css:text})}),dragAction,uploadAction,frameSwitch,dialogAnswer,
  // An author may also give several files and the text for a prompt. A provider cannot, so a lock row never holds them.
  z.strictObject({upload:z.strictObject({css:text,files:z.array(text).min(1).max(40)})}),
  z.strictObject({dialog:z.strictObject({mode:z.literal('accept'),prompt:text})}),
  z.strictObject({type:z.union([
    z.strictObject({target:single,value:text}),z.strictObject({css:text,value:text.or(z.literal(''))}),z.strictObject({locators,text}),z.strictObject({locators,value:text})
  ])}),
  z.strictObject({storeText:twinTarget}),z.strictObject({storeValue:twinTarget}),
  z.strictObject({assertText:check}),z.strictObject({assertValue:check}),
  z.strictObject({assertTitle:z.strictObject({expected})}),
  z.strictObject({assertPageContains:z.strictObject({
    text,match:z.enum(['contains','regex']).optional(),ignoreCase:z.boolean().optional(),negate:z.boolean().optional()
  })})
]);

export const generatedKinds=['click','assertText','assert-text','go','wait','press','type'] as const;

export class InvalidRuntimeAction extends Error {
  readonly diagnostic;
  constructor(where:string, message:string) {
    super(where+': '+message);
    this.diagnostic={code:'invalid_runtime_action',message};
  }
}

// Check the effective mode after expanding flows, before collecting provider jobs.
// This also protects archived sources written by older clients.
export function runtimeAction(ai:Record<string,unknown>,where:string) {
  // The prompt and inactive pins cannot authorize a live operation.
  const action=ai.action===undefined?'assert':ai.action;
  if(ai.action===undefined&&ai.input!==undefined)
    throw new InvalidRuntimeAction(where,'Set action: type to provide runtime input.');
  if(action!=='act'&&action!=='assert'&&action!=='type'&&action!=='read')
    throw new InvalidRuntimeAction(where,'Expected runtime action act, assert, type or read. Set ai.action or choose a compilation mode.');
  if(action==='type'&&typeof ai.input!=='string')
    throw new InvalidRuntimeAction(where,'A runtime type action requires a string input.');
  return action;
}

export class InvalidActionSequence extends Error {
  readonly diagnostic = {
    code:'invalid_action_sequence',
    message:'Use an action sequence of 1–40 generated browser actions. Declare only supported operations and their required inputs.',
  };
  constructor(where:string) {
    super(where+': invalid action sequence for generated browser actions');
  }
}

// An ordered intent constrains generated actions. It never authorizes tools,
// pinned alternatives or a runtime decision instead of compilation.
export function actionSequence(ai:Record<string,unknown>,mode:unknown,where:string) {
  const sequence=mode!=='runtime'&&ai.action==='click'?['click']:ai.action;
  if(!Array.isArray(sequence))return;
  // A page script is one explicit source-owned step. It never mixes with other generated actions.
  const script=ai.allow===undefined&&sequence.length===1&&sequence[0]==='scriptEval';
  // ai.allow selects HTTP compilation, which orders requests only.
  const kinds:readonly unknown[]=ai.allow===undefined?generatedKinds:['request'];
  if(mode==='runtime'||ai.compiled!==undefined||ai.input!==undefined||
      !sequence.length||sequence.length>maxCompiledActions||!script&&sequence.some(kind=>!kinds.includes(kind)))
    throw new InvalidActionSequence(where);
  return sequence.map(kind=>kind==='assert-text'?'assertText':kind);
}

const childId=z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);

/** A pinned address is a web page or one that starts at the base address or with a variable. */
const pinnedAddress=(fields:Record<string,unknown>)=>{
  if(typeof fields.go!=='string'||!URL.canParse(fields.go)||fields.go==='about:blank')return true;
  const url=new URL(fields.go);
  return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password;
};

/** Validate every alternative before visiting any browser, including inactive pins. */
export function compiledTwin(ai:Record<string,unknown>,save:unknown,mode:unknown,where:string){
  if(ai.compiled===undefined) return;
  if(mode==='compile-on-run')throw Error(where+': remove ai.compiled before selecting compile-on-run');
  const list=Array.isArray(ai.compiled)?ai.compiled:[ai.compiled];
  if(!list.length||list.length>maxCompiledActions)
    throw Error(where+': ai.compiled needs 1 to '+maxCompiledActions+' actions');
  // Without a runtime intent, a list that a lock row can hold is taken as the lock takes it. With one, the rules below stay for each action
  // that they know. The others, such as doubleClick, are taken from such a list as they are.
  const plain=(raw:unknown)=>{const {id,...fields}=raw as Record<string,unknown>;return fields;};
  const held=list.every(raw=>raw&&typeof raw==='object'&&!Array.isArray(raw))&&
    lockedActions.safeParse(list.map(plain)).success&&list.every(raw=>pinnedAddress(plain(raw)))&&
    // A read that names no variable, on a step without `save`, would keep its value nowhere.
    list.every(raw=>!('storeText' in (raw as object)||'storeValue' in (raw as object))||[(raw as {save?:unknown}).save,save].some(name=>typeof name==='string'&&!!name.trim()));
  const locked=held&&ai.action===undefined&&ai.input===undefined;
  const ids=new Set<string>();
  return list.map((raw,index)=>{
    const at=where+'.ai.compiled['+index+']';
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error(at+': expected a browser action');
    const {id,...fields}=raw;
    if(id!==undefined){
      if(!childId.safeParse(id).success||ids.has(id))throw Error(at+': invalid or duplicate child id');
      ids.add(id);
    }
    if(locked)return {id:id as string|undefined,action:fields as z.infer<typeof twin>};
    const parsed=twin.safeParse(fields);
    if(!parsed.success&&held&&ai.action==='act')return {id:id as string|undefined,action:fields as z.infer<typeof twin>};
    if(!parsed.success)throw Error(at+': expected one supported browser action');
    const action=parsed.data;
    const kind='pauseFor' in action||'scriptEval' in action||'click' in action||'go' in action||'press' in action||'wait' in action||'select' in action||'hover' in action||'drag' in action||'upload' in action||'switchFrame' in action||'dialog' in action?'act':'type' in action?'type':
      'storeValue' in action||'storeText' in action?'read':'assert';
    const mixed=ai.action==='act'&&list.length>1&&kind!=='read';
    if(ai.action!==undefined&&kind!==ai.action&&!mixed)throw Error(at+': does not match the runtime action'+(mode==='runtime'?'. A sentence that acts under mode: runtime needs action: act':''));
    // A pinned type already contains its value. An explicit type intent
    // still requires a matching input for switching back to runtime.
    const inferredType=ai.action===undefined&&list.length===1&&ai.input!==undefined;
    if((ai.action==='type'||inferredType)&&'type' in action){
      const value='text' in action.type?action.type.text:action.type.value;
      if(ai.input!==value)throw Error(at+': must type the same input');
    }else if(ai.input!==undefined)throw Error(at+': only a type action accepts input');
    if(kind==='read'&&(list.length!==1||typeof save!=='string'||!save.trim()))
      throw Error(at+': read requires one action and a save destination');
    return {id:id as string|undefined,action};
  });
}

// The per-step AI policy as the CLI and MCP explain it.
export function explainPolicy(r:{mode:string;modeSource:string;aiFallback?:boolean;heal?:unknown}) {
  return {mode:r.mode,modeSource:r.modeSource,aiFallback:r.aiFallback??true,heal:r.heal};
}
