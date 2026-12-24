// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile), cli = resolve('dist/cli.js'), dotnet = process.env.MINIPERF_TEST_DOTNET;
async function until(read) {
  const end = Date.now() + 30000;
  while (Date.now() < end) { const result = await read(); if (result) return result; await delay(20); }
  throw Error('Timed out waiting for .NET workload');
}
function ipc(path, request) {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    let response = '';
    socket.on('connect', () => socket.write(JSON.stringify(request) + '\n'));
    socket.on('data', data => {response += data;});
    socket.on('error', reject);
    socket.on('end', () => {try {resolve(JSON.parse(response));} catch (error) {reject(error);}});
  });
}

// feature: executors/nunit executors/xunit
for (const framework of ['nunit','xunit']) test('native '+framework+' control drains held suites, resumes and finalizes', {
  timeout: 180000, skip: !dotnet && 'Set MINIPERF_TEST_DOTNET to exercise the .NET runner',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'dotnet-ctrl-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  for (const file of ['Fixture.csproj','packages.lock.json']) {
    await copyFile(resolve('test/fixtures/dotnet-load',framework,file),join(dir,file));
  }
  const nunit = framework === 'nunit';
  await writeFile(join(dir,'Fixture.cs'), `using System; using System.Net.Http; using System.Threading; using ${nunit ? 'NUnit.Framework' : 'Xunit'};
public class HeldSuite {
  static int count; static HttpClient http = new HttpClient();
  [${nunit ? 'Test' : 'Fact'}] public void Held() {
    var sequence = Interlocked.Increment(ref count);
    var result = http.GetStringAsync(Environment.GetEnvironmentVariable("DOTNET_WITNESS") + "?seq=" + sequence + "&pid=" + Environment.ProcessId).GetAwaiter().GetResult();
    ${nunit ? 'Assert.That(result,Is.EqualTo("ok"));' : 'Assert.Equal("ok",result);'}
  }
}`);
  await exec(dotnet,['build','Fixture.csproj','--disable-build-servers','-p:RestoreLockedMode=true','-p:NuGetAudit=false'],{cwd:dir,signal:t.signal});
  const dll = join(dir,'bin/Debug/net8.0/Fixture.dll');
  const held = [];
  let interrupted = 0;
  const server = createServer((req,res) => {
    const query = new URL(req.url,'http://localhost').searchParams;
    let released = false;
    held.push({sequence:Number(query.get('seq')),pid:Number(query.get('pid')),release(body='ok') {
      if (!released) {released = true; res.end(body);}
    }});
    res.once('close', () => {if (!released) interrupted++;});
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => {held.forEach(hit=>hit.release());server.closeAllConnections();server.close();});
  const receipts = [];
  async function run(name, settings, exercise) {
    held.length=0;
    const runDir=join(dir,name);
    await mkdir(runDir,{mode:0o700});
    const socket=join(runDir,'control.sock'),token='local-fixture-private-token',runId='suite-control';
    const artifacts=join(runDir,'artifacts'),config=join(runDir,'config.json');
    await writeFile(config,JSON.stringify({settings:{'artifacts-dir':artifacts,'check-interval':'100ms'},modules:{[framework]:{command:dotnet}},
      execution:[{executor:framework,scenario:'held',concurrency:2,...settings}],scenarios:{held:{script:dll}}}));
    const child=spawn(process.execPath,[cli,'-n',config],{cwd:runDir,stdio:['ignore','pipe','pipe'],env:{...process.env,
      MINIPERF_CONTROL_SOCKET:socket,MINIPERF_CONTROL_TOKEN:token,MINIPERF_CONTROL_RUN_ID:runId,
      MAXOPERF_RUNNER_ID:'local-worker',DOTNET_WITNESS:'http://127.0.0.1:'+server.address().port}});
    let log='';
    child.stdout.on('data',chunk=>{log+=chunk;}); child.stderr.on('data',chunk=>{log+=chunk;});
    const closed=once(child,'close');
    try {
      await until(()=>{assert.equal(child.exitCode,null,log);return held.length===2;});
      const actorId=framework+':1';
      const snapshots=[], commands=[];
      const target=async()=>{
        const actor=(await ipc(socket,{id:'read',op:'targets',token})).targets.find(actor=>actor.actorId===actorId);
        if (actor?.observed) {
          const {target,active,draining,workers}=actor.observed;
          const state={target,active,draining,workers:workers.map(w=>w.id)};
          if (JSON.stringify(state)!==JSON.stringify(snapshots.at(-1))) snapshots.push(state);
        }
        return actor;
      };
      const actor=await target();
      assert.equal(actor?.observed.active,2,'two native handles must be observable');
      let revision=0;
      const send=(kind,values={})=>{
        revision++;
        return ipc(socket,{id:'command-'+revision,token,op:'command',actorId,command:{
          runId,sessionId:actor.sessionId,revision,previousRevision:revision-1,correlationId:'c'+revision,deadlineMs:8000,kind,...values,
        }}).then(({receipt})=>{
          commands.push({revision:receipt.revision,kind,...values,status:receipt.status,observed:receipt.observed});
          return receipt;
        });
      };
      await exercise({send,target,actor});
      const [exit]=await closed; assert.equal(exit,0,log);
      const native=join(artifacts,(await readdir(artifacts)).find(file=>file.startsWith(framework+'-')));
      const rows=(await readFile(join(native,'case-events.ndjson'),'utf8')).trim().split('\n').map(JSON.parse);
      assert.equal(await readFile(join(native,'case-events.ndjson.complete'),'utf8'),String(rows.length));
      const stats=JSON.parse((await exec(process.execPath,[cli,'inspect',artifacts])).stdout).summary;
      assert.deepEqual(held.map(h=>h.sequence).sort((a,b)=>a-b),Array.from({length:rows.length},(_,i)=>i+1));
      assert.equal(new Set(held.map(h=>h.pid)).size,1);
      assert.equal(new Set(rows.map(r=>r.workerId+'/'+r.iteration)).size,rows.length);
      assert.equal(interrupted,0); assert.equal(stats.count,rows.length);
      assert.equal(stats.outcomes.failed_assertion,1);
      receipts.push({name,exit,snapshots,commands,observed:rows.map(r=>[r.workerId,r.iteration,r.status]),processCount:1,
        witnessSequence:held.map(h=>h.sequence),interrupted,failedAssertions:stats.outcomes.failed_assertion});
      return rows;
    } finally {
      if(child.exitCode===null && child.signalCode===null) {child.kill('SIGINT');held.forEach(hit=>hit.release());await closed;}
    }
  }

  const finite = await run('resize',{iterations:3},async({send,target})=>{
    const shrink=send('concurrency',{target:1});
    await until(async()=>{const {observed}=await target();return observed.target===1 && observed.active===2 && observed.draining===1;});
    held.forEach(hit=>hit.release());
    const one=await shrink;assert.equal(one.status,'applied');
    assert.deepEqual(one.observed.workers.map(w=>w.id),['worker_1']);
    await until(()=>held.length===3);
    const zero=send('concurrency',{target:0});
    await until(async()=>{const {observed}=await target();return observed.target===0 && observed.active===1 && observed.draining===1;});
    held[2].release('fail');
    assert.equal((await zero).observed.active,0);
    await delay(150);assert.equal(held.length,3);
    const resume=await send('concurrency',{target:1,unit:'workers'});assert.equal(resume.status,'applied');
    assert.deepEqual(resume.observed.workers.map(w=>w.id),['worker_3']);
    for(let i=3;i<6;i++) {await until(()=>held.length>i);held[i].release();}
  });
  assert.equal(finite.length,6);
  assert.deepEqual(finite.filter(r=>r.workerId==='worker_3').map(r=>r.iteration),[1,2,3]);

  await run('graceful-stop',{'hold-for':'3m'},async({send,target})=>{
    const timeout=await send('concurrency',{target:1,deadlineMs:150});
    assert.equal(timeout.status,'timeout');
    const before=(await target()).observed;
    assert.deepEqual([before.target,before.active,before.draining],[1,2,1]);
    const grow=send('concurrency',{target:3});
    await until(()=>held.length===3);
    const growing=(await target()).observed;
    assert.deepEqual([growing.target,growing.active,growing.draining],[3,3,1]);
    await delay(100);assert.equal(held.length,3,'a draining native handle still occupies a slot');
    held[0].release('fail'); held[1].release();
    assert.equal((await grow).status,'applied');
    await until(()=>held.length===5);
    const stopping=send('stop',{mode:'graceful'});
    await until(async()=>{const s=(await target()).observed;return s.target===0 && s.active===3 && s.draining===3;});
    held.forEach(hit=>hit.release());
    const receipt=await stopping;assert.equal(receipt.status,'applied',JSON.stringify(receipt));assert.equal(receipt.observed.active,0);
  });

  await run('parked-duration',{'hold-for':'6s'},async({send,target})=>{
    const zero=send('concurrency',{target:0});
    await until(async()=> (await target()).observed.draining===2);
    held[0].release();held[1].release('fail');
    const receipt=await zero;assert.equal(receipt.status,'applied',JSON.stringify(receipt));assert.equal(receipt.observed.active,0);
  });
  if (process.env.MINIPERF_DOTNET_RECEIPTS) {
    await mkdir(process.env.MINIPERF_DOTNET_RECEIPTS,{recursive:true});
    await writeFile(join(process.env.MINIPERF_DOTNET_RECEIPTS,framework+'-control.json'),JSON.stringify(receipts,null,2)+'\n');
  }
});

test('xUnit completion race accepts a late callback but rejects idle without completion', {
  timeout: 60000, skip: !dotnet && 'Set MINIPERF_TEST_DOTNET to exercise the .NET runner',
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'dotnet-race-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await copyFile('native/dotnet/XunitSuite.cs', join(cwd, 'XunitSuite.cs'));
  await copyFile('test/fixtures/dotnet-load/completion-race.cs', join(cwd, 'Program.cs'));
  await writeFile(join(cwd, 'Fixture.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup>
      <TargetFramework>net8.0</TargetFramework><OutputType>Exe</OutputType>
      <ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable>
    </PropertyGroup>
  </Project>`);
  await exec(dotnet, ['build', 'Fixture.csproj', '--disable-build-servers', '-p:NuGetAudit=false'], { cwd, signal: t.signal });
  await exec(dotnet, [join(cwd, 'bin/Debug/net8.0/Fixture.dll')], { cwd, signal: t.signal });
});
