// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {chmod,mkdir,mkdtemp,readFile,readdir,rm,symlink,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';
import {compileJourney} from '../dist/journey/api.js';

const cli=resolve('dist/cli.js'),pty=resolve('test/fixtures/ai-gate-pty.py');
const status200={version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]};

async function listen(t,handler){
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}
/** A project, a counted target, a scripted model on loopback and an empty PATH and home. */
async function setup(t,{steps,executor='http',saved=true,reply=()=>({predicate:status200}),page='{"ok":true}',users=1,iterations=1}={}){
  const dir=await mkdtemp(join(tmpdir(),'ai gate '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[],asked=[];
  const url=await listen(t,(req,res)=>{hits.push(req.url);res.writeHead(200,{'content-type':page.startsWith('<')?'text/html':'application/json'}).end(page);});
  const model=await listen(t,async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    asked.push(body);
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply(body))},finish_reason:'stop'}]}));
  });
  const env={PATH:join(dir,'bin'),HOME:dir,XDG_CONFIG_HOME:join(dir,'config'),TMPDIR:tmpdir(),TERM:'xterm'};
  await mkdir(env.PATH);
  await symlink('/usr/bin/git',join(env.PATH,'git'));
  if(saved){
    await mkdir(join(env.XDG_CONFIG_HOME,'miniperf'),{recursive:true});
    await writeFile(join(env.XDG_CONFIG_HOME,'miniperf','config.json'),
      JSON.stringify({compile:{provider:'local',model:'m',endpoint:model+'/v1'}}));
  }
  const file=join(dir,'shop.yaml'),lock=join(dir,'shop.lock.yaml');
  steps??=[{request:{url:url+'/order'}},{ai:'Expect status 200'}];
  await writeFile(file,stringify({version:1,execution:[{...(executor&&{executor}),scenario:'shop',iterations,concurrency:users}],
    scenarios:{shop:{steps:typeof steps==='function'?steps(url):steps}}}));
  const run=(args,extra={})=>new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:dir,env:{...env,...extra},timeout:60000},
    (error,stdout,stderr)=>done({code:error?error.code:0,output:stdout+stderr})));
  const terminal=(args,answers=[],extra={})=>new Promise((done,fail)=>{
    const child=spawn('python3',[pty]);
    let out='';
    child.stdout.on('data',chunk=>out+=chunk);
    child.on('error',fail);
    child.on('close',()=>done(JSON.parse(out)));
    child.stdin.end(JSON.stringify({argv:[process.execPath,cli,...args],cwd:dir,env:{...env,...extra},answers}));
  });
  return {dir,env,file,lock,url,hits,asked,run,terminal};
}

test('without a provider every command names the line and stops before traffic',async t=>{
  const s=await setup(t,{saved:false,steps:url=>[{request:{url,status:200}},{ai:'Expect status 200'}]});
  for(const args of [['compile','shop.yaml'],['compile','shop.yaml','--live'],['run','shop.yaml'],['ci'],
    ['compile','shop.yaml','--preview'],['run','shop.yaml','--allow-generated']]){
    const result=await s.run(args);
    assert.notEqual(result.code,0,args.join(' '));
    assert.match(result.output,/shop\.yaml:\d+ "Expect status 200" needs an AI provider to compile\./,args.join(' '));
  }
  for(const args of [['compile','shop.yaml','--executor','k6','--output','out'],['run','shop.yaml','--executor','k6','--allow-generated'],['plan','shop.yaml','--executor','k6']]){
    const result=await s.run(args);
    assert.notEqual(result.code,0,args.join(' '));
    assert.match(result.output,/shop\.yaml:\d+ "Expect status 200" cannot be compiled for --executor\. Write it as an explicit check: https:/,args.join(' '));
  }
  await assert.rejects(compileJourney(s.file,{signal:t.signal}),/"Expect status 200" needs an AI provider[\s\S]*Compile it in a terminal first: miniperf compile /);
  const previous=process.cwd();
  process.chdir(s.dir);
  try{
    const {AssistantService}=await import('../dist/assistant/service.js');
    await assert.rejects(new AssistantService(s.dir).previewCompilation('shop.yaml',false),/needs an AI provider[\s\S]*miniperf compile shop\.yaml/);
  }finally{process.chdir(previous);}
  assert.deepEqual(s.hits,[]);
  assert.equal(existsSync(s.lock),false);
});

