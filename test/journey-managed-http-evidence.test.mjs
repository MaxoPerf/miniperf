// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {compileJourney,runJourney,previewJourneyBundle,packJourney,inspectJourneyBundle,inspectFrozenJourneyBundle} from '@maxoperf/miniperf';
import {readEvidence} from '../dist/evidence.js';
import {stableLabelCatalogId,errorSignature} from '../dist/error-identity.js';

const cli=resolve('dist/cli.js');
const exec=promisify(execFile);
const chrome=process.env.MINIPERF_TEST_CHROME;
const hidden=/private-|sensitive-|localhost|127\.0\.0\.1/;

async function fixture(t,executor='journey'){
  const root=await mkdtemp(join(tmpdir(),'journey-evidence-'));
  const traffic=[];
  const server=createServer(async(req,res)=>{
    for await(const _ of req){} // consume any POST before responding
    const path=req.url.split('?')[0];traffic.push([req.method,path]);
    res.setHeader('Set-Cookie','session=private-cookie');
    res.setHeader('X-Private','private-header');
    if(path==='/page'){res.setHeader('Content-Type','text/html');return res.end('<p>private-page</p>');}
    if(path==='/redirect'){res.writeHead(303,{Location:'/private-final'});return res.end('private-redirect');}
    if(path==='/expected'){res.writeHead(401);return res.end('private-expected');}
    if(path==='/retry' && traffic.filter(([,p])=>p===path).length===1){res.writeHead(502);return res.end('private-attempt');}
    if(path==='/empty'){res.writeHead(204);return res.end();}
    if(path==='/text'){res.writeHead(503,{'Content-Type':'text/plain'});return res.end('Service Unavailable');}
    if(path==='/binary'){res.writeHead(500,{'Content-Type':'application/octet-stream'});return res.end('private-binary');}
    res.writeHead(path==='/assert'?200:503,{'Content-Type':'application/json'});
    res.end(JSON.stringify({status:res.statusCode,retryable:true,error:'private-message',access_token:'private-token',
      ignored:'sensitive-query',nested:{body:'private-body'},'private-field':123}));
  });
  t.after(()=>{server.closeAllConnections();server.close();return rm(root,{force:true,recursive:true});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const file=join(root,'shop.yaml'),manifestPath=join(root,'assignment.json');
  const scenarioId='scn-0000000001';
  const assignment={runId:'demo',runnerId:'west',manifestPath,captureErrorBodies:true};
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[
    {scenarioId,scenarioRef:'shop',executionIndex:0,artifactStem:'00-'+scenarioId,executor},
  ]}));
  const project={version:1,execution:[{executor,scenario:'shop'}],scenarios:{shop:{steps:[]}}};
  let index=0;
  async function save(path,request={},before=[]){
    project.scenarios.shop.steps=[...before,{transaction:'checkout',steps:[
      {label:'pay',request:{url:origin+path+'?ref=sensitive-query',...request}},
    ]}];
    await writeFile(file,JSON.stringify(project));
  }
  async function run(options={}){
    const directory=join(root,'run'+index++);
    await assert.rejects(runJourney(file,{frozen:true,directory,assignment,signal:t.signal,...options}),
      /HTTP (assertion failed|[1-5]\d\d)/);
    return inspect(directory);
  }
  return {origin,file,root,save,run,traffic,project,assignment,scenarioId};
}

async function inspect(dir){
  const files=await readdir(dir);
  const bytes=await Promise.all(files.map(f=>readFile(join(dir,f),'utf8')));
  // A local run also saves a summary that names the target and the authored address, never a query value.
  const summary=files.indexOf('run-summary.json');
  if(summary>=0)assert.doesNotMatch(bytes[summary],/private-|sensitive-/);
  assert.doesNotMatch(bytes.filter((_,i)=>i!==summary).join('\n'),hidden);
  const evidence=files.find(f=>f.startsWith('maxoperf-error-bodies.'));
  const errors=bytes[files.indexOf('maxoperf-errors.ldjson')].trim().split('\n').map(JSON.parse);
  if(!evidence)return {files,errors};
  assert.deepEqual(JSON.parse(bytes[files.indexOf(evidence)]),[]);
  return {files,errors,items:readEvidence(join(dir,evidence))};
}

