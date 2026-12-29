import {publishedPredicate,publishedAnyPredicate} from './journey-rule.js';
import {lockSchema} from '../journey/artifacts.js';
import {decisionFields,decisionGrant,reviewedControls} from './cloud-controls.js';
import {addedProjectEvents} from '../journey/declarations.js';
import {exactTemplate} from '../journey/header-template.js';
import {isBrowserDriver,isNativeApiEngine} from '../journey/project.js';
import {freeAllowanceSchemas} from './mcp-free-allowance.js';
import {withYamlAliases} from './yaml-aliases.js';
import {journeyOutputs,controlJourneyOutputs,modeJourneyOutputs,compileLinesOutput} from './journey-output.js';
import {childSlots,controlNode,isQuestion} from '../journey/control.js';
import {formerSentence,isPromptQuestion,normalizePromptStep} from '../journey/prompt-source.js';
import {runtimeSequence} from '../journey/runtime-sequence.js';
import {actionSequence,runtimeAction} from '../journey/twin.js';
import {apiIntentRequest,runtimeRequestGrant} from '../journey/api-request-intent.js';
import {condition} from '../journey/conditions.js';
import {criterionConfig} from '../criteria.js';
import {normalizeProjectKeys} from '../journey/yaml-keys.js';
import {scalarSelectors,controlSelectors,journeyContracts, runtimeAssertion} from './journey.js';
import {debugSchemas,aiDebugSchemas} from './mcp-debug.js';
import {inspectionVerdictSchema,runRecordSchema} from './run-verdict.js';
import {runSummarySchema} from './run-summary.js';
import {criteriaResultsSchema} from './criteria-results.js';
import type {InferenceRequest, InferenceEvent} from '@maxoperf/miniperf-sdk';
import {inferenceSchemas, inferenceRequestErrors, inferenceEventErrors} from './inference.js';
import {remainingResponseCodes, validateResponseCodes, type ResponseCodes} from '../kpi-response-codes.js';
import type { SampleKind } from '../results.js';
import {readGauges, type GaugeRow} from '../kpi-gauges.js';
import { outcomeSegmentErrors } from '../outcome-segments.js';
import { mcpReadToolSchema } from '@maxoperf/miniperf-sdk';
import {cloudSchemas,cloudReviewV13,cloudReviewV12,cloudReviewV11,legacyCloudReview,legacyCloudStatus,legacyCloudTransfer} from './mcp-cloud.js';
import {operatorSchemas} from './mcp-operator.js';
import {dataFormats} from './data-formats.js';
import {z} from 'zod';
import { controlSchemas } from './control-config.js';
export { validateLiveControlConfig, validateCohortControlConfig } from './control-config.js';
export {decisionReplySchema} from './decision-reply.js';
import { createHash } from 'node:crypto';
import { Ajv2020 } from 'ajv/dist/2020.js';

type Schema = Record<string, unknown>;
type Version = `${number}.${number}.${number}`;
export type BodyAvailability = 'captured' | 'known_empty' | 'unavailable';
export interface BodySide {
  headers: Record<string, string>; body_text: string | null; body_truncated: boolean;
  body_bytes: number | null; body_encoding: string; body_content_type: string | null;
  body_availability?: BodyAvailability;
}
export interface ErrorBodyItem {
  schema_version: 1; scenario_id: string; scenario_ref: string; executor: string;
  sample_kind?: SampleKind; step_label?: string;
  label_id: string; sample_label: string | null; role: 'first' | 'last' | 'last_n';
  role_index: number; timestamp: number; duration_ms: number | null; response_code: string;
  response_message: string | null; error_key: string; capture_source: string;
  request: BodySide & { method: string; url: string | null };
  response: BodySide & { status: number | null };
}
const str = { type: 'string' };
const nullableString = { type: ['string', 'null'] };
const nullableNumber = { type: ['number', 'null'] };
const sideProperties = {
  headers: { type: 'object', additionalProperties: str }, body_text: nullableString,
  body_truncated: { type: 'boolean' }, body_bytes: nullableNumber,
  body_encoding: str, body_content_type: nullableString,
};
const sideRequired = Object.keys(sideProperties);
function evidenceSchema(version: Version): Schema {
  const availability = version !== '1.0.0' ? { body_availability: { type: 'string', enum: ['captured', 'known_empty', 'unavailable'], 'x-since': '1.1.0' } } : {};
  const side = (extra: Schema) => ({ type: 'object', properties: { ...sideProperties, ...availability, ...extra }, required: [...sideRequired, ...Object.keys(extra)], additionalProperties: true });
  const properties = {
    schema_version: { const: 1 }, scenario_id: str, scenario_ref: str, executor: str,
    label_id: str, sample_label: nullableString, role: { enum: ['first', 'last', 'last_n'] },
    role_index: { type: 'integer', minimum: 0, maximum: 4 }, timestamp: { type: 'number', 'x-unit': 'epoch milliseconds' },
    duration_ms: { ...nullableNumber, 'x-unit': 'milliseconds' }, response_code: str,
    response_message: nullableString, error_key: str,
    request: side({ method: str, url: nullableString }), response: side({ status: nullableNumber }), capture_source: str,
  };
  const scope = version === '1.2.0' ? {
    sample_kind: {enum:['transaction','step','request'], description:'Native sample tier. Historical exchanges without a tier belong to the transaction view.', 'x-since':'1.2.0'},
    step_label: {type:'string', description:'Native step dimension for an explicitly tiered exchange. An absent or empty label denotes no step.', 'x-since':'1.2.0'},
  } : {};
  return { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: `urn:miniperf:error-body-item:${version}`, title: 'Failed exchange evidence', type: 'object', properties: {...properties,...scope}, required: Object.keys(properties), additionalProperties: true };
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
const entries: { id: string; version: Version; owner: string; producers: string[]; consumers: string[]; schema: Schema; digest: string; changes: string }[] = (['1.0.0', '1.1.0', '1.2.0'] as const).map(version => {
  const schema = evidenceSchema(version);
  return { id: 'error-body-item', version, owner: 'miniperf', producers: ['capture adapters'], consumers: ['local evidence readers'], schema, digest: `sha256:${createHash('sha256').update(JSON.stringify(schema)).digest('hex')}`, changes: version === '1.0.0' ? 'Initial numeric v1 evidence format' : version === '1.1.0' ? 'Add optional per-side body availability' : 'Add optional native sample tier and step label to exchange roles.' };
});
const stringArray = { type: 'array', items: str };
const sdkSchemas: Record<string, Schema> = {
  'sample-event': { kind: str, timestamp: { type: 'number' } },
  'control-command': { kind: str, revision: { type: 'number' }, correlationId: str, payload: {} },
  'plugin-manifest': { id: str, packageVersion: str, sdkVersion: str, configSchema: { type: 'object' }, hooks: stringArray, sampleKinds: stringArray, controls: stringArray, capabilities: stringArray },
};
for (const [id, properties] of Object.entries(sdkSchemas)) {
  const schema = { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: `urn:miniperf:${id}:1.0.0`, type: 'object', properties, required: Object.keys(properties).filter(key => key !== 'payload'), additionalProperties: true };
  entries.push({ id, version: '1.0.0', owner: 'miniperf-sdk', producers: ['SDK plugins', 'host'], consumers: ['SDK plugins', 'host'], schema, digest: `sha256:${createHash('sha256').update(JSON.stringify(schema)).digest('hex')}`, changes: 'Initial SDK contract' });
}
{
  // 1.1.0 lets a plugin name host capabilities it can run without. A host that lacks one still loads the plugin; an older host ignores the field.
  const properties = { ...sdkSchemas['plugin-manifest'], optionalCapabilities: { ...stringArray, 'x-since': '1.1.0' } };
  const schema = { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'urn:miniperf:plugin-manifest:1.1.0', type: 'object', properties, required: Object.keys(sdkSchemas['plugin-manifest']), additionalProperties: true };
  entries.push({ id: 'plugin-manifest', version: '1.1.0', owner: 'miniperf-sdk', producers: ['SDK plugins', 'host'], consumers: ['SDK plugins', 'host'], schema, digest: `sha256:${createHash('sha256').update(JSON.stringify(schema)).digest('hex')}`, changes: 'Add optional optionalCapabilities: host capabilities a plugin can run without, negotiated at load instead of refusing the plugin.' });
}
{
  const entry = { type: 'object', properties: { name: str, package: str, publisher: str, summary: str, kinds: stringArray, capabilities: stringArray, compatible: str, homepage: str, deprecated: { type: 'boolean' }, supersededBy: str },
    required: ['name', 'package', 'publisher', 'summary', 'kinds', 'capabilities', 'compatible', 'deprecated'], additionalProperties: false };
  const schema = { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'urn:miniperf:plugin-registry-index:1.0.0', type: 'object', properties: { schemaVersion: { const: '1.0.0' }, generated: str, plugins: { type: 'array', items: entry } }, required: ['schemaVersion', 'generated', 'plugins'], additionalProperties: false };
  entries.push({ id: 'plugin-registry-index', version: '1.0.0', owner: 'miniperf', producers: ['plugin registry'], consumers: ['miniperf plugin CLI'], schema, digest: `sha256:${createHash('sha256').update(JSON.stringify(schema)).digest('hex')}`, changes: 'Initial curated plugin registry index: a finding aid, not a trust boundary.' });
}
const inspectSchema = { $schema:'https://json-schema.org/draft/2020-12/schema', $id:'urn:miniperf:inspect-summary:1.0.0', title:'Saved run inspection', type:'object', properties:{ schema_version:{const:'1.0.0'}, filter:{enum:['all','passed','failed_error_code','failed_assertion']}, summary:{type:'object',properties:{count:{type:'integer',minimum:0},selectionUnavailable:{type:'boolean'},timingAvailable:{type:'boolean'},p95Ms:{type:['number','null']},p99Ms:{type:['number','null']}},required:['count','timingAvailable','p95Ms','p99Ms'],additionalProperties:true}, evidence_retained:{type:'boolean'}, evidence:{type:'array',items:{type:'object'}} }, required:['schema_version','filter','summary','evidence_retained'], additionalProperties:true };
entries.push({id:'inspect-summary',version:'1.0.0',owner:'miniperf',producers:['inspect CLI'],consumers:['local automation'],schema:inspectSchema,digest:`sha256:${createHash('sha256').update(JSON.stringify(inspectSchema)).digest('hex')}`,changes:'Initial saved run inspection output'});
const inspectMatchSchema = {
  ...inspectSchema,
  $id: 'urn:miniperf:inspect-summary:1.1.0',
  properties: {
    ...inspectSchema.properties,
    evidence: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          evidence_match: {
            type: 'string',
            enum: ['error_group', 'related_sample'],
            description: 'error_group matches the captured error to the selected error group. related_sample associates the capture with the only observed failure class for its label.',
            'x-since': '1.1.0',
          },
        },
      },
    },
  },
};
entries.push({
  id: 'inspect-summary', version: '1.1.0', owner: 'miniperf',
  producers: ['inspect CLI'], consumers: ['local automation'], schema: inspectMatchSchema,
  digest: `sha256:${createHash('sha256').update(JSON.stringify(inspectMatchSchema)).digest('hex')}`,
  changes: 'Add optional evidence_match to inspected exchanges. The wire discriminator remains 1.0.0.',
});
const inspectTierSchema = {
  ...inspectMatchSchema,
  $id: 'urn:miniperf:inspect-summary:1.2.0',
  properties: {
    ...inspectMatchSchema.properties,
    tier: {
      type: 'string', enum: ['transaction', 'step', 'request'],
      description: 'Explicitly selected sample tier. An omitted tier selects transactions.', 'x-since': '1.2.0',
    },
  },
};
entries.push({
  id: 'inspect-summary', version: '1.2.0', owner: 'miniperf',
  producers: ['inspect CLI'], consumers: ['local automation'], schema: inspectTierSchema,
  digest: `sha256:${createHash('sha256').update(JSON.stringify(inspectTierSchema)).digest('hex')}`,
  changes: 'Add an optional selected sample tier. The wire discriminator remains 1.0.0.',
});
const inspectVerdictSchema = {
  ...inspectTierSchema, $id:'urn:miniperf:inspect-summary:1.3.0',
  properties:{...inspectTierSchema.properties,run_verdict:{...inspectionVerdictSchema,
    description:'Final outcome of the producing CLI invocation, independent of the selected sample population.', 'x-since':'1.3.0'}},
};
for (const [id,version,schema,changes] of [
  ['inspect-summary','1.3.0',inspectVerdictSchema,'Add an optional original CLI verdict. The wire discriminator remains 1.0.0.'],
  ['saved-run-record','1.0.0',runRecordSchema,'Bind the finalized CLI verdict to a local invocation and its retained result streams.'],
] as const) {
  entries.push({id,version,owner:'miniperf',producers:[id === 'inspect-summary' ? 'inspect CLI' : 'runner CLI'],
    consumers:['local inspection'],schema,digest:`sha256:${createHash('sha256').update(JSON.stringify(schema)).digest('hex')}`,changes});
}
const {$schema:_dialect,$id:_id,...runContent}=runSummarySchema;
const inspectRunSchema = {
  ...inspectVerdictSchema, $id:'urn:miniperf:inspect-summary:1.4.0',
  properties:{...inspectVerdictSchema.properties,run:{...runContent,
    description:'The saved run summary of a local run: criteria rows and failed steps.', 'x-since':'1.4.0'}},
};
entries.push({id:'inspect-summary', version:'1.4.0', owner:'miniperf', producers:['inspect CLI'], consumers:['local inspection'],
  schema:inspectRunSchema, digest:`sha256:${createHash('sha256').update(JSON.stringify(inspectRunSchema)).digest('hex')}`,
  changes:'Add an optional run summary. The wire discriminator remains 1.0.0.'});
