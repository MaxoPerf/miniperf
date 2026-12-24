// tier: e2e
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {checked} from '../dist/journey/exchange.js';
import {previewJourneyBundle,packJourney,inspectFrozenJourneyBundle,previewLoadWorkers,unpackJourney} from '@maxoperf/miniperf';

async function workspace(t){
  const root=await mkdtemp(join(tmpdir(),'locust-exchange-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml'),archive=join(root,'shop.json');
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,
    [resolve('dist/cli.js'),'project',...args,'--json'],{cwd:root,timeout:20000})).stdout);
  return {root,file,archive,cli};
}

const url='https://example.invalid/search?q=shoes';
function project(requests=[url],execution={},scenario={}){
  return {
    execution:[{scenario:'search',executor:'locust',iterations:4,concurrency:5,...execution}],
    scenarios:{search:{requests,...scenario}},
  };
}

test('Locust CLI preserves the reviewed source, previews uneven worker shares and sends no traffic',async t=>{
  const {root,cli,file,archive}=await workspace(t);
  let visits=0;
  const server=createServer((req,res)=>{visits++;res.end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const source='# preserve comments\n'+stringify(project([
    base+'/browse',{url:base+'/cart',method:'post',label:'Add item',body:'private payload',headers:{'X-Shop':'private value'}}
  ]));
  await writeFile(file,source);
  await writeFile(join(root,'locustfile.py'),'raise Exception()');
  const review=await cli('pack',file);
  assert.deepEqual(review.assets.map(asset=>asset.path),['shop.yaml']);
  const packed=await cli('pack',file,'--revision',review.revision,'--output',archive);
  assert.deepEqual(packed,review);
  assert.deepEqual(await cli('inspect',archive),review);
  const inspected=await cli('inspect',archive,'--frozen','--revision',review.revision,'--workers','2');
  const {plan,workers}=inspected;
  assert.equal(plan.version,2);
  assert.equal(plan.users,5);
  assert.equal(plan.maxWorkers,5);
  assert.deepEqual(plan.executions.map(e=>[e.name,e.executor,e.users,e.iterations]),[['search','locust',5,4]]);
  assert.deepEqual(workers.map(w=>[w.users,w.executions[0].totalIterations]),[[3,12],[2,8]]);
  assert.deepEqual(workers,previewLoadWorkers(plan,2));
  assert.doesNotMatch(JSON.stringify(inspected),/127\.0|private payload|private value/);
  const restored=join(root,'copy');
  await unpackJourney(archive,restored,review.revision);
  assert.equal(await readFile(join(restored,'shop.yaml'),'utf8'),source);
  assert.equal(visits,0);
});

test('generated Locust coexists with JMeter and k6 without loading the script',async t=>{
  const {root,file,archive}=await workspace(t);
  const config=project(['GET','HEAD','POST','PATCH','DELETE','PUT','OPTIONS'].map(method=>({method,url})));
  config.execution.push({scenario:'a',concurrency:3,iterations:2},{scenario:'b',executor:'k6',concurrency:2,iterations:1});
  config.scenarios.a={requests:[url]};
  config.scenarios.b={script:'b.js'};
  await writeFile(file,stringify(config));
  await writeFile(join(root,'b.js'),'throw Error("do not run")');
  const {revision}=previewJourneyBundle(file);
  await packJourney(file,archive,revision);
  const {plan}=await inspectFrozenJourneyBundle(archive,revision);
  assert.deepEqual(plan.executions.map(e=>e.executor),['locust','jmeter','k6']);
  assert.equal(plan.users,10);
  assert.equal(plan.maxWorkers,2);
  assert.deepEqual(previewLoadWorkers(plan,2).map(w=>w.users),[6,4]);
  assert.throws(()=>previewLoadWorkers(plan,3),/workers/);
});

test('portable Locust refuses scripts, bindings, unbounded loads and unsafe requests',async t=>{
  const {file}=await workspace(t);
  const bad=[
    ...['', '/relative','ftp://example.com','https://','https:///a','http://[','http://a:70000',
      'https://user:pass@host/','https://@host/','https://a/b#','https://a/#frag','https://a/a b',
      'https://a\\b','https://a/\u0001','https://a/${TARGET}'].flatMap(value=>[project([value]),project([{url:value}])]),
    ...[{method:'CONNECT'},{method:'post '},{label:''},{label:'   '},{label:'${VAR}'},{body:{}},{body:'${VAR}'},
      {script:'file.py'},{'body-file':'data.txt'},{headers:[]},{headers:{'X-Value':5}},{headers:{'Bad Name':'v'}},
      {headers:{'X-Value':'a\r\nBad: v'}},{headers:{X:' invalid'}},{headers:{X:'🌍'}},{headers:{X:'ok',x:'other'}},
      {headers:{Authorization:'secret'}},{headers:{X:'${VAR}'}}].map(row=>project([{url,...row}])),
    ...[0,-1,0.5,Infinity,NaN,'2',Number.MAX_SAFE_INTEGER].flatMap(n=>[
      project([url],{concurrency:n}),project([url],{iterations:n})
    ]),
    project([],{}),project([url],{env:{TARGET:'x'}}),project([url],{}, {script:'bad.py'}),
    project([url],{}, {env:{}}),project([url],{concurrency:10001}),
  ];
  for(const [index,config] of bad.entries()){
    await writeFile(file,stringify(config));
    assert.throws(()=>previewJourneyBundle(file),Error,'invalid Locust fixture '+index);
  }
});

test('frozen inspection validates requests again for a self-consistent untrusted archive',async t=>{
  const {archive}=await workspace(t);
  const source=stringify(project([{url,headers:{'X-Test':'line\nbreak'}}]));
  const {payload,summary}=checked({version:1,entry:'shop.yaml',files:{'shop.yaml':Buffer.from(source).toString('base64')},
    bindings:{secret:[],env:[]}});
  await writeFile(archive,JSON.stringify({...payload,revision:summary.revision}));
  await assert.rejects(inspectFrozenJourneyBundle(archive,summary.revision),/Locust/);
});
