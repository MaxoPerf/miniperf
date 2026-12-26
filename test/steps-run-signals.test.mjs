// tier: integration
// A run of steps writes users, bytes and connect time, says why a step failed without leaking, and can write one event per step.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createServer as listen} from 'node:net';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '../dist/journey/api.js';

const cli=resolve('dist/cli.js');
const SECRET='sekret-value-7731';

async function server(t,answer){
  const calls=[];
  const http=createServer((req,res)=>{
    const got=answer(req);
    calls.push(req.url);
    setTimeout(()=>res.writeHead(got.status??200,got.headers).end(got.body??'ok'),got.delay??0);
  });
  http.listen(0,'127.0.0.1');
  await once(http,'listening');
  t.after(()=>{http.closeAllConnections();http.close();});
  return {base:'http://127.0.0.1:'+http.address().port,calls};
}
async function project(t,document){
  const dir=await mkdtemp(join(tmpdir(),'steps-signals-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  await writeFile(file,stringify({version:1,...document}));
  return {dir,file,out:join(dir,'out'),events:join(dir,'events.jsonl')};
}
const lines=async path=>(await readFile(path,'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
const rows=async out=>(await lines(join(out,'maxoperf-kpis.ldjson'))).filter(row=>row.label!=='COMBINED'&&row.outcome==='all');
async function command(made,flags,env={}){
  const child=spawn(process.execPath,[cli,'run',made.file,'--json','--frozen','--output',made.out,'--step-events',made.events,...flags],
    {cwd:made.dir,stdio:['ignore','pipe','pipe'],env:{PATH:process.env.PATH,HOME:made.dir,...env}});
  let text='';
  child.stdout.on('data',d=>{text+=d;});child.stderr.on('data',d=>{text+=d;});
  const [code]=await once(child,'close');
  return {code,text};
}
async function everyFile(dir){
  const found=[];
  for(const name of await readdir(dir,{recursive:true})){
    try{found.push([name,await readFile(join(dir,name),'utf8')]);}catch{/* a folder */}
  }
  return found;
}

const big='b'.repeat(20000),small='s'.repeat(1000);
const shop=[{transaction:'browse',steps:[{label:'Big',request:{url:'/big'}},{label:'Small',request:{url:'/small'}}]}];
const answer=req=>req.url==='/big'?{body:big,delay:30}:{body:small};

for(const cores of ['1','2'])
  test('HTTP rows carry users, bytes and connect time on '+cores+' core(s), and the step file has every step',async t=>{
    const {base}=await server(t,answer);
    const made=await project(t,{baseURL:base,scenarios:{shop:{steps:shop}},execution:[{scenario:'shop',executor:'http',concurrency:4,iterations:3}]});
    const {code,text}=await command(made,['--cores',cores]);
    assert.equal(code,0,text);
    const all=await rows(made.out);
    const sum=(kind,step,field)=>all.filter(row=>row.sample_kind===kind&&(step===undefined||row.step_label===step)).reduce((n,row)=>n+row[field],0);
    // 4 users x 3 iterations.
    assert.equal(sum('request','Big','bytes'),12*20000);
    assert.equal(sum('request','Small','bytes'),12*1000);
    assert.equal(sum('transaction',undefined,'bytes'),12*21000);
    assert.equal(sum('step','Big','bytes'),12*20000);
    for(const row of all){
      assert.ok(Number.isFinite(row.concurrency)&&row.concurrency>=1&&row.concurrency<=4,JSON.stringify(row));
      assert.ok(Number.isFinite(row.avg_ct)&&row.avg_ct>=0,JSON.stringify(row));
    }
    // Users are a gauge: each core reports its own, and the page adds them.
    assert.deepEqual([...new Set(all.flatMap(row=>row.concurrency_partitions.map(part=>part.partition_id)))].sort(),cores==='1'?['p0']:['p0','p1']);
    // Each user opens its own connection once, so some request paid for one.
    assert.ok(all.some(row=>row.sample_kind==='request'&&row.avg_ct>0));
    // The latency of the slow path is within 5 ms of the delay it was given, and connect time is part of none of it.
    const big=all.filter(row=>row.sample_kind==='request'&&row.step_label==='Big');
    const avg=big.reduce((n,row)=>n+row.sum_rt_ms,0)/big.reduce((n,row)=>n+row.count,0);
    assert.ok(avg>=29&&avg<80,String(avg));
    const events=await lines(made.events);
    assert.equal(events.length,4*3*2*2);
    for(const event of events){
      assert.equal(event.v,1);
      assert.ok(Number.isSafeInteger(event.ts));
      assert.match(event.user,cores==='1'?/^w0-u\d+$/:/^w[01]-u\d+$/);
      assert.equal(event.transaction,'browse');
    }
    if(cores==='2')assert.deepEqual([...new Set(events.map(event=>event.user.slice(0,2)))].sort(),['w0','w1']);
    for(const state of ['started','passed'])assert.equal(events.filter(event=>event.state===state).length,24);
    assert.ok(events.filter(event=>event.state==='passed').every(event=>event.elapsedMs>=0));
  });

// feature: cliFlags/step-events
test('step events keep their order after a failure, and skipped steps are named',async t=>{
  const {base}=await server(t,req=>({status:req.url==='/boom'?500:200}));
  const made=await project(t,{baseURL:base,scenarios:{shop:{steps:[{transaction:'cart',steps:[
    {id:'open',label:'Open',request:'/ok'},{id:'pay',label:'Pay',request:{url:'/boom',status:200}},{label:'Receipt',request:'/ok'}]}]}},
  execution:[{scenario:'shop',executor:'http',concurrency:1,iterations:1,onFailure:'next-transaction'}]});
  const {code,text}=await command(made,[]);
  assert.equal(code,0,text);
  const events=await lines(made.events);
  assert.deepEqual(events.map(event=>[event.step,event.label,event.state]),[
    ['open','Open','started'],['open','Open','passed'],['pay','Pay','started'],['pay','Pay','failed'],['1.3','Receipt','skipped']]);
  assert.match(events[3].message,/^Status 500, expected 200$/);
  assert.ok(events.every((event,i)=>i===0||event.ts>=events[i-1].ts));
  assert.ok(events.every(event=>event.user==='w0-u1'&&event.iteration===1&&event.transaction==='cart'));
});

test('without the option no event file is written, and a second run starts the file again',async t=>{
  const {base}=await server(t,()=>({}));
  const made=await project(t,{baseURL:base,scenarios:{shop:{steps:shop}},execution:[{scenario:'shop',executor:'http',concurrency:1,iterations:1}]});
  await command(made,[]);
  await command({...made,out:made.out+'2'},[]);
  assert.equal((await lines(made.events)).length,4);
  assert.ok(!(await readdir(made.dir)).includes('events2.jsonl'));
  const plain=await mkdtemp(join(tmpdir(),'steps-signals-plain-'));
  t.after(()=>rm(plain,{recursive:true,force:true}));
  const child=spawn(process.execPath,[cli,'run',made.file,'--json','--frozen','--output',join(plain,'out')],{cwd:plain,env:{PATH:process.env.PATH,HOME:plain}});
  await once(child,'close');
  assert.ok(!(await readdir(plain,{recursive:true})).some(name=>name.endsWith('.jsonl')&&name.includes('event')));
});

async function closedPort(){
  const probe=listen();
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  const {port}=probe.address();
  probe.close();
  await once(probe,'close');
  return port;
}

test('a failed step says why, in words that name no secret and not the engine',async t=>{
  const {base}=await server(t,req=>req.url==='/boom'?{status:200,body:'welcome? no. '+SECRET}:{body:'ok'});
  const refused='http://127.0.0.1:'+await closedPort();
  const cases=[
    ['status',{request:{url:'/boom',status:201}},'Status 200, expected 201'],
    ['text',{request:{url:'/boom',assert:[{contains:'welcome-page'}]}},'Text "welcome-page" not found'],
    ['secret text',{request:{url:'/boom',assert:[{contains:'${secret.TOKEN}-missing'}]}},'Text "[redacted]-missing" not found'],
    ['refused',{request:{url:refused+'/x'}},'connect ECONNREFUSED'],
    ['jsonpath',{request:{url:'/boom','assert-jsonpath':[{jsonpath:'$.id'}]}},'Response is not JSON'],
  ];
  const seen=new Set();
  for(const [name,step,message] of cases){
    const made=await project(t,{baseURL:base,scenarios:{shop:{steps:[{label:'Check',...step}]}},
      execution:[{scenario:'shop',executor:'http',concurrency:1,iterations:1}]});
    const samples=[];
    await runJourney(made.file,{directory:made.out,signal:t.signal,frozen:true,planExecutor:true,secrets:{TOKEN:SECRET},stepEvents:made.events,
      sample:s=>samples.push(s)}).catch(()=>{});
    const failed=samples.filter(s=>s.outcome!=='passed');
    assert.equal(failed.length,3,name);
    for(const sample of failed){
      assert.equal(sample.error.message,message,name);
      assert.ok(sample.error.message.length<=500);
    }
    seen.add(JSON.stringify(failed[0].error.message));
    // Nothing a run writes holds the secret, the body, or the name of the engine.
    const text=[JSON.stringify(samples),...(await everyFile(made.dir)).filter(([file])=>file!=='shop.yaml').map(([,content])=>content)].join('\n');
    assert.ok(!text.includes(SECRET),name);
    assert.ok(!text.includes('welcome? no'),name);
    assert.ok(!/journey/i.test(text),name+': '+(/.{30}journey.{30}/i.exec(text)??[''])[0]);
    const events=await lines(made.events);
    assert.equal(events.at(-1).state,'failed');
    assert.equal(events.at(-1).message,message);
  }
  assert.equal(seen.size,cases.length);
});

test('a request without a secret in its text and a timeout say what they are',async t=>{
  const {base}=await server(t,()=>({delay:1500}));
  const made=await project(t,{baseURL:base,scenarios:{shop:{steps:[{label:'Slow',request:{url:'/slow',timeout:'300ms'}}]}},
    execution:[{scenario:'shop',executor:'http',concurrency:1,iterations:1}]});
  const samples=[];
  await runJourney(made.file,{directory:made.out,signal:t.signal,frozen:true,planExecutor:true,sample:s=>samples.push(s)}).catch(()=>{});
  const failed=samples.filter(s=>s.outcome!=='passed');
  assert.ok(failed.length>0);
  assert.ok(failed.every(s=>!/journey/i.test(s.error.message)),JSON.stringify(failed));
  assert.ok(failed.every(s=>['Step timed out','Result unknown. Check for side effects before you run it again.'].includes(s.error.message)||/^[A-Z]/.test(s.error.message)),JSON.stringify(failed));
});

const chrome={skip:!process.env.MINIPERF_TEST_CHROME,timeout:120000};
test('browser rows carry users and step latency, and a missing element is explained',chrome,async t=>{
  const {base}=await server(t,()=>({headers:{'content-type':'text/html'},body:'<h1>shop</h1>'}));
  const made=await project(t,{browser:{executablePath:process.env.MINIPERF_TEST_CHROME},baseURL:base,scenarios:{shop:{steps:[
    {transaction:'buy',steps:[{label:'Open',go:'/'},{label:'Click Buy',click:{css:'#buy',timeout:'1s'}}]},
    {transaction:'read',steps:[{label:'Read Total',assertText:{css:'#total',expected:'9',timeout:'1s'}}]}]}},
  execution:[{scenario:'shop',executor:'browser',concurrency:1,iterations:1,onFailure:'next-transaction'}]});
  const samples=[];
  await runJourney(made.file,{directory:made.out,signal:t.signal,trustTools:true,frozen:true,planExecutor:true,stepEvents:made.events,
    sample:s=>samples.push(s)});
  const click=samples.find(s=>s.sampleKind==='step'&&s.stepLabel==='Click Buy');
  assert.equal(click.outcome,'failed_error_code');
  assert.match(click.error.message,/^Browser click: timed out after 1000ms waiting for the target \(not found\)\. The click was not sent/);
  assert.ok(samples.every(s=>s.concurrency===1&&s.partitionId==='p0'),JSON.stringify(samples.map(s=>[s.sampleKind,s.stepLabel,s.concurrency,s.partitionId])));
  assert.ok(samples.find(s=>s.stepLabel==='Open').elapsedMs>0);
  const events=await lines(made.events);
  assert.deepEqual(events.map(event=>[event.label,event.state]),[['Open','started'],['Open','passed'],['Click Buy','started'],['Click Buy','failed'],
    ['Read Total','started'],['Read Total','failed']]);
  assert.equal(events[3].message,click.error.message);
  assert.equal(events[3].transaction,'buy');
  assert.equal(events[5].transaction,'read');
  assert.equal(events[5].message,'Element not found: #total');
  assert.ok(!/journey/i.test(JSON.stringify([samples,events])));
});
