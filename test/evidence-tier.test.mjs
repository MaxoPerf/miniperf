// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createEvidenceStore,readEvidence} from '../dist/evidence.js';
import {emitFailedExchange} from '../dist/executors/load/failed-exchange.js';
import {loadInspection} from '../dist/inspect.js';
import {inferVersion,validate} from '../dist/schemas/index.js';

const cli = resolve('dist/cli.js');
test('captures sharing a label and error retain independent roles by tier and native step', async t => {
  const dir = await mkdtemp(join(tmpdir(),'miniperf-evidence-tier-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const path = join(dir,'maxoperf-error-bodies.local.json');
  const store = createEvidenceStore({path,runnerId:'east',enabled:true});
  const scope = {executor:'native',scenarioId:'cart',scenarioRef:'Checkout'};
  const context = {emit(event){assert.equal(store.record(event.evidence),'accepted');}};
  const groups = [
    {marker:'legacy-txn',outcome:'failed_assertion'},
    {marker:'step-A',sampleKind:'step',stepLabel:'A',outcome:'failed_assertion'},
    {marker:'step-B',sampleKind:'step',stepLabel:'B',outcome:'failed_error_code'},
    {marker:'root-request',sampleKind:'request',outcome:'failed_error_code'},
    {marker:'request-A',sampleKind:'request',stepLabel:'A',outcome:'failed_assertion'},
  ];
  const kpis = [], errors = [];
  for (const {marker,sampleKind,stepLabel,outcome} of groups) {
    await emitFailedExchange(context,scope,{sampleKind,stepLabel,timestamp:100000,duration:7,label:'Shared',code:'503',
      message:'Unavailable',method:'GET',url:'/fixture',source:'fixture',status:503,requestHeaders:{},responseHeaders:{},
      requestBody:null,responseBody:marker});
    const id = {schema_version:1,timestamp:100,scenario_id:scope.scenarioId,scenario_ref:scope.scenarioRef,
      executor:scope.executor,label:'Shared',sample_kind:sampleKind ?? 'transaction',...(stepLabel && {step_label:stepLabel})};
    for (const selected of ['all',outcome]) kpis.push({...id,source_kind:'kpi',outcome:selected,count:1,
      min_rt_ms:7,max_rt_ms:7,sum_rt_ms:7,sumsq_rt_ms:49,rt_hist:{7:1}});
    errors.push({...id,source_kind:'error',aggregation:'1s',sample_count:1,responseCode:'503',responseMessage:'Unavailable',
      errorType:outcome==='failed_assertion' ? 'assertion' : 'error'});
  }
  await store.finish();
  const scopedPath = join(dir,'miniperf-scoped-error-bodies.v1.local.json');
  const historical = JSON.parse(await readFile(path,'utf8'));
  const scoped = JSON.parse(await readFile(scopedPath,'utf8'));
  assert.ok(historical.every(row=>!row.sample_kind));
  assert.ok(scoped.every(row=>row.sample_kind));
  const items = [...historical,...scoped];
  assert.deepEqual(readEvidence(path),items);
  assert.deepEqual(readEvidence(scopedPath),scoped);
  assert.equal(items.length,groups.length*3);
  for (const row of items) {
    for (const version of ['1.0.0','1.1.0','1.2.0']) assert.deepEqual(validate('error-body-item',version,row),[]);
    assert.equal(inferVersion('error-body-item',row), row.sample_kind ? '1.2.0' : '1.1.0');
  }
  await writeFile(join(dir,'maxoperf-kpis.ldjson'),kpis.map(x=>JSON.stringify(x)).join('\n')+'\n');
  await writeFile(join(dir,'maxoperf-errors.ldjson'),errors.map(x=>JSON.stringify(x)).join('\n')+'\n');
  const wrong = {...items.find(row=>row.sample_kind==='request'),step_label:'absent',response:{...items[0].response,body_text:'WRONG-STEP'}};
  await writeFile(scopedPath,JSON.stringify([...scoped,wrong]));
  for (const [tier,outcome,markers] of [
    [undefined,'all',['legacy-txn']], ['request','all',['root-request','request-A']],
    ['request','failed_error_code',['root-request']], ['request','failed_assertion',['request-A']],
    ['step','failed_assertion',['step-A']], ['step','failed_error_code',['step-B']], ['request','passed',[]],
  ]) {
    const args = ['inspect',dir,'--show-evidence','--filter='+outcome,...(tier ? ['--tier',tier] : [])];
    for (const plain of [false,true]) {
      const result = spawnSync(process.execPath,[cli,...args,...(plain ? ['--plain'] : [])],{encoding:'utf8',timeout:7000});
      assert.equal(result.status,0,result.stderr);
      const roles = plain ? result.stdout.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line)) : JSON.parse(result.stdout).evidence;
      assert.deepEqual(roles.map(row=>row.response.body_text),markers.flatMap(marker=>[marker,marker,marker]));
      assert.ok(roles.every(row=>row.evidence_match==='error_group'));
    }
  }
  const pty = spawnSync('python3',[resolve('test/fixtures/terminal-scope-pty.py'),process.execPath,cli,
    'inspect',dir,'--show-evidence','--tier=request','--filter=failed_assertion'],{
    encoding:'utf8',timeout:30000,input:JSON.stringify({size:[160,48],actions:[
      {expect:['SAVED','Requests:']},{key:'e',expect:['Matching error group','request-A']},
      {key:'w',expect:['Latest second','Exchanges require']},{key:'w',expect:['Last 30 seconds','Exchanges require']},
      {key:'w',expect:['Whole run','request-A']},{key:'a',expect:['Error-group roles: 3']},
    ]}),
  });
  assert.equal(pty.status,0,pty.stderr);
  assert.doesNotMatch(pty.stdout,/legacy-txn|root-request|WRONG-STEP|step-A|step-B/);
  const frames = JSON.parse(pty.stdout);
  for (const frame of [frames[2],frames[3],frames[5]]) assert.ok(!frame.includes('request-A'));
  assert.ok(validate('error-body-item','1.2.0',{...items[0],step_label:'ambiguous'}).length);
  await writeFile(scopedPath,JSON.stringify([historical[0]]));
  await assert.rejects(loadInspection(dir), /tier conflicts/);
  await writeFile(path,JSON.stringify([scoped[0]]));
  await writeFile(scopedPath,'[]');
  await assert.rejects(loadInspection(dir), /tier conflicts/);
  await rm(path);
  await assert.rejects(loadInspection(dir), /no matching historical/);
  await rm(scopedPath);
  await writeFile(join(dir,'miniperf-scoped-error-bodies.v2.local.json'),'[]');
  await assert.rejects(loadInspection(dir), /Unsupported scoped evidence stream version/);
});

