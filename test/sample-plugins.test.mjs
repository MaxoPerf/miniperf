// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {promisify} from 'node:util';

// The fixture plugins are unsigned and these tests are not about signing. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

const execute=promisify(execFile);
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
// feature: pluginContributions/aggregators pluginContributions/listeners
// feature: workloadKeys/sample-listeners
test('YAML selects an installed aggregator and listener and drains both before returning',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-consumers-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const pkg=join(dir,'node_modules','measured-plugin');await mkdir(pkg,{recursive:true});
  await writeFile(join(pkg,'package.json'),JSON.stringify({name:'measured-plugin',version:'1.0.0',type:'module',main:'entry.js'}));
  await writeFile(join(pkg,'entry.js'),`
    import {appendFileSync} from 'node:fs';
    const module={create(config){let count=0;return {
      ...(config.label==='aggregate'&&{check(){return false}}),
      async onSample(event,ctx){if(config.reenter) await ctx.emit(event); if(event.kind==='observation') count++},
      postProcess(){appendFileSync(config.output,config.label+' '+count+'\\n');}
    }}};
    export default {manifest:{id:'example',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
      hooks:[],sampleKinds:['observation'],controls:[],capabilities:[]},contributions:{aggregators:{latency:module},listeners:{counter:module}}};
  `);
  await writeFile(join(dir,'raw.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n');
  const output=join(dir,'result.txt');
  const config={settings:{'artifacts-dir':'results',plugins:['measured-plugin'],aggregator:'example:latency','sample-listeners':['example:counter']},
    modules:{'example:latency':{label:'aggregate',output},'example:counter':{label:'listener',output}},
    execution:[{executor:'external-results-loader','data-file':'raw.jtl',scenario:{}}]};
  const run=async()=>{await writeFile(join(dir,'run.json'),JSON.stringify(config));return execute(process.execPath,[cli,'-n','run.json'],{cwd:dir,timeout:10000});};
  await run();
  assert.deepEqual((await readFile(output,'utf8')).trim().split('\n'),['aggregate 1','listener 1']);
  config.modules['example:counter'].reenter=true;
  await assert.rejects(run(),error=>error.code===1 && /cannot emit recursively/.test(error.stdout+error.stderr));
  config.settings.aggregator='example:absent';
  await assert.rejects(run(),error=>error.code===1 && /No aggregator registered/.test(error.stdout+error.stderr));
});

test('an aggregator named by its module class is the built-in one, not a missing plugin',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-consumers-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'raw.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n');
  for(const reference of ['ConsolidatingAggregator','FunctionalAggregator']){
    await writeFile(join(dir,'run.json'),JSON.stringify({settings:{'artifacts-dir':'results-'+reference,aggregator:'results'},
      modules:{results:{class:'vendor.modules.results.'+reference}},
      execution:[{executor:'external-results-loader','data-file':'raw.jtl',scenario:{}}]}));
    const output=await execute(process.execPath,[cli,'-n','run.json'],{cwd:dir,timeout:30000}).catch(error=>error);
    assert.doesNotMatch(output.stdout+output.stderr,/No aggregator registered/);
  }
});
