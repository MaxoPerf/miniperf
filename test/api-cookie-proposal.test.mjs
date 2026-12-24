// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'yaml';
import {runJourney,compileJourney} from '@maxoperf/miniperf';
import {linkResponses} from '../dist/journey/api-autolink.js';

// An order desk that hands out a fresh `oid` cookie; GET /lookup needs ?ref=<that cookie value>.
// `cookies` lets a case answer with several, repeated or unchanged cookies.
async function fixture(t,{cookies}={}){
  const root=await mkdtemp(join(tmpdir(),'cookie-proposal-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const issued=new Set();
  let count=0,lookups=0;
  const server=createServer((req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    const send=(status,headers,body)=>res.writeHead(status,{'content-type':'application/json',...headers}).end(JSON.stringify(body));
    if(req.method==='POST'&&url.pathname==='/orders'){
      const id='order-'+(++count);
      issued.add(id);
      return send(201,{'set-cookie':cookies?cookies(id):'oid='+id+'; Path=/; HttpOnly'},{ok:true});
    }
    if(url.pathname==='/lookup'){
      const ref=url.searchParams.get('ref');
      if(!ref)return send(400,{},{error:'missing query parameter ref'});
      if(!issued.has(ref))return send(404,{},{error:'unknown order'});
      lookups++;
      return send(200,{},{state:'paid'});
    }
    send(404,{},{});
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
      - ai: Check that order at ${base}/lookup and expect 200
`);
  const asked=[];
  const provider=link=>({
    async compile(instruction){
      const post=/create/i.test(instruction);
      return [{request:{method:post?'POST':'GET',url:base+(post?'/orders':'/lookup')}}];
    },
    async proposeLink(evidence){asked.push(evidence);return link;},
  });
  return {asked,provider,lookups:()=>lookups,
    compile:extra=>compileJourney(file,{signal:t.signal,...extra}),
    lock:async()=>parse(await readFile(join(root,'shop.lock.yaml'),'utf8')).scenarios.shop.steps,
    run:()=>runJourney(file,{directory:join(root,'results'),signal:t.signal,frozen:true})};
}
const cookie={parameter:'ref',producer:'step-1',path:'setCookie:oid'};

test('a proposal names a cookie, the compile links it by name, and the frozen run sends a fresh value each time',async t=>{
  const f=await fixture(t);
  const result=await f.compile({provider:f.provider(cookie),correlation:{force:true}});
  assert.match(result.linked.summary[0],/Linked steps\[0\] → steps\[1\]: cookie oid → query ref/);
  const [create,check]=await f.lock();
  const [name]=Object.keys(create.actions[0].request.extract);
  assert.deepEqual(create.actions[0].request.extract[name],{cookie:'oid'});
  assert.deepEqual(check.actions[0].request.query,{ref:'${'+name+'}'});
  // The provider saw cookie names, never a cookie value, and the lock holds none either.
  const evidence=JSON.stringify(f.asked);
  assert.deepEqual(f.asked[0].earlier[0].jarNames,['oid']);
  assert.doesNotMatch(evidence,/order-\d/);
  assert.doesNotMatch(JSON.stringify(await f.lock()),/order-\d/);
  const before=f.lookups();
  assert.equal((await f.run()).failed,0);
  assert.equal(f.lookups()-before,10);
});

test('a cookie that does not change between the two runs, repeats, or has an unsafe name or value is never linked',async t=>{
  const cases={
    'unchanged value':{cookies:()=>'oid=order-1; Path=/'},
    'repeated name':{cookies:id=>['oid='+id,'oid=other']},
    'unknown name':{path:'setCookie:missing'},
    'private name':{path:'setCookie:sessionId',cookies:id=>'sessionId='+id},
    'separator in value':{cookies:id=>'oid="'+id+',x"'},
    'not a cookie path':{path:'setCookie:'},
  };
  for(const [name,spec] of Object.entries(cases)){
    const f=await fixture(t,{cookies:spec.cookies});
    const result=await f.compile({provider:f.provider({...cookie,path:spec.path??cookie.path}),correlation:{force:true}});
    assert.equal((await f.lock())[1].actions[0].request.query,undefined,name);
    assert.equal(result.linked.summary.length,0,name);
    assert.ok(result.linked.warnings.length,name);
  }
});

test('an XML link from supplied recordings is refused for a compiled lock instead of being written',async()=>{
  const base='http://127.0.0.1:1';
  const requests=[{id:'open',s:0,i:0,request:{method:'GET',url:base+'/open',status:200}},{id:'lookup',s:0,i:1,request:{method:'GET',url:base+'/lookup',status:200}}];
  const visit=n=>[
    {id:'open',url:base+'/open',status:200,body:'<orders><ref>v'+n+'</ref></orders>',responseHeaders:{'content-type':'application/xml'}},
    {id:'lookup',url:base+'/lookup?ref=v'+n,status:200,body:'{}'},
  ];
  const found=await linkResponses(requests,{},new AbortController().signal,{recordings:[visit(1),visit(2)]});
  assert.deepEqual(found.links,[]);
  assert.match(found.warnings[0],/xml:\/orders\/ref links only in a native API plan/);
});
