// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {executeProject} from '../dist/journey/engine.js';
import {parseProject} from '../dist/journey/project.js';

const users=4,iterations=25;

async function run(t,close){
  const directory=await mkdtemp(join(tmpdir(),'pool-'));
  const sockets=new Set(),cookieErrors=[];
  let held=[],requests=0,peak=0;
  const server=createServer((req,res)=>{
    requests++;
    sockets.add(req.socket);
    const user=req.headers['x-user'],cookie=req.headers.cookie;
    if(cookie!==undefined&&cookie!=='session='+user)cookieErrors.push(cookie);
    res.setHeader('Set-Cookie','session='+user+'; Path=/');
    if(close)res.setHeader('Connection','close');
    // Answer only once every user has a request in flight: a serial worker would stall here.
    held.push(res);
    peak=Math.max(peak,held.length);
    if(held.length===users){
      for(const waiting of held)waiting.end('ok');
      held=[];
    }
  });
  t.after(async()=>{
    server.closeAllConnections();
    server.close();
    await rm(directory,{recursive:true,force:true});
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const request={url:'http://127.0.0.1:'+server.address().port+'/',headers:{'X-User':'${user.id}'},status:200,timeout:'2s'};
  const plan=parseProject(JSON.stringify({version:1,execution:[{scenario:'read',executor:'http',concurrency:users,iterations}],
    scenarios:{read:{steps:[{request}]}}}),join(directory,'project.yaml'));
  const report=await executeProject(plan,{directory,signal:AbortSignal.timeout(10000)});
  assert.equal(report.failed,0);
  assert.equal(requests,users*iterations);
  assert.equal(peak,users);
  assert.deepEqual(cookieErrors,[],'a reused connection must not share a session between users');
  return sockets.size;
}

test('one HTTP worker drives its users concurrently over reused connections',{timeout:15000},async t=>{
  const connections=await run(t,false);
  // The next request can start before the last socket is back in the pool, so allow one spare per user.
  assert.ok(connections<=2*users,'expected at most '+2*users+' connections for '+users*iterations+' requests, saw '+connections);
});

test('negative control: a target that closes each connection is counted once per request',{timeout:15000},async t=>{
  assert.equal(await run(t,true),users*iterations);
});