entries.push({id:'run-summary', version:'1.0.0', owner:'miniperf', producers:['run CLI'], consumers:['local inspection','local automation'],
  schema:runSummarySchema, digest:`sha256:${createHash('sha256').update(JSON.stringify(runSummarySchema)).digest('hex')}`,
  changes:'Initial summary of a local run: criteria rows and failed steps without values from responses.'});
entries.push({id:'criteria-results', version:'1.0.0', owner:'miniperf', producers:['run CLI','journey run'], consumers:['local automation','hosted runner'],
  schema:criteriaResultsSchema, digest:`sha256:${createHash('sha256').update(JSON.stringify(criteriaResultsSchema)).digest('hex')}`,
  changes:'Initial file with the outcome of every pass or fail rule of a run.'});
const scenarioBase = { schema_version: { const: 1 }, scenario_id: str, scenario_ref: str, executor: str, timestamp: { type: ['number', 'string'] }, label: str };
for (const kind of ['kpi', 'error'] as const) {
  const properties: Schema = kind === 'kpi' ? {
    ...scenarioBase, source_kind: { const: 'kpi' }, sample_kind: { enum: ['transaction', 'step', 'request'] },
    outcome: { enum: ['all', 'passed', 'failed_error_code', 'failed_assertion', null, ''] },
    count: { type: 'number', exclusiveMinimum: 0 }, rt_hist: { type: 'object', additionalProperties: { type: 'number' }, 'x-unit': 'milliseconds' },
    ...Object.fromEntries(['sum_rt_ms', 'sumsq_rt_ms', 'min_rt_ms', 'max_rt_ms'].map(key => [key, { type: 'number' }])),
  } : { ...scenarioBase, source_kind: { const: 'error' }, aggregation: { const: '1s' }, sample_count: { type: 'number', exclusiveMinimum: 0 } };
  const required = ['schema_version', 'scenario_id', 'scenario_ref', 'timestamp', 'source_kind', ...(kind === 'kpi' ? ['executor'] : ['aggregation', 'sample_count'])];
  const schema: Schema = { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: `urn:miniperf:scenario-${kind}:1.0.0`, type: 'object', properties, required, additionalProperties: true };
  if (kind === 'kpi') schema.allOf = [{ if: { properties: { outcome: { enum: ['passed', 'failed_error_code', 'failed_assertion'] } }, required: ['outcome'] }, then: { required: ['count', 'sum_rt_ms', 'sumsq_rt_ms', 'min_rt_ms', 'max_rt_ms', 'rt_hist'] } }];
  entries.push({ id: `scenario-${kind}`, version: '1.0.0', owner: 'miniperf', producers: ['runner'], consumers: ['result readers'], schema, digest: `sha256:${createHash('sha256').update(JSON.stringify(schema)).digest('hex')}`, changes: 'Initial numeric v1 scenario result' });
}
const priorKpi = entries.find(entry => entry.id === 'scenario-kpi')!;
const outcomeSegments = {
  type:'array', minItems:1, maxItems:3, 'x-since':'1.1.0',
  description:'Measured subsets of a blended bucket with complete verdict counts and incomplete classification.',
  items:{type:'object', properties:{
    outcome:{enum:['passed','failed_error_code','failed_assertion']}, count:{type:'integer',minimum:1},
    sum_rt_ms:{type:'number',minimum:0,'x-unit':'milliseconds'}, sumsq_rt_ms:{type:'number',minimum:0,'x-unit':'milliseconds squared'},
    min_rt_ms:{type:'number',minimum:0,'x-unit':'milliseconds'}, max_rt_ms:{type:'number',minimum:0,'x-unit':'milliseconds'},
    rt_hist:{type:'object',additionalProperties:{type:'integer',minimum:1},'x-unit':'milliseconds'},
  }, required:['outcome','count','sum_rt_ms','sumsq_rt_ms','min_rt_ms','max_rt_ms','rt_hist'], additionalProperties:true},
};
const retainedKpi = {...priorKpi.schema, $id:'urn:miniperf:scenario-kpi:1.1.0',
  properties:{...priorKpi.schema.properties as Schema, outcome_segments:outcomeSegments}};
entries.push({...priorKpi, version:'1.1.0', schema:retainedKpi, digest:`sha256:${createHash('sha256').update(JSON.stringify(retainedKpi)).digest('hex')}`,
  changes:'Add optional measured outcome_segments on the saved blended row. Managed transport keeps its v1 outcome rows.'});
for (const [id,version,previous] of [['scenario-kpi','1.2.0','1.1.0'],['scenario-error','1.1.0','1.0.0']] as const) {
  const prior=entries.find(entry => entry.id === id && entry.version === previous)!;
  const schema={...prior.schema,$id:`urn:miniperf:${id}:${version}`,properties:{...prior.schema.properties as Schema,
    runner_id:{type:['string','null'],'x-since':version,description:'Recorded source runner identity. Absent or null denotes unpartitioned history.'}}};
  entries.push({...prior,version,schema,digest:`sha256:${createHash('sha256').update(JSON.stringify(schema)).digest('hex')}`,
    changes:'Document optional runner_id on local mixed-source results. Numeric wire discriminator remains 1.'});
}
const previousError = entries.find(entry => entry.id === 'scenario-error' && entry.version === '1.1.0')!;
const scopedError = {...previousError.schema,$id:'urn:miniperf:scenario-error:1.2.0',
  properties:{...previousError.schema.properties as Schema,
    sample_kind:{enum:['transaction','step','request'],'x-since':'1.2.0',description:'Measured sample tier. Historical errors without a tier use the transaction view.'},
    step_label:{type:'string','x-since':'1.2.0',description:'Native step dimension. Empty or absent denotes no step.'},
  }};
entries.push({...previousError,version:'1.2.0',schema:scopedError,
  digest:`sha256:${createHash('sha256').update(JSON.stringify(scopedError)).digest('hex')}`,
  changes:'Document the native tier and step dimension on measured error frequencies.'});
const partitionedKpi = entries.find(entry => entry.id === 'scenario-kpi' && entry.version === '1.2.0')!;
const nativeFields = Object.fromEntries(Object.entries({avg_ct:'seconds',avg_lt:'seconds',bytes:'bytes'}).map(([field,unit]) =>
  [field,{type:['number','null'],minimum:0,'x-since':'1.3.0','x-unit':unit}]));
const measuredKpi = {...partitionedKpi.schema,$id:'urn:miniperf:scenario-kpi:1.3.0',
  properties:{...partitionedKpi.schema.properties as Schema,...nativeFields,
    outcome_segments:{...outcomeSegments,items:{...outcomeSegments.items,properties:{...outcomeSegments.items.properties,...nativeFields}}}}};
entries.push({...partitionedKpi,version:'1.3.0',schema:measuredKpi,
  digest:`sha256:${createHash('sha256').update(JSON.stringify(measuredKpi)).digest('hex')}`,
  changes:'Document optional measured avg_ct and avg_lt in seconds and total received bytes on complete populations.'});
const facetFields = Object.fromEntries(Object.entries({elapsed:'milliseconds',Latency:'milliseconds',Connect:'milliseconds',
  concurrency:'threads',allThreads:'threads',grpThreads:'threads'}).map(([field,unit]) =>
  [field,{type:['number','null'],minimum:0,'x-since':'1.4.0','x-unit':unit}]));
const gaugeFields = {...facetFields,concurrency_partitions:{type:'array',minItems:1,'x-since':'1.4.0',
  description:'Present only with complete sample coverage. Sum each runner and producer’s latest reading by event time, then sequence. The two thread facets alias the total.',
  items:{type:'object',properties:{partition_id:{type:'string',minLength:1},runner_id:{type:'string',minLength:1},
    timestamp_ms:{type:'integer',minimum:0,'x-unit':'epoch milliseconds'},sequence:{type:'integer',minimum:0},value:{type:'number',minimum:0}},
    required:['partition_id','timestamp_ms','sequence','value'],additionalProperties:true}}};
const measuredSegments = measuredKpi.properties.outcome_segments;
const gaugeKpi = {...measuredKpi,$id:'urn:miniperf:scenario-kpi:1.4.0',properties:{...measuredKpi.properties,...gaugeFields,
  outcome_segments:{...measuredSegments,items:{...measuredSegments.items,properties:{...measuredSegments.items.properties,...gaugeFields}}}}};
entries.push({...partitionedKpi,version:'1.4.0',schema:gaugeKpi,
  digest:`sha256:${createHash('sha256').update(JSON.stringify(gaugeKpi)).digest('hex')}`,
  changes:'Add optional measured millisecond and thread facets and concurrency partitions for lossless rollups.'});
const codeCounts = {type:'object',minProperties:1,additionalProperties:{type:'integer',minimum:1},'x-since':'1.5.0',
  description:'Native response code frequencies covering every observation in this population. Keys are opaque native strings.'};
const gaugeSegments = gaugeKpi.properties.outcome_segments;
const codedKpi = {...gaugeKpi,$id:'urn:miniperf:scenario-kpi:1.5.0',properties:{...gaugeKpi.properties,response_code_counts:codeCounts,
  outcome_segments:{...gaugeSegments,items:{...gaugeSegments.items,properties:{...gaugeSegments.items.properties,response_code_counts:codeCounts}}}}};
entries.push({...partitionedKpi,version:'1.5.0',schema:codedKpi,
  digest:`sha256:${createHash('sha256').update(JSON.stringify(codedKpi)).digest('hex')}`,
  changes:'Add optional complete native response-code frequencies to measured populations and outcomes.'});
const answeredCount = {type:'integer',minimum:1,'x-since':'1.6.0',
  description:'Number of samples behind avg_lt, present when some samples have no latency. Weigh avg_lt by it, and by count when absent.'};
const codedSegments = codedKpi.properties.outcome_segments;
const peakReadings = {...codedKpi.properties.concurrency_partitions as Schema,
  description:'Present only with complete sample coverage. Sum each runner and producer’s highest reading of its newest second. The two thread facets alias the total.'};
const answeredKpi = {...codedKpi,$id:'urn:miniperf:scenario-kpi:1.6.0',properties:{...codedKpi.properties,latency_count:answeredCount,concurrency_partitions:peakReadings,
  outcome_segments:{...codedSegments,items:{...codedSegments.items,properties:{...codedSegments.items.properties,latency_count:answeredCount}}}}};
entries.push({...partitionedKpi,version:'1.6.0',schema:answeredKpi,
  digest:`sha256:${createHash('sha256').update(JSON.stringify(answeredKpi)).digest('hex')}`,
  changes:'Add the optional number of samples behind avg_lt. A concurrency partition carries the highest reading of its second.'});
