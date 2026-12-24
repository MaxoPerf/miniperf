// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {validateLiveControlConfig} from '../dist/schemas/index.js';

const cli=resolve('dist/cli.js');
const fixture=new URL('./fixtures/locust-control/journey.py',import.meta.url);
const native={skip:!process.env.MINIPERF_LOCUST_PATH, timeout:60000};
const token='locust-loopback-control';
async function until(f) {
  const end=Date.now()+14000;
  while(Date.now()<end) {const result=await f();if(result)return result;await delay(20);}
  throw Error('Timed out waiting for native Locust');
}
async function rpc(path,request) {
  const s=connect(path);let body='';
  try {
    await once(s,'connect');s.write(JSON.stringify({...request,token})+'\n');
    for await(const chunk of s)body+=chunk;
    return JSON.parse(body);
  } finally {s.destroy();}
}
const execution={executor:'locust',scenario:'checkout',concurrency:1,'hold-for':'15s','live-control':{'max-vus':2}};
async function launch(t,source,origin,extraEnv={}) {
  const dir=await mkdtemp(join(tmpdir(),'locust-users-')),artifacts=join(dir,'out'),socket=join(dir,'ctl.sock');
  await writeFile(join(dir,'journey.py'),source);
  await writeFile(join(dir,'plan.json'),JSON.stringify({
    settings:{'artifacts-dir':artifacts,'check-interval':'20ms',captureErrorBodies:false},
    execution:{...execution,env:{TARGET:origin,...extraEnv}},scenarios:{checkout:{script:'journey.py'}}}));
  const child=spawn(process.execPath,[cli,'-n','--quiet',join(dir,'plan.json')],{cwd:dir,env:{...process.env,HOME:dir,
    MINIPERF_CONTROL_TOKEN:token,MINIPERF_CONTROL_SOCKET:socket,MINIPERF_CONTROL_RUN_ID:'local-run',MAXOPERF_RUNNER_ID:'local-runner'},stdio:['ignore','pipe','pipe']});
  let logs=''; for(const stream of [child.stdout,child.stderr])stream.on('data',x=>logs+=x);
  const closed=once(child,'close');
  t.after(async()=>{
    if(child.exitCode===null && child.signalCode===null)child.kill('SIGINT');
    await closed;await rm(dir,{recursive:true,force:true});
  });
  const targets=()=>rpc(socket,{id:'list',op:'targets'});
  const actor=()=>until(async()=>{
    if(child.exitCode!==null)throw Error(logs);
    try{return (await targets()).targets?.find(x=>x.actorId==='locust:1' && x.observed?.nativeActive!==undefined);}catch{return;}
  });
  return {actor,socket,artifacts,closed,logs:()=>logs};
}

test('Locust control admits a bounded authored Python file with a positive hold period',()=>{
  const ex={...execution,scenario:{script:'flow.py'}};
  assert.deepEqual(validateLiveControlConfig(ex),[]);
  for(const other of [{scenario:{requests:['/']}},{scenario:{script:'flow.jmx'}},{iterations:5},{throughput:4},{processes:2},
    {'ramp-up':'1s'},{'hold-for':'0s'},{'live-control':{'max-vus':1001}},{'live-control':{'plugins-dir':'/tmp'}},{concurrency:3}])
    assert.notEqual(validateLiveControlConfig({...ex,...other}).length,0);
});

