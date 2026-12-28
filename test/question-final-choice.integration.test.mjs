// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney} from '@maxoperf/miniperf';
import {lockPath} from '../dist/journey/compile.js';

const rule=test=>({version:1,domain:'http',cases:[{test,value:true}]});
const provisional=rule({kind:'json',path:'$.status',equals:'confirmed'});
const question={id:'choice',if:{ai:'Is the order confirmed?'},then:[]};

/** A request, a question, a second request that decides the answer, then one step of AI. */
async function journey(t,steps=(origin)=>[{request:{url:origin+'/api/orders/6'}},question,{request:{url:origin+'/api/orders/7'}},{ai:'Read the details at /api/orders/8 for the summary'}]){
  const dir=await mkdtemp(join(tmpdir(),'question-final-')),seen=[],asked=[],steps_=[];
  const server=createServer((request,response)=>{
    seen.push(request.method+' '+request.url);
    const n=request.url.split('/').pop();
    response.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(n==='7'?{order:7,state:'confirmed'}:{order:Number(n),status:'confirmed',state:'confirmed'}));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+server.address().port,file=join(dir,'shop.yaml');
  await writeFile(file,stringify({version:1,baseURL:origin,execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:steps(origin)}}}));
  const compile=(final,extra={})=>compileJourney(file,{signal:t.signal,allowGenerated:true,live:true,
    compileProvider:{replies:2,
      compile:async()=>{steps_.push(1);return [{request:{method:'GET',url:origin+'/api/orders/8'}},{done:true,left:[]}];},
      compilePredicate:async request=>{asked.push(request);return {kind:'compiled',...(request.evidence?.after?final(request):{predicate:provisional,now:true})};}},...extra});
  const lock=async()=>parse(await readFile(lockPath(file),'utf8')).scenarios.shop;
  return {file,seen,asked,compile,lock,steps:steps_,origin};
}
// The final rule reads the field that only the second response names.
const fromSecond=request=>{
  const second=JSON.parse(request.evidence.after.find(entry=>entry.request.url.endsWith('/orders/7')).response.body);
  return {predicate:rule({kind:'json',path:'$.'+Object.keys(second).find(key=>second[key]==='confirmed'),equals:'confirmed'}),now:true};
};

// feature: stepActions/if
test('the final choice uses the results after the question, asks once more, and the lock verifies frozen with every request sent once',async t=>{
  const f=await journey(t);
  await f.compile(fromSecond);
  assert.equal(f.asked.length,2,'one choice and one final choice');
  assert.equal(f.asked[1].evidence.after.length,2,'the second request and the step after it, with their results');
  assert.match(f.asked[1].evidence.after[0].response.body,/"state":"confirmed"/);
  assert.equal(f.asked[1].evidence.entries.at(-1).marked,true);
  // The target saw each request once: the final choice and the new hashes are offline.
  assert.deepEqual(f.seen,['GET /api/orders/6','GET /api/orders/7','GET /api/orders/8']);
  assert.equal(f.steps.length,1);
  const lock=await f.lock();
  assert.deepEqual(lock.controls[0].predicate.cases[0].test,{kind:'json',path:'$.state',equals:'confirmed'});
  // The chain verifies: nothing is asked, nothing is visited.
  f.seen.length=0;
  await f.compile(()=>{throw Error('unexpected question');},{frozen:true,live:undefined,allowGenerated:undefined,compileProvider:{replies:2,compile:async()=>{throw Error('unexpected step');},compilePredicate:async()=>{throw Error('unexpected question');}}});
  assert.deepEqual(f.seen,[]);
  assert.equal(f.asked.length,2);
  // A second compile reuses the lock and asks nothing.
  await f.compile(()=>{throw Error('unexpected question');});
  assert.equal(f.asked.length,2);
  assert.deepEqual((await f.lock()).controls[0].predicate.cases[0].test,{kind:'json',path:'$.state',equals:'confirmed'});
});

