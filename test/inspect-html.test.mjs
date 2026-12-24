// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parse} from 'parse5';
import {renderReport} from '../dist/inspect-html.js';
import {ResultAggregator} from '../dist/results.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const chrome=process.env.MINIPERF_TEST_CHROME;

// ---- reading a page ----
const all=(node,match,found=[])=>{if(match(node))found.push(node);for(const child of node.childNodes??[])all(child,match,found);return found;};
const tags=(node,name)=>all(node,item=>item.tagName===name);
const attr=(node,name)=>node.attrs?.find(item=>item.name===name)?.value;
const content=node=>node.nodeName==='#text'?node.value:node.tagName==='br'?'\n':node.tagName==='style'?'':(node.childNodes??[]).map(content).join('');
function read(html){
  const document=parse(html);
  const sections=tags(document,'section');
  const section=name=>sections.find(item=>content(tags(item,'h2')[0])===name);
  const rows=name=>{const found=section(name)??tags(document,'details')[0];return tags(tags(found,'tbody')[0]??{childNodes:[]},'tr')
    .map(row=>row.childNodes.map(content));};
  const header=tags(document,'header')[0];
  const [word,reason]=tags(header,'p').map(content);
  const facts=Object.fromEntries(tags(header,'div').map(div=>[content(tags(div,'dt')[0]),content(tags(div,'dd')[0])]));
  return {document,word,reason,facts,section,rows,h1:content(tags(header,'h1')[0]),
    title:content(tags(document,'title')[0]),headings:sections.map(item=>content(tags(item,'h2')[0])),
    say:name=>content(section(name)),paths:name=>tags(document,'path').filter(path=>attr(path,'class')===name).map(path=>attr(path,'d'))};
}

// ---- making a run ----
const at=1_700_000_000_000;
function samples(list){
  const aggregate=new ResultAggregator();
  for(const item of list){
    const {second=0,...rest}=item;
    aggregate.add({timestampMs:at+second*1000,scenarioId:'shop',executor:'journey',label:'Get order',sampleKind:'transaction',
      outcome:'passed',elapsedMs:100,...rest});
  }
  return aggregate;
}
const rule=(text,status,actual,unit,position={rule:1})=>({rule:text,position,status,actual,unit});
const criteria=[rule('p95 of Get order > 500ms','ok',0.121,'s'),rule('fail > 1%','failed',2.4,'%',{rule:2}),
  rule('p95 of Checkout > 1s','ok',1.5,'s',{rule:3})];
const summaryOf=(extra={})=>({schemaVersion:'1.0.0',project:'shop',target:'http://localhost:3000',users:10,
  startedAt:'2026-12-22T10:00:00.123Z',durationMs:30000,criteria,failures:[],...extra});
const verdicts={
  completed:{status:'completed',exit_code:0,reason:'completed'},
  stop:{status:'completed',exit_code:0,reason:'criterion_stop',criterion:{rule:1,execution:2}},
  failed:{status:'failed',exit_code:3,reason:'criterion_failed',criterion:{rule:2}},
  error:{status:'failed',exit_code:1,reason:'run_error'},
  interrupt:{status:'interrupted',exit_code:1,reason:'interrupt'},
  termination:{status:'interrupted',exit_code:null,reason:'termination',signal:'SIGTERM'},
  unavailable:{status:'unavailable'},
};
const render=(verdict,summary,list=[{}],folder='3f2a')=>renderReport({folder,aggregate:samples(list),verdict,...(summary&&{summary})});
const step=(extra)=>({step:'Get order',path:'scenarios.shop.steps[0]',file:'shop.yaml',line:12,scenario:'shop',
  action:'GET http://localhost:3000/orders/7',elapsedMs:40,reason:'JSON value differs',count:1,...extra});

