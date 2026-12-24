// tier: e2e
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {chmodSync,cpSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import {parse,stringify} from 'yaml';
import {x} from 'tar';
import {packCli} from '../scripts/cli-archive.mjs';

// One scenario per promise, each against the archive that `npm publish` would send, run in an empty folder.
// Every command gets an empty HOME and a PATH of its own, so no real AI provider, load tool or account is in reach.
const root=fileURLToPath(new URL('../',import.meta.url));
const fixtures=fileURLToPath(new URL('./fixtures/',import.meta.url));
const terminalScript=join(fixtures,'ai-gate-pty.py');
let packed,cli;

before(async()=>{
  packed=mkdtempSync(join(tmpdir(),'wave2-pack-'));
  const {archives:[archive]}=await packCli(join(packed,'out'));
  await x({file:archive,cwd:packed});
  // The archive carries the SDK. Its registry dependencies come from the checkout, not from the network.
  symlinkSync(join(root,'node_modules'),join(packed,'node_modules'),'junction');
  cli=join(packed,'package/dist/cli.js');
},{timeout:120000});
after(()=>rmSync(packed,{recursive:true,force:true}));

async function listen(t,handler){
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}

async function workspace(t){
  const dir=mkdtempSync(join(tmpdir(),'wave2 ')),home=mkdtempSync(join(tmpdir(),'wave2-home-'));
  t.after(()=>{for(const path of [dir,home])rmSync(path,{recursive:true,force:true});});
  const seen=[],asked=[];
  const base=await listen(t,(req,res)=>{
    seen.push(req.method+' '+req.url);
    res.statusCode=req.url.startsWith('/broken')?500:200;
    res.setHeader('content-type','application/json');
    res.end('{"state":"confirmed","status":"ok"}');
  });
  const env={PATH:join(home,'bin'),HOME:home,XDG_CONFIG_HOME:join(home,'config'),TMPDIR:tmpdir(),TERM:'xterm',
    MINIPERF_ALLOW_UNSIGNED_PLUGINS:'1'};
  mkdirSync(env.PATH);
  symlinkSync('/usr/bin/git',join(env.PATH,'git'));
  const write=(file,value)=>{
    mkdirSync(join(dir,file,'..'),{recursive:true});
    writeFileSync(join(dir,file),typeof value==='string'?value:stringify(value));
  };
  const read=file=>readFileSync(join(dir,file),'utf8');
  const exec=(command,args,input,extra)=>new Promise(done=>{
    const child=spawn(command,args,{cwd:dir,env:{...env,...extra},timeout:60000});
    let stdout='',stderr='';
    child.stdout.on('data',chunk=>{stdout+=chunk;});
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    child.stdin.end(input);
    child.on('close',status=>done({status,stdout,stderr,all:stdout+stderr}));
  });
  const run=(args,extra,input='')=>exec(process.execPath,[cli,...args],input,extra);
  // A real pseudo-terminal: `answers` are pairs of words to wait for and keys to type.
  const terminal=async(args,answers=[],extra={})=>{
    const result=await exec('/usr/bin/python3',[terminalScript],
      JSON.stringify({argv:[process.execPath,cli,...args],cwd:dir,env:{...env,...extra},answers}));
    const {code,output}=JSON.parse(result.stdout);
    return {status:code,all:output};
  };
  // A scripted model on loopback, saved as the user's provider. Every request body is kept.
  const provider=async reply=>{
    const url=await listen(t,async(req,res)=>{
      let body='';
      for await(const chunk of req)body+=chunk;
      asked.push(body);
      const content=JSON.parse(body).messages.at(-1).content;
      const said=await reply(JSON.parse(typeof content==='string'?content:content[0].text));
      res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(said)},finish_reason:'stop'}]}));
    });
    mkdirSync(join(env.XDG_CONFIG_HOME,'miniperf'),{recursive:true});
    writeFileSync(join(env.XDG_CONFIG_HOME,'miniperf','config.json'),
      JSON.stringify({compile:{provider:'local',model:'m',endpoint:url+'/v1'}}));
  };
  return {dir,home,env,base,seen,asked,write,read,exec,run,terminal,provider};
}

const journey=(steps,more={},row={iterations:1})=>({version:1,execution:[{executor:'http',scenario:'shop',...row}],
  scenarios:{shop:{steps}},...more});
const criteria=(...rules)=>({reporting:[{module:'passfail',criteria:rules}]});
const statusOk={predicate:{version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]}};
const lastRun=w=>w.read('.miniperf/last-run').split('\n')[0];
const summaryOf=w=>JSON.parse(readFileSync(join(lastRun(w),'run-summary.json'),'utf8'));
const inspected=async w=>JSON.parse((await w.run(['inspect'])).stdout).run;
const needsProvider=/needs an AI provider/;

test('AC4 strict run',{timeout:130000},async t=>{
  const w=await workspace(t);
  const invalid=join(fixtures,'invalid-journeys');
  cpSync(invalid,w.dir,{recursive:true});
  const problems=Object.entries(JSON.parse(readFileSync(join(invalid,'expected.json'),'utf8')))
    .filter(([,problem])=>problem.code==='unknown_key');
  for(const name of readdirSync(w.dir,{recursive:true}).filter(name=>name.endsWith('.yaml')))
    w.write(name,w.read(name).replaceAll('127.0.0.1:9',w.base.slice(7)));
  assert.ok(problems.length>5);
  for(const [name,{line,column,message}] of problems){
    const result=await w.run(['run',name]);
    assert.equal(result.status,1,name+'\n'+result.all);
    assert.ok(result.all.includes(':'+line+':'+column),name+'\n'+result.all);
    assert.ok(result.all.replace(/\s+/g,' ').includes(message),name+'\n'+result.all);
  }
  assert.deepEqual(w.seen,[],'no request before the file is valid');
});

