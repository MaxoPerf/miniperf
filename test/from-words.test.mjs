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

/** Answers like a model that gives every step back with one change, and shows what it was sent. */
const echo=(change=step=>step)=>{
  const seen={};
  return {seen,ask:async(_,text)=>{
    seen.text=text;
    return {steps:JSON.parse(text).steps.filter(({step})=>step.request!==undefined).map(({id,step})=>{
      const request=typeof step.request==='string'?{url:step.request}:step.request;
      return {op:'replace',id,step:change({...step,request:{...request,status:299}})};
    })};
  }};
};
const project=steps=>stringify({version:1,baseURL:'https://shop.example',scenarios:{main:{steps}}});

test('a step is replaced or removed, secrets stay with the file and comments stay',async()=>{
  const ask=async(_,text)=>{
    assert.ok(!text.includes('abc.def'));
    const {id,step}=JSON.parse(text).steps[1];
    assert.match(step.request.headers.Authorization,/^\[unchanged-\d+\]$/);
    return {steps:[{op:'replace',id,step:{id,request:{...step.request,status:200}}},{op:'remove',id:'steps[0]'}]};
  };
  const text=writeWords(current,await fromWords({kind:'requests',words:'expect 200 from pay and drop the health check',current,ask}));
  assert.match(text,/^# the shop/);
  assert.deepEqual(parse(text).scenarios.main.steps,[{id:'pay',request:{url:'/pay',method:'POST',headers:{Authorization:'Bearer abc.def-123',Accept:'text/html'},status:200}}]);
  assert.match(lineDiff(current,text),/- +- request: \/health/);
});

test('no private value of the file reaches the provider, and each one stays in the file',async()=>{
  const post=(url,rest)=>({request:{url,method:'POST',...rest}});
  const steps=[
    post('https://bob:PRIV01@shop.example/a?access_token=PRIV02&next=/b?sid=PRIV03&page=7&key=PRIV04&access_key=PRIV05&pinCode=PRIV06&code=PRIV07',
      {headers:{'X-Auth':'PRIV08','X-Trace':'PRIV09',Accept:'text/html'},body:'user=ann&password=PRIV10;PRIV11&token=PRIV12,PRIV13&secret=PRIV14{PRIV15&note=PRIV16 PRIV17'.replace('note','pwd')}),
    post('/b',{json:{pwd:'PRIV18',pin:7123451,name:'Mug',nested:{sessionId:'PRIV19'},privateKey:'PRIV20',accessKey:'PRIV21',userPin:'PRIV22',otpCode:'PRIV23',cardNumber:'PRIV24',tokens:['PRIV25'],
      fields:[{name:'password',value:'PRIV26'}],link:'https://x.test/?token=PRIV27'}}),
    post('/c',{body:'{"password": "PRIV28 \\"PRIV29", "pin":712345, "name":"Mug", "note": "Authorization: Bearer PRIV30.x"}'}),
    post('/d',{body:'<login><password><![CDATA[PRIV31]]></password><token id="1">PRIV32</token><name>ann</name><item name="secret" value="PRIV33"/></login>'}),
    post('/e',{body:'--b\r\nContent-Disposition: form-data; name="password"\r\n\r\nPRIV34\r\n--b--'}),
    {request:'/cb?token=PRIV35'},{request:'https://u:PRIV36@example.com/x'},
    {request:{url:'/x/sk-abcdefghPRIV37000000'}},{request:{url:'/hook/T0PRIV38aaaaaaaaaa'}},
    post('/g?authorization=PRIV40',{json:{authorization:'PRIV41',proxyAuthorization:'PRIV42',author:'ann'}}),
    post('/h',{body:'Authorization: ApiKey PRIV43'}),post('/i',{form:{Authorization:'PRIV44'}}),
    post('/j',{body:'<input value="PRIV45" name="password"><input value="open" name="city">'}),
    {request:{url:'/f','assert-jsonpath':[{jsonpath:'$.token','expected-value':'PRIV39'}]}},
  ].map((step,i)=>({id:'s'+i,...step}));
  const file=project(steps),{ask,seen}=echo();
  const written=parse(writeWords(file,await fromWords({kind:'requests',words:'expect 299 everywhere',current:file,ask})));
  assert.deepEqual(seen.text.match(/PRIV\d\d|71234\d+/g),null);
  for(const open of ['page=7','text/html','Mug','ann','user=ann','open'])assert.ok(seen.text.includes(open),open);
  // A model that gives every step back leaves every value as it was, also numbers.
  assert.deepEqual(written.scenarios.main.steps,steps.map(step=>({...step,request:{...(typeof step.request==='string'?{url:step.request}:step.request),status:299}})));
});

test('a private value follows its mark to another place of its step, and to no other step',async()=>{
  const file=project([{id:'a',request:{url:'/a?token=PRIV1&page=7',headers:{'X-Auth':'PRIV2'}}},{id:'b',request:'/b'}]);
  const moved=echo(step=>step.id==='a'?{id:'a',request:{url:'/v2?page=8&'+/token=\S+?\]/.exec(step.request.url)[0],headers:{'X-New':step.request.headers['X-Auth']}}}:step);
  const {steps}=await fromWords({kind:'requests',words:'use /v2',current:file,ask:moved.ask});
  assert.deepEqual(steps[0].step.request,{url:'/v2?page=8&token=PRIV1',headers:{'X-New':'PRIV2'}});
  for(const answer of [{op:'replace',id:'b',step:{request:{url:'/b?x=[unchanged-1]'}}},{op:'add',step:{request:{url:'/c?x=[unchanged-1]'}}}]){
    const {ask,asked}=recorded({steps:[answer]},{steps:[answer]});
    await assert.rejects(fromWords({kind:'requests',words:'change b',current:file,ask}),/only in the step that had it/);
    assert.doesNotMatch(JSON.stringify(asked),/PRIV/);
  }
});

