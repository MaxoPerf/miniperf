// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { newmanOptions } from '../dist/executors/functional/newman-options.js';
import { newmanExchange } from '../dist/executors/functional/newman-evidence.js';
import { readNewmanCase } from '../dist/executors/functional/readers.js';

const exec=promisify(execFile), cli=resolve('dist/cli.js');
test('native reporter receipts require a matching execution and bounded byte values', () => {
  const identity={scenarioId:'row',executor:'newman'};
  const row={cursor:{httpRequestId:'abc'},miniperfRequest:{id:'abc',hops:1,method:'POST',url:'http://localhost/one',timestamp:25},
    request:{header:[{key:'Content-Length',value:'3'}],body:{mode:'raw',raw:'six bytes'}},
    response:{status:'Unavailable',code:503,responseTime:5,stream:{type:'Buffer',data:[-1,300]},responseSize:2}};
  const sample=readNewmanCase(row,0), captured=newmanExchange(row,sample,identity);
  assert.equal(sample.status,'passed');
  assert.equal(sample.timestampMs,25);
  assert.equal(captured.request.body_availability,'unavailable');
  assert.equal(captured.response.body_availability,'unavailable');
  const large = Buffer.alloc(300000,97);
  const bytes = newmanExchange({...row,response:{...row.response,stream:large.toJSON(),responseSize:large.length}},sample,identity).response;
  assert.equal(bytes.original_bytes,large.length);
  assert.equal(bytes.body.length,262144);
  assert.deepEqual(bytes.body,large.subarray(0,262144));
  assert.equal(newmanExchange({...row,miniperfRequest:{...row.miniperfRequest,id:'different'}},sample,identity),undefined);
  assert.equal(newmanExchange({...row,response:undefined,requestError:{message:'unreachable'}},sample,identity),undefined);
  assert.equal(readNewmanCase({...row,response:undefined,requestError:{message:'unreachable'}},0).status,'broken');
});

