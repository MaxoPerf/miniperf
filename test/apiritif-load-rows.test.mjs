// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {apiritifCases,drainApiritif,finishApiritif,prepareApiritif} from '../dist/executors/functional/apiritif-iterations.js';
import {caseEvents} from '../dist/executors/functional/readers.js';
import {secretForms} from './metric-truth-check.mjs';

const pytest=process.env.MINIPERF_TEST_APIRITIF_PYTEST;
const live={skip:!pytest&&'Set MINIPERF_TEST_APIRITIF_PYTEST',timeout:120000};
const identity={scenarioId:'s',executor:'apiritif'};

async function server(t){
  const hits={ok:0,missing:0,echo:[]};
  const http=createServer((req,res)=>{
    if(req.url==='/ok'){hits.ok++;setTimeout(()=>{res.writeHead(200,{'content-type':'text/plain'});res.end('x'.repeat(1000));},40);return;}
    if(req.url==='/missing'){hits.missing++;res.writeHead(404);res.end('nope');return;}
    hits.echo.push(req.url);res.writeHead(404);res.end('echo '+req.url);
  });
  await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
  t.after(()=>{http.closeAllConnections();http.close();});
  return {hits,base:'http://127.0.0.1:'+http.address().port,close:()=>new Promise(resolve=>http.close(resolve))};
}
async function workspace(t){
  const dir=await mkdtemp(join(tmpdir(),'apiritif-rows-'));
  const artifacts=join(dir,'artifacts');
  await mkdir(artifacts);
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return {dir,artifacts};
}
async function withProfile(env,body){
  const saved={};
  for(const key of Object.keys(env)){saved[key]=process.env[key];if(env[key]===undefined)delete process.env[key];else process.env[key]=env[key];}
  try{return await body();}
  finally{for(const key of Object.keys(env)){if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];}}
}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// Run the generated script like the engine does and drain while it runs.
async function execute(dir,run,env={}){
  const child=spawn(pytest,[run.script,'-q','--rootdir='+dir],{cwd:dir,env:{...process.env,...env},stdio:['ignore','pipe','pipe']});
  let output='';
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{output+=chunk;});
  const closed=new Promise(resolve=>child.on('close',resolve));
  const drains=[];
  let exited=false;
  closed.then(()=>{exited=true;});
  while(!exited){
    await Promise.race([closed,pause(500)]);
    const fresh=await drainApiritif(run);
    if(fresh.length)drains.push(fresh);
  }
  const code=await closed;
  return {code,output,drains};
}
const csv=async dir=>writeFile(join(dir,'rows.csv'),'row_id\n1\n2\n');

