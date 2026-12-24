// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {compileNativeApi} from '@maxoperf/miniperf';
import {validate} from '../dist/schemas/index.js';

function assertCliSummary({status,stderr,stdout},summary){
  assert.equal(status,0,stderr);
  const output=JSON.parse(stdout);
  assert.deepEqual(validate('journey-native-summary','1.0.0',output),[]);
  assert.deepEqual(output,{...summary,files:[...summary.files,'source-map.json'],schemaVersion:'1.0.0'});
}

test('documented native API project exports offline with identical SDK and CLI output',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'native-api-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const guide=readFileSync('site/guides/native-api.md','utf8');
  const yaml=guide.split('```yaml\n')[1].split('```')[0];
  writeFileSync(join(cwd,'api.yaml'),yaml);
  const run=(...args)=>spawnSync(process.execPath,[resolve('dist/cli.js'),...args],{cwd,encoding:'utf8',timeout:15000});
  for(const name of ['k6','jmeter','gatling','locust']){
    const {summary,files,steps}=compileNativeApi(yaml,name);
    assert.equal(summary.runtimeCalls,6);
    assert.equal(summary.requests,6);
    assert.equal(steps[0].stepId,'available');
    const plan=run('plan','api.yaml','-executor',name,'--json');
    assertCliSummary(plan,summary);
    assert.equal(existsSync(join(cwd,name)),false);
    const args=['compile','api.yaml','--executor',name,'--output',name,'--json'];
    const compiled=run(...args);
    assertCliSummary(compiled,summary);
    assert.equal(run(...args).status,1);
    // Every native label traces to its YAML step. Only an exported project carries the map, never the files a run executes.
    const map=JSON.parse(readFileSync(join(cwd,name,'source-map.json'),'utf8'));
    assert.equal(map.executor,name);
    assert.deepEqual(map.requests[0],{label:'lookup',yaml:['scenarios',map.scenario,'steps',0]});
    assert.equal(files['source-map.json'],undefined);
    for(const [file,text] of Object.entries(files)){
      assert.equal(readFileSync(join(cwd,name,file),'utf8'),text);
      assert.ok(!text.includes(steps[0].instruction));
    }
  }
  for(const args of [['compile','--live'],['compile'],['plan','--output','wrong'],['run']]){
    const rejected=run(...args,'api.yaml','--executor','k6');
    assert.equal(rejected.status,1,rejected.stderr);
    assert.match(rejected.stderr,/--executor|--output/);
  }
  const plain=run('plan','api.yaml');
  assert.match(plain.stdout,/HTTP journey/);
  assert.match(plain.stdout,/6 initial decisions/);
  assert.doesNotMatch(plain.stdout,/per browser/);
  assert.match(run('compile','api.yaml','--output','ignored').stderr,/--executor k6/);
  assert.match(run('run','api.yaml','--executor','k6','--provider','local','--plain').stderr,/--runtime-provider/);
  assert.throws(()=>compileNativeApi(yaml,'constructor'),/executor/);
});

test('native planning fails promptly on a FIFO without a writer',{skip:process.platform==='win32'},t=>{
  const cwd=mkdtempSync(join(tmpdir(),'native-fifo-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  assert.equal(spawnSync('mkfifo',['api.yaml'],{cwd}).status,0);
  const result=spawnSync(process.execPath,[resolve('dist/cli.js'),'plan','api.yaml','--executor','k6'],{cwd,encoding:'utf8',timeout:5000});
  assert.equal(result.error,undefined);
  assert.equal(result.status,1);
  assert.match(result.stderr,/regular API file/i);
});
