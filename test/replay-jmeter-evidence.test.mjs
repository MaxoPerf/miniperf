// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, readFile, readdir, rename, rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createReplayReader, replayExecutors} from '../dist/executors/replay.js';

const run=promisify(execFile), cli=process.env.MINIPERF_REPLAY_TEST_CLI ?? resolve('dist/cli.js');
const scenarioId='scn-0000000001', scenarioName='checkout';
const readXml=(body, flags='s="false"')=>`<httpSample t="12" ts="1764000000000" lb="checkout" rc="503" rm="Unavailable" ${flags}><method>POST</method><java.net.URL>http://localhost/owned</java.net.URL>${body}</httpSample>`;
const results=(...samples)=>'<?xml version="1.0"?><testResults version="1.2">'+samples.join('')+'</testResults>';
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'miniperf-jtl-replay-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;
}
const settings=(dir,data,extra={})=>({projectDir:dir,scenarioId,scenarioName,scenario:{},'data-file':data,captureErrorBodies:true,...extra});
const context=events=>({signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure(e){throw e;}});
test('retained XML distinguishes empty, absent and opaque fields and does not invent a child exchange for its parent',async t=>{
  const dir=await fixture(t),events=[];
  const path=join(dir,'samples.jtl');
  const nested='<sample t="12" ts="1764000000000" lb="parent" rc="503" rm="Unavailable" s="false">'+readXml('<responseData>nested</responseData>')+'</sample>';
  await writeFile(path,results(readXml('<queryString></queryString><responseData><![CDATA[the <httpSample> is data]]></responseData>'),
    readXml('<responseHeader>Content-Type: application/octet-stream</responseHeader><responseData>opaque</responseData>'),nested,
    readXml('<responseData>success</responseData>','s="true"')));
  await createReplayReader(settings(dir,path)).poll(context(events),true);
  const items=events.filter(e=>e.kind==='failed-exchange').map(e=>e.evidence);
  assert.equal(items.length,2);
  assert.equal(items[0].request.body_availability,'known_empty');assert.equal(items[0].response.body,'the <httpSample> is data');
  assert.equal(items[1].request.body_availability,'unavailable');assert.equal(items[1].response.body_availability,'unavailable');
  assert.equal(events.filter(e=>e.kind==='observation'||e.kind==='replay-unclassified').length,4);
});
test('overlapping XML sources reconcile occurrences without discarding repeats in a single recording',async t=>{
  const dir=await fixture(t),events=[],sample=readXml('<responseData>recorded</responseData>');
  await writeFile(join(dir,'main.xml'),results(sample,sample));await writeFile(join(dir,'errors.xml'),results(sample,sample,sample));
  const module=await replayExecutors['external-results-loader'].create(settings(dir,'main.xml',{'errors-file':'errors.xml'}));
  await module.check(context(events));
  assert.equal(events.filter(e=>e.kind==='failed-exchange').length,3);
  assert.equal(events.filter(e=>e.outcome==='failed_error_code').length,2);
  assert.equal(events.filter(e=>e.kind==='replay-error')[0].row.sample_count,3);
});
test('a response-only HTTP listener retains its bytes without assigning an unobserved request method',async t=>{
  const dir=await fixture(t),events=[];
  const partial=readXml('<responseData>saved response</responseData>').replace('<method>POST</method>','');
  await writeFile(join(dir,'partial.xml'),results(partial));
  await createReplayReader(settings(dir,'partial.xml')).poll(context(events),true);
  const evidence=events.find(event=>event.kind==='failed-exchange').evidence;
  assert.equal(evidence.request.method,'');assert.equal(evidence.request.body_availability,'unavailable');
  assert.equal(evidence.response.body,'saved response');
  await writeFile(join(dir,'complete.xml'),results(readXml('<queryString>saved request</queryString><responseData>saved response</responseData>')));
  const combined=[];
  await (await replayExecutors['external-results-loader'].create(settings(dir,'partial.xml',{'errors-file':'complete.xml'}))).check(context(combined));
  const retained=combined.filter(e=>e.kind==='failed-exchange').map(e=>e.evidence);
  assert.equal(retained.length,1);assert.equal(retained[0].request.method,'POST');assert.equal(retained[0].request.body,'saved request');
});
test('conflicting bodies for the same paired occurrence fail without logging either value',async t=>{
  const dir=await fixture(t),events=[];
  for(const name of ['left','right']) await writeFile(join(dir,name+'.xml'),results(readXml('<responseData>'+name+'-private-payload</responseData>')));
  const module=await replayExecutors['external-results-loader'].create(settings(dir,'left.xml',{'errors-file':'right.xml'}));
  await assert.rejects(module.check(context(events)),err=>/Conflicting JMeter exchange/.test(String(err)) && !String(err).includes('private-payload'));
  assert.ok(!events.some(e=>e.kind==='failed-exchange'));
});
test('a stopped XML listener may omit the outer closing tag after its last complete sample',async t=>{
  const dir=await fixture(t),events=[];
  const path=join(dir,'interrupted.xml');
  await writeFile(path,results(readXml('<responseData/>')).replace('</testResults>',''));
  const warnings=[],listen=warning=>warnings.push(warning.message);
  process.on('warning',listen);t.after(()=>process.off('warning',listen));
  await createReplayReader(settings(dir,path)).poll(context(events),true);
  assert.equal(events.filter(e=>e.kind==='failed-exchange').length,1);
  await new Promise(setImmediate);
  assert.equal(warnings.filter(message=>/Incomplete JMeter XML import/.test(message)).length,1);
  // A live tail expects an open root, and a closed file is complete.
  await createReplayReader(settings(dir,path,{tail:true})).poll(context([]),true);
  await writeFile(path,results(readXml('<responseData/>')));
  await createReplayReader(settings(dir,path)).poll(context([]),true);
  await new Promise(setImmediate);
  assert.equal(warnings.length,1);
  await writeFile(path,results(readXml('<responseData/>')).split('</httpSample>')[0]);
  await assert.rejects(createReplayReader(settings(dir,path)).poll(context([]),true),/Invalid JMeter XML/);
});
test('paired XML frequency preserves true repeats, unmatched sidecar samples and different threads within one second',async t=>{
  const dir=await fixture(t),events=[];
  const assertion=thread=>readXml('<assertionResult><failure>true</failure><failureMessage>missing</failureMessage></assertionResult>','s="false" tn="'+thread+'"');
  await writeFile(join(dir,'main.xml'),results(assertion('one'),assertion('one'),assertion('two')));
  await writeFile(join(dir,'errors.xml'),results(assertion('one'),assertion('one'),assertion('one'),assertion('three')));
  const module=await replayExecutors['external-results-loader'].create(settings(dir,'main.xml',{'errors-file':'errors.xml'}));
  await module.check(context(events));
  assert.equal(events.filter(e=>e.outcome==='failed_assertion').length,3);
  assert.equal(events.filter(e=>e.kind==='replay-error').reduce((n,e)=>n+e.row.sample_count,0),2);
});
test('malformed retained XML can never print a raw body or an untrusted element name',async t=>{
  const dir=await fixture(t), marker='fixture-private-marker';
  await writeFile(join(dir,'malformed.jtl'),results(readXml('<responseData><'+marker+'></responseData>')));
  await assert.rejects(createReplayReader(settings(dir,'malformed.jtl')).poll(context([]),true),err=>!String(err).includes(marker) && /XML/.test(String(err)));
});

