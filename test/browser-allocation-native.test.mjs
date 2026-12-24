// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileJourney,runJourney} from '@maxoperf/miniperf';

test('Chrome and Firefox execute the same scenario with distinct user budgets',{
  timeout:180000,skip:process.env.MINIPERF_WAIT_BROWSER!=='firefox'&&'Set MINIPERF_WAIT_BROWSER=firefox where Chrome and Playwright Firefox are installed',
},async t=>{
  const root=await mkdtemp(join(tmpdir(),'browser-allocation-'));
  const traffic=[];
  const server=createServer((req,res)=>{
    if(!req.url.startsWith('/books/'))return res.writeHead(204).end();
    const browser=req.headers['user-agent'].match(/Firefox|Chrome/)?.[0];
    traffic.push([req.url,browser]);
    res.writeHead(200,{'content-type':'text/html'}).end('<strong>Bookshop</strong>');
  });
  t.after(async()=>{
    server.closeAllConnections();
    server.close();
    await rm(root,{recursive:true,force:true});
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const file=join(root,'shop.yaml');
  // Cold Chrome on a loaded CI runner can exceed the 15s default launch budget.
  await writeFile(file,`browser: {timeout: 45s}
execution:
  - {scenario: library, browser: chrome, concurrency: 2}
  - {scenario: library, browser: firefox}
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:${server.address().port}/books/\${user.id}
      - ai: Confirm the Bookshop title
`);
  let decisions=0;
  await compileJourney(file,{signal:t.signal,compileProvider:{compile:async()=>{
    decisions++;
    return [{assertText:{css:'strong',expected:'Bookshop'}}];
  }}});
  assert.equal(decisions,1,'one instruction shared by both executions');
  const manifestPath=join(root,'assignment.json');
  const scenarios=[0,1].map(executionIndex=>{
    const scenarioId='scn-000000000'+(executionIndex+1);
    return {executionIndex,scenarioId,scenarioRef:'library',executor:'journey',artifactStem:'0'+executionIndex+'-'+scenarioId};
  });
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios}));
  for(const managed of [false,true]){
    traffic.length=0;
    const directory=join(root,managed?'managed':'local');
    const assignment=managed?{runId:'books',runnerId:'worker',manifestPath}:undefined;
    const result=await runJourney(file,{frozen:true,directory,assignment,signal:t.signal});
    assert.equal(result.users,3);
    assert.equal(result.completed,3);
    assert.equal(result.failed,0);
    assert.deepEqual(traffic.sort(),[['/books/1','Chrome'],['/books/2','Chrome'],['/books/3','Firefox']]);
    if(managed){
      const rows=(await readFile(join(directory,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
      for(const {scenarioId,executionIndex} of scenarios){
        const steps=rows.filter(r=>r.scenario_id===scenarioId&&r.label==='library'&&r.sample_kind==='step'&&r.outcome==='passed');
        assert.equal(steps.reduce((n,r)=>n+r.count,0),executionIndex?2:4);
      }
    }
  }
});
