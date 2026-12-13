import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {parse} from 'yaml';

test('documented HTTP intent compiles once and travels to all four exports offline',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'api-cli-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const guide=await readFile('site/guides/native-api.md','utf8');
  const yaml=guide.split('## Compile an HTTP instruction once')[1].split('```yaml\n')[1].split('```')[0];
  await writeFile(join(dir,'intent.yaml'),yaml);
  const request={method:'GET',url:'https://example.org/items',status:200,followRedirects:false};
  let calls=0;
  const server=createServer(async(req,res)=>{
    for await(const chunk of req)void chunk;
    calls++;
    const content=JSON.stringify({steps:[{request}]});
    res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const run=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd:dir,timeout:15000});
  await run('compile','intent.yaml','--executor','k6','--output','generated','--compile-provider','local',
    '--compile-model','local-model','--compile-endpoint','http://127.0.0.1:'+server.address().port+'/v1');
  assert.equal(calls,1);
  await writeFile(join(dir,'mixed.yaml'),yaml.trimEnd()+'\n      - id: check\n        mode: runtime\n        ai: Is it available?\n');
  await assert.rejects(run('compile','mixed.yaml','--executor','k6','--portable','--output','invalid','--compile-provider','local',
    '--compile-model','local-model','--compile-endpoint','http://127.0.0.1:'+server.address().port+'/v1'),/runtime AI/);
  assert.equal(calls,1);
  const file='generated/reviewed.yaml';
  assert.deepEqual(parse(await readFile(join(dir,file),'utf8')).scenarios.catalog.steps[0].request,request);
  for(const engine of ['k6','jmeter','locust','gatling']){
    const {stdout}=await run('compile',file,'--executor',engine,'--output',engine,'--json',...(engine==='k6'?['-portable']:[]));
    const summary=JSON.parse(stdout);
    assert.equal(summary.requests,1);
    assert.equal(summary.runtimeCalls,0);
    if(engine==='k6')assert.deepEqual(summary.files,['load.yaml','main.js']);
  }
  await assert.rejects(run('plan',file,'--executor','locust','--portable'),/portable/);
  assert.equal(calls,1);
});
