// tier: integration
// A request list becomes a steps file. What a step cannot do is named in `needs`, and the converted file runs.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {requestListToSteps} from '../dist/index.js';
import {readInProject} from '../dist/journey/request-list.js';
import {projectKind,isJourneyFile} from '../dist/journey/dispatch.js';
import {runJourney} from '../dist/journey/api.js';

const A='http://h.example:8080';
const list=(scenario,row={},extra={})=>({execution:[{executor:'miniperf',scenario:'s',...row}],scenarios:{s:{'default-address':A,...scenario}},...extra});
const convert=(scenario,row,extra,read)=>requestListToSteps(list(scenario,row,extra),read);
const first=result=>result.config.scenarios.s.steps[0];
const sent=result=>first(result).steps[0].request;
const needed=result=>result.needs.map(item=>item.field).sort();
const reading=files=>(path,max)=>files[path]===undefined?undefined:Buffer.from(files[path]).subarray(0,max);

test('a request becomes one request step with the same values, in its own transaction',()=>{
  const got=convert({requests:[{url:'/items',method:'post',label:'Add',headers:{'X-A':'1'},body:'raw text'}]});
  assert.deepEqual(got.needs,[]);
  assert.equal(got.config.version,1);
  assert.deepEqual(first(got),{transaction:'Add',steps:[{label:'Add',request:{url:A+'/items',method:'POST',headers:{'X-A':'1'},
    body:'raw text',followRedirects:true,cookies:false}}]});
  // A request without a label is named by its address, as in the list.
  assert.equal(first(convert({requests:['/plain']})).transaction,'/plain');
  assert.equal(first(convert({requests:[{url:'/x?id=${id}'}]})).steps[0].request.url,A+'/x?id=${id}');
});

test('form and multipart bodies, and files that the list names',()=>{
  const form=convert({requests:[{url:'/f',method:'POST',body:{a:'1',b:true}},{url:'/g',body:{q:'x'}}]});
  assert.deepEqual(form.needs,[]);
  assert.deepEqual(form.config.scenarios.s.steps[0].steps[0].request.form,{a:'1',b:true});
  assert.deepEqual(form.config.scenarios.s.steps[1].steps[0].request.query,{q:'x'});
  const read=reading({'note.txt':'hello','bin.dat':Buffer.from([0xff,0xfe,0x00])});
  const file=convert({requests:[{url:'/n',method:'PUT',bodyFile:'note.txt'}]},{},{},read);
  assert.deepEqual(file.needs,[]);
  assert.equal(sent(file).body,'hello');
  const upload=convert({requests:[{url:'/u',method:'POST',body:{title:'T'},uploadFiles:[{param:'f',path:'note.txt','mime-type':'text/plain'}]}]},{},{},read);
  assert.deepEqual(upload.needs,[]);
  assert.deepEqual(sent(upload).multipart,{title:'T',f:{filename:'note.txt',content:Buffer.from('hello').toString('base64'),encoding:'base64',type:'text/plain'}});
  // Without a reader, a missing file or a file that is not text, nothing is guessed.
  assert.deepEqual(needed(convert({requests:[{url:'/n',method:'PUT','body-file':'note.txt'}]})),['body-file']);
  assert.deepEqual(needed(convert({requests:[{url:'/n',method:'PUT','body-file':'bin.dat'}]},{},{},read)),['body-file']);
  assert.deepEqual(needed(convert({requests:[{url:'/n',method:'PUT','body-file':'none.txt'}]},{},{},read)),['body-file']);
  assert.deepEqual(needed(convert({requests:[{url:'/u',method:'PUT','upload-files':[{param:'f',path:'note.txt'}]}]},{},{},read)),['upload-files']);
});

