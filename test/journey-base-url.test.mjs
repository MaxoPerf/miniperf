// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {parseProject} from '../dist/journey/project.js';
import {projectBaseURL,withBaseURL} from '../dist/journey/yaml-keys.js';
import {compileJourney,runJourney} from '../dist/journey/api.js';
import {expandNativeApi} from '../dist/journey/api-native-flows.js';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {apiNativeGroups} from '../dist/journey/api-native-groups.js';
import {approveApiCorrelation} from '../dist/journey/api-correlation-lock.js';
import {discoverApiCorrelation} from '../dist/journey/api-correlation.js';

const journey=(steps,more={},row={})=>stringify({version:1,...more,scenarios:{shop:{steps}},execution:[{scenario:'shop',executor:'http',...row}]});
const read=(text,load,file=join(tmpdir(),'shop.yaml'))=>parseProject(text,file,undefined,undefined,undefined,false,load);
const stepsOf=(steps,more)=>read(journey(steps,more)).plans[0].steps;

test('baseURL is scheme, host and port',()=>{
  for(const [value,expected] of [['http://localhost:3000','http://localhost:3000'],['https://example.test/','https://example.test'],
    ['${tunnel.app}','${tunnel.app}'],['http://${config.host}:81','http://${config.host}:81']])assert.equal(projectBaseURL(value),expected);
  for(const value of ['http://localhost:3000/api','https://example.test?x=1','${config.origin}/api/v1x://'])
    assert.throws(()=>projectBaseURL(value),/baseURL must/);
  assert.throws(()=>stepsOf([{request:'/a'}],{baseURL:'http://localhost:3000/api'}),
    {message:'baseURL must not have a path. Put it in the steps.'});
  for(const value of ['ftp://example.test','localhost:3000',7,'http://user@example.test'])
    assert.throws(()=>projectBaseURL(value),/baseURL must be an http or https address/);
});

// integration feature: projectKeys/baseURL
test('baseURL goes in front of addresses that start with one slash',()=>{
  const base={baseURL:'https://shop.test'};
  const addressed=(step,more=base)=>stepsOf([step],more)[0];
  assert.deepEqual(addressed({request:'/a?x=1'}).request,{url:'https://shop.test/a?x=1'});
  assert.deepEqual(addressed({request:'http://other.test/a'}).request,{url:'http://other.test/a'});
  assert.deepEqual(addressed({request:'//other.test/a'}).request,{url:'//other.test/a'});
  assert.deepEqual(addressed({request:'${config.path}'},{...base,config:{path:'/a'}}).request,'${config.path}');
  assert.equal(addressed({websocket:{url:'/ws',receive:{}}}).websocket.url,'wss://shop.test/ws');
  assert.equal(addressed({go:'/cart'}).go,'https://shop.test/cart');
  assert.equal(addressed({go:{url:'/cart'}}).go.url,'https://shop.test/cart');
  assert.equal(addressed({go:'/cart'},{...base,browser:{baseURL:'https://ui.test'}}).go,'/cart');
  assert.equal(addressed({go:'/cart'},{baseURL:'${tunnel.app}'}).go,'${tunnel.app}/cart');
  const nested=addressed({transaction:'T',steps:[{if:'${x} == 1',then:[{request:'/then'}],else:[{request:'/else'}]}]});
  assert.equal(nested.steps[0].then[0].request.url,'https://shop.test/then');
  assert.equal(nested.steps[0].else[0].request.url,'https://shop.test/else');
  assert.throws(()=>addressed({websocket:{url:'/ws'}},{baseURL:'${tunnel.app}'}),
    {message:'baseURL is a reference, so it cannot serve the websocket address /ws. Write the full address.'});
  assert.equal(stepsOf([{request:'/a'}])[0].request.url,'/a','without baseURL nothing changes');
});

test('baseURL goes in front of the refresh read of a wait or a loop',()=>{
  const items=[{waitFor:'Ready?',refresh:{url:'/status'}},{waitFor:{ai:'Ready?',refresh:{url:'/status'}}},
    {until:'Done?',refresh:{url:'/status'},do:[]},{while:'More?',refresh:{url:'http://other.test/s'},do:[]}];
  const [a,b,c,d]=withBaseURL(items,'http://shop.test');
  assert.equal(a.refresh.url,'http://shop.test/status');
  assert.equal(b.waitFor.refresh.url,'http://shop.test/status');
  assert.equal(c.refresh.url,'http://shop.test/status');
  assert.equal(d,items[3]);
  const [step]=stepsOf([{waitFor:'Is the order ready?',refresh:{url:'/status'},maxAttempts:2,timeout:'5s'}],{baseURL:'http://shop.test'});
  assert.equal(step.waitFor.refresh.url,'http://shop.test/status');
});

