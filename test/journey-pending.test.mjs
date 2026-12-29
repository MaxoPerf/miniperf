// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {compileJourney,runJourney} from '@maxoperf/miniperf';
import {reader} from './helpers-reader.mjs';

const browserName=process.env.MINIPERF_WAIT_BROWSER;
const executablePath=browserName?undefined:process.env.MINIPERF_TEST_CHROME;
const native={skip:!executablePath&&!browserName,timeout:60000};

for(const runtime of [false,true])test((runtime?'runtime action':'compiled action')+' waits for both fetch and XHR during live and frozen playback',native,async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.pending-'));
  const traffic=[];
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    traffic.push(req.url);
    if(req.url!=='/')return setTimeout(()=>res.end('ok'),req.url==='/fetch'?850:req.url==='/xhr'?700:0);
    res.setHeader('content-type','text/html');
    res.end(`<span id=spinner>Loading</span><button id="load">Start</button><button id="save">Save</button>
      <button id="pay">Pay</button><script>
      let ready=false,saved=false;
      load.onclick=async()=>{await (await fetch('/fetch')).text(); ready=true};
      save.onclick=()=>{
        const xhr=new XMLHttpRequest();
        xhr.onload=()=>{saved=true;setTimeout(()=>spinner.remove(),400)};
        xhr.open('GET',ready?'/xhr':'/early-save');
        xhr.send();
      };
      pay.onclick=()=>fetch(saved&&!document.querySelector('#spinner')?'/pay':'/early-pay');
      </script>`);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const file=join(dir,'miniperf.yaml');
  const steps=[{go:'http://127.0.0.1:'+server.address().port},
    runtime?{ai:{action:'act',mode:'runtime',instruction:'Click Start'}}:{ai:'Click CSS #load'},
    {ai:'Click CSS #save'},{ai:'Wait for #spinner to disappear'},{ai:'Click CSS #pay'}];
  let decisions=0;
  const runtimeProvider=runtime?{async decide(prompt,e){
    decisions++;
    return {schemaVersion:2,observationId:e.observationId,kind:'action',op:'click',targetRef:e.elements.find(row=>row.clickable).ref};
  }}:undefined;
  await writeFile(file,JSON.stringify({scenarios:{cart:{browsers:[browserName??'chrome'],browser:{executablePath,timeout:'8s'},steps}}}));
  const signal=AbortSignal.timeout(45000);
  await compileJourney(file,{signal,compileProvider:reader,allowGenerated:true,live:true,trustTools:true,evaluateRuntime:runtime,runtimeProvider});
  await runJourney(file,{signal,frozen:true,trustTools:true,runtimeProvider,directory:join(dir,'out')});
  assert.equal(decisions,runtime?2:0);
  const expected=['/','/fetch','/xhr','/pay'];
  assert.deepEqual(traffic,[...expected,...expected]);
});

test('long polls are capped twice per session and cannot stall subsequent actions', {timeout:20000},async t=>{
  const {EventEmitter}=await import('node:events');
  const {watchPageRequests}=await import('../dist/journey/pending.js');
  const context=Object.assign(new EventEmitter(),{pages:()=>[]});
  const controller=new AbortController();
  const wait=watchPageRequests(context,controller.signal);
  const frame={isDetached:()=>false,page:()=>({isClosed:()=>false})};
  const request={resourceType:()=>'fetch',frame:()=>frame,isNavigationRequest:()=>false};
  const warnings=[];
  t.mock.method(process,'emitWarning',(message,options)=>warnings.push([message,options.code]));
  context.emit('request',request);
  await wait(frame,'click');
  await wait(frame,'type');
  assert.equal(warnings.length,2);
  assert.deepEqual(warnings.map(w=>w[1]),['MINIPERF_SETTLE_CAPPED','MINIPERF_SETTLE_CAPPED']);
  // Only the listener for pages that open is left.
  assert.equal(context.listenerCount('request'),1);
  await wait(frame,'click');
  assert.equal(warnings.length,2);
  // A page that opens is still waited for.
  const page=new EventEmitter();
  context.emit('page',page);
  let loaded=false;
  frame.waitForLoadState=()=>new Promise(done=>setTimeout(()=>{loaded=true;done();},300));
  context.emit('request',{...request,isNavigationRequest:()=>true,response:async()=>null});
  setTimeout(()=>page.emit('framenavigated',frame),50);
  await wait(frame,'click');
  assert.equal(loaded,true);
});

test('pending requests are frame scoped, failures release them and cancellation is immediate',{timeout:3000},async()=>{
  const {EventEmitter}=await import('node:events');
  const {watchPageRequests}=await import('../dist/journey/pending.js');
  const context=Object.assign(new EventEmitter(),{pages:()=>[]});
  const controller=new AbortController();
  const wait=watchPageRequests(context,controller.signal);
  const frame={isDetached:()=>false,page:()=>({isClosed:()=>false})};
  const request={resourceType:()=>'xhr',frame:()=>frame,isNavigationRequest:()=>false};
  context.emit('request',request);
  await wait({...frame},'click');
  context.emit('requestfailed',request);
  await wait(frame,'type');
  context.emit('request',request);
  const pending=wait(frame,'click');
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
});