test('scenario options: address, headers, timeout, think time, redirects, cookies',()=>{
  const got=convert({'default-address':A+'/base/',headers:{'Accept':'a','x-y':'1'},timeout:'2s','think-time':'1s','follow-redirects':false,'store-cookie':true,
    requests:[{url:'items',headers:{accept:'b'}},{url:'/b','think-time':0,timeout:'500ms','follow-redirects':true}]});
  assert.deepEqual(got.needs,[]);
  const [one,two]=got.config.scenarios.s.steps.map(step=>step.steps[0].request);
  assert.deepEqual(one,{url:A+'/base/items',headers:{'x-y':'1',accept:'b'},timeout:'2000ms',followRedirects:false,thinkTime:'1000ms'});
  assert.deepEqual(two,{url:A+'/b',headers:{Accept:'a','x-y':'1'},timeout:'500ms',followRedirects:true});
  assert.equal(convert({requests:['/a']},{},{}).config.scenarios.s.steps[0].steps[0].request.cookies,false);
  assert.deepEqual(needed(convert({'store-cache':true,requests:['/a']})),['store-cache']);
  assert.deepEqual(needed(convert({'http-defaults':'standard',requests:['/a']})),['http-defaults']);
  assert.deepEqual(needed(convert({'retrieve-resources':true,requests:['/a']})),['retrieve-resources']);
  assert.ok(needed(convert({requests:['/a'],'default-address':'ftp://x'})).includes('default-address'));
  assert.deepEqual(needed(convert({'default-address':undefined,requests:['/rel']})),['url']);
});

test('both key spellings are read',()=>{
  const kebab=requestListToSteps({settings:{'default-executor':'miniperf'},execution:[{scenario:'s',concurrency:2,'ramp-up':'1s','hold-for':'2s'}],
    scenarios:{s:{'default-address':A,'think-time':'1s','follow-redirects':false,'store-cookie':true,'data-sources':[],requests:['/a']}}});
  const camel=requestListToSteps({settings:{defaultExecutor:'miniperf'},execution:[{scenario:'s',concurrency:2,rampUp:'1s',holdFor:'2s'}],
    scenarios:{s:{defaultAddress:A,thinkTime:'1s',followRedirects:false,storeCookie:true,dataSources:[],requests:['/a']}}});
  assert.deepEqual(kebab.needs,[]);
  assert.deepEqual(camel,kebab);
  assert.throws(()=>requestListToSteps(list({thinkTime:'1s','think-time':'1s',requests:['/a']})),/not both/);
});

test('variables and data sources',()=>{
  const read=reading({'people.csv':'name;age\nada;1\nsam;2\n','dup.csv':'name,name\na,b\n','plain.csv':'id,city\n1,x\n'});
  const got=convert({variables:{k:'v',n:3,flag:true},'data-sources':[{path:'people.csv',loop:false}],requests:['/a?${name}']},{},{},read);
  assert.deepEqual(got.needs,[]);
  assert.deepEqual(got.config.variables,{k:'v',n:'3',flag:'True',name:'${data.data2.name}',age:'${data.data2.age}'});
  assert.deepEqual(got.config.datasets,{data2:{file:'people.csv',allocation:'unique-per-iteration',exhaustion:'stop',delimiter:';'}});
  const loop=convert({'data-sources':['plain.csv'],requests:['/a']},{},{},read);
  assert.equal(loop.config.datasets.data2.exhaustion,'reuse');
  assert.equal(loop.config.datasets.data2.delimiter,undefined);
  assert.deepEqual(needed(convert({'data-sources':['dup.csv'],requests:['/a']},{},{},read)),['data-sources']);
  assert.deepEqual(needed(convert({'data-sources':['missing.csv'],requests:['/a']},{},{},read)),['path']);
  assert.deepEqual(needed(convert({'data-sources':['/etc/passwd'],requests:['/a']},{},{},read)),['path']);
  assert.deepEqual(needed(convert({'data-sources':[{path:'plain.csv','variable-names':'a,b'}],requests:['/a']},{},{},read)),['variable-names']);
  assert.deepEqual(needed(convert({'data-sources':[{path:'plain.csv','random-order':true}],requests:['/a']},{},{},read)),['random-order']);
  assert.deepEqual(needed(convert({variables:{a:{b:1}},requests:['/a']})),['variables']);
});

