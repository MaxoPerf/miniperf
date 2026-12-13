import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {stringify} from 'yaml';
import {gatlingApiLaunch} from '../dist/executors/load/gatling-api-launch.js';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import {startApiRuntimeBridge} from '../dist/journey/api-runtime-bridge.js';

async function fixture(t,url,live=false) {
  const cwd=await mkdtemp(join(tmpdir(),'gatling-launch-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const yaml=stringify({
    version:1,execution:[{executor:'http',scenario:'book',concurrency:2,iterations:2}],
    scenarios:{book:{steps:[
      {id:'read',request:{url,status:200}},
      ...(live?[{id:'review',mode:'runtime',ai:'Is the book in stock?'}]:[]),
    ]}},
  });
  const {files,steps,summary}=compileNativeApi(yaml,'gatling',5000);
  for(const [name,source] of Object.entries(files))await writeFile(join(cwd,name),source);
  return {cwd,steps,summary,signal:t.signal};
}

test('launch validates the generated inputs before invoking any process',async t=>{
  const host=await fixture(t,'http://127.0.0.1:8000/book');
  let starts=0;
  const run=async()=>{starts++;return 1;};
  await assert.rejects(gatlingApiLaunch({...host,run,signal:AbortSignal.abort()}));
  await assert.rejects(gatlingApiLaunch({...host,run,summary:{...host.summary,files:['other.java']}}),/export/i);
  assert.equal(starts,0);
});

test('offline build cannot access bridge credentials and diagnostics omit tool output',async t=>{
  const host=await fixture(t,'http://127.0.0.1:8000/book',true);
  const old=process.env.MINIPERF_GATLING_PROJECT;
  process.env.MINIPERF_GATLING_PROJECT=host.cwd;
  t.after(()=>{if(old===undefined)delete process.env.MINIPERF_GATLING_PROJECT;else process.env.MINIPERF_GATLING_PROJECT=old;});
  let options;
  await assert.rejects(gatlingApiLaunch({...host,run:async(_,args,opts)=>{
    options=opts;
    throw Error('private-build-output');
  }}),error=>/maven/i.test(error.message)&&!error.message.includes('private-build-output'));
  assert.ok(options&&!options.grant);
});

test('native launcher counts HTTP samples independently of bridge traffic and fails on process errors',
  {skip:!process.env.MINIPERF_GATLING_PROJECT&&'Requires the Gatling 3.13 offline project',timeout:120000},async t=>{
  let status=200;
  const visits=[];
  const server=createServer((req,res)=>{
    visits.push([req.url,req.headers.authorization]);
    res.writeHead(status,{'Content-Type':'application/json'});
    res.end('{"stock":7}');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const url='http://127.0.0.1:'+server.address().port+'/book';
  async function launch(live,pass=true){
    const host=await fixture(t,url,live);
    const receipts=[],processes=[];
    visits.length=0;
    const bridge=live?await startApiRuntimeBridge({
      allowRuntime:true,signal:t.signal,steps:host.steps,parallelism:4,maxCalls:4,maxCallsPerUser:2,
      provider:{async decideApi(_,evidence){
        return {schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:pass?'pass':'fail'};
      }},
      onReceipt:r=>receipts.push(r),
    }):undefined;
    try{
      const run=async(binary,args,options={})=>{
        const env={PATH:process.env.PATH,HOME:host.cwd,TMPDIR:host.cwd,JAVA_HOME:process.env.JAVA_HOME,
          ...options.env,...(options.grant?bridge?.environment:{})};
        const token=bridge?.environment.MINIPERF_RUNTIME_TOKEN;
        processes.push({binary:basename(binary),grant:!!options.grant,leaked:!!token&&JSON.stringify([args,options]).includes(token)});
        const child=spawn(binary,args,{cwd:options.cwd??host.cwd,env,signal:t.signal,timeout:30000,stdio:'ignore'});
        const [code]=await once(child,'close');
        return code;
      };
      const promise=gatlingApiLaunch({...host,run});
      if(!pass){
        await assert.rejects(promise,error=>/Gatling/.test(error.message)&&!error.message.includes(bridge.environment.MINIPERF_RUNTIME_TOKEN));
        assert.ok(receipts.some(r=>r.outcome==='assertion_failed'));
      }else{
        assert.deepEqual(await promise,{requests:4,failed:status===200?0:4});
        assert.deepEqual(visits,Array(4).fill(['/book',undefined]));
        assert.equal(receipts.length,live?4:0);
      }
      assert.equal(processes.length,3);
      assert.deepEqual(processes.map(p=>p.grant),[false,false,live]);
      assert.equal(processes[2].binary,'java');
      assert.ok(processes.every(p=>!p.leaked));
    }finally{await bridge?.close();}
  }
  await launch(false);
  await launch(true);
  await launch(true,false);
  status=503;
  await launch(false);
});
