// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileJourney} from '@maxoperf/miniperf';
import {frozenControlProject} from '../dist/journey/api.js';
import {nativeControlExport} from '../dist/journey/native-control-export.js';
import {fileURLToPath} from 'node:url';
import {startNativeControlBridge} from '../dist/journey/api-native-control.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
function invoke(args,env={}){
  const child=spawnSync(process.execPath,[cli,'runtime',...args],{encoding:'utf8',timeout:15000,
    env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,...env}});
  assert.ifError(child.error);
  return child;
}

test('runtime serve requires frozen input, an export, generated-code consent and local authority',()=>{
  const args=['serve','journey.yaml','--frozen','--export','scripts','--allow-generated','--runtime-provider','codex','--json'];
  for(const key of ['--frozen','--export','--allow-generated']){
    const input=args.slice();
    input.splice(input.indexOf(key),key==='--export'||key==='--runtime-provider'?2:1);
    const child=invoke(input,{MINIPERF_RUNTIME_PROVIDER:'codex'});
    assert.equal(child.status,2);
    assert.ok(JSON.parse(child.stdout).error.includes(key));
  }
  const managed=invoke(args,{MAXOPERF_SECRET_FD:'3'});
  assert.equal(managed.status,2);
  assert.match(JSON.parse(managed.stdout).error,/local/i);
  const inherited=invoke(args,{MINIPERF_RUNTIME_TOKEN:'old-token'});
  assert.equal(inherited.status,2);
  assert.match(JSON.parse(inherited.stdout).error,/inherited runtime credentials/i);
  assert.equal((inherited.stdout+inherited.stderr).includes('old-token'),false);
  const help=invoke(['serve','-help']);
  assert.equal(help.status,0);
  assert.match(help.stdout,/miniperf runtime serve --frozen/);
  const single=invoke(args.map(arg=>arg.replace(/^--/,'-')));
  assert.equal(single.status,1);
  assert.match(JSON.parse(single.stdout).error,/journey\.yaml|project file/i);
});

for(const [handshakeScope,count] of [['setup',1],['user',2],[undefined,4]])
test('limit handshakes to the reviewed '+(handshakeScope??'iteration')+' schedule',async t=>{
  const host=await startNativeControlBridge({users:2,iterations:2,evidence:'page',handshakeScope,control:[],
    maxCalls:4,allowRuntime:true,signal:t.signal,provider:{async decideControl(){throw Error('unexpected inference');}}});
  t.after(()=>host.close());
  const {MINIPERF_RUNTIME_PORT:port,MINIPERF_RUNTIME_TOKEN:token}=host.environment;
  async function handshake(bearer){
    const res=await fetch('http://127.0.0.1:'+port+'/v3/control',{method:'POST',
      headers:{authorization:'Bearer '+bearer},
      body:JSON.stringify({schemaVersion:3,kind:'handshake',capability:'aiControlV1'})});
    await res.arrayBuffer();
    return res.status;
  }
  assert.equal(await handshake('wrong'),403);
  assert.equal(await handshake(token),200);
  host.beginBrowserIteration(1,1);
  assert.equal(host.completed(true),1);
  for(let i=1;i<count;i++)assert.equal(await handshake(token),200);
  if(handshakeScope==='setup'){
    assert.equal(await handshake(token),409);
  }else{
    for(const [user,iteration] of [[1,2],[2,1],[2,2]])host.beginBrowserIteration(user,iteration);
    assert.equal(host.completed(false),4);
    assert.equal(await handshake(token),403);
  }
  await host.close();
  await assert.rejects(handshake(token),/fetch failed/);
});

