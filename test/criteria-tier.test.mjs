// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';
import {RunCriteria} from '../dist/run-criteria.js';
import {parseCriterion} from '../dist/criteria.js';
import {createRunOutput} from '../dist/run-output.js';

const rule = (tier,subject,threshold,extra={}) => ({tier,subject,condition:'=',threshold,stop:false,fail:false,...extra});
const observed = (scenarioId,sampleKind,outcome,responseCode) => ({
  kind:'observation', timestamp:1100,timestampMs:1100,scenarioId,executor:'fixture',sampleKind,
  stepLabel:sampleKind==='step'?'confirm':undefined,label:'cart',outcome,elapsedMs:11,responseCode,
});

test('each closed-second and cumulative rule selects exactly one scoped tier live and in saved reports',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'criteria-tiers-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const plan={services:[],reporting:[{module:'passfail',criteria:[
    'hits=1, continue as non-failed',rule('step','hits',2),rule('request','hits',3),
    rule('request','fail','33%',{condition:'>',label:'cart',timeframe:'1s',logic:'over'}),
    rule('step','fail',0),rule('request','hits',0,{label:'absent'}),
  ]}],executions:[{settings:{scenario:'one',criteria:[rule('request','hits',2)]},scenario:{criteria:[rule('step','hits',1)]}}]};
  const live=new RunCriteria(plan,()=>{});
  const out=await createRunOutput(dir,{},live,'worker',true);
  for (const data of [['one','transaction','passed'],['one','step','passed'],['two','step','passed'],
    ['one','request','passed','200'],['one','request','failed_error_code','503'],['two','request','passed','200']]) {
    await out.accept(observed(...data));
  }
  await out.finish();
  live.finish();
  const expected=[[true,false],[true,false],[true,false],[true,false],[true,false],[false,true],[true,false],[true,false]];
  const verdicts=criteria=>criteria.reports().map(r=>[r.triggered,r.unavailable]);
  assert.deepEqual(verdicts(live),expected);
  const rows=(await readFile(out.writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(rows.some(row=>row.label==='COMBINED'));
  const replay=new RunCriteria(plan,()=>{});
  replay.addHistoricalRows(rows,[]);
  replay.closeSecond(1000);
  replay.finish();
  assert.deepEqual(verdicts(replay),expected);
  assert.equal(parseCriterion('fail>0').tier,'transaction');
  assert.throws(()=>parseCriterion(rule('all','hits',1)),/tier/);
});

test('a rule without a tier judges Locust requests, live and in saved rows',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'criteria-locust-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const failing={subject:'fail',condition:'>',threshold:0,stop:false};
  const plan={services:[],executions:[],reporting:[{module:'passfail',criteria:[
    failing,{...failing,threshold:'0%'},{...failing,tier:'request'},{...failing,tier:'step'}]}]};
  const live=new RunCriteria(plan,()=>{});
  const out=await createRunOutput(dir,{},live,'worker',true);
  await out.accept({...observed('one','request','failed_assertion','200'),executor:'locust'});
  await out.finish();
  assert.throws(()=>live.finish(),{exitCode:3});
  assert.deepEqual(live.reports().map(r=>[r.triggered,r.unavailable]),[[true,false],[true,false],[true,false],[false,true]]);
  const saved=new RunCriteria(plan,()=>{});
  saved.addHistoricalRows((await readFile(out.writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse),[]);
  assert.throws(()=>saved.finish(),{exitCode:3});
  // Other executors keep the documented behaviour: their requests are not transactions.
  const other=new RunCriteria({...plan,reporting:[{module:'passfail',criteria:['fail>0']}]},()=>{});
  other.add({...observed('one','request','failed_error_code','503'),executor:'vegeta',timestampMs:1000});
  assert.doesNotThrow(()=>other.finish());
});

test('transaction p100 uses the native HDR lower bound and other tiers use their measured millisecond bin',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'criteria-hdr-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const tiers=['transaction','step','request'];
  const plan={services:[],executions:[],reporting:[{module:'passfail',criteria:tiers.map(tier=>
    rule(tier,'p100',tier==='transaction'?'2048ms':'2049ms'))}]};
  const live=new RunCriteria(plan,()=>{});
  const out=await createRunOutput(dir,{},live,'runner',true);
  for (const tier of tiers) await out.accept({...observed('scope',tier,'passed','200'),elapsedMs:2049});
  await out.finish();
  live.finish();
  const saved=new RunCriteria(plan,()=>{});
  saved.addHistoricalRows((await readFile(out.writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse),[]);
  saved.finish();
  for (const criteria of [live,saved]) assert.deepEqual(criteria.reports().map(r=>r.triggered),[true,true,true]);
});

test('real Vegeta request failure exits 3 through YAML and saved replay', {skip:!process.env.MINIPERF_VEGETA_PATH},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'vegeta-tier-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.url);res.writeHead(req.url==='/bad'?503:200);res.end('ok');});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const url='http://127.0.0.1:'+server.address().port;
  const criterion=rule('request','fail',1,{label:'checkout',fail:true,message:'Failed checkout request'});
  const config={settings:{'artifacts-dir':join(dir,'live')},execution:[{executor:'vegeta',scenario:'x',throughput:2,'hold-for':'1s'}],
    scenarios:{x:{requests:[{url:url+'/ok',label:'checkout'},{url:url+'/bad',label:'checkout'}],criteria:[criterion]}}};
  async function run(expected) {
    await writeFile(join(dir,'run.yml'),stringify(config));
    let code=0,log='';
    try {const result=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','--exclude-failed-transactions','run.yml'],{cwd:dir,env:{...process.env,HOME:dir},timeout:20000}); log=result.stdout+result.stderr;}
    catch(error){code=error.code;log=error.stdout+error.stderr;}
    assert.equal(code,expected,log);
    if(expected===3)assert.match(log,/Failed checkout request/);
  }
  await run(3);
  assert.deepEqual(hits,['/ok','/bad']);
  const path=join(dir,'live','maxoperf-kpis.ldjson');
  const rows=(await readFile(path,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows.filter(row=>row.label==='checkout' && (!row.outcome || row.outcome==='all')).reduce((n,row)=>n+row.count,0),2);
  config.execution=[{executor:'external-results-loader','data-file':path}];delete config.scenarios;
  config.settings['artifacts-dir']=join(dir,'saved');
  config.reporting=[{module:'passfail',criteria:[criterion]}];
  await run(3);
  config.settings['artifacts-dir']=join(dir,'default');
  config.reporting[0].criteria=['fail>0'];
  await run(0);
  assert.deepEqual(hits,['/ok','/bad']);
});
