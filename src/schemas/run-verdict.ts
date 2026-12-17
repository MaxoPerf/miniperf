/** A criterion's position in the effective configuration, without user-authored text. */
export type CriterionPosition = {rule:number; execution?:number};
export type RunVerdict =
  | {status:'completed'; exit_code:0; reason:'completed'}
  | {status:'completed'; exit_code:0; reason:'criterion_stop'; criterion:CriterionPosition}
  | {status:'failed'; exit_code:3; reason:'criterion_failed'; criterion:CriterionPosition}
  | {status:'failed'; exit_code:1; reason:'run_error'}
  | {status:'interrupted'; exit_code:1; reason:'interrupt'}
  | {status:'interrupted'; exit_code:null; reason:'termination'; signal:'SIGTERM'};
export type InspectionVerdict = RunVerdict | {status:'unavailable'};
export type StreamHashes = {kpi:string; error:string; untimed?:string};

function object(properties:Record<string,unknown>,required = Object.keys(properties)) {
  return {type:'object',properties,required,additionalProperties:false};
}
const position = {type:'integer', minimum:1, maximum:Number.MAX_SAFE_INTEGER};
const criterion = object({rule:position,execution:position},['rule']);
function verdict(status:string,exitCode:number|null,reason:string,extra:Record<string,unknown> = {}) {
  return object({status:{const:status},exit_code:{const:exitCode},reason:{const:reason},...extra});
}
const cases = [
  verdict('completed',0,'completed'), verdict('completed',0,'criterion_stop',{criterion}),
  verdict('failed',3,'criterion_failed',{criterion}), verdict('failed',1,'run_error'),
  verdict('interrupted',1,'interrupt'), verdict('interrupted',null,'termination',{signal:{const:'SIGTERM'}}),
];
export const inspectionVerdictSchema = {oneOf:[...cases,object({status:{const:'unavailable'}})]};
const common = {schema_version:{const:'1.0.0'}, artifact_id:{type:'string',pattern:'^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'}};
const hash = {type:'string',pattern:'^[0-9a-f]{64}$'};
export const runRecordSchema = {
  $schema:'https://json-schema.org/draft/2020-12/schema', $id:'urn:miniperf:saved-run-record:1.0.0',
  title:'Local run identity and finalized process verdict',
  oneOf:[
    object({...common,kind:{const:'identity'}}),
    object({...common,kind:{const:'final'},streams:object({kpi:hash,error:hash,untimed:hash},['kpi','error']),verdict:{oneOf:cases}}),
  ],
};
