// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {promisify} from 'node:util';
import {gatlingApiExport} from '../dist/executors/load/gatling-api-export.js';
import {gatlingRepo,serve,skipGatling} from './api-intent-fixture.mjs';

const request={id:'submit',method:'POST',url:'https://shop.example/orders',status:201,assertions:[],authorize:true};
const plan={scenario:'Orders',users:1,iterations:1,steps:[request]};

test('Gatling cannot change or repeat a request after authorization',()=>{
  for(const extra of [{query:{key:'order'}},{data:{key:'orders.id'}},{body:'payload'},
    {retry:{attempts:2,statuses:[502],delayMs:5}},{when:{var:'value',equals:'1'}}])
    assert.throws(()=>gatlingApiExport({...plan,steps:[{...request,...extra}]},5000),/authorization/);
});

test('Gatling consumes only the exact attempt and never retries a dropped application request',
  {skip:skipGatling,timeout:180000},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'gatling-authorization-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const token=randomBytes(32).toString('base64url');
  const grants=[],targets=[];
  const authorized='{"outcome":"authorized"}';
  let reply;
  const {base}=await serve(t,(req,res,body)=>{
    if(req.url!=='/v2/authorize'){
      targets.push([req.method,req.url,req.headers.authorization]);
      if(targets.length===2)return req.socket.destroy();
      return res.writeHead(201).end();
    }
    const attempt=req.headers['x-miniperf-attempt'];
    grants.push({frame:JSON.parse(body),attempt,valid:req.method==='POST'&&
      req.headers.authorization==='Bearer '+token&&req.headers['content-type']==='application/json'});
    res.setHeader('X-MiniPerf-Attempt',attempt);
    reply(res,attempt);
  });
  const url=base+'/orders/%2F42';
  const files=gatlingApiExport({...plan,iterations:2,steps:[{...request,url}]},5000);
  for(const [name,text] of Object.entries(files))await writeFile(join(cwd,name),text);
  const jars=(await readdir(gatlingRepo,{recursive:true})).filter(name=>name.endsWith('.jar'))
    .map(name=>join(gatlingRepo,name)).join(delimiter);
  const home=process.env.MINIPERF_GATLING_JAVA_HOME||process.env.JAVA_HOME;
  const run=(cmd,args,extra={})=>promisify(execFile)(home?join(home,'bin',cmd):cmd,args,
    {cwd,signal:t.signal,timeout:45000,env:{PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd,...extra}});
  await run('javac',['--release','11','-proc:none','-cp',jars,'MiniPerfSimulation.java','MiniPerfRuntime.java']);
  const cases={
    stale:res=>res.writeHead(200,{'X-MiniPerf-Attempt':'0'.repeat(32)}).end(authorized),
    duplicate:(res,id)=>res.writeHead(200,{'X-MiniPerf-Attempt':[id,id]}).end(authorized),
    redirect:res=>res.writeHead(307,{Location:'/redirected'}).end(authorized),
    malformed:res=>res.end('{"outcome":"denied","outcome":"authorized"}'),
    wider:res=>res.end('{"outcome":"authorized","extra":true}'),
    dropped:res=>res.end(authorized),
  };
  for(const [name,respond] of Object.entries(cases)){
    reply=respond;
    grants.length=targets.length=0;
    const result=await run('java',['-XX:ActiveProcessorCount=2','-Djava.io.tmpdir='+cwd,'-Dgatling.data.enableAnalytics=false',
      '-Dlogback.configurationFile=logback.xml','--add-opens=java.base/java.lang=ALL-UNNAMED',
      '-cp',cwd+delimiter+jars,'io.gatling.app.Gatling','-s','MiniPerfSimulation','-nr','-rf',join(cwd,name)],
      {MINIPERF_RUNTIME_PORT:new URL(base).port,MINIPERF_RUNTIME_TOKEN:token,MINIPERF_RUNTIME_PROTOCOL:'2'})
      .then(out=>({...out,code:0}),err=>err);
    assert.ok(Number.isInteger(result.code)&&result.code!==0,name);
    assert.ok(!(result.stdout+result.stderr+JSON.stringify(files)).includes(token));
    const dropped=name==='dropped';
    assert.deepEqual(targets,dropped?Array(2).fill(['POST','/orders/%2F42',undefined]):[],name);
    assert.equal(grants.length,dropped?2:1,name);
    assert.equal(new Set(grants.map(row=>row.attempt)).size,grants.length);
    for(const [iteration,{valid,attempt,frame}] of grants.entries()){
      assert.equal(valid,true);
      assert.match(attempt,/^[a-f0-9]{32}$/);
      assert.deepEqual(frame,{scenario:'Orders',stepId:'submit',vu:1,iteration,method:'POST',url,status:201,followRedirects:false});
    }
  }
});

test('Gatling authorizes only the selected runtime request inside a control branch',
  {skip:skipGatling,timeout:180000},async t=>{
  const {project}=await import('./api-intent-fixture.mjs');
  const {runNativeApi}=await import('../dist/journey/api-native-run.js');
  const {base,log}=await serve(t,(_,res)=>res.writeHead(200).end('ok'));
  const source=project(`      - request: {url: 'BASE/state', status: 200}
      - if: {ai: Is it ready?}
        then:
          - id: yes
            ai: {action: request, mode: runtime, instruction: GET BASE/yes and expect 200}
        else:
          - id: no
            ai: {action: request, mode: runtime, instruction: GET BASE/no and expect 200}
`,base);
  for(const [selected,deny] of [[true,false],[false,false],[true,true]]){
    const calls=[];
    const result=await runNativeApi(source,'gatling',{signal:t.signal,allowGenerated:true,runtime:{allowRuntime:true,maxCalls:2,provider:{
      async decideControl(_,{observationId}){return {kind:'decision',schemaVersion:3,observationId,value:selected};},
      async decideRequest(_,evidence){calls.push(evidence.request.url);return {schemaVersion:2,observationId:evidence.observationId,
        kind:'request',...evidence.request,...(deny?{method:'POST'}:{})};}
    }}}).then(value=>value.ok,()=>false);
    assert.equal(result,!deny);
    assert.deepEqual(calls,[base+(selected?'/yes':'/no')]);
  }
  assert.deepEqual(log.map(r=>r[1]),['/state','/yes','/state','/no','/state']);
});
