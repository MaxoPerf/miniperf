// tier: integration
// A load test goes on after a failed step, stops quietly at the end of its data and matches text by pattern.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,stat,writeFile} from 'node:fs/promises';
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
  const many=Buffer.from(JSON.stringify(Object.fromEntries(Array.from({length:257},(_,i)=>['S'+String(i).padStart(3,'0'),'v']))));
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
