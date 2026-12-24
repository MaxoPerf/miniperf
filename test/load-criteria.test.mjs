// tier: unit
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {loadProject} from '../dist/journey/bundle.js';
import {inspectFrozenJourneyBundle, packJourney, previewJourneyBundle} from '../dist/journey/exchange.js';

const source = reporting => Buffer.from(JSON.stringify({
  execution: [{scenario: 'shop', executor: 'locust', concurrency: 4, iterations: 2}],
  scenarios: {shop: {requests: ['https://shop.example.test/cart']}},
  ...(reporting !== undefined && {reporting}),
}));
const rules = ['avg-rt>500ms for 10s, continue as failed', {subject: 'fail', condition: '>', threshold: '5%'}];

test('a load project keeps passfail criteria and runs them on one worker', () => {
  assert.equal(loadProject(source(), 'load.yaml').plan.maxWorkers, 4);
  assert.equal(loadProject(source([{module: 'passfail', criteria: rules}]), 'load.yaml').plan.maxWorkers, 1);
});

test('other reporting and invalid criteria are refused, never dropped', () => {
  for (const reporting of [
    [], ['passfail'], 'passfail', [{module: 'console'}], [{module: 'passfail'}],
    [{module: 'passfail', criteria: []}], [{module: 'passfail', criteria: ['nonsense']}],
    [{module: 'passfail', criteria: {slow: 'avg-rt>1s'}}],
    [{module: 'passfail', criteria: rules, class: 'acme.Reporter'}],
    [{module: 'passfail', criteria: [{subject: 'avg-rt', condition: '>', threshold: '1s', class: 'acme.Rule'}]}],
  ]) assert.throws(() => loadProject(source(reporting), 'load.yaml'), /module: passfail/, JSON.stringify(reporting));
});

test('a packed load project carries its criteria to inspection', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mp-criteria-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const file = join(dir, 'load.yaml'), archive = join(dir, 'load.mpj');
  await writeFile(file, source([{module: 'passfail', criteria: rules}]));
  await packJourney(file, archive, previewJourneyBundle(file).revision);
  const inspected = await inspectFrozenJourneyBundle(archive);
  assert.equal(inspected.plan.maxWorkers, 1);
});