test('text from a user or a server is only ever text, and the page may load nothing',()=>{
  const hostile='<img src=x onerror=alert(1)><a href="http://evil.test">"\'&</a></title></style><script>alert(1)</script>';
  const rtl='\u05e9\u05dc\u05d5\u05dd \u202eoverride';
  const html=render(verdicts.error,summaryOf({project:hostile,target:hostile,criteria:[rule(hostile,'failed',1,'count')],
    failures:[step({step:hostile,file:hostile,action:hostile,reason:hostile,subject:hostile,expected:hostile})]}),
    [{label:hostile},{label:rtl,second:1}]);
  const page=read(html);
  for(const name of ['script','img','a','link','iframe','object','embed','form','base'])assert.equal(tags(page.document,name).length,0,name);
  assert.equal(tags(page.document,'style').length,1);
  assert.equal(all(page.document,node=>node.attrs?.some(item=>/^(on|href|src)/.test(item.name))).length,0);
  assert.equal(attr(tags(page.document,'meta').find(meta=>attr(meta,'http-equiv')),'content'),"default-src 'none'; style-src 'unsafe-inline'");
  assert.equal(page.h1,hostile);
  assert.equal(page.facts.Target,hostile);
  assert.equal(page.rows('Failed steps')[0][0],hostile);
  assert.ok(page.rows('Requests and steps').some(row=>row[0]===hostile));
  // A direction override does not reach the page, and every name is isolated.
  assert.ok(!html.includes('\u202e'));
  const names=tags(page.section('Requests and steps'),'tbody').flatMap(body=>tags(body,'bdi')).map(content);
  assert.ok(names.some(name=>name.startsWith('\u05e9\u05dc\u05d5\u05dd')));
});

test('the headline answers for every verdict, with and without a saved summary',()=>{
  const head=(verdict,summary)=>{const page=read(render(verdict,summary));return [page.word,page.reason];};
  const ok=(n)=>Array.from({length:n},(_,i)=>rule('r'+i,'ok',1,'count',{rule:i+1}));
  const passed=(list,failures=[])=>head(verdicts.completed,summaryOf({criteria:list,failures}))[1];
  assert.equal(passed(ok(3)),'All 3 criteria are ok');
  assert.equal(passed(ok(1)),'The criterion is ok');
  assert.equal(passed([...ok(2),rule('x','no data',null,'s')]),'2 of 3 criteria are ok, 1 had no data');
  assert.equal(passed([...ok(2),rule('x','notice',1,'s')]),'2 of 3 criteria are ok, 1 notice');
  assert.equal(passed([...ok(1),rule('x','no data',null,'s'),rule('y','notice',1,'s')],[step({count:12})]),
    '1 of 3 criteria is ok, 1 had no data, 1 notice, 12 steps failed within the limit');
  assert.equal(passed(ok(1),[step({})]),'The criterion is ok, 1 step failed within the limit');
  assert.equal(passed([]),'No failure criteria');

  // The row is found by position, never by its place in the list.
  const positions=[rule('p95 of Cart > 1s','ok',0.1,'s',{rule:1,execution:1}),rule('p95 of Login > 1s','failed',2,'s',{rule:1,execution:2})];
  assert.deepEqual(head(verdicts.stop,summaryOf({criteria:positions})),['Passed','Stopped early by: p95 of Login > 1s']);
  assert.deepEqual(head(verdicts.failed,summaryOf()),['Failed','1 of 3 criteria failed']);
  assert.deepEqual(head(verdicts.failed,summaryOf({criteria:[rule('x','failed',1,'s')]})),['Failed','The criterion failed']);
  assert.deepEqual(head(verdicts.error,summaryOf({failures:[step({count:1})]})),['Failed','1 step failed']);
  assert.deepEqual(head(verdicts.error,summaryOf({failures:[step({count:1}),step({count:1})]})),['Failed','2 steps failed']);
  assert.deepEqual(head(verdicts.error,summaryOf({failures:undefined})),['Failed','The run ended with an error']);
  for(const verdict of [verdicts.interrupt,verdicts.termination])
    assert.deepEqual(head(verdict,summaryOf()),['Stopped','Stopped before the run finished']);
  assert.deepEqual(head(verdicts.unavailable,summaryOf()),['Result unknown','This folder has no saved verdict']);

  assert.deepEqual(head(verdicts.completed),['Passed','Failure criteria were not saved for this run']);
  assert.deepEqual(head(verdicts.stop),['Passed','Stopped early by criterion 1']);
  assert.deepEqual(head(verdicts.failed),['Failed','Criterion 2 failed']);
  for(const verdict of Object.values(verdicts)){
    const html=render(verdict);
    assert.ok(!html.includes('No failure criteria')&&!html.includes('had no failure criteria'));
    const page=read(html);
    assert.match(page.say('Failure criteria'),/Failure criteria were not saved for this run\./);
    assert.match(page.say('Failed steps'),/Failed steps were not saved for this run\./);
  }
});

