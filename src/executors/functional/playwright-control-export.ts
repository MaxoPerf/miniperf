import {playwrightRuntimePlugin} from './playwright-runtime-plugin.js';
import {childSlots,controlTree} from '../../journey/control.js';
import {estimateRuntime,decisionsPerRun} from '../../journey/decision-budget.js';
import {normalizeFlowKeys} from '../../journey/yaml-keys.js';
import {condition} from '../../journey/conditions.js';
import {assign} from '../../journey/variables.js';
import {decisionCondition,validNativeLabel} from '../../journey/api-native-plan.js';
import {validateApiLiteral} from '../../journey/api-native-payload.js';
import {only,list} from '../../journey/project.js';
import {aiJson} from '../../journey/ai-json.js';

type Mode='basic'|'bounded'|'values'|'full';
type Saved=Map<string,string[]|null>;
type Options={hostCapture?:boolean;trustTools?:boolean;user?:number;iteration?:number};

export function browserControlSteps(steps:unknown[], reviewedOrigin:string, mode:Mode='basic',options:Options={}):unknown[] {
  const origin=new URL(reviewedOrigin);
  if(!['http:','https:'].includes(origin.protocol)||origin.origin!==reviewedOrigin||origin.username||origin.password)throw Error('Expected canonical reviewed origin');
  steps=(normalizeFlowKeys({steps}) as {steps:unknown[]}).steps;
  const controls=controlTree(steps,'browser');
  const nodes=new Map(controls.map(node=>[node.path,node]));
  const ids=new Set<string>();
  const full=mode==='full',values=full||mode==='values';

  function compile(items:unknown[],base:string,saved:Saved,loopDepth:number):unknown[] {
    return items.map((value,index)=>{
      const path=base+'['+index+']';
      if(ids.size>=10000||path.length>512)throw Error(path+': browser step limit exceeded');
      if(!value||typeof value!=='object'||Array.isArray(value))throw Error(path+': invalid browser step');
      const row=value as Record<string,unknown>, source=nodes.get(path);
      const {id=path}=row;
      if(!validNativeLabel(id)||ids.has(id))throw Error(path+': invalid or duplicate browser step id');
      ids.add(id);
      if(row.hooks!==undefined)throw Error(path+': unsupported browser hooks');
      const fields=(...names:string[])=>only(row,['id','label',...names],path);
      function predicate(value:unknown){
        const scope:Record<string,unknown>={user:{id:1},iteration:{id:1}};
        for(let i=0;i<loopDepth;i++){
          scope.loop={index:0,number:1,count:1,first:true,last:true,parent:scope.loop};
        }
        const check=(name:string)=>{
          if(saved.has(name)){
            assign(scope,name,saved.get(name)?.[0]??true);
            return;
          }
          if(name==='user.id'||name==='iteration.id')return;
          const loopField=/^loop\.(?:parent\.)*(?:index|number|count|first|last)$/.test(name);
          if(!loopField || name.split('.').length-1>loopDepth)throw Error('Expected an available loop variable or earlier saved decision');
        };
        function literal(text:string){
          const publicText=text.replace(/\$\{([^{}]+)\}/g,(_,name)=>{check(name);return 'value';});
          validateApiLiteral(publicText,path);
        }
        // Object operands interpolate at runtime, including nested array and map values.
        function checkOperand(item:unknown){
          if(typeof item==='string')literal(item);
          else if(item && typeof item==='object'){
            for(const [key,value] of Object.entries(item)){validateApiLiteral(key,path);checkOperand(value);}
          }
        }
        try {
          aiJson(value,new Set(),65536);
          if(value && typeof value==='object' && !Object.hasOwn(value,'expression'))checkOperand(value);
          condition(value,check,{literal})(scope);
        }catch(error){throw Error(path+': '+(error as Error).message);}
        return {condition:value};
      }
      if(row.label!==undefined&&typeof row.label!=='string')throw Error(path+': invalid label');
      if(source||values&&row.if!==undefined){
        const {question,...node}=source??{question:''};
        if(source){
          validateApiLiteral(question,path);
          for(const label of source.labels??[])validateApiLiteral(label,path);
          if(Buffer.byteLength(JSON.stringify(source))>65536)throw Error(path+': control exceeds wire size limit');
        }
        let binding;
        if(!source){
          fields('if','then','else');
          if(!Array.isArray(row.then)||row.else!==undefined&&!Array.isArray(row.else))throw Error(path+': expected then and optional else step lists');
          binding=full?predicate(row.if):decisionCondition(row.if,path,saved);
        }
        const arms:Saved[]=[];
        const children=Object.fromEntries(childSlots(row).map(slot=>{
          const branch=new Map(saved);
          arms.push(branch);
          const nested=source?.kind==='while'||source?.kind==='until';
          return [slot.key,compile(slot.steps,path+'.'+slot.key,branch,nested?loopDepth+1:loopDepth)];
        }));
        if(values&&arms.length){
          // A saved name may only be read if every reachable arm provides its type.
          if(row.if!==undefined&&!children.else||source?.kind==='while')arms.push(new Map(saved));
          saved.clear();
          for(const [name,labels] of arms[0]){
            if(labels===null){if(arms.every(arm=>arm.get(name)===null))saved.set(name,null);}
            else {
              const common=labels.filter(label=>arms.every(arm=>arm.get(name)?.includes(label)));
              if(common.length)saved.set(name,common);
            }
          }
        }
        if(!source){
          if(binding&&'invert' in binding){
            const {variable,invert}=binding;
            return {kind:'ifValue',variable,then:invert?children.else??[]:children.then,else:invert?children.then:children.else??[]};
          }
          return {kind:'ifValue',...binding,then:children.then,else:children.else??[]};
        }
        const {kind}=source;
        if(kind==='if')return {kind,node,hasElse:!!children.else,then:children.then,else:children.else??[]};
        if(kind==='switch')return {kind,node,cases:Object.fromEntries(source.labels!.map(label=>[label,children['cases.'+label]]))};
        if(mode!=='basic'&&source.maxAttempts){
          if(source.timeoutMs!>2147483647||source.intervalMs!>2147483647)throw Error(path+': unsupported browser duration');
          const bodySlot=row.do!==undefined?'do':'steps';
          return {kind,node,bodySlot,steps:children[bodySlot]??[]};
        }
        if(values&&kind==='decide'){
          saved.set(source.destination!,source.labels??null);
          return {kind,node};
        }
        throw Error(path+': browser control is not supported by this exporter');
      }
      if(full&&row.assert!==undefined){
        fields('assert');
        return {kind:'assert',...predicate(row.assert)};
      }
      if(full&&typeof row.transaction==='string'){
        fields('transaction','steps');
        return {kind:'transaction',steps:compile(list(row.steps,path+'.steps'),path+'.steps',saved,loopDepth)};
      }
      if(full&&row.repeat!==undefined){
        fields('repeat','steps','do');
        if(!Number.isSafeInteger(row.repeat)||Number(row.repeat)<0||row.steps!==undefined&&row.do!==undefined)throw Error(path+': invalid repeat');
        const slot=row.do===undefined?'steps':'do';
        return {kind:'repeat',count:row.repeat,steps:compile(list(row[slot],path+'.'+slot),path+'.'+slot,row.repeat===0?new Map(saved):saved,loopDepth+1)};
      }
      const keys=Object.keys(row).filter(key=>key!=='id'&&key!=='label');
      if(keys.length!==1)throw Error(path+': unsupported browser step');
      const kind=keys[0],target=row[kind];
      if(kind==='go'||full&&kind==='openWindow'){
        if(typeof target!=='string'||!target.trim())throw Error(path+': invalid browser URL');
        const url=new URL(target,origin);
        if(url.origin!==origin.origin||url.username||url.password||!['http:','https:'].includes(url.protocol))throw Error(path+': navigation outside reviewed origin');
        validateApiLiteral(decodeURIComponent(url.pathname),path);
        if(url.search||url.hash)throw Error(path+': expected a public browser URL without query or fragment');
        return {kind,url:url.href};
      }
      if(kind==='click'||full&&kind==='switchFrame'){
        const css=target&&typeof target==='object'&&Object.keys(target).length===1&&(target as {css:unknown}).css;
        const selector=typeof target==='string'?target:typeof css==='string'&&css.trim()?(full?'css=':'')+css:'';
        if(!selector.trim())throw Error(path+': expected a nonempty selector');
        const literal=full?selector.replace(/\$\{([^{}]+)\}/g,(_,name)=>{
          if(!saved.get(name))throw Error(path+': selectors require a saved label');
          return 'label';
        }):selector;
        validateApiLiteral(literal,path);
        return {kind,selector};
      }
      if(full&&(kind==='switchWindow'||kind==='closeWindow')&&
          (kind==='closeWindow'&&target===true||Number.isSafeInteger(target)&&Number(target)>=0))return {kind,target};
      if(full&&kind==='scriptEval'){
        if(options.trustTools!==true)throw Error(path+': scriptEval requires --trust-tools');
        const code=target&&typeof target==='object'&&Object.keys(target).length===1?(target as {code:unknown}).code:target;
        if(typeof code!=='string'||!code.trim())throw Error(path+': expected literal scriptEval code');
        validateApiLiteral(code,path);
        return {kind,code};
      }
      throw Error(path+': unsupported browser step');
    });
  }
  const program=compile(steps,'steps',new Map(),0);
  const {peakDemand}=estimateRuntime({steps,controls,executor:'browser',browsers:['chromium'],concurrency:1,pacing:{iterations:1}});
  if(peakDemand===null||peakDemand>decisionsPerRun)throw Error('Browser decision budget exceeded');
  return program;
}

/** Emit a fail-closed Playwright control program. */
export function playwrightControlExport(steps:unknown[],options:Options&{origin:string;runtimeModule:string;playwrightModule:string}):string {
  return playwrightRuntimePlugin(browserControlSteps(steps,options.origin,'full',options),options);
}
