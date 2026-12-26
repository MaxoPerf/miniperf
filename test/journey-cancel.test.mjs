// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {ActiveControlRegistry,runJourney} from '@maxoperf/miniperf';

async function until(check){
  for(let i=0;i<1000&&!await check();i++)await delay(5);
  assert.ok(await check());
}

async function fixture(t,document,options={}){
  const root=await mkdtemp(join(tmpdir(),'cancel-'));
  const stop=new AbortController();
  const hits=[];
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico'){res.writeHead(204).end();return;}
    const hit={method:req.method,url:req.url,res,aborted:false};
    res.on('close',()=>{hit.aborted=!res.writableFinished;});
    hits.push(hit);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const url='http://127.0.0.1:'+server.address().port;
  const marks=join(root,'marks.txt');
  await writeFile(join(root,'tool.mjs'),`import {appendFile} from 'node:fs/promises';
export async function hold(args,ctx){
  await appendFile(args.file,'hold '+ctx.user.id+'\\n');
  await new Promise(done=>ctx.signal.addEventListener('abort',done,{once:true}));
  await appendFile(args.file,'aborted '+ctx.user.id+'\\n');
}
export async function mark(args,ctx){await appendFile(args.file,args.text+' '+ctx.user.id+'\\n');}
`);
  const file=join(root,'shop.yaml');
  await writeFile(file,JSON.stringify(document(url,marks)));
  const directory=join(root,'results');
  const controls=new ActiveControlRegistry({runId:'demo',sessionId:'session'});
  const run=runJourney(file,{trustTools:true,allowGenerated:true,signal:stop.signal,directory,controls,...options});
  run.catch(()=>{});
  t.after(async()=>{
    stop.abort();
    server.closeAllConnections();
    server.close();
    await run.catch(()=>{});
    await rm(root,{recursive:true,force:true});
  });
  let revision=0;
  async function send(kind,target){
    const [row]=controls.targets();
    return controls.command(row.actorId,{kind,runId:'demo',sessionId:'session',correlationId:'cmd-'+revision,
      previousRevision:revision,revision:++revision,selector:{runnerId:'local',scenarioId:row.scenarioId},target,deadlineMs:5000,
      ...(kind==='concurrency'?{unit:'virtual-users'}:{})});
  }
  const marked=async()=>(await readFile(marks,'utf8').catch(()=>'')).split('\n').filter(Boolean);
  const outcomes=async()=>(await readFile(join(directory,'journey-outcomes.jsonl'),'utf8')).trim().split('\n').map(JSON.parse)
    .map(row=>[row.userId,row.sampleKind,row.position,row.outcome]);
  return {hits,run,send,marked,outcomes,stop,directory};
}

const cart=(method,extra={})=>(url,marks)=>({
  tools:{shop:'./tool.mjs'},
  execution:[{scenario:'cart',concurrency:2,initialConcurrency:2,duration:'20s'}],
  scenarios:{cart:{hooks:{teardown:[{call:'shop.mark',with:{file:marks,text:'teardown'}}]},steps:[
    {request:{url:url+'/${user.id}',method,...extra}},
    {call:'shop.mark',with:{file:marks,text:'after'}}
  ]}}
});

test('shrinking past the drain grace cancels only the retired user request and runs its cleanup',{timeout:15000},async t=>{
  const {hits,run,send,marked,outcomes}=await fixture(t,cart('POST'),{drainGraceMs:200});
  await until(()=>hits.length===2);
  const shrink=await send('concurrency',1);
  assert.equal(shrink.status,'applied');
  const retired=hits.find(h=>h.url==='/2'),survivor=hits.find(h=>h.url==='/1');
  await until(()=>retired.aborted);
  assert.equal(survivor.aborted,false);
  assert.deepEqual(await marked(),['teardown 2']);
  await send('stop');
  survivor.res.end();
  const report=await run;
  assert.deepEqual({completed:report.completed,failed:report.failed,cancelled:report.cancelled},{completed:1,failed:0,cancelled:1});
  assert.equal(hits.length,2,'a cancelled mutation must not be replayed');
  const rows=(await outcomes()).filter(row=>row[0]===2);
  assert.ok(rows.some(row=>row[1]==='request'&&row[3]==='uncertain'),JSON.stringify(rows));
  assert.ok(rows.some(row=>row[1]==='step'&&row[2]==='2'&&row[3]==='skipped'),JSON.stringify(rows));
});

