// Run in a disposable copy of examples with an explicitly installed CLI.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {parse, stringify} from 'yaml';
import {startShop} from './examples/ai/flow-control/shop.mjs';

const cli = process.env.MINIPERF_RECORD_CLI;
assert(cli && cli.startsWith('/'), 'Set MINIPERF_RECORD_CLI to the absolute installed binary path');
const exec = promisify(execFile);
const dir = 'examples/ai/flow-control';
const shop = await startShop(41421);
async function run(...args) { return exec(cli, args, {cwd: dir, env: process.env}); }
function findRule(value) {
  if (!value || typeof value !== 'object') return undefined;
  if (value.domain === 'http' && Array.isArray(value.cases)) return value;
  for (const child of Object.values(value)) { const found = findRule(child); if (found) return found; }
}
try {
  await run('compile', 'compiled-branch.yaml');
  assert.equal(shop.checks, 0); assert.deepEqual(shop.effects, []); assert.equal(shop.providerCalls, 0);
  const rule = findRule(parse(await readFile(`${dir}/compiled-branch.lock.yaml`, 'utf8')));
  assert(rule, 'Compiled lock has no HTTP predicate');
  assert(rule.cases.some(c => c.test?.path === '$.status' && c.test?.equals === 'confirmed' && c.value === true));
  console.log('Reviewed rule from compiled-branch.lock.yaml:');
  console.log(stringify(rule).trim());
  for (let i = 0; i < 3; i++) await run('run', 'compiled-branch.yaml', '--frozen', '--strict-replay', '--plain');
  assert.deepEqual(shop.effects, ['notify', 'notify', 'receipt']);
  assert.equal(shop.providerCalls, 0);
  console.log('Pending → notify; confirmed → receipt');
  console.log(`Runtime evaluator calls: ${shop.providerCalls}`);
  await run('compile', 'branch.yaml');
  const checks = shop.checks, effects = shop.effects.length;
  let refused = false;
  try { await run('run', 'branch.yaml', '--frozen', '--strict-replay', '--plain'); }
  catch (error) { refused = true; assert.match(error.stderr + error.stdout, /Strict replay cannot evaluate runtime AI/i); }
  assert(refused, 'Strict replay unexpectedly accepted runtime decision');
  assert.equal(shop.checks, checks); assert.equal(shop.effects.length, effects); assert.equal(shop.providerCalls, 0);
  console.log('Strict replay refuses the runtime decision before traffic.');
} finally { await shop.close(); }