test('a written request address that cannot be sent is a problem of the file, with its position',()=>{
  const problems=(step,more={})=>read(journey([step],more)).problems;
  const base={baseURL:'http://shop.test'};
  for(const [step,more] of [[{request:'GET /x'},base],[{request:{url:'GET /x'}},base],[{request:'orders/7'},base],
    [{request:'/x'}],[{request:{url:'//other.test/a'}},base],[{request:'ftp://shop.test/a'}],[{request:'http://user:pw@shop.test/a'}]]){
    const [problem,...rest]=problems(step,more);
    assert.equal(rest.length,0);
    assert.equal(problem?.code,'invalid_request',JSON.stringify(step));
    assert.match(problem.message,/^Invalid HTTP request at url: /);
    assert.ok(problem.line>1&&problem.column>1);
    assert.ok(!problem.message.includes('pw@'),problem.message);
  }
  assert.match(problems({request:'get /x'},base)[0].message,/request: \{url: \/path, method: GET\}/);
  for(const step of [{request:'/x'},{request:'http://other.test/a'},{request:'HTTPS://other.test'},{request:'${config.path}'},
    {request:{url:'${config.origin}/a'}},{request:'orders/${id}'}])assert.deepEqual(problems(step,base),[],JSON.stringify(step));
});

test('an unusable request address stops check, plan, compile and run before any traffic',async t=>{
  const {dir,seen,base}=await shop(t),file=join(dir,'bad.yaml');
  await writeFile(file,journey([{request:{url:'/orders',method:'POST'}},{request:'GET /x'}],{baseURL:base}));
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  for(const command of ['check','plan','compile','run']){
    const {status,output}=await new Promise(done=>{
      const child=spawn(process.execPath,[cli,command,file],{cwd:dir,timeout:30000});
      let output='';
      child.stdout.on('data',chunk=>{output+=chunk;});
      child.stderr.on('data',chunk=>{output+=chunk;});
      child.on('close',status=>done({status,output}));
    });
    assert.notEqual(status,0,command+'\n'+output);
    assert.match(output,/bad\.yaml:\d+:\d+[\s\S]*request/,command);
  }
  assert.deepEqual(seen,[]);
});

test('a referenced address that starts with one slash gets the base when it is sent',async t=>{
  const {dir,seen,base}=await shop(t),file=join(dir,'shop.yaml');
  await writeFile(file,journey([{request:'${config.path}'},{request:{url:'${config.path}'}},{request:'${config.whole}'}],
    {baseURL:'${config.origin}',config:{origin:base+'/',path:'/orders',whole:base+'/absolute'}}));
  const result=await runJourney(file,{directory:join(dir,'out'),signal:t.signal});
  assert.equal(result.failed,0,JSON.stringify(result));
  assert.deepEqual(seen,['GET /orders','GET /orders','GET /absolute']);
});

test('compiled steps get the base in place and keep their identity',()=>{
  const inner={go:'/login'},outer={transaction:'Open /login',steps:[inner]},items=[outer];
  withBaseURL(items,'http://shop.test',undefined,true);
  assert.equal(items[0],outer);
  assert.equal(outer.steps[0].go,'http://shop.test/login');
});

test('short forms equal long forms',()=>{
  const short=[{request:'/a'},{label:'Get order',request:{url:'/o',assertJsonpath:{'$.state':'confirmed','$.n':2}}}];
  const long=[{request:{url:'http://shop.test/a'}},{label:'Get order',request:{url:'http://shop.test/o',
    assertJsonpath:[{jsonpath:'$.state','expected-value':'confirmed'},{jsonpath:'$.n','expected-value':2}]}}];
  assert.deepEqual(stepsOf(short,{baseURL:'http://shop.test'}),stepsOf(long));
  const mapping=read(journey([{request:{url:'http://shop.test/o',assertJsonpath:{jsonpath:'$.a'}}}]));
  assert.match(mapping.problems[0].message,/assert-jsonpath|assertJsonpath|request/,'a mapping without paths is not a short form');
});

