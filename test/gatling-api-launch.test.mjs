// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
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

// Encode independent 3.13 records. The failed request's message must never
// become telemetry, even if it includes a server-controlled URL.
function simulation(labels,start=1800000000000n,failed=3){
  const chunks=[];
  const byte=n=>chunks.push(Buffer.from([n]));
  const int=n=>{const b=Buffer.alloc(4);b.writeInt32BE(n);chunks.push(b);};
  const text=s=>{int(s.length);if(s){chunks.push(Buffer.from(s,'latin1'));byte(0);}};
  const stamp=Buffer.alloc(8);stamp.writeBigInt64BE(start);
  byte(0);text('3.13.5');text('MiniPerfSimulation');chunks.push(stamp);
  text('');int(1);text('book');int(0);
  for(const [index,label] of labels.entries()){
    byte(1);int(0);int(2*index+1);text(label);
    int(index*20);int(index*20+7);byte(index===failed?0:1);
    int(2*index+2);text(index===failed?'https://private.example/?key=sensitive':'');
  }
  return Buffer.concat(chunks);
}

test('Gatling telemetry validates the entire log and publishes only measured request fields',async t=>{
  const old=process.env.MINIPERF_GATLING_PROJECT;
  process.env.MINIPERF_GATLING_PROJECT=tmpdir();
  t.after(()=>{if(old===undefined)delete process.env.MINIPERF_GATLING_PROJECT;else process.env.MINIPERF_GATLING_PROJECT=old;});
  const rows=[];
  async function launch(log,requestIds){
    const host=await fixture(t,'http://127.0.0.1:8000/book');
    const run=async(_binary,args)=>{
      if(args.includes('dependency:build-classpath'))await writeFile(join(host.cwd,'classpath.txt'),join(host.cwd,'fixture.jar'));
      if(args.includes('io.gatling.app.Gatling')){
        assert.ok(args.includes('-Djava.io.tmpdir='+host.cwd));
        const folder=join(host.cwd,'results','only');
        await mkdir(folder);
        await writeFile(join(folder,'simulation.log'),log);
      }
      return 0;
    };
    return gatlingApiLaunch({...host,run,requestIds,sample:row=>rows.push(row)});
  }
  const labels=Array(4).fill('read');
  for(const [log,ids] of [
    [simulation(labels),undefined],
    [simulation(labels),['other']],
    [simulation([...labels.slice(0,3),'https://private.example/']),['read']],
    [simulation([...labels.slice(0,3),'review']),['read']],
    [simulation(labels,BigInt(Number.MAX_SAFE_INTEGER)-30n),['read']],
    [simulation([]),['read']],
    [simulation(labels.slice(0,3)),['read']],
    [simulation(labels.slice(0,3),undefined,1),['read']],
  ]){
    await assert.rejects(launch(log,ids),/Gatling/);
    assert.deepEqual(rows,[]);
  }
  assert.deepEqual(await launch(simulation(labels),['read']),{requests:4,failed:1});
  assert.deepEqual(rows,labels.map((label,i)=>({label,timestampMs:1800000000007+i*20,elapsedMs:7,passed:i!==3})));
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
      const samples=[],before=Date.now();
      const promise=gatlingApiLaunch({...host,run,requestIds:['read'],sample:row=>samples.push(row)});
      if(!pass){
        await assert.rejects(promise,error=>/Gatling/.test(error.message)&&!error.message.includes(bridge.environment.MINIPERF_RUNTIME_TOKEN));
        assert.ok(receipts.some(r=>r.outcome==='assertion_failed'));
      }else{
        assert.deepEqual(await promise,{requests:4,failed:status===200?0:4});
        assert.deepEqual(visits,Array(4).fill(['/book',undefined]));
        assert.equal(receipts.length,live?4:0);
        assert.equal(samples.length,4);
        for(const row of samples){
          assert.deepEqual(row,{label:'read',timestampMs:row.timestampMs,elapsedMs:row.elapsedMs,passed:status===200});
          assert.ok(row.timestampMs>=before&&row.timestampMs<=Date.now());
          assert.ok(Number.isSafeInteger(row.elapsedMs)&&row.elapsedMs>=0);
        }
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

test('a failed offline dependency resolution keeps the exit code and the end of the Maven output, without secrets',{skip:process.platform==='win32'},async t=>{
  const {runNativeApi}=await import('../dist/journey/api-native-run.js');
  const root=await mkdtemp(join(tmpdir(),'gatling-maven-'));
  const maven=join(root,'mvn');
  // 40 000 bytes first: only the end is kept.
  await writeFile(maven,'#!/bin/sh\nhead -c 40000 /dev/zero | tr "\\0" x\necho\necho "[ERROR] password=hunter2 for https://ann:pw1@demo.maxoperf.com/repo"\necho "[ERROR] token value-to-hide" >&2\necho "[ERROR] Could not resolve gatling" >&2\nexit 7\n',{mode:0o700});
  const saved={...process.env};
  Object.assign(process.env,{MINIPERF_GATLING_PATH:maven,MINIPERF_GATLING_MAVEN_REPOSITORY:root,MINIPERF_REDACT_ENV:'HIDE_ME',HIDE_ME:'value-to-hide'});
  t.after(async()=>{process.env=saved;await rm(root,{recursive:true,force:true});});
  const yaml=stringify({version:1,execution:[{executor:'http',scenario:'book',iterations:1}],
    scenarios:{book:{steps:[{id:'read',request:{url:'http://127.0.0.1:9/book',status:200}}]}}});
  const error=await runNativeApi(yaml,'gatling',{signal:t.signal,allowGenerated:true}).then(()=>assert.fail('passed'),error=>error);
  assert.equal(error.message,'Gatling offline Maven dependency resolution failed');
  const cause=error.cause.message;
  assert.match(cause,/^Maven exit code 7\n/);
  assert.match(cause,/Could not resolve gatling/);
  assert.doesNotMatch(cause,/hunter2|pw1|value-to-hide/);
  assert.ok(cause.length<4200,String(cause.length));
});
