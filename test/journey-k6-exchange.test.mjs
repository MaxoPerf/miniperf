// tier: unit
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
  await reject({files:['items.csv']});
  for(const scenario of [{script:'native.js'},{env:{TEST_VALUE:'x'}},{'load-source':'yaml'},{requests:[]}])await reject({},scenario);
  for(const request of ['/relative','ftp://shop.invalid','https://user@shop.invalid','https://shop.invalid/${ID}',
    null,{url,method:'BAD METHOD'},{url,body:{}},{url,label:'${ID}'},{url,body:'${ID}'},{url,'body-file':'native.js'}]){
    await reject({},{requests:[url,request]});
  }
});

for(const executor of ['k6','jmeter','locust']){
  test(executor+' preserves portable origin defaults, request overrides and standalone absolute URLs',async t=>{
    const {root,file}=await workspace(t);
    for(const [index,origin] of ['https://shop.invalid','http://127.0.0.1:41417',undefined].entries()){
      const config=project(executor);
      const scenario=config.scenarios.catalog;
      if(origin){
        scenario['default-address']=origin;
        scenario.requests[0]='/catalog?sort=price';
        scenario.requests[1].url='/cart';
        scenario.requests.push(origin+'/checkout');
      }
      const source=stringify(config);
      await writeFile(file,source);
      const {revision}=previewJourneyBundle(file);
      const archive=join(root,index+'.json');
      await packJourney(file,archive,revision);
      const inspected=await inspectFrozenJourneyBundle(archive,revision);
      assert.equal(inspected.plan.executions[0].executor,executor);
      assert.doesNotMatch(JSON.stringify(inspected),/shop\.invalid|127\.0\.0\.1|sort=price|override-value/);
      const copy=join(root,'copy-'+index);
      await unpackJourney(archive,copy,revision);
      assert.equal(await readFile(join(copy,'shop.yaml'),'utf8'),source);
    }
  });

  test(executor+' portable default-address requires a literal origin and unambiguous same-origin requests',async t=>{
    const {file}=await workspace(t);
    const origin='https://shop.invalid';
    async function reject(base,requests){
      const config=project(executor);
      config.scenarios.catalog={'default-address':base,requests};
      await writeFile(file,stringify(config));
      assert.throws(()=>previewJourneyBundle(file),Error,JSON.stringify([base,requests]));
    }
    for(const base of [null,42,'','shop.invalid','//shop.invalid','ftp://shop.invalid','HTTPS://shop.invalid',
      'https://SHOP.invalid','https://shop.invalid:65536','https://user@shop.invalid','https://${HOST}',
      origin+'/',origin+'/catalog',origin+'?sort=price',origin+'#fragment',origin+'\\path']){
      await reject(base,['/catalog']);
    }
    for(const path of ['catalog','//shop.invalid/catalog','//other.invalid/catalog','/\\other.invalid/catalog',
      '/a\\b','/a#fragment','/a/./b','/a/../b','/a/%2e%2e/b','/a/${ITEM}',origin+'/a/../b',
      'https://other.invalid/catalog','http://shop.invalid/catalog','https://shop.invalid:8443/catalog']){
      await reject(origin,[path]);
      await reject(origin,['/catalog',{url:path}]);
    }
    await reject(origin,[{url:'/cart',method:'POST',body:'${ITEM}'}]);
    await reject(origin,[{url:'/cart',headers:{'X-Shop':'${SHOP}'}}]);
  });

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
  for(const change of ['implicit schedule','duplicate header','cross-origin default','extra file']){
    const config=project();
    if(change==='implicit schedule')delete config.execution[0]['load-source'];
    if(change==='cross-origin default')config.scenarios.catalog['default-address']='https://other.invalid';
    if(change==='duplicate header')config.scenarios.catalog.headers['x-shop']='duplicate';
    const files={'shop.yaml':Buffer.from(stringify(config)).toString('base64')};
    if(change==='extra file')files['generated.js']=Buffer.from('throw Error("unrelated")').toString('base64');
    const {payload,summary}=checked({version:1,entry:'shop.yaml',files,bindings:{secret:[],env:[]}});
    await writeFile(archive,JSON.stringify({...payload,revision:summary.revision}));
    assert.deepEqual(await inspectJourneyBundle(archive),summary);
    await assert.rejects(inspectFrozenJourneyBundle(archive,summary.revision),Error,change);
  }
});

