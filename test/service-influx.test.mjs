// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {ResultAggregator} from '../dist/results.js';
import {createInfluxReporter} from '../dist/services/influx.js';
async function fixture(t) {
  const calls=[];let failure=false;
  const server=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;calls.push({url:req.url,headers:req.headers,method:req.method,body});res.statusCode=failure?503:204;res.end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {calls,fail:()=>failure=true,port:server.address().port};
}
test('Influx writes authenticated measured points and labels with precise escaping',async t=>{
  const f=await fixture(t), results=new ResultAggregator();
  results.add({timestampMs:1000,scenarioId:'scn-0000000001',executor:'fixture',label:'checkout, cart',sampleKind:'transaction',outcome:'passed',elapsedMs:100,bytes:12,concurrency:1,partitionId:'runner-1'});
  const reporter=createInfluxReporter({application:'my app'},{host:'127.0.0.1',port:f.port,database:'results',measurement:'perf data',username:'user',password:'secret'},results);
  await reporter.flush();await reporter.flush();
  assert.deepEqual(f.calls.map(c=>c.method),['GET','POST']);
  assert.equal(f.calls[1].url,'/write?db=results&precision=s');
  assert.equal(f.calls[1].headers.authorization,`Basic ${Buffer.from('user:secret').toString('base64')}`);
  assert.match(f.calls[1].body,/perf\\ data,transaction=checkout\\,\\ cart,status=all,application=my\\ app count=1,avg=0\.1,pct0\.0=0\.1,pct50\.0=0\.1,pct90\.0=0\.1,pct95\.0=0\.1,pct99\.0=0\.1,pct99\.9=0\.1,pct100\.0=0\.1 1/);
});
test('Influx fails visibly on refused connection and retains single finalization',async t=>{
  const f=await fixture(t),results=new ResultAggregator();f.fail();
  results.add({timestampMs:1000,scenarioId:'s',executor:'fixture',label:'x',sampleKind:'transaction',outcome:'passed',elapsedMs:1});
  const reporter=createInfluxReporter({}, {host:'127.0.0.1',port:f.port,database:'d',measurement:'m'},results);
  await assert.rejects(reporter.flush(),/503/);await assert.rejects(reporter.flush(),/503/);assert.equal(f.calls.length,1);
});

const sample=(second,fields={})=>({timestampMs:second*1000,scenarioId:'cart',executor:'fixture',label:'pay',
  sampleKind:'transaction',outcome:'passed',elapsedMs:100,bytes:12,concurrency:1,partitionId:'runner-1',...fields});
const settings=f=>({host:'127.0.0.1',port:f.port,database:'results',measurement:'perf',application:'default'});

// integration feature: modules/influxdb-reporter
test('Influx pings before execution, drains closed seconds, corrects late arrivals and flushes once',async t=>{
  const f=await fixture(t), results=new ResultAggregator();
  let now=3000;
  const reporter=createInfluxReporter({application:'shop'},settings(f),results,fetch,[50,99.9],()=>now);
  await reporter.prepare();
  assert.deepEqual(f.calls.map(c=>c.url),['/ping']);
  results.add(sample(1));results.add(sample(2,{outcome:'failed_error_code',error:{code:'503',message:'offline'},elapsedMs:200}));
  results.add(sample(3));
  assert.equal(await reporter.check(),false);
  assert.deepEqual(f.calls[1].body.trim().split('\n').sort(),[
    'perf,transaction=all,status=all,application=shop meanAT=1 2',
    'perf,transaction=all,status=all,application=shop rb=24 2',
    'perf,transaction=pay,status=all,application=shop count=1,avg=0.1,pct50.0=0.1,pct99.9=0.1 1',
    'perf,transaction=pay,status=all,application=shop count=1,avg=0.2,pct50.0=0.2,pct99.9=0.2 2',
    'perf,transaction=pay,status=ok,application=shop count=1 1',
    'perf,transaction=pay,status=ko,application=shop,responseCode=503,responseMessage=offline count=1 2'
  ].sort());
  results.add(sample(1));now=32000;await reporter.check();assert.equal(f.calls.length,2);
  now=33000;await reporter.check();
  assert.match(f.calls[2].body,/count=2,avg=0.1,.* 1\n/);
  assert.match(f.calls[2].body,/rb=48 3\n/);
  assert.doesNotMatch(f.calls[2].body,/ 2\n/);
  results.add(sample(4));
  await Promise.all([reporter.flush(),reporter.flush()]);
  assert.equal(f.calls.length,4);
  assert.ok(f.calls[3].body.trim().split('\n').every(line=>line.endsWith(' 4')));
  assert.match(f.calls[3].body,/rb=60 4/);
  if(process.env.MINIPERF_INFLUX_RECEIPT){
    const {writeFile}=await import('node:fs/promises');
    await writeFile(process.env.MINIPERF_INFLUX_RECEIPT,JSON.stringify(f.calls.map(({url,method,body})=>({url,method,body}))));
  }
});

test('Influx omits zero cumulative gauges, disabled percentiles and empty writes',async t=>{
  const f=await fixture(t),results=new ResultAggregator();
  const reporter=createInfluxReporter({percentiles:false},settings(f),results);
  await reporter.prepare();await reporter.check();
  results.add(sample(1,{bytes:0,concurrency:0}));
  await reporter.flush();
  assert.equal(f.calls.length,2);
  assert.doesNotMatch(f.calls[1].body,/meanAT|rb=|pct/);
  assert.match(f.calls[1].body,/application=default/);
});

