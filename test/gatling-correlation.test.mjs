// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { generateGatlingSimulation } from '../dist/executors/classic/gatling-generated.js';
import { expected, journey, witness } from './fixtures/gatling-grammar.mjs';

const cli = resolve('dist/cli.js');
const run = promisify(execFile);
const bundle = process.env.MINIPERF_GATLING_PROJECT;
const live = {skip:bundle ? false : 'requires the offline Gatling Maven bundle', timeout:120_000};

async function execute(t, scenarios, iterations = 1) {
  const cwd = await mkdtemp(join(tmpdir(),'gatling-correlation-'));
  t.after(() => rm(cwd,{recursive:true,force:true}));
  const artifacts = join(cwd,'artifacts');
  const config = {
    settings:{'artifacts-dir':artifacts}, modules:{gatling:{path:bundle ? join(bundle,'mvnw') : 'missing-mvn'}},
    execution:[{executor:'gatling',scenario:'journey',iterations}], scenarios,
    reporting:[{module:'passfail',criteria:['fail>0%, continue as failed']}],
  };
  await writeFile(join(cwd,'scenario.yml'),stringify(config));
  try {
    await run(process.execPath,[cli,'-n','scenario.yml'],{cwd,timeout:100_000});
    return {code:0, artifacts};
  } catch (error) {
    let output = error.stdout + error.stderr;
    const nativeDir = (await readdir(artifacts)).find(name => name.startsWith('gatling-'));
    if (nativeDir) for (const name of ['stdout.log','stderr.log']) {
      output += await readFile(join(artifacts,nativeDir,name),'utf8').catch(()=> '');
    }
    return {code:error.code, output, artifacts};
  }
}

