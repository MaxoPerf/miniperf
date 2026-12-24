// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {ReadBuffer,serializeMessage} from '@modelcontextprotocol/sdk/shared/stdio.js';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from './mcp-client.mjs';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';

const cli=resolve('dist/cli.js'), schemaVersion='1.0.0';
const posixGroup=process.platform==='linux'||process.platform==='darwin';
async function until(get,test,timeout=15000) {
  const end=Date.now()+timeout;
  while(Date.now()<end){const value=await get();if(test(value))return value;await delay(60);}
  throw Error('Timed out waiting for observed state');
}
// The SDK's default transport can escalate to signals on close. This client also exposes pure stdin EOF.
function eofTransport(options) {
  let child;
  const reader=new ReadBuffer();
  return {
    get pid(){return child.pid;},
    async start(){
      child=spawn(options.command,options.args,{cwd:options.cwd,env:options.env,stdio:['pipe','pipe','ignore']});
      child.on('error',error=>this.onerror?.(error));
      child.once('close',()=>this.onclose?.());
      child.stdout.on('data',bytes=>{
        reader.append(bytes);let message;
        while((message=reader.readMessage())!==null)this.onmessage?.(message);
      });
      await once(child,'spawn');
    },
    async send(message){child.stdin.write(serializeMessage(message));},
    endInput(){child.stdin.end();},
    async close(){if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');},
  };
}
async function connect(t,workspace,origin,decide,tmp,flags=[]) {
  const client=new Client({name:'operator-test-client',version:'1'},{capabilities:{elicitation:{form:{}}}});
  client.setRequestHandler(ElicitRequestSchema,async prompt=>await decide(prompt.params.message)?{action:'accept',content:{confirm:true}}:{action:'decline'});
  const options={command:process.execPath,args:[cli,'mcp','--workspace',workspace,...flags,...(origin?['--allow-local-run',origin]:[])],cwd:workspace,stderr:'pipe',
    env:{PATH:process.env.PATH,...(process.env.MINIPERF_K6_PATH&&{MINIPERF_K6_PATH:process.env.MINIPERF_K6_PATH}),...(tmp&&{TMPDIR:tmp})}};
  // The stripped stdio environment left Chrome's font cache at /.cache.
  // Keep browser state writable and scoped to the disposable fixture.
  if(flags.includes('--allow-browser-debug')||origin)options.env.HOME=workspace;
  const transport=tmp?eofTransport(options):new StdioClientTransport(options);
  await client.connect(transport);
  t.after(()=>client.close());
  function call(name,args){return client.callTool({name,arguments:{schemaVersion,...args}});}
  return {client,endInput:()=>transport.endInput(),pid:transport.pid,call,async ok(name,args){const reply=await call(name,args);assert.ok(!reply.isError,JSON.stringify(reply.content));assert.deepEqual(reply.structuredContent,JSON.parse(reply.content[0].text));return reply.structuredContent;},
    async denied(name,args){const reply=await call(name,args);assert.equal(reply.isError,true,JSON.stringify(reply));return reply.content[0].text;}};
}

// feature: cliFlags/allow-local-run
test('operator tools require explicit stdio opt-in and publish versioned tool inputs and outputs',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mcp-opt-in-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const plain=await connect(t,dir,null,()=>false);
  assert.ok(!(await plain.client.listTools()).tools.some(tool=>tool.name==='run_start'));
  const {parseMcpOptions}=await import('../dist/mcp.js');
  assert.throws(()=>parseMcpOptions(['--allow-local-run','http://127.0.0.1:49123']),/explicit --workspace/);
  if(!posixGroup)return;
  const {client}=await connect(t,dir,'http://127.0.0.1:49123',()=>false);
  const caps=JSON.parse((await client.readResource({uri:'miniperf://capabilities'})).contents[0].text);
  assert.equal(caps.trafficControl,true);
  const names=(await client.listTools()).tools.filter(tool=>tool.name.startsWith('run_'));
  assert.deepEqual(names.map(k=>k.name).sort(),['run_cancel','run_control','run_review','run_start','run_status']);
  for(const tool of names){assert.ok(tool.inputSchema.required.includes('schemaVersion'));assert.ok(tool.outputSchema.required.includes('schemaVersion'));}
});

