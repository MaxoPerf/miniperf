// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {cp,mkdir,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {parse,stringify} from 'yaml';
import {planJourneyOwners,planJourneyPreparation} from '../dist/journey/api.js';

// What the terminal asks before new actions and conditions run, --ask, and what preparation leaves to AI.
const cli=resolve('dist/cli.js'),pty=resolve('test/fixtures/ai-gate-pty.py');
const confirmed={version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:'confirmed'},value:true}]};

async function listen(t,handler){
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}
/** A project, a counted target, a scripted model saved as the compile default, an empty PATH and home. */
async function setup(t,{steps,executor='http',reply=()=>({predicate:confirmed}),page='{"status":"confirmed"}'}){
  const dir=await mkdtemp(join(tmpdir(),'ai ask '));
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
  await mkdir(join(env.XDG_CONFIG_HOME,'miniperf'),{recursive:true});
  await writeFile(join(env.XDG_CONFIG_HOME,'miniperf','config.json'),
    JSON.stringify({compile:{provider:'local',model:'m',endpoint:model+'/v1'}}));
  const file=join(dir,'shop.yaml'),lock=join(dir,'shop.lock.yaml');
  const write=list=>writeFile(file,stringify({version:1,execution:[{...(executor&&{executor}),scenario:'shop',iterations:1,concurrency:1}],
    scenarios:{shop:{steps:list}}}));
  await write(steps(url));
  const run=args=>new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:dir,env,timeout:60000},
    (error,stdout,stderr)=>done({code:error?error.code:0,output:stdout+stderr})));
  const terminal=(args,answers=[])=>new Promise((done,fail)=>{
    const child=spawn('python3',[pty]);
    let out='';
    child.stdout.on('data',chunk=>out+=chunk);
    child.on('error',fail);
    child.on('close',()=>done(JSON.parse(out)));
    child.stdin.end(JSON.stringify({argv:[process.execPath,cli,...args],cwd:dir,env,answers}));
  });
  return {dir,env,file,lock,url,hits,asked,run,terminal,write};
}
const ask='Run these actions? [y/N]';
const condition=(url,extra={mode:'compiled'})=>[{request:{url:url+'/order'}},{if:{ai:'Is the order confirmed?',...extra},then:[{request:{url:url+'/then'}}]}];
const listed=/New actions from AI:\r?\n\s+\d+\s+(?:if )?"?Is the order confirmed\?"?\s+→\s+\$\.status equals "?confirmed"?\r?\n/;

test('a condition that is the only new entry is shown and asked about; reused steps are left out',async t=>{
  const s=await setup(t,{steps:url=>[{request:{url:url+'/order'}},{ai:'Expect status 200'}],
    reply:body=>({predicate:body.includes('confirmed')?confirmed:{version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]}})});
  assert.equal((await s.run(['compile','shop.yaml'])).code,0);
  const before=await readFile(s.lock,'utf8');
  await s.write([{request:{url:s.url+'/order'}},{ai:'Expect status 200'},...condition(s.url).slice(1)]);
  const no=await s.terminal(['run','shop.yaml','--plain','--no-share-page'],[[ask,'n\r']]);
  assert.equal(no.code,1,no.output);
  assert.match(no.output,listed);
  assert.doesNotMatch(no.output,/Expect status 200/);
  assert.equal(await readFile(s.lock,'utf8'),before);
  assert.deepEqual(s.hits,[]);
  const yes=await s.terminal(['run','shop.yaml','--plain','--no-share-page'],[[ask,'y\r']]);
  assert.equal(yes.code,0,yes.output);
  assert.deepEqual(s.hits,['/order','/then']);
  assert.notEqual(await readFile(s.lock,'utf8'),before);
});

test('a compile-on-run condition is asked about on every run',async t=>{
  const s=await setup(t,{steps:url=>condition(url,{mode:'compile-on-run'})});
  for(const answer of ['n\r','y\r','n\r']){
    const result=await s.terminal(['run','shop.yaml','--plain','--no-share-page'],[[ask,answer]]);
    assert.equal(result.code,answer==='y\r'?0:1,result.output);
    assert.match(result.output,listed);
  }
  assert.equal(s.asked.length,3);
  assert.deepEqual(s.hits,['/order','/then']);
});

const twoButtons='<html><body><button id="first">Buy</button><a id="second" role="button" href="#x">Buy</a>'+
  '<button id="third">Pay</button></body></html>';
