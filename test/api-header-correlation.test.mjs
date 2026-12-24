// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {parse,stringify} from 'yaml';
import {compileNativeApi,compilePortableApi} from '../dist/journey/api-native-export.js';
import {portableGatlingFiles,portableJmeterFiles,portableLocustFiles} from '../dist/journey/api-portable-jmeter.js';

const cli=join(import.meta.dirname,'../dist/cli.js');
const k6=process.env.MINIPERF_NATIVE_K6_BINARY || process.env.MINIPERF_K6_PATH;
const engines={
  k6,
  jmeter:process.env.MINIPERF_JMETER_PATH,
  locust:process.env.MINIPERF_LOCUST_PATH,
  gatling:process.env.MINIPERF_GATLING_PROJECT ||
    (process.env.MINIPERF_GATLING_PATH && process.env.MINIPERF_GATLING_MAVEN_REPOSITORY),
};
const regenerate={jmeter:portableJmeterFiles,locust:portableLocustFiles,gatling:portableGatlingFiles};

function source(base,iterations) {
  return stringify({
    version:1,
    execution:[{executor:'http',scenario:'shop',concurrency:1,iterations}],
    scenarios:{shop:{steps:[
      {id:'open',request:{url:base+'/open',status:200,extract:{order:{header:'X-Order-Id'}}}},
      {id:'details',request:{url:base+'/details',status:200,query:{ref:'${order}'},
        extract:{confirmation:{header:'X-Order-Id'},sku:'$.items[0].sku'}}},
      {id:'confirm',request:{url:base+'/confirm',status:200,query:{ref:'${confirmation}',sku:'${sku}'}}},
    ]}},
  });
}

for(const [engine,binary] of Object.entries(engines)){
  test(engine+' portable compilation retains mixed header and JSON selectors',async()=>{
    const yaml=source('https://example.test',2);
    const portable=await compilePortableApi(yaml,engine);
    const native=compileNativeApi(yaml,engine);
    assert.deepEqual(portable.plan,native.plan);
    assert.deepEqual(native.plan.steps[0].extract,{order:{header:'x-order-id'}});
    assert.deepEqual(native.plan.steps[1].extract,{confirmation:{header:'x-order-id'},sku:['items',0,'sku']});
    assert.equal(portable.summary.requests,6);
    assert.equal(portable.summary.runtimeCalls,0);
    if(engine==='k6'){
      assert.match(portable.files['main.js'],/x-order-id/i);
      assert.match(portable.files['main.js'],/"items",\s*0,\s*"sku"/);
    }else{
      const scenario=parse(portable.files['load.yaml']).scenarios.shop;
      const [open,details]=scenario.steps;
      assert.equal(open.request.extract.order.header.toLowerCase(),'x-order-id');
      assert.equal(details.request.extract.confirmation.header.toLowerCase(),'x-order-id');
      assert.equal(details.request.extract.sku,'$.items[0].sku');
      assert.deepEqual(regenerate[engine](scenario,'shop',1,2),native.files);
    }
  });

  test(engine+' CLI rotates response headers and blocks dependents on missing or duplicate values',{
    skip:!binary || process.platform==='win32',timeout:150000,
  },async t=>{
    const cwd=await mkdtemp(join(tmpdir(),'api-header-correlation-'));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    let visit=0,invalid=false;
    const hits=[];
    const order=n=>'private-order-'+n;
    const confirmation=n=>'private-confirm-'+n;
    const sku=n=>'private-sku-'+n+' ?&';
    const server=createServer((req,res)=>{
      const url=new URL(req.url,'http://127.0.0.1');
      if(url.pathname==='/open')visit++;
      const open=url.pathname==='/open';
      hits.push([visit,url.pathname,[...url.searchParams]]);
      if(url.pathname==='/confirm')return res.end('done');
      const value=open?order(visit):confirmation(visit);
      // The first and last visits must work. Between them both producer
      // shapes return a missing header, then two physical header lines.
      const bad=invalid && (open ? visit===2 || visit===3 : visit===4 || visit===5);
      if(!bad)res.setHeader('x-ORDER-id',value);
      else if(visit%2)res.setHeader('x-ORDER-id',[value,'private-duplicate']);
      res.setHeader('content-type',open?'text/plain':'application/json');
      res.end(open?'plain text, no JSON':JSON.stringify({items:[{sku:sku(visit)}]}));
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const base='http://127.0.0.1:'+server.address().port;
    for(const failing of [false,true]){
      visit=0;
      invalid=failing;
      hits.length=0;
      const iterations=failing?6:2;
      await writeFile(join(cwd,'api.yaml'),source(base,iterations));
      const result=await promisify(execFile)(process.execPath,[
        cli,'run','api.yaml','--executor',engine,'--allow-generated','--json',
      ],{cwd,timeout:65000,signal:t.signal,env:{
        ...process.env,HOME:cwd,TMPDIR:cwd,...(engine==='k6'&&{MINIPERF_K6_PATH:resolve(k6)}),
      }}).then(out=>({...out,code:0}),err=>err);
      assert.doesNotMatch(result.stdout+result.stderr,/private-(?:order|confirm|sku|duplicate)/);
      const expected=[];
      for(let n=1;n<=iterations;n++){
        expected.push([n,'/open',[]]);
        if(failing && [2,3].includes(n))continue;
        expected.push([n,'/details',[['ref',order(n)]]]);
        if(failing && [4,5].includes(n))continue;
        expected.push([n,'/confirm',[['ref',confirmation(n)],['sku',sku(n)]]]);
      }
      assert.deepEqual(hits,expected,result.stderr);
      assert.equal(result.code,failing?3:0,result.stderr);
      const report=JSON.parse(result.stdout);
      assert.equal(report.ok,!failing);
      assert.deepEqual(report.observed,{requests:expected.length,failed:failing?4:0});
    }
  });
}