test('operator drives a finite native cohort only after exact approval and observes independently held requests', {skip:!process.env.MINIPERF_K6_PATH||!posixGroup,timeout:85000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mcp-operator-')), other=await mkdtemp(join(tmpdir(),'mcp-other-'));
  t.after(()=>Promise.all([dir,other].map(d=>rm(d,{recursive:true,force:true}))));
  let count=0;const held=[];
  const target=createServer((req,res)=>{assert.equal(req.url,'/work');count++;held.push(res);});
  target.listen(0,'127.0.0.1');await once(target,'listening');
  t.after(()=>{target.closeAllConnections();return new Promise(r=>target.close(r));});
  const origin='http://127.0.0.1:'+target.address().port;
  const path='run.yml',config='execution:\n  - executor: k6\n    scenario: smoke\n    iterations: 6\n    concurrency: 1\n    cohort-control: {max-vus: 2}\nscenarios:\n  smoke:\n    requests: ["'+origin+'/work"]\n';
  await writeFile(join(dir,path),config);
  let approval=false, action=()=>{};
  const prompts=[];
  const peer=await connect(t,dir,origin,async text=>{prompts.push(text);await action();return approval;});
  const foreign=await connect(t,other,origin,()=>{throw Error('foreign session received elicitation');});
  const review=async()=>{const p=await peer.ok('run_review',{path});assert.deepEqual(p.plan.targets,[origin+'/work']);return {reviewId:p.reviewId,planDigest:p.plan.planDigest};};
  const first=await review();await peer.denied('run_start',first);await peer.denied('run_start',first);
  let start=await review();await foreign.denied('run_start',start);
  approval=true;action=()=>writeFile(join(dir,path),config+'# edited after review\n');await peer.denied('run_start',start);action=()=>{};
  assert.equal(count,0);
  start=await review();const run=await peer.ok('run_start',start);
  const scope={runId:run.runId,planDigest:start.planDigest};
  assert.equal((await peer.ok('run_start',start)).runId,run.runId);
  const status=()=>peer.ok('run_status',scope);
  await foreign.denied('run_status',scope);await peer.denied('run_status',{...scope,planDigest:'sha256:'+'0'.repeat(64)});
  const firstStatus=await until(status,s=>s.actor?.busy===1&&count===1);
  assert.equal(firstStatus.actor.target,1);assert.equal(firstStatus.actor.revision,0);
  const binding=s=>({...scope,actorId:s.actor.actorId,registrationId:s.actor.registrationId,expectedRevision:s.actor.revision});
  let widget=binding(firstStatus);const before=prompts.length;
  await peer.denied('run_control',{...widget,target:3});await foreign.denied('run_control',{...widget,target:2});
  await peer.denied('run_control',{...widget,registrationId:'wrong',target:2});assert.equal(prompts.length,before);
  approval=false;await peer.denied('run_control',{...widget,target:2});assert.equal((await status()).actor.revision,0);assert.equal(count,1);
  approval=true;
  const waiting=Promise.withResolvers(),release=Promise.withResolvers();let firstForm=true;
  action=async()=>{if(firstForm){firstForm=false;waiting.resolve();await release.promise;}};
  const pending=peer.denied('run_control',{...widget,target:2});
  await waiting.promise;
  let changed;
  try {changed=await peer.ok('run_control',{...widget,target:2});}
  finally {release.resolve();action=()=>{};}
  assert.match(await pending,/revision/);
  assert.equal(changed.receipt.status,'applied');assert.equal(changed.receipt.revision,1);
  const next=await until(status,s=>s.actor?.busy===2&&count===2);assert.equal(next.actor.target,2);
  await peer.denied('run_control',{...widget,target:1});await peer.denied('run_cancel',widget);
  widget=binding(next);approval=false;await peer.denied('run_cancel',widget);
  assert.equal((await status()).actor.revision,1);assert.equal(count,2);
  approval=true;const stopping=peer.ok('run_cancel',widget);
  await until(status,s=>s.actor?.target===0&&s.actor?.revision===2);
  for(const res of held)res.end('ok');
  const stopped=await stopping;assert.equal(stopped.receipt.status,'applied');
  const finished=await until(status,s=>s.state==='exited');assert.equal(finished.exitCode,0);assert.equal(count,2);
  assert.ok(prompts.every(msg=>msg.includes(origin+'/work')&&msg.includes('sha256:')&&msg.includes(dir)));
});

test('stdio EOF stops a held native run, removes IPC state and leaves reconnect without its authority',
    {skip:!process.env.MINIPERF_K6_PATH||process.platform!=='linux',timeout:45000}, async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mcp-eof-')),tmp=await mkdtemp('/tmp/mp-t-');
  t.after(()=>rm(tmp,{recursive:true,force:true}));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let hits=0,closed=false;
  const target=createServer((_req,res)=>{hits++;res.on('close',()=>{closed=true;});});
  target.listen(0,'127.0.0.1');await once(target,'listening');
  t.after(()=>{target.closeAllConnections();return new Promise(r=>target.close(r));});
  const origin='http://127.0.0.1:'+target.address().port;
  const path='run.yml';
  await writeFile(join(dir,path),JSON.stringify({execution:[{executor:'k6',scenario:'smoke',iterations:5,concurrency:1,'cohort-control':{'max-vus':2}}],
    scenarios:{smoke:{requests:[origin+'/held']}}}));
  const peer=await connect(t,dir,origin,()=>true,tmp);
  const review=await peer.ok('run_review',{path});
  const start={reviewId:review.reviewId,planDigest:review.plan.planDigest};
  const run=await peer.ok('run_start',start);const scope={runId:run.runId,planDigest:start.planDigest};
  const active=await until(()=>peer.ok('run_status',scope),s=>s.actor?.busy===1&&hits===1);
  const childPids=async pid=>(await readFile('/proc/'+pid+'/task/'+pid+'/children','utf8')).trim().split(/\s+/).filter(Boolean).map(Number);
  const [runner]=await childPids(peer.pid);assert.ok(runner);
  const descendants=await childPids(runner);assert.ok(descendants.length);
  const state=(await readdir(tmp)).filter(name=>name.startsWith('mp-run-'));assert.equal(state.length,1);
  peer.endInput();
  await until(async()=>{for(const pid of [peer.pid,runner,...descendants]){try{process.kill(pid,0);return false;}catch(e){if(e.code!=='ESRCH')throw e;}}return closed;},v=>v);
  assert.deepEqual((await readdir(tmp)).filter(name=>name.startsWith('mp-run-')),[]);
  const newPeer=await connect(t,dir,origin,()=>{throw Error('reconnect elicitation for a previous run');},tmp);
  assert.ok((await newPeer.client.listTools()).tools.some(tool=>tool.name==='run_status'));
  await newPeer.denied('run_start',start);await newPeer.denied('run_status',scope);
  await newPeer.denied('run_cancel',{...scope,actorId:active.actor.actorId,registrationId:active.actor.registrationId,expectedRevision:active.actor.revision});
  assert.equal((await newPeer.ok('run_review',{path})).plan.planDigest,start.planDigest);
  assert.equal(hits,1);
});

