// tier: integration
// A request of a platform run that fails keeps what it sent and what it received, masked, whatever else the file holds.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '../dist/journey/api.js';
import {readEvidence} from '../dist/evidence.js';
import {captureGate} from '../dist/journey/http-evidence.js';

const SECRET='zq-secret-value-4711';
const COOKIE='cookie-secret-5522';

async function server(t,answer){
  const seen=[];
  const app=createServer((req,res)=>{
    const chunks=[];
    req.on('data',c=>chunks.push(c));
    req.on('end',()=>{
      seen.push({url:req.url,body:Buffer.concat(chunks).toString()});
      const {status,body='ok',headers={'Content-Type':'application/json'}}=answer(req);
      res.writeHead(status,headers).end(body);
    });
  });
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  t.after(()=>{app.closeAllConnections();app.close();});
  return {seen,origin:'http://127.0.0.1:'+app.address().port};
}

async function platform(t,{origin,steps,cores=1,iterations=3,frozen,extra={},settings={},assignment={platformRun:true}}){
  const dir=await mkdtemp(join(tmpdir(),'platform-exchanges-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml'),manifestPath=join(dir,'manifest.json'),out=join(dir,'out');
  await writeFile(file,stringify({version:1,baseURL:origin,...extra,scenarios:{shop:{steps}},execution:[{scenario:'shop',executor:'http',iterations,concurrency:Math.max(1,cores),onFailure:'next-transaction'}]}));
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'http',scenarioRef:'shop',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001'}]}));
  const warnings=[];
  const report=await runJourney(file,{directory:out,signal:t.signal,cores,frozen,onWarning:w=>warnings.push(w),
    assignment:{runId:'run-1',runnerId:'worker-1',manifestPath,captureErrorBodies:true,...assignment},...settings});
  const name=(await readdir(out)).find(f=>f.startsWith('maxoperf-error-bodies.'));
  return {report,warnings,out,items:name?readEvidence(join(out,name)):[]};
}
const last=items=>items.find(i=>i.role==='last');

for(const cores of [1,2]){
  test(`a failed GET and a failed POST keep address, headers and bodies, ${cores} core(s)`,{timeout:60000},async t=>{
    const {origin}=await server(t,req=>req.method==='POST'
      ?{status:422,body:'{"problem":"bad order","token":"'+SECRET+'"}',headers:{'Content-Type':'application/json','X-Trace':'abc','Set-Cookie':'sid='+COOKIE}}
      :{status:500,body:'{"error":"boom"}',headers:{'Content-Type':'application/json','X-Trace':'def'}});
    const got=await platform(t,{origin,cores,steps:[
      {transaction:'read',steps:[{label:'get',request:{url:'/items?page=2',headers:{'X-Req':'one'},status:200}}]},
      {transaction:'write',steps:[{label:'post',request:{method:'POST',url:'/orders',headers:{'X-Req':'two'},json:{item:'book'},status:200}}]},
    ],settings:{secrets:{TOKEN:SECRET}}});
    assert.equal(got.warnings.filter(w=>/capture is off/.test(w)).length,0);
    const get=last(got.items.filter(i=>i.step_label==='get'));
    assert.equal(get.request.method,'GET');
    assert.match(get.request.url,/\/items\?page=2$/);
    assert.equal(get.request.headers['X-Req']??get.request.headers['x-req'],'one');
    assert.equal(get.response.status,500);
    assert.equal(get.response.body_text,'{"error":"boom"}');
    assert.equal(get.response.headers['x-trace']??get.response.headers['X-Trace'],'def');
    const post=last(got.items.filter(i=>i.step_label==='post'));
    assert.equal(post.request.method,'POST');
    assert.equal(post.request.body_text,'{"item":"book"}');
    assert.equal(post.response.status,422);
    assert.match(post.response.body_text,/bad order/);
    assert.equal(post.response.headers['x-trace']??post.response.headers['X-Trace'],'abc');
  });
}

test('an assertion that fails on status 200 is captured with its response',{timeout:60000},async t=>{
  const {origin}=await server(t,()=>({status:200,body:'{"state":"pending"}'}));
  const got=await platform(t,{origin,steps:[{transaction:'t',steps:[{label:'check',request:{url:'/s',status:200,assert:{contains:['ready']}}}]}]});
  const item=last(got.items);
  assert.ok(item,'an item exists');
  assert.equal(item.response.status,200);
  assert.match(item.response.body_text,/pending/);
});

test('a secret in address, header, request body and response body is masked in the file',{timeout:60000},async t=>{
  const {origin}=await server(t,()=>({status:500,body:'{"echo":"'+SECRET+'","urlform":"'+encodeURIComponent(SECRET+' x')+'","b64":"'+Buffer.from(SECRET).toString('base64')+'"}',
    headers:{'Content-Type':'application/json','X-Echo':SECRET,'Set-Cookie':'sid='+COOKIE}}));
  const got=await platform(t,{origin,cores:2,settings:{secrets:{TOKEN:SECRET}},steps:[
    {transaction:'t',steps:[{label:'leak',request:{method:'POST',url:'/p?k=${secret.TOKEN}',headers:{'X-Key':'${secret.TOKEN}','X-Plain':'${secret.TOKEN}'},body:'raw ${secret.TOKEN} end',status:200}}]}]});
  assert.ok(got.items.length>0);
  for(const name of await readdir(got.out,{recursive:true})){
    const bytes=await readFile(join(got.out,name)).catch(()=>Buffer.alloc(0));
    for(const form of [SECRET,encodeURIComponent(SECRET),Buffer.from(SECRET).toString('base64'),COOKIE])assert.ok(!bytes.includes(form),name+' holds '+form);
  }
  const item=last(got.items);
  assert.match(item.request.url,/\/p\?k=/);
  assert.match(item.request.body_text,/^raw .* end$/);
  assert.equal(item.response.headers['set-cookie']??item.response.headers['Set-Cookie'],'[REDACTED]');
});

test('capture holds with references in a label and a control step in the same file',{timeout:60000},async t=>{
  const {origin}=await server(t,req=>req.url==='/ok'?{status:200}:{status:500,body:'{"error":"x"}'});
  const got=await platform(t,{origin,iterations:3,extra:{datasets:{items:{rows:[{row_id:'1'},{row_id:'2'},{row_id:'3'}],allocation:'unique-per-iteration',exhaustion:'stop'}}},
    steps:[{transaction:'Order ${data.items.row_id}',steps:[
      {if:'1 == 1',then:[{label:'inner',request:{url:'/ok',status:200}}]},
      {label:'Item ${data.items.row_id}',request:{url:'/x',status:200}}]}]});
  assert.equal(got.warnings.filter(w=>/capture is off/.test(w)).length,0,got.warnings.join('\n'));
  assert.ok(got.items.some(i=>i.step_label==='Item 2'),'label with its value');
  assert.ok(got.items.every(i=>i.request.url!==null&&i.response.status===500));
});

test('a binary body keeps no content and says its size, a long body is cut and marked',{timeout:60000},async t=>{
  const long='x'.repeat(100000);
  const {origin}=await server(t,req=>req.url==='/bin'
    ?{status:500,body:Buffer.from([0,1,2,3,255,254]),headers:{'Content-Type':'application/octet-stream'}}
    :{status:500,body:long,headers:{'Content-Type':'text/plain'}});
  const got=await platform(t,{origin,steps:[
    {transaction:'b',steps:[{label:'bin',request:{url:'/bin',status:200}}]},
    {transaction:'l',steps:[{label:'long',request:{url:'/long',status:200}}]}]});
  const bin=last(got.items.filter(i=>i.step_label==='bin'));
  assert.equal(bin.response.body_bytes,6);
  assert.equal(bin.response.body_text,null);
  const big=last(got.items.filter(i=>i.step_label==='long'));
  assert.equal(big.response.body_truncated,true);
  assert.equal(big.response.body_bytes,100000);
  assert.ok(big.response.body_text.length<=65536);
});

test('a body longer than the masked part shows its start, and a secret that the cut splits does not show',{timeout:60000},async t=>{
  // Many secrets make the masked text shorter, so the cut at 128 KiB ends up inside the 64 KiB that the file shows.
  const text=(SECRET+' ').repeat(9000),split=text.slice(0,131072).split(' ').at(-1);
  assert.ok(split.length>4&&split.length<SECRET.length,'the cut splits a secret: '+split);
  const {origin}=await server(t,()=>({status:500,body:text,headers:{'Content-Type':'text/plain'}}));
  const got=await platform(t,{origin,settings:{secrets:{TOKEN:SECRET}},steps:[{transaction:'t',steps:[{label:'big',request:{url:'/big',status:200}}]}]});
  const {response}=last(got.items);
  assert.match(response.body_text,/^\[redacted\] /i);
  assert.equal(response.body_bytes,text.length);
  assert.equal(response.body_truncated,true);
  assert.ok(!response.body_text.includes(split));
});

test('a request without a response keeps its address, headers and body',{timeout:60000},async t=>{
  const silent=createServer(()=>{});
  silent.listen(0,'127.0.0.1');
  await once(silent,'listening');
  t.after(()=>{silent.closeAllConnections();silent.close();});
  const closed=createServer();
  closed.listen(0,'127.0.0.1');
  await once(closed,'listening');
  const refused='http://127.0.0.1:'+closed.address().port;
  closed.close();
  const got=await platform(t,{origin:refused,iterations:1,settings:{secrets:{TOKEN:SECRET}},steps:[
    {transaction:'a',steps:[{label:'refused',request:{method:'POST',url:'/order?k=${secret.TOKEN}',headers:{'X-Req':'one'},body:'book',status:200}}]},
    {transaction:'b',steps:[{label:'slow',timeout:'500ms',request:{url:'http://127.0.0.1:'+silent.address().port+'/slow',status:200}}]}]});
  const item=label=>last(got.items.filter(i=>i.step_label===label));
  const order=item('refused'),slow=item('slow');
  assert.match(order.request.url,/\/order\?k=/);
  assert.ok(!JSON.stringify(got.items).includes(SECRET));
  assert.equal(order.request.headers['X-Req']??order.request.headers['x-req'],'one');
  assert.equal(order.request.body_text,'book');
  assert.match(slow.request.url,/\/slow$/);
  for(const {response} of [order,slow])assert.deepEqual([response.status,response.body_text,response.body_availability],[null,null,'unavailable']);
});

test('of each kind of failure the first ten are kept, then one a second',()=>{
  let now=0;
  const due=captureGate(()=>now),kept=key=>Array.from({length:100},()=>due(key)).filter(Boolean).length;
  assert.equal(kept('a'),10);
  assert.equal(kept('b'),10,'another kind has its own count');
  now=1000;
  assert.equal(kept('a'),1);
  for(let i=0;i<1000;i++)due('kind '+i);
  assert.equal(due('one too many'),false,'kinds past the limit share one place');
});

test('a reviewed managed run keeps its short form',{timeout:60000},async t=>{
  const {origin}=await server(t,()=>({status:500,body:'{"error":"x"}'}));
  const got=await platform(t,{origin,frozen:true,assignment:{},steps:[{transaction:'t',steps:[{label:'get',request:{url:'/x',status:200}}]}]});
  const item=last(got.items);
  assert.equal(item.request.url,null);
  assert.deepEqual(item.request.headers,{});
  assert.match(item.response.body_text,/REDACTED/);
});
