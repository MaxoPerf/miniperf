// tier: e2e
import {validate} from '../dist/schemas/index.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

const engines={k6:'K6_PATH',jmeter:'JMETER_PATH',gatling:'GATLING_PROJECT',locust:'LOCUST_PATH'};
const instruction='Was delivery scheduled?';
const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const token='z'.repeat(43);
const base='/v1/miniperf/runtime/';
const privateValues=/private-(account|token|key|header|body)/;

async function fixture(t,concurrency=1,iterations=1,driver){
  const cwd=await mkdtemp(join(tmpdir(),'api-free-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const calls=[];
  const allowance={remaining:30,freeRemaining:17,resetAt:new Date(Date.now()+3600000).toISOString()};
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const part of req)raw+=part;
    calls.push({url:req.url,method:req.method,headers:req.headers,raw});
    const reply=value=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(value));
    if(req.url==='/book'){
      res.setHeader('x-book','private-header');
      return reply({state:'scheduled',token:'private-body'});
    }
    if(req.url===base+'allowance')return reply({...allowance,code:'available'});
    if(req.url===base+'cancel')return reply({code:'cancelled'});
    let body;
    try{body=JSON.parse(raw);}catch{return res.writeHead(400).end();}
    if(req.url===base+'admit')return reply({...allowance,code:'admitted',token,
      execution:sha(body),expiresAt:new Date(Date.now()+60000).toISOString()});
    if(req.url===base+'evaluate')return reply({...allowance,code:'ok',remaining:29,freeRemaining:16,
      decision:{kind:'assertion',schemaVersion:2,observationId:body.observation?.observationId,outcome:'pass'}});
    res.writeHead(404).end();
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  await writeFile(join(cwd,'api.yaml'),stringify({
    version:1,execution:[{executor:'http',...(driver&&{driver}),scenario:'books',concurrency,iterations}],
    scenarios:{books:{steps:[{id:'lookup',request:{url:origin+'/book',status:200,followRedirects:false}},
      {id:'checked',ai:{mode:'runtime',action:'assert',instruction:'  '+instruction+'  '}}]}}
  }));
  // A regression that ignores --runtime-endpoint must never contact the hosted service.
  const guard=`const send=globalThis.fetch;
    globalThis.fetch=(url,...args)=>{
      if(new URL(url).origin!==${JSON.stringify(origin)})process.exit(88);
      return send(url,...args);
    };`;
  const env={PATH:process.env.PATH,JAVA_HOME:process.env.JAVA_HOME,TMPDIR:cwd,HOME:cwd,
    MAXOPERF_TOKEN:'private-token',MAXOPERF_ACCOUNT_ID:'private-account',OPENAI_API_KEY:'private-key'};
  for(const key of [...Object.values(engines),'GATLING_PATH','GATLING_JAVA_HOME','GATLING_MAVEN_REPOSITORY']){
    const name='MINIPERF_'+key;
    if(process.env[name])env[name]=process.env[name];
  }
  async function cli(command,engine,...flags){
    const {stdout,stderr}=await promisify(execFile)(process.execPath,[
      '--import','data:text/javascript,'+encodeURIComponent(guard),resolve('dist/cli.js'),
      command,'api.yaml',...(driver?[]:['--executor',engine]),...flags,'--json'
    ],{cwd,timeout:80000,env});
    assert.doesNotMatch(stdout+stderr,privateValues);
    assert.ok(!(stdout+stderr).includes(token));
    return JSON.parse(stdout);
  }
  const endpoint=['--runtime-endpoint',origin];
  const run=(engine,budget,...args)=>cli('run',engine,'--allow-generated','--runtime-provider','maxoperf',
    ...endpoint,'--runtime-budget',budget,...args);
  const save=async config=>{
    await mkdir(join(cwd,'.config','miniperf'),{recursive:true});
    await writeFile(join(cwd,'.config','miniperf','config.json'),JSON.stringify(config));
  };
  return {calls,allowance,cli,endpoint,run,save,origin,env};
}

function anonymous(calls){
  assert.doesNotMatch(JSON.stringify(calls),privateValues);
  for(const {headers} of calls)
    assert.doesNotMatch(Object.keys(headers).join(' '),/cookie|x-account|x-api-key|x-maxoperf/i);
}

test('native plans check anonymous capacity once and price each assertion exactly once per iteration',async t=>{
  const {calls,allowance,cli,endpoint}=await fixture(t,2,3);
  for(const engine of Object.keys(engines)){
    const plan=await cli('plan',engine);
    assert.equal(plan.runtimeCalls,6);
    assert.equal('freeRuntime' in plan,false);
    assert.deepEqual(calls,[]);
    const checked=await cli('plan',engine,'--check-free',...endpoint);
    assert.deepEqual(validate('journey-native-summary','1.0.0',checked),[]);
    assert.deepEqual(checked,{...plan,freeRuntime:{...allowance,code:'available',
      initialDecisions:plan.runtimeCalls,peakDemand:plan.runtimeCalls}});
    anonymous(calls);
    assert.deepEqual(calls.map(c=>[c.method,c.url,c.raw,c.headers.authorization]),
      [['GET',base+'allowance','',undefined]]);
    calls.length=0;
  }
});

