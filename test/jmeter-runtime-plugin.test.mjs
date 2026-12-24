// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {jmeterRuntimePlugin} from '../dist/executors/load/jmeter-runtime-plugin.js';

const binary=process.env.MINIPERF_JMETER_PATH;

test('JMeter runtime export requires fixed, distinct step IDs and a bounded deadline',()=>{
  const module=jmeterRuntimePlugin(['order.confirm','check-2'],120000);
  assert.equal(module,jmeterRuntimePlugin(['order.confirm','check-2'],120000));
  for(const ids of [[],Array(1),['a','a'],[''],['a\nb'],['*'],['x'.repeat(129)],[1]]){
    assert.throws(()=>jmeterRuntimePlugin(ids,1));
  }
  for(const ms of [0,-1,Infinity,NaN,1.5,120001,'1'])assert.throws(()=>jmeterRuntimePlugin(['a'],ms));
});

function group(id,port){
  const sampler=label=>`<HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" testname="${label}">
    <elementProp name="HTTPsampler.Arguments" elementType="Arguments"><collectionProp name="Arguments.arguments"/></elementProp>
    <stringProp name="HTTPSampler.domain">127.0.0.1</stringProp>
    <stringProp name="HTTPSampler.port">${port}</stringProp>
    <stringProp name="HTTPSampler.protocol">http</stringProp>
    <stringProp name="HTTPSampler.path">/${label}</stringProp>
    <stringProp name="HTTPSampler.method">GET</stringProp>
  </HTTPSamplerProxy>`;
  return `<ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="read-${id}">
    <stringProp name="ThreadGroup.on_sample_error">continue</stringProp>
    <elementProp name="ThreadGroup.main_controller" elementType="LoopController">
      <boolProp name="LoopController.continue_forever">false</boolProp>
      <stringProp name="LoopController.loops">2</stringProp>
    </elementProp>
    <stringProp name="ThreadGroup.num_threads">${id==='pass'?2:1}</stringProp>
    <stringProp name="ThreadGroup.ramp_time">0</stringProp>
  </ThreadGroup>
  <hashTree>
    ${sampler(id)}
    <hashTree>
      <HeaderManager guiclass="HeaderPanel" testclass="HeaderManager" testname="Application headers">
        <collectionProp name="HeaderManager.headers">
          <elementProp name="" elementType="Header">
            <stringProp name="Header.name">Authorization</stringProp>
            <stringProp name="Header.value">Bearer request-key</stringProp>
          </elementProp>
        </collectionProp>
      </HeaderManager><hashTree/>
      <JSR223Assertion guiclass="TestBeanGUI" testclass="JSR223Assertion" testname="Runtime">
        <stringProp name="scriptLanguage">groovy</stringProp>
        <stringProp name="parameters">${id}</stringProp>
        <stringProp name="filename">runtime.groovy</stringProp>
        <stringProp name="cacheKey">true</stringProp>
      </JSR223Assertion><hashTree/>
      ${id==='fail'?`<JSR223Assertion guiclass="TestBeanGUI" testclass="JSR223Assertion" testname="Dependent">
        <stringProp name="scriptLanguage">groovy</stringProp>
        <stringProp name="parameters">pass</stringProp>
        <stringProp name="filename">runtime.groovy</stringProp>
        <stringProp name="cacheKey">true</stringProp>
      </JSR223Assertion><hashTree/>`:''}
    </hashTree>
    ${sampler(id+'-next')}<hashTree/>
  </hashTree>`;
}

