import { createHash } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { isMap, isScalar, isSeq, parseDocument, visit, type YAMLMap } from 'yaml';
import { aiJson } from './ai-json.js';
import { apiNativePlan } from './api-native-plan.js';
import {apiIntentRequest,type Request} from './api-request-intent.js';
import {ProviderRequired} from './gate.js';
export {apiIntentRequest};
export type ApiIntentProvider = {
  compile(instruction: string, access?: undefined, page?: undefined, sequence?: readonly string[]): Promise<unknown[]>;
};

// Keep comments on the original action and instruction when replacing them.
function rename(map: YAMLMap, from: string, to: string) {
  const pair = map.items.find((item) => isScalar(item.key) && item.key.value === from);
  if (!pair || !isScalar(pair.key) || pair.key.anchor) throw Error('Use literal request intent keys');
  pair.key.value = to;
}

function prepareApiIntent(yaml: string, phase: 'preview'|'export'|'run'|'frozen') {
  const doc = parseDocument(yaml, { prettyErrors: false });
  if (doc.errors.length || doc.warnings.length) throw Error('Invalid API intent YAML');
  visit(doc, {
    Pair(_, pair) {
      if (!isScalar(pair.key) || typeof pair.key.value !== 'string')
        throw Error('API plan requires string mapping keys');
    },
  });
  const scenarios = doc.get('scenarios', true);
  const scenario = isMap(scenarios) && scenarios.items.length === 1 && scenarios.items[0].value;
  const steps = isMap(scenario) && scenario.get('steps', true);
  if (!isSeq(steps)) throw Error('Define one API scenario with a steps list');
  const intents: { index: number; id: string; instruction: string; prompt: string; request: Request; mode: string; scenario: string; path: string }[] = [];
  const name = isMap(scenarios) ? String(isScalar(scenarios.items[0]?.key) ? scenarios.items[0].key.value : '') : '';
  function processSteps(steps: unknown, base: string) {
  if (!isSeq(steps)) return;
  for (const [index, step] of steps.items.entries()) {
    if (!isMap(step)) continue;
    const path = base + '[' + index + ']';
    const descend = (key: string) => processSteps(step.get(key, true), path + '.' + key);
    if (step.has('if')) { descend('then'); descend('else'); }
    descend('otherwise');
    if (step.has('switch')) {
      const cases = step.get('cases', true);
      if (isMap(cases)) for (const pair of cases.items) {
        if (isScalar(pair.key) && typeof pair.key.value === 'string')
          processSteps(pair.value, path + '.cases.' + pair.key.value);
      }
    }
    if (['transaction','repeat','for-each','while'].some(key => step.has(key))) {
      descend('steps'); descend('do');
    }
    let ai: unknown = step.get('ai', true);
    // Only the literal verb + URL + status grammar can imply a request.
    // A runtime question must never become an extra HTTP operation.
    if (isScalar(ai) && typeof ai.value === 'string' && step.get('mode') !== 'runtime' &&
        /^(GET|HEAD|POST|PUT|PATCH|DELETE) +https?:\/\//i.test(ai.value.trim())) {
      if (ai.anchor) throw Error('Expand anchored values in request intents before compilation');
      const map = doc.createNode({action:'request', instruction:ai.value});
      map.comment = ai.comment;
      map.commentBefore = ai.commentBefore;
      step.set('ai',map);
      ai = map;
    }
    if (!isMap(ai)) continue;
    // A shared flow can supply compile mode to a one-line instruction.
    if (!ai.has('action') && typeof ai.get('instruction') === 'string' &&
        /^(GET|HEAD|POST|PUT|PATCH|DELETE) +https?:\/\//i.test(String(ai.get('instruction')).trim()) &&
        (ai.get('mode') ?? step.get('mode')) !== 'runtime')
      ai.add(doc.createPair('action','request'));
    if (ai.get('action') !== 'request') continue;
    if (
      step.has('request') ||
      step.anchor ||
      ai.anchor ||
      ai.items.some(({ key }) => !isScalar(key) || !['action', 'instruction', 'mode', 'directives'].includes(String(key.value))) ||
      [step, ai].some((node) => node.has('mode') && !['compile','compiled','auto','runtime','compile-on-run'].includes(String(node.get('mode'))))
    )
      throw Error('steps[' + index + ']: use action: request, a literal instruction and optional mode: compiled (or compile)');
    const mode = String(ai.get('mode') ?? step.get('mode') ?? 'compile');
    if (mode === 'runtime') {
      if (phase === 'export' || phase === 'frozen')
        throw Error('steps[' + index + ']: runtime requests require a local run with per-visit authorization');
      // Keep the live row intact. Only the native planner may lower it to a gated request.
      continue;
    }
    if (mode === 'compile-on-run' && phase === 'export') throw Error('steps[' + index + ']: use run preparation for mode: compile-on-run');
    const instruction = ai.get('instruction');
    if (typeof instruction !== 'string') throw Error('Expected a literal API request instruction');
    const request = apiIntentRequest(instruction);
    const directivesNode = ai.get('directives', true);
    const directives = isSeq(directivesNode) ? directivesNode.items.map(item => isScalar(item) ? item.value : undefined) : directivesNode;
    if (directives !== undefined && (!Array.isArray(directives) || directives.some(value => typeof value !== 'string' || !value.trim())))
      throw Error('Expected literal request directives');
    const prompt = [...(directives as string[] | undefined ?? []), instruction].join('\n');
    aiJson([prompt], new Set(), 32768);
    const id = step.get('id');
    intents.push({ index, scenario: name, path, mode, id: typeof id === 'string' ? id : base === 'steps' ? 'step-' + (index + 1) : path, instruction, prompt, request });
    visit(ai, (_, node) => {
      if (isScalar(node) && node.anchor) throw Error('Expand anchored values in request intents before compilation');
    });
    step.delete('mode');
    ai.delete('mode');
    ai.delete('directives');
    rename(step, 'ai', 'request');
    rename(ai, 'action', 'method');
    rename(ai, 'instruction', 'url');
    for (const [key, value] of Object.entries(request)) ai.set(key, value);
  }
  }
  processSteps(steps, 'steps');
  if (!intents.length) {
    apiNativePlan(yaml);
    return {output:yaml,intents};
  }
  // Validate all sibling requests, correlations and runtime checks before
  // sending even the first approved instruction to the provider.
  const plan = apiNativePlan(JSON.stringify(doc.toJS({ maxAliasCount: 50 })));
  const output = doc.toString({ lineWidth: 0 });
  if (!isDeepStrictEqual(apiNativePlan(output), plan)) throw Error('API intent changed during compilation');
  return {output,intents};
}

