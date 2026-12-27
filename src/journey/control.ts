import type {z} from 'zod';
import type {decisionReplySchema} from '../schemas/decision-reply.js';
import {aiJson} from './ai-json.js';
import {credentialLiteral,literalCredential} from './public-literal.js';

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

export type DecisionReply = z.infer<typeof decisionReplySchema>;
export type DecisionValue = DecisionReply['value'];
export type ControlOccurrence = {nodeId:string;path:string;user:number;iteration:number;loop:number[];attempt:number};
export type ControlKind = 'if'|'switch'|'decide'|'waitFor'|'while'|'until';
export type ControlMode = 'auto'|'compiled'|'compile-on-run'|'runtime';
export type ControlModeSource = 'workspace'|'project'|'scenario'|'flow'|'call'|'step'|'ai'|'temporary'|'default'|'lock';
export type ControlNode = {mode?:ControlMode;modeSource?:ControlModeSource;guidance?:string[];kind:ControlKind;path:string;id:string;question:string;labels?:string[];maxAttempts?:number;timeoutMs?:number;intervalMs?:number;destination?:string};

/** Canonical fields after YAML key normalization, used by parsing and the parity audit. */
type ControlFieldScope = ControlKind | 'common' | 'question' | 'classifyQuestion' | 'waitQuestion' | 'refresh';
export const controlFields: Readonly<Record<ControlFieldScope, readonly string[]>> = {
  common: ['id','label','hooks','mode','modeSource','directives','instructions'],
  if: ['if','then','else'],
  switch: ['switch','cases'],
  decide: ['decide','save'],
  waitFor: ['waitFor'],
  while: ['while','maxAttempts','timeout','interval','refresh','steps','do'],
  until: ['repeat','until','timeout','interval','refresh','steps','do'],
  question: ['ai','mode','modeSource','directives','instructions'],
  classifyQuestion: ['ai','choices','mode','modeSource','directives','instructions'],
  waitQuestion: ['ai','refresh','maxAttempts','timeout','interval','mode','modeSource','directives','instructions'],
  refresh: ['url','method']
};

