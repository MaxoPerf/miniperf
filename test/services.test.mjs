// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtemp, readFile, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBuiltinService, createBuiltinReporter, ToolCheckComplete } from '../dist/services.js';
import { ResultAggregator } from '../dist/results.js';

async function setup(t, overrides={}) {
  const dir=await mkdtemp(join(tmpdir(),'miniperf-services-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const output=[];
  return {dir, output, options:{projectDir:dir, artifactsDir:dir, explicitUserConfig:true, stopReason:()=>({exitCode:3,message:'criterion failed'}), results:new ResultAggregator(), output:line=>output.push(line), ...overrides}};
}
const ctx={signal:new AbortController().signal, emit:async()=>{}, reportFailure:()=>{}};
const poll=async fn=>{for(const end=Date.now()+30000;Date.now()<end;){try{const result=await fn();if(result)return result;}catch(e){if(e.code!=='ENOENT')throw e;} await new Promise(r=>setTimeout(r,20));} throw Error('timed out');};

test('shell stages preserve env and execute check once, with shutdown state', async t=>{
  const {dir,options}=await setup(t);
  const svc=createBuiltinService('shellexec',{
    prepare:'printf prepare > prepare.txt',
    startup:{command:'printf "$LOCAL_ENV" > startup.txt',env:{LOCAL_ENV:'works'}},
    check:'printf x >> check.txt',
    shutdown:'printf "%s|%s|%s" "$MINIPERF_EXIT_CODE" "$MINIPERF_STOPPING_REASON" "$MINIPERF_ARTIFACTS_DIR" > stop.txt',
    'post-process':'printf done > post.txt',
  },options);
  await svc.prepare(ctx); await svc.startup(ctx); await svc.check(ctx); await svc.check(ctx); await svc.shutdown(ctx); await svc.postProcess(ctx);
  assert.equal(await readFile(join(dir,'prepare.txt'),'utf8'),'prepare');
  assert.equal(await readFile(join(dir,'startup.txt'),'utf8'),'works');
  assert.equal(await readFile(join(dir,'check.txt'),'utf8'),'x');
  assert.equal(await readFile(join(dir,'stop.txt'),'utf8'),`3|criterion failed|${dir}`);
  assert.equal(await readFile(join(dir,'post.txt'),'utf8'),'done');
});

test('background process receives bounded shutdown and preserves output artifacts', {timeout:45000}, async t=>{
  const {dir,options}=await setup(t);
  // "ready" is written last, so seeing it means the warning is already on disk.
  const cmd=`exec ${JSON.stringify(process.execPath)} -e 'process.stderr.write("warning\\n");process.stdout.write("ready\\n");setInterval(()=>{},1000)'`;
  const svc=createBuiltinService('shellexec',{startup:{command:cmd,background:true}},options);
  t.after(async()=>{try {await svc.shutdown(ctx); await svc.postProcess(ctx);} catch {}});
  await svc.prepare(ctx); await svc.startup(ctx);
  await poll(async()=>(await readFile(join(dir,'shellexec_startup_0.out'),'utf8')).includes('ready'));
  await svc.shutdown(ctx); await svc.postProcess(ctx);
  assert.match(await readFile(join(dir,'shellexec_startup_0.err'),'utf8'),/warning/);
});

// feature: modules/shellexec
test('shell checks propagate nonzero status, ignore-failure works, untrusted config refuses',async t=>{
  const {options}=await setup(t);
  assert.throws(()=>createBuiltinService('shellexec',{prepare:'true'},{...options,explicitUserConfig:false}),/explicitly authored/);
  const bad=createBuiltinService('shellexec',{prepare:'exit 7'},options);
  await assert.rejects(bad.prepare(ctx),/exited 7/);
  const ignored=createBuiltinService('shellexec',{prepare:{command:'exit 7','ignore-failure':true}},options);
  await ignored.prepare(ctx); await ignored.shutdown(ctx); await ignored.postProcess(ctx);
  assert.equal(createBuiltinService('unsupported',{},options),undefined);
});

test('tool checker runs actual registered checks, continues through failures and filters',async t=>{
  const called=[]; const {options}=await setup(t,{moduleSettings:{include:'a,b'}});
  options.installTools={a:async()=>{called.push('a'); throw Error('bad');},b:async()=>called.push('b'),c:async()=>called.push('c')};
  const check=createBuiltinService('install-checker',{},options);
  await assert.rejects(check.prepare(ctx),/Tool checks failed: a/);
  assert.deepEqual(called,['a','b']);
  options.installTools.a=async()=>called.push('a');
  await assert.rejects(createBuiltinService('install-checker',{},options).prepare(ctx), ToolCheckComplete);
});

const sample=(label,outcome,elapsedMs,error)=>({timestampMs:1000,scenarioId:'scn-abc1234567',scenarioRef:'cart',executor:'fixture',sampleKind:'transaction',label,outcome,elapsedMs,...(error?{error}:{})});
test('final stats and JUnit report use actual canonical counts and escaped diagnostics',async t=>{
  const {dir,options,output}=await setup(t);
  options.results.add(sample('checkout & cart','passed',10));
  options.results.add(sample('checkout & cart','failed_assertion',500,{code:'200',message:'expected <ready>'}));
  options.results.add(sample('checkout & cart','failed_error_code',1000,{code:'503',message:'unavailable'}));
  await createBuiltinReporter('final_stats',{},options).flush(ctx);
  assert.match(output.join('\n'),/Samples count: 3, 66\.67% failures/);
  const report=createBuiltinReporter('junit-xml',{},options); await report.flush(ctx);
  const xml=await readFile(join(dir,'xunit.xml'),'utf8');
  assert.match(xml,/name="checkout &amp; cart"/);
  assert.match(xml,/<failure message="expected &lt;ready&gt;"/);
  assert.match(xml,/<error message="unavailable"/);
  await assert.rejects(createBuiltinReporter('junit-xml',{'data-source':'pass-fail'},options).flush(ctx),/unavailable/);
  assert.equal(createBuiltinReporter('unknown',{},options),undefined);
});


test('tool checker invokes digest-verified installer and launches installed tool', async t=>{
  const {createHash}=await import('node:crypto');
  const {createServer}=await import('node:http');
  const {execFileSync}=await import('node:child_process');
  const {installTool}=await import('../dist/tools.js');
  const binary=Buffer.from('#!/bin/sh\nif [ "$1" = "--version" ]; then echo fixture-1; else echo workload-ok; fi\n');
  const server=createServer((_req,res)=>res.end(binary));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const {dir,options}=await setup(t,{moduleSettings:{include:['fixture']}});
  let installed;
  options.installTools={fixture:async()=>{installed=await installTool({name:'fixture',version:'1',sha256:createHash('sha256').update(binary).digest('hex'),urls:[`http://127.0.0.1:${server.address().port}/binary`],cacheDir:join(dir,'cache'),versionArgs:['--version'],expectedVersion:'fixture-1'});}};
  await assert.rejects(createBuiltinService('install-checker',{},options).prepare(ctx), ToolCheckComplete);
  assert.equal(execFileSync(installed.path,[],{encoding:'utf8'}).trim(),'workload-ok');
});


test('interrupting a foreground hook terminates its child and propagates abort', {timeout:45000}, async t=>{
  const {dir,options}=await setup(t);
  const controller=new AbortController(), local={...ctx,signal:controller.signal};
  const command=`exec ${JSON.stringify(process.execPath)} -e 'require("fs").writeFileSync("ready",String(process.pid));setInterval(()=>{},1000)'`;
  const svc=createBuiltinService('shellexec',{prepare:command},options);
  t.after(async()=>{try{await svc.shutdown(local); await svc.postProcess(local);}catch{}});
  const running=svc.prepare(local);
  const pid=Number(await poll(async()=>await readFile(join(dir,'ready'),'utf8')));
  controller.abort(new Error('interrupted'));
  await assert.rejects(running,/interrupted/);
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
});


test('final stats exports aggregate and named labels in CSV and XML', async t=>{
  const {dir,options}=await setup(t);
  options.results.add({...sample('cart, one','passed',100),responseCode:'200',bytes:12});
  options.results.add({...sample('cart, one','failed_assertion',300),responseCode:'200',bytes:18});
  options.results.add({...sample('pay','passed',200),responseCode:'500',bytes:20});
  await createBuiltinReporter('final-stats',{'dump-csv':'stats.csv','dump-xml':'stats.xml'},options).flush(ctx);
  const csv=await readFile(join(dir,'stats.csv'),'utf8');
  const [header,total,cart,pay]=csv.trim().split('\n');
  const field=header.split(',');
  assert.equal(total.split(',')[field.indexOf('throughput')],'3');
  assert.equal(total.split(',')[field.indexOf('avg_rt')],'0.20000');
  assert.equal(total.split(',')[field.indexOf('bytes')],'50');
  assert.match(cart,/^"cart, one",2,/); assert.match(pay,/^pay,1,/);
  const report=await readFile(join(dir,'stats.xml'),'utf8');
  assert.match(report,/<FinalStatus>/); assert.match(report,/<Group label="cart, one">/);
  assert.match(report,/<avg_rt value="0.2">/);
});

test('JUnit functional mode writes status and overlapping suite duration', async t=>{
  const {dir,options}=await setup(t);
  const reporter=createBuiltinReporter('junit-xml',{filename:'functional.xml'},options);
  for(const [label,status,timestamp,elapsedMs] of [['one','passed',1000,2000],['two','failed',1500,100],['three','broken',1600,200],['four','skipped',1800,300]]) {
    await reporter.onSample({kind:'functional-case',timestamp,label,status,elapsedMs,scenarioRef:'suite & one',message:'bad <case>'},ctx);
  }
  await reporter.flush(ctx);
  const xml=await readFile(join(dir,'functional.xml'),'utf8');
  assert.match(xml,/tests="4" errors="1" failures="1" skipped="1" time="1.1"/);
  assert.match(xml,/<failure message="bad &lt;case&gt;"\/>/); assert.match(xml,/<error message=/); assert.match(xml,/<skipped\/>/);
});

// feature: modules/junit-xml
test('JUnit pass-fail mode reflects triggered, nonfailed and unavailable states', async t=>{
  const {dir,options}=await setup(t,{criteriaResults:()=>[
    {name:'fail>0',triggered:true,fail:true,unavailable:false,message:'threshold failed'},
    {name:'slow',triggered:true,fail:false,unavailable:false},
    {name:'missing',triggered:false,fail:true,unavailable:true},
  ]});
  await createBuiltinReporter('junit-xml',{'data-source':'pass-fail'},options).flush(ctx);
  const xml=await readFile(join(dir,'xunit.xml'),'utf8');
  assert.match(xml,/name="fail&gt;0"><error message="threshold failed"/);
  assert.match(xml,/name="slow"><\/testcase>/);
  assert.match(xml,/name="missing"><error message="Criterion data unavailable"/);
});

// feature: modules/monitoring
test('local monitoring emits measured data and CSV without inventing unsupported metrics',async t=>{
  const received=[]; const {dir,options}=await setup(t,{onMonitoring:sample=>received.push(sample)});
  const service=createBuiltinService('monitoring',{local:[{label:'worker',metrics:['mem','disk-space'],interval:'1ms',logging:true}]},options);
  await service.prepare(ctx); await service.check(ctx);
  assert.deepEqual(received.map(x=>x.metric),['disk-space','mem']);
  assert.ok(received.every(x=>x.source==='worker' && x.unit==='percent' && Number.isFinite(x.value)));
  const csv=(await readFile(join(dir,'local_monitoring_logs.csv'),'utf8')).trim().split('\n');
  assert.equal(csv[0],'ts,disk-space,mem'); assert.equal(csv.length,2);
  assert.throws(()=>createBuiltinService('monitoring',{local:[{metrics:['unrecognized']}]},options),/Unsupported/);
});

// feature: modules/install-checker
test('install-checker discovers and probes configured native executable, rejecting unavailable tools',async t=>{
  const {chmod,writeFile}=await import('node:fs/promises');
  const {dir,options}=await setup(t,{moduleSettings:{include:['k6'],offline:true}});
  const binary=join(dir,'native-k6');
  await writeFile(binary,'#!/bin/sh\necho "k6 v0.54.0"\n'); await chmod(binary,0o700);
  options.toolSettings={k6:{path:binary}};
  await assert.rejects(createBuiltinService('install-checker',{},options).prepare(ctx), ToolCheckComplete);
  options.toolSettings={k6:{path:join(dir,'absent')}};
  await assert.rejects(createBuiltinService('install-checker',{},options).prepare(ctx),/Tool checks failed: k6/);
});

test('Linux local monitoring returns live counters and explicit units', {skip:process.platform!=='linux'}, async t=>{
  const received=[]; const {options}=await setup(t,{onMonitoring:s=>received.push(s),engineLoop:()=>0.25});
  const service=createBuiltinService('monitoring',{local:[{metrics:['bytes-recv','bytes-sent','disk-read','disk-write','conn-all','engine-loop'],interval:'1ms'}]},options);
  await service.prepare(ctx);await new Promise(resolve=>setTimeout(resolve,30));await service.check(ctx);
  assert.deepEqual(received.map(x=>x.metric),['bytes-recv','bytes-sent','conn-all','disk-read','disk-write','engine-loop']);
  for(const sample of received) assert.ok(Number.isFinite(sample.value) && sample.value>=0);
  assert.equal(received.find(x=>x.metric==='conn-all').unit,'count');
  assert.equal(received.find(x=>x.metric==='disk-read').unit,'bytes/s');
  assert.equal(received.find(x=>x.metric==='engine-loop').value,0.25);
});

test('a network interface that disappears or joins during a run does not fail it', {skip:process.platform!=='linux'}, async t=>{
  const real=fs.readFile; let interfaces={lo:100,veth0:5_000_000};
  fs.readFile=async(path,...rest)=>path==='/proc/net/dev'
    ? 'head\nhead\n'+Object.entries(interfaces).map(([name,n])=>`${name}: ${n} 0 0 0 0 0 0 0 ${n} 0 0 0 0 0 0 0\n`).join('')
    : real(path,...rest);
  syncBuiltinESMExports();
  t.after(()=>{fs.readFile=real;syncBuiltinESMExports();});
  const received=[]; const {options}=await setup(t,{onMonitoring:s=>received.push(s)});
  const service=createBuiltinService('monitoring',{local:[{metrics:['bytes-recv','bytes-sent'],interval:'1ms'}]},options);
  const read=async next=>{interfaces=next;await new Promise(resolve=>setTimeout(resolve,10));await service.check(ctx);return received.splice(0).map(x=>x.value);};
  await service.prepare(ctx);
  // veth0 left and veth1 arrived with its own history: only lo moved.
  assert.deepEqual((await read({lo:100,veth1:9_000_000})).map(v=>v>0),[false,false]);
  assert.deepEqual((await read({lo:600,veth1:9_000_000})).map(v=>v>0),[true,true]);
});

test('final stats explicitly reports historical unknown verdicts',async t=>{
  const {options,output}=await setup(t);
  options.results.addHistorical({timestampMs:1000,scenarioId:'scn-0000000001',executor:'fixture',label:'historical',sampleKind:'transaction',outcome:'unclassified',elapsedMs:10});
  await createBuiltinReporter('final-stats',{},options).flush(ctx);
  assert.match(output.join('\n'),/0 known failures, 1 verdict unavailable/);
  assert.doesNotMatch(output.join('\n'),/0\.00% failures/);
});

test('JUnit keeps untimed results and distinguishes unknown verdicts from passes',async t=>{
  const {dir,options}=await setup(t);
  const report=createBuiltinReporter('junit-xml',{},options);
  for(const [label,status,elapsedMs] of [['pending','skipped',null],['missing','unknown',null],['fast','passed',0]]) {
    await report.onSample({kind:'functional-case',timestamp:1000,label,status,elapsedMs},ctx);
  }
  await report.flush(ctx);
  const xml=await readFile(join(dir,'xunit.xml'),'utf8');
  assert.match(xml,/tests="3" errors="1" failures="0" skipped="1">/);
  assert.match(xml,/name="pending"><skipped\/><\/testcase>/);
  assert.match(xml,/name="missing"><error message="Unknown test outcome"/);
  assert.match(xml,/name="fast" time="0">/);
  assert.doesNotMatch(xml,/NaN|null/);
});

test('JUnit criteria reports cannot be replaced by functional samples',async t=>{
  const {dir,options}=await setup(t,{criteriaResults:()=>[
    {name:'fail>0',triggered:true,fail:true,unavailable:false,message:'threshold failed'},
  ]});
  const report=createBuiltinReporter('junit-xml',{'data-source':'pass-fail'},options);
  await report.onSample({kind:'functional-case',timestamp:0,label:'unrelated',status:'passed',elapsedMs:1},ctx);
  await report.flush(ctx);
  const xml=await readFile(join(dir,'xunit.xml'),'utf8');
  assert.match(xml,/name="fail&gt;0"><error message="threshold failed"/);
  assert.doesNotMatch(xml,/unrelated/);
});
