// tier: integration
import {missingBrowserDriver} from './fixtures/control-browser-tools.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {startControlHost} from './fixtures/control-host.mjs';
import {seleniumControlExport} from '../dist/executors/functional/selenium-control-export.js';

const runtimeModule=new URL('../dist/journey/browser-control-selenium.js',import.meta.url).href;
const bounds={maxAttempts:2,timeout:'10s',interval:'10ms'};
const click=id=>({click:{css:'#'+id}});
const wait={waitFor:{ai:'Ready?',...bounds}};

async function run(t,steps,answers,options={}) {
  const effects=[],navigations=[],token='fixture-token';
  const page=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    if(req.url.startsWith('/event/')){effects.push(req.url.slice(7));return res.end();}
    navigations.push(req.url);
    if(options.redirect&&req.url==='/')return res.writeHead(302,{location:'/other'}).end();
    res.setHeader('content-type','text/html');
    // A blocking request arrives before the click ends, so closing the browser cannot lose it.
    res.end((options.frame&&req.url==='/'?'<iframe src="/embedded"></iframe>':'')+'<h1>'+req.url+'</h1><input value="private">'+
      ['next','stop','save'].map(id=>'<button id="'+id+'" onclick="const x=new XMLHttpRequest();x.open(\'GET\',\'/event/'+id+'\',false);x.send()">'+id+'</button>').join(''));
  });
  page.listen(0,'127.0.0.1');
  await once(page,'listening');
  t.after(()=>{page.closeAllConnections();page.close();});
  const origin='http://127.0.0.1:'+page.address().port;
  const host=await startControlHost(answers,{token,reply:(frame,response)=>{
    if(options.cancel && frame.kind==='acknowledgement')child.kill('SIGTERM');
    return options.reply?options.reply(frame,response):response;
  }});
  t.after(()=>host.close());
  const root=await mkdtemp(join(tmpdir(),'selenium-control-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.mjs');
  await writeFile(file,seleniumControlExport([{go:origin+'/'},...(typeof steps==='function'?steps(origin):steps)],{origin,runtimeModule,...options.export}));
  const child=spawn(process.execPath,[file],{env:{...process.env,MINIPERF_RUNTIME_PROTOCOL:'3',MINIPERF_RUNTIME_PORT:new URL(host.origin).port,
    MINIPERF_RUNTIME_TOKEN:token,MINIPERF_RUNTIME_SAMPLES:'1',MINIPERF_TEST_CHROME:process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome'},
    stdio:['ignore','ignore','pipe','pipe','pipe'],detached:process.platform!=='win32'});
  t.after(()=>{if(child.pid&&child.exitCode===null&&child.signalCode===null){
    if(process.platform==='win32')child.kill('SIGKILL');else process.kill(-child.pid,'SIGKILL');
  }});
  child.stdio[3].end(JSON.stringify(['private']));
  let error='',samples='';
  child.stdio[4].on('data',data=>{samples+=data;});
  child.stderr.on('data',data=>{error+=data;});
  const [exit]=await once(child,'close');
  t.diagnostic('WebDriver exit '+exit+', visits '+host.requests.filter(row=>row.kind==='visit-start').length+', effects '+effects.length);
  assert.doesNotMatch(error,/fixture-token|private/);
  const frames=kind=>host.requests.filter(row=>row.kind===kind);
  return {effects,navigations,exit,error,samples:samples.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)),
    starts:frames('visit-start'),checks:frames('observation'),
    acks:frames('acknowledgement'),ends:frames('terminal')};
}