// feature: executors/apiritif
test('a load run reports every request with its address, users, bytes, latency and error',live,async t=>{
  const {hits,base}=await server(t);
  const {dir,artifacts}=await workspace(t);
  await csv(dir);
  const scenario={'think-time':0.2,'data-sources':['rows.csv'],requests:[{url:base+'/ok',label:'ok-${row_id}'},{url:base+'/missing',label:'miss'}]};
  await withProfile({MINIPERF_RESULT_PROFILE:'platform',MINIPERF_REDACT_ENV:undefined},async()=>{
    const run=await prepareApiritif(dir,scenario,3,undefined,1000,3000,undefined,false,artifacts);
    assert.equal(run.performance,true);
    assert.equal(run.count,null);
    const {code,output,drains}=await execute(dir,run);
    assert.equal(code,0,output);
    const finished=await finishApiritif(run);
    const cases=[...drains.flat(),...finished];
    const events=caseEvents(cases,identity).filter(event=>event.kind==='observation');
    // A request is named by its address, whatever the transaction around it is called.
    const ok=events.filter(event=>event.label===base+'/ok'), miss=events.filter(event=>event.label===base+'/missing');
    assert.equal(ok.length,hits.ok);
    assert.equal(miss.length,hits.missing);
    assert.ok(hits.ok>=6,'enough traffic: '+hits.ok);
    assert.equal(events.length,hits.ok+hits.missing);
    for(const event of events){assert.ok(event.concurrency>=1&&event.concurrency<=3,String(event.concurrency));assert.equal(event.connectMs,0);}
    assert.ok(events.some(event=>event.concurrency===3),'all three users ran');
    for(const event of ok){
      assert.ok(event.bytes>=1100&&event.bytes<=1200,'bytes '+event.bytes);
      assert.ok(event.latencyMs>=35,'latency '+event.latencyMs);
      assert.ok(event.latencyMs<=event.elapsedMs);
      assert.equal(event.outcome,'passed');
      assert.equal(event.responseCode,'200');
    }
    for(const event of miss){
      assert.equal(event.outcome,'failed_error_code');
      assert.equal(event.error.code,'404');
      assert.match(event.error.message,/404/);
    }
    assert.ok(drains.length>1,'rows arrived while the run was going: '+drains.length);
    assert.equal(run.before%1000,0);
    assert.ok(run.before>0);
    const log=(await readdir(artifacts,{recursive:true})).filter(name=>name.endsWith('stdout.log'));
    assert.equal(log.length,1);
    assert.match(await readFile(join(artifacts,log[0]),'utf8'),/Transaction completed:: name="ok-1"/);
  });
});

// feature: executors/apiritif
test('a unittest check fails the last request before it, and only that one',live,async t=>{
  const {base}=await server(t);
  const checked=async body=>{
    const {dir}=await workspace(t);
    return withProfile({MINIPERF_RESULT_PROFILE:'platform',MINIPERF_REDACT_ENV:'PROBE_SECRET',PROBE_SECRET:'hidden-value'},async()=>{
      const script=join(dir,'test_own.py');
      await writeFile(script,`import unittest, apiritif
from apiritif import http

class Journey(unittest.TestCase):
    def test_journey(self):
${body.replace(/^/gm,'        ')}
`);
      const run=await prepareApiritif(dir,{},1,1,0,0,script);
      const {code,output,drains}=await execute(dir,run);
      assert.equal(code,0,output);
      return caseEvents([...drains.flat(),...await finishApiritif(run)],identity).filter(event=>event.kind==='observation')
        .map(event=>[event.label.replace(base,''),event.outcome,event.error?.message ?? '']);
    });
  };
  const both=await checked(`with apiritif.smart_transaction('both'):
    first = http.get('${base}/ok')
    self.assertRegex(str(first.status_code), '2..')
    second = http.get('${base}/missing')
    self.assertRegex(str(second.status_code), '2..')`);
  assert.deepEqual(both.map(row=>row.slice(0,2)),[['/ok','passed'],['/missing','failed_error_code']]);
  assert.match(both[1][2],/Regex.*404/);
  const outside=await checked(`response = http.get('${base}/ok')
self.assertEqual(response.status_code, 201, 'wanted 201 hidden-value')`);
  assert.deepEqual(outside.map(row=>row.slice(0,2)),[['/ok','failed_assertion']]);
  assert.match(outside[0][2],/wanted 201/);
  assert.doesNotMatch(outside[0][2],/hidden-value/);
  assert.deepEqual((await checked(`with apiritif.smart_transaction('fine'):
    self.assertEqual(http.get('${base}/ok').status_code, 200)`)).map(row=>row.slice(0,2)),[['/ok','passed']]);
});

async function files(root){
  const out=[];
  for(const name of await readdir(root,{recursive:true,withFileTypes:true}))
    if(name.isFile())out.push(join(name.parentPath,name.name));
  return out;
}
async function everything(dirs,events,output){
  const text=[JSON.stringify(events),output];
  for(const dir of dirs)for(const file of await files(dir))text.push((await readFile(file)).toString('latin1'),file);
  return text.join('\n');
}
const leaks=(text,forms)=>forms.map((form,index)=>text.includes(form)?index:-1).filter(index=>index>=0);

