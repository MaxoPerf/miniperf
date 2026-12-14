import {externalReport} from '../dist/journey/local-report.js';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

const engines={
  k6:process.env.MINIPERF_K6_PATH,
  jmeter:process.env.MINIPERF_JMETER_PATH,
  locust:process.env.MINIPERF_LOCUST_PATH,
  gatling:process.env.MINIPERF_GATLING_PROJECT||
    (process.env.MINIPERF_GATLING_PATH&&process.env.MINIPERF_GATLING_MAVEN_REPOSITORY)
};
const instruction='Is this edition available?';
const model='local-book-check';
const privateData=/private-header|private-model-key|private-cloud-token/;

// Observe actual process launches without replacing spawn or recording any
// native arguments or credentials. A fallback to the JS runner must fail.
const observe=`
  import {subscribe} from 'node:diagnostics_channel';
  import {appendFileSync} from 'node:fs';
  subscribe('child_process',({process:child})=>child.once('spawn',()=>{
    for(const [name,entry] of Object.entries({
      k6:'main.js',jmeter:'main.jmx',locust:'locustfile.py',gatling:'io.gatling.app.Gatling'
    }))if(child.spawnargs.includes(entry))appendFileSync('launches.txt',name+'\\n');
  }));
`;

async function fixture(t,driver){
  const cwd=await mkdtemp(join(tmpdir(),'mp-driver-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const traffic=[],evaluations=[];
  async function listen(handler){
    const server=createServer(handler);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    return 'http://127.0.0.1:'+server.address().port;
  }
  const app=await listen((req,res)=>{
    traffic.push({url:req.url,method:req.method,headers:req.headers});
    res.writeHead(200,{'content-type':'application/json','x-internal':'private-header'});
    setTimeout(()=>res.end('{"state":"available"}'),40);
  });
  const provider=await listen(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    evaluations.push({url:req.url,method:req.method,headers:req.headers,raw});
    try{
      const {evidence}=JSON.parse(JSON.parse(raw).messages[1].content);
      const decision={schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:'pass'};
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
        choices:[{message:{content:JSON.stringify({decision})},finish_reason:'stop'}]
      }));
    }catch{res.writeHead(400).end();}
  });
  await writeFile(join(cwd,'miniperf.yaml'),stringify({
    version:1,execution:[{executor:'http',driver,scenario:'books',concurrency:1,iterations:1}],
    scenarios:{books:{steps:[
      {id:'lookup',request:{method:'GET',url:app+'/books',status:200,followRedirects:false}},
      {id:'stock',ai:{mode:'runtime',action:'assert',instruction}}
    ]}}
  }));
  const env={PATH:process.env.PATH,JAVA_HOME:process.env.JAVA_HOME,TMPDIR:cwd,HOME:cwd,
    OPENAI_API_KEY:'private-model-key',MAXOPERF_TOKEN:'private-cloud-token'};
  for(const key of ['K6_PATH','JMETER_PATH','LOCUST_PATH','GATLING_PROJECT','GATLING_PATH',
    'GATLING_MAVEN_REPOSITORY','GATLING_JAVA_HOME']){
    const name='MINIPERF_'+key;
    if(process.env[name])env[name]=process.env[name];
  }
  async function cli(args,extra={}){
    const {stdout,stderr}=await promisify(execFile)(process.execPath,[
      '--import','data:text/javascript,'+encodeURIComponent(observe),
      resolve('dist/cli.js'),...args,'--json'
    ],{cwd,env:{...env,...extra},signal:t.signal,timeout:85000});
    assert.doesNotMatch(stdout+stderr,privateData);
    return JSON.parse(stdout);
  }
  const run=['run','--output','out','--runtime-provider','local','--runtime-endpoint',provider+'/v1','--runtime-model',model];
  const idle=async()=>{
    assert.deepEqual({traffic,evaluations},{traffic:[],evaluations:[]});
    assert.ok(!(await readdir(cwd)).includes('launches.txt'));
  };
  return {cwd,traffic,evaluations,cli,run,idle};
}

