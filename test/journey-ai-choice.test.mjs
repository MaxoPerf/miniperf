// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {chmod,cp,mkdir,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney} from '../dist/journey/api.js';

// Which provider is chosen and when, what is shared by default and what needs no provider at all.
const cli=resolve('dist/cli.js'),pty=resolve('test/fixtures/ai-gate-pty.py');
const status200={version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]};
const commands={codex:'codex',claude:'claude'};

async function listen(t,handler){
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}
/** A counted target, a scripted model, fake agent commands on an otherwise empty PATH and an empty home. */
async function setup(t,{steps,project,saved=false,agents=[],reply=()=>({predicate:status200}),page='{"ok":true}'}={}){
  const dir=await mkdtemp(join(tmpdir(),'ai choice '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[],asked=[];
  const url=await listen(t,(req,res)=>{hits.push(req.url);res.writeHead(200,{'content-type':page.startsWith('<')?'text/html':'application/json'}).end(page);});
  const model=await listen(t,async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    asked.push(body);
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply(body))},finish_reason:'stop'}]}));
  });
  const env={PATH:join(dir,'bin'),HOME:dir,XDG_CONFIG_HOME:join(dir,'config'),TMPDIR:tmpdir(),TERM:'xterm',
    ...process.env.MINIPERF_TEST_CHROME&&{MINIPERF_TEST_CHROME:process.env.MINIPERF_TEST_CHROME}};
  await mkdir(env.PATH);
  await symlink('/usr/bin/git',join(env.PATH,'git'));
  const log=join(dir,'agent-calls');
  await writeFile(log,'');
  for(const name of agents){
    await writeFile(join(env.PATH,commands[name]),`#!${process.execPath}
const fs=require('node:fs');
let input='';
process.stdin.on('data',chunk=>input+=chunk).on('end',()=>{
  const probe=input.match(/#probe-[0-9a-f]{8}/)?.[0];
  fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({name:${JSON.stringify(name)},probe:!!probe})+'\\n');
  console.log(JSON.stringify(probe?{steps:[{click:{css:probe}}]}:{predicate:${JSON.stringify(status200)}}));
});
`);
    await chmod(join(env.PATH,commands[name]),0o755);
  }
  const config=join(env.XDG_CONFIG_HOME,'miniperf','config.json');
  if(saved){
    await mkdir(join(env.XDG_CONFIG_HOME,'miniperf'),{recursive:true});
    await writeFile(config,JSON.stringify({compile:{provider:'local',model:'m',endpoint:model+'/v1'}}));
  }
  const file=join(dir,'shop.yaml'),lock=join(dir,'shop.lock.yaml');
  steps??=url=>[{request:{url:url+'/order'}},{ai:'Expect status 200'}];
  const write=(value)=>writeFile(file,stringify(value));
  await write(project?project(url):{version:1,execution:[{executor:'http',scenario:'shop',iterations:1,concurrency:1}],
    scenarios:{shop:{steps:steps(url)}}});
  const run=(args,extra={})=>new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:dir,env:{...env,...extra},timeout:60000},
    (error,stdout,stderr)=>done({code:error?error.code:0,output:stdout+stderr})));
  const terminal=(args,answers=[])=>new Promise((done,fail)=>{
    const child=spawn('python3',[pty]);
    let out='';
    child.stdout.on('data',chunk=>out+=chunk);
    child.on('error',fail);
    child.on('close',()=>done(JSON.parse(out)));
    child.stdin.end(JSON.stringify({argv:[process.execPath,cli,...args],cwd:dir,env,answers}));
  });
  const agentCalls=async()=>(await readFile(log,'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line));
  const probes=async()=>(await agentCalls()).filter(call=>call.probe).length;
  const savedProvider=async()=>existsSync(config)?JSON.parse(await readFile(config,'utf8')).compile.provider:undefined;
  const edit=async change=>{const doc=parse(await readFile(file,'utf8'));change(doc);await write(doc);};
  return {dir,env,file,lock,url,hits,asked,run,terminal,agentCalls,probes,savedProvider,edit};
}
const addCheck=doc=>doc.scenarios.shop.steps.push({ai:'Expect status 204'});

test('the first compile with nothing saved chooses once; the next command sends no probe',async t=>{
  const s=await setup(t,{agents:['claude']});
  const first=await s.terminal(['compile','shop.yaml']);
  assert.equal(first.code,0,first.output);
  assert.match(first.output,/AI provider: claude \(saved for compile and run\)/);
  assert.equal(await s.savedProvider(),'claude');
  assert.equal(await s.probes(),1);
  await s.edit(addCheck);
  const second=await s.terminal(['compile','shop.yaml']);
  assert.equal(second.code,0,second.output);
  assert.doesNotMatch(second.output,/Checking|No AI provider chosen/);
  assert.equal(await s.probes(),1);
  assert.equal((await s.agentCalls()).length,3);
});

test('the first run with nothing saved asks which agent once, then only compiles',async t=>{
  const s=await setup(t,{agents:['codex','claude']});
  const first=await s.terminal(['run','shop.yaml','--plain'],[['Use which one? [1]','2\r'],['Run these actions? [y/N]','y\r']]);
  assert.equal(first.code,0,first.output);
  assert.equal(await s.savedProvider(),'claude');
  assert.equal(await s.probes(),2);
  await s.edit(addCheck);
  const second=await s.terminal(['run','shop.yaml','--plain'],[['Run these actions? [y/N]','n\r']]);
  assert.match(second.output,/Compiling 1 step with claude…/);
  assert.doesNotMatch(second.output,/Use which one|Checking/);
  assert.equal(await s.probes(),2);
});

test('without a terminal an agent only on PATH compiles, unprobed and unsaved',async t=>{
  const s=await setup(t,{agents:['claude']});
  const compiled=await s.run(['compile','shop.yaml']);
  assert.equal(compiled.code,0,compiled.output);
  assert.match(compiled.output,/AI provider: claude \(detected on PATH as claude\)/);
  await rm(s.lock);
  const unasked=await s.run(['run','shop.yaml']);
  assert.match(unasked.output,/needs an AI provider to compile/);
  assert.equal((await s.agentCalls()).length,1);
  const ran=await s.run(['run','shop.yaml','--allow-generated']);
  assert.equal(ran.code,0,ran.output);
  assert.equal(await s.probes(),0);
  assert.equal(await s.savedProvider(),undefined);
});

test('no probe for --frozen or for a project that is already compiled',async t=>{
  const s=await setup(t,{agents:['codex','claude']});
  for(const args of [['compile','shop.yaml','--frozen'],['run','shop.yaml','--frozen','--plain']]){
    const result=await s.terminal(args);
    assert.notEqual(result.code,0,result.output);
  }
  assert.deepEqual(await s.agentCalls(),[]);
  assert.equal(await s.savedProvider(),undefined);
  // Compiled once by name, so nothing is saved.
  const named=await s.run(['compile','shop.yaml','--compile-provider','claude']);
  assert.equal(named.code,0,named.output);
  for(const args of [['compile','shop.yaml'],['run','shop.yaml','--plain'],['run','shop.yaml','--frozen','--plain']]){
    const result=await s.terminal(args);
    assert.equal(result.code,0,result.output);
    assert.doesNotMatch(result.output,/Run these actions|Use which one|Compiling/);
  }
  assert.equal((await s.agentCalls()).length,1);
  assert.equal(await s.savedProvider(),undefined);
});

const shop='<html><body><button>Sign in</button></body></html>';
const needsPage={page:shop,project:url=>({version:1,execution:[{scenario:'shop',iterations:1,concurrency:1}],
  scenarios:{shop:{steps:[{go:url+'/'},{ai:'Click Sign in'}]}}})};
/** Returns no actions until it sees the page. */
function pageProvider(){
  const pages=[];
  return {pages,compile:async(instruction,access,page)=>{if(!page)return [];pages.push(page);return [{click:{role:'button',name:'Sign in'}}];}};
}

test('SDK: a page is shared by default with allowGenerated, never with sharePage false or without consent',async t=>{
  for(const [options,shares] of [[{allowGenerated:true},true],[{allowGenerated:true,sharePage:true},true],
    [{allowGenerated:true,sharePage:false},false],[{},false],[{sharePage:true},false]]){
    const s=await setup(t,needsPage),provider=pageProvider(),label=JSON.stringify(options);
    const work=compileJourney(s.file,{signal:t.signal,compileProvider:provider,...options});
    if(shares){
      await work;
      assert.ok(provider.pages.length,label);
    }else{
      await assert.rejects(work,/needs to see the page|--allow-generated|allowGenerated/,label);
      assert.deepEqual(provider.pages,[],label);
      assert.deepEqual(s.hits,[],label);
      assert.equal(existsSync(s.lock),false,label);
    }
  }
});

test('--share-page changes nothing and run accepts --no-share-page',async t=>{
  const s=await setup(t,{saved:true});
  assert.equal((await s.run(['compile','shop.yaml'])).code,0);
  const lock=await readFile(s.lock,'utf8');
  for(const args of [['compile','shop.yaml','--preview'],['compile','shop.yaml','--frozen']]){
    const plain=await s.run(args),shared=await s.run([...args,'--share-page']);
    assert.equal(plain.code,0,plain.output);
    assert.deepEqual(shared,plain);
  }
  for(const args of [['run','shop.yaml','--frozen'],['run','shop.yaml','--frozen','--no-share-page'],['run','shop.yaml','--frozen','--share-page']]){
    const result=await s.run(args);
    assert.equal(result.code,0,args.join(' ')+'\n'+result.output);
  }
  assert.equal(await readFile(s.lock,'utf8'),lock);
  assert.equal(s.asked.length,1);
});

test('compile --live of an HTTP step with allow works without a sharing option',async t=>{
  let request;
  const s=await setup(t,{saved:true,reply:()=>({steps:[{request}],left:[]}),steps:url=>{
    request={method:'GET',url:url+'/items',status:200,followRedirects:false};
    return [{ai:{instruction:'GET '+url+'/items and expect 200',allow:{origins:[url],methods:['GET']}}}];}});
  const result=await s.run(['compile','shop.yaml','--live','--allow-generated']);
  assert.equal(result.code,0,result.output);
  assert.doesNotMatch(result.output,/send what the page shows/);
  assert.match(await readFile(s.lock,'utf8'),/\/items/);
});

test('a portable export refuses an English check; a k6 driver journey still compiles it with AI',async t=>{
  const s=await setup(t,{saved:true,steps:url=>[{request:{url:url+'/order',status:200}},{ai:'Expect status 200'}]});
  for(const command of ['plan','compile']){
    const result=await s.run([command,'shop.yaml','--executor','k6','--portable',...command==='compile'?['--output','out']:[]]);
    assert.notEqual(result.code,0,result.output);
    assert.match(result.output,/shop\.yaml:\d+ "Expect status 200" cannot be compiled for --executor\. Write it as an explicit check: https:/);
  }
  assert.deepEqual([s.hits,s.asked,existsSync(join(s.dir,'out'))],[[],[],false]);
  await s.edit(doc=>{doc.execution[0].driver='k6';});
  const driver=await s.run(['compile','shop.yaml']);
  assert.equal(driver.code,0,driver.output);
  assert.equal(s.asked.length,1);
});

for(const executions of [1,2])
  test('after one compile --executor k6, run --executor k6 needs no provider with '+executions+' execution(s)',async t=>{
    const names=['first','second'].slice(0,executions);
    let url;
    const s=await setup(t,{saved:true,reply:body=>({steps:[{request:{method:'GET',url:url+'/'+names.find(name=>body.includes('/'+name)),status:200,followRedirects:false}}]}),
      project:base=>{url=base;return {version:1,execution:names.map(scenario=>({executor:'http',scenario,iterations:1,concurrency:1})),
        scenarios:Object.fromEntries(names.map(name=>[name,{steps:[{ai:{action:'request',instruction:'GET '+base+'/'+name+' and expect 200'}}]}]))};}});
    const compiled=await s.run(['compile','shop.yaml','--executor','k6','--output','out']);
    assert.equal(compiled.code,0,compiled.output);
    assert.equal(s.asked.length,executions);
    // No k6 here: reaching the launch shows that nothing asked for a provider first.
    const result=await s.run(['run','shop.yaml','--executor','k6','--allow-generated'],
      {XDG_CONFIG_HOME:join(s.dir,'none'),MINIPERF_K6_PATH:join(s.dir,'no-k6')});
    assert.doesNotMatch(result.output,/needs an AI provider|Compiling/);
    assert.match(result.output,/Native program unavailable|unavailable/);
    assert.equal(s.asked.length,executions);
  });

test('after an edit of step 1 an untouched old line needs no provider and a changed one does',async t=>{
  for(const version of ['0.1.1-http','0.1.15-http']){
    const dir=await mkdtemp(join(tmpdir(),'ai choice old '));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    await cp(new URL('fixtures/native-locks/'+version+'/',import.meta.url),dir,{recursive:true});
    const file=join(dir,'shop.yaml'),lock=join(dir,'shop.lock.yaml');
    const doc=parse(await readFile(file,'utf8')),steps=doc.scenarios.shop.steps;
    const before=parse(await readFile(lock,'utf8'));
    steps[0]={request:{url:'http://127.0.0.1:8765/other',status:200}};
    await writeFile(file,stringify(doc));
    await compileJourney(file,{signal:t.signal});
    const after=parse(await readFile(lock,'utf8')),kept=after.scenarios.shop.steps.filter(row=>row.provider==='native');
    for(const old of before.scenarios.shop.steps.slice(1))
      assert.deepEqual(kept.find(row=>row.id===old.id)?.actions,old.actions,version+' '+old.id);
    assert.deepEqual(after.scenarios.shop.controls?.map(row=>row.provider),before.scenarios.shop.controls?.map(row=>row.provider),version);
    steps[2]={ai:'Expect status 201'};
    await writeFile(file,stringify(doc));
    const stale=await readFile(lock,'utf8');
    await assert.rejects(compileJourney(file,{signal:t.signal}),error=>{
      assert.match(error.message,/"Expect status 201" needs an AI provider/,version);
      assert.equal(error.message.match(/needs an AI provider/g).length,1,error.message);
      return true;
    });
    assert.equal(await readFile(lock,'utf8'),stale);
  }
});
