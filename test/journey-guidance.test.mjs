// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {stringify} from 'yaml';
import * as sdk from '@maxoperf/miniperf';
import {readerEnv} from './helpers-reader.mjs';

async function fixture(t){
  const {env}=await readerEnv(t);
  const root=await mkdtemp(join(process.cwd(),'.guidance-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'miniperf.yaml');
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args,'--json'],{cwd:root,env})).stdout);
  const write=(name,doc)=>writeFile(join(root,name),typeof doc==='string'?doc:stringify(doc));
  await write('guide.md','Private style guide\n');
  await write('local.md','Scenario guidance');
  await write('inner.yaml',{mode:'runtime',directives:['Inner rule'],steps:[
    {id:'choose',directives:['Step rule'],ai:{instruction:'Find the book',action:'act',directives:['AI rule']}},
    {id:'verify',ai:{instruction:'Check it',mode:'runtime',action:'assert'}}
  ]});
  await write('outer.yaml',{directives:['Outer rule'],steps:[
    {id:'nested',use:'./inner.yaml',mode:'compiled',directives:['Nested call']}
  ]});
  const project={workspace:{instructions:['guide.md'],directives:['Shared rule'],ai:{mode:'runtime'}},
    ai:{mode:'compiled'},directives:['Project rule'],scenarios:{shop:{
      ai:{mode:'auto'},instructions:['local.md'],directives:['Scenario rule'],steps:[
        {id:'order',use:'./outer.yaml',directives:['Outer call']},
        {ai:'Click #finish'}
      ]
    }}};
  await write('miniperf.yaml',project);
  return {root,file,cli,write,project};
}

// feature: cliFlags/directive cliFlags/show-guidance
test('plan and SDK expose nested origins, final mode and effective provider order without sending project data',async t=>{
  const {root,file,cli}=await fixture(t);
  const args=['--directive','Temporary one','--directive','Temporary two'];
  const plan=await cli('plan','--explain',...args);
  const [first,second,last]=plan.scenarios[0].resolution;
  assert.equal(first.id,'order.nested.choose');
  assert.equal(first.path,'steps[0]');
  assert.equal(first.source.path,'steps[0]');
  assert.equal(first.source.file,'inner.yaml');
  assert.deepEqual(first.source.calls,['outer.yaml','inner.yaml']);
  assert.equal(first.mode,'compiled');
  assert.equal(first.modeSource,'call');
  assert.equal(second.mode,'runtime');
  assert.equal(second.modeSource,'ai');
  assert.equal(last.modeSource,'scenario');
  assert.doesNotMatch(JSON.stringify(plan),/Private style|Shared rule|Find the book|Temporary one/);
  assert.deepEqual(first.guidance.map(g=>g.scope),['workspace','workspace','project','scenario','scenario','flow','call','flow','call','step','ai','temporary','temporary']);
  assert.equal(first.guidance[0].file,'guide.md');
  await assert.rejects(readFile(join(root,'miniperf.lock.yaml')),{code:'ENOENT'});
  const options={directives:['Temporary one','Temporary two'],explain:true,showGuidance:true};
  const shown=await cli('plan','--explain','--show-guidance',...args);
  assert.deepEqual(sdk.planJourney(file,options),shown.scenarios);
  const directives=shown.scenarios[0].resolution[0].guidance.map(g=>g.text);
  const prompts=[];
  const provider={async compile(text){prompts.push(text);return [{click:{css:'#book'}}];}};
  const signal=new AbortController().signal;
  await sdk.compileJourney(file,{signal,provider,directives:options.directives});
  assert.deepEqual(prompts,[[...directives,'Find the book'].join('\n'),[
    'Earlier steps in this scenario. The browser is already on the page these steps left it on. Continue from there; do not repeat them.',
    'order.nested.choose "Find the book" => [{"click":{"css":"#book"}}]',
    'Private style guide','Shared rule','Project rule','Scenario guidance','Scenario rule','Temporary one','Temporary two','Click #finish'
  ].join('\n')]);
  assert.doesNotMatch(await readFile(join(root,'miniperf.lock.yaml'),'utf8'),/Private style|Temporary|Find the book/);
  await cli('compile','--frozen',...args);
  await assert.rejects(cli('compile','--frozen'),/stale/);
});

// integration feature: projectKeys/workspace
test('workspace defaults and explicit step overrides are explained and invalid inputs fail before inference',async t=>{
  const {file,write,project,cli}=await fixture(t);
  delete project.ai;
  delete project.scenarios.shop.ai;
  project.scenarios.shop.steps=[{ai:{instruction:'Check',action:'assert'}},{mode:'compiled',ai:'Click #ok'}];
  await write('miniperf.yaml',project);
  const [a,b]=sdk.planJourney(file,{explain:true})[0].resolution;
  assert.deepEqual([a.mode,a.modeSource,b.mode,b.modeSource],['runtime','workspace','compiled','step']);
  await assert.rejects(cli('plan','--show-guidance'),/explain/);
  await assert.rejects(cli('compile','--explain'),/plan/);
  await assert.rejects(cli('plan','--directive',' '),/temporary/);
  project.workspace.ai.mode='made-up';
  await write('miniperf.yaml',project);
  assert.throws(()=>sdk.planJourney(file),/mode/);
});

