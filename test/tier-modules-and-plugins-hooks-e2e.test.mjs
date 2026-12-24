// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';
import {pluginHookEvents} from '../dist/plugin-hooks.js';
import {readerEnv} from './helpers-reader.mjs';

const chrome=process.env.MINIPERF_TEST_CHROME;
const manifest={id:'watch',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:[]};

async function listen(t,answer) {
  const server=createServer(answer);
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}
/** A project with an installed plugin. `run` starts the command and returns each event that the plugin saw. */
async function project(t,steps,{hook='{events:EVENTS,run:log}',execution={},...scenario}={}) {
  const cwd=await mkdtemp(join(tmpdir(),'hook-events-')),log=join(cwd,'events.jsonl'),pack=join(cwd,'node_modules/watch-plugin');
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await mkdir(pack,{recursive:true});
  await writeFile(join(cwd,'package.json'),'{"private":true,"dependencies":{"watch-plugin":"1.0.0"}}');
  await writeFile(join(pack,'package.json'),JSON.stringify({name:'watch-plugin',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(pack,'index.js'),`import {appendFileSync} from 'node:fs';
const EVENTS=${JSON.stringify(pluginHookEvents)};
const log=c=>appendFileSync(${JSON.stringify(log)},JSON.stringify([c.event,c.scope.user?.id??null,c.draining])+'\\n');
export default {manifest:${JSON.stringify(manifest)},contributions:{hooks:{all:${hook}}}};`);
  await writeFile(join(cwd,'log.mjs'),'export const action=()=>1;');
  await writeFile(join(cwd,'shop.yaml'),stringify({version:1,tools:{log:'./log.mjs'},execution:[{scenario:'cart',iterations:1,...execution}],
    scenarios:{cart:{...scenario,steps}}}));
  const {env}=await readerEnv(t);
  return async(args=[],{until,vars,answers}={})=>{
    await rm(log,{force:true});
    const argv=[process.execPath,resolve('dist/cli.js'),'run','shop.yaml','--plugin','watch-plugin','--trust-tools','--allow-generated','--plain',...args];
    const options={cwd,env:{...env,MINIPERF_ALLOW_UNSIGNED_PLUGINS:'1',...answers&&{CI:''},...vars}};
    // Questions need a terminal and no CI.
    const child=answers?spawn('python3',[resolve('test/fixtures/ai-gate-pty.py')],{timeout:80000}):spawn(argv[0],argv.slice(1),{...options,timeout:60000});
    if(answers)child.stdin.end(JSON.stringify({argv,...options,answers}));
    let text='';
    for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>text+=chunk);
    const ended=new Promise(done=>child.on('close',code=>done(code)));
    const read=async()=>(await readFile(log,'utf8').catch(()=>'')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
    if(until) {
      while(child.exitCode===null&&!(await read()).some(([event])=>event===until))await new Promise(done=>setTimeout(done,50));
      child.kill('SIGINT');
    }
    let code=await ended;
    const calls=await read();
    if(answers)({code,output:text}=JSON.parse(text));
    return {code,text,calls,seen:calls.map(([event])=>event)};
  };
}
/** Every phase closes the phase that opened last. */
function balanced({seen,text}) {
  const open=[];
  for(const event of seen)if(event.startsWith('before'))open.push(event.slice(6));
    else if(event.startsWith('after'))assert.equal(open.pop(),event.slice(5),seen.join(' '));
  assert.deepEqual(open,[],text);
}
const between=(seen,event,phase)=>{
  const at=seen.indexOf(event);
  assert.ok(at>seen.indexOf('before'+phase)&&at<seen.lastIndexOf('after'+phase),event+' inside '+phase+': '+seen.join(' '));
};
const once=(seen,...events)=>{for(const event of events)assert.equal(seen.filter(name=>name===event).length,1,event+': '+seen.join(' '));};

// feature: hookEvents/beforeLoad hookEvents/afterLoad hookEvents/beforeValidate hookEvents/afterValidate hookEvents/beforeResolve hookEvents/afterResolve hookEvents/beforeCompile hookEvents/afterCompile hookEvents/beforeLine hookEvents/afterLine hookEvents/beforeSample hookEvents/afterSample hookEvents/beforeAggregate hookEvents/afterAggregate hookEvents/beforeReport hookEvents/afterReport hookEvents/beforeExport hookEvents/afterExport hookEvents/beforeRun hookEvents/afterRun hookEvents/beforeWorker hookEvents/afterWorker hookEvents/beforeUser hookEvents/afterUser hookEvents/beforeIteration hookEvents/afterIteration hookEvents/beforeScenario hookEvents/afterScenario hookEvents/beforeTransaction hookEvents/afterTransaction hookEvents/beforeStep hookEvents/afterStep hookEvents/beforeLoop hookEvents/afterLoop hookEvents/beforeLoopItem hookEvents/afterLoopItem hookEvents/beforeBranch hookEvents/afterBranch hookEvents/beforeRequest hookEvents/afterRequest hookEvents/beforeTool hookEvents/afterTool hookEvents/onSkip hookEvents/onRetry hookEvents/teardown pluginContributions/hooks
test('a run calls an installed plugin around each phase, before a retry, on a skipped branch and at the end',async t=>{
  const hits=[];
  const url=await listen(t,(req,res)=>{hits.push(req.url);res.writeHead(hits.length===1?503:200).end('ok');});
  const run=await project(t,[{transaction:'Shop',steps:[
    {request:{url:url+'/first',retry:{attempts:2,delayMs:1,statuses:[503]}}},
    {ai:'Expect status 200'},
    {call:'log.action'},
    {repeat:1,steps:[{assert:true}]},
    {if:false,then:[{assert:true}]}]}],{execution:{executor:'http'}});
  const result=await run();
  assert.equal(result.code,0,result.text);
  assert.deepEqual(hits,['/first','/first']);
  balanced(result);
  const {seen}=result;
  assert.deepEqual(seen.slice(0,12),['beforeLoad','afterLoad','beforeValidate','afterValidate','beforeCompile','beforeLine','afterLine','afterCompile',
    'beforeResolve','afterResolve','beforeRun','beforeWorker']);
  for(const [outer,...inner] of [['Run','Worker','Aggregate'],['Worker','User'],['User','Iteration'],['Iteration','Scenario'],['Scenario','Transaction'],
    ['Transaction','Step','Loop','Branch','Sample'],['Step','Request','Tool'],['Loop','LoopItem']])
    for(const phase of inner){between(seen,'before'+phase,outer);between(seen,'after'+phase,outer);}
  between(seen,'onRetry','Request');
  between(seen,'onSkip','Branch');
  once(seen,'onRetry','onSkip','teardown',...['Loop','LoopItem','Tool','Report','Export','Aggregate','Transaction'].flatMap(phase=>['before'+phase,'after'+phase]));
  assert.equal(seen.filter(event=>event==='beforeRequest').length,1);
  assert.equal(seen.at(-1),'teardown');
});

// feature: hookEvents/onFailure
test('a failed step reaches onFailure, and a plugin that throws stops the run before the request',async t=>{
  let hits=0;
  const url=await listen(t,(_,res)=>{hits++;res.end('ok');});
  const failed=await (await project(t,[{request:{url,assert:{status:201}}}]))();
  assert.equal(failed.code,1,failed.text);
  balanced(failed);
  once(failed.seen,'onFailure');
  assert.ok(!failed.seen.includes('onCancel'));
  assert.equal(hits,1);

  const guard=await project(t,[{request:{url}}],{hook:"{events:EVENTS,run:c=>{log(c);if(c.event==='beforeRequest'&&process.env.GUARD)throw Error('guarded');}}"});
  const refused=await guard([],{vars:{GUARD:'1'}});
  assert.equal(refused.code,1,refused.text);
  assert.match(refused.text,/guarded/);
  assert.equal(hits,1);
  assert.ok(refused.seen.includes('afterRequest')&&refused.seen.includes('onFailure'),refused.seen.join(' '));
  const allowed=await guard();
  assert.equal(allowed.code,0,allowed.text);
  assert.equal(hits,2);
  assert.ok(!allowed.seen.includes('onFailure'));
});

// feature: hookEvents/onCancel
test('an interrupted run reaches onCancel and still closes each phase',async t=>{
  const url=await listen(t,()=>{});
  const result=await (await project(t,[{request:{url}}]))([],{until:'beforeRequest'});
  assert.notEqual(result.code,0,result.text);
  balanced(result);
  assert.deepEqual(result.seen.slice(-3),['onCancel','afterRun','teardown']);
  assert.ok(!result.seen.includes('onFailure'));
});

// feature: hookEvents/beforeDecision hookEvents/afterDecision hookEvents/beforeInference hookEvents/afterInference
test('a runtime AI step calls the plugin around the decision and the model request',async t=>{
  const order=[];
  let outcome='pass';
  const url=await listen(t,async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    order.push(req.url);
    if(req.url==='/state')return res.writeHead(200,{'content-type':'application/json'}).end('{"state":"ready"}');
    const {evidence}=JSON.parse(JSON.parse(body).messages[1].content);
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({decision:
      {kind:'assertion',schemaVersion:2,observationId:evidence.observationId,outcome}})}}]}));
  });
  const run=await project(t,[{request:{url:url+'/state'}},{ai:{mode:'runtime',action:'assert',instruction:'Is the state ready?'}}],{execution:{executor:'http'}});
  const args=['--runtime-provider','local','--runtime-endpoint',url+'/v1','--runtime-model','fixture'];
  const passed=await run(args);
  assert.equal(passed.code,0,passed.text);
  assert.deepEqual(order,['/state','/v1/chat/completions']);
  balanced(passed);
  const events=['beforeDecision','beforeInference','afterInference','afterDecision'];
  assert.deepEqual(passed.seen.filter(event=>events.includes(event)),events);
  outcome='fail';
  const failed=await run(args);
  assert.notEqual(failed.code,0,failed.text);
  assert.deepEqual(failed.seen.filter(event=>events.includes(event)),events);
  once(failed.seen,'onFailure');
});

