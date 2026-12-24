// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'yaml';
import {compileConfig} from '../dist/config.js';
import {locustApiExport} from '../dist/executors/load/locust-api-export.js';
import {compilePortableLocust, portableLocustFiles} from '../dist/journey/api-portable-jmeter.js';

const url = 'https://example.test/items';
const request = {method: 'GET', url, status: 200};
const step = {id: 'fetch', request};
function source(steps, scenario = 'yes') {
  return JSON.stringify({
    version: 1,
    execution: [{executor: 'http', scenario, concurrency: 6, iterations: 3}],
    scenarios: {[scenario]: {steps}},
  });
}

// feature: executors/locust
test('portable Locust sends only resolved YAML and regenerates Python for the assigned users', async () => {
  const {files, summary, steps, plan} = compilePortableLocust(source([
    {request: {method: 'post', url, status: 201, headers: {'X-Catalog': 'on'},
      json: {fruit: '🍎'}, extract: {item: '$.orders[0].id'}}},
    {request: {url, status: 200, query: {product: '${item}'}}},
  ]));
  assert.deepEqual(Object.keys(files), ['load.yaml']);
  assert.deepEqual(steps, []);
  assert.deepEqual(summary, {executor: 'locust', scenario: 'yes', users: 6, iterations: 3,
    requests: 36, runtimeCalls: 0, files: ['load.yaml']});
  const content = files['load.yaml'];
  const project = parse(content, {version: '1.1'});
  assert.deepEqual(project, {
    execution: [{executor: 'locust', scenario: 'yes', concurrency: 6, iterations: 3}],
    scenarios: {yes: {steps: [
      {id: 'step-1', request: {method: 'POST', url, status: 201,
        headers: {'x-catalog': 'on', 'content-type': 'application/json'}, body: '{"fruit":"🍎"}',
        extract: {item: '$.orders[0].id'}}},
      {id: 'step-2', request: {...request, query: {product: '${item}'}}},
    ]}},
  });
  const config = await compileConfig(['load.yaml'], {
    defaults: {settings: {env: {item: 'unrelated'}}},
    readSource: async () => ({path: 'load.yaml', content}),
  });
  const {scenarios} = config.applyEnvironment({}, 'artifacts');
  assert.deepEqual(scenarios, project.scenarios);
  const native = portableLocustFiles(scenarios.yes, 'yes', 2, 3);
  assert.deepEqual(native, locustApiExport({...plan, users: 2}, 10000));
  assert.deepEqual(Object.keys(native), ['locustfile.py', 'requests.json', 'miniperf_correlation.py']);
  const sent = JSON.parse(native['requests.json']);
  assert.deepEqual([sent.users, sent.iterations, sent.steps.map(({method, url, status, body}) => [method, url, status, body])],
    [2, 3, [['POST', url, 201, '{"fruit":"🍎"}'], ['GET', url, 200, undefined]]]);
});

test('static Locust plans omit optional plugins and keep public request data out of Python source', () => {
  const {files} = compilePortableLocust(source([step]));
  const native = portableLocustFiles(parse(files['load.yaml']).scenarios.yes, 'yes', 1, 3);
  assert.deepEqual(Object.keys(native), ['locustfile.py', 'requests.json']);
  assert.ok(!native['locustfile.py'].includes(url));
  assert.deepEqual(JSON.parse(native['requests.json']).steps, [{id: step.id, ...request, checks: []}]);
});

test('portable Locust rejects runtime calls, script fields and edits that require request defaults', () => {
  const runtime = {ai: {mode: 'runtime', action: 'assert', instruction: 'Check the catalog'}};
  assert.throws(() => compilePortableLocust(source([step, runtime])), /runtime AI/);
  assert.throws(() => compilePortableLocust(source([step], '$demo')));
  assert.throws(() => compilePortableLocust(source([{use: 'external'}])));
  for (const scenario of [
    {steps: [step], script: 'locustfile.py'},
    {steps: [step, runtime]},
    {steps: [{id: 'fetch', request: {url, status: 200}}]},
    {steps: [{id: 'fetch', request: {...request, script: 'locustfile.py'}}]},
    {steps: [{id: 'fetch', request: {...request, query: {item: '${missing}'}}}]},
  ]) assert.throws(() => portableLocustFiles(scenario, 'demo', 1, 1));
  assert.throws(() => portableLocustFiles({steps: [step]}, 'demo', 0, 3));
});
