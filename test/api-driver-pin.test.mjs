// tier: e2e
import {execFile} from 'node:child_process';
import {access,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {stringify} from 'yaml';
import {runNativeApi} from '@maxoperf/miniperf';
import {compilePortableApi,compileNativeShard} from '../dist/journey/api-native-export.js';

const cli=resolve('dist/cli.js');
const project=(url,driverVersion)=>stringify({version:1,...(driverVersion&&{driverVersion}),
  execution:[{executor:'http',scenario:'books',concurrency:2,iterations:1}],
  scenarios:{books:{steps:[{request:{url,status:200}}]}}});
async function target(t){
  const paths=[];
  const server=createServer((req,res)=>{paths.push(req.url);res.end('ok');});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {url:'http://127.0.0.1:'+server.address().port+'/',paths};
}

// integration feature: projectKeys/driverVersion
test('a driver pin is exact, reaches every shard and is never dropped by a portable export',async()=>{
  const yaml=project('https://example.test/','0.54.0');
  for(const index of [0,1])assert.equal(compileNativeShard(yaml,'k6',10000,{index,count:2}).plan.driverVersion,'0.54.0');
  assert.equal(compileNativeShard(yaml.replace('driverVersion','driver-version'),'k6',10000).plan.driverVersion,'0.54.0');
  for(const bad of ['latest','>=0.54','0.54.0 '])
    assert.throws(()=>compileNativeShard(project('https://example.test/',bad),'k6',10000),/exact version/);
  await assert.rejects(compilePortableApi(yaml,'k6'),/cannot be enforced by a portable export/);
});

// The Locust release this repository installs.
const locust=(await readFile(new URL('../scripts/ci/load-python.txt',import.meta.url),'utf8')).match(/^locust==([\d.]+)/m)[1];
const engines={k6:['K6_PATH','0.54.0'],jmeter:['JMETER_PATH','5.6.3'],locust:['LOCUST_PATH',locust],gatling:['GATLING_PROJECT','3.13.5']};
for(const [engine,[variable,version]] of Object.entries(engines)){
  const skip=!process.env['MINIPERF_'+variable]&&!(engine==='gatling'&&process.env.MINIPERF_GATLING_PATH);
  test(engine+' runs on the pinned driver and refuses any other before traffic',{skip,timeout:120000},async t=>{
    const {url,paths}=await target(t);
    const options={allowGenerated:true,signal:t.signal,timeoutMs:80000};
    await assert.rejects(runNativeApi(project(url,'0.0.1'),engine,options),
      new RegExp('Driver mismatch: the project pins '+engine+' 0\\.0\\.1, this host runs '+version.replaceAll('.','\\.')));
    assert.deepEqual(paths,[]);
    const result=await runNativeApi(project(url,version),engine,options);
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.equal(paths.length,2);
  });
}

test('compile writes no native files for a pinned project; plan still reads it',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'pin-compile-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const key of ['driverVersion','driver-version']){
    const file=join(dir,key+'.yaml'),output=join(dir,key);
    await writeFile(file,project('https://example.test/','0.54.0').replace('driverVersion',key));
    const run=args=>promisify(execFile)(process.execPath,[cli,...args,file,'--executor','k6'],{timeout:30000});
    await assert.rejects(run(['compile','--output',output]),error=>/cannot be enforced by written native files/.test(error.stderr));
    await assert.rejects(access(output),{code:'ENOENT'});
    assert.match((await run(['plan'])).stdout,/2 users/);
  }
});
