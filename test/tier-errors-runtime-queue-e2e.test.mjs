// tier: e2e
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';

const k6=process.env.MINIPERF_K6_PATH;
const skip=(!k6&&'Set MINIPERF_K6_PATH to a k6 executable')||(process.platform==='win32'&&'Not on Windows');
// One server is the shop and a slow model. `calls` counts the questions that reached the model.
let calls=0,delay=0;
const server=createServer(async(req,res)=>{
  const body=Buffer.concat(await req.toArray()).toString();
  if(req.url!=='/v1/chat/completions')return res.writeHead(200,{'content-type':'application/json'}).end('{"open":true}');
  calls++;
  const {content}=JSON.parse(body).messages.at(-1),{evidence}=JSON.parse(typeof content==='string'?content:content[0].text);
  await pause(delay);
  res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({decision:{schemaVersion:2,kind:'assertion',outcome:'pass',observationId:evidence.observationId}})}}]}));
}).listen(0,'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
const dir=await mkdtemp(join(tmpdir(),'tier-queue-'));
after(async()=>{
  server.closeAllConnections();server.close();
  await rm(dir,{recursive:true,force:true});
});

/** Two users each ask one question through the real command. */
async function run(name,queue,modelDelay){
  calls=0;delay=modelDelay;
  await writeFile(join(dir,name+'.yaml'),JSON.stringify({version:1,
    execution:[{executor:'http',scenario:'shop',concurrency:2,iterations:1}],
    scenarios:{shop:{steps:[{request:{url:origin+'/shop',status:200}},{ai:{instruction:'Is it open?',mode:'runtime',action:'assert'}}]}}}));
  return new Promise(done=>execFile(process.execPath,[resolve('dist/cli.js'),'run',name+'.yaml','--executor','k6','--allow-generated','--json',
    '--runtime-provider','local','--runtime-model','m','--runtime-endpoint',origin+'/v1','--runtime-budget','4',...queue],
  {cwd:dir,timeout:60000,env:{...process.env,HOME:dir,XDG_CONFIG_HOME:dir}},(error,stdout,stderr)=>done({code:error?.code??0,stdout,stderr})));
}

// feature: errorCodes/RUNTIME_AI_OVERLOADED cliFlags/runtime-concurrency cliFlags/runtime-queue-limit
test('RUNTIME_AI_OVERLOADED refuses a decision when the provider is busy and nobody may wait',{skip,timeout:90000},async()=>{
  const result=await run('overloaded',['--runtime-concurrency','1','--runtime-queue-limit','0'],1500);
  assert.equal(result.code,1,result.stdout+result.stderr);
  assert.match(result.stdout,/RUNTIME_AI_OVERLOADED/);
  assert.doesNotMatch(result.stdout,/RUNTIME_AI_QUEUE_TIMEOUT/);
  // The second user never reached the model.
  assert.equal(calls,1);
});

test('without the queue flags both users reach the model, so the refusal above comes from the flags',{skip,timeout:90000},async()=>{
  const result=await run('free',[],0);
  assert.equal(result.code,0,result.stdout+result.stderr);
  assert.equal(calls,2);
});
