// tier: integration
import {missingBrowserDriver} from './fixtures/control-browser-tools.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {runJourney} from '@maxoperf/miniperf';
import {executeProject} from '../dist/journey/engine.js';
import {parseProject} from '../dist/journey/project.js';

// Importing the host in the generic engine pulled in Selenium for every journey.
// A caller without a native adapter must stop before starting any driver.
test('native browser controls require an explicit executor before launch',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'browser-dispatch-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const steps=[{go:'https://example.invalid/'},{decide:{ai:'Ready?'},save:'ready'}];
  const bundle=parseProject(JSON.stringify({version:1,execution:[{scenario:'shop',executor:'browser',driver:'selenium'}],
    scenarios:{shop:{steps}}}),join(directory,'shop.yaml'));
  await assert.rejects(executeProject(bundle,{directory,signal:t.signal,
    provider:{async decideControl(){assert.fail('unexpected inference');}},
    onExecutionStart(){assert.fail('unexpected launch');}}),/Missing native browser control executor/);
});

for(const driver of ['playwright','selenium','k6-browser']){
  test(driver+' only navigates after explicit approval and records one decision for a false branch',
    {skip:!process.env.MINIPERF_TEST_CHROME||missingBrowserDriver(driver),timeout:60000},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'browser-host-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const traffic=[],receipts=[],calls=[],samples=[];
    const shop=createServer((req,res)=>{
      if(req.url!=='/favicon.ico')traffic.push(req.url);
      res.setHeader('content-type','text/html');
      res.end('<h1>Pending</h1><a id="yes" href="/ship">Ship</a><a id="no" href="/hold">Hold</a>');
    }).listen(0,'127.0.0.1');
    await once(shop,'listening');
    t.after(()=>{shop.closeAllConnections();shop.close();});
    const origin='http://127.0.0.1:'+shop.address().port;
    const steps=[{go:origin+'/'},{if:{ai:'Has it shipped?'},then:[{click:'#yes'}],else:[{click:'#no'}]}];
    const file=join(dir,'shop.yaml');
    await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'browser',driver}],scenarios:{shop:{steps}}}));
    const options={directory:join(dir,'out'),signal:t.signal,sample:row=>samples.push(row),onRuntimeReceipt:r=>receipts.push(r),
      runtimeProvider:{async decideControl(question,evidence){
        assert.ok(evidence.pngBase64);
        calls.push(question);
        return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false};
      }}};
    await assert.rejects(runJourney(file,options),/allow-generated/);
    assert.deepEqual(traffic,[]);
    const result=await runJourney(file,{...options,allowGenerated:true});
    assert.equal(result.completed,1);
    assert.deepEqual(traffic,['/','/hold']);
    assert.deepEqual(calls,['Has it shipped?']);
    if(driver==='k6-browser'){
      assert.ok(samples.length>=2);
      assert.ok(samples.every(row=>row.sampleKind==='request'&&row.stepLabel==='browser'));
      assert.ok(!JSON.stringify(samples).includes(origin));
    }else assert.deepEqual(samples.map(row=>row.stepLabel),['go','click']);
    assert.deepEqual(receipts.map(r=>r.event),['decision','terminal']);
    assert.equal(receipts[0].value,false);
    assert.equal(receipts[0].visitId,receipts[1].visitId);
    assert.deepEqual(receipts[1].skippedSlots,['then']);
  });
}

