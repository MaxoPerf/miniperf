// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chmod,copyFile,mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {builtinClassNames} from '../dist/builtin-modules.js';
import {compilePlan} from '../dist/plan.js';
import {builtinExecutors,runSession} from '../dist/session.js';
import {createBuiltinReporter,createBuiltinService,ToolCheckComplete} from '../dist/services.js';
import {ResultAggregator} from '../dist/results.js';

const skip=process.platform!=='linux' && 'the process doubles are POSIX executables';
// The session builds these itself: result aggregation, provisioners and modules it reads as settings.
const sessionOwned=new Set(['local','cloud','consolidator','functional-consolidator','passfail','console','maxoperf']);
const context=()=>({signal:new AbortController().signal,emit:async()=>assert.fail('emitted'),reportFailure:error=>assert.fail(error)});
const alive=pid=>{try {process.kill(pid,0);return true;} catch(error) {if(error.code!=='ESRCH')throw error;return false;}};

async function temporary(t) {
  const dir=await mkdtemp(join(tmpdir(),'registry-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
/** Restores every variable a double or a module under test can change. */
function environment(t,values) {
  const set=(key,value)=>{if(value===undefined) delete process.env[key]; else process.env[key]=value;};
  const before=Object.keys(values).map(key=>[key,process.env[key]]);
  t.after(()=>{for(const [key,value] of before) set(key,value);});
  for(const [key,value] of Object.entries(values)) set(key,value);
}
/** A process double records its PID, so the test can prove that it was stopped. */
async function double(dir,name,body) {
  const file=join(dir,name),pid=join(dir,name+'.pid');
  await writeFile(file,`#!/usr/bin/env node
require('node:fs').writeFileSync(${JSON.stringify(pid)},String(process.pid));
${body}`);
  await chmod(file,0o700);
  return {file,async stopped() {assert.equal(alive(Number(await readFile(pid,'utf8'))),false,name+' still runs');}};
}
const xvfb=dir=>double(dir,'Xvfb',`require('node:fs').writeSync(3,'99\\n');setInterval(()=>{},1000);`);
async function serve(t,handler) {
  const server=createServer(handler);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  return server.address().port;
}
async function freePort() {
  const server=createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const {port}=server.address();
  await new Promise(resolve=>server.close(resolve));
  return port;
}
const measured=()=>{
  const results=new ResultAggregator();
  results.add({timestampMs:1000,scenarioId:'s',executor:'k6',label:'pay',sampleKind:'transaction',outcome:'passed',elapsedMs:5});
  return results;
};
function captureless(name) {
  const output=[];
  return {options:{output:line=>output.push(line)},async released() {assert.match(output.join(),new RegExp(name));}};
}

/* One entry per registry module: its configuration, its doubles, which hooks must fail
 * and what has to be released afterwards. */
const modules={
  async shellexec(t,dir) {
    const sleeper=await double(dir,'sleeper','setInterval(()=>{},1000);');
    return {spec:{startup:{command:'exec '+JSON.stringify(sleeper.file),background:true},
      check:'until test -s sleeper.pid; do sleep 0.05; done',shutdown:'echo down >> order','post-process':'echo post >> order'},
      async released() {await sleeper.stopped();assert.match(await readFile(join(dir,'order'),'utf8'),/^down\n(down\n)?post\n/);}};
  },
  async 'virtual-display'(t,dir) {
    environment(t,{DISPLAY:':7'});
    const server=await xvfb(dir);
    return {settings:{path:server.file},async released() {await server.stopped();assert.equal(process.env.DISPLAY,':7');}};
  },
  async appium(t,dir) {
    const port=await freePort();
    const server=await double(dir,'appium',`require('node:http').createServer((q,r)=>r.end('{"value":{"ready":true}}'))
  .listen(${port},'127.0.0.1',()=>console.log('Appium REST http interface listener started on 127.0.0.1:${port}'));`);
    return {settings:{path:server.file,port},released:server.stopped};
  },
  async 'android-emulator'(t,dir) {
    const sdk=join(dir,'sdk');
    for(const [name,folder] of [['emulator','emulator'],['adb','platform-tools']]) {
      await mkdir(join(sdk,folder),{recursive:true});
      await copyFile(fileURLToPath(new URL('./fixtures/android-tools/'+name+'.cjs',import.meta.url)),join(sdk,folder,name));
      await chmod(join(sdk,folder,name),0o700);
    }
    environment(t,{ANDROID_FIXTURE_DIR:dir,ANDROID_FIXTURE_MODE:'ready',ANDROID_SERIAL:'other-device',ANDROID_HOME:'other-sdk'});
    return {settings:{path:join(sdk,'emulator','emulator'),avd:'fixture_avd',timeout:8},async released() {
      const launch=(await readFile(join(dir,'trace'),'utf8')).trim().split('\n').map(JSON.parse).find(row=>row.event==='launch');
      assert.equal(alive(launch.pid),false,'emulator still runs');
      assert.deepEqual([process.env.ANDROID_SERIAL,process.env.ANDROID_HOME],['other-device','other-sdk']);
    }};
  },
  async unpacker(t,dir) {
    execFileSync('python3',['-c','import sys,zipfile\nzipfile.ZipFile(sys.argv[1],"w").writestr("data.txt","packed")',join(dir,'in.zip')]);
    const out=join(dir,'out');
    await mkdir(out);
    return {spec:{files:['in.zip']},options:{artifactsDir:out},async released() {
      assert.deepEqual(await readdir(out),['data.txt'],'staging directory left behind');
    }};
  },
  async 'pip-install'(t,dir) {
    const bin=join(dir,'bin');
    await mkdir(bin);
    await writeFile(join(bin,'python3'),`#!/bin/sh
case "$*" in *sys.version*) echo 3.99.0;; *"pip list"*) echo '[]';; esac
`,{mode:0o700});
    environment(t,{PATH:bin+delimiter+process.env.PATH,PYTHONPATH:undefined});
    return {spec:{packages:[]},async released() {assert.equal(process.env.PYTHONPATH,undefined);}};
  },
  async monitoring(t,dir) {
    const samples=[];
    return {spec:{local:[{metrics:['mem'],logging:true}]},options:{onMonitoring:sample=>{samples.push(sample.metric);}},
      async released() {
        assert.deepEqual(samples,['mem']);
        assert.equal((await readFile(join(dir,'local_monitoring_logs.csv'),'utf8')).trim().split('\n').length,2);
      }};
  },
  async 'jmx-rampup'() {
    const shared=context();
    return {settings:{enabled:true,rampup_port:await freePort()},context:shared,
      async released(create) {
        // The run's control session is free again, so a second service can take it.
        const next=create();
        next.prepare(shared);
        next.shutdown(shared);
      }};
  },
  async proxy2jmx(t) {
    const calls=[];
    let status='stopped';
    const port=await serve(t,(request,response)=>{
      const path=new URL(request.url,'http://x').pathname;
      calls.push(request.method+' '+path);
      if(path.endsWith('/start')) status='error';
      if(path.endsWith('/stop')) status='stopped';
      response.end(JSON.stringify(path==='/v1/me'?{apiKey:{accountId:'acn-0000000001'}}
        :path.endsWith('/start')?{recording:{id:'trc-0000000001'}}:{id:'prc-0000000001',name:'ci',status}));
    });
    const address='http://127.0.0.1:'+port;
    environment(t,{MAXOPERF_API_URL:address});
    const recorder={label:'checkout'};
    return {settings:{token:'mpak_test_token',account:'acn-0000000001',address,recorder:'prc-0000000001'},
      options:{recorder},fails:{startup:/did not start/},async released() {
        assert.equal(recorder.address,undefined);
        assert.equal(calls.filter(call=>call.endsWith('/stop')).length,1,'the started recorder is stopped once');
      }};
  },
  async screenshoter() {return captureless('screenshoter');},
  async capturehar() {return captureless('capturehar');},
  async 'install-checker'() {
    const checked=[];
    return {options:{installTools:{tool:async()=>{checked.push('tool');}}},fails:{prepare:ToolCheckComplete},
      async released() {assert.deepEqual(checked,['tool']);}};
  },
  async 'influxdb-reporter'(t) {
    const calls=[];
    const port=await serve(t,(request,response)=>{calls.push(request.method);request.resume();response.writeHead(204).end();});
    return {settings:{host:'127.0.0.1',port,database:'d',measurement:'m'},options:{results:measured()},
      async released() {assert.deepEqual(calls,['GET','POST']);}};
  },
  async 'junit-xml'(t,dir) {
    return {options:{results:measured()},async released() {
      assert.match(await readFile(join(dir,'xunit.xml'),'utf8'),/name="pay"/);
    }};
  },
  async 'final-stats'() {
    const output=[];
    return {options:{results:measured(),output:line=>output.push(line)},
      async released() {assert.match(output.join('\n'),/Samples count: 1/);}};
  },
};

test('every built-in service and reporter in the registry runs its hooks and releases what it took',{skip,timeout:60000},async t=>{
  const ids=[...new Set(Object.values(builtinClassNames))].filter(id=>!Object.hasOwn(builtinExecutors,id)&&!sessionOwned.has(id));
  assert.deepEqual(Object.keys(modules).sort(),ids.sort(),'every registry module needs an entry here');
  for(const id of ids) await t.test(id,async t=>{
    const dir=await temporary(t);
    const fixture=await modules[id](t,dir);
    const options={projectDir:dir,artifactsDir:dir,provisioning:'local',moduleSettings:fixture.settings??{},
      results:new ResultAggregator(),output(){},percentiles:[95],explicitUserConfig:true,
      stopReason:()=>({exitCode:0}),...fixture.options};
    const spec={module:id,...fixture.spec};
    const create=()=>createBuiltinReporter(id,spec,options)??createBuiltinService(id,spec,options);
    const module=create(),shared=fixture.context??context();
    assert.ok(module,'no factory for '+id);
    const order=['prepare','startup','check','flush','shutdown','postProcess'],called=[];
    try {
      for(const hook of order) {
        if(typeof module[hook]==='function') called.push(hook);
        const failure=fixture.fails?.[hook];
        if(failure) await assert.rejects(async()=>module[hook](shared),failure,hook);
        else await module[hook]?.(shared);
      }
    } finally {
      // Teardown is safe to repeat.
      await module.shutdown?.(shared);
      await module.postProcess?.(shared);
    }
    // Hooks that exist run in lifecycle order, and a module always has a way to release what it took.
    assert.deepEqual(called,order.filter(hook=>typeof module[hook]==='function'));
    assert.ok(typeof module.shutdown==='function'||typeof module.postProcess==='function'||called.length>0,id+' has no hooks');
    await fixture.released(create);
  });
});

test('every built-in service and reporter tolerates teardown without a start, as after an early failure',{skip,timeout:60000},async t=>{
  const ids=[...new Set(Object.values(builtinClassNames))].filter(id=>!Object.hasOwn(builtinExecutors,id)&&!sessionOwned.has(id));
  for(const id of ids) await t.test(id,async t=>{
    const dir=await temporary(t);
    const fixture=await modules[id](t,dir);
    const options={projectDir:dir,artifactsDir:dir,provisioning:'local',moduleSettings:fixture.settings??{},
      results:new ResultAggregator(),output(){},percentiles:[95],explicitUserConfig:true,
      stopReason:()=>({exitCode:0}),...fixture.options};
    const module=createBuiltinReporter(id,{module:id,...fixture.spec},options)??createBuiltinService(id,{module:id,...fixture.spec},options);
    const shared=fixture.context??context();
    for(let pass=0;pass<2;pass++) {
      await module.shutdown?.(shared);
      await module.postProcess?.(shared);
    }
  });
});

test('a failing hook still shuts down and finalizes the services that started before it',{skip,timeout:30000},async t=>{
  for(const phase of ['prepare','startup','check','shutdown','post-process']) await t.test(phase,async t=>{
    environment(t,{DISPLAY:':7'});
    const dir=await temporary(t),server=await xvfb(dir);
    await writeFile(join(dir,'results.jtl'),'timeStamp,elapsed,label,responseCode,success\n1700000000000,5,pay,200,true\n');
    const config={settings:{'check-interval':'5ms'},modules:{'virtual-display':{path:server.file}},
      execution:[{executor:'external-results-loader','data-file':'results.jtl'}],services:[
      {module:'shellexec',startup:'echo up >> order',shutdown:'echo down >> order','post-process':'echo post >> order'},
      {module:'virtual-display'},
      {module:'shellexec',[phase]:'exit 7'},
    ]};
    // A slow result consumer keeps the run open long enough for checks to run.
    await assert.rejects(runSession(compilePlan(config),config,{projectDir:dir,artifactsDir:join(dir,'out'),
      explicitUserConfig:true,onSample:()=>new Promise(resolve=>setTimeout(resolve,500))}),/exited 7/);
    const order=(await readFile(join(dir,'order'),'utf8')).trim().split('\n');
    // A failed prepare stops the run before anything starts.
    assert.deepEqual(order,phase==='prepare'?['down','post']:['up','down','post']);
    if(phase!=='prepare'&&phase!=='startup') await server.stopped();
    assert.equal(process.env.DISPLAY,':7');
  });
});

const children=async()=>(await readFile(`/proc/self/task/${process.pid}/children`,'utf8')).trim().split(' ').filter(Boolean);
test('every built-in executor rejects an empty workload and leaves nothing behind',{skip,timeout:120000},async t=>{
  for(const id of Object.keys(builtinExecutors)) await t.test(id,async t=>{
    const dir=await temporary(t),scratch=join(dir,'tmp');
    await mkdir(scratch);
    environment(t,{TMPDIR:scratch,MINIPERF_DISABLE_DOWNLOADS:'1'});
    const shared=context();
    let module;
    await assert.rejects(async()=>{
      module=await builtinExecutors[id].create({executor:id,scenarioId:'scn-0000000001',scenarioName:'empty',scenario:{},
        moduleSettings:{},projectDir:dir,artifactsDir:join(dir,'out')},shared);
      await module.prepare?.(shared);
      await module.startup?.(shared);
      await module.check(shared);
    });
    for(let pass=0;pass<2;pass++) {
      await module?.shutdown?.(shared);
      await module?.postProcess?.(shared);
    }
    assert.deepEqual(await children(),[],'child processes left running');
    assert.deepEqual(await readdir(scratch),[],'temporary files left behind');
  });
});