test('portable default-address cannot be attached to a native k6 script',async t=>{
  const {root,file}=await workspace(t);
  const config=project();
  delete config.execution[0]['load-source'];
  config.scenarios.catalog={script:'native.js'};
  await writeFile(join(root,'native.js'),'export default function(){}');
  await writeFile(file,stringify(config));
  assert.doesNotThrow(()=>previewJourneyBundle(file));
  config.scenarios.catalog['default-address']='https://shop.invalid';
  await writeFile(file,stringify(config));
  assert.throws(()=>previewJourneyBundle(file));
});

for(const executor of ['k6','locust','jmeter']){
  test(executor+' preserves transaction trees and checks every nested leaf before packaging',async t=>{
    const {file,archive}=await workspace(t);
    const config=project(executor);
    const scenario=config.scenarios.catalog;
    scenario.defaultAddress='https://shop.invalid';
    scenario.requests=[{transaction:'Shop',do:['/one',{transaction:'Buy',do:[{url:'/two',headers:{'X-Shop':'detail'}}]}]}];
    const source=stringify(config);
    await writeFile(file,source);
    const review=previewJourneyBundle(file);
    await packJourney(file,archive,review.revision);
    const {plan}=await inspectFrozenJourneyBundle(archive,review.revision);
    assert.equal(plan.executions[0].iterations,4);
    assert.equal(Buffer.from(JSON.parse(await readFile(archive,'utf8')).files['shop.yaml'],'base64').toString(),source);
    for(const bad of [{url:'https://other.invalid/two'},{url:'/two',headers:{'X-Invalid':'\nbad'}},
      {transaction:'',do:['/two']},{transaction:'Empty',do:[]},{transaction:'Extra',do:['/two'],url:'/bypass'},
      {transaction:'${dynamic}',do:['/two']}]){
      scenario.requests[0].do[1].do=[bad];
      await writeFile(file,stringify(config));
      assert.throws(()=>previewJourneyBundle(file),Error,JSON.stringify(bad));
    }
  });
}

test('one group around /one and /two stays hierarchical only in the JMeter plan',async()=>{
  const {parseRequests}=await import('../dist/executors/load/http-requests.js');
  const {locustPlan}=await import('../dist/executors/load/locust.js');
  const {jmeterRequestTree}=await import('../dist/executors/jmeter-dsl.js');
  const scenario={'default-address':'https://shop.invalid',requests:[{transaction:'Shop',do:['/one','/two']}]};
  const source=structuredClone(scenario);
  assert.deepEqual(parseRequests(scenario).map(r=>r.label),['/one','/two']);
  const locust=await locustPlan({iterations:2},scenario,'.');
  assert.deepEqual(locust.requests.map(r=>r.args.name??r.args.url),['/one','/two']);
  const tree=jmeterRequestTree(scenario);
  assert.deepEqual([...tree.matchAll(/<(TransactionController|HTTPSamplerProxy) [^>]*testname="([^"]+)"/g)].map(m=>m.slice(1)),
    [['TransactionController','Shop'],['HTTPSamplerProxy','/one'],['HTTPSamplerProxy','/two']]);
  assert.equal((tree.match(/<TransactionController /g)??[]).length,1);
  assert.deepEqual(scenario,source);
});