const mapping=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export const controlLabel=/^(?!(?:__proto__|prototype|constructor)$)[A-Za-z_][A-Za-z0-9_-]{0,62}$/;
export function validControlLabels(value:unknown):value is string[] {
  return Array.isArray(value)&&value.length>=2&&value.length<=100&&
    value.every(label=>typeof label==='string'&&controlLabel.test(label)&&!credentialLiteral.test(label))&&
    new Set(value).size===value.length;
}
const destinationPart=String.raw`(?!(?:__proto__|prototype|constructor)(?:\.|$))[A-Za-z_][A-Za-z0-9_-]{0,62}`;
const writableRoot=String.raw`(?!(?:config|env|secret|tunnel|run|data|shared|step|loop)(?:\.|$))`;
const writableField=String.raw`(?!(?:user|scenario|iteration|flow)(?:$|\.id(?:\.|$)))`;
export const controlDestinationPattern=new RegExp(String.raw`^${writableRoot}${writableField}${destinationPart}(?:\.${destinationPart})*$`);
export function isControlDestination(value:string){
  return value.length<=2000&&controlDestinationPattern.test(value)&&!credentialLiteral.test(value);
}
/** A mistyped expression must not become a question to AI, so the message says how to ask one. */
export const askHint=' To ask AI, write a question that ends with ?';
export function isQuestion(value:unknown):boolean {return mapping(value)&&Object.hasOwn(value,'ai');}
function duration(value:unknown,path:string):number {
  let n=typeof value==='number'?value:NaN;
  if(typeof value==='string'){
    const match=/^(\d+)(?:\.(\d+))?(ms|s|m)$/.exec(value);
    if(match){
      const unit=match[3]==='m'?60000:match[3]==='s'?1000:1;
      const digits=(match[2]??'').replace(/0+$/,'');
      // Keep fractional units exact before converting to the integer timer API.
      if(digits.length<=5){
        const fraction=Number(digits)*unit/10**digits.length;
        if(Number.isInteger(fraction))n=Number(match[1])*unit+fraction;
      }
    }
  }
  if(!Number.isSafeInteger(n)||n<=0||n>2147483647)throw Error(path+': expected a duration from 1 to 2147483647 ms');
  return n;
}
/** Without a mode, AI chooses for each question: a fixed rule, or an answer on every visit. */
export const controlMode=(mode?:ControlMode,inherited?:ControlMode):ControlMode=>mode??inherited??'auto';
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
  const id=row.id===undefined?path:row.id;
  if(typeof id!=='string'||!id.trim()||id.length>512||path.length>512||id.includes('${')||credentialLiteral.test(id))
    throw Error(path+': expected a static control ID of up to 512 characters');
  for(const key of Object.keys(row))if(!controlFields.common.includes(key)&&!controlFields[kind].includes(key))throw Error(path+': unsupported '+kind+' option '+key);
  const raw=kind==='until'?row.until:row[kind];
  if(!mapping(raw)||typeof raw.ai!=='string'||!raw.ai.trim()||raw.ai.length>2000||raw.ai.includes('${'))throw Error(path+': expected a static AI question'+(typeof raw==='string'?'.'+askHint:''));
  const allowed=kind==='decide'?controlFields.classifyQuestion:kind==='waitFor'?controlFields.waitQuestion:controlFields.question;
  for(const key of Object.keys(raw))if(!allowed.includes(key))throw Error(path+': unsupported question option '+key);
  const modes=['auto','compiled','compile-on-run','runtime'];
  const sources=['workspace','project','scenario','flow','call','step','ai','temporary','default','lock'];
  for(const scope of [row,raw]) {
    if(scope.mode!==undefined&&(typeof scope.mode!=='string'||!modes.includes(scope.mode)))throw Error(path+': invalid control mode');
    if(scope.modeSource!==undefined&&(typeof scope.modeSource!=='string'||!sources.includes(scope.modeSource)))throw Error(path+': invalid control mode source');
    if(scope.instructions!==undefined&&(!Array.isArray(scope.instructions)||scope.instructions.some(x=>typeof x!=='string'||!x.trim())))throw Error(path+': invalid control instructions');
    if(scope.directives!==undefined&&(!Array.isArray(scope.directives)||scope.directives.some(x=>!(typeof x==='string'&&x.trim())&&!(mapping(x)&&Object.keys(x).length===1&&typeof x.file==='string'&&x.file.trim()))))throw Error(path+': invalid control directives');
  }
  const mode=(raw.mode??row.mode) as ControlMode|undefined;
  const modeSource=(raw.modeSource??row.modeSource) as ControlModeSource|undefined;
  // Expansion resolves files and supplies the effective ordered directives here.
  const guidance=Array.isArray(raw.directives)&&raw.directives.every(x=>typeof x==='string')?raw.directives as string[]:undefined;
  let labels:string[]|undefined;
  const labelValues=kind==='switch'?(mapping(row.cases)?Object.keys(row.cases):[]):kind==='decide'?raw.choices:undefined;
  if(labelValues!==undefined){
    if(!validControlLabels(labelValues))throw Error(path+': expected 2 to 100 unique safe labels');
    labels=labelValues;
  }
  // Check the same serialized question and choices that a native provider receives.
  try {aiJson({instruction:raw.ai,labels:labels??[]},new Set(),65536);}
  catch {throw Error(path+': expected public control text and choices within the wire limit');}
  if(credentialLiteral.test(raw.ai)||literalCredential(raw.ai)||
      guidance?.some(entry=>credentialLiteral.test(entry)||literalCredential(entry)))
    throw Error(path+': expected public control text and guidance');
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
  if(bounded&&(!Number.isSafeInteger(maxAttempts)||Number(maxAttempts)<1||Number(maxAttempts)>30))throw Error(path+': expected an integer attempt bound from 1 to 30');
  if((kind==='while'||kind==='until')&&row.steps!==undefined&&row.do!==undefined)throw Error(path+': choose one loop body');
  if((kind==='while'||kind==='until')&&!Array.isArray(row.steps??row.do))throw Error(path+': expected loop steps');
  if(bounded&&(executor==='http'||options.refresh!==undefined)){
    const refresh=options.refresh;
    const address=mapping(refresh)?refresh.url:undefined;
    const url=typeof address==='string'&&address.length<=2048&&/^https?:\/\/[^/]/i.test(address)&&
      !/[\s\\#]|\$\{|^https?:\/\/[^/?]*@/i.test(address)?URL.parse(address):null;
    if(!mapping(refresh)||!url||!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash||
      (refresh.method!==undefined&&refresh.method!=='GET'&&refresh.method!=='HEAD')||
      Object.keys(refresh).some(k=>!controlFields.refresh.includes(k)))
      throw Error(path+': HTTP control requires a bodyless GET or HEAD refresh');
  }
  const timeoutMs=bounded?duration(options.timeout,path+'.timeout'):undefined;
  const intervalMs=bounded?(options.interval===undefined?1000:duration(options.interval,path+'.interval')):undefined;
  return {kind,path,id,question:raw.ai,...(mode&&{mode}),...(modeSource&&{modeSource}),...(guidance?.length&&{guidance}),...(labels&&{labels}),...(bounded&&{maxAttempts:Number(maxAttempts),timeoutMs,intervalMs}),...(kind==='decide'&&{destination:row.save as string})};
}