// feature: cliFlags/runtime-api-key-env cliFlags/runtime-model cliFlags/runtime-stream
test('native free runs reject excessive budgets and provider overrides before any traffic',async t=>{
  const {calls,run}=await fixture(t);
  for(const args of [['31'],['1','--runtime-model','fixture'],['1','--runtime-api-key-env','OPENAI_API_KEY'],
    ['1','--runtime-stream']]){
    await assert.rejects(run('k6',...args),error=>{
      assert.doesNotMatch(error.stdout+error.stderr,privateValues);
      return error.code===1;
    });
    assert.deepEqual(calls,[]);
  }
});

for(const [engine,binary] of Object.entries(engines)){
  test(engine+' frozen driver checks free capacity and runs without account credentials',
    {skip:!process.env['MINIPERF_'+binary],timeout:90000},async t=>{
    const {calls,cli,endpoint}=await fixture(t,1,1,engine);
    await cli('compile',engine);
    assert.deepEqual(calls,[]);
    const plan=await cli('plan',engine,'--check-free',...endpoint);
    assert.equal(plan.freeRuntime.initialDecisions,1);
    const result=await cli('run',engine,'--frozen','--allow-generated','--runtime-provider','maxoperf',...endpoint);
    assert.equal(result.completed,1);
    assert.equal(result.failed,0);
    anonymous(calls);
    assert.deepEqual(calls.map(c=>[c.method,c.url]),[
      ['GET',base+'allowance'],['POST',base+'admit'],['GET','/book'],['POST',base+'evaluate'],['POST',base+'cancel']
    ]);
    const [,admit,app,evaluate]=calls;
    const manifest=JSON.parse(admit.raw);
    assert.deepEqual(manifest.steps,[sha(['api-assert',instruction])]);
    assert.ok(!JSON.stringify(app).includes(token));
    assert.deepEqual(JSON.parse(evaluate.raw).observation.response,{status:200,body:'{"state":"scheduled"}'});
  });

  test(engine+' sends only redacted API evidence to the anonymous evaluator and excludes control calls',
    {skip:!process.env['MINIPERF_'+binary],timeout:90000},async t=>{
    const {calls,run}=await fixture(t);
    const result=await run(engine,'1');
    assert.equal(result.ok,true);
    assert.equal(result.summary.runtimeCalls,1);
    assert.deepEqual(result.observed,{requests:1,failed:0});
    assert.deepEqual(result.runtime,{passed:1,failed:0,errors:0});
    anonymous(calls);
    assert.deepEqual(calls.map(c=>[c.method,c.url]),[
      ['POST',base+'admit'],['GET','/book'],['POST',base+'evaluate'],['POST',base+'cancel']
    ]);
    const [admit,app,evaluate,cancel]=calls;
    const manifest=JSON.parse(admit.raw);
    assert.match(manifest.nonce,/^[a-f0-9-]{36}$/);
    assert.deepEqual(manifest,{nonce:manifest.nonce,steps:[sha(['api-assert',instruction])]});
    const grant='Runtime '+sha(manifest)+'.'+token;
    assert.deepEqual(calls.map(c=>c.headers.authorization),[undefined,undefined,grant,grant]);
    assert.ok(!JSON.stringify(app).includes(token));
    assert.equal(app.raw,'');
    assert.deepEqual(JSON.parse(cancel.raw),{});
    const evaluation=JSON.parse(evaluate.raw);
    const {observationId}=evaluation.observation;
    assert.match(observationId,/^[a-f0-9-]{36}$/);
    assert.deepEqual(evaluation,{run:manifest,step:{mode:'api-assert',instruction},
      observation:{schemaVersion:2,observationId,mode:'assert',redacted:true,
        response:{status:200,body:'{"state":"scheduled"}'}}});
  });
}

test('executor plans ignore saved and environment settings and check only an explicit maxoperf provider',async t=>{
  const {calls,cli,origin,env,save}=await fixture(t);
  await save({runtime:{provider:'maxoperf',endpoint:origin},profiles:{mine:{provider:'maxoperf',endpoint:origin},
    other:{provider:'openai',endpoint:'https://other.example/v1',apiKeyEnv:'OPENAI_API_KEY'}}});
  Object.assign(env,{MINIPERF_RUNTIME_PROVIDER:'maxoperf',MINIPERF_RUNTIME_ENDPOINT:origin});
  await assert.rejects(()=>cli('plan','k6','--check-free'),error=>error.code===88);
  assert.deepEqual(calls,[]);
  const plan=await cli('plan','k6','--check-free','--runtime-provider','mine');
  assert.equal(plan.freeRuntime.code,'available');
  assert.deepEqual(calls.map(c=>[c.method,c.url]),[['GET',base+'allowance']]);
  calls.length=0;
  for(const [args,message] of [[['--runtime-provider','openai'],/needs a maxoperf runtime provider/],[['--runtime-provider','other'],/needs a maxoperf runtime provider/],
    [['--runtime-provider','other','--runtime-endpoint',origin],/needs a maxoperf runtime provider/],
    [['--runtime-budget','6'],/Use --check-free with a local journey plan/]]){
    await assert.rejects(()=>cli('plan','k6','--check-free',...args),error=>message.test(error.stderr)&&error.code===1);
    assert.deepEqual(calls,[]);
  }
});

test('a free run above its runtime budget is rejected before any traffic',async t=>{
  const {calls,run}=await fixture(t,1,3);
  await assert.rejects(run('k6','1'),error=>/exceed the authorized free --runtime-budget/.test(error.stderr)&&error.code===1);
  assert.deepEqual(calls,[]);
});
