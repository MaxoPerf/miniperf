// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

// Fifty samples of 400 ms labelled X, replayed by the built CLI. No server, no scenario manifest.
async function replay(t,criteria,{managed=false,execution={}}={}){
  const dir=await mkdtemp(join(tmpdir(),'criteria-verdict-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const rows=Array.from({length:50},(_,i)=>`${1000+i*100},400,X,200,OK,true\n`);
  await writeFile(join(dir,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n'+rows.join(''));
  await writeFile(join(dir,'plan.json'),JSON.stringify({settings:{'artifacts-dir':'out','check-updates':false},
    execution:[{executor:'external-results-loader','data-file':'input.jtl',scenario:'x',...execution}],scenarios:{x:{}},
    ...(criteria.length&&{reporting:[{module:'passfail',criteria}]})}));
  const run=spawnSync(process.execPath,[resolve('dist/cli.js'),'plan.json'],{cwd:dir,encoding:'utf8',timeout:30000,
    env:{HOME:dir,PATH:process.env.PATH,...(managed&&{MAXOPERF_RUN_ID:randomUUID()})}});
  return {status:run.status,output:run.stdout+run.stderr};
}

test('the five wrong verdicts are right',async t=>{
  const wrong=[];
  for(const [rule,status] of [['p95 of X>=300ms',3],['p95 of X<=500ms',3],['p97>=300ms',3],['p97<300ms',0],['p95 of Nope>300ms',3]]){
    const run=await replay(t,[rule+', continue as failed']);
    if(run.status!==status) wrong.push(`${rule} exited ${run.status}, expected ${status}`);
  }
  assert.deepEqual(wrong,[]);
});

const missing=/Failure criterion 2 has no data: no transaction is named "Nope"\. Seen: X\. If the label may be absent, use the mapping form with optional: true\./;
const nope={subject:'hits',label:'Nope',condition:'>',threshold:0};

test('a label that never appeared fails locally, is skipped when optional and only warns on a managed runner',async t=>{
  for(const rule of ['hits of Nope>0','hits of Nope>0 for 2s']){
    const criteria=['hits<1',rule];
    const local=await replay(t,criteria);
    assert.equal(local.status,3,local.output);
    assert.match(local.output,missing);
    const managed=await replay(t,criteria,{managed:true});
    assert.equal(managed.status,0,managed.output);
    assert.match(managed.output,missing);
  }
  const optional=await replay(t,['hits<1',{...nope,optional:true}]);
  assert.equal(optional.status,0,optional.output);
  assert.match(optional.output,/Failure criterion 2 skipped: no transaction is named "Nope"/);
});

test('a notice-only rule with a missing label warns',async t=>{
  const run=await replay(t,['hits<1','hits of Nope>0, continue as non-failed']);
  assert.equal(run.status,0,run.output);
  assert.match(run.output,missing);
});

test('an early non-failing stop leaves a label it had not reached as a warning',async t=>{
  const run=await replay(t,['hits>0 for 1s, stop as non-failed','hits of Nope>0']);
  assert.equal(run.status,0,run.output);
  assert.match(run.output,missing);
});

test('a label measured only by another scenario is missing from a scoped rule',async t=>{
  const run=await replay(t,[],{execution:{criteria:['hits of X>100']}});
  assert.equal(run.status,0,run.output);
  const dir=await mkdtemp(join(tmpdir(),'criteria-scope-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const label of ['X','Y']) await writeFile(join(dir,label+'.jtl'),`timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,5,${label},200,OK,true\n`);
  await writeFile(join(dir,'plan.json'),JSON.stringify({settings:{'artifacts-dir':'out','check-updates':false},
    execution:[{executor:'external-results-loader','data-file':'X.jtl',scenario:'x',criteria:['hits of Y>100']},
      {executor:'external-results-loader','data-file':'Y.jtl',scenario:'y'}],scenarios:{x:{},y:{}}}));
  const scoped=spawnSync(process.execPath,[resolve('dist/cli.js'),'plan.json'],{cwd:dir,encoding:'utf8',timeout:30000,env:{HOME:dir,PATH:process.env.PATH}});
  assert.equal(scoped.status,3,scoped.stdout+scoped.stderr);
  assert.match(scoped.stdout+scoped.stderr,/no transaction is named "Y"\. Seen: X\./);
});

test('each report row carries the position the verdict names it by',async()=>{
  const {RunCriteria}=await import('../dist/run-criteria.js');
  const execution=(scenario,criteria)=>({settings:{scenario,criteria},scenario:{}});
  const criteria=new RunCriteria({
    reporting:[{module:'passfail',criteria:['hits<1']}],
    services:[{module:'monitoring',criteria:[{source:'queue',metric:'lag',above:'1s'}]}],
    executions:[execution('first',[]),execution('second',['hits>0'])],
  },()=>{});
  criteria.add({timestampMs:1000,scenarioId:'second',executor:'x',label:'a',sampleKind:'transaction',outcome:'passed',elapsedMs:5});
  criteria.addMonitoring({source:'queue',metric:'lag',value:1,unit:'milliseconds',ts:1000});
  let verdict;
  assert.throws(()=>criteria.finish(),error=>{verdict=error.position;return error.exitCode===3;});
  const rows=criteria.reports();
  assert.deepEqual(rows.map(row=>row.position),[{rule:1},{rule:1,execution:2},{rule:2}]);
  // monitor-results.json is written from these rows and keeps its fields.
  assert.ok(criteria.monitorReports().every(row=>!('number' in row)&&!('position' in row)));
  assert.deepEqual(rows.filter(row=>JSON.stringify(row.position)===JSON.stringify(verdict)).map(row=>[row.rule,row.triggered]),
    [['hits > 0',true]]);
});

test('junit marks an optional rule with an absent label as skipped, not as an error',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'criteria-junit-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,5,X,200,OK,true\n');
  await writeFile(join(dir,'plan.json'),JSON.stringify({settings:{'artifacts-dir':'out','check-updates':false},
    execution:[{executor:'external-results-loader','data-file':'input.jtl',scenario:'x'}],scenarios:{x:{}},
    reporting:[{module:'passfail',criteria:[{...nope,optional:true}]},{module:'junit-xml','data-source':'pass-fail',filename:'junit.xml'}]}));
  const run=spawnSync(process.execPath,[resolve('dist/cli.js'),'plan.json'],{cwd:dir,encoding:'utf8',timeout:30000,env:{HOME:dir,PATH:process.env.PATH}});
  assert.equal(run.status,0,run.stdout+run.stderr);
  const xml=await readFile(join(dir,'junit.xml'),'utf8').catch(()=>readFile(join(dir,'out','junit.xml'),'utf8'));
  assert.match(xml,/name="hits&gt;0"><skipped\/><\/testcase>/);
  assert.doesNotMatch(xml,/<error/);
});

test('only a missing label that fails the run is marked on its row',async()=>{
  const {RunCriteria}=await import('../dist/run-criteria.js');
  const rows=criteria=>{
    const run=new RunCriteria({services:[],executions:[],reporting:[{module:'passfail',criteria}]},()=>{});
    for(const second of [1,2]){
      run.add({timestampMs:second*1000,scenarioId:'s',executor:'x',label:'a',sampleKind:'transaction',outcome:'passed',elapsedMs:5});
      run.closeSecond(second*1000);
    }
    try { run.finish(); } catch(error) { assert.equal(error.exitCode,3); }
    return run.reports().map(row=>[row.missingLabel,row.missingFails,row.skipped]);
  };
  assert.deepEqual(rows(['hits of Nope>0',{...nope,optional:true}]),[['Nope',true,undefined],['Nope',undefined,true]]);
  // A second plain missing label would fail the run on its own, though the first one already won.
  assert.deepEqual(rows(['hits of Nope>0','hits of Other>0']).map(row=>row[1]),[true,true]);
  for(const action of ['stop as failed','stop as non-failed'])
    assert.deepEqual(rows(['hits>0 for 1s, '+action,'hits of Nope>0'])[1],['Nope',undefined,undefined],action);
});

test('labels in the missing-label message carry no control text, line break or query value, and are cut',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'criteria-hostile-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const label='"A\u001b]0;pwn\u0007\n::error::injected http://h/x?a=1&sig=SIGSECRET5 '+'y'.repeat(600)+'"';
  await writeFile(join(dir,'input.jtl'),`timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,5,${label},200,OK,true\n`);
  await writeFile(join(dir,'plan.json'),JSON.stringify({settings:{'artifacts-dir':'out','check-updates':false},
    execution:[{executor:'external-results-loader','data-file':'input.jtl',scenario:'x'}],scenarios:{x:{}},
    reporting:[{module:'passfail',criteria:[{subject:'hits',label:'Nope\n::warning::q',condition:'>',threshold:0}]}]}));
  const run=spawnSync(process.execPath,[resolve('dist/cli.js'),'plan.json'],{cwd:dir,encoding:'utf8',timeout:30000,env:{HOME:dir,PATH:process.env.PATH}});
  assert.equal(run.status,3,run.stdout+run.stderr);
  const log=await readFile(join(dir,'out','miniperf.log'),'utf8').catch(()=>'');
  const lines=(run.stdout+run.stderr+log).split('\n').filter(line=>line.includes('has no data'));
  assert.ok(lines.length,run.stdout+run.stderr);
  assert.ok(lines.some(line=>/Seen: A .*::error::injected http:\/\/h\/\S+ y+…\. .*optional: true\./.test(line)),lines.join('\n'));
  for(const line of lines){
    assert.doesNotMatch(line,/[\u001b\u0007]|SIGSECRET5|y{300}/);
  }
});