test('a retired user that finishes inside the grace is not cancelled',{timeout:15000},async t=>{
  const {hits,run,send,marked}=await fixture(t,cart('GET'),{drainGraceMs:5000});
  await until(()=>hits.length===2);
  await send('stop');
  for(const h of hits)h.res.end();
  const report=await run;
  assert.equal(report.completed,2);
  assert.equal(report.cancelled,undefined);
  assert.equal((await marked()).filter(line=>line.startsWith('after')).length,2);
});

for(const [name,trigger] of [
  ['the stop control',async({send})=>{assert.equal((await send('stop')).status,'applied');}],
  ['the SDK drain signal',async({drain})=>drain.abort()]
])test(name+' bounds an in-flight tool call and records it as uncertain',{timeout:15000},async t=>{
  const drain=new AbortController();
  const state=await fixture(t,(url,marks)=>({
    tools:{shop:'./tool.mjs'},
    execution:[{scenario:'cart',concurrency:2,duration:'20s'}],
    scenarios:{cart:{steps:[{call:'shop.hold',with:{file:marks}},{call:'shop.mark',with:{file:marks,text:'after'}}]}}
  }),{drainGraceMs:200,drainSignal:drain.signal});
  await until(async()=>(await state.marked()).length===2);
  await trigger({send:state.send,drain});
  const report=await state.run;
  assert.deepEqual({completed:report.completed,failed:report.failed,cancelled:report.cancelled},{completed:0,failed:0,cancelled:2});
  assert.deepEqual((await state.marked()).filter(line=>!line.startsWith('hold')).sort(),['aborted 1','aborted 2']);
  const rows=await state.outcomes();
  for(const user of [1,2]){
    assert.ok(rows.some(r=>r[0]===user&&r[2]==='1'&&r[3]==='uncertain'),JSON.stringify(rows));
    assert.ok(rows.some(r=>r[0]===user&&r[2]==='2'&&r[3]==='skipped'),JSON.stringify(rows));
  }
});

const savedRows=async directory=>(await readFile(join(directory,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
for(const method of ['GET','POST'])test('a '+method+' that the stop of the run cuts off gives no failed row',{timeout:15000},async t=>{
  const {hits,run,stop,directory}=await fixture(t,cart(method));
  await until(()=>hits.length===2);
  for(const hit of hits.slice(0,2))hit.res.end('ok');
  await until(()=>hits.length===4);
  stop.abort();
  await assert.rejects(run);
  const rows=await savedRows(directory);
  assert.ok(rows.some(row=>row.succ>0),'the finished requests count');
  assert.deepEqual(rows.filter(row=>row.fail>0),[]);
});

test('a request without an answer for longer than the drain grace is a failure when the run stops',{timeout:15000},async t=>{
  const {hits,run,stop,directory}=await fixture(t,cart('GET'),{drainGraceMs:200});
  await until(()=>hits.length===2);
  await new Promise(done=>setTimeout(done,400));
  stop.abort();
  await assert.rejects(run);
  assert.ok((await savedRows(directory)).some(row=>row.fail>0));
});

test('an invalid drain grace fails before traffic',{timeout:5000},async t=>{
  const {run,hits}=await fixture(t,cart('GET'),{drainGraceMs:-1});
  await assert.rejects(run,/drainGraceMs/);
  assert.equal(hits.length,0);
});

test('a drained held Chrome navigation closes only the retired browser',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:45000},async t=>{
  const {hits,run,send}=await fixture(t,url=>({
    browser:{executablePath:process.env.MINIPERF_TEST_CHROME,timeout:'15s'},
    execution:[{scenario:'cart',concurrency:2,initialConcurrency:2,duration:'40s'}],
    scenarios:{cart:{steps:[{go:url+'/${user.id}'}]}}
  }),{drainGraceMs:500});
  await until(()=>hits.length===2);
  assert.equal((await send('concurrency',1)).status,'applied');
  await until(()=>hits.find(h=>h.url==='/2').aborted);
  const survivor=hits.find(h=>h.url==='/1');
  assert.equal(survivor.aborted,false);
  await send('stop');
  survivor.res.end('ok');
  const report=await run;
  assert.deepEqual({completed:report.completed,failed:report.failed,cancelled:report.cancelled},{completed:1,failed:0,cancelled:1});
});