test('Selenium keeps typed results and checks each nested visit with fresh evidence',{skip:missingBrowserDriver('selenium'),timeout:60000},async t=>{
  const result=await run(t,[
    {decide:{ai:'Ready?'},save:'ready'},
    {if:'${ready}',then:[click('stop')],else:[click('next')]},
    {assert:'${ready} == false'},
    {decide:{ai:'State?',choices:['later','save']},save:'state'},
    {if:'${state} == "save"',then:[click('${state}')]},
    {assert:'${state} == "save"'},
    wait,
    {while:{ai:'Continue?'},...bounds,do:[click('stop')]},
    {repeat:2,until:{ai:'Done?'},timeout:'10s',interval:'5ms',
      steps:[{id:'inner',if:{ai:'Next?'},then:[click('next')]}]},
    {while:{ai:'More?'},...bounds,steps:[click('save')]},
  ],[false,'save',false,true,false,true,false,false,true,true,false],{export:{user:2,iteration:3}});
  assert.ok(result.starts.every(row=>row.user===2&&row.iteration===3));
  assert.equal(result.exit,0,result.error);
  assert.deepEqual(result.effects,['next','save','next','save']);
  assert.deepEqual(result.samples.map(row=>row.label),['go','click','click','click','click']);
  assert.ok(result.samples.every(row=>row.passed&&row.elapsedMs>=0));
  assert.deepEqual(result.checks.map(row=>row.attempt),[1,1,1,2,1,1,1,1,2,1,2]);
  assert.equal(new Set(result.checks.map(row=>row.observationId)).size,11);
  assert.equal(result.acks.length,11);
  assert.deepEqual(result.starts.filter(row=>row.nodeId==='inner').map(row=>row.loop),[[1],[2]]);
  assert.equal(new Set(result.starts.map(row=>row.visitId)).size,result.starts.length);
  assert.deepEqual(result.ends.map(row=>row.bodyCount),[0,0,0,0,0,0,2,1]);
  assert.deepEqual(result.ends[3].skippedSlots,['do']);
  assert.deepEqual(result.ends[5].skippedSlots,['then']);
  assert.ok(result.ends.every(row=>row.outcome==='passed'));
});

test('Selenium waits immediately, executes the last allowed while body and reports exhaustion',{skip:missingBrowserDriver('selenium'),timeout:30000},async t=>{
  const result=await run(t,[wait,{while:{ai:'Next?'},...bounds,steps:[click('next')]},click('stop')],[true,true,true]);
  assert.notEqual(result.exit,0);
  assert.match(result.error,/ATTEMPTS_EXHAUSTED/);
  assert.deepEqual(result.effects,['next','next']);
  assert.deepEqual(result.checks.map(row=>row.attempt),[1,1,2]);
  assert.deepEqual(result.ends.map(row=>[row.outcome,row.bodyCount]),[['passed',0],['operational_failure',2]]);
});

test('Selenium refuses malformed decisions and failed acknowledgements before any click',{skip:missingBrowserDriver('selenium'),timeout:30000},async t=>{
  for(const kind of ['observation','acknowledgement']){
    const result=await run(t,[{if:{ai:'Ready?'},then:[click('save')],else:[click('stop')]}],[true],{
      reply:(frame,response)=>frame.kind===kind?{...response,value:'false'}:response,
    });
    assert.equal(result.exit,1,result.error);
    assert.deepEqual(result.effects,[]);
    assert.equal(result.starts.length,1,kind+' visit start: '+result.error);
    assert.equal(result.checks.length,1,kind+' observation: '+result.error);
    assert.equal(result.acks.length,kind==='acknowledgement'?1:0,result.error);
    assert.equal(result.ends.length,1,kind+' terminal: '+result.error);
    assert.equal(result.ends[0].outcome,'operational_failure');
    assert.equal(result.ends[0].observationId,result.checks[0].observationId);
  }
});

test('Selenium stops polling on cancellation and timeout',{skip:missingBrowserDriver('selenium'),timeout:30000},async t=>{
  for(const cancel of [true,false]){
    const result=await run(t,[{waitFor:{...wait.waitFor,interval:'5s',timeout:'2s'}},click('stop')],[false,true],{cancel});
    assert.notEqual(result.exit,0);
    assert.deepEqual(result.effects,[]);
    assert.equal(result.checks.length,1);
    assert.equal(result.ends.at(-1).outcome,cancel?'cancelled':'operational_failure');
  }
});

test('Selenium keeps the reviewed tab, frame and authored script scope',{skip:missingBrowserDriver('selenium'),timeout:30000},async t=>{
  const result=await run(t,origin=>[
    {openWindow:origin+'/other'},wait,{switchWindow:0},
    {if:{ai:'Proceed?'},then:[{switchFrame:'index=0'},click('next'),{switchFrame:'default'}]},
    {closeWindow:1},{scriptEval:"document.querySelector('#save').click()"},wait,
  ],[true,true,true],{frame:true,export:{trustTools:true}});
  assert.equal(result.exit,0,result.error);
  assert.deepEqual(result.effects,['next','save']);
  assert.deepEqual(result.checks.map(row=>row.evidence.elements[0].name),['/other','/','/']);
  assert.ok(!JSON.stringify(result.checks).includes('embedded'));
});