// The original configuration grammar permits arbitrary user and plugin namespaces.
const configSchema = { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'urn:miniperf:config:1.0.0', title: 'Legacy configuration mapping', type: 'object', additionalProperties: true };
entries.push({ id: 'config', version: '1.0.0', owner: 'miniperf', producers: ['configuration authors'], consumers: ['configuration loader'], schema: configSchema, digest: `sha256:${createHash('sha256').update(JSON.stringify(configSchema)).digest('hex')}`, changes: 'Initial legacy configuration grammar' });
const moduleEntry = { type: 'object', properties: { module: str }, required: ['module'], additionalProperties: true };
const planSchema = { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'urn:miniperf:compiled-plan:1.0.0', type: 'object', properties: {
  version: { const: '1.0.0' }, provisioning: str, capacity: { type: 'number' },
  executions: { type: 'array', items: { type: 'object', properties: { executor: str, scenario: { type: 'object' }, settings: { type: 'object' }, delayMs: { type: 'number', 'x-unit': 'milliseconds' }, startAt: str }, required: ['executor', 'scenario', 'settings', 'delayMs'], additionalProperties: true } },
  services: { type: 'array', items: moduleEntry }, reporting: { type: 'array', items: moduleEntry },
}, required: ['version', 'provisioning', 'executions', 'services', 'reporting'], additionalProperties: true };
entries.push({ id: 'compiled-plan', version: '1.0.0', owner: 'miniperf', producers: ['configuration compiler'], consumers: ['runtime'], schema: planSchema, digest: `sha256:${createHash('sha256').update(JSON.stringify(planSchema)).digest('hex')}`, changes: 'Initial compiled plan' });
for (const version of ['1.0.0', '1.1.0'] as const) {
  const registrationSchema = { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: `urn:miniperf:native-control-registration:${version}`, title: 'Native control capability declaration', type: 'object', properties: { capabilities: { type: 'array', items: { type: 'object', properties: {kind: str, unit: str, ...(version === '1.1.0' ? {direction: { enum: ['increase-only'], 'x-since': '1.1.0' }} : {})}, required: ['kind'], additionalProperties: true } } }, required: ['capabilities'], additionalProperties: true };
  entries.push({ id: 'native-control-registration', version, owner: 'miniperf-sdk', producers: ['native adapters'], consumers: ['control registry'], schema: registrationSchema, digest: `sha256:${createHash('sha256').update(JSON.stringify(registrationSchema)).digest('hex')}`, changes: version === '1.0.0' ? 'Initial capability declaration' : 'Add optional direction restriction' });
}
for (const [tool, shapes] of Object.entries({...operatorSchemas,...cloudSchemas,...freeAllowanceSchemas,...debugSchemas,...aiDebugSchemas})) {
  for (const [direction, shape] of Object.entries(shapes)) {
    const id = 'mcp-'+tool.replaceAll('_','-')+'-'+direction;
    const transfer=(legacyCloudTransfer as Record<string,Partial<Record<string,typeof shape>>>)[tool]?.[direction];
    const original=transfer??(tool==='cloud_review'?legacyCloudReview[direction as 'input'|'output']:tool==='cloud_status'?legacyCloudStatus[direction as 'input'|'output']:shape);
    const schema = {...z.toJSONSchema(original), $id:'urn:miniperf:'+id+':1.0.0'};
    entries.push({id,version:'1.0.0',owner:'miniperf',producers:[direction==='input'?'MCP client':'local MCP server'],
      consumers:[direction==='input'?'local MCP server':'MCP client'],schema,
      digest:'sha256:'+createHash('sha256').update(JSON.stringify(schema)).digest('hex'),
      changes:'Initial version of the opt-in '+(tool.startsWith('cloud_')?'cloud transfer':tool.startsWith('journey_debug_')?'browser debug':'local operator')+' tool '+direction+'.'});
    if(transfer){
      const updated={...z.toJSONSchema(shape),$id:'urn:miniperf:'+id+':1.1.0'};
      entries.push({...entries.at(-1)!,version:'1.1.0',schema:updated,
        digest:'sha256:'+createHash('sha256').update(JSON.stringify(updated)).digest('hex'),
        changes:'Share, claim and add evidence to stored reports with schemaVersion 1.1.0.'});
    }
    if(tool==='cloud_status'||tool==='cloud_review'){
      const previous=tool==='cloud_review'?cloudReviewV11[direction as 'input'|'output']:shape;
      const updated={...z.toJSONSchema(previous),$id:'urn:miniperf:'+id+':1.1.0'};
      entries.push({...entries.at(-1)!,version:'1.1.0',schema:updated,
        digest:'sha256:'+createHash('sha256').update(JSON.stringify(updated)).digest('hex'),
        changes:tool==='cloud_review'?'Review fixed MCP resource approval with schemaVersion 1.1.0.':'Opt in to the managed load capture decision with schemaVersion 1.1.0.'});
    }
    if(tool==='cloud_review'){
      const updated={...z.toJSONSchema(cloudReviewV12[direction as 'input'|'output']),$id:'urn:miniperf:'+id+':1.2.0'};
      entries.push({...entries.at(-1)!,version:'1.2.0',schema:updated,
        digest:'sha256:'+createHash('sha256').update(JSON.stringify(updated)).digest('hex'),
        changes:'Include inspected resource names, versions, tunnel aliases and call sites with schemaVersion 1.2.0.'});
      const regional={...z.toJSONSchema(cloudReviewV13[direction as 'input'|'output']),$id:'urn:miniperf:'+id+':1.3.0'};
      entries.push({...entries.at(-1)!,version:'1.3.0',schema:regional,
        digest:'sha256:'+createHash('sha256').update(JSON.stringify(regional)).digest('hex'),
        changes:'Inspect ordered load regions, worker counts and weights with schemaVersion 1.3.0.'});
      const decisions={...z.toJSONSchema(shape),$id:'urn:miniperf:'+id+':1.4.0'};
      entries.push({...entries.at(-1)!,version:'1.4.0',schema:decisions,
        digest:'sha256:'+createHash('sha256').update(JSON.stringify(decisions)).digest('hex'),
        changes:'Inspect the decision grant, control count, driver, demand and synchronized start with schemaVersion 1.4.0.'});
    }
  }
}
for (const item of controlSchemas) entries.push({ ...item, owner:'miniperf', producers:['configuration authors'], consumers:['load adapter'], digest:`sha256:${createHash('sha256').update(JSON.stringify(item.schema)).digest('hex')}`, changes:'Initial explicit control configuration' });
for (const item of controlSchemas) {
  const schema=withYamlAliases({...item.schema,$id:'urn:miniperf:'+item.id+':1.1.0'});
  entries.push({id:item.id,version:'1.1.0',schema,owner:'miniperf',producers:['configuration authors'],
    consumers:['load adapter'],digest:'sha256:'+createHash('sha256').update(JSON.stringify(schema)).digest('hex'),
    changes:'Allow camelCase and kebab-case in the MiniPerf control wrapper.'});
}

const untimedSchema: Schema = { $schema:'https://json-schema.org/draft/2020-12/schema', $id:'urn:miniperf:scenario-kpi-untimed:1.0.0', title:'Scenario result with unavailable timing', type:'object', properties:{schema_version:{const:1},source_kind:{const:'kpi_timing_unavailable'},timestamp:{type:'integer',minimum:0,'x-unit':'epoch seconds'},scenario_id:str,scenario_ref:str,executor:str,label:str,sample_kind:{enum:['transaction','step','request']},step_label:str,outcome:{enum:['passed','failed_error_code','failed_assertion','unclassified']},count:{type:'integer',minimum:1},timed_count:{type:'integer',minimum:0},known_failures:{type:'integer',minimum:0},timed_sum_rt_ms:{type:'number','x-unit':'milliseconds'},timed_sumsq_rt_ms:{type:'number','x-unit':'milliseconds squared'},timed_min_rt_ms:{type:'number','x-unit':'milliseconds'},timed_max_rt_ms:{type:'number','x-unit':'milliseconds'},timed_rt_hist:{type:'object',additionalProperties:{type:'integer',minimum:1}}},required:['schema_version','source_kind','timestamp','scenario_id','scenario_ref','executor','label','sample_kind','step_label','outcome','count','timed_count','known_failures'],allOf:[{if:{properties:{timed_count:{minimum:1}}},then:{required:['timed_sum_rt_ms','timed_sumsq_rt_ms','timed_min_rt_ms','timed_max_rt_ms','timed_rt_hist']}}],additionalProperties:true};
entries.push({id:'scenario-kpi-untimed',version:'1.0.0',owner:'miniperf',producers:['local result writer'],consumers:['local result readers'],schema:untimedSchema,digest:`sha256:${createHash('sha256').update(JSON.stringify(untimedSchema)).digest('hex')}`,changes:'Initial separate sidecar for outcomes with unavailable duration'});
entries.push({id:'mcp-read-tool',version:'1.0.0',owner:'miniperf-sdk',producers:['MCP plugins'],consumers:['local MCP server'],
  schema:mcpReadToolSchema,digest:`sha256:${createHash('sha256').update(JSON.stringify(mcpReadToolSchema)).digest('hex')}`,
  changes:'Initial read-only tool metadata and scalar option schemas'});
const panelCount = {type:['integer','null'], minimum:0};
const panelTime = {type:['number','null'], minimum:0, 'x-unit':'milliseconds'};
const panelSelectionSchema = {
  $schema:'https://json-schema.org/draft/2020-12/schema', $id:'urn:miniperf:panel-selection:1.0.0',
  type:'object', additionalProperties:false, properties:{
    schemaVersion:{const:'1.0.0'}, scenarioId:str, sampleKind:{enum:['transaction','step','request']},
    outcome:{enum:['all','passed','failed_error_code','failed_assertion']},
    window:{anyOf:[{enum:['run','latest','last30s']},{type:'integer','x-unit':'epoch milliseconds'}]},
    fromMs:{type:'integer','x-unit':'epoch milliseconds'}, toMs:{type:'integer','x-unit':'epoch milliseconds'},
    count:panelCount, knownFailures:panelCount, p95Ms:panelTime, p99Ms:panelTime,
  }, required:['schemaVersion','sampleKind','outcome','window','count','knownFailures','p95Ms','p99Ms'],
};
entries.push({id:'panel-selection',version:'1.0.0',owner:'miniperf-sdk',producers:['terminal'],consumers:['terminal view plugins'],
  schema:panelSelectionSchema,digest:`sha256:${createHash('sha256').update(JSON.stringify(panelSelectionSchema)).digest('hex')}`,
  changes:'Initial versioned terminal selection with filtered counts and HDR percentiles'});
const connectName = '^(?!(?:__proto__|prototype|constructor)$)[a-zA-Z_][a-zA-Z0-9_-]{0,62}$';
const connectManifestSchema = {
  $schema:'https://json-schema.org/draft/2020-12/schema', $id:'urn:miniperf:connect-manifest:1.0.0',
  title:'miniperf connect manifest', type:'object', additionalProperties:false, required:['version','capabilities'], properties:{
    version:{const:1},
    capabilities:{type:'object', propertyNames:{pattern:connectName}, additionalProperties:{oneOf:[
      {type:'object', additionalProperties:false, required:['app','paths'], properties:{
        app:{type:'string', pattern:'^http://(127\\.0\\.0\\.1|\\[::1\\]|localhost)(:[0-9]+)?$', description:'Loopback HTTP origin'},
        paths:{type:'array', minItems:1, maxItems:64, items:{type:'string', pattern:'^/(?:[a-zA-Z0-9._~-]+/)*(?:\\*|[a-zA-Z0-9._~-]*)$'}},
        methods:{type:'array', minItems:1, items:{enum:['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS']}},
        websocket:{type:'boolean'}}},
      {type:'object', additionalProperties:false, required:['mcp'], properties:{
        mcp:{oneOf:[
          {type:'object', additionalProperties:false, required:['command'], properties:{command:{type:'string', minLength:1}, args:{type:'array', items:{type:'string'}}, env:{type:'array', items:{type:'string', pattern:'^[a-zA-Z_]\\w*$'}}}},
          {type:'object', additionalProperties:false, required:['url'], properties:{url:{type:'string', pattern:'^http://(127\\.0\\.0\\.1|\\[::1\\]|localhost)(:[0-9]+)?(/.*)?$'}}}]},
        tools:{type:'array', maxItems:128, items:{type:'string', minLength:1, maxLength:128}},
        resources:{type:'array', maxItems:64, items:{type:'string', minLength:1, maxLength:2048}}},
        anyOf:[{required:['tools'], properties:{tools:{minItems:1}}},{required:['resources'], properties:{resources:{minItems:1}}}]},
      {type:'object', additionalProperties:false, required:['browser'], properties:{
        browser:{type:'string', pattern:'^ws://(127\\.0\\.0\\.1|\\[::1\\]|localhost)(:[0-9]+)?(/.*)?$'}}},
      {type:'object', additionalProperties:false, required:['agent'], properties:{
        agent:{const:'claude'}, model:{type:'string', pattern:'^[\\w.:/-]{1,128}$'}, calls:{type:'integer', minimum:1, maximum:10000}}},
    ]}},
  },
};
entries.push({id:'connect-manifest',version:'1.0.0',owner:'miniperf',producers:['developer'],consumers:['miniperf connect','editor'],
  schema:connectManifestSchema,digest:`sha256:${createHash('sha256').update(JSON.stringify(connectManifestSchema)).digest('hex')}`,
  changes:'Initial public connect manifest: loopback apps, MCP servers, browser sessions and agents, each consented by name'});