test('native Newman CLI and inspect preserve exchange bytes, scenario, final hop and assertion verdicts', {
  skip:!process.env.MINIPERF_TEST_NEWMAN && 'Set MINIPERF_TEST_NEWMAN to the installed Newman executable',
}, async t => {
  const dir=await mkdtemp(join(tmpdir(),'newman-evidence-'));
  const traffic=[], bytes=Buffer.from([0,255,1,16]);
  const server=createServer(async (req,res)=>{
    const parts=[];
    for await (const part of req) parts.push(part);
    const path=new URL(req.url,'http://localhost').pathname;
    traffic.push({path,method:req.method,body:Buffer.concat(parts),time:Date.now(),headers:req.headers});
    if (path==='/start') return res.writeHead(303,{location:'/final'}).end();
    if (path==='/wire-error') return req.socket.destroy();
    if (path==='/assert' || path==='/pass') return res.writeHead(200,{'content-type':'application/json'}).end('{"phase":"pending","password":"server-private-value"}');
    if (path==='/empty') return res.writeHead(503,{'content-length':0}).end();
    if (path==='/binary') return res.writeHead(503,{'content-type':'application/octet-stream'}).end(bytes);
    res.writeHead(503,{'content-type':'application/json','set-cookie':'sid=server-cookie','X-Result':'observed'}).end('{"retry":"later","token":"server-private-value"}');
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const item=(name,path,expected,body,header=[])=>({name,request:{method:body?'POST':'GET',url:origin+path,header,...(body && {body})},
    ...(expected !== undefined && {event:[{listen:'test',script:{type:'text/javascript',exec:[
      expected==='ready' ? "pm.test('ready', () => pm.expect(pm.response.json().phase).to.equal('ready'))" :
      `pm.test('status', () => pm.response.to.have.status(${expected}))`]}}]})});
  const collection=items=>({info:{name:'loopback',schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},
    variable:[{key:'marker',value:'resolved-on-wire'}],item:items});
  const raw={mode:'raw',raw:'{"value":"{{marker}}","password":"client-private-value"}'};
  const headers=[{key:'Authorization',value:'Bearer request-private-value'},{key:'Content-Type',value:'application/json'},
    {key:'X-Unsent',value:'disabled',disabled:true}];
  try {
    await writeFile(join(dir,'expected.json'),JSON.stringify(collection([item('shared','/expected',503)])));
    await writeFile(join(dir,'checked.json'),JSON.stringify(collection([
      item('shared','/raw?token=url-private-value&n=1&n=2',200,raw,headers),
      item('content','/assert','ready'),item('empty','/empty',200,{mode:'raw',raw:''}),
      item('binary','/binary',200,{mode:'urlencoded',urlencoded:[{key:'value',value:'one two'}]}),
      item('redirect','/start',200,raw,headers),item('success','/pass',200),item('disconnected','/wire-error'),
    ])));
    const receipts=[];
    const qualifyCapture=async(capture,signal)=>{
      const artifacts=join(dir,capture?'on':'off'), config=join(dir,'run.json');
      await writeFile(config,JSON.stringify({settings:{'artifacts-dir':artifacts,captureErrorBodies:capture,'check-interval':'50ms'},
        // Queue the accepted 503 behind the failing collection on one run and admit both concurrently on the other.
        modules:{local:{capacity:capture ? 1 : 2},newman:{command:process.env.MINIPERF_TEST_NEWMAN}},
        execution:[{executor:'newman',scenario:'checked','scenario-id':'checked-id'},{executor:'newman',scenario:'expected','scenario-id':'expected-id'}],
        scenarios:{expected:{script:join(dir,'expected.json')},checked:{script:join(dir,'checked.json')}}}));
      const start=traffic.length;
      await exec(process.execPath,[cli,'--no-system-configs','--quiet',config],{cwd:dir,signal});
      const files=await readdir(artifacts);
      const evidenceFile=files.find(f=>f.startsWith('maxoperf-error-bodies.') && f.endsWith('.json'));
      const evidence=evidenceFile ? JSON.parse(await readFile(join(artifacts,evidenceFile),'utf8')) : [];
      const inspect=async filter=>JSON.parse((await exec(process.execPath,[cli,'inspect',artifacts,'--filter='+filter,'--show-evidence'],{signal})).stdout);
      const all=await inspect('all'), asserts=await inspect('failed_assertion'), passed=await inspect('passed');
      assert.equal(all.summary.count,8);
      assert.deepEqual(traffic.slice(start).map(request=>request.path).sort(),
        ['/expected','/raw','/assert','/empty','/binary','/start','/final','/pass','/wire-error'].sort());
      assert.equal(all.summary.outcomes.failed_error_code,0);
      assert.equal(all.summary.knownFailures,6);
      assert.equal(passed.summary.count,2);
      assert.deepEqual(passed.evidence,[]);
      if (!capture) {
        assert.deepEqual(evidence,[]);
        assert.deepEqual(all.evidence,[]);
        receipts.push({capture,exit:0,requestCount:all.summary.count,retainedRoles:evidence.length});
        return;
      }
      assert.equal(evidence.length,18);
      assert.equal(asserts.evidence.length,15);
      assert.ok(asserts.evidence.every(r=>r.scenario_id==='checked-id' && r.scenario_ref==='checked' && r.executor==='newman' &&
        r.capture_source==='newman-json' && r.evidence_match==='error_group'));
      const rows=asserts.evidence.filter(r=>r.role==='first');
      const byLabel=Object.fromEntries(rows.map(r=>[r.sample_label,r]));
      const shared=byLabel.shared, content=byLabel.content;
      for (const item of rows) {
        const path=new URL(item.request.url).pathname;
        const observed=traffic.find(w=>w.path===path);
        assert.ok(observed && item.timestamp>=observed.time);
        assert.ok(item.duration_ms>=0);
        assert.equal(item.request.method,observed.method);
      }
      assert.equal(shared.response.status,503);
      assert.equal(shared.request.headers.authorization,'[REDACTED]');
      assert.equal(shared.request.headers['x-unsent'],undefined);
      assert.equal(shared.response.headers['set-cookie'],'[REDACTED]');
      assert.match(shared.request.url,/n=1&n=2$/);
      assert.equal(shared.request.body_bytes,traffic.find(w=>w.path==='/raw').body.length);
      assert.deepEqual(JSON.parse(shared.request.body_text),{value:'resolved-on-wire',password:'[REDACTED]'});
      assert.deepEqual(JSON.parse(shared.response.body_text),{retry:'later',token:'[REDACTED]'});
      assert.equal(content.response_code,'200'); assert.equal(content.response.status,200);
      assert.match(content.response_message,/pending|ready/);
      assert.deepEqual(JSON.parse(content.response.body_text),{phase:'pending',password:'[REDACTED]'});
      assert.equal(byLabel.empty.request.body_availability,'known_empty');
      assert.equal(byLabel.empty.response.body_availability,'known_empty');
      assert.equal(byLabel.binary.request.body_availability,'unavailable');
      assert.equal(byLabel.binary.response.body_encoding,'base64');
      assert.deepEqual(Buffer.from(byLabel.binary.response.body_text,'base64'),bytes);
      assert.equal(byLabel.redirect.request.url,origin+'/final');
      assert.equal(byLabel.redirect.request.method,'GET');
      assert.equal(byLabel.redirect.request.body_text,null);
      assert.ok(!evidence.some(r=>['success','disconnected'].includes(r.sample_label)));
      const expected=evidence.filter(r=>r.scenario_id==='expected-id');
      assert.equal(expected.length,3);
      assert.ok(expected.every(r=>r.sample_label==='shared' && r.scenario_ref==='expected' && r.response.status===503));
      for (const secret of ['client-private-value','server-private-value','request-private-value','url-private-value','server-cookie']) assert.ok(!JSON.stringify(evidence).includes(secret));
      receipts.push({capture,exit:0,requestCount:all.summary.count,passed:passed.summary.count,knownFailures:all.summary.knownFailures,
        retainedRoles:evidence.length,inspectedAssertionRoles:asserts.evidence.length,inspectedPassedRoles:passed.evidence.length,
        exchanges:rows.map(r=>({label:r.sample_label,path:new URL(r.request.url).pathname,status:r.response.status,method:r.request.method,
          requestAvailability:r.request.body_availability,responseAvailability:r.response.body_availability,responseBytes:r.response.body_bytes,encoding:r.response.body_encoding}))});
    };
    for (const capture of [true,false]) {
      await t.test(`failed exchange capture ${capture ? 'enabled' : 'disabled'}`,{timeout:45000},
        ({signal})=>qualifyCapture(capture,signal));
    }
    await t.test('failure criterion and unreadable collection exits',{timeout:45000}, async ({signal})=>{
      const config=join(dir,'oracle.json'), artifacts=join(dir,'oracle');
      const oracle={settings:{'artifacts-dir':artifacts},modules:{local:{capacity:1},newman:{command:process.env.MINIPERF_TEST_NEWMAN}},
        execution:[{executor:'newman',scenario:'one'}],scenarios:{one:{script:join(dir,'one.json')}}};
      const runOracle=()=>exec(process.execPath,[cli,'--no-system-configs','--quiet',config],{cwd:dir,signal});
      await writeFile(join(dir,'one.json'),JSON.stringify(collection([item('status','/pass',201)])));
      await writeFile(config,JSON.stringify(oracle));
      await runOracle();
      const standalone=JSON.parse((await exec(process.execPath,[cli,'inspect',artifacts,'--filter=failed_assertion'],{signal})).stdout);
      assert.equal(standalone.summary.count,1);
      await writeFile(config,JSON.stringify({...oracle,reporting:[{module:'passfail',criteria:['fail>0']}]}));
      await assert.rejects(runOracle(),error=>error.code===3);
      const beforeInvalid=traffic.length;
      await writeFile(config,JSON.stringify({...oracle,execution:[{executor:'newman',scenario:'invalid'},...oracle.execution],
        scenarios:{...oracle.scenarios,invalid:{script:join(dir,'missing.json')}}}));
      await assert.rejects(runOracle(),error=>error.code===1);
      assert.equal(traffic.length,beforeInvalid,'an unreadable collection must cancel queued work');
    });
    if (process.env.MINIPERF_QUALIFICATION_RECEIPT) await writeFile(process.env.MINIPERF_QUALIFICATION_RECEIPT,JSON.stringify(receipts,null,2)+'\n');
  } finally { server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); await rm(dir,{recursive:true,force:true}); }
});

test('Newman stages literal scopes privately and converts pacing before launch',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'newman-options-'));
  try{
    const input={environment:{values:'first','item-id':'second',itemId:'third'},
      globals:[{key:'active',value:false,enabled:false}],timeout:'1.5s','think-time':'12ms'};
    const args=await newmanOptions(input,3,dir,dir);
    assert.deepEqual(args,['--iteration-count','3','--timeout-request','1500','--delay-request','12',
      '--environment',join(dir,'environment.json'),'--globals',join(dir,'globals.json')]);
    for(const name of ['environment','globals']){
      const path=join(dir,name+'.json');
      const {values}=JSON.parse(await readFile(path,'utf8'));
      if(name==='environment')assert.deepEqual(Object.fromEntries(values.map(v=>[v.key,v.value])),input.environment);
      else assert.deepEqual(values,input.globals);
      if(process.platform!=='win32')assert.equal((await stat(path)).mode&0o077,0);
    }
    for(const bad of [0,-1,1.5,'2'])await assert.rejects(newmanOptions({},bad,dir,dir),/iterations/);
    const duplicate=[{key:'a',value:'private-value'},{key:'a',value:'second'}];
    await assert.rejects(newmanOptions({environment:duplicate},1,dir,dir),error=>{
      assert.match(error.message,/environment/);
      assert.doesNotMatch(error.message,/private-value/);
      return true;
    });
    await assert.rejects(newmanOptions({globals:'missing.json'},1,dir,dir),/globals/);
    await assert.rejects(newmanOptions({environment:[{value:'x'}]},1,dir,dir),/environment/);
  } finally {await rm(dir,{recursive:true,force:true});}
});

