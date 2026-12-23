import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {x} from 'tar';
import {packCli} from '../scripts/cli-archive.mjs';

// One scenario per promise, each against the archive that `npm publish` would send, run in an empty folder.
const root=fileURLToPath(new URL('../',import.meta.url));
const fixtures=fileURLToPath(new URL('./fixtures/',import.meta.url));
const chrome=process.env.MINIPERF_TEST_CHROME;
let packed,cli;

before(async()=>{
  packed=mkdtempSync(join(tmpdir(),'wave1-pack-'));
  const {archives:[archive]}=await packCli(join(packed,'out'));
  await x({file:archive,cwd:packed});
  // The archive carries the SDK. Its registry dependencies come from the checkout, not from the network.
  symlinkSync(join(root,'node_modules'),join(packed,'node_modules'),'junction');
  cli=join(packed,'package/dist/cli.js');
},{timeout:120000});
after(()=>rmSync(packed,{recursive:true,force:true}));

async function workspace(t){
  const dir=mkdtempSync(join(tmpdir(),'wave1 '));
  const seen=[];
  const server=createServer((req,res)=>{
    seen.push(req.method+' '+req.url);
    res.setHeader('content-type','application/json');
    if(req.url==='/login')return res.end('{"session":"SENSITIVE-VALUE-99"}');
    if(req.url==='/broken'){res.statusCode=500;return res.end('{}');}
    if(req.url==='/page'){res.setHeader('content-type','text/html');return res.end('<p id="total">pending</p>');}
    res.end(JSON.stringify({state:'pending',password:'PW-SERVER-42',echo:String(req.headers['x-key'])+' '+String(req.headers['x-session'])}));
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();rmSync(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const write=(file,value)=>{
    mkdirSync(join(dir,file,'..'),{recursive:true});
    writeFileSync(join(dir,file),typeof value==='string'?value:JSON.stringify(value,null,2));
  };
  const run=(args,env={},cwd=dir)=>new Promise(done=>{
    const child=spawn(process.execPath,[cli,...args],{cwd,timeout:60000,
      env:{PATH:process.env.PATH,HOME:dir,TMPDIR:tmpdir(),MINIPERF_ALLOW_UNSIGNED_PLUGINS:'1',...env}});
    let stdout='',stderr='';
    child.stdout.on('data',chunk=>{stdout+=chunk;});
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    child.on('close',status=>done({status,stdout,stderr,all:stdout+stderr}));
  });
  return {dir,base,seen,write,run};
}

// A recorded result replayed through a workload file: no load tool and no server.
function replay(w,elapsed,criteria,name='plan.json'){
  w.write('input.jtl','timeStamp,elapsed,label,responseCode,responseMessage,success\n'+
    elapsed.map((ms,i)=>`${1000+i*100},${ms},Get order,200,OK,true\n`).join(''));
  w.write(name,{settings:{'artifacts-dir':'out'},execution:[{executor:'external-results-loader','data-file':'input.jtl',scenario:'x'}],
    scenarios:{x:{}},reporting:[{module:'passfail',criteria}]});
  return w.run([name]);
}
const allFiles=directory=>!existsSync(directory)?'':readdirSync(directory,{recursive:true,withFileTypes:true})
  .filter(entry=>entry.isFile()).map(entry=>readFileSync(join(entry.parentPath,entry.name),'utf8')).join('\n');
const lastRun=dir=>readFileSync(join(dir,'.miniperf/last-run'),'utf8').split('\n')[0];
const summaryOf=dir=>JSON.parse(readFileSync(join(lastRun(dir),'run-summary.json'),'utf8'));
const request=(label,url,more={})=>({steps:[{label,request:{url,...more}}]});
const journey=(scenarios,more={})=>({scenarios,execution:Object.keys(scenarios).map(scenario=>({scenario,iterations:1})),...more});
const stateRule=(url)=>request('Get order',url,{'assert-jsonpath':[{jsonpath:'$.state','expected-value':'confirmed'}]});
const failRule={reporting:[{module:'passfail',criteria:[{subject:'fail',condition:'>',threshold:0,stop:false}]}]};

test('AC1 operators',{timeout:120000},async t=>{
  const w=await workspace(t);
  const fifty=Array(50).fill(400);
  // Every rule sits exactly on the measured 400 ms, with and without spaces, quotes and a label.
  const rules={'avg-rt>400ms':'ok','avg-rt >= 400ms':'failed','avg-rt of Get order<400ms':'ok',
    "avg-rt of 'Get order' <= 400ms":'failed','avg-rt of "Get order"=400ms':'failed','avg-rt == 400ms':'failed','avg-rt!=400ms':'ok'};
  await replay(w,fifty,Object.keys(rules).map(rule=>rule+', continue as failed'));
  assert.deepEqual(summaryOf(w.dir).criteria.map(row=>row.status),Object.values(rules));
  for(const [rule,status] of [['p95 of Get order>=300ms',3],['p95 of Get order<=500ms',3],['p97>=300ms',3],['p97<300ms',0],['p95 of Nope>300ms',3]]){
    const result=await replay(w,fifty,[rule+', continue as failed']);
    assert.equal(result.status,status,rule+'\n'+result.all);
  }
});

test('AC2 percentiles',{timeout:60000},async t=>{
  const w=await workspace(t);
  const result=await replay(w,[...Array(96).fill(100),...Array(4).fill(500)],
    ['p95>400ms, continue as failed','p97>400ms, continue as failed','p99.9 of Get order>400ms, continue as failed']);
  assert.equal(result.status,3,result.all);
  const rows=summaryOf(w.dir).criteria;
  assert.deepEqual(rows.map(row=>row.status),['ok','failed','failed'],result.all);
  for(const row of rows)assert.ok(row.actual>0,row.rule+' must be measured, never 0');
});

test('AC3 missing label',{timeout:60000},async t=>{
  const w=await workspace(t);
  const rule={subject:'hits',label:'Nope',condition:'>',threshold:0};
  const failed=await replay(w,[5,5],['hits of Nope>0']);
  assert.equal(failed.status,3,failed.all);
  assert.match(failed.all,/no transaction is named "Nope"\. Seen: Get order\..*optional: true/s);
  const optional=await replay(w,[5,5],[{...rule,optional:true}]);
  assert.equal(optional.status,0,optional.all);
  const notice=await replay(w,[5,5],['hits of Nope>0, continue as non-failed']);
  assert.equal(notice.status,0,notice.all);
  const managed=await w.run(['plan.json'],{MAXOPERF_RUN_ID:'run-1'});
  assert.equal(managed.status,0,managed.all);
  w.write('plan.json',readFileSync(join(w.dir,'plan.json'),'utf8').replace(', continue as non-failed',''));
  const worker=await w.run(['plan.json'],{MAXOPERF_RUN_ID:'run-1'});
  assert.equal(worker.status,0,'one runner of several only warns\n'+worker.all);
  assert.match(worker.all,/no transaction is named "Nope"/);
});

const invalid=join(fixtures,'invalid-journeys');
const problems=JSON.parse(readFileSync(join(invalid,'expected.json'),'utf8'));
function copyInvalid(w){
  cpSync(invalid,w.dir,{recursive:true});
  for(const name of readdirSync(w.dir,{recursive:true}).filter(name=>name.endsWith('.yaml')))
    writeFileSync(join(w.dir,name),readFileSync(join(w.dir,name),'utf8').replaceAll('127.0.0.1:9',w.base.slice(7)));
}

test('AC4 invalid files agree',{timeout:130000},async t=>{
  const w=await workspace(t);
  copyInvalid(w);
  for(const [name,{code,line,column,message}] of Object.entries(problems)){
    if(code==='comment_cut'||code==='invalid_profile')continue;
    w.seen.length=0;
    const offline=await Promise.all(['check','plan','compile'].map(command=>w.run([command,name])));
    assert.equal(w.seen.length,0,name);
    const running=await w.run(['run',name,'--frozen']);
    for(const result of [...offline,running]){
      assert.ok(result.all.includes(':'+line+':'+column),name+'\n'+result.all);
      assert.ok(result.all.replace(/\s+/g,' ').includes(message),name+'\n'+result.all);
    }
    for(const result of offline)assert.equal(result.status,1,name+'\n'+result.all);
    if(code==='invalid_request'){assert.equal(running.status,1,name);assert.equal(w.seen.length,0,name);}
    // A browser step already stopped a run for an unknown key, and still does.
    if(name==='browser-key.yaml'){assert.notEqual(running.status,0,running.all);assert.equal(w.seen.length,0,name);}
    if(name==='misindented-method.yaml'){
      assert.equal(running.status,0,running.all);
      assert.match(running.all,/will be an error in the next minor release/);
      assert.deepEqual(w.seen,['GET /']);
    }
  }
});

test('AC5 comment and profile',{timeout:90000},async t=>{
  const w=await workspace(t);
  copyInvalid(w);
  for(const name of ['comment-cut.yaml','comment-cut-short.yaml']){
    const result=await w.run(['check',name]);
    assert.ok(result.all.includes(problems[name].message),result.all);
  }
  assert.equal((await w.run(['check','comment-cut.yaml'])).status,0,'a warning alone is no error');
  const compiled=await w.run(['compile','comment-cut.yaml']);
  assert.ok(compiled.all.includes(problems['comment-cut.yaml'].message),compiled.all);
  w.seen.length=0;
  for(const command of ['check','plan','compile','run','ci']){
    const result=await w.run(command==='ci'?['ci','--tests','profile-execution.yaml']:[command,'profile-execution.yaml']);
    assert.notEqual(result.status,0,command);
    assert.match(result.all+allFiles(join(w.dir,'.miniperf')),/Profiles set config values only\. Move execution out of the profile\./,command);
  }
  assert.equal(w.seen.length,0);
});

test('AC6 reasons',{timeout:90000},async t=>{
  const w=await workspace(t);
  const closed=createServer();
  await new Promise(done=>closed.listen(0,'127.0.0.1',done));
  const port=closed.address().port;
  await new Promise(done=>closed.close(done));
  w.write('shop.yaml',journey({
    value:stateRule(w.base+'/o'),
    status:request('Wrong status',w.base+'/o',{status:201}),
    text:request('Body text',w.base+'/o',{assert:{contains:'all good'}}),
    refused:request('Refused','http://127.0.0.1:'+port+'/x'),
    slow:request('Too slow',w.base+'/o',{timeout:'1ms'}),
  }));
  const result=await w.run(['run','shop.yaml']);
  assert.equal(result.status,1,result.all);
  for(const block of [
    /✗ Get order {3}shop\.yaml:\d+\n {2}GET \S+\/o → 200 in \d+ ms\n {2}\$\.state {2}expected "confirmed", got "pending"/,
    /✗ Wrong status .*\n.*\n {2}status {2}expected 201, got 200/,
    /✗ Body text .*\n.*\n {2}body {2}expected "all good", got "/,
    /✗ Refused .*\n.*\n {2}connection refused/,
    /✗ Too slow .*\n.*\n {2}.*timed out/,
  ])assert.match(result.stdout,block);
  if(!chrome)return t.diagnostic('browser part skipped: set MINIPERF_TEST_CHROME');
  const page=step=>({browser:{name:'chrome',executablePath:chrome,headless:true,timeout:'2s'},steps:[{go:w.base+'/page'},step]});
  w.write('web.yaml',journey({
    text:page({label:'Total',assertText:{selector:'#total',expected:'confirmed'}}),
    gone:page({label:'Missing',click:'#absent'}),
  }));
  const web=await w.run(['run','web.yaml','--trust-tools']);
  assert.equal(web.status,1,web.all);
  assert.match(web.stdout,/✗ Total .*\n {2}assertText #total.*\n {2}#total {2}expected "confirmed", got "pending"/);
  assert.match(web.stdout,/✗ Missing .*\n {2}click #absent.*\n {2}.*not found/);
});

test('AC7 no secrets',{timeout:120000},async t=>{
  const w=await workspace(t);
  const env={API_KEY:'DECLAREDSECRET-4815'};
  const hidden=[env.API_KEY,'SENSITIVE-VALUE-99','PW-SERVER-42'];
  const login={request:{url:w.base+'/login','extract-jsonpath':{session:{jsonpath:'$.session',sensitive:true}}}};
  const echo=(label,headers,jsonpath='$.echo')=>({steps:[login,{label,request:{url:w.base+'/o',headers,
    'assert-jsonpath':[{jsonpath,'expected-value':'guess'}]}}]});
  w.write('shop.yaml',journey({declared:echo('Declared',{'x-key':'${secret.API_KEY}'}),
    sensitive:echo('Sensitive',{'x-session':'${session}'}),password:echo('Password',{},'$.password')}));
  const clean=(text,where)=>{for(const value of hidden)assert.ok(!text.includes(value),value+' in '+where+'\n'+text.slice(0,2000));};
  const local=await w.run(['run','shop.yaml','--secret','API_KEY'],env);
  assert.equal(local.status,1,local.all);
  assert.match(local.stdout,/\$\.password {2}expected \[redacted\], got \[redacted\]/);
  for(const label of ['Declared','Sensitive','Password'])assert.match(local.all,new RegExp('✗ '+label+' '));
  clean(local.all,'the terminal');
  const directory=lastRun(w.dir);
  for(const args of [['--plain'],[],['--html','report.html']]){
    const result=await w.run(['inspect',...args]);
    assert.equal(result.status,0,result.all);
    clean(result.all,'inspect '+args.join(' '));
  }
  clean(readFileSync(join(w.dir,'report.html'),'utf8'),'the HTML report');
  clean(allFiles(directory),'the results');
  for(const args of [[],['--json']]){
    const result=await w.run(['run','shop.yaml','--secret','API_KEY',...args],{...env,CI:'true'});
    clean(result.all,'CI output');
    assert.ok(!result.all.includes('"pending"'),'CI output holds no response value\n'+result.all);
  }
  const ci=await w.run(['ci','--tests','shop.yaml','--env','API_KEY','--format','junit,sarif','--output','reports'],env);
  clean(ci.all+allFiles(join(w.dir,'reports'))+allFiles(join(w.dir,'.miniperf')),'ci');
});

test('AC8 summary',{timeout:180000},async t=>{
  const w=await workspace(t);
  w.write('shop.yaml',journey({shop:stateRule(w.base+'/o')},{reporting:[{module:'passfail',criteria:[
    {subject:'fail',condition:'>',threshold:0,stop:false},{subject:'hits',condition:'<',threshold:1,stop:false},
    {subject:'p100',label:'never',condition:'>',threshold:'1s',stop:false}]}]}));
  const failed=await w.run(['run','shop.yaml']);
  assert.match(failed.stdout,/Failure criteria\n {2}Result +Fails when +Actual\n {2}FAILED +fail > 0 +\d.*\n {2}ok +hits < 1 +1\n {2}FAILED +p100 of never > 1s +no data\n/);
  assert.deepEqual(summaryOf(w.dir).criteria.map(row=>row.status),['failed','ok','failed']);
  assert.equal(summaryOf(w.dir).failures.length,1);
  const workload=await replay(w,[5,5,5],['hits<1','avg-rt>1s']);
  assert.equal(workload.status,0,workload.all);
  assert.match(workload.stdout,/ok +hits < 1 +3\n {2}ok +avg-rt > 1s +5 ms\n/);
  // Under 20 samples: no percentiles and no histogram. JSON keeps them.
  assert.doesNotMatch(workload.stdout.slice(workload.stdout.indexOf('── Result')),/p50|p95|p99|Latency distribution/);
  assert.match((await w.run(['inspect'])).stdout,/"p95/i);
  const larger=await replay(w,Array(20).fill(5),['hits<1']);
  assert.match(larger.stdout.slice(larger.stdout.indexOf('── Result')),/p95/,larger.all);
});

test('AC9 inspect',{timeout:120000},async t=>{
  const w=await workspace(t);
  const none=await w.run(['inspect']);
  assert.equal(none.status,2);
  assert.match(none.all,/No run found here\./);
  w.write('load/shop.yaml',journey({shop:stateRule(w.base+'/o')},failRule));
  const first=await w.run(['run','load/shop.yaml']);
  assert.equal(first.status,1,first.all);
  const directory=lastRun(w.dir);
  assert.ok(directory.startsWith(join(w.dir,'load')),directory);
  const json=JSON.parse((await w.run(['inspect'])).stdout);
  assert.equal(json.run.failures[0].step,'Get order');
  assert.equal(json.run.criteria[0].status,'failed');
  const text=await w.run(['inspect','--plain']);
  assert.equal(text.status,0,text.all);
  assert.match(text.stdout,/✗ Get order {3}shop\.yaml:\d+[\s\S]*Failure criteria\n[\s\S]*FAILED +fail > 0/);
  if(process.platform!=='win32'){
    const screen=spawnSync('python3',[join(fixtures,'terminal-hold-pty.py'),process.execPath,cli,'inspect'],{cwd:w.dir,encoding:'utf8',timeout:60000,
      input:JSON.stringify({columns:120,rows:40,steps:[{expect:['Get order','1 of 1 criteria failed'],key:'q'}]}),
      env:{PATH:process.env.PATH,HOME:w.dir,TERM:'xterm-256color',LANG:'C.UTF-8'}});
    assert.equal(screen.status,0,screen.stderr);
  }
  assert.equal((await w.run(['run','load/shop.yaml'])).status,1);
  const compared=await w.run(['inspect','--compare']);
  assert.equal(compared.status,0,compared.all);
  assert.match(compared.stdout,/before +now +change\n[\s\S]*p95 Get order/);
  const named=await w.run(['inspect','--compare',directory]);
  assert.equal(named.status,0,named.all);
  assert.match(named.stdout,/p99 Get order/);
});

test('AC10 ci',{timeout:120000},async t=>{
  const w=await workspace(t);
  w.write('tests/step.yaml',journey({shop:stateRule(w.base+'/o')},{version:1}));
  w.write('tests/criterion.yaml',journey({shop:request('Home',w.base+'/o')},
    {version:1,reporting:[{module:'passfail',criteria:[{subject:'hits',condition:'>',threshold:0,stop:false}]}]}));
  w.write('tests/load.yaml','execution:\n- scenario: a\nscenarios:\n  a:\n    requests: ['+w.base+'/o]\n');
  const result=await w.run(['ci','--tests','tests/*','--format','junit,sarif','--output','reports']);
  assert.equal(result.status,3,result.all);
  assert.match(result.stdout,/fail\(1\) tests\/step\.yaml/);
  assert.match(result.stdout,/fail\(3\) tests\/criterion\.yaml/);
  assert.match(result.stdout,/skip\S* tests\/load\.yaml.*workload file/);
  const junit=readFileSync(join(w.dir,'reports/ci.junit.xml'),'utf8');
  assert.match(junit,/Get order/);assert.match(junit,/\$\.state/);assert.match(junit,/hits &gt; 0/);
  const notes=JSON.parse(readFileSync(join(w.dir,'reports/annotations.json'),'utf8'));
  const step=notes.find(note=>note.file==='tests/step.yaml');
  assert.ok(step.line>1,JSON.stringify(step));
  assert.match(step.message,/Get order.*\$\.state/s);
  assert.match(readFileSync(join(w.dir,'reports/sarif.json'),'utf8'),/startLine/);
  // A failed check alone exits 1, as `run` does. A breached criterion alone exits 3.
  for(const [name,status] of [['step',1],['criterion',3]]){
    const only=await w.run(['ci','--tests','tests/'+name+'.yaml','--output','only']);
    assert.equal(only.status,status,only.all);
  }
});

// test/inspect-html.test.mjs covers the other verdicts, light and print.
test('AC11 report',{timeout:120000},async t=>{
  const w=await workspace(t);
  const report=async(name,project)=>{
    w.write(name+'.yaml',project);
    await w.run(['run',name+'.yaml']);
    const made=await w.run(['inspect','--html',name+'.html']);
    assert.equal(made.status,0,made.all);
    return readFileSync(join(w.dir,name+'.html'),'utf8');
  };
  const failed=await report('failed',journey({shop:stateRule(w.base+'/o')},failRule));
  const plain=await report('plain',journey({shop:request('Home',w.base+'/o')}));
  assert.match(failed,/>Failed</);assert.match(failed,/\$\.state/);assert.match(failed,/fail &gt; 0/);
  assert.match(plain,/>Passed</);assert.match(plain,/No failure criteria/);
  for(const html of [failed,plain]){
    assert.doesNotMatch(html,/<script|<link|<iframe|<img|\ssrc=|url\(|@import|href="https?:/i);
    assert.match(html,/name="viewport"/);assert.match(html,/prefers-color-scheme:dark/);
  }
  const again=await w.run(['inspect','--html','plain.html']);
  assert.notEqual(again.status,0,'an existing file needs --force');
  assert.equal((await w.run(['inspect','--html','plain.html','--force'])).status,0);
  if(!chrome)return t.diagnostic('browser part skipped: set MINIPERF_TEST_CHROME');
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch({executablePath:chrome});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:800},colorScheme:'dark',offline:true});
  const page=await context.newPage(),asked=[];
  page.on('request',item=>asked.push(item.url()));
  const url=pathToFileURL(join(w.dir,'failed.html')).href;
  await page.goto(url);
  assert.deepEqual(asked,[url]);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scroll on a phone');
  await page.keyboard.press('Tab');
  assert.notEqual(await page.evaluate(()=>document.activeElement.tagName),'BODY');
});
