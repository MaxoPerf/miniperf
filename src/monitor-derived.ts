import type {GapReason,MonitoringOptions,MonitoringSample} from './services/monitoring.js';

export interface DerivedRule {label:string;metric:string;op:'ratio'|'difference'|'sum';unit:MonitoringSample['unit'];of:[{source:string;metric:string},{source:string;metric:string}]}
const ops={ratio:(a:number,b:number)=>a/b,difference:(a:number,b:number)=>a-b,sum:(a:number,b:number)=>a+b};
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** Strict shape check shared by include resolution and the running service. */
export function derivedRules(input:unknown):DerivedRule[] {
  if(input===undefined)return [];
  if(!Array.isArray(input)||input.length>100)throw Error('Invalid derived signals');
  return input.map(row=>{
    if(!object(row)||Object.keys(row).some(k=>!['label','metric','op','unit','of'].includes(k)))throw Error('Invalid derived signal');
    const {label,metric,op,unit,of}=row;
    if(typeof label!=='string'||typeof metric!=='string'||typeof op!=='string'||!Object.hasOwn(ops,op)||typeof unit!=='string')throw Error('Invalid derived signal');
    if(!Array.isArray(of)||of.length!==2||of.some(i=>!object(i)||typeof i.source!=='string'||typeof i.metric!=='string'))throw Error('Invalid derived signal inputs');
    return {label,metric,op:op as DerivedRule['op'],unit:unit as DerivedRule['unit'],of:of.map(i=>({source:(i as {source:string}).source,metric:(i as {metric:string}).metric})) as DerivedRule['of']};
  });
}

/** Emit each derived signal whenever one of its inputs reports and both have a current value. */
export function withDerived(rules:DerivedRule[],options:MonitoringOptions):MonitoringOptions {
  if(!rules.length||!options.onMonitoring)return options;
  const key=(source:string,metric:string)=>source+'\0'+metric;
  const last=new Map<string,MonitoringSample>();
  const using=(source:string,metric:string)=>rules.filter(r=>r.of.some(i=>i.source===source&&i.metric===metric));
  return {
    ...options,
    async onMonitoring(sample){
      await options.onMonitoring!(sample);
      last.set(key(sample.source,sample.metric),sample);
      for(const rule of using(sample.source,sample.metric)){
        const a=last.get(key(rule.of[0].source,rule.of[0].metric)),b=last.get(key(rule.of[1].source,rule.of[1].metric));
        if(!a||!b)continue;
        const value=ops[rule.op](a.value,b.value);
        if(!Number.isFinite(value)){options.onMonitoringGap?.(rule.label,rule.metric,'malformed');continue;}
        await options.onMonitoring!({source:rule.label,metric:rule.metric,ts:Math.max(a.ts,b.ts),value,unit:rule.unit});
      }
    },
    onMonitoringGap(source:string,metric:string,reason?:GapReason){
      options.onMonitoringGap?.(source,metric,reason);
      // An input without a current reading must not keep the derived signal passing on stale values.
      last.delete(key(source,metric));
      for(const rule of using(source,metric))options.onMonitoringGap?.(rule.label,rule.metric,'missing');
    }
  };
}
