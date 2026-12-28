import {runtimeSequenceSchema} from '../journey/runtime-sequence.js';
import {publishedPredicate,publishedAnyPredicate} from './journey-rule.js';
import {controlLabel,controlDestinationPattern} from '../journey/control.js';
import {exactTemplate} from '../journey/header-template.js';
import {nativeApiEngines} from '../journey/project.js';
import {withYamlAliases} from './yaml-aliases.js';
import {fallbackPress,fallbackWait,generatedKinds,pauseAction,scriptAction,locators,maxCompiledActions} from '../journey/twin.js';
import { controlEntry,compiledControlEntry,archiveSchema, readActions, httpAssertionActions, lockedActions, deferredLockSchema, pauseActions, scriptActions, requestActions, locatorLockSchema, originalLockSchema ,currentActions,answeredActions,nextActions} from '../journey/artifacts.js';
import { z } from 'zod';
import {
  browserActions,
  controlActions,
  localEvents,
  loopEvents,
  optionsSchema,
  projectEvents,
  addedProjectEvents,
  serverSchema, legacyServerSchema,
  toolSchema,
} from '../journey/declarations.js';

type Shape = Record<string, unknown>;
const string = { type: 'string', minLength: 1 };
const integer = { type: 'integer', minimum: 1 };
const mapping = { type: 'object' };
const list = (items: Shape) => ({ type: 'array', items });
const ref = (name: string) => ({ $ref: '#/$defs/' + name });
const object = (properties: Shape, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const one = (keys: readonly string[]) => ({
  oneOf: keys.map((key) => ({ required: [key] })),
});
const values = (...names: string[]) => ({ type: 'string', enum: names });
const duration = { anyOf: [string, { type: 'number', minimum: 0 }] };
const mode = values('auto', 'compiled', 'compile-on-run', 'runtime');
const method = {
  ...string,
  pattern: '^[\\w-]+(?:\\.[\\w-]+)+$',
  description:
    'A declared namespace.method. Execution requires explicit trust.',
};
const call = { call: method, with: mapping, save: string };
const hooks = (events: string[]) =>
  object(Object.fromEntries(events.map((event) => [event, list(ref('hook'))])));
const settings = { instructions: list(string), directives: list(string) };
const scope = { ...settings, ai: object({ mode }) };
const common = {
  ...scope,
  variablesLifetime: values('iteration', 'virtualUser'),
  variables: mapping,
  headers: mapping,
  browser: ref('browser'),
};
const engines = ['chrome', 'chromium', 'firefox', 'webkit', 'edge', 'msedge'];
const browserName = {
  anyOf: [
    values(...engines),
    {
      type: 'string',
      pattern:
        '^(?:' +
        engines
          .map((s) =>
            s
              .split('')
              .map((c) => '[' + c + c.toUpperCase() + ']')
              .join(''),
          )
          .join('|') +
        ')$',
    },
  ],
};
const ai = {
  type: 'object',
  required: ['instruction'],
  if: { required: ['mode'], properties: { mode: { const: 'runtime' } } },
  then: { required: ['action'] },
  properties: {
    ...settings,
    mode,
    instruction: {
      ...string,
      description:
        'An instruction to compile, a named flow or a live evaluation.',
    },
    action: values('act', 'assert', 'type', 'read'),
    compiled: mapping,
    input: {},
    tools: list(method),
  },
};
const block = ref('steps');
// download arrived in 1.20.0. Earlier readers keep rejecting it.
const baseActions = browserActions.filter((name) => name !== 'download');
const fields = {
  ...settings,
  ...call,
  save: { anyOf: [string, mapping] },
  id: string,
  label: string,
  mode,
  transaction: string,
  steps: block,
  do: block,
  then: block,
  else: block,
  if: {},
  repeat: { anyOf: [{ type: 'integer', minimum: 0 }, string] },
  'for-each': {},
  as: string,
  index: string,
  counter: mapping,
  use: string,
  assert: {},
  resetVariables: list(string),
  request: {
    type: 'object',
    required: ['url'],
    properties: {
      url: string,
      method: string,
      headers: mapping,
      extract: mapping,
      'extract-jsonpath': mapping,
    },
  },
  ai: { anyOf: [string, ref('ai')] },
  hooks: {},
  ...Object.fromEntries(
    [
      'publish',
      'await',
      'increment',
      'push',
      'pop',
      'barrier',
      ...baseActions,
    ].map((name) => [name, {}]),
  ),
  action: values(...baseActions),
};
// Added in 1.20.0. Earlier readers stay unchanged.
const protocolActions = ['websocket', 'grpc'];
const step = {
  type: 'object',
  properties: fields,
  ...one([...controlActions.filter((key) => ![...protocolActions, 'decide', 'switch', 'while', 'plugin'].includes(key)), 'action', ...baseActions]),
  allOf: [
    { if: { required: ['transaction'] }, then: { required: ['steps'] } },
    { if: { required: ['if'] }, then: { required: ['then'] } },
    {
      if: { anyOf: [{ required: ['repeat'] }, { required: ['for-each'] }] },
      then: {
        ...one(['steps', 'do']),
        properties: { hooks: ref('loopHooks') },
      },
      else: { properties: { hooks: ref('localHooks') } },
    },
  ],
};
// Browser provider keys arrived in 1.31.0. Older readers must not gain them.
const providerKeys={provider:true,capabilities:true,credentialsRef:true} as const;
const { $schema: browserDraft, ...browserOptions } =
  z.toJSONSchema(optionsSchema.omit({frameOrigin:true,...providerKeys}));
const { $schema: serverDraft, ...server } = z.toJSONSchema(legacyServerSchema);
const { $schema: toolDraft, ...tool } = z.toJSONSchema(toolSchema);
// Freeze earlier readers before adding the resource binding.
type ToolDefinition={properties:{functions:{additionalProperties:{properties:Record<string,Shape>}}}};
const methodFields=(tool as unknown as ToolDefinition).properties.functions.additionalProperties.properties;
const resourceField=methodFields.resource;
delete methodFields.resource;
// The read-only declaration was introduced with 1.26; freeze prior readers.
delete methodFields.readOnly;
delete methodFields['read-only'];
const execution = object(
  {
    scenario: string,
    executor: values('journey', 'browser', 'http'),
    driver: values('native', 'playwright'),
    concurrency: { ...integer, maximum: 10000 },
    iterations: integer,
    'ramp-up': duration,
    'hold-for': duration,
    duration,
    arrivalRate: { type: 'number', exclusiveMinimum: 0 },
  },
  ['scenario'],
);

/** Structural editor checks. Files, interpolation, effects and cross-field policies belong to the runner. */
export const journeySchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'urn:miniperf:journey-project:1.0.0',
  title: 'MiniPerf journey project',
  ...object(
    {
      ...common,
      version: { const: 1 },
      name: string,
      workspace: object(scope),
      config: mapping,
      profiles: mapping,
      datasets: mapping,
      pages: mapping,
      tools: {
        type: 'object',
        additionalProperties: { anyOf: [string, ref('tool')] },
      },
      mcp: object({
        servers: { type: 'object', additionalProperties: ref('server') },
      }),
      hooks: ref('projectHooks'),
      execution: { ...list(ref('execution')), minItems: 1 },
      scenarios: {
        type: 'object',
        minProperties: 1,
        additionalProperties: ref('scenario'),
      },
    },
    ['scenarios'],
  ),
  $defs: {
    execution: { ...execution, not: { required: ['duration', 'hold-for'] } },
    scenario: object(
      {
        ...common,
        steps: block,
        flowSnapshot: string,
        browsers: { ...list(browserName), minItems: 1, uniqueItems: true },
        hooks: ref('localHooks'),
      },
      ['steps'],
    ),
    browser: {
      anyOf: [
        browserName,
        {
          ...browserOptions,
          properties: { ...browserOptions.properties, name: browserName },
        },
      ],
    },
    steps: list(ref('step')),
    step: {
      anyOf: [{ type: 'string', pattern: '^\\s*[Uu][Ss][Ee]\\s+\\S' }, step],
    },
    ai,
    server,
    tool: {
      ...tool,
      dependentRequired: {
        headers: ['http'],
        args: ['command'],
        interpreter: ['python'],
        inject: ['class'],
        class: ['inject'],
      },
      ...one(['module', 'package', 'python', 'command', 'http', 'mcp']),
    },
    hook: object(call, ['call']),
    projectHooks: hooks(projectEvents),
    localHooks: hooks(localEvents),
    loopHooks: hooks(loopEvents),
  },
};

const compiledKeys=['click','type','storeText','storeValue','assertText','assertValue','assertTitle','assertPageContains'];
const compiledItem={
  ...object({id:string,...Object.fromEntries(compiledKeys.map(key=>[key,
    ['click','storeText','storeValue'].includes(key)?{anyOf:[mapping,string]}:mapping]))}),
  ...one(compiledKeys),
};
const orderedProject={...journeySchema,$id:'urn:miniperf:journey-project:1.1.0',
      $defs:{...journeySchema.$defs,ai:{...ai,properties:{...ai.properties,
        compiled:{anyOf:[mapping,{...list(compiledItem),minItems:1,maxItems:maxCompiledActions}],
          description:'Run each action in order. Within one action, locators are ordered alternatives for one element.'}
      }}}
    };
