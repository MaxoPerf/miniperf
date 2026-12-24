// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {chmod,mkdir,mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {validate} from '../dist/schemas/index.js';
import {runJourney} from '../dist/journey/api.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const chrome=process.env.MINIPERF_TEST_CHROME;

// Values that only the server knows, or that the author marked as secret.
const seeded={declared:'DECLAREDSECRET-4815',order:'ORDERID-FROM-SERVER-77',session:'SENSITIVE-VALUE-99',
  header:'AUTHLITERAL-162342',password:'PW-SERVER-42',state:'SERVERSTATE-314'};
const hostile='HOSTILE\u001b[2J\u001b]0;owned\u0007\r\nsecond line\u009b31m';

async function fixture(t,name='miniperf-failures-'){
  const root=await mkdtemp(join(tmpdir(),name));
  const server=createServer((req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url.startsWith('/api/v1/query'))return res.end(JSON.stringify({status:'success',data:{resultType:'vector',
      result:[{metric:{__name__:'lag'},value:[Date.now()/1000-0.01,'1001']}]}}));
    if(req.url==='/login')return res.end(JSON.stringify({orderId:seeded.order,session:seeded.session}));
    if(req.url==='/broken'){res.statusCode=500;return res.end('{}');}
    if(req.url.startsWith('/moved')){res.statusCode=302;res.setHeader('location','/o'+req.url.slice(6));return res.end();}
    if(req.url==='/password'){res.setHeader('content-type','text/html');return res.end('<input id="pw" type="PassWord" value="SHOWNPASSWORD">');}
    if(req.url==='/page'){res.setHeader('content-type','text/html');return res.end('<p id="total">'+seeded.state+'</p>');}
    res.end(JSON.stringify({state:seeded.state,id:'other-id',password:seeded.password,hostile,
      echo:[req.headers['x-key'],req.headers.authorization,req.headers['x-session']].join(' ')}));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const write=async(file,project)=>{
    await mkdir(join(root,file,'..'),{recursive:true});
    await writeFile(join(root,file),typeof project==='string'?project:JSON.stringify(project,null,2));
  };
  const run=(args,env={},cwd=root)=>new Promise(done=>{
    const environment={...process.env,...env};
    if(!('CI' in env))delete environment.CI;
    const child=spawn(process.execPath,[cli,...args],{cwd,env:environment,timeout:60000});
    let stdout='',stderr='';
    child.stdout.on('data',chunk=>{stdout+=chunk;});
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    child.on('close',status=>done({status,stdout,stderr}));
  });
  return {root,base,write,run};
}

async function files(directory){
  if(!existsSync(directory))return '';
  let text='';
  for(const entry of await readdir(directory,{recursive:true,withFileTypes:true}))
    if(entry.isFile())text+=await readFile(join(entry.parentPath,entry.name),'utf8');
  return text;
}
const summaryOf=async root=>{
  const [directory]=(await readFile(join(root,'.miniperf/last-run'),'utf8')).split('\n');
  const summary=JSON.parse(await readFile(join(directory,'run-summary.json'),'utf8'));
  assert.deepEqual(validate('run-summary','1.0.0',summary),[]);
  return {directory,summary};
};

function leaking(base){
  const login={request:{url:base+'/login','extract-jsonpath':{orderId:'$.orderId',session:{jsonpath:'$.session',sensitive:true}}}};
  const get=(label,path,jsonpath,expected,headers)=>({label,request:{url:base+path,...(headers&&{headers}),
    'assert-jsonpath':[{jsonpath,'expected-value':expected}]}});
  const scenarios={
    declared:{steps:[login,get('Declared','/o','$.echo','x',{'x-key':'${secret.API_KEY}'})]},
    extracted:{steps:[login,get('Extracted','/orders/${orderId}','$.id','${orderId}')]},
    sensitive:{steps:[login,get('Sensitive','/o','$.echo','x',{'x-session':'${session}'})]},
    header:{steps:[login,get('Header','/o','$.echo','x',{Authorization:'Bearer '+seeded.header})]},
    password:{steps:[login,get('Password','/o','$.password','guess')]},
    hostile:{steps:[login,get('Hostile','/o','$.hostile','calm')]},
  };
  return {scenarios,execution:Object.keys(scenarios).map(scenario=>({scenario,iterations:1}))};
}
const absent=(text,names,where)=>{for(const name of names)assert.ok(!text.includes(seeded[name]),name+' leaked into '+where);};

test('no value from a response or secret reaches a file, CI output, JSON or a secret line',{timeout:120000},async t=>{
  const {root,base,write,run}=await fixture(t);
  await write('shop.yaml',leaking(base));
  const env={API_KEY:seeded.declared};
  // The authored header is in the saved configuration as before. Everything else must be nowhere.
  const serverOnly=['declared','order','session','password','state'];

  const local=await run(['run','shop.yaml','--secret','API_KEY'],env);
  assert.equal(local.status,1,local.stdout+local.stderr);
  absent(local.stdout+local.stderr,['declared','session','header','password'],'the terminal');
  // A local terminal does show what was found and what was sent.
  assert.match(local.stdout,new RegExp('GET '+base+'/orders/'+seeded.order+' → 200'));
  assert.ok(local.stdout.includes('$.id  expected "'+seeded.order+'", got "other-id"'),local.stdout);
  assert.match(local.stdout,/\$\.password {2}expected \[redacted\], got \[redacted\]/);
  assert.match(local.stdout,/\$\.echo {2}expected "x", got "\[redacted\]/);
  // Server control sequences and line breaks are printed as text, on one line.
  const line=local.stdout.split('\n').find(row=>row.includes('$.hostile'));
  assert.match(line,/HOSTILE.*second line/);
  assert.doesNotMatch(local.stdout,/[\u001b\u0007\u009b\r]/);
  absent(await files(join(root,'.miniperf')),serverOnly,'the results');
  const {summary}=await summaryOf(root);
  assert.equal(summary.failures.length,6);
  const extracted=summary.failures.find(row=>row.step==='Extracted');
  assert.equal(extracted.action,'GET '+base+'/orders/${orderId}');
  assert.equal(extracted.expected,'${orderId}');
  assert.equal(summary.failures.find(row=>row.step==='Password').expected,undefined);

  await rm(join(root,'.miniperf'),{recursive:true,force:true});
  const ci=await run(['run','shop.yaml','--secret','API_KEY'],{...env,CI:'true'});
  assert.equal(ci.status,1);
  absent(ci.stdout+ci.stderr,[...serverOnly,'header'],'CI output');
  assert.ok(ci.stdout.includes('GET '+base+'/orders/${orderId} → 200'),ci.stdout);
  assert.ok(ci.stdout.includes('$.id  expected "${orderId}", value hidden in CI'),ci.stdout);

  await rm(join(root,'.miniperf'),{recursive:true,force:true});
  const json=await run(['run','shop.yaml','--secret','API_KEY','--json'],env);
  assert.equal(json.status,1);
  absent(json.stdout+json.stderr,[...serverOnly,'header'],'JSON output');
  assert.doesNotMatch(json.stdout,/Failure criteria|Results:|✗/);

  const report=await run(['ci','--format','junit,sarif','--output','reports'],env);
  absent(report.stdout+report.stderr+await files(join(root,'reports'))+await files(join(root,'.miniperf')),serverOnly,'ci');
});

test('each HTTP reason names the step, position, action and cause',{timeout:90000},async t=>{
  const {root,base,write,run}=await fixture(t);
  const one=(label,request)=>({steps:[{label,request}]});
  // A port that was just free: nothing listens there.
  const closed=createServer();
  await new Promise(done=>closed.listen(0,'127.0.0.1',done));
  const port=closed.address().port;
  await new Promise(done=>closed.close(done));
  const scenarios={
    status:one('Wrong status',{url:base+'/o',status:201}),
    plainStatus:one('Server error',{url:base+'/broken'}),
    text:one('Body text',{url:base+'/o',assert:{contains:'all good'}}),
    missing:one('Extraction',{url:base+'/o','extract-jsonpath':{token:'$.token'}}),
    refused:one('Refused',{url:'http://127.0.0.1:'+port+'/x'}),
    name:one('No name',{url:'http://no-such-host.invalid/x'}),
    tls:one('Bad TLS',{url:base.replace('http:','https:')+'/x'}),
    slow:one('Timeout',{url:base+'/o',timeout:'1ms'}),
  };
  await write('shop.yaml',{scenarios,execution:Object.keys(scenarios).map(scenario=>({scenario,iterations:1}))});
  const result=await run(['run','shop.yaml']);
  assert.equal(result.status,1);
  const {summary}=await summaryOf(root);
  const reasons=Object.fromEntries(summary.failures.map(row=>[row.scenario,row.reason]));
  assert.equal(reasons.status,'unexpected status');
  assert.equal(reasons.plainStatus,'unexpected status');
  assert.equal(reasons.text,'expected text not found');
  assert.equal(reasons.missing,'missing extraction');
  assert.equal(reasons.refused,'connection refused');
  assert.equal(reasons.name,'host name not found');
  assert.equal(reasons.tls,'TLS certificate or handshake error');
  assert.match(reasons.slow,/timed out/);
  for(const row of summary.failures){
    assert.equal(row.file,'shop.yaml');
    assert.ok(row.line>1,row.step);
    assert.match(row.path,/^scenarios\.\w+\.steps\[0\]$/);
    assert.match(row.action,/^GET http/);
  }
  assert.match(result.stdout,/✗ Wrong status {3}shop\.yaml:\d+\n {2}GET \S+\/o → 200 in \d+ ms\n {2}status {2}expected 201, got 200\n/);
  assert.match(result.stdout,/status {2}got 500\n/);
  assert.match(result.stdout,/body {2}expected "all good", got "/);
  assert.match(result.stdout,/token {2}missing extraction\n/);
});

test('blocks are grouped and limited, the table and closing lines follow, and runs are remembered',{timeout:90000},async t=>{
  const {root,base,write,run}=await fixture(t,'miniperf with space ');
  const scenarios=Object.fromEntries(Array.from({length:12},(_,i)=>['s'+i,{steps:[{label:'Step '+i,request:{url:base+'/o',status:201}}]}]));
  // A transaction that exists and never runs gives its rule no data.
  scenarios.s11.steps.push({if:'1 == 2',then:[{transaction:'never',steps:[{request:{url:base+'/o'}}]}]});
  const rules=[{module:'passfail',criteria:[{subject:'fail',condition:'>',threshold:0,stop:false},
    {subject:'p100',label:'never',condition:'>',threshold:'1s',stop:false}]}];
  await write('load/shop.yaml',{version:1,scenarios,execution:Object.keys(scenarios).map(scenario=>({scenario,iterations:1,concurrency:scenario==='s0'?3:1})),reporting:rules});
  const failed=await run(['run','load/shop.yaml']);
  assert.equal(failed.status,3,'the fail rule counts the failed steps and decides');
  assert.equal(failed.stdout.match(/^✗ Step/gm).length,10);
  assert.match(failed.stdout,/Step 0 {3}shop\.yaml:\d+ {3}3 times/);
  assert.match(failed.stdout,/2 more failed steps: miniperf inspect\n/);
  const order=['✗ Step','more failed steps','Failure criteria','── Result','Results: ','Next: miniperf inspect\n','Report: miniperf inspect '];
  assert.deepEqual(order.map(part=>failed.stdout.indexOf(part)).every((at,i,all)=>at>=0&&(!i||at>all[i-1])),true,failed.stdout);
  assert.match(failed.stdout,/Result +Fails when +Actual\n {2}FAILED +fail > 0 +\d+\n {2}FAILED +p100 of never > 1s +no data\n/);
  assert.doesNotMatch(failed.stdout,/Saved to|Compare with/);
  const {directory}=await summaryOf(root);
  assert.ok(directory.startsWith(join(root,'load','.miniperf','results')),directory);
  assert.ok(failed.stdout.includes('Results: '+directory+'\n'));
  const report=failed.stdout.match(/Report: miniperf inspect (\S+) --html (report-[0-9a-f]{8}\.html)/);
  assert.equal(join(root,report[1]),directory);

  const below=await run(['run','shop.yaml'],{},join(root,'load'));
  assert.match(below.stdout,/Next: miniperf inspect\n/);
  assert.ok(below.stdout.includes('Results: '+(await readFile(join(root,'load','.miniperf/last-run'),'utf8')).split('\n')[0]+'\n'));

  // A refused run leaves the pointer alone.
  await write('bad.yaml',{scenarios:{a:{steps:[{request:{url:base,unknown:1}}]}}});
  await write('broken.yaml','scenarios: [');
  const refused=await run(['run','broken.yaml']);
  assert.equal(refused.status,1);
  assert.doesNotMatch(refused.stdout,/Results:/);
  assert.equal((await readFile(join(root,'.miniperf/last-run'),'utf8')).split('\n')[0],directory);

  const second=await run(['run','load/shop.yaml']);
  assert.match(second.stdout,/Compare with the run before: miniperf inspect --compare\n/);
  assert.notEqual(second.stdout.match(/report-[0-9a-f]{8}/)[0],report[2].slice(0,15));
  assert.deepEqual((await readFile(join(root,'.miniperf/last-run'),'utf8')).split('\n')[1],directory);

  // A chosen folder, and a folder that cannot be written, name the results in every command.
  const chosen=await run(['run','load/shop.yaml','--output','out dir']);
  assert.match(chosen.stdout,/more failed steps: miniperf inspect '[^']+out dir'\n/);
  assert.match(chosen.stdout,/Next: miniperf inspect '[^']+out dir'\n/);
  assert.doesNotMatch(chosen.stdout,/Compare with/);
  if(process.platform!=='win32'&&process.getuid()!==0){
    await chmod(join(root,'.miniperf'),0o500);
    const locked=await run(['run','load/shop.yaml']);
    await chmod(join(root,'.miniperf'),0o700);
    assert.match(locked.stdout,/Next: miniperf inspect '[^']+results[^']+'\n/);
    assert.doesNotMatch(locked.stdout,/Compare with/);
  }

  await write('ok.yaml',{scenarios:{a:{steps:[{request:{url:base+'/o'}}]}},execution:[{scenario:'a',iterations:1}]});
  const passed=await run(['run','ok.yaml']);
  assert.equal(passed.status,0,passed.stdout+passed.stderr);
  assert.match(passed.stdout,/Completed 1 iteration\.\nResults: .+\nReport: miniperf inspect .+ --html report-[0-9a-f]{8}\.html\n$/);
  assert.doesNotMatch(passed.stdout.slice(passed.stdout.indexOf('── Result')),/Failure criteria|p95|p50|Latency distribution/);
  assert.deepEqual((await summaryOf(root)).summary.failures,[]);

  const two=await run(['ci','--tests','load/*.yaml']);
  assert.equal(two.stdout.match(/^Next: miniperf inspect '[^']+results[^']+'$/gm).length,1,two.stdout);
  await write('load/second.yaml',{version:1,scenarios,execution:[{scenario:'s1',iterations:1}]});
  const both=await run(['ci','--tests','load/*.yaml']);
  assert.equal(new Set(both.stdout.match(/^Next: miniperf inspect '[^']+'$/gm)).size,2,both.stdout);
});

test('a breaching monitor and a missing label each show exactly the row that failed the run',{timeout:90000},async t=>{
  const {root,base,write,run}=await fixture(t);
  await write('monitor.yaml',{scenarios:{a:{steps:[{request:{url:base+'/o','think-time':'100ms'}}]}},execution:[{scenario:'a','hold-for':'3s'}],
    reporting:[{module:'passfail',criteria:[{subject:'fail',condition:'>',threshold:5,stop:false}]}],
    monitors:{prometheus:[{label:'queue',metric:'lag',unit:'milliseconds',endpoint:base,query:'lag',reducer:'each'}],
      criteria:[{source:'queue',metric:'lag',above:'1s'}]}});
  const monitor=await run(['run','monitor.yaml']);
  assert.ok(existsSync(join(root,'.miniperf/last-run')),monitor.stdout+monitor.stderr);
  const {summary}=await summaryOf(root);
  assert.deepEqual(summary.criteria.map(row=>[row.position.rule,row.status]),[[1,'ok'],[2,'failed']],monitor.stdout+monitor.stderr);
  assert.equal(monitor.status,3,monitor.stdout+monitor.stderr);
  assert.match(monitor.stdout,/FAILED +.*lag.* +—\n/);
  // The last measured row comes before the table, and nothing comes between the table and the verdict.
  assert.match(monitor.stdout,/Failure criteria\n +Result[^\n]*\n +ok [^\n]*\n +FAILED [^\n]*lag[^\n]*\n\n── Result ─+\n✗ FAILED\n[^\n]*lag[^\n]*observed/);

  // Imported results need no load tool.
  const workloadFile=async(name,criteria)=>{
    await write('input.jtl','timeStamp,elapsed,label,responseCode,responseMessage,success\n'+
      '1000,5,cart,200,OK,true\n2000,5,cart,200,OK,true\n3000,5,late,200,OK,true\n');
    await write(name,{execution:[{executor:'external-results-loader','data-file':'input.jtl',scenario:'x'}],scenarios:{x:{}},
      reporting:[{module:'passfail',criteria}]});
  };
  await workloadFile('workload.json',['hits<1','avg-rt of checkout>1s']);
  const workload=await run(['workload.json']);
  assert.equal(workload.status,3,workload.stdout+workload.stderr);
  const second=await summaryOf(root);
  assert.deepEqual(second.summary.criteria.map(row=>row.status),['ok','failed']);
  assert.equal(second.summary.project,'workload');
  assert.equal(second.summary.failures,undefined);
  assert.match(workload.stdout,/Failure criteria\n[\s\S]*FAILED +avg-rt of checkout > 1s +no data\n[\s\S]*── Result[\s\S]*Results: .+\nNext: miniperf inspect\nReport: /);
  assert.match(workload.stdout+workload.stderr,/Failure criterion 2/);
  assert.doesNotMatch(workload.stdout.slice(workload.stdout.indexOf('── Result')),/Saved to|p95|Latency distribution/);
  const again=await run(['workload.json']);
  assert.notEqual(again.stdout.match(/report-[0-9a-f]{8}/)[0],workload.stdout.match(/report-[0-9a-f]{8}/)[0]);
  await workloadFile('passed.json',['hits<1']);
  const passed=await run(['passed.json']);
  assert.equal(passed.status,0,passed.stdout+passed.stderr);
  assert.match(passed.stdout,/ok +hits < 1 +3\n[\s\S]*Results: .+\nReport: miniperf inspect .+\n$/);
  assert.deepEqual((await summaryOf(root)).summary.criteria.map(row=>row.status),['ok']);

  for(const [stop,statuses] of [['stop as failed',['failed','no data']],['stop as non-failed',['notice','no data']]]){
    await workloadFile('stop.json',['hits>0 for 1s, '+stop,'hits of never>0']);
    const stopped=await run(['stop.json']);
    assert.deepEqual((await summaryOf(root)).summary.criteria.map(row=>row.status),statuses,stopped.stdout+stopped.stderr);
  }
});

test('a stopped run and a native driver save a valid summary',{timeout:90000},async t=>{
  const {root,base,write,run}=await fixture(t);
  await write('long.yaml',{scenarios:{a:{steps:[{request:{url:base+'/o'}}]}},execution:[{scenario:'a','hold-for':'60s'}],
    reporting:[{module:'passfail',criteria:[{subject:'fail',condition:'>',threshold:0,stop:false}]}]});
  // Stopped while a preparation command still runs: nothing was measured.
  await write('long.json',{execution:[{executor:'external-results-loader','data-file':'input.jtl',scenario:'x'}],scenarios:{x:{}},
    services:[{module:'shellexec',prepare:'echo preparing && sleep 30'}],reporting:[{module:'passfail',criteria:['fail>0']}]});
  await write('input.jtl','timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,5,cart,200,OK,true\n');
  for(const [args,ready] of [[['run','long.yaml'],'tx/s'],[['long.json'],'preparing']]){
    const child=spawn(process.execPath,[cli,...args],{cwd:root,env:{...process.env,CI:''}});
    let stdout='',sent=false;
    const watch=chunk=>{stdout+=chunk;if(!sent&&stdout.includes(ready)){sent=true;setTimeout(()=>child.kill('SIGINT'),500);}};
    child.stdout.on('data',watch);
    child.stderr.on('data',watch);
    await new Promise(done=>child.on('close',done));
    assert.doesNotMatch(stdout,/Failure criteria|Next:|Run stopped before/);
    assert.equal(stdout.match(/Results: /g)?.length,1,stdout);
    const directory=stdout.match(/Results: (.+)/)[1];
    const summary=JSON.parse(await readFile(join(directory,'run-summary.json'),'utf8'));
    assert.deepEqual(validate('run-summary','1.0.0',summary),[]);
    assert.deepEqual(summary.criteria.map(row=>row.status),['not checked'],stdout);
    if(args[0]==='run'){
      assert.match(stdout,/STOPPED/);
      assert.match(stdout,/Results: .+\nReport: miniperf inspect /);
    }else assert.doesNotMatch(stdout,/Report: /);
  }
  // The driver program is not installed here, so the run fails after its results folder exists.
  await write('driver.yaml',{version:1,execution:[{executor:'http',scenario:'a',driver:'k6',iterations:1}],scenarios:{a:{steps:[
    {id:'lookup',request:{method:'GET',url:base+'/o',status:200}},
    {id:'accepted',ai:{mode:'runtime',action:'assert',instruction:'Is it there?'}}]}}});
  await assert.rejects(runJourney(join(root,'driver.yaml'),{directory:join(root,'native'),signal:t.signal,allowGenerated:true,
    runtimeProvider:{decideApi:async()=>{throw Error('unused');}}}));
  const summary=JSON.parse(await readFile(join(root,'native','run-summary.json'),'utf8'));
  assert.deepEqual(validate('run-summary','1.0.0',summary),[]);
  assert.equal('failures' in summary,false);
});

test('a managed run prints and saves none of it',{timeout:180000},async t=>{
  const {root,base,write}=await fixture(t);
  const entry={executor:'http',executionIndex:0,scenarioId:'scn-0000000000',scenarioRef:'shop',artifactStem:'00-scn-0000000000'};
  await write('assignment.json',{version:1,scenarios:[entry]});
  await write('shop.yaml',{scenarios:{shop:{steps:[{label:'SEEDEDLABEL',request:{url:base+'/o?q=SEEDEDADDRESS','assert-jsonpath':[{jsonpath:'$.state','expected-value':'x'}]}}]}},
    execution:[{scenario:'shop',executor:'http',iterations:1}],
    reporting:[{module:'passfail',criteria:[{subject:'fail',condition:'>',threshold:0,stop:false,message:'SEEDEDMESSAGE'}]}]});
  await write('workload.json',{scenarios:{shop:{requests:[{url:base+'/o?q=SEEDEDADDRESS',label:'cart'}]}},execution:[{scenario:'shop',iterations:1}],
    reporting:[{module:'passfail',criteria:[{subject:'hits',condition:'>',threshold:0,message:'SEEDEDMESSAGE'}]}]});
  const managed={...process.env,MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-1',CI:''};
  const run=(args,env)=>spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8',timeout:60000,env});
  const journeyEnv={...managed,MAXOPERF_SCENARIO_MANIFEST:join(root,'assignment.json')};
  let index=0;
  const output=async(args,env)=>{
    // The server answers from this process, so the child must not block it.
    const child=spawn(process.execPath,[cli,...args],{cwd:root,env,timeout:60000});
    let text='';
    child.stdout.on('data',chunk=>{text+=chunk;});
    child.stderr.on('data',chunk=>{text+=chunk;});
    await new Promise(done=>child.on('close',done));
    return text;
  };
  for(const args of [['--json'],[]]){
    const text=await output(['run','shop.yaml','--frozen','--output','journey-'+index++,...args],journeyEnv);
    for(const value of ['SEEDEDLABEL','SEEDEDADDRESS','SEEDEDMESSAGE',seeded.state,'Failure criteria','Results: ','✗ SEEDED'])
      assert.ok(!text.includes(value),value+' in managed journey output:\n'+text);
    assert.match(text,/Failure criterion 1 failed \(fail>0\)/);
  }
  for(const args of [['-o','modules.console.disable=true'],[]]){
    const text=await output(['workload.json',...args],managed);
    for(const value of ['SEEDEDADDRESS','Failure criteria','Results: ','Next: miniperf'])
      assert.ok(!text.includes(value),value+' in managed workload output:\n'+text);
  }
  assert.equal(existsSync(join(root,'.miniperf/last-run')),false);
  assert.equal((await readdir(root,{recursive:true})).some(name=>name.endsWith('run-summary.json')),false);
});

test('browser text and a missing element explain themselves',{skip:!chrome,timeout:90000},async t=>{
  const {root,base,write,run}=await fixture(t);
  const scenario=steps=>({browser:{name:'chrome',executablePath:chrome,headless:true,timeout:'2s'},steps:[{go:base+'/page'},...steps]});
  await write('web.yaml',{scenarios:{
    text:scenario([{label:'Total',assertText:{selector:'#total',expected:'confirmed'}}]),
    gone:scenario([{label:'Missing',assertText:{selector:'#gone',expected:'confirmed'}}]),
    click:scenario([{label:'Button',click:'#absent'}]),
  },execution:['text','gone','click'].map(name=>({scenario:name,iterations:1}))});
  const result=await run(['run','web.yaml','--trust-tools']);
  assert.equal(result.status,1,result.stdout+result.stderr);
  const {summary}=await summaryOf(root);
  const by=Object.fromEntries(summary.failures.map(row=>[row.step,row]));
  assert.deepEqual([by.Total.action,by.Total.subject,by.Total.reason,by.Total.expected],['assertText #total','#total','text differs','confirmed']);
  assert.equal(by.Missing.reason,'element not found');
  assert.match(by.Button.reason,/waiting for the target \(not found\)/);
  assert.ok(result.stdout.includes('#total  expected "confirmed", got "'+seeded.state+'"'),result.stdout);
  absent(await files(join(root,'.miniperf')),['state'],'browser results');
});

test('URL query values and credentials are masked in every field of a failed step',{timeout:90000,skip:!chrome},async t=>{
  const {root,base,write,run}=await fixture(t);
  const closed=createServer();
  await new Promise(done=>closed.listen(0,'127.0.0.1',done));
  const port=closed.address().port;
  await new Promise(done=>closed.close(done));
  const query='?code=OAUTHSECRET2&sig=SIGSECRET3&api_key=APISECRET4&x=PLAINSECRET5';
  const dead='http://bob:PWSECRET1@127.0.0.1:'+port+'/cb'+query;
  await write('shop.yaml',{version:1,execution:['go','http','moved','lone'].map(scenario=>({scenario,iterations:1})),scenarios:{
    go:{steps:[{go:dead}]},
    lone:{steps:[{go:'http://TOKENSECRET6@127.0.0.1:'+port+'/t'}]},
    http:{steps:[{label:'Http',request:{url:base+'/o'+query,assert:{contains:base+'/want'+query}}}]},
    moved:{steps:[{label:'Moved',request:{url:base+'/moved'+query,status:201}}]},
  }});
  for(const env of [{CI:'true'},{}]){
    await rm(join(root,'.miniperf'),{recursive:true,force:true});
    const result=await run(['run','shop.yaml'],{...env,MINIPERF_TEST_CHROME:chrome});
    assert.equal(result.status,1,result.stdout+result.stderr);
    assert.match(result.stdout,/Results:/,result.stdout+result.stderr);
    const {directory,summary}=await summaryOf(root);
    const printed=result.stdout+result.stderr+await readFile(join(directory,'run-summary.json'),'utf8');
    assert.deepEqual(printed.match(/\w*SECRET\d/g),null,printed);
    const go=summary.failures.find(row=>row.scenario==='go');
    assert.match(go.action,/^go http.*code=\*{8}/,JSON.stringify(summary.failures));
    assert.equal(go.subject,undefined);
  }
  const report=await run(['ci','--format','junit','--output','reports'],{CI:'true'});
  const saved=report.stdout+report.stderr+await files(join(root,'reports'));
  assert.deepEqual(saved.match(/\w*SECRET\d/g),null,saved);
});

test('a failed predicate assert says the condition is false, with values only on a local terminal',{timeout:90000},async t=>{
  const {root,base,write,run}=await fixture(t);
  await write('shop.yaml',{version:1,execution:[{scenario:'a',iterations:1}],scenarios:{a:{steps:[
    {request:{url:base+'/o','extract-jsonpath':{st:'$.state'}}},
    {label:'check state',assert:"${st} == 'confirmed'"},
  ]}}});
  const local=await run(['run','shop.yaml']);
  assert.match(local.stdout,/condition is false, expected "\$\{st\} == 'confirmed'", got \{"st":"SERVERSTATE-314"\}/,local.stdout);
  absent(await files(join(root,'.miniperf')),['state'],'the results');
  const {summary}=await summaryOf(root);
  assert.equal(summary.failures[0].reason,'condition is false');
  assert.equal(summary.failures[0].expected,"${st} == 'confirmed'");
  const ci=await run(['run','shop.yaml'],{CI:'true'});
  assert.match(ci.stdout,/condition is false, expected "\$\{st\} == 'confirmed'", value hidden in CI/,ci.stdout);
  absent(ci.stdout+ci.stderr,['state'],'CI output');
});

test('a password field value stays hidden however its type is spelled',{timeout:90000,skip:!chrome},async t=>{
  const {base,write,run}=await fixture(t);
  await write('shop.yaml',{version:1,execution:[{scenario:'a',iterations:1}],scenarios:{a:{steps:[
    {go:base+'/password'},{assertValue:{locators:'#pw',expected:'other',timeout:'1s'}},
  ]}}});
  const result=await run(['run','shop.yaml'],{MINIPERF_TEST_CHROME:chrome});
  assert.match(result.stdout,/expected \[redacted\], got \[redacted\]/,result.stdout+result.stderr);
  assert.doesNotMatch(result.stdout+result.stderr,/SHOWNPASSWORD/);
});

test('a wait that runs out says what it waited for',{timeout:90000,skip:!chrome},async t=>{
  const {base,write,run}=await fixture(t);
  for(const [wait,expected] of [["{css: '#total:has-text(\"Signed in\")', condition: visible, timeout: 300ms}",/#total:has-text\("Signed in"\) +timed out: not visible/],
    ["{css: '#total', condition: notvisible, timeout: 300ms}",/#total +timed out: still visible/]]){
    await write('login.yaml',`version: 1\nscenarios:\n  login:\n    browser: chrome\n    steps:\n      - go: ${base}/page\n      - wait: ${wait}\n`);
    const failed=await run(['run','login.yaml','--plain']);
    assert.equal(failed.status,1,failed.stderr);
    assert.match(failed.stdout+failed.stderr,expected);
  }
});
