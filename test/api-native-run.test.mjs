import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {mkdtemp,writeFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';
import {runNativeApi} from '@maxoperf/miniperf';

const source=url=>stringify({version:1,execution:[{executor:'http',scenario:'books',concurrency:2,iterations:2}],
  scenarios:{books:{steps:[{id:'lookup',request:{url,status:200}},
    {id:'checked',ai:{mode:'runtime',action:'assert',instruction:'Was delivery scheduled?'}}]}}});

test('native execution rejects incomplete or excessive grants before spawning',async()=>{
  const yaml=source('http://127.0.0.1:1/');
  const base={signal:new AbortController().signal,allowGenerated:true};
  await assert.rejects(runNativeApi(yaml,'k6',{...base,allowGenerated:false}),/allow-generated/);
  if(process.platform==='win32')return;
  await assert.rejects(runNativeApi(yaml,'k6',base),/runtime-budget/);
  await assert.rejects(runNativeApi(yaml,'k6',{...base,runtime:{allowRuntime:true,maxCalls:3}}),/runtime-budget/);
  const secrets=Array.from({length:127},(_,i)=>'unique-value-'+i);
  await assert.rejects(runNativeApi(yaml,'k6',{...base,runtime:{
    allowRuntime:true,maxCalls:4,secrets,provider:{decideApi(){assert.fail('unexpected evaluation');}}
  }}),/echo protection limit/);
  await assert.rejects(runNativeApi(yaml,'k6',{...base,signal:AbortSignal.abort()}),{name:'AbortError'});
});

for(const [engine,binary] of Object.entries({k6:'K6_PATH',jmeter:'JMETER_PATH',gatling:'GATLING_PROJECT',locust:'LOCUST_PATH'})){
  test(engine+' runs the public CLI with a configured model and excludes control calls',
    {skip:!process.env['MINIPERF_'+binary],timeout:90000},async t=>{
    const cwd=await mkdtemp(join(tmpdir(),'native-cli-'));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    let hits=0,decisions=0;
    const server=createServer(async(req,res)=>{
      res.setHeader('content-type','application/json');
      if(req.url==='/book'){hits++;return res.end('{"state":"scheduled"}');}
      if(req.url!=='/v1/chat/completions')return res.writeHead(404).end();
      let raw='';
      for await(const part of req)raw+=part;
      const {instruction,evidence}=JSON.parse(JSON.parse(raw).messages[1].content);
      assert.equal(instruction,'Was delivery scheduled?');
      assert.equal(JSON.parse(evidence.response.body).state,'scheduled');
      decisions++;
      const content=JSON.stringify({decision:{kind:'assertion',schemaVersion:2,observationId:evidence.observationId,outcome:'pass'}});
      res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const origin='http://127.0.0.1:'+server.address().port;
    await writeFile(join(cwd,'api.yaml'),source(origin+'/book'));
    const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run','api.yaml','--executor',engine,
      '--allow-generated','--runtime-provider','local','--runtime-endpoint',origin+'/v1','--runtime-model','fixture','-runtime-budget','4','--json'],
      {cwd,env:{...process.env,TMPDIR:cwd,K6_NO_THRESHOLDS:'true'},timeout:80000});
    const result=JSON.parse(stdout);
    assert.deepEqual(result.observed,{requests:4,failed:0});
    assert.deepEqual(result.runtime,{passed:4,failed:0,errors:0});
    assert.equal(result.ok,true);
    assert.deepEqual([hits,decisions],[4,4]);
    assert.deepEqual(await readdir(cwd),['api.yaml']);
  });
}
