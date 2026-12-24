// tier: e2e
import {validate} from '../dist/schemas/index.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

async function fixture(t){
  const cwd=await mkdtemp(join(process.cwd(),'.free-plan-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const calls=[];
  const receipt={code:'available',remaining:30,freeRemaining:17,resetAt:new Date(Date.now()+3600000).toISOString()};
  const reply={status:200,body:receipt};
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    calls.push({method:req.method,url:req.url,headers:req.headers,body});
    res.writeHead(reply.status,{'content-type':'application/json',...(reply.status===302?{location:'/redirected'}:{})});
    res.end(JSON.stringify(reply.body));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  const file='private-project.yaml';
  const steps=[{mode:'runtime',ai:{instruction:'Check private-instruction',action:'assert'}}];
  const write=second=>writeFile(join(cwd,file),stringify({
    execution:[{scenario:'private-shop',concurrency:2,iterations:2},{scenario:'private-orders',...second}],
    scenarios:{'private-shop':{browsers:['chrome','firefox'],steps},'private-orders':{steps}}
  }));
  await write({iterations:2});
  // Refuse even a fallback call to the hosted service in a failing test.
  const guard=`const send=globalThis.fetch;
    globalThis.fetch=(url,...args)=>{
      if(new URL(url).origin!==${JSON.stringify(origin)})process.exit(88);
      return send(url,...args);
    };`;
  const env={};
  async function cli(command,...args){
    const result=await promisify(execFile)(process.execPath,[
      '--import','data:text/javascript,'+encodeURIComponent(guard),resolve('dist/cli.js'),command,file,...args
    ],{cwd,timeout:15000,env:{PATH:process.env.PATH,HOME:cwd,MAXOPERF_TOKEN:'private-token',
      MAXOPERF_ACCOUNT_ID:'private-account',OPENAI_API_KEY:'private-api-key',...env}});
    return result.stdout;
  }
  const check=(...args)=>cli('plan','--check-free','--runtime-endpoint',origin,...args);
  const save=async config=>{
    await mkdir(join(cwd,'.config','miniperf'),{recursive:true});
    await writeFile(join(cwd,'.config','miniperf','config.json'),typeof config==='string'?config:JSON.stringify(config));
  };
  return {calls,receipt,reply,cli,check,origin,write,env,save};
}

// feature: commands/plan
test('plan stays offline by default and --check-free sends one anonymous GET while summing local demand',async t=>{
  const {calls,cli,check,receipt}=await fixture(t);
  const offline=JSON.parse(await cli('plan','--json'));
  assert.equal(offline.scenarios.length,2);
  assert.equal('freeRuntime' in offline,false);
  assert.deepEqual(calls,[]);
  const checked=JSON.parse(await check('--json'));
  assert.deepEqual(validate('journey-plan','1.0.0',checked),[]);
  assert.deepEqual(checked,{...offline,freeRuntime:{...receipt,initialDecisions:10,peakDemand:30}});
  assert.equal(calls.length,1);
  const [{method,url,headers,body}]=calls;
  assert.deepEqual({method,url,body},{method:'GET',url:'/v1/miniperf/runtime/allowance',body:''});
  assert.doesNotMatch(JSON.stringify(headers),/private-|authorization|cookie|x-account|x-api-key|x-maxoperf/i);
});

// feature: cliFlags/browsers
test('free estimates respect selected scenarios and distinguish open duration from zero demand',async t=>{
  const {check,write,receipt}=await fixture(t);
  await write({duration:'1m'});
  const selected=JSON.parse(await check('--scenario','private-shop','--browsers','chrome','--json'));
  assert.deepEqual(selected.freeRuntime,{...receipt,initialDecisions:4,peakDemand:12});
  const all=JSON.parse(await check('--json'));
  assert.deepEqual(all.freeRuntime,{...receipt,initialDecisions:null,peakDemand:null});
});

test('exhausted allowance is advisory, with provider and retry guidance even when a session cap leaves decisions unused',async t=>{
  const {check,receipt}=await fixture(t);
  receipt.code='exhausted';
  const output=await check();
  assert.match(output,/exhausted/i);
  assert.match(output,/provider/i);
  assert.match(output,/retry/i);
  assert.ok(output.includes(receipt.resetAt));
  receipt.freeRemaining=0;
  assert.deepEqual(JSON.parse(await check('--json')).freeRuntime,{...receipt,initialDecisions:10,peakDemand:30});
});

// feature: cliFlags/runtime-provider
test('invalid free planning flags, endpoints and selections fail before allowance lookup',async t=>{
  const {cli,check,calls,origin}=await fixture(t);
  const endpoint=['--runtime-endpoint',origin];
  for(const invoke of [
    ()=>cli('plan',...endpoint),
    ()=>cli('compile','--check-free',...endpoint),
    ()=>cli('run','--check-free',...endpoint),
    ()=>cli('plan','--check-free','--runtime-endpoint',origin+'/extra'),
    ()=>check('--runtime-api-key-env','OPENAI_API_KEY'),
    ()=>check('--runtime-provider','openai'),
    ()=>check('--scenario','unknown')
  ]){
    await assert.rejects(invoke,error=>error.code===1);
    assert.deepEqual(calls,[]);
  }
});

test('allowance lookup rejects stale or inconsistent replies and never follows redirects or prints raw responses',async t=>{
  const {calls,check,receipt,reply}=await fixture(t);
  for(const [status,body] of [
    [200,{...receipt,resetAt:'2000-01-01T00:00:00.000Z'}],
    [200,{...receipt,remaining:31}],
    [302,receipt]
  ]){
    reply.status=status;
    reply.body=body;
    const before=calls.length;
    await assert.rejects(()=>check('--json'),error=>{
      assert.match(error.stderr+error.stdout,/free runtime unavailable/i);
      assert.doesNotMatch(error.stderr+error.stdout,/private-response/);
      return error.code===1;
    });
    assert.equal(calls.length,before+1);
  }
});

// Additive reply fields are tolerated (public contract compatibility), dropped and never printed.
test('allowance lookup ignores additive reply fields without printing them',async t=>{
  const {check,receipt,reply}=await fixture(t);
  reply.status=200;
  reply.body={...receipt,unexpected:'private-response'};
  const out=await check('--json');
  assert.doesNotMatch(out,/private-response/);
  assert.ok(JSON.parse(out));
});

const free=args=>['plan','--check-free','--json',...args];
const getsOnce=(calls,origin)=>assert.deepEqual(calls.map(c=>[c.method,c.url]),[['GET','/v1/miniperf/runtime/allowance']],origin);
const noHost=async(invoke,calls)=>{
  await assert.rejects(invoke,error=>error.code===88);
  assert.deepEqual(calls,[]);
};

// feature: commands/plan
test('check-free asks the origin a journey run would use: saved, environment or profile',async t=>{
  const {calls,cli,origin,env,save}=await fixture(t);
  await save({runtime:{provider:'maxoperf',endpoint:origin}});
  await cli(...free([]));
  getsOnce(calls);
  calls.length=0;
  await save({});
  for(const prefix of ['RUNTIME','AI']){
    for(const key of Object.keys(env))delete env[key];
    Object.assign(env,{['MINIPERF_'+prefix+'_PROVIDER']:'maxoperf',['MINIPERF_'+prefix+'_ENDPOINT']:origin});
    await cli(...free([]));
    getsOnce(calls);
    calls.length=0;
  }
  for(const key of Object.keys(env))delete env[key];
  await save({runtime:{provider:'maxoperf',profile:'mine',endpoint:origin},profiles:{mine:{provider:'maxoperf',endpoint:origin}}});
  await cli(...free([]));
  getsOnce(calls);
  calls.length=0;
  await cli(...free(['--runtime-provider','mine']));
  getsOnce(calls);
});

test('a named maxoperf profile selects the origin and the flag wins over saved settings',async t=>{
  const {calls,cli,origin,save}=await fixture(t);
  await save({profiles:{mine:{provider:'maxoperf',endpoint:origin}}});
  await cli(...free(['--runtime-provider','mine']));
  getsOnce(calls);
  calls.length=0;
  await save({runtime:{provider:'maxoperf',endpoint:'https://saved.example'}});
  await cli(...free(['--runtime-endpoint',origin]));
  getsOnce(calls);
  calls.length=0;
  await save({runtime:{provider:'maxoperf',endpoint:origin}});
  await noHost(()=>cli(...free(['--runtime-provider','maxoperf'])),calls);
});

test('another provider, or an endpoint without a maxoperf provider, never receives the check',async t=>{
  const {calls,cli,origin,env,save}=await fixture(t);
  await save({runtime:{provider:'openai',endpoint:origin,apiKeyEnv:'OPENAI_API_KEY'}});
  await noHost(()=>cli(...free([])),calls);
  await save({});
  Object.assign(env,{MINIPERF_RUNTIME_PROVIDER:'openai',MINIPERF_RUNTIME_ENDPOINT:origin});
  await noHost(()=>cli(...free([])),calls);
  delete env.MINIPERF_RUNTIME_PROVIDER;
  await noHost(()=>cli(...free([])),calls);
});

test('check-free rejects any other provider kind or profile before a request',async t=>{
  const {calls,cli,origin,save}=await fixture(t);
  await save({profiles:{other:{provider:'openai',endpoint:origin,apiKeyEnv:'OPENAI_API_KEY'}}});
  for(const args of [['--runtime-provider','openai'],['--runtime-provider','other'],['--runtime-provider','missing'],
    ['--runtime-provider','openai','--runtime-endpoint',origin],['--runtime-provider','other','--runtime-endpoint',origin],
    ['--runtime-budget','6'],['--runtime-model','x']]){
    await assert.rejects(()=>cli(...free(args)),error=>error.code===1);
    assert.deepEqual(calls,[]);
  }
});

test('check-free reads config.json only when no flag names the endpoint or provider',async t=>{
  const {calls,cli,origin,save}=await fixture(t);
  await save('{broken');
  await cli(...free(['--runtime-endpoint',origin]));
  await cli(...free(['--runtime-provider','maxoperf','--runtime-endpoint',origin]));
  assert.equal(calls.length,2);
  calls.length=0;
  await assert.rejects(()=>cli(...free([])),error=>/Cannot read/.test(error.stderr)&&error.code===1);
  assert.deepEqual(calls,[]);
});

test('--check-free help says --executor plans do not read saved or env settings',async t=>{
  const {cli}=await fixture(t);
  assert.match(await cli('plan','--help'),/--executor plans do not read them/);
});
