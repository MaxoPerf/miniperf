// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {SharedState} from '../dist/journey/variables.js';
import {ActiveControlRegistry,runJourney,planJourney,startJourneyCoordinator} from '@maxoperf/miniperf';

async function fixture(t,execution={},browser=false,project={},afterRequest=[]) {
  const root=await mkdtemp(join(tmpdir(),'resize-'));
  const signal=new AbortController();
  const hits=[];
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico'){res.writeHead(204).end();return;}
    res.setHeader('Content-Type','text/html');
    const [,id,iteration]=req.url.split('/');
    res.setHeader('Set-Cookie','session='+id+'; Path=/');
    hits.push({id:Number(id),iteration:Number(iteration),cookie:req.headers.cookie,row:req.headers['x-row'],res});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const file=join(root,'shop.yaml');
  const url='http://127.0.0.1:'+server.address().port+'/${user.id}/${iteration.id}';
  await writeFile(file,JSON.stringify({...project,...(browser?{browser:{executablePath:process.env.MINIPERF_TEST_CHROME,timeout:'15s'}}:{}),execution:[{scenario:'cart',concurrency:4,initialConcurrency:2,duration:'20s',...execution}],
    scenarios:{cart:{steps:[browser?{go:url}:{request:{url}},...afterRequest]}}}));
  const runs=[];
  t.after(async()=>{
    signal.abort();
    server.closeAllConnections();
    server.close();
    await Promise.allSettled(runs);
    await rm(root,{recursive:true,force:true});
  });
  async function start(index=0,count=1,hub){
    const outcomes=[];
    const runnerId=count===1?'local':'worker-'+index;
    const controls=new ActiveControlRegistry({runId:'demo',sessionId:'session'});
    const manifestPath=join(root,'manifest-'+index+'.json');
    const scenarioId='scn-0000000001';
    await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executionIndex:0,scenarioId,scenarioRef:'cart',
      executor:'journey',artifactStem:'00-'+scenarioId}]}));
    const assignment=count===1?undefined:{manifestPath,runnerId,runId:'demo',partition:{index,count},releasedAtUnixMs:release};
    if(hub)assignment.shared={path:hub.path,token:hub.tokens[index]};
    const run=runJourney(file,{...(hub&&{drainGraceMs:250,onJourneyOutcome:e=>outcomes.push(e)}),trustTools:browser,frozen:true,signal:signal.signal,directory:join(root,runnerId),controls,assignment});
    runs.push(run);
    let revision=0;
    async function send(kind,target,deadlineMs=2000){
      const [row]=controls.targets();
      return controls.command(row.actorId,{kind,runId:'demo',sessionId:'session',correlationId:'cmd-'+revision,
        previousRevision:revision,revision:++revision,selector:{runnerId,scenarioId:row.scenarioId},target,deadlineMs,
        ...(kind==='concurrency'?{unit:'virtual-users'}:{})});
    }
    return {controls,run,send,outcomes,resize:(n,ms)=>send('concurrency',n,ms)};
  }
  const release=Date.now()+100;
  async function wait(n){
    await Promise.race([...runs.map(run=>run.then(()=>assert.fail('early exit'))),(async()=>{
      for(let i=0;i<(browser?5000:500)&&hits.length<n&&!signal.signal.aborted;i++)await delay(5);
    })()]);
    assert.equal(hits.length,n);
  }
  return {file,hits,start,wait,cancel:()=>signal.abort()};
}

test('live resize drains held sessions, keeps survivors and restarts fresh after zero',{timeout:15000},async t=>{
  const {hits,start,wait}=await fixture(t);
  const {run,send,resize,controls}=await start();
  await wait(2);
  assert.equal((await resize(5)).status,'rejected');
  assert.equal((await resize(4)).observed.active,4);
  await wait(4);
  assert.deepEqual(hits.map(h=>h.id).sort(),[1,2,3,4]);
  const late=await resize(1,80);
  assert.equal(late.status,'timeout');
  await controls.refreshSnapshots();
  const [{observed}]=controls.targets();
  assert.equal(observed.active,4);
  assert.equal(observed.draining,3);
  assert.equal(observed.target,1);
  for(const h of hits)h.res.end();
  await wait(5);
  assert.equal(hits[4].id,1);
  assert.equal(hits[4].cookie,'session=1');
  assert.equal(hits[4].iteration,2);
  const down=resize(0);
  await delay(50);
  hits[4].res.end();
  assert.equal((await down).observed.active,0);
  await delay(80);
  assert.equal(hits.length,5);
  assert.equal((await resize(1)).status,'applied');
  await wait(6);
  assert.equal(hits[5].cookie,undefined);
  assert.equal(hits[5].iteration,1);
  assert.ok(hits[5].id>4);
  await send('stop');
  hits[5].res.end();
  assert.equal((await run).completed,6);
});

