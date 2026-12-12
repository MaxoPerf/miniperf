import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {stringify} from 'yaml';
import {checked} from '../dist/journey/exchange.js';
import {
  inspectFrozenJourneyBundle,inspectJourneyBundle,packJourney,previewJourneyBundle,
  previewLoadWorkers,unpackJourney
} from '@maxoperf/miniperf';

const url='https://shop.invalid/catalog';
async function workspace(t){
  const root=await mkdtemp(join(tmpdir(),'k6-exchange-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return {root,file:join(root,'shop.yaml'),archive:join(root,'bundle.json')};
}

function project(executor='k6'){
  return {
    execution:[{scenario:'catalog',executor,concurrency:7,iterations:4,
      ...(executor==='k6'&&{'load-source':'yaml'})}],
    scenarios:{catalog:{
      headers:{'X-Shop':'shared-value','X-Language':'en'},
      requests:[url,{url:url+'/cart',method:'POST',label:'Add item',body:'item=123',
        headers:{'x-shop':'override-value'}}],
    }},
  };
}

test('generated k6 packs only reviewed YAML and partitions the shared iteration count once',async t=>{
  const {root,file,archive}=await workspace(t);
  const source='# keep this comment\n'+stringify(project());
  await writeFile(file,source);
  await writeFile(join(root,'generated.js'),'throw Error("unrelated")');
  await writeFile(join(root,'.env'),'TOKEN=unrelated');
  const review=previewJourneyBundle(file);
  assert.deepEqual(review.assets.map(a=>a.path),['shop.yaml']);
  assert.deepEqual(await packJourney(file,archive,review.revision),review);
  assert.deepEqual(await inspectJourneyBundle(archive),review);
  const inspection=await inspectFrozenJourneyBundle(archive,review.revision);
  const {plan}=inspection;
  assert.equal(plan.version,2);
  assert.equal(plan.users,7);
  assert.equal(plan.maxWorkers,7);
  assert.deepEqual(plan.executions.map(e=>[e.name,e.executor,e.concurrency,e.iterations]),[['catalog','k6',7,4]]);
  const shares=count=>previewLoadWorkers(plan,count).map(w=>w.executions[0]);
  assert.deepEqual(shares(3).map(e=>[e.users,e.totalIterations]),[[3,12],[2,8],[2,8]]);
  for(let count=1;count<=7;count++){
    assert.equal(shares(count).reduce((sum,e)=>sum+e.totalIterations,0),28);
  }
  assert.throws(()=>previewLoadWorkers(plan,8),/workers/);
  assert.doesNotMatch(JSON.stringify(inspection),/shop\.invalid|item=123|shared-value|override-value/);
  const copy=join(root,'copy');
  await unpackJourney(archive,copy,review.revision);
  assert.deepEqual(await readdir(copy),['shop.yaml']);
  assert.equal(await readFile(join(copy,'shop.yaml'),'utf8'),source);
  await writeFile(file,source.replace('override-value','changed'));
  await assert.rejects(packJourney(file,join(root,'changed.json'),review.revision),/revision/);
});

test('scenario headers and case-insensitive request overrides coexist across generated engines and a native k6 script',async t=>{
  const {root,file,archive}=await workspace(t);
  const config=project();
  for(const [executor,concurrency] of [['jmeter',3],['locust',2]]){
    config.execution.push({scenario:executor,executor,concurrency,iterations:2});
    config.scenarios[executor]=project(executor).scenarios.catalog;
  }
  config.execution.push({scenario:'native',executor:'k6',concurrency:2,iterations:1,env:{TARGET:url}});
  config.scenarios.native={script:'native.js'};
  const source=stringify(config);
  await writeFile(file,source);
  await writeFile(join(root,'native.js'),'throw Error("never import this script")');
  const {revision,assets}=previewJourneyBundle(file);
  assert.deepEqual(assets.map(a=>a.path),['native.js','shop.yaml']);
  await packJourney(file,archive,revision);
  const {plan}=await inspectFrozenJourneyBundle(archive,revision);
  assert.deepEqual(plan.executions.map(e=>e.executor),['k6','jmeter','locust','k6']);
  assert.equal(plan.maxWorkers,2);
  assert.deepEqual(previewLoadWorkers(plan,2).map(w=>w.executions.map(e=>e.totalIterations)),[[16,4,2,1],[12,2,2,1]]);
  await unpackJourney(archive,join(root,'copy'),revision);
  assert.equal(await readFile(join(root,'copy','shop.yaml'),'utf8'),source);
});

test('generated k6 requires explicit YAML ownership, bounded counts and literal requests',async t=>{
  const {root,file}=await workspace(t);
  await writeFile(join(root,'native.js'),'export default function(){}');
  async function reject(execution,scenario={}){
    const config=project();
    Object.assign(config.execution[0],execution);
    Object.assign(config.scenarios.catalog,scenario);
    await writeFile(file,stringify(config));
    assert.throws(()=>previewJourneyBundle(file),Error,JSON.stringify([execution,scenario]));
  }
  for(const source of [undefined,null,'script','YAML','auto'])await reject({'load-source':source});
  for(const executor of ['jmeter','locust'])await reject({executor});
  for(const key of ['concurrency','iterations']){
    for(const n of [undefined,null,0,-1,'2',1.5,Number.MAX_SAFE_INTEGER])await reject({[key]:n});
  }
  for(const execution of [{concurrency:10001},{env:{TARGET:url}},{'hold-for':'1s'},{'ramp-up':'1s'}])await reject(execution);
  await reject({'load-source':undefined},{script:'native.js',headers:undefined});
  await reject({},{script:'native.js',requests:undefined,headers:undefined});
  for(const scenario of [{script:'native.js'},{env:{TEST_VALUE:'x'}},{'load-source':'yaml'},{requests:[]}])await reject({},scenario);
  for(const request of ['/relative','ftp://shop.invalid','https://user@shop.invalid','https://shop.invalid/${ID}',
    null,{url,method:'BAD METHOD'},{url,body:{}},{url,label:'${ID}'},{url,body:'${ID}'},{url,'body-file':'native.js'}]){
    await reject({},{requests:[url,request]});
  }
});

for(const executor of ['k6','jmeter','locust']){
  test(executor+' portable headers reject malformed, private and duplicate fields in either scope',async t=>{
    const {file}=await workspace(t);
    for(const headers of [[],null,{'Bad Name':'v'},{'X-Shop':42},{'X-Shop':'a\r\nX-Other: b'},
      {'X-Shop':'a','x-shop':'b'},{'X-Shop':'${NAME}'},{'X-Shop':'${env.REGION}'},
      {Authorization:''},{cOoKiE:''},{'X-API-Key':''}]){
      for(const scope of ['scenario','request']){
        const config=project(executor);
        const scenario=config.scenarios.catalog;
        (scope==='scenario'?scenario:scenario.requests[1]).headers=headers;
        await writeFile(file,stringify(config));
        assert.throws(()=>previewJourneyBundle(file),Error,scope+' '+JSON.stringify(headers));
      }
    }
  });
}

test('frozen k6 inspection rechecks load ownership, header policy and asset closure even with a matching digest',async t=>{
  const {archive}=await workspace(t);
  for(const change of ['implicit schedule','duplicate header','extra file']){
    const config=project();
    if(change==='implicit schedule')delete config.execution[0]['load-source'];
    if(change==='duplicate header')config.scenarios.catalog.headers['x-shop']='duplicate';
    const files={'shop.yaml':Buffer.from(stringify(config)).toString('base64')};
    if(change==='extra file')files['generated.js']=Buffer.from('throw Error("unrelated")').toString('base64');
    const {payload,summary}=checked({version:1,entry:'shop.yaml',files,bindings:{secret:[],env:[]}});
    await writeFile(archive,JSON.stringify({...payload,revision:summary.revision}));
    assert.deepEqual(await inspectJourneyBundle(archive),summary);
    await assert.rejects(inspectFrozenJourneyBundle(archive,summary.revision),Error,change);
  }
});