test('order, facts, title and the criteria table',()=>{
  const page=read(render(verdicts.failed,summaryOf({criteria:[...criteria,rule('avg of Cart > 1s','no data',null,'s',{rule:4}),
    {...rule('cpu > 90','ok',null,'count',{rule:5}),monitor:true},rule('hits < 5','not checked',3,'count',{rule:6}),
    rule('p50 > 1ms','notice',0.002,'s',{rule:7})]}),[{},{outcome:'failed_error_code',error:{code:'503',message:'no'}}]));
  assert.equal(page.title,'Failed - shop');
  assert.equal(page.h1,'shop');
  assert.deepEqual(page.headings,['Failure criteria','Failed steps','Requests and steps','Over time']);
  assert.deepEqual(page.facts,{Target:'http://localhost:3000',Started:'2026-12-22 10:00:00 UTC',Duration:'30 s',Users:'10',
    Transactions:'2',Failed:'1 (50%)'});
  assert.deepEqual(page.rows('Failure criteria'),[
    ['FAILED','fail > 1%','2.4 %'],['ok','p95 of Get order > 500ms','121 ms'],['ok','p95 of Checkout > 1s','1.5 s'],
    ['no data','avg of Cart > 1s','no data'],['ok','cpu > 90','—'],['not checked','hits < 5','—'],['notice','p50 > 1ms','2 ms']]);
  const bare=read(render(verdicts.completed,undefined,[{}],'results-1'));
  assert.equal(bare.h1,'results-1');
  assert.deepEqual([bare.facts.Target,bare.facts.Started,bare.facts.Duration,bare.facts.Users],['—','—','—','—']);
  assert.match(read(render(verdicts.completed,summaryOf({criteria:[]}))).say('Failure criteria'),/This run had no failure criteria\./);
});

test('failed steps say what happened and why',()=>{
  const long='x'.repeat(121);
  const page=read(render(verdicts.error,summaryOf({failures:[
    step({status:200,subject:'$.state',expected:'confirmed',count:11}),
    step({step:'Checkout',action:'POST http://localhost:3000/checkout',status:503,subject:'status',reason:'unexpected status',expected:'201'}),
    step({step:'Home',action:'GET http://localhost:3000/',reason:'connection refused',line:undefined}),
    step({step:'Secret',status:200,subject:'$.password'}),
    step({step:'Long',subject:'$.a',expected:long}),
  ]})));
  const rows=page.rows('Failed steps');
  assert.deepEqual(rows[0],['Get order','shop.yaml:12','GET http://localhost:3000/orders/7 returned 200\nJSON value differs at $.state, expected "confirmed"','11']);
  assert.equal(rows[1][2],'POST http://localhost:3000/checkout returned 503\nexpected 201');
  assert.deepEqual(rows[2].slice(1,3),['shop.yaml','GET http://localhost:3000/\nconnection refused']);
  assert.equal(rows[3][2],'GET http://localhost:3000/orders/7 returned 200\nJSON value differs at $.password');
  const details=tags(page.section('Failed steps'),'details');
  assert.equal(details.length,1);
  assert.match(content(details[0]),new RegExp(long));
  assert.match(read(render(verdicts.completed,summaryOf())).say('Failed steps'),/No failed steps\./);
});

test('a run without a list of failed steps shows its error codes',()=>{
  const list=[{},{outcome:'failed_error_code',error:{code:'503',message:'a'}},{second:1,outcome:'failed_error_code',error:{code:'503',message:'b'}},
    {outcome:'failed_error_code',error:{code:'404',message:'c'}}];
  const workload=read(render(verdicts.error,summaryOf({failures:undefined}),list));
  assert.deepEqual(workload.headings[1],'Errors');
  assert.deepEqual(workload.rows('Errors'),[['503','2'],['404','1']]);
  assert.match(read(render(verdicts.completed,summaryOf({failures:undefined}))).say('Errors'),/No errors\./);
  const bare=read(render(verdicts.completed,undefined,list));
  assert.deepEqual(bare.rows('Failed steps'),[['503','2'],['404','1']]);
});

