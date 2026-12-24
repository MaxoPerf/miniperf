// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {compileApiritifScenario} from '../dist/executors/functional/apiritif-expressions.js';

const pytest=process.env.MINIPERF_TEST_APIRITIF_PYTEST;
const native={skip:!pytest,timeout:60000};

async function execute(t,options={},env={}){
  const dir=await mkdtemp(join(tmpdir(),'mini-sessions-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const sockets=new Map(), headers=[];
  const server=createServer((req,res)=>{
    if(!sockets.has(req.socket))sockets.set(req.socket,[]);
    const id=[...sockets.keys()].indexOf(req.socket);
    sockets.get(req.socket).push(req.url);
    headers.push({id,cookie:req.headers.cookie,path:req.url,trace:req.headers['x-test-run']});
    res.writeHead(req.url==='/missing'?404:200,{'set-cookie':'slot='+id+'; Path=/','content-type':'text/plain'});
    res.end('ready queue-body-marker'+'x'.repeat(131072));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const config={settings:{artifactsDir:'out',captureErrorBodies:false},modules:{apiritif:{command:pytest}},
    execution:[{executor:'apiritif',scenario:'checkout',concurrency:2,iterations:3}],
    scenarios:{checkout:{requests:[{url:base+'/first',assert:['^ready']},{url:base+'/missing',
      assert:[{subject:'http-code',contains:404,regexp:false}]}],...options}}};
  await writeFile(join(dir,'run.yaml'),stringify(config));
  await writeFile(join(dir,'queue_probe.py'),`import os, pickle
from multiprocessing.queues import Queue
original = Queue.put
def observe(self, item, *args, **kwargs):
    if isinstance(item, tuple) and len(item)==3 and isinstance(item[1], int):
        data = pickle.dumps(item)
        with open(os.environ['QUEUE_LOG'], 'a') as log:
            log.write(str(len(data)) + ' ' + str(b'queue-body-marker' in data) + '\\n')
    return original(self, item, *args, **kwargs)
Queue.put = observe
`);
  const log=join(dir,'queue.log');
  await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','run.yaml'],{cwd:dir,timeout:30000,
    env:{...process.env,HOME:dir,PYTEST_PLUGINS:'queue_probe',QUEUE_LOG:log,...env,
      PYTHONPATH:[dir,env.PYTHONPATH].filter(Boolean).join(process.platform==='win32'?';':':')}})
    .catch(error=>{throw Error(String(error.stdout)+String(error.stderr));});
  const rows=(await readFile(join(dir,'out','maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  const queued=(await readFile(log,'utf8')).trim().split('\n');
  return {connections:[...sockets.values()],headers,queued,passed:rows.filter(r=>r.label!=='COMBINED'&&r.outcome==='all').reduce((n,r)=>n+r.succ,0)};
}

test('generated Apiritif reuses one connection per user without sending cookies or queueing response bodies',native,async t=>{
  const result=await execute(t);
  assert.equal(result.passed,6);
  assert.equal(result.connections.length,2);
  for(const requests of result.connections)assert.deepEqual(requests,['/first','/missing','/first','/missing','/first','/missing']);
  assert.ok(result.headers.every(row=>!row.cookie));
  assert.equal(result.queued.length,6);
  for(const line of result.queued)assert.match(line,/^\d{1,3} False$/);
  if(process.env.MINIPERF_APIRITIF_RECEIPT)await writeFile(process.env.MINIPERF_APIRITIF_RECEIPT,JSON.stringify(result));
});

test('explicit cookie storage stays local to the virtual user',native,async t=>{
  const result=await execute(t,{storeCookie:true});
  assert.equal(result.connections.length,2);
  for(const id of [0,1]){
    const rows=result.headers.filter(row=>row.id===id);
    assert.equal(rows.length,6);
    assert.equal(rows[0].cookie,undefined);
    assert.ok(rows.slice(1).every(row=>row.cookie==='slot='+id));
  }
});

test('generated Apiritif respects disabled session reuse',native,async t=>{
  const result=await execute(t,{}, {MAXOPERF_APIRITIF_SESSION_REUSE:'0'});
  assert.equal(result.connections.length,12);
  assert.equal(result.passed,6);
});

test('Apiritif requires boolean session and status settings',()=>{
  for(const key of ['store-cookie','auto-assert-ok'])assert.throws(
    ()=>compileApiritifScenario({requests:['http://localhost/'],[key]:'false'}),/boolean/);
});

// integration feature: executors/apiritif
test('autoAssertOk explicitly accepts or rejects an HTTP error before body assertions',native,async t=>{
  const {functionalExecutors}=await import('../dist/executors/functional.js');
  const {compileConfig}=await import('../dist/config.js');
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.url);res.writeHead(404).end('expected absence');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const url='http://127.0.0.1:'+server.address().port+'/missing';
  for(const [key,value] of [['autoAssertOk',true],['auto-assert-ok',false]]){
    const dir=await mkdtemp(join(tmpdir(),'mini-auto-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const checks=value?[{subject:'http-code',contains:404,regexp:false}]:['expected absence'];
    const content=stringify({scenarios:{sample:{[key]:value,requests:[{url,assert:checks}]}}});
    const {config}=await compileConfig(['run.yaml'],{readSource:async()=>({path:'run.yaml',content})});
    const events=[],ctx={signal:t.signal,emit:async event=>events.push(event),reportFailure(){}};
    const run=await functionalExecutors.apiritif.create({scenario:config.scenarios.sample,projectDir:dir,moduleSettings:{command:pytest}},ctx);
    let error;
    try{
      await run.prepare(ctx);await run.startup(ctx);
      while(!await run.check(ctx))await new Promise(resolve=>setTimeout(resolve,20));
    }catch(failure){error=failure;}finally{await run.shutdown(ctx);await run.postProcess(ctx);}
    assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>[e.executor,e.status]),[['apiritif',value?'failed':'passed']],error?.message);
    assert.equal(Boolean(error),value);
    assert.deepEqual(hits.splice(0),['/missing']);
  }
});
