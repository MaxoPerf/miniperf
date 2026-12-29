// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {checkFiles,createJourneyProvider,stepLines} from '../dist/index.js';
import {compileLines} from '../dist/compiler/server.js';
import {compileJourney} from '../dist/journey/api.js';
import {compiledTwin} from '../dist/journey/twin.js';
import {launchBrowser} from '../dist/journey/browser.js';
import {importAIEditorLines} from '../dist/journey/import-ai.js';

const signal=()=>AbortSignal.timeout(50_000);
const transport=(send,more={})=>createJourneyProvider({provider:'transport',transport:send,signal:signal(),...more});
const answer=value=>({text:typeof value==='string'?value:JSON.stringify(value),inputTokens:3,outputTokens:2});

test('a transport that fails, answers no JSON or is slow gives a named error without the request',async()=>{
  const secret='page-content-marker';
  const failing=[
    [async request=>{throw Error('boom '+request.user);},/unavailable/],
    [async()=>answer('not json'),/invalid_response/],
    [()=>new Promise(done=>setTimeout(done,2000,answer({}))),/timeout/],
  ];
  for(const [send,code] of failing){
    const error=await transport(send,{timeoutMs:300}).ask('Question',JSON.stringify({secret})).then(()=>assert.fail('no error'),error=>error);
    assert.match(error.message,code);
    assert.ok(!error.message.includes(secret));
  }
  assert.deepEqual(await transport(async()=>answer({yes:true})).ask('Question','{}'),{yes:true});
  assert.throws(()=>createJourneyProvider({provider:'transport',signal:signal()}),/invalid_request/);
});

// One list for each kind of action that a row of the lock can hold.
const css={css:'#a'},kinds=[
  {go:'https://shop.example/'},{click:css},{type:{css:'#a',value:'typed words'}},{type:{css:'#a',value:''}},
  {storeText:css,save:'v'},{storeValue:css,save:'v'},{assertText:{css:'#a',expected:'x'}},{assertValue:{css:'#a',expected:'x'}},
  {assertTitle:{expected:'x'}},{assertPageContains:{text:'x'}},{select:{css:'#a',option:'x'}},{hover:css},
  {doubleClick:css},{contextClick:css},{mouseDown:css},{mouseUp:css},{mouseOut:css},{submit:css},{editContent:{css:'#a',value:'x'}},
  {pauseFor:'5s'},{scriptEval:{vars:{},code:'return 1'}},{openWindow:{target:'https://shop.example/'}},{switchWindow:{target:'1'}},{closeWindow:true},
  {resizeWindow:{width:800,height:600}},{maximizeWindow:true},{switchFrame:{target:'index=0'}},{screenshot:true},{echoString:{text:'x'}},
  {storeAttribute:{css:'#a',attribute:'href'},save:'v'},{storeTitle:true,save:'v'},{storeString:{value:'x'},save:'v'},{storeUrl:true,save:'v'},
  {storeStorage:{area:'local',key:'k'},save:'v'},{storeCookie:'c',save:'v'},{setCookie:{cookie:'c',value:'x'}},{clearCookies:true},
  {resetVariables:['v']},{storeEval:{expression:'1'},save:'v'},{assertEval:{expression:'true'}},
  {request:{method:'GET',url:'https://shop.example/'}},{httpAssert:{version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]}},
];
test('each kind of action of a lock row is accepted in ai.compiled',()=>{
  const refused=kinds.flatMap(action=>{
    try{compiledTwin({instruction:'Do it',compiled:[action]},undefined,undefined,'s');return [];}
    catch(error){return [Object.keys(action)[0]+': '+error.message];}
  });
  assert.deepEqual(refused,[]);
});

const project=step=>({'a.yaml':stringify({version:1,execution:[{scenario:'main',iterations:1}],scenarios:{main:{steps:[{id:'s1',...step}]}}})});
const accepted=(ai,more={})=>checkFiles({files:project({ai,...more}),entry:'a.yaml'}).problems;
const read={storeText:{css:'h1'}},click={click:{css:'#a'}};