test('a native request needs a provider once, then replays from the intent lock',async t=>{
  let request;
  const s=await setup(t,{steps:url=>{request={method:'GET',url:url+'/items',status:200,followRedirects:false};
    return [{ai:{action:'request',instruction:'GET '+url+'/items and expect 200'}}];},reply:()=>({steps:[{request}]})});
  const bare={XDG_CONFIG_HOME:join(s.dir,'none')};
  const refused=await s.run(['compile','shop.yaml','--executor','k6','--output','out'],bare);
  assert.match(refused.output,/shop\.yaml:\d+ "GET [^"]+ and expect 200" needs an AI provider/);
  assert.equal((await s.run(['compile','shop.yaml','--executor','k6','--output','out'])).code,0);
  assert.equal(s.asked.length,1);
  const again=await s.run(['compile','shop.yaml','--executor','k6','--output','again'],bare);
  assert.equal(again.code,0,again.output);
  const replay=await s.run(['run','shop.yaml','--executor','k6','--allow-generated'],bare);
  assert.doesNotMatch(replay.output,/needs an AI provider/);
  assert.equal(s.asked.length,1);
});

test('on a terminal run asks before new actions run; No writes nothing and Yes is not asked again',async t=>{
  const s=await setup(t);
  for(const answer of ['n\r','\x03','\x04']){
    const result=await s.terminal(['run','shop.yaml','--plain'],[['Run these actions? [y/N]',answer]]);
    assert.equal(result.code,1,result.output);
    assert.match(result.output,/Compiling 1 step with local…[\s\S]*New actions from AI:[\s\S]*Expect status 200\s+→\s+status equals 200/);
    assert.match(result.output,/Nothing was run\. The lock is unchanged\./);
    assert.equal(existsSync(s.lock),false);
    assert.deepEqual(s.hits,[]);
  }
  const yes=await s.terminal(['run','shop.yaml'],[['Run these actions? [y/N]','y\r'],['COMPLETED','q']]);
  assert.equal(yes.code,0,yes.output);
  // The dashboard opens only after the answer.
  assert.equal(yes.output.slice(0,yes.output.indexOf('Run these actions?')).includes('\x1b[?1049h'),false);
  assert.match(yes.output,/Actions saved in shop\.lock\.yaml\. Commit it, and use --frozen in CI\./);
  const asked=s.asked.length,again=await s.terminal(['run','shop.yaml','--plain']);
  assert.equal(again.code,0,again.output);
  assert.doesNotMatch(again.output,/Run these actions|Compiling/);
  assert.equal(s.asked.length,asked);
  // Without a terminal the same lock is refused as before.
  assert.match((await s.run(['run','shop.yaml'])).output,/Run with --frozen after review/);
});

test('without a terminal a saved default is called only with --allow-generated, and ci never asks',async t=>{
  const s=await setup(t);
  for(const args of [['run','shop.yaml'],['run','shop.yaml','--json']]){
    const result=await s.run(args);
    assert.match(result.output,/needs an AI provider to compile\.\nCompile first: miniperf compile shop\.yaml, then commit shop\.lock\.yaml/);
  }
  const ci=await s.terminal(['ci','--tests','shop.yaml']);
  assert.notEqual(ci.code,0,ci.output);
  assert.match(ci.output,/Compile first/);
  assert.doesNotMatch(ci.output,/Run these actions/);
  assert.equal(s.asked.length,0);
  const allowed=await s.run(['run','shop.yaml','--allow-generated','--no-share-page']);
  assert.equal(allowed.code,0,allowed.output);
  assert.equal(s.asked.length,1);
});

