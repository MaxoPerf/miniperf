// Versioned files that MiniPerf writes, reads back or uploads, outside the YAML project.
import {runRecordSchema} from './run-verdict.js';
type Schema = Record<string, unknown>;
const text = {type:'string'};
const object = (required: string[], properties: Schema, more: Schema = {}) =>
  ({type:'object', properties, required, additionalProperties:false, ...more});
const list = (items: Schema, minItems: number, maxItems: number) => ({type:'array', items, minItems, maxItems});
const count = {type:'integer', minimum:0};
const sha256 = {type:'string', pattern:'^[a-f0-9]{64}$'};

// CLI reports are extensible: an added field stays readable by an older consumer.
const open = (required: string[], properties: Schema) => object(required, properties, {additionalProperties:true});
const every = (items: Schema) => ({type:'array', items});
const provider = open(['name','installed','visual','detail'], {name:text, command:text, installed:{type:['boolean','null']},
  visual:{type:'boolean'}, detail:text});
const bindings = open(['secret','env'], {secret:every(text), env:every(text)});

const worker = object(['worker'], {
  worker:{type:'string', pattern:'^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$'}, format:text,
  file:text, files:list(text, 1, 256), pattern:text,
  offsetMs:{type:'integer', minimum:-86400000, maximum:86400000, 'x-unit':'milliseconds'},
  'offset-ms':{type:'integer', minimum:-86400000, maximum:86400000, 'x-unit':'milliseconds'},
}, {oneOf:[{required:['file']},{required:['files']},{required:['pattern']}], not:{required:['offsetMs','offset-ms']}});

const metric = {source:{type:'string', minLength:1, maxLength:256}, metric:{type:'string', minLength:1, maxLength:256}};
const event = {oneOf:[
  object(['service','gap'], {service:count, gap:object(['source','metric'], metric)}),
  object(['service','sample'], {service:count, sample:object(['source','metric','ts','value','unit'], {...metric,
    ts:{type:'number', minimum:0, 'x-unit':'epoch seconds'}, value:{type:'number'},
    unit:{enum:['percent','bytes/s','count','ratio','seconds','milliseconds','unspecified']}})}),
]};

const tier = {type:'object', required:['count','passed','rtHist'], additionalProperties:true};
const report = object(['schemaVersion','provenance','trusted','transaction','step','request','buckets','contentSha256'], {
  schemaVersion:{enum:[1,2,3], description:'1 native journey, 2 imported results, 3 frozen native HTTP run.'},
  provenance:{const:'external'}, trusted:{const:false}, executor:text,
  transaction:tier, step:tier, request:tier,
  buckets:{type:'array', items:{type:'object', required:['timestamp','kind','scenario','transaction','outcome','count','sumRtMs','rtHist'],
    additionalProperties:true}},
  contentSha256:{type:'string', pattern:'^[0-9a-f]{64}$'},
}, {allOf:[
  {if:{properties:{schemaVersion:{const:1}}}, then:{not:{required:['executor']}}, else:{required:['executor']}},
  {if:{properties:{schemaVersion:{const:2}}}, then:{properties:{executor:{const:'external-results-loader'}}}},
]});

const captureRecord = object(['timestamp','sampleKind','label','outcome','elapsedMs'], {
  timestamp:{type:'number', minimum:0, 'x-unit':'epoch milliseconds'},
  sampleKind:{enum:['transaction','step','request']}, label:{type:'string', minLength:1, maxLength:256},
  stepLabel:{type:'string', minLength:1, maxLength:256}, outcome:{enum:['passed','failed_error_code','failed_assertion']},
  elapsedMs:{type:'number', minimum:0, 'x-unit':'milliseconds'}, responseCode:{type:'string', minLength:1, maxLength:32},
  bytes:{type:'number', minimum:0}, connectMs:{type:'number', minimum:0, 'x-unit':'milliseconds'}, latencyMs:{type:'number', minimum:0, 'x-unit':'milliseconds'},
  error:object(['code','message'], {code:{type:'string', maxLength:64}, message:{type:'string', minLength:1, maxLength:4096}}),
}, {if:{properties:{sampleKind:{const:'step'}}}, then:{required:['stepLabel']}, else:{not:{required:['stepLabel']}}});
const verdictCases = (runRecordSchema.oneOf[1] as any).properties.verdict;

