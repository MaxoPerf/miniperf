// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdirSync,readdirSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildEvent,emptyFacts,noteInto,readEnv,readState,saveState,silence,stateFile} from '../dist/usage.js';
import {errorCode,knownErrorCodes} from '../dist/error-docs.js';
import {lintConfig} from '../dist/lint.js';

const now=Date.UTC(2026,11,29,12);
function machine(t,env={},{version='0.1.80',rc}={}){
  const home=mkdtempSync(join(tmpdir(),'mp-usage-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  if(rc!==undefined)writeFileSync(join(home,'.miniperf-rc'),rc);
  const c={env:{XDG_CONFIG_HOME:join(home,'config'),...env},home,version,now};
  return {home,c,file:stateFile(c)};
}
const reason=(t,env,options)=>silence(machine(t,env,options).c);
const end=(extra={})=>({command:'run',facts:emptyFacts(),exitCode:0,stopped:false,ms:1000,...extra});

test('M1 the switch fails safe: only unset, empty and the words for on keep it on',t=>{
  for(const value of [undefined,'','1','true','TRUE','on','On','yes','debug'])
    assert.equal(reason(t,value===undefined?{}:{MINIPERF_TELEMETRY:value}),undefined,String(value));
  for(const value of ['0','OFF','off','False','false','disabled','none','n','no',' 1','2'])
    assert.ok(reason(t,{MINIPERF_TELEMETRY:value}),value);
});

test('M1 DO_NOT_TRACK: every value but empty and 0 turns it off',t=>{
  assert.equal(reason(t,{DO_NOT_TRACK:''}),undefined);
  assert.equal(reason(t,{DO_NOT_TRACK:'0'}),undefined);
  for(const value of ['1','true','yes','anything'])assert.equal(reason(t,{DO_NOT_TRACK:value}),'DO_NOT_TRACK is set');
});

test('M1 the rules and their order, with and without an address',t=>{
  // source checkout, offline and managed worker are silent only without an address
  assert.equal(reason(t,{},{version:'0.1.1'}),'this is a source checkout');
  assert.equal(reason(t,{MINIPERF_TELEMETRY_URL:'http://127.0.0.1:1/x'},{version:'0.1.1'}),undefined);
  for(const value of ['1','0','x'])assert.equal(reason(t,{MINIPERF_DISABLE_DOWNLOADS:value}),'MINIPERF_DISABLE_DOWNLOADS is set');
  assert.equal(reason(t,{MINIPERF_DISABLE_DOWNLOADS:'1',MINIPERF_TELEMETRY_URL:'http://x'}),undefined);
  assert.equal(reason(t,{MAXOPERF_RUN_ID:'r1'}),'MaxoPerf runs this worker');
  assert.equal(reason(t,{MAXOPERF_RUN_ID:'r1',MINIPERF_TELEMETRY_URL:'http://x'}),undefined);
  // an opt-out wins over the address, and DO_NOT_TRACK comes before the personal file and the checkout
  assert.equal(reason(t,{MINIPERF_TELEMETRY:'0',MAXOPERF_RUN_ID:'r1',MINIPERF_TELEMETRY_URL:'http://x'}),'MINIPERF_TELEMETRY is off');
  assert.equal(reason(t,{DO_NOT_TRACK:'1'},{version:'0.1.1',rc:'telemetry: false'}),'DO_NOT_TRACK is set');
  assert.equal(reason(t,{},{version:'0.1.1',rc:'telemetry: false'}),'telemetry is false in ~/.miniperf-rc');
  assert.equal(reason(t,{},{version:'0.1.1',rc:': ['}),'~/.miniperf-rc cannot be read');
  assert.equal(reason(t,{MINIPERF_DISABLE_DOWNLOADS:'1',MAXOPERF_RUN_ID:'r1'}),'MINIPERF_DISABLE_DOWNLOADS is set');
  // a proxy of Node is never used and never bypassed, also with an address; its value 0 and a proxy that Node ignores change nothing
  for(const env of [{NODE_USE_ENV_PROXY:'1'},{NODE_OPTIONS:'--use-env-proxy'},{NODE_OPTIONS:'"--use_env_proxy"'},{NODE_OPTIONS:'--no-warnings --use-env-proxy',MINIPERF_TELEMETRY_URL:'http://x'}])
    assert.equal(reason(t,env),'Node.js uses a proxy',JSON.stringify(env));
  process.execArgv.push('--use-env-proxy');
  try{assert.equal(reason(t,{}),'Node.js uses a proxy');}finally{process.execArgv.pop();}
  for(const env of [{NODE_USE_ENV_PROXY:'0'},{HTTPS_PROXY:'http://x'},{NODE_OPTIONS:'--no-warnings'}])assert.equal(reason(t,env),undefined,JSON.stringify(env));
});

test('M3 the pause lasts 24 hours, also with an address',t=>{
  const m=machine(t,{MINIPERF_TELEMETRY_URL:'http://127.0.0.1:1/x'});
  saveState(m.file,{failedAt:now-23*3600e3});
  assert.equal(silence(m.c),'the last attempt failed less than 24 hours ago');
  saveState(m.file,{failedAt:now-25*3600e3});
  assert.equal(silence(m.c),undefined);
});

test('M3 a folder that cannot be written is silent on a machine, not in CI and not on MaxoPerf',t=>{
  const m=machine(t);
  mkdirSync(join(m.home,'config'));
  chmodSync(join(m.home,'config'),0o500);
  try{
    if(process.getuid?.()===0)return t.skip('root can write everywhere');
    assert.equal(silence(m.c),'the settings folder cannot be written');
    assert.equal(silence({...m.c,env:{...m.c.env,CI:'true'}}),undefined);
    assert.equal(silence({...m.c,env:{...m.c.env,MAXOPERF_RUN_ID:'r',MINIPERF_TELEMETRY_URL:'http://x'}}),undefined);
  }finally{chmodSync(join(m.home,'config'),0o700);}
});

// feature: workloadKeys/telemetry
test('M4 telemetry: false in the personal file, in JSON and in YAML; a damaged file is silent',t=>{
  assert.equal(reason(t,{},{rc:'{"telemetry":false}'}),'telemetry is false in ~/.miniperf-rc');
  assert.equal(reason(t,{},{rc:'telemetry: false\nsettings: {}\n'}),'telemetry is false in ~/.miniperf-rc');
  assert.equal(reason(t,{},{rc:'{}\n'}),undefined);
  assert.equal(reason(t,{},{rc:'telemetry: true'}),undefined);
  // Like the environment switch: anything that does not clearly mean on turns it off.
  for(const value of ['"false"','"off"','0','"no"','"disabled"'])
    assert.equal(reason(t,{},{rc:'{"telemetry":'+value+'}'}),'telemetry is false in ~/.miniperf-rc',value);
  for(const value of ['"on"','1','"yes"','null'])assert.equal(reason(t,{},{rc:'{"telemetry":'+value+'}'}),undefined,value);
  assert.equal(reason(t,{},{rc:'{"telemetry": '}),'~/.miniperf-rc cannot be read');
  assert.equal(reason(t,{},{rc:'- a\n- b\n'}),'~/.miniperf-rc cannot be read');
});

test('M2 the words: users, time, engines, browsers and result per exit code',t=>{
  const state={month:'2026-12'};
  const {c}=machine(t);
  const make=(note,extra)=>{const facts=emptyFacts();noteInto(facts,note);return buildEvent(c,end({facts,...extra}),state);};
  for(const [users,word] of [[1,'1'],[2,'2-10'],[10,'2-10'],[11,'11-50'],[50,'11-50'],[51,'51-100'],[100,'51-100'],[101,'101-500'],[500,'101-500'],[501,'501-1000'],[1000,'501-1000'],[1001,'1001+'],[0,'unknown']])
    assert.equal(make({users}).users,word,String(users));
  assert.equal(make({}).users,'unknown');
  for(const [ms,word] of [[0,'<10s'],[9999,'<10s'],[10000,'10-60s'],[60000,'1-5m'],[300000,'5-15m'],[900000,'15-60m'],[3600000,'60m+']])
    assert.equal(make({},{ms}).duration,word,String(ms));
  const event=make({script:'jmx',executors:['jmeter','miniperf:k6','my-plugin','external','journey','jmeter'],browsers:['webkit','chromium','brave','chromium'],
    users:30,ai:{compile:true}});
  assert.deepEqual(event.executors,['custom','external','jmeter','journey','k6']);
  assert.deepEqual(event.browsers,['chromium','other','webkit']);
  assert.equal(event.script,'jmx');assert.equal(event.ai,'compile');assert.equal(event.users,'11-50');
  assert.equal(make({ai:{compile:true,runtime:true}}).ai,'both');
  assert.equal(make({ai:{runtime:true}}).ai,'runtime');
  assert.equal(make({}).script,'none');assert.deepEqual(make({}).executors,[]);
  for(const [exitCode,result,extra] of [[0,'passed'],[3,'criteria_failed'],[2,'usage_error'],[1,'error'],[7,'error'],[1,'stopped',{stopped:true}],[0,'stopped',{stopped:true}]])
    assert.equal(make({},{exitCode,...extra}).result,result,exitCode+result);
  assert.deepEqual(Object.keys(make({})),['version','os','arch','node','source','ci','startedBy','command','script','executors','browsers','ai','users','duration','result','error','firstRun','firstThisMonth']);
  assert.equal(make({executors:Array.from({length:30},(_,at)=>'engine'+at)}).executors.length,1);
  assert.equal(make({executors:['ab','gatling','siege','vegeta','tsung','grinder','external','locust','molotov','pytest','playwright','mocha','newman','robot','junit','testng','nunit','xunit']}).executors.length,16);
});

test('M2 several runs merge: union, most users, first kind of file; a cloud run is only a start',t=>{
  const facts=emptyFacts();
  noteInto(facts,{script:'journey',executors:['http'],users:5,ai:{compile:true}});
  noteInto(facts,{script:'yaml',executors:['journey'],browsers:['chromium'],users:20,ai:{runtime:true}});
  const {c}=machine(t);
  const event=buildEvent(c,end({command:'ci',facts}),{});
  assert.deepEqual([event.script,event.executors,event.browsers,event.users,event.ai],['journey',['http','journey'],['chromium'],'11-50','both']);
  noteInto(facts,{cloud:true});
  const cloud=buildEvent(c,end({facts}),{});
  assert.deepEqual([cloud.command,cloud.script,cloud.executors,cloud.browsers,cloud.ai,cloud.users],['cloud','none',[],[],'none','unknown']);
});

test('M15 the list of error codes: documented, exact, and invented words become other',t=>{
  const anchors=new Set([...readFileSync(new URL('../docs/errors.md',import.meta.url),'utf8').matchAll(/<a id="([a-z_]+)">/g)].map(m=>m[1]));
  for(const code of knownErrorCodes)assert.ok(anchors.has(code.toLowerCase()),code+' is not documented in docs/errors.md');
  assert.deepEqual([...anchors].filter(a=>/^runtime_ai_/.test(a)&&!knownErrorCodes.has(a.toUpperCase())),[]);
  const {c}=machine(t);
  const code=message=>buildEvent(c,end({message,exitCode:1}),{}).error;
  assert.equal(code('Step 2 failed: RUNTIME_AI_MARKER_SECRET at /home/x'),'other');
  assert.equal(code('RUNTIME_AI_TARGET_UNCERTAIN: no target'),'RUNTIME_AI_TARGET_UNCERTAIN');
  assert.equal(code('free_exhausted and STEP_FAILED'),'free_exhausted');
  assert.equal(code('a plain failure with /secret/file.yaml'),null);
  assert.equal(buildEvent(c,end(),{}).error,null);
  assert.equal(errorCode('x STEP_FAILED y'),'STEP_FAILED');
});

test('M3 state: first run, same month, next month, CI and MaxoPerf',t=>{
  const {c}=machine(t);
  const at=state=>{const e=buildEvent(c,end(),state);return [e.firstRun,e.firstThisMonth];};
  assert.deepEqual(at({}),[true,true]);
  assert.deepEqual(at({notice:true,failedAt:1}),[true,true]);
  assert.deepEqual(at({month:'2026-12'}),[false,false]);
  assert.deepEqual(at({month:'2026-11'}),[false,true]);
  const quiet=env=>{const e=buildEvent({...c,env},end(),{});return [e.firstRun,e.firstThisMonth,e.ci,e.source];};
  assert.deepEqual(quiet({CI:'true'}),[false,false,true,'local']);
  assert.deepEqual(quiet({CI:'false'}),[true,true,false,'local']);
  assert.deepEqual(quiet({TF_BUILD:'True'}).slice(0,3),[false,false,true]);
  assert.deepEqual(quiet({MAXOPERF_RUN_ID:'r'}),[false,false,false,'maxoperf']);
  assert.equal(buildEvent({...c,env:{MINIPERF_USAGE_PARENT:'/x/usage.json'}},end(),{}).startedBy,'assistant');
});

test('M3 the state file is mode 0600, a damaged one reads as empty, a failed write is not an error',t=>{
  const m=machine(t);
  saveState(m.file,{notice:true,month:'2026-12'});
  assert.deepEqual(readState(m.file),{notice:true,month:'2026-12'});
  if(process.platform!=='win32')assert.equal((statSync(m.file).mode&0o777),0o600);
  writeFileSync(m.file,'{ nope');
  assert.deepEqual(readState(m.file),{});
  writeFileSync(m.file,'[1]');
  assert.deepEqual(readState(m.file),{});
  saveState(join(m.file,'inside','usage.json'),{notice:true});
});

// feature: workloadKeys/telemetry
test('the linter knows the telemetry key and still catches a typo of it',()=>{
  const execution=[{executor:'external-results-loader','data-file':'data.jtl'}];
  assert.deepEqual(lintConfig({execution,telemetry:false}).problems,[]);
  assert.match(lintConfig({execution,telemetri:false}).problems[0].message,/Did you mean 'telemetry'\?/);
});

test('names are read without regard to case on Windows only',()=>{
  const source={Do_Not_Track:'1',miniperf_telemetry:'0'};
  assert.equal(readEnv(source,'win32').DO_NOT_TRACK,'1');
  assert.equal(readEnv(source,'win32').MINIPERF_TELEMETRY,'0');
  assert.equal(readEnv(source,'linux').DO_NOT_TRACK,undefined);
});

test('a child told that its parent is in CI or on MaxoPerf is quiet like it',t=>{
  const m=machine(t);
  const ci=buildEvent({...m.c,env:{MINIPERF_USAGE_QUIET:'ci'}},end(),{});
  assert.deepEqual([ci.ci,ci.source,ci.firstRun,ci.firstThisMonth],[true,'local',false,false]);
  const worker=buildEvent({...m.c,env:{MINIPERF_USAGE_QUIET:'maxoperf'}},end(),{});
  assert.deepEqual([worker.ci,worker.source,worker.firstRun,worker.firstThisMonth],[false,'maxoperf',false,false]);
});

test('a failed rename leaves no temporary file behind',t=>{
  const m=machine(t);
  const target=join(m.home,'usage.json');
  mkdirSync(join(target,'keep'),{recursive:true});
  saveState(target,{notice:true});
  assert.deepEqual(readdirSync(m.home),['usage.json']);
});