test('AC12 no provider, no compile and no traffic',{timeout:120000},async t=>{
  const w=await workspace(t);
  w.write('shop.yaml',journey([{request:{url:w.base+'/order',status:200}},'Expect status 200']));
  for(const args of [['compile','shop.yaml'],['compile','shop.yaml','--live'],['run','shop.yaml'],
    ['run','shop.yaml','--allow-generated'],['ci','--tests','shop.yaml']]){
    const result=await w.run(args);
    assert.notEqual(result.status,0,args.join(' '));
    assert.match(result.all,/shop\.yaml:\d+ "Expect status 200" needs an AI provider to compile\./,args.join(' '));
  }
  assert.deepEqual(w.seen,[]);
  assert.equal(existsSync(join(w.dir,'shop.lock.yaml')),false);
});

test('AC13 old locks and explicit projects need no provider',{timeout:120000},async t=>{
  const w=await workspace(t);
  cpSync(join(fixtures,'native-locks'),w.dir,{recursive:true});
  for(const name of readdirSync(join(fixtures,'native-locks')))for(const frozen of [['--frozen'],[]]){
    const lock=name+'/shop.lock.yaml',before=w.read(lock);
    const result=await w.run(['compile',name+'/shop.yaml',...frozen]);
    assert.equal(result.status,0,name+' '+frozen+'\n'+result.all);
    assert.equal(w.read(lock),before,name+' '+frozen);
  }
  const changed='0.1.15-http/shop.yaml';
  w.write(changed,w.read(changed).replace('Expect status 200','Expect status 201'));
  const asks=await w.run(['compile',changed]);
  assert.notEqual(asks.status,0,asks.all);
  assert.match(asks.all,/"Expect status 201" needs an AI provider/);
  w.write('explicit.yaml',journey([{request:{url:w.base+'/o',status:200}}]));
  for(const command of ['compile','run']){
    const result=await w.run([command,'explicit.yaml']);
    assert.equal(result.status,0,result.all);
    assert.doesNotMatch(result.all,needsProvider);
  }
});

test('AC14 secret sentences',{timeout:120000},async t=>{
  const w=await workspace(t);
  const type=(css,name)=>({type:{css,value:'${secret.'+name+'}'}});
  await w.provider(data=>({steps:[...data.instruction.includes('PIN')?[type('#pin','PIN')]:[type('#user','USER'),type('#password','PASS')]],left:[]}));
  const secrets={USER:'someone-31337',PASS:'hunter2-31337',PIN:'987654-31337'};
  w.write('login.yaml',{version:1,execution:[{scenario:'shop',iterations:1}],scenarios:{shop:{steps:[
    {go:w.base+'/'},'Log in as ${secret.USER} with password ${secret.PASS}','Use ${secret.PIN} as the PIN']}}});
  for(const [name,value] of Object.entries(secrets)){
    const set=await w.run(['secret','set',name,'--for','login.yaml'],{},value+'\n');
    assert.equal(set.status,0,set.all);
  }
  const compiled=await w.run(['compile','login.yaml','--allow-generated','--no-share-page'],secrets);
  assert.equal(compiled.status,0,compiled.all);
  const lock=w.read('login.lock.yaml');
  for(const name of Object.keys(secrets))assert.ok(lock.includes('value: ${secret.'+name+'}'),lock);
  assert.ok(w.asked.length);
  for(const value of Object.values(secrets))
    assert.ok(![...w.asked,lock,compiled.all].join('\n').includes(value),value);
  const calls=w.asked.length;
  w.write('literal.yaml',journey(['Log in as ${secret.USER} with password hunter2']));
  const refused=await w.run(['compile','literal.yaml','--allow-generated'],secrets);
  assert.notEqual(refused.status,0,refused.all);
  assert.match(refused.all,/secret reference/);
  assert.equal(w.asked.length,calls,'refused before any provider call');
});

test('AC15 the question before new actions run',{timeout:180000},async t=>{
  const w=await workspace(t);
  await w.provider(()=>statusOk);
  w.write('shop.yaml',journey([{request:{url:w.base+'/order'}},'Expect status 200']));
  const question='Run these actions? [y/N]',lock=join(w.dir,'shop.lock.yaml');
  // Enter takes the default, then n, Ctrl+C and end of input.
  for(const answer of ['\r','n\r','\x03','\x04']){
    const result=await w.terminal(['run','shop.yaml','--plain'],[[question,answer]]);
    assert.equal(result.status,1,result.all);
    assert.match(result.all,/Expect status 200\s+→\s+status equals 200/);
    assert.match(result.all,/Nothing was run\. The lock is unchanged\./);
    assert.equal(existsSync(lock),false);
  }
  assert.deepEqual(w.seen,[]);
  for(const [args,extra] of [[['run','shop.yaml'],{CI:'true'}],[['run','shop.yaml','--json'],{}]]){
    const result=await w.terminal(args,[],extra);
    assert.notEqual(result.status,0,result.all);
    assert.ok(!result.all.includes(question),result.all);
  }
  const yes=await w.terminal(['run','shop.yaml','--plain'],[[question,'y\r']]);
  assert.equal(yes.status,0,yes.all);
  const calls=w.asked.length,again=await w.terminal(['run','shop.yaml','--plain']);
  assert.equal(again.status,0,again.all);
  assert.ok(!again.all.includes(question),again.all);
  assert.equal(w.asked.length,calls);
  assert.match((await w.run(['compile','shop.yaml'])).all,/Expect status 200\s+reused/);
  w.write('shop.yaml',journey([{request:{url:w.base+'/order'}},'Expect status 204']));
  assert.match((await w.run(['compile','shop.yaml'])).all,/Expect status 204\s+compiled \([^)]+\)/);
});