// feature: stepActions/if
test('a final rule that answers differently on the marked response is dropped and the first rule stays',async t=>{
  const f=await journey(t);
  await f.compile(()=>({predicate:rule({kind:'json',path:'$.state',equals:'pending'}),now:true}));
  assert.equal(f.asked.length,2);
  assert.deepEqual((await f.lock()).controls[0].predicate,provisional);
  await f.compile(()=>{throw Error('unexpected question');},{frozen:true,live:undefined,allowGenerated:undefined});
  assert.deepEqual(f.seen,['GET /api/orders/6','GET /api/orders/7','GET /api/orders/8']);
});

// feature: stepActions/if
test('no final choice is asked when nothing ran after the question',async t=>{
  const f=await journey(t,origin=>[{request:{url:origin+'/api/orders/6'}},question]);
  await f.compile(()=>{throw Error('unexpected final choice');});
  assert.equal(f.asked.length,1);
});

// feature: stepActions/if
test('a provider that fails the final choice keeps the first rule and the lock verifies',async t=>{
  const f=await journey(t);
  const warnings=[];
  await f.compile(()=>{throw Error('provider down');},{onWarning:w=>warnings.push(w)});
  assert.match(warnings.join(),/final choice/);
  assert.deepEqual((await f.lock()).controls[0].predicate,provisional);
  await f.compile(()=>{throw Error('unexpected question');},{frozen:true,live:undefined,allowGenerated:undefined});
});

// feature: stepActions/if
test('a question gives one line, with the final rule when the final choice replaced it, and with the first rule when it did not',async t=>{
  const f=await journey(t),lines=[];
  await f.compile(fromSecond,{onLine:line=>lines.push(line)});
  const own=lines.filter(line=>line.path===lines.find(item=>item.instruction==='Is the order confirmed?').path&&line.instruction==='Is the order confirmed?');
  assert.equal(own.length,1);
  assert.equal(own[0].result,'compiled');
  assert.deepEqual(own[0].predicate.cases[0].test,{kind:'json',path:'$.state',equals:'confirmed'});
  const kept=await journey(t),keptLines=[];
  await kept.compile(()=>({predicate:rule({kind:'json',path:'$.state',equals:'pending'}),now:true}),{onLine:line=>keptLines.push(line)});
  const same=keptLines.filter(line=>line.instruction==='Is the order confirmed?');
  assert.equal(same.length,1);
  assert.deepEqual(same[0].predicate,provisional);
});

// feature: stepActions/if
test('a final choice that answers with something that is not a rule keeps the first rule and says so on the line of the question',async t=>{
  const f=await journey(t),warnings=[];
  await f.compile(request=>request.evidence.after?{kind:'needs-runtime',type:'unclear'}:{predicate:provisional,now:true},{onWarning:w=>warnings.push(w)});
  assert.equal(f.asked.length,2);
  assert.match(warnings.join('\n'),/the first rule was kept: the later results gave no rule/);
  assert.deepEqual((await f.lock()).controls[0].predicate,provisional);
});

