// tier: e2e
import test from 'node:test';
import {importDotnet} from '../dist/executors/import-dotnet.js';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { dotnetSchedule } from '../dist/executors/functional/dotnet-schedule.js';
import { copyFile,mkdtemp,mkdir,readFile,readdir,rm,stat,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { promisify } from 'node:util';
const exec=promisify(execFile), cli=resolve('dist/cli.js'), dotnet=process.env.MINIPERF_TEST_DOTNET;
const native={timeout:240000,skip:!dotnet && 'Set MINIPERF_TEST_DOTNET to run the .NET assembly fixture'};

for (const framework of ['nunit','xunit']) test('native scheduled '+framework+' keeps one assembly, measured case outcomes, ramp and stop',native,async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dotnet-load-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  for (const file of ['Fixture.csproj','packages.lock.json']) {
    await copyFile(resolve('test/fixtures/dotnet-load',framework,file),join(dir,file));
  }
  const attr=framework==='nunit'?'Test':'Fact';
  await writeFile(join(dir,'Fixture.cs'),`using System; using System.Net.Http; using System.Threading; using ${framework==='nunit'?'NUnit.Framework':'Xunit'};
public class Fixture {
  static int count; static HttpClient http = new HttpClient();
  ${framework==='nunit'?'[Property("Team", "checkout"), Property("Team", "payments"), Property("password", "private-witness-975")]':''}
  [${attr}] public void Witness() { using var stdout = new System.IO.StreamWriter(Console.OpenStandardOutput()); stdout.Write("DONE 1 1"); stdout.Flush(); var n=Interlocked.Increment(ref count); http.GetStringAsync(Environment.GetEnvironmentVariable("DOTNET_WITNESS") + "?seq=" + n + "&pid=" + Environment.ProcessId + "&retry=" + Environment.GetEnvironmentVariable("CopyRetryCount")).GetAwaiter().GetResult(); }
  [${attr}] public void Failure() { ${framework==='nunit'?'Assert.That(1,Is.EqualTo(2));':'Assert.Equal(2,1);'} }
  [${framework==='nunit'?'Test, Ignore("intentional")':'Fact(Skip="intentional")'}] public void Skips() {}
}`);
  const env={...process.env,DOTNET_NOLOGO:'1',DOTNET_CLI_TELEMETRY_OPTOUT:'1'};
  await exec(dotnet,['build','Fixture.csproj','--disable-build-servers','-p:NuGetAudit=false','-p:RestoreLockedMode=true'],{cwd:dir,env,signal:t.signal});
  const dll=join(dir,'bin/Debug/net8.0/Fixture.dll');
  let hits=[], waiting=[], barrier=false, active=0, peak=0;
  const server=createServer((req,res)=>{
    const query=new URL(req.url,'http://localhost').searchParams;
    hits.push({seq:Number(query.get('seq')),pid:Number(query.get('pid')),retry:query.get('retry'),at:Date.now()});
    peak=Math.max(peak,++active);
    res.on('close',()=>active--);
    if(barrier && hits.length<=2) {
      waiting.push(res);
      if(waiting.length===2) for(const response of waiting.splice(0)) response.end('ok');
    } else setTimeout(()=>res.end('ok'),160);
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  env.DOTNET_WITNESS='http://127.0.0.1:'+server.address().port+'/run';
  const receipts=[];
  async function run(name,settings,criterion) {
    hits=[];peak=0;barrier=name==='ramp';const out=join(dir,name);
    const config={settings:{'artifacts-dir':out,'check-interval':'100ms'},modules:{[framework]:{command:dotnet}},
      execution:[{executor:framework,scenario:'suite',...settings}],scenarios:{suite:{script:dll}},
      reporting:criterion?[{module:'passfail',criteria:[criterion]}]:[]};
    await writeFile(join(dir,'config.json'),JSON.stringify(config));
    let exit=0,logs='';
    try {await exec(process.execPath,[cli,'-n','config.json'],{cwd:dir,env,signal:t.signal,timeout:65000});}
    catch(e){exit=e.code;logs=e.stdout+e.stderr;}
    assert.equal(exit,criterion ? 3 : 0,logs);
    const nativeDir=join(out,(await readdir(out)).find(n=>n.startsWith(framework+'-')));
    const file=join(nativeDir,'case-events.ndjson');
    const rows=(await readFile(file,'utf8')).trim().split('\n').map(JSON.parse);
    const counts=Object.fromEntries(['passed','failed','skipped'].map(s=>[s,rows.filter(r=>r.status===s).length]));
    const stats=JSON.parse((await exec(process.execPath,[cli,'inspect',out])).stdout).summary;
    assert.equal(stats.count,counts.passed+counts.failed);assert.equal(stats.outcomes.failed_assertion,counts.failed);
    assert.ok(rows.every(r=>Number.isSafeInteger(r.timestampMs)&&r.timestampMs>0));
    assert.ok(rows.filter(r=>r.status==='failed').every(r=>r.failureKind==='assertion' && r.message));
    assert.ok(rows.every(r=>framework==='xunit'?r.startTimeMs===null:r.startTimeMs>0));
    assert.equal(new Set(hits.map(h=>h.pid)).size,1);
    assert.deepEqual([...new Set(hits.map(h=>h.retry))],['100']);
    assert.deepEqual(hits.map(h=>h.seq).sort((a,b)=>a-b),Array.from({length:hits.length},(_,i)=>i+1));
    receipts.push({name,exit,counts,copyRetryCount:hits[0].retry,workers:[...new Set(rows.map(r=>r.workerId))],witnessCalls:hits.length,peak});
    return {rows,counts};
  }
  const ramp=await run('ramp',{concurrency:2,iterations:2,'ramp-up':'3s'});
  if (framework === 'nunit') {
    const witnesses = ramp.rows.filter(row => row.label.endsWith('::Witness'));
    assert.equal(witnesses.length,4);
    for (const row of witnesses) {
      assert.deepEqual(row.properties?.filter(p => p.name==='Team').map(p => p.value).sort(), ['checkout','payments']);
      assert.doesNotMatch(JSON.stringify(row),/private-witness-975/);
      const events = [...importDotnet(Buffer.from(JSON.stringify(row)+'\n'),'suite')];
      assert.deepEqual(events.find(event=>event.kind==='functional-case').properties,row.properties);
      assert.ok(events.every(event=>event.kind==='functional-case' || !('properties' in event)));
    }
  }
  assert.deepEqual(ramp.counts,{passed:4,failed:4,skipped:4});
  assert.equal(peak,2);assert.equal(hits.length,4);
  for(const name of ['worker_1','worker_2']) assert.equal(ramp.rows.filter(r=>r.workerId===name).length,6);
  const admission=id=>new Set(ramp.rows.filter(r=>r.workerId===id).map(r=>r.workerAdmittedAtMs));
  const first=admission('worker_1'), second=admission('worker_2');
  assert.equal(first.size,1);assert.equal(second.size,1);
  const rampMs=[...second][0]-[...first][0];
  assert.ok(rampMs>=900,'admissions must observe the whole-second native ramp');
  receipts[0].admissionSpacingMs=rampMs;
  const single=await run('single',framework==='nunit'?{}:{iterations:1});
  assert.deepEqual(single.counts,{passed:1,failed:1,skipped:1});
  assert.equal(hits.length,1);
  const fractional=await run('fractional',{holdFor:'1.9s',rampUp:'0.5s',iterations:1,concurrency:2});
  assert.deepEqual(fractional.counts,{passed:2,failed:2,skipped:2});
  assert.equal(new Set(fractional.rows.map(r=>r.workerId)).size,2);
  const duration=await run('duration',{'hold-for':'1.9s'});
  assert.ok(duration.counts.passed>=1);assert.equal(duration.counts.failed,duration.counts.passed);
  assert.equal(duration.counts.skipped,duration.counts.passed);
  const limit=await run('both',{iterations:1,'hold-for':'3m',concurrency:2});
  assert.deepEqual(limit.counts,{passed:2,failed:2,skipped:2});
  const stopped=await run('early',{'hold-for':'3m'},'fail>0 for 1s');
  assert.ok(stopped.counts.failed>=1);assert.ok(hits.at(-1).at-hits[0].at<45000);
  if(process.env.MINIPERF_DOTNET_RECEIPTS) {
    await mkdir(process.env.MINIPERF_DOTNET_RECEIPTS,{recursive:true});
    await writeFile(join(process.env.MINIPERF_DOTNET_RECEIPTS,framework+'.json'),JSON.stringify(receipts,null,2)+'\n');
  }
});

test('native acknowledgement channel ignores test output and rejects duplicate completions',()=>{
  const process = Object.assign(new EventEmitter(), {stdin:new PassThrough(), stdout:new PassThrough()});
  const scheduler = dotnetSchedule({workers:1, iterations:2, duration:0, rampSeconds:0},'test-channel');
  const sent = [];
  process.stdin.on('data',data=>sent.push(JSON.parse(data)));
  scheduler.bind(process);
  process.stdout.write('READY\nDONE 1 1\ntest-channel READY\ntest-channel START 1\n');
  assert.deepEqual(sent.map(row=>row.Iteration),[1]);
  process.stdout.write('test-channel DONE 1 1\ntest-channel DONE 1 1\n');
  assert.deepEqual(sent.map(row=>row.Iteration),[1,2]);
  assert.throws(()=>scheduler.verify(),/Unexpected .NET suite acknowledgement/);
  process.emit('close');
});

test('single assembly selection preserves VSTest and requires matching framework metadata',async t=>{
  const {standaloneAssembly}=await import('../dist/executors/functional/dotnet-load.js');
  const dir=await mkdtemp(join(tmpdir(),'dotnet-selection-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const dll=join(dir,'Suite.dll'), deps=join(dir,'Suite.deps.json');
  const choose=()=>standaloneAssembly('nunit',dll);
  assert.equal(await choose(),false);
  for (const invalid of ['{','null','{}','{"libraries":[]}']) {
    await writeFile(deps,invalid);
    await assert.rejects(choose(),/Invalid .NET dependency manifest/);
  }
  const manifest=(...packages)=>writeFile(deps,JSON.stringify({libraries:Object.fromEntries(packages.map(name=>[name,{}]))}));
  await manifest('NUnit/4.1.0');
  assert.equal(await choose(),true);
  assert.equal(await standaloneAssembly('xunit',dll),false);
  assert.equal(await standaloneAssembly('nunit',join(dir,'Suite.csproj')),false);
  for(const adapter of ['Microsoft.NET.Test.Sdk/17.12.0','Microsoft.TestPlatform.TestHost/17.12.0','NUnit3TestAdapter/4.5.0','xunit.runner.visualstudio/3.0.2']){
    await manifest('NUnit/4.1.0',adapter);
    assert.equal(await choose(),false,adapter);
  }
});

test('a bare Linux image gets the certificates of Node for .NET, and a machine or user setting wins',async()=>{
  const {dotnetEnvironment}=await import('../dist/executors/functional/dotnet-load.js');
  const cache=await mkdtemp(join(tmpdir(),'dotnet-certs-'));
  try {
    const env=dotnetEnvironment({XDG_CACHE_HOME:cache},join(cache,'no-such-folder'));
    if(process.platform!=='linux') return assert.equal(env.SSL_CERT_FILE,undefined);
    assert.equal(env.SSL_CERT_FILE,join(cache,'miniperf','node-ca.pem'));
    assert.match(await readFile(env.SSL_CERT_FILE,'utf8'),/^-----BEGIN CERTIFICATE-----/);
    assert.equal(dotnetEnvironment({XDG_CACHE_HOME:cache},cache).SSL_CERT_FILE,undefined);
    assert.equal(dotnetEnvironment({XDG_CACHE_HOME:cache,SSL_CERT_DIR:'/mine'},join(cache,'no-such-folder')).SSL_CERT_FILE,undefined);
  } finally { await rm(cache,{recursive:true,force:true}); }
});

test('the certificate file is written once, whole, and a folder that cannot be written does not stop the run',async()=>{
  const {dotnetEnvironment}=await import('../dist/executors/functional/dotnet-load.js');
  if(process.platform!=='linux') return;
  const cache=await mkdtemp(join(tmpdir(),'dotnet-certs-'));
  try {
    const missing=join(cache,'no-such-folder'), file=join(cache,'miniperf','node-ca.pem');
    dotnetEnvironment({XDG_CACHE_HOME:cache},missing);
    const first=await stat(file);
    await new Promise(done=>setTimeout(done,20));
    dotnetEnvironment({XDG_CACHE_HOME:cache},missing);
    const second=await stat(file);
    assert.equal(second.ino,first.ino,'an equal file is left alone');
    assert.equal(second.mtimeMs,first.mtimeMs);
    assert.deepEqual(await readdir(join(cache,'miniperf')),['node-ca.pem'],'no temporary file stays');
    const blocked=join(cache,'blocked');
    await writeFile(blocked,'a file, not a folder');
    const env=dotnetEnvironment({XDG_CACHE_HOME:blocked},missing);
    assert.equal(env.SSL_CERT_FILE,undefined);
    assert.equal(env.CopyRetryCount,'100');
  } finally { await rm(cache,{recursive:true,force:true}); }
});

test('both adapters keep whole seconds and isolate their MSBuild environment',async()=>{
  const {dotnetEnvironment,dotnetLimits}=await import('../dist/executors/functional/dotnet-load.js');
  const {workloadKeys}=await import('../dist/workload-keys.js');
  const env={CopyRetryCount:'3',OTHER:'keep'};
  assert.deepEqual(dotnetEnvironment(env),{CopyRetryCount:'100',OTHER:'keep'});
  assert.equal(env.CopyRetryCount,'3');
  for(const timing of [{holdFor:'1.9s',rampUp:'0.5s'},{'hold-for':'1.9s','ramp-up':'0.5s'}]){
    const {execution}=workloadKeys({execution:[{iterations:1,concurrency:2,...timing}]});
    assert.deepEqual(dotnetLimits(execution[0]),{iterations:1,duration:1,workers:2,rampSeconds:0});
  }
});
