/** Ordered step-list slots in the authored control tree. User payloads are not traversed. */
export function childSlots(row:Record<string,unknown>):{key:string;steps:unknown[]}[] {
  const result:{key:string;steps:unknown[]}[]=[];
  const add=(key:string,value:unknown)=>{if(Array.isArray(value))result.push({key,steps:value});};
  if(row.if!==undefined){add('then',row.then);add('else',row.else);}
  add('otherwise',row.otherwise);
  if(row.switch!==undefined&&row.cases&&typeof row.cases==='object'&&!Array.isArray(row.cases))
    for(const [key,value] of Object.entries(row.cases))add('cases.'+key,value);
  if(row.transaction!==undefined||row.repeat!==undefined||row['for-each']!==undefined||row.while!==undefined){
    add('steps',row.steps);add('do',row.do);
  }
  return result;
}

export type DecisionValue = boolean | string;
export type DecisionReply = {schemaVersion:3;kind:'decision';observationId:string;value:DecisionValue};
export type ControlOccurrence = {nodeId:string;path:string;user:number;iteration:number;loop:number[];attempt:number};
export type ControlKind = 'if'|'switch'|'decide'|'waitFor'|'while'|'until';
export type ControlNode = {kind:ControlKind;path:string;id:string;question:string;labels?:string[];maxAttempts?:number;timeoutMs?:number;intervalMs?:number;destination?:string};

const mapping=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export const controlLabel=/^(?!(?:__proto__|prototype|constructor)$)[A-Za-z_][A-Za-z0-9_-]{0,62}$/;
export function isControlDestination(value:string){
  const parts=value.split('.');
  return parts.every(part=>controlLabel.test(part))&&
    !['config','env','secret','tunnel','run','data','shared'].includes(parts[0])&&
    (!['user','scenario','iteration','step','flow'].includes(parts[0])||!!parts[1]&&parts[1]!=='id');
}
export function isQuestion(value:unknown):boolean {return mapping(value)&&Object.hasOwn(value,'ai');}
function duration(value:unknown,path:string):number {
  const match=typeof value==='string'?/^(\d+(?:\.\d+)?)(ms|s|m)$/.exec(value):null;
  const n=typeof value==='number'?value:match?Number(match[1])*({ms:1,s:1000,m:60000}[match[2]]??0):NaN;
  if(!Number.isSafeInteger(n)||n<=0)throw Error(path+': expected a positive finite duration');
  return n;
}
/** Validate a control without evaluating its question. */
export function controlNode(row:Record<string,unknown>,path:string,executor?:string):ControlNode|undefined {
  let kind:ControlKind|undefined;
  if(isQuestion(row.if))kind='if';
  else if(row.switch!==undefined)kind='switch';
  else if(row.decide!==undefined)kind='decide';
  else if(isQuestion(row.waitFor))kind='waitFor';
  else if(row.while!==undefined)kind='while';
  else if(row.until!==undefined)kind='until';
  if(!kind)return;
  const common=['id','label','hooks'];
  const keys:Record<ControlKind,string[]>={if:['if','then','else'],switch:['switch','cases'],decide:['decide','save'],waitFor:['waitFor'],while:['while','maxAttempts','timeout','interval','refresh','steps','do'],until:['repeat','until','timeout','interval','refresh','steps','do']};
  for(const key of Object.keys(row))if(!common.includes(key)&&!keys[kind].includes(key))throw Error(path+': unsupported '+kind+' option '+key);
  const raw=kind==='until'?row.until:row[kind];
  if(!mapping(raw)||typeof raw.ai!=='string'||!raw.ai.trim()||raw.ai.length>2000||raw.ai.includes('${'))throw Error(path+': expected a static AI question');
  const allowed=kind==='decide'?['ai','choices']:kind==='waitFor'?['ai','refresh','maxAttempts','timeout','interval']:['ai'];
  for(const key of Object.keys(raw))if(!allowed.includes(key))throw Error(path+': unsupported question option '+key);
  let labels:string[]|undefined;
  const labelValues=kind==='switch'?(mapping(row.cases)?Object.keys(row.cases):[]):kind==='decide'?raw.choices:undefined;
  if(labelValues!==undefined){
    if(!Array.isArray(labelValues)||labelValues.length<2||labelValues.some(v=>typeof v!=='string'||!controlLabel.test(v))||new Set(labelValues).size!==labelValues.length)throw Error(path+': expected at least two unique safe labels');
    labels=labelValues as string[];
  }
  if(kind==='switch'&&(!mapping(row.cases)||Object.values(row.cases).some(v=>!Array.isArray(v))))throw Error(path+': cases must be step lists');
  if(kind==='if'&&!Array.isArray(row.then))throw Error(path+': then must be a step list');
  if(kind==='if'&&row.else!==undefined&&!Array.isArray(row.else))throw Error(path+': else must be a step list');
  if(kind==='decide'){
    if(typeof row.save!=='string'||!isControlDestination(row.save))
      throw Error(path+': decide requires a valid save destination');
  }
  const bounded=kind==='waitFor'||kind==='while'||kind==='until';
  const options=kind==='waitFor'?raw:row;
  const maxAttempts=kind==='until'?row.repeat:options.maxAttempts;
  if(bounded&&(!Number.isSafeInteger(maxAttempts)||Number(maxAttempts)<1))throw Error(path+': expected a positive integer attempt bound');
  if((kind==='while'||kind==='until')&&row.steps!==undefined&&row.do!==undefined)throw Error(path+': choose one loop body');
  if((kind==='while'||kind==='until')&&!Array.isArray(row.steps??row.do))throw Error(path+': expected loop steps');
  if(bounded&&(executor==='http'||options.refresh!==undefined)){
    const refresh=options.refresh;
    const url=mapping(refresh)&&typeof refresh.url==='string'&&URL.canParse(refresh.url)?new URL(refresh.url):undefined;
    if(!mapping(refresh)||!url||!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash||
      (refresh.method!==undefined&&refresh.method!=='GET'&&refresh.method!=='HEAD')||
      Object.keys(refresh).some(k=>!['url','method'].includes(k)))
      throw Error(path+': HTTP control requires a bodyless GET or HEAD refresh');
  }
  const timeoutMs=bounded?duration(options.timeout,path+'.timeout'):undefined;
  const intervalMs=bounded?(options.interval===undefined?1000:duration(options.interval,path+'.interval')):undefined;
  return {kind,path,id:typeof row.id==='string'?row.id:path,question:raw.ai,...(labels&&{labels}),...(bounded&&{maxAttempts:Number(maxAttempts),timeoutMs,intervalMs}),...(kind==='decide'&&{destination:row.save as string})};
}