test('what a step on a page types stays out of the request to the provider',async()=>{
  const file='version: 1\nbrowser: {name: chrome}\nscenarios:\n  main:\n    steps:\n'+
    '      - type: {css: "#password", value: PRIV1}\n      - {action: type, css: "#user", value: PRIV2}\n      - ai: Log in with password PRIV3\n';
  const {ask,asked}=recorded({left:['x']});
  await fromWords({kind:'requests',words:'nothing',current:file,ask});
  assert.match(JSON.stringify(asked[0].data),/#password/);assert.doesNotMatch(JSON.stringify(asked[0].data),/PRIV/);
});

test('long texts are read in one pass',{timeout:20_000},async()=>{
  for(const part of ['a','.','=','<','"','/','<a','eyJ-','a=','a:"','key=','<token>','//','name="pin"',' ','a ','bearer ','[','\\"','1a','key=1&','a1b2c3d4e5f6a7b8c9d0 ']){
    const file=project([{request:{url:'/a',method:'POST',body:part.repeat(100_000/part.length)}}]),{ask}=echo(),started=Date.now();
    await fromWords({kind:'requests',words:'expect 299',current:file,ask});
    assert.ok(Date.now()-started<1500,JSON.stringify(part)+' took '+(Date.now()-started)+' ms');
  }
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

test('the names of secrets and config values of the caller are told to the model, never their values',async()=>{
  const step=add({method:'POST',url:'${config.apiHost}/orders',headers:{Authorization:'${secret.SHOP_TOKEN}'}});
  const {ask,asked}=recorded({steps:[step]},{steps:[step]},{steps:[step]});
  const input={kind:'requests',words:'POST an order to the api host with the shop token',current,ask};
  assert.deepEqual((await fromWords({...input,names:{secrets:['SHOP_TOKEN'],config:['apiHost']}})).steps,[step]);
  assert.match(asked[0].prompt,/\$\{secret\.SHOP_TOKEN\}/);
  assert.match(asked[0].prompt,/\$\{config\.apiHost\}/);
  await fromWords(input);
  await fromWords({...input,names:{secrets:[],config:[]}});
  assert.equal(asked[2].prompt,asked[1].prompt);
  assert.doesNotMatch(asked[1].prompt,/SHOP_TOKEN|config\./);
  assert.deepEqual(asked[0].data,asked[1].data);
  await assert.rejects(fromWords({...input,names:{secrets:['SHOP TOKEN=abc']}}),/name of a secret or a config value/);
});

test('the caller learns that the words ask for no ramp up or for a verdict at the end only',async()=>{
  const load=recorded({execution:{concurrency:5},noRampUp:true});
  assert.deepEqual(await fromWords({kind:'load',words:'5 Nutzer ohne Anlaufzeit',current,ask:load.ask}),{execution:{concurrency:5},noRampUp:true});
  assert.match(load.asked[0].prompt,/"noRampUp":true/);
  assert.doesNotMatch(load.asked[0].prompt,/onlyAtEnd/);
  const only=recorded({noRampUp:true});
  assert.deepEqual(await fromWords({kind:'load',words:'sin rampa',current,ask:only.ask}),{noRampUp:true});
  const rule={subject:'p95',condition:'>',threshold:'800ms'};
  const judged=recorded({criteria:[rule],onlyAtEnd:true});
  assert.deepEqual(await fromWords({kind:'criteria',words:'p95 over 800 ms, judged only at the end',current,ask:judged.ask}),
    {criteria:[{...rule,stop:false,fail:true}],onlyAtEnd:true});
  assert.match(judged.asked[0].prompt,/"onlyAtEnd":true/);
  // Anything but true says nothing, and requests have neither field.
  assert.deepEqual(await fromWords({kind:'load',words:'5 users',current,ask:recorded({execution:{concurrency:5},noRampUp:'no',onlyAtEnd:true}).ask}),{execution:{concurrency:5}});
  const step=add({method:'GET',url:'/a'});
  assert.deepEqual(await fromWords({kind:'requests',words:'GET /a',current,ask:recorded({steps:[step],noRampUp:true,onlyAtEnd:true}).ask}),{steps:[step]});
});
