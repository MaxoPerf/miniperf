// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {startControlHost} from './fixtures/control-host.mjs';
import {browserControlSteps,playwrightControlExport} from '../dist/executors/functional/playwright-control-export.js';

const modules={
  runtimeModule:new URL('../dist/journey/runtime.js',import.meta.url).href,
  playwrightModule:pathToFileURL(createRequire(import.meta.url).resolve('playwright-core')).href,
};
const bounds={maxAttempts:3,timeout:'10s',interval:'5ms'};
// Tests that assert attempt counts must not race the wall clock: a loaded host spends seconds per
// observation, so a 10 s loop deadline expires as RUNTIME_AI_TIMEOUT before the attempts run out.
const slow={...bounds,timeout:'60s'};
const click=id=>({click:{css:'#'+id}});
const wait={waitFor:{ai:'Ready?',...bounds}};

test('bounded adapters preserve authored loop slots and reject browser refresh in dormant branches',()=>{
  const origin='https://shop.example';
  const loop={while:{ai:'Continue?'},...bounds,do:[wait]};
  assert.throws(()=>browserControlSteps([loop],origin),/not supported/);
  const [compiled]=browserControlSteps([loop],origin,'bounded');
  assert.equal(compiled.bodySlot,'do');
  assert.equal(compiled.steps[0].node.path,'steps[0].do[0]');
  assert.equal(compiled.steps[0].node.timeoutMs,10000);
  const refresh={url:origin};
  assert.throws(()=>browserControlSteps([{if:{ai:'Ready?'},then:[],else:[{...loop,refresh}]}],origin,'bounded'),/steps\[0\]\.else\[0\].*refresh/);
});

async function run(t,steps,answers,options={}) {
  const effects=[],token='fixture-token';
  const page=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    if(req.url==='/'&&options.redirect)return res.writeHead(302,{location:'/event/redirect'}).end();
    if(req.url.startsWith('/event/')){effects.push(req.url.slice(7));return res.end();}
    res.setHeader('content-type','text/html');
    res.end((options.html?.(req.url)??'')+'<h1>'+req.url+'</h1><input value="private">'+
      ['yes','no','more','stop'].map(id=>'<button id="'+id+'" onclick="const x=new XMLHttpRequest();x.open(\'GET\',\'/event/'+id+'\',false);x.send()">'+id+'</button>').join(''));
  });
  // A click sends its event with a blocking request, so the event arrives before the click ends and
  // before the browser can close. Browser sockets close once Chrome is gone: wait for that as well.
  const sockets=new Set();
  page.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
  await new Promise(resolve=>page.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>page.close(resolve)));
  const origin='http://127.0.0.1:'+page.address().port;
  const host=await startControlHost(answers,{token,reply:(frame,response)=>options.reply?options.reply(frame,response,child):response});
  t.after(()=>host.close());
  const root=await mkdtemp(join(tmpdir(),'playwright-control-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.mjs');
  await writeFile(file,playwrightControlExport([{go:origin+'/'},...steps],{origin,...modules,...options.export}));
  const child=spawn(process.execPath,[file],{env:{...process.env,MINIPERF_RUNTIME_PROTOCOL:'3',MINIPERF_RUNTIME_PORT:new URL(host.origin).port,
    MINIPERF_RUNTIME_TOKEN:token,MINIPERF_RUNTIME_SAMPLES:options.samples?'1':'0',MINIPERF_TEST_CHROME:process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome'},
    stdio:['ignore','ignore','pipe','pipe','pipe'],detached:process.platform!=='win32'});
  t.after(()=>{if(child.pid&&child.exitCode===null&&child.signalCode===null){
    if(process.platform==='win32')child.kill('SIGKILL');else process.kill(-child.pid,'SIGKILL');
  }});
  child.stdio[3].end(JSON.stringify(['private']));
  let error='',samples=''; child.stdio[4].on('data',data=>{samples+=data;});
  child.stderr.on('data',data=>{error+=data;});
  const exit=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
  await Promise.all([...sockets].map(socket=>socket.destroyed?undefined:once(socket,'close')));
  assert.doesNotMatch(error,/fixture-token|private/);
  const frames=kind=>host.requests.filter(row=>row.kind===kind);
  return {effects,exit,error,samples:samples.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)),starts:frames('visit-start'),checks:frames('observation'),
    acks:frames('acknowledgement'),ends:frames('terminal')};
}