const openLines = (intents: { scenario: string; path: string; instruction: string }[]) =>
  intents.map(({ scenario, path, instruction }) => ({ scenario, path, instruction }));

/** Predict the only allowed result offline, without consulting a provider or the target.
 * `compileCalls` counts the requests that have no matching entry in the lock. */
export function previewApiIntent(yaml:string,lock?:IntentLock) {
  const {output,intents}=prepareApiIntent(yaml,'preview');
  const open=intents.filter(intent=>!fresh(intent,lock));
  return {yaml:output,compileCalls:open.length,open:openLines(open)};
}

/** Replay requests reviewed in the lock; ask the provider for the others, before a local native launch. */
export async function prepareNativeRunIntents(yaml: string, provider: ApiIntentProvider|undefined, signal: AbortSignal, executor:string, lock?: IntentLock) {
  const {output, intents} = prepareApiIntent(yaml, 'run');
  // compile-on-run asks on every run.
  const required = intents.filter(intent => intent.mode === 'compile-on-run' || !fresh(intent, lock));
  if(required.length){
    if (!provider) throw new ProviderRequired(openLines(required));
    const {requireEmitted}=await import('./api-native-export.js');
    requireEmitted(apiNativePlan(output),executor);
    await confirmIntents(output,required,provider,signal);
  }
  return output;
}

/** Per-step content hashes of reviewed intents. A hash covers the instruction, so a changed target invalidates it. */
export type IntentLock = { version: 1; steps: Record<string, { hash: string; request: Request }> };

const intentHash = ({prompt,request,mode}:{prompt:string;request:Request;mode:string}) =>
  createHash('sha256').update(JSON.stringify(mode==='compile'||mode==='compiled'?[prompt,request]:[mode,prompt,request])).digest('hex');

function fresh(intent: { id: string; prompt: string; request: Request; mode: string }, lock: IntentLock | undefined) {
  return Object.hasOwn(lock?.steps ?? {}, intent.id) &&
    lock!.steps[intent.id].hash === intentHash(intent) &&
    isDeepStrictEqual(lock!.steps[intent.id].request, intent.request);
}

