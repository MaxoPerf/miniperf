// tier: integration
// A load test goes on after a failed step, stops quietly at the end of its data and matches text by pattern.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readdir,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '../dist/journey/api.js';
import {parseProject} from '../dist/journey/project.js';
import {chooseCores} from '../dist/journey/cores.js';
import {parseSecretBindings,takePublicEnv,takeTunnelOrigins} from '../dist/journey/managed.js';

const cli=resolve('dist/cli.js');

// `answer(path,n)` returns a status, or {status,body}. Every path counts its hits.
async function fixture(t,{steps,execution={iterations:4,concurrency:2},criteria,answer=()=>200,extra={},files={}}){
  const dir=await mkdtemp(join(tmpdir(),'steps-load-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits={};
  const server=createServer((req,res)=>{
    const n=hits[req.url]=(hits[req.url]??0)+1,got=answer(req.url,n);
    const {status,body}=typeof got==='number'?{status:got,body:'ok'}:got;
    res.writeHead(status).end(body);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  for(const [name,text] of Object.entries(files))await writeFile(join(dir,name),text);
  const file=join(dir,'shop.yaml');
  const document={version:1,baseURL:'http://127.0.0.1:'+server.address().port,...extra,
    scenarios:{shop:{steps}},execution:[{scenario:'shop',executor:'http',...execution}],
    ...(criteria&&{reporting:[{module:'passfail',criteria}]})};
  await writeFile(file,stringify(document));
  return {dir,file,hits};
}
async function run(t,options,settings={}){
  const made=await fixture(t,options);
  const samples=[];
  try{made.report=await runJourney(made.file,{directory:join(made.dir,'out'),signal:t.signal,frozen:true,sample:s=>samples.push(s),...settings});made.code=0;}
  catch(error){made.error=error;made.code=error.exitCode??1;}
  made.samples=samples;
  return made;
}
const labelled=(transaction,path,extra={})=>({transaction,steps:[{label:transaction,request:{url:path,...extra}}]});
const middle=[labelled('login','/login'),labelled('boom','/boom',{status:200}),labelled('cart','/cart')];
const answer=url=>url==='/boom'?500:200;

// feature: executionKeys/onFailure
test('a failure in the middle: later transactions and iterations run, exit 0',async t=>{
  const got=await run(t,{steps:middle,answer,execution:{iterations:4,concurrency:2,onFailure:'next-transaction'}});
  assert.equal(got.code,0,got.error?.message);
  assert.deepEqual([got.hits['/login'],got.hits['/boom'],got.hits['/cart'],got.report.completed],[8,8,8,8]);
  // The failed transaction is a failed sample, and nothing skipped is counted as one.
  const failed=got.samples.filter(s=>s.outcome!=='passed');
  assert.deepEqual([...new Set(failed.map(s=>s.label))].sort(),['boom']);
  assert.equal(got.samples.filter(s=>s.sampleKind==='transaction'&&s.label==='cart'&&s.outcome==='passed').length,8);
});

test('the kebab-case spelling is the same, and without the option the user still ends',async t=>{
  const kebab=await run(t,{steps:middle,answer,execution:{iterations:4,concurrency:2,'on-failure':'next-transaction'}});
  assert.equal(kebab.code,0,kebab.error?.message);
  assert.equal(kebab.hits['/cart'],8);
  const plain=await run(t,{steps:middle,answer});
  assert.equal(plain.code,1);
  assert.equal(plain.hits['/cart']??0,0);
  const explicit=await run(t,{steps:middle,answer,execution:{iterations:4,concurrency:2,onFailure:'stop'}});
  assert.equal(explicit.code,1);
});

test('a failure criterion still decides the verdict',async t=>{
  const got=await run(t,{steps:middle,answer,criteria:['fail > 1%'],execution:{iterations:4,concurrency:2,onFailure:'next-transaction'}});
  assert.equal(got.code,3,got.error?.message);
  assert.equal(got.hits['/cart'],8);
});

test('a failure outside a transaction ends the iteration and the next one starts',async t=>{
  const got=await run(t,{steps:[{request:'/boom'},{request:'/cart'}],answer:url=>url==='/boom'?500:200,
    execution:{iterations:4,concurrency:2,onFailure:'next-transaction'}});
  assert.equal(got.code,0,got.error?.message);
  assert.deepEqual([got.hits['/boom'],got.hits['/cart']??0],[8,0]);
});

test('a timed run that fails at once is not called in a tight loop',async t=>{
  const got=await run(t,{steps:[labelled('boom','/boom')],answer:()=>500,execution:{concurrency:1,duration:'1s',onFailure:'next-transaction'}});
  assert.equal(got.code,0,got.error?.message);
  assert.ok(got.hits['/boom']<=12,String(got.hits['/boom']));
});

test('a variable that a failed step would have saved fails the next step clearly, and the run goes on',async t=>{
  const steps=[{transaction:'login',steps:[{request:{url:'/boom',status:200,extract:{token:{jsonpath:'$.token'}}}}]},
    {transaction:'use',steps:[{request:'/cart?token=${token}'}]}];
  const got=await run(t,{steps,answer,execution:{iterations:2,onFailure:'next-transaction'}});
  assert.equal(got.code,0,got.error?.message);
  assert.equal(got.hits['/cart?token=undefined']??0,0);
  assert.ok(got.samples.some(s=>s.label==='use'&&s.outcome!=='passed'));
});

const people='name;city\nann;a\nbob;b\ncat;c\ndan;d\neve;e\n';
const dataset={people:{file:'people.csv',allocation:'unique-per-iteration',exhaustion:'stop',delimiter:';'}};
const byName=[{request:'/p/${data.people.name}'}];

test('end of data: exactly one iteration per row, no failed sample, exit 0',async t=>{
  for(const cores of [undefined,2]){
    const got=await run(t,{steps:byName,files:{'people.csv':people},extra:{datasets:dataset},execution:{iterations:4,concurrency:2}},{cores,frozen:false});
    assert.equal(got.code,0,got.error?.message);
    assert.deepEqual(Object.keys(got.hits).sort(),['/p/ann','/p/bob','/p/cat','/p/dan','/p/eve'],'cores '+cores);
    assert.equal(got.report.completed,5,'cores '+cores);
    assert.equal(got.report.failed,0);
    if(cores===undefined)assert.equal(got.samples.filter(s=>s.outcome!=='passed').length,0);
  }
});

test('end of data without stop is still a start error, and a tab is a delimiter',async t=>{
  const refused=await run(t,{steps:byName,files:{'people.csv':people},extra:{datasets:{people:{...dataset.people,exhaustion:'error'}}},execution:{iterations:4,concurrency:2}},{frozen:false});
  assert.equal(refused.code,1);
  assert.match(refused.error.message,/needs 8 rows, found 5/);
  const tabbed=await run(t,{steps:byName,files:{'people.csv':people.replaceAll(';','\t')},extra:{datasets:{people:{...dataset.people,delimiter:'tab'}}},execution:{iterations:4,concurrency:2}},{frozen:false});
  assert.equal(tabbed.report.completed,5,tabbed.error?.message);
});

test('text by pattern: found, not found and negated',async t=>{
  const body=(url)=>({status:200,body:'welcome Ann, order 42'});
  const ok=await run(t,{steps:[{request:{url:'/a',assert:{matches:['welcome .*','order \\d+']}}}],answer:body,execution:{iterations:1}});
  assert.equal(ok.code,0,ok.error?.message);
  const miss=await run(t,{steps:[{request:{url:'/a',assert:{matches:['goodbye']}}}],answer:body,execution:{iterations:1}});
  assert.equal(miss.code,1);
  assert.match(miss.error.message,/unexpected body/);
  const not=await run(t,{steps:[{request:{url:'/a',assert:{matches:['welcome'],not:true}}}],answer:body,execution:{iterations:1}});
  assert.equal(not.code,1);
});

test('bad values name the option',async t=>{
  const row=extra=>`version: 1\nexecution:\n  - {scenario: s, executor: http, ${extra}}\nscenarios:\n  s:\n    steps:\n      - request: https://example.test/\n`;
  assert.throws(()=>parseProject(row('onFailure: carry-on'),'x.yaml'),/onFailure must be stop or next-transaction/);
  assert.throws(()=>parseProject(row('onFailure: stop, on-failure: stop'),'x.yaml'),/onFailure|on-failure/);
  assert.equal(parseProject(row('on-failure: next-transaction'),'x.yaml').plans[0].onFailure,'next-transaction');
  assert.equal(parseProject(row('onFailure: stop'),'x.yaml').plans[0].onFailure,undefined);
  const bad=async(spec,message)=>{
    const got=await run(t,{steps:byName,files:{'people.csv':people},extra:{datasets:{people:{file:'people.csv',...spec}}},execution:{iterations:1}},{frozen:false});
    assert.equal(got.code,1);
    assert.match(got.error.message,message);
  };
  await bad({delimiter:';;'},/delimiter must be one character/);
  await bad({delimiter:'"'},/delimiter must be one character/);
  await bad({exhaustion:'skip'},/Invalid dataset declaration/);
  const rows=await run(t,{steps:byName,extra:{datasets:{people:{rows:[{name:'a'}],delimiter:';'}}},execution:{iterations:1}},{frozen:false});
  assert.match(rows.error.message,/delimiter needs a file/);
  const pattern=parseProject(`version: 1\nscenarios:\n  s:\n    steps:\n      - request: {url: https://example.test/, assert: {matches: ['(']}}\n`,'x.yaml',undefined,undefined,undefined,false);
  assert.ok(pattern);
});

// feature: cliFlags/platform-run
test('--platform-run: needs a complete assignment, never with --frozen, and a resource grant stays reviewed',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'platform-run-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'a.yaml'),'version: 1\nscenarios:\n  s:\n    steps:\n      - request: http://127.0.0.1:9/\n');
  const call=(args,env={})=>new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:dir,env:{PATH:process.env.PATH,HOME:dir,...env}},
    (error,stdout,stderr)=>done({code:error?.code??0,text:stdout+stderr})));
  const noAssignment=await call(['run','a.yaml','--platform-run']);
  assert.equal(noAssignment.code,1);
  assert.match(noAssignment.text,/--platform-run with run, for a run that a platform started/);
  const assignment={MAXOPERF_RUN_ID:'r1',MAXOPERF_RUNNER_ID:'n1',MAXOPERF_SCENARIO_MANIFEST:join(dir,'m.json')};
  const frozen=await call(['run','a.yaml','--platform-run','--frozen'],assignment);
  assert.match(frozen.text,/without --frozen/);
  // Without the option every refusal stays.
  const reviewed=await call(['run','a.yaml'],{...assignment,MAXOPERF_PUBLIC_ENV:'{"A":"b"}'});
  assert.match(reviewed.text,/require an isolated frozen assignment/);
  const file=await call(['run','a.yaml'],{...assignment,MAXOPERF_PUBLIC_ENV_FILE:join(dir,'env.json')});
  assert.match(file.text,/MAXOPERF_PUBLIC_ENV_FILE needs --platform-run/);
});