for (const {id,version='1.0.0',producers,consumers,changes,shape} of inferenceSchemas) {
  const schema = {$schema:'https://json-schema.org/draft/2020-12/schema',$id:`urn:miniperf:${id}:${version}`,...shape};
  entries.push({id,version,owner:'miniperf-sdk',producers,consumers,schema,
    digest:'sha256:'+createHash('sha256').update(JSON.stringify(schema)).digest('hex'),changes});
}
for(const {kind,schema,changes,version} of journeyContracts) {
  entries.push({id:'journey-'+kind,version:version??'1.0.0',owner:'miniperf',
    producers:kind==='project'?['editor','cli']:['cli','sdk'],consumers:['cli','sdk','mcp'],
    schema,digest:'sha256:'+createHash('sha256').update(JSON.stringify(schema)).digest('hex'),changes});
}
for(const [id,[command,shape]] of Object.entries(journeyOutputs)){
  const schema={...z.toJSONSchema(shape),$id:'urn:miniperf:'+id+':1.0.0'};
  entries.push({id,version:'1.0.0',owner:'miniperf',producers:[command+' CLI'],consumers:['local automation'],
    schema,digest:'sha256:'+createHash('sha256').update(JSON.stringify(schema)).digest('hex'),
    changes:'Initial '+command+' JSON output.'});
}
for(const [id,shape] of Object.entries(controlJourneyOutputs)){
  const schema={...z.toJSONSchema(shape),$id:'urn:miniperf:'+id+':1.1.0'};
  entries.push({id,version:'1.1.0',owner:'miniperf',producers:[journeyOutputs[id as keyof typeof controlJourneyOutputs][0]+' CLI'],consumers:['local automation'],
    schema,digest:'sha256:'+createHash('sha256').update(JSON.stringify(schema)).digest('hex'),
    changes:id==='journey-native-summary'?'Support reviewed browser exports with dynamic request counts.':
      id==='journey-plan'?'Identify plans containing bounded AI controls.':'Represent case descendants in outcome positions.'});
}
for(const [id,{shape,version,changes}] of Object.entries(modeJourneyOutputs)){
  const prior=entries.find(entry=>entry.id===id)!;
  const schema={...z.toJSONSchema(shape),$id:'urn:miniperf:'+id+':'+version};
  entries.push({...prior,version,schema,changes,
    digest:'sha256:'+createHash('sha256').update(JSON.stringify(schema)).digest('hex')});
}
{
  const prior=entries.find(entry=>entry.id==='journey-compile')!;
  const schema={...z.toJSONSchema(compileLinesOutput),$id:'urn:miniperf:journey-compile:1.2.0'};
  entries.push({...prior,version:'1.2.0',schema,changes:'Report for each English line whether it was reused or compiled, and why.',
    digest:'sha256:'+createHash('sha256').update(JSON.stringify(schema)).digest('hex')});
}
for(const format of dataFormats){
  const {id,title,producers,consumers,changes,shape}=format,version=('version' in format?format.version:undefined)??'1.0.0';
  const schema={$schema:'https://json-schema.org/draft/2020-12/schema',$id:'urn:miniperf:'+id+':'+version,title,...shape};
  entries.push({id,version,owner:'miniperf',producers,consumers,schema,
    digest:'sha256:'+createHash('sha256').update(JSON.stringify(schema)).digest('hex'),changes});
}
{
  const prior=entries.find(e=>e.id==='journey-run-result')!;
  const schema=structuredClone(prior.schema) as any;
  schema.$id='urn:miniperf:journey-run-result:1.1.0';
  schema.properties.plugins={type:'array',items:{type:'string'},'x-since':'1.1.0'};
  entries.push({...prior,version:'1.1.0',schema,digest:'sha256:'+createHash('sha256').update(JSON.stringify(schema)).digest('hex'),
    changes:'List the plugins a run loaded in the optional plugins field.'});
  const allowed=structuredClone(schema);
  allowed.$id='urn:miniperf:journey-run-result:1.2.0';
  allowed.properties.failedIterations={type:'integer',minimum:1,'x-since':'1.2.0'};
  entries.push({...prior,version:'1.2.0',schema:allowed,digest:'sha256:'+createHash('sha256').update(JSON.stringify(allowed)).digest('hex'),
    changes:'Add optional failedIterations: iterations with a failed step that a fail rule allowed. Printed when there is one.'});
  const cores=structuredClone(allowed);
  cores.$id='urn:miniperf:journey-run-result:1.3.0';
  Object.assign(cores.properties,{cores:{type:'integer',minimum:1,maximum:64,'x-since':'1.3.0'},coresReason:{type:'string','x-since':'1.3.0'}});
  entries.push({...prior,version:'1.3.0',schema:cores,digest:'sha256:'+createHash('sha256').update(JSON.stringify(cores)).digest('hex'),
    changes:'Add the number of worker threads of a local run and why it used one.'});
}
{
  const prior=entries.find(e=>e.id==='cloud-review-file')!;
  const schema=structuredClone(prior.schema) as any;
  schema.$id='urn:miniperf:cloud-review-file:1.1.0';
  schema.properties.schemaVersion={anyOf:[schema.properties.schemaVersion,{const:'1.1.0'}]};
  const fields=z.strictObject({decisionGrant,controls:reviewedControls,syncStartRequired:z.boolean()});
  const decisionTest=z.toJSONSchema(fields);
  Object.assign(schema.properties.test.properties,decisionTest.properties);
  schema.allOf=[{
    if:{properties:{schemaVersion:{const:'1.1.0'}}},
    then:{properties:{test:{required:decisionTest.required}}},
    else:{properties:{test:(prior.schema.properties as Record<string,Schema>).test}},
  }];
  entries.push({...prior,version:'1.1.0',schema,digest:'sha256:'+createHash('sha256').update(JSON.stringify(schema)).digest('hex'),
    changes:'Save the private approval for decision tests, including their inspected controls, grant and synchronized start requirement.'});
}
{
  // The recorder has always written the optional gap reason; 1.0.0 omitted it.
  const prior = entries.find(e => e.id === 'monitor-recording')!;
  const schema = structuredClone(prior.schema) as any;
  schema.$id = 'urn:miniperf:monitor-recording:1.1.0';
  schema.properties.events.items.oneOf[0].properties.gap.properties.reason = { enum: ['timeout','stale','partial','missing','malformed'], 'x-since': '1.1.0' };
  entries.push({ ...prior, version: '1.1.0', schema, digest: 'sha256:' + createHash('sha256').update(JSON.stringify(schema)).digest('hex'), changes: 'Add optional gap reason, which recordings already carried.' });
}
{
  // A monitor reading stamped ahead of the polling worker's clock is recorded as its own gap reason.
  const prior = entries.findLast(e => e.id === 'monitor-recording')!;
  const schema = structuredClone(prior.schema) as any;
  schema.$id = 'urn:miniperf:monitor-recording:1.2.0';
  schema.properties.events.items.oneOf[0].properties.gap.properties.reason = { enum: ['timeout','stale','clock-skew','partial','missing','malformed'], 'x-since': '1.1.0' };
  entries.push({ ...prior, version: '1.2.0', schema, digest: 'sha256:' + createHash('sha256').update(JSON.stringify(schema)).digest('hex'), changes: 'Add the clock-skew gap reason for readings stamped ahead of the polling worker.' });
}
export const catalog = freeze(entries);
const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addFormat('uuid', (value:string)=>z.uuid().safeParse(value).success);
ajv.addFormat('date-time', (value:string)=>z.iso.datetime().safeParse(value).success);
ajv.addFormat('uri', (value: string) => URL.canParse(value));
// Commands that only inspect metadata or talk to the hosted API need no
// journey validators. Cache by immutable catalog entry, including its version.
const validators = new Map<(typeof catalog)[number], ReturnType<Ajv2020['compile']>>();
function entryFor(id: string, version: string) {
  const entry = catalog.find(entry => entry.id === id && entry.version === version);
  if (!entry) throw new Error(`Unknown schema ${id}@${version}`);
  return entry;
}
/** Validate the wire format before printing a producer's result. */
export function published<T>(id: string, value: T): T {
  // Validate what is printed: JSON drops undefined fields.
  const wire=JSON.parse(JSON.stringify(value));
  const version=id==='editor-check'||id==='journey-run-result'||id==='init-result'||Object.hasOwn(controlJourneyOutputs,id)||Object.hasOwn(modeJourneyOutputs,id)?minimumVersion(id,wire):'1.0.0';
  const errors=validate(id,version,wire);
  if (errors.length) throw new Error(`Invalid ${id} output: ${errors.join('; ')}`);
  return value;
}
function hasPageRule(value:unknown){
  const lock=value as {scenarios?:Record<string,{controls?:{predicate?:{version?:unknown}}[];inactiveControls?:{predicate?:{version?:unknown}}[]}|null>}|null;
  return Object.values(lock?.scenarios??{}).some(scenario=>[...scenario?.controls??[],...scenario?.inactiveControls??[]].some(rule=>rule?.predicate?.version===2));
}
function hasPointerAction(value:unknown){
  type Lock={scenarios?:Record<string,{steps?:{actions?:unknown[]}[];inactive?:{actions?:unknown[]}[]}|null>};
  return Object.values((value as Lock|null)?.scenarios??{}).some(scenario=>
    [scenario?.steps,scenario?.inactive].some(list=>Array.isArray(list)&&list.some(step=>Array.isArray(step?.actions)&&
      step.actions.some(action=>!!action&&typeof action==='object'&&('select' in action||'hover' in action||'drag' in action||'upload' in action||'assertValue' in action||'switchFrame' in action||'dialog' in action)))));
}
const lineKeys=['doubleClick','contextClick','mouseDown','mouseUp','mouseOut','submit','editContent','openWindow','switchWindow','closeWindow','resizeWindow','maximizeWindow',
  'screenshot','echoString','storeAttribute','storeTitle','storeString','storeUrl','storeStorage','storeCookie','setCookie','clearCookies','resetVariables','storeEval','assertEval','assertTitle','assertPageContains'];