for(const driver of ['playwright','selenium'])test('managed '+driver+' requires the reviewed driver and origin before navigation, then confirms before click',
  {skip:!process.env.MINIPERF_TEST_CHROME||missingBrowserDriver(driver),timeout:60000},async t=>{
  const {createServer:socketServer}=await import('node:net');
  const {compileJourney}=await import('@maxoperf/miniperf');
  const {inspectFrozenPlan}=await import('../dist/journey/api.js');
  const {previewJourneyBundle}=await import('../dist/journey/exchange.js');
  const dir=await mkdtemp(join(tmpdir(),'mb-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml'),manifestPath=join(dir,'manifest.json'),path=join(dir,'s');
  const events=[];
  const shop=createServer((req,res)=>{
    if(req.url!=='/favicon.ico')events.push(req.url);
    res.setHeader('content-type','text/html');
    res.end('<h1>Pending</h1><a id="hold" href="/hold">Hold</a>');
  }).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const origin='http://127.0.0.1:'+shop.address().port;
  const steps=[{go:origin+'/'},{if:{ai:'Ready?'},then:[{click:'#ship'}],else:[{click:'#hold'}]}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'browser',driver}],scenarios:{shop:{steps}}}));
  await compileJourney(file,{signal:t.signal});
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[
    {executor:'browser',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}
  ]}));
  const nodes=[];
  const inspected=await inspectFrozenPlan(file,t.signal,nodes);
  assert.deepEqual(inspected.executions[0].evidenceOrigins,[origin]);
  const revision=previewJourneyBundle(file).revision;
  let approved=false;
  const supervisor=socketServer(socket=>{
    let buffer='';
    socket.on('data',data=>{
      buffer+=data;
      while(buffer.includes('\n')){
        const end=buffer.indexOf('\n');
        const f=JSON.parse(buffer.slice(0,end));
        buffer=buffer.slice(end+1);
        events.push(f.kind??'hello');
        const reply=!f.kind?{schemaVersion:3,capability:'aiControlV1',runId:'run',runnerId:'runner',revision,node:nodes[0].control,
          grant:{modes:['decide'],origins:[approved?origin:'https://other.invalid'],maxDecisions:1,shareEvidence:true}}:
          f.kind==='observation'?{schemaVersion:3,kind:'decision',observationId:f.observationId,value:false}:
          {schemaVersion:3,kind:'acknowledgement',visitId:f.visitId,observationId:f.kind==='complete'?f.observationId:null,
            accepted:true,...(f.kind==='visit-start'?{fresh:true}:{})};
        socket.write(JSON.stringify(reply)+'\n');
      }
    });
  });
  supervisor.listen(path);await once(supervisor,'listening');
  t.after(()=>supervisor.close());
  const run=browserDriver=>runJourney(file,{signal:t.signal,directory:join(dir,'out'),frozen:true,
    assignment:{manifestPath,browserDriver,runId:'run',runnerId:'runner',broker:{path,handshake:'a'.repeat(64)}}});
  await assert.rejects(run(driver==='selenium'?'playwright':'selenium'),/matching driver/);
  assert.deepEqual(events,[]);
  await assert.rejects(run(driver),/NOT_AUTHORIZED/);
  assert.deepEqual(events,['hello']);
  events.length=0;
  approved=true;
  const report=await run(driver);
  assert.equal(report.completed,1);
  assert.deepEqual(events,['hello','/','hello','visit-start','hello','observation','complete','/hold','hello','terminal']);
});

test('changing a frozen browser driver invalidates the lock before starting the browser',async t=>{
  const {compileJourney}=await import('@maxoperf/miniperf');
  const dir=await mkdtemp(join(tmpdir(),'browser-lock-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  const steps=[{go:'https://example.invalid/'},{decide:{ai:'Ready?'},save:'ready'}];
  const write=driver=>writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'browser',driver}],scenarios:{shop:{steps}}}));
  await write('playwright');
  await compileJourney(file,{signal:t.signal});
  await write('selenium');
  await assert.rejects(runJourney(file,{directory:join(dir,'out'),signal:t.signal,allowGenerated:true,frozen:true,
    runtimeProvider:{async decideControl(){throw Error('unexpected model call');}}}),/lock|stale/i);
});

