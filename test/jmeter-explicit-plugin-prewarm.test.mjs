// tier: integration
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {jmeterCommonPlugin as common} from '../dist/executors/load/jmeter-plugins.js';
import {prepareJmeterProtocolPlugins} from '../dist/executors/load/jmeter-protocol-plugins.js';

const native=process.env.MINIPERF_JMETER_PATH;
const jars=process.env.MINIPERF_JMETER_PLUGINS;
const random=process.env.MINIPERF_JMETER_RANDOM_CSV_JAR;
const csvJar='jmeter-plugins-random-csv-data-set-0.8.jar';

// A non-baseline protocol plugin is selected by name, with no authored JMX naming its class.
test('explicit plugin selection prewarms a non-baseline protocol plugin from a mirror, then serves it offline and rejects a tampered cache',
  {timeout:60000,skip:!(native&&jars&&random)&&'Set MINIPERF_JMETER_PATH, MINIPERF_JMETER_PLUGINS and MINIPERF_JMETER_RANDOM_CSV_JAR'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'jmeter-explicit-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const files=new Map([[csvJar,await readFile(random)],['jmeter-plugins-cmn-jmeter-0.6.jar',await readFile(join(jars,common.file))]]);
  const fetched=[];
  const server=createServer((req,res)=>{const name=req.url.split('/').pop();fetched.push(name);res.writeHead(files.has(name)?200:404).end(files.get(name));});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  const settings={path:native,mirror:'http://127.0.0.1:'+server.address().port+'/mirror/','cache-dir':join(dir,'cache'),plugins:['bzm-random-csv=0.8']};
  // No plan and no generated tree: only the explicit name can select the plugin.
  const first=join(dir,'first');
  assert.equal(await prepareJmeterProtocolPlugins(first,'',settings,{},t.signal,[],{plan:''}),true);
  assert.deepEqual((await readdir(first)).sort(),[csvJar,common.file].sort());
  assert.deepEqual(fetched.sort(),['jmeter-plugins-cmn-jmeter-0.6.jar',csvJar].sort());
  // Second preparation is offline: the cache serves it and nothing is fetched again.
  const offline={...settings,'downloads-disabled':true};
  const second=join(dir,'second');
  assert.equal(await prepareJmeterProtocolPlugins(second,'',offline,{},t.signal,[],{plan:''}),true);
  assert.deepEqual((await readdir(second)).sort(),[csvJar,common.file].sort());
  assert.equal(fetched.length,2);
  // Without the explicit name nothing is prepared.
  assert.equal(await prepareJmeterProtocolPlugins(join(dir,'none'),'',{...offline,plugins:[]},{},t.signal,[],{plan:''}),false);
  // Negative controls: an unknown version and a corrupted cache entry are rejected.
  await assert.rejects(prepareJmeterProtocolPlugins(join(dir,'v'),'',{...offline,plugins:['bzm-random-csv=9.9']},{},t.signal,[],{plan:''}),/Unsupported JMeter plugin or version/);
  const {writeFile,readdir:ls}=await import('node:fs/promises');
  const cached=(await ls(join(dir,'cache','jmeter-plugins'),{recursive:true})).filter(f=>f.endsWith(csvJar));
  assert.equal(cached.length,1);
  await writeFile(join(dir,'cache','jmeter-plugins',cached[0]),'corrupt');
  await assert.rejects(prepareJmeterProtocolPlugins(join(dir,'bad'),'',offline,{},t.signal,[],{plan:''}),/missing or corrupt in offline cache/);
});
