// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {loadExecutors} from '../dist/executors/load.js';
import {runSchedule} from '../dist/scheduler.js';

const cli=resolve('dist/cli.js');
const native={skip:!process.env.MINIPERF_LOCUST_PATH, timeout:45000};
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'locust-managed-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.url);res.end('ok');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const host='http://127.0.0.1:'+server.address().port;
  async function run(load,scenario,managed=true,overrides={}){
    const out=await mkdtemp(join(dir,'out-'));
    const config={settings:{'artifacts-dir':out},execution:[{executor:'locust',scenario:'shop',...load}],
      scenarios:{shop:{'default-address':host,...scenario}}};
    await writeFile(join(dir,'run.json'),JSON.stringify(config));
    const env={...process.env,HOME:dir,MAXOPERF_RUN_ID:managed?'assignment':undefined,...overrides};
    let code=0,output='';
    try {
      await promisify(execFile)(process.execPath,[cli,'-n','run.json'],{cwd:dir,env,signal:t.signal,timeout:20000});
    }catch(error){code=error.code;output=error.stdout+error.stderr;}
    return {code,output,out};
  }
  return {dir,run,hits,host};
}

test('managed Locust with no installed binary never attempts package installation',async t=>{
  const {dir,run}=await fixture(t);
  const {code,output}=await run({iterations:2},{requests:['/']},true,{PATH:dir,MINIPERF_LOCUST_PATH:undefined});
  assert.equal(code,1,output);
  assert.match(output,/locust executable is required/);
});

test('early native EOF reports the managed deficit after draining results and preserves local behavior',native,async t=>{
  const {dir,run,hits}=await fixture(t);
  await writeFile(join(dir,'short.py'),`from locust import HttpUser,task
class Short(HttpUser):
    @task
    def early(self):
        self.client.get('/early')
        self.environment.runner.quit()
`);
  for(const managed of [true,false]){
    const {code,output,out}=await run({iterations:3},{script:'short.py'},managed);
    assert.equal(code,managed?1:0,output);
    if(managed)assert.match(output,/Managed Locust.*1 of 3 requests/);
    const rows=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    assert.ok(rows.some(row=>row.label==='/early'&&row.outcome==='all'&&row.count===1));
  }
  assert.deepEqual(hits,['/early','/early']);
});

test('managed generated Locust enforces the shared cap and fails if a deadline wins',native,async t=>{
  const {run,hits}=await fixture(t);
  const done=await run({iterations:3,concurrency:2},{requests:['/cap']});
  assert.equal(done.code,0,done.output);
  assert.deepEqual(hits,Array(6).fill('/cap'));
  const short=await run({iterations:4},{requests:['/slow'],'think-time':'15s'});
  assert.equal(short.code,1,short.output);
  assert.match(short.output,/Managed Locust.*1 of 4 requests/);
  assert.deepEqual(hits.slice(6),['/slow']);
});

test('managed Locust drains observations on scheduler cancellation without replacing the stop reason',native,async t=>{
  const {dir,hits,host}=await fixture(t);
  const previous=process.env.MAXOPERF_RUN_ID;
  process.env.MAXOPERF_RUN_ID='assignment';
  t.after(()=>{
    if(previous===undefined)delete process.env.MAXOPERF_RUN_ID;
    else process.env.MAXOPERF_RUN_ID=previous;
  });
  const controller=new AbortController();
  const reason=Error('requested stop');
  const observations=[];
  const context={signal:controller.signal,reportFailure:error=>controller.abort(error),emit:async event=>{
    if(event.kind==='observation'){
      observations.push(event.label);
      controller.abort(reason);
    }
  }};
  const instance=await loadExecutors.locust.create({scenarioId:'shop',projectDir:dir,artifactsDir:dir,
    iterations:50,scenario:{'default-address':host,requests:['/stop'],'think-time':'5s'}},context);
  await assert.rejects(runSchedule([{modules:[instance]}],{context,signal:controller.signal,checkIntervalMs:25}),
    error=>error===reason);
  assert.deepEqual(observations,['/stop']);
  assert.deepEqual(hits,['/stop']);
});
