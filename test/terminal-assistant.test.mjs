import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cp,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const path=relative=>fileURLToPath(new URL(relative,import.meta.url));
function drive(args,spec,dir) {
  const proc=spawnSync('python3',[path('./fixtures/terminal-scope-pty.py'),process.execPath,path('../dist/cli.js'),...args],
    {cwd:dir,input:JSON.stringify(spec),encoding:'utf8',timeout:30000,maxBuffer:512*1024,
     env:{...process.env,NO_COLOR:'1',HOME:dir,NODE_OPTIONS:'--import='+pathToFileURL(join(dir,'offline.mjs')).href}});
  assert.equal(proc.status,0,proc.stderr);
  return JSON.parse(proc.stdout);
}
async function project(t) {
  const dir=await mkdtemp(join(tmpdir(),'explain-selected-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'network-attempts'),'');
  await writeFile(join(dir,'offline.mjs'),`import net from 'node:net'; import {appendFileSync} from 'node:fs';
net.Socket.prototype.connect=function(){appendFileSync(new URL('network-attempts',import.meta.url),'connect\\n');throw Error('Network disabled for this test');};`);
  return dir;
}

test('saved PTY explains the selected scenario and window using histogram cohorts and body-free exchange roles',
  {timeout:40000},async t=>{
  const dir=await project(t), saved=join(dir,'saved');
  await cp(path('./fixtures/inspect-manifest'),saved,{recursive:true});
  const file=join(saved,'maxoperf-kpis.01-scn-0000000002.ldjson');
  const data=await readFile(file,'utf8');
  const row=JSON.parse(data.split('\n')[0]);
  const extra={schema_version:1,source_kind:'kpi',scenario_id:row.scenario_id,scenario_ref:row.scenario_ref,
    executor:row.executor,label:row.label,sample_kind:'transaction',step_label:'',timestamp:row.timestamp-1,
    count:1,sum_rt_ms:10,sumsq_rt_ms:100,min_rt_ms:10,max_rt_ms:10,rt_hist:{10:1}};
  const kpis=data+['all','passed'].map(outcome=>JSON.stringify({...extra,outcome})).join('\n')+'\n';
  await writeFile(file,kpis);
  const evidenceFile=join(saved,'maxoperf-error-bodies.browser.json');
  const evidence=JSON.parse(await readFile(evidenceFile,'utf8'));
  for(const item of evidence){item.response.body_text='PRIVATE-EXCHANGE';item.response.body_bytes=16;}
  await writeFile(evidenceFile,JSON.stringify(evidence));
  const actions=[
    {expect:['SAVED','Selected scenario / catalog']},{key:'?',expect:['Keyboard help']},
    {key:'explain',expect:['Explain the selected scope']},{key:'\x1b',expect:['SAVED']},
    {key:'j',expect:['Selected scenario / checkout']},
    {key:'a',expect:['Explain / checkout','All: 2 samples · p95 533 ms','Passed: 1 sample · p95 10 ms','523 ms higher','1 assertion · 0 error-code','Related roles: 3']},
    {key:'f',expect:['Explain / checkout','Selected: 1 sample','0 known failures','Passed: 1 sample · p95 10 ms']},
    {key:'w',expect:['Latest second','Selected: 0 samples','All: 1 sample · p95 533 ms','Passed: 0 samples · p95 unavailable']},
    {resize:[60,24],expect:['Explain / checkout','Passed: 0 samples']},
    {key:'\x1b',expect:['Selected scenario / checkout','Transactions: Passed']},
  ];
  const frames=drive(['inspect',saved,'--show-evidence'],{size:[120,32],actions},dir);
  for(const frame of frames.slice(5,9))assert.doesNotMatch(frame,/PRIVATE-EXCHANGE|checkout\.invalid|User-Agent|Request body:/);
  assert.equal(await readFile(file,'utf8'),kpis);
  assert.equal(await readFile(join(dir,'network-attempts'),'utf8'),'');
  const explain=spawnSync(process.execPath,[path('../dist/cli.js'),'assistant','explain','--results',file.slice(dir.length+1)],{cwd:dir,encoding:'utf8',timeout:8000});
  assert.equal(explain.status,0,explain.stderr);
  const answer=JSON.parse(explain.stdout).results.explanation;
  assert.deepEqual(answer.all,{count:2,p95Ms:533});assert.deepEqual(answer.passed,{count:1,p95Ms:10});
  assert.equal(answer.knownFailures,1);
});

test('live YAML terminal explains current observations and leaves stop confirmation under user control',
  {timeout:35000},async t=>{
  const dir=await project(t);
  await writeFile(join(dir,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success,failureMessage\n100000,10,read,200,OK,true,\n');
  const execution={executor:'external-results-loader','data-file':'input.jtl',scenario:{'data-file':'input.jtl'}};
  await writeFile(join(dir,'run.json'),JSON.stringify({settings:{'artifacts-dir':'out'},execution:[
    {...execution,'scenario-ref':'live','scenario-id':'live'},{...execution,delay:'60s','scenario-id':'later'}]}));
  const frames=drive(['-n','run.json'],{size:[100,28],exitKeys:'qy',exitCode:1,actions:[
    {expect:['RUNNING','Selected scenario / live','1 sample']},
    {key:'a',expect:['Explain / live','Passed: 1 sample · p95 10 ms','0 known failures']},
    {key:'q',expect:['Stop the running test?']},{key:'n',expect:['Explain / live']},
  ]},dir);
  assert.ok(frames.every(frame=>!frame.includes('provider request')));
  assert.equal(await readFile(join(dir,'network-attempts'),'utf8'),'');
});

test('a blended historical scope keeps an unavailable passed p95 distinct from zero',async()=>{
  const {ResultAggregator}=await import('../dist/results.js');
  const {explainResultScope}=await import('../dist/assistant/result-explanation.js');
  const agg=new ResultAggregator();
  agg.addHistoricalRows([{schema_version:1,source_kind:'kpi',scenario_id:'a',scenario_ref:'cart',executor:'fixture',
    timestamp:42,label:'cart',count:1,sum_rt_ms:0,sumsq_rt_ms:0,min_rt_ms:0,max_rt_ms:0,rt_hist:{0:1}}]);
  const answer=explainResultScope(scope=>agg.snapshot(scope),{scenarioId:'a',outcome:'passed'});
  assert.deepEqual(answer.all,{count:1,p95Ms:0});
  assert.deepEqual(answer.passed,{count:null,p95Ms:null});
  assert.equal(answer.p95DifferenceMs,null);
  assert.equal(answer.failures,null);
});