function hasLineAction(value:unknown){
  type Lock={scenarios?:Record<string,{steps?:{actions?:unknown[]}[];inactive?:{actions?:unknown[]}[]}|null>};
  return Object.values((value as Lock|null)?.scenarios??{}).some(scenario=>
    [scenario?.steps,scenario?.inactive].some(list=>Array.isArray(list)&&list.some(step=>Array.isArray(step?.actions)&&
      step.actions.some(action=>!!action&&typeof action==='object'&&(lineKeys.some(key=>key in action)||'save' in action)))));
}
export function validate(id: string, version: string, value: unknown): string[] {
  const entry = entryFor(id, version);
  let validator = validators.get(entry);
  if (!validator) {
    validator = ajv.compile(entry.schema);
    validators.set(entry, validator);
  }
  // An older reader names the version it lacks, not only the shape it cannot read.
  if(id==='journey-lock'&&!['1.5.0','1.6.0'].includes(version)&&hasPointerAction(value))return ['select, hover, drag, upload, assertValue, switchFrame and dialog require journey-lock 1.5.0'];
  if(id==='journey-lock'&&version!=='1.6.0'&&hasLineAction(value))return ['the steps of a line (double click, windows, variables, output and checks of the page) require journey-lock 1.6.0'];
  if(id==='journey-lock'&&version!=='1.6.0'&&hasPageRule(value))return ['rules of version 2 (more page tests, such as a number of elements, the address or a state) require journey-lock 1.6.0'];
  if(id==='journey-project'&&version!=='1.38.0'&&hasJourneyFeature(value,'release138'))
    return ['These actions in ai.compiled, and failure criteria on throughput or concurrency, require journey-project 1.38.0'];
  if (!validator(value)) return (validator.errors ?? []).map(error => `${error.instancePath || '/'} ${error.message}`);
  // The generated grammar cannot encode all Zod refinements, including
  // safe JSON paths, reserved names and distinct case outputs.
  if(id==='journey-lock'&&(version==='1.4.0'||version==='1.5.0'||version==='1.6.0')){
    const lock=lockSchema.safeParse(value);
    if(!lock.success)return ['Invalid journey lock'];
    for(const scenario of Object.values(lock.data.scenarios)){
      for(const rule of [...scenario.controls??[],...scenario.inactiveControls??[]])
        if(rule.mode==='compiled'&&!(version==='1.6.0'?publishedAnyPredicate:publishedPredicate).safeParse(rule.predicate).success)return ['Invalid control rule at '+rule.path];
    }
  }
  const modes=modeOutputVersion(id,value);
  if(modes&&!(id==='journey-compile'&&version==='1.2.0')&&(version!==modes||!record(value)||value.schemaVersion!==modes))
    return ['AI control output requires '+id+' '+modes];
  if(modes&&(id==='journey-plan'||id==='journey-compile')&&!modeJourneyOutputs[id].shape.safeParse(value).success)
    return ['Invalid control summary'];
  const prompts=['1.33.0','1.34.0','1.35.0','1.36.0','1.37.0','1.38.0'].includes(version);
  if(id==='journey-project'&&!['1.37.0','1.38.0'].includes(version)&&hasJourneyFeature(value,'release137'))
    return ['Failure criteria with a time window, stop or a non-failing action, bytes, avg-lt and avg-ct, and a pinned pause or page script with an id require journey-project 1.37.0'];
  if(id==='journey-project'&&!['1.36.0','1.37.0','1.38.0'].includes(version)&&hasJourneyFeature(value,'release136'))
    return ['onFailure requires journey-project 1.36.0'];
  if(id==='journey-project'&&!['1.35.0','1.36.0','1.37.0','1.38.0'].includes(version)&&hasJourneyFeature(value,'release135'))
    return ['baseURL, short forms, text criteria and any sentence as a step require journey-project 1.35.0'];
  if(id==='journey-project'&&!['1.34.0','1.35.0','1.36.0','1.37.0','1.38.0'].includes(version)&&hasJourneyFeature(value,'release134'))
    return ['Engine plugins require journey-project 1.34.0'];
  if(id==='journey-project'&&!prompts&&hasJourneyFeature(value,'release133'))
    return ['AI modes and prompt shorthand require journey-project 1.33.0'];
  if(id==='journey-project'&&(prompts||version==='1.32.0'&&hasJourneyFeature(value,'release132'))){
    // Unit conversion, URL interpretation and public text rules are also used
    // by the planner. Validate only authored step slots, never request bodies.
    try{
      type Scope={ai?:{mode?:string}};
      const normalized=normalizeProjectKeys(value) as Scope&{workspace?:Scope;scenarios:Record<string,Scope&{steps:unknown[]}>};
      function visit(steps:unknown[],base:string,inherited?:string){
        for(const [index,raw] of steps.entries()){
          const path=base+'['+index+']';
          const step=prompts?normalizePromptStep(raw,path):raw;
          if(typeof step==='string'&&/^\s*use\s+\S/i.test(step))continue;
          if(!record(step))throw Error(path+': expected a step or an unambiguous instruction');
          const node=controlNode(step,path);
          if(prompts){
            if(!node&&typeof step.if==='string')condition(step.if);
            if(record(step.ai)){
              const ai=step.ai,mode=ai.mode??step.mode??inherited;
              if(['runtimeOperation','runtimeArguments','runtime-operation','runtime-arguments'].some(key=>key in ai))throw Error(path+': runtime operation metadata cannot be authored');
              if(mode==='runtime'){
                if(Array.isArray(ai.action)||Object.hasOwn(ai,'formInputs'))runtimeSequence(step,mode,path,path);
                else if(ai.action==='request'){
                  // Files resolve only during preparation. Check literal grants
                  // here without opening a path or substituting any variables.
                  const {instructions,directives,...owner}=ai;
                  const {instructions:outerFiles,directives:outer,...row}=step;
                  const guidance=[outer,directives].flat().filter(text=>typeof text==='string');
                  runtimeRequestGrant({...row,ai:{...owner,mode,directives:guidance}},path);
                }
                else runtimeAction(ai,path);
              }else if(ai.action==='request'&&ai.allow===undefined)apiIntentRequest(String(ai.instruction));
              else actionSequence(ai,mode,path);
            }
          }
          for(const slot of childSlots(step))visit(slot.steps,path+'.'+slot.key,inherited);
        }
      }
      for(const scenario of Object.values(normalized.scenarios))
        visit(scenario.steps,'steps',scenario.ai?.mode??normalized.ai?.mode??normalized.workspace?.ai?.mode);
    }catch(error){return [(error as Error).message];}
  }
  if (id === 'cloud-review-file' && version === '1.1.0') {
    const review=value as {schemaVersion:string;test:Record<string,unknown>};
    if(review.schemaVersion==='1.0.0')return validate(id,'1.0.0',review);
    if(!decisionFields.safeParse(review.test).success)return ['Invalid decision review'];
  }
  if (id === 'inference-request') return inferenceRequestErrors(value as InferenceRequest);
  if (id === 'inference-event') return inferenceEventErrors(value as InferenceEvent);
  if (id === 'scenario-kpi' && version !== '1.0.0') {
    const row = value as GaugeRow & Record<string,unknown>;
    const errors = outcomeSegmentErrors(row);
    if (!errors.length && (version === '1.4.0' || version === '1.5.0')) {
      try {
        if (version === '1.5.0') {
          const segments = (row.outcome_segments ?? []) as {count:number;response_code_counts?:ResponseCodes}[];
          validateResponseCodes(row);
          for (const segment of segments) validateResponseCodes(segment);
          if (segments.length) remainingResponseCodes(row,segments);
        }
        readGauges(row);
        for (const segment of (row.outcome_segments ?? []) as GaugeRow[]) readGauges({...segment,timestamp:row.timestamp,runner_id:row.runner_id});
      } catch (error) { errors.push((error as Error).message); }
    }
    return errors;
  }
  if (id === 'scenario-kpi-untimed') {
    const row = value as {count:number;timed_count:number;known_failures:number;outcome:string;timed_rt_hist?:Record<string,number>;timed_min_rt_ms?:number;timed_max_rt_ms?:number};
    const errors: string[] = [];
    if (!Number.isSafeInteger(row.count) || !Number.isSafeInteger(row.timed_count) || !Number.isSafeInteger(row.known_failures) || row.timed_count > row.count || row.known_failures > row.count) errors.push('Invalid untimed population counts');
    if (row.outcome !== 'unclassified' && row.known_failures !== 0) errors.push('known_failures is only used for unclassified outcomes');
    if (row.timed_count > 0 && (Object.values(row.timed_rt_hist ?? {}).reduce((a,b)=>a+b,0) !== row.timed_count || (row.timed_min_rt_ms ?? 0) > (row.timed_max_rt_ms ?? 0))) errors.push('Invalid timed subset histogram or bounds');
    return errors;
  }
  if (id !== 'error-body-item') return [];
  const item = value as ErrorBodyItem;
  const errors: string[] = [];
  const size = (label: string, text: string | null, max: number) => {
    if (text !== null && Buffer.byteLength(text, 'utf8') > max) errors.push(`${label} exceeds ${max} bytes`);
  };
  if (version === '1.2.0' && item.step_label !== undefined && item.sample_kind === undefined) errors.push('step_label requires sample_kind');
  size('request.url', item.request.url, 8192);
  size('response_message', item.response_message, 2048);
  for (const [name, side] of [['request', item.request], ['response', item.response]] as const) {
    size(`${name}.headers`, JSON.stringify(side.headers), 16384);
    size(`${name}.body_text`, side.body_text, side.body_encoding === 'base64' ? 87384 : 65536);
  }
  return errors;
}
const shorthandExtractorKey=/^extract(?:-regexp|Regexp|-xpath|Xpath|-css-jquery|CssJquery)$/;
// 1.21.0: the native API plan keys request.upload and request.cleanup.
const uses121=[(scope:Record<string,unknown>)=>!!scope.request&&typeof scope.request==='object'&&('upload' in scope.request||'cleanup' in scope.request)];
// 1.21.1: a list of select values and drag positions.
const uses1211=[(scope:Record<string,unknown>)=>{
  const spec=(action:string)=>(scope.action===action?scope:scope[action]) as Record<string,unknown>|undefined;
  const select=spec('select'),drag=spec('drag');
  return !!select&&typeof select==='object'&&(Array.isArray(select.value)||Array.isArray(select.option))||
    !!drag&&typeof drag==='object'&&('sourcePosition' in drag||'targetPosition' in drag);
}];
// 1.21.2: a picker answered after a click, and a stroke through points.
const uses1212=[(scope:Record<string,unknown>)=>{
  const spec=(action:string)=>(scope.action===action?scope:scope[action]) as Record<string,unknown>|undefined;
  const upload=spec('upload'),drag=spec('drag');
  return !!upload&&typeof upload==='object'&&'chooser' in upload||!!drag&&typeof drag==='object'&&'points' in drag;
}];
// One detector for each 1.20.0 addition. Each sees the project, every scenario and every step.
const addedKebab=addedProjectEvents.map(name=>name.replace(/[A-Z]/g,letter=>'-'+letter.toLowerCase()));
const uses120:((scope:Record<string,unknown>)=>boolean)[]=[
  scope=>!!scope.request&&typeof scope.request==='object'&&Object.keys(scope.request).some(key=>shorthandExtractorKey.test(key)),
  scope=>'websocket' in scope||'grpc' in scope,
  scope=>'sensitive' in scope||!!scope.hooks&&typeof scope.hooks==='object'&&Object.values(scope.hooks).flat()
    .some(call=>!!call&&typeof call==='object'&&'sensitive' in call),
  scope=>!!scope.request&&typeof scope.request==='object'&&'sign' in scope.request,
  scope=>!!scope.request&&typeof scope.request==='object'&&('cookieTransfer' in scope.request||'cookie-transfer' in scope.request),
  scope=>'headerRules' in scope||'header-rules' in scope,
  scope=>scope.action==='download'||'download' in scope,
  scope=>'monitors' in scope,
  scope=>!!scope.ai&&typeof scope.ai==='object'&&'allow' in scope.ai,
  scope=>{
    const ai=scope.ai as {action?:unknown;compiled?:unknown}|undefined;
    return !!ai&&typeof ai==='object'&&(Array.isArray(ai.action)&&ai.action.includes('scriptEval')||
      [ai.compiled].flat().some(item=>!!item&&typeof item==='object'&&('pauseFor' in item||'scriptEval' in item)));
  },
  scope=>[scope,scope.request].some(item=>!!item&&typeof item==='object'&&('thinkTime' in item||'think-time' in item)),
  scope=>!!scope.hooks&&typeof scope.hooks==='object'&&Object.keys(scope.hooks).some(key=>addedProjectEvents.includes(key)||addedKebab.includes(key)),
];
// Earlier schemas accepted open request mappings and arbitrary single pins.
// Visit only step containers so matching fields in payloads stay literal.
const record=(item:unknown):item is Record<string,unknown>=>!!item&&typeof item==='object'&&!Array.isArray(item);
// 1.35.0: a request written as its address, JSON checks written as a map, and criteria the former mapping refused.
const uses135=(scope:Record<string,unknown>)=>typeof scope.request==='string'||[scope.request,scope.websocket,scope.grpc].some(spec=>{
  const checks=record(spec)?spec['assert-jsonpath']??spec.assertJsonpath:undefined;
  return record(checks)&&Object.keys(checks).length>0&&Object.keys(checks).every(path=>path.startsWith('$'));
});
const newRule=(rule:unknown)=>typeof rule==='string'||record(rule)&&(!('stop' in rule)||
  !['p100','hits','fail'].includes(String(rule.subject))||rule.tier!==undefined&&rule.tier!=='transaction');
/** A rule, as text or as a mapping, on a subject that journey-project 1.38.0 added. */
const runSubject=(rule:unknown)=>{
  try{return ['throughput','concurrency'].includes(criterionConfig(rule as string).subject);}
  catch{return false;}
};
/** The keys of a pinned action before journey-project 1.38.0, with their other spellings. */
const earlierPins=new Set(['id','click','type','storeText','store-text','storeValue','store-value','assertText','assert-text','assertValue','assert-value',
  'assertTitle','assert-title','assertPageContains','assert-page-contains','go','press','wait','pauseFor','pause-for','scriptEval','script-eval',
  'select','hover','drag','upload','switchFrame','switch-frame','dialog']);
