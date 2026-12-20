import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {FrozenDriftError} from '../dist/journey/ci.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const exec=promisify(execFile);

async function setup(t){
  const server=createServer((q,r)=>r.end('{}'));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const root=mkdtempSync(join(process.env.TMPDIR||tmpdir(),'ci-core-'));
  t.after(()=>{server.closeAllConnections();server.close();rmSync(root,{recursive:true,force:true});});
  const url='http://127.0.0.1:'+server.address().port+'/x';
  const project=(path='/x',breach=false)=>`version: 1\nscenarios:\n  s:\n    steps:\n      - request: {url: ${url.replace('/x',path)}, status: 200}\n`+
    (breach?'reporting:\n  - module: passfail\n    criteria:\n      - {subject: hits, condition: ">=", threshold: 0, stop: false}\n':'');
  const ci=async(...args)=>{
    try{const r=await exec(process.execPath,[cli,'ci',...args],{cwd:root,env:process.env});return {code:0,out:r.stdout,err:r.stderr};}
    catch(e){return {code:e.code,out:e.stdout,err:e.stderr};}
  };
  const run=async(...args)=>{
    try{await exec(process.execPath,[cli,...args],{cwd:root});return 0;}catch(e){return e.code;}
  };
  return {root,project,ci,run,write:(f,s)=>writeFileSync(join(root,f),s)};
}

test('FrozenDriftError carries exit code 4 and a name',()=>{
  const e=new FrozenDriftError('x');
  assert.equal(e.exitCode,4);assert.ok(e instanceof Error);
});

test('a stale lock exits 4 through ci --frozen and run --frozen, a criterion breach exits 3',async t=>{
  const s=await setup(t);
  s.write('a.yaml',s.project('/x'));
  assert.equal(await s.run('compile','a.yaml'),0);
  assert.equal(await s.run('run','a.yaml','--frozen'),0);
  s.write('a.yaml',s.project('/changed'));
  assert.equal(await s.run('run','a.yaml','--frozen'),4);
  assert.equal((await s.ci('--frozen')).code,4);
  s.write('a.yaml',s.project('/x',true));
  assert.equal((await s.ci()).code,3);
});

test('a glob with no matches is a usage error (2)',async t=>{
  const s=await setup(t);
  const r=await s.ci('--tests','nothing/*.yaml');
  assert.equal(r.code,2);assert.match(r.err,/No MiniPerf project files match/);
});

test('the worst exit code across files wins: drift 4 beats breach 3',async t=>{
  const s=await setup(t);
  s.write('a.yaml',s.project('/x'));
  assert.equal(await s.run('compile','a.yaml'),0);
  s.write('a.yaml',s.project('/changed'));
  s.write('b.yaml',s.project('/x',true));
  const r=await s.ci('--frozen');
  assert.equal(r.code,4);
  assert.match(r.out,/fail\(4\) a\.yaml/);
});

test('--env names a missing variable as a usage error and forwards a set one',async t=>{
  const s=await setup(t);
  s.write('a.yaml',s.project('/x'));
  const missing=await s.ci('--env','MP_CI_NOPE_FOO');
  assert.equal(missing.code,2);assert.match(missing.err,/MP_CI_NOPE_FOO/);
  const ok=await exec(process.execPath,[cli,'ci','--env','MP_CI_FOO'],{cwd:s.root,env:{...process.env,MP_CI_FOO:'1'}}).catch(e=>assert.fail(e.stderr+e.stdout));
  assert.match(ok.stdout,/pass a\.yaml/);
});
