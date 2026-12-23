import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {quickProject,saveQuickFile} from '../dist/journey/quick.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));

/** A loopback target that records each request and how many were open at once. */
async function target(t,status=()=>200){
  const seen=[];let open=0,peak=0;
  const server=createServer((req,res)=>{
    seen.push(req.url);peak=Math.max(peak,++open);
    setTimeout(()=>{open--;res.writeHead(status(req.url)).end('ok');},20);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  return {url:'http://127.0.0.1:'+server.address().port,port:server.address().port,seen,peak:()=>peak};
}
/** An empty folder and no PATH: no Java, no agent command, no account. */
function folder(t){
  const dir=mkdtempSync(join(tmpdir(),'quick run-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
async function miniperf(dir,args,extra={}){
  const home=dir+'-home';
  const child=spawn(process.execPath,[cli,...args],{cwd:dir,env:{PATH:'',HOME:home,XDG_CONFIG_HOME:home,TMPDIR:tmpdir(),...extra}});
  let stdout='',stderr='';
  child.stdout.on('data',chunk=>stdout+=chunk);
  child.stderr.on('data',chunk=>stderr+=chunk);
  const [code]=await once(child,'close');
  return {code,stdout,stderr,all:stdout+stderr};
}
const results=dir=>readdirSync(join(dir,'.miniperf','results'));
const quickFile=(dir,port,suffix='')=>join(dir,'.miniperf','quick','127.0.0.1-'+port+suffix+'.yaml');

test('the quick file is a normal journey with the chosen load',()=>{
  assert.equal(quickProject(['http://localhost:3000'],{users:10,duration:'30s'}),`# yaml-language-server: $schema=https://miniperf.io/schemas/journey-v1.json
version: 1
baseURL: http://localhost:3000
scenarios:
  quick:
    steps:
      - request: /
execution:
  - {scenario: quick, executor: http, concurrency: 10, duration: 30s}
reporting:
  - module: passfail
    criteria:
      - fail > 0%
`);
  const row=load=>/- \{scenario.*\}/.exec(quickProject(['http://localhost:3000'],load))[0];
  assert.equal(row({}),'- {scenario: quick, executor: http, concurrency: 1, iterations: 1}');
  assert.equal(row({users:4}),'- {scenario: quick, executor: http, concurrency: 4, duration: 30s}');
  assert.equal(row({duration:'5s'}),'- {scenario: quick, executor: http, concurrency: 1, duration: 5s}');
});

test('several URLs, queries, placeholders and other hosts are written as given',()=>{
  const text=quickProject(['http://a.test/cart?id=1&q=${x}','http://a.test//double','https://b.test/pay#top'],{});
  assert.match(text,/baseURL: http:\/\/a\.test\n/);
  assert.match(text,/- request: \/cart\?id=1&q=\$\$\{x\}\n      - request: http:\/\/a\.test\/\/double\n      - request: https:\/\/b\.test\/pay\n/);
});

test('the quick file is private and never replaces other content',async t=>{
  const dir=folder(t),urls=['http://localhost:3000'];
  const first=await saveQuickFile(urls,{},dir);
  assert.equal(first,join('.miniperf','quick','localhost-3000.yaml'));
  assert.equal(statSync(join(dir,first)).mode&0o777,0o600);
  assert.equal(await saveQuickFile(urls,{},dir),first);
  assert.equal(await saveQuickFile(urls,{users:2},dir),join('.miniperf','quick','localhost-3000-2.yaml'));
  assert.equal(await saveQuickFile(urls,{users:3},dir),join('.miniperf','quick','localhost-3000-3.yaml'));
  assert.equal(readFileSync(join(dir,first),'utf8'),quickProject(urls,{}));
});

test('refused command lines send nothing and write nothing',async t=>{
  const {url,port,seen}=await target(t),dir=folder(t);
  const local='127.0.0.1:'+port;
  for(const [args,message] of [
    [[local],'Add http:// or https:// to '+local+'.'],
    [['localhost:3000'],'Add http:// or https:// to localhost:3000.'],
    [['ftp://'+local],'Add http:// or https:// to '+local+'.'],
    [['http://me:hunter2@'+local],'Remove the user name and password from the URL. Put them in a secret and an auth block.'],
    [['me:hunter2@'+local],'Add http:// or https:// to '+local+'.'],
    [[url,'--users','0'],'--users must be a whole number from 1.'],
    [[url,'--users','1.5'],'--users must be a whole number from 1.'],
    [[url,'--duration','0'],'--duration must be longer than 0, for example 30s.'],
    [[url,'--duration','0s'],'--duration must be longer than 0, for example 30s.'],
    [[url,'--duration','soon'],'--duration must be longer than 0, for example 30s.'],
    [[url,'--users','2','--project-revision','a'.repeat(64)],'--users and --duration work only with a local journey that uses the built-in engine. Change the file instead.'],
    [[url,'--executor','k6'],'A URL runs on your machine with the built-in engine.'],
  ]){
    const run=await miniperf(dir,['run',...args]);
    assert.equal(run.code,1,run.all);
    assert.ok(run.stderr.includes(message),args.join(' ')+'\n'+run.stderr);
    assert.ok(!run.all.includes('hunter2'));
  }
  const plan=await miniperf(dir,['plan','--users','2']);
  assert.ok(plan.stderr.includes('--users and --duration work only with run.'),plan.stderr);
  assert.equal(seen.length,0);
  assert.equal(existsSync(join(dir,'.miniperf')),false);
});

// ---- URL runs. These need the text criterion `fail > 0%` in the project reader. ----

test('one command sends one request, names the file and passes',async t=>{
  const {url,port,seen}=await target(t),dir=folder(t);
  const run=await miniperf(dir,['run',url]);
  assert.equal(run.code,0,run.all);
  assert.deepEqual(seen,['/']);
  const saved=join('.miniperf','quick','127.0.0.1-'+port+'.yaml');
  assert.ok(run.stdout.startsWith('One request → '+url+'/ (add --users 10 --duration 30s for a load test)\n'+
    'Saved as '+saved+'. Edit it and run: miniperf run '+saved+'\n'),run.stdout);
  assert.equal(statSync(quickFile(dir,port)).mode&0o777,0o600);
  assert.equal(results(dir).length,1);
  assert.equal(existsSync(join(dir,'.miniperf','quick','.miniperf')),false);
});

test('users and duration drive the load, and inspect opens and compares quick runs',async t=>{
  const {url,seen,peak}=await target(t),dir=folder(t);
  const args=['run',url,'--users','3','--duration','1s'];
  const first=await miniperf(dir,args);
  assert.equal(first.code,0,first.all);
  assert.ok(first.stdout.startsWith('Load test: 3 users for 1s → '+url+'/\n'),first.stdout);
  assert.ok(seen.length>3,String(seen.length));
  assert.equal(peak(),3);
  const second=await miniperf(dir,args);
  assert.equal(second.code,0,second.all);
  assert.equal(results(dir).length,2);
  const last=await miniperf(dir,['inspect']);
  assert.equal(last.code,0,last.all);
  const compared=await miniperf(dir,['inspect','--compare']);
  assert.equal(compared.code,0,compared.all);
});

test('several URLs are requested in order, and a query stays out of the printed lines',async t=>{
  const {url,port,seen}=await target(t),dir=folder(t);
  const run=await miniperf(dir,['run',url+'/a',url+'/b?q=s3cret']);
  assert.equal(run.code,0,run.all);
  assert.deepEqual(seen,['/a','/b?q=s3cret']);
  assert.ok(run.stdout.startsWith('2 requests → '+url+'/a, '+url+'/b'),run.stdout);
  assert.ok(!run.all.split('\n').slice(0,2).join('\n').includes('s3cret'));
  assert.match(readFileSync(quickFile(dir,port),'utf8'),/request: \/b\?q=s3cret/);
});

test('a failing target exits 3',async t=>{
  const {url}=await target(t,()=>500),dir=folder(t);
  const run=await miniperf(dir,['run',url]);
  assert.equal(run.code,3,run.all);
});

// ---- --users and --duration for files. ----

const project=(url,execution,extra='')=>`version: 1
baseURL: ${url}
scenarios:
  shop:
    steps:
      - request: /
  other:
    steps:
      - request: /other
execution:
${execution}
${extra}`;
const one='  - {scenario: shop, executor: http, concurrency: 1, iterations: 1}';

// feature: cliFlags/users
// feature: cliFlags/duration
test('--users and --duration replace the load of a file',async t=>{
  const {url,seen,peak}=await target(t),dir=folder(t);
  writeFileSync(join(dir,'shop.yaml'),project(url,one));
  const run=await miniperf(dir,['run','shop.yaml','--users','3','--duration','1s']);
  assert.equal(run.code,0,run.all);
  assert.ok(seen.length>3,String(seen.length));
  assert.equal(peak(),3);
  // A long duration in the file must not survive in any reading of the project.
  seen.length=0;
  writeFileSync(join(dir,'long.yaml'),project(url,'  - {scenario: shop, executor: http, concurrency: 2, duration: 10m}'));
  const started=Date.now();
  const short=await miniperf(dir,['run','long.yaml','--duration','1s','--frozen']);
  assert.equal(short.code,0,short.all);
  assert.ok(Date.now()-started<60000);
  seen.length=0;
  writeFileSync(join(dir,'two.yaml'),project(url,one+'\n  - {scenario: other, executor: http}'));
  const chosen=await miniperf(dir,['run','two.yaml','--scenario','other','--users','2','--duration','500ms']);
  assert.equal(chosen.code,0,chosen.all);
  assert.ok(seen.length>0&&seen.every(path=>path==='/other'),seen.join());
});

test('a file that cannot take users and duration is refused before any request',async t=>{
  const {url,seen}=await target(t),dir=folder(t);
  const local='--users and --duration work only with a local journey that uses the built-in engine. Change the file instead.';
  const criteria='reporting:\n  - module: passfail\n    criteria:\n      - {subject: fail, condition: ">", threshold: "0%", stop: false}';
  const files={
    'two.yaml':project(url,one+'\n  - {scenario: other, executor: http}'),
    'same.yaml':project(url,one+'\n'+one),
    'strict.yaml':project(url,one+'\n  - {scenario: other, executor: http}',criteria),
    'driver.yaml':`version: 1
scenarios:
  shop:
    steps:
      - request: ${url}/
execution:
  - {scenario: shop, executor: http, driver: k6}`,
    'browser-driver.yaml':`version: 1
baseURL: ${url}
scenarios:
  shop:
    steps:
      - go: /
execution:
  - {scenario: shop, driver: playwright}`,
    'load.yaml':`version: 1
baseURL: ${url}
scenarios:
  shop:
    load: {protocolVus: 1}
    steps:
      - request: /`,
    'one.yaml':project(url,one),
  };
  for(const [name,text] of Object.entries(files))writeFileSync(join(dir,name),text);
  for(const [args,message,env] of [
    [['two.yaml'],'two.yaml has 2 execution rows. Choose one with --scenario NAME.'],
    [['same.yaml'],'same.yaml has 2 execution rows. Change concurrency and duration in the file.'],
    [['same.yaml','--scenario','shop'],'same.yaml has 2 execution rows. Change concurrency and duration in the file.'],
    [['strict.yaml'],'strict.yaml has 2 execution rows and failure criteria. Change concurrency and duration in the file.'],
    [['driver.yaml','--allow-generated'],local],
    [['browser-driver.yaml','--allow-generated'],local],
    [['load.yaml'],local],
    [['one.yaml','--executor','k6','--allow-generated'],local],
    [['one.yaml','--frozen','--project-revision','a'.repeat(64)],local],
    [['one.yaml'],local,{MAXOPERF_RUN_ID:'run',MAXOPERF_RUNNER_ID:'runner',MAXOPERF_SCENARIO_MANIFEST:join(dir,'none.json')}],
  ]){
    const run=await miniperf(dir,['run',...args,'--users','2'],env);
    assert.notEqual(run.code,0,run.all);
    assert.ok(run.stderr.includes(message),args.join(' ')+'\n'+run.stderr);
  }
  assert.equal(seen.length,0);
  assert.equal(existsSync(join(dir,'.miniperf')),false);
});

// ---- Workload files through run, check, plan and compile. ----

/** A small local tool in place of k6: it writes one request per run and ends as the script says. */
function tool(dir){
  const path=join(dir,'tool.cjs');
  writeFileSync(path,`#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2);
if(args[0]==='version'){console.log('k6 v0.54.0');return;}
fs.appendFileSync(${JSON.stringify(join(dir,'started'))},'x');
const script=fs.readFileSync(args.at(-1),'utf8');
const failed=script.includes('failing request');
const point=metric=>JSON.stringify({type:'Point',metric,data:{time:new Date().toISOString(),value:metric==='vus'?1:10,
  tags:{name:'home',status:failed?'500':'200',expected_response:String(!failed)}}})+'\\n';
fs.writeFileSync(args[args.indexOf('--out')+1].slice(5),['vus','http_reqs','http_req_duration'].map(point).join(''));
process.exitCode=script.includes('broken script')?17:0;
`,{mode:0o700});
  return path;
}
function workload(dir,name,script,extra=''){
  writeFileSync(join(dir,name+'.js'),'// '+script+'\n');
  writeFileSync(join(dir,name+'.yaml'),'modules:\n  k6: {path: '+JSON.stringify(tool(dir))+', downloadsDisabled: true}\n'+
    'execution:\n  - executor: k6\n    scenario: {script: '+name+'.js}\n'+extra);
  return name+'.yaml';
}
/** Times, ids and temporary names differ between two runs of one file. */
const stable=text=>text.replace(/^\d\d:\d\d:\d\d /gm,'').replace(/Test duration: [\d:]+/,'').replace(/\d{4}-\d\d-\d\d[ T_][\d:.,_-]+Z?|[\da-f]{8}-[\da-f-]{27}|\d+(\.\d+)? ?m?s\b|k6-[\w-]+|report-[\da-f]+\.html/g,'#');

test('run does with a script-only file what miniperf FILE does',async t=>{
  for(const [name,script,extra,code] of [
    ['passing','ok',' ',0],
    ['broken','broken script',' ',1],
    ['breach','failing request','reporting:\n  - module: passfail\n    criteria: [fail>0%]\n',3],
  ]){
    const runs=[];
    for(const command of [[],['run']]){
      const dir=folder(t),file=workload(dir,name,script,extra.trim()?extra:'');
      const run=await miniperf(dir,[...command,file],{PATH:process.env.PATH});
      assert.equal(run.code,code,command+' '+run.all);
      const made=readdirSync(dir).filter(entry=>!/\.(js|cjs|yaml)$/.test(entry)&&entry!=='started');
      assert.ok(existsSync(join(dir,'started')));
      runs.push({code:run.code,made:made.map(stable),stdout:stable(run.stdout.replaceAll(dir,'DIR'))});
    }
    assert.deepEqual(runs[1],runs[0]);
  }
});

test('journey options, plan and compile on a workload file start nothing and say what to do',async t=>{
  const dir=folder(t),file=workload(dir,'shop','ok');
  const only=' works only with journeys. shop.yaml is a workload file: ';
  for(const [args,message] of [
    [['run',file,'--users','2'],'--users'+only+'set execution.concurrency in it.'],
    [['run',file,'--duration=1s'],'--duration'+only+'set execution.hold-for in it.'],
    [['run','--frozen',file],'--frozen'+only+'remove --frozen.'],
    [['run',file,'--sample','1'],'--sample'+only+'remove --sample.'],
    [['run',file,'--json'],'--json'+only+'remove --json.'],
    [['plan',file],'shop.yaml is a workload file with no steps to plan or compile. Run it with: miniperf run shop.yaml'],
    [['compile',file],'shop.yaml is a workload file with no steps to plan or compile. Run it with: miniperf run shop.yaml'],
  ]){
    const run=await miniperf(dir,args,{PATH:process.env.PATH});
    assert.equal(run.code,1,run.all);
    assert.ok(run.stderr.includes(message),args.join(' ')+'\n'+run.stderr);
  }
  assert.equal(existsSync(join(dir,'started')),false);
});

test('check reads a script-only file with the workload lint, valid or not',async t=>{
  const dir=folder(t),file=workload(dir,'shop','ok');
  const good=await miniperf(dir,['check',file]);
  assert.equal(good.code,0,good.all);
  assert.match(good.stdout,/OK .*shop\.yaml is a workload file/);
  writeFileSync(join(dir,'bad.yaml'),'execution:\n  - executor: k6\n    concurrency: many\n    scenario: nowhere\n');
  const bad=await miniperf(dir,['check','bad.yaml']);
  assert.equal(bad.code,1,bad.all);
  assert.match(bad.stdout,/bad\.yaml is a workload file/);
});

test('miniperf URL without Java points to miniperf run',async t=>{
  const {url}=await target(t),dir=folder(t);
  // A plain scenario in place of the ramp: no JMeter plugin to download before Java is looked for.
  writeFileSync(join(dir,'plain.yaml'),'scenarios:\n  plain:\n    requests: ['+url+'/]\n');
  const run=await miniperf(dir,['-o','execution=[{"concurrency":1,"iterations":1,"scenario":"plain"}]',url+'/shop/a','plain.yaml'],{MINIPERF_DISABLE_DOWNLOADS:'1'});
  assert.notEqual(run.code,0,run.all);
  assert.ok(run.all.includes('Java 8 or newer is required; install it or configure javaPath'),run.all);
  assert.ok(run.stderr.includes('To test a URL without Java: miniperf run '+url+'/shop/a\n'),run.all);
});

test('plan of an HTTP project names no browser, fills config in addresses and keeps secrets as references',async t=>{
  const {url,seen}=await target(t),dir=folder(t);
  writeFileSync(join(dir,'shop.yaml'),'version: 1\nconfig: {origin: "'+url+'", key: "${secret.KEY}"}\nbaseURL: ${config.origin}\n'+
    'scenarios:\n  shop:\n    steps:\n      - request: /cart?key=${secret.KEY}\n      - request: ${config.origin}/${config.key}/pay\n');
  const run=await miniperf(dir,['plan','shop.yaml']);
  assert.equal(run.code,0,run.all);
  assert.match(run.stdout,/shop · 2 steps · 1 user × 1 iteration · HTTP journey\n/);
  assert.doesNotMatch(run.stdout,/chrom/i);
  assert.ok(run.stdout.includes('GET '+url+'/cart\n'),run.stdout);
  assert.ok(run.stdout.includes('GET '+url+'/${secret.KEY}/pay\n'),run.stdout);
  assert.ok(!run.all.includes('${config.'));
  assert.equal(seen.length,0);
});

test('a URL with a credential-like parameter is refused and nothing is written',async t=>{
  const dir=folder(t);
  for(const query of ['token=abc123','api_key=abc123','session=abc123']){
    const run=await miniperf(dir,['run','http://127.0.0.1:9/?'+query]);
    assert.equal(run.code,1,run.all);
    assert.match(run.stderr,/without credentials or sensitive parameters[\s\S]*miniperf secret set NAME[\s\S]*\$\{secret\.NAME\}/);
    assert.ok(!run.all.includes('abc123'),run.all);
  }
  assert.equal(existsSync(join(dir,'.miniperf')),false);
});

test('a missing project says what to run next',async t=>{
  const dir=folder(t);
  for(const command of ['run','compile','check','plan']){
    const run=await miniperf(dir,[command]);
    assert.equal(run.code,1,run.all);
    assert.match(run.stderr,/No miniperf\.yaml here\. Run: miniperf init, or miniperf run URL/);
  }
  const host=await miniperf(dir,['run','example.com']);
  assert.match(host.stderr,/No file example\.com\. For an address add https:\/\/: miniperf run https:\/\/example\.com/);
  assert.match((await miniperf(dir,['run','gone.yaml'])).stderr,/ENOENT.*gone\.yaml/);
});

test('an option value before no file name does not hide miniperf.yaml of a workload',async t=>{
  const dir=folder(t);
  workload(dir,'miniperf','ok');
  for(const args of [['run','-o','settings.artifacts-dir=art'],['run','-l','x.log']]){
    const run=await miniperf(dir,args,{PATH:process.env.PATH});
    assert.doesNotMatch(run.all,/Unknown option/);
  }
});