test('assert: status, body, headers, regular expression, not, whole',()=>{
  const got=convert({requests:[{url:'/a',assert:[
    {subject:'http-code',contains:200},
    'ok',
    {subject:'headers',contains:'Content-Type: text',regexp:false},
    {contains:['x','y'],not:true},
    {contains:'a.c',whole:true,regexp:false},
  ]}]});
  assert.deepEqual(got.needs,[]);
  assert.deepEqual(sent(got).assert,[
    {subject:'http-code',matches:['200']},
    {matches:['ok']},
    {subject:'headers',contains:['Content-Type: text']},
    {not:true,matches:['x','y']},
    {matches:['^(?:a\\.c)$']},
  ]);
  // The one check that replaces the verdict of the status is an expected status.
  assert.equal(sent(convert({requests:[{url:'/a',assert:[{subject:'http-code',contains:'^404$','assume-success':true}]}]})).status,404);
  assert.deepEqual(needed(convert({requests:[{url:'/a',assert:[{contains:'x','assume-success':true}]}]})),['assume-success']);
  assert.deepEqual(needed(convert({requests:[{url:'/a',assert:[{subject:'url',contains:'x'}]}]})),['subject']);
  assert.deepEqual(needed(convert({requests:[{url:'/a',assert:[{contains:'('}]}]})),['assert']);
});

test('assert-jsonpath and assert-xpath',()=>{
  const got=convert({requests:[{url:'/a','assert-jsonpath':[{jsonpath:'$.id','expected-value':17,validate:true},{jsonpath:'$.name',regexp:false,'expected-value':'a.b'}]}]});
  assert.deepEqual(got.needs,[]);
  assert.deepEqual(sent(got)['assert-jsonpath'],[{jsonpath:'$.id',validate:true,'expected-value':17},{jsonpath:'$.name','expected-value':'a.b'}]);
  assert.deepEqual(needed(convert({requests:[{url:'/a','assert-jsonpath':[{jsonpath:'$.a','expected-value':'a.*'}]}]})),['expected-value']);
  assert.deepEqual(needed(convert({requests:[{url:'/a','assert-jsonpath':[{jsonpath:'$.a',invert:true}]}]})),['invert']);
  assert.deepEqual(needed(convert({requests:[{url:'/a','assert-xpath':[{xpath:'//a'}]}]})),['assert-xpath']);
});

test('extraction keeps the JMeter defaults',()=>{
  const got=convert({requests:[{url:'/a',
    'extract-jsonpath':{id:'$.id',n:{jsonpath:'$.n',default:'0','match-no':1}},
    'extract-regexp':{r:'id=(\\d+)',s:{regexp:'x(.)',template:'$1$',subject:'response-headers','match-no':2,default:'-'}},
    'extract-xpath':{x:'//a/text()'},
    'extract-css-jquery':{c:{expression:'a.b',attribute:'href'}}}]});
  assert.deepEqual(got.needs,[]);
  assert.deepEqual(sent(got)['extract-jsonpath'],{id:{jsonpath:'$.id',default:'NOT_FOUND'},n:{jsonpath:'$.n',default:'0'}});
  assert.deepEqual(sent(got)['extract-regexp'],{r:{regexp:'id=(\\d+)'},s:{regexp:'x(.)',template:'$1$',subject:'headers','match-no':2,default:'-'}});
  assert.deepEqual(sent(got)['extract-xpath'],{x:{xpath:'//a/text()'}});
  assert.deepEqual(sent(got)['extract-css-jquery'],{c:{expression:'a.b',attribute:'href'}});
  for(const [key,value] of Object.entries({
    'extract-boundary':{b:{left:'a',right:'b'}},
    'extract-jsonpath':{j:{jsonpath:'$.a',concat:true}},
    'extract-regexp':{r:{regexp:'a',scope:'all'}},
  }))assert.equal(convert({requests:[{url:'/a',[key]:value}]}).needs.length>0,true,key);
  assert.deepEqual(needed(convert({requests:[{url:'/a','extract-jsonpath':{j:{jsonpath:'$.a','match-no':2}}}]})),['match-no']);
  assert.deepEqual(needed(convert({requests:[{url:'/a','extract-regexp':{r:{regexp:'a(.)',subject:'body-unescaped'}}}]})),['subject']);
  assert.deepEqual(needed(convert({requests:[{url:'/a','extract-jsonpath':{j:'$.a['}}]})),['extract-jsonpath']);
});