for(const driver of ['playwright','selenium','k6-browser'])test(driver+' cancels one pending observation and never performs a subsequent click',
  {skip:!process.env.MINIPERF_TEST_CHROME||missingBrowserDriver(driver),timeout:40000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'browser-stop-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const traffic=[],receipts=[];
  const shop=createServer((req,res)=>{
    if(req.url!=='/favicon.ico')traffic.push(req.url);
    res.setHeader('content-type','text/html');
    res.end('<h1>Review</h1><a id="buy" href="/buy">Buy</a><a id="hold" href="/hold">Hold</a>');
  }).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const steps=[{go:'http://127.0.0.1:'+shop.address().port+'/'},
    {if:{ai:'Ready?'},then:[{click:'#buy'}],else:[{click:'#hold'}]}];
  const file=join(dir,'shop.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'browser',driver}],scenarios:{shop:{steps}}}));
  const cancel=new AbortController();
  const signal=AbortSignal.any([cancel.signal,t.signal]);
  const runtimeProvider={async decideControl(_question,_evidence,active){
    queueMicrotask(()=>cancel.abort(Error('Test stop')));
    await once(active,'abort');
    throw active.reason;
  }};
  await assert.rejects(runJourney(file,{directory:join(dir,'out'),signal,allowGenerated:true,runtimeProvider,
    onRuntimeReceipt:r=>receipts.push(r)}));
  assert.deepEqual(traffic,['/']);
  assert.deepEqual(receipts.map(r=>r.event),['decision','terminal']);
  assert.equal(receipts[0].reasonCode,'RUNTIME_AI_CANCELLED');
  assert.equal(receipts[1].reasonCode,'RUNTIME_AI_CANCELLED');
  assert.equal(receipts[0].visitId,receipts[1].visitId);
  assert.equal(receipts[1].decisions,0);
  assert.equal(receipts[0].value,undefined);
});

test('k6 browser binds concurrent observations to the right page across iterations',
  {skip:!process.env.MINIPERF_TEST_CHROME||!process.env.MINIPERF_K6_PATH,timeout:90000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'browser-users-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let visits=0;
  const traffic=[],receipts=[],observed=[];
  const shop=createServer((req,res)=>{
    res.setHeader('content-type','text/html');
    if(req.url==='/'){
      const id=++visits;
      res.end('<h1>Order '+id+'</h1><a id="buy" href="/buy/'+id+'">Buy</a><a id="hold" href="/hold/'+id+'">Hold</a>');
    }else{
      if(req.url!=='/favicon.ico')traffic.push(req.url);
      res.end('Done');
    }
  }).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const steps=[{go:'http://127.0.0.1:'+shop.address().port+'/'},
    {decide:{ai:'Is the order number odd?'},save:'odd'},
    {if:'${odd} == false',then:[{click:'#hold'}],else:[{click:'#buy'}]}];
  const file=join(dir,'shop.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'browser',driver:'k6-browser',
    concurrency:2,iterations:2}],scenarios:{shop:{steps}}}));
  const runtimeProvider={async decideControl(_question,evidence){
    const order=evidence.elements.find(el=>/^Order [1-4]$/.test(el.name));
    assert.ok(order);
    const id=Number(order.name.slice(-1));
    observed.push(id);
    return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:id%2===1};
  }};
  const result=await runJourney(file,{directory:join(dir,'out'),signal:t.signal,allowGenerated:true,runtimeProvider,
    onRuntimeReceipt:r=>receipts.push(r)});
  assert.equal(result.completed,4);
  assert.deepEqual(observed.sort(),[1,2,3,4]);
  assert.deepEqual(traffic.sort(),['/buy/1','/buy/3','/hold/2','/hold/4']);
  for(const event of ['decision','terminal']){
    const rows=receipts.filter(row=>row.event===event);
    assert.deepEqual(rows.map(row=>[row.userId,row.iteration]).sort(),[[1,1],[1,2],[2,1],[2,2]]);
    assert.equal(new Set(rows.map(row=>row.visitId)).size,4);
  }
});

