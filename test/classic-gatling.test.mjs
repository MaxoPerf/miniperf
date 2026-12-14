import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGatlingBinary } from '../dist/executors/classic/gatling-log.js';
import { classicExecutors } from '../dist/executors/classic.js';
import { createServer } from 'node:http';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// A small independently encoded binary stream, including cached strings and a failed request.
function fixture() {
  const parts=[]; const b=n=>parts.push(Buffer.from([n])); const i=n=>{const x=Buffer.alloc(4);x.writeInt32BE(n);parts.push(x)}; const q=n=>{const x=Buffer.alloc(8);x.writeBigInt64BE(BigInt(n));parts.push(x)};
  const str=s=>{const x=Buffer.from(s,'latin1');i(x.length);if(x.length){parts.push(x);b(0)}}; const cs=(id,s)=>{i(id);if(id>=0)str(s)};
  b(0);str('3.13.5');str('Fixture');q(100000);str('');i(1);str('checkout');i(0);
  b(2);i(0);b(1);i(0);
  b(1);i(0);cs(1,'same');i(5);i(15);b(1);cs(2,'');
  b(1);i(0);cs(-1,'');i(20);i(520);b(0);cs(3,'status check failed');
  b(2);i(0);b(0);i(530);
  return Buffer.concat(parts);
}
test('binary Gatling log retains labels, timings and unknown failure classification', () => {
  const rows=parseGatlingBinary(fixture()); assert.equal(rows.length,2);
  assert.deepEqual(rows.map(x=>[x.label,x.timestampMs,x.elapsedMs,x.passed]),[['same',100015,10,true],['same',100520,500,false]]);
  assert.throws(()=>parseGatlingBinary(fixture().subarray(0,-2)),/truncated/i);
});

for (const groups of [false,true]) test('native Gatling Maven project executes and emits actual pass and failure records'+(groups?' in transaction mode':''), {skip:!process.env.MINIPERF_GATLING_PROJECT,timeout:120000}, async t => {
  const source=process.env.MINIPERF_GATLING_PROJECT; const root=await mkdtemp(join(process.env.MINIPERF_QUAL_TMP ?? tmpdir(),'gatling-fixture-')); t.after(()=>process.env.MINIPERF_KEEP_FIXTURE ? undefined : rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'src/test/java'),{recursive:true});
  for(const name of ['mvnw','pom.xml']) await copyFile(join(source,name),join(root,name));
  await symlink(join(source,'.mvn'),join(root,'.mvn'),'dir');
  await symlink(join(source,'.m2'),join(root,'.m2'),'dir');
  const seen=[]; const server=createServer((req,res)=>{seen.push(req.url);res.writeHead(req.url==='/ok'?200:503,{'content-length':'2'});res.end('ok');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve)); t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const calls='exec(http("ok").get("/ok")).exec(http("bad").get("/bad").check(status().is(200)))';
  const java=`import io.gatling.javaapi.core.*; import io.gatling.javaapi.http.*; import static io.gatling.javaapi.core.CoreDsl.*; import static io.gatling.javaapi.http.HttpDsl.*; public class Fixture extends Simulation { HttpProtocolBuilder p=http.baseUrl("${origin}"); ScenarioBuilder s=scenario("test").${groups?'group("Checkout").on('+calls+')':calls}; {setUp(s.injectOpen(atOnceUsers(1))).protocols(p);} }`;
  await writeFile(join(root,'src/test/java/Fixture.java'),java);
  const events=[];const ctx={signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure:()=>{}};
  const run=classicExecutors.gatling.create({scenarioId:'s',scenarioName:'ref',projectDir:root,artifactsDir:join(root,'artifacts'),scenario:{script:'src/test/java/Fixture.java',...(groups && {'gatling-groups':'transactions'})}},ctx);
  try {await run.prepare(ctx);await run.startup(ctx);let done=false;for(let i=0;i<1200&&!done;i++){done=await run.check(ctx);if(!done)await new Promise(r=>setTimeout(r,50));}assert.equal(done,true);}
  finally {await run.shutdown(ctx);}
  assert.deepEqual(seen,['/ok','/bad']);
  if(groups) {
    const rows=events.filter(e=>e.kind==='observation'||e.kind==='replay-unclassified');
    assert.deepEqual(rows.map(e=>[e.label,e.sampleKind,e.failureObserved]),[['Checkout','transaction',true]]);
    return;
  }
  assert.deepEqual(events.filter(e=>e.kind==='observation').map(e=>[e.label,e.outcome]),[['ok','passed']]);
  assert.equal(events.filter(e=>e.kind==='replay-unclassified'&&e.failureObserved).length,1);
});