const labelled=(w,path,label='Get order')=>({label,request:{url:w.base+path}});

test('AC16 failure criteria on a journey',{timeout:120000},async t=>{
  const w=await workspace(t);
  const run=async(steps,rule)=>{
    w.write('shop.yaml',journey(steps,criteria(rule)));
    return w.run(['run','shop.yaml']);
  };
  for(const [steps,rule,status] of [
    [[labelled(w,'/o')],'p95 of Get order > 0ms',3],
    [[labelled(w,'/o')],'p95 of Get order > 30s',0],
    [[labelled(w,'/broken')],'fail > 1%',3],
    [[labelled(w,'/o')],'fail > 1%',0],
  ]){
    const result=await run(steps,rule);
    assert.equal(result.status,status,rule+'\n'+result.all);
  }
  w.seen.length=0;
  for(const [key,value] of [['thresholds',{p95:'500ms'}],['expect',{p95:'500ms'}]]){
    w.write('goal.yaml',journey([labelled(w,'/o')],{[key]:value}));
    const result=await w.run(['run','goal.yaml']);
    assert.equal(result.status,1,result.all);
    assert.match(result.all,new RegExp('Unknown key '+key+'[\\s\\S]*failure criteria','i'));
  }
  assert.deepEqual(w.seen,[]);
});

test('AC17 error budget',{timeout:120000},async t=>{
  const w=await workspace(t);
  let count=0;
  // Every tenth request fails.
  const flaky=await listen(t,(req,res)=>{res.writeHead(++count%10?200:500).end('ok');});
  const run=async(more,steps=[{label:'Get order',request:{url:flaky+'/o'}}])=>{
    count=0;
    w.write('shop.yaml',journey(steps,more,{iterations:40}));
    return w.run(['run','shop.yaml']);
  };
  const under=await run(criteria('fail > 20%'));
  assert.equal(under.status,0,under.all);
  assert.equal(count,40,'the user goes on after a failed step');
  const over=await run(criteria('fail > 5%'));
  assert.equal(over.status,3,over.all);
  const none=await run({});
  assert.equal(none.status,1,none.all);
  assert.equal(count,10,'the first failed step ends the user');
  const missing=await run(criteria('fail > 50%'),[{request:{url:flaky+'/o',headers:{authorization:'${secret.NOPE}'}}}]);
  assert.notEqual(missing.status,0,missing.all);
  assert.notEqual(missing.status,3,missing.all);
});

test('AC18 a label that cannot match',{timeout:90000},async t=>{
  const w=await workspace(t);
  w.write('shop.yaml',journey([labelled(w,'/o')],criteria('p95 of Checkuot > 500ms')));
  for(const command of ['check','plan','compile','run']){
    const result=await w.run([command,'shop.yaml']);
    assert.match(result.all,/Checkuot/,command+'\n'+result.all);
    if(command!=='plan')assert.notEqual(result.status,0,command+'\n'+result.all);
  }
  assert.deepEqual(w.seen,[]);
});

test('AC19 short forms equal long forms',{timeout:150000},async t=>{
  const w=await workspace(t);
  const rule=criteria('hits < 1','p95 > 30s');
  w.write('long.yaml',journey([{request:{method:'GET',url:w.base+'/a'}},
    {request:{url:w.base+'/o',assertJsonpath:[{jsonpath:'$.state',expectedValue:'confirmed'}]}}],rule,{iterations:3}));
  w.write('short.yaml',journey([{request:'/a'},{request:{url:'/o',assertJsonpath:{'$.state':'confirmed'}}}],
    {baseURL:w.base,...rule},{iterations:3}));
  w.write('assignment.json',JSON.stringify({version:1,scenarios:[{executor:'http',executionIndex:0,scenarioId:'scn-0000000000',
    scenarioRef:'shop',artifactStem:'00-scn-0000000000'}]}));
  const results=[];
  for(const name of ['long','short']){
    w.seen.length=0;
    assert.equal((await w.run(['compile',name+'.yaml'])).status,0);
    const lock=w.read(name+'.lock.yaml');
    const result=await w.run(['run',name+'.yaml','--frozen']);
    assert.equal(w.read(name+'.lock.yaml'),lock,'the frozen lock stays valid');
    const {criteria:rows,failures}=summaryOf(w);
    results.push({status:result.status,seen:[...w.seen],rows:rows.map(row=>[row.rule,row.status]),failures});
    // The same file under a managed runner's assignment, as one worker.
    w.seen.length=0;
    const managed=await w.run(['run',name+'.yaml','--frozen'],{MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-1',
      MAXOPERF_SCENARIO_MANIFEST:join(w.dir,'assignment.json')});
    assert.equal(managed.status,result.status,managed.all);
    assert.deepEqual(w.seen,results.at(-1).seen,'the same requests on a managed runner');
  }
  assert.equal(results[0].status,0);
  assert.equal(results[0].seen.length,6);
  assert.deepEqual(results[1],results[0]);
});

