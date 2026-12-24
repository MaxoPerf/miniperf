// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {parse} from 'yaml';
import {compileConfig} from '../dist/config.js';
import {gatlingApiExport} from '../dist/executors/load/gatling-api-export.js';
import {compilePortableGatling, portableGatlingFiles} from '../dist/journey/api-portable-jmeter.js';

const url = 'https://example.test/items';
const request = {method: 'GET', url, status: 200};
const step = {id: 'fetch', request};
function source(steps) {
  return JSON.stringify({
    version: 1,
    execution: [{executor: 'http', scenario: 'yes', concurrency: 6, iterations: 3}],
    scenarios: {yes: {steps}},
  });
}

// feature: executors/gatling
test('portable Gatling publishes only resolved YAML and regenerates Java for each worker budget', async () => {
  const {files, summary, steps, plan} = compilePortableGatling(source([
    {request: {method: 'post', url, status: 201, headers: {'X-Catalog': 'on'},
      json: {fruit: '🍎'}, extract: {item: '$.orders[0].id'}}},
    {request: {url, status: 200, query: {product: '${item}'}}},
  ]));
  assert.deepEqual(Object.keys(files), ['load.yaml']);
  assert.deepEqual(steps, []);
  assert.deepEqual(summary, {executor: 'gatling', scenario: 'yes', users: 6, iterations: 3,
    requests: 36, runtimeCalls: 0, files: ['load.yaml']});
  const content = files['load.yaml'];
  const project = parse(content, {version: '1.1'});
  assert.deepEqual(project, {
    execution: [{executor: 'gatling', scenario: 'yes', concurrency: 6, iterations: 3}],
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
  const native = portableGatlingFiles(scenarios.yes, 'yes', 2, 3);
  assert.deepEqual(native, gatlingApiExport({...plan, users: 2}, 10000));
  assert.deepEqual(Object.keys(native), ['MiniPerfSimulation.java', 'MiniPerfCorrelation.java', 'logback.xml']);
  assert.match(native['MiniPerfSimulation.java'], /atOnceUsers\(2\)/);
  assert.match(native['MiniPerfSimulation.java'], /\.repeat\(3, /);
  assert.deepEqual([...native['MiniPerfSimulation.java'].matchAll(/\.exec\(request\("[^"]+", ("\w+", "[^"]+", \d+),/g)].map(match => match[1]),
    [`"POST", "${url}", 201`, `"GET", "${url}", 200`]);
  assert.match(native['MiniPerfSimulation.java'], /allRequests\(\).count\(\).is\(12L\)/);
});

test('static Gatling plans require no plugins and preserve the original status check', () => {
  const {files} = compilePortableGatling(source([{...step, request: {...request, status: 404}}]));
  const native = portableGatlingFiles(parse(files['load.yaml']).scenarios.yes, 'yes', 1, 3);
  assert.deepEqual(Object.keys(native), ['MiniPerfSimulation.java']);
  assert.ok(native['MiniPerfSimulation.java'].includes('request("fetch", "GET", "' + url + '", 404)'));
});

test('portable Gatling rejects runtime calls, script fields, implicit defaults and oversized Java budgets', () => {
  const runtime = {ai: {mode: 'runtime', action: 'assert', instruction: 'Check the catalog'}};
  assert.throws(() => compilePortableGatling(source([step, runtime])), /runtime AI/);
  assert.throws(() => compilePortableGatling(source([{use: 'external'}])));
  for (const scenario of [
    {steps: [step], script: 'Simulation.java'},
    {steps: [step, runtime]},
    {steps: [{id: 'fetch', request: {url, status: 200}}]},
    {steps: [{id: 'fetch', request: {...request, script: 'Simulation.java'}}]},
    {steps: [{id: 'fetch', request: {...request, query: {item: '${missing}'}}}]},
  ]) assert.throws(() => portableGatlingFiles(scenario, 'demo', 1, 1));
  assert.throws(() => portableGatlingFiles({steps: [step]}, 'demo', 1, 2147483648));
});

test('portable workers and project compilation reject ambiguous labels and credential-like literals before upload', async () => {
  const {compilePortableApi} = await import('../dist/journey/api-native-export.js');
  const {loadProject} = await import('../dist/journey/bundle.js');
  for (const executor of ['jmeter', 'locust', 'gatling']) {
    for (const [scenario, body] of [['foo#{bar}', 'order'], ['orders', 'hello passcode:']]) {
      const tasks = [{id:'submit',request:{method:'POST',url,status:200,body,
        headers:{'content-type':'text/plain;charset=UTF-8'}}}];
      const row = {scenario,concurrency:1,iterations:1};
      const scenarios = {[scenario]:{steps:tasks}};
      await assert.rejects(compilePortableApi(JSON.stringify({version:1,
        execution:[{...row,executor:'http'}],scenarios}), executor));
      const encoded=Buffer.from(JSON.stringify({execution:[{...row,executor}],scenarios}));
      assert.throws(()=>loadProject(encoded,'load.yaml'));
    }
  }
});
