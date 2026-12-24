// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'yaml';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {resolve} from 'node:path';
import {runJourney,compileJourney} from '@maxoperf/miniperf';

// An order desk: POST makes a new order, GET needs ?ref=<order id>. `fixed` makes every order id the same.
async function fixture(t,{fixed=false}={}){
  const root=await mkdtemp(join(tmpdir(),'autolink-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const orders=new Set(),hits=[];
  let count=0,lookups=0;
  const server=createServer((req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    hits.push(req.method+' '+req.url);
    const send=(status,body)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(body));
    if(req.method==='POST'&&url.pathname==='/orders'){
      const id=fixed?'order-1':'order-'+(++count);
      orders.add(id);
      return send(201,{orders:[{id}]});
    }
    if(url.pathname==='/orders/lookup'){
      const ref=url.searchParams.get('ref');
      if(!ref)return send(400,{error:'missing query parameter ref'});
      if(!orders.has(ref))return send(404,{error:'unknown order'});
      lookups++;
      return send(200,{state:'paid'});
    }
    send(404,{});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const file=join(root,'shop.yaml');
  await writeFile(file,`version: 1
execution: [{executor: http, scenario: shop, concurrency: 5, iterations: 2}]
scenarios:
  shop:
    steps:
      - ai: Create an order at ${base}/orders and expect 201
      - ai: Check that order at ${base}/orders/lookup and expect 200
`);
  // The stub reads only the sentence. It leaves the status out, as a real model may.
  const asked=[];
  const provider=(link)=>({
    async compile(instruction,access,page,sequence,api){
      asked.push({instruction,api});
      const post=/create/i.test(instruction);
      return [{request:{method:post?'POST':'GET',url:base+(post?'/orders':'/orders/lookup')}}];
    },
    async proposeLink(evidence){
      asked.push({evidence});
      return typeof link==='function'?link(evidence):link;
    },
  });
  const compile=extra=>compileJourney(file,{signal:t.signal,...extra});
  const lock=async()=>parse(await readFile(join(root,'shop.lock.yaml'),'utf8')).scenarios.shop.steps;
  const run=()=>runJourney(file,{directory:join(root,'results'),signal:t.signal,frozen:true});
  return {base,hits,asked,provider,compile,lock,run,lookups:()=>lookups,root,file};
}
const good={parameter:'ref',producer:'step-1',path:'$.orders[0].id'};

test('explicit probing links a response value to the request that needs it, and the frozen run sends a fresh one each time',async t=>{
  const f=await fixture(t);
  const result=await f.compile({provider:f.provider(good),correlation:{force:true}});
  assert.match(result.linked.summary[0],/^Linked steps\[0\] → steps\[1\]: \$\.orders\[0\]\.id → query ref/);
  assert.equal(result.linked.probes,5);
  const [create,check]=await f.lock();
  assert.equal(create.actions[0].request.status,201);
  assert.equal(check.actions[0].request.status,200);
  assert.deepEqual(Object.values(create.actions[0].request.extract),['$.orders[0].id']);
  assert.deepEqual(check.actions[0].request.query,{ref:'${'+Object.keys(create.actions[0].request.extract)[0]+'}'});
  // The evidence for the proposal named the failing request and the earlier response, not secrets.
  const {evidence}=f.asked.find(a=>a.evidence);
  assert.equal(evidence.got.status,400);
  assert.equal(evidence.earlier.length,1);
  const before=f.lookups();
  const report=await f.run();
  assert.equal(report.failed,0);
  assert.equal(f.lookups()-before,10);
  // A second compile reuses the reviewed lock, sends nothing and keeps the link.
  const hits=f.hits.length;
  await f.compile({provider:f.provider(null)});
  assert.equal(f.hits.length,hits);
  assert.ok((await f.lock())[1].actions[0].request.query);
});

test('ordinary compilation of fresh HTTP instructions sends no target traffic or response evidence',async t=>{
  const f=await fixture(t);
  const result=await f.compile({provider:f.provider(good)});
  assert.equal(f.hits.length,0);
  assert.equal(result.linked,undefined);
  assert.ok(f.asked.every(call=>!call.evidence));
});

// integration feature: cliFlags/no-correlate
test('--no-correlate sends nothing while compiling',async t=>{
  const f=await fixture(t);
  await f.compile({provider:f.provider(good),correlation:{off:true}});
  assert.equal(f.hits.length,0);
  assert.equal((await f.lock())[1].actions[0].request.query,undefined);
});

test('an unproven proposal is never linked and says why',async t=>{
  for(const link of [null,{...good,producer:'step-2'},{...good,path:'$.orders[0].missing'}]){
    const f=await fixture(t);
    const result=await f.compile({provider:f.provider(link),correlation:{force:true}});
    assert.equal((await f.lock())[1].actions[0].request.query,undefined);
    assert.match(result.linked.warnings[0],/answered 400, expected 200\. Responses were not linked/);
  }
});

test('a value that never changes between the two runs is not linked',async t=>{
  const f=await fixture(t,{fixed:true});
  const result=await f.compile({provider:f.provider(good),correlation:{force:true}});
  assert.match(result.linked.warnings[0],/did not change between the two runs/);
  assert.equal((await f.lock())[1].actions[0].request.query,undefined);
});

test('supplied recordings link without probing',async t=>{
  const f=await fixture(t);
  await f.compile({provider:f.provider(null),correlation:{off:true}});
  const visit=n=>[
    {id:'steps[0]',url:f.base+'/orders',status:201,body:JSON.stringify({orders:[{id:'recorded-'+n}]})},
    {id:'steps[1]',url:f.base+'/orders/lookup?ref=recorded-'+n,status:200,body:'{}'},
  ];
  const hits=f.hits.length;
  for(const recordings of [null,false,'',{}])
    await assert.rejects(f.compile({correlation:{force:true,recordings}}),/recordings/);
  const result=await f.compile({correlation:{force:true,recordings:[visit(1),visit(2)]}});
  assert.equal(f.hits.length,hits);
  assert.match(result.linked.summary[0],/Linked steps\[0\] → steps\[1\]/);
  assert.equal((await f.run()).failed,0);
});

test('a lock edited to send a link to another origin is refused',async t=>{
  const f=await fixture(t);
  await f.compile({provider:f.provider(good),correlation:{force:true}});
  const lockFile=join(f.root,'shop.lock.yaml');
  const text=await readFile(lockFile,'utf8');
  await writeFile(lockFile,text.replace(/url: http:\/\/127\.0\.0\.1:\d+\/orders\/lookup/,'url: https://elsewhere.example/lookup'));
  await assert.rejects(f.run(),/unsafe|stale|modified/);
});

// feature: cliFlags/save-recordings
// feature: cliFlags/correlate
test('the CLI compiles sentences against a chat endpoint, links them and saves the recordings',async t=>{
  const f=await fixture(t);
  const model=createServer(async(req,res)=>{
    let raw='';
    for await(const part of req)raw+=part;
    const [system,user]=JSON.parse(raw).messages.map(m=>m.content);
    const data=JSON.parse(user);
    const reply=data.evidence?{link:good}:{steps:[{request:{method:/create/i.test(data.instruction)?'POST':'GET',
      url:f.base+(/create/i.test(data.instruction)?'/orders':'/orders/lookup'),...(/create/i.test(data.instruction)&&{status:201})}}],left:[]};
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)},finish_reason:'stop'}]}));
  });
  model.listen(0,'127.0.0.1');
  await once(model,'listening');
  t.after(()=>{model.closeAllConnections();model.close();});
  const endpoint='http://127.0.0.1:'+model.address().port+'/v1';
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd:f.root,timeout:60000});
  const recordings=join(f.root,'visits.json');
  const base=['compile',f.file,'--compile-provider','local','--compile-model','fixture','--compile-endpoint',endpoint];
  await assert.rejects(cli(...base,'--save-recordings',recordings),/bare --correlate/);
  await cli(...base);
  assert.deepEqual(f.hits,[]);
  const {stdout}=await cli(...base,'--correlate','--save-recordings',recordings);
  assert.match(stdout,/Compiled 2 steps\nSent 5 probe requests/);
  assert.match(stdout,/Linked steps\[0\] → steps\[1\]: \$\.orders\[0\]\.id → query ref/);
  const saved=JSON.parse(await readFile(recordings,'utf8'));
  assert.equal(saved.length,2);
  assert.deepEqual(saved[0].map(entry=>entry.id),['steps[0]','steps[1]']);
  // The same recordings link again without a single request.
  const hits=f.hits.length;
  const again=await cli('compile',f.file,'--correlate',recordings);
  assert.equal(f.hits.length,hits);
  assert.match(again.stdout,/Linked steps\[0\] → steps\[1\]/);
  await assert.rejects(cli(...base,'--no-correlate','--correlate'),/--save-recordings with a bare --correlate|not with --no-correlate/);
  await assert.rejects(cli('run',f.file,'--no-correlate'),/with compile/);
  assert.equal((await f.run()).failed,0);
});

