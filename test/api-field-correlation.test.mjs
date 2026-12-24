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
      {id:'open',request:{url:base+'/open',status:200,
        extract:{order:{form:'orderId'},serial:{header:'X-Order-Id'}}}},
      {id:'read',request:{url:base+'/read',status:200,
        query:{ref:'${order}',serial:'${serial}'},extract:{receipt:{text:'receiptId'}}}},
      {id:'finish',request:{url:base+'/finish',status:200,query:{ref:'${receipt}'}}},
    ]}},
  });
}

const form='Application/X-Www-Form-Urlencoded ; charset=UTF-8';
const text='Text/Plain; charset=UTF-8';
const cases=[
  {order:'A+&= %',receipt:'A+&= %'},
  // Each invalid response has a valid counterpart at the other step.
  // A malformed unrelated pair must invalidate the entire extraction.
  {badForm:'orderId=private-valid&sku=%GG'},
  {badForm:'orderId=private-valid&sku=%FF'},
  {badForm:'orderId=private-valid&sku=%0A'},
  {badForm:'orderId=private-valid&sku=red blue'},
  {badForm:'orderId=private-valid&sku=red&SKU=blue'},
  {badForm:'OrderId=private-wrong-case'},
  {badForm:'orderId=private-valid&'},
  {badForm:'orderId=private-valid',type:'text/plain'},
  {badForm:'orderId=private-valid',type:null},
  {badForm:'orderId=private-valid',type:[form,form]},
  {badForm:'orderId=private-valid',type:form+', text/plain'},
  {badText:'receiptId=private-valid\nsku'},
  {badText:'receiptId=private-valid\nsku='},
  {badText:'receiptId=private-valid\nsku=red\nSKU=blue'},
  {badText:'receiptId=private-valid\n\n'},
  {badText:'receiptId=private-valid\rsku=red'},
  {badText:'receiptId=private-valid\nsku=\tred'},
  {badText:'ReceiptId=private-wrong-case'},
  {badText:'receiptId=private-valid',type:'application/x-www-form-urlencoded'},
  {badText:'receiptId=private-valid',type:null},
  {badText:'receiptId=private-valid',type:[text,text]},
  {badText:'receiptId=private-valid',type:text+', application/json'},
  {order:'private-final%2B=x',receipt:' private-final+%2B&=x '},
];

for(const [engine,binary] of Object.entries(engines)){
  test(engine+' portable compilation preserves form and text field spelling alongside headers',async()=>{
    const yaml=source('https://example.test',2);
    const portable=await compilePortableApi(yaml,engine);
    const native=compileNativeApi(yaml,engine);
    assert.deepEqual(portable.plan,native.plan);
    const [open,read]=native.plan.steps;
    assert.deepEqual(open.extract,{order:{form:'orderId'},serial:{header:'x-order-id'}});
    assert.deepEqual(read.extract,{receipt:{text:'receiptId'}});
    assert.equal(portable.summary.requests,6);
    assert.equal(portable.summary.runtimeCalls,0);
    if(engine==='k6'){
      assert.match(portable.files['main.js'],/"form":\s*"orderId"/);
      assert.match(portable.files['main.js'],/"text":\s*"receiptId"/);
    }else{
      const scenario=parse(portable.files['load.yaml']).scenarios.shop;
      assert.deepEqual(scenario.steps[0].request.extract,open.extract);
      assert.deepEqual(scenario.steps[1].request.extract,read.extract);
      assert.deepEqual(regenerate[engine](scenario,'shop',1,2),native.files);
    }
    for(const selector of [{form:'apiKey'},{text:'order.id'},{form:'orderId',text:'orderId'}]){
      const project=parse(yaml);
      project.scenarios.shop.steps[0].request.extract.order=selector;
      const invalid=stringify(project);
      assert.throws(()=>compileNativeApi(invalid,engine));
      await assert.rejects(compilePortableApi(invalid,engine));
    }
  });

  test(engine+' CLI decodes form fields once, preserves text and skips dependent requests on invalid responses',{
    skip:!binary || process.platform==='win32',timeout:90000,
  },async t=>{
    const cwd=await mkdtemp(join(tmpdir(),'api-field-correlation-'));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    const hits=[];
    let visit=0;
    const server=createServer((req,res)=>{
      const url=new URL(req.url,'http://127.0.0.1');
      const open=url.pathname==='/open';
      if(open)visit++;
      hits.push([visit,url.pathname,[...url.searchParams]]);
      const row=cases[visit-1];
      if(!row || (!open && url.pathname!=='/read'))return res.end('done');
      const bad=open?row.badForm:row.badText;
      const type=bad!==undefined && row.type!==undefined ? row.type : open ? form : text;
      if(type!==null)res.setHeader('cOnTeNt-TyPe',type);
      if(open){
        res.setHeader('X-Order-Id','private-serial-'+visit);
        return res.end(bad ?? (visit===1 ? 'orderId=A%2B%26%3D+%25&sku=red'
          : visit===cases.length ? 'sku=red&orderId=private-final%252B=x' : 'orderId=private-order-'+visit));
      }
      res.end(bad ?? (visit===1 ? 'receiptId=A+&= %\r\nsku=red\n' : 'sku=red\nreceiptId= private-final+%2B&=x '));
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    await writeFile(join(cwd,'api.yaml'),source('http://127.0.0.1:'+server.address().port,cases.length));
    const result=await promisify(execFile)(process.execPath,[
      cli,'run','api.yaml','--executor',engine,'--allow-generated','--json',
    ],{cwd,timeout:75000,signal:t.signal,env:{
      ...process.env,HOME:cwd,TMPDIR:cwd,...(engine==='k6'&&{MINIPERF_K6_PATH:resolve(k6)}),
    }}).then(out=>({...out,code:0}),err=>err);
    assert.doesNotMatch(result.stdout+result.stderr,/private-|%GG|%FF/);
    const expected=[];
    let failed=0;
    for(const [index,row] of cases.entries()){
      const n=index+1;
      expected.push([n,'/open',[]]);
      if(row.badForm!==undefined){failed++;continue;}
      expected.push([n,'/read',[['ref',row.order ?? 'private-order-'+n],['serial','private-serial-'+n]]]);
      if(row.badText!==undefined){failed++;continue;}
      expected.push([n,'/finish',[['ref',row.receipt]]]);
    }
    assert.deepEqual(hits,expected,result.stderr);
    assert.equal(result.code,3,result.stderr);
    const report=JSON.parse(result.stdout);
    assert.equal(report.ok,false);
    assert.equal(report.summary.requests,3*cases.length);
    assert.deepEqual(report.observed,{requests:expected.length,failed});
  });
}