test('ai.compiled takes every list that a lock row can hold, unless ai.action or ai.input say more',()=>{
  const lock=[[read],[click,{...read,save:'title'},click],Array(40).fill(click),[{type:{css:'#a',value:'typed words'}}]];
  for(const compiled of lock)assert.deepEqual(accepted({instruction:'Do it',compiled},{save:'title'}),[],JSON.stringify(compiled).slice(0,80));
  // A read that names no variable, on a step without one, would keep its value nowhere.
  assert.throws(()=>accepted({instruction:'Do it',compiled:[read]}),/save destination/);
  assert.throws(()=>accepted({instruction:'Do it',compiled:Array(41).fill(click)}),/1 to 40 actions/);
  assert.throws(()=>accepted({instruction:'Do it',compiled:[{nope:1}]}),/supported browser action/);
  // With ai.action the list has to do what that action says, as before.
  assert.throws(()=>accepted({instruction:'Do it',action:'assert',compiled:[click]}),/runtime action/);
  assert.throws(()=>accepted({instruction:'Do it',mode:'compile-on-run',compiled:[click]}),/compile-on-run/);
});

test('stepLines gives back the sentences of importAIEditorLines',()=>{
  const lines=[
    {lineId:'a',text:'Open the basket'},
    {lineId:'b',text:'If the basket is empty:',executionMode:'runtime'},
    {lineId:'c',text:'Add a mug',depth:1,guidance:['Use the first one']},
    {lineId:'d',text:'Repeat 2 times:',depth:1},
    {lineId:'e',text:'Press Next',depth:2,executionMode:'compiled'},
    {lineId:'f',text:'Check the total',executionMode:'compile-on-run'},
  ].map(line=>({...line,transaction:'Main'}));
  const {yaml}=importAIEditorLines(lines);
  const got=stepLines({files:{'a.yaml':yaml},entry:'a.yaml'});
  assert.deepEqual(got.map(line=>[line.id,line.text,line.depth,line.mode,line.directives]),
    lines.map(line=>[line.lineId,line.text,line.depth??0,line.executionMode,line.guidance]));
  assert.throws(()=>stepLines({files:{'a.yaml':yaml},entry:'a.yaml',scenario:'other'}),/no scenario other/);
});

// A shop on a local port.
async function shop(t){
  const server=createServer((request,response)=>{
    response.setHeader('content-type','text/html');
    if(request.url!=='/')return response.end(request.url==='/framed'?'<a href="#">All red ones</a><iframe src="/icons"></iframe>':'<h2>Icons</h2><button id="a"></button><button id="b"></button>');
    response.end('<title>Shop</title><h1>Welcome</h1><button id="go">Sign in</button><button id="b">Basket</button>'+
      '<label>Email <input id="email" type="text"></label><label>Password <input id="pw" type="password"></label>');
  }).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  const control=new AbortController();
  const browser=await launchBrowser('chromium',{},control.signal);
  t.after(async()=>{await browser.close();server.close();});
  return {base:'http://127.0.0.1:'+server.address().port,page:browser.page,execute:step=>browser.execute(step),signal:control.signal};
}
const actions=[[/log me in|Sign in/i,[{click:{role:'button',name:'Sign in'}}]],[/my items|Basket/,[{click:{role:'button',name:'Basket'}}]]];
/** Recorded answers by the words of the request. */
const reply=request=>{
  const typed=/Type (\S+) in Email/.exec(request);
  const found=typed?[null,[{type:{css:'#email',value:typed[1]}}]]:actions.find(([pattern])=>pattern.test(request));
  if(!found)throw Error('no reply');
  return {steps:[...found[1],{done:true,left:[]}]};
};
/** Asks for a picture of the page first, then answers. */
const looking=(user,seen)=>seen?reply(instruction(user)):{look:'screenshot'};
const run=(w,provider,lines,more={})=>compileLines({lines,page:w.page,execute:w.execute,signal:w.signal,provider,runtime:{allowed:false},
  secrets:[],references:[],flows:[],pages:{},onEvent:()=>{},...more});
/** The sentence of a request. Earlier steps may be listed before it. */
const instruction=text=>(JSON.parse(text).instruction??'').split('\n').at(-1);