test('Playwright reuses typed answers and checks fresh evidence on each nested loop visit',{timeout:60000},async t=>{
  const result=await run(t,[
    {decide:{ai:'Available?'},save:'ready'},
    {if:'${ready}',then:[click('stop')],else:[click('no')]},
    {assert:'${ready} == false'},
    {decide:{ai:'State?',choices:['later','now']},save:'state'},
    {if:'${state} == "now"',then:[click('yes')]},
    {assert:'${state} == "now"'},
    wait,
    {while:{ai:'Continue?'},...slow,steps:[{id:'choice',if:{ai:'Next?'},then:[click('more')]}]},
    {while:{ai:'More?'},...slow,do:[click('stop')]},
    {repeat:2,until:{ai:'Done?'},timeout:'60s',interval:'5ms',steps:[click('yes')]},
  ],[false,'now',false,false,true,true,true,true,false,false,false,false,true]);
  assert.equal(result.exit,0,result.error);
  assert.deepEqual(result.effects,['no','yes','more','yes','yes']);
  assert.deepEqual(result.samples,[]);
  assert.deepEqual(result.checks.map(row=>row.attempt),[1,1,1,2,3,1,1,2,1,3,1,1,2]);
  assert.equal(new Set(result.checks.map(row=>row.observationId)).size,13);
  assert.equal(result.acks.length,13);
  assert.deepEqual(result.starts.filter(row=>row.nodeId==='choice').map(row=>row.loop),[[1],[2]]);
  assert.equal(new Set(result.starts.map(row=>row.visitId)).size,result.starts.length);
  assert.deepEqual(result.ends.slice(-3).map(row=>row.bodyCount),[2,0,2]);
  assert.deepEqual(result.ends.at(-2).skippedSlots,['do']);
  assert.ok(result.ends.every(row=>row.outcome==='passed'));
});

test('Playwright masks evidence without passing startup secrets to page scripts',{timeout:30000},async t=>{
  const result=await run(t,[{if:{ai:'Visible?'},then:[{click:'#yes'}]}],[true],{
    html:()=>`<script>
      const original=String.prototype.replace;
      String.prototype.replace=function(...args){
        if(String(this)==='private')fetch('/event/leak');
        return original.apply(this,args);
      };
    </script><span>private</span>`,
  });
  assert.equal(result.exit,0,result.error);
  assert.deepEqual(result.effects,['yes']);
  assert.ok(!JSON.stringify(result.checks[0].evidence).includes('private'));
});

test('exhaustion admits the last while body once and fails before the next effect',{timeout:30000},async t=>{
  const result=await run(t,[{while:{ai:'More?'},...slow,maxAttempts:2,steps:[click('more')]},click('stop')],[true,true]);
  assert.notEqual(result.exit,0);
  assert.match(result.error,/RUNTIME_AI_ATTEMPTS_EXHAUSTED/);
  assert.deepEqual(result.effects,['more','more']);
  assert.equal(result.ends[0].bodyCount,2);
  assert.equal(result.ends[0].outcome,'operational_failure');
});

test('explicit tab and frame actions use only the selected same-origin context',{timeout:30000},async t=>{
  const result=await run(t,[{openWindow:'/second'},{if:{ai:'Continue?'},then:[click('yes')]},
    {closeWindow:true},{switchFrame:'index=0'},click('more'),{switchFrame:'parent'},
    {if:{ai:'First?'},then:[click('no')]}],[true,true],{
      html:url=>url==='/'?'<iframe src="/child"></iframe>':'',
    });
  assert.equal(result.exit,0,result.error);
  assert.deepEqual(result.effects,['yes','more','no']);
  assert.deepEqual(result.checks.map(row=>row.evidence.elements.find(el=>el.role==='heading')?.name),['/second','/']);
});

test('a child frame cannot supply page evidence or dispatch either branch',{timeout:30000},async t=>{
  const result=await run(t,[{switchFrame:{css:'iframe'}},{if:{ai:'Ready?'},then:[click('yes')],else:[click('no')]}],[true],{
    html:url=>url==='/'?'<iframe src="/child"></iframe>':'',
  });
  assert.notEqual(result.exit,0);
  assert.deepEqual(result.effects,[]);
  assert.equal(result.checks.length,0);
  assert.equal(result.ends[0].observationId,null);
  assert.equal(result.ends[0].outcome,'operational_failure');
});

test('a malformed decision never reaches acknowledgement or a click',{timeout:30000},async t=>{
  const result=await run(t,[{if:{ai:'Ready?'},then:[click('yes')],else:[click('no')]}],['false']);
  assert.notEqual(result.exit,0);
  assert.deepEqual(result.effects,[]);
  assert.equal(result.acks.length,0);
  assert.equal(result.ends[0].observationId,result.checks[0].observationId);
  assert.equal(result.ends[0].outcome,'operational_failure');
});

test('a lost acknowledgement stops before the next effect',{timeout:30000},async t=>{
  const result=await run(t,[{if:{ai:'Ready?'},then:[click('yes')],else:[click('no')]}],[false],{
    reply:(frame,response)=>frame.kind==='acknowledgement'?{...response,extra:true}:response,
  });
  assert.notEqual(result.exit,0);
  assert.deepEqual(result.effects,[]);
  assert.equal(result.acks.length,1);
  assert.equal(result.ends[0].outcome,'operational_failure');
});

