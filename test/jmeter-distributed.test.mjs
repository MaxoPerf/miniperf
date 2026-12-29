// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {once} from 'node:events';
import {copyFile,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {randomBytes,randomInt} from 'node:crypto';

const cli=resolve('dist/cli.js'),exec=promisify(execFile);
const jmeter=process.env.MINIPERF_JMETER_PATH,java=process.env.MINIPERF_NATIVE_JAVA;

test('two TLS JMeter servers execute distributed requests with forwarded properties in CSV and XML runs',{
  skip:process.platform!=='linux'||!jmeter||!java,timeout:120000,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-distributed-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls=[];
  const target=createServer((req,res)=>{
    calls.push([req.headers['x-worker'],req.headers['x-plan']]);
    res.writeHead(503,{'Content-Type':'text/plain'}).end('fixture unavailable');
  });
  target.listen(0,'127.0.0.1');await once(target,'listening');
  t.after(()=>{target.closeAllConnections();target.close()});
  const store=join(dir,'rmi.jks'),password=randomBytes(16).toString('hex');
  await exec(join(java,'..','keytool'),['-genkeypair','-alias','rmi','-keyalg','RSA','-validity','1','-dname','CN=localhost',
    '-storetype','JKS','-keystore',store,'-storepass',password,'-keypass',password],{cwd:dir,signal:t.signal});
  const props=join(dir,'tls.properties');
  await writeFile(props,['keystore','truststore'].map(name=>
    'server.rmi.ssl.'+name+'.file='+store+'\nserver.rmi.ssl.'+name+'.password='+password+'\n').join(''),{mode:0o600});
  const env={...process.env,JVM_ARGS:'-Djava.rmi.server.hostname=127.0.0.1',HEAP:'-Xms64m -Xmx384m',JAVA_HOME:join(java,'../..')};
  const command=join(dir,'jmeter');
  await writeFile(command,'#!/bin/sh\nexec "$MINIPERF_JMETER_PATH" -q "$TEST_TLS" "$@"\n',{mode:0o700});
  const stops=[];
  async function start(id){
    // Java binds the port seconds after this check. Below the ephemeral range no parallel test gets it from listen(0) in between.
    let port;
    for(let free=false;!free;){
      const reserve=createServer();
      port=randomInt(20000,32000);
      free=await new Promise(done=>reserve.once('error',()=>done(false)).listen(port,'127.0.0.1',()=>reserve.close(()=>done(true))));
    }
    const remote=spawn(java,['-Djava.rmi.server.hostname=127.0.0.1','-jar',join(jmeter,'..','ApacheJMeter.jar'),'-s','-q',props,
      '-Jserver_port='+port,'-Jserver.rmi.localport=0','-Jworker.id='+id,'-j',join(dir,id+'.log')],{cwd:dir,env});
    let log='';
    for(const stream of [remote.stdout,remote.stderr])stream.on('data',bytes=>log+=bytes);
    const closed=once(remote,'close');
    const stop=async()=>{remote.kill('SIGKILL');await closed;};
    stops.push(stop);t.after(stop);
    for(let n=0;n<200 && remote.exitCode===null && !log.includes('Created remote object');n++)await delay(100);
    assert.match(log,/Created remote object/);
    // JMeter prints that line before it opens the port.
    const open=()=>new Promise(done=>{const socket=connect(port,'127.0.0.1',()=>{socket.destroy();done(true);}).on('error',()=>done(false));});
    let ready=false;
    for(let n=0;n<200 && remote.exitCode===null && !(ready=await open());n++)await delay(100);
    assert.ok(ready,'the JMeter server opens its port\n'+log);
    return '127.0.0.1:'+port;
  }
  const distributed=await Promise.all(['east','west'].map(start));
  const url='http://127.0.0.1:'+target.address().port+'/work';
  for(const capture of [false,true]){
    const out=join(dir,capture?'xml':'csv');
    const config={settings:{artifactsDir:out,captureErrorBodies:capture},modules:{jmeter:{path:command,javaPath:java,properties:{'plan.id':'module'}}},
      execution:[{executor:'jmeter',distributed,scenario:'orders',iterations:1}],
      scenarios:{orders:{properties:{'plan.id':'forwarded'},requests:[{url,label:'order',headers:{
        'X-Worker':'${__P(worker.id,controller)}','X-Plan':'${__P(plan.id,missing)}',
      }}]}}};
    if(capture){
      delete config.scenarios.orders.requests;
      config.scenarios.orders.script='plan.jmx';
    }
    await writeFile(join(dir,'run.json'),JSON.stringify(config));
    try {
      await exec(process.execPath,[cli,'-n','run.json'],{cwd:dir,env:{...env,TEST_TLS:props},signal:t.signal,timeout:40000});
    } catch(error) {
      const native=(await readdir(out).catch(()=>[])).find(n=>n.startsWith('jmeter-'));
      const stdout=native?await readFile(join(out,native,'stdout.log'),'utf8').catch(()=>''):'';
      assert.fail(error.stdout+error.stderr+stdout.slice(-1200));
    }
    assert.deepEqual(calls.splice(0).sort(),[['east','forwarded'],['west','forwarded']]);
    if(!capture){
      const native=(await readdir(out)).find(name=>name.startsWith('jmeter-'));
      await copyFile(join(out,native,'generated.jmx'),join(dir,'plan.jmx'));
    }
    const saved=JSON.parse((await exec(process.execPath,[cli,'inspect',out,'--show-evidence'],{cwd:dir})).stdout);
    assert.equal(saved.summary.count,2);
    assert.equal(saved.summary.concurrency,2);
    assert.equal(saved.summary.knownFailures,2);
    if(capture)assert.ok(saved.evidence.some(item=>item.response.body_text==='fixture unavailable'));
  }
  await stops[0]();
  const config=JSON.parse(await readFile(join(dir,'run.json'),'utf8'));
  config.settings.artifactsDir=join(dir,'unreachable');
  await writeFile(join(dir,'run.json'),JSON.stringify(config));
  await assert.rejects(exec(process.execPath,[cli,'-n','run.json'],{cwd:dir,env:{...env,TEST_TLS:props},signal:t.signal,timeout:40000}),
    error=>error.code===1 && /JMeter/i.test(error.stderr+error.stdout));
  assert.deepEqual(calls,[]);
});

test('distributed endpoints and control conflicts fail before any native launch',async()=>{
  const {loadExecutors}=await import('../dist/executors/load.js');
  const {jmeterServers}=await import('../dist/executors/load/jmeter-distributed.js');
  assert.deepEqual(jmeterServers(['east.example','127.0.0.1:5000']),['east.example','127.0.0.1:5000']);
  assert.deepEqual(jmeterServers([]),[]);
  const ctx={signal:new AbortController().signal};
  async function prepare(overrides){
    const engine=await loadExecutors.jmeter.create({scenarioId:'orders',scenario:{requests:['http://localhost/']},
      distributed:['east.example'],...overrides},ctx);
    await engine.prepare(ctx);
  }
  for(const distributed of ['host',null,[1],[''],['host:'],['host:0'],['host:65536'],['a,b'],['one','ONE:1099'],
    ['https://host'],['-X'],['127.0.0.256'],['host:123:4'],['host/path'],['host name']]){
    await assert.rejects(prepare({distributed}),/JMeter distributed/);
  }
  await assert.rejects(prepare({'live-control':{}}),/local live control/);
  await assert.rejects(prepare({moduleSettings:{properties:{'server.rmi.ssl.disable':true}}}),/Unsupported JMeter property/);
});

test('remote gauges separate hosts and groups and deduplicate threads in the same group',async()=>{
  const {remoteGauge}=await import('../dist/executors/load/jmeter-distributed.js');
  const gauge=(host,thread)=>remoteGauge('fixture',host,thread,'3');
  const first=gauge('east','checkout-A 1-1');
  assert.deepEqual(first,gauge('east','checkout-A 1-2'));
  assert.notEqual(first.partitionId,gauge('west','checkout-A 1-1').partitionId);
  assert.notEqual(first.partitionId,gauge('east','checkout-B 1-1').partitionId);
  assert.equal(first.allThreads,'3');
  assert.throws(()=>gauge(undefined,'checkout-A 1-1'),/Missing distributed/);
});
