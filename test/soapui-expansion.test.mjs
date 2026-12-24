// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {workloadKeys} from '../dist/workload-keys.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const native={skip:!process.env.MINIPERF_K6_PATH && 'Requires native k6'};
async function fixture(t) {
  const cwd=await mkdtemp(join(tmpdir(),'miniperf-soap-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const seen=[];
  const server=createServer(async (req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    seen.push([req.method,req.url,req.headers['x-origin'],body]);
    res.end('ok');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const suite=name=>`<con:testSuite name="${name}"><con:testCase name="order">
    <con:testStep type="httprequest" name="save"><con:config method="POST">
      <con:endpoint>${base}/order</con:endpoint><con:request>pen</con:request>
    </con:config></con:testStep></con:testCase></con:testSuite>`;
  await mkdir(join(cwd,'project'));
  async function run(scenario,extra='',repeats=1,edit=xml=>xml){
    const xml=`<con:soapui-project xmlns:con="http://eviware.com/soapui/config" name="Store">
      <con:interface name="catalog"><con:endpoints><con:endpoint>${base}/list</con:endpoint></con:endpoints></con:interface>
      ${suite('books')}${extra}</con:soapui-project>`;
    await writeFile(join(cwd,'project/store.XML'),edit(xml));
    const config={provisioning:'desktop',modules:{desktop:{class:'vendor.modules.provisioning.Local'}},
      settings:{artifactsDir:'out'},execution:Array.from({length:repeats},()=>({
        executor:'k6',iterations:1,concurrency:1,scenario:typeof scenario==='string'?scenario:'cart',
      })),scenarios:{'books-order':{requests:[base+'/existing']},...(typeof scenario==='string'?{}:{cart:scenario})}};
    await writeFile(join(cwd,'project/plan.json'),JSON.stringify(config));
    await promisify(execFile)(process.execPath,[cli,'-n','project/plan.json'],{
      cwd,env:{...process.env,HOME:cwd,MINIPERF_DISABLE_DOWNLOADS:'1'},timeout:30000,signal:t.signal,
    });
    return JSON.parse(await readFile(join(cwd,'out/effective.json'),'utf8'));
  }
  return {run,seen,suite};
}

// feature: workloadKeys/test-case
test('local SoapUI testCase resolves once, preserves existing names and updates every execution',native,async t=>{
  const {run,seen}=await fixture(t);
  const config=await run({script:'store.XML',testCase:'order',headers:{'X-Origin':'authored'}},'',2);
  assert.deepEqual(seen,Array(2).fill(['POST','/order','authored','pen']));
  assert.deepEqual(config.execution.map(row=>row.scenario),['books-order-1','books-order-1']);
  assert.equal(typeof config.scenarios['books-order'].requests[0],'string');
  assert.equal(config.execution[0].iterations,1);
  const converted=config.scenarios['books-order-1'];
  assert.equal(converted.requests[0].label,'save');
  assert.equal(converted.requests[0].body,'pen');
  assert.equal(converted.script,undefined);
  assert.equal(converted['test-case'],undefined);
  assert.equal(converted.testCase,undefined);
});

test('local SoapUI script shorthand without a selector runs the project interface',native,async t=>{
  const {run,seen}=await fixture(t);
  const config=await run('store.XML');
  assert.equal(config.execution[0].scenario,'Store');
  assert.deepEqual(seen,[['GET','/list',undefined,'']]);
});

test('SoapUI selection fails before workload traffic for missing, ambiguous or incomplete cases',async t=>{
  const {run,seen,suite}=await fixture(t);
  const fails=pattern=>error=>{assert.match(error.stdout+error.stderr,pattern);return true;};
  await assert.rejects(run({script:'store.XML','test-case':'missing'}),fails(/SoapUI.*no matching/i));
  await assert.rejects(run({script:'store.XML','test-case':'order'},suite('other')),fails(/SoapUI.*ambiguous/i));
  await assert.rejects(run({script:'store.XML','test-case':'order'},'<con:interface name="missing"/>'),fails(/SoapUI.*omitted/i));
  await assert.rejects(run('store.XML','',1,xml=>xml.replace(/<con:interface .*?<\/con:interface>/,'')),
    fails(/SoapUI project has no interface requests.*test-case/));
  await assert.rejects(run('store.XML','',1,xml=>'<!DOCTYPE con:soapui-project>'+xml),
    fails(/DTD and entity declarations/));
  assert.deepEqual(seen,[]);
});

test('SoapUI testCase is a scenario key, not a request payload key',()=>{
  const literal={testCase:'order'};
  const cfg=workloadKeys({execution:[{scenario:{testCase:'order',requests:[{body:literal}]}}]});
  assert.deepEqual(cfg.execution[0].scenario,{'test-case':'order',requests:[{body:literal}]});
  assert.throws(()=>workloadKeys({scenarios:{shop:{testCase:'order','test-case':'dup'}}}),/not both/);
});
