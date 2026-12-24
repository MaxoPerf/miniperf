// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { apiritifCases, prepareApiritif } from '../dist/executors/functional/apiritif-iterations.js';
import { compileApiritifScenario } from '../dist/executors/functional/apiritif-expressions.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/apiritif-expressions.yml', import.meta.url));
const exec = promisify(execFile);
const pytest = process.env.MINIPERF_TEST_APIRITIF_PYTEST;
const skip = !pytest && 'requires native pytest with Apiritif';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sentinel = 'local-public-fixture-value';

test('generated Apiritif rejects unknown functions and invalid arguments before starting HTTP', () => {
  for (const [expression, error] of [['${__unknown()}',/Unsupported Apiritif function/], ['${__Random(1,x)}',/integer argument/],
    ['${__urlencode()}',/Missing argument/], ['${__base64Encode(${x})}', /nested or malformed/]]) {
    assert.throws(() => compileApiritifScenario({requests:['http://127.0.0.1/' + expression]}), error);
  }
});

test('native Apiritif evaluates expressions across overlapping users and iterations', {skip}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'apiritif-expression-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const visits = [], held = [];
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const part of req) body.push(part);
    visits.push({path:req.url, headers:req.headers, body:Buffer.concat(body).toString()});
    // A serial implementation cannot finish the first request before a second user arrives.
    if (visits.length <= 2) {
      held.push(res);
      if (held.length === 2) for (const pending of held) pending.end('ready');
    } else res.end('ready');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const before = Date.now();
  const out = join(dir,'out');
  await exec(process.execPath, [cli,'-n',fixture,'-o','settings.artifacts-dir='+out,
    '-o','settings.env.EXPR_ORIGIN='+origin,'-o','modules.apiritif.command='+pytest],
    {cwd:dir,env:{...process.env,HOME:dir,MAXOPERF_RUNTIME__EXPR_FIXTURE:sentinel},timeout:30_000}).catch(async error => { throw new Error(await readFile(join(out,'miniperf.log'),'utf8'), {cause:error}); });
  const after = Date.now();
  assert.equal(visits.length, 8);
  assert.equal(new Set(visits.map(v => v.headers['x-request'])).size, 8);
  const ids = [...new Set(visits.map(v => v.headers['x-visit']))];
  assert.equal(ids.length,4);
  for (const id of ids) {
    assert.match(id,uuid);
    const group = visits.filter(v => v.headers['x-visit'] === id);
    assert.deepEqual(group.map(v => v.path), ['/start/A+B%2FC','/end']);
    for (const v of group) {
      assert.match(v.headers['x-request'],uuid);
      assert.equal(v.headers['x-key'],sentinel);
      assert.equal(v.headers['x-region'],'west');
    }
    const body = JSON.parse(group[0].body);
    assert.equal(body.encoded, Buffer.from('one\\,two').toString('base64'));
    assert.equal(body.decoded,'sure');
    assert.ok([5,6].includes(body.integer));
    assert.match(body.letters,/^[ab]{8}$/);
    assert.equal(body.numericString,'value=2');
    assert.equal(body.text,'brace={x} \\west');
    assert.ok(Number(body.time) >= before && Number(body.time) <= after);
    assert.match(body.day,/^\d{4}-\d{2}-\d{2}$/);
    assert.equal(group[1].body,id+':west');
  }
  const rows = (await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  const counts = rows.filter(r => r.label === 'test_generated::test_requests' && r.outcome === 'passed');
  assert.equal(counts.reduce((sum,r) => sum + r.count,0),4);
  for (const file of await readdir(out,{withFileTypes:true})) {
    if (file.isFile()) assert.ok(!(await readFile(join(out,file.name))).includes(sentinel),file.name);
  }

  const negativeEnv = {...process.env, HOME:dir};
  delete negativeEnv.MAXOPERF_RUNTIME__EXPR_FIXTURE;
  await assert.rejects(exec(process.execPath, [cli,'-n',fixture,'-o','settings.artifacts-dir='+join(dir,'missing'),
    '-o','settings.env.EXPR_ORIGIN='+origin,'-o','modules.apiritif.command='+pytest],
    {cwd:dir,env:negativeEnv,timeout:30_000}), error => error.code === 1);
  assert.equal(visits.length,8);
  assert.match(await readFile(join(dir,'missing','miniperf.log'),'utf8'), /MAXOPERF_RUNTIME__EXPR_FIXTURE/);
});

test('native Apiritif reuses generated code with changed runtime values and redacts failed requests', {skip}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'apiritif-runtime-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const observed = [];
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    observed.push([req.url, Buffer.concat(body).toString()]);
    res.writeHead(observed.length === 4 ? 503 : 200);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const run = await prepareApiritif(dir, {variables:{key:'${MAXOPERF_RUNTIME__EXPR_FIXTURE}'}, requests:[
    {url:origin+'/query', body:{v:'${key}'}},
    {method:'POST',url:origin+'/${key}',body:{z:'${key}',a:'one two'}},
  ]}, 1, 1);
  for (const [index, value] of ['first-test-value','second-test-value'].entries()) {
    await exec(pytest,[run.script,'-q','--rootdir='+dir],{cwd:dir,env:{...process.env,MAXOPERF_RUNTIME__EXPR_FIXTURE:value},timeout:15_000});
    const cases = await apiritifCases(run.report, 1);
    assert.equal(cases[0].status,index ? 'failed' : 'passed');
    assert.deepEqual(observed.slice(index * 2),[['/query?v='+value,''],['/'+value,'z='+value+'&a=one+two']]);
    for (const file of [run.report,run.script,join(dir,'journey.py')]) assert.ok(!(await readFile(file)).includes(value));
  }
});
