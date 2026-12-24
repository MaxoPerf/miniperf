// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {stringify} from 'yaml';
import {compileJourney,runJourney} from '@maxoperf/miniperf';
import {pluginHookEvents} from '../dist/plugin-hooks.js';
import {reader} from './helpers-reader.mjs';

// The fixture plugins are unsigned and these tests are not about signing. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

// One packed third-party plugin subscribes to every declared project event and records the order it observes.
async function fixture(t,scenarioSteps,{failOn,browser,execution}={}) {
  const dir=await mkdtemp(join(tmpdir(),'miniperf-hook-matrix-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const plugin=join(dir,'plugin'),project=join(dir,'project');
  await mkdir(plugin);await mkdir(project);
  await writeFile(join(plugin,'package.json'),JSON.stringify({name:'matrix-plugin',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(plugin,'index.js'),`import {appendFileSync} from 'node:fs';
export default {manifest:${JSON.stringify({id:'mx',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:[]})},
contributions:{hooks:{all:{events:${JSON.stringify(pluginHookEvents)},run:c=>{appendFileSync(${JSON.stringify(join(dir,'events'))},c.event+' ');
  if(c.event===${JSON.stringify(failOn??'')}) throw new Error('matrix fault');}}}}};`);
  execFileSync('npm',['pack','--silent','--pack-destination',dir],{cwd:plugin,stdio:'pipe'});
  await writeFile(join(project,'package.json'),JSON.stringify({name:'p',version:'1.0.0',private:true,type:'module'}));
  execFileSync('npm',['install','--ignore-scripts','--no-audit','--no-fund',join(dir,'matrix-plugin-1.0.0.tgz')],{cwd:project,stdio:'pipe'});
  await writeFile(join(project,'log.mjs'),'export function action(){return 1}');
  const file=join(project,'miniperf.yaml');
  await writeFile(file,stringify({...(execution&&{version:1,execution}),tools:{log:'./log.mjs'},scenarios:{cart:{browser,steps:scenarioSteps}}}));
  return {
    run:({signal=new AbortController().signal,...options}={})=>runJourney(file,{signal,trustTools:true,directory:join(project,'out'),plugins:['matrix-plugin'],pluginDir:project,capabilities:undefined,...options}),
    compile:options=>compileJourney(file,{signal:new AbortController().signal,plugins:['matrix-plugin'],pluginDir:project,...options}),
    results:async()=>(await Promise.all((await readdir(join(project,'out'))).filter(name=>name.endsWith('.ldjson'))
      .map(name=>readFile(join(project,'out',name),'utf8')))).join(''),
    events:async()=>(await readFile(join(dir,'events'),'utf8').catch(()=>'')).trim().split(' ').filter(Boolean)
  };
}

// feature: hookEvents/beforeLoad hookEvents/afterLoad hookEvents/beforeValidate hookEvents/afterValidate hookEvents/beforeCompile hookEvents/afterCompile hookEvents/beforeResolve hookEvents/afterResolve hookEvents/beforeSample hookEvents/afterSample hookEvents/beforeAggregate hookEvents/afterAggregate hookEvents/beforeReport hookEvents/afterReport hookEvents/beforeExport hookEvents/afterExport hookEvents/beforeRun hookEvents/afterRun hookEvents/beforeWorker hookEvents/afterWorker hookEvents/beforeUser hookEvents/afterUser hookEvents/beforeIteration hookEvents/afterIteration hookEvents/beforeScenario hookEvents/afterScenario hookEvents/beforeTransaction hookEvents/afterTransaction hookEvents/beforeStep hookEvents/afterStep hookEvents/beforeRequest hookEvents/afterRequest hookEvents/beforeTool hookEvents/afterTool hookEvents/beforeLoop hookEvents/afterLoop hookEvents/beforeLoopItem hookEvents/afterLoopItem hookEvents/beforeBranch hookEvents/afterBranch hookEvents/teardown
test('a packed plugin sees every phase pair opened and closed in nesting order, then teardown last',async t=>{
  const server=createServer((_,res)=>res.end('ok'));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port;
  const {run,events}=await fixture(t,[
    {transaction:'Shop',steps:[{request:{url}},{call:'log.action'},{repeat:1,steps:[{call:'log.action'}]},{if:true,then:[{assert:true}],else:[]}]}]);
  await run();
  const seen=await events();
  // Walk the stream with a stack: every after<Phase> must close the innermost open before<Phase>.
  const open=[],closed=new Set();
  for(const event of seen){
    const begin=/^before(.+)$/.exec(event),end=/^after(.+)$/.exec(event);
    if(begin) open.push(begin[1]);
    else if(end){assert.equal(open.pop(),end[1],`after${end[1]} closes the innermost phase in ${seen.join(' ')}`);closed.add(end[1]);}
  }
  assert.deepEqual(open,[],'every opened phase is closed');
  assert.equal(seen.at(-1),'teardown');
  assert.equal(seen.filter(e=>e==='teardown').length,1,'teardown runs once');
  for(const phase of ['Load','Validate','Compile','Resolve','Sample','Aggregate','Report','Export','Run','Worker','User','Iteration','Scenario','Transaction','Step','Request','Tool','Loop','LoopItem','Branch'])
    assert.ok(closed.has(phase),`${phase} observed in ${seen.join(' ')}`);
  assert.deepEqual(seen.slice(0,10),['beforeLoad','afterLoad','beforeValidate','afterValidate','beforeCompile','afterCompile',
    'beforeResolve','afterResolve','beforeRun','beforeWorker']);
  assert.ok(seen.indexOf('afterAggregate')<seen.indexOf('afterRun'),'results are aggregated inside the run');
  assert.ok(seen.indexOf('beforeRequest')<seen.indexOf('afterRequest'));
  assert.ok(!seen.includes('onFailure')&&!seen.includes('onCancel'));
});

const balanced=seen=>{
  const open=[];
  for(const event of seen){
    const begin=/^before(.+)$/.exec(event),end=/^after(.+)$/.exec(event);
    if(begin) open.push(begin[1]);else if(end) assert.equal(open.pop(),end[1],seen.join(' '));
  }
  assert.deepEqual(open,[],seen.join(' '));
};

// feature: hookEvents/onFailure
test('a failing step drains every opened phase, then onFailure before afterRun and teardown, never onCancel',async t=>{
  const failed=await fixture(t,[{assert:false}]);
  await assert.rejects(failed.run(),/Assertion failed/);
  const seen=await failed.events();
  balanced(seen);
  assert.deepEqual(seen.slice(-3),['onFailure','afterRun','teardown']);
  assert.ok(seen.indexOf('beforeStep')<seen.indexOf('afterStep'),'the failed step was still closed');
  assert.ok(!seen.includes('onCancel'));
});

// feature: hookEvents/onCancel
test('a run cancelled while a request is in flight reports onCancel, not onFailure, and ends with teardown',async t=>{
  const sockets=new Set();
  const server=createServer(()=>{});
  server.on('connection',socket=>sockets.add(socket));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{for(const socket of sockets) socket.destroy();server.close();});
  const {run,events}=await fixture(t,[{request:{url:'http://127.0.0.1:'+server.address().port}}]);
  const stop=new AbortController();
  const done=run({signal:stop.signal});
  const settled=done.then(()=>undefined,error=>error);
  for(let i=0;i<200&&!(await events()).includes('beforeRequest');i++) await new Promise(r=>setTimeout(r,50));
  stop.abort(new Error('stop'));
  assert.ok(await settled,'the cancelled run rejects');
  const seen=await events();
  balanced(seen);
  assert.deepEqual(seen.slice(-3),['onCancel','afterRun','teardown']);
  assert.ok(!seen.includes('onFailure'),seen.join(' '));
});

test('a plugin fault in a before phase fails the run, closes the opened phases and drains onFailure and teardown',async t=>{
  const {run,events}=await fixture(t,[{call:'log.action'}],{failOn:'beforeTool'});
  await assert.rejects(run(),/matrix fault/);
  const seen=await events();
  balanced(seen);
  assert.deepEqual(seen.slice(-3),['onFailure','afterRun','teardown']);
  assert.ok(seen.indexOf('beforeTool')>seen.indexOf('beforeStep'));
});

// feature: hookEvents/beforeLine hookEvents/afterLine
test('compiling sees the project load, the compile and each AI line once',async t=>{
  const {compile,events}=await fixture(t,[{ai:'Go to https://example.com'}]);
  await compile({compileProvider:reader});
  assert.deepEqual(await events(),['beforeLoad','afterLoad','beforeCompile','beforeLine','afterLine','afterCompile']);
});

test('a failing before hook never drops the sample it wraps',async t=>{
  const {run,events,results}=await fixture(t,[{call:'log.action'}],{failOn:'beforeSample'});
  await assert.rejects(run(),/matrix fault/);
  assert.match(await results(),/log\.action|Step 1/);
  assert.equal((await events()).at(-1),'teardown');
});

const inside=(seen,event,phase)=>{
  const at=seen.indexOf(event);
  assert.ok(at>=0,`${event} in ${seen.join(' ')}`);
  assert.ok(seen.lastIndexOf('before'+phase,at)>seen.lastIndexOf('after'+phase,at),`${event} inside ${phase}: ${seen.join(' ')}`);
};

// feature: hookEvents/onRetry hookEvents/onSkip
test('a packed plugin sees onRetry inside the retried request and onSkip inside the branch that skips',async t=>{
  let hits=0;
  const server=createServer((_,res)=>res.writeHead(++hits===1?503:200).end());
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>server.close());
  const {run,events}=await fixture(t,[
    {request:{url:'http://127.0.0.1:'+server.address().port,retry:{attempts:2,delayMs:1,statuses:[503]}}},
    {if:false,then:[{call:'log.action'}]}]);
  await run();
  const seen=await events();
  balanced(seen);
  inside(seen,'onRetry','Request');
  inside(seen,'onSkip','Branch');
  for(const event of ['onRetry','onSkip']) assert.equal(seen.filter(e=>e===event).length,1,event);
});

// feature: hookEvents/beforeDecision hookEvents/afterDecision hookEvents/beforeInference hookEvents/afterInference
test('a packed plugin sees each runtime AI step as an Inference pair inside its Decision pair',async t=>{
  const server=createServer((_,res)=>res.writeHead(200,{'content-type':'application/json'}).end('{"state":"ready"}'));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>server.close());
  const {run,compile,events}=await fixture(t,[{request:{url:'http://127.0.0.1:'+server.address().port}},
    {ai:{mode:'runtime',action:'assert',instruction:'Check the state'}}],
    {execution:[{executor:'http',scenario:'cart',iterations:1}]});
  await compile();
  const compiled=(await events()).length;
  await run({runtimeProvider:{supportsVision:false,
    decideApi:async(_,{observationId})=>({schemaVersion:2,kind:'assertion',observationId,outcome:'pass'})}});
  const seen=(await events()).slice(compiled);
  balanced(seen);
  inside(seen,'beforeInference','Decision');
  inside(seen,'afterInference','Decision');
  for(const event of ['beforeDecision','afterDecision','beforeInference','afterInference'])
    assert.equal(seen.filter(e=>e===event).length,1,event);
});

const chrome=process.env.MINIPERF_TEST_CHROME;
// feature: hookEvents/beforeQuestion hookEvents/afterQuestion hookEvents/beforeSession hookEvents/afterSession hookEvents/beforePage hookEvents/afterPage hookEvents/beforeBrowser hookEvents/afterBrowser hookEvents/beforeNavigation hookEvents/afterNavigation
test('a packed plugin sees the compile question, the browser session, navigation and each opened page',{skip:!chrome,timeout:90000},async t=>{
  const server=createServer((_,res)=>{
    res.setHeader('content-type','text/html');
    res.end('<button id="first">Duplicate</button><button id="second">Duplicate</button>');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.closeAllConnections();server.close();});
  const url='http://127.0.0.1:'+server.address().port;
  const {run,compile,events}=await fixture(t,[{go:url},{ai:'Click Duplicate'},{openWindow:url}],{browser:{executablePath:chrome}});
  await compile({compileProvider:reader,live:true,trustTools:true,onQuestion:async q=>({questionId:q.id,optionId:'second'})});
  const compiled=await events();
  assert.ok(compiled.indexOf('beforeQuestion')>compiled.indexOf('beforeLine'),compiled.join(' '));
  assert.ok(compiled.indexOf('afterQuestion')<compiled.indexOf('afterLine'),compiled.join(' '));
  await run({frozen:true});
  const seen=(await events()).slice(compiled.length);
  const count=event=>seen.filter(e=>e===event).length;
  assert.equal(count('beforeSession'),1);
  assert.equal(count('afterSession'),1);
  assert.equal(count('beforePage'),2,'the first page and the opened window');
  assert.equal(count('afterPage'),2);
  assert.ok(seen.indexOf('beforeSession')<seen.indexOf('beforeBrowser'));
  assert.ok(seen.indexOf('afterSession')>seen.indexOf('afterUser'),'the session closes with its user');
  balanced(seen.filter(e=>!e.endsWith('Session')));
  assert.equal(count('beforeBrowser'),1);
  assert.equal(count('afterBrowser'),1);
  assert.equal(count('beforeNavigation'),1,'only the page load, not the click or the new window');
  assert.equal(count('afterNavigation'),1);
  inside(seen,'beforeNavigation','Step');
  inside(seen,'afterNavigation','Step');
});
