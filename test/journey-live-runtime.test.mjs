// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {parse,stringify} from 'yaml';
import {compileJourney,runJourney} from '@maxoperf/miniperf';
import {reader,readerEnv} from './helpers-reader.mjs';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const native={skip:!executablePath&&'Set MINIPERF_TEST_CHROME',timeout:60000};
const ai=(action,extra={})=>({ai:{action,mode:'runtime',instruction:'Inspect '+action,...extra}});
const verdict=(e,pass=true)=>({schemaVersion:2,observationId:e.observationId,kind:'assertion',outcome:pass?'pass':'fail'});
async function fixture(t){
  const root=await mkdtemp(join(process.cwd(),'.live-runtime-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const calls=[],visits=[];
  const server=createServer(async(req,res)=>{
    if(req.method==='POST'){
      let data='';
      for await(const part of req)data+=part;
      const body=JSON.parse(data);
      calls.push({url:req.url,body,authorization:req.headers.authorization});
      const allowance={remaining:24,freeRemaining:8,resetAt:'2027-01-02T00:00:00.000Z'};
      const reply=req.url.endsWith('/admit')?
        {...allowance,code:'admitted',execution:createHash('sha256').update(data).digest('hex'),token:'x'.repeat(43),expiresAt:allowance.resetAt}:
        req.url.endsWith('/cancel')?{code:'cancelled'}:
        req.url.endsWith('/evaluate')?{...allowance,code:'ok',decision:verdict(body.observation)}:
        {choices:[{message:{content:JSON.stringify({decision:verdict(JSON.parse(body.messages[1].content[0].text).evidence)})}}]};
      return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(reply));
    }
    visits.push(req.url);
    res.writeHead(200,{'content-type':'text/html'}).end(req.url==='/next'?
      '<button onclick="this.textContent=\'Done\'">Finish</button>':
      '<input aria-label="Code"><button onclick="location.href=\'/next\'">Continue</button>');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const file=join(root,'shop.yaml'),lock=join(root,'shop.lock.yaml');
  const origin='http://127.0.0.1:'+server.address().port;
  const save=(steps,extra={})=>writeFile(file,stringify({...extra,browser:{executablePath,timeout:'4s'},scenarios:{shop:{steps:[{go:origin},...steps]}}}));
  const {env}=await readerEnv(t);
  const cli=(...args)=>promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'compile',file,'--json','--progress','--trust-tools',...args],{cwd:root,env,timeout:30000});
  const options={signal:AbortSignal.timeout(45000),live:true,evaluateRuntime:true,trustTools:true};
  return {file,lock,save,root,calls,visits,origin,cli,options};
}

test('live runtime evidence blacks out a secret shown as page text',native,async t=>{
  const {file,save,options}=await fixture(t);
  await save([ai('assert')]);
  const names=[];
  const runtimeProvider={async decide(_,e){names.push(...e.elements.map(item=>item.name));return verdict(e);}};
  // The fixture page shows a Continue button, so that word stands in for the secret.
  await compileJourney(file,{...options,secrets:{CODE:'Continue'},runtimeProvider});
  assert.ok(names.length&&!names.includes('Continue'));
});

test('live evaluation requires explicit consent and a visual adapter before any traffic',async t=>{
  const {file,save,visits,options,cli}=await fixture(t);
  await save([ai('assert')]);
  const runtimeProvider={decide:assert.fail};
  await save([ai('act')]);
  await assert.rejects(compileJourney(file,{...options,evaluateRuntime:false,provider:runtimeProvider}),/evaluate-runtime/);
  await save([ai('assert')]);
  await assert.rejects(compileJourney(file,{...options,evaluateRuntime:'false',runtimeProvider}),/boolean/);
  await assert.rejects(compileJourney(file,{...options,live:false,runtimeProvider}),/compile --live/);
  await assert.rejects(compileJourney(file,{...options,runtimeProvider:{...runtimeProvider,supportsVision:false}}),/visual provider/);
  await assert.rejects(compileJourney(file,{...options,provider:runtimeProvider,freeRuntime:{}}),/separate compiler/);
  await assert.rejects(cli('--live','--runtime-provider','codex'),/do not apply/);
  await assert.rejects(cli('--evaluate-runtime'),/compile --live/);
  assert.deepEqual(visits,[]);
});

test('runtime type, read, click and assertion reach a later compile target without persisting evidence',native,async t=>{
  const {file,save,visits,options,lock,root,origin}=await fixture(t);
  const receipts=[],evaluations=[],compiles=[];
  await save([
    ai('type',{input:'${secret.CODE}'}),
    {...ai('read'),save:'typed'},
    {assert:'${typed} === ${secret.CODE}'},
    ai('act'),
    {id:'finish',ai:'Choose Finish'},
    {ai:{mode:'runtime',instruction:'Inspect assert',compiled:{assertTitle:{expected:'INACTIVE'}}}},
    {assertText:{css:'button',expected:'Done'}}
  ]);
  const before=await readFile(file);
  const runtimeProvider={async decide(prompt,e){
    evaluations.push(e.mode);
    assert.ok(e.pngBase64.startsWith('iVBOR'));
    assert.doesNotMatch(JSON.stringify({prompt,e}),/private-entry|INACTIVE/);
    if(e.mode==='assert')return verdict(e);
    const target=e.elements.find(row=>e.mode==='act'?row.clickable:row.editable);
    return {schemaVersion:2,observationId:e.observationId,kind:'action',op:'click',targetRef:target.ref};
  }};
  const compileProvider={async compile(prompt,tools,page){
    compiles.push({prompt,page});
    return [{click:{role:'button',name:'Finish'}}];
  }};
  const secrets={CODE:'private-entry'};
  await compileJourney(file,{...options,secrets,compileProvider,runtimeProvider,sharePage:true,allowGenerated:true,onRuntimeReceipt:r=>receipts.push(r)});
  assert.deepEqual(compiles,[{prompt:'Choose Finish',page:{url:origin+'/next',targets:[{role:'button',name:'Finish'}],forms:[],headings:[]}}]);
  assert.deepEqual(evaluations,['type','read','act','assert']);
  assert.deepEqual(receipts.map(r=>r.reasonCode),['typed','read','clicked','assertion_passed']);
  const content=await readFile(lock,'utf8');
  assert.deepEqual(parse(content).scenarios.shop.steps.map(s=>s.id),['finish']);
  assert.doesNotMatch(content+JSON.stringify(receipts),/INACTIVE|private-entry|Inspect|pngBase64/);
  assert.deepEqual(await readFile(file),before);
  await runJourney(file,{signal:options.signal,secrets,trustTools:true,runtimeProvider,directory:join(root,'out'),frozen:true});
  assert.equal(evaluations.length,8);
  assert.equal(visits.filter(path=>path==='/next').length,2);
});

// feature: cliFlags/evaluate-runtime
test('CLI separates visual evaluator from compiler and free admission contains only runtime steps',native,async t=>{
  const {save,calls,origin,cli}=await fixture(t);
  await save([{ai:'Click Continue'},{ai:{mode:'runtime',instruction:'Inspect assert'}}]);
  const flags=['--live','--ask','--evaluate-runtime','--runtime-endpoint',origin,'--runtime-provider'];
  const {stderr}=await cli(...flags,'local','--runtime-model','reader');
  assert.match(stderr,/runtimeReceipt/);
  assert.doesNotMatch(stderr,/pngBase64|Inspect/);
  assert.equal(calls.length,1);
  assert.equal(calls[0].body.model,'reader');
  calls.length=0;
  await cli(...flags,'maxoperf');
  assert.deepEqual(calls.map(c=>c.url.split('/').pop()),['admit','evaluate','cancel']);
  assert.equal(calls[0].body.steps.length,1);
  assert.equal(calls[1].body.step.instruction,'Inspect assert');
  assert.equal(calls[1].authorization,calls[2].authorization);
  calls.length=0;
  await save([{if:false,then:[ai('assert')]}]);
  await cli(...flags,'maxoperf');
  assert.equal(calls.length,0);
});

test('implicit runtime assertions reject provider clicks before dispatch',native,async t=>{
  const {file,save,visits,options,lock}=await fixture(t);
  await save([{ai:'Click Continue',mode:'runtime'}]);
  const modes=[];
  let targetRef;
  await assert.rejects(compileJourney(file,{...options,runtimeProvider:{decide:async(_,e)=>{
    modes.push(e.mode);
    targetRef=e.elements.find(row=>row.clickable)?.ref;
    return {schemaVersion:2,observationId:e.observationId,kind:'action',op:'click',targetRef};
  }}}),/PROVIDER_UNAVAILABLE/);
  assert.ok(targetRef);
  assert.deepEqual(modes,['assert']);
  assert.ok(!visits.includes('/next'));
  await assert.rejects(readFile(lock),{code:'ENOENT'});
});

test('a later failed runtime assertion leaves the reviewed lock and emits a failure receipt',native,async t=>{
  const {file,save,lock,options}=await fixture(t);
  await save([{ai:'Click #before'}]);
  await compileJourney(file,{signal:t.signal,provider:reader});
  const before=await readFile(lock);
  const receipts=[];
  await save([{repeat:2,steps:[ai('assert')]}]);
  let calls=0;
  await assert.rejects(compileJourney(file,{...options,onRuntimeReceipt:r=>receipts.push(r),
    runtimeProvider:{decide:async(_,e)=>verdict(e,++calls===1)}}),/ASSERTION_FALSE/);
  assert.deepEqual(receipts.map(r=>r.outcome),['passed','assertion_failed']);
  assert.deepEqual(await readFile(lock),before);
});

// integration feature: errorCodes/RUNTIME_AI_SOURCE_CHANGED
test('live evaluation gives a runtime step only its own tool grants and rejects a superseded click',native,async t=>{
  const {root,file,save,visits,options,lock}=await fixture(t);
  await writeFile(join(root,'catalog.mjs'),'export const count=()=>({count:1});');
  await save([ai('act',{tools:['catalog.count']})],{
    tools:{catalog:{module:'catalog.mjs',functions:{count:{ai:true},other:{ai:true}}}}
  });
  let names,result;
  const runtimeProvider={async decide(_,e,signal,access){
    names=access.names;
    result=await access.call('catalog.count',{});
    await save([]);
    return {schemaVersion:2,observationId:e.observationId,kind:'action',op:'click',targetRef:e.elements.find(el=>el.clickable).ref};
  }};
  await assert.rejects(compileJourney(file,{...options,runtimeProvider}),/RUNTIME_AI_SOURCE_CHANGED/);
  assert.deepEqual(names,['catalog.count']);
  assert.deepEqual(result,{count:1});
  assert.equal(visits.includes('/next'),false);
  await assert.rejects(readFile(lock),{code:'ENOENT'});
});

test('frozen runtime identities match live and replay for repeated labels and nested visits',native,async t=>{
  const {previewJourneyBundle,packJourney,inspectFrozenJourneyBundle}=await import('@maxoperf/miniperf');
  const {save,file,options,root,origin}=await fixture(t);
  const same={label:'same',...ai('assert')};
  await save([{repeat:2,steps:[same]},{if:true,then:[same],else:[same]}]);
  const live=[],replay=[];
  const runtimeProvider={decide:async(_,e)=>verdict(e)};
  await compileJourney(file,{...options,runtimeProvider,onRuntimeReceipt:r=>live.push(r)});
  const archive=join(root,'shop.json');
  const {revision}=previewJourneyBundle(file);
  await packJourney(file,archive,revision);
  const {plan}=await inspectFrozenJourneyBundle(archive,revision);
  const nodes=plan.executions[0].runtimeSteps;
  assert.deepEqual(nodes.map(n=>n.path),['steps[1].steps[0]','steps[2].then[0]','steps[2].else[0]']);
  assert.equal(new Set(nodes.map(n=>n.stepId)).size,3);
  assert.ok(nodes.every(n=>n.mode==='assert'&&/^mp-[0-9a-f]{64}$/.test(n.stepId)));
  assert.doesNotMatch(JSON.stringify(nodes),/same|Inspect|127\.0/);
  const directory=join(root,'out');
  await runJourney(file,{signal:options.signal,trustTools:true,runtimeProvider,frozen:true,directory,onRuntimeReceipt:r=>replay.push(r)});
  const {readdir}=await import('node:fs/promises');
  const log=(await readdir(directory)).find(f=>f.endsWith('.ai.ldjson'));
  const saved=(await readFile(join(directory,log),'utf8')).trim().split('\n').map(s=>JSON.parse(s));
  const {stdout,stderr}=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'run',file,'--json','--progress','--trust-tools','--frozen',
    '--runtime-provider','local','--runtime-model','reader','--runtime-endpoint',origin],{cwd:root,timeout:30000});
  assert.equal(JSON.parse(stdout).completed,1);
  assert.doesNotMatch(stderr,/Inspect|pngBase64|127\.0/);
  // Progress multiplexes receipts and structural skips. A skipped branch
  // must never produce a runtime invocation or hide a missing receipt.
  const events=stderr.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(events.length,4);
  const streamed=events.filter(row=>'runtimeReceipt' in row).map(row=>row.runtimeReceipt);
  const skipped=events.filter(row=>'journeyOutcome' in row).map(row=>row.journeyOutcome);
  assert.deepEqual(skipped.map(({sampleKind,position,outcome})=>[sampleKind,position,outcome]),
    [['step','3.else.1','skipped']]);
  for(const rows of [live,replay,saved,streamed]){
    assert.deepEqual(rows.map(r=>r.stepId),[nodes[0].stepId,nodes[0].stepId,nodes[1].stepId]);
    assert.equal(new Set(rows.map(r=>r.invocationId)).size,3);
    assert.deepEqual(rows.map(r=>r.path),[nodes[0].path,nodes[0].path,nodes[1].path]);
  }
});

