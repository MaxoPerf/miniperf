// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runJourney} from '@maxoperf/miniperf';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const native={skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:60000};

async function fixture(t){
  const state={seen:[],gates:{}};
  // A gate request is held until its opener has been requested, so ordering never depends on timing.
  const gate=name=>state.gates[name]??=Promise.withResolvers();
  const server=createServer(async(req,res)=>{
    const user=req.headers['x-user'];
    state.seen.push([user,req.url,req.headers.cookie??'']);
    if(req.url==='/login'){return res.writeHead(200,{'set-cookie':'sid=S1; Path=/','content-type':'application/json'}).end('{"token":"T1"}');}
    if(req.url==='/ready'){gate('ready').resolve();return res.end('ok');}
    if(req.url==='/gate'){await gate('ready').promise;return res.end('gate');}
    if(req.url==='/whoami')return res.writeHead(/sid=S1/.test(req.headers.cookie??'')?200:401).end(req.headers.cookie??'');
    if(req.url==='/back'){gate('back').resolve();return res.writeHead(200,{'set-cookie':'b=B2; Path=/','content-type':'application/json'}).end('{"reply":"R2"}');}
    if(req.url==='/gate2'){await gate('back').promise;return res.end('gate2');}
    if(req.url==='/page')return res.writeHead(200,{'content-type':'text/html'}).end('<title>Mixed</title>');
    if(req.url==='/check')return res.writeHead(/sid=S1/.test(req.headers.cookie??'')&&/b=B2/.test(req.headers.cookie??'')?200:401).end('c');
    res.writeHead(204).end();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {state,base:'http://127.0.0.1:'+server.address().port};
}
const yaml=(base,load)=>`version: 1
browser: {executablePath: ${JSON.stringify(executablePath)}}
execution: [{scenario: shop}]
scenarios:
  shop:
    ${load}
    steps:
      - if: user.id === 1
        then:
          - request: {url: ${base}/login, headers: {x-user: "1"}, extract: {token: "$.token"}}
          - request: {url: ${base}/ready}
          - request: {url: ${base}/gate2}
          - request: {url: ${base}/check, headers: {x-user: "1"}}
          - assert: reply === "R2"
        else:
          - request: {url: ${base}/gate}
          - request: {url: ${base}/whoami, headers: {x-user: "2"}}
          - assert: token === "T1"
          - go: ${base}/page
          - assertTitle: Mixed
          - request: {url: ${base}/back, extract: {reply: "$.reply"}}
`;
async function run(t,load){
  const {state,base}=await fixture(t);
  const dir=await mkdtemp(join(tmpdir(),'mixed-load-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'miniperf.yaml');
  await writeFile(file,yaml(base,load));
  const report=await runJourney(file,{directory:dir,signal:t.signal,trustTools:true});
  return {report,state};
}

test('protocol and browser pools share cookies and variables both ways in one run',native,async t=>{
  const {report,state}=await run(t,'load: {protocolVus: 1, browserVus: 1}');
  assert.deepEqual(report.mixedVus,{protocol:1,browser:1});
  assert.equal(report.users,2);
  assert.equal(report.failed,0);
  assert.ok(state.seen.some(([user,url,cookie])=>user==='2'&&url==='/whoami'&&cookie.includes('sid=S1')),'browser VU sent the protocol VU cookie');
  assert.ok(state.seen.some(([user,url,cookie])=>user==='1'&&url==='/check'&&cookie.includes('b=B2')),'protocol VU sent the browser VU cookie');
});

test('a scenario without load keeps per-user state and reports no mixedVus',native,async t=>{
  const {base}=await fixture(t);
  const dir=await mkdtemp(join(tmpdir(),'mixed-load-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'miniperf.yaml');
  await writeFile(file,`version: 1
execution: [{scenario: shop, concurrency: 2}]
scenarios:
  shop:
    steps:
      - request: {url: ${base}/login, extract: {token: "$.token"}}
      - assert: token === "T1"
`);
  const report=await runJourney(file,{directory:dir,signal:t.signal});
  assert.equal(report.mixedVus,undefined);
  assert.equal(report.users,2);
});
