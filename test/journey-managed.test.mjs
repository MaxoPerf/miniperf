// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {mkdtemp,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';
import {reader,readerEnv} from './helpers-reader.mjs';

async function fixture(t){
  const {env:base}=await readerEnv(t);
  const root=await mkdtemp(join(process.cwd(),'.assignment-'));
  const traffic=[];
  const server=createServer((req,res)=>{traffic.push(req.url);res.setHeader('X-Result','ok');res.end('ok');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.close();return rm(root,{recursive:true,force:true});});
  const file=join(root,'shop.yaml'),directory=join(root,'out'),manifestPath=join(root,'assignment.json');
  const assignment={runId:'run-1',runnerId:'worker-1',manifestPath};
  const entries=['http','journey'].map((executor,executionIndex)=>{
    const scenarioId='scn-000000000'+executionIndex;
    return {executor,executionIndex,scenarioId,scenarioRef:'shop',artifactStem:'0'+executionIndex+'-'+scenarioId};
  });
  const put=rows=>writeFile(manifestPath,JSON.stringify({version:1,scenarios:rows}));
  await put([...entries].reverse());
  const project={execution:entries.map(({executor})=>({executor,scenario:'shop'})),
    scenarios:{shop:{steps:[{request:{url:'http://127.0.0.1:'+server.address().port+'/${run.id}'}}]}}};
  await writeFile(file,stringify(project));
  const cli=(env,...flags)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run',file,'--json','--output',directory,...flags],
    {cwd:root,env:{...base,MAXOPERF_RUN_ID:assignment.runId,MAXOPERF_RUNNER_ID:assignment.runnerId,MAXOPERF_SCENARIO_MANIFEST:manifestPath,...env}});
  const rows=async lane=>(await readFile(join(directory,'maxoperf-'+lane+'.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  return {root,env:base,project,file,entries,traffic,put,cli,rows,options:{assignment,directory,signal:new AbortController().signal}};
}

test('managed CLI binds reordered assignments to repeated references and preserves run scope',async t=>{
  const {cli,traffic,rows,entries}=await fixture(t);
  const {stdout}=await cli({},'--frozen');
  assert.equal(JSON.parse(stdout).completed,2);
  assert.deepEqual(traffic,['/run-1','/run-1']);
  const kpis=await rows('kpis');
  assert.deepEqual(new Set(kpis.map(r=>r.scenario_id)),new Set(entries.map(e=>e.scenarioId)));
  for(const row of kpis){
    assert.equal(row.scenario_ref,'shop');
    assert.equal(row.source_kind,'kpi');
    assert.equal(row.executor,entries.find(e=>e.scenarioId===row.scenario_id).executor);
    assert.equal(row.outcome_segments,undefined);
  }
});

test('SDK binds failed request and transaction error rows to their assignments',async t=>{
  const {options,project,file,rows,entries}=await fixture(t);
  project.scenarios.shop.steps[0].request.assert={status:201};
  await writeFile(file,stringify(project));
  await assert.rejects(runJourney(file,options),/status/i);
  const errors=await rows('errors');
  assert.deepEqual(new Set(errors.map(r=>r.scenario_id)),new Set(entries.map(e=>e.scenarioId)));
  assert.ok(errors.every(r=>r.source_kind==='error'&&r.scenario_ref==='shop'&&entries.some(e=>e.scenarioId===r.scenario_id&&e.executor===r.executor)));
});

test('partial, filtered or mismatched assignments stop before compilation and execution',async t=>{
  const {cli,project,traffic,root,file,options,entries:[a,b],put}=await fixture(t);
  await assert.rejects(cli({MAXOPERF_RUNNER_ID:undefined}),/invalid managed/i);
  await assert.rejects(cli({MAXOPERF_RUN_ID:'../bad'}),/invalid managed/i);
  await assert.rejects(cli({},'--scenario','shop'),/all assigned/);
  project.scenarios.shop.steps.push({ai:'Choose cart'});
  await writeFile(file,stringify(project));
  let calls=0;
  for(const rows of [[a],[a,a],[a,{...b,scenarioRef:'other'}],[a,{...b,executor:'http'}],
    [a,{...b,artifactStem:'03-'+b.scenarioId}],[a,{...b,scenarioId:'wrong',artifactStem:'01-wrong'}],[a,{...b,executionIndex:2}]]){
    await put(rows);
    await assert.rejects(runJourney(file,{...options,provider:{compile:async()=>{calls++;return [];}}}),/manifest/i);
  }
  assert.equal(calls,0);
  assert.deepEqual(traffic,[]);
  assert.deepEqual((await readdir(root)).sort(),['assignment.json','shop.yaml']);
});

// feature: cliFlags/worker-partition
test('two managed workers stripe global IDs and unique rows over odd plans without doubling traffic',async t=>{
  const {project,file,traffic,options,cli}=await fixture(t);
  project.execution.forEach(row=>Object.assign(row,{concurrency:3,iterations:2}));
  project.datasets={accounts:{rows:Array.from({length:6},(_,i)=>({name:'acct'+(i+1)}))}};
  project.scenarios.shop.steps[0].request.url+='/${user.id}/${data.accounts.name}';
  await writeFile(file,stringify(project));
  const [first,second]=await Promise.all([
    cli({},'--frozen','--worker-partition','0/2'),
    runJourney(file,{...options,directory:join(options.directory,'second'),frozen:true,
      assignment:{...options.assignment,runnerId:'worker-2',partition:{index:1,count:2}}})
  ]);
  for(const result of [JSON.parse(first.stdout),second]){
    assert.equal(result.users,3);
    assert.equal(result.completed,6);
  }
  assert.deepEqual(traffic.sort(),Array.from({length:6},(_,i)=>Array(2).fill('/run-1/'+(i+1)+'/acct'+(i+1))).flat());
});

test('fixed iterations use the same CSV and generated rows locally and across uneven workers',async t=>{
  const {root,env,project,file,traffic,options,cli}=await fixture(t);
  Object.assign(project.execution[0],{concurrency:3,iterations:2});
  Object.assign(project.execution[1],{concurrency:2,iterations:3});
  await writeFile(join(root,'orders.csv'),'order\n'+Array.from({length:12},(_,i)=>'order'+(i+1)).join('\n'));
  project.datasets={
    accounts:{generate:{id:'${row.id}'}},
    orders:{file:'orders.csv',allocation:'unique-per-iteration'},
    serial:{generate:{id:'${row.id}'},allocation:'unique-per-iteration'},
  };
  project.scenarios.shop.steps[0].request.url+='/${user.id}/${iteration.id}/${data.accounts.id}/${data.orders.order}/${data.serial.id}';
  await writeFile(file,stringify(project));
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile',file],{cwd:root,env});
  const expected=[];
  for(const [offset,size,rounds,start] of [[0,3,2,0],[3,2,3,6]]){
    for(let i=0;i<rounds;i++)for(let j=1;j<=size;j++){
      const id=offset+j,row=start+i*size+j;
      expected.push([id,i+1,id,'order'+row,row].join('/'));
    }
  }
  const observed=()=>traffic.splice(0).map(path=>path.split('/').slice(2).join('/')).sort();
  const settled=await Promise.allSettled([
    cli({},'--frozen','--worker-partition','0/2'),
    runJourney(file,{...options,directory:join(root,'second'),frozen:true,
      assignment:{...options.assignment,runnerId:'worker-2',partition:{index:1,count:2}}})
  ]);
  for(const result of settled)if(result.status==='rejected')throw result.reason;
  assert.deepEqual(observed(),expected.sort());
  await runJourney(file,{directory:join(root,'local'),frozen:true,signal:options.signal});
  assert.deepEqual(observed(),expected);
});

test('reject invalid or unsafe partitions before dispatching any user',async t=>{
  const {cli,traffic,project,file}=await fixture(t);
  const split=(value='0/2',...flags)=>cli({},'--frozen','--worker-partition',value,...flags);
  for(const value of ['2/2','1/0','-1/3','0/1','0','00/2','1.2/3'])
    await assert.rejects(split(value),/partition/i);
  await assert.rejects(cli({},'--worker-partition','0/2'),/frozen/i);
  await assert.rejects(split(),/exceeds users/i);
  project.execution.forEach(row=>row.concurrency=2);
  for(const change of [{arrivalRate:2},{duration:'1s'},{'ramp-up':'1s'}]){
    await writeFile(file,stringify({...project,execution:project.execution.map(row=>({...row,...change}))}));
    await assert.rejects(split(),/shared release/i);
  }
  await writeFile(file,stringify({...project,variables:{shared:{stock:2}}}));
  await assert.rejects(split(),/shared state/i);
  project.scenarios.shop.steps.push({barrier:{name:'stock',count:2}});
  await writeFile(file,stringify(project));
  await assert.rejects(split(),/single worker/i);
  assert.deepEqual(traffic,[]);
});

test('managed per-user HTTP extractions persist then reset without sharing or replaying requests',async t=>{
  const {project,file,traffic,options}=await fixture(t);
  project.variablesLifetime='virtualUser';
  project.variables={status:'start'};
  project.execution[0].iterations=2;
  const shop=project.scenarios.shop;
  const base=shop.steps[0].request.url;
  shop.steps=[{request:{url:base+'/${user.id}/${status}'}},{resetVariables:['status']},
    {request:{url:base+'/${user.id}/${status}',extract:{status:{header:'X-Result'}}}}];
  await writeFile(file,stringify(project));
  await runJourney(file,options);
  assert.deepEqual(traffic.sort(),['/run-1/1/ok','/run-1/1/start','/run-1/1/start','/run-1/1/start','/run-1/2/start','/run-1/2/start']);
  traffic.length=0;
  shop.steps[1].resetVariables=['data'];
  await writeFile(file,stringify(project));
  await assert.rejects(runJourney(file,options),/resetVariables/);
  assert.deepEqual(traffic,[]);
});

test('changing variable lifetime invalidates reviewed actions before traffic',async t=>{
  const {project,file,traffic,options}=await fixture(t);
  project.scenarios.shop.steps.push({ai:'Click CSS #continue'});
  await writeFile(file,stringify(project));
  const {compileJourney}=await import('@maxoperf/miniperf');
  await compileJourney(file,{signal:options.signal,provider:reader});
  project.variablesLifetime='virtualUser';
  await writeFile(file,stringify(project));
  await assert.rejects(runJourney(file,{...options,frozen:true}),/stale/);
  project.variablesLifetime='acrossUsers';
  await writeFile(file,stringify(project));
  await assert.rejects(runJourney(file,options),/variablesLifetime/);
  assert.deepEqual(traffic,[]);
});

test('two timed workers share release, global ramp positions, rate and duration',async t=>{
  const {project,file,traffic,options,root,entries,put}=await fixture(t);
  await put([entries[0]]);
  project.scenarios.shop.steps[0].request.url+='/${user.id}';
  project.execution=[{...project.execution[0],concurrency:4,'ramp-up':'2s',arrivalRate:2,duration:'2900ms'}];
  await writeFile(file,stringify(project));
  const releasedAtUnixMs=Date.now()+300;
  const jobs=[0,1].map(index=>runJourney(file,{...options,frozen:true,directory:join(root,'part'+index),
    assignment:{...options.assignment,runnerId:'worker-'+index,partition:{index,count:2},releasedAtUnixMs}}));
  await new Promise(resolve=>setTimeout(resolve,100));
  assert.deepEqual(traffic,[]);
  const reports=await Promise.all(jobs);
  assert.deepEqual(reports.map(r=>r.completed),[3,3]);
  assert.ok(Date.now()>=releasedAtUnixMs+2800);
  assert.equal(traffic.length,6);
  assert.deepEqual(traffic.map(path=>Number(path.split('/').pop())%2),[1,0,1,0,1,0]);
});

test('timed worker rejects missing, stale and invalid release clocks before traffic',async t=>{
  const {project,file,traffic,options,cli}=await fixture(t);
  for(const plan of project.execution)Object.assign(plan,{concurrency:2,duration:'1s'});
  await writeFile(file,stringify(project));
  for(const releasedAtUnixMs of [undefined,0,-1,1.5,NaN,Date.now()-2000,Date.now()+3600000]){
    await assert.rejects(runJourney(file,{...options,frozen:true,assignment:{...options.assignment,
      partition:{index:0,count:2},releasedAtUnixMs}}),/release/i);
  }
  await assert.rejects(cli({MAXOPERF_RUN_START_RELEASED_AT:'1e3'},'--frozen','--worker-partition','0/2'),/release/i);
  assert.deepEqual(traffic,[]);
});

// integration feature: stepActions/repeat
test('repeat counters write decimal strings, preserve the last value and preflight invalid bounds', async t=>{
  const {project,file,traffic,options,entries,put}=await fixture(t);
  await put([entries[0]]);
  project.execution.length=1;
  const base=project.scenarios.shop.steps[0].request.url;
  const get=path=>({request:{url:base+'/'+path}});
  const loop={repeat:3,counter:{name:'n',start:5,step:-2},steps:[
    {if:'n === "3"',then:[get('middle')],else:[get('${n}')]}
  ]};
  const steps=[get('start'),loop,{repeat:0,counter:{name:'n',start:10},steps:[get('never')]},get('end-${n}')];
  project.scenarios.shop.steps=steps;
  for(const counter of [{name:'loop',start:1},{name:'n',start:1,step:0},{name:'n',start:1.5},
    {name:'n',start:Number.MAX_SAFE_INTEGER},{name:'n',start:0,other:'bad'}]){
    steps[1]={...loop,counter};
    await writeFile(file,stringify(project));
    await assert.rejects(runJourney(file,options),/counter|variable/i);
    assert.deepEqual(traffic,[]);
  }
  steps[1]=loop;
  await writeFile(file,stringify(project));
  await runJourney(file,options);
  assert.deepEqual(traffic,['/run-1/start','/run-1/5','/run-1/middle','/run-1/1','/run-1/end-1']);
});

test('broker-bound workers require release and allow frozen partition replay without overrides',async t=>{
  const {project,file,traffic,options}=await fixture(t);
  project.execution.forEach(row=>Object.assign(row,{concurrency:2,iterations:1}));
  await writeFile(file,stringify(project));
  const assignment={...options.assignment,partition:{index:0,count:2},broker:{path:'unused',handshake:'a'.repeat(64)}};
  const replay=extra=>runJourney(file,{...options,frozen:true,assignment,...extra});
  await assert.rejects(replay({}),/release|isolated frozen/i);
  assignment.releasedAtUnixMs=Date.now();
  await assert.rejects(replay({trustTools:true}),/isolated frozen/);
  assert.deepEqual(traffic,[]);
  assert.equal((await replay({})).completed,2);
  assert.deepEqual(traffic,['/run-1','/run-1']);
});

test('invalid or mismatched managed trace metadata stops before traffic and stays out of errors',async t=>{
  const {traffic,cli}=await fixture(t);
  for (const raw of ['PRIVATE_VALUE',JSON.stringify({v:1,samplePercent:100,
    baggage:'maxoperf.run_id=PRIVATE_VALUE,maxoperf.test_id=test-1',tracestate:'maxoperf=PRIVATE_VALUE'})]) {
    await assert.rejects(cli({MAXOPERF_TRACE_HEADERS:raw},'--frozen'),error=>{
      assert.match(error.stderr+error.stdout,/trace/i);
      assert.doesNotMatch(error.stderr+error.stdout,/PRIVATE_VALUE/);
      return true;
    });
  }
  assert.deepEqual(traffic,[]);
});

test('fixed plans reject short datasets before dispatch and permit explicit reuse',async t=>{
  const {project,file,traffic,options}=await fixture(t);
  const {inspectFrozenPlan}=await import('../dist/journey/api.js');
  project.execution[0].iterations=2;
  project.datasets={orders:{rows:[{id:1},{id:2}],allocation:'unique-per-iteration'}};
  project.scenarios.shop.steps[0].request.url+='/${user.id}/${iteration.id}/${data.orders.id}';
  await writeFile(file,stringify(project));
  const short=/Dataset exhausted: orders needs 3 rows, found 2/;
  await assert.rejects(inspectFrozenPlan(file,options.signal),short);
  await assert.rejects(runJourney(file,options),short);
  assert.deepEqual(traffic,[]);
  project.datasets.orders.exhaustion='reuse';
  await writeFile(file,stringify(project));
  await inspectFrozenPlan(file,options.signal);
  await runJourney(file,options);
  assert.deepEqual(traffic.sort(),['/run-1/1/1/1','/run-1/1/2/2','/run-1/2/1/1']);
});

test('the published dataset example keeps each reader and assigns six distinct tickets',async t=>{
  const {root,options}=await fixture(t);
  const hits=[];
  const target=createServer((req,res)=>{
    hits.push([req.headers['x-reader'],req.headers['x-ticket']].join('/'));
    res.end('ok');
  });
  await new Promise(done=>target.listen(0,'127.0.0.1',done));
  t.after(()=>target.close());
  const file=join(root,'datasets.yaml');
  const example=await readFile('examples/api/journey/datasets.yaml','utf8');
  await writeFile(file,example.replace('41417',String(target.address().port)));
  await runJourney(file,{directory:options.directory,signal:options.signal});
  assert.deepEqual(hits.sort(),['Ada/visit-1','Ada/visit-4','Lee/visit-3','Lee/visit-6','Sam/visit-2','Sam/visit-5']);
});

test('fixed plans reserve one dataset row per browser slot and iteration',async t=>{
  const {project,file,traffic,options}=await fixture(t);
  project.execution=[{scenario:'shop',iterations:2,concurrency:2}];
  project.scenarios.shop.browsers=['chromium','firefox'];
  project.scenarios.shop.steps[0].request.url+='/${user.id}/${iteration.id}/${data.visits.id}';
  project.datasets={visits:{allocation:'unique-per-iteration',rows:Array.from({length:7},(_,i)=>({id:i+1}))}};
  await writeFile(file,stringify(project));
  const local={directory:options.directory,signal:options.signal};
  await assert.rejects(runJourney(file,local),/needs 8 rows, found 7/);
  assert.deepEqual(traffic,[]);
  project.datasets.visits.rows.push({id:8});
  await writeFile(file,stringify(project));
  await runJourney(file,local);
  assert.deepEqual(traffic.map(path=>path.split('/').slice(2).join('/')).sort(),
    ['1/1/1','1/2/5','2/1/2','2/2/6','3/1/3','3/2/7','4/1/4','4/2/8']);
});
