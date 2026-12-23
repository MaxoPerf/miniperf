import {criterionConfig,parseCriterion,type CriterionConfig} from '../criteria.js';
import {isObject} from '../plan.js';
import {countSteps,fields as record,list,type Journey} from './project.js';

const fields=new Set(['subject','condition','threshold','tier','label','logic','timeframe','stop','fail','message']);
const subjects=/^(p(?:100(?:\.0+)?|\d{1,2}(?:\.\d+)?)|avg-rt|stdev-rt|hits|succ(?:ess(?:es)?)?|fail(?:ure(?:s)?)?|rc.+)$/;

// Journeys read the workload grammar, as text or as a mapping. Rules are checked once, at the end of the run.
export function journeyCriteria(reporting:unknown):CriterionConfig[] {
  if(reporting===undefined) return [];
  if(!Array.isArray(reporting)||!reporting.length) throw Error('reporting must contain passfail criteria');
  const rules:CriterionConfig[]=[];
  for(const entry of reporting){
    if(!isObject(entry)||entry.module!=='passfail'||Object.keys(entry).some(k=>k!=='module'&&k!=='criteria')||
        !Array.isArray(entry.criteria)||!entry.criteria.length)
      throw Error('Journey reporting requires module: passfail and a nonempty criteria list');
    for(const rule of entry.criteria){
      const where='Journey criterion '+(rules.length+1);
      const written=typeof rule==='string';
      if(!written&&(!isObject(rule)||Object.keys(rule).some(k=>!fields.has(k))))
        throw Error(where+' requires text or a mapping of supported criterion fields');
      const config=(written?criterionConfig(rule as string):rule) as CriterionConfig;
      if(!(typeof config.threshold==='number'||typeof config.threshold==='string'&&config.threshold.length<=128)||
          (config.message!==undefined&&typeof config.message!=='string'))
        throw Error(where+' requires a numeric or unit-bearing threshold and an optional text message');
      if(config.timeframe!==undefined&&config.timeframe!==0)
        throw Error(where+': journey rules are checked at the end of the run. Remove the time window.');
      if(config.subject==='bytes')throw Error(where+': bytes is not measured in journeys.');
      if(config.subject==='avg-lt')throw Error(where+': avg-lt is not measured for every step in journeys. Use avg-rt.');
      if(typeof config.subject!=='string'||!subjects.test(config.subject))
        throw Error(where+': journey rules use p0 to p100, avg-rt, stdev-rt, hits, succ, fail or rc.');
      const c=parseCriterion(config);
      if(c.tier==='step')throw Error(where+': use tier transaction or request.');
      // In text, a rule without an action means "stop" to the parser. Only a written one asks to stop early.
      if(written?config.actionWritten&&config.stop:config.stop===true)
        throw Error(where+': journey rules are checked at the end of the run. Remove stop.');
      if(!c.fail)throw Error(where+': a journey rule always decides the result. Remove as non-failed.');
      rules.push(config);
    }
  }
  return rules;
}

/** A scenario whose top-level steps are all transactions has no sample of its own. */
export function transactionOnly(steps:unknown[]):boolean {
  return steps.length>0&&steps.every(step=>{
    const row=record(step,'step');
    return row.transaction!==undefined||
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

export interface CriteriaIssue {index:number;label?:string;message:string}

/** Choose the sample each rule reads. A rule that can match nothing is an issue, reported before traffic. */
export function resolveCriteria(rules:CriterionConfig[],plans:Journey[]):{rules:CriterionConfig[];issues:CriteriaIssue[]} {
  const {transactions,requests,english,sends}=sampleNames(plans);
  const templated=[...transactions,...requests,...english].some(name=>name.includes('${'));
  const request=(label:string)=>requests.has(label)||english.has(label)||english.has(label.replace(/\.\d+$/,''));
  const transaction=(label:string)=>transactions.has(label)||english.has(label);
  const issues:CriteriaIssue[]=[];
  const resolved=rules.map((config,index)=>{
    const {subject,label}=parseCriterion(config);
    const unknown=(found:boolean)=>{
      if(!found&&!templated&&!label.includes('${'))
        issues.push({index,label,message:'No '+(config.tier??'step or transaction')+' is named "'+label+'".'});
    };
    if(subject.startsWith('rc')){
      if(config.tier==='transaction'||label&&transactions.has(label)&&!request(label))
        issues.push({index,message:subject+' works for requests only. Use the label of a request.'});
      else if(!sends)issues.push({index,message:subject+' needs a request step.'});
      else if(label)unknown(request(label));
      return {...config,tier:'request' as const};
    }
    if(label)unknown(config.tier==='request'?request(label):config.tier?transaction(label):transaction(label)||request(label));
    return !config.tier&&label&&!transactions.has(label)&&request(label)?{...config,tier:'request' as const}:config;
  });
  return {rules:resolved,issues};
}
