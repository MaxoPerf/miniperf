// tier: e2e
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';

function convert(t,kind,name,source){
  const dir=mkdtempSync(join(tmpdir(),'mp-conv-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,name),source);
  const r=spawnSync(process.execPath,[resolve(`dist/converters/${kind}.js`),name,'-j','-o','out.json','-l','c.log'],{cwd:dir,encoding:'utf8'});
  assert.equal(r.status,0,r.stdout+r.stderr);
  return {config:JSON.parse(readFileSync(join(dir,'out.json'))),stderr:r.stderr,log:readFileSync(join(dir,'c.log'),'utf8')};
}

test('SoapUI REST query parameters are ordered by name, as the reference sends them',t=>{
  const source=`<con:soapui-project xmlns:con="http://eviware.com/soapui/config" name="P"><con:interface name="api"><con:endpoints><con:endpoint>http://127.0.0.1</con:endpoint></con:endpoints><con:resource path="s"><con:parameters><con:parameter><con:name>v</con:name><con:value>2</con:value></con:parameter><con:parameter><con:name>alt</con:name><con:value>json</con:value></con:parameter></con:parameters><con:method name="GET"/></con:resource></con:interface><con:testSuite name="s"><con:testCase name="c"><con:testStep type="restrequest" name="r"><con:config service="api" resourcePath="/s" methodName="GET"><con:restRequest><con:parameters><con:entry key="q" value="x"/></con:parameters></con:restRequest></con:config></con:testStep></con:testCase></con:testSuite></con:soapui-project>`;
  const {config}=convert(t,'soapui2yaml','p.xml',source);
  assert.deepEqual(Object.keys(config.scenarios['s-c'].requests[0].body),['alt','q','v']);
});

test('a masked exported value is named on stderr and in the log without its value',t=>{
  const source=`<?xml version="1.0"?><jmeterTestPlan><hashTree><TestPlan testname="p"/><hashTree><Arguments testname="v"><collectionProp name="Arguments.arguments"><elementProp name="auth_token" elementType="Argument"><stringProp name="Argument.name">auth_token</stringProp><stringProp name="Argument.value">s3cr3t-value</stringProp></elementProp></collectionProp></Arguments><hashTree/><ThreadGroup testname="users"><stringProp name="ThreadGroup.num_threads">1</stringProp><elementProp name="ThreadGroup.main_controller" elementType="LoopController"><stringProp name="LoopController.loops">1</stringProp></elementProp></ThreadGroup><hashTree><HTTPSamplerProxy testname="a"><stringProp name="HTTPSampler.domain">example.test</stringProp><stringProp name="HTTPSampler.path">/a</stringProp><stringProp name="HTTPSampler.method">GET</stringProp></HTTPSamplerProxy><hashTree/></hashTree></hashTree></hashTree></jmeterTestPlan>`;
  const {config,stderr,log}=convert(t,'jmx2yaml','p.jmx',source);
  assert.equal(config.scenarios.users.variables.auth_token,'********');
  for(const output of [stderr,log]){assert.match(output,/replaced the values of auth_token/);assert.doesNotMatch(output,/s3cr3t-value/);}
});

test('Gatling takes the cookie and DNS settings that converted JMX scenarios carry',async()=>{
  const {generateGatlingSimulation}=await import('../dist/executors/classic/gatling-generated.js');
  const simulation=extra=>generateGatlingSimulation({requests:['http://127.0.0.1/a'],...extra},{iterations:1},[],{});
  assert.match(await simulation({'store-cookie':false,'use-dns-cache-mgr':false}),/exec\(flushCookieJar\(\)\)\.exec\(http\(/);
  assert.doesNotMatch(await simulation({'store-cookie':true,'use-dns-cache-mgr':true}),/flushCookieJar/);
  assert.doesNotMatch(await simulation({}),/flushCookieJar/);
  await assert.rejects(simulation({'store-cookie':'no'}),/store-cookie must be a boolean/);
  await assert.rejects(simulation({'use-dns-cache-mgr':'no'}),/use-dns-cache-mgr must be a boolean/);
});

test('SoapUI namespaces: any prefix or a default namespace converts alike, and a foreign root is refused',t=>{
  const body=p=>`<${p}soapui-project ${p?'xmlns:'+p.slice(0,-1):'xmlns'}="http://eviware.com/soapui/config" name="P"><${p}testSuite name="s"><${p}testCase name="c"><${p}testStep type="httprequest" name="r"><${p}config method="GET"><${p}endpoint>http://127.0.0.1/n</${p}endpoint></${p}config></${p}testStep></${p}testCase></${p}testSuite></${p}soapui-project>`;
  const [prefixed,other,bare]=['con:','x:',''].map(p=>convert(t,'soapui2yaml','p.xml',body(p)).config);
  assert.equal(prefixed.scenarios['s-c'].requests[0].url,'http://127.0.0.1/n');
  assert.deepEqual(other,prefixed);assert.deepEqual(bare,prefixed);
  const dir=mkdtempSync(join(tmpdir(),'mp-ns-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'p.xml'),'<a:project xmlns:a="urn:other"><a:testSuite/></a:project>');
  const r=spawnSync(process.execPath,[resolve('dist/converters/soapui2yaml.js'),'p.xml','-o','out.yml'],{cwd:dir,encoding:'utf8'});
  assert.equal(r.status,1,r.stdout+r.stderr);assert.match(r.stdout+r.stderr,/\S/);assert.equal(existsSync(join(dir,'out.yml')),false);
});

test('converters resolve nested and non-ASCII resource paths and refuse a directory or missing input',t=>{
  const dir=mkdtempSync(join(tmpdir(),'mp-path-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const nested=join(dir,'a b','ü');mkdirSync(nested,{recursive:true});
  writeFileSync(join(nested,'api.json'),JSON.stringify({swagger:'2.0',info:{title:'T',version:'1'},host:'127.0.0.1',paths:{'/p':{get:{responses:{200:{description:'ok'}}}}}}));
  const run=(...args)=>spawnSync(process.execPath,[resolve('dist/converters/swagger2yaml.js'),...args],{cwd:dir,encoding:'utf8'});
  assert.equal(run(join('a b','ü','api.json')).status,0);
  assert.equal(existsSync(join(nested,'api.json.yaml')),true);
  for(const input of ['a b','missing.json']){
    const r=run(input,'-o','refused.yml');
    assert.equal(r.status,1,input);assert.match(r.stdout+r.stderr,/\S/,input);
  }
  assert.equal(existsSync(join(dir,'refused.yml')),false);
});

test('Gatling sets literal scenario variables before the first iteration and refuses computed ones',async()=>{
  const {generateGatlingSimulation}=await import('../dist/executors/classic/gatling-generated.js');
  const simulation=variables=>generateGatlingSimulation({variables,requests:['http://127.0.0.1/${id}']},{iterations:1},[],{});
  const source=await simulation({id:7});
  assert.match(source,/scenario\("Miniperf"\)\.exec\(session -> session\.set\(.*\)\)\.repeat\(1\)/);
  await assert.rejects(simulation({id:'${__UUID()}'}),/only literal values/);
});

test('generated Gatling bounds resource downloads by the converted pool size',async()=>{
  const {generateGatlingSimulation}=await import('../dist/executors/classic/gatling-generated.js');
  const simulation=extra=>generateGatlingSimulation({requests:['http://127.0.0.1/a'],...extra},{iterations:1},[],{});
  assert.match(await simulation({'retrieve-resources':true,'concurrent-pool-size':10}),/\.inferHtmlResources\(\)\.maxConnectionsPerHost\(10\)/);
  assert.doesNotMatch(await simulation({'retrieve-resources':false,'concurrent-pool-size':10}),/maxConnectionsPerHost/);
  await assert.rejects(simulation({'concurrent-pool-size':0}),/concurrent-pool-size/);
});