function hasJourneyFeature(project:unknown,field:'release138'|'release137'|'release136'|'release135'|'release134'|'release133'|'release132'|'release131'|'release130'|'release129'|'release128'|'release127'|'release126'|'release125'|'release124'|'release123'|'release122'|'release1212'|'release1211'|'release121'|'release120'|'rowBrowser'|'frameOrigin'|'headerTemplate'|'rampWorkers'|'driver'|'formLocator'|'toolTunnel'|'pin'|'inputs'|'synthetic'|'file'|'retry'|'resource'|'lookups'|'implicitAssert'='pin'):boolean {
  if(field==='release134'){
    if(!record(project))return false;
    const named=(row:unknown)=>record(row)&&typeof row.plugin==='string';
    // Only the places that name a part. A payload key called plugin stays data.
    const used=(node:unknown):boolean=>Array.isArray(node)?node.some(used):record(node)&&(named(node)||
      ['request','websocket','grpc'].some(key=>{
        const request=node[key];
        return record(request)&&(record(request.extract)&&Object.values(request.extract).some(named)||[request.assert].flat().some(named));
      })||['steps','do','then','else','otherwise'].some(key=>used(node[key]))||
      record(node.cases)&&Object.values(node.cases).some(used));
    return ['plugins','outputs'].some(key=>project[key]!==undefined)||
      Array.isArray(project.execution)&&project.execution.some(row=>record(row)&&row.scheduler!==undefined)||
      record(project.datasets)&&Object.values(project.datasets).some(named)||
      record(project.scenarios)&&Object.values(project.scenarios).some(scenario=>record(scenario)&&
        (['transport','requestHooks','request-hooks'].some(key=>scenario[key]!==undefined)||used(scenario.steps)));
  }
  if(field==='release132'&&record(project)&&Array.isArray(project.execution)&&
     project.execution.some(row=>record(row)&&(row.driver==='selenium'||row.driver==='k6-browser')))return true;
  if(field==='rowBrowser')return record(project)&&Array.isArray(project.execution)&&
    project.execution.some(row=>record(row)&&Object.hasOwn(row,'browser'));
  if(field==='frameOrigin'){
    const pinned=(scope:unknown)=>record(scope)&&record(scope.browser)&&
      (Object.hasOwn(scope.browser,'frameOrigin')||Object.hasOwn(scope.browser,'frame-origin'));
    return record(project)&&(pinned(project)||record(project.scenarios)&&Object.values(project.scenarios).some(pinned));
  }
  if(field==='headerTemplate'){
    const referenced=(scope:unknown)=>record(scope)&&typeof scope.headers==='string'&&exactTemplate.test(scope.headers);
    return record(project)&&(referenced(project)||record(project.scenarios)&&Object.values(project.scenarios).some(referenced));
  }
  if(field==='rampWorkers')return record(project)&&Array.isArray(project.execution)&&
    project.execution.some(row=>record(row)&&(Object.hasOwn(row,'rampWorkers')||Object.hasOwn(row,'ramp-workers')));
  if(field==='release125'){
    const policy=(scope:unknown):boolean=>record(scope)&&(scope.mode==='frozen'||scope.ai_fallback!==undefined||scope.heal!==undefined||policy(scope.ai))
      ||Array.isArray(scope)&&scope.some(policy);
    const walk=(node:unknown):boolean=>policy(node)||(record(node)?Object.values(node).some(walk):Array.isArray(node)&&node.some(walk));
    return record(project)&&walk(project.scenarios)||record(project)&&walk(project.ai)||record(project)&&walk(project.workspace);
  }
  if(field==='release126'){
    const judged=(scope:unknown):boolean=>record(scope)&&['request','websocket','grpc'].some(key=>record(scope[key])&&Object.hasOwn(scope[key],'judge'));
    const visit=(steps:unknown):boolean=>Array.isArray(steps)&&steps.some(step=>judged(step)||record(step)&&['steps','do','then','else'].some(key=>visit(step[key])));
    return record(project)&&record(project.scenarios)&&Object.values(project.scenarios).some(scenario=>record(scenario)&&visit(scenario.steps));
  }
  if(field==='release127')return record(project)&&record(project.scenarios)&&Object.values(project.scenarios).some(
    scenario=>record(scenario)&&(scenario.load!==undefined||scenario.runtimeAi!==undefined));
  if(field==='release130'){
    const tagged=(node:unknown,depth=0):boolean=>depth<16&&(Array.isArray(node)?node.some(n=>tagged(n,depth+1)):
      record(node)&&(Array.isArray(node.visualIgnore)||Object.values(node).some(n=>tagged(n,depth+1))));
    return record(project)&&record(project.scenarios)&&Object.values(project.scenarios).some(s=>record(s)&&tagged(s.steps));
  }
  if(field==='release129'){
    const tagged=(node:unknown,depth=0):boolean=>depth<16&&(Array.isArray(node)?node.some(n=>tagged(n,depth+1)):
      record(node)&&(Object.hasOwn(node,'intent')&&record(node.intent)&&typeof node.intent.summary==='string'||
        Object.values(node).some(n=>tagged(n,depth+1))));
    return record(project)&&record(project.scenarios)&&Object.values(project.scenarios).some(s=>record(s)&&tagged(s.steps));
  }
  if(field==='release128')return record(project)&&record(project.scenarios)&&
    Object.values(project.scenarios).some(scenario=>record(scenario)&&Object.hasOwn(scenario,'recordedResponses'));
  if(field==='release131'){
    const keys=['provider','capabilities','credentialsRef','credentials-ref'];
    const chosen=(scope:unknown)=>record(scope)&&record(scope.browser)&&keys.some(key=>Object.hasOwn(scope.browser as object,key));
    return record(project)&&(chosen(project)||[project.scenarios,project.execution].some(group=>
      record(group)||Array.isArray(group)?Object.values(group as object).some(chosen):false));
  }
  if(field==='release138'&&record(project)&&Array.isArray(project.reporting)&&project.reporting.some(entry=>record(entry)&&
    Array.isArray(entry.criteria)&&entry.criteria.some(runSubject)))return true;
  if(field==='release137'&&record(project)&&Array.isArray(project.reporting)&&project.reporting.some(entry=>record(entry)&&
    Array.isArray(entry.criteria)&&entry.criteria.some(rule=>record(rule)&&(rule.stop===true||rule.fail===false||
      rule.timeframe!==undefined&&rule.timeframe!==0||['avg-lt','avg-ct','bytes'].includes(String(rule.subject))))))return true;
  if(field==='release136')return record(project)&&Array.isArray(project.execution)&&project.execution.some(row=>record(row)&&('onFailure' in row||'on-failure' in row));
  if(field==='release135'&&record(project)&&('baseURL' in project||'base-url' in project||
    Array.isArray(project.reporting)&&project.reporting.some(entry=>record(entry)&&Array.isArray(entry.criteria)&&entry.criteria.some(newRule))))return true;
  if(field==='release124')return record(project)&&Array.isArray(project.reporting)&&project.reporting.some(
    entry=>record(entry)&&Array.isArray(entry.criteria)&&entry.criteria.some(rule=>record(rule)&&rule.condition==='!='));
  if(field==='release123')return record(project)&&project.reporting!==undefined;
  if(field==='release122')return record(project)&&(project.driverVersion!==undefined||project['driver-version']!==undefined);
  if(field==='driver')return record(project)&&Array.isArray(project.execution)&&
    project.execution.some(row=>record(row)&&isNativeApiEngine(row.driver));
  if(field==='toolTunnel')return record(project)&&record(project.mcp)&&record(project.mcp.servers)&&
    Object.values(project.mcp.servers).some(server=>record(server)&&Object.hasOwn(server,'tunnel'));
  if(field==='release133'&&record(project)&&record(project.tools)&&Object.values(project.tools).some(
    tool=>record(tool)&&record(tool.functions)&&Object.values(tool.functions).some(
      spec=>record(spec)&&('readOnly' in spec||'read-only' in spec))))return true;
  if(field==='resource')return record(project)&&record(project.tools)&&Object.values(project.tools).some(
    tool=>record(tool)&&record(tool.functions)&&Object.values(tool.functions).some(
      spec=>record(spec)&&Object.hasOwn(spec,'resource')));
  const added=(scope:Record<string,unknown>)=>field==='release135'&&uses135(scope)||field==='release120'&&uses120.some(uses=>uses(scope))||field==='release121'&&uses121.some(uses=>uses(scope))||
    field==='release1211'&&uses1211.some(uses=>uses(scope))||field==='release1212'&&uses1212.some(uses=>uses(scope));
  if(record(project)&&added(project))return true;
  const files=(scope:unknown)=>field==='file'&&record(scope)&&Array.isArray(scope.directives)&&scope.directives.some(record);
  if(files(project)||(record(project)&&files(project.workspace)))return true;
  const aiMode = (scope: unknown) => record(scope) && record(scope.ai) ? scope.ai.mode : undefined;
  const guided=(scope:unknown)=>record(scope)&&('directives' in scope||'instructions' in scope);
  type Scope={inherited:unknown;guidance:boolean;http:boolean};
  function visit(steps:unknown,scope:Scope):boolean {
    const {inherited,guidance,http}=scope;
    return Array.isArray(steps)&&steps.some(step=>{
      if(!record(step)){
        const line=typeof step==='string'&&!/^\s*use\s+\S/i.test(step)?step:undefined;
        return line!==undefined&&(field==='release133'||field==='release135'&&!formerSentence(line));
      }
      if(field==='release133'){
        const runtime=(aiMode(step)??step.mode??inherited)==='runtime';
        if(record(step.ai)){
          const {action,allow,compiled,input}=step.ai;
          if(!runtime&&Array.isArray(step.ai.tools)&&step.ai.tools.some(record))return true;
          if(runtime&&('formInputs' in step.ai||'form-inputs' in step.ai))return true;
          if(action==='click'||action==='request'&&(runtime||allow===undefined))return true;
          if(runtime&&Array.isArray(action))return true;
          if(!runtime&&compiled===undefined&&allow===undefined&&
              (action==='read'||action==='type'&&input!==undefined||http&&(action==='assert'||action===undefined)))return true;
        }
        if(http&&!runtime&&typeof step.ai==='string'&&!/^\s*use\s+/i.test(step.ai))return true;
        for(const key of ['if','waitFor','wait-for','switch','decide','while','until','assert']){
          const owner=step[key];
          if(typeof owner==='string'&&isPromptQuestion(owner))return true;
          if(key!=='assert'&&isQuestion(owner)&&(inherited!==undefined||guidance||
            [step,owner].some(scope=>guided(scope)||record(scope)&&'mode' in scope)))return true;
        }
      }
      if(field==='release132'&&(['decide','switch','while','until'].some(k=>Object.hasOwn(step,k))||
        record(step.if)&&Object.hasOwn(step.if,'ai')||
        [step.waitFor,step['wait-for']].some(wait=>record(wait)&&Object.hasOwn(wait,'ai'))))return true;
      if(files(step)||files(step.ai))return true;
      if(added(step))return true;
      if(field==='lookups'&&record(step.ai)&&Array.isArray(step.ai.tools)&&step.ai.tools.some(record))return true;
      if(field==='implicitAssert' && (aiMode(step) ?? step.mode ?? inherited)==='runtime' &&
        (typeof step.ai==='string' || (record(step.ai) && !Object.hasOwn(step.ai,'action'))))return true;
      if(field==='retry' && record(step.request) && Object.hasOwn(step.request,'retry'))return true;
      if(record(step.ai)){
        if(field==='synthetic' && Object.hasOwn(step.ai,'data'))return true;
        if(field==='inputs' && ('formInputs' in step.ai || 'form-inputs' in step.ai))return true;
        const pin=step.ai.compiled;
        if(field==='formLocator'&&(Array.isArray(pin)?pin:[pin]).some(item=>record(item)&&
          [item.wait,item.press].some(spec=>record(spec)&&('locators' in spec||'target' in spec))))return true;
        // A pin, or each pin of a list, with or without an id.
        const pins=[pin].flat().filter(record);
        if(field==='pin' && pins.some(item=>['go','press','wait'].some(k=>Object.hasOwn(item,k))))return true;
        if(field==='release138' && pins.some(item=>Object.keys(item).some(key=>!earlierPins.has(key))))return true;
        if(field==='release137' && pins.some(item=>Object.hasOwn(item,'id')&&['pauseFor','pause-for','scriptEval','script-eval'].some(k=>Object.hasOwn(item,k))))return true;
        if(field==='release135' && pins.some(item=>['select','hover','drag','upload','switchFrame','dialog'].some(k=>Object.hasOwn(item,k))))return true;
      }
      return ['steps','do','then','else','otherwise'].some(k=>visit(step[k],scope))||
        record(step.cases)&&Object.values(step.cases).some(arm=>visit(arm,scope));
    });
  }
  if(!record(project)||!record(project.scenarios))return false;
  const inherited = aiMode(project) ?? aiMode(project.workspace);
  const http=new Set(field==='release133'&&Array.isArray(project.execution)?
    project.execution.flatMap(row=>record(row)&&row.executor==='http'?[row.scenario]:[]):[]);
  return Object.entries(project.scenarios).some(([name,s])=>record(s)&&(added(s)||files(s)||visit(s.steps,{
    inherited:aiMode(s)??inherited,guidance:guided(s)||guided(project)||guided(project.workspace),http:http.has(name)
  })));
}
export function inferVersion(id: string, value: unknown): Version {
  if (id === 'plugin-manifest') return value && typeof value === 'object' && Object.hasOwn(value, 'optionalCapabilities') ? '1.1.0' : '1.0.0';
  if (id === 'journey-run-result' || id === 'cloud-review-file' || id.startsWith('mcp-cloud-') || id === 'native-control-registration' || id === 'monitor-recording' || id === 'inspect-summary' || id === 'scenario-kpi' || id === 'scenario-error') return minimumVersion(id, value);
  if (controlSchemas.some(s=>s.id===id) && validate(id,'1.0.0',value).length && !validate(id,'1.1.0',value).length) return '1.1.0';
  if (id === 'inference-request' || id === 'editor-check' || id === 'init-result') return minimumVersion(id,value);
  if(Object.hasOwn(journeyOutputs,id)||id==='journey-project'||id==='journey-lock'||id==='journey-bundle')return minimumVersion(id,value);
  if (id === 'compiled-plan' && (!value || typeof value !== 'object' || (value as Record<string, unknown>).version !== '1.0.0')) throw new Error('Unsupported plan version');
  if (id !== 'error-body-item') { entryFor(id, '1.0.0'); if (id.startsWith('scenario-') && (!value || typeof value !== 'object' || (value as Record<string, unknown>).schema_version !== 1)) throw new Error('Unsupported scenario wire version'); return '1.0.0'; }
  if (!value || typeof value !== 'object' || (value as Record<string, unknown>).schema_version !== 1) throw new Error('Unsupported evidence wire version');
  return minimumVersion(id, value);
}
function modeOutputVersion(id:string,value:unknown){
  if(id==='journey-compile'&&record(value)&&value.schemaVersion==='1.2.0')return;
  if((id==='journey-plan'||id==='journey-compile')&&record(value)){
    const {version}=modeJourneyOutputs[id];
    if(value.schemaVersion===version)return version;
    const updated=(rows:unknown)=>Array.isArray(rows)&&rows.some(row=>record(row)&&
      ['executionMode','modeSource','resolution','guidance','predicate'].some(key=>Object.hasOwn(row,key)));
    if((value.schemaVersion==='1.0.0'||id==='journey-plan'&&value.schemaVersion==='1.1.0')&&
      Array.isArray(value.scenarios)&&value.scenarios.some(s=>record(s)&&
        (updated(s.controls)||record(s.runtimeAI)&&updated(s.runtimeAI.controls))))return version;
  }
}
export function minimumVersion(id: string, value: unknown): Version {
  if(id==='editor-check')return record(value)&&value.schemaVersion==='1.1.0'?'1.1.0':'1.0.0';
  if(id==='init-result')return record(value)&&(value.type==='login'||value.type==='load')?'1.1.0':'1.0.0';
  if(Object.hasOwn(journeyOutputs,id)){
    if(id==='journey-compile'&&record(value)&&value.schemaVersion==='1.2.0')return '1.2.0';
    const modes=modeOutputVersion(id,value);
    if(modes)return modes;
    if(Object.hasOwn(controlJourneyOutputs,id)&&value&&typeof value==='object'&&
       'schemaVersion' in value&&value.schemaVersion==='1.1.0')return '1.1.0';
    const numeric=id.startsWith('journey-correlation-')||id==='journey-native-control-map';
    if(!value||typeof value!=='object'||Array.isArray(value)||
      (numeric? !('version' in value)||value.version!==1 : !('schemaVersion' in value)||value.schemaVersion!=='1.0.0'))
      throw Error('Unsupported '+id+' version');
    if(id==='journey-native-summary'&&'executor' in value&&isBrowserDriver(value.executor))return '1.1.0';
    if(id==='journey-plan'&&'scenarios' in value&&Array.isArray(value.scenarios)&&value.scenarios.some(s=>
      s&&typeof s==='object'&&'runtimeAI' in s&&s.runtimeAI&&typeof s.runtimeAI==='object'&&
      ('hasControls' in s.runtimeAI||'controls' in s.runtimeAI)))return '1.1.0';
    if(id==='journey-outcome'&&'position' in value&&typeof value.position==='string'&&value.position.includes('.cases.'))return '1.1.0';
    return '1.0.0';
  }
  if ((id === 'cloud-review-file' || id.startsWith('mcp-cloud-')) && value && typeof value === 'object' && 'schemaVersion' in value) {
    if (typeof value.schemaVersion !== 'string') throw new Error('Unsupported MCP cloud schema version');
    return entryFor(id, value.schemaVersion).version;
  }
  if (id === 'scenario-kpi' && value && typeof value === 'object' && 'schema_version' in value && value.schema_version === 1) {
    const answered = (r:unknown) => !!r && typeof r === 'object' && 'latency_count' in r;
    if (answered(value) || ('outcome_segments' in value && Array.isArray(value.outcome_segments) && value.outcome_segments.some(answered))) return '1.6.0';
    const hasCodes = (r:unknown) => !!r && typeof r === 'object' && 'response_code_counts' in r;
    if (hasCodes(value) || ('outcome_segments' in value && Array.isArray(value.outcome_segments) && value.outcome_segments.some(hasCodes))) return '1.5.0';
    const hasFacets = (r:unknown) => !!r && typeof r === 'object' &&
      ['concurrency_partitions','Latency','Connect','concurrency','allThreads','grpThreads'].some(key => key in r);
    if (hasFacets(value) || ('outcome_segments' in value && Array.isArray(value.outcome_segments) && value.outcome_segments.some(hasFacets))) return '1.4.0';
    const hasMetrics = (row:unknown) => !!row && typeof row === 'object' && ['avg_ct','avg_lt','bytes'].some(key => key in row);
    if (hasMetrics(value) || ('outcome_segments' in value && Array.isArray(value.outcome_segments) && value.outcome_segments.some(hasMetrics))) return '1.3.0';
  }
  if (id === 'scenario-error' && value && typeof value === 'object' && 'schema_version' in value && value.schema_version === 1 && ('sample_kind' in value || 'step_label' in value)) return '1.2.0';
  if ((id === 'scenario-kpi' || id === 'scenario-error') && value && typeof value === 'object' &&
      'schema_version' in value && value.schema_version === 1 && 'runner_id' in value) return id === 'scenario-kpi' ? '1.2.0' : '1.1.0';
  if (id === 'scenario-kpi' && value && typeof value === 'object' && 'schema_version' in value && value.schema_version === 1 && 'outcome_segments' in value) return '1.1.0';
  if (id === 'journey-run-result') return record(value) && Object.hasOwn(value,'cores') ? '1.3.0' : record(value) && value.failedIterations !== undefined ? '1.2.0' : record(value) && Object.hasOwn(value,'plugins') ? '1.1.0' : '1.0.0';
  if (id === 'monitor-recording') {
    const events = (value as {events?: unknown} | null)?.events;
    const gaps = Array.isArray(events) ? events.flatMap(item => item && typeof item === 'object' && 'gap' in item && item.gap && typeof item.gap === 'object' ? [item.gap as {reason?: unknown}] : []) : [];
    if (gaps.some(gap => gap.reason === 'clock-skew')) return '1.2.0';
    return gaps.some(gap => 'reason' in gap) ? '1.1.0' : '1.0.0';
  }
  if (id === 'inspect-summary') {
    if (value && typeof value === 'object' && Object.hasOwn(value,'run')) return '1.4.0';
    if (value && typeof value === 'object' && Object.hasOwn(value,'run_verdict')) return '1.3.0';
    if (value && typeof value === 'object' && Object.hasOwn(value, 'tier')) return '1.2.0';
    const summary = value as { evidence?: unknown } | null;
    const classified = Array.isArray(summary?.evidence) && summary.evidence.some(
      item => item !== null && typeof item === 'object' && Object.hasOwn(item, 'evidence_match'),
    );
    return classified ? '1.1.0' : '1.0.0';
  }
  if (id === 'plugin-manifest') return value && typeof value === 'object' && Object.hasOwn(value, 'optionalCapabilities') ? '1.1.0' : '1.0.0';
  if (id === 'native-control-registration') { const registration = value as {capabilities?: {direction?: unknown}[]} | null; return Array.isArray(registration?.capabilities) && registration.capabilities.some(item => item && item.direction !== undefined) ? '1.1.0' : '1.0.0'; }
  if (controlSchemas.some(s=>s.id===id) && validate(id,'1.0.0',value).length && !validate(id,'1.1.0',value).length) return '1.1.0';
  if (id === 'inference-request') {
    const request=value as Partial<InferenceRequest>|null;
    if (request?.version !== '1.0') throw new Error('Unsupported inference request version');
    return request.operation==='compile'||request.operation==='runtime'||request.image!==undefined?'1.1.0':'1.0.0';
  }
  if((id==='journey-lock'||id==='journey-bundle')&&(!value||typeof value!=='object'||Array.isArray(value)||!('version' in value)||value.version!==1))throw Error('Unsupported journey artifact version');
  if(id==='journey-project' && (!value||typeof value!=='object'||Array.isArray(value)||('version' in value&&value.version!==1)))throw Error('Unsupported journey version');
  if(id==='journey-project'&&hasJourneyFeature(value,'release138'))return '1.38.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release137'))return '1.37.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release136'))return '1.36.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release135'))return '1.35.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release134'))return '1.34.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release133'))return '1.33.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release132'))return '1.32.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release131'))return '1.31.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release130'))return '1.30.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release129'))return '1.29.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release128'))return '1.28.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release127'))return '1.27.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release126'))return '1.26.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release125'))return '1.25.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release124'))return '1.24.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release123'))return '1.23.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release122'))return '1.22.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release1212'))return '1.21.2';
  if(id==='journey-project'&&hasJourneyFeature(value,'release1211'))return '1.21.1';
  if(id==='journey-project'&&hasJourneyFeature(value,'release121'))return '1.21.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'release120'))return '1.20.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'rowBrowser'))return '1.19.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'frameOrigin'))return '1.18.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'headerTemplate'))return '1.17.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'rampWorkers'))return '1.16.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'driver'))return '1.15.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'formLocator'))return '1.14.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'toolTunnel'))return '1.13.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'resource'))return '1.12.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'lookups'))return '1.11.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'implicitAssert'))return '1.10.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'retry'))return '1.9.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'file'))return '1.8.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'synthetic'))return '1.7.0';
  if(id==='journey-project'&&hasJourneyFeature(value,'inputs'))return '1.6.0';
  if(id==='journey-project'&&hasJourneyFeature(value))return '1.5.0';
  if((id==='journey-project'||id==='journey-lock')&&validate(id,'1.0.0',value).length){
    if(!validate(id,'1.1.0',value).length)return '1.1.0';
    if(!validate(id,'1.2.0',value).length)return '1.2.0';
    if(!validate(id,'1.3.0',value).length)return '1.3.0';
    if(!validate(id,'1.4.0',value).length)return '1.4.0';
    if(id==='journey-lock'&&!validate(id,'1.5.0',value).length)return '1.5.0';
    if(id==='journey-lock'&&!validate(id,'1.6.0',value).length)return '1.6.0';
    if(id==='journey-project'&&!validate(id,'1.5.0',value).length)return '1.5.0';
  }
  if (id === 'compiled-plan' && (!value || typeof value !== 'object' || (value as Record<string, unknown>).version !== '1.0.0')) throw new Error('Unsupported plan version');
  if (id !== 'error-body-item') { entryFor(id, '1.0.0'); if (id.startsWith('scenario-') && (!value || typeof value !== 'object' || (value as Record<string, unknown>).schema_version !== 1)) throw new Error('Unsupported scenario wire version'); return '1.0.0'; }
  const item = value as Partial<ErrorBodyItem> | null;
  if (!item || item.schema_version !== 1) throw new Error('Unsupported evidence wire version');
  if (Object.hasOwn(item,'sample_kind') || Object.hasOwn(item,'step_label')) return '1.2.0';
  return item.request?.body_availability !== undefined || item.response?.body_availability !== undefined ? '1.1.0' : '1.0.0';
}

