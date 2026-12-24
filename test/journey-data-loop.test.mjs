// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,symlink,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import * as sdk from '@maxoperf/miniperf';
import {reader} from './helpers-reader.mjs';

const signal=new AbortController().signal;
async function setup(t){
  const root=await mkdtemp(join(process.cwd(),'.csv-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'trip.yaml'),csv=join(root,'places.csv');
  await writeFile(csv,'\ufeffname,id\r\n"Oslo, Norway",01\r\nRome,02\r\nParis,03\r\nLima,04\r\n');
  async function save(bounds,steps,after=[],before=[]){
    const loop={'for-each':{file:'places.csv',...bounds},as:'city',steps};
    await writeFile(file,JSON.stringify({execution:[{scenario:'trip',concurrency:2}],scenarios:{trip:{steps:[...before,loop,...after]}}}));
  }
  return {root,file,csv,save,run:()=>sdk.runJourney(file,{directory:root,signal,frozen:true})};
}

test('every user replays the selected rows from a transported snapshot and observes the read-ahead row',async t=>{
  const {root,file,csv,save}=await setup(t);
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.url);res.end('ok');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const get=path=>({request:{url:'http://127.0.0.1:'+server.address().port+'/'+path}});
  await save({from:2,to:3},[get('${loop.number}-${city.id}')],[get('after-${city.name}')]);
  await sdk.compileJourney(file,{signal});
  const {revision}=sdk.previewJourneyBundle(file);
  const archive=join(root,'archive.json'),copy=join(root,'copy');
  await sdk.packJourney(file,archive,revision);
  await rm(csv);
  await sdk.unpackJourney(archive,copy,revision);
  const result=await sdk.runJourney(join(copy,'trip.yaml'),{directory:root,signal,frozen:true});
  assert.equal(result.completed,2);
  assert.deepEqual(hits.sort(),['/1-02','/1-02','/2-03','/2-03','/after-Lima','/after-Lima']);
});

test('budget follows selected records and lock pins bytes without copying row values',async t=>{
  const {file,csv,save}=await setup(t);
  for(const [bounds,count] of [[{},4],[{from:3},2],[{to:0},0],[{to:1},1],[{from:7},0],[{from:0,to:10},4]]){
    await save(bounds,[{ai:{instruction:'Check order',action:'assert'},mode:'runtime'}]);
    const plan=sdk.planJourney(file,{explain:true});
    assert.equal(plan[0].runtimeAI.initialDecisions,count*2);
    assert.doesNotMatch(JSON.stringify(plan),/Oslo/);
  }
  await save({},[{ai:'Click #cart',mode:'compiled'}]);
  await sdk.compileJourney(file,{signal,compileProvider:reader});
  assert.doesNotMatch(await readFile(file.replace('.yaml','.lock.yaml'),'utf8'),/Oslo/);
  await writeFile(csv,'name,id\nNew,01\n');
  await assert.rejects(sdk.compileJourney(file,{signal,frozen:true}),/stale|drift/);
});

test('rejects invalid files and ranges before execution, and handles header-only CSV',async t=>{
  const {file,csv,save,run,root}=await setup(t);
  await symlink(csv,join(root,'alias.csv'));
  for(const bounds of [{file:'alias.csv'},{file:'../places.csv'},{file:'${file}.csv'},{from:-1},{to:0.5},{from:3,to:1},{start:1}]){
    await save(bounds,[]);
    assert.throws(()=>sdk.planJourney(file));
  }
  await save({},[{assert:'false'}]);
  for(const bad of ['name,name\n','name,id\nRome\n','__proto__\n','password\n']){
    await writeFile(csv,bad);
    assert.throws(()=>sdk.planJourney(file));
  }
  await writeFile(csv,'name,id\n');
  await sdk.compileJourney(file,{signal});
  assert.equal((await run()).completed,2);
});