test('native HTTP journey rejects missing approval and mismatched managed driver before traffic',
  {skip:process.platform!=='linux',timeout:45000},async t=>{
    const {cwd,cli,run,idle}=await fixture(t,'k6');
    await cli(['compile']);
    await assert.rejects(cli(run),error=>error.code===1&&/allow-generated/i.test(error.stderr));
    const manifest=join(cwd,'manifest.json');
    await writeFile(manifest,JSON.stringify({version:1,scenarios:[{
      executor:'http',executionIndex:0,scenarioRef:'books',scenarioId:'scn-0000000001',artifactStem:'00-scn-0000000001'
    }]}));
    const managed={
      MAXOPERF_RUN_ID:'run',MAXOPERF_RUNNER_ID:'worker',MAXOPERF_SCENARIO_MANIFEST:manifest,
      MAXOPERF_RUNTIME_AI_HANDSHAKE:'a'.repeat(64),MAXOPERF_RUNTIME_AI_SOCKET:join(cwd,'broker.sock')
    };
    for(const engine of [undefined,'jmeter']){
      await assert.rejects(cli(['run','--frozen','--output','managed-'+(engine??'absent')],{...managed,MAXOPERF_NATIVE_API_ENGINE:engine}),
        error=>error.code===1&&/native|driver|engine|broker/i.test(error.stderr));
    }
    await idle();
  });

for(const [driver,available] of Object.entries(engines)){
  test(driver+' survives frozen journey inspection and records one native request and one runtime receipt',
    {skip:process.platform!=='linux'||!available,timeout:120000},async t=>{
      const {cwd,cli,run,idle,traffic,evaluations}=await fixture(t,driver);
      assert.equal((await cli(['compile'])).steps,2);
      const {revision}=await cli(['project','pack']);
      assert.match(revision,/^[a-f0-9]{64}$/);
      await cli(['project','pack','--output','bundle.json','--revision',revision]);
      const inspection=await cli(['project','inspect','bundle.json','--frozen','--revision',revision]);
      assert.equal(inspection.revision,revision);
      assert.equal(inspection.plan.executions.length,1);
      const [execution]=inspection.plan.executions;
      assert.equal(execution.executor,'http');
      assert.equal(execution.driver,driver);
      assert.equal(execution.runtime,true);
      assert.equal(execution.browser,false);
      assert.equal(execution.decisions.peakDemand,1);
      assert.equal(execution.runtimeSteps.length,1);
      const [step]=execution.runtimeSteps;
      assert.match(step.stepId,/^mp-api-[a-f0-9]{64}$/);
      assert.equal(step.path,'steps[1]');
      assert.ok(!JSON.stringify(inspection).includes(instruction));
      await idle();

      const report=await cli([...run,'--allow-generated']);
      assert.equal(report.completed,1);
      assert.equal(report.failed,0);
      assert.equal(await readFile(join(cwd,'launches.txt'),'utf8'),driver+'\n');
      assert.deepEqual(traffic.map(r=>[r.method,r.url]),[['GET','/books']]);
      assert.deepEqual(evaluations.map(r=>[r.method,r.url]),[['POST','/v1/chat/completions']]);
      assert.doesNotMatch(JSON.stringify([traffic,evaluations]),privateData);
      assert.doesNotMatch(JSON.stringify(traffic),/authorization|x-miniperf-attempt/i);
      const body=JSON.parse(evaluations[0].raw);
      assert.equal(body.model,model);
      const payload=JSON.parse(body.messages[1].content);
      assert.equal(payload.instruction,instruction);
      assert.deepEqual(payload.evidence.response,{status:200,body:'{"state":"available"}'});

      const out=join(cwd,'out');
      const upload=await externalReport(out);
      assert.equal(upload.schemaVersion,3);
      assert.equal(upload.executor,driver);
      assert.equal(upload.request.passed,1);
      assert.equal(upload.transaction.count,0);
      const rows=async file=>(await readFile(join(out,file),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
      const kpis=await rows('maxoperf-kpis.ldjson');
      const requests=kpis.filter(row=>row.sample_kind==='request'&&row.outcome==='all'&&row.label!=='COMBINED');
      assert.equal(requests.length,1);
      const [request]=requests;
      assert.ok(!kpis.some(row=>row.sample_kind==='transaction'));
      assert.equal(request.scenario_id,'books');
      assert.equal(request.scenario_ref,'books');
      assert.equal(request.label,'books');
      assert.equal(request.executor,driver);
      assert.equal(request.step_label,'lookup');
      assert.equal(request.count,1);
      assert.equal(request.fail,0);
      assert.ok(request.sum_rt_ms>0);
      const logs=(await readdir(out)).filter(name=>name.endsWith('.ai.ldjson'));
      assert.equal(logs.length,1);
      const receipts=await rows(logs[0]);
      assert.equal(receipts.length,1);
      const [receipt]=receipts;
      assert.equal(receipt.stepId,step.stepId);
      assert.equal(receipt.scenario,'books');
      assert.equal(receipt.outcome,'passed');
      assert.equal(receipt.decisions,1);
      assert.equal(receipt.userId,1);
      assert.equal(receipt.iteration,1);
      assert.equal(receipt.browser,'http');
      const saved=JSON.stringify({kpis,receipts});
      assert.ok(!saved.includes(instruction));
      assert.doesNotMatch(saved,privateData);
    });
}
