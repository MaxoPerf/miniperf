import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {stringify} from 'yaml';
import * as sdk from '@maxoperf/miniperf';

async function fixture(t){
  const root=await mkdtemp(join(process.cwd(),'.guidance-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'miniperf.yaml');
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args,'--json'],{cwd:root})).stdout);
  const write=(name,doc)=>writeFile(join(root,name),typeof doc==='string'?doc:stringify(doc));
  await write('guide.md','Private style guide\n');
  await write('local.md','Scenario guidance');
  await write('inner.yaml',{mode:'runtime',directives:['Inner rule'],steps:[
    {id:'choose',directives:['Step rule'],ai:{instruction:'Find the book',directives:['AI rule']}},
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
  assert.deepEqual(prompts,[[...directives,'Find the book'].join('\n')]);
  assert.doesNotMatch(await readFile(join(root,'miniperf.lock.yaml'),'utf8'),/Private style|Temporary|Find the book/);
  await cli('compile','--frozen',...args);
  await assert.rejects(cli('compile','--frozen'),/stale/);
});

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