test('required runtime lookups precede decisions and grant no additional model permissions',native,async t=>{
  const {root,file,save,options,lock}=await fixture(t);
  await writeFile(join(root,'catalog.mjs'),`import {appendFileSync} from 'node:fs';
    export const count=args=>{
      appendFileSync(new URL('attempts',import.meta.url),'x');
      return {stock:args['item-id']+'-reference'};
    };`);
  const tools={catalog:{module:'catalog.mjs',functions:{count:{ai:true},other:{ai:true}}}};
  const lookup={call:'catalog.count',with:{'item-id':'book'}};
  await save([ai('assert',{tools:[lookup,'catalog.other']})],{tools});
  let calls=0;
  const runtimeProvider={async decide(_,e,signal,access){
    calls++;
    assert.deepEqual(e.lookups,[{name:'catalog.count',result:{stock:'book-reference'}}]);
    assert.deepEqual(access.names,['catalog.other']);
    await assert.rejects(access.call('catalog.count',{}),/denied/);
    if(calls%2)return {schemaVersion:2,observationId:e.observationId,kind:'wait',ms:1};
    return verdict(e);
  }};
  await compileJourney(file,{...options,runtimeProvider});
  await runJourney(file,{signal:options.signal,trustTools:true,runtimeProvider,frozen:true,directory:join(root,'out')});
  assert.equal(calls,4);
  assert.equal(await readFile(join(root,'attempts'),'utf8'),'xx');
  const before=await readFile(lock,'utf8');
  assert.doesNotMatch(before,/book-reference/);
  // A filtered result can hide a completed tool call. Never retry it or send it to the model.
  tools.catalog.module='unsafe.mjs';
  await writeFile(join(root,'unsafe.mjs'),`import {appendFileSync} from 'node:fs';
    export const count=()=>{
      appendFileSync(new URL('unsafe-attempts',import.meta.url),'x');
      return {password:'private-result'};
    };`);
  await save([ai('assert',{tools:[lookup]})],{tools});
  const receipts=[];
  await assert.rejects(compileJourney(file,{...options,runtimeProvider,onRuntimeReceipt:r=>receipts.push(r)}),
    {message:'RUNTIME_AI_ACTION_UNCERTAIN'});
  assert.deepEqual(receipts.map(r=>[r.outcome,r.reasonCode]),[['operational_failure','RUNTIME_AI_ACTION_UNCERTAIN']]);
  assert.doesNotMatch(JSON.stringify(receipts),/password|private-result/);
  assert.equal(await readFile(lock,'utf8'),before);
  assert.equal(await readFile(join(root,'unsafe-attempts'),'utf8'),'x');
  assert.equal(calls,4);
  assert.equal(await readFile(join(root,'attempts'),'utf8'),'xx');
});

