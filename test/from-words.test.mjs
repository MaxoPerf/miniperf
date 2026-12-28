// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {fromWords,writeWords} from '../dist/index.js';
import {writeCommand,lineDiff} from '../dist/journey/from-words-cli.js';
import {inspectServer} from '../scripts/agent-tools.mjs';

const current=`# the shop
version: 1
baseURL: https://shop.example
execution:
  - {scenario: main, executor: http, iterations: 1}
scenarios:
  main:
    steps:
      - request: /health
      - id: pay
        request: {url: /pay, method: POST, headers: {Authorization: Bearer abc.def-123, Accept: text/html}}
`;
/** Recorded answers, and what the model was asked. */
function recorded(...replies){
  const asked=[];
  const ask=async(prompt,data)=>{asked.push({prompt,data:JSON.parse(data)});const reply=replies.shift();if(reply instanceof Error)throw reply;return reply;};
  return {ask,asked};
}
const add=request=>({op:'add',step:{request}});

test('requests are added with the content type of their body',async()=>{
  const {ask,asked}=recorded({steps:[add({method:'POST',url:'/orders',json:{name:'Mug'},status:201})],left:['from Frankfurt']});
  const result=await fromWords({kind:'requests',words:'POST an order',current,ask});
  assert.deepEqual(result,{left:['from Frankfurt'],steps:[add({method:'POST',url:'/orders',json:{name:'Mug'},status:201,headers:{'Content-Type':'application/json'}})]});
  const written=parse(writeWords(current,result));
  assert.equal(written.scenarios.main.steps.length,3);
  assert.equal(written.scenarios.main.steps[2].request.status,201);
  assert.match(asked[0].prompt,/- assert-jsonpath:/);
  assert.deepEqual(asked[0].data.steps.map(row=>row.id),['steps[0]','pay']);
});

