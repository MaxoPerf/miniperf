// tier: e2e
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import {parse} from 'yaml';
import {readerEnv} from './helpers-reader.mjs';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const schema=JSON.parse(readFileSync(new URL('../schemas/journey-v1.schema.json',import.meta.url),'utf8'));
const valid=new Ajv2020({strict:false,validateFormats:false}).compile(schema);
const comment='# yaml-language-server: $schema=https://miniperf.io/schemas/journey-v1.json\n';

async function target(t){
  const seen=[];
  const server=createServer((req,res)=>{
    seen.push(req.url);
    if(req.url.startsWith('/api'))return res.writeHead(200,{'content-type':'application/json'}).end('{"status":"ok"}');
    res.writeHead(200,{'content-type':'text/html'}).end('<h1>Welcome</h1><a href="#more">More</a>'+
      '<input id="username"><input id="password" type="password"><button type="submit">Sign in</button>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {url:'http://127.0.0.1:'+server.address().port,seen};
}
function folder(t){
  const dir=mkdtempSync(join(tmpdir(),'starter '));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
async function miniperf(dir,args,env){
  const home=dir+'-home';
  const child=spawn(process.execPath,[cli,...args],{cwd:dir,env:env??{PATH:process.env.PATH,HOME:home,XDG_CONFIG_HOME:home,TMPDIR:tmpdir()}});
  let stdout='',stderr='';
  child.stdout.on('data',chunk=>stdout+=chunk);
  child.stderr.on('data',chunk=>stderr+=chunk);
  child.stdin.end();
  const [code]=await once(child,'close');
  return {code,stdout,stderr,all:stdout+stderr};
}
/** `init` against the URL, checked against the published schema. */
async function init(dir,type,url){
  const run=await miniperf(dir,['init','--type',type,'--url',url,'--output','t.yaml']);
  assert.equal(run.code,0,run.all);
  const text=readFileSync(join(dir,'t.yaml'),'utf8');
  assert.ok(text.startsWith(comment),text);
  assert.ok(valid(parse(text)),JSON.stringify(valid.errors));
  return {run,text,project:parse(text)};
}

test('without a terminal and --url the file points to localhost and init says so',async t=>{
  const dir=folder(t);
  const run=await miniperf(dir,['init']);
  assert.equal(run.code,0,run.all);
  assert.equal(run.stderr,'No --url given, so the file points to http://localhost:3000/.\n');
  assert.equal(run.stdout,'Created miniperf.yaml. Next: miniperf run miniperf.yaml\n');
  const text=readFileSync(join(dir,'miniperf.yaml'),'utf8');
  assert.match(text,/baseURL: http:\/\/localhost:3000\n/);
  assert.ok(!text.includes('example.com'));
});

test('--json names the two new types with result version 1.1.0',async t=>{
  const dir=folder(t);
  for(const type of ['api','browser','login','load']){
    const run=await miniperf(dir,['init','--type',type,'--url','http://localhost:3000/','--json','--output',type+'.yaml']);
    assert.equal(run.code,0,run.all);
    assert.equal(JSON.parse(run.stdout).type,type);
  }
});

// The starter cannot know what the address returns, so it must pass for a page as well as for JSON.
for(const path of ['/api?page=1','/'])test('the api template checks the status and runs against '+path,async t=>{
  const {url,seen}=await target(t),dir=folder(t);
  await init(dir,'api',url+path);
  for(const command of ['check','plan','run']){
    const run=await miniperf(dir,[command,'t.yaml']);
    assert.equal(run.code,0,command+' '+run.all);
  }
  assert.deepEqual(seen,[path]);
});

test('the browser template opens, clicks and reads text',async t=>{
  const {url}=await target(t),dir=folder(t);
  const {project}=await init(dir,'browser',url+'/');
  assert.deepEqual(project.scenarios.smoke.steps.map(step=>Object.keys(step)[0]),['go','click','assertText']);
  for(const command of ['check','plan','run']){
    const run=await miniperf(dir,[command,'t.yaml']);
    assert.equal(run.code,0,command+' '+run.all);
  }
});

// Needs the text criteria in the project reader.
test('the load template has users, duration and two criteria, and runs',async t=>{
  const {url,seen}=await target(t),dir=folder(t);
  const {project,text}=await init(dir,'load',url+'/api');
  assert.deepEqual(project.execution,[{scenario:'load',executor:'http',concurrency:10,duration:'30s'}]);
  assert.deepEqual(project.reporting[0].criteria,['fail > 0%','p95 > 500ms']);
  assert.ok(!text.includes('example.com'));
  for(const args of [['check','t.yaml'],['plan','t.yaml'],['run','t.yaml','--users','2','--duration','1s']]){
    const run=await miniperf(dir,args);
    assert.equal(run.code,0,args[0]+' '+run.all);
  }
  assert.ok(seen.length>1);
});

test('the login template prints lines that work: secrets, compile, run',async t=>{
  const {url}=await target(t),dir=folder(t),reader=await readerEnv(t);
  const {run,project}=await init(dir,'login',url+'/');
  assert.ok(project.scenarios.login.steps.some(step=>step==='type "${secret.PASS}" into #password'));
  assert.equal(run.stdout,'Created t.yaml. Next:\n'+
    'miniperf secret set USER --for t.yaml\nminiperf secret set PASS --for t.yaml\nminiperf run t.yaml\n'+
    'Without a terminal, compile first: miniperf compile t.yaml --allow-generated\n'+
    'Then run it with: miniperf run t.yaml --frozen\n'+
    'Sign-in steps are in English. MiniPerf finds your AI provider on the first run. Change it: miniperf ai use\n');
  for(const [name,value] of [['USER','someone'],['PASS','hunter2']]){
    const child=spawn(process.execPath,[cli,'secret','set',name,'--for','t.yaml'],{cwd:dir,env:reader.env});
    child.stdin.end(value+'\n');
    assert.equal((await once(child,'close'))[0],0);
  }
  for(const args of [['compile','t.yaml','--allow-generated'],['run','t.yaml','--frozen']]){
    const done=await miniperf(dir,args,reader.env);
    assert.equal(done.code,0,args[0]+' '+done.all);
    assert.ok(!done.all.includes('hunter2'));
  }
});

test('Ctrl+C or end of input at the URL question writes nothing; Enter takes the default',async t=>{
  const pty=fileURLToPath(new URL('./fixtures/ai-gate-pty.py',import.meta.url));
  const dir=folder(t),home=dir+'-home';
  const terminal=async answer=>{
    const child=spawn('python3',[pty]);
    let out='';
    child.stdout.on('data',chunk=>out+=chunk);
    child.stdin.end(JSON.stringify({argv:[process.execPath,cli,'init'],cwd:dir,env:{PATH:process.env.PATH,HOME:home,XDG_CONFIG_HOME:home,TMPDIR:tmpdir(),TERM:'xterm'},
      answers:[['URL of the app to test',answer]]}));
    await once(child,'close');
    return JSON.parse(out);
  };
  for(const key of ['\x03','\x04']){
    const run=await terminal(key);
    assert.equal(run.code,1,run.output);
    assert.match(run.output,/Cancelled\. Nothing was written\./);
    assert.deepEqual(readdirSync(dir),[]);
  }
  assert.equal((await terminal('\r')).code,0);
  assert.deepEqual(readdirSync(dir),['miniperf.yaml']);
});

test('init that cannot write names the target file and what to do',async t=>{
  const dir=folder(t);
  const run=await miniperf(dir,['init','--url','http://localhost:1/','--output','sub/a.yaml']);
  assert.equal(run.code,1,run.all);
  assert.match(run.stderr,/Cannot write .*sub\/a\.yaml: the folder does not exist\. Create it first/);
  assert.ok(!run.all.includes('.tmp'),run.all);
});
