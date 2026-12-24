// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,rmSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const exec=promisify(execFile);
const annotate=fileURLToPath(new URL('../.github/actions/miniperf-ci/annotate.mjs',import.meta.url));
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const demo=fileURLToPath(new URL('../examples/ci-demo/',import.meta.url));
const read=p=>readFileSync(fileURLToPath(new URL('../'+p,import.meta.url)),'utf8');

function annotations(t,items){
  const dir=mkdtempSync(join(process.env.TMPDIR||tmpdir(),'ci-action-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'annotations.json');writeFileSync(file,JSON.stringify(items));
  return file;
}

test('annotate prints error and warning commands per entry, paths untouched',async t=>{
  const f=annotations(t,[
    {file:'a/b.yml',line:3,severity:'error',message:'boom'},
    {file:'c.yml',severity:'warning',message:'quarantined'},
  ]);
  const {stdout}=await exec(process.execPath,[annotate,f]);
  assert.deepEqual(stdout.trim().split('\n'),['::error file=a/b.yml,line=3::boom','::warning file=c.yml::quarantined']);
});

test('annotate never truncates and escapes workflow-command text',async t=>{
  const items=Array.from({length:600},(_,i)=>({file:`f${i}.yml`,severity:'error',message:`m${i}`}));
  items[0].message='100%\nnext,line';
  const {stdout}=await exec(process.execPath,[annotate,annotations(t,items)],{maxBuffer:1<<24});
  const lines=stdout.trim().split('\n');
  assert.equal(lines.length,600);
  assert.equal(lines[0],'::error file=f0.yml::100%25%0Anext,line');
});

test('annotate fails loudly on a missing file',async()=>{
  await assert.rejects(exec(process.execPath,[annotate,'/nonexistent/annotations.json']),e=>e.code!==0);
});

// feature: cliFlags/env
test('ci-demo is clean by default and fails with CI_DEMO_FAIL=1 via --env',async t=>{
  const server=createServer((q,r)=>{r.statusCode=new URL(q.url,'http://x').searchParams.get('fail')==='1'?500:200;r.end('{}');});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  const ci=async fail=>{
    try{await exec(process.execPath,[cli,'ci','--tests','*.yaml','--env','CI_DEMO_ORIGIN','--env','CI_DEMO_FAIL'],{cwd:demo,env:{...process.env,CI_DEMO_ORIGIN:origin,CI_DEMO_FAIL:fail}});return 0;}
    catch(e){return e.code;}
  };
  assert.equal(await ci('0'),0);
  assert.equal(await ci('1'),1);
});

// feature: cliFlags/secret
test('ci fills a secret that is named and says which one is missing',async t=>{
  const cwd=mkdtempSync(join(process.env.TMPDIR||tmpdir(),'ci-secret-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  let seen;const server=createServer((q,r)=>{seen=q.headers['x-key'];r.end('{}');});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  writeFileSync(join(cwd,'a.yaml'),`version: 1\nscenarios:\n  a:\n    steps:\n      - request: {url: "http://127.0.0.1:${server.address().port}/", headers: {X-Key: "\${secret.CI_KEY}"}}\n`);
  const env={...process.env,CI_KEY:'k-123456',XDG_CONFIG_HOME:cwd};
  const missing=await exec(process.execPath,[cli,'ci'],{cwd,env}).then(()=>0,error=>error);
  assert.equal(missing.code,1);assert.match(missing.stderr,/Missing secret CI_KEY/);assert.equal(seen,undefined);
  await exec(process.execPath,[cli,'ci','--secret','CI_KEY'],{cwd,env});
  assert.equal(seen,'k-123456');
  delete env.CI_KEY;
  assert.equal((await exec(process.execPath,[cli,'ci','--secret','CI_KEY'],{cwd,env}).then(()=>0,error=>error)).code,2);
});

test('action, gitlab template and docs wire the real CLI and cover every flag and exit code',()=>{
  const action=read('.github/actions/miniperf-ci/action.yml'),gl=read('ci/gitlab-miniperf.yml'),docs=read('docs/ci.md');
  const pin=/@maxoperf\/miniperf@\d+\.\d+\.\d+ ci/;
  assert.match(action,pin);assert.match(gl,pin);
  assert.match(action,/upload-sarif@v3/);assert.match(action,/annotate\.mjs/);
  assert.match(gl,/\$CI_PROJECT_DIR\/miniperf-ci/);assert.match(gl,/reports:\s*\n\s*junit:/);
  assert.doesNotMatch(action+gl,/maxoperf\.com|MAXOPERF_API/i);
  for(const flag of ['--tests','--since','--frozen','--env','--secret','--format','--output','--baseline','--quarantine','--no-quarantine','--unquarantine','--evidence'])
    assert.ok(docs.includes('`'+flag),'docs missing '+flag);
  for(const code of ['0','1','2','3','4']) assert.match(docs,new RegExp('\\| '+code+' \\|'));
});
