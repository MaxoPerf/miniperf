// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setFlagsFromString} from 'node:v8';
import {runInNewContext} from 'node:vm';
import {createJourneyProvider,probeJourneyProvider} from '@maxoperf/miniperf';

const event=(content,finish_reason=null)=>'data: '+JSON.stringify({choices:[{index:0,delta:{content},finish_reason}]})+'\r\n\r\n';
setFlagsFromString('--expose-gc');
const cleanMemory=runInNewContext('gc');
const done='data: [DONE]\n\n';
const answer=css=>JSON.stringify({steps:[{click:{css}}]});
const response=text=>event(text.slice(0,5))+event(text.slice(5))+event('','stop')+done;

async function fixture(t,respond){
  const calls=[];
  const server=createServer(async(req,res)=>{
    const parts=[];
    for await(const chunk of req) parts.push(chunk);
    const body=JSON.parse(Buffer.concat(parts));
    calls.push(body);
    res.setHeader('content-type','text/event-stream; charset=utf-8');
    respond(body,res,calls.length);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const options={provider:'local',model:'test',endpoint:'http://127.0.0.1:'+server.address().port,signal:AbortSignal.timeout(10000)};
  return {options,calls};
}

// feature: cliFlags/check
test('streaming CLI check previews offline and requires exact generated steps over SSE',async t=>{
  const {options,calls}=await fixture(t,(body,res,n)=>{
    const css=JSON.parse(body.messages[1].content).instruction.split(' ').at(-1);
    res.write(': keep-alive\r\n\r\n');
    res.end(response(answer(n===1?css:'#guessed')));
  });
  const cli=(...flags)=>promisify(execFile)(process.execPath,['dist/cli.js','ai','probe','--provider','local','--model','test',
    '--endpoint',options.endpoint,'--check','streaming','--json',...flags]);
  assert.equal(JSON.parse((await cli()).stdout).status,'preview');
  assert.equal(calls.length,0);
  assert.equal(JSON.parse((await cli('--send')).stdout).status,'passed');
  assert.equal(calls[0].stream,true);
  assert.equal(calls[0].response_format.json_schema.strict,true);
  assert.equal((await probeJourneyProvider(options,'streaming',true)).status,'invalid_response');
  assert.equal(calls.length,2);
  const path=process.env.PATH;
  t.after(()=>{process.env.PATH=path;});
  process.env.PATH='';
  for(const provider of ['codex','claude','cursor','agy']){
    const client={provider,signal:options.signal};
    assert.equal((await probeJourneyProvider(client,'streaming')).status,'unsupported_operation');
    assert.equal((await probeJourneyProvider(client,'streaming',true)).status,'unsupported_operation');
    assert.throws(()=>createJourneyProvider({...client,stream:true}),/unsupported_operation/);
  }
});

test('streaming handles split UTF-8, ends at DONE and validates the whole host request',async t=>{
  const {options,calls}=await fixture(t,(body,res,n)=>{
    const text=n===1?JSON.stringify({tool:{name:'probe.button',args:{}}}):answer('#café');
    const wire=Buffer.from(response(text));
    const split=n===1?wire.indexOf('\r')+1:wire.indexOf('é')+1;
    res.write(wire.subarray(0,split));
    setImmediate(()=>res.write(wire.subarray(split))); // Leave transport open after [DONE].
  });
  const provider=createJourneyProvider({...options,stream:true});
  let invoked=0;
  const steps=await provider.compile('click café',{names:['probe.button'],call:async()=>{invoked++;return {css:'#café'};}});
  assert.deepEqual(steps,JSON.parse(answer('#café')).steps);
  assert.equal(invoked,1);
  assert.equal(calls.length,2);
  assert.equal(JSON.parse(calls[1].messages[1].content).toolResults[0].result.css,'#café');
});

test('incomplete, refused, malformed or oversized streams never dispatch a tool or retry',async t=>{
  const payload=JSON.stringify({tool:{name:'probe.button',args:{}}});
  const cases=[
    event(payload)+done,
    event(payload,'length')+done,
    event(payload,'stop'),
    event(payload,'stop')+event('')+done,
    'data: {"choices":[{"index":1,"delta":{"content":"private"}}]}\n\n'+response(payload),
    'data: {"choices":[{"delta":{"refusal":"private"}}]}\n\n'+response(payload),
    'data: {"error":"private"}\n\n'+response(payload),
    'data: malformed-private\n\n'+response(payload),
    event('x'.repeat(131072),'stop')+done,
    response(payload)
  ];
  const {options,calls}=await fixture(t,(_,res,n)=>{
    if(n===cases.length)res.setHeader('content-type','application/json');
    res.end(cases[n-1]);
  });
  const provider=createJourneyProvider({...options,stream:true});
  let invoked=0;
  for(const reply of cases){
    await assert.rejects(provider.compile('test',{names:['probe.button'],call:async()=>++invoked}),
      error=>(reply.includes('refusal')?/refused/:/invalid_response|limit_exceeded/).test(error.message)&&!error.message.includes('private'));
  }
  assert.equal(calls.length,cases.length);
  assert.equal(invoked,0);
});

test('a refusal in a complete reply is not reported as an outage',async t=>{
  const {options,calls}=await fixture(t,(_,res)=>{
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:null,refusal:'private'}}]}));
  });
  await assert.rejects(createJourneyProvider(options).compile('test'),error=>/refused/.test(error.message)&&!error.message.includes('private'));
  assert.equal(calls.length,1);
});