// The cloud protocol grew from one literal to a union, then a string enum.
// Only these exact shapes prove that every former choice remains available.
function widensLiteralVersions(before: Schema, after: Schema): boolean {
  if (after.type !== 'string' || Object.keys(after).length !== 2 || !Array.isArray(after.enum)) return false;
  const choices = new Set(after.enum);
  if (!after.enum.every(v => typeof v === 'string') || choices.size !== after.enum.length) return false;
  const literals = Object.keys(before).length === 1 && Array.isArray(before.anyOf) ? before.anyOf : [before];
  return literals.length > 0 && choices.size > literals.length && literals.every(literal =>
    literal?.type === 'string' && Object.keys(literal).length === 2 && choices.has(literal.const));
}

/** Compare published schemas conservatively: unknown constraint changes require manual review. */
export function checkCompatibility(before: Schema, after: Schema, oldVersion: string, newVersion: string, change: string): string[] {
  const errors: string[] = [];
  const parse = (v: string) => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(v)?.slice(1).map(Number);
  const old = parse(oldVersion), next = parse(newVersion);
  if (!old || !next) return ['Versions must be semver'];
  let additive = false, metadata = false, breaking = false;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  // Compare mechanically expanded YAML keys against the canonical grammar.
  // Any other change to a property, guard, or constraint takes the ordinary diff.
  const source = catalog.find(entry => entry.schema.$id === before.$id && (entry.id==='journey-project' || controlSchemas.some(item=>item.id===entry.id)));
  if (source && before.$id !== after.$id && after.$id === 'urn:miniperf:'+source.id+':'+newVersion) {
    // Compare across the published alias expansion in two verified steps.
    // Later additions must still preserve every spelling and conflict guard.
    if(source.id==='journey-project'&&old[0]===1&&next[0]===1&&
       (old[1]<3&&next[1]>3||old[1]<32&&next[1]>=33||old[1]<33&&next[1]>=34)){
      const bridge=entryFor('journey-project',next[1]>=34&&old[1]<33?'1.33.0':old[1]<3?'1.3.0':'1.32.0');
      return [
        ...checkCompatibility(before,bridge.schema,oldVersion,bridge.version,bridge.changes),
        ...checkCompatibility(bridge.schema,after,bridge.version,newVersion,change)
      ];
    }
    const base = catalog.find(entry => entry.id === source.id && entry.version !== newVersion &&
      same(after, withYamlAliases({...entry.schema,$id:after.$id})));
    if (base) {
      after = base.schema;
      additive = true;
    }
  }
  const walk = (a: Schema, b: Schema, path: string) => {
    // Compare the entire historical step grammar after peeling off exactly the
    // newly claimed action forms. Narrowing a legacy branch still fails.
    if(source?.id==='journey-project'&&path==='$/$defs/step'&&['1.32.0','1.33.0','1.34.0','1.35.0','1.36.0','1.37.0','1.38.0'].includes(newVersion)){
      for(const selector of [...(newVersion==='1.32.0'?[]:scalarSelectors),...controlSelectors]){
        if(!same(b.if,selector)||!b.then||!b.else||Object.keys(b).length!==3)break;
        if(same(a.if,selector)&&a.then&&a.else&&Object.keys(a).length===3){
          walk(a.then as Schema,b.then as Schema,path+'/control');
          a=a.else as Schema;
        }else additive=true;
        b=b.else as Schema;
      }
    }
    if (path === '$/schemaVersion' && widensLiteralVersions(a, b)) {
      additive = true;
      return;
    }
    // A union retaining the entire former shape accepts every old document.
    if(Object.keys(b).every(k=>k==='anyOf'||k==='description')&&Array.isArray(b.anyOf)&&b.anyOf.some(x=>same(x,a))){
      additive=true;
      return;
    }
    const oldProps = (a.properties ?? {}) as Record<string, Schema>;
    const newProps = (b.properties ?? {}) as Record<string, Schema>;
    for (const key of Object.keys(oldProps)) {
      if (!(key in newProps)) { errors.push(`${path}/${key} removed`); breaking = true; }
      else walk(oldProps[key], newProps[key], `${path}/${key}`);
    }
    for (const key of Object.keys(newProps)) if (!(key in oldProps)) additive = true;
    const oldRequired = (a.required ?? []) as string[], newRequired = (b.required ?? []) as string[];
    for (const key of newRequired) if (!oldRequired.includes(key)) { errors.push(`${path}/${key} newly required`); breaking = true; }
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (key === 'properties' || key === 'required') continue;
      if(key==='$defs'&&a[key]&&b[key]&&!same(a[key],b[key])){
        walk({properties:a[key]},{properties:b[key]},path+'/$defs');
        continue;
      }
      if (same(a[key], b[key])) continue;
      if (['title', 'description', 'examples', 'default', '$id', 'x-since', 'deprecated'].includes(key)) {
        if (key === 'default') { errors.push(`${path} default changed`); breaking = true; }
        else if (key !== '$id') metadata = true;
      } else if (key === 'items' && a[key] && b[key] && typeof a[key] === 'object' && typeof b[key] === 'object') walk(a[key] as Schema, b[key] as Schema, `${path}/*`);
      // On a closed object, names that no pattern allowed before were refused. A pattern that fits a known key would narrow that key.
      else if(key==='patternProperties'&&a[key]===undefined&&a.additionalProperties===false&&
          !Object.keys(b[key] as Schema).some(pattern=>Object.keys(newProps).some(name=>new RegExp(pattern,'u').test(name))))additive=true;
      // A guard for a newly introduced wire discriminator cannot narrow the old version.
      else if(key==='allOf'&&a.allOf===undefined&&oldRequired.includes('schemaVersion')&&
          typeof oldProps.schemaVersion?.const==='string'&&Array.isArray(b.allOf)&&b.allOf.every(guard=>{
            const version=guard?.if?.properties?.schemaVersion?.const;
            const restored=guard?.else?.properties;
            return typeof version==='string'&&version!==oldProps.schemaVersion.const&&guard.then!==undefined&&
              restored&&Object.keys(restored).every(name=>same(restored[name],oldProps[name]))&&
              same(guard,{if:{properties:{schemaVersion:{const:version}}},then:guard.then,else:{properties:restored}});
          })) additive=true;
      // A closed method declaration can gain optional fields. Recurse so changes
      // to existing parameter types, required keys or constraints still fail.
      else if(key==='additionalProperties'&&
        ((source?.id==='journey-project'&&path==='$/$defs/tool/functions')||
         (typeof before.$id==='string'&&/^urn:miniperf:journey-lock:1\.[0-5]\.0$/.test(before.$id)&&
          /^urn:miniperf:journey-lock:1\.[456]\.0$/.test(String(after.$id))&&path==='$/scenarios'))&&
        (a[key] as Schema)?.additionalProperties===false&&(b[key] as Schema)?.additionalProperties===false)
        walk(a[key] as Schema,b[key] as Schema,path+'/*');
      // Runtime already rejects generated action lists. Only the exact
      // transition from a required action to an assertion default is additive.
      else if (key === 'then' && source?.id === 'journey-project' && path === '$/$defs/ai' &&
          same(a.then, {required:['action']}) && same(b.then, runtimeAssertion)) additive = true;
      else if(key==='then'&&source?.id==='journey-project'&&path==='$/$defs/ai'&&same(a.then,runtimeAssertion)&&b.then)
        walk(a.then as Schema,b.then as Schema,path+'/then');
      // A threshold guard cannot affect an older criterion if its required
      // operator was outside the old enum. Retain every prior guard and reject else.
      else if (key==='allOf' && source?.id==='journey-project' && path==='$/reporting/*/criteria/*' &&
          Array.isArray(oldProps.condition?.enum) && !oldProps.condition.enum.includes('!=') &&
          Array.isArray(newProps.condition?.enum) && newProps.condition.enum.includes('!=') &&
          Array.isArray(a.allOf) && Array.isArray(b.allOf) && same(b.allOf,[...a.allOf,{
            if:{properties:{subject:{const:'hits'},condition:{const:'!='}},required:['subject','condition']},
            then:b.allOf.at(-1)?.then,
          }])) additive=true;
      // A new YAML field may introduce conflict and mode checks. Only accept
      // appended guards that are vacuous when all newly declared keys are absent.
      else if (key === 'allOf' && source?.id==='journey-project' &&
          (path==='$/$defs/tool/functions/*' || path==='$' || path==='$/$defs/scenario' || path==='$/$defs/ai' || path==='$/$defs/step/mapping/request' || path==='$/$defs/execution' || path==='$/$defs/browser/mapping' || path==='$/$defs/projectHooks') &&
          Array.isArray(b.allOf) && (a.allOf===undefined || Array.isArray(a.allOf)) &&
          ((a.allOf??[]) as unknown[]).every((item,i)=>same(item,(b.allOf as unknown[])[i])) &&
          b.allOf.slice((a.allOf as unknown[]|undefined)?.length??0).every(guard=>{
            const newKey=(name:unknown)=>typeof name==='string' && Object.hasOwn(newProps,name) && !Object.hasOwn(oldProps,name);
            if(Array.isArray(guard?.not?.required) && guard.not.required.some(newKey))
              return same(guard,{not:{required:guard.not.required}});
            return Array.isArray(guard?.if?.anyOf) && guard.if.anyOf.every((test:Schema)=>
              Array.isArray(test?.required) && test.required.some(newKey)) &&
              same(guard,{if:guard.if,then:guard.then});
          })) additive=true;
      // A new step action appends one choice keyed by a property declared in the same version.
      else if(key==='oneOf'&&source?.id==='journey-project'&&path==='$/$defs/step/mapping'&&
          Array.isArray(a.oneOf)&&Array.isArray(b.oneOf)&&a.oneOf.every((item,i)=>same(item,(b.oneOf as unknown[])[i]))&&
          b.oneOf.slice(a.oneOf.length).every(choice=>{
            const name=choice?.required?.[0];
            return same(choice,{required:[name]})&&Object.hasOwn(newProps,name)&&!Object.hasOwn(oldProps,name);
          })) additive=true;
      // Recording events are closed branches told apart by a required key; each may gain optional fields.
      else if(key==='oneOf'&&path==='$/events/*'&&Array.isArray(a.oneOf)&&Array.isArray(b.oneOf)&&a.oneOf.length===b.oneOf.length)
        a.oneOf.forEach((branch:Schema,i:number)=>walk(branch,(b.oneOf as Schema[])[i],path+'/'+i));
      else if(key==='anyOf'&&source?.id==='journey-project'&&(path==='$/$defs/step'||path==='$/$defs/browser')&&
          Array.isArray(a.anyOf)&&Array.isArray(b.anyOf)&&a.anyOf.length>=2&&b.anyOf.length>=a.anyOf.length&&
          a.anyOf.every((choice:Schema,i:number)=>i===1||same(choice,(b.anyOf as Schema[])[i]))&&a.anyOf[1]?.properties&&b.anyOf[1]?.properties){
        walk(a.anyOf[1],b.anyOf[1],path+'/mapping');
        if(b.anyOf.length>a.anyOf.length)additive=true;
      }
      // The forms of a saved control are compared one by one, so a rule that gains a branch inside one is seen as an addition.
      else if(key==='anyOf'&&/^\$\/scenarios\/\*\/(?:controls|inactiveControls)\/\*$/.test(path)&&
          Array.isArray(a.anyOf)&&Array.isArray(b.anyOf)&&a.anyOf.length===b.anyOf.length)
        a.anyOf.forEach((choice:Schema,i:number)=>walk(choice,(b.anyOf as Schema[])[i],path));
      // The forms of an ai step are compared one by one, so a new pin choice inside one is seen as an addition.
      else if(key==='anyOf'&&source?.id==='journey-project'&&path==='$/$defs/ai'&&
          Array.isArray(a.anyOf)&&Array.isArray(b.anyOf)&&a.anyOf.length===b.anyOf.length)
        a.anyOf.forEach((choice:Schema,i:number)=>walk(choice,(b.anyOf as Schema[])[i],path));
      else if (key === 'anyOf' && Array.isArray(a[key]) && Array.isArray(b[key]) &&
        (a[key] as unknown[]).every((v,i)=>same(v,(b[key] as unknown[])[i]))) additive = true;
      else if (key === 'enum' && Array.isArray(a[key]) && Array.isArray(b[key]) && (a[key] as unknown[]).every(v => (b[key] as unknown[]).includes(v))) additive = true;
      else { errors.push(`${path} constraint ${key} changed`); breaking = true; }
    }
  };
  walk(before, after, '$');
  if (additive || metadata || breaking) {
    if (!change.trim()) errors.push('Change record required');
    if (next[0] !== old[0] || next[1] < old[1] || (next[1] === old[1] && next[2] <= old[2])) errors.push('Version must increase within the same major');
    if (!additive && !breaking && metadata && next[1] !== old[1]) errors.push('Metadata change requires a patch bump');
    if (additive && next[1] <= old[1]) errors.push('Additive change requires a minor bump');
  } else if (oldVersion !== newVersion) errors.push('Unchanged schema must retain its version');
  return errors;
}

/** Select a config reader out of band: schemaVersion can be a legacy user key. */
export function selectConfigVersion(document: unknown, selected: string = '1.0.0'): Version {
  entryFor('config', selected);
  const errors = validate('config', selected, document);
  if (errors.length) throw new Error(`Invalid configuration: ${errors.join('; ')}`);
  return selected as Version;
}
export function minimumConfigVersion(document: unknown): Version {
  return selectConfigVersion(document);
}
