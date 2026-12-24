// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
const cli=resolve('dist/cli.js');
test('normal configuration loads built-in routing, environment and JMeter properties before project and option layers',async t=>{
  const root=await mkdtemp(join(tmpdir(),'packaged-defaults-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'home'));
  const conf={settings:{'artifacts-dir':'output','check-updates':false},cli:{linter:{'lint-and-exit':true}},
    execution:[{scenario:{requests:['http://127.0.0.1/']}}],modules:{jmeter:{properties:{'summariser.name':'from-file'}}}};
  await writeFile(join(root,'test.json'),JSON.stringify(conf));
  async function run(...args){
    const p=spawnSync(process.execPath,[cli,'test.json',...args],{cwd:root,env:{PATH:process.env.PATH,HOME:join(root,'home')},encoding:'utf8'});
    assert.equal(p.status,0,p.stderr+p.stdout);
    const config=JSON.parse(await readFile(join(root,'output/effective.json'),'utf8'));
    await rm(join(root,'output'),{recursive:true});return config;
  }
  const defaults=await run();
  assert.equal(Object.keys(defaults.modules).length,48);
  assert.equal(defaults.modules.final_stats.class,defaults.modules['final-stats'].class);
  assert.equal(defaults.modules['jmx-rampup'].enabled,false);
  assert.equal(defaults.settings.env.OBJC_DISABLE_INITIALIZE_FORK_SAFETY,'YES');
  assert.equal(defaults.cli.linter.disable,false);
  assert.equal(defaults.modules.jmeter.properties['jmeter.save.saveservice.connect_time'],'true');
  assert.equal(defaults.modules.jmeter.properties['summariser.name'],'from-file');
  assert.deepEqual(Object.keys(defaults.modules.jmeter['protocol-handlers']).sort(),['grpc','http','mqtt']);
  assert.deepEqual(defaults.reporting,['final-stats','console']);
  const overridden=await run('-o','settings.env.OBJC_DISABLE_INITIALIZE_FORK_SAFETY=custom');
  assert.equal(overridden.settings.env.OBJC_DISABLE_INITIALIZE_FORK_SAFETY,'custom');
  const bare=await run('-n');
  assert.deepEqual(Object.keys(bare.modules),['jmeter']);
  assert.equal(bare.settings.env?.OBJC_DISABLE_INITIALIZE_FORK_SAFETY,undefined);
  await writeFile(join(root,'saved.csv'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,1,local,200,OK,true\n');
  await writeFile(join(root,'test.json'),JSON.stringify({settings:conf.settings,execution:[{executor:'external-results-loader',
    scenario:'sample','data-file':'saved.csv'}],scenarios:{sample:{}}}));
  const executed=await run();
  assert.deepEqual(executed.reporting,[{module:'final-stats'},{module:'console'}]);
});