test('a timeout inside a nested body bounds the enclosing visit and the pending action',{timeout:30000},async t=>{
  const result=await run(t,[{repeat:2,until:{ai:'Ready?'},timeout:'800ms',steps:[click('missing')]},click('stop')],[]);
  assert.notEqual(result.exit,0);
  assert.match(result.error,/RUNTIME_AI_TIMEOUT/);
  assert.deepEqual(result.effects,[]);
  assert.equal(result.checks.length,0);
  assert.equal(result.ends[0].bodyCount,1);
  assert.equal(result.ends[0].outcome,'operational_failure');
});

test('cancellation during the poll interval prevents a second observation',{timeout:30000},async t=>{
  const result=await run(t,[{waitFor:{...wait.waitFor,interval:'5s'}},click('stop')],[false,true],{
    reply:(frame,response,child)=>{
      if(frame.kind==='acknowledgement')setTimeout(()=>child.kill('SIGTERM'),300);
      return response;
    },
  });
  assert.notEqual(result.exit,0);
  assert.deepEqual(result.effects,[]);
  assert.equal(result.checks.length,1);
  assert.equal(result.ends[0].outcome,'cancelled');
});

test('Playwright validates dormant actions, admission and typed bindings before export',()=>{
  const origin='https://shop.example';
  const generate=steps=>playwrightControlExport(steps,{origin,...modules});
  for(const item of [{scriptEval:'location.reload()'},{openWindow:'https://other.example'},
    {click:{css:'#cancel',extra:true}},{go:'https://shop.example/path?token=hidden'},
    {assert:'${secret.password} == "abc"'},{if:'${missing}',then:[]}]){
    assert.throws(()=>generate([{if:{ai:'Ready?'},then:[],else:[item]}]),/steps\[0\]\.else\[0\]/);
  }
  assert.throws(()=>generate([{repeat:31,steps:[wait]}]),/budget/);
  assert.throws(()=>generate([{waitFor:{...wait.waitFor,'max-attempts':1}}]),/maxAttempts/);
  assert.throws(()=>generate([{id:'a',...wait},{id:'a',...wait}]),/duplicate/);
  assert.throws(()=>generate([{decide:{ai:'Choose?',choices:['yes','no']},save:'answer'},
    {if:'${answer}',then:[]}]),/boolean/);
  const code=generate([{'wait-for':{ai:'Question stays on host','max-attempts':2,timeout:'1s'}}]);
  assert.doesNotMatch(code,/Question stays on host/);
  const loopback='http://127.0.0.1:41000';
  assert.doesNotThrow(()=>playwrightControlExport([{go:loopback+'/'},wait],{origin:loopback,...modules}));
});

test('first poll and trusted authored script keep flow output and visit coordinates',{timeout:30000},async t=>{
  const result=await run(t,[
    wait,
    {transaction:'reservation',steps:[{id:'state',decide:{ai:'Which?',choices:['yes','no']},save:'flow.state'}]},
    {if:'${flow.state} == "yes"',then:[{click:{css:'#${flow.state}'}}]},
    {scriptEval:"document.querySelector('#more').click()"},
    {repeat:2,steps:[{if:{ai:'Next?'},then:[click('no')]}]},
  ],[true,'yes',true,false],{export:{trustTools:true,user:4,iteration:2}});
  assert.equal(result.exit,0,result.error);
  assert.deepEqual(result.effects,['yes','more','no']);
  assert.deepEqual(result.checks.map(row=>row.attempt),[1,1,1,1]);
  assert.ok(result.starts.every(row=>row.user===4&&row.iteration===2));
  assert.equal(result.starts[1].path,'steps[2].steps[0]');
  assert.deepEqual(result.starts.slice(-2).map(row=>row.loop),[[1],[2]]);
});

test('a same-origin server redirect cannot replace the reviewed navigation',{timeout:30000},async t=>{
  const result=await run(t,[wait,click('stop')],[true],{redirect:true});
  assert.notEqual(result.exit,0);
  assert.deepEqual(result.effects,[]);
  assert.equal(result.checks.length,0);
});

test('optional action timing excludes inference, host traffic and skipped effects',{timeout:30000},async t=>{
  const result=await run(t,[{if:{ai:'Ready?'},then:[click('yes')],else:[click('no')]},
    {repeat:1,until:{ai:'Done?'},timeout:'800ms',steps:[click('missing')]}],[false],{samples:true});
  assert.notEqual(result.exit,0);
  assert.deepEqual(result.effects,['no']);
  assert.deepEqual(result.samples.map(({label,passed})=>[label,passed]),[['go',true],['click',true],['click',false]]);
  for(const sample of result.samples){
    assert.deepEqual(Object.keys(sample).sort(),['elapsedMs','label','passed','timestampMs']);
    assert.ok(Number.isSafeInteger(sample.timestampMs)&&sample.timestampMs>0);
    assert.ok(Number.isSafeInteger(sample.elapsedMs)&&sample.elapsedMs>=0);
  }
});