test('a final rule that does not hold on the reply says so, and an invalid one says so',async t=>{
  const holds=await journey(t),warnings=[];
  await holds.compile(()=>({predicate:rule({kind:'json',path:'$.state',equals:'pending'}),now:true}),{onWarning:w=>warnings.push(w)});
  assert.match(warnings.join('\n'),/the first rule was kept: the later rule does not give the same answer as the first one/);
  assert.deepEqual((await holds.lock()).controls[0].predicate,provisional);
  const invalid=await journey(t),bad=[];
  await invalid.compile(()=>({predicate:{version:1,domain:'http',cases:[{test:{kind:'nonsense'},value:true}]},now:true}),{onWarning:w=>bad.push(w)});
  assert.match(bad.join('\n'),/the first rule was kept: the later rule is not valid \(/);
  assert.deepEqual((await invalid.lock()).controls[0].predicate,provisional);
});

// During a visit a live answer needs somebody who can give it.
const live={evaluateRuntime:true,runtimeProvider:{decideControl:async()=>true},authorizeRuntimeControl:()=>true};
const contradicts=()=>({predicate:rule({kind:'json',path:'$.state',equals:'pending'}),now:false});

// feature: stepActions/if
test('two rules that contradict each other on the reply are both dropped, and the question is answered while the test runs',async t=>{
  const f=await journey(t),warnings=[],lines=[];
  await f.compile(contradicts,{...live,onWarning:w=>warnings.push(w),onLine:line=>lines.push(line)});
  assert.equal(f.asked.length,2);
  assert.match(warnings.join('\n'),/two rules for "Is the order confirmed\?" that contradict each other on the same reply, so neither was kept\. It is answered while the test runs/);
  const [control]=(await f.lock()).controls;
  assert.equal(control.mode,'runtime');
  assert.equal('predicate' in control,false);
  const [line]=lines.filter(item=>item.instruction==='Is the order confirmed?');
  assert.equal(line.live,'unclear');
  assert.equal(line.predicate,undefined);
  // The lock verifies as it is, and nothing is asked or visited again.
  f.seen.length=0;
  await f.compile(()=>{throw Error('unexpected question');},{authorizeRuntimeControl:()=>true,frozen:true,live:undefined,allowGenerated:undefined});
  await f.compile(()=>{throw Error('unexpected question');},live);
  assert.deepEqual([f.seen,f.asked.length],[[],2]);
});

test('two rules that contradict each other stop the compile where a live answer is not allowed, and no lock is written',async t=>{
  const f=await journey(t);
  await assert.rejects(f.compile(contradicts,{...live,authorizeRuntimeControl:()=>false}),/contradict each other on the same reply, so neither was kept\. Deciding the question while the test runs is not allowed here\. Write what to look at/);
  await assert.rejects(f.lock(),{code:'ENOENT'});
});

const chrome=process.env.MINIPERF_TEST_CHROME;
const words='Order status: pending',pageRule=test=>({version:2,domain:'browser',cases:[{test:{kind:'text',contains:words,...test},value:true}]});
for(const [name,first,now,mode] of [
  ['an inverted first rule and a correct final rule for exact words leave no rule',{not:true},true,'runtime'],
  ['a first and a final rule for exact words that agree leave a rule',{},false,'compiled']])
  test(name,{skip:!chrome&&'Set MINIPERF_TEST_CHROME'},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'question-page-')),asked=[];
    const server=createServer((request,response)=>response.writeHead(200,{'content-type':'text/html'}).end('<title>Order</title><p>Order status: '+(request.url==='/later'?'pending':'shipped')+'</p>'));
    await new Promise(done=>server.listen(0,'127.0.0.1',done));
    t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
    const file=join(dir,'page.yaml'),origin='http://127.0.0.1:'+server.address().port;
    await writeFile(file,stringify({version:1,baseURL:origin,execution:[{scenario:'shop',executor:'browser'}],scenarios:{shop:{steps:[
      {go:origin+'/now'},{id:'choice',if:{ai:`Does the visible page text contain the exact string "${words}"?`},then:[]},{go:origin+'/later'}]}}}));
    await compileJourney(file,{signal:t.signal,allowGenerated:true,live:true,...live,compileProvider:{replies:2,compile:async()=>{throw Error('unexpected step');},
      compilePredicate:async request=>{asked.push(request);return {kind:'compiled',...(request.evidence?.after?{predicate:pageRule({}),now:false}:{predicate:pageRule(first),now})};}}});
    assert.equal(asked.length,2,'one choice and one final choice');
    const [control]=parse(await readFile(lockPath(file),'utf8')).scenarios.shop.controls;
    assert.equal(control.mode,mode);
    if(mode==='compiled')assert.deepEqual(control.predicate,pageRule({}));else assert.equal('predicate' in control,false);
  });
