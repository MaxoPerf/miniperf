import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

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
  const env={...process.env,HOME:dir,XDG_CONFIG_HOME:dir};
  delete env.MAXOPERF_API_KEY;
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
  refused(/Unknown alias nosuch\. Available aliases: .*smoke/,'w.yaml','-nosuch');
  assert.equal(run('compile','j.yaml').status,0);
  const lock=join(dir,'j.lock.yaml'),text=await readFile(lock,'utf8');
  assert.match(text,/^version: 1$/m);
  await writeFile(lock,text.replace(/^version: 1$/m,'version: 999'));
  refused(/Invalid compilation lock/,'run','j.yaml','--frozen');
  await rm(lock);
  assert.equal(run('compile','j.yaml').status,0,'the documented migration recompiles');
  refused(/ai use --show \[NAME\] \| --reset \[NAME\]/,'ai','use','--show','--reset');
});
