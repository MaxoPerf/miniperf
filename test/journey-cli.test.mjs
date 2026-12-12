import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {stringify} from 'yaml';

async function fixture(t) {
  const cwd=await mkdtemp(join(process.cwd(),'.journey-'));
  const traffic=[];
  const server=createServer((req,res)=>{
    traffic.push([req.url,req.headers['x-source']]);
    if(req.url==='/new') res.end('{"id":"product"}');
    else if(req.url==='/product') res.end('<button onclick="this.textContent=123">Buy</button>');
    else {res.statusCode=404;res.end('missing');}
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{server.close();await rm(cwd,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+server.address().port;
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),...args],{cwd,timeout:30000});
  const put=(name,obj)=>writeFile(join(cwd,name),typeof obj==='string'?obj:stringify(obj));
  return {base,traffic,cli,cwd,put};
}

test('multiple users, flow, real tool, request extraction and LDJSON survive CLI dispatch',async t=>{
  const {base,cli,cwd,traffic,put}=await fixture(t);
  await put('shop.mjs','export function path({id}) { return id; }');
  await put('order.yaml',{steps:[
    {request:{url:base+'/new',extract:{id:'$.id'}}},
    {call:'shop.path',with:{id:'${id}'},save:'product'},
    {request:{url:base+'/${product}',assert:{status:200}}}
  ]});
  await put('miniperf.yaml',{tools:{shop:'./shop.mjs'},headers:{'X-Source':'${user.id}-${iteration.id}'},
    execution:[{scenario:'cart',concurrency:2,iterations:2}],
    scenarios:{cart:{steps:[{transaction:'Shop',steps:[{use:'./order.yaml'}]}]}}});
  await assert.rejects(cli('run'),/trust-tools/);
  assert.equal(traffic.length,0);
  const {stdout}=await cli('run','--trust-tools','--json','--output','out');
  assert.equal(JSON.parse(stdout).completed,4);
  assert.equal(traffic.length,8);
  assert.deepEqual(traffic.filter(([url])=>url==='/product').map(([,h])=>h).sort(),['1-1','1-2','2-1','2-2']);
  const file=(await readdir(join(cwd,'out'))).find(f=>f.startsWith('maxoperf-kpis'));
  const rows=(await readFile(join(cwd,'out',file),'utf8')).trim().split('\n').map(JSON.parse);
  assert.ok(rows.some(r=>r.label==='Shop'));
});

test('compiled AI steps operate on the live page of the HTTP journey', {skip:!process.env.MINIPERF_TEST_CHROME},async t=>{
  const {base,cli,traffic,put}=await fixture(t);
  await put('miniperf.yaml',{browser:{executablePath:process.env.MINIPERF_TEST_CHROME},
    scenarios:{shop:{steps:[
      {request:{url:base+'/new',extract:{id:'$.id'}}},
      {go:base+'/${id}',headers:{'X-Source':'browser'}},{ai:'Click CSS button'},{assertText:{css:'button',expected:'123'}}
    ]}}});
  await cli('compile');
  assert.equal(traffic.length,0);
  await cli('run','--frozen','--trust-tools');
  assert.ok(traffic.some(([url,header])=>url==='/product'&&header==='browser'));
});

test('SDK and CLI share offline plans, partial compilation and frozen replay',async t=>{
  const {planJourney,compileJourney,runJourney}=await import('@maxoperf/miniperf');
  const {base,cli,cwd,traffic,put}=await fixture(t);
  const path=join(cwd,'miniperf.yaml');
  await put('miniperf.yaml',{scenarios:{
    purchase:{steps:[{if:true,then:[{request:{url:base+'/new'}}],else:[{repeat:2,do:[{id:'buy',ai:'Click CSS #buy'}]}]}]}
  }});
  const signal=new AbortController().signal;
  assert.equal(planJourney(path)[0].steps,2);
  assert.deepEqual(JSON.parse((await cli('plan','--json')).stdout).scenarios,planJourney(path));
  await cli('compile','--preview','--step','buy');
  await assert.rejects(readFile(join(cwd,'miniperf.lock.yaml')),{code:'ENOENT'});
  await cli('compile','--until','1');
  await assert.rejects(cli('compile','--frozen'),/frozen/);
  const result=await compileJourney(path,{signal,changed:true});
  assert.equal(result.steps,2);
  assert.equal(traffic.length,0);
  assert.equal((await runJourney(path,{signal,directory:join(cwd,'out'),frozen:true})).completed,1);
  assert.equal(traffic.length,1);
  await assert.rejects(cli('run','--preview'),/Use compile/);
});

test('frozen run checks only the selected flow, tool and data files before traffic',async t=>{
  const {cli,base,cwd,traffic,put}=await fixture(t);
  const {compileJourney,runJourney}=await import('@maxoperf/miniperf');
  const path=join(cwd,'miniperf.yaml');
  await put('rows.csv','id\nprivate-row\n');
  await put('cost.mjs','export function price(){return 10;}');
  await put('step.yaml',{steps:[{call:'cost.price'}]});
  await put('miniperf.yaml',{datasets:{rows:{file:'rows.csv'}},tools:{cost:'./cost.mjs'},scenarios:{
    catalog:{steps:[{request:{url:base+'/new'}},{use:'./step.yaml'}]},
    other:{steps:[{request:{url:base+'/new'}}]}
  }});
  await cli('compile');
  const lock=await readFile(join(cwd,'miniperf.lock.yaml'),'utf8');
  assert.match(lock,/cost.mjs/);
  assert.doesNotMatch(lock,/private-row|function price/);
  const signal=new AbortController().signal;
  const run=scenario=>runJourney(path,{scenario,signal,frozen:true,trustTools:true,directory:join(cwd,'out')});
  await put('cost.mjs','export function price(){return 11;}');
  await assert.rejects(run('catalog'),/cost.mjs/);
  assert.equal(traffic.length,0);
  assert.equal((await run('other')).completed,1);
  await compileJourney(path,{scenario:'catalog',signal});
  await put('step.yaml','# minor revision\nsteps: [{call: cost.price}]');
  await assert.rejects(run('catalog'),/step.yaml/);
  await put('rows.csv','id\nnew-row\n');
  await assert.rejects(run('other'),/rows.csv/);
  assert.equal(traffic.length,1);
});