test('canonical snapshots isolate old inspectors and survive a scoped final-write retry', async t => {
  const dir = await mkdtemp(join(tmpdir(),'miniperf-evidence-streams-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const path = join(dir,'maxoperf-error-bodies.local.json');
  const scopedPath = join(dir,'miniperf-scoped-error-bodies.v1.local.json');
  const kpis = [];
  for (const sample_kind of ['transaction','request']) {
    for (const outcome of ['all','failed_error_code']) {
      kpis.push({schema_version:1,source_kind:'kpi',scenario_id:'cart',scenario_ref:'cart',executor:'native',label:'Shared',
        timestamp:100,sample_kind,outcome,count:1,min_rt_ms:7,max_rt_ms:7,sum_rt_ms:7,sumsq_rt_ms:49,rt_hist:{7:1}});
    }
  }
  await writeFile(join(dir,'maxoperf-kpis.ldjson'),kpis.map(x=>JSON.stringify(x)).join('\n')+'\n');
  const entry = {scenario_id:'cart',scenario_ref:'cart',executor:'native',label_id:'shared',sample_label:'Shared',
    error_key:'503',response_code:'503',response_message:'Unavailable',capture_source:'native',timestamp:100000,duration_ms:7,
    request:{method:'GET',url:'/fixture'},response:{status:503,body:'legacy'}};
  for (const pattern of ['legacy','child','mixed']) {
    const store = createEvidenceStore({path,runnerId:'east',enabled:true});
    if (pattern!=='child') store.record(entry);
    if (pattern!=='legacy') store.record({...entry,sample_kind:'request',response:{...entry.response,body:'child'}});
    if (pattern==='child') {
      await mkdir(scopedPath);
      await assert.rejects(store.finish(),/EISDIR|ENOTEMPTY|EEXIST|EPERM/);
      assert.deepEqual(JSON.parse(await readFile(path,'utf8')),[]);
      assert.ok((await readdir(dir)).every(name=>!name.endsWith('.tmp')));
      await rm(scopedPath,{recursive:true});
    }
    await store.finish();
    const oldRows = JSON.parse(await readFile(path,'utf8'));
    assert.equal(oldRows.length,pattern==='child' ? 0 : 3);
    assert.ok(oldRows.every(row=>row.response.body_text==='legacy'));
    const snapshot = await loadInspection(dir);
    assert.equal(snapshot.evidence.length,pattern==='mixed' ? 6 : 3);
    if (pattern==='legacy') assert.ok(!(await readdir(dir)).includes('miniperf-scoped-error-bodies.v1.local.json'));
    else assert.equal((await stat(scopedPath)).mode & 0o777,0o600);
    const previousCli = process.env.MINIPERF_INSPECT_COMPAT_CLI;
    if (previousCli) {
      const old = spawnSync(process.execPath,[previousCli,'inspect',dir,'--show-evidence'],{encoding:'utf8',timeout:7000});
      assert.equal(old.status,0,old.stderr);
      const result = JSON.parse(old.stdout);
      assert.equal(result.summary.count,1);
      assert.deepEqual(result.evidence.map(row=>row.response.body_text),oldRows.map(row=>row.response.body_text));
    }
  }
  const reused = createEvidenceStore({path,runnerId:'east',enabled:true});
  reused.record(entry);
  await reused.finish();
  assert.deepEqual(JSON.parse(await readFile(scopedPath,'utf8')),[]);
  assert.equal(readEvidence(path).length,3);
});