// Requests from a native adapter are validated by the host. DecisionReply travels back to it.
export type {ControlRequestFrame as ControlFrame} from './api-native-control.js';

export type PlannedControl = ControlNode & {
  controlVersion:1;
  evidence:'page'|'http';
  children:string[];
  refresh?:{url:string;method:'GET'|'HEAD'};
};

/** The reviewed public instruction sent to a live provider and grant broker. */
export function controlInstruction(node:Pick<ControlNode,'question'|'guidance'|'path'>){
  const instruction=[...(node.guidance??[]),node.question].join('\n');
  if(instruction.length>2000||instruction.includes('${')||credentialLiteral.test(instruction)||literalCredential(instruction))
    throw Error(node.path+': expected static public control text within 2000 characters including guidance');
  return instruction;
}

// The negotiated v3 node predates authoring modes. Its question binds the
// complete runtime instruction, including ordered public guidance.
export function brokerControlNode(node:PlannedControl):PlannedControl{
  const {mode,modeSource,guidance,...wire}=node;
  return {...wire,question:controlInstruction(node)};
}

/** The steps that leave a reply for a question to read. */
export type ReplyStep='request'|'websocket'|'grpc'|'call';
const replySteps:readonly ReplyStep[]=['request','websocket','grpc','call'];
const replyKind=(row:Record<string,unknown>)=>replySteps.find(key=>row[key]!==undefined);
/**
 * The step whose reply a question reads: the one right before it, not counting decisions. Any other step leaves nothing to read.
 * This is the only place that says which rules a question can have, so it never depends on what a visit saw.
 */
export function replyStep(items:readonly unknown[],index:number):ReplyStep|undefined {
  for(let at=index-1;at>=0;at--){
    const row=items[at];
    if(!mapping(row)||row.decide!==undefined)continue;
    return replyKind(row);
  }
}

