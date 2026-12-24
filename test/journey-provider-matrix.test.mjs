// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {probeJourneyProvider} from '@maxoperf/miniperf';

// TASK-1941 criterion map: AC2 streaming probe, AC2 data scope + estimate, AC3 explicit rejection per adapter.
async function server(t,handler){
  const s=createServer(handler);
  await new Promise(r=>s.listen(0,'127.0.0.1',r));
  t.after(()=>{s.closeAllConnections();s.close();});
  return {provider:'local',model:'m',endpoint:'http://127.0.0.1:'+s.address().port,signal:AbortSignal.timeout(15000)};
}
async function body(req){const c=[];for await(const p of req)c.push(p);return JSON.parse(Buffer.concat(c));}
const sse=(res,content)=>{
  res.writeHead(200,{'content-type':'text/event-stream'});
  res.write('data: '+JSON.stringify({choices:[{delta:{content},finish_reason:null}]})+'\n\n');
  res.write('data: '+JSON.stringify({choices:[{delta:{},finish_reason:'stop'}]})+'\n\n');
  res.end('data: [DONE]\n\n');
};

test('streaming probe passes only for a complete event stream bound to the fresh selector',async t=>{
  let streamed=0;
  const options=await server(t,async(req,res)=>{
    const b=await body(req);
    const css=b.messages[1].content.match(/#probe-[0-9a-f]+/)?.[0]??JSON.parse(b.messages[1].content).instruction.split(' ').at(-1);
    if(b.stream!==true){res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({steps:[{click:{css}}]})}}]}));return;}
    streamed++;
    sse(res,JSON.stringify({steps:[{click:{css}}]}));
  });
  assert.equal((await probeJourneyProvider(options,'streaming')).status,'preview');
  assert.equal(streamed,0);
  const result=await probeJourneyProvider(options,'streaming',true);
  assert.equal(result.status,'passed');
  assert.equal(streamed,1);
  assert.match(result.data,/event stream/);
});

test('streaming probe fails when the endpoint answers without an event stream, with no fallback',async t=>{
  let calls=0;
  const options=await server(t,async(req,res)=>{
    const b=await body(req);calls++;
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({steps:[{click:{css:'#x'}}]})}}]}));
  });
  assert.equal((await probeJourneyProvider(options,'streaming',true)).status,'invalid_response');
  assert.equal(calls,1);
});

test('every installed-agent adapter and the SDK providers reject streaming explicitly',async()=>{
  for(const provider of ['codex','claude','agy','cursor']){
    const r=await probeJourneyProvider({provider,signal:AbortSignal.timeout(5000)},'streaming',true);
    assert.equal(r.status,'unsupported_operation',provider);
  }
  const r=await probeJourneyProvider({provider:'anthropic',model:'m',apiKey:'k',signal:AbortSignal.timeout(5000)},'streaming',true);
  assert.equal(r.status,'unsupported_operation');
});

test('preview states data scope and bounded estimate per adapter without launching anything',async()=>{
  for(const provider of ['codex','claude','agy','cursor']){
    const r=await probeJourneyProvider({provider,signal:AbortSignal.timeout(5000)},'parallel',false,0.5);
    assert.equal(r.status,'preview');
    assert.equal(r.data,'Two simultaneous synthetic button selector requests');
    assert.equal(r.estimate.concurrentRequests,2);
    assert.equal(r.estimate.maxCostUsd,1);
    assert.equal(r.estimate.agentProcessLimit,4);
  }
  const http=await probeJourneyProvider({provider:'local',model:'m',endpoint:'http://127.0.0.1:1',signal:AbortSignal.timeout(5000)},'tools');
  assert.equal(http.estimate.maxCostUsd,null);
  assert.equal('agentProcessLimit' in http.estimate,false);
});

test('every CLI adapter rejects malformed output and a missing binary with a typed failure',{skip:process.platform==='win32'},async t=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {resolve,join}=await import('node:path');
  const {createProvider}=await import('../dist/journey/provider.js');
  const root=await mkdtemp(resolve('.matrix-agent-'));
  const saved={PATH:process.env.PATH,HOME:process.env.HOME};
  t.after(async()=>{Object.assign(process.env,saved);await rm(root,{recursive:true,force:true});});
  Object.assign(process.env,{PATH:root,HOME:root});
  for(const [name,binary] of [['codex','codex'],['claude','claude'],['agy','agy'],['cursor','cursor-agent']]){
    const client=()=>createProvider({provider:name,signal:AbortSignal.timeout(10000)});
    // No binary on PATH: nothing launches and nothing falls back to another provider.
    await assert.rejects(client().compile('click #order'),/unavailable/,name+' missing binary');
    await writeFile(join(root,binary),'#!'+process.execPath+'\nprocess.stdout.write("this is not json");\n',{mode:0o700});
    await assert.rejects(client().compile('click #order'),/invalid_response/,name+' malformed output');
  }
});
