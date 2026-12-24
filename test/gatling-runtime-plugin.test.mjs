// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {copyFile,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {promisify} from 'node:util';
import {parseGatlingBinary} from '../dist/executors/classic/gatling-log.js';
import {gatlingRuntimePlugin} from '../dist/executors/load/gatling-runtime-plugin.js';

const project=process.env.MINIPERF_GATLING_PROJECT;
const runFile=promisify(execFile);

test('Gatling runtime export is deterministic with distinct IDs and bounded timeout',()=>{
  const ids=['a','b.c','_check-4'];
  assert.equal(gatlingRuntimePlugin(ids,120000),gatlingRuntimePlugin(ids,120000));
  for(const bad of [[],Array(1),[1],[''],['a','a'],['a"'],['a\nb'],['*'],['x'.repeat(129)]]){
    assert.throws(()=>gatlingRuntimePlugin(bad,1));
  }
  for(const ms of [0,-1,Infinity,NaN,1.5,120001,'1'])assert.throws(()=>gatlingRuntimePlugin(ids,ms));
});

async function listen(t,handler){
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return String(server.address().port);
}

test('native Gatling binds evidence to the current user, excludes bridge KPIs and stops on failed decisions',
  {skip:!project && 'Requires the offline Gatling 3.13 bundle',timeout:150000},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'gatling-runtime-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const token=randomBytes(32).toString('base64url');
  const decisions=[],visits=[];
  const target=await listen(t,(req,res)=>{
    visits.push([req.url,req.headers.authorization]);
    res.writeHead(201,{'Content-Type':req.url==='/html'?'text/html':'text/plain; charset=utf-8','Set-Cookie':'session=test-only; HttpOnly','X-Api-Key':'response-key'});
    if(req.url==='/header')return res.end('{"text":"response\\u002dkey"}');
    if(req.url==='/cookie')return res.end('test-only');
    if(req.url==='/auth')return res.end('request-key');
    if(req.url==='/large')return res.end('é'.repeat(16385));
    res.end('book 🦉');
  });
  const port=await listen(t,async(req,res)=>{
    const parts=[];
    for await(const part of req)parts.push(part);
    const data=JSON.parse(Buffer.concat(parts));
    decisions.push({path:req.url,data,method:req.method,authorized:req.headers.authorization==='Bearer '+token,cookie:req.headers.cookie});
    if(data.stepId==='timeout')return res.write('{');
    if(data.stepId==='denied')return res.writeHead(403).end('private detail');
    if(data.stepId==='duplicate')return res.end('{"outcome":"fail","outcome":"pass"}');
    if(data.stepId==='oversized')return res.end(' '.repeat(8192)+'{"outcome":"pass"}');
    res.end(JSON.stringify({outcome:data.stepId==='fail'?'fail':'pass'}));
  });
  const runtime=gatlingRuntimePlugin(['read.book','fail','denied','duplicate','timeout','oversized','header','auth','cookie','html','large'],1500);
  await writeFile(join(cwd,'MiniPerfRuntime.java'),runtime);
  await writeFile(join(cwd,'RuntimeSimulation.java'),`
import static io.gatling.javaapi.core.CoreDsl.*;
import static io.gatling.javaapi.http.HttpDsl.*;
import io.gatling.javaapi.core.Simulation;

public class RuntimeSimulation extends Simulation {
  {
    String step = System.getenv("STEP");
    int n = step.equals("read.book") ? 2 : 1;
    var check = MiniPerfRuntime.evaluate(step, "i",
        http("Read").get("/"+step).header("Authorization","Bearer request-key"));
    var scn = scenario("Catalog").repeat(n,"i").on(check.exec(http("Next").get("/next")));
    setUp(scn.injectOpen(atOnceUsers(n))).protocols(http.baseUrl("http://127.0.0.1:${target}").disableCaching());
  }
}
`);
  const javaHome=process.env.MINIPERF_GATLING_JAVA_HOME||process.env.JAVA_HOME;
  const java=cmd=>javaHome?join(javaHome,'bin',cmd):cmd;
  const env={PATH:process.env.PATH,HOME:cwd,TMPDIR:cwd,...(javaHome?{JAVA_HOME:javaHome}:{})};
  const options={cwd,env,signal:t.signal,timeout:30000};
  await copyFile(join(project,'pom.xml'),join(cwd,'pom.xml'));
  const repo=process.env.MINIPERF_GATLING_MAVEN_REPOSITORY||join(project,'.m2/repository');
  const maven=process.env.MINIPERF_GATLING_PATH||join(project,'mvnw');
  await runFile(maven,['-o','-q','-B','-f',join(cwd,'pom.xml'),'-Dmaven.repo.local='+repo,
    'dependency:build-classpath','-Dmdep.outputFile=cp'],{...options,cwd:maven.endsWith('mvnw')?project:cwd});
  const cp=cwd+delimiter+(await readFile(join(cwd,'cp'),'utf8')).trim();
  await runFile(java('javac'),['--release','11','-cp',cp,'MiniPerfRuntime.java','RuntimeSimulation.java'],options);
  const run=async(step,extra={})=>{
    visits.length=decisions.length=0;
    const results=join(cwd,step);
    const output=await runFile(java('java'),['-Dgatling.data.enableAnalytics=false','-XX:ActiveProcessorCount=2','--add-opens=java.base/java.lang=ALL-UNNAMED',
      '-cp',cp,'io.gatling.app.Gatling','-s','RuntimeSimulation','-nr','-rf',results],
      {...options,timeout:15000,env:{...env,STEP:step,MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token,...extra}})
      .then(out=>({...out,code:0}),err=>err);
    const text=output.stdout+output.stderr;
    assert.ok(![runtime,text].some(s=>s.includes(token)||s.includes('private detail')));
    assert.equal(typeof output.code,'number',text.slice(-900));
    if(step==='read.book'){
      assert.equal(output.code,0,text.slice(-900));
      const [dir]=await readdir(results);
      const log=await readFile(join(results,dir,'simulation.log'));
      assert.ok(!log.includes(token));
      assert.deepEqual(parseGatlingBinary(log).map(r=>r.label).sort(),[...Array(4).fill('Next'),...Array(4).fill('Read')]);
    }else{
      assert.notEqual(output.code,0,step+' '+text.slice(-900));
      assert.equal(visits.some(([url])=>url==='/next'),false);
      const message=step==='fail'?/MiniPerf runtime assertion failed/:step==='timeout'?/MiniPerf runtime bridge timed out/:/MiniPerf runtime evaluation failed/;
      assert.match(text,message,step+' '+text.slice(-900));
    }
  };
  await run('read.book');
  assert.equal(visits.length,8);
  assert.ok(visits.every(([,auth])=>auth!=='Bearer '+token));
  assert.deepEqual(decisions.map(({data:d})=>[d.vu,d.iteration]).sort(),[[1,0],[1,1],[2,0],[2,1]]);
  for(const {data,path,method,authorized,cookie} of decisions){
    assert.deepEqual({path,method,authorized,cookie},{path:'/evaluate',method:'POST',authorized:true,cookie:undefined});
    assert.deepEqual(data,{stepId:'read.book',vu:data.vu,iteration:data.iteration,scenario:'Catalog',status:201,body:'book 🦉'});
  }
  for(const step of ['fail','denied','timeout','duplicate','oversized']){
    await run(step);
    assert.equal(decisions.length,1,step);
  }
  for(const step of ['header','cookie','auth','html','large']){
    await run(step);
    assert.equal(decisions.length,0,step);
  }
  await run('unknown');
  assert.equal(visits.length,0);
});
