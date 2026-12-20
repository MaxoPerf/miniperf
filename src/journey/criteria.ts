import {parseCriterion, type CriterionConfig} from '../criteria.js';
import {isObject} from '../plan.js';

const fields=new Set(['subject','condition','threshold','tier','label','logic','timeframe','stop','fail','message']);

// Keep the workload grammar for the supported final transaction checks. A mapping
// keeps a multi-character operator separate from the exact transaction label.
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
      if(!isObject(rule)||Object.keys(rule).some(k=>!fields.has(k)))
        throw Error(where+' requires a mapping of supported criterion fields');
      if(!(typeof rule.threshold==='number'||typeof rule.threshold==='string'&&rule.threshold.length<=128)||
          (rule.message!==undefined&&typeof rule.message!=='string')||
          (rule.timeframe!==undefined&&rule.timeframe!==0))
        throw Error(where+' requires a numeric or unit-bearing threshold, optional text message and no time window');
      const config=rule as unknown as CriterionConfig;
      const c=parseCriterion(config);
      if(c.tier!=='transaction'||c.stop||!c.fail||!['p100','hits','fail'].includes(c.subject))
        throw Error(where+' requires cumulative transaction p100, hits or fail with stop: false and fail: true');
      rules.push(config);
    }
  }
  return rules;
}