test('required runtime lookups reject ambiguous or unsafe grants before browser traffic',async t=>{
  const {file,save,options,visits}=await fixture(t);
  const lookup={call:'catalog.count'};
  for(const tools of [[lookup,'catalog.count'],[{...lookup,with:{password:'unsafe'}}],[{...lookup,with:[]}],[{...lookup,extra:1}]]){
    await save([ai('assert',{tools})]);
    await assert.rejects(compileJourney(file,{...options,runtimeProvider:{decide:async()=>{}}}),/lookup|AI tool/i);
  }
  await save([{ai:{instruction:'Read stock',tools:[lookup]}}]);
  await assert.rejects(compileJourney(file,options),/runtime lookup|Missing tool declaration/i);
  assert.deepEqual(visits,[]);
});

test('CLI supplies required MCP evidence to a visual provider without exposing a callable method',native,async t=>{
  const {root,save,origin,calls,cli}=await fixture(t);
  const example=parse(await readFile('examples/api/journey/runtime-lookup.yaml','utf8'));
  await writeFile(join(root,'warehouse.mjs'),await readFile('examples/api/journey/warehouse.mjs'));
  await save([example.scenarios.stock.steps[1]],{tools:example.tools,mcp:example.mcp});
  const {stdout,stderr}=await cli('--live','--evaluate-runtime','--runtime-provider','local','--runtime-model','reader','--runtime-endpoint',origin);
  assert.equal(calls.length,1);
  const data=JSON.parse(calls[0].body.messages[1].content[0].text);
  assert.deepEqual(data.evidence.lookups,[{name:'inventory.lookup',result:{quantity:3}}]);
  assert.equal(data.tools,undefined);
  assert.doesNotMatch(stdout+stderr,/quantity/);
});

