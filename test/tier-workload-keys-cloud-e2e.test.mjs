// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const cli=resolve('dist/cli.js'),token='mpak_cloud_keys_secret';
const run='run-0000000001',saved='tst-0000000001';

/** The part of the MaxoPerf API that one saved test, one run and one uploaded report need. */
async function platform(t){
  const calls=[],tests=[{id:saved,name:'Saved',projectId:'prj-0000000001',type:'single'}];
  const stale={fileId:'file-stale',filename:'stale.csv',fileRole:'test_asset',uploadState:'ready',sha256Hex:createHash('sha256').update('x').digest('hex')};
  const server=createServer(async(req,res)=>{
    let text='';
    for await(const chunk of req)text+=chunk;
    const path=new URL(req.url,'http://local').pathname,key=req.method+' '+path;
    if(path.startsWith('/put/'))return res.end();
    const body=text?JSON.parse(text):undefined;
    calls.push({key,body});
    const replies={
      'GET /v1/accounts':{accounts:[{id:'acn-0000000001',name:'Acme'}]},
      'GET /v1/workspaces':{workspaces:[{id:'ws-0000000001',name:'Main'}]},
      'GET /v1/projects':{projects:[{id:'prj-0000000001',name:'Shop',workspaceId:'ws-0000000001'}]},
      'GET /v1/execution-locations':{managed:{providers:[{id:'aws',regions:[{id:'us-east-1'},{id:'eu-west-1'}]}]},byoc:{privateDatacenters:[]}},
      'GET /v1/tests':{tests},['GET /v1/tests/'+saved]:tests[0],['PATCH /v1/tests/'+saved]:{},'POST /v1/tests':{testId:'tst-0000000002'},
      'GET /v1/tests/tst-0000000002':{id:'tst-0000000002',name:'New'},
      'POST /v1/runs':{runId:run},['GET /v1/runs/'+run]:{runId:run,status:'passed'},
      ['POST /v1/runs/'+run+'/share']:{url:'https://app.example/share/run/abc'},
      ['GET /v1/runs/'+run+'/executive-summary']:{run:{durationMs:2000},criteria:{verdict:'passed'},requestStats:[{label:'COMBINED',samples:4,errorCount:0,avgResponseMs:120,p90Ms:200,p95Ms:250}]},
      ['GET /v1/runs/'+run+'/dashboard/overview']:{latencyBars:[]},['GET /v1/runs/'+run+'/dashboard/errors']:{items:[]},
    };
    let reply=replies[key];
    if(path.endsWith('/files'))reply={files:path.includes(saved)?[stale]:[]};
    if(path.endsWith('/initiate-upload'))reply={fileId:'file-'+calls.length,uploadUrl:origin+'/put/'+body.filename};
    if(path.endsWith('/complete-upload')||req.method==='DELETE')reply={};
    if(req.method==='PUT'&&path.endsWith('/reports'))reply={revision:'0'.repeat(64),digest:body.payload.contentSha256,sequence:1};
    if(path.endsWith('/share'))reply={url:'https://app.example/share/abc'};
    res.statusCode=req.headers.authorization!=='Bearer '+token?401:reply?200:404;
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify(reply??{}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  return {origin,calls};
}
/** Runs one configuration against its own API, so that every row reads only its own calls. */
async function start(t,config,...args){
  const api=await platform(t),cwd=await mkdtemp(join(tmpdir(),'workload-cloud-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await writeFile(join(cwd,'load.js'),'export default function () {}\n');
  await writeFile(join(cwd,'input.jtl'),'timeStamp,elapsed,label,responseCode,success\n1000,25,checkout,200,true\n');
  await writeFile(join(cwd,'run.yml'),JSON.stringify(config));
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('MAXOPERF_')));
  const result=await new Promise(done=>execFile(process.execPath,[cli,'run.yml',...args],
    {cwd,env:{...env,HOME:cwd,MAXOPERF_API_URL:api.origin,MAXOPERF_API_KEY:token},timeout:40000},(error,stdout,stderr)=>done({code:error?.code??0,text:stdout+stderr})));
  const sent=key=>api.calls.filter(call=>call.key===key).map(call=>call.body);
  return {...result,sent,writes:api.calls.filter(call=>!call.key.startsWith('GET ')).map(call=>call.key)};
}
const cloud=(settings={},top={})=>({provisioning:'cloud',execution:[{executor:'k6',concurrency:4,'hold-for':'1m',scenario:{script:'load.js'},...top.execution}],
  modules:{cloud:{project:'Shop',test:'Saved','check-interval':'1ms',...settings}},...top.config});
const launched='POST /v1/runs',patched='PATCH /v1/tests/'+saved;

// feature: workloadKeys/cloud workloadKeys/default-location workloadKeys/locations-weighted workloadKeys/test-id workloadKeys/launch-existing-test workloadKeys/delete-test-files
// feature: workloadKeys/public-report workloadKeys/data-address workloadKeys/test-type workloadKeys/prepare-only workloadKeys/dump-locations
test('cloud settings decide which test runs, where and with which files',{timeout:60000},async t=>{
  const locations={'us-east-1':3,'eu-west-1':1};
  const rows=body=>body.locationPlan.rows.map(({region,runnerCount,weight})=>[region,runnerCount,weight]);
  const deleted='DELETE /v1/tests/'+saved+'/files/file-stale';
  await Promise.all([
    ['the test it names',cloud(),({sent,writes,text})=>{
      assert.deepEqual(rows(sent(patched)[0]),[['us-east-1',1,1]]);
      assert.deepEqual(sent(launched),[{testId:saved}]);
      assert.ok(writes.includes(deleted));
      assert.doesNotMatch(text,/share/);
    }],
    ['default-location',cloud({'default-location':'eu-west-1'}),({sent})=>assert.deepEqual(rows(sent(patched)[0]),[['eu-west-1',1,1]])],
    ['weighted locations',cloud({},{execution:{locations}}),({sent})=>assert.deepEqual(rows(sent(patched)[0]),[['us-east-1',1,3],['eu-west-1',1,1]])],
    ['locations-weighted: false',cloud({},{execution:{locations},config:{'locations-weighted':false}}),({sent})=>{
      assert.deepEqual(rows(sent(patched)[0]),[['us-east-1',3,3],['eu-west-1',1,1]]);
      assert.equal(sent(patched)[0].loadProfile.agentCount,4);
    }],
    ['test-id',cloud({test:'Another name','test-id':saved}),({sent})=>{assert.deepEqual(sent(launched),[{testId:saved}]);assert.equal(sent('POST /v1/tests').length,0);}],
    ['launch-existing-test',cloud({'launch-existing-test':true}),({writes})=>assert.deepEqual(writes,[launched])],
    ['delete-test-files: false',cloud({'delete-test-files':false}),({writes})=>{assert.ok(!writes.includes(deleted));assert.ok(writes.includes(launched));}],
    ['public-report',cloud({'public-report':true}),({text,sent})=>{assert.match(text,/Public report \(1 month\): https:\/\/app\.example\/share/);assert.deepEqual(sent('POST /v1/runs/'+run+'/share'),[{expiry:'1month'}]);}],
    ['data-address and test-type',cloud({'data-address':'http://127.0.0.1:1','test-type':'http'}),({text,sent})=>{
      assert.match(text,/data-address has no effect/);assert.match(text,/test-type has no effect/);assert.equal(sent(launched).length,1);
    }],
    ['prepare-only',cloud({'prepare-only':true}),({text,writes})=>{assert.match(text,/Cloud preflight: .*project prj-0000000001, test tst-0000000001/);assert.deepEqual(writes,[]);}],
    ['dump-locations',cloud({'dump-locations':true}),({text,writes})=>{assert.match(text,/aws:us-east-1[\s\S]*aws:eu-west-1/);assert.deepEqual(writes,[]);}],
  ].map(async([name,config,check])=>{
    const result=await start(t,config);
    assert.equal(result.code,0,name+': '+result.text);
    try{check(result);}catch(error){error.message=name+': '+error.message;throw error;}
  }));
});

// feature: workloadKeys/cloud-mode workloadKeys/dedicated-ips workloadKeys/send-report-email workloadKeys/session-id workloadKeys/master-id workloadKeys/calibration-id workloadKeys/calibration-step-id
test('cloud settings that would change the remote run stop it before any write',{timeout:60000},async t=>{
  await Promise.all([['cloud-mode','other'],['dedicated-ips',true],['send-report-email',true],['session-id','r-1'],['master-id','1'],['calibration-id','1'],['calibration-step-id','1']].map(async([key,value])=>{
    const result=await start(t,cloud({[key]:value}));
    assert.equal(result.code,1,key+': '+result.text);
    assert.ok(result.text.includes(`Setting ${key} is not supported with MaxoPerf. Remove it to continue.`),result.text);
    assert.deepEqual(result.writes,[],key);
  }));
});

// feature: workloadKeys/maxoperf workloadKeys/send-data workloadKeys/upload-artifacts
test('the maxoperf reporter uploads the results of a local run',{timeout:60000},async t=>{
  const local=settings=>({execution:[{executor:'external-results-loader','data-file':'input.jtl',scenario:{}}],reporting:['maxoperf'],modules:{maxoperf:{project:'Shop','report-name':'nightly',...settings}}});
  const upload='PUT /v1/projects/prj-0000000001/miniperf/nightly-results/reports';
  const [plain,artifacts,off,unknown]=await Promise.all([start(t,local()),start(t,local({'upload-artifacts':true})),start(t,local({'send-data':false})),start(t,{...local(),reporting:[{module:'maxoperf','master-id':'1'}]})]);
  assert.equal(plain.code,0,plain.text);
  assert.equal(plain.sent(upload).length,1,plain.text);
  assert.ok(plain.sent(upload)[0].payload.buckets.length>0);
  assert.doesNotMatch(plain.text,/upload-artifacts/);
  assert.equal(artifacts.code,0,artifacts.text);
  assert.match(artifacts.text,/upload-artifacts is not supported; only results are uploaded/);
  assert.equal(artifacts.sent(upload).length,1);
  assert.equal(off.code,0,off.text);
  assert.deepEqual(off.writes,[]);
  assert.equal(unknown.code,1,unknown.text);
  assert.match(unknown.text,/Setting master-id is not supported/);
  assert.deepEqual(unknown.writes,[]);
});

// feature: workloadKeys/report-name workloadKeys/generate-failed-transactions workloadKeys/upload-evidence
test('the report settings work in camelCase and an unknown maxoperf key stops the run before any request',{timeout:60000},async t=>{
  const local=settings=>({execution:[{executor:'external-results-loader','data-file':'input.jtl',scenario:{}}],reporting:['maxoperf'],modules:{maxoperf:{project:'Shop',...settings}}});
  const upload='PUT /v1/projects/prj-0000000001/miniperf/nightly-results/reports';
  const [kebab,camel,unknown]=await Promise.all([start(t,local({'report-name':'nightly','generate-failed-transactions':true})),
    start(t,local({reportName:'nightly',generateFailedTransactions:true})),start(t,local({reportnme:'nightly'}))]);
  assert.equal(kebab.code,0,kebab.text);
  assert.equal(camel.code,0,camel.text);
  assert.equal(camel.sent(upload).length,1,camel.text);
  assert.equal(camel.sent(upload).length,kebab.sent(upload).length);
  assert.equal(unknown.code,1,unknown.text);
  assert.ok(unknown.text.includes('Setting reportnme is not supported with MaxoPerf. Remove it to continue.'),unknown.text);
  assert.deepEqual(unknown.writes,[]);
});

test('a cloud k6 scenario without a script says so and uploads nothing',{timeout:60000},async t=>{
  const result=await start(t,cloud({},{execution:{scenario:{requests:['http://shop.test/cart']}}}));
  assert.equal(result.code,1,result.text);
  assert.ok(result.text.includes('A k6 scenario in the cloud needs a script file. Add script: file.js to the scenario. A requests list runs locally only.'),result.text);
  assert.deepEqual(result.writes,[]);
});
