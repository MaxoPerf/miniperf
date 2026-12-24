// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {parse} from 'yaml';
import * as sdk from '@maxoperf/miniperf';
import {readProject} from '../dist/journey/project.js';

async function fixture(t,yaml,flows){
  const root=await mkdtemp(join(process.cwd(),'.rewrite-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'flows'));
  await writeFile(join(root,'miniperf.yaml'),yaml);
  for(const [name,body] of Object.entries(flows))await writeFile(join(root,'flows',name),body);
  const file=join(root,'miniperf.yaml');
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'project',...args,'--json'],{cwd:root})).stdout);
  const expanded=()=>{const [plan]=readProject(file).plans;return [plan.steps.map(s=>s.ai),plan.resolution.map(r=>[r.mode,r.guidance.map(g=>g.text)])];};
  return {root,file,cli,expanded};
}
const login='parameters: {WHO: string}\ndirectives: [Guest only]\nsteps:\n  - ai: Type ${WHO} into Name\n  - ai: Click Sign in\n';

test('suggest an existing flow for a matching run and replace it without changing the expansion',async t=>{
  const plain=login.replace('directives: [Guest only]\n','');
  const source='# keep\nscenarios:\n  main:\n    steps:\n      - ai: Open the shop\n      - ai: Type Ada into Name\n      - ai: Click Sign in\n      - ai: Buy it # last\n';
  const {file,cli,expanded}=await fixture(t,source,{'login.yaml':plain,'other.yaml':'steps: [{ai: Nope}, {ai: Never}]'});
  const before=expanded();
  const {suggestions}=await cli('flow-suggest','--scenario','main');
  assert.equal(suggestions.length,1);
  assert.deepEqual([suggestions[0].flow,suggestions[0].from,suggestions[0].count,suggestions[0].parameters],['login',1,2,['WHO']]);
  assert.equal(await readFile(file,'utf8'),source);
  await assert.rejects(cli('flow-suggest','--scenario','main','--apply','--revision','0'.repeat(64)),/revision/);
  await cli('flow-suggest','--scenario','main','--apply','--revision',suggestions[0].revision);
  const after=await readFile(file,'utf8');
  assert.match(after,/# keep/);
  assert.match(after,/# last/);
  assert.deepEqual(parse(after).scenarios.main.steps[1],{use:'login',with:{WHO:'Ada'}});
  assert.deepEqual(expanded(),before);
  assert.deepEqual((await cli('flow-suggest','--scenario','main')).suggestions,[]);
});

test('detach one call into editable steps, keeping guidance, nested calls and the reviewed pin',async t=>{
  const source='scenarios:\n  main:\n    steps:\n      - use: login\n        with: {WHO: Ada}\n      - ai: Buy it\n';
  const {file,root,cli,expanded}=await fixture(t,source,{'login.yaml':login.replace('steps:\n','steps:\n  - use: ./open.yaml\n'),
    'open.yaml':'steps: [{ai: Open the shop}]'});
  const review=sdk.previewFlowSnapshot(file,'main');
  await sdk.pinJourneyFlows(file,'main',review.revision);
  const before=expanded();
  await rm(join(root,'flows'),{recursive:true});
  const preview=await cli('flow-detach','--scenario','main','--step','steps[0]');
  assert.doesNotMatch(JSON.stringify(preview),/Sign in|Ada/);
  await cli('flow-detach','--scenario','main','--step','steps[0]','--apply','--revision',preview.revision);
  const scenario=parse(await readFile(file,'utf8')).scenarios.main;
  assert.deepEqual(scenario.steps[0],{use:'flows/open.yaml',directives:['Guest only']});
  assert.deepEqual(scenario.steps[1],{ai:'Type Ada into Name',directives:['Guest only']});
  assert.notEqual(scenario.flowSnapshot,review.snapshot);
  assert.deepEqual(expanded(),before);
});

// feature: cliFlags/step
test('detaching the last pinned call removes the snapshot, and unpreservable calls fail',async t=>{
  const {file,cli}=await fixture(t,'scenarios:\n  main:\n    steps:\n      - use: a\n',{'a.yaml':'steps: [{ai: Click A}]'});
  const review=sdk.previewFlowSnapshot(file,'main');
  await sdk.pinJourneyFlows(file,'main',review.revision);
  const preview=await cli('flow-detach','--scenario','main','--step','steps[0]');
  await cli('flow-detach','--scenario','main','--step','steps[0]','--apply','--revision',preview.revision);
  assert.deepEqual(parse(await readFile(file,'utf8')).scenarios.main,{steps:[{ai:'Click A'}]});
  await assert.rejects(cli('flow-detach','--scenario','main','--step','steps[0]'),/flow call/);
});

test('detaching keeps the directives and mode that a plain sentence inherits',async t=>{
  const {file,cli,expanded}=await fixture(t,'scenarios:\n  main:\n    steps:\n      - use: login\n',
    {'login.yaml':'mode: compile-on-run\ndirectives: [Guest only]\nsteps:\n  - Click Sign in\n'});
  const preview=await cli('flow-detach','--scenario','main','--step','steps[0]');
  await cli('flow-detach','--scenario','main','--step','steps[0]','--apply','--revision',preview.revision);
  assert.deepEqual(parse(await readFile(file,'utf8')).scenarios.main.steps,[{ai:'Click Sign in',directives:['Guest only'],mode:'compile-on-run'}]);
  assert.equal(expanded()[1][0][0],'compile-on-run');
});