test('rows are named as in the terminal and cover what the terminal covers',()=>{
  const list=[
    {scenarioRef:'shop',label:'shop',stepLabel:'Login',sampleKind:'step'},
    {scenarioRef:'shop',label:'Checkout',stepLabel:'Pay',sampleKind:'step'},
    {scenarioRef:'shop',label:'Refund',stepLabel:'Pay',sampleKind:'step'},
    {label:'COMBINED'},{label:'Checkout'},
  ];
  const rows=read(render(verdicts.completed,summaryOf(),list)).rows('Requests and steps');
  assert.deepEqual(rows.map(row=>row.slice(0,2)),[['Checkout','transaction'],['Checkout › Pay','step'],['Login','step'],['Refund › Pay','step']]);

  // Ramp-up is left out of every tier. The chart covers the whole run, in transactions only.
  const aggregate=samples([0,1,2,3].flatMap(second=>[{second},
    ...[1,2,3].map(()=>({second,sampleKind:'request',label:'Get order',elapsedMs:10}))]));
  aggregate.rampDurationMs=2000;
  const page=read(renderReport({folder:'x',aggregate,verdict:verdicts.completed}));
  assert.deepEqual(page.rows('Requests and steps').map(row=>row.slice(1,3)),[['transaction','2'],['request','6']]);
  assert.equal(page.facts.Transactions,'2');
  assert.deepEqual(page.rows('Over time'),[['0:00','100','1'],['0:01','100','1'],['0:02','100','1'],['0:03','100','1']]);

  const many=Array.from({length:503},(_,i)=>({label:'row '+String(i).padStart(3,'0')}));
  const big=read(render(verdicts.completed,summaryOf(),many));
  assert.equal(big.rows('Requests and steps').length,500);
  assert.match(big.say('Requests and steps'),/3 more rows are not shown\./);
  const none=read(render(verdicts.completed,summaryOf(),[]));
  assert.match(none.say('Requests and steps'),/No samples were recorded\./);
  assert.match(none.say('Over time'),/Too short for a chart\./);
});

test('the chart keeps gaps visible and draws neither a drop nor a peak for a short last bucket',()=>{
  const chart=list=>read(render(verdicts.completed,summaryOf(),list));
  const two=chart([{},{second:1}]);
  assert.match(two.say('Over time'),/Too short for a chart\./);
  assert.equal(two.paths('p95').length+tags(two.document,'table').filter(table=>content(table).includes('per second')).length,0);
  assert.equal(chart([{},{second:2}]).rows('Over time').length,3);

  // Every second bucket is empty: each full one is its own mark.
  const gaps=chart([0,2,4].map(second=>({second})));
  assert.deepEqual(gaps.paths('p95'),['M0.00 0.00 h0','M50.00 0.00 h0','M100.00 0.00 h0']);
  assert.equal(gaps.paths('rate').length,1);
  assert.deepEqual(gaps.rows('Over time').slice(0,2),[['0:00','100','1'],['0:01','—','0']]);

  // Fewer than one transaction a second is not 0, and a steady run has no rush at its end.
  const slow=chart(Array.from({length:40},(_,i)=>({second:i*180}))).rows('Over time').map(row=>Number(row[2]));
  assert.ok(slow.filter(Boolean).length===40&&Math.max(...slow)<0.02,slow.join());
  const steady=chart(Array.from({length:50},(_,i)=>({second:i*2}))).rows('Over time');
  assert.ok(steady.every(row=>Number(row[2])>=0.49&&Number(row[2])<0.7),JSON.stringify(steady.slice(-3)));
  const minute=chart(Array.from({length:40},(_,i)=>({second:i*15})));
  assert.match(minute.document&&JSON.stringify(minute.rows('Over time')),/"0\.1"/);

  // 62 seconds: buckets of 2 s, the second left over counts for the last one.
  const long=chart(Array.from({length:62},(_,second)=>({second})).concat([{second:62}]));
  const rows=long.rows('Over time');
  assert.equal(rows.length,31);
  assert.deepEqual(rows.at(-1),['1:00','100','1']);
  assert.ok(rows.every(row=>row[2]==='1'));
  assert.equal(long.paths('p95').length,1);
  assert.match(content(long.section('Over time')),/0:00.*1:02/s);
});