// feature: hookEvents/beforeSession hookEvents/afterSession hookEvents/beforePage hookEvents/afterPage hookEvents/beforeBrowser hookEvents/afterBrowser hookEvents/beforeNavigation hookEvents/afterNavigation
test('a browser run calls the plugin around the session, the launch, each page and each navigation',{skip:!chrome,timeout:90000},async t=>{
  const hits=[];
  const url=await listen(t,(req,res)=>{hits.push(req.url);res.writeHead(200,{'content-type':'text/html'}).end('<h1>'+req.url+'</h1>');});
  const run=await project(t,[{go:url+'/one'},{openWindow:url+'/two'}],{browser:{executablePath:chrome}});
  const result=await run();
  assert.equal(result.code,0,result.text);
  assert.deepEqual(hits.filter(path=>path!=='/favicon.ico'),['/one','/two']);
  const {seen}=result;
  once(seen,'beforeSession','afterSession','beforeBrowser','afterBrowser','beforeNavigation','afterNavigation');
  for(const event of ['beforePage','afterPage'])assert.equal(seen.filter(name=>name===event).length,2,seen.join(' '));
  for(const event of ['beforePage','beforeBrowser','afterBrowser','beforeNavigation','afterNavigation'])between(seen,event,'Session');
  between(seen,'beforeNavigation','Step');
  // The first page belongs to the launch.
  assert.ok(seen.indexOf('afterPage')<seen.indexOf('afterBrowser'),seen.join(' '));

  const gone=await (await project(t,[{go:url+'/one'}],{browser:{executablePath:join(tmpdir(),'no-such-browser')}}))();
  assert.notEqual(gone.code,0,gone.text);
  once(gone.seen,'beforeSession','afterSession','beforeBrowser','afterBrowser');
  assert.ok(!gone.seen.includes('beforeNavigation'));
});

