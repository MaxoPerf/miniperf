// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {compileSteps} from '../dist/journey/compile.js';
import {executeNativeJourney} from '../dist/journey/native-journey.js';

test('managed native k6 records only measured compiled request effects', {timeout:30000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'native-operation-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((req,res)=>{res.writeHead(200);res.end('ok');});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const file=join(dir,'project.yaml'); await writeFile(file,'scenarios: {}');
  const steps=await compileSteps([{ai:{mode:'compiled',instruction:`Fetch ${url} and expect 200`}}],{
    file,scenario:'shop',signal:t.signal,api:true,frozen:false,
    provider:async()=>[{request:{method:'GET',url,status:200}}]
  });
  const yaml=stringify({version:1,execution:[{executor:'http',scenario:'shop',concurrency:1,iterations:2}],scenarios:{shop:{steps}}});
  const plan={name:'shop',driver:'k6',concurrency:1,pacing:{iterations:2},steps};
  const writer={async add(){},async flushBefore(){}};
  await executeNativeJourney(plan,yaml,{runId:'test-run',runnerId:'worker',nativeApiEngine:'k6'},
    {signal:t.signal,drainGraceMs:0,directory:dir},writer,[]);
  const rows=(await readFile(join(dir,'test-run-native.operations.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows,[{version:1,scenario:'shop',path:'steps[0]',outcome:'passed',executedEffects:[0,0]}]);
});
