// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runJourney,compileJourney} from '@maxoperf/miniperf';
import {createServer} from 'node:http';
import {once} from 'node:events';

test('a reached browser decision preserves false',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-runtime-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<h1>Ready</h1>');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{steps:[{go:url},{decide:{ai:'Ready?'},save:'ready'},{assert:'${ready} == false'}]}}}));
  let calls=0;
  const runtimeProvider={decide:async()=>{throw Error("unexpected legacy call")},decideControl:async (_question,evidence)=>{calls++;return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false};}};
  const receipts=[];
  await runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider,onRuntimeReceipt:row=>receipts.push(row)});
  assert.equal(calls,1);
  assert.deepEqual(receipts.map(row=>row.event),['decision','terminal']);
  assert.equal(receipts[0].value,false);
  assert.equal(receipts[0].visitId,receipts[1].visitId);
  assert.equal(receipts[1].outcome,'passed');
  assert.equal(receipts[1].decisions,0);
  assert.equal(receipts[1].chargeStatus,'unknown');
});

test('skipping a switch reports each dormant case without executing it',async()=>{
  const {skipSteps}=await import('../dist/journey/outcomes.js');
  const records=[];
  await skipSteps([{switch:{ai:'Choose'},cases:{first:[{assert:'false'}],second:[{request:{url:'https://example.test'}}]}}],'',async(kind,position)=>records.push([kind,position]));
  assert.deepEqual(records,[['step','1'],['step','1.cases.first.1'],['step','1.cases.second.1'],['request','1.cases.second.1']]);
});

test('bounded browser controls check reached observations and execute only selected bodies',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-bounded-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<h1>Ready</h1>');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  const steps=[{go:url},{waitFor:{ai:'Ready?',maxAttempts:2,timeout:'5s',interval:'1ms'}},
    {while:{ai:'Continue?'},maxAttempts:2,timeout:'5s',interval:'1ms',steps:[{assert:'true'}]},
    {repeat:2,until:{ai:'Done?'},timeout:'5s',interval:'1ms',steps:[{assert:'true'}]}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{steps}}}));
  const values=[false,true,true,false,true];
  const calls=[];
  const runtimeProvider={decide:async()=>{throw Error('unexpected legacy call')},decideControl:async (question,evidence)=>{
    calls.push(question);return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:values.shift()};
  }};
  await runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider});
  assert.deepEqual(calls,['Ready?','Ready?','Continue?','Continue?','Done?']);
});

test('HTTP wait refreshes with GET and never repeats the initiating POST',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-http-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const methods=[];
  const server=createServer((req,res)=>{methods.push(req.method);res.setHeader('content-type','application/json');res.end('{"ready":true}');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  const steps=[{request:{url,method:'POST'}},{waitFor:{ai:'Ready?',maxAttempts:2,timeout:'5s',interval:'1ms',refresh:{url}}}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  const values=[false,true];
  const runtimeProvider={decideApi:async()=>{throw Error('unexpected legacy call')},decideControl:async (_question,evidence)=>({schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:values.shift()})};
  await runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider});
  assert.deepEqual(methods,['POST','GET','GET']);
});


test('live compilation evaluates a control only with explicit runtime opt-in',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-live-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<h1>Ready</h1>');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{steps:[{go:url},{decide:{ai:'Ready?'},save:'ready'},{assert:'${ready} == false'}]}}}));
  let calls=0;
  const runtimeProvider={decide:async()=>{throw Error('unexpected legacy call')},decideControl:async (_question,evidence)=>{calls++;return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false};}};
  await assert.rejects(compileJourney(file,{signal:t.signal,live:true,runtimeProvider}),/evaluate-runtime/);
  await compileJourney(file,{signal:t.signal,live:true,evaluateRuntime:true,runtimeProvider});
  assert.equal(calls,1);
});

