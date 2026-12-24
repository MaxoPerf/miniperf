// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {stringify} from 'yaml';

const {MINIPERF_TEST_CHROME:chrome,MINIPERF_NATIVE_K6_BINARY:k6}=process.env;
const cli=resolve('dist/cli.js');
const exec=promisify(execFile);

test('one partition drains in flight while Chrome, HTTP and a sibling k6 assignment finish exactly once',{
  timeout:60000,skip:!chrome||!k6||process.platform==='win32',
},async t=>{
  const root=await mkdtemp(join(tmpdir(),'drain-'));
  const jobs=[],seen=[],held=[],sessionErrors=[],ready=Promise.withResolvers();
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico'){res.writeHead(204).end();return;}
    seen.push(req.method+' '+req.url);
    const visit=/^\/(?:web|api)\/(\d+)\/(\d+)$/.exec(req.url);
    if(visit){
      const [,id,iteration]=visit;
      const expected=iteration==='1'?undefined:'session='+id+'-'+(Number(iteration)-1);
      if(req.headers.cookie!==expected)sessionErrors.push(req.url);
      res.setHeader('Set-Cookie','session='+id+'-'+iteration+'; Path=/');
    }
    if(req.url.startsWith('/commit/')){
      res.writeHead(200).end('ok');
      return;
    }
    res.setHeader('content-type','text/html');
    if(held.length<5){
      held.push(res);
      if(held.length===5)ready.resolve();
    }else res.end('<strong>Ready</strong>');
  });
  t.after(async()=>{
    server.closeAllConnections();
    server.close();
    for(const job of jobs)job.child.kill('SIGTERM');
    await Promise.allSettled(jobs);
    await rm(root,{recursive:true,force:true});
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const origin='http://127.0.0.1:'+server.address().port;
  const save=async(name,value)=>{
    const path=join(root,name);
    await writeFile(path,JSON.stringify(value));
    return path;
  };
  const names=['web','api'];
  const manifest=await save('manifest.json',{version:1,scenarios:names.map((scenarioRef,executionIndex)=>{
    const scenarioId='scn-000000000'+(executionIndex+1);
    return {scenarioId,scenarioRef,executor:executionIndex?'http':'journey',executionIndex,artifactStem:'0'+executionIndex+'-'+scenarioId};
  })});
  const key='/${user.id}/${iteration.id}';
  const commit={request:{method:'POST',url:origin+'/commit'+key}};
  const file=join(root,'shop.yaml');
  await writeFile(file,stringify({
    browser:{executablePath:chrome,timeout:'20s'},
    execution:names.map((scenario,i)=>({scenario,executor:i?'http':'journey',concurrency:2,iterations:3})),
    scenarios:{
      web:{steps:[{go:origin+'/web'+key},{assertText:{css:'strong',expected:'Ready'}},commit]},
      api:{steps:[{request:{url:origin+'/api'+key}},structuredClone(commit)]},
    },
  }));
  const external=await save('load.json',{
    settings:{artifactsDir:join(root,'external')},modules:{k6:{path:k6}},
    execution:[{executor:'k6',scenario:'audit',iterations:1,concurrency:1}],
    scenarios:{audit:{script:'audit.js'}},
  });
  await writeFile(join(root,'audit.js'),"import http from 'k6/http';export default function(){http.get('"+origin+"/audit');}");
  const loadManifest=await save('external.json',{version:1,scenarios:[{
    scenarioId:'scn-0000000003',scenarioRef:'audit',executor:'k6',executionIndex:0,artifactStem:'00-scn-0000000003',
  }]});
  function launch(args,assignment,index){
    const job=exec(process.execPath,[cli,...args],{cwd:root,timeout:40000,signal:t.signal,env:{...process.env,
      MAXOPERF_RUN_ID:'mixed',MAXOPERF_RUNNER_ID:'worker-'+index,MAXOPERF_SCENARIO_MANIFEST:assignment}});
    jobs.push(job);
    return job;
  }
  for(const i of [0,1])launch(['run',file,'--json','--trust-tools','--frozen','--worker-partition',i+'/2','--output','out-'+i],manifest,i);
  launch(['-n','-q',external],loadManifest,1);
  const early=Promise.race(jobs).then(()=>assert.fail('worker exited before all five requests were in flight'));
  await Promise.race([early,ready.promise]);
  assert.ok(jobs[0].child.kill('SIGINT'));
  await Promise.race([early,delay(300)]);
  for(const res of held)res.end('<strong>Ready</strong>');
  const results=await Promise.all(jobs);
  assert.deepEqual(sessionErrors,[],'the surviving worker must keep its own sessions');
  async function samples(report,scenario){
    const text=await readFile(join(report.directory,'maxoperf-kpis.ldjson'),'utf8');
    const requests=text.trim().split('\n').map(line=>JSON.parse(line)).filter(row=>
      row.scenario_ref===scenario&&row.label===scenario&&row.sample_kind==='request');
    const totals=requests.filter(row=>row.outcome==='all');
    assert.ok(totals.every(row=>row.fail===0&&row.succ===row.count));
    const passed=requests.filter(row=>row.outcome==='passed').reduce((n,r)=>n+r.count,0);
    assert.equal(totals.reduce((n,r)=>n+r.count,0),passed);
    return passed;
  }
  const survivor={};
  const externalRows=(await readFile(join(root,'external','maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const audit=externalRows.filter(row=>row.scenario_id==='scn-0000000003'&&row.scenario_ref==='audit'&&row.sample_kind==='transaction'&&
    row.label===origin+'/audit'&&row.outcome==='passed');
  assert.equal(audit.reduce((n,r)=>n+r.count,0),1);
  const expected=['GET /audit'];
  for(const i of [0,1]){
    const report=JSON.parse(results[i].stdout);
    assert.equal(report.completed,i?6:2);
    assert.equal(report.failed,0);
    assert.equal(Boolean(report.drained),!i);
    for(const user of [1+i,3+i]){
      const scenario=user<3?'web':'api';
      const count=i?3:1;
      for(let iteration=1;iteration<=count;iteration++){
        expected.push('GET /'+scenario+'/'+user+'/'+iteration,'POST /commit/'+user+'/'+iteration);
      }
      const actual=await samples(report,scenario);
      assert.equal(actual,count*(scenario==='web'?1:2));
      if(i)survivor[scenario]=actual;
    }
  }
  assert.deepEqual(seen.sort(),expected.sort());

  // With no drain, both local user slots must match the survivor's full workload.
  seen.length=0;
  const local=exec(process.execPath,[cli,'run',file,'--trust-tools','--frozen','--json','--output','local'],
    {cwd:root,timeout:30000,signal:t.signal});
  jobs.push(local);
  const report=JSON.parse((await local).stdout);
  assert.equal(report.completed,12);
  assert.equal(report.failed,0);
  for(const name of names)assert.equal(await samples(report,name),2*survivor[name]);
  const all=[];
  for(let id=1;id<=4;id++)for(let iteration=1;iteration<=3;iteration++){
    const suffix='/'+id+'/'+iteration;
    all.push('GET /'+(id<3?'web':'api')+suffix,'POST /commit'+suffix);
  }
  assert.deepEqual(sessionErrors,[],'local users must keep independent sessions');
  assert.deepEqual(seen.sort(),all.sort());
});
