// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const cli=resolve('dist/cli.js'),k6=process.env.MINIPERF_K6_PATH;
const skip=(!k6||process.platform==='win32')&&'Set MINIPERF_K6_PATH to k6';

async function fixture(t){
  const cwd=await mkdtemp(join(tmpdir(),'workload-k6-')),seen=[];
  const server=createServer((req,res)=>{seen.push(req.url);res.end('ok');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(cwd,{recursive:true,force:true});});
  const address='http://127.0.0.1:'+server.address().port;
  // Real k6 behind launchers. One notes the arguments of each load process, one names itself version 1.
  await writeFile(join(cwd,'noted'),`#!/bin/sh\nif [ "$1" = run ]; then for arg in "$@"; do printf '[%s]' "$arg"; done >> '${cwd}/noted.log'; fi\nexec '${k6}' "$@"\n`,{mode:0o755});
  await writeFile(join(cwd,'first'),`#!/bin/sh\nif [ "$1" = version ]; then echo 'k6 v1.2.3 (linux/amd64)'; exit; fi\nexec '${k6}' "$@"\n`,{mode:0o755});
  const run=async(name,path,{settings={},load={},env={}})=>{
    seen.length=0;
    await writeFile(join(cwd,name+'.yml'),JSON.stringify({settings:{'artifacts-dir':name},modules:{k6:settings},
      execution:[{executor:'k6',concurrency:1,iterations:1,scenario:'shop',...load}],scenarios:{shop:{requests:[address+path]}}}));
    const result=await new Promise(done=>execFile(process.execPath,[cli,'-n',name+'.yml'],{cwd,env:{...process.env,HOME:cwd,...env},timeout:60000},(error,stdout,stderr)=>done({code:error?.code??0,text:stdout+stderr})));
    return {...result,seen:[...seen]};
  };
  return {cwd,run,args:()=>readFile(join(cwd,'noted.log'),'utf8')};
}

// feature: workloadKeys/disable-native-api
test('disable-native-api starts k6 workers without their control API',{timeout:120000,skip},async t=>{
  const {cwd,run,args}=await fixture(t),load={'cohort-control':{'max-vus':2}};
  const on=await run('on','/on',{settings:{path:join(cwd,'noted')},load});
  assert.deepEqual([on.code,on.seen],[0,['/on']],on.text);
  assert.doesNotMatch(await args(),/\[--address\]/);
  const off=await run('off','/off',{settings:{path:join(cwd,'noted'),'disable-native-api':true},load});
  assert.deepEqual([off.code,off.seen],[0,['/off']],off.text);
  assert.match(await args(),/\[--address\]\[\]/);
  const invalid=await run('invalid','/invalid',{settings:{path:join(cwd,'noted'),'disable-native-api':'yes'},load});
  assert.deepEqual([invalid.code,invalid.seen],[1,[]]);
  assert.match(invalid.text,/disable-native-api must be boolean/);
});

// feature: workloadKeys/k6 workloadKeys/k6-version
test('k6-version picks the matching k6 and refuses another major version',{timeout:120000,skip},async t=>{
  const {cwd,run}=await fixture(t),env={MINIPERF_K6_V1_PATH:join(cwd,'first'),MINIPERF_K6_V2_PATH:join(cwd,'first')};
  const first=await run('one','/first',{load:{'k6-version':'1'},env});
  assert.deepEqual([first.code,first.seen],[0,['/first']],first.text);
  for(const [name,version,message] of [['second','2',/requires k6 2\.x but found 1\.2\.3/],['third','3',/k6-version must be 1 or 2/]]){
    const refused=await run(name,'/'+name,{load:{'k6-version':version},env});
    assert.deepEqual([refused.code,refused.seen],[1,[]],refused.text);
    assert.match(refused.text,message);
  }
});
