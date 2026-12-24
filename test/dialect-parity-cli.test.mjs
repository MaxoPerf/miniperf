// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

const cli=resolve('dist/cli.js');
const run=(cwd,...args)=>promisify(execFile)(process.execPath,[cli,...args],{cwd,timeout:60_000}).then(
  r=>({code:0,...r}),e=>({code:e.code,stdout:e.stdout??'',stderr:e.stderr??''}));

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'miniperf-dialects-'));
  const hits=[];
  const server=createServer((q,r)=>{hits.push(`${q.method} ${q.url}`);r.statusCode=q.url==='/bad'?500:200;r.end('ok');});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${server.address().port}`;
  // Legacy dialect: an external command that asserts on the response. Native dialect: a v1 step project.
  const legacy=async path=>{
    await writeFile(join(dir,'req.cjs'),`fetch(${JSON.stringify(base+path)}).then(r=>{if(r.status!==200)process.exit(3)})\n`);
    await writeFile(join(dir,'legacy.yml'),stringify({settings:{'artifacts-dir':join(dir,'art-l'),'check-updates':false},
      execution:[{executor:'external',cmdline:`"${process.execPath}" req.cjs`}]}));
  };
  const native=path=>writeFile(join(dir,'native.yml'),stringify({version:1,
    scenarios:{s:{steps:[{request:{url:base+path,status:200}}]}}}));
  return {dir,hits,legacy,native};
}

test('both dialects send the same request to the target and agree on exit status for a good target',async t=>{
  const {dir,hits,legacy,native}=await fixture(t);
  await legacy('/good');await native('/good');
  const l=await run(dir,'legacy.yml');
  assert.equal(l.code,0,l.stdout+l.stderr);
  const n=await run(dir,'native.yml');
  assert.equal(n.code,0,n.stdout+n.stderr);
  assert.deepEqual(hits,['GET /good','GET /good']);
});

test('both dialects fail with a non-zero exit status and still reach the target for a failing target',async t=>{
  const {dir,hits,legacy,native}=await fixture(t);
  await legacy('/bad');await native('/bad');
  const l=await run(dir,'legacy.yml');
  const n=await run(dir,'native.yml');
  assert.notEqual(l.code,0,'legacy run must fail when the command fails');
  assert.notEqual(n.code,0,'native run must fail on an unexpected status');
  assert.deepEqual(hits,['GET /bad','GET /bad']);
});

test('both dialects reject an unreadable project before any traffic, with a diagnostic and non-zero exit',async t=>{
  const {dir,hits}=await fixture(t);
  await writeFile(join(dir,'legacy.yml'),'execution: [unterminated');
  await writeFile(join(dir,'native.yml'),'version: 1\nscenarios: [unterminated');
  for(const file of ['legacy.yml','native.yml','missing.yml']){
    const r=await run(dir,file);
    assert.notEqual(r.code,0,file);
    assert.match(r.stdout+r.stderr,/\S/,`${file} must say why it failed`);
  }
  assert.deepEqual(hits,[]);
});

test('both dialects name an undefined scenario and send nothing',async t=>{
  const {dir,hits}=await fixture(t);
  await writeFile(join(dir,'legacy.yml'),stringify({settings:{'artifacts-dir':join(dir,'art-l'),'check-updates':false},execution:[{scenario:'absent'}]}));
  await writeFile(join(dir,'native.yml'),stringify({version:1,execution:[{scenario:'absent'}],scenarios:{s:{steps:[{request:{url:'http://127.0.0.1:1/',status:200}}]}}}));
  for(const file of ['legacy.yml','native.yml']){
    const r=await run(dir,file);
    assert.equal(r.code,1,file);
    assert.match(r.stdout+r.stderr,/'absent'|"absent"/,file);
  }
  assert.deepEqual(hits,[]);
});

const requests=[{method:'POST',url:'http://127.0.0.1:9/a',headers:{'X-A':'1'},body:'hi'},{url:'http://127.0.0.1:9/b'}];
const legacyProject=(execution,list=requests)=>stringify({settings:{'artifacts-dir':'art','check-updates':false},
  execution:[{scenario:'shop',executor:'k6',...execution}],scenarios:{shop:{requests:list}}});
const nativeProject=(execution,list=requests)=>stringify({version:1,execution:[{scenario:'shop',...execution}],
  scenarios:{shop:{steps:list.map(request=>({request}))}}});

test('both dialects plan the same users, iterations and requests for the same project',async t=>{
  const {dir}=await fixture(t);
  const execution={concurrency:3,iterations:2};
  await writeFile(join(dir,'legacy.yml'),legacyProject(execution));
  await writeFile(join(dir,'native.yml'),nativeProject(execution));
  await run(dir,'legacy.yml','-o','modules.k6.path=absent-k6');
  const legacy=JSON.parse(await readFile(join(dir,'art','effective.json'),'utf8'));
  const native=await run(dir,'plan','native.yml','--json');
  assert.equal(native.code,0,native.stderr);
  const [planned]=JSON.parse(native.stdout).scenarios;
  const [item]=legacy.execution;
  assert.deepEqual([planned.name,planned.concurrency,planned.iterations,planned.steps],
    [item.scenario,item.concurrency,item.iterations,legacy.scenarios.shop.requests.length]);
});

test('both dialects plan the same ramp-up and total duration',async t=>{
  const {dir}=await fixture(t);
  const execution={concurrency:4,'ramp-up':'2s','hold-for':'3s'};
  await writeFile(join(dir,'legacy.yml'),legacyProject(execution));
  await writeFile(join(dir,'native.yml'),nativeProject(execution));
  await run(dir,'legacy.yml','-o','modules.k6.path=absent-k6');
  const [item]=JSON.parse(await readFile(join(dir,'art','effective.json'),'utf8')).execution;
  const native=await run(dir,'plan','native.yml','--json');
  assert.equal(native.code,0,native.stderr);
  const [planned]=JSON.parse(native.stdout).scenarios;
  const ms=value=>Number(/^(\d+)s$/.exec(value)[1])*1000;
  assert.deepEqual([planned.concurrency,planned.rampMs,planned.durationMs],
    [item.concurrency,ms(item['ramp-up']),ms(item['ramp-up'])+ms(item['hold-for'])]);
});

test('both dialects send the same method, path, declared headers and body',{skip:!process.env.MINIPERF_K6_PATH&&'requires MINIPERF_K6_PATH'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-dialect-wire-'));
  const hits=[];
  const server=createServer((q,r)=>{let body='';q.on('data',c=>body+=c);q.on('end',()=>{
    hits.push([q.method,q.url,q.headers['x-a']??null,q.headers['content-type']??null,body]);r.end('ok');});});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const base=`http://127.0.0.1:${server.address().port}`;
  const list=[{method:'POST',url:base+'/a?q=1',headers:{'X-A':'1','Content-Type':'application/json'},body:'{"k":"v"}'},
    {method:'PUT',url:base+'/b',headers:{'X-A':'2'},body:'hi'},{url:base+'/c'}];
  await writeFile(join(dir,'legacy.yml'),legacyProject({iterations:1,concurrency:1},list));
  await writeFile(join(dir,'native.yml'),nativeProject({iterations:1,concurrency:1},list));
  const sent={};
  for(const file of ['legacy.yml','native.yml']){
    const r=await run(dir,file);
    assert.equal(r.code,0,file+': '+r.stdout+r.stderr);
    sent[file]=hits.splice(0);
  }
  assert.equal(sent['legacy.yml'].length,3);
  // The one known difference: a native step follows fetch and labels an untyped string body; k6 does not.
  const expected=structuredClone(sent['legacy.yml']);
  assert.equal(expected[1][3],null);
  expected[1][3]='text/plain;charset=UTF-8';
  assert.deepEqual(sent['native.yml'],expected);
});