test('portable groups bound depth and keep controller settings specific to JMeter',async t=>{
  const {file}=await workspace(t);
  const config=project('jmeter');
  const scenario=config.scenarios.catalog;
  const group={transaction:'Buy',do:[url],includeTimers:true,forceParentSample:true};
  const pack=async()=>{await writeFile(file,JSON.stringify(config));return previewJourneyBundle(file);};
  scenario.requests=[group];
  await pack();
  group['include-timers']=true;
  await assert.rejects(pack(),/not both/);
  delete group['include-timers'];
  config.execution[0].executor='locust';
  await assert.rejects(pack(),/Unsupported Locust transaction/);
  scenario.requests=[url];
  for(let i=0;i<63;i++)scenario.requests=[{transaction:'Group',do:scenario.requests}];
  await pack();
  scenario.requests=[{transaction:'Too deep',do:scenario.requests}];
  await assert.rejects(pack(),/deeply nested/);
});

test('native k6 and generated JMeter share a pinned dataset across worker assignments',async t=>{
  const {root,file,archive}=await workspace(t);
  const csv='item\natlas\nnovel\n';
  const config={
    execution:[
      {executor:'k6',scenario:'shop',loadSource:'yaml',files:['items.csv'],concurrency:3,iterations:2},
      {executor:'jmeter',scenario:'books',concurrency:2,iterations:2},
    ],
    scenarios:{
      shop:{script:'books.js'},
      books:{dataSources:[{path:'items.csv',quoted:true,loop:false,randomOrder:false,variableNames:'item',delimiter:','}],
        requests:[url+'?item=${item}']},
    },
  };
  await writeFile(file,stringify(config));
  await writeFile(join(root,'books.js'),"const items=open('./items.csv');");
  await writeFile(join(root,'items.csv'),csv);
  await writeFile(join(root,'private.csv'),'password\nno\n');
  const {revision,assets}=previewJourneyBundle(file);
  assert.deepEqual(assets.map(a=>a.path),['books.js','items.csv','shop.yaml']);
  await packJourney(file,archive,revision);
  await writeFile(join(root,'items.csv'),'item\nnew\n');
  assert.notEqual(previewJourneyBundle(file).revision,revision);
  const {plan}=await inspectFrozenJourneyBundle(archive,revision);
  assert.equal(plan.maxWorkers,2);
  await unpackJourney(archive,join(root,'copy'),revision);
  assert.equal(await readFile(join(root,'copy/items.csv'),'utf8'),csv);
  config.scenarios.books={'data-sources':['items.csv'],requests:[url]};
  delete config.execution[0].loadSource;
  await writeFile(file,stringify(config));
  assert.doesNotThrow(()=>previewJourneyBundle(file));
});

test('reject invalid, unreviewed and private load datasets before transfer',async t=>{
  const {root,file}=await workspace(t);
  for(const name of ['items.csv','Items.csv','books.js','file.txt'])await writeFile(join(root,name),'item\natlas\n');
  await writeFile(join(root,'private.csv'),'item,"password"\natlas,private\n');
  for(const executor of ['k6','jmeter','locust']){
    const bad=[[],null,'items.csv',['items.csv','Items.csv'],['items.csv','items.csv'],['private.csv'],['file.txt'],['../items.csv'],['missing.csv']];
    if(executor==='k6')bad.push([{path:'items.csv'}]);
    if(executor==='locust')bad.push(['items.csv']);
    if(executor==='jmeter'){
      for(const field of [{loop:0},{quoted:'true'},{variableNames:'item,password'},{delimiter:null},{randomOrder:3},{extra:true},{randomOrder:true,'random-order':false}]){
        bad.push([{path:'items.csv',...field}]);
      }
    }
    for(const files of bad){
      const config=project(executor);
      if(executor==='k6'){
        config.execution[0].files=files;
        config.scenarios.catalog={script:'books.js'};
      }else config.scenarios.catalog.dataSources=files;
      await writeFile(file,stringify(config));
      assert.throws(()=>previewJourneyBundle(file),Error,executor+' '+JSON.stringify(files));
    }
  }
});
