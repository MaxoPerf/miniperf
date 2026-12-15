import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createProvider} from '../dist/journey/provider.js';

// No platform skip: POSIX ends the agent's process group, Windows ends its tree with taskkill.
test('cancelling an installed agent ends its whole process tree and removes the session directory',async t=>{
  const root=await mkdtemp(join(tmpdir(),'agent tree '));
  const saved={PATH:process.env.PATH,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE};
  let worker;
  const alive=()=>{try{process.kill(worker,0);return true;}catch{return false;}};
  t.after(async()=>{
    for(const [name,value] of Object.entries(saved)) if(value===undefined) delete process.env[name]; else process.env[name]=value;
    if(worker&&alive()) process.kill(worker,'SIGKILL');
    await rm(root,{recursive:true,force:true,maxRetries:5});
  });
  process.env.PATH=root+delimiter+saved.PATH;
  process.env.HOME=process.env.USERPROFILE=root;
  // The agent stays alive with a worker that shares its stdout, as a real CLI with a helper does.
  const agent=`const {spawn}=require('node:child_process');
    process.stdin.resume();
    const worker=spawn(process.execPath,['-e','setInterval(()=>{},1000);setTimeout(()=>process.exit(2),30000)'],{stdio:'inherit'});
    require('node:fs').writeFileSync(${JSON.stringify(join(root,'worker.pid'))},String(worker.pid));
    setInterval(()=>{},1000);setTimeout(()=>process.exit(2),30000);`;
  if(process.platform==='win32'){
    await writeFile(join(root,'agent.cjs'),agent);
    await writeFile(join(root,'codex.cmd'),'@ECHO off\r\n"%_prog%" "%dp0%\\agent.cjs" %*\r\n');
  }else await writeFile(join(root,'codex'),'#!'+process.execPath+'\n'+agent,{mode:0o700});
  const control=new AbortController();
  const pending=createProvider({provider:'codex',signal:control.signal,inheritAgentKey:false}).compile('test').catch(error=>error);
  for(let i=0;i<400&&!worker;i++){
    worker=Number(await readFile(join(root,'worker.pid'),'utf8').catch(()=>''))||undefined;
    if(!worker) await delay(25);
  }
  assert.ok(worker,'the agent worker started');
  assert.equal(alive(),true);
  control.abort();
  assert.equal((await pending).code,'cancelled');
  for(let i=0;i<200&&alive();i++) await delay(25);
  assert.equal(alive(),false,'the agent worker survived cancellation');
  assert.deepEqual(await readdir(join(root,'.cache','miniperf','agents')),[]);
});
