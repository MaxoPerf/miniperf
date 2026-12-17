import {workloadExecution} from '../workload-keys.js';
import { isAbsolute } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { durationMs } from '../plan.js';
type Obj = Record<string,unknown>;
const positive = {type:'integer', minimum:1};
const base = { type:'object', properties:{executor:{enum:['k6','jmeter']},scenario:{type:'object',properties:{requests:{type:'array',minItems:1}},required:['requests']},concurrency:positive,'hold-for':{type:['string','number']},iterations:positive},required:['executor','scenario'],additionalProperties:true };
/** Standalone discovery schemas keep legacy arbitrary configuration keys untouched. */
export const controlSchemas = [
  {id:'live-control-config',version:'1.0.0',schema:{...base,$schema:'https://json-schema.org/draft/2020-12/schema',$id:'urn:miniperf:live-control-config:1.0.0',properties:{...base.properties,'live-control':{type:'object',properties:{'max-vus':positive,'plugins-dir':{type:'string'}},additionalProperties:false}},required:[...base.required,'hold-for','live-control']}},
  {id:'cohort-control-config',version:'1.0.0',schema:{...base,$schema:'https://json-schema.org/draft/2020-12/schema',$id:'urn:miniperf:cohort-control-config:1.0.0',properties:{...base.properties,executor:{const:'k6'},'cohort-control':{type:'object',properties:{'max-vus':{type:'integer',minimum:1,maximum:1000}},additionalProperties:false}},required:[...base.required,'iterations','cohort-control']}},
  {id:'vegeta-cohort-control-config',version:'1.0.0',schema:{...base,$schema:'https://json-schema.org/draft/2020-12/schema',$id:'urn:miniperf:vegeta-cohort-control-config:1.0.0',
    properties:{...base.properties,executor:{const:'vegeta'},throughput:{...positive,maximum:1000000},iterations:{...positive,maximum:100000},
      'cohort-control':{type:'object',properties:{'max-vus':{...positive,maximum:64}},additionalProperties:false}},
    required:[...base.required,'throughput','iterations','cohort-control']}},
  {id:'locust-live-control-config',version:'1.0.0',schema:{...base,$schema:'https://json-schema.org/draft/2020-12/schema',$id:'urn:miniperf:locust-live-control-config:1.0.0',
    properties:{executor:{const:'locust'},scenario:{type:'object',properties:{script:{type:'string',minLength:1,pattern:'\\.py$'}},required:['script'],additionalProperties:false},
      concurrency:{...positive,maximum:1000},'hold-for':{type:['string','number']},'live-control':{type:'object',properties:{'max-vus':{...positive,maximum:1000}},additionalProperties:false},
      iterations:false,'ramp-up':false,throughput:false,processes:false,'cohort-control':false},required:[...base.required,'hold-for','live-control']}},
] as const;
const ajv = new Ajv2020({strict:false,allErrors:true});
const validators: ReturnType<Ajv2020['compile']>[] = [];
function shape(index:number, input:unknown):string[] {
 const validator=validators[index] ??= ajv.compile(controlSchemas[index].schema);
 return validator(input) ? [] : (validator.errors ?? []).map(error=>`${error.instancePath || '/'} ${error.message}`);
}
function record(value:unknown):Obj {return value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : {};}
/** Validate pure configuration semantics; runtime verifies plugins and control registry separately. */
export function validateLiveControlConfig(input:unknown, platform:NodeJS.Platform=process.platform):string[] {
 try { input=workloadExecution(input); } catch(error) { return [(error as Error).message]; }
 const locust=record(input).executor==='locust';
 const errors=shape(locust?3:0,input); if(errors.length)return errors;
 const exec=record(input), scenario=record(exec.scenario), control=record(exec['live-control']);
 const max=Number(control['max-vus'] ?? 1), concurrency=Number(exec.concurrency ?? 1);
 if (!locust && scenario.script !== undefined) errors.push('Live control requires a generated workload');
 if (max < concurrency) errors.push('max-vus must be at least concurrency');
 if (exec.iterations !== undefined) errors.push('Live control does not support iterations');
 try { if(durationMs(exec['hold-for']) <= 0) errors.push('Live control requires positive hold-for'); } catch {errors.push('Invalid hold-for');}
 if (exec.executor === 'k6') {
   if (platform !== 'linux') errors.push('k6 live control requires Linux');
   if (control['plugins-dir'] !== undefined) errors.push('k6 does not support plugins-dir');
 } else if (!locust) {
   if (max > 1000) errors.push('JMeter max-vus cannot exceed 1000');
   if (control['plugins-dir'] !== undefined && (typeof control['plugins-dir'] !== 'string' || !isAbsolute(control['plugins-dir']))) errors.push('JMeter requires an absolute plugins-dir');
 }
 return errors;
}
export function validateCohortControlConfig(input:unknown):string[] {
 try { input=workloadExecution(input); } catch(error) { return [(error as Error).message]; }
 const errors=shape(record(input).executor==='vegeta'?2:1,input); if(errors.length)return errors;
 const exec=record(input), scenario=record(exec.scenario), control=record(exec['cohort-control']);
 if(scenario.script !== undefined) errors.push('Cohort control requires a generated workload');
 if(exec['hold-for'] !== undefined || exec['live-control'] !== undefined) errors.push('Cohort control cannot be combined with hold-for or live-control');
 if(Number(control['max-vus'] ?? 1) < Number(exec.concurrency ?? 1)) errors.push('max-vus must be at least concurrency');
 return errors;
}