export function parseIntentLock(text: string): IntentLock {
  const lock = JSON.parse(text) as IntentLock;
  if (lock?.version !== 1 || !lock.steps || typeof lock.steps !== 'object') throw Error('Invalid intent lock');
  return lock;
}

/** Compile only invalidated intents (or the ones named in `only`). Frozen replay compiles none and calls no provider. */
export async function recompileApiIntent(
  yaml: string,
  provider: ApiIntentProvider | undefined,
  options: { signal?: AbortSignal; portable?: boolean; executor?: string; lock?: IntentLock; only?: string[]; frozen?: boolean } = {},
): Promise<{ yaml: string; lock: IntentLock; compiled: string[]; reused: string[] }> {
  const { signal, lock } = options;
  signal?.throwIfAborted();
  const { output, intents } = prepareApiIntent(yaml, options.frozen ? 'frozen' : 'export');
  if (!intents.length)
    throw Error('No action: request intents to compile. Omit --compile-provider for deterministic requests.');
  const ids = intents.map((intent) => intent.id);
  const unknown = options.only?.find((id) => !ids.includes(id));
  if (unknown !== undefined) throw Error('Unknown step to recompile: ' + unknown + '. Intent steps: ' + ids.join(', '));
  const todo = intents.filter((intent) => (options.only ? options.only.includes(intent.id) : !fresh(intent, lock)));
  if(options.only && intents.some(intent=>!options.only!.includes(intent.id)&&!fresh(intent, lock)))
    throw Error('Partial recompilation requires a matching lock for each unselected request');
  if (options.frozen) {
    const stale = intents.find((intent) => !fresh(intent, lock));
    if (stale || options.only)
      throw Error('Frozen compile needs every intent in the lock and unchanged' + (stale ? ': ' + stale.id + ' is missing or changed' : '') + '. No provider was called.');
  } else if (todo.length) {
    if (!provider) throw new ProviderRequired(openLines(todo));
    await confirmIntents(output, todo, provider, signal, options);
  }
  const compiled = options.frozen ? [] : todo.map((intent) => intent.id);
  const next: IntentLock = { version: 1, steps: Object.create(null) };
  for (const intent of intents)
    if (compiled.includes(intent.id) || fresh(intent, lock))
      next.steps[intent.id] = { hash: intentHash(intent), request: intent.request };
  return { yaml: output, lock: next, compiled, reused: ids.filter((id) => !compiled.includes(id)) };
}

export async function materializeApiIntent(yaml: string, provider: ApiIntentProvider, signal?: AbortSignal, options?: {portable?: boolean;executor?: string}): Promise<string> {
  return (await recompileApiIntent(yaml, provider, { ...options, signal })).yaml;
}

async function confirmIntents(
  output: string,
  intents: { index: number; instruction: string; prompt: string; request: Request }[],
  provider: ApiIntentProvider,
  signal: AbortSignal | undefined,
  options?: { portable?: boolean; executor?: string },
) {
  if (options?.portable) {
    const {compilePortableApi} = await import('./api-native-export.js');
    await compilePortableApi(output,options.executor??'k6');
  }
  for (const { index, prompt, request } of intents) {
    signal?.throwIfAborted();
    let reply: unknown;
    let subscription: ReturnType<typeof addAbortListener> | undefined;
    try {
      const cancelled = new Promise<never>((_, reject) => {
        if (signal) subscription = addAbortListener(signal, () => reject(signal.reason));
      });
      reply = await Promise.race([provider.compile(prompt, undefined, undefined, ['request']), cancelled]);
    } catch {
      signal?.throwIfAborted();
      throw Error('steps[' + index + ']: request compilation failed. Check the compile provider and its response.');
    } finally {
      subscription?.[Symbol.dispose]();
    }
    signal?.throwIfAborted();
    try {
      // Canonicalize without running getters, proxies or serialization hooks.
      if (!isDeepStrictEqual(JSON.parse(aiJson(reply, new Set(), 32768)), [{ request }])) throw Error();
    } catch {
      throw Error(
        'steps[' +
          index +
          ']: provider must return exactly the requested method, URL, status and followRedirects: false',
      );
    }
  }
}
