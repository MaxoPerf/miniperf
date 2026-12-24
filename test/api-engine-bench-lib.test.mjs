// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const clean=()=>Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^MINIPERF_(K6|JMETER|LOCUST|GATLING)_/.test(k)));

test('H0 the bench lib imports with no engine configured and no side effects',async()=>{
  const before=process.getActiveResourcesInfo().filter(name=>/Server|TCP/i.test(name)).length;
  const lib=await import('../scripts/api-engine-bench-lib.mjs');
  assert.deepEqual(Object.keys(lib.configured).sort(),['gatling','jmeter','k6','locust']);
  for(const name of ['baseline','measureEngine','summarize','configuredEngines'])assert.equal(typeof lib[name],'function',name);
  assert.equal(process.getActiveResourcesInfo().filter(name=>/Server|TCP/i.test(name)).length,before);
  assert.deepEqual(lib.configuredEngines(clean()),[]);
  assert.deepEqual(lib.configuredEngines({MINIPERF_K6_PATH:'/x'}),['k6']);
});

test('H0 baseline takes its profile and origin as arguments',async t=>{
  const lib=await import('../scripts/api-engine-bench-lib.mjs');
  const server=createServer((req,res)=>res.end('ok'));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const run=await lib.baseline(origin,3,{users:2});
  assert.equal(run.latencies.length,6);
  const row=lib.summarize({...run,expected:6,peakRss:1,leaked:0});
  assert.equal(row.requests,6);
  assert.ok(row.sustainedRps>0);
});

test('H0 the CLI wrapper still refuses to run with no engine configured',async()=>{
  const bad=promisify(execFile)(process.execPath,['scripts/benchmark-api-engines.mjs'],{env:clean(),timeout:20000});
  await assert.rejects(bad,error=>/No engine is configured/.test(error.stderr));
});