// feature: hookEvents/beforeQuestion hookEvents/afterQuestion
test('a question of the AI calls the plugin before a person is asked and after the answer',{skip:!chrome,timeout:90000},async t=>{
  const deleted=[];
  const url=await listen(t,async(req,res)=>{
    if(req.method!=='POST'){
      if(req.url.startsWith('/delete'))deleted.push(req.url);
      return res.writeHead(200,{'content-type':'text/html'}).end(['milk','bread'].map(name=>
        `<p>${name} <button onclick="fetch('/delete/${name}')">Delete</button></p>`).join(''));
    }
    let body='';
    for await(const chunk of req)body+=chunk;
    const {content}=JSON.parse(body).messages[1],data=JSON.parse(typeof content==='string'?content:content[0].text);
    const second=data.view?.elements.flatMap(line=>/^\[(\d+)\] button "Delete"/.exec(line)?.[1]??[])[1];
    const reply=/answered: Bread/.test(data.instruction)?{steps:[{click:{ref:Number(second)}},{done:true,left:[]}]}
      :{ask:{question:'Which note?',choices:['Milk','Bread']}};
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)},finish_reason:'stop'}]}));
  });
  const run=await project(t,[{go:url+'/'},{ai:'Delete the note'},{pauseFor:'200ms'}],{browser:{executablePath:chrome}});
  const result=await run(['--provider','local','--endpoint',url+'/v1','--model','fixture'],
    {answers:[['Choose a number','2\r']]});
  assert.equal(result.code,0,result.text);
  assert.match(result.text,/Which note\?/);
  once(result.seen,'beforeQuestion','afterQuestion');
  between(result.seen,'beforeQuestion','Line');
  assert.ok(result.seen.indexOf('beforeQuestion')<result.seen.indexOf('afterQuestion'));
  assert.deepEqual(deleted.length>0&&[...new Set(deleted)],['/delete/bread']);
});