test('SIGTERM during standalone k6 inference revokes access and retains only cancelled receipts',
  {timeout:30000,skip:!process.env.MINIPERF_K6_PATH},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'serve-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const file=join(dir,'shop.yaml'),scripts=await mkdtemp(join(dir,'export-'));
    const key='synthetic-provider-only';
    const calls=[];
    let child,authorized=false;
    const shop=createServer((req,res)=>{
      if(req.url==='/v1/chat/completions'){
        authorized=req.headers['x-fixture-key']===key;
        req.resume();
        child.kill('SIGTERM');
        return;
      }
      calls.push([req.url,!!req.headers.authorization,!!req.headers['x-fixture-key']]);
      res.writeHead(202,{'content-type':'text/plain'}).end('Awaiting review');
    }).listen(0,'127.0.0.1');
    await once(shop,'listening');
    t.after(()=>{shop.closeAllConnections();shop.close();});
    const origin='http://127.0.0.1:'+shop.address().port;
    const request=id=>({id,request:{url:origin+'/'+id,status:202}});
    const steps=[request('order'),{if:{ai:'Ready?'},then:[request('ship')],else:[request('hold')]}];
    await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http',driver:'k6'}],scenarios:{shop:{steps}}}));
    await compileJourney(file,{signal:t.signal});
    const {files}=nativeControlExport(await frozenControlProject(file,t.signal));
    for(const [name,text] of Object.entries(files))await writeFile(join(scripts,name),text);
    const refused=invoke(['serve','--frozen',file,'--export',scripts,'--allow-generated','--json']);
    assert.notEqual(refused.status,0);
    assert.match(JSON.parse(refused.stdout).error,/explicit --runtime-provider/);
    assert.deepEqual(calls,[]);
    child=spawn(process.execPath,[cli,'runtime','serve','-frozen',file,'-export',scripts,'-allow-generated','-json',
      '-runtime-provider','local','-runtime-model','fixture','-runtime-endpoint',origin+'/v1',
      '-runtime-api-key-env','FIXTURE_KEY','-runtime-api-key-header','x-fixture-key'],
      {env:{PATH:process.env.PATH,HOME:dir,TMPDIR:tmpdir(),MINIPERF_K6_PATH:process.env.MINIPERF_K6_PATH,FIXTURE_KEY:key},
        stdio:['ignore','pipe','pipe'],timeout:20000});
    t.after(()=>{if(child.exitCode===null)child.kill();});
    let stdout='',stderr='';
    child.stdout.on('data',chunk=>{stdout+=chunk;});
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    const [exit]=await once(child,'close');
    assert.equal(exit,1);
    assert.equal((stdout+stderr).includes(key),false);
    assert.ok(JSON.parse(stdout).error);
    assert.equal(authorized,true);
    assert.deepEqual(calls,[['/order',false,false]]);
    const results=join(dir,'.miniperf','results');
    const [run]=await readdir(results);
    const out=join(results,run);
    const verdict=JSON.parse(await readFile(join(out,'miniperf-verdict.json'),'utf8'));
    assert.equal(verdict.verdict.status,'interrupted');
    const traces=(await readdir(out)).filter(name=>name.endsWith('.ai.ldjson'));
    assert.equal(traces.length,1);
    const raw=await readFile(join(out,traces[0]),'utf8');
    assert.equal(raw.includes(key),false);
    const receipts=raw.trim().split('\n').map(line=>JSON.parse(line));
    assert.deepEqual(receipts.map(r=>[r.event,r.reasonCode]),[
      ['decision','RUNTIME_AI_CANCELLED'],['terminal','RUNTIME_AI_CANCELLED']]);
  });

// feature: commands/runtime
// feature: cliFlags/export
test('standalone k6 executes a compiled decision with no provider credentials',
  {timeout:30000,skip:!process.env.MINIPERF_K6_PATH},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'serve-compiled-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const paths=[];
    const shop=createServer((req,res)=>{paths.push(req.url);res.writeHead(200,{'content-type':'application/json'}).end('{"status":"confirmed"}');}).listen(0,'127.0.0.1');
    await once(shop,'listening');
    t.after(()=>{shop.closeAllConnections();shop.close();});
    const origin='http://127.0.0.1:'+shop.address().port;
    const request=id=>({id,request:{url:origin+'/'+id,status:200}});
    const file=join(dir,'shop.yaml'),scripts=await mkdtemp(join(dir,'export-'));
    const steps=[request('order'),{if:{ai:'Is the order confirmed?',mode:'compiled'},then:[request('ship')],else:[request('hold')]}];
    await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop',executor:'http',driver:'k6'}],scenarios:{shop:{steps}}}));
    await compileJourney(file,{signal:t.signal,compileProvider:{compilePredicate:async()=>({kind:'compiled',predicate:{version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:'confirmed'},value:true}]}})}});
    const {files,summary}=nativeControlExport(await frozenControlProject(file,t.signal));
    assert.equal(summary.runtimeCalls,0);
    for(const [name,text] of Object.entries(files))await writeFile(join(scripts,name),text);
    const child=spawn(process.execPath,[cli,'runtime','serve','--frozen',file,'--export',scripts,'--allow-generated','--json'],
      {env:{PATH:process.env.PATH,HOME:dir,TMPDIR:tmpdir(),MINIPERF_K6_PATH:process.env.MINIPERF_K6_PATH},stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);
    const [exit]=await once(child,'close');
    assert.equal(exit,0,stdout+stderr);
    assert.deepEqual(paths,['/order','/ship']);
    assert.ok(JSON.parse(stdout).receipts.some(r=>r.event==='decision'&&r.decisions===0));
  });
