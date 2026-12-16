import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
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
