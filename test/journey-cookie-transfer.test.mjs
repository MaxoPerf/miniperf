import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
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
