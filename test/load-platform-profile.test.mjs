// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {chmod,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {loadExecutors} from '../dist/executors/load.js';
import {runSchedule} from '../dist/scheduler.js';

const T='2026-12-27T10:00:00.100Z';
const point=(metric,value,tags)=>JSON.stringify({type:'Point',metric,data:{time:T,value,tags}});
const request=[point('http_req_duration',5,{name:'a',status:'200',expected_response:'true',scenario:'s'}),point('data_received',100,{})];
const iteration=[point('iteration_duration',5,{scenario:'s'})];
const thrown='time="2026-12-27T10:00:00Z" level=error msg="Uncaught (in promise) boom"';

// A stand-in for the k6 binary: answers the version probe, then writes the canned points and stderr.
async function fakeK6(t,points,stderr='') {
  const dir=await mkdtemp(join(tmpdir(),'k6-profile-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'points.json'),points.join('\n')+'\n');
  await writeFile(join(dir,'stderr.txt'),stderr);
  await writeFile(join(dir,'k6'),`#!/bin/sh
if [ "$1" = version ]; then echo "k6 v1.8.1"; exit 0; fi
for arg in "$@"; do case "$arg" in json=*) out="\${arg#json=}";; esac; done
here=$(dirname "$0")
cp "$here/points.json" "$out"
cat "$here/stderr.txt" >&2
exit 0
`);
  await chmod(join(dir,'k6'),0o755);
  await writeFile(join(dir,'script.js'),'export default function(){}');
  return dir;
}
async function runK6(t,dir,profile) {
  const before=process.env.MINIPERF_RESULT_PROFILE;
  if(profile) process.env.MINIPERF_RESULT_PROFILE=profile; else delete process.env.MINIPERF_RESULT_PROFILE;
  t.after(()=>{if(before===undefined) delete process.env.MINIPERF_RESULT_PROFILE; else process.env.MINIPERF_RESULT_PROFILE=before;});
  const events=[],ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure(){}};
  const instance=await loadExecutors.k6.create({scenario:{script:join(dir,'script.js')},projectDir:dir,artifactsDir:dir,scenarioId:'s',
    iterations:1,moduleSettings:{path:join(dir,'k6')},captureErrorBodies:false},ctx);
  await runSchedule([{modules:[instance]}],{context:ctx,checkIntervalMs:25});
  return events;
}

// feature: executors/k6
test('a k6 script without HTTP completes on its scenario iterations under the platform profile only',async t=>{
  const dir=await fakeK6(t,iteration);
  const plain=await runK6(t,dir,undefined);
  assert.equal(plain.filter(e=>e.kind==='observation').length,1);
  const platform=await runK6(t,dir,'platform');
  assert.equal(platform.filter(e=>e.kind==='observation').length,0);
});

// feature: executors/k6
test('k6 script errors after observations are a warning under the platform profile only',async t=>{
  const dir=await fakeK6(t,request,thrown);
  await assert.rejects(runK6(t,dir,undefined),/k6 script errors/);
  const events=await runK6(t,dir,'platform');
  assert.equal(events.filter(e=>e.kind==='observation').length,1);
  assert.ok(events.some(e=>e.kind==='diagnostic'&&e.severity==='warning'&&/threw an error/.test(e.message)));
  const empty=await fakeK6(t,[],thrown);
  await assert.rejects(runK6(t,empty,'platform'),/k6 completed without request observations|k6 script errors/);
});

const locust=process.env.MINIPERF_LOCUST_PATH;
const native={skip:!locust && 'requires native Locust',timeout:60000};
async function runLocust(t,script,status,profile) {
  const dir=await mkdtemp(join(tmpdir(),'locust-profile-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((req,res)=>{res.writeHead(status).end('x');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  await writeFile(join(dir,'u.py'),script);
  await writeFile(join(dir,'run.json'),JSON.stringify({settings:{'artifacts-dir':'out'},
    execution:[{executor:'locust',scenario:'s',iterations:3}],
    scenarios:{s:{'default-address':'http://127.0.0.1:'+server.address().port,script:'u.py'}}}));
  const env={PATH:process.env.PATH,HOME:dir,MINIPERF_LOCUST_PATH:locust,...(profile&&{MINIPERF_RESULT_PROFILE:profile})};
  try {
    const {stdout,stderr}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','run.json'],{cwd:dir,env,timeout:40000});
    return {code:0,output:stdout+stderr,dir};
  } catch(error) {return {code:error.code,output:error.stdout+error.stderr,dir};}
}
const failing=`from locust import HttpUser,task,constant
class U(HttpUser):
    wait_time=constant(0.05)
    @task
    def go(self):
        self.client.get('/')
`;
const crashing=`from locust import HttpUser,task,constant
class U(HttpUser):
    wait_time=constant(0.05)
    @task
    def go(self):
        raise RuntimeError('no request sent')
`;

// feature: executors/locust
test('Locust exit 1 with failed requests is a result under the platform profile only',native,async t=>{
  const plain=await runLocust(t,failing,503,undefined);
  assert.equal(plain.code,1,plain.output);
  assert.match(plain.output,/locust exited 1/);
  const platform=await runLocust(t,failing,503,'platform');
  assert.equal(platform.code,0,platform.output);
  const rows=(await readFile(join(platform.dir,'out','maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(rows.some(row=>row.label==='/'&&row.fail>0));
});

// feature: executors/locust
test('Locust exit 1 without any observation fails under the platform profile',native,async t=>{
  const result=await runLocust(t,crashing,200,'platform');
  assert.equal(result.code,1,result.output);
  assert.match(result.output,/locust exited 1|without request observations/);
});

// feature: executors/locust
test('a Locust task error after good requests is a warning under the platform profile only',native,async t=>{
  const script=crashing.replace("raise RuntimeError('no request sent')","self.client.get('/')\n        raise RuntimeError('broken task')");
  const platform=await runLocust(t,script,200,'platform');
  assert.equal(platform.code,0,platform.output);
  assert.match(platform.output,/The Locust script threw an error in at least one iteration/);
  assert.doesNotMatch((await runLocust(t,failing,503,'platform')).output,/threw an error/);
  assert.equal((await runLocust(t,script,200,undefined)).code,1);
});