// feature: executors/apiritif
test('a refused connection is a failed row, not a missing one',live,async t=>{
  const {base,close}=await server(t);
  await close();
  const {dir}=await workspace(t);
  await withProfile({MINIPERF_RESULT_PROFILE:'platform',MINIPERF_REDACT_ENV:undefined},async()=>{
    const run=await prepareApiritif(dir,{requests:[{url:base+'/x',label:'down'}]},1,2);
    assert.equal(run.count,2);
    const {code,output,drains}=await execute(dir,run);
    assert.equal(code,0,output);
    const events=caseEvents([...drains.flat(),...await finishApiritif(run)],identity).filter(event=>event.kind==='observation');
    assert.equal(events.length,2);
    for(const event of events){
      assert.equal(event.label,base+'/x');
      assert.equal(event.outcome,'failed_error_code');
      assert.equal(event.error.code,'999');
      assert.ok(event.error.message.length>0);
    }
  });
});

// feature: executors/apiritif
test('a run that records no sample fails when it is finished',live,async t=>{
  const {dir}=await workspace(t);
  await withProfile({MINIPERF_RESULT_PROFILE:'platform'},async()=>{
    const empty=join(dir,'empty.py');
    await writeFile(empty,'VALUE = 1\n');
    const run=await prepareApiritif(dir,{},1,1,0,0,empty);
    assert.equal(run.count,null);
    await execute(dir,run);
    await assert.rejects(finishApiritif(run),/Apiritif recorded 0/);
  });
});

// feature: executors/apiritif
test('no secret reaches the report, the transaction log, an artifact or an event, and the scan can see a leak',live,async t=>{
  const value='a b/c&d+e%f*!~';
  const names={MAXOPERF_RUNTIME__PROBE:value};
  const scenario=base=>({'data-sources':['rows.csv'],requests:[
    {url:base+'/echo/${MAXOPERF_RUNTIME__PROBE}',label:'probe-${MAXOPERF_RUNTIME__PROBE}-${row_id}',assert:['never matches']}]});
  async function scan(redact){
    const {base}=await server(t);
    const {dir,artifacts}=await workspace(t);
    await csv(dir);
    return withProfile({MINIPERF_RESULT_PROFILE:'platform',...names,MINIPERF_REDACT_ENV:redact},async()=>{
      const run=await prepareApiritif(dir,scenario(base),2,undefined,0,1500,undefined,false,artifacts);
      const {code,output,drains}=await execute(dir,run);
      assert.equal(code,0,output);
      const events=caseEvents([...drains.flat(),...await finishApiritif(run)],identity);
      assert.ok(events.some(event=>event.kind==='observation'&&event.outcome.startsWith('failed_')));
      const forms=secretForms(process.env.MAXOPERF_RUNTIME__PROBE);
      assert.ok(forms.length>=3);
      assert.ok((await files(artifacts)).some(file=>file.endsWith('stdout.log')));
      return leaks(await everything([dir,artifacts],events,output),forms);
    });
  }
  assert.deepEqual(await scan('MAXOPERF_RUNTIME__PROBE'),[]);
  assert.ok((await scan(undefined)).length>0,'the control run must find the raw value');
});

// feature: executors/apiritif
test('an authored script with several iterations is read in functional mode too',live,async t=>{
  const {dir}=await workspace(t);
  await withProfile({MINIPERF_RESULT_PROFILE:'platform'},async()=>{
    const script=join(dir,'test_own.py');
    await writeFile(script,'def test_login():\n    assert True\n');
    const run=await prepareApiritif(dir,{},1,2,0,0,script,true);
    await execute(dir,run);
    const cases=await apiritifCases(run.report,run.count,run.authored);
    assert.deepEqual(cases.map(item=>[item.label,item.status]),Array(2).fill(['test_generated::test_login','passed']));
  });
});