test('AC20 load test from one command',{timeout:90000},async t=>{
  const w=await workspace(t);
  const env={PATH:''};
  const passed=await w.run(['run',w.base+'/o','--users','10','--duration','5s'],env);
  assert.equal(passed.status,0,passed.all);
  assert.match(passed.all,/\.miniperf[/\\]quick[/\\]\S+\.yaml/);
  assert.ok(w.seen.length>10,String(w.seen.length));
  const failed=await w.run(['run',w.base+'/broken','--users','2','--duration','1s'],env);
  assert.equal(failed.status,3,failed.all);
});

test('AC21 load options on a file',{timeout:90000},async t=>{
  const w=await workspace(t);
  w.write('shop.yaml',journey([{request:w.base+'/o'}],{},{iterations:1}));
  const result=await w.run(['run','shop.yaml','--users','3','--duration','1s']);
  assert.equal(result.status,0,result.all);
  assert.ok(w.seen.length>3,String(w.seen.length));
  w.seen.length=0;
  w.write('two.yaml',journey([{request:w.base+'/o'}],{execution:[{executor:'http',scenario:'shop'},{executor:'http',scenario:'shop'}]}));
  w.write('loaded.yaml',{version:1,scenarios:{shop:{load:{protocolVus:1},steps:[{request:w.base+'/o'}]}},
    execution:[{executor:'http',scenario:'shop'}]});
  for(const args of [['two.yaml'],['loaded.yaml'],['shop.yaml','--executor','k6','--allow-generated'],['shop.yaml','--duration','0']]){
    const refused=await w.run(['run',...args,'--users','2']);
    assert.notEqual(refused.status,0,args.join(' ')+'\n'+refused.all);
  }
  assert.deepEqual(w.seen,[]);
});

test('AC22 short and full help',{timeout:90000},async t=>{
  const w=await workspace(t);
  const bare=await w.run([]),help=await w.run(['--help']);
  assert.equal(bare.status,0,bare.all);
  assert.equal(bare.stdout,help.stdout);
  assert.deepEqual([...bare.stdout.matchAll(/^  ([a-z]+)/gm)].map(match=>match[1]),['run','check','init','compile','inspect','cloud']);
  assert.deepEqual(readdirSync(w.dir),[],'nothing is created');
  const all=(await w.run(['--help','--all'])).stdout;
  // The commands of 0.1.15, each still listed and still answering.
  for(const name of ['sdk','cloud','project','init','ci','doctor','ai discover','record','browser','secret','plan','compile',
    'runtime','connect','check','watch','flow','lsp','monitor','inspect','assistant','tool','mcp','import','plugin','judge','bench'])
    assert.ok(all.includes('miniperf '+name)||all.includes('|'+name),name+'\n'+all);
  for(const args of [['plan','--help'],['ci','--help'],['inspect','--formats'],['mcp','--help'],['tool','--help'],['project','schema']]){
    const result=await w.run(args);
    assert.equal(result.status,0,args.join(' ')+'\n'+result.all);
  }
});

test('AC23 init, plan, check and run',{timeout:150000},async t=>{
  const w=await workspace(t);
  const schema=JSON.parse(readFileSync(join(packed,'package/schemas/journey-v1.schema.json'),'utf8'));
  const valid=new Ajv2020({strict:false,validateFormats:false}).compile(schema);
  for(const type of ['api','browser','login','load']){
    const made=await w.run(['init','--type',type,'--url',w.base+'/o','--output',type+'.yaml']);
    assert.equal(made.status,0,made.all);
    assert.ok(w.read(type+'.yaml').startsWith('# yaml-language-server: $schema=https://miniperf.io/schemas/journey-v1.json\n'));
    assert.ok(valid(parse(w.read(type+'.yaml'))),type+' '+JSON.stringify(valid.errors));
    for(const command of ['check','plan']){
      const result=await w.run([command,type+'.yaml']);
      assert.equal(result.status,0,command+' '+type+'\n'+result.all);
    }
  }
  for(const args of [['run','api.yaml'],['run','load.yaml','--users','2','--duration','1s']]){
    const result=await w.run(args);
    assert.equal(result.status,0,args.join(' ')+'\n'+result.all);
  }
  assert.doesNotMatch((await w.run(['plan','api.yaml'])).all,/browser|chrome/i);
  w.write('work.yaml',{execution:[{executor:'k6',scenario:{script:'work.js'}}]});
  w.write('work.js','// empty\n');
  assert.equal((await w.run(['check','work.yaml'])).status,0);
  const planned=await w.run(['plan','work.yaml']);
  assert.match(planned.all,/miniperf run work\.yaml/,planned.all);
});

test('AC32 any sentence is a step',{timeout:90000},async t=>{
  const w=await workspace(t);
  const sentences=['Buy the cheapest book','Use the search box to find a book','If a popup appears, close it',
    'Käufe das billigste Buch','Купи самую дешёвую книгу','いちばん安い本を買う','Click #submit','Check that total == 5',
    'Press the "Buy > now" button','reload'];
  w.write('flows/ping.yaml',{steps:[{request:w.base+'/ping'}]});
  w.write('shop.yaml',{version:1,execution:[{scenario:'shop',iterations:1}],scenarios:{shop:{steps:[
    {go:w.base+'/'},...sentences,{use:'ping'},'use ping',{click:'#buy'},{if:'1 == 1',then:['Close the banner']}]}}});
  const checked=await w.run(['check','shop.yaml']);
  assert.equal(checked.status,0,checked.all);
  // Without a provider the compile lists exactly the lines that are sentences.
  const compiled=await w.run(['compile','shop.yaml']);
  assert.notEqual(compiled.status,0,compiled.all);
  const listed=[...compiled.all.matchAll(/shop\.yaml:\d+ "(.*)" needs an AI provider to compile\.$/gm)].map(match=>match[1]);
  assert.deepEqual(listed.sort(),[...sentences,'Close the banner'].sort(),compiled.all);
});

