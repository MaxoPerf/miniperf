// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,readFile,readdir,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {compileJourney} from '../dist/journey/api.js';

const cli=resolve('dist/cli.js');
const token='only-in-header',account='acn-7c1e5a90b2',projectId='prj-51d0c4e7aa',testId='tst-0123456789',runId='run-0123456789';
const shop=({load='concurrency: 10, duration: 30s',target='https://staging.shop.example',steps,extra=''}={})=>
  'version: 1\nexecution:\n  - {scenario: shop, executor: http, '+load+'}\nscenarios:\n  shop:\n    steps:\n'+
  (steps??'      - request: {url: "'+target+'/orders"}\n        label: Get order\n')+extra;
const rules='reporting:\n  - module: passfail\n    criteria:\n      - p95 of Get order > 500ms\n      - fail > 1%\n';

/** A loopback MaxoPerf: one project, revisions with history, idempotent registration and launch. */
async function fixture(t,files={'shop.yaml':shop()}){
  // A space in the folder name: the printed commands must still run as printed.
  const root=await mkdtemp(resolve('.cloud file-'));
  const state={calls:[],head:null,history:new Map(),sequence:0,registrations:new Map(),runs:new Map(),
    projects:[{id:projectId,name:'Shop'}],runnerSize:'s',override:undefined};
  const writes=()=>state.calls.filter(call=>call.method==='PUT'||/\/(tests)$|^\/v1\/runs/.test(call.path));
  const starts=()=>state.calls.filter(call=>call.path==='/v1/runs');
  const server=createServer(async(req,res)=>{
    let bytes='';
    for await(const chunk of req)bytes+=chunk;
    const body=bytes?JSON.parse(bytes):undefined;
    state.calls.push({method:req.method,path:req.url,headers:req.headers,body});
    const send=(status,value,headers={})=>res.writeHead(status,{'content-type':'application/json',...headers}).end(JSON.stringify(value));
    if(state.override&&await state.override(req,send,body)!==false)return;
    if(req.headers.authorization!=='Bearer '+token)return send(401,{});
    if(req.url==='/v1/me')return send(200,{apiKey:{accountId:account}});
    if(req.url==='/v1/accounts')return send(200,{accounts:[{id:account,name:'Acme'}]});
    if(req.url==='/v1/projects')return send(200,{projects:state.projects});
    const source='/v1/projects/'+projectId+'/miniperf/';
    if(req.url===source+'tests'){
      const key=req.headers['idempotency-key'],known=state.registrations.get(key);
      if(known)return known.body===bytes?send(200,known.result):send(409,{});
      const {name,revision,placement,...options}=body;
      const users=state.users??10;
      const result={testId,name,revision,proof:'b'.repeat(64),users,count:placement.count,
        placement:{...placement,runnerSize:state.runnerSize},estimatedVuHours:users*placement.maxDurationMs/3600000,browsers:[],...options};
      state.registrations.set(key,{body:bytes,result});
      return send(200,result);
    }
    if(req.url===source+'receipts'){
      const run=[...state.runs.values()][0];
      return send(200,run?{found:true,runId,status:'queued'}:{found:false});
    }
    if(req.url==='/v1/runs'){
      const key=req.headers['idempotency-key'],replayed=state.runs.has(key);
      state.runs.set(key,body);
      return send(replayed?200:201,{runId,status:'queued'},replayed?{'idempotent-replayed':'true'}:{});
    }
    if(req.url==='/v1/runs/'+runId+'/cancel')return send(202,{runId,status:'cancelling'});
    if(!req.url.startsWith(source))return send(404,{});
    if(req.method==='GET')return state.head?send(200,state.head):send(404,{});
    const {base,baseSequence,payload}=body,{revision}=payload;
    if(base!==(state.head?.revision??null))return send(409,{});
    if(state.history.has(revision)&&baseSequence!==state.head.sequence)return send(409,{});
    state.head={revision,digest:revision,sequence:++state.sequence,payload};
    state.history.set(revision,state.head);
    return send(200,{revision,digest:revision,sequence:state.head.sequence});
  });
  t.after(async()=>{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  for(const [name,content] of Object.entries(files))await writeFile(join(root,name),content);
  const env={PATH:process.env.PATH,HOME:root,MAXOPERF_API_KEY:token,MAXOPERF_API_URL:origin,MAXOPERF_REGION:'eu-west-1'};
  const exec=(file,args,extra={})=>promisify(execFile)(file,args,{cwd:root,env:{...env,...extra},timeout:30000}).then(
    out=>({code:0,...out}),error=>({code:error.code,stdout:error.stdout,stderr:error.stderr}))
    .then(result=>{assert.doesNotMatch(result.stdout+result.stderr,/only-in-header/);return result;});
  const run=(args,extra)=>exec(process.execPath,[cli,'cloud',...args],extra);
  /** Run a printed line in a shell, as a user would paste it. */
  const paste=(line,extra)=>exec('sh',['-c','miniperf(){ "'+process.execPath+'" "'+cli+'" "$@"; }\n'+line],extra);
  const review=async(...args)=>{
    const result=await run(['run','shop.yaml',...args]);
    assert.equal(result.code,0,result.stderr);
    return result.stdout.trimEnd().split('\n').at(-1);
  };
  const save=(name,content)=>writeFile(join(root,name),content);
  return {root,origin,state,env,exec,run,paste,review,save,writes,starts};
}

test('a script review writes nothing, shows the load and prints a command that starts exactly that run',async t=>{
  const {root,origin,state,run,paste,writes,starts}=await fixture(t,{'shop.yaml':shop({extra:rules})});
  const first=await run(['run','shop.yaml']);
  assert.equal(first.code,0,first.stderr);
  assert.equal(writes().length,0);
  assert.deepEqual((await readdir(root)).sort(),['shop.yaml']);
  for(const line of ['  account  Acme ('+account+') · project Shop ('+projectId+') at '+origin,'  target   https://staging.shop.example',
    '  source   shop · new','  test     adds a new saved test shop; earlier tests and their schedules stay as they are',
    '  files    shop.yaml added','  load     10 users · 1 worker in eu-west-1 · up to 30s','  type     HTTP · 0.0833 VU-hours estimated',
    '  failure criteria  p95 of Get order > 500ms, fail > 1%'])assert.ok(first.stdout.includes(line+'\n'),line+'\n'+first.stdout);
  const command=first.stdout.trimEnd().split('\n').at(-1);
  assert.match(command,/^miniperf cloud run shop\.yaml --region eu-west-1 --base new --key run-[a-f0-9]{24} --apply --confirm [a-f0-9]{64} --authorize-load$/);

  const started=await paste(command);
  assert.equal(started.code,0,started.stderr);
  assert.ok(started.stdout.startsWith('Uploading 1 file\nRegistering the test\nStarting\nStarted. '+origin+'/runs/'+runId+'\n'),started.stdout);
  assert.equal(starts().length,1);
  const key=command.match(/--key (\S+)/)[1],saved='.miniperf/cloud/'+key+'.json';
  assert.match(started.stdout,/^Stop: /m,started.stdout+started.stderr);
  assert.equal((await stat(join(root,saved))).mode&0o777,0o600);
  assert.ok(state.calls.every(call=>call.headers.authorization==='Bearer '+token));
  const keys=state.calls.filter(call=>call.headers['idempotency-key']).map(call=>call.headers['idempotency-key']);
  assert.ok(keys.length>=2&&keys.every(value=>value===key));

  // The short status and stop lines work as printed.
  const status=started.stdout.match(/^Status: (.*)$/m)[1],stop=started.stdout.match(/^Stop: +(.*)$/m)[1];
  assert.equal(status,'miniperf cloud status '+saved+' --key '+key);
  assert.match((await paste(status)).stdout,new RegExp('Run '+runId+' · queued'));
  assert.match((await paste(stop)).stdout,/Cancellation response for run-/);

  // The same command again: same run, nothing uploaded or registered twice.
  const before=writes().length;
  const again=await paste(command);
  assert.equal(again.code,0,again.stderr);
  assert.ok(again.stdout.startsWith('Starting\nAlready started. '+origin+'/runs/'+runId+'\n'),again.stdout);
  assert.deepEqual(writes().slice(before).map(call=>call.path),['/v1/runs']);
});

test('started through npx, the review and the lines after the start begin with npx',async t=>{
  const {root,env,exec,save}=await fixture(t);
  // A copy, not a link: the path of the file that runs decides the printed start.
  const installed=join(root,'_npx','1','node_modules','@maxoperf','miniperf');
  await mkdir(installed,{recursive:true});
  await cp(resolve('dist'),join(installed,'dist'),{recursive:true});
  await cp(resolve('package.json'),join(installed,'package.json'));
  await symlink(resolve('node_modules'),join(installed,'node_modules'),'junction');
  // Without it the folder lies in this repository, where npx needs a version.
  await save('package.json','{}');
  const npx=(args)=>exec(process.execPath,[join(installed,'dist','cli.js'),'cloud',...args],env);
  const review=await npx(['run','shop.yaml']);
  assert.equal(review.code,0,review.stderr);
  const [label,command]=review.stdout.trimEnd().split('\n').slice(-2);
  assert.match(label,/To start, run:$/);
  assert.match(command,/^npx @maxoperf\/miniperf cloud run shop\.yaml --region eu-west-1 --base new --key run-/);
  const json=JSON.parse((await npx(['run','shop.yaml','--json'])).stdout);
  assert.match(json.command,/^npx @maxoperf\/miniperf cloud run shop\.yaml /);
  const started=await npx(command.split(' ').slice(3));
  assert.equal(started.code,0,started.stderr);
  assert.match(started.stdout,/^Status: npx @maxoperf\/miniperf cloud status \.miniperf\/cloud\//m);
  assert.match(started.stdout,/^Stop: +npx @maxoperf\/miniperf cloud cancel \.miniperf\/cloud\//m);
});

test('every changed input refuses the old hash, and a used key refuses another run, with no write',async t=>{
  const {state,run,paste,review,save,writes}=await fixture(t,{'shop.yaml':shop(),'public.json':'{"SITE":"a"}','other.json':'{"SITE":"b"}'});
  const command=await review('--public-env','public.json');
  const changed=async(line)=>{
    const result=await paste(line);
    assert.equal(result.code,1,result.stdout+result.stderr);
    assert.match(result.stderr,/Something changed since the review\. This call uploaded and started nothing\. This folder has no record of a start with this key\. [\s\S]*Review it again: miniperf cloud run shop\.yaml /);
    assert.doesNotMatch(result.stderr,/Review it again:.*--(base|key|confirm)/);
  };
  for(const line of [
    command.replace('--region eu-west-1','--region us-east-1'),
    command.replace('--public-env public.json','--public-env other.json'),
    command.replace('--public-env public.json','--public-env public.json --name other'),
    command.replace('--public-env public.json','--public-env public.json --workers 2'),
    command.replace(/--base new/,'--base '+'0'.repeat(64)),
    command.replace(' --base new',''),
    command.replace(/--key \S+/,'--key another-key-1'),
    command.replace(/--confirm \S+/,'--confirm '+'0'.repeat(64)),
  ])await changed(line);
  await save('shop.yaml',shop({load:'concurrency: 10, duration: 31s'}));
  await changed(command);
  assert.equal(writes().length,0);
  await save('shop.yaml',shop());

  // After the start, the same key with anything else is refused before any write.
  assert.equal((await paste(command)).code,0);
  const before=writes().length;
  const differing=[command.replace('--region eu-west-1','--region us-east-1'),command.replace('--public-env public.json','--public-env other.json'),
    command.replace('--authorize-load','--authorize-load --workers 2')];
  for(const line of differing){
    const result=await paste(line);
    assert.equal(result.code,2,result.stdout+result.stderr);
    assert.match(result.stderr,/^This key was used for a different run, which may have started\. Check that run:\n  miniperf cloud status \S+ --key \S+\nTo start this one, run again without --key\.$/m);
  }
  await save('shop.yaml',shop({load:'concurrency: 10, duration: 31s'}));
  assert.equal((await paste(command)).code,2);
  await save('shop.yaml',shop()+'# edited\n');
  assert.equal((await paste(command)).code,2);
  assert.equal(writes().length,before);
  // A cloud revision that is neither --base nor the local one.
  state.head={...state.head,revision:'c'.repeat(64),digest:'c'.repeat(64)};
  const moved=await run(['run','shop.yaml','--base','new']);
  assert.equal(moved.code,1);
  assert.match(moved.stderr,/Nothing was uploaded or started/);
});

test('files A, then B, then A again, and a restored head, can be started; removed files are listed',async t=>{
  const fake=await fixture(t);
  const {root,state,run,paste,review,save,writes}=fake;
  const start=async()=>{const result=await paste(await review());assert.equal(result.code,0,result.stderr);return result.stdout;};
  await start();
  const a=state.head.revision;
  await save('users.csv','name\nann\n');
  await save('shop.yaml',shop({extra:'datasets:\n  users: {file: users.csv}\n'}));
  // A file with a dataset needs its lock. The refusal names the command, and nothing is sent.
  const sent=state.calls.length;
  const unlocked=await run(['run','shop.yaml']);
  assert.equal(unlocked.code,1,unlocked.stdout);
  assert.match(unlocked.stderr,/Compile first: miniperf compile shop\.yaml/);
  assert.equal(state.calls.length,sent);
  assert.equal((await paste('miniperf compile shop.yaml')).code,0);
  await start();
  await rm(join(root,'shop.lock.yaml'));
  await save('shop.yaml',shop());
  const third=await run(['run','shop.yaml']);
  assert.match(third.stdout,new RegExp('  source   shop · replaces revision '+state.head.revision.slice(0,4)+'… with '+a.slice(0,4)+'…'));
  assert.match(third.stdout,/  files    shop\.yaml changed, shop\.lock\.yaml removed, users\.csv removed\n/);
  await start();
  assert.equal(state.head.revision,a);
  assert.equal(state.sequence,3);
  const puts=()=>writes().filter(call=>call.method==='PUT').length;
  const uploads=puts();
  const unchanged=await run(['run','shop.yaml']);
  assert.match(unchanged.stdout,new RegExp('  source   shop · unchanged, revision '+a.slice(0,4)+'…'));
  assert.match(unchanged.stdout,/  files    1 unchanged\n/);
  await start();
  assert.equal(puts(),uploads);
  // A restored head is an old revision with a new sequence.
  const b=[...state.history.keys()].find(revision=>revision!==a);
  state.head={...state.history.get(b),sequence:++state.sequence};
  await start();
  assert.equal(state.head.revision,a);
});

test('a file whose lock answers its question is reviewed and started, and one without a rule is not',async t=>{
  const {root,state,run,paste,save,starts}=await fixture(t);
  const question='      - request: {url: "https://staging.shop.example/status"}\n      - decide: {ai: Is the shop ready?, mode: compiled}\n        save: ready\n';
  const load='concurrency: 1, iterations: 1';
  state.users=1;
  await save('shop.yaml',shop({load,steps:question}));
  const predicate={version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]};
  const compileProvider={compile:async()=>{throw Error('unexpected action');},compilePredicate:async()=>({kind:'compiled',predicate})};
  await compileJourney(join(root,'shop.yaml'),{signal:AbortSignal.timeout(30000),compileProvider});
  const review=await run(['run','shop.yaml','--seconds','60']);
  assert.equal(review.code,0,review.stdout+review.stderr);
  const command=review.stdout.trimEnd().split('\n').at(-1);
  const started=await paste(command);
  assert.equal(started.code,0,started.stdout+started.stderr);
  assert.equal(starts().length,1);
  // A rule is not a live control: nothing of it is sent for approval.
  assert.ok([...state.registrations.values()].every(({body})=>!('controls' in JSON.parse(body))&&!('decisionGrant' in JSON.parse(body))));
  // The same question without a rule in a lock stays refused, and nothing is sent.
  state.calls.length=0;
  await save('live.yaml',shop({load,steps:question.replace('mode: compiled','mode: runtime')}));
  const live=await run(['run','live.yaml','--seconds','60']);
  assert.equal(live.code,1,live.stdout+live.stderr);
  assert.match(live.stdout+live.stderr,/Compile first: miniperf compile live\.yaml/);
  assert.equal(state.calls.length,0);
});

test('every local refusal happens before any request',async t=>{
  const {state,run,save}=await fixture(t);
  const refused=async(content,code,message,args=[],env={})=>{
    await save('shop.yaml',content);
    const result=await run(['run','shop.yaml',...args],env);
    assert.equal(result.code,code,result.stdout+result.stderr);
    assert.match(result.stdout+result.stderr,message);
    assert.equal(state.calls.length,0);
    return result;
  };
  await refused(shop({steps:'      - request: {url: "https://staging.shop.example", metod: DELETE}\n'}),1,/shop\.yaml[\s\S]*metod/);
  await refused('execution:\n  - {concurrency: 1, hold-for: 1s, scenario: s}\nscenarios:\n  s:\n    requests: ["https://a.example"]\n',2,
    /^shop\.yaml is a workload file\. cloud run takes journey files\. For a workload use: miniperf cloud push, then miniperf cloud register$/m);
  for(const target of ['http://localhost:3000','http://127.0.0.1:80','http://[::1]:3000','http://app.localhost:3000','http://localhost:${env.PORT}'])
    await refused(shop({target}),2,/^shop\.yaml targets http\S+, which MaxoPerf cannot reach\. Use a public address, or a tunnel: \$\{tunnel\.NAME\} in the file and --tunnel-refs\.$/m);
  await refused(shop({target:'http://localhost:3000'}),2,/cannot reach/,['--tunnel-refs','missing.json']);
  await refused(shop({steps:'      - go: http://localhost:3000/cart\n'}),2,/cannot reach/);
  await refused(shop({steps:'      - ai: Open the cart\n      - ai: Click Sign in\n'}),1,
    /shop\.yaml:7 "Open the cart" is not compiled\.\nshop\.yaml:8 "Click Sign in" is not compiled\.\nCompile first: miniperf compile shop\.yaml/);
  await refused(shop({steps:'      - ai: {mode: runtime, instruction: Check the cart}\n'}),2,
    /Runtime AI needs its own review: miniperf cloud register --help/);
  const missing=await refused(shop({load:'concurrency: 1, iterations: 2'}),2,/shop\.yaml has no duration\. Give a time limit that also covers the start of the machine: --seconds 600/,[],
    {MAXOPERF_API_KEY:'',MAXOPERF_REGION:''});
  assert.match(missing.stderr,/^Set MAXOPERF_API_KEY\. Create a key in the console under Settings, API keys\.$/m);
  assert.match(missing.stderr,/^Choose a region with --region or MAXOPERF_REGION, for example us-east-1\.$/m);
  await refused(shop(),2,/shop\.yaml already gives the duration\./,['--seconds','60']);
  await refused(shop({steps:'      - request: {url: "https://staging.shop.example", headers: {X: "${secret.PASS}"}}\n'}),2,
    /uses secret PASS\. Give its MaxoPerf secret ID with --secret-refs FILE\./);
  await refused(shop({steps:'      - request: {url: "${tunnel.APP}/x"}\n'}),2,/uses tunnel APP\..*--tunnel-refs FILE/);
  await refused(shop({extra:rules}),2,/shop\.yaml can use 1 worker, because it has failure criteria\./,['--workers','2']);
  await refused(shop({load:'concurrency: 2, duration: 1s'}),2,/Use at most 2 workers for 2 users\./,['--workers','3']);
  for(const args of [['--apply'],['--key','launch-01'],['--confirm','x'],['--authorize-load'],['--apply','--authorize-load','--key','launch-01']])
    await refused(shop(),2,/To start without a question give all of --key, --confirm, --apply and --authorize-load\. Run without them to review\./,args);
  await refused(shop(),1,/Unknown, duplicate|miniperf cloud run FILE/,['--runtime-budget','1']);
  await refused(shop(),1,/miniperf cloud run FILE/,['--output','x']);
});

test('a stale lock stops before any request, a current one is accepted',async t=>{
  const {root,state,run,save}=await fixture(t);
  const content=sentence=>'version: 1\nexecution:\n  - {scenario: shop, concurrency: 1, duration: 5s}\nscenarios:\n  shop:\n    steps:\n      - go: https://staging.shop.example/cart\n      - ai: '+sentence+'\n';
  await save('shop.yaml',content('Click Cart'));
  await compileJourney(join(root,'shop.yaml'),{signal:AbortSignal.timeout(20000),sharePage:false,allowGenerated:true,
    provider:{compile:async()=>[{click:{role:'link',name:'Cart'}}]}});
  const current=await run(['run','shop.yaml']);
  assert.equal(current.code,0,current.stdout+current.stderr);
  assert.match(current.stdout,/  type     chrome · [\d.]+ VU-hours estimated[\s\S]*The service may choose larger workers\./);
  state.calls.length=0;
  await save('shop.yaml',content('Click Basket'));
  const stale=await run(['run','shop.yaml']);
  assert.equal(stale.code,1,stale.stdout);
  assert.match(stale.stderr,/"Click Basket" is not compiled\./);
  assert.equal(state.calls.length,0);
});

test('duration includes the ramp-up, and holdFor comes after it',async t=>{
  const {run,save}=await fixture(t);
  for(const [load,seconds,args] of [['concurrency: 2, rampUp: 10s, duration: 30s',30,[]],['concurrency: 2, rampUp: 10s, holdFor: 30s',40,[]],
    ['concurrency: 2, iterations: 3',90,['--seconds','90']]]){
    await save('shop.yaml',shop({load}));
    const result=await run(['run','shop.yaml','--json',...args]);
    assert.equal(result.code,0,result.stderr);
    assert.equal(JSON.parse(result.stdout).placement.maxDurationMs,seconds*1000,load);
  }
});

test('--origin and --token-env serve every request and are printed; a saved file never chooses the origin',async t=>{
  const {root,origin,state,run,paste,env}=await fixture(t);
  const extra={MAXOPERF_API_URL:'http://127.0.0.1:1',MAXOPERF_API_KEY:'',OTHER:token};
  const review=await run(['run','shop.yaml','--origin',origin,'--token-env','OTHER','--json'],extra);
  assert.equal(review.code,0,review.stderr);
  const {command,apply,startsTest,target,confirm}=JSON.parse(review.stdout);
  assert.deepEqual([apply,startsTest,target],[false,false,['https://staging.shop.example']]);
  assert.ok(command.includes('--origin '+origin+' --token-env OTHER ')&&command.includes(confirm),command);
  const started=await paste(command,extra);
  assert.equal(started.code,0,started.stderr);
  const result=JSON.parse(started.stdout);
  assert.equal(result.runId,runId);
  assert.ok(result.statusCommand.endsWith('--origin '+origin+' --token-env OTHER'),result.statusCommand);
  const st=await paste(result.statusCommand,extra);assert.ok(st.stdout.includes(runId),st.stdout+st.stderr);
  assert.ok((await paste(result.cancelCommand,extra)).stdout.includes('Cancellation response'));
  // A review file of a foreign origin is refused before any request, also without options.
  const path=join(root,'foreign.json'),saved=JSON.parse(await readFile(join(root,'.miniperf/cloud/'+result.key+'.json')));
  await writeFile(path,JSON.stringify({...saved,destination:{...saved.destination,origin:'https://evil.example'}}));
  state.calls.length=0;
  for(const action of ['status','cancel']){
    const refused=await run([action,'foreign.json','--key',result.key]);
    assert.equal(refused.code,1);
    assert.match(refused.stderr,/Review destination mismatch/);
  }
  assert.equal(state.calls.length,0);
  assert.equal(env.MAXOPERF_API_URL,origin);
});

test('account, project and name defaults and refusals',async t=>{
  const {state,run,save,writes}=await fixture(t,{'miniperf.yaml':shop(),'My shop.v1.yaml':shop()});
  const name=async file=>{
    const result=await run(['run',file,'--json']);
    assert.equal(result.code,0,result.stderr);
    return JSON.parse(result.stdout).destination.name;
  };
  assert.match(await name('miniperf.yaml'),/^cloud-file-/);
  assert.equal(await name('My shop.v1.yaml'),'My-shop-v1');
  await save('shop.yaml',shop());
  const answer=async(code,message,args=[])=>{
    const result=await run(['run','shop.yaml',...args]);
    assert.equal(result.code,code,result.stdout+result.stderr);
    assert.match(result.stderr,message);
  };
  state.projects=[];
  await answer(2,/^This key sees no project\. Create one in the console, or use another key\.$/m);
  state.projects=[{id:projectId,name:'Shop'},{id:'prj-0000000002',name:'Blog'}];
  await answer(2,/^Choose a project with --project or MAXOPERF_PROJECT_ID:\n  Shop \(prj-51d0c4e7aa\)\n  Blog \(prj-0000000002\)$/m);
  assert.equal((await run(['run','shop.yaml','--project','Shop'])).code,0);
  assert.equal((await run(['run','shop.yaml'],{MAXOPERF_PROJECT_ID:projectId,MAXOPERF_ACCOUNT_ID:account})).code,0);
  // The workspace of the environment narrows the list, as it does for `miniperf run`.
  state.override=(req,send)=>req.url==='/v1/workspaces'?send(200,{workspaces:[{id:'ws-0000000001',name:'Team'},{id:'ws-0000000002',name:'Empty'}]}):
    req.url==='/v1/projects?workspaceId=ws-0000000001'?send(200,{projects:[state.projects[0]]}):
    req.url==='/v1/projects?workspaceId=ws-0000000002'?send(200,{projects:[]}):false;
  const narrowed=await run(['run','shop.yaml'],{MAXOPERF_WORKSPACE_ID:'ws-0000000001'});
  assert.equal(narrowed.code,0,narrowed.stderr);
  assert.match(narrowed.stdout,/project Shop \(prj-51d0c4e7aa\)/);
  const empty=await run(['run','shop.yaml','--project','Shop'],{MAXOPERF_WORKSPACE_ID:'ws-0000000002'});
  assert.equal(empty.code,2);
  assert.match(empty.stderr,/^This key sees no project in workspace ws-0000000002\./m);
  state.override=(req,send)=>req.url==='/v1/me'?send(401,{}):false;
  await answer(1,/^Access denied\. Check the key in MAXOPERF_API_KEY\.$/m);
  state.override=(req,send)=>req.url.includes('/miniperf/')?send(403,{message:'private-response'}):false;
  await answer(1,new RegExp('^Access denied for account '+account+', project '+projectId+'\\. Check the key and its permissions\\.$','m'),['--project',projectId]);
  state.override=(req,send)=>req.url.includes('/miniperf/')?send(500,{}):false;
  await answer(1,/^Nothing was uploaded or started\.\n.*500/m,['--project',projectId]);
  await answer(1,/^Nothing was uploaded or started\./m,['--origin','http://127.0.0.1:1']);
  assert.equal(writes().length,0);
});

test('a failure after approval says what happened and how to continue, and a repeat leads to one run',async t=>{
  const {state,run,paste,review,writes,starts}=await fixture(t);
  const command=await review();
  const fails=async(override,code,message,env)=>{
    state.override=override;
    const result=await paste(command,env);
    state.override=undefined;
    assert.equal(result.code,code,result.stdout+result.stderr);
    assert.match(result.stderr,message);
    assert.ok(result.stderr.includes('  '+command),result.stderr);
    return result;
  };
  const on=(path,status,body)=>(req,send)=>req.url.endsWith(path)?send(status,body):false;
  await fails((req,send)=>req.method==='PUT'?send(500,{}):false,1,/^The upload was not confirmed\. Nothing was started\./m);
  await fails(on('/tests',500,{}),1,/^Uploaded, not started\./m);
  assert.equal(state.sequence,1);
  await fails(on('/tests',400,{message:'Region xx is not allowed for '+token}),1,
    /Region xx is not allowed for \[redacted\]\nRegions look like us-east-1 or eu-west-1\. Choose another with --region\./);
  await fails(on('/tests',402,{message:'Payment required'}),1,/^Not started: Payment required$/m);
  // The same key returns the same registration, so repeating the command cannot help.
  state.users=11;
  const other=await paste(command);
  assert.equal(other.code,1,other.stdout+other.stderr);
  assert.match(other.stderr,/^Uploaded, not started\. The service would run a different load:\n  users 10 shown, 11 registered/m);
  assert.match(other.stderr,/^Update MiniPerf, then review it again:\n  miniperf cloud run shop\.yaml --region eu-west-1$/m);
  assert.ok(!other.stderr.includes(command));
  state.users=undefined;
  state.registrations.clear();
  state.runnerSize='m';
  assert.equal(starts().length,0);
  await fails(on('/v1/runs',429,{message:'Quota of runs reached'}),1,/^Not started: Quota of runs reached$/m);
  // The answer to the start is lost after the service accepted it.
  const lost=await fails((req,send,body)=>{
    if(req.url!=='/v1/runs')return false;
    state.runs.set(req.headers['idempotency-key'],body);
    req.socket.destroy();
  },1,/^The start was not confirmed\. Do not start again before you check:\n  miniperf cloud status /m);
  assert.match((await paste(lost.stderr.match(/  (miniperf cloud status .*)/)[1])).stdout,new RegExp('Run '+runId));
  const before=writes().length;
  const again=await paste(command);
  assert.equal(again.code,0,again.stderr);
  assert.match(again.stdout,/^Already started\. /m);
  assert.deepEqual(writes().slice(before).map(call=>call.path),['/v1/runs']);
  assert.equal(state.runs.size,1);
  // A size chosen by the service is not another load.
  assert.equal(state.registrations.size,1);
});

const terminal=process.platform!=='linux'&&'Needs script(1) for a controlling terminal';
/** Run on a real terminal. `answer` is typed when the question appears. */
async function onTerminal({root,env},args,answer,onData){
  const child=spawn('script',['-qec','exec "'+process.execPath+'" "'+cli+'" cloud '+args,'/dev/null'],{cwd:root,env});
  let out='',asked=false;
  child.stdout.on('data',chunk=>{
    out+=chunk;
    if(!asked&&out.includes('[y/N]')){asked=true;void Promise.resolve(typeof answer==='function'?answer():answer).then(text=>child.stdin.write(text));}
    onData?.(out,child);
  });
  const [code]=await once(child,'exit');
  return {code,out:out.replaceAll('\r','')};
}

test('on a terminal one Yes starts; No, Ctrl+C and end of input do nothing',{skip:terminal,timeout:90000},async t=>{
  const fake=await fixture(t);
  for(const answer of ['n\n','\x03','\x04']){
    const result=await onTerminal(fake,'run shop.yaml',answer);
    assert.equal(result.code,1,result.out);
    assert.match(result.out,/Upload these files and start this paid run\? \[y\/N\][\s\S]*Nothing was uploaded or started\./);
    assert.equal(fake.writes().length,0);
  }
  const yes=await onTerminal(fake,'run shop.yaml','y\n');
  assert.equal(yes.code,0,yes.out);
  assert.match(yes.out,/Uploading 1 file\nRegistering the test\nStarting\nStarted\. \S+\/runs\/run-0123456789\nStatus: miniperf cloud status \.miniperf\/cloud\/run-\w+\.json --key run-\w+\nStop: +miniperf cloud cancel .* --apply --confirm [a-f0-9]{64}\n/);
  const second=await onTerminal(fake,'run shop.yaml','n\n');
  assert.match(second.out,/unchanged, revision[\s\S]*Start this paid run\? \[y\/N\]/);
  assert.doesNotMatch(second.out,/Upload these/);
  // CI and --json are no terminal: a review and no question.
  for(const [args,env] of [['run shop.yaml --json',{}],['run shop.yaml',{CI:'1'}]]){
    const result=await onTerminal({...fake,env:{...fake.env,...env}},args,'y\n');
    assert.equal(result.code,0,result.out);
    assert.doesNotMatch(result.out,/\[y\/N\]/);
  }
  assert.equal(fake.starts().length,1);
});

test('after Yes, a failure prints the script command, and Ctrl+C says whether the start may exist',{skip:terminal,timeout:90000},async t=>{
  const fake=await fixture(t);
  const {state,paste,starts}=fake;
  const printed=out=>out.match(/  (miniperf cloud run .*)/)[1];
  const interrupt=async(path,method)=>{
    let held=false,sent=false;
    state.override=req=>{if(req.url.endsWith(path)&&req.method===method){held=true;return true;}return false;};
    const result=await onTerminal(fake,'run shop.yaml','y\n',(_,child)=>{
      if(sent)return;
      sent=true;
      const wait=setInterval(()=>{if(held){clearInterval(wait);child.stdin.write('\x03');}},50);
      child.once('exit',()=>clearInterval(wait));
    });
    state.override=undefined;
    return result;
  };
  const upload=await interrupt('/shop','PUT');
  assert.equal(upload.code,1,upload.out);
  assert.match(upload.out,/Stopped\. Continue with:\n  miniperf cloud run shop\.yaml --region eu-west-1 --base new --key /);
  assert.equal((await paste(printed(upload.out))).code,0);
  state.runs.clear();
  const registering=await interrupt('/tests','POST');
  assert.match(registering.out,/Stopped\. Continue with:\n/);
  assert.equal((await paste(printed(registering.out))).code,0);
  state.runs.clear();
  const starting=await interrupt('/v1/runs','POST');
  assert.equal(starting.code,1,starting.out);
  assert.match(starting.out,/The start was not confirmed\. Do not start again before you check:\n  miniperf cloud status /);
  const resumed=await paste(printed(starting.out));
  assert.equal(resumed.code,0,resumed.stderr);
  assert.ok(starts().length>=3);
});

test('a key that no header can carry is refused without showing it',async t=>{
  const {state,run}=await fixture(t);
  for(const value of [token+'\nsecond',token+' second',token+'\u00e9']){
    const result=await run(['run','shop.yaml'],{MAXOPERF_API_KEY:value});
    assert.equal(result.code,2,result.stdout+result.stderr);
    assert.match(result.stderr,/MAXOPERF_API_KEY .*not a key.*Copy it again\./);
    assert.doesNotMatch(result.stdout+result.stderr,/second/);
  }
  assert.equal(state.calls.length,0);
  // The clients behind the other commands refuse it too.
  const {connect}=await import('../dist/services/maxoperf-provider.js');
  const {HostedClient}=await import('../dist/services/provider.js');
  const {Bridge}=await import('../dist/executors/remote/bridge.js');
  const quiet=error=>/characters/.test(error.message)&&!/secret-value|second/.test(error.message);
  const key='secret-value\nsecond';
  await assert.rejects(connect({},()=>{},undefined,{MAXOPERF_API_KEY:key,MAXOPERF_API_URL:'http://127.0.0.1:1'}),quiet);
  assert.throws(()=>new HostedClient({apiOrigin:'http://127.0.0.1:1',apiKey:key,accountId:account}),quiet);
  assert.throws(()=>new Bridge('http://127.0.0.1:1',key),quiet);
});

test('a line break at the end of a key, as secret stores add it, is dropped',async t=>{
  const {run,state}=await fixture(t);
  const result=await run(['run','shop.yaml'],{MAXOPERF_API_KEY:token+'\n'});
  assert.equal(result.code,0,result.stdout+result.stderr);
  assert.match(result.stdout,/--confirm/);
  assert.ok(state.calls.length);
  const {HostedClient}=await import('../dist/services/provider.js');
  let sent;
  const client=new HostedClient({apiOrigin:'http://127.0.0.1:1',apiKey:token+'\r\n',accountId:account,
    fetch:async(_,init)=>{sent=init.headers.Authorization;return new Response('{}');}});
  await client.request('/v1/x');
  assert.equal(sent,'Bearer '+token);
});

/** Lose the answer to the start after the service accepted it. */
const loseStart=state=>(req,send,body)=>{
  if(req.url!=='/v1/runs')return false;
  state.runs.set(req.headers['idempotency-key'],body);
  req.socket.destroy();
};

test('a repeat after a lost answer never says that nothing was started',async t=>{
  const {state,run,paste,review}=await fixture(t);
  const command=await review();
  const key=command.match(/--key (\S+)/)[1];
  state.override=loseStart(state);
  assert.equal((await paste(command)).code,1);
  const unsure=new RegExp('This call uploaded and started nothing, but an earlier attempt with this key may have started\\. Check it:\\n'+
    '  miniperf cloud status \\.miniperf/cloud/'+key+'\\.json --key '+key+'\\n');
  const repeated=async(message)=>{
    const result=await paste(command);
    assert.equal(result.code,1,result.stdout+result.stderr);
    assert.match(result.stderr,unsure);
    assert.match(result.stderr,message);
    assert.doesNotMatch(result.stderr,/Nothing was/);
  };
  state.override=(req,send)=>req.url==='/v1/projects'?send(500,{}):false;
  await repeated(/500/);
  state.override=(req,send)=>req.url.includes('/miniperf/')?send(500,{}):false;
  await repeated(/500/);
  state.override=undefined;
  const changed=await paste(command.replace(/--confirm \S+/,'--confirm '+'0'.repeat(64)));
  assert.match(changed.stderr,new RegExp('Something changed since the review\\. '+unsure.source));
  // A first review keeps the short sentence.
  const first=await run(['run','shop.yaml','--origin','http://127.0.0.1:1']);
  assert.match(first.stderr,/^Nothing was uploaded or started\.$/m);
});

test('a conflict, and any refusal of a repeat, leave the start unconfirmed',async t=>{
  const {state,paste,review}=await fixture(t);
  const command=await review();
  const answers=async(status,message)=>{
    state.override=(req,send)=>req.url==='/v1/runs'?send(status,{message:'Refused'}):false;
    const result=await paste(command);
    assert.equal(result.code,1,result.stdout+result.stderr);
    assert.match(result.stderr,message);
    assert.ok(result.stderr.includes('  '+command),result.stderr);
  };
  const unconfirmed=/^The start was not confirmed\. Do not start again before you check:\n  miniperf cloud status /m;
  await answers(409,unconfirmed);
  // The review is saved now, so an earlier attempt may have started before this refusal.
  await answers(429,unconfirmed);
  for(const status of [402,400,404,422])await answers(status,unconfirmed);
});

test('two copies of one command start one run and never say that nothing was started',async t=>{
  const {state,paste,review}=await fixture(t);
  const command=await review();
  // Both copies have read the cloud, or registered, before either goes on.
  const together=match=>{
    const waiting=[];
    return async req=>{
      if(!match(req)||waiting.length>1)return false;
      await new Promise(done=>{waiting.push(done);if(waiting.length===2)for(const go of waiting)go();});
      return false;
    };
  };
  const upload=together(req=>req.method==='PUT'),register=together(req=>req.url.endsWith('/tests'));
  state.override=async(...args)=>{await upload(...args);return register(...args);};
  const both=await Promise.all([paste(command),paste(command)]);
  for(const result of both){
    assert.equal(result.code,0,result.stdout+result.stderr);
    assert.match(result.stdout,/^(Already started|Started)\. /m);
  }
  assert.equal(state.runs.size,1);
  assert.equal(state.sequence,1);
});

test('without a record of the key no status command is printed',async t=>{
  const {paste,review}=await fixture(t);
  const changed=await paste((await review()).replace('eu-west-1','us-east-1'));
  assert.equal(changed.code,1,changed.stdout+changed.stderr);
  assert.match(changed.stderr,/This call uploaded and started nothing\. This folder has no record/);
  assert.doesNotMatch(changed.stderr,/cloud status/);
});

test('a YAML warning does not print the file',async t=>{
  const {run,save}=await fixture(t);
  await save('shop.yaml',shop({extra:'x: !zz "a\u001b[2Jb"\n'}));
  const result=await run(['run','shop.yaml']);
  assert.notEqual(result.code,0);
  assert.ok(!(result.stdout+result.stderr).includes('\u001b[2J'),JSON.stringify(result.stderr));
});

test('literal variables and config are shown and checked as addresses; only open values say set by',async t=>{
  const {state,run,save}=await fixture(t);
  const step=url=>'      - request: {url: "'+url+'"}\n';
  await save('public.json','{"HOST":"https://public.shop.example"}');
  await save('shop.yaml',shop({steps:step('${base}/a')+step('${config.api}/b')+step('${site.url}/c')+step('${env.HOST}/d'),
    extra:'variables:\n  base: https://staging.shop.example\n  site: {url: "${config.api}"}\nconfig:\n  api: https://api.shop.example\n'}));
  const known=await run(['run','shop.yaml','--public-env','public.json']);
  assert.equal(known.code,0,known.stderr);
  assert.ok(known.stdout.includes('  target   https://staging.shop.example, https://api.shop.example, https://public.shop.example\n'),known.stdout);

  state.calls.length=0;
  await save('local.json','{"HOST":"http://localhost:3000"}');
  for(const [url,extra,args=[]] of [
    ['${base}/a','variables:\n  base: http://localhost:3000\n'],
    ['${config.api}/a','config:\n  api: http://127.0.0.1:3000\n'],
    ['${site.url}/a','variables:\n  site: {url: "http://[::1]:3000"}\n'],
    ['${base}/a','variables:\n  base: "${config.api}"\nconfig:\n  api: http://localhost:3000\n'],
    ['${env.HOST}/a','',['--public-env','local.json']],
  ]){
    await save('shop.yaml',shop({steps:step(url),extra}));
    const refused=await run(['run','shop.yaml',...args]);
    assert.equal(refused.code,2,refused.stdout+refused.stderr);
    assert.match(refused.stderr,/targets http\S+, which MaxoPerf cannot reach/);
  }
  assert.equal(state.calls.length,0);
  // A scenario variable wins over the project variable.
  await save('shop.yaml',shop({steps:step('${base}/a'),extra:'    variables: {base: "http://localhost:1"}\nvariables:\n  base: https://a.shop.example\n'}));
  assert.equal((await run(['run','shop.yaml'])).code,2);

  await save('secrets.json','{"HOST":"sec-0123456789"}');
  await save('shop.yaml',shop({steps:step('${config.api}/a'),extra:'config:\n  api: "${secret.HOST}"\n'}));
  const secret=await run(['run','shop.yaml','--secret-refs','secrets.json']);
  assert.ok(secret.stdout.includes('  target   set by ${secret.HOST} (a secret)\n'),secret.stdout+secret.stderr);
  await save('shop.yaml',shop({steps:'      - request: {url: "https://a.shop.example", extract-jsonpath: {base: $.url}}\n'+step('${base}/a'),
    extra:'variables:\n  base: https://b.shop.example\n'}));
  const saved=await run(['run','shop.yaml']);
  assert.match(saved.stdout,/  target   https:\/\/a\.shop\.example, https:\/\/b\.shop\.example, set by \$\{base\} \(saved by a step\)\n/,saved.stdout+saved.stderr);
});

test('control and direction characters from the service never reach the terminal',async t=>{
  const {state,run,paste,review}=await fixture(t);
  const hostile='\u001b[2J\u0007\u009b\u202e\u2066\u200f\n\r';
  const clean=text=>assert.doesNotMatch(text,/[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
  state.projects=[{id:projectId,name:'Sh'+hostile+'op'}];
  state.override=(req,send)=>req.url==='/v1/accounts'?send(200,{accounts:[{id:account,name:'Ac'+hostile+'me'}]}):false;
  const shown=await run(['run','shop.yaml']);
  clean(shown.stdout);
  assert.ok(shown.stdout.includes('  account  Ac[2Jme ('+account+') · project Sh[2Jop ('+projectId+')'),shown.stdout);
  clean((await run(['run','shop.yaml','--json'])).stdout);
  const command=await review();
  state.override=(req,send)=>req.url.endsWith('/tests')?send(402,{message:'Pay\u202ement'}):false;
  const refused=await paste(command);
  assert.match(refused.stderr,/^Not started: Payment$/m);
  state.override=undefined;
  state.projects=[{id:projectId,name:'A\u202eB'},{id:'prj-0000000002',name:'C\u001bD'}];
  const choose=await run(['run','shop.yaml']);
  clean(choose.stderr);
  assert.match(choose.stderr,/  AB \(prj-51d0c4e7aa\)\n  CD \(prj-0000000002\)/);
});

test('a project name that two projects carry is refused with both IDs',async t=>{
  const {state,run,writes}=await fixture(t);
  state.projects=[{id:projectId,name:'Shop'},{id:'prj-0000000002',name:'Shop'}];
  const result=await run(['run','shop.yaml','--project','Shop']);
  assert.equal(result.code,2,result.stdout+result.stderr);
  assert.match(result.stderr,/Ambiguous MaxoPerf project "Shop"\. Visible: Shop \(prj-51d0c4e7aa\), Shop \(prj-0000000002\)/);
  assert.equal(writes().length,0);
});

test('a saved review under a YAML name is still a review',async t=>{
  const {root,origin,run,paste,review,save}=await fixture(t);
  const command=await review();
  assert.equal((await paste(command)).code,0);
  const content=await readFile(join(root,'.miniperf/cloud/'+command.match(/--key (\S+)/)[1]+'.json'),'utf8');
  const args=['--origin',origin,'--account',account,'--project',projectId,'--name','shop','--token-env','MAXOPERF_API_KEY','--key','launch-000001'];
  await save('review.json',content);
  await save('review.yaml',content);
  const json=await run(['run','review.json',...args]),yaml=await run(['run','review.yaml',...args]);
  assert.equal(json.code,0,json.stderr);
  assert.deepEqual(yaml,json);
});

test('a failed stop lookup keeps the confirmed start',async t=>{
  const {state,paste,review}=await fixture(t);
  const command=await review();
  state.override=(req,send)=>req.url.endsWith('/receipts')?send(500,{}):false;
  const result=await paste(command);
  assert.equal(result.code,0,result.stderr);
  assert.match(result.stdout,/Started\. \S+\nStatus: .*\nStop \(shows a preview first\): miniperf cloud cancel \S+ --key \S+\n/);
});

test('Ctrl+C during the stop lookup keeps the confirmed start',{skip:terminal,timeout:60000},async t=>{
  const fake=await fixture(t);
  let held=false,sent=false;
  fake.state.override=req=>{if(req.url.endsWith('/receipts')){held=true;return true;}return false;};
  const result=await onTerminal(fake,'run shop.yaml','y\n',(out,child)=>{
    if(sent||!out.includes('Status: '))return;
    sent=true;
    const wait=setInterval(()=>{if(held){clearInterval(wait);child.stdin.write('\x03');}},50);
    child.once('exit',()=>clearInterval(wait));
  });
  assert.equal(result.code,0,result.out);
  assert.match(result.out,/Started\. \S+\nStatus: [\s\S]*Stop \(shows a preview first\): miniperf cloud cancel /);
  assert.doesNotMatch(result.out,/not confirmed/);
});

test('a script review with a stale --base refuses instead of printing a command',async t=>{
  const {run,paste,review,save}=await fixture(t);
  assert.equal((await paste(await review())).code,0);
  await save('shop.yaml',shop({load:'concurrency: 10, duration: 31s'}));
  for(const args of [[],['--json']]){
    const result=await run(['run','shop.yaml','--base','new',...args]);
    assert.equal(result.code,1,result.stdout+result.stderr);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,/^Something changed since the review\. Nothing was uploaded or started\. Review it again: miniperf cloud run shop\.yaml /m);
  }
});

test('a file that changes during the review is refused',async t=>{
  const {state,run,save,writes}=await fixture(t);
  state.override=async req=>{
    if(req.url.includes('/miniperf/'))await save('shop.yaml',shop({target:'https://other.shop.example'}));
    return false;
  };
  const result=await run(['run','shop.yaml']);
  assert.equal(result.code,1,result.stdout+result.stderr);
  assert.equal(result.stdout,'');
  assert.match(result.stderr,/Something changed since the review\./);
  assert.equal(writes().length,0);
});

test('a file that changes at the question is not uploaded',{skip:terminal,timeout:60000},async t=>{
  const fake=await fixture(t);
  const result=await onTerminal(fake,'run shop.yaml',async()=>{await fake.save('shop.yaml',shop()+'# edited\n');return 'y\n';});
  assert.equal(result.code,1,result.out);
  assert.match(result.out,/Something changed since the review\./);
  assert.equal(fake.writes().length,0);
});
