// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileJourney,planJourney,runJourney} from '@maxoperf/miniperf';
import {chromium} from 'playwright-core';
import {request} from '../dist/journey/http.js';

const executablePath = process.env.MINIPERF_TEST_CHROME;
const native = {skip: !executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable', timeout: 30000};
const user = () => ({headers:{},signal:new AbortController().signal,cookies:new Map()});
async function fixture(t,handler) {
  const server = createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => {server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:' + server.address().port;
}

test('invalid cookie transfer never dispatches an API request', async t=>{
  let count=0;
  const url=await fixture(t,(_,res)=>{count++;res.end();});
  await assert.rejects(request({url,cookieTransfer:'both'},user()), /browser context/i);
  await assert.rejects(request({url,cookieTransfer:'both',cookies:false},user()), /cookies/i);
  await assert.rejects(request({url,cookieTransfer:'other'},user()), /cookieTransfer/);
  assert.equal(count,0);
});

test('API and browser only exchange cookies explicitly, in the requested direction and user',native,async t=>{
  const url=await fixture(t,(req,res)=>{
    if(req.url==='/login') res.setHeader('Set-Cookie',[
      'session=api; Path=/private; HttpOnly; SameSite=Strict; Max-Age=3600',
      'ignored=x; Domain=invalid.example; Path=/',
      'secure=x; Secure; Path=/',
      'old=x; Expires=Wed, 09 Jun 2021 10:18:14 GMT; Path=/',
      'partitioned=x; Partitioned; Path=/',
    ]);
    if(req.url==='/logout') res.setHeader('Set-Cookie','session=; Path=/private; Max-Age=0');
    res.end(req.headers.cookie || 'anonymous');
  });
  const browser=await chromium.launch({executablePath});
  t.after(()=>browser.close());
  const first=await browser.newContext(), second=await browser.newContext();
  const page=await first.newPage();
  const ctx=user();
  await first.addCookies([{name:'login',value:'browser',url}]);
  await request({url:url+'/login'},user(),first);
  assert.deepEqual((await first.cookies()).map(c=>c.name),['login']);
  assert.equal((await request({url},ctx,first)).body,'anonymous');
  assert.equal((await request({url:url+'/login',cookieTransfer:'from-browser'},user(),first)).body,'login=browser');
  assert.deepEqual((await first.cookies()).map(c=>c.name),['login']);
  await assert.rejects(request({url,headers:{Cookie:'override=x'},cookieTransfer:'from-browser'},ctx,first), /explicit Cookie/);
  assert.equal((await request({url:url+'/login',cookieTransfer:'to-browser'},ctx,first)).body,'anonymous');
  const session=(await first.cookies()).find(c=>c.name==='session');
  assert.equal(session.path,'/private');
  assert.equal(session.httpOnly,true);
  assert.equal(session.sameSite,'Strict');
  assert.ok(session.expires > Date.now()/1000);
  assert.deepEqual((await first.cookies()).map(c=>c.name).sort(),['login','session']);
  assert.equal((await request({url:url+'/private',cookieTransfer:'from-browser'},user(),first)).body,'session=api; login=browser');
  assert.equal((await request({url:url+'/private2',cookieTransfer:'both'},user(),first)).body,'login=browser');
  assert.equal((await request({url:url+'/private',cookieTransfer:'both'},user(),second)).body,'anonymous');
  await page.goto(url+'/private');
  assert.match(await page.locator('body').innerText(),/session=api/);
  await request({url:url+'/logout',cookieTransfer:'both'},ctx,first);
  assert.deepEqual((await first.cookies()).map(c=>c.name),['login']);
  assert.equal((await request({url:url+'/private'},ctx)).body,'anonymous');
  await first.clearCookies();
  await first.addCookies([
    {name:'other',value:'secret',url:'http://localhost/'},
    {name:'ssl',value:'private',domain:'127.0.0.1',path:'/',secure:true},
  ]);
  assert.equal((await first.cookies()).length,2);
  assert.equal((await request({url,cookieTransfer:'from-browser'},ctx,first)).body,'anonymous');
  await first.clearCookies();
  assert.equal((await request({url:url+'/private',cookieTransfer:'both'},ctx,first)).body,'anonymous');
});

test('same-origin redirect updates session before next hop, foreign redirects cannot read or set browser cookies',native,async t=>{
  const other=await fixture(t,(req,res)=>{
    res.setHeader('Set-Cookie','foreign=x; Path=/');
    res.end(req.headers.cookie || 'anonymous');
  });
  const seen=[];
  const base=await fixture(t,(req,res)=>{
    seen.push(req.headers.cookie);
    if(req.url==='/start') res.writeHead(303,{'set-cookie':'sid=rotated; Path=/',location:'/finish'});
    if(req.url==='/finish') res.writeHead(302,{location:other});
    res.end();
  });
  const browser=await chromium.launch({executablePath});
  t.after(()=>browser.close());
  const ctx=await browser.newContext();
  await ctx.addCookies([{name:'sid',value:'old',url:base}]);
  assert.equal((await request({url:base+'/start',cookieTransfer:'both'},user(),ctx)).body,'anonymous');
  assert.deepEqual(seen,['sid=old','sid=rotated']);
  assert.deepEqual((await ctx.cookies()).map(c=>c.name+'='+c.value),['sid=rotated']);
});

test('two users create, inspect and delete their own order across browser and API redirects',native,async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mixed-orders-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'orders.yaml');
  const orders=new Map(), visits=[], redirects=[];
  const observed=req=>[req.headers['x-reader'],req.headers['x-source'],req.headers['x-layer'],req.headers['x-remove'],req.headers.cookie];
  const other=await fixture(t,(req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    redirects.push([req.method,req.url,...observed(req)]);
    res.writeHead(200,{'content-type':'text/html'}).end('<title>Receipt</title>');
  });
  const shop=await fixture(t,(req,res)=>{
    const reader=req.headers['x-reader'];
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    visits.push([req.method,req.url,...observed(req)]);
    if(req.method==='POST'&&req.url==='/orders'){
      const id='order-'+reader;
      orders.set(id,reader);
      return res.writeHead(201,{'content-type':'application/json','set-cookie':'sid=api-'+id+'; Path=/orders; HttpOnly'}).end(JSON.stringify({id}));
    }
    const [,path,id]=req.url.split('/');
    if(path==='asset')return res.writeHead(200,{'content-type':'text/javascript'})
      .end('document.querySelector("output").textContent += " inspected";');
    if(path==='receipt')return res.writeHead(302,{location:other+'/view/'+id}).end();
    if(path!=='orders'||!orders.has(id)||orders.get(id)!==reader)return res.writeHead(404).end();
    if(req.method==='GET'&&req.headers.cookie==='sid=api-'+id){
      return res.writeHead(200,{'content-type':'text/html','set-cookie':'sid=web-'+id+'; Path=/orders; HttpOnly'})
        .end('<output>'+id+'</output><script src="/asset/'+id+'"></script>');
    }
    if(req.method==='DELETE'&&req.headers.cookie==='sid=web-'+id){
      orders.delete(id);
      return res.writeHead(303,{location:other+'/deleted/'+id}).end();
    }
    res.writeHead(403).end('wrong session');
  });
  await writeFile(join(dir,'policy.mjs'),`
export function headers(_, {user}) {
  return {'X-Source':'hook-'+user.id,'x-remove':null};
}
`);
  const yaml=`version: 1
browser: {executablePath: ${JSON.stringify(executablePath)}}
headers: {X-Reader: "reader-\${user.id}", X-Layer: project, X-Remove: inherited}
tools: {policy: ./policy.mjs}
hooks:
  beforeRequest: [{call: policy.headers, save: step.headers}]
execution: [{scenario: orders, concurrency: 2}]
scenarios:
  orders:
    headers: {x-layer: scenario}
    steps:
      - transaction: checkout
        headers: {X-SOURCE: transaction}
        steps:
          - request:
              method: POST
              url: ${shop}/orders
              headers: {x-source: create, X-Layer: create}
              status: 201
              cookieTransfer: to-browser
              extract: {id: "$.id"}
          - go: ${shop}/orders/\${id}
          - assertText: {css: output, expected: "\${id} inspected"}
          - go: ${shop}/receipt/\${id}
            headers: {X-Remove: null}
          - assertTitle: Receipt
          - request:
              method: DELETE
              url: ${shop}/orders/\${id}
              headers: {x-source: cleanup}
              cookieTransfer: from-browser
              status: 200
`;
  await writeFile(file,yaml);
  const options={directory:dir,signal:t.signal,trustTools:true};
  const [plan]=planJourney(file);
  assert.equal(plan.steps,6);
  await compileJourney(file,options);
  await assert.rejects(runJourney(file,{...options,frozen:true,trustTools:false}),/trust-tools/);
  assert.deepEqual(visits,[]);
  const requests=[];
  const report=await runJourney(file,{...options,frozen:true,sample:sample=>{
    if(sample.sampleKind==='request')requests.push(sample.responseCode);
  }});
  assert.deepEqual(requests.sort(),['200','200','201','201']);
  assert.equal(report.completed,2);
  assert.equal(orders.size,0);
  assert.equal(visits.length,10);
  assert.equal(redirects.length,4);
  for(const user of [1,2]){
    const reader='reader-'+user,id='order-'+reader;
    assert.deepEqual(visits.filter(row=>row[2]===reader),[
      ['POST','/orders',reader,'hook-'+user,'create',undefined,undefined],
      ['GET','/orders/'+id,reader,'transaction','scenario','inherited','sid=api-'+id],
      ['GET','/asset/'+id,reader,'transaction','scenario','inherited',undefined],
      ['GET','/receipt/'+id,reader,'transaction','scenario',undefined,undefined],
      ['DELETE','/orders/'+id,reader,'hook-'+user,'scenario',undefined,'sid=web-'+id],
    ]);
    assert.deepEqual(redirects.filter(row=>row[1].endsWith('/'+id)),[
      ['GET','/view/'+id,undefined,undefined,undefined,undefined,undefined],
      ['GET','/deleted/'+id,undefined,undefined,undefined,undefined,undefined],
    ]);
  }

  // Without an explicit import, the API still owns its original cookie.
  visits.length=0;
  redirects.length=0;
  await writeFile(file,yaml.replace('cookieTransfer: from-browser',''));
  await compileJourney(file,options);
  await assert.rejects(runJourney(file,{...options,frozen:true}),/403/);
  assert.deepEqual([...orders.keys()].sort(),['order-reader-1','order-reader-2']);
  assert.deepEqual(redirects.map(row=>row[1]).sort(),['/view/order-reader-1','/view/order-reader-2']);
  assert.deepEqual(visits.filter(row=>row[0]==='DELETE').map(row=>row.at(-1)).sort(),
    ['sid=api-order-reader-1','sid=api-order-reader-2']);
});