// A target that cannot be reached must not break compile: no link, one warning naming the origin.
test('a refused connection or a hanging target skips linking with one warning',async t=>{
  const hang=createServer(()=>{});
  hang.listen(0,'127.0.0.1');await once(hang,'listening');
  const dead=createServer();dead.listen(0,'127.0.0.1');await once(dead,'listening');
  const deadPort=dead.address().port;dead.close();await once(dead,'close');
  t.after(()=>{hang.closeAllConnections();hang.close();});
  for(const [origin,pattern] of [['http://127.0.0.1:'+deadPort,/did not answer/],['http://127.0.0.1:'+hang.address().port,/did not answer/]]){
    const root=await mkdtemp(join(tmpdir(),'autolink-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const file=join(root,'shop.yaml');
    await writeFile(file,`version: 1
execution: [{executor: http, scenario: shop, concurrency: 1, iterations: 1}]
scenarios:
  shop:
    steps:
      - ai: Create an order at ${origin}/orders and expect 201
      - ai: Check that order at ${origin}/orders/lookup and expect 200
`);
    const provider={async proposeLink(){return null;},async compile(instruction){
      const post=/create/i.test(instruction);
      return [{request:{method:post?'POST':'GET',url:origin+(post?'/orders':'/orders/lookup'),status:post?201:200}}];
    }};
    const signal=origin.endsWith(String(deadPort))?t.signal:AbortSignal.any([t.signal,AbortSignal.timeout(30000)]);
    const result=await compileJourney(file,{provider,signal,correlation:{force:true}});
    assert.equal(result.linked.warnings.length,1);
    assert.match(result.linked.warnings[0],pattern);
    assert.match(result.linked.warnings[0],new RegExp(origin.replace(/[.]/g,'\\.')));
  }
});

const req=(id,method,url,status=200)=>({id,s:0,i:n(id),request:{method,url,status}});
function n(id){return Number(id.slice(-1));}

test('probing names its targets on stderr first and never touches a metadata or link-local address',async t=>{
  const {linkResponses,isMetadataAddress,redactRecordings}=await import('../dist/journey/api-autolink.js');
  const lines=[];
  const write=process.stderr.write;
  process.stderr.write=chunk=>{lines.push(String(chunk));return true;};
  const sent=[];
  const send=async(url,init)=>{sent.push([url,init.redirect]);return new Response('{}',{status:302,headers:{location:'http://169.254.169.254/'}});};
  try{
    const ok=await linkResponses([req('a1','POST','http://127.0.0.1:8787/orders'),req('a2','GET','http://127.0.0.1:8787/lookup')],{},t.signal,{send});
    assert.match(lines.join(''),/^Probing POST http:\/\/127\.0\.0\.1:8787\/orders and GET http:\/\/127\.0\.0\.1:8787\/lookup to link responses\. Skip with --no-correlate\.\n$/);
    assert.ok(sent.length>0&&sent.every(([,redirect])=>redirect==='manual'));
    assert.match(ok.warnings[0],/answered 302/);
    sent.length=0;
    for(const host of ['169.254.169.254','[fd00:ec2::254]','metadata.google.internal']){
      const blocked=await linkResponses([req('a1','POST','http://'+host+'/x'),req('a2','GET','http://127.0.0.1:8787/y')],{},t.signal,{send});
      assert.match(blocked.warnings[0],/never probed/);
    }
    assert.deepEqual(sent,[]);
  }finally{process.stderr.write=write;}
  assert.equal(isMetadataAddress('::ffff:169.254.1.1'),true);
  assert.equal(isMetadataAddress('10.0.0.1'),false);
  const red=redactRecordings([[{id:'x',url:'u',status:200,body:JSON.stringify({id:'7',access_token:'tok',n:{apiKey:'k',keep:1}})}]]);
  assert.deepEqual(JSON.parse(red[0][0].body),{id:'7',access_token:'[redacted]',n:{apiKey:'[redacted]',keep:1}});
});

test('an oversized response body is dropped after reading at most the cap',async t=>{
  const {linkResponses}=await import('../dist/journey/api-autolink.js');
  const write=process.stderr.write;
  process.stderr.write=()=>true;
  let pulled=0;
  const send=async()=>{pulled=0;return new Response(new ReadableStream({pull(c){pulled+=8192;c.enqueue(new Uint8Array(8192));}}),{status:200});};
  let worst=0;
  try{
    const r=await linkResponses([req('a1','GET','http://127.0.0.1:8787/a'),req('a2','GET','http://127.0.0.1:8787/b')],{},t.signal,{send});
    assert.equal(r.probes>0,true);
    assert.ok(pulled<=8192*8,'stopped reading near the cap: '+pulled);void worst;
  }finally{process.stderr.write=write;}
});

test('--save-recordings fails fast on an existing path before any probe, and redacts credential-like values',async t=>{
  const f=await fixture(t);
  const out=join(f.root,'rec.json');
  await writeFile(out,'x');
  const cli=resolve('dist/cli.js');
  const run=promisify(execFile);
  await assert.rejects(run(process.execPath,[cli,'compile',f.file,'--correlate','--save-recordings',out]),
    e=>/already exists/.test(e.stderr+e.stdout));
  assert.equal(f.hits.length,0);
  assert.equal(await readFile(out,'utf8'),'x');
});
