// tier: e2e
// Live-versus-import parity (TASK-1956 AC7): the same native bytes read while the producer runs and after it finished.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {appendFile,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {createReplayReader} from '../dist/executors/replay.js';
import {readNativeReport} from '../dist/executors/import-snapshot.js';
import {gatlingBinaryReader} from '../dist/executors/classic/gatling-log.js';
import {classicExecutors} from '../dist/executors/classic.js';
import {prepareJunit} from '../dist/executors/functional/junit-source.js';
import {runSchedule} from '../dist/scheduler.js';
import {writeCapture} from '../dist/index.js';
import {externalReport} from '../dist/journey/local-report.js';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';

const fixtures=new URL('fixtures/import-matrix/',import.meta.url);
const folder=async t=>{const dir=await mkdtemp(join(tmpdir(),'live-parity-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;};
const facts=events=>events.filter(e=>e.elapsedMs!==undefined).map(e=>[e.timestampMs??e.timestamp,e.label,e.outcome,e.elapsedMs]);

test('live ab executor and offline ab-tsv import agree on one exchange table',{skip:process.platform==='win32'},async t=>{
  const dir=await folder(t),table=await readFile(new URL('ab-tsv.tsv',fixtures),'utf8');
  const stub=join(dir,'ab');
  await writeFile(stub,`#!/usr/bin/env node
const fs=require('node:fs'),args=process.argv.slice(2);
fs.writeFileSync(args[args.indexOf('-g')+1],${JSON.stringify(table)});
`,{mode:0o700});
  const live=[],context={signal:t.signal,emit:async e=>live.push(e),reportFailure:assert.fail};
  const module=classicExecutors.ab.create({artifactsDir:dir,scenarioId:'s',moduleSettings:{path:stub},iterations:2,
    scenario:{requests:['http://localhost/one']}},context);
  await runSchedule([{modules:[module]}],{context,signal:t.signal,checkIntervalMs:10});
  await writeFile(join(dir,'saved.tsv'),table);
  const saved=[];
  await createReplayReader({scenarioId:'s','data-file':join(dir,'saved.tsv'),'data-format':'ab-tsv'},true)
    .poll({signal:t.signal,emit:async e=>saved.push(e)},true);
  const timing=events=>events.filter(e=>e.elapsedMs!==undefined).map(e=>[e.timestamp,e.elapsedMs,e.kind]);
  assert.equal(timing(live).length,2,JSON.stringify(live));
  assert.deepEqual(timing(saved),timing(live));
  // The SDK capture of those live events re-imports with the same labels, outcomes and timings.
  const rows=live.filter(e=>e.elapsedMs!==undefined).map(({timestamp,sampleKind,label,elapsedMs})=>({timestamp,sampleKind,label,outcome:'passed',elapsedMs}));
  const captured=[...readNativeReport('miniperf-capture',Buffer.from(writeCapture(rows)),'s')];
  // Capture redacts URL paths, so compare what it keeps exactly.
  const numbers=list=>facts(list).map(([at,,,elapsed])=>[at,elapsed]);
  assert.deepEqual(numbers(captured),numbers(live));
  // ab records no pass or fail per request, so a portable report names that limit instead of inventing outcomes.
  const out=join(dir,'imported');
  const refused=spawnSync(process.execPath,[resolve('dist/cli.js'),'import','saved.tsv','--format','ab-tsv','--output',out,'--report','r.json'],{cwd:dir,encoding:'utf8',timeout:60000});
  assert.notEqual(refused.status,0);
  assert.match(refused.stderr,/samples without a pass or fail outcome/);
});

test('a live HTTP run and the import of its portable report agree',async t=>{
  const dir=await folder(t);
  const server=createServer((req,res)=>{res.writeHead(200);res.end('ok');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));t.after(()=>new Promise(done=>server.close(done)));
  const cli=(...args)=>new Promise((done,fail)=>{
    const child=spawn(process.execPath,[resolve('dist/cli.js'),...args],{cwd:dir,stdio:['ignore','pipe','pipe']});
    let out='',err='';child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);
    child.on('error',fail);child.on('close',code=>done({code,out,err}));
  });
  await writeFile(join(dir,'run.json'),JSON.stringify({version:1,
    scenarios:{s:{steps:[{request:{url:'http://127.0.0.1:'+server.address().port+'/a'}}]}},execution:[{executor:'http',scenario:'s',concurrency:1,iterations:6}]}));
  const run=await cli('run','run.json','--output',join(dir,'live'));
  assert.equal(run.code,0,run.err+run.out);
  const live=await externalReport(join(dir,'live'));
  assert.equal(live.transaction.count+live.request.count>0,true);
  await writeFile(join(dir,'report.json'),JSON.stringify(live));
  const again=await cli('import','report.json','--format','miniperf-report','--output','imported','--report','again.json');
  assert.equal(again.code,0,again.err+again.out);
  const saved=JSON.parse(await readFile(join(dir,'again.json'),'utf8'));
  for(const tier of ['transaction','request','step'])assert.deepEqual(saved[tier],live[tier],tier);
});

for(const [format,file] of [['gatling-text','gatling-text.log'],['functional-ldjson','functional-ldjson.ldjson']]){
  test('tailed '+format+' and the finished file import agree',async t=>{
    const dir=await folder(t),path=join(dir,file),bytes=await readFile(new URL(file,fixtures));
    const read=async(events)=>({signal:t.signal,emit:async row=>events.push(row)});
    const live=[],saved=[];
    await writeFile(path,'');
    const tail=createReplayReader({scenarioId:'s','data-file':path,...(format==='functional-ldjson'&&{'data-format':format})},true);
    const ctx=await read(live);
    // Uneven pieces cut records and UTF-8 characters, as a running producer does.
    for(let at=0;at<bytes.length;at+=37){await appendFile(path,bytes.subarray(at,at+37));await tail.poll(ctx);}
    await tail.poll(ctx,true);
    const done=createReplayReader({scenarioId:'s','data-file':path,...(format==='functional-ldjson'&&{'data-format':format})},true);
    await done.poll(await read(saved),true);
    assert.ok(facts(saved).length);
    assert.deepEqual(facts(live),facts(saved));
    assert.deepEqual(live.map(e=>e.kind),saved.map(e=>e.kind));
  });
}

test('live Gatling binary decoder and offline import agree on one simulation log',async()=>{
  const bytes=await readFile(new URL('gatling-binary.log',fixtures));
  const live=gatlingBinaryReader(),rows=[];
  // The live decoder is handed the whole file so far and returns only new records.
  for(let at=13;at<bytes.length;at+=13)rows.push(...live(bytes.subarray(0,at),true));
  rows.push(...live(bytes));
  const saved=[...readNativeReport('gatling-binary',bytes,'s')];
  assert.ok(rows.length);
  assert.deepEqual(saved.map(e=>[e.timestampMs,e.outcome==='passed',e.elapsedMs]),
    rows.map(r=>[r.timestampMs,r.passed,r.elapsedMs]));
  // The import redacts credential-shaped text in labels; everything else is the decoder's own label.
  const plain=label=>label.replace(/password.*/,'password');
  assert.deepEqual(saved.map(e=>plain(e.label)),rows.map(r=>plain(r.label)));
  assert.ok(saved.every(e=>!e.label.includes('hiddenLabel')));
});

const java=process.env.MINIPERF_TEST_JAVA,consoleJar=process.env.MINIPERF_TEST_JUNIT_JAR;
test('live JUnit cases and the imported JUnit XML of the same classes agree',
  {skip:(!java||!consoleJar)&&'Set MINIPERF_TEST_JAVA (JDK) and MINIPERF_TEST_JUNIT_JAR'},async t=>{
  const dir=await folder(t);
  await writeFile(join(dir,'Shop.java'),`import org.junit.jupiter.api.*;
public class Shop {
  @Test void browse(){}
  @Test void pay(){Assertions.fail("declined");}
}`);
  const suite=await prepareJunit(await mkdtemp(join(dir,'tmp-')),join(dir,'Shop.java'),dir,java,{consoleJar},{},{},t.signal);
  assert.equal(spawnSync(java,suite.args,{cwd:dir,encoding:'utf8',timeout:60000}).status,1);
  const live=await suite.readCases();
  // The same classes through the stock console launcher produce the third-party XML.
  const reports=join(dir,'reports');
  const javac=spawnSync(join(dirname(java),'javac'),['-d',join(dir,'out'),'-cp',resolve(consoleJar),join(dir,'Shop.java')],{encoding:'utf8',timeout:60000});
  assert.equal(javac.status,0,javac.stderr);
  const run=spawnSync(java,['-jar',resolve(consoleJar),'execute','-cp',join(dir,'out'),'--select-class','Shop','--reports-dir',reports],{encoding:'utf8',timeout:60000});
  assert.equal(run.status,1,run.stderr);
  const xml=(await readdir(reports)).find(name=>name.includes('jupiter'));
  const raw=await readFile(join(reports,xml),'utf8');
  // The stock launcher writes a zone-less suite clock. The import names that limit instead of guessing a zone.
  assert.throws(()=>[...readNativeReport('junit-xml',Buffer.from(raw),'s')],/ISO timestamp with a time zone/);
  // Stating the zone (a UTC host here) is the only edit; every case then agrees with the live run.
  const zoned=raw.replace(/timestamp="([^"Z]+)"/g,'timestamp="$1Z"');
  const saved=[...readNativeReport('junit-xml',Buffer.from(zoned),'s')].filter(e=>e.kind==='functional-case');
  const names=list=>list.map(c=>[String(c.caseName??c.label).match(/(browse|pay)/)?.[1],c.status]).sort();
  assert.deepEqual(names(saved),names(live));
});
