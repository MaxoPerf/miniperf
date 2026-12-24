// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {combineOutput} from '../dist/mixed-output.js';
import {summarizeKpiRows} from '../dist/kpi-rows.js';
import {RunCriteria} from '../dist/run-criteria.js';
import {inferVersion,validate} from '../dist/schemas/index.js';
import {createRunOutput} from '../dist/run-output.js';

const sample=(code,outcome='passed')=>({kind:'observation',timestampMs:1100,timestamp:1100,scenarioId:'cart',executor:'jmeter',label:'checkout',
  sampleKind:'transaction',outcome,elapsedMs:32,...(code!==undefined && {responseCode:code})});
async function capture(t,id,samples) {
  const dir=await mkdtemp(join(tmpdir(),'codes-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const output=await createRunOutput(dir,{},undefined,id,true);
  for(const event of samples) await output.accept(event);
  await output.finish();
  return {aggregate:output.aggregate,kpis:(await readFile(output.writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse),errors:[],untimed:[]};
}

test('complete opaque native codes merge across independent runners, preserving unavailable vs zero',async t=>{
  const opaque='Non HTTP response code: java.net.SocketTimeoutException';
  const a=await capture(t,'west',[sample('200'),sample('__proto__'),sample(opaque,'failed_error_code')]);
  const b=await capture(t,'east',[sample('constructor'),sample('200')]);
  const expected=Object.fromEntries([['200',2],['__proto__',1],['constructor',1],[opaque,1]]);
  for(const row of [...a.kpis,...b.kpis]){
    assert.equal(inferVersion('scenario-kpi',row),'1.5.0');
    assert.deepEqual(validate('scenario-kpi','1.5.0',row),[]);
    assert.equal(Object.values(row.response_code_counts).reduce((sum,n)=>sum+n,0),row.count);
  }
  const combined=combineOutput(a,b,'west',true);
  assert.deepEqual(summarizeKpiRows(combined.kpis).responseCodes,expected);
  a.aggregate.addHistoricalRows(b.kpis.map(row=>({...row,runner_id:'east'})),[]);
  assert.deepEqual(a.aggregate.snapshot().responseCodes,expected);
  const old=b.kpis.map(({response_code_counts,...row})=>({...row,runner_id:'old'}));
  const [{value:legacy}]=JSON.parse(await readFile('schemas/fixtures/scenario-kpi-concurrency.json','utf8'));
  assert.equal(inferVersion('scenario-kpi',legacy),'1.4.0');
  assert.equal(summarizeKpiRows([legacy]).responseCodes,null);
  const population=[...a.kpis,...old];
  assert.equal(summarizeKpiRows(population).responseCodes,null);
  assert.equal(summarizeKpiRows(combineOutput(a,{...b,kpis:old},'west',true).kpis).responseCodes,null);
  const plan={services:[],executions:[],reporting:[{module:'passfail',criteria:['rc599=0, continue as non-failed']}]};
  for(const [rows,unavailable] of [[combined.kpis,false],[population,true]]){
    const criteria=new RunCriteria(plan,()=>{});
    criteria.addHistoricalRows(rows,[]);
    criteria.finish();
    assert.deepEqual([criteria.reports()[0].triggered,criteria.reports()[0].unavailable],[!unavailable,unavailable]);
  }
  const incomplete=await capture(t,'west',[sample('503','failed_error_code'),sample(undefined)]);
  const all=incomplete.kpis.find(row=>row.label==='checkout' && row.outcome==='all');
  assert.equal(Object.hasOwn(all,'response_code_counts'),false);
  assert.deepEqual(summarizeKpiRows(incomplete.kpis,{outcome:'failed_error_code'}).responseCodes,{503:1});
  const parent=a.kpis.find(row=>row.label==='checkout' && row.outcome==='all');
  const allOutcomes=a.kpis.filter(row=>row.label==='checkout' && row.outcome!=='all');
  const {response_code_counts,...blendedWithoutCodes}=parent;
  assert.deepEqual(summarizeKpiRows([blendedWithoutCodes,...allOutcomes]).responseCodes,response_code_counts);
  const failure=a.kpis.find(row=>row.label==='checkout' && row.outcome==='failed_error_code');
  assert.deepEqual(summarizeKpiRows([parent,failure],{outcome:'passed'}).responseCodes, Object.fromEntries([['200',1],['__proto__',1]]));
  for (const invalid of [{},null,[],{200:2},{200:-1,503:4},{200:0.5,503:2.5}]) {
    const bad={...parent,response_code_counts:invalid};
    assert.ok(validate('scenario-kpi','1.5.0',bad).length);
    assert.throws(()=>summarizeKpiRows([bad]),/response-code/i);
  }
  assert.throws(()=>summarizeKpiRows([parent,{...failure,response_code_counts:{501:1}}]),/blended distribution/);
  const scrubbed=await capture(t,'private',[sample('token=first'),sample('token=second')]);
  assert.deepEqual(scrubbed.aggregate.snapshot().responseCodes,{'token: ********':2});
  assert.equal(JSON.stringify(scrubbed.kpis).includes('token=first'),false);
});

test('native k6 200, accepted 418 and failed 503 give identical live and saved code predicates',
  {skip:!process.env.MINIPERF_K6_PATH},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'k6-status-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.url);res.writeHead(Number(req.url.slice(1)));res.end('fixture');});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const script=join(dir,'native.js'),origin='http://127.0.0.1:'+server.address().port;
  await writeFile(script,"import http from 'k6/http'; export default function(){ for(const status of [200,418,503]) http.get(__ENV.ORIGIN+'/'+status,{tags:{name:'checkout'},responseCallback:http.expectedStatuses(200,418)}); }");
  const criteria=['rc200=1','rc418=1','rc503=1','rc5*=1','rc599=0','succ=2','fail=1','hits=3'].map(text=>text+', continue as failed');
  const statuses={200:1,418:1,503:1};
  for(const phase of ['live','saved']){
    const out=join(dir,phase),xml=join(out,'junit.xml');
    const config={settings:{'artifacts-dir':out,captureErrorBodies:false},scenarios:{x:{script}},
      execution:phase==='live'?{executor:'k6',scenario:'x',env:{ORIGIN:origin}}:{executor:'external-results-loader','data-file':join(dir,'live','maxoperf-kpis.ldjson')},
      reporting:[{module:'passfail',criteria},{module:'junit-xml','data-source':'pass-fail',filename:xml}]};
    const path=join(dir,phase+'.json');await writeFile(path,JSON.stringify(config));
    await assert.rejects(promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n',path],{cwd:dir,timeout:30000}),error=>{
      assert.equal(error.code,3,error.stderr+error.stdout);return true;
    });
    const report=await readFile(xml,'utf8');
    assert.equal((report.match(/type="pass\/fail criteria triggered"/g)??[]).length,criteria.length,report);
    const rows=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(summarizeKpiRows(rows).responseCodes,statuses);
    assert.deepEqual(summarizeKpiRows(rows,{outcome:'passed'}).responseCodes,{200:1,418:1});
    assert.deepEqual(summarizeKpiRows(rows,{outcome:'failed_error_code'}).responseCodes,{503:1});
  }
  assert.deepEqual(hits,['/200','/418','/503']);
});