// feature: mcpTools/journey_debug
test('journey debug runs only the approved GET projection and reports failed steps without bodies', {skip:!posixGroup},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-debug-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const seen=[];
  const target=createServer((req,res)=>{
    seen.push([req.url,req.headers.cookie]);
    if(req.url==='/start') res.writeHead(302,{Location:'/forbidden','Set-Cookie':'token=private'});
    else if(req.url==='/retry')res.writeHead(seen.filter(([path])=>path==='/retry').length===1?503:200);
    else res.writeHead(404);
    res.end('private response');
  });
  target.listen(0,'127.0.0.1');await once(target,'listening');
  t.after(()=>{target.closeAllConnections();target.close();});
  const origin='http://127.0.0.1:'+target.address().port;
  const path='debug.yaml';
  const save=(...steps)=>writeFile(join(dir,path),JSON.stringify({scenarios:{debug:{steps}}}));
  const first={request:{url:origin+'/start',status:302}};
  const second={request:{url:origin+'/missing',status:200}};
  let approved=false,edit=false,review='';
  const {call,denied}=await connect(t,dir,origin,async message=>{
    review=message;
    assert.match(message,/without redirects/);
    if(edit) await save(first);
    return approved;
  });
  await save(first,second);
  await denied('journey_debug',{path});
  approved=edit=true;
  assert.match(await denied('journey_debug',{path}),/changed/);
  edit=false;
  for(const unsafe of [{go:origin},{call:'unsafe.fn'},{request:{url:origin+'/start',method:'POST'}},{request:{url:'https://example.test/'}}]){
    await save(first,unsafe);
    await denied('journey_debug',{path});
  }
  assert.equal(seen.length,0);
  await save(first,second,first);
  const result=await call('journey_debug',{path});
  assert.ok(!result.isError,JSON.stringify(result.content));
  const report=JSON.parse(result.content[0].text);
  assert.equal(report.failedStep,2);
  assert.equal(report.passed,false);
  assert.equal(report.samples[0].responseCode,'302');
  assert.doesNotMatch(JSON.stringify(report),/private/);
  assert.deepEqual(seen,[['/start',undefined],['/missing',undefined]]);
  await save(first,{request:{...second.request,status:404}});
  const passed=JSON.parse((await call('journey_debug',{path})).content[0].text);
  assert.equal(passed.passed,true);
  assert.deepEqual(passed.samples.map(s=>s.responseCode),['302','404']);
  const retry={request:{url:origin+'/retry',status:200,retry:{attempts:3,'delay-ms':10,statuses:[503]}}};
  await save(retry,retry,retry,retry);
  await denied('journey_debug',{path});
  await save(retry);
  approved=false;
  await denied('journey_debug',{path});
  assert.match(review,/"maxRequests":3/);
  assert.match(review,/"delayMs":10/);
  assert.match(review,/"statuses":\[503\]/);
  assert.equal(seen.length,4);
  approved=true;
  const recovered=JSON.parse((await call('journey_debug',{path})).content[0].text);
  assert.equal(recovered.passed,true);
  assert.deepEqual(seen.slice(4),[['/retry',undefined],['/retry',undefined]]);
});

