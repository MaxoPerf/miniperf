// tier: e2e
// A question with no rule in the lock is answered after the whole visit, and one consent covers it.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';

const cli=resolve('dist/cli.js'),pty=resolve('test/fixtures/ai-gate-pty.py');

async function listen(t,handler){
  const server=createServer(handler);
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}

/** A target that logs each request, a model that always fails, and a project of two requests and a question. */
async function visit(t,{question=true,executor='http'}={}){
  const dir=await mkdtemp(join(tmpdir(),'visit '));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[];
  const url=await listen(t,(req,res)=>{hits.push(req.method+' '+req.url);res.writeHead(200,{'content-type':'application/json'}).end('{"category":"Clothing"}');});
  const model=await listen(t,(req,res)=>{req.resume();res.writeHead(500).end();});
  const env={PATH:'/usr/bin:/bin',HOME:dir,XDG_CONFIG_HOME:join(dir,'config'),TMPDIR:tmpdir(),TERM:'xterm'};
  await mkdir(join(env.XDG_CONFIG_HOME,'miniperf'),{recursive:true});
  await writeFile(join(env.XDG_CONFIG_HOME,'miniperf','config.json'),JSON.stringify({compile:{provider:'local',model:'m',endpoint:model+'/v1'}}));
  await writeFile(join(dir,'visit.yaml'),stringify({version:1,execution:[{executor,scenario:'shop',iterations:1,concurrency:1}],scenarios:{shop:{steps:[
    {request:{method:'POST',url:url+'/a',body:'{}'}},{request:url+'/b'},
    ...question?[{if:'Is the product from the second call in the Clothing category?',then:[{request:url+'/c'}]}]:[]]}}},{lineWidth:0}));
  const run=args=>new Promise(done=>execFile(process.execPath,[cli,...args],{cwd:dir,env,timeout:60000},
    (error,stdout,stderr)=>done({code:error?error.code:0,output:stdout+stderr})));
  const terminal=(args,answers)=>new Promise((done,fail)=>{
    const child=spawn('python3',[pty]);
    let out='';
    child.stdout.on('data',chunk=>out+=chunk);
    child.on('error',fail);
    child.on('close',()=>done(JSON.parse(out)));
    child.stdin.end(JSON.stringify({argv:[process.execPath,cli,...args],cwd:dir,env,answers}));
  });
  return {hits,run,terminal};
}

test('on a terminal compile names the visit once, and y makes it',async t=>{
  const s=await visit(t);
  const result=await s.terminal(['compile','visit.yaml'],[['Continue? [y/N]','y\r']]);
  assert.match(result.output,/MiniPerf runs the steps of visit\.yaml once against http:\/\/127\.0\.0\.1:\d+ and sends what it sees to local\. Continue\? \[y\/N\]/);
  assert.equal(result.output.match(/Continue\?/g).length,1,result.output);
  assert.ok(s.hits.includes('POST /a'),s.hits.join());
});

test('on a terminal No makes no visit',async t=>{
  const s=await visit(t);
  const result=await s.terminal(['compile','visit.yaml'],[['Continue? [y/N]','n\r']]);
  assert.notEqual(result.code,0,result.output);
  assert.deepEqual(s.hits,[]);
});

test('on a terminal run asks the same question before its load',async t=>{
  const s=await visit(t);
  const result=await s.terminal(['run','visit.yaml'],[['Continue? [y/N]','y\r']]);
  assert.match(result.output,/MiniPerf runs the steps of visit\.yaml once against http:\/\/127\.0\.0\.1:\d+ and sends what it sees to local\./);
  assert.equal(result.output.match(/Continue\?/g).length,1,result.output);
  assert.ok(s.hits.includes('POST /a'),s.hits.join());
});

test('without a terminal --allow-generated alone makes the visit, and nothing makes none',async t=>{
  const none=await visit(t);
  await none.run(['compile','visit.yaml']);
  assert.ok(!none.hits.includes('POST /a'),none.hits.join());
  const s=await visit(t);
  const result=await s.run(['compile','visit.yaml','--allow-generated']);
  assert.ok(s.hits.includes('POST /a'),result.output+s.hits.join());
  const named=await visit(t);
  await named.run(['compile','visit.yaml','--live','--allow-generated']);
  assert.ok(named.hits.includes('POST /a'),'--live stays valid');
});

test('a project without an open question asks nothing and visits nothing',async t=>{
  const s=await visit(t,{question:false});
  const result=await s.terminal(['compile','visit.yaml'],[]);
  assert.doesNotMatch(result.output,/runs the steps|Continue\?/);
  assert.deepEqual(s.hits,[]);
});

test('a native executor and a run that shares nothing ask nothing and visit nothing',async t=>{
  const native=await visit(t,{executor:'k6'});
  const refused=await native.terminal(['compile','visit.yaml'],[]);
  assert.doesNotMatch(refused.output,/runs the steps|Continue\?/);
  assert.deepEqual(native.hits,[]);
  const s=await visit(t);
  for(const flag of ['--no-share-page','--frozen']){
    const result=await s.terminal(['compile','visit.yaml',flag],[]);
    assert.doesNotMatch(result.output,/runs the steps|Continue\?/,flag+result.output);
  }
  assert.deepEqual(s.hits,[]);
});
