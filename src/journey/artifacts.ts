import {locators,maxCompiledActions} from './twin.js';
import { z } from 'zod';
export const selectionAnswer = z.strictObject({
  questionId: z.string().uuid(),
  optionId: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
  label: z.string().min(1).max(80),
});
const text = z.string().min(1).max(8192);
const selector = z.union([
  z.strictObject({ css: text }),
  z.strictObject({ role: text, name: text }),
  z.strictObject({ label: text }),
  z.strictObject({ testId: text }),
  z.strictObject({ text }),
]);
const cssCheck = z.strictObject({ assertText: z.strictObject({ css: text, expected: text }) });
const locatorCheck = z.strictObject({ assertText: z.strictObject({ locators, expected: text }) });
export const generatedTextCheck = z.union([cssCheck, locatorCheck]);
const originalAction = z.union([
  z.strictObject({ go: text }),
  z.strictObject({ click: selector }),
  z.strictObject({
    wait: z.union([
      selector,
      z.strictObject({
        css: text,
        condition: z.enum([
          'visible',
          'notvisible',
          'present',
          'notpresent',
          'clickable',
        ]),
        timeout: z.string().regex(/^[1-9][0-9]{0,4}(ms|s)$/),
      }),
    ]),
  }),
  z.strictObject({ type: z.strictObject({ css: text, value: text }) }),
  cssCheck,
  z.strictObject({ press: z.strictObject({ css: text, key: text }) }),
]);
const action = z.union([
  ...originalAction.options,
  z.strictObject({ click: z.strictObject({ locators }) }),
  z.strictObject({ type: z.strictObject({ locators, value: text }) }),
  locatorCheck,
]);
export const actions = z.array(action).min(1).max(maxCompiledActions);
// A model may never emit an executable call. Only a source-owned instruction
// can add one to a lock, and replay checks it again against the current source.
export const scheduled = z.strictObject({
  call: text,
  with: z.record(
    z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_-]*$/),
    z.union([z.string().max(8192), z.number(), z.boolean(), z.null()]),
  ),
});
export const lockedActions = z.union([actions, z.tuple([scheduled])]);
export const entry = z.strictObject({
  id: text,
  sourceHash: text,
  outputHash: text,
  provider: text,
  actions: lockedActions,
  answer: selectionAnswer.optional(),
});
export const hashes = z.record(
  text.regex(/^[^\x00-\x1f]+$/),
  z.string().regex(/^(?:sha256:)?[0-9a-f]{64}$/),
);
const scenario = z.strictObject({
  sourceHash: text,
  steps: z.array(entry),
  inactive: z.array(entry).optional(),
  dependencyHashes: hashes.optional(),
});
export const lockSchema = z.strictObject({
  version: z.literal(1),
  compiler: text,
  scenarios: z.record(z.string(), scenario),
});
// Keep the published 1.0.0 reader available for schema negotiation.
const originalEntry = entry.extend({
  actions: z.union([z.array(originalAction).min(1).max(40),z.tuple([scheduled])]),
});
export const originalLockSchema = lockSchema.extend({
  scenarios: z.record(z.string(),scenario.extend({
    steps:z.array(originalEntry),
    inactive:z.array(originalEntry).optional(),
  })),
});
const names = z.array(z.string().regex(/^[A-Za-z_]\w*$/)).max(2048);
export const source = z.strictObject({
  version: z.literal(1),
  entry: z.string().regex(/^[^/]+\.[Yy][Aa]?[Mm][Ll]$/),
  bindings: z.strictObject({ secret: names, env: names }),
  files: z.record(z.string(), z.string()),
});
export const archiveSchema = source.extend({
  revision: z.string().regex(/^[0-9a-f]{64}$/),
});
