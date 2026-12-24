// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:https';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const bin = process.env.MINIPERF_TEST_HOSTED_ASSISTANT_BIN ?? fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const sessionId = '550e8400-e29b-41d4-a716-446655440000';
const accountId = 'acn-0000000001', runId = 'run-0000000002', projectId = 'prj-0000000003';
const at = '2026-03-01T04:05:06.789Z';
const authorPrompt = 'ramp to two\nAuthorization: Bearer private-prompt-value';
const diagnosis = {
  runId, scope:'run', runStatus:'completed', live:false, varioParentRunId:null,
  ai:{state:'ready',reason:null,model:'fixture',lastAnalyzedAt:at},
  verdict:{headline:'Two timeouts',summary:'Two samples timed out.',topActions:['Review timeout'],generatedAt:at,final:true},
  totals:{errors:2,entries:1,analyzed:1,analysisCap:20,truncated:false},timelineBucketSeconds:10,
  buckets:[{id:'other',label:'Other',count:2,share:1,entries:[{key:'e:detail',title:'Timeout',count:2,countUnit:'errors',firstSeenAt:at,lastSeenAt:at,
    analysis:{state:'ready',pass:'final',why:'Request timed out',fix:['Review timeout'],confidence:'high',analyzedAt:at,failureCode:null,evidence:{bodies:0,logLines:['PRIVATE_RAW_LOG']}}}]}],
};