test('k6 browser rejects a redirected document before outside traffic or a model decision',
  {skip:!process.env.MINIPERF_TEST_CHROME||!process.env.MINIPERF_K6_PATH,timeout:18000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'browser-redirect-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls=[];
  const outside=createServer((_req,res)=>{calls.push('outside');res.end('Unexpected');}).listen(0,'127.0.0.1');
  await once(outside,'listening');
  t.after(()=>{outside.closeAllConnections();outside.close();});
  const shop=createServer((req,res)=>{
    calls.push(req.url);
    res.writeHead(302,{location:'http://127.0.0.1:'+outside.address().port+'/outside'}).end();
  }).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const steps=[{go:'http://127.0.0.1:'+shop.address().port+'/order'},
    {if:{ai:'Ready?'},then:[{click:'#buy'}]}];
  const file=join(dir,'shop.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'browser',driver:'k6-browser'}],scenarios:{shop:{steps}}}));
  const runtimeProvider={async decideControl(){calls.push('model');throw Error('Unexpected observation');}};
  await assert.rejects(runJourney(file,{directory:join(dir,'out'),signal:t.signal,allowGenerated:true,runtimeProvider}),
    /RUNTIME_AI_TARGET_CHANGED/);
  assert.deepEqual(calls,['/order']);
});

test('Playwright skips every decision in the first iteration and visits only the second',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:30000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'browser-skip-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls=[],receipts=[];
  const shop=createServer((req,res)=>{
    if(req.url!=='/favicon.ico')calls.push(req.url);
    res.writeHead(200,{'content-type':'text/html'}).end('<h1>Ready</h1><a id="buy" href="/buy">Buy</a>');
  }).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const steps=[{go:'http://127.0.0.1:'+shop.address().port+'/order'},
    {if:'iteration.id == 2',then:[{if:{ai:'Ready?'},then:[{click:'#buy'}]}]}];
  const file=join(dir,'shop.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'browser',driver:'playwright',
    iterations:2}],scenarios:{shop:{steps}}}));
  const runtimeProvider={async decideControl(_question,evidence){
    calls.push('model');
    return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true};
  }};
  const result=await runJourney(file,{directory:join(dir,'out'),signal:t.signal,allowGenerated:true,runtimeProvider,
    onRuntimeReceipt:r=>receipts.push(r)});
  assert.equal(result.completed,2);
  assert.deepEqual(calls,['/order','/order','model','/buy']);
  assert.deepEqual(receipts.map(r=>[r.event,r.iteration]),[['decision',2],['terminal',2]]);
});

test('programs bind the reviewed browser and prune repeats without control visits',async()=>{
  const {browserControlProgram}=await import('../dist/journey/browser-control-host.js');
  const go={go:'https://example.invalid/'},decide={decide:{ai:'Ready?'},save:'ready'};
  for(const driver of ['playwright','selenium','k6-browser']){
    function program(browser){
      const repeat=driver==='k6-browser'?[]:[{repeat:1000000000,steps:[{if:'iteration.id == 0',then:[{click:'#unused'}]}]}];
      const plan=parseProject(JSON.stringify({version:1,execution:[{scenario:'s',executor:'browser',driver,browser}],
        scenarios:{s:{steps:[go,...repeat,decide]}}}),'project.yaml').plans[0];
      return browserControlProgram(plan);
    }
    const chrome=program('chrome'),chromium=program('chromium');
    assert.equal(chrome.control.length,1);
    assert.notEqual(chrome.generate(1,1),chromium.generate(1,1));
  }
});