test('controls: transaction, if, loop, include-scenario',()=>{
  const got=requestListToSteps({execution:[{executor:'miniperf',scenario:'s'}],scenarios:{
    s:{'default-address':A,headers:{H:'1'},requests:[
      {transaction:'Pay',do:['/a',{if:'${ok} == "1"',then:['/b'],else:['/c']}]},
      {loop:2,do:['/d']},
      {loop:'${n}',do:['/e']},
      {'include-scenario':'t'},
    ]},
    t:{'default-address':'http://other.example',headers:{G:'2'},requests:['/in']},
  }});
  assert.deepEqual(got.needs,[]);
  const [pay,loop,ref,include]=got.config.scenarios.s.steps;
  assert.equal(pay.transaction,'Pay');
  assert.deepEqual(pay.steps[1].if,{actual:'"${ok}"',equals:'"1"'});
  assert.equal(pay.steps[1].then[0].transaction,'/b');
  assert.equal(pay.steps[1].else[0].transaction,'/c');
  assert.equal(loop.repeat,2);
  assert.equal(ref.repeat,'${n}');
  // The included scenario has its own address. The headers of the chosen scenario apply, as in JMeter.
  assert.deepEqual(include.steps[0].request,{url:'http://other.example/in',headers:{H:'1'},followRedirects:true,cookies:false});
  const refused={
    'set-variables':{'set-variables':{a:'1'}},
    while:{while:'${x} < 3',do:['/a']},
    foreach:{foreach:'x in list',do:['/a']},
    once:{once:['/a']},
    action:{action:'stop'},
    'include-scenario':{'include-scenario':'missing'},
    loop:{loop:'forever',do:['/a']},
    if:{if:'${n} == 1',then:['/a']},
  };
  for(const [field,item] of Object.entries(refused))assert.deepEqual(needed(convert({requests:[item]})),[field],field);
  assert.deepEqual(needed(convert({requests:[{if:'${a} < "b"',then:['/a']}]})),['if']);
  assert.deepEqual(needed(convert({requests:[{if:'"${a}" == "b" && "${c}" == "d"',then:['/a']}]})),['if']);
  assert.deepEqual(needed(convert({requests:[{transaction:'T','include-timers':true,do:['/a']}]})),['include-timers']);
  const loops=requestListToSteps({execution:[{executor:'miniperf',scenario:'s'}],scenarios:{s:{'default-address':A,requests:[{'include-scenario':'s'}]}}});
  assert.deepEqual(loops.needs.map(item=>item.field),['include-scenario']);
});

test('a condition compares texts, as JMeter does after it put the values in',()=>{
  const converted=value=>{const got=convert({requests:[{if:value,then:['/a']}]});assert.deepEqual(got.needs,[],value);return got.config.scenarios.s.steps[0].if;};
  assert.deepEqual(converted('"${a}" == "b"'),{actual:'"${a}"',equals:'"b"'});
  assert.deepEqual(converted("'${a}' != 'b c'"),{actual:'"${a}"',notEquals:'"b c"'});
  assert.deepEqual(converted('"17" == "${id}"'),{actual:'"17"',equals:'"${id}"'});
  assert.deepEqual(converted('"id-${id}" === "id-17"'),{actual:'"id-${id}"',equals:'"id-17"'});
  assert.deepEqual(converted('${ok}'),{actual:'"${ok}"',equals:'"true"'});
});

