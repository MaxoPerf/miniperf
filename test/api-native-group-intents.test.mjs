// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {apiNativeGroups,runNativeApiGroups} from '../dist/journey/api-native-groups.js';
import {previewApiIntent,prepareNativeRunIntents} from '../dist/journey/api-intent.js';

const intent=(url)=>({ai:{action:'request',mode:'compile',instruction:`GET ${url} and expect 200`}});
const source=JSON.stringify({version:1,execution:[{executor:'http',scenario:'a'},{executor:'http',scenario:'b'}],
  scenarios:{a:{steps:[{repeat:2,do:[intent('https://example.org/a')]}]},b:{steps:[intent('https://example.org/b')]}}});

test('group plans preview nested intents offline and enforce approval before compilation',async()=>{
  const groups=apiNativeGroups(source);
  assert.deepEqual(groups.map(g=>g.schedule.requests),[2,1]);
  let calls=0;
  const options={signal:AbortSignal.timeout(10000),allowGenerated:false,compileProvider:{compile:async()=>{calls++;return []}}};
  await assert.rejects(runNativeApiGroups(source,'k6',options),/allow-generated/);
  assert.equal(calls,0);
  const prompts=[];
  const first=await prepareNativeRunIntents(groups[0].yaml,{compile:async prompt=>{
    prompts.push(prompt);return [{request:{method:'GET',url:'https://example.org/a',status:200,followRedirects:false}}];
  }},options.signal,'k6');
  assert.equal(prompts.length,1);
  assert.equal(previewApiIntent(first).compileCalls,0);
});

test('k6 launches grouped intents after ordered compiler approvals', {timeout:30000}, async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  let hits=0;
  const server=createServer((_req,res)=>{hits++;res.end('ok')});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close()});
  const origin=`http://127.0.0.1:${server.address().port}`;
  const yaml=source.replaceAll('https://example.org',origin);
  const prompts=[];
  const result=await runNativeApiGroups(yaml,'k6',{signal:AbortSignal.timeout(25000),allowGenerated:true,
    compileProvider:{compile:async prompt=>{
      prompts.push(prompt);
      const url=prompt.match(/http:\/\/[^ ]+/)[0];
      return [{request:{method:'GET',url,status:200,followRedirects:false}}];
    }}});
  assert.equal(result.ok,true);
  assert.equal(hits,3);
  assert.deepEqual(prompts,[`GET ${origin}/a and expect 200`,`GET ${origin}/b and expect 200`]);
});
