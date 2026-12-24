// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {parse,stringify} from 'yaml';
import {SharedState} from '../dist/journey/variables.js';
import {runJourney,startJourneyCoordinator} from '@maxoperf/miniperf';

const exec=promisify(execFile);
const cli=resolve('dist/cli.js');
const unix={timeout:65000,skip:process.platform==='win32'};
const runId='demo',runnerIds=['worker-0','worker-1'];

async function fixture(t,{failure=false,authorize,customSteps}={}){
  const root=await mkdtemp(resolve('.shared-'));
  const traffic=[];
  const server=createServer((req,res)=>{traffic.push(req.url);res.end('ok');});
  let hub;
  t.after(async()=>{
    server.closeAllConnections();
    server.close();
    try { await hub?.close(); }
    finally { await rm(root,{recursive:true,force:true}); }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const target='http://127.0.0.1:'+server.address().port;
  const request=path=>({request:{url:target+path}});
  const meet=()=>({barrier:{name:'handoff',count:2,timeout:'10s'}});
  const steps=[
    // An invalid credential must fail even before the first explicit shared action.
    request('/start/${shared.seed}/${user.id}'),
    {increment:{name:'shared.total'},save:'ticket'},
    meet(),
    request('/counter/${ticket}/${shared.total}'),
    {if:'user.id == 1',then:[
      {push:{queue:'orders',value:{owner:'${user.id}',quantity:'${shared.total}'}}},
      {await:{variable:'shared.receipt',timeout:'10s'},save:'reply'},
      request('/received/${reply}'),
      {publish:{name:'shared.confirmed',value:'yes'}},
    ],else:[
      {pop:{queue:'orders',timeout:'10s'},save:'order'},
      {assert:'order.owner == 1 && order.quantity == 42'},
      {publish:{name:'shared.receipt',value:'${order.owner}-to-${user.id}'}},
    ]},
    meet(),
    request('/done/${user.id}/${shared.receipt}/${shared.total}/${shared.confirmed}'),
  ];
  const manifestPath=join(root,'assignment.json');
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{
    executor:'http',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000001',artifactStem:'00-scn-0000000001',
  }]}));
  await writeFile(join(root,'shop.yaml'),stringify({
    variables:{shared:{seed:'open',total:40}},
    execution:[{scenario:'shop',executor:'http',concurrency:failure?4:2,iterations:1}],
    scenarios:{shop:{steps:customSteps??(failure?[
      {barrier:{name:'begin',count:4,timeout:'20s'}},
      {if:'user.id == 1',then:[{assert:'user.id == 2'}],else:[
        {pop:{queue:'unfilled',timeout:'60s'}},request('/unexpected'),
      ]},
    ]:steps)}},
  }));
  const options={cwd:root,timeout:30000,killSignal:'SIGKILL',signal:t.signal};
  await exec(process.execPath,[cli,'compile','shop.yaml'],options);
  hub=await startJourneyCoordinator({runId,runnerIds,directory:root,authorize});
  const worker=(index,token=hub.tokens[index])=>exec(process.execPath,[
    cli,'run','shop.yaml','--json','--frozen','--worker-partition',index+'/2','--output','out-'+index,
  ],{...options,env:{
    ...process.env,MAXOPERF_RUN_ID:runId,MAXOPERF_RUNNER_ID:runnerIds[index],
    MAXOPERF_SCENARIO_MANIFEST:manifestPath,MAXOPERF_SHARED_SOCKET:hub.path,MAXOPERF_SHARED_TOKEN:token,
  }});
  const local=()=>exec(process.execPath,[cli,'run','shop.yaml','--json','--frozen','--output','out-local'],options);
  return {local,worker,traffic,hub,root,file:join(root,'shop.yaml'),manifestPath};
}

test('two frozen CLI partitions share counters, barrier generations and a queue handoff',unix,async t=>{
  const {local,worker,traffic}=await fixture(t);
  assert.equal(JSON.parse((await local()).stdout).completed,2);
  const localTraffic=traffic.splice(0);
  const runs=await Promise.allSettled([worker(0),worker(1)]);
  for(const run of runs){
    if(run.status==='rejected')throw run.reason;
    const report=JSON.parse(run.value.stdout);
    assert.equal(report.users,1);
    assert.equal(report.completed,1);
  }
  assert.deepEqual([...traffic].sort(),localTraffic.sort());
  assert.deepEqual(traffic.slice(0,2).sort(),['/start/open/1','/start/open/2']);
  assert.deepEqual(traffic.slice(2,5).sort(),['/counter/41/42','/counter/42/42','/received/1-to-2']);
  assert.deepEqual(traffic.slice(5).sort(),['/done/1/1-to-2/42/yes','/done/2/1-to-2/42/yes']);
});

