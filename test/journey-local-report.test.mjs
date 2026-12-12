import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,rename,symlink,truncate,link} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {MockAgent,getGlobalDispatcher,setGlobalDispatcher} from 'undici';
import {executeProject} from '../dist/journey/engine.js';
import {parseProject} from '../dist/journey/project.js';
import {LdjsonWriter} from '../dist/ldjson.js';
import {externalReport} from '../dist/journey/local-report.js';

const lines=rows=>rows.map(row=>JSON.stringify(row)+'\n').join('');
async function fixture(t,fail=false) {
  const root=await mkdtemp(join(process.cwd(),'.local-report-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const directory=join(root,'results');
  const kpi=join(directory,'maxoperf-kpis.ldjson');
  const errors=join(directory,'maxoperf-errors.ldjson');
  const plan=parseProject(`
scenarios:
  private-scenario:
    steps:
      - transaction: "Authorization: private-value"
        steps:
          - assert: true
          - label: https://example.invalid/private-path
            request:
              url: https://example.invalid/test
              headers: {Authorization: private-header}
              status: 200
      - transaction: other
        steps:
          - assert: true
`,join(root,'test.yaml'));
  const mock=new MockAgent();
  mock.disableNetConnect();
  mock.get('https://example.invalid').intercept({path:'/test'}).reply(fail?400:200,'private-body');
  const previous=getGlobalDispatcher();
  setGlobalDispatcher(mock);
  try {
    const run=executeProject(plan,{directory,signal:new AbortController().signal});
    if(fail) await assert.rejects(run,/HTTP assertion failed/);
    else await run;
    mock.assertNoPendingInterceptors();
  } finally {setGlobalDispatcher(previous);await mock.close();}
  const rows=(await readFile(kpi,'utf8')).trimEnd().split('\n').map(s=>JSON.parse(s));
  return {root,directory,kpi,errors,rows};
}

test('local runner report counts each population once and omits labels, headers and artifacts',async t=>{
  const {directory,kpi,rows}=await fixture(t);
  await writeFile(join(directory,'run.ai.ldjson'),'private-model-response');
  await writeFile(join(directory,'screenshot.png'),'private-image');
  const report=await externalReport(directory);
  assert.equal(report.provenance,'external');
  assert.equal(report.trusted,false);
  const {contentSha256,...body}=report;
  assert.equal(contentSha256,createHash('sha256').update(JSON.stringify(body)).digest('hex'));
  assert.doesNotMatch(JSON.stringify(report),/private|Authorization|example\.invalid|https:/i);
  for(const [kind,count] of [['transaction',2],['step',3],['request',1]]) {
    assert.equal(report[kind].count,count);
    assert.equal(report[kind].passed,count);
    assert.equal(Object.values(report[kind].rtHist).reduce((a,b)=>a+b,0),count);
    assert.ok(report[kind].p95Ms>=0);
  }
  await writeFile(kpi,lines(rows.reverse()));
  assert.deepEqual(await externalReport(directory),report);
});

test('failed requests preserve classified failures without uploading error messages',async t=>{
  const {directory,errors}=await fixture(t,true);
  const report=await externalReport(directory);
  for(const kind of ['transaction','step','request']) assert.equal(report[kind].failedAssertion,1);
  assert.doesNotMatch(JSON.stringify(report),/Journey action failed|responseCode|responseMessage/);
  const text=await readFile(errors,'utf8');
  for(const invalid of ['',text+text,text.replaceAll('"responseCode":"400"','"responseCode":"401"'),text.replace('"sample_count":1','"sample_count":2')]) {
    await writeFile(errors,invalid);
    await assert.rejects(externalReport(directory));
  }
});

test('rejects duplicate, missing, inconsistent, forged, oversized and truncated evidence',async t=>{
  const {directory,kpi,rows}=await fixture(t);
  const first=rows[0];
  const replace=extra=>lines([{...first,...extra},...rows.slice(1)]);
  for(const invalid of ['',lines(rows).trimEnd(),'invalid private-value\n',lines(rows)+lines([first]),
    lines(rows.slice(1)),lines(rows.filter(r=>r.label!=='COMBINED')),
    lines(rows).replace('{','{"executor":"journey",'),
    lines(rows).replace('"rt_hist":{','"rt_hist":{"__proto__":1,'),
    lines(rows.filter(r=>r.sample_kind!=='step')),
    replace({count:0}),replace({sum_rt_ms:-1}),replace({rt_hist:{'0':999}}),
    replace({label:'private-fake'}),replace({runner_id:'managed'}),replace({executor:'other'}),
    replace({rt_hist:{'01':1}}),replace({label:'x'.repeat(70000)})]) {
    await writeFile(kpi,invalid);
    await assert.rejects(externalReport(directory),e=>!e.message.includes('private'));
  }
  await truncate(kpi,32*1024*1024);
  await assert.rejects(externalReport(directory));
});

test('rejects symlinks, hardlinks, and multiple runs in a directory',async t=>{
  const {directory,root,kpi,rows}=await fixture(t);
  const named=join(directory,'maxoperf-kpis.1.ldjson');
  await writeFile(named,lines(rows));
  await assert.rejects(externalReport(directory));
  await rm(named);
  const alias=join(root,'alias');
  await symlink(directory,alias,'dir');
  await assert.rejects(externalReport(alias));
  const other=join(root,'other');
  await rename(kpi,other);
  await symlink(other,kpi);
  await assert.rejects(externalReport(directory));
  await rm(kpi);
  await link(other,kpi);
  await assert.rejects(externalReport(directory));
});

test('saved writer preserves HDR bins, mixed outcomes and a literal COMBINED population',async t=>{
  const directory=await mkdtemp(join(process.cwd(),'.local-report-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const writer=await LdjsonWriter.create({directory,flushIntervalMs:0});
  const base={scenarioId:'svc',scenarioRef:'svc',executor:'journey',sampleKind:'transaction',
    label:'COMBINED',timestampMs:1000,outcome:'passed'};
  try {
    await writer.add({...base,elapsedMs:1310});
    await writer.add({...base,elapsedMs:2048});
    await writer.add({...base,elapsedMs:2050,outcome:'failed_error_code',
      error:{code:'STEP_FAILED',message:'private-failure'}});
    await writer.add({...base,timestampMs:2000,elapsedMs:1001});
  } finally {await writer.finalize();}
  const report=await externalReport(directory);
  assert.deepEqual(report.transaction,{count:4,passed:3,failedAssertion:0,failedErrorCode:1,
    rtHist:{1001:1,1310:1,2049:1,2051:1},p95Ms:2051,p99Ms:2051});
  assert.equal(report.buckets.length,3);
  assert.equal(report.step.p95Ms,null);
  assert.equal(report.request.p99Ms,null);
  assert.doesNotMatch(JSON.stringify(report),/private-failure|STEP_FAILED/);
});
