// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errorSignature, reasonPhrase } from '../dist/error-identity.js';
import { LdjsonWriter } from '../dist/ldjson.js';
import { bundledTestngClasspath } from '../dist/executors/functional/testng-source.js';
import { ResultAggregator } from '../dist/results.js';
import { readFile } from 'node:fs/promises';

test('reasonPhrase fills HTTP/2 and HTTP/3 empty reason phrases', () => {
  assert.equal(reasonPhrase('404', ''), 'Not Found');
  assert.equal(reasonPhrase(503, undefined), 'Service Unavailable');
  assert.equal(reasonPhrase('0', ''), 'Transport error');
  assert.equal(reasonPhrase('404', 'Gone Fishing'), 'Gone Fishing');
  assert.equal(reasonPhrase('200', ''), '');
  assert.equal(reasonPhrase('', ''), '');
  assert.equal(reasonPhrase('ECONNRESET', ''), '');
  assert.equal(errorSignature('404', reasonPhrase('404', '')), '404 Not Found');
});

test('error rows written without a reason phrase carry the standard phrase', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'miniperf-reason-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const writer = await LdjsonWriter.create({directory});
  const base = {timestampMs:1000999, scenarioId:'scn-abc1234567', scenarioRef:'cart', executor:'fixture', label:'get', sampleKind:'request'};
  await writer.add({...base, outcome:'failed_error_code', elapsedMs:0}, {responseCode:'404', responseMessage:''});
  await writer.flushBefore(1001000); await writer.finalize();
  const errors = (await readFile(writer.errorPath, 'utf8')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  assert.ok(errors.length);
  for (const e of errors) assert.equal(e.responseMessage ?? e.response_message, 'Not Found');
});

test('failed zero-ms samples stay counted in aggregates and KPI rows', async t => {
  const base = {timestampMs:1000999, scenarioId:'scn-abc1234567', scenarioRef:'cart', executor:'fixture', label:'get', sampleKind:'request'};
  const a = new ResultAggregator();
  const tx = {...base, sampleKind:'transaction'};
  a.add({...tx, outcome:'failed_error_code', elapsedMs:0});
  a.add({...tx, outcome:'passed', elapsedMs:0});
  const s = a.snapshot();
  assert.equal(s.count, 2);
  assert.equal(a.snapshot({outcome:'failed_error_code'}).count, 1);
  const directory = await mkdtemp(join(tmpdir(), 'miniperf-zero-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  const writer = await LdjsonWriter.create({directory});
  await writer.add({...base, outcome:'failed_error_code', elapsedMs:0}, {responseCode:'500', responseMessage:'boom'});
  await writer.flushBefore(1001000); await writer.finalize();
  const rows = (await readFile(writer.kpiPath, 'utf8')).split('\n').filter(Boolean).map(l => JSON.parse(l));
  assert.ok(rows.some(r => r.label === 'get' && r.count === 1), JSON.stringify(rows));
  assert.ok(rows.some(r => r.label === 'get' && JSON.stringify(r).includes('failed_error_code')), JSON.stringify(rows));
});

test('bundled TestNG classpath is used only when the directory exists', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-testng-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  assert.deepEqual(await bundledTestngClasspath(join(dir, 'missing')), []);
  await mkdir(join(dir, 'jars'));
  assert.deepEqual(await bundledTestngClasspath(join(dir, 'jars')), [join(dir, 'jars', '*')]);
});
