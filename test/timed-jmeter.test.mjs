// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {loadProject} from '../dist/journey/bundle.js';
import {inspectFrozenJourneyBundle,packJourney,previewJourneyBundle,previewLoadWorkers,unpackJourney} from '@maxoperf/miniperf';

const timed={executor:'jmeter',scenario:'shop',concurrency:5,holdFor:'11s',rampUp:'3s'};
const requests=['https://shop.invalid/catalog'];
function plan(change={},shop={requests}){
  const source={execution:[{...timed,...change}],scenarios:{shop}};
  return loadProject(Buffer.from(JSON.stringify(source)),'load.yaml').plan;
}

test('timed JMeter keeps ramp plus hold on each worker and preserves the CSV on restore',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'timed-jmeter-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'load.yaml'),archive=join(dir,'archive.json'),copy=join(dir,'copy');
  const source=`execution:
  - {executor: jmeter, scenario: shop, concurrency: 5, hold-for: 11s, ramp-up: 3s}
  - {executor: k6, scenario: script, concurrency: 2, loadSource: yaml, holdFor: 11s, rampUp: 3s}
  - {executor: jmeter, scenario: fixed, concurrency: 2, iterations: 3}
scenarios:
  shop:
    dataSources: [{path: items.csv, quoted: true, loop: true}]
    requests: [{label: Book, url: 'https://shop.invalid/book/\${item}'}]
  script: {script: cart.js}
  fixed: {requests: ['https://shop.invalid/health']}
`;
  const csv='item\nprivate-title\n';
  await writeFile(file,source);
  await writeFile(join(dir,'items.csv'),csv);
  await writeFile(join(dir,'cart.js'),'throw Error("do not evaluate during inspection");');
  const review=previewJourneyBundle(file);
  assert.deepEqual(review.assets.map(a=>a.path),['cart.js','items.csv','load.yaml']);
  await packJourney(file,archive,review.revision);
  const inspection=await inspectFrozenJourneyBundle(archive,review.revision);
  assert.equal(inspection.plan.version,2);
  assert.equal(inspection.plan.users,9);
  assert.equal(inspection.plan.maxWorkers,2);
  assert.deepEqual(inspection.plan.executions[0],plan().executions[0]);
  const workers=previewLoadWorkers(inspection.plan,2);
  assert.deepEqual(workers.map(w=>w.executions),[3,2].map(users=>[
    {name:'shop',executor:'jmeter',users,totalIterations:null,durationMs:14000,rampMs:3000},
    {name:'script',executor:'k6',users:1,totalIterations:null,durationMs:11000,rampMs:3000},
    {name:'fixed',executor:'jmeter',users:1,totalIterations:3},
  ]));
  const {stdout}=await promisify(execFile)(process.execPath,[
    resolve('dist/cli.js'),'project','inspect',archive,'--revision',review.revision,'--frozen','--workers','2','--json',
  ],{cwd:dir,signal:t.signal,timeout:10000});
  assert.deepEqual(JSON.parse(stdout),{...inspection,workers});
  assert.doesNotMatch(stdout,/shop\.invalid|private-title|do not evaluate/);
  await unpackJourney(archive,copy,review.revision);
  assert.equal(await readFile(join(copy,'load.yaml'),'utf8'),source);
  assert.equal(await readFile(join(copy,'items.csv'),'utf8'),csv);
});

test('timed JMeter accepts whole seconds and a ramp longer than the hold within the combined limit',()=>{
  for(const [holdFor,rampUp,durationMs,rampMs] of [
    ['1s',undefined,1000,0],['1s','0s',1000,0],['2s','5s',7000,5000],
    ['864000s',undefined,864000000,0],['777600s','86400s',864000000,86400000],
  ]){
    const row=plan({holdFor,rampUp}).executions[0];
    assert.deepEqual([row.durationMs,row.rampMs,row.iterations],[durationMs,rampMs,null]);
  }
});

test('timed JMeter requires explicit HTTP requests and unambiguous bounded scheduling',()=>{
  for(const change of [
    {executor:undefined},{executor:'unknown'},{loadSource:'yaml'},{loadSource:null},{iterations:1},{iterations:null},
    {holdFor:undefined},{holdFor:undefined,iterations:1},{holdFor:'0s'},{holdFor:'864001s'},
    {holdFor:'864000s',rampUp:'1s'},{rampUp:'86401s'},{concurrency:0},{env:{}},{files:['books.csv']},
    {'hold-for':'11s'},{'ramp-up':'3s'},
    ...['1ms','1m',1,null,' 1s','1s ','1.0s','-1s','01s','1S','+1s'].flatMap(value=>[{holdFor:value},{rampUp:value}]),
  ])assert.throws(()=>plan(change),Error,JSON.stringify(change));
  for(const scenario of [{script:'plan.jmx'},{requests,script:'plan.jmx'},{requests:[]},
    {steps:[{id:'one',request:{url:requests[0],status:200}}]}])
    assert.throws(()=>plan({rampUp:undefined},scenario));
});

test('a plan with the terminal capability cannot schedule timed JMeter requests',()=>{
  const terminal={protocol:'rte',rteServer:'terminal.example.org:992',rteProtocol:'VT420',
    rteConfig:{ssl:'TLS',terminalType:'VT420-7'},requests:[
      {label:'Open',rteAction:'CONNECT'},{label:'Enter',rteAction:'SEND_INPUT',attentionKey:'ENTER'},
      {label:'Close',rteAction:'DISCONNECT'},
    ]};
  const fixed={executor:'jmeter',scenario:'terminal',concurrency:2,iterations:1};
  const load=(execution,scenarios)=>loadProject(Buffer.from(JSON.stringify({
    modules:{jmeter:{protocolHandlers:{rte:'rte'}}},execution,scenarios,
  })),'load.yaml').plan;
  assert.equal(load([fixed],{terminal}).jmeterRte,true);
  assert.throws(()=>load([{...timed,scenario:'terminal'}],{terminal}));
  assert.throws(()=>load([fixed,timed],{terminal,shop:{requests}}));
});

test('timed JMeter rejects ambiguous YAML and sibling merge modifiers',()=>{
  const yaml=`execution:
  - {executor: jmeter, scenario: shop, concurrency: 2, holdFor: 4s}
scenarios:
  shop: {requests: ['https://shop.invalid/']}
`;
  for(const source of [
    yaml.replace('shop,','&id shop,').replace('  shop:', '  *id :'),
    yaml.replace('4s','!!str 4s'),
    yaml.replace('requests:', 'headers: {Mode: on}, requests:'),
    yaml.replaceAll('shop','^shop'),
  ])assert.throws(()=>loadProject(Buffer.from(source),'load.yaml'));
});

test('managed JMeter accepts inline bodies but never resolves worker-local body files',()=>{
  const post={method:'POST',url:requests[0]};
  for(const timing of [{},{holdFor:undefined,rampUp:undefined,iterations:1}]){
    const submit=fields=>plan(timing,{requests:[{...post,...fields}]});
    assert.doesNotThrow(()=>submit({body:'book'}));
    for(const key of ['body-file','bodyFile']){
      assert.throws(()=>submit({[key]:'private.txt'}),Error,key);
    }
  }
});