export const dataFormats = [
  {id:'result-manifest', title:'Worker result manifest', producers:['result authors'], consumers:['external results loader'],
    changes:'Initial version 1 manifest of worker reports.',
    shape:object(['version','shards'], {version:{const:1}, format:text, shards:list(worker, 1, 64)},
      {anyOf:[{required:['format']},{properties:{shards:{items:{required:['format']}}}}]})},
  {id:'monitor-recording', title:'Monitoring recording', producers:['monitoring services'], consumers:['monitor replay'],
    changes:'Initial version 1 recording of monitoring checks and samples.',
    shape:object(['version','endMs','services','events'], {version:{const:1},
      endMs:{type:'integer', minimum:0, 'x-unit':'epoch milliseconds'},
      services:list(object(['module','criteria'], {module:{const:'monitoring'}, criteria:{type:'array'}}), 1, 128),
      events:{type:'array', items:event, maxItems:100000}})},
  {id:'external-report', title:'Portable external report', producers:['project report CLI','SDK'], consumers:['cloud upload','local automation'],
    changes:'Initial description of report schema versions 1, 2 and 3.', shape:report},
  {id:'portable-capture', title:'Portable capture line', producers:['SDK','external commands','remote case streams'], consumers:['external results loader'],
    changes:'Initial version 1. A capture file is NDJSON: a header line {"format":"miniperf-capture","version":1}, then one sample per line.',
    shape:{oneOf:[object(['format','version'], {format:{const:'miniperf-capture'}, version:{const:1}}), captureRecord]}},
  {id:'cloud-review-file', title:'Saved cloud launch review', producers:['cloud register','cloud review'], consumers:['cloud run','cloud status','cloud cancel','SDK'],
    changes:'Initial version of the review file the CLI saves and reads back before a managed launch.',
    shape:object(['schemaVersion','destination','test'], {schemaVersion:{const:'1.0.0'},
      destination:object(['origin','account','project','name'], {origin:text, account:text, project:text, name:text}),
      test:object(['revision','proof','testId','name','users','count','placement','estimatedVuHours','browsers'], {
        revision:sha256, proof:sha256, testId:{type:'string', pattern:'^tst-[a-f0-9]{10}$'}, name:text,
        users:{type:'integer', minimum:1, maximum:10000}, count:{type:'integer', minimum:1, maximum:10000},
        estimatedVuHours:{type:'number', minimum:0},
        browsers:list({enum:['chrome','chromium','firefox','webkit','edge']}, 0, 5),
        placement:object(['region','count','runnerSize','maxDurationMs'], {region:text, count:{type:'integer', minimum:1},
          runnerSize:{enum:['s','m','l']}, maxDurationMs:{type:'integer', minimum:1000, maximum:86400000, 'x-unit':'milliseconds'},
          syncStartSeconds:{type:'integer', minimum:1, maximum:86400, 'x-unit':'seconds'}, regions:{type:'array'}}),
        runtime:{type:'object'}, publicEnv:{type:'object'}, secretRefs:{type:'object'}, tunnelRefs:{type:'object'},
        resourceSha256:sha256, resourceReads:{type:'array'}})})},
  {id:'import-preview', title:'Result import preview', producers:['MCP results_import_preview'], consumers:['local automation','agents'],
    changes:'Initial version of the offline summary of what a result import would record.',
    shape:object(['format','version','events','transactions','outcomes'], {format:text, version:{type:'integer', minimum:1},
      events:{type:'integer', minimum:1}, transactions:count, outcomes:{type:'object', additionalProperties:count},
      firstMs:{type:'number', 'x-unit':'epoch milliseconds'}, lastMs:{type:'number', 'x-unit':'epoch milliseconds'}})},
  {id:'source-verdict', title:'Imported run source verdict', producers:['runner CLI'], consumers:['local inspection'],
    changes:'Initial version 1 record of the verdict a replayed run carried over from its source run.',
    shape:object(['schema_version','artifact_id','kind','source_verdict'], {schema_version:{const:'1.0.0'},
      artifact_id:{type:'string', pattern:'^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'}, kind:{const:'source'}, source_verdict:verdictCases})},
  {id:'run-error', title:'Failed run JSON envelope', producers:['run --json CLI'], consumers:['local automation','agents'],
    changes:'Initial version of the failure object a --json run prints on stdout.',
    shape:object(['schemaVersion','error'], {schemaVersion:{const:'1.0.0'}, error:{type:'string'}})},
  {id:'editor-check', title:'Project check report', producers:['check --json CLI'], consumers:['editors','local automation','agents'],
    changes:'Initial version of the project diagnostics report.',
    shape:object(['schemaVersion','file','valid','diagnostics'], {schemaVersion:{const:'1.0.0'}, file:{type:'string'}, valid:{type:'boolean'},
      diagnostics:{type:'array', items:object(['line','column','message'], {line:{type:'integer', minimum:1}, column:{type:'integer', minimum:1}, message:{type:'string'}})}})},
  {id:'editor-check', version:'1.1.0' as const, title:'Project check report', producers:['check --json CLI'], consumers:['editors','local automation','agents'],
    changes:'Add optional severity to tell warnings from errors, and optional file for a problem in a flow file. Printed when a report holds either.',
    shape:object(['schemaVersion','file','valid','diagnostics'], {schemaVersion:{anyOf:[{const:'1.0.0'},{const:'1.1.0'}]}, file:{type:'string'}, valid:{type:'boolean'},
      diagnostics:{type:'array', items:object(['line','column','message'], {line:{type:'integer', minimum:1}, column:{type:'integer', minimum:1}, message:{type:'string'},
        severity:{enum:['error','warning'], 'x-since':'1.1.0'}, file:{type:'string', 'x-since':'1.1.0'}})}})},
  {id:'journey-run-result', version:'1.1.0' as const, title:'Finished journey run', producers:['run --json CLI'], consumers:['local automation','agents'],
    changes:'Add optional failedIterations: iterations with a failed step that a fail rule allowed. Printed when there is one.',
    shape:{...open(['completed'], {completed:count, failedIterations:{type:'integer', minimum:1, 'x-since':'1.1.0'}})}},
  {id:'init-result', version:'1.1.0' as const, title:'Starter project result', producers:['init --json CLI'], consumers:['editors','local automation','agents'],
    changes:'Add the login and load types. Printed for those two.',
    shape:open(['file','type'], {file:text, type:{enum:['api','browser','login','load']}})},
  {id:'editor-flow-extract', title:'Flow extraction result', producers:['flow extract --json CLI'], consumers:['editors','local automation','agents'],
    changes:'Initial version of the flow extraction preview and write result.',
    shape:object(['schemaVersion','written','flow','content','project'], {schemaVersion:{const:'1.0.0'}, written:{type:'boolean'},
      flow:{type:'string'}, content:{type:'string'}, project:{type:'string'}})},
  ...([
    ['project-flow-fetch', 'External flow download result', 'project fetch-flows --json CLI', open(['scenario','acquired','files'],
      {scenario:text, acquired:count, files:every(open(['path','sha256'], {path:text, sha256})), updates:every({type:'object'})})],
    ['project-flow-pin', 'Flow snapshot review or pin', 'project pin-flows --json CLI',
      open(['scenario','snapshot','revision','added','removed','changed'], {scenario:text, snapshot:sha256, revision:sha256,
        added:every(text), removed:every(text), changed:every(text), sources:every(open(['path'], {path:text}))})],
    ['project-flow-suggest', 'Reusable flow suggestions', 'project flow-suggest --json CLI', open(['scenario','suggestions'],
      {scenario:text, suggestions:every(open(['flow','from','count','parameters','revision'], {flow:text, from:count, count,
        parameters:every(text), revision:sha256}))})],
    ['project-flow-rewrite', 'Flow call detach preview or applied flow rewrite', 'project flow-detach --json CLI',
      open(['scenario','revision'], {scenario:text, revision:sha256, step:text, flow:text, steps:count})],
    ['library-add', 'Project library preview or write', 'project add-library --json CLI',
      open(['name','directory','files','revision','applied'], {name:text, directory:text, revision:sha256, applied:{type:'boolean'},
        files:every(open(['path','sha256'], {path:text, sha256}))})],
    ['journey-run-result', 'Finished journey run', 'run --json CLI', open(['completed'], {completed:count})],
    ['init-result', 'Starter project result', 'init --json CLI', open(['file','type'], {file:text, type:{enum:['api','browser']}})],
    ['tool-add', 'Project tool declaration preview or write', 'project tools add --json CLI',
      open(['schemaVersion','written','namespace','declaration','project'], {schemaVersion:{const:'1.0.0'}, written:{type:'boolean'},
        namespace:text, declaration:{type:'object'}, project:text})],
    ['tool-try', 'One project tool call result', 'project tools try --json CLI',
      open(['schemaVersion','tool','result'], {schemaVersion:{const:'1.0.0'}, tool:text, result:{}})],
    ['tool-catalog', 'Declared project tools', 'project tools --json CLI', open(['connected','tools'], {connected:{type:'boolean'},
      tools:every(open(['namespace','source','effects','permissions','page','timeoutMs','dynamic','methods'], {namespace:text, source:text,
        effects:every(text), permissions:{type:'object'}, page:{type:'boolean'}, timeoutMs:count, dynamic:{type:'boolean'},
        methods:every(open(['name'], {name:text}))})), server:{type:'object'}})],
    ['ai-settings', 'Saved AI provider settings', 'ai use --json CLI',
      open(['file'], {file:text, reset:{const:true}, compile:open(['provider'], {provider:text}), runtime:open(['provider'], {provider:text})})],
    ['ai-discovery', 'Detected AI providers', 'ai discover --json CLI', open(['providers'], {providers:every(provider)})],
    ['ai-probe', 'Provider capability probe preview or result', 'ai probe --json CLI',
      open(['provider','check','maxTurns','data','estimate','status'], {provider:text, check:text, maxTurns:count, data:text,
        estimate:open(['maxRequests','maxCostUsd'], {maxRequests:count, maxCostUsd:{type:['number','null']}}), status:text,
        elapsedMs:count, toolCalled:{type:'boolean'}, credentialRequired:{type:'boolean'}})],
    ['doctor-report', 'Local readiness report', 'doctor --json CLI', open(['ok','checks','providers','browsers'], {ok:{type:'boolean'},
      checks:every(open(['name','status','detail'], {name:text, status:{enum:['ok','warning','error']}, detail:text})),
      providers:every(provider), browsers:every(open(['name','installed'], {name:text, installed:{type:'boolean'}})),
      estimate:open(['concurrentUsers','maxRequests','maxCostUsd'], {concurrentUsers:count, maxRequests:{type:['integer','null']},
        maxCostUsd:{type:['number','null']}})})],
    ['mcp-import', 'MCP server list or import preview', 'project import-mcp --json CLI', {type:'object', anyOf:[
      open(['servers'], {servers:every(open(['name','supported','source'], {name:text, supported:{type:'boolean'},
        source:{enum:['mcp-stdio','mcp-http',null]}}))}),
      open(['server','source','namespace','methods','ai','revision','applied'], {server:text, source:{enum:['mcp-stdio','mcp-http']},
        namespace:text, methods:{type:'array'}, ai:{const:false}, revision:sha256, applied:{type:'boolean'}})]}],
    ['project-bundle-summary', 'Portable project bundle summary', 'project pack, inspect and unpack --json CLI',
      open(['version','entry','bindings','assets','revision'], {version:{type:'integer', minimum:1}, entry:text, bindings,
        assets:every(open(['path','size','sha256'], {path:text, size:count, sha256})), revision:sha256})],
    ['project-bundle-diff', 'Bundle to project difference', 'project diff --json CLI',
      open(['local','bundle','added','removed','changed','bindings'], {local:sha256, bundle:sha256, added:{type:'array'},
        removed:{type:'array'}, changed:{type:'array'}, bindings:{type:'object'}})],
    ['journey-native-groups', 'Concurrent native execution group plan', 'plan and compile --executor --json CLI',
      open(['schemaVersion','executor','mode','groups','totals'], {schemaVersion:{const:'1.0.0'}, executor:text, mode:{const:'concurrent'},
        groups:every(open(['name','startsAtMs','users','iterations','rampUpMs','requests','runtimeCalls'], {name:text, startsAtMs:{const:0},
          users:count, iterations:count, rampUpMs:count, requests:count, runtimeCalls:count})),
        totals:open(['groups','users','requests','runtimeCalls'], {groups:count, users:count, requests:count, runtimeCalls:count})})],
    ['journey-freeze-receipt', 'Reviewed freeze preview or applied frozen bundle', 'project freeze --json CLI',
      open(['revision','entry','instructions','actions','frozenRevision'], {revision:sha256, entry:text, instructions:count, actions:count,
        frozenRevision:sha256, runtimeAI:{type:'object'}, resourceReview:{type:'object'}, scheduledCalls:count,
        compilerNamespacesOmitted:count, compilerToolsOmitted:{const:true}})],
    ['journey-activate-review', 'Scenario-target activation comparison or applied receipt', 'project activate --json CLI',
      open(['local','bundle','scenario','active','revision','scenarios','changes'], {local:sha256, bundle:sha256,
        scenario:{type:['string','null']}, active:sha256, revision:sha256, scenarios:every(text),
        changes:every(open(['scenario','id','before','after'], {scenario:text, id:text,
          before:{type:['object','null']}, after:{type:['object','null']}}))})],
  ] as [string, string, string, Schema][]).map(([id, title, producer, shape]) => ({id, title, producers:[producer],
    consumers:['local automation','agents'], changes:'Initial version of the '+producer.replace(' CLI','')+' output.', shape})),
];
