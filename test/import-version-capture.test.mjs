// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {replayExecutors} from '../dist/executors/replay.js';
import {readNativeReport,nativeReportFormats,replayFormats} from '../dist/executors/import-snapshot.js';
import {readSourceVerdict} from '../dist/saved-verdict.js';
import {validate,inferVersion} from '../dist/schemas/index.js';
import {writeCapture} from '../dist/index.js';

const cli=resolve('dist/cli.js');
const rec=(i,extra={})=>({timestamp:1760000000000+i*1000,sampleKind:'transaction',label:'checkout',outcome:'passed',elapsedMs:10+i,...extra});
async function project(t){
  const dir=await mkdtemp(join(tmpdir(),'import-capture-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const events=[],controller=new AbortController();
  const ctx={signal:controller.signal,async emit(row){events.push(row);}};
  const create=(settings,scenario={})=>replayExecutors['external-results-loader'].create({scenarioId:'s',scenarioName:'shop',scenario,projectDir:dir,...settings});
  return {dir,events,ctx,controller,create};
}
async function drain(instance,ctx){for(let n=0;n<1000;n++)if(await instance.check(ctx))return;throw Error('did not finish');}

test('capture files round-trip raw observations and reject unknown versions, fields and secrets',async t=>{
  const {dir,events,ctx,create}=await project(t);
  const records=[rec(0),rec(1,{outcome:'failed_assertion',error:{code:'',message:'bad token=abc123secret'}}),rec(2,{sampleKind:'step',stepLabel:'pay',responseCode:'200',bytes:5})];
  await writeFile(join(dir,'run.ndjson'),writeCapture(records));
  await drain(create({'data-file':'run.ndjson','data-format':'miniperf-capture','data-format-version':1}),ctx);
  assert.deepEqual(events.map(e=>[e.label,e.sampleKind,e.outcome,e.executor]),[
    ['checkout','transaction','passed','external-results-loader'],['checkout','transaction','failed_assertion','external-results-loader'],['checkout','step','passed','external-results-loader']]);
  assert.equal(events[2].stepLabel,'pay');
  assert.doesNotMatch(JSON.stringify(events[1]),/abc123secret/);
  const bad=async text=>{await writeFile(join(dir,'bad.ndjson'),text);await assert.rejects(drain(create({'data-file':'bad.ndjson','data-format':'miniperf-capture'}),ctx));};
  await bad('{"format":"miniperf-capture","version":2}\n'+JSON.stringify(rec(0))+'\n');
  await bad('{"format":"miniperf-capture","version":1}\n'+JSON.stringify({...rec(0),extra:1})+'\n');
  await bad('{"format":"miniperf-capture","version":1}\n'+JSON.stringify(rec(0)));
  await bad('{"format":"miniperf-capture","version":1}\n');
  assert.throws(()=>writeCapture([{...rec(0),outcome:'maybe'}]),/outcome/);
  assert.ok(nativeReportFormats.includes('miniperf-capture'));
  assert.deepEqual(validate('portable-capture','1.0.0',rec(0)),[]);
  assert.equal(inferVersion('portable-capture',rec(0)),'1.0.0');
  assert.ok(validate('portable-capture','1.0.0',rec(0,{sampleKind:'step'})).length);
});

test('data-format-version selects a supported reader revision and refuses the rest',async t=>{
  const {dir,create}=await project(t);
  await writeFile(join(dir,'run.ndjson'),writeCapture([rec(0)]));
  const base={'data-file':'run.ndjson','data-format':'miniperf-capture'};
  assert.doesNotThrow(()=>create({...base,'data-format-version':'1'}));
  assert.throws(()=>create({...base,'data-format-version':2}),/Unsupported data-format-version 2 for miniperf-capture; supported: 1/);
  assert.throws(()=>create({'data-file':'run.ndjson','data-format-version':1}),/requires data-format/);
  assert.throws(()=>create({...base,'data-format':'locust-requests','data-format-version':3}),/supported: 1/);
});

test('a completed format with a pattern imports every matching file in name order',async t=>{
  const {dir,events,ctx,create}=await project(t);
  await mkdir(join(dir,'out'));
  await writeFile(join(dir,'out/part-2.ndjson'),writeCapture([rec(5,{label:'second'})]));
  await writeFile(join(dir,'out/part-1.ndjson'),writeCapture([rec(0,{label:'first'})]));
  await writeFile(join(dir,'out/other.txt'),'ignored');
  await drain(create({'data-file-pattern':'out/part-*.ndjson','data-format':'miniperf-capture'}),ctx);
  assert.deepEqual(events.map(e=>e.label),['first','second']);
  assert.throws(()=>create({'data-file-pattern':'out/none-*.ndjson','data-format':'miniperf-capture'}),/matched no file/);
});

test('import reports progress, honors cancellation and waits for a slow consumer',async t=>{
  const {dir,controller,create}=await project(t);
  await writeFile(join(dir,'big.ndjson'),writeCapture(Array.from({length:1000},(_,i)=>rec(i))));
  const progress=[];
  const instance=create({'data-file':'big.ndjson','data-format':'miniperf-capture',importProgress:p=>progress.push(p)});
  let inflight=0,max=0,seen=0;
  const ctx={signal:controller.signal,async emit(){
    max=Math.max(max,++inflight);
    await new Promise(r=>setTimeout(r,0));
    inflight--;
    if(++seen===600)controller.abort(Error('stop'));
  }};
  await assert.rejects(drain(instance,ctx),/stop/);
  assert.equal(max,1,'emit is awaited one event at a time');
  assert.equal(seen,600);
  assert.ok(progress.some(p=>p.phase==='validating'&&p.done&&p.events===1000));
  const importing=progress.filter(p=>p.phase==='importing').map(p=>p.events);
  assert.deepEqual(importing,[256,512]);
  assert.throws(()=>create({'data-file':'big.ndjson','data-format':'miniperf-capture',importProgress:1}),/function/);
});

const time='2026-12-11 01:00:59Z';
test('NUnit 3 and xUnit v2 XML import with failures, skips and zoned times',()=>{
  const nunit=`<?xml version="1.0"?><test-run id="0"><test-suite type="Assembly"><test-suite type="TestFixture"><test-case fullname="Shop.Pays" result="Passed" start-time="${time}" end-time="${time}" duration="0.25"/>
<test-case fullname="Shop.Fails" result="Failed" start-time="${time}" duration="1.5"><failure><message><![CDATA[Assert.That failed token=abc123secret]]></message><stack-trace>at Shop.Fails()</stack-trace></failure></test-case>
<test-case fullname="Shop.Skips" result="Skipped" start-time="${time}" duration="0"/></test-suite></test-suite></test-run>`;
  const events=[...readNativeReport('nunit-xml',Buffer.from(nunit),'s','shop')];
  const outcomes=events.filter(e=>e.kind==='observation'||e.kind==='replay-unclassified');
  assert.deepEqual(outcomes.map(e=>[e.label,e.outcome]),[['Shop.Pays','passed'],['Shop.Fails','failed_assertion']]);
  assert.equal(events.find(e=>e.label==='Shop.Pays').elapsedMs,250);
  assert.equal(events[0].timestampMs,Date.parse('2026-12-11T01:00:59Z'));
  assert.doesNotMatch(JSON.stringify(events),/abc123secret/);
  assert.throws(()=>[...readNativeReport('nunit-xml',Buffer.from(nunit.replaceAll(time,'2026-12-11 01:00:59')),'s')],/time zone/);
  const xunit=`<assemblies><assembly name="a.dll" run-date="2026-12-11" run-time="01:00:59Z"><collection><test name="Shop.Pays" result="Pass" time="0.5"/>
<test name="Shop.Fails" result="Fail" time="0.1"><failure exception-type="Xunit.Sdk.EqualException"><message>Assert.Equal() Failure</message></failure></test><test name="Shop.Skip" result="Skip" time="0"><reason>no</reason></test></collection></assembly></assemblies>`;
  const x=[...readNativeReport('xunit-xml',Buffer.from(xunit),'s')].filter(e=>e.kind==='observation');
  assert.deepEqual(x.map(e=>[e.label,e.outcome,e.timestampMs]),[['Shop.Pays','passed',Date.parse('2026-12-11T01:00:59Z')],['Shop.Fails','failed_assertion',Date.parse('2026-12-11T01:00:59Z')]]);
  assert.throws(()=>[...readNativeReport('xunit-xml',Buffer.from(xunit.replace('01:00:59Z','01:00:59')),'s')],/time zone/);
  assert.throws(()=>[...readNativeReport('nunit-xml',Buffer.from('<!DOCTYPE x [<!ENTITY a "b">]><test-run/>'),'s')]);
  const inventory=replayFormats().producers;
  for(const id of ['nunit','xunit','external','journey','sdk'])assert.ok(inventory[id].formats.includes('miniperf-capture'),id);
  assert.ok(inventory.nunit.formats.includes('nunit-xml')&&inventory.xunit.formats.includes('xunit-xml'));
});

function run(cwd,args,code=0){
  const cmd=spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',timeout:20000,env:{...process.env,MAXOPERF_RUNNER_ID:'stable-runner'}});
  assert.equal(cmd.status,code,cmd.stderr+cmd.stdout);
  return cmd.stdout;
}
test('an imported run keeps the verdict of its source run and reports its own exit code',async t=>{
  const root=await mkdtemp(join(tmpdir(),'source-verdict-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1710000000000,25,checkout,200,ok,true\n1710000000000,75,checkout,503,retry,false\n');
  const criteria=threshold=>['hits>100',{subject:'fail',condition:'>',threshold}];
  const produce=async(name,execution,reporting,code)=>{
    const dir=join(root,name);
    await writeFile(join(root,name+'.json'),JSON.stringify({settings:{'artifacts-dir':dir,captureErrorBodies:false},scenarios:{checkout:{}},execution:[execution],reporting:[{module:'passfail',criteria:reporting}]}));
    run(root,['-n',name+'.json'],code);
    return dir;
  };
  const source=await produce('source',{executor:'external-results-loader','data-file':'input.jtl',scenario:'checkout'},criteria(0),3);
  const again=(name,threshold,code)=>produce(name,{executor:'external-results-loader','data-file':'source/maxoperf-kpis.ldjson','errors-file':'source/maxoperf-errors.ldjson',scenario:'checkout'},criteria(threshold),code);
  const passed=await again('passed-import',1,0);
  assert.match(run(root,['inspect',passed,'--plain']),/Original run COMPLETED · exit 0\nSource run FAILED · exit 3/);
  const failed=await again('failed-import',0,3);
  assert.match(run(root,['inspect',failed,'--plain']),/Original run FAILED · exit 3\nCriterion 2 · run criteria\nSource run FAILED · exit 3/);
  // JSON output keeps its published shape.
  assert.equal('source_verdict' in JSON.parse(run(root,['inspect',passed])),false);
  const names=await readdir(passed);
  const stripped=await readSourceVerdict('maxoperf-kpis.ldjson',names.filter(n=>!n.includes('source')),async()=>'{}');
  assert.equal(stripped,undefined);
  // A plain (non-import) run has no source record.
  assert.equal((await readdir(source)).some(n=>n.includes('source-verdict')),false);
});

// feature: commands/import
test('miniperf import records results, exports a portable report and re-imports it with equal outcomes',async t=>{
  const root=await mkdtemp(join(tmpdir(),'import-cli-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'cap.ndjson'),writeCapture([rec(0),rec(0,{outcome:'failed_assertion',elapsedMs:90,error:{code:'',message:'price mismatch'}}),rec(1),rec(2,{elapsedMs:40})]));
  const first=JSON.parse(run(root,['import','cap.ndjson','--format','miniperf-capture','--format-version','1','--output','one','--report','report.json']));
  assert.equal(first.summary.count,4);
  const again=JSON.parse(run(root,['import','report.json','--format','miniperf-report','--output','two','--report','report2.json']));
  assert.equal(again.summary.count,first.summary.count);
  assert.equal(again.summary.p95Ms,first.summary.p95Ms);
  assert.equal(again.summary.knownFailures,first.summary.knownFailures);
  assert.equal(JSON.parse(await readFile(join(root,'report2.json'),'utf8')).transaction.count,4);
  assert.match(run(root,['import','report.json','--format','miniperf-report','--output','three','--plain']),/known failures 1/);
  // Unsupported versions, unknown formats, a tampered report and reuse of a report path fail without a run.
  run(root,['import','cap.ndjson','--format','miniperf-capture','--format-version','2'],1);
  run(root,['import','cap.ndjson','--format','nope'],2);
  const tampered=JSON.parse(await readFile(join(root,'report.json'),'utf8'));tampered.buckets[0].count+=1;
  await writeFile(join(root,'tampered.json'),JSON.stringify(tampered));
  run(root,['import','tampered.json','--format','miniperf-report','--output','four'],1);
  const preview=await import('../dist/import-preview.js');
  const summary=await preview.previewImport(join(root,'cap.ndjson'),'miniperf-capture',1);
  assert.deepEqual([summary.events,summary.transactions,summary.outcomes],[4,4,{passed:3,failed_assertion:1}]);
  await assert.rejects(preview.previewImport(join(root,'cap.ndjson'),'miniperf-capture',2),/Unsupported data-format-version/);
});
