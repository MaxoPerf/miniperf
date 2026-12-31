// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createProvider} from '../dist/journey/provider.js';
import {buildEvidence} from '../dist/journey/question-evidence.js';

// A tape may be larger than the 64 KiB that other requests of the compiler hold.
test('a question is compiled with evidence over 64 KiB, in both requests',async t=>{
  const sent=[];
  const rule={version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:'open'},value:true}]};
  const answers=[{predicate:{...rule,cases:[{test:{kind:'status',equals:200},value:true}]},now:true,type:null},{trusted:true}];
  const server=createServer((request,reply)=>{let body='';request.on('data',chunk=>body+=chunk);request.on('end',()=>{
    sent.push(Buffer.byteLength(JSON.parse(body).messages[1].content));
    reply.setHeader('content-type','application/json');
    reply.end(JSON.stringify({choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(answers[sent.length-1])}}]}));
  });});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const tape=Array.from({length:30},(_,at)=>({path:'steps['+at+']',protocol:'http',request:{url:'https://demo.maxoperf.com/orders'},
    response:{status:200,body:JSON.stringify({status:'open',note:'order line '.repeat(360)})}}));
  const signal=new AbortController().signal;
  const provider=createProvider({provider:'local',model:'test',endpoint:'http://127.0.0.1:'+server.address().port+'/v1',signal});
  const question='Is the order open?';
  const reply=await provider.compilePredicate({domain:'http',question,guidance:[],mode:'auto',signal,evidence:buildEvidence(question,tape)});
  assert.equal(reply.kind,'compiled');
  assert.ok(sent.length===2&&sent.every(bytes=>bytes>65536),String(sent));
});
