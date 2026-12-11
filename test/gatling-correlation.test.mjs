import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { expected, journey, witness } from './fixtures/gatling-grammar.mjs';

const cli = resolve('dist/cli.js');
const run = promisify(execFile);
const bundle = process.env.MINIPERF_GATLING_PROJECT;
const live = {skip:bundle ? false : 'requires the offline Gatling Maven bundle', timeout:120_000};

async function execute(t, scenarios, iterations = 1) {
  const cwd = await mkdtemp(join(tmpdir(),'gatling-correlation-'));
  t.after(() => rm(cwd,{recursive:true,force:true}));
  const artifacts = join(cwd,'artifacts');
  const config = {
    settings:{'artifacts-dir':artifacts}, modules:{gatling:{path:bundle ? join(bundle,'mvnw') : 'missing-mvn'}},
    execution:[{executor:'gatling',scenario:'journey',iterations}], scenarios,
    reporting:[{module:'passfail',criteria:['fail>0%, continue as failed']}],
  };
  await writeFile(join(cwd,'scenario.yml'),stringify(config));
  try {
    await run(process.execPath,[cli,'-n','scenario.yml'],{cwd,timeout:100_000});
    return {code:0, artifacts};
  } catch (error) {
    let output = error.stdout + error.stderr;
    const nativeDir = (await readdir(artifacts)).find(name => name.startsWith('gatling-'));
    if (nativeDir) for (const name of ['stdout.log','stderr.log']) {
      output += await readFile(join(artifacts,nativeDir,name),'utf8').catch(()=> '');
    }
    return {code:error.code, output, artifacts};
  }
}

async function records(artifacts, file) {
  return (await readFile(join(artifacts,file),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
}

test('generated Gatling correlates four response formats across nested includes and iterations', live, async t => {
  const server = await witness();
  t.after(server.close);
  const {code, output, artifacts} = await execute(t,journey(server.address),2);
  assert.equal(code,0,output);
  assert.deepEqual(server.seen,expected);
  const kpis = await records(artifacts,'maxoperf-kpis.ldjson');
  for (const label of ['ticket','pin','xml','html','receipt','COMBINED']) {
    const rows = kpis.filter(row => row.sample_kind === 'transaction' && row.outcome === 'all' && row.label === label);
    assert.equal(rows.reduce((n,row) => n + row.count,0),label === 'COMBINED' ? 10 : 2);
    assert.equal(rows.reduce((n,row) => n + row.fail,0),0);
  }
});

test('generated Gatling records a mandatory extractor miss and continues the independent request', live, async t => {
  const server = await witness();
  t.after(server.close);
  const {code,output,artifacts} = await execute(t,{journey:{'default-address':server.address,requests:[
    {url:'/root/ticket',label:'unmatched','extract-regexp':{id:{regexp:'absent=(.+)',default:''}}},
    {url:'/dependent/${id}',label:'dependent'},
    {url:'/independent',label:'independent'},
  ]}});
  assert.equal(code,3,output);
  assert.deepEqual(server.seen.map(hit=>hit[1]),['/root/ticket','/independent']);
  const errors = await records(artifacts,'maxoperf-errors.ldjson');
  assert.equal(errors.filter(row=>row.label === 'unmatched' && row.errorType === 'assertion').reduce((n,row)=>n+row.sample_count,0),1);
});

test('generated Gatling retrieves embedded images with an empty filter and ignores filters when retrieval is disabled', live, async t => {
  for (const [retrieve,filter,paths] of [[true,'',['/page','/pencil.png']],[false,'.*pencil.*',['/page']]]) {
    const server = await witness();
    t.after(server.close);
    const {code, output, artifacts} = await execute(t,{journey:{'default-address':server.address,
      'retrieve-resources':retrieve,'retrieve-resources-regex':filter, headers:{'X-Client':'shop'},
      requests:[{url:'/page',label:'catalog page'}]}});
    assert.equal(code,0,output);
    assert.deepEqual(server.seen.map(hit=>[hit[1],hit[2]]),paths.map(path=>[path,'shop']));
    const rows = await records(artifacts,'maxoperf-kpis.ldjson');
    assert.equal(rows.filter(row=>row.sample_kind==='transaction' && row.outcome==='all' && row.label==='COMBINED').reduce((n,row)=>n+row.count,0),paths.length);
  }
});

test('generated Gatling substitutes captured JSON fields and checks numeric body text and literal status', live, async t => {
  const server = await witness();
  t.after(server.close);
  const post = label => ({url:'/checkout/' + label,label,method:'POST',headers:{'Content-Type':'application/json'},
    body:{ticket:'${ticket}',items:['${ticket}',2]}, assert:[
      {subject:'http-code',regexp:true,contains:label === 'wrong-code' ? 202 : 201},
      {subject:'body',contains:label === 'wrong-body' ? 999 : 123},
    ]});
  const result = await execute(t,{journey:{'default-address':server.address,requests:[
    {url:'/root/ticket', 'extract-jsonpath':{ticket:{jsonpath:'order.id',default:'missing'}}},
    post('good'), post('wrong-code'), post('wrong-body'),
  ]}});
  assert.equal(result.code,3,result.output);
  assert.deepEqual(server.seen.map(hit=>hit[1]),['/root/ticket','/checkout/good','/checkout/wrong-code','/checkout/wrong-body']);
  for (const hit of server.seen.slice(1)) assert.deepEqual(JSON.parse(hit[4]),{ticket:'ticket1',items:['ticket1',2]});
  const kpis = await records(result.artifacts,'maxoperf-kpis.ldjson');
  for (const label of ['good','wrong-code','wrong-body']) {
    const rows = kpis.filter(row=>row.sample_kind==='transaction' && row.outcome==='all' && row.label===label);
    assert.equal(rows.reduce((n,row)=>n+row.count,0),1);
    assert.equal(rows.reduce((n,row)=>n+row.fail,0),Number(label!=='good'));
  }
  const errors = await records(result.artifacts,'maxoperf-errors.ldjson');
  assert.ok(errors.some(row=>row.label==='wrong-code' && row.errorType==='assertion' && row.responseCode==='201'));
  assert.ok(errors.some(row=>row.label==='wrong-body' && row.errorType==='assertion'));
});

test('generated Gatling reports unknown and recursive includes and unsupported controllers and header checks', async t => {
  const server = await witness();
  t.after(server.close);
  for (const [requests, includes, message] of [
    [[{'include-scenario':'missing'}],{},/Unknown Gatling include-scenario: missing/],
    [[{'include-scenario':'other'}],{other:{requests:[{'include-scenario':'other'}]}},/Recursive Gatling include-scenario: other -> other/],
    [[{loop:2, do:['/never']}],{},/Unsupported generated request fields: loop, do/],
    [[{url:'/never',assert:[{contains:'body'},{subject:'headers',contains:'X-Test'}]}],{},/Unsupported Gatling header assertion/],
  ]) {
    const result = await execute(t,{journey:{'default-address':server.address,requests},...includes});
    assert.notEqual(result.code,0);
    assert.match(result.output,message);
  }
  const filter = await execute(t,{journey:{'default-address':server.address,'retrieve-resources':true,
    'retrieve-resources-regex':'.*pencil.*', requests:['/page']}});
  assert.notEqual(filter.code,0);
  assert.match(filter.output,/Unsupported Gatling retrieve-resources-regex.*BlackList and WhiteList/);
  assert.deepEqual(server.seen,[]);
});
