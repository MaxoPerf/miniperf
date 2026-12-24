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
import {locustPlan} from '../dist/executors/load/locust.js';

const cli=resolve('dist/cli.js');
const native={skip:!process.env.MINIPERF_LOCUST_PATH,timeout:45000};
test('Locust plans account for ramp time, default request limits and invalid fields',async()=>{
  const plan=load=>locustPlan(load,{script:'work.py'},'.');
  const scheduled=await plan({concurrency:3,'ramp-up':'2s','hold-for':'5s',iterations:4});
  assert.equal(scheduled.limit,12);
  assert.deepEqual(scheduled.args.slice(2,8),['--users','3','--spawn-rate','1.5','--run-time','7s']);
  assert.equal((await plan({'hold-for':'1s'})).limit,0);
  assert.equal((await plan({concurrency:{local:2}})).limit,2);
  assert.ok((await plan({})).args.includes('10s'));
  await assert.rejects(plan({concurrency:3,iterations:Number.MAX_SAFE_INTEGER}),/safe integer/);
  await assert.rejects(plan({'ramp-up':'100ms'}),/whole second/);
  await assert.rejects(plan({throughput:20}),/throughput/);
  const cyclic=[];
  cyclic.push({transaction:'cycle',do:cyclic});
  await assert.rejects(locustPlan({},{requests:cyclic},'.'),/Recursive/);
  await assert.rejects(locustPlan({},{requests:['/local']},'.'),/default-address/);
  for(const [request,reason] of [
    [{assert:[{contains:'abc',subject:'unsupported'}]},/subject/],
    [{headers:{'X-Bad':'bad\nvalue'}},/header/],
    [{method:'INVALID'},/method/],
    [{'body-file':'.'},/regular file/],
    [{'extract-jsonpath':{field:'$.field'}},/Unsupported Locust request/],
  ])await assert.rejects(locustPlan({},{requests:[{url:'http://127.0.0.1/test',...request}]},'.'),reason);
});

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'locust-schedule-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[];
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const part of req)body+=part;
    hits.push([req.method,req.url,body,req.headers['x-scope']]);
    await new Promise(resolve=>setTimeout(resolve,30));
    res.writeHead(200,{'Content-Length':2});res.end('ok');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  async function run(load,scenario,expected=0){
    hits.length=0;
    const out=await mkdtemp(join(dir,'out-'));
    const config={settings:{'artifacts-dir':out},execution:[{executor:'locust',scenario:'shop',...load}],scenarios:{shop:scenario}};
    await writeFile(join(dir,'run.json'),JSON.stringify(config));
    try {
      await promisify(execFile)(process.execPath,[cli,'-n','run.json'],{cwd:dir,env:{...process.env,HOME:dir},signal:t.signal});
      assert.equal(expected,0);
    }catch(error){
      assert.equal(error.code,expected,error.stdout||error.message);
    }
    const rows=(await readFile(join(out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    const all=rows.filter(x=>x.outcome==='all'&&x.sample_kind==='request'&&x.label!=='COMBINED');
    assert.equal(all.reduce((sum,row)=>sum+row.count,0),hits.length);
    assert.ok(all.every(x=>x.bytes===2*x.count&&x.response_code_counts['200']===x.count));
    return rows;
  }
  return {dir,origin,hits,run};
}

test('Locust generated requests honor header and body precedence, labels and a shared request cap',native,async t=>{
  const {dir,hits,run,origin}=await fixture(t);
  const text='two "quoted" lines\nnext line';
  await writeFile(join(dir,'text.txt'),text);
  const rows=await run({iterations:4},{
    'default-address':origin,headers:{'X-Scope':'global'},timeout:'2s','think-time':'1ms',
    requests:[
      {url:'/first',label:'first',assert:['^ok$',{subject:'http-code',contains:[200],regexp:false}]},
      {url:'/form',method:'POST',headers:{'x-scope':'local'},body:{value:'form'}},
      {url:'/file',method:'PUT','body-file':'text.txt'},
      {url:'/inline',method:'PATCH','body-file':'missing',body:'inline'}
    ]
  });
  assert.deepEqual(hits,[['GET','/first','','global'],['POST','/form','value=form','local'],
    ['PUT','/file',text,'global'],['PATCH','/inline','inline','global']]);
  assert.ok(rows.some(x=>x.label==='first'&&x.outcome==='passed'));
  await run({iterations:3},{requests:[{transaction:'group',do:[origin+'/first',{transaction:'nested',do:[origin+'/second']}]}]});
  assert.deepEqual(hits.map(hit=>hit[1]),['/first','/second','/first']);
});

// covers: Locust failed assertions exit 0 like the reference runner
test('Locust generated assertion failures survive the last request, preserve actual status and exit 0',native,async t=>{
  const {hits,run,origin}=await fixture(t);
  const rows=await run({iterations:2},{'default-address':origin,requests:[
    {url:'/body',assert:[{contains:['ok','missing'],not:true,regexp:false}]},
    {url:'/code',assert:[{subject:'http-code',contains:'^4'}]}
  ]},0); // owner decision 2026-12-15: assertion failures exit zero like the reference
  assert.equal(hits.length,2);
  for(const path of ['/body','/code'])assert.ok(rows.some(x=>x.label===path&&x.outcome==='failed_assertion'&&x.count===1));
});

test('Locust native two-request tasks share one cap across concurrent users',native,async t=>{
  const {dir,hits,run,origin}=await fixture(t);
  for(const cls of ['HttpUser','FastHttpUser']){
    await writeFile(join(dir,'work.py'),`from locust import ${cls},task
class Client(${cls}):
    @task
    def work(self):
        self.client.get('/first')
        self.client.get('/second')
`);
    const rows=await run({iterations:5,concurrency:2,'ramp-up':'1s','hold-for':'4s'},{script:'work.py','default-address':origin});
    assert.equal(hits.length,10);
    assert.ok(rows.some(row=>row.concurrency===2));
  }
});

// covers: Locust expected 404 parity
test('Locust expected 404 received as 200 records failures and exits 0',native,async t=>{
  const {hits,run,origin}=await fixture(t);
  const rows=await run({iterations:2},{'default-address':origin,requests:[{url:'/first',assert:[{subject:'http-code',contains:['404'],regexp:false}]}]},0);
  assert.equal(hits.length,2);
  // Summed: the two requests can land in different one-second result buckets.
  assert.equal(rows.filter(x=>x.label==='/first'&&x.outcome==='failed_assertion').reduce((sum,row)=>sum+row.count,0),2);
});
test('Locust connection errors still exit 1',native,async t=>{
  const {dir}=await fixture(t);
  await writeFile(join(dir,'run.json'),JSON.stringify({settings:{'artifacts-dir':join(dir,'down')},execution:[{executor:'locust',scenario:'s',iterations:1}],
    scenarios:{s:{'default-address':'http://127.0.0.1:9',requests:[{url:'/x',assert:[{subject:'http-code',contains:['200'],regexp:false}]}]}}}));
  await assert.rejects(promisify(execFile)(process.execPath,[cli,'-n','run.json'],{cwd:dir,env:{...process.env,HOME:dir}}),e=>e.code===1);
});
test('Locust ramp never starts more requests than the target (30, not 31)',native,async t=>{
  const {dir,hits,run,origin}=await fixture(t);
  await writeFile(join(dir,'work.py'),`from locust import HttpUser,task
class Client(HttpUser):
    @task
    def two(self):
        self.client.get('/first')
        self.client.get('/second')
`);
  for(let i=0;i<3;i++){
    await run({iterations:15,concurrency:2,'ramp-up':'1s','hold-for':'3s'},{script:'work.py','default-address':origin});
    assert.equal(hits.length,30);
  }
});
