import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { parse } from 'yaml';
import { catalog, validate, inferVersion } from '../dist/schemas/index.js';

const id = 'journey-project';
const errors = (value) => validate(id, '1.0.0', value);
test('editor and CLI expose the registered schema offline and all standalone project examples conform', async () => {
  const schema = catalog.find((e) => e.id === id)?.schema;
  assert.ok(schema);
  assert.deepEqual(
    JSON.parse(await readFile('schemas/journey-v1.schema.json', 'utf8')),
    schema,
  );
  assert.deepEqual(
    JSON.parse(
      execFileSync(process.execPath, ['dist/cli.js', 'project', 'schema'], {
        encoding: 'utf8',
      }),
    ),
    schema,
  );
  let count = 0;
  for (const name of await readdir('examples/journey')) {
    if (!name.endsWith('.yaml')) continue;
    const project = parse(await readFile('examples/journey/' + name, 'utf8'));
    if (!project.scenarios) continue;
    count++;
    assert.deepEqual(
      errors(project),
      [],
      name + ': ' + errors(project).slice(0, 4).join(', '),
    );
    assert.equal(inferVersion(id, project), '1.0.0');
  }
  assert.ok(count >= 20);
});

test('editor diagnostics cover mixed actions, nested mistakes, unknown grants and execution settings', () => {
  const make = (step, config = {}) => ({
    ...config,
    scenarios: { cart: { steps: [step] } },
  });
  const valid = make({ ai: { instruction: 'Click Save', mode: 'compiled' } });
  assert.deepEqual(errors(valid), []);
  assert.throws(() => inferVersion(id, { ...valid, version: 2 }));
  for (const project of [
    { ...valid, version: 2 },
    { ...valid, excution: [] },
    { scenarios: {} },
    make({ ai: 'Click', request: { url: 'x' } }),
    make({ repeat: 2, steps: [{ clik: '#save' }] }),
    make({ ai: { mode: 'runtime', action: 'invent', instruction: 'Click' } }),
    make({ ai: { mode: 'frozen', instruction: 'Click' } }),
    make({ ai: { instruction: 'Check stock', tools: ['lookup'] } }),
    make({ ai: { mode: 'runtime', instruction: 'Check stock' } }),
    make({ request: { method: 'GET' } }),
    make({ assert: true }, { tools: { catalog: { http: 'invalid' } } }),
    make({ call: 'bad' }),
    make({ call: 'a.b', hooks: { beforeEach: [] } }),
    make({ assert: true }, { hooks: { beforeRnu: [] } }),
    make(
      { assert: true },
      {
        tools: {
          shop: { module: 'shop.mjs', functions: { buy: { ai: 'yes' } } },
        },
      },
    ),
    make(
      { assert: true },
      { execution: [{ scenario: 'cart', concurrency: 0 }] },
    ),
    make({ assert: true }, { browser: 'phantom' }),
    make(
      { assert: true },
      {
        mcp: {
          servers: {
            inventory: { url: 'https://example.test', command: 'node' },
          },
        },
      },
    ),
    make(
      { assert: true },
      {
        mcp: {
          servers: { inventory: { command: 'node', expectedVersion: '*' } },
        },
      },
    ),
  ])
    assert.ok(errors(project).length, JSON.stringify(project));
});