test('a flow with parameters, nesting and each mode compiles to the rows of the local command',{timeout:60_000},async t=>{
  const w=await shop(t);
  const flows=[
    {name:'Login',parameters:{user:'string'},lines:[{lineId:'f1',text:'Type ${user} in Email'},{lineId:'f2',text:'Use Enter'}]},
    {name:'Enter',lines:[{lineId:'g1',text:'Log me in',mode:'compiled'},{lineId:'g2',text:'Show my items',mode:'compile-on-run'}]},
    {name:'Later',mode:'runtime',steps:[{id:'h1',ai:'Show my items'}]},
    {name:'Loop',lines:[{lineId:'l1',text:'Use Loop'}]},
  ];
  const provider=transport(async request=>answer(reply(instruction(request.user))),{model:'m'});
  await w.page.goto(w.base);
  const out=await run(w,provider,[{lineId:'s1',text:'Use Login with user=ann'},{lineId:'s2',text:'Use Loop'}],{flows});
  assert.equal(out.lines[0].status,'compiled',out.lines[0].error);
  assert.deepEqual([out.lines[1].status,out.lines[1].reason],['failed','flow_cycle']);
  const rows=out.lines[0].lock.steps;
  assert.deepEqual(rows.map(row=>row.provider),rows.map(()=>'transport/m'));

  const dir=await mkdtemp(join(tmpdir(),'compile-contract-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'flows'));
  await writeFile(join(dir,'flows','Login.yaml'),stringify({parameters:{user:'string'},steps:[{id:'f1',ai:'Type ${user} in Email'},{id:'f2',use:'Enter'}]}));
  await writeFile(join(dir,'flows','Enter.yaml'),stringify({steps:[{id:'g1',ai:{instruction:'Log me in',mode:'compiled'}},{id:'g2',ai:{instruction:'Show my items',mode:'compile-on-run'}}]}));
  await writeFile(join(dir,'a.yaml'),stringify({version:1,execution:[{scenario:'main',iterations:1}],
    scenarios:{main:{steps:[{go:w.base},{id:'s1',use:'Login',with:{user:'ann'}}]}}}));
  await compileJourney(join(dir,'a.yaml'),{signal:signal(),allowGenerated:true,trustTools:true,compileProvider:provider,providerId:provider.providerId});
  const local=parse(await readFile(join(dir,'a.lock.yaml'),'utf8')).scenarios.main.steps;
  const plain=list=>list.map(({provider,actions})=>({provider,actions}));
  assert.deepEqual(plain(rows),plain(local));
});

test('a flow of done steps gives its output to the next line',{timeout:60_000},async t=>{
  const w=await shop(t);
  const flows=[{name:'Read',outputs:['title'],steps:[{id:'r1',storeText:{css:'h1'},save:'title'}]}];
  const provider=transport(async request=>answer(reply(instruction(request.user))));
  await w.page.goto(w.base);
  const out=await run(w,provider,[{lineId:'s1',text:'Use Read'},{lineId:'s2',text:'Type ${title} in Email'}],{flows});
  assert.deepEqual(out.lines.map(line=>line.status),['compiled','compiled'],out.lines.map(line=>line.error).join());
  assert.equal(await w.page.inputValue('#email'),'Welcome');
});

test('a choice between buttons without a name is made only with a picture',{timeout:60_000},async t=>{
  const w=await shop(t);
  // Row 1 is a link with a word of the line: MiniPerf waits up to 10 seconds for such a control before it asks.
  const buttons=names=>w.page.setContent('<a href="#">All red ones</a>'+names.map((name,i)=>'<button id="b'+i+'">'+name+'</button>').join(''));
  const compile=async(names,more)=>{
    await buttons(names);
    const seen=[];
    const out=await run(w,transport(async({user,images})=>{
      seen.push([images?.length??0,JSON.parse(user).note,JSON.parse(user).look]);
      return answer({steps:[{click:{ref:images?.length?3:2}},{done:true,left:[]}]});
    },more),[{lineId:'s1',text:'Open the red one'}]);
    return [out.lines[0].steps,seen];
  };
  const [picked,asked]=await compile(['<i></i>','<i></i>']);
  assert.deepEqual(picked,[{click:{css:'#b1'}}]);
  assert.deepEqual(asked.map(([images])=>images),[0,1]);
  assert.match(asked[1][1],/without a name/);
  assert.equal(asked[1][2],undefined);
  // One of its kind is no choice, a name is one, and without vision there is nothing to show.
  for(const [names,more] of [[['<i></i>','Buy']],[['Red','Blue']],[['<i></i>','<i></i>'],{vision:false}]]){
    const [steps,seen]=await compile(names,more);
    assert.equal(steps.length,1);
    assert.equal(seen.length,1);
  }
  // A provider that breaks on the picture does not fail the line, and the picture is not forced again.
  await buttons(['<i></i>','<i></i>']);
  let calls=0;
  const out=await run(w,transport(async({images})=>{
    calls++;
    if(images?.length)throw Error('HTTP 500');
    return answer({steps:[{click:{ref:3}},{done:true,left:[]}]});
  }),[{lineId:'s1',text:'Open the red one'}]);
  assert.deepEqual([out.lines[0].steps,calls],[[{click:{css:'#b1'}}],3]);
  // The same in a frame.
  await w.page.goto(w.base+'/framed');
  const pictures=[];
  await run(w,transport(async({user,images})=>{
    pictures.push(images?.length??0);
    return answer({steps:[{click:{ref:JSON.parse(user).view.elements.findIndex(row=>row.includes('button'))+1}},{done:true,left:[]}]});
  }),[{lineId:'s1',text:'Open the red one'}]);
  assert.deepEqual(pictures.slice(0,2),[0,1]);
});

test('a project sends the same requests over HTTP and over a transport, and no picture with vision false',{timeout:60_000},async t=>{
  const w=await shop(t);
  const sent={http:[],transport:[]};
  const server=createServer(async(request,response)=>{
    let body='';for await(const chunk of request)body+=chunk;
    const {messages,response_format}=JSON.parse(body);
    const [system,user]=messages.map(message=>message.content);
    const parts=Array.isArray(user)?user:[{type:'text',text:user}];
    const text=parts.find(part=>part.type==='text').text;
    sent.http.push({system,user:text,schema:response_format?.json_schema?.schema,
      images:parts.filter(part=>part.type==='image_url').map(part=>part.image_url.url.split(',')[1])});
    response.setHeader('content-type','application/json');
    const said=looking(text,parts.length>1);
    response.end(JSON.stringify({choices:[{index:0,message:{role:'assistant',content:JSON.stringify(said)},finish_reason:'stop'}],
      usage:{prompt_tokens:3,completion_tokens:2,total_tokens:5}}));
  }).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  t.after(()=>server.close());
  const http=createJourneyProvider({provider:'local',model:'m',endpoint:'http://127.0.0.1:'+server.address().port,signal:signal()});
  const through=transport(async({system,user,images,schema})=>{
    sent.transport.push({system,user,schema,images:(images??[]).map(image=>image.base64)});
    return answer(looking(user,!!images));
  });
  const lines=[{lineId:'s1',text:'Log me in'},{lineId:'s2',text:'Show my items'}];
  // A browser of its own for each, so that the pointer and the focus of one run are not in the picture of the other.
  for(const provider of [http,through]){
    const own=await shop(t);
    await own.page.goto(own.base);
    const out=await run(own,provider,lines);
    assert.deepEqual(out.lines.map(line=>line.status),['compiled','compiled'],out.lines[0].error);
  }
  const stable=list=>JSON.stringify(list).replace(/"observationId\\?":\\?"[^"\\]+\\?"/g,'').replace(/\\"observationId\\":\\"[^"\\]+\\"/g,'');
  assert.ok(sent.transport.length>=1);
  assert.ok(sent.transport.some(request=>request.images.length),'a picture was sent');
  assert.equal(stable(sent.transport),stable(sent.http));

  const blind=[];
  const provider=transport(async request=>{blind.push(request);return answer(reply(instruction(request.user)));},{vision:false});
  assert.equal(provider.supportsVision,false);
  await w.page.goto(w.base);
  await run(w,provider,lines);
  assert.ok(blind.length&&blind.every(request=>!request.images&&!request.system.includes('"look":"screenshot"')));
});

test('a secret typed on the page is in no request',{timeout:60_000},async t=>{
  const w=await shop(t);
  const value='s3cret-value-7431',seen=[];
  const provider=transport(async request=>{
    seen.push(request);
    const text=instruction(request.user);
    if(/password/.test(text))return answer({steps:[{type:{css:'#pw',value:'${secret.PASS}'}},{done:true,left:[]}]});
    return answer(looking(request.user,!!request.images));
  });
  await w.page.goto(w.base);
  const out=await run(w,provider,[{lineId:'s1',text:'Type ${secret.PASS} into the password field'},{lineId:'s2',text:'Log me in'}],
    {secrets:[{name:'PASS',value}]});
  assert.equal(await w.page.inputValue('#pw'),value,out.lines[0].error);
  assert.ok(seen.some(request=>request.images?.length),'a picture was sent after the secret was typed');
  for(const request of seen)assert.ok(!JSON.stringify(request).includes(value));
});
