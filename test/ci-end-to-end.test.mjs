// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,rmSync,cpSync,readFileSync,writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const exec=promisify(execFile);

// Built-CLI proof for `miniperf ci`: every scenario spawns dist/cli.js and changes exactly one condition.
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const demo=fileURLToPath(new URL('../examples/ci-demo/',import.meta.url));

async function demoEnv(t){
  const server=createServer((q,r)=>{r.statusCode=q.url.includes('fail=1')?500:200;r.end('{}');});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const root=mkdtempSync(join(process.env.TMPDIR||tmpdir(),'ci-e2e-'));
  t.after(()=>{server.closeAllConnections();server.close();rmSync(root,{recursive:true,force:true});});
  cpSync(demo,root,{recursive:true});
  const origin='http://127.0.0.1:'+server.address().port;
  const git=(...a)=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.test',...a],{cwd:root,stdio:'pipe'});
  // the toggle is a per-invocation env var; no fixture file is ever mutated to flip it
  // async spawn: the demo server lives in this process and must keep answering while the CLI runs
  const ci=async(args=[],fail='0')=>{
    try{const r=await exec(process.execPath,[cli,'ci','--env','CI_DEMO_ORIGIN','--env','CI_DEMO_FAIL',...args],
      {cwd:root,env:{...process.env,CI_DEMO_ORIGIN:origin,CI_DEMO_FAIL:fail}});return {code:0,out:r.stdout,err:r.stderr};}
    catch(e){return {code:e.code,out:e.stdout,err:e.stderr};}
  };
  const read=f=>readFileSync(join(root,f),'utf8');
  return {root,ci,git,read,origin};
}

// feature: commands/ci
// feature: cliFlags/format cliFlags/tests
test('1 healthy control: full run exits 0 with well-formed reports',async t=>{
  const d=await demoEnv(t);
  const r=await d.ci(['--format','junit,sarif','--output','out']);
  assert.equal(r.code,0,r.out+r.err);
  assert.match(r.out,/pass green\.yaml/);assert.match(r.out,/pass seeded\.yaml/);
  assert.match(d.read('out/ci.junit.xml'),/<testsuites/);
  assert.equal(JSON.parse(d.read('out/sarif.json')).version,'2.1.0');
  assert.deepEqual(JSON.parse(d.read('out/annotations.json')),[]);
  assert.ok(existsSync(join(d.root,'.miniperf/ci-baseline.json')));
});

test('2 seeded failures: a failed step exits 1 as an error, a criterion breach exits 3; neither is 0, baseline untouched',async t=>{
  const d=await demoEnv(t);
  assert.equal((await d.ci(['--output','out'])).code,0);
  const baseline=d.read('.miniperf/ci-baseline.json');
  const r=await d.ci(['--format','junit','--output','out'],'1');
  assert.equal(r.code,1);
  assert.match(r.out,/fail\(1\) seeded\.yaml/);assert.match(r.out,/pass green\.yaml/);
  const ann=JSON.parse(d.read('out/annotations.json'));
  assert.ok(ann.some(a=>a.file==='seeded.yaml'&&a.severity==='error'));
  assert.equal(d.read('.miniperf/ci-baseline.json'),baseline);
  assert.match(d.read('out/ci.junit.xml'),/<error message=/);
  // one new condition: a passfail criterion that cannot be met, with the healthy toggle
  writeFileSync(join(d.root,'breach.yaml'),'version: 1\nscenarios:\n  s:\n    steps:\n      - request: {url: "${env.CI_DEMO_ORIGIN}/health", status: 200}\n'+
    'reporting:\n  - module: passfail\n    criteria:\n      - {subject: hits, condition: ">=", threshold: 0, stop: false}\n');
  const breach=await d.ci(['--tests','breach.yaml','--format','junit','--output','out3']);
  assert.equal(breach.code,3,breach.out+breach.err);
  assert.match(d.read('out3/ci.junit.xml'),/<failure/);
  assert.ok(JSON.parse(d.read('out3/annotations.json')).some(a=>a.file==='breach.yaml'));
});