test('compile explains each line, and the printed setup command is accepted',async t=>{
  const s=await setup(t);
  assert.match((await s.run(['compile','shop.yaml'])).output,/Expect status 200\s+compiled \(new\)/);
  assert.match((await s.run(['compile','shop.yaml'])).output,/Expect status 200\s+reused/);
  const json=JSON.parse((await s.run(['compile','shop.yaml','--json'])).output);
  assert.equal(typeof json.steps,'number');
  assert.equal(json.schemaVersion,'1.2.0');
  assert.equal(json.lines[0].result,'reused');
  const use=await s.run(['ai','use','openai','--model','NAME','--api-key-env','OPENAI_API_KEY']);
  assert.equal(use.code,0,use.output);
});

test('a compiled project sends no probe and saves nothing, whatever agents are installed',async t=>{
  const s=await setup(t,{saved:false,steps:url=>[{request:{url}}]});
  for(const name of ['codex','claude']){
    await writeFile(join(s.env.PATH,name),'#!/bin/sh\n: > "$HOME/probed"\nexit 1\n');
    await chmod(join(s.env.PATH,name),0o755);
  }
  for(const command of ['compile','run'])assert.equal((await s.terminal([command,'shop.yaml',...command==='run'?['--plain']:[]])).code,0);
  assert.equal((await readdir(s.dir)).includes('probed'),false);
  assert.equal(existsSync(s.env.XDG_CONFIG_HOME),false);
});

const shop='<html><body><button onclick="fetch(\'/bought\')">Sign in</button></body></html>';
const browser={executor:null,page:shop,steps:url=>[{go:url+'/'},{ai:'Click Sign in'}],
  reply:body=>body.includes('\\"view\\"')?{steps:[{click:{role:'button',name:'Sign in'}},{done:true,left:[]}]}:{steps:[],left:[]}};

// feature: cliFlags/no-share-page
test('a line that needs the page: without a terminal it stops with the command that compiles it',async t=>{
  const s=await setup(t,browser);
  const stopped=await s.run(['run','shop.yaml','--allow-generated']);
  assert.match(stopped.output,/shop\.yaml:\d+ "Click Sign in" needs to see the page\. Compile it once: miniperf compile shop\.yaml --allow-generated/);
  const off=await s.run(['compile','shop.yaml','--allow-generated','--no-share-page']);
  assert.match(off.output,/needs to see the page\. Run again without --no-share-page/);
  assert.deepEqual(s.hits,[]);
  const compiled=await s.run(['compile','shop.yaml','--allow-generated']);
  assert.equal(compiled.code,0,compiled.output);
  assert.match(compiled.output,/MiniPerf will send what the page shows, as text and if needed as a screenshot, to local\.[\s\S]*Turn this off with --no-share-page\./);
});

test('the command that compiles a page through a tunnel keeps the tunnel, without its address',async t=>{
  const s=await setup(t,{...browser,steps:()=>[{go:'${tunnel.app}/'},{ai:'Click Sign in'}]});
  const stopped=await s.run(['run','shop.yaml','--allow-generated','--tunnel','app=APP'],{APP:'https://app.example'});
  assert.match(stopped.output,/miniperf compile shop\.yaml --live --allow-generated --tunnel app=ENV_NAME\n/);
  assert.doesNotMatch(stopped.output,/app\.example/);
});

test('on a terminal a line that needs the page is asked about once; No opens nothing',async t=>{
  const s=await setup(t,browser);
  const no=await s.terminal(['run','shop.yaml','--plain'],[['Continue? [y/N]','n\r']]);
  assert.equal(no.code,1,no.output);
  assert.match(no.output,/1 step needs to see the page:[\s\S]*Click Sign in[\s\S]*Nothing was opened and the lock is unchanged\./);
  assert.deepEqual(s.hits,[]);
  assert.equal(existsSync(s.lock),false);
  const yes=await s.terminal(['run','shop.yaml','--plain'],[['Continue? [y/N]','y\r']]);
  assert.equal(yes.code,0,yes.output);
  assert.doesNotMatch(yes.output,/Run these actions/);
  assert.match(await readFile(s.lock,'utf8'),/name: Sign in/);
});

