// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {validate} from '../dist/schemas/index.js';

const cli = resolve('dist/cli.js');
const secret = 'fixture-private-criterion-message';
function invoke(cwd,args,code=0,env={}) {
  const cmd = spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',timeout:30000,
    env:{...process.env,MAXOPERF_RUNNER_ID:'stable-runner',...env}});
  assert.equal(cmd.status,code,cmd.stderr+cmd.stdout);
  return cmd.stdout+cmd.stderr;
}
async function replay(t) {
  const root = await mkdtemp(join(tmpdir(),'criteria-results-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1710000000000,25,checkout,200,ok,true\n1710000000000,75,checkout,503,retry,false\n');
  async function produce(name,criteria,code,{scoped=false,env={}}={}) {
    const dir = join(root,name);
    const execution = {executor:'external-results-loader','data-file':'input.jtl',scenario:'checkout',...(scoped&&{criteria})};
    await writeFile(join(root,name+'.json'),JSON.stringify({
      settings:{'artifacts-dir':dir,captureErrorBodies:false},scenarios:{checkout:{}},execution:[execution],
      reporting:scoped?[]:[{module:'passfail',criteria}],
    }));
    const output = invoke(root,['-n',name+'.json'],code,env);
    return {dir,output};
  }
  return {root,produce};
}
const rules = threshold => ['hits>100',{subject:'fail',condition:'>',threshold,message:secret}];
const read = async (dir,name) => JSON.parse(await readFile(join(dir,name),'utf8'));
const verdictKeys = ['artifact_id','kind','schema_version','streams','verdict'];

test('a failing run lists each rule with its outcome and the rule as written',async t=>{
  const {produce} = await replay(t);
  const {dir} = await produce('failed',rules(0),3);
  const file = await read(dir,'miniperf-criteria.json');
  assert.deepEqual(validate('criteria-results','1.0.0',file),[]);
  assert.deepEqual(file.criteria.map(({rule,outcome,fail,actual})=>({rule,outcome,fail,actual})),
    [{rule:1,outcome:'ok',fail:true,actual:2},{rule:2,outcome:'breached',fail:true,actual:1}]);
  assert.deepEqual(file.criteria[1].written,{subject:'fail',condition:'>',threshold:'0'});
  assert.deepEqual(file.criteria[0].written,{subject:'hits',condition:'>',threshold:'100'});
  assert.equal(file.criteria[1].threshold,0);
  for (const name of await readdir(dir,{recursive:true})) {
    if (!/\.(json|ldjson|log|txt|yml|yaml)$/.test(name)) continue;
    const text = await readFile(join(dir,name),'utf8');
    if (name.includes('effective') || name.includes('merged') || name.endsWith('.log')) continue;
    assert.ok(!text.includes(secret),name+' holds the message');
  }
});

test('a passing run lists every rule as ok',async t=>{
  const {produce} = await replay(t);
  const {dir} = await produce('completed',rules(1),0);
  const file = await read(dir,'miniperf-criteria.json');
  assert.deepEqual(file.criteria.map(row=>row.outcome),['ok','ok']);
  assert.deepEqual(validate('criteria-results','1.0.0',file),[]);
});

test('the verdict file keeps its shape and a reader works without the rule results',async t=>{
  const {root,produce} = await replay(t);
  const {dir} = await produce('failed',rules(0),3);
  const verdict = await read(dir,'miniperf-verdict.json');
  assert.deepEqual(Object.keys(verdict).sort(),verdictKeys);
  assert.deepEqual(validate('saved-run-record','1.0.0',verdict),[]);
  assert.deepEqual(verdict.verdict,{status:'failed',exit_code:3,reason:'criterion_failed',criterion:{rule:2}});
  assert.match(invoke(root,['inspect',dir,'--plain']),/Original run FAILED · exit 3/);
  await unlink(join(dir,'miniperf-criteria.json'));
  assert.match(invoke(root,['inspect',dir,'--plain']),/Original run FAILED · exit 3/);
});

test('a rule on one execution names its execution',async t=>{
  const {produce} = await replay(t);
  const {dir} = await produce('scoped',['fail>0'],3,{scoped:true});
  const file = await read(dir,'miniperf-criteria.json');
  assert.equal(file.criteria.length,1);
  assert.deepEqual([file.criteria[0].rule,file.criteria[0].execution,file.criteria[0].outcome],[1,1,'breached']);
});

test('an invalid result profile stops the run before any work and does not echo the value',async t=>{
  const {root,produce} = await replay(t);
  const {output} = await produce('bad',rules(1),1,{env:{MINIPERF_RESULT_PROFILE:'bogus'}});
  assert.ok(!output.includes('bogus'),output);
  assert.match(output,/MINIPERF_RESULT_PROFILE/);
  await assert.rejects(readdir(join(root,'bad')),{code:'ENOENT'});
});

test('a label that never appeared fails a local run and only warns on the platform',async t=>{
  const {produce} = await replay(t);
  const rule = [{subject:'fail',condition:'>',threshold:0,label:'nope'}];
  const local = await produce('missing',rule,3);
  assert.deepEqual((await read(local.dir,'miniperf-criteria.json')).criteria.map(row=>[row.outcome,row.fail]),[['breached',true]]);
  const platform = await produce('platform',rule,0,{env:{MINIPERF_RESULT_PROFILE:'platform'}});
  assert.match(platform.output,/has no data/);
  const row = (await read(platform.dir,'miniperf-criteria.json')).criteria[0];
  assert.deepEqual([row.outcome,row.label,row.written.label],['no-data','nope','nope']);
});
