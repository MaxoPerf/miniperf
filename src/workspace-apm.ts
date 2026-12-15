import {isObject} from './plan.js';

type Row=Record<string,unknown>;
const ops:Record<string,string>={above:'>',below:'<','at-least':'>=','at-most':'<='};
const queryKeys=['key','label','unit','preset','service','query','entity-selector'];
const rowKeys=['label','metric','integration','query'];
const ruleKeys=['source','metric','when','policy',...Object.keys(ops)];
const fail=(message:string):never=>{throw Error('Invalid workspace APM reference: '+message);};

export interface WorkspaceApmPlan {
  /** Attachments for `PUT /v1/tests/:id/apm`. */
  attachments:{integrationId:string;queries:Row[]}[];
  /** Criteria rows in the platform's failureCriteria vocabulary, tagged with `message` for ownership. */
  criteria:Row[];
  /** The service list without the references and the criteria that bind to them. */
  services:Row[];
}

/** Marks rows MiniPerf owns, so a later upload can replace them without touching the user's other criteria. */
export const workspaceCriterionTag=(source:string,metric:string,saved=false)=>'miniperf:'+(saved?SAVED:'')+source+'.'+metric;
const SAVED='saved:';
/** A row for a query saved in the console. MiniPerf replaces the criterion but never removes the query. */
export const isSavedCriterion=(message:string)=>message.startsWith('miniperf:'+SAVED);
/** A query with no preset and no text names one already saved on the test's attachment. */
export const isSavedReference=(query:Row)=>query.preset===undefined&&query.query===undefined;

/**
 * A monitor row can point at a workspace APM connection and one of its queries instead of
 * carrying credentials. Such rows are judged by the platform at the end of the run, so each
 * needs an end-of-run threshold. Anything else fails here, before a test is written.
 */
export function extractWorkspaceApm(input:readonly Row[]):WorkspaceApmPlan {
  const out:WorkspaceApmPlan={attachments:[],criteria:[],services:[]};
  const attached=new Map<string,Row[]>();
  const seen=new Set<string>();
  for(const service of input){
    if(service.module!=='monitoring'||service.workspace===undefined){out.services.push(service);continue;}
    const {workspace,criteria,...rest}=service;
    if(!Array.isArray(workspace)||!workspace.length||workspace.length>8)fail('expected 1 to 8 rows');
    const bound=new Set<string>();
    for(const row of workspace as unknown[]){
      if(!isObject(row)||Object.keys(row).some(k=>!rowKeys.includes(k)))fail('unexpected fields');
      const {label,metric,integration}=row as Row,query=(row as Row).query as Row;
      if(typeof label!=='string'||typeof metric!=='string'||!label||!metric)fail('label and metric are required');
      if(typeof integration!=='string'||!/^wapm-[0-9a-f]{10}$/.test(integration))fail('integration must be a wapm- connection id');
      if(!isObject(query)||Object.keys(query).some(k=>!queryKeys.includes(k))||typeof query.key!=='string'||!/^[a-z0-9_]{1,40}$/.test(query.key))
        fail('query needs a key of 1 to 40 lowercase letters, digits or underscores');
      const id=label+'.'+metric;
      if(seen.has(id))fail('duplicate signal '+id);
      seen.add(id);bound.add(id);
      const list=attached.get(integration as string)??[];
      if(list.some(q=>q.key===query.key))fail('query key used twice for one connection');
      const {'entity-selector':entitySelector,...q}=query as Row;
      list.push(entitySelector===undefined?q:{...q,entitySelector});
      attached.set(integration as string,list);
      const rules=(Array.isArray(criteria)?criteria:[]).filter(r=>isObject(r)&&r.source===label&&r.metric===metric) as Row[];
      if(!rules.length)fail(id+' needs an end-of-run criterion');
      for(const rule of rules){
        const picked=Object.keys(ops).filter(k=>rule[k]!==undefined);
        if(Object.keys(rule).some(k=>!ruleKeys.includes(k))||picked.length!==1||typeof rule[picked[0]!]!=='number'||!Number.isFinite(rule[picked[0]!]))
          fail(id+' supports one numeric threshold, when, and policy fail only');
        if(rule.when!=='end'||(rule.policy!==undefined&&rule.policy!=='fail'))fail(id+' needs when: end and policy fail');
        out.criteria.push({enabled:true,signalKind:'apm',subject:'apm-metric',evaluator:'global-backend',endOnly:true,
          scope:{kind:'global'},label:'ANY',condition:ops[picked[0]!],threshold:rule[picked[0]!],unit:null,logic:null,windowSeconds:null,
          action:'continue',status:'failed',cooldownSeconds:0,severity:'error',source:'user',
          apmIntegrationId:integration,apmSignalId:query.key,message:workspaceCriterionTag(label as string,metric as string,isSavedReference(query as Row))});
      }
    }
    if(out.criteria.length>8)fail('at most 8 criteria per run');
    // Criteria that do not bind to a reference stay local and are rejected for a hosted run as before.
    const left=(Array.isArray(criteria)?criteria:[]).filter(r=>!(isObject(r)&&bound.has(r.source+'.'+r.metric)));
    const remaining={...rest,...(left.length?{criteria:left}:{})};
    if(Object.keys(remaining).some(k=>k!=='module'&&k!=='run-at'))out.services.push(remaining);
  }
  for(const [integrationId,queries] of attached)out.attachments.push({integrationId,queries});
  return out;
}