test('probe cancellation closes the in-flight response and reports no partial result',async t=>{
  const controller=new AbortController();
  const closed=Promise.withResolvers();
  const {options,calls}=await fixture(t,(_,res)=>{
    res.once('close',closed.resolve);
    res.write(event('{"steps":'));
    setTimeout(()=>controller.abort(),25);
  });
  const result=await probeJourneyProvider({...options,signal:controller.signal},'streaming',true);
  assert.equal(result.status,'cancelled');
  await closed.promise;
  assert.equal(calls.length,1);
});

test('visual streams require the original image, structured envelope and fresh observation',async t=>{
  const pngBase64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const evidence={schemaVersion:2,observationId:'obs-1',action:'assert',pngBase64};
  const decision={schemaVersion:2,observationId:evidence.observationId,kind:'assertion',outcome:'pass'};
  const {options,calls}=await fixture(t,(_,res,n)=>{
    const replies=[{decision},{decision:{...decision,observationId:'old'}},{decision,steps:[]},decision];
    res.end(response(JSON.stringify(replies[n-1])));
  });
  const provider=createJourneyProvider({...options,stream:true});
  assert.deepEqual(await provider.decide('inspect',evidence),decision);
  for(let n=0;n<3;n++) await assert.rejects(provider.decide('inspect',evidence),/invalid_response/);
  assert.equal(calls.length,4);
  for(const body of calls){
    assert.equal(body.stream,true);
    assert.equal(body.messages[1].content[1].image_url.url,'data:image/png;base64,'+pngBase64);
  }
});

test('one deadline covers the entire HTTP stream even with keepalives and valid-looking partial data',{timeout:8000},async t=>{
  const closed=Promise.withResolvers();
  const {options,calls}=await fixture(t,(_,res)=>{
    res.write(event(answer('#test'),'stop'));
    // Bug: on Node 22, fetch with redirect 'error' forgot the deadline when memory was cleaned up during the answer.
    // Fix: src/fetch.ts refuses redirects by itself.
    const timer=setInterval(()=>{res.write(': pending\n\n');cleanMemory();},20);
    res.once('close',()=>{clearInterval(timer);closed.resolve();});
  });
  await assert.rejects(createJourneyProvider({...options,stream:true,timeoutMs:1000}).compile('test'),/timeout/);
  await closed.promise;
  assert.equal(calls.length,1);
});

test('streamed event framing may be far larger than the answer it carries',async t=>{
  const text=answer('#'+'a'.repeat(3000));
  const {options,calls}=await fixture(t,(body,res,n)=>{
    // One frame per character, as a model that streams single tokens does.
    const frames=n===1?[...text].map(part=>event(part)):[event(' '.repeat(100000)),event(' '.repeat(100000)),event(text)];
    res.end(frames.join('')+event('','stop')+done);
  });
  const client=createJourneyProvider({...options,stream:true});
  assert.equal((await client.compile('click the long selector'))[0].click.css.length,3001);
  await assert.rejects(client.compile('click the long selector'),{code:'limit_exceeded'});
  assert.equal(calls.length,2);
});

// Found by the live OpenRouter evaluation: after the stop frame it sends one more frame that repeats an empty stop choice with usage.
test('streaming accepts a trailing usage frame that repeats an empty stop choice and rejects trailing content',async t=>{
  const frame=content=>'data: '+JSON.stringify({choices:[{index:0,delta:{content,role:'assistant'},finish_reason:'stop'}],usage:{total_tokens:19}})+'\n\n';
  const body=text=>event(text)+event('','stop');
  const {options}=await fixture(t,(req,res,n)=>res.end(body(answer('#a'))+frame(n===1?'':'{}')+done));
  const provider=createJourneyProvider({...options,stream:true});
  assert.deepEqual(await provider.compile('Click #a'),[{click:{css:'#a'}}]);
  await assert.rejects(provider.compile('Click #a'),/invalid_response/);
});
