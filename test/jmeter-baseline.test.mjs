import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {once} from 'node:events';
import {copyFile, cp, mkdtemp, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {defaults} from '../dist/defaults.js';
import {defaultJmeterPluginIds,jmeterBaselinePlugins} from '../dist/executors/load/jmeter-baseline.js';
import {prepareJmeterProtocolPlugins} from '../dist/executors/load/jmeter-protocol-plugins.js';
import {JmeterXmlReader} from '../dist/executors/load/jmeter-xml.js';

const cli=resolve('dist/cli.js'), exec=promisify(execFile);
const pluginDir=process.env.MINIPERF_TEST_JMETER_BASELINE_DIR;
const ids=['casutg','dummy','ffw','fifo','functions','json','perfmon','prmctl','tst'].map(s=>'jpgc-'+s);

test('default JMeter plugins retain the nine IDs and validate explicit version and offline requests',async t=>{
  assert.deepEqual(defaults.modules.jmeter.plugins,ids);
  const dir=await mkdtemp(join(tmpdir(),'jmeter-plugin-settings-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const stage=(plugins,plan)=>prepareJmeterProtocolPlugins(join(dir,'staged'),'',{plugins,'cache-dir':dir,'downloads-disabled':true},
    {},t.signal,[],{plan});
  assert.equal(await stage(ids,'<ThreadGroup/>'),false);
  await assert.rejects(stage([...ids,'jpgc-dummy=0.4'],'<ThreadGroup/>'),/missing or corrupt/);
  await assert.rejects(stage([...ids,'jpgc-dummy=0.5'],'<ThreadGroup/>'),/Unsupported JMeter plugin or version/);
  await assert.rejects(stage(ids,'<stringProp>${__iterationNum}</stringProp>'),/missing or corrupt/);
});

test('native JMeter baseline runs an authored sampler, JSON extractor and function on cold and warm cache', {
  timeout:135000,skip:!process.env.MINIPERF_JMETER_PATH || !pluginDir,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-default-plugins-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cache=join(dir,'cache'), requests=[], downloads=[];
  const files=new Map();
  for(const p of jmeterBaselinePlugins) for(const jar of [p.jar,...p.dependencies]) {
    const name=basename(new URL(jar.url).pathname);
    const bytes=await readFile(join(pluginDir,jar.file)).catch(error=>{
      if(error.code!=='ENOENT')throw error;
      return readFile(join(pluginDir,name));
    });
    files.set(name,bytes);
  }
  assert.equal(files.size,14);
  const server=createServer((req,res)=>{
    if(req.url.startsWith('/mirror/')) {
      const file=req.url.slice('/mirror/'.length);
      downloads.push(file);
      if(!files.has(file)) {res.writeHead(404).end();return;}
      res.writeHead(200).end(files.get(file));return;
    }
    requests.push(req.url);res.writeHead(204).end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const port=server.address().port;
  const xml=await readFile(new URL('./fixtures/jmeter-baseline.jmx',import.meta.url),'utf8');
  await writeFile(join(dir,'plan.jmx'),xml.replace('PORT_MARKER',String(port)));
  const config={modules:{jmeter:{'cache-dir':cache,mirror:'http://127.0.0.1:'+port+'/mirror/'}},
    settings:{captureErrorBodies:true},execution:[{executor:'jmeter',scenario:'baseline'}],scenarios:{baseline:{script:'plan.jmx'}}};
  const run=async(name,extras={})=>{
    const artifacts=join(dir,name);
    await writeFile(join(dir,'run.json'),JSON.stringify({...config,...extras,settings:{...config.settings,'artifacts-dir':artifacts}}));
    const {stdout,stderr}=await exec(process.execPath,[cli,'run.json'],{cwd:dir,timeout:45000}).catch(err=>{
      err.message+='\n'+err.stdout+err.stderr;throw err;
    });
    return {artifacts,output:stdout+stderr};
  };
  const observations=[];
  for(const name of ['cold','offline']) {
    const {artifacts}=await run(name);
    assert.deepEqual(requests,Array(observations.length+1).fill('/FROM-PLUGIN'));
    const subdir=(await readdir(artifacts)).find(n=>n.startsWith('jmeter-'));
    const rows=new JmeterXmlReader().write(await readFile(join(artifacts,subdir,'samples.jtl'),'utf8'),true);
    const sample=rows.map(s=>({label:s.label,code:s.code,success:s.success}));
    assert.deepEqual(sample,[{label:'Plugin response',code:'209',success:true},{label:'Independent target',code:'204',success:true}]);
    const inspection=JSON.parse((await exec(process.execPath,[cli,'inspect',artifacts])).stdout);
    assert.equal(inspection.summary.count,2);assert.equal(inspection.summary.outcomes.passed,2);
    assert.deepEqual([...downloads].sort(),['jmeter-plugins-cmn-jmeter-0.7.jar','jmeter-plugins-dummy-0.4.jar',
      'jmeter-plugins-functions-2.2.jar','jmeter-plugins-json-2.7.jar','json-lib-2.4-jdk15.jar','snakeyaml-2.0.jar']);
    observations.push({name,sample,passed:inspection.summary.outcomes.passed,downloads:downloads.length});
    config.modules.jmeter['downloads-disabled']=true;
  }
  const dummy=jmeterBaselinePlugins.find(p=>p.id==='jpgc-dummy').jar;
  await writeFile(join(cache,'jmeter-plugins',dummy.sha256,dummy.file),'corrupt');
  await assert.rejects(run('rejected'),err=>err.code===1 && /missing or corrupt/i.test(err.stdout+err.stderr));
  assert.equal(requests.length,2);assert.equal(downloads.length,6);
  config.modules.jmeter['cache-dir']=join(dir,'checker-cache');
  config.modules.jmeter['downloads-disabled']=false;
  config.modules['install-checker']={include:['jmeter']};
  const checker={services:['install-checker']};
  assert.match((await run('check-all',checker)).output,/jmeter: 5\.6\.3/);
  assert.deepEqual(downloads.slice(6).sort(),[...files.keys()].sort());
  config.modules['install-checker'].offline=true;
  assert.match((await run('check-offline',checker)).output,/jmeter: 5\.6\.3/);
  assert.equal(downloads.length,20);assert.equal(requests.length,2);
  const writer=jmeterBaselinePlugins.find(p=>p.id==='jpgc-ffw').jar;
  await writeFile(join(config.modules.jmeter['cache-dir'],'jmeter-plugins',writer.sha256,writer.file),'corrupt');
  await assert.rejects(run('check-rejected',checker),err=>err.code===1 && /missing or corrupt/i.test(err.stdout+err.stderr));
  assert.equal(downloads.length,20);
  if(process.env.MINIPERF_JMETER_BASELINE_RECEIPT) {
    await writeFile(process.env.MINIPERF_JMETER_BASELINE_RECEIPT,JSON.stringify({ids:defaultJmeterPluginIds,
      workloads:observations,loopbackRequests:requests,corruptOfflineExit:1,checkerCold:downloads.slice(6),checkerOfflineDownloads:0,checkerCorruptOfflineExit:1},null,2)+'\n');
  }
});

test('native JMeter generated random CSV and baseline functions share one verified common JAR', {
  timeout:60000,skip:!process.env.MINIPERF_JMETER_PATH || !pluginDir || !process.env.MINIPERF_JMETER_RANDOM_CSV_JAR,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-mixed-plugins-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const functions=jmeterBaselinePlugins.find(plugin=>plugin.id==='jpgc-functions');
  const files=new Map();
  for(const jar of [functions.jar,...functions.dependencies]) {
    files.set(basename(jar.url),await readFile(join(pluginDir,jar.file)));
  }
  files.set('jmeter-plugins-random-csv-data-set-0.8.jar',await readFile(process.env.MINIPERF_JMETER_RANDOM_CSV_JAR));
  const fetched=[],bodies=[];
  const server=createServer(async(req,res)=>{
    if(req.url.startsWith('/jars/')) {
      const file=req.url.slice(6);fetched.push(file);
      res.writeHead(files.has(file)?200:404).end(files.get(file));return;
    }
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    bodies.push(Buffer.concat(chunks).toString());res.writeHead(204).end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  await writeFile(join(dir,'input.csv'),'ticket\nfrom-csv\n');
  const artifacts=join(dir,'out');
  await writeFile(join(dir,'run.json'),JSON.stringify({
    settings:{'artifacts-dir':artifacts},modules:{jmeter:{'cache-dir':join(dir,'cache'),mirror:base+'/jars/'}},
    execution:[{executor:'jmeter',scenario:'mixed',iterations:1}],
    scenarios:{mixed:{'data-sources':[{path:'input.csv','random-order':true,loop:false}],
      requests:[{url:base+'/sink',method:'POST',body:'${__uppercase(${ticket})}'}]}},
  }));
  await exec(process.execPath,[cli,'run.json'],{cwd:dir,timeout:45000});
  assert.deepEqual(bodies,['FROM-CSV']);
  assert.deepEqual(fetched.sort(),[...files.keys()].sort());
  const subdir=(await readdir(artifacts)).find(n=>n.startsWith('jmeter-'));
  assert.deepEqual((await readdir(join(artifacts,subdir,'protocol-plugins'))).sort(),[...files.keys()].sort());
});


test('native JMeter checks and runs plugins from its selected home in a fresh offline cache', {
  timeout:135000,skip:!process.env.MINIPERF_JMETER_PATH || !pluginDir,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-installed-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const launcher=await realpath(process.env.MINIPERF_JMETER_PATH);
  const home=join(dir,'apache-jmeter');
  for (const part of ['bin','lib']) {
    await cp(join(dirname(dirname(launcher)),part),join(home,part),{recursive:true,mode:constants.COPYFILE_FICLONE});
  }
  // Populate a conventional Apache installation with every pinned baseline artifact.
  const baseline=new Map();
  for(const plugin of jmeterBaselinePlugins) {
    baseline.set(plugin.jar,'ext');
    for(const dependency of plugin.dependencies) baseline.set(dependency,'');
  }
  for(const [jar,folder] of baseline) {
    const canonical=basename(new URL(jar.url).pathname);
    const dest=join(home,'lib',folder,canonical);
    await copyFile(join(pluginDir,canonical),dest).catch(error=>{
      if(error.code!=='ENOENT')throw error;
      return copyFile(join(pluginDir,jar.file),dest);
    });
  }
  const traffic=[];
  const server=createServer((req,res)=>{traffic.push(req.url);res.writeHead(204).end();});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const port=server.address().port;
  const xml=await readFile(new URL('./fixtures/jmeter-baseline.jmx',import.meta.url),'utf8');
  await writeFile(join(dir,'plan.jmx'),xml.replace('PORT_MARKER',String(port)));
  const settings={path:join(home,'bin',basename(launcher)),'cache-dir':join(dir,'empty-cache'),'downloads-disabled':true,
    mirror:'http://127.0.0.1:'+port+'/unexpected-download/'};
  const run=async(name,install)=>{
    const artifacts=join(dir,name);
    const config={settings:{'artifacts-dir':artifacts,captureErrorBodies:true},modules:{jmeter:settings,'install-checker':{include:['jmeter']}},
      execution:[{executor:'jmeter',scenario:{script:'plan.jmx'}}]};
    await writeFile(join(dir,'run.json'),JSON.stringify(config));
    return exec(process.execPath,[cli,...(install?['-install-tools']:[]),'run.json'],{
      cwd:dir,env:{...process.env,JMETER_HOME:home,TAURUS_DISABLE_DOWNLOADS:'1'},timeout:45000,
    }).catch(err=>{err.message+='\n'+err.stdout+err.stderr;throw err;});
  };
  assert.match((await run('check',true)).stdout,/jmeter: 5\.6\.3/);
  await run('out',false);
  const n=(await readdir(join(dir,'out'))).find(x=>x.startsWith('jmeter-'));
  const output=join(dir,'out',n);
  const samples=new JmeterXmlReader().write(await readFile(join(output,'samples.jtl'),'utf8'),true);
  assert.deepEqual(samples.map(s=>[s.label,s.code,s.success]),[['Plugin response','209',true],['Independent target','204',true]]);
  assert.ok(!(await readdir(output)).includes('protocol-plugins'));
  assert.deepEqual(traffic,['/FROM-PLUGIN']);
  const missing=join(home,'lib/ext/jmeter-plugins-dummy-0.4.jar');
  await rm(missing);
  await assert.rejects(run('missing',true),e=>e.code===1 && /missing or corrupt in offline cache/.test(e.stdout+e.stderr));
  await writeFile(missing,'wrong bytes');
  await assert.rejects(run('corrupt',true),e=>e.code===1 && /unexpected digest/.test(e.stdout+e.stderr));
  await assert.rejects(run('corrupt-run',false),e=>e.code===1 && /unexpected digest/.test(e.stdout+e.stderr));
  assert.deepEqual(traffic,['/FROM-PLUGIN']);
});
