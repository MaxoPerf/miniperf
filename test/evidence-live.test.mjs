// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {watch} from 'node:fs';
import {mkdir,mkdtemp,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createEvidenceStore,readEvidence} from '../dist/evidence.js';

const sample = (n,label='checkout') => ({scenario_id:'s',scenario_ref:'cart',executor:'k6',label_id:label,sample_label:label,
  timestamp:1000+n,duration_ms:2,response_code:'503',response_message:'failure',error_key:'503 failure',capture_source:'k6-generated-http',
  request:{method:'POST',url:'https://example.test/?token=live-url-secret',headers:{Authorization:'Bearer live-header-secret'},body:'{"password":"live-body-secret"}'},
  response:{status:503,body:'response '+n}});

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'live-exchange-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return {dir,path:join(dir,'bodies.json')};
}
async function until(fn, timeout=3000) {
  const end=Date.now()+timeout;
  do {const result=await fn();if(result)return result;await sleep(10);} while(Date.now()<end);
  assert.fail('Timed out waiting for evidence');
}
async function revision(path) {
  try {const s=await stat(path,{bigint:true});return [s.ino,s.mtimeNs].join(':');}
  catch(error){if(error.code!=='ENOENT')throw error;return null;}
}

test('live snapshots coalesce accepted updates, stay unchanged while idle, and force the last dirty revision',async t=>{
  const {path,dir}=await fixture(t);
  const store=createEvidenceStore({path,runnerId:'r',enabled:true,maxKeys:1,publishIntervalMs:150});
  for(let n=0;n<8;n++)store.record(sample(n));
  await until(async()=>await revision(path));
  const first=await revision(path);
  const roles=()=>readEvidence(path).map(x=>x.timestamp);
  assert.deepEqual(roles(),[1000,1007,1003,1004,1005,1006,1007]);
  assert.equal((await stat(path)).mode & 0o777,0o600);
  assert.doesNotMatch(await readFile(path,'utf8'),/live-(url|header|body)-secret/);
  assert.equal(store.record(sample(9,'dropped')),'dropped_key_cap');
  await sleep(175);assert.equal(await revision(path),first);
  store.record(sample(8));store.record(sample(9));
  await until(async()=>await revision(path)!==first);
  assert.deepEqual(roles(),[1000,1009,1005,1006,1007,1008,1009]);
  store.record(sample(10));
  await Promise.all([store.finish(),store.finish()]);
  assert.deepEqual(roles(),[1000,1010,1006,1007,1008,1009,1010]);
  const final=await revision(path);
  store.flush();await store.finish();await sleep(175);
  assert.equal(await revision(path),final);assert.deepEqual(await readdir(dir),['bodies.json']);
  assert.throws(()=>store.record(sample(11)),/closed/i);
});

test('overlapping periodic and explicit publication keeps the newer snapshot',async t=>{
  const {dir,path}=await fixture(t),s=createEvidenceStore({path,runnerId:'r',enabled:true,publishIntervalMs:50});
  const watcher=watch(dir);t.after(()=>watcher.close());
  const opened=new Promise(resolve=>watcher.on('change',(_event,name)=>{if(name?.startsWith('.bodies.json.') && name.endsWith('.tmp'))resolve();}));
  for(let i=0;i<20;i++){const value=sample(i,'group-'+i);value.response.body='x'.repeat(65535);s.record(value);}
  await Promise.race([opened,sleep(1500,undefined,{ref:false}).then(()=>{throw Error('Publisher did not open a temporary file');})]);
  s.record(sample(21,'last-group'));s.flush();await s.finish();
  assert.ok(readEvidence(path).some(row=>row.label_id==='last-group'));
  assert.deepEqual(await readdir(dir),['bodies.json']);
});

test('a failed live publication retries with the same filename, and final persistence errors reject without leaking timers or temporary files',async t=>{
  const {dir,path}=await fixture(t);await mkdir(path);
  const s=createEvidenceStore({path,runnerId:'r',enabled:true,publishIntervalMs:60});
  s.record(sample(1));await until(()=>s.stats.publishFailures>0);
  assert.ok((await stat(path)).isDirectory());
  await rm(path,{recursive:true});
  await until(async()=>await revision(path));
  assert.equal(readEvidence(path)[0].timestamp,1001);
  await rm(path);await mkdir(path);
  s.record(sample(2));await assert.rejects(s.finish(),/EISDIR|ENOTEMPTY|EEXIST|EPERM/);
  const failures=s.stats.publishFailures;await sleep(150);assert.equal(s.stats.publishFailures,failures);
  assert.deepEqual(await readdir(dir),['bodies.json']);
  await rm(path,{recursive:true});await s.finish();
  assert.deepEqual(readEvidence(path).filter(x=>x.role==='last_n').map(x=>x.timestamp),[1001,1002]);
});

