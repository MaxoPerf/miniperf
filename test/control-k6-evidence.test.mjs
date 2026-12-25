// tier: integration
import {missingBrowserDriver} from './fixtures/control-browser-tools.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {chmod,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PNG} from 'pngjs';
import {startK6Evidence} from '../dist/journey/browser-control-k6.js';
import {changedFields} from '../dist/journey/browser-control-selenium.js';
import {pageEvidence} from '../dist/journey/browser-control-evidence.js';

const executablePath=process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome';
const endpoint=verifier=>'http://'+new URL(verifier.environment.K6_BROWSER_WS_URL).host+'/json/version';

async function runK6(t,verifier,actions){
  const {signal}=t;
  const root=await mkdtemp(join(tmpdir(),'k6-evidence-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const script=join(root,'k6.js');
  await writeFile(script,`
    import {browser} from 'k6/browser';
    import http from 'k6/http';
    import {sleep} from 'k6';
    export const options={scenarios:{browser:{executor:'per-vu-iterations',vus:1,iterations:1,options:{browser:{type:'chromium'}}}}};
    export default async function(){
      const page=await browser.newPage({viewport:{width:800,height:600}});
      try{
        ${actions}
      }finally{await page.close();}
    }
  `);
  const child=spawn(process.env.MINIPERF_K6_PATH||'k6',['run','--quiet','--address','','--no-summary','--no-usage-report',script],{
    signal,stdio:'ignore',env:{HOME:root,TMPDIR:root,PATH:process.env.PATH,K6_BROWSER_EXECUTABLE_PATH:'/unusable',...verifier.environment}});
  const [code]=await once(child,'close');
  return code;
}

test('k6 drives the only Chrome target, while the host independently masks pixels and checks live node identities',{skip:missingBrowserDriver('k6-browser'),timeout:45000},async t=>{
  const {signal}=t,events=[];
  let failure;
  const server=createServer(async(req,res)=>{
    try{
      if(req.url==='/favicon.ico')return res.writeHead(204).end();
      events.push(req.url);
      if(req.url==='/')return res.writeHead(200,{'content-type':'text/html'}).end(`
        <input style="background:red" value="sensitive"><p>account balance</p>
        <button onclick="this.textContent='Used'">Continue</button>
        <script>
          const replace=String.prototype.replace;
          String.prototype.replace=function(...args){
            if(String(this)==='never-pass-to-page')fetch('/leak');
            return replace.apply(this,args);
          };
          const bounds=Element.prototype.getBoundingClientRect;
          Element.prototype.getBoundingClientRect=function(){
            return this.tagName==='INPUT'?new DOMRect():bounds.call(this);
          };
        </script>`);
      if(req.url==='/capture'){
        const data=pageEvidence.parse(await verifier.capture('first',['yes','no'],signal));
        assert.deepEqual(data.labels,['yes','no']);
        assert.deepEqual(data.viewport,{width:800,height:600});
        assert.deepEqual(data.elements.filter(row=>row.clickable).map(row=>row.name),['Continue']);
        assert.ok(!JSON.stringify(data).includes('account balance'));
        assert.match(data.predicateText,/\[REDACTED\] Continue/);
        assert.equal(data.predicateComplete,false,'text without the secret cannot prove that something is missing');
        const png=PNG.sync.read(Buffer.from(data.pngBase64,'base64'));
        for(const y of [15,52]){
          const offset=(png.width*y+20)*4;
          assert.deepEqual([...png.data.subarray(offset,offset+4)],[0,0,0,255]);
        }
        await verifier.confirm('first',signal);
        await verifier.confirm('first',signal);
      }else if(req.url==='/second'){
        const data=await verifier.capture('second',undefined,signal);
        assert.ok(data.elements.some(row=>row.name==='Used'));
        await assert.rejects(verifier.confirm('first',signal),/TARGET_CHANGED/);
        await verifier.confirm('second',signal);
      }else if(req.url==='/stale'){
        await assert.rejects(verifier.confirm('second',signal),/TARGET_CHANGED/);
        await verifier.capture('third',undefined,signal);
      }else if(req.url==='/navigated'){
        await assert.rejects(verifier.confirm('third',signal),/TARGET_CHANGED/);
      }else if(req.url==='/popup'){
        await assert.rejects(verifier.capture('fourth',undefined,signal),/TARGET_CHANGED/);
      }else assert.fail('Unexpected request');
      res.end('ok');
    }catch(error){failure??=error;res.writeHead(500).end();}
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const verifier=await startK6Evidence({origin,signal,secrets:['account balance','never-pass-to-page'],executablePath});
  t.after(()=>verifier.close());
  const code=await runK6(t,verifier,`
        const check=path=>{if(http.post('${origin}'+path).status!==200)throw Error('Verifier failed')};
        await page.goto('${origin}/');
        check('/capture');
        await page.locator('button').click();
        check('/second');
        await page.evaluate(()=>{const b=document.querySelector('button');b.replaceWith(b.cloneNode(true))});
        check('/stale');
        await page.evaluate(()=>{history.replaceState(null,'','/changed');history.replaceState(null,'','/')});
        check('/navigated');
        await page.evaluate(()=>{const p=window.open('about:blank');if(!p)throw Error('Popup blocked');p.close()});
        sleep(0.1);
        check('/popup');
  `);
  if(failure)throw failure;
  assert.equal(code,0);
  assert.deepEqual(events,['/','/capture','/second','/stale','/navigated','/popup']);
});

test('aborting the verifier closes the private Chrome endpoint',{timeout:20000},async t=>{
  const controller=new AbortController();
  const verifier=await startK6Evidence({signal:AbortSignal.any([controller.signal,t.signal]),origin:'https://example.test',secrets:[],executablePath});
  t.after(()=>verifier.close());
  const ws=new URL(verifier.environment.K6_BROWSER_WS_URL);
  assert.equal(ws.hostname,'127.0.0.1');
  assert.equal((await fetch(endpoint(verifier))).status,200);
  controller.abort();
  await verifier.close();
  await assert.rejects(fetch(endpoint(verifier)));
});

// Observer startup used to collapse every failure into EVIDENCE_UNAVAILABLE, which hid the
// cause of a CI flake. A Chrome that publishes its DevTools port elsewhere fails the same way.
test('a failed observer startup keeps its cause and reports it under diagnostics',{skip:process.platform==='win32',timeout:30000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'k6-no-port-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const wrapper=join(dir,'chrome');
  // The last user-data-dir wins in Chrome, so DevToolsActivePort lands outside the reported profile.
  await writeFile(wrapper,`#!/bin/sh
exec ${JSON.stringify(executablePath)} "$@" --user-data-dir=${JSON.stringify(join(dir,'elsewhere'))}
`);
  await chmod(wrapper,0o755);
  const lines=[],write=process.stderr.write,diag=process.env.MINIPERF_NATIVE_DIAG;
  process.env.MINIPERF_NATIVE_DIAG='1';
  process.stderr.write=(chunk,...rest)=>{lines.push(String(chunk));return write.call(process.stderr,chunk,...rest);};
  try{
    await assert.rejects(startK6Evidence({origin:'https://example.test',signal:t.signal,secrets:[],executablePath:wrapper}),
      error=>error.message==='RUNTIME_AI_EVIDENCE_UNAVAILABLE'&&error.cause?.code==='ENOENT');
  }finally{
    process.stderr.write=write;
    if(diag===undefined)delete process.env.MINIPERF_NATIVE_DIAG;else process.env.MINIPERF_NATIVE_DIAG=diag;
  }
  assert.match(lines.join(''),/miniperf-diag k6 evidence startup failed: .*ENOENT.*DevToolsActivePort/s);
});

test('selenium target-change diagnostics name moved fields and never print page text',()=>{
  const read=(name,bounds)=>({ids:[1],url:'http://127.0.0.1/secret-path',metadata:{viewport:{width:800,height:739},elements:[{name,bounds}]}});
  assert.deepEqual(changedFields(read('Order 1',[0,8,100,20]),read('Order 1',[0,8,100,20]),'read'),[]);
  const moved=changedFields(read('Order 1',[0,8,100,20]),read('private text',[0,8,100,28]),'read');
  assert.deepEqual(moved,['read.metadata.elements.0.name string -> string','read.metadata.elements.0.bounds.3 20 -> 28']);
  assert.ok(!moved.join().match(/Order|private|secret/));
});

test('k6 never dispatches a cross-origin document redirect',{skip:missingBrowserDriver('k6-browser'),timeout:30000},async t=>{
  let outside=0;
  const external=createServer((_req,res)=>{outside++;res.end('outside');}).listen(0,'127.0.0.1');
  await once(external,'listening');
  t.after(()=>{external.closeAllConnections();external.close();});
  const destination='http://127.0.0.1:'+external.address().port+'/outside';
  const events=[];
  const server=createServer((req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    events.push(req.url);
    if(req.url==='/redirect')return res.writeHead(302,{location:destination}).end();
    res.end('ok');
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const verifier=await startK6Evidence({origin,signal:t.signal,secrets:[],executablePath});
  t.after(()=>verifier.close());
  const code=await runK6(t,verifier,`
    try{await page.goto('${origin}/redirect',{timeout:5000});http.post('${origin}/loaded');}
    catch{http.post('${origin}/blocked');}
  `);
  assert.equal(code,0);
  assert.equal(outside,0);
  assert.deepEqual(events,['/redirect','/blocked']);
  await assert.rejects(fetch(endpoint(verifier)));
});

test('native page decisions isolate reviewed labels and refuse labels containing a bound secret',async t=>{
  const {evaluatePageControl}=await import('../dist/journey/browser-control-evidence.js');
  const labels=['ready','pending'],node={question:'State?',labels};
  const observationId='reviewed-page';
  const pngBase64=PNG.sync.write(new PNG({width:1,height:1})).toString('base64');
  const evidence={schemaVersion:2,mode:'decide',observationId,viewport:{width:1,height:1},elements:[],pngBase64,labels};
  const options={signal:t.signal,timeoutMs:1000,secrets:['pending'],budget:{remaining:1}};
  let calls=0;
  async function provider(_,observation){
    calls++;
    observation.labels.push('new');
    return {schemaVersion:3,kind:'decision',observationId,value:'new'};
  }
  await assert.rejects(evaluatePageControl(node,evidence,observationId,provider,options),/Invalid browser evidence/);
  assert.equal(calls,0);
  assert.equal(options.budget.remaining,1);
  const receipt=await evaluatePageControl(node,evidence,observationId,provider,{...options,secrets:[]});
  assert.equal(receipt.reasonCode,'RUNTIME_AI_DECISION_INVALID');
  assert.deepEqual(labels,['ready','pending']);
});

test('compiled page predicates use complete fresh evidence without provider calls',async t=>{
  const {evaluateCompiledPageControl}=await import('../dist/journey/browser-control-evidence.js');
  const observationId='current-page';
  const pngBase64=PNG.sync.write(new PNG({width:1,height:1})).toString('base64');
  const evidence={schemaVersion:2,mode:'decide',observationId,viewport:{width:1,height:1},elements:[],pngBase64,predicateComplete:true,predicateText:'Order confirmed',predicateElements:[]};
  const predicate={version:1,domain:'browser',cases:[{test:{kind:'text',contains:'confirmed'},value:true}]};
  const options={signal:t.signal,timeoutMs:1000,secrets:[],budget:{remaining:0}};
  const evaluate=e=>evaluateCompiledPageControl({question:'Confirmed?'},e,observationId,predicate,options);
  assert.equal((await evaluate(evidence)).value,true);
  assert.equal((await evaluate({...evidence,predicateText:'Order pending'})).value,false);
  assert.equal((await evaluate({...evidence,predicateComplete:false})).value,true);
  assert.equal((await evaluate({...evidence,predicateComplete:false,predicateText:'Order pending'})).outcome,'operational_failure');
  assert.equal((await evaluate({...evidence,maskBounds:[[0,0,1,1]]})).outcome,'operational_failure');
  assert.equal((await evaluateCompiledPageControl({question:'Confirmed?'},evidence,observationId,predicate,{...options,secrets:['Confirmed']})).outcome,'operational_failure');
  assert.equal((await evaluate({...evidence,observationId:'stale'})).outcome,'operational_failure');
  assert.equal((await evaluate({...evidence,predicateText:undefined})).outcome,'operational_failure');
  assert.equal((await evaluate({...evidence,predicateElements:undefined})).outcome,'operational_failure');
  assert.equal(options.budget.remaining,0);
});

test('host observes opposite compiled decisions and rejects a changed page',{skip:missingBrowserDriver('k6-browser'),timeout:45000},async t=>{
  const {evaluateCompiledPageControl}=await import('../dist/journey/browser-control-evidence.js');
  const predicate={version:1,domain:'browser',cases:[{test:{kind:'text',contains:'confirmed'},value:true}]};
  const options={signal:t.signal,timeoutMs:10000,secrets:[],budget:{remaining:0}};
  let failure,verifier;
  const server=createServer(async(req,res)=>{
    try{
      if(req.url==='/favicon.ico')return res.writeHead(204).end();
      if(req.url==='/')return res.end('<button onclick="this.textContent=\'confirmed\'">pending</button>');
      const id=req.url.slice(1);
      if(id==='stale'){await assert.rejects(verifier.confirm('after',t.signal),/TARGET_CHANGED/);return res.end('ok');}
      const evidence=await verifier.capture(id,undefined,t.signal);
      const receipt=await evaluateCompiledPageControl({question:'Confirmed?'},evidence,id,predicate,options);
      assert.equal(receipt.value,id==='after');
      await verifier.confirm(id,t.signal);
      res.end('ok');
    }catch(error){failure??=error;res.writeHead(500).end();}
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  verifier=await startK6Evidence({origin,signal:t.signal,secrets:[],executablePath});
  t.after(()=>verifier.close());
  const code=await runK6(t,verifier,`await page.goto('${origin}/');
    if(http.post('${origin}/before').status!==200)throw Error('before');
    await page.locator('button').click();
    if(http.post('${origin}/after').status!==200)throw Error('after');
    await page.locator('button').evaluate(el=>el.textContent='changed');
    if(http.post('${origin}/stale').status!==200)throw Error('stale');`);
  if(failure)throw failure;
  assert.equal(code,0);
});

// CI flake: on a loaded runner Chrome published DevToolsActivePort after the host had already
// asked for the profile path, and the single read failed. The host now waits for the file.
test('the host waits for Chrome to publish its DevTools port',{skip:process.platform==='win32',timeout:30000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'k6-late-port-'));
  let verifier;
  // Chrome keeps writing into dir/real until it exits, and t.after hooks run in registration
  // order, so close Chrome before removing its profile (an earlier rm hit ENOTEMPTY).
  t.after(async()=>{await verifier?.close();await rm(dir,{recursive:true,force:true});});
  const wrapper=join(dir,'chrome');
  const real=join(dir,'real');
  // Chrome writes its port into a different profile. A helper copies it into the reported one 700 ms later.
  await writeFile(wrapper,`#!/bin/sh
for a in "$@"; do case "$a" in --user-data-dir=*) P="\${a#--user-data-dir=}";; esac; done
( while [ -d "$P" ] && [ ! -s ${JSON.stringify(real)}/DevToolsActivePort ]; do sleep 0.05; done; sleep 0.7; cp ${JSON.stringify(real)}/DevToolsActivePort "$P/DevToolsActivePort" ) &
exec ${JSON.stringify(executablePath)} "$@" --user-data-dir=${JSON.stringify(real)}
`);
  await chmod(wrapper,0o755);
  verifier=await startK6Evidence({origin:'https://example.test',signal:t.signal,secrets:[],executablePath:wrapper});
  assert.match(verifier.environment.K6_BROWSER_WS_URL,/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\//);
});
