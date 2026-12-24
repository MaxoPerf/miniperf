// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { prepareNewmanReporter, newmanReporter, newmanExchange } from '../dist/executors/functional/newman-evidence.js';
import { readNewmanCase, caseEvents } from '../dist/executors/functional/readers.js';
import { importNewman } from '../dist/executors/import-newman.js';

const identity = {scenarioId:'api',executor:'newman'};
test('Newman binds redacted immediate-parent labels only to matching request receipts', () => {
  const started = 100;
  const row = {
    item:{name:'lookup'}, cursor:{httpRequestId:'one'}, response:{code:200,responseSize:0,responseTime:1},
    miniperfRequest:{id:'one', timestamp:101, folder:'Books token=private-key'},
  };
  const sample = readNewmanCase(row, started);
  assert.match(sample.label, /^Books .*\/lookup$/);
  assert.doesNotMatch(sample.label, /private-/);
  assert.equal(sample.bytes, 0);
  const report = () => [...importNewman(Buffer.from(JSON.stringify({run:{
    timings:{started, completed:102}, error:null, failures:[], executions:[row],
  }})), 'api')];
  assert.equal(report()[0].label,sample.label);
  row.item.name = ' ';
  assert.throws(report,/Newman/);
  row.item.name = 'lookup';
  row.miniperfRequest.id = 'two';
  assert.equal(readNewmanCase(row,started).label,'lookup');
  assert.throws(report,/Newman/);
});

test('native Newman labels, response sizes and failures survive live reads and replay with capture on and off', {
  skip: !process.env.MINIPERF_TEST_NEWMAN && 'Set MINIPERF_TEST_NEWMAN to the installed Newman executable', timeout:30000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(),'newman-folders-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const traffic = [];
  const server = createServer((req,res) => {
    traffic.push(req.url);
    if (req.url === '/closed') return req.socket.destroy();
    res.end('Books');
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = 'http://127.0.0.1:' + server.address().port;
  const get = (path, code) => ({name:'read', request:{method:'GET',url:url+path},
    ...(code && {event:[{listen:'test', script:{type:'text/javascript',exec:[code]}}]})});
  const collection = join(root,'collection.json');
  await writeFile(collection,JSON.stringify({
    info:{name:'Catalog',schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},
    item:[get('/root'),{name:'Outer',item:[
      {name:'Catalog',item:[get('/catalog',"pm.test('status', () => pm.response.to.have.status(201))")]},
      {name:'Cart',item:[get('/cart',"throw new TypeError('token=private-exception')")]},
      {name:'Orders',item:[get('/closed')]},
    ]}],
  }));
  for (const capture of [false,true]) {
    const dir = await mkdtemp(join(root,'run-'));
    await prepareNewmanReporter(dir,capture);
    const file = join(dir,'native.json');
    await assert.rejects(promisify(execFile)(process.env.MINIPERF_TEST_NEWMAN,
      ['run',collection,'--reporters','json,'+newmanReporter,'--reporter-json-export',file],
      {cwd:dir,env:{...process.env,NODE_PATH:dir},signal:t.signal}),error => error.code===1);
    const data = await readFile(file);
    const {run} = JSON.parse(data);
    assert.deepEqual(traffic.splice(0),['/root','/catalog','/cart','/closed']);
    const cases = run.executions.map(row=>readNewmanCase(row,run.timings.started));
    assert.deepEqual(cases.map(item=>item.label),['read','Catalog/read','Cart/read','Orders/read']);
    assert.deepEqual(cases.map(item=>item.status),['passed','failed','broken','broken']);
    assert.deepEqual(cases.map(item=>item.bytes),[5,5,5,undefined]);
    const live = caseEvents(cases,identity);
    assert.doesNotMatch(JSON.stringify(live),/private-/);
    const replay = [...importNewman(data,'api')];
    assert.deepEqual(replay.map(({timestampSource,evidenceAvailability,...event})=>event),live);
    const evidence = newmanExchange(run.executions[1],cases[1],identity);
    assert.equal(evidence?.sample_label,capture ? 'Catalog/read' : undefined);
    assert.equal(newmanExchange(run.executions[3],cases[3],identity),undefined);
  }
});
