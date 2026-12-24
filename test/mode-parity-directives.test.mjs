// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, readFile, rm, access} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stringify, parse} from 'yaml';
import {compileJourney, planJourney, runJourney} from '@maxoperf/miniperf';

async function project(t, step, mode) {
  const dir = await mkdtemp(join(tmpdir(), 'directive-parity-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const file = join(dir, 'journey.yaml');
  await writeFile(file, stringify({ai:{mode}, scenarios:{shop:{steps:[step]}}}));
  return file;
}

for (const mode of ['auto', 'compiled', 'compile-on-run']) {
  for (const instruction of ['Verify the order status', 'Verify that the order status is confirmed and the confirmation message is visible']) {
    test(`${mode}: shorthand and explicit assertion compile identically: ${instruction}`, async t => {
      const files = await Promise.all([
        project(t, instruction, mode),
        project(t, {ai:{instruction, action:'assert'}}, mode),
      ]);
      const results = [];
      for (const file of files) {
        let calls = 0;
        const prompts = [];
        const compileProvider = {compile:async (prompt, ...args) => {
          calls++;
          prompts.push([prompt, args.at(-1)]);
          return [{assertText:{css:'#status', expected:'confirmed'}}];
        }};
        await compileJourney(file, {compileProvider, signal:t.signal});
        const lock = parse(await readFile(file.replace(/\.yaml$/, '.lock.yaml'), 'utf8'));
        results.push({calls, prompts, steps:lock.scenarios.shop.steps.map(({sourceHash, ...step}) => {
          assert.match(sourceHash, /^sha256:/);
          return step;
        }),
          resolution:planJourney(file, {explain:true})[0].resolution.map(({mode,modeSource})=>({mode,modeSource}))});
      }
      assert.equal(results[0].calls, 1);
      assert.deepEqual(results[0], results[1]);
    });
  }
}

test('failed shorthand and explicit compilation never fall back to runtime', async t => {
  for (const step of ['Verify the order status', {ai:{instruction:'Verify the order status',action:'assert'}}]) {
    const file = await project(t, step, 'compile-on-run');
    let compiler = 0, runtime = 0;
    await assert.rejects(runJourney(file, {signal:t.signal,
      compileProvider:{compile:async()=>{compiler++; throw Error('unavailable');}},
      runtimeProvider:{decide:async()=>{runtime++; return {};}}
    }), /compile provider failed/);
    assert.equal(compiler, 1);
    assert.equal(runtime, 0);
    await assert.rejects(access(file.replace(/\.yaml$/, '.lock.yaml')));
  }
});

test('all directive shorthand resolves like explicit questions in every mode', async () => {
  const {resolveFlows} = await import('../dist/journey/flows.js');
  const question = 'Is the order confirmed?';
  const variants = [
    ['if', {then:[]}], ['switch', {cases:{yes:[], no:[]}}],
    ['decide', {save:'flow.answer'}], ['waitFor', {}],
    ['while', {steps:[]}], ['until', {steps:[]}],
  ];
  for (const mode of ['auto','compiled','compile-on-run','runtime']) {
    for (const [key, rest] of variants) {
      const options = {scenario:{mode, directives:['Use the current status.']}};
      const short = resolveFlows([{[key]:question,...rest}], process.cwd(), options);
      const explicit = resolveFlows([{[key]:{ai:question},...rest}], process.cwd(), options);
      assert.deepEqual(short.steps, explicit.steps, `${mode} ${key}`);
      assert.deepEqual(short.resolution, explicit.resolution, `${mode} ${key} resolution`);
    }
  }
});