test('Selenium validates dormant scripts and origins at export',()=>{
  const origin='https://shop.example';
  for(const item of [{scriptEval:'location.reload()'},{openWindow:'https://other.example'}]){
    assert.throws(()=>seleniumControlExport([{if:{ai:'Ready?'},then:[],else:[item]}],{origin,runtimeModule}),/steps\[0\]\.else\[0\]/);
  }
});

test('Selenium refuses child-frame observations and downgraded handshakes',{skip:missingBrowserDriver('selenium'),timeout:30000},async t=>{
  const child=await run(t,[{switchFrame:'index=0'},wait,click('stop')],[true],{frame:true});
  assert.notEqual(child.exit,0);
  assert.deepEqual(child.effects,[]);
  assert.equal(child.checks.length,0);
  assert.equal(child.ends.at(-1).outcome,'operational_failure');
  assert.equal(child.ends.at(-1).observationId,null);
  const old=await run(t,[wait],[true],{reply:(frame,response)=>({...response,schemaVersion:2})});
  assert.notEqual(old.exit,0);
  assert.deepEqual(old.navigations,[]);
});

test('Selenium detects a changed URL or replaced node even with identical pixels',{skip:missingBrowserDriver('selenium'),timeout:30000},async t=>{
  const {startSeleniumDriver}=await import(runtimeModule);
  const page=createServer((req,res)=>{
    res.setHeader('content-type','text/html');
    res.end('<button>Save</button>');
  });
  page.listen(0,'127.0.0.1');
  await once(page,'listening');
  t.after(()=>{page.closeAllConnections();page.close();});
  const origin='http://127.0.0.1:'+page.address().port;
  const driver=await startSeleniumDriver(origin,[],t.signal);
  try{
    await driver.action({kind:'go',url:origin+'/'},{},t.signal);
    for(const code of ["history.pushState(null,'','#changed')","document.body.innerHTML='<button>Save</button>'"]){
      let confirmed=false;
      await assert.rejects(driver.observe({},async evidence=>{
        await driver.action({kind:'scriptEval',code},{},t.signal);
        return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true};
      },async()=>{confirmed=true;},t.signal),/RUNTIME_AI_TARGET_CHANGED/);
      assert.equal(confirmed,false);
    }
    await assert.rejects(driver.observe({},async evidence=>(
      {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true}
    ),async()=>{
      await driver.action({kind:'scriptEval',code:"document.body.style.background='red'"},{},t.signal);
    },t.signal),/RUNTIME_AI_TARGET_CHANGED/);
  }finally{await driver.close();}
});

test('Selenium reads a settling page again before it asks, and refuses one that never settles',{skip:missingBrowserDriver('selenium'),timeout:60000},async t=>{
  const {startSeleniumDriver}=await import(runtimeModule);
  // The capture adds a style to the head. The page answers the first `changes` of them with new text.
  const page=createServer((req,res)=>{
    res.setHeader('content-type','text/html');
    res.end(`<h1>0</h1><script>let seen=0;new MutationObserver(rows=>{
      if(rows.some(row=>row.addedNodes.length)&&seen<${req.url.slice(1)||0})document.querySelector('h1').textContent=++seen;
    }).observe(document.head,{childList:true})</script>`);
  });
  page.listen(0,'127.0.0.1');
  await once(page,'listening');
  t.after(()=>{page.closeAllConnections();page.close();});
  const origin='http://127.0.0.1:'+page.address().port;
  const driver=await startSeleniumDriver(origin,[],t.signal);
  try{
    const asked=[];
    const observe=()=>driver.observe({},async evidence=>{
      asked.push(evidence.elements[0].name);
      return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:true};
    },async()=>{},t.signal);
    await driver.action({kind:'go',url:origin+'/2'},{},t.signal);
    assert.equal(await observe(),true);
    assert.deepEqual(asked,['2']);
    await driver.action({kind:'go',url:origin+'/99'},{},t.signal);
    await assert.rejects(observe(),/RUNTIME_AI_TARGET_CHANGED/);
    assert.deepEqual(asked,['2']);
  }finally{await driver.close();}
});