// feature: cliFlags/allow-browser-debug
test('browser debug binds consent and revisions, pauses in a mixed native journey, and closes on EOF',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:60000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-fixture-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let release;
  const seen=[];
  const target=createServer((req,res)=>{
    seen.push([req.method,req.url,req.headers.cookie]);
    res.setHeader('Set-Cookie','key=never');
    if(req.url==='/page')return res.end('<img src="/extra"><script>fetch("/js")</script><details><summary>Open</summary><p>private-name</p></details><input disabled value="private-input"><private-tag id="private-id"></private-tag>'+'<br>'.repeat(150));
    if(req.url==='/busy'&&seen.filter(([,url])=>url==='/busy').length===1)return res.writeHead(503).end();
    if(req.url==='/wait'){release=()=>res.end();return;}
    if(req.url==='/redirect'){res.writeHead(302,{location:'/extra'});return res.end();}
    res.end(JSON.stringify({name:'private-name'}));
  });
  target.listen(0,'127.0.0.1');await once(target,'listening');
  t.after(()=>{target.closeAllConnections();target.close();});
  const origin='http://127.0.0.1:'+target.address().port;
  const {parseMcpOptions}=await import('../dist/mcp.js');
  assert.throws(()=>parseMcpOptions(['--allow-browser-debug',origin]),/explicit --workspace/);
  const local=await connect(t,dir,origin,()=>true);
  assert.ok(!(await local.client.listTools()).tools.some(tool=>['journey_debug_start','journey_debug_snapshot'].includes(tool.name)));
  const path='run.yaml';
  const save=steps=>writeFile(join(dir,path),JSON.stringify({scenarios:{fixture:{steps}}}));
  const request={request:{url:origin+'/api',extract:{reader:'$.name'}}};
  const go={go:origin+'/page'};
  const steps=[request,go,{click:{css:'summary'}},{storeText:{css:'p'},save:'label'},
    {assertText:{locators:[{by:'css',value:'#missing'},{by:'css',value:'p'}],expected:'${reader}'}}];
  const prompts=[];
  let consent=false,change=false;
  const {ok,denied,endInput,pid}=await connect(t,dir,null,async message=>{
    prompts.push(message);
    if(change)await save([go]);
    return consent;
  },dir,['--allow-browser-debug',origin]);
  const start='journey_debug_start',control='journey_debug_control',status='journey_debug_status';
  for(const bad of [{go:origin+'/x?a=1'},{go:'http://example.test/'},{use:'file.yaml'},{call:'exec'},
    {request:{url:origin+'/api',method:'POST'}},{assertText:{css:'p',expected:'${env.TOKEN}'}}]){
    await save([go,bad]);
    assert.match(await denied(start,{path}),/Expected one/);
  }
  assert.equal(prompts.length,0);
  await save(steps);
  assert.match(await denied(start,{path}),/declined/);
  consent=change=true;
  assert.match(await denied(start,{path}),/changed/);
  change=false;
  await save(steps);
  let current=await ok(start,{path});
  const command=(command,{sessionId,revision}=current)=>({command,sessionId,revision});
  const send=async name=>current=await ok(control,command(name));
  const wait=async state=>{
    current=await until(()=>ok(status,{sessionId:current.sessionId}),s=>[state,'failed','cancelled','passed'].includes(s.state),25000);
    assert.equal(current.state,state,JSON.stringify({current,pageRequests:seen.filter(([,url])=>url==='/page').length}));
    assert.doesNotMatch(JSON.stringify(current),/private-name/);
  };
  assert.deepEqual(seen,[]);
  assert.equal(current.state,'paused');
  await denied(start,{path});
  const view=({sessionId,revision}=current)=>({sessionId,revision});
  const inspect='journey_debug_snapshot';
  assert.match(await denied(inspect,view()),/paused browser/);
  const first=current;
  await send('step');
  await denied(control,command('step',first));
  await wait('paused');
  assert.equal(current.step,2);
  assert.deepEqual(current.variables,[{name:'reader',type:'string'}]);
  await send('step');await wait('paused');
  assert.equal(current.matches,1);
  assert.equal(current.action,'click');
  await denied(inspect,view(first));
  const paused=view();
  const before=await ok(inspect,paused);
  assert.equal(before.step,3);
  assert.equal(before.truncated,true);
  assert.equal(before.nodes.length,128);
  assert.doesNotMatch(JSON.stringify(before),/private|Open|page|extra/);
  assert.deepEqual(before.nodes.filter(n=>n.target).map(n=>n.tag),['summary']);
  assert.equal(before.nodes.find(n=>n.tag==='p').visible,false);
  assert.equal(before.nodes.find(n=>n.tag==='input').disabled,true);
  assert.equal(before.nodes.find(n=>n.tag==='details').expanded,false);
  await send('step');await wait('paused');
  await denied(inspect,paused);
  const after=await ok(inspect,view());
  assert.equal(after.nodes.find(n=>n.tag==='details').expanded,true);
  assert.ok(after.nodes.some(n=>n.target&&n.visible&&n.tag==='p'));
  await send('resume');await wait('passed');
  await denied(inspect,view());
  assert.equal(current.samples.length,5);
  assert.deepEqual(current.variables.map(v=>v.name),['reader','label']);
  assert.deepEqual(seen,[['GET','/api',undefined],['GET','/page',undefined]]);
  // One reviewed intent can contain two separately inspectable text checks.
  const checks=[
    {id:'heading','assert-text':{locators:[{by:'id',value:'missing'},{by:'css',value:'summary'}],expected:'Open'}},
    {id:'reader',assertText:{locators:[{by:'id',value:'private-id'},{by:'css',value:'summary'}],expected:''}}
  ];
  const pinned=compiled=>({id:'confirmed',ai:{mode:'compiled',action:'assert',instruction:'Check both labels',compiled}});
  const beforeApproval=prompts.length;
  for(const invalid of [pinned([]),pinned([checks[0],checks[0]]),pinned([{click:{css:'summary'}}]),
    pinned([{assertText:{css:'p',expected:'${env.TOKEN}'}}]),pinned([{assertText:{css:'p',expected:'x'}}].flatMap(x=>Array(20).fill(x))),
    {ai:{mode:'compiled',action:'act',instruction:'Open',compiled:[{go:'https://example.test/'}]}}]){
    await save([go,invalid]);
    assert.match(await denied(start,{path}),/Expected one/);
  }
  assert.equal(prompts.length,beforeApproval);
  await save([go,{id:'confirmed',ai:{instruction:'Check both labels',compiled:checks}}]);
  current=await ok(start,{path});
  assert.equal(current.total,3);
  assert.match(prompts.at(-1),/heading/);
  await send('step');await wait('paused');
  assert.equal(current.action,'assertText');
  assert.deepEqual((await ok(inspect,view())).nodes.filter(n=>n.target).map(n=>n.tag),['summary']);
  await send('step');await wait('paused');
  assert.equal(current.step,3);
  assert.equal(current.matches,1);
  assert.deepEqual((await ok(inspect,view())).nodes.filter(n=>n.target).map(n=>n.tag),['other']);
  await send('step');await wait('passed');
  assert.equal(current.samples.length,3);
  assert.deepEqual(seen.slice(2),[['GET','/page',undefined]]);
  // A mismatch on the first present locator cannot fall through to passing text.
  await save([go,pinned([checks[0],{assertText:{...checks[1].assertText,expected:'Open'}}])]);
  current=await ok(start,{path});
  await send('resume');await wait('failed');
  assert.equal(current.step,3);
  assert.deepEqual(current.samples.map(x=>x.outcome),['passed','passed','failed_assertion']);
  await save([{go:origin+'/redirect'}]);
  current=await ok(start,{path});
  await denied(status,{sessionId:first.sessionId});
  await send('resume');await wait('failed');
  assert.equal(seen.at(-1)[1],'/redirect');
  const busy={request:{...request.request,url:origin+'/busy',retry:{attempts:3,'delay-ms':10,statuses:[503]}}};
  await save(Array(7).fill(busy));
  const approvals=prompts.length;
  assert.match(await denied(start,{path}),/Expected one/);
  assert.equal(prompts.length,approvals);
  await save([busy,go]);
  current=await ok(start,{path});
  assert.match(prompts.at(-1),/"maxStepAttempts":4/);
  assert.match(prompts.at(-1),/"delayMs":10/);
  await send('step');await wait('paused');
  assert.equal(current.step,2);
  assert.deepEqual(current.variables,[{name:'reader',type:'string'}]);
  assert.deepEqual(seen.slice(-2),[['GET','/busy',undefined],['GET','/busy',undefined]]);
  await send('cancel');
  await save([{request:{url:origin+'/wait'}},request]);
  current=await ok(start,{path});
  await send('resume');
  await until(()=>release,Boolean);
  await send('pause');release();
  await wait('paused');
  assert.equal(current.step,2);
  await send('cancel');
  assert.equal(current.state,'cancelled');
  await save([go,request]);
  current=await ok(start,{path});
  await send('step');await wait('paused');
  endInput();
  await until(()=>{try{process.kill(pid,0);return false;}catch{return true;}},Boolean);
  assert.equal(seen.at(-1)[1],'/page');
  assert.deepEqual((await readdir(dir)).filter(n=>n.startsWith('mp-step-')),[]);
});

