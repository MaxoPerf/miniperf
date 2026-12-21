import { validateApiLiteral } from './api-native-payload.js';
import { isDeepStrictEqual, types } from 'node:util';
import { parse, stringify } from 'yaml';
import { redactEvidenceText } from '../evidence.js';
import { gatlingApiExport } from '../executors/load/gatling-api-export.js';
import { jmeterApiExport } from '../executors/load/jmeter-api-export.js';
import { locustApiExport } from '../executors/load/locust-api-export.js';
import { redactResultText } from '../ldjson.js';
import { apiNativePlan, type ApiNativePlan } from './api-native-plan.js';
import { checkContent } from './bundle.js';

const limit = 16 * 1024 * 1024;

const engines = {
  gatling: {label: 'Gatling', emit: gatlingApiExport},
  jmeter: {label: 'JMeter', emit: jmeterApiExport},
  locust: {label: 'Locust', emit: locustApiExport},
};
type Executor = keyof typeof engines;

function resolvedScenario(plan: ApiNativePlan, executor: Executor) {
  if (plan.requestGrants) throw Error('Runtime requests require host authorization');
  if (plan.control) throw Error('Portable load projects cannot run live AI controls');
  const {scenario, steps} = plan;
  if (plan.rampUpMs) throw Error(`Portable ${engines[executor].label} load projects do not support rampUp yet`);
  if (plan.datasets) throw Error(`Portable ${engines[executor].label} load projects do not support datasets yet`);
  if (steps.some(step => step.thinkTimeMs))
    throw Error(`Portable ${engines[executor].label} load projects do not support think time yet`);
  if (steps.some(step => step.assertions.length))
    throw Error(`Portable ${engines[executor].label} load projects cannot run runtime AI assertions`);
  validateApiLiteral(scenario, 'Portable scenario name');
  if (scenario.trim() !== scenario || /^[~^$]/.test(scenario) || Object.hasOwn(Object.prototype, scenario) || scenario === 'prototype')
    throw Error('Choose a non-reserved portable scenario name without surrounding spaces');
  for (const label of [scenario, ...steps.map(step => step.id)]) {
    if (redactResultText(redactEvidenceText(label)) !== label)
      throw Error(`Use public scenario names and step IDs in portable ${engines[executor].label} projects`);
  }

  return {steps: steps.map(({id, assertions, extract, query, ttl, ...request}) => ({
    id,
    request: {
      ...request,
      ...(extract && {extract: Object.fromEntries(Object.entries(extract).map(([name, path]) =>
        [name, !Array.isArray(path) ? path : '$' + path.map(key => typeof key === 'number' ? '[' + key + ']' : '.' + key).join('')]))}),
      ...(ttl && {correlation: Object.fromEntries(Object.entries(ttl).map(([name, ms]) => [name, {ttl: ms / 1000}]))}),
      ...(query && {query: Object.fromEntries(Object.entries(query).map(([key, variable]) =>
        [key, '${' + variable + '}']))}),
    },
  }))};
}

// Only accept plain decoded mappings, arrays and literal leaves. In particular,
// never invoke getters or serialization hooks while rebuilding the API source.
function checkData(scenario: unknown, executor: Executor) {
  let remaining = limit;
  function invalid(): never { throw Error(`Expected plain, resolved portable ${engines[executor].label} steps`); }
  function visit(value: unknown, depth: number) {
    if (typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value))) {
      remaining -= Buffer.byteLength(String(value));
      if (remaining < 0) invalid();
      return;
    }
    if (!value || typeof value !== 'object' || depth > 5 || types.isProxy(value)) invalid();
    const array = Array.isArray(value);
    const proto = Object.getPrototypeOf(value);
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) invalid();
    const keys = Reflect.ownKeys(value);
    if (array && (value.length > 10000 || keys.length !== value.length + 1)) invalid();
    for (const [index, key] of keys.entries()) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || (array && key !== String(index))) invalid();
      remaining -= Buffer.byteLength(key) + 1;
      if (remaining < 0) invalid();
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc?.enumerable || !('value' in desc)) invalid();
      visit(desc.value, depth + 1);
    }
  }
  visit(scenario, 0);
}

/** Regenerate trusted native files for this worker's explicit execution budget. */
function portableFiles(
  executor: Executor, scenario: unknown, name: string, users: number, iterations: number,
): Record<string, string> {
  if (typeof name !== 'string' || !Number.isSafeInteger(users) || !Number.isSafeInteger(iterations))
    throw Error(`Invalid portable ${engines[executor].label} execution`);
  checkData(scenario, executor);
  const source = JSON.stringify({
    version: 1,
    execution: [{executor: 'http', scenario: name, concurrency: users, iterations}],
    scenarios: {[name]: scenario},
  });
  checkContent(source, 'load.yaml');
  const plan = apiNativePlan(source);
  if (!isDeepStrictEqual(resolvedScenario(plan, executor), scenario))
    throw Error(`Portable ${engines[executor].label} scenarios require resolved request steps`);
  return engines[executor].emit(plan, 10000);
}

/** Publish only data. Validate the serialized project through the worker path before returning it. */
function compilePortable(executor: Executor, yaml: string) {
  const plan = apiNativePlan(yaml);
  const {scenario, users, iterations} = plan;
  const project = {
    execution: [{executor, scenario, concurrency: users, iterations}],
    scenarios: {[scenario]: resolvedScenario(plan, executor)},
  };
  const wrapper = stringify(project, {defaultStringType: 'QUOTE_DOUBLE', doubleQuotedAsJSON: true, lineWidth: 0})
    .replace(/[\u0085\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  if (Buffer.byteLength(wrapper) > limit) throw Error(`Portable ${engines[executor].label} project exceeds the 16 MiB bundle limit`);
  checkContent(wrapper, 'load.yaml');
  const decoded = parse(wrapper);
  if (!isDeepStrictEqual(decoded, project)) throw Error(`Portable ${engines[executor].label} project changed during serialization`);
  portableFiles(executor, decoded.scenarios[scenario], scenario, users, iterations);
  const files: Record<string, string> = {'load.yaml': wrapper};
  const summary = {executor, scenario, users, iterations, requests: plan.steps.length * users * iterations,
    runtimeCalls: 0, files: Object.keys(files)};
  return {files, steps: [], summary, plan};
}

export function portableGatlingFiles(scenario: unknown, name: string, users: number, iterations: number) {
  return portableFiles('gatling', scenario, name, users, iterations);
}

export function portableJmeterFiles(scenario: unknown, name: string, users: number, iterations: number) {
  return portableFiles('jmeter', scenario, name, users, iterations);
}

export function portableLocustFiles(scenario: unknown, name: string, users: number, iterations: number) {
  return portableFiles('locust', scenario, name, users, iterations);
}

export function compilePortableGatling(yaml: string) {
  return compilePortable('gatling', yaml);
}

export function compilePortableJmeter(yaml: string) {
  return compilePortable('jmeter', yaml);
}

export function compilePortableLocust(yaml: string) {
  return compilePortable('locust', yaml);
}
