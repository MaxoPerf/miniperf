// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {request} from '../dist/journey/http.js';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {executeProject} from '../dist/journey/engine.js';
import {parseProject} from '../dist/journey/project.js';

const user = () => ({headers:{},signal:new AbortController().signal,cookies:new Map()});

async function fixture(t) {
  const calls=[];
  const server=createServer((req,res)=>{
    calls.push({path:req.url,cookie:req.headers.cookie,authorization:req.headers.authorization});
    if (req.url==='/start') res.setHeader('Set-Cookie','sid=initial; Path=/');
    if (req.url==='/redirect') res.writeHead(302,{location:'/end','set-cookie':'sid=rotated; Path=/'});
    res.end('ok');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {calls,base:'http://127.0.0.1:'+server.address().port};
}

test('removing Cookie on one request suppresses automatic cookies across redirects without clearing the user jar', async t=>{
  const {base,calls}=await fixture(t);
  const ctx=user();
  await request({url:base+'/start'},ctx);
  await request({url:base+'/redirect',headers:{cOoKiE:null}},ctx);
  await request({url:base+'/next'},ctx);
  assert.deepEqual(calls.map(c=>[c.path,c.cookie]),[
    ['/start',undefined],['/redirect',undefined],['/end',undefined],['/next','sid=rotated'],
  ]);
});

test('a hook can remove auth and suppress explicit and stored cookies or replace a removal', async t=>{
  const {base,calls}=await fixture(t);
  const ctx=user();
  await request({url:base+'/start'},ctx);
  ctx.headers.Cookie='inherited=1';
  ctx.headerOverrides={COOKIE:null,Authorization:null};
  await request({url:base+'/redirect',headers:{cookie:'explicit=1'},auth:{bearer:'test'}},ctx);
  ctx.headerOverrides={cookie:'hook=1'};
  await request({url:base+'/next',headers:{Cookie:null}},ctx);
  assert.deepEqual(calls.map(c=>[c.path,c.cookie,c.authorization]),[
    ['/start',undefined,undefined],['/redirect',undefined,undefined],['/end',undefined,undefined],['/next','hook=1',undefined],
  ]);
});

test('header validation errors never include values and are raised before dispatch', async t=>{
  const {base,calls}=await fixture(t);
  const secret='private\ncredential';
  for (const [spec,ctx] of [
    [{headers:{'X-Private':secret}},user()],
    [{auth:{bearer:secret}},user()],
    [{},{...user(),headers:{Authorization:secret}}],
    [{},{...user(),headerOverrides:{'x-auth':secret}}],
  ]) await assert.rejects(request({url:base,...spec},ctx),error=>{
    assert.doesNotMatch(error.message,/private|credential/);
    assert.match(error.message,/header/i);
    return true;
  });
  assert.equal(calls.length,0);
});

test('a hook removing Cookie also suppresses the request-local browser snapshot', {
  skip:!process.env.MINIPERF_TEST_CHROME && 'Set MINIPERF_TEST_CHROME to a Chrome executable',
  timeout:30000,
},async t=>{
  const {chromium}=await import('playwright-core');
  const {base,calls}=await fixture(t);
  const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME});
  t.after(()=>browser.close());
  const context=await browser.newContext();
  await context.addCookies([{name:'sid',value:'browser',url:base}]);
  const ctx=user();
  await request({url:base+'/redirect',cookieTransfer:'from-browser'},{...ctx,headerOverrides:{Cookie:null}},context);
  await request({url:base+'/next',cookieTransfer:'from-browser'},ctx,context);
  assert.deepEqual(calls.map(c=>[c.path,c.cookie]),[
    ['/redirect',undefined],['/end',undefined],['/next','sid=browser'],
  ]);
});

for(const scope of ['project','scenario','transaction']) {
  test(`YAML ${scope} Cookie removal suppresses automatic cookies through redirects and respects narrower overrides`,async t=>{
    const {base,calls}=await fixture(t);
    const directory=await mkdtemp(join(tmpdir(),'journey-headers-'));
    t.after(()=>rm(directory,{recursive:true,force:true}));
    const plan=parseProject(`
headers: {Cookie: ${scope==='project'?'null':'parent=1'}}
scenarios:
  visit:
    headers: ${scope==='scenario'?'{COOKIE: null}':'{}'}
    steps:
      - transaction: session
        headers: ${scope==='transaction'?'{cookie: null}':'{}'}
        steps:
          - request: {url: "${base}/start"}
          - request: {url: "${base}/redirect"}
          - request: {url: "${base}/override", headers: {Cookie: explicit=1}}
          - request: {url: "${base}/after"}
      - transaction: sibling
        steps:
          - request: {url: "${base}/sibling"}
`,join(directory,'test.yaml'));
    await executeProject(plan,{directory,signal:new AbortController().signal});
    assert.deepEqual(calls.map(c=>[c.path,c.cookie]),[
      ['/start',undefined],['/redirect',undefined],['/end',undefined],
      ['/override','explicit=1'],['/after',undefined],
      ['/sibling',scope==='transaction'?'parent=1':undefined],
    ]);
  });
}

test('live compilation respects inherited cookie removal through redirects',async t=>{
  const {compileJourney}=await import('@maxoperf/miniperf');
  const {writeFile}=await import('node:fs/promises');
  const {base,calls}=await fixture(t);
  const directory=await mkdtemp(join(tmpdir(),'live-cookie-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'test.yaml');
  await writeFile(file,`
scenarios:
  visit:
    headers: {Cookie: null}
    steps:
      - request: {url: "${base}/start"}
      - request: {url: "${base}/redirect"}
      - id: end
        assert: true
      - ai: 'Click #done'
`);
  await compileJourney(file,{signal:t.signal,live:true,trustTools:true,until:'end'});
  assert.deepEqual(calls.map(c=>[c.path,c.cookie]),[
    ['/start',undefined],['/redirect',undefined],['/end',undefined],
  ]);
});
