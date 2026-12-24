// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {inferVersion,minimumVersion,validate} from '../dist/schemas/index.js';
import {readerEnv} from './helpers-reader.mjs';

test('journey CLI summaries preserve the plan and compile JSON fields across modes',async t=>{
  const cwd=await mkdtemp(join(process.cwd(),'.output-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await writeFile(join(cwd,'miniperf.yaml'),`directives: [Use the cart]
scenarios:
  cart:
    steps:
      - id: buy
        ai: Click CSS "#buy"
`);
  const {env,calls}=await readerEnv(t);
  async function cli(command,...args){
    const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),command,'--json',...args],{cwd,env,timeout:15000});
    const result=JSON.parse(stdout);
    // A compile that reports provider lines has the newer summary version.
    assert.equal(result.schemaVersion,command==='compile'?'1.2.0':'1.0.0');
    assert.deepEqual(validate('journey-'+command,result.schemaVersion,result),[]);
    assert.equal(result.scenarios[0].name,'cart');
    return result;
  }
  const {scenarios}=await cli('plan');
  const explained=await cli('plan','--explain');
  const shown=await cli('plan','--explain','--show-guidance');
  assert.equal(explained.scenarios[0].resolution[0].guidance[0].text,undefined);
  assert.equal(shown.scenarios[0].resolution[0].guidance[0].text,'Use the cart');
  shown.scenarios[0].resolution[0].source.calls=[42];
  assert.ok(validate('journey-plan','1.0.0',shown).length);
  for(const flags of [['--step','buy'],['--preview'],['--until','buy'],['--changed'],[],['--frozen']]){
    const summary=await cli('compile',...flags);
    assert.deepEqual(summary.scenarios,scenarios);
    assert.equal(summary.steps,1);
    assert.ok(validate('journey-compile',summary.schemaVersion,{...summary,steps:-1}).length);
  }
  assert.equal(calls().length,1);
});

test('each summary accepts additive fields and rejects missing or unsupported discriminators',async()=>{
  const fixtures=JSON.parse(await readFile('schemas/fixtures/journey-output.json','utf8'));
  for(const {id,value,version} of fixtures){
    const key='schemaVersion' in value?'schemaVersion':'version';
    assert.deepEqual(validate(id,version,{...value,extension:true}),[]);
    for(const infer of [inferVersion,minimumVersion]){
      assert.equal(infer(id,value),version);
      for(const invalid of [undefined,2,'2.0.0']){
        const bad={...value,[key]:invalid};
        assert.throws(()=>infer(id,bad));
        assert.ok(validate(id,version,bad).length);
      }
    }
  }
});