test('two managed partitions respect local ceilings and keep global user IDs unique',{timeout:15000},async t=>{
  const {start,hits,wait}=await fixture(t);
  const workers=await Promise.all([start(0,2),start(1,2)]);
  await wait(2);
  assert.equal((await workers[1].resize(3)).status,'rejected');
  await workers[0].resize(2);
  await wait(3);
  assert.deepEqual(hits.map(h=>h.id).sort(),[1,2,3]);
  await Promise.all(workers.map(w=>w.send('stop')));
  for(const h of hits)h.res.end();
  assert.deepEqual((await Promise.all(workers.map(w=>w.run))).map(r=>r.completed),[2,1]);
});

test('rejects unsafe initial load and fixed iteration resizing before traffic',async t=>{
  for(const opts of [{initialConcurrency:5},{initialConcurrency:0},{initialConcurrency:1.5},{iterations:4},{duration:undefined}]){
    const {file,hits}=await fixture(t,opts);
    await assert.rejects(async()=>planJourney(file,{}),/initialConcurrency/);
    assert.deepEqual(hits,[]);
  }
});

test('Chrome drains a held navigation and retains the surviving browser context',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:45000},async t=>{
  const {start,hits,wait}=await fixture(t,{initialConcurrency:1,concurrency:2,duration:'40s'},true);
  const {run,send,resize}=await start();
  await wait(1);
  assert.equal((await resize(2)).status,'applied');
  await wait(2);
  const shrinking=resize(1,10000);
  await delay(80);
  hits[1].res.end('retired');
  assert.equal((await shrinking).observed.active,1);
  hits[0].res.end('survivor');
  await wait(3);
  assert.equal(hits[2].id,1);
  assert.equal(hits[2].cookie,'session=1');
  await send('stop');
  hits[2].res.end('done');
  assert.equal((await run).completed,3);
});

test('zero while paused releases admissions and the original duration still ends the run',{timeout:5000},async t=>{
  const {start,hits,wait}=await fixture(t,{duration:'1200ms'});
  const {run,send,resize}=await start();
  await wait(2);
  await send('pause');
  for(const h of hits)h.res.end();
  await delay(40);
  assert.equal((await resize(0)).observed.active,0);
  assert.equal((await resize(1)).status,'rejected');
  assert.equal((await run).completed,2);
  assert.equal(hits.length,2);
});

test('cancellation during a resize closes the registry and rejects the run',{timeout:5000},async t=>{
  const {start,wait,cancel}=await fixture(t);
  const {run,resize,controls}=await start();
  await wait(2);
  const pending=resize(0);
  await delay(20);
  cancel();
  await assert.rejects(run);
  assert.notEqual((await pending).status,'applied');
  assert.deepEqual(controls.targets(),[]);
});

test('cancellation at zero capacity cannot report successful completion',{timeout:5000},async t=>{
  const {start,wait,hits,cancel}=await fixture(t);
  const {run,resize}=await start();
  await wait(2);
  const pending=resize(0);
  await delay(20);
  hits.forEach(h=>h.res.end());
  assert.equal((await pending).status,'applied');
  cancel();
  await assert.rejects(run,{name:'AbortError'});
});

test('queued arrivals retire promptly without consuming another session’s budget',{timeout:5000},async t=>{
  const {start,wait,hits}=await fixture(t,{arrivalRate:0.1});
  const {run,resize,send}=await start();
  await wait(1);
  assert.equal((await resize(1,500)).status,'applied');
  hits[0].res.end();
  await delay(40);
  assert.equal((await resize(0,500)).status,'applied');
  await send('stop');
  assert.equal((await run).completed,1);
});