test('the compiler and visual evaluator share a pinned MCP resource declaration',native,async t=>{
  const {root,save,file,options,lock}=await fixture(t);
  const {tools,mcp}=parse(await readFile('examples/api/journey/resource.yaml','utf8'));
  await writeFile(join(root,'warehouse.mjs'),await readFile('examples/api/journey/warehouse.mjs'));
  await save([
    {ai:{action:'assert',instruction:'Check the css button says Continue according to policy',tools:['inventory.policy']}},
    {ai:{instruction:'Verify policy',mode:'runtime',tools:[{call:'inventory.policy'}]}}
  ],{tools,mcp});
  const seen=[];
  const compileProvider={async compile(_,access){
    seen.push(await access.call('inventory.policy',{}));
    return [{assertText:{css:'button',expected:'Continue'}}];
  }};
  const runtimeProvider={async decide(_,e,_signal,access){
    assert.equal(access,undefined);
    seen.push(e.lookups[0].result);
    return verdict(e);
  }};
  await compileJourney(file,{...options,allowGenerated:true,compileProvider,runtimeProvider});
  assert.deepEqual(seen,Array(2).fill('Reserve only books in stock.'));
  assert.doesNotMatch(await readFile(lock,'utf8'),/Reserve only books|warehouse:\/\/books/);
});