/** Local adapter test contract; production transport negotiates aiControlV1. */
export type ControlFrame =
  | {schemaVersion:3;kind:'handshake';capability:'aiControlV1'}
  | {schemaVersion:3;kind:'visit-start';visitId:string;nodeId:string;path:string;user:number;iteration:number;loop:number[]}
  | {schemaVersion:3;kind:'observation';visitId:string;observationId:string;attempt:number;evidence:Record<string,unknown>}
  | DecisionReply
  | {schemaVersion:3;kind:'acknowledgement';visitId:string;observationId:string}
  | {schemaVersion:3;kind:'terminal';visitId:string;observationId:string|null;outcome:string;bodyCount:number;skippedSlots:string[]};

export type PlannedControl = ControlNode & {
  controlVersion:1;
  evidence:'page'|'http';
  children:string[];
  refresh?:{url:string;method:'GET'|'HEAD'};
};

/** Flatten the expanded tree in authored order. IDs do not depend on execution visits. */
export function controlTree(steps:unknown[],executor:string,
  sources?:Record<string,import('./flows.js').FlowSource>,onError?:(path:string,message:string)=>never,
  evidenceOrigins?:Map<string,string>):PlannedControl[] {
  const nodes:PlannedControl[]=[];
  const ids=new Set<string>();
  function visit(items:unknown[],base:string){
    let request:{url:unknown;path:string}|undefined;
    for(const [index,value] of items.entries()){
      if(!mapping(value))continue;
      const path=base+'['+index+']';
      const children=childSlots(value);
      try {
        const node=controlNode(value,path,executor);
        if(node){
          if(executor==='journey'&&request)throw Error(path+': select the http or browser executor for AI evidence');
          if(ids.has(node.id))throw Error(path+': duplicate control ID '+node.id);
          ids.add(node.id);
          const raw=node.kind==='waitFor'&&mapping(value.waitFor)?value.waitFor.refresh:value.refresh;
          let refresh:PlannedControl['refresh'];
          if(mapping(raw)&&typeof raw.url==='string') refresh={url:raw.url,method:raw.method==='HEAD'?'HEAD':'GET'};
          if(executor==='http'){
            // resolveFlows assigns one stack per call, even for two invocations of the same file.
            if(!node.maxAttempts&&(!request||sources?.[request.path]?.calls!==sources?.[path]?.calls))
              throw Error(path+': HTTP decisions need a preceding request in the same step list');
            // Runtime checks resolved bindings and redirects against the actual response.
            const origin=request?.url;
            if(typeof origin==='string'&&!origin.includes('${')&&URL.canParse(origin)){
              const expected=new URL(origin).origin;
              if(refresh&&expected!==new URL(refresh.url).origin)
                throw Error(path+': HTTP refresh must use the same origin as the preceding request');
              // Keep literal evidence origins private to the worker. The broker still
              // checks the actual response origin at each visit after redirects.
              if(!refresh)evidenceOrigins?.set(path,expected);
            }
          }else if(refresh)throw Error(path+': refresh requires an HTTP executor');
          nodes.push({...node,controlVersion:1,evidence:executor==='http'?'http':'page',children:children.map(slot=>slot.key),...(refresh&&{refresh})});
        }
      } catch(error) {
        if(onError)onError(path,(error as Error).message);
        throw error;
      }
      for(const slot of children)visit(slot.steps,path+'.'+slot.key);
      if(mapping(value.request))request={url:value.request.url,path};
      else if(value.decide===undefined)request=undefined;
    }
  }
  visit(steps,'steps');
  return nodes;
}