test('AC33 the question before the browser opens',{timeout:120000},async t=>{
  const w=await workspace(t);
  await w.provider(()=>({steps:[]}));
  w.write('shop.yaml',{version:1,execution:[{scenario:'shop',iterations:1}],
    scenarios:{shop:{steps:[{go:w.base+'/'},'Click Sign in']}}});
  for(const answer of ['\r','n\r']){
    const result=await w.terminal(['run','shop.yaml','--plain'],[['Continue? [y/N]',answer]]);
    assert.equal(result.status,1,result.all);
    assert.match(result.all,/1 step needs to see the page:[\s\S]*Click Sign in/);
    assert.equal(result.all.match(/Continue\? \[y\/N\]/g).length,1);
    assert.match(result.all,/Nothing was opened and the lock is unchanged\./);
  }
  assert.deepEqual(w.seen,[]);
  assert.equal(existsSync(join(w.dir,'shop.lock.yaml')),false);
});

test('AC34 the provider is found once',{timeout:120000},async t=>{
  const w=await workspace(t);
  const log=join(w.home,'agent-calls'),config=join(w.env.XDG_CONFIG_HOME,'miniperf','config.json');
  writeFileSync(log,'');
  // Two stand-in agent commands. Both answer the small probe and the compile request.
  for(const name of ['codex','claude']){
    const file=join(w.env.PATH,name);
    writeFileSync(file,`#!${process.execPath}
const fs=require('node:fs');
let input='';
process.stdin.on('data',chunk=>input+=chunk).on('end',()=>{
  const probe=input.match(/#probe-[0-9a-f]{8}/)?.[0];
  fs.appendFileSync(${JSON.stringify(log)},(probe?'probe ':'compile ')+${JSON.stringify(name)}+'\\n');
  console.log(JSON.stringify(probe?{steps:[{click:{css:probe}}]}:${JSON.stringify(statusOk)}));
});
`);
    chmodSync(file,0o755);
  }
  const calls=()=>readFileSync(log,'utf8').split('\n').filter(Boolean);
  const steps=[{request:{url:w.base+'/order'}},'Expect status 200'];
  w.write('shop.yaml',journey(steps));
  const unasked=await w.run(['run','shop.yaml']);
  assert.notEqual(unasked.status,0,unasked.all);
  assert.deepEqual(calls(),[],'no probe without a terminal');
  assert.equal(existsSync(config),false);
  const first=await w.terminal(['run','shop.yaml','--plain'],[['Use which one? [1]','2\r'],['Run these actions? [y/N]','y\r']]);
  assert.equal(first.status,0,first.all);
  assert.equal(JSON.parse(readFileSync(config,'utf8')).compile.provider,'claude');
  assert.deepEqual(calls().filter(line=>line.startsWith('probe')).sort(),['probe claude','probe codex']);
  const before=calls().length;
  w.write('shop.yaml',journey([...steps,'Expect status 204']));
  const second=await w.terminal(['run','shop.yaml','--plain'],[['Run these actions? [y/N]','n\r']]);
  assert.doesNotMatch(second.all,/Use which one|Checking/);
  assert.deepEqual(calls().slice(before),['compile claude']);
});

test('AC40 run takes a script-only file',{timeout:150000},async t=>{
  const w=await workspace(t);
  // A small local tool in place of k6: it reports one request and ends as the script says.
  const tool=join(w.home,'tool.cjs'),started=join(w.home,'started');
  writeFileSync(tool,`#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2);
if(args[0]==='version'){console.log('k6 v0.54.0');return;}
fs.appendFileSync(${JSON.stringify(started)},'x');
const script=fs.readFileSync(args.at(-1),'utf8');
const failed=script.includes('failing request');
const point=metric=>JSON.stringify({type:'Point',metric,data:{time:new Date().toISOString(),value:metric==='vus'?1:10,
  tags:{name:'home',status:failed?'500':'200',expected_response:String(!failed)}}})+'\\n';
fs.writeFileSync(args[args.indexOf('--out')+1].slice(5),['vus','http_reqs','http_req_duration'].map(point).join(''));
process.exitCode=script.includes('broken script')?17:0;
`,{mode:0o700});
  for(const [name,script,status,extra] of [['passing','ok',0,{}],['broken','broken script',1,{}],
    ['breach','failing request',3,criteria('fail>0%')]]){
    w.write(name+'.js','// '+script+'\n');
    w.write(name+'.yaml',{modules:{k6:{path:tool,downloadsDisabled:true}},execution:[{executor:'k6',scenario:{script:name+'.js'}}],...extra});
    for(const command of [['run'],[]]){
      const result=await w.run([...command,name+'.yaml']);
      assert.equal(result.status,status,command+' '+name+'\n'+result.all);
    }
  }
  assert.equal(readFileSync(started,'utf8'),'xxxxxx');
  for(const args of [['--users','2'],['--duration','1s'],['--frozen']]){
    const refused=await w.run(['run','passing.yaml',...args]);
    assert.notEqual(refused.status,0,refused.all);
    assert.match(refused.all,/passing\.yaml is a workload file/);
  }
  assert.equal(readFileSync(started,'utf8'),'xxxxxx','nothing started');
});

