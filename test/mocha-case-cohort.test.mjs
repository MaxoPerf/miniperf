// tier: e2e
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {mkdtemp, mkdir, writeFile, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {discoverMocha} from '../dist/executors/functional/mocha-discovery.js';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const command = process.env.MINIPERF_TEST_MOCHA;
const native = {skip:!command && 'requires the native Mocha executable', timeout:65000};
async function until(probe) {
  const end = Date.now()+12000;
  while (Date.now()<end) { const result=await probe(); if (result) return result; await delay(20); }
  throw Error('Timed out waiting for native Mocha or control');
}
async function ipc(socket, message) {
  const stream=connect(socket);
  await once(stream,'connect');
  stream.write(JSON.stringify(message)+'\n');
  let result='';
  for await (const chunk of stream) result+=chunk;
  return JSON.parse(result);
}
async function temporary(t) {
  const dir=await mkdtemp(join(tmpdir(),'miniperf-mocha-tests-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
// feature: workloadKeys/mocha workloadKeys/caseIsolation
test('real Mocha controls drain 2 to 1 to 0 and resume, while hooks and pending cases retain their native verdicts',native,async t=>{
  const dir=await temporary(t);
  const hits=[], held=new Map();
  let interrupted=0;
  const server=createServer((req,res)=>{
    hits.push(req.url);
    if(req.url.startsWith('/body/')) {
      held.set(req.url.slice(6),res);
      res.on('close',()=>{if(!res.writableEnded) interrupted++;});
    } else res.writeHead(204).end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const script=join(dir,'native.cjs');
  await writeFile(script,`const assert=require('node:assert/strict');
    const hit=path=>fetch('http://127.0.0.1:${server.address().port}'+path);
    describe('controls',()=>{
      beforeEach(async function(){await hit('/before/'+this.currentTest.title)});
      afterEach(async function(){await hit('/after/'+this.currentTest.title);if(this.currentTest.title==='hook')assert.fail('after hook')});
      for(const name of ['one','two','three.+','hook']) it(name,async()=>{if(name==='hook')return;await hit('/body/'+name);if(name==='three.+')assert.fail('native assertion')});
      it.skip('pending',()=>{throw Error('must stay pending')});
    });`);
  const pkg=join(dir,'node_modules','witness');await mkdir(pkg,{recursive:true});
  await writeFile(join(pkg,'package.json'),JSON.stringify({name:'witness',version:'1.0.0',type:'module',main:'index.js'}));
  await writeFile(join(pkg,'index.js'),`import {appendFileSync} from 'node:fs';
    export default {manifest:{id:'witness',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
      hooks:[],sampleKinds:['functional-case','observation'],controls:[],capabilities:[]},
      contributions:{listeners:{watch:{create(c){return {check(){return false},onSample(e){
        if(e.kind==='functional-case'||e.kind==='observation') appendFileSync(c.output,JSON.stringify(e)+'\\n');
      }}}}}}};`);
  const output=join(dir,'artifacts'), witness=join(dir,'events.ldjson'), config=join(dir,'plan.json');
  await writeFile(config,JSON.stringify({settings:{plugins:['witness'],pluginTrust:{allowUnsigned:true},'sample-listeners':['witness:watch'],'artifacts-dir':output,'check-interval':'20ms'},
    modules:{mocha:{command,caseIsolation:true},'witness:watch':{output:witness}},execution:[{executor:'mocha',scenario:{script},concurrency:2}],
    reporting:[{module:'passfail',criteria:['fail>0%, continue as failed']}]}));
  const socket=join(dir,'control.sock'),token='local-control-mocha-secret',runId='mocha-run';
  const child=spawn(process.execPath,[cli,'-n',config],{cwd:dir,env:{...process.env,HOME:dir,MINIPERF_CONTROL_SOCKET:socket,
    MINIPERF_CONTROL_TOKEN:token,MINIPERF_CONTROL_RUN_ID:runId,MAXOPERF_RUNNER_ID:'local-mocha'},stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);
  const done=once(child,'close');t.after(async()=>{for(const res of held.values())res.end();if(child.exitCode===null&&child.signalCode===null){child.kill('SIGINT');await done;}});
  const snapshot=async()=>{if(child.exitCode!==null) throw Error(logs);try{return (await ipc(socket,{id:'targets',op:'targets',token})).targets?.find(x=>x.actorId==='mocha:1');}catch{return undefined;}};
  const actor=await until(async()=>{const a=await snapshot();return a?.observed?.workers.length===2 && a;});
  let revision=0;
  const resize=target=>ipc(socket,{op:'command',id:'resize',token,actorId:actor.actorId,command:{runId,sessionId:actor.sessionId,
    revision:++revision,previousRevision:revision-1,correlationId:'r'+revision,kind:'concurrency',target,deadlineMs:10000}});
  await until(()=>held.has('one')&&held.has('two'));
  const ids=actor.observed.workers.map(w=>w.id);
  const shrink=resize(1);
  await until(async()=>(await snapshot())?.observed?.workers.some(w=>w.draining));
  assert.equal(held.size,2);
  held.get('two').end('released');
  const first=(await shrink).receipt;assert.equal(first.status,'applied');assert.deepEqual(first.observed.workers.map(w=>w.id),[ids[0]]);
  const pause=resize(0);
  await until(async()=>(await snapshot())?.observed?.workers.some(w=>w.draining));
  held.get('one').end('released');
  const idle=(await pause).receipt;assert.equal(idle.status,'applied');assert.equal(idle.observed.workers.length,0);
  assert.equal(hits.filter(x=>x.startsWith('/body/')).length,2);
  const resumed=(await resize(1)).receipt;assert.equal(resumed.status,'applied');const resumedId=resumed.observed.workers[0].id;
  await until(()=>held.has('three.+'));held.get('three.+').end('released');
  const [code]=await done;
  assert.equal(code,3,logs);
  assert.equal(interrupted,0);
  const expectedHits=['one','two','three.+','hook'].flatMap(label=>['/before/'+label,'/after/'+label,...(label==='hook'?[]:['/body/'+label])]);
  assert.deepEqual(hits.sort(),expectedHits.sort());
  const rows=(await readFile(join(output,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.filter(x=>x.outcome==='all' && x.label!=='COMBINED').map(x=>[x.label,x.count,x.fail]).sort(),
    [['controls hook',1,1],['controls one',1,0],['controls three.+',1,1],['controls two',1,0]]);
  const events=(await readFile(witness,'utf8')).trim().split('\n').map(JSON.parse);
  const cases=events.filter(e=>e.kind==='functional-case');
  assert.equal(cases.length,5);assert.equal(new Set(cases.map(e=>e.caseId)).size,5);
  const discovered=await discoverMocha(command,dir,script,new AbortController().signal);
  for(const item of cases)assert.equal(item.caseId,discovered.find(c=>c.title===item.label).id);
  assert.deepEqual(cases.map(e=>[e.label,e.status,e.workerId]).sort(),[
    ['controls hook','failed',resumedId],['controls one','passed',ids[0]],['controls pending','skipped',resumedId],
    ['controls three.+','failed',resumedId],['controls two','passed',ids[1]]]);
  if (process.env.MINIPERF_MOCHA_COHORT_RECEIPT) {
    await writeFile(process.env.MINIPERF_MOCHA_COHORT_RECEIPT,JSON.stringify({exit:code,interrupted,hits,initialWorkers:ids,
      receipts:[first,idle,resumed].map(r=>({status:r.status,observed:r.observed.workers})),
      cases:cases.map(({label,status,workerId,caseId,elapsedMs})=>({label,status,workerId,caseId,elapsedMs})),
      kpis:rows.filter(r=>r.outcome==='all' && r.label!=='COMBINED').map(({label,count,succ,fail})=>({label,count,succ,fail}))},null,2)+'\n');
  }
});
test('native Mocha isolation rejects shared setup and duplicate identities at discovery',native,async t=>{
  const dir=await temporary(t),script=join(dir,'suite.cjs');
  for(const [code,reason] of [
    ["before(()=>{throw Error('shared hook ran')}); it('one',()=>{})",/shared before\/after/],
    ["after(()=>{}); it('one',()=>{})",/shared before\/after/],
    ["it('duplicate',()=>{}); it('duplicate',()=>{})",/duplicate titles/],
    ["it('one',()=>{}).retries(1)",/retries/],
  ]){
    await writeFile(script,code);
    await assert.rejects(discoverMocha(command,dir,script,new AbortController().signal),reason);
  }
  await writeFile(join(dir,'.mocharc.cjs'),"throw Error('config ran')");
  await assert.rejects(discoverMocha(command,dir,script,new AbortController().signal),/config files require whole-suite/);
});

// feature: executors/mocha
test('ordinary Mocha still executes shared suite hooks once around both cases',native,async t=>{
  const dir=await temporary(t),script=join(dir,'shared.cjs'),witness=join(dir,'order');
  await writeFile(script,`const fs=require('node:fs');const step=s=>fs.appendFileSync(${JSON.stringify(witness)},s+' ');
    describe('shared',()=>{let value;before(()=>{value=1;step('setup')});it('one',()=>{if(value!==1)throw Error('missing setup');value++;step('one')});
      it('two',()=>{if(value!==2)throw Error('missing shared value');step('two')});after(()=>step('teardown'))});`);
  const config=join(dir,'plan.json');
  await writeFile(config,JSON.stringify({settings:{'artifacts-dir':join(dir,'artifacts')},modules:{mocha:{command}},execution:[{executor:'mocha',scenario:{script}}]}));
  const child=spawn(process.execPath,[cli,'-n',config],{cwd:dir,env:{...process.env,HOME:dir},stdio:'ignore'});
  assert.equal((await once(child,'close'))[0],0);
  assert.equal(await readFile(witness,'utf8'),'setup one two teardown ');
});

test('completed isolated failures reach KPIs without criteria and a dynamic retry fails admission before the second body',native,async t=>{
  const dir=await temporary(t),script=join(dir,'native.cjs'),witness=join(dir,'calls');
  for(const [name,source,exit] of [
    ['failure',"it('failed',()=>require('node:assert/strict').fail('case assertion'))",0],
    ['retry',`it('retry',function(){this.retries(1);require('node:fs').appendFileSync(${JSON.stringify(witness)},'body');throw Error('retry requested')})`,1],
  ]){
    const output=join(dir,name),config=join(dir,name+'.json');
    await writeFile(script,source);
    await writeFile(config,JSON.stringify({settings:{'artifacts-dir':output},modules:{mocha:{command,caseIsolation:true}},execution:[{executor:'mocha',scenario:{script}}]}));
    const child=spawn(process.execPath,[cli,'-n',config],{cwd:dir,env:{...process.env,HOME:dir},stdio:'ignore'});
    assert.equal((await once(child,'close'))[0],exit);
    if(name==='failure'){
      const rows=(await readFile(join(output,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
      assert.deepEqual(rows.filter(r=>r.label==='failed' && r.outcome==='all').map(r=>[r.count,r.succ,r.fail]),[[1,0,1]]);
    }else assert.equal(await readFile(witness,'utf8'),'body');
  }
});
