// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {compileNativeApi,runNativeApi,runJourney,compileJourney} from '@maxoperf/miniperf';

const ai=(id,action,instruction,extra={})=>({id,ai:{mode:'runtime',action,instruction,...extra}});
function source(origin,{iterations=1,calls=5,steps}={}){
  const allow={origins:[origin],methods:['GET','POST'],calls};
  return stringify({version:1,execution:[{executor:'http',scenario:'orders',concurrency:2,iterations}],
    scenarios:{orders:{headers:{'X-Shop':'demo'},steps:steps??[
      {id:'list',request:{url:origin+'/orders',status:200}},
      ai('open','act','Open the newest order',{allow}),
      {...ai('ref','read','The order id'),save:'orderId'},
      ai('paid','assert','The order is paid'),
      ai('note','type','Add the delivery note',{input:'{"note":"leave at the blue door"}',allow}),
      {id:'audit',request:{url:origin+'/audit',status:200,query:{order:'${orderId}'}}},
    ]}}});
}

// feature: stepActions/go
test('native plans validate act, type, read and tools like the built-in runner',()=>{
  const origin='https://shop.example';
  const plan=(steps,extra={})=>stringify({version:1,execution:[{executor:'http',scenario:'a'}],...extra,
    scenarios:{a:{steps:[{id:'r',request:{url:origin+'/x',status:200}},...steps]}}});
  const compile=(steps,extra)=>compileNativeApi(plan(steps,extra),'k6');
  const allow={origins:[origin],calls:1};
  assert.equal(compile([ai('go','act','Go',{allow})]).summary.requests,2);
  assert.equal(compile([ai('go','act','Go',{allow})]).summary.runtimeCalls,1);
  assert.throws(()=>compile([ai('go','act','Go')]),/allow/);
  assert.throws(()=>compile([ai('go','act','Go',{allow:{origins:[origin]}})]),/allow/);
  assert.throws(()=>compile([ai('go','assert','Go',{allow})]),/allow/);
  assert.throws(()=>compile([ai('go','type','Go',{allow})]),/input/);
  assert.throws(()=>compile([ai('go','act','Go',{allow,input:'x'})]),/input/);
  assert.throws(()=>compile([ai('go','type','Go',{allow,input:'password=hunter2'})]),/public literal/);
  assert.throws(()=>compile([ai('go','read','Id')]),/save/);
  assert.throws(()=>compile([{...ai('go','assert','Ok'),save:'x'}]),/save/);
  assert.throws(()=>compile([ai('go','assert','Ok',{tools:['shop.policy']})]),/tools/);
  assert.throws(()=>compile([ai('go','assert','Ok')],{tools:{shop:'shop.mjs'}}),/Unused tools/);
  // A value read after a follow-up to another origin cannot be sent back.
  const wide={origins:[origin,'https://cdn.example'],calls:1};
  assert.throws(()=>compile([ai('go','act','Go',{allow:wide}),{...ai('id','read','Id'),save:'v'},
    {id:'n',request:{url:origin+'/y',status:200,query:{v:'${v}'}}}]),/across origins/);
  // Every engine emits follow-ups, typed input and read values.
  for(const engine of ['k6','locust','jmeter','gatling']){
    const {summary}=compileNativeApi(plan([ai('go','type','Go',{allow,input:'x'}),
      {...ai('id','read','Id'),save:'v'},{id:'n',request:{url:origin+'/y',status:200,query:{v:'${v}'}}}]),engine);
    assert.deepEqual([summary.requests,summary.runtimeCalls],[3,2],engine);
  }
  // Tool grants stay with the host, so every engine accepts them on assertions.
  for(const engine of ['k6','locust','jmeter','gatling'])
    assert.equal(compileNativeApi(plan([ai('go','assert','Ok',{tools:['shop.policy']})],
      {tools:{shop:'shop.mjs'}}),engine).summary.requests,1);
});