const chrome=process.env.MINIPERF_TEST_CHROME;
const browserTest=(name,fn)=>test(name,{skip:!chrome,timeout:130000},fn);
const typed=['password-31337','field-value-31337'],projectSecret='project-secret-31337',savedSecret='saved-secret-31337';
const end={done:true,left:[]};
const ref=(data,pattern)=>Number(/^\[(\d+)\]/.exec(data.view.elements.find(item=>pattern.test(item)))[1]);

/** A page that holds a password, a filled field and both secrets, and a browser project with one sentence. */
async function profile(t,w,sentence){
  const hits=[];
  const url=await listen(t,(req,res)=>{
    if(req.url!=='/favicon.ico')hits.push(req.url);
    res.setHeader('content-type','text/html');
    res.end(`<!doctype html><title>Profile</title><h1>Profile ${projectSecret}</h1><p>Key ${savedSecret}</p>
<input type="password" aria-label="Password" value="${typed[0]}"><input aria-label="Name" value="${typed[1]}">
<button onclick="fetch('/menu');document.getElementById('out').hidden=false">Account</button>
<button id="out" hidden>Log out</button>`);
  });
  w.write('shop.yaml',{version:1,execution:[{scenario:'shop',iterations:1}],scenarios:{shop:{browser:{executablePath:chrome,timeout:'3s'},
    steps:[{go:url+'/'},{ai:sentence},{if:'1 == 2',then:[{type:{css:'input',value:'${secret.SAVED}'}}]}]}}});
  const set=await w.run(['secret','set','SAVED','--for','shop.yaml'],{},savedSecret+'\n');
  assert.equal(set.status,0,set.all);
  // Chrome's launcher script needs the system tools.
  const extra={PATH:w.env.PATH+':/usr/bin:/bin',PIN:projectSecret};
  const args=['compile','shop.yaml','--allow-generated','--trust-tools','--secret','PIN'];
  return {url,hits,extra,args,lock:join(w.dir,'shop.lock.yaml')};
}
const noValues=bodies=>{
  assert.ok(bodies.length);
  for(const body of bodies){
    const text=body.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g,'');
    for(const value of [...typed,projectSecret,savedSecret])assert.ok(!text.includes(value),value+' was sent');
  }
};

browserTest('AC37 the AI looks at the DOM and a screenshot, acts and looks again',async t=>{
  const w=await workspace(t);
  const replies=[
    {look:'dom'},{look:'screenshot'},
    data=>({steps:[{click:{ref:ref(data,/button "Account"/)}},{continue:true}]}),
    data=>({steps:[{click:{ref:ref(data,/button "Log out"/)}},end]}),
  ];
  const data=[];
  await w.provider(request=>{
    if(!request.view)return {steps:[],left:[]};
    data.push(request);
    const next=replies.shift();
    return typeof next==='function'?next(request):next??{};
  });
  const p=await profile(t,w,'Log out in the account menu');
  const result=await w.run(p.args,p.extra);
  assert.equal(result.status,0,result.all);
  assert.match(data[1].look.dom,/Profile \[redacted\]|<h1>Profile/);
  assert.equal(w.asked.filter(body=>body.includes('data:image/png;base64,')).length,1,'the screenshot was sent');
  assert.ok(p.hits.includes('/menu'),'the action reached the page');
  assert.match(w.read('shop.lock.yaml'),/click/);
  noValues(w.asked);
});

browserTest('AC38 a question, a no and a part left out never pass',async t=>{
  for(const [reply,expected] of [
    [{ask:{question:'Which menu?',choices:['Account','Help']}},/can mean Account or Help\. Say which one\. Answer of the AI: Which menu\?/],
    [{cannot:{reason:'There is no archive button'}},/this step cannot be done\. Answer of the AI: There is no archive button/],
    [{steps:[{done:true,left:['archive it']}]},/not done: archive it\./],
  ]){
    const w=await workspace(t);
    await w.provider(request=>request.view?reply:{steps:[],left:[]});
    const p=await profile(t,w,'Archive it in the menu');
    const result=await w.run(p.args,p.extra);
    assert.equal(result.status,1,result.all);
    assert.match(result.all,expected);
    assert.equal(existsSync(p.lock),false);
    noValues(w.asked);
  }
});

browserTest('AC39 the page is shared unless turned off, and said so first',async t=>{
  const w=await workspace(t);
  const shared=/MiniPerf will send what the page shows, as text and if needed as a screenshot, to local\. Passwords and field values are left out\./;
  let stderr='',saidFirst;
  await w.provider(async request=>{
    if(!request.view)return {steps:[],left:[]};
    await new Promise(done=>setTimeout(done,500));
    saidFirst??=shared.test(stderr);
    return {steps:[{click:{ref:ref(request,/button "Account"/)}},end]};
  });
  const p=await profile(t,w,'Open the account menu');
  const child=spawn(process.execPath,[cli,...p.args],{cwd:w.dir,env:{...w.env,...p.extra},timeout:90000});
  child.stderr.on('data',chunk=>{stderr+=chunk;});
  child.stdout.resume();
  const [status]=await once(child,'close');
  assert.equal(status,0,stderr);
  assert.equal(saidFirst,true,'the line comes before the first request with page data\n'+stderr);
  assert.ok(w.asked.some(body=>body.includes('Account')&&body.includes('elements')),'the page was sent');
  noValues(w.asked);
  rmSync(p.lock);
  w.asked.length=0;
  p.hits.length=0;
  const off=await w.run([...p.args,'--no-share-page'],p.extra);
  assert.notEqual(off.status,0,off.all);
  assert.doesNotMatch(off.all,shared);
  // Whatever was sent holds nothing of the page: no view, no look, none of its words.
  for(const body of w.asked)assert.doesNotMatch(body,/Log out|Profile|elements|data:image|31337/);
  assert.deepEqual(p.hits,[]);
});