// feature: mcpTools/journey_debug_control mcpTools/journey_debug_snapshot mcpTools/journey_debug_start mcpTools/journey_debug_status
// feature: cliFlags/allow-browser-scripts cliFlags/debug-asset
test('scripted browser debug executes reviewed assets offline and blocks unlisted traffic',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:60000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-script-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const seen=[];
  const target=createServer((req,res)=>{
    seen.push([req.method,req.url,req.headers.cookie,req.headers.authorization]);
    if(req.url==='/app')return res.end(`<button>Load</button><p>waiting</p><img src="/extra">
      <script src="/other.js"></script><script src="/app.js"></script>`);
    if(req.url==='/app.js'){
      res.setHeader('content-type','text/javascript');
      return res.end(`document.createTreeWalker=()=>{throw Error('page instrumentation')};
        const button=document.querySelector('button');
        button.onclick=async()=>{
          await Promise.allSettled([fetch('/unexpected'),fetch('/data.json?query=x'),
            fetch('/data.json',{method:'POST'}),fetch('/data.json',{headers:{authorization:'Bearer fixture'}})]);
          const value=await (await fetch('/data.json')).json();
          document.querySelector('p').textContent=value.name;
          button.disabled=true;
        }`);
    }
    if(req.url==='/data.json'){
      res.setHeader('content-type','application/json');
      return res.end('{"name":"private-result"}');
    }
    if(req.url==='/redirect.js'){res.writeHead(302,{location:'/other.js'});return res.end();}
    res.writeHead(404);res.end();
  });
  target.listen(0,'127.0.0.1');await once(target,'listening');
  t.after(()=>{target.closeAllConnections();target.close();});
  const origin='http://127.0.0.1:'+target.address().port;
  const {parseMcpOptions}=await import('../dist/mcp.js');
  const scope=['--workspace',dir,'--allow-browser-debug',origin];
  assert.throws(()=>parseMcpOptions(['--workspace',dir,'--allow-browser-scripts']));
  assert.throws(()=>parseMcpOptions([...scope,'--debug-asset','/app.js']));
  for(const path of ['//example.com/a.js','/../app.js','/app.js?q=1','https://other.invalid/app.js','/x.html'])
    assert.throws(()=>parseMcpOptions([...scope,'--allow-browser-scripts','--debug-asset',path]));
  const steps=[{go:origin+'/app'},{click:{css:'button'}},{assertText:{css:'p',expected:'private-result'}}];
  await writeFile(join(dir,'app.yaml'),JSON.stringify({scenarios:{app:{steps}}}));
  const flags=['--allow-browser-debug',origin,'--allow-browser-scripts','--debug-asset','/app.js','--debug-asset','/data.json'];
  let approve=false;
  const peer=await connect(t,dir,null,message=>{
    assert.match(message,/JavaScript/);assert.match(message,/app\.js/);assert.match(message,/data\.json/);
    return approve;
  },dir,flags);
  const start='journey_debug_start',path='app.yaml';
  assert.match(await peer.denied(start,{path}),/declined/);
  approve=true;
  const initial=await peer.ok(start,{path});
  assert.equal(initial.state,'paused');assert.deepEqual(seen,[]);
  const sessionId=initial.sessionId;
  async function step(state,command,expected){
    await peer.ok('journey_debug_control',{sessionId,revision:state.revision,command});
    const result=await until(()=>peer.ok('journey_debug_status',{sessionId}),s=>!['pausing','running'].includes(s.state));
    assert.equal(result.state,expected,JSON.stringify(result));
    assert.doesNotMatch(JSON.stringify(result),/private-result/);
    return result;
  }
  const opened=await step(initial,'step','paused');
  const clicked=await step(opened,'step','paused');
  const snapshot=await peer.ok('journey_debug_snapshot',{sessionId,revision:clicked.revision});
  assert.doesNotMatch(JSON.stringify(snapshot),/private-result|Bearer|unexpected/);
  assert.equal(snapshot.nodes.find(n=>n.tag==='button').disabled,true);
  await step(clicked,'resume','passed');
  assert.deepEqual(seen.map(r=>r[1]).sort(),['/app','/app.js','/data.json']);
  assert.ok(seen.every(([method,,cookie,auth])=>method==='GET'&&!cookie&&!auth));
  const redirect=await connect(t,dir,null,()=>true,dir,[...flags,'--debug-asset','/redirect.js']);
  const run=await redirect.ok(start,{path});
  await redirect.ok('journey_debug_control',{sessionId:run.sessionId,revision:run.revision,command:'resume'});
  const ended=await until(()=>redirect.ok('journey_debug_status',{sessionId:run.sessionId}),s=>s.state==='failed'||s.state==='passed');
  assert.equal(ended.state,'failed');
  assert.ok(seen.some(row=>row[1]==='/redirect.js'));
  assert.ok(!seen.some(row=>row[1]==='/other.js'));
});