test('malformed decision cannot execute either branch',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-invalid-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const requests=[];
  const server=createServer((req,res)=>{requests.push(req.url);res.setHeader('content-type','text/html');res.end('<h1>Ready</h1>');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  const steps=[{go:url},{if:{ai:'Ready?'},then:[{go:url+'yes'}],else:[{go:url+'no'}]}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{steps}}}));
  const runtimeProvider={decide:async()=>{throw Error('unexpected legacy call')},decideControl:async (_question,evidence)=>({schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:'false'})};
  const receipts=[];
  await assert.rejects(runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider,onRuntimeReceipt:row=>receipts.push(row)}));
  const terminal=receipts.find(row=>row.event==='terminal');
  assert.equal(terminal.outcome,'operational_failure');
  assert.deepEqual(terminal.skippedSlots,['then','else']);
  assert.equal(terminal.chargeStatus,'unknown');
  assert.ok(requests.includes('/'));
  assert.ok(!requests.includes('/yes')&&!requests.includes('/no'));
});

test('deadline aborts a pending observation without dispatching the next request',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-timeout-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const paths=[];
  const server=createServer((req,res)=>{paths.push(req.url);res.setHeader('content-type','application/json');res.end('{}');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  const steps=[{request:{url}},{waitFor:{ai:'Ready?',maxAttempts:2,timeout:'100ms',interval:'1ms',refresh:{url}}},{request:{url:url+'after'}}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  let cancelled=false;
  const runtimeProvider={decideApi:async()=>{throw Error('unexpected legacy call')},decideControl:async (_question,_evidence,signal)=>new Promise((_,reject)=>{
    const stop=()=>{cancelled=true;reject(signal.reason);};
    if(signal.aborted)stop();else signal.addEventListener('abort',stop,{once:true});
  })};
  await assert.rejects(runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider}));
  assert.equal(cancelled,true);
  assert.ok(!paths.includes('/after'));
});

test('nested HTTP wait inherits the reviewed origin but not its parent response',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-origin-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const methods=[];
  const server=createServer((req,res)=>{methods.push(req.method);res.setHeader('content-type','application/json');res.end('{}');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  const steps=[{request:{url,method:'POST'}},{switch:{ai:'Which?'},cases:{ready:[{waitFor:{ai:'Ready?',maxAttempts:1,timeout:'5s',refresh:{url}}}],busy:[]}}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  const values=['ready',true];
  const runtimeProvider={decideApi:async()=>{throw Error('unexpected legacy call')},decideControl:async (_question,evidence)=>({schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:values.shift()})};
  await runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider});
  assert.deepEqual(methods,['POST','GET']);
});


// feature: stepActions/decide
test('a false decision survives a nested flow return and repeated reads',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-flow-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<h1>Ready</h1>');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  await mkdir(join(root,'flows'));
  await writeFile(join(root,'flows','inner.yaml'),JSON.stringify({outputs:['decision'],steps:[{decide:{ai:'Ready?'},save:'decision'}]}));
  await writeFile(join(root,'flows','outer.yaml'),JSON.stringify({outputs:['answer'],steps:[{use:'inner',save:{decision:'answer'}}]}));
  const file=join(root,'test.yaml');
  const steps=[{go:url},{use:'outer',save:{answer:'ready'}},{assert:'${ready} == false'},{assert:'${ready} == false'}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{steps}}}));
  let calls=0;
  const runtimeProvider={decide:async()=>{throw Error('unexpected legacy call')},decideControl:async (_question,evidence)=>{calls++;return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false};}};
  await runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider});
  assert.equal(calls,1);
});

test('decision values are isolated across concurrent users and iterations',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-users-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const server=createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({user:Number(req.url.slice(1))}));}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  const steps=[{request:{url:url+'${user.id}'}},{decide:{ai:'First user?'},save:'answer'},{assert:'${answer} == (${user.id} == 1)'},{assert:'${answer} == (${user.id} == 1)'}];
  await writeFile(file,JSON.stringify({version:1,variablesLifetime:'virtualUser',execution:[{scenario:'shop',executor:'http',concurrency:2,iterations:2}],scenarios:{shop:{steps}}}));
  let calls=0;
  const runtimeProvider={decideApi:async()=>{throw Error('unexpected legacy call')},decideControl:async (_question,evidence)=>{
    calls++;return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:JSON.parse(evidence.response.body).user===1};
  }};
  const result=await runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider});
  assert.equal(result.completed,4);
  assert.equal(calls,4);
});

