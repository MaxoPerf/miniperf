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

function source(base,iterations,status=302) {
  return stringify({
    version:1,
    execution:[{executor:'http',scenario:'shop',concurrency:1,iterations}],
    scenarios:{shop:{steps:[
      {id:'open',request:{url:base+'/open',status,extract:{order:{location:'orderId'}}}},
      {id:'lookup',request:{url:base+'/lookup',status:200,query:{ref:'${order}'}}},
    ]}},
  });
}

async function loopback(t,handler){
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}

for(const [engine,binary] of Object.entries(engines)){
  test(engine+' portable compilation retains the exact case of the Location query field',async()=>{
    for(const status of [301,302,303,307,308]){
      const yaml=source('https://example.test',2,status);
      const portable=await compilePortableApi(yaml,engine);
      const native=compileNativeApi(yaml,engine);
      assert.deepEqual(portable.plan,native.plan);
      assert.deepEqual(native.plan.steps[0].extract,{order:{location:'orderId'}});
      assert.equal(native.plan.steps[0].status,status);
      assert.deepEqual(native.plan.steps[1].query,{ref:'order'});
      assert.equal(portable.summary.requests,4);
      assert.equal(portable.summary.runtimeCalls,0);
      if(engine==='k6'){
        assert.match(portable.files['main.js'],/"location":\s*"orderId"/);
        assert.match(portable.files['main.js'],/redirects:\s*0/);
      }else{
        const scenario=parse(portable.files['load.yaml']).scenarios.shop;
        assert.deepEqual(scenario.steps[0].request.extract,{order:{location:'orderId'}});
        assert.deepEqual(regenerate[engine](scenario,'shop',1,2),native.files);
      }
    }
    for(const status of [200,300,304]){
      const yaml=source('https://example.test',1,status);
      assert.throws(()=>compileNativeApi(yaml,engine));
      await assert.rejects(compilePortableApi(yaml,engine));
    }
  });

  test(engine+' CLI decodes Location once, never navigates and recovers after invalid redirects',{
    skip:!binary || process.platform==='win32',timeout:90000,
  },async t=>{
    const cwd=await mkdtemp(join(tmpdir(),'api-location-correlation-'));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    const hits=[];
    let visit=0;
    // Keep even a mistakenly followed redirect on loopback.
    const other=await loopback(t,(req,res)=>{
      hits.push([visit,'other-origin',req.url]);
      res.writeHead(400).end();
    });
    const base=await loopback(t,(req,res)=>{
      const url=new URL(req.url,'http://127.0.0.1');
      if(url.pathname==='/open')visit++;
      hits.push([visit,url.pathname,[...url.searchParams]]);
      if(url.pathname!=='/open')return res.end('done');
      const location=cases[visit-1]?.[0];
      if(location!==undefined)res.setHeader('lOcAtIoN',location);
      res.writeHead(302).end('plain text');
    });
    // Omitted expected value marks an invalid response. A good first visit
    // exposes stale reuse and the final good visit proves recovery.
    const cases=[
      ['/done?orderId=A%2B%26%3D+%25','A+&= %'],
      [undefined],
      [['/done?orderId=private-first','/done?orderId=private-second']],
      [base.slice('http:'.length)+'/done?orderId=private-network'],
      [other+'/done?orderId=private-cross'],
      ['/done?orderId=private-a&ORDERID=private-b'],
      ['/done?OrderId=private-wrong-case'],
      ['/done?orderId=%GG'],
      ['/done?orderId=%FF'],
      ['/done?orderId=private-valid&other=%GG'],
      ['/done?orderId='],
      ['/done?orderId=private-fragment#hash'],
      ['/done?orderId=private-one,private-two'],
      ['done?other=x&orderId=private-relative','private-relative'],
      ['?orderId=a=b','a=b'],
      [base+'/done?orderId=private-final%252B','private-final%2B'],
    ];
    await writeFile(join(cwd,'api.yaml'),source(base,cases.length));
    const result=await promisify(execFile)(process.execPath,[
      cli,'run','api.yaml','--executor',engine,'--allow-generated','--json',
    ],{cwd,timeout:75000,signal:t.signal,env:{
      ...process.env,HOME:cwd,TMPDIR:cwd,...(engine==='k6'&&{MINIPERF_K6_PATH:resolve(k6)}),
    }}).then(out=>({...out,code:0}),err=>err);
    assert.doesNotMatch(result.stdout+result.stderr,/private-|\/done\?|%GG|%FF/);
    const expected=[];
    let failed=0;
    for(const [index,[,value]] of cases.entries()){
      expected.push([index+1,'/open',[]]);
      if(value===undefined)failed++;
      else expected.push([index+1,'/lookup',[['ref',value]]]);
    }
    assert.deepEqual(hits,expected,result.stderr);
    assert.equal(result.code,3,result.stderr);
    const report=JSON.parse(result.stdout);
    assert.equal(report.ok,false);
    assert.equal(report.summary.requests,2*cases.length);
    assert.deepEqual(report.observed,{requests:expected.length,failed});
  });
}
