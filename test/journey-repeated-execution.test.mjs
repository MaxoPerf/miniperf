// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney,editJourney,inspectJourney,runJourney} from '@maxoperf/miniperf';
import {inspectFrozenPlan} from '../dist/journey/api.js';
import {reader} from './helpers-reader.mjs';

async function fixture(t,steps,rows=[{concurrency:1},{concurrency:2,iterations:3}]){
  const root=await mkdtemp(join(tmpdir(),'mp-repeated-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(file,stringify({
    execution:rows.map(row=>({scenario:'cart',...row})),
    scenarios:{cart:{steps}}
  }));
  const lock=()=>readFile(join(root,'shop.lock.yaml'),'utf8');
  return {file,lock,options:{signal:t.signal,directory:join(root,'results')}};
}

test('repeated load rows share provider decisions, selective edits and frozen runtime nodes',async t=>{
  const {file,lock,options}=await fixture(t,[
    {ai:{mode:'runtime',action:'assert',instruction:'Check total'}},
    {id:'open',ai:'Choose cart'}
  ]);
  let calls=0;
  const compileProvider={compile:async()=>[{click:{css:'#cart'+ ++calls}}]};
  for(const [index,extra] of [{},{scenario:'cart',step:'open'}].entries()){
    const result=await compileJourney(file,{...options,compileProvider,...extra});
    assert.equal(calls,index+1);
    assert.deepEqual(result.generated,['cart.open']);
    assert.deepEqual(result.scenarios.map(s=>[s.concurrency,s.iterations,s.steps]),[[1,1,2],[2,3,2]]);
    assert.equal(parse(await lock()).scenarios.cart.steps[0].actions[0].click.css,'#cart'+calls);
    const frozen=await inspectFrozenPlan(file,t.signal);
    assert.equal(frozen.users,3);
    const [first,second]=frozen.executions;
    assert.equal(first.runtimeSteps.length,1);
    assert.deepEqual(second.runtimeSteps,first.runtimeSteps);
  }
});

test('live compilation visits a repeated scenario once and frozen replay executes every load row',async t=>{
  let visits=0;
  const server=createServer((req,res)=>{visits++;res.end('ok');});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const url='http://127.0.0.1:'+server.address().port+'/cart';
  const {file,options}=await fixture(t,[{request:{url}}]);
  await compileJourney(file,{...options,live:true});
  assert.equal(visits,1);
  const run=await runJourney(file,{...options,frozen:true});
  assert.equal(run.completed,7);
  assert.equal(visits,8);

  const repeated=await fixture(t,[{request:{url:'${tunnel.shop}/item'}}]);
  const tunnels={shop:()=>({
    url:writeFile(repeated.file,'scenarios: {}').then(()=>new URL(url).origin),
    done:new Promise(()=>{}),async close(){}
  })};
  await assert.rejects(compileJourney(repeated.file,{...options,live:true,tunnels}),/Project changed/);
  assert.equal(visits,8);
  await assert.rejects(repeated.lock(),{code:'ENOENT'});
});

test('different executors may share deterministic actions but require separate runtime evidence',async t=>{
  const rows=[{executor:'journey'},{executor:'http'}];
  const local=await fixture(t,[{ai:'Click CSS #continue'}],rows);
  await compileJourney(local.file,{...local.options,provider:reader});
  await compileJourney(local.file,{...local.options,frozen:true});
  const runtime=await fixture(t,[{ai:{mode:'runtime',action:'assert',instruction:'Check total'}}],rows);
  await assert.rejects(compileJourney(runtime.file,runtime.options),/cart.*incompatible/i);
  await assert.rejects(runtime.lock(),{code:'ENOENT'});
});

test('incompatible repeated executions fail before provider calls, tunnels or publication',async t=>{
  const {file,lock,options}=await fixture(t,[
    {request:{url:'${tunnel.shop}/item'}},{ai:'Choose cart'}
  ],[{executor:'browser'},{executor:'http'}]);
  let calls=0;
  const compileProvider={compile:async()=>{calls++;return [{click:{css:'#cart'}}];}};
  const tunnels={shop(){calls++;throw Error('unexpected tunnel');}};
  for(const task of [
    ()=>compileJourney(file,{...options,compileProvider}),
    ()=>compileJourney(file,{...options,compileProvider,live:true,tunnels}),
    ()=>runJourney(file,{...options,compileProvider,tunnels}),
  ]){
    await assert.rejects(task(),/cart.*incompatible/i);
    assert.equal(calls,0);
    await assert.rejects(lock(),{code:'ENOENT'});
  }
});

for(const format of ['requests','actions','script']){
  test('inspection and edits reject steps mixed with '+format+' in either order',()=>{
    for(const keys of [['steps',format],[format,'steps']]){
      const yaml='scenarios:\n  cart:\n'+keys.map(key=>'    '+key+': []\n').join('');
      for(const check of [()=>inspectJourney(yaml),()=>editJourney(yaml,[])]){
        assert.throws(check,error=>{
          assert.match(error.message,/miniperf.yaml:4:5 .* conflicts with .* at 3:5/);
          assert.deepEqual(error.diagnostic.first,{line:3,column:5});
          return true;
        });
      }
    }
  });
}

test('a compile-on-run line compiles once for all load rows, before any load, on each run',async t=>{
  const {file,lock,options}=await fixture(t,[{ai:{mode:'compile-on-run',instruction:'Choose cart'}}]);
  let calls=0;
  const compileProvider={compile:async()=>[{click:{css:'#cart'+ ++calls}}]};
  for(const run of [1,2]){
    // Stopping at review proves the single decision is made during preparation: no browser or load starts.
    await assert.rejects(runJourney(file,{...options,compileProvider}),/resolves again on the next run/);
    assert.equal(calls,run);
    assert.equal(parse(await lock()).scenarios.cart.steps[0].actions[0].click.css,'#cart'+run);
  }
});