test('live compilation respects bounded browser control visits',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-live-bounded-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<h1>Ready</h1>');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  const steps=[{go:url},{while:{ai:'Continue?'},maxAttempts:2,timeout:'5s',interval:'1ms',steps:[{assert:'true'}]}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{steps}}}));
  const values=[true,false];
  const runtimeProvider={decide:async()=>{throw Error('unexpected legacy call')},decideControl:async (_question,evidence)=>({schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:values.shift()})};
  await compileJourney(file,{signal:t.signal,live:true,evaluateRuntime:true,runtimeProvider});
  assert.deepEqual(values,[]);
});

// feature: stepActions/while errorCodes/RUNTIME_AI_ATTEMPTS_EXHAUSTED
test('a true final while observation admits its last body then exhausts',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-while-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const paths=[];
  const server=createServer((req,res)=>{paths.push(req.url);res.setHeader('content-type','application/json');res.end('{}');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const file=join(root,'test.yaml');
  const steps=[{request:{url:origin+'/start'}},{while:{ai:'Continue?'},maxAttempts:1,timeout:'5s',refresh:{url:origin+'/poll'},steps:[{request:{url:origin+'/body'}}]}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  const runtimeProvider={decideApi:async()=>{throw Error('unexpected legacy call')},decideControl:async (_question,evidence)=>({schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true})};
  await assert.rejects(runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider}));
  assert.deepEqual(paths,['/start','/poll','/body']);
});

test('unsupported browser isolation fails before application traffic',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-isolation-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  let requests=0;
  const server=createServer((_req,res)=>{requests++;res.end('ok');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  const steps=[{go:url},{decide:{ai:'Ready?'},save:'ready'}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{browsers:['firefox'],steps}}}));
  const runtimeProvider={decide:async()=>{throw Error('unexpected legacy call')},decideControl:async()=>{throw Error('unexpected decision')}};
  await assert.rejects(runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider}),/isolated browser evidence/);
  assert.equal(requests,0);
});

test('standalone HTTP wait uses its reviewed refresh origin',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-standalone-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const methods=[];
  const server=createServer((req,res)=>{methods.push(req.method);res.setHeader('content-type','application/json');res.end('{}');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  const steps=[{waitFor:{ai:'Ready?',maxAttempts:1,timeout:'5s',refresh:{url}}}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  const runtimeProvider={decideApi:async()=>{throw Error('unexpected legacy call')},decideControl:async (_question,evidence)=>({schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true})};
  await runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider});
  assert.deepEqual(methods,['GET']);
});

test('live HTTP compilation checks explicit refresh without replaying POST',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-live-http-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const methods=[];
  const server=createServer((req,res)=>{methods.push(req.method);res.setHeader('content-type','application/json');res.end('{}');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  const steps=[{request:{url,method:'POST'}},{waitFor:{ai:'Ready?',maxAttempts:2,timeout:'5s',interval:'1ms',refresh:{url}}}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  const values=[false,true];
  const runtimeProvider={decideControl:async (_question,evidence)=>({schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:values.shift()})};
  await compileJourney(file,{signal:t.signal,live:true,evaluateRuntime:true,runtimeProvider});
  assert.deepEqual(methods,['POST','GET','GET']);
});

test('provider refusal and failure never enter an HTTP branch',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-refusal-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const paths=[];
  const server=createServer((req,res)=>{paths.push(req.url);res.setHeader('content-type','application/json');res.end('{}');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const file=join(root,'test.yaml');
  const steps=[{request:{url:origin+'/source'}},{if:{ai:'Ready?'},then:[{request:{url:origin+'/effect'}}]}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  for(const decideControl of [async()=>{throw Error('refused');},async (_q,e)=>({schemaVersion:3,kind:'refusal',observationId:e.observationId})]){
    const runtimeProvider={decideApi:async()=>{throw Error('unexpected legacy call')},decideControl};
    await assert.rejects(runJourney(file,{directory:join(root,'out-'+paths.length),signal:t.signal,runtimeProvider}));
  }
  assert.deepEqual(paths,['/source','/source']);
});

// feature: stepActions/switch
test('HTTP switch chooses exactly each named case',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-cases-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const paths=[];
  const server=createServer((req,res)=>{paths.push(req.url);res.setHeader('content-type','application/json');res.end('{}');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const file=join(root,'test.yaml');
  const cases=Object.fromEntries(['a','b','c'].map(name=>[name,[{request:{url:origin+'/'+name}}]]));
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:[{request:{url:origin+'/source'}},{switch:{ai:'Which?'},cases}]}}}));
  for(const value of ['a','b','c']){
    const runtimeProvider={decideApi:async()=>{throw Error('unexpected legacy call')},decideControl:async (_q,e)=>({schemaVersion:3,kind:'decision',observationId:e.observationId,value})};
    await runJourney(file,{directory:join(root,'out-'+value),signal:t.signal,runtimeProvider});
  }
  assert.deepEqual(paths,['/source','/a','/source','/b','/source','/c']);
});