for(const driver of ['playwright','selenium','k6-browser'])test(driver+' reuses nested flow answers across two reads per user and iteration',
  {skip:missingBrowserDriver(driver),timeout:90000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bf-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let visits=0;
  const traffic=[],receipts=[],calls=[];
  const shop=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    const id=req.url==='/'?++visits:Number(req.url.split('/')[2]);
    if(req.url!=='/')traffic.push(req.url);
    const links=['yes','no','ready','later'].map(name=>'<a id="'+name+'" href="/'+name+'/'+id+'">'+name+'</a>').join('');
    res.writeHead(200,{'content-type':'text/html'}).end('<h1>Order '+id+'</h1>'+
      '<a id="expand" href="/unexpected" onclick="event.preventDefault();this.nextElementSibling.hidden=false">Expand</a>'+
      '<nav'+(req.url==='/'?' hidden':'')+'>'+links+'</nav>');
  }).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const write=(name,doc)=>writeFile(join(dir,name+'.yaml'),JSON.stringify(doc));
  await write('inner',{outputs:['bool','state'],steps:[
    {decide:{ai:'Ready?'},save:'bool'},{decide:{ai:'State?',choices:['ready','later']},save:'state'}]});
  await write('outer',{outputs:['b','s'],steps:[{use:'./inner.yaml',save:{bool:'b',state:'s'}}]});
  const checks=[
    {if:'${answer}',then:[{click:'#yes'}],else:[{click:'#no'}]},
    {if:'${label} == "ready"',then:[{click:'#ready'}],else:[{click:'#later'}]}];
  await write('shop',{version:1,execution:[{scenario:'shop',executor:'browser',driver,concurrency:2,iterations:2}],
    scenarios:{shop:{steps:[{go:'http://127.0.0.1:'+shop.address().port+'/'},
      {use:'./outer.yaml',save:{b:'answer',s:'label'}},{click:'#expand'},...checks,...checks,{click:'#expand'}]}}});
  const result=await runJourney(join(dir,'shop.yaml'),{directory:join(dir,'out'),signal:t.signal,allowGenerated:true,
    onRuntimeReceipt:r=>receipts.push(r),runtimeProvider:{async decideControl(question,evidence){
      const id=Number(evidence.elements.find(el=>el.name.startsWith('Order ')).name.slice(6));
      calls.push(question+id);
      return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,
        value:question==='Ready?'?id%2===0:id%2===0?'ready':'later'};
    }}});
  assert.equal(result.completed,4);
  assert.deepEqual(calls.sort(),[1,2,3,4].flatMap(id=>['Ready?'+id,'State?'+id]).sort());
  assert.deepEqual(traffic.sort(),[1,2,3,4].flatMap(id=>[id%2?'no':'yes',id%2?'later':'ready']
    .flatMap(name=>Array(2).fill('/'+name+'/'+id))).sort());
  assert.deepEqual(receipts.filter(r=>r.event==='decision').map(r=>[r.userId,r.iteration]).sort(),
    [[1,1],[1,1],[1,2],[1,2],[2,1],[2,1],[2,2],[2,2]]);
});

for(const driver of ['playwright','selenium','k6-browser'])test(driver+' reports exhausted and timed-out waits separately',
  {skip:missingBrowserDriver(driver),timeout:60000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'br-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const shop=createServer((_req,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<h1>Pending</h1>')).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  for(const [maxAttempts,timeout,expected] of [[1,'10s','RUNTIME_AI_ATTEMPTS_EXHAUSTED'],[2,'2s','RUNTIME_AI_TIMEOUT']]){
    const receipts=[];
    const file=join(dir,'shop.yaml');
    await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'s',executor:'browser',driver}],
      scenarios:{s:{steps:[{go:'http://127.0.0.1:'+shop.address().port+'/'},{waitFor:{ai:'Ready?',maxAttempts,timeout,interval:'5s'}}]}}}));
    await assert.rejects(runJourney(file,{directory:join(dir,'out'),signal:t.signal,allowGenerated:true,
      onRuntimeReceipt:r=>receipts.push(r),runtimeProvider:{async decideControl(_,e){
        return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:false};}}}));
    assert.equal(receipts.filter(r=>r.event==='terminal').length,1);
    assert.equal(receipts.at(-1).reasonCode,expected);
  }
});

test('k6 closes an iteration when its first until body exceeds the reviewed deadline',
  {skip:missingBrowserDriver('k6-browser'),timeout:30000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'bd-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const traffic=[],receipts=[];
  const shop=createServer((req,res)=>{
    if(req.url!=='/favicon.ico')traffic.push(req.url);
    res.writeHead(200,{'content-type':'text/html'}).end(
      '<a hidden id="go" href="/effect">Continue</a><script>setTimeout(()=>document.querySelector("a").hidden=false,1800)</script>');
  }).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const file=join(dir,'shop.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'s',executor:'browser',driver:'k6-browser'}],
    scenarios:{s:{steps:[{go:'http://127.0.0.1:'+shop.address().port+'/'},
      {repeat:2,until:{ai:'Done?'},timeout:'300ms',interval:'10ms',steps:[{click:'#go'}]}]}}}));
  await assert.rejects(runJourney(file,{directory:join(dir,'out'),signal:t.signal,allowGenerated:true,
    onRuntimeReceipt:r=>receipts.push(r),runtimeProvider:{async decideControl(){throw Error('Unexpected observation');}}}));
  assert.deepEqual(traffic,['/']);
  assert.deepEqual(receipts.map(r=>[r.event,r.reasonCode]),[['terminal','RUNTIME_AI_TIMEOUT']]);
});

