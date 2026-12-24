// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {compileNativeApi,compileNativeShard,compilePortableApi} from '../dist/journey/api-native-export.js';
import {expandNativeApi} from '../dist/journey/api-native-flows.js';
import {runNativeApi} from '@maxoperf/miniperf';

const rows=[{sku:'alpha one'},{sku:'bravo&2'},{sku:'carol=3'},{sku:'delta+4'}];
const project=({datasets={items:{rows,allocation:'unique-per-iteration'}},url='http://127.0.0.1:1/book',
  query={item:'${items.sku}'},users=2,iterations=2,execution={},steps}={})=>stringify({version:1,datasets,
  execution:[{executor:'http',scenario:'books',concurrency:users,iterations,...execution}],
  scenarios:{books:{steps:steps??[{id:'lookup',request:{url,status:200,query}}]}}});

// integration feature: projectKeys/datasets aiKeys/data
test('dataset columns bind into query parameters of the native plan',()=>{
  const plan=apiNativePlan(project());
  assert.deepEqual(plan.datasets,{items:{perIteration:true,rows}});
  assert.deepEqual(plan.steps[0].data,{item:'items.sku'});
  assert.equal(plan.steps[0].query,undefined);
});

test('invalid dataset declarations and references fail before any native file exists',()=>{
  for(const [options,error] of [
    [{users:3},/needs 6 rows, found 4/],
    [{datasets:{items:{rows:rows.slice(0,1)}}},/needs 2 rows, found 1/],
    [{query:{item:'${items.missing}'}},/column/],
    [{query:{item:'${other.sku}'}},/dataset/],
    [{query:{item:'literal'}},/whole variable/],
    [{datasets:{items:{file:'items.csv'}}},/expandNativeApi/],
    [{datasets:{items:{generate:{sku:'x'}}}},/rows or file/],
    [{datasets:{items:{rows,allocation:'random'}}},/allocation/],
    [{datasets:{items:{rows:[{sku:'a'},{other:'b'}]}},users:1,iterations:1},/same columns/],
    [{datasets:{items:{rows:[{token:'a'},{token:'b'}]}},query:{item:'${items.token}'}},/column/],
    [{datasets:{items:{rows:[{sku:'${env.X}'},{sku:'b'}]}}},/public literal/],
    [{datasets:{items:{rows},unused:{rows}}},/unused/i],
    [{url:'http://127.0.0.1:1/book?item=x'},/duplicate/],
  ])assert.throws(()=>apiNativePlan(project(options)),error,JSON.stringify(options));
  assert.equal(apiNativePlan(project({users:3,datasets:{items:{rows,exhaustion:'reuse'}}})).users,3);
});

test('portable exports refuse datasets instead of dropping them',async()=>{
  for(const engine of ['k6','jmeter','locust','gatling'])
    await assert.rejects(compilePortableApi(project(),engine),/dataset/i,engine);
});

test('CSV dataset files are resolved only at the file-aware boundary',async t=>{
  const root=await mkdtemp(join(tmpdir(),'native-data-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'items.csv'),'sku\n"alpha one"\nbravo&2\ncarol=3\ndelta+4\n');
  const yaml=project({datasets:{items:{file:'items.csv',allocation:'unique-per-iteration'}}});
  assert.deepEqual(apiNativePlan(expandNativeApi(yaml,root).yaml).datasets.items.rows,rows);
  assert.throws(()=>expandNativeApi(project({datasets:{items:{file:'../items.csv'}}}),root));
});

test('worker shards address disjoint global users',()=>{
  for(const index of [0,1]){
    const {plan}=compileNativeShard(project(),'k6',10000,{index,count:2});
    assert.deepEqual([plan.users,plan.shard],[1,{index,count:2}]);
  }
});

async function target(t){
  const seen=[];
  const server=createServer((req,res)=>{
    seen.push({item:new URL(req.url,'http://x').searchParams.get('item'),at:performance.now()});
    res.end('ok');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {seen,url:'http://127.0.0.1:'+server.address().port+'/book'};
}

test('the CLI plans a CSV dataset with its ramp offline',async t=>{
  const cwd=await mkdtemp(join(tmpdir(),'native-data-cli-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await writeFile(join(cwd,'items.csv'),'sku\na\nb\nc\nd\n');
  await writeFile(join(cwd,'api.yaml'),project({datasets:{items:{file:'items.csv'}},execution:{rampUp:'4s'}}));
  const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'plan','api.yaml','--executor','k6','--json'],{cwd});
  const summary=JSON.parse(stdout);
  assert.deepEqual([summary.requests,summary.users,summary.iterations],[4,2,2]);
});

// integration feature: toolKeys/timeoutMs
for(const [engine,binary] of Object.entries({k6:'K6_PATH',jmeter:'JMETER_PATH',gatling:'GATLING_PROJECT',locust:'LOCUST_PATH'})){
  const options={skip:!process.env['MINIPERF_'+binary],timeout:90000};
  test(engine+' sends each dataset row to its own user iteration',options,async t=>{
    const {seen,url}=await target(t);
    const run=yaml=>runNativeApi(yaml,engine,{allowGenerated:true,signal:t.signal,timeoutMs:80000});
    assert.equal((await run(project({url}))).ok,true);
    assert.deepEqual(seen.map(r=>r.item).sort(),rows.map(r=>r.sku).sort());
    seen.length=0;
    assert.equal((await run(project({url,datasets:{items:{rows}}}))).ok,true);
    assert.deepEqual(seen.map(r=>r.item).sort(),['alpha one','alpha one','bravo&2','bravo&2']);
  });
}
