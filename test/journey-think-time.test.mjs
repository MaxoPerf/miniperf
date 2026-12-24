// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {executeProject} from '../dist/journey/engine.js';
import {readProject} from '../dist/journey/project.js';
import {nativeProjection} from '../dist/journey/native-projection.js';
import {compileSteps} from '../dist/journey/compile.js';
import {runtimeNode} from '../dist/journey/runtime-step.js';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {validate,inferVersion} from '../dist/schemas/index.js';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'journey-think-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'test.yaml');
  return {root,file,write:async doc=>{await writeFile(file,stringify(doc,{aliasDuplicateObjects:false}));return file;}};
}
const doc=(scenario,steps,execution={})=>({version:1,execution:[{executor:'http',scenario:'books',...execution}],
  scenarios:{books:{...scenario,steps}}});

test('the built-in HTTP journey waits after a passed request and keeps the wait out of its samples',async t=>{
  const {root,write}=await fixture(t);
  const seen=[];
  const server=createServer((req,res)=>{seen.push([req.url,performance.now()]);res.statusCode=req.url==='/no'?500:200;res.end('ok');});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const url='http://127.0.0.1:'+server.address().port;
  async function run(scenario,steps,name){
    seen.length=0;
    const samples=[];
    const start=performance.now();
    await executeProject(readProject(await write(doc(scenario,steps))),
      {directory:join(root,name),signal:t.signal,sample:s=>samples.push(s)}).catch(()=>{});
    return {samples,elapsed:performance.now()-start};
  }
  // The scenario value is the default, the request replaces it, zero turns it off.
  const passed=await run({'think-time':'400ms'},[
    {request:{url:url+'/a'}},
    {request:{url:url+'/b',thinkTime:0}},
    {request:{url:url+'/c','think-time':'300ms'}},
  ],'passed');
  assert.deepEqual(seen.map(row=>row[0]),['/a','/b','/c']);
  assert.ok(seen[1][1]-seen[0][1]>380,'default gap '+(seen[1][1]-seen[0][1]));
  assert.ok(seen[2][1]-seen[1][1]<300,'zero gap '+(seen[2][1]-seen[1][1]));
  assert.ok(passed.elapsed>680,'last request waits too '+passed.elapsed);
  assert.equal(passed.samples.filter(s=>s.outcome!=='passed').length,0);
  // A transaction spans its waits, like the iteration it covers.
  for(const sample of passed.samples.filter(s=>s.sampleKind!=='transaction'))
    assert.ok(sample.elapsedMs<300,sample.sampleKind+' '+sample.elapsedMs);
  const failed=await run({thinkTime:'20s'},[{request:{url:url+'/no'}}],'failed');
  assert.ok(failed.elapsed<10000,'a failed request does not wait');
});

test('invalid journey think time fails at load, for request and scenario',async t=>{
  const {write}=await fixture(t);
  const request={url:'https://shop.example/'};
  for(const [scenario,step] of [[{'think-time':'soon'},{}],[{},{thinkTime:'${pause}'}],[{thinkTime:'1s','think-time':'1s'},{}]]){
    const file=await write(doc(scenario,[{request:{...request,...step}}]));
    assert.throws(()=>readProject(file),/think/i);
  }
});

test('journey think time is carried to native drivers and accepted by the project schema',async t=>{
  const {file,write}=await fixture(t);
  const request={url:'https://example.invalid/books',status:200,followRedirects:false};
  for(const [scenario,own,expected] of [[{'think-time':'1s'},{},1000],[{thinkTime:2},{'think-time':'500ms'},500]]){
    const project=doc(scenario,[{request:{...request,...own}},{mode:'runtime',ai:'Is the book in stock?'}],
      {driver:'k6',concurrency:1,iterations:1});
    await write(project);
    const bundle=readProject(file);
    const [plan]=bundle.plans;
    plan.runtimeNodes=new Map();
    plan.steps=await compileSteps(plan.steps,{file,scenario:plan.name,frozen:false,preview:true,signal:t.signal,
      onRuntimeStep:(step,path,mode)=>plan.runtimeNodes.set(step,runtimeNode(plan.name,path,mode,plan.executor))});
    assert.equal(apiNativePlan(nativeProjection(bundle)).steps[0].thinkTimeMs,expected);
    assert.equal(inferVersion('journey-project',project),'1.20.0');
    assert.deepEqual(validate('journey-project','1.20.0',project),[]);
  }
  for(const value of [{scenarios:{books:{'think-time':true,steps:[]}}},{scenarios:{books:{steps:[{request:{...request,thinkTime:{}}}]}}}])
    assert.notDeepEqual(validate('journey-project','1.20.0',{version:1,...value}),[]);
});

test('request.cookieTransfer needs the 1.20.0 schema in both spellings', () => {
  for(const key of ['cookieTransfer','cookie-transfer']){
    const project={version:1,scenarios:{books:{browser:'chrome',steps:[{request:{url:'http://127.0.0.1/a',cookies:true,[key]:'to-browser'}}]}}};
    assert.equal(inferVersion('journey-project',project),'1.20.0');
    assert.deepEqual(validate('journey-project','1.20.0',project),[]);
    project.scenarios.books.steps[0].request[key]='sideways';
    assert.notDeepEqual(validate('journey-project','1.20.0',project),[]);
  }
});