test('3 frozen drift exits 4, distinct from the failure code of scenario 2',async t=>{
  const d=await demoEnv(t);
  const failing=(await d.ci([],'1')).code;
  await exec(process.execPath,[cli,'compile','green.yaml'],{cwd:d.root});
  writeFileSync(join(d.root,'green.yaml'),d.read('green.yaml').replace('/health','/changed'));
  const r=await d.ci(['--frozen','--tests','green.yaml']);
  assert.equal(r.code,4,r.out+r.err);
  assert.ok(failing!==4&&failing!==0);
  assert.match(r.out,/fail\(4\) green\.yaml/);
});

// feature: cliFlags/since
test('4 + 5 selection: attributable change runs one file, unattributable change forces a full run with its reason',async t=>{
  const d=await demoEnv(t);
  d.git('init','-q','-b','main');d.git('add','.');d.git('commit','-qm','base');
  writeFileSync(join(d.root,'green.yaml'),d.read('green.yaml')+'      - request: {url: "${env.CI_DEMO_ORIGIN}/health?x=1", status: 200}\n');
  d.git('add','.');d.git('commit','-qm','touch green');
  const one=await d.ci(['--since','HEAD~1','--format','junit','--output','out']);
  assert.equal(one.code,0,one.out+one.err);
  assert.match(one.out,/skipped seeded\.yaml/);
  const xml=d.read('out/ci.junit.xml');
  assert.match(xml,/green\.yaml/);assert.doesNotMatch(xml,/seeded\.yaml/);
  mkdirSync(join(d.root,'ops'));writeFileSync(join(d.root,'ops/build.toml'),'x=1\n');
  d.git('add','ops');d.git('commit','-qm','ops');
  const full=await d.ci(['--since','HEAD~1','--format','junit','--output','out2']);
  assert.equal(full.code,0,full.out+full.err);
  assert.match(full.out,/ops\/build\.toml/);
  const xml2=d.read('out2/ci.junit.xml');
  assert.match(xml2,/green\.yaml/);assert.match(xml2,/seeded\.yaml/);
});

// feature: cliFlags/evidence cliFlags/quarantine cliFlags/unquarantine
test('6 + 7 quarantine: failure reported but exit 0; unquarantine refused below evidence, allowed at threshold',async t=>{
  const d=await demoEnv(t);
  assert.equal((await d.ci()).code,0);
  mkdirSync(join(d.root,'.miniperf'),{recursive:true});
  writeFileSync(join(d.root,'.miniperf/quarantine.json'),JSON.stringify([{id:'seeded.yaml',reason:'flaky',since:'2026-12-20'}]));
  const q=await d.ci(['--format','junit','--output','out'],'1');
  assert.equal(q.code,0,q.out+q.err);
  assert.match(q.out,/quarantined seeded\.yaml/);
  const xml=d.read('out/ci.junit.xml');
  assert.match(xml,/<skipped/);assert.doesNotMatch(xml,/<failure/);
  assert.notEqual((await d.ci(['--no-quarantine'],'1')).code,0);
  assert.equal((await d.ci()).code,0);
  const history=d.read('.miniperf/ci-history.json'),qfile=d.read('.miniperf/quarantine.json');
  assert.equal((await d.ci(['--unquarantine','seeded.yaml','--evidence','3'])).code,2);
  assert.equal(d.read('.miniperf/ci-history.json'),history);assert.equal(d.read('.miniperf/quarantine.json'),qfile);
  assert.equal((await d.ci()).code,0);assert.equal((await d.ci()).code,0);
  const ok=await d.ci(['--unquarantine','seeded.yaml','--evidence','3']);
  assert.equal(ok.code,0,ok.out+ok.err);
  assert.deepEqual(JSON.parse(d.read('.miniperf/quarantine.json')),[]);
});