test('a tunnel supplies the same MCP resource to live compilation, evaluation and frozen Chrome replay',native,async t=>{
  const {spawn}=await import('node:child_process');
  const {once}=await import('node:events');
  const {root,save,file,options,lock}=await fixture(t);
  const {tools,mcp}=parse(await readFile('examples/api/journey/mcp-tunnel.yaml','utf8'));
  const service=spawn(process.execPath,['examples/api/journey/warehouse-http.mjs'],{env:{...process.env,PORT:'0'},stdio:['ignore','pipe','inherit']});
  t.after(()=>service.kill());
  const [line]=await once(service.stdout,'data',{signal:AbortSignal.timeout(10000)});
  const tunnels={stock:String(line).trim()};
  await save([
    {ai:{action:'assert',instruction:'Check the css button says Continue according to policy',tools:['inventory.policy']}},
    {ai:{instruction:'Verify policy',mode:'runtime',tools:[{call:'inventory.policy'}]}}
  ],{tools,mcp});
  const seen=[];
  const compileProvider={async compile(_,access){
    seen.push(await access.call('inventory.policy',{}));
    return [{assertText:{css:'button',expected:'Continue'}}];
  }};
  const runtimeProvider={async decide(_,e){
    seen.push(e.lookups[0].result);
    return verdict(e);
  }};
  await compileJourney(file,{...options,tunnels,allowGenerated:true,compileProvider,runtimeProvider});
  await runJourney(file,{directory:join(root,'results'),frozen:true,signal:t.signal,trustTools:true,tunnels,runtimeProvider});
  assert.deepEqual(seen,Array(3).fill('Reserve only books in stock.'));
  assert.ok(!(await readFile(lock,'utf8')).includes(tunnels.stock));
  // The compiler consumes this grant. Generated replay has no MCP calls.
  await save([{ai:{action:'assert',instruction:'Verify the button label with the current warehouse policy',tools:['inventory.policy']}}],{tools,mcp});
  await runJourney(file,{directory:join(root,'compile-run'),signal:t.signal,trustTools:true,tunnels,compileProvider,allowGenerated:true});
  await runJourney(file,{directory:join(root,'frozen'),signal:t.signal,trustTools:true,frozen:true});
  assert.equal(seen.length,4);
});