for(const driver of ['playwright','selenium','k6-browser'])test(driver+' binds Chromium selection to the bundled executable',
  {skip:missingBrowserDriver(driver),timeout:30000},async t=>{
  const {chromium}=await import('playwright-core');
  const {execFileSync}=await import('node:child_process');
  const version=execFileSync(chromium.executablePath(),['--version'],{encoding:'utf8'}).match(/(\d+)\.\d+\.\d+\.\d+/)[1];
  const dir=await mkdtemp(join(tmpdir(),'bc-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const agents=[],receipts=[];
  const shop=createServer((req,res)=>{
    agents.push(req.headers['user-agent']);
    res.writeHead(200,{'content-type':'text/html'}).end('<h1>Order</h1>');
  }).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const file=join(dir,'shop.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'s',executor:'browser',driver,browser:'chromium'}],
    scenarios:{s:{steps:[{go:'http://127.0.0.1:'+shop.address().port+'/'},{decide:{ai:'Ready?'},save:'ready'}]}}}));
  const run=()=>runJourney(file,{directory:join(dir,'out'),signal:t.signal,allowGenerated:true,
    onRuntimeReceipt:r=>receipts.push(r),runtimeProvider:{async decideControl(_,e){
      return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:false};}}});
  if(driver==='selenium'){
    const driverVersion=execFileSync(process.env.MINIPERF_CHROMIUM_DRIVER_PATH??'chromedriver',['--version'],{encoding:'utf8'}).match(/ChromeDriver (\d+)\./)[1];
    if(driverVersion!==version){
      await assert.rejects(run(),/native browser failed/);
      assert.deepEqual(agents,[]);
      assert.deepEqual(receipts,[]);
      return;
    }
  }
  assert.equal((await run()).completed,1);
  assert.ok(agents.length&&agents.every(ua=>ua.includes('Chrome/'+version+'.')));
  assert.deepEqual(receipts.map(r=>r.browser),['chromium','chromium']);
});

for(const driver of ['playwright','selenium','k6-browser'])test('managed '+driver+' executes compiled controls without a broker',
  {skip:!process.env.MINIPERF_TEST_CHROME||missingBrowserDriver(driver),timeout:60000},async t=>{
  const {compileJourney}=await import('@maxoperf/miniperf');
  const dir=await mkdtemp(join(tmpdir(),'managed-compiled-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const traffic=[],receipts=[];
  const shop=createServer((req,res)=>{
    if(req.url!=='/favicon.ico')traffic.push(req.url);
    res.end('<h1>Ready</h1><a id="yes" href="/yes">Yes</a>');
  }).listen(0,'127.0.0.1');
  await once(shop,'listening');
  t.after(()=>{shop.closeAllConnections();shop.close();});
  const file=join(dir,'shop.yaml'),manifestPath=join(dir,'manifest.json');
  const steps=[{go:'http://127.0.0.1:'+shop.address().port+'/'},
    {if:{ai:'Ready?',mode:'compiled'},then:[{click:'#yes'}],else:[]}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'browser',driver}],scenarios:{shop:{steps}}}));
  await compileJourney(file,{signal:t.signal,compileProvider:{compilePredicate:async()=>({kind:'compiled',predicate:{version:1,domain:'browser',cases:[{test:{kind:'text',contains:'Ready'},value:true}]}})}});
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'browser',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}]}));
  const report=await runJourney(file,{signal:t.signal,directory:join(dir,'out'),frozen:true,
    assignment:{manifestPath,browserDriver:driver,runId:'run',runnerId:'runner'},onRuntimeReceipt:r=>receipts.push(r)});
  assert.equal(report.completed,1);
  assert.deepEqual(traffic,['/','/yes']);
  assert.ok(receipts.length>0 && receipts.every(r=>r.chargeStatus==='unbilled'));
});