test('managed failed request evidence uses the measured transaction, native step and exact error signature',async t=>{
  const {save,run,origin,scenarioId}=await fixture(t,'http');
  await save('/post',{method:'POST',auth:{bearer:'private-auth'},json:{text:'private-body'},
    headers:{'X-Private':'private-value'}},[{request:{url:origin+'/expected',status:401}}]);
  const {items,errors}=await run();
  assert.deepEqual(items.map(row=>row.role),['first','last','last_n']);
  const requestErrors=errors.filter(e=>e.sample_kind==='request'&&e.label!=='COMBINED');
  assert.equal(requestErrors.length,1);
  const [error]=requestErrors;
  for(const item of items){
    assert.equal(item.scenario_id,scenarioId);
    assert.equal(item.scenario_ref,'shop');
    assert.equal(item.executor,'http');
    assert.equal(item.sample_kind,'request');
    assert.equal(item.step_label,'pay');
    assert.equal(item.step_label,error.step_label);
    assert.equal(item.sample_label,'checkout');
    assert.equal(item.label_id,stableLabelCatalogId(error.label));
    assert.equal(item.response_code,error.responseCode);
    assert.equal(item.response_message,error.responseMessage);
    assert.equal(item.error_key,errorSignature(error.responseCode,error.responseMessage));
    assert.equal(item.capture_source,'journey-http');
    assert.equal(item.request.method,'POST');
    assert.equal(item.request.url,null);
    assert.deepEqual(item.request.headers,{});
    assert.deepEqual(item.response.headers,{});
    assert.equal(item.request.body_text,'[REDACTED: journey request body]');
    assert.equal(item.request.body_availability,'captured');
    assert.equal(item.response.status,503);
    assert.match(item.response.body_text,/REDACTED/);
    const safe=JSON.parse(item.response.body_text);
    assert.equal(safe.status,503);
    assert.equal(safe.retryable,true);
  }
});

test('managed capture follows the final hop, final retry, assertions and empty or withheld bodies',async t=>{
  const {traffic,save,run}=await fixture(t);
  await save('/redirect',{method:'POST',body:'private-payload'});
  const [final]=(await run()).items;
  assert.equal(final.request.method,'GET');
  assert.equal(final.request.body_availability,'known_empty');
  await save('/retry',{retry:{attempts:2,delayMs:1,statuses:[502]}});
  const retried=await run();
  assert.equal(retried.items.length,3);
  assert.equal(retried.items[0].response.status,503);
  assert.deepEqual(traffic,[['POST','/redirect'],['GET','/private-final'],['GET','/retry'],['GET','/retry']]);
  await save('/assert',{assert:{contains:'missing'}});
  const failed=await run();
  assert.equal(failed.items[0].response.status,200);
  assert.ok(failed.errors.every(row=>row.errorType==='assertion'));
  await save('/empty',{status:200});
  assert.equal((await run()).items[0].response.body_availability,'known_empty');
  await save('/binary');
  assert.equal((await run()).items[0].response.body_text,'[REDACTED: journey response body]');
  await save('/text');
  assert.equal((await run()).items[0].response.body_text,'Service Unavailable');
});

test('managed opt-in rejects ineligible assignments before requests and stays off by default',async t=>{
  const {assignment,file,traffic,project,save,root,run}=await fixture(t);
  await save('/post');
  for(const extra of [{frozen:false},{secrets:{KEY:'private-secret'}},{env:{NAME:'private-env'}},
    {tunnels:{shop:'https://example.test'}},{assignment:{...assignment,captureErrorBodies:1}}]){
    await assert.rejects(runJourney(file,{frozen:true,directory:join(root,'denied'),assignment,signal:t.signal,...extra}),/capture/i);
  }
  assert.equal(traffic.length,0);
  for(const captureErrorBodies of [undefined,false]){
    const {files}=await run({assignment:{...assignment,captureErrorBodies}});
    assert.ok(!files.some(name=>name.includes('error-bodies')));
  }
  const {files}=await run({assignment:undefined});
  assert.ok(!files.some(name=>name.includes('error-bodies')));
});

test('managed CLI publishes only explicit failed HTTP steps after browser navigation',{
  skip:!chrome&&'Set MINIPERF_TEST_CHROME',timeout:90000,
},async t=>{
  const {project,assignment,save,origin,root,file,traffic}=await fixture(t,'browser');
  project.browser={name:existsSync('/opt/google/chrome/chrome')?'chrome':'chromium',timeout:'20s'};
  await save('/post',{cookieTransfer:'from-browser'},[{go:origin+'/page'}]);
  for(const value of ['0','1']){
    const directory=join(root,'cli'+value);
    const env={...process.env,MAXOPERF_RUN_ID:assignment.runId,MAXOPERF_RUNNER_ID:assignment.runnerId,
      MAXOPERF_SCENARIO_MANIFEST:assignment.manifestPath,MAXOPERF_RUNNER_ERROR_BODY_CAPTURE:value};
    await assert.rejects(exec(process.execPath,[cli,'run',file,'--json','--frozen','--output',directory],
      {cwd:root,env,signal:t.signal,timeout:40000}),error=>{
      assert.doesNotMatch(error.stdout+error.stderr,hidden);
      assert.match(error.stdout+error.stderr,/503/);return true;
    });
    const data=await inspect(directory);
    if(value==='0')assert.ok(!data.items);
    else assert.deepEqual(data.items.map(item=>[item.executor,item.step_label]),Array(3).fill(['browser','pay']));
  }
  assert.equal(traffic.filter(([,p])=>p==='/page').length,2);
  assert.equal(traffic.filter(([,p])=>p==='/post').length,2);
});