test('the load: users, ramp, hold, iterations, throughput',()=>{
  const got=convert({requests:['/a','/b']},{concurrency:4,iterations:3,'ramp-up':'2s','hold-for':'10s',throughput:{local:10}});
  assert.deepEqual(got.needs,[]);
  assert.deepEqual(got.config.execution,[{scenario:'s',executor:'http',onFailure:'next-transaction',concurrency:4,iterations:3,rampUp:'2s',holdFor:'10s',arrivalRate:5}]);
  assert.equal(convert({requests:['/a']},{concurrency:{local:2}}).config.execution[0].concurrency,2);
  // With a ramp and no hold or iterations, JMeter loops until the ramp is over.
  assert.deepEqual(convert({requests:['/a']},{'ramp-up':'5s'}).config.execution[0],
    {scenario:'s',executor:'http',onFailure:'next-transaction',rampUp:'5s',duration:'5s'});
  // A rate of requests is only a rate of passes when every pass sends the same number of requests.
  assert.deepEqual(needed(convert({requests:['/a',{if:'${x} == "1"',then:['/b']}]},{throughput:4})),['throughput']);
  assert.deepEqual(needed(convert({requests:['/a']},{steps:2})),['steps']);
  assert.deepEqual(needed(convert({requests:['/a']},{delay:'2s'})),['delay']);
  assert.deepEqual(needed(convert({requests:['/a']},{concurrency:0})),['concurrency']);
  assert.deepEqual(needed(convert({requests:['/a']},{'hold-for':'soon'})),['ramp-up']);
  // An inline scenario and a second row with the same scenario.
  const two=requestListToSteps({execution:[{executor:'miniperf',scenario:{'default-address':A,requests:['/i']}},{executor:'miniperf',scenario:'s',concurrency:3}],
    scenarios:{s:{'default-address':A,requests:['/a']}}});
  assert.deepEqual(two.needs,[]);
  assert.deepEqual(two.config.execution.map(row=>row.scenario),['execution-1','s']);
  assert.deepEqual(Object.keys(two.config.scenarios),['execution-1','s']);
});

test('criteria of the list stay, other reporters are named',()=>{
  const got=convert({requests:['/a']},{},{reporting:['final-stats',{module:'passfail',criteria:['fail > 0%']}]});
  assert.deepEqual(got.needs,[]);
  assert.deepEqual(got.config.reporting,[{module:'passfail',criteria:['fail > 0%']}]);
  assert.deepEqual(needed(convert({requests:['/a']},{},{reporting:[{module:'junit-xml'}]})),['reporting']);
});

test('what only JMeter can run is named, with its place, and the list is not converted',()=>{
  const cases={
    jsr223:{requests:[{url:'/a',jsr223:[{'script-text':'x'}]}]},
    '${__function()}':{requests:[{url:'/a?t=${__time()}'}]},
    protocol:{protocol:'grpc',requests:[{url:'/a'}]},
    properties:{properties:{a:'1'},requests:['/a']},
    modifications:{modifications:{disable:['x']},requests:['/a']},
    'think-time':{requests:[{url:'/a','think-time':'soon'}]},
    keepalive:{requests:[{url:'/a',keepalive:false}]},
    'content-encoding':{requests:[{url:'/a','content-encoding':'iso-8859-1'}]},
    unknown:{requests:[{url:'/a',unknown:1}]},
  };
  for(const [field,scenario] of Object.entries(cases)){
    const got=convert(scenario);
    assert.equal(got.config,undefined,field);
    assert.ok(got.needs.some(item=>item.field===field),field+' '+JSON.stringify(got.needs));
  }
  const place=convert({requests:['/ok',{url:'/a',jsr223:[{'script-text':'x'}]}]});
  assert.deepEqual(place.needs,[{path:'scenarios.s.requests.1.jsr223',field:'jsr223'}]);
  for(const extra of [{modules:{jmeter:{path:'x'}}},{services:[{module:'monitoring'}]},{settings:{env:{A:'1'}}},{provisioning:'cloud'},{'scenarios-extra':1}])
    assert.ok(convert({requests:['/a']},{},extra).needs.length,JSON.stringify(extra));
  assert.deepEqual(needed(requestListToSteps({execution:[{executor:'jmeter',scenario:'s'}],scenarios:{s:{'default-address':A,requests:['/a']}}})),['executor']);
  assert.deepEqual(needed(requestListToSteps({execution:[{executor:'miniperf',scenario:'s','scenario-id':'x'}],scenarios:{s:{requests:['/a'],'default-address':A}}})),['scenario-id']);
  assert.deepEqual(needed(requestListToSteps({version:1,scenarios:{s:{steps:[]}}})),['version']);
  assert.deepEqual(needed(requestListToSteps('text')),['scenarios']);
});

