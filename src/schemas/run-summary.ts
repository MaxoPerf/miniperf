// The summary a local run saves beside its results. It never holds a value found in a response.
type Schema = Record<string, unknown>;
const object = (required: string[], properties: Schema) => ({type:'object', properties, required, additionalProperties:false});
const text = {type:'string'};
const count = {type:'integer', minimum:0};
const position = {type:'integer', minimum:1};

export const runSummarySchema = {
  $schema:'https://json-schema.org/draft/2020-12/schema', $id:'urn:miniperf:run-summary:1.0.0', title:'Local run summary',
  ...object(['schemaVersion','project','startedAt','durationMs','criteria'], {
    schemaVersion:{const:'1.0.0'}, project:text, target:text, users:count, startedAt:text,
    durationMs:{type:'integer', minimum:0, 'x-unit':'milliseconds'},
    criteria:{type:'array', items:object(['rule','position','status','actual','unit'], {
      rule:text, position:object(['rule'], {rule:position, execution:position}),
      status:{enum:['ok','failed','notice','no data','not checked']},
      actual:{type:['number','null']}, unit:{enum:['s','%','bytes','count']}, monitor:{const:true}})},
    failures:{type:'array', items:object(['step','path','file','scenario','action','elapsedMs','reason','count'], {
      step:text, path:text, file:text, line:position, scenario:text, action:text, status:count,
      elapsedMs:{type:'number', minimum:0, 'x-unit':'milliseconds'}, subject:text, reason:text, expected:text, count:position})},
  }),
};