test('local readers cannot change accepted evidence awaiting publication',async t=>{
  const {path}=await fixture(t),s=createEvidenceStore({path,runnerId:'r',enabled:true,publishIntervalMs:100});
  s.record(sample(1));
  const view=s.items()[0];
  view.request.headers.Authorization='external-header-secret';
  view.response.body_text='external-body-secret';
  await s.finish();
  assert.doesNotMatch(await readFile(path,'utf8'),/external-(header|body)-secret/);
});

for (const interrupted of [false,true]) test('active native k6 publishes sanitized evidence before '+(interrupted?'interruption':'successful completion'),{skip:!process.env.MINIPERF_K6_PATH,timeout:30000},async t=>{
  const {dir}=await fixture(t),gates=[];
  let failures=0;
  const target=createServer((req,res)=>{
    if(req.url.startsWith('/gate')){gates.push(()=>res.end('ok'));return;}
    res.writeHead(503,{'Content-Type':'application/json','Set-Cookie':'token=live-cookie-secret'});
    res.end(JSON.stringify({password:'live-response-secret',sequence:++failures}));
  });
  target.listen(0,'127.0.0.1');await once(target,'listening');
  t.after(()=>{target.closeAllConnections();target.close();});
  const origin='http://127.0.0.1:'+target.address().port,artifacts=join(dir,'artifacts'),config=join(dir,'config.json');
  const fail={url:origin+'/failure?token=live-url-secret',method:'POST',body:'{"password":"live-body-secret"}',headers:{Authorization:'Bearer live-header-secret','Content-Type':'application/json'},label:'checkout'};
  await writeFile(config,JSON.stringify({settings:{'artifacts-dir':artifacts},execution:{executor:'k6',scenario:'cart',iterations:1},scenarios:{cart:{requests:[fail,{url:origin+'/gate1',label:'gate1'},fail,{url:origin+'/gate2',label:'gate2'},fail]}}}));
  const child=spawn(process.execPath,['dist/cli.js','--quiet','--no-system-configs',config],{env:{...process.env,HOME:dir},stdio:['ignore','pipe','pipe']});
  let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',x=>output+=x);
  const done=once(child,'close');t.after(async()=>{if(child.exitCode===null && child.signalCode===null){child.kill('SIGINT');gates.forEach(release=>release());await done;}});
  await until(()=>gates.length===1,10000);
  const name=await until(async()=>(await readdir(artifacts)).find(n=>/^maxoperf-error-bodies\.[^.]+\.json$/.test(n)));
  const live=join(artifacts,name),before=readEvidence(live);
  assert.equal(child.exitCode,null);assert.equal(failures,1);
  assert.deepEqual(before.map(x=>x.role),['first','last','last_n']);
  assert.equal(JSON.parse(before[0].response.body_text).sequence,1);
  const safe=async()=>assert.doesNotMatch(await readFile(live,'utf8'),/live-(url|header|body|cookie|response)-secret/);
  await safe();gates[0]();
  await until(()=>gates.length===2,5000);
  if(interrupted)child.kill('SIGINT');
  else {
    await until(()=>readEvidence(live).filter(x=>x.role==='last_n').length===2,18000);
    assert.equal(child.exitCode,null);assert.equal(failures,2);
    assert.equal(JSON.parse(readEvidence(live).find(x=>x.role==='last').response.body_text).sequence,2);
    await safe();gates[1]();
  }
  const [code]=await done;assert.equal(code,interrupted?1:0,output);
  const expected=interrupted?2:3;
  const final=readEvidence(live);
  assert.equal(failures,expected);
  assert.deepEqual(final.filter(x=>x.role==='last_n').map(x=>JSON.parse(x.response.body_text).sequence),Array.from({length:expected},(_,i)=>i+1));
  assert.equal(JSON.parse(final.find(x=>x.role==='first').response.body_text).sequence,1);
  assert.equal(JSON.parse(final.find(x=>x.role==='last').response.body_text).sequence,expected);
  assert.equal((await readdir(artifacts)).filter(n=>n.startsWith('maxoperf-error-bodies.')).length,1);await safe();
  const rows=async prefix=>(await readFile(join(artifacts,(await readdir(artifacts)).find(n=>n.startsWith(prefix))),'utf8')).trim().split('\n').map(JSON.parse);
  const errors=await rows('maxoperf-errors'),kpis=await rows('maxoperf-kpis');
  assert.equal(errors.filter(x=>x.label==='checkout').reduce((n,x)=>n+x.sample_count,0),expected);
  assert.equal(kpis.filter(x=>x.label==='checkout' && x.outcome==='failed_error_code').reduce((n,x)=>n+x.count,0),expected);
});
