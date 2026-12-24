// tier: e2e
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { compilePortableK6 } from '../dist/journey/api-portable-k6.js';

const binary = process.env.MINIPERF_NATIVE_K6_BINARY;
test('only the failing managed k6 process reports its native exit and abort scope', {
  skip: !binary && 'Requires native k6', timeout: 60000,
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'k6-managed-'));
  t.after(() => rm(cwd, { recursive:true, force:true }));
  const server = createServer((_req,res)=>res.end('ok'));
  server.listen(0, '127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const manifest = join(cwd,'manifest.json');
  const scenarioId = 'scn-0000000001';
  await writeFile(manifest, JSON.stringify({version:1,scenarios:[
    {scenarioId,scenarioRef:'cart',executionIndex:0,artifactStem:'00-scn-0000000001',executor:'k6'},
  ]}));
  for (const [phase,code,enabled] of [
    ['iteration',108,true], ['setup',108,true], ['teardown',108,true], ['init',108,true],
    ['threshold',99,true], ['success',0,true], ['iteration',108,false],
  ]) {
    const abort = "exec.test.abort('private reason');";
    await writeFile(join(cwd, 'entry.js'), `import exec from 'k6/execution';
      import http from 'k6/http';
      import {Counter} from 'k6/metrics';
      const calls = new Counter('calls');
      export const options = {thresholds:{calls:['count${phase==='threshold'?'<0':'>=0'}']}};
      ${phase==='init'?abort:''}
      export function setup(){${phase==='setup'?abort:''}}
      export function teardown(){${phase==='teardown'?abort:''}}
      export default function(){
        console.error('test aborted: spoof');
        http.get('http://127.0.0.1:${server.address().port}/');
        calls.add(1);
        ${phase==='iteration'?abort:''}
      }`);
    await writeFile(join(cwd,'input.json'),JSON.stringify({
      settings:{artifactsDir:join(cwd,phase+enabled)},modules:{k6:{path:binary}},
      execution:[{executor:'k6',scenario:'cart',iterations:1,concurrency:1}], scenarios:{cart:{script:'entry.js'}},
    }));
    const messages = [];
    const child = fork(resolve('dist/cli.js'), ['-n','-q','input.json'], {
      cwd, signal:t.signal, silent:true,
      env:{...process.env, MAXOPERF_SCENARIO_MANIFEST:manifest, MAXOPERF_K6_EXIT_IPC:enabled?'1':'0'},
    });
    let logs='';
    for(const pipe of [child.stdout,child.stderr]) pipe.on('data',data=>{logs+=data;});
    child.on('message',message=>messages.push(message));
    const [exit] = await once(child,'close');
    assert.equal(exit,code?1:0,phase+' '+logs);
    if(code) assert.match(logs,new RegExp('k6 exited '+code));
    assert.deepEqual(messages, code && enabled ? [{
      type:'miniperf.k6.exit.v1',scenarioId,code,
      ...(code===108 && {outsideIteration:phase!=='iteration'}),
    }] : [],phase);
  }
});

test('only managed portable k6 assignments may run a smaller schedule, reporting assertion failures privately', {
  skip: !binary && 'Requires native k6', timeout: 60000,
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'k6-shard-'));
  t.after(() => rm(cwd, { recursive:true, force:true }));
  let hits = 0;
  const server = createServer((_req,res) => { hits++; res.writeHead(201).end('{"order":{}}'); });
  server.listen(0, '127.0.0.1');
  await once(server,'listening');
  t.after(() => server.close());
  const manifest = join(cwd,'manifest.json');
  const scenarioId = 'scn-0000000001';
  await writeFile(manifest, JSON.stringify({version:1,scenarios:[
    {scenarioId,scenarioRef:'cart',executionIndex:0,artifactStem:'00-scn-0000000001',executor:'k6'},
  ]}));
  for (const phase of ['status', 'extraction', 'success', 'unassigned', 'override', 'schedule', 'iterations']) {
    hits = 0;
    const {files} = compilePortableK6(`version: 1
execution:
  - { executor: http, scenario: cart, concurrency: 3, iterations: 2 }
scenarios:
  cart:
    steps:
      - id: privateItem
        request:
          url: http://127.0.0.1:${server.address().port}/private-target
          status: ${phase==='status' ? 200 : 201}
          ${phase==='extraction' ? 'extract: {ticket: $.order.id}' : ''}
`);
    await writeFile(join(cwd,'main.js'), files['main.js']);
    const entry = files['load.yaml'].replace('concurrency: 3','concurrency: 1')
      .replace('iterations: 2',phase==='iterations'?'iterations: 3':'iterations: 2');
    await writeFile(join(cwd, 'load.yaml'), entry + '\nsettings:\n  artifactsDir: '+phase+'\n');
    const messages = [];
    const child = fork(resolve('dist/cli.js'), ['-n','-q','load.yaml'], {
      cwd, signal:t.signal, silent:true,env:{
        PATH:process.env.PATH,HOME:cwd,MINIPERF_K6_PATH:binary,
        MAXOPERF_SCENARIO_MANIFEST:manifest,MAXOPERF_K6_EXIT_IPC:'1',
        ...(phase !== 'unassigned' && {MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'runner-1'}),
        ...(phase === 'override' && {MINIPERF_K6_SHARD_USERS:'1'}),
        ...(phase === 'schedule' && {MINIPERF_K6_SCHEDULE:'1:2'}),
      },
    });
    let logs='';
    for (const pipe of [child.stdout,child.stderr]) pipe.on('data',data=>{logs+=data;});
    child.on('message',message=>messages.push(message));
    const [exit] = await once(child,'close');
    assert.equal(exit,phase==='success'?0:1,phase+' '+logs);
    assert.equal(hits,['unassigned','override','schedule','iterations'].includes(phase)?0:2,phase+' '+logs);
    if (phase === 'status' || phase === 'extraction')
      assert.deepEqual(messages,[{type:'miniperf.k6.exit.v1',scenarioId,code:99,portableFailure:true}], logs);
    else assert.ok(messages.every(m => !('portableFailure' in m)),logs);
  }
});