test('hosted CLI uses the reviewed v1 operation over verified loopback TLS', {timeout:120_000}, async t => {
  const dir = await mkdtemp(join(tmpdir(),'hosted-assistant-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const cert = join(dir,'cert.pem'), key = join(dir,'key.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-sha256','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore'});
  const token = randomBytes(32).toString('hex'), share = 'mprs_rsl-0000000004_'+randomBytes(32).toString('base64url');
  const env = {PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, TMPDIR:dir, HOME:dir, NODE_EXTRA_CA_CERTS:cert, TEST_ACCESS:token, TEST_SHARE:share};
  const calls = [];
  let reply, held, disconnected;
  const server = createServer({cert:await readFile(cert),key:await readFile(key)},async (req,res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = raw && JSON.parse(raw);
    calls.push({path:req.url,method:req.method,auth:req.headers.authorization,account:req.headers['x-account-id'],body});
    if (held) { res.once('close',disconnected); held(); return; }
    const status = reply?.status ?? 200;
    const data = reply?.data ?? (body ? {
      surface:body.surface,aiSessionId:body.aiSessionId,object:{concurrency:2},sourceText:{text:body.text},
      warnings:[],usage:{inputTokens:16,outputTokens:4},latencyMs:23,
    } : diagnosis);
    res.writeHead(status,{'content-type':status >= 400 ? 'application/problem+json' : 'application/json',...reply?.headers});
    res.end(JSON.stringify(data));
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve=>server.close(resolve)); });
  const origin = 'https://127.0.0.1:'+server.address().port;
  const author = ['author','--origin',origin,'--account-id',accountId,'--session-id',sessionId,'--surface','load-profile.section','--project-id',projectId,'--prompt',authorPrompt,'--token-env','TEST_ACCESS'];
  const viewer = ['diagnose','--origin',origin,'--run-id',runId,'--token-env','TEST_ACCESS'];
  const shared = ['diagnose','--origin',origin,'--share-token-env','TEST_SHARE'];
  function start(args,environment=env) {
    const child = spawn(process.execPath,[bin,'assistant','hosted',...args],{cwd:dir,env:environment,stdio:['ignore','pipe','pipe']});
    let stdout='', stderr='';
    child.stdout.on('data',b=>stdout+=b); child.stderr.on('data',b=>stderr+=b);
    const done = once(child,'close').then(([code,signal]) => {
      for (const secret of [token,share,'private-prompt-value','PRIVATE_RAW_LOG']) assert.ok(!(stdout+stderr).includes(secret),'secret-free stdout/stderr');
      return {code,signal,stdout,stderr,rows:stdout.trim() ? stdout.trim().split('\n').map(s=>JSON.parse(s)) : []};
    });
    return {child,done};
  }
  async function review(args) {
    const before = calls.length;
    const run = await start(args).done;
    assert.equal(run.code,0,run.stderr);
    assert.equal(run.rows.length,1); assert.equal(run.rows[0].apiVersion,'v1');
    assert.equal(calls.length,before);
    return run.rows[0].preview;
  }
  const authorize = (args,preview) => [...args,'--send','--approve-digest',preview.digest];

  await t.test('rejects padded and JSON-escaped credentials before printing a hosted preview',async () => {
    // Comparing a raw token with serialized, trimmed text used to miss both forms.
    // Check both streams and the request count, including a diagnosis with the key in its origin.
    const before=calls.length;
    for (const credential of [' '+token+' ',token+'"\\suffix']) {
      const args=author.map(x=>x===authorPrompt?credential:x);
      for (const extra of [[],['--send','--approve-digest','unreviewed']]) {
        const run=await start([...args,...extra],{...env,TEST_ACCESS:credential}).done;
        assert.equal(run.code,1);
        assert.equal(run.stdout,'');
        assert.match(run.stderr,/Hosted authentication|Hosted preview/);
      }
    }
    const run=await start(viewer.map(x=>x===origin?'https://'+token+'.example.test':x)).done;
    assert.equal(run.code,1);
    assert.equal(run.stdout,'');
    assert.match(run.stderr,/Hosted preview/);
    assert.equal(calls.length,before);
  });

  await t.test('author preview binds the scoped redacted payload and sends one authenticated conversion',async () => {
    const p = await review(author);
    assert.equal(p.request.method,'POST');
    assert.deepEqual(p.request.body,{surface:'load-profile.section',aiSessionId:sessionId,text:'ramp to two\nAuthorization: [REDACTED]',context:{projectId}});
    const run = await start(authorize(author,p)).done;
    assert.equal(run.code,0,run.stderr); assert.equal(calls.length,1);
    assert.deepEqual(calls[0],{path:'/v1/ai-intent/convert',method:'POST',auth:'Bearer '+token,account:accountId,body:p.request.body});
    assert.deepEqual(run.rows[1].result.usage,{inputTokens:16,outputTokens:4});
    assert.equal(run.rows[1].result.object.concurrency,2); assert.equal(run.rows[1].result.latencyMs,23);
  });
  await t.test('stale scope, missing auth, unsupported options and invalid anchors cause zero requests',async () => {
    const before = calls.length, p = await review(author);
    for (const args of [
      authorize(author.map(x=>x===projectId?'prj-eeeeeeeeee':x),p),
      authorize(author.map(x=>x===accountId?'acn-eeeeeeeeee':x),p),
      authorize(author.map(x=>x==='TEST_ACCESS'?'UNSET_CREDENTIAL':x),p),
      [...author,'--file','private.yml'],[...author,'--test-id','tst-0000000001'],
      author.map(x=>x==='load-profile.section'?'schedule.cron':x),
      author.map(x=>x===sessionId?'invalid':x),author.map(x=>x===authorPrompt?token:x),
      [...shared,'--token-env','TEST_ACCESS'],
    ]) assert.equal((await start(args).done).code,1);
    assert.equal(calls.length,before);
  });
  await t.test('viewer diagnosis keeps timestamps and pending state and discloses analysis-on-open',async () => {
    const p = await review(viewer);
    assert.match(p.request.effect,/background analysis/);
    const run = await start(authorize(viewer,p)).done;
    assert.equal(run.code,0,run.stderr);
    assert.deepEqual(calls.at(-1),{method:'GET',path:'/v1/runs/'+runId+'/root-cause',auth:'Bearer '+token,account:undefined,body:''});
    const result = run.rows[1].result;
    assert.equal(result.verdict.generatedAt,at); assert.equal(result.ai.lastAnalyzedAt,at);
    assert.deepEqual(result.buckets[0].entries[0].analysis.fix,['Review timeout']);
    reply={data:{...diagnosis,verdict:null,ai:{...diagnosis.ai,state:'analyzing',lastAnalyzedAt:null}}};
    const pending = await start(authorize(viewer,p)).done;
    assert.equal(pending.code,0,pending.stderr); assert.equal(pending.rows[1].result.verdict,null);
    assert.equal(pending.rows[1].result.ai.state,'analyzing'); reply=undefined;
  });
  await t.test('shared diagnosis binds the secret without printing it and sends no bearer or account',async () => {
    const p=await review(shared);
    assert.equal(p.request.shareId,'rsl-0000000004'); assert.match(p.request.effect,/never requests analysis/);
    const before=calls.length;
    assert.equal((await start(authorize(shared,p),{...env,TEST_SHARE:share+'a'}).done).code,1);
    assert.equal(calls.length,before);
    const run=await start(authorize(shared,p)).done;
    assert.equal(run.code,0,run.stderr);
    assert.deepEqual(calls.at(-1),{method:'GET',path:'/v1/public/runs/'+share+'/root-cause',auth:undefined,account:undefined,body:''});
  });
  await t.test('HTTP refusals, malformed identity, invalid dates, secret echoes and redirects fail closed',async () => {
    const p = await review(viewer), before=calls.length;
    const cases=[
      {status:403,data:{code:'FORBIDDEN',detail:token},match:/403 \(FORBIDDEN\)/},
      {status:422,data:{code:'ROOT_CAUSE_UNSUPPORTED_RUN'},match:/422 \(ROOT_CAUSE_UNSUPPORTED_RUN\)/},
      {data:{...diagnosis,runId:'run-0000000099'},match:/Invalid hosted diagnosis/},
      {data:{...diagnosis,verdict:{...diagnosis.verdict,generatedAt:'yesterday'}},match:/Invalid hosted diagnosis/},
      {data:{...diagnosis,verdict:{...diagnosis.verdict,headline:token}},match:/Invalid hosted response/},
      {status:302,headers:{location:origin+'/redirect-target'},match:/Hosted request failed/},
    ];
    for (const item of cases) {
      reply=item;
      const run=await start(authorize(viewer,p)).done;
      assert.equal(run.code,1); assert.match(run.stderr,item.match); assert.equal(run.rows.length,1);
    }
    const authorPreview = await review(author);
    reply = {status:402,data:{code:'AI_QUOTA_EXCEEDED',detail:token}};
    const denied = await start(authorize(author,authorPreview)).done;
    assert.equal(denied.code,1); assert.match(denied.stderr,/402 \(AI_QUOTA_EXCEEDED\)/);
    assert.equal(calls.length,before+cases.length+1);
    assert.ok(!calls.some(c=>c.path==='/redirect-target')); reply=undefined;
  });
  await t.test('interrupting a held request closes the TLS connection without retry',async () => {
    const p=await review(viewer), before=calls.length;
    const received = new Promise(resolve=>{held=resolve;}), closed=new Promise(resolve=>{disconnected=resolve;});
    const {child,done}=start(authorize(viewer,p));
    try {
      await Promise.race([received,done.then(r=>{throw new Error(r.stderr || 'early exit');})]);
      child.kill('SIGINT');
      const run=await done;
      if (process.platform !== 'win32') { assert.equal(run.code,1); assert.match(run.stderr,/interrupted/); }
      await closed; assert.equal(calls.length,before+1);
    } finally { held=undefined; child.kill(); }
  });
});

// feature: cliFlags/endpoint cliFlags/mode
test('BYO CLI sends a pinned preview only to the reviewed TLS endpoint',{timeout:45000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'byo-assistant-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cert=join(dir,'cert.pem'),key=join(dir,'key.pem');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-sha256','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{stdio:'ignore'});
  const apiKey=randomBytes(32).toString('hex'),calls=[];
  const server=createServer({cert:await readFile(cert),key:await readFile(key)},async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    calls.push({path:req.url,authorized:req.headers.authorization==='Bearer '+apiKey,body:JSON.parse(body)});
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end('data: {"choices":[{"delta":{"content":"reviewed"}}]}\n\ndata: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='https://127.0.0.1:'+server.address().port;
  const invoke=async(path,digest,from=base)=>{
    const child=spawn(process.execPath,[bin,'assistant','author','--mode','byo','--endpoint',from+path,
      '--api-key-env','FIXTURE_KEY','--model','fixture','--prompt',authorPrompt,
      ...(digest?['--send','--approve-digest',digest]:[])],{cwd:dir,env:{
        PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TMPDIR:dir,HOME:dir,
        NODE_EXTRA_CA_CERTS:cert,FIXTURE_KEY:apiKey},stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';
    child.stdout.on('data',chunk=>stdout+=chunk);
    child.stderr.on('data',chunk=>stderr+=chunk);
    const [code]=await once(child,'close');
    assert.ok(!(stdout+stderr).includes(apiKey));
    assert.doesNotMatch(stdout+stderr,/private-prompt-value/);
    return {code,stdout};
  };
  const {preview}=JSON.parse((await invoke('/v1')).stdout);
  assert.equal(preview.request.mode,'byo');
  assert.equal((await invoke('/v1',undefined,'http://127.0.0.1:1')).code,1,'only a local model may use plain HTTP');
  assert.equal((await invoke('/other',preview.digest)).code,1);
  assert.deepEqual(calls,[]);
  const result=await invoke('/v1',preview.digest);
  assert.equal(result.code,0);
  assert.equal(result.stdout.trim().split('\n').at(-1),'reviewed');
  assert.deepEqual(calls,[{path:'/v1/chat/completions',authorized:true,body:{
    model:'fixture',messages:preview.request.messages,stream:true}}]);
});
