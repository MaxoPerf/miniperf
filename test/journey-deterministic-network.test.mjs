// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {journeyCommand} from '../dist/journey/cli.js';
import {newDeterministicRun,finishRun} from '../dist/journey/deterministic-replay.js';
import {fileStore} from '../dist/journey/baseline-diff.js';
import {native,serve,open,entry} from './journey-deterministic-helpers.mjs';

// feature: cliFlags/deterministic cliFlags/update-baseline
test('--deterministic needs a browser scenario and its companions need --deterministic',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.det-cli-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'api.yaml');
  await writeFile(file,'scenarios:\n  a:\n    steps:\n      - request: {url: "http://127.0.0.1:9/x"}\n');
  await assert.rejects(journeyCommand('run',['--deterministic',file]),/browser scenario/);
  await assert.rejects(journeyCommand('run',['--baseline','main',file]),/--deterministic/);
  await assert.rejects(journeyCommand('run',['--update-baseline',file]),/--deterministic/);
  await assert.rejects(journeyCommand('plan',['--deterministic',file]),/--deterministic/);
});

test('a matching request is answered from the manifest and never reaches the server',native,async t=>{
  const live=await serve(t,(req,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<title>live</title>'));
  const run=newDeterministicRun('ab'.repeat(32),[entry('GET',live.origin+'/','<title>recorded</title>')]);
  const session=await open(t,run);
  await session.page.goto(live.origin+'/');
  assert.equal(await session.page.title(),'recorded');
  assert.deepEqual(live.hits,[]);
  assert.deepEqual(run.failures,[]);
  assert.equal(run.served.length,1);
});

test('an unmatched request is aborted and named, never sent to the network',native,async t=>{
  const live=await serve(t,(req,res)=>res.writeHead(200).end('live'));
  const page='<title>x</title><script>fetch("/other").catch(()=>{document.title="blocked"})</script>';
  const run=newDeterministicRun('ab'.repeat(32),[entry('GET',live.origin+'/',page)]);
  const session=await open(t,run);
  await session.page.goto(live.origin+'/');
  await session.page.waitForFunction(()=>document.title==='blocked');
  assert.deepEqual(run.failures,['No recorded response for GET '+live.origin+'/other']);
  assert.deepEqual(live.hits,[]);
});

test('a project with no recorded responses keeps the live network',native,async t=>{
  const live=await serve(t,(req,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<title>live</title>'));
  const run=newDeterministicRun('ab'.repeat(32));
  const session=await open(t,run);
  await session.page.goto(live.origin+'/');
  assert.equal(await session.page.title(),'live');
  assert.deepEqual(live.hits,['GET /']);
});

test('replaying the same recording twice shows no drift; an edited response names its request',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.det-net-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=fileStore(dir,'main');
  const serveAs=(body,update=false)=>{
    const run=newDeterministicRun('ab'.repeat(32),[entry('GET','http://x.test/',body)],{name:'main',store,update});
    run.served.push({method:'GET',url:'http://x.test/',status:200,sha256:body});
    return run;
  };
  for(const body of ['one','one']){const run=serveAs(body);await finishRun(run);assert.deepEqual(run.failures,[]);}
  const edited=serveAs('two');
  await finishRun(edited);
  assert.deepEqual(edited.failures,['Recorded response changed: GET http://x.test/']);
  const rewrite=serveAs('two',true);
  await finishRun(rewrite);
  assert.deepEqual(rewrite.failures,[]);
});

test('no AI provider module is loaded by the deterministic modules',async()=>{
  const {readFile}=await import('node:fs/promises');
  for(const file of ['deterministic-replay','baseline-diff']){
    const source=await readFile(new URL('../dist/journey/'+file+'.js',import.meta.url),'utf8');
    assert.doesNotMatch(source,/provider|runtime-step|openai|anthropic/i);
  }
});
