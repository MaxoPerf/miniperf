// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gatlingExecutor } from '../dist/executors/classic/gatling.js';
import { evidenceStream } from '../dist/evidence-streams.js';
import { errorSignature } from '../dist/error-identity.js';

const native = process.env.MINIPERF_GATLING_PROJECT ||
  (process.env.MINIPERF_GATLING_PATH && process.env.MINIPERF_GATLING_MAVEN_REPOSITORY);

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'portable-ko-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return dir;
}

for (const steps of [false, true]) test('portable Gatling retains request-tier KO exchanges for ' +
  (steps ? 'reviewed steps' : 'generated requests'), {
  timeout:120000, skip:!native && 'Requires the offline Gatling Maven bundle',
}, async t => {
  const cwd = await workspace(t), out = join(cwd,'out');
  const hits = [];
  const server = createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    hits.push([req.url,Buffer.concat(chunks).toString()]);
    const body = JSON.stringify({item:req.url,token:'private-reply-token'});
    res.writeHead(steps ? 200 : 404,{
      'Content-Length': Buffer.byteLength(body), 'Content-Type':'application/json',
      'Set-Cookie':'session=private-cookie','X-Echo':req.url,
    });
    res.end(body);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:'+server.address().port;
  const request = {method:'POST',url:origin+'/missing',headers:{'content-type':'text/plain;charset=UTF-8'},body:'public book'};
  const query = '/query?code=private-echo';
  const scenario = steps ? {steps:[{id:'reserve',request:{...request,status:201}}]} :
    {requests:[{label:'reserve',...request},{label:'query',url:origin+query}]};
  await writeFile(join(cwd,'load.json'),JSON.stringify({
    settings:{artifactsDir:out,captureErrorBodies:true},
    execution:[{executor:'gatling',scenario:'shop',concurrency:1,iterations:1,...(!steps && {loadSource:'yaml'})}],
    scenarios:{shop:scenario},
  }));
  const result = await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','load.json'],
    {cwd,timeout:100000,signal:t.signal,env:{...process.env,TMPDIR:cwd}}).catch(error=>error);
  const output = result.stdout+result.stderr;
  assert.equal(result.code,1,output);
  assert.deepEqual(hits,[['/missing','public book'],...(!steps ? [[query,'']] : [])],output);
  const files = await readdir(out);
  const name = files.find(file=>evidenceStream(file)?.scoped);
  assert.ok(name,output);
  const data = await readFile(join(out,name),'utf8');
  const items = JSON.parse(data);
  const nativeLogs = join(out,files.find(file=>file.startsWith('gatling-')));
  const log = await readFile(join(nativeLogs,'stdout.log'),'utf8') + await readFile(join(nativeLogs,'stderr.log'),'utf8');
  assert.doesNotMatch(output+log+data,/private-echo|private-reply-token|private-cookie/);
  assert.doesNotMatch(output+log,/public book/);
  assert.ok(!(await readdir(cwd)).some(file=>file.startsWith('miniperf-gatling-')));
  const errors = (await readFile(join(out,'maxoperf-errors.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  const row = items.find(item=>item.sample_label==='reserve');
  assert.deepEqual([row.scenario_ref,row.executor,row.sample_kind,row.response.status],['shop','gatling','request',steps?200:404]);
  const error = errors.find(entry=>entry.label==='reserve');
  assert.equal(row.error_key,errorSignature(error.responseCode,error.responseMessage));
  assert.equal(row.request.body_text,'public book');
  assert.equal(row.request.body_bytes,11);
  assert.deepEqual(JSON.parse(row.response.body_text),{item:'/missing',token:'[REDACTED]'});
  assert.equal(row.response.headers['set-cookie'],'[REDACTED]');
  if (!steps) {
    const redacted = items.find(item=>item.sample_label==='query');
    assert.match(redacted.request.url,/\/query\?\[REDACTED\]$/);
    for(const side of [redacted.request,redacted.response]){
      assert.deepEqual(side.headers,{});
      assert.equal(side.body_availability,'unavailable');
      assert.equal(side.body_text,null);
    }
  }
});

test('portable capture honors opt-out and logging vetoes and excludes all CSV and correlated requests', async t => {
  const cwd = await workspace(t), url = 'http://127.0.0.1:1/books';
  const env = process.env.MINIPERF_GATLING_PROJECT;
  // Staging needs a trusted bundle path. No launcher is executed here.
  process.env.MINIPERF_GATLING_PROJECT = cwd;
  t.after(() => {
    if(env===undefined) delete process.env.MINIPERF_GATLING_PROJECT;
    else process.env.MINIPERF_GATLING_PROJECT=env;
  });
  async function prepare(scenario, captureErrorBodies = true) {
    const events = [];
    const context = {signal:t.signal,emit:event=>events.push(event)};
    const executor = await gatlingExecutor.create({
      executor:'gatling',scenarioId:'shop',scenario,concurrency:1,iterations:1,projectDir:cwd,
      artifactsDir:cwd,captureErrorBodies,...(scenario.requests && {'load-source':'yaml'}),
    },context);
    try {
      await executor.prepare(context);
      const xml = await readFile(join(executor.stagedProject,'src/test/resources/logback-test.xml'),'utf8');
      assert.doesNotMatch(xml,/ko\.jsonl|ConsoleAppender|project-logger/);
      assert.match(xml,/level="OFF"/);
      return events.map(event=>event.message);
    } finally { await executor.postProcess(context); }
  }
  assert.deepEqual(await prepare({requests:[url]},false),[]);
  await writeFile(join(cwd,'data.csv'),'item\nprivate-data\n');
  for(const scenario of [
    {requests:[url+'?item=${csv.item}'],'data-sources':['data.csv']},
    {steps:[
      {id:'list',request:{method:'GET',url,status:200,extract:{item:'$.id'}}},
      {id:'detail',request:{method:'GET',url,status:200,query:{item:'${item}'}}},
    ]},
  ]){
    const messages=await prepare(scenario);
    assert.equal(messages.length,1);
    assert.match(messages[0],/CSV or correlated/);
  }
  await writeFile(join(cwd,'logback-test.xml'),'<project-logger/>');
  assert.match((await prepare({requests:[url]}))[0],/custom JVM logging/);
});