// ---- the command ----
const run=(cwd,args,env={})=>new Promise(done=>{
  const environment={...process.env,...env};delete environment.CI;
  const child=spawn(process.execPath,[cli,...args],{cwd,env:environment,timeout:60000});
  let stdout='',stderr='';
  child.stdout.on('data',chunk=>{stdout+=chunk;});
  child.stderr.on('data',chunk=>{stderr+=chunk;});
  child.on('close',status=>done({status,stdout,stderr}));
});
/** A folder with a space in its name, one saved run in `results`. */
async function folder(t){
  const root=await mkdtemp(join(tmpdir(),'miniperf html '));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const results=join(root,'results');
  await mkdir(results);
  await writeFile(join(results,'maxoperf-kpis.ldjson'),JSON.stringify({schema_version:1,source_kind:'kpi',timestamp:1000,scenario_id:'cart',
    scenario_ref:'checkout',executor:'jmeter',label:'checkout',sample_kind:'transaction',step_label:'',outcome:'all',count:1,sum_rt_ms:10,
    sumsq_rt_ms:100,min_rt_ms:10,max_rt_ms:10,rt_hist:{10:1}})+'\n');
  await writeFile(join(results,'maxoperf-errors.ldjson'),'');
  return {root,results};
}

test('--html creates a new file, replaces one only with --force and leaves no partial file',async t=>{
  const {root,results}=await folder(t);
  const first=await run(root,['inspect',results,'--html','report.html']);
  assert.equal(first.status,0,first.stderr);
  assert.equal(first.stdout,'Report: report.html\n');
  assert.equal(first.stderr,'');
  assert.equal(read(await readFile(join(root,'report.html'),'utf8')).word,'Result unknown');

  await writeFile(join(root,'report.html'),'mine');
  const again=await run(root,['inspect',results,'--html','report.html']);
  assert.equal(again.status,1);
  assert.match(again.stderr,/report\.html exists\. Use --force to replace it\./);
  assert.equal(await readFile(join(root,'report.html'),'utf8'),'mine');
  const forced=await run(root,['inspect',results,'--html=report.html','--force']);
  assert.equal(forced.status,0,forced.stderr);
  assert.match(await readFile(join(root,'report.html'),'utf8'),/^<!doctype html>/);

  const missing=await run(root,['inspect',results,'--html','no/such/report.html']);
  assert.equal(missing.status,1);
  assert.match(missing.stderr,/the folder does not exist/);
  await writeFile(join(results,'maxoperf-kpis.ldjson'),'{bad}\n');
  const damaged=await run(root,['inspect',results,'--html','damaged.html']);
  assert.equal(damaged.status,1);
  assert.match(damaged.stderr,/Invalid kpi JSON/);
  assert.deepEqual((await readdir(root)).sort(),['report.html','results']);

  const both=await run(root,['inspect',results,'--compare','--html','x.html']);
  assert.equal(both.status,2,both.stderr);
  assert.match(both.stderr,/Use --compare or --html, not both\./);
  const lone=await run(root,['inspect',results,'--force']);
  assert.equal(lone.status,1);
  assert.match(lone.stderr,/--force needs --html/);
});

test('a summary file that cannot be read counts as none, and says so',async t=>{
  const {root,results}=await folder(t);
  await writeFile(join(results,'run-summary.json'),'{"schemaVersion":"1.0.0"}');
  const done=await run(root,['inspect',results,'--html','report.html']);
  assert.equal(done.status,0,done.stderr);
  assert.match(done.stdout+done.stderr,/The run summary could not be read\./);
  assert.match(read(await readFile(join(root,'report.html'),'utf8')).say('Failure criteria'),/were not saved for this run/);
});

