// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';

const cli=resolve('dist/cli.js');
const header='timeStamp,label,responseCode,elapsed,bytes,Latency,Connect,allThreads,success,responseMessage\n';
const row=(second,label,code)=>`${1700000000000+second*1000},${label},${code},100,10,5,0,1,${code<400},done\n`;
const jtl=header+row(0,'read',200)+row(0,'cart',503)+row(1,'cart',200);

async function folder(t,files={}){
  const cwd=await mkdtemp(join(tmpdir(),'workload-keys-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  for(const [name,text] of Object.entries({'data.jtl':jtl,...files})){
    await mkdir(dirname(join(cwd,name)),{recursive:true});
    await writeFile(join(cwd,name),text);
  }
  const command=(...args)=>new Promise((done,fail)=>{
    const child=spawn(process.execPath,[cli,...args],{cwd,env:{...process.env,HOME:cwd},timeout:30000});
    let text='';
    for(const stream of [child.stdout,child.stderr])stream.on('data',data=>{text+=data;});
    child.on('error',fail).on('close',code=>done({code,text}));
  });
  let runs=0;
  /** One real run in its own artifacts directory. `totals` counts the saved samples per label. */
  const run=async(config,...args)=>{
    const out='out-'+runs++,started=Date.now();
    await writeFile(join(cwd,out+'.yml'),JSON.stringify({...config,settings:{'artifacts-dir':out,...config.settings}}));
    const result=await command('-n',out+'.yml',...args);
    const saved=await readFile(join(cwd,out,'maxoperf-kpis.ldjson'),'utf8').catch(()=>'');
    const rows=saved.split('\n').filter(Boolean).map(line=>JSON.parse(line));
    const totals={};
    for(const item of rows.filter(item=>item.label!=='COMBINED'&&item.outcome==='all'))totals[item.label]=(totals[item.label]??0)+item.count;
    return {...result,out,totals,ms:Date.now()-started,read:name=>readFile(join(cwd,name),'utf8'),files:()=>readdir(join(cwd,out)).catch(()=>[])};
  };
  return {cwd,run,command};
}
const replay=(settings={},scenario={})=>({executor:'external-results-loader',...settings,scenario:{...scenario}});

// feature: workloadKeys/settings workloadKeys/artifacts-dir workloadKeys/default-executor workloadKeys/modules workloadKeys/execution workloadKeys/scenario workloadKeys/scenarios workloadKeys/scenario-id workloadKeys/scenario-ref workloadKeys/services workloadKeys/run-at workloadKeys/reporting workloadKeys/criteria workloadKeys/data-source workloadKeys/data-file
test('every section of a workload file takes part in one run',async t=>{
  const {run}=await folder(t);
  const workload={
    settings:{'artifacts-dir':'chosen','default-executor':'external-results-loader',aggregator:'consolidator'},
    modules:{consolidator:{percentiles:[42]}},
    execution:[{scenario:'shop','scenario-id':'shop-7','scenario-ref':'nightly shop'}],
    scenarios:{shop:{'data-file':'data.jtl'}},
    services:[{module:'shellexec','run-at':'local',prepare:'echo here > here.txt'},{module:'shellexec','run-at':'cloud',prepare:'echo there > there.txt'}],
    reporting:['final-stats',{module:'passfail',criteria:['fail>0']},{module:'junit-xml',filename:'labels.xml'},{module:'junit-xml','data-source':'pass-fail',filename:'rules.xml'}],
  };
  const result=await run(workload);
  assert.equal(result.code,3,result.text);
  const saved=(await result.read('chosen/maxoperf-kpis.ldjson')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual([...new Set(saved.map(item=>[item.executor,item.scenario_id,item.scenario_ref].join()))],['external-results-loader,shop-7,nightly shop']);
  assert.match(result.text,/Percentile 42%: 0\.100s/);
  assert.equal(await result.read('here.txt'),'here\n');
  await assert.rejects(result.read('there.txt'),{code:'ENOENT'});
  assert.match(await result.read('labels.xml'),/<testcase[^>]*name="cart"/);
  assert.match(await result.read('rules.xml'),/<testcase[^>]*name="[^"]*fail&gt;0/);

  await Promise.all([
    [{settings:{}},1,/executor/],
    [{scenarios:{}},1,/shop/],
    [{execution:[],services:[]},1,/No 'execution' is configured/],
    [{reporting:[]},0,/COMPLETED/],
    [{reporting:[{module:'junit-xml','data-source':'nowhere'}]},1,/Unsupported JUnit data source: nowhere/],
  ].map(async([change,code,message])=>{
    const broken=await run({...workload,settings:{...workload.settings,'artifacts-dir':'without-'+Object.keys(change)+code},...change});
    assert.equal(broken.code,code,broken.text);
    assert.match(broken.text,message);
  }));
});

// feature: workloadKeys/shellexec workloadKeys/default-cwd workloadKeys/ignore-failure workloadKeys/prepare workloadKeys/startup workloadKeys/check workloadKeys/shutdown workloadKeys/post-process
test('shell commands run at their stage, in the folder of the module, and stop the run unless their failure is ignored',{skip:process.platform==='win32'},async t=>{
  const {run}=await folder(t,{'work/keep.txt':''});
  const note=stage=>`echo ${stage} >> order.txt`;
  const shell=(service,settings={'default-cwd':'work'},execution=[replay({'data-file':'data.jtl'})])=>
    run({modules:{shellexec:settings},execution,services:[{module:'shellexec',...service}]});
  // A check runs while the workload does, so this one takes a moment.
  const slow=[{executor:'external',cmdline:'sleep 3',iterations:1}];
  const stages=await shell({'post-process':note('post-process'),shutdown:note('shutdown'),check:note('check'),startup:note('startup'),prepare:note('prepare')},undefined,slow);
  assert.equal(stages.code,0,stages.text);
  assert.deepEqual([...new Set((await stages.read('work/order.txt')).trim().split('\n'))],['prepare','startup','check','shutdown','post-process']);
  const [ignored,failed,lost]=await Promise.all([
    shell({prepare:{command:'exit 7','ignore-failure':true}}),shell({prepare:{command:'exit 7','ignore-failure':false}}),
    shell({prepare:'true'},{'default-cwd':'absent'}),
  ]);
  assert.equal(ignored.code,0,ignored.text);
  assert.equal(ignored.totals.cart,2);
  assert.equal(failed.code,1,failed.text);
  assert.match(failed.text,/Shell prepare command exited 7/);
  assert.deepEqual(failed.totals,{});
  assert.equal(lost.code,1,lost.text);
});

// feature: workloadKeys/cli workloadKeys/linter workloadKeys/lint-and-exit workloadKeys/ignored-warnings workloadKeys/install-id workloadKeys/cli-aliases workloadKeys/included-configs
test('command line sections lint, select an alias and include files',async t=>{
  const {run}=await folder(t,{'more.yml':JSON.stringify({reporting:[{module:'passfail',criteria:['fail>0']}]})});
  const execution=[replay({'data-file':'data.jtl'})];
  const lint=(linter,extra)=>run({execution,cli:{linter},...extra});
  const typo={executions:[]},strict={reporting:[{module:'passfail',criteria:['fail>0']}]};
  const alias={execution,'cli-aliases':{strict}};
  const [runs,stopped,ignored,known,mistyped,plain,aliased,included,missing]=await Promise.all([
    lint({'lint-and-exit':false},typo),lint({'lint-and-exit':true},typo),
    lint({'lint-and-exit':true,'ignored-warnings':['possible-typo']},typo),
    lint({'lint-and-exit':true},{'install-id':'laptop-1'}),lint({'lint-and-exit':true},{'install-ids':'laptop-1'}),
    run(alias),run(alias,'-strict'),run({execution,'included-configs':['more.yml']}),run({execution,'included-configs':['absent.yml']}),
  ]);
  assert.equal(runs.totals.cart,2);
  assert.equal(stopped.code,1,stopped.text);
  assert.match(stopped.text,/possible-typo/);
  assert.deepEqual(stopped.totals,{});
  assert.equal(ignored.code,0,ignored.text);
  assert.doesNotMatch(ignored.text,/possible-typo/);
  assert.deepEqual(ignored.totals,{});
  assert.equal(known.code,0,known.text);
  assert.equal(mistyped.code,1);
  assert.match(mistyped.text,/Did you mean 'install-id'/);
  assert.deepEqual([plain.code,aliased.code,included.code,missing.code],[0,3,3,1]);
  assert.match(missing.text,/absent\.yml/);
});

// feature: workloadKeys/start-at
test('a start time holds the work back and a past one does not',async t=>{
  const {run}=await folder(t);
  // The setting has whole seconds in local time. The start of a run takes less than five seconds.
  const start=new Date(Math.ceil(Date.now()/1000+5)*1000),two=value=>String(value).padStart(2,'0');
  const clock=start.getFullYear()+'-'+two(start.getMonth()+1)+'-'+two(start.getDate())+' '+[start.getHours(),start.getMinutes(),start.getSeconds()].map(two).join(':');
  const at=async value=>{
    const result=await run({execution:[replay({'data-file':'data.jtl','start-at':value})]});
    return {...result,ended:Date.now()};
  };
  const [future,past,wrong]=await Promise.all([clock,'2020-01-01 00:00','25:00'].map(at));
  assert.deepEqual([future.code,past.code,wrong.code],[0,0,1],future.text+past.text);
  assert.ok(future.ended>=start.getTime(),'the run ended before '+clock);
  assert.ok(past.ended<start.getTime(),'a past time was awaited');
  assert.match(wrong.text,/Invalid start-at time: 25:00/);
});

// feature: workloadKeys/start-at
test('an unquoted start time stops the run before any work',async t=>{
  const {cwd,command}=await folder(t);
  await writeFile(join(cwd,'raw.yml'),'settings:\n  artifacts-dir: raw-out\nexecution:\n- executor: external-results-loader\n  start-at: 10:30\n  scenario:\n    data-file: data.jtl\n');
  const result=await command('-n','raw.yml');
  assert.equal(result.code,1,result.text);
  assert.match(result.text,/start-at must be quoted text such as "10:30"/);
  assert.equal((await readdir(join(cwd,'raw-out')).catch(()=>[])).includes('maxoperf-kpis.ldjson'),false);
});

const gatling=['RUN\torders.Check\tcheck\t1735905845000\t\t3.9.5',
  'REQUEST\tcheckout\tadd\t1735905845010\t1735905845024\tOK',
  'REQUEST\tcheckout\tpay\t1735905845030\t1735905845038\tOK',
  'GROUP\tcheckout\t1735905845010\t1735905845038\t22\tOK',
  'REQUEST\t\treceipt\t1735905845040\t1735905845050\tOK',''].join('\n');
const locust=JSON.stringify({kind:'request',label:'browse',timestampMs:1710000000000,elapsedMs:12,outcome:'passed',code:'200',message:''})+'\n';
const errorRow='1700000000000,1,late failure,500,100,10,5,0,1,false,Broken\n';
const files={'part-1.jtl':header+row(0,'first',200),'part-2.jtl':header+row(0,'second',200),'gatling.log':gatling,
  'copies/a.jsonl':locust,'copies/b.jsonl':locust,
  'errors.jtl':'timeStamp,Latency,label,responseCode,elapsed,bytes,Connect,IdleTime,allThreads,success,responseMessage\n'+errorRow.replace('late failure,500,100,10,5,0,1','cart,500,100,10,5,0,1')};

// feature: workloadKeys/data-file-pattern workloadKeys/data-format workloadKeys/data-format-version workloadKeys/gatling-groups workloadKeys/duplicates
test('replay settings choose the files, the reader and what counts',async t=>{
  const {run}=await folder(t,files);
  await Promise.all([
    ['data-file-pattern',{'data-file-pattern':'part-*.jtl','data-format':'jmeter-csv'},{first:1,second:1}],
    ['data-format','jmeter-csv',{read:1,cart:2}],
    ['gatling-groups',{'data-file':'gatling.log','gatling-groups':'transactions'},{checkout:1,receipt:1}],
    ['gatling-groups',{'data-file':'gatling.log','gatling-groups':'requests'},{add:1,pay:1,receipt:1}],
    ['duplicates',{'data-file':'copies','data-format':'locust-requests'},{browse:1}],
    ['duplicates',{'data-file':'copies','data-format':'locust-requests',duplicates:'keep'},{browse:2}],
    ['data-format-version',{'data-file':'copies/a.jsonl','data-format':'locust-requests','data-format-version':1},{browse:1}],
  ].map(async([name,settings,totals])=>{
    const result=await run({execution:[replay(typeof settings==='string'?{'data-file':'data.jtl','data-format':settings}:settings)]});
    assert.equal(result.code,0,name+': '+result.text);
    assert.deepEqual(result.totals,totals,name);
  }));
  await Promise.all([
    [{'data-file-pattern':'none-*.jtl','data-format':'locust-requests'},/matched no file/],
    [{'data-file':'data.jtl','data-format':'locust-requests'},/Locust|line 1|JSON/i],
    [{'data-file':'data.jtl','gatling-groups':'transactions'},/gatling-groups requires a Gatling report/],
    [{'data-file':'copies','data-format':'locust-requests',duplicates:'maybe'},/duplicates/],
    [{'data-file':'copies/a.jsonl','data-format':'locust-requests','data-format-version':9},/Unsupported data-format-version 9 for locust-requests; supported: 1/],
  ].map(async([settings,message])=>{
    const result=await run({execution:[replay(settings)]});
    assert.equal(result.code,1,result.text);
    assert.match(result.text,message);
    assert.deepEqual(result.totals,{});
  }));
});

// feature: workloadKeys/wait-for-file workloadKeys/results-timeout workloadKeys/check-interval
test('a tailed file is awaited, polled and closed by its three time settings',async t=>{
  const {cwd,run}=await folder(t);
  const tail=(file,interval,settings)=>run({settings:{'check-interval':interval},execution:[replay({'data-file':file,tail:true,...settings})]});
  setTimeout(()=>writeFile(join(cwd,'late.jtl'),jtl),4000);
  const [found,absent,short,quiet,rare]=await Promise.all([
    tail('late.jtl','20ms',{'wait-for-file':'25s','results-timeout':'50ms'}),tail('absent.jtl','20ms',{'wait-for-file':'50ms'}),
    tail('data.jtl','20ms',{'results-timeout':'50ms'}),tail('data.jtl','20ms',{'results-timeout':'4s'}),tail('data.jtl','4s',{'results-timeout':'50ms'}),
  ]);
  assert.equal(found.code,0,found.text);
  assert.deepEqual(found.totals,{read:1,cart:2});
  assert.equal(absent.code,1);
  assert.match(absent.text,/wait-for-file timeout/);
  assert.equal(short.code+quiet.code+rare.code,0,short.text+quiet.text+rare.text);
  assert.ok(quiet.ms-short.ms>2000,`results-timeout: ${short.ms} ms and ${quiet.ms} ms`);
  assert.ok(rare.ms-short.ms>2000,`check-interval: ${short.ms} ms and ${rare.ms} ms`);
});

const get='GET /fail HTTP/1.1\r\nHost: shop.test\r\n\r\n',busy='HTTP/1.1 503 Busy\r\nContent-Type: text/plain\r\nContent-Length: 4\r\n\r\nfull';
const phantom={phout:`1700000000.010\tbad\t1721\t31\t80\t1500\t110\t1251\t${get.length}\t${busy.length}\t0\t503\n`,
  'full.log':`${get.length} ${busy.length} 1721 1251 0\n${get}\n${busy}\n`};

// feature: workloadKeys/phantom-full-log workloadKeys/captureErrorBodies workloadKeys/errors-file
test('failure evidence comes from the named side files only when capture is on',async t=>{
  const {run}=await folder(t,{...phantom,'errors.jtl':header+row(1,'cart',500)});
  const settings={'data-file':'phout','data-format':'phantom-phout'};
  const bodies=async(capture,extra)=>{
    const result=await run({settings:{captureErrorBodies:capture},execution:[replay({...settings,...extra})]});
    assert.equal(result.code,0,result.text);
    const file=(await result.files()).find(name=>/^maxoperf-error-bodies\..*json$/.test(name));
    return file?JSON.parse(await result.read(result.out+'/'+file)):[];
  };
  const [[item],noLog,noCapture]=await Promise.all([bodies(true,{'phantom-full-log':'full.log'}),bodies(true,{}),bodies(false,{'phantom-full-log':'full.log'})]);
  assert.deepEqual([item.request.url,item.response.status,item.response.body_text],['/fail',503,'full']);
  assert.deepEqual([noLog,noCapture],[[],[]]);
  const mismatch=run({settings:{captureErrorBodies:true},execution:[replay({...settings,'phantom-full-log':'data.jtl'})]});
  const errors=async extra=>{
    const result=await run({execution:[replay({'data-file':'data.jtl',...extra})]});
    assert.equal(result.code,0,result.text);
    return (await result.read(result.out+'/maxoperf-errors.ldjson').catch(()=>'')).split('\n').filter(Boolean).map(line=>JSON.parse(line).responseCode);
  };
  const [without,withFile,same]=await Promise.all([errors({}),errors({'errors-file':'errors.jtl'}),
    run({execution:[replay({'data-file':'data.jtl','errors-file':'data.jtl'})]})]);
  assert.deepEqual([without.includes('500'),withFile.includes('500')],[false,true]);
  assert.deepEqual([(await mismatch).code,same.code],[1,1]);
  assert.match(same.text,/errors-file must differ from data-file/);
});

// feature: workloadKeys/summary-labels workloadKeys/test-duration workloadKeys/failed-labels workloadKeys/dump-csv workloadKeys/dump-xml
test('each final statistics switch adds or removes its own part',async t=>{
  const {run}=await folder(t);
  const stats=options=>run({execution:[replay({'data-file':'data.jtl'})],reporting:[{module:'final-stats',...options}]});
  const [usual,changed,...wrong]=await Promise.all([{},
    {'summary-labels':false,'test-duration':false,'failed-labels':true,'dump-csv':'totals.csv','dump-xml':'totals.xml'},{'dump-csv':7},{'dump-xml':7}].map(stats));
  assert.equal(usual.code+changed.code,0,usual.text+changed.text);
  for(const [key,pattern,byDefault] of [
    ['summary-labels',/Request label stats:/,true],['test-duration',/Test duration:/,true],['failed-labels',/1 failed samples: cart/,false],
  ])assert.deepEqual([pattern.test(usual.text),pattern.test(changed.text)],[byDefault,!byDefault],key);
  assert.match(await changed.read('totals.csv'),/^label,throughput,succ,fail,.*\n,3,2,1,[\s\S]*^cart,2,1,1,/m);
  assert.match(await changed.read('totals.xml'),/<Group label="cart"><throughput value="2">/);
  assert.deepEqual(wrong.map(result=>result.code),[1,1]);
  assert.match(wrong[0].text,/dump-csv must be a path/);
  assert.match(wrong[1].text,/dump-xml must be a path/);
});

// feature: workloadKeys/report-tests workloadKeys/print-stacktrace
test('functional final statistics list the chosen cases and traces',async t=>{
  const test=(name,status,trace)=>JSON.stringify({test_case:name,test_suite:'Shop',status,start_time:1700000000,duration:0.1,error_msg:trace&&'failed check',error_trace:trace,
    workerID:'A',path:[{type:'method',value:name}],extras:{},subsamples:[]})+'\n';
  const {run}=await folder(t,{'cases.ldjson':test('opens','PASSED',null)+test('pays','FAILED','at pays line 9')});
  const text=async options=>{
    const result=await run({settings:{aggregator:'functional-consolidator'},execution:[replay({'data-file':'cases.ldjson','data-format':'functional-ldjson'})],
      reporting:[{module:'final-stats',...options}]});
    assert.equal(result.code,0,result.text);
    return result.text;
  };
  const [failed,all,brief]=await Promise.all([{},{'report-tests':'all'},{'report-tests':'all','print-stacktrace':false}].map(text));
  assert.match(failed,/pays failed: failed check/);
  assert.doesNotMatch(failed,/opens/);
  assert.match(all,/opens - PASSED[\s\S]*pays - FAILED[\s\S]*at pays line 9/);
  assert.match(brief,/pays - FAILED/);
  assert.doesNotMatch(brief,/at pays line 9/);
});
