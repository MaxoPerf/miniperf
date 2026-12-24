// tier: e2e
import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {readerEnv} from './helpers-reader.mjs';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const journey=`config: {origin: "http://127.0.0.1:9"}
profiles:
  local: {region: local}
  smoke: {extends: local, region: smoke}
scenarios:
  s:
    steps:
      - request: {url: "\${config.origin}/a"}
execution:
  - scenario: s
`;

test('every incompatibility in docs/compatibility.md is refused as described',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'compatibility-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {env}=await readerEnv(t);
  const run=(...args)=>{const {status,stdout,stderr}=spawnSync(process.execPath,[cli,...args],{cwd:dir,env,encoding:'utf8',timeout:60_000});return {status,output:stdout+stderr};};
  const refused=(pattern,...args)=>{const {status,output}=run(...args);assert.equal(status,1,output);assert.match(output,pattern);};
  await writeFile(join(dir,'j.yaml'),journey);
  await writeFile(join(dir,'bad.yaml'),'bogusKey: 1\n'+journey);
  refused(/Unknown key bogusKey/,'check','bad.yaml');
  assert.equal(run('plan','j.yaml','--profile','smoke').status,0);
  refused(/Unknown profile: nope/,'plan','j.yaml','--profile','nope');
  refused(/Unknown profile: nope/,'run','j.yaml','--profile','nope');
  await writeFile(join(dir,'w.yaml'),`execution:
  - {executor: http, scenario: s, iterations: 1}
scenarios:
  s: {requests: ["http://127.0.0.1:9/"]}
cli-aliases:
  smoke: {execution: [{iterations: 1}]}
`);
  const alias=run('w.yaml','-nosuch');
  assert.equal(alias.status,2,alias.output);
  assert.match(alias.output,/Unknown alias nosuch\. Available aliases: .*smoke/);
  assert.equal(run('compile','j.yaml').status,0);
  const lock=join(dir,'j.lock.yaml'),text=await readFile(lock,'utf8');
  assert.match(text,/^version: 1$/m);
  await writeFile(lock,text.replace(/^version: 1$/m,'version: 999'));
  refused(/Invalid compilation lock/,'run','j.yaml','--frozen');
  await rm(lock);
  assert.equal(run('compile','j.yaml').status,0,'the documented migration recompiles');
  const bare={...env,HOME:dir,XDG_CONFIG_HOME:dir,PATH:dir};
  await writeFile(join(dir,'english.yaml'),'name: english\nscenarios:\n  s:\n    steps:\n      - go: http://127.0.0.1:9/\n      - ai: Click Sign in\n');
  const gated=spawnSync(process.execPath,[cli,'compile','english.yaml'],{cwd:dir,env:bare,encoding:'utf8',timeout:60_000});
  assert.equal(gated.status,1,gated.stderr);
  assert.match(gated.stderr,/"Click Sign in" needs an AI provider to compile/);
  // Sharing is the default now, so the flag is accepted everywhere and changes nothing.
  const shared=run('compile','--share-page','j.yaml');
  assert.equal(shared.status,0,shared.output);
  const server=createServer(async(req,res)=>{
    for await(const chunk of req)void chunk;
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({steps:[{target:'#a'}]})},finish_reason:'stop'}]}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  await writeFile(join(dir,'b.yaml'),`scenarios:
  s:
    browser: chrome
    steps:
      - go: http://127.0.0.1:9/a
      - ai: Click Reserve book
execution:
  - scenario: s
`);
  // spawnSync would block the in-process server, so this one case runs asynchronously.
  const failure=await new Promise(resolve=>execFile(process.execPath,[cli,'compile','b.yaml','--compile-provider','local','--compile-model','m','--compile-endpoint','http://127.0.0.1:'+server.address().port+'/v1'],{cwd:dir,env,timeout:60_000},(error,stdout,stderr)=>resolve({code:error?.code,output:stdout+stderr})));
  assert.equal(failure.code,1,failure.output);
  assert.match(failure.output,/compile provider failed \(invalid_response\)/);
  refused(/ai use --show \[NAME\] \| --reset \[NAME\]/,'ai','use','--show','--reset');
});