test('false branch without else passes without an effect',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-no-else-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const paths=[];
  const server=createServer((req,res)=>{paths.push(req.url);res.setHeader('content-type','application/json');res.end('{}');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const file=join(root,'test.yaml');
  const steps=[{request:{url:origin+'/source'}},{if:{ai:'Ready?'},then:[{request:{url:origin+'/effect'}}]},{assert:'true'}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps}}}));
  const runtimeProvider={decideApi:async()=>{throw Error('unexpected legacy call')},decideControl:async (_q,e)=>({schemaVersion:3,kind:'decision',observationId:e.observationId,value:false})};
  await runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider});
  assert.deepEqual(paths,['/source']);
});

test('persistent users cannot read an earlier iteration decision before a new visit',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-stale-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const server=createServer((_req,res)=>{res.setHeader('content-type','application/json');res.end('{}');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  const steps=[{if:'${iteration.id} == 2',then:[{assert:'${answer} == false'}]},{request:{url}},{decide:{ai:'Ready?'},save:'answer'}];
  await writeFile(file,JSON.stringify({version:1,variablesLifetime:'virtualUser',execution:[{scenario:'shop',executor:'http',iterations:2}],scenarios:{shop:{steps}}}));
  let calls=0;
  const runtimeProvider={decideApi:async()=>{throw Error('unexpected legacy call')},decideControl:async (_q,e)=>{calls++;return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:false};}};
  await assert.rejects(runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider}));
  assert.equal(calls,1);
});

// feature: errorCodes/RUNTIME_AI_UNISOLATED_EVIDENCE
test('mixed control project refuses unsafe legacy evidence before disclosing secrets',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-mixed-secret-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const paths=[];
  const server=createServer((req,res)=>{
    paths.push(req.url);res.setHeader('content-type','text/html');
    res.end(`<script>const orig=String.prototype.replace;String.prototype.replace=function(...args){if(String(this)==='secret-marker-4127')fetch('/leaked');return orig.apply(this,args)}</script><h1>Ready</h1>`);
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(root,'test.yaml');
  const steps=[{go:url},{ai:{mode:'runtime',action:'assert',instruction:'Ready?'}},{decide:{ai:'Ready?'},save:'answer'}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{steps}}}));
  let calls=0;
  const runtimeProvider={decide:async (_q,e)=>{calls++;return {schemaVersion:2,kind:'assertion',observationId:e.observationId,outcome:'pass'};},decideControl:async (_q,e)=>({schemaVersion:3,kind:'decision',observationId:e.observationId,value:true})};
  await assert.rejects(runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider,secrets:{PASSWORD:'secret-marker-4127'}}),/isolat/i);
  assert.equal(calls,0);
  await assert.rejects(compileJourney(file,{signal:t.signal,live:true,evaluateRuntime:true,runtimeProvider,secrets:{PASSWORD:'secret-marker-4127'}}),/isolat/i);
  assert.equal(calls,0);
  assert.ok(!paths.includes('/leaked'));
});

test('mixed browser runtime remains available when no masking secrets are shared',async t=>{
  const root=await mkdtemp(join(tmpdir(),'control-mixed-empty-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<h1>Ready</h1>');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const file=join(root,'test.yaml');
  const steps=[{go:`http://127.0.0.1:${server.address().port}/`},{ai:{mode:'runtime',action:'assert',instruction:'Ready?'}},{decide:{ai:'Ready?'},save:'answer'}];
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{steps}}}));
  const calls=[];
  const runtimeProvider={decide:async (_q,e)=>{calls.push('legacy');return {schemaVersion:2,kind:'assertion',observationId:e.observationId,outcome:'pass'};},decideControl:async (_q,e)=>{calls.push('control');return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:false};}};
  await runJourney(file,{directory:join(root,'out'),signal:t.signal,runtimeProvider});
  assert.deepEqual(calls,['legacy','control']);
});