/** Yaml blocks of the docs, with the files their pages show by name. */
function docBlocks(){
  const found=[];
  const pages=['README.md',...['docs','site/guides','site/ref','agent-skill'].flatMap(dir=>
    readdirSync(join(root,dir),{recursive:true}).filter(name=>name.endsWith('.md')&&!name.startsWith('evidence')).map(name=>dir+'/'+name))];
  for(const page of pages){
    const source=readFileSync(join(root,page),'utf8'),shown={};
    const blocks=[...source.matchAll(/(?:<!-- file: (\S+) -->\s*)?^([ \t]*)```ya?ml[^\n]*\n([\s\S]*?)^[ \t]*```/gm)].map(match=>{
      const text=match[3].replace(new RegExp('^'+match[2],'gm'),'');
      // A block belongs to the file in its comment, or else to the first file its introducing paragraph names.
      const intro=source.slice(0,match.index).trimEnd().split('\n\n').at(-1);
      const named=match[1]??/`([\w./-]+\.yaml)`/.exec(intro)?.[1];
      if(named)shown[named.split('/').at(-1)]??=text;
      return {page,line:source.slice(0,match.index).split('\n').length,text,file:match[1]};
    });
    // A data file is the text block after the paragraph that names it.
    for(const [,name,text] of source.matchAll(/`([\w./-]+\.csv)`[^`\n]*:\n\n```(?:text|csv)\n([\s\S]*?)^```/gm))shown[name.split('/').at(-1)]??=text;
    for(const block of blocks)found.push({...block,shown});
  }
  return found;
}

test('AC27 every complete yaml file of the docs passes check',{timeout:135000},async t=>{
  const w=await workspace(t);
  const problems=[],files=[];
  const examples=readdirSync(join(root,'examples'),{recursive:true}).filter(path=>!path.includes('node_modules'));
  // Two files are the reader's own and on no page; a flow and a page map cannot be empty.
  const own={'pages/cart.yaml':'elements: {buy: {role: button, name: Buy}}\n','flows/form.yaml':'steps: [{request: "http://127.0.0.1/"}]\n'};
  // Not on the page: a CSV with the columns the YAML reads and four rows, else the example of the same name, else an empty file.
  const standIn=(name,text)=>{
    if(own[name])return own[name];
    const base=name.split('/').at(-1),example=examples.find(path=>path===name||path.endsWith('/'+name));
    const columns=[...new Set([...text.matchAll(new RegExp('\\$\\{'+base.replace(/\.csv$/,'')+'\\.(\\w+)','g'))].map(found=>found[1]))];
    if(base.endsWith('.csv')&&columns.length)
      return [columns,...[1,2,3,4].map(row=>columns.map(column=>column+row))].map(cells=>cells.join(',')).join('\n')+'\n';
    return example?readFileSync(join(root,'examples',example),'utf8'):'';
  };
  for(const {page,line,text,shown,file} of docBlocks()){
    if(!/^scenarios:/m.test(text))continue;
    // It names a flow that `project fetch-flows` downloads from an account first: no offline `check` can pass.
    if(text.includes('use: maxoperf://'))continue;
    if(!/^(version|execution):/m.test(text)){
      continue;
    }
    // A block that shows a file of the repository (embed-yaml compares the two) is checked where it lies,
    // next to the scripts, data and flows it names.
    if(file&&existsSync(join(root,file))){files.push({page,line,file:join(root,file)});continue;}
    const folder='block'+files.length;
    w.write(folder+'/file.yaml',text);
    // A named script, data or flow file is the page's own block, or an empty stand-in.
    for(const [,name] of text.matchAll(/(?:^|[\s:'"\[{])(?:\.\/)?((?:[\w-]+\/)*[\w.-]+\.(?:js|mjs|ts|py|jmx|scala|java|csv|md|ya?ml|json|proto|side|rb|cs))(?=$|[\s'",\]}])/gm)){
      if(!existsSync(join(w.dir,folder,name)))w.write(folder+'/'+name,shown[name.split('/').at(-1)]??standIn(name,text));
    }
    files.push({page,line,file:folder+'/file.yaml'});
  }
  const checked=files.length;
  // The `check` command of the archive, in one process: a process for each file is too slow on a loaded machine.
  const editor=pathToFileURL(join(packed,'package/dist/editor/cli.js')).href;
  w.write('check-all.mjs',`import {checkCommand} from ${JSON.stringify(editor)};
const write=process.stdout.write.bind(process.stdout),failed=[];
for(const file of ${JSON.stringify(files.map(item=>item.file))}){
  const said=[];
  console.log=console.error=(...words)=>said.push(words.join(' '));
  process.stdout.write=process.stderr.write=text=>(said.push(String(text)),true);
  let status;
  try{status=await checkCommand([file]);}catch(error){status=1;said.push(error.message);}
  if(status)failed.push([file,said.join(' ')]);
}
write(JSON.stringify(failed));
`);
  const all=await w.exec(process.execPath,['check-all.mjs']);
  assert.equal(all.status,0,all.all);
  for(const [file,said] of JSON.parse(all.stdout)){
    const {page,line}=files.find(item=>item.file===file);
    problems.push(page+':'+line+' '+said.replaceAll(w.dir,'').replace(/\s+/g,' ').trim().slice(0,260));
  }
  t.diagnostic(checked+' complete files');
  assert.deepEqual(problems,[]);
  assert.ok(checked>=100,'only '+checked+' complete files found');
});

test('AC27 a yaml block that is only part of a file says so',()=>{
  assert.deepEqual(docBlocks().filter(({text})=>/^scenarios:/m.test(text)&&!/^(version|execution):/m.test(text)&&!text.startsWith('# part of a file'))
    .map(({page,line})=>page+':'+line),[]);
});

/** The server on the address that a page prints, and the commands of the page, typed as they stand. */
async function printed(t,port,handler){
  const w=await workspace(t);
  const server=createServer(handler);
  await new Promise((done,fail)=>{
    server.once('error',error=>fail(Error('The page prints port '+port+', which must be free for this test: '+error.code)));
    server.listen(port,'127.0.0.1',done);
  });
  t.after(()=>{server.closeAllConnections();server.close();});
  // `miniperf` and `npx @maxoperf/miniperf` are the archive, as after an install.
  for(const [name,skip] of [['miniperf',''],['npx','[ "$1" = --yes ] && shift\n[ "$1" = @maxoperf/miniperf ] || exit 127\nshift\n']]){
    writeFileSync(join(w.env.PATH,name),'#!/bin/sh\n'+skip+'exec "'+process.execPath+'" "'+cli+'" "$@"\n',{mode:0o755});
  }
  // A group of its own: a command that does not end is stopped with all it started.
  const shell=(command,extra)=>new Promise((done,fail)=>{
    const child=spawn('/bin/sh',['-ec',command],{cwd:w.dir,env:{...w.env,...extra},detached:true});
    let all='';
    for(const pipe of [child.stdout,child.stderr])pipe.on('data',chunk=>{all+=chunk;});
    const timer=setTimeout(()=>process.kill(-child.pid,'SIGKILL'),60000);
    child.on('close',status=>{
      clearTimeout(timer);
      if(status===0)done({all});
      else fail(Error(command+(status===null?' did not end within 60 s\n':' ended '+status+'\n')+all.slice(-2000)));
    });
  });
  return {...w,shell};
}
/** The code blocks of one language under a heading, up to the next heading of its level. */
function under(page,heading,language){
  const source=readFileSync(join(root,page),'utf8');
  const start=source.indexOf('\n'+heading+'\n');
  assert.ok(start>=0,page+' has no heading '+heading);
  // Code blocks and headings in order: a `#` line inside a block is a comment, not a heading.
  const found=[];
  for(const [,fence,code,next] of source.slice(start+heading.length+2).matchAll(/^```(\w*)\n([\s\S]*?)^```|^(#+) /gm)){
    if(next){if(next.length<=heading.indexOf(' '))break;}
    else if(fence===language)found.push(code);
  }
  assert.ok(found.length,page+' '+heading+' has no '+language+' block');
  return found;
}

// The page names the public demo store. A test sends its load to a server of its own instead.
const local=text=>{
  assert.ok(text.includes('https://demo.maxoperf.com'),text);
  return text.replaceAll('https://demo.maxoperf.com','http://localhost:3000');
};

test('AC27 the quick start and the CI example run as printed',{timeout:135000},async t=>{
  const seen=[];
  // The answer takes 20 ms, as a small app might. The next test has one that answers at once.
  const w=await printed(t,3000,(req,res)=>{seen.push(req.url);setTimeout(()=>res.end('ok'),20);});
  const [first]=under('README.md','## Start with a URL','sh');
  const quick=await w.shell(local(first));
  assert.match(quick.all,/\.miniperf\/quick\/localhost-3000\.yaml/);
  assert.ok(existsSync(join(w.dir,'.miniperf/quick/localhost-3000.yaml')));
  w.write('shop.yaml',local(under('README.md','## Edit the file','yaml')[0]));
  seen.length=0;
  await w.shell(under('README.md','## Edit the file','sh')[0]);
  assert.ok(seen.length>10);
  seen.length=0;
  await w.shell(under('README.md','## Put it in CI','sh')[0]);
  assert.ok(seen.length>10);
  // The step of the GitHub Actions example that writes a page for each results folder.
  const report=parse(under('docs/ci.md','## GitHub Actions','yaml')[0]).find(step=>step.name==='Write the reports');
  await w.shell(report.run,{PATH:w.env.PATH+':/usr/bin:/bin'});
  assert.ok(readdirSync(join(w.dir,'reports')).some(name=>name.endsWith('.html')));
});

test('AC27 the first command of the quick start ends against a server that answers at once',{timeout:90000},async t=>{
  const w=await printed(t,3000,(req,res)=>res.end('ok'));
  await w.shell(local(under('README.md','## Start with a URL','sh')[0]));
});

test('AC27 both login recipes run as printed',{timeout:90000},async t=>{
  const seen=[];
  const w=await printed(t,41427,(req,res)=>{
    const login=req.method==='POST'&&req.url==='/login';
    seen.push(req.method+' '+req.url);
    res.statusCode=login||req.headers.authorization==='Bearer t-4711'?200:401;
    res.setHeader('content-type','application/json');
    res.end(login?'{"token":"t-4711"}':'{}');
  });
  for(const [heading,file,requests] of [
    ['### A token from a login on all later requests','token.yaml',{'POST /login':1,'GET /orders':1,'GET /me':1}],
    ['### Log in once per user','login-once.yaml',{'POST /login':2,'GET /orders':6}],
  ]){
    w.write(file,under('docs/journey-syntax.md',heading,'yaml')[0]);
    seen.length=0;
    await w.shell(under('docs/journey-syntax.md',heading,'sh')[0]);
    assert.deepEqual(seen.reduce((count,line)=>({...count,[line]:(count[line]??0)+1}),{}),requests,file);
  }
});
