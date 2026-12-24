// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {k6ApiExport} from '../dist/executors/load/k6-api-export.js';
import {locustApiExport} from '../dist/executors/load/locust-api-export.js';
import {k6ApiLaunch} from '../dist/executors/load/k6-api-launch.js';
import {locustApiLaunch} from '../dist/executors/load/locust-api-launch.js';
import {apiNativeBounds,apiNativeLabels,apiNativePlan} from '../dist/journey/api-native-plan.js';
import {K6Results} from '../dist/executors/load/k6-results.js';
import {startControlHost} from './fixtures/control-host.mjs';

const question='Is delivery confirmed?';
function checkout(base){
  const request=(id,method='GET')=>({id,request:{method,url:base+'/'+id,status:202}});
  return [request('order','POST'),{id:'ready',if:{ai:question},then:[request('receipt')],else:[request('pending')]}];
}
const engines={
  locust:{launch:locustApiLaunch,binary:process.env.MINIPERF_LOCUST_PATH,emit:locustApiExport,
    args:['-f','locustfile.py','--headless','--only-summary','--json']},
  k6:{launch:k6ApiLaunch,binary:process.env.MINIPERF_NATIVE_K6_BINARY??process.env.MINIPERF_K6_PATH,emit:k6ApiExport,
    args:['run','--quiet','--address','','--no-usage-report','--out','json=points.json','main.js']},
};

