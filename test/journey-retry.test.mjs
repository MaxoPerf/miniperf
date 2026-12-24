// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {getEventListeners,once} from 'node:events';
import {checkedRequest} from '../dist/journey/http.js';

const retry={attempts:3,delayMs:10,statuses:[429,502,503,504]};
const context=()=>({headers:{},signal:new AbortController().signal,cookies:new Map()});
async function fixture(t,respond){
  const seen=[];
  const server=createServer((req,res)=>{
    seen.push({path:req.url,cookie:req.headers.cookie,method:req.method});
    respond(res,seen.length);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {seen,url:'http://127.0.0.1:'+server.address().port};
}
test('retry only the current read and expose only final cookies, extraction and status to hooks',async t=>{
  const {seen,url}=await fixture(t,(res,n)=>{
    if(n===1) res.writeHead(302,{location:'/ready'});
    else res.writeHead(n===3?200:503,{'set-cookie':'attempt='+n+'; Path=/'});
    res.end(JSON.stringify({n}));
  });
  const ctx=context(),step={};
  const result=await checkedRequest({url,retry,status:200,extract:{id:'$.n'}},ctx,undefined,step);
  assert.deepEqual(seen.map(r=>r.path),['/','/ready','/ready']);
  assert.ok(seen.every(r=>!r.cookie));
  assert.equal(result.attempts,2);
  assert.deepEqual(result.extracted,{id:3});
  assert.deepEqual(step.response,{status:200,attempts:2});
  assert.match([...ctx.cookies.values()][0],/"value":"3"/);
});
test('honor the attempt limit, expected final status and opt-in boundary',async t=>{
  const {seen,url}=await fixture(t,res=>{res.writeHead(503);res.end();});
  await assert.rejects(checkedRequest({url},context()),{status:503});
  assert.equal(seen.length,1);
  await assert.rejects(checkedRequest({url,retry,method:'head'},context()),{status:503,attempts:3});
  assert.equal(seen.length,4);
  assert.ok(seen.slice(1).every(row=>row.method==='HEAD'));
  const r=await checkedRequest({url,retry,status:503},context());
  assert.equal(r.attempts,3);
  assert.equal(seen.length,7);
});
test('never replay mutations, failed assertions, transport errors or unlisted statuses',async t=>{
  const {seen,url}=await fixture(t,(res,n)=>{
    if(n===1) return res.destroy();
    res.writeHead(n===2?500:200);res.end('bad');
  });
  for(const extra of [{method:'POST'},{method:'DELETE'},{body:''},{retry:{...retry,statuses:[200]}}])
    await assert.rejects(checkedRequest({url,retry,...extra},context()),/retry/i);
  assert.equal(seen.length,0);
  await assert.rejects(checkedRequest({url,retry},context()),/fetch failed/);
  await assert.rejects(checkedRequest({url,retry},context()),{status:500});
  await assert.rejects(checkedRequest({url,retry,assert:{contains:'good'}},context()),{name:'AssertionError',attempts:1});
  assert.equal(seen.length,3);
});
test('cancellation and the original timeout stop backoff without another request',async t=>{
  const ctrl=new AbortController();
  const {seen,url}=await fixture(t,(res,n)=>{
    res.writeHead(429,{'retry-after':'2'});res.end();
    if(n===1)setTimeout(()=>ctrl.abort(),50);
  });
  await assert.rejects(checkedRequest({url,retry},{...context(),signal:ctrl.signal}),{name:'AbortError'});
  await assert.rejects(checkedRequest({url,retry,timeout:'100ms'},context()),{name:'TimeoutError'});
  assert.equal(seen.length,2);
});
test('a malformed or excessive server delay leaves the response intact without another attempt',async t=>{
  for(const header of ['invalid','61',new Date(Date.now()+3600000).toUTCString()]){
    const {seen,url}=await fixture(t,res=>res.writeHead(503,{'Retry-After':header}).end('unavailable'));
    const result=await checkedRequest({url,retry,status:503},context());
    assert.equal(result.attempts,1);
    assert.equal(result.body,'unavailable');
    assert.equal(seen.length,1);
  }
});
test('retries after a cross-origin redirect never restore credentials or tracing headers',async t=>{
  const headers=[];
  const destination=await fixture(t,(res,n)=>{
    headers.push(res.req.headers);
    res.writeHead(n===1?502:200).end();
  });
  const source=await fixture(t,res=>res.writeHead(302,{location:destination.url}).end());
  const ctx=context();
  ctx.headers={'X-Custom':'private',cookie:'secret=1',authorization:'private',traceparent:'private'};
  await checkedRequest({url:source.url,retry},ctx);
  assert.equal(source.seen.length,1);
  assert.equal(headers.length,2);
  for(const received of headers)for(const key of Object.keys(ctx.headers))assert.equal(received[key.toLowerCase()],undefined);
});

test('a finished request leaves nothing behind on the signal of the run',async t=>{
  const {url}=await fixture(t,res=>res.end('{}'));
  const run=new AbortController(),ctx={...context(),signal:run.signal};
  for(let i=0;i<20;i++)await checkedRequest({url},ctx);
  assert.equal(getEventListeners(run.signal,'abort').length,0);
  // Signals made by AbortSignal.any stay in this list until a full garbage collection, which then scans it once for each.
  const linked=Object.getOwnPropertySymbols(run.signal).map(key=>run.signal[key]).filter(value=>typeof value?.size==='number');
  assert.deepEqual(linked.map(set=>set.size).filter(Boolean),[]);
});

test('a request still ends at its time limit and when the run stops',async t=>{
  const {url}=await fixture(t,()=>{});
  await assert.rejects(checkedRequest({url,timeout:'50ms'},context()),{name:'TimeoutError'});
  const run=new AbortController(),reason=Error('stopped');
  setTimeout(()=>run.abort(reason),50);
  await assert.rejects(checkedRequest({url},{...context(),signal:run.signal}),error=>error===reason);
});