test('frozen inspection advertises capture only for eligible explicit requests, outside the revision and plan',async t=>{
  const {root,project,save,file,origin,traffic}=await fixture(t);
  let i=0;
  async function check(eligible){
    await compileJourney(file,{signal:t.signal});
    const preview=previewJourneyBundle(file);
    const archive=join(root,'bundle'+(i++)+'.json');
    await packJourney(file,archive,preview.revision);
    const report=await inspectFrozenJourneyBundle(archive,preview.revision,t.signal);
    const {plan,journeyEvidenceEligible,...manifest}=report;
    assert.deepEqual(manifest,preview);
    assert.deepEqual(await inspectJourneyBundle(archive),preview);
    assert.ok(!('journeyEvidenceEligible' in plan));
    assert.equal('journeyEvidenceEligible' in report,eligible);
    if(eligible){
      assert.equal(journeyEvidenceEligible,true);
      const {stdout}=await exec(process.execPath,[cli,'project','inspect',archive,'--frozen','--json'],{cwd:root,signal:t.signal});
      assert.deepEqual(JSON.parse(stdout),report);
    }
  }
  await save('/post',{},[{go:origin+'/page'}]);
  await check(true);
  for(const param of ['${secret.TEST}','${env.TEST}']){
    await save('/post',{headers:{'X-Test':param}});
    await check(false);
  }
  project.scenarios.shop.steps=[{go:origin+'/page'}];
  await writeFile(file,JSON.stringify(project));
  await check(false);
  // Managed MaxoPerf workers reject the proof for runtime AI and shared state.
  const ai={ai:{mode:'runtime',action:'assert',instruction:'Check the page'}};
  project.datasets={orders:{rows:[{id:'one'}]}};
  await save('/post');
  await check(true);
  await save('/post',{},[{go:origin+'/page'},ai]);
  await check(false);
  await save('/post',{},[{increment:{name:'seen',by:1}}]);
  await check(false);
  project.variables={shared:{seen:0}};
  await save('/post');
  await check(false);
  delete project.variables;
  project.execution[0].executor='http';
  project.scenarios.shop.steps=[{label:'pay',request:{url:origin+'/post'}},{label:'verify',...ai}];
  await writeFile(file,JSON.stringify(project));
  await check(false);
  assert.deepEqual(traffic,[]);
});

test('journeys mixing data, shared state and other steps keep request-only evidence',async t=>{
  const {project,save,run,origin}=await fixture(t,'http');
  project.datasets={orders:{rows:[{id:'private-row'}]}};
  project.variables={shared:{seen:0}};
  await save('/post',{headers:{'X-Order':'${data.orders.id}'}},
    [{increment:{name:'seen',by:1}},{if:'${shared.seen} == 0',then:[{request:{url:origin+'/expected',status:401}}]}]);
  const {items}=await run();
  assert.deepEqual(items.map(row=>[row.role,row.step_label]),[['first','pay'],['last','pay'],['last_n','pay']]);
});

test('passing managed requests emit an empty companion and no scoped failures',async t=>{
  const {assignment,file,root,save}=await fixture(t);
  await save('/expected',{status:401});
  const directory=join(root,'passed');
  await runJourney(file,{frozen:true,directory,assignment,signal:t.signal});
  const files=(await readdir(directory)).filter(f=>f.includes('error-bodies'));
  assert.equal(files.length,1);
  assert.match(files[0],/^maxoperf-error-bodies\./);
  assert.deepEqual(JSON.parse(await readFile(join(directory,files[0]),'utf8')),[]);
});

test('a local run that asks keeps the same redacted failure samples and its own error message',async t=>{
  const {file,root,save}=await fixture(t);
  await save('/post');
  process.env.MAXOPERF_RUNNER_ERROR_BODY_CAPTURE='1';
  t.after(()=>delete process.env.MAXOPERF_RUNNER_ERROR_BODY_CAPTURE);
  const directory=join(root,'local');
  await assert.rejects(runJourney(file,{frozen:true,directory,signal:t.signal}),error=>!/Managed/.test(error.message));
  const [name]=(await readdir(directory)).filter(f=>f.includes('error-bodies'));
  // Request samples live in the scoped companion, which this reader includes.
  const items=readEvidence(join(directory,name));
  assert.ok(items.length>0);
  assert.ok(items.every(item=>item.capture_source==='journey-http'&&item.request.url===null));
  assert.doesNotMatch(JSON.stringify(items),/private/);
});
