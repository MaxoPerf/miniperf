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
  assert.doesNotMatch(action+gl,/miniperf@\d/);
  assert.match(action,/version:\s*\n\s*description:[^\n]*\n\s*default: latest/);
  assert.match(action,/MP_VERSION: \$\{\{ inputs\.version \}\}/);
  assert.match(action,/npx --yes "@maxoperf\/miniperf@\$MP_VERSION" ci/);
  assert.match(gl,/MINIPERF_VERSION: latest/);assert.match(gl,/npx --yes "@maxoperf\/miniperf@\$MINIPERF_VERSION" ci/);
  assert.match(docs,/MINIPERF_VERSION/);assert.match(docs,/`version`/);
  assert.match(action,/upload-sarif@v3/);assert.match(action,/annotate\.mjs/);
  assert.match(gl,/\$CI_PROJECT_DIR\/miniperf-ci/);assert.match(gl,/reports:\s*\n\s*junit:/);
  assert.doesNotMatch(action+gl,/maxoperf\.com|MAXOPERF_API/i);
  for(const flag of ['--tests','--since','--frozen','--env','--secret','--format','--output','--baseline','--quarantine','--no-quarantine','--unquarantine','--evidence'])
    assert.ok(docs.includes('`'+flag),'docs missing '+flag);
  for(const code of ['0','1','2','3','4']) assert.match(docs,new RegExp('\\| '+code+' \\|'));
});

test('action script passes the version as one argument and runs nothing from it',async t=>{
  const dir=mkdtempSync(join(process.env.TMPDIR||tmpdir(),'ci-script-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const script=read('.github/actions/miniperf-ci/action.yml').match(/run: \|\n((?: {8}.*\n)+)/)[1].replace(/^ {8}/gm,'');
  writeFileSync(join(dir,'npx'),'#!/bin/bash\nfor a in "$@"; do echo "$a"; done > "$ARGS_OUT"\n',{mode:0o755});
  const run=async v=>{
    const out=join(dir,'args');
    await exec('bash',['-c',script],{cwd:dir,env:{PATH:dir+':/usr/bin:/bin',ARGS_OUT:out,MP_TESTS:'a.yml',MP_VERSION:v,MP_OUT:join(dir,'o'),GITHUB_ENV:join(dir,'env')}});
    return readFileSync(out,'utf8').split('\n');
  };
  assert.deepEqual((await run('0.1.76')).slice(0,3),['--yes','@maxoperf/miniperf@0.1.76','ci']);
  assert.equal((await run('1; touch x'))[1],'@maxoperf/miniperf@1; touch x');
  assert.equal(existsSync(join(dir,'x')),false);
});