test('the library example uses real reader headers across zero and restart',{timeout:15000},async t=>{
  const {libraryRequest}=await import('../examples/api/journey/server.mjs');
  const {readFile}=await import('node:fs/promises');
  const hits=[];
  const server=createServer((req,res)=>{
    hits.push(req.headers['x-reader']);
    libraryRequest(req,res);
  });
  const root=await mkdtemp(join(tmpdir(),'resize-example-'));
  const signal=new AbortController();
  const controls=new ActiveControlRegistry({runId:'demo',sessionId:'session'});
  let run;
  t.after(async()=>{
    signal.abort();
    server.closeAllConnections();
    server.close();
    await run?.catch(()=>{});
    await rm(root,{recursive:true,force:true});
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const project=await readFile('examples/api/journey/resize.yaml','utf8');
  const file=join(root,'local.yaml');
  await writeFile(file,project.replace(':41417/',':'+server.address().port+'/'));
  run=runJourney(file,{controls,directory:join(root,'results'),signal:signal.signal});
  async function waitFor(reader){
    for(let i=0;i<200&&!hits.includes(reader);i++)await Promise.race([delay(20),run]);
    assert.ok(hits.includes(reader));
  }
  await waitFor('reader-2');
  for(const target of [4,1,0,2,null]){
    await controls.refreshRevisions();
    const [row]=controls.targets();
    const receipt=await controls.command(row.actorId,{runId:'demo',sessionId:'session',
      previousRevision:row.revision,revision:row.revision+1,correlationId:'cmd'+row.revision,
      ...(target===null?{kind:'stop'}:{kind:'concurrency',target,unit:'virtual-users'})});
    assert.equal(receipt.status,'applied');
    if(target!==null)assert.equal(receipt.observed.active,target);
    if(target===4)await waitFor('reader-4');
    if(target===2)await waitFor('reader-6');
  }
  const result=await run;
  assert.equal(result.completed,hits.length);
  assert.equal(result.failed,0);
  assert.equal(result.users,6);
});

test('growth cannot acknowledge a new user without its dataset row',{timeout:5000},async t=>{
  const {start,wait,hits}=await fixture(t,{initialConcurrency:1},false,{datasets:{accounts:{rows:[{name:'first'}]}}});
  const {run,resize,send}=await start();
  await wait(1);
  const receipt=await resize(2);
  assert.equal(receipt.status,'partial');
  assert.equal(receipt.observed.active,1);
  hits[0].res.end();
  await wait(2);
  assert.equal(hits[1].id,1);
  await send('stop');
  hits[1].res.end();
  await assert.rejects(run,/Dataset exhausted/);
});

test('one failed user keeps its slot empty while the others keep sending',{timeout:5000},async t=>{
  const {start,wait,hits}=await fixture(t,{concurrency:3},false,{},[{if:'user.id == 1',then:[{assert:'1 == 2'}]}]);
  const {run,resize,send}=await start();
  await wait(2);
  for(const h of hits)h.res.end();
  await wait(3);
  assert.equal(hits[2].id,2);
  const receipt=await resize(3);
  assert.equal(receipt.status,'partial');
  assert.equal(receipt.observed.active,2);
  await wait(4);
  assert.equal(hits[3].id,3);
  await send('stop');
  hits.forEach(h=>h.res.end());
  await assert.rejects(run,/Assertion failed/);
});

test('the run ends when its last running user has failed',{timeout:5000},async t=>{
  const {start,wait,hits}=await fixture(t,{},false,{},[{assert:'1 == 2'}]);
  const {run}=await start();
  await wait(2);
  for(const h of hits)h.res.end();
  await assert.rejects(run,/Assertion failed/);
});

test('two partitions preserve user data through held drains, zero and restart',{timeout:15000},async t=>{
  const {start,hits,wait}=await fixture(t,{},false,{
    datasets:{readers:{generate:{id:'${row.id}'}}},
    headers:{'X-Row':'row-${data.readers.id}'}
  });
  const workers=await Promise.all([start(0,2),start(1,2)]);
  const resize=async targets=>{
    const receipts=await Promise.all(workers.map((worker,i)=>worker.resize(targets[i])));
    assert.deepEqual(receipts.map(r=>r.status),['applied','applied']);
    assert.deepEqual(receipts.map(r=>r.observed.active),targets);
  };
  await wait(2);
  await resize([2,2]);
  await wait(4);
  for(const hit of hits)assert.equal(hit.row,'row-'+hit.id);
  const shrink=resize([1,0]);
  await delay(80);
  for(const worker of workers){
    await worker.controls.refreshSnapshots();
    assert.equal(worker.controls.targets()[0].observed.active,2);
  }
  hits.slice(0,4).forEach(h=>h.res.end());
  await shrink;
  await wait(5);
  assert.equal(hits[4].cookie,'session=1');
  assert.equal(hits[4].row,'row-1');
  const zero=resize([0,0]);
  await delay(50);
  hits[4].res.end();
  await zero;
  await resize([0,1]);
  await wait(6);
  assert.equal(hits[5].id,6);
  assert.equal(hits[5].row,'row-6');
  assert.equal(hits[5].cookie,undefined);
  await Promise.all(workers.map(w=>w.send('stop')));
  hits[5].res.end();
  assert.deepEqual((await Promise.all(workers.map(w=>w.run))).map(r=>r.completed),[3,3]);
  assert.equal(hits.length,6);
});

test('retiring a producer drains its handoff and lets the survivor continue',{timeout:10000},async t=>{
  const {start,hits,wait}=await fixture(t,{},false,{},[
    {if:'user.id == 2',then:[{push:{queue:'orders',value:'from-retiring-user'}}],
      else:[{if:'iteration.id == 1',then:[
        {pop:{queue:'orders',timeout:'5s'},save:'order'},
        {assert:'order == "from-retiring-user"'},
      ]}]},
  ]);
  const {run,send,resize}=await start();
  await wait(2);
  assert.equal((await resize(1,80)).status,'timeout');
  for(const hit of hits)hit.res.end();
  await wait(3);
  assert.equal(hits[2].id,1);
  assert.equal(hits[2].iteration,2);
  await send('stop');
  hits[2].res.end();
  assert.equal((await run).completed,3);
});

// Bug: a drained remote pop could consume an order intended for the replacement user.
// Fix: cancel just that user's wait and confirm retirement before admitting the next reader.
test('a remote reader retires at the drain deadline without stealing the replacement’s order',
  {timeout:15000,skip:process.platform==='win32'},async t=>{
  const hub=await startJourneyCoordinator({directory:process.cwd(),runId:'demo',runnerIds:['worker-0','worker-1']});
  t.after(()=>hub.close());
  const waiting=Promise.withResolvers();
  const pop=SharedState.prototype.pop;
  t.mock.method(SharedState.prototype,'pop',function(...args){
    const read=pop.apply(this,args);
    waiting.resolve();
    return read;
  });
  const {start,hits,wait}=await fixture(t,{concurrency:2},false,{
    datasets:{readers:{generate:{id:'${row.id}'}}},
    headers:{'X-Row':'row-${data.readers.id}'}
  },[{if:'user.id == 1',then:[{push:{queue:'orders',value:'${data.readers.id}'}}],
    else:[{pop:{queue:'orders',timeout:'30s'},save:'order'},{assert:'order == 1 && data.readers.id == 4'}]}]);
  const [writer,reader]=await Promise.all([start(0,2,hub),start(1,2,hub)]);
  await wait(2);
  assert.deepEqual(hits.map(h=>h.row).sort(),['row-1','row-2']);
  hits.find(h=>h.id===2).res.end();
  await waiting.promise;
  assert.equal((await reader.resize(0)).status,'applied');
  assert.equal((await reader.resize(1)).status,'applied');
  await wait(3);
  assert.equal(hits[2].id,4);
  assert.equal(hits[2].row,'row-4');
  assert.equal(hits[2].cookie,undefined);
  await Promise.all([writer.send('stop'),reader.send('stop')]);
  hits.find(h=>h.id===1).res.end();
  hits[2].res.end();
  const [sent,received]=await Promise.all([writer.run,reader.run]);
  assert.equal(sent.completed,1);
  assert.equal(received.completed,1);
  assert.equal(received.cancelled,1);
  assert.ok(reader.outcomes.some(e=>e.userId===2&&e.sampleKind==='step'&&e.outcome==='timed_out'));
});

test('a late snapshot cannot start a counter write after resize grace',
  {timeout:15000,skip:process.platform==='win32'},async t=>{
  const refreshing=Promise.withResolvers(),release=Promise.withResolvers();
  let hold=false;
  const hub=await startJourneyCoordinator({
    directory:process.cwd(),runId:'demo',runnerIds:['worker-0','worker-1'],
    async authorize({phase,runnerId}){
      if(hold&&runnerId==='worker-0'&&phase==='dispatch'){
        refreshing.resolve();
        await release.promise;
      }
      return true;
    }
  });
  t.after(()=>hub.close());
  const {start,hits,wait}=await fixture(t,{concurrency:2},false,{variables:{shared:{count:0}}},
    [{increment:{name:'count'},save:'ticket'},{assert:'ticket == 1'}]);
  const [retiring,survivor]=await Promise.all([start(0,2,hub),start(1,2,hub)]);
  await wait(2);
  hold=true;
  hits.find(h=>h.id===1).res.end();
  await refreshing.promise;
  // Hold the pre-increment snapshot beyond the 250ms grace, but below the policy deadline.
  assert.equal((await retiring.resize(0,500)).status,'timeout');
  release.resolve();
  assert.equal((await retiring.resize(0)).status,'applied');
  await Promise.all([retiring.send('stop'),survivor.send('stop')]);
  hits.find(h=>h.id===2).res.end();
  const [first,second]=await Promise.all([retiring.run,survivor.run]);
  assert.equal(first.cancelled,1);
  assert.equal(second.completed,1);
});