test('--platform-run bindings: larger limits, a private file for config values, reviewed limits unchanged',async t=>{
  const secrets=Object.fromEntries(Array.from({length:200},(_,i)=>['S'+String(i).padStart(3,'0'),'v'+i]));
  const bytes=Buffer.from(JSON.stringify(secrets));
  assert.equal(Object.keys(parseSecretBindings(bytes,true)).length,200);
  assert.throws(()=>parseSecretBindings(bytes),/Invalid managed secret bindings/);
  const many=Buffer.from(JSON.stringify(Object.fromEntries(Array.from({length:4097},(_,i)=>['S'+String(i).padStart(4,'0'),'v']))));
  assert.throws(()=>parseSecretBindings(many,true),/Invalid managed secret bindings/);

  const dir=await mkdtemp(join(tmpdir(),'platform-env-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=Object.fromEntries(Array.from({length:100},(_,i)=>['C'+String(i).padStart(3,'0'),'x'.repeat(1000)]));
  const raw=JSON.stringify(config);
  assert.ok(raw.length>100*1000);
  const file=join(dir,'env.json');
  await writeFile(file,raw,{mode:0o600});
  process.env.MAXOPERF_PUBLIC_ENV_FILE=file;
  assert.deepEqual(takePublicEnv(true),config);
  await assert.rejects(stat(file),{code:'ENOENT'});
  assert.equal(process.env.MAXOPERF_PUBLIC_ENV_FILE,undefined);
  // A file that others can read is refused.
  await writeFile(file,raw,{mode:0o644});
  process.env.MAXOPERF_PUBLIC_ENV_FILE=file;
  assert.throws(()=>takePublicEnv(true),/Invalid managed public environment file/);
  // The reviewed limit stays 4,096 bytes.
  process.env.MAXOPERF_PUBLIC_ENV=raw;
  assert.throws(()=>takePublicEnv(false),/Invalid managed public environment/);
  process.env.MAXOPERF_TUNNEL_ORIGINS=JSON.stringify(Object.fromEntries(Array.from({length:100},(_,i)=>['t'+String(i).padStart(3,'0'),'https://t'+i+'.example.test'])));
  assert.deepEqual(Object.keys(takeTunnelOrigins(true)).length,100);
  process.env.MAXOPERF_TUNNEL_ORIGINS=JSON.stringify(Object.fromEntries(Array.from({length:100},(_,i)=>['t'+String(i).padStart(3,'0'),'https://t'+i+'.example.test'])));
  assert.throws(()=>takeTunnelOrigins(false),/Invalid managed tunnel origins/);
});

test('a managed run keeps one core, an ordinary run may use several',()=>{
  const bundle=parseProject('version: 1\nexecution:\n  - {scenario: s, executor: http, concurrency: 64, iterations: 2}\nscenarios:\n  s:\n    steps:\n      - request: https://example.test/\n','x.yaml');
  assert.throws(()=>chooseCores(bundle,{cores:2,managed:true}),/managed run/);
  assert.equal(chooseCores(bundle,{cores:2,managed:false}).count,2);
});

const chrome={skip:!process.env.MINIPERF_TEST_CHROME,timeout:120000};
test('browser: a failure in the middle skips the rest of its transaction and the next one runs',chrome,async t=>{
  const dir=await mkdtemp(join(tmpdir(),'steps-load-browser-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const seen=[];
  const server=createServer((req,res)=>{seen.push(req.url);res.setHeader('content-type','text/html');res.end('<h1>ok</h1>');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const file=join(dir,'shop.yaml');
  await writeFile(file,stringify({version:1,browser:{executablePath:process.env.MINIPERF_TEST_CHROME},baseURL:base,scenarios:{shop:{steps:[
    {transaction:'login',steps:[{go:'/login'}]},
    {transaction:'boom',steps:[{go:'/boom'},{wait:{css:'#missing',timeout:'1s'}},{go:'/never'}]},
    {transaction:'cart',steps:[{go:'/cart'}]}]}},
  execution:[{scenario:'shop',executor:'browser',iterations:2,concurrency:1,onFailure:'next-transaction'}]}));
  const samples=[];
  const report=await runJourney(file,{directory:join(dir,'out'),signal:t.signal,trustTools:true,frozen:true,sample:s=>samples.push(s)});
  assert.equal(report.completed,2);
  assert.equal(seen.filter(url=>url==='/cart').length,2);
  assert.ok(!seen.includes('/never'));
  assert.deepEqual([...new Set(samples.filter(s=>s.sampleKind==='transaction'&&s.outcome!=='passed').map(s=>s.label))],['boom']);
});

test('browser: a crashed browser ends its iteration and the next iteration opens a new one',{...chrome,skip:chrome.skip||process.platform==='win32'},async t=>{
  let crashed=false;
  const made=await fixture(t,{extra:{browser:{executablePath:process.env.MINIPERF_TEST_CHROME}},
    execution:{executor:'browser',iterations:3,concurrency:1,onFailure:'next-transaction'},
    steps:[{transaction:'login',steps:[{go:'/login'}]},{transaction:'cart',steps:[{go:'/cart'}]}],
    answer:url=>{
      if(url==='/cart'&&!crashed){crashed=true;execFileSync('pkill',['-KILL','-P',String(process.pid),'-f','chrome']);}
      return 200;
    }});
  const samples=[];
  const report=await runJourney(made.file,{directory:join(made.dir,'out'),signal:t.signal,trustTools:true,frozen:true,sample:s=>samples.push(s)});
  assert.equal(report.failedIterations,1);
  assert.equal(report.completed,2);
  assert.deepEqual(samples.filter(s=>s.sampleKind==='transaction').map(s=>s.label+' '+s.outcome),
    ['login passed','cart failed_error_code','login passed','cart passed','login passed','cart passed']);
});

test('preloaded code can tell which user the running code belongs to',async t=>{
  const made=await fixture(t,{steps:[labelled('login','/login')],execution:{iterations:4,concurrency:2}});
  const users=new Set();
  await runJourney(made.file,{directory:join(made.dir,'out'),signal:t.signal,frozen:true,
    sample:()=>users.add(globalThis[Symbol.for('miniperf.user')].getStore())});
  assert.deepEqual([...users].sort(),['w0-u1','w0-u2']);
});

test('the command of an installed package: a platform run on 2 cores with 200 secrets, 100 KiB of config values',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'platform-cores-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const seen=[];
  const server=createServer((req,res)=>{seen.push([req.headers['x-secret'],req.headers['x-config']]);res.end('ok');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const secrets=Object.fromEntries(Array.from({length:200},(_,i)=>['S'+String(i).padStart(3,'0'),'secret-value-'+i]));
  const config=Object.fromEntries(Array.from({length:100},(_,i)=>['C'+String(i).padStart(3,'0'),String(i%10).repeat(1000)]));
  const file=join(dir,'shop.yaml'),manifest=join(dir,'manifest.json'),envFile=join(dir,'env.json'),out=join(dir,'out');
  await writeFile(file,stringify({version:1,scenarios:{shop:{steps:[{request:{url:base+'/',
    headers:{'X-Secret':'${secret.S199}','X-Config':'${env.C099}'}}}]}},
  execution:[{scenario:'shop',executor:'http',concurrency:4,iterations:10}]}));
  await writeFile(manifest,JSON.stringify({version:1,scenarios:[{executor:'http',scenarioRef:'shop',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001'}]}));
  await writeFile(envFile,JSON.stringify(config),{mode:0o600});
  const run=(extra,flags)=>new Promise((done,fail)=>{
    const child=spawn(process.execPath,[cli,'run',file,'--json','--output',out,...flags],{cwd:dir,stdio:['ignore','pipe','pipe','pipe'],
      env:{PATH:process.env.PATH,HOME:dir,MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-1',MAXOPERF_SCENARIO_MANIFEST:manifest,
        MAXOPERF_SECRET_FD:'3',MAXOPERF_PUBLIC_ENV_FILE:envFile,...extra}});
    let text='';
    child.stdout.on('data',d=>{text+=d;});child.stderr.on('data',d=>{text+=d;});
    child.stdio[3].on('error',()=>{});
    child.stdio[3].end(JSON.stringify(secrets));
    child.on('error',fail);child.on('close',code=>done({code,text}));
  });
  // Without the option every refusal stays, and nothing is sent.
  const refused=await run({},['--frozen']);
  assert.notEqual(refused.code,0);
  assert.deepEqual(seen,[]);
  await writeFile(envFile,JSON.stringify(config),{mode:0o600});
  const done=await run({},['--platform-run','--cores','2']);
  assert.equal(done.code,0,done.text);
  assert.equal(JSON.parse(done.text).completed,40);
  assert.equal(seen.length,40);
  assert.ok(seen.every(([secret,value])=>secret==='secret-value-199'&&value==='9'.repeat(1000)));
  assert.ok(!done.text.includes('secret-value-199'));
  await assert.rejects(stat(envFile),{code:'ENOENT'});
  // The rows of every thread carry the executor and the scenario of the plan.
  const rows=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.ok(rows.length>0);
  assert.ok(rows.every(row=>row.executor==='http'&&row.scenario_ref==='shop'&&row.scenario_id==='scn-0000000001'),JSON.stringify(rows[0]));
});

test('a platform run combines a secret, a config value, a tunnel, body capture and a broker; a reviewed run refuses each',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'platform-combined-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const seen=[];
  const server=createServer((req,res)=>{seen.push([req.url,req.headers['x-secret'],req.headers['x-config'],req.headers['x-tunnel']]);if(req.url==='/fail'){res.writeHead(500).end('echo '+req.headers['x-secret']);return;}res.end('ok');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port,shop='https://shop.example.test';
  const file=join(dir,'shop.yaml'),manifestPath=join(dir,'manifest.json');
  await writeFile(file,stringify({version:1,scenarios:{shop:{steps:[{transaction:'a',steps:[{label:'a',request:{url:origin+'/a',headers:{'X-Tunnel':'${tunnel.shop}','X-Secret':'${secret.PASS}','X-Config':'${env.NAME}'}}}]},
    {transaction:'f',steps:[{label:'f',request:{url:origin+'/fail',status:200,headers:{'X-Secret':'${secret.PASS}'}}}]}]}},
    execution:[{scenario:'shop',executor:'http',concurrency:1,iterations:1,onFailure:'next-transaction'}]}));
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'http',scenarioRef:'shop',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001'}]}));
  const assignment={runId:'run-1',runnerId:'worker-1',manifestPath,captureErrorBodies:true,broker:{path:'/unused',handshake:'a'.repeat(64)}};
  const settings=(extra={})=>({directory:join(dir,'out'+Math.random()),signal:t.signal,secrets:{PASS:'sekret-pw-1'},env:{NAME:'n'},tunnels:{shop},...extra});
  // The same bindings without the option stay refused, one reviewed refusal after the other.
  for(const [name,change,message] of [
    ['capture, secret and tunnel',{},/Managed capture requires isolated frozen/],
    ['secret with a broker',{assignment:{...assignment,captureErrorBodies:false},tunnels:undefined,env:{}},/Managed secrets require isolated frozen/],
    ['tunnel without --frozen',{assignment:{...assignment,captureErrorBodies:false,broker:undefined},secrets:{},env:{},frozen:false},/Managed tunnel origins require isolated frozen/]])
    await assert.rejects(runJourney(file,settings({assignment,frozen:true,...change})),message,name);
  assert.deepEqual(seen,[]);
  const out=join(dir,'ran');
  const report=await runJourney(file,settings({directory:out,assignment:{...assignment,platformRun:true}}));
  assert.equal(report.completed,1);
  assert.deepEqual(seen,[['/a','sekret-pw-1','n',shop],['/fail','sekret-pw-1',undefined,undefined]]);
  // The failed exchange is kept without the secret, and no file holds it.
  let files=0;
  for(const name of await readdir(out,{recursive:true})){
    if(!(await stat(join(out,name))).isFile())continue;
    files++;
    assert.ok(!(await readFile(join(out,name))).includes('sekret-pw-1'),name);
  }
  assert.ok(files>0);
  // A resource grant is never part of a platform run.
  await assert.rejects(runJourney(file,settings({assignment:{...assignment,platformRun:true,resourceGrant:{origins:{shop},revision:'x'.repeat(64)}}})),/Invalid platform run/);
});

test('a user that ends on its own leaves the ramp pool open for the others',async()=>{
  const {journeyPool}=await import('../dist/journey/pool.js');
  const pacer={signal:new AbortController().signal,deadline:performance.now()+60000,control:{capabilities:[]},snapshot:()=>({})};
  const gates=[],retired=[];
  const pool=journeyPool(pacer,[0,1,2],3,(slot,first,retire)=>new Promise(done=>{
    gates[slot]=done;
    retire.addEventListener('abort',()=>{retired.push(slot);done();});
  }));
  const run=pool.run();
  let finished=false;
  run.then(()=>{finished=true;});
  await new Promise(done=>setTimeout(done,20));
  gates[0]();
  await new Promise(done=>setTimeout(done,20));
  assert.deepEqual(retired,[]);
  assert.equal(finished,false);
  gates[1]();gates[2]();
  await run;
  assert.deepEqual(retired,[]);
});