test('reusing another worker token fails before any target traffic',unix,async t=>{
  const {worker,traffic,hub}=await fixture(t);
  await assert.rejects(worker(0,hub.tokens[1]),error=>{
    assert.equal(error.code,1);
    assert.match(error.stderr,/Shared coordinator unavailable or assignment rejected/i);
    for(const token of hub.tokens)assert.ok(!(error.stdout+error.stderr).includes(token));
    return true;
  });
  assert.deepEqual(traffic,[]);
});

test('one failed user interrupts its sibling and remote queue readers',unix,async t=>{
  const {local,worker,traffic}=await fixture(t,{failure:true});
  const runs=await Promise.allSettled([local(),worker(0),worker(1)]);
  assert.match(runs[0].reason?.stderr??'',/Assertion failed/);
  for(const run of runs){
    assert.equal(run.status,'rejected');
    assert.equal(run.reason.code,1,run.reason.stderr);
    assert.match(run.reason.stderr,/Assertion failed|Shared coordinator/);
  }
  assert.deepEqual(traffic,[]);
});

test('the frozen CLI rejects an oversized queue item locally and on two partitions',unix,async t=>{
  const {local,worker}=await fixture(t,{customSteps:[
    {push:{queue:'orders',value:'é'.repeat(32768)}},
  ]});
  const [single,...workers]=await Promise.allSettled([local(),worker(0),worker(1)]);
  assert.equal(single.reason?.code,1);
  assert.match(single.reason.stderr,/Shared state capacity exceeded/);
  for(const result of workers){
    assert.equal(result.reason?.code,1);
    assert.match(result.reason.stderr,/Shared operation rejected|Shared coordinator/);
  }
});

test('canceling a reader interrupts the shared run and a fresh run starts empty',unix,async t=>{
  const {file,manifestPath,root,hub}=await fixture(t,{customSteps:[
    {increment:{name:'seen'},save:'ticket'},
    {assert:'ticket <= 2'},
    {push:{queue:'orders',value:'current'}},
    {pop:{queue:'orders'},save:'item'},
    {assert:'item == "current"'},
    {barrier:{name:'read',count:2}},
    {push:{queue:'orders',value:'stale'}},
    {if:'env.WAIT == "yes"',then:[{pop:{queue:'empty',timeout:'60s'}}]},
  ]});
  const pop=SharedState.prototype.pop;
  let waiting=0;
  let cancel;
  t.mock.method(SharedState.prototype,'pop',function(name,...args){
    const read=pop.call(this,name,...args);
    if(name==='empty'&&++waiting===2)cancel.abort();
    return read;
  });
  for(const mode of ['local','workers']){
    cancel=new AbortController();
    waiting=0;
    const runs=await Promise.allSettled((mode==='workers'?runnerIds:[undefined]).map((runnerId,index)=>
      runJourney(file,{frozen:true,directory:join(root,mode+index),env:{WAIT:'yes'},
        signal:index?t.signal:AbortSignal.any([t.signal,cancel.signal]),
        assignment:runnerId?{runId,runnerId,manifestPath,partition:{index,count:2},
          shared:{path:hub.path,token:hub.tokens[index]}}:undefined})));
    assert.equal(waiting,2,mode);
    assert.equal(runs[0].reason?.name,'AbortError');
    if(mode==='workers')assert.match(runs[1].reason?.message??'',/Shared coordinator/);
  }
  const retry=await runJourney(file,{frozen:true,directory:join(root,'retry'),env:{WAIT:'no'},signal:t.signal});
  assert.equal(retry.completed,2);
});

test('shared plans keep a single-worker fleet ceiling without a managed coordinator',async t=>{
  const {inspectFrozenPlan}=await import('../dist/journey/api.js');
  const plan=await inspectFrozenPlan(resolve('examples/api/journey/shared-workers.yaml'),t.signal);
  assert.equal(plan.coordination,'shared-v1');
  const args=[cli,'plan',resolve('examples/api/journey/shared-workers.yaml')];
  const options={signal:t.signal,timeout:30000};
  const {stdout}=await exec(process.execPath,args,options);
  assert.match(stdout,/Shared state .*one managed worker/);
  const json=await exec(process.execPath,[...args,'--json'],options);
  assert.equal(JSON.parse(json.stdout).scenarios[0].coordination,plan.coordination);
  assert.equal(plan.users,2);
  assert.equal(plan.maxWorkers,1);
  assert.equal(plan.coordinatedMaxWorkers,2);
});

