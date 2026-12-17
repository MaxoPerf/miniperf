import { createHash } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { isMap, isScalar, isSeq, parseDocument, visit, type YAMLMap } from 'yaml';
import { redactEvidenceText } from '../evidence.js';
import { aiJson } from './ai-json.js';
import { apiNativePlan } from './api-native-plan.js';
import { startURL } from './starter.js';

type Request = { method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; url: string; status: number; followRedirects: false };
type Provider = {
  compile(instruction: string, access?: undefined, page?: undefined, sequence?: readonly string[]): Promise<unknown[]>;
};

// Only the author can choose a destination, operation or acceptance criterion.
export function apiIntentRequest(instruction: string): Request {
  const match =
    typeof instruction === 'string' &&
    instruction.length <= 2000 &&
    /^(GET|HEAD|POST|PUT|PATCH|DELETE) +(https?:\/\/[^\s?#\\]+) +(?:and +expect|expecting) +(?:status +)?([1-5]\d\d)\.?$/i.exec(
      instruction.trim(),
    );
  if (!match) throw Error('Use an explicit request such as GET https://example.org/items and expect 200');
  const [, method, url, status] = match;
  try {
    const target = new URL(startURL(url));
    const authority = url.split('/', 3)[2].toLowerCase();
    const port = target.protocol === 'http:' ? '80' : '443';
    const decoded = decodeURIComponent(url);
    if (
      (authority !== target.host && authority !== target.hostname + ':' + port) ||
      /[\x00-\x1f\x7f-\x9f\\]|\$\{|\/\.{1,2}(?:\/|$)/.test(decoded) ||
      redactEvidenceText(decoded) !== decoded
    )
      throw Error();
    aiJson([instruction, decoded], new Set(), 32768);
  } catch {
    throw Error('Use a literal public HTTP(S) URL without credentials, variables, query or fragment');
  }
  return { method: method.toUpperCase() as Request['method'], url, status: Number(status), followRedirects: false };
}

// Keep comments on the original action and instruction when replacing them.
function rename(map: YAMLMap, from: string, to: string) {
  const pair = map.items.find((item) => isScalar(item.key) && item.key.value === from);
  if (!pair || !isScalar(pair.key) || pair.key.anchor) throw Error('Use literal request intent keys');
  pair.key.value = to;
}

function prepareApiIntent(yaml: string) {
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
  const intents: { index: number; id: string; instruction: string; request: Request }[] = [];
  for (const [index, step] of steps.items.entries()) {
    if (!isMap(step)) continue;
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
    if (!ai.has('action') && (ai.get('mode') ?? step.get('mode')) === 'compile')
      ai.add(doc.createPair('action','request'));
    if (ai.get('action') !== 'request') continue;
    if (
      step.has('request') ||
      step.anchor ||
      ai.anchor ||
      ai.items.some(({ key }) => !isScalar(key) || !['action', 'instruction', 'mode'].includes(String(key.value))) ||
      [step, ai].some((node) => node.has('mode') && node.get('mode') !== 'compile')
    )
      throw Error('steps[' + index + ']: use action: request, a literal instruction and optional mode: compile');
    const instruction = ai.get('instruction');
    if (typeof instruction !== 'string') throw Error('Expected a literal API request instruction');
    const request = apiIntentRequest(instruction);
    const id = step.get('id');
    intents.push({ index, id: typeof id === 'string' ? id : 'step-' + (index + 1), instruction, request });
    visit(ai, (_, node) => {
      if (isScalar(node) && node.anchor) throw Error('Expand anchored values in request intents before compilation');
    });
    step.delete('mode');
    ai.delete('mode');
    rename(step, 'ai', 'request');
    rename(ai, 'action', 'method');
    rename(ai, 'instruction', 'url');
    for (const [key, value] of Object.entries(request)) ai.set(key, value);
  }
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

/** Predict the only allowed result offline, without consulting a provider or the target. */
export function previewApiIntent(yaml:string) {
  const {output,intents}=prepareApiIntent(yaml);
  return {yaml:output,compileCalls:intents.length};
}

/** Per-step content hashes of reviewed intents. A hash covers the instruction, so a changed target invalidates it. */
export type IntentLock = { version: 1; steps: Record<string, { hash: string; request: Request }> };

const intentHash = (instruction: string, request: Request) =>
  createHash('sha256').update(JSON.stringify([instruction, request])).digest('hex');

export function parseIntentLock(text: string): IntentLock {
  const lock = JSON.parse(text) as IntentLock;
  if (lock?.version !== 1 || !lock.steps || typeof lock.steps !== 'object') throw Error('Invalid intent lock');
  return lock;
}

/** Compile only invalidated intents (or the ones named in `only`). Frozen replay compiles none and calls no provider. */
export async function recompileApiIntent(
  yaml: string,
  provider: Provider | undefined,
  options: { signal?: AbortSignal; portable?: boolean; executor?: string; lock?: IntentLock; only?: string[]; frozen?: boolean } = {},
): Promise<{ yaml: string; lock: IntentLock; compiled: string[]; reused: string[] }> {
  const { signal, lock } = options;
  signal?.throwIfAborted();
  const { output, intents } = prepareApiIntent(yaml);
  if (!intents.length)
    throw Error('No action: request intents to compile. Omit --compile-provider for deterministic requests.');
  const ids = intents.map((intent) => intent.id);
  const unknown = options.only?.find((id) => !ids.includes(id));
  if (unknown !== undefined) throw Error('Unknown step to recompile: ' + unknown + '. Intent steps: ' + ids.join(', '));
  const fresh = (intent: (typeof intents)[number]) =>
    lock?.steps[intent.id]?.hash === intentHash(intent.instruction, intent.request);
  const todo = intents.filter((intent) => (options.only ? options.only.includes(intent.id) : !fresh(intent)));
  if (options.frozen) {
    const stale = intents.find((intent) => !fresh(intent));
    if (stale || options.only)
      throw Error('Frozen compile needs every intent in the lock and unchanged' + (stale ? ': ' + stale.id + ' is missing or changed' : '') + '. No provider was called.');
  } else if (todo.length) {
    if (!provider) throw Error('Recompiling ' + todo.map((intent) => intent.id).join(', ') + ' needs a compile provider');
    await confirmIntents(output, todo, provider, signal, options);
  }
  const compiled = options.frozen ? [] : todo.map((intent) => intent.id);
  const next: IntentLock = { version: 1, steps: {} };
  for (const intent of intents)
    if (compiled.includes(intent.id) || fresh(intent))
      next.steps[intent.id] = { hash: intentHash(intent.instruction, intent.request), request: intent.request };
  return { yaml: output, lock: next, compiled, reused: ids.filter((id) => !compiled.includes(id)) };
}

export async function materializeApiIntent(yaml: string, provider: Provider, signal?: AbortSignal, options?: {portable?: boolean;executor?: string}): Promise<string> {
  return (await recompileApiIntent(yaml, provider, { ...options, signal })).yaml;
}

async function confirmIntents(
  output: string,
  intents: { index: number; instruction: string; request: Request }[],
  provider: Provider,
  signal: AbortSignal | undefined,
  options?: { portable?: boolean; executor?: string },
) {
  if (options?.portable) {
    const {compilePortableApi} = await import('./api-native-export.js');
    await compilePortableApi(output,options.executor??'k6');
  }
  for (const { index, instruction, request } of intents) {
    signal?.throwIfAborted();
    let reply: unknown;
    let subscription: ReturnType<typeof addAbortListener> | undefined;
    try {
      const cancelled = new Promise<never>((_, reject) => {
        if (signal) subscription = addAbortListener(signal, () => reject(signal.reason));
      });
      reply = await Promise.race([provider.compile(instruction, undefined, undefined, ['request']), cancelled]);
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