async function shop(t,replies={}){
  const hits=[],headers=[];
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const part of req)body+=part;
    hits.push(req.method+' '+req.url+(body?' '+body:''));
    headers.push(req.headers['x-shop']);
    res.setHeader('content-type','application/json');
    if(Object.hasOwn(replies,req.url))return res.end(replies[req.url]);
    if(req.url==='/orders')return res.end('{"newest":"/orders/7"}');
    if(req.url==='/orders/7'&&req.method==='GET')return res.end('{"id":"A-7","state":"paid"}');
    if(req.url==='/orders/7/note')return res.end('{"saved":true}');
    res.end('{}');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {hits,headers,origin:'http://127.0.0.1:'+server.address().port};
}

function model(origin,seen,open=()=>origin+'/orders/7'){
  return {decideApi(instruction,evidence){
    seen.push({instruction,evidence:JSON.stringify(evidence),lookups:evidence.lookups});
    const base={schemaVersion:2,observationId:evidence.observationId};
    if(evidence.mode==='read')return {...base,kind:'value',path:'$.id'};
    if(evidence.mode==='act')return {...base,kind:'request',method:'GET',url:open()};
    if(evidence.mode==='type')return {...base,kind:'request',method:'POST',url:origin+'/orders/7/note'};
    return {...base,kind:'assertion',outcome:'pass'};
  }};
}

// Some engines stop the process. Others finish with a failed result. Neither passes.
const passed=running=>running.then(result=>result.ok,()=>false);