test('native JMeter authenticates verdicts, limits evidence, and fails closed without extra samples',
  {skip:!binary && 'Requires native JMeter',timeout:90000},async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'jmeter-runtime-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const token=randomBytes(32).toString('base64url');
  const decisions=[],visits=[];
  const server=createServer(async(req,res)=>{
    if(req.url!=='/evaluate'){
      visits.push(req.url);
      if(req.url==='/html')res.setHeader('Content-Type','text/html');
      if(req.url==='/pass')res.setHeader('Content-Type','text/plain; charset=utf-8');
      if(req.url==='/fail'||req.url==='/malformed')res.setHeader('Content-Type','application/problem+json');
      if(req.url==='/mixed')res.setHeader('Content-Type',['text/plain','text/html']);
      res.writeHead(201,{'Set-Cookie':'session=test-only; HttpOnly','X-Api-Key':'response-key'});
      if(req.url==='/header')return res.end('{"text":"response\\u002dkey"}');
      if(req.url==='/cookie')return res.end('test-only');
      if(req.url==='/auth')return res.end(req.headers.authorization.slice(7));
      if(req.url==='/fail')return res.end('{"text":"book 🦉"}');
      if(req.url==='/malformed')return res.end('{"text":123}{}');
      if(req.url==='/large')return res.end('é'.repeat(16385));
      if(req.url==='/expanded')return res.end('\0'.repeat(32768));
      if(req.url==='/encoding')return res.end(Buffer.from([0xff]));
      return res.end('book 🦉');
    }
    const chunks=[];
    for await(const part of req)chunks.push(part);
    const input=JSON.parse(Buffer.concat(chunks));
    decisions.push({input,method:req.method,authorized:req.headers.authorization==='Bearer '+token,
      cookie:req.headers.cookie,type:req.headers['content-type']});
    if(input.stepId==='redirect')return res.writeHead(307,{Location:'/redirected'}).end();
    res.writeHead(input.stepId==='denied'?403:200,{'Content-Type':'application/json'});
    if(input.stepId==='timeout'){res.write('{');return;}
    if(input.stepId==='huge')return res.end(' '.repeat(65536)+'{"outcome":"pass"}');
    if(input.stepId==='duplicate')return res.end('{"outcome":"fail","outcome":"pass"}');
    if(input.stepId==='extra')return res.end('{"outcome":"pass","error":"private detail"}');
    res.end(JSON.stringify({outcome:input.stepId==='fail'?'fail':'pass'}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const port=String(server.address().port);
  const remote=['redirect','denied','duplicate','extra','huge','timeout'];
  const local=['auth','cookie','header','large','expanded','encoding','html','malformed','mixed'];
  const ids=['pass','fail',...remote,...local];
  const script=jmeterRuntimePlugin(ids,2000);
  await writeFile(join(cwd,'runtime.groovy'),script);
  await writeFile(join(cwd,'suite.jmx'),`<jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3">
    <hashTree><TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="Runtime">
      <boolProp name="TestPlan.serialize_threadgroups">true</boolProp>
    </TestPlan><hashTree>${[...ids,'unknown'].map(id=>group(id,port)).join('')}</hashTree></hashTree>
  </jmeterTestPlan>`);
  const {stdout,stderr}=await promisify(execFile)(binary,['-n','-t','suite.jmx','-l','results.jtl','-j','jmeter.log',
    '-Jjmeter.save.saveservice.assertion_results_failure_message=true'],{cwd,signal:t.signal,timeout:60000,
    env:{PATH:process.env.PATH,JAVA_HOME:process.env.JAVA_HOME,HOME:cwd,TMPDIR:cwd,
      MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}});
  const log=await readFile(join(cwd,'jmeter.log'),'utf8');
  const jtl=await readFile(join(cwd,'results.jtl'),'utf8');
  assert.ok(!(script+stdout+stderr+log+jtl).includes(token));
  assert.doesNotMatch(log+jtl,/private detail|request-key|response-key|test-only/);
  const [columns,...rows]=jtl.trim().split(/\r?\n/).map(line=>line.split(','));
  const samples=label=>rows.filter(r=>r[columns.indexOf('label')]===label);
  assert.equal(samples('pass-next').length,4,log.match(/ERROR[\s\S]{1,1500}/)?.[0]??jtl);
  assert.equal(rows.length,visits.length);
  assert.equal(rows.length,10+remote.length+local.length+1);
  assert.equal(decisions.length,6+remote.length);
  assert.deepEqual(decisions.filter(d=>d.input.stepId==='pass').map(d=>[d.input.vu,d.input.iteration]).sort(),
    [[1,0],[1,1],[2,0],[2,1]]);
  for(const {input,method,authorized,cookie,type} of decisions){
    assert.equal(method,'POST');
    assert.equal(authorized,true);
    assert.equal(cookie,undefined);
    assert.equal(type,'application/json');
    const {stepId,vu,iteration}=input;
    assert.deepEqual(input,{stepId,scenario:'read-'+stepId,vu,iteration,status:201,
      body:stepId==='fail'?'{"text":"book 🦉"}':'book 🦉'});
  }
  for(const id of ['pass','pass-next','fail',...remote,...local,'unknown']){
    const count=id.startsWith('pass')?4:id==='fail'?2:1;
    assert.equal(samples(id).length,count,id);
    assert.equal(visits.filter(path=>path==='/'+id).length,count,id);
    assert.equal(decisions.filter(d=>d.input.stepId===id).length,
      ['pass','fail',...remote].includes(id)?count:0,id);
    for(const row of samples(id)){
      assert.equal(row[columns.indexOf('success')],String(id.startsWith('pass')),id);
      if(!id.startsWith('pass')){
        const message=row[columns.indexOf('failureMessage')];
        if(id==='fail')assert.equal(message,'MiniPerf runtime assertion failed');
        else if(id==='timeout')assert.equal(message,'MiniPerf runtime bridge timed out');
        else assert.match(message,/MiniPerf runtime/,id);
      }
    }
  }
});