test('Selenium blocks a document redirect before loading the unreviewed destination',{skip:missingBrowserDriver('selenium'),timeout:30000},async t=>{
  const result=await run(t,[wait,click('stop')],[true],{redirect:true});
  assert.notEqual(result.exit,0);
  assert.deepEqual(result.navigations,['/']);
  assert.deepEqual(result.effects,[]);
  assert.equal(result.checks.length,0);
});

test('Selenium keeps document policy active for links opening a new tab',{skip:missingBrowserDriver('selenium'),timeout:30000},async t=>{
  const {startSeleniumDriver}=await import(runtimeModule);
  const externalRequests=[];
  const outside=createServer((req,res)=>{externalRequests.push(req.url);res.end('Other shop');}).listen(0,'127.0.0.1');
  await once(outside,'listening');
  t.after(()=>{outside.closeAllConnections();outside.close();});
  const page=createServer((_req,res)=>res.writeHead(200,{'content-type':'text/html'}).end(
    '<a id="open" target="_blank" href="http://127.0.0.1:'+outside.address().port+'/shop">Open shop</a>')).listen(0,'127.0.0.1');
  await once(page,'listening');
  t.after(()=>{page.closeAllConnections();page.close();});
  const origin='http://127.0.0.1:'+page.address().port;
  const driver=await startSeleniumDriver(origin,[],t.signal);
  try{
    await driver.action({kind:'go',url:origin+'/'},{},t.signal);
    await assert.rejects(driver.action({kind:'click',selector:'#open'},{},t.signal),/Unexpected window/);
  }finally{await driver.close();}
  assert.deepEqual(externalRequests,[]);
});

test('Selenium refuses to dispatch pixels from a boxless redaction wrapper',{skip:missingBrowserDriver('selenium'),timeout:30000},async t=>{
  const {startSeleniumDriver}=await import(runtimeModule);
  const page=createServer((_req,res)=>res.writeHead(200,{'content-type':'text/html'}).end(
    '<h1>Order</h1><div data-runtime-ai-redact style="display:contents"><span style="background:red">private</span></div>')).listen(0,'127.0.0.1');
  await once(page,'listening');
  t.after(()=>{page.closeAllConnections();page.close();});
  const origin='http://127.0.0.1:'+page.address().port;
  const driver=await startSeleniumDriver(origin,[],t.signal);
  let dispatches=0;
  try{
    await driver.action({kind:'go',url:origin+'/'},{},t.signal);
    await assert.rejects(driver.observe({},async()=>{dispatches++;},async()=>{},t.signal),/RUNTIME_AI_EVIDENCE_UNAVAILABLE/);
  }finally{await driver.close();}
  assert.equal(dispatches,0);
});

// ChromeDriver exits when the port it was given on IPv4 is in use on IPv6.
for(const [exits,error,starts] of [[1,/WebDriver session failed/,2],[9,/WebDriver exited/,3]])
  test(`Selenium starts ChromeDriver again after ${exits} early exit${exits>1?'s':''}`,{skip:process.platform==='win32',timeout:30000},async t=>{
    const {startSeleniumDriver}=await import(runtimeModule);
    const dir=await mkdtemp(join(tmpdir(),'chromedriver-'));
    const env={PATH:process.env.PATH,MINIPERF_TEST_CHROME:process.env.MINIPERF_TEST_CHROME};
    t.after(async()=>{
      for(const [name,value] of Object.entries(env))if(value===undefined)delete process.env[name];else process.env[name]=value;
      await rm(dir,{recursive:true,force:true});
    });
    await writeFile(join(dir,'package.json'),'{"type":"commonjs"}');
    await writeFile(join(dir,'chromedriver'),`#!${process.execPath}
const fs=require('node:fs'),log=${JSON.stringify(join(dir,'starts'))};
fs.appendFileSync(log,'x');
if(fs.readFileSync(log,'utf8').length<=${exits})process.exit(1);
const server=require('node:http').createServer((req,res)=>res.end('{"value":{}}')).listen(0,'127.0.0.1',()=>
  console.log('ChromeDriver was started successfully on port '+server.address().port+'.'));
`,{mode:0o755});
    process.env.PATH=dir+delimiter+env.PATH;
    process.env.MINIPERF_TEST_CHROME=process.execPath;
    await assert.rejects(startSeleniumDriver('http://127.0.0.1:1',[],t.signal),error);
    assert.equal((await readFile(join(dir,'starts'),'utf8')).length,starts);
  });
