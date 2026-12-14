import {exactTemplate} from '../journey/header-template.js';
import {nativeApiEngines} from '../journey/project.js';
import {withYamlAliases} from './yaml-aliases.js';
import {fallbackPress,fallbackWait,generatedKinds,locators,maxCompiledActions} from '../journey/twin.js';
import { archiveSchema, lockSchema, locatorLockSchema, originalLockSchema } from '../journey/artifacts.js';
import { z } from 'zod';
import {
  browserActions,
  controlActions,
  localEvents,
  loopEvents,
  optionsSchema,
  projectEvents,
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
      ...browserActions,
    ].map((name) => [name, {}]),
  ),
  action: values(...browserActions),
};
const step = {
  type: 'object',
  properties: fields,
  ...one([...controlActions, 'action', ...browserActions]),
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
const { $schema: browserDraft, ...browserOptions } =
  z.toJSONSchema(optionsSchema);
const { $schema: serverDraft, ...server } = z.toJSONSchema(legacyServerSchema);
const { $schema: toolDraft, ...tool } = z.toJSONSchema(toolSchema);
// Freeze earlier readers before adding the resource binding.
type ToolDefinition={properties:{functions:{additionalProperties:{properties:Record<string,Shape>}}}};
const methodFields=(tool as unknown as ToolDefinition).properties.functions.additionalProperties.properties;
const resourceField=methodFields.resource;
delete methodFields.resource;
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
export const journeyContracts = [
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
    kind:'lock',version:'1.2.0' as const,
    schema:{
      ...z.toJSONSchema(lockSchema,{reused:'ref'}),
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