test('both spellings of disabled Influx reporting prevent all network activity',async t=>{
  const {compileConfig}=await import('../dist/config.js');
  const f=await fixture(t), results=new ResultAggregator();results.add(sample(1));
  for(const key of ['sendData','send-data']){
    const {config}=await compileConfig(['run.yaml'],{readSource:async()=>({path:'run.yaml',content:
      `reporting:\n  - module: influxdb-reporter\n    ${key}: false\n`})});
    const reporter=createInfluxReporter(config.reporting[0],settings(f),results);
    await reporter.prepare();await reporter.check();await reporter.flush();
  }
  assert.equal(f.calls.length,0);
});

test('a failed live write is surfaced once and never retried during cleanup',async t=>{
  const f=await fixture(t),results=new ResultAggregator();results.add(sample(1));
  const reporter=createInfluxReporter({},settings(f),results);
  await reporter.prepare();f.fail();
  await assert.rejects(reporter.check(),/write failed \(503\)/);
  await assert.rejects(reporter.flush(),/write failed \(503\)/);
  assert.equal(f.calls.length,2);
});

// feature: modules/influxdb-reporter
test('documented YAML runs via the CLI and a rejected ping prevents startup',async t=>{
  const {mkdtemp,readFile,writeFile,rm,access}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join,resolve}=await import('node:path');
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const f=await fixture(t),dir=await mkdtemp(join(tmpdir(),'influx-cli-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const guide=await readFile(new URL('../docs/influxdb-reporter.md',import.meta.url),'utf8');
  const yaml=guide.split('## Send transaction metrics to InfluxDB')[1].split('```yaml')[1].split('```')[0];
  await writeFile(join(dir,'data.jtl'),'timeStamp,label,responseCode,elapsed,bytes,Latency,Connect,allThreads,success,responseMessage\n1700000000000,pay,200,100,10,5,0,1,true,OK\n');
  const config=yaml.replace('port: 8086','port: '+f.port);
  const run=()=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','run.yaml'],{cwd:dir,env:{...process.env,HOME:dir},timeout:15000});
  await writeFile(join(dir,'run.yaml'),config);
  await run();
  assert.match(f.calls[1].body,/transaction=pay,status=all,application=shop count=1,avg=0\.1,pct50\.0=0\.1,pct99\.9=0\.1 1700000000/);
  // Two enabled declarations must produce just one ping and one write.
  await writeFile(join(dir,'run.yaml'),config+'\n  - module: influxdb-reporter\n    runAt: local\n    application: merged\n');
  await run();
  assert.deepEqual(f.calls.map(c=>c.method),['GET','POST','GET','POST']);
  assert.match(f.calls[3].body,/transaction=pay,status=all,application=merged count=1/);
  const startup='\nservices:\n  - module: shellexec\n    startup: echo started > ran.txt\n';
  f.fail();
  await writeFile(join(dir,'run.yaml'),config+startup);
  await assert.rejects(run(),error=>/Influx connection failed/.test(error.stdout+error.stderr));
  await assert.rejects(access(join(dir,'ran.txt')),{code:'ENOENT'});
  await writeFile(join(dir,'run.yaml'),config.replace('sendData: true','sendData: false')+startup);
  await run();
  await access(join(dir,'ran.txt'));
  const alias=config.replace('sendData: true','sendData: false').replace('module: influxdb-reporter','module: metrics')
    .replace('  influxdb-reporter:', '  metrics:\n    class: vendor.modules.influxdb_reporter.InfluxdbStatusReporter');
  await writeFile(join(dir,'run.yaml'),alias);
  await run();
  assert.deepEqual(f.calls.map(c=>c.method),['GET','POST','GET','POST','GET']);
});

const points=f=>f.calls.filter(c=>c.url.startsWith('/write')).flatMap(c=>c.body.split('\n'))
  .filter(line=>/transaction=(?!all)[^,]+,status=all/.test(line));

test('Influx gets every second of a tool that reports late, out of order or after an outage',async t=>{
  const f=await fixture(t), results=new ResultAggregator();
  results.liveWindowMs=600_000;
  let now=10_000_000;
  const reporter=createInfluxReporter({percentiles:false},settings(f),results,fetch,[],()=>now);
  results.add(sample(3600));
  await reporter.check();
  // A second worker file, then a first one: all of it older than the ten-minute window.
  for(let second=1800;second<3600;second++)results.add(sample(second));
  for(let second=0;second<1800;second++)results.add(sample(second));
  results.add(sample(7200));
  await reporter.flush();
  assert.equal(new Set(points(f).map(line=>line.split(' ').at(-1))).size,3602);
});

test('Influx drains more intervals than a function call takes arguments',async t=>{
  const f=await fixture(t), results=new ResultAggregator();
  for(let second=0;second<3500;second++)for(let label=0;label<60;label++)results.add(sample(second,{label:'l'+label}));
  let now=10_000_000;
  const reporter=createInfluxReporter({percentiles:false},settings(f),results,fetch,[],()=>now);
  await reporter.check();
  results.add(sample(3500));
  now+=30000;
  await reporter.check();
  await reporter.flush();
  assert.equal(points(f).length,210_001);
});

test('Influx sends a point again when the server has closed the kept-alive connection',async t=>{
  const f=await fixture(t), results=new ResultAggregator();
  results.add(sample(1));
  let resets=1;
  const flaky=(url,init)=>resets-->0?Promise.reject(Object.assign(new TypeError('fetch failed'),{cause:{code:'ECONNRESET'}})):fetch(url,init);
  await createInfluxReporter({percentiles:false},settings(f),results,flaky,[],()=>10_000_000).flush();
  assert.ok(points(f).length>0);
});