// feature: cliFlags/no-share-page
test('run says what goes to which provider before it sends the page, and --no-share-page sends none of it',async t=>{
  const s=await setup(t,browser),page=()=>s.asked.filter(body=>body.includes('\\"view\\"'));
  const no=await s.terminal(['run','shop.yaml','--plain'],[['Continue? [y/N]','n\r']]);
  assert.match(no.output,/send what the page shows, as text and if needed as a screenshot, to local\. Passwords and field values are left out\./);
  assert.deepEqual(page(),[]);
  const off=await s.terminal(['run','shop.yaml','--plain','--no-share-page']);
  assert.equal(off.code,1,off.output);
  assert.match(off.output,/needs to see the page\./);
  assert.deepEqual([page(),s.hits],[[],[]]);
});

test('for more than one user or iteration a second question comes before the load, and No runs none',async t=>{
  for(const load of [{users:2},{iterations:2}]){
    const s=await setup(t,{...browser,...load});
    const result=await s.terminal(['run','shop.yaml','--plain'],[['Continue? [y/N]','y\r'],['Run these actions? [y/N]','n\r']]);
    assert.equal(result.code,1,result.output);
    assert.match(result.output,/Nothing was run\. The lock is unchanged\./);
    // The one press is the compile pass. A load would add two.
    assert.equal(s.hits.filter(hit=>hit==='/bought').length,1,s.hits.join());
    assert.equal(existsSync(s.lock),false);
  }
});

test('a run that may ask about the page asks that before any secret',async t=>{
  const s=await setup(t,{...browser,page:'<html><body><input id="code"><button>Sign in</button></body></html>',
    steps:url=>[{go:url+'/'},{type:{css:'#code',value:'${secret.CODE}'}},{ai:'Click Sign in'}]});
  const no=await s.terminal(['run','shop.yaml','--plain'],[['Continue? [y/N]','n\r']]);
  assert.equal(no.code,1,no.output);
  assert.doesNotMatch(no.output,/Secret CODE/);
  const yes=await s.terminal(['run','shop.yaml','--plain'],
    [['Continue? [y/N]','y\r'],['Secret CODE (hidden):','1234\r'],['Save CODE for this project?','n\r']]);
  assert.equal(yes.code,0,yes.output);
  assert.equal(yes.output.match(/Secret CODE/g).length,1);
});

test('compile --preview --step shows the reviewed entry of a compiled line',async t=>{
  const s=await setup(t,{steps:url=>[{request:{url:url+'/order'}},{id:'check',ai:'Expect status 200'}]});
  assert.equal((await s.run(['compile','shop.yaml'])).code,0);
  const before=await readFile(s.lock,'utf8');
  const preview=await s.run(['compile','shop.yaml','--preview','--step','check']);
  assert.equal(preview.code,0,preview.output);
  assert.equal(s.asked.length,1);
  assert.equal(await readFile(s.lock,'utf8'),before);
});

test('the commands printed without a terminal work from the folder they were printed in',async t=>{
  const s=await setup(t);
  await mkdir(join(s.dir,'tests'));
  await writeFile(join(s.dir,'tests','e.yaml'),await readFile(s.file,'utf8'));
  const run=await s.run(['run','tests/e.yaml']);
  assert.match(run.output,/Compile first: miniperf compile tests\/e\.yaml, then commit tests\/e\.lock\.yaml/);
  const bare=await setup(t,{saved:false});
  for(const args of [['compile','shop.yaml'],['run','shop.yaml','--allow-generated']])
    assert.match((await bare.run(args)).output,/Set one up once: miniperf ai use codex \(or claude, cursor, agy\), or with a key: /);
});