test('a real run gives authored names, its causes and a printed command that works',{timeout:120000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'miniperf html run '));
  const server=createServer((req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/broken')res.statusCode=503;
    res.end(JSON.stringify({state:'SERVERSTATE-314',password:'PW-SERVER-42'}));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const gone=createServer();
  await new Promise(done=>gone.listen(0,'127.0.0.1',done));
  const refused='http://127.0.0.1:'+gone.address().port+'/';
  await new Promise(done=>gone.close(done));
  const get=(label,url,extra={})=>({label,request:{url,...extra}});
  const scenarios={
    value:{steps:[get('Get order',base+'/o',{'assert-jsonpath':[{jsonpath:'$.state','expected-value':'confirmed'}]})]},
    status:{steps:[get('Checkout',base+'/broken',{assert:[{contains:['201'],subject:'http-code'}]})]},
    refused:{steps:[get('Home',refused)]},
    sensitive:{steps:[get('Password',base+'/o',{'assert-jsonpath':[{jsonpath:'$.password','expected-value':'GUESS-77'}]})]},
  };
  await writeFile(join(root,'shop.yaml'),JSON.stringify({scenarios,
    execution:Object.keys(scenarios).map(scenario=>({scenario,iterations:1}))}));
  const printed=[];
  for(let i=0;i<2;i++){
    const done=await run(root,['run','shop.yaml']);
    const line=/^Report: (miniperf inspect .+ --html report-\w+\.html)\r?$/m.exec(done.stdout);
    assert.ok(line,done.stdout+done.stderr);
    printed.push(line[1]);
  }
  const files=[];
  for(const command of printed){
    const done=spawnSync('sh',['-c',`miniperf() { '${process.execPath}' '${cli}' "$@"; }; ${command}`],{cwd:root,encoding:'utf8',timeout:60000});
    assert.equal(done.status,0,done.stderr);
    files.push(command.split(' ').at(-1));
  }
  assert.notEqual(files[0],files[1]);
  const html=await readFile(join(root,files[1]),'utf8');
  const page=read(html);
  assert.equal(page.word,'Failed');
  const problems=Object.fromEntries(page.rows('Failed steps').map(row=>[row[0],row[2]]));
  assert.match(problems['Get order'],/returned 200\nJSON value differs at \$\.state, expected "confirmed"$/);
  assert.match(problems.Checkout,/returned 503\nexpected .*201/);
  assert.match(problems.Home,/\nconnection refused$/);
  assert.match(problems.Password,/at \$\.password$/);
  for(const hidden of ['SERVERSTATE-314','PW-SERVER-42','GUESS-77'])assert.ok(!html.includes(hidden),hidden);
  const names=page.rows('Requests and steps').map(row=>row[0]);
  assert.ok(names.includes('Get order'),names.join());
  assert.ok(!names.join().includes('COMBINED'));
});

// ---- in a browser ----
const luminance=hex=>{const [r,g,b]=hex.match(/\w\w/g).map(v=>parseInt(v,16)/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4);return 0.2126*r+0.7152*g+0.0722*b;};
const contrast=(a,b)=>{const [x,y]=[luminance(a),luminance(b)].sort((m,n)=>n-m);return (x+0.05)/(y+0.05);};

function states(){
  const long='Very-long-name-'.repeat(34),rtl='\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd (2)';
  const list=Array.from({length:31},(_,second)=>[{second,elapsedMs:60+second*3},{second,label:'Checkout',elapsedMs:200},
    {second,label:long,sampleKind:'step',stepLabel:rtl}]).flat();
  list.push({second:5,outcome:'failed_error_code',error:{code:'503',message:'no'}});
  const gaps=[0,2,4,6,8].map(second=>({second,elapsedMs:10+second}));
  const failures=[step({status:200,subject:'$.state',expected:'confirmed',count:11}),
    step({step:long,file:long+'.yaml',action:'GET http://localhost:3000/'+long,subject:'$.'+long,expected:long}),
    step({step:rtl,subject:'status',status:503,reason:'unexpected status',expected:'201'})];
  const named=[...criteria,rule(long+' > 1s','no data',null,'s',{rule:4})];
  return {
    passed:render(verdicts.completed,summaryOf({criteria:[criteria[0],criteria[2]]}),list),
    failed:render(verdicts.failed,summaryOf({failures}),list),
    stopped_early:render(verdicts.stop,summaryOf({criteria:[rule('p95 of Login > 1s','failed',2,'s',{rule:1,execution:2})]}),list),
    interrupted:render(verdicts.interrupt,summaryOf(),gaps),
    run_error:render(verdicts.error,summaryOf({failures}),list),
    unknown:render(verdicts.unavailable,undefined,list),
    no_criteria:render(verdicts.completed,summaryOf({criteria:[]}),gaps),
    no_data:render(verdicts.completed,summaryOf({criteria:[rule('p95 of Cart > 1s','no data',null,'s')]}),list),
    empty:render(verdicts.completed,summaryOf({criteria:[]}),[]),
    short:render(verdicts.completed,summaryOf(),[{},{second:1}]),
    workload:render(verdicts.failed,summaryOf({failures:undefined,target:undefined,users:undefined}),list),
    many:render(verdicts.failed,summaryOf({criteria:named}),Array.from({length:503},(_,i)=>({label:'row '+i}))),
    hostile:render(verdicts.error,summaryOf({project:long,target:'http://localhost/'+long,criteria:named,failures}),list),
  };
}

