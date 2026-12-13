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
    cdp: z.string().url(),
    version: z.string().min(1),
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
export const cleanup = ['onFailure', 'onCancel', 'teardown'];
export const localEvents = ['before', 'after', ...cleanup];
export const loopEvents = [...localEvents, 'beforeEach', 'afterEach'];
export const projectEvents = [
  ...phases.flatMap((phase) => ['before' + phase, 'after' + phase]),
  ...cleanup,
];

export const controlActions = [
  'transaction',
  'if',
  'repeat',
  'for-each',
  'use',
  'call',
  'ai',
  'request',
  'assert',
  'resetVariables',
  'publish',
  'await',
  'increment',
  'push',
  'pop',
  'barrier',
] as const;
