// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createProvider} from '../dist/journey/provider.js';

// No platform skip: POSIX ends the agent's process group, Windows ends its tree with taskkill.
async function installed(t,exits){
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
  // A worker shares the agent's stdout, as a real CLI helper does. Detaching it on Windows keeps libuv
  // from ending it with the agent; on POSIX it stays in the agent's process group.
  const agent=`const {spawn}=require('node:child_process');
    process.stdin.resume();
    const worker=spawn(process.execPath,['-e','setInterval(()=>{},1000);setTimeout(()=>process.exit(2),30000)'],{stdio:'inherit',detached:process.platform==='win32'});
    require('node:fs').writeFileSync(${JSON.stringify(join(root,'worker.pid'))},String(worker.pid));
    ${exits?'worker.unref();setTimeout(()=>process.exit(0),500);':'setInterval(()=>{},1000);setTimeout(()=>process.exit(2),30000);'}`;
  if(process.platform==='win32'){
    await writeFile(join(root,'agent.cjs'),agent);
    await writeFile(join(root,'codex.cmd'),'@ECHO off\r\n"%_prog%" "%dp0%\\agent.cjs" %*\r\n');
  }else await writeFile(join(root,'codex'),'#!'+process.execPath+'\n'+agent,{mode:0o700});
  const start=signal=>createProvider({provider:'codex',signal,inheritAgentKey:false}).compile('test').catch(error=>error);
  const started=async()=>{
    for(let i=0;i<400&&!worker;i++){
      worker=Number(await readFile(join(root,'worker.pid'),'utf8').catch(()=>''))||undefined;
      if(!worker) await delay(25);
    }
    assert.ok(worker,'the agent worker started');
  };
  const ended=async message=>{
    for(let i=0;i<200&&alive();i++) await delay(25);
    assert.equal(alive(),false,message);
    assert.deepEqual(await readdir(join(root,'.cache','miniperf','agents')),[]);
  };
  return {start,started,ended,alive};
}

test('cancelling an installed agent ends its whole process tree and removes the session directory',async t=>{
  const {start,started,ended,alive}=await installed(t,false);
  const control=new AbortController();
  const pending=start(control.signal);
  await started();
  assert.equal(alive(),true);
  control.abort();
  assert.equal((await pending).code,'cancelled');
  await ended('the agent worker survived cancellation');
});

test('an agent that exits leaves no worker behind',async t=>{
  const {start,started,ended}=await installed(t,true);
  const pending=start(AbortSignal.timeout(60000));
  await started();
  await pending;
  await ended('the agent worker survived its launcher');
});
