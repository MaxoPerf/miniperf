// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'yaml';
import {compileConfig} from '../dist/config.js';
import {defaults} from '../dist/defaults.js';
import {jmeterApiExport} from '../dist/executors/load/jmeter-api-export.js';
import {compilePortableJmeter, portableJmeterFiles} from '../dist/journey/api-portable-jmeter.js';

const url = 'https://example.test/items';
const request = {method: 'GET', url, status: 200};
const step = {id: 'read', request};
function source(steps = [step], name = 'yes') {
  return JSON.stringify({
    version: 1,
    execution: [{executor: 'http', scenario: name, concurrency: 4, iterations: 3}],
    scenarios: {[name]: {steps}},
  });
}

// feature: executors/jmeter
test('portable JMeter contains only resolved requests and regenerates the same native plan per shard', async () => {
  const project = JSON.parse(source([
    {request: {method: 'post', url, status: 201, json: {fruit: '🍎', available: true},
      headers: {'X-Catalog': 'on', Accept: null}, extract: {item: '$[0].orders[2].id'}}},
    {id: 'yes', request: {url, status: 200, query: {product: '${item}'}}},
    {request: {method: 'put', url, status: 204, body: 'é\r\n"2026-01-01"\n'}},
  ]));
  project.headers = {'X-Catalog': 'off'};
  project.scenarios.yes.headers = {Accept: 'application/json'};
  const {files, summary, plan, steps} = compilePortableJmeter(JSON.stringify(project));
  assert.deepEqual(Object.keys(files), ['load.yaml']);
  assert.deepEqual(steps, []);
  assert.deepEqual(summary, {executor: 'jmeter', scenario: 'yes', users: 4, iterations: 3,
    requests: 36, runtimeCalls: 0, files: ['load.yaml']});
  const yaml = files['load.yaml'];
  assert.match(yaml, /"execution":/);
  assert.doesNotMatch(yaml, /groovy|JSR223|runtime|\.jmx/);
  const decoded = parse(yaml);
  assert.deepEqual(parse(yaml, {version: '1.1'}), decoded);
  const defaults = {'x-catalog': 'off', accept: 'application/json'};
  assert.deepEqual(decoded, {
    execution: [{executor: 'jmeter', scenario: 'yes', concurrency: 4, iterations: 3}],
    scenarios: {yes: {steps: [
      {id: 'step-1', request: {method: 'POST', url, status: 201,
        headers: {'x-catalog': 'on', 'content-type': 'application/json'},
        body: '{"fruit":"🍎","available":true}', extract: {item: '$[0].orders[2].id'}}},
      {id: 'yes', request: {...request, headers: defaults, query: {product: '${item}'}}},
      {id: 'step-3', request: {method: 'PUT', url, status: 204,
        headers: {...defaults, 'content-type': 'text/plain;charset=UTF-8'}, body: 'é\r\n"2026-01-01"\n'}},
    ]}},
  });
  const config = await compileConfig(['load.yaml'], {defaults,
    readSource: async () => ({path: 'load.yaml', content: yaml})});
  const loaded = config.applyEnvironment({}, 'artifacts');
  assert.deepEqual(loaded.scenarios.yes, decoded.scenarios.yes);
  const emitted = portableJmeterFiles(loaded.scenarios.yes, 'yes', 2, 3);
  assert.deepEqual(emitted, jmeterApiExport({...plan, users: 2}, 10000));
  assert.deepEqual(Object.keys(emitted), ['main.jmx', 'correlation.groovy']);
  const field = name => [...emitted['main.jmx'].matchAll(new RegExp('name="' + name + '">([^<]*)<', 'g'))].map(match => match[1]);
  assert.deepEqual(['ThreadGroup.num_threads', 'LoopController.loops', 'HTTPSampler.method', 'HTTPSampler.path'].map(field),
    [['2'], ['3'], ['POST', 'GET', 'PUT'], ['/items', '/items?product=${mp_query_value_item}', '/items']]);
});

test('simple projects quote keys and literal strings across YAML versions without introducing optional fields', () => {
  for (const name of ['no', '2026-01-01', 'true', 'Catalog: "🍎" #1']) {
    const {files, plan} = compilePortableJmeter(source([step], name));
    const {scenarios} = parse(files['load.yaml'], {version: '1.1'});
    assert.deepEqual(scenarios[name], {steps: [step]});
    assert.deepEqual(portableJmeterFiles(scenarios[name], name, 4, 3), jmeterApiExport(plan, 10000));
  }
});

test('rejects runtime, flow references, duplicate keys and JMeter expressions before export', () => {
  const runtime = {ai: {mode: 'runtime', action: 'assert', instruction: 'Check the catalog'}};
  assert.throws(() => compilePortableJmeter(source([step, runtime])), /runtime AI/);
  assert.throws(() => compilePortableJmeter(source().replace('"status":200', '"status":201,"status":200')));
  for (const invalid of [
    {use: 'external'}, {ai: 'Use cart'}, {script: 'local.jmx'},
    {request: {...request, url: 'https://%24%7Bname%7D.test/'}},
    {request: {...request, method: 'PUT', body: '${__groovy(1)}'}},
    {request: {...request, headers: {'X-Catalog': '${__groovy(1)}'}}},
    {request: {...request, query: {item: '${__groovy(1)}'}}},
  ]) {
    assert.throws(() => compilePortableJmeter(source([invalid])));
    assert.throws(() => portableJmeterFiles({steps: [invalid]}, 'demo', 1, 1));
  }
});

test('revalidation rejects modified structure, implicit defaults, untrusted object hooks and bad budgets', () => {
  let invoked = false;
  const hook = () => { invoked = true; return [step]; };
  for (const scenario of [
    {steps: [step], script: 'main.jmx'}, {steps: [step], headers: {}},
    {steps: [{request}]}, {steps: [{...step, request: {url, status: 200}}]},
    {steps: [{...step, request: {...request, method: 'POST', body: 'plain'}}]},
    {steps: [{...step, request: {...request, headers: {Accept: 'text/plain'}}}]},
    {steps: [step, {ai: {mode: 'runtime', action: 'assert', instruction: 'Check'}}]},
    {steps: [step], toJSON: hook}, {get steps() {return hook();}},
    new Proxy({steps: [step]}, {get: hook, ownKeys: hook}),
  ]) assert.throws(() => portableJmeterFiles(scenario, 'demo', 1, 1));
  assert.equal(invoked, false);
  for (const name of ['__proto__', 'constructor', 'prototype', '^demo', '$demo', '~demo', ' demo', 'ghp_' + 'k'.repeat(36)])
    assert.throws(() => compilePortableJmeter(source([step], name)));
  for (const n of [undefined, 0, -1, 1.1, '1', Infinity, 2147483648]) {
    assert.throws(() => portableJmeterFiles({steps: [step]}, 'demo', n, 1));
    assert.throws(() => portableJmeterFiles({steps: [step]}, 'demo', 1, n));
  }
});

test('correlation variables remain local even when a setting has the same name', async () => {
  for (const name of ['MINIPERF_ARTIFACTS_DIR', 'OBJC_DISABLE_INITIALIZE_FORK_SAFETY']) {
    const {files}=compilePortableJmeter(source([
      {request: {...request, extract: {[name]: '$.item'}}},
      {request: {...request, query: {product: '${' + name + '}'}}},
    ]));
    const config=await compileConfig(['load.yaml'],{defaults,readSource:async()=>({path:'load.yaml',content:files['load.yaml']})});
    assert.equal(config.applyEnvironment({},'artifacts').scenarios.yes.steps[1].request.query.product,'${'+name+'}');
  }
});
