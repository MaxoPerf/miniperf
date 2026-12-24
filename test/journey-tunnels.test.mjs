// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {resolve,join} from 'node:path';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {compileJourney,runJourney,planJourney} from '@maxoperf/miniperf';
import {reader,readerEnv} from './helpers-reader.mjs';

async function setup(t,respond){
  const {env}=await readerEnv(t);
  const dir=await mkdtemp(resolve('.tunnels-'));
  const traffic=[];
  const server=createServer((req,res)=>{
    traffic.push([req.method,req.url]);
    if(respond)return respond(req,res);
    res.writeHead(200,{'content-type':'text/html'}).end('<button id="submit" onclick="this.textContent=123">Submit</button>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const file=join(dir,'miniperf.yaml');
  const put=doc=>writeFile(file,JSON.stringify(doc));
  await put({scenarios:{test:{steps:[{request:{url:'${tunnel.shop}/item',method:'POST'}}]}}});
  const options={directory:join(dir,'results'),signal:t.signal};
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args,'--json'],{
    cwd:dir,env:{...env,SHOP:base},timeout:30000
  });
  return {cli,base,dir,file,put,traffic,options};
}

function handle(){
  const url=Promise.withResolvers(),done=Promise.withResolvers();
  let closed=0,opens=0;
  return {url,done,get closed(){return closed;},get opens(){return opens;},open(){
    opens++;
    return {url:url.promise,done:done.promise,async close(){closed++;done.resolve(0);}};
  }};
}

// feature: cliFlags/expose
test('offline plans expose names only and CLI binds reviewed origins from the environment',async t=>{
  const {cli,base,file,traffic,put}=await setup(t);
  await put({config:{origin:'${tunnel.shop}'},profiles:{sandbox:{origin:'${tunnel.dev}'}},scenarios:{
    api:{steps:[{request:{url:'${config.origin}/item'}}]},
    other:{steps:[{request:{url:'${tunnel.other}/foo'}}]}
  }});
  const plan=JSON.parse((await cli('plan','--explain','--scenario','api')).stdout);
  assert.deepEqual(plan.scenarios[0].tunnels,['shop']);
  assert.deepEqual(planJourney(file,{explain:true,scenario:'api',profile:'sandbox'})[0].tunnels,['dev']);
  assert.deepEqual(traffic,[]);
  await assert.rejects(cli('run','--scenario','api'),/Missing tunnel shop/);
  await assert.rejects(cli('run','--scenario','api','--tunnel','shop=SHOP','--tunnel','shop=SHOP'),/duplicate tunnel/);
  await assert.rejects(cli('compile','--preview','--tunnel','shop=SHOP'),/live/);
  for(const mode of ['--preview','--frozen']){
    await assert.rejects(cli('compile','--live',mode,'--expose','shop=3000'),/Live compilation/);
  }
  const lock=file.replace('.yaml','.lock.yaml');
  await cli('compile','--frozen','--scenario','api');
  await assert.rejects(readFile(lock),{code:'ENOENT'});
  await cli('compile','--scenario','api');
  const reviewed=await readFile(lock,'utf8');
  assert.match(reviewed,/api:/);
  assert.ok(!reviewed.includes(base));
  const result=await cli('run','--frozen','--scenario','api','--tunnel','shop=SHOP');
  assert.equal(JSON.parse(result.stdout).completed,1);
  assert.equal(await readFile(lock,'utf8'),reviewed);
  assert.deepEqual(traffic,[['GET','/item']]);
});

test('connection loss interrupts one in-flight write without replay and releases the handle',async t=>{
  const tunnel=handle();
  const {base,file,traffic,options}=await setup(t,()=>tunnel.done.resolve(1));
  const pending=runJourney(file,{...options,tunnels:{shop:tunnel.open}});
  await delay(50);
  assert.equal(tunnel.opens,1);
  assert.deepEqual(traffic,[]);
  tunnel.url.resolve(base);
  await assert.rejects(pending,/Tunnel disconnected: shop/);
  assert.deepEqual(traffic,[['POST','/item']]);
  assert.equal(tunnel.closed,1);
});

test('checks every binding before opening, releases partial starts and respects cancellation',async t=>{
  const {base,file,traffic,options,put}=await setup(t);
  const a=handle(),b=handle();
  await put({scenarios:{test:{steps:[{request:{url:'${tunnel.shop}'}},{request:{url:'${tunnel.billing}'}}]}}});
  const run=(billing,signal=t.signal)=>runJourney(file,{...options,signal,tunnels:{shop:a.open,billing}});
  await assert.rejects(run('https://user:password@example.org'),/origin/);
  assert.equal(a.opens,0);
  a.url.resolve(base);
  await assert.rejects(run(()=>{throw Error('SECRET');}),/Cannot start tunnel billing/);
  assert.equal(a.closed,1);
  const ctrl=new AbortController();
  const waiting=runJourney(file,{...options,signal:ctrl.signal,tunnels:{shop:base,billing:b.open}});
  await delay(40);
  ctrl.abort();
  await assert.rejects(waiting,/aborted/i);
  assert.equal(b.closed,1);
  assert.deepEqual(traffic,[]);
});

test('Chrome live compile and frozen replay share a named tunnel and release separate leases',{
  skip:!process.env.MINIPERF_TEST_CHROME,timeout:45000
},async t=>{
  const {base,file,put,dir,traffic,options}=await setup(t);
  await writeFile(join(dir,'open.yaml'),'steps:\n  - go: "${tunnel.shop}/page"\n');
  await put({browser:{executablePath:process.env.MINIPERF_TEST_CHROME},scenarios:{test:{steps:[
    {use:'./open.yaml'},{ai:'Click #submit'},{assertText:{css:'button',expected:'123'}}
  ]}}});
  const one=handle(),two=handle();
  one.url.resolve(base);two.url.resolve(base);
  await compileJourney(file,{signal:t.signal,trustTools:true,live:true,compileProvider:reader,allowGenerated:true,tunnels:{shop:one.open}});
  assert.equal(one.closed,1);
  assert.ok(!(await readFile(file.replace('.yaml','.lock.yaml'),'utf8')).includes(base));
  await runJourney(file,{...options,trustTools:true,frozen:true,tunnels:{shop:two.open}});
  assert.equal(two.closed,1);
  assert.equal(traffic.filter(([,url])=>url==='/page').length,2);
});

test('fixed dataset shortages fail during planning and before any tunnel opens',async t=>{
  const {file,traffic,options,put,cli}=await setup(t);
  await put({execution:[{scenario:'shop',concurrency:2}],
    datasets:{readers:{rows:[{name:'Ada'}]}},
    scenarios:{shop:{steps:[{request:{url:'${tunnel.shop}/item'}}]}}});
  const short=/Dataset exhausted: readers needs 2 rows, found 1/;
  assert.throws(()=>planJourney(file),short);
  await assert.rejects(cli('plan'),short);
  let opens=0;
  await assert.rejects(runJourney(file,{...options,tunnels:{shop(){opens++;throw Error('Unexpected tunnel');}}}),short);
  assert.equal(opens,0);
  assert.deepEqual(traffic,[]);
});