async function run(t,engine,values,options={}){
  const token=randomBytes(32).toString('hex');
  const stop=new AbortController();
  const host=await startControlHost(values,{token,reply:options.drain?(frame,reply)=>{
    if(frame.kind==='acknowledgement')stop.abort();
    return reply;
  }:options.reply});
  t.after(()=>host.close());
  const calls=[];
  const server=createServer((req,res)=>{
    calls.push([req.method,req.url,req.headers.authorization,req.headers['x-shop']]);
    if(options.echo)res.setHeader('Set-Cookie','session=private-cookie; Path=/');
    res.writeHead(202,{'Content-Type':'text/plain'}).end(options.echo?'private-cookie':'pending');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const plan=apiNativePlan(JSON.stringify({version:1,execution:[{executor:'http',scenario:'shop',
    concurrency:options.users??1,iterations:options.iterations??1}],headers:{'x-shop':'books'},
    scenarios:{shop:{steps:(options.yaml??checkout)(base)}}}));
  if(options.shard)plan.shard=options.shard;
  const {binary,args,emit}=engines[engine];
  const files=emit(plan,3000);
  assert.deepEqual(files,emit(plan,3000));
  assert.ok(!JSON.stringify(files).includes(question));
  const cwd=await mkdtemp(join(tmpdir(),'control-script-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  for(const [name,source] of Object.entries(files))await writeFile(join(cwd,name),source);
  const env={PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd,MINIPERF_RUNTIME_PORT:new URL(host.origin).port,
    MINIPERF_RUNTIME_TOKEN:options.denied?'z'.repeat(43):token,MINIPERF_RUNTIME_PROTOCOL:options.protocol??'3'};
  const exec=async (argv,extra)=>{
    const task=promisify(execFile)(binary,argv,{cwd,signal:t.signal,env:{...env,...extra},timeout:15000});
    stop.signal.addEventListener('abort',()=>task.child.kill('SIGTERM'),{once:true});
    return task.then(output=>({...output,code:0}),error=>error);
  };
  let result;
  const samples=[];
  if(options.launch){
    const {users,iterations}=plan;
    const bound=apiNativeBounds(plan);
    const requests=bound.requests*users*iterations;
    const counts=await engines[engine].launch({cwd,signal:t.signal,stopping:stop.signal,requestIds:apiNativeLabels(plan),
      variable:{min:users*iterations,max:requests,attempts:new Map(options.attempts)},
      summary:{users,iterations,requests,runtimeCalls:bound.runtimeCalls*users*iterations},
      sample:row=>samples.push(row.label),
      async run(_command,argv,{grant,env}){
        assert.equal(grant,true);
        result=await exec(argv,env);
        return result.code;
      }});
    assert.deepEqual(counts,{requests:calls.length,failed:0});
  }else result=await exec(args);
  if(options.drain)assert.ok(stop.signal.aborted);
  else assert.ok(Number.isInteger(result.code),'expected a native exit code');
  assert.ok(![token,env.MINIPERF_RUNTIME_TOKEN].some(value=>(result.stdout+result.stderr+JSON.stringify(files)).includes(value)));
  assert.ok(calls.every(([, ,auth,shop])=>auth===undefined&&shop==='books'));
  return {samples,calls:calls.map(([method,path])=>method+' '+path),frames:host.requests,...result,cwd};
}

for(const [engine,{binary}] of Object.entries(engines)){
  const native={skip:!binary&&'Requires native '+engine,timeout:45000};
  test(engine+' rejects unsafe refresh fields in direct exports',()=>{
    const base='http://127.0.0.1:8080';
    const plan=apiNativePlan(JSON.stringify({version:1,execution:[{executor:'http',scenario:'shop'}],scenarios:{shop:{steps:[
      checkout(base)[0],{waitFor:{ai:question,timeout:'1s',maxAttempts:1,refresh:{url:base+'/check'}}},
    ]}}}));
    for(const override of [{method:'POST'},{headers:{Authorization:'private'}},{url:'http://user:private@example.test/'}]){
      const copy=structuredClone(plan);
      Object.assign(copy.control[1].refresh,override);
      assert.throws(()=>engines[engine].emit(copy,3000),error=>!error.message.includes('private'));
    }
  });

  test(engine+' sends only the selected branch and excludes runtime calls from application measurements',native,async t=>{
    const {calls,frames,code,stderr,cwd,stdout}=await run(t,engine,[false]);
    assert.equal(code,0,stderr);
    assert.deepEqual(calls,['POST /order','GET /pending']);
    assert.deepEqual(frames.map(f=>f.kind),['handshake','visit-start','observation','acknowledgement','terminal']);
    assert.deepEqual(frames[2].evidence,{status:202,body:'pending'});
    assert.deepEqual(frames.at(-1).skippedSlots,['then']);
    if(engine==='locust'){
      assert.deepEqual(JSON.parse(stdout).map(s=>[s.name,s.num_requests,s.num_failures]).sort(),[['order',1,0],['pending',1,0]]);
      return;
    }
    const rows=[],reader=new K6Results();
    for(const line of (await readFile(join(cwd,'points.json'),'utf8')).trim().split('\n'))reader.json(JSON.parse(line),line.length);
    await reader.flush(async row=>{rows.push(row.label);},true);
    assert.deepEqual(rows,['order','pending']);
  });

  test(engine+' launch reconciles mutually exclusive paths across sharded users',native,async t=>{
    const {frames,samples}=await run(t,engine,[true,false,false,true],
      {launch:true,users:2,iterations:2,shard:{index:1,count:3}});
    assert.deepEqual(samples.sort(),['order','order','order','order','pending','pending','receipt','receipt']);
    assert.deepEqual(frames.filter(f=>f.kind==='visit-start').map(f=>[f.user,f.iteration]).sort(),[[2,1],[2,2],[5,1],[5,2]]);
  });

  test(engine+' denies wrong scope and protocol before the application request',native,async t=>{
    for(const options of [{denied:true},{protocol:'2'}]){
      const {code,calls}=await run(t,engine,[false],options);
      assert.notEqual(code,0);
      assert.deepEqual(calls,[]);
    }
  });

  test(engine+' rejects malformed decisions and missing receipts before the selected effect',native,async t=>{
    for(const reply of [
      (f,r)=>f.kind==='observation'?{...r,value:'false'}:r,
      (f,r)=>f.kind==='observation'?{...r,observationId:'stale'}:r,
      (f,r)=>f.kind==='observation'?{...r,action:'unexpected'}:r,
      (f,r)=>f.kind==='acknowledgement'?{}:r,
    ]){
      const {code,calls}=await run(t,engine,[false],{reply});
      assert.notEqual(code,0);
      assert.deepEqual(calls,['POST /order']);
    }
  });

  test(engine+' stops on a lost terminal receipt before any later request',native,async t=>{
    const yaml=base=>[...checkout(base),{request:{url:base+'/never',status:202}}];
    const {calls,code}=await run(t,engine,[false],{yaml,reply:(f,r)=>f.kind==='terminal'?{}:r});
    assert.notEqual(code,0);
    assert.deepEqual(calls,['POST /order','GET /pending']);
  });

  test(engine+' withholds an echoed session cookie from the control host',native,async t=>{
    const {frames,code,calls,stdout,stderr}=await run(t,engine,[true],{echo:true});
    assert.notEqual(code,0);
    assert.deepEqual(calls,['POST /order']);
    assert.ok(!frames.some(f=>f.kind==='observation'));
    assert.ok(!(stdout+stderr).includes('private-cookie'));
  });

  test(engine+' sends each authored refresh once and keeps nested visits distinct',native,async t=>{
    const yaml=base=>{
      const get=id=>({id,request:{url:base+'/'+id,status:202}});
      return [
        {id:'order',request:{method:'POST',url:base+'/order',status:202}},
        {id:'page',repeat:2,until:{ai:'Finished?'},timeout:'4s',interval:'2ms',refresh:{url:base+'/status'},
          steps:[get('details'),{id:'state',switch:{ai:'Which state?'},cases:{open:[get('pending')],done:[get('receipt')]}}]},
        get('end'),
      ];
    };
    const {calls,frames,samples}=await run(t,engine,['open',false,'done',true],
      {yaml,launch:true,attempts:[['page',2],['details',2]]});
    assert.deepEqual(calls,['POST /order','GET /details','GET /pending','GET /status','GET /details','GET /receipt','GET /status','GET /end']);
    assert.deepEqual(samples,['order','details','pending','page','details','receipt','page','end']);
    assert.deepEqual(frames.filter(f=>f.kind==='visit-start').map(f=>f.loop),[[],[1],[2]]);
    assert.deepEqual(frames.filter(f=>f.kind==='observation').map(f=>f.attempt),[1,1,1,2]);
    assert.deepEqual(frames.filter(f=>f.kind==='terminal').map(f=>[f.skippedSlots,f.bodyCount]),
      [[['cases.done'],0],[['cases.open'],0],[[],2]]);
  });

  test(engine+' preserves a saved false, skips a zero-pass while and waits to its last observation',native,async t=>{
    const yaml=base=>{
      const get=id=>({id,request:{url:base+'/'+id,status:202}});
      const bounds={maxAttempts:2,timeout:'4s',interval:'2ms',refresh:{url:base+'/check'}};
      return [
        get('initial'),{decide:{ai:'Confirmed?'},save:'confirmed'},
        {if:'${confirmed}',then:[get('never')],else:[get('again')]},
        {if:'${confirmed}',then:[get('unreachable')]},
        get('scan'),{id:'more',while:{ai:'More?'},...bounds,steps:[get('skip')]},
        get('poll'),{id:'ready',waitFor:{ai:'Ready?',...bounds}},
      ];
    };
    const {calls,frames,samples}=await run(t,engine,[false,false,false,true],
      {yaml,launch:true,attempts:[['ready',2]]});
    assert.deepEqual(calls,['GET /initial','GET /again','GET /scan','GET /check','GET /poll','GET /check','GET /check']);
    assert.deepEqual(samples,['initial','again','scan','more','poll','ready','ready']);
    assert.deepEqual(frames.filter(f=>f.kind==='terminal').map(f=>f.skippedSlots),[[],['steps'],[]]);
  });

  test(engine+' exhausts a true last while after the body with no hidden observation',native,async t=>{
    for (const [bodyStatus,exhausted] of [[200,undefined],[202,true]]) {
      const yaml=base=>[
        {request:{url:base+'/start',status:202}},
        {while:{ai:'More?'},maxAttempts:1,timeout:'4s',refresh:{url:base+'/check'},
          steps:[{request:{method:'POST',url:base+'/body',status:bodyStatus}}]},
        {request:{url:base+'/never',status:202}},
      ];
      const {calls,frames,code}=await run(t,engine,[true],{yaml});
      assert.notEqual(code,0);
      assert.deepEqual(calls,['GET /start','GET /check','POST /body']);
      assert.equal(frames.at(-1).outcome,'operational_failure');
      assert.equal(frames.at(-1).bodyCount,1);
      assert.equal(frames.at(-1).exhausted,exhausted);
    }
  });

  test(engine+' times out before a second refresh or the next effect',native,async t=>{
    const yaml=base=>[
      {request:{url:base+'/start',status:202}},
      {waitFor:{ai:'Ready?',timeout:'400ms',maxAttempts:2,interval:'2s',refresh:{method:'HEAD',url:base+'/check'}}},
      {request:{url:base+'/never',status:202}},
    ];
    const {calls,frames,code}=await run(t,engine,[false,true],{yaml});
    assert.notEqual(code,0);
    assert.deepEqual(calls,['GET /start','HEAD /check']);
    assert.equal(frames.filter(f=>f.kind==='acknowledgement').length,1);
    assert.equal(frames.at(-1).outcome,'operational_failure');
  });

  test(engine+' compares a saved label twice without another decision',native,async t=>{
    const yaml=base=>{
      const get=id=>({id,request:{url:base+'/'+id,status:202}});
      return [
        get('initial'),{decide:{ai:'Current state?',choices:['ready','pending']},save:'state'},
        {if:'${state} == "ready"',then:[get('never')],else:[get('again')]},
        {if:{actual:'${state}',equals:'pending'},then:[get('pending')]},
      ];
    };
    const {calls,frames,code,stderr}=await run(t,engine,['pending'],{yaml});
    assert.equal(code,0,stderr);
    assert.deepEqual(calls,['GET /initial','GET /again','GET /pending']);
    assert.equal(frames.filter(f=>f.kind==='observation').length,1);
  });

  test(engine+' drains mid-wait without repeating the mutation or losing completed samples',native,async t=>{
    const yaml=base=>[
      {id:'order',request:{method:'POST',url:base+'/order',status:202}},
      {id:'check',waitFor:{ai:'Ready?',timeout:'10s',maxAttempts:2,interval:'5s',refresh:{url:base+'/check'}}},
      {request:{url:base+'/never',status:202}},
    ];
    const {calls,samples}=await run(t,engine,[false,true],{yaml,launch:true,drain:true,attempts:[['check',2]]});
    assert.deepEqual(calls,['POST /order','GET /check']);
    assert.deepEqual(samples,['order','check']);
  });
}