test('8 baseline: an outcome that changes between two runs shows its delta',async t=>{
  const d=await demoEnv(t);
  assert.equal((await d.ci()).code,0);
  const r=await d.ci([],'1');
  assert.notEqual(r.code,0);
  assert.match(r.out,/baseline seeded\.yaml: pass -> fail/);
  assert.doesNotMatch(r.out,/baseline green\.yaml/);
});

// feature: commands/ci
test('reports carry the real reason for a failed check, a breached rule, an unreachable server and a refused file; workload files are listed',async t=>{
  const d=await demoEnv(t);
  mkdirSync(join(d.root,'shop'));
  const step=(url,extra='')=>'version: 1\nscenarios:\n  s:\n    steps:\n      - label: Get order\n        request: {url: "'+url+'"'+extra+'}\n';
  writeFileSync(join(d.root,'shop/check.yaml'),step(d.origin+'/health',', assert-jsonpath: [{jsonpath: $.state, expected-value: confirmed}]'));
  writeFileSync(join(d.root,'shop/rule.yaml'),step(d.origin+'/health')+'reporting:\n  - module: passfail\n    criteria:\n      - {subject: hits, condition: ">=", threshold: 1, stop: false}\n');
  const closed=createServer();closed.listen(0,'127.0.0.1');await once(closed,'listening');
  const port=closed.address().port;closed.close();
  writeFileSync(join(d.root,'shop/down.yaml'),step('http://127.0.0.1:'+port+'/'));
  writeFileSync(join(d.root,'shop/bad.yaml'),step(d.origin,', methd: GET'));
  writeFileSync(join(d.root,'shop/load.yaml'),'execution:\n  - {concurrency: 1, scenario: s}\nscenarios:\n  s: {requests: ["'+d.origin+'"]}\n');
  writeFileSync(join(d.root,'shop/compose.yaml'),'services:\n  web: {image: x}\n');
  const r=await d.ci(['--tests','shop/*.yaml','--format','junit,sarif','--output','out']);
  assert.equal(r.code,3,r.out+r.err);
  assert.match(r.out,/fail\(1\) shop\/check\.yaml/);assert.match(r.out,/fail\(1\) shop\/down\.yaml/);assert.match(r.out,/fail\(3\) shop\/rule\.yaml/);
  assert.match(r.out,/skipped shop\/load\.yaml: workload file\n/);assert.doesNotMatch(r.out,/compose/);
  const items=JSON.parse(d.read('out/annotations.json'));
  const of=name=>items.find(item=>item.file==='shop/'+name+'.yaml');
  assert.equal(of('check').message,'Get order: JSON value differs at $.state (expected "confirmed")',r.out+r.err);
  assert.equal(of('check').line,5);assert.ok(existsSync(join(d.root,of('check').file)));
  assert.match(of('rule').message,/^hits >= 1: 1$/);
  assert.match(of('down').message,/Get order: connection refused/);
  assert.match(of('bad').message,/methd/);assert.equal(of('bad').line,6);
  assert.match(d.read('out/ci.junit.xml'),/hits &gt;= 1: 1/);
  assert.match(d.read('out/sarif.json'),/"startLine": 5/);
});

test('a journey without version is found, and left out workload files are named',async t=>{
  const d=await demoEnv(t);
  writeFileSync(join(d.root,'plain.yaml'),'scenarios:\n  a:\n    steps:\n      - request: '+d.origin+'/\nexecution:\n  - {scenario: a, executor: http}\n');
  writeFileSync(join(d.root,'load.yml'),'execution:\n  - executor: k6\n    scenario: {script: checkout.js}\n');
  const found=await d.ci(['--tests','{plain,load}.{yaml,yml}']);
  assert.equal(found.code,0,found.out+found.err);
  assert.match(found.out,/pass plain\.yaml/);assert.match(found.out,/skipped load\.yml: workload file/);
  const none=await d.ci(['--tests','load.yml']);
  assert.equal(none.code,2,none.out+none.err);
  assert.match(none.err,/No MiniPerf project files match --tests load\.yml\. Left out as workload files, which ci does not run: load\.yml\. Run one with miniperf run FILE\./);
});