test('offline decision estimate expands flows, loops, branches and every configured browser',async t=>{
  const {file,write,cli}=await fixture(t);
  const steps=[{transaction:'reserve',steps:[{repeat:2,do:[{if:'ready',then:[
    {use:'./inner.yaml',mode:'runtime',id:'active'}
  ],else:[{use:'./inner.yaml',mode:'compiled',id:'alternative'}]}]}]},
    {'for-each':[1,2,3],as:'row',steps:[{mode:'runtime',ai:{instruction:'Check item',action:'assert'}}]}];
  await write('miniperf.yaml',{execution:[{scenario:'shop',concurrency:100,iterations:10}],
    scenarios:{shop:{steps,browsers:['chrome','firefox']}}});
  const result=await cli('plan','--explain');
  assert.deepEqual(result.scenarios[0].runtimeAI,{perIteration:7,initialDecisions:14000,decisionsPerStep:3,peakDemand:42000,runBudget:{decisionsPerRun:30,status:'initial-demand-over-limit',maxDecisions:30}});
  const one=sdk.planJourney(file,{explain:true,browsers:['chrome']})[0];
  assert.equal(one.runtimeAI.initialDecisions,7000);
  assert.equal(one.runtimeAI.peakDemand,21000);
  await assert.rejects(readFile(file.replace('.yaml','.lock.yaml')),{code:'ENOENT'});
});

test('unknown repetition and finite precision never produce a false zero or rounded decision budget',async t=>{
  const {file,write}=await fixture(t);
  async function estimate(steps,pacing={}){
    await write('miniperf.yaml',{execution:[{scenario:'a',...pacing}],scenarios:{a:{ai:{mode:'runtime'},steps}}});
    return sdk.planJourney(file,{explain:true})[0].runtimeAI;
  }
  const check={ai:{instruction:'Check order',action:'assert'}};
  const dynamic={repeat:'${rows}',steps:[check]};
  assert.equal((await estimate([dynamic])).peakDemand,null);
  assert.equal((await estimate([{repeat:0,steps:[dynamic]}])).peakDemand,0);
  assert.equal((await estimate([{...dynamic,steps:[{ai:'Click #cart',mode:'compiled'}]}])).initialDecisions,0);
  assert.deepEqual(await estimate([check],{duration:'1m'}),{perIteration:1,initialDecisions:null,decisionsPerStep:3,peakDemand:null,runBudget:{decisionsPerRun:30,status:'unknown',maxDecisions:30}});
  assert.equal((await estimate([check],{iterations:Number.MAX_SAFE_INTEGER})).peakDemand,null);
  assert.equal((await estimate([check],{iterations:10,duration:'1m'})).peakDemand,30);
});

test('all selected executions share one decision limit',async t=>{
  const {file,write}=await fixture(t);
  const scenario={steps:[{ai:{instruction:'Inspect',action:'assert'},mode:'runtime'}]};
  const plan=iterations=>write('miniperf.yaml',{scenarios:{a:scenario,b:scenario},
    execution:['a','b'].map(scenario=>({scenario,iterations}))});
  await plan(5);
  const budget=()=>sdk.planJourney(file,{explain:true})[0].runtimeAI.runBudget;
  assert.equal(budget().status,'within-limit');
  await plan(6);
  assert.equal(budget().status,'follow-ups-may-exceed-limit');
  await plan(16);
  assert.equal(budget().status,'initial-demand-over-limit');
  assert.equal(sdk.planJourney(file,{explain:true,scenario:'b'})[0].runtimeAI.runBudget.status,'follow-ups-may-exceed-limit');
});

test('file directives preserve legacy prompts, order, flow-relative paths and frozen pins',async t=>{
  const {root,project,file,write,cli}=await fixture(t);
  const plan=()=>sdk.planJourney(file,{explain:true,showGuidance:true})[0].resolution[0].guidance;
  const legacy=plan().map(g=>g.text);
  delete project.workspace.instructions;
  project.workspace.directives.unshift({file:'guide.md'});
  await write('miniperf.yaml',project);
  assert.deepEqual(plan().map(g=>g.text),legacy);
  const {mkdir}=await import('node:fs/promises');
  await mkdir(join(root,'flows'));
  await write('flows/style.md','Shared rule');
  await write('flows/cart.yaml',{directives:['Before',{file:'style.md'},'After'],steps:[{ai:'Open cart'}]});
  await write('miniperf.yaml',{scenarios:{shop:{steps:[{use:'./flows/cart.yaml',directives:[{file:'local.md'}]}]}}});
  const args=await cli('plan','--explain','--show-guidance');
  assert.deepEqual(args.scenarios[0].resolution[0].guidance.map(g=>g.text),['Before','Shared rule','After','Scenario guidance']);
  const prompts=[];
  await sdk.compileJourney(file,{signal:t.signal,compileProvider:{compile:async text=>{prompts.push(text);return [{click:{css:'#cart'}}];}}});
  assert.deepEqual(prompts,['Before\nShared rule\nAfter\nScenario guidance\nOpen cart']);
  await sdk.compileJourney(file,{signal:t.signal,frozen:true});
  await write('flows/style.md','Changed');
  await assert.rejects(sdk.compileJourney(file,{signal:t.signal,frozen:true}));
  for(const entry of [{file:''},{file:1},{file:'local.md',extra:true},{file:'../outside.md'},{file:'${name}'},null]){
    await write('miniperf.yaml',{directives:[entry],scenarios:{shop:{steps:[{ai:'Open cart'}]}}});
    assert.throws(()=>sdk.planJourney(file));
  }
});

