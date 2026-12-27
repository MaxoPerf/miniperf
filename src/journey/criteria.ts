import {criterionConfig,parseCriterion,peakOfRun,type CriterionConfig} from '../criteria.js';
import {isObject} from '../plan.js';
import {countSteps,fields as record,list,type Journey} from './project.js';
import {labelPattern} from './labels.js';
import {isQuestion} from './control.js';

const fields=new Set(['subject','condition','threshold','tier','label','logic','timeframe','stop','fail','message']);
const subjects=/^(p(?:100(?:\.0+)?|\d{1,2}(?:\.\d+)?)|avg-rt|avg-lt|avg-ct|stdev-rt|bytes|hits|throughput|concurrency|succ(?:ess(?:es)?)?|fail(?:ure(?:s)?)?|rc.+)$/;

export interface RefusedRule {at:(string|number)[];message:string}

// Steps files read the workload grammar, as text or as a mapping. A rule with a time window or `stop` is judged while the run goes on, the others at its end.
export function journeyCriteria(reporting:unknown):CriterionConfig[] {
  if(reporting===undefined) return [];
  if(!Array.isArray(reporting)||!reporting.length) throw Error('reporting must contain passfail criteria');
  const rules:CriterionConfig[]=[],refused:RefusedRule[]=[];
  let number=0;
  for(const [i,entry] of reporting.entries()){
    if(!isObject(entry)||entry.module!=='passfail'||Object.keys(entry).some(k=>k!=='module'&&k!=='criteria')||
        !Array.isArray(entry.criteria)||!entry.criteria.length)
      throw Error('Journey reporting requires module: passfail and a nonempty criteria list');
    for(const [j,rule] of entry.criteria.entries()){
      const where='Journey criterion '+ ++number;
      try{rules.push(journeyCriterion(rule,where));}
      catch(error){
        const {message}=error as Error;
        refused.push({at:['reporting',i,'criteria',j],message:message.startsWith(where)?message:where+': '+message});
      }
    }
  }
  if(refused.length)throw Object.assign(Error(refused.map(rule=>rule.message).join('\n')),{refused});
  return rules;
}

function journeyCriterion(rule:unknown,where:string):CriterionConfig {
  const written=typeof rule==='string';
  if(!written&&!isObject(rule))throw Error(where+' requires text or a mapping of supported criterion fields');
  const extra=written?undefined:Object.keys(rule as object).find(k=>!fields.has(k));
  if(extra!==undefined)throw Error(where+': '+(extra==='optional'?'optional works only in workload files. Remove it.':
    'unknown key '+extra+'. Supported here: '+[...fields].join(', ')+'.'));
  const config=(written?criterionConfig(rule):rule) as unknown as CriterionConfig;
  if(!(typeof config.threshold==='number'||typeof config.threshold==='string'&&config.threshold.length<=128)||
      (config.message!==undefined&&typeof config.message!=='string'))
    throw Error(where+' requires a numeric or unit-bearing threshold and an optional text message');
  if(typeof config.subject!=='string'||!subjects.test(config.subject))
    throw Error(where+': journey rules use p0 to p100, avg-rt, avg-lt, avg-ct, stdev-rt, bytes, hits, throughput, concurrency, succ, fail or rc.');
  if(config.subject==='concurrency'&&!/^\d+(\.\d+)?$/.test(String(config.threshold)))
    throw Error(where+': concurrency takes a number of users such as 50.');
  const c=parseCriterion(config);
  if(c.tier==='step')throw Error(where+': use tier transaction or request.');
  return config.subject==='concurrency'?{...config,[peakOfRun]:true}:config;
}

/** In text, a rule without an action means "stop" to the parser. Only a written action asks a steps run to stop early. */
export const withStops=(rules:readonly CriterionConfig[]):CriterionConfig[]=>
  rules.map(rule=>({...rule,stop:rule.stop===true&&rule.actionWritten!==false}));

/** A scenario whose top-level steps are all transactions, also inside an `if`, has no sample of its own. */
export function transactionOnly(steps:unknown[]):boolean {
  return steps.length>0&&steps.every(step=>{
    const row=record(step,'step');
    const branch=(steps:unknown)=>{const rows=list(steps??[],'branch');return !rows.length||transactionOnly(rows);};
    return row.transaction!==undefined||
      row.then!==undefined&&!isQuestion(row.if)&&branch(row.then)&&branch(row.else)||
      typeof row.repeat==='number'&&row.repeat>0&&transactionOnly(list(row.steps??row.do,'steps'));
  });
}

// The names samples can carry. English steps get theirs when they are compiled, so before that they may be either.
function sampleNames(plans:Journey[]) {
  const transactions=new Set<string>(),requests=new Set<string>(),english=new Set<string>();
  let sends=false;
  for(const plan of plans){
    if(!transactionOnly(plan.steps))transactions.add(plan.name);
    countSteps(plan.steps,(row,kind)=>{
      const name=row.label??row.id;
      const add=(set:Set<string>)=>{if(name!==undefined)set.add(String(name));};
      if(kind==='transaction')transactions.add(String(row.transaction));
      else if(kind==='request'||kind==='websocket'||kind==='grpc'||row.refresh!==undefined){sends=true;add(requests);}
      else if(kind==='ai'){sends=true;add(english);}
    },plan.name);
  }
  return {transactions,requests,english,sends};
}

/** Whether a `fail` rule counts this sample. A step that fails inside one does not end its user. */
export const toleratedBy=(rules:readonly {tier:string;label?:string}[])=>rules.length?(kind:string,label:string)=>
  rules.some(rule=>rule.tier===kind&&(!rule.label||rule.label===label)):undefined;

export interface CriteriaIssue {index:number;label?:string;message:string}

/** Choose the sample each rule reads. A rule that can match nothing is an issue, reported before traffic. */
export function resolveCriteria(rules:CriterionConfig[],plans:Journey[]):{rules:CriterionConfig[];issues:CriteriaIssue[]} {
  const {transactions,requests,english,sends}=sampleNames(plans);
  const templated=[...transactions,...requests,...english].some(name=>name.includes('${'));
  // A label written with references names every value that it can take.
  const named=(names:Set<string>,label:string)=>names.has(label)||[...names].some(name=>name.includes('${')&&labelPattern(name).test(label));
  const request=(label:string)=>named(requests,label)||english.has(label)||english.has(label.replace(/\.\d+$/,''));
  const transaction=(label:string)=>named(transactions,label)||english.has(label);
  const issues:CriteriaIssue[]=[];
  const resolved=rules.map((config,index)=>{
    const {subject,label}=parseCriterion(config);
    const unknown=(found:boolean)=>{
      if(!found&&!templated&&!label.includes('${'))
        issues.push({index,label,message:'No '+(config.tier??'step or transaction')+' is named "'+label+'".'});
    };
    if(subject.startsWith('rc')){
      if(config.tier==='transaction'||label&&named(transactions,label)&&!request(label))
        issues.push({index,message:subject+' works for requests only. Use the label of a request.'});
      else if(!sends)issues.push({index,message:subject+' needs a request step.'});
      else if(label)unknown(request(label));
      return {...config,tier:'request' as const};
    }
    if(label)unknown(config.tier==='request'?request(label):config.tier?transaction(label):transaction(label)||request(label));
    return !config.tier&&label&&!named(transactions,label)&&request(label)?{...config,tier:'request' as const}:config;
  });
  return {rules:resolved,issues};
}
