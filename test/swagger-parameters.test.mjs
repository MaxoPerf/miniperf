// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { convertSwagger } from '../dist/converters/swagger.js';

const required = (name, location, type) => ({ name, in: location, type, required: true });
const ref = ($ref) => ({ $ref });
const document = (item) => ({
  swagger: '2.0',
  host: 'shop.example.test',
  paths: { '/items/{id}': item },
});
const result = (spec, mode = 'values', perPath = false) =>
  JSON.parse(JSON.stringify(convertSwagger(JSON.stringify(spec), mode, perPath)));

// Bug: indexing by name alone discarded mandatory inputs in other locations.
// Fix: an operation only replaces the matching location and name.
test('same-name path, query, header and form parameters survive overrides for each method', () => {
  const spec = document({
    parameters: [
      required('id', 'path', 'integer'),
      required('id', 'query', 'boolean'),
      required('id', 'header', 'string'),
      required('X-Region', 'header', 'string'),
    ],
    get: { parameters: [
      required('x-region', 'header', 'integer'),
      { ...required('id', 'query', 'string'), required: false },
    ] },
    post: { parameters: [required('id', 'formData', 'integer')] },
  });
  assert.deepEqual(result(spec), {
    scenarios: { Swagger: {
      'default-address': '${default-address}',
      requests: [
        { url: '/items/1', headers: { id: 'some_string', 'x-region': 1 } },
        { url: '/items/1?id=True', method: 'POST',
          headers: { id: 'some_string', 'X-Region': 'some_string' }, body: { id: 1 } },
      ],
    } },
    execution: [{ concurrency: 1, scenario: 'Swagger', 'hold-for': '1m' }],
    settings: { env: { 'default-address': 'http://shop.example.test' } },
  });
});

test('interpolate each operation using its effective parameters and keep method order', () => {
  const spec = document({
    parameters: [required('id', 'path', 'integer')],
    get: {},
    put: { parameters: [required('id', 'path', 'string')] },
    post: {},
  });
  const a = { url: '/items/1' };
  const b = { url: '/items/some_string', method: 'PUT' };
  const c = { url: '/items/1', method: 'POST' };
  assert.deepEqual(result(spec).scenarios.Swagger.requests, [a, b, c]);
  const grouped = result(spec, 'values', true);
  assert.deepEqual(grouped.scenarios['/items/1'].requests, [a, c]);
  assert.deepEqual(grouped.scenarios['/items/some_string'].requests, [b]);
  assert.deepEqual(grouped.execution.map((e) => e.scenario), ['/items/1', '/items/some_string']);
  for (const [mode, url] of [['variables', '/items/${id}'], ['none', '/items/{id}']]) {
    assert.deepEqual(result(spec, mode).scenarios.Swagger.requests, [
      { url }, { url, method: 'PUT' }, { url, method: 'POST' },
    ]);
  }
});

test('CLI follows chained local references across escaped keys and array entries', (t) => {
  const cwd = mkdtempSync(join(process.cwd(), '.swagger-ref-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'api.yaml'), `swagger: "2.0"
host: shop.example.test
parameters:
  Shared: { $ref: "#/parameters/X%20Trace~1~0" }
  X Trace/~: { in: header, name: X-Trace, type: string, required: true }
paths:
  /catalog:
    parameters: [{ $ref: "#/parameters/Shared" }]
    get: {}
  /offers:
    get:
      parameters: [{ $ref: "#/paths/~1catalog/parameters/0" }]
`);
  const cli = spawnSync(process.execPath, [
    resolve('dist/converters/swagger2yaml.js'), '-qj', '--parameter-interpolation', 'variables', 'api.yaml',
  ], { cwd, encoding: 'utf8', timeout: 5000 });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  const converted = JSON.parse(readFileSync(join(cwd, 'api.yaml.json'), 'utf8'));
  assert.deepEqual(converted.scenarios.Swagger.requests, [
    { url: '/catalog', headers: { 'X-Trace': '${X-Trace}' } },
    { url: '/offers', headers: { 'X-Trace': '${X-Trace}' } },
  ]);
});

test('cyclic, malformed, missing and external reference targets fail without echoing secrets', () => {
  const spec = document({ get: { parameters: [ref('#/parameters/A')] } });
  for (const [target, pattern] of [
    ['#/parameters/A', /cyclic/i],
    ['#/parameters/toString', /missing/i],
    ['#/parameters/bad~2escape', /invalid/i],
    ['#/parameters/%zz', /invalid/i],
    ['https://private.example.test/parameters.json', /only local/i],
    ['other.yaml#/parameters/Key', /only local/i],
  ]) {
    spec.parameters = { A: ref('#/parameters/B'), B: ref(target) };
    assert.throws(() => result(spec), (e) => pattern.test(e.message) && !e.message.includes('private'));
  }
});

test('replacement of an earlier interpolated path retains its original position and warning', () => {
  const spec = document({
    parameters: [required('id', 'path', 'integer')],
    get: { operationId: 'original' },
  });
  spec.paths['/next'] = { get: {} };
  spec.paths['/items/1'] = { post: { operationId: 'replacement' } };
  const warnings = [];
  const converted = convertSwagger(JSON.stringify(spec), 'values', false, warnings);
  assert.deepEqual(warnings, ['Duplicate interpolated path "/items/1" replaces earlier operations']);
  assert.deepEqual(converted.scenarios.Swagger.requests, [
    { url: '/items/1', method: 'POST', label: 'replacement' },
    { url: '/next' },
  ]);
});