async function records(artifacts, file) {
  return (await readFile(join(artifacts,file),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
}

function nestedAssignments(address) {
  return {
    journey:{'default-address':address, 'store-cache':false, requests:[
      {url:'/root/ticket', 'extract-jsonpath':{ticket:'order.id'}},
      {'set-variables':{stage:'start'}},
      {'include-scenario':'checkout'},
      {url:'/done/${ticket}/${stage}', headers:{'X-Region':'#{region}'}},
    ]},
    checkout:{requests:[
      {url:'/before/${ticket}/${stage}'},
      {'include-scenario':'payment'},
      {url:'/after/${ticket}/${stage}'},
    ]},
    payment:{requests:[{'set-variables':{stage:'paid',region:'domestic'}}]},
  };
}

test('generated Gatling applies nested assignments in the calling session at the include site', async () => {
  const scenarioCatalog = nestedAssignments('http://localhost');
  const source = await generateGatlingSimulation(scenarioCatalog.journey,{scenarioCatalog},[],{enabled:false});
  // Decode the generator's data literals to inspect the Java DSL in execution order.
  const decoded = source.replace(/text\("([a-zA-Z0-9+/=]*)"\)/g, (_,encoded) =>
    JSON.stringify(Buffer.from(encoded,'base64').toString()));
  assert.deepEqual(decoded.match(/\.(?:saveAs|set|httpRequest|header)\([^)]+\)/g), [
    '.httpRequest("GET", "http://localhost/root/ticket")',
    '.saveAs("ticket")',
    '.set("stage", "start")',
    '.httpRequest("GET", "http://localhost/before/#{ticket}/#{stage}")',
    '.set("stage", "paid")',
    '.set("region", "domestic")',
    '.httpRequest("GET", "http://localhost/after/#{ticket}/#{stage}")',
    '.httpRequest("GET", "http://localhost/done/#{ticket}/#{stage}")',
    '.header("X-Region", "#{region}")',
  ]);
});

test('a nested assignment replaces a feeder value only after earlier requests check for missing columns',async () => {
  const scenarioCatalog = nestedAssignments('http://localhost');
  scenarioCatalog.journey.requests.splice(1,1); // The feeder supplies the initial stage.
  const feeders = [{resource:'orders.csv', columns:['stage'], delimiter:',', loop:true}];
  const source = await generateGatlingSimulation(scenarioCatalog.journey,{scenarioCatalog},feeders,{enabled:false});
  assert.deepEqual(source.match(/crashLoadGeneratorIf|\.httpRequest|\.set\(/g), [
    '.httpRequest', 'crashLoadGeneratorIf', '.httpRequest', '.set(', '.set(', '.httpRequest', '.httpRequest',
  ]);
});

test('generated Gatling sends captured and reassigned values after nested includes on every iteration',live,async t => {
  const server = await witness();
  t.after(server.close);
  const {code, output} = await execute(t,nestedAssignments(server.address),2);
  assert.equal(code,0,output);
  assert.deepEqual(server.seen.map(hit=>[hit[1],hit[3]]),[1,2].flatMap(n=>[
    ['/root/ticket',''],[`/before/ticket${n}/start`,''],[`/after/ticket${n}/paid`,''],[`/done/ticket${n}/paid`,'domestic'],
  ]));
});

test('included assignments obey the same validation and forward-reference rules as caller assignments',async () => {
  for (const [requests,message] of [
    [[{url:'/${later}'},{'set-variables':{later:'yes'}}], /Unknown Gatling session variable: later/],
    [[{'set-variables':{stage:1}}], /simple keys and string values/],
    [[{'set-variables':{stage:'${ticket}'}}], /Unsupported Gatling dynamic expression/],
    [[{'set-variables':{stage:'paid'},url:'/never'}], /Unsupported Gatling set-variables block: url/],
  ]) {
    const scenarioCatalog = nestedAssignments('http://localhost');
    scenarioCatalog.payment.requests = requests;
    await assert.rejects(generateGatlingSimulation(scenarioCatalog.journey,{scenarioCatalog},[],{enabled:false}),message);
  }
});

test('generated Gatling correlates four response formats across nested includes and iterations', live, async t => {
  const server = await witness();
  t.after(server.close);
  const {code, output, artifacts} = await execute(t,journey(server.address),2);
  assert.equal(code,0,output);
  assert.deepEqual(server.seen,expected);
  const kpis = await records(artifacts,'maxoperf-kpis.ldjson');
  for (const label of ['ticket','pin','xml','html','receipt','COMBINED']) {
    const rows = kpis.filter(row => row.sample_kind === 'transaction' && row.outcome === 'all' && row.label === label);
    assert.equal(rows.reduce((n,row) => n + row.count,0),label === 'COMBINED' ? 10 : 2);
    assert.equal(rows.reduce((n,row) => n + row.fail,0),0);
  }
});

test('generated Gatling records a mandatory extractor miss and continues the independent request', live, async t => {
  const server = await witness();
  t.after(server.close);
  const {code,output,artifacts} = await execute(t,{journey:{'default-address':server.address,requests:[
    {url:'/root/ticket',label:'unmatched','extract-regexp':{id:{regexp:'absent=(.+)',default:''}}},
    {url:'/dependent/${id}',label:'dependent'},
    {url:'/independent',label:'independent'},
  ]}});
  assert.equal(code,3,output);
  assert.deepEqual(server.seen.map(hit=>hit[1]),['/root/ticket','/independent']);
  const errors = await records(artifacts,'maxoperf-errors.ldjson');
  assert.equal(errors.filter(row=>row.label === 'unmatched' && row.errorType === 'assertion').reduce((n,row)=>n+row.sample_count,0),1);
});

test('generated Gatling retrieves embedded images with an empty filter and ignores filters when retrieval is disabled', live, async t => {
  for (const [retrieve,filter,paths] of [[true,'',['/page','/pencil.png']],[false,'.*pencil.*',['/page']]]) {
    const server = await witness();
    t.after(server.close);
    const {code, output, artifacts} = await execute(t,{journey:{'default-address':server.address,
      'retrieve-resources':retrieve,'retrieve-resources-regex':filter, headers:{'X-Client':'shop'},
      requests:[{url:'/page',label:'catalog page'}]}});
    assert.equal(code,0,output);
    assert.deepEqual(server.seen.map(hit=>[hit[1],hit[2]]),paths.map(path=>[path,'shop']));
    const rows = await records(artifacts,'maxoperf-kpis.ldjson');
    assert.equal(rows.filter(row=>row.sample_kind==='transaction' && row.outcome==='all' && row.label==='COMBINED').reduce((n,row)=>n+row.count,0),paths.length);
  }
});

test('generated Gatling substitutes captured JSON fields and checks numeric body text and literal status', live, async t => {
  const server = await witness();
  t.after(server.close);
  const post = label => ({url:'/checkout/' + label,label,method:'POST',headers:{'Content-Type':'application/json'},
    body:{ticket:'${ticket}',items:['${ticket}',2]}, assert:[
      {subject:'http-code',regexp:true,contains:label === 'wrong-code' ? 202 : 201},
      {subject:'body',contains:label === 'wrong-body' ? 999 : 123},
    ]});
  const result = await execute(t,{journey:{'default-address':server.address,requests:[
    {url:'/root/ticket', 'extract-jsonpath':{ticket:{jsonpath:'order.id',default:'missing'}}},
    post('good'), post('wrong-code'), post('wrong-body'),
  ]}});
  assert.equal(result.code,3,result.output);
  assert.deepEqual(server.seen.map(hit=>hit[1]),['/root/ticket','/checkout/good','/checkout/wrong-code','/checkout/wrong-body']);
  for (const hit of server.seen.slice(1)) assert.deepEqual(JSON.parse(hit[4]),{ticket:'ticket1',items:['ticket1',2]});
  const kpis = await records(result.artifacts,'maxoperf-kpis.ldjson');
  for (const label of ['good','wrong-code','wrong-body']) {
    const rows = kpis.filter(row=>row.sample_kind==='transaction' && row.outcome==='all' && row.label===label);
    assert.equal(rows.reduce((n,row)=>n+row.count,0),1);
    assert.equal(rows.reduce((n,row)=>n+row.fail,0),Number(label!=='good'));
  }
  const errors = await records(result.artifacts,'maxoperf-errors.ldjson');
  assert.ok(errors.some(row=>row.label==='wrong-code' && row.errorType==='assertion' && row.responseCode==='201'));
  assert.ok(errors.some(row=>row.label==='wrong-body' && row.errorType==='assertion'));
});

test('generated Gatling reports unknown and recursive includes and unsupported controllers and header checks', async t => {
  const server = await witness();
  t.after(server.close);
  for (const [requests, includes, message] of [
    [[{'include-scenario':'missing'}],{},/Unknown Gatling include-scenario: missing/],
    [[{'include-scenario':'other'}],{other:{requests:[{'include-scenario':'other'}]}},/Recursive Gatling include-scenario: other -> other/],
    [[{loop:2, do:['/never']}],{},/Unsupported generated request fields: loop, do/],
    [[{url:'/never',assert:[{contains:'body'},{subject:'headers',contains:'X-Test'}]}],{},/Unsupported Gatling header assertion/],
  ]) {
    const result = await execute(t,{journey:{'default-address':server.address,requests},...includes});
    assert.notEqual(result.code,0);
    assert.match(result.output,message);
  }
  const filter = await execute(t,{journey:{'default-address':server.address,'retrieve-resources':true,
    'retrieve-resources-regex':'.*pencil.*', requests:['/page']}});
  assert.notEqual(filter.code,0);
  assert.match(filter.output,/Unsupported Gatling retrieve-resources-regex.*BlackList and WhiteList/);
  assert.deepEqual(server.seen,[]);
});

test('Gatling truncates numeric rates but rejects fractional text and zero targets',async()=>{
  const generate=throughput=>generateGatlingSimulation({requests:['https://example.test/']},
    {throughput,'ramp-up':'250ms','hold-for':'1s'},[],{enabled:false});
  const source=await generate(1.75);
  assert.ok(source.includes('reachRps(1).in(Duration.ofMillis(250L))'));
  assert.ok(source.includes('maxDuration(Duration.ofMillis(1250L))'));
  assert.ok(source.includes('forever()'));
  assert.equal(await generate('1'),source);
  for(const rate of ['1.75',0.5,-1,Infinity]) await assert.rejects(generate(rate),/throughput/);
});

test('native API export adds a standalone correlation helper only for correlated steps',async()=>{
  const {gatlingApiExport}=await import('../dist/executors/load/gatling-api-export.js');
  const step={id:'read',method:'GET',url:'http://127.0.0.1/read',status:200,assertions:[]};
  const plan={scenario:'Orders',users:2,iterations:2,steps:[step]};
  assert.deepEqual(Object.keys(gatlingApiExport(plan,5000)),['MiniPerfSimulation.java']);
  const correlated={...plan,steps:[{...step,extract:{item:['book','id']}},{...step,id:'find',query:{id:'item'}}]};
  const files=gatlingApiExport(correlated,5000);
  assert.deepEqual(Object.keys(files).sort(),['MiniPerfCorrelation.java','MiniPerfSimulation.java','logback.xml']);
  assert.deepEqual(gatlingApiExport(correlated,5000),files);
  assert.doesNotMatch(JSON.stringify(files),/MINIPERF_RUNTIME|MiniPerfRuntime/);
});

test('native API export isolates rotating values, encodes query data and skips consumers on extraction errors',live,async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {gatlingApiLaunch}=await import('../dist/executors/load/gatling-api-launch.js');
  const {compileNativeApi}=await import('../dist/journey/api-native-export.js');
  const {startApiRuntimeBridge}=await import('../dist/journey/api-runtime-bridge.js');
  const cwd=await mkdtemp(join(tmpdir(),'gatling-native-correlation-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const users=new Map(),received=[],expected=[],receipts=[];
  const server=createServer((req,res)=>{
    const url=new URL(req.url,'http://fixture');
    const user=req.headers.cookie?.split('=')[1]??'user-'+(users.size+1);
    res.setHeader('content-type','application/json; charset=utf-8');
    if(url.pathname==='/issue'){
      const turn=(users.get(user)??0)+1;
      users.set(user,turn);
      res.setHeader('set-cookie','worker='+user+'; Path=/');
      const id='rotated-private-'+user+'-'+turn+' +/%2F?&extra=x#🦉';
      if(turn===6)return res.end('{"orders":[{"id":"duplicate","id":"second"}]}');
      if(turn===7)return res.end('{"orders":[{"id":"extra"}]} []');
      if(turn===8)return res.end('{"orders":[{"id":"large"}]}'.padEnd(32769,' '));
      if(turn===9)return res.end(Buffer.concat([Buffer.from('{"orders":[{"id":"'),Buffer.from([255]),Buffer.from('"}]}')]));
      if(turn===10)return res.end('{"orders":[]}');
      if(turn===11)return res.end('{"orders":{"0":{"id":"not-an-array"}}}');
      if(turn===12)return res.end('{"orders":[["not-an-object"]]}');
      const value=turn===13?user.padEnd(4096,'x'):[id,undefined,123,'','é'.repeat(2049)][turn-1];
      if(turn===1||turn===13)expected.push([user,value]);
      return res.end(JSON.stringify({orders:[{id:value},{id:"wrong-index"}]}).padEnd(turn===13?32768:0,' '));
    }
    received.push([user,url.pathname,[...url.searchParams]]);
    res.end('{"ok":true}');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const scenario='Orders';
  const yaml=stringify({
    version:1,execution:[{executor:'http',scenario,concurrency:2,iterations:13}],
    scenarios:{Orders:{steps:[
      {id:'issue',request:{url:base+'/issue',status:200,extract:{ticket:'$.orders[0].id'}}},
      {id:'check',request:{url:base+'/check?fixed=1',status:200,query:{orderId:'${ticket}'}}},
      {id:'review',mode:'runtime',ai:'Was the order accepted?'},
    ]}},
  });
  const {files,summary,steps}=compileNativeApi(yaml,'gatling',5000);
  for(const [name,source] of Object.entries(files))await writeFile(join(cwd,name),source);
  const bridge=await startApiRuntimeBridge({signal:t.signal,allowRuntime:true,maxCalls:4,maxCallsPerUser:2,parallelism:4,
    steps,
    provider:{async decideApi(_,evidence){return {kind:'assertion',schemaVersion:2,observationId:evidence.observationId,outcome:'pass'};}},
    onReceipt:r=>receipts.push(r),
  });
  t.after(()=>bridge.close());
  const outputs=[];
  const observed=await gatlingApiLaunch({cwd,summary,signal:t.signal,async run(binary,args,options={}){
    const env={PATH:process.env.PATH,JAVA_HOME:process.env.JAVA_HOME,HOME:cwd,TMPDIR:cwd,...options.env,
      ...(options.grant?bridge.environment:{})};
    const out=await run(binary,args,{cwd:options.cwd??cwd,env,signal:t.signal,timeout:30000})
      .then(result=>({...result,code:0}),err=>err);
    outputs.push(out.stdout+out.stderr);
    return out.code;
  }});
  assert.deepEqual(observed,{requests:30,failed:22});
  assert.deepEqual([...users.values()],[13,13]);
  assert.deepEqual(received.sort(),expected.map(([user,id])=>[user,'/check',[['fixed','1'],['orderId',id]]]).sort());
  assert.deepEqual(receipts.map(r=>[r.vu,r.iteration]).sort(),[[1,0],[1,12],[2,0],[2,12]]);
  const [results]=await readdir(join(cwd,'results'));
  const log=await readFile(join(cwd,'results',results,'simulation.log'));
  assert.ok(!log.includes('rotated-private-'));
  assert.ok(!outputs.some(text=>text.includes('rotated-private-')));
});
