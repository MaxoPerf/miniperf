// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {MockAgent,getGlobalDispatcher,setGlobalDispatcher} from 'undici';
import {parse,stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';
import {breakpoints} from '../dist/journey/breakpoints.js';
import {journeyCommand} from '../dist/journey/cli.js';
import {ciCommand} from '../dist/journey/ci.js';
import {fileStore} from '../dist/journey/baseline-diff.js';
import {finishRun,newDeterministicRun,recordedAnswer} from '../dist/journey/deterministic-replay.js';
import {previewJourneyBundle} from '../dist/journey/exchange.js';
import {resolveJudgeSettings} from '../dist/journey/judge.js';
import {cliTunnels} from '../dist/journey/tunnels.js';

const ai='http://127.0.0.1:9/v1';
const request=(name,more={})=>({id:name,request:{url:'https://shop.example/'+name,status:200},...more});
const line=name=>({id:name,ai:'GET https://shop.example/'+name+' and expect 200'});
const paid={id:'paid',ai:{instruction:'The order is paid',mode:'runtime',action:'assert'}};
const log=input=>({call:'log.add',with:input});

/**
 * Runs a journey command in this process. Nothing leaves it: `hits` are the requests that the journey sent,
 * `calls` the requests to the AI provider and `seen` the inputs of the project tool.
 */
async function setup(t) {
  const dir=await mkdtemp(join(tmpdir(),'journey-flags-')),cwd=process.cwd(),before=getGlobalDispatcher();
  const hits=[],calls=[],seen=globalThis.tierFlagsSeen=[],lines=[],errors=[];
  const variables={XDG_CONFIG_HOME:dir,MODEL_KEY:'model-key',SITE:'site-value',PASS:'pass-value',REMOTE:'http://127.0.0.1:1'};
  const saved=Object.fromEntries(Object.keys(variables).map(name=>[name,process.env[name]]));
  Object.assign(process.env,variables);
  process.chdir(dir);
  const shop=new MockAgent();
  shop.disableNetConnect();
  shop.get('https://shop.example').intercept({path:()=>true}).reply(({path})=>{
    hits.push(path);
    return {statusCode:200,data:'{"status":"paid"}',responseOptions:{headers:{'content-type':'application/json'}}};
  }).persist();
  setGlobalDispatcher(shop);
  t.after(async()=>{
    setGlobalDispatcher(before);
    await shop.close();
    process.chdir(cwd);
    for(const [name,value] of Object.entries(saved))if(value===undefined)delete process.env[name];else process.env[name]=value;
    await rm(dir,{recursive:true,force:true});
  });
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if(String(url).startsWith('https://shop.example/')){
      hits.push(String(url));
      return url.endsWith('/find')?new Response('{}',{status:400}):Response.json({order:'order-'+hits.length});
    }
    if(!init.body){
      calls.push(new Headers(init.headers).get('authorization'));
      return Response.json({status:'success',data:{resultType:'vector',result:[{metric:{},value:[Date.now()/1000,'1']}]}});
    }
    const body=JSON.parse(init.body),text=body.messages[1].content,headers=new Headers(init.headers);
    calls.push({url:String(url),model:body.model,stream:body.stream,bearer:headers.get('authorization'),key:headers.get('x-key')});
    const content=JSON.stringify(text.includes('observationId')
      ?{decision:{schemaVersion:2,kind:'assertion',observationId:JSON.parse(text).evidence.observationId,outcome:'pass'}}
      :text.includes('expectedStatus')?{link:{parameter:'ref',producer:'step-1',path:'$.order'}}
      :{steps:!text.includes('GET ')?[]:[{request:{method:'GET',url:/GET (\S+) and expect/.exec(text)[1],status:200,followRedirects:false}}],
        ...(body.messages[0].content.includes('"left"')&&{left:[]})});
    return body.stream?new Response('data: '+JSON.stringify({choices:[{index:0,delta:{content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n',
      {headers:{'content-type':'text/event-stream'}}):Response.json({choices:[{message:{content},finish_reason:'stop'}]});
  });
  t.mock.method(console,'log',text=>lines.push(text));
  t.mock.method(console,'error',text=>errors.push(text));
  await writeFile('log.mjs','export const add=input=>{globalThis.tierFlagsSeen.push(input);return {ok:true};};\n');
  const write=(steps,more={},name='p.yaml')=>writeFile(name,stringify({version:1,execution:[{scenario:'a',executor:'http'}],scenarios:{a:{steps}},
    ...(JSON.stringify(steps).includes('log.add')&&{tools:{log:{module:'log.mjs'}}}),...more}));
  /** The JSON result. Every list starts empty, so it shows this command only. */
  const cli=async(command,...args)=>{
    for(const list of [hits,calls,seen,lines,errors])list.length=0;
    assert.equal(await journeyCommand(command,['p.yaml','--json',...args],{interactive:false}),0,args.join(' '));
    return JSON.parse(lines.at(-1));
  };
  return {dir,hits,calls,seen,lines,errors,write,cli};
}
const provider=(prefix,...more)=>['--'+prefix+'provider','local','--'+prefix+'model','model-1','--'+prefix+'endpoint',ai,...more];

// feature: cliFlags/env cliFlags/secret cliFlags/profile cliFlags/scenario cliFlags/users cliFlags/duration cliFlags/cores
// feature: cliFlags/output cliFlags/trust-tools
test('run hands every option to the journey and refuses a bad value before the first step',async t=>{
  const {cli,seen,write}=await setup(t);
  await write([log({site:'${config.site}',user:'${user.id}'})],{config:{site:'main'},profiles:{ci:{site:'ci'}}});
  const run=(...args)=>cli('run','--trust-tools',...args);
  await assert.rejects(cli('run'),/--trust-tools/);
  assert.equal(seen.length,0);
  assert.equal((await run()).coresReason,'tools');
  assert.deepEqual(seen,[{site:'main',user:1}]);
  await run('--profile','ci');
  assert.equal(seen[0].site,'ci');
  await run('--users','3');
  assert.deepEqual(seen.map(input=>input.user),[1,2,3]);
  assert.equal((await run('--cores','1')).coresReason,undefined,'a chosen number of cores needs no explanation');
  const started=Date.now();
  await run('--duration','600ms');
  assert.ok(Date.now()-started>=600&&seen.length>1);
  await run('--output','saved');
  assert.ok((await readdir('saved')).includes('run-summary.json'));
  for(const [args,error] of [[['--profile','no'],/Unknown profile: no/],[['--users','0'],/--users/],[['--cores','0'],/cores/],[['--duration','soon'],/--duration/]]){
    await assert.rejects(run(...args),error);
    assert.equal(seen.length,0);
  }
  await write([log({site:'${env.SITE}',pass:'${secret.PASS}'})]);
  await run('--env','SITE','--secret','PASS');
  assert.deepEqual(seen,[{site:'site-value',pass:'pass-value'}]);
  await assert.rejects(run('--secret','PASS'),/env\.SITE/);
  await assert.rejects(run('--env','SITE'),/Missing secret PASS/);
  await assert.rejects(run('--env','UNSET_SITE','--secret','PASS'),/UNSET_SITE/);
  await assert.rejects(run('--env','SITE','--secret','PASS','--secret','UNSET_PASS'),/UNSET_PASS/);
  await write([],{scenarios:{a:{steps:[log({name:'a'})]},b:{steps:[log({name:'b'})]}},tools:{log:{module:'log.mjs'}},execution:undefined});
  await run('--scenario','b');
  assert.deepEqual(seen,[{name:'b'}]);
  await assert.rejects(run('--scenario','c'),/c/);
});

// feature: cliFlags/provider cliFlags/model cliFlags/endpoint cliFlags/api-key-env cliFlags/api-key-header cliFlags/stream
// feature: cliFlags/compile-provider cliFlags/compile-model cliFlags/compile-endpoint cliFlags/compile-api-key-env
// feature: cliFlags/compile-api-key-header cliFlags/compile-stream cliFlags/runtime-provider cliFlags/runtime-model
// feature: cliFlags/runtime-endpoint cliFlags/runtime-api-key-env cliFlags/runtime-api-key-header cliFlags/runtime-stream
test('each group of provider options reaches the provider of its own phase',async t=>{
  const {cli,calls,write}=await setup(t);
  const compiling=[line('order')],deciding=[request('order'),paid];
  for(const [prefix,command,steps] of [['','compile',compiling],['','run',deciding],['compile-','compile',compiling],['runtime-','run',deciding]])
    await t.test(command+' --'+prefix+'…',async()=>{
      const go=async(...args)=>{
        await write(steps);
        await rm('p.lock.yaml',{force:true});
        await cli(command,...args);
        assert.equal(calls.length,1);
        return calls[0];
      };
      const flags=provider(prefix),flag=name=>'--'+prefix+name;
      assert.deepEqual(await go(...flags),{url:ai+'/chat/completions',model:'model-1',stream:false,bearer:null,key:null});
      assert.equal((await go(...flags,flag('api-key-env'),'MODEL_KEY')).bearer,'Bearer model-key');
      const named=await go(...flags,flag('api-key-env'),'MODEL_KEY',flag('api-key-header'),'x-key');
      assert.deepEqual([named.bearer,named.key],[null,'model-key']);
      assert.equal((await go(...flags,flag('stream'))).stream,true);
      calls.length=0;
      for(const [args,error] of [[[flag('provider'),'nobody'],/Unknown provider or profile/],[[...flags,flag('api-key-env'),'UNSET_KEY'],/UNSET_KEY/],
        [[...flags,flag('api-key-header'),'x-key'],/invalid_request/],[flags.slice(2),/provider/],[[flag('stream')],/provider/],
        [flags.with(3,' '),/nonempty/],[flags.with(5,'http://ai.example'),/loopback/]])
        await assert.rejects(go(...args),error,args.join(' '));
      assert.equal(calls.length,0);
    });
  await assert.rejects(cli('run',...provider(''),...provider('runtime-')),/shared provider or separate/);
});

// feature: cliFlags/step cliFlags/until cliFlags/preview cliFlags/changed cliFlags/progress cliFlags/frozen cliFlags/strict-replay
// feature: cliFlags/project-revision cliFlags/json
test('compile selects steps, and a frozen run accepts only the reviewed lock and revision',async t=>{
  const {cli,calls,hits,errors,write}=await setup(t),flags=provider('compile-');
  await write([line('one'),line('two')]);
  const steps=async()=>parse(await readFile('p.lock.yaml','utf8')).scenarios.a.steps.map(step=>step.id);
  assert.equal((await cli('compile','--until','one',...flags)).steps,1);
  assert.equal(calls.length,1);
  await assert.rejects(cli('compile','--until','three',...flags),/step/);
  await assert.rejects(cli('compile','--preview',...flags),/needs an AI provider/);
  assert.equal(calls.length,0,'--preview never calls the provider');
  assert.deepEqual((await cli('compile','--changed','--progress',...flags)).lines.map(row=>row.result),['reused','compiled']);
  assert.equal(calls.length,1);
  assert.ok(errors.some(text=>JSON.parse(text).path==='steps[1]'),'--progress names the step');
  assert.deepEqual(await steps(),['one','two']);
  await cli('compile',...flags);
  assert.equal(errors.length,0);
  assert.deepEqual((await cli('compile','--step','one',...flags)).lines.map(row=>row.path),['steps[0]']);
  await assert.rejects(cli('compile','--step','three',...flags),/step selector/);
  const {revision}=previewJourneyBundle('p.yaml');
  await cli('run','--frozen','--project-revision',revision);
  assert.deepEqual(hits,['/one','/two']);
  await assert.rejects(cli('run','--frozen','--project-revision','0'.repeat(64)),/revision mismatch/);
  await assert.rejects(cli('run','--project-revision',revision),/frozen/);
  await cli('run','--frozen','--strict-replay');
  await write([line('one'),line('three')]);
  await assert.rejects(cli('run','--frozen'),/stale/);
  assert.equal(hits.length,0);
  await write([request('order'),paid]);
  await cli('compile');
  await cli('run','--frozen',...provider('runtime-'));
  await assert.rejects(cli('run','--frozen','--strict-replay',...provider('runtime-')),/Strict replay cannot evaluate runtime AI/);
  await assert.rejects(cli('run','--strict-replay'),/--frozen/);
});

// feature: cliFlags/browsers cliFlags/explain cliFlags/show-guidance cliFlags/directive
test('plan applies browsers and directives, and explains them only on request',async t=>{
  const {cli,lines,write}=await setup(t);
  await write([{ai:'Click Buy'}],{execution:undefined,config:{site:'main'},profiles:{ci:{site:'ci'}}});
  const plan=async(...args)=>(await cli('plan',...args)).scenarios[0];
  assert.deepEqual((await plan('--browsers','firefox,webkit')).browsers,['firefox','webkit']);
  await assert.rejects(plan('--browsers','netscape'),/browser/i);
  const quiet=await plan('--profile','ci','--directive','Buy only books');
  assert.deepEqual([quiet.config,quiet.resolution],[undefined,undefined]);
  const loud=await plan('--profile','ci','--directive','Buy only books','--explain');
  assert.deepEqual(loud.config,{site:'profiles.ci'});
  assert.equal(loud.resolution[0].guidance.length,1);
  assert.doesNotMatch(JSON.stringify(loud),/only books/);
  assert.match(JSON.stringify(await plan('--explain','--show-guidance','--directive','Buy only books')),/Buy only books/);
  await assert.rejects(plan('--directive',' '),/non-empty/);
  await assert.rejects(cli('compile','--explain'),/--explain/);
  assert.equal(lines.length,0);
});

const recorded=[1,2].map(n=>[{id:'new',url:'https://shop.example/new',status:200,body:JSON.stringify({book:{id:'id-'+n},copy:'id-'+n})},
  {id:'find',url:'https://shop.example/find?item=id-'+n,status:200,body:'{}'}]);

// feature: cliFlags/correlate cliFlags/approve-correlation cliFlags/accept-correlation cliFlags/accept-ambiguous cliFlags/repair
test('a correlation is linked only when its digest, its ID and its ambiguity are accepted',async t=>{
  const {cli,write,calls,lines}=await setup(t);
  await write([request('new'),request('find')]);
  await writeFile('visits.json',JSON.stringify(recorded));
  const input=['--correlate','visits.json'];
  await assert.rejects(cli('plan','--correlate','none.json'),/none\.json|ENOENT/);
  const review=await cli('plan',...input),candidate=review.candidates.find(row=>row.path==='$.book.id');
  assert.equal(candidate.ambiguous,true);
  const approve=(digest=review.digest,id=candidate.id,...more)=>cli('compile',...input,'--approve-correlation',digest,'--accept-correlation',id,'--output','linked',...more);
  await assert.rejects(approve(),/ambiguous/i);
  await assert.rejects(approve('0'.repeat(64),undefined,'--accept-ambiguous'),/review|changed/i);
  await assert.rejects(approve(undefined,'c-'+'0'.repeat(64),'--accept-ambiguous'),/candidate|correlation/i);
  assert.equal(existsSync('linked'),false);
  await approve(undefined,undefined,'--accept-ambiguous');
  const linked=parse(await readFile('linked/api.yaml','utf8')).scenarios.a.steps;
  assert.match(JSON.stringify(linked),/\$\.book\.id/);
  await write([request('new',{request:{url:'https://shop.example/new',status:200,extract:{id:'$.book.id'}}}),
    request('find',{request:{url:'https://shop.example/find',status:200,query:{item:'${id}'}}})]);
  const repair=async body=>{
    lines.length=0;
    await writeFile('fresh.json',JSON.stringify([{...recorded[0][0],body},recorded[0][1]]));
    const code=await journeyCommand('plan',['p.yaml','--json','--correlate','fresh.json','--repair'],{interactive:false});
    return [code,JSON.parse(lines[0]).drifted.map(row=>row.repair.selector)];
  };
  assert.deepEqual(await repair('{"book":{"bookId":"id-9"}}'),[1,['$.book.bookId']]);
  assert.deepEqual(await repair('{"book":{"id":"id-9"}}'),[0,[]]);
  await assert.rejects(cli('plan','--repair'),/--repair/);
});

// feature: cliFlags/save-recordings
test('--save-recordings keeps the two visits that linked the responses',async t=>{
  const {cli,write,hits}=await setup(t);
  await write([line('new'),line('find')]);
  await cli('compile',...provider('compile-'));
  assert.deepEqual(hits,[]);
  await rm('p.lock.yaml');
  await cli('compile','--correlate','--save-recordings','kept.json',...provider('compile-'));
  const kept=JSON.parse(await readFile('kept.json','utf8'));
  assert.deepEqual(kept.map(visit=>visit.map(row=>row.id)),[['new','find'],['new','find']]);
  assert.match(kept[1][1].url,/find\?ref=order-\d$/);
  await assert.rejects(cli('compile','--correlate','--save-recordings','kept.json',...provider('compile-')),/already exists/);
  await assert.rejects(cli('compile','--save-recordings','other.json',...provider('compile-')),/--save-recordings/);
  await assert.rejects(cli('run','--save-recordings','other.json'),/with compile/);
  // The flag that skipped probing is gone: probing happens only with --correlate.
  await assert.rejects(cli('compile','--no-correlate'),/no-correlate/);
});

// feature: cliFlags/runtime-concurrency cliFlags/runtime-queue-limit
test('the runtime queue flags reach the run, and every bad use is refused before any traffic',async t=>{
  const {cli,write,hits,calls}=await setup(t);
  await write([request('order'),paid]);
  const path=process.env.MINIPERF_K6_PATH;
  process.env.MINIPERF_K6_PATH=join(process.cwd(),'no-k6');
  t.after(()=>{if(path===undefined)delete process.env.MINIPERF_K6_PATH;else process.env.MINIPERF_K6_PATH=path;});
  const run=(...more)=>cli('run','--executor','k6','--allow-generated',...more);
  const local=[...provider('runtime-'),'--runtime-budget','2'];
  // Accepted values get as far as the k6 path, which is wrong on purpose.
  for(const flags of [['--runtime-concurrency','1'],['--runtime-concurrency','2','--runtime-queue-limit','0'],['--runtime-concurrency','1','--runtime-queue-limit','2']])
    await assert.rejects(run(...local,...flags),error=>!/runtime-(concurrency|queue-limit)/.test(error.message));
  for(const [flags,message] of [
    [[...local,'--runtime-concurrency','0'],/--runtime-concurrency must be a whole number of 1 or more/],
    [[...local,'--runtime-concurrency','1.5'],/--runtime-concurrency must be a whole number of 1 or more/],
    [[...local,'--runtime-concurrency','abc'],/--runtime-concurrency must be a whole number of 1 or more/],
    [[...local,'--runtime-concurrency','1','--runtime-queue-limit=-1'],/--runtime-queue-limit must be a whole number of 0 or more/],
    [[...local,'--runtime-concurrency','1','--runtime-queue-limit','1.5'],/--runtime-queue-limit must be a whole number of 0 or more/],
    [[...local,'--runtime-concurrency','1','--runtime-queue-limit','abc'],/--runtime-queue-limit must be a whole number of 0 or more/],
    [[...local,'--runtime-concurrency','1','--runtime-queue-limit','3'],/--runtime-queue-limit must not be larger than --runtime-budget/],
    [[...local,'--runtime-queue-limit','1'],/Use --runtime-queue-limit with --runtime-concurrency/],
    [['--runtime-concurrency','1'],/with --runtime-provider and --runtime-budget/],
    [['--runtime-provider','maxoperf','--runtime-budget','2','--runtime-concurrency','1'],/do not apply to the free runtime/],
  ]){
    await assert.rejects(run(...flags),message,flags.join(' '));
    assert.deepEqual([hits,calls],[[],[]]);
  }
  await assert.rejects(cli('run','--runtime-concurrency','1'),/with run --executor/);
});

// feature: cliFlags/executor cliFlags/portable cliFlags/only cliFlags/allow-generated cliFlags/runtime-budget
test('--executor chooses the engine that the project is compiled for',async t=>{
  const {cli,write,calls}=await setup(t);
  await write([line('one'),line('two')]);
  const compile=(output,...args)=>cli('compile','--output',output,...args);
  for(const [engine,file] of [['k6',/main\.js/],['jmeter',/\.jmx/],['locust',/\.py/]]){
    assert.equal((await compile(engine,'--executor',engine,...provider('compile-'))).executor,engine);
    assert.match((await readdir(engine)).join(),file);
  }
  await assert.rejects(compile('other','--executor','curl'),/Choose --executor/);
  await compile('again','--executor','k6','--only','two',...provider('compile-'));
  assert.equal(calls.length,1);
  await assert.rejects(compile('again2','--executor','k6','--only','three',...provider('compile-')),/three/);
  const broker=await readFile('k6/main.js','utf8');
  await compile('alone','--executor','k6','--portable','--frozen');
  assert.notEqual(await readFile('alone/main.js','utf8'),broker);
  await assert.rejects(cli('compile','--portable'),/--portable/);
  await assert.rejects(cli('run','--executor','k6'),/--allow-generated/);
  // The engine path is wrong on purpose: only an accepted run gets as far as starting it.
  const path=process.env.MINIPERF_K6_PATH;
  process.env.MINIPERF_K6_PATH=join(process.cwd(),'no-k6');
  t.after(()=>{if(path===undefined)delete process.env.MINIPERF_K6_PATH;else process.env.MINIPERF_K6_PATH=path;});
  await write([request('order'),paid,{...paid,id:'again'}]);
  const run=budget=>cli('run','--executor','k6','--allow-generated',...provider('runtime-'),...budget);
  await assert.rejects(run([]),/--runtime-budget/);
  await assert.rejects(run(['--runtime-budget','1']),/budget/);
  await assert.rejects(run(['--runtime-budget','2']),error=>!/budget/.test(error.message));
});

// feature: cliFlags/judge-provider cliFlags/judge-model cliFlags/judge-endpoint cliFlags/judge-api-key-env
test('the judge options become the default judge of a run',async t=>{
  const env={KEY:'judge-key',MINIPERF_JUDGE_MODEL:'from-env'};
  assert.equal(resolveJudgeSettings({},{}),undefined);
  assert.deepEqual(resolveJudgeSettings({provider:'local',model:'m',endpoint:ai,apiKeyEnv:'KEY'},env),
    {credentials:{apiKey:'judge-key'},endpoint:ai,defaultModel:'m',defaultJudge:{provider:'local',model:'m'}});
  const {cli,write}=await setup(t);
  await write([request('order')]);
  await assert.rejects(cli('run','--judge-api-key-env','UNSET_JUDGE_KEY'),/UNSET_JUDGE_KEY is not set/);
});

// feature: cliFlags/tunnel cliFlags/expose cliFlags/tunnel-token
test('tunnel options bind an origin, a token and a local port',async t=>{
  await setup(t);
  Object.assign(process.env,{SHOP:'https://shop.example',SHOP_TOKEN:'session-token'});
  t.after(()=>{delete process.env.SHOP;delete process.env.SHOP_TOKEN;});
  assert.deepEqual({...cliTunnels(['shop=SHOP'])},{shop:'https://shop.example'});
  assert.deepEqual({...cliTunnels(['shop=SHOP'],[],['shop=SHOP_TOKEN'])},{shop:{origin:'https://shop.example',token:'session-token'}});
  const opened=[],loader=()=>({runTunnelClient:options=>opened.push(options)});
  cliTunnels([],['shop=3000'],[],loader).shop();
  assert.deepEqual([opened[0].port,opened[0].host],[3000,'127.0.0.1']);
  for(const [args,error] of [[[['shop=UNSET_SHOP']],/environment binding/],[[['shop=SHOP','shop=SHOP']],/duplicate/],[[[],['shop=70000'],[],loader],/local port/],
    [[[],[],['shop=SHOP_TOKEN']],/matching --tunnel/],[[['shop=SHOP'],[],['shop=UNSET_SHOP']],/credential/]])
    assert.throws(()=>cliTunnels(...args),error);
});

// feature: cliFlags/plugin cliFlags/allow-monitor cliFlags/worker-partition
test('a run loads the named plugin, grants the named monitor and takes its share of the users',async t=>{
  const {dir,cli,write,hits,calls,seen}=await setup(t);
  await write([request('order')]);
  await writeFile('mark.mjs',"export const contributions={hooks:{mark:{events:['beforeRun'],run:()=>{globalThis.tierFlagsSeen.push('plugin');}}}};\n");
  await assert.rejects(cli('run','--plugin','./mark.mjs'),/--trust-tools/);
  await assert.rejects(cli('run','--plugin','./none.mjs','--trust-tools'),/none\.mjs/);
  assert.equal(hits.length,0);
  await cli('run','--plugin','./mark.mjs','--trust-tools');
  assert.deepEqual([hits,seen],[['/order'],['plugin']]);

  await write([request('order')],{monitors:{prometheus:[{label:'queue',metric:'lag',endpoint:'https://metrics.example',query:'lag','token-env':'MODEL_KEY'}]}});
  for(const grant of [[],['--allow-monitor','command']])await assert.rejects(cli('run',...grant),/--allow-monitor prometheus/);
  assert.deepEqual([hits,calls],[[],[]]);
  await cli('run','--allow-monitor','prometheus');
  assert.equal(calls[0],'Bearer model-key');

  await write([{request:{url:'https://shop.example/user-${user.id}',status:200}}],{execution:[{scenario:'a',executor:'http',concurrency:3}]});
  await assert.rejects(cli('run','--frozen','--worker-partition','0/2'),/managed/i);
  await writeFile('assignment.json',JSON.stringify({version:1,scenarios:[{executor:'http',executionIndex:0,scenarioId:'scn-0000000000',
    scenarioRef:'a',artifactStem:'00-scn-0000000000'}]}));
  const managed={MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-1',MAXOPERF_SCENARIO_MANIFEST:join(dir,'assignment.json')};
  t.after(()=>{for(const name of Object.keys(managed))delete process.env[name];});
  for(const [part,users] of [['0/2',['/user-1','/user-3']],['1/2',['/user-2']]]){
    Object.assign(process.env,managed);
    await cli('run','--frozen','--worker-partition',part,'--output','out-'+part[0]);
    assert.deepEqual(hits.sort(),users);
  }
  Object.assign(process.env,managed);
  await assert.rejects(cli('run','--frozen','--worker-partition','2/2'),/partition/);
});

// feature: cliFlags/break
test('a run pauses before the named step and continues or stops on request',async t=>{
  const {dir,write,hits,cli}=await setup(t);
  await write([request('one'),request('two')]);
  const run=async(at,command)=>{
    hits.length=0;
    const input=new PassThrough(),output=new PassThrough(),stop=new AbortController();
    input.end(command+'\n');
    const debug=breakpoints([at],{json:true,signal:stop.signal,abort:()=>stop.abort(),input,output});
    await runJourney(join(dir,'p.yaml'),{directory:join(dir,'out-'+at),signal:stop.signal,debug}).catch(error=>{if(command==='c')throw error;});
    debug.close();
    return [String(output.read()??'').split('\n')[0],hits];
  };
  const paused='{"breakpoint":{"position":"2","action":"request","id":"two"}}';
  assert.deepEqual(await run('two','c'),[paused,['/one','/two']]);
  assert.deepEqual(await run('2','q'),[paused,['/one']]);
  await assert.rejects(cli('run','--break','three'),/three/);
  await assert.rejects(cli('compile','--break','two'),/--break/);
});

// feature: cliFlags/live cliFlags/evaluate-runtime cliFlags/suggest-pages cliFlags/share-page cliFlags/no-share-page
// feature: cliFlags/browser-cdp cliFlags/browser-endpoint
test('browser options are checked before a browser opens',async t=>{
  const {cli,write,seen}=await setup(t),browser={execution:undefined};
  await write([log({site:'live'})],browser);
  await cli('compile');
  assert.deepEqual(seen,[]);
  assert.equal((await cli('compile','--live','--trust-tools')).suggestions,undefined);
  assert.deepEqual(seen,[{site:'live'}]);
  assert.deepEqual((await cli('compile','--live','--trust-tools','--suggest-pages')).suggestions,[]);
  await assert.rejects(cli('compile','--suggest-pages'),/--live/);
  await cli('compile','--live','--trust-tools','--evaluate-runtime',...provider('runtime-'));
  await assert.rejects(cli('compile','--live','--trust-tools',...provider('runtime-')),/do not apply to compile/);
  await assert.rejects(cli('compile','--evaluate-runtime'),/--live/);
  await assert.rejects(cli('run','--live'),/Use compile/);

  await write([{go:'https://shop.example/'},{ai:'Click the Buy button'}],browser);
  await assert.rejects(cli('compile',...provider('compile-')),/Compile it once: miniperf compile/);
  await assert.rejects(cli('compile','--share-page',...provider('compile-')),/Compile it once: miniperf compile/);
  await assert.rejects(cli('compile','--no-share-page',...provider('compile-')),/without --no-share-page/);
  for(const flag of ['--share-page','--no-share-page'])await assert.rejects(cli('plan',flag),/with compile or run/);

  await write([{go:'https://shop.example/'}],browser);
  process.env.SOCKET='ws://127.0.0.1:1';
  t.after(()=>{delete process.env.SOCKET;});
  await assert.rejects(cli('run','--browser-cdp','REMOTE','--browsers','firefox'),/CDP requires Chromium/);
  await assert.rejects(cli('run','--browser-endpoint','SOCKET','--browsers','chrome,firefox'),/remote browser endpoint serves one browser/);
  await assert.rejects(cli('run','--browser-endpoint','REMOTE'),/REMOTE needs a WebSocket browser server URL/);
  await assert.rejects(cli('run','--browser-cdp','SITE'),/SITE needs an HTTP or WebSocket CDP URL/);
  await assert.rejects(cli('run','--browser-cdp','REMOTE','--browser-endpoint','SOCKET'),/one remote browser/);
});

// feature: cliFlags/deterministic cliFlags/baseline cliFlags/update-baseline
test('a deterministic run keeps a named baseline until it is updated',async t=>{
  const {dir,cli,write}=await setup(t);
  await write([request('order')]);
  await assert.rejects(cli('run','--deterministic'),/needs a browser scenario/);
  for(const flags of [['--baseline','main'],['--update-baseline'],['--update-baseline','--baseline','main']])
    await assert.rejects(cli('run',...flags),/only with --deterministic/);
  assert.throws(()=>fileStore(dir,'../main'),/baseline/i);
  const answer=async(text,name,update=false)=>{
    const run=newDeterministicRun('seed',[{method:'GET',url:'https://shop.example/',status:200,headers:{},body:btoa(text)}],{name,store:fileStore(dir,name),update});
    recordedAnswer(run,'GET','https://shop.example/');
    await finishRun(run);
    return run.failures.length;
  };
  assert.deepEqual([await answer('one','main'),await answer('two','main'),await answer('two','other')],[0,1,0]);
  assert.deepEqual([await answer('two','main',true),await answer('two','main')],[0,0]);
});

// feature: cliFlags/check-free
test('--check-free asks for the free allowance and nothing else',async t=>{
  const {cli,write}=await setup(t),asked=[];
  await write([request('order'),paid]);
  const receipt={code:'available',remaining:30,freeRemaining:17,resetAt:new Date(Date.now()+3600000).toISOString()};
  t.mock.method(globalThis,'fetch',async url=>{asked.push(String(url));return Response.json(receipt);});
  assert.equal((await cli('plan')).freeRuntime,undefined);
  assert.equal(asked.length,0);
  const origin='http://127.0.0.1:9';
  assert.deepEqual((await cli('plan','--check-free','--runtime-endpoint',origin)).freeRuntime,{...receipt,initialDecisions:1,peakDemand:1});
  assert.deepEqual(asked,[origin+'/v1/miniperf/runtime/allowance']);
  await assert.rejects(cli('run','--check-free'),/--check-free/);
});

// feature: cliFlags/tests cliFlags/quarantine cliFlags/no-quarantine cliFlags/unquarantine cliFlags/evidence cliFlags/format
test('ci runs the matching files, and a quarantined failure does not fail it',async t=>{
  const {hits,write}=await setup(t);
  await write([request('good')],{},'good.yaml');
  await write([{request:{url:'https://shop.example/bad',status:201}}],{},'bad.yaml');
  // The test runner reports on standard output, so results are read from files and exit codes only.
  const ci=async(...args)=>{hits.length=0;return [await ciCommand(args),[...hits]];};
  assert.deepEqual(await ci('--tests','good.yaml'),[0,['/good']]);
  await assert.rejects(ciCommand(['--tests','none/*.yaml']),/No MiniPerf project files match/);
  const [failed]=await ci('--output','reports','--format','junit');
  assert.ok(failed>0);
  assert.equal((await readdir('reports')).some(name=>name.endsWith('.sarif')),false);
  assert.match((await Promise.all((await readdir('reports')).filter(name=>name.endsWith('.xml')).map(name=>readFile('reports/'+name,'utf8')))).join(),/bad\.yaml/);
  await assert.rejects(ciCommand(['--format','html','--output','reports']),/junit and sarif/);
  await assert.rejects(ciCommand(['--format','junit']),/--output/);
  await writeFile('known.json',JSON.stringify([{id:'bad.yaml',reason:'known',since:'2026-01-01'},{id:'good.yaml',reason:'known',since:'2026-01-01'}]));
  assert.deepEqual(await ci('--quarantine','known.json'),[0,['/bad','/good']]);
  assert.equal((await ci('--quarantine','known.json','--no-quarantine'))[0],failed);
  await assert.rejects(ciCommand(['--quarantine','p.json']),/quarantine/i);
  const release=(id,evidence)=>ciCommand(['--unquarantine',id,'--quarantine','known.json',...evidence?['--evidence',evidence]:[]]);
  await assert.rejects(release('good.yaml'),/--evidence/);
  await assert.rejects(release('bad.yaml','1'),/0 consecutive green runs/);
  await assert.rejects(release('good.yaml','9'),/9 required/);
  assert.equal(await release('good.yaml','2'),0);
  assert.deepEqual(JSON.parse(await readFile('known.json','utf8')).map(row=>row.id),['bad.yaml']);
});