async function shop(t,files={}){
  const dir=await mkdtemp(join(tmpdir(),'base url '));
  const seen=[];
  const server=createServer((req,res)=>{seen.push(req.method+' '+req.url);
    if(req.url==='/cart'){res.setHeader('content-type','text/html');return res.end('<body>confirmed</body>');}
    res.setHeader('content-type','application/json');res.end('{"state":"confirmed","id":"r-'+seen.length+'"}');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  for(const [name,text] of Object.entries(files)){await mkdir(join(dir,name,'..'),{recursive:true});await writeFile(join(dir,name),text);}
  return {dir,seen,base:'http://127.0.0.1:'+server.address().port};
}

test('a flow and a project send the same requests in short and long form',async t=>{
  const flow=url=>stringify({steps:[{request:url}]});
  const w=await shop(t);
  await mkdir(join(w.dir,'flows'));
  async function run(name,steps,more,target){
    await writeFile(join(w.dir,'flows/ping.yaml'),flow(target));
    const file=join(w.dir,name+'.yaml');
    await writeFile(file,journey(steps,more));
    w.seen.length=0;
    await runJourney(file,{directory:join(w.dir,name),signal:t.signal});
    return [...w.seen];
  }
  const short=await run('short',[{use:'ping'},{request:'/a'}],{baseURL:w.base},'/flow');
  const long=await run('long',[{use:'ping'},{request:{url:w.base+'/a'}}],{},{url:w.base+'/flow'});
  assert.deepEqual(short,['GET /flow','GET /a']);
  assert.deepEqual(long,short);
});

test('a reference in request gives an address or a whole request',async t=>{
  const w=await shop(t),file=join(w.dir,'shop.yaml');
  await writeFile(file,journey([{request:'${config.page}'},{request:'${config.order}'}],
    {config:{page:w.base+'/a',order:{url:w.base+'/o',method:'POST'}}}));
  await runJourney(file,{directory:join(w.dir,'out'),signal:t.signal});
  assert.deepEqual(w.seen,['GET /a','POST /o']);
});

test('the readers of --executor and portable exports take the short forms',async t=>{
  const w=await shop(t,{'flows/ping.yaml':stringify({steps:[{request:{url:'/flow',status:200}}]})});
  const ok=url=>({request:{url,status:200}});
  const short=journey([ok('/a'),ok('/b')],{baseURL:w.base});
  const long=journey([ok(w.base+'/a'),ok(w.base+'/b')]);
  const plan=text=>apiNativePlan(expandNativeApi(text,w.dir).yaml);
  assert.deepEqual(plan(short),plan(long));
  assert.deepEqual(apiNativePlan(short),apiNativePlan(long));
  assert.ok(!expandNativeApi(short,w.dir).yaml.includes('baseURL'));
  assert.deepEqual(plan(journey([{use:'ping'}],{baseURL:w.base})).steps,plan(journey([ok(w.base+'/flow')])).steps);
  // A string request is read like its mapping: native exports ask both for an explicit status.
  for(const step of [{request:'/a'},{request:{url:'/a'}}])
    assert.throws(()=>plan(journey([step],{baseURL:w.base})),{message:/steps\[0\]\.request\.status must be an explicit integer/});
  const two=(more,steps)=>stringify({version:1,...more,scenarios:{a:{steps},b:{steps}},
    execution:[{scenario:'a',executor:'http'},{scenario:'b',executor:'http'}]});
  const groups=text=>apiNativeGroups(text,group=>expandNativeApi(group,w.dir).yaml).map(group=>group.plan.steps);
  assert.deepEqual(groups(two({baseURL:w.base},[{use:'ping'},ok('/a')])),groups(two({},[ok(w.base+'/flow'),ok(w.base+'/a')])));
});

test('correlation approve keeps a project that uses baseURL',()=>{
  const source=`version: 1
baseURL: https://store.example.test
execution:
  - {executor: http, scenario: books, concurrency: 1, iterations: 2}
scenarios:
  books:
    steps:
      - request: {url: /order, status: 201, method: POST}
      - id: read
        request: {url: /read, status: 200}
`;
  const recordings=['r-111','r-222'].map(id=>[
    {id:'step-1',url:'https://store.example.test/order',status:201,body:JSON.stringify({order:{id}})},
    {id:'read',url:'https://store.example.test/read?orderId='+id,status:200,body:'{}'},
  ]);
  const review=discoverApiCorrelation(source,recordings);
  const approved=approveApiCorrelation(source,recordings,review.digest,review.candidates.map(item=>item.id));
  const project=parse(approved.yaml);
  assert.equal(project.baseURL,'https://store.example.test');
  assert.equal(project.scenarios.books.steps[1].request.url,'/read');
  assert.ok(project.scenarios.books.steps[1].request.query.orderId);
});

test('load replaces users and duration of the one execution row',()=>{
  const row=(more,load)=>read(journey([{request:'http://shop.test/'}],{},more),load).plans[0];
  const timed=row({iterations:1,rampUp:'2s',concurrency:3},{durationMs:10000});
  assert.deepEqual([timed.pacing.iterations,timed.pacing.durationMs,timed.pacing.rampMs,timed.concurrency],[null,10000,2000,3]);
  const users=row({iterations:1,rampUp:'2s'},{users:7});
  assert.deepEqual([users.pacing.iterations,users.pacing.rampMs,users.concurrency],[1,2000,7]);
  const held=row({rampUp:'2s','hold-for':'1m'},{users:2,durationMs:5000});
  assert.deepEqual([held.pacing.durationMs,held.concurrency],[5000,2]);
  assert.throws(()=>row({rampUp:'20s'},{durationMs:5000}),{message:'--duration must not be shorter than the ramp-up of 20s.'});
  const two=stringify({version:1,scenarios:{a:{steps:[{request:'http://shop.test/'}]},b:{steps:[{request:'http://shop.test/'}]}},
    execution:[{scenario:'a'},{scenario:'b'}]});
  assert.throws(()=>read(two,{users:2}),/need one execution row/);
  assert.equal(parseProject(two,join(tmpdir(),'shop.yaml'),'b',undefined,undefined,false,{users:2}).plans[0].concurrency,2);
  assert.throws(()=>read(journey([{request:'http://shop.test/'}],{},{driver:'k6',iterations:1}),{users:2}),/built-in engine/);
});

test('a refresh to another origin than the base is refused',()=>{
  const wait=url=>[{request:'/a'},{waitFor:{ai:'Is the order ready?',refresh:{url},maxAttempts:2,timeout:'5s'}}];
  stepsOf(wait('http://shop.test/b'),{baseURL:'http://shop.test'});
  assert.throws(()=>stepsOf(wait('http://other.test/b'),{baseURL:'http://shop.test'}),/origin/);
});

const chrome={skip:!process.env.MINIPERF_TEST_CHROME,timeout:120000};
async function browserProject(t,steps,more){
  const w=await shop(t);
  const file=join(w.dir,'shop.yaml');
  const browser={executablePath:process.env.MINIPERF_TEST_CHROME};
  await writeFile(file,stringify({version:1,browser,...more(w.base),scenarios:{shop:{steps}},execution:[{scenario:'shop',iterations:1}]}));
  return {...w,file};
}

test('go resolves a referenced base in a real browser',chrome,async t=>{
  const w=await browserProject(t,[{go:'/cart'}],base=>({baseURL:'${config.origin}',config:{origin:base}}));
  await runJourney(w.file,{directory:join(w.dir,'out'),signal:t.signal,trustTools:true});
  assert.ok(w.seen.includes('GET /cart'),w.seen.join());
});

test('compile --live follows go with a path',chrome,async t=>{
  const w=await browserProject(t,[{go:'/cart'},{ai:'Check that the element with css body shows confirmed'}],base=>({baseURL:base}));
  await compileJourney(w.file,{signal:t.signal,live:true,trustTools:true,allowGenerated:true,provider:{compile:async()=>[{assertText:{css:'body',expected:'confirmed'}},{done:true}]}});
  assert.ok(w.seen.includes('GET /cart'),w.seen.join());
});

test('an English step opens a path of baseURL, compiled with and without a page',chrome,async t=>{
  const provider={compile:async()=>[{go:'/cart'}]};
  const offline=await browserProject(t,[{ai:'Open /cart'}],base=>({baseURL:base}));
  await compileJourney(offline.file,{signal:t.signal,provider});
  assert.deepEqual(offline.seen,[]);
  await runJourney(offline.file,{directory:join(offline.dir,'out'),signal:t.signal,trustTools:true,frozen:true});
  assert.ok(offline.seen.includes('GET /cart'),offline.seen.join());
  const live=await browserProject(t,[{go:'/'},{ai:'Open /cart'}],base=>({baseURL:base}));
  await compileJourney(live.file,{signal:t.signal,live:true,trustTools:true,allowGenerated:true,provider:{compile:async()=>[{go:'/cart'},{done:true}]}});
  assert.ok(live.seen.includes('GET /cart'),live.seen.join());
  for(const go of ['//other.example/cart','/elsewhere','/cart?token=1'])
    await assert.rejects(compileJourney((await browserProject(t,[{ai:'Open /cart'}],base=>({baseURL:base}))).file,{signal:t.signal,provider:{compile:async()=>[{go}]}}),/invalid or unsafe/,go);
});
