// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {compileNativeApi} from '../dist/journey/api-native-export.js';
import {runGatling,runJMeter,runK6,runLocust,serve,skipGatling,skipJMeter,skipK6,skipLocust} from './api-intent-fixture.mjs';

// One frozen checkout source. For each engine: generate twice, run the export directly, run it
// through MiniPerf, and compare what the shop observed.
const frozen=readFileSync('test/fixtures/checkout-api.yaml','utf8');
const expected=[['GET','/cart',200],['GET','/express',200],['GET','/poll',200],['GET','/poll',200],
  ['GET','/stock',503],['GET','/stock',200],['POST','/receipt',201],['POST','/pay',201],['DELETE','/cart',204]];

async function shop(t){
  const state={stock:0,paid:[]};
  const server=await serve(t,(req,res,body)=>{
    const path=req.url.split('?')[0];
    if(path==='/stock')return res.writeHead(state.stock++%2?200:503).end('{}');
    if(path==='/pay')state.paid.push([req.url,body.toString()]);
    const status=req.method==='DELETE'?204:req.method==='POST'?201:200;
    res.writeHead(status,{'content-type':'application/json'}).end(status===204?'':'{"order":"o-7","tier":"gold"}');
  });
  return {...server,state};
}

for(const [engine,skip,direct] of [['k6',skipK6,runK6],['locust',skipLocust,runLocust],['jmeter',skipJMeter,runJMeter],['gatling',skipGatling,runGatling]]){
  test(engine+' export is reproducible offline and written byte for byte by the CLI',t=>{
    const cwd=mkdtempSync(join(tmpdir(),'checkout-'));
    t.after(()=>rmSync(cwd,{recursive:true,force:true}));
    const yaml=frozen.replaceAll('BASE','https://shop.example');
    const first=compileNativeApi(yaml,engine),second=compileNativeApi(yaml,engine);
    assert.deepEqual(second.files,first.files);
    writeFileSync(join(cwd,'api.yaml'),yaml);
    for(const out of ['one','two']){
      const result=spawnSync(process.execPath,[resolve('dist/cli.js'),'compile','api.yaml','--executor',engine,'--output',out],{cwd,encoding:'utf8',timeout:30000});
      assert.equal(result.status,0,result.stderr);
    }
    for(const name of readdirSync(join(cwd,'one'))){
      const text=readFileSync(join(cwd,'one',name),'utf8');
      assert.equal(readFileSync(join(cwd,'two',name),'utf8'),text,name);
      if(name!=='source-map.json')assert.equal(text,first.files[name],name);
    }
  });

  test(engine+' observes the same checkout run directly and through MiniPerf',{skip,timeout:125000},async t=>{
    const native=await shop(t);
    const exported=await direct(t,compileNativeApi(frozen.replaceAll('BASE',native.base),engine).files);
    assert.equal(exported.code,0,exported.stderr+exported.stdout);
    assert.deepEqual(native.log,expected);

    const through=await shop(t);
    const cwd=mkdtempSync(join(tmpdir(),'checkout-run-'));
    t.after(()=>rmSync(cwd,{recursive:true,force:true}));
    writeFileSync(join(cwd,'api.yaml'),frozen.replaceAll('BASE',through.base));
    const {stdout}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run','api.yaml','--executor',engine,'--allow-generated','--json'],
      {cwd,env:{...process.env,TMPDIR:cwd},timeout:100000});
    assert.equal(JSON.parse(stdout).ok,true,stdout);
    assert.deepEqual(through.log,native.log);
    assert.deepEqual(through.state.paid,native.state.paid);
    assert.deepEqual(through.state.paid,[['/pay?order=o-7','{"confirm":true}']]);
  });
}
