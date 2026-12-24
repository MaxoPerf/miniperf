// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ResultAggregator } from '../dist/results.js';
import { createFinalStats } from '../dist/services/final-stats.js';

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'final-stats-tiers-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return dir;
}

function sample(sampleKind, label, elapsedMs, outcome = 'passed') {
  return {timestampMs:1000, scenarioId:'scn-0000000001', executor:'fixture', sampleKind, label, elapsedMs, outcome};
}

async function report(results, projectDir, spec = {}) {
  const lines = [];
  await createFinalStats(spec, {results, projectDir, output:line => lines.push(line)}).flush({});
  return lines.join('\n');
}

test('final stats use one request population for counts, timings, failures and label exports', async t => {
  const dir = await temporary(t);
  const results = new ResultAggregator();
  results.add(sample('step', 'parent', 900));
  results.add(sample('request', 'cart', 100));
  results.add(sample('request', 'cart', 300, 'failed_error_code'));
  const log = await report(results, dir, {'dump-csv':'summary.csv','dump-xml':'summary.xml'});
  assert.match(log, /Samples count: 2, 50\.00% failures \(request tier\)/);
  assert.match(log, /Average response time: 0\.200s/);
  assert.match(log, /cart \| FAIL \| 50\.00%/);
  const csv = await readFile(join(dir,'summary.csv'),'utf8');
  assert.match(csv, /^,2,1,1,0\.20000,/m);
  assert.match(csv, /^cart,2,1,1,0\.20000,/m);
  const xml = await readFile(join(dir,'summary.xml'),'utf8');
  assert.match(xml, /<Group label="cart"><throughput value="2">/);
  assert.doesNotMatch(log + csv + xml, /parent/);
});

// integration feature: stepActions/transaction
test('transaction summaries take priority even when ramp exclusion removes all transactions', async () => {
  const results = new ResultAggregator();
  results.add(sample('transaction', 'checkout', 500));
  results.add(sample('request', 'cart', 200, 'failed_error_code'));
  const log = await report(results);
  assert.match(log, /Samples count: 1, 0\.00% failures/);
  assert.doesNotMatch(log, /cart|request tier/);
  results.rampDurationMs = 1000;
  assert.doesNotMatch(await report(results), /Samples count:|cart/);
});

test('step-only and empty result sets are distinct', async () => {
  const results = new ResultAggregator();
  assert.equal(await report(results), 'No samples recorded');
  results.add(sample('step', 'click', 50));
  assert.match(await report(results), /Samples count: 1, 0\.00% failures \(step tier\)/);
});

test('Vegeta shop run reports both requests without claiming no samples', {
  skip:!process.env.MINIPERF_VEGETA_PATH, timeout:20000,
}, async t => {
  const dir = await temporary(t);
  const hits = [];
  const server = createServer((request,response) => {
    hits.push(request.url);
    response.end('ok');
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await writeFile(join(dir,'shop.yaml'), `modules:
  install-checker:
    include: [vegeta]
  vegeta:
    cacheDir: .tools
execution:
  - executor: vegeta
    scenario: shop
    throughput: 1
    holdFor: 2s
scenarios:
  shop:
    requests:
      - http://127.0.0.1:${server.address().port}/?item=atlas
`);
  const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const {stdout,stderr} = await promisify(execFile)(process.execPath, [
    cli, 'shop.yaml', '-o', 'modules.vegeta.downloadsDisabled=true',
  ], {cwd:dir, env:{...process.env,HOME:dir,USERPROFILE:dir}, signal:t.signal});
  assert.deepEqual(hits,['/?item=atlas','/?item=atlas']);
  assert.match(stdout + stderr, /Completed · 2 samples/);
  assert.doesNotMatch(stdout + stderr, /No samples recorded/);
  assert.match(stdout + stderr, /Samples count: 2, 0\.00% failures \(request tier\)/);
});