const browser=name=>({executor:null,page:twoButtons,steps:url=>[{go:url+'/'},{ai:'Click '+name}],
  reply:body=>body.includes('\\"view\\"')?{steps:[{click:{role:'button',name:'Pay'}},{done:true,left:[]}]}:
    {steps:[{click:{role:'button',name:'Pay'}}],left:[]}});

test('compile --live --ask asks which of two exact matches to click, without sending it to AI',async t=>{
  const s=await setup(t,{...browser('Buy'),page:'<html><body><button id="first">Buy</button><a id="second" href="#x">Buy</a></body></html>'});
  const result=await s.terminal(['compile','shop.yaml','--live','--ask','--allow-generated'],[['Choose a number','2\r']]);
  assert.equal(result.code,0,result.output);
  assert.match(result.output,/Multiple controls match[\s\S]*1\) button #first[\s\S]*2\) link #second/);
  assert.deepEqual(s.asked,[]);
  assert.match(await readFile(s.lock,'utf8'),/role: link/);
});

test('without --ask an exact name goes to the provider, and --no-share-page stops before traffic',async t=>{
  const s=await setup(t,browser('Pay'));
  const off=await s.run(['compile','shop.yaml','--live','--no-share-page','--allow-generated']);
  assert.notEqual(off.code,0,off.output);
  assert.match(off.output,/"Click Pay" needs to see the page\. Run again without --no-share-page/);
  assert.deepEqual(s.hits,[]);
  const sent=await s.run(['compile','shop.yaml','--live','--allow-generated']);
  assert.equal(sent.code,0,sent.output);
  assert.ok(s.asked.length);
});

test('--ask does not replace the provider',async t=>{
  const s=await setup(t,browser('Pay'));
  await rm(s.env.XDG_CONFIG_HOME,{recursive:true});
  const result=await s.run(['compile','shop.yaml','--live','--ask','--allow-generated']);
  assert.notEqual(result.code,0,result.output);
  assert.match(result.output,/"Click Pay" needs an AI provider to compile\./);
  assert.deepEqual(s.hits,[]);
});

test('preparation lists every English line that has no lock entry',async t=>{
  const s=await setup(t,{steps:url=>[{request:{url:url+'/order'}},{ai:'Expect status 200'},
    {ai:{action:'assert',instruction:'Is the order confirmed?',directives:['Compare the JSON field $.status to the string confirmed.'],mode:'compiled'}},
    {ai:{action:'request',instruction:'GET '+url+'/items and expect 200'}},...condition(url).slice(1)]});
  const planned=await planJourneyPreparation(s.file,{signal:t.signal});
  assert.deepEqual(planned.map(row=>row.owner).sort(),['shop.steps[1]','shop.steps[2]','shop.steps[3]','shop.steps[4]']);
  assert.equal(existsSync(s.lock),false);
  assert.deepEqual(s.asked,[]);
});

async function old(t,version){
  const dir=await mkdtemp(join(tmpdir(),'ai ask old '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await cp(new URL('fixtures/native-locks/'+version+'/',import.meta.url),dir,{recursive:true});
  return {file:join(dir,'shop.yaml'),lock:join(dir,'shop.lock.yaml')};
}

test('with an old lock preparation lists only a changed line and owner review still shows the old actions',async t=>{
  {
    const version='0.1.15-http',{file,lock}=await old(t,version),before=await readFile(lock,'utf8');
    assert.deepEqual(await planJourneyPreparation(file,{signal:t.signal}),[],version);
    const locked=parse(before).scenarios.shop;
    const owners=await planJourneyOwners(file,{signal:t.signal,prepared:true});
    const assertions=owners.filter(row=>['shop.steps[2]','shop.steps[3]'].includes(row.owner));
    assert.equal(assertions.length,2,version+' '+owners.map(row=>row.owner));
    assert.deepEqual(assertions.map(row=>row.operation?.rule),
      locked.steps.filter(row=>['steps[2]','steps[3]'].includes(row.id)).map(row=>row.actions[0].httpAssert),version);
    const doc=parse(await readFile(file,'utf8'));
    doc.scenarios.shop.steps[2]={ai:'Expect status 201'};
    await writeFile(file,stringify(doc));
    assert.deepEqual((await planJourneyPreparation(file,{signal:t.signal})).map(row=>row.owner),['shop.steps[2]'],version);
    assert.equal(await readFile(lock,'utf8'),before);
  }
});
