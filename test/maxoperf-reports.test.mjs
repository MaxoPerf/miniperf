// tier: e2e
import {createEvidenceStore} from '../dist/evidence.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,realpath,stat,mkdir,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {LdjsonWriter} from '../dist/ldjson.js';
import {createMaxoPerfReporter} from '../dist/services/maxoperf-provider.js';
import {reportOperation,collectEvidence} from '../dist/services/maxoperf-reports.js';
import {localReportSource} from '../dist/journey/local-report.js';

const cli=resolve('dist/cli.js'),token='mpak_test_secretvalue',claimToken='mpxr_claim_secretvalue';
const account='acn-0000000001',project='prj-0000000001',zero='0'.repeat(64);

/** In-memory stand-in for the public report and live ingest endpoints. */
async function platform(t,options={}) {
  const state={calls:[],batches:[],limit:options.limit??0,ingest:[...options.ingest??[]]};
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const raw=Buffer.concat(chunks).toString(),body=raw?JSON.parse(raw):undefined;
    const url=new URL(req.url,'http://x'),path=url.pathname,key=req.method+' '+path;
    state.calls.push({key,body,headers:req.headers,query:url.search});
    const send=(value,status=200,headers={})=>{res.writeHead(status,{'content-type':'application/json',...headers});res.end(JSON.stringify(value));};
    if(key==='POST /v1/public/miniperf/reports') {
      if(state.limit) {state.limit--;return send({},429,{'retry-after':options.retryAfter??'0'});}
      return send({token:claimToken,url:`${state.origin}/share/miniperf/${claimToken}`,digest:body.payload.contentSha256,expiresAt:'2026-12-15T10:00:00.000Z'});
    }
    if(key==='POST /v1/batches') {
      state.batches.push({raw,body,auth:req.headers.authorization});
      const status=state.ingest.shift()??202;
      return send({},status,status===429?{'retry-after':'0'}:{});
    }
    if(req.headers.authorization!=='Bearer '+token) return send({},401);
    if(key==='GET /v1/me') return send({apiKey:{id:'key',accountId:account}});
    if(key==='GET /v1/projects') return send({projects:[{id:project,name:'Shop',workspaceId:'ws-0000000001'}]});
    if(key===`POST /v1/projects/${project}/external-runs`) return options.noLive?send({},429):send({runId:'run-0000000001',accountId:account,ingestUrl:state.origin+'/v1/batches',ingestToken:'mpx1.secret'},201);
    if(key===`POST /v1/projects/${project}/external-runs/run-0000000001/finish`) return send({});
    const root=new RegExp(`^/v1/projects/${project}/miniperf/([^/]+)/(claim-report|reports(?:/([a-f0-9]{64})/(share|evidence))?)$`).exec(path);
    if(root) {
      const [,,kind,digest,sub]=root;
      if(kind==='claim-report') return send({revision:zero,digest:'a'.repeat(64),sequence:1,consoleUrl:'https://app.example/projects/p?report=a'});
      if(!sub) return send({revision:zero,digest:body.payload.contentSha256,sequence:1,consoleUrl:`https://app.example/projects/${project}?report=${body.payload.contentSha256}`});
      if(sub==='evidence') return send({digest,entries:body.entries.length});
      if(req.method==='DELETE') {res.writeHead(204);return res.end();}
      return send({url:'https://app.example/share/miniperf/mpsr_abc',expiresAt:'2026-12-28T10:00:00.000Z'});
    }
    send({},404);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>new Promise(done=>{server.closeAllConnections();server.close(done);}));
  state.origin=`http://127.0.0.1:${server.address().port}`;
  return state;
}
async function directory(t,files={}) {
  const dir=await realpath(await mkdtemp(join(tmpdir(),'mp-reports-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [name,text] of Object.entries(files)) await writeFile(join(dir,name),text);
  return dir;
}
function miniperf(dir,args,env) {
  const clean={...process.env,HOME:dir,XDG_STATE_HOME:join(dir,'state'),...env};
  for(const key of Object.keys(clean)) if(key.startsWith('MAXOPERF_')&&!Object.hasOwn(env,key)) delete clean[key];
  return new Promise(done=>{
    const child=spawn(process.execPath,[cli,...args],{cwd:dir,env:clean,stdio:['ignore','pipe','pipe']});
    let output='';child.stdout.on('data',c=>output+=c);child.stderr.on('data',c=>output+=c);
    child.on('close',code=>done({code,output}));
  });
}
// The second failure has no assertion message: an error response, not an assertion.
const jtl=(at=Date.now()-5000)=>'timeStamp,elapsed,label,responseCode,responseMessage,failureMessage,success,bytes,Latency,Connect,allThreads,grpThreads\n'+
  `${at},100,checkout,200,OK,,true,10,50,5,1,1\n`+
  `${at+1},120,checkout,500,Internal Server Error password=hunter2,,false,10,50,5,1,1\n`+
  `${at+1000},90,checkout,200,OK,total was wrong,false,10,50,5,1,1\n`;
const replay=`
execution:
- executor: external-results-loader
  data-file: replay.jtl
modules:
  maxoperf: {project: Shop, test: Replay}
`;
const count=(f,prefix)=>f.calls.filter(c=>c.key.startsWith(prefix)).length;

test('a run with a key streams live, reports the verdict and prints the console link',async t=>{
  const f=await platform(t),dir=await directory(t,{'replay.jtl':jtl(),'test.yml':replay});
  const {code,output}=await miniperf(dir,['test.yml','-report'],{MAXOPERF_API_URL:f.origin,MAXOPERF_API_KEY:token});
  assert.equal(code,0,output);
  assert.match(output,/runs\/run-0000000001/);
  assert.match(output,new RegExp(`app\\.example/projects/${project}\\?report=[a-f0-9]{64}`));
  assert.equal(count(f,'GET /v1/accounts'),0,'the key names its account');
  const [batch]=f.batches;
  assert.equal(batch.auth,'Bearer mpx1.secret');
  assert.deepEqual({...batch.body,ingest_id:0,items:0},{schema_version:2,ingest_kind:'miniperf_ldjson',engine:'miniperf',run_id:'run-0000000001',test_id:'',account_id:account,ingest_id:0,items:0});
  assert.ok(batch.body.items.every(row=>/^scn-[a-f0-9]{10}$/.test(row.scenario_id)&&!('response_code_counts' in row)));
  assert.equal(f.calls.find(c=>c.key.endsWith('/finish')).body.status,'passed');
  const stored=f.calls.find(c=>c.key.endsWith('-results/reports'));
  assert.equal(Object.hasOwn(stored.body,'revision'),false);
  assert.equal(count(f,'PUT /v1/projects/'),1,'no placeholder source');
  const request=stored.body.payload.transaction;
  assert.deepEqual([request.passed,request.failedErrorCode,request.failedAssertion],[1,1,1]);
  assert.doesNotMatch(output,/secretvalue|mpx1\.secret/);
});
test('a refused (expired) key never falls back to an anonymous upload and is never printed',async t=>{
  const f=await platform(t),dir=await directory(t,{'replay.jtl':jtl(),'test.yml':replay});
  const {code,output}=await miniperf(dir,['test.yml','-report'],{MAXOPERF_API_URL:f.origin,MAXOPERF_API_KEY:'mpak_expired_value'});
  assert.match(output,/401/,output);
  assert.doesNotMatch(output,/expired_value|share\/miniperf/);
  assert.equal(count(f,'POST /v1/public/'),0);
  assert.equal(count(f,'PUT /v1/projects/'),0);
  assert.equal(code,1,output);
});
test('live ingest trouble never fails the run',async t=>{
  const f=await platform(t,{noLive:true}),dir=await directory(t,{'replay.jtl':jtl(),'test.yml':replay});
  const {code,output}=await miniperf(dir,['test.yml','-report'],{MAXOPERF_API_URL:f.origin,MAXOPERF_API_KEY:token});
  assert.equal(code,0,output);
  assert.match(output,/no live run/);
  assert.equal(f.batches.length,0);
  assert.equal(count(f,'PUT /v1/projects/'),1);
});
test('old results are not streamed',async t=>{
  const f=await platform(t),dir=await directory(t,{'replay.jtl':jtl(1700000000000),'test.yml':replay});
  const {code,output}=await miniperf(dir,['test.yml','-report'],{MAXOPERF_API_URL:f.origin,MAXOPERF_API_KEY:token});
  assert.equal(code,0,output);
  assert.equal(count(f,`POST /v1/projects/${project}/external-runs`),0);
});
test('without a key the report is uploaded anonymously, the claim token kept private and then claimed',async t=>{
  const f=await platform(t,{limit:1}),dir=await directory(t,{'replay.jtl':jtl(),'test.yml':replay});
  const env={MAXOPERF_API_URL:f.origin};
  const {code,output}=await miniperf(dir,['test.yml','-report'],env);
  assert.equal(code,0,output);
  assert.match(output,/retrying in 0 s/);
  assert.match(output,new RegExp(`${f.origin}/share/miniperf/${claimToken}`));
  assert.equal(f.calls.some(c=>c.headers.authorization),false);
  const claims=join(dir,'state','miniperf','claims'),[file]=await readdir(claims);
  assert.equal((await stat(join(claims,file))).mode&0o777,0o600);
  const digest=file.slice(0,-5),args=['cloud','claim',digest,'--origin',f.origin,'--account',account,'--project',project,'--name','kept','--token-env','KEY'];
  const preview=await miniperf(dir,args,{...env,KEY:token});
  assert.equal(preview.code,0,preview.output);
  assert.equal(count(f,`POST /v1/projects/${project}/miniperf`),0,'preview writes nothing');
  const claimed=await miniperf(dir,[...args,'--apply'],{...env,KEY:token});
  assert.equal(claimed.code,0,claimed.output);
  assert.deepEqual(f.calls.find(c=>c.key.endsWith('/kept/claim-report')).body,{token:claimToken});
  assert.match(claimed.output,/app\.example\/projects/);
  assert.doesNotMatch(claimed.output,/secretvalue/);
  assert.deepEqual(await readdir(claims),[]);
});
test('a long run without a key widens to the anonymous limits and its evidence keeps that digest',async t=>{
  const start=Date.now()-13000000;
  const rows=Array.from({length:12000},(_,i)=>`${start+i*1000},100,checkout,500,Internal Server Error,,false,10,50,5,1,1\n`).join('');
  const f=await platform(t),dir=await directory(t,{'replay.jtl':jtl().split('\n')[0]+'\n'+rows,'test.yml':replay});
  const {code,output}=await miniperf(dir,['test.yml','-report','-o','settings.artifacts-dir=out'],{MAXOPERF_API_URL:f.origin});
  assert.equal(code,0,output);
  const {payload}=f.calls.find(c=>c.key==='POST /v1/public/miniperf/reports').body;
  assert.ok(payload.buckets.length<=10000);
  assert.ok(Buffer.byteLength(JSON.stringify(payload))<=2*1024*1024);
  assert.equal(payload.transaction.count,12000);
  const results=join(dir,'out'),destination={origin:f.origin,account,project,name:'kept'};
  assert.notEqual((await localReportSource(results)).report.contentSha256,payload.contentSha256);
  const evidence=await reportOperation(destination,token,{action:'evidence',value:results,digest:payload.contentSha256,apply:false});
  assert.equal(evidence.digest,payload.contentSha256);
});
test('a long upload quota is reported with its Retry-After and not waited for',async t=>{
  const f=await platform(t,{limit:5,retryAfter:'3600'}),dir=await directory(t,{'replay.jtl':jtl(),'test.yml':replay});
  const {code,output}=await miniperf(dir,['test.yml','-report'],{MAXOPERF_API_URL:f.origin});
  assert.equal(code,1,output);
  assert.match(output,/retry after 3600 s/);
  assert.equal(count(f,'POST /v1/public/miniperf/reports'),1);
});
test('share, unshare and evidence act only with apply; evidence is redacted and matched to the report',async t=>{
  const f=await platform(t),dir=await directory(t,{'replay.jtl':jtl(),'test.yml':replay});
  const run=await miniperf(dir,['test.yml','-report','-o','settings.artifacts-dir=out'],{MAXOPERF_API_URL:f.origin});
  assert.equal(run.code,0,run.output);
  const results=join(dir,'out'),{report}=await localReportSource(results);
  const failure=JSON.parse((await readFile(join(results,'maxoperf-errors.ldjson'),'utf8')).split('\n')[0]);
  const captured=createEvidenceStore({path:join(results,'maxoperf-error-bodies.saved.json'),runnerId:'r',enabled:true});
  captured.record({scenario_id:failure.scenario_id,scenario_ref:failure.scenario_ref,executor:failure.executor,label_id:'lbl-saved',
    sample_label:failure.label,timestamp:1,duration_ms:1,response_code:'500',response_message:'captured',error_key:'500 captured',capture_source:'test',
    request:{method:'GET',url:null},response:{status:500,body:'upstream failed password=hunter2'}});
  await captured.finish();
  const entries=await collectEvidence(results,report);
  assert.match(entries.find(e=>e.message==='captured').bodySnippet,/upstream failed password.*(REDACTED|\*{8})/);
  assert.equal(entries.length,3);
  assert.ok(entries.every(e=>[report.buckets[0].transaction].includes(e.step)&&e.message.length<=1024));
  assert.doesNotMatch(JSON.stringify(entries),/hunter2/);
  const destination={origin:f.origin,account,project,name:'shop'},digest=report.contentSha256;
  const before=f.calls.length;
  for(const request of [{action:'share',value:digest},{action:'unshare',value:digest},{action:'evidence',value:results}])
    await reportOperation(destination,token,{...request,apply:false});
  assert.equal(f.calls.length,before);
  const shared=await reportOperation(destination,token,{action:'share',value:digest,expiry:'1month',apply:true});
  assert.match(shared.url,/mpsr_/);
  await reportOperation(destination,token,{action:'unshare',value:digest,apply:true});
  await reportOperation(destination,token,{action:'evidence',value:results,apply:true});
  assert.deepEqual(f.calls.slice(before).map(c=>[c.key.split('/').at(-1),c.key.split(' ')[0],c.query]),
    [['share','POST','?revision='+zero],['share','DELETE','?revision='+zero],['evidence','PUT','?revision='+zero]]);
  await assert.rejects(reportOperation(destination,'mpak_wrong',{action:'share',value:digest,apply:true}),/401/);
});

/** The reporter beside a real result writer, as during a load test. */
async function liveRun(t,f,failed=false) {
  const dir=await directory(t);await mkdir(join(dir,'out'));
  const writer=await LdjsonWriter.create({directory:join(dir,'out'),flushIntervalMs:0});
  process.env.MAXOPERF_API_URL=f.origin;t.after(()=>delete process.env.MAXOPERF_API_URL);
  const warnings=[];
  const reporter=createMaxoPerfReporter({},{token,project:'Shop'},{artifactsDir:join(dir,'out'),kpiPath:writer.kpiPath,
    warning:line=>warnings.push(line),failed:()=>failed,liveIntervalMs:20});
  await reporter.prepare({});
  const second=async offset=>{
    const at=Math.floor(Date.now()/1000)*1000+offset*1000;
    await writer.add({timestampMs:at,scenarioId:'checkout',scenarioRef:'checkout',executor:'k6',label:'checkout',sampleKind:'request',stepLabel:'home',elapsedMs:12,outcome:'passed'});
    await writer.flushBefore(at+1000);
  };
  const until=async check=>{for(let i=0;i<200&&!check();i++) await new Promise(r=>setTimeout(r,20));assert.ok(check());};
  return {writer,reporter,warnings,second,until,finish:async()=>{await writer.finalize();await reporter.flush({});}};
}
test('live results keep the passed population of a second that also has an unclassified failure',async t=>{
  const f=await platform(t),run=await liveRun(t,f);
  const at=Math.floor(Date.now()/1000)*1000-3000;
  const sample={timestampMs:at,scenarioId:'checkout',scenarioRef:'checkout',executor:'k6',label:'checkout',sampleKind:'transaction'};
  await run.writer.add({...sample,elapsedMs:40,outcome:'passed'});
  await run.writer.add({...sample,elapsedMs:400,outcome:'unclassified',failureObserved:true});
  await run.writer.flushBefore(at+1000);
  await run.until(()=>f.batches.length>=1);
  // The stored report has no unclassified population, and says so instead of dropping the sample.
  await assert.rejects(run.finish(),/samples without a pass or fail outcome/);
  const rows=f.batches.flatMap(b=>b.body.items).filter(row=>row.label==='checkout');
  assert.deepEqual(rows.map(row=>[row.outcome,row.count,row.sum_rt_ms]),[['all',2,440],['passed',1,40]]);
  assert.ok(rows.every(row=>!('outcome_segments' in row)));
});
test('a failed batch is retried with the same ingest_id while results keep flowing',async t=>{
  const f=await platform(t,{ingest:[503,429]});
  const run=await liveRun(t,f,true);
  await run.second(-3);
  await run.until(()=>f.batches.length>=3);
  assert.equal(f.batches[0].raw,f.batches[1].raw);
  assert.equal(f.batches[1].raw,f.batches[2].raw);
  await run.second(-2);
  await run.until(()=>f.batches.length>=4);
  assert.notEqual(f.batches[3].body.ingest_id,f.batches[0].body.ingest_id);
  await run.finish();
  assert.equal(f.calls.find(c=>c.key.endsWith('/finish')).body.status,'failed');
  assert.equal(count(f,`POST /v1/projects/${project}/external-runs`),2,'one create and one finish');
});
test('410 stops live sending without touching the run or its report',async t=>{
  const f=await platform(t,{ingest:[410]});
  const run=await liveRun(t,f);
  await run.second(-3);
  await run.until(()=>f.batches.length===1);
  await run.second(-2);
  await new Promise(r=>setTimeout(r,100));
  await run.finish();
  assert.equal(f.batches.length,1);
  assert.match(run.warnings.join(),/ended this run/);
  assert.equal(f.calls.some(c=>c.key.endsWith('/finish')),false);
  assert.equal(count(f,'PUT /v1/projects/'),1);
});
test('an unreachable ingest endpoint only delays the end by the drain limit',async t=>{
  const f=await platform(t,{ingest:Array(2000).fill(503)});
  const run=await liveRun(t,f);
  await run.second(-3);
  await run.until(()=>f.batches.length>=1);
  const started=Date.now();
  await run.finish();
  assert.ok(Date.now()-started<15000);
  assert.equal(count(f,'PUT /v1/projects/'),1);
});
test('MCP manages stored reports with schemaVersion 1.1.0 and asks before acting',async t=>{
  const {Client}=await import('./mcp-client.mjs');
  const {StdioClientTransport}=await import('@modelcontextprotocol/sdk/client/stdio.js');
  const {ElicitRequestSchema}=await import('@modelcontextprotocol/sdk/types.js');
  const {validate}=await import('../dist/schemas/index.js');
  const f=await platform(t),dir=await directory(t);
  const client=new Client({name:'reports',version:'1.0.0'},{capabilities:{elicitation:{form:{}}}}),prompts=[];
  client.setRequestHandler(ElicitRequestSchema,async ({params})=>{prompts.push(params.message);return {action:'accept',content:{confirm:true}};});
  await client.connect(new StdioClientTransport({command:process.execPath,cwd:dir,env:{PATH:process.env.PATH,KEY:token},stderr:'pipe',
    args:[cli,'mcp','--workspace',dir,'--allow-writes','--allow-cloud','--origin',f.origin,'--account',account,'--project',project,'--name','shop','--token-env','KEY']}));
  t.after(()=>client.close());
  await client.listTools();
  const call=async (name,args)=>{
    const result=await client.callTool({name,arguments:args});
    const value=JSON.parse(result.content[0].text);
    if(!result.isError) assert.deepEqual(validate('mcp-'+name.replaceAll('_','-')+'-output',value.schemaVersion,value),[]);
    return {...value,isError:result.isError};
  };
  const share={action:'share',path:'b'.repeat(64),expiry:'1month'};
  assert.match((await call('cloud_preview',{schemaVersion:'1.0.0',...share})).error,/1\.1\.0/);
  const preview=await call('cloud_preview',{schemaVersion:'1.1.0',...share});
  assert.equal(f.calls.length,0,'preview writes nothing');
  const applied=await call('cloud_apply',{schemaVersion:'1.0.0',previewId:preview.previewId});
  assert.match(applied.url,/mpsr_/,JSON.stringify(applied));
  assert.match(prompts[0],/public link/);
});

test('tool arguments, raw AI evidence and secrets in a results directory never leave it in any upload',async t=>{
  const f=await platform(t),dir=await directory(t,{'replay.jtl':jtl(),'test.yml':replay});
  const run=await miniperf(dir,['test.yml','-report','-o','settings.artifacts-dir=out'],{MAXOPERF_API_URL:f.origin});
  assert.equal(run.code,0,run.output);
  const results=join(dir,'out'),{report}=await localReportSource(results);
  const failure=JSON.parse((await readFile(join(results,'maxoperf-errors.ldjson'),'utf8')).split('\n')[0]);
  // What a journey with AI steps and tools leaves beside its results, plus a failure saved without redaction.
  await writeFile(join(results,'run-1.ai.ldjson'),JSON.stringify({prompt:'RAW-AI-PROMPT',completion:'RAW-AI-COMPLETION',toolCalls:[{name:'lookup',arguments:{customer:'TOOL-ARGUMENT'}}]})+'\n');
  await writeFile(join(results,'trace.json'),JSON.stringify({arguments:{customer:'TOOL-ARGUMENT'},observation:'RAW-AI-PROMPT'}));
  const captured=createEvidenceStore({path:join(results,'maxoperf-error-bodies.saved.json'),runnerId:'r',enabled:true});
  captured.record({scenario_id:failure.scenario_id,scenario_ref:failure.scenario_ref,executor:failure.executor,label_id:'lbl-saved',
    sample_label:failure.label,timestamp:1,duration_ms:1,response_code:'500',response_message:'captured',error_key:'500 captured',capture_source:'test',
    request:{method:'POST',url:'https://example.test/pay',headers:{'X-Trace':'HEADER-ONLY'},body:'REQUEST-ONLY'},response:{status:500,body:'upstream failed'}});
  await captured.finish();
  const file=join(results,'maxoperf-error-bodies.saved.json'),saved=JSON.parse(await readFile(file,'utf8'));
  for(const item of saved) {item.response_message='captured password=hunter2';item.response.body_text='upstream failed Bearer hunter2secret';}
  await writeFile(file,JSON.stringify(saved));
  const destination={origin:f.origin,account,project,name:'shop'},before=f.calls.length;
  await reportOperation(destination,token,{action:'evidence',value:results,apply:true});
  const sent=f.calls.slice(before);
  assert.equal(sent.length,1);
  assert.match(JSON.stringify(sent[0].body),/upstream failed/);
  const everything=JSON.stringify([f.calls.map(c=>c.body),f.batches.map(b=>b.raw)]);
  assert.doesNotMatch(everything,/RAW-AI|TOOL-ARGUMENT|HEADER-ONLY|REQUEST-ONLY|hunter2/);
});
test('live results leave the mean latency off a row whose requests did not all answer: the receiver takes no weight for it',async t=>{
  const f=await platform(t),run=await liveRun(t,f);
  const at=Math.floor(Date.now()/1000)*1000-3000;
  const sample={timestampMs:at,scenarioId:'checkout',scenarioRef:'checkout',executor:'k6',label:'checkout',sampleKind:'transaction'};
  await run.writer.add({...sample,elapsedMs:500,latencyMs:500,outcome:'passed'});
  await run.writer.add({...sample,elapsedMs:2,outcome:'failed_error_code',error:{code:'503',message:'refused'}});
  await run.writer.flushBefore(at+1000);
  await run.until(()=>f.batches.length>=1);
  await run.finish();
  const rows=f.batches.flatMap(b=>b.body.items).filter(row=>row.label==='checkout');
  assert.deepEqual(rows.map(row=>[row.outcome,row.avg_lt]),[['all',undefined],['passed',0.5],['failed_error_code',undefined]]);
});