test('declared sequence grants one operation per visit in live compile and frozen replay',native,async t=>{
  const {file,save,visits,options,root}=await fixture(t);
  await save([{id:'checkout',ai:{mode:'runtime',instruction:'Fill the code, continue, and verify Finish is visible',
    action:['type','click','assertText'],input:'${secret.CODE}'}},{assertText:{css:'button',expected:'Finish'}}]);
  const decisions=[];
  const runtimeProvider={async decide(prompt,e){
    decisions.push(e.mode);
    assert.doesNotMatch(JSON.stringify({prompt,e}),/private-entry/);
    if(e.mode==='assert')return verdict(e,e.elements.some(row=>row.name==='Finish'));
    const target=e.elements.find(row=>e.mode==='type'?row.editable:row.name==='Continue');
    return {schemaVersion:2,observationId:e.observationId,kind:'action',op:'click',targetRef:target.ref};
  }};
  const secrets={CODE:'private-entry'};
  const receipts=[];
  await compileJourney(file,{...options,secrets,runtimeProvider,onRuntimeReceipt:r=>receipts.push(r)});
  await runJourney(file,{signal:options.signal,secrets,trustTools:true,runtimeProvider,frozen:true,directory:join(root,'out')});
  assert.deepEqual(decisions,['type','act','assert','type','act','assert']);
  assert.deepEqual(receipts.map(r=>r.reasonCode),['typed','clicked','assertion_passed']);
  assert.equal(new Set(receipts.map(r=>r.stepId)).size,3);
  assert.equal(visits.filter(path=>path==='/next').length,2);
});
