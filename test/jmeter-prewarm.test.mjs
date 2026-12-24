// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {basename,join,resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {baselineCommon,defaultJmeterPluginIds,jmeterBaselinePlugins} from '../dist/executors/load/jmeter-baseline.js';
import {jmeterCommonPlugin,jmeterConcurrencyPlugin,jmeterThroughputPlugin} from '../dist/executors/load/jmeter-plugins.js';
import {prepareJmeterProtocolPlugins} from '../dist/executors/load/jmeter-protocol-plugins.js';

const cli = resolve('dist/cli.js');
const native = process.env.MINIPERF_JMETER_PATH;
const jars = process.env.MINIPERF_TEST_JMETER_BASELINE_DIR;
const random = process.env.MINIPERF_JMETER_RANDOM_CSV_JAR;

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(),'jmeter-prewarm-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

test('authored JMX selects pinned protocol classes by element without matching comments or script text',async t=>{
  const dir = await scratch(t);
  const stage = (xml,plugins=[])=>prepareJmeterProtocolPlugins(join(dir,'plugins'),'',
    {plugins,'cache-dir':dir,'downloads-disabled':true},{},t.signal,[],{plan:'<jmeterTestPlan><hashTree>'+xml+'</hashTree></jmeterTestPlan>'});
  for (const sampler of ['net.xmeter.samplers.PubSampler','vn.zalopay.benchmark.GRPCSampler',
    'com.blazemeter.jmeter.RandomCSVDataSetConfig','com.blazemeter.jmeter.rte.sampler.RTESampler']) {
    assert.equal(await stage('<!-- <'+sampler+' /> --><stringProp><![CDATA[<'+sampler+' />]]></stringProp>'),false);
    assert.equal(await stage('<'+sampler+'Other/>'),false);
    await assert.rejects(stage('<'+sampler+'/>'),/missing or corrupt in offline cache/);
    await assert.rejects(stage('<'+sampler+'\n testname="x"/>'),/missing or corrupt in offline cache/);
  }
  await assert.rejects(stage('<ThreadGroup/>',null),/plugins must be a list/);
  await assert.rejects(stage('<net.xmeter.samplers.PubSampler/>',['mqtt-xmeter=0.1']),/Unsupported JMeter plugin or version/);
});

test('native JMeter reuses install-checker plugins offline for generated plans and their authored JMX', {
  timeout:95000, skip:!native || !jars || !random,
},async t=>{
  const dir = await scratch(t);
  const cache = join(dir,'cache');
  const files = new Map();
  for (const plugin of jmeterBaselinePlugins) for (const jar of [plugin.jar,...plugin.dependencies]) {
    const name=basename(new URL(jar.url).pathname);
    files.set(name,await readFile(join(jars,jar.file)).catch(error=>{
      if(error.code!=='ENOENT')throw error;
      return readFile(join(jars,name));
    }));
  }
  const csvJar = 'jmeter-plugins-random-csv-data-set-0.8.jar';
  files.set(csvJar,await readFile(random));
  const fetched=[],hits=[];
  const server=createServer((req,res)=>{
    if (req.url.startsWith('/mirror/')) {
      const file=req.url.slice(8);
      fetched.push(file);
      res.writeHead(files.has(file)?200:404).end(files.get(file));
    } else {
      hits.push(req.url);
      res.writeHead(204).end();
    }
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  const base='http://127.0.0.1:'+server.address().port;
  const settings={path:native,mirror:base+'/mirror/','cache-dir':cache};
  async function run(name,scenario) {
    const artifacts=join(dir,name);
    const config={settings:{'artifacts-dir':artifacts},modules:{jmeter:settings}};
    if (scenario) config.execution=[{executor:'jmeter',scenario}];
    else {
      config.modules.jmeter={...settings,plugins:['bzm-random-csv=0.8']};
      config.modules['install-checker']={include:['jmeter']};
      config.services=['install-checker'];
    }
    await writeFile(join(dir,'run.json'),JSON.stringify(config));
    const {stdout}=await promisify(execFile)(process.execPath,[cli,'run.json'],{
      cwd:dir,env:{...process.env,HOME:dir},signal:t.signal,timeout:30000,
    }).catch(error=>{error.message+='\n'+error.stdout+error.stderr;throw error;});
    if (!scenario) return assert.match(stdout,/jmeter: 5\.6\.3/);
    const adapter=(await readdir(artifacts)).find(n=>n.startsWith('jmeter-'));
    const output=join(artifacts,adapter);
    assert.deepEqual((await readdir(join(output,'protocol-plugins'))).sort(),[csvJar,baselineCommon.file].sort());
    return join(output,'generated.jmx');
  }
  await run('install');
  assert.deepEqual(fetched.sort(),[...files.keys()].sort());
  assert.deepEqual(hits,[]);
  settings['downloads-disabled']=true;
  await writeFile(join(dir,'items.csv'),'sku\nbook\n');
  const scenario={'data-sources':[{path:'items.csv','random-order':true,loop:false}],requests:[base+'/items/${sku}']};
  const script=await run('generated',scenario);
  await run('authored',{script});
  assert.deepEqual(hits,['/items/book','/items/book']);
  const control=join(dir,'control');
  const required=[jmeterCommonPlugin,jmeterThroughputPlugin,jmeterConcurrencyPlugin];
  await prepareJmeterProtocolPlugins(control,'',{...settings,plugins:defaultJmeterPluginIds},{},t.signal,required,{plan:''});
  assert.deepEqual((await readdir(control)).sort(),[baselineCommon.file,jmeterThroughputPlugin.file,jmeterConcurrencyPlugin.file].sort());
  // A warm baseline must never override an explicitly selected plugin directory.
  const explicit=join(dir,'explicit');
  await mkdir(explicit);
  await writeFile(join(explicit,jmeterCommonPlugin.file),'corrupt');
  await assert.rejects(prepareJmeterProtocolPlugins(join(dir,'bad-control'),'',{...settings,plugins:defaultJmeterPluginIds},
    {},t.signal,required,{plan:'',controlDir:explicit}),/unexpected digest/);
  await writeFile(join(cache,'jmeter-plugins',baselineCommon.sha256,baselineCommon.file),'corrupt');
  await assert.rejects(run('bad',scenario),/missing or corrupt in offline cache/);
  assert.deepEqual(hits,['/items/book','/items/book']);
  assert.deepEqual(fetched.sort(),[...files.keys()].sort());
});