test('only the executor miniperf chooses the steps engine',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'request-list-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const body=executor=>stringify({...(executor?{execution:[{executor,scenario:'s'}]}:{execution:[{scenario:'s'}]}),scenarios:{s:{requests:['http://127.0.0.1:1/a']}}});
  const make=async(name,text)=>{const file=join(dir,name);await writeFile(file,text);return file;};
  const plain=await make('plain.yaml',body());
  const miniperf=await make('miniperf.yaml',body('miniperf'));
  const jmeter=await make('jmeter.yaml',body('jmeter'));
  const fallback=await make('fallback.yaml',stringify({settings:{'default-executor':'miniperf'},execution:[{scenario:'s'}],scenarios:{s:{requests:['http://127.0.0.1:1/a']}}}));
  for(const file of [plain,jmeter])assert.deepEqual([isJourneyFile(file),projectKind(await import('node:fs').then(fs=>fs.readFileSync(file,'utf8')))],[false,'workload'],file);
  for(const file of [miniperf,fallback])assert.deepEqual([isJourneyFile(file),projectKind(await import('node:fs').then(fs=>fs.readFileSync(file,'utf8')))],[true,'journey'],file);
});

// The converted file runs. The expected counts are what JMeter does with the same list.
async function serve(t,answer){
  const hits=[];
  const server=createServer((req,res)=>{
    let body='';
    req.on('data',chunk=>body+=chunk);
    req.on('end',()=>{
      hits.push({method:req.method,url:req.url,body,cookie:req.headers.cookie??'',type:req.headers['content-type']??''});
      const {status=200,headers={},text='{"id":17,"name":"ada"}'}=answer(req.url,hits.length)??{};
      res.writeHead(status,{'content-type':'application/json',...headers}).end(text);
    });
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {hits,origin:'http://127.0.0.1:'+server.address().port};
}
async function execute(t,build,{answer=()=>({}),files={},extra={}}={}){
  const dir=await mkdtemp(join(tmpdir(),'request-list-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=await serve(t,answer);
  for(const [name,text] of Object.entries(files))await writeFile(join(dir,name),text);
  const file=join(dir,'list.yaml');
  await writeFile(file,stringify({...build(server.origin),...extra}));
  const samples=[];
  const got={...server,dir,file,samples};
  try {got.report=await runJourney(file,{directory:join(dir,'out'),signal:t.signal,frozen:Object.keys(files).length===0,sample:sample=>samples.push(sample)});got.code=0;}
  catch(error){got.error=error;got.code=error.exitCode??1;}
  return got;
}
const labels=got=>got.samples.filter(sample=>sample.sampleKind==='request'||sample.sampleKind==='transaction').map(sample=>sample.label);

test('run: requests, labels, extraction, checks and the verdict of a failed status',async t=>{
  const got=await execute(t,origin=>list({'default-address':origin,'store-cookie':true,requests:[
    {url:'/login',label:'Login','extract-jsonpath':{id:'$.id',missing:'$.nothing'}},
    {url:'/who?id=${id}&m=${missing}',label:'Who',assert:[{contains:'ada'}],'assert-jsonpath':[{jsonpath:'$.id','expected-value':17,validate:true}]},
    {url:'/boom',label:'Boom'},
    {url:'/after',label:'After'},
    {transaction:'Pay',do:[{url:'/pay',method:'POST',body:{a:'1',b:'x'}},{url:'/raw',method:'POST',body:'hello',headers:{'Content-Type':'text/plain'}}]},
  ]},{concurrency:2,iterations:3}),{answer:url=>url==='/boom'?{status:500,text:'bad'}:url==='/login'?{headers:{'set-cookie':'sid=1'},text:'{"id":17}'}:{}});
  assert.equal(got.code,0,got.error?.message);
  const count=url=>got.hits.filter(hit=>hit.url===url).length;
  assert.deepEqual([count('/login'),count('/who?id=17&m=NOT_FOUND'),count('/boom'),count('/after'),count('/pay'),count('/raw')],[6,6,6,6,6,6]);
  // The user goes on after the failed status, and only that sample fails.
  const failed=got.samples.filter(sample=>sample.outcome!=='passed'&&sample.outcome!=='skipped');
  assert.deepEqual([...new Set(failed.map(sample=>sample.label))],['Boom']);
  assert.deepEqual([...new Set(labels(got))].sort(),['Boom','After','Login','Pay','Who','/pay','/raw'].sort());
  // A form body is sent as a form, a raw body as written, and the cookie of the login comes back.
  assert.equal(got.hits.find(hit=>hit.url==='/pay').body,'a=1&b=x');
  assert.match(got.hits.find(hit=>hit.url==='/pay').type,/x-www-form-urlencoded/);
  assert.equal(got.hits.find(hit=>hit.url==='/raw').body,'hello');
  assert.ok(got.hits.filter(hit=>hit.url==='/after').every(hit=>hit.cookie==='sid=1'));
  assert.equal(got.hits.filter(hit=>hit.url==='/login').filter(hit=>hit.cookie==='').length>=2,true);
});

test('run: a failed check fails its request and the list goes on',async t=>{
  const got=await execute(t,origin=>list({'default-address':origin,requests:[
    {url:'/a',label:'Wrong text',assert:[{contains:'absent'}]},
    {url:'/b',label:'Missing','assert-jsonpath':[{jsonpath:'$.nothing',validate:true}]},
    {url:'/c',label:'Fine'},
  ]},{iterations:2}));
  assert.equal(got.hits.filter(hit=>hit.url==='/c').length,2);
  const failed=[...new Set(got.samples.filter(sample=>sample.outcome!=='passed'&&sample.outcome!=='skipped').map(sample=>sample.label))].sort();
  assert.deepEqual(failed,['Missing','Wrong text']);
});

test('run: data, loop, if and include',async t=>{
  const got=await execute(t,origin=>{const built=list({'default-address':origin,'data-sources':[{path:'people.csv',loop:false}],requests:[
    {url:'/who/${name}',label:'Who'},
    {if:'"${name}" == "ada"',then:['/ada'],else:['/other']},
    {loop:2,do:['/twice']},
    {'include-scenario':'inner'},
  ]},{concurrency:2,iterations:2},{});built.scenarios.inner={requests:['/inner']};return built;},{files:{'people.csv':'name\nada\nsam\nlee\n'}});
  assert.equal(got.code,0,got.error?.message);
  const urls=got.hits.map(hit=>hit.url).sort();
  assert.deepEqual([...new Set(got.samples.filter(sample=>sample.sampleKind==='transaction').map(sample=>sample.label))].sort(),['/ada','/inner','/other','/twice','Who']);
  // Three rows are three passes. The data ends the users, as JMeter ends a thread whose file has ended.
  assert.deepEqual(urls.filter(url=>url.startsWith('/who')),['/who/ada','/who/lee','/who/sam']);
  assert.equal(urls.filter(url=>url==='/ada').length,1);
  assert.equal(urls.filter(url=>url==='/other').length,2);
  assert.equal(urls.filter(url=>url==='/twice').length,6);
  assert.equal(urls.filter(url=>url==='/inner').length,3);
});

test('run: a condition that breaks is a failed sample of the scenario',async t=>{
  const got=await execute(t,origin=>list({'default-address':origin,requests:['/a',{if:'"${nothing}" == "x"',then:['/b']}]},{iterations:1},{}));
  assert.deepEqual(got.samples.filter(sample=>sample.sampleKind==='transaction').map(sample=>[sample.label,sample.outcome]),[['/a','passed'],['s','failed_error_code']]);
});

test('the file of the guide converts and has the load, the data and the criteria it shows',()=>{
  const folder='examples/engines/load-lab';
  const got=requestListToSteps(parse(readFileSync(folder+'/miniperf-list.yaml','utf8')),readInProject(folder));
  assert.deepEqual(got.needs,[]);
  assert.deepEqual(got.config.execution,[{scenario:'books',executor:'http',onFailure:'next-transaction',concurrency:2,iterations:2}]);
  assert.deepEqual(got.config.datasets,{data1:{file:'items.csv',allocation:'unique-per-iteration',exhaustion:'stop'}});
  assert.deepEqual(got.config.reporting,[{module:'passfail',criteria:['fail > 0%']}]);
  assert.equal(got.config.scenarios.books.steps[1].steps[0].request.status,404);
});
