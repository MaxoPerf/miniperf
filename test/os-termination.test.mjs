// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

// The fixture plugins are unsigned and these tests are not about signing. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

const cli=resolve('dist/cli.js');
async function exists(path) {
  try {await readFile(path);return true;} catch(error){if(error.code!=='ENOENT')throw error;return false;}
}
const plugin=`
import {writeFileSync,rmSync} from 'node:fs';
export default {manifest:{id:'probe',packageVersion:'1.0.0',sdkVersion:'^0.1.0',configSchema:{type:'object'},
  hooks:[],sampleKinds:['observation'],controls:[],capabilities:[]},contributions:{executors:{observe:{create(){let sent=false;
  return {async check(ctx){if(!sent){
    await ctx.emit({kind:'observation',timestamp:1,timestampMs:1000,scenarioId:'signal',executor:'probe',label:'before',outcome:'passed',sampleKind:'transaction',elapsedMs:1});
    sent=true;writeFileSync('sdk.tmp','owned');writeFileSync('sample-ready','');
  } return false;},shutdown(){writeFileSync('sdk-shutdown','');},postProcess(){rmSync('sdk.tmp',{force:true});}}
}}}}};
`;
const worker=`
const fs=require('node:fs');
const role=process.argv[2];fs.writeFileSync(role+'.tmp','owned');
process.once('SIGTERM',()=>{
  fs.writeFileSync(role+'-draining','');
  const end=()=>{fs.rmSync(role+'.tmp',{force:true});process.exit(0)};
  if(role==='hook')return end();
  const watcher=setInterval(()=>{if(fs.existsSync('release')){clearInterval(watcher);end();}},10);
});
fs.writeFileSync(role+'.pid',String(process.pid));setInterval(()=>{},1000);
`;

for(const signals of [['SIGTERM'],['SIGTERM','SIGTERM'],['SIGTERM','SIGINT'],['SIGINT','SIGTERM'],['SIGINT']]) {
  test('external '+signals.join(' then ')+' preserves owned cleanup and the OS exit', {skip:process.platform==='win32',timeout:15000},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'miniperf-stop-'));
    const pkg=join(dir,'node_modules','signal-worker');
    await mkdir(pkg,{recursive:true});
    await writeFile(join(pkg,'package.json'),JSON.stringify({name:'signal-worker',version:'1.0.0',type:'module',main:'index.js'}));
    await writeFile(join(pkg,'index.js'),plugin);
    await writeFile(join(dir,'worker.cjs'),worker);
    const intermediate=signals[0]==='SIGTERM' && signals[1]==='SIGTERM';
    if(intermediate)await writeFile(join(dir,'launcher.cjs'),"require('node:child_process').spawn(process.execPath,['worker.cjs','child'],{stdio:'ignore'});");

    const duringHook=signals[0]==='SIGINT' && signals[1]==='SIGTERM';
    const term=signals.includes('SIGTERM');
    const config={settings:{'artifacts-dir':'out',plugins:['signal-worker']},execution:[{executor:'probe:observe',scenario:{}}],
      services:[{module:'shellexec',startup:{command:intermediate?'exec node launcher.cjs':'exec node worker.cjs child',background:true},
        shutdown:duringHook?'exec node worker.cjs hook':'echo shutdown > shell-shutdown','post-process':'echo post > shell-post'}],
      reporting:[{module:'final-stats','dump-xml':join(dir,'final.xml')},{module:'junit-xml',filename:join(dir,'junit.xml')}]};
    await writeFile(join(dir,'run.json'),JSON.stringify(config));
    const proc=spawn(process.execPath,[cli,'-n','run.json'],{cwd:dir,stdio:['ignore','pipe','pipe']});
    const closed=once(proc,'close');let output='';
    proc.stdout.on('data',data=>{output+=data});proc.stderr.on('data',data=>{output+=data});
    const livePids=new Set();
    t.after(async()=>{
      if(proc.exitCode===null && proc.signalCode===null)proc.kill('SIGKILL');
      await closed;
      for(const pid of livePids)try{process.kill(pid,'SIGKILL');}catch(e){if(e.code!=='ESRCH')throw e;}
      await rm(dir,{recursive:true,force:true});
    });
    async function wait(name){
      const path=join(dir,name);
      for(let i=0;i<320;i++){
        if(await exists(path))return;
        if(proc.exitCode!==null || proc.signalCode!==null)break;
        await delay(20);
      }
      assert.fail('Missing '+name+'; '+output);
    }
    await wait('child.pid');livePids.add(Number(await readFile(join(dir,'child.pid'),'utf8')));
    await wait('sample-ready');proc.kill(signals[0]);
    if(duringHook){await wait('hook.pid');livePids.add(Number(await readFile(join(dir,'hook.pid'),'utf8')));}
    else await wait('child-draining');
    if(signals[1])proc.kill(signals[1]);
    if(intermediate){await delay(150);assert.equal(proc.signalCode,null,'CLI exited while its worker was draining');}
    await writeFile(join(dir,'release'),'');
    const [exit,signal]=await closed;
    assert.deepEqual([exit,signal],term?[null,'SIGTERM']:[1,null],output);
    for(const pid of livePids) {
      // A child reparented to a container's init can remain in the process table as a zombie.
      if(intermediate && process.platform==='linux'){
        const state=await readFile('/proc/'+pid+'/stat','utf8').catch(error=>{if(error.code!=='ENOENT')throw error;});
        if(state){assert.match(state,/^\d+ \(.*\) Z /);continue;}
      }
      assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
    }
    livePids.clear();
    assert.equal(await exists(join(dir,'sdk-shutdown')),true);
    for(const name of ['sdk.tmp','child.tmp','hook.tmp'])assert.equal(await exists(join(dir,name)),false,name);
    for(const name of ['shell-shutdown','shell-post','final.xml','junit.xml'])assert.equal(await exists(join(dir,name)),!term,name);
    assert.equal(/Done performing with code: 1/.test(output),!term);
    assert.ok((await readFile(join(dir,'out','maxoperf-kpis.ldjson'),'utf8')).includes('"before"'));
  });
}
