import {locators,chosen,maxCompiledActions,timedWait,keyPress,pauseAction,scriptAction,dragAction,uploadAction,frameSwitch,dialogAnswer,messageWait} from './twin-parts.js';
import {judgeBlock} from './judge-types.js';
import { z } from 'zod';
import {predicateSchema,anyPredicateSchema,httpTest} from './predicate.js';
import {apiMethods} from './api-destinations.js';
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
const originalAction = z.union([
  z.strictObject({ go: text }),
  z.strictObject({ click: selector }),
  z.strictObject({
    wait: z.union([
      selector,
      timedWait(text),
    ]),
  }),
  z.strictObject({ type: z.strictObject({ css: text, value: text }) }),
  cssCheck,
  keyPress(text),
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
// A deferred decision carries no model-authored instruction, tool grant or browser mutation.
export const visualAssertion = z.strictObject({runtime:z.literal('assert')});
export const deferredAssertion = z.tuple([visualAssertion]);
// A judged step compiles to its rubric. Not in a published lock union yet: that needs a lock version bump.
export const judgeAssertion = z.strictObject({runtime:z.literal('assert'),judge:judgeBlock});
const priorActions = z.union([actions, z.tuple([scheduled])]);
// Lock 1.2.0 shapes. Published readers keep this exact union.
export const deferredActions = z.union([...priorActions.options, deferredAssertion]);
// A stated pause is compiled locally and is always the only action of its step.
export const pauseActions = z.tuple([pauseAction]);
// Lock 1.5.0 adds choosing in a list, hovering, dragging, giving a file and checking what a field holds, which a provider asks for by element,
// steps inside a frame, the answer to a dialog of the browser a message that may be gone again
// and emptying a field.
const pointerActions=[
  z.strictObject({select:z.strictObject({css:text,option:chosen})}),
  z.strictObject({hover:z.strictObject({css:text})}),
  z.strictObject({assertValue:z.strictObject({css:text,expected:text})}),
  dragAction,uploadAction,frameSwitch,dialogAnswer,z.strictObject({wait:messageWait}),
  z.strictObject({type:z.strictObject({css:text,value:z.literal('')})}),
] as const;
const currentActions=z.array(z.union([...action.options,...pointerActions])).min(1).max(maxCompiledActions);
// Lock 1.6.0 adds what a line can also do (src/journey/line-steps.ts): the other pointer kinds, a pause or a script of a fixed template
// inside a line, windows, the values of the page kept in variables, output, and checks of the title, the text and the address.
// Lock 1.5.0 keeps its union above, so a reader of it refuses a lock that holds one.
const css1=z.strictObject({css:text});
const variable=z.string().regex(/^[A-Za-z_]\w{0,63}$/);
const evalVars=z.strictObject({read:z.array(variable).min(1).max(32)}).optional();
const windowNumber=z.string().regex(/^[0-9]{1,2}$/);
const lineActions=[
  z.strictObject({doubleClick:css1}),z.strictObject({contextClick:css1}),z.strictObject({mouseDown:css1}),z.strictObject({mouseUp:css1}),z.strictObject({mouseOut:css1}),z.strictObject({submit:css1}),
  z.strictObject({editContent:z.strictObject({css:text,value:text})}),
  pauseAction,scriptAction,
  z.strictObject({openWindow:z.strictObject({target:text})}),
  z.strictObject({switchWindow:z.strictObject({target:windowNumber})}),
  z.strictObject({closeWindow:z.union([z.literal(true),z.strictObject({target:windowNumber})])}),
  z.strictObject({resizeWindow:z.strictObject({width:z.int().min(100).max(10000),height:z.int().min(100).max(10000)})}),
  z.strictObject({maximizeWindow:z.literal(true)}),
  z.strictObject({switchFrame:z.strictObject({target:z.string().regex(/^(?:name=[^\u0000-\u001f]{1,100}|index=\d{1,2})$/)})}),
  z.strictObject({screenshot:z.literal(true)}),
  z.strictObject({echoString:z.strictObject({text})}),
  z.strictObject({storeText:css1,save:variable}),
  z.strictObject({storeValue:css1,save:variable}),
  z.strictObject({storeAttribute:z.strictObject({css:text,attribute:z.string().regex(/^[A-Za-z_:][\w:.-]{0,63}$/)}),save:variable}),
  z.strictObject({storeTitle:z.literal(true),save:variable}),
  z.strictObject({storeString:z.strictObject({value:text}),save:variable}),
  z.strictObject({storeUrl:z.union([z.literal(true),z.strictObject({queryParam:text})]),save:variable}),
  z.strictObject({storeStorage:z.strictObject({area:z.enum(['local','session']),key:text}),save:variable}),
  z.strictObject({storeCookie:text,save:variable}),
  z.strictObject({setCookie:z.strictObject({cookie:text,value:text})}),
  z.strictObject({clearCookies:z.literal(true)}),
  z.strictObject({resetVariables:z.array(variable).min(1).max(32)}),
  z.strictObject({storeEval:z.strictObject({expression:text,vars:evalVars}),save:variable}),
  z.strictObject({assertEval:z.strictObject({expression:text,vars:evalVars})}),
  z.strictObject({assertTitle:z.strictObject({expected:z.string().max(8192)})}),
  z.strictObject({assertPageContains:z.strictObject({text,match:z.enum(['contains','regex']).optional(),ignoreCase:z.boolean().optional(),negate:z.boolean().optional()})}),
] as const;
const nextActions=z.array(z.union([...action.options,...pointerActions,...lineActions])).min(1).max(maxCompiledActions);
export const compiledActions = z.union([nextActions, pauseActions]);
export {currentActions,nextActions};
export const scriptActions = z.tuple([scriptAction]);
// HTTP scenarios compile to requests. A browser step never replays them.
export const requestAction = z.strictObject({request:z.strictObject({
  method:z.enum(apiMethods),
  url:z.string().min(1).max(2048),
  status:z.int().min(100).max(599).optional(),
  form:z.record(z.string(),z.string().max(8192)).optional(),
  // Last, so the host default keeps the hashed key order.
  followRedirects:z.literal(false).optional(),
  // A reviewed link: a value read from this response, and a query parameter filled from an earlier one.
  extract:z.record(z.string().max(64),z.union([z.string().max(256),z.record(z.string().max(16),z.string().max(256))])).optional(),
  query:z.record(z.string().max(128),z.string().max(256)).optional(),
})});
export const requestActions = z.array(requestAction).min(1).max(maxCompiledActions);
// A generated read is one selector and a source-owned save destination.
const readTarget=z.strictObject({css:text});
export const readAction=z.union([z.strictObject({storeText:readTarget}),z.strictObject({storeValue:readTarget})]);
export const readActions=z.tuple([readAction]);
// Only the host can bind this action to a fresh HTTP response.
export const httpAssertionActions=z.tuple([z.strictObject({httpAssert:predicateSchema.extend({
  domain:z.literal('http'),
  cases:z.tuple([z.strictObject({test:httpTest,value:z.literal(true)})]),
})})]);
// Lock 1.5.0 also: a saved bearer token, headers written in the sentence or a JSON body on a request, and checks of its answer.
const answeredRequest=z.strictObject({request:requestAction.shape.request.extend({
  headers:z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9-]{0,63}$/),z.string().min(1).max(256)).optional(),
  json:z.record(z.string().max(128),z.union([z.string().max(1024),z.number().finite(),z.boolean()])).optional(),
})});
export const answeredActions=z.array(z.union([answeredRequest,httpAssertionActions.def.items[0]])).min(1).max(maxCompiledActions);
export const lockedActions = z.union([deferredActions, pauseActions, scriptActions, requestActions, readActions, httpAssertionActions, currentActions, answeredActions, nextActions]);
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
const controlIdentity={
  id:text, path:text, sourceHash:text, outputHash:text, provider:text,
};
export const compiledControlEntry=z.strictObject({...controlIdentity,mode:z.literal('compiled'),predicate:anyPredicateSchema});
export const controlEntry=z.discriminatedUnion('mode',[
  compiledControlEntry,z.strictObject({...controlIdentity,mode:z.literal('runtime')}),
]);
const scenario = z.strictObject({
  sourceHash: text,
  steps: z.array(entry),
  controls: z.array(controlEntry).max(100).optional(),
  inactiveControls: z.array(compiledControlEntry).max(100).optional(),
  inactive: z.array(entry).optional(),
  dependencyHashes: hashes.optional(),
});
export const lockSchema = z.strictObject({
  version: z.literal(1),
  compiler: text,
  scenarios: z.record(z.string(), scenario),
});
const deferredEntry = entry.extend({actions:deferredActions});
export const deferredLockSchema = lockSchema.extend({
  scenarios:z.record(z.string(),scenario.omit({controls:true,inactiveControls:true}).extend({
    steps:z.array(deferredEntry),
    inactive:z.array(deferredEntry).optional(),
  })),
});
const previousEntry = entry.extend({actions:priorActions});
export const locatorLockSchema = lockSchema.extend({
  scenarios:z.record(z.string(),scenario.omit({controls:true,inactiveControls:true}).extend({
    steps:z.array(previousEntry),
    inactive:z.array(previousEntry).optional(),
  })),
});
// Keep the published 1.0.0 reader available for schema negotiation.
const originalEntry = entry.extend({
  actions: z.union([z.array(originalAction).min(1).max(40),z.tuple([scheduled])]),
});
export const originalLockSchema = lockSchema.extend({
  scenarios: z.record(z.string(),scenario.omit({controls:true,inactiveControls:true}).extend({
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