test('a request whose answer the page never reads does not hold up the next step',native,async t=>{
  const server=createServer((req,res)=>{
    if(req.method==='POST'){res.writeHead(200,{'content-type':'text/plain'});return res.end(' ');}
    res.writeHead(200,{'content-type':'text/html'}).end(`<button onclick="fetch('/e',{method:'POST'});const p=document.createElement('p');p.textContent='Saved';document.body.append(p);setTimeout(()=>p.remove(),3000)">Save</button>`);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const dir=await mkdtemp(join(process.cwd(),'.pending-'));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const file=join(dir,'miniperf.yaml');
  await writeFile(file,JSON.stringify({scenarios:{save:{browser:{executablePath,timeout:'4s'},steps:[{go:'http://127.0.0.1:'+server.address().port},{click:{role:'button',name:'Save'}},{assertText:{css:'p',expected:'Saved'}}]}}}));
  const result=await runJourney(file,{signal:t.signal,trustTools:true,directory:join(dir,'out')});
  assert.equal(result.summary?.failed??result.failed??0,0,JSON.stringify(result).slice(0,500));
});

test('a click that starts a download does not wait for a page',native,async t=>{
  const playwright=await import('playwright-core');
  const {watchPageRequests}=await import('../dist/journey/pending.js');
  const server=createServer((req,res)=>{
    if(req.url==='/moved')return res.writeHead(302,{location:'/named?moved'}).end();
    if(req.url.startsWith('/named'))return res.writeHead(200,{'content-type':'text/plain','content-disposition':'attachment; filename=a.txt'}).end('a');
    if(req.url==='/zip')return res.writeHead(200,{'content-type':'application/zip'}).end('PK');
    if(req.url==='/page')return setTimeout(()=>res.writeHead(200,{'content-type':'text/html'}).end('<h1>Next</h1>'),500);
    res.writeHead(200,{'content-type':'text/html'}).end(['named','named#part','zip','moved','page'].map(to=>`<p><a href="/${to}">${to}</a>`).join(''));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await playwright[browserName??'chromium'].launch({executablePath});
  t.after(()=>browser.close());
  const context=await browser.newContext(),wait=watchPageRequests(context,t.signal),page=await context.newPage();
  await page.goto('http://127.0.0.1:'+server.address().port);
  await wait(page.mainFrame(),'go');
  for(const name of ['named','named#part','zip','moved']){
    const download=page.waitForEvent('download');
    await page.getByRole('link',{name,exact:true}).click();
    const from=performance.now();
    await wait(page.mainFrame(),'click',5000,20000);
    assert.ok(performance.now()-from<10000,name+' waited '+Math.round(performance.now()-from)+' ms');
    await download;
  }
  // A page that opens after a download is still waited for.
  await page.getByRole('link',{name:'page',exact:true}).click();
  await wait(page.mainFrame(),'click',5000,20000);
  assert.equal(await page.locator('h1').count(),1);
});

test('a script waits for the page that is on its way and is compiled again there, and one that has started runs once',async()=>{
  const {pageScript}=await import('../dist/journey/script-vars.js');
  const {createVariables}=await import('../dist/journey/variables.js');
  const gone=()=>Error('frame.evaluateHandle: Execution context was destroyed, most likely because of a navigation');
  const run=async(pages,cut=false)=>{
    const log=[];let compiled=0;
    const frame={
      async evaluateHandle(){
        const page=++compiled;log.push('compile '+page);
        if(pages[page-1]==='dropped')throw gone();
        return {async evaluate(){log.push('run '+page);if(cut)throw gone();return {ok:true,value:'x',changes:[]};},async dispose(){}};
      },
      async waitForLoadState(){log.push('loaded');},
    };
    const opened=async()=>pages[compiled-1]==='leaving';
    const result=await pageScript(frame,'scriptEval','return 1',{read:[],write:[],reset:[]},createVariables({},'.').user(1)(1),performance.now()+5000,opened).then(r=>r.value,e=>e.message);
    return [log.join(', '),result];
  };
  assert.deepEqual(await run(['stays']),['compile 1, run 1','x']);
  assert.deepEqual(await run(['leaving','stays']),['compile 1, loaded, compile 2, run 2','x']);
  assert.deepEqual(await run(['dropped','stays']),['compile 1, loaded, compile 2, run 2','x']);
  const [log,message]=await run(['stays'],true);
  assert.equal(log,'compile 1, run 1');
  assert.match(message,/context was destroyed/);
});

test('a script that the page change cuts off names the cause and is not run again',native,async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.pending-'));
  let runs=0;
  const server=createServer((req,res)=>{
    if(req.url==='/ran')runs++;
    res.writeHead(200,{'content-type':'text/html'}).end('<h1>'+req.url+'</h1>');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  for(const vars of [{read:[]},undefined]){
    runs=0;
    const file=join(dir,(vars?'vars':'plain')+'.yaml'),out=join(dir,vars?'vars':'plain');
    await writeFile(file,JSON.stringify({scenarios:{leave:{browsers:[browserName??'chrome'],browser:{executablePath,timeout:'8s'},steps:[
      {go:'http://127.0.0.1:'+server.address().port},
      {scriptEval:{code:"return (async()=>{await fetch('/ran'); location.href='/next'; await new Promise(()=>{})})()",...(vars&&{vars})}}]}}}));
    await assert.rejects(runJourney(file,{signal:AbortSignal.timeout(30000),trustTools:true,directory:out}),
      /Browser scriptEval: the page changed while the script ran, so it may have run only in part\. Wait for the new page before the script/);
    assert.equal(runs,1);
  }
});