test('scripted browser example reads cached data and fails without its reviewed JSON asset',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:60000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-interactive-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const fixture=spawn(process.execPath,[resolve('examples/api/journey/debug-fixture.mjs'),'0'],
    {stdio:['ignore','pipe','inherit']});
  const exit=once(fixture,'exit');
  t.after(async()=>{fixture.kill();await exit;});
  let log='';
  fixture.stdout.on('data',data=>{log+=data;});
  const origin=await until(()=>log.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)\n/)?.[1],Boolean);
  const path='debug-interactive.yaml';
  const example=await readFile(join('examples/api/journey',path),'utf8');
  await writeFile(join(dir,path),example.replace('http://127.0.0.1:8080',origin));
  for(const includeData of [true,false]){
    const flags=['--allow-browser-debug',origin,'--allow-browser-scripts','--debug-asset','/profile.js'];
    if(includeData)flags.push('--debug-asset','/user.json');
    const peer=await connect(t,dir,null,()=>true,dir,flags);
    const {sessionId,revision}=await peer.ok('journey_debug_start',{path});
    await peer.ok('journey_debug_control',{sessionId,revision,command:'resume'});
    const result=await until(()=>peer.ok('journey_debug_status',{sessionId}),s=>['failed','passed'].includes(s.state));
    assert.equal(result.state,includeData?'passed':'failed');
    assert.equal(result.samples.length,3);
    assert.equal(result.samples[2].outcome,includeData?'passed':'failed_assertion');
    assert.doesNotMatch(JSON.stringify(result),/Sam/);
  }
  assert.deepEqual(log.trim().split('\n').slice(1),[
    'GET /profile.js','GET /user.json','GET /interactive.html','GET /profile.js','GET /interactive.html'
  ]);
});

test('scripted browser navigation timeout releases an unfinished asset fetch and prevents later GETs',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:30000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-slow-script-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const seen=[];
  let disconnected=false;
  const server=createServer((req,res)=>{
    seen.push(req.url);
    res.on('close',()=>{disconnected=true;});
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  await writeFile(join(dir,'slow.yaml'),JSON.stringify({scenarios:{slow:{steps:[{go:origin+'/app'}]}}}));
  const peer=await connect(t,dir,null,()=>true,dir,['--allow-browser-debug',origin,'--allow-browser-scripts',
    '--debug-asset','/slow.js','--debug-asset','/next.js']);
  const {sessionId,revision}=await peer.ok('journey_debug_start',{path:'slow.yaml'});
  await peer.ok('journey_debug_control',{sessionId,revision,command:'resume'});
  await until(()=>peer.ok('journey_debug_status',{sessionId}),s=>s.state==='failed',25000);
  for(let i=0;i<20&&!disconnected;i++)await delay(50);
  assert.equal(disconnected,true);
  assert.deepEqual(seen,['/slow.js']);
});

// feature: mcpTools/journey_ai_debug_control mcpTools/journey_ai_debug_start mcpTools/journey_ai_debug_status errorCodes/RUNTIME_AI_DECISION_LIMIT
// feature: cliFlags/allow-browser-ai
test('AI browser debug binds approval to the local vision model, isolates controls and limits decisions',
  {skip:!process.env.MINIPERF_TEST_CHROME,timeout:90000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mp-debug-ai-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls=[];
  let mode='ok',approved=false;
  async function listen(handler){
    const server=createServer(handler);
    server.listen(0,'127.0.0.1');await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    return 'http://127.0.0.1:'+server.address().port;
  }
  const fixture=spawn(process.execPath,[resolve('examples/api/journey/debug-fixture.mjs'),'0'],
    {stdio:['ignore','pipe','inherit']});
  const exit=once(fixture,'exit');
  t.after(async()=>{fixture.kill();await exit;});
  let log='';
  fixture.stdout.on('data',data=>{log+=data;});
  const origin=await until(()=>log.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)\n/)?.[1],Boolean);
  const provider=await listen(async(req,res)=>{
    let body='';
    for await(const part of req)body+=part;
    const {model,messages}=JSON.parse(body);
    const [text,image]=messages[1].content;
    const {evidence:e}=JSON.parse(text.text);
    calls.push({path:req.url,model,mode:e.mode,auth:req.headers.authorization,
      image:image.image_url.url.startsWith('data:image/png;base64,iVBOR'),leaked:text.text.includes('sample-input')});
    if(mode==='hang')return;
    const item=e.elements.find(x=>e.mode==='type'?x.editable:e.mode==='act'?x.clickable:x.name==='fixture-result');
    const decision={schemaVersion:2,observationId:e.observationId,...(mode==='wait'?{kind:'wait',ms:1}:
      e.mode==='assert'?{kind:'assertion',outcome:item?'pass':'fail'}:{kind:'action',op:'click',targetRef:item?.ref})};
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({decision})}}]}));
  });
  const {parseMcpOptions,createMcpServer}=await import('../dist/mcp.js');
  const scope=['--workspace',dir,'--allow-browser-debug',origin];
  assert.throws(()=>parseMcpOptions([...scope,'--allow-browser-ai',provider]));
  assert.throws(()=>parseMcpOptions(['--workspace',dir,'--allow-browser-ai',provider,'vision']));
  for(const endpoint of [origin,'https://remote.invalid',provider+'/path'])
    await assert.rejects(createMcpServer(parseMcpOptions([...scope,'--allow-browser-ai',endpoint,'vision'])),/loopback|separate/);
  const path='debug.yaml',file=join(dir,path);
  const example=await readFile('examples/api/journey/debug-ai.yaml','utf8');
  const source=example.replace('http://127.0.0.1:8080',origin);
  await writeFile(file,source);
  const flags=['--allow-browser-debug',origin,'--allow-browser-scripts'];
  const plain=await connect(t,dir,null,()=>true,dir,flags);
  assert.ok(!(await plain.client.listTools()).tools.some(x=>x.name.startsWith('journey_ai_debug')));
  await plain.denied('journey_debug_start',{path});
  const peer=await connect(t,dir,null,async message=>{
    assert.ok(message.includes(provider+'/v1/chat/completions')&&message.includes('vision')&&message.includes('masked screenshots'));
    if(approved==='edit')await writeFile(file,source+'\n');
    return approved;
  },dir,[...flags,'--allow-browser-ai',provider,'vision']);
  const start='journey_ai_debug_start',control='journey_ai_debug_control',status='journey_ai_debug_status';
  assert.match(await peer.denied(start,{path}),/declined/);
  approved='edit';
  assert.match(await peer.denied(start,{path}),/changed/);
  assert.deepEqual(calls,[]);
  assert.doesNotMatch(log,/GET/);
  approved=true;
  const first=await peer.ok(start,{path});
  const {sessionId,revision}=first;
  await peer.denied('journey_debug_status',{sessionId});
  await peer.denied('journey_debug_control',{sessionId,revision,command:'resume'});
  await peer.ok(control,{sessionId,revision,command:'step'});
  const paused=await until(()=>peer.ok(status,{sessionId}),s=>s.state==='paused');
  assert.equal(paused.action,'ai');
  assert.equal(calls.length,0);
  await peer.ok('journey_debug_snapshot',{sessionId,revision:paused.revision});
  await peer.ok(control,{sessionId,revision:paused.revision,command:'resume'});
  const terminal=id=>until(()=>peer.ok(status,{sessionId:id}),s=>['failed','passed'].includes(s.state));
  const result=await terminal(sessionId);
  assert.equal(result.state,'passed',JSON.stringify(result));
  assert.deepEqual(result.receipts.map(x=>x.reasonCode),['typed','clicked','read','assertion_passed']);
  assert.doesNotMatch(JSON.stringify(result),/sample-input|fixture-result|pngBase64/);
  assert.deepEqual(calls.map(x=>x.mode),['type','act','read','assert']);
  assert.ok(calls.every(x=>x.image&&!x.auth&&!x.leaked&&x.path==='/v1/chat/completions'&&x.model==='vision'));
  for(mode of ['wait','hang']){
    const {sessionId,revision}=await peer.ok(start,{path});
    await peer.ok(control,{sessionId,revision,command:'resume'});
    if(mode==='wait'){
      const failed=await terminal(sessionId);
      assert.equal(failed.receipts[0].reasonCode,'RUNTIME_AI_DECISION_LIMIT');
      assert.equal(failed.receipts[0].decisions,3);
    }else{
      await until(()=>calls.length,n=>n===8);
      const current=await peer.ok(status,{sessionId});
      const cancelled=await peer.ok(control,{sessionId,revision:current.revision,command:'cancel'});
      assert.equal(cancelled.state,'cancelled');
    }
  }
  assert.deepEqual(log.trim().split('\n').slice(1),['GET /app','GET /app','GET /app']);
});