test('native Locust controls drain a held authored task and preserve the surviving HTTP session',native,async t=>{
  const hits=[],pending=new Map();let interrupted=0;
  const server=createServer((req,res)=>{
    const [,step,user,turn]=req.url.split('/');
    const hit={step,user:Number(user),turn:turn?Number(turn):null,cookie:req.headers.cookie??null,complete:false};hits.push(hit);
    res.on('close',()=>{if(!hit.complete)interrupted++;});
    const finish=()=>{
      const code=step==='last' && user==='2'?503:200;
      hit.complete=true;hit.code=code;
      if(step==='session')res.setHeader('Set-Cookie','session='+user+'; Path=/');
      res.writeHead(code);res.end(code===503?'held task completed with native 503':'ok');
    };
    if(step==='first')pending.set(user+'/'+turn,finish);else finish();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{for(const finish of pending.values())finish();server.closeAllConnections();server.close();});
  const run=await launch(t,await readFile(fixture,'utf8'),'http://127.0.0.1:'+server.address().port);
  const initial=await run.actor();
  assert.deepEqual(initial.capabilities,[{kind:'concurrency',unit:'virtual-users'}]);
  assert.deepEqual(initial.observed.workerIds,[1]);
  const receipts=[];
  const resize=async(previousRevision,target,deadlineMs=3000,correlationId='resize-'+(previousRevision+1))=>{
    const command={kind:'concurrency',unit:'virtual-users',target,previousRevision,revision:previousRevision+1,correlationId,
      runId:initial.runId,sessionId:initial.sessionId,deadlineMs,selector:{runnerId:initial.runnerId,scenarioId:initial.scenarioId}};
    const {receipt}=await rpc(run.socket,{id:correlationId,op:'command',actorId:initial.actorId,command});
    receipts.push(receipt);return receipt;
  };
  const observations=[];
  async function observed(f) {
    const s=await until(async()=>{const {observed}=await run.actor();return f(observed) && observed;});
    observations.push(s);return s;
  }
  async function release(key) {
    const finish=await until(()=>pending.get(key));pending.delete(key);finish();
  }
  await until(()=>pending.has('1/1'));
  const grown=await resize(0,2);assert.equal(grown.status,'applied');assert.deepEqual(grown.observed.workerIds,[1,2]);
  await until(()=>pending.has('2/1'));
  const short=resize(1,1,700);
  await observed(s=>s.revision===2 && s.drainingIds?.includes(2) && s.busyIds?.includes(2) && s.nativeActive===2);
  assert.ok(['partial','timeout'].includes((await short).status));
  assert.equal((await resize(0,0,3000,'stale')).status,'rejected');
  assert.equal((await resize(1,1,700)).status,receipts.find(r=>r.revision===2).status);
  assert.equal((await resize(2,3)).status,'rejected');
  assert.equal(hits.filter(h=>h.step==='session').length,2);
  await release('2/1');
  await observed(s=>s.revision===2 && s.draining===0 && s.nativeActive===1 && s.workerIds.join(',')==='1');
  await release('1/1');
  await until(()=>pending.has('1/2'));
  const toZero=resize(3,0);
  await observed(s=>s.drainingIds?.includes(1) && s.nativeActive===1);
  await release('1/2');
  const idle=await toZero;assert.equal(idle.status,'applied');assert.equal(idle.observed.nativeActive,0);
  const pausedHits=hits.length;await delay(180);assert.equal(hits.length,pausedHits);
  const regrown=await resize(4,1);assert.equal(regrown.status,'applied');assert.deepEqual(regrown.observed.workerIds,[3]);
  await until(()=>pending.has('3/1'));
  // One old user stays held while a later grow is pending. Count that user toward the physical cap.
  const secondTimeout=resize(5,0,500);await observed(s=>s.drainingIds?.includes(3));
  assert.ok(['partial','timeout'].includes((await secondTimeout).status));
  const overlap=resize(6,2);
  await observed(s=>s.revision===7 && s.drainingIds?.includes(3) && s.workerIds.join(',')==='3,4');
  await until(()=>pending.has('4/1'));await delay(100);
  assert.equal(hits.filter(h=>h.step==='session').length,4);
  await release('3/1');
  const replaced=await overlap;assert.equal(replaced.status,'applied');assert.deepEqual(replaced.observed.workerIds,[4,5]);
  await until(()=>pending.has('5/1'));
  const finish=resize(7,0);await observed(s=>s.draining===2);
  await release('4/1');await release('5/1');assert.equal((await finish).status,'applied');
  const [exit]=await run.closed;assert.equal(exit,1,run.logs());
  assert.equal(interrupted,0);assert.ok(hits.every(h=>h.complete));
  for (const [user,turns] of [[1,2],[2,1],[3,1],[4,1],[5,1]]) {
    const session=hits.filter(h=>h.user===user);
    assert.deepEqual(session.map(h=>h.step),['session',...Array.from({length:turns},()=>['first','last']).flat(),'retire']);
    assert.ok(session.slice(1).every(h=>h.cookie==='session='+user));
    for(let i=1;i<=turns;i++)assert.deepEqual(session.filter(h=>h.turn===i).map(h=>h.step),['first','last']);
  }
  const files=await readdir(run.artifacts),kpi=files.find(f=>f.startsWith('maxoperf-kpi') && f.endsWith('.ldjson'));
  const rows=(await readFile(join(run.artifacts,kpi),'utf8')).trim().split('\n').map(JSON.parse);
  const count=(label,outcome)=>rows.filter(r=>r.label===label && r.outcome===outcome && r.sample_kind==='request').reduce((n,r)=>n+r.count,0);
  assert.equal(count('COMBINED','all'),hits.length);assert.equal(count('last','failed_error_code'),1);
  assert.ok(files.every(f=>!f.includes('error-bodies')));
  if(process.env.MINIPERF_LOCUST_CONTROL_RECEIPT)await writeFile(process.env.MINIPERF_LOCUST_CONTROL_RECEIPT,JSON.stringify({
    exit,actor:initial.actorId,capabilities:initial.capabilities,initial:initial.observed,
    receipts:receipts.map(({correlationId,revision,status,reason,observed})=>({correlationId,revision,status,reason,observed})),
    observations,peer:hits,interrupted,combinedRequests:count('COMBINED','all'),failed:count('last','failed_error_code'),capture:false},null,2)+'\n');
});

test('native Locust control refuses multiple user classes, nested tasks, and distributed options before workload requests',native,async t=>{
  let traffic=0;const server=createServer((req,res)=>{traffic++;res.end();});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const ordinary=await readFile(fixture,'utf8'),origin='http://127.0.0.1:'+server.address().port;
  for(const [suffix,env,expected] of [
    ['\nclass Another(User): pass\n',{},/one local HttpUser class/],
    ['\nfrom locust import TaskSet\nclass Nested(TaskSet):\n    @task\n    def nested(self): self.client.get("/nested")\nUser.tasks=[Nested]\n',{},/ordinary HttpUser method tasks/],
    ['\nfrom locust import LoadTestShape\nclass CustomShape(LoadTestShape):\n    def tick(self): return (1, 1)\n',{},/no LoadTestShape/],
    ['\nUser.fixed_count=9\n',{},/no fixed_count/],
    ['',{LOCUST_PROCESSES:'2'},/one headless local process/],
    ['',{LOCUST_MODE_WORKER:'true'},/one headless local process/],
  ]) {
    const run=await launch(t,ordinary+suffix,origin,env);
    const [exit]=await run.closed;assert.equal(exit,1,String(expected));
    const dir=(await readdir(run.artifacts)).find(f=>f.startsWith('locust-'));
    const stderr=await readFile(join(run.artifacts,dir,'stderr.log'),'utf8');
    assert.match(stderr,expected);assert.equal(traffic,0);
  }
});
