// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { parseGatlingBinary } from '../dist/executors/classic/gatling-log.js';

const run = promisify(execFile);
const cli = resolve('dist/cli.js');
const bundle = process.env.MINIPERF_GATLING_PROJECT;
const live = {skip: bundle ? false : 'requires the offline Gatling Maven bundle', timeout: 100_000};

async function execute(t, execution, scenario, criteria = [], handler) {
  const root = await mkdtemp(join(tmpdir(), 'gatling-yaml-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const temp = join(root, 'private');
  const artifacts = join(root, 'artifacts');
  await mkdir(temp);
  const marker = 'This user project is not the generated Maven project.\n';
  await writeFile(join(root, 'pom.xml'), marker);
  let staging;
  const server = createServer((req, res) => {
    if (!staging) {
      const [dir] = readdirSync(temp).filter(name => name.startsWith('miniperf-gatling-'));
      staging = dir ? {
        directory:statSync(join(temp,dir)).mode & 0o777,
        source:statSync(join(temp,dir,'src/test/java/MiniperfSimulation.java')).mode & 0o777,
      } : {};
    }
    if (handler) handler(req, res);
    else res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const address = 'http://127.0.0.1:' + server.address().port;
  await writeFile(join(root, 'scenario.yml'), stringify({
    settings: {'artifacts-dir': artifacts},
    modules: {gatling: {path: bundle ? join(bundle, 'mvnw') : 'missing-gatling-launcher'}},
    execution: [{executor:'gatling', scenario:'journey', ...execution}],
    scenarios: {journey: {'default-address':address, ...(typeof scenario === 'function' ? scenario(address) : scenario)}},
    reporting: criteria.length ? [{module:'passfail', criteria}] : [],
  }));
  let code = 0, output = '';
  try {
    const result = await run(process.execPath, [cli, '-n', 'scenario.yml'], {cwd:root, env:{...process.env, TMPDIR:temp}, timeout:80_000});
    output = result.stdout + result.stderr;
  } catch (error) {
    code = error.code;
    output = String(error.stdout) + String(error.stderr);
  }
  if (staging && process.platform !== 'win32') assert.deepEqual(staging,{directory:0o700,source:0o600});
  assert.equal(await readFile(join(root,'pom.xml'),'utf8'), marker);
  assert.ok(!(await readdir(root)).includes('src'));
  assert.ok(!(await readdir(root)).includes('target'));
  assert.ok(!(await readdir(temp)).some(name => name.startsWith('miniperf-gatling-')));
  if (code !== 0 && code !== 3) {
    for (const dir of await readdir(artifacts).catch(() => [])) {
      if (dir.startsWith('gatling-')) {
        for (const log of ['stdout.log','stderr.log']) {
          output += (await readFile(join(artifacts, dir, log), 'utf8').catch(()=> '')).slice(-2000);
        }
      }
    }
  }
  return {code, output, artifacts};
}

const literal = '"Quoted" \\u0022 \n next line 🐢';
test('generated Gatling CLI executes ordered HTTP, measured transactions and a failing threshold', live, async t => {
  const seen = [];
  const label = 'catalog "quote" \\u0022';
  const {code, output, artifacts} = await execute(t, {concurrency:2, iterations:2}, {
    headers:{'X-fixture':'common'}, 'store-cache':false,
    requests:[
      {url:'/catalog', label, assert:[{contains:['ready'], regexp:false}]},
      {url:'/submit', method:'POST', label:'submit', body:literal, headers:{'x-Fixture':'custom'},
        assert:[{subject:'http-code', contains:201}]},
      {url:'/absent', label:'absent', assert:[{contains:'missing-text'}]},
      {url:'/unavailable', label:'unavailable'},
      {url:'/wrong-code', label:'wrong-code', assert:[{subject:'http-code',contains:201}]},
    ],
  }, ['fail>25%, continue as failed'], async (req, res) => {
    const body=[]; for await (const chunk of req) body.push(chunk);
    seen.push([req.method,req.url,req.headers['x-fixture'],Buffer.concat(body).toString()]);
    res.writeHead(req.url === '/submit' ? 201 : req.url === '/unavailable' ? 503 : 200);
    res.end('ready');
  });
  assert.equal(code, 3, output);
  for (const expected of [['GET','/catalog','common',''],['POST','/submit','custom',literal],['GET','/absent','common',''],['GET','/unavailable','common',''],['GET','/wrong-code','common','']]) {
    assert.equal(seen.filter(hit=>JSON.stringify(hit)===JSON.stringify(expected)).length, 4);
  }
  assert.equal(seen.length,20);
  const rows=(await readFile(join(artifacts,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  const byLabel = name => rows.filter(row=>row.sample_kind==='transaction' && row.label===name && row.outcome==='all');
  for(const name of [label,'submit','absent','unavailable','wrong-code','COMBINED']) {
    assert.equal(byLabel(name).reduce((sum,row)=>sum+row.count,0),name==='COMBINED'?20:4);
    assert.ok(byLabel(name).every(row=>row.min_rt_ms>=0 && Object.keys(row.rt_hist).length));
  }
  assert.equal(byLabel('absent').reduce((n,row)=>n+row.fail,0),4);
  const reportDir=(await readdir(artifacts)).find(name=>name.startsWith('gatling-'));
  const simulation=(await readdir(join(artifacts,reportDir,'results'),{withFileTypes:true})).find(entry=>entry.isDirectory()).name;
  const native=parseGatlingBinary(await readFile(join(artifacts,reportDir,'results',simulation,'simulation.log')));
  assert.equal(native.length,20);
  const errors = (await readFile(join(artifacts,'maxoperf-errors.ldjson'),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  const grouped = errors.filter(row=>row.label!=='COMBINED');
  for (const [label, type, status] of [['absent','assertion',''],['unavailable','error','503'],['wrong-code','assertion','200']]) {
    const expectedErrors = grouped.filter(row=>row.label===label && row.errorType===type && row.responseCode===status);
    assert.equal(expectedErrors.reduce((sum,row)=>sum+row.sample_count,0),4,JSON.stringify(grouped));
    const outcome = type === 'assertion' ? 'failed_assertion' : 'failed_error_code';
    assert.equal(rows.filter(row=>row.label===label && row.outcome===outcome).reduce((sum,row)=>sum+row.count,0),4);
  }
});

test('generated Gatling CLI caps timed repeats at the requested load duration', live, async t => {
  const times=[];
  const {code,output,artifacts}=await execute(t, {concurrency:1,'ramp-up':'1s','hold-for':'2s',throughput:{local:4.75}}, {
    requests:['/paced'], 'think-time':'20ms',
  }, ['fail>0%, continue as failed'], (req,res)=>{times.push(Date.now());res.end('ready');});
  assert.equal(code,0,output);
  assert.ok(times.length>=2, `only ${times.length} requests`);
  assert.ok(times.at(-1)-times[0]>=1000);
  const rows=(await readFile(join(artifacts,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  const count=rows.filter(r=>r.sample_kind==='transaction'&&r.label==='/paced'&&r.outcome==='all').reduce((sum,r)=>sum+r.count,0);
  // A hard duration cutoff can leave the in-flight response unfinished.
  assert.ok(count>0 && count<=times.length && times.length-count<=1);
});

test('default Gatling load sends form and JSON bodies, honors redirects and applies shared timer expressions', live, async t => {
  const seen=[];
  const {code, output}=await execute(t, {}, address => ({
    'default-address':address+'/shop', 'follow-redirects':true, timeout:'3s', 'think-time':'uniform(1599.5MS, 90s)',
    requests:[
      {method:'POST', url:'form', body:{term:'ink & pen', count:2}},
      {method:'POST', url:'/json', 'think-time':'gaussian(2100ms, 90s)', body:{catalog:['pen',2]}, headers:{'Content-Type':'application/json'},
        assert:[{contains:'read.',regexp:true},{contains:'absent',not:true}]},
      {url:'redirect', 'follow-redirects':false, 'think-time':'poisson(1ms, 90s)', assert:[{subject:'http-code',contains:302}]},
      {url:'after', 'think-time':0},
    ],
  }), ['fail>0%, continue as failed'], async (req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    seen.push({url:req.url,body:Buffer.concat(chunks).toString(),time:performance.now()});
    if(req.url.endsWith('redirect'))res.writeHead(302,{Location:'/unexpected'});
    res.end('ready');
  });
  assert.equal(code,0,output);
  assert.deepEqual(seen.map(hit=>hit.url),['/shop/form','/shop/json','/shop/redirect','/shop/after']);
  const gaps = seen.slice(1).map((current,i)=>current.time-seen[i].time);
  assert.ok(gaps[0]>=900 && gaps[1]>=1900 && gaps.every(ms=>ms<15000),JSON.stringify(gaps));
  assert.deepEqual(Object.fromEntries(new URLSearchParams(seen[0].body)),{term:'ink & pen',count:'2'});
  assert.deepEqual(JSON.parse(seen[1].body),{catalog:['pen',2]});
});

test('generated Gatling rejects unimplemented scenario inputs before any request', async t => {
  let hits=0;
  const {code,output}=await execute(t, {}, {requests:[{url:'/never','extract-jsonpath':{x:'$.x'}}]}, [],
    (req,res)=>{hits++;res.end();});
  assert.notEqual(code,0);
  assert.match(output,/Unsupported.*extract-jsonpath/i);
  assert.equal(hits,0);
});