async function journeyTarget(t,handle) {
  const seen=[];
  const target=createServer((req,res)=>{seen.push(req.method+' '+req.url);handle(req,res,seen);});
  target.listen(0,'127.0.0.1');await once(target,'listening');
  t.after(()=>{target.closeAllConnections();return new Promise(r=>target.close(r));});
  return {seen,origin:'http://127.0.0.1:'+target.address().port};
}
const journey=(steps,execution={})=>JSON.stringify({scenarios:{smoke:{steps}},
  execution:[{scenario:'smoke',concurrency:2,initialConcurrency:1,duration:'8s',arrivalRate:4,...execution}]});

test('journey operator refuses projects outside the reviewed step policy without traffic or approval',{skip:!posixGroup},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mcp-journey-no-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const {seen,origin}=await journeyTarget(t,(_req,res)=>res.end('ok'));
  const peer=await connect(t,dir,origin,()=>{throw Error('no approval may be requested');});
  const get={request:{url:origin+'/api'}},go={go:origin+'/app'};
  const cases={
    model:journey([go,{ai:{mode:'runtime',instruction:'click it'}}]),
    foreign:journey([{request:{url:'http://127.0.0.1:1/api'}}]),
    post:journey([{request:{url:origin+'/api',method:'POST'}}]),
    early:journey([{click:{css:'button'}}]),
    browsers:journey([go],{concurrency:3}),
    initial:journey([get],{initialConcurrency:3}),
    long:journey([get],{duration:'31s',arrivalRate:1}),
    budget:journey([get,get],{duration:'30s',arrivalRate:4}),
    unbounded:JSON.stringify({scenarios:{smoke:{steps:[get]}}}),
    env:JSON.stringify({...JSON.parse(journey([get])),env:{TOKEN:'x'}}),
  };
  for(const [name,source] of Object.entries(cases)){
    await writeFile(join(dir,name+'.yaml'),source);
    // The general journey format is wider: editing tools accept this file, only run_review refuses it.
    if(name==='post')assert.equal(JSON.parse((await peer.client.callTool({name:'project_validate',arguments:{path:'post.yaml'}})).content[0].text).valid,true);
    const message=await peer.denied('run_review',{path:name+'.yaml'});
    assert.doesNotMatch(message,/TOKEN/,name);
    if(name==='post')assert.match(message,/\{request:\{url,status\}\}.*Rejected at scenarios\.\w+\.steps\.0\./);
  }
  assert.deepEqual(seen,[]);
});

