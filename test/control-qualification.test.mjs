// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {runQualificationCommand, requireLiveProvider} from '../scripts/ci/qualify-controls.mjs';

test('live controls require explicit consent for the selected provider and model', () => {
  const valid={LIVE_PROVIDER:'codex',LIVE_MODEL:'chosen'};
  requireLiveProvider(valid);
  for(const env of [{LIVE_MODEL:'chosen'}, {...valid,LIVE_PROVIDER:'local'}, {...valid,LIVE_PROVIDER:'byo'},
    {...valid,LIVE_ENDPOINT:'http://localhost:1100'}, {...valid,LIVE_MODEL:'  '}])
    assert.throws(()=>requireLiveProvider(env),/LIVE_PROVIDER=codex/);
});

test('the live entry point rejects a local endpoint before starting qualification', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'qualify-consent-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const result=spawnSync(process.execPath,['scripts/live-runtime-eval.mjs','--controls'],{encoding:'utf8',timeout:10000,
    env:{...process.env,LIVE_PROVIDER:'local',LIVE_MODEL:'chosen',LIVE_ENDPOINT:'http://127.0.0.1:1',
      XDG_CACHE_HOME:dir,RUNNER_TEMP:'',PATH:dir}});
  assert.equal(result.status,1);
  assert.match(result.stderr,/LIVE_PROVIDER=codex/);
  assert.deepEqual(await readdir(dir),[]);
});

test('a command that misses its deadline fails qualification', async () => {
  await assert.rejects(runQualificationCommand(process.execPath,['-e','setInterval(()=>{},1000)'],{},
    AbortSignal.timeout(200)),/timeout/i);
});

test('interrupting the evaluator ends nested helpers and removes its disk-backed workspace',{timeout:15000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'qualify-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cache=join(dir,'cache'),osTemp=join(dir,'tmp'),marker=join(dir,'ready');
  await mkdir(osTemp);
  const npm=join(dir,'npm-cli.js');
  const helper="process.on('SIGTERM',()=>{});require('node:fs').writeFileSync("+JSON.stringify(marker)+",String(process.pid));setInterval(()=>{},1000)";
  await writeFile(npm,"require('node:child_process').spawn(process.execPath,['-e',"+JSON.stringify(helper)+"],{stdio:'ignore',detached:true});setInterval(()=>{},1000)");
  // Windows cannot deliver a console event via child.kill(). Deliver the Node signal over IPC.
  const windows=process.platform==='win32';
  const args=windows ? ['--input-type=module','-e',
    "import {qualifyControls} from './scripts/ci/qualify-controls.mjs'; process.on('message',()=>process.emit('SIGTERM','SIGTERM')); try { await qualifyControls(); } finally { process.disconnect(); }"]
    : ['scripts/ci/qualify-controls.mjs'];
  const worker=spawn(process.execPath,args,{stdio:windows?['ignore','ignore','ignore','ipc']:'ignore',
    env:{...process.env,npm_execpath:npm,XDG_CACHE_HOME:cache,RUNNER_TEMP:'',TMPDIR:osTemp}});
  const closed=once(worker,'close');
  let pid;
  t.after(()=>{worker.kill();if(pid)try{process.kill(pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}});
  for(let i=0;i<200&&!pid;i++){
    try { pid=Number(await readFile(marker,'utf8')); } catch(error) { if(error.code!=='ENOENT')throw error; }
    if(!pid)await delay(25);
  }
  assert.ok(pid,'Mock pack command started');
  const root=join(cache,'miniperf');
  assert.equal((await readdir(root)).length,1);
  assert.deepEqual(await readdir(osTemp),[]);
  if(windows)worker.send('interrupt'); else worker.kill('SIGTERM');
  assert.notEqual((await closed)[0],0);
  assert.deepEqual(await readdir(root),[]);
  // An orphaned zombie can remain visible until its container init reaps it.
  try {
    process.kill(pid,0);
    assert.equal(process.platform,'linux');
    assert.match(await readFile('/proc/'+pid+'/stat','utf8'),/\) Z /);
  } catch(error) { if(error.code!=='ESRCH'&&error.code!=='ENOENT')throw error; }
});