test('flow parameters cannot select local directive files',async t=>{
  const {file,write}=await fixture(t);
  for(const [entry,arg] of [[{file:'${name}'},'guide.md'],['${name}',{file:'guide.md'}]]){
    await write('cart.yaml',{steps:[{ai:{instruction:'Open cart',directives:[entry]}}]});
    await write('miniperf.yaml',{scenarios:{shop:{steps:[{use:'./cart.yaml',with:{name:arg}}]}}});
    assert.throws(()=>sdk.planJourney(file),/literal/);
  }
});

test('guide authors to the right scope and distinguish goals from files before execution',async t=>{
  const {write,file,cli}=await fixture(t);
  const source='scenarios:\n  main:\n    steps:\n      - ai: Open cart\n';
  for(const [yaml,line,column,hint] of [
    ['directive: SECRET\n'+source,1,1,/directives.*list/],
    ['workspace: {ai: {directives: [SECRET]}}\n'+source,1,18,/outside ai/],
    [source.replace('    steps:', '    ai: {instruction: SECRET}\n    steps:'),3,10,/goal/],
    [source.replace('Open cart','{instructions: [SECRET]}'),4,14,/instruction.*goal/],
    [source+'        directives: SECRET\n',5,9,/directives.*list/],
    [source+'        directives: [{file: SECRET, extra: true}]\n',5,22,/file/]
  ]){
    await write('miniperf.yaml',yaml);
    assert.throws(()=>sdk.planJourney(file),error=>{
      assert.equal(error.diagnostic?.code,'invalid_guidance',yaml);
      assert.deepEqual([error.diagnostic.line,error.diagnostic.column],[line,column]);
      assert.match(error.message,hint);
      assert.doesNotMatch(error.message,/SECRET/);
      return true;
    });
  }
  await assert.rejects(cli('plan'),/miniperf.yaml:5:22 .*file/);
  await write('miniperf.yaml',{scenarios:{s:{steps:[{request:{url:'https://example.test',json:{directive:'ok',instructions:'ok'}}}]}}});
  assert.equal(sdk.planJourney(file).length,1);
});

test('flows can still accept an entire inline rule list while file paths remain literal',async t=>{
  const {file,write}=await fixture(t);
  await write('cart.yaml',{steps:[{ai:{instruction:'Open cart',directives:'${rules}'}}]});
  const use=rules=>write('miniperf.yaml',{scenarios:{shop:{steps:[{use:'./cart.yaml',with:{rules}}]}}});
  await use(['Guest only','Verify total']);
  const [step]=sdk.planJourney(file,{explain:true,showGuidance:true})[0].resolution;
  assert.deepEqual(step.guidance.map(item=>item.text),['Guest only','Verify total']);
  await use([{file:'guide.md'}]);
  assert.throws(()=>sdk.planJourney(file),/literal/);
});

test('reject incomplete runtime steps before any inference or lock publication, including inherited mode',async t=>{
  const {file,write,cli}=await fixture(t);
  const calls=[];
  const options={signal:t.signal,compileProvider:{compile:async text=>{
    calls.push(text);
    return [{click:{css:'#book'}}];
  }}};
  const first={ai:'Choose a book'};
  for(const ai of [{instruction:'PRIVATE',input:'PRIVATE'},{instruction:'PRIVATE',action:null},{instruction:'PRIVATE',action:'unknown'},
    {instruction:'PRIVATE',action:'type'}]){
    await write('cart.yaml',{steps:[{if:'ready',then:[{ai}]}]});
    await write('miniperf.yaml',{scenarios:{shop:{steps:[first,{use:'./cart.yaml',mode:'runtime'}]}}});
    const invalid=error=>error.diagnostic?.code==='invalid_runtime_action'&&!error.message.includes('PRIVATE');
    await assert.rejects(sdk.compileJourney(file,options),invalid);
    assert.deepEqual(calls,[]);
    assert.throws(()=>sdk.planJourney(file),invalid);
    assert.throws(()=>sdk.previewJourneyBundle(file),invalid);
    await assert.rejects(readFile(file.replace('.yaml','.lock.yaml')),{code:'ENOENT'});
  }
  await assert.rejects(cli('plan'),/runtime.*input/i);
  await write('miniperf.yaml',{workspace:{ai:{mode:'runtime'}},scenarios:{shop:{steps:[
    {ai:'Choose a book',mode:'auto'},{ai:'Check book'}
  ]}}});
  await sdk.compileJourney(file,options);
  assert.deepEqual(calls,['Choose a book']);
});