// A qualification job names its engines and must not skip them.
const selected=process.env.MINIPERF_TEST_HTTP_DRIVERS?.split(',');
const engines={
  k6:process.env.MINIPERF_K6_PATH,
  locust:process.env.MINIPERF_LOCUST_PATH,
  jmeter:process.env.MINIPERF_JMETER_PATH,
  gatling:process.env.MINIPERF_GATLING_PROJECT||
    (process.env.MINIPERF_GATLING_PATH&&process.env.MINIPERF_GATLING_MAVEN_REPOSITORY),
};
// feature: aiKeys/allow toolKeys/functions errorCodes/RUNTIME_AI_CALL_BUDGET_EXCEEDED
// feature: errorCodes/RUNTIME_AI_REQUEST_DENIED
for(const [engine,available] of Object.entries(engines)){
  if(selected&&!selected.includes(engine))continue;
  const real={skip:!selected&&!available,timeout:300000};
  const run=(yaml,provider,extra={},runtime={})=>runNativeApi(yaml,engine,{
    signal:AbortSignal.timeout(120000),allowGenerated:true,...extra,
    runtime:{allowRuntime:true,maxCalls:100,provider,...runtime}});

  test(engine+' sends reviewed follow-ups, types input and reuses a read value',real,async t=>{
    const {hits,headers,origin}=await shop(t),seen=[],samples=[];
    const result=await run(source(origin),model(origin,seen),{sample:row=>samples.push(row)});
    assert.deepEqual(result.observed,{requests:8,failed:0});
    assert.deepEqual(result.runtime,{passed:8,failed:0,errors:0});
    assert.equal(result.ok,true);
    const count=text=>hits.filter(hit=>hit===text).length;
    assert.equal(count('GET /orders'),2);
    assert.equal(count('GET /orders/7'),2);
    assert.equal(count('POST /orders/7/note {"note":"leave at the blue door"}'),2);
    assert.equal(count('GET /audit?order=A-7'),2);
    assert.equal(hits.length,8);
    assert.deepEqual(headers,Array(8).fill('demo'));
    assert.deepEqual(samples.map(row=>row.label).sort(),
      ['audit','audit','list','list','note','note','open','open']);
    assert.ok(seen.every(call=>!call.evidence.includes('blue door')),'the model never sees the input');
    // The assertion reads the response of the follow-up, not the listed one.
    assert.ok(seen.filter(call=>call.instruction==='The order is paid')
      .every(call=>call.evidence.includes('A-7')));
  });

  test(engine+' never sends a request outside allow',real,async t=>{
    const {hits,origin}=await shop(t),other=await shop(t),receipts=[];
    assert.equal(await passed(run(source(origin),model(origin,[],()=>other.origin+'/orders/7'),{},
      {onReceipt:row=>receipts.push(row)})),false);
    assert.equal(other.hits.length,0);
    assert.ok(hits.every(hit=>hit==='GET /orders'));
    assert.ok(receipts.some(row=>row.reasonCode==='RUNTIME_AI_REQUEST_DENIED'));
    assert.ok(receipts.every(row=>row.choice===undefined));
  });

  test(engine+' spends the per-user call budget once across iterations',real,async t=>{
    const {hits,origin}=await shop(t),receipts=[];
    assert.equal(await passed(run(source(origin,{iterations:2,steps:[
      {id:'list',request:{url:origin+'/orders',status:200}},
      ai('open','act','Open the newest order',{allow:{origins:[origin],calls:1}}),
    ]}),model(origin,[]),{},{onReceipt:row=>receipts.push(row)})),false);
    const followed=hits.filter(hit=>hit==='GET /orders/7').length;
    assert.ok(followed>=1&&followed<=2,'one follow-up per user at most');
    assert.ok(receipts.some(row=>row.reasonCode==='RUNTIME_AI_CALL_BUDGET_EXCEEDED'&&row.decisions===0));
  });

  test(engine+' runs the same runtime actions from a pinned journey driver',real,async t=>{
    const {hits,origin}=await shop(t),seen=[];
    const root=await mkdtemp(join(tmpdir(),'native-journey-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    await writeFile(join(root,'shop.mjs'),'export function policy(){return {window:"two days"};}\n');
    const file=join(root,'orders.yaml');
    const doc={version:1,execution:[{executor:'http',driver:engine,scenario:'orders',concurrency:1,iterations:1}],
      tools:{shop:{module:'shop.mjs',functions:{policy:{ai:true}}}},
      scenarios:{orders:{steps:[
        {request:{url:origin+'/orders',status:200}},
        ai('open','act','Open the newest order',{allow:{origins:[origin],calls:1}}),
        {...ai('ref','read','The order id'),save:'orderId'},
        ai('note','type','Add the delivery note',{input:'leave at the blue door',allow:{origins:[origin],methods:['POST'],calls:1}}),
        ai('ok','assert','Delivery matches policy',{tools:[{call:'shop.policy'}]}),
        {request:{url:origin+'/audit',status:200,query:{order:'${orderId}'}}},
      ].map(({id,...step})=>step)}}};
    await writeFile(file,stringify(doc));
    const signal=AbortSignal.timeout(120000);
    await compileJourney(file,{signal,trustTools:true});
    const options={signal,directory:join(root,'out'),allowGenerated:true,runtimeProvider:model(origin,seen)};
    await assert.rejects(runJourney(file,options),/trust-tools/);
    assert.equal(hits.length,0);
    const result=await runJourney(file,{...options,trustTools:true});
    assert.equal(result.failed,0);
    assert.deepEqual(hits,['GET /orders','GET /orders/7','POST /orders/7/note leave at the blue door','GET /audit?order=A-7']);
    assert.equal(seen.at(-1).lookups[0].name,'shop.policy');
  });

  test(engine+' gives a decision its trusted project tools',real,async t=>{
    const {hits,origin}=await shop(t),seen=[];
    const root=await mkdtemp(join(tmpdir(),'native-tools-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    await writeFile(join(root,'shop.mjs'),'export function policy(){return {window:"two days"};}\n');
    const yaml=stringify({version:1,execution:[{executor:'http',scenario:'a'}],
      tools:{shop:{module:'shop.mjs',functions:{policy:{ai:true}}}},
      scenarios:{a:{steps:[{id:'list',request:{url:origin+'/orders',status:200}},
        ai('ok','assert','Delivery matches policy',{tools:[{call:'shop.policy'}]})]}}});
    await assert.rejects(run(yaml,model(origin,seen)),/trust-tools/);
    assert.equal(hits.length,0);
    const result=await run(yaml,model(origin,seen),{trustTools:{root}});
    assert.equal(result.ok,true);
    assert.equal(seen.length,1);
    assert.equal(seen[0].lookups[0].name,'shop.policy');
    assert.deepEqual(seen[0].lookups[0].result,{window:'two days'});
  });

  // Bug: the native runner built its tool registry without the tunnel bindings.
  test(engine+' reaches a tunnel-backed MCP tool for a decision',real,async t=>{
    const {origin}=await shop(t),seen=[];
    const sessions=new Map();let calls=0;
    const mcp=createServer(async(req,res)=>{
      const id=req.headers['mcp-session-id'];
      let transport=id&&sessions.get(id);
      if(!transport){
        const server=new McpServer({name:'fixture',version:'1'});
        server.registerTool('lookup',{},()=>{calls++;return {content:[{type:'text',text:'book'}]};});
        transport=new StreamableHTTPServerTransport({sessionIdGenerator:()=>crypto.randomUUID(),onsessioninitialized:sid=>sessions.set(sid,transport)});
        await server.connect(transport);
      }
      void transport.handleRequest(req,res);
    });
    mcp.listen(0,'127.0.0.1');await once(mcp,'listening');
    t.after(()=>{mcp.closeAllConnections();mcp.close();});
    const root=await mkdtemp(join(tmpdir(),'native-tunnel-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const yaml=stringify({version:1,execution:[{executor:'http',scenario:'a'}],
      tools:{stock:{mcp:'api',functions:{lookup:{ai:true}}}},mcp:{servers:{api:{tunnel:'stock',path:'/mcp'}}},
      scenarios:{a:{steps:[{id:'list',request:{url:origin+'/orders',status:200}},
        ai('ok','assert','Stock matches',{tools:[{call:'stock.lookup'}]})]}}});
    const result=await run(yaml,model(origin,seen),{trustTools:{root},tunnel:{stock:'http://127.0.0.1:'+mcp.address().port}});
    assert.equal(result.ok,true);
    assert.equal(calls,1);
    assert.equal(seen[0].lookups[0].name,'stock.lookup');
  });

  // The follow-up is the last step, so no later evaluation can catch its size.
  for(const [kind,big] of [['ASCII','x'.repeat(40000)],['multibyte','\u00e9'.repeat(17000)]]){
    test(engine+' fails an oversized '+kind+' follow-up response',real,async t=>{
      const {hits,origin}=await shop(t,{'/big':big});
      const yaml=source(origin,{steps:[{id:'list',request:{url:origin+'/orders',status:200}},
        ai('open','act','Open the newest order',{allow:{origins:[origin],calls:1}})]});
      assert.equal(await passed(run(yaml,model(origin,[],()=>origin+'/big'))),false);
      assert.ok(hits.includes('GET /big'),'the follow-up was sent');
    });
  }

  test(engine+' masks a type input only from its type step on',real,async t=>{
    // Short enough to stay out of the plan-wide echo set.
    const {hits,origin}=await shop(t,{'/orders':'{"newest":"/orders/7","unit":"zq"}','/orders/7/note':'{"echo":"zq"}'});
    const seen=[];
    const yaml=source(origin,{steps:[{id:'list',request:{url:origin+'/orders',status:200}},
      ai('unit','assert','The order unit is zq'),
      ai('note','type','Set the unit',{input:'zq',allow:{origins:[origin],methods:['POST'],calls:1}}),
      ai('saved','assert','The unit was saved'),
    ]});
    const result=await run(yaml,model(origin,seen));
    assert.deepEqual(result.runtime,{passed:6,failed:0,errors:0});
    assert.equal(result.ok,true);
    assert.equal(hits.filter(hit=>hit==='POST /orders/7/note zq').length,2);
    for(const call of seen){
      const {body}=JSON.parse(call.evidence).response;
      if(call.instruction==='The order unit is zq')assert.match(body,/"zq"/,'an unsent input stays visible');
      if(call.instruction==='The unit was saved')assert.doesNotMatch(body,/zq/,'the echo is masked');
    }
  });

  test(engine+' keeps cross-origin follow-ups free of project headers',real,async t=>{
    const {origin}=await shop(t),other=await shop(t);
    const yaml=source(origin,{iterations:2,steps:[{id:'list',request:{url:origin+'/orders',status:200}},
      ai('open','act','Open the newest order',{allow:{origins:[origin,other.origin],calls:2}})]});
    const result=await run(yaml,model(origin,[],()=>other.origin+'/orders/7'));
    assert.equal(result.ok,true);
    assert.deepEqual(other.headers,Array(4).fill(undefined));
  });
}