// feature: mcpTools/run_cancel mcpTools/run_control mcpTools/run_review mcpTools/run_start mcpTools/run_status
test('operator drives a reviewed API journey through approved resize and cancel',{skip:!posixGroup,timeout:60000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mcp-journey-api-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const held=[];
  const {seen,origin}=await journeyTarget(t,(_req,res)=>held.push(res));
  const source=journey([{request:{url:origin+'/api'}}]);
  await writeFile(join(dir,'api.yaml'),source);
  let approval=true,action=()=>{};
  const prompts=[];
  const peer=await connect(t,dir,origin,async text=>{prompts.push(text);await action();return approval;});
  const review=async()=>{const p=await peer.ok('run_review',{path:'api.yaml'});assert.deepEqual(p.plan.targets,[origin+'/api']);
    assert.equal(p.plan.limits.maxRequests,33);return {reviewId:p.reviewId,planDigest:p.plan.planDigest};};
  approval=false;await peer.denied('run_start',await review());
  approval=true;action=()=>writeFile(join(dir,'api.yaml'),source+'\n# edited');
  assert.match(await peer.denied('run_start',await review()),/changed/);
  action=()=>{};await writeFile(join(dir,'api.yaml'),source);
  assert.deepEqual(seen,[]);
  const start=await review();const run=await peer.ok('run_start',start);
  const scope={runId:run.runId,planDigest:start.planDigest};
  const status=()=>peer.ok('run_status',scope);
  const first=await until(status,s=>s.actor?.busy===1&&held.length===1);
  assert.equal(first.actor.target,1);assert.equal(first.actor.revision,0);
  assert.deepEqual([...first.actor.actions].sort(),['concurrency','stop']);
  const binding=s=>({...scope,actorId:s.actor.actorId,registrationId:s.actor.registrationId,expectedRevision:s.actor.revision});
  await peer.denied('run_control',{...binding(first),target:3});
  approval=false;await peer.denied('run_control',{...binding(first),target:2});assert.equal(held.length,1);
  approval=true;
  const changed=await peer.ok('run_control',{...binding(first),target:2});
  assert.equal(changed.receipt.status,'applied');assert.equal(changed.receipt.mechanism,'cohort');
  const next=await until(status,s=>s.actor?.busy===2&&held.length===2);
  await peer.denied('run_cancel',binding(first));
  const stopping=peer.ok('run_cancel',binding(next));
  await until(status,s=>s.state==='exited'||s.actor?.draining===2);
  for(const res of held)res.end('ok');
  await stopping;
  const finished=await until(status,s=>s.state==='exited');
  assert.equal(finished.exitCode,0);assert.equal(seen.length,2);
  assert.ok(prompts.every(text=>text.includes(origin+'/api')&&text.includes('sha256:')&&
    text.includes('"arrivalRate":4')&&text.includes('"request":')));
});

test('operator runs browser and mixed journeys confined to the reviewed navigations',
  {skip:!process.env.MINIPERF_TEST_CHROME||!posixGroup,timeout:80000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mcp-journey-web-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const other=await journeyTarget(t,(_req,res)=>res.end('other'));
  const {seen,origin}=await journeyTarget(t,(req,res)=>{
    if(req.url==='/app')return res.end('<h1>ready</h1><a href="/away">away</a><img src="/pixel">'+
      `<img src="${other.origin}/pixel"><script src="/app.js"></script>`);
    res.end('ok');
  });
  const go={go:origin+'/app'},ready={assertText:{css:'h1',expected:'ready'}};
  const projects={browser:[go,ready,{click:{css:'a'}}],mixed:[{request:{url:origin+'/api',status:200}},go,ready]};
  const peer=await connect(t,dir,origin,()=>true,null);
  for(const [name,steps] of Object.entries(projects)){
    seen.length=0;
    await writeFile(join(dir,name+'.yaml'),journey(steps,{initialConcurrency:2,duration:'2s',arrivalRate:1}));
    const review=await peer.ok('run_review',{path:name+'.yaml'});
    const start={reviewId:review.reviewId,planDigest:review.plan.planDigest};
    const run=await peer.ok('run_start',start);
    const finished=await until(()=>peer.ok('run_status',{runId:run.runId,planDigest:start.planDigest}),s=>s.state==='exited',40000);
    assert.equal(finished.exitCode,0,name);
    assert.deepEqual([...new Set(seen)].sort(),name==='mixed'?['GET /api','GET /app']:['GET /app']);
    assert.ok(seen.length<=review.plan.limits.maxRequests,name);
  }
  assert.deepEqual(other.seen,[]);
});

test('stdio EOF stops a held journey run',{skip:!posixGroup,timeout:45000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mcp-journey-eof-')),tmp=await mkdtemp(join(tmpdir(),'mp-t-'));
  t.after(()=>Promise.all([dir,tmp].map(d=>rm(d,{recursive:true,force:true}))));
  let closed=false;
  const {seen,origin}=await journeyTarget(t,(_req,res)=>res.on('close',()=>{closed=true;}));
  await writeFile(join(dir,'api.yaml'),journey([{request:{url:origin+'/held'}}]));
  const peer=await connect(t,dir,origin,()=>true,tmp);
  const review=await peer.ok('run_review',{path:'api.yaml'});
  await peer.ok('run_start',{reviewId:review.reviewId,planDigest:review.plan.planDigest});
  await until(()=>seen.length,n=>n===1);
  peer.endInput();
  await until(()=>{try{process.kill(peer.pid,0);return false;}catch{return true;}},Boolean,30000);
  assert.equal(closed,true);assert.equal(seen.length,1);
  assert.deepEqual((await readdir(tmp)).filter(n=>n.startsWith('mp-run-')),[]);
});