test('a step is replaced or removed, secrets stay with the file and comments stay',async()=>{
  const {ask,asked}=recorded({steps:[{op:'replace',id:'pay',step:{id:'pay',request:{url:'/pay',method:'POST',headers:{Authorization:'[unchanged]',Accept:'text/html'},status:200}}},{op:'remove',id:'steps[0]'}]});
  const result=await fromWords({kind:'requests',words:'expect 200 from pay and drop the health check',current,ask});
  assert.ok(!JSON.stringify(asked[0]).includes('abc.def'));
  const text=writeWords(current,result);
  assert.match(text,/^# the shop/);
  assert.deepEqual(parse(text).scenarios.main.steps,[{id:'pay',request:{url:'/pay',method:'POST',headers:{Authorization:'Bearer abc.def-123',Accept:'text/html'},status:200}}]);
  assert.match(lineDiff(current,text),/- +- request: \/health/);
});

test('no private value of the file reaches the provider, and each one stays in the file',async()=>{
  const file=stringify({version:1,baseURL:'https://shop.example',scenarios:{main:{steps:[
    {id:'a',request:{url:'https://bob:URLPW@shop.example/a?access_token=QUERY1&next=/b?sid=QUERY2&page=7',method:'POST',
      headers:{'X-Auth':'HEADER1','X-Trace':'HEADER2',Accept:'text/html'},body:'user=ann&password=BODY1&pin=4711'}},
    {id:'b',request:{url:'/b',method:'POST',json:{pwd:'JSON1',pin:12345,name:'Mug',nested:{sessionId:'JSON2'}}}},
    {id:'c',request:{url:'/c',method:'POST',body:'{"password": "two WORDS1", "note": "Authorization: Bearer abc.DEF.1234"}'}},
    {id:'d',request:{url:'/d',method:'POST',body:'<login><token>XML1</token><name>ann</name></login>'}},
  ]}}});
  const step=(id,request)=>({op:'replace',id,step:{id,request}});
  const {ask,asked}=recorded({steps:[
    step('a',{url:'https://[unchanged]@shop.example/v2?next=/b?sid=[unchanged]&access_token=[unchanged]&page=8',method:'POST',
      headers:{'X-Auth':'[unchanged]','X-Trace':'[unchanged]',Accept:'text/html'},body:'user=ann&password=[unchanged]&pin=[unchanged]'}),
    step('b',{url:'/b',method:'POST',json:{pwd:'[unchanged]',pin:'[unchanged]',name:'Cup',nested:{sessionId:'[unchanged]'}}}),
  ]});
  const result=await fromWords({kind:'requests',words:'use /v2 and page 8 in the first, and Cup in the second',current:file,ask});
  const sent=JSON.stringify(asked[0].data);
  assert.doesNotMatch(sent,/URLPW|QUERY|HEADER\d|BODY1|4711|JSON\d|12345|WORDS1|DEF|XML1/);
  assert.match(sent,/page=7/);assert.match(sent,/text\/html/);assert.match(sent,/"Mug"/);assert.match(sent,/ann<\/name>/);
  const [a,b]=result.steps.map(change=>change.step.request);
  assert.equal(a.url,'https://bob:URLPW@shop.example/v2?next=/b?sid=QUERY2&access_token=QUERY1&page=8');
  assert.deepEqual([a.body,a.headers],['user=ann&password=BODY1&pin=4711',{'X-Auth':'HEADER1','X-Trace':'HEADER2',Accept:'text/html'}]);
  assert.deepEqual(b.json,{pwd:'JSON1',pin:12345,name:'Cup',nested:{sessionId:'JSON2'}});
  // A mark where the file had no secret is refused, not written.
  const wrong={steps:[step('d',{url:'/d?token=[unchanged]'})]};
  await assert.rejects(fromWords({kind:'requests',words:'change d',current:file,ask:recorded(wrong,wrong).ask}),/only where the step had it/);
});

test('a typed value stays out of the request to the provider',async()=>{
  const file='version: 1\nbrowser: {name: chrome}\nscenarios:\n  main:\n    steps:\n      - type: {css: "#password", value: TYPED1}\n';
  const {ask,asked}=recorded({left:['x']});
  await fromWords({kind:'requests',words:'nothing',current:file,ask});
  assert.match(JSON.stringify(asked[0].data),/#password/);assert.doesNotMatch(JSON.stringify(asked[0].data),/TYPED1/);
});

test('a rule without a time window does not replace one that has it',()=>{
  const rule=(more)=>({subject:'fail',condition:'>',threshold:'50%',stop:true,fail:true,...more});
  const once=writeWords(current,{criteria:[rule({timeframe:'10s',logic:'for'})]});
  assert.deepEqual(parse(writeWords(once,{criteria:[rule({threshold:'1%'})]})).reporting[0].criteria.map(row=>row.threshold),['50%','1%']);
});

test('load changes the first execution row and drops the keys that contradict it',async()=>{
  const {ask}=recorded({execution:{concurrency:50,rampUp:'30s',holdFor:'5m'},left:['from Frankfurt']});
  const result=await fromWords({kind:'load',words:'50 users for 5 minutes, ramp up 30 seconds, from Frankfurt',current,ask});
  assert.deepEqual(result,{left:['from Frankfurt'],execution:{concurrency:50,rampUp:'30s',holdFor:'5m'}});
  assert.deepEqual(parse(writeWords(current,result)).execution,[{scenario:'main',executor:'http',concurrency:50,rampUp:'30s',holdFor:'5m'}]);
  assert.deepEqual(parse(writeWords(writeWords(current,result),{execution:{arrivalRate:100}})).execution,[{scenario:'main',executor:'http',rampUp:'30s',holdFor:'5m',arrivalRate:100}]);
});

test('criteria are written with their actions, and a changed limit replaces the rule',async()=>{
  const {ask}=recorded({criteria:[{subject:'p95',condition:'>',threshold:'800ms',logic:'for',timeframe:'30s'}]});
  const result=await fromWords({kind:'criteria',words:'fail when p95 is over 800 ms for 30 seconds',current,ask});
  assert.deepEqual(result.criteria,[{subject:'p95',condition:'>',threshold:'800ms',logic:'for',timeframe:'30s',stop:false,fail:true}]);
  const once=writeWords(current,result);
  const twice=writeWords(once,{criteria:[{...result.criteria[0],threshold:'500ms'},{subject:'fail',condition:'>',threshold:'1%',stop:false,fail:true}]});
  assert.deepEqual(parse(twice).reporting[0].criteria.map(rule=>rule.threshold),['500ms','1%']);
});

test('a refused answer is repaired once, and two refused answers fail with the problems',async()=>{
  const bad={execution:{concurrency:-1}},good={execution:{concurrency:2}};
  const repaired=recorded(bad,good);
  assert.deepEqual(await fromWords({kind:'load',words:'two users',ask:repaired.ask}),good);
  assert.deepEqual(repaired.asked[1].data.previous,bad);
  assert.ok(repaired.asked[1].data.problems.length);
  const twice=recorded(Error('Inference failed: invalid_response'),{steps:[{op:'add',step:{scriptEval:'x'}}]});
  await assert.rejects(fromWords({kind:'requests',words:'GET /a',ask:twice.ask}),/^Error: No valid steps for these words: A step is/);
  assert.equal(twice.asked.length,2);
  // A rule on a name that the file does not have is refused; without a file it can be right.
  const named={criteria:[{subject:'p90',condition:'>',threshold:'1s',label:'checkout'}]};
  await assert.rejects(fromWords({kind:'criteria',words:'p90 of checkout',current,ask:recorded(named,named).ask}),/No step or transaction is named "checkout"/);
  assert.equal((await fromWords({kind:'criteria',words:'p90 of checkout',ask:recorded(named).ask})).criteria.length,1);
});

test('words that ask for nothing give a question, and a provider failure is not repaired',async()=>{
  assert.deepEqual(await fromWords({kind:'load',words:'hello',ask:recorded({question:'How many users?'}).ask}),{question:'How many users?'});
  assert.deepEqual(await fromWords({kind:'load',words:'from Frankfurt',ask:recorded({left:['from Frankfurt']}).ask}),{left:['from Frankfurt']});
  const down=recorded(Error('Inference failed: unavailable'));
  await assert.rejects(fromWords({kind:'load',words:'two users',ask:down.ask}),/unavailable/);
  assert.equal(down.asked.length,1);
  await assert.rejects(fromWords({kind:'load',words:'two users',current:'version: 9',ask:down.ask}),/current file is not valid/);
});

test('a secret value in the words is refused before any call',async()=>{
  const {ask,asked}=recorded();
  for(const words of ['GET /a with Authorization: Bearer abc123def456','log in with password=hunter22','GET /a, token sk-abcdefghijklmnop1234'])
    await assert.rejects(fromWords({kind:'requests',words,ask}),/\$\{secret\.NAME\}/);
  assert.equal(asked.length,0);
});

test('the wanted rows of every example are accepted',async()=>{
  for(const [name,kind,key] of [['http','requests','steps'],['load','load','execution'],['criteria','criteria','criteria']]){
    const cases=parse(await readFile(new URL('../prompts/words/'+name+'-words.yaml',import.meta.url),'utf8'));
    for(const {id,words,given,want} of cases){
      const reply=kind==='requests'?{steps:want.steps.map(step=>add(step.request))}:{[key]:want[key]};
      const file=given?.baseURL&&stringify({version:1,baseURL:given.baseURL,scenarios:{main:{steps:[{request:'/'}]}}});
      assert.ok((await fromWords({kind,words,current:file,ask:recorded(reply,reply).ask}))[key],id);
    }
  }
});

// feature: cliFlags/into cliFlags/kind
test('project write refuses a kind it does not know and load for a file that is not there',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'mini-words-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  await assert.rejects(writeCommand(['two users','--kind','load','--into',join(folder,'none.yaml')]),/does not exist. Write its requests first/);
  await assert.rejects(writeCommand(['two users','--kind','other']),/miniperf project write/);
});

// feature: mcpTools/project_write_preview
test('the MCP tool refuses a secret value and a file outside the workspace without asking the model',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'mini-words-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  await writeFile(join(folder,'a.yaml'),current);
  await inspectServer(folder,['--allow-local-run','http://127.0.0.1:41417','--allow-http-ai','http://127.0.0.1:41418','fixture'],async client=>{
    const call=args=>client.callTool({name:'project_write_preview',arguments:args});
    assert.match((await call({path:'a.yaml',words:'password=hunter22'})).content[0].text,/secret value/);
    assert.match((await call({path:'../a.yaml',words:'GET /a'})).content[0].text,/outside workspace/);
  });
});