// The reference refuses a local run with nothing to execute; an empty run must not report COMPLETED.
test('a local run with no execution and no service fails and says what is missing',async t=>{
  const {dir}=await fixture(t);
  await writeFile(join(dir,'empty.yml'),stringify({settings:{'artifacts-dir':join(dir,'art'),'check-updates':false},execution:[]}));
  for(const args of [['empty.yml'],['-o','settings.check-updates=false']]){
    const r=await run(dir,...args);
    assert.equal(r.code,1,r.stdout+r.stderr);
    assert.match(r.stdout+r.stderr,/No 'execution' is configured/);
    assert.doesNotMatch(r.stdout+r.stderr,/COMPLETED/);
  }
});

test('both dialects reject the same invalid input with status 1 and name the setting',async t=>{
  const {dir}=await fixture(t);
  for(const [label,execution,list,legacyMessage,nativeMessage] of [
    ['concurrency',{concurrency:-1,iterations:1},requests,/concurrency must be/,/concurrency must be/],
    ['unknown option',{extra:1,iterations:1},requests,/Unsupported execution options: extra/,/unsupported option extra/],
    ['missing URL',{iterations:1},[{}],/Request URL must be a string/,/at url/],
    ['method type',{iterations:1},[{url:'http://127.0.0.1:9/',method:5}],/Invalid request method/,/at method/],
    ['ramp-up',{iterations:1,'ramp-up':'abc'},requests,/ramp-up/,/rampUp/],
  ]){
    await writeFile(join(dir,'legacy.yml'),legacyProject(execution,list));
    await writeFile(join(dir,'native.yml'),nativeProject(execution,list));
    for(const [file,message] of [['legacy.yml',legacyMessage],['native.yml',nativeMessage]]){
      const result=await run(dir,file);
      assert.equal(result.code,1,label+' '+file);
      assert.match(result.stdout+result.stderr,message,label+' '+file);
    }
  }
});