const secret='private-marker-6624';
function plan(port,dir) {
  function listener(name,xml,sparse=false) {
    const flags={xml,fieldNames:true,time:true,timestamp:true,success:true,label:true,code:true,message:true,threadName:true,
      latency:true,connectTime:true,bytes:true,threadCounts:true,assertions:xml,samplerData:xml && !sparse,responseData:sparse,responseDataOnError:xml && !sparse,
      requestHeaders:xml && !sparse,responseHeaders:xml,url:xml,saveAssertionResultsFailureMessage:true};
    return '<ResultCollector guiclass="SimpleDataWriter" testclass="ResultCollector" testname="'+name+'">'+
      '<stringProp name="filename">'+join(dir,name)+'</stringProp><boolProp name="ResultCollector.error_logging">'+xml+'</boolProp>'+
      '<objProp><name>saveConfig</name><value class="SampleSaveConfiguration">'+Object.entries(flags).map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')+
      '</value></objProp></ResultCollector><hashTree/>';
  }
  const header='<HeaderManager guiclass="HeaderPanel" testclass="HeaderManager" testname="headers"><collectionProp name="HeaderManager.headers"><elementProp name="" elementType="Header"><stringProp name="Header.name">Authorization</stringProp><stringProp name="Header.value">Bearer '+secret+'</stringProp></elementProp></collectionProp></HeaderManager><hashTree/>';
  const assertion='<ResponseAssertion guiclass="AssertionGui" testclass="ResponseAssertion" testname="body assertion"><collectionProp name="Asserion.test_strings"><stringProp name="1">missing-text</stringProp></collectionProp><stringProp name="Assertion.test_field">Assertion.response_data</stringProp><intProp name="Assertion.test_type">2</intProp></ResponseAssertion><hashTree/>';
  const sampler=(label,path,method,children='')=>`<HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" testname="${label}"><stringProp name="HTTPSampler.domain">127.0.0.1</stringProp><stringProp name="HTTPSampler.port">${port}</stringProp><stringProp name="HTTPSampler.protocol">http</stringProp><stringProp name="HTTPSampler.method">${method}</stringProp><stringProp name="HTTPSampler.path">${path}</stringProp><boolProp name="HTTPSampler.postBodyRaw">true</boolProp><elementProp name="HTTPsampler.Arguments" elementType="Arguments"><collectionProp name="Arguments.arguments">${method==='POST'?'<elementProp name="" elementType="HTTPArgument"><boolProp name="HTTPArgument.always_encode">false</boolProp><stringProp name="Argument.value">token='+secret+'&amp;item=cart</stringProp></elementProp>':''}</collectionProp></elementProp></HTTPSamplerProxy><hashTree>${children}</hashTree>`;
  return `<?xml version="1.0"?><jmeterTestPlan version="1.2" properties="5.0"><hashTree><TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="Owned plan"/><hashTree><ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="one"><stringProp name="ThreadGroup.num_threads">1</stringProp><stringProp name="ThreadGroup.ramp_time">0</stringProp><elementProp name="ThreadGroup.main_controller" elementType="LoopController"><boolProp name="LoopController.continue_forever">false</boolProp><stringProp name="LoopController.loops">1</stringProp></elementProp></ThreadGroup><hashTree>${sampler('assertion','/assert','POST',header+assertion)}${sampler('status','/fail','GET')}${sampler('success','/ok','GET')}${listener('summary.csv',false)}${listener('errors.xml',true)}${listener('responses.xml',true,true)}</hashTree></hashTree></hashTree></jmeterTestPlan>`;
}
test('real CLI replays saved HTTP assertion and 503 bodies, honors capture settings and keeps replay totals', {skip:!process.env.MINIPERF_JMETER_PATH, timeout:90000},async t=>{
  const dir=await fixture(t),observed=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req) chunks.push(chunk);observed.push({path:req.url,body:Buffer.concat(chunks).toString(),auth:req.headers.authorization});
    res.setHeader('content-type','application/json'); res.setHeader('set-cookie','session='+secret);
    const code=req.url==='/fail'?503:200;
    res.writeHead(code).end(JSON.stringify({token:secret,marker:req.url,run:Math.ceil(observed.length/3),value:req.url==='/assert'?'a'.repeat(70000):'ok'}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{server.closeAllConnections();return new Promise(done=>server.close(done));});
  await writeFile(join(dir,'owned.jmx'),plan(server.address().port,dir));
  async function launch(name,execution,capture,scenario={}) {
    const out=join(dir,name);
    const executions=Array.isArray(execution)?execution:[{...execution,'scenario-id':scenarioId,scenario:scenarioName}];
    const config={settings:{'artifacts-dir':out,...(capture===undefined?{}:{captureErrorBodies:capture})},execution:executions,
      scenarios:Object.fromEntries(executions.map(e=>[e.scenario,scenario]))};
    const file=join(dir,name+'.json');await writeFile(file,JSON.stringify(config));
    const result=await run(process.execPath,[cli,'-n',file],{cwd:dir,env:{...process.env,HOME:dir},timeout:35000})
      .catch(e=>{assert.ok(!(e.stdout+e.stderr).includes(secret),'raw secret appeared in a CLI failure');assert.fail(e.stdout+e.stderr);});
    assert.ok(!(result.stdout+result.stderr).includes(secret));
    const files=await readdir(out,{recursive:true});
    for (const log of files.filter(f=>f.endsWith('.log'))) assert.ok(!(await readFile(join(out,log),'utf8')).includes(secret));
    const names=files.filter(f=>f.startsWith('maxoperf-error-bodies.') && f.endsWith('.json'));
    const items=names.length?JSON.parse(await readFile(join(out,names[0]),'utf8')):[];
    const rows=async prefix=>{const name=files.find(f=>f.startsWith(prefix));const raw=name?(await readFile(join(out,name),'utf8')).trim():'';assert.ok(!raw.includes(secret));return raw?raw.split('\n').map(JSON.parse):[];};
    assert.ok(!JSON.stringify(items).includes(secret));
    return {items,jtl:files.some(f=>f.endsWith('samples.jtl'))?join(out,files.find(f=>f.endsWith('samples.jtl'))):undefined,kpis:await rows('maxoperf-kpis.'),errors:await rows('maxoperf-errors.')};
  }
  const direct=await launch('direct',{executor:'jmeter'},undefined,{script:'owned.jmx'});
  const sameRunCsv=join(dir,'same-run.csv'),sameRunErrors=join(dir,'same-run-errors.jtl');
  await rename(join(dir,'summary.csv'),sameRunCsv);await rename(join(dir,'errors.xml'),sameRunErrors);
  const sideXml=await readFile(sameRunErrors,'utf8');
  assert.equal((sideXml.match(/<httpSample\b/g) ?? []).length,2);assert.ok(sideXml.includes('<responseData'));
  const sparsePath=join(dir,'same-run-responses.jtl');
  await rename(join(dir,'responses.xml'),sparsePath);
  const sparseXml=await readFile(sparsePath,'utf8');
  assert.match(sparseXml,/<responseData/);assert.doesNotMatch(sparseXml,/<queryString/);
  const csv=await launch('direct-off',{executor:'jmeter'},false,{script:'owned.jmx'});
  assert.equal(csv.items.length,0);assert.match(await readFile(csv.jtl,'utf8'),/^timeStamp,/);
  const raw=await readFile(direct.jtl,'utf8');assert.ok(raw.includes(secret));assert.ok(raw.includes('<responseData'));
  assert.deepEqual(observed.map(r=>r.path),['/assert','/fail','/ok','/assert','/fail','/ok']);
  assert.equal(observed[0].body,'token='+secret+'&item=cart');assert.equal(observed[0].auth,'Bearer '+secret);
  assert.equal(direct.items.length,6);
  const assertion=direct.items.find(r=>r.sample_label==='assertion'),status=direct.items.find(r=>r.sample_label==='status');
  assert.equal(assertion.response.status,200);assert.equal(assertion.request.method,'POST');assert.match(assertion.request.body_text,/item=cart/);
  assert.equal(assertion.response.body_truncated,true);assert.ok(Buffer.byteLength(assertion.response.body_text)<=65536);
  assert.equal(status.response.status,503);assert.match(status.response.body_text,/\/fail/);
  const replay=(file,side)=>({executor:'external-results-loader','data-file':file,...(side && {'errors-file':side})});
  // Every replay owns a new runner and source identity, even when it reads the same JTL.
  function comparableKpis(rows) {
    const runners = new Map(), partitions = new Map();
    function identity(ids, value) {
      assert.equal(typeof value,'string');
      assert.ok(value.length > 0);
      if (!ids.has(value)) ids.set(value,ids.size);
      return ids.get(value);
    }
    const normalized = structuredClone(rows);
    for (const row of normalized) {
      for (const population of [row,...Object.values(row.outcome_segments ?? {})]) {
        for (const reading of population.concurrency_partitions ?? []) {
          reading.runner_id = identity(runners,reading.runner_id);
          reading.partition_id = identity(partitions,reading.partition_id);
        }
      }
    }
    return {normalized,runners,partitions};
  }
  for (const [mode,execution] of [['main',replay(direct.jtl)],['side',replay(sameRunCsv,sameRunErrors)],['both',replay(direct.jtl,sameRunErrors)]]) {
    const active=await launch(mode,execution,undefined),off=await launch(mode+'-off',execution,false);
    const captured = comparableKpis(active.kpis), disabled = comparableKpis(off.kpis);
    assert.deepEqual(off.items,[]);
    assert.deepEqual(captured.normalized,disabled.normalized);
    assert.deepEqual(active.errors,off.errors);
    if (mode==='side') {
      assert.equal(captured.runners.size,1);
      assert.equal(captured.partitions.size,1);
      assert.ok([...captured.runners.keys()].every(id=>!disabled.runners.has(id)));
      assert.ok([...captured.partitions.keys()].every(id=>!disabled.partitions.has(id)));
    }
    const frequency=active.errors.filter(row=>row.label==='assertion' && row.errorType==='assertion').reduce((n,row)=>n+row.sample_count,0);
    assert.equal(frequency,1,mode+' named assertion frequency');
    const count=active.kpis.filter(r=>r.outcome==='all' && r.label!=='COMBINED').reduce((n,r)=>n+r.count,0);
    assert.equal(count,3);
    const normalize=items=>items.map(({executor,...row})=>row).sort((a,b)=>(a.sample_label+a.role).localeCompare(b.sample_label+b.role));
    assert.deepEqual(normalize(active.items),normalize(direct.items));assert.ok(active.items.every(item=>item.executor==='external-results-loader'));
  }
  const sparse=await launch('sparse',replay(sameRunCsv,sparsePath),true);
  assert.equal(sparse.items.length,direct.items.length);
  for (const item of sparse.items) {
    const original=direct.items.find(row=>row.sample_label===item.sample_label && row.role===item.role);
    assert.deepEqual(item.response,original.response);
    assert.equal(item.request.body_availability,'unavailable');
    if (!sparseXml.includes('<method>')) assert.equal(item.request.method,'');
  }
  const scoped=await launch('two-scenarios',[
    {...replay(sameRunErrors),'scenario-id':'first-run',scenario:'one'},
    {...replay(join(dir,'errors.xml')),'scenario-id':'second-run',scenario:'two'},
  ],true);
  assert.equal(scoped.items.length,12);
  for (const [id,ref,run] of [['first-run','one',1],['second-run','two',2]]) {
    const rows=scoped.items.filter(e=>e.scenario_id===id);
    assert.deepEqual(rows.map(e=>e.sample_label).sort(),['assertion','assertion','assertion','status','status','status']);
    assert.ok(rows.every(item=>item.scenario_ref===ref && item.response.body_text.includes('"run":'+run)));
  }
  const missing=await launch('csv-only',replay(csv.jtl),true);
  assert.deepEqual(missing.items,[]);assert.equal(observed.length,6);
});