test('authorization moves between browser and API steps only where a step says so',native,async t=>{
  const seen=[];
  const url=await fixture(t,(req,res)=>{
    if(req.url==='/favicon.ico')return res.writeHead(404).end();
    seen.push([req.url,req.headers.authorization??null]);
    if(req.url==='/session'){
      res.setHeader('content-type','application/json');
      return res.end('{"token":"from-api"}');
    }
    res.setHeader('content-type','text/html');
    res.end('<script>localStorage.setItem("auth","from-browser")</script><p>Page</p>');
  });
  const root=await mkdtemp(join(tmpdir(),'auth-transfer-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'journey.yaml');
  await writeFile(file,JSON.stringify({browser:{executablePath},scenarios:{main:{steps:[
    {go:url+'/app'},
    {storeStorage:{area:'local',key:'auth'},save:'browserToken',sensitive:true},
    {request:{url:url+'/from-browser',auth:{bearer:'${browserToken}'}}},
    {request:{url:url+'/session',extract:{apiToken:{jsonpath:'$.token',sensitive:true}}}},
    {go:url+'/account',headers:{Authorization:'Bearer ${apiToken}'}},
    {request:{url:url+'/anonymous'}},
  ]}}}));
  await runJourney(file,{directory:join(root,'out'),signal:t.signal,trustTools:true});
  assert.deepEqual(seen,[['/app',null],['/from-browser','Bearer from-browser'],['/session',null],
    ['/account','Bearer from-api'],['/anonymous',null]]);
});
