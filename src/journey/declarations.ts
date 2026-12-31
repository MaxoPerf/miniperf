import { z } from 'zod';

export const optionsSchema = z
  .strictObject({
    headless: z.boolean(),
    executablePath: z.string().min(1),
    timeout: z.union([z.number(), z.string()]),
    viewport: z.strictObject({
      width: z.number().int().positive(),
      height: z.number().int().positive(),
    }),
    locale: z.string(),
    timezone: z.string(),
    device: z.string(),
    permissions: z.array(z.string()),
    proxy: z.strictObject({
      server: z.string(),
      username: z.string().optional(),
      password: z.string().optional(),
      bypass: z.string().optional(),
    }),
    recording: z
      .strictObject({ video: z.boolean(), har: z.boolean(), trace: z.boolean() })
      .partial(),
    video: z.string().min(1),
    har: z.string().min(1),
    trace: z.string().min(1),
    baseURL: z.string().url(),
    wsEndpoint: z.string().url(),
    frameOrigin: z.string().regex(/^https?:\/\/[^\s/?#@*]+$/).refine(value=>URL.parse(value)?.origin===value)
      .describe('Require this exact HTTP(S) origin for child frame text inputs. Include a non-default port and omit paths.'),
    cdp: z.string().url(),
    version: z.string().min(1),
    provider: z.enum(['browserstack','lambdatest','browserbase','saucelabs','appium']),
    capabilities: z.record(z.string(), z.string()),
    credentialsRef: z.string().regex(/^env:[A-Z][A-Z0-9_]*$/),
  })
  .partial();

export const browserActions = [
  'go',
  'openWindow',
  'switchWindow',
  'closeWindow',
  'resizeWindow',
  'maximizeWindow',
  'switchFrame',
  'click',
  'doubleClick',
  'contextClick',
  'mouseDown',
  'mouseUp',
  'mouseOver',
  'mouseOut',
  'submit',
  'type',
  'typeSecret',
  'keys',
  'press',
  'select',
  'editContent',
  'drag',
  'wait',
  'waitFor',
  'pauseFor',
  'assertText',
  'assertValue',
  'assertTitle',
  'assertPageContains',
  'assertEval',
  'read',
  'storeText',
  'storeValue',
  'storeCookie',
  'setCookie',
  'storeAttribute',
  'storeUrl',
  'storeStorage',
  'storeTitle',
  'storeString',
  'storeEval',
  'clearCookies',
  'screenshot',
  'scriptEval',
  'echoString',
  'upload',
  'download',
  'check',
  'uncheck',
  'scroll',
  'dialog',
  'back',
  'forward',
  'reload',
  'hover',
] as const;

const strings = z.record(z.string(), z.string());
const expectedVersion = z
  .string()
  .regex(/^\d+(?:\.\d+){0,3}$/)
  .max(40)
  .optional();
export const legacyServerSchema = z.union([
  z.strictObject({
    expectedVersion,
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: strings.optional(),
  }),
  z.strictObject({
    expectedVersion,
    url: z.url({ protocol: /^https?$/ }),
    headers: strings.optional(),
  }),
]);
export const serverSchema = z.union([
  ...legacyServerSchema.options,
  z.strictObject({
    expectedVersion,
    tunnel: z.string().regex(/^(?!(?:__proto__|prototype|constructor)$)[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/),
    path: z.string().max(512).regex(/^\/(?:(?!\.{1,2}(?:\/|$))[a-zA-Z0-9._~-]+(?:\/(?!\.{1,2}(?:\/|$))[a-zA-Z0-9._~-]+)*\/?)?$/),
  }),
]);
export const toolSchema = z
  .strictObject({
    module: z.string().min(1).optional(),
    package: z
      .string()
      .regex(/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/)
      .optional(),
    mcp: z.string().min(1).optional(),
    command: z.string().trim().min(1).optional(),
    args: z.array(z.string()).optional(),
    python: z.string().min(1).optional(),
    interpreter: z.string().trim().min(1).optional(),
    http: z.url({ protocol: /^https?$/ }).optional(),
    headers: strings.optional(),
    class: z.string().min(1).optional(),
    inject: z.tuple([z.literal('page')]).optional(),
    description: z.string().optional(),
    timeoutMs: z.number().int().positive().max(2147483647).optional(),
    functions: z
      .record(
        z.string(),
        z.strictObject({
          parameters: z.array(z.string()).optional(),
          description: z.string().optional(),
          ai: z.boolean().optional(),
          readOnly: z.boolean().optional(),
          resource: z.string().min(1).max(2048).refine(value=>{
            if(/[\s{}?#\\]/.test(value)||!URL.canParse(value))return false;
            const uri=new URL(value);
            return !uri.username&&!uri.password&&!uri.search&&!uri.hash;
          }).optional(),
        }),
      )
      .optional(),
  })
  .refine(
    (t) =>
      [t.module, t.package, t.mcp, t.command, t.python, t.http].filter(Boolean).length === 1 &&
      Object.values(t.functions??{}).every(f=>!f.resource||(!!t.mcp&&!f.parameters?.length)) &&
      (!t.headers || !!t.http) &&
      (!t.args || !!t.command) &&
      (!t.interpreter || !!t.python) &&
      Boolean(t.class) === Boolean(t.inject) &&
      (!t.class || !!(t.module || t.package)),
    'Expected one source and explicit page injection for classes',
  );
export const phases = [
  'Run',
  'User',
  'Iteration',
  'Transaction',
  'Loop',
  'LoopItem',
  'Branch',
  'Step',
  'Request',
  'Tool',
  'Decision',
  'Browser',
] as const;
// journey-project 1.20.0. Project scope only. Earlier schemas keep the lists above.
export const addedPhases = ['Scenario', 'Worker', 'Navigation', 'Inference'] as const;
export const addedProjectEvents = [
  ...addedPhases.flatMap((phase) => ['before' + phase, 'after' + phase]),
  'onSkip',
  'onRetry',
];
export const cleanup = ['onFailure', 'onCancel', 'teardown'];
export const localEvents = ['before', 'after', ...cleanup];
export const loopEvents = [...localEvents, 'beforeEach', 'afterEach'];
export const projectEvents = [
  ...phases.flatMap((phase) => ['before' + phase, 'after' + phase]),
  ...cleanup,
];

// The settings of a WebSocket or gRPC step. A test compares them with the project schema.
const protocolFieldsOfBoth=['url','headers','timeout','receive','assert','assert-jsonpath','extract','extract-jsonpath','status','judge'];
export const protocolFields={
  websocket:[...protocolFieldsOfBoth,'protocols','send'],
  grpc:[...protocolFieldsOfBoth,'proto','method','message'],
};
// 'use' belongs to source YAML only. Expand it before selecting a handler.
export const sharedFields = {
  publish: ['name', 'value'],
  await: ['variable', 'timeout', 'timeoutMs'],
  increment: ['name', 'by'],
  push: ['queue', 'value'],
  pop: ['queue', 'timeout', 'timeoutMs'],
  barrier: ['name', 'count', 'timeout', 'timeoutMs'],
};
export type SharedAction = keyof typeof sharedFields;
export const controlHandlers = {
  transaction: 'transaction',
  if: 'branch',
  switch: 'choice',
  while: 'loop',
  decide: 'decision',
  repeat: 'loop',
  'for-each': 'loop',
  use: 'flow',
  call: 'call',
  plugin: 'plugin',
  ai: 'ai',
  request: 'request',
  websocket: 'websocket',
  grpc: 'grpc',
  assert: 'assert',
  resetVariables: 'resetVariables',
} as const;
export const controlActions = [...Object.keys(controlHandlers), ...Object.keys(sharedFields)];

// Keys of a browser step, and of the arguments under its action.
// mode, ai_fallback and heal are written by compile from an ai step's resolved policy.
export const browserStepKeys=['action','id','label','headers','hooks','save','sensitive','mode','ai_fallback','heal','intent','visualIgnore'];
export const browserSpecKeys=['area','attribute','by','code','condition','cookie','duration','expected','expression','file','files','fullPage',
  'ignoreCase','key','keystrokes','locators','match','message','mode','name','negate','option','path','prompt','queryParam','required','selector','source','target','sourcePosition','targetPosition','points','chooser',
  'text','timeout','url','value','vars','width','height','element','testId','elementId','css','xpath','role','label','placeholder','linktext','id'];

/** Ordered step-list slots in the authored control tree. User payloads are not traversed. */
export function childSlots(row:Record<string,unknown>):{key:string;steps:unknown[]}[] {
  const result:{key:string;steps:unknown[]}[]=[];
  const add=(key:string,value:unknown)=>{if(Array.isArray(value))result.push({key,steps:value});};
  if(row.if!==undefined){add('then',row.then);add('else',row.else);}
  add('otherwise',row.otherwise);
  if(row.switch!==undefined&&row.cases&&typeof row.cases==='object'&&!Array.isArray(row.cases))
    for(const [key,value] of Object.entries(row.cases))add('cases.'+key,value);
  if(row.transaction!==undefined||row.repeat!==undefined||row['for-each']!==undefined||row.while!==undefined){
    add('steps',row.steps);add('do',row.do);
  }
  return result;
}

/** Canonical fields after YAML key normalization, used by parsing and the parity audit. */
type ControlFieldScope = 'if' | 'switch' | 'decide' | 'waitFor' | 'while' | 'until' | 'common' | 'question' | 'classifyQuestion' | 'waitQuestion' | 'refresh';
export const controlFields: Readonly<Record<ControlFieldScope, readonly string[]>> = {
  common: ['id','label','hooks','mode','modeSource','directives','instructions'],
  if: ['if','then','else'],
  switch: ['switch','cases'],
  decide: ['decide','save'],
  waitFor: ['waitFor'],
  while: ['while','maxAttempts','timeout','interval','refresh','steps','do'],
  until: ['repeat','until','timeout','interval','refresh','steps','do'],
  question: ['ai','mode','modeSource','directives','instructions'],
  classifyQuestion: ['ai','choices','mode','modeSource','directives','instructions'],
  waitQuestion: ['ai','refresh','maxAttempts','timeout','interval','mode','modeSource','directives','instructions'],
  refresh: ['url','method']
};

/** The keys of the project itself. A key that starts with `x-` is the author's own note. */
export const projectKeys=['variablesLifetime','workspace','version','name','execution','scenarios','ai','headers','headerRules','profiles','config','variables','datasets','tools','mcp','hooks','browser','directives','instructions','pages','monitors','reporting','plugins','outputs','baseURL'];
export const useKeys=['use','with','mode','directives','instructions','id','sha256','save'];
/** The fields of a request. `http.ts` holds the form of each one and the compiler keeps the two alike. */
export const requestFields=['retry','thinkTime','url','label','method','headers','params','query','json','body','form','multipart','auth','sign','timeout','follow-redirects','followRedirects','cookies','cookieTransfer','extract','extract-jsonpath','extract-regexp','extract-xpath','extract-css-jquery','status','assert','assert-jsonpath'] as const;
export const requestKeys:string[]=[...requestFields,'judge'];

type ControlHandler=typeof controlHandlers[keyof typeof controlHandlers];
export type ActionKind=Exclude<ControlHandler,'flow'>|'browser'|'shared';
/** The action keys of a step and what each one does. */
export const stepHandlers=new Map<string,ActionKind|'flow'>(Object.entries(controlHandlers));
for(const key of browserActions) stepHandlers.set(key,'browser');
for(const key of Object.keys(sharedFields)) stepHandlers.set(key,'shared');
export function sharedAction(step:Record<string,unknown>) {
  return Object.keys(step).find((key):key is SharedAction=>Object.hasOwn(sharedFields,key));
}