/** Flatten the expanded tree in authored order. IDs do not depend on execution visits. */
export function controlTree(steps:unknown[],executor:string,
  sources?:Record<string,import('./flows.js').FlowSource>,onError?:(path:string,message:string)=>never,
  evidenceOrigins?:Map<string,string>,replies?:boolean):PlannedControl[] {
  const nodes:PlannedControl[]=[];
  const ids=new Set<string>();
  function visit(items:unknown[],base:string,knownOrigin?:string){
    let request:{url:unknown;path:string}|undefined;
    for(const [index,value] of items.entries()){
      if(!mapping(value))continue;
      const path=base+'['+index+']';
      const children=childSlots(value);
      try {
        const node=controlNode(value,path,executor);
        if(node){
          if(executor==='journey'&&request&&!replies)throw Error(path+': select the http or browser executor for AI evidence');
          if(nodes.length>=100)throw Error(path+': expected at most 100 control nodes');
          if(ids.has(node.id))throw Error(path+': duplicate control ID '+node.id);
          ids.add(node.id);
          const raw=node.kind==='waitFor'&&mapping(value.waitFor)?value.waitFor.refresh:value.refresh;
          let refresh:PlannedControl['refresh'];
          if(mapping(raw)&&typeof raw.url==='string') refresh={url:raw.url,method:raw.method==='HEAD'?'HEAD':'GET'};
          if(executor==='http'){
            // resolveFlows assigns one stack per call, even for two invocations of the same file.
            if(!node.maxAttempts&&(!request||sources?.[request.path]?.calls!==sources?.[path]?.calls))
              throw Error(path+': HTTP decisions need a preceding request'+(replies?', WebSocket, gRPC or plugin step':'')+' in the same step list');
            // Runtime checks resolved bindings and redirects against the actual response.
            if(knownOrigin){
              if(refresh&&knownOrigin!==new URL(refresh.url).origin)
                throw Error(path+': HTTP refresh must use the same origin as the preceding request');
              // Keep literal evidence origins private to the worker. The broker still
              // checks the actual response origin at each visit after redirects.
              if(!refresh)evidenceOrigins?.set(path,knownOrigin);
            }
          }else if(refresh)throw Error(path+': refresh requires an HTTP executor');
          // A question in a browser journey after a reply reads that reply, as an HTTP plan does.
          nodes.push({...node,controlVersion:1,evidence:executor==='http'||executor==='journey'&&request?'http':'page',children:children.map(slot=>slot.key),...(refresh&&{refresh})});
        }
      } catch(error) {
        if(onError)onError(path,(error as Error).message);
        throw error;
      }
      for(const slot of children)visit(slot.steps,path+'.'+slot.key,knownOrigin);
      if(mapping(value.request)){
        request={url:value.request.url,path};
        knownOrigin=typeof request.url==='string'&&!request.url.includes('${')?URL.parse(request.url)?.origin:undefined;
      }
      else if(replies&&value.decide===undefined&&replyKind(value)){
        // A WebSocket, gRPC or plugin step has no origin that a refresh could check.
        request={url:undefined,path};
        knownOrigin=undefined;
      }
      else if(executor==='http'&&value.ai!==undefined){
        const ai=mapping(value.ai)?value.ai:{instruction:value.ai};
        if(ai.action==='request'&&(ai.mode??value.mode)!=='runtime'){
          // Verify actual origins after the requests have been generated.
          request={url:undefined,path};
          knownOrigin=undefined;
        }else if(ai.compiled!==undefined||ai.allow!==undefined||ai.action!==undefined&&ai.action!=='assert')request=undefined;
      }else if(value.decide===undefined)request=undefined;
    }
  }
  visit(steps,'steps');
  return nodes;
}

// Bindings are host-created and cannot be authored in journey YAML.
type PreparedAssertion={path:string;predicate:import('./predicate.js').Predicate};
const assertions=new WeakMap<object,PreparedAssertion>();
export function bindHttpAssertion(row:object,binding:PreparedAssertion):void { assertions.set(row,binding); }
export function preparedHttpAssertion(row:object){return assertions.get(row);}

export type PreparedControl = {mode:'compiled'; predicate:import('./predicate.js').Predicate}|{mode:'runtime';predicate?:undefined};
const preparedControls = new WeakMap<object,PreparedControl>();
export function bindPreparedControl(row:object, binding:PreparedControl):void { preparedControls.set(row,binding); }
export function preparedControl(row:object):PreparedControl|undefined { return preparedControls.get(row); }

export function rebindPreparedControl(source:object, destination:object):void {
  const assertion=assertions.get(source);
  if(assertion)assertions.set(destination,assertion);
  const binding=preparedControls.get(source);
  if(binding) preparedControls.set(destination,binding);
}

// Offline plan projections cannot authorize execution.
const projections=new WeakMap<object,PreparedControl>();
export function projectControl(row:object,value:PreparedControl){projections.set(row,value);}
export function projectedControl(row:object){return projections.get(row);}