test('inspection distinguishes shared state from literal payload keys and one-user limits',async t=>{
  const {planJourney,packJourney,previewJourneyBundle,inspectFrozenJourneyBundle}=await import('@maxoperf/miniperf');
  const root=await mkdtemp(resolve('.shared-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  for(const [name,variables,step,expected] of [
    ['declared',{shared:{item:'private-value'}},{assert:true},'shared-v1'],
    ['nested',{}, {if:false,then:[{repeat:2,steps:[{push:{queue:'private-orders',value:1}}]}]},'shared-v1'],
    ['literal',{}, {request:{url:'https://example.invalid/',method:'POST',json:{push:'private-value'}}},undefined],
    ['single',{}, {assert:true},undefined]
  ]){
    const users=name==='single'?1:2;
    await writeFile(file,stringify({variables,execution:[{scenario:'shop',concurrency:users,iterations:1}],
      scenarios:{shop:{steps:[step]}}}));
    const scenario=planJourney(file)[0];
    assert.equal(scenario.coordination,expected,name);
    const {revision}=previewJourneyBundle(file);
    const output=join(root,name+'.json');
    await packJourney(file,output,revision);
    const {plan}=await inspectFrozenJourneyBundle(output,revision);
    assert.equal(plan.coordination,expected,name);
    assert.equal(plan.maxWorkers,expected?1:users,name);
    assert.equal(plan.coordinatedMaxWorkers,expected?users:undefined,name);
    assert.doesNotMatch(JSON.stringify({scenario,plan}),/private-/);
  }
});

test('coordinated capacity follows the smallest execution and includes browser partitions',async t=>{
  const {inspectFrozenPlan}=await import('../dist/journey/api.js');
  const root=await mkdtemp(resolve('.shared-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  for(const users of [1,3,7]){
    await writeFile(file,stringify({variables:{shared:{seed:0}},execution:[
      {scenario:'first',concurrency:2,iterations:1},
      {scenario:'second',concurrency:users,iterations:1}],
      scenarios:{first:{browsers:['chrome','firefox'],steps:[{assert:true}]},second:{steps:[{assert:true}]}}}));
    const plan=await inspectFrozenPlan(file,t.signal);
    assert.equal(plan.maxWorkers,1);
    assert.equal(plan.coordinatedMaxWorkers,users>1?Math.min(4,users):undefined);
  }
});

test('read-only inspection binds the frozen project and assignment to both workers at admission',unix,async t=>{
  const {inspectJourneyCoordinationDigest,compileJourney}=await import('@maxoperf/miniperf');
  const joins=[];
  let approved;
  const {worker,traffic,root,file,manifestPath}=await fixture(t,{
    authorize:async ({phase,runnerId,digest})=>{
      if(phase==='join')joins.push([runnerId,digest]);
      return digest===approved;
    },
  });
  const inspect=()=>inspectJourneyCoordinationDigest(file,manifestPath,t.signal);
  const files=async()=>(await readdir(root,{recursive:true})).sort();
  const yaml=await readFile(file,'utf8');
  const assignment=await readFile(manifestPath,'utf8');
  // A supervisor stages its approved copy independently from the worker directory.
  const staged=await mkdtemp(join(root,'review-'));
  const stagedFile=join(staged,'shop.yaml'),stagedManifest=join(staged,'assignment.json');
  await writeFile(stagedFile,yaml);
  await writeFile(stagedManifest,assignment);
  const before=await files();
  approved=await inspectJourneyCoordinationDigest(stagedFile,stagedManifest,t.signal);
  assert.match(approved,/^[a-f0-9]{64}$/);
  assert.equal(await inspect(),approved);
  assert.equal(await readFile(file,'utf8'),yaml);
  assert.equal(await readFile(manifestPath,'utf8'),assignment);
  assert.deepEqual(await files(),before);

  const manifest=JSON.parse(assignment);
  const entry=manifest.scenarios[0];
  entry.scenarioRef='another-shop';
  await writeFile(manifestPath,JSON.stringify(manifest));
  await assert.rejects(inspect(),/manifest/i);
  Object.assign(entry,{scenarioRef:'shop',scenarioId:'scn-0000000002',artifactStem:'00-scn-0000000002'});
  await writeFile(manifestPath,JSON.stringify(manifest));
  const reassigned=await inspect();
  await writeFile(manifestPath,assignment);

  const edit=async change=>{
    const project=parse(yaml);
    change(project);
    await writeFile(file,stringify(project));
    await compileJourney(file,{signal:t.signal});
    return inspect();
  };
  const changedStep=await edit(project=>{project.scenarios.shop.steps[0].request.url+='/changed';});
  const changedDefault=await edit(project=>{project.variables.shared.total=41;});
  assert.equal(new Set([approved,reassigned,changedStep,changedDefault]).size,4);
  await writeFile(file,yaml);
  await compileJourney(file,{signal:t.signal});
  assert.equal(await inspect(),approved);
  assert.deepEqual(traffic,[]);
  assert.deepEqual(joins,[]);

  const runs=await Promise.allSettled([worker(0),worker(1)]);
  for(const run of runs){
    if(run.status==='rejected')throw run.reason;
    assert.equal(JSON.parse(run.value.stdout).completed,1);
  }
  assert.deepEqual(joins.sort(),runnerIds.map(id=>[id,approved]));
  assert.equal(traffic.length,7);
});