test('every state in a browser: no request, no page overflow, readable in light, dark and print',
  {timeout:130000,skip:!chrome&&'Set MINIPERF_TEST_CHROME'},async t=>{
  const {chromium}=await import('playwright-core');
  const root=await mkdtemp(join(tmpdir(),'miniperf-html-browser-'));
  const shots=process.env.MINIPERF_TEST_SHOTS&&resolve(process.env.MINIPERF_TEST_SHOTS);
  if(shots)await mkdir(shots,{recursive:true});
  const browser=await chromium.launch({executablePath:chrome});
  t.after(async()=>{await browser.close();await rm(root,{recursive:true,force:true});});
  const page=await browser.newPage();
  const requests=[],problems=[];
  page.on('request',request=>requests.push(request.url()));
  page.on('console',message=>problems.push(message.text()));
  for(const [name,html] of Object.entries(states())){
    const url=pathToFileURL(join(root,name+'.html')).href;
    await writeFile(join(root,name+'.html'),html);
    requests.length=0;
    await page.goto(url);
    for(const colorScheme of ['light','dark'])for(const width of [375,1280]){
      const where=name+' '+colorScheme+' '+width;
      await page.emulateMedia({media:'screen',colorScheme});
      await page.setViewportSize({width,height:800});
      const found=await page.evaluate(()=>{
        const root=document.documentElement,css=getComputedStyle(root);
        return {over:root.scrollWidth-root.clientWidth,
          headings:[...document.querySelectorAll('h1,h2,h3,h4')].map(node=>+node.tagName[1]),
          unmarked:[...document.querySelectorAll('th')].filter(th=>!th.scope).length,
          axis:[...document.querySelectorAll('.plot span')].map(node=>parseFloat(getComputedStyle(node).fontSize)),
          reason:document.querySelector('header p:nth-of-type(2)').getBoundingClientRect().bottom,
          tokens:Object.fromEntries(['ink','muted','paper','good','bad','warn','p95','rate'].map(key=>[key,css.getPropertyValue('--'+key).trim()]))};
      });
      assert.ok(found.over<=0,where+' scrolls sideways by '+found.over);
      assert.deepEqual(found.headings,[1,2,2,2,2],where);
      assert.equal(found.unmarked,0,where);
      assert.ok(found.axis.every(size=>size>=11),where);
      assert.ok(found.reason<800,where+' reason below the fold');
      const hex=value=>value.length===4?'#'+[...value.slice(1)].map(c=>c+c).join(''):value;
      for(const [key,value] of Object.entries(found.tokens))if(key!=='paper')
        assert.ok(contrast(hex(value),hex(found.tokens.paper))>=4.5,where+' '+key);
      if(shots)await page.screenshot({path:join(shots,name+'-'+colorScheme+'-'+width+'.png'),fullPage:true});
    }
    for(const colorScheme of ['light','dark']){
      await page.emulateMedia({media:'print',colorScheme});
      await page.setViewportSize({width:794,height:1100});
      const found=await page.evaluate(()=>({
        ink:getComputedStyle(document.body).color,paper:getComputedStyle(document.body).backgroundColor,
        wide:[...document.querySelectorAll('table')].filter(table=>table.getBoundingClientRect().right>document.documentElement.clientWidth+0.5).length,
        numbers:[...document.querySelectorAll('details table')].map(table=>table.checkVisibility({contentVisibilityAuto:true})&&table.getBoundingClientRect().height),
      }));
      assert.equal(found.ink,'rgb(20, 24, 29)',name);
      assert.equal(found.paper,'rgb(255, 255, 255)',name);
      assert.equal(found.wide,0,name+' print '+colorScheme+' cuts a table');
      assert.ok(found.numbers.every(height=>height>0),name+' numbers hidden on paper');
      if(shots)await page.screenshot({path:join(shots,name+'-print-'+colorScheme+'.png'),fullPage:true});
    }
    assert.deepEqual(requests,[url],name);
  }
  assert.deepEqual(problems,[]);
  // The keyboard reaches the scroll boxes and the numbers.
  await page.emulateMedia({media:'screen'});
  await page.goto(pathToFileURL(join(root,'failed.html')).href);
  const reached=new Set();
  for(let i=0;i<12;i++){
    await page.keyboard.press('Tab');
    reached.add(await page.evaluate(()=>document.activeElement.tagName+' '+(document.activeElement.getAttribute('aria-label')??'')));
  }
  for(const name of ['DIV Failure criteria','DIV Failed steps','DIV Requests and steps','SUMMARY '])assert.ok(reached.has(name),[...reached].join());
});
