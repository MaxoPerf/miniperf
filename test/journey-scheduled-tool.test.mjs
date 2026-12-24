// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { parse, stringify } from 'yaml';
import { compileJourney, runJourney } from '../dist/journey/api.js';

async function fixture(t) {
  const root = await mkdtemp(join(process.cwd(), '.scheduled-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'inventory.yaml');
  const log = join(root, 'calls');
  const lock = join(root, 'inventory.lock.yaml');
  await writeFile(
    join(root, 'stock.mjs'),
    `
    import {appendFileSync} from 'node:fs';
    export function lookup({sku}){
      appendFileSync(new URL('calls',import.meta.url),sku+'\\n');
      return {quantity:sku==='book'?3:0};
    }
  `,
  );
  const methods = { lookup: { parameters: ['sku'], ai: true } };
  const ai = { instruction: 'Call stock.lookup with {"sku":"book"}', tools: ['stock.lookup'] };
  const steps = [
    { call: 'stock.lookup', with: { sku: 'other' } },
    { ai, save: 'result' },
    { assert: { expression: 'result.quantity > 0' } },
  ];
  const project = {
    tools: { stock: { module: 'stock.mjs', functions: methods } },
    scenarios: { demo: { steps } },
  };
  const write = () => writeFile(file, stringify(project));
  await write();
  return {
    file,
    lock,
    log,
    ai,
    methods,
    steps,
    write,
    settings: { signal: t.signal, directory: join(root, 'out') },
  };
}

test('explicit Call compiles without inference or execution and frozen replay invokes the same function as a direct step', async (t) => {
  const { file, lock, log, settings } = await fixture(t);
  let prompts = 0;
  const compiler = {
    compile() {
      prompts++;
      throw Error('unexpected inference');
    },
  };
  await compileJourney(file, { ...settings, preview: true, compileProvider: compiler });
  await assert.rejects(readFile(lock), { code: 'ENOENT' });
  await compileJourney(file, { ...settings, compileProvider: compiler });
  assert.equal(prompts, 0);
  const review = parse(await readFile(lock, 'utf8'));
  const entry = review.scenarios.demo.steps[0];
  assert.deepEqual(entry.actions, [{ call: 'stock.lookup', with: { sku: 'book' } }]);
  await assert.rejects(runJourney(file, { ...settings, frozen: true }), /trust-tools/);
  await assert.rejects(readFile(log), { code: 'ENOENT' });
  const report = await runJourney(file, { ...settings, frozen: true, trustTools: true });
  assert.equal(report.completed, 1);
  assert.equal(await readFile(log, 'utf8'), 'other\nbook\n');
  entry.actions[0].with.sku = 'different';
  entry.outputHash =
    'sha256:' + createHash('sha256').update(JSON.stringify(entry.actions)).digest('hex');
  for (const provider of ['native', 'provider']) {
    entry.provider = provider;
    await writeFile(lock, stringify(review));
    await assert.rejects(compileJourney(file, { ...settings, frozen: true }), /modified|unsafe/);
  }
  assert.equal(await readFile(log, 'utf8'), 'other\nbook\n');
});

test('missing grants, invalid arguments and provider-invented calls fail without invoking a tool', async (t) => {
  const { file, lock, log, settings, ai, methods, write } = await fixture(t);
  let prompts = 0;
  const compileProvider = {
    compile() {
      prompts++;
      return [{ call: 'stock.lookup', with: { sku: 'book' } }];
    },
  };
  const reject = async () => {
    await write();
    await assert.rejects(
      compileJourney(file, { ...settings, trustTools: true, compileProvider }),
      /tool grant|tool arguments|unsafe|sensitive instructions/,
    );
  };
  methods.lookup.ai = false;
  await reject();
  methods.lookup.ai = true;
  ai.tools = [];
  await reject();
  ai.tools = ['stock.lookup'];
  for (const args of [
    '{}',
    '{"wrong":1}',
    '{"sku":"Bearer dummy"}',
    '{"sku":"${secret.DEMO}"}',
    '{"sku":',
    '{"sku":"book","sku":"other"}',
    '{"sku":"book","__proto__":1}',
  ]) {
    ai.instruction = 'Call stock.lookup with ' + args;
    await reject();
  }
  assert.equal(prompts, 0);
  ai.instruction = 'Do inventory work';
  await reject();
  assert.equal(prompts, 1);
  await assert.rejects(readFile(log), { code: 'ENOENT' });
  await assert.rejects(readFile(lock), { code: 'ENOENT' });
});

test('live compilation requires explicit trust and runs a scheduled tool once on the selected path', async (t) => {
  const { file, log, settings, steps, write } = await fixture(t);
  steps.shift();
  await write();
  await assert.rejects(compileJourney(file, { ...settings, live: true }), /trust-tools/);
  await assert.rejects(readFile(log), { code: 'ENOENT' });
  await compileJourney(file, { ...settings, live: true, trustTools: true });
  assert.equal(await readFile(log, 'utf8'), 'book\n');
});

test('a pinned stdio resource can be read directly and scheduled with no arguments',async t=>{
  const {file,settings,lock}=await fixture(t);
  const example=await readFile('examples/api/journey/resource.yaml','utf8');
  await writeFile(file,example);
  await writeFile(join(file,'..','warehouse.mjs'),await readFile('examples/api/journey/warehouse.mjs'));
  await compileJourney(file,settings);
  const content=await readFile(lock,'utf8');
  assert.doesNotMatch(content,/warehouse:\/\/books|Reserve only books/);
  const report=await runJourney(file,{...settings,frozen:true,trustTools:true});
  assert.equal(report.completed,1);
  const changed=parse(example);
  changed.tools.inventory.functions.policy.resource='warehouse://books/other';
  await writeFile(file,stringify(changed));
  await assert.rejects(runJourney(file,{...settings,frozen:true,trustTools:true}),/stale|changed|different|lock/i);
  const invalid=parse(example);
  invalid.scenarios.policy.steps.find(step=>step.ai).ai.instruction='Call inventory.policy with {"uri":"other"}';
  await writeFile(file,stringify(invalid));
  await assert.rejects(compileJourney(file,settings),/declared scalar/);
});

test('freeze preserves an exact scheduled call offline and verifies its lock before replay',async t=>{
  const {previewJourneyFreeze,freezeJourney}=await import('../dist/index.js');
  const {file,log,ai,write,settings}=await fixture(t);
  ai.mode='compile-on-run';
  await write();
  await compileJourney(file,{signal:t.signal});
  const preview=await previewJourneyFreeze(file);
  const dir=join(file,'..','reviewed');
  assert.equal(preview.scheduledCalls,1);
  assert.deepEqual(await freezeJourney(file,dir,preview.revision),preview);
  await assert.rejects(readFile(log),{code:'ENOENT'});
  const copy=join(dir,preview.entry);
  const saved=join(dir,'calls');
  await assert.rejects(runJourney(copy,{...settings,frozen:true}),/trust-tools/);
  await assert.rejects(readFile(saved),{code:'ENOENT'});
  await runJourney(copy,{...settings,trustTools:true,frozen:true});
  assert.equal(await readFile(saved,'utf8'),'other\nbook\n');
  await writeFile(copy,(await readFile(copy,'utf8')).replace('book','other'));
  await assert.rejects(runJourney(copy,{...settings,trustTools:true,frozen:true}),/stale|frozen|lock/i);
  assert.equal(await readFile(saved,'utf8'),'other\nbook\n');
});
