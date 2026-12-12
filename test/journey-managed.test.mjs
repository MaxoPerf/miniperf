import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {mkdtemp,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';

async function fixture(t){
  const root=await mkdtemp(join(process.cwd(),'.assignment-'));
  const traffic=[];
  const server=createServer((req,res)=>{traffic.push(req.url);res.end('ok');});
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
    {cwd:root,env:{...process.env,MAXOPERF_RUN_ID:assignment.runId,MAXOPERF_RUNNER_ID:assignment.runnerId,MAXOPERF_SCENARIO_MANIFEST:manifestPath,...env}});
  const rows=async lane=>(await readFile(join(directory,'maxoperf-'+lane+'.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  return {root,project,file,entries,traffic,put,cli,rows,options:{assignment,directory,signal:new AbortController().signal}};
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
