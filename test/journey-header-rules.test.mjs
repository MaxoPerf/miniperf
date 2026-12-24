// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {composeHeaders,headerLayers,ruleTarget} from '../dist/journey/header-rules.js';
import {request} from '../dist/journey/http.js';
import {launchBrowser} from '../dist/journey/browser.js';
import {executeProject} from '../dist/journey/engine.js';
import {parseProject} from '../dist/journey/project.js';
import {compilationInputs} from '../dist/journey/dependencies.js';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const native={skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000};
const names=['authorization','x-shop','x-cdn','x-page','x-base','cookie'];

// Two origins. Every request records the headers under test.
async function origins(t) {
  const calls=[];
  const bases={};
  for(const site of ['shop','cdn']) {
    const server=createServer((req,res)=>{
      const url=new URL(req.url,'http://local');
      if(url.pathname==='/favicon.ico')return res.writeHead(404).end();
      calls.push({site,path:url.pathname,...Object.fromEntries(names.flatMap(n=>req.headers[n]===undefined?[]:[[n,req.headers[n]]]))});
      res.setHeader('access-control-allow-origin','*');
      if(url.pathname==='/login')res.setHeader('set-cookie','sid=kept; Path=/');
      const to=url.searchParams.get('to');
      if(to)return res.writeHead(302,{location:to.replace(/^cdn:/,bases.cdn).replace(/^shop:/,bases.shop)}).end();
      res.setHeader('content-type','text/html');
      res.end('<title>Page</title>');
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    bases[site]='http://127.0.0.1:'+server.address().port;
  }
  return {calls,...bases};
}
const rulesFor=({shop,cdn})=>({
  [shop+'/api']:{Authorization:'Bearer shop','X-Base':null},
  [cdn]:{'X-Cdn':'yes'},
});
const layers=(o,plain=[{'X-Shop':'plain','X-Base':'base'}])=>headerLayers(plain,[Object.entries(rulesFor(o))]);
const user=o=>({layers:layers(o),signal:new AbortController().signal,cookies:new Map()});

test('a rule covers its origin and whole path segments, and narrower plain scopes win',()=>{
  const all=headerLayers([{a:'project'},{b:'scenario'},{authorization:null}],
    [[['https://api.test:443/v1',{a:'rule',b:'rule',Authorization:'rule'}]]]);
  const at=url=>Object.fromEntries([...composeHeaders(all,new URL(url),true)].map(([k,v])=>[k,v.value]));
  assert.deepEqual(at('https://api.test/v1/orders?x=1'),{a:'rule',b:'scenario',authorization:null});
  for(const url of ['https://api.test/v10','https://api.test/','http://api.test/v1','https://api.test.evil/v1'])
    assert.equal(at(url).a,'project',url);
  for(const bad of ['api.test/v1','ftp://api.test','https://u:secret@api.test','https://api.test/v1/*','https://*.test','https://api.test?x=1'])
    assert.throws(()=>ruleTarget(bad),error=>!error.message.includes('secret')&&/headerRules/.test(error.message),bad);
});

test('native HTTP applies rules per hop and never carries them or plain headers to another origin',async t=>{
  const o=await origins(t);
  const {calls,shop,cdn}=o;
  await request({url:shop+'/api/a?to=cdn:/b'},user(o));
  await request({url:cdn+'/c?to=shop:/api/d'},user(o));
  await request({url:shop+'/public?to=/api/e'},user(o));
  await request({url:shop+'/api/f',headers:{authorization:'own'}},user(o));
  await request({url:shop+'/api/g?to=cdn:/h',headers:{'x-cdn':null}},user(o));
  assert.deepEqual(calls,[
    {site:'shop',path:'/api/a',authorization:'Bearer shop','x-shop':'plain'},
    {site:'cdn',path:'/b','x-cdn':'yes'},
    {site:'cdn',path:'/c','x-cdn':'yes','x-shop':'plain','x-base':'base'},
    {site:'shop',path:'/api/d',authorization:'Bearer shop'},
    {site:'shop',path:'/public','x-shop':'plain','x-base':'base'},
    {site:'shop',path:'/api/e',authorization:'Bearer shop','x-shop':'plain'},
    {site:'shop',path:'/api/f',authorization:'own','x-shop':'plain'},
    {site:'shop',path:'/api/g',authorization:'Bearer shop','x-shop':'plain'},
    {site:'cdn',path:'/h'},
  ]);
});

test('Chrome applies rules to navigations, subresources, popups and every redirect hop',native,async t=>{
  const o=await origins(t);
  const {calls,shop,cdn}=o;
  const session=await launchBrowser('chrome',{executablePath},new AbortController().signal);
  t.after(()=>session.close());
  await session.setHeaders(layers(o));
  await session.execute({go:shop+'/login'});
  await session.execute({go:shop+'/api/a?to=cdn:/b'});
  await session.execute({go:cdn+'/c?to=shop:/api/d'});
  await session.execute({go:shop+'/public?to=/api/e'});
  await session.page.evaluate(async cdn=>{
    await fetch('/api/fetch',{headers:{'X-Base':'page','X-Page':'own'}});
    await fetch('/api/hop?to='+encodeURIComponent(cdn+'/fetched'),{headers:{'X-Page':'own'}});
  },cdn);
  await session.execute({openWindow:shop+'/api/popup'});
  await session.execute({go:shop+'/api/popup-hop?to=cdn:/popup-end'});
  // A rule added on one hop must not follow the next one.
  await session.execute({go:shop+'/public?to='+encodeURIComponent('/api/chain?to=cdn:/chain-end')});
  const sid='sid=kept';
  // Browsers share cookies across ports of one host.
  assert.deepEqual(calls,[
    {site:'shop',path:'/login','x-shop':'plain','x-base':'base'},
    {site:'shop',path:'/api/a',authorization:'Bearer shop','x-shop':'plain',cookie:sid},
    {site:'cdn',path:'/b','x-cdn':'yes',cookie:sid},
    {site:'cdn',path:'/c','x-cdn':'yes',cookie:sid},
    {site:'shop',path:'/api/d',authorization:'Bearer shop',cookie:sid},
    {site:'shop',path:'/public','x-shop':'plain','x-base':'base',cookie:sid},
    {site:'shop',path:'/api/e',authorization:'Bearer shop','x-shop':'plain',cookie:sid},
    {site:'shop',path:'/api/fetch',authorization:'Bearer shop','x-shop':'plain','x-page':'own',cookie:sid},
    {site:'shop',path:'/api/hop',authorization:'Bearer shop','x-shop':'plain','x-page':'own',cookie:sid},
    {site:'cdn',path:'/fetched','x-cdn':'yes','x-page':'own'},
    {site:'shop',path:'/api/popup',authorization:'Bearer shop','x-shop':'plain',cookie:sid},
    {site:'shop',path:'/api/popup-hop',authorization:'Bearer shop','x-shop':'plain',cookie:sid},
    {site:'cdn',path:'/popup-end','x-cdn':'yes',cookie:sid},
    {site:'shop',path:'/public','x-shop':'plain','x-base':'base',cookie:sid},
    {site:'shop',path:'/api/chain',authorization:'Bearer shop','x-shop':'plain',cookie:sid},
    {site:'cdn',path:'/chain-end','x-cdn':'yes',cookie:sid},
  ]);
});

test('Chrome keeps plain headers on redirects until the chain leaves the first origin',native,async t=>{
  const o=await origins(t);
  const {calls,shop,cdn}=o;
  const session=await launchBrowser('chrome',{executablePath},new AbortController().signal);
  t.after(()=>session.close());
  await session.setHeaders(headerLayers([{'X-Shop':'plain'}],[]));
  const to=(base,path,next)=>base+path+'?to='+encodeURIComponent(next);
  await session.execute({go:to(shop,'/start','/home')});
  await session.execute({go:to(shop,'/a',to(shop,'/b','cdn:/c'))});
  await session.execute({go:to(shop,'/d',to(cdn,'/e','shop:/f'))});
  await session.execute({go:to(cdn,'/g','shop:/h')});
  // A narrower scope keeps winning over a rule on every hop.
  await session.setHeaders(headerLayers([{},{'X-Shop':'step'}],[[[shop,{'X-Shop':'rule'}]]]));
  await session.execute({go:to(shop,'/i','/j')});
  assert.deepEqual(calls.map(c=>[c.path,c['x-shop']]),[
    ['/start','plain'],['/home','plain'],
    ['/a','plain'],['/b','plain'],['/c',undefined],
    ['/d','plain'],['/e',undefined],['/f',undefined],
    ['/g',undefined],['/h',undefined],
    ['/i','step'],['/j','step'],
  ]);
});

// A worker would fetch /api itself, outside both interceptors.
async function workerSite(t) {
  const calls=[];
  const server=createServer((req,res)=>{
    if(req.url==='/sw.js'){
      res.setHeader('content-type','text/javascript');
      return res.end('oninstall=()=>skipWaiting();onactivate=e=>e.waitUntil(clients.claim());'+
        'onfetch=e=>{if(e.request.url.endsWith("/api"))e.respondWith(fetch(e.request.url))}');
    }
    if(req.url==='/api')calls.push(req.headers['x-shop']);
    res.setHeader('content-type','text/html');
    res.end('<title>Page</title><script>window.worker=navigator.serviceWorker.register("/sw.js")'+
      '.then(()=>navigator.serviceWorker.ready).then(()=>"on",e=>e.name)</script>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {calls,base:'http://127.0.0.1:'+server.address().port};
}

test('service workers cannot take requests away from journey headers',native,async t=>{
  const {calls,base}=await workerSite(t);
  const open=async headersFirst=>{
    const session=await launchBrowser('chrome',{executablePath},new AbortController().signal);
    t.after(()=>session.close());
    if(headersFirst)await session.setHeaders(headerLayers([{'X-Shop':'plain'}],[]));
    await session.execute({go:base+'/'});
    return session;
  };
  const session=await open(true);
  assert.equal(await session.page.evaluate(()=>window.worker),'SecurityError');
  await session.page.evaluate(()=>fetch('/api').then(r=>r.text()));
  assert.deepEqual(calls,['plain']);
  const late=await open(false);
  assert.equal(await late.page.evaluate(()=>window.worker),'on');
  await assert.rejects(late.setHeaders(headerLayers([{'X-Shop':'plain'}],[])),/service worker is already registered/);
});

test('Firefox blocks a redirect it cannot apply a rule to and says why',{timeout:60000},async t=>{
  const o=await origins(t);
  const {calls,shop}=o;
  let session;
  try {session=await launchBrowser('firefox',{},new AbortController().signal);}
  catch {return t.skip('Firefox is not installed');}
  t.after(()=>session.close());
  await session.setHeaders(layers(o));
  await session.execute({go:shop+'/api/a'});
  await assert.rejects(session.execute({go:shop+'/public?to=cdn:/b'}),/Journey headers cannot follow a browser redirect in firefox/);
  // Without plain headers an unmatched redirect needs nothing added.
  await session.setHeaders(layers(o,[{}]));
  await session.execute({go:shop+'/public?to=/open'});
  // A same-origin hop would silently lose the plain headers, so it is blocked too.
  await session.setHeaders(headerLayers([{'X-Shop':'plain'}],[]));
  await assert.rejects(session.execute({go:shop+'/public?to=/lost'}),/Journey headers cannot follow a browser redirect in firefox/);
  assert.deepEqual(calls.map(c=>[c.site,c.path,c.authorization]),[
    ['shop','/api/a','Bearer shop'],['shop','/public',undefined],['shop','/public',undefined],['shop','/open',undefined],
    ['shop','/public',undefined],
  ]);
});

test('a project file interpolates rule keys and scopes credentials for HTTP and browser steps',native,async t=>{
  const {calls,shop,cdn}=await origins(t);
  const dir=await mkdtemp(join(tmpdir(),'header-rules-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  const yaml=`version: 1
config: {shop: "${shop}", token: scenario}
browser: {name: chrome, executablePath: "${executablePath}"}
header-rules:
  \${config.shop}/api: {Authorization: Bearer project}
  ${cdn}: {X-Cdn: project}
scenarios:
  buy:
    headerRules:
      \${config.shop}/api: {Authorization: "Bearer \${config.token}"}
    steps:
      - request: {url: "${shop}/api/one"}
      - request: {url: "${cdn}/two"}
      - go: ${shop}/api/three?to=cdn:/four
`;
  await writeFile(file,yaml);
  await executeProject(parseProject(yaml,file),{directory:join(dir,'out'),trustTools:true,signal:new AbortController().signal});
  assert.deepEqual(calls,[
    {site:'shop',path:'/api/one',authorization:'Bearer scenario'},
    {site:'cdn',path:'/two','x-cdn':'project'},
    {site:'shop',path:'/api/three',authorization:'Bearer scenario'},
    {site:'cdn',path:'/four','x-cdn':'project'},
  ]);
});

// feature: projectKeys/headerRules scenarioKeys/headerRules
test('a headerRules change makes compiled steps stale, including variables in keys',()=>{
  const authored=({rule='${config.api}',value='one',api='http://a.test',other='http://b.test',scoped=false}={})=>{
    const rules={[rule]:{'x-rule':value}};
    const project=parseProject(JSON.stringify({
      config:{api},profiles:{other:{api:other}},
      ...(scoped?{}:{headerRules:rules}),
      scenarios:{main:{...(scoped?{headerRules:rules}:{}),steps:[{request:{url:'http://a.test'}}]}},
      execution:[{scenario:'main',executor:'http'}],
    }),'project.json');
    return compilationInputs(project,project.plans[0]).dependencies?.authored;
  };
  for(const scoped of [false,true]) {
    const base=authored({scoped});
    assert.ok(base);
    assert.equal(authored({scoped}),base);
    for(const change of [{value:'two'},{rule:'${config.api}/v2'},{api:'http://c.test'},{other:'http://c.test'}])
      assert.notEqual(authored({scoped,...change}),base,JSON.stringify({scoped,...change}));
  }
});
