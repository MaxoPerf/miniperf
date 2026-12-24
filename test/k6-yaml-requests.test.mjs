// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';

const exec = promisify(execFile);
const cli = resolve('dist/cli.js');
const payload = '{"sku":"blue","quantity":2}';

async function fixture(t,grouped=false) {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-k6-requests-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const env = {...process.env,HOME:dir};
  for (const key of Object.keys(env)) if (key.startsWith('K6_')) delete env[key];
  const received = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push({url:req.url, method:req.method, body, scenario:req.headers['x-scenario'],
      scope:req.headersDistinct['x-scope']});
    res.end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const checkout = {
    'default-address':'http://127.0.0.1:'+server.address().port,
    headers:{'X-Scenario':'checkout', 'X-Scope':'shared'},
    requests:[
      {label:'Browse', url:'/catalog'},
      {label:'Order', url:'/order', method:'POST', headers:{'x-scope':'order'}, body:payload},
    ],
  };
  if(grouped){
    const [first,second]=checkout.requests;
    checkout.requests=[{transaction:'Shop',do:[first,{transaction:'Cart',do:[second]}]}];
  }
  async function run(name, load, settings={}) {
    const out = join(dir, name);
    const scenario={...checkout};
    if (load.loadSource) {
      scenario.defaultAddress=scenario['default-address'];
      delete scenario['default-address'];
    }
    await writeFile(join(dir,'run.yaml'), stringify({
      settings:{'artifacts-dir':out},
      modules:{k6:{'downloads-disabled':true, ...settings}},
      execution:{executor:'k6', scenario:'checkout', iterations:2, ...load},
      scenarios:{checkout:scenario},
    }));
    await exec(process.execPath, [cli,'-n','run.yaml'], {cwd:dir, env, signal:t.signal});
    return out;
  }
  return {received, run};
}

// In implicit mode k6 requires at least as many shared iterations as VUs.
for (const [name, load, total] of [
  ['camelCase YAML', {loadSource:'yaml', concurrency:3}, 6],
  ['explicit YAML', {'load-source':'yaml', concurrency:3}, 6],
  ['nested transactions', {loadSource:'yaml', concurrency:2}, 4],
  ['implicit global', {concurrency:2}, 2],
]) {
  test('generated k6 requests honor the '+name+' iteration budget and header scope', {
    skip:!process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to real k6', timeout:30000,
  }, async t => {
    const {received,run} = await fixture(t,name==='nested transactions');
    const out = await run('results', load, {path:process.env.MINIPERF_K6_PATH});
    assert.equal(received.length, total*2);
    const rows = (await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    for (const [label,url,method,body,scope] of [
      ['Browse','/catalog','GET','','shared'],
      ['Order','/order','POST',payload,'order'],
    ]) {
      assert.deepEqual(received.filter(r=>r.url===url),
        Array(total).fill({url,method,body,scenario:'checkout',scope:[scope]}));
      assert.equal(rows.filter(row=>row.label===label && row.outcome==='passed')
        .reduce((n,row)=>n+row.count,0), total, label);
    }
    const saved = await exec(process.execPath, [cli,'inspect',out], {cwd:out,signal:t.signal});
    assert.equal(JSON.parse(saved.stdout).summary.count, total*2);
  });
}

test('generated k6 rejects conflicting flags and unsafe iteration totals before launch', {timeout:30000}, async t=>{
  const {received,run} = await fixture(t);
  const load = {'load-source':'yaml', concurrency:3};
  // Keep the overflow case inert even if the validation regresses.
  const path = resolve('missing-k6-binary');
  for (const [name, settings, execution, reason] of [
    ['override', {cmdline:'--env PRIVATE=private-flag-value --iterations=4'}, load, /Remove native load flags.*load-source: yaml/],
    ['overflow', {}, {...load,iterations:Number.MAX_SAFE_INTEGER}, /safe integer/],
    ['script', {}, {...load,'load-source':'script'}, /require load-source: yaml/],
    ['config', {cmdline:'--config private-flag-value'}, load, /Remove native load flags.*load-source: yaml/],
    ['environment', {}, {...load,env:{K6_ITERATIONS:'4'}}, /Remove K6_ITERATIONS/],
  ]) {
    await assert.rejects(run(name,execution,{path,...settings}), error=>{
      assert.equal(error.code,1);
      assert.match(error.stdout,reason);
      assert.doesNotMatch(error.stdout+error.stderr,/private-flag-value/);
      return true;
    });
  }
  assert.deepEqual(received,[]);
});
