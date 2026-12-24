// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readdir,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {runNativeApi} from '@maxoperf/miniperf';

const posix={skip:process.platform==='win32'};
const yaml=`version: 1
execution: [{executor: http, scenario: books}]
scenarios:
  books:
    steps:
      - request: {url: https://example.invalid/, status: 200}
`;

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'native-host-'));
  const runs=join(root,'runs');
  const binary=join(root,'fake k6');
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(runs);
  // os.tmpdir() reads the native environment, so set individual keys.
  const env={TMPDIR:runs,MINIPERF_K6_PATH:binary,
    OPENAI_API_KEY:'test-only',HTTPS_PROXY:'test-only',K6_CLOUD_TOKEN:'test-only',
    MINIPERF_RUNTIME_TOKEN:'test-only',MINIPERF_RUNTIME_PORT:'1234'};
  for(const [key,value] of Object.entries(env)){
    const original=process.env[key];
    t.after(()=>{
      if(original===undefined)delete process.env[key];
      else process.env[key]=original;
    });
    process.env[key]=value;
  }
  const run=(options={})=>runNativeApi(yaml,'k6',{
    allowGenerated:true,signal:t.signal,timeoutMs:10000,...options
  });
  return {run,runs,binary,root};
}

test('native SDK removes the generated plan when k6 is missing',posix,async t=>{
  const {run,runs}=await fixture(t);
  await assert.rejects(run(),{message:'Native program unavailable. Check your installation and executable path.'});
  assert.deepEqual(await readdir(runs),[]);
});

test('native SDK rejects invalid deadlines before attempting launch',posix,async t=>{
  const {run,runs}=await fixture(t);
  for(const timeoutMs of [0,1.5,2147483648]){
    await assert.rejects(run({timeoutMs}),/Invalid run deadline/);
  }
  assert.deepEqual(await readdir(runs),[]);
});

async function fakeK6(t,hang=false){
  const {run,runs,binary,root}=await fixture(t);
  const log=join(root,'started');
  await writeFile(log,'');
  await writeFile(binary,`#!${process.execPath}
const fs=require('node:fs');
const cwd=process.cwd();
const env=process.env;
const report={
  pid:process.pid,cwd,
  privateHome:fs.realpathSync(env.HOME)===cwd && fs.realpathSync(env.TMPDIR)===cwd,
  unexpected:Object.keys(env).filter(key=>!['HOME','TMPDIR','PATH','JAVA_HOME'].includes(key)),
  permissions:['.','main.js','k6-results.json'].map(file=>fs.statSync(file).mode & 0o077)
};
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(report)+'\\n');
if(${hang})setTimeout(()=>process.exit(1),15000);
else {
  const point={type:'Point',metric:'http_req_duration',data:{
    time:'2025-01-01T00:00:00Z',value:1,tags:{status:'200',expected_response:'true'}
  }};
  fs.writeFileSync(process.argv[process.argv.indexOf('--out')+1].slice(5),JSON.stringify(point));
}
`,{mode:0o700});
  const reports=async()=>(await readFile(log,'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
  return {run,runs,reports};
}

test('native SDK isolates concurrent k6 files and excludes parent credentials and runtime grants',posix,async t=>{
  const {run,runs,reports}=await fakeK6(t);
  const results=await Promise.all([run(),run()]);
  for(const result of results){
    assert.equal(result.ok,true);
    assert.deepEqual(result.observed,{requests:1,failed:0});
  }
  const children=await reports();
  assert.equal(children.length,2);
  assert.notEqual(children[0].cwd,children[1].cwd);
  for(const child of children){
    assert.equal(dirname(child.cwd),await realpath(runs));
    assert.equal(child.privateHome,true);
    assert.deepEqual(child.unexpected,[]);
    assert.deepEqual(child.permissions,[0,0,0]);
  }
  assert.deepEqual(await readdir(runs),[]);
});

for(const reason of ['cancellation','timeout']){
  test('native SDK kills running k6 and cleans up on '+reason,posix,async t=>{
    const {run,runs,reports}=await fakeK6(t,true);
    const controller=new AbortController();
    const interrupted=assert.rejects(run({
      signal:controller.signal,timeoutMs:reason==='timeout'?1500:10000
    }),/Native program interrupted/);
    async function cancelWhenReady(){
      if(reason!=='cancellation')return;
      // Wait for the child to start so this exercises live cancellation.
      for(let i=0;i<250 && !(await reports()).length;i++)await delay(20);
      controller.abort();
    }
    await Promise.all([interrupted,cancelWhenReady()]);
    const children=await reports();
    assert.equal(children.length,1);
    assert.equal(dirname(children[0].cwd),await realpath(runs));
    assert.throws(()=>process.kill(children[0].pid,0),{code:'ESRCH'});
    assert.deepEqual(await readdir(runs),[]);
  });
}