// feature: executors/newman
test('Newman CLI applies environment and global exports, lists and maps to every iteration',{
  skip:!process.env.MINIPERF_TEST_NEWMAN && 'Set MINIPERF_TEST_NEWMAN',timeout:60000
},async({signal})=>{
  const dir=await mkdtemp(join(tmpdir(),'newman-cli-'));
  const traffic=[];
  let failSecond=false;
  const server=createServer((req,res)=>{
    traffic.push([req.url,req.headers['x-region']]);
    res.end(failSecond && traffic.length===2 ? 'wrong' : 'ok');
  });
  try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const vars={environment:{baseUrl:'http://127.0.0.1:'+server.address().port,orderId:'17'},
      globals:{'store-id':'west',storeId:'ok'}};
    await writeFile(join(dir,'orders.json'),JSON.stringify({
      info:{name:'orders',schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'},
      item:[{name:'read',request:{method:'GET',url:'{{baseUrl}}/orders/{{orderId}}',
        header:[{key:'X-Region',value:'{{store-id}}'}]},
        event:[{listen:'test',script:{type:'text/javascript',exec:[
          "pm.test('environment',()=>pm.expect(pm.environment.get('baseUrl')+'/orders/'+pm.environment.get('orderId')).to.equal(pm.request.url.toString()));",
          "pm.test('order',()=>pm.expect(pm.response.text()).to.equal(pm.globals.get('storeId')))"
        ]}}]}]
    }));
    const {stringify}=await import('yaml');
    for(const shape of ['file','list','map']){
      const scenario={script:'orders.json',timeout:'5s',[shape==='list'?'think-time':'thinkTime']:'5ms'};
      for(const [name,map] of Object.entries(vars)){
        const values=Object.entries(map).map(([key,value])=>({key,value,enabled:true}));
        if(shape==='file')await writeFile(join(dir,name+'.json'),JSON.stringify({values}));
        scenario[name]=shape==='file'?name+'.json':shape==='list'?values:map;
      }
      // Check the private scopes used by the native command independently of the CLI verdict.
      const stage=await mkdtemp(join(dir,'private-'));
      const args=await newmanOptions({environment:scenario.environment,globals:scenario.globals},2,dir,stage);
      for(const [name,map] of Object.entries(vars)){
        const path=join(stage,name+'.json');
        assert.equal(args[args.indexOf('--'+name)+1],path);
        const {values}=JSON.parse(await readFile(path,'utf8'));
        assert.deepEqual(values.map(({key,value,enabled})=>[key,value,enabled]),
          Object.entries(map).map(([key,value])=>[key,value,true]),shape);
        if(process.platform!=='win32')assert.equal((await stat(path)).mode&0o077,0);
      }
      failSecond=true;
      traffic.length=0;
      const native=join(stage,'report.json');
      await assert.rejects(exec(process.env.MINIPERF_TEST_NEWMAN,['run','orders.json',...args,
        '--reporters','json','--reporter-json-export',native],{cwd:dir,signal}),error=>error.code===1);
      const {run}=JSON.parse(await readFile(native,'utf8'));
      assert.equal(run.error,null);
      assert.equal(run.failures.length,1);
      assert.deepEqual(run.executions.map(row=>row.assertions.map(a=>[a.assertion,a.error?.name])),[
        [['environment',undefined],['order',undefined]],
        [['environment',undefined],['order','AssertionError']],
      ],shape);
      const expected=[['/orders/17','west'],['/orders/17','west']];
      assert.deepEqual(traffic,expected,shape);
      for(const failed of [false,true]){
        failSecond=failed;
        const config=join(dir,shape+'.yaml');
        const artifacts=join(dir,shape+(failed?'-failed':'-passed'));
        await writeFile(config,stringify({settings:{'artifacts-dir':artifacts,'check-interval':'50ms'},
          modules:{newman:{command:process.env.MINIPERF_TEST_NEWMAN}},
          execution:[{executor:'newman',scenario:'orders',iterations:2}],scenarios:{orders:scenario},
          reporting:[{module:'passfail',criteria:['fail>0']}]}));
        traffic.length=0;
        const launch=exec(process.execPath,[cli,'--no-system-configs','--quiet',config],{cwd:dir,signal});
        if(failed)await assert.rejects(launch,error=>error.code===3);
        else await launch;
        assert.deepEqual(traffic,expected,shape);
        const {summary}=JSON.parse((await exec(process.execPath,[cli,'inspect',artifacts],{signal})).stdout);
        assert.equal(summary.count,2);
        assert.equal(summary.outcomes.passed,failed?1:2);
        assert.equal(summary.outcomes.failed_assertion,failed?1:0);
      }
    }
  } finally {server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});}
});
