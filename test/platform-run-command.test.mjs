// tier: e2e
// The command as a platform starts it: a failed step ends its transaction only, and the step events tell a live view what happened.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {stringify} from 'yaml';

const cli=resolve('dist/cli.js');

async function command(dir,args,env={},secrets){
  const child=spawn(process.execPath,[cli,...args],{cwd:dir,stdio:['ignore','pipe','pipe',secrets?'pipe':'ignore'],
    env:{...process.env,HOME:dir,...env,...(secrets&&{MAXOPERF_SECRET_FD:'3'})}});
  if(secrets)child.stdio[3].end(JSON.stringify(secrets));
  let text='';
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>text+=chunk);
  const [code]=await once(child,'close');
  return {code,text};
}
async function folder(t){
  const dir=await mkdtemp(join(tmpdir(),'platform-command-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

// feature: cliFlags/platform-run
// feature: cliFlags/step-events
// feature: executionKeys/onFailure
test('a platform run reads its config values, goes on after a failed step and writes the step events',{timeout:60000},async t=>{
  const dir=await folder(t),calls=[];
  const server=createServer((req,res)=>{calls.push(req.url);res.writeHead(req.url==='/broken'?500:200).end('ok');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  await writeFile(join(dir,'shop.yaml'),stringify({version:1,execution:[{scenario:'shop',executor:'http',iterations:2,onFailure:'next-transaction'}],
    scenarios:{shop:{steps:[
      {transaction:'Pay',steps:[{label:'Broken',request:{url:base+'/broken',status:200}},{label:'Skipped',request:base+'/skipped'}]},
      {transaction:'Leave',steps:[{label:'Bye',request:base+'/${env.PLACE}'}]},
    ]}}}));
  await writeFile(join(dir,'manifest.json'),JSON.stringify({version:1,scenarios:[
    {executor:'http',scenarioRef:'shop',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001'}]}));
  await writeFile(join(dir,'env.json'),JSON.stringify({PLACE:'home'}),{mode:0o600});
  const got=await command(dir,['run','shop.yaml','--platform-run','--step-events','events.jsonl','--output','out','--json'],
    {MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-1',MAXOPERF_SCENARIO_MANIFEST:join(dir,'manifest.json'),MAXOPERF_PUBLIC_ENV_FILE:join(dir,'env.json')});
  assert.equal(got.code,0,got.text.slice(-1500));
  assert.deepEqual(calls,['/broken','/home','/broken','/home']);
  const events=(await readFile(join(dir,'events.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(events.filter(event=>event.iteration===1).map(event=>event.label+' '+event.state),
    ['Broken started','Broken failed','Skipped skipped','Bye started','Bye passed']);
});

// feature: errorCodes/invalid_label
// feature: errorCodes/reserved_variable
test('the check names a label that holds a secret and a reserved variable name',{timeout:60000},async t=>{
  const dir=await folder(t);
  const step=label=>[{label,request:'http://127.0.0.1:9/'}];
  for(const [text,project] of Object.entries({
    'A label cannot hold':{scenarios:{shop:{steps:step('Pay ${secret.token}')}}},
    'is a reserved name':{variables:{data:'x'},scenarios:{shop:{steps:step('Pay')}}},
  })){
    await writeFile(join(dir,'shop.yaml'),stringify({version:1,...project}));
    const got=await command(dir,['check','shop.yaml','--json']);
    assert.notEqual(got.code,0,text);
    assert.match(got.text,new RegExp(text));
  }
});

for(const executor of ['http','browser'])
  test('no file of a '+executor+' run holds a secret of an address, in any spelling',{timeout:90000,skip:executor==='browser'&&!process.env.MINIPERF_TEST_CHROME},async t=>{
    const dir=await folder(t),calls=[],value='se cret/&+tok=\u00e47';
    const server=createServer((req,res)=>{calls.push(req.url);res.writeHead(404,{'content-type':'text/html'}).end('nothing at '+req.url.replaceAll('<',''));});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close();});
    const base='http://127.0.0.1:'+server.address().port;
    const steps=executor==='http'?[{request:{url:base+'/shop',params:{key:'${secret.KEY}'},status:200}}]:
      [{go:base+'/shop?key=${secret.KEY}'},{assertText:{css:'body',expected:'welcome',timeout:'500ms'}}];
    await writeFile(join(dir,'shop.yaml'),stringify({version:1,...(executor==='browser'&&{browser:{executablePath:process.env.MINIPERF_TEST_CHROME}}),
      execution:[{scenario:'shop',executor,iterations:1}],scenarios:{shop:{steps}}}));
    await writeFile(join(dir,'manifest.json'),JSON.stringify({version:1,scenarios:[
      {executor,scenarioRef:'shop',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001'}]}));
    const got=await command(dir,['run','shop.yaml','--platform-run','--trust-tools','--step-events','events.jsonl','--output','out','--json'],
      {MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-1',MAXOPERF_SCENARIO_MANIFEST:join(dir,'manifest.json'),MAXOPERF_RUNNER_ERROR_BODY_CAPTURE:'1'},{KEY:value});
    assert.ok(calls.some(url=>decodeURIComponent(url.replaceAll('+','%2B')).includes('cret/&')||url.includes('cret%2F%26')),got.text.slice(-1200)+calls.join(' '));
    const texts=[['output',got.text]];
    for(const name of await readdir(dir,{recursive:true}))if(name!=='shop.yaml')texts.push([name,await readFile(join(dir,name),'utf8').catch(()=>'')]);
    assert.ok(texts.some(([name])=>/error-bodies/.test(name)),'the failed exchange is stored');
    for(const [name,text] of texts)assert.doesNotMatch(text,/cret(?:\/|%2F)|tok(?:=|%3D)/i,name);
  });

test('a port that is refused before sending fails its step by name, and the run goes on',{timeout:60000},async t=>{
  const dir=await folder(t);
  await writeFile(join(dir,'shop.yaml'),stringify({version:1,execution:[{scenario:'shop',executor:'http',iterations:2,onFailure:'next-transaction'}],
    scenarios:{shop:{steps:[{transaction:'Mail',steps:[{label:'Port 25',request:{url:'http://127.0.0.1:25/'}}]}]}}}));
  await writeFile(join(dir,'manifest.json'),JSON.stringify({version:1,scenarios:[
    {executor:'http',scenarioRef:'shop',scenarioId:'scn-0000000001',executionIndex:0,artifactStem:'00-scn-0000000001'}]}));
  const got=await command(dir,['run','shop.yaml','--platform-run','--step-events','events.jsonl','--output','out','--json'],
    {MAXOPERF_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'worker-1',MAXOPERF_SCENARIO_MANIFEST:join(dir,'manifest.json')});
  assert.equal(got.code,0,got.text.slice(-1500));
  const failed=(await readFile(join(dir,'events.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line)).filter(event=>event.state==='failed');
  assert.deepEqual(failed.map(event=>event.message),['Network error ERR_UNSAFE_PORT','Network error ERR_UNSAFE_PORT']);
});