const resizableProject = {...orderedProject,$id:'urn:miniperf:journey-project:1.2.0',
      $defs:{...orderedProject.$defs,execution:{
        ...orderedProject.$defs.execution,
        properties:{...execution.properties,initialConcurrency:{...integer,maximum:10000,
          description:'Starting users per browser for timed journeys. Must not exceed concurrency.'}},
      }}
    };
const sequenceProject={...resizableProject,$id:'urn:miniperf:journey-project:1.4.0',
  $defs:{...resizableProject.$defs,ai:{...orderedProject.$defs.ai,properties:{
    ...orderedProject.$defs.ai.properties,
    action:{anyOf:[ai.properties.action,{...list(values(...generatedKinds)),minItems:1,maxItems:maxCompiledActions}],
      description:'Use an ordered list to constrain generated actions. Repeat a kind for each required check.'},
  }}}
};
const formItem={
  ...object({id:string,go:string,press:mapping,wait:mapping}),
  ...one(['go','press','wait']),
};
const previousPins=sequenceProject.$defs.ai.properties.compiled;
const formProject={...sequenceProject,$id:'urn:miniperf:journey-project:1.5.0',
  $defs:{...sequenceProject.$defs,ai:{...sequenceProject.$defs.ai,properties:{
    ...sequenceProject.$defs.ai.properties,
    compiled:{...previousPins,anyOf:[...previousPins.anyOf,
      {...list({anyOf:[compiledItem,formItem]}),minItems:1,maxItems:maxCompiledActions}],
      description:'Pin reviewed actions in order, including go, press and wait. Use locators for alternatives within one action.'},
  }}}
};
const inputProject={...formProject,$id:'urn:miniperf:journey-project:1.6.0',
  $defs:{...formProject.$defs,ai:{...formProject.$defs.ai,properties:{
    ...formProject.$defs.ai.properties,
    formInputs:{
      description:'Public fixture inputs for a generated form. Enter each value once at the corresponding simple CSS ID.',
      type:'object',minProperties:1,maxProperties:40,
      propertyNames:{pattern:'^#[A-Za-z][A-Za-z0-9_-]{0,63}$'},
      additionalProperties:{type:'string',minLength:1,maxLength:8192,pattern:'^(?!.*\\$\\{)[^\\x00-\\x1f\\x7f-\\x9f\\u2028\\u2029]+$'},
    },
  }}}
};
function formInputSchema(){
  const schema=withYamlAliases(inputProject);
  const defs=schema.$defs as Record<string,{allOf:unknown[]}>;
  defs.ai.allOf.push({
    if:{anyOf:[{required:['formInputs']},{required:['form-inputs']}]},
    then:{not:{anyOf:[{required:['compiled']},{required:['input']},{required:['tools']},
      {required:['mode'],properties:{mode:{const:'runtime'}}}]}}
  });
  return schema;
}
function syntheticDataSchema(){
  const schema=formInputSchema();
  schema.$id='urn:miniperf:journey-project:1.7.0';
  const defs=schema.$defs as Record<string,{properties: Record<string,unknown>;allOf:unknown[]}>;
  defs.ai.properties.data={const:'synthetic',description:'Let the compiler propose fictional form values for review and frozen replay.'};
  defs.ai.allOf.push({
    if:{anyOf:[{required:['data']}]},
    then:{not:{anyOf:[...['formInputs','form-inputs','compiled','input','tools'].map(name=>({required:[name]})),
      {required:['mode'],properties:{mode:{const:'runtime'}}}]}}
  });
  return schema;
}
function directiveFileSchema(){
  const schema=syntheticDataSchema();
  schema.$id='urn:miniperf:journey-project:1.8.0';
  type Scope={properties:Shape};
  const {properties,$defs}=schema as unknown as {properties:Shape; $defs:{ai:Scope;scenario:Scope;step:{anyOf:Scope[]}}};
  for(const scope of [properties,(properties.workspace as Scope).properties,$defs.scenario.properties,
      $defs.step.anyOf[1].properties,$defs.ai.properties]){
    scope.directives=list({anyOf:[string,object({file:string},['file'])]});
    scope.instructions={...scope.instructions as Shape,deprecated:true,description:'Legacy file list. Use directives with {file: path}.'};
  }
  return schema;
}
function retrySchema() {
  const schema = directiveFileSchema();
  schema.$id = 'urn:miniperf:journey-project:1.9.0';
  type Request = { properties: Shape; allOf: Shape[] };
  const defs = schema.$defs as { step: { anyOf: { properties: { request: Request } }[] } };
  const request = defs.step.anyOf[1].properties.request;
  request.properties.retry = withYamlAliases({
    ...object({
      attempts: { type: 'integer', minimum: 2, maximum: 5, description: 'Total attempts including the first request.' },
      delayMs: { ...integer, maximum: 60000, description: 'Milliseconds to wait before each retry.' },
      statuses: { ...list({ enum: [429, 502, 503, 504] }), minItems: 1, uniqueItems: true },
    }, ['attempts', 'delayMs', 'statuses']),
    description: 'Retry a bodyless GET (default) or HEAD when the response status is listed.',
  });
  request.allOf.push({
    if: { anyOf: [{ required: ['retry'] }] },
    then: {
      properties: { method: { pattern: '^(?:[Gg][Ee][Tt]|[Hh][Ee][Aa][Dd])$' } },
      not: { anyOf: ['body', 'json', 'form', 'multipart'].map(key => ({ required: [key] })) },
    },
  });
  return schema;
}
// The default applies only to runtime decisions. Generated instructions may
// still use an ordered action list, which cannot authorize runtime operations.
export const runtimeAssertion = {
  properties: { action: { ...ai.properties.action, default: 'assert' } },
};
function runtimeAssertionSchema() {
  const schema = retrySchema();
  schema.$id = 'urn:miniperf:journey-project:1.10.0';
  const defs = schema.$defs as { ai: { then: Shape; properties: { action: Shape } } };
  defs.ai.then = runtimeAssertion;
  defs.ai.properties.action.description =
    'Runtime AI defaults to assert when action is omitted. For generated actions, use an ordered list and repeat a kind for each required check.';
  return schema;
}
function runtimeLookupSchema(){
  const schema=runtimeAssertionSchema();
  schema.$id='urn:miniperf:journey-project:1.11.0';
  const defs=schema.$defs as Record<string,{properties:Record<string,unknown>}>;
  defs.ai.properties.tools={
    ...list({anyOf:[method,object({call:method,with:mapping},['call'])]}),
    description:'A name permits a model request. A runtime call fetches required evidence before evaluation.'
  };
  return schema;
}
function resourceSchema(){
  const schema=runtimeLookupSchema();
  schema.$id='urn:miniperf:journey-project:1.12.0';
  const fields=(schema.$defs as {tool:ToolDefinition}).tool.properties.functions.additionalProperties.properties;
  fields.resource={...resourceField,description:'Fixed MCP text resource URI. The method takes no arguments.'};
  return schema;
}
function tunnelServerSchema(){
  const schema=resourceSchema();
  schema.$id='urn:miniperf:journey-project:1.13.0';
  const {$schema,...definition}=z.toJSONSchema(serverSchema);
  (schema.$defs as Record<string,unknown>).server=withYamlAliases(definition);
  return schema;
}
function formLocatorSchema(){
  const schema=tunnelServerSchema();
  schema.$id='urn:miniperf:journey-project:1.14.0';
  // Older structural schemas already accepted open mappings. Offer explicit
  // editor completions while retaining the legacy forms for older projects.
  const page=z.string().min(1);
  const target=z.strictObject({target:page});
  const pin=z.strictObject({
    id:z.string().optional(),
    wait:z.union([z.strictObject({locators}),fallbackWait,target,fallbackWait.omit({locators:true}).extend({target:page})])
  }).or(z.strictObject({
    id:z.string().optional(),
    press:z.union([fallbackPress,fallbackPress.omit({locators:true}).extend({target:page})])
  }));
  const {$schema,...choice}=z.toJSONSchema(pin);
  const compiled=(schema.$defs as {ai:{properties:{compiled:{anyOf:Shape[];description:string}}}}).ai.properties.compiled;
  compiled.anyOf.push(choice,{...list({anyOf:[choice,withYamlAliases(compiledItem),formItem]}),minItems:1,maxItems:maxCompiledActions});
  compiled.description='Use ordered locators or a named page target for reviewed waits and key presses. A press dispatches once.';
  return schema;
}
function nativeApiSchema(){
  const schema=formLocatorSchema();
  schema.$id='urn:miniperf:journey-project:1.15.0';
  const properties=schema.properties as Shape;
  // Preserve the complete legacy array grammar. A native driver is a separate,
  // fixed schedule and cannot be mixed into browser or timed executions.
  const fixed=object({
    scenario:string,executor:{const:'http'},driver:values(...nativeApiEngines()),
    concurrency:execution.properties.concurrency,iterations:integer,
  },['scenario','executor','driver']);
  properties.execution={
    anyOf:[properties.execution,{...list(fixed),minItems:1,maxItems:1}],
    description:'Use one HTTP execution with fixed iterations to run a native API driver.',
  };
  return schema;
}
function independentRampSchema(){
  const schema=nativeApiSchema();
  schema.$id='urn:miniperf:journey-project:1.16.0';
  const row=(schema.$defs as {execution:{properties:Shape;allOf:Shape[]}}).execution;
  const workers={...integer,maximum:10000,
    description:'Ramp HTTP users independently on this many workers. Local replay simulates the same groups. Each user gets its first pass even if the ramp timer runs late.'};
  const names=['rampWorkers','ramp-workers'];
  const has=(name:string)=>({required:[name]});
  for(const name of names)row.properties[name]=workers;
  row.allOf.push({not:{required:names}},{
    if:{anyOf:names.map(has)},
    then:{
      required:['executor'],properties:{executor:{const:'http'}},
      anyOf:[has('rampUp'),has('ramp-up')],
      not:{anyOf:['driver','arrivalRate','arrival-rate','initialConcurrency','initial-concurrency'].map(has)},
    },
  });
  return schema;
}
function headerTemplateSchema(){
  const schema=independentRampSchema();
  schema.$id='urn:miniperf:journey-project:1.17.0';
  const scenario=(schema.$defs as {scenario:{properties:Shape}}).scenario;
  for(const scope of [schema.properties as Shape,scenario.properties]){
    scope.headers={
      anyOf:[scope.headers,{type:'string',pattern:exactTemplate.source}],
      description:'Use a header mapping or one reference that resolves to a mapping, such as ${config.defaultHeaders}.',
    };
  }
  return schema;
}
function frameOriginSchema(){
  const schema=headerTemplateSchema();
  schema.$id='urn:miniperf:journey-project:1.18.0';
  const browser=(schema.$defs as {browser:{anyOf:Shape[]}}).browser;
  const {$schema,...options}=z.toJSONSchema(optionsSchema.omit(providerKeys));
  browser.anyOf[1]=withYamlAliases({...options,properties:{...options.properties,name:browserName}});
  return schema;
}
function rowBrowserSchema(){
  const schema=frameOriginSchema();
  schema.$id='urn:miniperf:journey-project:1.19.0';
  const row=(schema.$defs as {execution:{properties:Shape;allOf:Shape[]}}).execution;
  row.properties.browser={...browserName,description:'Select one browser for this execution. Repeat the scenario with another browser to split users.'};
  for(const key of ['rampWorkers','ramp-workers'])row.allOf.push({not:{required:['browser',key]}});
  return schema;
}
function addShorthandExtractorKeys(schema:ReturnType<typeof rowBrowserSchema>){
  const defs=schema.$defs as {step:{anyOf:{properties:{request:{properties:Shape;allOf?:Shape[]}}}[]}};
  const {request}=defs.step.anyOf[1].properties;
  const mapping={type:'object'};
  const added=withYamlAliases({type:'object',properties:{
    'extract-regexp':mapping,'extract-xpath':mapping,'extract-css-jquery':mapping,
  }});
  Object.assign(request.properties,added.properties);
  request.allOf=[...request.allOf??[],...added.allOf as Shape[]??[]];
}
function addProtocolSteps(schema:ReturnType<typeof rowBrowserSchema>){
  const step=(schema.$defs as {step:{anyOf:{properties:Shape;oneOf:Shape[]}[]}}).step.anyOf[1];
  const shared={
    url:string,headers:mapping,timeout:duration,receive:{type:'integer',minimum:0,maximum:10000},
    assert:{},'assert-jsonpath':list(mapping),extract:mapping,'extract-jsonpath':mapping,
  };
  step.properties.websocket={...withYamlAliases(object({...shared,protocols:list(string),send:{},
    status:{type:'integer',minimum:1000,maximum:4999,description:'Expected close code. Waits for the server to close.'},
  },['url'])),description:'Open a ws:// or wss:// connection, send messages, receive replies and close.'};
  step.properties.grpc={...withYamlAliases(object({...shared,proto:{anyOf:[string,{...list(string),minItems:1}]},method:string,message:mapping,
    status:{anyOf:[{type:'integer',minimum:0,maximum:16},string],description:'Expected gRPC status name or number. Defaults to OK.'},
  },['url','proto','method'])),description:'Call a unary or server streaming method on a grpc:// or grpcs:// address.'};
  for(const key of protocolActions)step.oneOf.push({required:[key]});
}
function addHeaderRules(schema:ReturnType<typeof rowBrowserSchema>){
  const scenario=(schema.$defs as {scenario:Shape}).scenario;
  const added=withYamlAliases({type:'object',properties:{headerRules:{
    type:'object',
    // An origin with an optional path, or one that starts with a variable.
    propertyNames:{pattern:'^([Hh][Tt][Tt][Pp][Ss]?://[^*?#]+|[$][{].*)$'},
    additionalProperties:mapping,
    description:'Headers sent only to matching URLs, keyed by origin and optional path. A path covers everything below it.',
  }}});
  for(const scope of [schema as Shape,scenario]){
    Object.assign(scope.properties as Shape,added.properties);
    scope.allOf=[...scope.allOf as Shape[]??[],...added.allOf as Shape[]??[]];
  }
}
function addDownloadStep(schema:ReturnType<typeof rowBrowserSchema>){
  const step=(schema.$defs as unknown as {step:{anyOf:[Shape,{properties:Record<string,Shape>;oneOf:Shape[]}]}}).step.anyOf[1];
  step.properties.download={};
  step.properties.action=values(...browserActions);
  step.oneOf.push({required:['download']});
}
function addMonitors(schema:ReturnType<typeof rowBrowserSchema>){
  const rows={type:'array',minItems:1,items:{type:'object'}};
  (schema.properties as Shape).monitors={type:'object',
    description:'Signals polled by one worker during the run, with failure criteria on them.',
    properties:{
      include:{type:'array',maxItems:128,items:{...object({path:string,as:string,with:mapping,profile:string,sha256:string},['path','as'])}},
      criteria:rows,
      replay:{type:'boolean'},
    },
    additionalProperties:rows,
  };
}
function addApiDestinations(schema:ReturnType<typeof rowBrowserSchema>){
  const scoped=(schema.$defs as unknown as {ai:{properties:Shape}}).ai;
  scoped.properties.allow={
    ...object({
      origins:{type:'array',minItems:1,maxItems:16,items:{type:'string',pattern:'^https?://[^\\s/?#@*]+$'}},
      methods:{type:'array',minItems:1,items:values('GET','HEAD','POST','PUT','PATCH','DELETE')},
      calls:{type:'integer',minimum:1,maximum:10000},
    },['origins']),
    description:'HTTP only. Reviewed destinations for compiled requests and for runtime act and type, which also require calls.',
  };
  // A compiled HTTP step orders requests. Append choices so earlier readers' choices stay unchanged.
  const action=scoped.properties.action as {anyOf:Shape[]};
  action.anyOf=[...action.anyOf,{const:'request'},
    {type:'array',items:{const:'request'},minItems:1,maxItems:maxCompiledActions}];
}
function addCompiledPauseAndScript(schema:ReturnType<typeof rowBrowserSchema>){
  const ai=(schema.$defs as unknown as {ai:{properties:Record<'action'|'compiled',{anyOf:Shape[]}>}}).ai.properties;
  ai.action.anyOf.push({type:'array',minItems:1,maxItems:1,items:{const:'scriptEval'}});
  const added=[pauseAction,scriptAction].map(item=>{
    const {$schema,...definition}=z.toJSONSchema(item);
    return withYamlAliases(definition);
  });
  ai.compiled.anyOf.push(...added,{type:'array',minItems:1,maxItems:maxCompiledActions,items:{anyOf:[...added,withYamlAliases(compiledItem)]}});
}
// Extend the published action union so every older lock stays valid unchanged.
function pausedScriptLockSchema(includeReads=false){
  const schema=z.toJSONSchema(deferredLockSchema,{reused:'ref'});
  const added=[pauseActions,scriptActions,requestActions,...(includeReads?[readActions,httpAssertionActions]:[])].map(item=>{
    const {$schema,...definition}=z.toJSONSchema(item);
    return definition;
  });
  function visit(node:unknown){
    if(!node||typeof node!=='object')return;
    Object.values(node).forEach(visit);
    const {properties}=node as {properties?:Record<string,unknown>};
    if(properties&&Object.hasOwn(properties,'actions'))(properties.actions as {anyOf:unknown[]}).anyOf.push(...added);
  }
  visit(schema);
  return schema;
}
// 1.5.0: select, hover, drag, upload, assertValue, switchFrame and dialog.
function pointerLockSchema(predicate:typeof publishedPredicate|typeof publishedAnyPredicate=publishedPredicate){
  const schema=predicateLockSchema(predicate);
  const added=[currentActions,answeredActions].map(item=>{
    const {$schema,...definition}=z.toJSONSchema(item);
    return definition;
  });
  function visit(node:unknown){
    if(!node||typeof node!=='object')return;
    Object.values(node).forEach(visit);
    const {properties}=node as {properties?:Record<string,unknown>};
    if(properties&&Object.hasOwn(properties,'actions'))(properties.actions as {anyOf:unknown[]}).anyOf.push(...added);
  }
  visit(schema);
  return {...schema,$id:'urn:miniperf:journey-lock:1.5.0'};
}
// 1.6.0: what a line can also do: double click, right click, mouse down, up and out, submit, editing, a pause or a script of a fixed template
// inside a line, windows, values kept in variables, output, and checks of the title, the page text and the address.
function lineLockSchema(){
  const schema=pointerLockSchema(publishedAnyPredicate);
  const {$schema,...definition}=z.toJSONSchema(nextActions);
  function visit(node:unknown){
    if(!node||typeof node!=='object')return;
    Object.values(node).forEach(visit);
    const {properties}=node as {properties?:Record<string,unknown>};
    if(properties&&Object.hasOwn(properties,'actions'))(properties.actions as {anyOf:unknown[]}).anyOf.push(definition);
  }
  visit(schema);
  return {...schema,$id:'urn:miniperf:journey-lock:1.6.0'};
}
function predicateLockSchema(predicate:typeof publishedPredicate|typeof publishedAnyPredicate=publishedPredicate){
  const schema=pausedScriptLockSchema(true);
  const scenarios=schema.properties!.scenarios as {additionalProperties:{properties:Shape}};
  const compiled=compiledControlEntry.extend({predicate});
  const active=z.union([compiled,controlEntry.options[1]]);
  for(const [key,item] of [['controls',active],['inactiveControls',compiled]] as const){
    const {$schema,...definition}=z.toJSONSchema(item);
    scenarios.additionalProperties.properties[key]={type:'array',maxItems:100,items:definition};
  }
  return {...schema,$id:'urn:miniperf:journey-lock:1.4.0',title:'MiniPerf compilation lock'};
}
function addThinkTime(schema:ReturnType<typeof rowBrowserSchema>){
  const defs=schema.$defs as unknown as {scenario:Shape;step:{anyOf:{properties:{request:Shape}}[]}};
  const added=withYamlAliases({type:'object',properties:{thinkTime:{...duration,
    description:'Wait after a passed HTTP request. A request value replaces the scenario default. Zero turns it off.',
  }}});
  for(const scope of [defs.scenario,defs.step.anyOf[1].properties.request]){
    scope.properties={...scope.properties as Shape,...added.properties as Shape};
    scope.allOf=[...scope.allOf as Shape[]??[],...added.allOf as Shape[]??[]];
  }
}
function addLifecycleEvents(schema:ReturnType<typeof rowBrowserSchema>){
  const scoped=(schema.$defs as unknown as {projectHooks:{properties:Shape}}).projectHooks;
  const added=withYamlAliases({type:'object',properties:Object.fromEntries(addedProjectEvents.map(event=>[event,list(ref('hook'))]))});
  Object.assign(scoped.properties,added.properties);
  const hooks=scoped as Shape;
  hooks.allOf=[...hooks.allOf as Shape[]??[],...added.allOf as Shape[]??[]];
}
function addSensitiveResults(schema:ReturnType<typeof rowBrowserSchema>){
  const defs=schema.$defs as unknown as {step:{anyOf:{properties:Shape}[]};hook:{properties:Shape}};
  const sensitive={type:'boolean',description:'Mask the saved result in failure messages and runtime AI inputs.'};
  // The hook definition is closed, and the step one is open for readers.
  defs.step.anyOf[1].properties.sensitive=sensitive;
  defs.hook.properties={...defs.hook.properties,sensitive};
}
function addRequestSigning(schema:ReturnType<typeof rowBrowserSchema>){
  const defs=schema.$defs as unknown as {step:{anyOf:{properties:{request:{properties:Shape}}}[]}};
  defs.step.anyOf[1].properties.request.properties.sign={...object({secret:string,header:string},['secret']),
    description:'Sign the method, path, query and body of each same-origin hop with HMAC-SHA256. The header defaults to x-signature.'};
}
function addCookieTransfer(schema:ReturnType<typeof rowBrowserSchema>){
  const defs=schema.$defs as unknown as {step:{anyOf:{properties:{request:{properties:Shape;allOf?:Shape[]}}}[]}};
  const {request}=defs.step.anyOf[1].properties;
  const added=withYamlAliases({type:'object',properties:{cookieTransfer:{enum:['from-browser','to-browser','both'],
    description:'Copy cookies between the API cookie jar and the browser context. Needs a browser and cookies.'}}});
  Object.assign(request.properties,added.properties);
  request.allOf=[...request.allOf??[],...added.allOf as Shape[]??[]];
}
// Additions of the unreleased 1.20.0 project schema. Add one row for each feature
// and its detector in schemas/index.ts.
const release120=[
  {change:'Extract HTTP response values with the keys extract-regexp, extract-xpath and extract-css-jquery.',add:addShorthandExtractorKeys},
  {change:'Add websocket and grpc steps.',add:addProtocolSteps},
  {change:'Mask saved step and hook results with sensitive: true.',add:addSensitiveResults},
  {change:'Sign HTTP requests with request.sign.',add:addRequestSigning},
  {change:'Share cookies between an API request and the browser with request.cookieTransfer.',add:addCookieTransfer},
  {change:'Limit headers to an origin and path with headerRules, for browser and HTTP requests.',add:addHeaderRules},
  {change:'Save a file from a click with the download action.',add:addDownloadStep},
  {change:'Poll monitor sources during a journey run and fail it on their criteria.',add:addMonitors},
  {change:'Let HTTP runtime AI and HTTP compilation send requests to destinations listed under ai.allow.',add:addApiDestinations},
  {change:'Pin pauses and literal page scripts in ai.compiled and compile one script with action scriptEval.',add:addCompiledPauseAndScript},
  {change:'Wait after HTTP journey requests with thinkTime on a scenario or request.',add:addThinkTime},
  {change:'Add project hooks around scenarios, workers, navigation and inference, and for skipped blocks and retries.',add:addLifecycleEvents},
];
function release120Schema(){
  // The step definition is shared with earlier readers. Edit a copy.
  const schema=structuredClone(rowBrowserSchema());
  schema.$id='urn:miniperf:journey-project:1.20.0';
  for(const {add} of release120)add(schema);
  return schema;
}
// Native API plans gain request.upload and request.cleanup. Every earlier schema stays as published.
function addNativeIntentKeys(schema:ReturnType<typeof rowBrowserSchema>){
  const defs=schema.$defs as unknown as {step:{anyOf:{properties:{request:{properties:Shape}}}[]}};
  const {request}=defs.step.anyOf[1].properties;
  Object.assign(request.properties,withYamlAliases({type:'object',properties:{
    upload:{...object({field:string,filename:string,contentType:string,content:string},['field','filename','content']),
      description:'Send one multipart file part of literal content from a native API plan.'},
    cleanup:{type:'boolean',description:'Run this native API step after the others, even after a failure.'},
  }}).properties as Shape);
}
function release121Schema(){
  const schema=structuredClone(release120Schema());
  schema.$id='urn:miniperf:journey-project:1.21.0';
  addNativeIntentKeys(schema);
  return schema;
}
function release1211Schema(){
  const schema=structuredClone(release121Schema());
  schema.$id='urn:miniperf:journey-project:1.21.1';
  // Both values were already open mappings. Describe what 1.21.1 readers accept in them.
  const seen=new Set<object>();
  (function describe(node:unknown){
    if(!node||typeof node!=='object'||seen.has(node))return;
    seen.add(node);
    const properties=(node as {properties?:Record<string,Record<string,unknown>>}).properties;
    for(const [key,text] of [['select','value or option may be a list, to select several options.'],
      ['drag','sourcePosition and targetPosition are points inside source and target.']]as const){
      const property=properties?.[key];
      if(property&&!Object.keys(property).length)properties![key]={description:text};
    }
    Object.values(node).forEach(describe);
  })(schema);
  return schema;
}
function release1212Schema(){
  const schema=structuredClone(release1211Schema());
  schema.$id='urn:miniperf:journey-project:1.21.2';
  const seen=new Set<object>();
  (function describe(node:unknown){
    if(!node||typeof node!=='object'||seen.has(node))return;
    seen.add(node);
    const properties=(node as {properties?:Record<string,{description?:string}>}).properties;
    for(const [key,text] of [['upload','With chooser true, click the element and give the files to the picker it opens.'],
      ['drag','With points, draw through each point inside source.']]as const){
      const property=properties?.[key];
      if(property&&property.description!==undefined)property.description+=' '+text;
      else if(property&&!Object.keys(property).length)properties![key]={description:text};
    }
    Object.values(node).forEach(describe);
  })(schema);
  return schema;
}
function release122Schema(){
  const schema=structuredClone(release1212Schema());
  schema.$id='urn:miniperf:journey-project:1.22.0';
  const pin={type:'string',pattern:'^\\d+\\.\\d+(\\.\\d+)?$',
    description:'Exact engine version a native API run requires. A different or unreadable version fails before traffic.'};
  Object.assign(schema.properties as Shape,{driverVersion:pin,'driver-version':pin});
  return schema;
}
const hasKey=(key:string)=>({type:'object',required:[key]});
const hasQuestion=(key:string)=>({...hasKey(key),properties:{[key]:hasKey('ai')}});
// Each selector claims a new control form. All former action shapes go through
// the original mapping, including ordinary if, repeat and selector waits.
export const controlSelectors = [
  hasKey('decide'),hasKey('switch'),hasKey('while'),hasKey('until'),hasQuestion('if'),
  withYamlAliases(hasQuestion('waitFor')),
];
// JSON Schema bounds numbers directly. For unit-bearing strings, compare the
// integer digits by length then lexically, and the fractional digits lexically.
function exceedsTimeLimit(unit:string,whole:string,fraction:string){
  const above=(limit:string,integer:boolean)=>Array.from(limit).flatMap((digit,i)=>{
    if(digit==='9')return [];
    const higher=digit==='8'?'9':'['+(Number(digit)+1)+'-9]';
    const tail=integer?'[0-9]{'+(limit.length-i-1)+'}':'[0-9]*';
    return limit.slice(0,i)+higher+tail;
  });
  const integers=['[1-9][0-9]{'+whole.length+',}',...above(whole,true)];
  const excess=['(?:'+integers.join('|')+')(?:\\.[0-9]+)?'];
  if(fraction)excess.push(whole+'\\.(?:'+above(fraction,false).join('|')+')');
  return {pattern:'^0*(?:'+excess.join('|')+')'+unit+'$'};
}
// Scalar controls claim only question positions. Native if expressions and
// selector waits remain on the existing grammar.
const questionPattern='^\\s*[^#.\\[\\s]\\S*\\s+[\\s\\S]+\\?\\s*$';
export const scalarSelectors=['decide','switch','while','until','if','waitFor'].map(key=>{
  if(key==='if')return {...hasKey(key),properties:{if:{type:'string',pattern:questionPattern}}};
  const selector={...hasKey(key),properties:{[key]:{type:'string'}}};
  return key!=='waitFor'?selector:withYamlAliases({...selector,anyOf:[
    {required:['maxAttempts']},{required:['refresh']},{required:['interval']},
    {properties:{waitFor:{pattern:questionPattern}}},
  ]});
});
function controlProject(scoped=false){
  const schema=structuredClone(providerSchema());
  schema.$id='urn:miniperf:journey-project:1.32.0';
  const executions=(schema.properties as {execution:{anyOf:Shape[]}}).execution;
  executions.anyOf.push({...list(object({
    executor:{const:'browser'},driver:values('playwright','selenium','k6-browser'),
    browser:values('chrome','chromium'),scenario:string,iterations:integer,concurrency:execution.properties.concurrency,
  },['executor','driver','scenario'])),minItems:1,maxItems:1});
  const question={...string,maxLength:2000,pattern:'^(?![\\s\\S]*\\$\\{)[\\s\\S]*\\S'};
  const options=scoped?{mode,instructions:settings.instructions,directives:list({anyOf:[string,object({file:string},['file'])]})}:{};
  const predicate=object({ai:question,...options},['ai']);
  const label={...string,pattern:controlLabel.source};
  const labels={type:'array',minItems:2,maxItems:100,uniqueItems:true,items:label};
  const decision=object({ai:question,choices:labels,...options},['ai']);
  const common={id:{...question,maxLength:512},label:string,hooks:ref('localHooks'),...options};
  const refresh=object({url:{...string,maxLength:2048,pattern:'^https?://(?![^/?#]*@)(?!.*\\$\\{)[^/#?\\s]+[^#\\s]*$'},method:values('GET','HEAD')},['url']);
  const time={anyOf:[{...integer,maximum:2147483647},{...string,
    not:{anyOf:[exceedsTimeLimit('ms','2147483647',''),exceedsTimeLimit('s','2147483','647'),
      exceedsTimeLimit('m','35791','39410')]},
    pattern:'^(?!0+(?:\\.0+)?(?:ms|s|m)$)(?:[0-9]+(?:\\.0+)?ms|[0-9]+(?:\\.[0-9]{1,3}0*)?s|[0-9]+(?:\\.(?:[0-9]{1,4}|[0-9]{4}[05])0*)?m)$'}]};
  const attempts={...integer,maximum:30};
  const bounds={refresh,timeout:time,interval:time};
  const loop={...common,hooks:ref('loopHooks'),...bounds,steps:block,do:block};
  const save={...string,maxLength:2000,pattern:controlDestinationPattern.source};
  const cases={type:'object',minProperties:2,maxProperties:100,propertyNames:label,additionalProperties:block};
  function forms(scalar:boolean){
    const test=scalar?question:predicate;
    return [
      object({...common,...(scalar?{decide:question,choices:labels}:{decide:decision}),save},['decide','save']),
      object({...common,switch:test,cases},['switch','cases']),
      {...object({...loop,while:test,maxAttempts:attempts},['while','maxAttempts','timeout']),...one(['steps','do'])},
      {...object({...loop,repeat:attempts,until:test},['repeat','until','timeout']),...one(['steps','do'])},
      object({...common,if:test,then:block,else:block},['if','then']),
      scalar?object({...common,waitFor:question,...bounds,maxAttempts:attempts},['waitFor','maxAttempts','timeout']):
        object({...common,waitFor:object({ai:question,...bounds,maxAttempts:attempts,...options},['ai','maxAttempts','timeout'])},['waitFor']),
    ];
  }
  const defs=schema.$defs as Record<string,Shape>;
  if(scoped){
    schema.$id='urn:miniperf:journey-project:1.33.0';
    (defs.step.anyOf as Shape[]).push({...string,maxLength:2000,pattern:'^\\s*\\S+\\s+[\\s\\S]*\\S',
      description:'A natural instruction. Use an explicit ai mapping for options.'});
    // Retain the complete 1.25 AI grammar as an alternative. The new
    // branch widens runtime form support without altering published guards.
    const previousAi=structuredClone(defs.ai);
    const toolFields=(defs.tool as unknown as ToolDefinition).properties.functions.additionalProperties.properties;
    toolFields.readOnly={type:'boolean',description:'Declare a tool method read-only for required compile lookups.'};
    toolFields['read-only']=toolFields.readOnly;
    const method=(defs.tool as unknown as ToolDefinition).properties.functions.additionalProperties;
    Object.assign(method,{allOf:[{not:{required:['readOnly','read-only']}}]});
    const owner=defs.ai as {properties:{action:{anyOf:Shape[];description:string}};then:Shape};
    const formRule=(owner as unknown as {allOf:Array<{if?:{anyOf?:Array<{required?:string[]}>};then?:{not?:{anyOf:Shape[]}}}>}).allOf.find(rule=>
      rule.if?.anyOf?.some(item=>item.required?.includes('formInputs')));
    if(!formRule?.then?.not)throw Error('Missing form input schema');
    formRule.then.not.anyOf=formRule.then.not.anyOf.filter(rule=>!('properties' in rule));
    const {$schema,...sequence}=z.toJSONSchema(runtimeSequenceSchema);
    owner.properties.action.anyOf.push({const:'click'},sequence);
    owner.properties.action.description='Ordered operations constrain generation or explicitly grant runtime effects. An omitted runtime action means assert.';
    owner.then={properties:{action:{anyOf:[runtimeAssertion.properties.action,{const:'request'},sequence]}}};
    defs.ai={anyOf:[previousAi,owner]};
  }
  for(const selectors of scoped?[controlSelectors,scalarSelectors]:[controlSelectors]){
    defs.step=forms(selectors===scalarSelectors).reduceRight<Shape>((fallback,form,i)=>({
      if:selectors[i],then:withYamlAliases(form),else:fallback,
    }),defs.step);
  }
  return schema;
}
function providerSchema(){
  const schema=structuredClone(release130Schema());
  schema.$id='urn:miniperf:journey-project:1.31.0';
  const browser=(schema.$defs as {browser:{anyOf:Shape[]}}).browser;
  const {$schema,...options}=z.toJSONSchema(optionsSchema);
  browser.anyOf[1]=withYamlAliases({...options,properties:{...options.properties,name:browserName}});
  return schema;
}
function reportingSchema(version:'1.23.0'|'1.24.0'){
  const schema=structuredClone(release122Schema());
  schema.$id='urn:miniperf:journey-project:'+version;
  const criterion:Shape=object({
    subject:values('p100','hits','fail'),
    condition:values('=','==','<','>','<=','>=',...(version==='1.24.0'?['!=']:[])),
    threshold:{anyOf:[{type:'string',pattern:'^(?=[0-9])(?:[0-9]+(?:\\.[0-9]+)?(?:ms|s|m|h|d))*(?:[0-9]+(?:\\.[0-9]+)?)?%?$',maxLength:128},{type:'number',minimum:0}]},
    tier:{const:'transaction'}, label:string,
    logic:values('for','within','over'), timeframe:{const:0},
    stop:{const:false}, fail:{const:true}, message:string,
  },['subject','condition','threshold','stop']);
  criterion.allOf=[{
    if:{properties:{subject:{enum:['p100','hits']}},required:['subject']},
    then:{properties:{threshold:{not:{type:'string',pattern:'%$'}}}},
  },...(version==='1.24.0'?[{
    if:{properties:{subject:{const:'hits'},condition:{const:'!='}},required:['subject','condition']},
    then:{properties:{threshold:{anyOf:[{type:'number'},{type:'string',pattern:'^[0-9]+(?:\\.[0-9]+)?$'}]}}},
  }]:[])];
  (schema.properties as Shape).reporting={
    type:'array', minItems:1,
    items:object({
      module:{const:'passfail'},
      criteria:{type:'array',minItems:1,items:criterion},
    },['module','criteria']),
  };
  return schema;
}
// frozen replays a pin and never spends AI. ai_fallback and heal bound what a step may spend when it cannot.
function policySchema(){
  const schema=structuredClone(reportingSchema('1.24.0'));
  schema.$id='urn:miniperf:journey-project:1.25.0';
  const widen=(node:unknown):void=>{
    if(Array.isArray(node))return node.forEach(widen);
    if(!node||typeof node!=='object')return;
    const o=node as Record<string,unknown>;
    if(Array.isArray(o.enum)&&o.enum.length===4&&o.enum.includes('compile-on-run')&&o.enum.includes('runtime'))o.enum=[...o.enum,'frozen'];
    Object.values(o).forEach(widen);
  };
  widen(schema);
  const policy={
    ai_fallback:{type:'boolean',description:'false forbids model calls when a pinned step cannot replay.'},
    heal:{anyOf:[{const:'forbidden'},object({
      max_attempts:{type:'integer',minimum:1},confidence:{type:'number',minimum:0,maximum:1},review_diff:{type:'boolean'},
    })],description:'Bounded self-healing of a broken pin. assert steps only accept forbidden.'},
  };
  const defs=schema.$defs as Record<string,{properties?:Shape;anyOf?:{properties?:Shape}[]}>;
  Object.assign(defs.ai.properties as Shape,policy);
  Object.assign(defs.step.anyOf![1].properties as Shape,policy);
  return schema;
}
function release126Schema(){
  const schema=structuredClone(policySchema());
  schema.$id='urn:miniperf:journey-project:1.26.0';
  const judge:Shape=object({
    rubric:{type:'string',minLength:1,maxLength:2000},
    threshold:{type:'number',minimum:0,maximum:1},
    samples:{type:'integer',minimum:1,maximum:5},
    judges:{type:'array',minItems:1,maxItems:4,items:object({provider:string,model:string},['provider'])},
    vote:values('majority','unanimous','any'),
    baseline:object({run:string,max_score_drop:{type:'number',minimum:0,maximum:1}},['run','max_score_drop']),
    budget:object({max_cost_usd:{type:'number',exclusiveMinimum:0},timeout_ms:{type:'integer',minimum:1}}),
  },['rubric']);
  judge.description='Semantic check of the response, run only after every deterministic key on this step passed.';
  const props=(schema.$defs as {step:{anyOf:{properties:Record<string,{properties:Shape}>}[]}}).step.anyOf[1].properties;
  for(const key of ['request','websocket','grpc'])props[key].properties.judge=judge;
  return schema;
}
function mixedLoadSchema(){
  const schema=structuredClone(release126Schema());
  schema.$id='urn:miniperf:journey-project:1.27.0';
  const count={type:'integer',minimum:0};
  const sampling=object({strategy:values('cohort','iterationsEvery'),users:integer,iterationsEvery:integer},['strategy']);
  const budget=object({max_decisions:count,max_cost_usd:{type:'number',minimum:0},stop_on_exhaust:{const:'hard'}});
  Object.assign((schema.$defs as Record<string,any>).scenario.properties,withYamlAliases({type:'object',properties:{
    load:object({protocolVus:count,browserVus:count,duration:string,regions:{...list(string),minItems:1}}),
    runtimeAi:object({sampling,budget,compile_majority:{type:'boolean'}}),
  }}).properties);
  return schema;
}
function release128Schema(){
  const schema=structuredClone(mixedLoadSchema());
  schema.$id='urn:miniperf:journey-project:1.28.0';
  const scenario=(schema.$defs as Record<string,Shape>).scenario;
  const added=withYamlAliases({type:'object',properties:{recordedResponses:object({
    sha256:{type:'string',pattern:'^[0-9a-f]{64}$',description:'SHA-256 of the sibling NAME.recordedResponses.json manifest.'},
    count:{type:'integer',minimum:1,description:'Number of recorded responses in the manifest.'},
  },['sha256','count'])}});
  Object.assign(scenario.properties as Shape,added.properties);
  scenario.allOf=[...(scenario.allOf as Shape[]??[]),...(added.allOf as Shape[]??[])];
  return schema;
}
function release129Schema(){
  const schema=structuredClone(release128Schema());
  schema.$id='urn:miniperf:journey-project:1.29.0';
  const step=(schema.$defs as unknown as {step:{anyOf:{properties:Shape}[]}}).step.anyOf[1];
  step.properties.intent={...object({
    summary:{type:'string',minLength:1,maxLength:400,description:'What the step is for, in the source\'s own words.'},
    role:{type:'string',minLength:1,maxLength:64},label:{type:'string',minLength:1,maxLength:200},
  },['summary']),description:'Advisory metadata set by miniperf record --from. Compile, freeze and replay ignore it.'};
  return schema;
}
function release130Schema(){
  const schema=structuredClone(release129Schema());
  schema.$id='urn:miniperf:journey-project:1.30.0';
  const step=(schema.$defs as unknown as {step:{anyOf:{properties:Shape}[]}}).step.anyOf[1];
  step.properties.visualIgnore=step.properties['visual-ignore']={type:'array',items:{type:'string',minLength:1,maxLength:400},maxItems:50,
    description:'CSS selectors masked out of the step screenshot by miniperf run --deterministic. Compile and freeze ignore it.'};
  return schema;
}
function enginePluginSchema(){
  const schema=controlProject(true);
  schema.$id='urn:miniperf:journey-project:1.34.0';
  const plugin=object({plugin:{type:'string',pattern:'^[a-z0-9][a-z0-9._-]*:[a-z0-9][a-z0-9._-]*$',
    description:'Engine part as PLUGIN_ID:NAME.'},with:{...mapping,description:'Options of the part.'}},['plugin']);
  Object.assign(schema.properties as Shape,{
    plugins:{...list(string),description:'Plugin packages or project files, such as ./plugins/burst.ts, to load.'},
    outputs:{...list(plugin),description:'Listener plugins that receive the results.'},
  });
  const defs=schema.$defs as Record<string,any>;
  defs.execution.properties.scheduler={...plugin,description:'A plugin that decides when users start.'};
  const scenario=withYamlAliases({type:'object',properties:{
    transport:{...plugin,description:'A plugin that sends the HTTP requests.'},
    requestHooks:{...list(plugin),description:'Plugins that change each request and response.'},
  }});
  Object.assign(defs.scenario.properties,scenario.properties);
  defs.scenario.allOf=[...defs.scenario.allOf??[],...scenario.allOf as Shape[]??[]];
  let step=defs.step;
  while(step.else)step=step.else;
  const row=step.anyOf[1];
  row.properties.plugin={...(plugin.properties as Record<string,Shape>).plugin,description:'Run a step type of a plugin.'};
  row.properties.timeout??=duration;
  row.oneOf.push({required:['plugin']});
  return schema;
}
// baseURL, the short request and JSON check forms, and criteria written like workload criteria.
// Every changed place keeps its former shape as one choice, so older documents stay valid.
function shortFormSchema(){
  const schema=structuredClone(enginePluginSchema()) as unknown as Shape&{allOf?:Shape[];properties:Record<string,Shape>;$defs:{step:Shape}};
  schema.$id='urn:miniperf:journey-project:1.35.0';
  const describe=(owner:Record<string,Shape>,name:string,description:string)=>{owner[name]={...owner[name],description};};
  const root=withYamlAliases({type:'object',properties:{baseURL:{type:'string',minLength:1,
    description:'Scheme, host and port put in front of request, websocket and go addresses that start with /. A path is not allowed.'}}});
  Object.assign(schema.properties,root.properties);
  schema.allOf=[...schema.allOf??[],...root.allOf as Shape[]];
  describe(schema.properties,'scenarios','Named journeys. Each has a list of steps.');
  describe(schema.properties,'execution','Which scenarios run, with how many users and for how long.');
  let step=schema.$defs.step;
  while(!step.anyOf)step=step.else as Shape;
  (step.anyOf as Shape[]).push({type:'string',maxLength:2000,pattern:'\\S',description:'Any sentence is a step in the author\'s words.'});
  // freeze pins a choice in a list, a hover, a frame and the answer to a dialog too. The reader checks each pin of such a list.
  const pointers={type:'array',minItems:1,maxItems:maxCompiledActions,items:{type:'object'},
    contains:{anyOf:['select','hover','drag','upload','switchFrame','dialog'].map(kind=>({required:[kind]}))}};
  // Only the newer of the two ai forms grows. The other stays as published.
  (schema.$defs as unknown as {ai:{anyOf:{properties:{compiled:{anyOf:unknown[]}}}[]}}).ai.anyOf[1].properties.compiled.anyOf.push(pointers);
  const mapping=(step.anyOf as Shape[])[1].properties as Record<string,Shape>;
  describe(mapping,'label','Name of the step in results and failure criteria.');
  mapping.request={description:'An address sends GET. A mapping sets the method, headers, checks and extractions; assertJsonpath may map a path to its expected value.',
    anyOf:[mapping.request,{type:'string',minLength:1}]};
  for(const action of ['websocket','grpc']){
    const properties=mapping[action].properties as Record<string,Shape>;
    const checks={description:'A list of JSON checks, or a map of path to expected value.',anyOf:[properties['assert-jsonpath'],
      {type:'object',minProperties:1,propertyNames:{pattern:'^\\$'}}]};
    properties['assert-jsonpath']=properties.assertJsonpath=checks;
  }
  const criteria=(schema.properties.reporting as {items:{properties:{criteria:{items:Shape}}}}).items.properties.criteria;
  const former=criteria.items as {properties:Record<string,Shape>};
  criteria.items={description:'A rule as text, like p95 of Get order > 500ms, or as a mapping. Rules are checked when the run ends.',anyOf:[
    criteria.items,
    {type:'string',minLength:1,maxLength:2000},
    object({...former.properties,
      subject:{type:'string',pattern:'^(?:p(?:100(?:\\.0+)?|\\d{1,2}(?:\\.\\d+)?)|avg-rt|stdev-rt|hits|succ|fail|rc[0-9?*]+)$'},
      tier:values('transaction','request'),
    },['subject','condition','threshold']),
  ]};
  return schema;
}
// onFailure on an execution, and the text of the end-of-data and text-match options.
function loadBehaviourSchema(){
  const schema=structuredClone(shortFormSchema()) as unknown as Shape&{allOf?:Shape[];properties:Record<string,Shape>;$defs:{execution:Shape&{properties:Record<string,Shape>}}};
  schema.$id='urn:miniperf:journey-project:1.36.0';
  const added=withYamlAliases({type:'object',properties:{onFailure:{type:'string',enum:['stop','next-transaction'],
    description:'What a user does after a failed step. stop (the default) ends the iteration. next-transaction goes on with the next transaction; failure criteria still decide the verdict.'}}});
  Object.assign(schema.$defs.execution.properties,added.properties);
  const row=schema.$defs.execution as {allOf?:Shape[]};
  row.allOf=[...row.allOf??[],...added.allOf as Shape[]];
  schema.properties.datasets={...schema.properties.datasets,description:
    'Data for steps. A dataset has rows, file (with delimiter: one character or tab, default a comma), generate or plugin; allocation; and exhaustion: error (default), reuse or stop (a user ends quietly when the rows are used).'};
  return schema;
}
// Rules with a time window, stop and a non-failing action, and the subjects bytes, avg-lt and avg-ct.
function earlyStopSchema(){
  const schema=structuredClone(loadBehaviourSchema()) as unknown as Shape&{properties:Record<string,Shape>};
  schema.$id='urn:miniperf:journey-project:1.37.0';
  // A pause and a page script may carry an id like every other pinned action.
  const identified=[pauseAction,scriptAction].map(item=>{
    const {$schema,...definition}=z.toJSONSchema(item.extend({id:z.string().min(1)}));
    return withYamlAliases(definition) as Shape;
  });
  const pins=(schema.$defs as unknown as {ai:{anyOf:{properties:{compiled:{anyOf:Shape[]}}}[]}}).ai.anyOf[1].properties.compiled.anyOf;
  const items=pins.flatMap(pin=>pin.type==='array'&&pin.items&&!pin.contains?[(pin.items as Shape).anyOf?(pin.items as {anyOf:Shape[]}).anyOf:[pin.items as Shape]].flat():[]);
  pins.push(...identified,{type:'array',minItems:1,maxItems:maxCompiledActions,items:{anyOf:[...identified,...items]}});
  const criteria=(schema.properties.reporting as {items:{properties:{criteria:{items:Shape&{anyOf:Shape[]}}}}}).items.properties.criteria;
  const former=criteria.items.anyOf[2] as {properties:Record<string,Shape>};
  const duration='(?:[0-9]+(?:\\.[0-9]+)?(?:ms|s|m|h|d))*';
  criteria.items={...criteria.items,
    description:'A rule as text, like p95 of Get order > 500ms for 30s, stop as failed, or as a mapping. A rule with a time window or stop is judged while the run goes on, the others when it ends.',
    anyOf:[...criteria.items.anyOf,object({...former.properties,
      subject:{type:'string',pattern:'^(?:p(?:100(?:\\.0+)?|\\d{1,2}(?:\\.\\d+)?)|avg-rt|avg-lt|avg-ct|stdev-rt|bytes|hits|succ(?:ess(?:es)?)?|fail(?:ure(?:s)?)?|rc.+)$'},
      threshold:{anyOf:[{type:'string',maxLength:128,pattern:'^(?=[0-9])'+duration+'(?:[0-9]+(?:\\.[0-9]+)?)?%?$'},
        {type:'string',maxLength:128,pattern:'^[0-9]+(?:\\.[0-9]+)?(?:[kKmM][iI]?[bB]|[kKmMbB])?$'},{type:'number',minimum:0}]},
      tier:values('transaction','request'),
      timeframe:{anyOf:[{type:'string',pattern:'^(?=[0-9])'+duration+'$',maxLength:128},{type:'number',minimum:0}]},
      stop:{type:'boolean'},fail:{type:'boolean'},
    },['subject','condition','threshold'])]};
  return schema;
}
// ai.compiled takes every action that a row of the lock can hold.
function lockPinsSchema(){
  const schema=structuredClone(earlyStopSchema()) as unknown as Shape;
  schema.$id='urn:miniperf:journey-project:1.38.0';
  // Notes of the author, which nothing reads.
  schema.patternProperties={'^x-':{}};
  // The lock has a list for each release of it. A pin is one action of any of them, with or without an id.
  const found=new Map<string,Shape>();
  (function collect(node:unknown){
    if(Array.isArray(node))return node.forEach(collect);
    if(!node||typeof node!=='object')return;
    const shape=node as Shape&{properties?:Shape};
    if(shape.type==='object'&&shape.properties&&shape.additionalProperties===false){
      const item={...shape,properties:{id:{type:'string',minLength:1},...shape.properties}};
      found.set(JSON.stringify(item),withYamlAliases(item) as Shape);
    }else Object.values(shape).forEach(collect);
  })(z.toJSONSchema(lockedActions));
  const pins=(schema.$defs as unknown as {ai:{anyOf:{properties:{compiled:{anyOf:Shape[]}}}[]}}).ai.anyOf[1].properties.compiled.anyOf;
  const items=[...found.values()];
  // Appended, so that the choices of earlier readers stay unchanged.
  pins.push({anyOf:items},{type:'array',minItems:1,maxItems:maxCompiledActions,items:{anyOf:[...items,...pins.filter(pin=>pin.type==='object')]}});
  const rules=(schema.properties as unknown as {reporting:{items:{properties:{criteria:{items:{anyOf:(Shape&{properties:Record<string,Shape>})[]}}}}}})
    .reporting.items.properties.criteria.items.anyOf;
  const mapping=rules.at(-1)!;
  // A branch for each new subject, because each takes its own threshold.
  for(const [subject,unit] of [['throughput','(?:/s)?'],['concurrency','']] as const)rules.push({...mapping,properties:{...mapping.properties,
    subject:{const:subject},threshold:{anyOf:[{type:'string',maxLength:128,pattern:'^[0-9]+(?:\\.[0-9]+)?'+unit+'$'},{type:'number',minimum:0}]}}});
  return schema;
}
export const journeyContracts = [
  {
    kind:'project', version:'1.38.0' as const,
    changes:'ai.compiled takes every action that a row of the lock holds, such as storeTitle, doubleClick or a request. Failure criteria take the subjects throughput and concurrency. A key that starts with x- at the top level is a note of the author.',
    schema:lockPinsSchema(),
  },
  {
    kind:'project', version:'1.37.0' as const,
    changes:'Judge failure criteria while a steps run goes on: a time window, stop as failed or non-failed, continue as non-failed, and the subjects bytes, avg-lt and avg-ct. A pinned pause and a pinned page script take an id.',
    schema:earlyStopSchema(),
  },
  {
    kind:'project', version:'1.36.0' as const,
    changes:'Go on after a failed step with execution onFailure, end a user quietly at the end of its data with dataset exhaustion: stop, read a file with another delimiter, and match response text with assert.matches.',
    schema:loadBehaviourSchema(),
  },
  {
    kind:'project', version:'1.35.0' as const,
    changes:'Add baseURL, a request written as its address, JSON checks written as a map, text failure criteria, an optional stop, any sentence as a step and select, hover, drag, upload, switchFrame and dialog in ai.compiled.',
    schema:shortFormSchema(),
  },
  {
    kind:'project', version:'1.34.0' as const,
    changes:'Load engine plugins with plugins, and name their schedulers, transports, request hooks, steps, data sources and outputs.',
    schema:enginePluginSchema(),
  },
  {
    kind:'project', version:'1.33.0' as const,
    changes:'Choose AI execution modes and guidance on questions, write natural prompts, and declare ordered runtime actions or exact HTTP requests.',
    schema:controlProject(true),
  },
  {
    kind:'project', version:'1.32.0' as const,
    changes:'Add bounded AI decision, branch and loop controls.',
    schema:controlProject(),
  },
  {
    kind:'project', version:'1.31.0' as const,
    changes:'Select a cloud browser provider with browser.provider, capabilities and credentialsRef.',
    schema:providerSchema(),
  },
  {
    kind:'project', version:'1.30.0' as const,
    changes:'Allow a step visualIgnore list of selectors masked from the deterministic baseline screenshot.',
    schema:release130Schema(),
  },
  {
    kind:'project', version:'1.29.0' as const,
    changes:'Allow advisory step intent metadata from miniperf record --from session or openapi.',
    schema:release129Schema(),
  },
  {
    kind:'project', version:'1.28.0' as const,
    changes:'Record captured HTTP responses for a scenario imported with miniperf record --from har.',
    schema:release128Schema(),
  },
  {
    kind:'project', version:'1.27.0' as const,
    changes:'Declare mixed protocol and browser load and sampled runtime AI with a hard budget on a scenario.',
    schema:mixedLoadSchema(),
  },
  {
    kind:'project', version:'1.26.0' as const,
    changes:'Add an optional judge block that scores a response against a rubric after the deterministic checks pass.',
    schema:release126Schema(),
  },
  {
    kind:'project', version:'1.25.0' as const,
    changes:'Add frozen mode plus per-step ai_fallback and heal policy.',
    schema:policySchema(),
  },
  {
    kind:'project', version:'1.24.0' as const,
    changes:'Allow != to flag a transaction metric that differs from its threshold.',
    schema:reportingSchema('1.24.0'),
  },
  {
    kind:'project', version:'1.23.0' as const,
    changes:'Add cumulative transaction failure criteria for native journeys.',
    schema:reportingSchema('1.23.0'),
  },
  {
    kind:'project', version:'1.22.0' as const,
    changes:'Pin the exact engine version of a native API run with execution driverVersion.',
    schema:release122Schema(),
  },
  {
    kind:'project', version:'1.21.2' as const,
    changes:'Answer the picker that a click opens with upload chooser, and draw a curved stroke with drag points.',
    schema:release1212Schema(),
  },
  {
    kind:'project', version:'1.21.1' as const,
    changes:'Select several options with a list value in select, and drag from and to exact points with sourcePosition and targetPosition.',
    schema:release1211Schema(),
  },
  {
    kind:'project', version:'1.21.0' as const,
    changes:'Upload a multipart file part with request.upload and run a final step after a failure with request.cleanup in native API plans.',
    schema:release121Schema(),
  },
  {
    kind:'project', version:'1.20.0' as const,
    changes:release120.map(feature=>feature.change).join(' '),
    schema:release120Schema(),
  },
  {
    kind:'project', version:'1.19.0' as const,
    changes:'Set browser on each execution to assign different user counts to the same scenario.',
    schema:rowBrowserSchema(),
  },
  {
    kind:'project', version:'1.18.0' as const,
    changes:'Pin child frame text inputs to an exact HTTP(S) origin with browser.frameOrigin.',
    schema:frameOriginSchema(),
  },
  {
    kind:'project', version:'1.17.0' as const,
    changes:'Reference a complete header mapping at project or scenario scope.',
    schema:headerTemplateSchema(),
  },
  {
    kind:'project', version:'1.16.0' as const,
    changes:'Set rampWorkers to ramp HTTP users independently per worker and reserve each first iteration.',
    schema:independentRampSchema(),
  },
  {
    kind:'project', version:'1.15.0' as const,
    changes:'Run a fixed HTTP scenario with k6, JMeter, Locust or Gatling.',
    schema:nativeApiSchema(),
  },
  {
    kind:'project', version:'1.14.0' as const,
    changes:'Allow reviewed waits and key presses to use ordered locator lists or named page elements.',
    schema:formLocatorSchema(),
  },
  {
    kind:'project', version:'1.13.0' as const,
    changes:'Bind MCP servers to named tunnel origins and fixed paths.',
    schema:tunnelServerSchema(),
  },
  {
    kind:'project', version:'1.12.0' as const,
    changes:'Bind a named method to a fixed MCP text resource.',
    schema:resourceSchema(),
  },
  {
    kind:'project', version:'1.11.0' as const,
    changes:'Fetch required tool results before runtime AI decisions.',
    schema:runtimeLookupSchema(),
  },
  {
    kind: 'project', version: '1.10.0' as const,
    changes: 'Default omitted runtime AI actions to assert, including shorthand instructions and inherited runtime mode.',
    schema: runtimeAssertionSchema(),
  },
  {
    kind: 'project', version: '1.9.0' as const,
    changes: 'Allow bounded retries for specified transient HTTP statuses on bodyless GET and HEAD requests.',
    schema: retrySchema(),
  },
  {
    kind:'project', version:'1.8.0' as const,
    changes:'Mix inline guidance and file references in directives.',
    schema:directiveFileSchema(),
  },
  {
    kind:'project', version:'1.7.0' as const,
    changes:'Allow explicit generation of synthetic public form data at compile time.',
    schema:syntheticDataSchema(),
  },
  {
    kind:'project', version:'1.6.0' as const,
    changes:'Bind approved public fixture data to generated form fields by CSS ID.',
    schema:formInputSchema(),
  },
  {
    kind:'project', version:'1.5.0' as const,
    changes:'Replay reviewed navigation, key presses and waits alongside other compiled AI actions.',
    schema:withYamlAliases(formProject),
  },
  {
    kind:'project', version:'1.4.0' as const,
    changes:'Require an ordered action list for a generated AI instruction when ai.action is an array.',
    schema:withYamlAliases(sequenceProject),
  },
  {
    kind:'project', version:'1.3.0' as const,
    changes:'Accept camelCase and kebab-case for native YAML keys. Use each option once per mapping.',
    schema:withYamlAliases({...resizableProject,$id:'urn:miniperf:journey-project:1.3.0'}),
  },
  {
    kind:'project', version:'1.2.0' as const,
    changes:'Allow timed journeys to start below their reserved concurrency and resize live.',
    schema:resizableProject
  },
  {
    kind:'project', version:'1.1.0' as const,
    changes:'Allow ordered compiled actions with optional child IDs and repeated assertions.',
    schema:orderedProject
  },
  {
    kind: 'project',
    schema: journeySchema,
    changes:
      'Initial offline structural completion and validation for native journey YAML.',
  },
  {
    kind:'lock',version:'1.6.0' as const,
    schema:lineLockSchema(),
    changes:'Lock the other pointer steps (double click, right click, press, release and leave), submit, editing an editable area, a pause or a page script of a fixed template inside a line, windows, a value kept in a variable, output, and checks of the title, the text of the page and the address.',
  },
  {
    kind:'lock',version:'1.5.0' as const,
    schema:pointerLockSchema(),
    changes:'Lock a choice in a list (select), a hover, a drag, an upload, a check of what a field holds (assertValue), a frame (switchFrame) and the answer to a dialog, which a compile provider asks for by element, and requests with a saved token, headers, a JSON body and checks of the answer.',
  },
  {
    kind:'lock',version:'1.4.0' as const,
    schema:predicateLockSchema(),
    changes:'Lock deterministic control predicates, authorized runtime resolutions, inactive rules, browser reads and HTTP assertion rules.',
  },
  {
    kind:'lock',version:'1.3.0' as const,
    schema:{
      ...pausedScriptLockSchema(),
      $id:'urn:miniperf:journey-lock:1.3.0',
      title:'MiniPerf compilation lock',
    },
    changes:'Lock stated pauses, one literal page script for an explicit script step, and ordered HTTP requests compiled for an HTTP scenario.',
  },
  {
    kind:'lock',version:'1.2.0' as const,
    schema:{
      ...z.toJSONSchema(deferredLockSchema,{reused:'ref'}),
      $id:'urn:miniperf:journey-lock:1.2.0',
      title:'MiniPerf compilation lock',
    },
    changes:'Allow a compiler to defer one visual assertion to a runtime evaluator.',
  },
  {
    kind:'lock',version:'1.1.0' as const,
    schema:{
      ...z.toJSONSchema(locatorLockSchema,{reused:'ref'}),
      $id:'urn:miniperf:journey-lock:1.1.0',
      title:'MiniPerf compilation lock',
    },
    changes:'Allow ordered locator alternatives on generated clicks, typing and text assertions.',
  },
  {
    kind: 'lock',
    schema: {
      ...z.toJSONSchema(originalLockSchema, { reused: 'ref' }),
      $id: 'urn:miniperf:journey-lock:1.0.0',
      title: 'MiniPerf compilation lock',
    },
    changes:
      'Compiled actions, source and output hashes, dependency pins, inactive actions and live selections.',
  },
  {
    kind: 'bundle',
    schema: {
      ...z.toJSONSchema(archiveSchema),
      $id: 'urn:miniperf:journey-bundle:1.0.0',
      title: 'MiniPerf project bundle',
    },
    changes:
      'Portable project files, binding names, entry and reviewed revision.',
  },
];
