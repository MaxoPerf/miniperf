// tier: integration
import {test} from 'node:test';
import {stringify} from 'yaml';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {copyFile,mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {promisify} from 'node:util';
import {parseGatlingBinary} from '../dist/executors/classic/gatling-log.js';
import {gatlingApiExport} from '../dist/executors/load/gatling-api-export.js';
import {startApiRuntimeBridge} from '../dist/journey/api-runtime-bridge.js';

const project=process.env.MINIPERF_GATLING_PROJECT;
const runFile=promisify(execFile);
const scenario='Catalog "\\u000a" ☕';
const assertions=[
  {id:'check.stock',instruction:'Private stock check'},
  {id:'check.price',instruction:'Private price check'},
];
const plan=(base,checks=assertions)=>({
  scenario,users:2,iterations:2,
  steps:[
    {id:'read',method:'GET',url:base+'/book?id=a%2Fb',status:201,assertions:checks},
    {id:'next',method:'GET',url:base+'/next',status:302,assertions:[]},
  ],
});

test('native export is stable, escapes authored Java and omits the bridge from offline plans',()=>{
  const base='http://127.0.0.1:8000';
  const live=gatlingApiExport(plan(base),5000);
  assert.deepEqual(live,gatlingApiExport(plan(base),5000));
  assert.deepEqual(Object.keys(live).sort(),['MiniPerfRuntime.java','MiniPerfSimulation.java']);
  assert.ok(!JSON.stringify(live).includes('Private stock check'));
  const simulation=live['MiniPerfSimulation.java'];
  assert.ok(!simulation.includes('\\u000a'));
  assert.match(simulation,/MiniPerfRuntime.evaluate/);
  const compiled=gatlingApiExport(plan(base,[]),5000);
  for(const size of [0,1.5,2147483648]) {
    assert.throws(()=>gatlingApiExport({...plan(base),iterations:size},5000),/budget/);
  }
  assert.deepEqual(Object.keys(compiled),['MiniPerfSimulation.java']);
  assert.doesNotMatch(compiled['MiniPerfSimulation.java'],/MiniPerfRuntime|MINIPERF_RUNTIME/);
});

test('Gatling runs exported offline and mixed plans with exact budgets and fails closed',
  {skip:!project&&'Requires the offline Gatling 3.13 bundle',timeout:120000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'gatling-export-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const visits=[],calls=[],receipts=[];
  let mode;
  const server=createServer((req,res)=>{
    visits.push([req.method,req.url,req.headers.authorization]);
    if(req.url==='/next')return res.writeHead(302,{Location:'/forbidden'}).end();
    res.writeHead(mode==='status'||(mode==='recovered'&&visits.length===1)?200:201,{'Content-Type':'application/json','Cache-Control':'public, max-age=600'});
    res.end(JSON.stringify({stock:7,price:10,token:'private-fixture'}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const javaHome=process.env.MINIPERF_GATLING_JAVA_HOME||process.env.JAVA_HOME;
  const java=cmd=>javaHome?join(javaHome,'bin',cmd):cmd;
  const env={PATH:process.env.PATH,HOME:dir,TMPDIR:dir,...(javaHome?{JAVA_HOME:javaHome}:{})};
  const options={cwd:dir,env,signal:t.signal,timeout:30000};
  await copyFile(join(project,'pom.xml'),join(dir,'pom.xml'));
  const repo=process.env.MINIPERF_GATLING_MAVEN_REPOSITORY||join(project,'.m2/repository');
  const maven=process.env.MINIPERF_GATLING_PATH||join(project,'mvnw');
  await runFile(maven,['-o','-q','-B','-f',join(dir,'pom.xml'),'-Dmaven.repo.local='+repo,
    'dependency:build-classpath','-Dmdep.outputFile=cp'],{...options,cwd:maven.endsWith('mvnw')?project:dir});
  const dependencies=(await readFile(join(dir,'cp'),'utf8')).trim();
  async function compile(live){
    const {steps,users,iterations}=plan(base,live?assertions:[]);
    const actions=steps.flatMap(({id,assertions,...request})=>[
      {id,request}, ...assertions.map(check=>({id:check.id,mode:'runtime',ai:check.instruction})),
    ]);
    const yaml=stringify({version:1,execution:[{scenario,concurrency:users,iterations,executor:'http'}],
      scenarios:{[scenario]:{steps:actions}}});
    const {files,summary}=compileNativeApi(yaml,'gatling',5000);
    assert.deepEqual([summary.requests,summary.runtimeCalls],[8,live?8:0]);
    const cwd=join(dir,live?'live':'offline');
    await mkdir(cwd);
    for(const [name,content] of Object.entries(files))await writeFile(join(cwd,name),content);
    await runFile(java('javac'),['--release','11','-cp',dependencies,...Object.keys(files)],{...options,cwd});
    return cwd;
  }
  async function run(cwd,which){
    mode=which;
    visits.length=calls.length=receipts.length=0;
    const bridge=which==='offline'||which==='missing'?undefined:await startApiRuntimeBridge({
      allowRuntime:true,signal:t.signal,maxCalls:8,maxCallsPerUser:4,parallelism:4,
      steps:assertions.map(({id,instruction})=>({scenario,stepId:id,instruction})),
      provider:{async decideApi(instruction,evidence){
        calls.push({instruction,evidence});
        return {schemaVersion:2,kind:'assertion',observationId:evidence.observationId,
          outcome:which==='denied'&&instruction===assertions[1].instruction?'fail':'pass'};
      }},
      onReceipt:r=>receipts.push(r),
    });
    try {
      const results=join(dir,'out-'+which);
      const output=await runFile(java('java'),['-Dgatling.data.enableAnalytics=false','-XX:ActiveProcessorCount=2',
        '--add-opens=java.base/java.lang=ALL-UNNAMED','-cp',cwd+delimiter+dependencies,
        'io.gatling.app.Gatling','-s','MiniPerfSimulation','-nr','-rf',results],
        {...options,cwd,env:{...env,...bridge?.environment}})
        .then(out=>({...out,code:0}),err=>err);
      const text=output.stdout+output.stderr;
      if(bridge)assert.ok(!text.includes(bridge.environment.MINIPERF_RUNTIME_TOKEN));
      assert.equal(typeof output.code,'number',which);
      if(which==='offline'||which==='mixed'){
        assert.equal(output.code,0,text.slice(-1000));
        const [dir]=await readdir(results);
        const log=await readFile(join(results,dir,'simulation.log'));
        const rows=parseGatlingBinary(log);
        assert.deepEqual(rows.map(r=>r.label).sort(),[...Array(4).fill('next'),...Array(4).fill('read')]);
        assert.ok(rows.every(r=>r.passed));
        assert.deepEqual(visits.sort(),[...Array(4).fill(['GET','/book?id=a%2Fb',undefined]),...Array(4).fill(['GET','/next',undefined])]);
      }else{
        assert.notEqual(output.code,0,which+' '+text.slice(-1000));
        if(which!=='recovered')assert.ok(visits.every(([,url])=>url==='/book?id=a%2Fb'));
        if(which==='denied')assert.match(text,/MiniPerf runtime assertion failed/);
      }
    }finally{await bridge?.close();}
  }
  await run(await compile(false),'offline');
  assert.equal(calls.length,0);
  const live=await compile(true);
  await run(live,'mixed');
  assert.equal(calls.length,8);
  assert.ok(calls.every(({evidence:e})=>e.response.status===201&&e.redacted&&!e.response.body.includes('private-fixture')));
  assert.equal(receipts.length,8);
  for(const vu of [1,2])for(const iteration of [0,1]){
    const events=receipts.filter(e=>e.vu===vu&&e.iteration===iteration);
    assert.deepEqual(events.map(e=>e.stepId),['check.stock','check.price']);
    assert.ok(events.every(e=>e.scenario===scenario&&e.outcome==='passed'));
  }
  await run(live,'status');
  assert.deepEqual([visits.length,calls.length],[4,0]);
  await run(live,'recovered');
  assert.deepEqual([visits.length,calls.length],[7,6]);
  await run(live,'denied');
  assert.ok(receipts.some(e=>e.stepId==='check.price'&&e.outcome==='assertion_failed'));
  await run(live,'missing');
  assert.equal(visits.length,0);
});
