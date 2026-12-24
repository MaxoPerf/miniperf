// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,mkdirSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {applyQuarantine,unquarantine} from '../dist/journey/ci-report.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const exec=promisify(execFile);
const tmp=t=>{const d=mkdtempSync(join(process.env.TMPDIR||tmpdir(),'ci-quar-'));t.after(()=>rmSync(d,{recursive:true,force:true}));return d;};
const failing={exitCode:3,selection:{selected:['c.yml'],skipped:[],fullRun:true},perFile:[{file:'c.yml',exitCode:3,journeys:[{id:'c.yml',passed:false}]}]};

// integration feature: cliFlags/quarantine
test('applyQuarantine never changes the exit code for a quarantined id and keeps others blocking',()=>{
  const q=[{id:'c.yml',reason:'flaky',since:'2026-12-01'}];
  assert.equal(applyQuarantine(failing,q).exitCode,0);
  const two={...failing,perFile:[...failing.perFile,{file:'d.yml',exitCode:1,journeys:[{id:'d.yml',passed:false}]}]};
  assert.equal(applyQuarantine(two,q).exitCode,1);
  assert.equal(failing.exitCode,3);
});

const history=(n,outcome='pass')=>Array.from({length:n},(_,i)=>({id:'c.yml',outcome,at:'2026-12-0'+(i+1)}));
function setup(t,records){
  const d=tmp(t);
  const h=join(d,'history.json'),q=join(d,'quarantine.json');
  writeFileSync(h,JSON.stringify(records));
  writeFileSync(q,JSON.stringify([{id:'c.yml',reason:'flaky',since:'2026-12-01'}]));
  return {h,q};
}

// integration feature: cliFlags/unquarantine
test('unquarantine with insufficient evidence throws exit 2 and leaves files byte-identical',async t=>{
  const {h,q}=setup(t,[...history(1,'fail'),...history(3)]);
  const [hb,qb]=[readFileSync(h),readFileSync(q)];
  await assert.rejects(unquarantine('c.yml',5,h,q),e=>e.exitCode===2);
  assert.deepEqual(readFileSync(h),hb);assert.deepEqual(readFileSync(q),qb);
  await assert.rejects(unquarantine('nope.yml',1,h,q),e=>e.exitCode===2);
});

// integration feature: cliFlags/evidence
test('unquarantine with enough consecutive green runs removes the entry and appends evidence',async t=>{
  const {h,q}=setup(t,[...history(1,'fail'),...history(5)]);
  await unquarantine('c.yml',5,h,q);
  assert.deepEqual(JSON.parse(readFileSync(q,'utf8')),[]);
  const last=JSON.parse(readFileSync(h,'utf8')).at(-1);
  assert.equal(last.outcome,'unquarantined');assert.equal(last.evidence,5);
});

async function cliProject(t){
  const server=createServer((q,r)=>r.end('{}'));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const root=tmp(t);
  t.after(()=>{server.closeAllConnections();server.close();});
  const url='http://127.0.0.1:'+server.address().port+'/x';
  const breach=`reporting:\n  - module: passfail\n    criteria:\n      - {subject: hits, condition: ">=", threshold: 0, stop: false}\n`;
  const write=(ok)=>writeFileSync(join(root,'p.yml'),`version: 1\nscenarios:\n  s:\n    steps:\n      - request: {url: ${url}, status: 200}\n`+(ok?'':breach));
  const ci=async(...a)=>{try{await exec(process.execPath,[cli,'ci',...a],{cwd:root});return 0;}catch(e){return e.code;}};
  return {root,write,ci};
}

// feature: cliFlags/no-quarantine
test('ci writes reports, history and baseline; quarantine keeps exit 0; a failing run leaves the baseline alone',async t=>{
  const {root,write,ci}=await cliProject(t);
  write(true);
  assert.equal(await ci('--format','junit,sarif','--output','out'),0);
  for(const f of ['out/ci.junit.xml','out/sarif.json','out/annotations.json','.miniperf/ci-history.json','.miniperf/ci-baseline.json'])
    assert.ok(existsSync(join(root,f)),f);
  const baseline=readFileSync(join(root,'.miniperf/ci-baseline.json'),'utf8');
  write(false);
  const code=await ci('--format','junit','--output','out');
  assert.equal(code,3);
  assert.equal(readFileSync(join(root,'.miniperf/ci-baseline.json'),'utf8'),baseline);
  assert.equal(JSON.parse(readFileSync(join(root,'.miniperf/ci-history.json'),'utf8')).at(-1).outcome,'fail');
  mkdirSync(join(root,'.miniperf'),{recursive:true});
  writeFileSync(join(root,'.miniperf/quarantine.json'),JSON.stringify([{id:'p.yml',reason:'flaky',since:'2026-12-20'}]));
  assert.equal(await ci(),0);
  assert.equal(await ci('--no-quarantine'),3);
  assert.equal(await ci('--unquarantine','p.yml','--evidence','5'),2);
  assert.equal(await ci('--baseline','--evil'),2);
});
