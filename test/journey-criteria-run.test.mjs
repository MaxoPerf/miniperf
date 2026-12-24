// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '../dist/journey/api.js';
import {validate} from '../dist/schemas/index.js';

const cli=resolve('dist/cli.js');
const fail=(rule='fail > 1%')=>[rule];

// `answer` sees the path and how often it was asked, and returns a status, 'reset', 'hang' or a JSON value.
async function project(t,{steps,criteria,answer=()=>200,execution={iterations:200},extra={}}){
  const dir=await mkdtemp(join(tmpdir(),'budget run '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits={};
  const server=createServer((req,res)=>{
    const n=hits[req.url]=(hits[req.url]??0)+1,got=answer(req.url,n);
    if(got==='reset')return req.socket.destroy();
    if(got==='hang')return;
    if(typeof got==='object')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(got));
    res.writeHead(got).end('ok');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const file=join(dir,'shop.yaml');
  await writeFile(file,stringify({version:1,baseURL:'http://127.0.0.1:'+server.address().port,...extra,
    scenarios:{shop:{steps}},execution:[{scenario:'shop',executor:'http',...execution}],
    ...(criteria&&{reporting:[{module:'passfail',criteria}]})}));
  return {dir,file,hits,server};
}
async function run(t,options,settings={}){
  const made=await project(t,options);
  const result={...made,output:join(made.dir,'out')};
  try{result.report=await runJourney(made.file,{directory:result.output,signal:t.signal,frozen:true,...settings});result.code=0;}
  catch(error){result.error=error;result.code=error.exitCode??1;}
  return result;
}
// The first `count` requests of /health fail.
const first=(count,got=500,path='/health')=>(url,n)=>url===path&&n<=count?got:200;
const health=[{request:'/health'}];

test('failed iterations within a fail rule are counted and the users go on',async t=>{
  const one=await run(t,{steps:health,criteria:fail(),answer:first(1)});
  assert.equal(one.code,0,one.error?.message);
  assert.deepEqual([one.hits['/health'],one.report.completed,one.report.failedIterations,one.report.failed],[200,199,1,0]);
  assert.deepEqual(validate('journey-run-result','1.2.0',one.report),[]);
  const five=await run(t,{steps:health,criteria:fail(),answer:first(5)});
  assert.equal(five.code,3,five.error?.message);
  assert.equal(five.hits['/health'],200);
});

test('without a fail rule that counts the sample, the user ends and the run exits 1',async t=>{
  for(const criteria of [['p95 > 500ms'],undefined,['succ < 1%'],['hits < 1']]){
    const got=await run(t,{steps:health,criteria,answer:first(1),execution:{iterations:20}});
    assert.equal(got.code,1,String(criteria));
    assert.ok(got.hits['/health']<20,String(criteria));
  }
});

test('a fail rule covers only the samples it counts',async t=>{
  const steps=[{transaction:'Health',steps:health},{transaction:'Checkout',steps:[{request:'/checkout'}]}];
  const other=await run(t,{steps,criteria:['fail of Health > 1%'],answer:()=>200,execution:{iterations:20}});
  assert.equal(other.code,0,other.error?.message);
  const hidden=await run(t,{steps,criteria:['fail of Health > 1%'],answer:url=>url==='/checkout'?500:200,execution:{iterations:20}});
  assert.equal(hidden.code,1);
  assert.equal(hidden.hits['/checkout'],1);
  const named=[{label:'Health',request:'/health'},{label:'Other',request:'/other'}];
  const own=await run(t,{steps:named,criteria:['fail of Health > 1%'],answer:first(1)});
  assert.equal(own.code,0,own.error?.message);
  assert.equal(own.report.failedIterations,1);
});

test('a mixed scenario counts a step outside its transactions only for a rule over everything',async t=>{
  const steps=[{request:'/health'},{transaction:'Checkout',steps:[{request:'/checkout'}]}];
  const all=await run(t,{steps,criteria:fail(),answer:first(1)});
  assert.equal(all.code,0,all.error?.message);
  assert.equal(all.report.failedIterations,1);
  const scoped=await run(t,{steps,criteria:['fail of Checkout > 1%'],answer:first(1),execution:{iterations:20}});
  assert.equal(scoped.code,1);
});

test('a refused connection counts, with no response code of its own',async t=>{
  const steps=[{request:'/health'}];
  const one=await run(t,{steps,criteria:['fail > 1%','rc5?? > 0'],answer:first(1,'reset')});
  assert.equal(one.code,0,one.error?.message);
  assert.equal(one.report.failedIterations,1);
  const every=await run(t,{steps,criteria:['rc5?? > 0'],answer:()=>'reset',execution:{iterations:20}});
  assert.equal(every.code,1);
});

test('a status the step fails on is judged by the rules that count it',async t=>{
  const alone=await run(t,{steps:health,criteria:['rc500 > 0'],answer:first(1),execution:{iterations:20}});
  assert.equal(alone.code,1);
  const counted=await run(t,{steps:health,criteria:['fail > 50%','rc500 > 0'],answer:first(1),execution:{iterations:20}});
  assert.equal(counted.code,3,counted.error?.message);
  const expected=await run(t,{steps:[{request:{url:'/health',status:500}}],criteria:['rc500 > 0'],answer:()=>500,execution:{iterations:2}});
  assert.equal(expected.code,3,expected.error?.message);
  const wrong=await run(t,{steps:[{request:{url:'/health',assertJsonpath:{'$.state':'ok'}}}],criteria:['p95 > 500ms'],answer:()=>({state:'no'}),execution:{iterations:20}});
  assert.equal(wrong.code,1);
});

test('a timed run goes on after failures and waits between fast ones',async t=>{
  const got=await run(t,{steps:health,criteria:['fail > 100%'],answer:()=>500,execution:{duration:'1s'}});
  assert.equal(got.code,0,got.error?.message);
  assert.ok(got.hits['/health']>2&&got.hits['/health']<=11,String(got.hits['/health']));
  assert.equal(got.report.completed,0);
  assert.equal(got.report.failedIterations,got.hits['/health']);
});

// Every class that is counted. Each runs three iterations of which all fail.
for(const [name,step,answer,executor] of [
  ['a wrong status',{request:'/health'},()=>500],
  ['a wrong JSON value',{request:{url:'/health',assertJsonpath:{'$.a':1}}},()=>({a:2})],
  ['a timeout',{request:{url:'/health',timeout:'300ms'}},()=>'hang'],
  ['an uncertain delivery',{request:{url:'/health',method:'POST'}},()=>'reset'],
  ['a refused connection',{request:'@closed/'},()=>200],
  ['an unknown host',{request:'http://nothing.invalid/'},()=>200],
  ['a refused websocket',{websocket:{url:'ws://@closed/',timeout:'2s'}},()=>200],
  ['a failed browser navigation',{go:'@closed/'},()=>200,'browser'],
  ['a missing element',{click:'#missing'},()=>200,'browser'],
])test(name+' is a failed step',async t=>{
  // An address nothing listens on. Low ports are refused by the client itself, which is another error.
  const free=createServer().listen(0,'127.0.0.1');
  await once(free,'listening');
  const closed='127.0.0.1:'+free.address().port;
  await new Promise(done=>free.close(done));
  const at=JSON.parse(JSON.stringify(step).replaceAll('ws://@closed','ws://'+closed).replaceAll('@closed','http://'+closed));
  const steps=executor?[{go:'/page'},at]:[at];
  const got=await run(t,{steps,criteria:['fail > 1%'],answer,execution:{iterations:3,...(executor&&{executor})},...(executor&&{extra:{browser:{timeout:'1s'}}})});
  assert.equal(got.code,3,got.error?.message);
  assert.equal(got.report,undefined);
  const summary=JSON.parse(await readFile(join(got.output,'run-summary.json'),'utf8'));
  assert.equal(summary.criteria[0].actual,100);
});

// Everything else still ends the run, also with a fail rule over everything.
test('a stop is no failed step',async t=>{
  const stop=new AbortController();
  const got=await run(t,{steps:health,criteria:fail(),answer:()=>{setTimeout(()=>stop.abort(),50);return 'hang';}},{signal:stop.signal});
  assert.equal(got.code,1);
  assert.equal(got.hits['/health'],1);
});
test('the end of the drain time is no failed step',async t=>{
  const got=await run(t,{steps:health,criteria:['fail > 1%'],answer:()=>'hang',execution:{duration:'300ms'}},{drainGraceMs:100});
  assert.equal(got.report?.failedIterations,undefined);
  assert.equal(got.hits['/health'],1);
});
for(const [name,options,settings,message] of [
  ['end of data',{steps:[{request:'/health?u=${users.name}'}],extra:{datasets:{users:{rows:[{name:'a'}]}}}},{},/users/],
  ['a missing secret',{steps:[{request:'/health?k=${secret.KEY}'}]},{},/KEY/],
  ['a missing variable',{steps:[{request:'/health?k=${nothing}'}]},{},/nothing/],
])test(name+' ends the run',async t=>{
  const got=await run(t,{...options,criteria:fail(),execution:{iterations:5}},settings);
  assert.equal(got.code,1,got.error?.message);
  assert.match(got.error.message,message);
});
test('a hook error ends the run',async t=>{
  const pluginHooks={has:()=>true,async emit(event){if(event==='beforeStep')throw Error('hook broke');},async around(phase,signal,work){return work();}};
  const got=await run(t,{steps:health,criteria:fail(),execution:{iterations:5}},{pluginHooks});
  assert.equal(got.code,1);
  assert.match(got.error.message,/hook broke/);
});
test('a refusal by the AI provider ends the run',async t=>{
  let asked=0;
  const runtimeProvider={async decideApi(){asked++;throw Object.assign(Error('quota'),{status:429});}};
  const got=await run(t,{steps:[{request:'/health'},{ai:{instruction:'Is the order confirmed?',action:'assert',mode:'runtime'}}],
    criteria:fail(),answer:()=>({state:'ok'}),execution:{iterations:5}},{runtimeProvider,frozen:false,allowGenerated:true});
  assert.equal(got.code,1,got.error?.message);
  assert.equal(asked,1);
  assert.equal(got.hits['/health'],1);
});
test('a lost browser ends the run',async t=>{
  const debug={check(){},opened(){},afterStep(){},async beforeStep(index,page){if(index===1)await page.context().browser().close();}};
  const got=await run(t,{steps:[{go:'/page'},{click:'body'}],criteria:fail(),execution:{iterations:3,executor:'browser'}},{debug});
  assert.equal(got.code,1,got.error?.message);
  assert.equal(got.hits['/page'],1);
});

test('the command line names the failed iterations once, and ci reports no failure',async t=>{
  const made=await project(t,{steps:health,criteria:fail(),execution:{iterations:200}});
  made.server.removeAllListeners('request');
  let asked=0;
  made.server.on('request',(req,res)=>res.writeHead(++asked%200===0?500:200).end('ok'));
  const command=args=>new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:made.dir,timeout:60000,
    env:{...process.env,GITHUB_ACTIONS:'true'}},(error,stdout,stderr)=>done({code:error?error.code:0,output:stdout+stderr})));
  const ran=await command(['run','shop.yaml','--frozen']);
  assert.equal(ran.code,0,ran.output);
  assert.match(ran.output,/Completed 199 iterations, 1 failed within the limit: miniperf inspect\nResults: /);
  assert.equal(ran.output.match(/within the limit/g).length,1);
  const json=await command(['run','shop.yaml','--frozen','--json']);
  assert.equal(JSON.parse(json.output.trim().split('\n').at(-1)).failedIterations,1,json.output);
  const ci=await command(['ci','--tests','shop.yaml','--frozen','--format','junit,sarif','--output','reports']);
  assert.equal(ci.code,0,ci.output);
  assert.doesNotMatch(ci.output,/::error/);
  const reports=await readdir(join(made.dir,'reports'),{recursive:true});
  const read=suffix=>readFile(join(made.dir,'reports',reports.find(name=>name.includes(suffix))),'utf8');
  assert.doesNotMatch(await read('.xml'),/<failure/);
  assert.deepEqual(JSON.parse(await read('sarif.json')).runs[0].results,[]);
});

test('a judge that gives no verdict ends the run, whatever the rules say',async t=>{
  // No judge is configured, so the answer is judge_unavailable.
  const got=await run(t,{steps:[{request:{url:'/health',status:200,judge:{rubric:'The answer is ok.'}}}],criteria:['fail > 100%'],execution:{iterations:3}});
  assert.equal(got.code,1,got.error?.message);
  assert.match(String(got.error?.message),/judge_unavailable/);
  assert.equal(got.hits['/health'],1);
});
